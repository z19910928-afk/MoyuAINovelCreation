"""用真实本机请求检查书架统计范围及不同界面字数，仅使用临时合成书库。"""
from __future__ import annotations

from contextlib import closing
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_studio_ext, server

moyu_studio_ext.install(server)


class QuietHandler(server.Handler):
    def log_message(self, format, *args):
        pass


class ShelfRequests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-shelf-")))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(root), "MOYU_DB": str(root / "library.db"),
            "MOYU_BACKUP_DIR": str(root / "copies"), "MOYU_CREDENTIALS_DIR": str(root / "private"),
        }, clear=True))
        self.enterContext(patch.object(server, "DB_PATH", root / "library.db"))
        provider = self.enterContext(patch.object(server, "call_ai_provider", side_effect=AssertionError("external call")))
        self.addCleanup(provider.assert_not_called)
        server.init_db()
        self.totals: list[str] = []
        self.counted: list[str] = []
        connect = server.connect
        count = getattr(server.workspace, "_editor_characters", None)

        def record(statement):
            sql = "".join(statement.lower().split())
            if "sum(" in sql and "canonical_text" in sql:
                self.totals.append(sql)

        def observe(*args, **kwargs):
            conn = connect(*args, **kwargs)
            conn.set_trace_callback(record)
            return conn

        self.enterContext(patch.object(server, "connect", observe))
        if count is not None:
            def counted(body):
                self.counted.append(body.decode() if isinstance(body, bytes) else body or "")
                return count(body)

            self.enterContext(patch.object(server.workspace, "_editor_characters", counted))
        self.http = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler))
        worker = threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 3)
        self.addCleanup(self.http.shutdown)
        self.default = self.request("/api/state")["project"]["id"]
        self.book = self.request("/api/projects", "POST", {"title": "山外"}, status=201)["project"]["id"]
        self.other = self.request("/api/projects", "POST", {"title": "雨中"}, status=201)["project"]["id"]
        self.marker = "另一本书的正文"
        self.add_chapter(self.other, self.marker)

    def request(self, path, method="GET", payload=None, *, project=None, status=200):
        headers = {"Content-Type": "application/json"}
        if project:
            headers["X-Moyu-Project"] = project
        body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
        self.totals.clear()
        self.counted.clear()
        with closing(HTTPConnection("127.0.0.1", self.http.server_port, timeout=10)) as client:
            client.request(method, path, body, headers)
            reply = client.getresponse()
            data = reply.read()
            self.assertEqual(reply.status, status, (path, data[:300]))
            return json.loads(data)

    def add_chapter(self, project, text):
        return self.request("/api/chapters", "POST", {"title": "春雨", "body": text}, project=project, status=201)

    def assert_single_book(self, project):
        self.assertNotIn(self.marker, self.counted)
        for statement in self.totals:
            self.assertIn(f"'{project}'", statement, "单本操作不应统计其他作品")

    def test_shelf_supports_an_independent_connection_with_a_live_cursor(self):
        with closing(sqlite3.connect(server.DB_PATH)) as conn:
            conn.row_factory = sqlite3.Row
            active = conn.execute("SELECT id FROM project ORDER BY rowid")
            first = active.fetchone()[0]
            # This connection was not created by the server. Read twice to
            # check both the first registration and an active statement.
            for _ in range(2):
                rows = server.workspace.project_rows(conn)
                self.assertEqual(next(p["characters"] for p in rows if p["id"] == self.other), len(self.marker))
            self.assertEqual({first, *(row[0] for row in active)}, {self.default, self.book, self.other})

    def test_recycle_summary_accepts_a_fresh_independent_connection(self):
        def independent(*, check_same_thread=True):
            conn = sqlite3.connect(server.DB_PATH, check_same_thread=check_same_thread)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            return conn

        with patch.object(server, "connect", independent):
            self.assert_recycle_counts()

    def test_state_and_polling_do_not_count_other_books(self):
        for book in (None, self.default, self.book):
            for path in ("/api/state", "/api/ai/status", "/api/ai/queue?compact=1", "/api/writing-inbox?limit=1"):
                with self.subTest(book=book, path=path):
                    result = self.request(path, project=book)
                    if path == "/api/state":
                        self.assertEqual(result["project"]["id"], book or self.default)
                    self.assertEqual(len(self.totals), 0)
                    self.assertNotIn(self.marker, self.counted)

    def test_shelf_counts_each_book_once(self):
        for path in ("/api/projects", "/api/studio/projects/hub"):
            for book in (None, self.default, self.book):
                with self.subTest(book=book, path=path):
                    rows = self.request(path, project=book)["projects"]
                    self.assertEqual({p["id"] for p in rows}, {self.default, self.book, self.other})
                    self.assertEqual(next(p["characters"] for p in rows if p["id"] == self.other), len(self.marker))
                    self.assertEqual(len(self.totals), 1)
                    self.assertLessEqual(self.counted.count(self.marker), 1)

    def test_saving_one_manuscript_does_not_count_other_books(self):
        state = self.request("/api/state", project=self.book)
        state["chapters"][0]["body"] = "只改山外"
        saved = self.request("/api/state", "PUT", state, project=self.book)
        self.assertEqual(saved["chapters"][0]["body"], "只改山外")
        self.assert_single_book(self.book)

    def test_profile_counts_only_its_own_work(self):
        self.add_chapter(self.book, "夏日")
        updated = self.request(f"/api/studio/projects/{self.book}/profile", "POST",
                               {"title": "塞外"}, project=self.book)["project"]
        self.assertEqual((updated["title"], updated["characters"]), ("塞外", 2))
        self.assert_single_book(self.book)

    def test_archive_counts_only_its_own_work(self):
        self.add_chapter(self.book, "归山")
        archived = self.request(f"/api/projects/{self.book}", "PATCH", {"archived": True}, project=self.default)
        self.assertEqual((archived["archived"], archived["characters"]), (1, 2))
        self.assert_single_book(self.book)

    def test_recycle_bin_and_shelf_match_non_space_code_points(self):
        self.assert_recycle_counts()

    def assert_recycle_counts(self):
        body = "\ufeff山\u3000\n🐲\t\u00a0林\0雨\u0085"
        chapter = self.add_chapter(self.book, body)
        self.assertEqual(chapter["body"], body)
        net = len("山🐲林\0雨\u0085")
        rows = self.request("/api/projects", project=self.book)["projects"]
        self.assertEqual(next(p["characters"] for p in rows if p["id"] == self.book), net)
        self.request(f"/api/chapters/{chapter['id']}", "DELETE", {"reason": "移入回收站"}, project=self.book)
        deleted = self.request("/api/studio/recycle-bin", project=self.book)["deleted_chapters"]
        self.assertEqual([(x["id"], x["characters"]) for x in deleted], [(chapter["id"], net)])
        self.assertNotIn(self.marker, self.counted)
        rows = self.request("/api/studio/projects/hub", project=self.book)["projects"]
        self.assertEqual(next(p["characters"] for p in rows if p["id"] == self.book), 0)

    def test_review_and_editor_use_the_same_sixty_character_boundary(self):
        for extra, expected in (("\ufeff", 59), ("\u0085", 60), ("\u001c", 60), ("🐲", 60), ("\u3000", 59)):
            with self.subTest(extra=ord(extra)):
                chapter = self.add_chapter(self.book, extra + "云" * 59)
                review = self.request("/api/review", "POST", {"chapter_id": chapter["id"]}, project=self.book)
                self.assertEqual(review["checks"]["characters"], expected)
                self.assertEqual(any(x["code"] == "too_short" for x in review["blocking"]), expected < 60)

    def test_export_manifest_distinguishes_exact_text_and_display_length(self):
        short = self.add_chapter(self.book, "\ufeff" + "山" * 59)
        enough = self.add_chapter(self.book, "\u0085" + "海" * 59)
        manifest = self.request("/api/export/manifest", project=self.book)
        rows = {c["id"]: (c["body_codepoints"], c["body_non_whitespace"]) for c in manifest["chapters"]}
        self.assertEqual(rows[short["id"]], (60, 59))
        self.assertEqual(rows[enough["id"]], (60, 60))
        issues = [s for s in manifest["finalization"]["issues"] if "正文少于 60 字" in s]
        self.assertTrue(any("第 2 章" in s for s in issues))
        self.assertFalse(any("第 3 章" in s for s in issues))

    def test_trailing_draft_with_only_editor_spaces_stays_out_of_export(self):
        chapter = self.add_chapter(self.book, "一段正文。")
        placeholder = self.add_chapter(self.book, "\ufeff\u3000\n\t")
        manifest = self.request("/api/export/manifest", project=self.book)
        visible = {c["id"] for c in manifest["chapters"]}
        self.assertIn(chapter["id"], visible)
        self.assertNotIn(placeholder["id"], visible)


if __name__ == "__main__":
    unittest.main()
