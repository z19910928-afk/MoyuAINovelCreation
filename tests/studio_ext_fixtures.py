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

    def test_1m_model_capabilities_full_context_and_http400_autoclamp(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        from backend import moyu_context, moyu_settings

        # 1. 内置 1M 能力库识别 deepseek-flash 及后缀模型
        flash_caps = moyu_provider.resolve_model_capabilities("deepseek-flash", "https://api.deepseek.com")
        self.assertTrue(flash_caps["known"])
        self.assertEqual(flash_caps["context_window"], 1_000_000)
        self.assertEqual(flash_caps["max_output_tokens"], 64_000)
        self.assertEqual(flash_caps["context_label"], "1M")
        self.assertEqual(flash_caps["recommended_retrieval_profile"]["max_tokens"], 2_400_000)
        self.assertEqual(flash_caps["recommended_retrieval_profile"]["recent_window"], 60)
        self.assertEqual(flash_caps["recommended_retrieval_profile"]["chapter_top_k"], 180)

        suffix_caps = moyu_provider.resolve_model_capabilities("my-private-gateway-1m")
        self.assertTrue(suffix_caps["known"])
        self.assertEqual(suffix_caps["context_window"], 1_000_000)

        # 2. 1M 全量上下文组装：continue 不截断 2400 字、近章保留整章连续段落
        prev_body = "【前章开头】" + ("青石巷深处暴雨倾盆，沈清晏拾起残刃。\n\n" * 60) + "【前章结尾】"
        cur_body = "【本章开头绝不可丢】" + ("刀锋映出烛火，廊下人影骤现。\n\n" * 160) + "【本章末尾】"
        fake_state = {
            "project": {"id": "p1", "title": "长篇实测"},
            "branch_id": "main",
            "chapters": [
                {"id": "ch1", "title": "第一章", "body": prev_body},
                {"id": "ch2", "title": "第二章", "body": cur_body},
            ],
            "records": [], "memory": [], "plot": {},
        }
        ctx, _ = moyu_context.assemble_context(
            fake_state, "ch2", task="continue",
            profile=flash_caps["recommended_retrieval_profile"],
            revisions={"ch1": "r1", "ch2": "r2"},
        )
        self.assertTrue(ctx["current_chapter"]["full_content"])
        self.assertIn("【本章开头绝不可丢】", ctx["current_chapter"]["body"])
        self.assertIn("【本章末尾】", ctx["current_chapter"]["body"])
        self.assertTrue(len(ctx["previous_chapters"]) >= 1)
        prev_joined = "\n".join(item["excerpt"] for item in ctx["previous_chapters"])
        self.assertIn("【前章开头】", prev_joined)
        self.assertIn("【前章结尾】", prev_joined)

        # 3. /models 实时元数据提取 + HTTP 400 max_tokens 超限无感自动降档重试
        seen_max_tokens: list[int] = []

        class CapTestHandler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_GET(self):
                if self.path.endswith("/models"):
                    payload = json.dumps({
                        "data": [
                            {"id": "custom-1m-gateway", "context_length": 1_048_576, "max_output_tokens": 65_536},
                        ]
                    }).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    return
                self.send_response(404)
                self.end_headers()

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                req_max = int(body.get("max_tokens", 0))
                seen_max_tokens.append(req_max)
                if req_max > 16_384:
                    err = json.dumps({
                        "error": {"message": "Invalid max_tokens value, the valid range of max_tokens is [1, 16384]"}
                    }).encode("utf-8")
                    self.send_response(400)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(err)))
                    self.end_headers()
                    self.wfile.write(err)
                    return
                ok = json.dumps({
                    "id": "chatcmpl_cap", "model": body["model"],
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": "已按网关最高限额完整输出。"}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 12, "total_tokens": 22},
                }).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(ok)))
                self.end_headers()
                self.wfile.write(ok)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), CapTestHandler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            cap_base = f"http://127.0.0.1:{httpd.server_port}/v1"
            listed = moyu_provider.list_models({"base_url": cap_base, "api_key": ""})
            self.assertEqual(listed["models"], ["custom-1m-gateway"])
            live_caps = moyu_provider.resolve_model_capabilities("custom-1m-gateway", cap_base)
            self.assertEqual(live_caps["source"], "provider_api")
            self.assertEqual(live_caps["context_window"], 1_048_576)
            self.assertEqual(live_caps["max_output_tokens"], 65_536)

            res = moyu_provider.call_chat_completion(
                {"base_url": cap_base, "model": "custom-1m-gateway", "api_key": ""},
                [{"role": "user", "content": "继续写"}],
                task="continue", max_tokens=64_000, stream=False,
            )
            self.assertEqual(seen_max_tokens, [64_000, 16_384])
            self.assertEqual(res["text"], "已按网关最高限额完整输出。")
            self.assertEqual(res["request_audit"]["provider_clamped_max_tokens"], 16_384)
            learned_caps = moyu_provider.resolve_model_capabilities("custom-1m-gateway", cap_base)
            self.assertEqual(learned_caps["max_output_tokens"], 16_384)
        finally:
            httpd.shutdown()
            httpd.server_close()

        # 4. /api/studio/model-capabilities/sync 自动把旧默认 3000 升级为 deepseek-flash 的 64000
        with server.connect() as conn:
            moyu_settings._write_settings(conn, "default-project", {
                "base_url": "https://api.deepseek.com",
                "model": "deepseek-flash",
                "models": {}, "task_parameters": {}, "styles": {"tone": "", "instructions": ""},
                "parameters": {"temperature": 0.65, "max_tokens": 3000},
                "daily_limit": 0, "last_probe": None,
            })
        status, info = self.api("GET", "/api/studio/model-capabilities")
        self.assertEqual(status, 200)
        self.assertEqual(info["model_capabilities"]["context_window"], 1_000_000)
        self.assertEqual(info["retrieval_profile_limits"]["max_tokens"][1], 4_000_000)

        status, synced = self.api("POST", "/api/studio/model-capabilities/sync", {"force": False})
        self.assertEqual(status, 200)
        self.assertTrue(synced["synced"])
        self.assertEqual(synced["upgraded_max_tokens"], 64_000)
        self.assertEqual(synced["settings"]["parameters"]["max_tokens"], 64_000)

    def test_prompt_workshop_master_suites_render_export_import_and_restore(self):
        from backend import moyu_prompt_templates

        # 1. 目录返回全部 8 套大师套装与 12 枚写作技法积木
        status, cat = self.api("GET", "/api/studio/prompt-workshop/catalog")
        self.assertEqual(status, 200)
        self.assertEqual(len(cat["suites"]), 8)
        self.assertEqual(len(cat["snippets"]), 12)
        self.assertIsNone(cat["active_suite_id"])

        # 2. 逐套逐动作校验变量契约：严禁任何非法或缺失占位符
        for suite in cat["suites"]:
            for action, body in suite["templates"].items():
                check = moyu_prompt_templates.validate_template_variables(action, body)
                self.assertEqual(check["unknown"], [], f"{suite['id']}/{action} 含非法占位符")
                self.assertEqual(check["missing"], [], f"{suite['id']}/{action} 缺必填占位符")

        # 3. 一键启用「GitHub 融合旗舰大师套」，确认实时接管后端渲染且 22 条内置出厂模板未动
        factory_continue = moyu_prompt_templates.builtin_body("ai.task.continue")
        status, applied = self.api("POST", "/api/studio/prompt-workshop/apply-suite", {
            "suite_id": "flagship-deslop-serial",
        })
        self.assertEqual(status, 200)
        self.assertEqual(applied["active_suite_id"], "flagship-deslop-serial")
        self.assertIn("Scene-Sequel", moyu_prompt_templates.render("ai.task.continue"))
        self.assertIn("N1–N10", moyu_prompt_templates.render("ai.system"))
        self.assertIn("分卷规划", moyu_prompt_templates.render("planning.stage", stage_label="分卷规划"))

        # 验证真实 ai_prompt_preview 可无报错拼装全部核心任务
        preview = server.ai_prompt_preview(
            "continue",
            {"current_chapter": {"id": "ch1", "title": "第1章", "body": "雨夜长街。"}},
            "自然续写",
            "text",
            config={"base_url": "http://127.0.0.1:9/v1", "model": "deepseek-flash", "max_tokens": 64000, "styles": {}},
        )
        self.assertIn("Scene-Sequel", preview["system"])
        self.assertIn("N1–N10", preview["system"])

        # 4. 切换至「起点白金玄幻套」自动替换旧套装覆盖，不残留冗余条目
        status, switched = self.api("POST", "/api/studio/prompt-workshop/apply-suite", {
            "suite_id": "qidian-xuanhuan-power",
        })
        self.assertEqual(status, 200)
        self.assertEqual(switched["active_suite_id"], "qidian-xuanhuan-power")
        self.assertIn("玄幻修仙正文续写", moyu_prompt_templates.render("ai.task.continue"))
        customs = [t for t in switched["templates"] if not t["is_builtin"]]
        self.assertEqual(len(customs), 7)

        # 5. 导出 JSON 包 → 全部恢复出厂默认 → 导入还原
        status, exported = self.api("GET", "/api/studio/prompt-workshop/export")
        self.assertEqual(status, 200)
        self.assertEqual(exported["format"], "moyu-prompt-pack-v1")
        self.assertEqual(len(exported["templates"]), 7)

        status, restored = self.api("POST", "/api/studio/prompt-workshop/restore-all", {})
        self.assertEqual(status, 200)
        self.assertEqual(restored["removed_custom_count"], 7)
        self.assertEqual(moyu_prompt_templates.render("ai.task.continue"), factory_continue)
        self.assertEqual(len(restored["templates"]), 22)

        status, imported = self.api("POST", "/api/studio/prompt-workshop/import", {
            "templates": exported["templates"],
            "replace_existing": True,
        })
        self.assertEqual(status, 200)
        self.assertEqual(imported["imported_count"], 7)
        self.assertEqual(imported["active_suite_id"], "qidian-xuanhuan-power")

        # 收尾恢复出厂，避免影响后续测试进程缓存
        self.api("POST", "/api/studio/prompt-workshop/restore-all", {})

    def test_project_hub_and_profile_lifecycle(self):
        # 1. 初始项目大厅结构与默认项目扩展字段
        status, initial_hub = self.api("GET", "/api/studio/projects/hub")
        self.assertEqual(status, 200)
        self.assertIn("projects", initial_hub)
        self.assertIn("summary", initial_hub)
        default_row = next((p for p in initial_hub["projects"] if p["id"] == "default-project"), None)
        self.assertIsNotNone(default_row)
        for field in (
            "channel", "pov", "target_chapters", "protagonist", "tags",
            "cover_theme", "completed_chapters", "record_count", "pending_memory_count",
        ):
            self.assertIn(field, default_row)
        self.assertEqual(default_row["cover_theme"], "ink")

        # 2. 创建在写、完稿与归档三部作品并写入章节/设定/待审与已确认记忆
        status, c_active = self.api("POST", "/api/projects", {"title": "雾港档案", "genre": "悬疑推理"})
        self.assertEqual(status, 201)
        p_active = c_active["project"]["id"]
        h_active = {"X-Moyu-Project": p_active}

        status, st_active = self.api("GET", "/api/state", headers=h_active)
        self.assertEqual(status, 200)
        base_record_count = len(st_active["records"])
        ch1_id = st_active["chapters"][0]["id"]
        status, _ = self.api("PATCH", f"/api/chapters/{ch1_id}", {
            "title": "第一章 雾港钟楼",
            "body": "沈清晏推开钟楼铁门，看见怀表停在三点。",
            "status": "完成",
            "expected_head": st_active["head_revision"],
        }, headers=h_active)
        self.assertEqual(status, 200)

        status, st_active2 = self.api("GET", "/api/state", headers=h_active)
        status, ch2 = self.api("POST", "/api/chapters", {
            "title": "第二章 潮汐草稿",
            "body": "潮水漫过旧码头石阶。",
            "status": "草稿",
            "expected_head": st_active2["head_revision"],
        }, headers=h_active)
        self.assertEqual(status, 201)

        status, st_active3 = self.api("GET", "/api/state", headers=h_active)
        status, ch_del = self.api("POST", "/api/chapters", {
            "title": "第三章 待删完成章",
            "body": "这一章稍后移入回收站，不应计入完成章数。",
            "status": "完成",
            "expected_head": st_active3["head_revision"],
        }, headers=h_active)
        self.assertEqual(status, 201)
        status, st_active4 = self.api("GET", "/api/state", headers=h_active)
        status, _ = self.api("DELETE", f"/api/chapters/{ch_del['id']}", {
            "reason": "回收站不计入完成章统计",
            "expected_head": st_active4["head_revision"],
        }, headers=h_active)
        self.assertEqual(status, 200)

        # 2 条活跃设定 + 1 条已归档设定
        status, r1 = self.api("POST", "/api/records", {
            "type": "人物", "name": "沈清晏", "description": "雾港调查员。",
        }, headers=h_active)
        self.assertEqual(status, 201)
        status, r2 = self.api("POST", "/api/records", {
            "type": "地点", "name": "雾港钟楼", "description": "旧城地标。",
        }, headers=h_active)
        self.assertEqual(status, 201)
        status, r_arch = self.api("POST", "/api/records", {
            "type": "物品", "name": "废弃道具", "description": "准备归档。",
        }, headers=h_active)
        self.assertEqual(status, 201)
        status, _ = self.api("DELETE", f"/api/records/{r_arch['id']}", {"reason": "归档测试"}, headers=h_active)
        self.assertEqual(status, 200)

        # 2 条待确认记忆 + 1 条已确认记忆（仅待确认计入 pending_memory_count）
        for idx in (1, 2):
            status, _ = self.api("POST", "/api/memory", {
                "type": "事件", "name": f"待确认线索{idx}", "note": f"待核实线索 {idx}", "status": "待确认",
            }, headers=h_active)
            self.assertEqual(status, 201)
        status, _ = self.api("POST", "/api/memory", {
            "type": "人物",
            "name": "沈清晏",
            "note": "沈清晏进入雾港钟楼",
            "status": "已确认",
            "source_chapter_id": ch1_id,
            "source_quote": "沈清晏推开钟楼铁门，看见怀表停在三点。",
        }, headers=h_active)
        self.assertEqual(status, 201)

        # 创建完稿作品与已归档作品
        status, c_done = self.api("POST", "/api/projects", {"title": "完稿长篇样本", "genre": "历史权谋"})
        self.assertEqual(status, 201)
        p_done = c_done["project"]["id"]
        status, done_prof = self.api("POST", f"/api/studio/projects/{p_done}/profile", {
            "book_status": "complete",
            "channel": "严肃/出版长篇",
            "cover_theme": "amber",
        })
        self.assertEqual(status, 200)
        self.assertEqual(done_prof["project"]["book_status"], "complete")

        status, c_arch = self.api("POST", "/api/projects", {"title": "归档旧作样本", "genre": "科幻末世"})
        self.assertEqual(status, 201)
        p_arch = c_arch["project"]["id"]
        h_arch = {"X-Moyu-Project": p_arch}
        status, st_arch = self.api("GET", "/api/state", headers=h_arch)
        self.assertEqual(status, 200)
        status, _ = self.api("PATCH", f"/api/chapters/{st_arch['chapters'][0]['id']}", {
            "title": "归档章",
            "body": "这段归档作品的正文字数不应计入活跃汇总。",
            "expected_head": st_arch["head_revision"],
        }, headers=h_arch)
        self.assertEqual(status, 200)
        status, _ = self.api("PATCH", f"/api/projects/{p_arch}", {"archived": True})
        self.assertEqual(status, 200)

        # 3. 核验 /api/studio/projects/hub 聚合统计与计数准确性
        status, hub = self.api("GET", "/api/studio/projects/hub")
        self.assertEqual(status, 200)
        by_id = {item["id"]: item for item in hub["projects"]}
        self.assertEqual(by_id[p_active]["completed_chapters"], 1)
        self.assertEqual(by_id[p_active]["record_count"], base_record_count + 2)
        self.assertEqual(by_id[p_active]["pending_memory_count"], 2)

        unarchived = [item for item in hub["projects"] if not item.get("archived")]
        self.assertEqual(hub["summary"]["total_projects"], 4)
        self.assertEqual(hub["summary"]["active_projects"], 2)
        self.assertEqual(hub["summary"]["completed_projects"], 1)
        self.assertEqual(hub["summary"]["archived_projects"], 1)
        self.assertEqual(
            hub["summary"]["total_characters"],
            sum(int(item.get("characters") or 0) for item in unarchived),
        )
        self.assertEqual(
            hub["summary"]["total_chapters"],
            sum(int(item.get("chapter_count") or 0) for item in unarchived),
        )
        self.assertGreater(int(by_id[p_arch]["characters"]), 0)

        # 4. POST /api/studio/projects/<pid>/profile 全量更新与持久化验证
        full_payload = {
            "title": "雾港档案·典藏修订",
            "summary": "调查员在雾港钟楼追查失踪钟表匠。",
            "genre": "规则怪谈",
            "goal": 320000,
            "book_status": "writing",
            "channel": "悬疑脑洞",
            "pov": "第三人称限知",
            "target_chapters": 120,
            "protagonist": "沈清晏",
            "tags": ["规则怪谈", "雾港", "群像"],
            "cover_theme": "jade",
        }
        status, updated_full = self.api("POST", f"/api/studio/projects/{p_active}/profile", full_payload)
        self.assertEqual(status, 200)
        self.assertTrue(updated_full["ok"])
        proj_full = updated_full["project"]
        for key, expected in full_payload.items():
            self.assertEqual(proj_full[key], expected, f"字段 {key} 未按全量更新生效")

        # 5. 局部更新不清空未传字段（仅改扩展字段，再仅改核心字段）
        status, partial_ext = self.api("POST", f"/api/studio/projects/{p_active}/profile", {
            "pov": "第一人称主视角",
            "tags": "规则怪谈、多线叙事、规则怪谈",
        })
        self.assertEqual(status, 200)
        p_after_ext = partial_ext["project"]
        self.assertEqual(p_after_ext["pov"], "第一人称主视角")
        self.assertEqual(p_after_ext["tags"], ["规则怪谈", "多线叙事"])
        self.assertEqual(p_after_ext["title"], full_payload["title"])
        self.assertEqual(p_after_ext["summary"], full_payload["summary"])
        self.assertEqual(p_after_ext["genre"], full_payload["genre"])
        self.assertEqual(p_after_ext["goal"], full_payload["goal"])
        self.assertEqual(p_after_ext["book_status"], full_payload["book_status"])
        self.assertEqual(p_after_ext["channel"], full_payload["channel"])
        self.assertEqual(p_after_ext["target_chapters"], full_payload["target_chapters"])
        self.assertEqual(p_after_ext["protagonist"], full_payload["protagonist"])
        self.assertEqual(p_after_ext["cover_theme"], full_payload["cover_theme"])

        status, partial_core = self.api("POST", f"/api/studio/projects/{p_active}/profile", {
            "goal": 450000,
        })
        self.assertEqual(status, 200)
        self.assertEqual(partial_core["project"]["goal"], 450000)
        self.assertEqual(partial_core["project"]["title"], full_payload["title"])
        self.assertEqual(partial_core["project"]["pov"], "第一人称主视角")
        self.assertEqual(partial_core["project"]["cover_theme"], "jade")

        # 回读 /api/studio/projects/hub 确认已持久化
        status, hub_persisted = self.api("GET", "/api/studio/projects/hub")
        self.assertEqual(status, 200)
        persisted_active = next(item for item in hub_persisted["projects"] if item["id"] == p_active)
        self.assertEqual(persisted_active["goal"], 450000)
        self.assertEqual(persisted_active["pov"], "第一人称主视角")
        self.assertEqual(persisted_active["tags"], ["规则怪谈", "多线叙事"])
        self.assertEqual(persisted_active["protagonist"], "沈清晏")

        # 6. 更新已归档项目档案时不会覆盖 archived=1
        status, arch_updated = self.api("POST", f"/api/studio/projects/{p_arch}/profile", {
            "title": "归档旧作样本·补充备注",
            "channel": "悬疑脑洞",
            "cover_theme": "slate",
        })
        self.assertEqual(status, 200)
        self.assertTrue(arch_updated["project"]["archived"])
        self.assertEqual(arch_updated["project"]["title"], "归档旧作样本·补充备注")
        with server.connect() as conn:
            ws_row = conn.execute(
                "SELECT archived FROM app_workspace WHERE project_id = ?", (p_arch,)
            ).fetchone()
            self.assertIsNotNone(ws_row)
            self.assertEqual(ws_row["archived"], 1)

        # 7. 参数边界校验 -> 400
        for bad_payload in (
            {"title": "   "},
            {"title": "字" * 201},
            {"book_status": "paused"},
            {"cover_theme": "neon_invalid"},
            {"target_chapters": -1},
        ):
            status, err = self.api("POST", f"/api/studio/projects/{p_active}/profile", bad_payload)
            self.assertEqual(status, 400, f"非法载荷应返回 400: {bad_payload!r}, 实际={err!r}")

        # 8. 不存在项目与已清理项目 -> 404
        status, _ = self.api("POST", "/api/studio/projects/nonexistent-project-id/profile", {"title": "不存在"})
        self.assertEqual(status, 404)

        status, purged = self.api("DELETE", f"/api/studio/projects/{p_arch}", {"confirm_delete": True})
        self.assertEqual(status, 200)
        self.assertEqual(purged["deleted"], p_arch)
        status, _ = self.api("POST", f"/api/studio/projects/{p_arch}/profile", {"title": "已清理不可改"})
        self.assertEqual(status, 404)

        status, hub_after_purge = self.api("GET", "/api/studio/projects/hub")
        self.assertEqual(status, 200)
        self.assertFalse(any(item["id"] == p_arch for item in hub_after_purge["projects"]))

        # 9. /api/doctor 健康检查
        status, doctor = self.api("GET", "/api/doctor")
        self.assertEqual(status, 200)
        self.assertTrue(doctor.get("ok"), f"doctor 不健康: {doctor!r}")

    def test_editorial_audit_dual_editor_scoring_and_rewrite_loop(self) -> None:
        """核验 POST /api/studio/editorial-audit 小编初审 + 主编六维打分、视角越界拦截与重修提分对比。"""
        status, state = self.api("GET", "/api/state")
        self.assertEqual(status, 200)
        pid = state["project"]["id"]
        ch_id = state["chapters"][0]["id"]

        # 1. 重度 AI 套话 + 天气开头 + 平铺直叙 + 鸡汤结尾 -> 低分退稿预警 (< 68)
        slop_text = (
            "清晨的阳光洒在大地上。林岚深吸一口气，心中五味杂陈。"
            "他的嘴角勾起一抹不易察觉的弧度，修长的手指敲了敲桌面，空气仿佛凝固了。"
            "不知道过了多久，经过一番努力，事情终于告一段落，他明白未来的路还很长，新的征程开始了。"
        )
        status, low_res = self.api("POST", "/api/studio/editorial-audit", {
            "text": slop_text,
            "task": "continue",
            "chapter_id": ch_id,
            "banned_cliches": ["敲了敲桌面"],
        })
        self.assertEqual(status, 200)
        self.assertTrue(low_res.get("ok"))
        low_audit = low_res["audit"]
        self.assertLess(low_audit["total_score"], 68, f"AI套话平庸稿分数过高: {low_audit['total_score']}")
        self.assertIn(low_audit["grade"], {"C", "D"})
        self.assertTrue(low_audit["low_score"])
        self.assertTrue(low_audit["recommend_rewrite"])
        self.assertEqual(len(low_audit["chief_editor"]["dimensions"]), 6)
        self.assertEqual(
            sum(d["score"] for d in low_audit["chief_editor"]["dimensions"])
            if low_audit["junior_editor"]["status"] != "needs_fix"
            else min(74, sum(d["score"] for d in low_audit["chief_editor"]["dimensions"])),
            low_audit["total_score"],
        )
        cliche_phrases = {item["phrase"] for item in low_audit["junior_editor"]["cliche_hits"]}
        self.assertIn("空气仿佛凝固", cliche_phrases)
        self.assertIn("敲了敲桌面", cliche_phrases)
        self.assertIn("打回", low_audit["decision_prompt"])
        self.assertTrue(low_audit["combined_checklist"])
        self.assertIn("编辑部退稿重修指令", low_audit["compiled_rewrite_prompt"])

        # 2. 高张力主流商业小说正文 + 传入上一稿分数 -> >= 83 分、A/S 级、正数提分对比
        vivid_text = (
            "“把账本交出来，不然我现在就打断你的腿！”\n\n"
            "铁门被人一脚踹开，锈渣扑簌簌掉在林岚肩头。冷风灌进昏暗的库房，夹着浓重的铁锈和潮湿泥水味。\n\n"
            "林岚没抬头，反手将半截断刀抵在桌面，指节攥得发白，声音冷得像冰水：“陈疤子，你带了七个人来，却忘了算门外那条狗是谁养的？”\n\n"
            "陈疤子脸色骤变，猛地逼近半步，抬手去抓桌上的铜盒。林岚却先一步踢翻木凳，滚烫的茶水迎面泼去！\n\n"
            "惨叫声刚起，院外突然炸开一声尖锐的哨响。下一秒，头顶吊灯啪地熄灭，黑暗里有人贴着林岚耳后低笑：“时间到了，你的底牌呢？”"
        )
        status, high_res = self.api("POST", "/api/studio/editorial-audit", {
            "text": vivid_text,
            "task": "continue",
            "chapter_id": ch_id,
            "previous_score": low_audit["total_score"],
        })
        self.assertEqual(status, 200)
        high_audit = high_res["audit"]
        self.assertGreaterEqual(high_audit["total_score"], 83, f"主流商业精品稿分数偏低: {high_audit['total_score']}")
        self.assertIn(high_audit["grade"], {"A", "S"})
        self.assertFalse(high_audit["low_score"])
        self.assertFalse(high_audit["recommend_rewrite"])
        self.assertEqual(high_audit["previous_score"], low_audit["total_score"])
        self.assertGreater(high_audit["score_delta"], 20)

        # 3. 第一人称项目档案设定下，纯第三人称叙述应触发小编视角越界红灯
        status, _ = self.api("POST", f"/api/studio/projects/{pid}/profile", {
            "pov": "第一人称主视角",
            "protagonist": "林岚",
        })
        self.assertEqual(status, 200)
        status, pov_res = self.api("POST", "/api/studio/editorial-audit", {
            "text": vivid_text,
            "task": "continue",
            "chapter_id": ch_id,
        })
        self.assertEqual(status, 200)
        pov_audit = pov_res["audit"]
        pov_check = next(c for c in pov_audit["junior_editor"]["checks"] if c["key"] == "pov")
        self.assertEqual(pov_check["status"], "fail")
        self.assertTrue(pov_audit["recommend_rewrite"])
        self.assertLessEqual(pov_audit["total_score"], 74)

        # 4. 企划大纲类生成（scene）同样执行小编+主编六维打分
        status, plan_res = self.api("POST", "/api/studio/editorial-audit", {
            "text": "1. 开场危机：陈疤子踹门逼账，林岚亮出假账本设局。\n2. 中段反转：暗桩倒戈，双方以生死筹码对峙。\n3. 章尾钩子：停电瞬间神秘雇主现身，倒计时只剩三分钟。",
            "task": "scene",
            "chapter_id": ch_id,
        })
        self.assertEqual(status, 200)
        self.assertEqual(plan_res["audit"]["mode"], "planning")
        self.assertEqual(len(plan_res["audit"]["chief_editor"]["dimensions"]), 6)

        # 5. 空文本参数边界校验 -> 400
        status, _ = self.api("POST", "/api/studio/editorial-audit", {"text": "   "})
        self.assertEqual(status, 400)

    def test_role_model_routing_and_dual_ai_savage_audit(self) -> None:
        """核验五角色模型路由读写持久化，以及小编+主编分配不同 AI 模型后的并发真审融合。"""
        calls: list[dict] = []

        class FakeDualAuditProvider(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                payload = json.loads(raw)
                model = str(payload.get("model") or "")
                msgs = payload.get("messages") or []
                joined = "\n".join(str(m.get("content") or "") for m in msgs if isinstance(m, dict))
                calls.append({"model": model, "path": self.path, "prompt_len": len(joined)})

                if "毒舌小编" in joined:
                    content = json.dumps({
                        "summary": "毒舌小编实测吐槽：满篇水词和AI腔，人物动作全靠旁白硬塞，赶紧返工！",
                        "status": "needs_fix",
                        "issues": [
                            {
                                "category": "去AI味",
                                "severity": "high",
                                "title": "小编点名：开头废话连篇全是套话",
                                "directive": "删掉前两句天气抒情，直接从门被踹开或冲突台词落笔。",
                            }
                        ],
                    }, ensure_ascii=False)
                elif "毒舌主编" in joined:
                    content = json.dumps({
                        "comment": "冲突像过家家，台词像念PPT，结尾彻底泄气，留不住任何一个付费读者。",
                        "dimensions": {
                            "opening_hook": 6,
                            "conflict_drive": 11,
                            "character_dialogue": 10,
                            "sensory_deslop": 7,
                            "rhythm_density": 6,
                            "ending_hook": 6,
                        },
                        "issues": [
                            {
                                "category": "冲突与爽点",
                                "severity": "high",
                                "title": "主编点名：中段缺核心对手压迫与反制",
                                "directive": "把“经过一番努力”删掉，改写为对手当场掀桌威逼、主角亮底牌反杀的具体交锋。",
                            }
                        ],
                    }, ensure_ascii=False)
                else:
                    content = "连接正常"

                body = json.dumps({
                    "id": "chatcmpl-dual-audit",
                    "object": "chat.completion",
                    "model": model,
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 20, "completion_tokens": 40, "total_tokens": 60},
                }, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        mock_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeDualAuditProvider)
        mock_thread = threading.Thread(target=mock_srv.serve_forever, daemon=True)
        mock_thread.start()
        try:
            mock_base = f"http://127.0.0.1:{mock_srv.server_port}/v1"

            # 1. 注册两个独立已验证模型：junior-flash-ai（小编）与 chief-pro-ai（主编）
            def register_conn(name: str, model: str) -> str:
                st_p, probe = self.api("POST", "/api/ai/connections/probe", {
                    "name": name,
                    "base_url": mock_base,
                    "model": model,
                    "api_key": "sk-test-role-key",
                })
                self.assertEqual(st_p, 200, f"probe 失败: {probe!r}")
                self.assertTrue(probe.get("probe", {}).get("success"), f"probe 未通过: {probe!r}")
                st_c, saved = self.api("POST", "/api/ai/connections", {
                    "verification_token": probe["verification_token"],
                    "name": name,
                })
                self.assertEqual(st_c, 200, f"保存连接失败: {saved!r}")
                return str(saved["connection"]["id"])

            conn_je = register_conn("毒舌小编快模型", "junior-flash-ai")
            conn_ce = register_conn("毒舌主编强模型", "chief-pro-ai")

            # 2. 写入并校验五角色模型分工路由
            status, saved_rr = self.api("POST", "/api/studio/role-routing", {
                "writer_connection_id": conn_ce,
                "editor_connection_id": conn_je,
                "junior_editor_connection_id": conn_je,
                "chief_editor_connection_id": conn_ce,
                "ai_audit_enabled": True,
                "harshness": "savage",
            })
            self.assertEqual(status, 200, f"保存角色路由失败: {saved_rr!r}")
            self.assertTrue(saved_rr.get("ok"))
            rr = saved_rr["role_routing"]
            self.assertEqual(rr["writer_connection_id"], conn_ce)
            self.assertEqual(rr["editor_connection_id"], conn_je)
            self.assertEqual(rr["junior_editor_connection_id"], conn_je)
            self.assertEqual(rr["chief_editor_connection_id"], conn_ce)
            self.assertTrue(rr["ai_audit_enabled"])
            self.assertEqual(rr["harshness"], "savage")

            # 非法连接 ID 应返回 400
            bad_st, _ = self.api("POST", "/api/studio/role-routing", {
                "chief_editor_connection_id": "nonexistent-conn-id",
            })
            self.assertEqual(bad_st, 400)

            # GET 回读验证持久化与可用连接列表
            status, got_rr = self.api("GET", "/api/studio/role-routing")
            self.assertEqual(status, 200)
            self.assertEqual(got_rr["role_routing"]["junior_editor_connection_id"], conn_je)
            self.assertEqual(got_rr["role_routing"]["chief_editor_connection_id"], conn_ce)
            conn_ids = {c["id"] for c in got_rr["connections"] if c.get("verified")}
            self.assertIn(conn_je, conn_ids)
            self.assertIn(conn_ce, conn_ids)

            # 3. 触发真 AI 小编 + 主编双审（显式 force_ai_audit=True 绕过本地测试地址短路）
            calls.clear()
            status, state = self.api("GET", "/api/state")
            self.assertEqual(status, 200)
            ch_id = state["chapters"][0]["id"]
            slop_text = (
                "清晨的阳光洒在大地上。林岚深吸一口气，心中五味杂陈，空气仿佛凝固了。"
                "经过一番努力，事情终于告一段落，未来的路还很长。"
            )
            status, ai_res = self.api("POST", "/api/studio/editorial-audit", {
                "text": slop_text,
                "task": "continue",
                "chapter_id": ch_id,
                "use_ai_models": True,
                "force_ai_audit": True,
            })
            self.assertEqual(status, 200, f"双审接口失败: {ai_res!r}")
            audit = ai_res["audit"]
            self.assertTrue(audit.get("ai_powered"), f"应当触发真实AI双审: {audit!r}")
            self.assertEqual(audit["junior_editor"].get("model_used"), "junior-flash-ai")
            self.assertEqual(audit["chief_editor"].get("model_used"), "chief-pro-ai")
            self.assertIn("毒舌小编实测吐槽", audit["junior_editor"]["summary"])
            self.assertIn("过家家", audit["chief_editor"]["comment"])
            self.assertIn("拍桌退稿", audit["verdict_headline"])
            self.assertEqual(audit["total_score"], 46)
            called_models = {c["model"] for c in calls}
            self.assertIn("junior-flash-ai", called_models)
            self.assertIn("chief-pro-ai", called_models)
            checklist_titles = [item["title"] for item in audit["combined_checklist"]]
            self.assertTrue(any("小编点名" in t for t in checklist_titles))
            self.assertTrue(any("主编点名" in t for t in checklist_titles))
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_commercial_story_conception_prompts_directions_and_bible(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        # 1. 目录返回 6 套商业内投立项预设、8 枚技法积木与 12 条脑洞种子
        status, cat = self.api("GET", "/api/studio/conception/catalog")
        self.assertEqual(status, 200, f"catalog 失败: {cat!r}")
        self.assertEqual(len(cat["presets"]), 6)
        self.assertEqual(len(cat["craft_chips"]), 8)
        self.assertEqual(len(cat["seed_ideas"]), 18)
        for p in cat["presets"]:
            self.assertTrue(p["system_prompt"] and p["directions_prompt"] and p["bible_prompt"])

        # 2. 保存与重置自定义立项提示词（全部归入 planning.* 动作组，校验 {{stage_label}}）
        status, saved_p = self.api("POST", "/api/studio/conception/save-prompt", {
            "system_prompt": "自定义总编人设：必须强冲突、禁烂大街人名。",
            "directions_prompt": "自定义三向构思：重点突出黄金三章反转。",
            "bible_prompt": "自定义企划圣经：必须提供反派利益网。",
            "planning_stage_prompt": "自定义分阶段规划：只规划 {{stage_label}}，严格保持 ID。",
        })
        self.assertEqual(status, 200, f"保存立项提示词失败: {saved_p!r}")
        self.assertIn("自定义总编人设", saved_p["saved_prompts"]["system_prompt"])
        self.assertIn("{{stage_label}}", saved_p["saved_prompts"]["planning_stage_prompt"])

        # 缺少 {{stage_label}} 必须拦截
        bad_st, bad_body = self.api("POST", "/api/studio/conception/save-prompt", {
            "planning_stage_prompt": "忘记写占位符的非法规划指令",
        })
        self.assertEqual(bad_st, 400)
        self.assertIn("stage_label", bad_body["error"])

        # 确认写入 app_prompt_template 后在提示词工坊里归入 planning. 分组
        status, tpls = self.api("GET", "/api/prompt-templates")
        self.assertEqual(status, 200)
        custom_actions = {t["action"] for t in tpls["templates"] if not t["is_builtin"]}
        self.assertTrue({"planning.conception.system", "planning.conception.directions", "planning.conception.bible"}.issubset(custom_actions))

        status, reset_p = self.api("POST", "/api/studio/conception/save-prompt", {"reset": True})
        self.assertEqual(status, 200)
        self.assertEqual(reset_p["saved_prompts"]["system_prompt"], "")

        # 3. 离线六维内投方案预演（允许空书名自动拟定爆款书名）
        spec = {
            "channel": "suspense",
            "channelLabel": "悬疑脑洞",
            "genre": "诸天无限",
            "tropes": ["无限流", "规则怪谈"],
            "goldenFinger": "零点篡改守则一个字，但改掉的字会反噬自身 24 小时",
            "pov": "first_person",
            "povLabel": "第一人称主视角",
            "totalChapters": 300,
            "totalVolumes": 6,
            "wordsPerChapter": 3000,
            "archetype": "高智商布局",
            "romance": "无CP搞事业",
            "pacing": "黄金三章快爽强钩子",
        }
        status, off_dirs = self.api("POST", "/api/studio/conception/directions", {
            "title": "",
            "seed_idea": "末班地铁驶入不存在的零号环线，广告牌全变成致命规则。",
            "spec": spec,
            "preset_id": "mystery-rule-closedloop",
            "force_offline": True,
        })
        self.assertEqual(status, 200)
        self.assertEqual(off_dirs["source"], "offline")
        self.assertEqual(len(off_dirs["directions"]), 3)
        self.assertTrue(all(d["suggested_title"] and len(d["golden_three_chapters"]) == 3 for d in off_dirs["directions"]))

        # 4. 真实（Mock HTTP）策划模型调用：验证自定义提示词透传、<think> 剥离、六维方向 + 企划圣经落库建章
        captured_prompts: list[str] = []

        class FakeConceptionProvider(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                model = str(payload.get("model") or "planner-pro")
                msgs = payload.get("messages") or []
                joined = "\n".join(str(m.get("content") or "") for m in msgs if isinstance(m, dict))
                captured_prompts.append(joined)
                if "连接正常" in joined:
                    content = "连接正常"
                elif '"overview_bible"' in joined:
                    bible_json = {
                        "overview_bible": {
                            "high_concept": "夜班地铁巡检员靠涂改致命广告牌一个字在零号环线反杀高维监管者。",
                            "market_positioning": "悬疑规则怪谈+高智商破局，对标顶级无限流留存节奏。",
                            "golden_finger_design": "红漆涂改笔：每晚改一字，被改掉的字会反噬自身 24 小时。",
                            "world_and_factions": "零号环线由高维列车长与暗网乘务派系瓜分乘客寿元。",
                            "volume_escalation": "首卷破零号环线，次卷切入地下枢纽城，终卷掀翻轨道总控。",
                            "narrative_iron_rules": "全程第一人称「我」强代入，所有破局依赖前文公平线索。",
                        },
                        "world_cards": [
                            {"type": "人物", "name": "周临渊", "aliases": ["老周"], "description": "【身份】地铁夜班巡检员\n【欲望】活着下车并找回失踪妹妹"},
                            {"type": "人物", "name": "韩铁山", "aliases": ["列车长"], "description": "【身份】零号环线首卷压迫者\n【动机】收割违规乘客补足列车燃料"},
                            {"type": "人物", "name": "许明珠", "aliases": ["法医乘客"], "description": "【身份】冷静法医\n【秘密】掌握三年前失踪专列验尸记录"},
                            {"type": "规则", "name": "红漆改字反噬律", "aliases": ["金手指"], "description": "【机制】涂改守则一字即重塑规则\n【硬代价】原字含义反噬自身 24 小时"},
                            {"type": "地点", "name": "零号环线七号车厢", "aliases": ["诡异车厢"], "description": "【氛围】冷白日光灯闪烁，广告牌血字每十分钟刷新一次"},
                            {"type": "势力", "name": "轨道清算司", "aliases": ["黑衣乘务"], "description": "【立场】维持高维吞噬秩序的冷酷执律机构"},
                        ],
                        "plot_threads": [
                            {"title": "妹妹的车票编号", "text": "第1章检票机吐出的残票编号与三年前停运列车完全一致。"},
                            {"title": "红漆笔的旧主人", "text": "笔杆内侧刻着韩铁山年轻时的工号，揭开列车长也曾是反抗者。"},
                            {"title": "终站不存在的秘密", "text": "零号环线根本没有终点站，除非烧毁第零节动力炉。"},
                        ],
                        "chief_editor_audit": {
                            "score": 89,
                            "grade": "A",
                            "summary": "高概念炸裂、反噬代价极有戏剧张力，开局三章悬念密度过关。",
                            "strengths": ["改字反噬机制极有脑洞", "人物阵营关系紧凑"],
                            "risks": ["注意每次改字严格兑现反噬，防止开挂失控"],
                        },
                        "volumes": [
                            {
                                "title": "第 1 卷 零号环线",
                                "summary": "周临渊被拖入不存在的末班地铁，以红漆改字硬刚列车长韩铁山。",
                                "chapters": [
                                    {
                                        "title": "第 1 章 零点十三分的广告牌",
                                        "goal": "末班车停电后驶入零号环线，广告牌渗血变成致命守则，周临渊发现红漆笔能改字。",
                                        "pov": "周临渊（第一人称「我」）",
                                        "hook": "我刚把「禁看窗外」改成「禁看窗内」，车窗玻璃上却贴出一张我妹妹的脸。",
                                        "scenes": [
                                            {"title": "末班车异变", "goal": "抛出致命守则与首个违规者惨死画面", "location": "七号车厢", "pov": "周临渊（第一人称「我」）"},
                                            {"title": "红漆改字", "goal": "试探涂改一字并初尝反噬代价", "location": "车厢连接处", "pov": "周临渊（第一人称「我」）"},
                                        ],
                                    },
                                    {
                                        "title": "第 2 章 补票人的算盘",
                                        "goal": "韩铁山登车查票围猎，周临渊联手法医许明珠利用守则字眼漏洞反将一军。",
                                        "pov": "周临渊（第一人称「我」）",
                                        "hook": "韩铁山退走前盯着我的红漆笔低语：那支笔的前任主人昨天刚死在三号车厢。",
                                        "scenes": [
                                            {"title": "查票对峙", "goal": "承受高强度规则压迫与话术试探", "location": "七号车厢", "pov": "周临渊（第一人称「我」）"},
                                            {"title": "漏洞反杀", "goal": "借改字反制查票员并拿到首份关键物证", "location": "驾驶室门外", "pov": "周临渊（第一人称「我」）"},
                                        ],
                                    },
                                ],
                            }
                        ],
                    }
                    content = "<think>正在推演商业立项六维结构与设定卡…</think>\n" + json.dumps(bible_json, ensure_ascii=False)
                else:
                    dirs_json = {
                        "directions": [
                            {
                                "suggested_title": "末班地铁改字人",
                                "title": "红漆改规反杀线",
                                "tag": "规则怪谈 · 强反转",
                                "high_concept": "末班车巡检员靠涂改致命守则的一个字反杀列车长，代价是原字反噬自身。",
                                "core_selling_point": "3秒看懂的极致反差脑洞+高智商文字漏洞博弈。",
                                "premise": "夜班巡检员周临渊误入零号环线，手握能改写广告牌守则的红漆笔，在列车长韩铁山围猎下杀出血路。",
                                "protagonist": {"name": "周临渊", "identity": "夜班巡检员", "personality": "冷静狠绝", "desire": "寻回失踪妹妹", "flaw": "极度多疑"},
                                "antagonist": {"name": "韩铁山", "identity": "零号列车长", "conflict_drive": "收割乘客寿元维持列车"},
                                "golden_finger": {"name": "红漆涂改笔", "mechanism": "每晚涂改守则一字", "upgrade_path": "单字→词组→条款置换", "hard_cost": "原字反噬自身24小时"},
                                "world_rule": "午夜零号环线吞噬城市失踪者，守则即法则。",
                                "location": "零号环线七号车厢",
                                "conflict": "每改一字救命，都会让自己背上更致命的反噬。",
                                "hook": "车窗倒影里站着三年前失踪的妹妹。",
                                "golden_three_chapters": [
                                    "第1章：首屏300字末班车熄灯，广告牌渗血成守则，初次改字保命。",
                                    "第2章：列车长查票逼死退路，利用字眼漏洞反杀并结识法医许明珠。",
                                    "第3章：首战立威抢下残票线索，揭开零号环线没有终点的惊天悬念。",
                                ],
                                "foreshadowing": "红漆笔杆内侧刻着列车长韩铁山二十年前的工号。",
                                "chief_editor_score": 91,
                                "chief_editor_verdict": "极罕见的高留存脑洞，改字反噬天然制造博弈张力，立刻给签！",
                            }
                        ]
                    }
                    content = "<think>构思三套商业内投方案…</think>\n" + json.dumps(dirs_json, ensure_ascii=False)

                body = json.dumps({
                    "id": "chatcmpl-conception",
                    "object": "chat.completion",
                    "model": model,
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 50, "completion_tokens": 120, "total_tokens": 170},
                }, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        mock_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeConceptionProvider)
        mock_thread = threading.Thread(target=mock_srv.serve_forever, daemon=True)
        mock_thread.start()
        try:
            mock_base = f"http://127.0.0.1:{mock_srv.server_port}/v1"
            st_p, probe = self.api("POST", "/api/ai/connections/probe", {
                "name": "商业策划模型",
                "base_url": mock_base,
                "model": "planner-pro-ai",
                "api_key": "sk-test-conception",
            })
            self.assertEqual(st_p, 200)
            st_c, saved = self.api("POST", "/api/ai/connections", {
                "verification_token": probe["verification_token"],
                "name": "商业策划模型",
            })
            self.assertEqual(st_c, 200)
            conn_id = saved["connection"]["id"]
            self.api("POST", "/api/studio/role-routing", {"editor_connection_id": conn_id})

            captured_prompts.clear()
            status, ai_dirs = self.api("POST", "/api/studio/conception/directions", {
                "title": "",
                "seed_idea": "末班地铁改字求生",
                "spec": spec,
                "preset_id": "mystery-rule-closedloop",
                "custom_prompts": {
                    "system_prompt": "【自定义商业内投暗号-SYS】严苛总编审稿标准。",
                    "directions_prompt": "【自定义商业内投暗号-DIR】构思三套高概念方案。",
                },
                "force_ai": True,
            })
            self.assertEqual(status, 200, f"AI 方向生成失败: {ai_dirs!r}")
            self.assertEqual(ai_dirs["source"], "ai")
            self.assertEqual(ai_dirs["model_used"], "planner-pro-ai")
            self.assertEqual(ai_dirs["directions"][0]["suggested_title"], "末班地铁改字人")
            self.assertEqual(ai_dirs["directions"][0]["chief_editor_score"], 91)
            self.assertTrue(any("自定义商业内投暗号-SYS" in p and "自定义商业内投暗号-DIR" in p for p in captured_prompts))

            status, ai_bible = self.api("POST", "/api/studio/conception/bible", {
                "title": "末班地铁改字人",
                "seed_idea": "末班地铁改字求生",
                "spec": spec,
                "direction": ai_dirs["directions"][0],
                "counts": {"volumes": 1, "chapters_per_volume": 2, "scenes_per_chapter": 2},
                "preset_id": "mystery-rule-closedloop",
                "force_ai": True,
            })
            self.assertEqual(status, 200, f"AI 企划圣经失败: {ai_bible!r}")
            self.assertEqual(ai_bible["source"], "ai")
            self.assertGreaterEqual(len(ai_bible["world_cards"]), 6)
            self.assertTrue(any(c["name"] == "周临渊" and c["type"] == "人物" for c in ai_bible["world_cards"]))
            self.assertTrue(any("立项档案" in c["name"] and c["type"] == "规则" for c in ai_bible["world_cards"]))
            self.assertEqual(len(ai_bible["plot_threads"]), 3)
            self.assertEqual(ai_bible["chief_editor_audit"]["score"], 89)
            self.assertEqual(len(ai_bible["blueprint"]["volumes"][0]["chapters"]), 2)

            # 验证生成的 blueprint 可直接通过原生 PUT /api/blueprint 与 materialize 建章
            st_bp, cur_bp = self.api("GET", "/api/blueprint")
            self.assertEqual(st_bp, 200)
            st_put, saved_bp = self.api("PUT", "/api/blueprint", {
                "blueprint": ai_bible["blueprint"],
                "expected_version": cur_bp["version"],
            })
            self.assertEqual(st_put, 200, f"保存企划蓝图失败: {saved_bp!r}")
            st_mat, mat_res = self.api("POST", "/api/blueprint/materialize", {
                "expected_version": saved_bp["version"],
            })
            self.assertEqual(st_mat, 200, f"实体化建章失败: {mat_res!r}")
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()
            self.api("POST", "/api/studio/prompt-workshop/restore-all", {})

    def test_ai_editorial_department_executive_verdict_scope_guard_and_rewrite_apply(self) -> None:
        """核验四级 AI 编辑部：选区越界红灯拦截、总编签发制度持久化，以及 POST /api/studio/editorial-rewrite 靶向返修与原生采纳闭环。"""
        import hashlib
        import re
        import time
        captured_prompts: list[str] = []

        class FakeRewriteProvider(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                payload = json.loads(raw)
                model = str(payload.get("model") or "")
                msgs = payload.get("messages") or []
                joined = "\n".join(str(m.get("content") or "") for m in msgs if isinstance(m, dict))
                captured_prompts.append(joined)
                if "连接测试" in joined:
                    content = "连接正常"
                else:
                    content = (
                        "瓷片在油绳上蹭出刺耳白痕，却连绳皮都没划破。\n\n"
                        "“省省吧。”赵三从左边黑影里咳出一口血沫，“桐油泡透的绳，前头那个磨烂了掌心也没割断。”"
                    )
                if payload.get("stream"):
                    chunk1 = json.dumps({
                        "id": "chatcmpl-ed-rewrite",
                        "object": "chat.completion.chunk",
                        "model": model,
                        "choices": [{"index": 0, "delta": {"content": content}, "finish_reason": None}],
                    }, ensure_ascii=False)
                    chunk2 = json.dumps({
                        "id": "chatcmpl-ed-rewrite",
                        "object": "chat.completion.chunk",
                        "model": model,
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                    }, ensure_ascii=False)
                    body = f"data: {chunk1}\n\ndata: {chunk2}\n\ndata: [DONE]\n\n".encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                else:
                    body = json.dumps({
                        "id": "chatcmpl-ed-rewrite",
                        "object": "chat.completion",
                        "model": model,
                        "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": 30, "completion_tokens": 60, "total_tokens": 90},
                    }, ensure_ascii=False).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

        mock_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeRewriteProvider)
        mock_thread = threading.Thread(target=mock_srv.serve_forever, daemon=True)
        mock_thread.start()
        try:
            mock_base = f"http://127.0.0.1:{mock_srv.server_port}/v1"

            # 1. 注册 AI 作者与总编模型连接，并保存六工位角色分工 + 自动返修轮数 + 签发分数线
            st_p, probe = self.api("POST", "/api/ai/connections/probe", {
                "name": "AI作者主笔模型",
                "base_url": mock_base,
                "model": "writer-pro-ai",
                "api_key": "sk-test-writer",
            })
            self.assertEqual(st_p, 200)
            st_c, saved = self.api("POST", "/api/ai/connections", {
                "verification_token": probe["verification_token"],
                "name": "AI作者主笔模型",
            })
            self.assertEqual(st_c, 200)
            conn_writer = str(saved["connection"]["id"])

            st_rr, rr_res = self.api("POST", "/api/studio/role-routing", {
                "writer_connection_id": conn_writer,
                "executive_editor_connection_id": conn_writer,
                "auto_revise_rounds": 2,
                "pass_score": 85,
            })
            self.assertEqual(st_rr, 200, f"保存总编分工失败: {rr_res!r}")
            self.assertEqual(rr_res["role_routing"]["executive_editor_connection_id"], conn_writer)
            self.assertEqual(rr_res["role_routing"]["auto_revise_rounds"], 2)
            self.assertEqual(rr_res["role_routing"]["pass_score"], 85)

            st_get_rr, got_rr = self.api("GET", "/api/studio/role-routing")
            self.assertEqual(st_get_rr, 200)
            self.assertEqual(got_rr["role_routing"]["executive_editor_connection_id"], conn_writer)
            self.assertEqual(got_rr["role_routing"]["auto_revise_rounds"], 2)
            self.assertEqual(got_rr["role_routing"]["pass_score"], 85)

            # 2. 局部划词润色若擅自膨胀 4 倍（原选区 65 字 -> 420 字），编辑应亮 scope_runaway 红灯且总编退回
            st_state, state = self.api("GET", "/api/state")
            self.assertEqual(st_state, 200)
            ch = state["chapters"][0]
            ch_id = ch["id"]
            original_sel = "瓷片在油绳上蹭出白痕。赵三在暗处说：“油绳割不动，前头那人磨破了手也没割断。”"
            st_upd, upd_state = self.api("PUT", "/api/state", {
                **state,
                "chapters": [{**ch, "body": original_sel + "\n\n铁门外传来沉重脚步声。"}, *state["chapters"][1:]],
            })
            self.assertEqual(st_upd, 200)
            fresh_state = upd_state.get("state") if isinstance(upd_state.get("state"), dict) else upd_state
            fresh_ch = fresh_state["chapters"][0]

            runaway_draft = (original_sel + "\n\n" + "他又继续写了一整段擅自发明的新剧情与系统规则，检测到阵眼七日清零警告。" * 12)
            st_aud, aud_res = self.api("POST", "/api/studio/editorial-audit", {
                "text": runaway_draft,
                "task": "polish",
                "chapter_id": ch_id,
                "source_chars": len(re.sub(r"\s+", "", original_sel)),
                "selection_mode": True,
                "use_ai_models": False,
            })
            self.assertEqual(st_aud, 200, f"选区审稿失败: {aud_res!r}")
            audit = aud_res["audit"]
            scope_check = next(c for c in audit["junior_editor"]["checks"] if c["key"] == "scope_runaway")
            self.assertEqual(scope_check["status"], "fail")
            self.assertLessEqual(audit["total_score"], 74)
            self.assertEqual(audit["executive_editor"]["verdict"], "reject_rewrite")
            self.assertIn("局部选区精修纪律", audit["executive_editor"]["word_budget_rule"])
            self.assertTrue(audit["executive_editor"]["mandate_prompt"])

            # 3. 通过 POST /api/studio/editorial-rewrite 按总编施工单执行靶向返修，确认高优先级提示词直达 AI 作者且可原生采纳
            captured_prompts.clear()
            body_text = fresh_ch["body"]
            body_hash = hashlib.sha256(body_text.encode("utf-8")).hexdigest()
            sel_source = {
                "project_id": state["project"]["id"],
                "branch_id": state.get("branch_id") or "main",
                "chapter_id": ch_id,
                "source_revision_id": fresh_ch["revision_id"],
                "source_body_hash": body_hash,
                "range": {"start": 0, "end": len(original_sel), "quote": original_sel},
                "mode": "replace",
            }
            st_rw, rw_res = self.api("POST", "/api/studio/editorial-rewrite", {
                "chapter_id": ch_id,
                "task": "polish",
                "source": sel_source,
                "rejected_text": runaway_draft,
                "notes": "原选区 100 字，返修稿严格保持在约 78–145 字\n" + audit["executive_editor"]["mandate_prompt"],
                "author_note": "砍掉虚假阵眼规则，只精修原选区 100 字油绳与赵三对话",
                "keep_strengths": audit["executive_editor"]["keep_strengths"],
                "previous_score": audit["total_score"],
                "round_index": 2,
            })
            self.assertEqual(st_rw, 202, f"靶向返修入队失败: {rw_res!r}")
            self.assertTrue(rw_res.get("ok"))
            job_id = rw_res["job"]["id"]
            run_id = rw_res["job"]["ai_run_id"]

            finished = None
            for _ in range(40):
                st_q, q_res = self.api("GET", "/api/ai/queue")
                self.assertEqual(st_q, 200)
                found = next((j for j in q_res.get("jobs", []) if j["id"] == job_id), None)
                if found and found["status"] in {"success", "failed", "canceled"}:
                    finished = found
                    break
                time.sleep(0.15)
            self.assertIsNotNone(finished, "返修任务未在预期时间内结束")
            self.assertEqual(finished["status"], "success", f"返修任务执行失败: {finished!r}")
            self.assertNotIn("100 字", str(finished.get("instruction") or ""), "clean_instruction 不得残留硬字数正则触发词")
            self.assertTrue(any("总编退稿返修军令" in p and "砍掉虚假阵眼规则" in p for p in captured_prompts))

            rewritten_text = finished["result"]["text"]
            st_aud2, aud_res2 = self.api("POST", "/api/studio/editorial-audit", {
                "text": rewritten_text,
                "task": "polish",
                "chapter_id": ch_id,
                "source_chars": len(re.sub(r"\s+", "", original_sel)),
                "selection_mode": True,
                "previous_score": audit["total_score"],
                "use_ai_models": False,
            })
            self.assertEqual(st_aud2, 200)
            audit2 = aud_res2["audit"]
            scope_check2 = next(c for c in audit2["junior_editor"]["checks"] if c["key"] == "scope_runaway")
            self.assertEqual(scope_check2["status"], "pass")
            self.assertGreater(audit2["total_score"], audit["total_score"])

            # 4. 返修候选可直接通过原生 /api/ai/runs/<run_id>/apply 无缝替换原选区
            st_app, app_res = self.api("POST", f"/api/ai/runs/{run_id}/apply", {
                **sel_source,
                "start": 0,
                "end": len(original_sel),
                "replacement": rewritten_text,
                "candidate_hash": hashlib.sha256(rewritten_text.encode("utf-8")).hexdigest(),
                "decision": "accepted",
                "expected_head": fresh_state.get("head_revision"),
                "reason": "总编复审通过采纳",
            })
            self.assertEqual(st_app, 200, f"返修稿原生采纳失败: {app_res!r}")
            self.assertTrue(app_res.get("applied"))
            self.assertIn("赵三从左边黑影里咳出一口血沫", app_res["chapter"]["body"])
            self.assertIn("铁门外传来沉重脚步声。", app_res["chapter"]["body"])
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_v32_deep_continuity_audit_voice_profile_and_review_sync(self):
        """v32 回归：文风持久化禁词、长章保真切片、审稿签发零 409 同步、自动摘要与沙盒零污染。"""
        import sqlite3

        # 1. 文风样本与自定义禁词持久化 + 审稿自动检测（无需前端透传 banned_cliches）
        st_vp_set, vp_set = self.api("POST", "/api/studio/voice-profile", {
            "sample_text": "冷雨敲打铁皮棚，陈墨反手扣住锈刀柄，一言不发地盯紧门外阴影。",
            "banned_words": ["星辰大海", "嘴角微扬"],
            "style_preset": "cold-hard",
        })
        self.assertEqual(st_vp_set, 200, f"保存文风失败: {vp_set!r}")
        self.assertTrue(vp_set.get("ok"))
        self.assertEqual(vp_set["voice_profile"]["banned_words"], ["星辰大海", "嘴角微扬"])

        st_vp_get, vp_get = self.api("GET", "/api/studio/voice-profile")
        self.assertEqual(st_vp_get, 200)
        self.assertEqual(vp_get["voice_profile"]["style_preset"], "cold-hard")
        self.assertIn("陈墨反手扣住锈刀柄", vp_get["voice_profile"]["sample_text"])
        self.assertEqual(vp_get["voice_profile"]["banned_words"], ["星辰大海", "嘴角微扬"])

        st_ban_aud, ban_aud = self.api("POST", "/api/studio/editorial-audit", {
            "text": "他推开铁窗望向远方，口中喃喃道我们的征途是星辰大海，随后提刀转身走入暴雨。",
            "task": "continue",
            "use_ai_models": False,
        })
        self.assertEqual(st_ban_aud, 200)
        hit_phrases = {h["phrase"] for h in ban_aud["audit"]["junior_editor"]["cliche_hits"]}
        self.assertIn("星辰大海", hit_phrases, f"持久化禁词应被审稿自动检出: {hit_phrases!r}")

        # 2. 长章保真切片：<=8000 字原样送审，>8500 字保留首段 + 中段 + 尾段断章钩子
        short_doc = "短章测试文本" * 200
        self.assertEqual(moyu_studio_ext._sample_audit_excerpt(short_doc), short_doc)

        long_doc = (
            "HEAD_ANCHOR_V32"
            + ("甲" * 4200)
            + "MID_CONFLICT_V32"
            + ("乙" * 4400)
            + "TAIL_CLIFFHANGER_HOOK_V32"
        )
        self.assertGreater(len(long_doc), 8500)
        sampled = moyu_studio_ext._sample_audit_excerpt(long_doc)
        self.assertLess(len(sampled), len(long_doc))
        self.assertIn("HEAD_ANCHOR_V32", sampled)
        self.assertIn("MID_CONFLICT_V32", sampled)
        self.assertIn("TAIL_CLIFFHANGER_HOOK_V32", sampled)

        # 3. 审稿签发同步 app_chapter_meta.review_status='passed'，不递增 state.version（零 409），且沙盒零污染
        st_rr, _ = self.api("POST", "/api/studio/role-routing", {
            "pass_score": 65,
            "ai_audit_enabled": False,
        })
        self.assertEqual(st_rr, 200)

        st_state, state = self.api("GET", "/api/state")
        self.assertEqual(st_state, 200)
        ch = state["chapters"][0]
        ch_id = ch["id"]
        strong_body = (
            "铁门“哐”地一声被踹开，冷风卷着煤渣扑在周临渊脸上。\n\n"
            "他反手扣住桌沿的铜镇纸，指节泛白，眼睛死死锁住门口那双沾满泥浆的军靴。“谁让你进来的？”\n\n"
            "来人提着一盏昏黄马灯，把一张折成三角形的黄纸拍在案头，纸角还渗着暗红蜡油。“三号井口塌了，上面点名要你今夜下井验尸。”\n\n"
            "周临渊没去碰那张纸，只盯着对方左手缺掉的小指冷笑一声：“三年前死在井底的张麻子，也是这副手相。你究竟替谁传话？”\n\n"
            "来人呼吸骤然一滞，马灯火苗猛地晃了一下，墙上影子拉长成扭曲兽形。\n\n"
            "门外骤雨劈啪砸落瓦片，黑暗里忽然响起三下极轻的敲窗声——那张黄纸背后，究竟写着谁的名字？"
        )
        st_put, put_res = self.api("PUT", "/api/state", {
            **state,
            "chapters": [{
                **ch,
                "body": strong_body,
                "chapter_goal": "",
                "scene_plan": "",
                "pov": "",
                "recap": "",
                "hook": "",
                "next_brief": "",
            }, *state["chapters"][1:]],
        })
        self.assertEqual(st_put, 200, f"写入章节正文失败: {put_res!r}")
        fresh_state = put_res.get("state") if isinstance(put_res.get("state"), dict) else put_res
        version_before = fresh_state["version"]

        db_file = self.temp / "studio.sqlite3"
        with sqlite3.connect(db_file) as raw_conn:
            assertions_before = raw_conn.execute("SELECT COUNT(*) FROM assertion").fetchone()[0]
            states_before = raw_conn.execute("SELECT COUNT(*) FROM character_state").fetchone()[0]

        st_pass, pass_res = self.api("POST", "/api/studio/editorial-audit", {
            "text": strong_body,
            "task": "continue",
            "chapter_id": ch_id,
            "selection_mode": False,
            "use_ai_models": False,
        })
        self.assertEqual(st_pass, 200, f"全文审稿失败: {pass_res!r}")
        audit_pass = pass_res["audit"]
        self.assertEqual(
            audit_pass["executive_editor"]["verdict"],
            "approve",
            f"优质正文在 pass_score=65 下应签发通过: score={audit_pass.get('total_score')}, audit={audit_pass!r}",
        )
        self.assertEqual(
            (pass_res.get("chapter_review") or {}).get("review_status"),
            "passed",
            f"全文签发应返回 chapter_review.review_status='passed': {pass_res!r}",
        )

        # 确认零 state.version 递增 & GET /api/state 读出 review_status=='passed'
        st_after, after_state = self.api("GET", "/api/state")
        self.assertEqual(st_after, 200)
        self.assertEqual(after_state["version"], version_before, "审稿通过同步不得递增 state.version，避免引发 409")
        self.assertEqual(after_state["chapters"][0]["review_status"], "passed")

        # 确认 SAVEPOINT 沙盒未污染 assertion / character_state 表
        with sqlite3.connect(db_file) as raw_conn:
            assertions_after = raw_conn.execute("SELECT COUNT(*) FROM assertion").fetchone()[0]
            states_after = raw_conn.execute("SELECT COUNT(*) FROM character_state").fetchone()[0]
        self.assertEqual(assertions_after, assertions_before, "沙盒一致性预检不得污染 assertion 表")
        self.assertEqual(states_after, states_before, "沙盒一致性预检不得污染 character_state 表")

        # 4. 完章自动摘要接口补齐 6 项核心字段
        st_dig, dig_res = self.api("POST", "/api/studio/chapter-auto-digest", {
            "chapter_id": ch_id,
        })
        self.assertEqual(st_dig, 200, f"自动摘要失败: {dig_res!r}")
        self.assertTrue(dig_res.get("ok"))
        digest = dig_res.get("digest") or {}
        for field in ("chapter_goal", "scene_plan", "pov", "recap", "hook", "next_brief"):
            self.assertTrue(isinstance(digest.get(field), str) and digest[field].strip(), f"自动摘要字段 {field} 不应为空: {digest!r}")

    def test_v33_four_station_wizard_and_rolling_chapters(self):
        """v33 回归：四站轻量立项（地基局部重生/总纲首卷/黄金章纲）与滚动续出章纲闭环。"""
        captured_user_prompts: list[str] = []

        class FakeV33Planner(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                payload = json.loads(raw.decode("utf-8"))
                msgs = payload.get("messages") or []
                joined = "\n".join(str(m.get("content") or "") for m in msgs if isinstance(m, dict))
                captured_user_prompts.append(joined)
                if "连接正常" in joined:
                    content = "连接正常"
                elif "只重点重写 golden_finger" in joined:
                    content = json.dumps({
                        "golden_finger": {
                            "name": "血墨改规笔",
                            "mechanism": "蘸血在规则铁牌上改写一字即可扭转法则",
                            "hard_cost": "每次改字折损三十天阳寿且手背浮现追踪血印",
                            "growth_path": "改一字 → 改半句 → 重铸新规",
                        }
                    }, ensure_ascii=False)
                elif '"chapters": [' not in joined and '"master_synopsis"' in joined:
                    content = json.dumps({
                        "master_synopsis": "周临渊凭血墨改规笔在零号环线层层破规，最终掀翻幕后列车总控。",
                        "core_selling_point": "折寿改字高风险博弈 + 黄金三章连环反转",
                        "volume_roadmap": "首卷破零号环线 → 次卷闯地下枢纽 → 终卷改写轨道法则",
                        "volume": {
                            "title": "第 1 卷 血墨破规",
                            "summary": "周临渊硬扛折寿反噬，在七号车厢借漏洞反制列车长韩铁山。",
                            "climax_goal": "当众把「禁杀列车长」改成「禁活列车长」完成绝杀。",
                            "beats": [
                                {"stage": "1. 开局破冰", "goal": "末班车异变，首次蘸血改字逃生"},
                                {"stage": "2. 势力交锋", "goal": "联手许明珠摸清车厢规则盲区"},
                                {"stage": "3. 绝境反噬", "goal": "血印爆发引来清算司围猎"},
                                {"stage": "4. 卷末大高潮", "goal": "当众改规反杀韩铁山"},
                            ],
                        },
                        "plot_threads": [
                            {"title": "妹妹的残票", "text": "检票口吐出三年前失踪专列残票"},
                            {"title": "血墨笔旧主", "text": "笔杆内侧刻着前代叛逃者编号"},
                        ],
                    }, ensure_ascii=False)
                else:
                    content = json.dumps({
                        "chapters": [
                            {
                                "title": "第 1 章 零点改字",
                                "goal": "末班车停电后陷入致命广告牌规则，周临渊首次蘸血改字。",
                                "pov": "周临渊（第一人称）",
                                "conflict_beat": "生死倒计时 + 改字首秀",
                                "hook": "车窗玻璃映出一张失踪三年的熟悉面孔。",
                                "featured_characters": ["周临渊", "韩铁山"],
                                "scenes": [
                                    {"title": "停电异变", "goal": "引爆致命规则", "location": "七号车厢", "pov": "周临渊"},
                                    {"title": "蘸血落笔", "goal": "改字脱险并吞下反噬", "location": "车门旁", "pov": "周临渊"},
                                ],
                            },
                            {
                                "title": "第 2 章 查票围猎",
                                "goal": "韩铁山登车查票步步紧逼，周临渊联手许明珠反制。",
                                "pov": "周临渊（第一人称）",
                                "conflict_beat": "话术试探 + 漏洞反杀",
                                "hook": "韩铁山盯着他手背的血印露出诡异笑容。",
                                "featured_characters": ["周临渊", "韩铁山", "许明珠"],
                                "scenes": [
                                    {"title": "查票对峙", "goal": "承受压迫", "location": "车厢过道", "pov": "周临渊"},
                                    {"title": "借规脱身", "goal": "反将一军", "location": "连接处", "pov": "周临渊"},
                                ],
                            },
                            {
                                "title": "第 3 章 残票真相",
                                "goal": "揭开妹妹车票与三号车厢血案的关联，确立出圈目标。",
                                "pov": "周临渊（第一人称）",
                                "conflict_beat": "真相揭晓 + 阶段爽点",
                                "hook": "广播忽然响起：下一站，第零号焚化站。",
                                "featured_characters": ["周临渊", "许明珠"],
                                "scenes": [
                                    {"title": "物证拼图", "goal": "还原旧案", "location": "乘务室", "pov": "周临渊"},
                                    {"title": "新站警报", "goal": "抛出大钩子", "location": "驾驶室外", "pov": "周临渊"},
                                ],
                            },
                        ]
                    }, ensure_ascii=False)
                if payload.get("stream"):
                    chunks = [
                        f"data: {json.dumps({'choices': [{'delta': {'content': content}}]}, ensure_ascii=False)}\n\n",
                        "data: [DONE]\n\n",
                    ]
                    raw_out = "".join(chunks).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("Content-Length", str(len(raw_out)))
                    self.end_headers()
                    self.wfile.write(raw_out)
                else:
                    body = json.dumps({
                        "id": "chatcmpl-v33",
                        "object": "chat.completion",
                        "model": str(payload.get("model") or "planner-v33"),
                        "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": 30, "completion_tokens": 80, "total_tokens": 110},
                    }, ensure_ascii=False).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

        mock_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeV33Planner)
        mock_srv.daemon_threads = True
        mock_thread = threading.Thread(target=mock_srv.serve_forever, daemon=True)
        mock_thread.start()
        try:
            mock_base = f"http://127.0.0.1:{mock_srv.server_port}/v1"
            st_p, probe = self.api("POST", "/api/ai/connections/probe", {
                "name": "v33策划模型", "base_url": mock_base, "model": "planner-v33", "api_key": "sk-v33",
            })
            self.assertEqual(st_p, 200)
            st_c, saved = self.api("POST", "/api/ai/connections", {
                "verification_token": probe["verification_token"], "name": "v33策划模型",
            })
            self.assertEqual(st_c, 200)
            conn_id = str(saved["connection"]["id"])
            self.api("POST", "/api/studio/role-routing", {"editor_connection_id": conn_id})

            # 1. 第 2 站核心地基：离线生成 + 局部只重生 golden_finger 保留作者手改世界观
            st_f1, f1 = self.api("POST", "/api/studio/conception/foundation", {
                "title": "末班地铁改字人",
                "seed_idea": "末班地铁驶入零号环线，红漆刷可改致命守则一字。",
                "spec": {"genre": "诸天无限", "povLabel": "第一人称"},
                "force_offline": True,
            })
            self.assertEqual(st_f1, 200)
            found = f1["foundation"]
            self.assertTrue(found["golden_finger"]["hard_cost"])
            self.assertGreaterEqual(len(found["characters"]), 3)

            found["worldview"]["core_rules"] = "作者手写铁律：绝不允许跳过检票机直接逃生。"
            st_f2, f2 = self.api("POST", "/api/studio/conception/foundation", {
                "title": "末班地铁改字人",
                "seed_idea": "末班地铁驶入零号环线",
                "spec": {"genre": "诸天无限", "povLabel": "第一人称"},
                "focus_part": "golden_finger",
                "current_foundation": found,
                "force_ai": True,
            })
            self.assertEqual(st_f2, 200, f"局部重生金手指失败: {f2!r}")
            self.assertEqual(f2["source"], "ai")
            self.assertEqual(f2["foundation"]["golden_finger"]["name"], "血墨改规笔")
            self.assertEqual(
                f2["foundation"]["worldview"]["core_rules"],
                "作者手写铁律：绝不允许跳过检票机直接逃生。",
                "局部重生金手指时不得覆盖作者手改的世界观",
            )

            # 2. 第 3 站总纲与首卷大纲
            st_o, o_res = self.api("POST", "/api/studio/conception/outline", {
                "title": "末班地铁改字人",
                "spec": {"genre": "诸天无限", "povLabel": "第一人称"},
                "foundation": f2["foundation"],
                "force_ai": True,
            })
            self.assertEqual(st_o, 200, f"总纲生成失败: {o_res!r}")
            self.assertEqual(o_res["source"], "ai")
            self.assertEqual(o_res["outline"]["volume"]["title"], "第 1 卷 血墨破规")
            self.assertEqual(len(o_res["outline"]["volume"]["beats"]), 4)
            self.assertTrue(any("血墨改规笔" in p for p in captured_user_prompts))

            # 3. 第 4 站开局黄金 3 章章纲
            st_c1, c1_res = self.api("POST", "/api/studio/conception/chapters", {
                "mode": "opening",
                "title": "末班地铁改字人",
                "spec": {"genre": "诸天无限", "povLabel": "第一人称"},
                "foundation": f2["foundation"],
                "outline": o_res["outline"],
                "count": 3,
                "force_ai": True,
            })
            self.assertEqual(st_c1, 200, f"黄金章纲失败: {c1_res!r}")
            self.assertEqual(len(c1_res["chapters"]), 3)
            self.assertEqual(c1_res["chapters"][0]["title"], "第 1 章 零点改字")

            # 4. 滚动续出下 3 章章纲（mode='rolling' 自动读最新正文尾段并连续顺延章号）
            st_st, state = self.api("GET", "/api/state")
            self.assertEqual(st_st, 200)
            ch0 = state["chapters"][0]
            self.api("PUT", "/api/state", {
                **state,
                "chapters": [{
                    **ch0,
                    "title": "第 1 章 绝境改字",
                    "body": "车厢灯骤然熄灭，广播冷冰冰吐出一句：零号焚化站即将到达，请手持红漆笔者起身验票。",
                    "hook": "广播点名手持红漆笔者起身验票",
                }, *state["chapters"][1:]],
            })
            captured_user_prompts.clear()
            st_roll, roll_res = self.api("POST", "/api/studio/conception/chapters", {
                "mode": "rolling",
                "count": 3,
                "refinement_note": "主角假扮乘务员混进驾驶室",
                "force_ai": True,
            })
            self.assertEqual(st_roll, 200, f"滚动章纲失败: {roll_res!r}")
            self.assertEqual(roll_res["mode"], "rolling")
            self.assertGreaterEqual(roll_res["start_ordinal"], 2)
            self.assertEqual(len(roll_res["chapters"]), 3)
            self.assertTrue(
                any("零号焚化站即将到达" in p and "假扮乘务员混进驾驶室" in p for p in captured_user_prompts),
                "滚动生成章纲必须自动注入最新一章的正文尾段与作者指示",
            )
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_v34_platform_aware_fanqie_conception_and_rolling(self):
        """v34 回归：番茄等目标平台自动识别、10-16字起名/零憋屈提示词、离线样板升级与滚动章纲平台持久化。"""
        captured_prompts: list[tuple[str, str]] = []

        class FakeV34Planner(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                payload = json.loads(raw.decode("utf-8"))
                msgs = payload.get("messages") or []
                sys_txt = "\n".join(str(m.get("content") or "") for m in msgs if isinstance(m, dict) and m.get("role") == "system")
                usr_txt = "\n".join(str(m.get("content") or "") for m in msgs if isinstance(m, dict) and m.get("role") != "system")
                joined = sys_txt + "\n" + usr_txt
                captured_prompts.append((sys_txt, usr_txt))
                if "连接正常" in joined:
                    content = "连接正常"
                elif '"directions"' in joined:
                    content = json.dumps({
                        "directions": [
                            {
                                "tag": "高武快爽 · 反差打脸",
                                "suggested_title": "高武：让你觉醒废品，你反手掏出核武？",
                                "high_concept": "全校觉醒日抽到F级铁锈被当众嘲讽退学，主角转手把生锈菜刀点出+99词条劈裂测力碑。",
                                "protagonist": {"name": "陈野", "identity": "江城三中高三武科吊车尾", "desire": "登顶武道打穿势利眼", "flaw": "爱记仇有仇当场报"},
                                "golden_finger": {"name": "万物词条无限强化面板", "mechanism": "打脸破防攒强化点无限叠词条", "hard_cost": "高阶强化需当众让对手破防情绪爆表才能解锁暴击倍率", "growth_path": "菜刀+99→机甲核武"},
                                "opening_antagonist": "教导主任赵建国与富二代校霸王浩",
                                "golden_three_chapters": "第1章觉醒被羞辱当场一刀劈碎测力碑；第2章校霸约战被打进医院；第3章武道署大佬抢人。",
                                "long_term_foreshadowing": "生锈菜刀原是十万年前裂星战神的断刃。",
                                "chief_editor_score": 91,
                                "chief_editor_comment": "书名17字反差极强，前300字情绪拉满，番茄点击与留存极佳。",
                            }
                        ]
                    }, ensure_ascii=False)
                elif '"chapters": [' not in joined and '"master_synopsis"' in joined:
                    content = json.dumps({
                        "master_synopsis": "陈野手握万物词条强化面板，从江城三中一路横推高武联邦与万族战场。",
                        "core_selling_point": "极低成本废品变神兵的反差爽感 + 全场围观震惊打脸",
                        "volume_roadmap": "首卷江城扬名 → 次卷高考省状元横扫世家 → 三卷镇压异界裂缝",
                        "volume": {
                            "title": "第 1 卷 菜刀劈天门",
                            "summary": "陈野用强化菜刀横扫校园擂台与武道考核，顺利冲过十万字验证期。",
                            "climax_goal": "全市联考决赛上掏出+999热能铁锅一锅拍翻S级天才。",
                            "beats": [
                                {"stage": "黄金三章（第1-3章）", "goal": "觉醒被辱当场打脸，一刀劈裂测力碑震惊全校"},
                                {"stage": "首秀期（第4-10章）", "goal": "横扫校霸与世家打手，获武道署S级特招合约"},
                                {"stage": "三万字一测（第11-20章）", "goal": "荒野实战考核把凶兽刷成强化素材惊动战神"},
                                {"stage": "十万字验证期（第21-50章）", "goal": "全市武考总决赛封王并开启新地图"},
                            ],
                        },
                        "plot_threads": [
                            {"title": "战神断刃来历", "text": "生锈菜刀内部藏着远古星域坐标"},
                            {"title": "武道署长密约", "text": "江城地下深处封印着一头沉睡巨兽"},
                        ],
                    }, ensure_ascii=False)
                elif '"chapters": [' not in joined and '"golden_finger"' in joined and '"worldview"' in joined:
                    content = json.dumps({
                        "title": "高武：让你觉醒废品，你反手掏出核武？",
                        "one_line_hook": "别人苦修十年气血，我把生锈菜刀点到+99一刀劈开武道天门。",
                        "golden_finger": {
                            "name": "万物词条无限强化面板",
                            "mechanism": "任何破烂都能叠加离谱神级词条，越垃圾强化收益越炸裂",
                            "hard_cost": "触发条件：对手越嚣张破防越狠，强化暴击倍率越高（无折寿虐主）",
                            "growth_path": "铁锈菜刀 → 电磁步枪 → 灭星轨道炮",
                        },
                        "worldview": {
                            "era_and_stage": "灵气复苏后的江城三中与高武都市特区",
                            "core_rules": "气血武者与觉醒天赋九阶分明，词条强化凌驾常规品阶",
                            "factions_and_conflict": "权贵世家垄断武道资源，平民天才靠战功破壁",
                            "narrative_iron_rules": "第三人称限知、手机短段快节奏、每章爽点密集绝不憋屈",
                        },
                        "characters": [
                            {"role": "主角", "name": "陈野", "identity": "被退学的F级铁锈觉醒者", "desire": "靠强化面板横推高武世家", "flaw": "护短记仇绝不受委屈"},
                            {"role": "前期反派", "name": "王浩", "identity": "嚣张跋扈的A级世家校霸", "desire": "踩死陈野立威", "flaw": "极度自负总当众送脸"},
                            {"role": "关键助力", "name": "林小满", "identity": "古灵精怪的武道署特派记录员", "desire": "挖出绝世黑马立功", "flaw": "爱吃瓜吐槽停不下来"},
                        ],
                    }, ensure_ascii=False)
                else:
                    content = json.dumps({
                        "chapters": [
                            {
                                "title": "第 1 章 觉醒F级铁锈？反手+99劈碎测力碑",
                                "goal": "全校觉醒日被嘲讽退学，陈野激活面板一刀劈裂测力碑。",
                                "pov": "陈野（第三人称限知）",
                                "conflict_beat": "300字受辱→外挂秒亮→全场石化打脸",
                                "hook": "测力碑爆出99999红光警报，武道署总长直升机当场降落操场！",
                                "featured_characters": ["陈野", "王浩"],
                                "scenes": [
                                    {"title": "觉醒羞辱", "goal": "铺垫反差情绪", "location": "江城三中操场", "pov": "陈野"},
                                    {"title": "一刀裂碑", "goal": "当场反杀震撼全场", "location": "测力台", "pov": "陈野"},
                                ],
                            }
                        ]
                    }, ensure_ascii=False)
                body = json.dumps({
                    "id": "chatcmpl-v34",
                    "object": "chat.completion",
                    "model": str(payload.get("model") or "planner-v34"),
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 30, "completion_tokens": 80, "total_tokens": 110},
                }, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        mock_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeV34Planner)
        mock_srv.daemon_threads = True
        mock_thread = threading.Thread(target=mock_srv.serve_forever, daemon=True)
        mock_thread.start()
        try:
            mock_base = f"http://127.0.0.1:{mock_srv.server_port}/v1"
            st_p, probe = self.api("POST", "/api/ai/connections/probe", {
                "name": "v34番茄策划模型", "base_url": mock_base, "model": "planner-v34", "api_key": "sk-v34",
            })
            self.assertEqual(st_p, 200)
            st_c, saved = self.api("POST", "/api/ai/connections", {
                "verification_token": probe["verification_token"], "name": "v34番茄策划模型",
            })
            self.assertEqual(st_c, 200)
            conn_id = str(saved["connection"]["id"])
            self.api("POST", "/api/studio/role-routing", {"editor_connection_id": conn_id})

            # 1. 仅在一句话点子里提到“去番茄发书”（不显式传 platform / preset_id），四站全部自动切入番茄原生引擎
            seed_txt = "我去番茄发书的都市高武爽文，主角抽到F级铁锈被当众羞辱，激活万物强化面板把菜刀点满级！"
            captured_prompts.clear()
            st_d, d_res = self.api("POST", "/api/studio/conception/directions", {
                "title": "",
                "seed_idea": seed_txt,
                "spec": {"genre": "都市异能"},
                "force_ai": True,
            })
            self.assertEqual(st_d, 200, f"番茄方向发散失败: {d_res!r}")
            self.assertTrue(captured_prompts, "应向模型发送方向构思提示词")
            dir_joined = "\n".join(captured_prompts[-1])
            self.assertIn("番茄小说", dir_joined)
            self.assertIn("10–16", dir_joined)
            self.assertIn("《XX录》", dir_joined)
            self.assertIn("严禁", dir_joined)

            st_f, f_res = self.api("POST", "/api/studio/conception/foundation", {
                "title": "",
                "seed_idea": seed_txt,
                "spec": {"genre": "都市异能"},
                "direction": d_res["directions"][0],
                "force_ai": True,
            })
            self.assertEqual(st_f, 200, f"番茄核心地基失败: {f_res!r}")
            found_joined = "\n".join(captured_prompts[-1])
            self.assertIn("番茄小说", found_joined)
            self.assertIn("零憋屈", found_joined)

            st_o, o_res = self.api("POST", "/api/studio/conception/outline", {
                "title": f_res["foundation"]["title"],
                "seed_idea": seed_txt,
                "spec": {"genre": "都市异能"},
                "foundation": f_res["foundation"],
                "force_ai": True,
            })
            self.assertEqual(st_o, 200, f"番茄总纲失败: {o_res!r}")
            out_joined = "\n".join(captured_prompts[-1])
            self.assertIn("验证期", out_joined)

            st_ch, ch_res = self.api("POST", "/api/studio/conception/chapters", {
                "mode": "opening",
                "title": f_res["foundation"]["title"],
                "seed_idea": seed_txt,
                "spec": {"genre": "都市异能"},
                "foundation": f_res["foundation"],
                "outline": o_res["outline"],
                "count": 1,
                "force_ai": True,
            })
            self.assertEqual(st_ch, 200, f"番茄黄金章纲失败: {ch_res!r}")
            ch_joined = "\n".join(captured_prompts[-1])
            self.assertIn("番茄小说", ch_joined)

            # 2. 番茄离线模式检查：10字以上爆款书名、零折寿、零执律司、零烂大街 AI 人名
            st_off_d, off_d = self.api("POST", "/api/studio/conception/directions", {
                "title": "",
                "seed_idea": seed_txt,
                "spec": {"platform": "fanqie", "genre": "都市异能"},
                "force_offline": True,
            })
            self.assertEqual(st_off_d, 200)
            for item in off_d["directions"]:
                stitle = str(item.get("suggested_title") or "")
                self.assertGreaterEqual(len(stitle), 10, f"番茄离线书名不应是短文青名: {stitle!r}")
                for bad in ("录", "手札", "档案", "执律司", "周临渊", "林尘", "陆沉"):
                    self.assertNotIn(bad, stitle, f"番茄离线书名命中禁用词 {bad}: {stitle!r}")

            st_off_f, off_f = self.api("POST", "/api/studio/conception/foundation", {
                "title": "",
                "seed_idea": seed_txt,
                "spec": {"platform": "fanqie", "genre": "都市异能"},
                "force_offline": True,
            })
            self.assertEqual(st_off_f, 200)
            off_f_blob = json.dumps(off_f["foundation"], ensure_ascii=False)
            for bad in ("折寿", "执律司", "周临渊", "林尘", "陆沉", "雾港"):
                self.assertNotIn(bad, off_f_blob, f"番茄离线地基不应再强加 {bad}: {off_f_blob!r}")

            # 3. 持久化 platform/preset_id 到作品档案，并在 rolling 不传 preset_id 时自动继承番茄标准
            st_st, state = self.api("GET", "/api/state")
            self.assertEqual(st_st, 200)
            pid = str(state["project"]["id"])
            st_prof, prof_res = self.api("POST", f"/api/studio/projects/{pid}/profile", {
                "platform": "fanqie",
                "preset_id": "fanqie-golden3-hook",
                "channel": "男频连载",
            })
            self.assertEqual(st_prof, 200, f"保存项目平台档案失败: {prof_res!r}")
            self.assertEqual(prof_res["project"]["platform"], "fanqie")
            self.assertEqual(prof_res["project"]["preset_id"], "fanqie-golden3-hook")

            st_hub, hub_res = self.api("GET", "/api/studio/projects/hub")
            self.assertEqual(st_hub, 200)
            hub_proj = next((p for p in hub_res["projects"] if p["id"] == pid), None)
            self.assertIsNotNone(hub_proj)
            self.assertEqual(hub_proj["platform"], "fanqie")
            self.assertEqual(hub_proj["preset_id"], "fanqie-golden3-hook")

            captured_prompts.clear()
            st_roll, roll_res = self.api("POST", "/api/studio/conception/chapters", {
                "mode": "rolling",
                "count": 1,
                "refinement_note": "校霸带武馆教头来报复，反被一招秒杀",
                "force_ai": True,
            })
            self.assertEqual(st_roll, 200, f"滚动续出番茄章纲失败: {roll_res!r}")
            roll_joined = "\n".join(captured_prompts[-1])
            self.assertIn("番茄小说", roll_joined, "rolling 模式未传 preset_id 时必须从项目档案继承番茄平台标准")
            self.assertIn("校霸带武馆教头来报复", roll_joined)
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_v36_obsidian_wiki_chain_ledger_and_sandbox_precheck(self):
        """v36 回归：Obsidian 链式双链记忆中枢、Vault 导出、活账本写入、死人复活沙盒拦截及审计 P0 修复。"""
        import sqlite3
        from urllib.parse import quote

        st_s, state = self.api("GET", "/api/state")
        self.assertEqual(st_s, 200)
        ch0 = state["chapters"][0]
        ch_id = ch0["id"]

        # 写入正文并建立人物实体，确保本章正文激活链式记忆
        st_rec1, _ = self.api("POST", "/api/records", {
            "type": "人物", "name": "陆青河", "description": "持 [[血契玉佩]] 追查玄岳旧案的主角。",
        })
        self.assertEqual(st_rec1, 201)
        st_rec2, _ = self.api("POST", "/api/records", {
            "type": "人物", "name": "老镖头周伯", "description": "曾在边城护镖的老江湖。",
        })
        self.assertEqual(st_rec2, 201)

        st_s2, state2 = self.api("GET", "/api/state")
        self.assertEqual(st_s2, 200)
        st_put, _ = self.api("PUT", "/api/state", {
            **state2,
            "chapters": [{
                **state2["chapters"][0],
                "title": "第 1 章 血契现世",
                "body": "陆青河握紧怀中冰凉的玉佩，站在雨夜破庙前，想起老镖头周伯临终前托付的遗言。",
                "pov": "陆青河",
            }, *state2["chapters"][1:]],
        })
        self.assertEqual(st_put, 200)

        # 1. 创建两篇互链 Obsidian 双链笔记（其中一篇常驻锁链 pinned=True）
        st_n1, n1_res = self.api("POST", "/api/studio/wiki/note", {
            "title": "玄岳禁地血誓",
            "type": "规则",
            "aliases": "禁地铁律,血誓",
            "markdown_body": "## 铁律\n凡入玄岳禁地者不得动用火器，必须持有 [[血契玉佩]] 并受 [[陆青河]] 见证。\n\n#核心红线 #世界规则",
            "pinned": True,
        })
        self.assertEqual(st_n1, 200, f"创建常驻双链笔记失败: {n1_res!r}")
        self.assertTrue(n1_res["ok"])
        self.assertTrue(n1_res["note"]["pinned"])

        st_n2, n2_res = self.api("POST", "/api/studio/wiki/note", {
            "title": "血契玉佩",
            "type": "物品",
            "markdown_body": "## 特性\n与 [[陆青河]] 血脉绑定。\n\n> [!warning] 严禁违背\n> 玉佩一旦碎裂无法二次修复。\n\n#关键法器",
            "pinned": False,
        })
        self.assertEqual(st_n2, 200, f"创建物品双链笔记失败: {n2_res!r}")

        # 2. 拉取全书 Obsidian 图谱与单篇查询，验证反向链接与 2-Hop 在线激活
        st_g, graph = self.api("GET", f"/api/studio/wiki/graph?chapter_id={quote(ch_id)}")
        self.assertEqual(st_g, 200, f"获取双链图谱失败: {graph!r}")
        self.assertGreaterEqual(graph["stats"]["total_nodes"], 4)
        self.assertGreaterEqual(graph["stats"]["total_edges"], 2)
        self.assertGreaterEqual(graph["stats"]["pinned_count"], 1)
        by_title = {n["title"]: n for n in graph["nodes"]}
        self.assertIn("玄岳禁地血誓", by_title)
        self.assertIn("血契玉佩", by_title)
        self.assertTrue(by_title["玄岳禁地血誓"]["in_active_chain"])
        self.assertTrue(by_title["血契玉佩"]["in_active_chain"])
        self.assertTrue(
            any(bl["title"] == "玄岳禁地血誓" for bl in by_title["血契玉佩"]["backlinks"]),
            f"血契玉佩必须包含来自玄岳禁地血誓的 Backlink: {by_title['血契玉佩']['backlinks']!r}",
        )

        st_one, one_res = self.api("GET", f"/api/studio/wiki/note?title={quote('玄岳禁地血誓')}")
        self.assertEqual(st_one, 200)
        self.assertEqual(one_res["note"]["title"], "玄岳禁地血誓")

        # 3. 写入世界账本（标记老镖头周伯已亡故 + 建立人物关系 + 埋下伏笔 + 记入时间线）
        st_wl, wl_res = self.api("POST", "/api/studio/world-ledger/commit", {
            "chapter_id": ch_id,
            "digest": {
                "recap": "陆青河雨夜持玉佩赴破庙，查探老镖头周伯遇害真相。",
                "hook": "庙门外忽然响起玄岳禁地巡夜锣声。",
                "next_brief": "陆青河须在巡夜人进庙前藏好玉佩。",
            },
            "character_states": [
                {"entity_name": "老镖头周伯", "attribute": "生死状态", "value": "已亡故"},
            ],
            "relationships": [
                {"from": "陆青河", "to": "苏晚晴", "relation_type": "秘密结盟", "note": "共查玄岳旧案"},
            ],
            "timeline_events": [
                {"title": "雨夜破庙验玉佩", "summary": "陆青河确认血契玉佩裂纹指向玄岳禁地", "event_time": "第一夜子时"},
            ],
            "foreshadow_updates": [
                {"action": "埋下", "plot_text": "玉佩背面刻有失踪十年的宗门编号", "note": "首章埋笔"},
            ],
        })
        self.assertEqual(st_wl, 200, f"写入世界账本失败: {wl_res!r}")
        self.assertEqual(wl_res["committed"]["character_states"], 1)
        self.assertEqual(wl_res["committed"]["relationships"], 1)
        self.assertEqual(wl_res["committed"]["timeline_events"], 1)
        self.assertEqual(wl_res["committed"]["foreshadow_updates"], 1)
        self.assertTrue(wl_res["committed"]["digest_saved"])

        # 4. 验证 ai_context 自动注入全书活账本 + Obsidian 链式在线记忆，且预算字节计数严格一致
        with server.connect() as conn:
            ctx_res = server.ai_context(conn, ch_id, task="continue")
            ctx = ctx_res[0] if isinstance(ctx_res, tuple) else ctx_res
        snap_txt = str(ctx.get("story_bible_snapshot") or "")
        self.assertIn("玄岳禁地血誓", snap_txt, f"续写上下文必须注入常驻链式规则: {snap_txt!r}")
        self.assertIn("已亡故", snap_txt, f"续写上下文必须注入最新人物状态: {snap_txt!r}")
        self.assertIn("秘密结盟", snap_txt, f"续写上下文必须注入人物关系网: {snap_txt!r}")
        ctx_clean = {k: v for k, v in ctx.items() if not str(k).startswith("_")}
        actual_bytes = len(json.dumps(ctx_clean, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8"))
        self.assertEqual(
            ctx["context_budget"]["estimated_utf8_bytes"],
            actual_bytes,
            "注入 story_bible_snapshot 后必须同步刷新 context_budget.estimated_utf8_bytes",
        )

        # 5. 验证 Obsidian Vault 打包导出（.md + 00-全书总览.md + .canvas + .base）
        st_exp, exp_res = self.api("POST", "/api/studio/wiki/export-obsidian", {})
        self.assertEqual(st_exp, 200, f"导出 Obsidian Vault 失败: {exp_res!r}")
        raw_zip = base64.b64decode(exp_res["data_base64"])
        with zipfile.ZipFile(io.BytesIO(raw_zip)) as zf:
            names = set(zf.namelist())
            self.assertIn("00-全书总览.md", names)
            self.assertIn("全书关系图谱.canvas", names)
            self.assertIn("长篇设定总账本.base", names)
            canvas_obj = json.loads(zf.read("全书关系图谱.canvas").decode("utf-8"))
            self.assertGreaterEqual(len(canvas_obj["nodes"]), 4)
            self.assertGreaterEqual(len(canvas_obj["edges"]), 2)
            base_txt = zf.read("长篇设定总账本.base").decode("utf-8")
            self.assertIn("views:", base_txt)
            moc_txt = zf.read("00-全书总览.md").decode("utf-8")
            self.assertIn("[[玄岳禁地血誓]]", moc_txt)

        # 6. 验证沙盒死人复活幻觉拦截，且 SAVEPOINT 回滚不污染 assertion 表
        db_file = self.temp / "studio.sqlite3"
        with sqlite3.connect(db_file) as raw_conn:
            assertions_before = raw_conn.execute("SELECT COUNT(*) FROM assertion").fetchone()[0]
        st_aud, aud_res = self.api("POST", "/api/studio/editorial-audit", {
            "text": "破庙木门轰然推开，老镖头周伯冷笑道：“陆青河，把玉佩交出来！”说罢老镖头周伯拔剑扑了上来。",
            "task": "continue",
            "chapter_id": ch_id,
            "selection_mode": False,
            "use_ai_models": False,
        })
        self.assertEqual(st_aud, 200, f"死人复活检测接口失败: {aud_res!r}")
        findings = aud_res["audit"].get("consistency_findings") or []
        self.assertTrue(
            any(f.get("category") == "dead_character_revival" for f in findings),
            f"必须拦截已亡故角色活体出场幻觉: {findings!r}",
        )
        with sqlite3.connect(db_file) as raw_conn:
            assertions_after = raw_conn.execute("SELECT COUNT(*) FROM assertion").fetchone()[0]
        self.assertEqual(assertions_after, assertions_before, "沙盒检测后不得残留 assertion 脏数据")

        # 7. 验证审计 P0 修复：章节重排只递增 1 次 version + 碎片清理确认门槛 + 已清理项目彻底拦截
        _, s_before = self.api("GET", "/api/state")
        st_c2, c2 = self.api("POST", "/api/chapters", {
            "title": "第 2 章 巡夜来袭",
            "body": "锣声渐近。",
            "expected_head": s_before["head_revision"],
        })
        self.assertEqual(st_c2, 201)
        _, s_pre_re = self.api("GET", "/api/state")
        ver_before = s_pre_re["version"]
        st_re, re_res = self.api("POST", "/api/studio/chapters/reorder", {
            "chapter_ids": [c2["id"], ch_id],
        })
        self.assertEqual(st_re, 200)
        self.assertEqual(re_res["version"], ver_before + 1, "章节重排只能递增 1 次 state.version，不能重复 +2")
        _, s_post_re = self.api("GET", "/api/state")
        self.assertEqual(s_post_re["version"], re_res["version"])

        st_mc0, _ = self.api("POST", "/api/studio/maintenance/compact-chunks", {})
        self.assertEqual(st_mc0, 400, "未传 confirm=true 时应拒绝清理")
        st_mc1, mc1_res = self.api("POST", "/api/studio/maintenance/compact-chunks", {"confirm": True})
        self.assertEqual(st_mc1, 200)
        self.assertTrue(mc1_res["ok"])

        st_np, np_res = self.api("POST", "/api/projects", {"title": "待彻底清理项目", "genre": "测试"})
        self.assertEqual(st_np, 201)
        tmp_pid = np_res["project"]["id"]
        self.assertEqual(self.api("PATCH", f"/api/projects/{tmp_pid}", {"archived": True})[0], 200)
        self.assertEqual(self.api("DELETE", f"/api/studio/projects/{tmp_pid}", {"confirm_delete": True})[0], 200)
        st_ghost, _ = self.api("GET", "/api/state", headers={"X-Moyu-Project": tmp_pid})
        self.assertEqual(st_ghost, 404, "已彻底清理的项目必须被 resolve_scope 全局拦截，禁止穿透访问")

    def test_v37_obsidian_graph_semantics_ghost_nodes_and_relation_api(self):
        """v37 回归：角色定位语义关系自动推导、提及废边去重、未建双链幽灵节点、标签节点与图谱直接建/删关系。"""
        st1, r1 = self.api("POST", "/api/records", {
            "type": "人物", "name": "李长生", "description": "【定位】主角\n福威镖局扫地杂役，关联 [[辟邪剑谱]] #核心线索",
        })
        st2, r2 = self.api("POST", "/api/records", {
            "type": "人物", "name": "余人彦", "description": "【定位】初期强敌\n上门找李长生麻烦的青城派弟子",
        })
        st3, r3 = self.api("POST", "/api/records", {
            "type": "人物", "name": "周三两", "description": "【定位】关键搭档\n帮李长生算账的老账房",
        })
        self.assertEqual((st1, st2, st3), (201, 201, 201))

        st_g, g = self.api("GET", "/api/studio/wiki/graph")
        self.assertEqual(st_g, 200, f"读取v37语义图谱失败: {g!r}")
        by_title = {n["title"]: n for n in g["nodes"]}
        self.assertEqual(by_title["李长生"]["role_polarity"], "protagonist")
        self.assertEqual(by_title["余人彦"]["role_polarity"], "hostile")
        self.assertEqual(by_title["周三两"]["role_polarity"], "ally")

        inferred_edges = [e for e in g["edges"] if e["kind"] == "inferred_relation"]
        self.assertTrue(
            any(e["from"] == f"entity:{r2['id']}" and e["to"] == f"entity:{r1['id']}" and e["polarity"] == "hostile" for e in inferred_edges),
            f"应自动推导初期强敌→主角的敌对语义关系: {g['edges']!r}",
        )
        self.assertTrue(
            any(e["from"] == f"entity:{r3['id']}" and e["to"] == f"entity:{r1['id']}" and e["polarity"] == "ally" for e in inferred_edges),
            f"应自动推导关键搭档→主角的同盟语义关系: {g['edges']!r}",
        )
        # 已有语义关系的同一对节点，不再叠加冗余的“提及”弱边
        self.assertFalse(
            any(e["kind"] == "mention" and {e["from"], e["to"]} == {f"entity:{r2['id']}", f"entity:{r1['id']}"} for e in g["edges"]),
            "已有语义关系的两个角色不应再叠加冗余 mention 废边",
        )
        # 未建双链幽灵节点 & 标签节点
        self.assertTrue(
            any(u["title"] == "辟邪剑谱" and u.get("unresolved") is True for u in g.get("unresolved_nodes", [])),
            f"应输出未建双链幽灵节点 [[辟邪剑谱]]: {g.get('unresolved_nodes')!r}",
        )
        self.assertTrue(
            any(t["source_id"] == "核心线索" for t in g.get("tag_nodes", [])),
            f"应输出标签聚类节点 #核心线索: {g.get('tag_nodes')!r}",
        )

        # 图谱内一键连线建关系（并转正覆盖推导关系）
        st_rel, rel_res = self.api("POST", "/api/studio/wiki/relation", {
            "from_entity_id": f"entity:{r2['id']}",
            "to_entity_id": f"entity:{r1['id']}",
            "relation_type": "宿敌",
            "note": "福威镖局结下死仇",
        })
        self.assertEqual(st_rel, 200, f"图谱内建关系失败: {rel_res!r}")
        rel_id = rel_res["relation_id"]
        g2 = rel_res["graph"]
        self.assertEqual(g2["stats"]["explicit_relation_count"], 1)
        self.assertTrue(
            any(e["kind"] == "relation" and e["label"] == "宿敌" and e["polarity"] == "hostile" and not e["inferred"] for e in g2["edges"]),
            f"显式关系应立即出现在图谱中: {g2['edges']!r}",
        )

        # 图谱内归档删除关系
        st_del, del_res = self.api("POST", "/api/studio/wiki/relation", {
            "delete": True,
            "relation_id": rel_id,
        })
        self.assertEqual(st_del, 200)
        self.assertEqual(del_res["graph"]["stats"]["explicit_relation_count"], 0)

    def test_v38_audit_remediation_regressions(self):
        """v38 审计防回归：wiki/note 跨项目越权拦截、WAL 模式完整备份与新库还原、状态单调演进零误报、实体作用域隔离与同类型防重。"""
        # 1. 在当前作品建实体与双链笔记，验证另一作品无法越权覆写 note_id 或绑定跨作品 source_entity_id
        st_e1, e1 = self.api("POST", "/api/records", {
            "type": "人物", "name": "沈浪", "description": "第一主角，背负残剑。",
        })
        self.assertEqual(st_e1, 201)
        st_n1, n1 = self.api("POST", "/api/studio/wiki/note", {
            "title": "沈浪私密档案",
            "type": "人物",
            "source_entity_id": e1["id"],
            "markdown_body": "核心秘密：[[残剑秘闻]]",
            "pinned": True,
        })
        self.assertEqual(st_n1, 200)
        note_id = n1["note"]["note_id"]
        self.assertTrue(note_id.startswith("wn_"))

        st_p2, p2 = self.api("POST", "/api/projects", {"title": "另一部隔离作品", "genre": "武侠"})
        self.assertEqual(st_p2, 201)
        pid2 = p2["project"]["id"]
        st_idor1, _ = self.api("POST", "/api/studio/wiki/note", {
            "note_id": note_id,
            "title": "越权篡改",
            "markdown_body": "恶意覆盖",
        }, headers={"X-Moyu-Project": pid2})
        self.assertEqual(st_idor1, 400, "跨项目修改他人 note_id 必须被拦截")

        st_idor2, _ = self.api("POST", "/api/studio/wiki/note", {
            "title": "越权绑实体",
            "source_entity_id": e1["id"],
            "markdown_body": "恶意绑定",
        }, headers={"X-Moyu-Project": pid2})
        self.assertEqual(st_idor2, 400, "跨项目绑定他人 source_entity_id 必须被拦截")

        # 2. WAL 模式下创建完整备份，并验证含 app_studio_wiki_note 的备份可移植到未建 Studio 表的全新库
        st_bk, bk_res = self.api("POST", "/api/backups", {})
        self.assertIn(st_bk, (200, 201), f"WAL 模式下完整备份应成功: {bk_res!r}")
        backup_id = bk_res.get("backup", bk_res).get("id")
        self.assertTrue(backup_id)

        import sqlite3
        from backend import moyu_backups
        backup_zip = next(self.temp.rglob(f"{backup_id}.zip"))
        self.assertTrue(backup_zip.is_file())
        loaded_bk = moyu_backups.read(backup_zip)
        self.assertIn("app_studio_wiki_note", loaded_bk["payload"]["tables"])

        fresh_db = self.temp / "fresh_restore_no_studio.sqlite3"
        old_db = server.DB_PATH
        try:
            server.DB_PATH = fresh_db
            server.init_db()
            with sqlite3.connect(fresh_db) as fconn:
                fconn.row_factory = sqlite3.Row
                # 校验 validate_payload 只读，不会在目标库提前写 Studio 表
                moyu_backups.validate_payload(fconn, loaded_bk["payload"])
                has_wiki_before = fconn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_studio_wiki_note'"
                ).fetchone()
                self.assertIsNone(has_wiki_before, "validate_payload 必须保持目标库严格只读")
                tr = moyu_backups.transplant(fconn, loaded_bk["payload"], "book_restored_v38")
                fconn.commit()
                self.assertEqual(tr["project_id"], "book_restored_v38")
                restored_notes = fconn.execute(
                    "SELECT title, source_entity_id FROM app_studio_wiki_note WHERE project_id = ?",
                    ("book_restored_v38",),
                ).fetchall()
                self.assertEqual(len(restored_notes), 1)
                self.assertNotEqual(restored_notes[0]["source_entity_id"], e1["id"], "恢复副本的 source_entity_id 必须重映射")
        finally:
            server.DB_PATH = old_db

        # 3. 多章角色状态单调 ISO 演进零误报 + 同类型防重（人物“青云”绝不误并势力“青云宗”）
        st_fac, fac = self.api("POST", "/api/records", {
            "type": "势力", "name": "青云宗", "description": "名门正派。",
        })
        self.assertEqual(st_fac, 201)
        _, state0 = self.api("GET", "/api/state")
        ch1_id = state0["chapters"][0]["id"]
        st_ch2, ch2 = self.api("POST", "/api/chapters", {
            "title": "第 2 章 剑意初成",
            "body": "沈浪来到黑风谷，突破至筑基期。青云也在场。",
            "expected_head": state0["head_revision"],
        })
        self.assertEqual(st_ch2, 201)

        st_w1, _ = self.api("POST", "/api/studio/world-ledger/commit", {
            "chapter_id": ch1_id,
            "character_states": [{"entity_name": "沈浪", "attribute": "当前境界", "value": "炼气三层"}],
        })
        st_w2, _ = self.api("POST", "/api/studio/world-ledger/commit", {
            "chapter_id": ch2["id"],
            "character_states": [
                {"entity_name": "沈浪", "attribute": "当前境界", "value": "筑基一层"},
                {"entity_name": "青云", "attribute": "当前位置", "value": "黑风谷"},
            ],
        })
        self.assertEqual((st_w1, st_w2), (200, 200))

        with sqlite3.connect(server.DB_PATH) as raw_conn:
            raw_conn.row_factory = sqlite3.Row
            # 确认人物“青云”单独建卡，没有错绑到势力“青云宗”
            qy_rows = raw_conn.execute(
                "SELECT id, kind, canonical_name FROM entity WHERE project_id = 'default-project' AND canonical_name IN ('青云', '青云宗')"
            ).fetchall()
            self.assertEqual(len(qy_rows), 2, f"人物青云不应与势力青云宗误并: {[dict(r) for r in qy_rows]}")

        st_cx, cx_res = self.api("GET", "/api/consistency")
        self.assertEqual(st_cx, 200)
        overlap_conflicts = [
            f for f in cx_res.get("findings", [])
            if "沈浪" in str(f.get("title", "")) and "当前境界" in str(f.get("detail", "") + str(f.get("title", "")))
        ]
        self.assertEqual(overlap_conflicts, [], f"正常跨章境界演进不得产生区间重叠误报: {overlap_conflicts!r}")

        # 4. app_entity_scope 未来/私密实体（哪怕设为 pinned 锁链笔记）在 allow_future=False 下严禁泄露进活账本
        st_sec, sec_ent = self.api("POST", "/api/records", {
            "type": "物品",
            "name": "终极剧透魔剑",
            "description": "第99章才现世的幕后真相。",
            "knowledge_scope": {"available_from": 99, "private": True},
        })
        self.assertEqual(st_sec, 201)
        st_sec_n, _ = self.api("POST", "/api/studio/wiki/note", {
            "title": "终极剧透魔剑",
            "type": "物品",
            "source_entity_id": sec_ent["id"],
            "markdown_body": "第99章才现世的幕后真相。",
            "pinned": True,
        })
        self.assertEqual(st_sec_n, 200)
        with server.connect() as conn:
            ctx_obj, _ = server.ai_context(conn, ch1_id, task="continue")
        ctx_dump = json.dumps(ctx_obj, ensure_ascii=False)
        self.assertNotIn("终极剧透魔剑", ctx_dump, "未来/私密实体不得通过故事圣经或链式记忆提前泄露到第 1 章上下文")

        # 5. 沙盒预检：正常移动/突破不误报，假死/未死不误报，亡故人物活体出场（即使超过 16 条状态）必拦
        st_dead_ent, _ = self.api("POST", "/api/records", {
            "type": "人物", "name": "旧师父老张", "description": "第一章故人。",
        })
        self.assertEqual(st_dead_ent, 201)
        st_fake_ent, _ = self.api("POST", "/api/records", {
            "type": "人物", "name": "假死客陈七", "description": "诈死脱身者。",
        })
        self.assertEqual(st_fake_ent, 201)
        extra_states = [
            {"entity_name": "沈浪", "attribute": f"杂项记录{i}", "value": f"数值{i}"}
            for i in range(18)
        ]
        st_w3, _ = self.api("POST", "/api/studio/world-ledger/commit", {
            "chapter_id": ch1_id,
            "character_states": [
                {"entity_name": "旧师父老张", "attribute": "生死状态", "value": "已亡故"},
                {"entity_name": "假死客陈七", "attribute": "生死状态", "value": "假死脱身（未死）"},
            ],
        })
        st_w4, _ = self.api("POST", "/api/studio/world-ledger/commit", {
            "chapter_id": ch2["id"],
            "character_states": extra_states,
        })
        self.assertEqual((st_w3, st_w4), (200, 200))
        from backend import moyu_consistency, moyu_extract
        with server.connect() as conn:
            pre_revive = moyu_studio_ext._sandbox_consistency_precheck(
                conn, server, moyu_consistency, moyu_extract,
                project_id="default-project", branch_id=state0["branch_id"],
                chapter_dict=ch2,
                candidate_text="夜色下，旧师父老张冷笑一声，抬手拔剑刺来。假死客陈七笑道，转身走入雨幕。",
                task_name="continue", selection_mode=False,
            )
        revive_titles = [str(f.get("title", "")) for f in pre_revive.get("findings", []) if f.get("category") == "dead_character_revival"]
        self.assertTrue(any("旧师父老张" in t for t in revive_titles), f"超过16条状态后旧师父老张复活仍必须被拦截: {pre_revive!r}")
        self.assertFalse(any("假死客陈七" in t for t in revive_titles), f"假死/未死状态不得被误判为死人复活: {revive_titles!r}")

    def test_v40_web_app_update_status_endpoint(self):
        """v40 回归：本机浏览器模式版本状态接口无外网调用即可返回当前版本与官方发布页。"""
        st, body = self.api("GET", "/api/studio/app-update/status")
        self.assertEqual(st, 200)
        self.assertIs(body.get("desktop"), False)
        self.assertIs(body.get("supported"), True)
        self.assertRegex(str(body.get("current_version") or ""), r"^\d+\.\d+\.\d+$")
        self.assertEqual(body.get("release_url"), "https://github.com/z19910928-afk/MoyuAINovelCreation/releases")

    def test_v44_channel_genre_goldfinger_isolation_and_charter(self):
        """v44 回归：男女频物理隔离 + 18题材金手指四维确诊 + 诸天无限/规则怪谈分离 + 单书记忆中枢常驻宪章零串味。"""
        from backend import moyu_prompt_templates

        # 1. 目录接口必须暴露 18 大题材矩阵（男频10+女频8）与物理排他护栏，且番茄预设/套装彻底剥离偷听心声污染
        st_cat, cat = self.api("GET", "/api/studio/conception/catalog")
        self.assertEqual(st_cat, 200)
        matrix = cat.get("genre_matrix") or []
        male_ids = [g["id"] for g in matrix if g.get("channel") == "male"]
        female_ids = [g["id"] for g in matrix if g.get("channel") == "female"]
        self.assertEqual(len(male_ids), 16, f"男频应有16个一等题材: {male_ids}")
        self.assertEqual(len(female_ids), 12, f"女频应有12个一等题材: {female_ids}")
        self.assertIn("诸天无限", male_ids)
        self.assertIn("规则怪谈", male_ids)
        self.assertIn("读心团宠", female_ids)
        self.assertNotIn("读心团宠", male_ids)
        guardrails = cat.get("channel_guardrails") or {}
        self.assertIn("male", guardrails)
        self.assertIn("female", guardrails)

        fanqie_preset = next((p for p in (cat.get("presets") or []) if p.get("id") == "fanqie-golden3-hook"), None)
        self.assertIsNotNone(fanqie_preset)
        preset_blob = f"{fanqie_preset.get('system_prompt', '')}\n{fanqie_preset.get('directions_prompt', '')}\n{fanqie_preset.get('bible_prompt', '')}"
        self.assertNotIn("偷听心声", preset_blob, "番茄开书预设本身严禁写死推荐偷听心声")
        self.assertNotIn("全家偷听", preset_blob)

        fanqie_suite = next((s for s in moyu_prompt_templates.CURATED_PROMPT_SUITES if s.get("id") == "fanqie-fast-hook"), None)
        self.assertIsNotNone(fanqie_suite)
        suite_blob = json.dumps(fanqie_suite, ensure_ascii=False)
        self.assertNotIn("偷听心声", suite_blob, "番茄快爽套装严禁包含女频偷听心声词条")
        self.assertNotIn("年代空间", suite_blob)

        # 2. 男频 + 番茄 + 诸天无限 + 副本词条无限掠夺（留空脑洞也能精准发散，绝对不串心声、不混规则怪谈）
        zhutian_spec = {
            "platform": "fanqie",
            "channel": "male",
            "genre": "诸天无限",
            "tropes": ["影视武侠诸天", "主神轮回空间"],
            "goldenFinger": "副本词条无限掠夺",
            "archetype": "杀伐横推",
            "pov": "third_limited",
            "wordsPerChapter": 2200,
        }
        dir_sys, dir_user = moyu_studio_ext._build_conception_directions_messages(
            title="", seed_idea="", spec=zhutian_spec, preset=fanqie_preset,
        )
        dir_prompt_text = f"{dir_sys}\n{dir_user}"
        self.assertIn("男频物理排他死令", dir_prompt_text)
        self.assertIn("诸天无限", dir_prompt_text)
        self.assertIn("副本词条无限掠夺", dir_prompt_text)
        self.assertNotIn("全家偷听我心声", dir_prompt_text)

        st_d, d_res = self.api("POST", "/api/studio/conception/directions", {
            "title": "",
            "seed_idea": "",
            "spec": zhutian_spec,
            "preset_id": "fanqie-golden3-hook",
            "force_offline": True,
        })
        self.assertEqual(st_d, 200)
        dirs = d_res.get("directions") or []
        self.assertEqual(len(dirs), 3)
        dirs_blob = json.dumps(dirs, ensure_ascii=False)
        for banned in ("心声", "团宠", "真假千金", "规则怪谈", "婆媳"):
            self.assertNotIn(banned, dirs_blob, f"男频诸天无限发散结果绝不可出现「{banned}」: {dirs_blob}")
        self.assertIn("副本词条无限掠夺", dirs_blob)

        st_f, f_res = self.api("POST", "/api/studio/conception/foundation", {
            "title": "",
            "seed_idea": "",
            "spec": zhutian_spec,
            "direction": dirs[0],
            "preset_id": "fanqie-golden3-hook",
            "force_offline": True,
        })
        self.assertEqual(st_f, 200)
        found = f_res.get("foundation") or {}
        pillars = found.get("foundation_pillars") or {}
        self.assertIn("跨界穿梭机制", str((pillars.get("era_and_stage") or {}).get("label") or ""))
        self.assertIn("首发穿越世界", str((pillars.get("core_rules") or {}).get("label") or ""))
        found_blob = json.dumps(found, ensure_ascii=False)
        for banned in ("心声", "团宠", "真假千金"):
            self.assertNotIn(banned, found_blob)

        # 3. 女频 + 番茄 + 读心团宠：心声专属关进女频读心团宠题材，正常发散并输出专属四柱地基
        duxin_spec = {
            "platform": "fanqie",
            "channel": "female",
            "genre": "读心团宠",
            "tropes": ["全家偷听豪门吃瓜"],
            "goldenFinger": "全家偷听吃瓜吐槽心声",
            "archetype": "甜爽搞钱",
        }
        st_fd, fd_res = self.api("POST", "/api/studio/conception/directions", {
            "title": "",
            "seed_idea": "",
            "spec": duxin_spec,
            "preset_id": "fanqie-golden3-hook",
            "force_offline": True,
        })
        self.assertEqual(st_fd, 200)
        st_ff, ff_res = self.api("POST", "/api/studio/conception/foundation", {
            "title": "",
            "seed_idea": "",
            "spec": duxin_spec,
            "direction": (fd_res.get("directions") or [{}])[0],
            "preset_id": "fanqie-golden3-hook",
            "force_offline": True,
        })
        self.assertEqual(st_ff, 200)
        ff_pillars = (ff_res.get("foundation") or {}).get("foundation_pillars") or {}
        self.assertIn("心声泄露范围", str((ff_pillars.get("core_rules") or {}).get("label") or ""))

        # 4. 单书独立宪章：写入项目 A 后钉选在记忆中枢且仅对项目 A 生效，项目 B 零污染
        st_prof, prof_res = self.api("POST", "/api/studio/projects/default-project/profile", {
            "platform": "fanqie",
            "channel": "男频连载",
            "pov": "第三人称限知",
            "tags": ["主神轮回空间", "影视武侠诸天"],
            "charter": {
                "channel": "male",
                "platform": "fanqie",
                "genre": "诸天无限",
                "tropes": ["主神轮回空间", "影视武侠诸天"],
                "golden_finger_name": "副本词条无限掠夺面板",
                "golden_finger": "击杀副本BOSS或触发隐藏结局即可永久掠夺核心词条带回主空间",
                "golden_finger_cost": "同一词条需通关高阶副本才可进阶融合",
                "archetype": "杀伐横推",
                "pov": "第三人称限知",
                "words_per_chapter": 2200,
                "suite_id": "fanqie-fast-hook",
            },
        })
        self.assertEqual(st_prof, 200, f"写入立项宪章失败: {prof_res!r}")
        self.assertTrue((prof_res.get("charter") or {}).get("is_conception_charter"))

        st_g, graph = self.api("GET", "/api/studio/wiki/graph")
        self.assertEqual(st_g, 200)
        charter_nodes = [
            n for n in (graph.get("nodes") or [])
            if (n.get("properties") or {}).get("is_conception_charter")
        ]
        self.assertEqual(len(charter_nodes), 1, f"记忆中枢应存在唯一钉选宪章笔记: {graph.get('nodes')}")
        self.assertTrue(charter_nodes[0].get("pinned"))
        self.assertIn("开书确诊立项宪章", str(charter_nodes[0].get("title") or ""))

        st_s0, state0 = self.api("GET", "/api/state")
        self.assertEqual(st_s0, 200)
        ch_a_id = state0["chapters"][0]["id"]
        st_pa, preview_a = self.api("POST", "/api/ai/prompt-preview", {
            "task": "continue", "chapter_id": ch_a_id, "instruction": "继续推进第一副本",
        })
        self.assertEqual(st_pa, 200, f"项目 A prompt-preview 失败: {preview_a!r}")
        preview_a_dump = json.dumps(preview_a, ensure_ascii=False)
        self.assertIn("开书确诊红线宪章", preview_a_dump)
        self.assertIn("诸天无限", preview_a_dump)
        self.assertIn("副本词条无限掠夺", preview_a_dump)

        # 新建项目 B，确认绝不被项目 A 的宪章串味污染
        st_pb, pb_res = self.api("POST", "/api/projects", {
            "title": "独立女频测试书",
            "genre": "古言宅斗",
            "summary": "清醒主母步步掌家",
        })
        self.assertEqual(st_pb, 201, f"创建项目B失败: {pb_res!r}")
        pid_b = pb_res["project"]["id"]
        st_sb, state_b = self.api("GET", "/api/state", headers={"X-Moyu-Project": pid_b})
        self.assertEqual(st_sb, 200)
        ch_b_id = state_b["chapters"][0]["id"]
        st_pvb, preview_b = self.api("POST", "/api/ai/prompt-preview", {
            "task": "continue", "chapter_id": ch_b_id, "instruction": "推进宅斗剧情",
        }, headers={"X-Moyu-Project": pid_b})
        self.assertEqual(st_pvb, 200, f"项目 B prompt-preview 失败: {preview_b!r}")
        preview_b_dump = json.dumps(preview_b, ensure_ascii=False)
        self.assertNotIn("副本词条无限掠夺", preview_b_dump, "项目 A 的立项宪章绝对不能串味污染到项目 B")
        self.assertNotIn("主神轮回空间", preview_b_dump)

    def test_v45_zhutian_immortal_cinema_and_full_genre_treasury(self):
        """v45 回归：28大全品类题材(男16+女12) × 10+流派与金手指 × 诸天长生慢穿去主神绑架 × 跨题材金手指分类百宝箱。"""
        st_cat, cat = self.api("GET", "/api/studio/conception/catalog")
        self.assertEqual(st_cat, 200)
        matrix = cat.get("genre_matrix") or []
        self.assertEqual(len(matrix), 28)
        for item in matrix:
            self.assertGreaterEqual(len(item.get("sub_genres") or []), 10, f"{item['id']} 细分流派不得少于 10 个")
            self.assertGreaterEqual(len(item.get("golden_fingers") or []), 10, f"{item['id']} 专属金手指不得少于 10 个")
            self.assertTrue(item.get("group"), f"{item['id']} 必须包含题材分组")

        gf_lib = cat.get("golden_finger_library") or {}
        self.assertEqual(len(gf_lib.get("male") or []), 4)
        self.assertEqual(len(gf_lib.get("female") or []), 4)
        guardrails = cat.get("channel_guardrails") or {}
        self.assertGreaterEqual(len((guardrails.get("male") or {}).get("tones") or []), 10)
        self.assertGreaterEqual(len((guardrails.get("female") or {}).get("tones") or []), 10)

        # 1. 男频 + 番茄 + 诸天无限 + 影视诸天长生慢穿 + 组合双外挂（无主神空间！）
        fanqie_preset = next(p for p in cat["presets"] if p["id"] == "fanqie-golden3-hook")
        immortal_spec = {
            "platform": "fanqie",
            "channel": "male",
            "genre": "诸天无限",
            "tropes": ["影视诸天长生慢穿", "武侠仙侠万界证道"],
            "goldenFinger": "万界不老不死长生体 + 无主神自由穿梭时空珠",
            "archetype": "长生稳健老六",
            "pov": "third_limited",
            "wordsPerChapter": 2200,
        }
        dir_sys, dir_user = moyu_studio_ext._build_conception_directions_messages(
            title="", seed_idea="", spec=immortal_spec, preset=fanqie_preset,
        )
        prompt_blob = f"{dir_sys}\n{dir_user}"
        self.assertIn("非主神空间诸天格局铁律", prompt_blob)
        self.assertIn("影视诸天长生慢穿", prompt_blob)
        self.assertIn("万界不老不死长生体", prompt_blob)

        st_d, d_res = self.api("POST", "/api/studio/conception/directions", {
            "title": "",
            "seed_idea": "",
            "spec": immortal_spec,
            "preset_id": "fanqie-golden3-hook",
            "force_offline": True,
        })
        self.assertEqual(st_d, 200)
        dirs_blob = json.dumps(d_res.get("directions") or [], ensure_ascii=False)
        self.assertIn("万界不老不死长生体", dirs_blob)
        for forbidden in ("主神结算", "红牌资深轮回者", "偷听心声", "团宠", "规则怪谈"):
            self.assertNotIn(forbidden, dirs_blob, f"影视诸天长生慢穿严禁被强塞「{forbidden}」: {dirs_blob}")

        # 2. 校验全部 10 个新增一等题材均可无报错生成专属方向与四柱地基
        new_genres = [
            ("male", "影视同人", "原作世界时间线"),
            ("male", "年代重生", "重生年份坐标"),
            ("male", "仙侠洪荒", "神话纪元"),
            ("male", "奇幻领主", "异界大陆版图"),
            ("male", "都市日常", "现代行业一线"),
            ("male", "军事谍战", "战场年代坐标"),
            ("female", "古言种田", "古代乡野"),
            ("female", "青春职场", "校园/娱乐圈/职场"),
            ("female", "无限规则", "无限副本/怪谈/末日"),
            ("female", "星际幻想", "星际联邦/西幻/兽世"),
        ]
        for chan, gid, expected_pillar_kw in new_genres:
            st_g_d, g_d = self.api("POST", "/api/studio/conception/directions", {
                "title": "", "seed_idea": "",
                "spec": {"platform": "fanqie", "channel": chan, "genre": gid},
                "force_offline": True,
            })
            self.assertEqual(st_g_d, 200, f"新增题材 {gid} 方向生成失败: {g_d!r}")
            st_g_f, g_f = self.api("POST", "/api/studio/conception/foundation", {
                "title": "", "seed_idea": "",
                "spec": {"platform": "fanqie", "channel": chan, "genre": gid},
                "direction": (g_d.get("directions") or [{}])[0],
                "force_offline": True,
            })
            self.assertEqual(st_g_f, 200, f"新增题材 {gid} 地基生成失败: {g_f!r}")
            era_label = str(((g_f.get("foundation") or {}).get("foundation_pillars") or {}).get("era_and_stage", {}).get("label") or "")
            self.assertIn(expected_pillar_kw, era_label, f"{gid} 第一柱地基应匹配专属标签: {era_label}")

    def test_v46_live_trend_scores_sorting_and_strict_anchor_lock(self):
        """v46 回归：热度分×推荐分双榜降序 + 各分类实时风口雷达持久化与跨频过滤 + 作者选择同核三切口零跑偏死锁。"""
        # 1. 校验 catalog 在不同平台下均返回双评分并严格降序，且切平台会动态重排榜首
        st_fq, cat_fq = self.api("GET", "/api/studio/conception/catalog?platform=fanqie")
        st_qd, cat_qd = self.api("GET", "/api/studio/conception/catalog?platform=qidian")
        st_fl, cat_fl = self.api("GET", "/api/studio/conception/catalog?platform=feilu")
        self.assertEqual((st_fq, st_qd, st_fl), (200, 200, 200))

        def assert_strict_descending(items, label):
            self.assertGreater(len(items), 0, f"{label} 不得为空")
            scores = [float(x["composite_score"]) for x in items]
            for it in items:
                self.assertGreaterEqual(int(it["heat_score"]), 84)
                self.assertLessEqual(int(it["heat_score"]), 99)
                self.assertGreaterEqual(int(it["rec_score"]), 85)
                self.assertLessEqual(int(it["rec_score"]), 99)
                self.assertTrue(it.get("badge"))
            self.assertEqual(scores, sorted(scores, reverse=True), f"{label} 必须严格按综合分降序: {scores}")

        fq_male = [g for g in cat_fq["genre_matrix"] if g["channel"] == "male"]
        fq_female = [g for g in cat_fq["genre_matrix"] if g["channel"] == "female"]
        qd_male = [g for g in cat_qd["genre_matrix"] if g["channel"] == "male"]
        fl_male = [g for g in cat_fl["genre_matrix"] if g["channel"] == "male"]
        assert_strict_descending(fq_male, "番茄男频题材榜")
        assert_strict_descending(fq_female, "番茄女频题材榜")
        assert_strict_descending(qd_male, "起点男频题材榜")
        assert_strict_descending(fl_male, "飞卢男频题材榜")
        self.assertNotEqual([g["id"] for g in fq_male[:3]], [g["id"] for g in qd_male[:3]], "切换发书平台后男频热门题材前三排序应随平台动态变化")
        self.assertIn("影视同人", [g["id"] for g in fl_male[:3]], "飞卢男频前三应包含高亲和度的影视同人")

        fq_zt = next(g for g in fq_male if g["id"] == "诸天无限")
        assert_strict_descending(fq_zt["sub_genre_items"], "诸天无限子流派榜")
        assert_strict_descending(fq_zt["golden_finger_items"], "诸天无限金手指榜")
        for cat_grp in (cat_fq["golden_finger_library"]["male"] + cat_fq["golden_finger_library"]["female"]):
            assert_strict_descending(cat_grp["scored_items"], f"百宝箱-{cat_grp['id']}")

        # 2. 校验实时风口刷新接口：写入边车缓存、新增 is_live 高分置顶且严格保持降序
        st_ref, ref_res = self.api("POST", "/api/studio/conception/refresh-trends", {
            "channel": "male",
            "platform": "fanqie",
            "genre": "诸天无限",
            "force_offline": True,
        })
        self.assertEqual(st_ref, 200, f"实时风口刷新失败: {ref_res!r}")
        self.assertTrue(ref_res.get("ok"))
        self.assertGreaterEqual(len(ref_res.get("added_sub_genres") or []), 2)
        self.assertGreaterEqual(len(ref_res.get("added_golden_fingers") or []), 2)
        zt_after = ref_res.get("genre_entry") or {}
        self.assertTrue(zt_after["sub_genre_items"][0]["is_live"], "实时刷新出的最高分风口流派必须置顶")
        self.assertTrue(zt_after["golden_finger_items"][0]["is_live"], "实时刷新出的最高分风口金手指必须置顶")
        assert_strict_descending(zt_after["sub_genre_items"], "刷新后诸天无限子流派榜")
        assert_strict_descending(zt_after["golden_finger_items"], "刷新后诸天无限金手指榜")

        # 持久化复读校验：再次拉取 catalog 仍能读到已落盘的实时风口（且不改 SQLite Schema）
        radar_path = moyu_studio_ext._trend_radar_cache_path(server)
        self.assertTrue(radar_path.exists(), f"应生成边车风口缓存文件: {radar_path}")
        st_fq2, cat_fq2 = self.api("GET", "/api/studio/conception/catalog?platform=fanqie")
        self.assertEqual(st_fq2, 200)
        zt_reloaded = next(g for g in cat_fq2["genre_matrix"] if g["id"] == "诸天无限")
        self.assertTrue(zt_reloaded["sub_genre_items"][0]["is_live"])
        self.assertEqual(zt_reloaded["sub_genre_items"][0]["name"], zt_after["sub_genre_items"][0]["name"])

        # 3. 校验跨频道脏数据防护：模拟恶意 AI 返回女频心声词条，必须 100% 过滤
        gc_zt = moyu_studio_ext._resolve_genre_charter("诸天无限", "male")
        filtered = moyu_studio_ext._normalize_live_trend_payload({
            "trend_summary": "测试过滤",
            "sub_genres": [
                {"name": "全家偷听我心声吃瓜", "heat_score": 99, "rec_score": 99},
                {"name": "真假千金认亲诸天", "heat_score": 99, "rec_score": 99},
                {"name": "港综民国长生慢穿", "heat_score": 99, "rec_score": 98, "reason": "合规男频风口"},
            ],
            "golden_fingers": [
                {"name": "团宠福宝光环", "heat_score": 99, "rec_score": 99},
                {"name": "诸天时光琥珀长生印", "heat_score": 99, "rec_score": 98, "reason": "合规男频外挂"},
            ],
        }, "male", "fanqie", gc_zt)
        self.assertIsNotNone(filtered)
        self.assertEqual([x["name"] for x in filtered["sub_genres"]], ["港综民国长生慢穿"])
        self.assertEqual([x["name"] for x in filtered["golden_fingers"]], ["诸天时光琥珀长生印"])

        # 4. 重置风口缓存校验
        st_rst, rst_res = self.api("POST", "/api/studio/conception/refresh-trends", {
            "channel": "male", "platform": "fanqie", "genre": "诸天无限", "reset": True,
        })
        self.assertEqual(st_rst, 200)
        self.assertEqual((rst_res.get("genre_entry") or {}).get("live_count"), 0)

        # 5. 校验「同核三切口零跑偏死锁」：提示词层 + 离线生成层 + 后置AI规范化防跑偏层
        locked_spec = {
            "platform": "fanqie",
            "channel": "male",
            "genre": "诸天无限",
            "tropes": ["影视诸天长生慢穿"],
            "goldenFinger": "万界不老不死长生体",
            "archetype": "长生稳健老六",
            "pov": "third_limited",
            "wordsPerChapter": 2200,
        }
        fanqie_preset = next(p for p in cat_fq["presets"] if p["id"] == "fanqie-golden3-hook")
        p_sys, p_user = moyu_studio_ext._build_conception_directions_messages(
            title="", seed_idea="", spec=locked_spec, preset=fanqie_preset,
        )
        p_blob = f"{p_sys}\n{p_user}"
        self.assertIn("同核三切口死锁模式", p_blob)
        self.assertIn("影视诸天长生慢穿", p_blob)
        self.assertIn("万界不老不死长生体", p_blob)
        self.assertIn("长生稳健老六", p_blob)
        self.assertNotIn("方向 2【双穿门", p_blob, "作者已锁死单一流派时，提示词绝不能再塞冲突的其他流派轴")
        self.assertNotIn("方向 3【", p_blob.split("同核三切口")[0])

        st_dir, dir_res = self.api("POST", "/api/studio/conception/directions", {
            "title": "", "seed_idea": "", "spec": locked_spec,
            "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st_dir, 200)
        dirs = dir_res.get("directions") or []
        self.assertEqual(len(dirs), 3)
        for idx, d in enumerate(dirs):
            d_blob = json.dumps(d, ensure_ascii=False)
            self.assertIn("影视诸天长生慢穿", d_blob, f"第 {idx+1} 套方案跑偏，丢失作者锁定流派: {d_blob}")
            self.assertIn("万界不老不死长生体", d_blob, f"第 {idx+1} 套方案跑偏，丢失作者锁定金手指: {d_blob}")
            self.assertIn("长生稳健老六", d_blob, f"第 {idx+1} 套方案跑偏，丢失作者锁定主角底色: {d_blob}")
            for drift_word in ("两界门倒爷", "轮回试炼", "主神结算", "红牌资深轮回者", "偷听心声", "团宠"):
                self.assertNotIn(drift_word, d_blob, f"第 {idx+1} 套方案出现跑偏/串频词「{drift_word}」: {d_blob}")

        # 后置 AI 规范化纠偏：即使模型输出跑偏词与错误外挂，也能强制纠偏锁回作者选择
        drifted_ai_raw = [
            {
                "suggested_title": "在主神空间偷听心声的怪谈",
                "title": "跑偏方案一",
                "tag": "随机大杂烩",
                "high_concept": "主角被迫进入主神空间执行抹杀任务",
                "premise": "主角绑定了毫无关系的盲盒外挂在轮回广场挣扎",
                "protagonist": {"name": "陈长生", "identity": "普通人", "personality": "冲动鲁莽", "desire": "活下去", "flaw": "莽撞"},
                "golden_finger": {"name": "随机盲盒系统", "mechanism": "每天抽一个随机玩具", "upgrade_path": "升级盲盒", "hard_cost": "冷却一天"},
            }
        ]
        scrubbed = moyu_studio_ext._normalize_conception_directions(
            drifted_ai_raw, title="", seed_idea="", spec=locked_spec,
        )
        s0_blob = json.dumps(scrubbed[0], ensure_ascii=False)
        self.assertIn("影视诸天长生慢穿", scrubbed[0]["tag"])
        self.assertIn("万界不老不死长生体", json.dumps(scrubbed[0]["golden_finger"], ensure_ascii=False))
        self.assertIn("长生稳健老六", scrubbed[0]["protagonist"]["personality"])
        for forbidden in ("主神空间", "抹杀任务", "偷听心声", "轮回广场"):
            self.assertNotIn(forbidden, s0_blob, f"后置规范化器必须清扫跑偏/违禁词「{forbidden}」: {s0_blob}")

    def test_v48_platform_reader_habits_and_four_station_route_lock(self):
        """v48 回归：五大平台真实读者习惯/商业漏斗独立解耦 + 四站全链路路线死锁 + 去都市套话 + 防旧custom_prompts劫持 + 单书宪章套装运行时继承。"""
        # 1. 五大平台画像独立完整：人设、读者场景、总纲铁律、漏斗节拍、章名提示绝不串台
        for pid in ("fanqie", "qidian", "jinjiang", "qimao", "feilu"):
            prof = moyu_studio_ext.PLATFORM_PROFILES[pid]
            for field in (
                "editor_persona", "reader_scene_rule", "synopsis_rule",
                "outline_beats_rule", "beats_schema", "chapters_rule", "chapter_title_hint",
            ):
                self.assertTrue(str(prof.get(field) or "").strip(), f"平台 {pid} 缺失必填字段 {field}")

        self.assertIn("听书", moyu_studio_ext.PLATFORM_PROFILES["fanqie"]["reader_scene_rule"])
        self.assertIn("新书首秀", moyu_studio_ext.PLATFORM_PROFILES["fanqie"]["beats_schema"])
        self.assertIn("12-15万字", moyu_studio_ext.PLATFORM_PROFILES["qidian"]["beats_schema"])
        self.assertIn("入V", moyu_studio_ext.PLATFORM_PROFILES["jinjiang"]["beats_schema"])
        self.assertNotIn("势力交锋", moyu_studio_ext.PLATFORM_PROFILES["jinjiang"]["beats_schema"])
        self.assertNotIn("番茄", moyu_studio_ext.PLATFORM_PROFILES["qimao"]["editor_persona"])
        self.assertNotIn("番茄", moyu_studio_ext.PLATFORM_PROFILES["feilu"]["editor_persona"])
        self.assertNotIn("番茄章名", moyu_studio_ext.PLATFORM_PROFILES["qimao"]["chapter_title_hint"])
        self.assertNotIn("番茄章名", moyu_studio_ext.PLATFORM_PROFILES["feilu"]["chapter_title_hint"])

        # 七猫/飞卢系统提示词与章纲提示词绝不自称“番茄小说主编”或“番茄章名”
        fq_preset = moyu_studio_ext._get_conception_preset("fanqie-golden3-hook")
        for alt_plat, alt_name in (("qimao", "七猫免费小说"), ("feilu", "飞卢小说网")):
            s_alt, u_alt = moyu_studio_ext._build_conception_chapters_messages(
                mode="opening", title="测试新书",
                spec={"platform": alt_plat, "channel": "male", "genre": "玄幻修仙", "wordsPerChapter": 2000},
                count=3, start_ordinal=1, volume_title="第 1 卷", context_summary="测试上下文",
                preset=fq_preset,
            )
            self.assertIn(alt_name, s_alt)
            self.assertNotIn("番茄小说巅峰榜", s_alt, f"{alt_plat} 系统提示词不应冒充番茄主编")
            self.assertNotIn("番茄章名", u_alt, f"{alt_plat} 章名提示不应硬编码番茄章名")

        # 2. 四站全链路路线死锁：番茄 × 男频 × 诸天长生慢穿 × 万界不老不死长生体 × 长生稳健老六
        fanqie_zt_spec = {
            "platform": "fanqie",
            "channel": "male",
            "genre": "诸天无限",
            "tropes": ["影视诸天长生慢穿"],
            "goldenFinger": "万界不老不死长生体",
            "archetype": "长生稳健老六",
            "romance": "无女主",
            "pacing": "稳健长生快爽",
            "pov": "third_limited",
            "povLabel": "第三人称限知",
            "wordsPerChapter": 2000,
            "totalChapters": 300,
            "totalVolumes": 6,
            "hint": "男频番茄诸天长生慢穿，从笑傲江湖开始熬死一代代掌门",
        }
        # 2a. 离线跑通 4 站 API，严查零都市打脸脏词、零企划黑话、零跨频主神词、对齐番茄真实四阶段漏斗
        st1, r1 = self.api("POST", "/api/studio/conception/directions", {
            "title": "", "seed_idea": fanqie_zt_spec["hint"], "spec": fanqie_zt_spec,
            "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st1, 200)
        picked_dir = r1["directions"][0]

        st2, r2 = self.api("POST", "/api/studio/conception/foundation", {
            "title": picked_dir["suggested_title"], "seed_idea": fanqie_zt_spec["hint"],
            "spec": fanqie_zt_spec, "direction": picked_dir,
            "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st2, 200)
        found = r2["foundation"]

        st3, r3 = self.api("POST", "/api/studio/conception/outline", {
            "title": found["title"], "seed_idea": fanqie_zt_spec["hint"],
            "spec": fanqie_zt_spec, "foundation": found, "direction": picked_dir,
            "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st3, 200)
        outline = r3["outline"]
        outline_blob = json.dumps(outline, ensure_ascii=False)
        beats_stages = [b["stage"] for b in outline["volume"]["beats"]]
        self.assertTrue(any("黄金三章" in s for s in beats_stages), beats_stages)
        self.assertTrue(any("首测" in s for s in beats_stages), beats_stages)
        self.assertTrue(any("新书首秀PK" in s for s in beats_stages), beats_stages)
        self.assertTrue(any("十万字验证期" in s for s in beats_stages), beats_stages)

        st4, r4 = self.api("POST", "/api/studio/conception/chapters", {
            "mode": "opening", "title": found["title"], "seed_idea": fanqie_zt_spec["hint"],
            "spec": fanqie_zt_spec, "direction": picked_dir, "foundation": found, "outline": outline,
            "count": 5, "start_ordinal": 1, "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st4, 200)
        chapters = r4["chapters"]
        self.assertEqual(len(chapters), 5)
        chapters_blob = json.dumps(chapters, ensure_ascii=False)
        for bad_slop in (
            "极品亲戚", "当众羞辱", "打进手机", "全网直播", "全场直播", "全场跪服",
            "被人踩到泥里", "利益断层线", "执律司", "底层公理", "回声测试", "破规立威",
            "偷听心声", "主神空间", "轮回广场",
        ):
            self.assertNotIn(bad_slop, outline_blob, f"番茄诸天长生总纲不得出现跨界/黑话词「{bad_slop}」")
            self.assertNotIn(bad_slop, chapters_blob, f"番茄诸天长生章纲不得出现跨界/黑话词「{bad_slop}」")

        # 2b. 校验 Step 3 / Step 4 提示词全链路注入路线死锁合同、题材宪章与节拍对齐表
        qd_preset = moyu_studio_ext._get_conception_preset("qidian-platinum-pitch")
        stale_qidian_cp = {
            "system_prompt": qd_preset["system_prompt"],
            "directions_prompt": qd_preset["directions_prompt"],
            "bible_prompt": qd_preset["bible_prompt"],
        }
        o_sys, o_user = moyu_studio_ext._build_conception_outline_messages(
            title=found["title"], seed_idea=fanqie_zt_spec["hint"], spec=fanqie_zt_spec,
            foundation=found, direction=picked_dir, preset=qd_preset, custom_prompts=stale_qidian_cp,
        )
        o_blob = f"{o_sys}\n{o_user}"
        self.assertIn("番茄小说", o_sys, "旧起点内置预设 custom_prompts 不得劫持番茄平台系统提示词")
        self.assertIn("听书", o_blob)
        self.assertIn("全链路路线死锁合同", o_blob)
        self.assertIn("影视诸天长生慢穿", o_blob)
        self.assertIn("万界不老不死长生体", o_blob)
        self.assertIn("长生稳健老六", o_blob)
        self.assertIn("非主神空间诸天格局铁律", o_blob)
        self.assertIn("新书首秀PK", o_blob)
        self.assertIn('"master_synopsis"', o_user)
        self.assertNotIn('"chapters": [', o_user)

        c_sys, c_user = moyu_studio_ext._build_conception_chapters_messages(
            mode="opening", title=found["title"], spec=fanqie_zt_spec, count=3, start_ordinal=1,
            volume_title=outline["volume"]["title"], context_summary="锁定上下文",
            preset=qd_preset, custom_prompts=stale_qidian_cp,
            foundation=found, outline=outline, direction=picked_dir, seed_idea=fanqie_zt_spec["hint"],
        )
        c_blob = f"{c_sys}\n{c_user}"
        self.assertIn("番茄小说", c_sys)
        self.assertIn("全链路路线死锁合同", c_blob)
        self.assertIn("本卷节拍强制对齐表", c_blob)
        self.assertIn("严禁机械套娃", c_blob)
        self.assertIn('"chapters": [', c_user)

        # 3. 真实用户手写的 custom_prompts 必须原样保留
        true_custom = {"system_prompt": "【作者私房铁律：每段必须以具体器物细节落笔】"}
        c_sys_custom, _ = moyu_studio_ext._build_conception_outline_messages(
            title=found["title"], seed_idea=fanqie_zt_spec["hint"], spec=fanqie_zt_spec,
            foundation=found, preset=fq_preset, custom_prompts=true_custom,
        )
        self.assertIn("【作者私房铁律：每段必须以具体器物细节落笔】", c_sys_custom)

        # 4. 后置清洗：脏 AI 输出在 foundation / outline / chapters 全部被清扫干净
        dirty_found = moyu_studio_ext._normalize_foundation(
            {
                "title": "诸天长生慢穿",
                "one_line_hook": "在利益断层线里被极品亲戚偷听心声并打进手机",
                "golden_finger": {"name": "长生体", "mechanism": "主神空间抹杀任务里全网直播", "hard_cost": "无", "growth_path": "升级"},
                "worldview": {"era_and_stage": "笑傲江湖", "core_rules": "执律司底层公理", "factions_and_conflict": "回声测试", "narrative_iron_rules": "破规立威"},
                "characters": [{"role": "主角", "name": "林尘", "identity": "剑客", "desire": "长生", "flaw": "稳健"}],
            },
            title="", seed_idea=fanqie_zt_spec["hint"], spec=fanqie_zt_spec, direction=picked_dir,
        )
        df_blob = json.dumps(dirty_found, ensure_ascii=False)
        for bad in ("利益断层线", "极品亲戚", "偷听心声", "打进手机", "全网直播", "主神空间", "执律司", "回声测试", "破规立威"):
            self.assertNotIn(bad, df_blob, f"foundation 规范化必须清洗「{bad}」")
        self.assertNotEqual(dirty_found["characters"][0]["name"], "林尘", "AI 高频重名林尘应被替换为题材原生名字")

        dirty_outline = moyu_studio_ext._normalize_outline(
            {
                "master_synopsis": "主角在利益断层线被极品亲戚打进手机全网直播并进入主神空间。",
                "core_selling_point": "破规立威与执律司",
                "volume_roadmap": "第一卷回声测试",
                "volume": {"title": "第1卷 破规立威", "summary": "当众羞辱全场跪服", "climax_goal": "偷听心声翻盘", "beats": [{"stage": "1", "goal": "打进手机找极品亲戚"}]},
                "plot_threads": [{"title": "执律司暗线", "text": "底层公理与主神空间"}],
            },
            title=found["title"], spec=fanqie_zt_spec, foundation=found, seed_idea=fanqie_zt_spec["hint"],
        )
        do_blob = json.dumps(dirty_outline, ensure_ascii=False)
        for bad in ("利益断层线", "极品亲戚", "打进手机", "全网直播", "主神空间", "执律司", "破规立威", "回声测试", "偷听心声"):
            self.assertNotIn(bad, do_blob, f"outline 规范化必须清洗「{bad}」")

        dirty_chs = moyu_studio_ext._normalize_conception_chapters(
            {
                "chapters": [{
                    "title": "第 1 章 被极品亲戚当众羞辱破规立威",
                    "goal": "一道急电打进手机，在主神空间开启全网直播偷听心声",
                    "hook": "执律司发来回声测试警报",
                    "conflict_beat": "利益断层线反杀",
                    "scenes": [{"title": "极品亲戚挑衅", "goal": "全场跪服", "location": "轮回广场"}],
                }]
            },
            fallback=chapters[:1], pov_label="第三人称限知", start_ordinal=1,
            spec=fanqie_zt_spec, seed_idea=fanqie_zt_spec["hint"], platform_id="fanqie",
        )
        dc_blob = json.dumps(dirty_chs, ensure_ascii=False)
        for bad in ("极品亲戚", "当众羞辱", "破规立威", "打进手机", "主神空间", "全网直播", "偷听心声", "执律司", "回声测试", "利益断层线", "全场跪服", "轮回广场"):
            self.assertNotIn(bad, dc_blob, f"chapters 规范化必须清洗「{bad}」")

        # 5. 单书立项宪章运行时继承 suite_id（fanqie-fast-hook）+ 平台读者场景纪律
        st_prof, prof_res = self.api("POST", "/api/studio/projects/default-project/profile", {
            "platform": "fanqie",
            "preset_id": "fanqie-golden3-hook",
            "channel": "男频连载",
            "pov": "第三人称限知",
            "protagonist": "沈玄机",
            "tags": ["影视诸天长生慢穿"],
            "charter": {
                "channel": "male",
                "platform": "fanqie",
                "genre": "诸天无限",
                "tropes": ["影视诸天长生慢穿"],
                "golden_finger_name": "万界不老不死长生体",
                "golden_finger": "寿元无限且可自由穿越影视武侠世界",
                "archetype": "长生稳健老六",
                "pov": "第三人称限知",
                "words_per_chapter": 2000,
                "suite_id": "fanqie-fast-hook",
                "preset_id": "fanqie-golden3-hook",
            },
        })
        self.assertEqual(st_prof, 200, f"写入单书宪章失败: {prof_res!r}")
        st_s0, state0 = self.api("GET", "/api/state")
        self.assertEqual(st_s0, 200)
        ch0_id = state0["chapters"][0]["id"]
        st_prev, preview = self.api("POST", "/api/ai/prompt-preview", {
            "task": "continue", "chapter_id": ch0_id, "instruction": "续写开篇",
        })
        self.assertEqual(st_prev, 200, f"prompt-preview 失败: {preview!r}")
        preview_blob = json.dumps(preview, ensure_ascii=False)
        self.assertIn("本书开书确诊红线宪章", preview_blob)
        self.assertIn("单书挂载平台套装", preview_blob)
        self.assertIn("番茄爆款", preview_blob)
        self.assertIn("听书", preview_blob)
        self.assertIn("跨界时间差与不死底蕴碾压", preview_blob)

    def test_v49_universal_field_refinement_and_regenerate_from_manual_edits(self):
        """v49 回归：全可写处单字段/复合条目靶向意见微调接口 + 四站按手动改动重新生成与前序章节锁定联动。"""
        base_spec = {
            "platform": "fanqie",
            "channel": "male",
            "genre": "诸天无限",
            "tropes": ["影视诸天长生慢穿"],
            "goldenFinger": "万界不老不死长生体 + 青铜时空珠",
            "archetype": "长生稳健老六",
            "pov": "third_limited",
            "povLabel": "第三人称限知",
            "wordsPerChapter": 2000,
            "hint": "主角身怀长生体，从民国义庄九叔世界开始熬走强敌",
        }
        # 1. 第 1 站：手动修改当前选中方向后「按改动重新生成」（from_edits + base_direction + refinement_note）
        edited_dir = {
            "suggested_title": "长生诸天：从民国义庄熬死九叔同门开始",
            "title": "义庄守尸熬岁流",
            "tag": "影视诸天长生慢穿",
            "high_concept": "我在民国义庄摸尸十年点亮青铜珠，熬走一代代茅山枭雄！",
            "premise": "主角陈九安在任家镇义庄看守十年，不争一朝胜负，只凭长生体与青铜珠截胡机缘。",
            "protagonist": {"name": "陈九安", "identity": "任家镇义庄守夜学徒"},
            "golden_finger": {"name": "长明青铜珠", "mechanism": "在每个世界安稳活满十年点亮一颗珠眼即可自由穿梭"},
        }
        fq_preset = moyu_studio_ext._get_conception_preset("fanqie-golden3-hook")
        d_sys, d_user = moyu_studio_ext._build_conception_directions_messages(
            title=edited_dir["suggested_title"], seed_idea=base_spec["hint"], spec=base_spec,
            preset=fq_preset, refinement_note="开局冲突聚焦任老太爷起棺夜",
            base_direction=edited_dir, regenerate_mode="from_edits",
        )
        self.assertIn("按作者手动改动重新生成", d_user)
        self.assertIn("陈九安", d_user)
        self.assertIn("长明青铜珠", d_user)
        self.assertIn("任老太爷起棺夜", d_user)

        st_d, res_d = self.api("POST", "/api/studio/conception/directions", {
            "title": edited_dir["suggested_title"], "seed_idea": base_spec["hint"],
            "spec": base_spec, "preset_id": "fanqie-golden3-hook",
            "regenerate_mode": "from_edits", "base_direction": edited_dir,
            "refinement_note": "开局冲突聚焦任老太爷起棺夜", "force_offline": True,
        })
        self.assertEqual(st_d, 200)
        d0 = res_d["directions"][0]
        self.assertEqual(d0["suggested_title"], "长生诸天：从民国义庄熬死九叔同门开始")
        self.assertEqual(d0["protagonist"]["name"], "陈九安")
        self.assertIn("任老太爷起棺夜", d0["high_concept"])

        # 2. 第 2 站：regenerate_from_edits=True 锚定手改核心地基
        st_f0, res_f0 = self.api("POST", "/api/studio/conception/foundation", {
            "title": d0["suggested_title"], "seed_idea": base_spec["hint"],
            "spec": base_spec, "direction": d0, "preset_id": "fanqie-golden3-hook",
            "force_offline": True,
        })
        self.assertEqual(st_f0, 200)
        edited_found = dict(res_f0["foundation"])
        edited_found["golden_finger"] = {
            **edited_found["golden_finger"],
            "name": "长明青铜珠",
            "mechanism": "触摸遗物即可读出旧主生平与死期，活满十年点亮一颗珠眼自由穿界",
        }
        f_sys, f_user = moyu_studio_ext._build_conception_foundation_messages(
            title=edited_found["title"], seed_idea=base_spec["hint"], spec=base_spec,
            direction=d0, preset=fq_preset, current_foundation=edited_found,
            regenerate_from_edits=True,
        )
        self.assertIn("按作者手动改动联动重算", f_user)
        self.assertIn("长明青铜珠", f_user)

        # 3. 第 3 站：传入 current_outline + 局部 focus_part="beats"，必须 100% 保留作者手改的 master_synopsis
        st_o0, res_o0 = self.api("POST", "/api/studio/conception/outline", {
            "title": edited_found["title"], "seed_idea": base_spec["hint"],
            "spec": base_spec, "foundation": edited_found, "direction": d0,
            "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st_o0, 200)
        custom_outline = dict(res_o0["outline"])
        custom_outline["master_synopsis"] = "【作者亲手修改版总纲】陈九安在任家镇义庄靠长明青铜珠看透众生死期，步步截胡绝学！"
        o_sys, o_user = moyu_studio_ext._build_conception_outline_messages(
            title=edited_found["title"], seed_idea=base_spec["hint"], spec=base_spec,
            foundation=edited_found, preset=fq_preset, current_outline=custom_outline,
            focus_part="beats", refinement_note="把首秀PK改成镇压石坚",
        )
        self.assertIn("作者当前手改/确认的总纲与首卷基准稿", o_user)
        self.assertIn("【作者亲手修改版总纲】", o_user)
        self.assertNotIn('"chapters": [', o_user)

        st_o1, res_o1 = self.api("POST", "/api/studio/conception/outline", {
            "title": edited_found["title"], "seed_idea": base_spec["hint"],
            "spec": base_spec, "foundation": edited_found, "direction": d0,
            "current_outline": custom_outline, "focus_part": "beats",
            "refinement_note": "把首秀PK改成镇压石坚",
            "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st_o1, 200)
        self.assertEqual(res_o1["outline"]["master_synopsis"], custom_outline["master_synopsis"], "局部重算节拍时不得覆盖作者手改总纲")
        self.assertIn("镇压石坚", res_o1["outline"]["volume"]["beats"][0]["goal"])

        # 4. 第 4 站：手改第 1 章钩子后，from_chapter_index=1 重算第 2-3 章，第 1 章必须 100% 保留、第 2 章必须承接新钩子
        st_c0, res_c0 = self.api("POST", "/api/studio/conception/chapters", {
            "mode": "opening", "title": edited_found["title"], "seed_idea": base_spec["hint"],
            "spec": base_spec, "foundation": edited_found, "outline": res_o1["outline"],
            "count": 3, "start_ordinal": 1, "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st_c0, 200)
        edited_chs = [dict(c) for c in res_c0["chapters"]]
        edited_chs[0]["title"] = "第 1 章 作者手改：任老太爷棺盖半夜开了缝！"
        edited_chs[0]["hook"] = "石坚带着闪电奔雷拳弟子突然连夜扣响了义庄大门！"
        st_c1, res_c1 = self.api("POST", "/api/studio/conception/chapters", {
            "mode": "opening", "title": edited_found["title"], "seed_idea": base_spec["hint"],
            "spec": base_spec, "foundation": edited_found, "outline": res_o1["outline"],
            "current_chapters": edited_chs, "from_chapter_index": 1,
            "count": 3, "start_ordinal": 1, "preset_id": "fanqie-golden3-hook", "force_offline": True,
        })
        self.assertEqual(st_c1, 200)
        chs_after = res_c1["chapters"]
        self.assertEqual(len(chs_after), 3)
        self.assertEqual(chs_after[0]["title"], edited_chs[0]["title"], "from_chapter_index=1 必须原封不动保留第 1 章手改内容")
        self.assertEqual(chs_after[0]["hook"], edited_chs[0]["hook"])
        self.assertIn("石坚带着闪电奔雷拳弟子", chs_after[1]["goal"], "第 2 章必须无缝承接作者刚手改的第 1 章钩子")

        # 5. 全粒度单字段/复合条目靶向意见微调接口 POST /api/studio/conception/refine-field（覆盖 7 种 target_kind + 脏词清洗）
        cases = [
            ("text", "found.gf.mechanism", "核心机制与爽点", "摸尸读生平", None, "加上灯芯倒计时且绝不出现极品亲戚"),
            ("character", "found.char.0", "人物陈九安", "", {"role": "主角", "name": "陈九安", "identity": "守夜人", "desire": "长生", "flaw": "怕麻烦"}, "改成表面怂暗里狠的老六"),
            ("beat", "outline.beat.0", "第 1 幕节拍", "", {"stage": "1. 黄金三章", "goal": "开局入义庄"}, "突出青铜珠首亮"),
            ("thread", "outline.thread.0", "伏笔", "", {"title": "石坚旧案", "text": "茅山内斗"}, "挂钩十年后大劫"),
            ("scene", "ch.0.sc.0", "场景 1", "", {"title": "义庄夜巡", "location": "任家镇义庄", "goal": "发现异样"}, "增加停尸房寒意细节"),
            ("chapter", "ch.0.whole", "第 1 章整章", "", edited_chs[0], "强化前300字起棺危机"),
            ("direction", "dir.whole", "方向 1 整套", "", edited_dir, "书名更抓番茄点击率"),
        ]
        for tk, fk, fl, cv, co, inst in cases:
            st_r, res_r = self.api("POST", "/api/studio/conception/refine-field", {
                "stage": "foundation", "target_kind": tk, "field_key": fk, "field_label": fl,
                "current_value": cv, "current_object": co, "instruction": inst,
                "title": edited_found["title"], "seed_idea": base_spec["hint"],
                "spec": base_spec, "preset_id": "fanqie-golden3-hook",
                "direction": d0, "foundation": edited_found, "outline": res_o1["outline"], "chapters": edited_chs,
                "force_offline": True,
            })
            self.assertEqual(st_r, 200, f"refine-field ({tk}) 失败: {res_r!r}")
            self.assertTrue(res_r.get("ok"))
            blob_r = json.dumps(res_r, ensure_ascii=False)
            self.assertNotIn("极品亲戚", blob_r, f"refine-field ({tk}) 必须清洗跨界脏词")
            if tk == "text":
                self.assertIn("灯芯倒计时", res_r.get("refined_text") or "")
            else:
                self.assertIsInstance(res_r.get("refined_object"), dict)

    def test_v51_purged_default_project_hub_recovery_and_fallback(self):
        """v51 回归：彻底清理 default-project 后，大厅接口在携带失效项目头时仍返回 200，无头 /api/state 自动落到存活作品而非已清理幽灵项目。"""
        st_new, created = self.api("POST", "/api/projects", {"title": "存活新书测试", "genre": "诸天无限"})
        self.assertEqual(st_new, 201)
        live_pid = created["project"]["id"]

        # 归档并彻底清理 default-project
        st_arch, _ = self.api("PATCH", "/api/projects/default-project", {"archived": True}, headers={"X-Moyu-Project": live_pid})
        self.assertEqual(st_arch, 200)
        st_del, del_res = self.api("DELETE", "/api/studio/projects/default-project", {"confirm_delete": True}, headers={"X-Moyu-Project": live_pid})
        self.assertEqual(st_del, 200)
        self.assertEqual(del_res["deleted"], "default-project")

        # 1. 携带已清理的 X-Moyu-Project: default-project 请求 /api/studio/projects/hub 必须仍返回 200，供前端自愈
        st_hub, hub = self.api("GET", "/api/studio/projects/hub", headers={"X-Moyu-Project": "default-project"})
        self.assertEqual(st_hub, 200, f"失效项目头不应阻断大厅列表: {hub!r}")
        hub_ids = [p["id"] for p in hub.get("projects") or []]
        self.assertIn(live_pid, hub_ids)
        self.assertNotIn("default-project", hub_ids)

        # 2. 不带 X-Moyu-Project 请求 /api/state（新标签页首次加载）必须自动指向存活项目，绝不返回已清理 default-project
        st_def, def_state = self.api("GET", "/api/state")
        self.assertEqual(st_def, 200, f"默认项目被清理后无头 /api/state 应自动回落到存活项目: {def_state!r}")
        self.assertEqual(def_state["project"]["id"], live_pid)

        # 3. 显式指定 X-Moyu-Project: default-project 访问项目级 /api/state 仍必须返回 404（隔离不放水）
        st_ghost, _ = self.api("GET", "/api/state", headers={"X-Moyu-Project": "default-project"})
        self.assertEqual(st_ghost, 404)

    def test_v51_fresh_db_prompt_preview_no_sqlite_lock_deadlock(self):
        """v0.1.9 回归：全新数据库尚未建扩展表时直接调用 POST /api/ai/prompt-preview 不得因只读路径触发建表写锁而死锁超时。"""
        import time

        t0 = time.monotonic()
        st, body = self.api("POST", "/api/ai/prompt-preview", {
            "task": "continue",
            "instruction": "全新数据库首次预览测试",
        })
        elapsed = time.monotonic() - t0
        self.assertEqual(st, 200, f"全新库首次 prompt-preview 失败: {body!r}")
        self.assertLess(elapsed, 5.0, f"全新库 prompt-preview 耗时过长（疑似 SQLite 写锁竞争）: {elapsed:.2f}s")
        self.assertIsInstance(body.get("messages"), list)

    def test_v52_clean_prompts_no_robot_prefix_and_strict_refine(self):
        """v52 回归：去机械拼接前缀、去重提示词与无跨流派范例污染、微调绝不静默退回假模板并透传真实模型观测。"""
        spec = {
            "channel": "male",
            "channelLabel": "男频连载",
            "platform": "fanqie",
            "genre": "诸天无限",
            "tropes": ["武侠仙侠万界证道"],
            "goldenFinger": "熟练度无限破限面板",
            "archetype": "长生稳健老六",
            "pov": "third_limited",
            "povLabel": "第三人称限知",
            "wordsPerChapter": 2000,
            "totalChapters": 300,
            "totalVolumes": 6,
            "hint": "",
        }
        preset = moyu_studio_ext._get_conception_preset("fanqie-golden3-hook")

        # 1. 系统提示词开头绝不重复粘贴两遍人设；未选分身流时不喂《同时穿越：九十九个我》污染范例
        s_dir, u_dir = moyu_studio_ext._build_conception_directions_messages(
            title="", seed_idea="", spec=spec, preset=preset,
        )
        self.assertEqual(s_dir.count("2025–2026 番茄小说巅峰榜"), 1, "system 提示词开头人设不得重复两遍")
        self.assertNotIn("《同时穿越：九十九个我", u_dir, "未选分身流时不得把同时穿越分身范例喂给模型")
        self.assertNotIn("【番茄小说真实读者场景铁律", u_dir, "读者场景铁律已在 system 中，user 不得整段重复")
        self.assertIn("逻辑自洽与原著考据", u_dir)

        # 2. AI 写出自然金手指文案时，绝不再被 6 字死匹配强行贴「严格围绕「...」展开：」或「【锁定流派：...】」
        ai_raw = [
            {
                "suggested_title": "诸天：从华山扫地开始熟练度破限",
                "title": "华山苟道破限",
                "tag": "武侠仙侠万界证道",
                "high_concept": "华山派外门杂役靠面板练剑破限，从笑傲江湖熬到白日飞升。",
                "core_selling_point": "慢穿武侠步步证道，扎实练功无憋屈。",
                "premise": "主角穿越到华山派后山杂役房，靠面板把基础剑法练至破限，暗中稳健成长。",
                "protagonist": {"name": "陈长庚", "identity": "华山外门杂役", "personality": "长生稳健老六", "desire": "长生证道", "flaw": "极度谨慎"},
                "golden_finger": {
                    "name": "破限熟练度面板",
                    "mechanism": "严格围绕「熟练度无限破限面板」展开：每挥一次剑熟练度必涨一点，满格即可打破功法上限。",
                    "upgrade_path": "凡俗武学破限入先天，再跨界悟仙法",
                    "hard_cost": "需亲手练出第一遍起手式才可开格",
                },
            }
        ]
        norm = moyu_studio_ext._normalize_conception_directions(ai_raw, title="", seed_idea="", spec=spec)
        self.assertNotIn("严格围绕「", norm[0]["golden_finger"]["mechanism"], "不得保留或拼接丑陋机器前缀")
        self.assertNotIn("【锁定流派", norm[0]["core_selling_point"], "不得往卖点正文硬贴机械前缀")
        self.assertIn("每挥一次剑熟练度必涨一点", norm[0]["golden_finger"]["mechanism"])

        # 3. 微调提示词用户意见置顶精简 + 容错解包多种 JSON 字段名 + 绝不静默返回假模板
        s_ref, u_ref = moyu_studio_ext._build_conception_refine_field_messages(
            stage="directions", target_kind="text", field_key="dir.premise", field_label="故事主线梗概",
            current_value="旧梗概内容", current_object=None,
            instruction="删掉分身设定，改成单身穿越《笑傲江湖》华山派后山",
            title="测试书名", seed_idea="", spec=spec, preset=preset,
        )
        self.assertLess(len(s_ref), 500, "微调系统提示词应保持短小聚焦，不淹没用户意见")
        self.assertTrue(u_ref.startswith("【作者本轮微调指令"), "作者修改指令必须置于 user_prompt 最顶部")
        txt_ok, _ = moyu_studio_ext._normalize_refined_field(
            {"content": "单身穿越《笑傲江湖》华山思过崖后山，靠熟练度面板苦练基础剑招破限。"},
            target_kind="text", field_label="故事主线梗概", current_value="旧梗概",
            current_object=None, instruction="删掉分身", spec=spec, allow_offline_fallback=False,
        )
        self.assertIn("华山思过崖后山", txt_ok)
        self.assertNotIn("已按意见微调", txt_ok)
        txt_bad, obj_bad = moyu_studio_ext._normalize_refined_field(
            {"unrelated": 123},
            target_kind="text", field_label="故事主线梗概", current_value="旧梗概",
            current_object=None, instruction="删掉分身", spec=spec, allow_offline_fallback=False,
        )
        self.assertEqual(txt_bad, "", "在线模式解析不到有效正文时不得静默退回假模板")
        self.assertIsNone(obj_bad)

        _, dir_ok = moyu_studio_ext._normalize_refined_field(
            {"direction": {"suggested_title": "诸天：华山杂役练剑成仙", "high_concept": "单身练剑破限", "premise": "在华山后山稳健练剑。"}},
            target_kind="direction", field_label="方向 1", current_value="",
            current_object=norm[0], instruction="删掉分身", spec=spec, allow_offline_fallback=False,
        )
        self.assertIsInstance(dir_ok, dict)
        self.assertEqual(dir_ok["suggested_title"], "诸天：华山杂役练剑成仙")

    def test_v53_p0_p1_p2_real_ai_transparency_and_inheritance(self):
        """v53 全套 P0/P1/P2 端到端回归：跨书模型共享继承、禁静默降级、统一 ai_run 入账、章节记忆与多章抽卡真走 AI、协议参数清洗、存为默认提示词与活账本多任务保护。"""
        from backend import moyu_model_connections, moyu_settings

        # 搭建一个可控的本地 OpenAI Chat/SSE 模拟服务（按模式返回合法/残缺/报错响应）
        mock_state = {"mode": "ok", "calls": []}

        class MockOpenAIHandler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                payload = json.loads(raw)
                mock_state["calls"].append(payload)
                msgs = payload.get("messages") or []
                full_prompt = "\n".join(str(m.get("content") or "") for m in msgs)
                is_probe = "连接正常" in full_prompt and not payload.get("stream")
                if is_probe:
                    body = json.dumps({
                        "id": "probe-1",
                        "model": payload.get("model"),
                        "choices": [{"index": 0, "message": {"role": "assistant", "content": "连接正常"}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": 12, "completion_tokens": 4, "total_tokens": 16},
                    }, ensure_ascii=False).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return

                mode = mock_state["mode"]
                if mode == "http_500":
                    body = json.dumps({"error": {"message": "upstream_timeout_simulated"}}).encode("utf-8")
                    self.send_response(500)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return

                if mode == "bad_schema":
                    text_out = json.dumps({"unrelated_key": "no_valid_fields"}, ensure_ascii=False)
                elif "world_cards" in full_prompt or "设定库整理官" in full_prompt:
                    text_out = json.dumps({
                        "cards": [
                            {"type": "人物", "name": "沈三爷", "aliases": ["老沈"], "description": "黑市掌柜，手握关外旧盐道线索。"},
                            {"type": "地点", "name": "青瓦盐仓", "aliases": [], "description": "城南废弃盐仓，暗藏密道。"},
                        ]
                    }, ensure_ascii=False)
                elif "世界账本记录官" in full_prompt:
                    text_out = json.dumps({
                        "recap": "谢长生在青瓦盐仓反杀截道死士，夺回半块铁牌。",
                        "hook": "铁牌背面刻着沈三爷的私印，而盐仓外马蹄声骤起。",
                        "next_brief": "谢长生需带着铁牌夜访沈三爷套出背后买主。",
                        "character_states": [{"entity_name": "谢长生", "attribute": "当前位置", "value": "青瓦盐仓", "quote": "踏入盐仓"}],
                        "relationships": [],
                        "timeline_events": [{"title": "盐仓反杀夺牌", "event_time": "第 1 章", "summary": "反杀截道死士并拿到铁牌"}],
                        "foreshadow_updates": [],
                        "new_entities": [],
                    }, ensure_ascii=False)
                elif "三级审稿官" in full_prompt or "毒舌小编" in full_prompt:
                    text_out = json.dumps({
                        "junior_editor": {"summary": "开篇切口利落，但中段对话略显平直。", "issues": []},
                        "chief_editor": {
                            "comment": "冲突推进扎实，收尾钩子过关。",
                            "dimensions": {"opening_hook": 13, "conflict_drive": 21, "character_dialogue": 16, "sensory_deslop": 12, "rhythm_density": 8, "ending_hook": 13},
                            "issues": [],
                        },
                        "executive_editor": {"summary": "83分，准予签发。", "keep_strengths": ["开局压迫感足"], "must_fix_orders": []},
                    }, ensure_ascii=False)
                else:
                    text_out = json.dumps({
                        "directions": [{
                            "suggested_title": "盐道长生：从青瓦盐仓开始苟成大能",
                            "title": "盐仓长生切口",
                            "tag": "诸天慢穿",
                            "high_concept": "靠长生面板在盐仓苟住攒底蕴，熬走江湖豪强。",
                            "core_selling_point": "反差稳健、实利直给。",
                            "premise": "谢长生穿越成青瓦盐仓小管事，靠长生面板日积月累练武破限。",
                            "protagonist": {"name": "谢长生", "identity": "盐仓管事", "personality": "沉稳老六", "desire": "长生逍遥", "flaw": "极度惜命"},
                            "antagonist": {"name": "沈三爷", "identity": "黑市掌柜", "conflict_drive": "抢夺旧盐道"},
                            "golden_finger": {"name": "长生面板", "mechanism": "每日练拳必涨熟练度", "upgrade_path": "凡武入仙", "hard_cost": "需亲手练满每日进度"},
                            "world_rule": "武道分九品，诸界灵气递进。",
                            "location": "青瓦盐仓",
                            "conflict": "抢占盐仓暗道与功法",
                            "hook": "深夜铁牌发烫，露出另一界门缝。",
                            "golden_three_chapters": ["第1章：盐仓亮面板", "第2章：反杀抢铁牌", "第3章：推开界门"],
                            "foreshadowing": "铁牌源自上古盐神遗府。",
                            "chief_editor_score": 88,
                            "chief_editor_verdict": "开局切口干净。",
                        }]
                    }, ensure_ascii=False)

                if payload.get("stream"):
                    chunks = [
                        f"data: {json.dumps({'id': 'cmpl-1', 'model': payload.get('model'), 'choices': [{'index': 0, 'delta': {'content': text_out}, 'finish_reason': None}]}, ensure_ascii=False)}\n\n",
                        f"data: {json.dumps({'id': 'cmpl-1', 'model': payload.get('model'), 'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}], 'usage': {'prompt_tokens': 120, 'completion_tokens': 80, 'total_tokens': 200, 'completion_tokens_details': {'reasoning_tokens': 30}}}, ensure_ascii=False)}\n\n",
                        "data: [DONE]\n\n",
                    ]
                    raw_sse = "".join(chunks).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Content-Length", str(len(raw_sse)))
                    self.end_headers()
                    self.wfile.write(raw_sse)
                else:
                    body = json.dumps({
                        "id": "cmpl-1",
                        "model": payload.get("model"),
                        "choices": [{"index": 0, "message": {"role": "assistant", "content": text_out}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": 120, "completion_tokens": 80, "total_tokens": 200},
                    }, ensure_ascii=False).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

        mock_srv = ThreadingHTTPServer(("127.0.0.1", 0), MockOpenAIHandler)
        mock_srv.daemon_threads = True
        mock_thread = threading.Thread(target=mock_srv.serve_forever, daemon=True)
        mock_thread.start()
        mock_base = f"http://127.0.0.1:{mock_srv.server_port}/v1"

        try:
            # === 1. P0-1: 在默认项目 A 配置已验证模型、角色分工与写作总管，然后新建项目 B 验证跨书共享与安全独立私钥继承 ===
            st_p, probe = self.api("POST", "/api/ai/connections/probe", {
                "name": "主用深思模型",
                "base_url": mock_base,
                "model": "deepseek-v3-pro",
                "api_key": "synthetic-v53-test-credential",
                "api_protocol": "chat_completions",
                "include_usage": True,
            })
            self.assertEqual(st_p, 200, probe)
            st_s, saved_conn = self.api("POST", "/api/ai/connections", {
                "verification_token": probe["verification_token"],
                "name": "主用深思模型",
                "use_as_default": True,
            })
            self.assertEqual(st_s, 200, saved_conn)
            conn_id = saved_conn["connection"]["id"]

            st_rr, _ = self.api("POST", "/api/studio/role-routing", {
                "writer_connection_id": conn_id,
                "editor_connection_id": conn_id,
                "chief_editor_connection_id": conn_id,
                "ai_audit_enabled": True,
                "harshness": "savage",
                "pass_score": 82,
            })
            self.assertEqual(st_rr, 200)
            st_ag, _ = self.api("POST", "/api/agent-chat/settings", {"mode": "library", "connection_id": conn_id})
            self.assertEqual(st_ag, 200)

            st_np, np_res = self.api("POST", "/api/projects", {"title": "新书跨书继承测试", "genre": "诸天无限", "summary": "测试"})
            self.assertEqual(st_np, 201, np_res)
            proj_b = np_res["project"]["id"]
            branch_b = (np_res.get("state") or {}).get("branch_id") or (np_res.get("project") or {}).get("default_branch_id") or ""
            hdr_b = {"X-Moyu-Project": proj_b, **({"X-Moyu-Branch": branch_b} if branch_b else {})}

            st_sum, summary_b = self.api("GET", "/api/studio/model-connections/shared-summary", headers=hdr_b)
            self.assertEqual(st_sum, 200, summary_b)
            self.assertFalse(summary_b["current_project_configured"])
            self.assertTrue(summary_b["has_shared_models"])
            self.assertEqual(summary_b["default_model"], "deepseek-v3-pro")
            self.assertNotIn("synthetic-v53-test-credential", json.dumps(summary_b, ensure_ascii=False))

            st_sync, sync_res = self.api("POST", "/api/studio/model-connections/sync-to-project", {
                "target_project_id": proj_b,
                "overwrite": False,
            }, headers=hdr_b)
            self.assertEqual(st_sync, 200, sync_res)
            self.assertTrue(sync_res["synced"])
            self.assertTrue(sync_res["settings"]["configured"])
            self.assertEqual(sync_res["settings"]["model"], "deepseek-v3-pro")

            # 校验项目 B 拥有独立前缀私钥文件且 _verified 通过，项目 A/B 不共享同一私钥引用
            with server.connect() as db_c:
                sav_a = moyu_settings._saved(db_c, "default-project")
                sav_b = moyu_settings._saved(db_c, proj_b)
                ref_a = sav_a["connections"][0]["_credential_ref"]
                ref_b = sav_b["connections"][0]["_credential_ref"]
                self.assertNotEqual(ref_a, ref_b, "跨书同步必须为目标作品签发独立项目前缀私钥文件")
                self.assertTrue(ref_b.startswith(moyu_settings._project_prefix(db_c, proj_b) + "-"))
                ver_ok, ver_key = moyu_model_connections._verified(db_c, proj_b, sav_b["connections"][0])
                self.assertTrue(ver_ok)
                self.assertEqual(ver_key, "synthetic-v53-test-credential")

            # 再次调用 overwrite=False 应安全跳过
            st_skip, skip_res = self.api("POST", "/api/studio/model-connections/sync-to-project", {
                "target_project_id": proj_b,
                "overwrite": False,
            }, headers=hdr_b)
            self.assertEqual(st_skip, 200)
            self.assertFalse(skip_res["synced"])
            self.assertEqual(len(skip_res["skipped_projects"]), 1)

            # === 2. P0-3 + P2-1: 「存为我的默认」立项提示词自动生效 + 全接口真实调用统一写入 ai_run 与 /api/studio/ai-activity ===
            custom_sys_marker = "【v53作者私房铁律：每套方向必须带青瓦盐仓地标】"
            st_sp, _ = self.api("POST", "/api/studio/conception/save-prompt", {
                "system_prompt": custom_sys_marker,
                "bible_prompt": "详尽规则" * 300,
            }, headers=hdr_b)
            self.assertEqual(st_sp, 200)
            # 验证前缀附加型用户修改不再被误判为内置回退模板
            self.assertTrue(moyu_studio_ext._is_builtin_or_fallback_prompt_text(
                moyu_studio_ext._LEGACY_FALLBACK_PROMPT_SIGNATURES[0]
            ))
            self.assertFalse(moyu_studio_ext._is_builtin_or_fallback_prompt_text(
                moyu_studio_ext._LEGACY_FALLBACK_PROMPT_SIGNATURES[0] + "\n额外要求：主角绝不圣母。"
            ))

            mock_state["mode"] = "ok"
            st_dir, dir_res = self.api("POST", "/api/studio/conception/directions", {
                "title": "",
                "seed_idea": "盐仓长生",
                "spec": {"channel": "male", "platform": "fanqie", "genre": "诸天无限"},
                "custom_prompts": {},
            }, headers=hdr_b)
            self.assertEqual(st_dir, 200, dir_res)
            self.assertEqual(dir_res["source"], "ai")
            self.assertIn(custom_sys_marker, dir_res["compiled_prompt"]["system"], "存为我的默认提示词必须自动生效于后续立项")
            self.assertTrue(dir_res["telemetry"].get("ai_run_id"), "立项调用必须写入 ai_run 并返回 ai_run_id")
            self.assertEqual(dir_res["telemetry"]["prompt_tokens"], 120)
            self.assertEqual(dir_res["telemetry"]["reasoning_tokens"], 30)

            # 编辑部三审也必须走流式、入账 ai_run 并返回 audit_mode + ai_telemetry
            st_ed, ed_res = self.api("POST", "/api/studio/editorial-audit", {
                "text": "夜色压在青瓦盐仓的飞檐上。谢长生握紧铁牌，听见墙外马蹄声由远及近，转身吹熄油灯，反手拔出藏在盐袋里的短刀。门栓咔哒一响，黑衣死士撞门而入，却扑了个空，梁上一道寒光已落到他咽喉半寸前。",
                "task": "continue",
                "use_ai_models": True,
            }, headers=hdr_b)
            self.assertEqual(st_ed, 200, ed_res)
            ed_audit = ed_res.get("audit") or ed_res
            self.assertTrue(ed_audit["ai_powered"])
            self.assertEqual(ed_audit["audit_mode"], "single_model_3roles")
            self.assertGreaterEqual(ed_audit["ai_telemetry"]["calls"], 1)

            st_act, act_res = self.api("GET", "/api/studio/ai-activity?limit=20", headers=hdr_b)
            self.assertEqual(st_act, 200, act_res)
            self.assertGreaterEqual(act_res["today"]["provider_runs"], 2)
            self.assertGreaterEqual(act_res["today"]["reported_tokens"], 400)
            self.assertGreaterEqual(act_res["today"]["reasoning_tokens"], 60)

            st_q, quota_res = self.api("GET", "/api/ai/quota", headers=hdr_b)
            self.assertEqual(st_q, 200, quota_res)
            self.assertGreaterEqual(quota_res["used_runs"], 2, "/api/ai/quota 今日用量必须计入 Studio 真实调用")
            self.assertGreaterEqual(quota_res["used_tokens"], 400)

            # === 3. P0-2: 模型返回缺字段/残缺 JSON 时严禁静默返回离线样板标 source=ai ===
            mock_state["mode"] = "bad_schema"
            for ep, payload in (
                ("/api/studio/conception/chapters", {"mode": "opening", "count": 2, "spec": {"platform": "fanqie", "genre": "诸天无限"}}),
                ("/api/studio/conception/foundation", {"title": "测试", "spec": {"platform": "fanqie", "genre": "诸天无限"}}),
                ("/api/studio/conception/outline", {"title": "测试", "foundation": {"title": "测试"}, "spec": {"platform": "fanqie", "genre": "诸天无限"}}),
                ("/api/studio/conception/refine-field", {"stage": "foundation", "target_kind": "character", "field_key": "char.0", "field_label": "主角", "current_object": {"role": "主角", "name": "谢长生", "identity": "管事", "desire": "长生", "flaw": "惜命"}, "instruction": "改酷一点", "spec": {"platform": "fanqie", "genre": "诸天无限"}}),
            ):
                bad_st, bad_body = self.api("POST", ep, payload, headers=hdr_b)
                self.assertEqual(bad_st, 400, f"{ep} 返回残缺 JSON 时必须报错中止，不得静默伪装 source=ai: {bad_body!r}")

            # 局部对象微调未改字段必须保留原始 current_object，严禁混入「已按意见微调」模板
            _, ref_obj_clean = moyu_studio_ext._normalize_refined_field(
                {"refined_object": {"name": "谢长庚"}},
                target_kind="character", field_label="主角", current_value="",
                current_object={"role": "主角", "name": "谢长生", "identity": "青瓦盐仓管事", "desire": "长生证道", "flaw": "极度惜命"},
                instruction="把名字改沉稳", spec={"platform": "fanqie", "genre": "诸天无限"},
                allow_offline_fallback=False,
            )
            self.assertEqual(ref_obj_clean["name"], "谢长庚")
            self.assertEqual(ref_obj_clean["identity"], "青瓦盐仓管事")
            self.assertNotIn("已按意见微调", json.dumps(ref_obj_clean, ensure_ascii=False))

            # 上游 500 时 refresh-trends / editorial-audit / chapter-auto-digest 均必须透明标出 degraded + ai_error/ai_fallback_note
            mock_state["mode"] = "http_500"
            st_tr, tr_res = self.api("POST", "/api/studio/conception/refresh-trends", {
                "channel": "male", "platform": "fanqie", "genre": "诸天无限",
            }, headers=hdr_b)
            self.assertEqual(st_tr, 200, tr_res)
            self.assertTrue(tr_res["degraded"])
            self.assertTrue(bool(tr_res["ai_error"]))

            st_ed_fail, ed_fail = self.api("POST", "/api/studio/editorial-audit", {
                "text": "夜色压在青瓦盐仓的飞檐上，谢长生握紧铁牌听着马蹄声缓缓逼近，冷静地把油灯吹灭并退至梁后伏击。",
                "task": "continue", "use_ai_models": True,
            }, headers=hdr_b)
            self.assertEqual(st_ed_fail, 200, ed_fail)
            ed_fail_audit = ed_fail.get("audit") or ed_fail
            self.assertFalse(ed_fail_audit["ai_powered"])
            self.assertTrue(ed_fail_audit["ai_degraded"])
            self.assertEqual(ed_fail_audit["audit_mode"], "local_rules")
            self.assertTrue(bool(ed_fail_audit.get("ai_fallback_note")))

            # === 4. P1-1: 章节记忆沉淀与多章 AI 抽卡真走 AI 且不吞错 ===
            st_c1, ch1 = self.api("POST", "/api/chapters", {
                "title": "第1章 青瓦盐仓",
                "body": "谢长生提着油灯走进青瓦盐仓，迎面撞上黑市掌柜沈三爷派来的死士。两人交手三招，谢长生借着长生面板练满的基础刀法逼退对手，顺手夺下半块刻着沈家私印的铁牌。墙外忽起急促马蹄声，他吹熄油灯翻上房梁，决定连夜潜往城南黑市查明幕后买主。",
            }, headers=hdr_b)
            self.assertIn(st_c1, (200, 201), ch1)
            cid1 = (ch1.get("chapter") or {}).get("id") or ch1.get("id") or (ch1.get("state") or {}).get("chapters", [{}])[-1].get("id")
            self.assertTrue(bool(cid1), ch1)

            # 失败时不吞错
            st_dig_err, dig_err = self.api("POST", "/api/studio/chapter-auto-digest", {
                "chapter_id": cid1, "use_ai": True,
            }, headers=hdr_b)
            self.assertEqual(st_dig_err, 200, dig_err)
            self.assertTrue(dig_err["degraded"])
            self.assertTrue(bool(dig_err["ai_error"]))

            # 恢复正常后真走 AI + 多章 AI 抽卡
            mock_state["mode"] = "ok"
            st_dig_ok, dig_ok = self.api("POST", "/api/studio/chapter-auto-digest", {
                "chapter_id": cid1, "use_ai": True,
            }, headers=hdr_b)
            self.assertEqual(st_dig_ok, 200, dig_ok)
            self.assertEqual(dig_ok["source"], "ai")
            self.assertEqual(dig_ok["model_used"], "deepseek-v3-pro")
            self.assertIn("青瓦盐仓", dig_ok["digest"]["recap"])

            st_ex, ex_res = self.api("POST", "/api/studio/batch-extract-cards", {
                "chapter_ids": [cid1],
            }, headers=hdr_b)
            self.assertEqual(st_ex, 200, ex_res)
            self.assertEqual(ex_res["source"], "ai")
            self.assertEqual(ex_res["chapters_analyzed"], 1)
            card_names = [c["name"] for c in ex_res["cards"]]
            self.assertIn("沈三爷", card_names)
            self.assertIn("青瓦盐仓", card_names)

            # === 5. P1-4: 跨协议参数清洗与用户温度尊重 ===
            san_resp, p_resp = moyu_studio_ext._sanitize_studio_runtime_cfg(
                {"api_protocol": "responses", "model": "gpt-5", "parameters": {"thinking": {"type": "enabled"}, "seed": 42, "temperature": 0.45}},
                task="outline", default_temperature=0.72,
            )
            self.assertNotIn("thinking", san_resp["parameters"])
            self.assertNotIn("seed", san_resp["parameters"])
            self.assertEqual(san_resp["parameters"]["temperature"], 0.45)
            self.assertEqual(p_resp, {}, "用户已配置温度时不得被硬编码温度覆盖")

            san_anth, _ = moyu_studio_ext._sanitize_studio_runtime_cfg(
                {"api_protocol": "anthropic_messages", "model": "claude-sonnet-4-5", "parameters": {"thinking": {"type": "enabled"}, "reasoning_effort": "high", "temperature": 1.6}},
                task="brainstorm", default_temperature=0.72,
            )
            self.assertNotIn("thinking", san_anth["parameters"])
            self.assertNotIn("reasoning_effort", san_anth["parameters"])
            self.assertLessEqual(san_anth["parameters"]["temperature"], 1.0)

            # === 6. P2-2: 全书活账本扩展至 outline/scene/brainstorm + prompt-preview 自动附带遵从指令 ===
            st_wl, _ = self.api("POST", "/api/studio/world-ledger/commit", {
                "chapter_id": cid1,
                "digest": {"recap": "谢长生夺得半块铁牌"},
                "timeline_events": [{"title": "盐仓夺牌", "event_time": "第1章", "summary": "击退死士"}],
                "foreshadow_updates": [{"plot_text": "铁牌背面刻着沈三爷私印", "action": "setup", "note": "待追查"}],
            }, headers=hdr_b)
            self.assertEqual(st_wl, 200)
            st_pp, pp_res = self.api("POST", "/api/ai/prompt-preview", {
                "task": "outline", "chapter_id": cid1, "instruction": "规划第2章",
            }, headers=hdr_b)
            self.assertEqual(st_pp, 200, pp_res)
            pp_blob = json.dumps(pp_res, ensure_ascii=False)
            self.assertIn("story_bible_snapshot", pp_blob, "outline 任务必须挂载全书活账本 story_bible_snapshot")
            self.assertIn("全书活账本强制遵从", pp_blob, "存在活账本时必须在系统指令中要求模型严格遵从")
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()
            mock_thread.join(timeout=3)

    def test_v54_ai_trace_live_thinking_stream_and_scope_isolation(self):
        """v54 回归：AI 运行过程与真实思考流（reasoning_content + 内联 <think> + 直出模式 + 密钥脱敏 + 跨作品隔离 + SSE）。"""
        import time
        import urllib.request as _ureq
        from backend import moyu_provider, moyu_trace

        mode_box = {"mode": "reasoning_sse"}
        secret_key = "sk-v54-super-secret-trace-key-99999"

        class MockTraceProvider(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                _ = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                cur_mode = mode_box["mode"]
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.end_headers()
                if cur_mode == "reasoning_sse":
                    frames = [
                        {"id": "t1", "model": "deepseek-reasoner-v54", "choices": [{"delta": {"role": "assistant", "reasoning_content": f"先梳理渡口伏笔，密钥绝不能泄露({secret_key})。"}}]},
                        {"id": "t1", "model": "deepseek-reasoner-v54", "choices": [{"delta": {"reasoning_content": "接着安排林岚亮出铜钥匙反制。"}}]},
                        {"id": "t1", "model": "deepseek-reasoner-v54", "choices": [{"delta": {"content": "林岚反手扣住门环，"}}]},
                        {"id": "t1", "model": "deepseek-reasoner-v54", "choices": [{"delta": {"content": "铜钥匙在灯影下泛着冷光。"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 120, "completion_tokens": 45, "total_tokens": 165, "completion_tokens_details": {"reasoning_tokens": 28}}},
                    ]
                elif cur_mode == "inline_think":
                    frames = [
                        {"id": "t2", "model": "inline-think-v54", "choices": [{"delta": {"role": "assistant", "content": "<think>先盘点主角动机和本场冲突。</think>"}}]},
                        {"id": "t2", "model": "inline-think-v54", "choices": [{"delta": {"content": "夜雨落满青石阶。"}, "finish_reason": "stop"}]},
                    ]
                else:
                    frames = [
                        {"id": "t3", "model": "direct-fast-v54", "choices": [{"delta": {"role": "assistant", "content": "直出模式直接成稿。"}, "finish_reason": "stop"}]},
                    ]
                for frame in frames:
                    self.wfile.write(("data: " + json.dumps(frame, ensure_ascii=False) + "\n\n").encode("utf-8"))
                    self.wfile.flush()
                    time.sleep(0.02)
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        mock_srv = ThreadingHTTPServer(("127.0.0.1", 0), MockTraceProvider)
        mock_port = mock_srv.server_address[1]
        mock_thread = threading.Thread(target=mock_srv.serve_forever, daemon=True)
        mock_thread.start()
        try:
            proj_a = "default-project"
            st_pb, res_pb = self.api("POST", "/api/projects", {"title": "v54思考隔离对比书"})
            self.assertEqual(st_pb, 201, res_pb)
            proj_b = res_pb["project"]["id"]
            moyu_trace.TRACE_HUB.clear_scope(proj_a, "main")
            moyu_trace.TRACE_HUB.clear_scope(proj_b, "main")

            # 1. 打开 SSE 流监听 proj_a
            sse_events: list[tuple[str, dict]] = []
            sse_ready = threading.Event()
            sse_stop = threading.Event()

            def _read_sse():
                req = _ureq.Request(f"{self.base}/api/studio/ai-trace/stream?project_id={proj_a}&branch_id=main")
                with _ureq.urlopen(req, timeout=10) as resp:
                    cur_ev = ""
                    for raw_line in resp:
                        if sse_stop.is_set():
                            break
                        line = raw_line.decode("utf-8", errors="ignore").strip()
                        if line.startswith("event:"):
                            cur_ev = line.split(":", 1)[1].strip()
                        elif line.startswith("data:"):
                            payload = json.loads(line.split(":", 1)[1].strip() or "{}")
                            sse_events.append((cur_ev, payload))
                            if cur_ev == "snapshot":
                                sse_ready.set()
                            if cur_ev == "trace" and payload.get("status") == "success" and payload.get("thinking_mode") == "streaming":
                                break

            sse_thread = threading.Thread(target=_read_sse, daemon=True)
            sse_thread.start()
            self.assertTrue(sse_ready.wait(timeout=5), "SSE 通道应在 5 秒内推送初始 snapshot")

            # 2. 触发原生 reasoning_content 流式调用（带 <manuscript> 资料摘要与敏感密钥）
            cfg = {"base_url": f"http://127.0.0.1:{mock_port}/v1", "model": "deepseek-reasoner-v54", "api_key": secret_key}
            manuscript_payload = json.dumps({
                "current_chapter": {"title": "第1章 渡口夜雨"},
                "records": [{"name": "林岚"}, {"name": "守灯人"}],
                "story_bible_snapshot": "核心伏笔：铜钥匙",
            }, ensure_ascii=False)
            with moyu_trace.trace_meta(project_id=proj_a, branch_id="main", title="续写正文", role_label="AI 作家", channel="studio"):
                res_1 = moyu_provider.call_chat_completion(
                    cfg,
                    [
                        {"role": "system", "content": "你是长篇小说主笔。"},
                        {"role": "user", "content": f"<manuscript>\n{manuscript_payload}\n</manuscript>\n继续写。"},
                    ],
                    task="continue",
                    stream=True,
                )
            sse_thread.join(timeout=5)
            sse_stop.set()

            # 严守隔离红线：思考文字绝不混入正文
            self.assertEqual(res_1["text"], "林岚反手扣住门环，铜钥匙在灯影下泛着冷光。")
            self.assertNotIn("先梳理渡口伏笔", res_1["text"])

            # SSE 必须收到实时 trace 推送
            trace_pushes = [p for ev, p in sse_events if ev == "trace"]
            self.assertTrue(len(trace_pushes) >= 2, f"应收到多条实时轨迹推送: {sse_events!r}")
            final_push = trace_pushes[-1]
            self.assertEqual(final_push["status"], "success")
            self.assertEqual(final_push["thinking_mode"], "streaming")
            self.assertIn("先梳理渡口伏笔", final_push["thinking_text"])
            self.assertIn("林岚亮出铜钥匙反制", final_push["thinking_text"])
            self.assertNotIn(secret_key, final_push["thinking_text"], "思考文本中的 API 密钥必须脱敏")
            self.assertIn("[REDACTED]", final_push["thinking_text"])
            self.assertTrue(any("渡口夜雨" in item for item in final_push["context_summary"]))
            self.assertEqual(final_push["reasoning_tokens"], 28)

            # 3. 测试内联 <think>...</think> 流式拆分
            mode_box["mode"] = "inline_think"
            with moyu_trace.trace_meta(project_id=proj_a, branch_id="main", title="开书方向", channel="studio"):
                _ = moyu_provider.call_chat_completion(
                    {**cfg, "model": "inline-think-v54"},
                    [{"role": "user", "content": "给三个故事方向"}],
                    task="outline",
                    stream=True,
                )

            # 4. 测试直出模型（无思考过程）诚实标记 direct
            mode_box["mode"] = "direct"
            with moyu_trace.trace_meta(project_id=proj_a, branch_id="main", title="灵感助手回复", channel="chat"):
                _ = moyu_provider.call_chat_completion(
                    {**cfg, "model": "direct-fast-v54"},
                    [{"role": "user", "content": "直出测试"}],
                    task="assistant_chat",
                    stream=True,
                )

            # 4b. 测试关闭思考时遇到意外 reasoning_content 必须严格屏蔽，不落入 thinking_text
            mode_box["mode"] = "reasoning_sse"
            with moyu_trace.trace_meta(project_id=proj_a, branch_id="main", title="关闭思考安全检验", channel="studio"):
                _ = moyu_provider.call_chat_completion(
                    {**cfg, "model": "disabled-think-v54", "parameters": {"thinking": {"type": "disabled"}}},
                    [{"role": "user", "content": "关闭思考时不能保存意外思考文本"}],
                    task="continue",
                    stream=True,
                )

            # 5. 查询 recent 并验证跨作品严格隔离
            st_a, rec_a = self.api("GET", f"/api/studio/ai-trace/recent?project_id={proj_a}&branch_id=main")
            self.assertEqual(st_a, 200)
            self.assertEqual(len(rec_a["traces"]), 4)
            by_model = {item["model"]: item for item in rec_a["traces"]}
            self.assertEqual(by_model["inline-think-v54"]["thinking_mode"], "inline_tag")
            self.assertIn("先盘点主角动机", by_model["inline-think-v54"]["thinking_text"])
            self.assertEqual(by_model["inline-think-v54"]["output_chars"], len("夜雨落满青石阶。"))
            self.assertEqual(by_model["direct-fast-v54"]["thinking_mode"], "direct")
            self.assertEqual(by_model["direct-fast-v54"]["thinking_text"], "")
            self.assertEqual(by_model["direct-fast-v54"]["channel"], "chat")
            self.assertEqual(by_model["disabled-think-v54"]["thinking_mode"], "disabled")
            self.assertEqual(by_model["disabled-think-v54"]["thinking_text"], "", "关闭思考时绝不能保存或公开意外思考原文")
            self.assertEqual(by_model["disabled-think-v54"]["thinking_chars"], 0)

            st_b, rec_b = self.api("GET", f"/api/studio/ai-trace/recent?project_id={proj_b}&branch_id=main")
            self.assertEqual(st_b, 200)
            self.assertEqual(rec_b["traces"], [], "不同作品的 AI 思考轨迹必须严格隔离")

            # 6. 清空已完成实况
            st_clr, clr_res = self.api("POST", "/api/studio/ai-trace/clear", {}, headers={"X-Moyu-Project": proj_a, "X-Moyu-Branch": "main"})
            self.assertEqual(st_clr, 200, clr_res)
            st_a2, rec_a2 = self.api("GET", f"/api/studio/ai-trace/recent?project_id={proj_a}&branch_id=main")
            self.assertEqual(st_a2, 200)
            self.assertEqual(rec_a2["traces"], [])
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()
            mock_thread.join(timeout=3)

    def test_v84_partner_stream_turn_idempotent_replay_and_full_lifecycle(self):
        """v84 回归：/api/studio/partner/stream-turn 真 HTTP SSE 对话、重复 request_id 幂等回放、真 AI 工具提案、审稿上下文读取与会话管理。"""
        import urllib.request as _ureq
        from backend import moyu_studio_partner

        def _post_sse(path: str, payload: dict, headers: dict | None = None) -> tuple[int, list[tuple[str, dict]]]:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            req_headers = {"Content-Type": "application/json", **(headers or {})}
            req = _ureq.Request(self.base + path, data=raw, method="POST", headers=req_headers)
            events: list[tuple[str, dict]] = []
            with _ureq.urlopen(req, timeout=15) as resp:
                status_code = resp.status
                cur_ev = ""
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="ignore").strip()
                    if not line or line.startswith(":"):
                        continue
                    if line.startswith("event:"):
                        cur_ev = line.split(":", 1)[1].strip()
                    elif line.startswith("data:"):
                        data_obj = json.loads(line.split(":", 1)[1].strip() or "{}")
                        events.append((cur_ev, data_obj))
            return status_code, events

        st_s, state = self.api("GET", "/api/state")
        self.assertEqual(st_s, 200)
        pid = state["project"]["id"]
        bid = state.get("branch_id") or "main"
        ch0 = state["chapters"][0]
        ch_id = ch0["id"]

        # 0. 验证 _read_latest_review_for_chapter 能正常读取 app_story_review.payload_json（不再报 no such column: status/result_json）
        with server.connect() as conn:
            now_iso = server.now()
            conn.execute(
                "INSERT INTO app_story_review("
                "id, project_id, branch_id, chapter_id, source_revision_id, chapter_hash, run_id, review_key, payload_json, created_at, updated_at"
                ") VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    "rev_v84_1", pid, bid, ch_id, ch0.get("revision_id") or "rev_0",
                    "hash_v84", None, "rk_v84_1",
                    json.dumps({"summary": "开篇气氛紧凑，建议加重主角反击力度。", "score": 82}, ensure_ascii=False),
                    now_iso, now_iso,
                ),
            )
            conn.commit()
            loaded_rev = moyu_studio_partner._read_latest_review_for_chapter(conn, pid, bid, ch_id)
            self.assertIsNotNone(loaded_rev)
            self.assertEqual(loaded_rev["source"], "story_review")
            self.assertEqual(loaded_rev["data"]["score"], 82)

        # 1. 离线模式真实 HTTP SSE 首轮对话（确保不出现 event: error / no such column: reply_text）
        req_id = "req_v84_idem_001"
        st1, ev1 = _post_sse("/api/studio/partner/stream-turn", {
            "content": "帮我梳理这一章主角的核心冲突和下一步行动",
            "chapter_id": ch_id,
            "request_id": req_id,
            "force_offline": True,
        })
        self.assertEqual(st1, 200)
        ev1_names = [name for name, _ in ev1]
        self.assertNotIn("error", ev1_names, f"首轮对话不应返回 error 事件: {ev1!r}")
        self.assertIn("session", ev1_names)
        self.assertIn("meta", ev1_names)
        self.assertIn("done", ev1_names)
        done1 = next(data for name, data in ev1 if name == "done")
        session_id = done1["session_id"]
        turn_id_1 = done1["turn_id"]
        self.assertTrue(bool(session_id))
        self.assertTrue(bool(done1.get("reply")))
        self.assertEqual(done1["source"], "offline")

        # 2. 相同 session_id + request_id 幂等重放（专门锁定 reply 字段读取，防止 reply_text 回归）
        st2, ev2 = _post_sse("/api/studio/partner/stream-turn", {
            "session_id": session_id,
            "content": "帮我梳理这一章主角的核心冲突和下一步行动",
            "chapter_id": ch_id,
            "request_id": req_id,
            "force_offline": True,
        })
        self.assertEqual(st2, 200)
        ev2_names = [name for name, _ in ev2]
        self.assertNotIn("error", ev2_names, f"幂等重放不应返回 error 事件: {ev2!r}")
        self.assertIn("done", ev2_names)
        done2 = next(data for name, data in ev2 if name == "done")
        self.assertEqual(done2["source"], "idempotent_replay")
        self.assertEqual(done2["turn_id"], turn_id_1)
        self.assertEqual(done2["reply"], done1["reply"])

        # 3. 真实流式 AI 模型多步工具提案 + 确认写入 + 幂等重复确认
        class FakePartnerStreamProvider(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                req_obj = json.loads(raw or b"{}")
                if not req_obj.get("stream"):
                    body = json.dumps({
                        "id": "probe-v84",
                        "object": "chat.completion",
                        "model": str(req_obj.get("model") or "partner-v84"),
                        "choices": [{"index": 0, "message": {"role": "assistant", "content": "连接正常"}, "finish_reason": "stop"}],
                        "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7},
                    }, ensure_ascii=False).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.end_headers()
                tool_block = (
                    "<tool_call>"
                    + json.dumps({
                        "name": "propose_record_patch",
                        "arguments": {
                            "mode": "create",
                            "type": "人物",
                            "name": "白鸦客",
                            "summary": "新增关键线人白鸦客档案",
                            "description": "常驻码头茶楼的情报贩子，手握半枚铜符。",
                        },
                    }, ensure_ascii=False)
                    + "</tool_call>"
                )
                frames = [
                    {"id": "p1", "model": "partner-v84", "choices": [{"delta": {"role": "assistant", "reasoning_content": "先检查主角当前困局，补充一名掌握铜符线索的情报人物。"}}]},
                    {"id": "p1", "model": "partner-v84", "choices": [{"delta": {"content": "建议在渡口线加入情报贩子「白鸦客」，推动线索落地。"}}]},
                    {"id": "p1", "model": "partner-v84", "choices": [{"delta": {"content": tool_block}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 80, "completion_tokens": 50, "total_tokens": 130}},
                ]
                for frame in frames:
                    self.wfile.write(("data: " + json.dumps(frame, ensure_ascii=False) + "\n\n").encode("utf-8"))
                    self.wfile.flush()
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        mock_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakePartnerStreamProvider)
        mock_srv.daemon_threads = True
        mock_thread = threading.Thread(target=mock_srv.serve_forever, daemon=True)
        mock_thread.start()
        try:
            mock_base = f"http://127.0.0.1:{mock_srv.server_port}/v1"
            st_p, probe = self.api("POST", "/api/ai/connections/probe", {
                "name": "v84 搭档实测连接",
                "base_url": mock_base,
                "model": "partner-v84",
                "api_key": "sk-v84-partner-test",
            })
            self.assertEqual(st_p, 200, probe)
            self.assertTrue(probe.get("probe", {}).get("success"), probe)
            st_c, conn_res = self.api("POST", "/api/ai/connections", {
                "verification_token": probe["verification_token"],
                "name": "v84 搭档实测连接",
            })
            self.assertEqual(st_c, 200, conn_res)
            conn_id = str(conn_res["connection"]["id"])

            req_ai = "req_v84_ai_001"
            st_ai, ev_ai = _post_sse("/api/studio/partner/stream-turn", {
                "session_id": session_id,
                "content": "帮我加一个掌握线索的情报人物",
                "chapter_id": ch_id,
                "request_id": req_ai,
                "model_connection_id": conn_id,
                "thinking_enabled": True,
            })
            self.assertEqual(st_ai, 200)
            ev_ai_names = [name for name, _ in ev_ai]
            self.assertNotIn("error", ev_ai_names, f"真实流式对话报错: {ev_ai!r}")
            self.assertIn("reasoning", ev_ai_names)
            self.assertIn("token", ev_ai_names)
            self.assertIn("proposal", ev_ai_names)
            self.assertIn("done", ev_ai_names)
            done_ai = next(data for name, data in ev_ai if name == "done")
            self.assertEqual(done_ai["source"], "ai")
            self.assertIn("白鸦客", done_ai["reply"])
            self.assertTrue(len(done_ai["proposals"]) == 1)
            prop_id = done_ai["proposals"][0]["id"]

            # 真 AI 轮次的幂等重放也必须带回 reasoning / tool_events / proposals
            st_ai_rep, ev_ai_rep = _post_sse("/api/studio/partner/stream-turn", {
                "session_id": session_id,
                "content": "帮我加一个掌握线索的情报人物",
                "chapter_id": ch_id,
                "request_id": req_ai,
                "model_connection_id": conn_id,
            })
            self.assertEqual(st_ai_rep, 200)
            done_ai_rep = next(data for name, data in ev_ai_rep if name == "done")
            self.assertEqual(done_ai_rep["source"], "idempotent_replay")
            self.assertEqual(done_ai_rep["reply"], done_ai["reply"])
            self.assertIn("情报人物", done_ai_rep["reasoning"])
            self.assertEqual(len(done_ai_rep["proposals"]), 1)

            # 4. 查询提案、确认写入、重复确认幂等
            st_ls, ls_res = self.api("GET", f"/api/studio/partner/proposals?session_id={session_id}")
            self.assertEqual(st_ls, 200)
            self.assertTrue(any(p["id"] == prop_id for p in ls_res["proposals"]))

            st_ap1, ap1 = self.api("POST", f"/api/studio/partner/proposals/{prop_id}/apply", {})
            self.assertEqual(st_ap1, 200, ap1)
            self.assertTrue(ap1["ok"])
            st_ap2, ap2 = self.api("POST", f"/api/studio/partner/proposals/{prop_id}/apply", {})
            self.assertEqual(st_ap2, 200, ap2)
            self.assertTrue(ap2.get("already_applied"))

            # 5. 一键定稿（离线）、会话重命名、单轮删除、会话删除
            st_fin, fin_res = self.api("POST", "/api/studio/partner/finalize", {
                "session_id": session_id,
                "focus": {"kind": "book_master"},
                "chapter_id": ch_id,
                "force_offline": True,
            })
            self.assertEqual(st_fin, 200, fin_res)
            self.assertTrue(fin_res["ok"])

            st_rn, rn_res = self.api("POST", f"/api/studio/partner/sessions/{session_id}/rename", {"title": "v84重命名会话"})
            self.assertEqual(st_rn, 200, rn_res)
            self.assertEqual(rn_res["session"]["title"], "v84重命名会话")

            st_dt, dt_res = self.api("DELETE", f"/api/studio/partner/turns/{turn_id_1}")
            self.assertEqual(st_dt, 200, dt_res)
            self.assertEqual(dt_res["deleted_turn_id"], turn_id_1)

            st_ds, ds_res = self.api("DELETE", f"/api/studio/partner/sessions/{session_id}")
            self.assertEqual(st_ds, 200, ds_res)
            self.assertEqual(ds_res["deleted"], session_id)
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()
            mock_thread.join(timeout=3)

    def test_v84_all_backend_sql_queries_explain_cleanly(self):
        """v84 永久防漏门禁：扫描全仓 backend/*.py 与 server.py 全部静态 SQL，逐条用 SQLite EXPLAIN 校验表名与字段名零拼写错误。"""
        import ast
        import re
        from backend import moyu_studio_outline, moyu_studio_partner

        with server.connect() as conn:
            server.ensure_seed(conn)
            moyu_studio_ext._ensure_studio_db_ready(server, conn)
            moyu_studio_partner.ensure_partner_schema(conn)
            moyu_studio_outline.ensure_outline_schema(conn)
            conn.commit()

            def _extract_sql_literal(node: ast.AST) -> str | None:
                if isinstance(node, ast.Constant) and isinstance(node.value, str):
                    return node.value
                if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
                    left = _extract_sql_literal(node.left)
                    right = _extract_sql_literal(node.right)
                    return left + right if left is not None and right is not None else None
                return None

            checked = 0
            errors: list[tuple[str, int, str, str]] = []
            target_files = sorted(ROOT.joinpath("backend").glob("*.py")) + [ROOT / "server.py"]
            for fpath in target_files:
                tree = ast.parse(fpath.read_text(encoding="utf-8"), filename=str(fpath))
                for node in ast.walk(tree):
                    if (
                        isinstance(node, ast.Call)
                        and isinstance(node.func, ast.Attribute)
                        and node.func.attr in ("execute", "executemany")
                        and node.args
                    ):
                        sql = _extract_sql_literal(node.args[0])
                        if not sql:
                            continue
                        s = sql.strip()
                        if not re.match(r"^(SELECT|INSERT|UPDATE|DELETE|WITH)\b", s, re.I):
                            continue
                        if re.search(r":[a-zA-Z_]", s):
                            continue
                        checked += 1
                        try:
                            conn.execute("EXPLAIN " + s, tuple([None] * s.count("?")))
                        except Exception as exc:
                            errors.append((fpath.name, node.lineno, str(exc), " ".join(s.split())[:160]))

        self.assertGreaterEqual(checked, 700, f"扫描到的后端 SQL 数量异常偏低: {checked}")
        self.assertEqual(errors, [], f"后端存在失效表名或字段名 SQL: {errors!r}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
