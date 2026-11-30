"""Unit fixtures for rolling local SQLite online auto-backups."""

from __future__ import annotations

import os
import sqlite3
import stat
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend import moyu_auto_backup as auto_backup  # noqa: E402


def _make_sample_db(path: Path, value: str) -> None:
    conn = sqlite3.connect(str(path))
    try:
        conn.execute("CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, body TEXT NOT NULL)")
        conn.execute("INSERT INTO notes(body) VALUES (?)", (value,))
        conn.commit()
    finally:
        conn.close()


class AutoBackupTests(unittest.TestCase):
    def test_missing_database_is_skipped_without_error(self) -> None:
        with tempfile.TemporaryDirectory(prefix="moyu-auto-backup-missing-") as temp:
            missing = Path(temp) / "nonexistent.sqlite3"
            result = auto_backup.run_once(missing, force=True)
            self.assertEqual(result["status"], "skipped")
            self.assertEqual(result["reason"], "missing")

    def test_creates_verified_snapshot_and_skips_when_unchanged(self) -> None:
        with tempfile.TemporaryDirectory(prefix="moyu-auto-backup-basic-") as temp:
            db = Path(temp) / "moyu.sqlite3"
            backup_dir = Path(temp) / "auto-backups"
            _make_sample_db(db, "第一章 雨夜敲门")

            first = auto_backup.run_once(db, backup_dir, max_keep=5, min_interval_seconds=0)
            self.assertEqual(first["status"], "created")
            snapshot = Path(first["path"])
            self.assertTrue(snapshot.is_file())

            conn = sqlite3.connect(str(snapshot))
            try:
                self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
                rows = [row[0] for row in conn.execute("SELECT body FROM notes").fetchall()]
                self.assertEqual(rows, ["第一章 雨夜敲门"])
            finally:
                conn.close()

            if os.name == "posix":
                self.assertEqual(stat.S_IMODE(backup_dir.stat().st_mode), 0o700)
                self.assertEqual(stat.S_IMODE(snapshot.stat().st_mode), 0o600)

            second = auto_backup.run_once(db, backup_dir, max_keep=5, min_interval_seconds=0)
            self.assertEqual(second["status"], "skipped")
            self.assertEqual(second["reason"], "unchanged")

            interval_skip = auto_backup.run_once(db, backup_dir, max_keep=5, min_interval_seconds=3600)
            self.assertEqual(interval_skip["status"], "skipped")
            self.assertEqual(interval_skip["reason"], "interval")

    def test_rotates_snapshots_keeping_newest_count(self) -> None:
        with tempfile.TemporaryDirectory(prefix="moyu-auto-backup-rotate-") as temp:
            db = Path(temp) / "moyu.sqlite3"
            backup_dir = Path(temp) / "auto-backups"
            created_names: list[str] = []
            for index in range(5):
                _make_sample_db(db, f"第{index + 1}章 正文变更")
                result = auto_backup.run_once(db, backup_dir, max_keep=3, min_interval_seconds=0)
                self.assertEqual(result["status"], "created")
                created_names.append(result["filename"])

            remaining = sorted(
                item.name
                for item in backup_dir.iterdir()
                if item.name.startswith(auto_backup.SNAPSHOT_PREFIX)
                and item.name.endswith(auto_backup.SNAPSHOT_SUFFIX)
            )
            self.assertEqual(len(remaining), 3)
            self.assertEqual(remaining, sorted(created_names[-3:]))

    def test_server_launcher_uses_existing_backend_db_path_constant(self) -> None:
        from backend import server as service

        self.assertTrue(hasattr(service, "DB_PATH"))
        launcher_source = (ROOT / "server.py").read_text(encoding="utf-8")
        self.assertIn("service.DB_PATH", launcher_source)
        self.assertNotIn("service.DEFAULT_DB", launcher_source)


if __name__ == "__main__":
    unittest.main()
