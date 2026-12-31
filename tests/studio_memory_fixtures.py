"""按章关系、常驻笔记和亡者提示，临时书库验证最终提示词，不请求模型。"""
from __future__ import annotations

import json
import unittest
from contextlib import closing
from unittest.mock import patch

import studio_ext_fixtures as studio
from backend import (
    moyu_backups,
    moyu_context,
    moyu_studio_memory,
    moyu_studio_partner_tools,
    server,
)


class StudioMemoryTests(unittest.TestCase):
    setUpClass = classmethod(studio.StudioExtAndAnthropicTests.setUpClass.__func__)
    tearDownClass = classmethod(studio.StudioExtAndAnthropicTests.tearDownClass.__func__)
    tearDown = studio.StudioExtAndAnthropicTests.tearDown
    api = studio.StudioExtAndAnthropicTests.api

    def call(self, route, data=None, headers=None):
        status, result = self.api("GET" if data is None else "POST", "/api/" + route, data, headers)
        self.assertIn(status, (200, 201), result)
        return result

    def setUp(self):
        studio.StudioExtAndAnthropicTests.setUp(self)
        state = self.call("state")
        self.a = state["chapters"][0]["id"]
        self.b = self.call("chapters", {
            "title": "第二章", "body": "渡口下起雨来。", "expected_head": state["head_revision"],
        })["id"]
        for name in ("沈浪", "钟明"):
            self.call("records", {"type": "人物", "name": name, "description": "普通旅人。"})

    def test_digest_receipt_checks_source_and_rejects_truncation(self):
        path = "studio/world-ledger/commit"
        before = self.call("state")
        chapter = next(row for row in before["chapters"] if row["id"] == self.a)
        data = {"chapter_id": self.a, "expected_digest": {"recap": chapter["recap"]},
                "expected_revision_id": chapter["revision_id"], "digest": {"recap": " 月光" + "🌙" * 358 + " "}}
        response = self.call(path, data)
        saved = response["saved_digest"]["recap"]
        self.assertEqual(saved, data["digest"]["recap"].strip())
        current = self.call("state")
        self.assertGreater(current["version"], before["version"])
        for extra in ({"expected_digest": {"recap": saved}, "digest": {"recap": saved + "多"}},
                      {"expected_digest": {"recap": saved}, "digest": {"hook": "字" * 221}},
                      {"expected_digest": {"recap": saved}, "digest": {"next_brief": "字" * 301}},
                      {"expected_digest": {"recap": "前一稿"}},
                      {"expected_digest": {"recap": saved}, "expected_revision_id": "old_revision"}):
            with self.subTest(fields=tuple(extra)):
                status, _ = self.api("POST", "/api/" + path, {
                    **data, **extra, "new_entities": [{"name": "错误写入的角色"}]})
                self.assertIn(status, {400, 409, 422})
                after = self.call("state")
                self.assertEqual(next(r for r in after["chapters"] if r["id"] == self.a)["recap"], saved)
                self.assertFalse(any(r["name"] == "错误写入的角色" for r in after["records"]))
                self.assertEqual(after["version"], current["version"])

    def relation(self, cid, label, note):
        self.call("studio/world-ledger/commit", {
            "chapter_id": cid,
            "relationships": [{"from": "沈浪", "to": "钟明", "relation_type": label, "note": note}],
        })

    def preview(self, cid, headers=None):
        return self.call("ai/prompt-preview", {
            "task": "continue", "chapter_id": cid, "instruction": "接着写。",
        }, headers=headers)

    def prompt(self, cid, headers=None):
        return json.dumps(self.preview(cid, headers)["messages"], ensure_ascii=False)

    def test_relationship_history_survives_reorder_and_portable_restore(self):
        self.relation(self.a, "盟友", "暂且合作")
        self.relation(self.b, "宿敌", "月下密谋")
        self.assertIn("暂且合作", self.prompt(self.a))
        self.assertNotIn("月下密谋", self.prompt(self.a))
        self.assertIn("月下密谋", self.prompt(self.b))
        self.assertNotIn("暂且合作", self.prompt(self.b))
        with server.connect() as conn:
            restored = moyu_backups.transplant(
                conn, moyu_backups.capture(conn, server.project_id()), "restored_memory",
            )
            conn.commit()
        headers = {"X-Moyu-Project": restored["project_id"], "X-Moyu-Branch": restored["branch_id"]}
        ids = restored["identity_map"]
        self.assertIn("暂且合作", self.prompt(ids[self.a], headers))
        self.assertNotIn("月下密谋", self.prompt(ids[self.a], headers))
        self.assertIn("月下密谋", self.prompt(ids[self.b], headers))
        self.call("studio/chapters/reorder", {"chapter_ids": [self.b, self.a]})
        self.assertNotIn("暂且合作", self.prompt(self.b))
        self.assertIn("月下密谋", self.prompt(self.b))
        self.assertIn("暂且合作", self.prompt(self.a))
        self.assertNotIn("月下密谋", self.prompt(self.a))

    def test_chapter_planning_does_not_reintroduce_later_ledger_as_author_plan(self):
        self.relation(self.a, "盟友", "暂且合作")
        self.relation(self.b, "宿敌", "月下密谋")
        for task in ("outline", "scene", "brainstorm", "check"):
            with self.subTest(task=task):
                preview = self.call("ai/prompt-preview", {
                    "task": task, "chapter_id": self.a, "instruction": "本章情节。",
                })
                sent = json.dumps(preview["messages"], ensure_ascii=False)
                self.assertIn("暂且合作", sent)
                self.assertNotIn("月下密谋", sent)

    def test_backfill_and_change_note_preserve_earlier_chapters(self):
        self.relation(self.b, "师徒", "拜师密约")
        self.assertNotIn("拜师密约", self.prompt(self.a))
        self.relation(self.a, "师徒", "初识")
        self.relation(self.b, "师徒", "改签密约")
        self.assertIn("初识", self.prompt(self.a))
        self.assertNotIn("改签密约", self.prompt(self.a))
        self.assertIn("改签密约", self.prompt(self.b))
        self.assertNotIn("拜师密约", self.prompt(self.b))

    def location(self, chapter, place, name="沈浪", attribute="位置", headers=None):
        result = self.call("studio/world-ledger/commit", {
            "chapter_id": chapter,
            "character_states": [{"entity_name": name, "attribute": attribute, "value": place}],
        }, headers)
        self.assertEqual(result["committed"]["character_states"], 1)

    def check_location(self, chapter, expected, headers=None):
        # 同时检查故事结构和附加的活账本，防止其中一条路径仍然把旧值交给模型。
        preview = self.preview(chapter, headers)
        sent = json.dumps(preview["messages"], ensure_ascii=False)
        self.assertIn(f"沈浪｜当前位置：{expected}", sent)
        self.assertEqual([s for s in ("东门渡口", "西山驿站", "南城石桥") if s in sent], [expected])
        self.assertNotIn("studio_replaced_at", sent)

    def test_state_history_follows_chapters_after_backfill_reorder_and_restore(self):
        self.location(self.a, "东门渡口")
        self.location(self.b, "西山驿站", attribute="所在地")
        self.check_location(self.a, "东门渡口")
        self.check_location(self.b, "西山驿站")
        self.location(self.a, "南城石桥", attribute="地点")
        self.location(self.a, "老茶铺", name="钟明")
        self.assertIn("钟明｜当前位置：老茶铺", self.prompt(self.b))
        self.check_location(self.a, "南城石桥")
        self.check_location(self.b, "西山驿站")
        with closing(server.connect()) as db, db:
            copy = moyu_backups.transplant(db, moyu_backups.capture(db, server.project_id()), "state_history")
        headers = {"X-Moyu-Project": copy["project_id"], "X-Moyu-Branch": copy["branch_id"]}
        ids = copy["identity_map"]
        self.check_location(ids[self.a], "南城石桥", headers)
        self.check_location(ids[self.b], "西山驿站", headers)
        self.call("studio/chapters/reorder", {"chapter_ids": [self.b, self.a]})
        self.check_location(self.b, "西山驿站")
        self.check_location(self.a, "南城石桥")
        self.assertNotIn("老茶铺", self.prompt(self.b))
        self.assertEqual(self.api("DELETE", "/api/chapters/" + self.a, {"reason": "测试移入回收站"})[0], 200)
        self.check_location(self.b, "西山驿站")
        self.call("chapters/" + self.a + "/restore", {})
        self.check_location(self.a, "南城石桥")
        self.check_location(ids[self.b], "西山驿站", headers)

    def test_state_backfill_rollback_and_manual_expiry(self):
        self.location(self.b, "西山驿站")
        self.location(self.a, "东门渡口")
        self.check_location(self.b, "西山驿站")
        with patch.object(moyu_studio_memory, "record_relation", side_effect=ValueError("测试中止")):
            status, _ = self.api("POST", "/api/studio/world-ledger/commit", {
                "chapter_id": self.b,
                "character_states": [{"entity_name": "沈浪", "attribute": "位置", "value": "南城石桥"}],
                "relationships": [{"from": "沈浪", "to": "钟明", "relation_type": "盟友"}],
            })
        self.assertEqual(status, 400)
        self.check_location(self.a, "东门渡口")
        self.check_location(self.b, "西山驿站")
        states = self.call("character-states")["character_states"]
        self.assertEqual(len(states), 2)
        active = next(item for item in states if not item["valid_end"])
        status, _ = self.api("PATCH", "/api/character-states/" + active["id"],
                             {"valid_end": "2001-01-01T00:00:00Z"})
        self.assertEqual(status, 200)
        for cid in (self.a, self.b):
            sent = self.prompt(cid)
            self.assertNotIn("东门渡口", sent)
            self.assertNotIn("西山驿站", sent)

    def test_partner_override_and_undo_do_not_revive_old_ledger_values(self):
        self.location(self.a, "东门渡口")
        self.location(self.b, "西山驿站")
        pid, bid = server.project_id(), server.branch_id()
        with closing(server.connect()) as db, db:
            _, before, _ = moyu_studio_partner_tools.execute_structured_operation(
                db, server, pid, bid, "character_state_op",
                {"entity_name": "沈浪", "attribute": "当前位置", "value": "河边新居"}, server.now(),
            )
        for cid in (self.a, self.b):
            sent = self.prompt(cid)
            self.assertIn("河边新居", sent)
            self.assertNotIn("东门渡口", sent)
            self.assertNotIn("西山驿站", sent)
        with closing(server.connect()) as db, db:
            moyu_studio_partner_tools.rollback_single_snapshot(db, server, pid, bid, before, server.now())
        self.check_location(self.a, "东门渡口")
        self.check_location(self.b, "西山驿站")

    def test_replay_never_crosses_project_branch_or_actor(self):
        # 完全相同的属性、时间和章节号也不能把不同分支、作品或人物的历史拼在一起。
        def state(name, project="p", branch="b", entity="e", old=False):
            return {"id": name, "project_id": project, "branch_id": branch, "entity_id": entity,
                    "attribute": "当前位置", "valid_end": "t1" if old else None,
                    "knowledge_scope": {"studio_ledger": True, "studio_replaced_at": "t0" if old else "t1",
                                        "source_chapter_id": self.a if old else self.b}}
        rows = [state("first", old=True), state("next"), state("wrong_project", project="q", old=True),
                state("wrong_branch", branch="a", old=True), state("wrong_actor", entity="f", old=True)]
        order = {self.a: 1, self.b: 2}
        self.assertEqual([s["id"] for s in moyu_context.chapter_states_at(rows, order, 1)], ["first"])
        self.assertEqual([s["id"] for s in moyu_context.chapter_states_at(rows, order, 2)], ["next"])
        self.assertEqual(rows[0]["valid_end"], "t1")
        self.assertTrue(rows[0]["knowledge_scope"]["studio_ledger"])

    def wiki_row(self, key):
        with closing(server.connect()) as conn:
            return dict(conn.execute("SELECT * FROM app_studio_wiki_note WHERE id=?", (key,)).fetchone())

    def wiki_node(self, nodename):
        graph = self.call("studio/wiki/graph")
        return next(row for row in graph["nodes"] if row["title"] == nodename)

    def test_wiki_full_width_limits_and_alias_deduplication(self):
        title = "🌙" * 80
        aliases = ["远" * 32, *[str(n) for n in range(11)]]
        body = "\n " + "🌙" * 23996 + " \n"
        saved = self.call("studio/wiki/note", {
            "title": title, "aliases": "，".join([aliases[0], *aliases]), "markdown_body": body, "pinned": True,
        })["note"]
        self.assertEqual(saved["title"], title)
        self.assertEqual(saved["markdown_body"], body)
        self.assertEqual(saved["aliases"], aliases)
        self.assertEqual(saved["note_revision"], self.wiki_node(title)["note_revision"])

    def test_wiki_oversize_rejected_without_silent_edits(self):
        old = self.pin(1, "不改动")
        note = old["note"]
        before = self.wiki_row(note["note_id"])
        for fields in ({"title": "甲" * 81}, {"markdown_body": "🌙" * 24001},
                       {"aliases": ["人" * 33]}, {"aliases": "，".join(str(i) for i in range(13))},
                       {"aliases": [None]}, {"type": "不支持的分类"}):
            with self.subTest(fields=next(iter(fields))):
                status, result = self.api("POST", "/api/studio/wiki/note", {
                    "note_id": note["note_id"], "title": "标题", "markdown_body": "文",
                    "expected_note_revision": note.get("note_revision"), **fields,
                })
                self.assertEqual(status, 400)
                self.assertTrue(result["error"])
                self.assertEqual(self.wiki_row(note["note_id"]), before)

    def test_wiki_retry_does_not_duplicate_or_replace_notes(self):
        fields = {"client_note_id": "wn_" + "0" * 32, "title": "潮汐", "type": "规则",
                  "markdown_body": "清晨 [[潮神]]\n#天象", "aliases": ["海潮"], "pinned": True}
        saved = self.call("studio/wiki/note", fields)["note"]
        replay = self.call("studio/wiki/note", fields)
        self.assertEqual(saved["note_id"], replay["note"]["note_id"])
        self.assertEqual(saved["note_id"], fields["client_note_id"])
        self.assertEqual(replay["note"]["note_revision"], saved["note_revision"])
        self.assertEqual(sum(1 for n in replay["graph"]["nodes"] if n["title"] == "潮汐"), 1)
        initial = self.wiki_row(saved["note_id"])
        for other in ({"markdown_body": "同号异稿"}, {"title": "重名"}, {"type": "世界观"}, {"pinned": False},
                      {"aliases": ["潮"]}):
            with self.subTest(field=next(iter(other))):
                status, _ = self.api("POST", "/api/studio/wiki/note", {**fields, **other})
                self.assertEqual(status, 409)
                self.assertEqual(self.wiki_row(saved["note_id"]), initial)
        changed = self.call("studio/wiki/note", {
            "note_id": saved["note_id"], "title": "潮汐", "type": "规则", "markdown_body": "另一窗口手改",
            "expected_note_revision": saved["note_revision"],
        })["note"]
        self.assertNotEqual(saved["note_revision"], changed["note_revision"])
        self.assertEqual(self.api("POST", "/api/studio/wiki/note", fields)[0], 409)
        self.assertEqual(self.wiki_row(saved["note_id"])["markdown_body"], "另一窗口手改")

    def test_wiki_stale_window_cannot_replace_pin_or_delete(self):
        first = self.pin(1, "初稿")["note"]
        request = {"note_id": first["note_id"], "expected_note_revision": first.get("note_revision")}
        self.call("studio/wiki/note", {**request, "title": first["title"], "type": "规则",
                                       "markdown_body": "手改", "pinned": True})
        latest = self.wiki_row(first["note_id"])
        for change in ({"pin_only": True, "pinned": False}, {"title": "新标题", "markdown_body": "新稿"},
                       {"delete": True}):
            with self.subTest(operation=next(iter(change))):
                status, _ = self.api("POST", "/api/studio/wiki/note", {**request, **change})
                self.assertEqual(status, 409)
                self.assertEqual(self.wiki_row(first["note_id"]), latest)

    def test_wiki_pin_updates_only_pin_and_keeps_custom_metadata(self):
        saved = self.call("studio/wiki/note", {
            "title": "渡口", "type": "地点", "markdown_body": "[[旧桥]]\n#渡口", "aliases": ["渡头"],
            "tags": ["手动"], "properties": {"潮位": "高"},
        })["note"]
        initial = self.wiki_row(saved["note_id"])
        self.assertEqual(self.api("POST", "/api/studio/wiki/note", {
            "note_id": saved["note_id"], "title": "只返回了标题", "expected_note_revision": saved["note_revision"],
        })[0], 400)
        self.assertEqual(self.wiki_row(saved["note_id"]), initial)
        output = self.call("studio/wiki/note", {
            "note_id": saved["note_id"], "expected_note_revision": saved.get("note_revision"),
            "pin_only": True, "pinned": True,
        })
        pinned = output["note"]
        self.assertTrue(pinned["pinned"])
        row = self.wiki_row(saved["note_id"])
        for key, value in initial.items():
            if key not in {"pinned", "updated_at"}:
                self.assertEqual(row[key], value, key)
        updated = self.call("studio/wiki/note", {
            "note_id": pinned["note_id"], "expected_note_revision": pinned["note_revision"],
            "title": "晨渡", "type": "地点", "markdown_body": "新[[渡船]]\n#晨雾", "aliases": "过河",
            "pinned": True,
        })["note"]
        self.assertEqual(updated["properties"]["潮位"], "高")
        self.assertIn("手动", updated["tags"])
        self.assertNotIn("渡口", updated["tags"])
        self.assertIn("晨雾", updated["tags"])
        self.assertEqual(updated["aliases"], ["过河"])

    def test_wiki_entity_pin_only_and_description_update(self):
        existing = self.wiki_node("沈浪")
        base = self.call("state")
        identity = {"source_entity_id": existing["source_id"], "note_id": ""}
        # 只有明确传入空字符串才表示主动清空正文，字段缺失不能影响共用设定说明。
        incomplete = {**identity, "expected_note_revision": existing["note_revision"], "pinned": True}
        self.assertEqual(self.api("POST", "/api/studio/wiki/note", incomplete)[0], 400)
        self.assertEqual(self.call("state")["records"], base["records"])
        pin = self.call("studio/wiki/note", {
            **identity, "expected_note_revision": existing.get("note_revision"), "pin_only": True, "pinned": True,
        })["note"]
        self.assertTrue(pin["pinned"])
        self.assertEqual(pin["markdown_body"], "普通旅人。")
        self.assertEqual(pin["title"], "沈浪")
        self.assertEqual(self.call("state")["version"], base["version"])
        self.assertEqual(self.call("state")["records"], base["records"])
        latest = {"source_entity_id": pin["source_id"], "note_id": pin["note_id"],
                  "expected_note_revision": pin["note_revision"]}
        body = "风" * 19999 + "🌙"
        note = self.call("studio/wiki/note", {**latest, "markdown_body": body, "pinned": True})["note"]
        self.assertEqual(note["markdown_body"], body)
        after = self.call("state")
        self.assertGreater(after["version"], base["version"])
        record = next(r for r in after["records"] if r["id"] == existing["source_id"])
        self.assertEqual(record["description"], body)
        self.assertEqual(self.api("POST", "/api/studio/wiki/note", {
            **latest, "expected_note_revision": note["note_revision"], "markdown_body": body + "雨",
        })[0], 400)
        self.assertEqual(self.call("state")["version"], after["version"])
        self.assertEqual(self.wiki_node("沈浪")["markdown_body"], body)
        cleared = self.call("studio/wiki/note", {
            **latest, "expected_note_revision": note["note_revision"], "markdown_body": "",
        })["note"]
        self.assertEqual(cleared["markdown_body"], "")
        current = next(r for r in self.call("state")["records"] if r["id"] == existing["source_id"])
        self.assertEqual(current["description"], "")

    def test_wiki_entity_conflict_with_card_edit_before_and_after_first_note(self):
        for has_note, name in ((False, "沈浪"), (True, "钟明")):
            with self.subTest(linked=has_note):
                record = self.wiki_node(name)
                if has_note:
                    record = self.call("studio/wiki/note", {
                        "source_entity_id": record["source_id"], "title": name, "markdown_body": "初稿", "type": "人物",
                    })["note"]
                change = {"source_entity_id": record["source_id"], "note_id": record["note_id"],
                          "expected_note_revision": record.get("note_revision")}
                self.assertEqual(self.api("PATCH", "/api/records/" + record["source_id"], {
                    "description": "设定卡的新说明",
                })[0], 200)
                state = self.call("state")
                for input_fields in ({"title": name, "markdown_body": "错误说明"}, {"pin_only": True, "pinned": True}):
                    self.assertEqual(self.api("POST", "/api/studio/wiki/note", {**change, **input_fields})[0], 409)
                    self.assertEqual(self.call("state")["records"], state["records"])
                current = self.wiki_node(name)
                self.assertNotEqual(current["note_revision"], record["note_revision"])
                pinned = self.call("studio/wiki/note", {
                    **change, "expected_note_revision": current["note_revision"], "pin_only": True, "pinned": True,
                })["note"]
                self.assertTrue(pinned["pinned"])
                self.assertEqual(self.call("state")["records"], state["records"])

    def test_wiki_cross_link_matching_and_deleted_note_guard(self):
        a, b = self.wiki_node("沈浪"), self.wiki_node("钟明")
        note = self.call("studio/wiki/note", {
            "source_entity_id": a["source_id"], "title": "沈浪", "markdown_body": "月下旅人",
        })["note"]
        custom = self.pin(3, "旧桥")["note"]
        before = self.call("state")
        for fields in ({"source_entity_id": b["source_id"], "note_id": note["note_id"]},
                       {"source_entity_id": b["source_id"], "note_id": custom["note_id"]},
                       {"note_id": note["note_id"]}, {"note_id": "wn_missing"}):
            with self.subTest(fields=fields):
                status, _ = self.api("POST", "/api/studio/wiki/note", {
                    **fields, "title": "禁止覆盖", "markdown_body": "混写",
                })
                self.assertIn(status, {400, 409})
                self.assertEqual(self.call("state")["records"], before["records"])
        self.assertEqual(self.wiki_node("沈浪")["markdown_body"], "月下旅人")
        self.assertEqual(self.wiki_node(custom["title"])["markdown_body"], "旧桥")

    def pin(self, index, body):
        return self.call("studio/wiki/note", {
            "title": f"戒条{index:02d}", "type": "规则", "markdown_body": body, "pinned": True,
        })

    def test_nine_user_pins_and_non_silent_capacity(self):
        for i in range(1, 10):
            self.pin(i, f"优先规则{i:02d}")
        preview = self.preview(self.a)
        text = json.dumps(preview["messages"], ensure_ascii=False)
        self.assertTrue(all(f"优先规则{i:02d}" in text for i in range(1, 10)))
        self.assertEqual(preview["memory_report"]["omitted_count"], 0)
        self.assertNotIn("memory_report", text)
        for i in range(10, 26):
            graph = self.pin(i, f"优先规则{i:02d}")["graph"]
        self.assertEqual(graph["stats"]["pin_capacity"]["omitted_count"], 1)
        preview = self.preview(self.a)
        text = json.dumps(preview["messages"], ensure_ascii=False)
        omitted = [i for i in range(1, 26) if f"优先规则{i:02d}" not in text]
        self.assertGreaterEqual(len(omitted), 1)
        self.assertEqual(preview["memory_report"]["omitted_count"], len(omitted))
        self.assertEqual(set(preview["memory_report"]["omitted"]), {f"戒条{i:02d}" for i in omitted})

    def test_long_note_is_saved_intact_and_preview_discloses_shortening(self):
        body = "雨" * 220 + "不可忽略的末尾"
        saved = self.pin(1, body)
        self.assertEqual(saved["note"]["markdown_body"], body)
        self.assertEqual(saved["graph"]["stats"]["pin_capacity"]["shortened"], ["戒条01"])
        preview = self.preview(self.a)
        self.assertEqual(preview["memory_report"]["shortened"], ["戒条01"])
        sent = json.dumps(preview["messages"], ensure_ascii=False)
        self.assertIn("雨" * 220, sent)
        self.assertNotIn("不可忽略的末尾", sent)

    def test_actor_must_be_the_deceased(self):
        self.call("studio/world-ledger/commit", {
            "chapter_id": self.a,
            "character_states": [{"entity_name": "沈浪", "attribute": "生死状态", "value": "已亡故"}],
        })
        for line, expected in [
            ("钟明抬手为沈浪的遗体盖上白布。", False),
            ("钟明对沈浪说道，别怕。", False),
            ("钟明想起沈浪当年推开房门。", False),
            ("沈浪推开房门，低声问店小二要了一壶茶。", True),
            ("雨中，沈浪忽然拔剑相向。", True),
        ]:
            with self.subTest(line=line):
                audit = self.call("studio/editorial-audit", {
                    "text": line, "task": "continue", "chapter_id": self.b,
                    "selection_mode": False, "use_ai_models": False,
                })["audit"]
                warnings = [x for x in audit["consistency_findings"] if x.get("category") == "dead_character_revival"]
                self.assertEqual(bool(warnings), expected)


if __name__ == "__main__":
    unittest.main(verbosity=2)
