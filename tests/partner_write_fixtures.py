"""写作搭档的确认、自动执行与撤销回归。仅用临时库和本地合成回复。"""

from __future__ import annotations

import io
import json
import os
import socket
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


class PartnerWriteTests(unittest.TestCase):
    def setUp(self):
        global server, studio, partner, provider
        folder = tempfile.TemporaryDirectory(prefix="moyu-partner-write-")
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HOME": str(root),
                    "MOYU_DB": str(root / "book.db"),
                    "MOYU_AI_API_KEY": "",
                    "MOYU_AI_BASE_URL": "",
                    "MOYU_AI_MODEL": "",
                    "MOYU_CREDENTIALS_DIR": str(root / "credentials"),
                    "MOYU_BACKUP_DIR": str(root / "backups"),
                    "LANGSMITH_TRACING": "false",
                },
            )
        )
        self.enterContext(patch.object(socket.socket, "connect", side_effect=AssertionError("测试不能联网")))
        from backend import moyu_provider as provider
        from backend import moyu_studio_ext as studio
        from backend import moyu_studio_partner as partner
        from backend import server

        self.enterContext(patch.object(server, "DB_PATH", root / "book.db"))
        studio.install(server)
        server.init_db()
        self.pid, self.bid = server.project_id(), server.branch_id()
        with closing(server.connect()) as db, db:
            server.ensure_seed(db)
        self.original = "船笛响了。\n\n船已离岸。"
        self.cid = self.new("渡口", self.original)

    def new(self, title, body):
        with closing(server.connect()) as db, db:
            return server.create_chapter(db, {"title": title, "body": body})

    def update(self, cid=None, **data):
        with closing(server.connect()) as db, db:
            self.assertTrue(server.update_chapter(db, cid or self.cid, data))

    def read(self, cid=None):
        with closing(server.connect()) as db:
            return next(ch for ch in server.chapter_rows(db) if ch["id"] == (cid or self.cid))

    def post(self, action, data=None, expected=200, *, stopped=False):
        h = object.__new__(server.Handler)
        h.path, h.command = "/api/studio/partner/" + action, "POST"
        h.headers = Message()
        h.headers["Host"] = "127.0.0.1"
        h.headers["X-Moyu-Project"] = self.pid
        h.headers["X-Moyu-Branch"] = self.bid
        raw = json.dumps(data or {}, ensure_ascii=False).encode()
        h.headers["Content-Type"] = "application/json"
        h.headers["Content-Length"] = str(len(raw))
        h.rfile, h.wfile = io.BytesIO(raw), io.BytesIO()
        h.send_response = lambda code: setattr(h, "status", code)
        h.send_header = lambda *a: None
        h.end_headers = lambda: None
        h.do_POST()
        body = h.wfile.getvalue().decode()
        self.assertEqual(h.status, expected, body)
        if action == "stream-turn" and expected == 200:
            if stopped:
                self.assertNotIn("event: done", body)
                return
            events = [
                chunk.split("\ndata: ", 1) for chunk in body.strip().split("\n\n") if chunk.startswith("event: ")
            ]
            self.assertEqual(events[-1][0], "event: done", events)
            return json.loads(events[-1][1])
        return json.loads(body)

    def turn(self, *calls, mode="agent", **extra):
        responses = [
            {
                "tool_calls": [
                    {"id": f"call_{i}", "name": name, "arguments": args} for i, (name, args) in enumerate(calls)
                ]
            },
            {"text": "本轮结束。"},
        ]
        config = {"base_url": "http://127.0.0.1:9/v1", "model": "fixture", "api_protocol": "chat_completions"}
        with (
            patch.object(partner, "_resolve_partner_runtime_config", return_value=(config, "fixture")),
            patch.object(studio, "_is_synthetic_test_config", return_value=False),
            patch.object(provider, "call_chat_completion", side_effect=responses) as send,
        ):
            result = self.post(
                "stream-turn",
                {"execution_mode": mode, "chapter_id": self.cid, "content": "处理本章文字。", **extra},
            )
        self.calls = send.call_count
        return result

    def chapter_op(self, action, **kw):
        return "manage_chapter", {"chapter_id": self.cid, "action": action, **kw}

    def edit(self, *pairs):
        return "edit_chapter_prose", {
            "chapter_id": self.cid,
            "edits": [{"old_text": old, "new_text": new} for old, new in pairs],
        }

    def _legacy_model(self, *, local=False):
        """保留真实保存、配置解析、组包和对话逻辑，仅替换传输层。"""
        from backend import moyu_settings

        address = "http://127.0.0.1:11434/v1" if local else "https://saved.invalid/v1"
        saved_key = "" if local else server.uid("saved_")
        self.enterContext(patch.dict(os.environ, {
            "MOYU_AI_BASE_URL": "https://other.invalid/v1",
            "MOYU_AI_MODEL": "other",
            "MOYU_AI_API_KEY": server.uid("other_"),
            "MOYU_AI_DAILY_QUOTA": "0",
        }))
        with closing(server.connect()) as db, db:
            saved = moyu_settings.save_settings(db, self.pid, {
                "base_url": address, "model": "writer", "api_key": saved_key, "daily_limit": 1,
            })
            self.assertTrue(saved["configured"])
            self.assertEqual(saved["api_key_configured"], not local)

        received = []

        class Response(io.BytesIO):
            status = 200

            def getheader(self, key, default=""):
                return "text/event-stream" if key.lower() == "content-type" else default

        class Receiver:
            sock = None

            def __init__(self, host, *args, **kwargs):
                self.host = host

            def connect(self):
                pass

            def request(self, method, path, body, headers):
                data = json.loads(body)
                # 仅记录授权头是否存在、是否与已保存的合成值相符，避免断言泄露凭据。
                auth = headers.get("Authorization")
                received.append((self.host, method, path, data["model"], bool(data["messages"]),
                                 auth is not None, auth == "Bearer " + saved_key, "x-api-key" in headers))

            def getresponse(self):
                return Response(
                    b'data: {"model":"writer","choices":[{"index":0,"delta":{"content":"ok"},'
                    b'"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":2,"total_tokens":10}}\n\n'
                    b'data: [DONE]\n\n'
                )

            def close(self):
                pass

        for name in ("HTTPConnection", "HTTPSConnection"):
            self.enterContext(patch.object(provider.http.client, name, Receiver))
        self.enterContext(patch.object(provider.ssl, "create_default_context", return_value=object()))
        return received

    def _legacy_chat(self):
        from backend import moyu_model_connections

        events = []
        partner.stream_partner_turn(
            db_session_factory=lambda: studio._db_session(server),
            service=server, moyu_provider=provider, moyu_model_connections=moyu_model_connections,
            resolve_role_cfg=studio._resolve_role_runtime_config, read_role_routing=studio._read_role_routing,
            is_synthetic_cfg=studio._is_synthetic_test_config, pid=self.pid, bid=self.bid,
            data={"chapter_id": self.cid, "content": "核对这一章", "execution_mode": "consult",
                  "model_connection_id": "__agent_chat__"},
            emit=lambda kind, payload: events.append((kind, payload)),
        )
        return events[-1]

    def test_legacy_missing_key_stops_chat_and_restore_recovers(self):
        from backend import moyu_agent_settings, moyu_settings

        received = self._legacy_model()

        def quota():
            with closing(server.connect()) as db:
                snapshot = server.ai_quota_snapshot(db)
                active = db.execute(
                    "SELECT COUNT(*) FROM app_quota_reservation WHERE project_id=? AND status!='released'",
                    (self.pid,),
                ).fetchone()[0]
                running = db.execute(
                    "SELECT COUNT(*) FROM ai_run WHERE project_id=? AND status IN ('running','queued')",
                    (self.pid,),
                ).fetchone()[0]
                return (snapshot["used_runs"], snapshot["reserved_runs"], snapshot["remaining_runs"], active, running)

        before = quota()
        self.assertEqual(before, (0, 0, 1, 0, 0))
        # 仅切换临时目录，书库引用和合成密钥文件保持不变。
        other = str(Path(os.environ["HOME"]) / "empty-credentials")
        with patch.dict(os.environ, {"MOYU_CREDENTIALS_DIR": other}):
            kind, result = self._legacy_chat()
            self.assertEqual(received, [])
            self.assertEqual(kind, "error")
            self.assertRegex(result["error"], "密钥")
            with closing(server.connect()) as db:
                self.assertFalse(moyu_settings.public_settings(db, self.pid)["configured"])
                self.assertFalse(moyu_agent_settings.public_settings(db, self.pid)["configured"])
            self.assertEqual(quota(), before)

        with closing(server.connect()) as db:
            self.assertTrue(moyu_settings.public_settings(db, self.pid)["configured"])
            self.assertTrue(moyu_agent_settings.public_settings(db, self.pid)["configured"])
        kind, result = self._legacy_chat()
        self.assertEqual((kind, result["status"]), ("done", "success"))
        self.assertEqual(received, [("saved.invalid", "POST", "/v1/chat/completions", "writer", True, True, True, False)])
        self.assertEqual(quota(), (1, 0, 0, 1, 0))

    def test_legacy_missing_key_blocks_request_preparation(self):
        from backend import moyu_settings

        received = self._legacy_model()
        other = str(Path(os.environ["HOME"]) / "empty-credentials")
        with patch.dict(os.environ, {"MOYU_CREDENTIALS_DIR": other}), closing(server.connect()) as db:
            config = moyu_settings.provider_settings(db, self.pid)
            self.assertFalse(bool(config["api_key"]))
            with self.assertRaisesRegex(provider.ProviderError, "密钥"):
                provider.prepare_chat_request(config, [{"role": "user", "content": "合成段落"}])
        self.assertEqual(received, [])

    def test_legacy_saved_key_wins_over_environment(self):
        received = self._legacy_model()
        kind, result = self._legacy_chat()
        self.assertEqual((kind, result["status"]), ("done", "success"))
        self.assertEqual(received, [("saved.invalid", "POST", "/v1/chat/completions", "writer", True, True, True, False)])

    def test_legacy_local_without_key_ignores_environment(self):
        received = self._legacy_model(local=True)
        kind, result = self._legacy_chat()
        self.assertEqual((kind, result["status"]), ("done", "success"))
        self.assertEqual(received, [("127.0.0.1", "POST", "/v1/chat/completions", "writer", True, False, False, False)])

    def test_stop_targets_only_the_original_request_and_releases_on_error(self):
        data = {"session_id": "", "request_id": "chat_1"}
        key = partner.partner_stream_key(server, self.pid, self.bid, data)
        with self.assertRaisesRegex(RuntimeError, "结束异常"), partner.register_partner_stream(key) as event:
            for other in (
                {**data, "session_id": "later_id"},
                {**data, "request_id": "other_request"},
            ):
                self.assertEqual(self.post("cancel-turn", other)["status"], "not_active")
            for other_key in (("other", *key[1:]), (key[0], "other", *key[2:])):
                self.assertEqual(partner.cancel_partner_stream(other_key, before_headers=False)["status"], "not_active")
            with self.assertRaises(ValueError), partner.register_partner_stream(key):
                self.fail("重复请求不应顶替原请求")
            self.assertFalse(event.is_set())
            for _ in range(2):
                self.assertEqual(self.post("cancel-turn", data), {**data, "status": "signaled"})
                self.assertTrue(event.is_set())
            raise RuntimeError("结束异常")
        self.assertEqual(self.post("cancel-turn", data)["status"], "not_active")
        with partner.register_partner_stream(key) as next_event:
            self.assertFalse(next_event.is_set())

    def test_disconnect_probe_distinguishes_idle_data_and_closed_streams(self):
        for with_data in (False, True):
            receiver, browser = socket.socketpair()
            with receiver, browser:
                receiver.settimeout(0.25)
                event = studio._BrowserStreamStop(receiver)
                self.assertFalse(event.is_set())
                if with_data:
                    browser.sendall(b"x")
                    self.assertFalse(event.is_set())
                    self.assertEqual(receiver.recv(1), b"x")
                browser.shutdown(socket.SHUT_WR)
                self.assertTrue(event.is_set())
                self.assertTrue(event.wait(0))

    def test_stop_before_headers_or_before_request(self):
        data = {"session_id": "", "request_id": "early_1", "before_headers": True}
        for invalid in (
            {"request_id": "early_1"}, {**data, "request_id": None}, {**data, "request_id": ""},
            {**data, "session_id": []}, {**data, "session_id": None}, {**data, "session_id": " other"},
            {**data, "request_id": "q" * 129}, {**data, "before_headers": "true"}, ["no"],
        ):
            self.assertIn("error", self.post("cancel-turn", invalid, expected=400))
        with patch.object(partner, "_early_stops", {}), patch.object(partner, "stream_partner_turn") as call:
            self.assertEqual(self.post("cancel-turn", data)["status"], "queued")
            self.assertIn("提前停止", self.post("stream-turn", {**data, "content": "勿写"}, expected=409)["error"])
            call.assert_not_called()
            self.assertFalse(partner._early_stops)
            key = partner.partner_stream_key(server, self.pid, self.bid, data)
            for n in range(256):
                item = (*key[:3], f"early_{n}")
                self.assertEqual(partner.cancel_partner_stream(item, before_headers=True)["status"], "queued")
            other = (*key[:3], "too_many")
            self.assertEqual(partner.cancel_partner_stream(other, before_headers=True)["status"], "not_active")
            self.assertEqual(len(partner._early_stops), 256)
            with patch.object(partner.time, "monotonic", return_value=max(partner._early_stops.values()) + 1):
                with partner.register_partner_stream(key) as event:
                    self.assertFalse(event.is_set())
                self.assertFalse(partner._early_stops)

    def test_stop_during_model_wait_discards_late_auto_writes_and_proposals(self):
        config = {"base_url": "http://127.0.0.1:9/v1", "model": "fixture", "api_protocol": "chat_completions"}
        name, args = self.edit(("船笛", "汽笛"))
        for mode in ("agent", "propose"):
            request = {"session_id": "", "request_id": "late_" + mode}
            received = []

            def late_model(*_, cancel_event, target=request, records=received, **kwargs):
                records.append(self.post("cancel-turn", target))
                records.append(cancel_event.is_set())
                return {"tool_calls": [{"id": "op", "name": name, "arguments": args}]}

            with (
                patch.object(partner, "_resolve_partner_runtime_config", return_value=(config, "fixture")),
                patch.object(studio, "_is_synthetic_test_config", return_value=False),
                patch.object(provider, "call_chat_completion", side_effect=late_model) as send,
            ):
                self.post("stream-turn", {
                    **request, "execution_mode": mode, "chapter_id": self.cid, "content": "替换字词。",
                }, stopped=True)
            self.assertEqual(received, [{**request, "status": "signaled"}, True])
            send.assert_called_once()
            self.assertEqual(self.post("cancel-turn", request)["status"], "not_active")
            self.assertEqual(self.read()["body"], self.original)
            with closing(server.connect()) as db:
                row = db.execute(
                    "SELECT status FROM app_agent_chat_turn WHERE request_id=?", (request["request_id"],),
                ).fetchone()
                self.assertEqual(row[0], "canceled")
                for table in ("app_studio_partner_op", "app_studio_partner_tx", "app_studio_partner_proposal"):
                    self.assertEqual(db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)

    def test_whole_edit_or_deletion_requires_individual_confirmation(self):
        for call in (
            self.chapter_op("replace_body", body="改稿。"),
            self.edit((self.original, "")),
            self.edit(("船已离岸。", "渐远。"), ("船笛响了。", "落雨。")),
            (
                "manage_world_ledger",
                {
                    "target": "replace_across_book",
                    "find_text": self.original,
                    "replace_text": "末班车已离开。",
                    "chapter_ids": [self.cid],
                },
            ),
        ):
            with self.subTest(tool=call[0]):
                result = self.turn(call)
                self.assertFalse(result.get("tx_id"))
                prop = result["proposals"][0]
                self.assertEqual(prop["risk_level"], "L3")
                self.post("proposals/batch-apply", {"proposal_ids": [prop["id"]]}, expected=400)
                self.assertEqual(self.read()["body"], self.original)
        last = self.turn(self.edit((self.original, "新稿。")))["proposals"][0]
        self.post(f"proposals/{last['id']}/apply")
        self.assertEqual(self.read()["body"], "新稿。")
        self.post(f"proposals/{last['id']}/rollback")
        self.assertEqual(self.read()["body"], self.original)

    def test_prose_missing_replacement_cannot_delete_or_coerce(self):
        rev = self.read()["revision_id"]
        for bad in ({"old_text": "船笛"}, {"old_text": "船笛", "new_text": None},
                    {"old_text": "船笛", "new_text": ["汽笛"]}, {"old_text": "船笛", "new_text": "L1: "}):
            result = self.turn(("edit_chapter_prose", {"chapter_id": self.cid, "edits": [bad]}))
            self.assertFalse(result.get("tx_id"), bad)
            self.assertEqual(self.read()["revision_id"], rev)
        # 明确传入空串仍可局部删除，且保留可撤销的原稿。
        result = self.turn(self.edit(("船笛", "")))
        self.assertEqual(self.read()["body"], "响了。\n\n船已离岸。")
        self.post(f"tx/{result['tx_id']}/rollback")
        self.assertEqual(self.read()["body"], self.original)

    def test_prose_preserves_selected_whitespace_and_legacy_keys(self):
        old = "　　船笛响了。\n\n"
        new = "　　汽笛响了。\n\n"
        self.update(body=old + "船已离岸。")
        result = self.turn(("edit_chapter_prose", {
            "chapter_id": self.cid, "edits": [{"original": old, "replacement": new}],
        }))
        self.assertEqual(self.read()["body"], new + "船已离岸。")
        self.post(f"tx/{result['tx_id']}/rollback")
        self.assertEqual(self.read()["body"], old + "船已离岸。")

        result = self.turn(self.edit(("L1: 船笛响了。\n\n", "L1: 汽笛响了。\n\n")))
        self.assertEqual(self.read()["body"], new + "船已离岸。")
        self.post(f"tx/{result['tx_id']}/rollback")
        self.assertEqual(self.read()["body"], old + "船已离岸。")

    def legacy_selection(self, prop, *references):
        """模拟旧版在发出提案时只存划选，未检查提案的实际落点。"""
        with closing(server.connect()) as db, db:
            turn = db.execute("SELECT * FROM app_agent_chat_turn WHERE id=?", (prop["turn_id"],)).fetchone()
            context = json.loads(turn["context_json"])
            context["quoted_manuscript"] = references
            db.execute("UPDATE app_agent_chat_turn SET references_json=?, context_json=? WHERE id=?",
                       (json.dumps(references), json.dumps(context), turn["id"]))

    def test_saved_selection_guards_partial_whole_and_batch_proposal_acceptance(self):
        prop = self.turn(self.edit(("船笛", "汽笛"), ("离岸", "回港")), mode="propose")["proposals"][0]
        pid = prop["id"]
        first, second = prop["payload"]["edits"]
        ref = {"chapter_id": self.cid, "range": {"start": 0, "end": 5, "quote": "船笛响了。"}}
        rev = self.read()["revision_id"]
        self.legacy_selection(prop, ref)
        for path, args in (
            ("proposals/batch-apply", {"proposal_ids": [pid]}),
            (f"proposals/{pid}/apply", {}),
            (f"proposals/{pid}/apply", {"accepted_ids": [second["id"]]}),
            ("chapters/apply-patches", {"chapter_id": self.cid, "proposal_id": pid,
                                        "patches": [second], "source_revision_id": rev,
                                        "source_body_hash": server.hash_text(self.original),
                                        "reviewed_body_hash": server.hash_text(self.original.replace("离岸", "回港"))}),
        ):
            with self.subTest(path=path):
                self.assertIn("选区", self.post(path, args, expected=400)["error"])
                self.assertEqual(self.read()["revision_id"], rev)
                with closing(server.connect()) as db:
                    self.assertEqual(db.execute("SELECT COUNT(*) FROM app_studio_partner_tx").fetchone()[0], 0)
                    self.assertEqual(db.execute("SELECT status FROM app_studio_partner_proposal WHERE id=?",
                                                (pid,)).fetchone()[0], "pending")
        self.post(f"proposals/{pid}/apply", {"accepted_ids": [first["id"]]})
        self.assertEqual(self.read()["body"], "汽笛响了。\n\n船已离岸。")
        self.post(f"proposals/{pid}/rollback")
        self.assertEqual(self.read()["body"], self.original)

    def test_saved_selection_does_not_grow_when_old_chapter_or_book_cards_are_reopened(self):
        other = self.new("另一章", self.original)
        calls = [
            self.chapter_op("append_prose", body="另加一行。"),
            self.chapter_op("replace_body", body="整章替换。"),
            ("manage_world_ledger", {"target": "replace_across_book", "find_text": "离岸",
                                     "replace_text": "回港", "chapter_ids": [self.cid]}),
            self.edit(("船笛", "汽笛")),
        ]
        calls[-1][1]["chapter_id"] = other
        base = self.read()["revision_id"], self.read(other)["revision_id"]
        for call in calls:
            with self.subTest(call=call[0]):
                prop = self.turn(call, mode="propose")["proposals"][0]
                self.legacy_selection(prop, {"chapter_id": self.cid, "quote": "船笛响了。"})
                path = f"proposals/{prop['id']}/"
                self.assertIn("选区", self.post(path + "apply", expected=400)["error"])
                self.post(path + "dismiss")
                self.assertEqual((self.read()["revision_id"], self.read(other)["revision_id"]), base)

    def test_saved_selection_requires_unambiguous_original_context_but_allows_a_valid_old_card(self):
        prop = self.turn(self.edit(("船笛", "汽笛")), mode="propose")["proposals"][0]
        pid = prop["id"]
        for ref in ({"range": {"start": 3, "end": 5, "quote": "船笛"}},
                    {"quote": "船笛", "source_revision_id": "previous"},
                    {"quote": "船笛", "branch_id": "other"}, {}, None):
            with self.subTest(ref=ref):
                self.legacy_selection(prop, ref)
                self.assertIn("选区", self.post(f"proposals/{pid}/apply", expected=400)["error"])
                self.assertEqual(self.read()["body"], self.original)
        self.legacy_selection(prop, {"quote": "船笛"})
        self.post("proposals/batch-apply", {"proposal_ids": [pid]})
        self.assertEqual(self.read()["body"], "汽笛响了。\n\n船已离岸。")

    def test_prose_explicit_selection_never_falls_back_to_all(self):
        prop = self.turn(self.edit(("船笛", "汽笛"), ("离岸", "入港")), mode="propose")["proposals"][0]
        action = f"proposals/{prop['id']}/"
        first = prop["payload"]["edits"][0]["id"]
        rev = self.read()["revision_id"]
        for bad in (None, first, [], [first, first], [first, "不存在"], [first, 7], [first, {}]):
            self.post(action + "apply", {"accepted_ids": bad}, expected=400)
            self.assertEqual(self.read()["revision_id"], rev)
        applied = self.post(action + "apply", {"accepted_ids": [first]})
        self.assertEqual([r["id"] for r in applied["result"]["results"]], [first])
        self.assertEqual(self.read()["body"], "汽笛响了。\n\n船已离岸。")
        self.post(action + "rollback")
        self.assertEqual(self.read()["body"], self.original)

    def test_partial_prose_rejects_damaged_unselected_entries_before_indexing(self):
        # 另一对话已拒绝同一段改稿。检查历史决定的内容，不能只统计新增条数。
        old = self.turn(self.edit(("离岸", "返航")), mode="propose")["proposals"][0]
        self.post(f"proposals/{old['id']}/dismiss")
        with closing(server.connect()) as db, db:
            run = db.execute(
                "SELECT j.ai_run_id FROM app_agent_chat_turn t JOIN app_ai_job j ON j.id=t.job_id WHERE t.id=?",
                (old["turn_id"],),
            ).fetchone()[0]
            server.record_ai_decision(db, run, "rejected", "上一轮保留原文")

        prop = self.turn(self.edit(("船笛", "汽笛"), ("离岸", "入港")), mode="propose")["proposals"][0]
        self.assertNotEqual(old["session_id"], prop["session_id"])
        payload = prop["payload"]
        first, second = payload["edits"]
        original = self.read()
        target = original["body"].replace("离岸", "入港")
        request = {
            "chapter_id": self.cid, "proposal_id": prop["id"], "patches": [second],
            "source_revision_id": original["revision_id"],
            "source_body_hash": server.hash_text(original["body"]),
            "reviewed_body_hash": server.hash_text(target),
        }

        def history():
            with closing(server.connect()) as db:
                return (
                    db.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (old["id"],)).fetchone(),
                    db.execute("SELECT * FROM app_ai_run_decision ORDER BY rowid").fetchall(),
                    db.execute("SELECT id,author_decision,consent_json FROM ai_run ORDER BY rowid").fetchall(),
                )

        def check_state(status, revisions, transactions):
            self.assertEqual(history(), prior)
            with closing(server.connect()) as db:
                row = db.execute("SELECT status,result_json FROM app_studio_partner_proposal WHERE id=?",
                                 (prop["id"],)).fetchone()
                self.assertEqual(row["status"], status)
                results = json.loads(row["result_json"]).get("results", [])
                self.assertEqual([r["id"] for r in results], [second["id"]] if transactions else [])
                self.assertEqual(db.execute("SELECT COUNT(*) FROM document_revision WHERE document_node_id=?",
                                            (self.cid,)).fetchone()[0], revisions)
                for table in ("app_studio_partner_tx", "app_studio_partner_op"):
                    self.assertEqual(db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0], transactions)

        prior = history()
        self.assertEqual(prior[0]["status"], "dismissed")
        self.assertEqual([row["decision"] for row in prior[1]], ["rejected"])
        for bad in (None, {}, {**first, "id": []}):
            with closing(server.connect()) as db, db:
                db.execute("UPDATE app_studio_partner_proposal SET payload_json=? WHERE id=?",
                           (json.dumps({**payload, "edits": [bad, second]}), prop["id"]))
            reply = self.post("chapters/apply-patches", request, expected=400)
            self.assertIn("改稿编号", reply["error"])
            self.assertEqual(self.read(), original)
            check_state("pending", 1, 0)

        with closing(server.connect()) as db, db:
            db.execute("UPDATE app_studio_partner_proposal SET payload_json=? WHERE id=?",
                       (json.dumps(payload), prop["id"]))
        saved = self.post("chapters/apply-patches", request)
        self.assertEqual([entry["id"] for entry in saved["results"]], [second["id"]])
        self.post("chapters/apply-patches", request, expected=400)
        self.assertTrue(self.post(f"proposals/{prop['id']}/apply")["already_applied"])
        self.assertEqual(self.read()["body"], target)
        check_state("applied", 2, 1)
        undo = f"proposals/{prop['id']}/rollback"
        self.post(undo)
        self.assertTrue(self.post(undo)["already_rolled_back"])
        self.assertTrue(self.post(f"tx/{saved['tx_id']}/rollback")["already_rolled_back"])
        self.post("chapters/apply-patches", request, expected=400)
        self.assertEqual(self.read()["body"], original["body"])
        check_state("rolled_back", 3, 1)

    def test_prose_legacy_bad_ids_block_new_writes_but_allow_undo(self):
        prop = self.turn(self.edit(("船笛", "汽笛"), ("离岸", "入港")), mode="propose")["proposals"][0]
        action = f"proposals/{prop['id']}/"
        payload = prop["payload"]
        first, second = [e["id"] for e in payload["edits"]]

        def set_second(key):
            payload["edits"][1]["id"] = key
            with closing(server.connect()) as db, db:
                db.execute("UPDATE app_studio_partner_proposal SET payload_json=? WHERE id=?",
                           (json.dumps(payload), prop["id"]))

        for invalid in (" ", first):
            set_second(invalid)
            self.post(action + "apply", expected=400)
            self.post(action + "apply", {"accepted_ids": [first]}, expected=400)
            self.assertEqual(self.read()["body"], self.original)
        set_second(second)
        self.post(action + "apply")
        self.assertEqual(self.read()["body"], "汽笛响了。\n\n船已入港。")
        set_second(first)
        self.post(action + "rollback")
        self.assertEqual(self.read()["body"], self.original)

    def test_consult_and_propose_do_not_automatically_write(self):
        call = self.chapter_op("append_prose", body="新段落。")
        self.assertFalse(self.turn(call, mode="consult")["proposals"])
        prop = self.turn(call, mode="propose")["proposals"][0]
        self.post(f"proposals/{prop['id']}/dismiss")
        self.post(f"proposals/{prop['id']}/apply", expected=400)
        self.assertEqual(self.read()["body"], self.original)

    def test_metadata_card_pins_unabridged_values_and_keeps_unlisted_manual_edits(self):
        self.update(pov="甲", recap="雨" * 1200 + "暮")

        def proposal(**fields):
            card = self.turn(self.chapter_op("update_meta", changes=fields), mode="propose")["proposals"][0]
            return f"proposals/{card['id']}/", card["payload"]["diffs"]

        stale, diffs = proposal(recap="新回顾")
        self.assertEqual(len(diffs[0]["before"]), 1200)
        self.update(recap="雨" * 1200 + "晚")
        manual = self.read()
        self.post(stale + "apply", expected=400)
        self.assertEqual(self.read(), manual)

        current, diffs = proposal(pov="乙", recap=manual["recap"])
        self.assertEqual([d["field"] for d in diffs], ["pov"])
        self.update(recap="另一个窗口的回顾")
        self.post(current + "apply")
        self.assertEqual((self.read()["pov"], self.read()["recap"]), ("乙", "另一个窗口的回顾"))
        self.post(current + "rollback")
        self.assertEqual((self.read()["pov"], self.read()["recap"]), ("甲", "另一个窗口的回顾"))


    def test_old_proposal_cannot_overwrite_new_chapter_or_delete_it(self):
        calls = [
            self.chapter_op("replace_body", body="新稿。"),
            self.chapter_op("soft_delete"),
            self.chapter_op("append_prose", body="新段落。"),
            (
                "manage_world_ledger",
                {
                    "target": "replace_across_book",
                    "find_text": "船",
                    "replace_text": "舟",
                    "chapter_ids": [self.cid],
                },
            ),
        ]
        proposals = self.turn(*calls, mode="propose")["proposals"]
        self.assertEqual(len(proposals), 4)
        self.update(body=self.original.replace("响", "鸣"))
        rev = self.read()["revision_id"]
        for prop in proposals:
            self.post(f"proposals/{prop['id']}/apply", expected=400)
            self.assertEqual(self.read()["revision_id"], rev)

    def test_proposal_apply_idempotent_and_same_length_edit_blocks_undo(self):
        prop = self.turn(self.chapter_op("append_prose", body="灯灭。"), mode="propose")["proposals"][0]
        action = f"proposals/{prop['id']}/"
        applied = self.post(action + "apply")
        self.assertTrue(self.post(action + "apply")["already_applied"])
        self.assertEqual(self.read()["body"].count("灯灭。"), 1)
        self.update(body=self.read()["body"].replace("灯灭。", "灯亮。"))
        rev = self.read()["revision_id"]
        self.post(action + "rollback", expected=400)
        self.post(f"tx/{applied['tx_id']}/rollback", expected=400)
        self.assertEqual(self.read()["revision_id"], rev)
        self.assertIn("灯亮。", self.read()["body"])

    def test_batch_undo_conflict_rolls_back_entire_operation(self):
        other = self.new("回程", "乙稿。")
        props = self.turn(
            self.chapter_op("append_prose", body="追加甲。"),
            self.chapter_op("append_prose", chapter_id=other, body="追加乙。"),
            mode="propose",
        )["proposals"]
        ids = [p["id"] for p in props]
        batch = self.post("proposals/batch-apply", {"proposal_ids": ids})
        # 单卡请求与过期的整批数量都不能扩大撤销范围。
        error = self.post(f"proposals/{ids[0]}/rollback", expected=400)
        self.assertIn("2 项", error["error"])
        self.post(f"tx/{batch['tx_id']}/rollback", {"expected_op_count": 1}, expected=400)
        self.assertIn("追加甲。", self.read()["body"])
        self.assertIn("追加乙。", self.read(other)["body"])
        self.update(body="作者改稿。")
        before = self.read(other)
        # 第二项先撤销，第一项随后查出冲突。即使调用方捕获异常，第二项也须回到原状态。
        with closing(server.connect()) as db, db, self.assertRaisesRegex(ValueError, "未撤销"):
            partner.rollback_partner_tx(db, server, self.pid, self.bid, batch["tx_id"])
        self.assertEqual(self.read(other)["revision_id"], before["revision_id"])
        self.assertEqual(self.read()["body"], "作者改稿。")
        with closing(server.connect()) as db:
            self.assertEqual(
                [
                    r[0]
                    for r in db.execute(
                        "SELECT status FROM app_studio_partner_op WHERE tx_id=?", (batch["tx_id"],)
                    )
                ],
                ["applied"] * 2,
            )

    def test_reverse_order_restores_multiple_edits_and_does_not_replay_turn(self):
        calls = (self.edit(("船笛", "汽笛")), self.chapter_op("append_prose", body="灯灭。"))
        result = self.turn(*calls, request_id="once")
        self.assertEqual(result["transaction"]["op_count"], 2)
        repeat = self.turn(*calls, request_id="once", session_id=result["session_id"])
        self.assertEqual((repeat["source"], self.calls), ("idempotent_replay", 0))
        self.assertEqual(self.read()["body"].count("灯灭。"), 1)
        self.update(hook="独立手写钩子")
        undo = f"tx/{result['tx_id']}/rollback"
        self.assertEqual(self.post(undo)["rolled_back_ops"], 2)
        self.assertTrue(self.post(undo)["already_rolled_back"])
        self.assertEqual((self.read()["body"], self.read()["hook"]), (self.original, "独立手写钩子"))

    def test_new_chapter_with_author_edits_cannot_be_removed_by_undo(self):
        result = self.turn(self.chapter_op("create", title="新章节", body="新章原稿。"))
        with closing(server.connect()) as db:
            cid = next(ch["id"] for ch in server.chapter_rows(db) if ch["title"] == "新章节")
        self.update(cid, body="作者在新章写的正文。")
        self.post(f"tx/{result['tx_id']}/rollback", expected=400)
        self.assertIn("作者", self.read(cid)["body"])

    def test_old_undo_record_fails_closed_when_version_proof_is_missing(self):
        result = self.turn(self.chapter_op("append_prose", body="灯灭。"))
        with closing(server.connect()) as db, db:
            db.execute(
                "UPDATE app_studio_partner_op SET after_snapshot_json='{}' WHERE tx_id=?", (result["tx_id"],)
            )
        error = self.post(f"tx/{result['tx_id']}/rollback", expected=400)
        self.assertIn("旧记录", error["error"])
        self.assertIn("灯灭。", self.read()["body"])

    def test_invalid_chapter_reference_is_rejected_before_undo(self):
        result = self.turn(self.chapter_op("append_prose", body="灯灭。"))
        with closing(server.connect()) as db, db:
            row = db.execute("SELECT before_snapshot_json FROM app_studio_partner_op WHERE tx_id=?",
                             (result["tx_id"],)).fetchone()
            snap = json.loads(row["before_snapshot_json"])
            snap["chapter_id"] = []
            db.execute("UPDATE app_studio_partner_op SET before_snapshot_json=? WHERE tx_id=?",
                       (json.dumps(snap), result["tx_id"]))
        error = self.post(f"tx/{result['tx_id']}/rollback", expected=400)
        self.assertIn("章节编号", error["error"])
        self.assertIn("灯灭。", self.read()["body"])

    def test_failed_tool_is_not_a_successful_duplicate(self):
        bad = self.chapter_op("update_meta", changes={"title": "错误标题", "pov": "甲" * 501})
        before = self.read()["revision_id"]
        result = self.turn(bad, bad)
        self.assertEqual([ev["ok"] for ev in result["tool_events"]], [False, False])
        self.assertFalse(result["tx_id"])
        self.assertEqual(self.read()["revision_id"], before)
        with closing(server.connect()) as db:
            row = db.execute(
                "SELECT t.status, j.result_json, j.error FROM app_agent_chat_turn t "
                "JOIN app_ai_job j ON j.id=t.job_id WHERE t.id=?",
                (result["turn_id"],),
            ).fetchone()
        self.assertEqual(row["status"], "failed")
        self.assertFalse(json.loads(row["result_json"])["complete"])
        self.assertIn("未写入", row["error"])

    def test_undo_record_failure_rolls_back_and_same_call_can_retry(self):
        append = self.chapter_op("append_prose", body="仅一次。")
        real = partner._append_tx_op
        attempts = []

        def fail_first(*args):
            op = real(*args)
            attempts.append(op)
            if len(attempts) == 1:
                raise sqlite3.IntegrityError("模拟撤销日志写入失败")
            return op

        with patch.object(partner, "_append_tx_op", side_effect=fail_first):
            result = self.turn(append, append, append)
        self.assertEqual(len(attempts), 2)
        self.assertEqual([ev["ok"] for ev in result["tool_events"]], [False, True, True])
        self.assertEqual([op["seq"] for op in result["transaction"]["ops"]], [1])
        self.assertEqual(self.read()["body"].count("仅一次。"), 1)
        with closing(server.connect()) as db:
            self.assertEqual(
                [tuple(r) for r in db.execute("SELECT id,op_count FROM app_studio_partner_tx")],
                [(result["tx_id"], 1)],
            )
        self.post(f"tx/{result['tx_id']}/rollback")
        self.assertEqual(self.read()["body"], self.original)

    def test_linked_plan_restores_only_fields_actually_changed(self):
        self.update(chapter_goal="原始目标", pov="作者视角", hook="作者写的钩子")
        with closing(server.connect()) as db, db:
            row = server.workspace.blueprint_row(db, self.pid, self.bid)
            bp = {
                "volumes": [
                    {
                        "id": "vol1",
                        "chapters": [
                            {
                                "id": "plan1",
                                "chapter_id": self.cid,
                                "title": "渡口",
                                "goal": "提纲旧目标",
                                "pov": "提纲视角",
                                "hook": "提纲钩子",
                            }
                        ],
                    }
                ]
            }
            server.workspace.put_blueprint(
                db, self.pid, self.bid, {"expected_version": row["version"], "blueprint": bp}
            )
        change = (
            "manage_outline",
            {
                "action": "update",
                "target_kind": "chapter_plan",
                "target_id": "plan1",
                "changes": {"goal": "新目标"},
            },
        )
        result = self.turn(change)
        self.assertEqual(self.read()["chapter_goal"], "新目标")
        self.assertEqual(self.read()["pov"], "作者视角")
        self.update(hook="后来补的钩子")
        self.post(f"tx/{result['tx_id']}/rollback")
        self.assertEqual(self.read()["chapter_goal"], "原始目标")
        self.assertEqual(self.read()["hook"], "后来补的钩子")
        with closing(server.connect()) as db:
            bp = server.workspace.blueprint_row(db, self.pid, self.bid)["blueprint"]
        self.assertEqual(bp["volumes"][0]["chapters"][0]["goal"], "提纲旧目标")

    def _row(self, table, row_id):
        with closing(server.connect()) as db:
            db.row_factory = sqlite3.Row
            return dict(db.execute(f"SELECT * FROM {table} WHERE id=?", (row_id,)).fetchone())

    def _snapshot(self):
        with closing(server.connect()) as db:
            return (
                self.read()["body"],
                [tuple(r) for r in db.execute("SELECT * FROM document_revision ORDER BY rowid")],
                [tuple(r) for r in db.execute("SELECT * FROM app_agent_chat_session ORDER BY rowid")],
                [tuple(r) for r in db.execute("SELECT * FROM app_agent_chat_turn ORDER BY rowid")],
                [tuple(r) for r in db.execute("SELECT * FROM app_studio_partner_tx ORDER BY rowid")],
                [tuple(r) for r in db.execute("SELECT * FROM app_studio_partner_op ORDER BY rowid")],
            )

    def _proposal_rows(self):
        with closing(server.connect()) as db:
            return [tuple(r) for r in db.execute("SELECT * FROM app_studio_partner_proposal ORDER BY rowid")]

    def _drop_proposal_markers(self, *tx_ids):
        with closing(server.connect()) as db, db:
            for tx_id in tx_ids:
                rows = db.execute(
                    "SELECT id, after_snapshot_json FROM app_studio_partner_op WHERE tx_id=?", (tx_id,)
                ).fetchall()
                for op_id, raw in rows:
                    after = json.loads(raw)
                    after.pop("_proposal_id", None)
                    db.execute("UPDATE app_studio_partner_op SET after_snapshot_json=? WHERE id=?",
                               (json.dumps(after), op_id))

    def test_damaged_pending_proposals_dismiss_locally_without_side_effects(self):
        bad_json, bad_edits, neighbor = (p["id"] for p in self.turn(
            self.edit(("船笛", "汽笛")), self.edit(("离岸", "入港")), self.edit(("响了", "鸣了")), mode="propose",
        )["proposals"])
        with closing(server.connect()) as db, db:
            db.execute("UPDATE app_studio_partner_proposal SET payload_json='{broken' WHERE id=?", (bad_json,))
            db.execute(
                "UPDATE app_studio_partner_proposal SET payload_json=? WHERE id=?",
                (json.dumps({"chapter_id": self.cid, "edits": [None]}), bad_edits),
            )
        before = self._snapshot()
        neighbor_row = self._row("app_studio_partner_proposal", neighbor)
        payloads = {pid: self._row("app_studio_partner_proposal", pid)["payload_json"] for pid in (bad_json, bad_edits)}
        for pid in (bad_json, bad_edits):
            with self.subTest(proposal=pid):
                first = self.post(f"proposals/{pid}/dismiss")
                self.assertEqual(first["proposal"]["status"], "dismissed")
                dismissed = self._row("app_studio_partner_proposal", pid)
                self.assertEqual((dismissed["status"], dismissed["payload_json"]), ("dismissed", payloads[pid]))
                repeated = self.post(f"proposals/{pid}/dismiss")
                self.assertEqual(repeated["proposal"]["status"], "dismissed")
                self.assertEqual(self._row("app_studio_partner_proposal", pid), dismissed)
                self.assertIn("已放弃", self.post(f"proposals/{pid}/apply", expected=400)["error"])
        self.assertEqual(self._snapshot(), before)
        self.assertEqual(self._row("app_studio_partner_proposal", neighbor), neighbor_row)

    def test_damaged_applied_proposals_rollback_once_without_duplicate_writes(self):
        prop_a = self.turn(self.edit(("船笛", "汽笛")), mode="propose")["proposals"][0]["id"]
        tx_a = self.post(f"proposals/{prop_a}/apply")["tx_id"]
        with closing(server.connect()) as db, db:
            db.execute("UPDATE app_studio_partner_proposal SET payload_json='{broken-after-apply' WHERE id=?", (prop_a,))
        before_repeat = self._snapshot()
        self.assertTrue(self.post(f"proposals/{prop_a}/apply")["already_applied"])
        self.assertEqual(self._snapshot(), before_repeat)
        rolled = self.post(f"proposals/{prop_a}/rollback")
        self.assertEqual((rolled["rolled_back_ops"], rolled["proposal"]["status"]), (1, "rolled_back"))
        self.assertEqual(self.read()["body"], self.original)
        self.assertEqual(self._row("app_studio_partner_tx", tx_a)["status"], "rolled_back")
        after_rollback = self._snapshot()
        self.assertTrue(self.post(f"proposals/{prop_a}/rollback")["already_rolled_back"])
        self.assertTrue(self.post(f"tx/{tx_a}/rollback", {"expected_op_count": 1})["already_rolled_back"])
        self.assertEqual(self._snapshot(), after_rollback)

        prop_b = self.turn(self.edit(("船笛", "汽笛")), mode="propose")["proposals"][0]["id"]
        tx_b = self.post(f"proposals/{prop_b}/apply")["tx_id"]
        with closing(server.connect()) as db, db:
            db.execute("UPDATE app_studio_partner_proposal SET payload_json='{broken' WHERE id=?", (prop_b,))
        rolled_tx = self.post(f"tx/{tx_b}/rollback", {"expected_op_count": 1})
        self.assertEqual(rolled_tx["rolled_back_ops"], 1)
        self.assertEqual(self._row("app_studio_partner_proposal", prop_b)["status"], "rolled_back")
        self.assertEqual(self.read()["body"], self.original)
        after_tx_rollback = self._snapshot()
        self.assertTrue(self.post(f"tx/{tx_b}/rollback", {"expected_op_count": 1})["already_rolled_back"])
        self.assertTrue(self.post(f"proposals/{prop_b}/rollback")["already_rolled_back"])
        self.assertEqual(self._snapshot(), after_tx_rollback)

    def test_unadopted_proposal_with_stale_receipt_keeps_committed_tx(self):
        applied_id, pending_id = (p["id"] for p in self.turn(
            self.edit(("船笛", "汽笛")), self.edit(("离岸", "入港")), mode="propose",
        )["proposals"])
        tx_id = self.post(f"proposals/{applied_id}/apply")["tx_id"]
        with closing(server.connect()) as db, db:
            db.execute(
                "UPDATE app_studio_partner_proposal SET payload_json='{broken', result_json=? WHERE id=?",
                (json.dumps({"tx_id": tx_id, "chapter_id": self.cid}), pending_id),
            )
        before = self._snapshot()
        applied_row = self._row("app_studio_partner_proposal", applied_id)
        for status in ("pending", "dismissed"):
            with self.subTest(status=status):
                if status == "dismissed":
                    self.assertEqual(self.post(f"proposals/{pending_id}/dismiss")["proposal"]["status"], "dismissed")
                reply = self.post(f"proposals/{pending_id}/rollback", expected=400)
                self.assertIn("尚未确认写入", reply["error"])
                self.assertEqual(self._snapshot(), before)
                self.assertEqual(self._row("app_studio_partner_tx", tx_id)["status"], "committed")
                self.assertEqual(self._row("app_studio_partner_proposal", applied_id), applied_row)
        self.assertEqual(self.post(f"proposals/{applied_id}/rollback")["rolled_back_ops"], 1)
        self.assertEqual(self.read()["body"], self.original)

    def test_wrong_receipt_across_turns_and_same_target_turns_keeps_state(self):
        prop_a = self.turn(self.edit(("船笛", "汽笛")), mode="propose")["proposals"][0]["id"]
        tx_a = self.post(f"proposals/{prop_a}/apply")["tx_id"]
        prop_b = self.turn(self.edit(("离岸", "入港")), mode="propose")["proposals"][0]["id"]
        tx_b = self.post(f"proposals/{prop_b}/apply")["tx_id"]
        with closing(server.connect()) as db, db:
            db.execute(
                "UPDATE app_studio_partner_proposal SET result_json=json_set(result_json,'$.tx_id',?) WHERE id=?",
                (tx_b, prop_a),
            )
        before = (self._snapshot(), self._proposal_rows())
        reply = self.post(f"proposals/{prop_a}/rollback", expected=400)
        self.assertIn("归属", reply["error"])
        self.assertEqual((self._snapshot(), self._proposal_rows()), before)
        self.assertEqual(self.post(f"tx/{tx_b}/rollback", {"expected_op_count": 1})["rolled_back_ops"], 1)
        self.assertEqual(self.read()["body"], "汽笛响了。\n\n船已离岸。")
        self.assertEqual(self._row("app_studio_partner_tx", tx_a)["status"], "committed")
        self.assertEqual(self._row("app_studio_partner_proposal", prop_a)["status"], "applied")
        self.assertEqual(self._row("app_studio_partner_proposal", prop_b)["status"], "rolled_back")
        self.post(f"tx/{tx_a}/rollback", {"expected_op_count": 1})
        self.assertEqual(self.read()["body"], self.original)
        self.assertEqual(self._row("app_studio_partner_proposal", prop_a)["status"], "rolled_back")

        prop_c, prop_d = (p["id"] for p in self.turn(
            self.chapter_op("update_meta", changes={"pov": "甲"}),
            self.chapter_op("update_meta", changes={"hook": "乙"}),
            mode="propose",
        )["proposals"])
        tx_c = self.post(f"proposals/{prop_c}/apply")["tx_id"]
        tx_d = self.post(f"proposals/{prop_d}/apply")["tx_id"]
        with closing(server.connect()) as db, db:
            db.execute(
                "UPDATE app_studio_partner_proposal SET result_json=json_set(result_json,'$.tx_id',?) WHERE id=?",
                (tx_d, prop_c),
            )
        self.assertEqual((self.read()["pov"], self.read()["hook"]), ("甲", "乙"))
        before = (self.read()["pov"], self.read()["hook"], self._snapshot(), self._proposal_rows())
        self.assertIn("归属", self.post(f"proposals/{prop_c}/rollback", expected=400)["error"])
        self.assertEqual(
            (self.read()["pov"], self.read()["hook"], self._snapshot(), self._proposal_rows()), before
        )
        self.post(f"tx/{tx_d}/rollback", {"expected_op_count": 1})
        self.assertEqual((self.read()["pov"], self.read()["hook"]), ("甲", ""))
        self.assertEqual(self._row("app_studio_partner_tx", tx_c)["status"], "committed")
        self.assertEqual(self._row("app_studio_partner_proposal", prop_c)["status"], "applied")
        self.assertEqual(self._row("app_studio_partner_proposal", prop_d)["status"], "rolled_back")
        self.post(f"tx/{tx_c}/rollback", {"expected_op_count": 1})
        self.assertEqual((self.read()["pov"], self.read()["hook"]), ("", ""))
        self.assertEqual(self._row("app_studio_partner_proposal", prop_c)["status"], "rolled_back")

    def test_same_turn_different_targets_cross_receipts_reject_and_direct_tx_rolls_owner_only(self):
        other = self.new("回程", "乙稿。")
        prop_a, prop_b = (p["id"] for p in self.turn(
            self.chapter_op("append_prose", body="追加甲。"),
            self.chapter_op("append_prose", chapter_id=other, body="追加乙。"),
            mode="propose",
        )["proposals"])
        tx_a = self.post(f"proposals/{prop_a}/apply")["tx_id"]
        tx_b = self.post(f"proposals/{prop_b}/apply")["tx_id"]
        with closing(server.connect()) as db, db:
            db.execute(
                "UPDATE app_studio_partner_proposal SET result_json=json_set(result_json,'$.tx_id',?) WHERE id=?",
                (tx_b, prop_a),
            )
            db.execute(
                "UPDATE app_studio_partner_proposal SET result_json=json_set(result_json,'$.tx_id',?) WHERE id=?",
                (tx_a, prop_b),
            )
        before = (self._snapshot(), self._proposal_rows())
        for prop_id in (prop_a, prop_b):
            with self.subTest(proposal=prop_id):
                self.assertIn("归属", self.post(f"proposals/{prop_id}/rollback", expected=400)["error"])
                self.assertEqual((self._snapshot(), self._proposal_rows()), before)
        self.post(f"tx/{tx_a}/rollback", {"expected_op_count": 1})
        self.assertEqual((self.read()["body"], self.read(other)["body"]), (self.original, "乙稿。\n\n追加乙。"))
        self.assertEqual(self._row("app_studio_partner_tx", tx_a)["status"], "rolled_back")
        self.assertEqual(self._row("app_studio_partner_tx", tx_b)["status"], "committed")
        self.assertEqual(self._row("app_studio_partner_proposal", prop_a)["status"], "rolled_back")
        self.assertEqual(self._row("app_studio_partner_proposal", prop_b)["status"], "applied")
        self.post(f"tx/{tx_b}/rollback", {"expected_op_count": 1})
        self.assertEqual(self.read(other)["body"], "乙稿。")
        self.assertEqual(self._row("app_studio_partner_proposal", prop_b)["status"], "rolled_back")

    def test_legacy_ambiguous_ownership_fails_closed_while_batch_marks_only_batch(self):
        prop_a, prop_b = (p["id"] for p in self.turn(
            self.chapter_op("update_meta", changes={"pov": "甲"}),
            self.chapter_op("update_meta", changes={"hook": "乙"}),
            mode="propose",
        )["proposals"])
        tx_a = self.post(f"proposals/{prop_a}/apply")["tx_id"]
        tx_b = self.post(f"proposals/{prop_b}/apply")["tx_id"]
        self._drop_proposal_markers(tx_a, tx_b)
        with closing(server.connect()) as db, db:
            db.execute(
                "UPDATE app_studio_partner_proposal SET result_json=json_set(result_json,'$.tx_id',?) WHERE id=?",
                (tx_b, prop_a),
            )
        before = (self.read()["pov"], self.read()["hook"], self._snapshot(), self._proposal_rows())
        self.assertIn("归属", self.post(f"proposals/{prop_a}/rollback", expected=400)["error"])
        self.assertIn("归属", self.post(f"tx/{tx_b}/rollback", {"expected_op_count": 1}, expected=400)["error"])
        self.assertEqual(
            (self.read()["pov"], self.read()["hook"], self._snapshot(), self._proposal_rows()), before
        )

        other = self.new("回程", "乙稿。")
        third = self.new("归港", "丙稿。")
        batch_a, batch_b = (p["id"] for p in self.turn(
            self.chapter_op("append_prose", body="批量甲。"),
            self.chapter_op("append_prose", chapter_id=other, body="批量乙。"),
            mode="propose",
        )["proposals"])
        batch = self.post("proposals/batch-apply", {"proposal_ids": [batch_a, batch_b]})
        unrelated = self.turn(
            self.chapter_op("append_prose", chapter_id=third, body="独立丙。"), mode="propose",
        )["proposals"][0]["id"]
        unrelated_tx = self.post(f"proposals/{unrelated}/apply")["tx_id"]
        with closing(server.connect()) as db, db:
            db.execute(
                "UPDATE app_studio_partner_proposal SET result_json=json_set(result_json,'$.tx_id',?) WHERE id=?",
                (batch["tx_id"], unrelated),
            )
        self.assertEqual(self.post(f"tx/{batch['tx_id']}/rollback", {"expected_op_count": 2})["rolled_back_ops"], 2)
        self.assertEqual(self._row("app_studio_partner_proposal", batch_a)["status"], "rolled_back")
        self.assertEqual(self._row("app_studio_partner_proposal", batch_b)["status"], "rolled_back")
        self.assertEqual(self._row("app_studio_partner_proposal", unrelated)["status"], "applied")
        self.assertEqual(self._row("app_studio_partner_tx", unrelated_tx)["status"], "committed")
        self.assertEqual((self.read()["pov"], self.read()["hook"]), ("甲", "乙"))
        self.assertEqual(self.read()["body"], self.original)
        self.assertEqual(self.read(other)["body"], "乙稿。")
        self.assertEqual(self.read(third)["body"], "丙稿。\n\n独立丙。")

    def test_legacy_bidirectional_cross_receipts_keep_state_and_plain_card_rolls_back(self):
        prop_a, prop_b = (p["id"] for p in self.turn(
            self.chapter_op("update_meta", changes={"pov": "甲"}),
            self.chapter_op("update_meta", changes={"hook": "乙"}),
            mode="propose",
        )["proposals"])
        tx_a = self.post(f"proposals/{prop_a}/apply")["tx_id"]
        tx_b = self.post(f"proposals/{prop_b}/apply")["tx_id"]
        self._drop_proposal_markers(tx_a, tx_b)
        with closing(server.connect()) as db, db:
            db.execute(
                "UPDATE app_studio_partner_proposal SET result_json=json_set(result_json,'$.tx_id',?) WHERE id=?",
                (tx_b, prop_a),
            )
            db.execute(
                "UPDATE app_studio_partner_proposal SET result_json=json_set(result_json,'$.tx_id',?) WHERE id=?",
                (tx_a, prop_b),
            )
        before = (self.read()["pov"], self.read()["hook"], self._snapshot(), self._proposal_rows())
        for prop_id in (prop_a, prop_b):
            with self.subTest(proposal=prop_id):
                self.assertIn("归属", self.post(f"proposals/{prop_id}/rollback", expected=400)["error"])
                self.assertEqual(
                    (self.read()["pov"], self.read()["hook"], self._snapshot(), self._proposal_rows()), before
                )
        for tx_id in (tx_a, tx_b):
            with self.subTest(tx=tx_id):
                self.assertIn(
                    "归属", self.post(f"tx/{tx_id}/rollback", {"expected_op_count": 1}, expected=400)["error"]
                )
                self.assertEqual(
                    (self.read()["pov"], self.read()["hook"], self._snapshot(), self._proposal_rows()), before
                )

        plain = self.turn(self.chapter_op("update_meta", changes={"pov": "丙"}), mode="propose")["proposals"][0]["id"]
        plain_tx = self.post(f"proposals/{plain}/apply")["tx_id"]
        self._drop_proposal_markers(plain_tx)
        self.assertEqual(self.read()["pov"], "丙")
        rolled = self.post(f"proposals/{plain}/rollback")
        self.assertEqual((rolled["rolled_back_ops"], rolled["proposal"]["status"]), (1, "rolled_back"))
        self.assertEqual((self.read()["pov"], self.read()["hook"]), ("甲", "乙"))
        self.assertEqual(self._row("app_studio_partner_tx", plain_tx)["status"], "rolled_back")


if __name__ == "__main__":
    unittest.main(verbosity=2)
