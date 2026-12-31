"""Rolling local SQLite online backups for Moyu.

Snapshots are taken via SQLite's Online Backup API (never raw file copies),
verified with ``PRAGMA quick_check``, deduplicated by content SHA-256 against
the previous automatic snapshot, and rotated to keep only the newest copies.
"""

from __future__ import annotations

import contextlib
import datetime as _dt
import hashlib
import json
import logging
import os
import re
import sqlite3
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any

try:
    import fcntl as _fcntl
except ImportError:
    _fcntl = None

_LOGGER = logging.getLogger(__name__)
_DIR_LOCKS_GUARD = threading.Lock()
_DIR_LOCKS: dict[str, threading.Lock] = {}


DEFAULT_KEEP = 7
DEFAULT_INTERVAL_SECONDS = 12 * 3600
DEFAULT_INITIAL_DELAY_SECONDS = 30
SNAPSHOT_PREFIX = "moyu-auto-"
SNAPSHOT_SUFFIX = ".sqlite3"
STATE_FILENAME = "state.json"
_SNAPSHOT_NAME = re.compile(r"moyu-auto-[a-f0-9]{32}-[0-9]{8}-[0-9]{6}-[0-9]{6}-[0-9]+\.sqlite3")


def _utc_now() -> _dt.datetime:
    return _dt.datetime.now(_dt.timezone.utc)


def _clamp_int(value: Any, default: int, minimum: int, maximum: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, parsed))


def _set_private_mode(path: Path, is_dir: bool) -> None:
    if os.name == "posix":
        os.chmod(path, 0o700 if is_dir else 0o600)


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _source_identity(source: Path) -> dict[str, Any] | None:
    try:
        info = source.stat()
    except OSError:
        return None
    identity: dict[str, Any] = {"dev": info.st_dev, "ino": info.st_ino}
    birth = getattr(info, "st_birthtime", None)
    if isinstance(birth, (int, float)):
        identity["birth"] = birth
    return identity


def _identity_matches(path: Path, identity: Any) -> bool:
    if not isinstance(identity, dict):
        return False
    try:
        info = path.stat()
    except OSError:
        return False
    if info.st_dev != identity.get("dev") or info.st_ino != identity.get("ino"):
        return False
    birth = getattr(info, "st_birthtime", None)
    recorded = identity.get("birth")
    if not isinstance(birth, (int, float)) and not isinstance(recorded, (int, float)):
        return True
    return isinstance(birth, (int, float)) and isinstance(recorded, (int, float)) and birth == recorded


def _source_key(source: Path, identity: dict[str, Any] | None = None) -> str:
    # Different library paths may share the same auto-backups directory.
    resolved = source.resolve()
    if identity is None:
        identity = _source_identity(resolved)
    parts = [os.fsencode(os.path.normcase(str(resolved)))]
    if identity is not None:
        parts.append(f"dev={identity.get('dev')}".encode())
        inode = identity.get("ino")
        if isinstance(inode, int) and inode > 0:
            parts.append(f"ino={inode}".encode())
        birth = identity.get("birth")
        if isinstance(birth, (int, float)):
            parts.append(f"birth={birth!r}".encode())
    location = b"\0".join(parts)
    return hashlib.sha256(location).hexdigest()[:32]


def _registered_copies(directory: Path, state: dict[str, Any], prefix: str) -> list[dict[str, Any]]:
    entries = state.get("files")
    if not isinstance(entries, list):
        return []
    kept: list[dict[str, Any]] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        name = entry.get("name")
        if not isinstance(name, str) or not name.startswith(prefix) or not _SNAPSHOT_NAME.fullmatch(name):
            continue
        sha256 = entry.get("sha256")
        if not isinstance(sha256, str) or re.fullmatch(r"[0-9a-fA-F]{64}", sha256) is None:
            continue
        path = directory / name
        try:
            if path.is_symlink() or not path.is_file() or path.lstat().st_nlink != 1:
                continue
            if not _identity_matches(path, entry.get("identity")):
                continue
        except OSError:
            continue
        kept.append({"name": name, "sha256": sha256, "identity": entry.get("identity")})
    return kept


def _snapshot_intact(directory: Path, state: dict[str, Any], prefix: str) -> bool:
    """An old state file alone does not establish that we still have a backup."""
    name = state.get("last_file")
    if not isinstance(name, str) or not name.startswith(prefix) or not _SNAPSHOT_NAME.fullmatch(name):
        return False
    path = directory / name
    try:
        return (not path.is_symlink() and path.is_file() and path.stat().st_size > 0
                and _file_sha256(path) == state.get("last_sha256"))
    except OSError:
        return False


def _read_state(path: Path) -> dict[str, Any]:
    if not path.is_file() or path.is_symlink():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_state(path: Path, payload: dict[str, Any]) -> None:
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".state-", suffix=".tmp")
    temp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            if os.name == "posix":
                os.fchmod(handle.fileno(), 0o600)
            handle.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
        _set_private_mode(path, is_dir=False)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise


def _dir_thread_lock(directory: Path) -> threading.Lock:
    key = str(directory.resolve())
    with _DIR_LOCKS_GUARD:
        lock = _DIR_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _DIR_LOCKS[key] = lock
        return lock


@contextlib.contextmanager
def _acquire_backup_lock(directory: Path):
    tlock = _dir_thread_lock(directory)
    with tlock:
        if sys.platform == "win32":
            import msvcrt
            # Lock the same byte across all instances, without writing a marker.
            # The CRT permits locking beyond EOF even for a new empty file.
            with (directory / ".auto-backup.lock").open("a+b") as handle:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
                try:
                    yield
                finally:
                    with contextlib.suppress(OSError):
                        handle.seek(0)
                        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            return
        locking = _fcntl
        if locking is None:
            yield
            return
        fd = os.open(directory / ".auto-backup.lock", os.O_CREAT | os.O_RDWR, 0o600)
        try:
            locking.flock(fd, locking.LOCK_EX)
            try:
                yield
            finally:
                with contextlib.suppress(OSError):
                    locking.flock(fd, locking.LOCK_UN)
        finally:
            with contextlib.suppress(OSError):
                os.close(fd)


def _ensure_backup_dir(directory: Path) -> Path:
    if directory.is_symlink():
        raise RuntimeError("AUTO_BACKUP_DIR_SYMLINK_REJECTED")
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    _set_private_mode(directory, is_dir=True)
    return directory


def _online_snapshot(source: Path, target: Path) -> None:
    src_conn: sqlite3.Connection | None = None
    try:
        # Never recreate a manuscript that moved after run_once checked its path.
        src_conn = sqlite3.connect(f"{source.resolve().as_uri()}?mode=rw", uri=True, timeout=5.0)
        src_conn.execute("PRAGMA query_only = ON")
        src_conn.execute("PRAGMA busy_timeout = 5000")
    except sqlite3.OperationalError:
        if src_conn is not None:
            try:
                src_conn.close()
            except sqlite3.Error:
                pass
            src_conn = None
        uri = f"{source.resolve().as_uri()}?mode=ro"
        src_conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    try:
        # An empty source still produces a valid SQLite file and passes quick_check.
        if src_conn.execute("PRAGMA page_count").fetchone()[0] == 0:
            raise RuntimeError("AUTO_BACKUP_EMPTY_SOURCE")
        dst_conn = sqlite3.connect(str(target), timeout=5.0)
        try:
            src_conn.backup(dst_conn, pages=256, sleep=0.01)
            dst_conn.commit()
            dst_conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            dst_conn.execute("PRAGMA journal_mode = DELETE")
            dst_conn.commit()
            row = dst_conn.execute("PRAGMA quick_check").fetchone()
            if not row or row[0] != "ok":
                raise RuntimeError("AUTO_BACKUP_QUICK_CHECK_FAILED")
        finally:
            dst_conn.close()
    finally:
        src_conn.close()
    for suffix in ("-wal", "-shm"):
        Path(str(target) + suffix).unlink(missing_ok=True)


def _verify_snapshot_for_prune(
    path: Path,
    entry: dict[str, Any],
    directory: Path,
    prefix: str,
    keep_entries: list[tuple[Path, dict[str, Any]]] | None = None,
) -> bool:
    """顶层共用纯检查函数：验证传入文件及原始登记项、指定库命名前缀。

    要求：文件名只在备份目录的直接子级；已登记；前缀正确；
    _SNAPSHOT_NAME.fullmatch；非链接常规单硬链接；正文件编号；
    原登记有效身份与内容摘要一致。读取出错或不确定一律返回 False。
    可选 keep_entries 用于删除前就近复核保留副本仍有效，存疑保留。
    """
    try:
        if not isinstance(path, Path) or not isinstance(entry, dict):
            return False
        if not isinstance(directory, Path) or not isinstance(prefix, str):
            return False
        if path.parent != directory:
            return False
        name = path.name
        if not isinstance(name, str) or not name.startswith(prefix):
            return False
        if _SNAPSHOT_NAME.fullmatch(name) is None:
            return False
        if entry.get("name") != name:
            return False
        if path.is_symlink():
            return False
        if not path.is_file():
            return False
        st = path.stat()
        if st.st_nlink != 1:
            return False
        if st.st_ino <= 0:
            return False
        identity = entry.get("identity")
        if not _identity_matches(path, identity):
            return False
        expected = entry.get("sha256")
        if not isinstance(expected, str) or not expected:
            return False
        if _file_sha256(path) != expected:
            return False
        if not _identity_matches(path, identity):
            return False
        if keep_entries is not None:
            for keep_path, keep_entry in keep_entries:
                if not (
                    isinstance(keep_path, Path)
                    and isinstance(keep_entry, dict)
                    and _verify_snapshot_for_prune(
                        keep_path, keep_entry, directory, prefix, None
                    )
                ):
                    return False
        return True
    except (OSError, ValueError, TypeError):
        return False


def _prune_old_snapshots(
    directory: Path,
    max_keep: int,
    source: Path,
    latest: Path,
    prefix: str,
    registry: list[dict[str, Any]] | None = None,
) -> list[str]:
    if source.is_symlink() or not source.exists():
        return []
    try:
        source_stat = source.stat()
    except OSError:
        return []
    if source.is_symlink() or source_stat.st_ino <= 0:
        return []
    if prefix != f"{SNAPSHOT_PREFIX}{_source_key(source)}-":
        return []

    registered: dict[str, dict[str, Any]] = {}
    for entry in registry or []:
        if not isinstance(entry, dict):
            continue
        name = entry.get("name")
        if (
            isinstance(name, str)
            and name.startswith(prefix)
            and _SNAPSHOT_NAME.fullmatch(name)
        ):
            registered[name] = entry

    latest_entry = registered.get(latest.name)
    if (
        latest_entry is None
        or latest.is_symlink()
        or not latest.is_file()
        or not _SNAPSHOT_NAME.fullmatch(latest.name)
    ):
        return []
    try:
        if not _identity_matches(latest, latest_entry.get("identity")):
            return []
        if _file_sha256(latest) != latest_entry.get("sha256"):
            return []
        if not _identity_matches(latest, latest_entry.get("identity")):
            return []
    except OSError:
        return []

    snapshots = [
        item
        for item in directory.iterdir()
        if item.name != latest.name
        and item.name in registered
        and item.name.startswith(prefix)
        and _SNAPSHOT_NAME.fullmatch(item.name)
    ]
    snapshots.sort(
        key=lambda item: (item.stem.rsplit("-", 1)[0], int(item.stem.rsplit("-", 1)[1])),
        reverse=True,
    )

    removed: list[str] = []
    for stale in snapshots[max_keep - 1:]:
        entry = registered.get(stale.name)
        if entry is None:
            continue
        try:
            if stale.is_symlink() or not stale.is_file():
                continue
            st = stale.stat()
            if (
                st.st_nlink != 1
                or st.st_ino <= 0
                or (st.st_dev, st.st_ino) == (source_stat.st_dev, source_stat.st_ino)
                or not _identity_matches(stale, entry.get("identity"))
            ):
                continue
            if _file_sha256(stale) != entry.get("sha256"):
                continue
            if not _identity_matches(stale, entry.get("identity")):
                continue
            if not _verify_snapshot_for_prune(latest, latest_entry, directory, prefix):
                continue
            if stale.is_symlink() or not stale.is_file():
                continue
            st = stale.stat()
            if (
                st.st_nlink != 1
                or st.st_ino <= 0
                or (st.st_dev, st.st_ino) == (source_stat.st_dev, source_stat.st_ino)
                or not _identity_matches(stale, entry.get("identity"))
            ):
                continue
            stale.unlink()
            removed.append(stale.name)
        except OSError:
            continue
    return removed


def run_once(
    db_path: str | Path,
    backup_dir: str | Path | None = None,
    *,
    max_keep: int = DEFAULT_KEEP,
    min_interval_seconds: int = DEFAULT_INTERVAL_SECONDS,
    force: bool = False,
) -> dict[str, Any]:
    """Take one verified rolling snapshot if the database changed."""
    source = Path(db_path)
    if source.is_symlink() or not source.is_file() or source.stat().st_size == 0:
        return {"status": "skipped", "reason": "missing"}

    keep = _clamp_int(max_keep, DEFAULT_KEEP, 1, 90)
    interval = _clamp_int(min_interval_seconds, DEFAULT_INTERVAL_SECONDS, 0, 30 * 86400)
    directory = _ensure_backup_dir(
        Path(backup_dir) if backup_dir is not None else source.parent / "auto-backups"
    )
    with _acquire_backup_lock(directory):
        state_path = directory / STATE_FILENAME
        if state_path.exists() and state_path.samefile(source):
            raise ValueError("备份状态文件与原书库重名，请更换备份目录。")
        # Legacy snapshots have no reliable owner. Leave them in place and
        # take a new verified copy before applying per-library retention.
        identity = _source_identity(source)
        if identity is None:
            return {"status": "skipped", "reason": "missing"}
        owner = _source_key(source, identity)
        prefix = f"{SNAPSHOT_PREFIX}{owner}-"
        sources = _read_state(state_path).get("sources")
        if not isinstance(sources, dict):
            sources = {}

        def save_state(current: dict[str, Any]) -> None:
            # Preserve the last published file at the top level for readers.
            _write_state(state_path, {**current, "sources": {**sources, owner: current}})

        state = sources.get(owner)
        if not isinstance(state, dict) or not _snapshot_intact(directory, state, prefix):
            # A missing/corrupt copy must bypass both the interval and dedup checks.
            state = {}
        now = _utc_now()
        now_ts = now.timestamp()

        if not force and interval > 0:
            last_ts = state.get("last_backup_ts")
            if isinstance(last_ts, (int, float)) and now_ts - interval < last_ts <= now_ts:
                return {"status": "skipped", "reason": "interval"}

        stamp = now.strftime("%Y%m%d-%H%M%S-%f")
        with tempfile.NamedTemporaryFile(
                dir=directory, prefix=f"{SNAPSHOT_PREFIX}{stamp}-", suffix=".tmp", delete=False) as temp:
            temp_path = Path(temp.name)
        try:
            if _source_identity(source) != identity:
                raise RuntimeError("AUTO_BACKUP_SOURCE_CHANGED")
            _online_snapshot(source, temp_path)
            if _source_identity(source) != identity:
                raise RuntimeError("AUTO_BACKUP_SOURCE_CHANGED")
            _set_private_mode(temp_path, is_dir=False)
            digest = _file_sha256(temp_path)
            if not force and state.get("last_sha256") == digest:
                temp_path.unlink(missing_ok=True)
                state["last_checked_at"] = now.isoformat()
                save_state(state)
                return {"status": "skipped", "reason": "unchanged", "sha256": digest}

            previous_stem = Path(str(state.get("last_file") or "")).stem
            prefix_len = len(prefix) + len(stamp)
            effective_stamp = stamp
            if previous_stem.startswith(prefix) and len(previous_stem) >= prefix_len:
                prev_stamp = previous_stem[len(prefix):prefix_len]
                if prev_stamp > effective_stamp:
                    effective_stamp = prev_stamp
            counter = 0
            if previous_stem.startswith(prefix + effective_stamp + "-"):
                counter = int(previous_stem.rsplit("-", 1)[1]) + 1
            while True:
                stem = f"{prefix}{effective_stamp}-{counter:02d}"
                final_path = directory / f"{stem}{SNAPSHOT_SUFFIX}"
                if not final_path.exists() and not final_path.is_symlink():
                    break
                counter += 1
            snapshot_identity = _source_identity(temp_path)
            if (
                not isinstance(snapshot_identity, dict)
                or snapshot_identity.get("dev") is None
                or snapshot_identity.get("ino") is None
            ):
                raise OSError("snapshot identity unavailable")
            if temp_path.is_symlink() or not _identity_matches(temp_path, snapshot_identity):
                raise OSError("snapshot identity unavailable")
            os.replace(temp_path, final_path)
            if final_path.is_symlink() or not _identity_matches(final_path, snapshot_identity):
                raise OSError("snapshot identity changed")
            _set_private_mode(final_path, is_dir=False)
            if final_path.is_symlink() or _file_sha256(final_path) != digest:
                raise OSError("snapshot content changed")
            if final_path.is_symlink() or not _identity_matches(final_path, snapshot_identity):
                raise OSError("snapshot identity changed")
        except Exception:
            temp_path.unlink(missing_ok=True)
            for suffix in ("-wal", "-shm"):
                Path(str(temp_path) + suffix).unlink(missing_ok=True)
            raise

        registry = _registered_copies(directory, state, prefix)
        registry = [entry for entry in registry if entry["name"] != final_path.name]
        registry.append({
            "name": final_path.name,
            "sha256": digest,
            "identity": snapshot_identity,
        })
        current = {
            "last_backup_at": now.isoformat(),
            "last_backup_ts": now_ts,
            "last_checked_at": now.isoformat(),
            "last_file": final_path.name,
            "last_sha256": digest,
            "keep": keep,
            "files": registry,
        }
        try:
            save_state(current)
        except BaseException:
            if state and isinstance(sources, dict) and sources:
                published = _read_state(state_path)
                if isinstance(published, dict) and published.get("sources") == sources:
                    old_files = state.get("files") if isinstance(state, dict) else None
                    listed = any(
                        isinstance(entry, dict) and entry.get("name") == final_path.name
                        for entry in (old_files if isinstance(old_files, list) else [])
                    )
                    if not listed:
                        try:
                            if final_path.is_symlink() or not final_path.is_file():
                                raise OSError
                            st = final_path.stat()
                            if (
                                st.st_nlink != 1
                                or st.st_ino <= 0
                                or snapshot_identity.get("ino", 0) <= 0
                                or not _identity_matches(final_path, snapshot_identity)
                            ):
                                raise OSError
                            if _file_sha256(final_path) != digest:
                                raise OSError
                            if not _identity_matches(final_path, snapshot_identity):
                                raise OSError
                            if not any(
                                isinstance(entry, dict)
                                and isinstance(entry.get("name"), str)
                                and entry["name"] != final_path.name
                                and _verify_snapshot_for_prune(
                                    directory / entry["name"], entry, directory, prefix
                                )
                                for entry in registry
                            ):
                                raise OSError
                            if final_path.is_symlink() or not final_path.is_file():
                                raise OSError
                            st = final_path.stat()
                            if (
                                st.st_nlink != 1
                                or st.st_ino <= 0
                                or not _identity_matches(final_path, snapshot_identity)
                            ):
                                raise OSError
                            final_path.unlink(missing_ok=True)
                        except OSError:
                            pass
            raise
        # A failed state write must leave the previous published snapshot intact.
        pruned = _prune_old_snapshots(directory, keep, source, final_path, prefix, registry)
        return {
            "status": "created",
            "path": str(final_path),
            "filename": final_path.name,
            "sha256": digest,
            "pruned": pruned,
        }


def start_scheduler(
    db_path: str | Path,
    backup_dir: str | Path | None = None,
    *,
    initial_delay_seconds: int = DEFAULT_INITIAL_DELAY_SECONDS,
    interval_seconds: int | None = None,
    max_keep: int | None = None,
    stop_event: threading.Event | None = None,
) -> threading.Thread | None:
    """Start a daemon thread that maintains rolling local SQLite backups."""
    if os.environ.get("MOYU_AUTO_BACKUP", "1").strip().lower() in {"0", "false", "off", "no"}:
        return None
    resolved_keep = _clamp_int(
        max_keep if max_keep is not None else os.environ.get("MOYU_AUTO_BACKUP_KEEP"),
        DEFAULT_KEEP,
        1,
        90,
    )
    resolved_interval = _clamp_int(
        interval_seconds if interval_seconds is not None else os.environ.get("MOYU_AUTO_BACKUP_INTERVAL"),
        DEFAULT_INTERVAL_SECONDS,
        60,
        30 * 86400,
    )
    delay = _clamp_int(initial_delay_seconds, DEFAULT_INITIAL_DELAY_SECONDS, 0, 3600)
    gate = stop_event or threading.Event()
    source = Path(db_path)
    target_dir = Path(backup_dir) if backup_dir is not None else None

    def worker() -> None:
        if delay > 0 and gate.wait(delay):
            return
        while not gate.is_set():
            try:
                run_once(
                    source,
                    target_dir,
                    max_keep=resolved_keep,
                    min_interval_seconds=resolved_interval,
                )
            except Exception as exc:
                _LOGGER.warning("auto backup cycle failed: %s", exc)
            if gate.wait(resolved_interval):
                return

    thread = threading.Thread(target=worker, name="moyu-auto-backup", daemon=True)
    thread.start()
    return thread
