"""Local gateway compatibility checks without external credentials or traffic."""
from __future__ import annotations

import io
import http.client
import json
import os
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import ClassVar
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.moyu_provider import (
    ProviderError, list_models, normalize_json_completion, parse_sse_completion,
    prepare_chat_request,
)


SECRET = "synthetic-compatibility-credential"


class ModelsHandler(BaseHTTPRequestHandler):
    paths: ClassVar[list[str]] = []
    authorizations: ClassVar[list[str | None]] = []

    def do_GET(self):
        self.paths.append(self.path)
        self.authorizations.append(self.headers.get("Authorization"))
        attempt = self.paths.count(self.path)
        if self.path.startswith("/retry-budget/"):
            time.sleep(0.15 if attempt == 1 else 0.2)
        if (self.path.startswith("/disconnect/")
                or (self.path.startswith(("/recover/", "/retry-budget/")) and attempt == 1)):
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        if self.path.startswith("/body-disconnect/"):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", "1000")
            self.end_headers()
            self.wfile.write(b'{"data":[')
            self.wfile.flush()
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        if self.path.startswith("/slow-"):
            headers = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n"
            body = b'{"data":[{"id":"fixture"}]}'
            self.close_connection = True
            try:
                if self.path.startswith("/slow-headers/"):
                    for piece in headers:
                        self.wfile.write(bytes([piece]))
                        self.wfile.flush()
                        time.sleep(0.025)
                    self.wfile.write(body)
                else:
                    self.wfile.write(headers)
                    for piece in body:
                        self.wfile.write(bytes([piece]))
                        self.wfile.flush()
                        time.sleep(0.025)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        status, content_type = 200, "application/json"
        if self.path.startswith("/unauthorized/"):
            status, body = 401, {"error": SECRET}
        elif self.path.startswith("/forbidden/"):
            status, body = 403, {"error": SECRET}
        elif self.path.startswith("/rate-limited/"):
            status, body = 429, {"error": SECRET}
        elif self.path.startswith("/redirect/"):
            status, body = 302, {"error": SECRET}
        elif self.path.startswith("/invalid/"):
            body = {"data": [{"id": 123}]}
        elif self.path.startswith("/malformed/"):
            body = {"models": ["fixture"]}
        elif self.path.startswith("/secret/"):
            body = {"data": [{"id": SECRET}]}
        elif self.path.startswith("/html/"):
            content_type, body = "text/html", {"error": SECRET}
        elif self.path.startswith("/empty/"):
            body = {"data": []}
        elif self.path.startswith("/large/"):
            body = {"data": [{"id": str(index)} for index in range(1001)]}
        else:
            body = {"data": [{"id": "Zeta"}, {"id": "alpha"}, {"id": "alpha"}]}
        encoded = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Location", "/should-not-follow/models")
        self.end_headers()
        try:
            self.wfile.write(encoded)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *_args):
        pass


class TLSModelsServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, context):
        self.context = context
        self.connection_attempts = 0
        self.drop_next_handshake = False
        super().__init__(address, ModelsHandler)

    def get_request(self):
        request, address = super().get_request()
        self.connection_attempts += 1
        if self.drop_next_handshake:
            self.drop_next_handshake = False
            request.shutdown(socket.SHUT_RDWR)
            request.close()
            raise ConnectionAbortedError("synthetic TLS handshake interruption")
        return self.context.wrap_socket(request, server_side=True), address


def completion(*, top_model=None, choice_model=None):
    result = {
        "choices": [{"message": {"content": "连接正常"}, "finish_reason": "stop"}],
    }
    if top_model is not None:
        result["model"] = top_model
    if choice_model is not None:
        result["choices"][0]["model"] = choice_model
    return result


class ProviderCompatibilityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.provider = ThreadingHTTPServer(("127.0.0.1", 0), ModelsHandler)
        cls.thread = threading.Thread(target=cls.provider.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.provider.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.provider.shutdown()
        cls.provider.server_close()
        cls.thread.join(timeout=3)

    def setUp(self):
        # 首次断开按路径统计。重复运行时，旧请求不能占用这一轮的首次尝试。
        ModelsHandler.paths.clear()
        ModelsHandler.authorizations.clear()

    def test_base_and_copied_endpoint_use_same_chat_url(self):
        for suffix in ("/v1", "/v1/", "/v1/chat/completions", "/v1/chat/completions/"):
            with self.subTest(suffix=suffix):
                prepared = prepare_chat_request(
                    {"base_url": self.base + suffix, "model": "fixture"},
                    [{"role": "user", "content": "test"}],
                )
                self.assertEqual(prepared["endpoint"], self.base + "/v1/chat/completions")
                self.assertEqual(prepared["path"], "/v1/chat/completions")

    def test_usage_extension_is_opt_in_for_streaming(self):
        for enabled in (False, True):
            config = {"base_url": self.base, "model": "fixture", "include_usage": enabled}
            prepared = prepare_chat_request(config, [{"role": "user", "content": "test"}], stream=True)
            self.assertEqual("stream_options" in prepared["payload"], enabled)
        default = prepare_chat_request(
            {"base_url": self.base, "model": "fixture"},
            [{"role": "user", "content": "test"}], stream=True,
        )
        self.assertNotIn("stream_options", default["payload"])

    def test_output_token_parameter_reaches_exact_payload(self):
        prepared = prepare_chat_request(
            {"base_url": self.base, "model": "fixture", "output_token_parameter": "max_completion_tokens"},
            [{"role": "user", "content": "test"}], max_tokens=512,
        )
        self.assertNotIn("max_tokens", prepared["payload"])
        self.assertEqual(prepared["payload"]["max_completion_tokens"], 512)
        self.assertEqual(prepared["request_audit"]["payload"], prepared["payload"])

    def test_model_is_read_from_top_or_choice_with_missing_kept_unknown(self):
        for top, choice in (("fixture", None), (None, "fixture"), ("fixture", "fixture")):
            with self.subTest(top=top, choice=choice):
                result = normalize_json_completion(completion(top_model=top, choice_model=choice))
                self.assertEqual(result["returned_model"], "fixture")
        self.assertIsNone(normalize_json_completion(completion())["returned_model"])

    def test_model_conflict_and_invalid_values_are_rejected(self):
        for top, choice in (("first", "second"), (False, None), (None, 3), ("bad\nname", None)):
            with self.subTest(top=top, choice=choice):
                with self.assertRaises(ProviderError):
                    normalize_json_completion(completion(top_model=top, choice_model=choice))

    def test_choice_model_is_checked_across_stream_events(self):
        chunks = []
        for model, finish in (("first", None), ("second", "stop")):
            value = {"choices": [{"model": model, "delta": {"content": "text"}, "finish_reason": finish}]}
            chunks.append("data: " + json.dumps(value) + "\n\n")
        with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
            parse_sse_completion(io.BytesIO(("".join(chunks) + "data: [DONE]\n\n").encode()))

    def test_gateway_model_aliases_and_usage_tail_do_not_abort_stream(self):
        # 1. Same model with provider prefix, snapshot suffix, case difference, and :free tag
        chunks = []
        for model, text, finish in (
            ("deepseek/deepseek-v4.1-flash", "第一句", None),
            ("deepseek-v4.1-flash-20260410", "第二句", None),
            ("deepseek-ai/DeepSeek-V4.1-Flash:free", "第三句", "stop"),
        ):
            value = {"model": model, "choices": [{"index": 0, "delta": {"content": text}, "finish_reason": finish}]}
            chunks.append("data: " + json.dumps(value, ensure_ascii=False) + "\n\n")
        chunks.append("data: " + json.dumps({
            "model": "", "choices": [],
            "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
        }) + "\n\n")
        result = parse_sse_completion(io.BytesIO(("".join(chunks) + "data: [DONE]\n\n").encode()))
        self.assertEqual(result["text"], "第一句第二句第三句")
        self.assertTrue(result["safe_to_apply"])
        self.assertGreaterEqual(len(result["protocol_observation"].get("observed_models", [])), 2)

        # 2. Gateway echoes requested_model and resolves once to generic same-family route name
        routed_chunks = [
            "data: " + json.dumps({"model": "deepseek/deepseek-v4.1-flash", "choices": [{"index": 0, "delta": {"content": "前段"}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n",
            "data: " + json.dumps({"model": "deepseek-chat", "choices": [{"index": 0, "delta": {"content": "后段"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n",
            "data: " + json.dumps({"model": "deepseek/deepseek-v4.1-flash", "choices": [{"index": 0, "delta": {"content": ""}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n",
            "data: " + json.dumps({"model": "openrouter-router-billing", "choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 8, "total_tokens": 13}}) + "\n\n",
            "data: [DONE]\n\n",
        ]
        routed = parse_sse_completion(
            io.BytesIO("".join(routed_chunks).encode()),
            requested_model="deepseek/deepseek-v4.1-flash",
        )
        self.assertEqual(routed["text"], "前段后段")
        self.assertEqual(routed["returned_model"], "deepseek-chat")
        self.assertTrue(routed["safe_to_apply"])

        # 3. Real-world legitimate snapshot variants, leading/trailing spaces, and leading empty usage frame
        alias_pairs = (
            ("gemini-2.5-pro", "gemini-2.5-pro-preview-03-25"),
            ("gemini-2.0-flash", "gemini-2.0-flash-001"),
            ("gpt-4o", "gpt-4o-2024-11-20-beta"),
            ("claude-3.7-sonnet:thinking", "claude-3.7-sonnet-thinking"),
            ("qwen2.5-72b", "qwen-2.5-72b"),
            (" gpt-4o ", "gpt-4o"),
        )
        for first, second in alias_pairs:
            with self.subTest(first=first, second=second):
                stream = (
                    "data: " + json.dumps({"model": first, "choices": [{"index": 0, "delta": {"content": "甲"}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
                    + "data: " + json.dumps({"model": second, "choices": [{"index": 0, "delta": {"content": "乙"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                    + "data: [DONE]\n\n"
                )
                parsed = parse_sse_completion(io.BytesIO(stream.encode()), requested_model=first.strip())
                self.assertEqual(parsed["text"], "甲乙")
                self.assertFalse(parsed["returned_model"].startswith(" "))
                self.assertFalse(parsed["returned_model"].endswith(" "))

        lead_usage = (
            "data: " + json.dumps({"model": "openrouter-router-billing", "choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 0, "total_tokens": 5}}) + "\n\n"
            + "data: " + json.dumps({"model": "deepseek-chat", "choices": [{"index": 0, "delta": {"content": "稳"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
            + "data: [DONE]\n\n"
        )
        parsed_lead = parse_sse_completion(io.BytesIO(lead_usage.encode()), requested_model="deepseek-chat")
        self.assertEqual(parsed_lead["returned_model"], "deepseek-chat")
        self.assertEqual(parsed_lead["text"], "稳")
        self.assertNotIn("openrouter-router-billing", parsed_lead["protocol_observation"].get("observed_models", []))

        # 3b. Leading/trailing empty usage: {} / moderation: {} frames must not pollute returned_model
        for empty_field in ("usage", "moderation"):
            for at_start in (True, False):
                with self.subTest(empty_field=empty_field, at_start=at_start):
                    empty_frame = "data: " + json.dumps({"model": "openrouter-router-billing", "choices": [], empty_field: {}}) + "\n\n"
                    body_frame = "data: " + json.dumps({"model": "deepseek-chat", "choices": [{"index": 0, "delta": {"content": "稳"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                    stream_e = (empty_frame + body_frame if at_start else body_frame + empty_frame) + "data: [DONE]\n\n"
                    parsed_e = parse_sse_completion(io.BytesIO(stream_e.encode()), requested_model="deepseek-chat")
                    self.assertEqual(parsed_e["returned_model"], "deepseek-chat")
                    self.assertEqual(parsed_e["text"], "稳")
                    self.assertNotIn("openrouter-router-billing", parsed_e["protocol_observation"].get("observed_models", []))

        # 4. Empty/null model on SSE chunks is ignored instead of failing Go/Python zero-value gateways
        null_model_stream = (
            "data: " + json.dumps({"model": "", "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}]}) + "\n\n"
            + "data: " + json.dumps({"model": "gpt-4o", "choices": [{"index": 0, "delta": {"content": "好"}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
            + "data: " + json.dumps({"model": None, "choices": [{"index": 0, "delta": {"content": "耶"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
            + "data: [DONE]\n\n"
        )
        parsed_null = parse_sse_completion(io.BytesIO(null_model_stream.encode()), requested_model="gpt-4o")
        self.assertEqual(parsed_null["text"], "好耶")
        self.assertEqual(parsed_null["returned_model"], "gpt-4o")

        # 5. Negative tests: genuine switches, tier downgrades, namespaces, fine-tunes, and multi-hop attacks must FAIL
        bad_sequences = (
            ("gpt-4o", ("gpt-4o", "gpt-4o-mini")),
            ("claude-opus-4", ("claude-opus-4", "claude-sonnet-4")),
            ("deepseek-r1", ("deepseek-r1", "deepseek-v3")),
            ("deepseek-r1", ("deepseek-r1", "deepseek-chat")),
            ("gpt-4o", ("gpt-4o", "qwen-turbo")),
            ("gpt-4o", ("qwen-turbo", "gpt-4o")),
            ("gpt-4o", ("gpt-4o", "gpt-4o-2024-11-20", "claude-3-haiku")),
            ("deepseek/deepseek-v4.1-flash", ("deepseek/deepseek-v4.1-flash", "deepseek-chat", "claude-3-haiku")),
            ("deepseek/deepseek-v4.1-flash", ("qwen-max", "gpt-4o")),
            ("qwen2.5:72b", ("qwen2.5:72b", "qwen2.5:7b")),
            ("openai:gpt-4o", ("openai:gpt-4o", "openai:gpt-4o-mini")),
            ("ft:gpt-4o:org:a:1", ("ft:gpt-4o:org:a:1", "ft:gpt-3.5-turbo:org:b:2")),
            ("openai/gpt-4o/latest", ("openai/gpt-4o/latest", "anthropic/claude-opus-4/latest")),
            ("ep-20250218", ("ep-20250218", "ep-20250301")),
            ("ark-ep-20250218", ("ark-ep-20250218", "ark-ep-20250301")),
            ("", ("deepseek", "deepseek-r1", "deepseek-v3")),
            ("qwen:72b", ("qwen:72b", "deepseek:72b")),
            ("qwen:max", ("qwen:max", "glm:max")),
            ("deepseek:r1", ("deepseek:r1", "bedrock:r1")),
            ("deepseek-reasoner", ("deepseek-reasoner", "deepseek-chat")),
            ("deepseek-r2", ("deepseek-r2", "deepseek-chat")),
            ("deepseek-r-1", ("deepseek-r-1", "deepseek-chat")),
            ("deepseek-chat", ("deepseek-chat", "deepseek-reasoner")),
            ("deepseek-v3", ("deepseek-v3", "deepseek-reasoner")),
            ("claude-opus-4", ("claude-opus-4", "claude-chat")),
            ("qwen-max", ("qwen-max", "qwen-chat")),
            ("gemini-2.5-pro", ("gemini-2.5-pro", "gemini-chat")),
            ("claude-3.7-sonnet:thinking", ("claude-3.7-sonnet:thinking", "claude-3.7-sonnet")),
            ("claude-3.7-sonnet:extended", ("claude-3.7-sonnet:extended", "claude-3.7-sonnet")),
            ("gemini-2.5-flash-thinking", ("gemini-2.5-flash-thinking", "gemini-2.5-flash")),
            ("deepseek-v3-fp8", ("deepseek-v3-fp8", "deepseek-v3-int4")),
            ("org/my-model/v1", ("org/my-model/v1", "org/my-model/v2")),
            ("openai/ft:gpt-4o:org:a:free", ("openai/ft:gpt-4o:org:a:free", "openai/ft:gpt-4o:org:a:beta")),
            ("ft:gpt-4o:org:a:1", ("ft:gpt-4o:org:a:1", "openai/ft:gpt-4o:org:a:1-latest")),
            ("ft:gpt-4o:org:a-1:1", ("ft:gpt-4o:org:a-1:1", "ft:gpt-4o:org:a1:1")),
            ("llama-1024", ("llama-1024", "llama-0512")),
        )
        for req_model, seq in bad_sequences:
            with self.subTest(req=req_model, seq=seq):
                raw = "".join(
                    "data: " + json.dumps({"model": m, "choices": [{"index": 0, "delta": {"content": "字"}, "finish_reason": "stop" if i == len(seq) - 1 else None}]}, ensure_ascii=False) + "\n\n"
                    for i, m in enumerate(seq)
                ) + "data: [DONE]\n\n"
                with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
                    parse_sse_completion(io.BytesIO(raw.encode()), requested_model=req_model)

        # 6. Non-stream Chat JSON top vs choice conflict with requested_model must still fail
        with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
            normalize_json_completion(
                completion(top_model="gpt-4o", choice_model="gpt-4o-mini"),
                requested_model="gpt-4o",
            )

        # 7. Anthropic Messages SSE must reject model switches on duplicate message_start or message_delta
        anth_dup_start = (
            "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_1", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
            + "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_1", "model": "claude-3-haiku", "usage": {"input_tokens": 5}}}) + "\n\n"
            + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        )
        with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
            parse_sse_completion(
                io.BytesIO(anth_dup_start.encode()),
                api_protocol="anthropic_messages",
                requested_model="claude-opus-4",
            )

        anth_delta_switch = (
            "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_2", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
            + "event: message_delta\ndata: " + json.dumps({"type": "message_delta", "model": "gpt-4o-mini", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 3}}) + "\n\n"
            + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        )
        with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
            parse_sse_completion(
                io.BytesIO(anth_delta_switch.encode()),
                api_protocol="anthropic_messages",
                requested_model="claude-opus-4",
            )

        anth_top_start_switch = (
            "event: message_start\ndata: " + json.dumps({"type": "message_start", "model": "gpt-4o-mini", "message": {"id": "msg_3", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
            + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        )
        with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
            parse_sse_completion(
                io.BytesIO(anth_top_start_switch.encode()),
                api_protocol="anthropic_messages",
                requested_model="claude-opus-4",
            )

        anth_blk_delta_switch = (
            "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_4", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
            + "event: content_block_delta\ndata: " + json.dumps({"type": "content_block_delta", "model": "evil-model", "index": 0, "delta": {"type": "text_delta", "text": "hi"}}) + "\n\n"
            + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        )
        with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
            parse_sse_completion(
                io.BytesIO(anth_blk_delta_switch.encode()),
                api_protocol="anthropic_messages",
                requested_model="claude-opus-4",
            )

        anth_claude_chat_downgrade = (
            "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_5", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
            + "event: content_block_delta\ndata: " + json.dumps({"type": "content_block_delta", "model": "claude-chat", "index": 0, "delta": {"type": "text_delta", "text": "hi"}}) + "\n\n"
            + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        )
        with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
            parse_sse_completion(
                io.BytesIO(anth_claude_chat_downgrade.encode()),
                api_protocol="anthropic_messages",
                requested_model="claude-opus-4",
            )

    def test_v102_canonical_edge_cases_moderation_tail_and_anthropic_block_stop_models(self):
        # 1. ft: 模型精确保留分隔符、大小写归一化后不得折叠 ./_/-- 或剥离尾部连字符，且仅允许标准单前缀
        ft_conflicts = (
            ("ft:gpt-4o:org:a.b", "ft:gpt-4o:org:a-b"),
            ("ft:gpt-4o:org:a_b", "ft:gpt-4o:org:a-b"),
            ("ft:gpt-4o:org:a--b", "ft:gpt-4o:org:a-b"),
            ("ft:gpt-4o:org:a-", "ft:gpt-4o:org:a"),
            ("openai/ft:gpt-4o:org:a/latest", "ft:gpt-4o:org:a"),
            ("ft:gpt-4o:org:a/latest", "ft:gpt-4o:org:a"),
        )
        for first, second in ft_conflicts:
            for pair in ((first, second), (second, first)):
                with self.subTest(ft_pair=pair):
                    stream = (
                        "data: " + json.dumps({"model": pair[0], "choices": [{"index": 0, "delta": {"content": "甲"}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
                        + "data: " + json.dumps({"model": pair[1], "choices": [{"index": 0, "delta": {"content": "乙"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                        + "data: [DONE]\n\n"
                    )
                    with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
                        parse_sse_completion(io.BytesIO(stream.encode()), requested_model=pair[0])

        # 标准单前缀 openai/ft:... 允许与裸 ft:... 对等；网关冒号前缀 ft: 保留原始分隔符
        for gw_ft, bare_ft in (
            ("openai/ft:gpt-4o:org:a", "ft:gpt-4o:org:a"),
            ("openrouter:ft:gpt-4o:org:a.b", "ft:gpt-4o:org:a.b"),
        ):
            with self.subTest(ft_same=(gw_ft, bare_ft)):
                ft_same = (
                    "data: " + json.dumps({"model": gw_ft, "choices": [{"index": 0, "delta": {"content": "稳"}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
                    + "data: " + json.dumps({"model": bare_ft, "choices": [{"index": 0, "delta": {"content": "妥"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                    + "data: [DONE]\n\n"
                )
                self.assertEqual(parse_sse_completion(io.BytesIO(ft_same.encode()), requested_model=bare_ft)["text"], "稳妥")

        for extra_ft_a, extra_ft_b in (
            ("openrouter:ft:gpt-4o:org:a.b", "openrouter:ft:gpt-4o:org:a-b"),
            ("openrouter:ft:gpt-4o:org:a.b", "ft:gpt-4o:org:a-b"),
            ("openai/ft:gpt-4o:org:a/", "ft:gpt-4o:org:a"),
            ("deepseek/ft:gpt-4o:org:a", "ft:gpt-4o:org:a"),
            ("openrouter:ft:gpt-4o:org:a/evil", "evil"),
            ("openrouter:ft:gpt-4o:org:a/latest", "ft:gpt-4o:org:a"),
            ("openrouter:ft:gpt-4o:org:a/v2", "ft:gpt-4o:org:a-v2"),
            ("openrouter:ft:gpt-4o:org:a@20250101", "ft:gpt-4o:org:a"),
            ("openrouter:ft:gpt-4o:org:a@latest", "ft:gpt-4o:org:a"),
        ):
            for pair in ((extra_ft_a, extra_ft_b), (extra_ft_b, extra_ft_a)):
                with self.subTest(ft_extra_conflict=pair):
                    stream = (
                        "data: " + json.dumps({"model": pair[0], "choices": [{"index": 0, "delta": {"content": "甲"}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
                        + "data: " + json.dumps({"model": pair[1], "choices": [{"index": 0, "delta": {"content": "乙"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                        + "data: [DONE]\n\n"
                    )
                    with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
                        parse_sse_completion(io.BytesIO(stream.encode()), requested_model=pair[0])

        # 2. 多段斜杠路径不得丢弃真正模型段，网关冒号泛词/泛词+标签日期不得被误剥
        path_and_colon_conflicts = (
            ("org/model-a/v1/v2", "org/model-b/v1/v2"),
            ("org/model-a/v1/20250101", "org/model-b/v2/20250101"),
            ("org/model-a/v1/chat/v2", "org/model-b/v1/chat/v2"),
            ("org/model-a/v1/20250101-preview", "org/model-b/v2/20250101-beta"),
            ("org/model-a/v1.0-preview/v2.0-beta", "org/model-b/v9.9-alpha/v2.0-beta"),
            ("openrouter:chat", "bedrock:chat"),
            ("openrouter:chat-v2", "bedrock:chat-v2"),
            ("openrouter:chat-latest", "bedrock:chat-latest"),
            ("openrouter:chat-latest", "bedrock:chat-free"),
            ("ark:base", "openrouter:base"),
            ("bedrock:base-v1", "openrouter:base-v1"),
            ("ark:base-latest", "openrouter:base-preview"),
            ("openrouter:model-v2", "bedrock:model-v2"),
            ("ark:r1-0528", "openrouter:r1-0528"),
            ("openrouter:embed-20250101", "bedrock:embed-20250102"),
            ("openrouter:free", "bedrock:free"),
            ("bedrock:v2.5", "openrouter:v2.5"),
            ("openrouter:v2.5-latest", "bedrock:v2.5-beta"),
            ("deepseek-prover-v2", "deepseek-chat"),
            ("deepseek-coder-v2", "deepseek-chat"),
            ("deepseek-prover2", "deepseek-chat"),
            ("deepseek-coder2", "deepseek-chat"),
        )
        for first, second in path_and_colon_conflicts:
            for pair in ((first, second), (second, first)):
                with self.subTest(conflict_pair=pair):
                    stream = (
                        "data: " + json.dumps({"model": pair[0], "choices": [{"index": 0, "delta": {"content": "甲"}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
                        + "data: " + json.dumps({"model": pair[1], "choices": [{"index": 0, "delta": {"content": "乙"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                        + "data: [DONE]\n\n"
                    )
                    with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
                        parse_sse_completion(io.BytesIO(stream.encode()), requested_model=pair[0])

        # 正向对照：真实网关冒号前缀带模型分隔符或数字仍放行
        for first, second in (
            ("openrouter:gpt-4o", "gpt-4o"),
            ("bedrock:claude-3.7-sonnet", "claude-3.7-sonnet"),
            ("openrouter:claude3", "claude3"),
        ):
            with self.subTest(valid_gw_pair=(first, second)):
                stream = (
                    "data: " + json.dumps({"model": first, "choices": [{"index": 0, "delta": {"content": "通"}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
                    + "data: " + json.dumps({"model": second, "choices": [{"index": 0, "delta": {"content": "过"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                    + "data: [DONE]\n\n"
                )
                self.assertEqual(parse_sse_completion(io.BytesIO(stream.encode()), requested_model=second)["text"], "通过")

        # 3. 同模型下 moderation/usage 非 dict 假值不得被当作合法空尾帧
        for bad_val in (False, "", []):
            with self.subTest(bad_moderation=bad_val):
                stream = (
                    "data: " + json.dumps({"model": "gpt-4o", "choices": [{"index": 0, "delta": {"content": "甲"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                    + "data: " + json.dumps({"model": "gpt-4o", "choices": [], "moderation": bad_val}) + "\n\n"
                    + "data: [DONE]\n\n"
                )
                with self.assertRaisesRegex(ProviderError, "没有返回候选"):
                    parse_sse_completion(io.BytesIO(stream.encode()), requested_model="gpt-4o")
        for bad_val in (False, "", []):
            with self.subTest(bad_usage=bad_val):
                stream = (
                    "data: " + json.dumps({"model": "gpt-4o", "choices": [{"index": 0, "delta": {"content": "甲"}, "finish_reason": "stop"}]}, ensure_ascii=False) + "\n\n"
                    + "data: " + json.dumps({"model": "gpt-4o", "choices": [], "usage": bad_val}) + "\n\n"
                    + "data: [DONE]\n\n"
                )
                with self.assertRaisesRegex(ProviderError, "用量记录的类型无效"):
                    parse_sse_completion(io.BytesIO(stream.encode()), requested_model="gpt-4o")

        # 4. Anthropic 非 SSE content[].model 及 SSE 全事件/嵌套 model 冲突拒绝
        with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
            normalize_json_completion(
                {
                    "id": "msg_non_sse_switch",
                    "model": "claude-opus-4",
                    "stop_reason": "end_turn",
                    "content": [{"type": "text", "text": "hi", "model": "gpt-4o-mini"}],
                },
                api_protocol="anthropic_messages",
                requested_model="claude-opus-4",
            )

        anth_streams = (
            (
                "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_6", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
                + "event: content_block_start\ndata: " + json.dumps({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": "hi", "model": "gpt-4o-mini"}}) + "\n\n"
                + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            ),
            (
                "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_7", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
                + "event: message_stop\ndata: " + json.dumps({"type": "message_stop", "model": "gpt-4o-mini"}) + "\n\n"
            ),
            (
                "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_8", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
                + "event: content_block_delta\ndata: " + json.dumps({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "hi", "model": "gpt-4o-mini"}}) + "\n\n"
                + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            ),
            (
                "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_9", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
                + "event: content_block_stop\ndata: " + json.dumps({"type": "content_block_stop", "index": 0, "model": "gpt-4o-mini"}) + "\n\n"
                + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            ),
            (
                "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_10", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
                + "event: message_stop\ndata: " + json.dumps({"type": "message_stop", "message": {"model": "gpt-4o-mini"}}) + "\n\n"
            ),
            (
                "event: message_start\ndata: " + json.dumps({"type": "message_start", "message": {"id": "msg_11", "model": "claude-opus-4", "usage": {"input_tokens": 5}}}) + "\n\n"
                + "event: ping\ndata: " + json.dumps({"type": "ping", "model": "gpt-4o-mini"}) + "\n\n"
                + "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            ),
        )
        for idx_s, anth_stream in enumerate(anth_streams):
            with self.subTest(anth_stream=idx_s):
                with self.assertRaisesRegex(ProviderError, "模型名称发生改变"):
                    parse_sse_completion(
                        io.BytesIO(anth_stream.encode()),
                        api_protocol="anthropic_messages",
                        requested_model="claude-opus-4",
                    )

    def test_models_list_uses_get_and_supports_copied_chat_endpoint(self):
        for suffix in ("/v1", "/v1/chat/completions"):
            result = list_models({"base_url": self.base + suffix, "api_key": SECRET})
            self.assertEqual(result, {"models": ["alpha", "Zeta"], "endpoint": self.base + "/v1/models"})
            self.assertEqual(ModelsHandler.paths[-1], "/v1/models")
            self.assertEqual(ModelsHandler.authorizations[-1], "Bearer " + SECRET)

    def test_empty_models_list_is_a_valid_empty_result(self):
        self.assertEqual(list_models({"base_url": self.base + "/empty"})["models"], [])

    def test_models_errors_do_not_echo_upstream_credentials(self):
        for case in ("unauthorized", "invalid", "malformed", "html", "large"):
            with self.subTest(case=case):
                with self.assertRaises(ProviderError) as raised:
                    list_models({"base_url": self.base + "/" + case, "api_key": SECRET})
                self.assertNotIn(SECRET, str(raised.exception))
        result = list_models({"base_url": self.base + "/secret", "api_key": SECRET})
        self.assertNotIn(SECRET, json.dumps(result))

    def test_models_redirect_does_not_forward_the_authorization(self):
        count = len(ModelsHandler.paths)
        with self.assertRaises(ProviderError):
            list_models({"base_url": self.base + "/redirect", "api_key": SECRET})
        self.assertEqual(ModelsHandler.paths[count:], ["/redirect/models"])

    def test_models_total_deadline_stops_slow_headers_and_detached_body(self):
        for case in ("slow-headers", "slow-body"):
            with self.subTest(case=case):
                started = time.monotonic()
                with self.assertRaises(ProviderError) as raised:
                    list_models({"base_url": self.base + "/" + case,
                                 "connect_timeout": 0.5, "total_timeout": 0.15})
                self.assertEqual(raised.exception.code, "models_timeout")
                self.assertLess(time.monotonic() - started, 0.5)

    def test_models_connection_refusal_is_distinct_and_does_not_leak_credentials(self):
        with socket.socket() as bound:
            bound.bind(("127.0.0.1", 0))
            port = bound.getsockname()[1]
        with self.assertRaises(ProviderError) as raised:
            list_models({"base_url": f"http://127.0.0.1:{port}",
                         "api_key": SECRET, "connect_timeout": 1, "total_timeout": 2})
        self.assertEqual(raised.exception.code, "models_connection_refused")
        self.assertNotIn(SECRET, str(raised.exception))

    def test_models_peer_disconnect_reconnects_at_most_once(self):
        count = len(ModelsHandler.paths)
        with self.assertRaises(ProviderError) as raised:
            list_models({"base_url": self.base + "/disconnect", "api_key": SECRET})
        self.assertEqual(raised.exception.code, "models_connection_reset")
        self.assertNotIn(SECRET, str(raised.exception))
        self.assertEqual(ModelsHandler.paths[count:], ["/disconnect/models"] * 2)

    def test_models_first_disconnect_recovers_with_same_get_and_authorization(self):
        count = len(ModelsHandler.paths)
        result = list_models({"base_url": self.base + "/recover", "api_key": SECRET})
        self.assertEqual(result["models"], ["alpha", "Zeta"])
        self.assertEqual(ModelsHandler.paths[count:], ["/recover/models"] * 2)
        self.assertEqual(ModelsHandler.authorizations[count:], ["Bearer " + SECRET] * 2)

    def test_models_reconnect_keeps_one_total_deadline(self):
        count = len(ModelsHandler.paths)
        started = time.monotonic()
        with self.assertRaises(ProviderError) as raised:
            list_models({"base_url": self.base + "/retry-budget", "api_key": SECRET,
                         "connect_timeout": 1, "total_timeout": 0.25})
        self.assertEqual(raised.exception.code, "models_timeout")
        self.assertLess(time.monotonic() - started, 0.5)
        self.assertEqual(ModelsHandler.paths[count:], ["/retry-budget/models"] * 2)

    def test_models_deadline_wins_before_abort_timer_is_scheduled(self):
        def check_phase(phase):
            with self.subTest(phase=phase):
                clock = {"now": 0.0}

                def connect(_connection):
                    if phase in {"connect", "error"}:
                        clock["now"] = 0.3
                    if phase == "error":
                        raise ConnectionResetError(SECRET)

                def response(_connection):
                    clock["now"] = 0.3
                    return io.BytesIO()

                with patch("backend.moyu_provider.time.monotonic", side_effect=lambda: clock["now"]), patch(
                        "backend.moyu_provider.threading.Timer"), patch(
                        "backend.moyu_provider.http.client.HTTPConnection.connect", connect), patch(
                        "backend.moyu_provider.http.client.HTTPConnection.request") as request, patch(
                        "backend.moyu_provider.http.client.HTTPConnection.getresponse", response):
                    with self.assertRaises(ProviderError) as raised:
                        list_models({"base_url": self.base, "api_key": SECRET,
                                     "connect_timeout": 1, "total_timeout": 0.25})
                self.assertEqual(raised.exception.code, "models_timeout")
                self.assertNotIn(SECRET, str(raised.exception))
                self.assertEqual(request.call_count, 1 if phase == "response" else 0)

        for phase in ("connect", "response", "error"):
            check_phase(phase)

    def test_models_http_errors_and_invalid_body_do_not_reconnect(self):
        for case in ("unauthorized", "forbidden", "rate-limited", "redirect",
                     "invalid", "malformed", "html", "body-disconnect"):
            with self.subTest(case=case):
                count = len(ModelsHandler.paths)
                with self.assertRaises(ProviderError):
                    list_models({"base_url": self.base + "/" + case, "api_key": SECRET})
                self.assertEqual(ModelsHandler.paths[count:], ["/" + case + "/models"])

    def test_models_network_failures_use_safe_specific_messages(self):
        cases = (
            (ssl.SSLCertVerificationError(1, SECRET), "models_certificate_error"),
            (ssl.SSLError(1, SECRET), "models_tls_error"),
            (ssl.SSLEOFError(8, SECRET), "models_tls_error"),
            (socket.gaierror(socket.EAI_NONAME, SECRET), "models_dns_error"),
            (ConnectionRefusedError(111, SECRET), "models_connection_refused"),
            (ConnectionResetError(104, SECRET), "models_connection_reset"),
            (ConnectionAbortedError(103, SECRET), "models_connection_reset"),
            (BrokenPipeError(32, SECRET), "models_connection_reset"),
            (http.client.RemoteDisconnected(SECRET), "models_connection_reset"),
            (TimeoutError(SECRET), "models_timeout"),
            (OSError(SECRET), "models_connection_interrupted"),
            (http.client.BadStatusLine(SECRET), "models_connection_interrupted"),
        )
        for error, expected in cases:
            with self.subTest(error=type(error).__name__), patch(
                    "backend.moyu_provider.http.client.HTTPConnection.connect",
                    side_effect=error) as connect:
                with self.assertRaises(ProviderError) as raised:
                    list_models({"base_url": self.base, "api_key": SECRET})
                self.assertEqual(raised.exception.code, expected)
                self.assertNotIn(SECRET, str(raised.exception))
                self.assertIsNone(raised.exception.http_status)
                self.assertTrue(raised.exception.__suppress_context__)
                self.assertEqual(connect.call_count, 2 if isinstance(
                    error, (ConnectionResetError, ssl.SSLEOFError)) else 1)

    def test_models_tls_context_failure_uses_safe_certificate_message(self):
        with patch("backend.moyu_provider.ssl.create_default_context",
                   side_effect=ssl.SSLCertVerificationError(1, SECRET)):
            with self.assertRaises(ProviderError) as raised:
                list_models({"base_url": "https://localhost", "api_key": SECRET})
        self.assertEqual(raised.exception.code, "models_certificate_error")
        self.assertNotIn(SECRET, str(raised.exception))

    def test_models_plain_http_at_https_address_reports_tls_failure(self):
        with self.assertRaises(ProviderError) as raised:
            list_models({"base_url": self.base.replace("http:", "https:"),
                         "api_key": SECRET, "connect_timeout": 1, "total_timeout": 2})
        self.assertEqual(raised.exception.code, "models_tls_error")
        self.assertNotIn(SECRET, str(raised.exception))

    def test_models_endpoint_rejects_insecure_or_credential_bearing_urls(self):
        for base in ("http://remote.example/v1", "https://user:password@example.com/v1",
                     "https://example.com/v1?key=secret", "https://example.com/v1#fragment",
                     "http://127.0.0.1:0/v1", "https://[invalid]/v1"):
            with self.subTest(base=base):
                with self.assertRaises(ProviderError):
                    list_models({"base_url": base, "api_key": SECRET})


class ModelsTLSCompatibilityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        executable = shutil.which("openssl")
        if executable is None:
            raise unittest.SkipTest("OpenSSL is required to generate an isolated localhost certificate")
        cls.temporary = tempfile.TemporaryDirectory(prefix="moyu-models-tls-")
        cls.addClassCleanup(cls.temporary.cleanup)
        cls.directory = Path(cls.temporary.name)
        cls.certificate = cls.directory / "localhost-cert.pem"
        private_key = cls.directory / "localhost-key.pem"
        configuration = cls.directory / "localhost.cnf"
        configuration.write_text(
            "[req]\nprompt=no\ndistinguished_name=subject\nx509_extensions=extensions\n"
            "[subject]\nCN=localhost\n"
            "[extensions]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n"
            "basicConstraints=critical,CA:TRUE\n"
            "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n",
            encoding="ascii",
        )
        subprocess.run(
            [executable, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
             "-config", str(configuration), "-keyout", str(private_key),
             "-out", str(cls.certificate)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=20,
        )
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(str(cls.certificate), str(private_key))
        cls.provider = TLSModelsServer(("127.0.0.1", 0), context)
        cls.thread = threading.Thread(target=cls.provider.serve_forever, daemon=True)
        cls.thread.start()
        cls.addClassCleanup(cls.stop_server)
        cls.base = f"https://127.0.0.1:{cls.provider.server_port}/v1"
        cls.empty_ca_directory = cls.directory / "empty-ca"
        cls.empty_ca_directory.mkdir()

    @classmethod
    def stop_server(cls):
        cls.provider.shutdown()
        cls.provider.server_close()
        cls.thread.join(timeout=3)

    def test_trusted_local_tls_uses_certificate_and_hostname_verification(self):
        with patch.dict(os.environ, {
            "SSL_CERT_FILE": str(self.certificate),
            "SSL_CERT_DIR": str(self.empty_ca_directory),
        }):
            context = ssl.create_default_context()
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            self.assertTrue(context.check_hostname)
            result = list_models({"base_url": self.base, "api_key": SECRET})
        self.assertEqual(result, {"models": ["alpha", "Zeta"], "endpoint": self.base + "/models"})
        self.assertEqual(ModelsHandler.authorizations[-1], "Bearer " + SECRET)

    def test_untrusted_local_tls_fails_before_sending_credentials(self):
        count = len(ModelsHandler.paths)
        connections = self.provider.connection_attempts
        with patch.dict(os.environ, {
            "SSL_CERT_FILE": str(self.directory / "not-a-trusted-root.pem"),
            "SSL_CERT_DIR": str(self.empty_ca_directory),
        }):
            with self.assertRaises(ProviderError) as raised:
                list_models({"base_url": self.base, "api_key": SECRET})
        self.assertEqual(raised.exception.code, "models_certificate_error")
        self.assertNotIn(SECRET, str(raised.exception))
        self.assertEqual(len(ModelsHandler.paths), count)
        self.assertEqual(self.provider.connection_attempts - connections, 1)

    def test_tls_eof_before_response_reconnects_with_certificate_checks(self):
        connections = self.provider.connection_attempts
        self.provider.drop_next_handshake = True
        with patch.dict(os.environ, {
            "SSL_CERT_FILE": str(self.certificate),
            "SSL_CERT_DIR": str(self.empty_ca_directory),
        }):
            result = list_models({"base_url": self.base, "api_key": SECRET})
        self.assertEqual(result["models"], ["alpha", "Zeta"])
        self.assertEqual(self.provider.connection_attempts - connections, 2)


if __name__ == "__main__":
    unittest.main()
