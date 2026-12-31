"""Manual candidate adoption and late decisions, using a temporary offline book."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from email.message import Message
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import server


class CandidateApplicationTests(unittest.TestCase):
    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-adoption-")))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(home), "MOYU_DB": str(home / "book.db"),
            "MOYU_BACKUP_DIR": str(home / "backup"), "MOYU_CREDENTIALS_DIR": str(home / "private"),
        }, clear=True))
        self.enterContext(patch.object(server, "DB_PATH", home / "book.db"))
        self.enterContext(patch.object(server, "call_ai_provider", side_effect=AssertionError("external call")))
        server.init_db()
        self.body = "引子。"
        with closing(server.connect()) as conn, conn:
            self.chapter_id = server.chapter_rows(conn)[0]["id"]
            server.update_chapter(conn, self.chapter_id, {"body": self.body})

    def candidate(self, task="continue"):
        with closing(server.connect()) as conn, conn:
            context, chapter = server.ai_context(conn, self.chapter_id, task=task)
            source = server.candidate_source(conn, task, chapter)
            head = server.state_from_db(conn)["head_revision"]
            context["_source"] = source
            job = server.create_ai_job(conn, task, context, "", "text" if task == "continue" else "json")
        completed = server.process_ai_job(job["id"])
        self.assertEqual(completed["status"], "success")
        result = completed["result"]
        self.assertEqual(result["mode"], "offline")
        request = {**source, "decision": "accepted", "expected_head": head,
                   "candidate_hash": server.hash_text(result["text"])}
        if task == "continue":
            request["replacement"] = "\n\n" + result["text"]
        else:
            request["structured"] = result["structured"]
        return job["ai_run_id"], request

    def apply(self, run_id, request):
        with closing(server.connect()) as conn, conn:
            return server.apply_candidate(conn, run_id, request)

    def decision(self, run_id, action):
        with closing(server.connect()) as conn, conn:
            return server.record_ai_decision(conn, run_id, action)

    def receipt(self, run_id, request, expected=200, suffix="/apply-receipt"):
        # Exercise routing and serialization without opening a network socket.
        handler = object.__new__(server.Handler)
        handler.path, handler.command = f"/api/ai/runs/{run_id}{suffix}", "POST"
        handler.headers = Message()
        handler.headers["Host"] = "127.0.0.1"
        handler.headers["X-Moyu-Project"] = server.project_id()
        handler.headers["X-Moyu-Branch"] = server.branch_id()
        raw = json.dumps(request, ensure_ascii=False).encode()
        handler.headers["Content-Length"] = str(len(raw))
        handler.rfile, handler.wfile = io.BytesIO(raw), io.BytesIO()
        handler.send_response = lambda status: setattr(handler, "status", status)
        handler.send_header = lambda *args: None
        handler.end_headers = lambda: None

        connect = server.connect

        def read_only():
            db = connect()
            db.execute("PRAGMA query_only=ON")
            return db

        with patch.object(server, "connect", read_only), patch.object(server, "apply_candidate") as apply, \
                patch.object(server.writing_agent, "advance_ready") as advance:
            handler.do_POST()
            apply.assert_not_called()
            advance.assert_not_called()
        self.assertEqual(handler.status, expected, handler.wfile.getvalue())
        return json.loads(handler.wfile.getvalue())

    def snapshot(self, run_id):
        with closing(server.connect()) as conn:
            return (
                server.chapter_rows(conn)[0]["body"],
                conn.execute("SELECT author_decision FROM ai_run WHERE id=?", (run_id,)).fetchone()[0],
                tuple(row[0] for row in conn.execute(
                    "SELECT decision FROM app_ai_run_decision WHERE ai_run_id=? ORDER BY rowid", (run_id,))),
                conn.execute("SELECT COUNT(*) FROM app_candidate_application WHERE ai_run_id=?", (run_id,)).fetchone()[0],
                conn.execute("SELECT COUNT(*) FROM document_revision").fetchone()[0],
                conn.execute("SELECT COUNT(*) FROM event_log").fetchone()[0],
            )

    def test_lost_receipt_replay_identifies_only_the_actual_saved_revision(self):
        run, request = self.candidate()
        first = self.apply(run, request)
        after = self.snapshot(run)
        repeated = self.apply(run, request)
        self.assertTrue(repeated["idempotent"])
        self.assertEqual(repeated["chapter"], first["chapter"])
        self.assertEqual(self.snapshot(run), after)
        with closing(server.connect()) as conn, conn:
            server.create_chapter(conn, {"title": "另一章", "body": "另一章继续写。"})
        self.assertEqual(self.apply(run, request)["chapter"], first["chapter"])
        # Even retyping exactly the adopted text after undo is a new revision.
        for body in ("作者另写的正文。", self.body, first["chapter"]["body"]):
            with closing(server.connect()) as conn, conn:
                server.update_chapter(conn, self.chapter_id, {"body": body})
            before = self.snapshot(run)
            repeated = self.apply(run, request)
            self.assertTrue(repeated["idempotent"])
            self.assertNotIn("chapter", repeated)
            self.assertEqual(repeated["state"]["chapters"][0]["body"], body)
            self.assertEqual(self.snapshot(run), before)

    def test_two_simultaneous_adoptions_write_one_revision_and_one_decision(self):
        run, request = self.candidate()
        before = self.snapshot(run)
        start = threading.Barrier(2, timeout=10)

        def submit():
            start.wait()
            return self.apply(run, request)

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(submit) for _ in range(2)]
            replies = [future.result(timeout=15) for future in futures]
        self.assertCountEqual([reply["idempotent"] for reply in replies], [True, False])
        self.assertEqual(replies[0]["chapter"], replies[1]["chapter"])
        self.assertEqual(self.snapshot(run)[:5], (
            self.body + request["replacement"], "accepted", ("accepted",), 1, before[4] + 1))

    def test_receipt_lookup_is_read_only_and_bound_to_the_saved_choice(self):
        run, request = self.candidate()
        before = self.snapshot(run)
        self.assertEqual(self.receipt(run, request), {"applied": False})
        self.receipt(run, request, expected=404, suffix="/other/apply-receipt")
        self.assertEqual(self.snapshot(run), before)
        first = self.apply(run, request)
        before = self.snapshot(run)
        self.assertEqual(self.receipt(run, request), {**first, "idempotent": True})
        for field in ("replacement", "decision", "candidate_hash", "structured", "project_id",
                      "branch_id", "chapter_id", "source_revision_id"):
            with self.subTest(field=field):
                conflict = self.receipt(run, {**request, field: "different"}, expected=409)
                self.assertNotIn("state", conflict)
        self.assertEqual(self.snapshot(run), before)
        with closing(server.connect()) as conn, conn:
            server.update_chapter(conn, self.chapter_id, {"body": "稍后手改。"})
        before = self.snapshot(run)
        receipt = self.receipt(run, request)
        self.assertNotIn("chapter", receipt)
        self.assertEqual(receipt["state"]["chapters"][0]["body"], "稍后手改。")
        self.assertEqual(self.snapshot(run), before)

    def test_structure_has_no_body_undo_receipt(self):
        run, request = self.candidate("scene")
        for replay in (False, True):
            result = self.apply(run, request)
            self.assertEqual(result["idempotent"], replay)
            self.assertNotIn("chapter", result)
            self.assertEqual(result["state"]["chapters"][0]["body"], self.body)
            self.assertTrue(result["state"]["chapters"][0]["scene_plan"])

    def test_late_rejection_cannot_relabel_an_applied_candidate(self):
        run, request = self.candidate()
        request.update(decision="edited", replacement="\n\n！手改。", candidate_hash=server.hash_text("！手改。"))
        self.apply(run, request)
        before = self.snapshot(run)
        self.assertEqual(before[:4], (self.body + "\n\n！手改。", "partial", ("edited",), 1))
        for action in ("rejected", "undone"):
            with self.assertRaisesRegex(ValueError, "已采纳"):
                self.decision(run, action)
            self.assertEqual(self.snapshot(run), before)

    def test_rejection_before_adoption_and_standalone_decisions_still_work(self):
        run, request = self.candidate()
        self.decision(run, "rejected")
        before = self.snapshot(run)
        with self.assertRaisesRegex(ValueError, "已被拒绝"):
            self.apply(run, request)
        self.assertEqual(self.snapshot(run), before)
        standalone, _ = self.candidate()
        for action in ("accepted", "edited", "undone"):
            self.assertEqual(self.decision(standalone, action)["decision"], action)
        self.assertEqual(self.snapshot(standalone)[:4], (self.body, "rejected", ("accepted", "edited", "undone"), 0))


if __name__ == "__main__":
    unittest.main()
