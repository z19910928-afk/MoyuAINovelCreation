"""自动备份同目录多书库隔离。仅使用临时的合成数据。"""
from __future__ import annotations

import json
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend import moyu_auto_backup as auto


class BackupOwnershipTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-owners-")))
        self.a = self.home / "甲稿.db"
        self.b = self.home / "乙稿.db"
        self.write(self.a, "甲")
        self.write(self.b, "乙")

    def write(self, path, body):
        path.parent.mkdir(exist_ok=True)
        with closing(sqlite3.connect(path)) as conn, conn:
            conn.execute("CREATE TABLE IF NOT EXISTS story(body TEXT)")
            conn.execute("INSERT INTO story VALUES (?)", (body,))

    def read(self, path):
        self.assertTrue(path.is_file(), f"备份丢失 {path.name}")
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
            self.assertEqual(conn.execute("PRAGMA quick_check").fetchone()[0], "ok")
            return [row[0] for row in conn.execute("SELECT body FROM story ORDER BY rowid")]

    def test_interval_and_unchanged_are_per_database(self):
        first = auto.run_once(self.a)
        second = auto.run_once(self.b)
        self.assertEqual(second["status"], "created", second)
        self.assertEqual(self.read(Path(first["path"])), ["甲"])
        self.assertEqual(self.read(Path(second["path"])), ["乙"])
        for path in (self.a, self.b):
            self.assertEqual(auto.run_once(path)["reason"], "interval")
            self.assertEqual(auto.run_once(path, min_interval_seconds=0)["reason"], "unchanged")

    def test_forced_rotation_keeps_other_library_and_prunes_own(self):
        first = Path(auto.run_once(self.a, max_keep=1)["path"])
        other = Path(auto.run_once(self.b, max_keep=1, force=True)["path"])
        self.assertEqual(self.read(first), ["甲"])
        self.write(self.a, "第二稿")
        updated = auto.run_once(self.a, max_keep=1, force=True)
        self.assertEqual(updated["pruned"], [first.name])
        self.assertEqual(self.read(other), ["乙"])
        self.assertEqual(self.read(Path(updated["path"])), ["甲", "第二稿"])

    def test_shared_destination_same_basename_same_contents(self):
        sources = [self.home / folder / "moyu.sqlite3" for folder in ("甲", "乙")]
        for source in sources:
            self.write(source, "同一份开头")
        copies = self.home / "copies"
        one, two = [auto.run_once(src, copies, max_keep=1, min_interval_seconds=0)
                    for src in sources]
        self.assertEqual(two["status"], "created", two)
        self.assertNotEqual(one["filename"], two["filename"])
        for result in (one, two):
            self.assertEqual(self.read(Path(result["path"])), ["同一份开头"])

    def test_old_unscoped_state_is_not_proof_of_ownership(self):
        first = auto.run_once(self.a)
        directory = Path(first["path"]).parent
        legacy = directory / "moyu-auto-20260101-121212-000000-00.sqlite3"
        Path(first["path"]).rename(legacy)
        state = directory / auto.STATE_FILENAME
        old = json.loads(state.read_text(encoding="utf-8"))
        old = {key: old[key] for key in ("last_backup_ts", "last_sha256", "last_backup_at")}
        old["last_file"] = legacy.name
        state.write_text(json.dumps(old), encoding="utf-8")
        second = auto.run_once(self.b, max_keep=1)
        self.assertEqual(second["status"], "created", second)
        self.assertEqual(self.read(legacy), ["甲"])
        self.assertEqual(self.read(Path(second["path"])), ["乙"])


if __name__ == "__main__":
    unittest.main()
