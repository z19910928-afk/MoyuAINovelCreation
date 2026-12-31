"""创作台写入请求 · 项目、模型、导出与批量编辑。书库操作由入口统一提交或撤销。"""
from __future__ import annotations

import base64
import contextlib
import json
import sqlite3
from collections.abc import Mapping
from typing import Any

from . import (
    moyu_agent_settings,
    moyu_book_edits,
    moyu_model_connections,
    moyu_prompt_templates,
    moyu_provider,
    moyu_settings,
    moyu_trace,
)
from . import moyu_studio_ext as studio


def maintenance_compact_chunks(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    conn = request.conn
    pid = request.pid
    data = request.data
    # 显式安全运维：只清理已终态、有 result_json 或已 purged 项目的整组历史流式 chunk，严格排除多轮续写失败断点
    if not isinstance(data, dict) or data.get("confirm") is not True:
        raise ValueError("请传 confirm=true 确认执行历史流式碎片清理")
    keep_recent = max(0, min(50, int(data.get("keep_recent_runs", 5))))
    all_projects = bool(data.get("all_projects") is True)
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    if all_projects:
        keep_rows = conn.execute(
            "SELECT id FROM ai_run ORDER BY started_at DESC, rowid DESC LIMIT ?",
            (keep_recent,),
        ).fetchall() if keep_recent > 0 else []
        cand_runs = conn.execute(
            "SELECT r.id, r.project_id, r.status AS r_status, COALESCE(r.consent_json, '') AS consent_json, "
            "COALESCE(j.status, '') AS j_status, COALESCE(j.result_json, '') AS result_json "
            "FROM ai_run r LEFT JOIN app_ai_job j ON j.ai_run_id = r.id "
            "WHERE EXISTS (SELECT 1 FROM app_ai_chunk c WHERE c.ai_run_id = r.id)"
        ).fetchall()
    else:
        keep_rows = conn.execute(
            "SELECT id FROM ai_run WHERE project_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?",
            (pid, keep_recent),
        ).fetchall() if keep_recent > 0 else []
        cand_runs = conn.execute(
            "SELECT r.id, r.project_id, r.status AS r_status, COALESCE(r.consent_json, '') AS consent_json, "
            "COALESCE(j.status, '') AS j_status, COALESCE(j.result_json, '') AS result_json "
            "FROM ai_run r LEFT JOIN app_ai_job j ON j.ai_run_id = r.id "
            "WHERE r.project_id = ? AND EXISTS (SELECT 1 FROM app_ai_chunk c WHERE c.ai_run_id = r.id)",
            (pid,),
        ).fetchall()
    keep_ids = {str(r["id"]) for r in keep_rows}
    purged_pids = {
        str(r["project_id"])
        for r in conn.execute("SELECT DISTINCT project_id FROM event_log WHERE event_type = 'project.purged'").fetchall()
    }
    purge_run_ids: list[str] = []
    for r in cand_runs:
        rid = str(r["id"])
        if rid in keep_ids:
            continue
        is_purged = str(r["project_id"]) in purged_pids
        r_done = str(r["r_status"]) in {"success", "failed", "canceled"}
        j_done = str(r["j_status"]) in {"", "success", "failed", "canceled"}
        if not (is_purged or (r_done and j_done)):
            continue
        if str(r["r_status"]) in {"failed", "canceled"} and "budgeted_continuation" in str(r["consent_json"]):
            continue
        if not is_purged and not str(r["result_json"]).strip() and str(r["r_status"]) == "success":
            continue
        purge_run_ids.append(rid)
    deleted_chunks = 0
    for rid in purge_run_ids:
        cur_del = conn.execute("DELETE FROM app_ai_chunk WHERE ai_run_id = ?", (rid,))
        deleted_chunks += int(cur_del.rowcount or 0)
    conn.commit()
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    except sqlite3.DatabaseError:
        pass
    return handler.send_json(200, {
        "ok": True,
        "compacted_runs": len(purge_run_ids),
        "deleted_chunks": deleted_chunks,
    })


def model_capabilities_sync(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    conn = request.conn
    pid = request.pid
    data = request.data
    force = data.get("force", False)
    if not isinstance(force, bool):
        raise ValueError("强制调整必须为布尔值")
    custom_ctx = data.get("custom_context_window")
    custom_out = data.get("custom_max_output")
    target_conn_id = data.get("connection_id")
    if custom_ctx is not None and (
        isinstance(custom_ctx, bool) or not isinstance(custom_ctx, int) or not 4_096 <= custom_ctx <= 10_000_000
    ):
        raise ValueError("自定义上下文窗口必须为 4,096 至 10,000,000 的整数")
    if custom_out is not None and (
        isinstance(custom_out, bool) or not isinstance(custom_out, int) or not 256 <= custom_out <= 128_000
    ):
        raise ValueError("自定义最大输出上限必须为 256 至 128,000 的整数")
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    payload = moyu_model_connections._payload(conn, pid)
    changed = False
    entries = list(payload.get("connections") or [])
    active_id = str(target_conn_id or payload.get("default_connection_id") or "")
    active_entry = next((item for item in entries if item.get("id") == active_id), None)
    if active_entry is not None and (custom_ctx is not None or custom_out is not None or "custom_context_window" in data or "custom_max_output" in data):
        updated_entry = dict(active_entry)
        if "custom_context_window" in data:
            if custom_ctx is None:
                updated_entry.pop("_custom_context_window", None)
            else:
                updated_entry["_custom_context_window"] = custom_ctx
        if "custom_max_output" in data:
            if custom_out is None:
                updated_entry.pop("_custom_max_output", None)
            else:
                updated_entry["_custom_max_output"] = custom_out
        payload["connections"] = [updated_entry if item.get("id") == active_entry.get("id") else item for item in entries]
        active_entry = updated_entry
        changed = True
    if active_entry is not None:
        caps = moyu_provider.resolve_model_capabilities(
            active_entry.get("model", ""), active_entry.get("base_url", ""),
            active_entry.get("_discovered_capabilities"),
            custom_context_window=active_entry.get("_custom_context_window"),
            custom_max_output=active_entry.get("_custom_max_output"),
        )
        active_protocol = active_entry.get("api_protocol", "chat_completions")
    else:
        caps = moyu_provider.resolve_model_capabilities(
            payload.get("model", ""), payload.get("base_url", ""),
            custom_context_window=custom_ctx, custom_max_output=custom_out,
        )
        active_protocol = payload.get("api_protocol", "chat_completions")
    upgraded_max = None
    current_params = dict(payload.get("parameters") or {})
    current_max = current_params.get("max_tokens", 3000)
    if caps.get("known") and caps.get("max_output_tokens") and (force or moyu_settings._uses_default_max_tokens(payload)):
        min_allowed = 16 if active_protocol == "responses" else 1
        target_max = max(min_allowed, min(128_000, int(caps["max_output_tokens"])))
        if current_max != target_max:
            payload["parameters"] = {**current_params, "max_tokens": target_max}
            upgraded_max = target_max
            changed = True
    if changed:
        moyu_settings._write_settings(conn, pid, payload)
    pub = moyu_settings.public_settings(conn, pid)
    return handler.send_json(200, {
        "synced": changed,
        "upgraded_max_tokens": upgraded_max,
        "capabilities": pub.get("model_capabilities") or caps,
        "settings": pub,
    })


def model_connections_sync_to_project(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("同步模型参数必须为 JSON 对象")
    sync_all = data.get("sync_all", False)
    if not isinstance(sync_all, bool):
        raise ValueError("同步全部作品必须为布尔值")
    overwrite = data.get("overwrite", False)
    if not isinstance(overwrite, bool):
        raise ValueError("覆盖设置必须为布尔值")
    sync_role_routing = bool(data.get("sync_role_routing", True))
    sync_agent_chat = bool(data.get("sync_agent_chat", True))
    req_src = str(data.get("source_project_id") or "").strip() or None
    req_dst = str(data.get("target_project_id") or pid).strip() or pid
    if not sync_all:
        req_dst = service.checked_id(req_dst, "目标作品编号")
    purged_ids_now = studio._purged_project_ids(conn)
    if not sync_all and req_dst in purged_ids_now:
        raise ValueError("目标作品已删除")
    if req_src:
        req_src = service.checked_id(req_src, "来源作品编号")
        if req_src in purged_ids_now and req_src != service.PROJECT_ID:
            raise ValueError("来源作品已删除")
        src_info = studio._saved_project_model_info(conn, req_src, moyu_settings)
        if not src_info.get("configured"):
            raise ValueError("指定的来源作品尚未配置可用模型")
        src_pid = req_src
    else:
        preferred = pid if sync_all else None
        exclude = None if sync_all else req_dst
        src_pid, _src_title, _src_info = studio._find_best_model_source_project(
            conn, moyu_settings, preferred_pid=preferred, exclude_pid=exclude
        )
    if not src_pid:
        return handler.send_json(200, {
            "ok": True,
            "synced": False,
            "source_project_id": "",
            "synced_projects": [],
            "skipped_projects": [],
            "notice": "本机暂无已通过测试的在线模型可复用，请先连接并测试模型。",
            "summary": studio._build_shared_model_summary(conn, service, pid, moyu_settings),
        })
    if sync_all:
        targets = [
            str(item["id"])
            for item in service.workspace.project_headers(conn)
            if not item.get("archived") and str(item.get("id") or "") != src_pid
        ]
    else:
        targets = [req_dst]
    src_was_purged_default = (src_pid in purged_ids_now and src_pid == service.PROJECT_ID)
    src_old_refs = studio._collect_project_credential_refs(conn, src_pid, moyu_settings) if src_was_purged_default else set()
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    synced_projects: list[dict[str, Any]] = []
    skipped_projects: list[dict[str, Any]] = []
    # 数据库回滚不能撤回私钥文件。批量复用先在同一事务内逐书预检，再开始写入。
    if not overwrite and len(targets) > 1:
        for t_pid in targets:
            studio._clone_model_settings_between_projects(
                conn, src_pid, t_pid, moyu_settings, moyu_model_connections, moyu_agent_settings,
                check_only=True,
            )
    tracked: list[tuple[str, set[str]]] = []
    with contextlib.ExitStack() as stack:
        for t_pid in targets:
            created = stack.enter_context(studio._track_purge_keys(conn, t_pid, moyu_settings))
            tracked.append((t_pid, created))
        for t_pid, created in tracked:
            res_one = studio._clone_model_settings_between_projects(
                conn,
                src_pid,
                t_pid,
                moyu_settings,
                moyu_model_connections,
                moyu_agent_settings,
                overwrite=overwrite,
                sync_role_routing=sync_role_routing,
                sync_agent_chat=sync_agent_chat,
                created_refs=created,
            )
            if res_one.get("synced"):
                synced_projects.append(res_one)
            else:
                skipped_projects.append(res_one)
        should_purge_zombie = src_was_purged_default and bool(synced_projects)
        if should_purge_zombie:
            studio._purge_project_model_rows(conn, src_pid)
        conn.commit()
    if should_purge_zombie:
        studio._delete_unused_project_credential_files(conn, src_pid, src_old_refs, moyu_settings)
    summary_after = studio._build_shared_model_summary(conn, service, pid, moyu_settings)
    pub_after = moyu_settings.public_settings(conn, pid)
    return handler.send_json(200, {
        "ok": True,
        "synced": len(synced_projects) > 0,
        "source_project_id": src_pid,
        "synced_projects": synced_projects,
        "skipped_projects": skipped_projects,
        "verified_count": summary_after["verified_count"],
        "default_model": summary_after["default_model"],
        "summary": summary_after,
        "settings": pub_after,
    })


def ai_trace_clear(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    pid = request.pid
    bid = request.bid
    moyu_trace.TRACE_HUB.clear_scope(pid, bid)
    return handler.send_json(200, {"ok": True, "project_id": pid, "branch_id": bid})


def prompt_workshop_apply_suite(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    conn = request.conn
    data = request.data
    suite_id = str(data.get("suite_id") or "").strip()
    only_action = data.get("only_action")
    if only_action is not None and not isinstance(only_action, str):
        raise ValueError("动作标识必须为文字")
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    try:
        moyu_prompt_templates.check_prompt_revision(conn, handler.headers.get("X-Moyu-Prompt-Revision"))
        applied = moyu_prompt_templates.apply_prompt_suite(
            conn, suite_id, only_action=only_action
        )
        applied["prompt_revision"] = moyu_prompt_templates.prompt_revision(conn)
        conn.commit()
    except Exception:
        conn.rollback()
        moyu_prompt_templates._refresh(conn)
        raise
    moyu_prompt_templates._refresh(conn)
    return handler.send_json(200, applied)


def prompt_workshop_restore_all(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    conn = request.conn
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    try:
        moyu_prompt_templates.check_prompt_revision(conn, handler.headers.get("X-Moyu-Prompt-Revision"))
        restored = moyu_prompt_templates.restore_all_builtin_prompts(conn)
        conn.commit()
    except Exception:
        conn.rollback()
        moyu_prompt_templates._refresh(conn)
        raise
    moyu_prompt_templates._refresh(conn)
    return handler.send_json(200, restored)


def prompt_workshop_import(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    conn = request.conn
    data = request.data
    items = data.get("templates")
    replace_existing = bool(data.get("replace_existing", False))
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    try:
        moyu_prompt_templates.check_prompt_revision(conn, handler.headers.get("X-Moyu-Prompt-Revision"))
        imported = moyu_prompt_templates.import_prompt_pack(
            conn, items, replace_existing=replace_existing
        )
        conn.commit()
    except Exception:
        conn.rollback()
        moyu_prompt_templates._refresh(conn)
        raise
    moyu_prompt_templates._refresh(conn)
    return handler.send_json(200, imported)


def chapters_reorder(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    data = request.data
    chapter_ids = data.get("chapter_ids")
    if not isinstance(chapter_ids, list) or not chapter_ids:
        raise ValueError("请提供有效的章节顺序清单")
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    service.apply_chapter_order(conn, chapter_ids)
    ver_row = conn.execute("SELECT version FROM app_state_version WHERE project_id = ?", (pid,)).fetchone()
    latest_ver = int(ver_row["version"]) if ver_row is not None else 0
    return handler.send_json(200, {"chapters": service.chapter_rows(conn), "version": latest_ver})


def chapters_assign_volume(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    chapter_ids = data.get("chapter_ids")
    volume_id = str(data.get("volume_id") or "").strip()
    if not isinstance(chapter_ids, list) or not chapter_ids:
        raise ValueError("请提供要归属分卷的章节编号清单")
    clean_ids = [str(cid or "").strip() for cid in chapter_ids if str(cid or "").strip()]
    if not clean_ids:
        raise ValueError("章节编号清单不能为空")
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    existing_map = {item["id"]: item for item in service.chapter_rows(conn)}
    missing = [cid for cid in clean_ids if cid not in existing_map]
    if missing:
        raise ValueError("部分章节不存在或已删除，请刷新后重试")
    # 读取归属、核对规划和写入都在同一写事务中。旧客户端未提交原卷时也能调卷或解除关联。
    expected = data.get("expected_volume_ids")
    if "expected_volume_ids" in data:
        if (not isinstance(expected, dict) or set(expected) != set(clean_ids)
                or not all(isinstance(value, str) for value in expected.values())):
            raise ValueError("请核对原分卷清单")
        if any((existing_map[cid].get("volume_id") or "") not in (expected[cid], volume_id)
               for cid in clean_ids):
            raise moyu_book_edits.PreviewConflict("章节已在另一处调卷，请刷新目录核对后重试")
    if volume_id:
        plan = service.workspace.blueprint_row(conn, pid, bid)
        # 尚无规划的旧书可能只有章节上的分卷编号。保留旧客户端和原卷续写的兼容路径。
        legacy = not plan["version"] and (expected is None or any(
            row.get("volume_id") == volume_id for row in existing_map.values()))
        if not legacy and not any(vol["id"] == volume_id for vol in plan["blueprint"]["volumes"]):
            raise moyu_book_edits.PreviewConflict("目标分卷已变化，请先保存或刷新当前规划")
    # 上次已提交、仅返回途中断开时，重试不应再次写入或增加版本。
    changed = [cid for cid in dict.fromkeys(clean_ids) if (existing_map[cid].get("volume_id") or "") != volume_id]
    if not changed:
        version = conn.execute("SELECT version FROM app_state_version WHERE project_id = ?", (pid,)).fetchone()
        return handler.send_json(200, {"chapters": list(existing_map.values()), "version": int(version[0]) if version else 0})
    ts = service.now()
    for cid in changed:
        prev_struct = conn.execute(
            "SELECT plan_id, scenes_json FROM app_chapter_structure WHERE chapter_id = ?",
            (cid,),
        ).fetchone()
        prev_plan_id = str(prev_struct["plan_id"] or "") if prev_struct else ""
        prev_scenes = str(prev_struct["scenes_json"] or "[]") if prev_struct else "[]"
        conn.execute(
            """INSERT INTO app_chapter_structure(chapter_id, project_id, branch_id, volume_id, plan_id, scenes_json, updated_at)
                               VALUES(?, ?, ?, ?, ?, ?, ?)
                               ON CONFLICT(chapter_id) DO UPDATE SET volume_id = excluded.volume_id, updated_at = excluded.updated_at""",
            (cid, pid, bid, volume_id, prev_plan_id, prev_scenes, ts),
        )
    head = conn.execute("SELECT head_revision FROM branch WHERE id = ?", (bid,)).fetchone()[0]
    service.append_event(
        conn,
        pid,
        "chapters.volume_assigned",
        {"chapter_ids": changed, "volume_id": volume_id},
        head,
    )
    ver_row = conn.execute("SELECT version FROM app_state_version WHERE project_id = ?", (pid,)).fetchone()
    latest_ver = int(ver_row["version"]) if ver_row is not None else 0
    return handler.send_json(200, {"chapters": service.chapter_rows(conn), "version": latest_ver})


def export_docx(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    parsed = request.parsed
    data = request.data
    state = service.state_from_db(conn)
    project = state.get("project") or {}
    title = str(project.get("title") or "未命名作品")
    summary = str(project.get("summary") or "")
    selected = moyu_book_edits.selected_chapters(state["chapters"], data)
    safe_title = studio._safe_filename(title)
    # Bind the reply to the same ordered selection used to render the file.
    source = {"title": title, "revisions": [ch["revision_id"] for ch in selected]}
    if parsed.path.endswith("/docx"):
        source["summary"] = summary
        raw = studio.build_docx_bytes(title, summary, selected)
        return handler.send_json(200, {
            "source": source,
            "filename": f"{safe_title}.docx",
            "mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "data_base64": base64.b64encode(raw).decode("ascii"),
            "chapter_count": len(selected), "chapter_ids": [ch["id"] for ch in selected],
        })
    raw = studio.build_chapter_txt_zip_bytes(title, selected)
    return handler.send_json(200, {
        "source": source,
        "filename": f"{safe_title}_分章纯享TXT.zip",
        "mime_type": "application/zip",
        "data_base64": base64.b64encode(raw).decode("ascii"),
        "chapter_count": len(selected), "chapter_ids": [ch["id"] for ch in selected],
    })


def replace_across_book(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    data = request.data
    result = moyu_book_edits.replace_across_book(service, conn, data, studio._build_snippets)
    return handler.send_json(200, result)


def projects_profile(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    parsed = request.parsed
    data = request.data
    profile_prefix = "/api/studio/projects/"
    profile_suffix = "/profile"
    raw_pid = (
        parsed.path[len(profile_prefix):-len(profile_suffix)]
        if len(parsed.path) > len(profile_prefix) + len(profile_suffix)
        else ""
    )
    target_pid = service.checked_id(raw_pid, "project id")
    core_updates, profile_updates = studio._validate_project_profile_payload(data)
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    # 书架可以编辑另一部作品。锁定后再核对原值，不能把事件和版本记在当前打开的书上。
    existing = conn.execute(
        "SELECT p.name title, COALESCE(m.summary, '') summary, COALESCE(m.genre, '') genre, "
        "COALESCE(m.goal, 50000) goal, COALESCE(m.book_status, 'writing') book_status "
        "FROM project p LEFT JOIN app_project_meta m ON m.project_id = p.id "
        "WHERE p.id = ? AND NOT EXISTS ("
        "  SELECT 1 FROM event_log e WHERE e.project_id = p.id AND e.event_type = 'project.purged'"
        ")",
        (target_pid,),
    ).fetchone()
    if existing is None:
        return handler.send_json(404, {"error": "作品不存在"})
    if "expected_core" in data:
        expected = data["expected_core"]
        if not isinstance(expected, dict) or expected.keys() != core_updates.keys():
            raise ValueError("档案原值不完整，请重新打开档案核对。")
        for key, value in core_updates.items():
            if not isinstance(expected[key], type(value)) or isinstance(expected[key], bool):
                raise ValueError("档案原值格式不正确，请重新打开档案核对。")
            if existing[key] not in (expected[key], value):
                return handler.send_json(409, {"error": "基础资料已有其他修改，请保留输入并重新打开档案核对。"})
    saved_charter = write_project_profile(conn, service, target_pid, data, core_updates, profile_updates)
    if not conn.in_transaction:
        raise sqlite3.OperationalError("作品档案写入中断，请刷新书架后核对。")
    if any(existing[key] != value for key, value in core_updates.items()):
        with service.workspace.use_scope(*service.workspace.resolve_scope(conn, target_pid)):
            conn.execute(
                "INSERT OR IGNORE INTO app_state_version(project_id,version) "
                "SELECT ?,COUNT(*) FROM event_log WHERE project_id=?", (target_pid, target_pid),
            )
            service.append_event(conn, target_pid, "project.updated", {**dict(existing), **core_updates})
    updated_project = next(
        (item for item in studio._enriched_project_rows(conn, service, target_pid) if item["id"] == target_pid),
        None,
    )
    if updated_project is None:
        return handler.send_json(404, {"error": "作品不存在"})
    resp_body: dict[str, Any] = {"ok": True, "project": updated_project}
    if saved_charter is not None:
        resp_body["charter"] = saved_charter
    return handler.send_json(200, resp_body)


def write_project_profile(
    conn: sqlite3.Connection, service: Any, target_pid: str, data: Mapping[str, Any],
    core_updates: dict[str, Any], profile_updates: dict[str, Any],
) -> dict[str, Any] | None:
    """Share one validated profile write. The caller owns the transaction."""
    studio._ensure_project_profile_schema(conn)
    now_ts = service.now()
    if core_updates:
        if "title" in core_updates:
            conn.execute(
                "UPDATE project SET name = ? WHERE id = ?",
                (core_updates["title"], target_pid),
            )
        old_meta = conn.execute(
            "SELECT summary, genre, goal, book_status "
            "FROM app_project_meta WHERE project_id = ?",
            (target_pid,),
        ).fetchone()
        next_summary = (
            core_updates["summary"]
            if "summary" in core_updates
            else (old_meta["summary"] if old_meta else "")
        )
        next_genre = (
            core_updates["genre"]
            if "genre" in core_updates
            else (old_meta["genre"] if old_meta else "")
        )
        next_goal = (
            core_updates["goal"]
            if "goal" in core_updates
            else (old_meta["goal"] if old_meta else 50000)
        )
        next_book_status = (
            core_updates["book_status"]
            if "book_status" in core_updates
            else (old_meta["book_status"] if old_meta else "writing")
        )
        conn.execute(
            "INSERT INTO app_project_meta("
            "  project_id, summary, genre, goal, book_status, updated_at"
            ") VALUES(?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(project_id) DO UPDATE SET "
            "  summary = excluded.summary, genre = excluded.genre, "
            "  goal = excluded.goal, book_status = excluded.book_status, "
            "  updated_at = excluded.updated_at",
            (target_pid, next_summary, next_genre, next_goal, next_book_status, now_ts),
        )
        conn.execute(
            "INSERT INTO app_workspace(project_id, archived, created_at, updated_at) "
            "VALUES(?, 0, ?, ?) "
            "ON CONFLICT(project_id) DO UPDATE SET updated_at = excluded.updated_at",
            (target_pid, now_ts, now_ts),
        )
    raw_charter = data.get("charter") if isinstance(data, Mapping) else None
    if isinstance(raw_charter, Mapping) and raw_charter:
        for c_key, p_key in (("target_chapters", "target_chapters"), ("totalChapters", "target_chapters"), ("total_volumes", "total_volumes"), ("totalVolumes", "total_volumes"), ("words_per_chapter", "words_per_chapter"), ("wordsPerChapter", "words_per_chapter")):
            if p_key not in profile_updates and raw_charter.get(c_key) is not None:
                c_val = studio._safe_studio_int(raw_charter.get(c_key), 0)
                if c_val > 0:
                    profile_updates[p_key] = c_val
    if profile_updates:
        old_prof = conn.execute(
            "SELECT channel, pov, target_chapters, total_volumes, words_per_chapter, protagonist, tags_json, cover_theme, platform, preset_id "
            "FROM app_studio_project_profile WHERE project_id = ?",
            (target_pid,),
        ).fetchone()
        next_channel = (
            profile_updates["channel"]
            if "channel" in profile_updates
            else (old_prof["channel"] if old_prof else "")
        )
        next_pov = (
            profile_updates["pov"]
            if "pov" in profile_updates
            else (old_prof["pov"] if old_prof else "")
        )
        next_target_chapters = (
            profile_updates["target_chapters"]
            if "target_chapters" in profile_updates
            else (old_prof["target_chapters"] if old_prof else 0)
        )
        next_total_volumes = (
            profile_updates["total_volumes"]
            if "total_volumes" in profile_updates
            else (old_prof["total_volumes"] if old_prof else 0)
        )
        next_words_per_chapter = (
            profile_updates["words_per_chapter"]
            if "words_per_chapter" in profile_updates
            else (old_prof["words_per_chapter"] if old_prof else 0)
        )
        next_protagonist = (
            profile_updates["protagonist"]
            if "protagonist" in profile_updates
            else (old_prof["protagonist"] if old_prof else "")
        )
        next_tags_json = (
            json.dumps(profile_updates["tags"], ensure_ascii=False, separators=(",", ":"))
            if "tags" in profile_updates
            else (old_prof["tags_json"] if old_prof else "[]")
        )
        next_cover_theme = (
            profile_updates["cover_theme"]
            if "cover_theme" in profile_updates
            else (old_prof["cover_theme"] if old_prof else "ink")
        )
        next_platform = (
            profile_updates["platform"]
            if "platform" in profile_updates
            else (old_prof["platform"] if old_prof else "")
        )
        next_preset_id = (
            profile_updates["preset_id"]
            if "preset_id" in profile_updates
            else (old_prof["preset_id"] if old_prof else "")
        )
        conn.execute(
            "INSERT INTO app_studio_project_profile("
            "  project_id, channel, pov, target_chapters, total_volumes, words_per_chapter, protagonist, "
            "  tags_json, cover_theme, platform, preset_id, updated_at"
            ") VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(project_id) DO UPDATE SET "
            "  channel = excluded.channel, pov = excluded.pov, "
            "  target_chapters = excluded.target_chapters, "
            "  total_volumes = excluded.total_volumes, "
            "  words_per_chapter = excluded.words_per_chapter, "
            "  protagonist = excluded.protagonist, tags_json = excluded.tags_json, "
            "  cover_theme = excluded.cover_theme, platform = excluded.platform, "
            "  preset_id = excluded.preset_id, updated_at = excluded.updated_at",
            (
                target_pid,
                next_channel,
                next_pov,
                next_target_chapters,
                next_total_volumes,
                next_words_per_chapter,
                next_protagonist,
                next_tags_json,
                next_cover_theme,
                next_platform,
                next_preset_id,
                now_ts,
            ),
        )
    saved_charter = None
    if isinstance(raw_charter, Mapping) and raw_charter:
        target_bid = service.workspace.resolve_scope(conn, target_pid)[1]
        merged_charter = dict(raw_charter)
        if "genre" not in merged_charter and core_updates.get("genre"):
            merged_charter["genre"] = core_updates["genre"]
        if "platform" not in merged_charter and profile_updates.get("platform"):
            merged_charter["platform"] = profile_updates["platform"]
        if "channel" not in merged_charter and profile_updates.get("channel"):
            merged_charter["channel"] = profile_updates["channel"]
        if "pov" not in merged_charter and profile_updates.get("pov"):
            merged_charter["pov"] = profile_updates["pov"]
        if "target_chapters" not in merged_charter and "totalChapters" not in merged_charter and "target_chapters" in profile_updates:
            merged_charter["target_chapters"] = profile_updates["target_chapters"]
        if "total_volumes" not in merged_charter and "totalVolumes" not in merged_charter and "total_volumes" in profile_updates:
            merged_charter["total_volumes"] = profile_updates["total_volumes"]
        if "words_per_chapter" not in merged_charter and "wordsPerChapter" not in merged_charter and "words_per_chapter" in profile_updates:
            merged_charter["words_per_chapter"] = profile_updates["words_per_chapter"]
        saved_charter = studio._upsert_project_charter_note(conn, service, target_pid, target_bid, merged_charter)
    else:
        # 单独通过档案页修改规模/题材/视角/平台时，若本书已有 __charter__ 宪章，也同步刷新避免两套数值打架
        sync_keys = ("genre", "platform", "channel", "pov", "target_chapters", "total_volumes", "words_per_chapter")
        if any(k in core_updates or k in profile_updates for k in sync_keys):
            target_bid = service.workspace.resolve_scope(conn, target_pid)[1]
            cur_ch_note = studio._read_project_charter(conn, target_pid, target_bid)
            if isinstance(cur_ch_note, Mapping) and cur_ch_note:
                synced_charter = dict(cur_ch_note)
                for ck in ("genre",):
                    if ck in core_updates:
                        synced_charter[ck] = core_updates[ck]
                for pk in ("platform", "channel", "pov", "target_chapters", "total_volumes", "words_per_chapter"):
                    if pk in profile_updates:
                        synced_charter[pk] = profile_updates[pk]
                saved_charter = studio._upsert_project_charter_note(conn, service, target_pid, target_bid, synced_charter)
    if saved_charter is not None:
        # 开书固化宪章后，自动为尚无文风档案的作品初始化 v90 流派（打通开书→文风库映射，杜绝两张皮）
        studio._ensure_voice_profile_schema(conn)
        existing_vp = conn.execute(
            "SELECT project_id FROM app_studio_voice_profile WHERE project_id = ?",
            (target_pid,),
        ).fetchone()
        if existing_vp is None:
            from . import moyu_studio_style as _msty_init
            rec_p = _msty_init.recommend_style_preset(
                platform=str(saved_charter.get("platform") or ""),
                genre=str(saved_charter.get("genre") or ""),
                channel=str(saved_charter.get("channel_label") or saved_charter.get("channel") or ""),
                summary=str(core_updates.get("summary") or ""),
                tags=list(saved_charter.get("tropes") or []),
            )
            conn.execute(
                "INSERT INTO app_studio_voice_profile("
                "project_id, sample_text, banned_words_json, style_preset, preset_id, "
                "platform_override, renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note, updated_at"
                ") VALUES(?, '', '[]', '', ?, ?, 1, 1, 1, '', ?)",
                (target_pid, str(rec_p["id"]), str(saved_charter.get("platform") or ""), now_ts),
            )
    return saved_charter
