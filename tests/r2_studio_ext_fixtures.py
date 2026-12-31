#!/usr/bin/env python3
"""创作台资料、结构化模型输出、编辑递稿与服务回调的边界回归。仅用临时书库和本地桩。"""
from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend import moyu_provider, moyu_studio_ext as studio, moyu_workspace


def _normalize_bible(parsed):
    return studio._normalize_conception_bible(
        parsed, title="潮汐钟", seed_idea="借潮查案", spec={}, direction={},
        counts={"volumes": 1, "chapters_per_volume": 2, "scenes_per_chapter": 2},
        volume_offset=0, moyu_workspace=moyu_workspace,
    )


def _refine(kind, original, reply):
    _, revised = studio._normalize_refined_field(
        {"refined_object": reply}, target_kind=kind, field_label="精修", current_value="",
        current_object=original, instruction="保留既有线索", spec={}, allow_offline_fallback=False,
    )
    if revised is None:
        raise AssertionError(f"{kind} 的有效内容被错误丢弃")
    return revised


def _service(*, result, config, preview):
    service = SimpleNamespace(
        scoped_request=lambda handler: handler,
        Handler=type("Handler", (), {"do_GET": None, "do_POST": None, "do_DELETE": None}),
        ai_context=lambda *args, **kwargs: result,
        ai_task_settings=lambda *args, **kwargs: config,
        ai_prompt_preview=lambda *args, **kwargs: preview,
        project_id=lambda: "", branch_id=lambda: "main",
    )
    studio.install(service)
    return service


class StudioFields(unittest.TestCase):
    def test_bible_notes_preserve_sentences(self):
        audit = _normalize_bible({"chief_editor_audit": {
            "score": 92.6, "strengths": "人物命运和潮汐紧密关联", "risks": [" 开头偏慢 ", None, {}],
        }})["chief_editor_audit"]
        self.assertEqual(audit["score"], 93)
        self.assertEqual(audit["strengths"], ["人物命运和潮汐紧密关联"])
        self.assertEqual(audit["risks"], ["开头偏慢"])

    def test_bad_risk_field_cannot_block_valid_strengths(self):
        fallback = _normalize_bible(None)["chief_editor_audit"]
        for malformed in (42, True, {"unexpected": 5}, [], None):
            with self.subTest(risks=malformed):
                audit = _normalize_bible({"chief_editor_audit": {
                    "score": 88, "strengths": ["准确"], "risks": malformed, "grade": "A", "summary": "可用",
                }})["chief_editor_audit"]
                self.assertEqual(audit["risks"], fallback["risks"])
                self.assertEqual(audit["strengths"], ["准确"])
                self.assertEqual(audit["grade"], "A")
                self.assertEqual(audit["summary"], "可用")

    def test_bible_invalid_evaluation_keeps_structured_draft(self):
        fallback = _normalize_bible(None)["chief_editor_audit"]
        for bad_score in (float("nan"), float("inf"), True, "未评分"):
            with self.subTest(score=bad_score):
                data = _normalize_bible({
                    "chief_editor_audit": {"score": bad_score, "strengths": 42, "risks": True},
                    "overview_bible": {"high_concept": "线索藏在钟声中"},
                    "world_cards": [None, {"type": "地点", "name": "盐池", "description": "北岸"}],
                    "plot_threads": ["旧表藏在钟楼", None],
                    "volumes": [{"chapters": [None, {
                        "title": "旧港", "scenes": [None, {"title": "听潮", "goal": "找到钟楼"}],
                    }]}],
                })
                self.assertEqual(data["chief_editor_audit"]["score"], fallback["score"])
                self.assertEqual(data["chief_editor_audit"]["strengths"], fallback["strengths"])
                self.assertEqual(data["chief_editor_audit"]["risks"], fallback["risks"])
                self.assertEqual(data["overview_bible"]["high_concept"], "线索藏在钟声中")
                self.assertEqual(data["world_cards"][0]["name"], "盐池")
                self.assertEqual(data["plot_threads"][0]["text"], "旧表藏在钟楼")
                chapters = data["blueprint"]["volumes"][0]["chapters"]
                self.assertEqual(len(chapters), 2)
                self.assertEqual(chapters[1]["title"], "旧港")
                self.assertEqual(chapters[1]["scenes"][1]["title"], "听潮")

    def test_outline_worldview_and_beat_priority(self):
        foundation = {"worldview": "只给了一句", "characters": None}
        outline = studio._normalize_outline({
            "volume": {"title": "老港", "beats": "暂无", "branch_lines": [{"name": "旧船", "detail": "失踪"}]},
            "beats": [{"stage": "拂晓", "goal": "追查船票"}],
            "plot_threads": [{"title": "旧港", "text": "海水倒灌"}],
        }, title="潮汐钟", spec={}, foundation=foundation)
        if outline is None:
            self.fail("合法卷纲被错误丢弃")
        self.assertEqual(outline["volume"]["title"], "老港")
        self.assertEqual(outline["volume"]["branch_lines"], "旧船：失踪")
        self.assertEqual(outline["volume"]["beats"], [{"stage": "拂晓", "goal": "追查船票"}])
        self.assertEqual(outline["plot_threads"][0]["text"], "海水倒灌")
        # 明确空数组不能被旧格式顶层节拍覆盖。
        self.assertIsNone(studio._normalize_outline(
            {"volume": {"beats": []}, "beats": [{"goal": "忽略"}]},
            title="潮汐钟", spec={}, foundation=foundation, focus_part="beats", allow_offline_fallback=False,
        ))

    def test_refinement_keeps_author_fields_and_old_key_aliases(self):
        original = {
            "title": "引潮", "protagonist": {"name": "林汐", "identity": "引水人", "自定义": "旧地图"},
            "antagonist": {"name": "魏铎", "identity": "看守", "desire": "封港"},
            "golden_finger": {"name": "旧表", "mechanism": "计潮", "growth_path": "听潮"},
        }
        revised = _refine("direction", original, {
            "title": "新潮", "protagonist": {"personality": "谨慎", "flaw": "恐高", "desire": "查案"},
            "antagonist": {"desire": "夺回旧船"}, "golden_finger": {"hard_cost": "失眠"},
        })
        self.assertEqual(revised["protagonist"]["自定义"], "旧地图")
        self.assertEqual(revised["protagonist"]["identity"], "引水人")
        self.assertEqual(revised["protagonist"]["flaw"], "恐高")
        self.assertEqual(revised["antagonist"]["name"], "魏铎")
        self.assertEqual(revised["antagonist"]["conflict_drive"], "夺回旧船")
        self.assertEqual(revised["golden_finger"]["upgrade_path"], "听潮")
        self.assertEqual(revised["golden_finger"]["growth_path"], "听潮")
        self.assertEqual(revised["golden_finger"]["hard_cost"], "失眠")
        partial = _refine("direction", original, {
            "title": "停潮", "protagonist": None, "antagonist": 2, "golden_finger": [],
        })
        self.assertEqual(partial["protagonist_name"], "林汐")
        self.assertEqual(partial["antagonist"]["conflict_drive"], "封港")
        self.assertEqual(partial["golden_finger"]["mechanism"], "计潮")

    def test_refinement_fallback_order_for_old_and_current_keys(self):
        paths = ["新稿晋阶", "新稿成长", "原稿晋阶", "原稿成长"]
        motives = ["新稿冲突", "新稿动机", "原稿冲突", "原稿动机"]

        def source(begin, offset):
            return {
                "title": "听潮",
                "golden_finger": {
                    name: paths[i] for i, name in enumerate(("upgrade_path", "growth_path"), offset)
                    if i >= begin
                },
                "antagonist": {
                    name: motives[i] for i, name in enumerate(("conflict_drive", "desire"), offset)
                    if i >= begin
                },
            }

        for middle in range(4):
            with self.subTest(priority=middle):
                revised = _refine("direction", source(middle, 2), source(middle, 0))
                self.assertEqual(revised["golden_finger"]["upgrade_path"], paths[middle])
                self.assertEqual(revised["golden_finger"]["growth_path"], paths[middle])
                self.assertEqual(revised["antagonist"]["conflict_drive"], motives[middle])

    def test_chapter_scene_positions_and_ids(self):
        fb = studio._build_offline_chapters(
            start_ordinal=1, count=1, pov_label="限知", hero_name="林汐",
            antag_name="魏铎", gf_name="旧表", volume_title="旧港",
        )
        for scenes, size in ((None, 2), ([None], 2), ([{}, {}, {}, {}, {}], 4)):
            result = studio._normalize_conception_chapters(
                {"chapters": [{"title": "归港", "scenes": scenes}]},
                fallback=fb, pov_label="限知", start_ordinal=1,
            )
            self.assertEqual(len(result[0]["scenes"]), size)
        revised = _refine("chapter", {
            "title": "旧港", "scenes": [{"id": "A", "title": "一"}, {"id": "B", "title": "二"}],
        }, {"title": "归港", "scenes": [None, {"title": "停钟"}, {}, {}, {}]})
        self.assertEqual(len(revised["scenes"]), 4)
        self.assertEqual(revised["scenes"][0]["title"], "一")
        self.assertEqual(revised["scenes"][1]["id"], "B")
        self.assertEqual(revised["scenes"][1]["title"], "停钟")

    def test_charter_and_locked_route(self):
        gc = studio.GENRE_CHARTER_MATRIX[0]
        text = studio._build_locked_route_contract_block(
            spec={}, plat=studio._platform_profile("qidian"), channel_id=gc["channel"], gc=gc,
            foundation={"characters": [{"name": "林汐"}, {"name": "魏铎"}]},
            outline={"volume": {"beats": [None, {"stage": "拂晓", "goal": "核对船票"}]}},
            stage="chapters",
        )
        self.assertIn("魏铎", text)
        self.assertIn("核对船票", text)
        directive = studio._build_charter_runtime_directive({
            "is_conception_charter": True, "suite_id": "test", "tropes": None,
            "forbidden_tropes": [None, {"词": "坏格式"}, ["嵌套"], "补充禁词"],
        }, task="outline", moyu_prompt_templates=SimpleNamespace(
            CURATED_PROMPT_SUITES=[{"id": "test", "templates": {"ai.task.outline": "沿题材推进"}}],
        ))
        self.assertIn("沿题材推进", directive)
        self.assertNotIn("坏格式", directive)

    def test_prohibited_terms_are_text(self):
        gc = studio.GENRE_CHARTER_MATRIX[0]
        _, trend_prompt = studio._build_trend_refresh_messages(gc["channel"], "qidian", {
            **gc, "forbidden_tropes": [None, {"无效": True}, "补充禁词", "补充禁词"],
        })
        self.assertEqual(trend_prompt.count("补充禁词"), 1)
        bans, *_ = studio._collect_scrub_context({})
        self.assertTrue(bans and all(isinstance(s, str) for s in bans))
        self.assertEqual(len(bans), len(set(bans)))

    def test_catalog_recovers_one_bad_cache_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = SimpleNamespace(DB_PATH=Path(tmp) / "book.sqlite3")
            gc = studio.GENRE_CHARTER_MATRIX[0]
            key = f"{gc['channel']}::qidian::{gc['id']}"
            cache = {"entries": {key: {
                "sub_genres": 3, "golden_fingers": [
                    {"name": "潮汐旧表", "heat_score": 98, "rec_score": 96},
                    {"name": "钟楼密令", "heat_score": "坏值", "rec_score": 96},
                ],
            }}}
            path = studio._trend_radar_cache_path(service)
            path.write_text(json.dumps(cache), encoding="utf-8")
            ranked, _, _ = studio._build_ranked_genre_catalog(service, "qidian")
            genre = next(item for item in ranked if item["id"] == gc["id"])
            self.assertTrue(genre["sub_genres"])
            self.assertIn("潮汐旧表", genre["golden_fingers"])
            self.assertIn("钟楼密令", genre["golden_fingers"])
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), cache)

    def test_setup_routes_and_usage(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.row_factory = sqlite3.Row
            payload = {"task_connections": {"continue": "W", "check": "C", "outline": "O"}}
            routing = studio._read_role_routing(conn, "test", payload)
            self.assertEqual(routing["writer_connection_id"], "W")
            self.assertEqual(routing["editor_connection_id"], "O")
            self.assertEqual(routing["chief_editor_connection_id"], "C")
            payload["task_connections"].update(scene="S", semantic_review="R")
            routing = studio._read_role_routing(conn, "test", payload)
            self.assertEqual(routing["editor_connection_id"], "S")
            self.assertEqual(routing["chief_editor_connection_id"], "R")
            self.assertEqual(studio._read_role_routing(conn, "test", {
                "task_connections": False,
            })["editor_connection_id"], "")
        for usage, expected in [
            (None, (0, 0, 0)),
            ({"prompt_tokens": 11, "completion_tokens": 13, "completion_tokens_details": [],
              "reasoning_tokens": 2}, (11, 13, 2)),
            ({"prompt_tokens": 7, "completion_tokens": 9, "completion_tokens_details": {
                "reasoning_tokens": 3}, "reasoning_tokens": 1}, (7, 9, 3)),
        ]:
            telemetry = {}
            with patch.object(studio, "_studio_chat_completion", return_value={
                "text": '{"title":"本地试写"}', "usage": usage,
            }) as call:
                parsed, _ = studio._call_conception_llm(
                    moyu_provider, {"model": "local"}, "样例", "试写", telemetry_out=telemetry,
                )
            call.assert_called_once()
            self.assertEqual(parsed, {"title": "本地试写"})
            self.assertEqual(tuple(telemetry[k] for k in (
                "prompt_tokens", "completion_tokens", "reasoning_tokens",
            )), expected)

    def test_manuscript_preserves_good_neighbors_and_selected_text(self):
        selected = "前" * 7000 + "中" * 1000 + "后" * 7000
        context = {
            "project": {"title": "潮汐钟", "genre": "悬疑", "summary": "借潮查案"},
            "author_guidance": {
                "creation_agreement": {"contract": "失物必归"},
                "current_volume": {"title": "老港"}, "previous_handoff": {"recap": "落潮"},
                "current_plan": {"goal": "备用", "hook": "钟声", "pov": "限知"},
                "scenes": [None, {"title": "停钟", "goal": "核对船票"}],
            },
            "story_structure": {
                "character_states": {"错误": True}, "relationships": True,
                "foreshadowing": [{"text": "失踪的旧表"}],
            },
            "current_chapter": {
                "title": "追潮", "body": "整章不可混入", "full_content": False,
                "plan": {"chapter_goal": "抓紧时机", "foreshadowing_op": "埋设线索"},
            },
            "_source": {"range": {"quote": selected}}, "body": selected,
        }
        prompt = studio._render_editor_manuscript_prompt(context, "保留线索", task="polish")
        for phrase in ("潮汐钟", "借潮查案", "失物必归", "老港", "落潮", "钟声", "限知", "核对船票",
                       "失踪的旧表", "追潮", "抓紧时机", "埋设线索", "待润色选区原文", selected):
            self.assertIn(phrase, prompt)
        self.assertNotIn("备用", prompt)
        self.assertNotIn("整章不可混入", prompt)
        for marker, label in [(True, "待润色当前章全文"), ("旧版章全文", "待润色选区原文")]:
            sample = {"current_chapter": {"body": "测试文", "full_content": marker}, "_source": None}
            self.assertIn(label, studio._render_editor_manuscript_prompt(sample, "", task="polish"))

    def test_legacy_selection_source_is_used_only_without_explicit_full_marker(self):
        for entry, range_field, expected in [
            ({"source_range": {"start": 4}}, None, "待润色选区原文"),
            ({}, {"quote": "旧稿"}, "待润色选区原文"),
            ({"full_content": True}, {"quote": "旧稿"}, "待润色当前章全文"),
            ({}, {"quote": "这是旧稿全文"}, "待润色当前章全文"),
            ({}, 7, "待润色当前章全文"),
        ]:
            context = {"current_chapter": {"body": "这是旧稿全文", **entry}, "_source": {"range": range_field}}
            self.assertIn(expected, studio._render_editor_manuscript_prompt(context, "", task="polish"))
        empty = {"body": "", "current_chapter": {"body": "不应取旧稿"}}
        self.assertNotIn("不应取旧稿", studio._render_editor_manuscript_prompt(empty, "", task="polish"))

    def test_invalid_structure_section_does_not_block_manuscript(self):
        for field in ("character_states", "relationships", "foreshadowing"):
            with self.subTest(field=field):
                prompt = studio._render_editor_manuscript_prompt({
                    "story_structure": {field: {"unknown": "意外键值"}},
                    "body": "保留本文", "reference_passages": [{"source_quote": "借鉴节奏"}],
                }, "", task="continue")
                self.assertIn("保留本文", prompt)
                self.assertIn("借鉴节奏", prompt)
                self.assertNotIn("意外键值", prompt)

    def test_malformed_service_results_are_rejected_before_use(self):
        valid = _service(result=({"body": "完整正文"}, None), config={"model": "local"}, preview={"user": "预览"})
        self.assertEqual(valid.ai_context(None, None), ({"body": "完整正文"}, None))
        self.assertEqual(valid.ai_task_settings({}, "test"), {"model": "local"})
        self.assertEqual(valid.ai_prompt_preview("test", {}, ""), {"user": "预览"})
        for result in ("甲乙", ("错误资料", None), ({}, "错误章节"), [None]):
            with self.subTest(result=result):
                invalid = _service(result=result, config=None, preview="仅字符串")
                with self.assertRaisesRegex(TypeError, "上下文"):
                    invalid.ai_context(None, None)
        invalid = _service(result=({}, None), config=None, preview="仅字符串")
        with self.subTest(field="任务配置"), self.assertRaisesRegex(TypeError, "配置"):
            invalid.ai_task_settings({}, "test")
        with self.subTest(field="提示词预览"), self.assertRaisesRegex(TypeError, "预览"):
            invalid.ai_prompt_preview("test", {}, "")

    def test_service_defaults_distinguish_missing_and_explicit_none(self):
        unset = object()
        received = {}

        def context(*args, **kwargs):
            received["references"] = kwargs["reference_selections"]
            return {}, None

        def preview(*args, **kwargs):
            received["max_tokens"] = kwargs["max_tokens"]
            return {}

        service = SimpleNamespace(
            _UNSET=unset, ai_context=context, ai_prompt_preview=preview, scoped_request=lambda handler: handler,
            project_id=lambda: "", branch_id=lambda: "main",
            Handler=type("Handler", (), {"do_GET": None, "do_POST": None, "do_DELETE": None}),
        )
        studio.install(service)
        studio.install(service)
        service.ai_context(None, None)
        service.ai_prompt_preview("test", {}, "")
        self.assertIs(received["references"], unset)
        self.assertIs(received["max_tokens"], unset)
        service.ai_context(None, None, reference_selections=None)
        service.ai_prompt_preview("test", {}, "", max_tokens=None)
        self.assertIsNone(received["references"])
        self.assertIsNone(received["max_tokens"])

    def test_snapshot_volume_id_then_position_and_sandbox_rollback(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.row_factory = sqlite3.Row
            conn.executescript("""
                CREATE TABLE app_blueprint(project_id, branch_id, payload_json);
                CREATE TABLE app_foreshadow_link(project_id, branch_id, chapter_id, plot_id);
                CREATE TABLE document_node(id, project_id, branch_id, kind, ordinal);
                CREATE TABLE app_deleted_node(chapter_id);
                INSERT INTO document_node VALUES('ch1', 'p', 'b', 'chapter', 1);
            """)
            payload = {"volumes": [
                {"title": "未定", "chapters": None},
                {"title": "旧港", "chapters": [{"chapter_id": "ch1"}]},
            ]}
            conn.execute("INSERT INTO app_blueprint VALUES('p', 'b', ?)", (json.dumps(payload),))
            for chapter_id, position in (("ch1", 1), (None, 2)):
                snap = studio._build_story_bible_snapshot(
                    conn, None, "p", "b", current_chapter_id=chapter_id, current_ordinal=position,
                )
                self.assertEqual(snap["current_volume"], "旧港")

            def analyze(db, project, branch):
                db.execute("INSERT INTO app_deleted_node VALUES('临时')")
                return {"score": 80, "findings": [{"title": f"发现{i}"} for i in range(12)]}

            result = studio._sandbox_consistency_precheck(
                conn, None, SimpleNamespace(analyze=analyze), None,
                project_id="p", branch_id="b", chapter_dict={"id": "ch1"},
                candidate_text="孤舟。", task_name="continue", selection_mode=False,
            )
            self.assertEqual(result["score"], 80.0)
            self.assertEqual(len(result["findings"]), 10)
            self.assertEqual(conn.execute("SELECT count(*) FROM app_deleted_node").fetchone()[0], 0)

    def test_snapshot_hides_unverified_plot_without_losing_other_sections(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.row_factory = sqlite3.Row
            conn.executescript("""
                CREATE TABLE app_blueprint(project_id, branch_id, payload_json);
                CREATE TABLE document_node(id, project_id, branch_id, kind, ordinal, title);
                CREATE TABLE app_deleted_node(chapter_id);
                CREATE TABLE app_chapter_meta(chapter_id, recap, next_brief);
                INSERT INTO document_node VALUES('ch1', 'p', 'b', 'chapter', 1, '渡口');
                INSERT INTO document_node VALUES('ch2', 'p', 'b', 'chapter', 2, '白帆');
                INSERT INTO app_chapter_meta VALUES('ch1', '归来', '');
            """)
            conn.execute("INSERT INTO app_blueprint VALUES('p', 'b', ?)", (json.dumps({"premise": "旧港"}),))

            def snapshot(chapter):
                result = studio._build_story_bible_snapshot(
                    conn, None, "p", "b", current_chapter_id=chapter, include_plot_details=True,
                )
                self.assertEqual(result["premise"], "旧港")
                if chapter == "ch2":
                    self.assertEqual(result["recent_recaps"], ["《渡口》：归来"])
                return result

            def hidden():
                result = snapshot("ch2")
                self.assertEqual(result["open_foreshadowing"], [])
                self.assertNotIn("open_plot_details", result)

            # 缺表、缺关联或来源格式不齐时不能用整书进度填充本章。
            hidden()
            conn.executescript("""
                CREATE TABLE app_plot_item(id, project_id, branch_id, stage, text, archived);
                INSERT INTO app_plot_item VALUES('bell', 'p', 'b', 'develop', '旧钟', 0);
                INSERT INTO app_plot_item VALUES('old', 'p', 'b', 'setup', '已归档', 1);
            """)
            hidden()
            conn.executescript("""
                CREATE TABLE app_foreshadow_link(project_id, branch_id, chapter_id, plot_id);
                INSERT INTO app_foreshadow_link VALUES('p', 'b', 'ch2', 'bell');
            """)
            hidden()
            conn.execute("ALTER TABLE app_foreshadow_link ADD COLUMN kind")
            conn.execute("UPDATE app_foreshadow_link SET kind='develop'")
            self.assertEqual(snapshot("ch1")["open_foreshadowing"], [])
            conn.execute("INSERT INTO app_foreshadow_link VALUES('p', 'b', 'ch1', 'bell', 'plant')")
            first = snapshot("ch1")
            self.assertEqual(first["open_foreshadowing"], ["[已埋] 旧钟"])
            self.assertEqual(first["open_plot_details"], [{"id": "bell", "stage": "setup", "text": "旧钟"}])
            self.assertEqual(snapshot("ch2")["open_foreshadowing"], ["[推进中] 旧钟"])
            self.assertEqual(conn.execute("SELECT stage FROM app_plot_item WHERE id='bell'").fetchone()[0], "develop")

    def test_snapshot_hides_deleted_or_unavailable_sources_and_keeps_global_plots(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.row_factory = sqlite3.Row
            conn.executescript("""
                CREATE TABLE document_node(id, project_id, branch_id, kind, ordinal);
                CREATE TABLE app_deleted_node(chapter_id);
                CREATE TABLE app_plot_item(id, project_id, branch_id, stage, text, archived);
                CREATE TABLE app_foreshadow_link(project_id, branch_id, chapter_id, plot_id, kind);
                INSERT INTO document_node VALUES('first', 'p', 'b', 'chapter', 1);
                INSERT INTO document_node VALUES('last', 'p', 'b', 'chapter', 2);
                INSERT INTO document_node VALUES('elsewhere', 'q', 'b', 'chapter', 1);
                INSERT INTO document_node VALUES('fork', 'p', 'c', 'chapter', 1);
                INSERT INTO app_plot_item VALUES('bell', 'p', 'b', 'develop', '钟', 0);
                INSERT INTO app_plot_item VALUES('archived', 'p', 'b', 'develop', '旧', 1);
                INSERT INTO app_plot_item VALUES('manual', 'p', 'b', 'setup', '灯', 0);
                INSERT INTO app_foreshadow_link VALUES('p', 'b', 'last', 'bell', 'develop');
                INSERT INTO app_foreshadow_link VALUES('p', 'c', 'first', 'bell', 'develop');
                INSERT INTO app_foreshadow_link VALUES('q', 'b', 'first', 'bell', 'develop');
            """)

            def view(chapter="first", **kwargs):
                snap = studio._build_story_bible_snapshot(conn, None, "p", "b", current_chapter_id=chapter, **kwargs)
                return snap["open_foreshadowing"]

            self.assertEqual(view(), ["[已埋] 灯"])
            self.assertEqual(view("last"), ["[已埋] 灯", "[推进中] 钟"])
            conn.execute("INSERT INTO app_deleted_node VALUES('last')")
            self.assertEqual(view(), ["[已埋] 灯"])
            conn.execute("INSERT INTO app_foreshadow_link VALUES('p', 'b', 'first', 'bell', 'plant')")
            self.assertEqual(view(), ["[已埋] 灯", "[已埋] 钟"])
            conn.execute("DELETE FROM app_deleted_node")
            self.assertEqual(view(), ["[已埋] 灯", "[已埋] 钟"])
            self.assertEqual(view("last"), ["[已埋] 灯", "[推进中] 钟"])
            for source in (None, " ", "elsewhere", "fork", "missing"):
                with self.subTest(source=source):
                    conn.execute("UPDATE app_foreshadow_link SET chapter_id=? WHERE kind='plant'", (source,))
                    rows = ["[已埋] 灯", "[已埋] 钟"] if source in (None, " ") else ["[已埋] 灯"]
                    self.assertEqual(view(), rows)
                    self.assertEqual(view(allow_future=True), ["[已埋] 灯", "[推进中] 钟"])

            conn.execute("DELETE FROM app_foreshadow_link WHERE chapter_id='last'")
            for source in ("elsewhere", "fork", "missing"):
                with self.subTest(only_source=source):
                    conn.execute("UPDATE app_foreshadow_link SET chapter_id=? WHERE kind='plant'", (source,))
                    self.assertEqual(view(), ["[已埋] 灯"])

    def test_editorial_reports_keep_valid_neighbors(self):
        text = "钟声又响了。旧表的秒针指着昨天。" * 20
        base = studio.evaluate_editorial_audit(text)
        opening = next(d for d in base["chief_editor"]["dimensions"] if d["key"] == "opening_hook")
        reply = {
            "junior_editor": {"issues": [None, {"title": "时间线"}, {}, {}, {"title": "不取"}]},
            "chief_editor": {
                "issues": [{"title": "情节发展"}], "dimensions": {"opening_hook": float("inf")},
            },
        }
        with patch.object(studio, "_call_single_editorial_llm", return_value=reply) as call:
            merged = studio._fuse_ai_editorial_audit(
                base, text=text, chapter=None, project_profile=None, records=None,
                je_cfg={"model": "local"}, ce_cfg={"model": "local"}, harshness="strict",
                moyu_provider=moyu_provider,
            )
        call.assert_called_once()
        after = next(d for d in merged["chief_editor"]["dimensions"] if d["key"] == "opening_hook")
        self.assertEqual(after["score"], opening["score"])
        titles = [d["title"] for d in merged["combined_checklist"] if d.get("from_ai_editor")]
        self.assertEqual(titles, ["时间线", "情节发展"])

    def test_direction_names_are_bound_to_each_item(self):
        rows = [
            {"protagonist": {"name": name}, "premise": f"{name}追查渡口",
             "hook": f"{name}听见钟声", "title": f"{name}的旧表"}
            for name in ("闻青", "姜岸", "齐霄")
        ]
        result = studio._normalize_conception_directions(
            rows, title="旧港", seed_idea="低潮", spec={"protagonistName": "林汐"},
            allow_offline_fallback=False,
        )
        self.assertEqual(len(result), 3)
        for row in result:
            self.assertEqual(row["title"], "林汐的旧表")
            self.assertEqual(row["premise"], "林汐追查渡口")
            self.assertEqual(row["hook"], "林汐听见钟声")

    def test_genre_and_model_guards(self):
        self.assertFalse(studio._is_non_zhushen_zhutian("都市", [], "", ""))
        self.assertTrue(studio._is_non_zhushen_zhutian("诸天无限", [], "", ""))
        self.assertFalse(studio._is_non_zhushen_zhutian("诸天无限", [], "", "轮回空间"))
        self.assertTrue(studio._is_non_zhushen_zhutian("诸天无限", [], "", "轮回空间，但拒绝主神"))
        cfg = {"model": "novel-local", "base_url": "http://127.0.0.1:11434"}
        self.assertTrue(studio._is_synthetic_test_config(cfg))
        self.assertFalse(studio._is_synthetic_test_config(cfg, has_saved_settings=True))
        transient = {**cfg, "base_url": "http://127.0.0.1:51489"}
        self.assertTrue(studio._is_synthetic_test_config(transient, has_saved_settings=True))
        with patch.dict("os.environ", {"MOYU_AI_BASE_URL": transient["base_url"]}):
            self.assertTrue(studio._is_synthetic_test_config({**transient, "model": "novel"}))
            self.assertFalse(studio._is_synthetic_test_config({**cfg, "model": "novel"}))


    def test_direction_rating_rejects_nonfinite_json_score(self):
        def collect(token):
            rows = [
                {"protagonist": {"name": name}, "premise": f"{name}追查渡口", "hook": f"{name}听见钟声",
                 "title": f"{name}的旧表", "chief_editor_score": "rating"}
                for name in ("闻青", "姜岸", "齐霄")
            ]
            raw = json.dumps({"directions": rows}, ensure_ascii=False).replace('"rating"', token)
            parsed = studio._strip_think_and_parse_json(raw)
            if parsed is None:
                self.fail("结构化方向列表未被正确识别")
            result = studio._normalize_conception_directions(
                parsed["directions"], title="旧港", seed_idea="低潮", spec={}, allow_offline_fallback=False,
            )
            return [row["chief_editor_score"] for row in result]

        fallback = collect("null")
        self.assertEqual(len(fallback), 3)
        for token in ("1e309", "-1e309", "true", '"未评分"'):
            with self.subTest(token=token):
                self.assertEqual(collect(token), fallback)
        self.assertEqual(collect("92.6"), [93] * 3)
        self.assertEqual(collect("0"), [40] * 3)
        self.assertEqual(collect("101"), [98] * 3)

    def test_offline_bible_uses_default_for_unreadable_direction_rating(self):
        for value, score in [
            ("未评分", 84), (float("inf"), 84), (float("nan"), 84), (True, 84), (None, 84),
            ({"score": 72}, 84), (0, 84), (92.6, 92), ("77", 77), (80, 80),
        ]:
            with self.subTest(value=value):
                result = studio._normalize_conception_bible(
                    None, title="潮汐钟", seed_idea="借潮查案", spec={}, direction={"chief_editor_score": value},
                    counts={"volumes": 1, "chapters_per_volume": 2, "scenes_per_chapter": 2},
                    volume_offset=0, moyu_workspace=moyu_workspace,
                )
                audit = result["chief_editor_audit"]
                self.assertEqual(audit["score"], score)
                self.assertEqual(audit["grade"], "A" if score >= 80 else "B")


if __name__ == "__main__":
    unittest.main(verbosity=2)
