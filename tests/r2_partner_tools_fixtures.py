"""写作搭档工具入参、预览、落库和撤销。使用独立临时书库，禁止模型联网。"""

from __future__ import annotations

import os
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from types import MappingProxyType
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class PartnerToolsTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-partner-tools-")))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(root), "MOYU_DB": str(root / "test.db"),
            "MOYU_BACKUP_DIR": str(root / "backups"), "MOYU_CREDENTIALS_DIR": str(root / "credentials"),
            "MOYU_AI_API_KEY": "", "MOYU_AI_BASE_URL": "", "MOYU_AI_MODEL": "", "LANGSMITH_TRACING": "false",
        }))
        self.enterContext(patch.object(socket.socket, "connect", side_effect=AssertionError("测试不能联网")))
        from backend import moyu_studio_ext, moyu_studio_partner_tools, server

        self.server, self.studio, self.tools = server, moyu_studio_ext, moyu_studio_partner_tools
        self.enterContext(patch.object(server, "DB_PATH", root / "test.db"))
        self.studio.install(server)
        server.init_db()
        self.pid, self.bid = server.project_id(), server.branch_id()
        self.db = server.connect()
        self.addCleanup(self.db.close)
        self.scope = (self.db, server, self.pid, self.bid)
        self.studio._ensure_studio_db_ready(server, self.db)
        server.ensure_seed(self.db)
        self.cid = server.create_chapter(self.db, {"title": "海港", "body": "潮起。"})
        self.db.commit()

    def prepare(self, tool, **args):
        return self.tools.prepare_write_operation(*self.scope, tool, args, self.cid, "", "", "")

    def submit(self, kind, payload):
        return self.tools.execute_structured_operation(*self.scope, kind, payload, self.server.now())

    def write(self, tool, **args):
        prepared = self.prepare(tool, **args)
        self.assertTrue(prepared["ok"], prepared)
        return self.submit(prepared["kind"], prepared["payload"])

    def undo(self, snap):
        self.tools.rollback_single_snapshot(*self.scope, snap, self.server.now())

    def row(self, sql, *args):
        return tuple(self.db.execute(sql, args).fetchone())

    def version(self):
        return self.row("SELECT version FROM app_state_version WHERE project_id=?", self.pid)[0]

    def profile(self):
        result = self.tools.execute_read_tool(*self.scope, "read_entity", {"kind": "project_profile"}, "")
        self.assertTrue(result["ok"])
        return tuple(result["result"][key] for key in ("target_chapters", "total_volumes", "words_per_chapter"))

    def test_profile(self):
        self.studio._upsert_project_charter_note(self.db, self.server, self.pid, self.bid, {
            "is_conception_charter": True, "target_chapters": 28, "total_volumes": 7, "words_per_chapter": 4000,
        })
        self.assertEqual(self.profile(), (28, 7, 4000))
        self.write("manage_project_settings", changes=MappingProxyType({
            "target_chapters": 36, "total_volumes": 3, "words_per_chapter": 2600,
        }))
        self.assertEqual(self.profile(), (36, 3, 2600))
        self.write("manage_project_settings", changes={"total_volumes": 0, "words_per_chapter": 0})
        self.assertEqual(self.row(
            "SELECT total_volumes,words_per_chapter FROM app_studio_project_profile WHERE project_id=?", self.pid,
        ), (0, 0))
        self.assertEqual(self.profile(), (36, 7, 4000))
        # 模拟旧版档案，只有基础列。
        self.db.execute(
            "CREATE TEMP VIEW app_studio_project_profile AS SELECT project_id,channel,pov,platform,protagonist,"
            "target_chapters,tags_json FROM main.app_studio_project_profile"
        )
        self.assertEqual(self.profile(), (36, 7, 4000))

    def test_projects(self):
        args = {"section": "voice_profile", "changes": {"renwei_enabled": False, "banned": ["忽然"], "style": "冷峻"}}
        _, snap, _ = self.write("manage_project_settings", **args)
        self.assertEqual(self.row(
            "SELECT renwei_enabled,banned_words_json,style_preset FROM app_studio_voice_profile WHERE project_id=?",
            self.pid,
        ), (0, '["忽然"]', "冷峻"))
        self.undo(snap)
        self.assertFalse(self.prepare("manage_project_settings", changes={})["ok"])
        self.assertFalse(self.prepare("manage_project_settings", changes={"invalid": "无效"})["ok"])

    def test_goal_zero(self):
        # 0 表示不设目标，不能在编辑其他档案字段或撤销时自动变成 1000 或 50000。
        self.db.execute(
            "INSERT OR REPLACE INTO app_project_meta(project_id,goal,summary,updated_at) VALUES(?,0,?,?)",
            (self.pid, "海" * 5001, self.server.now()),
        )
        read = "SELECT goal, length(summary) FROM app_project_meta WHERE project_id=?"
        result = self.tools.execute_read_tool(*self.scope, "read_entity", {"kind": "project_profile"}, "")
        self.assertEqual(result["result"]["goal"], 0)
        _, snap, _ = self.write("manage_project_settings", changes={"genre": "奇幻"})
        with self.subTest(stage="edit"):
            self.assertEqual(self.row(read, self.pid), (0, 5001))
        self.undo(snap)
        with self.subTest(stage="undo"):
            self.assertEqual(self.row(read, self.pid), (0, 5001))
        for value in (999, "0", 1_000_000_000, 0):
            with self.subTest(goal=value):
                self.write("manage_project_settings", changes={"target_words": value})
                self.assertEqual(self.row(read, self.pid), (int(value), 5001))

    def test_invalid_project_goal(self):
        for value in (-1, True, "一千", 1.5, 1_000_000_001):
            with self.subTest(goal=value):
                before = self.row("SELECT name FROM project WHERE id=?", self.pid)
                changes = {"title": "不应改名", "goal": value}
                self.assertFalse(self.prepare("manage_project_settings", changes=changes)["ok"])
                with self.assertRaises(ValueError):
                    self.submit("project_settings", {"changes": changes})
                self.assertEqual(self.row("SELECT name FROM project WHERE id=?", self.pid), before)

    def test_chapter(self):
        inner = {"name": "备选", "content": "海风", "status": "进行中", "volume_id": "卷", "plan_id": "计划",
                 "goal": "启航", "pov": "水手", "hook": "悬念"}
        op = self.prepare("manage_chapter", action="create", changes=MappingProxyType(inner), title="梧桐", body="")
        self.assertTrue(op["ok"], op)
        self.assertEqual(op["payload"]["title"], "梧桐")
        self.assertEqual(op["payload"]["body"], "")
        for key in ("status", "volume_id", "plan_id", "pov", "hook"):
            self.assertEqual(op["payload"][key], inner[key])
        result, _, _ = self.write("manage_chapter", action="create", changes=inner)
        chapter = next(ch for ch in self.server.chapter_rows(self.db) if ch["id"] == result["chapter_id"])
        self.assertEqual((chapter["title"], chapter["body"], chapter["chapter_goal"]), ("备选", "海风", "启航"))
        op = self.prepare("manage_chapter", action="create", changes={
            "title": "甲", "name": "乙", "body": "丙", "content": "丁", "chapter_goal": "戊", "goal": "己",
        })
        self.assertEqual(tuple(op["payload"][k] for k in ("title", "body", "chapter_goal")), ("甲", "丙", "戊"))

    def test_state(self):
        for i, nested in enumerate((
            {"entity_name": "阿青", "attr": "余钱", "state": "二十"},
            {"name": "阿青", "attribute": "余钱", "value": "十"},
        )):
            op = self.prepare("manage_record_and_state", target="character_state",
                              changes={**nested, "chapter_ordinal": 5}, chapter_ordinal=0)
            self.assertTrue(op["ok"], op)
            self.assertEqual(op["payload"]["chapter_ordinal"], 0)
            self.assertEqual(op["payload"]["value"], ("二十", "十")[i])

    def test_zero(self):
        for args in (
            {"name": "阿青", "attribute": "余钱", "value": 0, "state": "失效别名"},
            {"changes": {"name": "阿青", "attribute": "余钱", "value": 0}},
            {"changes": {"name": "阿青", "attribute": "余钱", "value": 0, "state": "内层失效别名"}},
        ):
            with self.subTest(args=args):
                result, _, _ = self.write("manage_record_and_state", target="character_state", **args)
                self.assertEqual(result["value"], "0")
                self.assertEqual(self.row("SELECT value_json FROM character_state WHERE id=?", result["id"]), ('"0"',))

    def test_record(self):
        result, _, _ = self.write("propose_record_patch", mode="create", changes={
            "title": "文心", "kind": "人物", "aliases": ["小文"], "desc": "首条", "scope": {"private": True},
        })
        rid = result["record_id"]
        _, snap, _ = self.write("manage_record_and_state", action="update", record_id=rid, changes={
            "append": "第二条", "aliases": [], "scope": {"private": False},
        })
        read = ("SELECT e.canonical_name,e.kind,e.aliases_json,m.description FROM entity e "
                "JOIN app_entity_meta m ON m.entity_id=e.id WHERE e.id=?")
        self.assertEqual(self.row(read, rid), ("文心", "人物", "[]", "首条\n第二条"))
        self.assertFalse(self.server.records_store.read_scope(self.db, rid)["private"])
        self.undo(snap)
        self.assertEqual(self.row(read, rid), ("文心", "人物", '["小文"]', "首条"))
        self.assertTrue(self.server.records_store.read_scope(self.db, rid)["private"])
        # 未提供作用域的普通编辑，不能把私有信息公开。
        self.write("manage_record_and_state", record_id=rid, description="修订稿")
        self.assertTrue(self.server.records_store.read_scope(self.db, rid)["private"])

    def test_missing_record(self):
        original = self.row("SELECT COUNT(*) FROM entity")
        for args in ({"action": "update", "changes": {"name": "幽灵"}},
                     {"action": "create", "changes": None},
                     {"action": "archive", "record_id": ""}):
            with self.subTest(payload=args):
                with self.assertRaises(ValueError):
                    self.submit("record_patch", args)
                self.assertEqual(self.row("SELECT COUNT(*) FROM entity"), original)

    def test_explicit_record(self):
        self.write("manage_record_and_state", action="create", name="同名人物")
        self.assertFalse(self.prepare("manage_record_and_state", action="archive", record_id="missing",
                                      name="同名人物")["ok"])
        self.assertTrue(self.prepare("manage_record_and_state", action="archive", name="同名人物")["ok"])

    def test_wiki(self):
        inner = {"name": "雾港", "note_type": "地名", "aliases": ["小港"], "tags": ["秋天"],
                 "properties": {"人数": 0}, "markdown": "旧址", "pinned": True}
        result, _, _ = self.write("manage_wiki_and_graph", target="wiki_note", changes=inner)
        nid = result["note_id"]
        read = ("SELECT title,note_type,aliases_json,tags_json,properties_json,markdown_body,pinned "
                "FROM app_studio_wiki_note WHERE id=?")
        self.assertEqual(self.row(read, nid), ("雾港", "地名", '["小港"]', '["秋天"]', '{"人数":0}', "旧址", 1))
        _, snap, _ = self.write("manage_wiki_and_graph", target="wiki_note",
                                changes={"note_id": nid, "title": "雾港旧址", "body": "已毁", "pinned": True},
                                pinned=False, tags=[])
        self.assertEqual(self.row(read, nid), ("雾港旧址", "地名", '["小港"]', "[]", '{"人数":0}', "已毁", 0))
        self.undo(snap)
        self.assertEqual(self.row(read, nid), ("雾港", "地名", '["小港"]', '["秋天"]', '{"人数":0}', "旧址", 1))

    def test_stale_note_id(self):
        result, _, _ = self.write("manage_wiki_and_graph", title="城门")
        with self.assertRaises(LookupError):
            self.write("manage_wiki_and_graph", action="delete", note_id="stale", title="城门")
        self.assertEqual(self.row("SELECT title FROM app_studio_wiki_note WHERE id=?", result["note_id"]), ("城门",))

    def test_relation(self):
        left = {"from": "闻舟", "to": "夏樱", "type": "师徒", "note": "相识"}
        result, _, _ = self.write("manage_wiki_and_graph", target="relation", changes=left)
        rid = result["relation_id"]
        right = {"from_name": "闻舟", "to_name": "夏樱", "relation_type": "师徒", "note": "相知"}
        _, snap, _ = self.write("manage_wiki_and_graph", target="relation", changes=right)
        read = "SELECT relation_type,note,status FROM app_story_relation WHERE id=?"
        self.assertEqual(self.row(read, rid), ("师徒", "相知", "active"))
        self.undo(snap)
        self.assertEqual(self.row(read, rid), ("师徒", "相识", "active"))
        _, snap, _ = self.write("manage_wiki_and_graph", target="relation", action="delete",
                                changes={"relation_id": rid})
        self.assertEqual(self.row(read, rid), ("师徒", "相识", "archived"))
        self.undo(snap)
        self.assertEqual(self.row(read, rid), ("师徒", "相识", "active"))

    def test_stale_relation(self):
        args = {"target": "relation", "from_name": "闻舟", "to_name": "夏樱", "relation_type": "师徒"}
        result, _, _ = self.write("manage_wiki_and_graph", **args)
        with self.assertRaises(LookupError):
            self.write("manage_wiki_and_graph", **args, action="delete", relation_id="stale")
        with self.assertRaises(LookupError):
            self.write("manage_wiki_and_graph", **args, note="不可写入", relation_id="stale")
        with self.assertRaises(LookupError):
            self.write("manage_wiki_and_graph", **{**args, "from_name": "未登记"}, relation_id=result["relation_id"])
        self.assertEqual(self.row("SELECT COUNT(*) FROM entity WHERE canonical_name='未登记'"), (0,))
        self.write("manage_wiki_and_graph", **args, note="正确更新", relation_id=result["relation_id"])
        self.assertEqual(self.row("SELECT note FROM app_story_relation WHERE id=?", result["relation_id"]), ("正确更新",))
        self.assertEqual(self.row("SELECT status FROM app_story_relation WHERE id=?", result["relation_id"]),
                         ("active",))

    def test_ambiguous(self):
        for name in ("季风", "小季"):
            self.write("manage_record_and_state", action="create", name=name, aliases=["阿季"])
        self.assertFalse(self.prepare("manage_record_and_state", action="archive", name="阿季")["ok"])
        pair = {"target": "relation", "from_name": "季风", "to_name": "小季"}
        for role in ("亲属", "同门"):
            self.write("manage_wiki_and_graph", **pair, relation_type=role)
        with self.assertRaises(LookupError):
            self.write("manage_wiki_and_graph", **pair, action="delete")
        self.write("manage_wiki_and_graph", **pair, action="delete", relation_type="同门")
        self.assertEqual(self.row("SELECT relation_type FROM app_story_relation WHERE status='active'"), ("亲属",))

    def test_timeline(self):
        for title_key in ("event_summary", "summary", "description"):
            with self.subTest(title_key=title_key):
                op = self.prepare("manage_world_ledger", target="timeline", changes={
                    "title": "城破", "time": "冬", title_key: "寒风",
                })
                self.assertTrue(op["ok"])
                self.assertEqual(op["payload"]["event_summary"], "寒风")
                self.assertEqual(op["payload"]["event_time"], "冬")
        result, _, _ = self.write("manage_world_ledger", target="timeline", changes={
            "title": "城破", "event_time": "夜", "summary": "寒风", "status": "planned",
        })
        eid = result["event_id"]
        read = "SELECT title,event_time,summary,status FROM app_timeline_event WHERE id=?"
        self.assertEqual(self.row(read, eid), ("城破", "夜", "寒风", "planned"))
        _, snap, _ = self.write("manage_world_ledger", target="timeline", action="update",
                                changes={"event_id": eid, "title": "守城"})
        self.assertEqual(self.row(read, eid), ("守城", "夜", "寒风", "planned"))
        self.undo(snap)
        self.assertEqual(self.row(read, eid), ("城破", "夜", "寒风", "planned"))

    def test_batch(self):
        args = {
            "character_states": [{"entity_name": "闻舟", "attribute": "余钱", "value": 0, "chapter_ordinal": 0}],
            "relationships": [{"from": "闻舟", "to": "夏樱", "type": "师徒"}],
            "timeline_events": [{"title": "城破", "summary": "寒风"}],
            "foreshadow_updates": [{"text": "断桨", "stage": "payoff"}],
        }
        result, snap, _ = self.write("manage_world_ledger", target="batch_commit", batch=MappingProxyType(args))
        self.assertEqual(result["counts"], {k: 1 for k in args})
        self.assertEqual(self.row("SELECT value_json FROM character_state WHERE attribute='余钱'"), ('"0"',))
        self.undo(snap)
        self.assertEqual(self.row("SELECT COUNT(*) FROM character_state"), (0,))

    def test_malformed_batch(self):
        for key in ("character_states", "relationships", "timeline_events", "foreshadow_updates"):
            for bad in ({"title": "无效"}, 5, "非数组"):
                with self.subTest(key=key, bad=bad):
                    batch = {"timeline_events": [{"title": "合法事件"}], key: bad}
                    before = self.version()
                    msg = self.prepare("manage_world_ledger", target="batch_commit", batch=batch)
                    self.assertFalse(msg["ok"])
                    self.assertIn(key, msg["error"])
                    with self.assertRaises(ValueError):
                        self.submit("world_ledger_op", {"target": "batch_commit", "batch": batch})
                    self.assertEqual(self.version(), before)

    def test_batch_limits(self):
        for key, item, limit in (
            ("character_states", {"name": "林宁", "attribute": "余钱", "value": "1"}, 16),
            ("relationships", {"from": "林宁", "to": "王芙", "type": "朋友"}, 12),
            ("timeline_events", {"title": "渡口"}, 8),
            ("foreshadow_updates", {"text": "木船"}, 10),
        ):
            with self.subTest(key=key):
                args = {"target": "batch_commit", "batch": {key: [item] * limit}}
                self.assertTrue(self.prepare("manage_world_ledger", **args)["ok"])
                for bad in ([item] * (limit + 1), [item, {}], [item, None]):
                    args["batch"][key] = bad
                    self.assertFalse(self.prepare("manage_world_ledger", **args)["ok"])

    def test_batch_rollback(self):
        from backend import moyu_studio_partner

        before = self.version()
        with self.assertRaises(LookupError), moyu_studio_partner._partner_write_unit(self.db):
            self.write("manage_world_ledger", target="batch_commit", batch={
                "timeline_events": [{"title": "已写入首项"}],
                "foreshadow_updates": [{"plot_id": "已失效"}],
            })
        self.assertEqual(self.row("SELECT COUNT(*) FROM app_timeline_event WHERE title='已写入首项'"), (0,))
        self.assertEqual(self.version(), before)

    def test_bad_changes(self):
        for tool, args in (
            ("manage_project_settings", {"section": "profile"}),
            ("manage_outline", {"target_kind": "book_master", "genre": "悬疑"}),
            ("manage_chapter", {"action": "create", "title": "新的正文"}),
            ("manage_record_and_state", {"action": "create", "name": "隐者"}),
            ("manage_wiki_and_graph", {"title": "海边"}),
            ("manage_world_ledger", {"target": "timeline", "title": "日落"}),
        ):
            with self.subTest(tool=tool):
                before = self.version()
                self.assertFalse(self.prepare(tool, **args, changes=["非对象"])["ok"])
                self.assertEqual(self.version(), before)
        self.assertFalse(self.prepare("manage_record_and_state", action="create", name="阿青",
                                      scope=["非法范围"])["ok"])
        self.assertFalse(self.prepare("manage_wiki_and_graph", title="海边", changes={"properties": [1]})["ok"])
        for field in ("aliases", "tags"):
            self.assertFalse(self.prepare("manage_wiki_and_graph", title="渡口", changes={field: "非列表"})["ok"])
        self.assertFalse(self.prepare("manage_world_ledger", target="batch_commit", batch="非对象")["ok"])
        with self.assertRaises(ValueError):
            self.submit("record_patch", {"action": "create", "changes": {"name": "阿青", "scope": ["非法"]}})
        self.assertEqual(self.row("SELECT COUNT(*) FROM entity WHERE canonical_name='阿青'"), (0,))
        self.assertEqual(self.tools._safe_int(float("inf"), 1), 1)
        self.assertEqual(self.tools._safe_int(float("nan"), 2), 2)

    def test_outline(self):
        book = "manage_outline"
        self.write(book, target_kind="book_master", action="update", logline="故事从冬夜开始")
        result, _, _ = self.write(book, target_kind="volume", action="create",
                                  changes={"name": "北境", "volume_rules": ["不可夜行"]})
        vid = result["volume_id"]
        self.write(book, target_kind="volume", target_id=vid, changes={"title": "北港", "name": "别名无效"})
        result, _, _ = self.write(book, target_kind="stage", action="create", volume_id=vid, changes={"name": "初遇"})
        sid = result["stage_id"]
        self.write(book, target_kind="stage", target_id=sid, changes={"description": "同舟"})
        result, _, _ = self.write(book, target_kind="chapter_plan", action="create", volume_id=vid,
                                  changes={"name": "远方"})
        self.write(book, target_kind="chapter_plan", target_id=result["plan_id"], changes={"chapter_goal": "启程"})
        bp = self.server.workspace.blueprint_row(self.db, self.pid, self.bid)["blueprint"]
        self.assertEqual(bp["premise"], "故事从冬夜开始")
        volume = next(v for v in bp["volumes"] if v["id"] == vid)
        self.assertEqual(volume["title"], "北港")
        self.assertEqual(volume["chapters"][0]["goal"], "启程")
        self.assertEqual(self.row("SELECT overview FROM app_studio_volume_stage WHERE id=?", sid), ("同舟",))
        for kind in ("volume", "stage", "chapter_plan"):
            with self.subTest(kind=kind):
                before = self.version()
                with self.assertRaises(ValueError):
                    self.submit("outline_patch", {
                        "target_kind": kind, "action": "create", "volume_id": vid, "changes": None,
                    })
                self.assertEqual(self.version(), before)

    def configure_order(self):
        self.server.workspace.put_blueprint(self.db, self.pid, self.bid, {
            "blueprint": {"volumes": [
                {"id": "v1", "chapters": [{"id": key} for key in ("p1", "p2", "p3")]},
                {"id": "v2", "chapters": [{"id": "p4"}]},
            ]},
            "expected_version": self.server.workspace.blueprint_row(self.db, self.pid, self.bid)["version"],
        })

    def test_order(self):
        self.configure_order()

        def order():
            bp = self.server.workspace.blueprint_row(self.db, self.pid, self.bid)["blueprint"]
            return [[p["id"] for p in v["chapters"]] for v in bp["volumes"]]

        _, snap, _ = self.write("manage_outline", action="reorder", target_kind="chapter_plan",
                                volume_id="v1", order_ids=["p2"])
        self.assertEqual(order(), [["p2", "p1", "p3"], ["p4"]])
        self.undo(snap)
        self.assertEqual(order(), [["p1", "p2", "p3"], ["p4"]])
        self.write("manage_outline", action="reorder", target_kind="volume", order_ids=["v2", "v1"])
        self.assertEqual(order(), [["p4"], ["p1", "p2", "p3"]])

    def test_stale_order(self):
        self.configure_order()
        for kind, vid, ids in (
            ("chapter_plan", "v1", ["p2", "p4"]),
            ("chapter_plan", "v1", ["p2", "p2"]),
            ("chapter_plan", "missing", ["p1"]),
            ("chapter_plan", "v1", "p1"),
            ("volume", "", ["v1", "bad"]),
            ("stage", "v1", ["p1"]),
        ):
            with self.subTest(kind=kind, vid=vid, ids=ids):
                args = {"action": "reorder", "target_kind": kind, "volume_id": vid, "order_ids": ids}
                before = self.version()
                self.assertFalse(self.prepare("manage_outline", **args)["ok"])
                with self.assertRaises(ValueError):
                    self.submit("outline_patch", args)
                self.assertEqual(before, self.version())

    def test_plot(self):
        result, _, _ = self.write("manage_world_ledger", target="foreshadow", plot_text="断桥", stage="develop")
        pid = result["plot_id"]
        read = "SELECT text,stage,archived FROM app_plot_item WHERE id=?"
        _, snap, _ = self.write("manage_world_ledger", target="foreshadow", action="update",
                                plot_id=pid, plot_text="残桥", stage="payoff")
        self.assertEqual(self.row(read, pid), ("残桥", "payoff", 0))
        self.undo(snap)
        self.assertEqual(self.row(read, pid), ("断桥", "develop", 0))
        self.assertEqual(self.row("SELECT COUNT(*) FROM app_foreshadow_link WHERE plot_id=?", pid), (1,))
        with self.assertRaises(LookupError):
            self.write("manage_world_ledger", target="foreshadow", action="update", plot_id="missing")

    def test_memory(self):
        result, _, _ = self.write("manage_world_ledger", target="memory", name="残桥")
        mid = result["memory_id"]
        read = "SELECT status,reviewed_at FROM candidate_memory WHERE id=?"
        self.db.execute("UPDATE candidate_memory SET status='candidate',reviewed_at=NULL WHERE id=?", (mid,))
        _, snap, _ = self.write("manage_world_ledger", target="memory", action="archive", memory_id=mid)
        self.assertEqual(self.row(read, mid)[0], "rejected")
        self.undo(snap)
        self.assertEqual(self.row(read, mid), ("candidate", None))

    def test_invalid_snapshots(self):
        for kind in ("relation_updated", "plot_updated", "memory_updated"):
            for row in (None, [], {"id": "ghost"}, {"id": "x", "project_id": self.pid, "branch_id": "other"}):
                with self.subTest(kind=kind, row=row):
                    before = self.version()
                    with self.assertRaises(ValueError):
                        self.undo({"kind": kind, "row": row})
                    self.assertEqual(self.version(), before)

    def test_missing_undo_target(self):
        for kind, fields in (
            ("relation_updated", {"relation_type": "同伴", "note": "守城", "status": "active"}),
            ("plot_updated", {"stage": "develop", "text": "城墙", "archived": 0}),
            ("memory_updated", {"status": "candidate", "reviewed_at": None}),
        ):
            with self.subTest(kind=kind):
                before = self.version()
                row = {"project_id": self.pid, "branch_id": self.bid, "id": "ghost", **fields}
                with self.assertRaises(ValueError):
                    self.undo({"kind": kind, "row": row})
                self.assertEqual(before, self.version())

    def test_broken_plot_snapshot(self):
        result, _, _ = self.write("manage_world_ledger", target="foreshadow", plot_text="渡口")
        _, snap, _ = self.write("manage_world_ledger", target="foreshadow", action="update",
                                plot_id=result["plot_id"], stage="payoff")
        # 旧记录内容不完整时，重新关联的伏笔和正文也要原样保留。
        snap["row"].pop("text")
        before = self.version()
        with self.assertRaises(ValueError):
            self.undo(snap)
        self.assertEqual(self.version(), before)
        self.assertEqual(self.row("SELECT COUNT(*) FROM app_foreshadow_link WHERE id=?", snap["created_link_id"]), (1,))
        self.assertEqual(self.row("SELECT text FROM app_plot_item WHERE id=?", result["plot_id"]), ("渡口",))

    def review_chapter(self):
        self.server.update_chapter(self.db, self.cid, {"body": "潮水退去，梁渡在船下找到一封信。" * 6, "status": "完成"})
        result = self.server.review_chapter(self.db, self.cid)
        self.assertEqual(result["status"], "passed")
        return result

    def quality(self, check):
        result = self.tools.execute_read_tool(*self.scope, "run_quality_check", {"check_type": check}, self.cid)
        self.assertTrue(result["ok"])
        return result["result"]

    def test_prior_chapter_edit_expires_review_in_prompt_and_both_read_tools(self):
        from backend import moyu_studio_partner as partner

        def prompt():
            return partner.build_partner_context(*self.scope, chapter_id=self.cid)["system_prompt"]

        prior = self.server.chapter_rows(self.db)[0]["id"]
        self.assertNotEqual(prior, self.cid)
        review = self.review_chapter()
        self.assertIn("审稿结论：passed", prompt())
        self.assertEqual(self.quality("latest_review")["review"]["data"], review)
        self.assertEqual(self.quality("consistency")["latest_review"], review)
        self.server.update_chapter(self.db, prior, {"chapter_goal": "从码头转去调查旧船票"})
        saved = self.row("SELECT review_json FROM app_chapter_meta WHERE chapter_id=?", self.cid)
        for changed in (self.quality("latest_review")["review"]["data"], self.quality("consistency")["latest_review"]):
            self.assertTrue(changed["stale"] and changed["review_required"])
            self.assertEqual(changed["status"], "stale")
            self.assertNotIn("score", changed)
        context = prompt()
        self.assertIn("请重新审稿", context)
        self.assertNotIn("审稿结论：passed", context)
        self.assertEqual(self.row("SELECT review_json FROM app_chapter_meta WHERE chapter_id=?", self.cid), saved)
        renewed = self.review_chapter()
        self.assertNotEqual(renewed["fingerprint"], review["fingerprint"])
        self.assertEqual(self.quality("latest_review")["review"]["data"], renewed)
        self.assertIn("审稿结论：passed", prompt())

    def test_assistant_review_uses_one_check_and_existing_chapter_result(self):
        from backend import moyu_studio_partner as partner

        self.review_chapter()
        with (
            patch.object(self.server, "chapter_rows", wraps=self.server.chapter_rows) as rows,
            patch.object(self.server, "review_fingerprint", wraps=self.server.review_fingerprint) as check,
        ):
            self.quality("latest_review")
            rows.assert_not_called()
            check.assert_called_once_with(self.db, self.cid)
            for action in (lambda: self.quality("consistency"),
                           lambda: partner.build_partner_context(*self.scope, chapter_id=self.cid)):
                rows.reset_mock()
                check.reset_mock()
                action()
                rows.assert_called_once_with(self.db)
                self.assertIsNotNone(check.call_args)
                loader = check.call_args.kwargs["read_sources"]
                self.assertTrue(callable(loader))
                check.assert_called_once_with(self.db, self.cid, read_sources=loader)

    def test_assistant_review_rejects_unverifiable_and_other_book_results(self):
        review = self.review_chapter()
        for pid, bid in (("other", self.bid), (self.pid, "other")):
            result = self.tools.execute_read_tool(self.db, self.server, pid, bid, "get_latest_review", {}, self.cid)
            self.assertFalse(result["result"]["found"])
        for changes in ({"source_hash": "obsolete"}, {"fingerprint": ""}):
            old = {**review, **changes, "verdict": "approve", "grade": "A", "verdict_headline": "通过"}
            self.db.execute("UPDATE app_chapter_meta SET review_json=? WHERE chapter_id=?",
                            (self.server.json_text(old), self.cid))
            for invalid in (self.quality("latest_review")["review"]["data"], self.quality("consistency")["latest_review"]):
                self.assertFalse(invalid["review_valid"])
                self.assertTrue(invalid["review_required"])
                self.assertTrue({"score", "grade", "verdict", "verdict_headline"}.isdisjoint(invalid))

    def save_story_review(self):
        from backend import moyu_analysis

        context, chapter = self.server.ai_context(self.db, self.cid, task="semantic_review")
        scope = {"project_id": self.pid, "branch_id": self.bid, "sent_context": context}
        data = {"findings": [{"category": "continuity", "severity": "possible", "message": "核对时间线",
                              "suggestion": "查一下船票日期",
                              "evidence": [{"source_chapter_id": self.cid, "source_quote": "潮起。"}]}],
                "uncertainties": []}
        return moyu_analysis.save_review(self.db, scope, chapter, None, data)

    def test_story_review_stale_plan_or_body_keeps_history_but_not_suggestions(self):
        from backend import moyu_analysis, moyu_studio_partner as partner

        def prompt():
            return partner.build_partner_context(*self.scope, chapter_id=self.cid)["system_prompt"]

        fresh = self.save_story_review()
        self.assertIn("审稿结论：pending_author_review", prompt())
        for result in (self.quality("latest_review")["review"]["data"], self.quality("consistency")["latest_review"]):
            self.assertEqual(result, self.tools._read_latest_review(self.db, self.pid, self.bid, self.cid)["data"])
            self.assertEqual(result["id"], fresh["id"])
            self.assertEqual(result["findings"][0]["suggestion"], "查一下船票日期")
        for change in ({"scene_plan": "改在内河寻找线索"}, {"body": "潮起。船已靠岸。"}):
            self.server.update_chapter(self.db, self.cid, change)
            query = "SELECT payload_json FROM app_story_review WHERE id=?"
            saved = self.row(query, fresh["id"])
            scope = {"project_id": self.pid, "branch_id": self.bid}
            self.assertTrue(moyu_analysis.list_reviews(self.db, scope, self.cid)[0]["stale"])
            self.assertIn("请重新审稿", prompt())
            for result in (self.quality("latest_review")["review"]["data"], self.quality("consistency")["latest_review"]):
                self.assertTrue(result["stale"] and result["review_required"])
                self.assertNotIn("findings", result)
                self.assertNotIn("查一下船票日期", str(result))
            history = self.tools._read_latest_review(self.db, self.pid, self.bid, self.cid)
            self.assertEqual(history["data"]["findings"][0]["suggestion"], "查一下船票日期")
            self.assertEqual(self.row(query, fresh["id"]), saved)

    def test_no_semantic_review_skips_source_scan(self):
        from backend import moyu_analysis, moyu_studio_partner as partner

        with patch.object(moyu_analysis, "_current_sources", side_effect=AssertionError("空报告不必读取全书正文")):
            self.assertFalse(self.quality("latest_review")["found"])
            self.assertFalse(self.quality("consistency").get("latest_review"))
            partner.build_partner_context(*self.scope, chapter_id=self.cid)

    def test_story_review_malformed_or_mismatched_stays_history_only(self):
        fresh = self.save_story_review()
        for change in ({"source_dependencies": [None]}, {"branch_id": "elsewhere"}, {"chapter_id": "unrelated"}):
            old = {**fresh, **change, "score": 82}
            self.db.execute("UPDATE app_story_review SET payload_json=? WHERE id=?",
                            (self.server.json_text(old), fresh["id"]))
            live = self.quality("latest_review")["review"]["data"]
            self.assertTrue(live["stale"] and live["review_required"])
            self.assertNotIn("score", live)
            self.assertNotIn("findings", live)
            self.assertEqual(self.tools._read_latest_review(self.db, self.pid, self.bid, self.cid)["data"], old)

    def test_chapter_meta_long_new_text_and_legacy_preview_match_storage(self):
        from backend import moyu_studio_partner as partner

        text = "  " + "潮" * 1600 + "船票藏在渡口。  "
        card = self.prepare("manage_chapter", action="update_meta", changes={"recap": text})
        self.assertEqual(card["payload"]["diffs"][0]["after"], text)
        partner.ensure_partner_schema(self.db)
        legacy = card["payload"]
        legacy["diffs"][0]["after"] = text.strip()[:1600]
        legacy.pop("source_meta_hash")
        row = partner._insert_proposal_from_prepared(
            self.db, self.pid, self.bid, "session", "turn", card, self.server.now(),
        )
        sql = "SELECT payload_json FROM app_studio_partner_proposal WHERE id=?"
        saved = self.row(sql, row["id"])
        self.assertNotIn("船票藏在渡口。", legacy["diffs"][0]["after"])
        self.assertEqual(row["payload"]["diffs"][0]["after"], text)
        bundle = partner.list_session_partner_bundle(self.db, self.pid, self.bid, "session")
        self.assertEqual(bundle["proposals"][0]["payload"]["diffs"][0]["after"], text)
        self.assertEqual(self.row(sql, row["id"]), saved)
        self.submit(card["kind"], legacy)
        self.assertEqual(self.row("SELECT recap FROM app_chapter_meta WHERE chapter_id=?", self.cid), (text,))

    def test_chapter_meta_invalid_values_and_tampered_comparisons_do_not_write(self):
        limits = self.tools._CHAPTER_META_LIMITS
        for field in limits.keys() & self.server.CHAPTER_META_TEXT_LIMITS.keys():
            self.assertEqual(limits[field], self.server.CHAPTER_META_TEXT_LIMITS[field])
        before = self.version()
        for field, value in (("recap", 5), ("hook", ["走失"]), ("pov", True), ("status", "作废"),
                             ("title", " "), ("next_brief", "舟" * 20001)):
            invalid = self.prepare("manage_chapter", action="update_meta", changes={field: value})
            self.assertFalse(invalid["ok"])
        for field, value in (("field", "body"), ("after", "另一改动"), ("after", []), ("before", None)):
            card = self.prepare("manage_chapter", action="update_meta", changes={"recap": "船到了"})
            card["payload"]["diffs"][0][field] = value
            with self.assertRaises(ValueError):
                self.submit(card["kind"], card["payload"])
        card = self.prepare("manage_chapter", action="update_meta", changes={"recap": "船到了"})
        card["payload"]["changes"]["recap"] = ["船到了"]
        with self.assertRaises(ValueError):
            self.submit(card["kind"], card["payload"])
        self.assertEqual(self.version(), before)
        self.assertEqual(self.row("SELECT recap FROM app_chapter_meta WHERE chapter_id=?", self.cid), ("",))


if __name__ == "__main__":
    unittest.main()
