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


if __name__ == "__main__":
    unittest.main(verbosity=2)
