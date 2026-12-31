"""写作搭档的上下文、离线对话、重复请求和分步流式回归。全程使用临时库并禁止联网。"""

from __future__ import annotations

import json
import os
import socket
import sys
import tempfile
import threading
import unittest
from contextlib import closing, contextmanager
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class PartnerTurnTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-partner-turn-")))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(root), "MOYU_DB": str(root / "book.db"),
            "MOYU_AI_API_KEY": "", "MOYU_AI_BASE_URL": "", "MOYU_AI_MODEL": "",
            "MOYU_CREDENTIALS_DIR": str(root / "credentials"),
            "MOYU_BACKUP_DIR": str(root / "backups"), "LANGSMITH_TRACING": "false",
        }))
        self.enterContext(patch.object(socket.socket, "connect", side_effect=AssertionError("测试禁止联网")))
        from backend import moyu_model_connections, moyu_provider, moyu_studio_ext, moyu_studio_partner, server

        self.connections = moyu_model_connections
        self.partner, self.server = moyu_studio_partner, server
        self.provider, self.studio = moyu_provider, moyu_studio_ext
        self.enterContext(patch.object(server, "DB_PATH", root / "book.db"))
        self.studio.install(server)
        server.init_db()
        self.pid, self.bid = server.project_id(), server.branch_id()
        self.body = "船笛响了，雾仍未散。"
        with closing(server.connect()) as db, db:
            server.ensure_seed(db)
            self.cid = server.create_chapter(db, {"title": "渡口", "body": self.body})
        self.events = []
        self.config = {"model": "fixture", "base_url": "http://127.0.0.1:9/v1", "api_protocol": "chat_completions"}
        self.resolve = self.enterContext(patch.object(
            self.partner, "_resolve_partner_runtime_config", return_value=(self.config, "测试模型"),
        ))
        self.send = self.enterContext(patch.object(
            self.provider, "call_chat_completion", side_effect=AssertionError("离线请求不能调用模型"),
        ))

    def db(self):
        return self.studio._db_session(self.server)

    def context(self, **options):
        with self.db() as db:
            return self.partner.build_partner_context(db, self.server, self.pid, self.bid, **options)

    def turn(self, *, factory=None, **data):
        self.events.clear()
        self.partner.stream_partner_turn(
            db_session_factory=factory or self.db,
            service=self.server, moyu_provider=self.provider,
            moyu_model_connections=self.connections,
            resolve_role_cfg=self.studio._resolve_role_runtime_config,
            read_role_routing=self.studio._read_role_routing, is_synthetic_cfg=lambda *a, **kw: False,
            pid=self.pid, bid=self.bid,
            data={"chapter_id": self.cid, "content": "分析这一章", "execution_mode": "consult", **data},
            emit=lambda event, payload: self.events.append((event, payload)),
        )
        return self.events[-1][1]

    def tokens(self):
        return "".join(payload["delta"] for name, payload in self.events if name == "token")

    def test_scope_restored_and_borrowed_connection_open(self):
        w = self.server.workspace
        with self.db() as db, w.use_scope("other", "draft", "visitor"):
            actor = db.execute(
                "SELECT id FROM actor WHERE project_id=? AND kind='user' ORDER BY rowid LIMIT 1",
                (self.pid,),
            ).fetchone()[0]

            @contextmanager
            def borrow():
                yield db

            with self.assertRaisesRegex(ValueError, "退出"):
                with self.partner._partner_project_scope(self.server, self.pid, self.bid, db_session_factory=borrow):
                    self.assertEqual(w.current_scope(), (self.pid, self.bid, actor))
                    raise ValueError("退出")
            self.assertEqual(w.current_scope(), ("other", "draft", "visitor"))
            self.assertEqual(db.execute("SELECT 1").fetchone()[0], 1)
            for pid, bid, aid in (("other", self.bid, actor), (self.pid, "draft", actor), (self.pid, self.bid, "visitor")):
                with w.use_scope(pid, bid, aid):
                    with self.partner._partner_project_scope(self.server, self.pid, self.bid, conn=db):
                        self.assertEqual(w.current_scope(), (self.pid, self.bid, actor))
                    self.assertEqual(w.current_scope(), (pid, bid, aid))
            with self.partner._partner_project_scope(self.server, self.pid, self.bid):
                self.assertEqual(w.current_scope(), (self.pid, self.bid, actor))

    def test_volume_limit_and_focus(self):
        volumes = [
            *({"id": str(i), "title": f"分卷{i}"} for i in range(16)),
            {"id": "16", "title": "分卷16", "chapters": [{"id": "p", "title": "船票"}]},
        ]
        with patch.object(self.server.workspace, "blueprint_row", return_value={"blueprint": {"volumes": volumes}}):
            ctx = self.context(focus={"kind": "volume", "id": "16"}, mention_refs=[{"kind": "volume", "id": "16"}])
            self.assertIn("全书共 17 卷，已列前 16 卷", ctx["system_prompt"])
            self.assertIn("17 卷", str(ctx["summary_items"]))
            self.assertEqual(ctx["focus_label"], "分卷卷纲 · 分卷16")
            self.assertIn("@分卷16", ctx["system_prompt"])
            plan = self.context(focus={"kind": "chapter_plan", "id": "p"})
            self.assertEqual(plan["focus_volume_id"], "16")
            self.assertIn("船票", plan["focus_label"])

    def test_malformed_plan_does_not_block_other_volumes(self):
        for volumes in (None, 2, {"id": "v"}):
            with patch.object(self.server.workspace, "blueprint_row", return_value={"blueprint": {"volumes": volumes}}):
                self.assertIn("0 卷", str(self.context()["summary_items"]))
        volumes = [{"id": "bad", "chapters": 1}, {"id": "ok", "chapters": [{"id": "p", "title": "船票"}]}]
        with patch.object(self.server.workspace, "blueprint_row", return_value={"blueprint": {"volumes": volumes}}):
            self.assertEqual(self.context(focus={"kind": "chapter_plan", "id": "p"})["focus_volume_id"], "ok")

    def test_duplicate_title_mention_uses_id(self):
        with self.db() as db:
            other = self.server.create_chapter(db, {"title": "渡口", "body": "夕阳照着江面。"})
        for cid, body in ((self.cid, self.body), (other, "夕阳照着江面。")):
            ctx = self.context(mention_refs=[{"kind": "chapter", "name": "渡口", "id": cid}])
            self.assertIn(f"@渡口（正文 · ID:{cid}）\n{body}", ctx["system_prompt"])
        old = self.context(mention_refs=[{"kind": "chapter", "name": "渡口"}])
        self.assertIn("@渡口（正文", old["system_prompt"])

    def test_quote_formats_and_malformed_ranges(self):
        refs = [{"range": "旧格式", "quote": "灯塔"}, {"range": {"quote": self.body}}, {"range": 42}]
        ctx = self.context(chapter_id=self.cid, references=refs)
        self.assertEqual(ctx["quoted_refs"], ["灯塔", self.body])
        self.assertIn("灯塔", ctx["system_prompt"])
        self.assertIn("2 处原文片段", str(ctx["summary_items"]))

    def test_spoiler_boundary_and_stage(self):
        next_chapter = {"title": "再会", "goal": "保留暗号"}
        for guidance, expected in (
            ({"next_chapter_boundary": next_chapter}, "禁止抢跑下章《再会》"),
            ({"next_chapter_boundary": {"goal": "保留暗号"}}, "禁止抢跑下章《下章》"),
            ({"next_chapter_boundary": next_chapter, "volume_target_anchor": {"climax_goal": "卷终秘密"},
              "current_stage_guidance": {"total_stages": 2, "stage_index": 1}}, "已封存卷末高潮"),
            ({"next_chapter_boundary": None}, ""),
        ):
            with patch.object(self.partner.moyu_studio_outline, "build_chapter_anti_spoiler_and_guide", return_value=guidance):
                ctx = self.context(chapter_id=self.cid)
            self.assertEqual(ctx["anti_spoiler_active"], bool(expected))
            self.assertIn(expected, ctx["anti_spoiler_label"])
            self.assertNotIn("卷终秘密", ctx["system_prompt"])
            if expected:
                self.assertIn("保留暗号", ctx["system_prompt"])

    def test_queue_cancel_cannot_claim_to_stop_an_independent_studio_call(self):
        observed = []

        def send(cfg, messages, **kwargs):
            kwargs["on_dispatch"]({"request_id": "fixture", "request_sha256": "f" * 64,
                                   "payload": {}, "effective_parameters": {}})
            with self.db() as other:
                run_id = other.execute("SELECT id FROM ai_run WHERE status='running'").fetchone()[0]
                code, answer = self.server.request_ai_cancellation(other, run_id, "停止", by_run=True)
                observed.append((code, answer.get("status")))
            return {"text": "完成。", "usage": {"total_tokens": 7}, "completion_state": "complete"}

        self.send.side_effect = send
        result = self.turn()
        self.send.assert_called_once()
        with self.db() as db:
            run = db.execute("SELECT status,consent_json FROM ai_run").fetchone()
            quota = db.execute("SELECT status FROM app_quota_reservation").fetchone()[0]
            self.assertEqual((observed, run["status"], result.get("status"), quota),
                             ([(409, "running")], "success", "success", "consumed"))
            self.assertFalse(json.loads(run["consent_json"]).get("cancel_requested"))

    def test_offline_replay_and_metadata(self):
        refs = [{"chapter_id": self.cid, "range": {"quote": self.body}}]
        self.resolve.return_value = (None, "")
        data = {"request_id": "same", "references": refs}
        result = self.turn(**data)
        self.assertEqual(result["source"], "offline")
        self.assertEqual(self.tokens(), result["reply"])
        meta = dict(self.events)["meta"]
        self.assertEqual(meta["execution_mode"], "consult")
        self.assertEqual(meta["model"], "本机离线助手")
        self.assertIn("渡口", meta["focus_label"])
        self.assertGreater(meta["context_chars"], 0)
        self.assertIn("anti_spoiler_active", meta)
        self.assertIn("anti_spoiler_label", meta)
        replay = self.turn(session_id=result["session_id"], **data)
        self.assertEqual([name for name, _ in self.events], ["session", "done"])
        self.assertEqual(replay["source"], "idempotent_replay")
        self.assertEqual(replay["turn_id"], result["turn_id"])
        self.assertEqual(replay["reply"], result["reply"])
        self.resolve.assert_called_once()
        self.send.assert_not_called()
        with self.db() as db:
            turns = db.execute("SELECT * FROM app_agent_chat_turn").fetchall()
            self.assertEqual(len(turns), 1)
            self.assertEqual(json.loads(turns[0]["references_json"]), refs)
            self.assertEqual(turns[0]["chapter_id"], self.cid)
            self.assertEqual(json.loads(turns[0]["context_json"])["focus_label"], meta["focus_label"])

    def test_deleted_chat_jobs_do_not_break_complete_backup_or_revive_messages(self):
        from backend import moyu_backups as backups

        removed = self.turn(force_offline=True, content="只移除这一轮")
        sid = removed["session_id"]
        kept = self.turn(force_offline=True, session_id=sid, content="保留的下一轮")
        untouched = self.turn(force_offline=True, content="保留另一个会话")
        with self.db() as db:
            self.partner.delete_partner_turn(db, self.pid, self.bid, removed["turn_id"] + "_assistant")
        for label, expected in (("turn", [kept, untouched]), ("session", [untouched])):
            if label == "session":
                with self.db() as db:
                    self.partner.delete_partner_session(db, self.pid, self.bid, sid)
            with self.db() as db:
                directory = self.server.DB_PATH.parent / "backups"
                old = [tuple(r) for r in db.execute("SELECT id, context_json FROM app_ai_job ORDER BY id")]
                result = backups.create(db, self.server.DB_PATH, directory, self.pid, self.bid, self.server.now())
                loaded = backups.read(directory / (result["id"] + ".zip"), self.pid)
                data = loaded["payload"]["tables"]
                turns = {t["id"]: t for t in data["app_agent_chat_turn"]}
                self.assertEqual(set(turns), {r["turn_id"] for r in expected})
                self.assertEqual(len(data["app_ai_job"]), 3)
                for job in data["app_ai_job"]:
                    marker = json.loads(job["context_json"]).get("_agent_chat")
                    if marker:
                        self.assertEqual(job["id"], turns[marker["chat_turn_id"]]["job_id"])
                self.assertEqual(old, [tuple(r) for r in db.execute("SELECT id, context_json FROM app_ai_job ORDER BY id")])
                restored = backups.transplant(db, loaded["payload"], "chat_copy_" + label)
                copy = backups.capture(db, restored["project_id"])
                backups.validate_payload(db, copy)
                sessions = copy["tables"]["app_agent_chat_session"]
                self.assertEqual(len(sessions), len(expected))
                self.assertTrue(all(s["restored_read_only"] for s in sessions))
                self.assertEqual({t["reply"] for t in copy["tables"]["app_agent_chat_turn"]},
                                 {r["reply"] for r in expected})
                self.assertEqual({t["id"] for t in copy["tables"]["app_agent_chat_turn"]},
                                 {restored["identity_map"][r["turn_id"]] for r in expected})
                self.assertEqual(next(ch["body"] for ch in self.server.chapter_rows(db) if ch["id"] == self.cid), self.body)

    def test_deleted_chat_cleanup_is_export_only_and_keeps_strict_reference_checks(self):
        from backend import moyu_backups as backups

        item = self.turn(force_offline=True)
        with self.db() as db:
            payload = backups.capture(db, self.pid)
            job, = payload["tables"]["app_ai_job"]
            context = json.loads(job["context_json"])
            context["_agent_chat"]["chat_turn_id"] = "chatturn_missing"
            invalid = json.dumps(context)
            # A real turn still refers to this job. Never repair the mismatch silently.
            db.execute("UPDATE app_ai_job SET context_json=? WHERE id=?", (invalid, job["id"]))
            wrong = backups.capture(db, self.pid)
            with self.assertRaises(ValueError):
                backups.validate_payload(db, wrong)
            # Simulate an older library with a removed session and no counterpart.
            db.execute("UPDATE app_ai_job SET context_json=? WHERE id=?", (job["context_json"], job["id"]))
            self.partner.delete_partner_session(db, self.pid, self.bid, item["session_id"])
            self.assertEqual(db.execute("SELECT context_json FROM app_ai_job").fetchone()[0], job["context_json"])
            snapshot = backups.capture(db, self.pid)
            backups.validate_payload(db, snapshot)
            exported, = snapshot["tables"]["app_ai_job"]
            original = json.loads(job["context_json"])
            original.pop("_agent_chat")
            self.assertEqual(original, json.loads(exported["context_json"]))
            # An imported package carrying dangling references must still be refused.
            exported["context_json"] = job["context_json"]
            with self.assertRaises(ValueError):
                backups.validate_payload(db, snapshot)

    def test_partner_session_cannot_be_deleted_between_reply_and_persistence(self):
        first = self.turn(force_offline=True)
        sid = first["session_id"]
        rejected = []

        def on_event(name, payload):
            if name != "meta":
                return
            for remove, key in ((self.partner.delete_partner_session, sid),
                                (self.partner.delete_partner_turn, first["turn_id"])):
                with self.db() as other, self.assertRaisesRegex(ValueError, "正在回复"):
                    remove(other, self.pid, self.bid, key)
                rejected.append(key)

        self.partner.stream_partner_turn(
            db_session_factory=self.db, service=self.server, moyu_provider=self.provider,
            moyu_model_connections=self.connections, resolve_role_cfg=self.studio._resolve_role_runtime_config,
            read_role_routing=self.studio._read_role_routing, is_synthetic_cfg=lambda *a, **kw: False,
            pid=self.pid, bid=self.bid, emit=on_event,
            data={"force_offline": True, "session_id": sid, "content": "回复未完成时不允许删除"},
        )
        self.assertEqual(rejected, [sid, first["turn_id"]])
        with self.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM app_agent_chat_turn").fetchone()[0], 2)
            self.partner.delete_partner_session(db, self.pid, self.bid, sid)
        with self.assertRaisesRegex(ValueError, "已不存在"):
            self.turn(force_offline=True, session_id=sid, content="不要另建一场对话")
        with self.db() as db:
            self.assertFalse(db.execute("SELECT 1 FROM app_agent_chat_session").fetchone())

    def test_offline_no_placeholder_edits(self):
        for mode in ("propose", "agent"):
            result = self.turn(force_offline=True, content="润色这句话", execution_mode=mode,
                               references=[{"chapter_id": self.cid, "range": {"quote": self.body}}])
            self.assertEqual(result["proposals"], [])
            self.assertNotIn("proposal", dict(self.events))
            self.assertIn("离线", result["reply"])
            self.assertIn("未改动正文", result["reply"])
            with self.db() as db:
                self.assertEqual(db.execute("SELECT count(*) FROM app_studio_partner_proposal").fetchone()[0], 0)
                self.assertEqual(next(ch["body"] for ch in self.server.chapter_rows(db) if ch["id"] == self.cid), self.body)

    def test_offline_local_suggestion_requires_exact_selection_and_approval(self):
        quote = "他再一次敲门。"
        with self.db() as db:
            cid = self.server.create_chapter(db, {"title": "回声", "body": self.body + quote})
        data = {"chapter_id": cid, "content": "把这句话改得更紧凑", "execution_mode": "agent",
                "force_offline": True, "references": [{"chapter_id": cid, "range": {"quote": quote}}]}
        for overrides in ({"execution_mode": "consult"}, {"content": "先别改，只分析如何精简"},
                          {"references": [{"chapter_id": self.cid, "range": {"quote": quote}}]},
                          {"references": [{"chapter_id": cid, "source_revision_id": "old", "quote": quote}]},
                          {"references": [{"chapter_id": cid, "project_id": "other", "quote": quote}]}):
            self.assertEqual(self.turn(**{**data, **overrides})["proposals"], [])
        result = self.turn(**data)
        self.resolve.assert_not_called()
        self.send.assert_not_called()
        proposal, = result["proposals"]
        self.assertEqual(proposal["status"], "pending")
        edit, = proposal["payload"]["edits"]
        self.assertEqual(edit["old_text"], quote)
        self.assertEqual(edit["new_text"], "他再次敲门。")
        self.assertIn("未改动正文", result["reply"])
        with self.db() as db:
            self.assertEqual(next(ch["body"] for ch in self.server.chapter_rows(db) if ch["id"] == cid), self.body + quote)
            self.partner.apply_partner_proposal(db, self.server, self.pid, self.bid, proposal["id"])
            self.assertEqual(next(ch["body"] for ch in self.server.chapter_rows(db) if ch["id"] == cid),
                             self.body + "他再次敲门。")

    def test_replay_rejects_changed_message_and_whitespace_ids_are_fresh(self):
        data = {"request_id": "req", "force_offline": True}
        result = self.turn(**data)
        session = result["session_id"]
        with self.assertRaisesRegex(ValueError, "消息的内容已变化"):
            self.turn(session_id=session, content="另一条消息", **data)
        one = self.turn(session_id=session, force_offline=True, request_id=" ")
        two = self.turn(session_id=session, force_offline=True, request_id=" ")
        self.assertNotEqual(one["turn_id"], two["turn_id"])
        with self.db() as db:
            db.execute("UPDATE app_ai_job SET result_json='[]'")
        replay = self.turn(session_id=session, **data)
        self.assertEqual(replay["reply"], result["reply"])
        self.assertEqual(replay["status"], "success")

    def test_initialization_error_does_not_start_turn(self):
        self.resolve.side_effect = ValueError("配置读取失败")
        with self.assertRaisesRegex(ValueError, "配置读取失败"):
            self.turn()
        self.assertEqual(self.events, [])
        self.send.assert_not_called()

        @contextmanager
        def suppressing_factory():
            try:
                with self.db() as db:
                    yield db
            except ValueError:
                return

        with self.assertRaisesRegex(RuntimeError, "初始化"):
            self.turn(factory=suppressing_factory)
        self.assertEqual(self.events, [])

    def test_retry_drops_old_chunk_and_partial_tag(self):
        callbacks = []

        def respond(cfg, messages, **kw):
            chunk = kw["on_chunk"]
            callbacks.append(chunk)
            if len(callbacks) == 1:
                chunk({"text": "<tool_"})
                raise ValueError("stream_options unsupported")
            callbacks[0]({"text": "过期文字"})
            chunk({"text": "本轮回答"})
            return {"text": "本轮回答"}

        self.send.side_effect = respond
        result = self.turn()
        self.assertEqual(result["reply"], "本轮回答")
        self.assertEqual(self.tokens(), "本轮回答")
        self.assertEqual(self.send.call_count, 2)
        self.assertFalse(self.send.call_args.args[0]["include_usage"])

    def test_multistep_and_late_callback(self):
        callbacks = []

        def respond(cfg, messages, **kw):
            callbacks.append(kw["on_chunk"])
            if len(callbacks) == 1:
                return {"tool_calls": [{"id": "read", "name": "search_project", "arguments": {"query": "渡口"}}]}
            late = threading.Thread(target=callbacks[0], args=({"text": "<tool_call>"},))
            late.start()
            late.join()
            callbacks[1]({"text": "已查阅"})
            return {"text": "已查阅"}

        self.send.side_effect = respond
        result = self.turn(references=None)
        self.assertEqual(result["source"], "ai")
        self.assertEqual(result["model"], "测试模型")
        self.assertEqual(result["execution_mode"], "consult")
        self.assertEqual(result["reply"], "已查阅")
        self.assertTrue(result["tool_events"][0]["ok"])
        self.assertEqual(self.tokens(), result["reply"])
        callbacks[1]({"text": "结束后"})
        self.assertEqual(self.tokens(), result["reply"])
        self.assertEqual(self.events[-1][0], "done")
        with self.db() as db:
            turn = db.execute("SELECT * FROM app_agent_chat_turn WHERE id=?", (result["turn_id"],)).fetchone()
            self.assertEqual(json.loads(turn["references_json"]), [])
            self.assertEqual(turn["chapter_id"], self.cid)
            self.assertEqual(json.loads(turn["context_json"])["focus_label"], dict(self.events)["meta"]["focus_label"])

    def test_interrupted_final_summary_keeps_only_the_visible_text_and_closes_callbacks(self):
        callbacks = []

        def respond(cfg, messages, **kw):
            callbacks.append(kw["on_chunk"])
            if len(callbacks) == 1:
                return {"tool_calls": [{"id": "read", "name": "search_project", "arguments": {"query": "渡口"}}]}
            if len(callbacks) == 2:
                return {"text": ""}
            callbacks[-1]({"text": "已查看渡口。<tool_"})
            callbacks[-1]({"text": "call>不应显示"})
            raise self.provider.ProviderError("本机中断", code="connection_interrupted",
                                              request_dispatched=True, status="unknown")

        self.send.side_effect = respond
        result = self.turn(request_id="stop_final_summary")
        self.assertEqual(len(callbacks), 3)
        callbacks[-1]({"text": "迟到的总结"})
        self.assertEqual(self.tokens(), "已查看渡口。")
        self.assertEqual(result["reply"], self.tokens())
        with self.db() as db:
            stored = db.execute("SELECT reply FROM app_agent_chat_turn WHERE id=?", (result["turn_id"],)).fetchone()
            self.assertEqual(stored["reply"], self.tokens())

    def test_partial_failure_preserved_and_replayed_as_failed(self):
        refs = [{"chapter_id": self.cid, "range": {"quote": self.body}}]
        self.send.side_effect = [
            {"text": "先检索", "tool_calls": [{"id": "r", "name": "search_project", "arguments": {"query": "渡口"}}]},
            ValueError("模拟中断"),
        ]
        data = {"request_id": "partial", "references": refs}
        error = self.turn(**data)
        self.assertIn("模拟中断", error["error"])
        with self.db() as db:
            row = db.execute("SELECT * FROM app_agent_chat_turn WHERE id=?", (error["turn_id"],)).fetchone()
            self.assertEqual(row["status"], "failed")
            self.assertEqual(row["reply"], "先检索")
            self.assertEqual(row["chapter_id"], self.cid)
            self.assertEqual(json.loads(row["references_json"]), refs)
            self.assertIn("渡口", json.loads(row["context_json"])["focus_label"])
            replay_id = row["session_id"]
        replay = self.turn(session_id=replay_id, **data)
        self.assertEqual(replay["source"], "idempotent_replay")
        self.assertEqual(replay.get("status"), "failed")
        self.assertEqual(replay["execution_mode"], "consult")
        self.assertEqual(replay["model"], "测试模型")
        self.assertEqual(self.send.call_count, 2)

    def test_online_history_style_and_write_nudge(self):
        from backend import moyu_studio_style, moyu_trace

        history = self.turn(force_offline=True, content="记录渡口的环境")
        self.send.side_effect = [{"text": "无需修改"}, {"text": "你希望改成什么视角？"}]
        with (
            patch.object(moyu_studio_style, "resolve_task_sampling_overrides",
                         wraps=moyu_studio_style.resolve_task_sampling_overrides) as style,
            patch.object(moyu_trace, "begin_provider_trace") as trace,
        ):
            result = self.turn(session_id=history["session_id"], content="帮我润色这章正文", execution_mode="propose")
        self.assertEqual(result["execution_mode"], "propose")
        self.assertEqual(result["model"], "测试模型")
        self.assertEqual(self.send.call_count, 2)
        self.assertEqual(style.call_args.kwargs["task"], "partner_prose_edit")
        self.assertEqual(trace.call_args.kwargs["model"], "测试模型")
        self.assertEqual(trace.call_args.kwargs["api_protocol"], "chat_completions")
        self.assertEqual(trace.return_value.finish.call_args.kwargs["status"], "completed")
        _, messages = self.send.call_args.args
        self.assertEqual(messages[0]["role"], "system")
        self.assertIn("渡口", messages[0]["content"])
        self.assertEqual(messages[1]["content"], "记录渡口的环境")
        self.assertEqual(messages[2]["content"], history["reply"])
        self.assertIn("改 · 提案审阅", messages[-1]["content"])

    def _interrupted_receipt(self, cancel, *, partial=False):
        stopped = threading.Event()
        data = {"request_id": "sent-once", "content": "分析这一章", "chapter_id": self.cid, "execution_mode": "consult"}

        sent = []

        def send(cfg, messages, **kw):
            kw["on_dispatch"]({"request_id": "partial", "request_sha256": "c" * 64,
                               "payload": {}, "effective_parameters": {}})
            sent.append(kw["request_id"] if "request_id" in kw else len(sent) + 1)
            if len(sent) > 1:
                return {"text": "不应重复请求"}
            if partial:
                kw["on_chunk"]({"text": "船靠岸了。"})
                kw["on_chunk"]({"text": "雨停了。<tool_c"})
                kw["on_chunk"]({"text": 'all>{"name":"unfinished'})
            if cancel:
                stopped.set()
                raise self.provider.ProviderCanceled(request_dispatched=True)
            raise self.provider.ProviderError("模型连接中断", code="connection_interrupted",
                                              request_dispatched=True, status="unknown")

        self.send.side_effect = send
        self.partner.stream_partner_turn(
            db_session_factory=self.db, service=self.server, moyu_provider=self.provider,
            moyu_model_connections=self.connections, resolve_role_cfg=self.studio._resolve_role_runtime_config,
            read_role_routing=self.studio._read_role_routing, is_synthetic_cfg=lambda *_, **kw: False,
            pid=self.pid, bid=self.bid, emit=lambda ev, obj: self.events.append((ev, obj)),
            data=data, cancel_event=stopped,
        )
        session_id = dict(self.events)["session"]["session"]["id"]
        shown = "".join(obj["delta"] for kind, obj in self.events if kind == "token")
        replay = self.turn(**data, session_id=session_id)
        with self.db() as db:
            charges = db.execute("SELECT status FROM app_quota_reservation").fetchall()
            run_count = db.execute("SELECT COUNT(*) FROM ai_run").fetchone()[0]
            status = db.execute("SELECT status FROM app_agent_chat_turn").fetchone()[0]
        self.assertEqual((len(sent), run_count, [r[0] for r in charges]), (1, 1, ["unknown"]))
        self.assertEqual((status, replay.get("status"), replay.get("source")),
                         (("canceled", "canceled", "idempotent_replay") if cancel
                          else ("failed", "failed", "idempotent_replay")))

        if partial:
            self.assertEqual(replay.get("reply"), "船靠岸了。雨停了。")
            self.assertEqual(shown, "船靠岸了。雨停了。")

    def test_stopped_turn_preserves_displayed_words_without_tool_instructions(self):
        self._interrupted_receipt(True, partial=True)

    def test_failed_turn_preserves_displayed_words_without_tool_instructions(self):
        self._interrupted_receipt(False, partial=True)

    def test_partner_sent_cancellation_is_not_dispatched_again(self):
        self._interrupted_receipt(True)

    def test_partner_sent_interruption_is_not_dispatched_again(self):
        self._interrupted_receipt(False)

    def test_no_repeat_on_absent_provider_option(self):
        self.send.side_effect = [
            self.provider.ProviderError("HTTP 400", code="provider_http_error", http_status=400,
                                        provider_detail="unknown thinking", request_dispatched=True,
                                        partial_result={"request_audit": {"payload": {"model": "fixture"}}}),
            {"text": "不应重发"},
        ]
        self.assertIn("error", self.turn())
        self.send.assert_called_once()

    def test_offline_stop_before_suggestion(self):
        quote = "他再一次敲门。"
        with self.db() as db:
            cid = self.server.create_chapter(db, {"title": "回声", "body": self.body + quote})
        canceled = threading.Event()

        def emit(kind, value):
            self.events.append((kind, value))
            if kind == "tool_end":
                canceled.set()

        self.partner.stream_partner_turn(
            db_session_factory=self.db, service=self.server, moyu_provider=self.provider,
            moyu_model_connections=self.connections, resolve_role_cfg=self.studio._resolve_role_runtime_config,
            read_role_routing=self.studio._read_role_routing, is_synthetic_cfg=lambda *_, **kw: False,
            pid=self.pid, bid=self.bid, emit=emit, cancel_event=canceled,
            data={"chapter_id": cid, "content": "精简这句话", "execution_mode": "agent",
                  "force_offline": True, "references": [{"chapter_id": cid, "range": {"quote": quote}}]},
        )
        self.send.assert_not_called()
        with self.db() as db:
            saved = db.execute("SELECT status FROM app_agent_chat_turn").fetchone()[0]
            count = db.execute("SELECT COUNT(*) FROM app_studio_partner_proposal").fetchone()[0]
        self.assertEqual((dict(self.events)["done"]["status"], saved, count, self.tokens()),
                         ("canceled", "canceled", 0, ""))

    def test_partner_rejects_unrelated_parameter_error(self):
        self.send.side_effect = [
            self.provider.ProviderError("HTTP 422", code="provider_http_error", http_status=422,
                                        provider_detail="temperature extra_forbidden", request_dispatched=True,
                                        partial_result={"request_audit": {"payload": {"stream_options": {}, "tools": []}}}),
            {"text": "不应重发"},
        ]
        self.assertIn("error", self.turn())
        self.send.assert_called_once()

    def test_all_fallbacks_then_success_or_failure(self):
        class UnsupportedTools(ValueError):
            http_status = 400

        for response in ({"text": "已兼容"}, ValueError("本次无法生成")):
            self.send.reset_mock()
            self.send.side_effect = [
                ValueError("stream_options unsupported"), ValueError("unknown thinking"),
                UnsupportedTools("tools unsupported"), response,
            ]
            result = self.turn()
            self.assertEqual(self.send.call_count, 4)
            self.assertFalse(self.send.call_args.args[0]["include_usage"])
            self.assertNotIn("tools", self.send.call_args.kwargs)
            if isinstance(response, ValueError):
                self.assertIn("本次无法生成", result["error"])
                self.assertNotIn("done", dict(self.events))
            else:
                self.assertEqual(result["reply"], "已兼容")

    def test_mixed_calls_append_results_to_anthropic_tool(self):
        self.config["api_protocol"] = "anthropic_messages"
        self.send.side_effect = [
            {"text": '<tool_call>{"name":"search_project","arguments":{"query":"雾"}}</tool_call>',
             "tool_calls": [{"id": "a", "name": "search_project", "arguments": {"query": "渡口"}}]},
            {"text": "检索完成"},
        ]
        result = self.turn()
        self.assertEqual(result["reply"], "检索完成")
        self.assertEqual(len(result["tool_events"]), 2)
        last_message = self.send.call_args.args[1][-1]
        self.assertEqual(last_message["role"], "tool")
        self.assertIn("补充工具执行结果", last_message["content"])

    def test_write_focus_arguments_and_readonly_mode(self):
        from backend import moyu_studio_partner_tools as tools

        focus = {"kind": "chapter", "id": self.cid, "volumeId": "vol_fixture"}
        call = {"id": "write", "name": "manage_chapter",
                "arguments": {"action": "append_prose", "chapter_id": self.cid, "body": "新段落。"}}
        with patch.object(tools, "prepare_write_operation", wraps=tools.prepare_write_operation) as prepare:
            for mode in ("consult", "propose", "agent"):
                prepare.reset_mock()
                self.send.side_effect = [{"tool_calls": [call]}, {"text": "本轮结束。"}]
                result = self.turn(execution_mode=mode, focus=focus, content="处理这段文字")
                if mode == "consult":
                    prepare.assert_not_called()
                    self.assertFalse(result["tool_events"][0]["ok"])
                else:
                    self.assertEqual(prepare.call_args.args[-4:], (self.cid, "chapter", self.cid, "vol_fixture"))
                self.assertEqual(bool(result["proposals"]), mode == "propose")
                self.assertEqual(bool(result.get("tx_id")), mode == "agent")
                with self.db() as db:
                    body = next(ch["body"] for ch in self.server.chapter_rows(db) if ch["id"] == self.cid)
                    self.assertEqual("新段落。" in body, mode == "agent")

    def _stop_at(self, when, mode="agent"):
        """模型同一轮要求改两次，断连只保留已完成且可撤销的修改。"""
        cancel = threading.Event()
        calls = [{"id": str(i), "name": "manage_chapter",
                  "arguments": {"action": "append_prose", "chapter_id": self.cid, "body": body}}
                 for i, body in enumerate(("第一项。", "第二项。"))]
        self.send.side_effect = [{"tool_calls": calls}, {"text": "本轮结束。"}]

        def emit(name, payload):
            self.events.append((name, payload))
            if name == when:
                cancel.set()

        append = self.partner._append_tx_op

        def end_write(*args):
            op = append(*args)
            if when == "during_write":
                cancel.set()
            return op

        with patch.object(self.partner, "_append_tx_op", side_effect=end_write):
            self.partner.stream_partner_turn(
                db_session_factory=self.db, service=self.server, moyu_provider=self.provider,
                moyu_model_connections=self.connections, resolve_role_cfg=self.studio._resolve_role_runtime_config,
                read_role_routing=self.studio._read_role_routing, is_synthetic_cfg=lambda *a, **kw: False,
                pid=self.pid, bid=self.bid, emit=emit, cancel_event=cancel,
                data={"chapter_id": self.cid, "content": "补两段", "execution_mode": mode},
            )
        self.assertEqual(self.send.call_count, 1)
        self.assertEqual(dict(self.events)["done"]["status"], "canceled")
        keep_first = when == "tool_end"
        with self.db() as db:
            body = next(ch["body"] for ch in self.server.chapter_rows(db) if ch["id"] == self.cid)
            ops = db.execute("SELECT COUNT(*) FROM app_studio_partner_op").fetchone()[0]
            txs = db.execute("SELECT COUNT(*) FROM app_studio_partner_tx").fetchone()[0]
            proposals = db.execute("SELECT COUNT(*) FROM app_studio_partner_proposal").fetchone()[0]
            self.assertEqual((body, ops, txs, proposals),
                             (self.body + ("\n\n第一项。" if keep_first else ""), int(keep_first), int(keep_first), 0))
            self.assertEqual(db.execute("SELECT status FROM app_agent_chat_turn").fetchone()[0], "canceled")

    def test_disconnect_before_partner_write(self):
        self._stop_at("tool_start")

    def test_disconnect_before_partner_proposal(self):
        self._stop_at("tool_start", "propose")

    def test_disconnect_during_partner_write(self):
        self._stop_at("during_write")

    def test_disconnect_between_partner_writes(self):
        self._stop_at("tool_end")

    def test_trace_masks_split_marker_and_keeps_usage(self):
        from backend import moyu_trace

        marker = self.server.uid("marker_")
        self.config["api_key"] = marker
        usage = {"prompt_tokens": 8, "completion_tokens": 2}

        def respond(cfg, messages, **kw):
            proxy = kw["_trace_session"]
            proxy.append_thinking("记录" + marker[:12])
            proxy.append_thinking(marker[12:] + "结束")
            return {"text": "本轮结束。", "usage": usage}

        self.send.side_effect = respond
        with patch.object(moyu_trace, "begin_provider_trace") as trace:
            result = self.turn()
        self.assertEqual(trace.call_args.kwargs["secret"], marker)
        self.assertEqual(trace.return_value.finish.call_args.kwargs["usage"], usage)
        self.assertNotIn(marker, str(self.events))
        self.assertEqual(result["reasoning"], "记录[密钥已隐藏]结束")

    def test_no_retry_after_text(self):
        def reject(cfg, messages, **kw):
            kw["on_chunk"]({"text": "已显示"})
            raise ValueError("stream_options unsupported")

        self.send.side_effect = reject
        error = self.turn()
        self.assertIn("stream_options", error["error"])
        self.assertEqual(self.tokens(), "已显示")
        self.send.assert_called_once()

    def test_intent_and_clarification(self):
        check = self.partner._should_nudge_unexecuted_write
        self.assertFalse(check("只分析，先别改", "好的"))
        self.assertFalse(check("润色这章", "希望用什么视角？"))
        self.assertFalse(check("润色这章", "什么视角?"))
        self.assertTrue(check("润色这章", "无需修改"))
        self.assertTrue(check("修改标题", "收到"))
        self.assertFalse(check("分析一下标题", "收到"))


if __name__ == "__main__":
    unittest.main()
