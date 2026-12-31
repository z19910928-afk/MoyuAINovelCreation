"""Book-scoped outline generation, materialization, stage integrity and style checks."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_studio_ext, moyu_studio_outline as outline, moyu_studio_style as style
from backend import moyu_workspace as workspace, server


class LocalHandler(server.Handler):
    def log_message(self, format, *args):
        pass


class OutlineRegression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        moyu_studio_ext.install(server)

    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-outline-")))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(home), "MOYU_DB": str(home / "book.db"),
            "MOYU_CREDENTIALS_DIR": str(home / "creds"), "MOYU_BACKUP_DIR": str(home / "backups"),
        }, clear=True))
        self.enterContext(patch.object(server, "DB_PATH", home / "book.db"))
        provider = self.enterContext(patch.object(server, "call_ai_provider", side_effect=AssertionError("external call")))
        self.addCleanup(provider.assert_not_called)
        server.init_db()
        self.conn = self.enterContext(closing(server.connect()))
        moyu_studio_ext._ensure_studio_db_ready(server, self.conn)
        self.owner = self.new_book("东桥")
        self.pid, self.bid, _ = self.owner
        self.enterContext(workspace.use_scope(*self.owner))
        self.http = self.enterContext(server.ThreadingHTTPServer(("127.0.0.1", 0), LocalHandler))
        worker = threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 3)
        self.addCleanup(self.http.shutdown)

    def new_book(self, title):
        with self.conn:
            book = server.new_project(self.conn, {"title": title})
            pid = book["project"]["id"]
            scope = workspace.resolve_scope(self.conn, pid)
            with workspace.use_scope(*scope):
                server.ensure_seed(self.conn)
            blueprint = {
                "volumes": [
                    {"id": "v1", "title": "第一卷", "chapters": [{"id": "p1", "title": "同名"}]},
                    {"id": "v2", "title": "第二卷", "chapters": [
                        {"id": "p2", "title": "同名", "goal": "上桥", "pov": "阿江", "hook": "下雨",
                         "scenes": [{"id": "s1", "title": "雨水", "goal": "停船"}]},
                        {"id": "p3", "title": "同名", "goal": "渡河"},
                        {"id": "p4", "title": "归来", "goal": "听钟"},
                    ]},
                ]
            }
            workspace.put_blueprint(self.conn, pid, scope[1], {"expected_version": 0, "blueprint": blueprint})
            outline.ensure_outline_schema(self.conn)
        return scope

    def request(self, route, payload, status=200, scope=None):
        pid, bid, _ = scope or self.owner
        headers = {"Content-Type": "application/json", "X-Moyu-Project": pid, "X-Moyu-Branch": bid}
        with closing(HTTPConnection("127.0.0.1", self.http.server_port, timeout=12)) as client:
            client.request("POST", "/api/studio/outline/" + route, json.dumps(payload).encode(), headers)
            response = client.getresponse()
            body = response.read()
            self.assertEqual(response.status, status, body[:320])
        return json.loads(body)

    def meta(self):
        return outline.read_outline_meta(self.conn, self.pid, self.bid)

    def seed_stages(self, volume="v2"):
        with self.conn:
            return outline.save_volume_stages(self.conn, self.pid, self.bid, volume, [
                {"id": "first_" + volume, "stage_name": "第一幕", "start_chapter": 1, "end_chapter": 4},
                {"id": "last_" + volume, "stage_name": "第二幕", "start_chapter": 5, "end_chapter": 7},
            ], server.now())

    def generate(self, kind, response=None, during=None, volume="v2", **overrides):
        calls = []

        def fake(_provider, _cfg, _system, prompt, **options):
            calls.append((prompt, options))
            if during:
                during()
            return response, "local"

        fn = {"stages": outline.generate_volume_stages_with_llm, "guide": outline.generate_volume_guide_with_llm,
              "audit": outline.audit_volume_stage}[kind]
        if kind != "audit":
            overrides["volume_id"] = volume
        with self.conn:
            result = fn(
                conn=self.conn, service=server, moyu_provider=None,
                moyu_model_connections=SimpleNamespace(_payload=lambda *_: {}),
                call_conception_llm=fake, resolve_role_cfg=lambda *_: {"model": "local"},
                read_role_routing=lambda *_: {}, is_synthetic_cfg=lambda *_a, **_k: False,
                pid=self.pid, bid=self.bid, force_offline=response is None, **overrides,
            )
        self.assertEqual(len(calls), int(response is not None))
        return result, calls

    def test_concurrent_guide_edits_keep_exactly_one_writer(self):
        original = self.request("volume-guide", {"volume_id": "v2", "main_target": "初稿",
                                                 "expected_guide": None})["volume_guide"]
        barrier = threading.Barrier(2)

        def write(target):
            headers = {"Content-Type": "application/json", "X-Moyu-Project": self.pid, "X-Moyu-Branch": self.bid}
            body = {"volume_id": "v2", "main_target": target, "expected_guide": original}
            with closing(HTTPConnection("127.0.0.1", self.http.server_port, timeout=12)) as client:
                barrier.wait(timeout=5)
                client.request("POST", "/api/studio/outline/volume-guide", json.dumps(body).encode(), headers)
                response = client.getresponse()
                response.read()
                return response.status, target

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = sorted(pool.map(write, ["先渡河", "先上桥"]))
        self.assertEqual([200, 409], [status for status, _ in results])
        self.assertEqual(self.meta()["volume_guides"]["v2"]["main_target"], results[0][1])
        self.request("volume-guide", {"volume_id": "v2", "expected_guide": None}, 409)
        self.request("volume-guide", {"volume_id": "v1", "expected_guide": None})

    def test_stale_stage_update_and_delete_require_rechecking(self):
        previous = self.seed_stages()
        first = previous[0]
        result = self.request("stages/save", {"volume_id": "v2", "expected_stages": previous,
                                               "stages": [{**first, "stage_name": "改过的第一幕"}]})
        self.request("stages/save", {"volume_id": "v2", "expected_stages": previous,
                                     "stages": [first]}, 409)
        self.request("stages/delete", {"stage_id": first["id"], "expected_stage": first}, 409)
        self.assertEqual(self.meta()["stages_by_volume"]["v2"], result["stages"])
        self.request("stages/delete", {"stage_id": first["id"], "expected_stage": result["stages"][0]})
        self.assertEqual(len(self.meta()["stages_by_volume"]["v2"]), 1)

    def test_stage_replacement_checks_visible_stages_links_and_guide_before_generation(self):
        stages = self.seed_stages()
        guide = self.request("volume-guide", {"volume_id": "v2", "main_target": "保留手稿"})["volume_guide"]
        self.request("chapter-ext", {"plan_id": "p2", "volume_id": "v2", "stage_id": "first_v2",
                                     "conflict_beat": "手写节拍"})
        body = {"volume_id": "v2", "force_offline": True, "expected_stages": stages,
                "expected_stage_links": {"p2": "first_v2"}, "expected_guide": guide}
        before = self.meta()
        with patch.object(outline, "generate_volume_stages_with_llm", side_effect=AssertionError("不能先生成")) as run:
            for stale in ({"expected_stages": []}, {"expected_guide": None}, {"expected_stage_links": {}},
                          {"expected_stage_links": {"p2": "last_v2"}}):
                with self.subTest(stale=stale):
                    self.request("stages/generate", {**body, **stale}, 409)
                    self.assertEqual(self.meta(), before)
            run.assert_not_called()
        saved = self.request("stages/generate", body)
        self.assertEqual(saved["source"], "offline")
        after = self.meta()
        self.assertEqual(after["volume_guides"]["v2"], guide)
        self.assertEqual(after["stages_by_volume"]["v2"], saved["stages"])
        self.assertEqual(after["chapter_plan_exts"]["p2"]["stage_id"], "")
        self.assertEqual(after["chapter_plan_exts"]["p2"]["conflict_beat"], "手写节拍")

    def test_stage_generation_legacy_request_without_expected_fields(self):
        reply = self.request("stages/generate", {"volume_id": "v1", "force_offline": True, "stage_count": 3})
        self.assertEqual(len(reply["stages"]), 3)
        self.assertEqual(self.meta()["stages_by_volume"]["v1"], reply["stages"])

    def test_stage_replacement_rechecks_chapter_links_after_generation(self):
        stages = self.seed_stages()

        def link_during_generation():
            with closing(server.connect()) as other, other:
                outline.save_chapter_plan_exts(other, self.pid, self.bid, [
                    {"plan_id": "p3", "volume_id": "v2", "stage_id": "last_v2", "target_metrics": "刚填的新资料"}
                ], server.now())

        with self.assertRaisesRegex(ValueError, "阶段关联"):
            self.generate("stages", {"stages": [{"stage_name": "旧回复"}]}, link_during_generation)
        current = self.meta()
        self.assertEqual(current["stages_by_volume"]["v2"], stages)
        self.assertEqual(current["chapter_plan_exts"]["p3"]["stage_id"], "last_v2")
        self.assertEqual(current["chapter_plan_exts"]["p3"]["target_metrics"], "刚填的新资料")

    def test_new_stage_count_preserves_guide_text_and_other_volume_links(self):
        self.seed_stages("v1")
        self.request("volume-guide", {"volume_id": "v2", "main_target": "靠岸", "core_conflict": "渡口之争",
                                      "compiled_guide_text": "自定指南原文"})

        def link_other_volume():
            with closing(server.connect()) as other, other:
                outline.save_chapter_plan_exts(other, self.pid, self.bid, [
                    {"plan_id": "p1", "volume_id": "v1", "stage_id": "first_v1"}
                ], server.now())

        saved, _ = self.generate("stages", {"stages": [{"stage_name": "鸣钟"}]}, link_other_volume)
        current = self.meta()
        self.assertEqual(current["stages_by_volume"]["v2"], saved["stages"])
        self.assertEqual(current["chapter_plan_exts"]["p1"]["stage_id"], "first_v1")
        self.assertEqual(current["volume_guides"]["v2"]["stage_count_hint"], 1)
        self.assertEqual(current["volume_guides"]["v2"]["compiled_guide_text"], "自定指南原文")
        self.assertEqual(current["volume_guides"]["v2"]["main_target"], "靠岸")


    def test_deleted_stage_declines_complete_extension_batch(self):
        first = self.seed_stages()[0]
        self.request("stages/delete", {"stage_id": first["id"], "expected_stage": first})
        self.request("chapter-ext", {"items": [
            {"plan_id": "p3", "volume_id": "v2", "target_metrics": "这条也不写", "expected_ext": None},
            {"plan_id": "p2", "volume_id": "v2", "stage_id": first["id"], "expected_ext": None},
        ]}, 409)
        self.assertEqual(self.meta()["chapter_plan_exts"], {})

    def test_stage_choice_is_scoped_and_can_be_cleared(self):
        self.seed_stages("v1")
        self.seed_stages("v2")
        item = {"plan_id": "p2", "volume_id": "v2", "stage_id": "first_v1"}
        self.request("chapter-ext", item, 409)
        self.assertEqual(self.meta()["chapter_plan_exts"], {})
        item["stage_id"] = "first_v2"
        first = self.request("chapter-ext", item)["items"][0]
        self.assertEqual(first["stage_id"], "first_v2")
        partial = self.request("chapter-ext", {"plan_id": "p2", "conflict_beat": "回家"})["items"][0]
        self.assertEqual(partial["stage_id"], "first_v2")
        next_stage = self.request("chapter-ext", {"plan_id": "p2", "stage_id": "last_v2"})["items"][0]
        self.assertEqual(next_stage["volume_id"], "v2")
        self.assertEqual(next_stage["stage_id"], "last_v2")
        cleared = self.request("chapter-ext", {"plan_id": "p2", "stage_id": "", "expected_ext": next_stage})["items"][0]
        self.assertEqual(cleared["stage_id"], "")
        self.assertEqual(cleared["conflict_beat"], "回家")

    def test_stale_chapter_extension_rejects_whole_batch(self):
        original = self.request("chapter-ext", {"plan_id": "p2", "volume_id": "v2",
                                                 "conflict_beat": "初稿", "expected_ext": None})["items"][0]
        self.request("chapter-ext", {"plan_id": "p2", "conflict_beat": "第二稿", "expected_ext": original})
        self.request("chapter-ext", {"items": [
            {"plan_id": "p3", "target_metrics": "不能一并写入", "expected_ext": None},
            {"plan_id": "p2", "conflict_beat": "迟到的内容", "expected_ext": original},
        ]}, 409)
        extensions = self.meta()["chapter_plan_exts"]
        self.assertNotIn("p3", extensions)
        self.assertEqual(extensions["p2"]["conflict_beat"], "第二稿")

    def test_repeated_materialization_keeps_both_versions(self):
        params = {"volume_id": "v2", "plan_id": "p2"}
        first = self.request("chapter-plan/materialize", params)
        self.assertFalse(first["already_exists"])
        self.assertEqual(first["blueprint_version"], 2)
        self.assertEqual(first["chapter"]["scene_plan"], "1. 雨水：停船")
        self.assertEqual(first["chapter"]["scenes"][0]["id"], "s1")
        self.assertEqual(first["blueprint"]["volumes"][1]["chapters"][0]["chapter_id"], first["chapter"]["id"])
        before = list(self.conn.iterdump())
        again = self.request("chapter-plan/materialize", params)
        self.assertTrue(again["already_exists"])
        for key in ("chapter", "chapters", "blueprint", "blueprint_version", "version"):
            self.assertEqual(again.get(key), first[key], key)
        self.assertEqual(before, list(self.conn.iterdump()))

    def test_concurrent_same_plan_creates_one_chapter(self):
        params = {"volume_id": "v2", "plan_id": "p2"}
        with ThreadPoolExecutor(max_workers=4) as pool:
            replies = list(pool.map(lambda _: self.request("chapter-plan/materialize", params), range(4)))
        self.assertEqual(sum(not r["already_exists"] for r in replies), 1)
        self.assertEqual(len({r["chapter"]["id"] for r in replies}), 1)
        self.assertEqual({r.get("blueprint_version") for r in replies}, {2})
        self.assertEqual(len(server.chapter_rows(self.conn)), 2)

    def test_different_books_reuse_plan_id_without_sharing_chapters(self):
        other = self.new_book("西桥")
        params = {"volume_id": "v2", "plan_id": "p2"}
        a = self.request("chapter-plan/materialize", params)
        b = self.request("chapter-plan/materialize", params, scope=other)
        self.assertNotEqual(a["chapter"]["id"], b["chapter"]["id"])
        self.assertEqual(a["chapter"]["project_id"], self.pid)
        self.assertEqual(b["chapter"]["project_id"], other[0])
        self.assertEqual(workspace.current_scope(), self.owner)
        self.assertRaises(LookupError, workspace.resolve_scope, self.conn, self.pid, other[1])

    def test_materialization_rejects_inconsistent_active_scope(self):
        other = self.new_book("西桥")
        before = list(self.conn.iterdump())
        with self.assertRaises(ValueError), self.conn:
            outline.materialize_single_chapter_plan(self.conn, server, other[0], other[1], "v2", "p2")
        self.assertEqual(before, list(self.conn.iterdump()))

    def test_materialization_rejects_missing_plan_or_volume(self):
        for vid, plan in [("v0", "p1"), ("v2", "p1"), ("v2", "p8")]:
            before = list(self.conn.iterdump())
            self.request("chapter-plan/materialize", {"volume_id": vid, "plan_id": plan}, 400)
            self.assertEqual(before, list(self.conn.iterdump()))

    def test_bad_scene_data_cannot_create_partial_chapter(self):
        base = workspace.blueprint_row(self.conn, self.pid, self.bid)["blueprint"]
        for scenes in ({"title": "错位"}, ["无效场景"], [None, {"title": "有效场景"}]):
            with self.subTest(scenes=scenes):
                base["volumes"][1]["chapters"][0]["scenes"] = scenes
                with self.conn:
                    self.conn.execute("UPDATE app_blueprint SET payload_json=? WHERE project_id=?",
                                      (json.dumps(base), self.pid))
                before = list(self.conn.iterdump())
                self.request("chapter-plan/materialize", {"volume_id": "v2", "plan_id": "p2"}, 400)
                self.assertEqual(before, list(self.conn.iterdump()))

    def test_same_title_uses_plan_identity_for_next_boundary(self):
        self.request("chapter-plan/materialize", {"volume_id": "v2", "plan_id": "p2"})
        current = self.request("chapter-plan/materialize", {"volume_id": "v2", "plan_id": "p3"})["chapter"]
        quick = outline.build_chapter_outline_quickview(self.conn, self.pid, self.bid, current["id"], server)
        self.assertEqual(quick["chapter"]["goal"], "渡河")
        self.assertEqual(quick["quickview"]["next_chapter_boundary"]["goal"], "听钟")
        self.assertIsNone(outline.build_chapter_outline_quickview(self.conn, self.pid, self.bid, "gone", server)["chapter"])

    def test_missing_optional_volumes_and_cross_volume_boundary(self):
        current = {"id": "ch", "plan_id": "p1", "volume_id": "v1"}
        guide = outline.build_chapter_anti_spoiler_and_guide
        for empty in ({}, {"volumes": None}, {"volumes": 1}, {"volumes": [{"id": "v1", "chapters": 1}]}):
            self.assertEqual(guide(self.conn, self.pid, self.bid, current, [current], empty), {})
        bp = workspace.blueprint_row(self.conn, self.pid, self.bid)["blueprint"]
        result = guide(self.conn, self.pid, self.bid, current, [current], bp)
        self.assertEqual(result["next_chapter_boundary"]["goal"], "上桥")

    def test_bad_replace_all_keeps_previous_stages(self):
        self.seed_stages()
        before = self.meta()
        for fields in ({}, {"stages": None}, {"stages": "文字"}, {"stages": {}},
                       {"stages": [None]}, {"stages": [{}]}, {"stages": [{"id": "a"}, 3]},
                       {"stages": [{"start_chapter": [1]}]}, {"stages": [{"stage_index": 2**63}]},
                       {"stages": [{"id": "a"}, {"id": "a"}]},
                       {"stages": [{"id": "a"}], "replace_all": "false"}):
            with self.subTest(fields=fields):
                self.request("stages/save", {"volume_id": "v2", "replace_all": True, **fields}, 400)
                self.assertEqual(before, self.meta())

    def test_intentional_clear_removes_only_own_stage_links(self):
        self.seed_stages()
        self.seed_stages("v1")
        with self.conn:
            outline.save_chapter_plan_exts(self.conn, self.pid, self.bid, [
                {"plan_id": "p1", "stage_id": "first_v1", "volume_id": "v1"},
                {"plan_id": "p2", "stage_id": "last_v2", "volume_id": "v2", "conflict_beat": "相遇"},
            ], server.now())
        result = self.request("stages/save", {"volume_id": "v2", "stages": [], "replace_all": True})
        self.assertEqual(result["stages"], [])
        ext = self.meta()["chapter_plan_exts"]
        self.assertEqual(ext["p1"]["stage_id"], "first_v1")
        self.assertEqual(ext["p2"]["stage_id"], "")
        self.assertEqual(ext["p2"]["conflict_beat"], "相遇")
        self.assertEqual(len(self.meta()["stages_by_volume"]["v1"]), 2)

    def test_wizard_maps_relative_and_absolute_ordinals(self):
        beats = [{"stage": "开局第1-3章"}, {"stage": "收束第4-8章"}]
        for values in (["1", 5], [21, "25"]):
            with self.subTest(values=values):
                result = self.request("wizard-import", {
                    "volume_id": "v2", "volume_start_ordinal": 21, "beats": beats,
                    "volume_guide": {"stage_count_hint": 5, "main_target": "到达对岸"},
                    "chapter_exts": [{"plan_id": "p2", "chapter_ordinal": values[0]},
                                     {"plan_id": "p3", "ordinal": values[1]}],
                })
                self.assertEqual(result["volume_guide"]["stage_count_hint"], 2)
                self.assertEqual([s["start_chapter"] for s in result["stages"]], [21, 24])
                self.assertEqual([s["id"] for s in result["stages"]], [x["stage_id"] for x in result["chapter_exts"]])

    def test_wizard_ignores_non_decimal_ordinal_and_optional_nulls(self):
        result = self.request("wizard-import", {
            "volume_id": "v1", "volume_guide": None, "beats": None, "chapter_exts": None,
        })
        self.assertEqual(result["volume_guide"]["stage_count_hint"], 4)
        self.assertEqual(result["chapter_exts"], [])
        result = self.request("wizard-import", {
            "volume_id": "v2", "volume_start_ordinal": 21,
            "beats": [{"stage": "第1-1章"}, {"stage": "第2-3章"}],
            "chapter_exts": [{"plan_id": "p2"}, {"plan_id": "p3", "ordinal": "²"}],
        })
        self.assertEqual([s["id"] for s in result["stages"]], [x["stage_id"] for x in result["chapter_exts"]])

    def test_wizard_bad_batch_does_not_discard_valid_outline(self):
        self.seed_stages()
        before = self.meta()
        for values in ({"beats": ["旧"]}, {"beats": [{"stage": "首幕"}, 42]},
                       {"beats": "错"}, {"volume_guide": []}, {"words_per_chapter": [1]},
                       {"volume_expected_chapters": [3]}, {"chapter_exts": [{"plan_id": "p2"}, None]},
                       {"chapter_exts": [{"plan_id": f"p{i}"} for i in range(201)]}):
            with self.subTest(values=list(values)):
                self.request("wizard-import", {"volume_id": "v2", **values}, 400)
                self.assertEqual(before, self.meta())

    def test_generation_offline_and_model_prompt_volume_identity(self):
        self.seed_stages("v1")
        guide, _ = self.generate("guide")
        self.assertEqual(guide["source"], "offline")
        plan, _ = self.generate("stages", stage_count=2, chapters_per_stage=6)
        self.assertEqual([(s["start_chapter"], s["end_chapter"]) for s in plan["stages"]], [(8, 13), (14, 19)])
        guide, messages = self.generate("guide", {"main_target": "寻找河灯"})
        self.assertEqual(guide["volume_guide"]["main_target"], "寻找河灯")
        self.assertIn("第二卷 [当前]", messages[0][0])
        self.assertIn("第一卷", messages[0][0])

    def test_relative_stage_defaults_do_not_double_offset(self):
        self.seed_stages("v1")
        result, calls = self.generate("stages", {"stages": [
            {"stage_name": "起", "start_chapter": "1", "end_chapter": 4},
            {"stage_name": "落"},
        ]}, stage_count=2, chapters_per_stage=5)
        self.assertEqual([(s["start_chapter"], s["end_chapter"]) for s in result["stages"]], [(8, 11), (12, 16)])
        self.assertIn("第二卷 [当前]", calls[0][0])

    def test_new_prior_stage_boundaries_preserve_all_changes_and_block_stale_stages(self):
        self.seed_stages()
        self.request("volume-guide", {"volume_id": "v2", "compiled_guide_text": "保留本卷手稿"})
        self.request("chapter-ext", {"items": [
            {"plan_id": "p3", "volume_id": "v2", "stage_id": "last_v2", "target_metrics": "保留本卷绑定"}
        ]})
        for edit in ("extend", "shorten", "add", "delete", "earlier_stage"):
            with self.subTest(edit=edit):
                prior = self.seed_stages("v1")
                updated = {}

                def revise(edit=edit, prior=prior, updated=updated):
                    self.assertFalse(self.conn.in_transaction)
                    if edit == "delete":
                        self.request("stages/delete", {"stage_id": prior[-1]["id"], "expected_stage": prior[-1]})
                    else:
                        if edit == "add":
                            row = {"id": "extra", "stage_index": 3, "start_chapter": 8, "end_chapter": 12}
                        else:
                            row = dict(prior[0 if edit == "earlier_stage" else -1])
                            row["end_chapter"] = 6 if edit == "shorten" else 12
                        self.request("stages/save", {"volume_id": "v1", "expected_stages": prior, "stages": [row]})
                    updated.update(self.meta())

                with self.assertRaisesRegex(ValueError, "起始章号"):
                    self.generate("stages", {"stages": [{"stage_name": "回信", "start_chapter": "1"}]}, revise)
                self.assertEqual(self.meta(), updated)
                self.assertEqual(updated["chapter_plan_exts"]["p3"]["stage_id"], "last_v2")
                self.assertEqual(updated["volume_guides"]["v2"]["compiled_guide_text"], "保留本卷手稿")

    def test_stage_origin_accepts_unrelated_prior_and_later_edits(self):
        row = workspace.blueprint_row(self.conn, self.pid, self.bid)
        row["blueprint"]["volumes"].append({"id": "v3", "title": "后卷", "chapters": []})
        with self.conn:
            workspace.put_blueprint(self.conn, self.pid, self.bid, {
                "expected_version": row["version"], "blueprint": row["blueprint"],
            })
        prior = self.seed_stages("v1")

        def revise():
            self.request("stages/save", {"volume_id": "v1", "expected_stages": prior, "stages": [
                {**prior[0], "stage_name": "前卷改名", "stage_index": 2}, {**prior[1], "stage_index": 1}
            ]})
            self.request("stages/save", {"volume_id": "v3", "expected_stages": [], "stages": [
                {"id": "new_later", "stage_name": "后卷追加", "start_chapter": 20, "end_chapter": 29}
            ]})

        saved, _ = self.generate("stages", {"stages": [{"stage_name": "卷首"}]}, revise)
        self.assertEqual(saved["stages"][0]["start_chapter"], 8)
        now = self.meta()["stages_by_volume"]
        self.assertEqual([stage["end_chapter"] for stage in now["v1"]], [7, 4])
        self.assertEqual(now["v1"][-1]["stage_name"], "前卷改名")
        self.assertEqual(now["v3"][0]["stage_name"], "后卷追加")

    def test_stage_origin_is_rechecked_inside_existing_offline_write(self):
        prior = self.seed_stages("v1")
        self.seed_stages()
        reads = []
        latest = {}
        read = outline.read_outline_meta

        def interleave(conn, project, branch):
            reads.append(conn.in_transaction)
            snapshot = read(conn, project, branch)
            if len(reads) == 1:
                self.request("stages/save", {"volume_id": "v1", "expected_stages": prior, "stages": [
                    {**prior[-1], "end_chapter": 12}
                ]})
                latest.update(read(conn, project, branch))
            return snapshot

        with patch.object(outline, "read_outline_meta", interleave):
            with self.assertRaisesRegex(ValueError, "起始章号"):
                self.generate("stages")
        self.assertEqual(reads, [False, True])
        self.assertEqual(self.meta(), latest)
        saved, _ = self.generate("stages")
        self.assertEqual(saved["stages"][0]["start_chapter"], 13)

    def test_stage_generation_and_import_use_greatest_end_ordinal(self):
        prior = self.seed_stages("v1")
        self.request("stages/save", {"volume_id": "v1", "expected_stages": prior, "stages": [
            {**prior[0], "stage_index": 9}, {**prior[1], "stage_index": 3, "end_chapter": 12}
        ]})
        old = self.meta()["stages_by_volume"]["v1"]
        self.assertEqual([r["end_chapter"] for r in old], [12, 4])
        for response in (None, {"stages": [{"stage_name": "卷首", "start_chapter": 1}]}):
            with self.subTest(response=response):
                generated, _ = self.generate("stages", response)
                self.assertEqual(generated["stages"][0]["start_chapter"], 13)
        for supplied, expected in (({}, 13), ({"volume_start_ordinal": 21}, 21)):
            with self.subTest(start=expected):
                imported = self.request("wizard-import", {
                    "volume_id": "v2", "beats": [{"stage": "第1-3章"}], **supplied,
                })
                self.assertEqual(imported["stages"][0]["start_chapter"], expected)
        self.assertEqual(self.meta()["stages_by_volume"]["v1"], old)

    def test_stage_generation_preserves_planned_and_empty_volume_offsets(self):
        row = workspace.blueprint_row(self.conn, self.pid, self.bid)
        volumes = row["blueprint"]["volumes"]
        volumes[0]["chapters"].extend({"id": f"extra_{i}"} for i in range(10))
        volumes.insert(1, {"id": "empty", "title": "留空", "chapters": []})
        with self.conn:
            workspace.put_blueprint(self.conn, self.pid, self.bid, {
                "expected_version": row["version"], "blueprint": row["blueprint"],
            })
        prior = self.seed_stages("v1")

        def increase_below_plan():
            self.request("stages/save", {"volume_id": "v1", "expected_stages": prior, "stages": [
                {**prior[-1], "end_chapter": 9}
            ]})

        result, _ = self.generate("stages", {"stages": [{"stage_name": "开场"}]}, increase_below_plan)
        self.assertEqual(result["stages"][0]["start_chapter"], 13)
        self.assertEqual(self.meta()["stages_by_volume"]["v1"][-1]["end_chapter"], 9)

        def add_adjacent_stage():
            self.request("stages/save", {"volume_id": "empty", "expected_stages": [], "stages": [
                {"id": "new_adjacent", "start_chapter": 12, "end_chapter": 14}
            ]})

        with self.assertRaisesRegex(ValueError, "起始章号"):
            self.generate("stages", {"stages": [{"stage_name": "旧结果"}]}, add_adjacent_stage)
        current = self.meta()["stages_by_volume"]
        self.assertEqual(current["v2"], result["stages"])
        self.assertEqual(current["empty"][0]["end_chapter"], 14)
        retry, _ = self.generate("stages")
        self.assertEqual(retry["stages"][0]["start_chapter"], 15)

    def test_adding_planned_chapters_and_reordering_volumes_invalidate_generation(self):
        self.seed_stages()
        for action in ("extend", "reorder"):
            with self.subTest(action=action):
                before = self.meta()
                row = workspace.blueprint_row(self.conn, self.pid, self.bid)
                volumes = row["blueprint"]["volumes"]

                def revise(action=action, row=row, volumes=volumes):
                    if action == "extend":
                        volumes[0]["chapters"].append({"id": "new_before", "title": "插在前卷"})
                    else:
                        volumes.reverse()
                    with closing(server.connect()) as other, other:
                        workspace.put_blueprint(other, self.pid, self.bid, {
                            "expected_version": row["version"], "blueprint": row["blueprint"],
                        })

                with self.assertRaisesRegex(ValueError, "全书大纲"):
                    self.generate("stages", {"stages": [{"stage_name": "待更新"}]}, revise)
                self.assertEqual(self.meta(), before)
                saved = workspace.blueprint_row(self.conn, self.pid, self.bid)
                self.assertEqual(saved["version"], row["version"] + 1)
                self.assertEqual(saved["blueprint"]["volumes"][0]["id"], volumes[0]["id"])
                retry, _ = self.generate("stages")
                self.assertEqual(retry["stages"][0]["start_chapter"], 3 if action == "extend" else 1)

    def test_cross_volume_start_in_relative_plan_ids(self):
        result = self.request("wizard-import", {
            "volume_id": "v2", "volume_start_ordinal": 21,
            "beats": [{"stage": "第1-3章"}, {"stage": "第4-25章"}],
            "chapter_exts": [{"plan_id": "p2", "ordinal": 1}, {"plan_id": "p3", "ordinal": 22}],
        })
        self.assertEqual(result["chapter_exts"][1]["stage_id"], result["stages"][1]["id"])

    def test_deleted_chapters_do_not_supply_recaps(self):
        with self.conn:
            ch = server.chapter_rows(self.conn)[0]
            self.conn.execute("UPDATE app_chapter_meta SET recap='只属于回收站' WHERE chapter_id=?", (ch["id"],))
            self.assertIn("只属于回收站", outline._read_outline_book_context(self.conn, self.pid, self.bid))
            self.conn.execute("INSERT INTO app_deleted_node(chapter_id,deleted_at,reason) VALUES(?,?,?)",
                              (ch["id"], server.now(), "archive"))
        self.assertNotIn("只属于回收站", outline._read_outline_book_context(self.conn, self.pid, self.bid))

    def reviewed_stages(self, volume="v2"):
        with self.conn:
            stages = outline.save_volume_stages(self.conn, self.pid, self.bid, volume, [
                {"id": f"story_{volume}_{n}", "stage_name": f"第{n}幕", "start_chapter": 2*n, "end_chapter": 2*n+1,
                 "stage_index": n, "overview": "众人按航线逐一走访，寻找旧渡口的图纸。" * 3,
                 "analysis_thinking": "为前文的失约留疑问。", "target_entity_snapshot": ["船票尚在"]}
                for n in range(1, 5)
            ], server.now())
        for item in stages:
            self.generate("audit", stage_id=item["id"])
        reviewed = self.meta()["stages_by_volume"][volume]
        self.assertEqual([item["review_gate"] for item in reviewed], ["pass"] * 4)
        return reviewed

    def test_stage_review_expires_for_neighbor_edits_but_not_an_unrelated_stage(self):
        before = self.reviewed_stages()
        updated = self.request("stages/save", {"volume_id": "v2", "expected_stages": before, "stages": [
            {**before[1], "overview": "潮水退去，桥下有字。"}
        ]})["stages"]
        self.assertEqual([s["review_gate"] for s in updated], ["stale", "stale", "stale", "pass"])
        self.assertEqual([s["review_markdown"] for s in updated], [s["review_markdown"] for s in before])
        self.assertEqual(self.meta()["stages_by_volume"]["v2"], updated)
        self.generate("audit", stage_id=before[2]["id"])
        reviewed = self.meta()["stages_by_volume"]["v2"]
        self.assertEqual(reviewed[2]["review_gate"], "pass")
        with self.conn:
            self.assertTrue(outline.delete_volume_stage(self.conn, self.pid, self.bid, before[1]["id"]))
        self.assertEqual([s["review_gate"] for s in self.meta()["stages_by_volume"]["v2"]], ["stale"] * 3)

    def test_stage_review_checks_guide_goal_and_climax_without_expiring_on_unrelated_saves(self):
        before = self.reviewed_stages()
        self.request("volume-guide", {"volume_id": "v1", "main_target": "另卷"})
        self.request("volume-guide", {"volume_id": "v2", "stage_count_hint": 3})
        self.assertEqual(self.meta()["stages_by_volume"]["v2"], before)
        updated = self.request("volume-guide", {"volume_id": "v2", "main_target": "找回船票"})
        saved = self.meta()["stages_by_volume"]["v2"]
        self.assertEqual([s["review_gate"] for s in saved], ["stale"] * 4)
        self.assertEqual(updated["stages"], saved)
        self.generate("audit", stage_id=before[1]["id"])
        same = self.request("volume-guide", {"volume_id": "v2", "main_target": "找回船票"})
        self.assertEqual(same["stages"][1]["review_gate"], "pass")
        revised = self.request("volume-guide", {"volume_id": "v2", "climax_goal": "回到灯塔"})
        self.assertEqual(revised["stages"][1]["review_gate"], "stale")
        self.assertEqual(revised["stages"][1]["review_markdown"], before[1]["review_markdown"])

    def test_stage_review_is_not_inherited_by_new_stage_from_a_pasted_card(self):
        original = self.reviewed_stages()[0]
        reply = self.request("stages/save", {"volume_id": "v1", "stages": [original]})["stages"][0]
        self.assertNotEqual(reply["id"], original["id"])
        self.assertEqual(reply["review_gate"], "")
        self.assertEqual(reply["review_markdown"], "")
        self.assertEqual(self.meta()["stages_by_volume"]["v2"][0], original)

    def test_stage_review_marks_both_edges_and_requires_unique_auto_assignment(self):
        before = self.reviewed_stages()
        with self.conn:
            saved = outline.save_volume_stages(self.conn, self.pid, self.bid, "v2", [
                {**before[1], "start_chapter": 3}
            ], server.now())
        for chapter in (1, 3, 10):
            self.assertIsNone(outline.resolve_stage_for_ordinal(saved, chapter))
            self.assertIsNone(outline.build_rolling_stage_context(self.conn, self.pid, self.bid, "v2", chapter)[2])
        self.assertEqual(outline.resolve_stage_for_ordinal(saved, 4), saved[1])
        manual = outline.build_rolling_stage_context(self.conn, self.pid, self.bid, "v2", 3,
                                                     explicit_stage_id=before[1]["id"])
        self.assertEqual(manual[2]["id"], before[1]["id"])
        for i in (0, 1):
            self.generate("audit", stage_id=before[i]["id"])
        final = self.meta()["stages_by_volume"]["v2"]
        self.assertEqual([s["review_gate"] for s in final[:2]], ["revise", "revise"])

    def test_stage_review_rechecks_book_inputs_while_waiting(self):
        before = self.reviewed_stages()
        cid = server.chapter_rows(self.conn)[0]["id"]

        def newer_context():
            with closing(server.connect()) as db, db:
                server.update_chapter(db, cid, {"recap": "初次会面改在渡口"})

        with self.assertRaisesRegex(ValueError, "资料已变化"):
            self.generate("audit", {"quality_gate": "pass", "review_markdown": "过期意见"},
                          newer_context, stage_id=before[1]["id"])
        self.assertEqual(self.meta()["stages_by_volume"]["v2"], before)
        self.assertEqual(server.chapter_rows(self.conn)[0]["recap"], "初次会面改在渡口")

    def test_delayed_stage_audit_ignores_id_reused_by_another_book(self):
        self.seed_stages()
        second = self.new_book("迁移后")
        sid = "first_v2"

        def move():
            with closing(server.connect()) as other, other:
                outline.delete_volume_stage(other, self.pid, self.bid, sid)
                outline.save_volume_stages(other, second[0], second[1], "v2",
                                           [{"id": sid, "stage_name": "另一册的阶段"}], server.now())

        with self.assertRaises(ValueError):
            self.generate("audit", {"quality_gate": "pass", "review_markdown": "原册审阅"}, move, stage_id=sid)
        other = outline.read_outline_meta(self.conn, second[0], second[1])
        self.assertEqual(other["stages_by_volume"]["v2"][0]["review_markdown"], "")

    def test_outline_version_changes_while_generating(self):
        def edit():
            with closing(server.connect()) as other, other:
                row = workspace.blueprint_row(other, self.pid, self.bid)
                row["blueprint"]["volumes"].pop()
                workspace.put_blueprint(other, self.pid, self.bid, {
                    "expected_version": row["version"], "blueprint": row["blueprint"],
                })

        with self.assertRaises(ValueError):
            self.generate("guide", {"main_target": "旧结果"}, edit)
        self.assertEqual(self.meta()["volume_guides"], {})

    def test_missing_volume_never_creates_orphan_data(self):
        for kind in ("guide", "stages"):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                self.generate(kind, volume="missing")
        self.assertEqual(self.meta()["volume_guides"], {})
        self.assertEqual(self.meta()["stages_by_volume"], {})

    def test_stale_guide_reply_does_not_replace_author_edit(self):
        def change():
            with closing(server.connect()) as other, other:
                outline.save_volume_guide(other, self.pid, self.bid, "v2", {"main_target": "新改的"}, server.now())

        with self.assertRaises(ValueError):
            self.generate("guide", {"main_target": "旧回复"}, change)
        self.assertEqual(self.meta()["volume_guides"]["v2"]["main_target"], "新改的")

    def test_stale_stage_reply_does_not_replace_author_edit(self):
        self.seed_stages()

        def change():
            with closing(server.connect()) as other, other:
                outline.save_volume_stages(other, self.pid, self.bid, "v2",
                                           [{"id": "first_v2", "stage_name": "手动修改"}], server.now())

        with self.assertRaises(ValueError):
            self.generate("stages", {"stages": [{"stage_name": "旧回复"}]}, change)
        self.assertEqual(self.meta()["stages_by_volume"]["v2"][0]["stage_name"], "手动修改")

    def test_generated_guide_keeps_unmentioned_taboos(self):
        with self.conn:
            outline.save_volume_guide(self.conn, self.pid, self.bid, "v2",
                                      {"cognitive_taboos": ["阿江还没遇到掌船人"]}, server.now())
        offline, _ = self.generate("guide")
        self.assertEqual(offline["volume_guide"]["cognitive_taboos"], ["阿江还没遇到掌船人"])
        result, _ = self.generate("guide", {"main_target": "靠岸"})
        self.assertEqual(result["volume_guide"]["cognitive_taboos"], ["阿江还没遇到掌船人"])

    def test_invalid_model_stage_batch_keeps_author_stages(self):
        self.seed_stages()
        before = self.meta()
        for stages in ([], {}, [None], [{"stage_name": "新"}, None], [{"stage_name": "新"}] * 51):
            with self.subTest(kind=type(stages), count=len(stages)):
                with self.assertRaises(ValueError):
                    self.generate("stages", {"stages": stages})
                self.assertEqual(before, self.meta())

    def test_wizard_read_failure_does_not_reset_stage_or_guide(self):
        import sqlite3

        self.seed_stages("v1")
        data = {
            "volume_id": "v2", "beats": [{"stage": "第1-3章"}],
            "volume_guide": {"main_target": "保留原卷目标"},
            "chapter_exts": [{"plan_id": "p2", "conflict_beat": "保留原章纲"}],
        }
        self.request("wizard-import", data)
        before = self.meta()
        self.assertEqual(before["stages_by_volume"]["v2"][0]["start_chapter"], 8)
        data["volume_guide"]["main_target"] = "新目标"
        with patch.object(outline, "read_outline_meta", side_effect=sqlite3.OperationalError("模拟临时读取失败")):
            failure = self.request("wizard-import", data, 500)
        self.assertIn("未导入", failure["error"])
        self.assertNotIn("模拟", failure["error"])
        self.assertEqual(self.meta(), before)
        result = self.request("wizard-import", data)
        self.assertEqual(result["stages"][0]["start_chapter"], 8)
        self.assertEqual(result["volume_guide"]["main_target"], "新目标")

    def test_wizard_missing_volume_rejects_even_explicit_origin(self):
        self.seed_stages("v1")
        before = self.meta()
        for extra in ({}, {"volume_start_ordinal": 21}):
            with self.subTest(options=extra):
                failed = self.request("wizard-import", {
                    "volume_id": "gone", "beats": [{"stage": "第1-3章"}], **extra,
                }, 404)
                self.assertIn("分卷已不存在", failed["error"])
                self.assertEqual(self.meta(), before)

    def test_wizard_rejects_other_volume_plans_and_retired_links(self):
        self.request("wizard-import", {
            "volume_id": "v1", "beats": [{"stage": "第1-7章"}],
            "chapter_exts": [{"plan_id": "p1", "conflict_beat": "前卷原稿"}],
        })
        self.seed_stages()
        before = self.meta()
        first = before["stages_by_volume"]["v1"][0]["id"]
        for bad, beats in [
            ({"plan_id": "p1"}, [{"stage": "第1-2章"}]),
            ({"plan_id": "gone"}, []),
            ({"plan_id": "p2", "chapter_id": "moved"}, []),
            ({"plan_id": "p2", "stage_id": first, "volume_id": "v1"}, []),
            ({"plan_id": "p2", "stage_id": "first_v2"}, [{"stage": "第1-2章"}]),
        ]:
            with self.subTest(bad=bad):
                self.request("wizard-import", {
                    "volume_id": "v2", "volume_start_ordinal": 21, "beats": beats,
                    "chapter_exts": [{"plan_id": "p3"}, {**bad, "conflict_beat": "改写"}],
                }, 400)
                self.assertEqual(self.meta(), before)
        saved = self.request("wizard-import", {
            "volume_id": "v2", "chapter_exts": [{"plan_id": "p2", "stage_id": "first_v2"}],
        })
        self.assertEqual(saved["chapter_exts"][0]["stage_id"], "first_v2")

    def test_wizard_import_first_empty_and_legacy_explicit_origin(self):
        row = workspace.blueprint_row(self.conn, self.pid, self.bid)
        row["blueprint"]["volumes"][0]["chapters"] = []
        with self.conn:
            workspace.put_blueprint(self.conn, self.pid, self.bid, {
                "expected_version": row["version"], "blueprint": row["blueprint"],
            })
        for volume, start in [("v1", 1), ("v2", 4)]:
            saved = self.request("wizard-import", {"volume_id": volume, "beats": [{"stage": "第1-3章"}]})
            self.assertEqual(saved["stages"][0]["start_chapter"], start)
        # 历史内部调用先写阶段再保存目录，且明确提供全书章号。
        with self.conn:
            result = outline.import_wizard_outline_ext(self.conn, self.pid, self.bid, {
                "volume_id": "legacy", "volume_start_ordinal": 21, "beats": [{"stage": "第1-3章"}],
            }, server.now())
        self.assertEqual(result["stages"][0]["start_chapter"], 21)


    def test_model_pass_cannot_hide_stage_gaps_or_overlaps_on_either_side(self):
        stages = self.reviewed_stages()
        reply = {"quality_gate": "pass", "review_markdown": "人物动机自然，建议保留伏笔。"}
        for start in (5, 3):
            with self.conn:
                outline.save_volume_stages(self.conn, self.pid, self.bid, "v2", [
                    {**stages[1], "start_chapter": start},
                ], server.now())
            for index, neighbor in ((0, "下一阶段"), (1, "上一阶段")):
                with self.subTest(start=start, index=index):
                    result, calls = self.generate("audit", reply, stage_id=stages[index]["id"])
                    self.assertIn("章节区间不连续", calls[0][0])
                    actual = result["stage"]
                    self.assertEqual(actual["review_gate"], "revise")
                    self.assertIn(neighbor, actual["review_markdown"])
                    self.assertIn("章节区间不连续", actual["review_markdown"])
                    self.assertIn(reply["review_markdown"], actual["review_markdown"])
                    self.assertEqual(actual, self.meta()["stages_by_volume"]["v2"][index])

    def test_stage_range_check_keeps_the_stricter_gate_and_leaves_literary_choices_alone(self):
        stages = self.reviewed_stages()
        with self.conn:
            outline.save_volume_stages(self.conn, self.pid, self.bid, "v2", [
                {**stages[1], "start_chapter": 3, "end_chapter": 6, "analysis_thinking": ""},
                {**stages[3], "overview": "有意留白。"},
            ], server.now())
        model = {"quality_gate": "pass", "review_markdown": "短句符合叙事节奏。"}
        strict, _ = self.generate("audit", model, stage_id=stages[1]["id"])
        self.assertEqual(strict["stage"]["review_gate"], "block")
        self.assertEqual(strict["stage"]["review_markdown"].count("章节区间不连续"), 2)
        self.assertIn(model["review_markdown"], strict["stage"]["review_markdown"])
        stronger = {"quality_gate": "block", "review_markdown": "转场需调整。" * 2500}
        result, _ = self.generate("audit", stronger, stage_id=stages[0]["id"])
        self.assertEqual(result["stage"]["review_gate"], "block")
        note = result["stage"]["review_markdown"]
        self.assertIn("章节区间不连续", note)
        self.assertIn("转场需调整。", note)
        self.assertIn("截断", note)
        self.assertLessEqual(len(note), 12000)
        free, calls = self.generate("audit", model, stage_id=stages[3]["id"])
        self.assertIn("阶段剧情概述过短", calls[0][0])
        self.assertEqual(free["stage"]["review_gate"], "pass")
        self.assertEqual(free["stage"]["review_markdown"], model["review_markdown"])


class LocalContracts(unittest.TestCase):
    def test_context_resets_after_nesting_exceptions_and_concurrent_calls(self):
        self.assertIsNone(workspace.current_scope())
        outer = ("outer", "main", "writer")
        barrier = threading.Barrier(2)

        def task(index):
            self.assertIsNone(workspace.current_scope())
            identity = ("book" + str(index), "draft", "reader")
            with workspace.use_scope(*identity):
                barrier.wait(timeout=8)
                self.assertEqual(workspace.current_scope(), identity)
            self.assertIsNone(workspace.current_scope())

        with workspace.use_scope(*outer):
            with self.assertRaises(ValueError), workspace.use_scope("another", "main", "other"):
                self.assertEqual(workspace.current_scope(), ("another", "main", "other"))
                raise ValueError("leave scope")
            with ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(task, range(2)))
            self.assertEqual(workspace.current_scope(), outer)
        self.assertIsNone(workspace.current_scope())

    def test_style_ignores_empty_or_non_text_bans_and_counts_exact_strings_once(self):
        text = "河灯落水，河灯靠岸。"
        normal = style.scan_prose_ai_flavor(text, ["河灯"])
        self.assertEqual(normal["cliche_hits"], [{"phrase": "河灯", "count": 2}])
        injected = json.loads('["", "河灯", "  ", "河灯", null, {}, 2, []]')
        self.assertEqual(style.scan_prose_ai_flavor(text, injected), normal)
        self.assertEqual(style.scan_prose_ai_flavor(text, ["", "  "]), style.scan_prose_ai_flavor(text))


if __name__ == "__main__":
    unittest.main(verbosity=2)
