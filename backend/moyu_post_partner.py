"""创作台写入请求 · 写作搭档、提案与大纲。书库操作由入口统一提交或撤销。"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from . import (
    moyu_model_connections,
    moyu_provider,
    moyu_studio_outline,
    moyu_studio_partner,
)
from . import moyu_studio_ext as studio


def partner_prefs(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    try:
        saved_prefs = moyu_studio_partner.save_partner_prefs(conn, pid, bid, data, service.now())
    except moyu_studio_partner.PartnerPrefsConflict as exc:
        return handler.send_json(409, {"error": str(exc), "prefs": exc.prefs})
    return handler.send_json(200, {
        "ok": True,
        "prefs": saved_prefs,
        "models": moyu_studio_partner.list_partner_models(
            conn, pid, moyu_model_connections, is_synthetic_cfg=studio._is_synthetic_test_config
        ),
        "capabilities": moyu_studio_partner.partner_capabilities(),
        "has_named_connections": bool(
            (moyu_model_connections._payload(conn, pid) or {}).get("connections")
        ),
    })


def partner_context_preview(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    ctx = moyu_studio_partner.build_partner_context(
        conn, service, pid, bid,
        session_id=str(data.get("session_id") or ""),
        focus=data["focus"] if isinstance(data.get("focus"), Mapping) else {},
        chapter_id=str(data.get("chapter_id") or ""),
        include_chapter=bool(data.get("include_chapter", True)),
        mention_refs=data["mention_refs"] if isinstance(data.get("mention_refs"), list) else [],
        references=data["references"] if isinstance(data.get("references"), list) else [],
        audit_context=data["audit_context"] if isinstance(data.get("audit_context"), Mapping) else None,
        execution_mode=str(data.get("execution_mode")) if data.get("execution_mode") is not None else None,
    )
    return handler.send_json(200, {
        "ok": True,
        "focus_label": ctx["focus_label"],
        "total_chars": ctx["total_chars"],
        "summary_items": ctx["summary_items"],
        "execution_mode": ctx["execution_mode"],
        "capabilities": ctx["capabilities"],
        "anti_spoiler_active": bool(ctx.get("anti_spoiler_active")),
        "anti_spoiler_label": str(ctx.get("anti_spoiler_label") or ""),
        "preview_text": ctx["system_prompt"][:12000],
    })


def partner_finalize(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    res = moyu_studio_partner.finalize_focus_from_session(
        conn=conn,
        service=service,
        moyu_provider=moyu_provider,
        moyu_model_connections=moyu_model_connections,
        call_conception_llm=studio._call_conception_llm,
        resolve_role_cfg=studio._resolve_role_runtime_config,
        read_role_routing=studio._read_role_routing,
        is_synthetic_cfg=studio._is_synthetic_test_config,
        pid=pid,
        bid=bid,
        data=data,
    )
    return handler.send_json(200, res)


def partner_proposals_batch_apply(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    ids = data["proposal_ids"] if isinstance(data.get("proposal_ids"), list) else []
    res = moyu_studio_partner.batch_apply_partner_proposals(conn, service, pid, bid, ids)
    return handler.send_json(200, res)


def partner_proposals_apply(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    parsed = request.parsed
    data = request.data
    prop_id = parsed.path[len("/api/studio/partner/proposals/"):-len("/apply")].strip("/")
    res = moyu_studio_partner.apply_partner_proposal(
        conn, service, pid, bid, prop_id, data if isinstance(data, Mapping) else {}
    )
    return handler.send_json(200, res)


def partner_proposals_rollback(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    parsed = request.parsed
    prop_id = parsed.path[len("/api/studio/partner/proposals/"):-len("/rollback")].strip("/")
    res = moyu_studio_partner.rollback_partner_proposal(conn, service, pid, bid, prop_id)
    return handler.send_json(200, res)


def partner_proposals_dismiss(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    parsed = request.parsed
    prop_id = parsed.path[len("/api/studio/partner/proposals/"):-len("/dismiss")].strip("/")
    res = moyu_studio_partner.dismiss_partner_proposal(conn, pid, bid, prop_id, service.now())
    return handler.send_json(200, res)


def partner_tx_rollback(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    parsed = request.parsed
    tx_id = parsed.path[len("/api/studio/partner/tx/"):-len("/rollback")].strip("/")
    if not isinstance(request.data, dict):
        raise ValueError("撤销参数无效，请刷新后重试。")
    res = moyu_studio_partner.rollback_partner_tx(
        conn, service, pid, bid, tx_id, expected_op_count=request.data.get("expected_op_count"),
    )
    return handler.send_json(200, res)


def partner_chapters_apply_patches(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    cid = str(data.get("chapter_id") or "").strip()
    patches = data["patches"] if isinstance(data.get("patches"), list) else []
    res = moyu_studio_partner.apply_prose_patches_to_chapter(
        conn, service, pid, bid, cid, patches, review=data,
    )
    if not res["tx_id"]:
        now_ts = service.now()
        title_p = "正文逐条改稿"
        tx_id_created = moyu_studio_partner._create_tx_row(conn, pid, bid, "", "", "propose", title_p, now_ts)
        moyu_studio_partner._append_tx_op(
            conn, tx_id_created, pid, bid, 1,
            {"tool_name": "edit_chapter_prose", "target_kind": "chapter", "target_id": cid, "action": "edit_prose", "risk_level": "L2", "title": title_p},
            {"kind": "chapter_body_or_meta", "chapter_id": cid, "before": {"body": res.get("before_body", "")}},
            {"applied_count": res["applied_count"]},
            now_ts,
        )
        res["tx_id"] = tx_id_created
    res.pop("before_body", None)
    return handler.send_json(200, res)


def partner_sessions_rename(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    parsed = request.parsed
    data = request.data
    sid = parsed.path[len("/api/studio/partner/sessions/"):-len("/rename")].strip("/")
    title = str((data or {}).get("title") or "") if isinstance(data, Mapping) else ""
    res = moyu_studio_partner.rename_partner_session(conn, pid, bid, sid, title, service.now())
    return handler.send_json(200, res)


def outline_volume_guide(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("卷纲参数必须为 JSON 对象")
    if "expected_guide" in data and not moyu_studio_outline.detail_unchanged(
        conn, pid, bid, "guide", str(data.get("volume_id") or ""), data["expected_guide"],
    ):
        return handler.send_json(409, {"error": "写作指南已有其他修改，请重新打开分卷核对草稿"})
    saved_guide = moyu_studio_outline.save_volume_guide(
        conn, pid, bid, str(data.get("volume_id") or ""), data, service.now()
    )
    stages = moyu_studio_outline.volume_stages(conn, pid, bid, saved_guide["volume_id"])
    return handler.send_json(200, {"ok": True, "volume_guide": saved_guide, "stages": stages})


def outline_volume_guide_generate(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    res = moyu_studio_outline.generate_volume_guide_with_llm(
        conn=conn,
        service=service,
        moyu_provider=moyu_provider,
        moyu_model_connections=moyu_model_connections,
        call_conception_llm=studio._call_conception_llm,
        resolve_role_cfg=studio._resolve_role_runtime_config,
        read_role_routing=studio._read_role_routing,
        is_synthetic_cfg=studio._is_synthetic_test_config,
        pid=pid,
        bid=bid,
        volume_id=str(data.get("volume_id") or ""),
        user_hint=str(data.get("hint") or ""),
        force_offline=bool(data.get("force_offline", False)),
    )
    res["stages"] = moyu_studio_outline.volume_stages(conn, pid, bid, res["volume_guide"]["volume_id"])
    return handler.send_json(200, res)


def outline_stages_save(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("阶段参数必须为 JSON 对象")
    stages = data.get("stages")
    replace_all = data.get("replace_all", False)
    if not isinstance(stages, list) or not isinstance(replace_all, bool):
        raise ValueError("阶段列表必须是数组，全部替换开关必须为布尔值")
    append = data.get("append_default", False)
    if not isinstance(append, bool):
        raise ValueError("追加阶段开关必须为布尔值")
    if append and (replace_all or stages or not isinstance(data.get("expected_stages"), list)):
        raise ValueError("追加空白阶段前请重新读取原卷阶段")
    if "expected_stages" in data and not moyu_studio_outline.detail_unchanged(
        conn, pid, bid, "stages", str(data.get("volume_id") or ""), data["expected_stages"],
    ):
        return handler.send_json(409, {"error": "本卷阶段已有其他修改，请重新打开核对草稿"})
    volume_id = str(data.get("volume_id") or "").strip()
    if append:
        # detail_unchanged 已取得写锁。在同一事务里读取前卷进度和本卷剩余阶段。
        row = service.workspace.blueprint_row(conn, pid, bid)
        version = data.get("expected_blueprint_version")
        if type(version) is not int or version != row["version"]:
            return handler.send_json(409, {"error": "分卷目录已变化，请重新打开核对后再新增阶段"})
        volumes = row["blueprint"].get("volumes") or []
        if not volume_id or not any(isinstance(v, Mapping) and v.get("id") == volume_id for v in volumes):
            return handler.send_json(409, {"error": "分卷已不存在，请刷新目录后重试"})
        meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
        existing = meta["stages_by_volume"].get(volume_id, [])
        first = moyu_studio_outline.volume_start_chapter(volumes, volume_id, meta)
        start = max(first, 1 + max((s["end_chapter"] for s in existing), default=0))
        index = 1 + max((s["stage_index"] for s in existing), default=0)
        stages = [{"stage_index": index, "stage_name": f"阶段 {index}", "pacing_role": "推进阶段",
                   "start_chapter": start, "end_chapter": start + 9}]
    stages_saved = moyu_studio_outline.save_volume_stages(
        conn, pid, bid, volume_id, stages, service.now(), replace_all=replace_all,
    )
    return handler.send_json(200, {"ok": True, "stages": stages_saved})


def outline_stages_delete(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    if "expected_stage" in data and not moyu_studio_outline.detail_unchanged(
        conn, pid, bid, "stage", str(data.get("stage_id") or ""), data["expected_stage"],
    ):
        return handler.send_json(409, {"error": "阶段已变化，未执行删除，请重新打开核对"})
    deleted = moyu_studio_outline.delete_volume_stage(
        conn, pid, bid, str(data.get("stage_id") or "")
    )
    return handler.send_json(200, {"ok": True, "deleted": deleted})


def outline_stages_generate(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    # 先核对作者确认替换的内容。未携带原值的旧版仍可按原请求格式调用。
    vid = str(data.get("volume_id") or "")
    for kind in ("stages", "stage_links", "guide"):
        key = "expected_" + kind
        if key in data and not moyu_studio_outline.detail_unchanged(conn, pid, bid, kind, vid, data[key]):
            return handler.send_json(409, {"error": "本卷阶段、章纲关联或指南已有其他修改，请重新打开核对"})
    res = moyu_studio_outline.generate_volume_stages_with_llm(
        conn=conn,
        service=service,
        moyu_provider=moyu_provider,
        moyu_model_connections=moyu_model_connections,
        call_conception_llm=studio._call_conception_llm,
        resolve_role_cfg=studio._resolve_role_runtime_config,
        read_role_routing=studio._read_role_routing,
        is_synthetic_cfg=studio._is_synthetic_test_config,
        pid=pid,
        bid=bid,
        volume_id=vid,
        stage_count=int(data.get("stage_count") or 4),
        chapters_per_stage=int(data.get("chapters_per_stage") or 10),
        user_hint=str(data.get("hint") or ""),
        force_offline=bool(data.get("force_offline", False)),
    )
    return handler.send_json(200, res)


def outline_stage_audit(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    res = moyu_studio_outline.audit_volume_stage(
        conn=conn,
        service=service,
        moyu_provider=moyu_provider,
        moyu_model_connections=moyu_model_connections,
        call_conception_llm=studio._call_conception_llm,
        resolve_role_cfg=studio._resolve_role_runtime_config,
        read_role_routing=studio._read_role_routing,
        is_synthetic_cfg=studio._is_synthetic_test_config,
        pid=pid,
        bid=bid,
        stage_id=str(data.get("stage_id") or ""),
        force_offline=bool(data.get("force_offline", False)),
    )
    return handler.send_json(200, res)


def outline_chapter_ext(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    raw_items: list[Mapping[str, Any]] = data["items"] if isinstance(data.get("items"), list) else [data]
    for item in raw_items:
        if isinstance(item, Mapping) and "expected_ext" in item and not moyu_studio_outline.detail_unchanged(
            conn, pid, bid, "extension", str(item.get("plan_id") or ""), item["expected_ext"],
        ):
            return handler.send_json(409, {"error": "章纲扩展已有其他修改，请重新打开核对草稿"})
        if isinstance(item, Mapping) and not moyu_studio_outline.chapter_stage_available(conn, pid, bid, item):
            return handler.send_json(409, {"error": "所选阶段已变化，未写入本次扩展。请重新打开章纲并核对阶段"})
    saved_exts = moyu_studio_outline.save_chapter_plan_exts(
        conn, pid, bid, raw_items, service.now()
    )
    return handler.send_json(200, {"ok": True, "items": saved_exts})


def outline_wizard_import(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    res = moyu_studio_outline.import_wizard_outline_ext(
        conn, pid, bid, data, service.now(), require_saved_volume=True
    )
    return handler.send_json(200, {"ok": True, **res})


def outline_chapter_plan_materialize(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    res = moyu_studio_outline.materialize_single_chapter_plan(
        conn,
        service,
        pid,
        bid,
        str(data.get("volume_id") or ""),
        str(data.get("plan_id") or ""),
    )
    return handler.send_json(200, res)
