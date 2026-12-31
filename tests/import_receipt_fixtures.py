"""单进程调用真实请求处理器，只用临时书库，不监听端口。"""
from __future__ import annotations

import base64
from contextlib import closing
from http.client import HTTPMessage
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import server


def request(route, data, method="POST"):
    raw = json.dumps(data, ensure_ascii=False).encode()
    handler = object.__new__(server.Handler)
    handler.path = "/api/" + route
    handler.headers = HTTPMessage()
    handler.headers["Content-Length"] = str(len(raw))
    handler.headers["Content-Type"] = "application/json"
    handler.headers["X-Moyu-Project"] = server.PROJECT_ID
    handler.headers["X-Moyu-Branch"] = server.BRANCH_ID
    handler.command = method
    handler.rfile = io.BytesIO(raw)
    replies = []

    def capture(status: int, raw: bytes, content_type: str, filename: str | None = None) -> None:
        handler.finish_transaction(status)
        replies.append((status, json.loads(raw)))

    handler.send_bytes = capture
    getattr(handler, "do_" + method)()
    reply, = replies
    return reply


class ImportReceiptTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="receipt_")))
        self.enterContext(patch.object(server, "DB_PATH", folder / "books.sqlite3"))
        self.enterContext(patch.dict(server._IMPORT_PREVIEWS, clear=True))
        self.enterContext(patch.dict(os.environ, {"MOYU_CREDENTIALS_DIR": str(folder / "keys"),
                                                  "MOYU_AUTO_BACKUP": "0"}))
        server.init_db()
        self.raw = "旧稿甲\r\n旧稿乙。".encode()

    def selection(self, mode="manuscript"):
        status, result = request("import/preview", {"filename": "稿.txt",
                                                 "data_base64": base64.b64encode(self.raw).decode()})
        self.assertEqual(status, 200, result)
        return {"preview_id": result["preview_id"], "source_sha256": result["source_sha256"],
                "title": "原名", "mode": mode, "chapters": [{"title": "甲", "body": self.raw.decode()}]}

    def test_same_preview_only_replays_the_saved_selection(self):
        chosen = self.selection()
        status, saved = request("import/apply", chosen)
        self.assertEqual(status, 201, saved)
        for change in ({"mode": "reference"}, {"title": "乙"}, {"source_sha256": "0" * 64},
                       {"chapters": [{"title": "乙", "body": self.raw.decode()}]},
                       {"chapters": [{"title": "甲", "body": "旧稿甲\r\n"}, {"title": "乙", "body": "旧稿乙。"}]}):
            with self.subTest(change=change):
                code, result = request("import/apply", {**chosen, **change})
                self.assertIn(code, (400, 409), (result.get("mode"), result.get("project", {}).get("title")))
        code, again = request("import/apply", dict(reversed(list(chosen.items()))))
        self.assertEqual((code, again.get("idempotent")), (200, True))
        self.assertEqual(saved["project"], again["project"])
        with closing(server.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM project").fetchone()[0], 2)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM app_reference_document").fetchone()[0], 0)
        self.assertEqual([x.get("preview_id") for x in (saved, again)], [chosen["preview_id"]] * 2)

    def test_reference_reuse_preserves_titles_and_chapter_boundaries(self):
        chosen = self.selection("reference")
        code, saved = request("import/apply", chosen)
        self.assertEqual(code, 201, saved)
        for change in ({"title": "新名"}, {"chapters": [{"title": "改名", "body": self.raw.decode()}]},
                       {"chapters": [{"title": "甲", "body": "旧稿甲"}, {"title": "乙", "body": "\r\n旧稿乙。"}]}):
            with self.subTest(change=change):
                code, result = request("import/apply", {**self.selection("reference"), **change})
                self.assertIn(code, (400, 409), result.get("reference", {}).get("title"))
        code, again = request("import/apply", self.selection("reference"))
        self.assertEqual(code, 201, again)
        self.assertTrue(again["reference"]["reused"])
        self.assertEqual(again["reference"]["id"], saved["reference"]["id"])
        with closing(server.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM event_log WHERE event_type='reference.imported'").fetchone()[0], 1)
            self.assertEqual([tuple(x) for x in db.execute("SELECT title,body FROM app_reference_section")],
                             [("甲", self.raw.decode())])

    def test_legacy_memory_status_matches_copy_and_replacement(self):
        with closing(server.connect()) as db:
            state = server.state_from_db(db)
        statuses = ["已撤回", "retracted", "已过期", "待重新定位", "已替代", "待确认", "已拒绝"]
        state["memory"] = [{"id": f"legacy{i}", "name": str(i), "status": item}
                           for i, item in enumerate(statuses)]
        state["full_state"] = True
        code, copy = request("import/manuscript", {"creation_key": "copy", "manuscript": state})
        self.assertEqual(code, 201, copy)
        code, restored = request("state", state, "PUT")
        self.assertEqual(code, 200, restored)
        expected = ["已拒绝", "已拒绝", "stale", "stale", "superseded", "candidate", "已拒绝"]
        for record in (copy["state"], restored):
            self.assertEqual([item["status"] for item in record["memory"]], expected)

    def test_replacement_requires_readable_backup_of_current_revision(self):
        with closing(server.connect()) as db:
            old = server.state_from_db(db)
        code, backup = request("backups", {})
        self.assertEqual(code, 201, backup)
        old["chapters"][0]["body"] = "第二版"
        code, second = request("state", old, "PUT")
        self.assertEqual(code, 200, second)
        second["chapters"][0]["body"] = "替换的旧稿"
        payload = {**second, "expected_head": second["head_revision"]}
        code, fresh = request("backups", {})
        self.assertEqual(code, 201, fresh)
        file = server.DB_PATH.parent / "backups" / (fresh["id"] + ".zip")
        content = file.read_bytes()
        for item in (fresh["id"], backup["id"], "backup_" + "0" * 32):
            with self.subTest(backup=item):
                if item == fresh["id"]:
                    file.write_bytes(b"!" * len(content))
                code, reply = request("state", {**payload, "replacement_backup_id": item}, "PUT")
                self.assertEqual(code, 409, reply.get("error"))
                with closing(server.connect()) as db:
                    self.assertEqual(server.state_from_db(db)["chapters"][0]["body"], "第二版")
        file.write_bytes(content)
        code, changed = request("state", {**payload, "replacement_backup_id": fresh["id"]}, "PUT")
        self.assertEqual(code, 200, changed)
        self.assertEqual(changed["chapters"][0]["body"], "替换的旧稿")
        self.assertEqual(changed["replacement_backup_id"], fresh["id"])
        code, copy = request("backups/" + fresh["id"] + "/restore", {"confirm": True, "restore_key": "retry"})
        self.assertEqual(code, 201, copy)
        self.assertEqual(copy["state"]["chapters"][0]["body"], "第二版")

    def test_replacement_backup_survives_through_reply_encoding_or_rolls_back(self):
        def snapshot():
            with closing(server.connect()) as db:
                return server.state_from_db(db), tuple(db.iterdump())

        current, _ = snapshot()
        current["chapters"][0]["body"] = "应保留的原稿"
        code, current = request("state", current, "PUT")
        self.assertEqual(code, 200)
        code, backup = request("backups", {})
        self.assertEqual(code, 201)
        path = server.DB_PATH.parent / "backups" / (backup["id"] + ".zip")
        original = path.read_bytes()
        saved = snapshot()
        payload = {**current, "expected_head": current["head_revision"], "replacement_backup_id": backup["id"]}
        payload["chapters"][0]["body"] = "确认替换的新稿"

        def attempt(phase, action):
            hits = []
            original_call = getattr(server, phase) if phase != "dumps" else json.dumps

            def interrupt(*args, **kwargs):
                result = original_call(*args, **kwargs)
                if phase == "dumps":
                    value = args[0]
                    if not (isinstance(value, dict) and value.get("replacement_backup_id") == backup["id"]
                            and "expected_head" not in value):
                        return result
                hits.append(phase)
                if action == "missing":
                    path.replace(path.with_suffix(".held"))
                elif action == "damaged":
                    path.write_bytes(b"!" * len(original))
                else:
                    raise ValueError("模拟保存回执无法编码")
                return result

            try:
                with patch.object(json if phase == "dumps" else server, phase, new=interrupt):
                    status, reply = request("state", payload, "PUT")
                self.assertEqual(hits, [phase])
                self.assertEqual(status, 500 if action == "encoding" else 409)
                self.assertIn("error", reply)
                self.assertNotIn("replacement_backup_id", reply)
                self.assertEqual(snapshot(), saved)
            finally:
                if action == "missing":
                    path.with_suffix(".held").replace(path)
                else:
                    path.write_bytes(original)

        for phase in ("verify_replacement_backup", "sync_state", "dumps"):
            for action in ("missing", "damaged"):
                with self.subTest(phase=phase, action=action):
                    attempt(phase, action)
        attempt("dumps", "encoding")
        code, reply = request("state", payload, "PUT")
        self.assertEqual(code, 200)
        self.assertEqual(reply["replacement_backup_id"], backup["id"])
        self.assertEqual(reply["chapters"][0]["body"], "确认替换的新稿")
        committed = snapshot()
        self.assertEqual(request("state", payload, "PUT")[0], 409)
        self.assertEqual(snapshot(), committed)
        self.assertEqual(path.read_bytes(), original)
        code, copy = request("backups/" + backup["id"] + "/restore", {"confirm": True, "restore_key": "after-retry"})
        self.assertEqual(code, 201)
        self.assertEqual(copy["state"]["chapters"][0]["body"], "应保留的原稿")

    def test_copy_returns_original_creation_key_on_retry(self):
        with closing(server.connect()) as db:
            state = server.state_from_db(db)
        chosen = {"creation_key": "copy_1", "manuscript": state}
        first, copied = request("import/manuscript", chosen)
        second, again = request("import/manuscript", chosen)
        self.assertEqual((first, second), (201, 200))
        self.assertEqual(copied["project"]["id"], again["project"]["id"])
        self.assertEqual([r.get("creation_key") for r in (copied, again)], ["copy_1", "copy_1"])


if __name__ == "__main__":
    unittest.main()
