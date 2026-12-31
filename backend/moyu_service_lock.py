"""Single local queue owner shared by source and desktop launchers."""

from __future__ import annotations

import atexit
import sqlite3
from pathlib import Path


class DatabaseInUse(RuntimeError):
    """A second server must not recover the first server's in-flight work."""


def claim_database(path: Path) -> None:
    """Keep a process-lifetime SQLite lock on a separate, empty sibling file.

    The book database remains available to HTTP handlers and backups. SQLite's
    native file locks disappear on process death, so a leftover file is normal.
    Never unlink it while another process might have the same file open.
    """
    database = Path(path).resolve()
    database.parent.mkdir(parents=True, exist_ok=True)
    guard = database.with_name(database.name + "-service.lock")
    if (guard.is_symlink() or (guard.exists() and guard.stat().st_nlink > 1)
            or (database.exists() and database.stat().st_nlink > 1)):
        raise ValueError("书库或锁文件路径不唯一，无法安全启动。")
    owner = sqlite3.connect(guard, timeout=0, isolation_level=None, check_same_thread=False)
    try:
        owner.execute("BEGIN IMMEDIATE")
    except sqlite3.OperationalError as exc:
        owner.close()
        if getattr(exc, "sqlite_errorcode", None) in {sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED}:
            raise DatabaseInUse("当前书库已由其他墨屿服务打开，请先关闭原服务。") from None
        raise
    except BaseException:
        owner.close()
        raise
    # An HTTP server can stop accepting requests while its executor still
    # finishes work. Keep ownership through interpreter worker shutdown.
    atexit.register(owner.close)
