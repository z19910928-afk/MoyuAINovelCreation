"""Boundary contracts for model transport, local settings and usage display."""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import threading
import unittest
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_agent_chat as chat, moyu_provider as provider
from backend import moyu_settings as settings, moyu_trace as trace, server


def encoded(value):
    return json.dumps(value, ensure_ascii=False).encode("utf-8")


def chunk(tc):
    return {"choices": [{"index": 0, "delta": {"tool_calls": [tc]}}]}


def stream(*events, end=True):
    body = b"".join(b"data: " + encoded(event) + b"\n\n" for event in events)
    return io.BytesIO(body + (b"data: [DONE]\n\n" if end else b""))


def completion(tc):
    return {"choices": [{"finish_reason": "tool_calls", "message": {"tool_calls": [tc]}}]}


MESSAGES = [{"role": "user", "content": "写一段关于小船的故事。"}]
BASE = {"base_url": "http://127.0.0.1", "model": "local-boat"}
TOOLS = [{"name": "search_project", "description": "查找素材", "input_schema": {"type": "object"}}]


class ProviderContracts(unittest.TestCase):
    def test_reply_schema_and_controls(self):
        valid = {"kind": "inspect", "label": "复核", "instruction": "复核这一章"}
        values = {"reply": "   书里有一条小船。\n", "actions": [False, valid, {"bad": True}]}
        self.assertEqual(provider.normalize_chat_reply(encoded(values).decode(), chat.SCHEMA),
                         {"reply": "书里有一条小船。", "actions": [valid]})
        self.assertEqual(provider.normalize_chat_reply(" 纯文字 ", chat.SCHEMA),
                         {"reply": "纯文字", "actions": []})
        for text in ("{}", '{"reply":null}', '{"reply":17}', '{"reply":false}', '{"reply":[]}',
                     '{"reply":"   "}', '{"reply":"x<THINK>y"}', "<analysis>内容", '{"reply":'):
            with self.subTest(text=text):
                with self.assertRaises(provider.ProviderError) as raised:
                    provider.normalize_chat_reply(text, chat.SCHEMA)
                self.assertEqual(raised.exception.code, "invalid_structured_output")

    def test_reply_type_guard_with_relaxed_schema(self):
        schema = {"properties": {"reply": {}, "actions": {"items": {}}}}
        for raw in ('{"reply":false}', '{"reply":4}', '{"reply":null}'):
            with self.subTest(raw=raw), self.assertRaises(provider.ProviderError):
                provider.normalize_chat_reply(raw, schema)
        mixed = provider.normalize_chat_reply('{"reply":"好","actions":[1,null]}', schema)
        self.assertEqual(mixed, {"reply": "好", "actions": []})

    def test_tools_wire_formats_and_history(self):
        name = "search_project"
        args = {"query": "船", "page": 0}
        nested = {"type": "function", "function": {"name": name, "description": "查找素材",
                                                  "parameters": {"type": "object"}}}
        self.assertEqual(provider._normalize_tools([nested]), provider._normalize_tools(TOOLS))
        self.assertEqual(provider._normalize_tools([{"name": name}])[0]["parameters"],
                         {"type": "object", "properties": {}})
        forms = ({"id": "call_a", "function": {"name": name, "arguments": encoded(args).decode()}},
                 {"id": "call_a", "name": name, "arguments": args})
        for tc in forms:
            normalized = provider._normalize_tool_call_entry(tc, 1)
            self.assertEqual(normalized["arguments_dict"], args)
            self.assertEqual(json.loads(normalized["arguments_json"]), args)
            self.assertEqual(normalized["name"], name)
            for protocol in sorted(provider.API_PROTOCOLS):
                with self.subTest(protocol=protocol):
                    messages = [*MESSAGES, {"role": "assistant", "content": "", "tool_calls": [tc]},
                                {"role": "tool", "tool_call_id": "call_a", "content": "找到了。"}]
                    payload = provider.prepare_chat_request(
                        {**BASE, "api_protocol": protocol}, messages, tools=TOOLS)["payload"]
                    wire = payload["input" if protocol == "responses" else "messages"]
                    self.assertIn("call_a", str(wire))
                    self.assertIn("船", str(wire))
                    self.assertIn("查找素材", str(payload["tools"]))

    def test_reject_invalid_tool_contracts_before_dispatch(self):
        for declaration in ({"name": "a", "parameters": False}, {"name": "a", "input_schema": []},
                            {"name": "a", "parameters": ""}, {"name": "a", "description": None},
                            {"name": "a", "type": "function", "function": []}, {"name": 1}):
            with self.subTest(declaration=declaration):
                with self.assertRaises(provider.ProviderError) as raised:
                    provider.prepare_chat_request(BASE, MESSAGES, tools=[declaration])
                self.assertEqual(raised.exception.code, "invalid_request")
        for tc in ({"name": 4}, {"name": "a", "arguments": [1]}, {"name": "a", "arguments": "[]"},
                   {"name": "a", "arguments": '{"a":'}, {"name": "a", "function": 3}):
            with self.subTest(tc=tc):
                with self.assertRaises(provider.ProviderError) as raised:
                    provider._normalize_tool_call_entry(tc, 0)
                self.assertEqual(raised.exception.code, "invalid_request")

    def test_stream_metadata_and_split_arguments(self):
        fragments = [
            chunk({"index": 1, "id": "b"}),
            chunk({"index": 0, "id": "a", "function": {"name": "search_project", "arguments": '{"q":'}}),
            chunk({"index": 1, "function": {"name": "read", "arguments": '{"page":0}'}}),
            chunk({"index": 0, "function": {"arguments": '"灯"}'}}),
            {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
        ]
        result = provider.parse_sse_completion(stream(*fragments))
        self.assertEqual(result["completion_state"], "tool_call")
        self.assertFalse(result["safe_to_apply"])
        calls = result["tool_calls"]
        self.assertEqual([(tc["id"], tc["name"], tc["arguments"]) for tc in calls],
                         [("b", "read", {"page": 0}), ("a", "search_project", {"q": "灯"})])
        partial = provider.parse_sse_completion(stream(*fragments, end=False))
        self.assertFalse(partial["provider_sse_complete"])
        self.assertFalse(partial["safe_to_apply"])

    def test_complete_tool_arguments_keep_objects_and_zero(self):
        args = {"name": "青石", "limit": 0, "new": False}
        for data in (args, encoded(args).decode()):
            tc = {"id": "a", "function": {"name": "search_project", "arguments": data}}
            with self.subTest(data=data):
                result = provider.normalize_json_completion(completion(tc))
                self.assertEqual(result["tool_calls"][0]["arguments"], args)
                self.assertEqual(result["tool_calls"][0]["id"], "a")
                self.assertEqual(result["tool_calls"][0]["name"], "search_project")
                self.assertFalse(result["safe_to_apply"])
                streamed = provider.parse_sse_completion(stream(
                    chunk(tc), {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]}))
                self.assertEqual(streamed["tool_calls"][0]["arguments"], args)

    def test_tool_call_conflict_cannot_retarget_partial_arguments(self):
        first = chunk({"index": 0, "id": "a", "function": {"name": "look", "arguments": '{"id":'}})
        for second in ({"index": 0, "id": "b", "function": {"arguments": '1}'}},
                       {"index": 0, "function": {"name": "replace", "arguments": '1}'}},
                       {"index": False, "function": {"arguments": '1}'}},
                       {"index": -1, "function": {"arguments": '1}'}},
                       {"index": 0, "function": {"arguments": []}},
                       {"index": 0, "function": {"arguments": {"id": 2}}}):
            with self.subTest(second=second):
                with self.assertRaises(provider.ProviderError) as raised:
                    provider.parse_sse_completion(stream(first, chunk(second)))
                self.assertEqual(raised.exception.code, "invalid_response")

    def test_broken_tool_item_does_not_become_normal_prose(self):
        for calls in (["x"], [{"function": "wrong"}], [{"id": 3, "function": {"name": "find"}}],
                      [{"function": {"name": 5}}], {"name": "find"}):
            data = {"choices": [{"finish_reason": "stop", "message": {"content": "回复", "tool_calls": calls}}]}
            with self.subTest(calls=calls):
                with self.assertRaises(provider.ProviderError) as raised:
                    provider.normalize_json_completion(data)
                self.assertEqual(raised.exception.code, "invalid_response")

    def test_tool_metadata_alone_does_not_finish_a_story(self):
        event = chunk({"index": 0, "id": "seen_without_name"})
        final = {"choices": [{"delta": {"content": "不可采用的草稿。"}, "finish_reason": "stop"}]}
        with self.assertRaises(provider.ProviderError):
            provider.parse_sse_completion(stream(event, final))
        partial = provider.parse_sse_completion(stream(event, final, end=False))
        self.assertEqual(partial["completion_state"], "unknown")
        self.assertFalse(partial["safe_to_apply"])

    def test_tool_arguments_must_describe_one_object(self):
        for text in ('[{"limit":1}]', '{"limit":NaN}', '{"limit":Infinity}'):
            tc = {"id": "a", "function": {"name": "search_project", "arguments": text}}
            with self.subTest(text=text):
                result = provider.normalize_json_completion(completion(tc))
                call = result["tool_calls"][0]
                self.assertTrue(call.get("arguments_parse_error"))
                self.assertEqual(call["arguments"], {})
                self.assertFalse(result["safe_to_apply"])

    def test_usage_conservative_bounds(self):
        usage = {"total_tokens": 0, "completion_tokens": 0}
        confirmed = provider.usage_accounting(usage)
        self.assertEqual(confirmed["state"], "reported")
        self.assertEqual(provider.usage_accounting(usage, confirmed), confirmed)
        for state, lower, expected in (("partial", 0, "partial"), ("partial", 1, "inconsistent"),
                                       ("partial", True, "inconsistent"), ("partial", None, "inconsistent"),
                                       ("partial", 1.5, "inconsistent"), ("partial", -1, "inconsistent")):
            observation = {"state": state, "reported_tokens_lower_bound": lower, "total_tokens": None,
                           "source": "partial_provider_counters"}
            with self.subTest(observation=observation):
                result = provider.usage_accounting(usage, observation)
                self.assertEqual(result["state"], expected)
                self.assertIsNone(result["total_tokens"])
        conflict = provider.usage_accounting({"prompt_tokens": 4, "completion_tokens": 5, "total_tokens": 7})
        self.assertEqual((conflict["state"], conflict["reported_tokens_lower_bound"]), ("inconsistent", 9))

    def test_reasoning_counts_legacy_and_complete(self):
        legacy = {"events": [{"choices": [{"delta": {"fields": {
            "reasoning": {"type": "string", "chars": 9}, "reasoning_content": {"type": "string", "chars": 5}}},
            "message": {"fields": {"reasoning": {"type": "number"}}}}]}]}
        for summary, counts in (({"nonempty_events": 2, "invalid_events": 1}, (2, 1)),
                                ({"nonempty_events": 0, "invalid_events": 0}, (0, 0)),
                                ({"nonempty_events": 0}, (1, 1)),
                                ({"nonempty_events": True}, (2, 1)),
                                ({"nonempty_events": None}, (2, 1)),
                                ({"nonempty_events": 2, "invalid_events": -1}, (2, 1))):
            with self.subTest(summary=summary):
                self.assertEqual(provider.reasoning_field_counts(
                    {"reasoning_observation": summary, "protocol_observation": legacy}), counts)

    def test_responses_text_validated_once(self):
        acc = provider._ResponsesAccumulator("continue", "text", "", None, None)
        for raw in (None, 4, {}, []):
            with self.subTest(raw=raw), self.assertRaises(provider.ProviderError):
                acc._part({"type": "output_text", "text": raw}, 0, 0, "story", closed=False)
        self.assertEqual(acc._part({"type": "output_text", "text": "桥"}, 0, 0, "story", closed=False), "桥")
        self.assertEqual(acc._part({"type": "output_text", "text": "桥边"}, 0, 0, "story", closed=True), "桥边")
        self.assertEqual(acc.text, "桥边")
        with self.assertRaises(provider.ProviderError):
            acc._part({"type": "output_text", "text": "桥岸"}, 0, 0, "story", closed=True)


class TransportContracts(unittest.TestCase):
    def setUp(self):
        self.queue = []
        self.requests = []
        suite = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def answer(self):
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length)) if length else {}
                suite.requests.append((self.command, self.path, payload))
                status, body, extra, mime = suite.queue.pop(0)
                self.send_response(status)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(body) + extra))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = answer

        local = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        worker = threading.Thread(target=local.serve_forever, args=(0.01,), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 2)
        self.addCleanup(local.shutdown)
        self.config = {**BASE, "base_url": f"http://127.0.0.1:{local.server_port}", "total_timeout": 5}
        self.enterContext(patch.object(provider, "_DISCOVERED_MODEL_CAPS", {}))
        self.enterContext(patch.object(provider, "_LEARNED_OUTPUT_CEILINGS", {}))
        self.enterContext(patch.object(provider.http.client, "HTTPSConnection",
                                       side_effect=AssertionError("external call")))

    def send(self, value, status=200, extra=0, mime="application/json"):
        self.queue.append((status, value if isinstance(value, bytes) else encoded(value), extra, mime))

    def test_model_list_uses_status_and_validates_type(self):
        for status in (401, 403, 404, 429, 500):
            self.send({"error": "mock"}, status)
            with self.subTest(status=status), self.assertRaises(provider.ProviderError) as raised:
                provider.list_models(self.config)
            self.assertEqual((raised.exception.code, raised.exception.http_status), ("models_http_error", status))
        self.send({}, mime="text/html")
        with self.assertRaises(provider.ProviderError) as raised:
            provider.list_models(self.config)
        self.assertEqual(raised.exception.code, "invalid_models_response")
        self.send({"data": [{"id": "乙"}, {"id": "a"}, {"id": "a"}]}, mime="application/json; charset=utf-8")
        self.assertEqual(provider.list_models(self.config)["models"], ["a", "乙"])
        self.assertEqual([row[0] for row in self.requests], ["GET"] * 7)

    def test_missing_response_cannot_be_read(self):
        self.send({"data": []})
        with patch.object(provider.http.client.HTTPConnection, "getresponse", return_value=None), \
                self.assertRaises(provider.ProviderError) as raised:
            provider.list_models(self.config)
        self.assertEqual(raised.exception.code, "models_connection_interrupted")

    def test_incomplete_transport_never_promotes_json_prefix(self):
        self.send({"data": [{"id": "boat"}]}, extra=50)
        with self.assertRaises(provider.ProviderError) as raised:
            provider.list_models(self.config)
        self.assertEqual(raised.exception.code, "models_connection_interrupted")
        self.send({"choices": [{"finish_reason": "stop", "message": {"content": "船"}}]}, extra=20)
        with self.assertRaises(provider.ProviderError) as raised:
            provider.call_chat_completion(self.config, MESSAGES)
        self.assertEqual(raised.exception.code, "connection_interrupted")
        self.assertEqual(raised.exception.billing_state, "unknown")
        self.assertFalse(raised.exception.partial_result["safe_to_apply"])
        self.assertEqual([row[0] for row in self.requests], ["GET", "POST"])

    def test_only_valid_list_can_change_caps(self):
        self.send({"data": [{"id": "boat", "max_output_tokens": 4096}, {"id": []}]})
        with self.assertRaises(provider.ProviderError):
            provider.list_models(self.config)
        self.assertEqual(provider._lookup_discovered_caps("boat", self.config["base_url"]), {})
        self.send({"data": [{"id": "boat", "max_output_tokens": 8192}]})
        self.assertEqual(provider.list_models(self.config)["models"], ["boat"])
        self.assertEqual(provider._lookup_discovered_caps("boat", self.config["base_url"]),
                         {"max_output_tokens": 8192})

    def test_bad_optional_limit_does_not_hide_valid_models(self):
        self.send({"data": [{"id": "boat", "max_output_tokens": "²", "context_window": 65536}]})
        self.assertEqual(provider.list_models(self.config)["models"], ["boat"])
        self.assertEqual(provider._lookup_discovered_caps("boat", self.config["base_url"]),
                         {"context_window": 65536})

    def test_oversized_numbers_are_rejected_or_ignored_without_overflow(self):
        for huge in (10 ** 500, -(10 ** 500)):
            with self.subTest(sign=huge < 0), self.assertRaises(provider.ProviderError):
                provider.prepare_chat_request(self.config, MESSAGES, parameters={"temperature": huge})
            self.send({"data": [{"id": "boat", "context_window": huge}]})
            self.assertEqual(provider.list_models(self.config)["models"], ["boat"])
            self.assertEqual(provider._lookup_discovered_caps("boat", self.config["base_url"]), {})

    def test_interrupt_after_explicit_limit_retains_both_dispatches(self):
        self.send({"error": {"message": "max_tokens valid range 1 to 4096"}}, 400)
        self.send(stream({"choices": [], "usage": {"completion_tokens": 4}}).read(), mime="text/event-stream")

        def interrupt(_response, accumulator, _account, _assert_running):
            accumulator.payload({"choices": [], "usage": {"completion_tokens": 4}}, sse=True)
            raise KeyboardInterrupt("键盘取消")

        intents = []
        with patch.object(provider, "_read_sse", side_effect=interrupt), self.assertRaises(KeyboardInterrupt) as caught:
            provider.call_chat_completion(self.config, MESSAGES, stream=True, max_tokens=8192,
                                            on_dispatch=lambda row: intents.append(row["request_id"]))
        partial = vars(caught.exception)["partial_result"]
        self.assertEqual(caught.exception.args, ("键盘取消",))
        self.assertEqual(partial["usage"]["completion_tokens"], 4)
        self.assertEqual(partial["usage_state"], "partial")
        self.assertEqual(partial["billing_state"], "unknown")
        self.assertEqual([row[2]["max_tokens"] for row in self.requests], [8192, 4096])
        self.assertEqual(len(set(intents)), 2)
        self.assertEqual([row["request_id"] for row in partial["request_audit"]["attempts"]], intents)

    def test_no_retry_on_half_written_stream(self):
        frame = stream({"choices": [{"delta": {"content": "新稿开头"}}]},
                       {"choices": [], "usage": {"prompt_tokens": 0}}, end=False)
        self.send(frame.read(), mime="text/event-stream")
        result = provider.call_chat_completion(self.config, MESSAGES, stream=True, max_tokens=8192)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(result["text"], "新稿开头")
        self.assertFalse(result["safe_to_apply"])
        self.assertEqual((result["completion_state"], result["billing_state"]), ("unknown", "unknown"))


class SettingsAndTrace(unittest.TestCase):
    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-settings-r2-")))
        self.enterContext(patch.dict(os.environ, {"HOME": str(home), "MOYU_DB": str(home / "m.db"),
                                                  "MOYU_CREDENTIALS_DIR": str(home / "test-creds")}, clear=True))
        self.enterContext(patch.object(server, "DB_PATH", home / "m.db"))
        server.init_db()
        self.db = self.enterContext(closing(server.connect()))
        server.ensure_seed(self.db)
        self.pid = server.project_id()

    def test_legacy_and_unassigned_workflows_keep_zero(self):
        options = {"daily_limit": 0, "parameters": {"max_tokens": 32, "temperature": 0, "seed": 0}}
        legacy = settings.save_settings(self.db, self.pid, {**options, **BASE})
        self.assertFalse(legacy["connection_workflow"])
        self.assertEqual(legacy["base_url"], BASE["base_url"])
        self.assertEqual(legacy["parameters"], options["parameters"])
        new = settings.save_settings(self.db, self.pid, {**options, "default_connection_id": "", "task_connections": {}})
        self.assertTrue(new["connection_workflow"])
        self.assertFalse(new["configured"])
        self.assertEqual(new["base_url"], "")
        self.assertEqual(new["parameters"], options["parameters"])
        self.assertEqual(new["daily_limit"], 0)

    def test_selected_connection_drives_capabilities_and_transport(self):
        item = {"id": "test", "verified": True, "api_key_configured": False, "last_probe": None,
                "capabilities": {"context_window": 20000}, "api_protocol": "responses", **BASE}
        with patch.object(settings, "_saved", return_value={"default_connection_id": "test"}), \
                patch("backend.moyu_model_connections.public_connections", return_value={
                    "connections": [item], "connection_workflow": True}):
            public = settings.public_settings(self.db, self.pid)
        self.assertEqual(public["model_capabilities"], {"context_window": 20000})
        self.assertEqual(public["api_protocol"], "responses")
        self.assertTrue(public["configured"])

    def test_missing_settings_after_write_rolls_back(self):
        original = settings.save_settings(self.db, self.pid, {"daily_limit": 17})
        self.db.commit()
        self.db.execute("CREATE TEMP TRIGGER drop_test_settings AFTER UPDATE ON app_model_settings "
                        "BEGIN DELETE FROM app_model_settings WHERE project_id=NEW.project_id; END")
        with self.assertRaisesRegex(ValueError, "设置"):
            settings.save_settings(self.db, self.pid, {"daily_limit": 0, "default_connection_id": ""})
        self.assertEqual(settings.public_settings(self.db, self.pid), original)

    def test_invalid_assignment_rolls_back_parameters(self):
        before = settings.save_settings(self.db, self.pid, {"daily_limit": 20})
        with self.assertRaises(ValueError):
            settings.save_settings(self.db, self.pid, {"daily_limit": 0, "default_connection_id": "no_such_connection"})
        self.assertEqual(settings.public_settings(self.db, self.pid), before)

    def trace(self, usage):
        hub = trace.StudioAITraceHub()
        with trace.trace_meta(project_id="temp", branch_id="alternate"):
            session = hub.begin_provider_trace(task="continue", model="boat", messages=MESSAGES,
                                               api_protocol="chat_completions")
            session.finish("success", usage=usage)
        return hub.recent("temp", "alternate")[0]

    def test_trace_zero_takes_precedence_over_alias(self):
        rec = self.trace({"prompt_tokens": 0, "input_tokens": 9, "completion_tokens": 0, "output_tokens": 8,
                          "completion_tokens_details": {"reasoning_tokens": 0}, "reasoning_tokens": 7})
        self.assertEqual([rec[key] for key in ("prompt_tokens", "completion_tokens", "reasoning_tokens")], [0, 0, 0])
        self.assertEqual(rec["thinking_mode"], "direct")

    def test_trace_fallback_and_malformed_counts(self):
        rec = self.trace({"input_tokens": 9, "output_tokens": 8, "completion_tokens_details": [],
                          "reasoning_tokens": 7})
        self.assertEqual([rec[key] for key in ("prompt_tokens", "completion_tokens", "reasoning_tokens")], [9, 8, 7])
        self.assertEqual(rec["thinking_mode"], "hidden_tokens")
        bad = self.trace({"prompt_tokens": True, "completion_tokens": float("inf"), "reasoning_tokens": 0.5})
        self.assertEqual([bad[key] for key in ("prompt_tokens", "completion_tokens", "reasoning_tokens")], [0, 0, 0])
        self.assertEqual(bad["status"], "success")


if __name__ == "__main__":
    unittest.main(verbosity=2)
