"""墨屿创作台第一期扩展模块：结构化卷纲、阶段故事线、单卷写作指南、章纲扩展与防剧透边界。

严格遵守零破锁原则：全部数据落入独立 `app_studio_*` 侧挂表，不修改任何 manifest 锁定文件，
不破坏既有 `app_blueprint` 契约，对空项目或未启用阶段大纲的既有测试保持 100% 零侵入。
"""
from __future__ import annotations

import ast
import json
import re
import sqlite3
import uuid
from collections.abc import Mapping, Sequence
from typing import Any


OUTLINE_TABLES = (
    "app_studio_volume_guide",
    "app_studio_volume_stage",
    "app_studio_chapter_plan_ext",
)


def _has_saved_db_model_settings(conn: sqlite3.Connection, pid: str) -> bool:
    """直查 SQLite 判断当前作品是否真实保存了模型配置，避免 _payload() 回填环境变量导致误判。"""
    try:
        row_ms = conn.execute(
            "SELECT settings_json FROM app_model_settings WHERE project_id=?",
            (pid,),
        ).fetchone()
        if row_ms is not None and row_ms[0]:
            parsed_ms = json.loads(row_ms[0])
            if isinstance(parsed_ms, dict) and (
                parsed_ms.get("connections") or parsed_ms.get("base_url") or parsed_ms.get("model")
            ):
                return True
    except (sqlite3.DatabaseError, TypeError, json.JSONDecodeError):
        pass
    return False


def ensure_outline_schema(conn: sqlite3.Connection) -> None:
    """幂等创建第一期大纲与阶段故事线侧挂表及索引（表已存在时直接返回，绝不在事务内误触 executescript 隐式提交）。"""
    existing = conn.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' "
        "AND name IN ('app_studio_volume_guide','app_studio_volume_stage','app_studio_chapter_plan_ext')"
    ).fetchone()
    if existing and int(existing[0] or 0) == 3:
        return
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS app_studio_volume_guide (
            project_id TEXT NOT NULL,
            branch_id TEXT NOT NULL,
            volume_id TEXT NOT NULL,
            main_target TEXT NOT NULL DEFAULT '',
            branch_lines_json TEXT NOT NULL DEFAULT '[]',
            climax_goal TEXT NOT NULL DEFAULT '',
            target_entity_snapshot_json TEXT NOT NULL DEFAULT '[]',
            rolling_recap_text TEXT NOT NULL DEFAULT '',
            stage_count_hint INTEGER NOT NULL DEFAULT 4,
            common_sense_json TEXT NOT NULL DEFAULT '[]',
            cognitive_taboos_json TEXT NOT NULL DEFAULT '[]',
            core_conflict TEXT NOT NULL DEFAULT '',
            emotional_rhythm TEXT NOT NULL DEFAULT '',
            volume_rules_json TEXT NOT NULL DEFAULT '[]',
            negative_style_bans_json TEXT NOT NULL DEFAULT '[]',
            compiled_guide_text TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (project_id, branch_id, volume_id)
        );
        CREATE TABLE IF NOT EXISTS app_studio_volume_stage (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            branch_id TEXT NOT NULL,
            volume_id TEXT NOT NULL,
            stage_index INTEGER NOT NULL DEFAULT 1,
            stage_name TEXT NOT NULL DEFAULT '',
            start_chapter INTEGER NOT NULL DEFAULT 1,
            end_chapter INTEGER NOT NULL DEFAULT 10,
            pacing_role TEXT NOT NULL DEFAULT '',
            analysis_thinking TEXT NOT NULL DEFAULT '',
            overview TEXT NOT NULL DEFAULT '',
            target_entity_snapshot_json TEXT NOT NULL DEFAULT '[]',
            review_gate TEXT NOT NULL DEFAULT '',
            review_markdown TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS app_studio_chapter_plan_ext (
            project_id TEXT NOT NULL,
            branch_id TEXT NOT NULL,
            plan_id TEXT NOT NULL,
            chapter_id TEXT NOT NULL DEFAULT '',
            volume_id TEXT NOT NULL DEFAULT '',
            stage_id TEXT NOT NULL DEFAULT '',
            featured_entities_json TEXT NOT NULL DEFAULT '[]',
            conflict_beat TEXT NOT NULL DEFAULT '',
            target_metrics TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (project_id, branch_id, plan_id)
        );
        CREATE INDEX IF NOT EXISTS idx_studio_vol_stage_scope
            ON app_studio_volume_stage(project_id, branch_id, volume_id, stage_index);
        CREATE INDEX IF NOT EXISTS idx_studio_plan_ext_chapter
            ON app_studio_chapter_plan_ext(project_id, branch_id, chapter_id);
        """
    )


def _optional_list(value: Any) -> list[Any]:
    """Old blueprints may omit optional collections. Never iterate a scalar as a list."""
    return value if isinstance(value, list) else []


def _outline_number(value: Any, default: int, label: str) -> int:
    """Accept JSON integers and decimal strings, rejecting malformed SQLite coordinates."""
    if value is None or value == "":
        return default
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    token = str(value).strip()
    if not token.isdecimal() or len(token) > 19 or int(token) > 2**63 - 1:
        raise ValueError(f"{label}需要有效的非负整数")
    return int(token) or default


def _chapter_ordinal(ext: Mapping[str, Any]) -> int | None:
    value = ext.get("chapter_ordinal") or ext.get("ordinal")
    token = str(value).strip()
    if not token.isdecimal() or len(token) > 19:
        return None
    number = int(token)
    return number if 0 < number < 2**63 else None


def _loads_list(raw: Any, limit: int = 30) -> list[Any]:
    if isinstance(raw, list):
        return raw[:limit]
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return parsed[:limit]
        except json.JSONDecodeError:
            pass
    return []


def _clean_str_list(raw: Any, *, max_items: int = 20, max_len: int = 240) -> list[str]:
    if isinstance(raw, str):
        # 多行文本只按换行切分，避免把单条说明内部的中文分号「；」截断成两段碎句
        parts = re.split(r"\r?\n+", raw) if ("\n" in raw or "\r" in raw) else re.split(r"[；;]+", raw)
        items = [line.strip(" \t•-·") for line in parts if line.strip()]
    elif isinstance(raw, list):
        items = [str(x).strip() for x in raw if str(x or "").strip()]
    else:
        items = []
    out: list[str] = []
    seen: set[str] = set()
    for it in items:
        s = it[:max_len].strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
            if len(out) >= max_items:
                break
    return out


def _clean_branch_lines(raw: Any) -> list[dict[str, str]]:
    items: list[Any]
    if isinstance(raw, list):
        items = raw[:8]
    elif isinstance(raw, Mapping):
        items = [{"name": str(k), "overview": str(v)} for k, v in list(raw.items())[:8]]
    elif isinstance(raw, str) and raw.strip():
        s_raw = raw.strip()
        try:
            parsed = json.loads(s_raw)
        except json.JSONDecodeError:
            parsed = None
            if s_raw.startswith(("[", "{")):
                try:
                    lit = ast.literal_eval(s_raw)
                    if isinstance(lit, (list, dict)):
                        parsed = lit
                except (ValueError, SyntaxError):
                    parsed = None
        if isinstance(parsed, list):
            items = parsed[:8]
        elif isinstance(parsed, Mapping):
            items = [{"name": str(k), "overview": str(v)} for k, v in list(parsed.items())[:8]]
        else:
            splitter = r"\r?\n+" if ("\n" in s_raw or "\r" in s_raw) else r"[;；]+"
            items = [line.strip(" \t•-·") for line in re.split(splitter, s_raw) if line.strip()][:8]
    else:
        items = []
    out: list[dict[str, str]] = []
    for idx, it in enumerate(items, start=1):
        if isinstance(it, Mapping):
            name = str(it.get("name") or it.get("title") or it.get("line") or it.get("branch") or f"支线 {idx}").strip()[:120]
            overview = str(it.get("overview") or it.get("summary") or it.get("description") or it.get("content") or it.get("detail") or "").strip()[:1200]
            if name or overview:
                out.append({"name": name or f"支线 {idx}", "overview": overview})
        elif isinstance(it, str) and it.strip():
            parts = re.split(r"[：:]", it.strip(), maxsplit=1)
            if len(parts) == 2:
                out.append({"name": parts[0].strip()[:120], "overview": parts[1].strip()[:1200]})
            else:
                out.append({"name": f"支线 {idx}", "overview": it.strip()[:1200]})
    return out


def compile_volume_guide_text(guide: Mapping[str, Any]) -> str:
    """将结构化写作指南槽位编译为 ≤1300 字的高信噪比单卷写作指南，优先保留负向文风禁令与核心支线。"""
    explicit = str(guide.get("compiled_guide_text") or "").strip()
    parts: list[str] = []
    core_conflict = str(guide.get("core_conflict") or "").strip()
    emotional_rhythm = str(guide.get("emotional_rhythm") or "").strip()
    branch_lines = _clean_branch_lines(guide.get("branch_lines"))
    common_sense = _clean_str_list(guide.get("common_sense"), max_items=4, max_len=140)
    taboos = _clean_str_list(guide.get("cognitive_taboos"), max_items=4, max_len=140)
    rules = _clean_str_list(guide.get("volume_rules"), max_items=8, max_len=240)
    bans = _clean_str_list(guide.get("negative_style_bans"), max_items=6, max_len=200)
    if core_conflict:
        parts.append(f"【本卷核心矛盾】{core_conflict}")
    if emotional_rhythm:
        parts.append(f"【节奏与爽点定位】{emotional_rhythm}")
    if branch_lines:
        bl_text = "；".join(
            f"{b['name']}（{b['overview'][:90]}）" if b.get("overview") else b["name"]
            for b in branch_lines[:4]
        )
        if bl_text:
            parts.append(f"【本卷核心支线】{bl_text}")
    if common_sense:
        parts.append("【世界常识】" + "；".join(common_sense))
    if taboos:
        parts.append("【土著认知禁区（严禁穿帮）】" + "；".join(taboos))
    if rules:
        parts.append("【本卷动作铁律】" + "；".join(f"{i+1}.{r}" for i, r in enumerate(rules)))
    bans_line = ("【负向文风禁令】" + "；".join(bans)) if bans else ""
    if bans_line:
        parts.append(bans_line)
    compiled = "\n".join(parts).strip()
    if not compiled:
        compiled = explicit
    if len(compiled) > 1300:
        if bans_line and bans_line in compiled:
            prefix = compiled.replace("\n" + bans_line, "").replace(bans_line, "").strip()
            keep_len = max(200, 1300 - len(bans_line) - 1)
            compiled = (prefix[:keep_len].rstrip() + "\n" + bans_line)[:1300]
        else:
            compiled = compiled[:1300]
    return compiled


def _serialize_guide_row(row: sqlite3.Row) -> dict[str, Any]:
    obj = {
        "volume_id": str(row["volume_id"]),
        "main_target": str(row["main_target"] or ""),
        "branch_lines": _clean_branch_lines(row["branch_lines_json"]),
        "climax_goal": str(row["climax_goal"] or ""),
        "target_entity_snapshot": _clean_str_list(
            _loads_list(row["target_entity_snapshot_json"], limit=20), max_items=20, max_len=240
        ),
        "rolling_recap_text": str(row["rolling_recap_text"] or ""),
        "stage_count_hint": max(1, min(100, int(row["stage_count_hint"] or 4))),
        "common_sense": _clean_str_list(_loads_list(row["common_sense_json"], limit=8), max_items=8, max_len=140),
        "cognitive_taboos": _clean_str_list(
            _loads_list(row["cognitive_taboos_json"], limit=8), max_items=8, max_len=140
        ),
        "core_conflict": str(row["core_conflict"] or ""),
        "emotional_rhythm": str(row["emotional_rhythm"] or ""),
        "volume_rules": _clean_str_list(_loads_list(row["volume_rules_json"], limit=10), max_items=10, max_len=260),
        "negative_style_bans": _clean_str_list(
            _loads_list(row["negative_style_bans_json"], limit=8), max_items=8, max_len=240
        ),
        "compiled_guide_text": str(row["compiled_guide_text"] or ""),
        "updated_at": str(row["updated_at"] or ""),
    }
    if not obj["compiled_guide_text"]:
        obj["compiled_guide_text"] = compile_volume_guide_text(obj)
    return obj


def _serialize_stage_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "volume_id": str(row["volume_id"]),
        "stage_index": int(row["stage_index"] or 1),
        "stage_name": str(row["stage_name"] or ""),
        "start_chapter": max(1, int(row["start_chapter"] or 1)),
        "end_chapter": max(1, int(row["end_chapter"] or 1)),
        "pacing_role": str(row["pacing_role"] or ""),
        "analysis_thinking": str(row["analysis_thinking"] or ""),
        "overview": str(row["overview"] or ""),
        "target_entity_snapshot": _clean_str_list(
            _loads_list(row["target_entity_snapshot_json"], limit=20), max_items=20, max_len=240
        ),
        "review_gate": str(row["review_gate"] or ""),
        "review_markdown": str(row["review_markdown"] or ""),
        "updated_at": str(row["updated_at"] or ""),
    }


def _serialize_plan_ext_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "plan_id": str(row["plan_id"]),
        "chapter_id": str(row["chapter_id"] or ""),
        "volume_id": str(row["volume_id"] or ""),
        "stage_id": str(row["stage_id"] or ""),
        "featured_entities": _clean_str_list(
            _loads_list(row["featured_entities_json"], limit=24), max_items=24, max_len=80
        ),
        "conflict_beat": str(row["conflict_beat"] or ""),
        "target_metrics": str(row["target_metrics"] or ""),
        "updated_at": str(row["updated_at"] or ""),
    }


def read_outline_meta(conn: sqlite3.Connection, project_id: str, branch_id: str) -> dict[str, Any]:
    ensure_outline_schema(conn)
    guides: dict[str, dict[str, Any]] = {}
    for row in conn.execute(
        "SELECT * FROM app_studio_volume_guide WHERE project_id = ? AND branch_id = ?",
        (project_id, branch_id),
    ).fetchall():
        item = _serialize_guide_row(row)
        guides[item["volume_id"]] = item

    stages_by_volume: dict[str, list[dict[str, Any]]] = {}
    for row in conn.execute(
        "SELECT * FROM app_studio_volume_stage WHERE project_id = ? AND branch_id = ? "
        "ORDER BY volume_id ASC, stage_index ASC, start_chapter ASC, rowid ASC",
        (project_id, branch_id),
    ).fetchall():
        st = _serialize_stage_row(row)
        stages_by_volume.setdefault(st["volume_id"], []).append(st)

    plan_exts: dict[str, dict[str, Any]] = {}
    for row in conn.execute(
        "SELECT * FROM app_studio_chapter_plan_ext WHERE project_id = ? AND branch_id = ?",
        (project_id, branch_id),
    ).fetchall():
        ext = _serialize_plan_ext_row(row)
        plan_exts[ext["plan_id"]] = ext

    return {
        "volume_guides": guides,
        "stages_by_volume": stages_by_volume,
        "chapter_plan_exts": plan_exts,
    }


def _volume_stage_links(meta: Mapping[str, Any], volume_id: str) -> dict[str, str]:
    """只核对替换这些阶段时会被解除的绑定，不阻断其他分卷的编辑。"""
    ids = {stage["id"] for stage in meta["stages_by_volume"].get(volume_id, [])}
    return {
        plan_id: ext["stage_id"] for plan_id, ext in meta["chapter_plan_exts"].items()
        if ext["stage_id"] in ids
    }


def detail_unchanged(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    kind: str,
    item_id: str,
    expected: Any,
) -> bool:
    """在写锁内核对编辑页收到的原值，不用秒级时间戳推算有无并发修改。"""
    ensure_outline_schema(conn)
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    keys = (project_id, branch_id, item_id.strip())
    if kind == "stages":
        rows = conn.execute(
            "SELECT * FROM app_studio_volume_stage WHERE project_id=? AND branch_id=? AND volume_id=? "
            "ORDER BY stage_index ASC, start_chapter ASC, rowid ASC", keys,
        )
        return [_serialize_stage_row(row) for row in rows] == expected
    if kind == "stage_links":
        return _volume_stage_links(read_outline_meta(conn, project_id, branch_id), keys[2]) == expected
    if kind == "guide":
        row = conn.execute(
            "SELECT * FROM app_studio_volume_guide WHERE project_id=? AND branch_id=? AND volume_id=?", keys
        ).fetchone()
        return (_serialize_guide_row(row) if row else None) == expected
    if kind == "extension":
        row = conn.execute(
            "SELECT * FROM app_studio_chapter_plan_ext WHERE project_id=? AND branch_id=? AND plan_id=?", keys
        ).fetchone()
        return (_serialize_plan_ext_row(row) if row else None) == expected
    if kind == "stage":
        row = conn.execute(
            "SELECT * FROM app_studio_volume_stage WHERE project_id=? AND branch_id=? AND id=?", keys
        ).fetchone()
        return (_serialize_stage_row(row) if row else None) == expected
    raise ValueError("无法确认要保存的规划类型")


def volume_stages(conn: sqlite3.Connection, project_id: str, branch_id: str, volume_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM app_studio_volume_stage WHERE project_id=? AND branch_id=? AND volume_id=? "
        "ORDER BY stage_index, start_chapter, rowid",
        (project_id, branch_id, volume_id),
    )
    return [_serialize_stage_row(r) for r in rows]


def _stage_neighbors(stages: list[dict[str, Any]]) -> dict[str, tuple[Any, ...]]:
    """与阶段审稿所用的位置、总数和相邻剧情保持一致。审稿本身和保存时间不参与比较。"""
    def context(i: int, previous: bool) -> tuple[Any, ...]:
        if not 0 <= i < len(stages):
            return ()
        item = stages[i]
        return (item["id"], item["stage_name"], item["start_chapter"], item["end_chapter"],
                item["overview"][:260], item["target_entity_snapshot"] if previous else None)

    return {s["id"]: (i, len(stages), context(i - 1, True), context(i + 1, False))
            for i, s in enumerate(stages)}


def _recheck_stage_neighbors(
    conn: sqlite3.Connection, project_id: str, branch_id: str, volume_id: str, before: dict[str, tuple[Any, ...]],
) -> list[dict[str, Any]]:
    stages = volume_stages(conn, project_id, branch_id, volume_id)
    current = _stage_neighbors(stages)
    for stage in stages:
        sid = stage["id"]
        if (sid in before and before[sid] != current[sid]
                and (stage["review_gate"] or stage["review_markdown"]) and stage["review_gate"] != "stale"):
            conn.execute(
                "UPDATE app_studio_volume_stage SET review_gate='stale' "
                "WHERE project_id=? AND branch_id=? AND volume_id=? AND id=?",
                (project_id, branch_id, volume_id, sid),
            )
            stage["review_gate"] = "stale"
    return stages


def save_volume_guide(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    volume_id: str,
    payload: Mapping[str, Any],
    now_ts: str,
) -> dict[str, Any]:
    ensure_outline_schema(conn)
    vid = str(volume_id or "").strip()
    if not vid:
        raise ValueError("缺少分卷编号 volume_id")
    existing_row = conn.execute(
        "SELECT * FROM app_studio_volume_guide WHERE project_id = ? AND branch_id = ? AND volume_id = ?",
        (project_id, branch_id, vid),
    ).fetchone()
    base = _serialize_guide_row(existing_row) if existing_row else {
        "volume_id": vid,
        "main_target": "",
        "branch_lines": [],
        "climax_goal": "",
        "target_entity_snapshot": [],
        "rolling_recap_text": "",
        "stage_count_hint": 4,
        "common_sense": [],
        "cognitive_taboos": [],
        "core_conflict": "",
        "emotional_rhythm": "",
        "volume_rules": [],
        "negative_style_bans": [],
        "compiled_guide_text": "",
    }
    before = (base["main_target"], base["climax_goal"])
    if "main_target" in payload:
        base["main_target"] = str(payload.get("main_target") or "").strip()[:4000]
    if "branch_lines" in payload:
        base["branch_lines"] = _clean_branch_lines(payload.get("branch_lines"))
    if "climax_goal" in payload:
        base["climax_goal"] = str(payload.get("climax_goal") or "").strip()[:2000]
    if "target_entity_snapshot" in payload:
        base["target_entity_snapshot"] = _clean_str_list(payload.get("target_entity_snapshot"), max_items=20, max_len=240)
    if "rolling_recap_text" in payload:
        base["rolling_recap_text"] = str(payload.get("rolling_recap_text") or "").strip()[:6000]
    if "stage_count_hint" in payload:
        try:
            base["stage_count_hint"] = max(1, min(100, int(payload.get("stage_count_hint") or 4)))
        except (TypeError, ValueError):
            pass
    if "common_sense" in payload:
        base["common_sense"] = _clean_str_list(payload.get("common_sense"), max_items=8, max_len=140)
    if "cognitive_taboos" in payload:
        base["cognitive_taboos"] = _clean_str_list(payload.get("cognitive_taboos"), max_items=8, max_len=140)
    if "core_conflict" in payload:
        base["core_conflict"] = str(payload.get("core_conflict") or "").strip()[:600]
    if "emotional_rhythm" in payload:
        base["emotional_rhythm"] = str(payload.get("emotional_rhythm") or "").strip()[:600]
    if "volume_rules" in payload:
        base["volume_rules"] = _clean_str_list(payload.get("volume_rules"), max_items=10, max_len=260)
    if "negative_style_bans" in payload:
        base["negative_style_bans"] = _clean_str_list(payload.get("negative_style_bans"), max_items=8, max_len=240)
    if "compiled_guide_text" in payload and str(payload.get("compiled_guide_text") or "").strip():
        base["compiled_guide_text"] = str(payload.get("compiled_guide_text") or "").strip()[:1300]
    else:
        base["compiled_guide_text"] = compile_volume_guide_text(base)

    conn.execute(
        """
        INSERT INTO app_studio_volume_guide(
            project_id, branch_id, volume_id, main_target, branch_lines_json, climax_goal,
            target_entity_snapshot_json, rolling_recap_text, stage_count_hint,
            common_sense_json, cognitive_taboos_json, core_conflict, emotional_rhythm,
            volume_rules_json, negative_style_bans_json, compiled_guide_text, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, branch_id, volume_id) DO UPDATE SET
            main_target = excluded.main_target,
            branch_lines_json = excluded.branch_lines_json,
            climax_goal = excluded.climax_goal,
            target_entity_snapshot_json = excluded.target_entity_snapshot_json,
            rolling_recap_text = excluded.rolling_recap_text,
            stage_count_hint = excluded.stage_count_hint,
            common_sense_json = excluded.common_sense_json,
            cognitive_taboos_json = excluded.cognitive_taboos_json,
            core_conflict = excluded.core_conflict,
            emotional_rhythm = excluded.emotional_rhythm,
            volume_rules_json = excluded.volume_rules_json,
            negative_style_bans_json = excluded.negative_style_bans_json,
            compiled_guide_text = excluded.compiled_guide_text,
            updated_at = excluded.updated_at
        """,
        (
            project_id,
            branch_id,
            vid,
            base["main_target"],
            json.dumps(base["branch_lines"], ensure_ascii=False),
            base["climax_goal"],
            json.dumps(base["target_entity_snapshot"], ensure_ascii=False),
            base["rolling_recap_text"],
            base["stage_count_hint"],
            json.dumps(base["common_sense"], ensure_ascii=False),
            json.dumps(base["cognitive_taboos"], ensure_ascii=False),
            base["core_conflict"],
            base["emotional_rhythm"],
            json.dumps(base["volume_rules"], ensure_ascii=False),
            json.dumps(base["negative_style_bans"], ensure_ascii=False),
            base["compiled_guide_text"],
            now_ts,
        ),
    )
    if before != (base["main_target"], base["climax_goal"]):
        conn.execute(
            "UPDATE app_studio_volume_stage SET review_gate='stale' "
            "WHERE project_id=? AND branch_id=? AND volume_id=? AND (review_gate!='' OR review_markdown!='')",
            (project_id, branch_id, vid),
        )
    base["updated_at"] = now_ts
    return base


def save_volume_stages(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    volume_id: str,
    stages: Sequence[Mapping[str, Any]],
    now_ts: str,
    *,
    replace_all: bool = False,
    restore_reviews: bool = False,
) -> list[dict[str, Any]]:
    """保存一个或多个阶段故事线；当 replace_all=True 时按传入顺序整体替换该卷阶段列表。"""
    ensure_outline_schema(conn)
    vid = str(volume_id or "").strip()
    if not vid:
        raise ValueError("缺少分卷编号 volume_id")
    if not isinstance(stages, (list, tuple)) or len(stages) > 50:
        raise ValueError("阶段列表格式无效或超出上限（最多 50 个阶段）")

    normalized: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, raw in enumerate(stages, start=1):
        if not isinstance(raw, Mapping) or not raw:
            raise ValueError(f"第 {idx} 个阶段内容无效，请核对后重新保存")
        sid = str(raw.get("id") or "").strip() or f"stg_{uuid.uuid4().hex[:12]}"
        if len(sid) > 80 or sid in seen_ids:
            raise ValueError("阶段编号过长或重复，请核对后重新保存")
        seen_ids.add(sid)
        owner = conn.execute(
            "SELECT * FROM app_studio_volume_stage WHERE id = ?",
            (sid,),
        ).fetchone()
        if owner is not None and (
            str(owner["project_id"]) != project_id
            or str(owner["branch_id"]) != branch_id
            or str(owner["volume_id"]) != vid
        ):
            sid = f"stg_{uuid.uuid4().hex[:12]}"
        start_ch = _outline_number(raw.get("start_chapter"), (idx - 1) * 10 + 1, "起始章号")
        end_ch = max(start_ch, _outline_number(raw.get("end_chapter"), start_ch + 9, "结束章号"))
        stage_index = _outline_number(raw.get("stage_index"), idx, "阶段序号")
        if end_ch >= 2**63:
            raise ValueError("结束章号超出范围")
        name = str(raw.get("stage_name") or raw.get("stage") or f"阶段 {stage_index}").strip()[:160]
        pacing_role = str(raw.get("pacing_role") or "").strip()[:120]
        analysis = str(raw.get("analysis_thinking") or raw.get("analysis") or "").strip()[:4000]
        overview = str(raw.get("overview") or raw.get("goal") or "").strip()[:6000]
        snapshot = _clean_str_list(raw.get("target_entity_snapshot"), max_items=20, max_len=240)
        # 普通保存不能把别卷或模板里的审稿带到新阶段。只有整份撤销快照可恢复旧意见。
        review_gate = str(raw.get("review_gate") or "").strip()[:24] if restore_reviews else ""
        review_md = str(raw.get("review_markdown") or "").strip()[:12000] if restore_reviews else ""
        normalized.append(
            {
                "id": sid,
                "volume_id": vid,
                "stage_index": stage_index,
                "stage_name": name,
                "start_chapter": start_ch,
                "end_chapter": end_ch,
                "pacing_role": pacing_role,
                "analysis_thinking": analysis,
                "overview": overview,
                "target_entity_snapshot": snapshot,
                "review_gate": review_gate,
                "review_markdown": review_md,
                "updated_at": now_ts,
            }
        )

        if owner is not None and sid == owner["id"]:
            # 审稿只对应当时的阶段内容。保留上次意见，普通保存不能恢复旧的通过状态。
            previous = _serialize_stage_row(owner)
            current = normalized[-1]
            fields = ("stage_index", "stage_name", "start_chapter", "end_chapter",
                      "pacing_role", "analysis_thinking", "overview", "target_entity_snapshot")
            current["review_gate"] = previous["review_gate"]
            current["review_markdown"] = previous["review_markdown"]
            if (previous["review_gate"] or previous["review_markdown"]) and any(
                current[k] != previous[k] for k in fields
            ):
                current["review_gate"] = "stale"

    before = _stage_neighbors(volume_stages(conn, project_id, branch_id, vid))
    if replace_all:
        keep_ids = {s["id"] for s in normalized}
        old_rows = conn.execute(
            "SELECT id FROM app_studio_volume_stage WHERE project_id = ? AND branch_id = ? AND volume_id = ?",
            (project_id, branch_id, vid),
        ).fetchall()
        for r in old_rows:
            if str(r["id"]) not in keep_ids:
                _remove_stage_and_links(conn, project_id, branch_id, r["id"])

    for s in normalized:
        conn.execute(
            """
            INSERT INTO app_studio_volume_stage(
                id, project_id, branch_id, volume_id, stage_index, stage_name,
                start_chapter, end_chapter, pacing_role, analysis_thinking, overview,
                target_entity_snapshot_json, review_gate, review_markdown, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                stage_index = excluded.stage_index,
                stage_name = excluded.stage_name,
                start_chapter = excluded.start_chapter,
                end_chapter = excluded.end_chapter,
                pacing_role = excluded.pacing_role,
                analysis_thinking = excluded.analysis_thinking,
                overview = excluded.overview,
                target_entity_snapshot_json = excluded.target_entity_snapshot_json,
                review_gate = CASE WHEN excluded.review_gate != '' THEN excluded.review_gate ELSE app_studio_volume_stage.review_gate END,
                review_markdown = CASE WHEN excluded.review_markdown != '' THEN excluded.review_markdown ELSE app_studio_volume_stage.review_markdown END,
                updated_at = excluded.updated_at
            WHERE app_studio_volume_stage.project_id = excluded.project_id
              AND app_studio_volume_stage.branch_id = excluded.branch_id
              AND app_studio_volume_stage.volume_id = excluded.volume_id
            """,
            (
                s["id"],
                project_id,
                branch_id,
                vid,
                s["stage_index"],
                s["stage_name"],
                s["start_chapter"],
                s["end_chapter"],
                s["pacing_role"],
                s["analysis_thinking"],
                s["overview"],
                json.dumps(s["target_entity_snapshot"], ensure_ascii=False),
                s["review_gate"],
                s["review_markdown"],
                now_ts,
            ),
        )

    return _recheck_stage_neighbors(conn, project_id, branch_id, vid, before)


def delete_volume_stage(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    stage_id: str,
) -> bool:
    ensure_outline_schema(conn)
    sid = str(stage_id or "").strip()
    if not sid:
        return False
    row = conn.execute(
        "SELECT volume_id FROM app_studio_volume_stage WHERE id=? AND project_id=? AND branch_id=?",
        (sid, project_id, branch_id),
    ).fetchone()
    if row is None:
        return False
    vid = row["volume_id"]
    before = _stage_neighbors(volume_stages(conn, project_id, branch_id, vid))
    deleted = _remove_stage_and_links(conn, project_id, branch_id, sid)
    if deleted:
        _recheck_stage_neighbors(conn, project_id, branch_id, vid, before)
    return deleted


def _remove_stage_and_links(conn: sqlite3.Connection, project_id: str, branch_id: str, sid: str) -> bool:
    cur = conn.execute(
        "DELETE FROM app_studio_volume_stage WHERE id = ? AND project_id = ? AND branch_id = ?",
        (sid, project_id, branch_id),
    )
    conn.execute(
        "UPDATE app_studio_chapter_plan_ext SET stage_id = '' WHERE project_id = ? AND branch_id = ? AND stage_id = ?",
        (project_id, branch_id, sid),
    )
    return cur.rowcount > 0


def chapter_stage_available(
    conn: sqlite3.Connection, project_id: str, branch_id: str, item: Mapping[str, Any],
) -> bool:
    """编辑页显式选中的阶段须仍在原卷。撤销旧操作、导入历史书稿不经过此入口。"""
    stage_id = str(item.get("stage_id") or "").strip()
    if not stage_id:
        return True
    ensure_outline_schema(conn)
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    volume_id = str(item.get("volume_id") or "").strip()
    if "volume_id" not in item:
        prior = conn.execute(
            "SELECT volume_id FROM app_studio_chapter_plan_ext WHERE project_id=? AND branch_id=? AND plan_id=?",
            (project_id, branch_id, str(item.get("plan_id") or "").strip()),
        ).fetchone()
        volume_id = prior[0] if prior else ""
    return bool(volume_id) and conn.execute(
        "SELECT 1 FROM app_studio_volume_stage WHERE project_id=? AND branch_id=? AND volume_id=? AND id=?",
        (project_id, branch_id, volume_id, stage_id),
    ).fetchone() is not None


def save_chapter_plan_exts(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    items: Sequence[Mapping[str, Any]],
    now_ts: str,
) -> list[dict[str, Any]]:
    ensure_outline_schema(conn)
    if not isinstance(items, (list, tuple)) or len(items) > 200:
        raise ValueError("章纲扩展列表格式无效或超出上限（最多 200 条）")
    saved: list[dict[str, Any]] = []
    for raw in items:
        if not isinstance(raw, Mapping):
            continue
        plan_id = str(raw.get("plan_id") or "").strip()
        if not plan_id:
            continue
        existing = conn.execute(
            "SELECT * FROM app_studio_chapter_plan_ext WHERE project_id = ? AND branch_id = ? AND plan_id = ?",
            (project_id, branch_id, plan_id),
        ).fetchone()
        base = _serialize_plan_ext_row(existing) if existing else {
            "plan_id": plan_id,
            "chapter_id": "",
            "volume_id": "",
            "stage_id": "",
            "featured_entities": [],
            "conflict_beat": "",
            "target_metrics": "",
        }
        if "chapter_id" in raw:
            base["chapter_id"] = str(raw.get("chapter_id") or "").strip()[:100]
        if "volume_id" in raw:
            base["volume_id"] = str(raw.get("volume_id") or "").strip()[:100]
        if "stage_id" in raw:
            base["stage_id"] = str(raw.get("stage_id") or "").strip()[:100]
        if "featured_entities" in raw:
            base["featured_entities"] = _clean_str_list(raw.get("featured_entities"), max_items=24, max_len=80)
        elif "featured_characters" in raw:
            base["featured_entities"] = _clean_str_list(raw.get("featured_characters"), max_items=24, max_len=80)
        if "conflict_beat" in raw:
            base["conflict_beat"] = str(raw.get("conflict_beat") or "").strip()[:1200]
        if "target_metrics" in raw:
            base["target_metrics"] = str(raw.get("target_metrics") or "").strip()[:600]

        conn.execute(
            """
            INSERT INTO app_studio_chapter_plan_ext(
                project_id, branch_id, plan_id, chapter_id, volume_id, stage_id,
                featured_entities_json, conflict_beat, target_metrics, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(project_id, branch_id, plan_id) DO UPDATE SET
                chapter_id = excluded.chapter_id,
                volume_id = excluded.volume_id,
                stage_id = excluded.stage_id,
                featured_entities_json = excluded.featured_entities_json,
                conflict_beat = excluded.conflict_beat,
                target_metrics = excluded.target_metrics,
                updated_at = excluded.updated_at
            """,
            (
                project_id,
                branch_id,
                plan_id,
                base["chapter_id"],
                base["volume_id"],
                base["stage_id"],
                json.dumps(base["featured_entities"], ensure_ascii=False),
                base["conflict_beat"],
                base["target_metrics"],
                now_ts,
            ),
        )
        base["updated_at"] = now_ts
        saved.append(base)
    return saved


def _extract_raw_stage_range(label: str, words_per_chapter: int = 3000) -> tuple[int, int] | None:
    """提取阶段标题中原始的「第X-Y章」或「X-Y万字」数值区间（尚未做跨卷全局偏移）。"""
    txt = str(label or "")
    m_ch = re.search(r"第?\s*(\d+)\s*[-~—至到]\s*(\d+)\s*章", txt)
    if m_ch:
        s, e = int(m_ch.group(1)), int(m_ch.group(2))
        if 1 <= s <= e:
            return s, e
    m_wan = re.search(r"(\d+(?:\.\d+)?)\s*[-~—至到]\s*(\d+(?:\.\d+)?)\s*万字?", txt)
    if m_wan:
        wpc = max(1000, int(words_per_chapter or 3000))
        start_wan = float(m_wan.group(1))
        raw_s = max(1, int(round(start_wan * 10000 / wpc)))
        # 首阶段如「1. 开局起势（1-3万字）」从第 1 章起步，不因 1 万字换算为 3/5 而吞掉第 1~4 章
        if raw_s > 1 and (start_wan <= 1.0 or any(k in txt for k in ("开局", "起势", "黄金三章"))):
            raw_s = 1
        raw_e = max(raw_s, int(round(float(m_wan.group(2)) * 10000 / wpc)))
        return raw_s, raw_e
    return None


def _parse_range_from_stage_label(
    label: str,
    default_start: int,
    default_span: int = 10,
    words_per_chapter: int = 3000,
    relative_base: int | None = None,
    force_relative_offset: int | None = None,
) -> tuple[int, int]:
    """精准解析阶段标题中的章节区间：强制区分「第X-Y章」与「X-Y万字」，避免把起点/晋江万字节点误当成章号或漏移后段。"""
    parsed = _extract_raw_stage_range(label, words_per_chapter=words_per_chapter)
    if parsed is not None:
        raw_s, raw_e = parsed
        if force_relative_offset is not None:
            s_adj = max(default_start, raw_s + force_relative_offset)
            e_adj = max(s_adj, raw_e + force_relative_offset)
            return s_adj, e_adj
        base_ref = relative_base if relative_base is not None else default_start
        if base_ref > 1 and raw_s < base_ref:
            offset = base_ref - 1
            s_adj = max(default_start, raw_s + offset)
            e_adj = max(s_adj, raw_e + offset)
            return s_adj, e_adj
        s_adj = max(default_start, raw_s)
        return s_adj, max(s_adj, raw_e)
    return default_start, default_start + max(1, default_span) - 1


def volume_start_chapter(vols: Sequence[Any], volume_id: str, meta: Mapping[str, Any]) -> int:
    """按全书章号计算卷首。空卷保留一个章位，阶段顺序不代表末章大小。"""
    cursor = 1
    for v in vols:
        if not isinstance(v, Mapping):
            continue
        vid = str(v.get("id") or "")
        if vid == volume_id:
            break
        planned = max(1, len(_optional_list(v.get("chapters"))))
        stages = meta["stages_by_volume"].get(vid) or []
        last = max((int(stage.get("end_chapter") or 0) for stage in stages), default=0)
        cursor = max(cursor + planned, last + 1)
    return cursor


def import_wizard_outline_ext(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    payload: Mapping[str, Any],
    now_ts: str,
    *,
    require_saved_volume: bool = False,
) -> dict[str, Any]:
    """承接开书四站立项 Step 3/4 产出的结构化卷目标、四幕 beats 与每章出场人物，不再拍扁丢失。"""
    ensure_outline_schema(conn)
    volume_id = str(payload.get("volume_id") or "").strip()
    if not volume_id:
        raise ValueError("缺少 volume_id")
    guide_in = payload.get("volume_guide")
    if guide_in is None:
        guide_in = {}
    if not isinstance(guide_in, Mapping):
        raise ValueError("分卷指南必须为对象")
    beats_raw = payload.get("beats")
    if beats_raw is None:
        beats_raw = []
    if (not isinstance(beats_raw, list) or len(beats_raw) > 50 or
            any(not isinstance(beat, Mapping) or not beat for beat in beats_raw)):
        raise ValueError("阶段内容无效，请核对后重新导入")
    chapter_exts_raw = payload.get("chapter_exts")
    if chapter_exts_raw is None:
        chapter_exts_raw = []
    if (not isinstance(chapter_exts_raw, list) or len(chapter_exts_raw) > 200 or
            any(not isinstance(ext, Mapping) or not str(ext.get("plan_id") or "").strip() for ext in chapter_exts_raw)):
        raise ValueError("章纲扩展列表或章纲编号无效，请核对后重新导入")
    wpc = _outline_number(payload.get("words_per_chapter"), 3000, "每章字数")
    vol_est_chs = _outline_number(payload.get("volume_expected_chapters"), 0, "预计章节数")

    # 兼容在持久化大纲前显式指定起点的内部导入。页面导入一定先保存目录。
    cursor = _outline_number(payload.get("volume_start_ordinal"), 0, "分卷起始章号")
    plan_offsets: dict[str, int] = {}
    if require_saved_volume or cursor <= 0:
        try:
            if not conn.in_transaction:
                conn.execute("BEGIN IMMEDIATE")
            bp_row = conn.execute(
                "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
                (project_id, branch_id),
            ).fetchone()
            bp_obj = json.loads(bp_row["payload_json"]) if bp_row else {}
            if not isinstance(bp_obj, Mapping):
                raise ValueError("大纲格式异常，未导入分卷，请核对后重试")
            volumes = _optional_list(bp_obj.get("volumes"))
            target = next((v for v in volumes if isinstance(v, Mapping) and v.get("id") == volume_id), None)
            if target is None:
                raise LookupError("分卷已不存在，未导入，请刷新目录后重试")
            if cursor <= 0:
                meta_now = read_outline_meta(conn, project_id, branch_id)
                cursor = volume_start_chapter(_optional_list(bp_obj.get("volumes")), volume_id, meta_now)
        except (sqlite3.Error, json.JSONDecodeError) as exc:
            raise RuntimeError("暂时无法核对分卷位置，未导入，请刷新后重试") from exc
        plans = {p.get("id"): p for p in _optional_list(target.get("chapters")) if isinstance(p, Mapping)}
        plan_offsets = {plan_id: i for i, plan_id in enumerate(plans) if isinstance(plan_id, str)}
        for ext in chapter_exts_raw:
            plan = plans.get(str(ext["plan_id"]).strip())
            if plan is None or (ext.get("chapter_id") and ext["chapter_id"] != plan.get("chapter_id")):
                raise ValueError("章纲已不属于此分卷或章节已变化，未导入，请重新核对")
            if ext.get("stage_id") and (beats_raw or not chapter_stage_available(
                conn, project_id, branch_id, {**ext, "volume_id": volume_id},
            )):
                raise ValueError("指定阶段已不在此分卷或将被替换，未导入，请重新核对")

    saved_guide = save_volume_guide(
        conn,
        project_id,
        branch_id,
        volume_id,
        {
            **guide_in,
            "stage_count_hint": max(1, min(100, len(beats_raw) or _outline_number(guide_in.get("stage_count_hint"), 4, "阶段数"))),
        },
        now_ts,
    )

    vol_start = cursor
    vol_offset = 0
    if vol_start > 1:
        for beat in beats_raw:
            if not isinstance(beat, Mapping):
                continue
            r_probe = _extract_raw_stage_range(
                str(beat.get("stage") or beat.get("stage_name") or ""),
                words_per_chapter=wpc,
            )
            if r_probe is not None:
                if 1 <= r_probe[0] < vol_start:
                    vol_offset = vol_start - 1
                break
    total_beats = max(1, len(beats_raw))
    dyn_span = max(10, round(vol_est_chs / total_beats)) if vol_est_chs > 0 else 10
    stages_to_save: list[dict[str, Any]] = []
    for idx, beat in enumerate(beats_raw, start=1):
        if not isinstance(beat, Mapping):
            continue
        raw_stage = str(beat.get("stage") or beat.get("stage_name") or f"阶段 {idx}").strip()
        goal = str(beat.get("goal") or beat.get("overview") or "").strip()
        start_ch, end_ch = _parse_range_from_stage_label(
            raw_stage, cursor, dyn_span, words_per_chapter=wpc, force_relative_offset=vol_offset
        )
        cursor = end_ch + 1
        if total_beats == 1:
            p_role = "全卷单幕·收束高潮"
        elif idx == 1:
            p_role = "开篇起势"
        elif idx >= total_beats:
            p_role = "卷末收束"
        elif idx * 2 <= total_beats:
            p_role = "阻力爬坡"
        else:
            p_role = "中段反转"
        stages_to_save.append(
            {
                "id": f"stg_{uuid.uuid4().hex[:12]}",
                "stage_index": idx,
                "stage_name": raw_stage,
                "start_chapter": start_ch,
                "end_chapter": end_ch,
                "pacing_role": p_role,
                "overview": goal,
                "analysis_thinking": str(beat.get("analysis_thinking") or "").strip(),
                "target_entity_snapshot": _clean_str_list(beat.get("target_entity_snapshot"), max_items=10),
            }
        )
    saved_stages = (
        save_volume_stages(conn, project_id, branch_id, volume_id, stages_to_save, now_ts, replace_all=True)
        if stages_to_save
        else []
    )

    # 首阶段可以晚于卷首。未指定章号时按已保存的章纲位置定位，兼容先导入后建目录的旧调用。
    ordinals = [_chapter_ordinal(ext) for ext in chapter_exts_raw]
    relative_chapter_ords = any(
        number is not None and number < vol_start for number in ordinals
    ) or (
        bool(plan_offsets)
        and any(number is not None for number in ordinals)
        and all(
            plan_offsets.get(str(ext["plan_id"]).strip()) == number - 1
            for ext, number in zip(chapter_exts_raw, ordinals, strict=True)
            if number is not None
        )
    )
    enriched_exts: list[dict[str, Any]] = []
    for idx, (ext, number) in enumerate(zip(chapter_exts_raw, ordinals, strict=True), start=1):
        if number is None:
            ord_i = vol_start + plan_offsets.get(str(ext["plan_id"]).strip(), idx - 1)
        else:
            ord_i = vol_start + number - 1 if relative_chapter_ords else number
        matched_stage = resolve_stage_for_ordinal(saved_stages, ord_i)
        if ext.get("stage_id") == "":
            stage_id = ""
        else:
            stage_id = str(ext.get("stage_id") or (matched_stage["id"] if matched_stage else ""))
        enriched_exts.append(
            {
                **dict(ext),
                "volume_id": volume_id,
                "stage_id": stage_id,
            }
        )
    saved_exts = save_chapter_plan_exts(conn, project_id, branch_id, enriched_exts, now_ts)
    return {
        "volume_guide": saved_guide,
        "stages": saved_stages,
        "chapter_exts": saved_exts,
    }


def resolve_stage_for_ordinal(stages: list[dict[str, Any]], ordinal: int) -> dict[str, Any] | None:
    # 只有唯一覆盖的章号可自动归属。空档、交叉和首尾范围外由作者明确指定。
    matches = [s for s in stages if int(s.get("start_chapter") or 1) <= ordinal <= int(s.get("end_chapter") or 1)]
    return matches[0] if len(matches) == 1 else None


def build_rolling_stage_context(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    volume_id: str,
    start_ordinal: int,
    bp_vol: Mapping[str, Any] | None = None,
    explicit_stage_id: str = "",
) -> tuple[str, dict[str, Any] | None, dict[str, Any] | None]:
    """为连载顺延章纲拼装「阶段配速 + 快照收束 + 卷级写作指南」，并回填节拍表以重新激活节拍强制对齐。"""
    ensure_outline_schema(conn)
    if not volume_id:
        return "", None, None
    meta = read_outline_meta(conn, project_id, branch_id)
    guide = meta["volume_guides"].get(volume_id)
    stages = meta["stages_by_volume"].get(volume_id) or []
    active_stage = None
    if explicit_stage_id:
        active_stage = next((s for s in stages if s["id"] == explicit_stage_id), None)
    if active_stage is None:
        active_stage = resolve_stage_for_ordinal(stages, start_ordinal)

    lines: list[str] = []
    if guide:
        if guide.get("main_target"):
            lines.append(f"【本卷主线目标】{guide['main_target']}")
        if guide.get("climax_goal"):
            lines.append(f"【本卷终极高潮】{guide['climax_goal']}")
        if guide.get("target_entity_snapshot"):
            lines.append("【本卷末必须收束的实体状态快照】" + "；".join(guide["target_entity_snapshot"]))
        if guide.get("compiled_guide_text"):
            lines.append("【本卷写作指南（严格遵从）】\n" + guide["compiled_guide_text"])
        if guide.get("rolling_recap_text"):
            lines.append("【本卷已写前情摘要】" + guide["rolling_recap_text"][:900])

    if active_stage:
        # 与阶段工作台一致。删除阶段后存储的排序号不一定连续。
        total_stages = len(stages)
        cur_idx = stages.index(active_stage) + 1
        prev_stage = stages[cur_idx - 2] if cur_idx > 1 else None
        pacing_guard = (
            "本阶段属于本卷前半程，严禁提前打穿卷末终极高潮或提前解决核心大 BOSS！"
            if cur_idx <= max(1, total_stages // 2)
            else "本阶段已进入本卷中后程，需逐步向本卷末状态快照与终极高潮收束！"
        )
        lines.append(
            f"【当前落位阶段（第 {cur_idx}/{total_stages} 阶段）】"
            f"{active_stage['stage_name']}（覆盖第 {active_stage['start_chapter']}–{active_stage['end_chapter']} 章"
            + (f"｜定位：{active_stage['pacing_role']}" if active_stage.get("pacing_role") else "")
            + "）"
        )
        if active_stage.get("overview"):
            lines.append(f"【本阶段核心剧情】{active_stage['overview']}")
        if active_stage.get("analysis_thinking"):
            lines.append(f"【作者阶段布局思考】{active_stage['analysis_thinking']}")
        if prev_stage and prev_stage.get("target_entity_snapshot"):
            lines.append("【上一阶段末状态基线】" + "；".join(prev_stage["target_entity_snapshot"]))
        if active_stage.get("target_entity_snapshot"):
            lines.append("【本阶段末收束状态目标】" + "；".join(active_stage["target_entity_snapshot"]))
        lines.append(f"【阶段配速死令】{pacing_guard}")

    synthesized_outline: dict[str, Any] | None = None
    if stages or guide:
        beats = [
            {
                "stage": f"{s['stage_name']}（第{s['start_chapter']}-{s['end_chapter']}章）",
                "goal": s.get("overview") or s.get("pacing_role") or "",
            }
            for s in stages
        ]
        synthesized_outline = {
            "volume": {
                "title": str((bp_vol or {}).get("title") or ""),
                "summary": str((bp_vol or {}).get("summary") or ""),
                "climax_goal": str((guide or {}).get("climax_goal") or ""),
                "beats": beats,
            }
        }
    return "\n".join(lines).strip(), synthesized_outline, active_stage


def build_chapter_anti_spoiler_and_guide(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    chapter_row: Mapping[str, Any] | None,
    all_chapters: list[Mapping[str, Any]],
    blueprint: Mapping[str, Any],
) -> dict[str, Any]:
    """为正文续写/润色组装非侵入式的「下章防剧透边界 + 当前阶段进度 + 单卷写作指南」。"""
    ensure_outline_schema(conn)
    if not isinstance(chapter_row, Mapping):
        return {}
    cid = str(chapter_row.get("id") or "")
    vol_id = str(chapter_row.get("volume_id") or "")
    plan_id = str(chapter_row.get("plan_id") or "")
    volumes = _optional_list(blueprint.get("volumes"))
    vol_obj = next((v for v in volumes if isinstance(v, Mapping) and str(v.get("id") or "") == vol_id), None)
    if vol_obj is None and volumes:
        # 按 plan_id 或 chapter_id 反查所在卷
        for v in volumes:
            if not isinstance(v, Mapping):
                continue
            for pc in _optional_list(v.get("chapters")):
                if isinstance(pc, Mapping) and (
                    (plan_id and str(pc.get("id") or "") == plan_id)
                    or (cid and str(pc.get("chapter_id") or "") == cid)
                ):
                    vol_obj = v
                    vol_id = str(v.get("id") or "")
                    break
            if vol_obj is not None:
                break

    cur_ordinal = 0
    for idx, ch in enumerate(all_chapters, start=1):
        if str(ch.get("id") or "") == cid:
            cur_ordinal = idx
            break
    if vol_obj is None and volumes and cur_ordinal > 0:
        # 兜底：优先按已保存阶段范围定位所在卷，否则按累计章节序号定位
        meta_loc = read_outline_meta(conn, project_id, branch_id)
        for v in volumes:
            if not isinstance(v, Mapping):
                continue
            vid_loc = str(v.get("id") or "")
            st_list_loc = meta_loc["stages_by_volume"].get(vid_loc) or []
            if st_list_loc and int(st_list_loc[0].get("start_chapter") or 0) <= cur_ordinal <= int(st_list_loc[-1].get("end_chapter") or 0):
                vol_obj = v
                vol_id = vid_loc
                break
        if vol_obj is None:
            acc = 0
            for v in volumes:
                if not isinstance(v, Mapping):
                    continue
                v_len = max(1, len(_optional_list(v.get("chapters"))))
                if cur_ordinal <= acc + v_len:
                    vol_obj = v
                    vol_id = str(v.get("id") or "")
                    break
                acc += v_len
        if vol_obj is None and volumes and isinstance(volumes[-1], Mapping):
            vol_obj = volumes[-1]
            vol_id = str(vol_obj.get("id") or "")

    out: dict[str, Any] = {}

    # 1. 下一章大纲防剧透红线（支持卷内下一章与本卷末章跨卷衔接下一卷第 1 章）
    next_boundary: dict[str, str] | None = None
    if isinstance(vol_obj, Mapping):
        planned_list = [pc for pc in _optional_list(vol_obj.get("chapters")) if isinstance(pc, Mapping)]
        cur_p_idx = -1
        for i, pc in enumerate(planned_list):
            if (plan_id and str(pc.get("id") or "") == plan_id) or (cid and str(pc.get("chapter_id") or "") == cid):
                cur_p_idx = i
                break
        if cur_p_idx < 0:
            # A title is not unique. Look it up only after checking every explicit link.
            title = str(chapter_row.get("title") or "").strip()
            matching = [i for i, pc in enumerate(planned_list) if title and str(pc.get("title") or "").strip() == title]
            if len(matching) == 1:
                cur_p_idx = matching[0]
        if 0 <= cur_p_idx < len(planned_list) - 1:
            nxt = planned_list[cur_p_idx + 1]
            if str(nxt.get("title") or "").strip() or str(nxt.get("goal") or "").strip():
                next_boundary = {
                    "title": str(nxt.get("title") or "").strip()[:140],
                    "goal": str(nxt.get("goal") or "").strip()[:500],
                    "hook": str(nxt.get("hook") or "").strip()[:240],
                }
        elif planned_list and cur_p_idx == len(planned_list) - 1 and volumes:
            vol_idx = next((vi for vi, vv in enumerate(volumes) if isinstance(vv, Mapping) and str(vv.get("id") or "") == vol_id), -1)
            if 0 <= vol_idx < len(volumes) - 1 and isinstance(volumes[vol_idx + 1], Mapping):
                nxt_vol_chs = [pc for pc in _optional_list(volumes[vol_idx + 1].get("chapters")) if isinstance(pc, Mapping)]
                if nxt_vol_chs:
                    nxt = nxt_vol_chs[0]
                    if str(nxt.get("title") or "").strip() or str(nxt.get("goal") or "").strip():
                        next_boundary = {
                            "title": str(nxt.get("title") or "").strip()[:140],
                            "goal": str(nxt.get("goal") or "").strip()[:500],
                            "hook": str(nxt.get("hook") or "").strip()[:240],
                        }
    if next_boundary is None and 0 < cur_ordinal < len(all_chapters):
        nxt_ch = all_chapters[cur_ordinal]
        if str(nxt_ch.get("chapter_goal") or "").strip():
            next_boundary = {
                "title": str(nxt_ch.get("title") or "").strip()[:140],
                "goal": str(nxt_ch.get("chapter_goal") or "").strip()[:500],
                "hook": str(nxt_ch.get("hook") or "").strip()[:240],
            }
    if next_boundary:
        out["next_chapter_boundary"] = {
            **next_boundary,
            "epistemic_mode": "anti_spoiler_boundary",
            "rule": "仅作负向防剧透红线：本章严禁提前写穿下一章剧情、突破或相遇节点；大纲边界优先级高于凑字数。",
        }

    # 2. 单卷写作指南 + 当前阶段进度（仅在用户已保存卷指南或阶段时注入）
    if vol_id:
        meta = read_outline_meta(conn, project_id, branch_id)
        guide = meta["volume_guides"].get(vol_id)
        stages = meta["stages_by_volume"].get(vol_id) or []
        if guide:
            compiled = str(guide.get("compiled_guide_text") or "").strip()
            if compiled:
                out["volume_writing_guide"] = compiled[:1300]
            if guide.get("main_target") or guide.get("climax_goal") or guide.get("target_entity_snapshot"):
                out["volume_target_anchor"] = {
                    "main_target": str(guide.get("main_target") or "")[:400],
                    "climax_goal": str(guide.get("climax_goal") or "")[:300],
                    "target_entity_snapshot": (guide.get("target_entity_snapshot") or [])[:8],
                }
        if stages:
            # 优先查 plan_ext 显式绑定 stage_id，否则按章节序号定位
            ext = meta["chapter_plan_exts"].get(plan_id) if plan_id else None
            st = None
            if ext and ext.get("stage_id"):
                st = next((item for item in stages if item["id"] == ext["stage_id"]), None)
            if st is None and cur_ordinal > 0:
                st = resolve_stage_for_ordinal(stages, cur_ordinal)
            if st is None and cur_ordinal > 0 and "volume_target_anchor" in out:
                # 无法归属时，调用方会把缺省阶段视作卷末。只提供不会提前泄露的主线。
                out["volume_target_anchor"] = {"main_target": out["volume_target_anchor"]["main_target"]}
            if st:
                st_idx = stages.index(st) + 1
                tot_st = len(stages)
                out["current_stage_guidance"] = {
                    "stage_index": st_idx,
                    "total_stages": tot_st,
                    "is_final_stage": bool(tot_st <= 1 or st_idx >= tot_st),
                    "stage_name": st["stage_name"],
                    "chapter_range": [st["start_chapter"], st["end_chapter"]],
                    "pacing_role": st["pacing_role"],
                    "overview": st["overview"][:600],
                    "target_entity_snapshot": (st.get("target_entity_snapshot") or [])[:6],
                }
    return out


def build_chapter_outline_quickview(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    chapter_id: str,
    service: Any,
) -> dict[str, Any]:
    """返回写正文右侧「本章依据」顶部的大纲速查聚合数据（章纲 → 阶段 → 分卷主线与指南 → 下章防剧透红线）。"""
    if (project_id, branch_id) != (service.project_id(), service.branch_id()):
        raise ValueError("当前作品或分支与所查章节不一致")
    ensure_outline_schema(conn)
    chapters = service.chapter_rows(conn)
    ch = next((item for item in chapters if str(item.get("id") or "") == str(chapter_id or "")), None)
    bp = service.workspace.blueprint_row(conn, project_id, branch_id).get("blueprint") or {}
    if ch is None:
        return {"ok": True, "chapter": None, "quickview": {}}
    qv = build_chapter_anti_spoiler_and_guide(conn, project_id, branch_id, ch, chapters, bp)
    vol_id = str(ch.get("volume_id") or "")
    plan_id = str(ch.get("plan_id") or "")
    volumes = _optional_list(bp.get("volumes"))
    vol_obj = next((v for v in volumes if isinstance(v, Mapping) and str(v.get("id") or "") == vol_id), None)
    planned = None
    if isinstance(vol_obj, Mapping):
        for pc in _optional_list(vol_obj.get("chapters")):
            if isinstance(pc, Mapping) and (
                (plan_id and str(pc.get("id") or "") == plan_id)
                or str(pc.get("chapter_id") or "") == str(ch.get("id") or "")
            ):
                planned = pc
                break
    return {
        "ok": True,
        "chapter": {
            "id": ch["id"],
            "title": ch.get("title") or "",
            "goal": ch.get("chapter_goal") or (planned.get("goal") if planned else "") or "",
            "hook": ch.get("hook") or (planned.get("hook") if planned else "") or "",
            "pov": ch.get("pov") or (planned.get("pov") if planned else "") or "",
            "volume_id": vol_id,
            "volume_title": (vol_obj.get("title") if vol_obj else "") or ch.get("volume_title") or "",
            "plan_id": (planned.get("id") if planned else "") or plan_id,
        },
        "quickview": qv,
    }


def materialize_single_chapter_plan(
    conn: sqlite3.Connection,
    service: Any,
    project_id: str,
    branch_id: str,
    volume_id: str,
    plan_id: str,
) -> dict[str, Any]:
    """从章纲工作台一键将单条章纲物化为正文章节（自动绑定 volume_id、plan_id、目标与分场），幂等防重复。"""
    if (project_id, branch_id) != (service.project_id(), service.branch_id()):
        raise ValueError("当前作品或分支与所选章纲不一致")
    if not volume_id or not plan_id:
        raise ValueError("请选择分卷和章纲")
    ensure_outline_schema(conn)
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    bp_row = service.workspace.blueprint_row(conn, project_id, branch_id)
    bp = bp_row.get("blueprint") or {}
    volumes = _optional_list(bp.get("volumes"))
    vol = next((v for v in volumes if isinstance(v, Mapping) and str(v.get("id") or "") == volume_id), None)
    if vol is None:
        raise ValueError("未找到对应的分卷，请刷新大纲后重试")
    planned = next((c for c in _optional_list(vol.get("chapters"))
                    if isinstance(c, dict) and str(c.get("id") or "") == plan_id), None)
    if planned is None:
        raise ValueError("未找到对应的章纲条目，请先保存章纲")

    existing_chapters = service.chapter_rows(conn)
    linked = None
    if planned.get("chapter_id"):
        linked = next((c for c in existing_chapters if c["id"] == planned["chapter_id"]), None)
    if linked is None:
        linked = next((c for c in existing_chapters if c.get("plan_id") == plan_id), None)
    if linked is not None:
        version = conn.execute("SELECT version FROM app_state_version WHERE project_id = ?", (project_id,)).fetchone()
        return {
            "ok": True,
            "already_exists": True,
            "chapter": linked,
            "chapters": existing_chapters,
            "version": int(version["version"]) if version else 0,
            "blueprint": bp,
            "blueprint_version": bp_row["version"],
        }

    ts = service.now()
    next_ord = len(existing_chapters) + 1
    title = str(planned.get("title") or f"第 {next_ord} 章").strip()[:500]
    goal = str(planned.get("goal") or "").strip()[:5000]
    pov = str(planned.get("pov") or "").strip()[:500]
    hook = str(planned.get("hook") or "").strip()[:5000]
    scenes = planned.get("scenes")
    if scenes is None:
        scenes = []
    if not isinstance(scenes, list) or any(not isinstance(item, Mapping) for item in scenes):
        raise ValueError("分场结构无效，请检查章纲后重试")
    scene_plan_txt = "\n".join(
        f"{i + 1}. {str(s.get('title') or '').strip()}：{str(s.get('goal') or '').strip()}"
        for i, s in enumerate(scenes)
    )[:5000]

    new_cid = service.create_chapter(
        conn,
        {
            "title": title,
            "body": "",
            "status": "草稿",
            "chapter_goal": goal,
            "scene_plan": scene_plan_txt,
            "pov": pov,
            "hook": hook,
        },
        event_type="chapter.created",
    )
    conn.execute(
        """
        INSERT INTO app_chapter_structure(chapter_id, project_id, branch_id, volume_id, plan_id, scenes_json, updated_at)
        VALUES(?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chapter_id) DO UPDATE SET
            volume_id = excluded.volume_id,
            plan_id = excluded.plan_id,
            scenes_json = excluded.scenes_json,
            updated_at = excluded.updated_at
        """,
        (new_cid, project_id, branch_id, volume_id, plan_id, json.dumps(scenes, ensure_ascii=False), ts),
    )
    planned["chapter_id"] = new_cid
    bp_ver = int(bp_row.get("version") or 0) + 1
    conn.execute(
        """
        INSERT INTO app_blueprint(project_id, branch_id, version, payload_json, updated_at)
        VALUES(?, ?, ?, ?, ?)
        ON CONFLICT(project_id, branch_id) DO UPDATE SET
            version = excluded.version,
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at
        """,
        (project_id, branch_id, bp_ver, json.dumps(bp, ensure_ascii=False), ts),
    )
    conn.execute(
        "UPDATE app_studio_chapter_plan_ext SET chapter_id = ?, updated_at = ? "
        "WHERE project_id = ? AND branch_id = ? AND plan_id = ?",
        (new_cid, ts, project_id, branch_id, plan_id),
    )
    ver_row = conn.execute("SELECT version FROM app_state_version WHERE project_id = ?", (project_id,)).fetchone()
    latest_ver = int(ver_row["version"]) if ver_row else 0
    chapters_now = service.chapter_rows(conn)
    created_ch = next((c for c in chapters_now if c["id"] == new_cid), None)
    return {
        "ok": True,
        "already_exists": False,
        "chapter": created_ch,
        "chapters": chapters_now,
        "version": latest_ver,
        "blueprint": bp,
        "blueprint_version": bp_ver,
    }


def _offline_generate_volume_guide(
    vol_title: str,
    vol_summary: str,
    project_title: str,
    genre: str,
    stage_count: int,
) -> dict[str, Any]:
    clean_sum = str(vol_summary or "").strip()
    snippet = clean_sum.splitlines()[0][:140] if clean_sum else f"围绕《{vol_title}》推进主角阶段突破与强敌博弈"
    result = {
        "main_target": snippet,
        "branch_lines": [
            {"name": "身份与底牌暗线", "overview": "主角在隐藏真实底牌的同时借势布局，逐步撬动对手防线。"},
            {"name": "核心配角羁绊线", "overview": "与关键同伴或对手在利益与立场碰撞中建立深度张力。"},
        ],
        "climax_goal": f"在《{vol_title}》尾声正面击破本卷核心压迫，拿到下一阶段入场筹码并抛出更大悬念。",
        "target_entity_snapshot": [
            "主角实力/地位：完成本卷关键门槛突破并握有可验证底牌",
            "核心资源/势力：站稳当前舞台并改变与主要对手的强弱对比",
        ],
        "stage_count_hint": max(2, min(50, stage_count)),
        "common_sense": [
            f"本卷核心舞台遵循《{project_title or '本书'}》既有世界规则与力量代价",
            "势力阶层与礼法称呼前后统一，不无故改口",
        ],
        "cognitive_taboos": [
            "土著角色严禁脱口而出超出时代背景的现代网络热词或概念",
            "未在本章出场的隐藏人物严禁突然隔空知晓主角秘密",
        ],
        "core_conflict": f"主角与本卷核心压迫势力围绕「{vol_title}」关键资源/生存主动权展开递进式博弈。",
        "emotional_rhythm": "前半卷蓄势设阻与小爽点兑现并行，中段强反转，卷末集中释放大高潮并留跨卷悬念。",
        "volume_rules": [
            "每章开篇 150 字内直接切入动作冲突或反常异响，不做慢热环境铺垫",
            "主角每次实力或资源增长必须写出具体可量化依据与代价",
            "配角对话必须带各自立场与潜台词，拒绝充当纯解释工具人",
        ],
        "negative_style_bans": [
            "严禁使用“不由得/仿佛/空气瞬间凝固/嘴角勾起一抹弧度”等机械 AI 套话",
            "严禁在章节结尾写“这一夜平安无事/一切才刚刚开始”式泄气总结",
        ],
    }
    result["compiled_guide_text"] = compile_volume_guide_text(result)
    return result


def _offline_generate_volume_stages(
    vol_title: str,
    vol_summary: str,
    stage_count: int,
    start_chapter: int,
    chapters_per_stage: int,
    climax_goal: str,
) -> list[dict[str, Any]]:
    cnt = max(1, min(50, stage_count))
    span = max(1, min(500, chapters_per_stage))
    templates = [
        ("起势破局", "开篇起势", "压低前期铺垫，立刻引爆本卷第一轮即时危机，让主角亮出核心应对手段并拿到第一笔筹码，绝不提前打穿卷末 BOSS。"),
        ("借势爬坡", "阻力爬坡", "对手察觉异样并加码反扑，主角在规则缝隙中周旋反制，实力与人脉小幅量化提升，本阶段主线推进控制在 40%-50%。"),
        ("中点反转", "中段反转", "原有计划遭遇突发变故或阵营背叛，旧局势被彻底掀翻，主角被迫改变打法，引出本卷真正幕后推手。"),
        ("蓄力反攻", "高潮前夜", "主角整合前期伏笔与盟友，设局反咬强敌，夺回主动权并将双方冲突推向正面总决战临界点。"),
        ("终局收束", "卷末收束", f"正面兑现本卷终极高潮（{climax_goal or '彻底打破本卷核心压迫'}），完成卷末状态快照收束，并顺势揭开下一卷更大舞台。"),
    ]
    out: list[dict[str, Any]] = []
    cur = max(1, start_chapter)
    for i in range(cnt):
        if i == cnt - 1:
            t_name, role, desc = templates[-1]
        else:
            t_name, role, desc = templates[min(i, len(templates) - 2)]
        end_ch = cur + span - 1
        out.append(
            {
                "id": f"stg_{uuid.uuid4().hex[:10]}",
                "stage_index": i + 1,
                "stage_name": f"阶段 {i + 1} · {t_name}",
                "start_chapter": cur,
                "end_chapter": end_ch,
                "pacing_role": role,
                "analysis_thinking": f"【作者思考】第 {i + 1}/{cnt} 阶段聚焦「{role}」，承接《{vol_title}》主线（{str(vol_summary or '')[:60]}），严格控制节奏不写穿，段尾必须卡在危机升级或筹码易手的硬钩子上。",
                "overview": desc,
                "target_entity_snapshot": [
                    f"第 {end_ch} 章末主角状态：完成本阶段核心突破/筹码积累并进入下一阶段起点"
                ],
            }
        )
        cur = end_ch + 1
    return out


def _read_outline_book_context(conn: sqlite3.Connection, pid: str, bid: str) -> str:
    """只读聚合本书立项宪章、核心设定卡、当前活跃人物状态与未回收伏笔，终结卷纲/阶段/审稿盲飞。"""
    parts: list[str] = []
    try:
        crow = conn.execute(
            "SELECT properties_json FROM app_studio_wiki_note "
            "WHERE project_id = ? AND branch_id = ? AND slug IN ('__charter__', '__conception_charter__') "
            "ORDER BY CASE WHEN slug = '__charter__' THEN 0 ELSE 1 END, rowid DESC LIMIT 1",
            (pid, bid),
        ).fetchone()
        if crow and crow["properties_json"]:
            ch = json.loads(crow["properties_json"])
            if isinstance(ch, Mapping) and (ch.get("is_conception_charter") or ch.get("genre") or ch.get("golden_finger")):
                ch_line = (
                    f"【立项红线宪章】{ch.get('channel_label') or ''} × {ch.get('platform_label') or ''} · {ch.get('genre') or ''}"
                    + (f"（{' + '.join(ch.get('tropes') or [])}）" if ch.get("tropes") else "")
                )
                if ch.get("golden_finger_name") or ch.get("golden_finger"):
                    ch_line += f"｜金手指：{ch.get('golden_finger_name') or ''} {str(ch.get('golden_finger') or '')[:140]}"
                if ch.get("narrative_iron_rules"):
                    ch_line += f"｜叙事铁律：{str(ch.get('narrative_iron_rules'))[:180]}"
                if ch.get("forbidden_tropes"):
                    ch_line += f"｜严禁串频：{'、'.join(str(x) for x in (ch.get('forbidden_tropes') or [])[:10])}"
                parts.append(ch_line)
    except Exception:
        pass
    try:
        ents = conn.execute(
            "SELECT e.kind, e.canonical_name, COALESCE(m.description, '') AS description "
            "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
            "WHERE e.project_id = ? AND e.status != 'archived' ORDER BY e.rowid ASC LIMIT 18",
            (pid,),
        ).fetchall()
        if ents:
            parts.append("【已确认核心设定卡】\n" + "\n".join(
                f"- [{r['kind']}] {r['canonical_name']}：{str(r['description'] or '')[:240]}" for r in ents
            ))
    except Exception:
        pass
    try:
        states = conn.execute(
            "SELECT e.canonical_name, cs.attribute, cs.value_json "
            "FROM character_state cs JOIN entity e ON e.id = cs.entity_id "
            "WHERE cs.project_id = ? AND cs.branch_id = ? AND (cs.valid_end IS NULL OR cs.valid_end = '') "
            "ORDER BY cs.rowid DESC LIMIT 12",
            (pid, bid),
        ).fetchall()
        if states:
            st_lines = []
            seen_s: set[tuple[str, str]] = set()
            for r in states:
                k = (str(r["canonical_name"]), str(r["attribute"]))
                if k in seen_s:
                    continue
                seen_s.add(k)
                try:
                    val = json.loads(r["value_json"])
                except Exception:
                    val = r["value_json"]
                st_lines.append(f"- {k[0]}·{k[1]}：{str(val)[:80]}")
            parts.append("【当前活跃人物状态】\n" + "\n".join(st_lines))
    except Exception:
        pass
    try:
        plots = conn.execute(
            "SELECT stage, text FROM app_plot_item "
            "WHERE project_id = ? AND branch_id = ? AND archived = 0 AND stage IN ('setup', 'develop') "
            "ORDER BY rowid DESC LIMIT 8",
            (pid, bid),
        ).fetchall()
        if plots:
            parts.append("【全书未回收伏笔】\n" + "\n".join(f"- [{r['stage']}] {str(r['text'] or '')[:100]}" for r in plots))
    except Exception:
        pass
    try:
        recaps = conn.execute(
            "SELECT dn.title, m.recap FROM document_node dn JOIN app_chapter_meta m ON m.chapter_id = dn.id "
            "WHERE dn.project_id = ? AND dn.branch_id = ? AND dn.kind = 'chapter' AND COALESCE(m.recap, '') != '' "
            "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id=dn.id) "
            "ORDER BY dn.ordinal DESC LIMIT 3",
            (pid, bid),
        ).fetchall()
        if recaps:
            parts.append("【前文最新进度】\n" + "\n".join(f"- 《{r['title']}》：{str(r['recap'] or '')[:120]}" for r in reversed(recaps)))
    except Exception:
        pass
    return "\n\n".join(parts)


def _check_outline_snapshot(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    volume_id: str,
    original: Mapping[str, Any],
    blueprint_version: int | None = None,
    *,
    stage_origin: tuple[Sequence[Any], int] | None = None,
) -> None:
    """Reacquire the write lock after generation and compare the actual reviewed data."""
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    if blueprint_version is not None:
        row = conn.execute(
            "SELECT version FROM app_blueprint WHERE project_id=? AND branch_id=?", (pid, bid)
        ).fetchone()
        if row is None or row[0] != blueprint_version:
            raise ValueError("生成期间全书大纲已变化，请刷新后重试")
    current = read_outline_meta(conn, pid, bid)
    for key in ("volume_guides", "stages_by_volume"):
        if current[key].get(volume_id) != original[key].get(volume_id):
            raise ValueError("生成期间分卷指南或阶段已变化，已保留新内容，请刷新后重试")
    if stage_origin is not None:
        if _volume_stage_links(current, volume_id) != _volume_stage_links(original, volume_id):
            raise ValueError("生成期间章纲的阶段关联已变化，已保留新内容，请刷新后重试")
        # 大纲版本已核对。前卷阶段可独立修改，须在同一写锁内按最新阶段复算卷首。
        vols, start_chapter = stage_origin
        if volume_start_chapter(vols, volume_id, current) != start_chapter:
            raise ValueError("生成期间前卷进度改变了本卷起始章号，已保留原有阶段，请刷新后重试")


def generate_volume_guide_with_llm(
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
    volume_id: str,
    user_hint: str = "",
    force_offline: bool = False,
) -> dict[str, Any]:
    ensure_outline_schema(conn)
    bp_row = service.workspace.blueprint_row(conn, pid, bid)
    bp = bp_row.get("blueprint") or {}
    vols = _optional_list(bp.get("volumes"))
    vol = next((v for v in vols if isinstance(v, Mapping) and str(v.get("id") or "") == volume_id), None)
    if not volume_id or vol is None:
        raise ValueError("该分卷不存在，请先保存大纲或刷新分卷列表")
    vol_title = str(vol.get("title") or "当前分卷")
    vol_summary = str(vol.get("summary") or "")
    proj_row = conn.execute(
        "SELECT p.name AS title, COALESCE(m.genre, '') AS genre FROM project p "
        "LEFT JOIN app_project_meta m ON m.project_id = p.id WHERE p.id = ?",
        (pid,),
    ).fetchone()
    project_title = str(proj_row["title"] if proj_row else "")
    genre = str(proj_row["genre"] if proj_row else bp.get("genre") or "")
    meta = read_outline_meta(conn, pid, bid)
    existing = meta["volume_guides"].get(volume_id) or {}
    stage_count = int(existing.get("stage_count_hint") or 4)
    fallback = _offline_generate_volume_guide(vol_title, vol_summary, project_title, genre, stage_count)

    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = _has_saved_db_model_settings(conn, pid)
    role_routing = read_role_routing(conn, pid, settings_payload)
    cfg = resolve_role_cfg(conn, pid, settings_payload, role_routing.get("editor_connection_id", ""), "outline", moyu_model_connections)
    use_ai = (not force_offline) and bool(cfg) and (not is_synthetic_cfg(cfg, has_saved_settings=has_saved_cfg))
    if not use_ai:
        for key in fallback:
            if key != "compiled_guide_text" and existing.get(key):
                fallback[key] = existing[key]
        fallback["compiled_guide_text"] = compile_volume_guide_text(fallback)
        saved = save_volume_guide(conn, pid, bid, volume_id, fallback, service.now())
        return {"ok": True, "source": "offline", "model_used": "", "volume_guide": saved}

    book_ctx = _read_outline_book_context(conn, pid, bid)
    needs_taboos = any(k in f"{genre} {bp.get('premise') or ''} {vol_summary}" for k in ("穿越", "历史", "架空", "古代", "诸天", "穿书", "民国", "年代"))
    taboo_rule = (
        "4. common_sense（≤3条本卷世界常识）、cognitive_taboos（≤3条土著绝对不知道的认知禁区，专治穿越/历史穿帮）；\n"
        if needs_taboos
        else "4. common_sense（≤3条本卷世界常识与规则边界）、cognitive_taboos（≤3条当前角色在信息差上绝不可提前知道的秘密，无则留空数组 []）；\n"
    )
    sys_prompt = (
        "你是资深百万字商业网文总策划。请严格结合下方已锁定宪章、核心设定卡与前文进度，为当前分卷输出一份高密度、防写崩、防穿帮的《结构化卷纲与单卷写作指南》JSON。\n"
        "严格要求：\n"
        "1. main_target 必须写清主角本卷主线目标及可量化数据变化；\n"
        "2. branch_lines 给 1~3 条支线（每条含 name 和 overview）；\n"
        "3. target_entity_snapshot 给 2~5 条卷末必须收束的实体精确状态快照（境界/实力/资产/势力归属）；\n"
        f"{taboo_rule}"
        "5. volume_rules（3~5条具体可执行动作抓手）、negative_style_bans（2~3条纯负向文风禁令，只写禁止做什么）；\n"
        "6. 【长篇控盘与网文语境铁律】当前分卷仅占全书一卷，严禁在单卷或 10 万字内把全书大结局写死，卷末须留出推开下一卷更大舞台的硬钩子；涉及「蓝星」（即现代地球/平行现代中国）及「熟悉的剧本」（国内经典电视剧、电影与武侠/仙侠/历史小说原著）时，必须直呼真实经典作品名并给出具体时间节点、原著人物/秘籍与量化数据，严禁自我审查模糊成虚构空壳；\n"
        "7. 仅输出合法 JSON 对象，字段名严格为：main_target, branch_lines, climax_goal, target_entity_snapshot, "
        "stage_count_hint, common_sense, cognitive_taboos, core_conflict, emotional_rhythm, volume_rules, negative_style_bans。"
    )
    all_vols_brief = "\n".join(
        f"  · {str(vv.get('title') or f'第{vi+1}卷')}{' [当前]' if str(vv.get('id') or '') == volume_id else ''}：{str(vv.get('summary') or '')[:140]}"
        for vi, vv in enumerate(vols[:12]) if isinstance(vv, Mapping)
    )
    master_outline_txt = str(bp.get("outline") or "").strip()[:1600]
    user_prompt = (
        f"作品：《{project_title}》（题材：{genre or '长篇网文'}）\n"
        f"全书核心梗概：{str(bp.get('premise') or '')[:800]}\n"
        + (f"全书总纲与分卷路线图：\n{master_outline_txt}\n" if master_outline_txt else "")
        + (f"全书已有分卷目录：\n{all_vols_brief}\n" if all_vols_brief else "")
        + f"全书创作约定：{str(bp.get('contract') or '')[:800]}\n"
        f"当前分卷：{vol_title}\n"
        f"当前卷摘要：{vol_summary[:1800]}\n"
        + (f"\n{book_ctx}\n" if book_ctx else "")
        + (f"\n作者本次补充要求：{user_hint[:600]}\n" if user_hint else "")
    )

    conn.commit()
    parsed, _raw = call_conception_llm(
        moyu_provider, cfg, sys_prompt, user_prompt,
        preferred_max_tokens=4096, temperature=0.55, idle_timeout=90, total_timeout=180,
        stage_label="volume_guide", task="outline", service=service, pid=pid, bid=bid,
    )
    if not isinstance(parsed, Mapping) or not any(
        parsed.get(k) for k in ("main_target", "branch_lines", "climax_goal", "target_entity_snapshot", "core_conflict", "volume_rules")
    ):
        raise ValueError("模型未返回有效的结构化卷指南 JSON，已中止写入（原有数据未被覆盖），请点重试")
    merged = {
        "main_target": str(existing.get("main_target") or ""),
        "branch_lines": existing.get("branch_lines") if isinstance(existing.get("branch_lines"), list) else [],
        "climax_goal": str(existing.get("climax_goal") or ""),
        "target_entity_snapshot": existing.get("target_entity_snapshot") if isinstance(existing.get("target_entity_snapshot"), list) else [],
        "rolling_recap_text": str(existing.get("rolling_recap_text") or ""),
        "stage_count_hint": int(existing.get("stage_count_hint") or fallback.get("stage_count_hint") or 4),
        "common_sense": existing.get("common_sense") if isinstance(existing.get("common_sense"), list) else [],
        "cognitive_taboos": _optional_list(existing.get("cognitive_taboos")),
        "core_conflict": str(existing.get("core_conflict") or ""),
        "emotional_rhythm": str(existing.get("emotional_rhythm") or ""),
        "volume_rules": existing.get("volume_rules") if isinstance(existing.get("volume_rules"), list) else [],
        "negative_style_bans": existing.get("negative_style_bans") if isinstance(existing.get("negative_style_bans"), list) else [],
    }
    for k in (
        "main_target", "branch_lines", "climax_goal", "target_entity_snapshot", "stage_count_hint",
        "common_sense", "cognitive_taboos", "core_conflict", "emotional_rhythm", "volume_rules", "negative_style_bans",
    ):
        if k in parsed and parsed[k] is not None:
            merged[k] = parsed[k]
    merged["compiled_guide_text"] = compile_volume_guide_text(merged)
    _check_outline_snapshot(conn, pid, bid, volume_id, meta, bp_row["version"])
    saved = save_volume_guide(conn, pid, bid, volume_id, merged, service.now())
    return {"ok": True, "source": "ai", "model_used": str(cfg.get("model") or ""), "volume_guide": saved}


def generate_volume_stages_with_llm(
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
    volume_id: str,
    stage_count: int = 4,
    chapters_per_stage: int = 10,
    user_hint: str = "",
    force_offline: bool = False,
) -> dict[str, Any]:
    ensure_outline_schema(conn)
    bp_row = service.workspace.blueprint_row(conn, pid, bid)
    bp = bp_row.get("blueprint") or {}
    vols = _optional_list(bp.get("volumes"))
    vol = next((v for v in vols if isinstance(v, Mapping) and str(v.get("id") or "") == volume_id), None)
    if not volume_id or vol is None:
        raise ValueError("该分卷不存在，请先保存大纲或刷新分卷列表")
    vol_title = str(vol.get("title") or "当前分卷")
    vol_summary = str(vol.get("summary") or "")
    meta = read_outline_meta(conn, pid, bid)
    guide = meta["volume_guides"].get(volume_id) or {}
    start_chapter = volume_start_chapter(vols, volume_id, meta)
    cnt = max(1, min(50, int(stage_count or guide.get("stage_count_hint") or 4)))
    span = max(1, min(500, int(chapters_per_stage or 10)))
    fallback = _offline_generate_volume_stages(
        vol_title, vol_summary, cnt, start_chapter, span, str(guide.get("climax_goal") or "")
    )

    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = _has_saved_db_model_settings(conn, pid)
    role_routing = read_role_routing(conn, pid, settings_payload)
    cfg = resolve_role_cfg(conn, pid, settings_payload, role_routing.get("editor_connection_id", ""), "outline", moyu_model_connections)
    use_ai = (not force_offline) and bool(cfg) and (not is_synthetic_cfg(cfg, has_saved_settings=has_saved_cfg))
    if not use_ai:
        _check_outline_snapshot(conn, pid, bid, volume_id, meta, bp_row["version"], stage_origin=(vols, start_chapter))
        saved = save_volume_stages(conn, pid, bid, volume_id, fallback, service.now(), replace_all=True)
        return {"ok": True, "source": "offline", "model_used": "", "stages": saved}

    sys_prompt = (
        "你是资深百万字网文架构师。请按「雪花阶段防崩法」将当前分卷拆分为连续的阶段故事线 JSON。\n"
        "硬性配速规则：\n"
        f"1. 一共拆为 {cnt} 个连续阶段，每阶段约 {span} 章，start_chapter 与 end_chapter 严格首尾连续无跳章、无重叠；\n"
        "2. 前半阶段严禁提前打穿卷末终极高潮；中段主线达成度控制在 50% 以内并设置强反转；最后一阶段才收束到本卷末实体状态快照；\n"
        "3. 每个阶段必须写作者第一人称 analysis_thinking（交代布局思路、爽点与阶段末钩子）和具体可量化 target_entity_snapshot；\n"
        "4. 本卷仅占全书一卷而非全书大结局，末阶段须留出迈向下一卷更高维舞台的硬钩子；涉及「蓝星」（现代地球）及国内经典影视/小说「熟悉剧本」世界时直呼原著真名并给足具体时间线与量化数据，严禁虚构空壳；\n"
        "5. 仅输出 JSON 对象：{\"stages\": [{\"stage_name\", \"start_chapter\", \"end_chapter\", \"pacing_role\", "
        "\"analysis_thinking\", \"overview\", \"target_entity_snapshot\": [\"...\"]}]}"
    )
    book_ctx_stg = _read_outline_book_context(conn, pid, bid)
    master_outline_stg = str(bp.get("outline") or "").strip()[:1600]
    all_vols_stg = "\n".join(
        f"  · {str(vv.get('title') or f'第{vi+1}卷')}{' [当前]' if str(vv.get('id') or '') == volume_id else ''}：{str(vv.get('summary') or '')[:120]}"
        for vi, vv in enumerate(vols[:12]) if isinstance(vv, Mapping)
    )
    user_prompt = (
        (f"全书核心梗概：{str(bp.get('premise') or '')[:600]}\n" if bp.get("premise") else "")
        + (f"全书总纲与分卷路线图：\n{master_outline_stg}\n" if master_outline_stg else "")
        + (f"全书分卷概览：\n{all_vols_stg}\n" if all_vols_stg else "")
        + f"当前分卷：{vol_title}（起始建议第 {start_chapter} 章）\n"
        f"卷摘要：{vol_summary[:1800]}\n"
        f"本卷主线目标：{str(guide.get('main_target') or '')[:600]}\n"
        f"本卷终极高潮：{str(guide.get('climax_goal') or '')[:500]}\n"
        f"本卷末状态快照：{json.dumps(guide.get('target_entity_snapshot') or [], ensure_ascii=False)}\n"
        f"本卷写作指南：{str(guide.get('compiled_guide_text') or '')[:1100]}\n"
        + (f"\n{book_ctx_stg}\n" if book_ctx_stg else "")
        + (f"\n作者本次要求：{user_hint[:600]}\n" if user_hint else "")
    )
    conn.commit()
    parsed, _raw = call_conception_llm(
        moyu_provider, cfg, sys_prompt, user_prompt,
        preferred_max_tokens=6144, temperature=0.6, idle_timeout=110, total_timeout=220,
        stage_label="volume_stages", task="outline", service=service, pid=pid, bid=bid,
    )
    raw_list = parsed.get("stages") if isinstance(parsed, Mapping) else None
    if (not isinstance(raw_list, list) or not 1 <= len(raw_list) <= 50 or
            any(not isinstance(item, Mapping) or not item for item in raw_list)):
        raise ValueError("模型未返回有效的阶段故事线 JSON（stages），已中止写入以保护原有数据，请重试")
    final_stages: list[dict[str, Any]] = []
    ai_offset = 0
    if start_chapter > 1:
        for item in raw_list:
            first_sc = _outline_number(item.get("start_chapter"), 0, "阶段起始章号")
            if first_sc:
                if first_sc < start_chapter:
                    ai_offset = start_chapter - 1
                break
    cursor = start_chapter
    for idx, item in enumerate(raw_list, start=1):
        # The cursor already includes the volume offset. Apply it once to model numbers.
        sc_raw = _outline_number(item.get("start_chapter"), cursor - ai_offset, "阶段起始章号")
        ec_raw = _outline_number(item.get("end_chapter"), sc_raw + span - 1, "阶段结束章号")
        sc = max(cursor, sc_raw + ai_offset)
        ec = max(sc, ec_raw + ai_offset)
        final_stages.append(
            {
                "id": f"stg_{uuid.uuid4().hex[:10]}",
                "stage_index": idx,
                "stage_name": str(item.get("stage_name") or f"阶段 {idx}").strip()[:160],
                "start_chapter": sc,
                "end_chapter": ec,
                "pacing_role": str(item.get("pacing_role") or "").strip()[:120],
                "analysis_thinking": str(item.get("analysis_thinking") or "").strip()[:4000],
                "overview": str(item.get("overview") or "").strip()[:6000],
                "target_entity_snapshot": _clean_str_list(item.get("target_entity_snapshot"), max_items=12),
            }
        )
        cursor = ec + 1
    _check_outline_snapshot(conn, pid, bid, volume_id, meta, bp_row["version"], stage_origin=(vols, start_chapter))
    saved = save_volume_stages(conn, pid, bid, volume_id, final_stages, service.now(), replace_all=True)
    # 只更新阶段数，保留手工整理的指南原文。
    save_volume_guide(conn, pid, bid, volume_id, {
        "stage_count_hint": len(saved), "compiled_guide_text": guide.get("compiled_guide_text"),
    }, service.now())
    return {"ok": True, "source": "ai", "model_used": str(cfg.get("model") or ""), "stages": saved}


def audit_volume_stage(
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
    stage_id: str,
    force_offline: bool = False,
) -> dict[str, Any]:
    """前置「阶段结构审稿」：在动笔写正文前查出节奏拖沓、目标空泛、快照断层与写穿风险。"""
    ensure_outline_schema(conn)
    row = conn.execute(
        "SELECT * FROM app_studio_volume_stage WHERE id = ? AND project_id = ? AND branch_id = ?",
        (stage_id, pid, bid),
    ).fetchone()
    if row is None:
        raise ValueError("未找到对应的阶段故事线")
    stage = _serialize_stage_row(row)
    meta = read_outline_meta(conn, pid, bid)
    guide = meta["volume_guides"].get(stage["volume_id"]) or {}
    siblings = meta["stages_by_volume"].get(stage["volume_id"]) or []

    # 先执行零成本确定性结构预检
    issues: list[str] = []
    span = stage["end_chapter"] - stage["start_chapter"] + 1
    if len(stage["overview"].strip()) < 40:
        issues.append("阶段剧情概述过短（不足 40 字），后续展开章纲容易注水跑偏。")
    if not stage["analysis_thinking"].strip():
        issues.append("缺少「作者布局思考」，建议补清本阶段爽点与段尾悬念钩子。")
    if not stage["target_entity_snapshot"]:
        issues.append("缺少「阶段末状态快照」，连载到后期容易出现战力/资源漂移。")
    if span > 30:
        issues.append(f"当前阶段跨度达 {span} 章（超过 30 章），建议拆分为两个更紧凑的中观阶段。")
    # 检查相邻阶段是否跳章或重叠
    range_issues: list[str] = []
    idx_in_list = next((i for i, s in enumerate(siblings) if s["id"] == stage["id"]), -1)
    if idx_in_list > 0:
        prev_end = siblings[idx_in_list - 1]["end_chapter"]
        if stage["start_chapter"] != prev_end + 1:
            range_issues.append(f"与上一阶段（止于第 {prev_end} 章）章节区间不连续，当前起点为第 {stage['start_chapter']} 章。")

    if 0 <= idx_in_list < len(siblings) - 1:
        next_start = siblings[idx_in_list + 1]["start_chapter"]
        if stage["end_chapter"] + 1 != next_start:
            range_issues.append(f"与下一阶段（始于第 {next_start} 章）章节区间不连续，当前终点为第 {stage['end_chapter']} 章。")

    issues.extend(range_issues)
    gate = "pass" if not issues else ("block" if len(issues) >= 3 else "revise")
    md_lines = [
        f"### 阶段结构体检结论：{'✅ 通过（可展开章纲）' if gate == 'pass' else ('⚠️ 建议微调' if gate == 'revise' else '🚫 建议先修结构再展开')}",
        f"- **覆盖区间**：第 {stage['start_chapter']}–{stage['end_chapter']} 章（共 {span} 章）",
        f"- **节奏定位**：{stage['pacing_role'] or '未标注'}",
    ]
    if issues:
        md_lines.append("\n#### 发现的结构隐患")
        for i, iss in enumerate(issues, start=1):
            md_lines.append(f"{i}. {iss}")
    else:
        md_lines.append("\n- 目标、区间连续性、作者布局思考与阶段末状态快照齐备，可直接展开本阶段章纲。")
    offline_md = "\n".join(md_lines)

    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = _has_saved_db_model_settings(conn, pid)
    role_routing = read_role_routing(conn, pid, settings_payload)
    cfg = resolve_role_cfg(conn, pid, settings_payload, role_routing.get("editor_connection_id", ""), "outline", moyu_model_connections)
    use_ai = (not force_offline) and bool(cfg) and (not is_synthetic_cfg(cfg, has_saved_settings=has_saved_cfg))

    final_gate = gate
    final_md = offline_md
    model_used = ""
    book_ctx_aud = ""
    if use_ai:
        sys_prompt = (
            "你是资深商业网文总编，请对当前「阶段故事线」做前置结构审稿（审改分离，不直接写正文）。\n"
            "重点查 6 项：① 阶段目标是否清晰可兑现；② 是否有空转注水风险；③ 是否提前写穿卷末高潮；"
            "④ 阶段跨度与配速是否合理；⑤ 阶段末实体快照是否可量化收束；⑥ 与下一阶段接口是否有硬钩子。\n"
            "仅输出 JSON：{\"quality_gate\": \"pass\"|\"revise\"|\"block\", \"review_markdown\": \"中文Markdown审稿意见\"}"
        )
        prev_stg = siblings[idx_in_list - 1] if idx_in_list > 0 else None
        next_stg = siblings[idx_in_list + 1] if 0 <= idx_in_list < len(siblings) - 1 else None
        adj_lines: list[str] = []
        if prev_stg:
            adj_lines.append(
                f"上一阶段《{prev_stg['stage_name']}》（第 {prev_stg['start_chapter']}-{prev_stg['end_chapter']} 章）："
                f"{str(prev_stg['overview'])[:260]}｜末态：{json.dumps(prev_stg.get('target_entity_snapshot') or [], ensure_ascii=False)[:180]}"
            )
        if next_stg:
            adj_lines.append(
                f"下一阶段《{next_stg['stage_name']}》（第 {next_stg['start_chapter']}-{next_stg['end_chapter']} 章）："
                f"{str(next_stg['overview'])[:260]}"
            )
        book_ctx_aud = _read_outline_book_context(conn, pid, bid)
        user_prompt = (
            f"当前阶段：第 {idx_in_list + 1}/{len(siblings)} 阶段《{stage['stage_name']}》（第 {stage['start_chapter']}-{stage['end_chapter']} 章）\n"
            f"定位：{stage['pacing_role']}\n"
            f"阶段概述：{stage['overview']}\n"
            f"作者思考：{stage['analysis_thinking']}\n"
            f"阶段末快照：{json.dumps(stage['target_entity_snapshot'], ensure_ascii=False)}\n"
            f"所属分卷主线：{guide.get('main_target', '')}\n"
            f"所属分卷高潮：{guide.get('climax_goal', '')}\n"
            + ("【相邻阶段接口（必查衔接与防写穿）】\n" + "\n".join(adj_lines) + "\n" if adj_lines else "")
            + (f"\n{book_ctx_aud}\n" if book_ctx_aud else "")
            + f"本机规则初检提示：{'；'.join(issues) if issues else '无硬伤'}\n"
        )
        conn.commit()
        parsed, _raw = call_conception_llm(
            moyu_provider, cfg, sys_prompt, user_prompt,
            preferred_max_tokens=2048, temperature=0.35, idle_timeout=80, total_timeout=150,
            stage_label="stage_audit", task="check", service=service, pid=pid, bid=bid,
        )
        if isinstance(parsed, Mapping) and str(parsed.get("review_markdown") or "").strip():
            g_in = str(parsed.get("quality_gate") or "").strip().lower()
            if g_in in {"pass", "revise", "block"}:
                final_gate = g_in
            final_md = str(parsed["review_markdown"]).strip()[:12000]
            if range_issues:
                # 章号可直接核实，模型的文学评价不能抵消空档或重叠。两边的意见都保留。
                final_gate = "block" if "block" in (gate, final_gate) else "revise"
                local = "### 本机结构检查\n" + "\n".join(f"- {issue}" for issue in issues)
                combined = f"{local}\n\n### 模型审稿意见\n{final_md}"
                tail = "…（模型意见过长，末尾已截断）"
                final_md = combined if len(combined) <= 12000 else combined[:12000 - len(tail)] + tail
            model_used = str(cfg.get("model") or "")
        else:
            raise ValueError("模型未返回有效的阶段审稿意见，已中止写入（原有审稿记录未被覆盖），请点重试")

    _check_outline_snapshot(conn, pid, bid, stage["volume_id"], meta)
    if use_ai and book_ctx_aud != _read_outline_book_context(conn, pid, bid):
        raise ValueError("审稿期间作品资料已变化，请重新审稿。")
    now_ts = service.now()
    conn.execute(
        "UPDATE app_studio_volume_stage SET review_gate = ?, review_markdown = ?, updated_at = ? "
        "WHERE id = ? AND project_id = ? AND branch_id = ?",
        (final_gate, final_md, now_ts, stage_id, pid, bid),
    )
    updated_row = conn.execute(
        "SELECT * FROM app_studio_volume_stage WHERE id = ? AND project_id = ? AND branch_id = ?",
        (stage_id, pid, bid),
    ).fetchone()
    if updated_row is None:
        raise LookupError("该阶段在审稿期间已被删除，请刷新阶段列表")
    return {
        "ok": True,
        "source": "ai" if model_used else "offline",
        "model_used": model_used,
        "stage": _serialize_stage_row(updated_row),
    }
