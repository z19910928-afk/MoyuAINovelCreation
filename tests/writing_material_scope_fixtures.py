"""长章、选区和账本范围回归。真实服务与模拟写手都只监听本机，书库按用例隔离。"""
from __future__ import annotations

from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from typing import ClassVar
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_backups, moyu_records, moyu_studio_ext, server


class LocalWriter(BaseHTTPRequestHandler):
    received: ClassVar[list[list[dict]]] = []

    def log_message(self, format, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.received.append(request["messages"])
        user = request["messages"][-1]["content"]
        output = "小舟轻轻靠岸，船夫抬起斗笠，朝木桥尽头望去。"
        if "【待润色" in user:
            output = user.split("<<<\n", 1)[1].split("\n>>>", 1)[0]
        raw = json.dumps({
            "model": request["model"],
            "choices": [{"message": {"content": output}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 80, "completion_tokens": 20},
        }, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class QuietHandler(server.Handler):
    def log_message(self, fmt, *args):
        pass


class WritingMaterialTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        moyu_studio_ext.install(server)
        cls.writer = ThreadingHTTPServer(("127.0.0.1", 0), LocalWriter)
        cls.thread_writer = threading.Thread(target=cls.writer.serve_forever, daemon=True)
        cls.thread_writer.start()
        cls.app = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        cls.thread_app = threading.Thread(target=cls.app.serve_forever, daemon=True)
        cls.thread_app.start()

    @classmethod
    def tearDownClass(cls):
        for http, thread in ((cls.app, cls.thread_app), (cls.writer, cls.thread_writer)):
            http.shutdown()
            http.server_close()
            thread.join(timeout=3)

    def setUp(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="writing-scope-")))
        self.enterContext(patch.object(server, "DB_PATH", tmp / "book.sqlite3"))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(tmp), "MOYU_DB": str(server.DB_PATH),
            "MOYU_BACKUP_DIR": str(tmp / "backups"), "MOYU_AI_DAILY_QUOTA": "0",
            "MOYU_CREDENTIALS_DIR": str(tmp / "credentials"), "MOYU_AI_API_KEY": "",
            "MOYU_AI_BASE_URL": f"http://127.0.0.1:{self.writer.server_port}/v1",
            "MOYU_AI_MODEL": "local-context-fixture", "NO_PROXY": "127.0.0.1,localhost",
            "LANGSMITH_TRACING": "false",
        }, clear=True))
        server.init_db()
        LocalWriter.received.clear()
        self.a = self.call("state")["chapters"][0]["id"]
        self.b = self.call("chapters", {"title": "江上", "body": "江面空无一人。"})["id"]
        self.call("studio/voice-profile", {"style_note": "叙述简明。"})

    def api(self, method, path, payload=None, headers=None):
        raw = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
        req = Request(f"http://127.0.0.1:{self.app.server_port}" + path, data=raw, method=method,
                      headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with urlopen(req, timeout=15) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def call(self, route, payload=None, *, method=None, headers=None):
        code, result = self.api(method or ("GET" if payload is None else "POST"),
                                "/api/" + route, payload, headers)
        self.assertIn(code, (200, 201, 202), str(result)[:350])
        return result

    def preview(self, chapter, *, headers=None, **options):
        return self.call("ai/prompt-preview", {"chapter_id": chapter, "task": "continue", **options},
                         headers=headers)["user"]

    def send(self, **data):
        query = {("materials" if k == "material_controls" else k):
                 json.dumps(v, ensure_ascii=False) if isinstance(v, dict) else v for k, v in data.items()}
        pack = self.call("context?" + urlencode(query))
        prompt = self.call("ai/prompt-preview", data)
        before = len(LocalWriter.received)
        result = self.call("ai", data)
        self.assertEqual(len(LocalWriter.received), before + 1)
        self.assertEqual(LocalWriter.received[-1], prompt["messages"])
        self.assertEqual(pack["budget"], prompt["context_budget"])
        self.assertLessEqual(pack["budget"]["estimated_utf8_bytes"], pack["budget"]["max_context_utf8_bytes"])
        return pack, result, LocalWriter.received[-1][-1]["content"]

    def test_complete_long_source_and_selection_after_apply(self):
        marker = "〔只在中间出现的鹭山密信〕"
        for size, selected in ((14000, False), (14001, False), (15000, True)):
            with self.subTest(size=size, selected=selected):
                source = ("舟" * 2500 + marker + "灯" * size)[:size]
                prefix, suffix = ("🌧选区前。", "选区后。") if selected else ("", "")
                body = prefix + source + suffix
                self.call("chapters/" + self.a, {"body": body}, method="PATCH")
                selection = {"start": len(prefix), "end": len(prefix) + size}
                pack, result, user = self.send(task="polish", chapter_id=self.a,
                    source={"mode": "replace", "range": selection}, retrieval_profile={"max_tokens": 64000})
                self.assertEqual(pack["current_chapter"]["body"], source)
                self.assertEqual(pack["current_chapter"]["full_content"], not selected)
                self.assertIn("待润色选区" if selected else "待润色当前章全文", user)
                self.assertNotIn("中间省略", user)
                self.assertEqual(result["text"], source)
                if selected:
                    self.assertNotIn(prefix, user)
                    self.assertNotIn(suffix, user)
                self.assertTrue(result["safe_to_apply"])
                saved = self.call("ai/runs/" + result["ai_run_id"] + "/apply",
                                  {"range": selection, "decision": "accepted", "replacement": result["text"]})
                self.assertEqual(saved["state"]["chapters"][0]["body"], body)

    def test_over_budget_stops_before_dispatch(self):
        self.call("chapters/" + self.a, {"body": "渡口。" * 5000}, method="PATCH")
        data = {"task": "polish", "chapter_id": self.a, "retrieval_profile": {"max_tokens": 4000}}
        for route in ("ai/prompt-preview", "ai"):
            code, error = self.api("POST", "/api/" + route, data)
            self.assertEqual(code, 400)
            self.assertIn("材料容量", error["error"])
        self.assertEqual(LocalWriter.received, [])

    def test_character_scope_and_legacy_chapter_number(self):
        self.call("records", {"id": "poet", "type": "人物", "name": "秦沅"})
        for key, value, scope in (
            ("later", "青玉印", {"chapters": [2]}),
            ("other", "玄铁锁", {"branches": ["branch-alt"]}),
            ("legacy", "白银环", {"available_from": "2"}),
            ("current", "黄铜伞", {"available_from": 1}),
        ):
            self.call("character-states", {"id": key, "entity_id": "poet", "attribute": "行囊" + key,
                "value_json": json.dumps(value, ensure_ascii=False), "knowledge_scope_json": scope})
        pack, _, first = self.send(task="continue", chapter_id=self.a)
        self.assertEqual([v["id"] for v in pack["story_structure"]["character_states"]], ["current"])
        self.assertIn("黄铜伞", first)
        for forbidden in ("青玉印", "玄铁锁", "白银环"):
            self.assertNotIn(forbidden, first)
        second = self.preview(self.b)
        self.assertIn("青玉印", second)
        self.assertIn("白银环", second)
        self.assertNotIn("玄铁锁", second)

    def test_omit_wins_over_automatic_pin_and_linked_note(self):
        self.call("records", {"id": "omit-rule", "type": "规则", "name": "山海印记", "description": "赤符令"})
        self.assertIn("赤符令", self.preview(self.a))
        controls = {"records": {"omit-rule": {"omit": True, "pin": True}}}
        pack, _, user = self.send(task="continue", chapter_id=self.a, material_controls=controls)
        self.assertNotIn("omit-rule", [v["id"] for v in pack["records"]])
        self.assertNotIn("赤符令", user)
        self.call("studio/wiki/note", {"title": "山海印记", "type": "规则", "source_entity_id": "omit-rule",
                                      "pinned": True, "markdown_body": "青鹤令"})
        self.assertIn("青鹤令", self.preview(self.a))
        for mode in ("text", "json"):
            user = self.preview(self.a, response_format=mode, material_controls=controls)
            self.assertNotIn("青鹤令", user)
            self.assertNotIn("山海印记", user)

    def test_auto_records_follow_origin_after_reorder_restore_and_recycle(self):
        self.call("studio/world-ledger/commit", {"chapter_id": self.b,
            "new_entities": [{"kind": "规则", "name": "砚台之约", "description": "霜塔之门"}],
            "character_states": [{"entity_name": "晏澄", "attribute": "持有物品", "value": "蓝瓷剑穗"}]})
        def check(chapter, visible, headers=None):
            text = self.preview(chapter, headers=headers)
            for phrase in ("霜塔之门", "蓝瓷剑穗", "晏澄"):
                self.assertEqual(phrase in text, visible, phrase)
        check(self.a, False)
        check(self.b, True)
        with closing(server.connect()) as db, db:
            restored = moyu_backups.transplant(db, moyu_backups.capture(db, server.project_id()), "restored_scope")
        headers = {"X-Moyu-Project": restored["project_id"], "X-Moyu-Branch": restored["branch_id"]}
        check(restored["identity_map"][self.a], False, headers)
        check(restored["identity_map"][self.b], True, headers)
        self.call("studio/chapters/reorder", {"chapter_ids": [self.b, self.a]})
        check(self.b, True)
        check(self.a, True)
        self.call("chapters/" + self.b, {"reason": "临时测试"}, method="DELETE")
        check(self.a, False)
        check(restored["identity_map"][self.b], True, headers)
        self.call("chapters/" + self.b + "/restore", {})
        check(self.a, True)

    def test_ledger_keeps_manual_limits_and_edits_keep_origin(self):
        self.call("records", {"id": "hidden", "type": "人物", "name": "江葵",
                              "knowledge_scope": {"available_from": 2}})
        self.call("studio/world-ledger/commit", {"chapter_id": self.a, "character_states": [
            {"entity_name": "江葵", "attribute": "持有物品", "value": "雁翎刀"}]})
        self.assertNotIn("雁翎刀", self.preview(self.a))
        self.assertIn("雁翎刀", self.preview(self.b))
        with closing(server.connect()) as db:
            self.assertEqual(moyu_records.read_scope(db, "hidden"), {"knowledge_scope": {"available_from": 2}})
        self.call("studio/world-ledger/commit", {"chapter_id": self.b,
            "new_entities": [{"kind": "地点", "name": "竹汀", "description": "孤山后"}]})
        id_ = next(r["id"] for r in self.call("state")["records"] if r["name"] == "竹汀")
        self.call("records/" + id_, {"description": "寒山后", "source_chapter_id": self.a}, method="PATCH")
        self.assertNotIn("寒山后", self.preview(self.a))
        self.assertIn("寒山后", self.preview(self.b))

    def test_queued_request_rechecks_origin_even_without_prose_retrieval(self):
        self.call("studio/world-ledger/commit", {"chapter_id": self.a, "character_states": [
            {"entity_name": "江葵", "attribute": "持有物品", "value": "雁翎刀"}]})
        queued = self.call("ai/queue", {"chapter_id": self.b, "task": "continue", "manual": True,
            "retrieval_profile": {"chapter_top_k": 0, "recent_window": 0}})
        with closing(server.connect()) as db:
            raw = db.execute("SELECT context_json FROM app_ai_job WHERE id=?", (queued["id"],)).fetchone()[0]
        frozen = json.loads(raw)
        self.assertFalse(frozen["previous_chapters"] or frozen["retrieved_chapters"])
        deps = {(d["kind"], d["id"]) for d in frozen["_material_source"]["dependencies"]}
        self.assertIn(("chapter", self.a), deps)
        self.call("chapters/" + self.a, {"body": "来源章后来发生变化。"}, method="PATCH")
        completed = server.process_ai_job(queued["id"])
        self.assertEqual(completed["status"], "failed")
        self.assertEqual(LocalWriter.received, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
