"""创作台写入请求 · 人物关系、笔记与章节记忆。书库操作由入口统一提交或撤销。"""
from __future__ import annotations

import base64
import json
import re
import sqlite3
import uuid
from collections.abc import Mapping
from typing import Any

from . import (
    moyu_model_connections,
    moyu_provider,
    moyu_records,
    moyu_studio_memory,
)
from . import moyu_studio_ext as studio


def _wiki_terms(raw: Any, label: str, limit: int) -> list[str]:
    terms = studio._TAG_SPLIT_RE.split(raw) if isinstance(raw, str) else raw
    if not isinstance(terms, list) or any(not isinstance(part, str) for part in terms):
        raise ValueError(f"笔记{label}只能使用文字或文字列表")
    clean = list(dict.fromkeys(part.strip() for part in terms if part.strip()))
    if len(clean) > limit or any(len(term) > 32 for term in clean):
        raise ValueError(f"笔记{label}最多 {limit} 个，每个不超过 32 个字符")
    return clean


def _wiki_values(data: dict[str, Any], old: sqlite3.Row | None, entity: sqlite3.Row | None) -> dict[str, Any]:
    # 关联卡的名称、类型和别名由设定页维护，笔记表单不应回写图谱临时整合的字段。
    if entity and ("expected_note_revision" in data or data.get("pin_only")):
        title = old["title"] if old else entity["canonical_name"]
        kind = old["note_type"] if old else entity["kind"]
        aliases = old["aliases_json"] if old else "[]"
    else:
        raw_title = data.get("title")
        if not isinstance(raw_title, str) or not raw_title.strip() or len(raw_title.strip()) > 80:
            raise ValueError("笔记标题需要 1 到 80 个字符")
        title = raw_title.strip()
        kind = data.get("type", data.get("note_type", old["note_type"] if old else "笔记"))
        if not isinstance(kind, str) or kind.strip() not in studio._VALID_WIKI_TYPES:
            raise ValueError("请选择支持的笔记类型")
        kind = kind.strip()
        aliases = old["aliases_json"] if old else "[]"
        if "aliases" in data:
            aliases = json.dumps(_wiki_terms(data["aliases"], "别名", 12), ensure_ascii=False)
    if (old or entity) and not data.get("pin_only") and "markdown_body" not in data and "body" not in data:
        raise ValueError("未收到笔记正文，原文已保留。若要清空，请明确提交空白正文")
    body = data.get("markdown_body", data.get("body", ""))
    max_len = 20_000 if entity else 24_000
    if not isinstance(body, str) or len(body) > max_len:
        raise ValueError(f"笔记正文需要文字，最多 {max_len} 个字符")
    props = old["properties_json"] if old else "{}"
    if "properties" in data:
        if not isinstance(data["properties"], dict):
            raise ValueError("笔记属性需要对象")
        props = json.dumps(data["properties"], ensure_ascii=False)
    # 表单未显示的自定义属性和标签必须保留。正文中的标签跟随新稿重新计算。
    tags: list[str] = []
    if "tags" in data:
        tags = [t.lstrip("#") for t in _wiki_terms(data["tags"], "标签", 16)]
    elif old:
        previous = studio._extract_obsidian_tags(old["markdown_body"])
        tags = [t for t in studio._decode_tags_json(old["tags_json"]) if t not in previous]
    tags = list(dict.fromkeys([*tags, *studio._extract_obsidian_tags(body)]))
    return {
        "title": title, "note_type": kind, "aliases_json": aliases,
        "tags_json": json.dumps(tags, ensure_ascii=False), "properties_json": props,
        "markdown_body": body, "outlinks_json": json.dumps(studio._extract_wikilinks(body), ensure_ascii=False),
        "pinned": int(data.get("pinned", old["pinned"] if old else False)),
    }


def _wiki_reply(request: studio.StudioPostRequest, note_id: str, source_id: str) -> None:
    graph = studio._build_obsidian_wiki_graph(request.conn, request.service, request.pid, request.bid, allow_future=True)
    key = f"entity:{source_id}" if source_id else f"note:{note_id}"
    note = next((node for node in graph["nodes"] if node["id"] == key), None)
    if not note or note.get("note_id") != note_id:
        raise ValueError("保存后无法核对笔记，请刷新后重试")
    # 与写入共用事务。发送结果前由服务统一提交，图谱读取失败也能撤销本次写入。
    return request.handler.send_json(200, {"ok": True, "note": note, "graph": graph})


def wiki_note(request: studio.StudioPostRequest) -> None:
    handler, service, conn, pid, bid = request.handler, request.service, request.conn, request.pid, request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("双链笔记参数必须为 JSON 对象")
    for field in ("delete", "pin_only", "pinned"):
        if field in data and not isinstance(data[field], bool):
            raise ValueError("删除和常驻设置需要明确选择是或否")
    delete = data.get("delete") is True
    pin_only = data.get("pin_only") is True
    client_id = data.get("client_note_id")
    source_id = str(data.get("source_entity_id") or "").strip()
    note_id = str(data.get("note_id") or (data.get("id") if delete else "") or "").strip().removeprefix("note:")
    if delete and (pin_only or not note_id):
        raise ValueError("请核对待删除的笔记编号")
    if pin_only and ("pinned" not in data or not (note_id or source_id) or not data.get("expected_note_revision")):
        raise ValueError("请核对笔记版本和常驻设置")
    if "client_note_id" in data and (
        delete or pin_only or source_id or note_id or not isinstance(client_id, str)
        or not re.fullmatch(r"wn_[a-f0-9]{32}", client_id)
    ):
        raise ValueError("新建笔记编号无效")

    studio._ensure_wiki_note_schema(conn)
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    old = None
    if note_id or client_id:
        old = conn.execute("SELECT * FROM app_studio_wiki_note WHERE id=?", (note_id or client_id,)).fetchone()
        if old:
            if old["project_id"] != pid or old["branch_id"] != bid:
                raise ValueError("无权修改其他作品或分支的链式笔记")
            if delete and not source_id:
                source_id = old["source_entity_id"]
            if old["source_entity_id"] != source_id:
                raise ValueError("笔记与关联设定不一致，请重新核对")
        elif note_id:
            return handler.send_json(409, {"error": "笔记已移除，请重新打开核对"})
    entity = None
    if source_id:
        entity = conn.execute(studio._WIKI_ENTITY_SELECT + "AND e.id=?", (pid, source_id)).fetchone()
        if not entity:
            raise ValueError("关联设定实体不存在或不属于当前作品")
        linked = conn.execute(
            "SELECT * FROM app_studio_wiki_note WHERE project_id=? AND branch_id=? AND source_entity_id=? LIMIT 2",
            (pid, bid, source_id),
        ).fetchall()
        if len(linked) > 1:
            return handler.send_json(409, {"error": "设定关联多条笔记，请先核对来源"})
        old = linked[0] if linked else None
    if "expected_note_revision" in data and (
        data["expected_note_revision"] != studio._wiki_note_revision(pid, bid, old, entity)
        or (old["id"] if old else "") != note_id
    ):
        return handler.send_json(409, {"error": "笔记或设定已有其他修改，请先保留输入，再重新打开核对"})
    if delete:
        conn.execute("DELETE FROM app_studio_wiki_note WHERE id=? AND project_id=? AND branch_id=?", (note_id, pid, bid))
        return handler.send_json(200, {"ok": True, "deleted": note_id})
    note_id = old["id"] if old else client_id or f"wn_{uuid.uuid4().hex[:12]}"
    if pin_only and old:
        conn.execute(
            "UPDATE app_studio_wiki_note SET pinned=?,updated_at=? WHERE id=?",
            (int(data["pinned"]), service.now(), note_id),
        )
        return _wiki_reply(request, note_id, source_id)

    # 首次仅常驻设定卡时不固化当时的说明，后续编辑设定仍会显示新说明。
    values = _wiki_values({"pin_only": True, "pinned": data["pinned"]} if pin_only else data, None if client_id else old, entity)
    if client_id and old:
        if any(old[key] != value for key, value in values.items()):
            return handler.send_json(409, {"error": "新建笔记已保存且内容不同，请重新打开核对"})
        return _wiki_reply(request, note_id, source_id)
    conn.execute(
        "INSERT INTO app_studio_wiki_note("
        "id,project_id,branch_id,slug,title,note_type,aliases_json,tags_json,properties_json,markdown_body,"
        "outlinks_json,source_entity_id,pinned,updated_at) VALUES("
        ":id,:pid,:bid,:slug,:title,:note_type,:aliases_json,:tags_json,:properties_json,:markdown_body,"
        ":outlinks_json,:source_id,:pinned,:updated_at) ON CONFLICT(id) DO UPDATE SET "
        "slug=excluded.slug,title=excluded.title,note_type=excluded.note_type,aliases_json=excluded.aliases_json,"
        "tags_json=excluded.tags_json,properties_json=excluded.properties_json,markdown_body=excluded.markdown_body,"
        "outlinks_json=excluded.outlinks_json,pinned=excluded.pinned,updated_at=excluded.updated_at",
        {**values, "id": note_id, "pid": pid, "bid": bid, "source_id": source_id,
         "slug": studio._safe_filename(values["title"])[:64] or note_id, "updated_at": service.now()},
    )
    if entity and not pin_only and entity["description"] != values["markdown_body"]:
        service.update_record(conn, source_id, {"description": values["markdown_body"]})
    return _wiki_reply(request, note_id, source_id)


def wiki_export_obsidian(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    filename, raw_zip, meta = studio._build_obsidian_vault_zip(conn, service, pid, bid)
    return handler.send_json(200, {
        "ok": True,
        "filename": filename,
        "mime_type": "application/zip",
        "data_base64": base64.b64encode(raw_zip).decode("ascii"),
        **meta,
    })


def wiki_relation(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("关系参数必须为 JSON 对象")
    now_ts = service.now()
    cur_cid = str(data.get("chapter_id") or "").strip() or None
    if data.get("delete") is True:
        rel_id_del = str(data.get("relation_id") or "").strip()
        if not rel_id_del:
            raise ValueError("缺少待删除的关系编号")
        conn.commit()
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "UPDATE app_story_relation SET status = 'archived', updated_at = ? "
            "WHERE id = ? AND project_id = ? AND branch_id = ?",
            (now_ts, rel_id_del, pid, bid),
        )
        conn.commit()
        graph = studio._build_obsidian_wiki_graph(conn, service, pid, bid, current_chapter_id=cur_cid, allow_future=True)
        return handler.send_json(200, {"ok": True, "deleted": rel_id_del, "graph": graph})

    rel_type = str(data.get("relation_type") or "").strip()[:32]
    rel_note = str(data.get("note") or "").strip()[:180]
    if not rel_type:
        raise ValueError("请填写关系类型（如：宿敌、搭档、师徒、持有）")

    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    ent_rows_r = conn.execute(
        "SELECT id, canonical_name, aliases_json FROM entity WHERE project_id = ? AND status != 'archived'",
        (pid,),
    ).fetchall()
    valid_eids = {str(r["id"]) for r in ent_rows_r}
    name_map_r: dict[str, str] = {}
    for r in ent_rows_r:
        nm = str(r["canonical_name"] or "").strip()
        if nm:
            name_map_r[nm] = str(r["id"])
        for al in studio._decode_tags_json(r["aliases_json"]):
            if al and al not in name_map_r:
                name_map_r[al] = str(r["id"])

    def _resolve_or_create_ent(raw_id: str, raw_name: str, default_kind: str = "人物") -> str:
        cid_s = str(raw_id or "").strip()
        if cid_s.startswith("entity:"):
            cid_s = cid_s[7:]
        elif cid_s.startswith("note:"):
            nid_lookup = cid_s[5:]
            nrow = conn.execute(
                "SELECT source_entity_id, title, note_type FROM app_studio_wiki_note "
                "WHERE id = ? AND project_id = ? AND branch_id = ?",
                (nid_lookup, pid, bid),
            ).fetchone()
            if nrow is not None:
                seid_n = str(nrow["source_entity_id"] or "").strip()
                if seid_n and seid_n in valid_eids:
                    return seid_n
                if not raw_name:
                    raw_name = str(nrow["title"] or "")
                if str(nrow["note_type"] or "") in {"人物", "地点", "物品", "势力", "规则", "世界观", "其他"}:
                    default_kind = str(nrow["note_type"])
            cid_s = ""
        if cid_s and cid_s in valid_eids:
            return cid_s
        nm_s = str(raw_name or "").strip()[:48]
        if not nm_s:
            return ""
        if nm_s in name_map_r:
            return name_map_r[nm_s]
        new_eid = f"ent_{uuid.uuid4().hex[:12]}"
        conn.execute(
            "INSERT INTO entity(id, project_id, kind, canonical_name, aliases_json, status) "
            "VALUES(?, ?, ?, ?, '[]', 'active')",
            (new_eid, pid, default_kind, nm_s),
        )
        conn.execute(
            "INSERT OR REPLACE INTO app_entity_meta(entity_id, description, updated_at) VALUES(?, ?, ?)",
            (new_eid, "在关系图谱中快速建立的设定实体", now_ts),
        )
        valid_eids.add(new_eid)
        name_map_r[nm_s] = new_eid
        return new_eid

    feid = _resolve_or_create_ent(str(data.get("from_entity_id") or ""), str(data.get("from_name") or ""))
    teid = _resolve_or_create_ent(str(data.get("to_entity_id") or ""), str(data.get("to_name") or ""))
    if not feid or not teid or feid == teid:
        conn.rollback()
        raise ValueError("请选择两个不同的设定实体建立关系")

    dup_r = conn.execute(
        "SELECT id FROM app_story_relation "
        "WHERE project_id = ? AND branch_id = ? AND from_entity_id = ? AND to_entity_id = ? AND relation_type = ? AND status != 'archived'",
        (pid, bid, feid, teid, rel_type),
    ).fetchone()
    if dup_r is not None:
        rel_id = str(dup_r["id"])
        if rel_note:
            conn.execute("UPDATE app_story_relation SET note = ?, updated_at = ? WHERE id = ?", (rel_note, now_ts, rel_id))
    else:
        rel_id = f"rel_{uuid.uuid4().hex[:12]}"
        conn.execute(
            "INSERT INTO app_story_relation(id, project_id, branch_id, from_entity_id, to_entity_id, "
            "relation_type, note, status, created_at, updated_at, evidence_json) "
            "VALUES(?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, '{}')",
            (rel_id, pid, bid, feid, teid, rel_type, rel_note, now_ts, now_ts),
        )
    conn.commit()
    graph = studio._build_obsidian_wiki_graph(conn, service, pid, bid, current_chapter_id=cur_cid, allow_future=True)
    return handler.send_json(200, {"ok": True, "relation_id": rel_id, "graph": graph})


def voice_profile_scan(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    from . import moyu_studio_style
    vp_scan = studio._read_voice_profile(conn, pid)
    target_text = str(data.get("text") or "")
    if not target_text and data.get("chapter_id"):
        ch_s = next((c for c in service.chapter_rows(conn) if str(c.get("id") or "") == str(data.get("chapter_id"))), None)
        target_text = str((ch_s or {}).get("body") or "")
    scan_res = moyu_studio_style.scan_prose_ai_flavor(target_text, vp_scan.get("banned_words"))
    return handler.send_json(200, {"ok": True, "scan": scan_res})


def voice_profile(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("文风配置必须为 JSON 对象")
    studio._ensure_voice_profile_schema(conn)
    # 同一写事务读取和核对旧档案。较早的客户端只提交部分字段时，未填写项也继承锁定后的最新值。
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    old_vp = studio._read_voice_profile(conn, pid)
    if "expected_profile" in data and data["expected_profile"] != old_vp:
        conn.rollback()
        return handler.send_json(409, {"error": "文风档案已有其他修改，请重新读取后核对本次输入"})
    sample_text = str(data.get("sample_text") if "sample_text" in data else old_vp["sample_text"]).strip()[:4000]
    if "banned_words" in data:
        raw_banned = data.get("banned_words")
        if raw_banned is None:
            banned_words: list[str] = []
        elif isinstance(raw_banned, list):
            banned_words = [str(w).strip()[:40] for w in raw_banned if isinstance(w, str) and w.strip()][:80]
        elif isinstance(raw_banned, str):
            banned_words = [w.strip()[:40] for w in studio._TAG_SPLIT_RE.split(raw_banned) if w.strip()][:80]
        else:
            raise ValueError("禁用词列表格式无效")
    else:
        banned_words = list(old_vp["banned_words"])
    style_preset = str(data.get("style_preset") if "style_preset" in data else old_vp["style_preset"]).strip()[:80]
    preset_id = str(data.get("preset_id") if "preset_id" in data else old_vp["preset_id"]).strip()[:80]
    platform_override = str(data.get("platform_override") if "platform_override" in data else old_vp["platform_override"]).strip()[:40]
    renwei_enabled = 1 if (bool(data.get("renwei_enabled")) if "renwei_enabled" in data else bool(old_vp["renwei_enabled"])) else 0
    auto_temp_enabled = 1 if (bool(data.get("auto_temp_enabled")) if "auto_temp_enabled" in data else bool(old_vp["auto_temp_enabled"])) else 0
    anti_ai_enabled = 1 if (bool(data.get("anti_ai_enabled")) if "anti_ai_enabled" in data else bool(old_vp.get("anti_ai_enabled", True))) else 0
    style_note = str(data.get("style_note") if "style_note" in data else old_vp["style_note"]).strip()[:300]
    now_ts = service.now()
    conn.execute(
        "INSERT INTO app_studio_voice_profile("
        "project_id, sample_text, banned_words_json, style_preset, preset_id, "
        "platform_override, renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note, updated_at"
        ") VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(project_id) DO UPDATE SET "
        "sample_text = excluded.sample_text, banned_words_json = excluded.banned_words_json, "
        "style_preset = excluded.style_preset, preset_id = excluded.preset_id, "
        "platform_override = excluded.platform_override, renwei_enabled = excluded.renwei_enabled, "
        "auto_temp_enabled = excluded.auto_temp_enabled, anti_ai_enabled = excluded.anti_ai_enabled, "
        "style_note = excluded.style_note, updated_at = excluded.updated_at",
        (
            pid, sample_text, json.dumps(banned_words, ensure_ascii=False),
            style_preset, preset_id, platform_override, renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note, now_ts,
        ),
    )
    vp = studio._read_voice_profile(conn, pid)
    conn.commit()
    from . import moyu_studio_style
    sctx = studio._read_project_style_context(conn, pid, bid)
    eff_preset, is_auto = moyu_studio_style.resolve_effective_preset(
        vp, platform=sctx["platform"], genre=sctx["genre"], channel=sctx["channel"],
        summary=sctx["summary"], tags=sctx["tags"],
    )
    return handler.send_json(200, {
        "ok": True,
        "voice_profile": vp,
        "effective_preset_id": eff_preset["id"],
        "is_auto_recommended": is_auto,
    })


def _digest_plan(conn: sqlite3.Connection, pid: str, bid: str, chapter: Mapping[str, Any],
                 blueprint: Any) -> Mapping[str, Any]:
    """优先采用章纲绑定。只有旧书未绑定且两边都没有同名歧义时才按标题补全。"""
    plans = [
        plan
        for volume in studio._optional_list(studio._optional_mapping(blueprint).get("volumes"))
        for plan in studio._optional_list(studio._optional_mapping(volume).get("chapters"))
        if isinstance(plan, Mapping)
    ]
    linked = [p for p in plans if p.get("chapter_id") == chapter["id"]]
    if linked:
        return linked[0] if len(linked) == 1 else {}
    row = conn.execute(
        "SELECT plan_id FROM app_chapter_structure WHERE project_id=? AND branch_id=? AND chapter_id=?",
        (pid, bid, chapter["id"]),
    ).fetchone()
    if row and row["plan_id"]:
        matches = [p for p in plans if p.get("id") == row["plan_id"] and not p.get("chapter_id")]
        return matches[0] if len(matches) == 1 else {}
    title = chapter["title"].strip()
    by_title = [p for p in plans if str(p.get("title") or "").strip() == title]
    if not title or len(by_title) != 1 or by_title[0].get("chapter_id"):
        return {}
    others = conn.execute(
        "SELECT n.title,s.plan_id FROM document_node n LEFT JOIN app_chapter_structure s ON s.chapter_id=n.id "
        "AND s.project_id=n.project_id AND s.branch_id=n.branch_id "
        "WHERE n.project_id=? AND n.branch_id=? AND n.kind='chapter' AND n.id!=? "
        "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id=n.id)",
        (pid, bid, chapter["id"]),
    )
    # 与本章和章纲的标题使用同一种空白清理规则，包括全角空格。
    plan_id = by_title[0].get("id")
    if any(other["title"].strip() == title or (plan_id and other["plan_id"] == plan_id) for other in others):
        return {}
    return by_title[0]


def chapter_auto_digest(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("参数必须为 JSON 对象")
    target_cid = str(data.get("chapter_id") or "").strip() or None
    cur_ch, prev_ch, ord_num, total_chs = studio._single_chapter_bundle(conn, service, pid, bid, target_cid)
    if cur_ch is None:
        raise ValueError("目标章节不存在或已删除")
    body_val = str(data.get("body") if data.get("body") is not None else cur_ch.get("body") or "").strip()
    paras = [p.strip() for p in body_val.replace("\r\n", "\n").split("\n") if p.strip()]
    first_p = paras[0][:90] if paras else ""
    last_p = paras[-1][-110:] if paras else ""
    bp_goal = ""
    bp_pov = ""
    bp_row = conn.execute(
        "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
        (pid, bid),
    ).fetchone()
    if bp_row and bp_row["payload_json"]:
        try:
            planned = _digest_plan(conn, pid, bid, cur_ch, json.loads(bp_row["payload_json"]))
            bp_goal = str(planned.get("goal") or planned.get("summary") or "").strip()[:240]
            bp_pov = str(planned.get("pov") or "").strip()[:80]
        except (TypeError, json.JSONDecodeError):
            pass
    prof_row = conn.execute(
        "SELECT pov, protagonist FROM app_studio_project_profile WHERE project_id = ?",
        (pid,),
    ).fetchone()
    auto_pov = (
        cur_ch["pov"].strip()
        or bp_pov
        or (prev_ch["pov"].strip() if prev_ch else "")
        or (str(prof_row["pov"] or "").strip() if prof_row else "")
        or (f"{str(prof_row['protagonist']).strip()}（第三人称限知）" if prof_row and prof_row["protagonist"] else "第三人称限知")
    )
    auto_goal = (
        cur_ch["chapter_goal"].strip()
        or bp_goal
        or (prev_ch["next_brief"].strip()[:180] if prev_ch and prev_ch.get("next_brief") else "")
        or (f"推进《{cur_ch['title']}》主线：{first_p}" if first_p else f"完成《{cur_ch['title']}》核心剧情推进")
    )
    auto_scene = (
        cur_ch["scene_plan"].strip()
        or (f"开场：{first_p[:56]} → 收束：{last_p[:56]}" if first_p and last_p and first_p != last_p else auto_goal)
    )
    auto_recap = cur_ch["recap"].strip() or (f"{first_p[:70]}……{last_p[-70:]}" if len(body_val) > 160 else body_val[:140])
    auto_hook = cur_ch["hook"].strip() or last_p[:110]
    auto_next = cur_ch["next_brief"].strip() or (f"承接《{cur_ch['title']}》尾段悬念（{last_p[-60:]}）继续推进。" if last_p else "")

    # 同步提炼本章世界账本变动（人物状态/关系/时间线/伏笔推进/新实体），默认先走零成本现代白话规则抽取，若显式请求且已配模型则增强提炼
    ent_rows_dig = conn.execute(
        "SELECT id, kind, canonical_name, aliases_json FROM entity "
        "WHERE project_id = ? AND status != 'archived' LIMIT 160",
        (pid,),
    ).fetchall()
    name_to_ent_dig: dict[str, tuple[str, str]] = {}
    for er in ent_rows_dig:
        nm = str(er["canonical_name"] or "").strip()
        if nm:
            name_to_ent_dig[nm] = (er["id"], er["kind"])
        for al in studio._decode_tags_json(er["aliases_json"]):
            if al and al not in name_to_ent_dig:
                name_to_ent_dig[al] = (er["id"], er["kind"])

    ledger_states = studio._extract_modern_draft_states(body_val, name_to_ent_dig)
    ledger_relations: list[dict[str, str]] = []
    ledger_timeline: list[dict[str, str]] = []
    ledger_foreshadow: list[dict[str, str]] = []
    ledger_new_entities: list[dict[str, str]] = []
    use_ai_digest = bool(data.get("use_ai", False))
    digest_source = "heuristic"
    digest_model_used = ""
    digest_telemetry: dict[str, Any] = {}
    digest_degraded = False
    digest_ai_error = ""

    # 规则兜底：如正文满 200 字，自动生成 1 条关键时间线事件，并扫描是否呼应已有未回收伏笔
    if len(body_val) >= 120:
        ledger_timeline.append({
            "title": f"《{cur_ch['title']}》关键推进",
            "event_time": f"第 {ord_num} 章",
            "summary": (auto_recap or first_p)[:120],
        })
    # 离线规则不做词法猜测推进伏笔，避免无原文证据的自动链接污染作者手工确认的 plant -> develop -> payoff 证据链

    if use_ai_digest and len(body_val) >= 40:
        existing_plot_links_dig: set[str] = set()
        existing_plot_texts_dig: set[str] = set()
        try:
            linked_rows_dig = conn.execute(
                "SELECT DISTINCT l.plot_id, COALESCE(p.text, '') AS plot_text "
                "FROM app_foreshadow_link l LEFT JOIN app_plot_item p ON p.id = l.plot_id "
                "WHERE l.project_id = ? AND l.branch_id = ? AND l.chapter_id = ?",
                (pid, bid, cur_ch["id"]),
            ).fetchall()
            for lr in linked_rows_dig:
                if lr["plot_id"]:
                    existing_plot_links_dig.add(str(lr["plot_id"]).strip())
                norm_pt = str(lr["plot_text"] or "").strip()
                if norm_pt:
                    existing_plot_texts_dig.add(norm_pt)
        except sqlite3.DatabaseError:
            existing_plot_links_dig = set()
            existing_plot_texts_dig = set()
        open_plots_dig = conn.execute(
            "SELECT id, stage, text FROM app_plot_item "
            "WHERE project_id = ? AND branch_id = ? AND archived = 0 AND stage IN ('setup', 'develop') "
            "ORDER BY rowid DESC LIMIT 12",
            (pid, bid),
        ).fetchall()
        try:
            settings_payload_dig = moyu_model_connections._payload(conn, pid)
            rr_dig = studio._read_role_routing(conn, pid, settings_payload_dig)
            dig_cfg = studio._resolve_role_runtime_config(
                conn, pid, settings_payload_dig,
                rr_dig.get("editor_connection_id") or rr_dig.get("junior_editor_connection_id") or "",
                "summary", moyu_model_connections,
            )
            has_saved_dig = studio._has_saved_db_model_settings(conn, pid)
            if dig_cfg and dig_cfg.get("base_url") and not studio._is_synthetic_test_config(dig_cfg, has_saved_settings=has_saved_dig):
                known_names = [str(er["canonical_name"]) for er in ent_rows_dig[:30] if er["canonical_name"]]
                plot_ctx = "\n".join(f"- [{p['id']}] {str(p['text'] or '')[:80]}" for p in open_plots_dig[:8])
                # 读取当前已有活跃状态与关系，强制模型只做“增量提取”并沿用规范槽位，杜绝重复建账与同义槽位分裂
                order = studio._active_chapter_ordinal_map(conn, pid, bid)
                existing_st_rows = moyu_studio_memory.ledger_states(
                    conn, pid, bid, order, ord_num, selection=moyu_studio_memory.LedgerSelection(),
                    allow_future=False, limit=20,
                )
                existing_st_lines: list[str] = []
                seen_exs: set[tuple[str, str]] = set()
                for esr in existing_st_rows:
                    ek = (str(esr["entity_name"]), str(esr["attribute"]))
                    if ek in seen_exs:
                        continue
                    seen_exs.add(ek)
                    try:
                        ev_s = json.loads(esr["value_json"])
                    except Exception:
                        ev_s = esr["value_json"]
                    existing_st_lines.append(f"- {ek[0]}·{ek[1]}：{str(ev_s)[:60]}")
                existing_rel_rows = moyu_studio_memory.relations_at(
                    conn, pid, bid, order, ord_num,
                )[:14]
                existing_rel_txt = "；".join(
                    f"{rr['fn']}→{rr['tn']}({rr['relation_type']})" for rr in existing_rel_rows
                )
                sys_dig = (
                    "你是长篇小说【世界账本记录官】，负责在作者写完一章后精准提炼章节回顾与世界观增量变化，防止后续章节失忆、吃设定或漏伏笔。\n"
                    "【三大防污染铁律】\n"
                    "1. 客观事实 vs 对话话术隔离：严禁把人物台词里的谎言、吹牛、威胁、条件假设（「要是/如果」）、反话、梦境或回忆当作当前已发生的客观状态入账！每条状态必须附本章旁白或明确坐实的原文 quote。\n"
                    "2. 只提增量变化：对比【当前已有活跃状态与关系】，未发生改变的状态绝对不要重复输出。\n"
                    "3. 属性槽位严格归一：attribute 仅允许使用「生死状态 / 伤势状态 / 当前境界 / 当前位置 / 持有物品/能力 / 身份/阵营」六类标准名。\n"
                    "严格只输出合法 JSON 对象，禁止 Markdown 围栏与多余说明。"
                )
                usr_dig = (
                    f"章节：《{cur_ch['title']}》（第 {ord_num} 章）\n"
                    f"已知核心设定/人物：{('、'.join(known_names)) or '暂无'}\n"
                    f"当前已有活跃状态（未变化勿重复提）：\n{chr(10).join(existing_st_lines) if existing_st_lines else '暂无'}\n"
                    f"当前已有关系：{existing_rel_txt or '暂无'}\n"
                    f"未回收伏笔清单：\n{plot_ctx or '暂无'}\n\n"
                    f"本章正文：\n<<<\n{studio._sample_audit_excerpt(body_val)}\n>>>\n\n"
                    "请提取严格 JSON（无变化的数组留空 []，绝不胡编；人物名必须优先使用【已知核心设定/人物】中的标准全称；不要输出「原文未提及」占位条）：\n"
                    '{"recap":"80-160字本章精准剧情摘要","hook":"本章结尾悬念钩子","next_brief":"下一章必须承接的局面与任务",'
                    '"character_states":[{"entity_name":"人物名","attribute":"生死状态|伤势状态|当前境界|当前位置|持有物品/能力|身份/阵营","value":"最新客观状态","quote":"本章原文依据短句"}],'
                    '"relationships":[{"from":"人物A","to":"人物B","relation_type":"宿敌|盟友|师徒|上下级|暧昧|反目","note":"本章关系变化说明"}],'
                    '"timeline_events":[{"title":"12字内关键事件名","event_time":"时间标记","summary":"一句话经过"}],'
                    '"foreshadow_updates":[{"plot_id":"已有伏笔id或空","plot_text":"伏笔内容","action":"setup|develop|payoff","note":"本章推进或新埋说明"}],'
                    '"new_entities":[{"kind":"人物|地点|物品|势力|规则","name":"新出场关键名称","description":"一句话定位"}]}'
                )
                conn.commit()
                parsed_dig, _raw_dig = studio._call_conception_llm(
                    moyu_provider, dig_cfg, sys_dig, usr_dig,
                    preferred_max_tokens=4096, temperature=0.25,
                    idle_timeout=60, total_timeout=120,
                    stage_label="chapter_digest", telemetry_out=digest_telemetry,
                    task="summary", service=service, pid=pid, bid=bid,
                )
                if isinstance(parsed_dig, Mapping):
                    digest_source = "ai"
                    digest_model_used = str(dig_cfg.get("model") or "")
                    if str(parsed_dig.get("recap") or "").strip():
                        auto_recap = str(parsed_dig["recap"]).strip()
                    if str(parsed_dig.get("hook") or "").strip():
                        auto_hook = str(parsed_dig["hook"]).strip()
                    if str(parsed_dig.get("next_brief") or "").strip():
                        auto_next = str(parsed_dig["next_brief"]).strip()
                    if isinstance(parsed_dig.get("character_states"), list):
                        ledger_states = [
                            {
                                "entity_name": str(x.get("entity_name") or "").strip()[:32],
                                "attribute": str(x.get("attribute") or "状态").strip()[:32],
                                "value": str(x.get("value") or "").strip()[:80],
                                "quote": str(x.get("quote") or "").strip()[:120],
                            }
                            for x in parsed_dig["character_states"][:8]
                            if isinstance(x, Mapping) and str(x.get("entity_name") or "").strip() and str(x.get("value") or "").strip()
                        ]
                    if isinstance(parsed_dig.get("relationships"), list):
                        ledger_relations = [
                            {
                                "from": str(x.get("from") or "").strip()[:32],
                                "to": str(x.get("to") or "").strip()[:32],
                                "relation_type": str(x.get("relation_type") or "关联").strip()[:24],
                                "note": str(x.get("note") or "").strip()[:100],
                            }
                            for x in parsed_dig["relationships"][:6]
                            if isinstance(x, Mapping) and str(x.get("from") or "").strip() and str(x.get("to") or "").strip()
                        ]
                    if isinstance(parsed_dig.get("timeline_events"), list):
                        ledger_timeline = [
                            {
                                "title": str(x.get("title") or "").strip()[:48],
                                "event_time": str(x.get("event_time") or f"第 {ord_num} 章").strip()[:32],
                                "summary": str(x.get("summary") or "").strip()[:140],
                            }
                            for x in parsed_dig["timeline_events"][:4]
                            if isinstance(x, Mapping) and str(x.get("title") or "").strip()
                        ]
                    if isinstance(parsed_dig.get("foreshadow_updates"), list):
                        known_open_plot_ids_dig = {str(p["id"]).strip() for p in open_plots_dig if p["id"]}
                        existing_plot_prefixes_dig = {t[:80] for t in existing_plot_texts_dig if len(t) >= 20}
                        ledger_foreshadow = []
                        for x in parsed_dig["foreshadow_updates"][:6]:
                            if not isinstance(x, Mapping):
                                continue
                            pid_x = str(x.get("plot_id") or "").strip()
                            ptext_x = str(x.get("plot_text") or "").strip()[:120]
                            is_known_open = pid_x in known_open_plot_ids_dig
                            if not (is_known_open or ptext_x):
                                continue
                            if pid_x and pid_x in existing_plot_links_dig:
                                continue
                            if not is_known_open and (
                                ptext_x in existing_plot_texts_dig
                                or (len(ptext_x) >= 20 and ptext_x[:80] in existing_plot_prefixes_dig)
                            ):
                                continue
                            act_x = str(x.get("action") or "develop").strip()
                            ledger_foreshadow.append({
                                "plot_id": pid_x if is_known_open else "",
                                "plot_text": ptext_x,
                                "action": act_x if act_x in {"setup", "develop", "payoff"} else "develop",
                                "note": str(x.get("note") or "").strip()[:120],
                            })
                    if isinstance(parsed_dig.get("new_entities"), list):
                        ledger_new_entities = [
                            {
                                "kind": str(x.get("kind") or "人物").strip() if str(x.get("kind") or "").strip() in {"人物", "地点", "物品", "势力", "规则", "世界观", "其他"} else "其他",
                                "name": str(x.get("name") or "").strip()[:36],
                                "description": str(x.get("description") or "").strip()[:160],
                            }
                            for x in parsed_dig["new_entities"][:6]
                            if isinstance(x, Mapping) and str(x.get("name") or "").strip() and str(x.get("name") or "").strip() not in name_to_ent_dig
                        ]
                else:
                    digest_degraded = True
                    digest_ai_error = "模型未返回可解析的章节记忆 JSON"
            else:
                digest_degraded = True
                digest_ai_error = "当前作品未连接可用在线模型"
        except Exception as exc:
            digest_degraded = True
            digest_ai_error = str(exc)[:160]

    return handler.send_json(200, {
        "ok": True,
        "source": digest_source,
        "model_used": digest_model_used,
        "degraded": digest_degraded,
        "ai_error": digest_ai_error,
        "telemetry": digest_telemetry,
        "chapter_id": cur_ch["id"],
        "ordinal": ord_num,
        "total_chapters": total_chs,
        "digest": {
            "chapter_goal": auto_goal[:400],
            "scene_plan": auto_scene[:400],
            "pov": auto_pov[:120],
            "recap": auto_recap[:360],
            "hook": auto_hook[:220],
            "next_brief": auto_next[:300],
        },
        "ledger_updates": {
            "character_states": ledger_states,
            "relationships": ledger_relations,
            "timeline_events": ledger_timeline,
            "foreshadow_updates": ledger_foreshadow,
            "new_entities": ledger_new_entities,
        },
    })


def batch_extract_cards(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("批量抽卡参数必须为 JSON 对象")
    raw_cids = data.get("chapter_ids")
    if not isinstance(raw_cids, list) or not raw_cids:
        raise ValueError("请先选择至少 1 个待分析章节")
    picked_ids = [str(cid).strip() for cid in raw_cids if str(cid).strip()][:5]
    if not picked_ids:
        raise ValueError("未提供有效的章节编号")
    selected_chs = studio._select_chapters(service, conn, picked_ids)
    non_empty_chs = [c for c in selected_chs if str(c.get("body") or "").strip()]
    if not non_empty_chs:
        raise ValueError("所选章节正文均为空，无法用 AI 提炼设定卡")
    settings_payload_ex = moyu_model_connections._payload(conn, pid)
    has_saved_ex = studio._has_saved_db_model_settings(conn, pid)
    rr_ex = studio._read_role_routing(conn, pid, settings_payload_ex)
    ex_cfg = studio._resolve_role_runtime_config(
        conn, pid, settings_payload_ex,
        rr_ex.get("editor_connection_id") or rr_ex.get("junior_editor_connection_id") or "",
        "summary", moyu_model_connections,
    )
    force_ai_ex = bool(data.get("force_ai", False))
    if not ex_cfg or not ex_cfg.get("base_url") or (not force_ai_ex and studio._is_synthetic_test_config(ex_cfg, has_saved_settings=has_saved_ex)):
        raise ValueError("当前作品尚未连接可用在线模型，请先在「模型与风格」连接或复用已连模型")
    ent_rows_ex = conn.execute(
        "SELECT canonical_name, aliases_json FROM entity WHERE project_id = ? AND status != 'archived' LIMIT 200",
        (pid,),
    ).fetchall()
    existing_names_lower: set[str] = set()
    known_list_ex: list[str] = []
    for er in ent_rows_ex:
        nm = str(er["canonical_name"] or "").strip()
        if nm:
            existing_names_lower.add(nm.lower())
            known_list_ex.append(nm)
        for al in studio._decode_tags_json(er["aliases_json"]):
            if al:
                existing_names_lower.add(al.lower())
    per_ch_cap = max(1400, min(3200, 12000 // max(1, len(non_empty_chs))))
    excerpts: list[str] = []
    for ch_item in non_empty_chs:
        b_txt = str(ch_item.get("body") or "").strip()
        if len(b_txt) > per_ch_cap:
            half = per_ch_cap // 2
            b_txt = b_txt[:half] + "\n……（中段略）……\n" + b_txt[-half:]
        excerpts.append(f"【章节：《{ch_item.get('title') or '未命名章节'}》】\n{b_txt}")
    sys_ex = (
        "你是长篇小说【世界设定库整理官】，负责从多章正文中精准提炼尚未入库的核心人物、地点、物品、势力与世界规则设定卡。"
        "严禁把剧情句子截断充当卡片名；每张卡片必须有准确短名称、明确分类和凝练可复用的设定描述。严格只输出合法 JSON 对象，不要解释或 Markdown 代码块。"
    )
    usr_ex = (
        f"已入库设定（请跳过，避免重复）：{('、'.join(known_list_ex[:50])) or '暂无'}\n\n"
        f"以下为连续 {len(non_empty_chs)} 章正文：\n" + "\n\n".join(excerpts) + "\n\n"
        "请提炼 3–12 张高价值未入库设定卡，严格按以下 JSON 格式返回：\n"
        '{"cards":[{"type":"人物|地点|物品|势力|规则","name":"2-16字准确专有名词","aliases":["可选别名"],"description":"40-160字清晰设定描述（身份/功能/立场/原文关键线索）"}]}'
    )
    conn.commit()
    ex_telemetry: dict[str, Any] = {}
    parsed_ex, _raw_ex = studio._call_conception_llm(
        moyu_provider, ex_cfg, sys_ex, usr_ex,
        preferred_max_tokens=4096, temperature=0.25,
        idle_timeout=90, total_timeout=180,
        stage_label="batch_extract", telemetry_out=ex_telemetry,
        task="summary", service=service, pid=pid, bid=bid,
    )
    raw_cards = []
    if isinstance(parsed_ex, Mapping):
        for k in ("cards", "entities", "records", "items"):
            if isinstance(parsed_ex.get(k), list):
                raw_cards = parsed_ex[k]
                break
    valid_types = {"人物", "地点", "物品", "势力", "规则", "设定"}
    cleaned_cards: list[dict[str, Any]] = []
    seen_new: set[str] = set()
    for item in raw_cards[:20]:
        if not isinstance(item, Mapping):
            continue
        nm = str(item.get("name") or "").strip()[:36]
        if not nm or len(nm) < 2 or nm.lower() in existing_names_lower or nm.lower() in seen_new:
            continue
        seen_new.add(nm.lower())
        tp = str(item.get("type") or item.get("kind") or "设定").strip()
        if tp not in valid_types:
            tp = "设定"
        desc = str(item.get("description") or "").strip()[:360]
        raw_al = item.get("aliases")
        aliases = [str(a).strip()[:24] for a in raw_al if str(a).strip()][:5] if isinstance(raw_al, list) else []
        cleaned_cards.append({
            "name": nm,
            "type": tp,
            "aliases": aliases,
            "description": desc or f"AI 从《{non_empty_chs[0].get('title') or '正文'}》等章节提炼的{tp}",
            "count": 1,
            "chapterCount": len(non_empty_chs),
            "source": "ai",
        })
    if not cleaned_cards:
        raise ValueError("模型未从所选章节中提取到新的有效设定卡（可能均已入库或输出格式异常），请换章节范围或重试")
    return handler.send_json(200, {
        "ok": True,
        "source": "ai",
        "model_used": str(ex_cfg.get("model") or ""),
        "telemetry": ex_telemetry,
        "chapters_analyzed": len(non_empty_chs),
        "cards": cleaned_cards,
    })


def world_ledger_commit(request: studio.StudioPostRequest) -> None:
    handler = request.handler
    service = request.service
    conn = request.conn
    pid = request.pid
    bid = request.bid
    data = request.data
    if not isinstance(data, dict):
        raise ValueError("世界账本写入参数必须为 JSON 对象")
    target_cid = str(data.get("chapter_id") or "").strip() or None
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    cur_ch_wl, _, ord_wl, _ = studio._single_chapter_bundle(conn, service, pid, bid, target_cid)
    if target_cid and not cur_ch_wl:
        raise ValueError("所选章节已移除或不属于当前作品，请刷新后重试")
    cid_wl = str(cur_ch_wl["id"]) if cur_ch_wl else None
    now_ts = service.now()
    ent_rows_wl = conn.execute(
        "SELECT id, kind, canonical_name, aliases_json FROM entity WHERE project_id = ? AND status != 'archived'",
        (pid,),
    ).fetchall()
    name_to_id: dict[str, str] = {}
    id_to_kind: dict[str, str] = {}
    for er in ent_rows_wl:
        eid_s = str(er["id"])
        id_to_kind[eid_s] = str(er["kind"] or "其他")
        nm = str(er["canonical_name"] or "").strip()
        if nm:
            name_to_id[nm] = eid_s
        for al in studio._decode_tags_json(er["aliases_json"]):
            if al and al not in name_to_id:
                name_to_id[al] = eid_s

    counts = {"entities": 0, "character_states": 0, "relationships": 0, "timeline_events": 0, "foreshadow_updates": 0, "digest_saved": False}

    def _ensure_entity_id(ename: str, default_kind: str = "人物", desc: str = "") -> str:
        clean = str(ename or "").strip()[:48]
        if not clean:
            return ""
        if clean in name_to_id:
            return name_to_id[clean]
        low_clean = clean.casefold()
        for nm, eid in name_to_id.items():
            if nm.casefold() == low_clean:
                name_to_id[clean] = eid
                return eid
        new_eid = f"ent_{uuid.uuid4().hex[:12]}"
        conn.execute(
            "INSERT INTO entity(id, project_id, kind, canonical_name, aliases_json, status) "
            "VALUES(?, ?, ?, ?, '[]', 'active')",
            (new_eid, pid, default_kind, clean),
        )
        conn.execute(
            "INSERT OR REPLACE INTO app_entity_meta(entity_id, description, updated_at) VALUES(?, ?, ?)",
            (new_eid, desc[:300], now_ts),
        )
        # 仅给本次新建的卡记录出处。作者已有卡片及手工限定的可见范围原样保留。
        if cid_wl:
            moyu_records.write_scope(conn, new_eid, {"source_chapter_id": cid_wl, "branch_id": bid}, now_ts)
        name_to_id[clean] = new_eid
        id_to_kind[new_eid] = default_kind
        counts["entities"] += 1
        return new_eid

    # 在同一写事务中核对提炼所依据的章节和摘要，其他窗口的更新不可被旧提炼抹掉。
    expected_revision = data.get("expected_revision_id")
    if expected_revision and (not cur_ch_wl or cur_ch_wl["revision_id"] != expected_revision):
        raise ValueError("章节正文已有修改，请重新提炼后再确认")
    expected_digest = data.get("expected_digest")
    if expected_digest is not None:
        if not isinstance(expected_digest, dict) or not cur_ch_wl:
            raise ValueError("无法确认摘要来源，请刷新章节")
        for field, expected in expected_digest.items():
            if field not in {"recap", "hook", "next_brief"} or cur_ch_wl[field] != expected:
                raise ValueError("章节摘要已有修改，请重新核对后再写入")
    saved_digest: dict[str, str] = {}
    dig_in = data["digest"] if isinstance(data.get("digest"), Mapping) else None
    if dig_in and cid_wl:
        meta_row = conn.execute("SELECT chapter_id FROM app_chapter_meta WHERE chapter_id = ?", (cid_wl,)).fetchone()
        limits = {"recap": 360, "hook": 220, "next_brief": 300, "chapter_goal": 400, "scene_plan": 400, "pov": 120}
        clean_dig = {}
        for col, limit in limits.items():
            text = str(dig_in.get(col) or "").strip()
            if len(text) > limit:
                raise ValueError(f"该项摘要最多 {limit} 字，请精简后再提交")
            clean_dig[col] = text
            if text:
                saved_digest[col] = text
        if any(clean_dig.values()):
            if meta_row is None:
                conn.execute(
                    "INSERT INTO app_chapter_meta("
                    "  chapter_id, status, chapter_goal, scene_plan, pov, foreshadowing_op, hook, next_brief, recap, updated_at"
                    ") VALUES(?, '草稿', ?, ?, ?, '', ?, ?, ?, ?)",
                    (
                        cid_wl,
                        clean_dig["chapter_goal"],
                        clean_dig["scene_plan"],
                        clean_dig["pov"],
                        clean_dig["hook"],
                        clean_dig["next_brief"],
                        clean_dig["recap"],
                        now_ts,
                    ),
                )
                counts["digest_saved"] = True
            else:
                updates_sql: list[str] = []
                updates_val: list[Any] = []
                for col, val_s in clean_dig.items():
                    if val_s:
                        updates_sql.append(f"{col} = ?")
                        updates_val.append(val_s)
                updates_sql.append("updated_at = ?")
                updates_val.append(now_ts)
                updates_val.append(cid_wl)
                conn.execute(f"UPDATE app_chapter_meta SET {', '.join(updates_sql)} WHERE chapter_id = ?", updates_val)
                counts["digest_saved"] = True

    # 2. 新设定实体
    for ne in (data["new_entities"] if isinstance(data.get("new_entities"), list) else [])[:12]:
        if not isinstance(ne, Mapping):
            continue
        nm = str(ne.get("name") or "").strip()[:48]
        if not nm or nm in name_to_id:
            continue
        kd = str(ne.get("kind") or "人物").strip()
        if kd not in {"人物", "地点", "物品", "势力", "规则", "世界观", "其他"}:
            kd = "其他"
        _ensure_entity_id(nm, kd, str(ne.get("description") or "").strip())

    # 3. 人物状态变化（先做同义属性槽位归一，杜绝 伤势 vs 伤势状态 / 持有物品 vs 持有物品/能力 分裂堆积）
    _attr_canon_map = {
        "生死": "生死状态", "存活": "生死状态", "存活状态": "生死状态", "生命状态": "生死状态",
        "伤势": "伤势状态", "身体状态": "伤势状态", "身体状况": "伤势状态", "健康状态": "伤势状态", "受伤": "伤势状态",
        "境界": "当前境界", "修为": "当前境界", "实力": "当前境界", "实力境界": "当前境界", "武功境界": "当前境界",
        "位置": "当前位置", "地点": "当前位置", "所在位置": "当前位置", "所在地": "当前位置",
        "持有物品": "持有物品/能力", "持有能力": "持有物品/能力", "物品": "持有物品/能力", "武器": "持有物品/能力", "法宝": "持有物品/能力", "底牌": "持有物品/能力",
        "身份": "身份/阵营", "阵营": "身份/阵营", "所属势力": "身份/阵营", "立场": "身份/阵营",
    }
    _attr_syn_groups: dict[str, tuple[str, ...]] = {
        "生死状态": ("生死状态", "生死", "存活", "存活状态", "生命状态"),
        "伤势状态": ("伤势状态", "伤势", "身体状态", "身体状况", "健康状态", "受伤"),
        "当前境界": ("当前境界", "境界", "修为", "实力", "实力境界", "武功境界"),
        "当前位置": ("当前位置", "位置", "地点", "所在位置", "所在地"),
        "持有物品/能力": ("持有物品/能力", "持有物品", "持有能力", "物品", "武器", "法宝", "底牌"),
        "身份/阵营": ("身份/阵营", "身份", "阵营", "所属势力", "立场"),
    }
    for st in (data["character_states"] if isinstance(data.get("character_states"), list) else [])[:16]:
        if not isinstance(st, Mapping):
            continue
        en = str(st.get("entity_name") or "").strip()[:48]
        raw_attr = str(st.get("attribute") or "").strip()[:60]
        attr = _attr_canon_map.get(raw_attr, raw_attr)
        val = str(st.get("value") or "").strip()[:120]
        if not en or not attr or not val:
            continue
        # 状态会变化，不把本章的状态永久复制进人物简介。
        eid = _ensure_entity_id(en)
        if not eid:
            continue
        close_attrs = _attr_syn_groups.get(attr, (attr,))
        close_iso, open_iso = studio._next_monotonic_iso_pair(conn, pid, bid, eid, attr, attributes=close_attrs)
        for ca in close_attrs:
            conn.execute(
                "UPDATE character_state SET valid_end = ? "
                "WHERE project_id = ? AND branch_id = ? AND entity_id = ? AND attribute = ? "
                "AND (valid_end IS NULL OR valid_end = '')",
                (close_iso, pid, bid, eid, ca),
            )
        csid = f"cs_{uuid.uuid4().hex[:12]}"
        # 只有世界账本自身关闭的状态参与按章回放。保留原来的单条现行状态供其他入口使用。
        kscope_str = json.dumps({
            "source_chapter_id": cid_wl, "studio_ledger": True, "studio_replaced_at": close_iso,
        }, ensure_ascii=False) if cid_wl else "{}"
        conn.execute(
            "INSERT INTO character_state(id, project_id, branch_id, entity_id, attribute, "
            "value_json, event_id, valid_start, valid_end, knowledge_scope_json, source_assertion_id) "
            "VALUES(?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, NULL)",
            (csid, pid, bid, eid, attr, json.dumps(val, ensure_ascii=False), open_iso, kscope_str),
        )
        counts["character_states"] += 1

    # 4. 用稳定章节 ID 记录关系变化，回改旧章时按当前章节顺序回放。
    relation_order = studio._active_chapter_ordinal_map(conn, pid, bid)
    for rel in (data["relationships"] if isinstance(data.get("relationships"), list) else [])[:12]:
        if not isinstance(rel, Mapping):
            continue
        fn = str(rel.get("from") or "").strip()[:48]
        tn = str(rel.get("to") or "").strip()[:48]
        rt = str(rel.get("relation_type") or "").strip()[:32]
        nt = str(rel.get("note") or "").strip()[:160]
        if not fn or not tn or fn == tn or not rt:
            continue
        feid = _ensure_entity_id(fn, "人物")
        teid = _ensure_entity_id(tn, "人物")
        if not feid or not teid or feid == teid:
            continue
        moyu_studio_memory.record_relation(
            conn, pid, bid, relation_order, cid_wl, feid, teid, rt, nt, now_ts,
        )
        counts["relationships"] += 1

    # 5. 时间线事件
    max_ord_row = conn.execute(
        "SELECT COALESCE(MAX(ordinal), 0) FROM app_timeline_event WHERE project_id = ? AND branch_id = ?",
        (pid, bid),
    ).fetchone()
    next_tl_ord = int(max_ord_row[0] or 0)
    for ev in (data["timeline_events"] if isinstance(data.get("timeline_events"), list) else [])[:8]:
        if not isinstance(ev, Mapping):
            continue
        tt = str(ev.get("title") or "").strip()[:80]
        if not tt:
            continue
        et = str(ev.get("event_time") or (f"第 {ord_wl} 章" if ord_wl else "")).strip()[:48]
        sm = str(ev.get("summary") or "").strip()[:240]
        dup_tl = conn.execute(
            "SELECT id FROM app_timeline_event WHERE project_id = ? AND branch_id = ? AND title = ? AND COALESCE(chapter_id, '') = ?",
            (pid, bid, tt, cid_wl or ""),
        ).fetchone()
        if dup_tl is None:
            next_tl_ord += 1
            tlid = f"tl_{uuid.uuid4().hex[:12]}"
            conn.execute(
                "INSERT INTO app_timeline_event(id, project_id, branch_id, title, event_time, chapter_id, "
                "entity_ids_json, summary, status, ordinal, created_at, updated_at, evidence_json) "
                "VALUES(?, ?, ?, ?, ?, ?, '[]', ?, 'occurred', ?, ?, ?, '{}')",
                (tlid, pid, bid, tt, et, cid_wl, sm, next_tl_ord, now_ts, now_ts),
            )
            counts["timeline_events"] += 1

    # 6. 伏笔埋设 / 推进 / 回收（同步 app_plot_item + app_foreshadow_link）
    for fs in (data["foreshadow_updates"] if isinstance(data.get("foreshadow_updates"), list) else [])[:10]:
        if not isinstance(fs, Mapping):
            continue
        plot_id = str(fs.get("plot_id") or "").strip()
        plot_text = str(fs.get("plot_text") or "").strip()[:200]
        raw_action = str(fs.get("action") or "develop").strip()
        action_map = {
            "setup": "setup", "plant": "setup", "埋下": "setup", "埋设": "setup",
            "develop": "develop", "推进": "develop",
            "payoff": "payoff", "回收": "payoff", "收束": "payoff", "揭晓": "payoff",
        }
        action = action_map.get(raw_action.lower(), action_map.get(raw_action, "develop"))
        note_s = str(fs.get("note") or "").strip()[:200]
        if plot_id:
            exists_p = conn.execute(
                "SELECT id FROM app_plot_item WHERE id = ? AND project_id = ? AND branch_id = ? AND archived = 0",
                (plot_id, pid, bid),
            ).fetchone()
            if exists_p is None:
                raise ValueError("目标伏笔已归档或不存在，请刷新后重新核对")
        elif plot_text:
            matches = conn.execute(
                "SELECT id FROM app_plot_item WHERE project_id = ? AND branch_id = ? AND archived = 0 AND text = ? LIMIT 2",
                (pid, bid, plot_text),
            ).fetchall()
            if len(matches) > 1:
                raise ValueError("存在同名伏笔，请在伏笔看板核对具体条目")
            if matches:
                plot_id = str(matches[0]["id"])
            else:
                plot_id = f"plot_{uuid.uuid4().hex[:12]}"
                conn.execute(
                    "INSERT INTO app_plot_item(id, project_id, branch_id, stage, text, created_at, updated_at, archived) "
                    "VALUES(?, ?, ?, ?, ?, ?, ?, 0)",
                    (plot_id, pid, bid, action, plot_text, now_ts, now_ts),
                )
        if plot_id:
            link_kind = "plant" if action == "setup" else action
            dup_fl = conn.execute(
                "SELECT id FROM app_foreshadow_link "
                "WHERE project_id = ? AND branch_id = ? AND plot_id = ? AND COALESCE(chapter_id, '') = ? AND kind = ?",
                (pid, bid, plot_id, cid_wl or "", link_kind),
            ).fetchone()
            if dup_fl is None:
                # 补录早期章节仍要留存出处，但不能让看板阶段倒退。作者可在看板手动调整。
                moyu_records.advance_plot_stage(conn, pid, bid, plot_id, action, now_ts)
                flid = f"fl_{uuid.uuid4().hex[:12]}"
                conn.execute(
                    "INSERT INTO app_foreshadow_link(id, project_id, branch_id, plot_id, chapter_id, kind, note, created_at, updated_at, evidence_json) "
                    "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')",
                    (flid, pid, bid, plot_id, cid_wl, link_kind, note_s or plot_text, now_ts, now_ts),
                )
                counts["foreshadow_updates"] += 1

    if saved_digest and cid_wl:
        service.append_event(conn, cid_wl, "chapter.digest_saved", {"fields": sorted(saved_digest)})
    conn.commit()
    return handler.send_json(200, {"ok": True, "committed": counts, "saved_digest": saved_digest})
