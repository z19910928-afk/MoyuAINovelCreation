"""Small in-process queue/quota regressions. No sockets, credentials, services or real profiles."""
from __future__ import annotations

from contextlib import closing
from io import BytesIO
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if __name__ == "__main__" and len(sys.argv) > 1 and not sys.argv[1].startswith("-"):
    ROOT = Path(sys.argv.pop(1)).resolve()
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]


def offline(event, args):
    if event in {"socket.connect", "socket.bind", "socket.getaddrinfo", "subprocess.Popen"}:
        raise AssertionError("network/service unavailable in isolated regression")


class SyntheticResponse(BytesIO):
    status = 200
    length = 0

    def __init__(self):
        super().__init__(json.dumps({
            "model": "synthetic",
            "choices": [{"message": {"role": "assistant", "content": "合成候选。"}, "finish_reason": "stop"}],
            "usage": {"total_tokens": 7},
        }).encode())

    def getheader(self, key, default=None):
        return "application/json" if key == "Content-Type" else default


class QueueQuotaGuards(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-queue-quota-")))
        self.enterContext(patch.dict(os.environ, {
            "PATH": "/usr/bin:/bin", "HOME": str(root), "USERPROFILE": str(root),
            "TMPDIR": str(root), "MOYU_DB": str(root / "synthetic.sqlite3"),
            "MOYU_CREDENTIALS_DIR": str(root / "keys"), "MOYU_BACKUP_DIR": str(root / "backups"),
            "MOYU_AUTO_BACKUP": "0", "MOYU_AI_DAILY_QUOTA": "1",
        }, clear=True))
        from backend import moyu_provider, moyu_studio_ext, server
        import queue_recovery_fixtures as queue
        self.enterContext(patch.object(server, "DB_PATH", root / "synthetic.sqlite3"))
        self.enterContext(patch.object(queue, "service", server, create=True))
        self.enterContext(patch.object(server, "start_ai_worker", side_effect=AssertionError("no task scheduling")))
        transport = self.enterContext(patch.object(moyu_provider.http.client, "HTTPConnection"))
        transport.return_value.sock = None
        transport.return_value.getresponse.side_effect = SyntheticResponse
        self.send = transport.return_value.request
        moyu_studio_ext.install(server)
        server.init_db()
        self.server = server
        self.post = queue.post

    def quota(self):
        with closing(self.server.connect()) as conn:
            info = self.server.ai_quota_snapshot(conn)
            start, end = self.server.moyu_quota.day_window()[1:]
            count = self.server.moyu_quota.used_count(conn, self.server.project_id(), start, end)
            self.assertEqual(info["used_runs"], count)
            return info["used_runs"], info["reserved_runs"], info["remaining_runs"]

    def enqueue(self):
        return self.post("/api/ai/queue", {"task": "continue", "manual": True})

    def select_synthetic(self, limit):
        os.environ.update(MOYU_AI_BASE_URL="http://127.0.0.1:1/v1", MOYU_AI_MODEL="synthetic",
                          MOYU_AI_DAILY_QUOTA=str(limit))

    def test_offline_hold_does_not_spend_first_online_slot(self):
        status, saved = self.enqueue()
        self.assertEqual(status, 202)
        before = self.quota()
        self.select_synthetic(1)
        status, pending = self.enqueue()
        self.send.assert_not_called()
        self.assertEqual((before, status), ((0, 0, 1), 202), pending.get("error"))
        self.assertEqual(self.quota(), (1, 1, 0))
        self.assertEqual(self.enqueue()[0], 429)
        result = self.server.process_ai_job(saved["id"])
        self.assertEqual(result["result"]["billing_state"], "not_dispatched")
        self.send.assert_not_called()
        self.assertEqual(self.quota(), (1, 1, 0))

    def test_legacy_or_uncertain_work_remains_counted(self):
        # Only clear offline evidence can exempt an unreserved, unfinished job.
        status, job = self.enqueue()
        self.assertEqual(status, 202)
        run_id = job["ai_run_id"]
        with closing(self.server.connect()) as conn, conn:
            conn.execute("UPDATE ai_run SET consent_json='{}' WHERE id=?", (run_id,))
        self.assertEqual(self.quota(), (1, 0, 0))
        with closing(self.server.connect()) as conn, conn:
            conn.execute("UPDATE ai_run SET status='unknown',consent_json=? WHERE id=?",
                         (json.dumps({"provider_config": {"base_url": "", "model": ""}}), run_id))
        self.assertEqual(self.quota(), (1, 0, 0))
        self.send.assert_not_called()

    def test_uncertain_reservation_blocks_retry_and_new_work(self):
        self.select_synthetic(1)
        status, job = self.enqueue()
        self.assertEqual(status, 202)
        with closing(self.server.connect()) as conn, conn:
            conn.execute("UPDATE app_quota_reservation SET status='dispatched' WHERE ai_run_id=?",
                         (job["ai_run_id"],))
        self.assertEqual(self.server.recover_ai_jobs(), [])
        self.assertEqual(self.quota(), (1, 0, 0))
        self.assertEqual(self.enqueue()[0], 429)
        for kind, identifier in (("jobs", job["id"]), ("runs", job["ai_run_id"])):
            status, rejected = self.post(f"/api/ai/{kind}/{identifier}/retry")
            self.assertEqual(status, 409)
            self.assertIn("计费", rejected["error"])
        self.send.assert_not_called()

    def test_reduced_limit_checked_before_first_send_of_existing_job(self):
        self.select_synthetic(2)
        first_status, first = self.enqueue()
        second_status, second = self.enqueue()
        self.assertEqual((first_status, second_status), (202, 202))
        result = self.server.process_ai_job(first["id"])
        self.assertEqual(result["status"], "success", result.get("error"))
        self.assertEqual(self.quota(), (2, 1, 0))
        self.select_synthetic(1)
        result = self.server.process_ai_job(second["id"])
        self.assertEqual((self.send.call_count, result["status"], self.quota()), (1, "failed", (1, 0, 0)))
        self.assertEqual(result["result"]["billing_state"], "not_dispatched")
        self.assertIn("上限", result["error"])
        for kind, identifier in (("jobs", second["id"]), ("runs", second["ai_run_id"])):
            status, payload = self.post(f"/api/ai/{kind}/{identifier}/retry")
            self.assertEqual(status, 400)
            self.assertIn("上限", payload["error"])
        self.send.assert_called_once()

    def test_unchanged_limit_allows_both_slots_once(self):
        self.select_synthetic(2)
        jobs = [self.enqueue()[1] for _ in range(2)]
        self.assertEqual(self.quota(), (2, 2, 0))
        for job in jobs:
            for _ in range(2):
                self.assertEqual(self.server.process_ai_job(job["id"])["status"], "success")
        self.assertEqual(self.send.call_count, 2)
        self.assertEqual(self.quota(), (2, 0, 0))

if __name__ == "__main__":
    sys.addaudithook(offline)
    unittest.main(verbosity=2)
