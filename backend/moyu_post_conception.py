"""创作台写入请求 · 开书向导与立项。书库操作由入口统一提交或撤销。"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from datetime import datetime, timedelta, timezone
from typing import Any

from . import (
    moyu_model_connections,
    moyu_prompt_templates,
    moyu_provider,
    moyu_studio_outline,
    moyu_workspace,
)
from . import moyu_studio_ext as studio


def conception_save_prompt(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    conn = request.conn
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    moyu_prompt_templates.check_prompt_revision(conn, handler.headers.get("X-Moyu-Prompt-Revision"))
    saved = studio._save_conception_prompts(conn, moyu_prompt_templates, data)
    saved["prompt_revision"] = moyu_prompt_templates.prompt_revision(conn)
    conn.commit()
    return handler.send_json(200, {"ok": True, **saved})


def conception_directions(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    title = str(data.get("title") or "").strip()[:100]
    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
    spec = data["spec"] if isinstance(data.get("spec"), Mapping) else {}
    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
    base_direction = data["base_direction"] if isinstance(data.get("base_direction"), Mapping) else None
    regenerate_mode = str(data.get("regenerate_mode") or "fresh").strip()
    if regenerate_mode not in {"fresh", "from_edits", "polish_current"}:
        regenerate_mode = "fresh"
    is_polish_one = regenerate_mode == "polish_current" and bool(base_direction)
    preset = studio._get_conception_preset(data.get("preset_id"))
    custom_prompts = studio._merge_saved_conception_prompts(
        conn, moyu_prompt_templates,
        data["custom_prompts"] if isinstance(data.get("custom_prompts"), Mapping) else {},
    )
    force_offline = bool(data.get("force_offline", False))
    force_ai = bool(data.get("force_ai", False))
    sys_prompt, user_prompt = studio._build_conception_directions_messages(
        title=title, seed_idea=seed_idea, spec=spec, preset=preset, custom_prompts=custom_prompts,
        refinement_note=refinement_note, base_direction=base_direction, regenerate_mode=regenerate_mode,
    )
    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = studio._has_saved_db_model_settings(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    editor_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload,
        role_routing.get("editor_connection_id", ""),
        "brainstorm", moyu_model_connections,
    )
    use_ai = (not force_offline) and bool(editor_cfg) and (
        force_ai or not studio._is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
    )
    conn.commit()
    if not use_ai:
        dirs = studio._build_offline_conception_directions(
            title=title, seed_idea=seed_idea, spec=spec,
            base_direction=base_direction, refinement_note=refinement_note,
            regenerate_mode=regenerate_mode,
        )
        if is_polish_one and dirs:
            dirs = [dirs[0]]
        return handler.send_json(200, {
            "ok": True,
            "source": "offline",
            "model_used": "",
            "notice": "",
            "locked_anchors": dirs[0].get("locked_anchors") if dirs else {},
            "compiled_prompt": {"system": sys_prompt, "user": user_prompt},
            "directions": dirs,
        })
    assert editor_cfg is not None
    ai_telemetry: dict[str, Any] = {}
    from . import moyu_studio_style as _msty_dir
    dir_safe = _msty_dir.resolve_safe_sampling_params(
        task="polish" if is_polish_one else "continue",
        raw_temp=0.68 if is_polish_one else 0.80,
        raw_fp=0.0,
        api_protocol=str(editor_cfg.get("api_protocol") or "chat_completions"),
        model=str(editor_cfg.get("model") or ""),
        existing_params=editor_cfg["parameters"] if isinstance(editor_cfg.get("parameters"), Mapping) else None,
    )
    dir_temp = float(dir_safe["temperature"]) if "temperature" in dir_safe else (0.68 if is_polish_one else 0.78)
    parsed_obj, raw_text = studio._call_conception_llm(
        moyu_provider, editor_cfg, sys_prompt, user_prompt,
        preferred_max_tokens=8192 if is_polish_one else 12288,
        temperature=dir_temp, idle_timeout=150, total_timeout=300,
        stage_label="directions_polish" if is_polish_one else "directions",
        telemetry_out=ai_telemetry,
        task="brainstorm", service=service, pid=pid, bid=bid,
    )
    raw_list = parsed_obj.get("directions") if isinstance(parsed_obj, dict) and isinstance(parsed_obj.get("directions"), list) else []
    notice = ""
    if not raw_list:
        salvaged = studio._salvage_json_objects_from_array(raw_text, "directions")
        if salvaged:
            raw_list = salvaged
            notice = f"已自动抢救出 {len(salvaged)} 套完整立项方案。"
    if not raw_list:
        raise ValueError("模型未返回有效的商业立项方案 JSON，请点重试或适当精简自定义提示词后再试")
    dirs = studio._normalize_conception_directions(
        raw_list, title=title, seed_idea=seed_idea, spec=spec,
        allow_offline_fallback=False,
        target_count=1 if is_polish_one else 3,
    )
    if not dirs:
        raise ValueError("模型返回的方向方案均缺少核心剧情字段，为防静默回落离线样板已中止，请点重试")
    padded_n = sum(1 for item in dirs if item.get("is_offline_pad"))
    if padded_n > 0 and not notice:
        notice = f"模型本轮产出 {len(dirs) - padded_n} 套有效方向，剩余 {padded_n} 套为备选参考，可点「换 3 个新方向」重新发散。"
    return handler.send_json(200, {
        "ok": True,
        "source": "ai",
        "model_used": str(editor_cfg.get("model") or ""),
        "telemetry": ai_telemetry,
        "notice": notice,
        "locked_anchors": dirs[0].get("locked_anchors") if dirs else {},
        "compiled_prompt": {"system": sys_prompt, "user": user_prompt},
        "directions": dirs,
    })


def conception_refresh_trends(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    channel_id = studio._resolve_channel_id(data)
    plat_id = studio._resolve_platform_id(data)
    raw_genre = str(data.get("genre") or "").strip()
    gc = studio._resolve_genre_charter(raw_genre, channel_id)
    # 确保频道与题材严格匹配，不串频
    channel_id = str(gc["channel"])
    force_offline = bool(data.get("force_offline", False))
    force_ai = bool(data.get("force_ai", False))
    do_reset = bool(data.get("reset", False))
    now_iso = datetime.now(timezone(timedelta(hours=8))).replace(microsecond=0).isoformat()
    cache_key = f"{channel_id}::{plat_id}::{gc['id']}"

    if do_reset:
        conn.commit()
        with studio._TREND_RADAR_LOCK:
            cache = studio._read_trend_radar_cache(service)
            entries = dict(cache.get("entries") or {})
            if raw_genre == "*":
                entries = {}
            else:
                entries.pop(cache_key, None)
            cache["entries"] = entries
            cache["updated_at"] = now_iso
            studio._write_trend_radar_cache(service, cache)
        ranked_matrix, ranked_gf_lib, trend_meta = studio._build_ranked_genre_catalog(service, platform_id=plat_id)
        target_entry = next((x for x in ranked_matrix if x["id"] == gc["id"]), None)
        return handler.send_json(200, {
            "ok": True,
            "source": "reset",
            "channel": channel_id,
            "platform": plat_id,
            "genre": gc["id"],
            "updated_at": now_iso,
            "notice": f"已重置【{gc['label']}】实时风口缓存并恢复默认热榜排序。",
            "added_sub_genres": [],
            "added_golden_fingers": [],
            "genre_entry": target_entry,
            "genre_matrix": ranked_matrix,
            "golden_finger_library": ranked_gf_lib,
            "trend_radar_meta": trend_meta,
        })

    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = studio._has_saved_db_model_settings(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    editor_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload,
        role_routing.get("editor_connection_id", ""),
        "brainstorm", moyu_model_connections,
    )
    use_ai = (not force_offline) and bool(editor_cfg) and (
        force_ai or not studio._is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
    )
    conn.commit()

    source = "curated_radar"
    model_used = ""
    notice = ""
    ai_error = ""
    degraded = False
    trend_telemetry: dict[str, Any] = {}
    wave_payload: dict[str, Any] | None = None
    if use_ai and editor_cfg is not None:
        try:
            t_sys, t_user = studio._build_trend_refresh_messages(channel_id, plat_id, gc)
            parsed_trend, _raw_t = studio._call_conception_llm(
                moyu_provider, editor_cfg, t_sys, t_user,
                preferred_max_tokens=4096, temperature=0.72, idle_timeout=90, total_timeout=150,
                stage_label="refresh_trends", telemetry_out=trend_telemetry,
                task="brainstorm", service=service, pid=pid, bid=bid,
            )
            wave_payload = studio._normalize_live_trend_payload(parsed_trend, channel_id, plat_id, gc)
            if wave_payload:
                source = "ai"
                model_used = str(editor_cfg.get("model") or "")
                notice = f"已由模型「{model_used or '当前规划模型'}」实时更新【{studio.PLATFORM_PROFILES[plat_id]['label']} · {gc['label']}】最新风口并按热度×推荐重排！"
            else:
                degraded = True
                ai_error = "模型返回内容未包含有效风口 JSON 字段"
                notice = f"⚠️ 在线模型未返回可解析的风口结构（{ai_error}），已透明降级为本地 2026 风口库更新【{gc['label']}】。"
        except Exception as exc:
            wave_payload = None
            degraded = True
            ai_error = str(exc)[:140]
            notice = f"⚠️ 在线模型实时风口调用失败（{ai_error}），已透明降级为本地 2026 风口库更新【{gc['label']}】。"

    if not wave_payload:
        wave_payload = studio._build_curated_live_trend_wave(channel_id, plat_id, gc)
        source = "curated_radar"
        if not notice:
            notice = f"已按本地 2026 当季风口雷达更新【{studio.PLATFORM_PROFILES[plat_id]['label']} · {gc['label']}】高热流派与金手指，并按综合分自动置顶！"

    with studio._TREND_RADAR_LOCK:
        cache = studio._read_trend_radar_cache(service)
        entries = dict(cache.get("entries") or {})
        entries[cache_key] = {
            "channel": channel_id,
            "platform": plat_id,
            "genre": gc["id"],
            "source": source,
            "model_used": model_used,
            "updated_at": now_iso,
            "trend_summary": wave_payload["trend_summary"],
            "sub_genres": wave_payload["sub_genres"],
            "golden_fingers": wave_payload["golden_fingers"],
        }
        cache["entries"] = entries
        cache["updated_at"] = now_iso
        studio._write_trend_radar_cache(service, cache)

    ranked_matrix, ranked_gf_lib, trend_meta = studio._build_ranked_genre_catalog(service, platform_id=plat_id)
    target_entry = next((x for x in ranked_matrix if x["id"] == gc["id"]), None)
    return handler.send_json(200, {
        "ok": True,
        "source": source,
        "model_used": model_used,
        "degraded": degraded,
        "ai_error": ai_error,
        "telemetry": trend_telemetry,
        "channel": channel_id,
        "platform": plat_id,
        "genre": gc["id"],
        "updated_at": now_iso,
        "trend_summary": wave_payload["trend_summary"],
        "notice": notice,
        "added_sub_genres": wave_payload["sub_genres"],
        "added_golden_fingers": wave_payload["golden_fingers"],
        "genre_entry": target_entry,
        "genre_matrix": ranked_matrix,
        "golden_finger_library": ranked_gf_lib,
        "trend_radar_meta": trend_meta,
    })


def conception_bible(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    direction = data["direction"] if isinstance(data.get("direction"), Mapping) else {}
    title = str(data.get("title") or direction.get("suggested_title") or "").strip()[:100] or "未命名长篇"
    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
    spec = data["spec"] if isinstance(data.get("spec"), Mapping) else {}
    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
    raw_counts = data["counts"] if isinstance(data.get("counts"), Mapping) else {}
    counts = {
        "volumes": max(1, min(200, int(raw_counts.get("volumes") or 1))),
        "chapters_per_volume": max(1, min(1000, int(raw_counts.get("chapters_per_volume") or 10))),
        "scenes_per_chapter": max(1, min(20, int(raw_counts.get("scenes_per_chapter") or 2))),
    }
    volume_offset = max(0, min(50, int(data.get("volume_offset") or 0)))
    preset = studio._get_conception_preset(data.get("preset_id"))
    custom_prompts = studio._merge_saved_conception_prompts(
        conn, moyu_prompt_templates,
        data["custom_prompts"] if isinstance(data.get("custom_prompts"), Mapping) else {},
    )
    force_offline = bool(data.get("force_offline", False))
    force_ai = bool(data.get("force_ai", False))
    sys_prompt, user_prompt = studio._build_conception_bible_messages(
        title=title, seed_idea=seed_idea, spec=spec, direction=direction,
        counts=counts, refinement_note=refinement_note, preset=preset, custom_prompts=custom_prompts,
    )
    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = studio._has_saved_db_model_settings(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    editor_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload,
        role_routing.get("editor_connection_id", ""),
        "outline", moyu_model_connections,
    )
    use_ai = (not force_offline) and bool(editor_cfg) and (
        force_ai or not studio._is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
    )
    conn.commit()
    if not use_ai:
        res = studio._normalize_conception_bible(
            None, title=title, seed_idea=seed_idea, spec=spec, direction=direction,
            counts=counts, volume_offset=volume_offset, moyu_workspace=moyu_workspace,
        )
        return handler.send_json(200, {
            "ok": True,
            "source": "offline",
            "model_used": "",
            "notice": "",
            "compiled_prompt": {"system": sys_prompt, "user": user_prompt},
            **res,
        })
    assert editor_cfg is not None
    bible_telemetry: dict[str, Any] = {}
    parsed_obj, raw_text = studio._call_conception_llm(
        moyu_provider, editor_cfg, sys_prompt, user_prompt,
        preferred_max_tokens=24576, temperature=0.62, idle_timeout=180, total_timeout=360,
        stage_label="bible", telemetry_out=bible_telemetry,
        task="outline", service=service, pid=pid, bid=bid,
    )
    notice = ""
    if parsed_obj is None:
        salvaged_cards = studio._salvage_json_objects_from_array(raw_text, "world_cards")
        salvaged_vols = studio._salvage_json_objects_from_array(raw_text, "volumes")
        if salvaged_cards or salvaged_vols:
            parsed_obj = {"world_cards": salvaged_cards, "volumes": salvaged_vols}
            notice = "模型输出的企划书非常详尽，已自动抢救完整设定卡与卷章细纲并补全结构。"
    if parsed_obj is None:
        raise ValueError("模型未返回完整的立项企划 JSON，请点重试或减少本次首建章数后再试")
    res = studio._normalize_conception_bible(
        parsed_obj, title=title, seed_idea=seed_idea, spec=spec, direction=direction,
        counts=counts, volume_offset=volume_offset, moyu_workspace=moyu_workspace,
    )
    return handler.send_json(200, {
        "ok": True,
        "source": "ai",
        "model_used": str(editor_cfg.get("model") or ""),
        "telemetry": bible_telemetry,
        "notice": notice,
        "compiled_prompt": {"system": sys_prompt, "user": user_prompt},
        **res,
    })


def conception_foundation(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    direction = data["direction"] if isinstance(data.get("direction"), Mapping) else {}
    title = str(data.get("title") or direction.get("suggested_title") or "").strip()[:100]
    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
    spec = data["spec"] if isinstance(data.get("spec"), Mapping) else {}
    san_dir_f, _ = studio._sanitize_base_direction_against_spec(direction, spec)
    if san_dir_f is not None:
        direction = san_dir_f
    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
    focus_part = str(data.get("focus_part") or "all").strip()
    if focus_part not in {"all", "golden_finger", "worldview", "characters"}:
        focus_part = "all"
    current_foundation = data["current_foundation"] if isinstance(data.get("current_foundation"), Mapping) else None
    regenerate_from_edits = bool(data.get("regenerate_from_edits", False))
    preset = studio._get_conception_preset(data.get("preset_id"))
    custom_prompts = studio._merge_saved_conception_prompts(
        conn, moyu_prompt_templates,
        data["custom_prompts"] if isinstance(data.get("custom_prompts"), Mapping) else {},
    )
    force_offline = bool(data.get("force_offline", False))
    force_ai = bool(data.get("force_ai", False))
    sys_prompt, user_prompt = studio._build_conception_foundation_messages(
        title=title, seed_idea=seed_idea, spec=spec, direction=direction,
        preset=preset, custom_prompts=custom_prompts,
        refinement_note=refinement_note, focus_part=focus_part,
        current_foundation=current_foundation,
        regenerate_from_edits=regenerate_from_edits,
    )
    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = studio._has_saved_db_model_settings(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    editor_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload,
        role_routing.get("editor_connection_id", ""),
        "brainstorm", moyu_model_connections,
    )
    use_ai = (not force_offline) and bool(editor_cfg) and (
        force_ai or not studio._is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
    )
    conn.commit()
    if not use_ai:
        found = studio._normalize_foundation(
            None, title=title, seed_idea=seed_idea, spec=spec, direction=direction,
            focus_part=focus_part, current_foundation=current_foundation,
        )
        return handler.send_json(200, {
            "ok": True, "source": "offline", "model_used": "", "focus_part": focus_part,
            "foundation": found,
        })
    assert editor_cfg is not None
    ai_telemetry: dict[str, Any] = {}
    parsed_obj, _raw_text = studio._call_conception_llm(
        moyu_provider, editor_cfg, sys_prompt, user_prompt,
        preferred_max_tokens=8192, temperature=0.68, idle_timeout=120, total_timeout=240,
        stage_label=f"foundation:{focus_part}", telemetry_out=ai_telemetry,
        task="brainstorm", service=service, pid=pid, bid=bid,
    )
    if parsed_obj is None:
        raise ValueError("模型未返回有效的核心地基 JSON，请点重试")
    found = studio._normalize_foundation(
        parsed_obj, title=title, seed_idea=seed_idea, spec=spec, direction=direction,
        focus_part=focus_part, current_foundation=current_foundation,
        allow_offline_fallback=False,
    )
    if found is None:
        raise ValueError("模型返回的地基 JSON 缺少核心设定字段，为防静默回落离线样板已中止，请点重试")
    return handler.send_json(200, {
        "ok": True, "source": "ai", "model_used": str(editor_cfg.get("model") or ""),
        "telemetry": ai_telemetry,
        "focus_part": focus_part, "foundation": found,
    })


def conception_outline(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    foundation = data["foundation"] if isinstance(data.get("foundation"), Mapping) else {}
    title = str(data.get("title") or foundation.get("title") or "").strip()[:100] or "未命名长篇"
    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
    spec = data["spec"] if isinstance(data.get("spec"), Mapping) else {}
    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
    volume_offset = max(0, min(50, int(data.get("volume_offset") or 0)))
    focus_part = str(data.get("focus_part") or "all").strip()
    if focus_part not in {"all", "master", "volume", "beats", "plot_threads"}:
        focus_part = "all"
    current_outline = data["current_outline"] if isinstance(data.get("current_outline"), Mapping) else None
    preset = studio._get_conception_preset(data.get("preset_id"))
    custom_prompts = studio._merge_saved_conception_prompts(
        conn, moyu_prompt_templates,
        data["custom_prompts"] if isinstance(data.get("custom_prompts"), Mapping) else {},
    )
    force_offline = bool(data.get("force_offline", False))
    force_ai = bool(data.get("force_ai", False))
    direction_in = data["direction"] if isinstance(data.get("direction"), Mapping) else None
    sys_prompt, user_prompt = studio._build_conception_outline_messages(
        title=title, seed_idea=seed_idea, spec=spec, foundation=foundation,
        preset=preset, custom_prompts=custom_prompts,
        refinement_note=refinement_note, volume_offset=volume_offset,
        direction=direction_in, current_outline=current_outline, focus_part=focus_part,
    )
    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = studio._has_saved_db_model_settings(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    editor_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload,
        role_routing.get("editor_connection_id", ""),
        "outline", moyu_model_connections,
    )
    use_ai = (not force_offline) and bool(editor_cfg) and (
        force_ai or not studio._is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
    )
    conn.commit()
    if not use_ai:
        outline = studio._normalize_outline(
            None, title=title, spec=spec, foundation=foundation,
            volume_offset=volume_offset, seed_idea=seed_idea,
            current_outline=current_outline, focus_part=focus_part,
            refinement_note=refinement_note,
        )
        return handler.send_json(200, {
            "ok": True, "source": "offline", "model_used": "", "focus_part": focus_part, "outline": outline,
        })
    assert editor_cfg is not None
    ai_telemetry: dict[str, Any] = {}
    parsed_obj, _raw_text = studio._call_conception_llm(
        moyu_provider, editor_cfg, sys_prompt, user_prompt,
        preferred_max_tokens=12288, temperature=0.64, idle_timeout=120, total_timeout=240,
        stage_label=f"outline:{focus_part}", telemetry_out=ai_telemetry,
        task="outline", service=service, pid=pid, bid=bid,
    )
    if parsed_obj is None:
        raise ValueError("模型未返回有效的总纲与首卷 JSON，请点重试")
    outline = studio._normalize_outline(
        parsed_obj, title=title, spec=spec, foundation=foundation,
        volume_offset=volume_offset, seed_idea=seed_idea,
        current_outline=current_outline, focus_part=focus_part,
        refinement_note=refinement_note,
        allow_offline_fallback=False,
    )
    if outline is None:
        raise ValueError("模型返回的总纲/首卷 JSON 缺少核心字段，为防静默回落离线样板已中止，请点重试")
    return handler.send_json(200, {
        "ok": True, "source": "ai", "model_used": str(editor_cfg.get("model") or ""),
        "telemetry": ai_telemetry,
        "focus_part": focus_part, "outline": outline,
    })


def conception_chapters(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    mode = str(data.get("mode") or "opening").strip()
    if mode not in {"opening", "rolling"}:
        mode = "opening"
    count = max(1, min(10, int(data.get("count") or 3)))
    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
    spec: dict[str, Any] = dict(data["spec"]) if isinstance(data.get("spec"), Mapping) else {}
    seed_idea_req = str(data.get("seed_idea") or "").strip()[:3000]
    if seed_idea_req and not spec.get("hint"):
        spec["hint"] = seed_idea_req
    preset = studio._get_conception_preset(data.get("preset_id"))
    custom_prompts = studio._merge_saved_conception_prompts(
        conn, moyu_prompt_templates,
        data["custom_prompts"] if isinstance(data.get("custom_prompts"), Mapping) else {},
    )
    force_offline = bool(data.get("force_offline", False))
    force_ai = bool(data.get("force_ai", False))

    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    hero_name = "主角"
    antag_name = "对手"
    gf_name = "核心能力"
    volume_title = "第 1 卷"
    target_volume_id = str(data.get("volume_id") or "").strip()
    start_ordinal = max(1, int(data.get("start_ordinal") or 1))
    recent_hook = ""

    raw_cur_chs = data.get("current_chapters")
    current_chapters = [dict(c) for c in raw_cur_chs if isinstance(c, Mapping)] if isinstance(raw_cur_chs, list) else []
    only_single_chapter = bool(data.get("only_single_chapter", False))
    from_ch_idx = max(0, int(data.get("from_chapter_index") or 0))
    if current_chapters and from_ch_idx >= len(current_chapters):
        from_ch_idx = max(0, len(current_chapters) - 1)

    if mode == "rolling":
        # 滚动续出章纲：从当前项目 SQLite 实时读取平台档案、蓝图、设定卡、未回收伏笔与最近 3 章正文尾段
        studio._ensure_project_profile_schema(conn)
        proj_row = conn.execute(
            "SELECT p.name AS title, COALESCE(m.genre, '') AS genre, COALESCE(m.summary, '') AS summary "
            "FROM project p LEFT JOIN app_project_meta m ON m.project_id = p.id WHERE p.id = ?",
            (pid,),
        ).fetchone()
        title = str(data.get("title") or (proj_row["title"] if proj_row else "") or "未命名长篇").strip()[:100]
        prof_row = conn.execute(
            "SELECT channel, pov, protagonist, tags_json, platform, preset_id, target_chapters, total_volumes, words_per_chapter "
            "FROM app_studio_project_profile WHERE project_id = ?",
            (pid,),
        ).fetchone()
        spec = dict(spec)
        if proj_row and proj_row["genre"] and not spec.get("genre"):
            spec["genre"] = str(proj_row["genre"]).strip()
        if prof_row:
            if prof_row["pov"]:
                pov_label = str(prof_row["pov"]).strip()
                spec.setdefault("povLabel", pov_label)
            if prof_row["protagonist"]:
                hero_name = str(prof_row["protagonist"]).strip()
            if prof_row["channel"] and not spec.get("channelLabel"):
                spec["channelLabel"] = str(prof_row["channel"]).strip()
            if prof_row["platform"] and not spec.get("platform"):
                spec["platform"] = str(prof_row["platform"]).strip()
            if prof_row["tags_json"] and not spec.get("tropes"):
                spec["tropes"] = studio._decode_tags_json(prof_row["tags_json"])
            if not data.get("preset_id") and prof_row["preset_id"]:
                preset = studio._get_conception_preset(str(prof_row["preset_id"]))
            if prof_row["target_chapters"] and not spec.get("totalChapters"):
                spec["totalChapters"] = int(prof_row["target_chapters"])
            if prof_row["total_volumes"] and not spec.get("totalVolumes"):
                spec["totalVolumes"] = int(prof_row["total_volumes"])
            if prof_row["words_per_chapter"] and not spec.get("wordsPerChapter"):
                spec["wordsPerChapter"] = int(prof_row["words_per_chapter"])
        roll_charter = studio._read_project_charter(conn, pid, bid)
        if isinstance(roll_charter, Mapping):
            if roll_charter.get("channel") and not spec.get("channel"):
                spec["channel"] = str(roll_charter["channel"])
            if roll_charter.get("genre") and not spec.get("genre"):
                spec["genre"] = str(roll_charter["genre"])
            if roll_charter.get("golden_finger") and not spec.get("goldenFinger"):
                spec["goldenFinger"] = str(roll_charter["golden_finger"])
            if roll_charter.get("golden_finger_name") and gf_name == "核心能力":
                gf_name = str(roll_charter["golden_finger_name"])
            if roll_charter.get("words_per_chapter") and not spec.get("wordsPerChapter"):
                spec["wordsPerChapter"] = int(roll_charter["words_per_chapter"])
            if roll_charter.get("total_volumes") and not spec.get("totalVolumes"):
                spec["totalVolumes"] = int(roll_charter["total_volumes"])
            if roll_charter.get("target_chapters") and not spec.get("totalChapters"):
                spec["totalChapters"] = int(roll_charter["target_chapters"])
        bp_row = conn.execute(
            "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
            (pid, bid),
        ).fetchone()
        bp_obj: dict[str, Any] = {}
        if bp_row and bp_row["payload_json"]:
            try:
                bp_obj = json.loads(bp_row["payload_json"])
            except (TypeError, json.JSONDecodeError):
                bp_obj = {}
        vols = bp_obj["volumes"] if isinstance(bp_obj.get("volumes"), list) else []
        if any(not isinstance(v, Mapping) or not isinstance(v.get("id"), str) or not v["id"] for v in vols):
            raise ValueError("大纲里的分卷资料不完整，请重新核对。")
        for field in ("volume_id", "stage_id"):
            if data.get(field) is not None and not isinstance(data[field], str):
                raise ValueError("顺延的分卷或阶段编号无效，请重新选择。")
        if not target_volume_id and vols:
            target_volume_id = str(vols[-1]["id"])
        cur_vol_no = 1
        target_vol = None
        if target_volume_id:
            for index, vol_item in enumerate(vols, start=1):
                if vol_item["id"] == target_volume_id:
                    target_vol = vol_item
                    cur_vol_no = index
                    break
            if target_vol is None:
                raise ValueError("所选分卷已经移除，请刷新大纲后重新选择。")
            volume_title = str(target_vol.get("title") or "第 1 卷")
        ch_rows = conn.execute(
            "SELECT dn.id, dn.title, dn.ordinal, COALESCE(m.chapter_goal, '') AS chapter_goal, "
            "COALESCE(m.hook, '') AS hook, COALESCE(m.next_brief, '') AS next_brief, "
            "COALESCE(m.recap, '') AS recap, COALESCE(s.volume_id, '') AS volume_id, "
            "COALESCE(s.plan_id, '') AS plan_id "
            "FROM document_node dn "
            "LEFT JOIN app_chapter_meta m ON m.chapter_id = dn.id "
            "LEFT JOIN app_chapter_structure s ON s.chapter_id = dn.id "
            "WHERE dn.project_id = ? AND dn.branch_id = ? AND dn.kind = 'chapter' "
            "AND EXISTS (SELECT 1 FROM document_revision r WHERE r.document_node_id = dn.id) "
            "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = dn.id) "
            "ORDER BY dn.ordinal, dn.id",
            (pid, bid),
        ).fetchall()
        # 只把实际插入位置之前的章节当成上文。未同步的章纲仍作为规划提示，不占正文编号。
        position = moyu_workspace.rolling_insert_position(
            [r["volume_id"] for r in ch_rows], target_volume_id, {v["id"] for v in vols[cur_vol_no:]},
        )
        start_ordinal = position + 1
        ch_rows = ch_rows[:position]
        recent_lines: list[str] = []
        # 穿透空草稿：取最近 2 章有实质正文的尾段 + 之后所有已规划章节摘要（永不因占位空章丢失最近剧情）
        written_rows: list[tuple[Any, str]] = []
        trailing_planned: list[Any] = []
        for r in reversed(ch_rows):
            rev = conn.execute(
                "SELECT canonical_text FROM document_revision "
                "WHERE document_node_id = ? AND branch_id = ? ORDER BY rowid DESC LIMIT 1",
                (r["id"], bid),
            ).fetchone()
            body_s = (studio._decode_rev_blob(rev["canonical_text"]) if rev is not None else "").strip()
            if body_s:
                written_rows.append((r, body_s))
                if len(written_rows) >= 2:
                    break
            elif not written_rows:
                trailing_planned.append(r)
        written_rows.reverse()
        trailing_planned.reverse()
        for r, body_s in written_rows:
            tail = body_s[-550:]
            recent_lines.append(
                f"- 《{r['title']}》 目标：{str(r['chapter_goal'] or '')[:120]}｜"
                f"钩子：{str(r['hook'] or r['next_brief'] or '')[:120]}\n"
                f"  正文尾段：…{tail}"
            )
            if r["hook"] or r["next_brief"] or tail:
                recent_hook = str(r["hook"] or r["next_brief"] or tail[-90:]).strip()
        for r in trailing_planned[:5]:
            recent_lines.append(
                f"- （已规划待写）《{r['title']}》 目标：{str(r['chapter_goal'] or '')[:120]}｜"
                f"钩子：{str(r['hook'] or r['next_brief'] or '')[:120]}"
            )
            if r["hook"] or r["next_brief"]:
                recent_hook = str(r["hook"] or r["next_brief"]).strip()
        # 同步补充蓝图里尚未物化为正文的已规划末几章，杜绝 6-10 章失联
        if isinstance(target_vol, Mapping):
            materialized = {r["plan_id"] for r in ch_rows if r["plan_id"]}
            chapter_ids = {r["id"] for r in ch_rows}
            unmat = [
                pc for pc in (target_vol.get("chapters") or [])
                if isinstance(pc, Mapping) and pc.get("id") not in materialized and pc.get("chapter_id") not in chapter_ids
            ][-4:]
            for pc in unmat:
                recent_lines.append(
                    f"- （蓝图已规划）《{pc.get('title') or ''}》 目标：{str(pc.get('goal') or '')[:110]}｜"
                    f"钩子：{str(pc.get('hook') or '')[:100]}"
                )
                if pc.get("hook"):
                    recent_hook = str(pc["hook"]).strip()
        rec_rows = conn.execute(
            "SELECT e.kind, e.canonical_name, COALESCE(m.description, '') AS description "
            "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
            "WHERE e.project_id = ? AND e.status != 'archived' LIMIT 16",
            (pid,),
        ).fetchall()
        for rr in rec_rows:
            if rr["kind"] == "人物" and hero_name == "主角":
                hero_name = str(rr["canonical_name"] or "主角")
            elif rr["kind"] == "人物" and antag_name == "对手" and str(rr["canonical_name"]) != hero_name:
                antag_name = str(rr["canonical_name"])
            elif rr["kind"] in {"规则", "物品"} and gf_name == "核心能力":
                gf_name = str(rr["canonical_name"])
        plot_rows = conn.execute(
            "SELECT stage, text FROM app_plot_item "
            "WHERE project_id = ? AND branch_id = ? AND archived = 0 AND stage IN ('setup', 'develop') "
            "ORDER BY rowid DESC LIMIT 8",
            (pid, bid),
        ).fetchall()
        roll_bible = studio._build_story_bible_snapshot(
            conn, service, pid, bid, allow_future=True
        )
        roll_ledger_txt = studio._format_story_bible_text(roll_bible, max_chars=2200)
        explicit_stage_id = str(data.get("stage_id") or "").strip()
        rolling_stage_ctx, rolling_synth_outline, rolling_active_stage = (
            moyu_studio_outline.build_rolling_stage_context(
                conn,
                pid,
                bid,
                target_volume_id,
                start_ordinal + (from_ch_idx if current_chapters else 0),
                bp_vol=target_vol,
                explicit_stage_id=explicit_stage_id,
            )
        )
        if explicit_stage_id and (not rolling_active_stage or rolling_active_stage["id"] != explicit_stage_id):
            raise ValueError("所选阶段已经移除或不属于此卷，请刷新大纲后重新选择。")
        # 高优先级置顶：把阶段配速/防写穿红线与最新已写正文尾段放在最前，永不被后续截断砍掉！
        ctx_parts = []
        if rolling_stage_ctx:
            ctx_parts.append(rolling_stage_ctx)
        master_outline_roll = str(bp_obj.get("outline") or "").strip()[:1600]
        ctx_parts.extend([
            "【最近已写正文尾段与已规划进展】\n" + ("\n".join(recent_lines) or "（刚开书，暂无已写章节）"),
            f"【全书题材与梗概】{spec.get('genre') or ''}｜{str(bp_obj.get('premise') or (proj_row['summary'] if proj_row else '') or '')[:1000]}",
            *(["【全书总纲与分卷路线图】\n" + master_outline_roll] if master_outline_roll else []),
            f"【创作契约与基调】{str(bp_obj.get('contract') or bp_obj.get('tone') or '')[:380]}",
            f"【当前卷大纲】{volume_title}：{str((target_vol or {}).get('summary') or '')[:480]}",
            "【已确认设定】\n" + "\n".join(
                f"- [{rr['kind']}] {rr['canonical_name']}：{str(rr['description'] or '')[:110]}"
                for rr in rec_rows[:10]
            ),
            (f"【全书世界活账本（状态/关系/时间线/未回收伏笔）】\n{roll_ledger_txt}" if roll_ledger_txt else "【未回收伏笔】\n" + ("\n".join(f"- {pr['text'][:120]}" for pr in plot_rows) or "（暂无）")),
        ])
        context_summary = "\n\n".join(ctx_parts)
    else:
        cur_vol_no = 1
        rolling_synth_outline = None
        rolling_active_stage = None
        foundation = data["foundation"] if isinstance(data.get("foundation"), Mapping) else {}
        outline = data["outline"] if isinstance(data.get("outline"), Mapping) else {}
        title = str(data.get("title") or foundation.get("title") or "未命名长篇").strip()[:100]
        chars = foundation["characters"] if isinstance(foundation.get("characters"), list) else []
        if chars and isinstance(chars[0], Mapping) and chars[0].get("name"):
            hero_name = str(chars[0]["name"]).strip()
        if len(chars) > 1 and isinstance(chars[1], Mapping) and chars[1].get("name"):
            antag_name = str(chars[1]["name"]).strip()
        gf = foundation["golden_finger"] if isinstance(foundation.get("golden_finger"), Mapping) else {}
        if gf.get("name"):
            gf_name = str(gf["name"]).strip()
        vol = outline["volume"] if isinstance(outline.get("volume"), Mapping) else {}
        volume_title = str(vol.get("title") or "第 1 卷").strip()
        context_summary = (
            f"【锁定核心地基（完整保留人物与铁律）】\n{studio._render_foundation_brief(foundation)}\n\n"
            f"【锁定总纲与首卷节奏（完整保留节拍与伏笔）】\n{studio._render_outline_brief(outline)}"
        )

    resolved_plat = studio._resolve_platform_id(spec, seed_idea_req or str(spec.get("hint") or ""), str(preset.get("id") or ""))
    ch_foundation = data["foundation"] if isinstance(data.get("foundation"), Mapping) else None
    ch_outline = data["outline"] if isinstance(data.get("outline"), Mapping) else rolling_synth_outline
    ch_direction = data["direction"] if isinstance(data.get("direction"), Mapping) else None
    prefix_chs: list[dict[str, Any]] = []
    suffix_chs: list[dict[str, Any]] = []
    eff_start_ordinal = start_ordinal
    eff_count = count
    eff_recent_hook = recent_hook
    if current_chapters:
        if only_single_chapter or from_ch_idx > 0:
            prefix_chs = current_chapters[:from_ch_idx]
            if only_single_chapter:
                suffix_chs = current_chapters[from_ch_idx + 1:]
                eff_count = 1
            else:
                eff_count = max(1, max(count, len(current_chapters)) - from_ch_idx)
            eff_start_ordinal = start_ordinal + from_ch_idx
            if prefix_chs:
                last_prev = prefix_chs[-1]
                prev_hook = str(last_prev.get("hook") or last_prev.get("goal") or "").strip()
                if prev_hook:
                    eff_recent_hook = prev_hook
                context_summary += (
                    "\n\n【作者已锁定前序章纲（严禁改动，本次必须无缝承接最后一章的钩子与剧情推进！）】\n"
                    + json.dumps(prefix_chs, ensure_ascii=False)[:1800]
                )
            editing_slice = current_chapters[from_ch_idx:from_ch_idx + eff_count]
            if editing_slice:
                context_summary += (
                    "\n\n【待重算章节的当前手改草稿（请严格顺着作者手改意图优化生成）】\n"
                    + json.dumps(editing_slice, ensure_ascii=False)[:1400]
                )
        else:
            context_summary += (
                "\n\n【作者当前手动修改过的章纲基准稿（请严格顺着作者手改的章名、冲突、爽点与钩子重新打磨生成，绝不丢弃作者手改设定！）】\n"
                + json.dumps(current_chapters[:8], ensure_ascii=False)[:2200]
            )
    fallback_chs = studio._build_offline_chapters(
        start_ordinal=eff_start_ordinal, count=eff_count, pov_label=pov_label,
        hero_name=hero_name, antag_name=antag_name, gf_name=gf_name,
        volume_title=volume_title, recent_hook=eff_recent_hook,
        platform_id=resolved_plat, spec=spec,
        seed_idea=seed_idea_req or str(spec.get("hint") or ""),
        outline=ch_outline,
    )
    if not prefix_chs and current_chapters and not only_single_chapter and refinement_note:
        # 离线按手动改动/意见重做全部章纲时，保留作者手改基准并附加微调标注
        all_b, nz_b, fast_b, slop_b = studio._collect_scrub_context(spec, seed_idea_req or str(spec.get("hint") or ""), resolved_plat)
        clean_rn = studio._scrub_direction_text(refinement_note, all_b, nz_b, fast_dopamine=fast_b, extra_slop_bans=slop_b)[:140]
        merged_fb: list[dict[str, Any]] = []
        for i_fb, fb_item in enumerate(fallback_chs):
            if i_fb < len(current_chapters):
                cur_c = dict(current_chapters[i_fb])
                if clean_rn and i_fb == 0 and clean_rn not in str(cur_c.get("goal") or ""):
                    cur_c["goal"] = f"{str(cur_c.get('goal') or fb_item['goal']).strip()}（已按意见微调：{clean_rn}）"[:2400]
                merged_fb.append(cur_c)
            else:
                merged_fb.append(fb_item)
        fallback_chs = merged_fb
    sys_prompt, user_prompt = studio._build_conception_chapters_messages(
        mode=mode, title=title, spec=spec, count=eff_count, start_ordinal=eff_start_ordinal,
        volume_title=volume_title, context_summary=context_summary,
        preset=preset, custom_prompts=custom_prompts, refinement_note=refinement_note,
        foundation=ch_foundation, outline=ch_outline, direction=ch_direction,
        seed_idea=seed_idea_req or str(spec.get("hint") or ""),
        vol_no=cur_vol_no,
    )
    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = studio._has_saved_db_model_settings(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    editor_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload,
        role_routing.get("editor_connection_id", ""),
        "outline", moyu_model_connections,
    )
    use_ai = (not force_offline) and bool(editor_cfg) and (
        force_ai or not studio._is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
    )
    conn.commit()
    if not use_ai:
        final_offline = [*prefix_chs, *fallback_chs, *suffix_chs] if (prefix_chs or suffix_chs) else fallback_chs
        return handler.send_json(200, {
            "ok": True, "source": "offline", "model_used": "", "mode": mode,
            "volume_id": target_volume_id, "volume_title": volume_title,
            "start_ordinal": start_ordinal, "chapters": final_offline,
            "active_stage": rolling_active_stage,
        })
    assert editor_cfg is not None
    ai_telemetry: dict[str, Any] = {}
    parsed_obj, raw_text = studio._call_conception_llm(
        moyu_provider, editor_cfg, sys_prompt, user_prompt,
        preferred_max_tokens=12288, temperature=0.66, idle_timeout=150, total_timeout=280,
        stage_label=f"chapters:{mode}", telemetry_out=ai_telemetry,
        task="outline", service=service, pid=pid, bid=bid,
    )
    if parsed_obj is None:
        salvaged = studio._salvage_json_objects_from_array(raw_text, "chapters")
        if salvaged:
            parsed_obj = {"chapters": salvaged}
    if parsed_obj is None:
        raise ValueError("模型未返回有效的章纲 JSON，请点重试或减少本次生成章数")
    chapters_slice = studio._normalize_conception_chapters(
        parsed_obj, fallback=fallback_chs, pov_label=pov_label, start_ordinal=eff_start_ordinal,
        spec=spec, seed_idea=seed_idea_req or str(spec.get("hint") or ""),
        platform_id=resolved_plat, allow_offline_fallback=False,
    )
    if not chapters_slice:
        raise ValueError("模型返回的章纲 JSON 缺少有效章节内容（chapters），为防静默回落离线样板已中止，请点重试")
    chapters_out = [*prefix_chs, *chapters_slice, *suffix_chs] if (prefix_chs or suffix_chs) else chapters_slice
    return handler.send_json(200, {
        "ok": True, "source": "ai", "model_used": str(editor_cfg.get("model") or ""),
        "telemetry": ai_telemetry,
        "mode": mode, "volume_id": target_volume_id, "volume_title": volume_title,
        "start_ordinal": start_ordinal, "chapters": chapters_out,
        "active_stage": rolling_active_stage,
    })


def conception_refine_field(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    stage = str(data.get("stage") or "foundation").strip()[:32]
    target_kind = str(data.get("target_kind") or "text").strip()
    if target_kind not in studio._VALID_REFINE_TARGET_KINDS:
        target_kind = "text"
    field_key = str(data.get("field_key") or "field").strip()[:80]
    field_label = str(data.get("field_label") or "当前设定项").strip()[:60]
    current_value = str(data.get("current_value") or "").strip()[:4000]
    current_object = data["current_object"] if isinstance(data.get("current_object"), Mapping) else None
    instruction = str(data.get("instruction") or "").strip()[:1000]
    title = str(data.get("title") or "").strip()[:100]
    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
    spec = data["spec"] if isinstance(data.get("spec"), Mapping) else {}
    preset = studio._get_conception_preset(data.get("preset_id"))
    custom_prompts = studio._merge_saved_conception_prompts(
        conn, moyu_prompt_templates,
        data["custom_prompts"] if isinstance(data.get("custom_prompts"), Mapping) else {},
    )
    direction_in = data["direction"] if isinstance(data.get("direction"), Mapping) else None
    foundation_in = data["foundation"] if isinstance(data.get("foundation"), Mapping) else None
    outline_in = data["outline"] if isinstance(data.get("outline"), Mapping) else None
    chapters_in = data["chapters"] if isinstance(data.get("chapters"), list) else None
    # 滚动章纲弹窗或局部微调未传地基/总纲时，自动回查当前项目数据库补全宪章、核心设定卡与蓝图，杜绝盲改吃设定
    explicit_vol_no = studio._safe_studio_int(data.get("volume_no") or spec.get("current_volume_no"), 0)
    cur_vol_no = explicit_vol_no if explicit_vol_no >= 1 else 1
    req_vol_id = str(data.get("volume_id") or "").strip()
    if stage != "prompt":
        try:
            studio._ensure_project_profile_schema(conn)
            db_prof_ref = conn.execute(
                "SELECT target_chapters, total_volumes, words_per_chapter FROM app_studio_project_profile WHERE project_id = ?",
                (pid,),
            ).fetchone()
            if db_prof_ref:
                if db_prof_ref["target_chapters"] and not spec.get("totalChapters"):
                    spec["totalChapters"] = int(db_prof_ref["target_chapters"])
                if db_prof_ref["total_volumes"] and not spec.get("totalVolumes"):
                    spec["totalVolumes"] = int(db_prof_ref["total_volumes"])
                if db_prof_ref["words_per_chapter"] and not spec.get("wordsPerChapter"):
                    spec["wordsPerChapter"] = int(db_prof_ref["words_per_chapter"])
            db_charter = studio._read_project_charter(conn, pid, bid)
            if isinstance(db_charter, Mapping):
                if db_charter.get("words_per_chapter") and not spec.get("wordsPerChapter"):
                    spec["wordsPerChapter"] = studio._safe_studio_int(db_charter["words_per_chapter"], 3000) or 3000
                if db_charter.get("total_volumes") and not spec.get("totalVolumes"):
                    spec["totalVolumes"] = studio._safe_studio_int(db_charter["total_volumes"], 0)
                if db_charter.get("target_chapters") and not spec.get("totalChapters"):
                    spec["totalChapters"] = studio._safe_studio_int(db_charter["target_chapters"], 0)
            db_bp_r = conn.execute(
                "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
                (pid, bid),
            ).fetchone()
            db_bp_obj = json.loads(db_bp_r["payload_json"]) if (db_bp_r and db_bp_r["payload_json"]) else {}
            vols_db = db_bp_obj.get("volumes") if isinstance(db_bp_obj.get("volumes"), list) else []
            matched_vol = None
            if req_vol_id and vols_db:
                for vi_db, vv_db in enumerate(vols_db, start=1):
                    if isinstance(vv_db, Mapping) and str(vv_db.get("id") or "") == req_vol_id:
                        cur_vol_no = vi_db
                        matched_vol = vv_db
                        break
            if matched_vol is None and vols_db:
                if explicit_vol_no >= 1:
                    idx_m = min(len(vols_db) - 1, explicit_vol_no - 1)
                    if isinstance(vols_db[idx_m], Mapping):
                        matched_vol = vols_db[idx_m]
                elif isinstance(vols_db[-1], Mapping):
                    matched_vol = vols_db[-1]
                    cur_vol_no = len(vols_db)
            if not foundation_in:
                db_ents = conn.execute(
                    "SELECT e.kind, e.canonical_name, COALESCE(m.description, '') AS description "
                    "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
                    "WHERE e.project_id = ? AND e.status != 'archived' ORDER BY e.rowid ASC LIMIT 8",
                    (pid,),
                ).fetchall()
                if db_charter or db_ents or db_bp_obj:
                    foundation_in = {
                        "title": title,
                        "golden_finger": {
                            "name": str((db_charter or {}).get("golden_finger_name") or ""),
                            "mechanism": str((db_charter or {}).get("golden_finger") or ""),
                            "hard_cost": str((db_charter or {}).get("golden_finger_cost") or ""),
                        },
                        "worldview": {
                            "narrative_iron_rules": str((db_charter or {}).get("narrative_iron_rules") or db_bp_obj.get("contract") or "")[:320],
                        },
                        "characters": [
                            {"role": str(er["kind"]), "name": str(er["canonical_name"]), "identity": str(er["description"] or "")[:80]}
                            for er in db_ents if str(er["kind"]) == "人物"
                        ][:5],
                    }
            if not outline_in and db_bp_obj:
                v_sel = matched_vol if isinstance(matched_vol, Mapping) else {}
                outline_in = {
                    "master_synopsis": str(db_bp_obj.get("premise") or "")[:1000],
                    "volume_roadmap": str(db_bp_obj.get("outline") or "")[:1600],
                    "volume": {"title": str(v_sel.get("title") or ""), "summary": str(v_sel.get("summary") or "")[:400]},
                }
        except Exception:
            pass
    force_offline = bool(data.get("force_offline", False))
    force_ai = bool(data.get("force_ai", False))
    sys_prompt, user_prompt = studio._build_conception_refine_field_messages(
        stage=stage, target_kind=target_kind, field_key=field_key, field_label=field_label,
        current_value=current_value, current_object=current_object, instruction=instruction,
        title=title, seed_idea=seed_idea, spec=spec, preset=preset, custom_prompts=custom_prompts,
        direction=direction_in, foundation=foundation_in, outline=outline_in, chapters=chapters_in,
        vol_no=cur_vol_no,
    )
    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = studio._has_saved_db_model_settings(conn, pid)
    role_routing = studio._read_role_routing(conn, pid, settings_payload)
    editor_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload,
        role_routing.get("editor_connection_id", ""),
        "brainstorm", moyu_model_connections,
    )
    use_ai = (not force_offline) and bool(editor_cfg) and (
        force_ai or not studio._is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
    )
    conn.commit()
    if not use_ai:
        ref_text, ref_obj = studio._normalize_refined_field(
            None, target_kind=target_kind, field_label=field_label,
            current_value=current_value, current_object=current_object,
            instruction=instruction, spec=spec, seed_idea=seed_idea,
        )
        return handler.send_json(200, {
            "ok": True, "source": "offline", "model_used": "",
            "target_kind": target_kind, "field_key": field_key,
            "refined_text": ref_text, "refined_object": ref_obj,
        })
    assert editor_cfg is not None
    ai_telemetry: dict[str, Any] = {}
    parsed_obj, raw_text = studio._call_conception_llm(
        moyu_provider, editor_cfg, sys_prompt, user_prompt,
        preferred_max_tokens=4096, temperature=0.65, idle_timeout=90, total_timeout=180,
        stage_label=f"refine:{field_key}", telemetry_out=ai_telemetry,
        task="brainstorm", service=service, pid=pid, bid=bid,
    )
    if parsed_obj is None and target_kind == "text":
        plain = re.sub(r"<\s*(?:think|analysis|reasoning)\s*>[\s\S]*?<\s*/\s*(?:think|analysis|reasoning)\s*>", "", str(raw_text or ""), flags=re.IGNORECASE).strip()
        plain = re.sub(r"^```(?:json|text|markdown)?\s*|\s*```$", "", plain, flags=re.IGNORECASE).strip()
        if plain and not plain.startswith("{") and not plain.startswith("["):
            parsed_obj = {"refined_text": plain}
    if parsed_obj is None:
        raise ValueError(f"模型未返回有效的「{field_label}」微调结果，请点重试")
    ref_text, ref_obj = studio._normalize_refined_field(
        parsed_obj, target_kind=target_kind, field_label=field_label,
        current_value=current_value, current_object=current_object,
        instruction=instruction, spec=spec, seed_idea=seed_idea,
        allow_offline_fallback=False,
    )
    if (target_kind == "text" and not ref_text) or (target_kind != "text" and ref_obj is None):
        raise ValueError(f"模型返回的「{field_label}」结构不完整，为防静默回落原样已中止替换，请点重试")
    return handler.send_json(200, {
        "ok": True, "source": "ai", "model_used": str(editor_cfg.get("model") or ""),
        "telemetry": ai_telemetry,
        "target_kind": target_kind, "field_key": field_key,
        "refined_text": ref_text, "refined_object": ref_obj,
    })
