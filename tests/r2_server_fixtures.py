"""Regression tests for source identity, record validation and scoped event replay."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stderr
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_analysis, moyu_import, moyu_publication, moyu_studio_ext, server


moyu_studio_ext.install(server)


class QuietHandler(server.Handler):
    def log_message(self, format, *args):
        pass


class ServerBoundaries(unittest.TestCase):
    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-r2-server-")))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(home), "MOYU_DB": str(home / "book.db"),
            "MOYU_BACKUP_DIR": str(home / "backup"), "MOYU_CREDENTIALS_DIR": str(home / "private"),
        }, clear=True))
        self.enterContext(patch.object(server, "DB_PATH", home / "book.db"))
        provider = self.enterContext(patch.object(server, "call_ai_provider", side_effect=AssertionError("external call")))
        self.addCleanup(provider.assert_not_called)
        server.init_db()
        self.http = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler))
        worker = threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 3)
        self.addCleanup(self.http.shutdown)
        self.state = self.request("/api/state", method="GET")
        self.chapter = self.state["chapters"][0]

    def raw_request(self, path, payload=None, status=200, *, project=None, branch=None, method="POST", headers=None):
        params = {"Content-Type": "application/json", **(headers or {})}
        if project:
            params["X-Moyu-Project"] = project
        if branch:
            params["X-Moyu-Branch"] = branch
        body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
        with closing(HTTPConnection("127.0.0.1", self.http.server_port, timeout=10)) as client:
            client.request(method, path, body, params)
            response = client.getresponse()
            raw = response.read()
            self.assertEqual(response.status, status, (path, raw[:300]))
            return response.getheader("Content-Type", ""), raw

    def request(self, path, payload=None, status=200, **options):
        content_type, raw = self.raw_request(path, payload, status, **options)
        self.assertIn("application/json", content_type)
        decoded = json.loads(raw)
        if not isinstance(decoded, dict):
            self.fail("expected a JSON object")
        return decoded

    def snapshot(self):
        with closing(server.connect()) as conn:
            return server.hash_text("\n".join(conn.iterdump()))

    def reject(self, path, data, status=400, **options):
        before = self.snapshot()
        reply = self.request(path, data, status, **options)
        self.assertIn("error", reply)
        self.assertEqual(self.snapshot(), before, path)
        return reply

    def candidate(self, task="continue"):
        job = self.request("/api/ai", {"task": task, "chapter_id": self.chapter["id"]})
        self.assertEqual(job["mode"], "offline")
        source = job["source"]
        request = {**source, "decision": "edited", "expected_head": self.state["head_revision"]}
        if task == "continue":
            request["replacement"] = "\n\n这是作者的补充。"
        else:
            request["structured"] = job["structured"]
        return job["ai_run_id"], request

    def test_checks_without_a_relevant_story_review_do_not_read_the_full_manuscript(self):
        pid, bid = server.project_id(), server.branch_id()
        scope = {"project_id": pid, "branch_id": bid}
        empty = {"issues": [], "dependencies": []}
        with closing(server.connect()) as db, db:
            moyu_analysis.ensure_tables(db)
            with patch.object(moyu_analysis, "_current_sources", wraps=moyu_analysis._current_sources) as load:
                self.assertEqual(moyu_analysis.review_publication_gate(db, scope), empty)
                load.assert_not_called()
                other = server.create_chapter(db, {"title": "未涉及的章", "body": "下一章。"})
                db.execute(
                    "INSERT INTO app_story_review(id,project_id,branch_id,chapter_id,source_revision_id,chapter_hash,"
                    "review_key,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    ("other_review", pid, bid, other, "previous", "old", "other", "{}", server.now(), server.now()),
                )
                load.reset_mock()
                self.assertEqual(moyu_analysis.review_publication_gate(db, scope, self.chapter["id"]), empty)
                load.assert_not_called()
                with patch.object(moyu_analysis, "_current_sources", side_effect=RuntimeError("需核对正文")):
                    for target in (None, other):
                        with self.assertRaisesRegex(RuntimeError, "需核对正文"):
                            moyu_analysis.review_publication_gate(db, scope, target)

    def test_semantic_sources_are_loaded_once_per_book_read_and_refreshed_on_the_next(self):
        pid, bid = server.project_id(), server.branch_id()
        with closing(server.connect()) as db, db:
            first = self.chapter["id"]
            server.update_chapter(db, first, {"body": "东桥下藏着一张船票。\n" * 10, "status": "完成"})
            other = server.create_chapter(db, {"title": "下一章", "body": "她顺着河岸向上游走去。\n" * 10, "status": "完成"})
            for cid in (first, other):
                context, chapter = server.ai_context(db, cid, task="semantic_review")
                scope = {"project_id": pid, "branch_id": bid, "sent_context": context}
                moyu_analysis.save_review(db, scope, chapter, None, {"findings": [], "uncertainties": []})
            reviews = [server.review_chapter(db, cid) for cid in (first, other)]
            loaded = []
            original = moyu_analysis._current_sources

            def read_sources(conn, scope):
                chapters, revisions = original(conn, scope)
                loaded.append(chapters[other]["body"])
                return chapters, revisions

            with patch.object(moyu_analysis, "_current_sources", side_effect=read_sources):
                rows = server.chapter_rows(db)
                self.assertTrue(all(r["review_valid"] for r in rows))
                self.assertEqual([r["review"] for r in rows], reviews)
                self.assertEqual(loaded, [rows[1]["body"]])
                updated = rows[1]["body"].replace("上游", "下游")
                server.update_chapter(db, other, {"body": updated})
                loaded.clear()
                refreshed = server.chapter_rows(db)
                self.assertEqual(loaded, [updated])
                self.assertTrue(refreshed[0]["review_valid"])
                self.assertFalse(refreshed[1]["review_valid"])
                self.assertEqual(refreshed[1]["body"], updated)

    def test_invalid_legacy_review_shape_does_not_prevent_opening_a_book(self):
        for broken in ("null", "[]", "false", '"旧资料"'):
            with self.subTest(value=broken):
                with closing(server.connect()) as db, db:
                    db.execute("UPDATE app_chapter_meta SET review_status='passed',review_json=? WHERE chapter_id=?",
                               (broken, self.chapter["id"]))
                saved = self.request("/api/state", method="GET")["chapters"][0]
                self.assertEqual(saved["review_status"], "unreviewed")
                self.assertFalse(saved["review_valid"])
                self.assertEqual(saved["review"], {})
                self.assertEqual(saved["body"], self.chapter["body"])

    def test_save_checks_each_declared_revision_and_version_before_writing(self):
        current = self.state
        path = "/api/state"
        head = current["head_revision"]
        self.assertIsInstance(head, str)
        self.assertTrue(head)
        draft = {**current, "expected_head": head,
                 "project": {**current["project"], "summary": "手动修改的内容"}}
        headers = {"X-Moyu-Branch-Expected-Head": head, "X-Moyu-Expected-Head": str(current["version"])}
        for changes, overrides, status in (
            ({}, {"X-Moyu-Branch-Expected-Head": "rev_previous"}, 400),
            ({"expected_head": "rev_previous"}, {}, 400),
            ({"expected_head": None}, {}, 400),
            ({"expected_head": True}, {}, 400),
            ({"version": True}, {}, 400),
            ({"version": current["version"] + 1}, {}, 409),
            ({}, {"X-Moyu-Expected-Head": str(current["version"] + 1)}, 409),
            ({"expected_head": "rev_previous"}, {"X-Moyu-Branch-Expected-Head": "rev_previous"}, 409),
        ):
            with self.subTest(changes=changes, overrides=overrides):
                self.reject(path, {**draft, **changes}, method="PUT", headers={**headers, **overrides}, status=status)
        saved = self.request(path, draft, method="PUT", headers=headers)
        self.assertEqual(saved["project"]["summary"], draft["project"]["summary"])
        self.assertEqual(self.request(path, method="GET")["project"]["summary"], draft["project"]["summary"])


    def _editorial_wait(self, change, status, *, newer=False, break_reply=False):
        text = "河面有一艘小船。潮水退去，旧码头下露出了字迹。\n" * 5
        self.chapter["body"] = text
        draft = self.request("/api/state", self.state, method="PUT")
        cid = self.chapter["id"]
        sent = []

        def finish(audit, **kwargs):
            sent.append(kwargs["chapter"]["id"])
            if newer:
                with closing(server.connect()) as db, db:
                    newer_review = server.review_chapter(db, cid)
                    self.assertEqual(newer_review["status"], "needs_revision")
            elif change:
                current = self.request("/api/state", method="GET")
                self.assertEqual(current["version"], draft["version"])
                change(current)
                self.request("/api/state", current, method="PUT")
            return {
                **audit, "metrics": {**audit["metrics"], "net_chars": len(text.strip())},
                "part": object() if break_reply else "",
                "executive_editor": {"verdict": "approve"}, "recommend_rewrite": False, "total_score": 98,
            }

        with (
            patch.object(moyu_studio_ext, "_resolve_role_runtime_config", return_value={"model": "temporary"}),
            patch.object(moyu_studio_ext, "_fuse_ai_editorial_audit", side_effect=finish),
        ):
            result = self.request("/api/studio/editorial-audit", {
                "text": text, "chapter_id": cid, "task": "polish", "force_ai_audit": True,
            }, status)
        self.assertEqual(sent, [cid])
        latest = self.request("/api/state", method="GET")
        self.assertEqual(latest["chapters"][0]["body"], text)
        if newer:
            self.assertNotIn("chapter_review", result)
            self.assertTrue(latest["chapters"][0]["review_valid"])
            self.assertEqual(latest["chapters"][0]["review"]["review_kind"], "basic_rules")
            self.assertEqual(latest["chapters"][0]["review_status"], "needs_revision")
        elif break_reply:
            self.assertIn("error", result)
            self.assertEqual(latest["chapters"][0]["review"], {})
            self.assertFalse(latest["chapters"][0]["review_valid"])
        elif not change:
            self.assertEqual(result["chapter_review"]["review_status"], "passed")
            self.assertTrue(latest["chapters"][0]["review_valid"])
            self.assertEqual(latest["version"], draft["version"])
        else:
            self.assertIn("重新审", result["error"])
            self.assertNotIn("chapter_review", result)
            self.assertEqual(latest["chapters"][0]["review_status"], "unreviewed")
            self.assertFalse(latest["chapters"][0]["review_valid"])
        return latest

    def test_editorial_late_result_cannot_replace_a_newer_review_of_the_same_text(self):
        self._editorial_wait(None, 409, newer=True)

    def test_editorial_unencodable_response_does_not_record_approval(self):
        self._editorial_wait(None, 500, break_reply=True)

    def test_editorial_unchanged_draft_can_be_approved(self):
        self._editorial_wait(None, 200)

    def test_editorial_wait_does_not_attach_old_score_to_a_new_goal(self):
        latest = self._editorial_wait(lambda state: state["chapters"][0].update(chapter_goal="追查那座桥"), 409)
        self.assertEqual(latest["chapters"][0]["chapter_goal"], "追查那座桥")

    def test_editorial_wait_does_not_attach_old_score_after_story_changes(self):
        latest = self._editorial_wait(lambda state: state["project"].update(summary="另一条主线"), 409)
        self.assertEqual(latest["project"]["summary"], "另一条主线")

    def test_archive_steps_reject_changed_chapter_or_plan_before_writing_any_record(self):
        self.chapter.update(body="桥下的竹筏系在旧桩上，退潮的水线还清晰可见。\n" * 6,
                            chapter_goal="寻找渡口", scene_plan="取出地图", pov="第三人称", status="完成")
        draft = self.request("/api/state", self.state, method="PUT")
        cid = self.chapter["id"]
        url = f"/api/chapters/{cid}/commit"
        source = {"version": draft["version"], "revision_id": draft["chapters"][0]["revision_id"]}
        for stage in ("prewrite", "precommit", "postcommit"):
            result = self.request(url, {"stage": stage, "expected_source": source}, 201)
            self.assertEqual(result["status"], "passed")
            self.assertEqual(result["revision_id"], source["revision_id"])
            after = self.request("/api/state", method="GET")
            self.assertGreater(after["version"], source["version"])
            source["version"] = after["version"]
        current = self.request("/api/state", method="GET")
        current["chapters"][0]["chapter_goal"] = "回到旧桥"
        current = self.request("/api/state", current, method="PUT")
        self.assertEqual(current["chapters"][0]["revision_id"], source["revision_id"])
        self.assertGreater(current["version"], source["version"])
        saved = self.request(url + "s", method="GET")
        self.assertEqual(len(saved["commits"]), 3)
        for stage in ("prewrite", "precommit", "postcommit"):
            for wrong in (source, {"version": current["version"], "revision_id": "not-this-chapter"}):
                reply = self.request(url, {"stage": stage, "expected_source": wrong}, 409)
                self.assertIn("稿件已变化", reply["error"])
            for malformed in (None, {}, {**source, "version": False}):
                self.request(url, {"stage": stage, "expected_source": malformed}, 400)
        self.assertEqual(self.request(url + "s", method="GET"), saved)
        self.assertEqual(self.request("/api/state", method="GET")["chapters"], current["chapters"])

    def test_archive_dual_version_checks_must_agree_and_older_clients_can_still_submit(self):
        self.chapter.update(body="钟声回荡，深夜的旧渡口再次呈现在眼前。\n" * 5,
                            chapter_goal="找到渡口", scene_plan="摇铃", pov="第三人称")
        draft = self.request("/api/state", self.state, method="PUT")
        cid = self.chapter["id"]
        url = f"/api/chapters/{cid}/commit"
        source = {"version": draft["version"], "revision_id": draft["chapters"][0]["revision_id"]}
        self.request(url, {"stage": "prewrite"}, 201)
        source["version"] = self.request("/api/state", method="GET")["version"]
        for invalid in ({**source, "revision_id": "other"}, {**source, "version": True}):
            self.request(url, {"stage": "precommit", "complete_on_pass": invalid, "expected_source": source}, 400)
        self.assertEqual(len(self.request(url + "s", method="GET")["commits"]), 1)
        self.assertEqual(self.request("/api/state", method="GET")["chapters"][0]["status"], "草稿")
        approved = self.request(url, {"stage": "precommit", "complete_on_pass": source}, 201)
        self.assertEqual(approved["status"], "passed")
        self.assertEqual(self.request("/api/state", method="GET")["chapters"][0]["status"], "完成")

    def test_workspace_reads_return_committed_data_while_another_writer_is_busy(self):
        routes = ("/api/state", "/api/blueprint", "/api/ai/queue", "/api/ai/queue?compact=1",
                  "/api/ai/status", "/api/writing-agent")
        before = {route: self.request(route, method="GET") for route in routes}
        sent = []
        original_end_headers = QuietHandler.end_headers

        def observe_headers(handler):
            sent.append((handler.path, getattr(handler, "_transaction_conn", None) is None))
            original_end_headers(handler)

        with closing(server.connect()) as writer, patch.object(QuietHandler, "end_headers", observe_headers):
            writer.execute("BEGIN IMMEDIATE")
            writer.execute("UPDATE app_project_meta SET summary=? WHERE project_id=?",
                           ("尚未提交的修改", server.project_id()))
            # No timeout adjustment or timed release. All reads must complete before the writer exits.
            for route in routes:
                self.assertEqual(self.request(route, method="GET"), before[route], route)
                self.assertTrue(writer.in_transaction)
            self.assertEqual(sent, [(route, True) for route in routes])
            writer.rollback()

    def test_workspace_read_stays_on_one_committed_revision(self):
        with closing(server.connect()) as reader, closing(server.connect()) as writer:
            # WAL on this temporary database lets the second connection commit during a snapshot.
            self.assertEqual(reader.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
            server.begin_workspace_read(reader)
            self.assertTrue(reader.in_transaction)
            self.assertEqual(reader.total_changes, 0)
            from backend.moyu_settings import save_settings
            original_status = server.ai_public_settings(reader)
            with writer:
                save_settings(writer, server.project_id(), {"daily_limit": 23})
                writer.execute("UPDATE app_project_meta SET summary=? WHERE project_id=?",
                               ("第二个连接已保存", server.project_id()))
            self.assertEqual(server.state_from_db(reader)["project"], self.state["project"])
            self.assertEqual(server.ai_public_settings(reader), original_status)
            reader.commit()
            self.assertEqual(server.state_from_db(reader)["project"]["summary"], "第二个连接已保存")
            self.assertEqual(server.ai_public_settings(reader)["daily_limit"], 23)
            self.assertEqual(server.ai_public_settings(), server.ai_public_settings(reader))

    def test_workspace_read_initializes_missing_rows_and_keeps_existing_transaction(self):
        with closing(server.connect()) as conn:
            with server.workspace.use_scope("fresh-book", "fresh-branch", "fresh-actor"):
                server.begin_workspace_read(conn)
                book = server.state_from_db(conn)
                self.assertEqual(book["project"]["id"], "fresh-book")
                self.assertEqual(len(book["chapters"]), 1)
                self.assertEqual(len(book["records"]), 2)
                conn.commit()
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("UPDATE app_project_meta SET summary=? WHERE project_id=?",
                         ("外层修改", server.project_id()))
            server.begin_workspace_read(conn)
            self.assertTrue(conn.in_transaction)
            self.assertEqual(server.state_from_db(conn)["project"]["summary"], "外层修改")
            conn.rollback()
            self.assertEqual(server.state_from_db(conn)["project"], self.state["project"])

    def test_scopes_metrics_and_fractional_ratio(self):
        visible, hidden = server.filter_character_states_for_context([
            {"id": "legacy", "knowledge_scope": None}, {"id": "legacy2", "knowledge_scope": 7},
            {"id": "list", "knowledge_scope": {"chapters": [2, 5]}},
            {"id": "branch", "knowledge_scope": {"branches": ["other"]}},
            {"id": "alias", "knowledge_scope": {"branch_ids": ["other"]}},
            {"id": "early", "knowledge_scope": {"available_from": "第5章"}},
            {"id": "current", "knowledge_scope": {"available_from": 3, "branches": ["main"], "chapters": [3]}},
        ], 3, "main")
        self.assertEqual([item["id"] for item in visible], ["legacy", "legacy2", "current"])
        self.assertEqual({item["id"]: item["reasons"] for item in hidden}, {
            "list": ["chapter_scope"], "branch": ["branch_scope"], "alias": ["branch_scope"],
            "early": ["future_reveal"],
        })
        calls = [{"model": "offline-test", "usage": {"total_tokens": 9}}]
        for result in (None, {"provider_calls": []}, {"provider_calls": calls}):
            audit = server.ai_result_metrics({}, "虚构", result)
            self.assertEqual(json.loads(audit[3]), audit[4])
            self.assertEqual(audit[4].get("provider_calls"), calls if result and result.get("provider_calls") else None)
        plain = server.normalize_budgeted_continuation({})
        custom = server.normalize_budgeted_continuation({"round_target_ratio": 1.75})
        if plain is None or custom is None:
            self.fail("an explicit budget must return a configuration")
        self.assertNotIn("round_target_ratio", plain)
        self.assertEqual(custom["round_target_ratio"], 1.75)
        for invalid in (True, "2", float("nan"), float("inf"), 0.5, 11):
            with self.assertRaises(ValueError):
                server.normalize_budgeted_continuation({"round_target_ratio": invalid})

    def test_budget_oversize_integer_has_a_validation_error(self):
        self.reject("/api/ai/queue", {
            "task": "continue", "chapter_id": self.chapter["id"], "defer": True,
            "budgeted_continuation": {"round_target_ratio": 10**350},
        })

    def test_record_patch_retains_previous_values_and_explicit_zero(self):
        event = self.request("/api/events", {"event_type": "fixture"}, 201)
        record = self.request("/api/character-states", {
            "entity_id": self.state["records"][0]["id"], "attribute": "剩余钥匙", "value_json": 1,
            "event_id": event["id"], "valid_start": "2", "valid_end": "5",
            "knowledge_scope_json": {"chapters": [2, 3]},
        }, 201)
        route = "/api/character-states/" + record["id"]
        updated = self.request(route, {"value_json": 0}, method="PATCH")
        self.assertEqual(updated, {**record, "value": 0})
        cleared = self.request(route, {"valid_start": None, "event_id": None}, method="PATCH")
        self.assertEqual(cleared, {**updated, "valid_start": None, "event_id": None})
        for bad in ({"knowledge_scope_json": []}, {"event_id": "missing"}, {"source_assertion_id": "missing"},
                    {"entity_id": None}, {"attribute": ""}):
            self.reject(route, bad, method="PATCH")
        thread = self.request("/api/plot-threads", {"payload_json": {"线索": "桥下"}}, 201)
        self.assertEqual((thread["status"], thread["severity"]), ("open", "medium"))
        route = "/api/plot-threads/" + thread["id"]
        self.assertEqual(self.request(route, {"status": "paid_off"}, method="PATCH"), {**thread, "status": "paid_off"})
        for bad in ({"status": "invalid"}, {"payload_json": []}, {"severity": ""}):
            self.reject(route, bad, method="PATCH")

    def test_invalid_attribute_or_severity_do_not_become_literal_strings(self):
        for invalid in (None, [], True):
            with self.subTest(field="attribute", value=invalid):
                self.reject("/api/character-states", {"entity_id": self.state["records"][0]["id"], "attribute": invalid})
            with self.subTest(field="severity", value=invalid):
                self.reject("/api/plot-threads", {"severity": invalid})

    def test_no_missing_or_invalid_replacement_can_be_saved(self):
        run, payload = self.candidate()
        path = "/api/ai/runs/" + run + "/apply"
        no_text = dict(payload)
        no_text.pop("replacement")
        for bad in ({"range": ["bad"]}, {"decision": []}, {"replacement": None}, {"replacement": {}}):
            with self.subTest(field=bad):
                self.reject(path, {**payload, **bad})
        self.reject(path, no_text)
        result = self.request(path, payload)
        self.assertEqual(result["chapter"]["body"], self.chapter["body"] + payload["replacement"])

    def test_corrupt_saved_source_is_never_rebuilt_from_current_chapter(self):
        run, payload = self.candidate()
        path = "/api/ai/runs/" + run + "/apply"
        with closing(server.connect()) as conn, conn:
            consent = json.loads(conn.execute("SELECT consent_json FROM ai_run WHERE id=?", (run,)).fetchone()[0])
            consent["source"].pop("source_revision_id")
            conn.execute("UPDATE ai_run SET consent_json=? WHERE id=?", (server.json_text(consent), run))
        self.reject(path, payload)

    def test_empty_edited_structure_never_applies_the_unedited_scene(self):
        run, payload = self.candidate("scene")
        path = "/api/ai/runs/" + run + "/apply"
        for invalid in ({"goal": "不完整"}, {}, None, []):
            with self.subTest(value=invalid):
                self.reject(path, {**payload, "structured": invalid})
        self.assertTrue(self.request(path, payload)["applied"])

    def test_http_logging_keyword_and_export_override(self):
        handler = object.__new__(server.Handler)
        handler.client_address = ("127.0.0.1", 1)
        output = io.StringIO()
        with redirect_stderr(output):
            handler.log_message(format="ready")
            handler.log_message("wrote %d", 3)
        self.assertIn("ready", output.getvalue())
        self.assertIn("wrote 3", output.getvalue())
        for fmt in ("epub", "markdown", "manifest"):
            self.reject("/api/export/" + fmt, None, method="GET", headers={"X-Moyu-Export-Override": "%FF"})
        before = self.snapshot()
        manifest = self.request("/api/export/manifest", method="GET")
        self.assertEqual(manifest["chapter_count"], 1)
        self.assertEqual(self.snapshot(), before)
        self.reject("/api/export/epub", None, 409, method="GET")
        content_type, raw = self.raw_request(
            "/api/export/markdown", method="GET", headers={"X-Moyu-Export-Override": "author approved"})
        self.assertIn("text/markdown", content_type)
        self.assertIn(self.chapter["body"], raw.decode("utf-8"))

    def test_assistant_validates_query_and_keeps_polish_selection(self):
        for invalid in ([], None, False, " ", "长" * 2001):
            self.reject("/api/assistant/query", {"query": invalid})
        item = self.request("/api/assistant/query", {
            "query": "请润色", "chapter_id": self.chapter["id"], "source": {"range": {"start": 1, "end": 3}},
        })
        confirm = {"confirm": True, "token": item["proposal"]["token"], "defer": True}
        job = self.request("/api/assistant/confirm", confirm, 202)["job"]
        self.assertEqual(job["source"]["range"], {"start": 1, "end": 3, "quote": self.chapter["body"][1:3]})
        retry = self.request("/api/assistant/confirm", confirm)
        self.assertTrue(retry["idempotent"])
        self.assertEqual(job["id"], retry["job"]["id"])

    def test_malformed_source_never_expands_to_a_whole_chapter(self):
        for raw in ([], False, ""):
            with self.subTest(source=raw):
                self.reject("/api/ai/queue", {
                    "task": "polish", "chapter_id": self.chapter["id"], "defer": True, "source": raw,
                })

    def test_missing_review_source_never_starts_a_job(self):
        body = {"chapter_id": self.chapter["id"], "task": "polish", "defer": True, "review_source": {}}
        with patch.object(moyu_analysis, "review_repair_source", return_value={"source": None}):
            rejected = self.reject("/api/ai/queue", body, 409)
        self.assertEqual(rejected["code"], "review_source_mismatch")

    def test_missing_assertion_detail_rolls_back_review_and_event(self):
        name = "林晓"
        self.request("/api/records", {"type": "人物", "name": name}, 201)
        memory = self.request("/api/memory", {
            "status": "accepted", "type": "人物", "name": name, "source_chapter_id": self.chapter["id"],
            "source_quote": self.chapter["body"], "source_start": 0, "source_end": len(self.chapter["body"]),
        }, 201)
        route = "/api/assertions/" + memory["assertion_id"]
        original = self.request(route, method="GET")
        for rows in ([None], [original, None]):
            with self.subTest(after_update=len(rows) == 2), patch.object(server, "assertion_detail", side_effect=rows):
                self.reject(route + "/review", {"state": "candidate"}, 409)
        self.assertEqual(self.request(route, method="GET"), original)
        accepted = self.request(route + "/review", {"state": "candidate", "reason": "留待复查"})
        self.assertEqual((accepted["state"], accepted["review_reason"]), ("candidate", "留待复查"))

    def test_decision_requires_task_id(self):
        for invalid in (None, True, [], "", 33):
            problem = self.reject("/api/ai/decision", {"ai_run_id": invalid, "decision": "rejected"})
            self.assertIn("AI run id", problem["error"])
        run, _ = self.candidate()
        decision = self.request("/api/ai/decision", {"ai_run_id": run, "decision": "rejected"}, 201)
        self.assertEqual(decision["author_decision"], "rejected")

    def test_simultaneous_replay_in_one_book_is_exactly_once(self):
        key = "repeat-in-one-book"
        body = {"idempotency_key": key, "payload": {"note": "相同事件", "round": 1}}
        ready = threading.Barrier(2, timeout=10)

        def submit():
            ready.wait()
            with closing(HTTPConnection("127.0.0.1", self.http.server_port, timeout=10)) as client:
                client.request("POST", "/api/events", server.json_text(body).encode(), {"Content-Type": "application/json"})
                response = client.getresponse()
                return response.status, json.loads(response.read())

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(submit) for _ in range(2)]
            replies = [f.result(timeout=15) for f in futures]
        self.assertEqual(sorted((code, item["idempotent"]) for code, item in replies), [(200, True), (201, False)])
        self.assertEqual(replies[0][1]["id"], replies[1][1]["id"])
        before = self.snapshot()
        self.assertTrue(self.request("/api/events", body)["idempotent"])
        self.assertEqual(self.snapshot(), before)
        with closing(server.connect()) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM event_log WHERE idempotency_key=?", (key,)).fetchone()[0], 1)

    def test_duplicate_key_cannot_acknowledge_another_book(self):
        other = self.request("/api/projects", {"title": "同名事件的另一本书"}, 201)["project"]["id"]
        self.reject("/api/events", {"expected_head": "stale-head"}, 409, project=other)
        body = {"event_type": "story.revised", "idempotency_key": "in-two-books", "payload": {"note": "同名"}}
        first = self.request("/api/events", body, 201)
        reply = self.reject("/api/events", body, 409, project=other)
        self.assertNotIn(first["id"], str(reply))
        self.assertEqual(self.request("/api/events", body)["id"], first["id"])

    def test_duplicate_key_cannot_acknowledge_another_branch(self):
        with closing(server.connect()) as conn, conn:
            conn.execute("INSERT INTO branch VALUES(?,?,?,?,?,?,?)",
                         ("branch-alt", server.project_id(), None, None, None, "active", "{}"))
            with server.workspace.use_scope(server.project_id(), "branch-alt", server.actor_id()):
                server.ensure_seed(conn)
        body = {"event_type": "story.revised", "idempotency_key": "in-two-branches"}
        first = self.request("/api/events", body, 201)
        reply = self.reject("/api/events", body, 409, project=server.project_id(), branch="branch-alt")
        self.assertNotIn(first["id"], str(reply))

    def test_story_links_require_a_live_chapter_in_this_book_and_branch(self):
        other = self.request("/api/projects", {"title": "第二本"}, 201)["project"]["id"]
        foreign = self.request("/api/chapters", {"title": "别书", "body": "乙。"}, 201, project=other)
        with closing(server.connect()) as conn, conn:
            conn.execute("INSERT INTO branch VALUES(?,?,?,?,?,?,?)",
                         ("story-alt", server.project_id(), None, None, None, "active", "{}"))
            with server.workspace.use_scope(server.project_id(), "story-alt", server.actor_id()):
                alternate = server.create_chapter(conn, {"title": "另稿", "body": "丙。"})
        trash = self.request("/api/chapters", {"title": "旧案", "body": "丁。"}, 201)
        self.request("/api/chapters/" + trash["id"], {}, method="DELETE")
        plot = self.request("/api/plot", {"text": "折扇"}, 201)
        for path, fields in (("/api/story/foreshadow-links", {"plot_id": plot["id"]}),
                             ("/api/timeline", {"title": "重逢"})):
            blank = self.request(path, {**fields, "chapter_id": ""}, 201)
            self.assertIsNone(blank["chapter_id"])
            route = path + "/" + blank["id"]
            for invalid in (foreign["id"], alternate, trash["id"], "missing"):
                with self.subTest(route=path, chapter=invalid):
                    self.reject(path, {**fields, "chapter_id": invalid}, 404)
                    self.reject(route, {"chapter_id": invalid, "expected_story": blank}, 404, method="PATCH")
            for invalid in (False, [], 0):
                self.reject(path, {**fields, "chapter_id": invalid})
            updated = self.request(route, {"chapter_id": self.chapter["id"], "expected_story": blank}, method="PATCH")
            self.assertEqual(updated["chapter_id"], self.chapter["id"])
            cleared = self.request(route, {"chapter_id": "", "expected_story": updated}, method="PATCH")
            self.assertIsNone(cleared["chapter_id"])

    def test_old_mislinked_story_hides_foreign_evidence_and_can_be_repaired(self):
        other = self.request("/api/projects", {"title": "第二本"}, 201)["project"]["id"]
        foreign = self.request("/api/chapters", {"title": "异书密札", "body": "不可引用。"}, 201, project=other)
        plot = self.request("/api/plot", {"text": "amberpendant"}, 201)
        path = "/api/foreshadow-links"
        link = self.request(path, {"plot_id": plot["id"], "note": "保留批注"}, 201)
        with closing(server.connect()) as conn, conn:
            foreign_evidence = {"source_chapter_id": foreign["id"], "source_quote": foreign["body"]}
            conn.execute("UPDATE app_foreshadow_link SET chapter_id=?,evidence_json=? WHERE id=?",
                         (foreign["id"], server.json_text(foreign_evidence), link["id"]))
        before = self.snapshot()
        shown, = self.request("/api/story-map", method="GET")["foreshadowing"]
        self.assertEqual(before, self.snapshot())
        self.assertTrue(shown["stale"])
        self.assertIsNone(shown["chapter_title"])
        self.assertNotIn(foreign["body"], server.json_text(shown))
        result, = self.request("/api/search?q=amberpendant", method="GET")["results"]
        self.assertIsNone(result["source_chapter_title"])
        self.assertIsNone(result["source_chapter_id"])
        route = path + "/" + link["id"]
        changed = self.request(route, {"chapter_id": self.chapter["id"], "expected_story": shown}, method="PATCH")
        self.assertEqual((changed["note"], changed["chapter_title"]), ("保留批注", self.chapter["title"]))
        self.assertEqual(changed["evidence"], {})
        self.reject(route, {"expected_story": shown}, 409, method="DELETE")

    def test_plot_search_keeps_distinct_links_and_filters_in_all_search_modes(self):
        path = "/api/story/foreshadow-links"
        plot = self.request("/api/plot", {"text": "lanternkey"}, 201)
        search = "/api/search?q=lanternkey&kind=foreshadow"
        card, = self.request(search, method="GET")["results"]
        self.assertIsNone(card["link_id"])
        expected = {}
        for kind, quote in (("plant", "一枚印章。"), ("develop", "印章在窗台。"), ("payoff", "找到原主。")):
            ch = self.request("/api/chapters", {"title": "旅程" + kind, "body": quote}, 201)
            link = self.request(path, {"plot_id": plot["id"], "kind": kind, "chapter_id": ch["id"],
                                       "source_quote": quote, "source_start": 0, "source_end": len(quote),
                                       "note": kind + "unique"}, 201)
            expected[link["id"]] = (ch["id"], ch["title"])
            self.assertEqual(len(self.request(search, method="GET")["results"]), len(expected))
        for mode in ("bigram", "fts", "none"):
            with self.subTest(mode=mode), patch.object(server, "SEARCH_INDEX_MODE", mode):
                results = self.request(search, method="GET")["results"]
                self.assertEqual({r["id"] for r in results}, {plot["id"]})
                self.assertEqual({r["link_id"]: (r["source_chapter_id"], r["source_chapter_title"])
                                  for r in results}, expected)
                match, = self.request("/api/search?q=developunique", method="GET")["results"]
                self.assertEqual(match["link_kind"], "develop")
                for key, (cid, _) in expected.items():
                    row, = self.request(search + "&chapter_id=" + cid, method="GET")["results"]
                    self.assertEqual(row["link_id"], key)
        self.request(path + "/" + link["id"], {"expected_story": link}, method="DELETE")
        self.assertEqual(len(self.request(search, method="GET")["results"]), 2)
        with closing(server.connect()) as conn:
            self.assertEqual(server.projection_health(conn)["search_index"]["status"], "current")

    def test_archived_plot_is_hidden_and_cannot_receive_or_move_links(self):
        path = "/api/foreshadow-links"
        plot = self.request("/api/plot", {"text": "sleevekey"}, 201)
        active = self.request("/api/plot", {"text": "活跃卡片"}, 201)
        link = self.request(path, {"plot_id": plot["id"]}, 201)
        remaining = self.request(path, {"plot_id": active["id"]}, 201)
        search = "/api/search?q=sleevekey"
        self.assertTrue(self.request(search, method="GET")["results"])
        self.request("/api/plot/" + plot["id"], {}, method="DELETE")
        self.assertEqual(self.request(search, method="GET")["results"], [])
        self.reject(path, {"plot_id": plot["id"]}, 404)
        self.reject(path + "/" + link["id"], {"note": "停用"}, 404, method="PATCH")
        self.reject(path + "/" + link["id"], {"plot_id": active["id"]}, 404, method="PATCH")
        self.reject(path + "/" + remaining["id"], {"plot_id": plot["id"]}, 404, method="PATCH")
        self.reject("/api/plot/" + plot["id"], {"text": "改名"}, 404, method="PATCH")

    def test_deleted_story_source_is_hidden_in_search_then_restored(self):
        ch = self.request("/api/chapters", {"title": "离岛", "body": "旧事。"}, 201)
        plot = self.request("/api/plot", {"text": "moonrune"}, 201)
        self.request("/api/story/foreshadow-links", {"plot_id": plot["id"], "chapter_id": ch["id"]}, 201)
        self.request("/api/story/timeline", {"title": "moonrune", "chapter_id": ch["id"]}, 201)
        search = "/api/search?q=moonrune"
        before = self.request(search, method="GET")["results"]
        self.assertEqual({x["type"] for x in before}, {"timeline", "foreshadow"})
        self.request("/api/chapters/" + ch["id"], {}, method="DELETE")
        hidden = self.request(search, method="GET")["results"]
        self.assertEqual(len(hidden), 2)
        self.assertTrue(all(x["source_chapter_id"] is None and x["source_chapter_title"] is None for x in hidden))
        self.assertFalse(self.request(search + "&chapter_id=" + ch["id"], method="GET")["results"])
        self.request("/api/chapters/" + ch["id"] + "/restore", {})
        restored = self.request(search, method="GET")["results"]
        self.assertEqual(len(restored), 2)
        self.assertTrue(all(x["source_chapter_title"] == ch["title"] for x in restored))


    def test_offline_memory_excludes_nested_dialogue_indirect_speech_and_negation(self):
        for i, name in enumerate(("青璃", "乔木")):
            self.state["records"].append({"id": f"person_{i}", "name": name, "type": "人物", "description": "同伴"})
        self.request("/api/state", self.state, method="PUT")

        def changes(body):
            answer = self.request("/api/studio/chapter-auto-digest",
                                  {"chapter_id": self.chapter["id"], "body": body, "use_ai": False})
            self.assertEqual(answer["source"], "heuristic")
            return answer["ledger_updates"]["character_states"]

        for text in (
            "乔木骗大家说青璃已死。", "乔木谎称青璃已死。", "据说青璃已死。", "乔木转述：青璃身受重伤。",
            "乔木说：“来人说“过河吧！”青璃已死。”", "乔木说：“青璃已死。", "乔木说：“天色已晚。\n青璃已死。”",
            "乔木谎称：‘青璃已死。’", "'青璃已死。'", "「『小心』青璃已死。」", "乔木说青璃已死。",
            "青璃并未身受重伤。", "青璃没有昏迷不醒。", "青璃差点身中剧毒。", "青璃不曾断了一臂。",
            "青璃并没有来到白露港。", "青璃未能获得玄冰剑。", "青璃未能突破到三重境。",
            "青璃是否已死？", "青璃已死吗？", "青璃已死的传闻并不可信。", "青璃已死，那是假消息。",
            "青璃“快躲开！”气绝身亡。", "未曾身亡的青璃在门前。", "「青璃已死。」乔木撒谎道。",
        ):
            with self.subTest(text=text):
                self.assertEqual(changes(text), [])
        for text, want in (
            ("乔木说：“快走！”青璃身受重伤。", "身受重伤"),
            ("乔木说：“来人说“快躲开！”青璃已死。”青璃来到白露港。", "白露港"),
            ("乔木护住青璃，青璃气绝身亡。", "已亡故"),
            ("'青璃已死。'青璃获得玄冰剑。", "玄冰剑"),
            ("乔木说完便走了。青璃身中剧毒。", "身中剧毒"),
            ("青璃身受重伤。乔木说：“青璃已死。", "身受重伤"),
            ("青璃没有昏迷不醒，却身受重伤。", "身受重伤"),
            ("风雨交加，青璃死在山谷。", "已亡故"),
        ):
            with self.subTest(text=text):
                rows = changes(text)
                self.assertEqual([(r["entity_name"], r["value"]) for r in rows], [("青璃", want)])
                self.assertIn(rows[0]["quote"], text)

    def test_offline_memory_binds_life_events_to_unambiguous_people(self):
        names = {name: (name, "人物") for name in ("青璃", "乔木", "小青璃")}
        for text, expected in (
            ("青璃已死的消息是假的。", []),
            ("若青璃已死，灯便会熄。", []),
            ("青璃没在这场事故中身亡。", []),
            ("青璃的父亲已死。", []),
            ("青璃亲眼目睹一人当场身死。", []),
            ("青璃险些因失血过多而身亡。", []),
            ("青璃获救，追赶她的刺客却已死。", []),
            ("乔木道：青璃已死。", []),
            ("乔木造谣道：\n青璃已死。", []),
            ('"天快黑了。\n"青璃已死。"', []),
            ("青璃已死。\n这是乔木编的谎话。", []),
            ("小青璃已死。", [("小青璃", "已亡故")]),
            ("青璃被乔木所杀，当场身死。", [("青璃", "已亡故")]),
            ("青璃身受重伤，乔木气绝身亡。", [("青璃", "身受重伤"), ("乔木", "已亡故")]),
            ("乔木说青璃已死，但青璃只是身受重伤。", [("青璃", "身受重伤")]),
            ("并非青璃身亡，而是乔木气绝身亡。", [("乔木", "已亡故")]),
        ):
            with self.subTest(text=text):
                found = moyu_studio_ext._extract_modern_draft_states(text, names)
                self.assertEqual([(row["entity_name"], row["value"]) for row in found], expected)
                self.assertTrue(all(row["quote"] in text for row in found))

    def test_offline_memory_backfill_keeps_latest_plot_stage_and_all_distinct_sources(self):
        plot = self.request("/api/plot", {"text": "旧灯盏"}, 201)
        for name in ("试灯", "灯灭"):
            self.request("/api/chapters", {"title": name, "body": "天晚。"}, 201)
        chapters = self.request("/api/state", method="GET")["chapters"]

        def commit(index, action, use_text=False):
            target = {"plot_text": plot["text"]} if use_text else {"plot_id": plot["id"]}
            ch = chapters[index]
            result = self.request("/api/studio/world-ledger/commit", {
                "chapter_id": ch["id"], "expected_revision_id": ch["revision_id"],
                "foreshadow_updates": [{**target, "action": action, "note": ch["title"]}],
            })
            return result["committed"]["foreshadow_updates"]

        def stage():
            with closing(server.connect()) as db:
                return db.execute("SELECT stage FROM app_plot_item WHERE id = ?", (plot["id"],)).fetchone()[0]

        self.assertEqual(commit(2, "回收"), 1)
        self.assertEqual(stage(), "payoff")
        for index, action in ((0, "埋下"), (1, "develop")):
            self.assertEqual(commit(index, action, index == 0), 1)
            self.assertEqual(commit(index, action), 0)
            with self.subTest(index=index):
                self.assertEqual(stage(), "payoff")
        with closing(server.connect()) as db:
            links = db.execute("SELECT chapter_id, kind FROM app_foreshadow_link WHERE plot_id = ?", (plot["id"],))
            self.assertCountEqual([tuple(row) for row in links],
                                  [(c["id"], kind) for c, kind in zip(chapters, ("plant", "develop", "payoff"), strict=True)])
        # 作者明确操作看板时仍可撤回自动判断。
        adjusted = self.request("/api/plot/" + plot["id"], {"stage": "setup"}, method="PATCH")
        self.assertEqual(adjusted["stage"], "setup")
        self.assertEqual(stage(), "setup")

    def test_offline_memory_plot_progress_never_resets_during_reverse_entry(self):
        plot = self.request("/api/plot", {"text": "碎银"}, 201)
        self.request("/api/chapters", {"title": "小城", "body": "夜幕。"}, 201)
        chapters = self.request("/api/state", method="GET")["chapters"]
        for index, action, want in ((1, "develop", "develop"), (0, "setup", "develop"), (1, "payoff", "payoff")):
            ch = chapters[index]
            reply = self.request("/api/studio/world-ledger/commit", {
                "chapter_id": ch["id"], "expected_revision_id": ch["revision_id"],
                "foreshadow_updates": [{"plot_id": plot["id"], "action": action}],
            })
            self.assertEqual(reply["committed"]["foreshadow_updates"], 1)
            with self.subTest(index=index, action=action), closing(server.connect()) as db:
                result = db.execute("SELECT stage FROM app_plot_item WHERE id = ?", (plot["id"],)).fetchone()
                self.assertEqual(result[0], want)

    def test_plot_changes_block_stale_source_and_card_edits_without_writes(self):
        original = self.request("/api/plot", {"text": "第一把钥匙"}, 201)
        card = "/api/plot/" + original["id"]
        path = "/api/story/foreshadow-links"
        form = {"plot_id": original["id"], "expected_plot": original}
        link = self.request(path, {**form, "note": "初稿"}, 201)
        route = path + "/" + link["id"]
        fresh = self.request(card, {"text": "第二把钥匙", "expected_plot": original}, method="PATCH")
        self.reject(path, form, 409)
        self.reject(route, {**form, "note": "旧表单", "expected_story": link}, 409, method="PATCH")
        self.reject(card, {"expected_plot": original, "stage": "develop"}, 409, method="PATCH")
        self.reject(card, {"expected_plot": original}, 409, method="DELETE")
        for stale in (None, {}, {**fresh, "stage": "payoff"}, {**fresh, "id": "wrong"}):
            self.reject(path, {**form, "expected_plot": stale}, 409)
        confirmed = self.request(route, {"expected_plot": fresh, "expected_story": link, "note": "新稿"},
                                 method="PATCH")
        self.assertEqual(confirmed["note"], "新稿")
        self.reject(route, {"expected_plot": fresh, "expected_story": link, "note": "旧稿"}, 409, method="PATCH")
        promoted = self.request(card, {"expected_plot": fresh, "stage": "develop"}, method="PATCH")
        self.assertEqual(promoted["text"], fresh["text"])
        self.request(card, {"expected_plot": promoted}, method="DELETE")


    def test_replay_checks_payload_and_preserves_zero(self):
        body = {"event_type": "story.revised", "aggregate_id": "test", "idempotency_key": "repeat-choice",
                "payload": {"note": "第二版", "count": 0}}
        first = self.request("/api/events", body, 201)
        for changed in ({"payload": {"note": "第二版", "count": False}},
                        {"payload": {"note": "第三版", "count": 0}},
                        {"aggregate_id": "other"}, {"event_type": "story.imported"}):
            with self.subTest(change=changed):
                self.reject("/api/events", {**body, **changed}, 409)
        reordered = {**body, "payload": {"count": 0, "note": "第二版"}}
        self.assertEqual(self.request("/api/events", reordered)["id"], first["id"])
        big_counter = {**body, "idempotency_key": "large-number", "payload": {"count": 2**56}}
        self.request("/api/events", big_counter, 201)
        self.reject("/api/events", {**big_counter, "payload": {"count": 2**56 + 1}}, 409)

    def test_never_count_an_authors_boolean_state_as_the_number_zero(self):
        person = next(item for item in self.state["records"] if item["type"] == "人物")
        scope = {"project_id": server.project_id(), "branch_id": server.branch_id(),
                 "actor_id": server.actor_id(), "records": self.state["records"]}
        quote = self.chapter["body"]
        evidence = {"source_chapter_id": self.chapter["id"], "source_quote": quote,
                    "source_start": 0, "source_end": len(quote)}
        item = {"kind": "character_state", "name": "剩余钥匙", "note": "钥匙已用完。",
                "attribute": "库存", "value": {"count": 0}, "subject_name": person["name"],
                "epistemic_mode": "world_truth", "known_by": [person["id"]], **evidence}
        raw = {"summary": {"text": "暂时没有钥匙。", "evidence": [evidence]},
               "handoff": {"text": "去找另一把。", "evidence": [evidence]}, "candidates": [item]}
        with closing(server.connect()) as conn, conn:
            analysis = moyu_analysis.save_analysis(conn, scope, self.chapter, None, raw)
            decision = {"candidate_id": analysis["candidates"][0]["id"], "decision": "accepted"}
            approved = moyu_analysis.decide_analysis(
                conn, scope, analysis["id"],
                {"source_revision_id": analysis["source_revision_id"], "chapter_hash": analysis["chapter_hash"],
                 "decisions": [decision]},
                {"apply_candidate": server.apply_analysis_candidate},
            )["candidates"][0]
            artifacts = server.reuse_analysis_candidate(conn, scope, approved)
            self.assertEqual(artifacts, approved["artifacts"])
        with closing(server.connect()) as conn:
            # A synthetic damaged legacy approval must not create duplicate memory.
            conn.execute("UPDATE app_chapter_analysis SET payload_json=? WHERE id=?",
                         ('{"candidates":null}', analysis["id"]))
            with self.assertRaises(moyu_analysis.AnalysisConflict):
                server.reuse_analysis_candidate(conn, scope, approved)
            conn.rollback()
        self.request("/api/character-states/" + artifacts["character_state_id"],
                     {"value_json": {"count": False}}, method="PATCH")
        before = self.snapshot()
        with closing(server.connect()) as conn, self.assertRaises(moyu_analysis.AnalysisConflict):
            server.reuse_analysis_candidate(conn, scope, approved)
        self.assertEqual(self.snapshot(), before)

    def test_zero_goal_survives_whole_book_save(self):
        book = self.request("/api/projects", {"title": "不设目标字数", "goal": 0}, 201)["project"]
        state = self.request("/api/state", project=book["id"], method="GET")
        self.assertEqual(state["project"]["goal"], 0)
        state["project"]["summary"] = "新的简介。"
        saved = self.request("/api/state", state, project=book["id"], method="PUT")
        self.assertEqual(saved["project"]["goal"], 0)

    def creation(self):
        return {
            "title": "潮汐", "creation_key": "once-537", "initial_rule": "时间从东面升起。",
            "initial_profile": {"protagonist": "方舟", "target_chapters": 51, "channel": "女频",
                                "charter": {"genre": "悬疑", "channel": "female", "platform": "jinjiang"}},
        }

    def test_creation_rolls_back_the_whole_book_including_rules_and_profile(self):
        before = self.snapshot()
        for payload in [
            {"initial_profile": []}, {"initial_profile": {"charter": "打字错误"}},
            {"initial_profile": {"title": "冲突书名"}}, {"initial_profile": {"target_chapters": -1}},
            {"initial_rule": {}}, {"initial_rule": "规则" * 4001}, {"creation_key": ["x"]},
        ]:
            with self.subTest(field=list(payload)):
                self.reject("/api/projects", {**self.creation(), **payload})
        original = server.records_store.write_scope

        def after_rule(*args):
            original(*args)
            raise OSError("test could not save the rule")

        with patch.object(server.records_store, "write_scope", side_effect=after_rule):
            self.reject("/api/projects", self.creation(), 500)
        self.assertEqual(self.snapshot(), before)
        saved = self.request("/api/projects", self.creation(), 201)
        self.assertEqual([c["description"] for c in saved["state"]["records"]], ["时间从东面升起。"])

    def test_two_new_book_submissions_return_the_same_project_and_single_charter(self):
        data = self.creation()
        ready = threading.Barrier(2, timeout=10)

        def submit():
            ready.wait()
            with closing(HTTPConnection("127.0.0.1", self.http.server_port, timeout=10)) as client:
                client.request("POST", "/api/projects", server.json_text(data).encode(), {"Content-Type": "application/json"})
                response = client.getresponse()
                return response.status, json.loads(response.read())

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(submit) for _ in range(2)]
            replies = [f.result(timeout=15) for f in futures]
        self.assertEqual(sorted(code for code, _ in replies), [200, 201])
        ids = {item["project"]["id"] for _, item in replies}
        self.assertEqual(len(ids), 1)
        pid = ids.pop()
        self.assertEqual(self.request("/api/state", method="GET")["records"], self.state["records"])
        saved = self.request("/api/state", method="GET", project=pid)
        self.assertEqual([c["description"] for c in saved["records"]], [data["initial_rule"]])
        with closing(server.connect()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM project WHERE name='潮汐'").fetchone()[0], 1)
            self.assertEqual(conn.execute(
                "SELECT count(*) FROM app_studio_wiki_note WHERE project_id=? AND slug='__charter__'", (pid,)
            ).fetchone()[0], 1)
            self.assertEqual(tuple(conn.execute(
                "SELECT protagonist,target_chapters FROM app_studio_project_profile WHERE project_id=?", (pid,)
            ).fetchone()), ("方舟", 51))

    def test_creation_retry_rejects_a_different_book_or_payload_and_never_overwrites_edits(self):
        data = self.creation()
        item = self.request("/api/projects", data, 201)
        owner = item["project"]["id"]
        state = item["state"]
        state["chapters"][0]["body"] = "刚在另一个窗口写好。"
        self.request("/api/state", state, method="PUT", project=owner)
        self.reject("/api/projects", {**data, "initial_rule": "另一个约束"}, 409)
        self.reject("/api/projects", data, 409, project=owner)
        duplicate = self.request("/api/projects", dict(reversed(list(data.items()))))
        self.assertTrue(duplicate["idempotent"])
        self.assertEqual(duplicate["project"]["id"], owner)
        self.assertEqual(duplicate["state"]["chapters"][0]["body"], "刚在另一个窗口写好。")
        self.assertNotEqual(self.request("/api/projects", {**data, "creation_key": "new-538"}, 201)["project"]["id"], owner)

    def test_cancelled_reply_finishes_one_transaction_and_stops_sending(self):
        for failure in (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            for place in ("headers", "body"):
                with self.subTest(failure=failure, place=place):
                    handler = object.__new__(QuietHandler)
                    handler.close_connection = False
                    with (patch.object(handler, "finish_transaction") as finish,
                          patch.object(handler, "send_response") as status,
                          patch.object(handler, "send_header"), patch.object(handler, "end_headers") as end,
                          patch.object(handler, "wfile", Mock(), create=True) as out):
                        if place == "headers":
                            end.side_effect = failure
                            handler.send_json(200, {"ok": True})
                            out.write.assert_not_called()
                        else:
                            out.write.side_effect = failure
                            handler.send_bytes(200, b"test", "application/zip", "test.zip")
                            out.write.assert_called_once_with(b"test")
                        self.assertTrue(handler.close_connection)
                        finish.assert_called_once_with(200)
                        status.assert_called_once_with(200)

    def test_real_commit_error_is_not_confused_with_disconnect(self):
        handler = object.__new__(QuietHandler)
        with (patch.object(handler, "finish_transaction", side_effect=OSError("cannot save")),
              patch.object(handler, "send_response") as response,
              self.assertRaisesRegex(OSError, "cannot save")):
            handler.send_json(200, {"ok": True})
        response.assert_not_called()

    def test_shelf_uses_editor_codepoints_on_latest_active_chapters_only(self):
        data = self.state
        data["chapters"] = [self.chapter]
        self.chapter["body"] = " \u3000暮色\t𠮷🌊\r\n\n\u00a0\ufeff\u2028\u2029"
        saved = self.request("/api/state", data, method="PUT")
        for label, text, count in (("初稿", None, 4), ("修订", "\u1680舟\u2009行\n\u202f远😀", 4),
                                   ("组字", "\u001c\u0085A\u0301🐈\u200d⬛", 7), ("空章", "\n\u3000", 0)):
            with self.subTest(label=label):
                if text is not None:
                    saved["chapters"][0]["body"] = text
                    saved = self.request("/api/state", saved, method="PUT")
                for url in ("/api/projects", "/api/studio/projects/hub"):
                    results = self.request(url, method="GET")["projects"]
                    project = next(row for row in results if row["id"] == server.project_id())
                    self.assertEqual((project["chapter_count"], project["characters"]), (1, count))
        self.assertEqual(self.request("/api/state", method="GET")["chapters"][0]["body"], "\n\u3000")

    def save_two_volumes(self):
        before = self.request("/api/blueprint", method="GET")
        volumes = [
            {"id": "vol_old", "title": "旧卷", "chapters": [
                {"id": "plan_later", "title": "尚未建章的旧计划", "goal": "留到以后"}]},
            {"id": "vol_new", "title": "续卷", "chapters": [
                {"id": "pl_a", "title": "新章一", "goal": "找钥匙"},
                {"id": "pl_b", "title": "新章二", "goal": "开门", "scenes": [{"title": "雨夜"}]}]},
        ]
        return self.request("/api/blueprint", {"expected_version": before["version"],
                            "blueprint": {"volumes": volumes}}, method="PUT")

    def test_append_only_builds_last_volume_and_retry_preserves_edits_and_history(self):
        original = self.state["chapters"]
        bp = self.save_two_volumes()
        path = "/api/blueprint/materialize"
        reply = self.request(path, {"expected_version": bp["version"], "append_volume_id": "vol_new"})
        full = reply["state"]["chapters"]
        self.assertEqual(len(full), len(original) + 2)
        self.assertEqual([c["id"] for c in full[:-2]], [c["id"] for c in original])
        self.assertEqual([c["plan_id"] for c in full[-2:]], ["pl_a", "pl_b"])
        self.assertEqual(full[-1]["scenes"][0]["title"], "雨夜")
        self.assertNotIn("chapter_id", reply["blueprint"]["volumes"][0]["chapters"][0])
        self.request("/api/chapters/" + full[-1]["id"],
                     {"title": "作者的新标题", "body": "手改正文", "chapter_goal": "不丢改动"}, method="PATCH")
        before = self.snapshot()
        again = self.request(path, {"expected_version": reply["version"], "append_volume_id": "vol_new"})
        last = again["state"]["chapters"][-1]
        self.assertEqual((last["title"], last["body"], last["chapter_goal"]),
                         ("作者的新标题", "手改正文", "不丢改动"))
        self.assertEqual(again["version"], reply["version"])
        self.assertEqual(self.snapshot(), before)

    def test_append_rejects_older_volumes_bad_ids_and_stale_versions_before_writes(self):
        current = self.save_two_volumes()["version"]
        path = "/api/blueprint/materialize"
        for bad in ("vol_old", "missing", "", None, True, []):
            with self.subTest(value=bad):
                self.reject(path, {"expected_version": current, "append_volume_id": bad})
        self.reject(path, {"expected_version": True, "append_volume_id": "vol_new"})
        self.reject(path, {"expected_version": current - 1, "append_volume_id": "vol_new"}, 409)

        route = "/api/blueprint"
        self.reject(route, {"expected_version": current}, method="PUT")
        self.assertEqual(self.request(route, method="GET")["version"], current)

        def store_legacy(plan):
            with closing(server.connect()) as conn, conn:
                conn.execute("UPDATE app_blueprint SET payload_json=? WHERE project_id=? AND branch_id=?",
                             (json.dumps(plan), server.project_id(), server.branch_id()))

        chapter = {"id": "plan_a", "chapter_id": self.chapter["id"], "scenes": [{"id": "scene_a", "title": "旧场景"}]}
        legacy = {"outline": "旧总纲", "volumes": [{"id": "v", "chapters": [chapter]}, {"id": "v2"}]}
        store_legacy(legacy)
        before = self.snapshot()
        expected = server.workspace.validate_blueprint(legacy)
        with patch.object(server.workspace, "identifier", side_effect=AssertionError("read generated an id")):
            for _ in range(2):
                read = self.request(route, method="GET")
                self.assertEqual((read["version"], read["blueprint"]), (current, expected))
            self.assertEqual(self.snapshot(), before)
            for broken in ({"future": "保留"}, {"outline": 3}, {"volumes": None},
                           {"volumes": [{}]}, {"volumes": [{"id": "bad id"}]},
                           {"volumes": [{"id": "v", "chapters": [{"id": "v"}]}]},
                           {"volumes": [{"id": "v", "chapters": [{"id": "c", "chapter_id": None}]}]},
                           {"volumes": [{"id": "v", "chapters": [{"id": "c", "scenes": [{}]}]}]},
                           {"volumes": [{"id": "v", "chapters": [{"id": "c", "future": 1}]}]}):
                with self.subTest(plan=broken):
                    store_legacy(broken)
                    error = self.reject(route, None, 500, method="GET")
                    self.assertIn("规划格式异常", error["error"])
                    self.reject(path, {"expected_version": current})
                    self.reject(route, {"expected_version": current, "blueprint": {}}, method="PUT")
        store_legacy(legacy)
        cleared = self.request(route, {"expected_version": current, "blueprint": {}}, method="PUT")
        self.assertEqual(cleared["version"], current + 1)
        self.assertEqual(cleared["blueprint"], server.workspace.validate_blueprint({}))
        self.assertEqual(self.request(route, method="GET"), cleared)

        version = cleared["version"]
        for index, mode in enumerate(("all", "append", "rolling")):
            with self.subTest(legacy=mode):
                volume_id, plan_id = f"vol_{index}", f"plan_{index}"
                sparse = {"id": plan_id, "title": "渡船", "scenes": [{"id": f"scene_{index}", "title": "码头"}]}
                store_legacy({"volumes": [{"id": "older"}, {"id": volume_id, "chapters": [sparse]}]})
                params = {"expected_version": version}
                if mode != "all":
                    params["append_volume_id"] = volume_id
                if mode == "rolling":
                    params["append_plan_ids"] = [plan_id]
                result = self.request(path, params)
                self.assertEqual(result["version"], version + 1)
                version = result["version"]
                self.assertEqual(result["blueprint"]["volumes"][0]["chapters"], [])
                built, = [c for c in result["state"]["chapters"] if c.get("plan_id") == plan_id]
                self.assertEqual((built["title"], built["scenes"][0]["title"]), ("渡船", "码头"))
                self.assertEqual(result["blueprint"]["volumes"][1]["chapters"][0]["chapter_id"], built["id"])

    def test_rolling_creates_only_requested_new_plans_in_first_volume(self):
        bp = self.save_two_volumes()
        path = "/api/blueprint/materialize"
        tail = self.request(path, {"expected_version": bp["version"], "append_volume_id": "vol_new"})
        first, second = tail["state"]["chapters"][-2:]
        self.request("/api/chapters/" + first["id"],
                     {"body": "后卷手写正文", "title": "作者改过的标题", "chapter_goal": "独立任务"}, method="PATCH")
        payload = tail["blueprint"]
        payload["volumes"][0]["chapters"].append({"id": "pl_roll", "title": "新增章纲"})
        current = self.request("/api/blueprint", {"blueprint": payload, "expected_version": tail["version"]},
                               method="PUT")
        before = self.request("/api/state", method="GET")["chapters"]
        request = {"expected_version": current["version"], "append_volume_id": "vol_old",
                   "append_plan_ids": ["pl_roll"]}
        result = self.request(path, request)
        full = result["state"]["chapters"]
        self.assertEqual([c["id"] for c in full[:-3]], [c["id"] for c in before[:-2]])
        self.assertEqual([c["id"] for c in full[-2:]], [first["id"], second["id"]])
        self.assertEqual((full[-3]["volume_id"], full[-3]["plan_id"]), ("vol_old", "pl_roll"))
        self.assertEqual([c["revision_id"] for c in full[-2:]], [c["revision_id"] for c in before[-2:]])
        self.assertEqual((full[-2]["title"], full[-2]["body"], full[-2]["chapter_goal"]),
                         ("作者改过的标题", "后卷手写正文", "独立任务"))
        self.assertNotIn("chapter_id", result["blueprint"]["volumes"][0]["chapters"][0])
        snapshot = self.snapshot()
        again = self.request(path, {**request, "expected_version": result["version"]})
        self.assertEqual(again["version"], result["version"])
        self.assertEqual(self.snapshot(), snapshot)

    def rolling_preview(self, **options):
        return self.request("/api/studio/conception/chapters",
                            {"mode": "rolling", "count": 2, "force_offline": True, **options})

    def rolling_stages(self, volume, start):
        return self.request("/api/studio/outline/stages/save", {"volume_id": volume, "stages": [
            {"id": "arrival_" + volume, "stage_name": "进城", "start_chapter": start, "end_chapter": start},
            {"id": "chase_" + volume, "stage_name": "追踪", "start_chapter": start + 1, "end_chapter": start + 4},
        ]})["stages"]

    def test_rolling_missing_volume_cannot_silently_target_the_last_one(self):
        self.save_two_volumes()
        self.assertEqual(self.rolling_preview()["volume_id"], "vol_new")
        with patch.object(moyu_studio_ext, "_build_conception_chapters_messages",
                          wraps=moyu_studio_ext._build_conception_chapters_messages) as make_prompt:
            for bad in ("missing", [], False, 0):
                with self.subTest(volume=bad):
                    self.reject("/api/studio/conception/chapters",
                                {"mode": "rolling", "force_offline": True, "volume_id": bad})
            make_prompt.assert_not_called()

    def test_rolling_wrong_or_deleted_stage_never_falls_back_to_auto(self):
        self.save_two_volumes()
        old = self.rolling_stages("vol_old", 1)
        active, _ = self.rolling_stages("vol_new", 1)
        self.request("/api/studio/outline/stages/delete", {"stage_id": active["id"], "expected_stage": active})
        with patch.object(moyu_studio_ext, "_build_conception_chapters_messages",
                          wraps=moyu_studio_ext._build_conception_chapters_messages) as make_prompt:
            for bad in (old[0]["id"], active["id"], "missing", [], False):
                with self.subTest(stage=bad):
                    self.reject("/api/studio/conception/chapters",
                                {"mode": "rolling", "force_offline": True, "volume_id": "vol_new", "stage_id": bad})
            make_prompt.assert_not_called()

    def test_rolling_unmaterialized_plans_inform_but_do_not_number_new_chapters(self):
        start = len(self.state["chapters"]) + 1
        preview = self.rolling_preview()
        self.assertEqual((preview["volume_id"], preview["start_ordinal"]), ("", start))
        self.save_two_volumes()
        self.request("/api/chapters/" + self.chapter["id"], {"title": "尚未建章的旧计划", "body": "手写稿"}, method="PATCH")
        with patch.object(moyu_studio_ext, "_build_conception_chapters_messages",
                          wraps=moyu_studio_ext._build_conception_chapters_messages) as prompt:
            preview = self.rolling_preview(volume_id="vol_old")
        self.assertEqual(preview["start_ordinal"], start)
        self.assertIn("留到以后", prompt.call_args.kwargs["context_summary"])
        self.assertEqual(self.rolling_preview()["start_ordinal"], start)
        self.request("/api/chapters/" + self.chapter["id"], {}, method="DELETE")
        self.assertEqual(self.request("/api/state", method="GET")["chapters"], [])
        self.assertEqual(self.rolling_preview(volume_id="vol_old")["start_ordinal"], 1)

    def test_rolling_earlier_volume_previews_the_actual_insert_and_uses_only_previous_text(self):
        bp = self.save_two_volumes()
        path = "/api/blueprint/materialize"
        current = self.request(path, {"expected_version": bp["version"], "append_volume_id": "vol_new"})
        last_id = current["state"]["chapters"][-1]["id"]
        self.request("/api/chapters/" + last_id, {"body": "后卷结局不应被当成上文。"}, method="PATCH")
        start = len(self.state["chapters"]) + 1
        stages = self.rolling_stages("vol_old", start)
        with patch.object(moyu_studio_ext, "_build_conception_chapters_messages",
                          wraps=moyu_studio_ext._build_conception_chapters_messages) as prompt:
            preview = self.rolling_preview(volume_id="vol_old")
        self.assertEqual(preview["active_stage"]["id"], stages[0]["id"])
        self.assertNotIn("后卷结局不应被当成上文", prompt.call_args.kwargs["context_summary"])
        payload = current["blueprint"]
        payload["volumes"][0]["chapters"].append({"id": "added", "title": preview["chapters"][0]["title"]})
        saved = self.request("/api/blueprint", {"expected_version": current["version"], "blueprint": payload},
                             method="PUT")
        synced = self.request(path, {"expected_version": saved["version"], "append_volume_id": "vol_old",
                                     "append_plan_ids": ["added"]})
        chapters = synced["state"]["chapters"]
        self.assertEqual(chapters[preview["start_ordinal"] - 1]["plan_id"], "added")
        self.assertEqual(chapters[-1]["body"], "后卷结局不应被当成上文。")
        self.assertEqual(self.rolling_preview(volume_id="vol_old")["start_ordinal"], start + 1)

    def test_rolling_rerun_uses_the_first_unlocked_chapter_unless_the_user_picks_a_stage(self):
        bp = self.save_two_volumes()
        current = self.request("/api/blueprint/materialize", {"expected_version": bp["version"]})
        start = len(current["state"]["chapters"]) + 1
        first, second = self.rolling_stages("vol_new", start)
        preview = self.rolling_preview(volume_id="vol_new")
        self.assertEqual(preview["active_stage"]["id"], first["id"])
        opts = {"current_chapters": preview["chapters"], "from_chapter_index": 1, "volume_id": "vol_new"}
        renewed = self.rolling_preview(**opts)
        self.assertEqual(renewed["start_ordinal"], start)
        self.assertEqual(renewed["chapters"][0], preview["chapters"][0])
        self.assertEqual(renewed["active_stage"]["id"], second["id"])
        manual = self.rolling_preview(stage_id=first["id"], **opts)
        self.assertEqual(manual["active_stage"]["id"], first["id"])

    def test_rolling_empty_volume_stays_before_later_volumes_after_a_chapter_is_deleted(self):
        bp = self.save_two_volumes()
        volumes = bp["blueprint"]["volumes"]
        volumes[0]["chapters"] = []
        empty = self.request("/api/blueprint", {"expected_version": bp["version"], "blueprint": {"volumes": volumes}},
                             method="PUT")
        current = self.request("/api/blueprint/materialize", {"expected_version": empty["version"],
                                                              "append_volume_id": "vol_new"})
        first = current["state"]["chapters"][-2]
        self.request("/api/chapters/" + first["id"], {}, method="DELETE")
        self.assertEqual(self.rolling_preview(volume_id="vol_old")["start_ordinal"], len(self.state["chapters"]) + 1)
        self.assertEqual(self.rolling_preview()["start_ordinal"], len(self.state["chapters"]) + 2)

    def test_rolling_rejects_mismatched_lists_without_syncing_everything(self):
        version = self.save_two_volumes()["version"]
        path = "/api/blueprint/materialize"
        self.reject(path, {"expected_version": version, "append_plan_ids": ["pl_b"]})
        for ids in (None, 1, "pl_b", [], [[]], ["pl_a"], ["pl_b", "pl_a"], ["pl_b", "pl_b"],
                    ["plan_later"], ["missing"], [True]):
            with self.subTest(plan_ids=ids):
                self.reject(path, {"expected_version": version, "append_volume_id": "vol_new",
                                   "append_plan_ids": ids})
        result = self.request(path, {"expected_version": version, "append_volume_id": "vol_new",
                                     "append_plan_ids": ["pl_b"]})
        self.assertEqual(len(result["state"]["chapters"]), len(self.state["chapters"]) + 1)
        self.assertEqual(result["state"]["chapters"][-1]["plan_id"], "pl_b")
        self.assertNotIn("chapter_id", result["blueprint"]["volumes"][1]["chapters"][0])

    def test_full_blueprint_still_orders_all_plans_and_keeps_manual_manuscripts(self):
        bp = self.save_two_volumes()
        reply = self.request("/api/blueprint/materialize", {"expected_version": bp["version"]})
        chapters = reply["state"]["chapters"]
        self.assertEqual([c["plan_id"] for c in chapters[:3]], ["plan_later", "pl_a", "pl_b"])
        self.assertEqual([c["body"] for c in chapters[3:]], [c["body"] for c in self.state["chapters"]])

    def test_delayed_export_does_not_publish_a_different_revision(self):
        check = self.request("/api/export/manifest", method="GET").get("export_check", "absent")
        self.chapter["body"] += "另一个窗口刚保存的结尾。"
        self.request("/api/state", self.state, method="PUT")
        headers = {"X-Moyu-Export-Override": "author confirmed", "X-Moyu-Export-Check": check}
        for fmt in ("epub", "markdown"):
            with self.subTest(fmt=fmt):
                self.reject("/api/export/" + fmt, None, 409, method="GET", headers=headers)
        headers["X-Moyu-Export-Check"] = self.request("/api/export/manifest", method="GET")["export_check"]
        content_type, raw = self.raw_request("/api/export/markdown", method="GET", headers=headers)
        self.assertIn("text/markdown", content_type)
        self.assertIn("另一个窗口刚保存的结尾。", raw.decode())

    def test_checking_finalization_and_exporting_markdown_do_not_build_epub(self):
        with patch.object(server.zipfile, "ZipFile", side_effect=AssertionError("unexpected zip")):
            self.request("/api/export/manifest", method="GET")
            self.raw_request("/api/export/markdown", method="GET", headers={"X-Moyu-Export-Override": "author confirmed"})

    def test_imported_title_rendered_once_and_editor_source_survives_each_format(self):
        title = "第一章 石桥"
        text = "\n" + title + "\r\n　　渡过河岸。🌊\n末行。"
        self.state["chapters"] = [self.chapter]
        self.chapter.update(title=title, body=text)
        saved = self.request("/api/state", self.state, method="PUT")
        chapters = saved["chapters"]
        self.assertEqual(chapters[0]["body"], text)
        with closing(server.connect()) as conn:
            epub, manifest = server.epub_bytes(conn, "仅隔离测试")
        with ZipFile(io.BytesIO(epub)) as archive:
            rendered = archive.read("OEBPS/chapter-1.xhtml").decode().split("<body>", 1)[1]
            self.assertEqual(rendered.count(title), 1)
            self.assertIn("渡过河岸。🌊", rendered)
        raw = moyu_publication.source_bytes(saved, chapters)
        md = moyu_publication.markdown(saved, chapters, manifest, raw)
        self.assertEqual(md.decode().split("<!--", 1)[0].count(title), 1)
        for data, name in [(md, "书.md"), (epub, "书.epub")]:
            preview = moyu_import.parse_import(data, name)
            self.assertNotIn("revision_preview", preview)
            self.assertEqual(preview["chapters"][0]["body"], text)
        docx = moyu_studio_ext.build_docx_bytes("云", "", chapters)
        split = moyu_studio_ext.build_chapter_txt_zip_bytes("云", chapters)
        for data, part in [(docx, "word/document.xml"), (split, f"001_{title}.txt")]:
            with ZipFile(io.BytesIO(data)) as archive:
                rendered = archive.read(part).decode()
                self.assertEqual(rendered.count(title), 1)
                self.assertIn("渡过河岸。🌊", rendered)
        self.assertEqual(self.request("/api/state", method="GET")["chapters"][0]["body"], text)

    def test_legacy_visible_headings_and_revised_manuscript_are_both_identifiable(self):
        title = "第二章 漫天雪"
        body = title + "\n天色变暗。"
        chapters = [{"title": title, "body": body}]
        state = {"project": {"title": "冬日"}}
        raw = moyu_publication.source_bytes(state, chapters)
        manifest = {"loss_manifest": [], "source_sha256": "测试"}
        md = moyu_publication.markdown(state, chapters, manifest, raw).decode()
        legacy = md.replace("display_headings: once\n", "").replace("天色变暗。", body)
        for content in (md, legacy):
            preview = moyu_import.parse_import(content.encode(), "冬日.md")
            self.assertNotIn("revision_preview", preview)
            self.assertEqual(preview["chapters"][0]["body"], body)
            edited = content.replace("天色变暗。", "月落。")
            reopened = moyu_import.parse_import(edited.encode(), "冬日.md")
            self.assertIn("月落。", reopened["revision_preview"]["chapters"][0]["body"])
        # Exact reversal of the heading choice is still a visible author's edit.
        reverse = md.replace("天色变暗。", body)
        self.assertIn("revision_preview", moyu_import.parse_import(reverse.encode(), "冬日.md"))

    def test_publication_keeps_first_sentences_and_repeated_lines(self):
        cases = [
            ("雨", "雨\n第二行。", "雨\n第二行。"),
            ("第一章", "第一章 不同标题\n后文。", "第一章 不同标题\n后文。"),
            ("第 2 章", "　　第 2 章\r第 2 章\n后文", "第 2 章\n后文"),
            ("第三章", "> 第三章\n结尾", "> 第三章\n结尾"),
            ("秋夜", "## 秋夜 ##\n后文", "后文"),
            ("Chapter 8", "\ufeffChapter 8\nAnother line.", "Another line."),
        ]
        for title, body, expected in cases:
            with self.subTest(title=title):
                item = {"title": title, "body": body}
                with ZipFile(io.BytesIO(moyu_studio_ext.build_chapter_txt_zip_bytes("云", [item]))) as archive:
                    txt = archive.read(next(n for n in archive.namelist() if n.startswith("001_"))).decode()
                    self.assertEqual(txt.splitlines()[0], title)
                    self.assertEqual([v.strip() for v in txt.splitlines()[1:] if v.strip()],
                                     moyu_studio_ext._plain_prose_paragraphs(expected))

    def test_snapshot_card_description_gets_own_version(self):
        state = self.state
        state["records"].append({"id": "card_one", "name": "长安", "type": "地点", "description": "大雨"})
        first = self.request("/api/state", state, method="PUT")
        stale = self.request("/api/state", method="GET")
        next(card for card in first["records"] if card["id"] == "card_one")["description"] = "晴空"
        changed = self.request("/api/state", first, method="PUT")
        self.assertGreater(changed["version"], first["version"])
        self.assertEqual(changed["head_revision"], first["head_revision"])
        stale["chapters"][0]["body"] += "笔记"
        self.reject("/api/state", stale, status=409, method="PUT")
        same = self.request("/api/state", changed, method="PUT")
        self.assertEqual(same["version"], changed["version"])
        self.assertEqual(next(card for card in same["records"] if card["id"] == "card_one")["description"], "晴空")

    def test_snapshot_card_reactivation_gets_own_version(self):
        state = self.state
        state["records"].append({"id": "card_two", "name": "西湖", "type": "地点", "description": "西风"})
        saved = self.request("/api/state", state, method="PUT")
        self.request("/api/records/card_two", {}, method="DELETE")
        without = self.request("/api/state", method="GET")
        saved["version"] = without["version"]
        restored = self.request("/api/state", saved, method="PUT")
        self.assertGreater(restored["version"], without["version"])
        self.assertIn("card_two", {r["id"] for r in restored["records"]})
        self.reject("/api/state", without, status=409, method="PUT")

    def test_snapshot_memory_changes_get_own_version(self):
        state = self.state
        state["memory"].append({"id": "item_a", "name": "渔歌", "type": "设定", "status": "candidate",
                                "note": "起始内容"})
        added = self.request("/api/state", state, method="PUT")
        self.assertGreater(added["version"], state["version"])
        next(item for item in added["memory"] if item["id"] == "item_a")["note"] = "带着水汽"
        edited = self.request("/api/state", added, method="PUT")
        self.assertGreater(edited["version"], added["version"])
        self.assertEqual(edited["head_revision"], added["head_revision"])
        same = self.request("/api/state", edited, method="PUT")
        self.assertEqual(edited["version"], same["version"])
        self.reject("/api/state", state, status=409, method="PUT")
        self.assertEqual(next(item for item in same["memory"] if item["id"] == "item_a")["note"], "带着水汽")

    def test_snapshot_archive_requires_matching_revision_when_supplied(self):
        state = self.state
        state["records"].append({"id": "card_three", "name": "梅雨", "type": "人物", "description": "旧名"})
        state["chapters"].append({"id": "chapter_three", "title": "重逢", "body": "天亮。", "status": "草稿"})
        changed = self.request("/api/state", state, method="PUT")
        self.assertGreater(changed["version"], state["version"])
        for path in ("/api/records/card_three", "/api/chapters/chapter_three"):
            with self.subTest(path=path):
                for value in ("", "foo", "1.0", "-1", "1" * 64):
                    self.reject(path, {}, status=400, method="DELETE", headers={"X-Moyu-Expected-Head": value})
                self.reject(path, {}, status=409, method="DELETE",
                            headers={"X-Moyu-Expected-Head": str(state["version"])})
                self.reject(path, {}, status=409, method="DELETE",
                            headers={"X-Moyu-Branch-Expected-Head": "rev_previous"})
                current = self.request("/api/state", method="GET")
                answer = self.request(path, {}, method="DELETE", headers={"X-Moyu-Expected-Head": str(current["version"])})
                self.assertEqual(answer["deleted"], path.rsplit("/", 1)[1])

    def test_inconsistent_previous_revision_cannot_reapprove_story_evidence(self):
        # Simulate an inconsistent archive without modifying immutable revisions.
        cid = self.chapter["id"]
        quote = "旧钥匙在竹箱里。"
        with closing(server.connect()) as conn, conn:
            conn.execute(
                """INSERT INTO document_revision(id,document_node_id,parent_id,branch_id,content_hash,
                       canonical_text,created_at,actor_id,operation)
                   VALUES(?,?,?,?,?,?,?,?,?)""",
                ("damaged_revision", cid, self.chapter["revision_id"], server.branch_id(),
                 server.hash_text("不同的旧稿"), quote.encode(), server.now(), server.actor_id(), "update"),
            )
        plot = self.request("/api/plot", {"text": "钥匙"}, 201)
        path = "/api/story/foreshadow-links"
        link = self.request(path, {"plot_id": plot["id"], "kind": "plant", "chapter_id": cid,
                                   "source_quote": quote}, 201)
        self.request("/api/chapters/" + cid, {"body": "入冬。" + quote}, method="PATCH")
        seen, = self.request(path, method="GET")["foreshadowing"]
        self.assertTrue(seen["stale"])
        self.assertEqual(seen["source_span_id"], link["source_span_id"])


    def test_reanchor_moves_utf8_offsets_and_keeps_exact_current_plot_evidence(self):
        quote = "檐下悬着🪷纸灯。"
        chapter_path = "/api/chapters/" + self.chapter["id"]
        initial = "入夜🌆。" + quote + "一盏。"
        self.request(chapter_path, {"body": initial}, method="PATCH")
        plot = self.request("/api/plot", {"text": "莲形灯罩"}, 201)
        path = "/api/story/foreshadow-links"
        old = self.request(path, {"plot_id": plot["id"], "kind": "payoff", "chapter_id": self.chapter["id"],
                                  "source_quote": quote, "note": "留存"}, 201)
        for prefix in ("港口下雪。🙂", "风。", ""):
            body = prefix + initial
            chapter = self.request(chapter_path, {"body": body}, method="PATCH")
            item, = self.request(path, method="GET")["foreshadowing"]
            self.assertEqual((item["id"], item["note"], item["evidence_status"]), (old["id"], "留存", "valid"))
            self.assertNotEqual(item["source_span_id"], old["source_span_id"])
            self.assertEqual(item["source_revision_id"], chapter["revision_id"])
            self.assertEqual((item["chapter_hash"], item["source_hash"]),
                             (server.hash_text(body), server.hash_text(quote)))
            self.assertEqual(body[item["source_start"]:item["source_end"]], quote)
            self.assertEqual(body.encode()[item["source_start_utf8"]:item["source_end_utf8"]], quote.encode())
            with closing(server.connect()) as conn:
                raw = conn.execute("SELECT evidence_json FROM app_foreshadow_link WHERE id=?",
                                   (item["id"],)).fetchone()[0]
                span = conn.execute("SELECT *,revision_id current_revision_id FROM source_span WHERE id=?",
                                    (item["source_span_id"],)).fetchone()
                self.assertEqual(json.loads(raw), item["evidence"])
                self.assertTrue(server.source_evidence_matches(dict(span), body, item["evidence"]))
            self.reject(path + "/" + item["id"], {"expected_story": old, "note": "过期"}, 409, method="PATCH")
            old = item
        # A pre-fix archive can hold the correct source span and obsolete byte offsets.
        legacy = {**old["evidence"], "source_start_utf8": 0, "source_end_utf8": len(quote.encode())}
        with closing(server.connect()) as conn, conn:
            conn.execute("UPDATE app_foreshadow_link SET evidence_json=? WHERE id=?",
                         (server.json_text(legacy), old["id"]))
        before = self.snapshot()
        self.assertEqual(self.request(path, method="GET")["foreshadowing"], [old])
        self.assertEqual(before, self.snapshot())
        self.request(path + "/" + old["id"], {"expected_story": old, "note": "核对通过"}, method="PATCH")
        # Subsequent edits can still move this proven old quote. Damaged
        # declarations, in contrast, must not be upgraded just because it occurs once.
        amended = "较早的序言。🪶" + initial
        self.request(chapter_path, {"body": amended}, method="PATCH")
        old, = self.request(path, method="GET")["foreshadowing"]
        self.assertEqual(old["evidence_status"], "valid")
        self.assertEqual(amended.encode()[old["source_start_utf8"]:old["source_end_utf8"]].decode(), quote)
        broken = self.request(path, {"plot_id": plot["id"], "kind": "plant", "chapter_id": self.chapter["id"],
                                    "source_quote": quote}, 201)
        with closing(server.connect()) as conn, conn:
            evidence = {**broken["evidence"], "source_hash": "inconsistent"}
            conn.execute("UPDATE app_foreshadow_link SET evidence_json=? WHERE id=?",
                         (server.json_text(evidence), broken["id"]))
        self.assertTrue(next(x for x in self.request(path, method="GET")["foreshadowing"]
                             if x["id"] == broken["id"])["stale"])
        self.request(chapter_path, {"body": initial}, method="PATCH")
        current = {x["id"]: x for x in self.request(path, method="GET")["foreshadowing"]}
        self.assertTrue(current[broken["id"]]["stale"])
        self.assertEqual(current[broken["id"]]["source_span_id"], broken["source_span_id"])
        old = current[old["id"]]
        self.assertFalse(old["stale"])
        self.request(chapter_path, {"body": initial + quote}, method="PATCH")
        ambiguous = next(x for x in self.request(path, method="GET")["foreshadowing"] if x["id"] == old["id"])
        self.assertEqual(ambiguous["evidence_status"], "stale")
        self.assertEqual(ambiguous["source_span_id"], old["source_span_id"])

    def test_chapter_analysis_backfill_never_undoes_a_later_ledger_payoff(self):
        plot = self.request("/api/plot", {"text": "旧灯上的刻痕"}, 201)
        early = self.request("/api/chapters", {"title": "见灯", "body": "海边灯罩上刻着一只灰鸟。"}, 201)
        late = self.request("/api/chapters", {"title": "谜底", "body": "灰鸟指向真正的航线。"}, 201)
        payload = {"chapter_id": late["id"], "expected_revision_id": late["revision_id"],
                   "foreshadow_updates": [{"plot_id": plot["id"], "action": "payoff"}]}
        first = self.request("/api/studio/world-ledger/commit", payload)
        self.assertEqual(first["committed"]["foreshadow_updates"], 1)
        with closing(server.connect()) as db, db:
            context, chapter = server.ai_context(db, early["id"], task="chapter_analysis")
            context["_source"] = server.candidate_source(db, "chapter_analysis", chapter)
            result = server.persist_structured_result(db, {
                "task": "chapter_analysis", "chapter_id": early["id"], "ai_run_id": None,
                "context_json": server.json_text(context),
            }, {"safe_to_apply": True, "structured": {
                "summary": {"text": "", "evidence": []}, "handoff": {"text": "", "evidence": []},
                "candidates": [{"kind": "foreshadowing", "name": plot["text"], "note": "早期埋下线索",
                                "foreshadowing_stage": "plant", "epistemic_mode": "world_truth", "known_by": [],
                                "source_chapter_id": early["id"], "source_quote": chapter["body"]}],
            }})
        analysis = result["analysis"]
        reply = self.request(f"/api/chapter-analysis/{analysis['id']}/confirm", {
            "source_revision_id": analysis["source_revision_id"], "chapter_hash": analysis["chapter_hash"],
            "decisions": [{"candidate_id": analysis["candidates"][0]["id"], "decision": "accepted"}],
        })
        self.assertEqual(reply["analysis"]["candidates"][0]["status"], "accepted")
        self.assertEqual(self.request("/api/studio/world-ledger/commit", payload)["committed"]["foreshadow_updates"], 0)
        with closing(server.connect()) as db:
            stage = db.execute("SELECT stage FROM app_plot_item WHERE id=?", (plot["id"],)).fetchone()[0]
            self.assertEqual(stage, "payoff")
            links = db.execute("SELECT chapter_id, kind FROM app_foreshadow_link WHERE plot_id=?", (plot["id"],))
            self.assertCountEqual([tuple(r) for r in links], [(early["id"], "plant"), (late["id"], "payoff")])

    def test_earlier_graph_and_open_plots_follow_chapter_evidence_not_later_payoff(self):
        plot = self.request("/api/plot", {"text": "银铃的缺口"}, 201)
        chapters = [self.request("/api/chapters", {"title": title, "body": "夜色已深。"}, 201)
                    for title in ("来历", "辨认", "揭晓")]

        def commit(ch, action):
            result = self.request("/api/studio/world-ledger/commit", {
                "chapter_id": ch["id"], "expected_revision_id": ch["revision_id"],
                "foreshadow_updates": [{"plot_id": plot["id"], "action": action}],
            })
            self.assertEqual(result["committed"]["foreshadow_updates"], 1)

        def view(ch, allow_future=False):
            with closing(server.connect()) as db:
                args = (db, server, server.project_id(), server.branch_id())
                options = {"current_chapter_id": ch["id"], "allow_future": allow_future}
                graph = moyu_studio_ext._build_obsidian_wiki_graph(*args, **options)
                snapshot = moyu_studio_ext._build_story_bible_snapshot(*args, **options)
            stages = [n["properties"]["stage"] for n in graph["nodes"]
                      if n["source_kind"] == "plot" and n["source_id"] == plot["id"]]
            opened = [line for line in snapshot["open_foreshadowing"] if plot["text"] in line]
            return stages, opened

        first, middle, last = chapters
        commit(last, "payoff")
        self.assertEqual(view(first), ([], []))
        commit(middle, "develop")
        commit(first, "plant")
        self.assertEqual(view(first), (["已埋设"], ["[已埋] 银铃的缺口"]))
        self.assertEqual(view(middle), (["推进中"], ["[推进中] 银铃的缺口"]))
        self.assertEqual(view(last), (["已回收"], []))
        self.assertEqual(view(first, True), (["已回收"], []))
        self.request("/api/plot/" + plot["id"], {"stage": "setup"}, method="PATCH")
        self.assertEqual(view(middle), (["已埋设"], ["[已埋] 银铃的缺口"]))
        self.assertEqual(view(last, True), (["已埋设"], ["[已埋] 银铃的缺口"]))

    def test_editorial_precheck_uses_open_plots_at_the_target_chapter(self):
        from backend import moyu_consistency, moyu_extract

        first = self.request("/api/plot", {"text": "断桥的记号"}, 201)
        future = self.request("/api/plot", {"text": "末章才现身的舟"}, 201)
        manual = self.request("/api/plot", {"text": "看板手填的灯"}, 201)
        chapters = [self.request("/api/chapters", {"title": title, "body": "雨落村西。"}, 201)
                    for title in ("初见", "辨出", "解谜", "登舟")]
        for ch, plot, action in zip(chapters, (first, first, first, future), ("plant", "develop", "payoff", "plant"), strict=True):
            receipt = self.request("/api/studio/world-ledger/commit", {
                "chapter_id": ch["id"], "expected_revision_id": ch["revision_id"],
                "foreshadow_updates": [{"plot_id": plot["id"], "action": action}],
            })
            self.assertEqual(receipt["committed"]["foreshadow_updates"], 1)
        keys = {plot["id"] for plot in (first, future, manual)}
        want = ({first["id"]: "setup"}, {first["id"]: "develop"}, {}, {future["id"]: "setup"})
        with closing(server.connect()) as db:
            for ch, expected in zip(chapters, want, strict=True):
                review = moyu_studio_ext._sandbox_consistency_precheck(
                    db, server, moyu_consistency, moyu_extract,
                    project_id=server.project_id(), branch_id=server.branch_id(),
                    chapter_dict=ch, candidate_text=ch["body"], task_name="continue", selection_mode=False,
                )
                seen = {p["id"]: p["stage"] for p in review["open_plots"] if p["id"] in keys}
                self.assertEqual(seen, {manual["id"]: "setup", **expected}, ch["title"])


    def _plot_report(self, plot, ch, action):
        person = next(r for r in self.state["records"] if r["type"] == "人物")
        with closing(server.connect()) as db, db:
            context, chapter = server.ai_context(db, ch["id"], task="chapter_analysis")
            context["_source"] = server.candidate_source(db, "chapter_analysis", chapter)
            return server.persist_structured_result(db, {
                "task": "chapter_analysis", "chapter_id": ch["id"], "ai_run_id": None,
                "context_json": server.json_text(context),
            }, {"safe_to_apply": True, "structured": {
                "summary": {"text": "", "evidence": []}, "handoff": {"text": "", "evidence": []},
                "candidates": [{"kind": "foreshadowing", "name": plot["text"], "note": ch["title"],
                                "foreshadowing_stage": action, "epistemic_mode": "world_truth",
                                "subject_name": person["name"], "known_by": [person["id"]],
                                "source_chapter_id": ch["id"], "source_quote": chapter["body"]}],
            }})["analysis"]

    def _plot_decision(self, report, *, reject=False):
        path = f"/api/chapter-analysis/{report['id']}/confirm"
        form = {"source_revision_id": report["source_revision_id"], "chapter_hash": report["chapter_hash"],
                "decisions": [{"candidate_id": report["candidates"][0]["id"], "decision": "accepted"}]}
        if reject:
            return self.reject(path, form, 409)["error"]
        item = self.request(path, form)["analysis"]["candidates"][0]
        self.assertEqual(item["status"], "accepted")
        return item

    def test_reanalyzing_an_early_plot_reuses_only_verified_later_progress(self):
        plot = self.request("/api/plot", {"text": "双鱼灯"}, 201)
        first, middle, last = [self.request("/api/chapters", {"title": title, "body": body}, 201) for title, body in (
            ("入海", "海客留下双鱼灯。"), ("退潮", "灯座露出两个字。"), ("辨字", "双鱼灯底正是藏宝地名。"))]
        old = self._plot_report(plot, first, "plant")
        accepted = self._plot_decision(old)
        person = next(r for r in self.state["records"] if r["type"] == "人物")
        for ch, stage in ((middle, "develop"), (last, "payoff")):
            self._plot_decision(self._plot_report(plot, ch, stage))
            self.request("/api/records/" + person["id"], {"description": ch["title"]}, method="PATCH")
            again = self._plot_report(plot, first, "plant")
            self.assertNotEqual(again["id"], old["id"])
            self.assertEqual(again["candidates"][0]["id"], accepted["id"])

            def saved():
                with closing(server.connect()) as db:
                    return [[tuple(r) for r in db.execute(f"SELECT * FROM {table} ORDER BY rowid")] for table in
                            ("app_plot_item", "app_foreshadow_link", "candidate_memory", "source_span", "assertion")]

            before = saved()
            self.assertEqual(self._plot_decision(again)["artifacts"], accepted["artifacts"])
            self.assertEqual(saved(), before)
        twin = self.request("/api/plot", {"text": plot["text"]}, 201)
        self.request("/api/records/" + person["id"], {"description": "看板同名条目待辨。"}, method="PATCH")
        self.assertIn("伏笔看板", self._plot_decision(self._plot_report(plot, first, "plant"), reject=True))
        self.request("/api/plot/" + twin["id"], {}, method="DELETE")
        self.request("/api/plot/" + plot["id"], {"stage": "develop"}, method="PATCH")
        self.request("/api/records/" + person["id"], {"description": "作者重新考虑了伏笔安排。"}, method="PATCH")
        self.assertIn("伏笔看板", self._plot_decision(self._plot_report(plot, first, "plant"), reject=True))

    def test_reanalyzing_a_plot_cannot_assume_unverified_or_edited_progress(self):
        plot = self.request("/api/plot", {"text": "桅杆的白绳"}, 201)
        early = self.request("/api/chapters", {"title": "离岸", "body": "有人往桅杆上挂了白绳。"}, 201)
        late = self.request("/api/chapters", {"title": "靠岸", "body": "船工指认白绳是暗号。"}, 201)
        accepted = self._plot_decision(self._plot_report(plot, early, "plant"))
        self.request("/api/studio/world-ledger/commit", {
            "chapter_id": late["id"], "expected_revision_id": late["revision_id"],
            "foreshadow_updates": [{"plot_id": plot["id"], "action": "payoff"}],
        })
        person = next(r for r in self.state["records"] if r["type"] == "人物")
        self.request("/api/records/" + person["id"], {"description": "换了一身行装。"}, method="PATCH")
        again = self._plot_report(plot, early, "plant")
        self.assertEqual(again["candidates"][0]["id"], accepted["id"])
        message = self._plot_decision(again, reject=True)
        self.assertIn("已回收", message)
        self.assertIn("伏笔看板", message)
        later = self._plot_decision(self._plot_report(plot, late, "payoff"))
        self.request("/api/chapters/" + late["id"], {"body": "风浪卷走了船帆。"}, method="PATCH")
        self.request("/api/records/" + person["id"], {"description": "看过新稿。"}, method="PATCH")
        self.assertIn("伏笔看板", self._plot_decision(self._plot_report(plot, early, "plant"), reject=True))
        with closing(server.connect()) as db:
            link = db.execute("SELECT kind FROM app_foreshadow_link WHERE id=?",
                              (later["artifacts"]["foreshadow_link_id"],)).fetchone()
            self.assertEqual(link["kind"], "payoff")


if __name__ == "__main__":
    unittest.main(verbosity=2)
