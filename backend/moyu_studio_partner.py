"""第二期：灵感搭档 Agent 引擎（真流式 SSE + 多步工具调用 + 安全提案落库 + 正文三层定位改稿）。

完全独立于既有 backend/moyu_agent_chat.py（不动其 7 种既有动作契约），
同时兼容复用 app_agent_chat_session / app_agent_chat_turn 表以便刷新与备份无缝互通。
"""
from __future__ import annotations

import difflib
import hashlib
import json
import re
import sqlite3
import threading
import time
import uuid
from typing import Any, Callable, Mapping

from . import moyu_studio_outline

PARTNER_TABLES = (
    "app_studio_partner_proposal",
    "app_studio_partner_prefs",
)

_TOOL_CALL_RE = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.DOTALL | re.IGNORECASE)

_FIELD_LABELS: dict[str, str] = {
    "title": "标题",
    "genre": "题材流派",
    "tone": "读者与基调",
    "premise": "核心梗概",
    "outline": "全书总纲",
    "contract": "创作约定",
    "summary": "卷纲脉络",
    "main_target": "本卷主线目标",
    "climax_goal": "卷末终极高潮",
    "branch_lines": "支线剧情",
    "target_entity_snapshot": "状态快照",
    "core_conflict": "核心矛盾公式",
    "emotional_rhythm": "节奏与爽点定位",
    "common_sense": "世界常识",
    "cognitive_taboos": "土著认知禁区",
    "volume_rules": "本卷动作铁律",
    "negative_style_bans": "负向文风禁令",
    "stage_name": "阶段名称",
    "start_chapter": "起始章",
    "end_chapter": "结束章",
    "pacing_role": "节奏定位",
    "analysis_thinking": "作者布局思考",
    "overview": "阶段剧情总述",
    "goal": "本章细纲与冲突目标",
    "pov": "叙事视角",
    "hook": "章末断章钩子",
    "conflict_beat": "爽点与压迫节拍",
    "featured_entities": "出场人物与设定",
    "target_metrics": "量化实力变化",
    "scenes": "分场施工图",
    "name": "设定名称",
    "type": "设定分类",
    "aliases": "别名称呼",
    "description": "详细设定说明",
}

_TOOL_LABELS: dict[str, str] = {
    "search_materials": "检索全书设定与大纲",
    "get_material_detail": "读取完整资料详情",
    "get_chapter_excerpt": "查阅章节正文段落",
    "get_latest_review": "查看最新审稿报告",
    "propose_outline_patch": "生成大纲修改提案",
    "propose_record_patch": "生成设定卡修改提案",
    "propose_prose_edits": "生成正文逐条改稿提案",
}


def ensure_partner_schema(conn: sqlite3.Connection) -> None:
    """幂等初始化第二期两张扩展表（严格匹配 moyu_backups.STUDIO_TABLE_DDL）。"""
    row = conn.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' "
        "AND name IN ('app_studio_partner_proposal', 'app_studio_partner_prefs')"
    ).fetchone()
    if row and int(row[0]) >= 2:
        return
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_partner_proposal(
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          session_id TEXT NOT NULL DEFAULT '',
          turn_id TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          target_kind TEXT NOT NULL DEFAULT '',
          target_id TEXT NOT NULL DEFAULT '',
          payload_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'pending',
          result_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_partner_prefs(
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          model_connection_id TEXT NOT NULL DEFAULT '',
          thinking_enabled INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (project_id, branch_id)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_studio_partner_prop_session "
        "ON app_studio_partner_proposal(project_id, branch_id, session_id)"
    )


def _json_loads(raw: Any, fallback: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    if not raw or not isinstance(raw, str):
        return fallback
    try:
        return json.loads(raw)
    except Exception:
        return fallback


def _json_dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _short_uid(prefix: str) -> str:
    return f"{prefix}{uuid.uuid4().hex[:14]}"


def _format_val(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, str):
        return val.strip()
    if isinstance(val, list):
        parts: list[str] = []
        for item in val:
            if isinstance(item, dict):
                if "title" in item or "name" in item:
                    head = str(item.get("title") or item.get("name") or "")
                    body = str(item.get("goal") or item.get("overview") or "")
                    parts.append(f"{head}：{body}" if body else head)
                else:
                    parts.append(_json_dumps(item))
            else:
                s = str(item or "").strip()
                if s:
                    parts.append(s)
        return "\n".join(parts)
    if isinstance(val, dict):
        return _json_dumps(val)
    return str(val)


def _norm_ws(text: str) -> str:
    return re.sub(r"[ \t\r]+", " ", str(text or "")).strip()


# ---------------------------------------------------------------------------
# 1. 每本书偏好与快捷模型列表
# ---------------------------------------------------------------------------

def read_partner_prefs(conn: sqlite3.Connection, pid: str, bid: str) -> dict[str, Any]:
    ensure_partner_schema(conn)
    row = conn.execute(
        "SELECT model_connection_id, thinking_enabled, updated_at "
        "FROM app_studio_partner_prefs WHERE project_id=? AND branch_id=?",
        (pid, bid),
    ).fetchone()
    if not row:
        return {
            "model_connection_id": "",
            "thinking_enabled": True,
            "updated_at": "",
        }
    return {
        "model_connection_id": str(row["model_connection_id"] or ""),
        "thinking_enabled": bool(int(row["thinking_enabled"] if row["thinking_enabled"] is not None else 1)),
        "updated_at": str(row["updated_at"] or ""),
    }


def save_partner_prefs(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    payload: Mapping[str, Any],
    now_iso: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    cur = read_partner_prefs(conn, pid, bid)
    if "model_connection_id" in payload:
        cur["model_connection_id"] = str(payload.get("model_connection_id") or "").strip()[:160]
    if "thinking_enabled" in payload:
        cur["thinking_enabled"] = bool(payload.get("thinking_enabled"))
    cur["updated_at"] = now_iso
    conn.execute(
        """
        INSERT INTO app_studio_partner_prefs(project_id, branch_id, model_connection_id, thinking_enabled, updated_at)
        VALUES(?, ?, ?, ?, ?)
        ON CONFLICT(project_id, branch_id) DO UPDATE SET
          model_connection_id = excluded.model_connection_id,
          thinking_enabled = excluded.thinking_enabled,
          updated_at = excluded.updated_at
        """,
        (pid, bid, cur["model_connection_id"], 1 if cur["thinking_enabled"] else 0, now_iso),
    )
    return cur


def list_partner_models(
    conn: sqlite3.Connection,
    pid: str,
    moyu_model_connections: Any,
) -> list[dict[str, Any]]:
    models: list[dict[str, Any]] = []
    seen: set[str] = set()
    try:
        payload = moyu_model_connections._payload(conn, pid)
        raw_conns = payload.get("connections") if isinstance(payload, Mapping) else []
        if isinstance(raw_conns, list):
            for item in raw_conns:
                if not isinstance(item, Mapping):
                    continue
                cid = str(item.get("id") or "").strip()
                if not cid or cid in seen:
                    continue
                model_name = str(item.get("model") or "").strip()
                label = str(item.get("label") or item.get("name") or model_name or cid).strip()
                base_url = str(item.get("base_url") or "").strip()
                if not model_name and not base_url:
                    continue
                seen.add(cid)
                models.append({
                    "id": cid,
                    "label": label,
                    "model": model_name,
                    "provider": str(item.get("provider") or item.get("api_protocol") or ""),
                })
    except Exception:
        pass
    try:
        from . import moyu_agent_settings
        pub = moyu_agent_settings.public_settings(conn, pid)
        if pub.get("configured") and pub.get("model"):
            models.insert(0, {
                "id": "__agent_chat__",
                "label": f"AI 助手默认（{pub.get('model')}）",
                "model": str(pub.get("model") or ""),
                "provider": str(pub.get("provider") or ""),
            })
    except Exception:
        pass
    return models


def _friendly_model_label(raw_name: str, fallback: str = "当前模型") -> str:
    txt = str(raw_name or "").strip()
    if not txt:
        return fallback
    low = txt.lower()
    if any(tok in low for tok in ("-stub", "_stub", "-mock", "_mock", "fixture", "synthetic")):
        return fallback
    return txt


def _resolve_partner_runtime_config(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    requested_conn_id: str,
    thinking_enabled: bool,
    moyu_model_connections: Any,
    resolve_role_cfg: Any,
    read_role_routing: Any,
) -> tuple[dict[str, Any] | None, str]:
    prefs = read_partner_prefs(conn, pid, bid)
    chosen_id = (requested_conn_id or prefs.get("model_connection_id") or "").strip()
    cfg: dict[str, Any] | None = None
    display_name = ""
    settings_payload = moyu_model_connections._payload(conn, pid)
    raw_conns = settings_payload.get("connections") if isinstance(settings_payload, Mapping) else []
    conn_name_by_id: dict[str, str] = {}
    conn_name_by_model: dict[str, str] = {}
    if isinstance(raw_conns, list):
        for item in raw_conns:
            if not isinstance(item, Mapping):
                continue
            cid = str(item.get("id") or "").strip()
            cname = str(item.get("label") or item.get("name") or "").strip()
            cmodel = str(item.get("model") or "").strip()
            if cid and cname:
                conn_name_by_id[cid] = cname
            if cmodel and cname and cmodel not in conn_name_by_model:
                conn_name_by_model[cmodel] = cname
    if chosen_id in {"", "__agent_chat__"}:
        try:
            from . import moyu_agent_settings
            acfg = moyu_agent_settings.provider_settings(conn, pid)
            if isinstance(acfg, Mapping) and acfg.get("base_url") and acfg.get("model"):
                cfg = dict(acfg)
                display_name = _friendly_model_label(
                    conn_name_by_model.get(str(acfg.get("model") or "")) or str(acfg.get("name") or acfg.get("model") or ""),
                    fallback="AI 助手模型",
                )
        except Exception:
            cfg = None
    if cfg is None:
        role_routing = read_role_routing(conn, pid, settings_payload)
        pref_id = "" if chosen_id == "__agent_chat__" else (chosen_id or role_routing.get("editor_connection_id", ""))
        resolved = resolve_role_cfg(
            conn, pid, settings_payload, pref_id, "assistant_chat", moyu_model_connections
        )
        if isinstance(resolved, Mapping) and resolved.get("base_url") and resolved.get("model"):
            cfg = dict(resolved)
            cid_hit = str(cfg.get("id") or cfg.get("connection_id") or pref_id or "").strip()
            display_name = _friendly_model_label(
                conn_name_by_id.get(cid_hit)
                or str(cfg.get("label") or cfg.get("name") or "")
                or conn_name_by_model.get(str(cfg.get("model") or ""))
                or str(cfg.get("model") or ""),
                fallback="深度搭档模型",
            )
    if cfg is None:
        return None, ""
    if not thinking_enabled:
        cfg["thinking_mode"] = "disabled"
    return cfg, display_name or _friendly_model_label(str(cfg.get("model") or ""), fallback="深度搭档模型")


# ---------------------------------------------------------------------------
# 2. 三层动态重定位正文补丁引擎（对齐 NovelForge nfAssistantLocatePatch）
# ---------------------------------------------------------------------------

def locate_prose_patch(
    body: str,
    old_text: str,
    context_before: str = "",
    context_after: str = "",
) -> dict[str, Any]:
    """三层定位：1) 精确匹配+前后文消歧；2) 前后文锚定切片；3) 模糊相似度回退。"""
    source = str(body or "")
    target = str(old_text or "")
    before = str(context_before or "")
    after = str(context_after or "")
    if not target:
        return {"found": False, "tier": 0, "start": -1, "end": -1, "score": 0.0}

    # Tier 1: Exact substring match (disambiguate multiples by before/after overlap)
    matches: list[int] = []
    pos = 0
    while True:
        idx = source.find(target, pos)
        if idx < 0:
            break
        matches.append(idx)
        pos = idx + 1
    if len(matches) == 1:
        s = matches[0]
        return {"found": True, "tier": 1, "start": s, "end": s + len(target), "score": 1.0}
    if len(matches) > 1:
        best_idx = matches[0]
        best_score = -1.0
        for idx in matches:
            pre = source[max(0, idx - len(before) - 24):idx]
            post = source[idx + len(target):idx + len(target) + len(after) + 24]
            sc = 0.0
            if before:
                sc += difflib.SequenceMatcher(None, pre[-len(before):], before).ratio()
            if after:
                sc += difflib.SequenceMatcher(None, post[:len(after)], after).ratio()
            if sc > best_score:
                best_score = sc
                best_idx = idx
        return {"found": True, "tier": 1, "start": best_idx, "end": best_idx + len(target), "score": 1.0}

    # Tier 2: Context-anchored slice match
    if before or after:
        b_idx = -1
        for k in (48, 32, 20, 12):
            frag = before[-k:].strip() if len(before) >= k else before.strip()
            if len(frag) >= 6:
                found = source.find(frag)
                if found >= 0:
                    b_idx = found + len(frag)
                    break
        a_idx = -1
        for k in (48, 32, 20, 12):
            frag = after[:k].strip() if len(after) >= k else after.strip()
            if len(frag) >= 6:
                search_from = max(0, b_idx) if b_idx >= 0 else 0
                found = source.find(frag, search_from)
                if found >= 0:
                    a_idx = found
                    break
        if b_idx >= 0 and a_idx > b_idx and (a_idx - b_idx) <= max(len(target) * 2 + 120, 400):
            cand = source[b_idx:a_idx]
            sim = difflib.SequenceMatcher(None, _norm_ws(cand), _norm_ws(target)).ratio()
            if sim >= 0.55:
                return {"found": True, "tier": 2, "start": b_idx, "end": a_idx, "score": round(sim, 3)}

    # Tier 3: Bounded normalized sliding window fuzzy match (防超长章锁死 GIL)
    n_target = _norm_ws(target)
    if 6 <= len(n_target) <= 2400 and len(source) > 0:
        win = len(target)
        max_start = max(0, len(source) - max(1, int(win * 0.6)))
        step = max(1, min(24, win // 8 or 1), (max_start // 600) + 1)
        best_ratio = 0.0
        best_span = (-1, -1)
        for st in range(0, max_start + 1, step):
            ed = min(len(source), st + win)
            chunk = source[st:ed]
            ratio = difflib.SequenceMatcher(None, _norm_ws(chunk), n_target).ratio()
            if ratio > best_ratio:
                best_ratio = ratio
                best_span = (st, ed)
        if best_ratio >= 0.72 and best_span[0] >= 0:
            s0, e0 = best_span
            best_local = (s0, e0, best_ratio)
            refine_radius = min(step, 24)
            for ds in range(-refine_radius, refine_radius + 1):
                ns = max(0, s0 + ds)
                ne = min(len(source), ns + win)
                if ne <= ns:
                    continue
                r = difflib.SequenceMatcher(None, _norm_ws(source[ns:ne]), n_target).ratio()
                if r > best_local[2]:
                    best_local = (ns, ne, r)
            return {
                "found": True,
                "tier": 3,
                "start": best_local[0],
                "end": best_local[1],
                "score": round(best_local[2], 3),
            }

    return {"found": False, "tier": 0, "start": -1, "end": -1, "score": 0.0}


def enrich_prose_edits(body: str, raw_edits: list[Mapping[str, Any]]) -> list[dict[str, Any]]:
    source = str(body or "")
    enriched: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_edits[:30]):
        if not isinstance(item, Mapping):
            continue
        old_text = str(item.get("old_text") or item.get("original") or "").strip()
        new_text = str(item.get("new_text") if "new_text" in item else item.get("replacement", ""))
        reason = str(item.get("reason") or item.get("rationale") or "").strip()[:300]
        if not old_text or old_text == new_text:
            continue
        ctx_before = str(item.get("context_before") or "")
        ctx_after = str(item.get("context_after") or "")
        loc = locate_prose_patch(source, old_text, ctx_before, ctx_after)
        if loc["found"]:
            s, e = loc["start"], loc["end"]
            if not ctx_before:
                ctx_before = source[max(0, s - 120):s]
            if not ctx_after:
                ctx_after = source[e:min(len(source), e + 120)]
        enriched.append({
            "id": str(item.get("id") or f"patch_{idx + 1}_{uuid.uuid4().hex[:6]}"),
            "old_text": old_text,
            "new_text": new_text,
            "reason": reason or "优化语句节奏与画面表现力",
            "context_before": ctx_before[-120:],
            "context_after": ctx_after[:120],
            "located": bool(loc["found"]),
            "tier": int(loc["tier"]),
        })
    return enriched


def _read_state_version(conn: sqlite3.Connection, pid: str) -> int:
    row = conn.execute("SELECT version FROM app_state_version WHERE project_id=?", (pid,)).fetchone()
    return int(row["version"]) if row and row["version"] is not None else 0


def apply_prose_patches_to_chapter(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    chapter_id: str,
    patches: list[Mapping[str, Any]],
) -> dict[str, Any]:
    chapters = service.chapter_rows(conn)
    ch = next((c for c in chapters if str(c.get("id") or "") == chapter_id), None)
    if ch is None:
        raise LookupError("未找到目标正文章节")
    cur_body = str(ch.get("body") or "")
    results: list[dict[str, Any]] = []
    applied_count = 0
    for idx, patch in enumerate(patches):
        old_text = str(patch.get("old_text") or "")
        new_text = str(patch.get("new_text") or "")
        loc = locate_prose_patch(
            cur_body,
            old_text,
            str(patch.get("context_before") or ""),
            str(patch.get("context_after") or ""),
        )
        if not loc["found"]:
            results.append({"index": idx, "id": patch.get("id", ""), "applied": False, "reason": "未在当前正文中定位到原文"})
            continue
        s, e = loc["start"], loc["end"]
        cur_body = cur_body[:s] + new_text + cur_body[e:]
        applied_count += 1
        results.append({"index": idx, "id": patch.get("id", ""), "applied": True, "tier": loc["tier"]})

    if applied_count > 0:
        ok = service.update_chapter(conn, chapter_id, {"body": cur_body})
        if not ok:
            raise LookupError("更新章节正文失败")
    updated = next((c for c in service.chapter_rows(conn) if str(c.get("id") or "") == chapter_id), None)
    return {
        "ok": True,
        "chapter_id": chapter_id,
        "applied_count": applied_count,
        "total_count": len(patches),
        "results": results,
        "chapter": updated,
        "chapters": service.chapter_rows(conn),
        "version": _read_state_version(conn, pid),
    }


# ---------------------------------------------------------------------------
# 3. 7 层上下文打包器（兼供「👁 上下文」弹窗预览与大模型调用）
# ---------------------------------------------------------------------------

def _load_records(conn: sqlite3.Connection, pid: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT e.id, e.kind AS type, e.canonical_name AS name, e.aliases_json, "
        "COALESCE(m.description, '') AS description "
        "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
        "WHERE e.project_id = ? AND e.status <> 'archived' ORDER BY e.rowid",
        (pid,),
    ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        aliases = _json_loads(r["aliases_json"], [])
        if isinstance(aliases, dict):
            aliases = aliases.get("aliases", [])
        out.append({
            "id": str(r["id"]),
            "type": str(r["type"] or "其他"),
            "name": str(r["name"] or ""),
            "aliases": [str(a) for a in aliases if str(a).strip()] if isinstance(aliases, list) else [],
            "description": str(r["description"] or ""),
        })
    return out


def _read_latest_review_for_chapter(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    chapter_id: str,
) -> dict[str, Any] | None:
    if not chapter_id:
        return None
    try:
        row = conn.execute(
            "SELECT id, payload_json, updated_at FROM app_story_review "
            "WHERE project_id=? AND branch_id=? AND chapter_id=? ORDER BY rowid DESC LIMIT 1",
            (pid, bid, chapter_id),
        ).fetchone()
        if row:
            parsed = _json_loads(row["payload_json"], {})
            if parsed:
                return {"source": "story_review", "id": row["id"], "updated_at": row["updated_at"], "data": parsed}
    except sqlite3.DatabaseError:
        pass
    try:
        meta = conn.execute(
            "SELECT review_status, review_json, reviewed_at FROM app_chapter_meta WHERE chapter_id=?",
            (chapter_id,),
        ).fetchone()
        if meta and meta["review_json"] and meta["review_json"] != "{}":
            parsed = _json_loads(meta["review_json"], {})
            if parsed:
                return {"source": "chapter_meta", "updated_at": meta["reviewed_at"] or "", "data": parsed}
    except sqlite3.DatabaseError:
        pass
    return None


def _number_lines(text: str, start_line: int = 1, max_chars: int = 6000) -> str:
    lines = str(text or "").splitlines()
    out: list[str] = []
    used = 0
    for offset, line in enumerate(lines):
        ln = f"L{start_line + offset}: {line}"
        if used + len(ln) > max_chars:
            out.append("…（后续正文已按预算截断，可调用 get_chapter_excerpt 查阅）")
            break
        out.append(ln)
        used += len(ln) + 1
    return "\n".join(out)


def build_partner_context(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    *,
    session_id: str = "",
    focus: Mapping[str, Any] | None = None,
    chapter_id: str = "",
    include_chapter: bool = True,
    mention_refs: list[Mapping[str, Any]] | None = None,
    references: list[Mapping[str, Any]] | None = None,
    audit_context: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    moyu_studio_outline.ensure_outline_schema(conn)
    ensure_partner_schema(conn)

    proj_row = conn.execute(
        "SELECT p.name AS title, COALESCE(m.genre, '') AS genre, COALESCE(m.summary, '') AS summary "
        "FROM project p LEFT JOIN app_project_meta m ON m.project_id = p.id WHERE p.id = ?",
        (pid,),
    ).fetchone()
    proj_title = str(proj_row["title"] if proj_row else "未命名作品")
    proj_genre = str(proj_row["genre"] if proj_row else "")

    bp_row = service.workspace.blueprint_row(conn, pid, bid)
    bp = bp_row.get("blueprint") if isinstance(bp_row, Mapping) else {}
    if not isinstance(bp, dict):
        bp = {}
    outline_meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
    chapters = service.chapter_rows(conn)
    records = _load_records(conn, pid)

    focus_obj = dict(focus) if isinstance(focus, Mapping) else {}
    f_kind = str(focus_obj.get("kind") or "chapter").strip() or "chapter"
    f_id = str(focus_obj.get("id") or chapter_id or "").strip()
    f_vol_id = str(focus_obj.get("volumeId") or focus_obj.get("volume_id") or "").strip()

    layers: list[str] = []
    summary_items: list[dict[str, Any]] = []

    # Layer 1: Compact Book Tree with IDs and ⭐ focus
    vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
    tree_lines = [f"《{proj_title}》（题材：{proj_genre or bp.get('genre') or '未设'}）"]
    if bp.get("premise"):
        tree_lines.append(f"核心卖点：{str(bp.get('premise'))[:240]}")
    if bp.get("contract"):
        tree_lines.append(f"创作约定：{str(bp.get('contract'))[:240]}")
    for vi, v in enumerate(vols[:12]):
        if not isinstance(v, Mapping):
            continue
        vid = str(v.get("id") or "")
        star = " ⭐" if (f_kind == "volume" and f_id == vid) else ""
        tree_lines.append(f"- 分卷[{vid}] {v.get('title') or f'第{vi+1}卷'}{star}")
        for st in (outline_meta["stages_by_volume"].get(vid) or [])[:8]:
            st_star = " ⭐" if (f_kind == "stage" and f_id == st["id"]) else ""
            tree_lines.append(
                f"  · 阶段[{st['id']}] {st['stage_name']}（第{st['start_chapter']}-{st['end_chapter']}章）{st_star}"
            )
        for pc in (v.get("chapters") or [])[:24]:
            if not isinstance(pc, Mapping):
                continue
            pc_id = str(pc.get("id") or "")
            pc_star = " ⭐" if (f_kind == "chapter_plan" and f_id == pc_id) else ""
            tree_lines.append(f"  · 章纲[{pc_id}] {pc.get('title') or '未命名章纲'}{pc_star}")
    if chapters:
        tree_lines.append("已建正文章节：")
        for ch in chapters[:30]:
            ch_id = str(ch.get("id") or "")
            ch_star = " ⭐" if (f_kind == "chapter" and (f_id == ch_id or chapter_id == ch_id)) else ""
            wc = len(re.sub(r"\s+", "", str(ch.get("body") or "")))
            tree_lines.append(f"  · 正文[{ch_id}] {ch.get('title') or '未命名'}（{wc}字 · {ch.get('status') or '草稿'}）{ch_star}")
    if records:
        rec_brief = "、".join(f"{r['name']}({r['type']}:{r['id']})" for r in records[:25])
        tree_lines.append(f"主要设定卡（共{len(records)}张）：{rec_brief}")
    tree_text = "\n".join(tree_lines)
    layers.append("【L1 · 全书目录与焦点地图】\n" + tree_text)
    l1_item = {"layer": "全书目录树", "label": f"{len(vols)} 卷 · {len(chapters)} 章 · {len(records)} 设定卡", "chars": len(tree_text), "active": True}

    # Layer 2: Full Current Focus Object
    focus_label = "当前正文"
    focus_detail = ""
    active_ch = next((c for c in chapters if str(c.get("id") or "") == (f_id if f_kind == "chapter" else chapter_id)), None)
    if f_kind == "book_master":
        focus_label = f"全书总纲 · {proj_title}"
        focus_detail = (
            f"题材：{bp.get('genre') or proj_genre}\n"
            f"基调：{bp.get('tone') or ''}\n"
            f"核心梗概：{bp.get('premise') or ''}\n"
            f"全书总纲：{bp.get('outline') or ''}\n"
            f"创作约定：{bp.get('contract') or ''}"
        )
    elif f_kind == "volume":
        vol = next((v for v in vols if isinstance(v, Mapping) and str(v.get("id") or "") == f_id), None)
        if vol:
            focus_label = f"分卷卷纲 · {vol.get('title') or f_id}"
            g = outline_meta["volume_guides"].get(f_id) or {}
            st_list = outline_meta["stages_by_volume"].get(f_id) or []
            focus_detail = (
                f"分卷 ID：{f_id}\n分卷标题：{vol.get('title') or ''}\n"
                f"卷纲脉络：{vol.get('summary') or ''}\n"
                f"本卷主线目标：{g.get('main_target') or ''}\n"
                f"卷末终极高潮：{g.get('climax_goal') or ''}\n"
                f"支线剧情：{_format_val(g.get('branch_lines'))}\n"
                f"卷末快照：{_format_val(g.get('target_entity_snapshot'))}\n"
                f"本卷写作指南：{g.get('compiled_guide_text') or ''}\n"
                f"阶段数：{len(st_list)} 个"
            )
    elif f_kind == "stage":
        st_found = None
        for vid, slist in outline_meta["stages_by_volume"].items():
            for st in slist:
                if st["id"] == f_id:
                    st_found = st
                    f_vol_id = vid
                    break
        if st_found:
            focus_label = f"阶段故事线 · {st_found['stage_name']}"
            focus_detail = (
                f"阶段 ID：{st_found['id']}（所属分卷 {f_vol_id}，第 {st_found['start_chapter']}-{st_found['end_chapter']} 章）\n"
                f"节奏定位：{st_found['pacing_role']}\n"
                f"作者布局思考：{st_found['analysis_thinking']}\n"
                f"本阶段剧情总述：{st_found['overview']}\n"
                f"阶段末实体快照：{_format_val(st_found['target_entity_snapshot'])}\n"
                f"当前审稿状态：{st_found['review_gate'] or '未审稿'}\n"
                + (f"审稿意见：{st_found['review_markdown'][:1200]}" if st_found.get("review_markdown") else "")
            )
    elif f_kind == "chapter_plan":
        vol = next((v for v in vols if isinstance(v, Mapping) and (not f_vol_id or str(v.get("id") or "") == f_vol_id) and any(str(pc.get("id") or "") == f_id for pc in (v.get("chapters") or []) if isinstance(pc, Mapping))), None)
        pc = next((c for c in ((vol or {}).get("chapters") or []) if isinstance(c, Mapping) and str(c.get("id") or "") == f_id), None)
        if pc and vol:
            f_vol_id = str(vol.get("id") or "")
            ext = outline_meta["chapter_plan_exts"].get(f_id) or {}
            focus_label = f"章纲 · {pc.get('title') or f_id}"
            focus_detail = (
                f"章纲 ID：{f_id}（所属分卷 {f_vol_id}）\n"
                f"章节标题：{pc.get('title') or ''}\n"
                f"叙事视角：{pc.get('pov') or ''}\n"
                f"本章细纲与冲突目标：{pc.get('goal') or ''}\n"
                f"核心爽点节拍：{ext.get('conflict_beat') or ''}\n"
                f"章末断章钩子：{pc.get('hook') or ''}\n"
                f"出场人物与设定：{'、'.join(ext.get('featured_entities') or [])}\n"
                f"分场施工图：{_format_val(pc.get('scenes'))}"
            )
    elif f_kind == "record":
        rec = next((r for r in records if r["id"] == f_id), None)
        if rec:
            focus_label = f"{rec['type']}卡 · {rec['name']}"
            focus_detail = (
                f"设定卡 ID：{rec['id']}\n名称：{rec['name']}\n分类：{rec['type']}\n"
                f"别名：{'、'.join(rec['aliases'])}\n详细设定：\n{rec['description']}"
            )
    else:
        if active_ch:
            focus_label = f"正文 · {active_ch.get('title') or '当前章节'}"
            if include_chapter:
                body_str = str(active_ch.get("body") or "")
                word_cnt = len(re.sub(r"\s+", "", body_str))
                focus_detail = (
                    f"章节 ID：{active_ch['id']}\n标题：{active_ch.get('title') or ''}\n"
                    f"本章目标：{active_ch.get('chapter_goal') or ''}\n"
                    f"视角：{active_ch.get('pov') or ''} · 出口钩子：{active_ch.get('hook') or ''}\n"
                    f"正文（共 {word_cnt} 字，带行号）：\n"
                    + _number_lines(body_str, 1, max_chars=7500)
                )
            else:
                focus_detail = f"章节 ID：{active_ch['id']}（未勾选正文内容，仅携带标题与本章目标：{active_ch.get('chapter_goal') or ''}）"

    if focus_detail:
        layers.append(f"【L2 · 当前中栏焦点：{focus_label}】\n{focus_detail}")
    l2_item = {"layer": "当前焦点", "label": focus_label if focus_detail else "未选中焦点", "chars": len(focus_detail), "active": bool(focus_detail)}

    # Layer 3: Untruncated @ mentioned objects
    mention_blocks: list[str] = []
    for ref in (mention_refs or [])[:8]:
        if not isinstance(ref, Mapping):
            continue
        mkind = str(ref.get("kind") or ref.get("type") or "").strip().lower()
        mid = str(ref.get("id") or "").strip()
        mname = str(ref.get("name") or ref.get("label") or "").strip()
        if mkind in {"record", "entity", "character", "world"} or any(r["id"] == mid for r in records):
            rec = next((r for r in records if r["id"] == mid or (mname and r["name"] == mname)), None)
            if rec:
                mention_blocks.append(f"@{rec['name']}（{rec['type']} · ID:{rec['id']}）\n{rec['description'][:4000]}")
        elif mkind == "chapter" or any(str(c.get("id") or "") == mid for c in chapters):
            ch = next((c for c in chapters if str(c.get("id") or "") == mid or (mname and str(c.get("title") or "") == mname)), None)
            if ch:
                mention_blocks.append(f"@{ch.get('title')}（正文 · ID:{ch['id']}）\n{_number_lines(str(ch.get('body') or ''), 1, 4000)}")
        elif mkind == "volume":
            v = next((x for x in vols if isinstance(x, Mapping) and str(x.get("id") or "") == mid), None)
            if v:
                mention_blocks.append(f"@{v.get('title')}（分卷 · ID:{mid}）\n{str(v.get('summary') or '')[:3000]}")
        elif mname and ref.get("snippet"):
            mention_blocks.append(f"@{mname}\n{str(ref.get('snippet') or '')[:3000]}")
    m_text = ""
    if mention_blocks:
        m_text = "\n\n".join(mention_blocks)
        layers.append("【L3 · 作者显式 @ 引用的完整资料（未截断）】\n" + m_text)
    l3_item = {
        "layer": "@ 引用资料",
        "label": f"{len(mention_blocks)} 份完整资料" if mention_blocks else "未引用",
        "chars": len(m_text),
        "active": bool(mention_blocks),
    }

    # Layer 4: Quoted manuscript selections
    quote_blocks: list[str] = []
    for qi, qref in enumerate((references or [])[:4]):
        if not isinstance(qref, Mapping):
            continue
        rng = qref.get("range") if isinstance(qref.get("range"), Mapping) else {}
        quote = str(rng.get("quote") or qref.get("quote") or "").strip()
        if quote:
            q_cid = str(qref.get("chapter_id") or chapter_id or "")
            q_ch = next((c for c in chapters if str(c.get("id") or "") == q_cid), None)
            quote_blocks.append(f"选区 #{qi+1}（《{(q_ch or {}).get('title') or '正文'}》 ID:{q_cid}）：\n{quote[:2500]}")
    q_text = ""
    if quote_blocks:
        q_text = "\n\n".join(quote_blocks)
        layers.append("【L4 · 作者划选的正文片段】\n" + q_text)
    l4_item = {
        "layer": "划选正文",
        "label": f"{len(quote_blocks)} 处原文片段" if quote_blocks else "未划选",
        "chars": len(q_text),
        "active": bool(quote_blocks),
    }

    # Layer 5: Latest Editorial Audit / Story Review
    rev_text = ""
    if isinstance(audit_context, Mapping) and audit_context:
        rev_text = _json_dumps(audit_context)[:2200]
    elif active_ch:
        rev = _read_latest_review_for_chapter(conn, pid, bid, str(active_ch["id"]))
        if rev:
            rev_text = _json_dumps(rev["data"])[:2000]
    if rev_text:
        layers.append("【L5 · 本章最新编辑部审稿/质检意见】\n" + rev_text)
    l5_item = {
        "layer": "最新审稿",
        "label": "已带入审校问题清单" if rev_text else "暂无待修审稿",
        "chars": len(rev_text),
        "active": bool(rev_text),
    }

    # Layer 6: Recent History count summary
    history_messages: list[dict[str, str]] = []
    if session_id:
        turns = list(reversed(conn.execute(
            "SELECT content, reply FROM app_agent_chat_turn "
            "WHERE session_id=? AND project_id=? AND branch_id=? "
            "ORDER BY rowid DESC LIMIT 10",
            (session_id, pid, bid),
        ).fetchall()))
        for t in turns:
            u = str(t["content"] or "").strip()
            a = str(t["reply"] or "").strip()
            if u:
                history_messages.append({"role": "user", "content": u[:2000]})
            if a:
                history_messages.append({"role": "assistant", "content": a[:2500]})
        if turns:
            l6_chars = sum(len(m["content"]) for m in history_messages)
            l6_item = {"layer": "历史对话", "label": f"最近 {len(turns)} 轮上下文", "chars": l6_chars, "active": True}
        else:
            l6_item = {"layer": "历史对话", "label": "首轮对话", "chars": 0, "active": False}
    else:
        l6_item = {"layer": "历史对话", "label": "首轮对话", "chars": 0, "active": False}

    system_rules = (
        "你是「墨屿」长篇小说创作台的资深剧情搭档兼文学编辑，陪伴作者边聊边定稿、边审边精修。\n"
        "工作准则：\n"
        "1. 全程使用简体中文，回答精炼有洞见，绝不空泛客套、绝不瞎编书里未确认的设定。\n"
        "2. 你可以按需调用以下只读工具查证原书内容，或调用提案工具把具体改动生成可视化对比卡片供作者一键确认（绝不声称已直接修改文件，所有修改均以提案卡片供作者确认）：\n"
        "调用格式（独立一行包裹合法 JSON）：\n"
        '<tool_call>{"name": "工具名", "arguments": {...}}</tool_call>\n\n'
        "可用工具清单：\n"
        "- search_materials: {\"query\": \"关键词\", \"kind\": \"all|record|outline|chapter\"}\n"
        "- get_material_detail: {\"kind\": \"record|volume|stage|chapter_plan|chapter\", \"id\": \"目标ID或名称\"}\n"
        "- get_chapter_excerpt: {\"chapter_id\": \"章节ID\", \"start_line\": 1, \"end_line\": 60, \"query\": \"可选关键词\"}\n"
        "- get_latest_review: {\"chapter_id\": \"章节ID\"}\n"
        "- propose_outline_patch: {\"target_kind\": \"book_master|volume|stage|chapter_plan\", \"target_id\": \"目标ID\", \"volume_id\": \"分卷ID\", \"summary\": \"修改说明\", \"changes\": {...}}\n"
        "- propose_record_patch: {\"mode\": \"create|update\", \"record_id\": \"更新时填ID\", \"name\": \"设定名\", \"type\": \"人物|地点|势力|物品|规则|世界观|时间线|伏笔|灵感|其他\", \"aliases\": [], \"description\": \"完整设定\", \"summary\": \"修改说明\"}\n"
        "- propose_prose_edits: {\"chapter_id\": \"章节ID\", \"summary\": \"本次改稿重点\", \"edits\": [{\"old_text\": \"必须逐字摘自正文的原句/原段\", \"new_text\": \"修改后的句子/段落\", \"reason\": \"修改原因\"}]}\n\n"
        "注意：\n"
        "- 若只是普通讨论灵感/分析节奏，直接文字回复即可，不必强行调用工具。\n"
        "- 若作者明确要求改某句/某段正文，务必使用 propose_prose_edits，且 old_text 必须一字不差摘自原文。\n"
        "- 若作者要求修改卷纲/阶段/章纲/设定卡，务必使用 propose_outline_patch 或 propose_record_patch。\n"
        "- 同一回复可先给简明分析，再附工具调用。\n\n"
    )
    system_prompt = system_rules + "\n\n".join(layers)
    l0_item = {
        "layer": "写作准则",
        "label": "防崩纪律与 7 项创作工具规范",
        "chars": len(system_rules),
        "active": True,
    }
    summary_items = [l0_item, l1_item, l2_item, l3_item, l4_item, l5_item, l6_item]
    accounted_total = sum(int(x["chars"]) for x in summary_items)

    return {
        "system_prompt": system_prompt,
        "history_messages": history_messages,
        "summary_items": summary_items,
        "total_chars": accounted_total,
        "focus_label": focus_label,
        "focus_kind": f_kind,
        "focus_id": f_id,
        "focus_volume_id": f_vol_id,
        "active_chapter_id": str(active_ch["id"]) if active_ch else "",
    }


# ---------------------------------------------------------------------------
# 4. 工具解析、只读工具执行与安全提案生成
# ---------------------------------------------------------------------------

def parse_tool_calls(text: str) -> tuple[str, list[dict[str, Any]]]:
    calls: list[dict[str, Any]] = []
    if not text:
        return "", calls

    def _collect(match: re.Match[str]) -> str:
        raw = match.group(1).strip()
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw).strip()
        parsed = None
        try:
            parsed = json.loads(raw)
        except Exception:
            m = re.search(r"\{.*\}", raw, re.DOTALL)
            if m:
                try:
                    parsed = json.loads(m.group(0))
                except Exception:
                    parsed = None
        if isinstance(parsed, dict) and parsed.get("name"):
            args = parsed.get("arguments")
            if not isinstance(args, dict):
                args = {k: v for k, v in parsed.items() if k != "name"}
            calls.append({"name": str(parsed["name"]).strip(), "arguments": args})
        return ""

    clean_text = _TOOL_CALL_RE.sub(_collect, text)
    clean_text = re.sub(r"\n{3,}", "\n\n", clean_text).strip()
    return clean_text, calls


def _execute_read_tool(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    name: str,
    args: Mapping[str, Any],
    default_chapter_id: str,
) -> dict[str, Any]:
    if name == "search_materials":
        query = str(args.get("query") or "").strip().lower()
        kind = str(args.get("kind") or "all").strip().lower()
        hits: list[dict[str, Any]] = []
        if kind in {"all", "record"}:
            for r in _load_records(conn, pid):
                hay = f"{r['name']} {r['type']} {' '.join(r['aliases'])} {r['description']}".lower()
                if not query or query in hay:
                    hits.append({
                        "kind": "record", "id": r["id"], "title": r["name"],
                        "type": r["type"], "snippet": r["description"][:180],
                    })
                    if len(hits) >= 12:
                        break
        if kind in {"all", "outline"} and len(hits) < 16:
            bp = (service.workspace.blueprint_row(conn, pid, bid).get("blueprint") or {})
            for v in (bp.get("volumes") or []):
                if not isinstance(v, Mapping):
                    continue
                vid = str(v.get("id") or "")
                vtxt = f"{v.get('title') or ''} {v.get('summary') or ''}".lower()
                if not query or query in vtxt:
                    hits.append({"kind": "volume", "id": vid, "title": str(v.get("title") or ""), "snippet": str(v.get("summary") or "")[:160]})
                for pc in (v.get("chapters") or []):
                    if not isinstance(pc, Mapping):
                        continue
                    ptxt = f"{pc.get('title') or ''} {pc.get('goal') or ''} {pc.get('hook') or ''}".lower()
                    if not query or query in ptxt:
                        hits.append({
                            "kind": "chapter_plan", "id": str(pc.get("id") or ""), "volumeId": vid,
                            "title": str(pc.get("title") or ""), "snippet": str(pc.get("goal") or "")[:160],
                        })
        if kind in {"all", "chapter"} and len(hits) < 20:
            for ch in service.chapter_rows(conn):
                body = str(ch.get("body") or "")
                ctitle = str(ch.get("title") or "")
                if not query or query in ctitle.lower() or query in body.lower():
                    pos = body.lower().find(query) if query else 0
                    snip = body[max(0, pos - 40):pos + 140] if pos >= 0 else body[:140]
                    hits.append({"kind": "chapter", "id": str(ch["id"]), "title": ctitle, "snippet": snip})
        return {
            "ok": True,
            "summary": f"找到 {len(hits)} 条相关资料",
            "result": {"query": query, "count": len(hits), "hits": hits[:15]},
        }

    if name == "get_material_detail":
        kind = str(args.get("kind") or "record").strip().lower()
        target = str(args.get("id") or args.get("id_or_name") or args.get("name") or "").strip()
        if kind == "record":
            rec = next((r for r in _load_records(conn, pid) if r["id"] == target or r["name"] == target), None)
            if not rec:
                return {"ok": False, "summary": f"未找到设定卡「{target}」", "result": {"error": "not_found"}}
            return {
                "ok": True,
                "summary": f"已读取设定卡《{rec['name']}》（{len(rec['description'])} 字）",
                "jump": {"kind": "record", "recordId": rec["id"]},
                "result": rec,
            }
        bp = (service.workspace.blueprint_row(conn, pid, bid).get("blueprint") or {})
        meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
        if kind == "volume":
            v = next((x for x in (bp.get("volumes") or []) if isinstance(x, Mapping) and (str(x.get("id") or "") == target or str(x.get("title") or "") == target)), None)
            if not v:
                return {"ok": False, "summary": f"未找到分卷「{target}」", "result": {"error": "not_found"}}
            vid = str(v.get("id") or "")
            return {
                "ok": True,
                "summary": f"已读取卷纲《{v.get('title') or vid}》",
                "jump": {"kind": "volume", "id": vid},
                "result": {"volume": dict(v), "guide": meta["volume_guides"].get(vid) or {}, "stages": meta["stages_by_volume"].get(vid) or []},
            }
        if kind == "stage":
            for vid, slist in meta["stages_by_volume"].items():
                for st in slist:
                    if st["id"] == target or st["stage_name"] == target:
                        return {
                            "ok": True,
                            "summary": f"已读取阶段《{st['stage_name']}》",
                            "jump": {"kind": "stage", "volumeId": vid, "stageId": st["id"]},
                            "result": st,
                        }
            return {"ok": False, "summary": f"未找到阶段「{target}」", "result": {"error": "not_found"}}
        if kind == "chapter_plan":
            for v in (bp.get("volumes") or []):
                if not isinstance(v, Mapping):
                    continue
                vid = str(v.get("id") or "")
                for pc in (v.get("chapters") or []):
                    if isinstance(pc, Mapping) and (str(pc.get("id") or "") == target or str(pc.get("title") or "") == target):
                        return {
                            "ok": True,
                            "summary": f"已读取章纲《{pc.get('title') or target}》",
                            "jump": {"kind": "chapter_plan", "volumeId": vid, "planId": str(pc.get("id") or "")},
                            "result": {"plan": dict(pc), "ext": meta["chapter_plan_exts"].get(str(pc.get("id") or "")) or {}},
                        }
            return {"ok": False, "summary": f"未找到章纲「{target}」", "result": {"error": "not_found"}}
        if kind == "chapter":
            ch = next((c for c in service.chapter_rows(conn) if str(c.get("id") or "") == target or str(c.get("title") or "") == target), None)
            if not ch:
                return {"ok": False, "summary": f"未找到章节「{target}」", "result": {"error": "not_found"}}
            return {
                "ok": True,
                "summary": f"已读取正文《{ch.get('title')}》",
                "jump": {"kind": "chapter", "chapterId": str(ch["id"])},
                "result": {"id": ch["id"], "title": ch.get("title"), "goal": ch.get("chapter_goal"), "excerpt": _number_lines(str(ch.get("body") or ""), 1, 5000)},
            }
        return {"ok": False, "summary": f"不支持的资料类型：{kind}", "result": {"error": "invalid_kind"}}

    if name == "get_chapter_excerpt":
        cid = str(args.get("chapter_id") or default_chapter_id or "").strip()
        ch = next((c for c in service.chapter_rows(conn) if str(c.get("id") or "") == cid), None)
        if not ch:
            return {"ok": False, "summary": "未找到目标章节", "result": {"error": "not_found"}}
        lines = str(ch.get("body") or "").splitlines()
        query = str(args.get("query") or "").strip()
        try:
            start_ln = max(1, int(args.get("start_line") or 1))
        except (TypeError, ValueError):
            start_ln = 1
        try:
            end_ln = max(start_ln, int(args.get("end_line") or (start_ln + 50)))
        except (TypeError, ValueError):
            end_ln = start_ln + 50
        if query:
            hit_idx = next((i for i, ln in enumerate(lines) if query in ln), None)
            if hit_idx is not None:
                start_ln = max(1, hit_idx - 5 + 1)
                end_ln = min(len(lines), hit_idx + 25 + 1)
        sliced = lines[start_ln - 1:end_ln]
        numbered = "\n".join(f"L{start_ln + i}: {ln}" for i, ln in enumerate(sliced))
        return {
            "ok": True,
            "summary": f"已查阅《{ch.get('title')}》第 {start_ln}–{min(end_ln, len(lines))} 行",
            "jump": {"kind": "chapter", "chapterId": cid},
            "result": {"chapter_id": cid, "title": ch.get("title"), "total_lines": len(lines), "excerpt": numbered[:5500]},
        }

    if name == "get_latest_review":
        cid = str(args.get("chapter_id") or default_chapter_id or "").strip()
        rev = _read_latest_review_for_chapter(conn, pid, bid, cid)
        if not rev:
            return {"ok": True, "summary": "本章暂无历史审稿报告", "result": {"found": False}}
        return {
            "ok": True,
            "summary": "已读取本章最新审稿报告",
            "result": {"found": True, "review": rev},
        }

    return {"ok": False, "summary": f"未知工具：{name}", "result": {"error": "unknown_tool"}}


def _build_diff_fields(before_map: Mapping[str, Any], changes: Mapping[str, Any]) -> list[dict[str, str]]:
    diffs: list[dict[str, str]] = []
    for k, v in changes.items():
        if v is None:
            continue
        before_s = _format_val(before_map.get(k))
        after_s = _format_val(v)
        if before_s == after_s:
            continue
        diffs.append({
            "field": k,
            "label": _FIELD_LABELS.get(k, k),
            "before": before_s[:1200],
            "after": after_s[:1600],
        })
    return diffs


def _create_proposal_record(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    session_id: str,
    turn_id: str,
    name: str,
    args: Mapping[str, Any],
    default_chapter_id: str,
    focus_kind: str,
    focus_id: str,
    focus_volume_id: str,
) -> dict[str, Any] | None:
    ensure_partner_schema(conn)
    now_iso = service.now()
    prop_id = _short_uid("prop_")

    if name == "propose_outline_patch":
        target_kind = str(args.get("target_kind") or focus_kind or "volume").strip()
        if target_kind not in {"book_master", "volume", "stage", "chapter_plan"}:
            target_kind = "volume"
        target_id = str(args.get("target_id") or focus_id or "").strip()
        vol_id = str(args.get("volume_id") or focus_volume_id or (target_id if target_kind == "volume" else "")).strip()
        changes = args.get("changes") if isinstance(args.get("changes"), Mapping) else {}
        if not changes:
            changes = {k: v for k, v in args.items() if k in _FIELD_LABELS and v is not None}
        if not changes:
            return None

        bp = (service.workspace.blueprint_row(conn, pid, bid).get("blueprint") or {})
        meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
        before_map: dict[str, Any] = {}
        display_title = "大纲修改提案"
        if target_kind == "book_master":
            before_map = {k: bp.get(k, "") for k in ("genre", "tone", "premise", "outline", "contract")}
            display_title = "全书核心总纲修改提案"
            target_id = "master"
        elif target_kind == "volume":
            vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
            v = next((x for x in vols if isinstance(x, Mapping) and str(x.get("id") or "") == target_id), None) or (vols[0] if vols else None)
            if v:
                target_id = str(v.get("id") or target_id)
                vol_id = target_id
                g = meta["volume_guides"].get(target_id) or {}
                before_map = {"title": v.get("title", ""), "summary": v.get("summary", ""), **g}
                display_title = f"卷纲修改 · {v.get('title') or target_id}"
        elif target_kind == "stage":
            st = None
            for vid, slist in meta["stages_by_volume"].items():
                for item in slist:
                    if item["id"] == target_id:
                        st = item
                        vol_id = vid
                        break
            if st:
                before_map = dict(st)
                display_title = f"阶段故事线修改 · {st['stage_name']}"
        elif target_kind == "chapter_plan":
            for v in (bp.get("volumes") or []):
                if not isinstance(v, Mapping):
                    continue
                for pc in (v.get("chapters") or []):
                    if isinstance(pc, Mapping) and str(pc.get("id") or "") == target_id:
                        vol_id = str(v.get("id") or vol_id)
                        ext = meta["chapter_plan_exts"].get(target_id) or {}
                        before_map = {**dict(pc), **ext}
                        display_title = f"章纲修改 · {pc.get('title') or target_id}"
                        break

        diffs = _build_diff_fields(before_map, changes)
        if not diffs:
            return None
        summary = str(args.get("summary") or f"建议调整 {len(diffs)} 项大纲内容").strip()[:400]
        payload = {
            "target_kind": target_kind,
            "target_id": target_id,
            "volume_id": vol_id,
            "changes": dict(changes),
            "diffs": diffs,
        }
        conn.execute(
            """
            INSERT INTO app_studio_partner_proposal
            (id, project_id, branch_id, session_id, turn_id, kind, title, summary,
             target_kind, target_id, payload_json, status, result_json, created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, 'outline_patch', ?, ?, ?, ?, ?, 'pending', '{}', ?, ?)
            """,
            (prop_id, pid, bid, session_id, turn_id, display_title, summary, target_kind, target_id, _json_dumps(payload), now_iso, now_iso),
        )
        return _public_proposal_row(conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (prop_id,)).fetchone())

    if name == "propose_record_patch":
        mode = str(args.get("mode") or "update").strip().lower()
        rid = str(args.get("record_id") or (focus_id if focus_kind == "record" else "")).strip()
        records = _load_records(conn, pid)
        existing = next((r for r in records if r["id"] == rid), None)
        if not existing and args.get("name"):
            existing = next((r for r in records if r["name"] == str(args.get("name")).strip()), None)
        if existing and mode != "create":
            mode = "update"
            rid = existing["id"]
        else:
            mode = "create"
            rid = ""
        changes: dict[str, Any] = {}
        for k in ("name", "type", "aliases", "description"):
            if k in args and args[k] is not None:
                changes[k] = args[k]
        if not changes.get("name") and existing:
            changes["name"] = existing["name"]
        if not changes.get("name"):
            return None
        before_map = existing or {"name": "", "type": "人物", "aliases": [], "description": ""}
        diffs = _build_diff_fields(before_map, changes)
        if not diffs:
            return None
        display_title = f"{'新建' if mode == 'create' else '更新'}设定卡 · {changes['name']}"
        summary = str(args.get("summary") or f"建议{'新增' if mode == 'create' else '修订'}设定卡《{changes['name']}》").strip()[:400]
        payload = {"mode": mode, "record_id": rid, "changes": changes, "diffs": diffs}
        conn.execute(
            """
            INSERT INTO app_studio_partner_proposal
            (id, project_id, branch_id, session_id, turn_id, kind, title, summary,
             target_kind, target_id, payload_json, status, result_json, created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, 'record_patch', ?, ?, 'record', ?, ?, 'pending', '{}', ?, ?)
            """,
            (prop_id, pid, bid, session_id, turn_id, display_title, summary, rid, _json_dumps(payload), now_iso, now_iso),
        )
        return _public_proposal_row(conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (prop_id,)).fetchone())

    if name == "propose_prose_edits":
        cid = str(args.get("chapter_id") or default_chapter_id or "").strip()
        chapters = service.chapter_rows(conn)
        ch = next((c for c in chapters if str(c.get("id") or "") == cid), None) or (chapters[0] if chapters else None)
        if not ch:
            return None
        cid = str(ch["id"])
        raw_edits = args.get("edits") if isinstance(args.get("edits"), list) else []
        enriched = enrich_prose_edits(str(ch.get("body") or ""), raw_edits)
        if not enriched:
            return None
        display_title = f"正文逐条改稿 · {ch.get('title') or '当前章节'}（{len(enriched)} 处）"
        summary = str(args.get("summary") or f"共提出 {len(enriched)} 处精确局部改稿建议，可在正文中逐条对比采纳").strip()[:400]
        payload = {
            "chapter_id": cid,
            "chapter_title": str(ch.get("title") or ""),
            "edits": enriched,
        }
        conn.execute(
            """
            INSERT INTO app_studio_partner_proposal
            (id, project_id, branch_id, session_id, turn_id, kind, title, summary,
             target_kind, target_id, payload_json, status, result_json, created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, 'prose_edits', ?, ?, 'chapter', ?, ?, 'pending', '{}', ?, ?)
            """,
            (prop_id, pid, bid, session_id, turn_id, display_title, summary, cid, _json_dumps(payload), now_iso, now_iso),
        )
        return _public_proposal_row(conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (prop_id,)).fetchone())

    return None


def _public_proposal_row(row: sqlite3.Row | None) -> dict[str, Any]:
    if row is None:
        return {}
    return {
        "id": str(row["id"]),
        "session_id": str(row["session_id"]),
        "turn_id": str(row["turn_id"]),
        "kind": str(row["kind"]),
        "title": str(row["title"]),
        "summary": str(row["summary"]),
        "target_kind": str(row["target_kind"]),
        "target_id": str(row["target_id"]),
        "payload": _json_loads(row["payload_json"], {}),
        "status": str(row["status"] or "pending"),
        "result": _json_loads(row["result_json"], {}),
        "created_at": str(row["created_at"] or ""),
        "updated_at": str(row["updated_at"] or ""),
    }


def list_session_partner_bundle(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    session_id: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    rows = conn.execute(
        "SELECT * FROM app_studio_partner_proposal "
        "WHERE project_id=? AND branch_id=? AND session_id=? ORDER BY rowid ASC",
        (pid, bid, session_id),
    ).fetchall()
    proposals = [_public_proposal_row(r) for r in rows]
    turn_meta: dict[str, Any] = {}
    t_rows = conn.execute(
        "SELECT t.id AS turn_id, j.result_json "
        "FROM app_agent_chat_turn t JOIN app_ai_job j ON j.id = t.job_id "
        "WHERE t.project_id=? AND t.branch_id=? AND t.session_id=? ORDER BY t.rowid ASC",
        (pid, bid, session_id),
    ).fetchall()
    for tr in t_rows:
        res = _json_loads(tr["result_json"], {})
        if isinstance(res, dict) and res.get("mode") == "partner_stream":
            turn_meta[str(tr["turn_id"])] = {
                "reasoning": str(res.get("reasoning") or ""),
                "tool_events": res.get("tool_events") if isinstance(res.get("tool_events"), list) else [],
                "model": str(res.get("model") or ""),
                "focus_label": str(res.get("focus_label") or ""),
            }
    return {"ok": True, "proposals": proposals, "turn_meta": turn_meta}


# ---------------------------------------------------------------------------
# 5. 安全提案确认写入 & 放弃
# ---------------------------------------------------------------------------

def apply_partner_proposal(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    proposal_id: str,
    options: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    row = conn.execute(
        "SELECT * FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
        (proposal_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到这条修改提案")
    sess_ro = conn.execute(
        "SELECT restored_read_only FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
        (str(row["session_id"]), pid, bid),
    ).fetchone()
    if sess_ro is not None and int(sess_ro["restored_read_only"] or 0):
        raise ValueError("该提案来自备份恢复的只读历史对话，请新建对话后再发起修改")
    if row["status"] == "applied":
        return {"ok": True, "already_applied": True, "proposal": _public_proposal_row(row)}
    if row["status"] == "dismissed":
        raise ValueError("该提案已放弃，如需采纳请重新发起讨论")
    claimed = conn.execute(
        "UPDATE app_studio_partner_proposal SET status='applying' "
        "WHERE id=? AND project_id=? AND branch_id=? AND status='pending'",
        (proposal_id, pid, bid),
    )
    if claimed.rowcount != 1:
        latest = conn.execute(
            "SELECT * FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
            (proposal_id, pid, bid),
        ).fetchone()
        if latest is not None and latest["status"] == "applied":
            return {"ok": True, "already_applied": True, "proposal": _public_proposal_row(latest)}
        raise ValueError("该提案正在处理中或状态已变化，请刷新后再试")

    kind = str(row["kind"])
    payload = _json_loads(row["payload_json"], {})
    now_iso = service.now()
    result_info: dict[str, Any] = {}

    if kind == "outline_patch":
        target_kind = str(payload.get("target_kind") or "")
        target_id = str(payload.get("target_id") or "")
        vol_id = str(payload.get("volume_id") or "")
        changes = payload.get("changes") if isinstance(payload.get("changes"), Mapping) else {}
        bp_row = service.workspace.blueprint_row(conn, pid, bid)
        bp = dict(bp_row.get("blueprint") or {})
        bp_ver = bp_row.get("version")

        if target_kind == "book_master":
            for k in ("genre", "tone", "premise", "outline", "contract"):
                if k in changes and changes[k] is not None:
                    bp[k] = str(changes[k])
            saved_bp = service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            result_info = {"target_kind": "book_master", "blueprint_version": saved_bp.get("version")}

        elif target_kind == "volume":
            vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
            v = next((x for x in vols if isinstance(x, dict) and str(x.get("id") or "") == target_id), None)
            bp_dirty = False
            if v is not None:
                if "title" in changes and str(changes["title"] or "").strip():
                    v["title"] = str(changes["title"]).strip()
                    bp_dirty = True
                if "summary" in changes and changes["summary"] is not None:
                    v["summary"] = str(changes["summary"])
                    bp_dirty = True
            if bp_dirty:
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            guide_keys = {
                "main_target", "climax_goal", "branch_lines", "target_entity_snapshot",
                "core_conflict", "emotional_rhythm", "common_sense", "cognitive_taboos",
                "volume_rules", "negative_style_bans", "rolling_recap_text",
            }
            guide_patch = {k: changes[k] for k in guide_keys if k in changes}
            if guide_patch and target_id:
                moyu_studio_outline.save_volume_guide(conn, pid, bid, target_id, guide_patch, now_iso)
            result_info = {"target_kind": "volume", "volume_id": target_id}

        elif target_kind == "stage":
            meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
            existing_stages = meta["stages_by_volume"].get(vol_id) or []
            st = next((dict(s) for s in existing_stages if s["id"] == target_id), None)
            if st is None:
                raise LookupError("未找到目标阶段故事线")
            for k in ("stage_name", "pacing_role", "analysis_thinking", "overview"):
                if k in changes and changes[k] is not None:
                    st[k] = str(changes[k])
            for k in ("start_chapter", "end_chapter"):
                if k in changes and changes[k] is not None:
                    try:
                        st[k] = max(1, int(changes[k]))
                    except Exception:
                        pass
            if "target_entity_snapshot" in changes:
                raw_snap = changes["target_entity_snapshot"]
                if isinstance(raw_snap, str):
                    st["target_entity_snapshot"] = [x.strip() for x in raw_snap.splitlines() if x.strip()]
                elif isinstance(raw_snap, list):
                    st["target_entity_snapshot"] = [str(x).strip() for x in raw_snap if str(x).strip()]
            moyu_studio_outline.save_volume_stages(conn, pid, bid, vol_id, [st], now_iso, replace_all=False)
            result_info = {"target_kind": "stage", "volume_id": vol_id, "stage_id": target_id}

        elif target_kind == "chapter_plan":
            vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
            pc = None
            for v in vols:
                if not isinstance(v, dict):
                    continue
                for item in (v.get("chapters") or []):
                    if isinstance(item, dict) and str(item.get("id") or "") == target_id:
                        pc = item
                        vol_id = str(v.get("id") or vol_id)
                        break
            if pc is None:
                raise LookupError("未找到目标章纲")
            for k in ("title", "goal", "pov", "hook"):
                if k in changes and changes[k] is not None:
                    pc[k] = str(changes[k])
            if "scenes" in changes and isinstance(changes["scenes"], list):
                pc["scenes"] = changes["scenes"]
            service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            ext_patch: dict[str, Any] = {"plan_id": target_id, "volume_id": vol_id}
            if "featured_entities" in changes:
                ext_patch["featured_entities"] = changes["featured_entities"]
            if "conflict_beat" in changes:
                ext_patch["conflict_beat"] = str(changes["conflict_beat"] or "")
            if "target_metrics" in changes:
                ext_patch["target_metrics"] = str(changes["target_metrics"] or "")
            if len(ext_patch) > 2:
                moyu_studio_outline.save_chapter_plan_exts(conn, pid, bid, [ext_patch], now_iso)
            # 同步更新已关联的正文章节元数据
            linked_cid = str(pc.get("chapter_id") or "")
            if linked_cid:
                service.update_chapter(conn, linked_cid, {
                    "chapter_goal": pc.get("goal", ""),
                    "pov": pc.get("pov", ""),
                    "hook": pc.get("hook", ""),
                })
            result_info = {"target_kind": "chapter_plan", "volume_id": vol_id, "plan_id": target_id}

    elif kind == "record_patch":
        mode = str(payload.get("mode") or "update")
        rid = str(payload.get("record_id") or "")
        changes = payload.get("changes") if isinstance(payload.get("changes"), Mapping) else {}
        aliases_raw = changes.get("aliases")
        if isinstance(aliases_raw, str):
            aliases = [x.strip() for x in re.split(r"[、,，\n]+", aliases_raw) if x.strip()]
        elif isinstance(aliases_raw, list):
            aliases = [str(x).strip() for x in aliases_raw if str(x).strip()]
        else:
            aliases = None

        if mode == "create" or not rid:
            new_id = service.uid("ent_")
            rtype = service.bounded_text(changes.get("type") or "其他", 100, "record type")
            rname = service.bounded_text(changes.get("name") or "未命名", 500, "record name")
            rdesc = service.bounded_text(changes.get("description") or "", 20_000, "record description")
            raliases = service.aliases_input(aliases or [])
            decl = service.records_store.normalize_scope({})
            conn.execute(
                "INSERT INTO entity(id,project_id,kind,canonical_name,aliases_json,status) VALUES(?,?,?,?,?,?)",
                (new_id, pid, rtype, rname, service.json_text(raliases), "active"),
            )
            conn.execute(
                "INSERT INTO app_entity_meta(entity_id,description,updated_at) VALUES(?,?,?)",
                (new_id, rdesc, now_iso),
            )
            service.records_store.write_scope(conn, new_id, decl, now_iso)
            service.append_event(
                conn, new_id, "entity.created",
                {"type": rtype, "name": rname, "aliases": raliases, "description": rdesc, **decl},
            )
            result_info = {"target_kind": "record", "record_id": new_id, "mode": "create", "name": rname}
        else:
            cur = conn.execute(
                "SELECT e.kind, e.canonical_name, e.aliases_json, COALESCE(m.description,'') AS description "
                "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id=e.id "
                "WHERE e.id=? AND e.project_id=? AND e.status<>'archived'",
                (rid, pid),
            ).fetchone()
            if cur is None:
                raise LookupError("目标设定卡不存在或已归档")
            rtype = service.bounded_text(changes.get("type", cur["kind"]), 100, "record type")
            rname = service.bounded_text(changes.get("name", cur["canonical_name"]), 500, "record name")
            rdesc = service.bounded_text(changes.get("description", cur["description"]), 20_000, "record description")
            old_aliases = _json_loads(cur["aliases_json"], [])
            if isinstance(old_aliases, dict):
                old_aliases = old_aliases.get("aliases", [])
            raliases = service.aliases_input(aliases if aliases is not None else old_aliases)
            prev_scope = service.records_store.read_scope(conn, rid)
            decl = service.records_store.normalize_scope({}, prev_scope)
            conn.execute(
                "UPDATE entity SET kind=?, canonical_name=?, aliases_json=? WHERE id=? AND project_id=?",
                (rtype, rname, service.json_text(raliases), rid, pid),
            )
            conn.execute(
                "INSERT OR REPLACE INTO app_entity_meta(entity_id,description,updated_at) VALUES(?,?,?)",
                (rid, rdesc, now_iso),
            )
            service.records_store.write_scope(conn, rid, decl, now_iso)
            service.append_event(
                conn, rid, "entity.updated",
                {"type": rtype, "name": rname, "aliases": raliases, "description": rdesc, **decl},
            )
            result_info = {"target_kind": "record", "record_id": rid, "mode": "update", "name": rname}

    elif kind == "prose_edits":
        cid = str(payload.get("chapter_id") or row["target_id"] or "")
        edits = payload.get("edits") if isinstance(payload.get("edits"), list) else []
        accepted_ids = (options or {}).get("accepted_ids")
        if isinstance(accepted_ids, list):
            id_set = {str(x) for x in accepted_ids}
            edits = [e for e in edits if str(e.get("id") or "") in id_set]
        patch_res = apply_prose_patches_to_chapter(conn, service, pid, bid, cid, edits)
        result_info = {
            "target_kind": "chapter",
            "chapter_id": cid,
            "applied_count": patch_res["applied_count"],
            "total_count": patch_res["total_count"],
        }
    else:
        raise ValueError(f"不支持的提案类型：{kind}")

    conn.execute(
        "UPDATE app_studio_partner_proposal SET status='applied', result_json=?, updated_at=? WHERE id=?",
        (_json_dumps(result_info), now_iso, proposal_id),
    )
    updated_row = conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (proposal_id,)).fetchone()
    return {
        "ok": True,
        "proposal": _public_proposal_row(updated_row),
        "result": result_info,
        "version": _read_state_version(conn, pid),
    }


def dismiss_partner_proposal(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    proposal_id: str,
    now_iso: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    row = conn.execute(
        "SELECT id FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
        (proposal_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到这条修改提案")
    conn.execute(
        "UPDATE app_studio_partner_proposal SET status='dismissed', updated_at=? WHERE id=?",
        (now_iso, proposal_id),
    )
    updated = conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (proposal_id,)).fetchone()
    return {"ok": True, "proposal": _public_proposal_row(updated)}


# ---------------------------------------------------------------------------
# 6. 会话与消息管理（重命名、删除会话、删除单条消息）
# ---------------------------------------------------------------------------

def ensure_chat_session(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    session_id: str = "",
    initial_title: str = "新对话",
) -> dict[str, Any]:
    if session_id:
        row = conn.execute(
            "SELECT * FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
            (session_id, pid, bid),
        ).fetchone()
        if row is not None:
            if row["restored_read_only"]:
                raise ValueError("备份恢复的对话仅供回看，请新建对话继续。")
            return {
                "id": str(row["id"]),
                "project_id": str(row["project_id"]),
                "branch_id": str(row["branch_id"]),
                "title": str(row["title"]),
                "created_at": str(row["created_at"]),
                "updated_at": str(row["updated_at"]),
                "restored_read_only": bool(row["restored_read_only"]),
            }
    new_id = service.uid("chat_")
    req_id = service.uid("req_")
    now_iso = service.now()
    title = (str(initial_title or "新对话").strip() or "新对话")[:36]
    conn.execute(
        "INSERT INTO app_agent_chat_session(id,project_id,branch_id,title,request_id,created_at,updated_at,restored_read_only) "
        "VALUES(?,?,?,?,?,?,?,0)",
        (new_id, pid, bid, title, req_id, now_iso, now_iso),
    )
    return {
        "id": new_id,
        "project_id": pid,
        "branch_id": bid,
        "title": title,
        "created_at": now_iso,
        "updated_at": now_iso,
        "restored_read_only": False,
    }


def rename_partner_session(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    session_id: str,
    title: str,
    now_iso: str,
) -> dict[str, Any]:
    clean = str(title or "").strip()[:80]
    if not clean:
        raise ValueError("对话标题不能为空")
    row = conn.execute(
        "SELECT id, restored_read_only FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
        (session_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到该对话会话")
    if row["restored_read_only"]:
        raise ValueError("历史恢复对话为只读，无法重命名")
    conn.execute(
        "UPDATE app_agent_chat_session SET title=?, updated_at=? WHERE id=?",
        (clean, now_iso, session_id),
    )
    updated = conn.execute("SELECT * FROM app_agent_chat_session WHERE id=?", (session_id,)).fetchone()
    return {
        "ok": True,
        "session": {
            "id": str(updated["id"]),
            "project_id": str(updated["project_id"]),
            "branch_id": str(updated["branch_id"]),
            "title": str(updated["title"]),
            "created_at": str(updated["created_at"]),
            "updated_at": str(updated["updated_at"]),
            "restored_read_only": bool(updated["restored_read_only"]),
        },
    }


def delete_partner_session(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    session_id: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    row = conn.execute(
        "SELECT id, restored_read_only FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
        (session_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到该对话会话")
    if int(row["restored_read_only"] or 0):
        raise ValueError("从备份恢复的历史对话为只读记录，不能删除")
    conn.execute(
        "DELETE FROM app_studio_partner_proposal WHERE session_id=? AND project_id=? AND branch_id=?",
        (session_id, pid, bid),
    )
    conn.execute(
        "DELETE FROM app_agent_chat_action WHERE session_id=? AND project_id=? AND branch_id=?",
        (session_id, pid, bid),
    )
    conn.execute(
        "DELETE FROM app_agent_chat_turn WHERE session_id=? AND project_id=? AND branch_id=?",
        (session_id, pid, bid),
    )
    conn.execute(
        "DELETE FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
        (session_id, pid, bid),
    )
    return {"ok": True, "deleted": session_id}


def delete_partner_turn(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    turn_id: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    base_id = str(turn_id or "").strip()
    for suffix in ("_user", "_assistant"):
        if base_id.endswith(suffix):
            base_id = base_id[:-len(suffix)]
    row = conn.execute(
        "SELECT t.id, t.session_id, s.restored_read_only "
        "FROM app_agent_chat_turn t "
        "LEFT JOIN app_agent_chat_session s ON s.id = t.session_id "
        "WHERE t.id=? AND t.project_id=? AND t.branch_id=?",
        (base_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到该条对话轮次")
    if int(row["restored_read_only"] or 0):
        raise ValueError("从备份恢复的历史对话为只读记录，不能删除单轮记录")
    conn.execute(
        "DELETE FROM app_studio_partner_proposal WHERE turn_id=? AND project_id=? AND branch_id=?",
        (base_id, pid, bid),
    )
    conn.execute(
        "DELETE FROM app_agent_chat_action WHERE turn_id=? AND project_id=? AND branch_id=?",
        (base_id, pid, bid),
    )
    conn.execute(
        "DELETE FROM app_agent_chat_turn WHERE id=? AND project_id=? AND branch_id=?",
        (base_id, pid, bid),
    )
    return {"ok": True, "deleted_turn_id": base_id, "session_id": str(row["session_id"])}


# ---------------------------------------------------------------------------
# 7. 持久化完成轮次到既有 app_ai_job + app_agent_chat_turn
# ---------------------------------------------------------------------------

def _persist_partner_turn(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    session_id: str,
    turn_id: str,
    request_id: str,
    user_content: str,
    reply_text: str,
    reasoning_text: str,
    tool_events: list[dict[str, Any]],
    references: list[Any],
    chapter_id: str,
    focus_label: str,
    model_name: str,
    now_iso: str,
) -> None:
    job_id = service.uid("job_")
    ai_run_id = service.uid("run_")
    req_hash = hashlib.sha256(f"{session_id}:{request_id}:{user_content}".encode("utf-8")).hexdigest()
    result_payload = {
        "mode": "partner_stream",
        "text": reply_text,
        "reasoning": reasoning_text,
        "tool_events": tool_events,
        "model": model_name,
        "focus_label": focus_label,
        "complete": True,
        "completion_state": "complete",
    }
    ctx_payload: dict[str, Any] = {
        "project_materials_included": True,
        "chapter_context_included": bool(chapter_id),
        "quoted_manuscript": references,
        "focus_label": focus_label,
        "_agent_chat": {"chat_session_id": session_id, "chat_turn_id": turn_id},
    }
    if chapter_id:
        ctx_payload["current_chapter"] = {"id": chapter_id}
    # 按 app_ai_job 外键约定先插入 ai_run 与完成态 job（严格对齐 server.py ai_run / app_ai_job 字段结构）
    hash_fn = getattr(service, "hash_text", lambda s: hashlib.sha256(str(s).encode("utf-8")).hexdigest())
    ai_mode = "offline" if model_name in {"", "offline", "本机离线搭档"} else "provider"
    prompt_chars = len(user_content)
    completion_chars = len(reply_text)
    token_data = {
        "prompt_chars": prompt_chars,
        "estimated_prompt_tokens": (prompt_chars + 3) // 4,
        "completion_chars": completion_chars,
        "estimated_completion_tokens": (completion_chars + 3) // 4,
        "estimated_total_tokens": (prompt_chars + completion_chars + 3) // 4,
        "estimator": "partner_stream_estimate",
    }
    consent_data = {
        "author_review_required": False,
        "task": "assistant_chat",
        "source": "partner_stream",
        "focus_label": focus_label,
    }
    conn.execute(
        "INSERT INTO ai_run("
        "  id, project_id, branch_id, mode, provider, model, model_snapshot, "
        "  system_prompt_hash, prompt_hash, input_hash, output_hash, "
        "  sampling_json, tool_calls_json, seed, started_at, ended_at, "
        "  status, error, context_item_ids_json, token_json, latency_ms, "
        "  cost_json, author_decision, consent_json"
        ") VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            ai_run_id,
            pid,
            bid,
            ai_mode,
            ai_mode,
            model_name or "partner",
            model_name or "",
            hash_fn("partner_stream_system"),
            req_hash,
            hash_fn(_json_dumps(ctx_payload)),
            hash_fn(reply_text) if reply_text else None,
            _json_dumps({"max_tokens": 4096, "response_format": "text"}),
            _json_dumps([ev.get("name") for ev in tool_events if isinstance(ev, Mapping)]),
            None,
            now_iso,
            now_iso,
            "success",
            None,
            "[]",
            _json_dumps(token_data),
            0,
            "{}",
            "accepted",
            _json_dumps(consent_data),
        ),
    )
    job_cols = [r["name"] for r in conn.execute("PRAGMA table_info(app_ai_job)").fetchall()]
    row_map: dict[str, Any] = {
        "id": job_id,
        "project_id": pid,
        "branch_id": bid,
        "ai_run_id": ai_run_id,
        "task": "assistant_chat",
        "chapter_id": chapter_id if chapter_id else None,
        "instruction": user_content[:4000],
        "context_json": _json_dumps(ctx_payload),
        "response_format": "text",
        "max_tokens": 4096,
        "status": "success",
        "attempt": 1,
        "retry_of": None,
        "cancel_requested": 0,
        "error": None,
        "result_json": _json_dumps(result_payload),
        "created_at": now_iso,
        "started_at": now_iso,
        "finished_at": now_iso,
        "updated_at": now_iso,
    }
    use_cols = [c for c in job_cols if c in row_map]
    placeholders = ",".join("?" for _ in use_cols)
    conn.execute(
        f"INSERT INTO app_ai_job({','.join(use_cols)}) VALUES({placeholders})",
        tuple(row_map[c] for c in use_cols),
    )
    conn.execute(
        "INSERT INTO app_agent_chat_turn VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            turn_id,
            pid,
            bid,
            session_id,
            request_id,
            req_hash,
            user_content,
            _json_dumps(references),
            chapter_id if chapter_id else None,
            "{}",
            _json_dumps(ctx_payload),
            job_id,
            reply_text,
            "success",
            now_iso,
            now_iso,
        ),
    )
    cur_sess = conn.execute("SELECT title FROM app_agent_chat_session WHERE id=?", (session_id,)).fetchone()
    next_title = user_content.strip().splitlines()[0][:32] if (cur_sess and cur_sess["title"] == "新对话") else (cur_sess["title"] if cur_sess else "新对话")
    conn.execute(
        "UPDATE app_agent_chat_session SET title=?, updated_at=? WHERE id=?",
        (next_title or "灵感讨论", now_iso, session_id),
    )


# ---------------------------------------------------------------------------
# 8. 真流式 SSE 代理（复用 moyu_provider.call_chat_completion 零改锁定文件）
# ---------------------------------------------------------------------------

class _PartnerStreamTraceProxy:
    """挂接 moyu_provider._trace_session，把实时思考流经脱敏后同时转发给 SSE 回调与 moyu_trace。"""

    def __init__(
        self,
        inner: Any,
        on_reasoning: Callable[[str], None],
        *,
        thinking_disabled: bool = False,
        secret: str = "",
    ) -> None:
        from . import moyu_provider as _mp
        self._inner = inner
        self._on_reasoning = on_reasoning
        self._thinking_disabled = bool(thinking_disabled)
        self._secret = str(secret or "")
        self._redactor = _mp._SecretStream(self._secret)
        self.reasoning_full = ""
        self._seen_len = 0

    def append_thinking(self, piece: str, *, mode: str = "streaming", cumulative: bool = False) -> None:
        if self._thinking_disabled:
            return
        if piece:
            if cumulative:
                delta = piece[self._seen_len:] if len(piece) > self._seen_len else ""
                self._seen_len = len(piece)
                safe_delta = delta
                if self._secret and safe_delta:
                    safe_delta = safe_delta.replace(self._secret, "[已隐藏密钥]")
            else:
                safe_delta = self._redactor.feed(piece)
            if safe_delta:
                self.reasoning_full += safe_delta
                try:
                    self._on_reasoning(safe_delta)
                except Exception:
                    pass
        if self._inner is not None:
            try:
                self._inner.append_thinking(piece, mode=mode, cumulative=cumulative)
            except Exception:
                pass

    def flush_thinking(self) -> None:
        if self._thinking_disabled:
            return
        tail = self._redactor.feed("", final=True)
        if tail:
            self.reasoning_full += tail
            try:
                self._on_reasoning(tail)
            except Exception:
                pass

    def append_output(self, piece: str) -> None:
        if self._inner is not None:
            try:
                self._inner.append_output(piece)
            except Exception:
                pass

    def __getattr__(self, name: str) -> Any:
        if self._inner is not None:
            return getattr(self._inner, name)
        return lambda *a, **k: None


class _ToolTagStreamFilter:
    """流式输出过滤器：平滑输出正常正文，缓冲隐藏 <tool_call>...</tool_call> 标签避免闪出源码。"""

    def __init__(self, emit_token: Callable[[str], None]) -> None:
        self._emit = emit_token
        self._buf = ""
        self._in_tag = False

    def feed(self, piece: str) -> None:
        if not piece:
            return
        self._buf += piece
        while self._buf:
            if self._in_tag:
                end_idx = self._buf.lower().find("</tool_call>")
                if end_idx >= 0:
                    self._buf = self._buf[end_idx + len("</tool_call>"):]
                    self._in_tag = False
                    continue
                if len(self._buf) > 40000:
                    self._buf = ""
                return
            low = self._buf.lower()
            start_idx = low.find("<tool_call>")
            if start_idx >= 0:
                if start_idx > 0:
                    self._emit(self._buf[:start_idx])
                self._buf = self._buf[start_idx + len("<tool_call>"):]
                self._in_tag = True
                continue
            # Hold back trailing partial "<tool_call" prefix
            hold = 0
            tag = "<tool_call>"
            for k in range(min(len(tag) - 1, len(low)), 0, -1):
                if low.endswith(tag[:k]):
                    hold = k
                    break
            ready = self._buf[:-hold] if hold else self._buf
            if ready:
                self._emit(ready)
            self._buf = self._buf[-hold:] if hold else ""
            return

    def flush(self) -> None:
        if not self._in_tag and self._buf:
            self._emit(self._buf)
        self._buf = ""


def _offline_partner_turn(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    session_id: str,
    turn_id: str,
    user_content: str,
    ctx: Mapping[str, Any],
    emit: Callable[[str, dict[str, Any]], None],
) -> tuple[str, str, list[dict[str, Any]], list[dict[str, Any]]]:
    """未配置在线模型或离线演示时的确定性流式搭档：仍真实展示思考流、工具调用与安全提案卡片。"""
    reasoning = (
        f"先梳理作者当前焦点（{ctx['focus_label']}）与诉求：「{user_content[:80]}」。\n"
        "按长篇防崩与安全提案原则：先查证原书相关资料，再把可直接落地的修改封装为可视化提案卡片。"
    )
    for step_txt in (reasoning[:45], reasoning[45:]):
        emit("reasoning", {"delta": step_txt})
        time.sleep(0.015)

    tool_events: list[dict[str, Any]] = []
    proposals: list[dict[str, Any]] = []

    call_id = _short_uid("tc_")
    emit("tool_start", {"call_id": call_id, "name": "search_materials", "label": _TOOL_LABELS["search_materials"], "args_preview": user_content[:24]})
    search_res = _execute_read_tool(conn, service, pid, bid, "search_materials", {"query": "", "kind": "all"}, ctx["active_chapter_id"])
    te = {"call_id": call_id, "name": "search_materials", "label": _TOOL_LABELS["search_materials"], "ok": True, "summary": search_res["summary"]}
    tool_events.append(te)
    emit("tool_end", te)

    lower_q = user_content.lower()
    want_prose = any(k in user_content for k in ("改稿", "润色", "精修", "改写", "修改正文", "修一下"))
    want_record = any(k in user_content for k in ("设定卡", "人物卡", "新建人物", "补充设定"))
    want_outline = any(k in user_content for k in ("卷纲", "章纲", "阶段", "总纲", "定稿", "调整大纲")) or ctx["focus_kind"] in {"volume", "stage", "chapter_plan", "book_master"}

    if want_prose and ctx["active_chapter_id"]:
        ch = next((c for c in service.chapter_rows(conn) if str(c["id"]) == ctx["active_chapter_id"]), None)
        body = str((ch or {}).get("body") or "")
        paras = [p.strip() for p in re.split(r"\n+", body) if len(p.strip()) >= 8]
        if paras:
            first_p = paras[0]
            edits = [{
                "old_text": first_p,
                "new_text": first_p + "（空气里瞬间绷紧了一丝杀机，指节在袖中悄然扣紧。）",
                "reason": "强化首段临场张力与动作锚点，减少平铺直叙",
            }]
            if len(paras) >= 2:
                second_p = paras[1]
                edits.append({
                    "old_text": second_p,
                    "new_text": second_p + " 他眼皮未抬，呼吸却已经压到极轻。",
                    "reason": "补足人物克制神态与潜台词微动作",
                })
            prop = _create_proposal_record(
                conn, service, pid, bid, session_id, turn_id,
                "propose_prose_edits",
                {"chapter_id": ctx["active_chapter_id"], "summary": f"针对《{(ch or {}).get('title') or '当前章'}》生成 {len(edits)} 处逐条精修建议", "edits": edits},
                ctx["active_chapter_id"], ctx["focus_kind"], ctx["focus_id"], ctx["focus_volume_id"],
            )
            if prop:
                proposals.append(prop)
                emit("proposal", {"proposal": prop})
    elif want_record:
        prop = _create_proposal_record(
            conn, service, pid, bid, session_id, turn_id,
            "propose_record_patch",
            {
                "mode": "create",
                "name": "暗桩密令",
                "type": "物品",
                "aliases": ["嵩山折纸", "火烧后洞密令"],
                "description": f"根据本轮讨论整理：{user_content[:180]}。可用于推动后续借刀反杀与势力暴露。",
                "summary": "整理本轮讨论为新设定卡草稿",
            },
            ctx["active_chapter_id"], ctx["focus_kind"], ctx["focus_id"], ctx["focus_volume_id"],
        )
        if prop:
            proposals.append(prop)
            emit("proposal", {"proposal": prop})
    elif want_outline and ctx["focus_kind"] in {"volume", "stage", "chapter_plan", "book_master"}:
        changes: dict[str, Any] = {}
        if ctx["focus_kind"] == "volume":
            changes = {"main_target": f"紧扣本轮讨论推进：{user_content[:100]}（强化量化突破与反制筹码）"}
        elif ctx["focus_kind"] == "stage":
            changes = {"analysis_thinking": f"本轮讨论补充布局：{user_content[:140]}"}
        elif ctx["focus_kind"] == "chapter_plan":
            changes = {"conflict_beat": f"本轮强化节拍：{user_content[:120]}"}
        else:
            changes = {"contract": f"本轮增补创作铁律：{user_content[:120]}"}
        prop = _create_proposal_record(
            conn, service, pid, bid, session_id, turn_id,
            "propose_outline_patch",
            {
                "target_kind": ctx["focus_kind"],
                "target_id": ctx["focus_id"],
                "volume_id": ctx["focus_volume_id"],
                "summary": "已按本轮讨论生成大纲结构化修改提案",
                "changes": changes,
            },
            ctx["active_chapter_id"], ctx["focus_kind"], ctx["focus_id"], ctx["focus_volume_id"],
        )
        if prop:
            proposals.append(prop)
            emit("proposal", {"proposal": prop})

    reply = (
        f"已结合当前焦点「**{ctx['focus_label']}**」与全书资料完成梳理：\n\n"
        f"- **核心落点**：围绕你的想法「{user_content[:70]}」，建议把冲突压迫与主角反制筹码落到具体回合里。\n"
        + (f"- **已生成 {len(proposals)} 份可视化修改提案**：请直接核对下方修改前后对比卡片，确认无误再点击「确认写入」或进入正文逐条审阅。\n" if proposals else "")
        + "\n> 当前为本机离线演示模式；在右上角「模型与风格」或输入框下方选择已连接的模型后，即可由 AI 实时深度共创。"
    )
    for i in range(0, len(reply), 28):
        emit("token", {"delta": reply[i:i + 28]})
        time.sleep(0.01)
    return reply, reasoning, tool_events, proposals


def stream_partner_turn(
    *,
    db_session_factory: Callable[[], Any],
    service: Any,
    moyu_provider: Any,
    moyu_model_connections: Any,
    resolve_role_cfg: Any,
    read_role_routing: Any,
    is_synthetic_cfg: Any,
    pid: str,
    bid: str,
    data: Mapping[str, Any],
    emit: Callable[[str, dict[str, Any]], None],
    cancel_event: threading.Event | None = None,
) -> None:
    """执行一次真流式灵感搭档对话（多步工具链 + 安全提案 + 持久化）。"""
    user_content = str(data.get("content") or "").strip()
    if not user_content:
        emit("error", {"error": "请输入想讨论的内容"})
        return
    if len(user_content) > 8000:
        emit("error", {"error": "单次消息请控制在 8000 字以内"})
        return

    req_session_id = str(data.get("session_id") or "").strip()
    request_id = str(data.get("request_id") or service.uid("req_")).strip()
    focus = data.get("focus") if isinstance(data.get("focus"), Mapping) else {}
    chapter_id = str(data.get("chapter_id") or "").strip()
    include_chapter = bool(data.get("include_chapter", True))
    mention_refs = data.get("mention_refs") if isinstance(data.get("mention_refs"), list) else []
    references = data.get("references") if isinstance(data.get("references"), list) else []
    audit_context = data.get("audit_context") if isinstance(data.get("audit_context"), Mapping) else None
    requested_conn_id = str(data.get("model_connection_id") or "").strip()
    thinking_enabled = bool(data.get("thinking_enabled", True))
    force_offline = bool(data.get("force_offline", False))

    turn_id = service.uid("chatturn_")

    # Stage A: 短事务建立/确认会话、幂等检查、读取 7 层上下文与模型配置
    replay_payload: dict[str, Any] | None = None
    with db_session_factory() as conn:
        service.ensure_seed(conn)
        ensure_partner_schema(conn)
        moyu_studio_outline.ensure_outline_schema(conn)
        sess = ensure_chat_session(conn, service, pid, bid, req_session_id, initial_title=user_content[:32])
        session_id = sess["id"]
        if request_id:
            dup = conn.execute(
                "SELECT id, reply, job_id FROM app_agent_chat_turn "
                "WHERE project_id=? AND branch_id=? AND session_id=? AND request_id=?",
                (pid, bid, session_id, request_id),
            ).fetchone()
            if dup is not None:
                job_res = {}
                if dup["job_id"]:
                    jrow = conn.execute("SELECT result_json FROM app_ai_job WHERE id=?", (dup["job_id"],)).fetchone()
                    if jrow and jrow["result_json"]:
                        job_res = _json_loads(jrow["result_json"], {})
                dup_props = [
                    _public_proposal_row(pr)
                    for pr in conn.execute(
                        "SELECT * FROM app_studio_partner_proposal "
                        "WHERE project_id=? AND branch_id=? AND turn_id=? ORDER BY created_at ASC",
                        (pid, bid, str(dup["id"])),
                    ).fetchall()
                ]
                replay_payload = {
                    "turn_id": str(dup["id"]),
                    "session_id": session_id,
                    "session": sess,
                    "reply": str(dup["reply"] or ""),
                    "reasoning": str(job_res.get("reasoning") or ""),
                    "tool_events": job_res.get("tool_events") if isinstance(job_res.get("tool_events"), list) else [],
                    "proposals": dup_props,
                    "model": str(job_res.get("model") or ""),
                    "source": "idempotent_replay",
                }
        if replay_payload is None:
            ctx = build_partner_context(
                conn, service, pid, bid,
                session_id=session_id,
                focus=focus,
                chapter_id=chapter_id,
                include_chapter=include_chapter,
                mention_refs=mention_refs,
                references=references,
                audit_context=audit_context,
            )
            cfg, model_name = _resolve_partner_runtime_config(
                conn, pid, bid, requested_conn_id, thinking_enabled,
                moyu_model_connections, resolve_role_cfg, read_role_routing,
            )
            settings_payload = moyu_model_connections._payload(conn, pid)
            has_saved = bool(settings_payload.get("connections") or settings_payload.get("base_url"))
            if not has_saved:
                try:
                    from . import moyu_agent_settings
                    has_saved = bool(moyu_agent_settings.public_settings(conn, pid).get("configured"))
                except Exception:
                    pass
            use_ai = (not force_offline) and bool(cfg) and (not is_synthetic_cfg(cfg, has_saved_settings=has_saved))

    if replay_payload is not None:
        emit("session", {"session": sess})
        emit("done", replay_payload)
        return

    emit("session", {"session": sess})
    emit("meta", {
        "turn_id": turn_id,
        "session_id": session_id,
        "model": model_name if use_ai else "本机离线搭档",
        "focus_label": ctx["focus_label"],
        "context_chars": ctx["total_chars"],
        "thinking_enabled": thinking_enabled,
    })

    if not use_ai:
        with db_session_factory() as conn:
            reply, reasoning, tool_events, proposals = _offline_partner_turn(
                conn, service, pid, bid, session_id, turn_id, user_content, ctx, emit
            )
            _persist_partner_turn(
                conn, service, pid, bid, session_id, turn_id, request_id,
                user_content, reply, reasoning, tool_events, references,
                ctx["active_chapter_id"], ctx["focus_label"], "offline", service.now(),
            )
        emit("done", {
            "turn_id": turn_id,
            "session_id": session_id,
            "session": sess,
            "reply": reply,
            "reasoning": reasoning,
            "tool_events": tool_events,
            "proposals": proposals,
            "model": "本机离线搭档",
            "source": "offline",
        })
        return

    # Stage B: 真实 LLM 多步真流式对话循环（最多 6 步）
    messages: list[dict[str, str]] = [
        {"role": "system", "content": ctx["system_prompt"]},
        *ctx["history_messages"],
        {"role": "user", "content": user_content},
    ]
    all_reasoning_parts: list[str] = []
    all_reply_parts: list[str] = []
    all_tool_events: list[dict[str, Any]] = []
    all_proposals: list[dict[str, Any]] = []

    from . import moyu_trace

    for step in range(6):
        if cancel_event and cancel_event.is_set():
            break

        step_emitted_any_token = False

        def _emit_token(delta: str) -> None:
            nonlocal step_emitted_any_token
            if delta:
                step_emitted_any_token = True
                emit("token", {"delta": delta})

        stream_filter = _ToolTagStreamFilter(_emit_token)

        def _on_chunk(chunk: dict[str, Any]) -> None:
            piece = str(chunk.get("text") or "")
            if piece:
                stream_filter.feed(piece)

        inner_trace = moyu_trace.begin_provider_trace(
            task="agent_chat",
            model=model_name,
            api_protocol=str((cfg or {}).get("api_protocol") or "chat_completions"),
            messages=messages,
            secret=str((cfg or {}).get("api_key") or ""),
            thinking_disabled=not thinking_enabled,
        )
        proxy = _PartnerStreamTraceProxy(
            inner_trace,
            lambda d: emit("reasoning", {"delta": d}),
            thinking_disabled=not thinking_enabled,
            secret=str((cfg or {}).get("api_key") or ""),
        )

        try:
            run_cfg = dict(cfg or {})
            proto = str(run_cfg.get("api_protocol") or "chat_completions").strip().lower()
            raw_base_params = run_cfg.get("parameters")
            if isinstance(raw_base_params, Mapping):
                clean_base = dict(raw_base_params)
                if proto in {"responses", "anthropic_messages"}:
                    for bad_k in ("thinking", "presence_penalty", "frequency_penalty", "seed", "stop"):
                        clean_base.pop(bad_k, None)
                if proto == "anthropic_messages":
                    clean_base.pop("reasoning_effort", None)
                    if isinstance(clean_base.get("temperature"), (int, float)):
                        clean_base["temperature"] = min(1.0, max(0.0, float(clean_base["temperature"])))
                run_cfg["parameters"] = clean_base
            call_params: dict[str, Any] = {"temperature": 0.65}
            if not thinking_enabled:
                if proto == "responses":
                    call_params["reasoning_effort"] = "none"
                elif proto == "chat_completions":
                    call_params["thinking"] = {"type": "disabled"}
            res = moyu_provider.call_chat_completion(
                run_cfg,
                messages,
                task="assistant_chat",
                response_format="text",
                max_tokens=4096,
                stream=True,
                parameters=call_params,
                on_chunk=_on_chunk,
                cancel_event=cancel_event,
                _trace_session=proxy,
            )
            proxy.flush_thinking()
            stream_filter.flush()
            if inner_trace is not None:
                try:
                    inner_trace.finish(status="completed", usage=res.get("usage"))
                except Exception:
                    pass
        except Exception as exc:
            if inner_trace is not None:
                try:
                    inner_trace.finish(status="failed", error=str(exc))
                except Exception:
                    pass
            if all_proposals:
                try:
                    with db_session_factory() as cleanup_conn:
                        cleanup_conn.execute(
                            "DELETE FROM app_studio_partner_proposal WHERE project_id=? AND branch_id=? AND turn_id=?",
                            (pid, bid, turn_id),
                        )
                except Exception:
                    pass
            emit("error", {"error": str(exc)})
            return

        raw_text = str(res.get("text") or "")
        if proxy.reasoning_full.strip():
            all_reasoning_parts.append(proxy.reasoning_full.strip())

        clean_text, tool_calls = parse_tool_calls(raw_text)
        if clean_text:
            all_reply_parts.append(clean_text)

        if not tool_calls:
            break

        # 执行本轮工具调用（短事务）
        read_results_for_llm: list[str] = []
        had_read_tool = False
        with db_session_factory() as conn:
            ensure_partner_schema(conn)
            for call in tool_calls:
                tname = call["name"]
                targs = call["arguments"]
                call_id = _short_uid("tc_")
                label = _TOOL_LABELS.get(tname, tname)
                preview = str(targs.get("query") or targs.get("name") or targs.get("summary") or targs.get("id") or "")[:40]
                emit("tool_start", {"call_id": call_id, "name": tname, "label": label, "args_preview": preview})

                if tname in {"search_materials", "get_material_detail", "get_chapter_excerpt", "get_latest_review"}:
                    had_read_tool = True
                    t_res = _execute_read_tool(conn, service, pid, bid, tname, targs, ctx["active_chapter_id"])
                    ev = {
                        "call_id": call_id, "name": tname, "label": label,
                        "ok": bool(t_res.get("ok")), "summary": str(t_res.get("summary") or ""),
                        **({"jump": t_res["jump"]} if t_res.get("jump") else {}),
                    }
                    all_tool_events.append(ev)
                    emit("tool_end", ev)
                    read_results_for_llm.append(f"[工具 {tname} 返回]\n{_json_dumps(t_res.get('result'))[:4500]}")
                elif tname in {"propose_outline_patch", "propose_record_patch", "propose_prose_edits"}:
                    prop = _create_proposal_record(
                        conn, service, pid, bid, session_id, turn_id,
                        tname, targs, ctx["active_chapter_id"],
                        ctx["focus_kind"], ctx["focus_id"], ctx["focus_volume_id"],
                    )
                    if prop:
                        all_proposals.append(prop)
                        ev = {"call_id": call_id, "name": tname, "label": label, "ok": True, "summary": prop["title"]}
                        all_tool_events.append(ev)
                        emit("tool_end", ev)
                        emit("proposal", {"proposal": prop})
                        read_results_for_llm.append(f"[已生成安全提案 {prop['id']}] {prop['title']}（等待作者在卡片中确认写入）")
                    else:
                        ev = {"call_id": call_id, "name": tname, "label": label, "ok": False, "summary": "提案内容未产生实质改动或目标未匹配"}
                        all_tool_events.append(ev)
                        emit("tool_end", ev)
                        read_results_for_llm.append(f"[工具 {tname} 未生成提案] 请确认参数字段与原句完全匹配。")
                else:
                    ev = {"call_id": call_id, "name": tname, "label": label, "ok": False, "summary": "未注册工具"}
                    all_tool_events.append(ev)
                    emit("tool_end", ev)

        # 若本轮只有提案且已经有可见说明文字，则直接收尾不浪费额外 LLM 轮次
        if not had_read_tool and (clean_text or all_proposals):
            if not clean_text and all_proposals:
                fallback_note = f"已为你生成 {len(all_proposals)} 份修改提案卡片，请在下方核对前后对比后点击确认写入。"
                all_reply_parts.append(fallback_note)
                emit("token", {"delta": fallback_note})
            break

        messages.append({"role": "assistant", "content": raw_text})
        messages.append({
            "role": "user",
            "content": "工具执行结果如下，请基于这些真实资料继续完成给作者的清晰中文回复（如需给出修改建议，可调用对应 propose_* 工具）：\n\n"
            + "\n\n".join(read_results_for_llm),
        })
        if step_emitted_any_token:
            emit("token", {"delta": "\n\n"})

    final_reply = "\n\n".join(p for p in all_reply_parts if p).strip() or "已处理完成。"
    final_reasoning = "\n\n---\n\n".join(all_reasoning_parts).strip()

    with db_session_factory() as conn:
        _persist_partner_turn(
            conn, service, pid, bid, session_id, turn_id, request_id,
            user_content, final_reply, final_reasoning, all_tool_events, references,
            ctx["active_chapter_id"], ctx["focus_label"], model_name, service.now(),
        )
        sess_row = conn.execute("SELECT * FROM app_agent_chat_session WHERE id=?", (session_id,)).fetchone()
        if sess_row:
            sess = {
                "id": str(sess_row["id"]),
                "project_id": str(sess_row["project_id"]),
                "branch_id": str(sess_row["branch_id"]),
                "title": str(sess_row["title"]),
                "created_at": str(sess_row["created_at"]),
                "updated_at": str(sess_row["updated_at"]),
                "restored_read_only": bool(sess_row["restored_read_only"]),
            }

    emit("done", {
        "turn_id": turn_id,
        "session_id": session_id,
        "session": sess,
        "reply": final_reply,
        "reasoning": final_reasoning,
        "tool_events": all_tool_events,
        "proposals": all_proposals,
        "model": model_name,
        "source": "ai",
    })


# ---------------------------------------------------------------------------
# 9. 「⚡ 按本轮讨论一键定稿」：把讨论沉淀为当前焦点的结构化安全提案
# ---------------------------------------------------------------------------

def finalize_focus_from_session(
    *,
    conn: sqlite3.Connection,
    service: Any,
    moyu_provider: Any,
    moyu_model_connections: Any,
    call_conception_llm: Any,
    resolve_role_cfg: Any,
    read_role_routing: Any,
    is_synthetic_cfg: Any,
    pid: str,
    bid: str,
    data: Mapping[str, Any],
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    moyu_studio_outline.ensure_outline_schema(conn)
    session_id = str(data.get("session_id") or "").strip()
    focus = data.get("focus") if isinstance(data.get("focus"), Mapping) else {}
    chapter_id = str(data.get("chapter_id") or "").strip()
    force_offline = bool(data.get("force_offline", False))

    sess = ensure_chat_session(conn, service, pid, bid, session_id, initial_title="讨论定稿")
    session_id = sess["id"]
    ctx = build_partner_context(
        conn, service, pid, bid,
        session_id=session_id,
        focus=focus,
        chapter_id=chapter_id,
        include_chapter=True,
    )
    if not ctx["history_messages"] and not str(data.get("extra_note") or "").strip():
        raise ValueError("当前对话还没有可定稿的讨论内容，请先与灵感搭档讨论几句")

    transcript = "\n".join(
        f"{'作者' if m['role'] == 'user' else '搭档'}：{m['content'][:1200]}"
        for m in ctx["history_messages"][-8:]
    )
    extra_note = str(data.get("extra_note") or "").strip()
    if extra_note:
        transcript += f"\n补充要求：{extra_note}"

    f_kind = ctx["focus_kind"]
    f_id = ctx["focus_id"]
    f_vol_id = ctx["focus_volume_id"]
    turn_id = service.uid("chatturn_")
    now_iso = service.now()

    cfg, model_name = _resolve_partner_runtime_config(
        conn, pid, bid, str(data.get("model_connection_id") or ""), True,
        moyu_model_connections, resolve_role_cfg, read_role_routing,
    )
    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved = bool(settings_payload.get("connections") or settings_payload.get("base_url"))
    use_ai = (not force_offline) and bool(cfg) and (not is_synthetic_cfg(cfg, has_saved_settings=has_saved))

    tool_name = "propose_record_patch" if f_kind == "record" else ("propose_prose_edits" if f_kind == "chapter" else "propose_outline_patch")
    args_out: dict[str, Any] = {}

    if use_ai:
        if f_kind == "record":
            schema_hint = '{"mode":"update","summary":"一句话说明定稿内容","name":"设定名","type":"分类","aliases":[],"description":"定稿后的完整设定说明"}'
        elif f_kind == "chapter":
            schema_hint = '{"summary":"定稿改稿说明","edits":[{"old_text":"原文精确段落","new_text":"改写后段落","reason":"修改理由"}]}'
        elif f_kind == "volume":
            schema_hint = '{"summary":"定稿说明","changes":{"summary":"定稿后的卷纲脉络","main_target":"本卷主线目标","climax_goal":"卷末终极高潮"}}'
        elif f_kind == "stage":
            schema_hint = '{"summary":"定稿说明","changes":{"stage_name":"阶段名","pacing_role":"节奏定位","analysis_thinking":"作者布局思考","overview":"本阶段剧情总述"}}'
        elif f_kind == "chapter_plan":
            schema_hint = '{"summary":"定稿说明","changes":{"title":"章名","goal":"本章细纲与冲突目标","conflict_beat":"爽点节拍","hook":"章末断章钩子"}}'
        else:
            schema_hint = '{"summary":"定稿说明","changes":{"premise":"核心卖点","outline":"全书总纲","contract":"创作约定"}}'

        sys_p = (
            "你是资深小说总编。请将刚才作者与灵感搭档的讨论结论，提炼为当前焦点的定稿 JSON。\n"
            f"当前焦点类型：{f_kind}（{ctx['focus_label']}）。\n"
            f"只输出严格合法的 JSON 对象，结构如下：\n{schema_hint}"
        )
        usr_p = f"{ctx['system_prompt'][-5000:]}\n\n【本轮讨论记录】\n{transcript[:4500]}"
        conn.commit()
        parsed, _raw = call_conception_llm(
            moyu_provider, cfg, sys_p, usr_p,
            preferred_max_tokens=3072, temperature=0.35, idle_timeout=90, total_timeout=180,
            stage_label="partner_finalize", task="outline", service=service, pid=pid, bid=bid,
        )
        if isinstance(parsed, Mapping):
            args_out = dict(parsed)
    else:
        digest = "；".join(
            m["content"].strip().splitlines()[0][:60]
            for m in ctx["history_messages"][-4:]
            if m["role"] == "user"
        ) or extra_note[:100]
        if f_kind == "record":
            args_out = {
                "mode": "update", "record_id": f_id,
                "summary": "按本轮讨论整合设定卡定稿提案",
                "description": f"【本轮讨论定稿补充】{digest}",
            }
        elif f_kind == "volume":
            args_out = {
                "summary": "按本轮讨论整合分卷卷纲定稿提案",
                "changes": {"main_target": f"【定稿】{digest}"},
            }
        elif f_kind == "stage":
            args_out = {
                "summary": "按本轮讨论整合阶段故事线定稿提案",
                "changes": {"analysis_thinking": f"【定稿】{digest}"},
            }
        elif f_kind == "chapter_plan":
            args_out = {
                "summary": "按本轮讨论整合章纲定稿提案",
                "changes": {"conflict_beat": f"【定稿】{digest}"},
            }
        elif f_kind == "book_master":
            args_out = {
                "summary": "按本轮讨论整合全书总纲定稿提案",
                "changes": {"contract": f"【定稿】{digest}"},
            }
        else:
            ch = next((c for c in service.chapter_rows(conn) if str(c["id"]) == ctx["active_chapter_id"]), None)
            paras = [p.strip() for p in re.split(r"\n+", str((ch or {}).get("body") or "")) if len(p.strip()) >= 8]
            if paras:
                args_out = {
                    "chapter_id": ctx["active_chapter_id"],
                    "summary": "按本轮讨论生成正文定稿修改提案",
                    "edits": [{"old_text": paras[0], "new_text": paras[0] + f"（{digest[:24]}）", "reason": "按本轮讨论落入正文"}],
                }

    if tool_name == "propose_outline_patch":
        args_out.setdefault("target_kind", f_kind)
        args_out.setdefault("target_id", f_id)
        args_out.setdefault("volume_id", f_vol_id)
    elif tool_name == "propose_record_patch":
        args_out.setdefault("record_id", f_id)
    elif tool_name == "propose_prose_edits":
        args_out.setdefault("chapter_id", ctx["active_chapter_id"])

    prop = _create_proposal_record(
        conn, service, pid, bid, session_id, turn_id,
        tool_name, args_out, ctx["active_chapter_id"], f_kind, f_id, f_vol_id,
    )
    if not prop:
        raise ValueError("当前讨论未提取出与原稿不同的可写入改动，请补充更具体的修改意见")

    reply_text = f"已根据本轮讨论整理好「**{prop['title']}**」，请核对下方前后对比无误后点击确认写入。"
    _persist_partner_turn(
        conn, service, pid, bid, session_id, turn_id, service.uid("fin_"),
        f"⚡ 按本轮讨论一键定稿（{ctx['focus_label']}）",
        reply_text, "", [], [], ctx["active_chapter_id"], ctx["focus_label"],
        model_name if use_ai else "offline", now_iso,
    )
    return {
        "ok": True,
        "source": "ai" if use_ai else "offline",
        "session_id": session_id,
        "turn_id": turn_id,
        "reply": reply_text,
        "proposal": prop,
    }
