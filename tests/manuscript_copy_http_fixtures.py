#!/usr/bin/env python3
"""Round-trip JSON manuscripts over loopback into independent, synthetic books."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend import moyu_context, server


ROUTE = "/api/import/manuscript"
QUOTE = "林岚收起铜钥匙。"
BODY = "\n　　🗝️" + QUOTE + "\n" + QUOTE + "\n\n"
SHARED = "same_old_id"


class QuietHandler(server.Handler):
    def log_message(self, *_args):
        pass


class ManuscriptCopyHTTP(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="moyu-manuscript-copy-")
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.enterContext(patch.object(server, "DB_PATH", root / "books.sqlite3"))
        self.enterContext(patch.dict(os.environ, {
            "MOYU_CREDENTIALS_DIR": str(root / "keys"), "MOYU_BACKUP_DIR": str(root / "backups"),
            "MOYU_AI_BASE_URL": "", "MOYU_AI_MODEL": "", "MOYU_AI_API_KEY": "", "MOYU_SECRET_KEY": "",
        }))
        for name in ("call_ai_provider", "start_ai_worker"):
            blocked = self.enterContext(patch.object(server, name, side_effect=AssertionError(name)))
            self.addCleanup(blocked.assert_not_called)
        server.init_db()
        http = self.enterContext(server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler))
        self.port = http.server_port
        thread = threading.Thread(target=http.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 5)
        self.addCleanup(http.shutdown)
        self.current = self.request("POST", "/api/projects", {"title": "当前打开的作品"}, 201)["project"]
        self.source = self.request("POST", "/api/projects", {"title": "灯塔来信"}, 201)["project"]
        self.original = self.prepare_source()
        self.current_state = self.read(self.current)
        self.books = self.book_ids()
        self.payload = {"creation_key": "copy_once", "manuscript": self.original}

    def request(self, method, route, payload=None, expected=200, *, book=None):
        headers = {"Content-Type": "application/json"}
        if book is not None:
            headers.update({"X-Moyu-Project": book["id"], "X-Moyu-Branch": book["branch_id"]})
        body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=15)) as conn:
            conn.request(method, route, body, headers)
            response = conn.getresponse()
            result = json.load(response)
            self.assertIn(response.status, (expected,) if isinstance(expected, int) else expected, result)
            return result

    def read(self, book):
        return self.request("GET", "/api/state", book=book)

    def book_ids(self):
        return {row["id"] for row in self.request("GET", "/api/projects")["projects"]}

    def snapshot(self):
        with closing(server.connect()) as conn:
            return tuple(conn.iterdump())

    def prepare_source(self):
        state = self.read(self.source)
        branch = state["branch_id"]
        # Reuse a legal old ID across four different namespaces. A single flat
        # remapping table would bind the imported quote to a character or plot.
        state["chapters"].append({
            "id": SHARED, "title": "第二章 灯下", "body": BODY,
            "chapter_goal": "收起铜钥匙", "status": "进行中",
        })
        scope = {
            "project_id": self.source["id"], "branch_id": branch,
            "branches": [branch, "outside"], "branch_ids": [branch], "private": True,
            "subject_entity_id": SHARED, "known_by": [SHARED, "巡夜人"],
            "entities": [SHARED], "characters": [SHARED], "available_from": 2, "story_time": SHARED,
        }
        state["records"] = [{
            "id": SHARED, "type": "人物", "name": "林岚", "description": SHARED,
            "aliases": ["岚姐"], "known_by": [SHARED], "branch_id": branch, "knowledge_scope": scope,
        }]
        start = BODY.rindex(QUOTE)
        state["memory"] = [{
            "id": SHARED, "type": "人物", "name": "林岚", "note": "随身带着钥匙",
            "source_chapter_id": SHARED, "source_quote": QUOTE, "status": "已确认",
            "source_start": start, "source_end": start + len(QUOTE),
            "known_by": [SHARED], "knowledge_scope": scope,
        }]
        state["plot"]["setup"] = [{"id": SHARED, "text": "灯下的钥匙"}]
        self.request("PUT", "/api/state", state, book=self.source)
        saved = self.read(self.source)
        self.assertEqual(saved["memory"][0]["status"], "已确认")
        self.assertEqual(saved["memory"][0]["source_start"], start)
        self.assertTrue(saved["memory"][0]["assertion_id"])
        self.assert_visibility(saved)
        return saved

    def assert_visibility(self, saved):
        person = saved["records"][0]["id"]
        for item, kind in ((saved["records"][0], "setting"), (saved["memory"][0], "memory")):
            for pov, chapter, allowed in ((person, 2, True), ("outsider", 2, False), (person, 1, False)):
                policy = moyu_context.ScopePolicy(saved["project"]["id"], saved["branch_id"], chapter,
                                                   pov_entity_ids=(pov,))
                decision = moyu_context.scope_decision(item, policy, kind=kind)
                self.assertEqual(decision["allowed"], allowed, decision)

    def assert_originals(self):
        self.assertEqual(self.read(self.current), self.current_state)
        self.assertEqual(self.read(self.source), self.original)

    def test_independent_copy_remaps_only_references_and_rechecks_quote(self):
        result = self.request("POST", ROUTE, self.payload, 201, book=self.current)
        book = result["project"]
        self.assertNotIn(book["id"], self.books)
        self.assertNotIn(book["branch_id"], {self.current["branch_id"], self.source["branch_id"]})
        self.assertEqual(self.book_ids(), self.books | {book["id"]})
        saved = self.read(book)
        self.assertEqual(result["state"], saved)
        self.assertEqual(saved["project"]["title"], self.original["project"]["title"])
        self.assertEqual([c["body"] for c in saved["chapters"]], [c["body"] for c in self.original["chapters"]])
        chapter = saved["chapters"][1]
        record, memory, plot = saved["records"][0], saved["memory"][0], saved["plot"]["setup"][0]
        old_ids = {c["id"] for c in self.original["chapters"]}
        new_ids = [x["id"] for x in [*saved["chapters"], record, memory, plot]]
        self.assertTrue(old_ids.isdisjoint(new_ids))
        self.assertEqual(len(new_ids), len(set(new_ids)))
        self.assertEqual(chapter["chapter_goal"], "收起铜钥匙")
        self.assertEqual(record["description"], SHARED)
        self.assertEqual(record["aliases"], ["岚姐"])
        self.assertEqual(record["branch_id"], book["branch_id"])
        self.assertEqual(plot["text"], "灯下的钥匙")
        for item in (record, memory):
            self.assertEqual(item["known_by"], [record["id"]])
            self.assertEqual(item["knowledge_scope"], {
                "project_id": book["id"], "branch_id": book["branch_id"],
                "branches": [book["branch_id"], "outside"], "branch_ids": [book["branch_id"]],
                "private": True, "subject_entity_id": record["id"], "known_by": [record["id"], "巡夜人"],
                "entities": [record["id"]], "characters": [record["id"]], "available_from": 2, "story_time": SHARED,
            })
        self.assert_visibility(saved)
        self.assertEqual(memory["status"], "已确认")
        self.assertFalse(memory["stale"])
        self.assertEqual(memory["source_chapter_id"], chapter["id"])
        self.assertEqual(memory["source_revision_id"], chapter["revision_id"])
        for key in ("source_quote", "source_hash", "source_start", "source_end"):
            self.assertEqual(memory[key], self.original["memory"][0][key])
        for key in ("source_span_id", "source_revision_id", "assertion_id"):
            self.assertTrue(memory[key])
            self.assertNotEqual(memory[key], self.original["memory"][0][key])
        saved["chapters"][0]["body"] = "只修改新作品。"
        self.request("PUT", "/api/state", saved, book=book)
        self.assertEqual(self.read(book)["chapters"][0]["body"], "只修改新作品。")
        self.assert_originals()

    def test_backup_restore_after_json_import_preserves_confirmed_evidence(self):
        imported = self.request("POST", ROUTE, self.payload, 201, book=self.current)["project"]
        revised = self.read(imported)
        revised["chapters"][0]["body"] = "另改第一章，再备份。"
        self.request("PUT", "/api/state", revised, book=imported)
        before = self.read(imported)
        backup = self.request("POST", "/api/backups", {}, 201, book=imported)
        self.assertTrue(backup["verified"])
        restored = self.request("POST", "/api/backups/" + backup["id"] + "/restore",
                                {"confirm": True}, 201, book=imported)["project"]
        self.assertNotEqual(restored["id"], imported["id"])
        reopened = self.read(restored)
        self.assertEqual([c["body"] for c in reopened["chapters"]], ["另改第一章，再备份。", BODY])
        self.assert_visibility(reopened)
        chapter, memory = reopened["chapters"][1], reopened["memory"][0]
        self.assertEqual(memory["status"], "已确认")
        self.assertTrue(memory["assertion_id"])
        self.assertNotEqual(memory["assertion_id"], before["memory"][0]["assertion_id"])
        detail = self.request("GET", "/api/memory/" + memory["id"], book=restored)
        self.assertEqual(detail["memory"]["assertion_id"], memory["assertion_id"])
        evidence, = detail["evidence"]
        self.assertFalse(evidence["stale"])
        self.assertEqual(evidence["assertion_id"], memory["assertion_id"])
        self.assertEqual(evidence["candidate_memory_id"], memory["id"])
        span = evidence["source_span"]
        self.assertEqual(span["id"], memory["source_span_id"])
        self.assertEqual(span["revision_id"], chapter["revision_id"])
        self.assertEqual(span["document_node_id"], chapter["id"])
        self.assertEqual(span["quote"], QUOTE)
        self.assertEqual(span["start_codepoint"], BODY.rindex(QUOTE))
        self.assertEqual(span["end_codepoint"], BODY.rindex(QUOTE) + len(QUOTE))
        self.assertEqual(self.read(imported), before)
        self.assert_originals()

    def history_path(self, book):
        backup = self.request("POST", "/api/backups", {}, 201, book=book)
        self.assertTrue(backup["verified"])
        return "/api/backups/" + backup["id"] + "/restore", server.DB_PATH.parent / "backups" / (backup["id"] + ".zip")

    def test_history_restore_racing_retries_reopen_only_that_copy(self):
        book = self.request("POST", ROUTE, self.payload, 201, book=self.current)["project"]
        path, _ = self.history_path(book)
        request = {"confirm": True, "restore_key": "history_once"}
        barrier = threading.Barrier(3)

        def restore(_):
            barrier.wait(timeout=10)
            return self.request("POST", path, request, (200, 201), book=book)

        with ThreadPoolExecutor(max_workers=3) as workers:
            results = list(workers.map(restore, range(3)))
        copy = results[0]["project"]
        self.assertEqual(self.book_ids(), self.books | {book["id"], copy["id"]})
        self.assertEqual([r["idempotent"] for r in results].count(False), 1)
        for result in results:
            self.assertEqual(result["restore_key"], request["restore_key"])
            self.assertEqual(result["project_id"], copy["id"])
            self.assertEqual(result["branch_id"], copy["branch_id"])
            self.assertEqual(result["state"]["chapters"][1]["body"], BODY)
        other = self.request("POST", path, dict(request, restore_key="another_window"), 201, book=book)["project"]
        self.assertNotEqual(other["id"], copy["id"])
        revised = self.read(copy)
        revised["chapters"][0]["body"] = "副本自己的修改，重试不能再次覆盖。"
        self.request("PUT", "/api/state", revised, book=copy)
        retry = self.request("POST", path, request, book=book)
        self.assertEqual(retry["state"], self.read(copy))
        self.assertNotEqual(self.read(other)["chapters"][0]["body"], revised["chapters"][0]["body"])
        self.assertEqual(self.book_ids(), self.books | {book["id"], copy["id"], other["id"]})
        # The new event also has to survive a second backup and a legacy restore.
        second, _ = self.history_path(copy)
        legacy = self.request("POST", second, {"confirm": True}, 201, book=copy)
        self.assertEqual(legacy["state"]["chapters"][0]["body"], revised["chapters"][0]["body"])
        self.assertEqual(self.request("POST", path, request, book=book)["project_id"], copy["id"])
        self.assert_originals()

    def test_history_restore_rejects_changed_source_branch_backup_or_invalid_key(self):
        path, _ = self.history_path(self.current)
        second, _ = self.history_path(self.current)
        request = {"confirm": True, "restore_key": "bound_history"}
        target = self.request("POST", path, request, 201, book=self.current)["project"]
        alternate = dict(self.current, branch_id="other_history_branch")
        with closing(server.connect()) as conn, conn, server.workspace.use_scope(
            alternate["id"], alternate["branch_id"], "history_author"
        ):
            server.ensure_seed(conn)
        before = self.snapshot()
        self.request("POST", second, request, 409, book=self.current)
        self.request("POST", path, request, 409, book=self.source)
        self.request("POST", path, request, 409, book=alternate)
        self.request("POST", path, dict(request, confirm=False), 400, book=self.current)
        for key in (None, "", [], 0, "wrong key", "x" * 129):
            with self.subTest(key=key):
                self.request("POST", path, dict(request, restore_key=key), 400, book=self.current)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.request("POST", path, request, book=self.current)["project_id"], target["id"])

    def test_history_restore_missing_zip_before_and_after_commit_and_removed_result(self):
        path, archive = self.history_path(self.current)
        request = {"confirm": True, "restore_key": "history_receipt"}
        raw = archive.read_bytes()
        parked = archive.with_suffix(".moved")
        archive.rename(parked)
        self.request("POST", path, request, 404, book=self.current)
        archive.write_bytes(raw + b"changed")
        self.request("POST", path, request, 409, book=self.current)
        self.assertEqual(self.book_ids(), self.books)
        archive.write_bytes(raw)
        restored = self.request("POST", path, request, 201, book=self.current)
        archive.rename(archive.with_suffix(".second"))
        self.assertEqual(self.request("POST", path, request, book=self.current)["state"], restored["state"])
        with closing(server.connect()) as conn, conn, server.workspace.use_scope(
            *server.workspace.resolve_scope(conn, restored["project_id"], restored["branch_id"])
        ):
            server.append_event(conn, restored["project_id"], "project.purged", {})
        archive.write_bytes(raw)
        before = self.snapshot()
        rejected = self.request("POST", path, request, 409, book=self.current)
        self.assertIn("移除", rejected["error"])
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.book_ids(), self.books)
        self.assert_originals()

    def test_history_restore_rechecks_source_and_artifact_after_reading_the_zip(self):
        read_history = server.complete_backups.read_history
        for retire in (False, True):
            path, _ = self.history_path(self.current)
            request = {"confirm": True, "restore_key": "history_source"}

            def changed(conn, *args, removed=retire):
                result = read_history(conn, *args)
                # Simulate a committed change between reading the ZIP and taking the write lock.
                if removed:
                    server.append_event(conn, self.current["id"], "project.purged", {})
                else:
                    conn.execute("UPDATE app_backup_artifact SET sha256=? WHERE id=?",
                                 ("0" * 64, result[1]["manifest"]["id"]))
                conn.commit()
                return result

            with patch.object(server.complete_backups, "read_history", changed):
                self.request("POST", path, request, 409, book=self.current)
            expected = self.books - {self.current["id"]} if retire else self.books
            self.assertEqual(self.book_ids(), expected)
            self.assertEqual(self.read(self.source), self.original)


    def test_history_restore_rolls_back_copy_and_receipt_when_response_cannot_be_completed(self):
        path, _ = self.history_path(self.current)
        request = {"confirm": True, "restore_key": "retry_after_rollback"}
        before = self.snapshot()
        for failure in ({"side_effect": RuntimeError("模拟写入中断")}, {"return_value": {"invalid": object()}}):
            with patch.object(server, "portable_restore_response", **failure) as finish:
                self.request("POST", path, request, 500, book=self.current)
                finish.assert_called_once()
            self.assertEqual(self.snapshot(), before)
        saved = self.request("POST", path, request, 201, book=self.current)
        self.assertEqual(self.request("POST", path, request, book=self.current)["project_id"], saved["project_id"])
        self.assertEqual(self.book_ids(), self.books | {saved["project_id"]})
        self.assert_originals()


    def test_memory_identifiers_must_match_literally(self):
        revised = deepcopy(self.original)
        # A trailing underscore is a valid part of the ID, never an SQL wildcard.
        other_id = SHARED[:-1] + "_"
        revised["memory"].append({"id": other_id, "name": "钥匙的来历", "type": "线索",
                                  "status": "candidate", "note": "还未确认。"})
        self.request("PUT", "/api/state", revised, book=self.source)
        rows = {item["id"]: item for item in self.read(self.source)["memory"]}
        self.assertEqual(rows[SHARED]["assertion_id"], self.original["memory"][0]["assertion_id"])
        self.assertIsNone(rows[other_id]["assertion_id"])
        detail = self.request("GET", "/api/memory/" + other_id, book=self.source)
        self.assertIsNone(detail["memory"]["assertion_id"])
        self.assertEqual(detail["assertions"], [])

    def test_receipt_is_idempotent_and_rejects_different_content(self):
        first = self.request("POST", ROUTE, self.payload, 201, book=self.current)
        retry = self.request("POST", ROUTE, self.payload, book=self.current)
        self.assertEqual(retry["project"], first["project"])
        self.assertEqual(retry["state"], first["state"])
        changed = deepcopy(self.payload)
        changed["manuscript"]["chapters"][0]["body"] = "另一份来稿。"
        self.request("POST", ROUTE, changed, 409, book=self.current)
        self.assertEqual(self.book_ids(), self.books | {first["project"]["id"]})
        self.assertEqual(self.read(first["project"]), first["state"])
        self.assert_originals()

    def test_concurrent_retries_create_one_copy(self):
        def submit(_):
            return self.request("POST", ROUTE, self.payload, (200, 201), book=self.current)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(submit, range(2)))
        self.assertEqual(results[0]["state"], results[1]["state"])
        self.assertEqual(self.book_ids(), self.books | {results[0]["project"]["id"]})
        self.assert_originals()

    def test_invalid_data_and_ambiguous_evidence_leave_no_book_or_receipt(self):
        baseline = self.snapshot()
        for removed in ("creation_key", "manuscript"):
            with self.subTest(missing=removed):
                body = dict(self.payload)
                del body[removed]
                self.request("POST", ROUTE, body, 400, book=self.current)
                self.assertEqual(self.snapshot(), baseline)
        for key, value in (("creation_key", ""), ("creation_key", "a/b"), ("manuscript", [])):
            with self.subTest(key=key, value=value):
                self.request("POST", ROUTE, {**self.payload, key: value}, 400, book=self.current)
                self.assertEqual(self.snapshot(), baseline)
        for field in ("chapters", "records", "memory"):
            with self.subTest(duplicate=field):
                bad = deepcopy(self.payload)
                items = bad["manuscript"][field]
                items.append(items[0])
                self.request("POST", ROUTE, bad, 400, book=self.current)
                self.assertEqual(self.snapshot(), baseline)
        # Invalid fields must not create a partial book or cause a server error.
        for field, value in (
            (("chapters",), []), (("chapters",), None),
            (("chapters", 0, "status"), []), (("chapters", 0, "status"), {}),
            (("project", "summary"), {}), (("project", "book_status"), []),
            (("records", 0, "aliases"), [{}]), (("memory", 0, "valid_start"), {}),
            (("memory", 0, "valid_end"), []), (("memory", 0, "knowledge_scope", "private"), "invalid"),
            (("memory", 0, "source_quote"), "原文里没有的一句。"),
            (("memory", 0, "source_chapter_id"), "absent_chapter"),
            (("memory", 0, "source_hash"), "incorrect"),
            (("memory", 0, "source_start"), None),
        ):
            with self.subTest(field=field, value=value):
                bad = deepcopy(self.payload)
                target = bad["manuscript"]
                for part in field[:-1]:
                    target = target[part]
                target[field[-1]] = value
                if field[-1] == "source_start":
                    target["source_end"] = None  # Repeated quote without a position.
                self.request("POST", ROUTE, bad, 400, book=self.current)
                self.assertEqual(self.snapshot(), baseline)
        self.assert_originals()
        self.request("POST", ROUTE, self.payload, 201, book=self.current)
        self.assertEqual(len(self.book_ids()), len(self.books) + 1)

    def test_ambiguous_character_cannot_be_chosen_for_a_confirmed_memory(self):
        baseline = self.snapshot()
        body = deepcopy(self.payload)
        other = {"id": "other_person", "name": "林岚", "type": "人物", "description": "同名不同人。"}
        body["manuscript"]["records"].append(other)
        error = self.request("POST", ROUTE, body, 400, book=self.current)
        self.assertIn("同名", error["error"])
        self.assertEqual(self.snapshot(), baseline)
        # The type also identifies the card. A place with that name is distinct.
        other.update(type="地点", description="与人物同名的一处渡口。")
        project = self.request("POST", ROUTE, body, 201, book=self.current)["project"]
        state = self.read(project)
        self.assertEqual(len(state["records"]), 2)
        person = next(r for r in state["records"] if r["type"] == "人物")
        memory = state["memory"][0]
        self.assertEqual(memory["status"], "已确认")
        with closing(server.connect()) as conn:
            subject, = conn.execute("SELECT subject_entity_id FROM assertion WHERE project_id=? AND id=?",
                                    (project["id"], memory["assertion_id"])).fetchone()
        self.assertEqual(subject, person["id"])
        self.assert_originals()

    def test_copy_with_no_cards_stays_empty_on_reopen_and_retry(self):
        self.assertTrue(self.current_state["records"], "a fresh blank book still has starter cards")
        payload = deepcopy(self.payload)
        payload["manuscript"].update(records=[], memory=[])
        created = self.request("POST", ROUTE, payload, 201, book=self.current)
        self.assertEqual(created["state"]["records"], [])
        for _ in range(3):
            self.assertEqual(self.read(created["project"]), created["state"])
        retry = self.request("POST", ROUTE, payload, book=self.current)
        self.assertEqual(retry["state"], created["state"])
        self.assertEqual(self.book_ids(), self.books | {created["project"]["id"]})
        self.assert_originals()

    def test_direct_cross_book_write_remains_blocked(self):
        mismatched = deepcopy(self.original)
        mismatched.update(version=self.current_state["version"], expected_head=self.current_state["head_revision"])
        for field in ("project", "branch_id", "chapters"):
            with self.subTest(other=field):
                self.request("PUT", "/api/state", mismatched, 400, book=self.current)
                mismatched[field] = self.current_state[field]
                self.assert_originals()


if __name__ == "__main__":
    unittest.main(verbosity=2)
