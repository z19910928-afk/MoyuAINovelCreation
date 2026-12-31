"""Offline complete-backup regressions using disposable books and synthetic text."""
from __future__ import annotations

import base64
import copy
from contextlib import closing
from pathlib import Path
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend import moyu_backups as backups  # noqa: E402
from backend import moyu_studio_ext as studio  # noqa: E402
from backend import moyu_workspace as workspace  # noqa: E402
from backend import server  # noqa: E402


class BackupHistoryTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-history-")))
        self.database = self.directory / "book.sqlite"
        self.pid, self.bid, self.actor = "history-test", "first", "author"
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(self.directory), "MOYU_DB": str(self.database),
            "MOYU_CREDENTIALS_DIR": str(self.directory / "keys"),
            "MOYU_BACKUP_DIR": str(self.directory / "backups"), "MOYU_AUTO_BACKUP": "0",
        }))
        self.enterContext(patch.object(server, "DB_PATH", self.database))
        self.enterContext(workspace.use_scope(self.pid, self.bid, self.actor))
        with patch.object(server, "now", return_value="2030-01-01T12:00:00+00:00"):
            server.init_db()
        self.conn = self.enterContext(closing(server.connect()))
        self.cid = server.chapter_rows(self.conn)[0]["id"]

    def capture(self):
        return backups.capture(self.conn, self.pid)

    def archive(self, source_branch=None):
        self.conn.commit()
        folder = self.directory / "backups"
        manifest = backups.create(self.conn, self.database, folder, self.pid,
                                  source_branch or self.bid, server.now())
        self.conn.commit()
        return backups.read(folder / (manifest["id"] + ".zip"), self.pid)

    def history(self):
        for body, stamp in (("第一稿", "2030-01-01T12:02:00+00:00"),
                            ("修改稿", "2030-01-01T12:01:00+00:00")):
            with patch.object(server, "now", return_value=stamp):
                server.update_chapter(self.conn, self.cid, {"body": body})
        self.conn.commit()

    def test_clock_change_keeps_insertion_order_with_and_without_studio(self):
        self.history()
        for ready in [False, True]:
            with self.subTest(studio=ready):
                if ready:
                    studio._ensure_studio_db_ready(server, self.conn)
                archive = self.archive()
                revisions = archive["payload"]["tables"]["document_revision"]
                self.assertEqual([base64.b64decode(row["canonical_text"]["$blob"]).decode()
                                  for row in revisions[-2:]], ["第一稿", "修改稿"])
                self.assertEqual(revisions[-1]["parent_id"], revisions[-2]["id"])

    def test_old_archive_with_interleaved_edits_and_revert_uses_parent_order(self):
        self.history()
        other = server.create_chapter(self.conn, {"title": "另一章", "body": "一"})
        server.update_chapter(self.conn, self.cid, {"body": "第一稿"})
        server.update_chapter(self.conn, other, {"body": "二"})
        payload = self.capture()
        rows = payload["tables"]["document_revision"]
        # A restore is also a new child, even if the text equals a previous revision.
        rows[-2]["operation"] = "restore"
        correct_ids = [row["id"] for row in rows]
        rows[1], rows[4] = rows[4], rows[1]
        rows[3], rows[5] = rows[5], rows[3]
        before = copy.deepcopy(payload)
        copy_result = backups.transplant(self.conn, payload, "from-old")
        mapping = copy_result["identity_map"]
        self.assertEqual(payload, before)
        saved = self.conn.execute("SELECT id FROM document_revision WHERE branch_id=? ORDER BY rowid",
                                  (mapping[self.bid],)).fetchall()
        self.assertEqual([row[0] for row in saved], [mapping[rid] for rid in correct_ids])
        with workspace.use_scope(*workspace.resolve_scope(self.conn, "from-old")):
            self.assertEqual([c["body"] for c in server.chapter_rows(self.conn)], ["第一稿", "二"])
        self.assertFalse(self.conn.execute("PRAGMA foreign_key_check").fetchall())

    def test_unresolved_chains_do_not_create_a_copy_or_register_a_backup(self):
        self.history()
        for shape in ("fork", "cycle", "orphan", "two_roots", "stale_head", "no_revision"):
            with self.subTest(shape=shape):
                payload = self.capture()
                rows = payload["tables"]["document_revision"]
                if shape == "fork":
                    rows[2]["parent_id"] = rows[0]["id"]
                elif shape == "cycle":
                    rows[0]["parent_id"] = rows[1]["id"]
                elif shape == "orphan":
                    rows[1]["parent_id"] = "missing"
                elif shape == "two_roots":
                    rows[1]["parent_id"] = None
                elif shape == "stale_head":
                    payload["tables"]["branch"][0]["head_revision"] = rows[1]["id"]
                else:
                    rows.clear()
                with self.assertRaisesRegex(ValueError, "无法确定末版"):
                    backups.transplant(self.conn, payload, "never-created")
                self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM project").fetchone()[0], 1)
        # A broken book must not earn a verified ZIP or remove a valid older one.
        good = self.archive()["manifest"]["id"]
        self.conn.execute("UPDATE branch SET head_revision=? WHERE id=?",
                          (self.capture()["tables"]["document_revision"][0]["id"], self.bid))
        with self.assertRaisesRegex(ValueError, "无法确定末版"):
            self.archive()
        self.assertEqual([p.stem for p in (self.directory / "backups").glob("*.zip")], [good])
        self.assertEqual([r[0] for r in self.conn.execute("SELECT id FROM app_backup_artifact")], [good])

    def test_selected_branch_survives_and_other_branches_remain_linked(self):
        self.history()
        head = server.chapter_rows(self.conn)[0]["revision_id"]
        for branch in ("second", "third"):
            with workspace.use_scope(self.pid, branch, self.actor):
                server.ensure_seed(self.conn)
                server.update_chapter(self.conn, server.chapter_rows(self.conn)[0]["id"], {"body": branch})
            self.conn.execute("UPDATE branch SET parent_id=?,merge_base_revision=? WHERE id=?",
                              (self.bid, head, branch))
        archive = self.archive("third")
        payload = archive["payload"]
        result = backups.transplant(self.conn, payload, "branch-copy",
                                    source_branch=archive["manifest"]["branch_id"])
        mapping = result["identity_map"]
        scope = workspace.resolve_scope(self.conn, "branch-copy")
        self.assertEqual(scope[1], mapping["third"])
        with workspace.use_scope(*scope):
            self.assertEqual(server.chapter_rows(self.conn)[0]["body"], "third")
        branches = self.conn.execute("SELECT id,parent_id,merge_base_revision FROM branch "
                                     "WHERE project_id='branch-copy' ORDER BY rowid").fetchall()
        self.assertEqual([r[0] for r in branches], [mapping[x] for x in ("third", self.bid, "second")])
        self.assertEqual(tuple(branches[0])[1:], (mapping[self.bid], mapping[head]))
        self.assertEqual([x["id"] for x in payload["tables"]["branch"]], [self.bid, "second", "third"])
        for status in ("archived", "merged"):
            with self.subTest(status=status):
                payload["tables"]["branch"][-1]["status"] = status
                with self.assertRaisesRegex(ValueError, "活动分支"):
                    backups.validate_payload(self.conn, payload, manifest=archive["manifest"])
                with self.assertRaisesRegex(ValueError, "活动分支"):
                    backups.transplant(self.conn, payload, "no-fallback", source_branch="third")

    def test_historical_actor_is_scoped_never_borrowed_and_external_checks_remain(self):
        with workspace.use_scope(self.pid, self.bid, "legacy-writer"):
            server.update_chapter(self.conn, self.cid, {"body": "历史正文"})
        # A separate project owns an unrelated author with the same old code.
        with workspace.use_scope("different-book", "different-branch", "legacy-writer"):
            server.ensure_seed(self.conn)
        self.conn.execute("UPDATE actor SET name='另一项目的作者' WHERE id='legacy-writer'")
        payload = self.archive()["payload"]
        historical = [r for r in payload["tables"]["actor"] if r["id"] == "legacy-writer"]
        self.assertEqual(len(historical), 1)
        self.assertEqual((historical[0]["project_id"], historical[0]["kind"]), (self.pid, "legacy"))
        self.assertNotIn("另一项目的作者", str(payload))
        original = self.conn.execute("SELECT project_id,name FROM actor WHERE id='legacy-writer'").fetchone()
        self.assertEqual(tuple(original), ("different-book", "另一项目的作者"))
        result = backups.transplant(self.conn, payload, "legacy-copy")
        mapping = result["identity_map"]
        self.assertEqual(workspace.resolve_scope(self.conn, "legacy-copy")[2], mapping[self.actor])
        self.assertEqual(self.conn.execute("SELECT actor_id FROM document_revision WHERE document_node_id=? "
                                           "ORDER BY rowid DESC LIMIT 1", (mapping[self.cid],)).fetchone()[0],
                         mapping["legacy-writer"])
        payload["tables"]["actor"].remove(historical[0])
        with self.assertRaisesRegex(ValueError, "缺少原记录"):
            backups.transplant(self.conn, payload, "missing-actor")

    def test_three_million_characters_and_all_studio_tables_to_fresh_library(self):
        studio._ensure_studio_db_ready(server, self.conn)
        for table in sorted(backups.STUDIO_TABLES):
            fields = {r[1] for r in self.conn.execute(f'PRAGMA table_info("{table}")')}
            values = {"id": table + "_item", "project_id": self.pid, "branch_id": self.bid,
                      "volume_id": "volume-one", "plan_id": "plan-one", "chapter_id": self.cid,
                      "stage_id": "app_studio_volume_stage_item", "title": "笔记",
                      "tx_id": "app_studio_partner_tx_item"}
            selected = {k: v for k, v in values.items() if k in fields}
            self.conn.execute(f'INSERT INTO "{table}" ({",".join(selected)}) '
                              f'VALUES ({",".join("?" for _ in selected)})', list(selected.values()))
        bodies = [f"{i:04d}" + "云过青山" * 999 for i in range(750)]
        server.update_chapter(self.conn, self.cid, {"body": bodies[0]})
        for i, text in enumerate(bodies[1:], 2):
            server.create_chapter(self.conn, {"title": str(i), "body": text})
        archive = self.archive()
        with patch.object(server, "DB_PATH", self.directory / "fresh.sqlite"):
            server.init_db()
            with closing(server.connect()) as dest, dest:
                self.assertFalse(set(backups.tables(dest)) & backups.STUDIO_TABLES)
                restored = backups.transplant(dest, archive["payload"], "large-copy",
                                              source_branch=archive["manifest"]["branch_id"])
                with workspace.use_scope(*workspace.resolve_scope(dest, "large-copy")):
                    self.assertEqual([r["body"] for r in server.chapter_rows(dest)], bodies)
                self.assertEqual(sum(map(len, bodies)), 3_000_000)
                self.assertEqual(restored["row_counts"]["document_revision"], 751)
                for table in backups.STUDIO_TABLES:
                    self.assertEqual(dest.execute(f'SELECT COUNT(*) FROM "{table}" '
                                                  "WHERE project_id='large-copy'").fetchone()[0], 1, table)
                self.assertFalse(dest.execute("PRAGMA foreign_key_check").fetchall())


if __name__ == "__main__":
    unittest.main(verbosity=2)
