"""Desktop service entry point, distinct from the backend package."""

from __future__ import annotations

import hmac
import json
import os
import re
import signal
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


class DesktopConfigurationError(ValueError):
    pass


def configure_environment():
    data_value = os.environ.get("MOYU_DESKTOP_DATA_DIR", "")
    token = os.environ.get("MOYU_DESKTOP_TOKEN", "")
    port_value = os.environ.get("MOYU_DESKTOP_PORT", "0")
    if not data_value or not re.fullmatch(r"[!-~]{32,4096}", token):
        raise DesktopConfigurationError("DESKTOP_CONFIGURATION_INVALID")
    if not re.fullmatch(r"[0-9]{1,5}", port_value):
        raise DesktopConfigurationError("DESKTOP_CONFIGURATION_INVALID")
    port = int(port_value)
    if port > 65535:
        raise DesktopConfigurationError("DESKTOP_CONFIGURATION_INVALID")
    directory = Path(data_value).expanduser()
    if not directory.is_absolute() or directory.is_symlink():
        raise DesktopConfigurationError("DESKTOP_DATA_DIRECTORY_INVALID")
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory = directory.resolve(strict=True)
    credentials = directory / "credentials"
    database = directory / "moyu.sqlite3"
    if credentials.is_symlink() or database.is_symlink():
        raise DesktopConfigurationError("DESKTOP_DATA_DIRECTORY_INVALID")
    credentials.mkdir(exist_ok=True, mode=0o700)
    os.chmod(directory, 0o700)
    os.chmod(credentials, 0o700)
    if os.name == "posix":
        os.umask(0o077)

    # Desktop settings come from its own data directory, never shell defaults.
    prefixes = (
        "MOYU_", "OPENAI_", "AZURE_OPENAI_", "ANTHROPIC_", "GEMINI_",
        "GOOGLE_API_", "LANGCHAIN_", "LANGSMITH_",
    )
    for name in list(os.environ):
        if name.startswith(prefixes):
            del os.environ[name]
    os.environ.update(
        MOYU_DB=str(database),
        MOYU_CREDENTIALS_DIR=str(credentials),
        MOYU_HOST="127.0.0.1",
        MOYU_PORT=str(port),
        LANGSMITH_TRACING="false",
        LANGCHAIN_TRACING_V2="false",
    )
    return token.encode("ascii"), port


def make_handler(service, token: bytes) -> type[BaseHTTPRequestHandler]:
    from backend import moyu_studio_ext
    moyu_studio_ext.install(service)

    class DesktopHandler(service.Handler):
        def log_message(self, fmt, *args):
            pass

        def send_error(self, code, message=None, explain=None):
            # The standard handler otherwise reflects parts of invalid requests.
            super().send_error(code)

        def reject_request(self, status):
            raw = b'{"error":"desktop request rejected"}'
            self.close_connection = True
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(raw)
            return False

        def parse_request(self):
            if not super().parse_request():
                return False
            supplied = self.headers.get_all("X-Moyu-Desktop-Token", [])
            if len(supplied) != 1 or not hmac.compare_digest(
                supplied[0].encode("utf-8"), token
            ):
                return self.reject_request(HTTPStatus.UNAUTHORIZED)
            host = f"127.0.0.1:{self.server.server_port}"
            if self.headers.get_all("Host", []) != [host]:
                return self.reject_request(HTTPStatus.FORBIDDEN)
            origin = "http://" + host
            origins = self.headers.get_all("Origin", [])
            if origins and origins != [origin]:
                return self.reject_request(HTTPStatus.FORBIDDEN)
            referers = self.headers.get_all("Referer", [])
            if referers:
                try:
                    parsed = urlsplit(referers[0])
                    valid = (
                        len(referers) == 1 and parsed.scheme == "http"
                        and parsed.netloc == host and not parsed.fragment
                    )
                except ValueError:
                    valid = False
                if not valid:
                    return self.reject_request(HTTPStatus.FORBIDDEN)
            if not self.path.startswith("/") or self.path.startswith("//"):
                return self.reject_request(HTTPStatus.FORBIDDEN)
            return True

        def do_GET(self):
            if urlsplit(self.path).path == "/api/desktop/health":
                return self.send_json(HTTPStatus.OK, {"ok": True})
            return super().do_GET()

        def do_HEAD(self):
            if urlsplit(self.path).path not in self.STATIC_FILES:
                return self.send_error(HTTPStatus.NOT_FOUND)
            return super().do_HEAD()

    return DesktopHandler


class DesktopHTTPServer(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        sys.stderr.write("Desktop request could not be completed.\n")


def resume_saved_work(service):
    service.resume_saved_work()


def _parent_pipe_closed(fd: int) -> bool:
    """Probe the desktop-only lifetime pipe once, before the reader starts."""
    if sys.platform == "win32":
        # select() on Windows only accepts sockets. A disconnected parent
        # makes PeekNamedPipe raise OSError. Do not change the blocking mode.
        import _winapi
        import msvcrt
        _winapi.PeekNamedPipe(msvcrt.get_osfhandle(fd))
        return False
    import select
    return bool(select.select([fd], [], [], 0)[0]) and not os.read(fd, 65536)


def watch_parent_pipe(shutdown):
    if sys.stdin is None:
        shutdown()
        return
    try:
        fd = sys.stdin.fileno()
        closed = _parent_pipe_closed(fd)
    except (OSError, ValueError):
        shutdown()
        return
    if closed:
        shutdown()
        return

    def wait_for_parent():
        try:
            while os.read(fd, 65536):
                pass
        except (OSError, ValueError):
            pass
        shutdown()

    threading.Thread(target=wait_for_parent, daemon=True).start()


def main():
    httpd = None
    service = None
    owns_database = False
    backup_stop_event = threading.Event()
    try:
        parent_pipe = os.environ.get("MOYU_DESKTOP_PARENT_PIPE") == "1"
        auto_backup_enabled = os.environ.get("MOYU_AUTO_BACKUP", "1").strip().lower() not in {
            "0", "false", "off", "no"
        }
        token, port = configure_environment()
        if getattr(sys, "frozen", False):
            try:
                import certifi
                ca_bundle = certifi.where()
                if ca_bundle and Path(ca_bundle).is_file():
                    os.environ.setdefault("SSL_CERT_FILE", ca_bundle)
                    os.environ.setdefault("REQUESTS_CA_BUNDLE", ca_bundle)
            except ImportError:
                pass
        else:
            sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from backend import moyu_auto_backup
        from backend import server as service
        from backend.moyu_service_lock import claim_database

        os.chdir(service.ROOT)
        httpd = DesktopHTTPServer(
            ("127.0.0.1", port), make_handler(service, token)
        )
        claim_database(service.DB_PATH)
        owns_database = True
        service.init_db()

        loop_lock = threading.Lock()
        serving = False

        def _stop_service():
            nonlocal serving
            backup_stop_event.set()
            # Freeze automatic dispatch before waiting for the HTTP poll.
            try:
                service.stop_ai_workers()
            finally:
                # shutdown() waits for serve_forever(). Never call it if
                # startup will return early, or twice for the same loop.
                with loop_lock:
                    active, serving = serving, False
                if active:
                    httpd.shutdown()

        def _graceful_shutdown(_signum=None, _frame=None):
            if backup_stop_event.is_set():
                return
            # A signal can interrupt executor.submit(). Close the gate right
            # away, but leave future cancellation to the cleanup thread.
            backup_stop_event.set()
            service.request_ai_stop()
            try:
                from backend import moyu_trace
                moyu_trace.TRACE_HUB.shutdown()
            except Exception:
                pass
            if httpd is not None:
                threading.Thread(target=_stop_service, daemon=True).start()

        for sig_name in ("SIGTERM", "SIGINT"):
            sig = getattr(signal, sig_name, None)
            if sig is not None:
                try:
                    signal.signal(sig, _graceful_shutdown)
                except (ValueError, OSError):
                    pass

        if parent_pipe:
            watch_parent_pipe(_stop_service)
        if backup_stop_event.is_set():
            return 0
        resume_saved_work(service)
        if backup_stop_event.is_set():
            return 0
        if auto_backup_enabled:
            moyu_auto_backup.start_scheduler(os.environ["MOYU_DB"], stop_event=backup_stop_event)
        if backup_stop_event.is_set():
            return 0
        print(json.dumps({
            "type": "moyu-ready", "port": httpd.server_port, "pid": os.getpid(),
        }, separators=(",", ":")), flush=True)
        with loop_lock:
            if backup_stop_event.is_set():
                return 0
            serving = True
        # Bound the wait between the parent pipe closing and server shutdown.
        try:
            httpd.serve_forever(poll_interval=0.1)
        finally:
            with loop_lock:
                serving = False
    except KeyboardInterrupt:
        return 0
    except DesktopConfigurationError:
        sys.stderr.write('{"type":"moyu-error","code":"configuration_invalid"}\n')
        return 1
    except Exception:
        sys.stderr.write('{"type":"moyu-error","code":"startup_failed"}\n')
        return 1
    finally:
        backup_stop_event.set()
        # Startup may have queued saved work before the parent watcher began.
        if owns_database and service is not None:
            service.stop_ai_workers()
        try:
            from backend import moyu_trace
            moyu_trace.TRACE_HUB.shutdown()
        except Exception:
            pass
        if httpd is not None:
            httpd.server_close()
        db_file = os.environ.get("MOYU_DB")
        if owns_database and db_file and Path(db_file).is_file():
            try:
                import sqlite3
                with sqlite3.connect(db_file, timeout=2.0) as cleanup_conn:
                    cleanup_conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
            except Exception:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
