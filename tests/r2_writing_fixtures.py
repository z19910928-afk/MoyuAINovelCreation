"""Offline recovery and persistence checks with synthetic writing sessions."""
from __future__ import annotations

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import unittest
from unittest.mock import Mock, patch

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import empty_checkpoint

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

from backend import moyu_agent_service as service
from backend import moyu_writing_agent as agent
from backend import server
from backend.moyu_agent_checkpoint import ScopedCheckpointSaver, install_schema
import writing_agent_service_fixtures as fixtures


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        install_schema(self.conn)
        for sid in ("one", "other"):
            self.conn.execute(
                "INSERT INTO app_agent_session VALUES(?, 'book', 'main', 'chapter', ?, "
                "'test', '{}', 'planned', 'now', 'now', 0)", (sid, sid),
            )
        self.scope = {"project_id": "book", "branch_id": "main"}
        self.saver = ScopedCheckpointSaver(self.conn, self.scope, "one")
        self.root = agent.graph_config("one", thread_id=self.saver.thread_id)
        self.first = self.save(self.saver, self.root, "001", 1)
        self.last = self.save(self.saver, self.first, "002", 2)

    @staticmethod
    def save(saver, config, key, step):
        point = empty_checkpoint()
        point["id"] = key
        return saver.put(config, point, {"step": step}, {})

    def keys(self, config, **kwargs):
        return [entry.checkpoint["id"] for entry in self.saver.list(config, **kwargs)]

    def test_roundtrip_parent_and_pending_writes(self):
        self.saver.put_writes(self.last, [("result", {"job": "queued"})], "task")
        self.saver.put_writes(self.last, [("result", {"job": "replayed"})], "task")
        recent = self.saver.get_tuple(self.root)
        if recent is None:
            self.fail("missing most recent checkpoint")
        self.assertEqual(recent.config, self.last)
        self.assertEqual(recent.parent_config, self.first)
        self.assertEqual(recent.pending_writes, [("task", "result", {"job": "queued"})])
        first = self.saver.get_tuple(self.first)
        if first is None:
            self.fail("missing first checkpoint")
        self.assertIsNone(first.parent_config)
        self.assertEqual(first.pending_writes, [])
        self.assertEqual(self.keys(self.root, before=self.last, limit=1), ["001"])
        self.assertEqual(self.keys(self.root, filter={"step": 1}, limit=1), ["001"])

    def test_unfiltered_history_stays_with_bound_session(self):
        other = ScopedCheckpointSaver(self.conn, self.scope, "other")
        self.save(other, agent.graph_config("other", thread_id=other.thread_id), "004", 1)
        nested = {"configurable": {"thread_id": self.saver.thread_id, "checkpoint_ns": "nested"}}
        self.save(self.saver, nested, "003", 3)
        self.assertEqual(self.keys(None), ["003", "002", "001"])
        self.assertEqual(self.keys(nested), ["003"])
        self.assertEqual(self.keys(None, before={"configurable": {"checkpoint_id": "002"}}), ["001"])
        self.conn.execute("UPDATE app_agent_session SET restored_read_only = 1 WHERE id = 'one'")
        with self.assertRaisesRegex(ValueError, "仅供回看"):
            self.keys(None)

    def test_exact_history_key_is_respected(self):
        self.assertEqual(self.keys(self.first), ["001"])
        self.assertEqual(self.keys(self.last, before=self.last), [])

    def test_missing_row_cannot_break_history_or_consume_limit(self):
        read = self.saver.get_tuple

        def vanished(config):
            return None if config["configurable"]["checkpoint_id"] == "002" else read(config)

        with patch.object(self.saver, "get_tuple", side_effect=vanished):
            self.assertEqual(self.keys(self.root, filter={"step": 1}, limit=1), ["001"])
            self.assertEqual(self.keys(self.root, limit=1), ["001"])

    def test_malformed_config_never_reads_latest_or_saves_orphan_write(self):
        before = tuple(self.conn.iterdump())
        malformed: list[RunnableConfig] = [
            {}, {"configurable": {"thread_id": "other"}},
            {"configurable": {"thread_id": self.saver.thread_id, "checkpoint_ns": 1}},
            {"configurable": {"thread_id": self.saver.thread_id, "checkpoint_id": ""}},
        ]
        for config in malformed:
            with self.subTest(config=config), self.assertRaises(ValueError):
                self.saver.get_tuple(config)
            with self.subTest(parent=config), self.assertRaises(ValueError):
                self.save(self.saver, config, "005", 5)
        incomplete: list[RunnableConfig] = [
            {}, self.root, {"configurable": {"thread_id": self.saver.thread_id, "checkpoint_id": 0}},
        ]
        for bad in incomplete:
            with self.subTest(writes=bad), self.assertRaises(ValueError):
                self.saver.put_writes(bad, [("x", 1)], "job")
            with self.subTest(cursor=bad), self.assertRaises(ValueError):
                self.keys(self.root, before=bad)
        self.assertEqual(tuple(self.conn.iterdump()), before)


class WritingStateTests(unittest.TestCase):
    def test_start_requires_complete_scope_and_budget_before_calling_graph(self):
        graph = Mock()
        for key in ("workflow_id", "project_id", "branch_id", "chapter_id", "mode", "max_calls", "calls_used"):
            state = agent.initial_state("wf", "book", "main", "chapter", "inspect", max_calls=2)
            incomplete = {name: value for name, value in state.items() if name != key}
            with self.subTest(key=key), patch.dict(state, incomplete, clear=True), self.assertRaises(
                agent.WritingAgentContractError
            ):
                agent.invoke_start(graph, state)
        graph.invoke.assert_not_called()

    def test_incomplete_prompts_are_rejected_at_each_pause(self):
        state = agent.initial_state("wf", "book", "main", "chapter", "continue", max_calls=3)
        state.update(current_step_id="step", current_task="continue", current_job_id="job", analysis_id="record")
        for make, fields in (
            (agent._approval_payload, ("workflow_id", "mode", "chapter_id", "max_calls", "calls_used")),
            (lambda s: agent._job_wait_payload(s, {"status": "queued"}),
             ("workflow_id", "current_step_id", "current_job_id", "current_task")),
            (agent._adoption_payload, ("workflow_id", "current_step_id", "current_job_id")),
            (agent._memory_payload, ("workflow_id", "chapter_id", "analysis_id")),
        ):
            self.assertEqual(make(state)["workflow_id"], "wf")
            for key in fields:
                incomplete = {name: value for name, value in state.items() if name != key}
                with self.subTest(prompt=make(state)["kind"], field=key), self.assertRaises(
                    agent.WritingAgentContractError
                ):
                    make(agent._safe_state(incomplete))

    def test_job_run_can_be_discovered_but_never_replaced(self):
        state = agent.initial_state("wf", "book", "main", "chapter", "continue", max_calls=3)
        state["current_job_id"] = "job"
        job = {"id": "job", "status": "running", "ai_run_id": "run_1"}
        self.assertEqual(agent._job_result(state, job).get("current_ai_run_id"), "run_1")
        state["current_ai_run_id"] = "run_2"
        with self.assertRaisesRegex(agent.WritingAgentContractError, "run identity"):
            agent._job_result(state, job)

    def test_missing_runtime_reports_dependency_and_accepts_interrupt_keyword(self):
        source = """
import sys
sys.path.insert(0, sys.argv[1])
from backend import moyu_writing_agent as agent
callbacks = agent.WritingAgentCallbacks(dict, dict, dict, dict)
for task in (lambda: agent.build_graph(callbacks, None),
             lambda: agent.invoke_resume(None, "wf", {}),
             lambda: agent.interrupt(value={})):
    try:
        task()
    except agent.WritingAgentDependencyError:
        continue
    raise AssertionError("graph runtime was not available")
"""
        process = subprocess.run([sys.executable, "-I", "-S", "-B", "-c", source, str(ROOT)],
                                 capture_output=True, text=True, timeout=20)
        self.assertEqual(process.returncode, 0, process.stderr)


class WritingRecoveryTests(unittest.TestCase):
    def setUp(self):
        # Reuse the temporary book and worker/provider guards of the service suite.
        self.book = fixtures.WritingAgentServiceTests()
        self.addCleanup(self.book.doCleanups)
        self.book.setUp()
        self.session = self.book.create()["session"]

    def assert_rejected_without_dispatch(self):
        before = self.book.database_snapshot()
        with self.assertRaisesRegex(ValueError, "进度|任务|章节|calls_used|max_calls"):
            self.book.authorize(self.session)
        self.book.worker.assert_not_called()
        self.book.provider.assert_not_called()
        self.assertEqual(self.book.database_snapshot(), before)

    def test_stale_database_progress_cannot_resume_a_different_checkpoint(self):
        plan = self.book.plan(self.session)
        with closing(server.connect()) as conn, conn:
            prior = conn.execute(
                "SELECT checkpoint_key FROM app_agent_checkpoint WHERE session_id=? "
                "AND checkpoint_key<>? ORDER BY checkpoint_key DESC LIMIT 1",
                (self.session["id"], self.session["checkpoint_id"]),
            ).fetchone()[0]
            plan["checkpoint_id"] = prior
            conn.execute("UPDATE app_agent_session SET plan_json=? WHERE id=?",
                         (json.dumps(plan), self.session["id"]))
        self.session = self.book.read(self.session)
        self.assert_rejected_without_dispatch()

    def test_wrong_chapter_in_checkpoint_cannot_authorize_current_book(self):
        self.change_saved_field("chapter_id", "another_chapter")
        self.assert_rejected_without_dispatch()

    def test_missing_call_count_is_not_reset_to_zero(self):
        self.change_saved_field("calls_used", None)
        self.assert_rejected_without_dispatch()

    def test_inconsistent_call_count_is_not_trusted_on_resume(self):
        self.change_saved_field("calls_used", 1)
        self.assert_rejected_without_dispatch()

    def test_inconsistent_mode_budget_is_not_trusted_on_resume(self):
        self.change_saved_field("max_calls", 1)
        self.assert_rejected_without_dispatch()

    def assert_changed_step_is_rejected(self, key, value):
        self.session = self.book.authorize(self.session)
        self.book.worker.reset_mock()
        original = self.book.plan(self.session)["summary"][key]
        self.change_saved_field(key, value)
        before = self.book.database_snapshot()
        with self.assertRaisesRegex(ValueError, "进度|任务"):
            self.book.resume(self.session, "advance")
        self.book.worker.assert_not_called()
        self.book.provider.assert_not_called()
        self.assertEqual(self.book.database_snapshot(), before)
        self.change_saved_field(key, original)
        resumed = self.book.resume(self.session, "advance")["session"]
        self.assertEqual(resumed["current_job"]["id"], self.session["current_job"]["id"])
        self.book.worker.assert_not_called()

    def test_wrong_step_cannot_advance_a_queued_job(self):
        self.assert_changed_step_is_rejected("current_step_id", "other_step")

    def test_wrong_job_cannot_advance_a_queued_job(self):
        self.assert_changed_step_is_rejected("current_job_id", "different_job")

    def test_wrong_run_cannot_advance_a_queued_job(self):
        self.assert_changed_step_is_rejected("current_ai_run_id", "different_run")

    def test_wrong_task_cannot_advance_a_queued_job(self):
        self.assert_changed_step_is_rejected("current_task", "semantic_review")

    def change_saved_field(self, field, replacement):
        with closing(server.connect()) as conn, conn:
            saver = ScopedCheckpointSaver(conn, self.book.scope, self.session["id"])
            config = agent.graph_config(self.session["id"], thread_id=saver.thread_id)
            saved = saver.get_tuple(config)
            if saved is None:
                self.fail("expected a durable authorization checkpoint")
            if replacement is None:
                del saved.checkpoint["channel_values"][field]
            else:
                saved.checkpoint["channel_values"][field] = replacement
            saver.put(config, saved.checkpoint, saved.metadata, {})

    def test_missing_post_invoke_checkpoint_rolls_back_queue_and_reservations(self):
        compile_graph = service.build_graph

        def corrupted_graph(callbacks, saver):
            graph = compile_graph(callbacks, saver)
            read = graph.get_state

            def corrupted_snapshot(config):
                snapshot = read(config)
                return snapshot._replace(config={}) if snapshot.values.get("status") == "awaiting_job" else snapshot

            wrapped = Mock(wraps=graph)
            wrapped.get_state.side_effect = corrupted_snapshot
            return wrapped

        with patch.object(service, "build_graph", side_effect=corrupted_graph):
            self.assert_rejected_without_dispatch()
        recovered = self.book.authorize(self.session)
        self.assertEqual(recovered["status"], "awaiting_job")
        self.book.worker.assert_called_once()


if __name__ == "__main__":
    unittest.main()
