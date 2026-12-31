"""Queue races and process ownership using isolated SQLite and synthetic output."""

from __future__ import annotations

import io
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from email.message import Message
from pathlib import Path
from unittest.mock import call, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# Bind a real loopback listener, but never accept requests or call a provider.
# Both entry points still execute their actual startup and recovery code.
CHILD = """
import json, os, sys
from unittest.mock import patch
from backend import moyu_auto_backup, server
from desktop import service_entry

def hold(httpd, poll_interval=0.5):
    # Keep the real server signature and verify the desktop shutdown bound.
    if sys.argv[1] == "desktop":
        assert 0 < poll_interval <= 0.1, poll_interval
    print(json.dumps({"port": httpd.server_port, "jobs": [c.args[0] for c in worker.call_args_list]}),
          flush=True)
    if sys.stdin.readline().strip() == "interrupt":
        os._exit(23)

with patch.object(server, "start_ai_worker") as worker, \\
     patch.object(server.ThreadingHTTPServer, "serve_forever", hold), \\
     patch.object(moyu_auto_backup, "start_scheduler") as backups:
    if sys.argv[1] == "desktop":
        code = service_entry.main()
        if code:
            assert not worker.called and not backups.called
        raise SystemExit(code)
    server.main()
"""


class SimulatedExit(BaseException):
    """Stop after a committed claim, without executing normal completion."""


def post(path, payload=None):
    handler = object.__new__(service.Handler)
    handler.path = path
    handler.command = "POST"
    handler.headers = Message()
    handler.headers["Host"] = "127.0.0.1"
    handler.headers["Content-Type"] = "application/json"
    handler.headers["X-Moyu-Project"] = service.project_id()
    handler.headers["X-Moyu-Branch"] = service.branch_id()
    raw = json.dumps(payload or {}).encode()
    handler.headers["Content-Length"] = str(len(raw))
    handler.rfile, handler.wfile = io.BytesIO(raw), io.BytesIO()
    handler.send_response = lambda status: setattr(handler, "status", status)
    handler.send_header = lambda *_: None
    handler.end_headers = lambda: None
    handler.do_POST()
    return handler.status, json.loads(handler.wfile.getvalue())


def synthetic_reply():
    return {
        "mode": "provider", "model": "synthetic", "completion_state": "complete",
        "text": "合成候选。", "safe_to_apply": True, "billing_state": "usage_reported",
        "usage": {"prompt_tokens": 4, "completion_tokens": 3, "total_tokens": 7},
    }


class QueueRecoveryTests(unittest.TestCase):
    def setUp(self):
        global service, desktop
        tmp = tempfile.TemporaryDirectory(prefix="moyu-queue-recovery-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.database = self.root / "moyu.sqlite3"
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("MOYU_", "LANGSMITH_", "LANGCHAIN_", "OPENAI_", "ANTHROPIC_"))}
        env.update(HOME=tmp.name, USERPROFILE=tmp.name, MOYU_DB=str(self.database),
                   MOYU_CREDENTIALS_DIR=str(self.root / "credentials"),
                   MOYU_BACKUP_DIR=str(self.root / "backups"), MOYU_AUTO_BACKUP="0",
                   MOYU_HOST="127.0.0.1", MOYU_PORT="0", LANGSMITH_TRACING="false")
        self.enterContext(patch.dict(os.environ, env, clear=True))
        from backend import moyu_studio_ext, server
        from desktop import service_entry
        service, desktop = server, service_entry
        self.enterContext(patch.object(service, "DB_PATH", self.database))
        self.enterContext(patch.object(service, "HOST", "127.0.0.1"))
        self.enterContext(patch.object(service, "PORT", 0))
        self.enterContext(patch.object(service, "call_ai_provider", side_effect=AssertionError("no network")))
        moyu_studio_ext.install(service)
        service.init_db()
        with closing(service.connect()) as conn:
            self.chapter = service.chapter_rows(conn)[0]["id"]

    def enqueue(self, *, remote=False, path="/api/ai/queue", **options):
        config = {"MOYU_AI_BASE_URL": "http://127.0.0.1:1/v1" if remote else "",
                  "MOYU_AI_MODEL": "synthetic" if remote else ""}
        with patch.dict(os.environ, config), patch.object(service, "start_ai_worker") as dispatch:
            status, job = post(path, {"task": "continue", "chapter_id": self.chapter, **options})
        self.assertEqual(status, 202, job)
        self.assertEqual(dispatch.called, job["auto_started"])
        self.assertEqual(self.state(job)["quota"], "reserved" if remote else None)
        return job

    def state(self, job):
        with closing(service.connect()) as conn:
            row = conn.execute(
                "SELECT j.status,j.attempt,j.cancel_requested,j.result_json,j.finished_at,"
                "a.status AS run,a.consent_json,a.ended_at,a.token_json,q.status AS quota "
                "FROM app_ai_job j JOIN ai_run a ON a.id=j.ai_run_id "
                "LEFT JOIN app_quota_reservation q ON q.ai_run_id=a.id WHERE j.id=?",
                (job["id"],),
            ).fetchone()
            data = dict(row)
            data["events"] = [item[0] for item in conn.execute(
                "SELECT event_type FROM event_log WHERE aggregate_id=? ORDER BY rowid", (job["ai_run_id"],))]
            data["chunks"] = [item[0] for item in conn.execute(
                "SELECT text FROM app_ai_chunk WHERE ai_run_id=? ORDER BY seq", (job["ai_run_id"],))]
        data["consent"] = json.loads(data.pop("consent_json"))
        data["result"] = json.loads(data.pop("result_json") or "{}")
        return data

    @staticmethod
    def cancel(job, route):
        key = "id" if route == "jobs" else "ai_run_id"
        return post(f"/api/ai/{route}/{job[key]}/cancel")

    def interrupt(self, job, *, cancel=False):
        def crash(*args, **kwargs):
            kwargs["on_chunk"]({"text": "部分合成片段", "seq": 1})
            if cancel:
                self.assertEqual(self.cancel(job, "jobs")[0], 202)
            raise SimulatedExit

        with patch.object(service, "generate_ai", side_effect=crash), self.assertRaises(SimulatedExit):
            service.process_ai_job(job["id"])

    def assert_canceled(self, job, run="canceled", quota=None):
        state = self.state(job)
        self.assertEqual((state["status"], state["run"], state["quota"]), ("canceled", run, quota))
        self.assertEqual(state["cancel_requested"], 1)
        self.assertTrue(state["finished_at"] and state["ended_at"])
        self.assertFalse(state["consent"]["safe_to_apply"])
        self.assertFalse(state["result"]["safe_to_apply"])
        self.assertEqual(state["result"]["completion_state"], "canceled")
        self.assertNotIn("ai_run.success", state["events"])

    def test_both_cancel_routes_win_before_late_paid_result(self):
        for route in ("jobs", "runs"):
            with self.subTest(route=route):
                self.check_cancel_first(route)

    def check_cancel_first(self, route):
        finish = service.finish_ai_job
        job = self.enqueue(remote=True, manual=True)
        with closing(service.connect()) as conn:
            before = service.chapter_rows(conn)[0]["revision_id"]
        arrived, release = threading.Event(), threading.Event()

        def paused_finish(*args, **kwargs):
            arrived.set()
            self.assertTrue(release.wait(5))
            return finish(*args, **kwargs)

        with patch.object(service, "generate_ai", return_value=synthetic_reply()), \
                patch.object(service, "finish_ai_job", side_effect=paused_finish), \
                ThreadPoolExecutor(max_workers=1) as pool:
            worker = pool.submit(service.process_ai_job, job["id"])
            try:
                self.assertTrue(arrived.wait(5))
                for _ in range(2):
                    status, payload = self.cancel(job, route)
                    self.assertEqual(status, 202)
                    self.assertTrue(payload["cancel_requested"])
            finally:
                release.set()
            self.assertEqual(worker.result(timeout=5)["status"], "canceled")
        self.assert_canceled(job, quota="consumed")
        state = self.state(job)
        self.assertEqual(state["events"].count("ai_run.cancel_requested"), 1)
        self.assertEqual(state["chunks"], ["合成候选。"])
        self.assertEqual(state["result"]["usage"]["total_tokens"], 7)
        status, rejected = post(f"/api/ai/runs/{job['ai_run_id']}/apply")
        self.assertEqual(status, 400)
        self.assertIn("不能采纳", rejected["error"])
        with closing(service.connect()) as conn:
            self.assertEqual(service.chapter_rows(conn)[0]["revision_id"], before)
        self.assertEqual(self.cancel(job, route)[0], 409)
        self.assertEqual(self.state(job), state)

    def test_both_cancel_routes_lose_during_locked_completion(self):
        for route in ("jobs", "runs"):
            with self.subTest(route=route):
                self.check_finish_first(route)

    def check_finish_first(self, route):
        validate = service.validate_material_source
        connect = service.connect
        job = self.enqueue(remote=True, manual=True)
        generated, locked, competing = threading.Event(), threading.Event(), threading.Event()

        def generate(*args, **kwargs):
            generated.set()
            return synthetic_reply()

        def hold_decision(conn, *args, **kwargs):
            if generated.is_set() and not locked.is_set():
                self.assertTrue(conn.in_transaction)
                locked.set()
                self.assertTrue(competing.wait(5))
            return validate(conn, *args, **kwargs)

        def traced_connect(**kwargs):
            conn = connect(**kwargs)
            if locked.is_set():
                conn.set_trace_callback(lambda sql: competing.set()
                                        if sql.startswith(("INSERT", "BEGIN IMMEDIATE")) else None)
            return conn

        with patch.object(service, "generate_ai", side_effect=generate), \
                patch.object(service, "validate_material_source", side_effect=hold_decision), \
                patch.object(service, "connect", side_effect=traced_connect), \
                ThreadPoolExecutor(max_workers=1) as pool:
            worker = pool.submit(service.process_ai_job, job["id"])
            self.assertTrue(locked.wait(5))
            status, payload = self.cancel(job, route)
            self.assertEqual((status, payload["status"]), (409, "success"))
            self.assertEqual(worker.result(timeout=5)["status"], "success")
        state = self.state(job)
        self.assertEqual((state["run"], state["quota"], state["cancel_requested"]),
                         ("success", "consumed", 0))
        self.assertNotIn("ai_run.cancel_requested", state["events"])

    def test_queued_cancel_and_late_completion_are_idempotent(self):
        for route in ("jobs", "runs"):
            job = self.enqueue(remote=True, manual=True)
            with closing(service.connect()) as conn:
                stale = conn.execute("SELECT * FROM app_ai_job WHERE id=?", (job["id"],)).fetchone()
            self.assertEqual(self.cancel(job, route)[0], 200)
            self.assert_canceled(job, quota="released")
            before = self.state(job)
            with closing(service.connect()) as conn, conn:
                answer = service.finish_ai_job(conn, stale, synthetic_reply(), None, 10)
            self.assertEqual(answer["status"], "canceled")
            self.assertEqual(self.state(job), before)

    def test_recover_canceled_offline_or_external_keeps_chunks_and_billing(self):
        for remote in (False, True):
            job = self.enqueue(remote=remote, manual=True)
            self.interrupt(job, cancel=True)
            prior = self.state(job)
            self.assertEqual(prior["status"], "running")
            self.assertFalse(prior["consent"]["manual_start"])
            self.assertEqual(service.recover_ai_jobs(), [])
            self.assert_canceled(job, "unknown" if remote else "canceled", "unknown" if remote else None)
            state = self.state(job)
            self.assertEqual(state["chunks"], ["部分合成片段"])
            self.assertEqual(state["token_json"], prior["token_json"])
            self.assertEqual(state["consent"]["billing_state"], "unknown" if remote else "not_dispatched")
            self.assertEqual(service.recover_ai_jobs(), [])
            self.assertEqual(post("/api/ai/queue/drain")[1]["processed"], 0)
            self.assertEqual(self.state(job), state)
            if remote:
                self.assertEqual(post(f"/api/ai/jobs/{job['id']}/retry")[0], 409)

    def test_historical_canceled_queue_is_finalized(self):
        job = self.enqueue(manual=True)
        with closing(service.connect()) as conn, conn:
            conn.execute("UPDATE app_ai_job SET cancel_requested=1 WHERE id=?", (job["id"],))
        self.assertEqual(service.recover_ai_jobs(), [])
        self.assert_canceled(job)

    def test_stale_queue_cannot_rewrite_a_settled_run_or_charge(self):
        completed, canceled = self.enqueue(remote=True, manual=True), self.enqueue(remote=True, manual=True)
        with patch.object(service, "generate_ai", return_value=synthetic_reply()):
            self.assertEqual(service.process_ai_job(completed["id"])["status"], "success")
        self.assertEqual(self.cancel(canceled, "runs")[0], 200)
        for job in (completed, canceled):
            before = self.state(job)
            with closing(service.connect()) as conn, conn:
                conn.execute("UPDATE app_ai_job SET status='queued',finished_at=NULL,cancel_requested=0 "
                             "WHERE id=?", (job["id"],))
            self.assertEqual(service.recover_ai_jobs(), [])
            self.assertEqual(self.state(job), before)
            self.assertEqual(service.recover_ai_jobs(), [])
            self.assertEqual(self.state(job), before)

    def test_late_attempt_cannot_finish_the_recovered_worker(self):
        job = self.enqueue(manual=True)
        self.interrupt(job)
        with closing(service.connect()) as conn:
            prior = conn.execute("SELECT * FROM app_ai_job WHERE id=?", (job["id"],)).fetchone()
        self.assertEqual(service.recover_ai_jobs(), [job["id"]])
        self.interrupt(job)
        second = self.state(job)
        self.assertEqual(second["attempt"], 2)
        with closing(service.connect()) as conn, conn:
            outcome = service.finish_ai_job(conn, prior, synthetic_reply(), None, 5)
        self.assertEqual(outcome["status"], "running")
        self.assertEqual(self.state(job), second)

    def test_foreign_project_cannot_cancel_or_recover_another_book(self):
        job = self.enqueue(remote=True, manual=True)
        self.interrupt(job)
        original = self.state(job)
        with closing(service.connect()) as conn, conn:
            other = service.new_project(conn, {"title": "合成测试作品"})["project"]
            scope = service.workspace.resolve_scope(conn, other["id"], other["branch_id"])
        with service.workspace.use_scope(*scope):
            for route in ("jobs", "runs"):
                self.assertEqual(self.cancel(job, route)[0], 404)
            self.assertEqual(service.recover_ai_jobs(), [])
        self.assertEqual(self.state(job), original)

    def test_manual_survives_both_launchers_and_cannot_be_auto_claimed(self):
        manual = self.enqueue(remote=True, manual=True)
        synchronous = self.enqueue(remote=True, path="/api/ai", manual=True)
        deferred = self.enqueue(remote=True, defer=True)
        ordinary = self.enqueue()
        self.assertFalse(manual["auto_started"])
        self.assertFalse(synchronous["auto_started"])
        self.assertFalse(deferred["auto_started"])
        self.assertTrue(ordinary["auto_started"])
        with patch.object(service, "start_ai_worker") as dispatch, \
                patch.object(service, "generate_ai", return_value=synthetic_reply()) as generate:
            service.resume_saved_work()
            desktop.resume_saved_work(service)
            self.assertEqual(dispatch.call_args_list, [call(deferred["id"]), call(ordinary["id"])] * 2)
            service._ai_worker(manual["id"])
            generate.assert_not_called()
            self.assertEqual(self.state(manual)["attempt"], 0)
            self.assertEqual(post(f"/api/ai/jobs/{manual['id']}/process")[1]["status"], "success")
            self.assertFalse(self.state(manual)["consent"]["manual_start"])
            self.assertEqual(generate.call_count, 1)
            for job in (deferred, ordinary):
                self.assertEqual(self.cancel(job, "jobs")[0], 200)
            self.assertEqual(post("/api/ai/queue/drain")[1]["processed"], 1)
            self.assertEqual(self.state(synchronous)["status"], "success")
            self.assertEqual(generate.call_count, 2)

    def test_missing_old_start_intent_keeps_paid_work_on_hold(self):
        offline, paid = self.enqueue(defer=True), self.enqueue(remote=True, defer=True)
        for job in (offline, paid):
            consent = self.state(job)["consent"]
            del consent["manual_start"]
            with closing(service.connect()) as conn, conn:
                conn.execute("UPDATE ai_run SET consent_json=? WHERE id=?",
                             (json.dumps(consent), job["ai_run_id"]))
        for _ in range(2):
            self.assertEqual(service.recover_ai_jobs(), [offline["id"]])
            self.assertTrue(self.state(paid)["consent"]["manual_start"])
        self.assertEqual(self.cancel(paid, "jobs")[0], 200)
        self.assert_canceled(paid, quota="released")

    def test_port_conflict_precedes_database_initialization_and_backups(self):
        from backend import moyu_auto_backup
        job = self.enqueue()
        self.interrupt(job)
        before = self.state(job)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            with patch.object(service, "PORT", listener.getsockname()[1]), \
                    patch.object(service, "init_db") as init, \
                    patch.object(service, "start_ai_worker") as dispatch, \
                    patch.object(moyu_auto_backup, "start_scheduler") as scheduler, \
                    self.assertRaises(OSError):
                service.main()
        init.assert_not_called()
        dispatch.assert_not_called()
        scheduler.assert_not_called()
        self.assertEqual(self.state(job), before)

    def test_source_and_desktop_share_ownership_until_process_exit(self):
        from backend import moyu_auto_backup
        from backend.moyu_service_lock import DatabaseInUse

        environment = dict(os.environ, MOYU_DESKTOP_DATA_DIR=str(self.root),
                           MOYU_DESKTOP_TOKEN=secrets.token_urlsafe(40), MOYU_DESKTOP_PORT="0",
                           MOYU_DESKTOP_PARENT_PIPE="0", MOYU_AUTO_BACKUP="1")
        command = [sys.executable, "-B", "-c", CHILD]
        offline = self.enqueue(manual=True)
        paid = self.enqueue(remote=True, manual=True)
        held = self.enqueue(remote=True, manual=True)
        with subprocess.Popen(command + ["source"], cwd=ROOT, env=environment, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as owner:
            try:
                info = json.loads(next(line for line in owner.stdout if line.startswith("{")))
                self.assertEqual(info["jobs"], [])
                self.interrupt(offline)
                self.interrupt(paid)
                original = [self.state(item) for item in (offline, paid, held)]
                with patch.object(service, "init_db") as init, \
                        patch.object(service, "start_ai_worker") as dispatch, \
                        patch.object(service.ThreadingHTTPServer, "serve_forever") as serve, \
                        patch.object(moyu_auto_backup, "start_scheduler") as scheduler:
                    with patch.object(service, "PORT", info["port"]), self.assertRaises(OSError):
                        service.main()
                    with self.assertRaises(DatabaseInUse):
                        service.main()
                    init.assert_not_called()
                    dispatch.assert_not_called()
                    scheduler.assert_not_called()
                    serve.assert_not_called()
                duplicate = subprocess.run(command + ["desktop"], cwd=ROOT, env=environment,
                                           input="", capture_output=True, text=True, timeout=20, check=False)
                self.assertEqual(duplicate.returncode, 1, duplicate.stderr)
                self.assertIn('"code":"startup_failed"', duplicate.stderr)
                self.assertNotIn("moyu-ready", duplicate.stdout)
                self.assertEqual([self.state(item) for item in (offline, paid, held)], original)
            finally:
                owner.communicate("interrupt\n", timeout=12)
        self.assertEqual(owner.returncode, 23)
        # A hard exit must release the lock without deleting its sidecar.
        restart = subprocess.run(command + ["desktop"], cwd=ROOT, env=environment,
                                 input="normal\n", capture_output=True, text=True, timeout=20, check=False)
        self.assertEqual(restart.returncode, 0, restart.stderr)
        self.assertEqual(json.loads(restart.stdout.splitlines()[-1])["jobs"], [offline["id"]])
        self.assertEqual(self.state(offline)["status"], "queued")
        self.assertEqual(self.state(paid)["run"], "unknown")
        self.assertEqual(self.state(paid)["quota"], "unknown")
        self.assertEqual(self.state(held)["attempt"], 0)
        # A clean desktop exit must also allow immediate source restart.
        again = subprocess.run(command + ["source"], cwd=ROOT, env=environment,
                               input="normal\n", capture_output=True, text=True, timeout=20, check=False)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(json.loads(again.stdout.splitlines()[-1])["jobs"], [offline["id"]])
        self.assertEqual(self.state(held)["quota"], "reserved")


if __name__ == "__main__":
    unittest.main()
