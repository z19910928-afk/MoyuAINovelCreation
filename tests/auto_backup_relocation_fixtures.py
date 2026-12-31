"""自动备份源库搬迁、同路径换库与轮换保护。仅使用临时的合成数据。"""
from __future__ import annotations

import json
import os
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend import moyu_auto_backup as auto


class BackupRelocationTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-relocate-")))
        self.copies = self.home / "copies"
        self.live = self.home / "live"
        self.live.mkdir()
        self.a = self.live / "甲稿.sqlite3"
        self.moved = self.home / "搬走" / "甲稿.sqlite3"
        self.write(self.a, ["甲"])

    def write(self, path, rows):
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as conn, conn:
            conn.execute("CREATE TABLE IF NOT EXISTS story(body TEXT)")
            conn.executemany("INSERT INTO story VALUES (?)", [(row,) for row in rows])

    def append(self, path, body):
        with closing(sqlite3.connect(path)) as conn, conn:
            conn.execute("INSERT INTO story VALUES (?)", (body,))

    def read(self, path):
        path = Path(path)
        self.assertTrue(path.is_file(), f"副本丢失 {path.name}")
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
            self.assertEqual(conn.execute("PRAGMA quick_check").fetchone()[0], "ok")
            return [row[0] for row in conn.execute("SELECT body FROM story ORDER BY rowid")]

    def state(self):
        return json.loads((self.copies / auto.STATE_FILENAME).read_text(encoding="utf-8"))

    def relocate_a(self, rows):
        self.moved.parent.mkdir(parents=True, exist_ok=True)
        os.replace(self.a, self.moved)
        self.write(self.a, rows)

    def test_same_content_b_at_old_path_gets_first_backup_at_default_interval(self):
        a_copy = Path(auto.run_once(self.a, self.copies, max_keep=1)["path"])
        self.assertEqual(self.read(a_copy), ["甲"])
        self.relocate_a(["甲"])
        b_result = auto.run_once(self.a, self.copies, max_keep=1)
        self.assertEqual(b_result["status"], "created", b_result)
        self.assertNotEqual(b_result["filename"], a_copy.name)
        self.assertEqual(self.read(b_result["path"]), ["甲"])
        self.assertEqual(auto.run_once(self.a, self.copies, max_keep=1)["reason"], "interval")
        self.assertEqual(self.read(a_copy), ["甲"])

    def test_different_content_b_at_old_path_gets_first_backup_at_default_interval(self):
        a_copy = Path(auto.run_once(self.a, self.copies, max_keep=1)["path"])
        self.assertEqual(self.read(a_copy), ["甲"])
        self.relocate_a(["乙"])
        b_result = auto.run_once(self.a, self.copies, max_keep=1)
        self.assertEqual(b_result["status"], "created", b_result)
        self.assertEqual(self.read(b_result["path"]), ["乙"])
        self.assertEqual(self.read(a_copy), ["甲"])

    def test_forced_rotation_keeps_moved_library_copy(self):
        a_copy = Path(auto.run_once(self.a, self.copies, max_keep=1)["path"])
        a_owner = auto._source_key(self.a)
        self.relocate_a(["乙"])
        b_owner = auto._source_key(self.a)
        self.assertNotEqual(a_owner, b_owner)
        auto.run_once(self.a, self.copies, max_keep=1)
        for index in range(3):
            self.append(self.a, f"乙续写{index}")
            result = auto.run_once(self.a, self.copies, max_keep=1, force=True)
            self.assertEqual(result["status"], "created", result)
            self.assertEqual(
                [item.name for item in self.copies.glob(f"moyu-auto-{b_owner}-*.sqlite3")],
                [result["filename"]],
            )
            self.assertEqual(self.read(a_copy), ["甲"])

    def test_normal_same_library_changes_keep_interval_dedup_and_rotation(self):
        first = auto.run_once(self.a, self.copies, max_keep=2)
        self.assertEqual(first["status"], "created", first)
        self.assertEqual(auto.run_once(self.a, self.copies, max_keep=2)["reason"], "interval")
        self.assertEqual(
            auto.run_once(self.a, self.copies, max_keep=2, min_interval_seconds=0)["reason"],
            "unchanged",
        )
        self.append(self.a, "第二稿")
        self.assertEqual(auto.run_once(self.a, self.copies, max_keep=2)["reason"], "interval")
        second = auto.run_once(self.a, self.copies, max_keep=2, min_interval_seconds=0)
        self.assertEqual(second["status"], "created", second)
        self.assertEqual(self.read(second["path"]), ["甲", "第二稿"])
        self.assertEqual(self.read(first["path"]), ["甲"])
        self.append(self.a, "第三稿")
        third = auto.run_once(self.a, self.copies, max_keep=2, min_interval_seconds=0)
        self.assertEqual(third["pruned"], [first["filename"]])
        self.assertEqual(self.read(second["path"]), ["甲", "第二稿"])
        self.assertEqual(self.read(third["path"]), ["甲", "第二稿", "第三稿"])
        self.assertEqual(len(list(self.copies.glob("*.sqlite3"))), 2)

    def test_rotation_keeps_unregistered_same_prefix_manual_and_old_state(self):
        a_result = auto.run_once(self.a, self.copies, max_keep=1)
        a_copy = Path(a_result["path"])
        a_owner = auto._source_key(self.a)
        a_state = self.state()["sources"][a_owner]
        self.relocate_a(["乙"])
        b_result = auto.run_once(self.a, self.copies, max_keep=1)
        b_owner = auto._source_key(self.a)
        self.assertIn(a_owner, self.state()["sources"])
        self.assertEqual(self.state()["sources"][a_owner], a_state)
        unregistered = self.copies / f"moyu-auto-{b_owner}-20000101-000000-000000-00.sqlite3"
        self.write(unregistered, ["同前缀未登记"])
        manual = self.copies / "moyu-auto-2022-作者另存.sqlite3"
        self.write(manual, ["手工另存"])
        self.append(self.a, "乙第二稿")
        rotated = auto.run_once(self.a, self.copies, max_keep=1, force=True)
        self.assertEqual(rotated["status"], "created", rotated)
        self.assertEqual(self.read(a_copy), ["甲"])
        self.assertEqual(self.read(unregistered), ["同前缀未登记"])
        self.assertEqual(self.read(manual), ["手工另存"])
        self.assertEqual(self.read(rotated["path"]), ["乙", "乙第二稿"])
        self.assertEqual(self.state()["sources"][a_owner], a_state)
        self.assertEqual(self.state()["last_file"], rotated["filename"])
        self.assertNotEqual(b_result["filename"], a_copy.name)

    def test_missing_state_keeps_unregistered_copy(self):
        first = auto.run_once(self.a, self.copies, max_keep=1)
        (self.copies / auto.STATE_FILENAME).unlink()
        self.append(self.a, "第二稿")
        second = auto.run_once(self.a, self.copies, max_keep=1, force=True)
        self.assertEqual(second["status"], "created", second)
        self.assertEqual(self.read(first["path"]), ["甲"])
        self.assertEqual(self.read(second["path"]), ["甲", "第二稿"])

    def test_source_replaced_during_snapshot_is_rejected(self):
        first = Path(auto.run_once(self.a, self.copies, max_keep=1)["path"])
        state_path = self.copies / auto.STATE_FILENAME
        state_before = state_path.read_bytes()
        replacement = self.home / "replacement.sqlite3"
        self.write(replacement, ["乙"])
        displaced = self.home / "displaced.sqlite3"
        real_snapshot = auto._online_snapshot

        def swap_during_snapshot(source, target):
            os.replace(source, displaced)
            os.replace(replacement, source)
            real_snapshot(source, target)

        with patch.object(auto, "_online_snapshot", swap_during_snapshot):
            with self.assertRaisesRegex(RuntimeError, "SOURCE_CHANGED"):
                auto.run_once(self.a, self.copies, max_keep=1, force=True)
        self.assertEqual(self.read(first), ["甲"])
        self.assertEqual(state_path.read_bytes(), state_before)
        self.assertEqual(list(self.copies.glob("moyu-auto-*.sqlite3")), [first])
        self.assertEqual(list(self.copies.glob("*.tmp")), [])
        self.assertEqual(self.read(displaced), ["甲"])
        self.assertEqual(self.read(self.a), ["乙"])

    def test_save_failure_keeps_hijacked_new_and_companions(self):
        first = auto.run_once(self.a, self.copies, max_keep=1, force=True)
        first_path = Path(first["path"])
        first_bytes = first_path.read_bytes()
        copies = Path(self.copies)
        new_bytes = b"replacement snapshot"
        wal_bytes = b"replacement wal"
        shm_bytes = b"replacement shm"
        new_path = None

        def fail_write(state_path, payload):
            nonlocal new_path
            current = copies / payload["last_file"]
            new_path = current
            moved = current.with_name(current.name + ".moved")
            os.replace(current, moved)
            current.write_bytes(new_bytes)
            Path(str(current) + "-wal").write_bytes(wal_bytes)
            Path(str(current) + "-shm").write_bytes(shm_bytes)
            raise OSError("state write interrupted")

        with patch.object(auto, "_write_state", side_effect=fail_write):
            with self.assertRaises(OSError):
                auto.run_once(self.a, self.copies, max_keep=1, force=True)

        self.assertIsInstance(new_path, Path)
        self.assertEqual(new_path.read_bytes(), new_bytes)
        self.assertEqual(Path(str(new_path) + "-wal").read_bytes(), wal_bytes)
        self.assertEqual(Path(str(new_path) + "-shm").read_bytes(), shm_bytes)
        self.assertEqual(first_path.read_bytes(), first_bytes)
        self.assertEqual(self.state().get("last_file"), first["filename"])
        second = auto.run_once(self.a, self.copies, max_keep=1, force=True)
        self.assertEqual(len(second["pruned"]), 1)
        pruned_path = Path(second["pruned"][0])
        if not pruned_path.is_absolute() and pruned_path.parent == Path("."):
            pruned_path = copies / pruned_path
        self.assertEqual(pruned_path, first_path)
        self.assertFalse(first_path.exists())
        self.assertTrue(new_path.exists())
        self.assertEqual(new_path.read_bytes(), new_bytes)
        self.assertEqual(Path(str(new_path) + "-wal").read_bytes(), wal_bytes)
        self.assertEqual(Path(str(new_path) + "-shm").read_bytes(), shm_bytes)
        moved_path = new_path.with_name(new_path.name + ".moved")
        self.assertTrue(moved_path.exists())
        self.assertEqual(moved_path.read_bytes(), first_bytes)

    def test_save_failure_after_real_write_keeps_both(self):
        first = auto.run_once(self.a, self.copies, max_keep=1, force=True)
        first_path = Path(first["path"])
        copies = Path(self.copies)
        real_write = auto._write_state
        written = []

        def write_then_fail(state_path, payload):
            real_write(state_path, payload)
            written.append(payload["last_file"])
            raise OSError("after state write")

        with patch.object(auto, "_write_state", side_effect=write_then_fail):
            with self.assertRaises(OSError):
                auto.run_once(self.a, self.copies, max_keep=1, force=True)

        self.assertEqual(len(written), 1)
        new_path = copies / written[0]
        self.assertTrue(new_path.exists())
        self.assertTrue(first_path.exists())
        self.assertEqual(self.state().get("last_file"), written[0])

    def test_rotation_skips_replaced_registered_old(self):
        first = auto.run_once(self.a, self.copies, max_keep=1, force=True)
        first_path = Path(first["path"])
        first_bytes = first_path.read_bytes()
        first_ino = first_path.stat().st_ino
        real_write = auto._write_state

        def replace_after_write(state_path, payload):
            real_write(state_path, payload)
            replacement = first_path.with_name(first_path.name + ".copy")
            replacement.write_bytes(first_bytes)
            os.replace(replacement, first_path)

        with patch.object(auto, "_write_state", side_effect=replace_after_write):
            second = auto.run_once(self.a, self.copies, max_keep=1, force=True)

        self.assertTrue(first_path.exists())
        self.assertNotEqual(first_path.stat().st_ino, first_ino)
        self.assertEqual(first_path.read_bytes(), first_bytes)
        self.assertTrue(Path(second["path"]).exists())
        self.assertEqual(second.get("pruned"), [])

    def test_forced_backup_failure_moves_real_first_copy(self):
        first = auto.run_once(self.a, self.copies, max_keep=1, force=True)
        first_path = Path(first["path"])
        first_bytes = first_path.read_bytes()
        first_stat = first_path.stat()
        first_id = (first_stat.st_dev, first_stat.st_ino)
        copies = Path(self.copies)
        moved_path = first_path.with_name(first_path.name + ".old-moved-unique")
        self.assertFalse(moved_path.exists())
        seen = []
        observed = []

        def fail_at_write(state_path, payload):
            nonlocal moved_path
            seen.append(payload["last_file"])
            if len(seen) > 1:
                raise OSError("forced backup interrupted at state write")
            self.assertEqual(len(seen), 1)
            before = Path(state_path).read_bytes()
            current = copies / payload["last_file"]
            self.assertTrue(current.exists())
            current_before = current.read_bytes()
            current_stat = current.stat()
            current_id = (current_stat.st_dev, current_stat.st_ino)
            observed.append((Path(state_path), before, current_before, current_id))
            self.assertFalse(moved_path.exists())
            first_before_id = (first_path.stat().st_dev, first_path.stat().st_ino)
            self.assertEqual(first_before_id, first_id)
            os.rename(first_path, moved_path)
            self.assertFalse(first_path.exists())
            self.assertTrue(moved_path.exists())
            moved_after_stat = moved_path.stat()
            self.assertEqual((moved_after_stat.st_dev, moved_after_stat.st_ino), first_id)
            current_after_stat = current.stat()
            self.assertEqual((current_after_stat.st_dev, current_after_stat.st_ino), current_id)
            self.assertEqual(current.read_bytes(), current_before)
            self.assertEqual(moved_path.read_bytes(), first_bytes)
            self.assertEqual(Path(state_path).read_bytes(), before)
            raise OSError("forced backup interrupted at state write")

        with patch.object(auto, "_write_state", side_effect=fail_at_write):
            with self.assertRaises(OSError) as caught:
                auto.run_once(self.a, self.copies, max_keep=1, force=True)

        self.assertEqual(str(caught.exception), "forced backup interrupted at state write")
        self.assertEqual(len(seen), 1)
        self.assertFalse(first_path.exists())
        moved_stat = moved_path.stat()
        self.assertEqual((moved_stat.st_dev, moved_stat.st_ino), first_id)
        self.assertEqual(moved_path.read_bytes(), first_bytes)
        self.assertEqual(len(observed), 1)
        registered_path, registered_before, current_before, current_id = observed[0]
        current = copies / seen[0]
        self.assertTrue(current.exists())
        self.assertEqual(current.read_bytes(), current_before)
        current_stat = current.stat()
        self.assertEqual((current_stat.st_dev, current_stat.st_ino), current_id)
        self.assertEqual(registered_path.read_bytes(), registered_before)
        state = self.state()
        self.assertIn("last_file", state)
        self.assertEqual(state["last_file"], first["filename"])
    def test_rotate_read_removes_newest_keeps_old_and_empty_pruned(self):
        first = auto.run_once(self.a, self.copies, max_keep=1, force=True)
        first_path = Path(first["path"])
        first_bytes = first_path.read_bytes()
        copies = Path(self.copies)
        real_write = auto._write_state
        real_sha = auto._file_sha256
        written = []
        triggered = []
        removed_path = None
        removed_target = None
        removed_identity_before = None
        newest_bytes_before_move = None

        def write_then_note(state_path, payload):
            real_write(state_path, payload)
            written.append(payload["last_file"])

        def remove_newest_on_first_digest(path):
            nonlocal removed_path, removed_target, removed_identity_before
            nonlocal newest_bytes_before_move
            digest = real_sha(path)
            if (
                len(written) == 1
                and Path(path) == first_path
                and not triggered
            ):
                target = copies / written[0]
                removed_path = target
                assert target.exists(), "newest file should exist before being moved"
                st_before = os.stat(target)
                removed_identity_before = (st_before.st_dev, st_before.st_ino)
                newest_bytes_before_move = target.read_bytes()
                removed_target = target.with_name(target.name + ".removed-on-read")
                self.assertFalse(removed_target.exists())
                os.rename(target, removed_target)
                triggered.append(True)
            return digest

        removed_path = None
        with patch.object(auto, "_write_state", side_effect=write_then_note):
            with patch.object(auto, "_file_sha256", side_effect=remove_newest_on_first_digest):
                result = auto.run_once(self.a, self.copies, max_keep=1, force=True)

        self.assertEqual(len(written), 1)
        self.assertEqual(len(triggered), 1)
        self.assertTrue(triggered, "digest hook for first_path was not triggered")
        self.assertIsNotNone(removed_path)
        self.assertIsNotNone(removed_target)
        self.assertFalse(removed_path.exists())
        self.assertTrue(removed_target.exists())
        st_after = os.stat(removed_target)
        self.assertEqual((st_after.st_dev, st_after.st_ino), removed_identity_before)
        self.assertTrue(first_path.exists())
        self.assertEqual(first_path.read_bytes(), first_bytes)
        self.assertEqual(removed_target.read_bytes(), newest_bytes_before_move)
        self.assertIn("pruned", result)
        self.assertIsInstance(result["pruned"], list)
        self.assertEqual(result["pruned"], [])
        self.assertTrue(first_path.exists())
        self.assertEqual(first_path.read_bytes(), first_bytes)
        entries = list(copies.iterdir())
        self.assertIn(first_path, entries)
        self.assertIn(removed_target, entries)
        self.assertGreaterEqual(len(entries), 3)
        state = self.state()
        self.assertIn("last_file", state)
        self.assertEqual(state["last_file"], written[0])
if __name__ == "__main__":
    unittest.main()
