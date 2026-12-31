"""Exercise desktop shutdown with a real offline queue and no server socket."""
from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def exercise_child(delay: float):
    from backend import server
    from desktop import service_entry

    running = threading.Barrier(3, timeout=5)
    release = threading.Event()
    stopped = threading.Event()
    fake_http = Mock(server_port=1)
    fake_http.shutdown.side_effect = stopped.set

    def serve(poll_interval):
        # The parent must still be connected while the two workers start.
        parent.close()
        assert 0 < poll_interval <= 0.1 and stopped.wait(5)

    fake_http.serve_forever.side_effect = serve

    def prepare(service):
        with closing(service.connect()) as conn, conn:
            chapter = service.chapter_rows(conn)[0]["id"]
            context, _ = service.ai_context(conn, chapter)
            cfg = {**service.ai_settings(conn), "base_url": "http://127.0.0.1:1/v1",
                   "model": "synthetic"}
            for name in ("one", "two", "pending", "manual"):
                service.create_ai_job(conn, "continue", context, name, "text",
                                      provider_config=cfg, manual=name == "manual")
        service.resume_saved_work()
        running.wait()

    def generate(task, context, instruction, *args, **kwargs):
        print(json.dumps({"started": instruction}), flush=True)
        if instruction in ("one", "two"):
            running.wait()
            assert release.wait(5)
        else:
            time.sleep(delay)
        return {"mode": "provider", "model": "synthetic", "completion_state": "complete",
                "text": "合成候选。", "safe_to_apply": True, "billing_state": "usage_reported",
                "usage": {"prompt_tokens": 4, "completion_tokens": 3, "total_tokens": 7}}

    # Keep these substitutes active through interpreter shutdown.
    server.generate_ai = generate
    server.call_ai_provider = Mock(side_effect=AssertionError("no network"))
    service_entry.DesktopHTTPServer = Mock(return_value=fake_http)
    service_entry.resume_saved_work = prepare
    try:
        incoming, outgoing = os.pipe()
        with os.fdopen(incoming, "r") as reader, os.fdopen(outgoing, "wb") as parent, \
                patch.object(sys, "stdin", reader), patch.object(service_entry.signal, "signal"):
            code = service_entry.main()
        print(json.dumps({"returned": time.monotonic(), "code": code}), flush=True)
    finally:
        release.set()
    return code


class DesktopQueueStopTests(unittest.TestCase):
    def test_queued_work_stays_unclaimed_and_recovers(self):
        with tempfile.TemporaryDirectory(prefix="moyu-offline-stop-") as folder:
            root = Path(folder).resolve()
            database = root / "moyu.sqlite3"
            env = {k: os.environ[k] for k in ("PATH", "SYSTEMROOT", "WINDIR") if k in os.environ}
            env.update(HOME=str(root), USERPROFILE=str(root), TMPDIR=str(root), TEMP=str(root),
                       TMP=str(root), MOYU_DB=str(database), MOYU_AUTO_BACKUP="0",
                       MOYU_DESKTOP_DATA_DIR=str(root), MOYU_DESKTOP_PARENT_PIPE="1",
                       MOYU_DESKTOP_TOKEN="x" * 48, LANGSMITH_TRACING="false")
            delay = "3.7" if os.environ.get("MOYU_TEST_QUEUE_DELAY") == "3.7" else "0.1"
            result = subprocess.run([sys.executable, "-I", "-B", str(Path(__file__).resolve()),
                                     "--child", delay], cwd=root, env=env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, text=True, check=True)
            finished = time.monotonic()
            events = [json.loads(line) for line in result.stdout.splitlines()]
            returned = next(ev["returned"] for ev in events if ev.get("code") == 0)
            with closing(sqlite3.connect(database)) as conn:
                rows = conn.execute(
                    "SELECT j.instruction,j.status,j.attempt,j.cancel_requested,a.status,q.status,j.id "
                    "FROM app_ai_job j JOIN ai_run a ON a.id=j.ai_run_id "
                    "LEFT JOIN app_quota_reservation q ON q.ai_run_id=a.id ORDER BY j.rowid"
                ).fetchall()
            with patch.dict(os.environ, env, clear=True):
                from backend import server
                with patch.object(server, "DB_PATH", database), patch.object(server, "start_ai_worker") as start:
                    server.resume_saved_work()
            started = sorted(event["started"] for event in events if "started" in event)
            print(json.dumps({"started": started, "after_main_ms": round(1000 * (finished - returned)),
                              "database": [row[:-1] for row in rows],
                              "resumed": [row[0] for row in rows if any(
                                  c.args[0] == row[-1] for c in start.call_args_list)]}), flush=True)
            self.assertEqual(started, ["one", "two"])
            self.assertEqual([row[1:-1] for row in rows], [
                ("success", 1, 0, "success", "consumed"),
                ("success", 1, 0, "success", "consumed"),
                ("queued", 0, 0, "queued", "reserved"),
                ("queued", 0, 0, "queued", "reserved"),
            ])
            start.assert_called_once_with(rows[2][-1])

            # A stop can arrive during validation, after the slot was acquired.
            reserve = server.reserve_ai_budget

            def stop_during_validation(*args):
                receipt = reserve(*args)
                server.stop_ai_workers()
                return receipt

            with patch.dict(os.environ, env, clear=True), \
                    patch.multiple(server, DB_PATH=database, _AI_STOPPING=threading.Event(), _AI_EXECUTOR=None), \
                    patch.object(server, "reserve_ai_budget", side_effect=stop_during_validation) as check, \
                    patch.object(server, "generate_ai") as generate:
                server._ai_worker(rows[2][-1])
                check.assert_called_once()
                generate.assert_not_called()
                self.assertEqual(server.recover_ai_jobs(), [rows[2][-1]])

    def test_parent_pipe_already_closed_or_still_open(self):
        from desktop import service_entry

        for already_closed in (False, True):
            with self.subTest(closed=already_closed):
                incoming, outgoing = os.pipe()
                stopped = threading.Event()
                with os.fdopen(incoming, "r") as reader, os.fdopen(outgoing, "wb") as parent, \
                        patch.object(sys, "stdin", reader):
                    if already_closed:
                        parent.close()
                    service_entry.watch_parent_pipe(stopped.set)
                    self.assertEqual(stopped.is_set(), already_closed)
                    parent.close()
                    self.assertTrue(stopped.wait(2))
        for stream in (None, reader):
            with patch.object(sys, "stdin", stream):
                stop = Mock()
                service_entry.watch_parent_pipe(stop)
                stop.assert_called_once_with()

        # On Windows the single probe must precede the blocking read.
        api, runtime = Mock(), Mock()
        runtime.get_osfhandle.return_value = 91
        with patch.dict(sys.modules, {"_winapi": api, "msvcrt": runtime}), patch.object(sys, "platform", "win32"):
            self.assertFalse(service_entry._parent_pipe_closed(8))
            runtime.get_osfhandle.assert_called_once_with(8)
            api.PeekNamedPipe.assert_called_once_with(91)
            api.PeekNamedPipe.side_effect = BrokenPipeError()
            stop = Mock()
            with patch.object(sys, "stdin", Mock(fileno=Mock(return_value=8))):
                service_entry.watch_parent_pipe(stop)
            stop.assert_called_once_with()

    def test_stop_gate_precedes_runtime_lock_and_pending_cleanup_runs_outside_it(self):
        with patch.dict(os.environ, {"MOYU_DB": ":memory:"}, clear=True):
            from backend import server
        gate, lock = threading.Event(), threading.Lock()
        cleanup = []

        def cancel(*, wait, cancel_futures):
            cleanup.append((wait, cancel_futures, lock.locked()))

        with patch.multiple(server, _AI_STOPPING=gate, _AI_RUNTIME_LOCK=lock, _AI_EXECUTOR=Mock(shutdown=cancel)):
            worker = threading.Thread(target=server.stop_ai_workers)
            with lock:
                worker.start()
                closed = gate.wait(2)
            worker.join(2)
            self.assertTrue(closed)
            self.assertFalse(worker.is_alive())
            self.assertEqual(cleanup, [(False, True, False)])

    def test_startup_stops_before_http_loop_without_waiting_for_shutdown(self):
        for phase in ("closed", "restoring", "signal"):
            with self.subTest(phase=phase):
                self._check_startup_stop(phase)

    def _check_startup_stop(self, phase):
        from io import StringIO
        with patch.dict(os.environ, {"MOYU_DB": ":memory:"}, clear=True):
            from backend import moyu_auto_backup, moyu_service_lock, moyu_trace, server
        from desktop import service_entry as entry

        listeners, signals, pending = [], [], []
        http = Mock(server_port=1)

        def restore(service):
            if phase == "signal":
                signals[0]()
                self.assertTrue(service._AI_STOPPING.is_set())
                pending.pop()()
            else:
                listeners[0]()
            service.resume_saved_work()

        def observe(stop):
            listeners.append(stop)
            if phase == "closed":
                stop()

        def defer_cleanup(*, target, daemon):
            self.assertTrue(daemon)
            return Mock(start=lambda: pending.append(target))

        with (
            patch.dict(os.environ, {"MOYU_DESKTOP_PARENT_PIPE": "1"}, clear=True),
            patch.object(sys, "stdout", StringIO()) as output,
            patch.object(sys, "path", list(sys.path)),
            patch.object(entry, "configure_environment", return_value=(b"local", 0)),
            patch.object(entry, "make_handler"), patch.object(entry.os, "chdir"),
            patch.object(entry, "DesktopHTTPServer", return_value=http),
            patch.object(entry.signal, "signal", side_effect=lambda _, cb: signals.append(cb)),
            patch.object(entry.threading, "Thread", side_effect=defer_cleanup),
            patch.object(entry, "watch_parent_pipe", side_effect=observe),
            patch.object(entry, "resume_saved_work", side_effect=restore) as resume,
            patch.object(moyu_service_lock, "claim_database"),
            patch.object(moyu_trace, "TRACE_HUB"),
            patch.object(moyu_auto_backup, "start_scheduler") as scheduler,
            patch.multiple(server, _AI_STOPPING=threading.Event(), _AI_EXECUTOR=None),
            patch.object(server, "init_db"), patch.object(server, "connect") as connect,
        ):
            self.assertEqual(entry.main(), 0)
            self.assertEqual(resume.call_count, int(phase != "closed"))
            self.assertEqual(len(listeners), 1)
            self.assertTrue(server._AI_STOPPING.is_set())
            connect.assert_not_called()
            scheduler.assert_not_called()
            http.serve_forever.assert_not_called()
            http.shutdown.assert_not_called()
            http.server_close.assert_called_once_with()
            self.assertEqual(output.getvalue(), "")

    def test_stop_during_recovery_skips_the_next_book_and_continuations(self):
        with patch.dict(os.environ, {"MOYU_DB": ":memory:"}, clear=True):
            from backend import server
        books = [{"id": item, "branch_id": "branch"} for item in ("one", "two")]
        with (
            patch.multiple(server, _AI_STOPPING=threading.Event(), _AI_EXECUTOR=None),
            patch.object(server, "connect"),
            patch.object(server.workspace, "project_headers", return_value=books),
            patch.object(server.workspace, "resolve_scope", return_value=("one", "branch", "local")),
            patch.object(server, "recover_ai_jobs", return_value=["pending"]) as recover,
            patch.object(server, "start_ai_worker", side_effect=lambda _job: server.stop_ai_workers()),
            patch.object(server.writing_agent, "advance_ready") as advance,
        ):
            server.resume_saved_work()
            recover.assert_called_once_with()
            advance.assert_not_called()

    def test_pre_generation_stop_respects_cancellation_and_existing_charges(self):
        for case in ("claim_write", "before_generation", "offline", "cancel_first", "stop_first",
                     "unknown", "consumed", "later_attempt", "call_record", "clear_record",
                     "existing_call", "existing_charge", "other_run"):
            with self.subTest(case=case), tempfile.TemporaryDirectory(prefix="moyu-claim-stop-") as folder:
                self._check_pre_generation_stop(Path(folder).resolve(), case)

    def _check_pre_generation_stop(self, root, case):
        database = root / "moyu.sqlite3"
        env = dict(HOME=str(root), MOYU_DB=str(database), MOYU_CREDENTIALS_DIR=str(root / "creds"),
                   MOYU_AUTO_BACKUP="0", LANGSMITH_TRACING="false")
        with patch.dict(os.environ, env, clear=True):
            from backend import server
        with (
            patch.dict(os.environ, env, clear=True),
            patch.multiple(server, DB_PATH=database, _AI_STOPPING=threading.Event(), _AI_EXECUTOR=None,
                           _AI_CANCEL_EVENTS={}, _AI_FUTURES={}),
            patch.object(server, "generate_ai") as generate,
            patch.object(server, "call_ai_provider", side_effect=AssertionError("no network")),
        ):
            server.init_db()
            with closing(server.connect()) as conn, conn:
                context, _ = server.ai_context(conn, server.chapter_rows(conn)[0]["id"])
                cfg = {**server.ai_settings(conn), "base_url": "" if case == "offline" else "http://127.0.0.1:1/v1",
                       "model": "synthetic"}
                server.create_ai_job(conn, "continue", context, "sample", "text", provider_config=cfg)
                jid, rid = conn.execute("SELECT id,ai_run_id FROM app_ai_job").fetchone()

            if case in {"existing_call", "existing_charge", "other_run"}:
                with closing(server.connect()) as db, db:
                    if case == "existing_call":
                        db.execute("UPDATE ai_run SET token_json=?", (json.dumps({"provider_calls": [{}]}),))
                    elif case == "existing_charge":
                        db.execute("UPDATE app_quota_reservation SET status='consumed'")
                    else:
                        db.execute("UPDATE ai_run SET status='success'")
                server._ai_worker(jid)
                generate.assert_not_called()
                with closing(server.connect()) as db:
                    self.assertEqual(db.execute("SELECT status,attempt FROM app_ai_job").fetchone()[:], ("queued", 0))
                    if case == "other_run":
                        self.assertEqual(db.execute("SELECT status FROM ai_run").fetchone()[0], "success")
                        return
                self.assertEqual(server.recover_ai_jobs(), [])
                with closing(server.connect()) as db:
                    self.assertEqual(db.execute("SELECT status FROM app_ai_job").fetchone()[0], "failed")
                    expected = "consumed" if case == "existing_charge" else "unknown"
                    self.assertEqual(db.execute("SELECT status FROM app_quota_reservation").fetchone()[0], expected)
                return

            connect, normalize = server.connect, server.normalize_budgeted_continuation
            hits = []

            def record(statement):
                if case == "claim_write" and statement.startswith("UPDATE app_ai_job SET status='running'"):
                    hits.append("uncommitted")
                    server.stop_ai_workers()

            def traced(*args, **kwargs):
                connection = connect(*args, **kwargs)
                connection.set_trace_callback(record)
                return connection

            def cancel():
                with closing(connect()) as db, db:
                    status, reply = server.request_ai_cancellation(db, jid, "test", by_run=False)
                    self.assertEqual(status, 202)
                    self.assertTrue(reply["cancel_requested"])

            def before(*args, **kwargs):
                result = normalize(*args, **kwargs)
                if jid in server._AI_CANCEL_EVENTS and not hits:
                    with closing(connect()) as db, db:
                        self.assertEqual(db.execute("SELECT status FROM app_ai_job").fetchone()[0], "running")
                        if case in {"unknown", "consumed"}:
                            db.execute("UPDATE app_quota_reservation SET status=? WHERE ai_run_id=?", (case, rid))
                        if case in {"call_record", "clear_record"}:
                            evidence = [{}] if case == "call_record" else []
                            db.execute("UPDATE ai_run SET token_json=? WHERE id=?",
                                       (json.dumps({"provider_calls": evidence}), rid))
                        if case == "later_attempt":
                            db.execute("UPDATE app_ai_job SET attempt=attempt+1 WHERE id=?", (jid,))
                    if case == "cancel_first":
                        cancel()
                    server.stop_ai_workers()
                    if case == "stop_first":
                        cancel()
                    hits.append("committed")
                return result

            with patch.object(server, "connect", side_effect=traced), \
                    patch.object(server, "normalize_budgeted_continuation", side_effect=before):
                server._ai_worker(jid)
            self.assertEqual(hits, ["uncommitted" if case == "claim_write" else "committed"])
            generate.assert_not_called()
            self.assertFalse(server._AI_CANCEL_EVENTS)
            with closing(connect()) as db:
                row = db.execute(
                    "SELECT j.status,j.attempt,a.status,q.status,j.cancel_requested,j.result_json "
                    "FROM app_ai_job j JOIN ai_run a ON a.id=j.ai_run_id "
                    "LEFT JOIN app_quota_reservation q ON q.ai_run_id=a.id WHERE j.id=?", (jid,)
                ).fetchone()
            result = json.loads(row[5] or "{}")
            if case == "later_attempt":
                self.assertEqual(row[:5], ("running", 2, "running", "dispatched", 0))
            elif case in {"cancel_first", "stop_first"}:
                self.assertEqual(row[:5], ("canceled", 1, "canceled", "released", 1))
                self.assertEqual(result["billing_state"], "not_dispatched")
                self.assertFalse(result["safe_to_apply"])
                self.assertEqual(server.recover_ai_jobs(), [])
            elif case in {"unknown", "consumed", "call_record"}:
                charged = "consumed" if case == "consumed" else "unknown"
                self.assertEqual(row[:5], ("failed", 1, "unknown", charged, 0))
                self.assertEqual(result["billing_state"], "usage_reported" if case == "consumed" else "unknown")
                self.assertFalse(result["safe_to_apply"])
                self.assertEqual(server.recover_ai_jobs(), [])
            else:
                reservation = None if case == "offline" else "reserved"
                self.assertEqual(row[:5], ("queued", 0, "queued", reservation, 0))
                self.assertEqual(server.recover_ai_jobs(), [jid])
                generate.return_value = {"mode": "provider", "model": "synthetic", "completion_state": "complete",
                                         "text": "合成候选。", "safe_to_apply": True, "billing_state": "usage_reported",
                                         "usage": {"prompt_tokens": 4, "completion_tokens": 3, "total_tokens": 7}}
                with patch.object(server, "_AI_STOPPING", threading.Event()):
                    server._ai_worker(jid)
                    server._ai_worker(jid)
                    generate.assert_called_once()
                    self.assertEqual(server.recover_ai_jobs(), [])
                    with closing(connect()) as db:
                        self.assertEqual(db.execute("SELECT status,attempt FROM app_ai_job").fetchone()[:],
                                         ("success", 1))


    def test_waiter_does_not_claim_a_job_or_start_a_continuation(self):
        with patch.dict(os.environ, {"MOYU_DB": ":memory:"}, clear=True):
            from backend import server
        entered = threading.Event()
        available = threading.Event()

        def acquire(timeout=None):
            entered.set()
            return available.wait(timeout)

        slots = Mock(acquire=acquire)
        with patch.multiple(server, _AI_STOPPING=threading.Event(), _AI_EXECUTOR=None,
                            _AI_FUTURES={}, _AI_SLOTS=slots), \
                patch.object(server, "_process_ai_job_claimed") as claim, \
                patch.object(server, "connect", side_effect=AssertionError("no DB")) as connect, \
                patch.object(server.writing_agent, "advance_ready") as advance:
            self.assertTrue(server.start_ai_worker("waiting"))
            try:
                self.assertTrue(entered.wait(2))
                waiter = server._AI_FUTURES["waiting"]
                server.stop_ai_workers()
                server.stop_ai_workers()
                self.assertFalse(server.start_ai_worker("late"))
                waiter.result(timeout=2)
            finally:
                available.set()
                server._AI_EXECUTOR.shutdown(wait=True)
            self.assertFalse(server._AI_FUTURES)
            slots.release.assert_not_called()
            claim.assert_not_called()
            connect.assert_not_called()
            advance.assert_not_called()

    def test_automatic_dispatch_stop_preserves_metering(self):
        # The real provider and ledger run against an in-memory HTTP transport.
        # Stop at each side of the durable intent, including an HTTP 400 retry.
        with tempfile.TemporaryDirectory(prefix="moyu-dispatch-") as folder:
            root = Path(folder).resolve()
            with patch.dict(os.environ, {"HOME": folder, "USERPROFILE": folder, "MOYU_DB": str(root / "queue.db"),
                                         "MOYU_CREDENTIALS_DIR": str(root / "credentials")}, clear=True):
                from backend import moyu_provider, moyu_quota, server

                for phase in ("before_connect", "connect", "intent", "retry", "retry_intent",
                              "sent", "normal_retry", "manual"):
                    with self.subTest(phase=phase), \
                            patch.multiple(server, DB_PATH=root / (phase + ".db"),
                                           _AI_STOPPING=threading.Event(), _AI_EXECUTOR=None), \
                            patch.object(moyu_provider, "_LEARNED_OUTPUT_CEILINGS", {}):
                        self._dispatch_case(server, moyu_provider, moyu_quota, phase)

    def _dispatch_case(self, server, provider, quota, phase):
        server.init_db()
        with closing(server.connect()) as db, db:
            chapter = server.chapter_rows(db)[0]["id"]
            context, _ = server.ai_context(db, chapter)
            cfg = {**server.ai_settings(db), "base_url": "http://127.0.0.1:1/v1", "model": "synthetic"}
            job = server.create_ai_job(db, "continue", context, "合成续写", "text", max_tokens=8192,
                                       provider_config=cfg, manual=phase == "manual")

        def read_state():
            with closing(server.connect()) as db:
                row = db.execute(
                    "SELECT j.status,j.attempt,a.status,q.status,a.token_json,a.consent_json "
                    "FROM app_ai_job j JOIN ai_run a ON a.id=j.ai_run_id "
                    "JOIN app_quota_reservation q ON q.ai_run_id=a.id WHERE j.id=?",
                    (job["id"],)).fetchone()
                return tuple(row[:4]), json.loads(row[4]), json.loads(row[5])

        real_intent = quota.RequestLedger._before_send
        intents, requests = [], []

        def record(ledger, audit):
            real_intent(ledger, audit)
            intents.append(audit["request_id"])
            if (phase in {"intent", "manual"} and len(intents) == 1) or (phase == "retry_intent" and len(intents) == 2):
                server.stop_ai_workers()

        def request(_method, _path, *, body, headers):
            requests.append((headers["X-Client-Request-Id"], json.loads(body)["max_tokens"]))
            if phase == "sent":
                server.stop_ai_workers()

        def reply():
            reject = phase in {"retry", "retry_intent", "normal_retry"} and len(requests) == 1
            if reject and phase == "retry":
                server.stop_ai_workers()
            response = Mock(status=400 if reject else 200, fp=None, length=0)
            response.getheader.return_value = ""
            response.read.return_value = b'{"error":{"message":"max_tokens valid range 1 to 4096"}}'
            response.read1.side_effect = [json.dumps({
                "choices": [{"finish_reason": "stop", "message": {"content": "合成文字。"}}],
                "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
            }).encode(), b""]
            return response

        interrupted = False

        def connection(*args, **kwargs):
            nonlocal interrupted
            if phase == "before_connect" and not interrupted:
                interrupted = True
                server.stop_ai_workers()
            wire = Mock(sock=None)
            if phase == "connect" and not interrupted:
                interrupted = True
                wire.connect.side_effect = server.stop_ai_workers
            wire.request.side_effect = request
            wire.getresponse.side_effect = reply
            return wire

        with patch.object(quota.RequestLedger, "_before_send", record), \
                patch.object(provider.http.client, "HTTPConnection", side_effect=connection):
            if phase == "manual":
                server.process_ai_job(job["id"])
            else:
                server._ai_worker(job["id"])
            state, tokens, consent = read_state()
            if phase in {"before_connect", "connect", "intent"}:
                self.assertEqual(requests, [])
                self.assertEqual(len(intents), int(phase == "intent"))
                self.assertEqual(state, ("queued", 0, "queued", "reserved"))
                self.assertFalse(tokens.get("provider_calls"))
                self.assertEqual(server.recover_ai_jobs(), [job["id"]])
                with patch.object(server, "_AI_STOPPING", threading.Event()):
                    server._ai_worker(job["id"])
                state, tokens, consent = read_state()
            if phase in {"retry", "retry_intent"}:
                self.assertEqual(requests, [(job["ai_run_id"], 8192)])
                self.assertEqual(len(intents), 1 if phase == "retry" else 2)
                self.assertEqual(state, ("failed", 1, "unknown", "unknown"))
                self.assertEqual(consent["billing_state"], "unknown")
                self.assertEqual([r["request_id"] for r in tokens["provider_calls"]], [job["ai_run_id"]])
                self.assertEqual(tokens["provider_calls"][0]["http_status"], 400)
            elif phase == "normal_retry":
                self.assertEqual([count for _, count in requests], [8192, 4096])
                self.assertEqual(len(tokens["provider_calls"]), 2)
                self.assertEqual(state[0], "success")
            else:
                self.assertEqual(requests, [(job["ai_run_id"], 8192)])
                self.assertEqual(state, ("success", 1, "success", "consumed"))
                self.assertEqual(consent["billing_state"], "usage_reported")
            self.assertEqual(server.recover_ai_jobs(), [])
            with closing(server.connect()) as db:
                _, start, end = quota.day_window()
                self.assertEqual(quota.used_count(db, server.project_id(), start, end), len(requests))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--child"]:
        raise SystemExit(exercise_child(float(sys.argv[2])))
    unittest.main(verbosity=2)
