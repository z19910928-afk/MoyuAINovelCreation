"""One durable successor and one dispatch across both original-retry routes."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import queue_recovery_fixtures as queue  # noqa: E402


class RetryIdempotencyTests(unittest.TestCase):
    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-retry-")))
        self.enterContext(patch.dict(os.environ, {
            "PATH": os.environ.get("PATH", ""), "HOME": str(home), "USERPROFILE": str(home),
            "MOYU_DB": str(home / "book.sqlite3"), "MOYU_CREDENTIALS_DIR": str(home / "keys"),
            "MOYU_BACKUP_DIR": str(home / "backups"), "MOYU_AUTO_BACKUP": "0",
            "MOYU_AI_BASE_URL": "http://127.0.0.1:1/v1", "MOYU_AI_MODEL": "synthetic",
        }, clear=True))
        from backend import moyu_studio_ext, server
        self.enterContext(patch.object(server, "DB_PATH", home / "book.sqlite3"))
        self.enterContext(patch.object(queue, "service", server, create=True))
        self.enterContext(patch.object(server, "call_ai_provider", side_effect=AssertionError("no network")))
        self.dispatch = self.enterContext(patch.object(server, "start_ai_worker"))
        moyu_studio_ext.install(server)
        server.init_db()
        self.server = server
        status, original = queue.post("/api/ai/queue", {"task": "continue", "manual": True})
        self.assertEqual(status, 202, original)
        self.assertEqual(queue.post(f"/api/ai/jobs/{original['id']}/cancel")[0], 200)
        self.original = original
        self.jobs = f"/api/ai/jobs/{original['id']}/retry"
        self.runs = f"/api/ai/runs/{original['ai_run_id']}/retry"

    def successors(self):
        with closing(self.server.connect()) as conn:
            return [tuple(row) for row in conn.execute(
                "SELECT j.id,j.attempt,q.status FROM app_ai_job j "
                "LEFT JOIN app_quota_reservation q ON q.ai_run_id=j.ai_run_id "
                "WHERE j.retry_of=? ORDER BY j.rowid", (self.original["ai_run_id"],))]

    def test_parallel_clicks_have_one_receipt_one_dispatch_and_one_reservation(self):
        gate = threading.Barrier(4)

        def submit(_):
            gate.wait(timeout=5)
            return queue.post(self.jobs, {"mode": "original"})

        with ThreadPoolExecutor(max_workers=4) as pool:
            replies = list(pool.map(submit, range(4)))
        self.assertEqual([status for status, _ in replies], [202] * 4)
        job = replies[0][1]
        self.assertEqual(len({item["id"] for _, item in replies}), 1)
        self.assertEqual(sum(bool(item.get("idempotent")) for _, item in replies), 3)
        for _, item in replies:
            self.assertTrue({"retry_consent", "context_json", "instruction", "run_status"}.isdisjoint(item))
        self.assertEqual(self.successors(), [(job["id"], 0, "reserved")])
        self.assertEqual(queue.post(self.jobs, {"task": "scene"})[0], 409)
        self.assertEqual(queue.post(self.jobs, {"stream": False})[0], 400)
        status, pending = queue.post(self.runs)
        self.assertEqual((status, pending["id"], pending["status"]), (409, job["id"], "queued"))
        self.dispatch.assert_called_once_with(job["id"])

    def test_legacy_call_racing_queue_reuses_running_then_finished_result(self):
        started, release = threading.Event(), threading.Event()

        def generate(*args, **kwargs):
            started.set()
            self.assertTrue(release.wait(5))
            return queue.synthetic_reply()

        with patch.object(self.server, "generate_ai", side_effect=generate) as model, \
                ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(queue.post, self.runs)
            try:
                self.assertTrue(started.wait(5))
                status, job = queue.post(self.jobs)
                self.assertEqual((status, job["status"], job["idempotent"]), (202, "running", True))
                self.assertEqual(queue.post(self.runs)[0], 409)
            finally:
                release.set()
            status, completed = first.result(timeout=5)
            self.assertEqual((status, completed["ai_run_id"]), (200, job["ai_run_id"]))
            status, replay = queue.post(self.runs)
            self.assertEqual((status, replay["idempotent"], replay["text"]), (200, True, completed["text"]))
            self.assertEqual(queue.post(self.jobs)[1]["status"], "success")
            self.assertEqual(self.successors(), [(job["id"], 1, "consumed")])
            model.assert_called_once()
            self.dispatch.assert_not_called()

    def test_retry_again_targets_the_last_canceled_job_only(self):
        status, child = queue.post(self.jobs)
        self.assertEqual(status, 202)
        self.assertEqual(queue.post(f"/api/ai/jobs/{child['id']}/cancel")[0], 200)
        self.assertEqual(queue.post(self.jobs)[1]["id"], child["id"])
        self.assertEqual(queue.post(self.runs)[0], 409)
        path = f"/api/ai/jobs/{child['id']}/retry"
        status, later = queue.post(path)
        self.assertEqual((status, later["retry_of"]), (202, child["ai_run_id"]))
        self.assertEqual(queue.post(path)[1]["id"], later["id"])
        self.assertEqual(self.dispatch.call_count, 2)
        self.assertEqual(self.successors(), [(child["id"], 0, "released")])

    def test_legacy_multiple_children_are_preserved_and_unknown_billing_stays_blocked(self):
        _, first = queue.post(self.jobs)
        _, other = queue.post("/api/ai/queue", {"task": "continue", "manual": True})
        with closing(self.server.connect()) as conn, conn:
            # Simulate an older database with two retry rows. Do not rewrite either on replay.
            conn.execute("UPDATE app_ai_job SET retry_of=? WHERE id=?",
                         (self.original["ai_run_id"], other["id"]))
        before = self.successors()
        self.assertEqual([row[0] for row in before], [first["id"], other["id"]])
        self.assertEqual(queue.post(self.jobs)[1]["id"], other["id"])
        self.assertEqual(self.successors(), before)
        reply = {**queue.synthetic_reply(), "billing_state": "unknown", "safe_to_apply": False}
        with patch.object(self.server, "generate_ai", return_value=reply):
            self.assertEqual(self.server.process_ai_job(other["id"])["status"], "failed")
        for endpoint in (self.runs, self.jobs):
            status, rejected = queue.post(endpoint)
            self.assertEqual(status, 409)
            self.assertIn("费用", rejected["error"])
        self.assertEqual(len(self.successors()), 2)
        self.dispatch.assert_called_once_with(first["id"])


if __name__ == "__main__":
    unittest.main()
