"""隔离书库回归。直接执行搭档写入、撤销日志和批次撤销，无需调用模型。"""

from __future__ import annotations

import json
import os
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class RecordUndoTests(unittest.TestCase):
    def setUp(self):
        root = Path(
            self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-record-undo-"))
        )
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HOME": str(root),
                    "MOYU_DB": str(root / "test.db"),
                    "MOYU_BACKUP_DIR": str(root / "backups"),
                    "MOYU_CREDENTIALS_DIR": str(root / "credentials"),
                    "MOYU_AI_API_KEY": "",
                    "MOYU_AI_BASE_URL": "",
                    "MOYU_AI_MODEL": "",
                    "LANGSMITH_TRACING": "false",
                },
            )
        )
        self.enterContext(
            patch.object(
                socket.socket, "connect", side_effect=AssertionError("测试不能联网")
            )
        )
        from backend import (
            moyu_studio_ext,
            moyu_studio_partner,
            moyu_studio_partner_tools,
            server,
        )

        self.partner, self.tools, self.server = (
            moyu_studio_partner,
            moyu_studio_partner_tools,
            server,
        )
        self.enterContext(patch.object(server, "DB_PATH", root / "test.db"))
        moyu_studio_ext.install(server)
        server.init_db()
        self.pid, self.bid = server.project_id(), server.branch_id()
        self.db = server.connect()
        self.addCleanup(self.db.close)
        self.scope = (self.db, server, self.pid, self.bid)
        moyu_studio_ext._ensure_studio_db_ready(server, self.db)
        server.ensure_seed(self.db)
        self.cid = server.create_chapter(self.db, {"title": "渡口", "body": "船靠岸。"})
        self.db.commit()

    def write(self, *ops):
        with self.db:
            tx = self.partner._create_tx_row(
                self.db, self.pid, self.bid, "", "", "agent", "", self.server.now()
            )
            for seq, (kind, payload) in enumerate(ops, 1):
                stamp = self.server.now()
                result, before, after = self.tools.execute_structured_operation(
                    *self.scope, kind, payload, stamp
                )
                self.partner._append_tx_op(
                    self.db, tx, self.pid, self.bid, seq, result, before, after, stamp
                )
        return tx

    def undo(self, tx):
        return self.partner.rollback_partner_tx(*self.scope, tx)

    def row(self, sql, *args):
        return tuple(self.db.execute(sql, args).fetchone())

    def blocked(self, tx, message="未撤销"):
        version = self.row(
            "SELECT version FROM app_state_version WHERE project_id=?", self.pid
        )
        with self.assertRaisesRegex(ValueError, message):
            self.undo(tx)
        self.assertEqual(
            version,
            self.row(
                "SELECT version FROM app_state_version WHERE project_id=?", self.pid
            ),
        )
        self.assertEqual(
            self.row("SELECT status FROM app_studio_partner_tx WHERE id=?", tx),
            ("committed",),
        )
        self.assertEqual(
            self.row(
                "SELECT count(*) FROM app_studio_partner_op WHERE tx_id=? AND status!='applied'",
                tx,
            ),
            (0,),
        )

    def card(self):
        tx = self.write(
            (
                "record_patch",
                {
                    "action": "create",
                    "changes": {"name": "白舟", "description": "原稿"},
                },
            )
        )
        return tx, self.row("SELECT id FROM entity WHERE canonical_name='白舟'")[0]

    @staticmethod
    def note(body):
        return "wiki_graph_op", {
            "title": "雾港",
            "note_id": "wiki_fog",
            "markdown_body": body,
        }

    @staticmethod
    def relation(note):
        return "wiki_graph_op", {
            "target": "relation",
            "from_name": "白舟",
            "to_name": "姜鱼",
            "relation_type": "师徒",
            "note": note,
        }

    def batch(self):
        return "world_ledger_op", {
            "target": "batch_commit",
            "chapter_id": self.cid,
            "batch": {
                "character_states": [
                    {"entity_name": "白舟", "attribute": "位置", "value": v}
                    for v in ("东岸", "西岸")
                ],
                "relationships": [self.relation(v)[1] for v in ("初遇", "相识")],
                "timeline_events": [{"title": "离岸"}],
                "foreshadow_updates": [
                    {"plot_text": "断桥", "stage": v} for v in ("setup", "develop")
                ],
            },
        }

    def test_old_card_and_batch_without_proof_are_preserved(self):
        tx, rid = self.card()
        batch = self.write(self.batch())
        for key in (tx, batch):
            self.db.execute(
                "UPDATE app_studio_partner_op SET after_snapshot_json='{}' WHERE tx_id=?",
                (key,),
            )
            self.blocked(key, "旧记录")
        self.assertEqual(
            self.row("SELECT status FROM entity WHERE id=?", rid), ("active",)
        )
        self.assertEqual(self.row("SELECT count(*) FROM character_state"), (2,))

    def test_card_scope_and_new_dependencies_block_archive(self):
        tx, rid = self.card()
        later = self.write(self.relation("船上"))
        self.blocked(tx)
        self.undo(later)
        self.server.records_store.write_scope(
            self.db, rid, {"private": True}, self.server.now()
        )
        self.blocked(tx)
        self.assertTrue(self.server.records_store.read_scope(self.db, rid)["private"])

    def test_same_length_card_edit_stops_whole_batch_even_if_caught(self):
        _, rid = self.card()
        tx = self.write(
            ("record_patch", {"record_id": rid, "changes": {"description": "搭档"}}),
            self.note("后项"),
        )
        self.server.update_record(self.db, rid, {"description": "作者"})
        self.blocked(tx)
        self.assertEqual(
            self.row("SELECT description FROM app_entity_meta WHERE entity_id=?", rid),
            ("作者",),
        )
        self.assertEqual(
            self.row(
                "SELECT markdown_body FROM app_studio_wiki_note WHERE id='wiki_fog'"
            ),
            ("后项",),
        )

    def test_same_card_and_note_repeated_then_undo_and_replay(self):
        _, rid = self.card()
        self.write(self.note("旧稿"))
        tx = self.write(
            *[
                op
                for v in ("一稿", "二稿")
                for op in (
                    ("record_patch", {"record_id": rid, "changes": {"description": v}}),
                    self.note(v),
                )
            ]
        )
        self.assertEqual(self.undo(tx)["rolled_back_ops"], 4)
        self.assertTrue(self.undo(tx)["already_rolled_back"])
        self.assertEqual(
            self.row(
                "SELECT markdown_body FROM app_studio_wiki_note WHERE id='wiki_fog'"
            ),
            ("旧稿",),
        )
        self.assertEqual(
            self.row("SELECT description FROM app_entity_meta WHERE entity_id=?", rid),
            ("原稿",),
        )

    def test_relation_edit_and_automatic_card_edit_block_undo(self):
        tx = self.write(self.relation("原稿"))
        next_tx = self.write(self.relation("搭档"))
        self.db.execute("UPDATE app_story_relation SET note='作者'")
        self.blocked(next_tx)
        self.db.execute("UPDATE app_story_relation SET note='搭档'")
        self.undo(next_tx)
        self.db.execute(
            "UPDATE app_entity_meta SET description='作者' WHERE entity_id IN "
            "(SELECT id FROM entity WHERE canonical_name='姜鱼')"
        )
        self.blocked(tx)
        self.assertEqual(
            self.row(
                "SELECT status,note FROM app_story_relation WHERE relation_type='师徒'"
            ),
            ("active", "原稿"),
        )

    def test_composite_undo_accepts_repeated_targets(self):
        tx = self.write(self.batch())
        self.assertEqual(self.undo(tx)["rolled_back_ops"], 1)
        for table in ("character_state", "app_foreshadow_link", "app_timeline_event"):
            self.assertEqual(self.row(f"SELECT count(*) FROM {table}"), (0,))
        self.assertEqual(
            self.row("SELECT archived FROM app_plot_item WHERE text='断桥'"), (1,)
        )
        self.assertEqual(
            self.row(
                "SELECT status FROM app_story_relation WHERE relation_type='师徒'"
            ),
            ("archived",),
        )
        self.assertEqual(
            self.row(
                "SELECT count(*) FROM entity WHERE canonical_name IN ('白舟','姜鱼') AND status='active'"
            ),
            (0,),
        )

    def test_composite_detects_each_child_and_incomplete_snapshot(self):
        tx = self.write(self.batch())
        for sql in (
            "UPDATE character_state SET value_json='1' WHERE valid_end IS NOT NULL",
            "UPDATE app_story_relation SET note='手改'",
            "UPDATE app_timeline_event SET title='手改'",
            "UPDATE app_foreshadow_link SET note='手改'",
            "UPDATE app_plot_item SET text='手改'",
            "UPDATE app_entity_meta SET description='手改'",
        ):
            with self.subTest(sql=sql):
                try:
                    self.assertGreater(self.db.execute(sql).rowcount, 0)
                    self.blocked(tx)
                    self.assertEqual(
                        self.row("SELECT count(*) FROM app_foreshadow_link"), (2,)
                    )
                finally:
                    # 每次只保留一种手改，避免上一种冲突掩盖漏检。
                    self.db.rollback()
        before = json.loads(
            self.row(
                "SELECT before_snapshot_json FROM app_studio_partner_op WHERE tx_id=?",
                tx,
            )[0]
        )
        before["sub_snapshots"][0] = None
        self.db.execute(
            "UPDATE app_studio_partner_op SET before_snapshot_json=? WHERE tx_id=?",
            (json.dumps(before), tx),
        )
        self.blocked(tx, "不完整")

    def test_reused_note_and_timeline_ids_cannot_be_replaced(self):
        entry = {"target": "timeline", "event_id": "event_test", "title": "渡口"}
        deletion = ("wiki_graph_op", {"note_id": "wiki_fog", "action": "delete"})
        self.write(self.note("旧稿"), ("world_ledger_op", entry))
        for kind, op, replacement in (
            ("wiki_graph_op", deletion, self.note("作者")),
            (
                "world_ledger_op",
                ("world_ledger_op", {**entry, "action": "delete"}),
                ("world_ledger_op", {**entry, "title": "作者"}),
            ),
        ):
            with self.subTest(kind=kind):
                self.undo(self.write(op))
                tx = self.write(op)
                self.write(replacement)
                self.blocked(tx)
        self.assertEqual(
            self.row("SELECT title FROM app_timeline_event WHERE id='event_test'"),
            ("作者",),
        )
        self.assertEqual(
            self.row(
                "SELECT markdown_body FROM app_studio_wiki_note WHERE id='wiki_fog'"
            ),
            ("作者",),
        )

    def test_character_state_cannot_reopen_edited_history(self):
        state = {"entity_name": "白舟", "attribute": "位置", "value": "东岸"}
        self.write(("character_state_op", state))
        tx = self.write(("character_state_op", {**state, "value": "西岸"}))
        self.db.execute(
            "UPDATE character_state SET valid_end='已校对' WHERE valid_end IS NOT NULL"
        )
        self.blocked(tx)
        self.assertEqual(
            self.row("SELECT count(*) FROM character_state WHERE valid_end IS NULL"),
            (1,),
        )

    def test_memory_status_and_timeline_edits_survive(self):
        mem = {"target": "memory", "memory_id": "memory_test", "name": "暗号"}
        timeline = {"target": "timeline", "event_id": "event_test", "title": "渡口"}
        tx = self.write(("world_ledger_op", mem), ("world_ledger_op", timeline))
        self.undo(
            self.write(
                ("world_ledger_op", {**mem, "action": "archive"}),
                ("world_ledger_op", {**timeline, "action": "update", "title": "码头"}),
            )
        )
        self.db.execute(
            "UPDATE candidate_memory SET status='stale' WHERE id='memory_test'"
        )
        self.blocked(tx)
        self.assertEqual(
            self.row("SELECT title FROM app_timeline_event WHERE id='event_test'"),
            ("渡口",),
        )

    def test_settings_voice_and_charter_conflict(self):
        for section, changes, edit in (
            (
                "voice_profile",
                {"style_note": "清淡"},
                "UPDATE app_studio_voice_profile SET sample_text='手稿'",
            ),
            (
                "profile",
                {"genre": "小说"},
                "UPDATE app_project_meta SET summary='手稿'",
            ),
            (
                "charter",
                {"channel": "男频"},
                "UPDATE app_studio_wiki_note SET markdown_body='手稿' WHERE slug='__charter__'",
            ),
        ):
            with self.subTest(section=section):
                op = ("project_settings", {"section": section, "changes": changes})
                self.undo(self.write(op))
                tx = self.write(op)
                self.db.execute(edit)
                self.blocked(tx)


if __name__ == "__main__":
    unittest.main(verbosity=2)
