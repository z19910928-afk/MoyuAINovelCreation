"""编辑部审稿章号边界回归。真实临时库、进程内请求，不监听或联网。"""
from __future__ import annotations

import io
import json
import os
import socket
import sys
import tempfile
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


class EditorialAuditChapterGuardFixtures(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="moyu-editorial-guard-")
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(root), "MOYU_DB": str(root / "book.db"),
            "MOYU_AI_API_KEY": "", "MOYU_AI_BASE_URL": "", "MOYU_AI_MODEL": "",
            "MOYU_CREDENTIALS_DIR": str(root / "credentials"),
            "MOYU_BACKUP_DIR": str(root / "backups"),
            "MOYU_AUTO_BACKUP": "0", "LANGSMITH_TRACING": "false",
        }))
        self.network = self.enterContext(patch.object(
            socket.socket, "connect", side_effect=AssertionError("测试不能联网")
        ))
        from backend import moyu_provider as provider
        from backend import moyu_studio_ext as studio
        from backend import server

        self.server, self.studio, self.provider = server, studio, provider
        self.enterContext(patch.object(server, "DB_PATH", root / "book.db"))
        studio.install(server)
        server.init_db()
        self.pid, self.bid = server.project_id(), server.branch_id()
        with closing(server.connect()) as db, db:
            server.ensure_seed(db)
            studio._ensure_studio_db_ready(server, db)
        self.live = self._new_chapter("第一章", "船笛响了。")
        self.deleted = self._new_chapter("第二章", "已删正文。")
        self._request(f"/api/chapters/{self.deleted}", method="DELETE")
        self.other_branch = "branch_other"
        with closing(server.connect()) as db, db:
            actor = server.actor_id()
            db.execute("INSERT INTO branch VALUES(?,?,?,?,?,?,?)",
                       (self.other_branch, self.pid, None, None, None, "active", "{}"))
            with server.workspace.use_scope(self.pid, self.other_branch, actor):
                self.other_branch_chapter = server.create_chapter(
                    db, {"title": "分支章", "body": "分支正文。"})
        other = self._request("/api/projects", {"title": "别作"}, 201)
        self.other_pid = other["project"]["id"]
        self.other_bid = other["project"]["branch_id"]
        self.other_chapter = other["state"]["chapters"][0]["id"]

    def _new_chapter(self, title, body, **kwargs):
        return self._request("/api/chapters", {"title": title, "body": body}, 201, **kwargs)["id"]

    def _call(self, path, body=None, *, method="POST", pid=None, bid=None):
        handler = object.__new__(self.server.Handler)
        handler.headers = Message()
        handler.command, handler.path = method, path
        handler.headers["Host"] = "127.0.0.1"
        handler.headers["X-Moyu-Project"] = pid or self.pid
        handler.headers["X-Moyu-Branch"] = bid or self.bid
        raw = json.dumps(body or {}, ensure_ascii=False).encode()
        handler.headers["Content-Type"] = "application/json"
        handler.headers["Content-Length"] = str(len(raw))
        handler.rfile, handler.wfile = io.BytesIO(raw), io.BytesIO()
        handler.send_response = lambda status: setattr(handler, "status", status)
        handler.send_header = lambda *args: None
        handler.end_headers = lambda: None
        getattr(handler, "do_" + method)()
        return handler.status, json.loads(handler.wfile.getvalue())

    def _request(self, path, body=None, code=200, **kwargs):
        status, payload = self._call(path, body, **kwargs)
        self.assertEqual(status, code, payload)
        return payload

    def _snapshot(self):
        with closing(self.server.connect()) as db:
            return [tuple(row) for row in db.execute(
                "SELECT chapter_id,review_status,review_json,updated_at "
                "FROM app_chapter_meta ORDER BY chapter_id")]

    def _body(self, **extra):
        return {"text": "待审核内容。", "task": "continue",
                "selection_mode": False, "use_ai_models": False, **extra}

    def _run(self, body):
        calls = {"fuse": [], "resolve": [], "send": []}

        def resolve(*args, **kwargs):
            calls["resolve"].append((args, kwargs))
            return {"base_url": "http://127.0.0.1:9/v1", "model": "fixture",
                    "api_protocol": "chat_completions"}

        def fuse(base, *args, **kwargs):
            calls["fuse"].append(kwargs)
            return base

        def send(*args, **kwargs):
            calls["send"].append((args, kwargs))
            raise AssertionError("测试禁止发送模型请求")

        with (
            patch.object(self.studio, "_sandbox_consistency_precheck",
                         wraps=self.studio._sandbox_consistency_precheck) as precheck,
            patch.object(self.studio, "evaluate_editorial_audit",
                         wraps=self.studio.evaluate_editorial_audit) as evaluate,
            patch.object(self.studio, "_resolve_role_runtime_config", side_effect=resolve),
            patch.object(self.studio, "_fuse_ai_editorial_audit", side_effect=fuse),
            patch.object(self.provider, "call_chat_completion", side_effect=send),
        ):
            status, payload = self._call("/api/studio/editorial-audit", body)
        calls["precheck"] = [call.kwargs for call in precheck.call_args_list]
        calls["evaluate"] = [call.kwargs for call in evaluate.call_args_list]
        self.assertEqual(calls["send"], [])
        self.assertEqual(self.network.call_count, 0)
        return status, payload, calls

    def test_invalid_non_empty_chapter_ids_are_rejected_before_audit(self):
        cases = (
            ("missing", "ch_missing", "目标章节不存在或已删除"),
            ("deleted", self.deleted, "目标章节不存在或已删除"),
            ("other_branch", self.other_branch_chapter, "目标章节不存在或已删除"),
            ("other_project", self.other_chapter, "目标章节不存在或已删除"),
            ("non_string", 123, "章节编号格式无效"),
        )
        for label, chapter_id, expected in cases:
            for mode in ({"use_ai_models": False},
                         {"use_ai_models": True, "force_ai_audit": True}):
                with self.subTest(case=label, mode=mode):
                    before = self._snapshot()
                    status, payload, calls = self._run(self._body(chapter_id=chapter_id, **mode))
                    self.assertEqual(status, 400, payload.get("error"))
                    self.assertIn(expected, payload["error"])
                    self.assertEqual(calls["precheck"], [])
                    self.assertEqual(calls["evaluate"], [])
                    self.assertEqual(calls["fuse"], [])
                    self.assertEqual(calls["resolve"], [])
                    self.assertEqual(before, self._snapshot())

    def test_valid_chapter_keeps_target_audit_offline_and_ai(self):
        status, payload, calls = self._run(self._body(chapter_id=self.live))
        self.assertEqual(status, 200, payload.get("error"))
        self.assertTrue(payload["ok"])
        self.assertEqual(len(calls["precheck"]), 1)
        self.assertEqual(calls["precheck"][0]["chapter_dict"]["id"], self.live)
        self.assertEqual(calls["evaluate"][0]["chapter"]["id"], self.live)
        self.assertEqual(calls["fuse"], [])
        self.assertEqual(calls["resolve"], [])

        status, payload, calls = self._run(
            self._body(chapter_id=self.live, use_ai_models=True, force_ai_audit=True)
        )
        self.assertEqual(status, 200, payload.get("error"))
        self.assertEqual(calls["precheck"][0]["chapter_dict"]["id"], self.live)
        self.assertEqual(calls["fuse"][0]["chapter"]["id"], self.live)
        self.assertEqual(len(calls["resolve"]), 2)

    def test_absent_or_empty_chapter_id_keeps_whole_book_audit(self):
        for label, extra in (
            ("absent", {}),
            ("null", {"chapter_id": None}),
            ("empty", {"chapter_id": ""}),
            ("blank", {"chapter_id": "   "}),
        ):
            with self.subTest(case=label):
                status, payload, calls = self._run(self._body(**extra))
                self.assertEqual(status, 200, payload.get("error"))
                self.assertEqual(len(calls["precheck"]), 1)
                self.assertIsNone(calls["precheck"][0]["chapter_dict"])
                self.assertIsNone(calls["evaluate"][0]["chapter"])
                self.assertEqual(calls["fuse"], [])
                self.assertEqual(calls["resolve"], [])

        status, payload, calls = self._run(
            self._body(chapter_id="", use_ai_models=True, force_ai_audit=True)
        )
        self.assertEqual(status, 200, payload.get("error"))
        self.assertIsNone(calls["precheck"][0]["chapter_dict"])
        self.assertIsNone(calls["fuse"][0]["chapter"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
