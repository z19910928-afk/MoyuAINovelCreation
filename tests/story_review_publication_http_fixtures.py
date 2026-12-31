#!/usr/bin/env python3
"""Revision-bound semantic publication gates, using synthetic reports and zero models."""
from __future__ import annotations

import argparse
import copy
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
from typing import ClassVar
import sys
import unittest
from urllib.parse import quote
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))
from backend import moyu_analysis
from backend import moyu_workspace
from publication_assistant_fixtures import PublicationAssistantFixtures, BODY_A, BODY_B
from backend import server


QUOTE = "林岚数完台阶，才发现铜环不在原来的位置。"
REASON = "作者已查看当前稿件，确认这是有意保留的叙事安排。"
OVERRIDE_REASON = "Author confirmed the current manuscript and unresolved review."
SOURCES = ("backend/server.py", "backend/moyu_analysis.py", "backend/moyu_workspace.py", __file__)


class StoryReviewPublicationHTTPTests(unittest.TestCase):
    evidence: ClassVar[list[dict]] = []

    @classmethod
    def setUpClass(cls):
        cls.evidence = []
        PublicationAssistantFixtures.setUpClass.__func__(cls)

    @classmethod
    def tearDownClass(cls):
        PublicationAssistantFixtures.tearDownClass.__func__(cls)

    request = PublicationAssistantFixtures.request
    snapshot = PublicationAssistantFixtures.snapshot
    stop_sentinels = PublicationAssistantFixtures.stop_sentinels
    count = PublicationAssistantFixtures.count

    def setUp(self):
        PublicationAssistantFixtures.setUp(self)
        for chapter_id in (self.chapter, self.second):
            status, changed = self.request("PATCH", "/api/chapters/" + chapter_id, {
                "pov": "全知视角", "scene_plan": "合成发布检查场景",
            }, self.project)
            self.assertEqual(status, 200, changed)
        self.run_basic_reviews()
        self.assert_publication(True)

    def save_report(self, *, empty=False, legacy=False, message="合成审稿问题，仅验证作者决定的出版门。"):
        with moyu_workspace.use_scope(self.project, self.branch, "fixture-author"):
            with server.connect() as conn:
                context, chapter = server.ai_context(conn, self.second, task="semantic_review")
                raw = {
                    "findings": [] if empty else [{
                        "category": "continuity", "severity": "possible", "message": message,
                        "suggestion": "等待作者明确处理；不评价此问题的真假。",
                        "evidence": [{"source_chapter_id": self.second, "source_quote": QUOTE}],
                    }],
                    "uncertainties": ["这是合成报告，不是模型审稿或文学效果证据。"],
                }
                report = moyu_analysis.save_review(conn, {
                    "project_id": self.project, "branch_id": self.branch, "sent_context": context,
                }, chapter, None, raw)
                self.sent_context = copy.deepcopy(context)
                if legacy:
                    stored = json.loads(conn.execute(
                        "SELECT payload_json FROM app_story_review WHERE id=?", (report["id"],),
                    ).fetchone()[0])
                    stored.pop("guidance_source")
                    conn.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                                 (server.json_text(stored), report["id"]))
                    report.pop("guidance_source")
        return report

    def decide(self, report, decision, reason=REASON, resolution_source=None):
        payload = {"decision": decision, "reason": reason}
        if resolution_source is not None:
            payload["resolution_source"] = resolution_source
        return self.request("POST", (
            "/api/story-reviews/" + report["id"] + "/issues/" + report["findings"][0]["id"] + "/decision"
        ), payload, self.project)

    def reviews(self):
        status, payload = self.request("GET", "/api/story-reviews?chapter_id=" + self.second, project=self.project)
        self.assertEqual(status, 200, payload)
        return payload["reviews"]

    def run_basic_reviews(self):
        result = []
        for chapter_id in (self.chapter, self.second):
            status, checked = self.request("POST", "/api/review", {"chapter_id": chapter_id}, self.project)
            self.assertEqual(status, 200, checked)
            result.append(checked)
        return result

    def assert_gate(self, code):
        checked = self.run_basic_reviews()[1]
        self.assertEqual(checked["status"], "needs_revision", checked)
        self.assertIn(code, {issue["code"] for issue in checked["blocking"]}, checked)
        return checked

    def assert_publication(self, allowed):
        status, manifest = self.request("GET", "/api/export/manifest", project=self.project)
        self.assertEqual(status, 200, manifest)
        self.assertEqual(manifest["finalization"]["allowed"], allowed, manifest)
        self.assertFalse(manifest["finalization"]["overridden"])
        exports = []
        for fmt in ("markdown", "epub"):
            status, content = self.request("GET", "/api/export/" + fmt, project=self.project, binary=True)
            self.assertEqual(status, 200 if allowed else 409, content)
            exports.append({"format": fmt, "http_status": status, "bytes": len(content) if isinstance(content, bytes) else None})
        self.evidence.append({
            "test": self._testMethodName, "allowed": allowed,
            "issues": manifest["finalization"]["issues"], "exports": exports,
        })
        return manifest

    def assert_commits(self, blocked, *, override=""):
        result = []
        for stage in ("prewrite", "precommit", "postcommit"):
            status, committed = self.request("POST", "/api/chapters/" + self.second + "/commit", {
                "stage": stage, "override_reason": override,
            }, self.project)
            self.assertEqual(status, 409 if blocked and not override else 201, committed)
            self.assertEqual(committed["status"], "blocked" if blocked and not override else "overridden" if blocked else "passed", committed)
            result.append({"stage": stage, "http_status": status, "status": committed["status"]})
        self.evidence.append({"test": self._testMethodName, "commits": result})
        return result

    def _legacy_reopened_issue(self):
        """原 0.1.16 会保存决定和时间，没有后来增加的重新采纳标记。"""
        with moyu_workspace.use_scope(self.project, self.branch, "fixture-author"), server.connect() as conn:
            context, chapter = server.ai_context(conn, self.second, task="semantic_review")
            first = moyu_analysis.save_review(conn, {
                "project_id": self.project, "branch_id": self.branch, "sent_context": context,
            }, chapter, None, {"findings": [
                {"category": "continuity", "severity": "possible", "message": detail,
                 "evidence": [{"source_chapter_id": self.second, "source_quote": QUOTE}]}
                for detail in ("核对铜环", "未选中的旧建议")
            ], "uncertainties": []})
        latest = self.save_report(empty=True)
        self.assertEqual(self.decide(first, "accepted")[0], 200)
        with server.connect() as conn:
            raw = json.loads(conn.execute(
                "SELECT payload_json FROM app_story_review WHERE id=?", (first["id"],)).fetchone()[0])
            self.assertEqual(raw["findings"][0].pop("accepted_after_review_id"), latest["id"])
            conn.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                         (server.json_text(raw), first["id"]))
        return raw, latest

    def test_legacy_zip_reopened_issue_survives_restore_and_can_be_explained(self):
        first, latest = self._legacy_reopened_issue()
        original = self.project
        status, backup = self.request("POST", "/api/backups", {}, original)
        self.assertEqual(status, 201, backup)
        status, restored = self.request("POST", f"/api/backups/{backup['id']}/restore",
                                        {"confirm": True}, original)
        self.assertEqual(status, 201, restored)
        ids = restored["identity_map"]
        self.project, self.branch = restored["project_id"], restored["branch_id"]
        self.chapter, self.second = ids[self.chapter], ids[self.second]
        before = self.snapshot()
        status, inbox = self.request("GET", "/api/writing-inbox?kind=review", project=self.project)
        self.assertEqual(status, 200, inbox)
        pending = next(item for item in inbox["items"] if item["chapter_id"] == self.second)
        self.assertEqual((pending["review_ids"], pending["pending_count"]), ([ids[first["id"]]], 1))
        selected = self.reviews()[0]
        self.assertTrue(selected["stale"])
        self.assertEqual(selected["superseded_by"], ids[latest["id"]])
        self.assertNotIn("accepted_after_review_id", selected["findings"][0])
        self.assertIsNotNone(selected["author_resolution_source"])
        source = first["material_source"]["dependencies"]
        self.assertEqual(selected["material_source"]["dependencies"],
                         [{**row, "id": ids[row["id"]]} for row in source])
        self.assertEqual(before, self.snapshot())
        self.assert_gate("semantic_review_stale")
        self.assert_publication(False)
        self.assertEqual(self.decide(
            selected, "explained", resolution_source=selected["author_resolution_source"],
        )[0], 200)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)
        with server.connect() as conn:
            row = conn.execute("SELECT payload_json FROM app_story_review WHERE id=? AND project_id=?",
                               (first["id"], original)).fetchone()
        self.assertEqual(json.loads(row[0]), first)

    def test_legacy_reopened_issue_survives_edit_only_until_rereview(self):
        self._legacy_reopened_issue()
        status, changed = self.request("PATCH", "/api/chapters/" + self.second, {
            "body": BODY_B + "\n经过重写，这里已没有遗留问题。",
        }, self.project)
        self.assertEqual(status, 200, changed)
        self.assert_gate("semantic_review_stale")
        self.assert_publication(False)
        self.save_report(empty=True)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)

    def test_legacy_replaced_issue_does_not_reopen_unrelated_decisions(self):
        first, latest = self._legacy_reopened_issue()
        # 模拟旧库已标为失效的报告。准确的来源、选择及先后均须核对，缺少时间时保守保留。
        first.update(status="stale", stale=True)
        with server.connect() as conn:
            scope = {"project_id": self.project, "branch_id": self.branch}

            def pending(item):
                conn.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                             (server.json_text(item), first["id"]))
                status = moyu_analysis.review_publication_gate(conn, scope)
                return [i for issue in status["issues"] for i in issue["issue_ids"]]

            chosen = [first["findings"][0]["id"]]
            self.assertEqual(pending(first), chosen)
            for key in ("guidance_source", "material_source", "source_dependencies", "source_revision_id"):
                different = copy.deepcopy(first)
                different.pop(key)
                self.assertEqual(pending(different), [], key)
            earlier = copy.deepcopy(first)
            earlier["decision_log"][0]["at"] = earlier["findings"][0]["reviewed_at"] = "2000-01-01T00:00:00+00:00"
            self.assertEqual(pending(earlier), [])
            missing = copy.deepcopy(first)
            missing["decision_log"][0].pop("at")
            missing["findings"][0].pop("reviewed_at")
            self.assertEqual(pending(missing), chosen)
            no_decision = copy.deepcopy(first)
            no_decision["decision_log"].clear()
            self.assertEqual(pending(no_decision), [])
            explicit = copy.deepcopy(first)
            explicit["findings"][0]["accepted_after_review_id"] = "另一份报告"
            self.assertEqual(pending(explicit), [])
            explicit["findings"][0]["accepted_after_review_id"] = latest["id"]
            self.assertEqual(pending(explicit), chosen)

    def test_report_materials_follow_only_known_copy_identities(self):
        from backend import moyu_backups

        kinds = {"project": "project", "record": "entity", "foreshadowing": "app_foreshadow_link",
                 "plot_thread": "plot_thread"}
        mapping = {name: "copy_" + name for name in kinds}
        identities = {table: {name} for name, table in kinds.items()}
        dependencies = [{"kind": name, "id": name, "sha256": "0" * 64} for name in kinds]
        dependencies.extend([{"kind": "record", "id": "project"}, {"kind": "other", "id": "record"}])
        value = {"material_source": {"dependencies": dependencies},
                 "reason": "project", "payload": {"material_source": {"dependencies": dependencies}}}
        previous = copy.deepcopy(value)
        restored = moyu_backups.remap_value(value, mapping, identities)
        self.assertEqual(value, previous)
        self.assertEqual(restored["reason"], value["reason"])
        self.assertEqual(restored["payload"], value["payload"])
        self.assertEqual(restored["material_source"]["dependencies"],
                         [{**row, "id": mapping[row["id"]]} for row in dependencies[:4]] + dependencies[4:])

    def _old_copy(self):
        first, latest = self._legacy_reopened_issue()
        original = self.project
        status, result = self.request("POST", f"/api/projects/{original}/duplicate",
                                      {"title": "旧版本生成的副本"}, original)
        self.assertEqual(status, 201, result)
        self.project, self.branch = result["project"]["id"], result["project"]["branch_id"]
        status, state = self.request("GET", "/api/state", project=self.project)
        self.assertEqual(status, 200, state)
        self.chapter, self.second = [chapter["id"] for chapter in state["chapters"][:2]]
        with server.connect() as conn:
            rows = conn.execute("SELECT payload_json FROM app_story_review WHERE project_id=? ORDER BY rowid",
                                (self.project,)).fetchall()
            old, new = [json.loads(row[0]) for row in rows]
            self.assertEqual(old["review_key"], first["review_key"])
            old["superseded_by"] = latest["id"]
            for item in (old, new):
                for source in item["material_source"]["dependencies"]:
                    if source["kind"] == "project":
                        source["id"] = original
                conn.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                             (server.json_text(item), item["id"]))
            # 旧副本按最后处理时间保存，作者后来选中的意见反而排在后面。
            conn.execute("UPDATE app_story_review SET rowid=rowid+1000 WHERE id=?", (old["id"],))
        return old, new

    def test_old_copy_reopened_issue_follows_unique_source_without_rewriting_history(self):
        old, new = self._old_copy()
        before = self.snapshot()
        selected = self.reviews()[0]
        self.assertEqual(selected["id"], old["id"])
        self.assertEqual(selected["superseded_by"], new["id"])
        self.assertIsNotNone(selected["author_resolution_source"])
        self.assertEqual(self.snapshot(), before)
        status, backup = self.request("POST", "/api/backups", {}, self.project)
        self.assertEqual(status, 201, backup)
        status, restored = self.request("POST", f"/api/backups/{backup['id']}/restore",
                                        {"confirm": True}, self.project)
        self.assertEqual(status, 201, restored)
        ids = restored["identity_map"]
        self.project, self.branch = restored["project_id"], restored["branch_id"]
        self.chapter, self.second = ids[self.chapter], ids[self.second]
        status, inbox = self.request("GET", "/api/writing-inbox?kind=review", project=self.project)
        self.assertEqual(status, 200, inbox)
        item = next(row for row in inbox["items"] if row["chapter_id"] == self.second)
        self.assertEqual((item["review_ids"], item["pending_count"]), ([ids[old["id"]]], 1))
        current = self.reviews()[0]
        self.assertEqual(current["superseded_by"], ids[new["id"]])
        self.assert_gate("semantic_review_stale")
        self.assert_publication(False)
        self.assertEqual(self.decide(
            current, "explained", resolution_source=selected["author_resolution_source"],
        )[0], 409)
        self.assertEqual(self.decide(
            current, "explained", resolution_source=current["author_resolution_source"],
        )[0], 200)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)

    def test_old_copy_mismatched_reports_do_not_replace_author_choices(self):
        old, new = self._old_copy()
        with server.connect() as conn:
            scope = {"project_id": self.project, "branch_id": self.branch}

            def count():
                return sum(len(row["issue_ids"]) for row in moyu_analysis.review_publication_gate(
                    conn, scope)["issues"])

            self.assertEqual(count(), 1)
            for key in ("guidance_source", "source_dependencies", "review_key"):
                changed = copy.deepcopy(new)
                changed.pop(key)
                conn.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                             (server.json_text(changed), new["id"]))
                self.assertEqual(count(), 2)
            conn.execute("UPDATE app_story_review SET payload_json=?,created_at=? WHERE id=?",
                         (server.json_text(new), "2000-01-01T00:00:00+00:00", new["id"]))
            self.assertEqual(count(), 2)
            self.assertNotEqual(old["id"], new["id"])

    def test_old_copy_explanation_is_bound_to_current_manuscript(self):
        self._old_copy()
        previous = self.reviews()[0]
        source = previous["author_resolution_source"]
        self.assertIsNotNone(source)
        self.assertEqual(source["material_source"]["project_id"], self.project)
        self.assertEqual(source["material_source"]["purpose"], "author_resolution")
        status, result = self.request("PATCH", "/api/chapters/" + self.second, {
            "body": BODY_B + "\n现在回到灯塔。",
        }, self.project)
        self.assertEqual(status, 200, result)
        self.assertEqual(self.decide(previous, "explained", resolution_source=source)[0], 409)
        self.assert_publication(False)
        current = self.reviews()[0]
        self.assertEqual(self.decide(
            current, "explained", resolution_source=current["author_resolution_source"],
        )[0], 200)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)

    def test_restore_with_reopened_decision(self):
        with moyu_workspace.use_scope(self.project, self.branch, "fixture-author"), server.connect() as conn:
            context, chapter = server.ai_context(conn, self.second, task="semantic_review")
            old = moyu_analysis.save_review(conn, {
                "project_id": self.project, "branch_id": self.branch, "sent_context": context,
            }, chapter, None, {"findings": [
                {"category": "continuity", "severity": "possible", "message": message,
                 "evidence": [{"source_chapter_id": self.second, "source_quote": QUOTE}]}
                for message in ("重新核对第一条", "第二条仍不采用")
            ], "uncertainties": []})
        latest = self.save_report(empty=True)
        self.assertEqual(self.decide(old, "accepted")[0], 200)
        for step in ("accepted", "explained"):
            if step == "explained":
                self.assertEqual(self.decide(old, step)[0], 200)
            status, backup = self.request("POST", "/api/backups", {}, self.project)
            self.assertEqual(status, 201, backup)
            status, restored = self.request("POST", f"/api/backups/{backup['id']}/restore",
                                            {"confirm": True}, self.project)
            self.assertEqual(status, 201, restored)
            pid, bid, mapping = restored["project_id"], restored["branch_id"], restored["identity_map"]
            cid = mapping[self.second]
            status, reports = self.request("GET", "/api/story-reviews?chapter_id=" + cid, project=pid, branch=bid)
            self.assertEqual(status, 200, reports)
            copy_old = next(i for i in reports["reviews"] if i["id"] == mapping[old["id"]])
            status, inbox = self.request("GET", "/api/writing-inbox?kind=review", project=pid, branch=bid)
            self.assertEqual(status, 200, inbox)
            items = [i for i in inbox["items"] if i["chapter_id"] == cid]
            status, summary = self.request("POST", "/api/review", {"chapter_id": cid}, pid, bid)
            self.assertEqual(status, 200, summary)
            new_id = mapping[latest["id"]]
            self.assertEqual(copy_old["superseded_by"], new_id)
            self.assertEqual(copy_old["findings"][0]["accepted_after_review_id"], new_id)
            self.assertNotEqual(new_id, latest["id"])
            self.assertEqual(copy_old["findings"][1]["message"], "第二条仍不采用")
            self.assertEqual(sum(i["pending_count"] for i in items), int(step == "accepted"))
            if step == "accepted":
                self.assertEqual(items[0]["review_ids"], [copy_old["id"]])
                self.assertEqual(summary["status"], "needs_revision")
            else:
                self.assertEqual(summary["status"], "passed")
            original = next(i for i in self.reviews() if i["id"] == old["id"])
            self.assertEqual(original["superseded_by"], latest["id"])
            self.assertEqual(original["findings"][0]["decision"], step)

    def test_restore_preserves_supersession_in_old_unordered_archives(self):
        from backend import moyu_backups

        first = self.save_report()
        second = self.save_report(empty=True)
        with server.connect() as conn:
            payload = moyu_backups.capture(conn, self.project)
            reports = payload["tables"]["app_story_review"]
            self.assertEqual([r["id"] for r in reports], [first["id"], second["id"]])
            # 旧备份可能按最后处理时间倒置。恢复时不能依赖原编号排序或机器时间。
            reports.reverse()
            pid = "copy_" + self.project
            restored = moyu_backups.transplant(conn, payload, pid, source_branch=self.branch)
            mapping = restored["identity_map"]
            ids = [row[0] for row in conn.execute(
                "SELECT id FROM app_story_review WHERE project_id=? ORDER BY rowid", (pid,))]
            self.assertEqual(ids, [mapping[first["id"]], mapping[second["id"]]])
            self.assertEqual(reports[0]["id"], second["id"])
            status = moyu_analysis.review_publication_gate(conn, {
                "project_id": pid, "branch_id": restored["branch_id"],
            })
            self.assertFalse(status["issues"])
            # 坏记录不能静默放行，也不能在书库留下半份副本。
            loop = json.loads(reports[0]["payload_json"])
            loop["superseded_by"] = first["id"]
            reports[0]["payload_json"] = json.dumps(loop)
            rejected_id = "invalid_" + self.project
            with self.assertRaisesRegex(ValueError, "相互替代"):
                moyu_backups.transplant(conn, payload, rejected_id)
            self.assertIsNone(conn.execute("SELECT id FROM project WHERE id=?", (rejected_id,)).fetchone())

    def test_different_chapter_cannot_replace_an_unresolved_issue(self):
        report = self.save_report()
        with moyu_workspace.use_scope(self.project, self.branch, "fixture-author"), server.connect() as conn:
            context, chapter = server.ai_context(conn, self.chapter, task="semantic_review")
            other = moyu_analysis.save_review(conn, {
                "project_id": self.project, "branch_id": self.branch, "sent_context": context,
            }, chapter, None, {"findings": [], "uncertainties": []})
            report["superseded_by"] = other["id"]
            conn.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                         (server.json_text(report), report["id"]))
        self.assert_gate("semantic_review_pending")
        self.assert_publication(False)

    def test_no_report_stays_free_and_does_not_require_semantic_review(self):
        self.assertEqual(self.reviews(), [])
        self.assert_commits(False)
        self.assert_publication(True)
        self.assertEqual(self.count("ai_run"), 0)
        self.assertEqual(self.count("app_ai_job"), 0)

    def test_empty_draft_empty_report_has_no_false_evidence_conflict_or_quality_claim(self):
        with moyu_workspace.use_scope(self.project, self.branch, "fixture-author"):
            with server.connect() as conn:
                draft = server.chapter_rows(conn)[-1]
                self.assertEqual(draft["body"], "")
                context, chapter = server.ai_context(conn, draft["id"], task="semantic_review")
                report = moyu_analysis.save_review(conn, {
                    "project_id": self.project, "branch_id": self.branch, "sent_context": context,
                }, chapter, None, {"findings": [], "uncertainties": ["空稿没有可引用原句。"]})
                self.assertEqual(report["status"], "no_findings_unverified")
                self.assertFalse(report["auto_pass"])
                self.assertFalse(report["literary_quality_verified"])
        self.assert_publication(True)

    def test_pending_and_author_accepted_issues_block_cached_review_all_stages_and_exports(self):
        report = self.save_report()
        status, state = self.request("GET", "/api/state", project=self.project)
        self.assertEqual(status, 200, state)
        self.assertEqual(next(chapter for chapter in state["chapters"] if chapter["id"] == self.second)["review_status"], "unreviewed")
        self.assert_gate("semantic_review_pending")
        self.assert_commits(True)
        self.assert_publication(False)
        status, decided = self.decide(report, "accepted")
        self.assertEqual(status, 200, decided)
        self.assertEqual(decided["review"]["status"], "needs_revision")
        self.assert_gate("semantic_review_needs_revision")
        self.assert_commits(True)
        self.assert_publication(False)
        self.assertEqual(self.count("ai_run"), 0)

    def test_current_reasoned_ignore_and_explanation_clear_the_gate(self):
        for decision in ("ignored", "explained"):
            with self.subTest(decision=decision):
                report = self.save_report(message="合成问题：" + decision)
                self.assertEqual(self.decide(report, decision, reason="")[0], 400)
                status, decided = self.decide(report, decision)
                self.assertEqual(status, 200, decided)
                self.assertEqual(decided["review"]["status"], "resolved_by_author")
                self.assertFalse(decided["review"]["literary_quality_verified"])
                self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
                self.assert_commits(False)
                self.assert_publication(True)

    def test_late_acceptance_of_superseded_issue_checks_only_the_selected_issue(self):
        with moyu_workspace.use_scope(self.project, self.branch, "fixture-author"), server.connect() as conn:
            context, chapter = server.ai_context(conn, self.second, task="semantic_review")
            report = moyu_analysis.save_review(conn, {
                "project_id": self.project, "branch_id": self.branch, "sent_context": context,
            }, chapter, None, {"findings": [
                {"category": "continuity", "severity": "possible", "message": message,
                 "evidence": [{"source_chapter_id": self.second, "source_quote": QUOTE}]}
                for message in ("核对铜环的位置", "核对台阶的数目")
            ], "uncertainties": []})
        newer = self.save_report(empty=True)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        status, saved = self.decide(report, "accepted")
        self.assertEqual(status, 200, saved)
        self.assertEqual(saved["review"]["superseded_by"], newer["id"])
        self.assert_gate("semantic_review_needs_revision")
        self.assert_commits(True)
        self.assert_publication(False)
        self.assertEqual(self.reviews()[0]["id"], report["id"])
        status, inbox = self.request("GET", "/api/writing-inbox?kind=review", project=self.project)
        self.assertEqual(status, 200, inbox)
        item = next(row for row in inbox["items"] if row["chapter_id"] == self.second)
        self.assertEqual((item["review_ids"], item["pending_count"]), ([report["id"]], 1))
        self.assertEqual(item["status"], "needs_revision")
        self.assertEqual(self.decide(report, "explained")[0], 200)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)
        self.assertEqual(self.count("ai_run"), 0)

    def test_late_acceptance_rechecks_an_edit_until_another_review_replaces_it(self):
        report = self.save_report()
        self.save_report(empty=True)
        self.assertEqual(self.decide(report, "accepted")[0], 200)
        status, change = self.request("PATCH", "/api/chapters/" + self.second, {
            "body": BODY_B + "\n铜环现在有了新的位置。",
        }, self.project)
        self.assertEqual(status, 200, change)
        self.assert_gate("semantic_review_stale")
        self.assert_publication(False)
        self.assertEqual(self.decide(report, "accepted")[0], 409)
        current = self.save_report(empty=True)
        self.assertEqual(self.reviews()[0]["id"], current["id"])
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)
        self.assertEqual(self.count("ai_run"), 0)

    def test_repeated_identical_finding_can_be_resolved_once(self):
        with moyu_workspace.use_scope(self.project, self.branch, "fixture-author"), server.connect() as conn:
            context, chapter = server.ai_context(conn, self.second, task="semantic_review")
            issue = {"category": "continuity", "severity": "possible", "message": "核对铜环位置",
                     "evidence": [{"source_chapter_id": self.second, "source_quote": QUOTE}]}
            scope = {"project_id": self.project, "branch_id": self.branch, "sent_context": context}
            raw = {"findings": [issue, copy.deepcopy(issue)], "uncertainties": []}
            report = moyu_analysis.save_review(conn, scope, chapter, None, raw)
            self.assertEqual(len(raw["findings"]), 2)
            self.assertEqual(len(report["findings"]), 1)
            raw["findings"].pop()
            repeated = moyu_analysis.save_review(conn, scope, chapter, None, raw)
            self.assertEqual(report["id"], repeated["id"])
        self.assertEqual(self.decide(report, "explained")[0], 200)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)

    def test_duplicate_pending_copy_preserves_prior_decision_without_writing_on_read(self):
        report = self.save_report()
        pending = report["findings"][0]
        self.assertEqual(self.decide(report, "explained")[0], 200)
        with server.connect() as conn:
            saved = json.loads(conn.execute("SELECT payload_json FROM app_story_review WHERE id=?",
                                            (report["id"],)).fetchone()[0])
            saved["findings"].insert(0, pending)
            saved["status"] = "pending_author_review"
            conn.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                         (server.json_text(saved), report["id"]))
        before = self.snapshot()
        current = self.reviews()[0]
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(current["id"], report["id"])
        self.assertEqual(len(current["findings"]), 1)
        self.assertEqual(current["findings"][0]["decision"], "explained")
        self.assertEqual(current["decision_log"], saved["decision_log"])
        self.assertEqual(current["status"], "resolved_by_author")
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)

    def test_ambiguous_issue_id_preserves_distinct_contents_and_existing_decisions(self):
        report = self.save_report()
        for other in ({"message": "同号但另一处问题"}, {"decision": "ignored", "status": "ignored", "reason": "保留理由"}):
            with self.subTest(other=other):
                saved = copy.deepcopy(report)
                first = saved["findings"][0]
                if "decision" in other:
                    first.update({"decision": "explained", "status": "explained", "reason": "作者解释"})
                saved["findings"].append({**first, **other})
                with server.connect() as conn:
                    conn.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                                 (server.json_text(saved), report["id"]))
                before = self.snapshot()
                current = self.reviews()[0]
                self.assertEqual(len(current["findings"]), 2)
                for original, displayed in zip(saved["findings"], current["findings"], strict=True):
                    self.assertEqual(original["message"], displayed["message"])
                    self.assertEqual(original.get("reason"), displayed.get("reason"))
                self.assertEqual(self.decide(report, "accepted")[0], 409)
                self.assertEqual(self.snapshot(), before)

    def test_same_source_empty_rereview_does_not_erase_an_author_accepted_issue(self):
        report = self.save_report()
        self.assertEqual(self.decide(report, "accepted")[0], 200)
        empty = self.save_report(empty=True)
        self.assertEqual(empty["status"], "no_findings_unverified")
        self.assertFalse(empty["auto_pass"])
        self.assert_gate("semantic_review_needs_revision")
        self.assertEqual(self.reviews()[0]["id"], report["id"])
        status, decided = self.decide(report, "explained")
        self.assertEqual(status, 200, decided)
        self.assertEqual(len(decided["review"]["decision_log"]), 2)
        self.assertEqual(decided["review"]["decision_log"][1]["previous_decision"], "accepted")
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)

    def test_changed_body_requires_new_review_or_free_current_bound_author_resolution(self):
        report = self.save_report()
        self.assertEqual(self.decide(report, "accepted")[0], 200)
        status, changed = self.request("PATCH", "/api/chapters/" + self.second, {
            "body": BODY_B + "\n作者补写了铜环去向。",
        }, self.project)
        self.assertEqual(status, 200, changed)
        stale = next(item for item in self.reviews() if item["id"] == report["id"])
        self.assertTrue(stale["stale"])
        self.assertEqual(stale["findings"][0]["repair_targets"], [])
        checked = self.assert_gate("semantic_review_stale")
        self.assertNotIn("semantic_review_needs_revision", {issue["code"] for issue in checked["blocking"]})
        self.assert_commits(True)
        self.assert_publication(False)
        self.assertEqual(self.decide(stale, "explained")[0], 409)
        source = stale["author_resolution_source"]
        self.assertEqual(self.decide(stale, "accepted", resolution_source=source)[0], 409)
        self.assertEqual(self.decide(stale, "ignored", reason="", resolution_source=source)[0], 400)
        wrong = copy.deepcopy(source)
        wrong["source_revision_id"] = report["source_revision_id"]
        self.assertEqual(self.decide(stale, "explained", resolution_source=wrong)[0], 409)
        status, handled = self.decide(stale, "explained", resolution_source=source)
        self.assertEqual(status, 200, handled)
        self.assertTrue(handled["review"]["stale"])
        self.assertTrue(handled["review"]["findings"][0]["author_resolution_current"])
        self.assertEqual(handled["review"]["findings"][0]["decision"], "accepted")
        log_length = len(handled["review"]["decision_log"])
        status, repeated = self.decide(stale, "explained", resolution_source=source)
        self.assertEqual(status, 200, repeated)
        self.assertEqual(len(repeated["review"]["decision_log"]), log_length)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_commits(False)
        self.assert_publication(True)
        status, changed = self.request("PATCH", "/api/chapters/" + self.second, {
            "body": BODY_B + "\n又发生一次改稿。",
        }, self.project)
        self.assertEqual(status, 200, changed)
        self.assert_gate("semantic_review_stale")
        self.assertEqual(self.decide(stale, "ignored", resolution_source=source)[0], 409)

    def test_successful_review_of_new_sources_replaces_stale_problem_without_permanent_lock(self):
        report = self.save_report()
        self.assertEqual(self.decide(report, "accepted")[0], 200)
        status, changed = self.request("PATCH", "/api/chapters/" + self.chapter, {
            "body": BODY_A + "\n前章证据已经改动。",
        }, self.project)
        self.assertEqual(status, 200, changed)
        self.assert_gate("semantic_review_stale")
        empty = self.save_report(empty=True)
        self.assertEqual(empty["status"], "no_findings_unverified")
        reports = self.reviews()
        prior = next(item for item in reports if item["id"] == report["id"])
        self.assertTrue(prior["stale"])
        self.assertEqual(prior["superseded_by"], empty["id"])
        self.assertEqual(reports[0]["id"], empty["id"])
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_commits(False)
        self.assert_publication(True)

    def test_guidance_changes_invalidate_review_and_reject_late_saved_result(self):
        report = self.save_report()
        self.assertIn("guidance_source", report)
        frozen = copy.deepcopy(self.sent_context)
        status, changed = self.request("PATCH", "/api/chapters/" + self.second, {
            "scene_plan": "作者改为在渡口等待，不进入北塔",
        }, self.project)
        self.assertEqual(status, 200, changed)
        stale = self.reviews()[0]
        self.assertTrue(stale["stale"])
        self.assert_gate("semantic_review_stale")
        with moyu_workspace.use_scope(self.project, self.branch, "fixture-author"):
            with server.connect() as conn:
                chapter = next(item for item in server.chapter_rows(conn) if item["id"] == self.second)
                with self.assertRaisesRegex(moyu_analysis.AnalysisConflict, "约定|计划"):
                    moyu_analysis.save_review(conn, {
                        "project_id": self.project, "branch_id": self.branch, "sent_context": frozen,
                    }, chapter, None, {"findings": [], "uncertainties": []})
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM app_story_review WHERE project_id=?", (self.project,)).fetchone()[0], 1)
        status, handled = self.decide(stale, "ignored", resolution_source=stale["author_resolution_source"])
        self.assertEqual(status, 200, handled)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)
        status, blueprint = self.request("GET", "/api/blueprint", project=self.project)
        self.assertEqual(status, 200, blueprint)
        status, updated = self.request("PUT", "/api/blueprint", {
            "expected_version": blueprint["version"], "blueprint": {"premise": "作者重新调整故事约定"},
        }, self.project)
        self.assertEqual(status, 200, updated)
        self.assert_gate("semantic_review_stale")
        self.assertFalse(self.reviews()[0]["findings"][0]["author_resolution_current"])
        self.assert_publication(False)

    def test_legacy_marked_report_uses_current_guidance_for_free_author_explanation(self):
        report = self.save_report(legacy=True)
        frozen = copy.deepcopy(self.sent_context)
        self.assertNotIn("guidance_source", report)
        self.assertIn("_guidance_source", frozen)
        self.assertEqual(report["material_source"], frozen["_material_source"])
        stale = self.reviews()[0]
        self.assertTrue(stale.get("stale"), stale)
        self.assertEqual(stale["findings"][0]["repair_targets"], [])
        baseline = stale["author_resolution_source"]
        with server.connect() as conn:
            self.assertEqual(baseline["guidance_source"], moyu_workspace.guidance_source(
                conn, self.project, self.branch, self.second))
        self.assertEqual(self.decide(stale, "accepted", resolution_source=baseline)[0], 409)
        self.assertEqual(self.decide(stale, "ignored", resolution_source=baseline)[0], 200)
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)
        status, blueprint = self.request("GET", "/api/blueprint", project=self.project)
        self.assertEqual(status, 200, blueprint)
        self.assertEqual(self.request("PUT", "/api/blueprint", {
            "expected_version": blueprint["version"], "blueprint": {"premise": "旧报告没有冻结这个新字段"},
        }, self.project)[0], 200)
        renewed = self.reviews()[0]
        self.assertTrue(renewed.get("stale"), renewed)
        self.assertNotEqual(renewed["author_resolution_source"], baseline)
        self.assertFalse(renewed["findings"][0]["author_resolution_current"])
        self.assert_gate("semantic_review_stale")
        self.assert_publication(False)
        before = self.snapshot()
        self.assertEqual(self.decide(renewed, "ignored", resolution_source=baseline)[0], 409)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.decide(
            renewed, "ignored", resolution_source=renewed["author_resolution_source"],
        )[0], 200)
        self.assertTrue(self.reviews()[0]["findings"][0]["author_resolution_current"])
        self.assertEqual(self.run_basic_reviews()[1]["status"], "passed")
        self.assert_publication(True)
        self.assertEqual(self.sent_context, frozen)
        self.assertTrue(all(not mock.called for mock in self.mocks))
        self.evidence.append({
            "test": self._testMethodName, "synthetic_private_source_report": True,
            "actual_ai_run": False, "original_context_preserved": True,
            "missing_guidance_read_only": True, "old_resolution_http_status": 409,
            "current_resolution_http_status": 200, "provider_calls": 0,
        })

    def test_reasoned_override_is_preserved_in_commit_export_and_audit(self):
        report = self.save_report()
        self.assertEqual(self.decide(report, "accepted")[0], 200)
        self.assert_gate("semantic_review_needs_revision")
        for stage in ("prewrite", "precommit", "postcommit"):
            status, invalid = self.request("POST", "/api/chapters/" + self.second + "/commit", {
                "stage": stage, "override_reason": "1234567",
            }, self.project)
            self.assertEqual(status, 400, invalid)
        self.assert_commits(True, override=OVERRIDE_REASON)
        for fmt in ("markdown", "epub"):
            status, invalid = self.request("GET", "/api/export/" + fmt, project=self.project, binary=True,
                                           headers={"X-Moyu-Export-Override": "1234567"})
            self.assertEqual(status, 409, invalid)
            status, exported = self.request("GET", "/api/export/" + fmt, project=self.project, binary=True,
                                             headers={"X-Moyu-Export-Override": OVERRIDE_REASON})
            self.assertEqual(status, 200, exported)
            if fmt == "epub":
                with zipfile.ZipFile(io.BytesIO(exported)) as archive:
                    manifest = json.loads(archive.read("META-INF/moyu-export-manifest.json"))
                    self.assertTrue(manifest["finalization"]["overridden"])
                    self.assertTrue(any("需要修订" in issue for issue in manifest["finalization"]["issues"]))
                    self.assertEqual(manifest["author_override"]["reason"], OVERRIDE_REASON)
        status, events = self.request("GET", "/api/events", project=self.project)
        self.assertEqual(status, 200, events)
        exported_events = [event for event in events["events"] if event["event_type"] == "publication.exported"]
        self.assertTrue(exported_events)
        self.assertEqual(exported_events[0]["payload_json"]["author_override"]["reason"], OVERRIDE_REASON)
        self.assertEqual(self.reviews()[0]["status"], "needs_revision")

    def test_chinese_override_decodes_before_length_check_and_preserves_audit_reason(self):
        report = self.save_report()
        self.assertEqual(self.decide(report, "accepted")[0], 200)
        headers = {"X-Moyu-Export-Override": quote(REASON, safe="")}
        for fmt in ("markdown", "epub"):
            for invalid, expected in ((quote("一二三四五六七", safe=""), 409),
                                      ("%E4", 400), (quote("字" * 2001, safe=""), 400)):
                status, rejected = self.request("GET", "/api/export/" + fmt, project=self.project, binary=True,
                                                headers={"X-Moyu-Export-Override": invalid})
                self.assertEqual(status, expected, rejected)
            status, exported = self.request("GET", "/api/export/" + fmt, project=self.project, binary=True, headers=headers)
            self.assertEqual(status, 200, exported)
            if fmt == "epub":
                with zipfile.ZipFile(io.BytesIO(exported)) as archive:
                    manifest = json.loads(archive.read("META-INF/moyu-export-manifest.json"))
                    self.assertEqual(manifest["author_override"]["reason"], REASON)
                    self.assertTrue(manifest["finalization"]["overridden"])
        status, manifest = self.request("GET", "/api/export/manifest", project=self.project, headers=headers)
        self.assertEqual(status, 200, manifest)
        self.assertEqual(manifest["author_override"]["reason"], REASON)
        status, events = self.request("GET", "/api/events", project=self.project)
        self.assertEqual(status, 200, events)
        exported_events = [
            event for event in events["events"]
            if event["event_type"] == "publication.exported" and event["payload_json"].get("author_override")
        ]
        self.assertEqual(len(exported_events), 2)
        self.assertTrue(all(event["payload_json"]["author_override"]["reason"] == REASON for event in exported_events))
        self.evidence.append({
            "test": self._testMethodName, "utf8_percent_encoded_header": True,
            "decoded_chinese_reason_preserved": True, "seven_decoded_characters_http_status": 409,
            "invalid_utf8_http_status": 400, "too_long_decoded_reason_http_status": 400,
        })


def fingerprints():
    result = {}
    for name in SOURCES:
        path = Path(name)
        path = path if path.is_absolute() else ROOT / path
        result[str(path.relative_to(ROOT))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--json-output", type=Path)
    args = parser.parse_args()
    if args.json_output and args.json_output.exists():
        raise SystemExit("Refusing to overwrite existing evidence.")
    before = fingerprints()
    outcome = unittest.TextTestRunner(verbosity=2).run(
        unittest.defaultTestLoader.loadTestsFromTestCase(StoryReviewPublicationHTTPTests))
    after = fingerprints()
    if args.json_output:
        record = {
            "captured_at": datetime.now(timezone.utc).isoformat(),
            "scope": "isolated temporary database; real HTTP; synthetic reviews; no provider calls",
            "tests_run": outcome.testsRun, "successful": outcome.testsRun > 0 and outcome.wasSuccessful(),
            "failures": len(outcome.failures), "errors": len(outcome.errors), "provider_calls": 0,
            "source_sha256_before": before, "source_sha256_after": after, "source_unchanged": before == after,
            "checks": StoryReviewPublicationHTTPTests.evidence,
            "boundary": "Tests consume synthetic review decisions and exact source dependencies, not model correctness or literary quality.",
        }
        args.json_output.parent.mkdir(parents=True, exist_ok=True)
        args.json_output.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    raise SystemExit(0 if outcome.testsRun > 0 and outcome.wasSuccessful() else 1)
