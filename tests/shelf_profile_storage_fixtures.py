"""在当前候选目录运行。通过真实请求处理函数和临时 SQLite 库核对写入，无网络或界面。"""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_studio_ext, server


class StorageCases(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        moyu_studio_ext.install(server)

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix='shelf-profile-')))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(root), "TMPDIR": str(root), "MOYU_DB": str(root / "book.db"),
            "MOYU_CREDENTIALS_DIR": str(root / "private"), "MOYU_BACKUP_DIR": str(root / "backup")
        }, clear=True))
        self.enterContext(patch.object(server, "DB_PATH", root / "book.db"))
        self.enterContext(patch.object(server, "_IMPORT_PREVIEWS", {}))
        self.enterContext(patch.object(server, "call_ai_provider", side_effect=AssertionError("unexpected model call")))
        server.init_db()
        self.first = self.call("GET", "/api/state")
        self.other = self.call("POST", "/api/projects", {"title": "初始书名"}, status=201)["project"]
        self.profile = "/api/studio/projects/" + self.other["id"] + "/profile"
        self.call("GET", "/api/studio/projects/hub")

    def call(self, method, path, data=None, *, target=None, status=200):
        h = object.__new__(server.Handler)
        raw = json.dumps(data or {}, ensure_ascii=False).encode()
        h.headers = Message()
        h.headers['Content-Length'] = str(len(raw))
        if target:
            h.headers['X-Moyu-Project'] = target['id']
            h.headers['X-Moyu-Branch'] = target['branch_id']
        if method == "PUT":
            h.headers['X-Moyu-Expected-Head'] = str(data['version'])
            h.headers['X-Moyu-Branch-Expected-Head'] = data['head_revision']
        h.command = method
        h.path = path
        h.rfile, h.wfile = io.BytesIO(raw), io.BytesIO()
        replies = []
        h.send_response = replies.append
        h.send_header = lambda *args: None
        h.end_headers = lambda: None
        getattr(h, "do_" + method)()
        decoded = json.loads(h.wfile.getvalue())
        self.assertEqual(replies, [status], (method, path, decoded.get("error"), decoded.get("ok"),
                                              (decoded.get("project") or {}).get("title")))
        if status >= 400:
            self.assertIn("error", decoded)
        return decoded

    def current(self):
        return self.call("GET", "/api/state", target=self.other)

    def snapshot(self):
        with closing(server.connect()) as conn:
            return server.hash_text("\n".join(conn.iterdump()))

    def trigger(self, kind):
        with closing(server.connect()) as conn, conn:
            conn.execute(
                "CREATE TRIGGER style_failure BEFORE INSERT ON app_studio_voice_profile "
                f"BEGIN SELECT RAISE({kind}, 'synthetic local storage failure'); END"
            )

    def test_shelf_change_then_older_editor_save(self):
        old = self.current()
        fields = {"title": "新书名", "summary": "这段简介需要保留", "genre": "历史", "goal": 0, "book_status": "complete"}
        self.call("POST", self.profile, {**fields, "protagonist": "陆遥"})
        old["chapters"][0]["body"] = "另一窗口的新正文"
        self.call("PUT", "/api/state", old, target=self.other, status=409)
        fresh = self.current()
        self.assertEqual(fresh["project"], {"id": self.other["id"], **fields})
        self.assertEqual(fresh["version"], old["version"] + 1)
        self.assertEqual(fresh["chapters"][0]["body"], "")
        self.assertEqual(self.call("GET", "/api/state"), self.first)
        with closing(server.connect()) as conn:
            events = conn.execute(
                "SELECT project_id,branch_id,actor_id,payload_json FROM event_log "
                "WHERE event_type='project.updated'"
            ).fetchall()
            self.assertEqual(len(events), 1)
            self.assertEqual(tuple(events[0])[:3], server.workspace.resolve_scope(conn, self.other["id"]))
            self.assertEqual(json.loads(events[0]["payload_json"]), fields)
            self.assertEqual(fresh["version"], conn.execute(
                "SELECT COUNT(*) FROM event_log WHERE project_id=?", (self.other["id"],)
            ).fetchone()[0])
        fresh["chapters"] = old["chapters"]
        self.call("PUT", "/api/state", fresh, target=self.other)
        self.assertEqual(self.current()["chapters"][0]["body"], "另一窗口的新正文")
        self.assertEqual(self.current()["project"]["title"], fields["title"])

    def test_editor_change_then_older_shelf_submit(self):
        current = self.current()
        current["project"]["title"] = "新标题"
        self.call("PUT", "/api/state", current, target=self.other)
        before = self.snapshot()
        self.call("POST", self.profile, {"title": "旧表单的标题", "protagonist": "不要部分保存",
                                         "expected_core": {"title": "初始书名"}}, status=409)
        self.assertEqual(self.snapshot(), before)
        self.call("POST", self.profile, {"summary": "不同字段可合并", "expected_core": {"summary": ""}})
        self.assertEqual(self.current()["project"]["title"], "新标题")
        self.assertEqual(self.current()["project"]["summary"], "不同字段可合并")

    def test_retry_same_payload_and_extension_only_do_not_change_version(self):
        payload = {"title": "新标题", "expected_core": {"title": "初始书名"}}
        self.call("POST", self.profile, payload)
        first = self.current()
        self.call("POST", self.profile, payload)
        self.call("POST", self.profile, {"protagonist": "杜岚"})
        self.assertEqual(self.current(), first)

    def test_invalid_originals_cannot_mutate(self):
        initial = self.snapshot()
        for original in ({}, {"goal": False}, {"goal": "50000"}, {"title": "初始书名"}, None):
            with self.subTest(original=original):
                self.call("POST", self.profile, {"goal": 0, "expected_core": original}, status=400)
                self.assertEqual(self.snapshot(), initial)

    def test_abort_one_statement_rolls_back_entire_creation_and_retry_key(self):
        self.trigger("ABORT")
        initial = self.snapshot()
        payload = {"title": "失败新书", "creation_key": "once_injected",
                   "initial_profile": {"charter": {"genre": "历史"}, "protagonist": "新书主角"}}
        self.call("POST", "/api/projects", payload, status=409)
        self.assertEqual(self.snapshot(), initial)
        with closing(server.connect()) as conn, conn:
            conn.execute("DROP TRIGGER style_failure")
        created = self.call("POST", "/api/projects", payload, status=201)
        self.assertEqual(self.call("POST", "/api/projects", payload)["project"]["id"], created["project"]["id"])
        with closing(server.connect()) as conn:
            for table in ("app_studio_wiki_note", "app_studio_voice_profile", "app_studio_project_profile"):
                count = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE project_id=?",
                                     (created["project"]["id"],)).fetchone()[0]
                self.assertEqual(count, 1)

    def test_rollback_cannot_return_a_successful_profile_receipt(self):
        self.trigger("ROLLBACK")
        initial = self.snapshot()
        self.call("POST", self.profile, {"title": "应拒绝改名", "charter": {"genre": "悬疑"}}, status=409)
        self.assertEqual(self.snapshot(), initial)

    def test_legacy_book_without_an_active_branch_never_borrows_another_books_branch(self):
        with closing(server.connect()) as conn, conn:
            conn.execute("UPDATE branch SET status='archived' WHERE project_id=?", (self.other["id"],))
        initial = self.snapshot()
        self.call("POST", self.profile, {"charter": {"genre": "科幻"}}, status=404)
        self.assertEqual(self.snapshot(), initial)

    def test_archive_retained_and_purge_respected(self):
        self.call("PATCH", "/api/projects/" + self.other["id"], {"archived": True})
        response = self.call("POST", self.profile, {"title": "归档修订"})
        self.assertTrue(response["project"]["archived"])
        self.call("DELETE", "/api/studio/projects/" + self.other["id"], {"confirm_delete": True})
        after = self.snapshot()
        self.call("POST", self.profile, {"title": "失效档案"}, status=404)
        self.assertEqual(self.snapshot(), after)

    def test_failure_after_project_update_rolls_back_event_and_profile(self):
        initial = self.snapshot()
        with patch.object(moyu_studio_ext, "_enriched_project_rows", side_effect=OSError("synthetic failure")):
            self.call("POST", self.profile, {"title": "不能残留新书名", "protagonist": "不能残留主角"}, status=500)
        self.assertEqual(self.snapshot(), initial)

    def test_archived_source_can_be_copied_but_purged_source_is_rejected_before_capture(self):
        path = "/api/projects/" + self.other["id"]
        self.call("PATCH", path, {"archived": True})
        book = self.call("POST", path + "/duplicate", {"title": "归档副本"}, status=201)["project"]
        self.assertNotEqual(book["id"], self.other["id"])
        self.call("DELETE", "/api/studio/projects/" + self.other["id"], {"confirm_delete": True})
        before = self.snapshot()
        backups = server.complete_backups
        with patch.object(backups, "capture", wraps=backups.capture) as capture:
            self.call("POST", path + "/duplicate", {"title": "已移除旧作"}, status=404)
            self.call("POST", "/api/projects/nonexistent/duplicate", {"title": "不存在"}, status=404)
            capture.assert_not_called()
        self.assertEqual(self.snapshot(), before)

    def test_rollback_after_rows_and_after_receipt_followed_by_one_retry(self):
        self.call("POST", self.profile, {"title": "修改书名", "summary": "修改简介", "charter": {"genre": "历史"}})
        source = self.current()
        with patch.object(tempfile, "tempdir", str(server.DB_PATH.parent)):
            backup = self.call("POST", "/api/backups", target=self.other, status=201)
        url = "/api/backups/" + backup["id"] + "/restore"
        data = {"confirm": True, "restore_key": "retry_after_rollback"}
        prior = self.snapshot()
        archive = server.DB_PATH.parent / "backups" / (backup["id"] + ".zip")
        original_bytes = archive.read_bytes()
        real_insert = server.complete_backups._insert_data
        hit = []

        def fail_after_insert(conn, rows, order):
            real_insert(conn, rows, order)
            if conn.execute("PRAGMA database_list").fetchone()[2]:
                hit.append(True)
                raise OSError("synthetic write failure")

        with patch.object(server.complete_backups, "_insert_data", side_effect=fail_after_insert):
            self.call("POST", url, data, target=self.other, status=500)
        self.assertEqual(hit, [True])
        self.assertEqual(self.snapshot(), prior)
        with patch.object(server, "portable_restore_response", side_effect=OSError("synthetic receipt failure")):
            self.call("POST", url, data, target=self.other, status=500)
        self.assertEqual(self.snapshot(), prior)
        result = self.call("POST", url, data, target=self.other, status=201)
        self.assertNotEqual(result["project"]["id"], self.other["id"])
        self.assertEqual(result["project"]["summary"], "修改简介")
        second = self.call("POST", url, data, target=self.other)
        self.assertTrue(second["idempotent"])
        self.assertEqual(second["project"]["id"], result["project"]["id"])
        self.assertEqual(self.current(), source)
        self.assertEqual(archive.read_bytes(), original_bytes)
        with closing(server.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM project").fetchone()[0], 3)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM event_log WHERE event_type='project.restored'").fetchone()[0], 1)
            self.assertIsNone(db.execute("PRAGMA foreign_key_check").fetchone())


if __name__ == "__main__":
    unittest.main(verbosity=2)
