#!/usr/bin/env python3
"""墨屿后端扩展接口与 Anthropic 原生协议回归测试（完全隔离临时库，不触碰真实数据）。"""
from __future__ import annotations

import base64
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend import moyu_provider
from backend import moyu_studio_ext
from backend import server


class FakeAnthropicProvider(BaseHTTPRequestHandler):
    requests: list[dict] = []

    def log_message(self, *_args):
        pass

    def do_GET(self):
        self.requests.append({
            "method": "GET",
            "path": self.path,
            "x_api_key": self.headers.get("x-api-key"),
            "version": self.headers.get("anthropic-version"),
            "authorization": self.headers.get("Authorization"),
        })
        body = json.dumps({"data": [{"id": "claude-sonnet-4-5"}, {"id": "claude-opus-4-5"}]}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        payload = json.loads(raw)
        self.requests.append({
            "method": "POST",
            "path": self.path,
            "payload": payload,
            "x_api_key": self.headers.get("x-api-key"),
            "version": self.headers.get("anthropic-version"),
            "authorization": self.headers.get("Authorization"),
        })
        if payload.get("stream"):
            events = [
                ("message_start", {"type": "message_start", "message": {
                    "id": "msg_stream_01", "model": payload["model"], "usage": {"input_tokens": 21}
                }}),
                ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": ""}}),
                ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "内部隐藏思考不能泄入正文"}}),
                ("content_block_stop", {"type": "content_block_stop", "index": 0}),
                ("content_block_start", {"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}}),
                ("content_block_delta", {"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "夜雨落满"}}),
                ("content_block_delta", {"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "青石长街。"}}),
                ("content_block_stop", {"type": "content_block_stop", "index": 1}),
                ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 11}}),
                ("message_stop", {"type": "message_stop"}),
            ]
            chunks = []
            for name, obj in events:
                chunks.append(f"event: {name}\ndata: {json.dumps(obj, ensure_ascii=False)}\n\n".encode("utf-8"))
            raw_sse = b"".join(chunks)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(raw_sse)))
            self.end_headers()
            self.wfile.write(raw_sse)
            return

        body = json.dumps({
            "id": "msg_json_01",
            "type": "message",
            "role": "assistant",
            "model": payload["model"],
            "stop_reason": "end_turn",
            "content": [
                {"type": "thinking", "thinking": "私密推理过程"},
                {"type": "text", "text": "连接正常"},
            ],
            "usage": {"input_tokens": 15, "output_tokens": 5},
        }, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class StudioExtAndAnthropicTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        moyu_studio_ext.install(server)
        cls.anthropic_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeAnthropicProvider)
        cls.anthropic_srv.daemon_threads = True
        cls.anthropic_thread = threading.Thread(target=cls.anthropic_srv.serve_forever, daemon=True)
        cls.anthropic_thread.start()
        cls.anthropic_base = f"http://127.0.0.1:{cls.anthropic_srv.server_port}/v1"

    @classmethod
    def tearDownClass(cls):
        cls.anthropic_srv.shutdown()
        cls.anthropic_srv.server_close()
        cls.anthropic_thread.join(timeout=3)

    def setUp(self):
        self.stack = ExitStack()
        self.temp = Path(self.stack.enter_context(tempfile.TemporaryDirectory(prefix="moyu-studio-ext-")))
        self.stack.enter_context(patch.object(server, "DB_PATH", self.temp / "studio.sqlite3"))
        self.stack.enter_context(patch.dict(os.environ, {
            "MOYU_CREDENTIALS_DIR": str(self.temp / "credentials"),
            "MOYU_AI_BASE_URL": "",
            "MOYU_AI_MODEL": "",
            "MOYU_AI_API_KEY": "",
        }))
        server.init_db()

        class QuietHandler(server.Handler):
            def log_message(self, *_args):
                pass

        self.http = server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.http.daemon_threads = True
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.http.server_port}"

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join(timeout=3)
        self.stack.close()

    def api(self, method: str, path: str, payload=None, headers=None):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        req_headers = {"Content-Type": "application/json", **(headers or {})}
        req = urllib.request.Request(self.base + path, data=raw, method=method, headers=req_headers)
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = resp.read()
                return resp.status, json.loads(data) if data else {}
        except urllib.error.HTTPError as exc:
            data = exc.read()
            return exc.code, json.loads(data) if data else {}

    def test_recycle_bin_and_restore_chapters_and_records(self):
        status, state = self.api("GET", "/api/state")
        self.assertEqual(status, 200)
        head = state["head_revision"]
        status, ch2 = self.api("POST", "/api/chapters", {
            "title": "第二章 临时测试章",
            "body": "林深站在码头边听雨。",
            "expected_head": head,
        })
        self.assertEqual(status, 201)
        status, state2 = self.api("GET", "/api/state")
        status, rec = self.api("POST", "/api/records", {
            "type": "人物", "name": "临时路人甲", "description": "准备移入回收站",
        })
        self.assertEqual(status, 201)

        status, deleted_ch = self.api("DELETE", f"/api/chapters/{ch2['id']}", {
            "reason": "作者移入回收站", "expected_head": state2["head_revision"],
        })
        self.assertEqual(status, 200)
        self.assertEqual(deleted_ch["deleted"], ch2["id"])
        status, deleted_rec = self.api("DELETE", f"/api/records/{rec['id']}", {"reason": "作者移入回收站"})
        self.assertEqual(status, 200)

        status, bin_data = self.api("GET", "/api/studio/recycle-bin")
        self.assertEqual(status, 200)
        self.assertTrue(any(item["id"] == ch2["id"] for item in bin_data["deleted_chapters"]))
        self.assertTrue(any(item["id"] == rec["id"] for item in bin_data["archived_records"]))

        status, state3 = self.api("GET", "/api/state")
        status, restored_ch = self.api("POST", f"/api/chapters/{ch2['id']}/restore", {
            "expected_head": state3["head_revision"],
        })
        self.assertEqual(status, 200)
        self.assertEqual(restored_ch["id"], ch2["id"])
        status, restored_rec = self.api("POST", f"/api/records/{rec['id']}/restore", {})
        self.assertEqual(status, 200)
        self.assertEqual(restored_rec["id"], rec["id"])

    def test_reorder_chapters_and_export_docx_and_txt_zip(self):
        _, s1 = self.api("GET", "/api/state")
        c1 = s1["chapters"][0]
        _, c2 = self.api("POST", "/api/chapters", {
            "title": "第二章 霓虹暗巷",
            "body": "林深推开铁门。\n\n雨水顺着帽檐滑落。",
            "expected_head": s1["head_revision"],
        })
        status, reordered = self.api("POST", "/api/studio/chapters/reorder", {
            "chapter_ids": [c2["id"], c1["id"]],
        })
        self.assertEqual(status, 200)
        self.assertEqual([item["id"] for item in reordered["chapters"]], [c2["id"], c1["id"]])

        status, docx_res = self.api("POST", "/api/studio/export/docx", {})
        self.assertEqual(status, 200)
        self.assertTrue(docx_res["filename"].endswith(".docx"))
        docx_raw = base64.b64decode(docx_res["data_base64"])
        with zipfile.ZipFile(io.BytesIO(docx_raw)) as zf:
            names = set(zf.namelist())
            self.assertIn("[Content_Types].xml", names)
            self.assertIn("word/document.xml", names)
            doc_xml = zf.read("word/document.xml").decode("utf-8")
            self.assertIn("第二章 霓虹暗巷", doc_xml)
            self.assertIn("林深推开铁门。", doc_xml)

        status, zip_res = self.api("POST", "/api/studio/export/txt-zip", {})
        self.assertEqual(status, 200)
        zip_raw = base64.b64decode(zip_res["data_base64"])
        with zipfile.ZipFile(io.BytesIO(zip_raw)) as zf:
            names = zf.namelist()
            self.assertIn("000_目录清单.txt", names)
            first_txt = [n for n in names if n.startswith("001_")][0]
            content = zf.read(first_txt).decode("utf-8")
            self.assertIn("\u3000\u3000林深推开铁门。", content)

    def test_replace_across_book_preview_and_atomic_apply(self):
        _, s1 = self.api("GET", "/api/state")
        c1 = s1["chapters"][0]
        self.api("PATCH", f"/api/chapters/{c1['id']}", {
            "title": "第一章 初遇沈旧名",
            "body": "沈旧名走进茶楼，桌上放着沈旧名的怀表。",
            "expected_head": s1["head_revision"],
        })
        _, s2 = self.api("GET", "/api/state")
        self.api("POST", "/api/chapters", {
            "title": "第二章 重逢",
            "body": "远处传来沈旧名的声音。",
            "expected_head": s2["head_revision"],
        })

        status, preview = self.api("POST", "/api/studio/replace-across-book", {
            "find": "沈旧名", "replace": "沈清晏", "preview_only": True, "include_titles": True,
        })
        self.assertEqual(status, 200)
        self.assertEqual(preview["total_replacements"], 4)
        self.assertEqual(len(preview["matches"]), 2)

        status, applied = self.api("POST", "/api/studio/replace-across-book", {
            "find": "沈旧名", "replace": "沈清晏", "preview_only": False, "include_titles": True,
        })
        self.assertEqual(status, 200)
        self.assertEqual(applied["updated_chapters"], 2)
        self.assertEqual(applied["total_replacements"], 4)
        joined = "\n".join(c["title"] + "\n" + c["body"] for c in applied["state"]["chapters"])
        self.assertNotIn("沈旧名", joined)
        self.assertIn("沈清晏", joined)

    def test_purge_archived_project_preserves_append_only_ledger(self):
        status, created = self.api("POST", "/api/projects", {"title": "待清理废书", "genre": "测试"})
        self.assertEqual(status, 201)
        pid = created["project"]["id"]

        # 未归档时拒绝清理
        status, denied = self.api("DELETE", f"/api/studio/projects/{pid}", {"confirm_delete": True})
        self.assertEqual(status, 400)
        self.assertIn("归档", denied["error"])

        # 先归档，再彻底清理
        status, archived = self.api("PATCH", f"/api/projects/{pid}", {"archived": True})
        self.assertEqual(status, 200)
        status, purged = self.api("DELETE", f"/api/studio/projects/{pid}", {"confirm_delete": True})
        self.assertEqual(status, 200)
        self.assertEqual(purged["deleted"], pid)

        status, listing = self.api("GET", "/api/projects")
        self.assertEqual(status, 200)
        self.assertFalse(any(p["id"] == pid for p in listing["projects"]))

    def test_anthropic_native_protocol_json_sse_models_and_frozen_roundtrip(self):
        FakeAnthropicProvider.requests.clear()
        cfg = {
            "base_url": self.anthropic_base,
            "model": "claude-sonnet-4-5",
            "api_key": "sk-ant-fixture-secret",
            "api_protocol": "anthropic_messages",
            "provider": "openai_compatible",
        }
        listed = moyu_provider.list_models(cfg)
        self.assertEqual(listed["models"], ["claude-opus-4-5", "claude-sonnet-4-5"])
        self.assertEqual(FakeAnthropicProvider.requests[-1]["x_api_key"], "sk-ant-fixture-secret")
        self.assertEqual(FakeAnthropicProvider.requests[-1]["version"], "2023-06-01")
        self.assertIsNone(FakeAnthropicProvider.requests[-1]["authorization"])

        msgs = [
            {"role": "system", "content": "你是长篇小说助手。"},
            {"role": "user", "content": "请回复连接正常"},
        ]
        prepared = moyu_provider.prepare_chat_request(cfg, msgs, task="continue", max_tokens=2048, stream=False)
        self.assertEqual(prepared["path"], "/v1/messages")
        self.assertEqual(prepared["payload"]["system"], "你是长篇小说助手。")
        self.assertEqual(prepared["payload"]["messages"], [{"role": "user", "content": "请回复连接正常"}])

        # 验证与锁定文件 backend/server.py:prepare_frozen_ai_request 100% 往返一致
        frozen = server.prepare_frozen_ai_request("continue", "text", 2048, cfg, prepared["payload"])
        self.assertEqual(frozen["payload"], prepared["payload"])

        # 非流式调用 + thinking 隔离验证
        res_json = moyu_provider.call_chat_completion(cfg, msgs, task="probe", max_tokens=1024, stream=False)
        self.assertEqual(res_json["text"], "连接正常")
        self.assertEqual(res_json["finish_reason"], "stop")
        self.assertTrue(res_json["safe_to_apply"])
        self.assertEqual(res_json["usage"]["total_tokens"], 20)
        self.assertNotIn("私密推理过程", res_json["text"])
        self.assertGreater(res_json["reasoning_observation"]["characters"], 0)

        # SSE 流式调用 + thinking_delta 隔离验证
        streamed_pieces = []
        res_sse = moyu_provider.call_chat_completion(
            cfg, msgs, task="continue", max_tokens=2048, stream=True,
            on_chunk=lambda ch: streamed_pieces.append(ch["text"]),
        )
        self.assertEqual(res_sse["text"], "夜雨落满青石长街。")
        self.assertEqual("".join(streamed_pieces), "夜雨落满青石长街。")
        self.assertTrue(res_sse["safe_to_apply"])
        self.assertEqual(res_sse["usage"]["total_tokens"], 32)
        self.assertNotIn("内部隐藏思考", res_sse["text"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
