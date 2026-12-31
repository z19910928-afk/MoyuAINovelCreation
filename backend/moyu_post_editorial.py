"""创作台写入请求 · 编辑部审稿和改稿。书库操作由入口统一提交或撤销。"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

from . import (
    moyu_analysis,
    moyu_consistency,
    moyu_extract,
    moyu_model_connections,
    moyu_prompt_templates,
    moyu_provider,
    moyu_settings,
    moyu_studio_outline,
    moyu_workspace,
)
from . import moyu_studio_ext as studio


def _routing_conflict(data: dict[str, Any], current: dict[str, Any],
                      connections: list[dict[str, Any]], selected_ids: set[str]) -> str:
    """只比较当前窗口准备修改的值。早期客户端可不发送原值和连接版本。"""
    expected = data.get("expected_values", {})
    if not isinstance(expected, dict):
        raise ValueError("请提供修改前的分工设置")
    for key, previous in expected.items():
        if key not in current or key not in data or type(previous) is not type(current[key]):
            raise ValueError("修改前的分工设置格式无效")
        if current[key] != previous and current[key] != data[key]:
            return "其他窗口已修改这项分工，请重新读取后核对并保存"
    if "expected_connection_revisions" in data:
        revisions = data["expected_connection_revisions"]
        if not isinstance(revisions, dict) or set(revisions) != selected_ids:
            raise ValueError("请核对所选模型连接和版本")
        known = {item["id"]: item for item in connections}
        for identifier, revision in revisions.items():
            if isinstance(revision, bool) or not isinstance(revision, int) or revision < 0:
                raise ValueError("模型连接版本无效")
            entry = known.get(identifier)
            if entry is None or entry.get("revision", 0) != revision or entry.get("verified") is not True:
                return "所选模型连接已变更或不再可用，请重新读取后核对分工"
    return ""


def role_routing(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("角色模型配置必须为 JSON 对象")
    role_fields = (
        "writer_connection_id",
        "editor_connection_id",
        "junior_editor_connection_id",
        "chief_editor_connection_id",
        "executive_editor_connection_id",
    )
    connection_fields = (*role_fields, "default_connection_id")
    if any(not isinstance(data[key], str) for key in connection_fields if key in data):
        raise ValueError("模型连接编号必须为文字，清空时请传空字符串")
    if "ai_audit_enabled" in data and not isinstance(data["ai_audit_enabled"], bool):
        raise ValueError("审稿开关仅支持开启或关闭")
    # 复用入口已开启的写事务。不要在读旧设置与写新设置之间释放锁。
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    payload = moyu_model_connections._payload(conn, pid)
    pub = moyu_settings.public_settings(conn, pid)
    conn_list = [c for c in (pub.get("connections") or []) if isinstance(c, dict) and c.get("id")]
    all_conn_ids = {c.get("id") for c in conn_list}
    verified_ids = {c.get("id") for c in conn_list if c.get("verified") is True}
    current_default_id = str(pub.get("default_connection_id") or "").strip()
    current_routing = studio._read_role_routing(conn, pid, payload)
    current = {**current_routing, "default_connection_id": current_default_id}
    current.pop("updated_at", None)
    selected = {data[k].strip() for k in connection_fields if k in data and data[k].strip()}
    conflict = _routing_conflict(data, current, conn_list, selected)
    if conflict:
        return handler.send_json(409, {"error": conflict})
    if not current.keys() & data.keys():
        return _send_routing(handler, current_routing, pub)
    has_default_conn = "default_connection_id" in data
    def_cid = ""
    if has_default_conn:
        def_cid = str(data.get("default_connection_id") or "").strip()
        if def_cid and def_cid not in verified_ids:
            if def_cid == current_default_id:
                if def_cid not in all_conn_ids:
                    def_cid = ""
            else:
                raise ValueError("所选默认模型连接未通过测试或不存在，请先测试并保存该模型")
    next_vals = dict(current_routing)
    for field in role_fields:
        if field in data:
            val = str(data.get(field) or "").strip()
            prev_val = str(current_routing.get(field) or "").strip()
            if val and val not in verified_ids:
                if val == prev_val:
                    if val not in all_conn_ids:
                        val = ""
                else:
                    raise ValueError("所选角色模型连接未通过测试或不存在，请先测试并保存该模型")
            next_vals[field] = val
    if "ai_audit_enabled" in data:
        next_vals["ai_audit_enabled"] = bool(data.get("ai_audit_enabled"))
    if "harshness" in data:
        raw_h = data["harshness"]
        h = raw_h.strip() if isinstance(raw_h, str) else ""
        if h not in {"savage", "strict"}:
            raise ValueError("审稿严格度仅支持 savage 或 strict")
        next_vals["harshness"] = h
    if "auto_revise_rounds" in data:
        raw_ar = data.get("auto_revise_rounds")
        if isinstance(raw_ar, bool) or not isinstance(raw_ar, int) or not (0 <= raw_ar <= 2):
            raise ValueError("自动返修轮数仅支持 0、1 或 2")
        next_vals["auto_revise_rounds"] = raw_ar
    if "pass_score" in data:
        raw_ps = data.get("pass_score")
        if isinstance(raw_ps, bool) or not isinstance(raw_ps, int) or not (60 <= raw_ps <= 95):
            raise ValueError("总编签发及格线需在 60–95 分之间")
        next_vals["pass_score"] = raw_ps
    now_ts = service.now()
    conn.execute(
        "INSERT INTO app_studio_role_routing("
        "  project_id, writer_connection_id, editor_connection_id, "
        "  junior_editor_connection_id, chief_editor_connection_id, "
        "  ai_audit_enabled, harshness, updated_at"
        ") VALUES(?, ?, ?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(project_id) DO UPDATE SET "
        "  writer_connection_id = excluded.writer_connection_id, "
        "  editor_connection_id = excluded.editor_connection_id, "
        "  junior_editor_connection_id = excluded.junior_editor_connection_id, "
        "  chief_editor_connection_id = excluded.chief_editor_connection_id, "
        "  ai_audit_enabled = excluded.ai_audit_enabled, "
        "  harshness = excluded.harshness, "
        "  updated_at = excluded.updated_at",
        (
            pid,
            next_vals["writer_connection_id"],
            next_vals["editor_connection_id"],
            next_vals["junior_editor_connection_id"],
            next_vals["chief_editor_connection_id"],
            1 if next_vals["ai_audit_enabled"] else 0,
            next_vals["harshness"],
            now_ts,
        ),
    )
    conn.execute(
        "INSERT INTO app_studio_editorial_policy("
        "  project_id, executive_editor_connection_id, auto_revise_rounds, pass_score, updated_at"
        ") VALUES(?, ?, ?, ?, ?) "
        "ON CONFLICT(project_id) DO UPDATE SET "
        "  executive_editor_connection_id = excluded.executive_editor_connection_id, "
        "  auto_revise_rounds = excluded.auto_revise_rounds, "
        "  pass_score = excluded.pass_score, "
        "  updated_at = excluded.updated_at",
        (
            pid,
            next_vals.get("executive_editor_connection_id", ""),
            int(next_vals.get("auto_revise_rounds", 1)),
            int(next_vals.get("pass_score", 80)),
            now_ts,
        ),
    )
    # 各任务可以独立选模型。只同步作者这次明确调整的分工，不改其他任务。
    groups = {
        "writer_connection_id": ("continue", "polish"),
        "editor_connection_id": ("scene", "outline", "brainstorm"),
        "chief_editor_connection_id": ("semantic_review", "check"),
    }
    if (has_default_conn or groups.keys() & data.keys()) and (
        payload.get("connection_workflow") or payload.get("connections")
    ):
        tc = dict(payload.get("task_connections") or {})
        for field, tasks in groups.items():
            if field not in data:
                continue
            # 原值明确、目标已生效时，重试不应覆盖其他窗口后来单独修改的任务。
            if field in data.get("expected_values", {}) and next_vals[field] == current_routing[field]:
                continue
            for task in tasks:
                if next_vals[field]:
                    tc[task] = next_vals[field]
                else:
                    tc.pop(task, None)
        updated_settings = {**payload, "task_connections": tc}
        if has_default_conn:
            updated_settings["default_connection_id"] = def_cid
        if updated_settings != payload:
            moyu_settings._write_settings(conn, pid, updated_settings)
    next_vals["updated_at"] = now_ts
    # 先准备完整回执，交给服务入口在可发送时一并提交，失败时撤销。
    return _send_routing(handler, next_vals, moyu_settings.public_settings(conn, pid))


def _send_routing(handler: Any, next_vals: dict[str, Any], pub_after: dict[str, Any]) -> None:
    return handler.send_json(200, {
        "ok": True,
        "role_routing": next_vals,
        "default_connection_id": pub_after.get("default_connection_id") or "",
        "default_model": pub_after.get("model") or "",
        "task_connections": pub_after.get("task_connections") or {},
        "settings": pub_after,
    })


def editorial_audit(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    text = data.get("text")
    task_name = str(data.get("task") or "continue")
    chapter_id = data.get("chapter_id")
    banned_cliches = data.get("banned_cliches")
    previous_score = data.get("previous_score")
    source_chars = data.get("source_chars")
    selection_mode = bool(data.get("selection_mode", False))
    use_ai_models = bool(data.get("use_ai_models", True))
    force_ai_audit = bool(data.get("force_ai_audit", False))
    if not isinstance(text, str) or not text.strip():
        raise ValueError("待审核内容不能为空")
    if banned_cliches is not None and (
        not isinstance(banned_cliches, list)
        or not all(isinstance(item, str) for item in banned_cliches)
    ):
        raise ValueError("黑名单格式无效")
    if previous_score is not None and (
        isinstance(previous_score, bool) or not isinstance(previous_score, int)
    ):
        previous_score = None
    if source_chars is not None and (
        isinstance(source_chars, bool) or not isinstance(source_chars, int) or source_chars <= 0
    ):
        source_chars = None
    if chapter_id is not None and not isinstance(chapter_id, str):
        raise ValueError("章节编号格式无效")
    chapter_key = chapter_id.strip() if isinstance(chapter_id, str) else ""
    if chapter_key:
        chapter_dict, prev_chapter_dict, ch_ord, total_chs = studio._single_chapter_bundle(
            conn, service, pid, bid, chapter_key
        )
        if chapter_dict is None:
            raise ValueError("目标章节不存在或已删除")
    else:
        chapter_dict, prev_chapter_dict, ch_ord, total_chs = None, None, 0, 0
    studio._ensure_project_profile_schema(conn)

    def review_record(cid):
        # A newer review of the same text also supersedes this in-flight request.
        return conn.execute(
            "SELECT review_status,reviewed_at,review_json FROM app_chapter_meta WHERE chapter_id=?", (cid,)
        ).fetchone()

    initial_review = None
    original_record = None
    if not selection_mode and chapter_dict and service.hash_text(text) == chapter_dict["body_hash"]:
        initial_review = service.review_fingerprint(conn, chapter_dict["id"])
        original_record = review_record(chapter_dict["id"])
    prof_row = conn.execute(
        "SELECT channel, pov, target_chapters, protagonist, tags_json, cover_theme, platform, preset_id "
        "FROM app_studio_project_profile WHERE project_id = ?",
        (pid,),
    ).fetchone()
    meta_row = conn.execute(
        "SELECT summary, genre FROM app_project_meta WHERE project_id = ?",
        (pid,),
    ).fetchone()
    charter_dict = studio._read_project_charter(conn, pid, bid)
    voice_prof = studio._read_voice_profile(conn, pid)
    from . import moyu_studio_style as _msty_au
    _au_sctx = studio._read_project_style_context(conn, pid, bid)
    _au_preset, _ = _msty_au.resolve_effective_preset(
        voice_prof,
        platform=_au_sctx["platform"],
        genre=_au_sctx["genre"],
        channel=_au_sctx["channel"],
        summary=_au_sctx["summary"],
        tags=_au_sctx["tags"],
    )
    _au_flavor = _msty_au.scan_prose_ai_flavor(text, voice_prof.get("banned_words"))
    _au_flavor_sum = (
        f"人味儿分 {_au_flavor['score']}/100｜均段长 {_au_flavor['avg_paragraph_len']}字｜"
        f"≤15字碎段 {_au_flavor['telegraph_ratio']}%（最长连碎 {_au_flavor['short_streak_max']} 段）｜"
        f"否定排比 {_au_flavor['neg_parallel_count']} 处｜报幕体 {_au_flavor['play_by_play_count']} 处"
    )
    _au_anti_spoiler = ""
    try:
        all_chs_au = service.chapter_rows(conn)
        bp_au = moyu_workspace.blueprint_row(conn, pid, bid).get("blueprint") or {}
        og_au = moyu_studio_outline.build_chapter_anti_spoiler_and_guide(
            conn, pid, bid, chapter_dict, all_chs_au, bp_au
        )
        nb_au = og_au.get("next_chapter_boundary")
        if isinstance(nb_au, Mapping) and (nb_au.get("title") or nb_au.get("goal")):
            _au_anti_spoiler = (
                f"【下一章防剧透红线（绝对禁写区）】下章《{nb_au.get('title') or ''}》规划：{str(nb_au.get('goal') or '')[:200]}。"
                "审稿与整改命令严禁要求写手提前写穿下一章剧情或抢跑下章突破！"
            )
    except Exception:
        _au_anti_spoiler = ""
    profile_dict: dict[str, Any] = {
        "channel": prof_row["channel"] if prof_row else "",
        "pov": prof_row["pov"] if prof_row else "",
        "protagonist": prof_row["protagonist"] if prof_row else "",
        "tags": studio._decode_tags_json(prof_row["tags_json"]) if prof_row else [],
        "platform": prof_row["platform"] if prof_row else "",
        "preset_id": prof_row["preset_id"] if prof_row else "",
        "genre": meta_row["genre"] if meta_row else "",
        "summary": meta_row["summary"] if meta_row else "",
        "_style_preset": _au_preset,
        "_anti_ai_enabled": bool(voice_prof.get("anti_ai_enabled", True)),
        "_anti_spoiler_guard": _au_anti_spoiler,
        "_ai_flavor_summary": _au_flavor_sum,
        "_charter_directive": studio._build_charter_runtime_directive(
            charter_dict,
            task="editorial_audit",
            moyu_prompt_templates=moyu_prompt_templates,
        ),
    }
    merged_banned: list[str] = list(banned_cliches or [])
    for vw in voice_prof.get("banned_words") or []:
        if vw not in merged_banned:
            merged_banned.append(vw)
    rec_rows = conn.execute(
        "SELECT e.kind, e.canonical_name, e.aliases_json, COALESCE(m.description, '') AS description "
        "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
        "WHERE e.project_id = ? AND e.status != 'archived' LIMIT 80",
        (pid,),
    ).fetchall()
    records_list: list[dict[str, Any]] = []
    for rrow in rec_rows:
        records_list.append({
            "kind": rrow["kind"],
            "name": rrow["canonical_name"],
            "aliases": studio._decode_tags_json(rrow["aliases_json"]),
            "description": str(rrow["description"] or "")[:240],
        })
    bp_row = conn.execute(
        "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
        (pid, bid),
    ).fetchone()
    blueprint_summary = ""
    if bp_row and bp_row["payload_json"]:
        try:
            bp_obj = json.loads(bp_row["payload_json"])
            bp_parts = [
                str(bp_obj.get("premise") or "").strip()[:180],
                str(bp_obj.get("contract") or "").strip()[:160],
            ]
            blueprint_summary = "｜".join(p for p in bp_parts if p)
        except (TypeError, json.JSONDecodeError):
            blueprint_summary = ""

    cx_pre = studio._sandbox_consistency_precheck(
        conn, service, moyu_consistency, moyu_extract,
        project_id=pid, branch_id=bid,
        chapter_dict=chapter_dict, candidate_text=text,
        task_name=task_name, selection_mode=selection_mode,
    )
    prev_chapter_ctx = ""
    if prev_chapter_dict is not None:
        prev_tail = str(prev_chapter_dict.get("body") or "").strip()[-600:]
        prev_parts = [f"上一章《{prev_chapter_dict.get('title') or ''}》"]
        if prev_chapter_dict.get("recap"):
            prev_parts.append(f"回顾：{str(prev_chapter_dict['recap'])[:160]}")
        if prev_chapter_dict.get("next_brief"):
            prev_parts.append(f"交接：{str(prev_chapter_dict['next_brief'])[:160]}")
        if prev_tail:
            prev_parts.append(f"末尾原文：…{prev_tail}")
        prev_chapter_ctx = "\n".join(prev_parts)
    current_prefix_txt = ""
    if task_name == "continue" and chapter_dict is not None and not selection_mode:
        ch_body_existing = str(chapter_dict.get("body") or "").strip()
        if ch_body_existing and service.hash_text(text) != chapter_dict.get("body_hash"):
            current_prefix_txt = ch_body_existing[-600:]
    ch_pos_tag = ""
    if ch_ord > 0:
        if ch_ord <= 3:
            ch_pos_tag = f"🔥 黄金三章第 {ch_ord} 章（生死留存严审：首 300 字必须爆发具体矛盾、核心设定与硬代价清晰自洽、章末必须留强悬念断章钩子）"
        elif ch_ord % 10 == 0:
            ch_pos_tag = f"阶段小高潮卡点章（第 {ch_ord}/{total_chs} 章：需兑现前期铺垫与爽点并开启下阶段危机）"
        else:
            ch_pos_tag = f"常规连载第 {ch_ord}/{total_chs} 章（紧承上章悬念推进主线，严禁注水拖沓）"
    active_states_txt = "\n".join(
        f"- {s.get('entity_name') or s.get('name') or '角色'}｜{s.get('attribute') or ''}：{s.get('value') if s.get('value') is not None else ''}"
        for s in (cx_pre.get("active_states") or [])[:14]
    )
    open_plots_txt = "\n".join(
        f"- [{'埋设' if p.get('stage') == 'setup' else '推进中'}] {p.get('text') or ''}"
        for p in (cx_pre.get("open_plots") or [])[:12]
    )
    world_relations_txt = "\n".join(
        f"- {r}" for r in (cx_pre.get("relationships") or [])[:12]
    )
    timeline_txt = "\n".join(
        f"- {t}" for t in (cx_pre.get("timeline") or [])[:8]
    )
    cx_findings_txt = "\n".join(
        f"- [{str(f.get('severity') or '').upper()}·{f.get('category_label') or '一致性'}] {f.get('title') or ''}：{str(f.get('detail') or '')[:110]}"
        for f in (cx_pre.get("findings") or [])[:6]
    )
    voice_guide_txt = _msty_au.build_writing_style_directive(
        task="editorial_audit",
        voice_profile=voice_prof,
        platform=_au_sctx["platform"],
        genre=_au_sctx["genre"],
        channel=_au_sctx["channel"],
        summary=_au_sctx["summary"],
        tags=_au_sctx["tags"],
    )
    if voice_prof.get("sample_text") or voice_prof.get("banned_words"):
        vp_parts = [voice_guide_txt] if voice_guide_txt else []
        if voice_prof.get("banned_words"):
            vp_parts.append("作者禁用词：" + "、".join(voice_prof["banned_words"][:20]))
        if voice_prof.get("sample_text"):
            vp_parts.append("作者文风样本节选：" + " ".join(voice_prof["sample_text"].split())[:260])
        voice_guide_txt = "\n".join(vp_parts)

    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = studio._has_saved_db_model_settings(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    pass_line = int(role_routing.get("pass_score", 80))
    je_cfg = None
    ce_cfg = None
    eic_cfg = None
    if use_ai_models and (role_routing.get("ai_audit_enabled", True) or force_ai_audit):
        je_cfg = studio._resolve_role_runtime_config(
            conn, pid, settings_payload,
            role_routing.get("junior_editor_connection_id", ""),
            "check", moyu_model_connections,
        )
        ce_cfg = studio._resolve_role_runtime_config(
            conn, pid, settings_payload,
            role_routing.get("chief_editor_connection_id", ""),
            "semantic_review", moyu_model_connections,
        )
        if role_routing.get("executive_editor_connection_id"):
            eic_cfg = studio._resolve_role_runtime_config(
                conn, pid, settings_payload,
                role_routing.get("executive_editor_connection_id", ""),
                "semantic_review", moyu_model_connections,
            )
        # 三级会审会复用空缺岗位的模型。已指定但失效的岗位不能被其他岗位替代。
        for role, selected in (("junior_editor", je_cfg), ("chief_editor", ce_cfg), ("executive_editor", eic_cfg)):
            if role_routing.get(f"{role}_connection_id") and not selected:
                raise ValueError("编辑部指定的审稿连接已失效，请重新测试或重新选择模型。")
        if not force_ai_audit:
            if studio._is_synthetic_test_config(je_cfg, has_saved_settings=has_saved_cfg):
                je_cfg = None
            if studio._is_synthetic_test_config(ce_cfg, has_saved_settings=has_saved_cfg):
                ce_cfg = None
            if studio._is_synthetic_test_config(eic_cfg, has_saved_settings=has_saved_cfg):
                eic_cfg = None
    audit = studio.evaluate_editorial_audit(
        text,
        task=task_name,
        chapter=chapter_dict,
        project_profile=profile_dict,
        records=records_list,
        banned_cliches=merged_banned,
        previous_score=previous_score,
        source_chars=source_chars,
        selection_mode=selection_mode,
        pass_line=pass_line,
        consistency_findings=cx_pre.get("findings") or [],
    )
    audit["harshness"] = role_routing.get("harshness", "strict")
    audit["ai_powered"] = False
    audit["consistency_score"] = cx_pre.get("score", 100.0)
    audit["chapter_position"] = ch_pos_tag
    # 释放 SQLite 事务后再发外部模型审稿，防止持锁阻塞
    conn.commit()
    if je_cfg or ce_cfg or eic_cfg:
        audit = studio._fuse_ai_editorial_audit(
            audit,
            text=text,
            chapter=chapter_dict,
            project_profile=profile_dict,
            records=records_list,
            je_cfg=je_cfg,
            ce_cfg=ce_cfg,
            eic_cfg=eic_cfg,
            harshness=role_routing.get("harshness", "strict"),
            moyu_provider=moyu_provider,
            blueprint_summary=blueprint_summary,
            source_chars=source_chars,
            selection_mode=selection_mode,
            pass_score=pass_line,
            prev_chapter_context=prev_chapter_ctx,
            current_prefix=current_prefix_txt,
            chapter_position_tag=ch_pos_tag,
            active_states_text=active_states_txt,
            world_relations_text=world_relations_txt,
            timeline_text=timeline_txt,
            open_plots_text=open_plots_txt,
            consistency_text=cx_findings_txt,
            voice_guidance=voice_guide_txt,
            service=service,
            pid=pid,
            bid=bid,
        )
    # Only a full-manuscript audit can mark a chapter reviewed. The model call
    # runs without a write lock, so recheck its inputs under the lock below.
    chapter_review_sync = None
    is_eic_approved = (
        (audit.get("executive_editor") or {}).get("verdict") == "approve"
        and not audit.get("recommend_rewrite")
    )
    if (
        initial_review is not None and chapter_dict is not None
        and int((audit.get("metrics") or {}).get("net_chars") or 0) >= 60
    ):
        cid_sync = str(chapter_dict["id"])
        # The route owns this transaction through response encoding.
        conn.execute("BEGIN IMMEDIATE")
        live_rev = conn.execute(
            "SELECT dr.id, dr.content_hash FROM document_node dn "
            "JOIN document_revision dr ON dr.document_node_id = dn.id AND dr.branch_id = dn.branch_id "
            "WHERE dn.id = ? AND dn.project_id = ? AND dn.branch_id = ? "
            "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = dn.id) "
            "ORDER BY dr.rowid DESC LIMIT 1",
            (cid_sync, pid, bid),
        ).fetchone()
        if (live_rev is None or live_rev["id"] != chapter_dict["revision_id"]
                or live_rev["content_hash"] != chapter_dict["body_hash"]
                or review_record(cid_sync) != original_record
                or service.review_fingerprint(conn, cid_sync) != initial_review):
            conn.rollback()
            return handler.send_json(409, {"error": "审校期间稿件或相关资料已变化，请重新审校。"})
        sem_gate = moyu_analysis.review_publication_gate(conn, {"project_id": pid, "branch_id": bid}, cid_sync)
        if not is_eic_approved or not (sem_gate.get("issues") or []):
            checked_at = service.now()
            next_rev_status = "passed" if is_eic_approved else "needs_revision"
            compact_checklist = [
                {
                    "id": str(ci.get("id") or ""),
                    "role": str(ci.get("role") or ""),
                    "category": str(ci.get("category") or ci.get("badge") or ""),
                    "severity": str(ci.get("severity") or ""),
                    "title": str(ci.get("title") or "")[:120],
                    "rewrite_directive": str(ci.get("directive") or ci.get("rewrite_directive") or "")[:200],
                }
                for ci in (audit.get("combined_checklist") or audit.get("checklist") or [])[:10]
                if isinstance(ci, Mapping)
            ]
            rev_payload = {
                "chapter_id": cid_sync,
                "status": next_rev_status,
                "verdict": str((audit.get("executive_editor") or {}).get("verdict") or ("approve" if is_eic_approved else "revise")),
                "score": int(audit["total_score"]),
                "grade": str(audit.get("grade") or ("A" if is_eic_approved else "C")),
                "blocking": [] if is_eic_approved else compact_checklist,
                "warnings": [],
                "checked_at": checked_at,
                "source_hash": chapter_dict["body_hash"],
                "fingerprint": initial_review,
                "review_kind": "studio_editorial_eic",
                "verdict_headline": str(audit.get("verdict_headline") or ""),
                "summary": str(audit.get("verdict_summary") or audit.get("verdict_headline") or "")[:280],
                "checks": {
                    "characters": int((audit.get("metrics") or {}).get("net_chars") or 0),
                    "semantic_review_issues": len(sem_gate.get("issues") or []),
                },
            }
            cur_upd = conn.execute(
                "UPDATE app_chapter_meta SET review_status = ?, review_json = ?, reviewed_at = ?, updated_at = ? "
                "WHERE chapter_id = ?",
                (next_rev_status, service.json_text(rev_payload), checked_at, checked_at, cid_sync),
            )
            if cur_upd.rowcount == 0:
                conn.execute(
                    "INSERT OR IGNORE INTO app_chapter_meta(chapter_id, status, review_status, review_json, reviewed_at, updated_at) "
                    "VALUES(?, '草稿', ?, ?, ?, ?)",
                    (cid_sync, next_rev_status, service.json_text(rev_payload), checked_at, checked_at),
                )
            chapter_review_sync = {
                "chapter_id": cid_sync,
                "review_status": next_rev_status,
                "reviewed_at": checked_at,
                "review": rev_payload,
            }
        else:
            conn.rollback()
    resp_payload: dict[str, Any] = {"ok": True, "audit": audit}
    if chapter_review_sync is not None:
        resp_payload["chapter_review"] = chapter_review_sync
    return handler.send_json(200, resp_payload)


def editorial_rewrite(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("返修请求必须为 JSON 对象")
    task_name = str(data.get("task") or "continue").strip().lower()
    if task_name not in {"continue", "polish"}:
        raise ValueError("靶向返修仅支持正文续写（continue）或局部润色（polish）")
    chapter_id = data.get("chapter_id")
    if chapter_id:
        chapter_id = service.checked_id(chapter_id, "chapter id")
    chapter_obj, prev_ch_rw, _, _ = studio._single_chapter_bundle(conn, service, pid, bid, chapter_id)
    if chapter_obj is None:
        raise ValueError("请先创建章节后再执行返修" if not chapter_id else "目标章节不存在或已删除")
    chapter_id = chapter_obj["id"]

    rejected_text = str(data.get("rejected_text") or "").strip()
    notes = str(data.get("notes") or "").strip()
    author_note = str(data.get("author_note") or "").strip()
    if not notes and not author_note:
        raise ValueError("请至少提供一条编辑部审核意见或作者返修要求")
    raw_keep = data.get("keep_strengths")
    keep_list = [str(x).strip()[:140] for x in raw_keep[:4] if str(x).strip()] if isinstance(raw_keep, list) else []
    prev_score = data.get("previous_score")
    round_index = max(1, min(10, int(data.get("round_index") or 2)))

    quota = service.ai_quota_snapshot(conn)
    settings_payload = moyu_model_connections._payload(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    writer_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload,
        role_routing.get("writer_connection_id", ""),
        task_name, moyu_model_connections,
    )
    if not writer_cfg:
        if role_routing.get("writer_connection_id"):
            raise ValueError("编辑部指定的写作连接已失效，请重新测试或重新选择模型。")
        writer_cfg = service.ai_task_settings(service.ai_settings(conn), task_name)
    if quota["enforced"] and quota["remaining_runs"] <= 0 and writer_cfg.get("base_url"):
        return handler.send_json(429, {"error": "daily AI quota exhausted", "quota": quota})

    source = service.candidate_source(conn, task_name, chapter_obj, data.get("source"))
    is_replace = bool(source and source.get("mode") == "replace")
    sel_quote = str((source.get("range") or {}).get("quote") or "") if is_replace else ""
    sel_chars = len(re.sub(r"\s+", "", sel_quote)) if sel_quote else 0
    selection = (
        {
            "range": source["range"],
            "revision_id": source["source_revision_id"],
            "chapter_hash": source["source_body_hash"],
        }
        if source and task_name == "polish"
        else None
    )
    # 不含硬字数正则触发词的纯净 instruction，防止原生 /apply 的字数合同误拦（完整总编军令见 frozen_request 消息顶部）
    safe_preview = (
        re.sub(
            r"\d+\s*(?:[-–—~～至到]\s*\d+\s*)?[万千百十]?字(?:左右|上下|以内|以上)?",
            "约定篇幅",
            author_note[:240],
        )
        if author_note
        else "逐条落实总编退稿返修军令，守住原有亮点与选区篇幅边界"
    )
    clean_instruction = f"按 AI 编辑部第 {round_index} 轮总编返修施工单重写：{safe_preview}"[:400]
    material_controls = data["material_controls"] if isinstance(data.get("material_controls"), dict) else None
    retrieval_profile = service.normalize_context_profile(data.get("retrieval_profile"))
    context, _ = service.ai_context(
        conn, chapter_id, material_controls, retrieval_profile,
        instruction=clean_instruction, task=task_name, selection=selection,
    )
    context["_source"] = source

    # 读取项目档案、总纲与核心设定卡，确保 AI 作者绝不编造虚假规则
    studio._ensure_project_profile_schema(conn)
    prof_row = conn.execute(
        "SELECT pov FROM app_studio_project_profile WHERE project_id = ?",
        (pid,),
    ).fetchone()
    pov_rule = str(chapter_obj.get("pov") or (prof_row["pov"] if prof_row else "") or "严格沿用原稿视角")
    rw_charter_txt = studio._build_charter_runtime_directive(
        studio._read_project_charter(conn, pid, bid),
        task=task_name,
        moyu_prompt_templates=moyu_prompt_templates,
    )
    rw_ord_map = studio._active_chapter_ordinal_map(conn, pid, bid)
    rw_allowed_eids = studio._resolve_allowed_entity_ids(
        conn,
        pid,
        bid,
        current_chapter_id=chapter_id,
        current_ordinal=rw_ord_map.get(str(chapter_id)),
        allow_future=False,
    )
    rec_rows = conn.execute(
        "SELECT e.id, e.kind, e.canonical_name, COALESCE(m.description, '') AS description "
        "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
        "WHERE e.project_id = ? AND e.status != 'archived' LIMIT 40",
        (pid,),
    ).fetchall()
    canon_str = "\n".join(
        f"- [{r['kind']}] {r['canonical_name']}：{' '.join(str(r['description'] or '').split())[:140]}"
        for r in rec_rows
        if r["canonical_name"] and (rw_allowed_eids is None or str(r["id"]) in rw_allowed_eids)
    )[:3000] or "（沿用现有章节设定）"
    bp_row = conn.execute(
        "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
        (pid, bid),
    ).fetchone()
    bp_brief = ""
    if bp_row and bp_row["payload_json"]:
        try:
            bp_obj = json.loads(bp_row["payload_json"])
            bp_brief = f"全书总纲：{str(bp_obj.get('premise') or '')[:220]}\n叙事铁律：{str(bp_obj.get('contract') or '')[:220]}"
        except (TypeError, json.JSONDecodeError):
            bp_brief = ""

    if is_replace and sel_chars > 0:
        low_b = max(30, int(round(sel_chars * 0.78)))
        high_b = max(sel_chars + 70, int(round(sel_chars * 1.45)))
        scope_rule = (
            f"【局部选区铁律】你现在只能精修用户划选的那一段原文（原选区约 {sel_chars} 字），"
            f"输出篇幅请紧贴原选区（约 {low_b}–{high_b} 字），确保能无缝嵌回原句位置！严禁往后续写新场景或后续剧情！"
        )
    else:
        scope_rule = (
            "【正文章节铁律】承接本章已有正文尾部继续推进，紧扣本章目标与场景脉络，"
            "开篇直入冲突、中段博弈推进、章末留硬悬念钩子。"
        )

    from . import moyu_studio_style as _msty_rw
    rw_sctx = studio._read_project_style_context(conn, pid, bid)
    voice_rw = rw_sctx["voice_profile"]
    rw_style_dir = _msty_rw.build_writing_style_directive(
        task=task_name,
        voice_profile=voice_rw,
        platform=rw_sctx["platform"],
        genre=rw_sctx["genre"],
        channel=rw_sctx["channel"],
        summary=rw_sctx["summary"],
        tags=rw_sctx["tags"],
        polish_mode=studio._detect_polish_submode(author_note or notes) if is_replace else "",
    )
    rw_anti_spoiler = ""
    try:
        all_chs_rw = service.chapter_rows(conn)
        bp_rw = moyu_workspace.blueprint_row(conn, pid, bid).get("blueprint") or {}
        og_rw = moyu_studio_outline.build_chapter_anti_spoiler_and_guide(
            conn, pid, bid, chapter_obj, all_chs_rw, bp_rw
        )
        nb_rw = og_rw.get("next_chapter_boundary")
        if isinstance(nb_rw, Mapping) and (nb_rw.get("title") or nb_rw.get("goal")):
            rw_anti_spoiler = (
                f"【下一章防剧透红线（绝对禁写区）】下章《{nb_rw.get('title') or ''}》规划：{str(nb_rw.get('goal') or '')[:200]}。"
                "本次返修严禁提前写穿下一章剧情或抢跑下章突破！\n"
            )
    except Exception:
        rw_anti_spoiler = ""
    sys_prompt = (
        "你是【墨屿 AI 编辑部】的主笔 AI 作者，正在执行【总编督办退稿返修】任务。\n"
        "【最高优先级】下方《总编退稿返修军令》与作者钦定批注的优先级高于一切！你必须逐条彻底解决被点名批评的每一项问题（包括物理空间逻辑穿帮、私自编造设定、AI 塑料套话、拍电报碎句、人称串台、选区越界），绝不允许换几个近义词敷衍交差！\n"
        + (f"{rw_charter_txt}\n" if rw_charter_txt else "")
        + (f"{rw_style_dir}\n" if rw_style_dir else "")
        + rw_anti_spoiler
        + f"【叙事视角铁律】{pov_rule}\n"
        f"{scope_rule}\n"
        "【设定忠实红线】严禁私自发明原设定库没有的系统新规、惩罚倒计时或新设定名词！\n"
        "【纯净输出】禁止输出思考过程、审稿回复、修改说明、标题或代码围栏，只直接输出返修后的纯净小说正文。"
    )

    chapter_tail = str(chapter_obj.get("body") or "")[-1400:]
    user_parts = [
        f"【当前章节】《{chapter_obj.get('title') or ''}》",
        f"【本章目标】{str(chapter_obj.get('chapter_goal') or '紧承上文自然推进')[:260]}",
    ]
    if bp_brief:
        user_parts.append(bp_brief)
    user_parts.append(f"【已确认世界观与人物设定】\n{canon_str}")
    prev_ctx_lines: list[str] = []
    for pch in (context.get("previous_chapters") or [])[-2:]:
        if isinstance(pch, Mapping):
            pt = str(pch.get("title") or "").strip()
            pe = str(pch.get("excerpt") or pch.get("body") or "").strip()[-700:]
            if pt or pe:
                prev_ctx_lines.append(f"- 《{pt}》：{pe}")
    if (not prev_ctx_lines or sum(len(x) for x in prev_ctx_lines) < 220) and prev_ch_rw is not None and prev_ch_rw.get("body"):
        prev_ctx_lines.append(f"- 《{prev_ch_rw.get('title') or ''}》末尾：…{str(prev_ch_rw['body'])[-700:]}")
    if prev_ctx_lines:
        user_parts.append("【前文与近章衔接（返修严禁与前章事件/状态矛盾）】\n" + "\n".join(prev_ctx_lines))
    mem_lines: list[str] = []
    for cm in (context.get("confirmed_memory") or [])[:10]:
        if isinstance(cm, Mapping):
            mn = str(cm.get("name") or cm.get("entity_name") or "").strip()
            mt = str(cm.get("note") or cm.get("text") or cm.get("summary") or "").strip()[:120]
            if mn or mt:
                mem_lines.append(f"- {mn}：{mt}" if mn else f"- {mt}")
    if mem_lines:
        user_parts.append("【已确认正典记忆与人物状态】\n" + "\n".join(mem_lines))
    rw_bible_snap = studio._build_story_bible_snapshot(
        conn, service, pid, bid,
        current_chapter_id=chapter_id,
        allow_future=False,
    )
    rw_bible_txt = studio._format_story_bible_text(rw_bible_snap, max_chars=1000 if is_replace else 2200)
    if rw_bible_txt:
        user_parts.append(f"【全书世界活账本（返修严禁违背人物状态/敌友关系/时间线/未回收伏笔）】\n{rw_bible_txt}")
    if is_replace and sel_quote:
        user_parts.append(f"【必须原地替换的选区原文（约 {sel_chars} 字）】\n<<<\n{sel_quote}\n>>>")
    elif chapter_tail:
        user_parts.append(f"【本章已有正文末尾（请紧接此处，切勿重复已写段落）】\n<<<\n{chapter_tail}\n>>>")
    if rejected_text:
        score_tag = f"（上稿得分 {prev_score}/100）" if isinstance(prev_score, int) else ""
        rej_excerpt = studio._sample_audit_excerpt(rejected_text) if len(rejected_text) > 4500 else rejected_text
        user_parts.append(
            f"【第 {max(1, round_index - 1)} 稿被退回草稿{score_tag}（仅作靶向动刀参考，必须彻底修掉其中被批的问题句）】\n"
            f"<<<\n{rej_excerpt}\n>>>"
        )
    if keep_list:
        user_parts.append("【总编指定保留的亮点】\n" + "\n".join(f"- {k}" for k in keep_list))
    user_parts.append(f"【总编退稿返修军令与整改清单（必须 100% 落实）】\n{notes[:1850]}")
    if author_note:
        user_parts.append(f"【人类作者钦定修改意见（最高优先）】\n{author_note[:500]}")
    user_parts.append("请现在直接输出返修后的纯净小说正文：")
    user_prompt = "\n\n".join(user_parts)

    eff_max_tokens = service.ai_output_limit(data.get("max_tokens", service._UNSET), writer_cfg, task=task_name)
    rw_model_chk = str(writer_cfg.get("model") or "")
    if rw_model_chk:
        rw_caps = moyu_provider.resolve_model_capabilities(
            rw_model_chk,
            base_url=str(writer_cfg.get("base_url") or ""),
        )
        rw_cap_out = int((rw_caps or {}).get("max_output_tokens") or 0)
        if rw_cap_out >= 1024 and eff_max_tokens > rw_cap_out:
            eff_max_tokens = rw_cap_out
    frozen_payload = None
    if writer_cfg.get("base_url") and writer_cfg.get("model"):
        conn_opts = moyu_settings._connection_options(writer_cfg)
        prep_cfg = {
            **writer_cfg,
            "task_models": {},
            "parameters": {},
            "task_parameters": {},
            "task_max_tokens": {},
            **conn_opts,
        }
        rw_proto = str(writer_cfg.get("api_protocol") or "chat_completions")
        rw_model = str(writer_cfg.get("model") or "")
        user_base_params = dict(writer_cfg.get("parameters") or {})
        user_task_params = dict((writer_cfg.get("task_parameters") or {}).get(task_name) or {})
        merged_user_params = {**user_base_params, **user_task_params}
        if voice_rw.get("auto_temp_enabled", True) and "temperature" not in user_task_params:
            rw_samp = _msty_rw.resolve_task_sampling_overrides(
                task=task_name,
                api_protocol=rw_proto,
                voice_profile=voice_rw,
                platform=rw_sctx["platform"],
                genre=rw_sctx["genre"],
                channel=rw_sctx["channel"],
                summary=rw_sctx["summary"],
                tags=rw_sctx["tags"],
                model=rw_model,
                existing_params=merged_user_params,
            )
            if not rw_samp:
                rw_samp = _msty_rw.resolve_safe_sampling_params(
                    task=task_name,
                    raw_temp=0.88 if is_replace else 1.12,
                    raw_fp=0.14 if not is_replace else 0.0,
                    api_protocol=rw_proto,
                    model=rw_model,
                    existing_params=merged_user_params,
                )
            rw_samp = {**merged_user_params, **rw_samp} if rw_samp else dict(merged_user_params)
        else:
            rw_samp = dict(merged_user_params)
        rw_fam = _msty_rw._detect_model_family(rw_model, rw_proto)
        rw_is_pure = rw_fam in {"openai_reasoning", "deepseek_reasoning"}
        rw_strip = set()
        if rw_proto == "responses":
            rw_strip = {"presence_penalty", "frequency_penalty", "seed", "stop", "thinking"}
        elif rw_proto == "anthropic_messages":
            rw_strip = {"presence_penalty", "frequency_penalty", "seed", "stop", "thinking", "reasoning_effort"}
        elif rw_proto == "chat_completions" and (
            rw_is_pure
            or rw_fam in {"gemini", "claude"}
            or not _msty_rw._supports_chat_thinking_switch(rw_model, rw_fam)
        ):
            rw_strip = {"thinking", "reasoning_effort"}
        if rw_is_pure:
            rw_strip |= {"temperature", "top_p", "frequency_penalty", "presence_penalty"}
            prep_cfg.pop("temperature", None)
            prep_cfg["_omit_default_temperature"] = True
        elif rw_fam in {"claude", "gemini", "deepseek_thinking"}:
            rw_strip |= {"frequency_penalty"}
        if isinstance(prep_cfg.get("parameters"), Mapping):
            prep_cfg["parameters"] = {
                k: v for k, v in prep_cfg["parameters"].items() if k not in rw_strip
            }
        if isinstance(prep_cfg.get("task_parameters"), Mapping):
            prep_cfg["task_parameters"] = {
                str(tk): ({k: v for k, v in tv.items() if k not in rw_strip} if isinstance(tv, Mapping) else tv)
                for tk, tv in prep_cfg["task_parameters"].items()
            }
        for bad_rw_k in rw_strip:
            rw_samp.pop(bad_rw_k, None)
        if rw_fam == "claude" and rw_samp.get("top_p") is not None and "temperature" not in user_task_params:
            g_rw_t = merged_user_params.get("temperature")
            if g_rw_t is None or (isinstance(g_rw_t, (int, float)) and abs(float(g_rw_t) - 0.65) < 1e-6):
                rw_samp.pop("temperature", None)
                if isinstance(prep_cfg.get("parameters"), dict):
                    prep_cfg["parameters"].pop("temperature", None)
                prep_cfg.pop("temperature", None)
                prep_cfg["_omit_default_temperature"] = True
        if (rw_proto == "anthropic_messages" or rw_fam == "claude") and not rw_is_pure:
            if isinstance(rw_samp.get("temperature"), (int, float)):
                rw_samp["temperature"] = max(0.0, min(1.0, float(rw_samp["temperature"])))
            if isinstance(prep_cfg.get("parameters"), dict) and isinstance(prep_cfg["parameters"].get("temperature"), (int, float)):
                prep_cfg["parameters"]["temperature"] = max(0.0, min(1.0, float(prep_cfg["parameters"]["temperature"])))
        messages = [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_prompt},
        ]
        frozen_payload = moyu_provider.prepare_chat_request(
            prep_cfg,
            messages,
            task=task_name,
            response_format="text",
            max_tokens=service.ai_output_limit(eff_max_tokens),
            stream=True,
            parameters=rw_samp,
        )["payload"]

    queued = service.create_ai_job(
        conn,
        task_name,
        context,
        clean_instruction,
        "text",
        eff_max_tokens,
        provider_config=writer_cfg,
        frozen_request=frozen_payload,
    )
    conn.commit()
    service.start_ai_worker(queued["id"])
    return handler.send_json(202, {
        "ok": True,
        "job": queued,
        "model_used": str(writer_cfg.get("model") or ""),
        "round_index": round_index,
    })
