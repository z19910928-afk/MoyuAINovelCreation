"""用本地合成书库验证恢复后的搭档记录归属和只读保护。"""
from __future__ import annotations

from contextlib import closing
from functools import partial
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import backup_history_fixtures as history
from backend import (
    moyu_backups as backups,
    moyu_studio_ext as studio,
    moyu_studio_partner as partner,
    moyu_studio_partner_tools as tools,
    moyu_workspace as workspace,
    server,
)


class PartnerBackupHistoryTests(unittest.TestCase):
    def setUp(self):
        source = history.BackupHistoryTests()
        self.addCleanup(source.doCleanups)
        source.setUp()
        self.source, self.db = source, source.conn
        self.pid, self.bid, self.cid = source.pid, source.bid, source.cid
        studio._ensure_studio_db_ready(server, self.db)
        self.scope = (self.db, server, self.pid, self.bid)
        self.session = partner.ensure_chat_session(*self.scope)["id"]
        self.turn = "synthetic-turn"
        self.stamp = server.now()

    def persist(self, tx=""):
        partner._persist_partner_turn(
            *self.scope, self.session, self.turn, "synthetic-request", "本地合成问题", "本地合成回复",
            "", [{"tx_id": tx}] if tx else [], [], self.cid, "", "offline", self.stamp,
            tx_id=tx, execution_mode="agent" if tx else "propose",
        )

    def propose(self):
        prepared = tools.prepare_write_operation(
            *self.scope, "manage_chapter", {"action": "append_prose", "chapter_id": self.cid,
                                           "body": self.cid},
            self.cid, "chapter", self.cid, "",
        )
        self.assertTrue(prepared["ok"], prepared)
        return partner._insert_proposal_from_prepared(
            self.db, self.pid, self.bid, self.session, self.turn, prepared, self.stamp,
        )

    def restore(self):
        archive = self.source.archive()
        result = backups.transplant(self.db, archive["payload"], "independent-copy")
        self.db.commit()
        payload = backups.capture(self.db, result["project_id"])
        self.assertEqual(backups.validate_payload(self.db, payload)["status"], "compatible")
        self.copy_scope = (self.db, server, result["project_id"], result["branch_id"])
        self.target = (self.db, result["project_id"], result["branch_id"])
        return result["identity_map"]

    def test_proposal_result_points_to_the_copy_and_history_stays_read_only(self):
        self.persist()
        prop = self.propose()
        applied = partner.apply_partner_proposal(*self.scope, prop["id"])
        pending = self.propose()
        old_body = server.chapter_rows(self.db)[0]["body"]
        ids = self.restore()
        bundle = partner.list_session_partner_bundle(*self.target, ids[self.session])
        by_id = {p["id"]: p for p in bundle["proposals"]}
        saved = by_id[ids[prop["id"]]]
        for name, actual, expected in (
            ("tx", saved["tx_id"], ids[applied["tx_id"]]),
            ("result", saved["result"]["chapter_id"], ids[self.cid]),
            ("version", saved["payload"]["source_revision_id"], ids[prop["payload"]["source_revision_id"]]),
            ("literal", saved["payload"]["body"], self.cid),
        ):
            with self.subTest(field=name):
                self.assertEqual(actual, expected)
        for invoke in (
            partial(partner.rollback_partner_proposal, *self.copy_scope, ids[prop["id"]]),
            partial(partner.rollback_partner_tx, *self.copy_scope, ids[applied["tx_id"]]),
            partial(partner.apply_partner_proposal, *self.copy_scope, ids[pending["id"]]),
            partial(partner.batch_apply_partner_proposals, *self.copy_scope, [ids[pending["id"]]]),
            partial(partner.dismiss_partner_proposal, *self.target, ids[pending["id"]], self.stamp),
        ):
            with self.subTest(action=invoke.func.__name__), self.assertRaisesRegex(ValueError, "只读"):
                invoke()
        with workspace.use_scope(*workspace.resolve_scope(self.db, "independent-copy")):
            self.assertTrue(server.update_chapter(self.db, ids[self.cid], {"body": "副本新稿"}))
        self.db.commit()
        self.assertEqual(server.chapter_rows(self.db)[0]["body"], old_body)
        self.assertTrue(server.update_chapter(self.db, self.cid, {"body": "原书新稿"}))
        self.db.commit()
        with closing(server.connect()) as reopened:
            self.assertEqual(server.chapter_rows(reopened)[0]["body"], "原书新稿")
            with workspace.use_scope(*workspace.resolve_scope(reopened, "independent-copy")):
                self.assertEqual(server.chapter_rows(reopened)[0]["body"], "副本新稿")
                backup = backups.capture(reopened, "independent-copy")
                self.assertEqual(backups.validate_payload(reopened, backup)["status"], "compatible")
            self.assertFalse(reopened.execute("PRAGMA foreign_key_check").fetchall())

    def test_read_only_transaction_cannot_undo_outline_and_references_match(self):
        prepared = tools.prepare_write_operation(
            *self.scope, "manage_outline", {"target_kind": "book_master", "action": "update",
                                            "changes": {"premise": "故事从冬夜开始"}},
            self.cid, "chapter", self.cid, "",
        )
        _, before, after = tools.execute_structured_operation(
            *self.scope, prepared["kind"], prepared["payload"], self.stamp,
        )
        tx = partner._create_tx_row(self.db, self.pid, self.bid, self.session, self.turn,
                                    "agent", "合成总纲", self.stamp)
        partner._append_tx_op(self.db, tx, self.pid, self.bid, 1, prepared, before, after, self.stamp)
        self.persist(tx)
        ids = self.restore()
        bundle = partner.list_session_partner_bundle(*self.target, ids[self.session])
        turn = bundle["turn_meta"][ids[self.turn]]
        for name, current in (("turn", turn), ("tool", turn["tool_events"][0])):
            with self.subTest(reference=name):
                self.assertEqual(current["tx_id"], ids[tx])
        with self.subTest(operation="undo"), self.assertRaisesRegex(ValueError, "只读"):
            partner.rollback_partner_tx(*self.copy_scope, ids[tx])
        self.assertEqual(workspace.blueprint_row(*self.target)["blueprint"]["premise"], "故事从冬夜开始")
        # 原书的正常撤销仍然可用，且不能改动副本。
        self.assertTrue(partner.rollback_partner_tx(*self.scope, tx)["ok"])
        self.assertEqual(workspace.blueprint_row(self.db, self.pid, self.bid)["blueprint"]["premise"], "")
        self.assertEqual(workspace.blueprint_row(*self.target)["blueprint"]["premise"], "故事从冬夜开始")

    def test_old_detached_restore_rejects_mixed_batches_without_blocking_native_proposals(self):
        self.session = self.turn = ""
        first = self.propose()
        tx = partner.apply_partner_proposal(*self.scope, first["id"])["tx_id"]
        old = tools.prepare_write_operation(
            *self.scope, "manage_outline", {"target_kind": "book_master", "action": "update",
                                            "changes": {"premise": "历史提案"}},
            self.cid, "chapter", self.cid, "",
        )
        self.assertTrue(old["ok"])
        pending = partner._insert_proposal_from_prepared(
            self.db, self.pid, self.bid, "", "", old, self.stamp,
        )["id"]
        ids = self.restore()
        # 旧版本移植会改写编号，但不为缺会话的记录添加只读状态前缀。
        for table, key, state in (("app_studio_partner_proposal", pending, "pending"),
                                  ("app_studio_partner_proposal", first["id"], "applied"),
                                  ("app_studio_partner_tx", tx, "committed")):
            self.assertRegex(ids[key], rf"^{table}_[0-9a-f]{{32}}$")
            changed = self.db.execute(
                f"UPDATE {table} SET status=? WHERE id=? AND status=? AND session_id=''",
                (state, ids[key], "restored_" + state),
            )
            self.assertEqual(changed.rowcount, 1)
        original = server.state_from_db(self.db)
        with workspace.use_scope(*workspace.resolve_scope(self.db, "independent-copy")):
            cid = ids[self.cid]
            native = []
            for name, args in (
                ("manage_chapter", {"action": "append_prose", "chapter_id": cid, "body": "新增文字"}),
                ("manage_outline", {"target_kind": "book_master", "action": "update",
                                    "changes": {"premise": "正常新提案"}}),
            ):
                item = tools.prepare_write_operation(*self.copy_scope, name, args, cid, "chapter", cid, "")
                self.assertTrue(item["ok"])
                native.append(partner._insert_proposal_from_prepared(*self.target, "", "", item, self.stamp)["id"])
            self.db.commit()
            before = tuple(self.db.iterdump())
            for invoke in (
                partial(partner.apply_partner_proposal, *self.copy_scope, ids[pending]),
                partial(partner.dismiss_partner_proposal, *self.target, ids[pending], self.stamp),
                partial(partner.rollback_partner_proposal, *self.copy_scope, ids[first["id"]]),
                partial(partner.rollback_partner_tx, *self.copy_scope, ids[tx]),
                partial(partner.batch_apply_partner_proposals, *self.copy_scope, [native[0], ids[pending]]),
                partial(partner.batch_apply_partner_proposals, *self.copy_scope, [ids[pending], native[0]]),
            ):
                with self.subTest(operation=invoke.func.__name__):
                    with self.assertRaisesRegex(ValueError, "只读"):
                        invoke()
                    self.assertEqual(tuple(self.db.iterdump()), before)
            self.db.commit()
            applied = partner.batch_apply_partner_proposals(*self.copy_scope, native)
            self.assertEqual(applied["applied_count"], 2)
            self.assertEqual(workspace.blueprint_row(*self.target)["blueprint"]["premise"], "正常新提案")
            self.assertTrue(partner.rollback_partner_tx(*self.copy_scope, applied["tx_id"])["ok"])
            self.assertEqual(workspace.blueprint_row(*self.target)["blueprint"]["premise"], "")
        self.assertEqual(server.state_from_db(self.db), original)

    def test_orphaned_legacy_proposal_kept_but_cannot_write(self):
        self.session = self.turn = ""
        prop = self.propose()
        ids = self.restore()
        with self.assertRaisesRegex(ValueError, "只读"):
            partner.apply_partner_proposal(*self.copy_scope, ids[prop["id"]])


if __name__ == "__main__":
    unittest.main()
