"""用合成书库验证备份失败恢复、资料归属和旧稿兼容。"""
from __future__ import annotations

from contextlib import closing
from copy import deepcopy
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]
import backup_history_fixtures as history
import portable_backup_fixtures as archive
import record_knowledge_fixtures as cards
from backend import (
    moyu_analysis as analysis, moyu_auto_backup as auto, moyu_backups as backups,
    moyu_consistency as consistency, moyu_context as context, moyu_inbox as inbox,
    moyu_knowledge as knowledge, moyu_materials as materials, moyu_model_connections as models,
    moyu_planning as planning, moyu_portable as portable, moyu_prompt_templates as prompts,
    moyu_workspace as workspace, server,
)


class RollingBackupTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-rolling-")))
        self.db = self.folder / "稿件 #1.sqlite3"
        self.target = self.folder / "copies"
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("CREATE TABLE notes(body TEXT)")
            conn.execute("INSERT INTO notes VALUES ('原文')")

    def backup(self):
        return Path(auto.run_once(self.db, self.target, max_keep=1, force=True)["path"])

    def body(self, path):
        self.assertTrue(path.is_file())
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
            return conn.execute("SELECT body FROM notes").fetchone()[0]

    def test_failed_state_write_keeps_last_published_copy(self):
        old = self.backup()
        state = self.target / auto.STATE_FILENAME
        previous = state.read_bytes()
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE notes SET body='第二稿'")
        with patch.object(auto, "_write_state", side_effect=OSError("disk full")), self.assertRaises(OSError):
            self.backup()
        self.assertEqual(state.read_bytes(), previous)
        self.assertEqual(self.body(old), "原文")
        self.assertEqual(self.body(self.backup()), "第二稿")
        self.assertEqual(len(list(self.target.glob("*.sqlite3"))), 1)

    def test_failed_snapshot_releases_lock_and_preserves_state(self):
        old = self.backup()
        with patch.object(auto, "_online_snapshot", side_effect=sqlite3.Error("broken")), self.assertRaises(sqlite3.Error):
            self.backup()
        self.assertFalse(auto._dir_thread_lock(self.target).locked())
        self.assertEqual(self.body(old), "原文")
        self.assertFalse(list(self.target.glob("*.tmp")))
        with patch.object(auto, "_fcntl", None):
            self.assertEqual(self.body(self.backup()), "原文")
            self.assertFalse(auto._dir_thread_lock(self.target).locked())

    def test_lock_cleanup_only_releases_acquired_lock(self):
        operations = Mock(LOCK_EX=1, LOCK_UN=2)
        with patch.object(sys, "platform", "darwin"), patch.object(auto, "_fcntl", operations):
            with self.assertRaises(RuntimeError), auto._acquire_backup_lock(self.folder):
                raise RuntimeError("synthetic failure")
            self.assertEqual([item.args[1] for item in operations.flock.call_args_list], [1, 2])
            operations.flock.reset_mock()
            operations.flock.side_effect = OSError("no lock")
            with self.assertRaises(OSError), auto._acquire_backup_lock(self.folder):
                self.fail("lock acquisition failed")
            self.assertEqual([item.args[1] for item in operations.flock.call_args_list], [1])
        self.assertFalse(auto._dir_thread_lock(self.folder).locked())

    def test_windows_lock_is_released_and_closed_on_failed_backup(self):
        api = Mock(LK_LOCK=1, LK_UNLCK=0)
        with patch.object(sys, "platform", "win32"), patch.dict(sys.modules, {"msvcrt": api}):
            with self.assertRaisesRegex(RuntimeError, "snapshot"), auto._acquire_backup_lock(self.folder):
                raise RuntimeError("snapshot")
        self.assertEqual([entry.args[1:] for entry in api.locking.call_args_list], [(1, 1), (0, 1)])
        descriptor = api.locking.call_args_list[0].args[0]
        self.assertEqual(api.locking.call_args_list[1].args[0], descriptor)
        with self.assertRaises(OSError):
            os.fstat(descriptor)
        self.assertFalse(auto._dir_thread_lock(self.folder).locked())

    def test_windows_lock_failure_does_not_enter_or_unlock(self):
        api = Mock(LK_LOCK=1, LK_UNLCK=0)
        api.locking.side_effect = OSError("busy")
        with patch.object(sys, "platform", "win32"), patch.dict(sys.modules, {"msvcrt": api}):
            with self.assertRaisesRegex(OSError, "busy"), auto._acquire_backup_lock(self.folder):
                self.fail("another backup is already in progress")
        self.assertEqual([entry.args[1:] for entry in api.locking.call_args_list], [(1, 1)])
        with self.assertRaises(OSError):
            os.fstat(api.locking.call_args.args[0])
        self.assertFalse(auto._dir_thread_lock(self.folder).locked())

    def test_rotation_preserves_manual_files_and_source(self):
        self.target = self.folder
        source = self.folder / "moyu-auto-20000101-000000-000000-00.sqlite3"
        self.db.rename(source)
        self.db = source
        manual = self.folder / "moyu-auto-2022-作者另存.sqlite3"
        manual.write_bytes(b"untouched")
        latest = self.backup()
        self.assertEqual(self.body(latest), "原文")
        with self.subTest(file="source"):
            self.assertEqual(self.body(source), "原文")
        with self.subTest(file="manual"):
            self.assertTrue(manual.is_file())
            self.assertEqual(manual.read_bytes(), b"untouched")

    def test_state_file_cannot_replace_source(self):
        self.target = self.folder
        self.db = self.db.rename(self.folder / auto.STATE_FILENAME)
        before = self.db.read_bytes()
        with self.assertRaisesRegex(ValueError, "原书库重名"):
            self.backup()
        self.assertEqual(self.db.read_bytes(), before)

    def test_clock_rewind_and_missing_state_keep_new_copy(self):
        clock = datetime(2040, 1, 1, tzinfo=timezone.utc)
        with patch.object(auto, "_utc_now", return_value=clock):
            self.backup()
        (self.target / auto.STATE_FILENAME).write_text("{", encoding="utf-8")
        with patch.object(auto, "_utc_now", return_value=clock.replace(year=2030)):
            latest = self.backup()
        self.assertEqual(self.body(latest), "原文")
        self.assertEqual(json.loads((self.target / auto.STATE_FILENAME).read_text())["last_file"], latest.name)

    def test_clock_rewind_does_not_skip_changes(self):
        clock = datetime(2040, 1, 1, tzinfo=timezone.utc)
        with patch.object(auto, "_utc_now", return_value=clock):
            self.backup()
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE notes SET body='当天稿'")
        with patch.object(auto, "_utc_now", return_value=clock.replace(year=2030)):
            result = auto.run_once(self.db, self.target)
        self.assertEqual(result["status"], "created")
        self.assertEqual(self.body(Path(result["path"])), "当天稿")

    def test_source_truncated_before_connection_keeps_last_good_copy(self):
        previous = self.backup()
        copy_database = auto._online_snapshot

        def truncate_first(source, target):
            source.write_bytes(b"")
            copy_database(source, target)

        with patch.object(auto, "_online_snapshot", truncate_first), self.assertRaisesRegex(RuntimeError, "EMPTY_SOURCE"):
            self.backup()
        self.assertEqual(self.body(previous), "原文")
        self.assertFalse(list(self.target.glob("*.tmp")))

    def test_source_moved_during_copy_cannot_be_recreated_as_empty(self):
        previous = self.backup()
        copy_database = auto._online_snapshot

        def move_first(source, target):
            source.rename(self.folder / "移走的稿件.sqlite3")
            copy_database(source, target)

        with patch.object(auto, "_online_snapshot", move_first), self.assertRaises(sqlite3.OperationalError):
            self.backup()
        self.assertFalse(self.db.exists())
        self.assertEqual(self.body(previous), "原文")


class DataTests(unittest.TestCase):
    def fixture(self, case):
        instance = case()
        self.addCleanup(instance.doCleanups)
        instance.setUp()
        self.addCleanup(instance.tearDown)
        return instance

    def test_archive_creation_collision_preserves_existing_archive(self):
        book = self.fixture(history.BackupHistoryTests)
        fixed = uuid.uuid4()
        with patch.object(backups.uuid, "uuid4", return_value=fixed):
            book.archive()
            path = book.directory / "backups" / f"backup_{fixed.hex}.zip"
            before = path.read_bytes()
            with self.assertRaises(FileExistsError):
                book.archive()
        self.assertTrue(path.is_file())
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(book.conn.execute("SELECT COUNT(*) FROM app_backup_artifact").fetchone()[0], 1)

    def test_archive_graph_ownership_and_required_links(self):
        suite = archive.PortableBackupTests
        suite.setUpClass()
        self.addCleanup(suite.tearDownClass)
        book = self.fixture(suite)
        tables = book.payload["tables"]
        self.assertEqual(backups.validate_payload(book.conn, book.payload)["status"], "compatible")
        self.assertTrue(any(row["parent_id"] is None for row in tables["document_revision"]))
        for table, field in [
            ("app_chapter_meta", "chapter_id"), ("document_revision", "document_node_id"),
            ("document_revision", "branch_id"), ("source_span", "revision_id"),
            ("app_story_review", "source_revision_id"), ("app_candidate_application", "decision_id"),
            ("app_planning_event", "attempt_id"), ("app_planning_application", "workflow_id"),
            ("app_ai_job", "ai_run_id"), ("app_candidate_revision", "parent_run_id"),
            ("app_candidate_revision", "job_id"), ("app_planning_attempt", "job_id"),
            ("app_planning_attempt", "workflow_id"), ("branch", "head_revision"),
        ]:
            with self.subTest(table=table, field=field):
                changed = deepcopy(book.payload)
                changed["tables"][table][0][field] = "missing"
                book.assert_invalid_payload(changed)
        # Older schemas allow the SQL column to be NULL, but a confirmed application needs its decision.
        missing_decision = deepcopy(book.payload)
        missing_decision["tables"]["app_candidate_application"][0]["decision_id"] = None
        with self.subTest(field="null decision"):
            book.assert_invalid_payload(missing_decision)
        # Test the graph layer itself when an older schema allowed a required link to be NULL.
        data = {"source_span": [{"revision_id": None, "document_node_id": "c"}]}
        with self.assertRaises(ValueError):
            backups._check_graph(data, {"source_span": {"foreign_keys": []}}, "p", full=False)

    def test_guidance_snapshots(self):
        book = self.fixture(history.BackupHistoryTests)
        chapter = server.chapter_rows(book.conn)[0]
        marker = workspace.guidance_source(book.conn, book.pid, book.bid, chapter["id"])
        scope = {"project_id": book.pid, "branch_id": book.bid, "sent_context": {
            "_material_source": materials.capture(book.conn, book.pid, book.bid, {}),
        }}
        for save, body in (
            (analysis.save_analysis, {"summary": {"text": "", "evidence": []},
                                     "handoff": {"text": "", "evidence": []}, "candidates": []}),
            (analysis.save_review, {"findings": [], "uncertainties": []}),
        ):
            with self.subTest(save=save.__name__):
                for bad in (None, [], {**marker, "version": True}, {**marker, "blueprint_hash": "0" * 64}):
                    scope["sent_context"]["_guidance_source"] = bad
                    with self.assertRaises(analysis.AnalysisConflict):
                        save(book.conn, scope, chapter, None, body)
                scope["sent_context"]["_guidance_source"] = deepcopy(marker)
                stored = save(book.conn, scope, chapter, None, body)
                self.assertEqual(stored["id"], save(book.conn, scope, chapter, None, body)["id"])
                scope["sent_context"]["_guidance_source"].clear()
                self.assertEqual(stored["guidance_source"], marker)

    def test_scope_resolves_only_usable_ids(self):
        conn = self.enterContext(closing(sqlite3.connect(":memory:")))
        conn.executescript("""
            CREATE TABLE project(id TEXT);
            CREATE TABLE branch(id TEXT,project_id TEXT,status TEXT);
            INSERT INTO project VALUES(NULL);
            INSERT INTO branch VALUES(NULL,'p','active');
        """)
        with self.assertRaises(SystemExit):
            consistency._resolve_scope(conn, None, "b")
        conn.execute("UPDATE project SET id='p'")
        with self.assertRaises(SystemExit):
            consistency._resolve_scope(conn, None, None)
        conn.execute("UPDATE branch SET id='b'")
        self.assertEqual(consistency._resolve_scope(conn, None, None), ("p", "b"))

    def test_context_evidence_and_restrictions(self):
        chapter = {"id": "c", "body": "水月🗝", "revision_id": "v", "source_scopes": None}
        plain = context.chapter_chunks(chapter)[0]
        chapter["source_scopes"] = [{"start": 0, "end": 1, "scope": {"known_by": ["A", "B"]}},
                                    {"start": 1, "end": 3, "scope": {"known_by": ["B"]}}]
        self.assertEqual(context.chapter_chunks(chapter)[0]["known_by"], ["B"])
        exact = {"source_chapter_id": "c", "source_revision_id": "v",
                 "source_range": {"start": 0, "end": 3}, "source_quote": "水月🗝"}
        items = [{"evidence": exact}, {"evidence": None}, {"evidence": []},
                 {"evidence": exact, "excerpt": "水月"}, {**plain, "evidence": 2}]
        result = context.sent_evidence_ranges({"confirmed_memory": items})
        self.assertEqual(result, [{"source_chapter_id": "c", "source_revision_id": "v",
                                   "source_start": 0, "source_end": 3, "source_quote": "水月🗝"}] * 2)

    def test_inbox_no_revision_and_stale_knowledge(self):
        book = self.fixture(cards.RecordKnowledge)
        evidence = book.span("s")
        book.memory(evidence=evidence, status="candidate")
        scope = {"project_id": cards.WORK, "branch_id": cards.BRANCH}
        reader = knowledge._Reader(book.conn, cards.WORK, cards.BRANCH, "c2")
        chapters = {"c1": {**reader.chapters["c1"], "body": cards.BODY}}
        self.assertFalse(inbox._analyses(book.conn, scope, chapters)[0]["read_only"])
        # Keep the chapter selection but simulate old data lacking the referenced revision.
        book.conn.execute("CREATE TEMP VIEW document_revision AS "
                          "SELECT rowid,* FROM main.document_revision WHERE id <> 'c1_rev1'")
        stale = inbox._analyses(book.conn, scope, chapters)[0]
        self.assertTrue(stale["stale"] and stale["read_only"])
        source = reader.span("s", evidence)
        self.assertEqual(source["status"], "stale")
        self.assertIn("missing_source_revision", source["reasons"])
        self.assertNotIn("c1", reader.bodies)

    def test_missing_knowledge_links_and_totals(self):
        book = self.fixture(cards.RecordKnowledge)
        self.assertEqual(book.get()["summary"], {"outgoing": 0, "incoming": 0, "sources": 0})
        book.assertion("a1", evidence=[{"candidate_memory_id": "lost"}])
        book.assertion("a2")
        book.conn.execute("UPDATE assertion SET object_json='42' WHERE id='a2'")
        book.relation()
        page = book.get(limit=1)
        self.assertEqual(page["summary"], {"outgoing": 1, "incoming": 0, "sources": 2})
        first = page["sources"][0]
        self.assertEqual(first["name"], "发现铜钥匙")
        self.assertIn("source_memory_missing", first["evidence"]["reasons"])
        self.assertFalse(first["availability"]["allowed"])
        self.assertEqual(book.get(limit=1, offset=1)["sources"][0]["name"], "发现")
        book.conn.execute("UPDATE assertion SET object_json='{}' WHERE id='a2'")
        self.assertEqual(book.get(limit=1, offset=1)["sources"][0]["name"], "发现")
        reader = knowledge._Reader(book.conn, cards.WORK, cards.BRANCH, "c2")
        for kind in ("assertion", "memory"):
            with self.subTest(kind=kind), self.assertRaises(knowledge.KnowledgeNotFound):
                reader.source(kind, "missing", reader.record("lan"))

    def test_invalid_source_body_is_isolated(self):
        book = self.fixture(cards.RecordKnowledge)
        book.memory(evidence=book.span("s"))
        book.assertion("a")
        book.conn.execute(
            "CREATE TEMP VIEW document_revision AS "
            "SELECT rowid,id,document_node_id,branch_id,42 AS canonical_text FROM main.document_revision")
        result = book.get()
        self.assertEqual(result["summary"]["sources"], 2)
        self.assertEqual([error["id"] for error in result["errors"]], ["mem_a"])
        self.assertEqual(book.item(result, "sources", "a")["name"], "发现铜钥匙")
        self.assertFalse(book.item(result, "sources", "mem_a")["availability"]["allowed"])

    def test_saved_model_hostname(self):
        for url in ("http://LOCALHOST/v1", "http://127.0.0.1", "http://[::1]:8001"):
            self.assertTrue(models._local(url))
        for url in ("", "https:///no-host", "http://[broken", "https://localhost.example"):
            self.assertFalse(models._local(url))

    def test_planning_counts_and_ids(self):
        self.assertEqual(planning._normal_counts({}, None), planning.DEFAULT_COUNTS)
        counts = planning._normal_counts({"counts": {"volumes": 1, "chapters_per_volume": 1}},
                                         {"scenes_per_chapter": 1})
        self.assertEqual(list(counts.values()), [1, 1, 1])
        with self.assertRaises(planning.PlanningError):
            planning._normal_counts({"counts": {"volumes": False}}, None)
        blueprint = planning._skeleton({}, counts, "planwf_test")
        volume = blueprint["volumes"][0]
        chapter = volume["chapters"][0]
        scene = chapter["scenes"][0]
        for stage in ("chapters", "scenes"):
            if stage == "chapters":
                proposal = {key: value for key, value in chapter.items() if key != "scenes"}
            else:
                proposal = {"id": chapter["id"], "scenes": [scene.copy()]}
            candidate = {"volumes": [{"id": volume["id"], "chapters": [proposal]}]}
            with self.subTest(stage=stage):
                self.assertEqual(planning._validate_candidate(stage, candidate, blueprint), candidate)
            targets = [proposal] if stage == "chapters" else proposal["scenes"]
            candidate["volumes"][0]["chapters"] = targets if stage == "chapters" else [proposal]
            targets.append(targets[0].copy())
            with self.subTest(stage=stage, invalid="duplicate"), self.assertRaises(planning.PlanningError):
                planning._validate_candidate(stage, candidate, blueprint)
            targets.pop()
            for bad in ("other", None, ""):
                targets[0]["id"] = bad
                with self.subTest(stage=stage, invalid=bad), self.assertRaises(planning.PlanningError):
                    planning._validate_candidate(stage, candidate, blueprint)
            targets[0].pop("id")
            with self.subTest(stage=stage, invalid="missing"), self.assertRaises(planning.PlanningError):
                planning._validate_candidate(stage, candidate, blueprint)

    def test_portable_result_lock_released_on_error(self):
        conn = self.enterContext(closing(sqlite3.connect(":memory:")))
        conn.execute("CREATE TABLE event_log(event_type,payload_json,idempotency_key)")
        token = "restore_preview_" + "a" * 32
        request = {"preview_id": token, "archive_sha256": "b" * 64, "title": "书", "confirm": True}
        scope = {"project_id": "p", "branch_id": "b"}
        lock = threading.Lock()
        entry = {"scope": scope, "database": id(conn), "created": time.monotonic(), "lock": lock}
        with patch.dict(portable._PREVIEWS, {}, clear=True):
            self.assertFalse(portable.status(conn, request, scope, {})["preview_available"])
            portable._PREVIEWS[token] = entry
            self.assertTrue(portable.status(conn, request, scope, {})["preview_available"])
            with patch.object(portable, "_receipt", side_effect=portable.RestoreConflict("损坏的回执")), \
                    self.assertRaises(portable.RestoreConflict):
                portable.status(conn, request, scope, {})
            self.assertFalse(lock.locked() or conn.in_transaction)
            blocked = Mock()
            blocked.acquire.return_value = False
            entry["lock"] = blocked
            with self.assertRaises(portable.RestoreConflict):
                portable.status(conn, request, scope, {})
            blocked.release.assert_not_called()

    def test_prompt_catalog_and_required_variables(self):
        book = self.fixture(history.BackupHistoryTests)
        result = prompts.validate_template_variables("planning.stage", "{{unknown}}")
        self.assertEqual(result["unknown"], ["unknown"])
        self.assertEqual(result["missing"], ["stage_label"])
        self.assertEqual(result["allowed"], ["stage_label"])
        self.assertIsNot(result["allowed"], prompts.ACTION_VARIABLE_SPECS["planning.stage"]["allowed_vars"])
        self.assertEqual(prompts.validate_template_variables(
            "planning.stage", "{{stage_label}}")["allowed"], ["stage_label"])
        catalog = prompts.prompt_workshop_catalog(book.conn)
        specs = catalog["action_specs"]
        if not isinstance(specs, dict):
            self.fail("动作变量目录格式不正确")
        for key in ("allowed_vars", "required_vars"):
            self.assertIsNot(specs["planning.stage"][key], prompts.ACTION_VARIABLE_SPECS["planning.stage"][key])
        suites = catalog["suites"]
        if not isinstance(suites, list) or not suites:
            self.fail("套装目录为空或格式不正确")
        for public, internal in zip(suites, prompts.CURATED_PROMPT_SUITES, strict=True):
            for key in ("tags", "sources"):
                self.assertEqual(public[key], internal[key])
                self.assertIsNot(public[key], internal[key])
            for action, template in public["templates"].items():
                variables = prompts.validate_template_variables(action, template)
                self.assertFalse(variables["missing"] or variables["unknown"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
