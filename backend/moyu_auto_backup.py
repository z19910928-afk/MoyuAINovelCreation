"""Rolling local SQLite online backups for Moyu.

Snapshots are taken via SQLite's Online Backup API (never raw file copies),
verified with ``PRAGMA quick_check``, deduplicated by content SHA-256 against
the previous automatic snapshot, and rotated to keep only the newest copies.
"""

from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import sqlite3
import threading
import urllib.parse
from pathlib import Path
from typing import Any


DEFAULT_KEEP = 7
DEFAULT_INTERVAL_SECONDS = 12 * 3600
DEFAULT_INITIAL_DELAY_SECONDS = 30
SNAPSHOT_PREFIX = "moyu-auto-"
SNAPSHOT_SUFFIX = ".sqlite3"
STATE_FILENAME = "state.json"


def _utc_now() -> _dt.datetime:
    return _dt.datetime.now(_dt.timezone.utc)


def _clamp_int(value: Any, default: int, minimum: int, maximum: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, parsed))


def _set_private_mode(path: Path, is_dir: bool) -> None:
    if os.name == "posix":
        os.chmod(path, 0o700 if is_dir else 0o600)


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _read_state(path: Path) -> dict[str, Any]:
    if not path.is_file() or path.is_symlink():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_state(path: Path, payload: dict[str, Any]) -> None:
    temp = path.with_suffix(".tmp")
    temp.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    _set_private_mode(temp, is_dir=False)
    os.replace(temp, path)
    _set_private_mode(path, is_dir=False)


def _ensure_backup_dir(directory: Path) -> Path:
    if directory.is_symlink():
        raise RuntimeError("AUTO_BACKUP_DIR_SYMLINK_REJECTED")
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    _set_private_mode(directory, is_dir=True)
    return directory


def _online_snapshot(source: Path, target: Path) -> None:
    try:
        src_conn = sqlite3.connect(str(source), timeout=5.0)
        src_conn.execute("PRAGMA query_only = ON")
        src_conn.execute("PRAGMA busy_timeout = 5000")
    except sqlite3.OperationalError:
        uri = f"file:{urllib.parse.quote(source.as_posix(), safe='/')}?mode=ro"
        src_conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    try:
        dst_conn = sqlite3.connect(str(target), timeout=5.0)
        try:
            src_conn.backup(dst_conn)
            dst_conn.commit()
            try:
                dst_conn.execute("PRAGMA journal_mode = DELETE")
                dst_conn.commit()
            except sqlite3.Error:
                pass
            row = dst_conn.execute("PRAGMA quick_check").fetchone()
            if not row or row[0] != "ok":
                raise RuntimeError("AUTO_BACKUP_QUICK_CHECK_FAILED")
        finally:
            dst_conn.close()
    finally:
        src_conn.close()


def _prune_old_snapshots(directory: Path, max_keep: int) -> list[str]:
    snapshots = sorted(
        (
            item
            for item in directory.iterdir()
            if item.is_file()
            and not item.is_symlink()
            and item.name.startswith(SNAPSHOT_PREFIX)
            and item.name.endswith(SNAPSHOT_SUFFIX)
        ),
        key=lambda item: item.stem,
        reverse=True,
    )
    removed: list[str] = []
    for stale in snapshots[max_keep:]:
        try:
            stale.unlink()
            removed.append(stale.name)
        except OSError:
            pass
    return removed


def run_once(
    db_path: str | Path,
    backup_dir: str | Path | None = None,
    *,
    max_keep: int = DEFAULT_KEEP,
    min_interval_seconds: int = DEFAULT_INTERVAL_SECONDS,
    force: bool = False,
) -> dict[str, Any]:
    """Take one verified rolling snapshot if the database changed."""
    source = Path(db_path)
    if source.is_symlink() or not source.is_file() or source.stat().st_size == 0:
        return {"status": "skipped", "reason": "missing"}

    keep = _clamp_int(max_keep, DEFAULT_KEEP, 1, 90)
    interval = _clamp_int(min_interval_seconds, DEFAULT_INTERVAL_SECONDS, 0, 30 * 86400)
    directory = _ensure_backup_dir(
        Path(backup_dir) if backup_dir is not None else source.parent / "auto-backups"
    )
    state_path = directory / STATE_FILENAME
    state = _read_state(state_path)
    now = _utc_now()
    now_ts = now.timestamp()

    if not force and interval > 0:
        last_ts = state.get("last_backup_ts")
        if isinstance(last_ts, (int, float)) and (now_ts - float(last_ts)) < interval:
            return {"status": "skipped", "reason": "interval"}

    stamp = now.strftime("%Y%m%d-%H%M%S-%f")
    temp_path = directory / f"{SNAPSHOT_PREFIX}{stamp}-{os.getpid()}.tmp"
    try:
        _online_snapshot(source, temp_path)
        _set_private_mode(temp_path, is_dir=False)
        digest = _file_sha256(temp_path)
        if not force and state.get("last_sha256") == digest:
            temp_path.unlink(missing_ok=True)
            state["last_checked_at"] = now.isoformat()
            _write_state(state_path, state)
            return {"status": "skipped", "reason": "unchanged", "sha256": digest}

        previous_stem = Path(str(state.get("last_file") or "")).stem
        prefix_len = len(SNAPSHOT_PREFIX) + len(stamp)
        effective_stamp = stamp
        if previous_stem.startswith(SNAPSHOT_PREFIX) and len(previous_stem) >= prefix_len:
            prev_stamp = previous_stem[len(SNAPSHOT_PREFIX):prefix_len]
            if prev_stamp > effective_stamp:
                effective_stamp = prev_stamp
        counter = 0
        while True:
            stem = f"{SNAPSHOT_PREFIX}{effective_stamp}-{counter:02d}"
            final_path = directory / f"{stem}{SNAPSHOT_SUFFIX}"
            if not final_path.exists() and (not previous_stem or stem > previous_stem):
                break
            counter += 1
        os.replace(temp_path, final_path)
        _set_private_mode(final_path, is_dir=False)
    except Exception:
        temp_path.unlink(missing_ok=True)
        raise

    pruned = _prune_old_snapshots(directory, keep)
    _write_state(
        state_path,
        {
            "last_backup_at": now.isoformat(),
            "last_backup_ts": now_ts,
            "last_checked_at": now.isoformat(),
            "last_file": final_path.name,
            "last_sha256": digest,
            "keep": keep,
        },
    )
    return {
        "status": "created",
        "path": str(final_path),
        "filename": final_path.name,
        "sha256": digest,
        "pruned": pruned,
    }


def start_scheduler(
    db_path: str | Path,
    backup_dir: str | Path | None = None,
    *,
    initial_delay_seconds: int = DEFAULT_INITIAL_DELAY_SECONDS,
    interval_seconds: int | None = None,
    max_keep: int | None = None,
    stop_event: threading.Event | None = None,
) -> threading.Thread | None:
    """Start a daemon thread that maintains rolling local SQLite backups."""
    if os.environ.get("MOYU_AUTO_BACKUP", "1").strip().lower() in {"0", "false", "off", "no"}:
        return None
    resolved_keep = _clamp_int(
        max_keep if max_keep is not None else os.environ.get("MOYU_AUTO_BACKUP_KEEP"),
        DEFAULT_KEEP,
        1,
        90,
    )
    resolved_interval = _clamp_int(
        interval_seconds if interval_seconds is not None else os.environ.get("MOYU_AUTO_BACKUP_INTERVAL"),
        DEFAULT_INTERVAL_SECONDS,
        60,
        30 * 86400,
    )
    delay = _clamp_int(initial_delay_seconds, DEFAULT_INITIAL_DELAY_SECONDS, 0, 3600)
    gate = stop_event or threading.Event()
    source = Path(db_path)
    target_dir = Path(backup_dir) if backup_dir is not None else None

    def worker() -> None:
        if delay > 0 and gate.wait(delay):
            return
        while not gate.is_set():
            try:
                run_once(
                    source,
                    target_dir,
                    max_keep=resolved_keep,
                    min_interval_seconds=resolved_interval,
                )
            except Exception:
                pass
            if gate.wait(resolved_interval):
                return

    thread = threading.Thread(target=worker, name="moyu-auto-backup", daemon=True)
    thread.start()
    return thread
