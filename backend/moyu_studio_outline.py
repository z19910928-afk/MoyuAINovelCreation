"""墨屿创作台第一期扩展模块：结构化卷纲、阶段故事线、单卷写作指南、章纲扩展与防剧透边界。

严格遵守零破锁原则：全部数据落入独立 `app_studio_*` 侧挂表，不修改任何 manifest 锁定文件，
不破坏既有 `app_blueprint` 契约，对空项目或未启用阶段大纲的既有测试保持 100% 零侵入。
"""
from __future__ import annotations

import json
import re
import sqlite3
import uuid
from typing import Any, Mapping


OUTLINE_TABLES = (
    "app_studio_volume_guide",
    "app_studio_volume_stage",
    "app_studio_chapter_plan_ext",
)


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
        items = [line.strip(" \t•-·") for line in re.split(r"[\n；;]+", raw) if line.strip()]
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
    items = _loads_list(raw, limit=8)
    out: list[dict[str, str]] = []
    for idx, it in enumerate(items, start=1):
        if isinstance(it, Mapping):
            name = str(it.get("name") or f"支线 {idx}").strip()[:120]
            overview = str(it.get("overview") or "").strip()[:1200]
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
    """将结构化写作指南槽位编译为 ≤1000 字的高信噪比单卷写作指南。"""
    explicit = str(guide.get("compiled_guide_text") or "").strip()
    parts: list[str] = []
    core_conflict = str(guide.get("core_conflict") or "").strip()
    emotional_rhythm = str(guide.get("emotional_rhythm") or "").strip()
    common_sense = _clean_str_list(guide.get("common_sense"), max_items=4, max_len=100)
    taboos = _clean_str_list(guide.get("cognitive_taboos"), max_items=4, max_len=100)
    rules = _clean_str_list(guide.get("volume_rules"), max_items=6, max_len=120)
    bans = _clean_str_list(guide.get("negative_style_bans"), max_items=4, max_len=120)
    if core_conflict:
        parts.append(f"【本卷核心矛盾】{core_conflict}")
    if emotional_rhythm:
        parts.append(f"【节奏与爽点定位】{emotional_rhythm}")
    if common_sense:
        parts.append("【世界常识】" + "；".join(common_sense))
    if taboos:
        parts.append("【土著认知禁区（严禁穿帮）】" + "；".join(taboos))
    if rules:
        parts.append("【本卷动作铁律】" + "；".join(f"{i+1}.{r}" for i, r in enumerate(rules)))
    if bans:
        parts.append("【负向文风禁令】" + "；".join(bans))
    compiled = "\n".join(parts).strip()
    if not compiled:
        compiled = explicit
    return compiled[:1000]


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
        "volume_rules": _clean_str_list(_loads_list(row["volume_rules_json"], limit=10), max_items=10, max_len=160),
        "negative_style_bans": _clean_str_list(
            _loads_list(row["negative_style_bans_json"], limit=8), max_items=8, max_len=160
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
        base["volume_rules"] = _clean_str_list(payload.get("volume_rules"), max_items=10, max_len=160)
    if "negative_style_bans" in payload:
        base["negative_style_bans"] = _clean_str_list(payload.get("negative_style_bans"), max_items=8, max_len=160)
    if "compiled_guide_text" in payload and str(payload.get("compiled_guide_text") or "").strip():
        base["compiled_guide_text"] = str(payload.get("compiled_guide_text") or "").strip()[:1000]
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
    base["updated_at"] = now_ts
    return base


def save_volume_stages(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    volume_id: str,
    stages: list[Mapping[str, Any]],
    now_ts: str,
    *,
    replace_all: bool = False,
) -> list[dict[str, Any]]:
    """保存一个或多个阶段故事线；当 replace_all=True 时按传入顺序整体替换该卷阶段列表。"""
    ensure_outline_schema(conn)
    vid = str(volume_id or "").strip()
    if not vid:
        raise ValueError("缺少分卷编号 volume_id")
    if not isinstance(stages, list) or len(stages) > 24:
        raise ValueError("阶段列表格式无效或超出上限（最多 24 个阶段）")

    normalized: list[dict[str, Any]] = []
    for idx, raw in enumerate(stages, start=1):
        if not isinstance(raw, Mapping):
            continue
        sid = str(raw.get("id") or "").strip() or f"stg_{uuid.uuid4().hex[:12]}"
        if len(sid) > 80:
            sid = sid[:80]
        owner = conn.execute(
            "SELECT project_id, branch_id, volume_id FROM app_studio_volume_stage WHERE id = ?",
            (sid,),
        ).fetchone()
        if owner is not None and (
            str(owner["project_id"]) != project_id
            or str(owner["branch_id"]) != branch_id
            or str(owner["volume_id"]) != vid
        ):
            sid = f"stg_{uuid.uuid4().hex[:12]}"
        try:
            start_ch = max(1, int(raw.get("start_chapter") or ((idx - 1) * 10 + 1)))
        except (TypeError, ValueError):
            start_ch = (idx - 1) * 10 + 1
        try:
            end_ch = max(start_ch, int(raw.get("end_chapter") or (start_ch + 9)))
        except (TypeError, ValueError):
            end_ch = start_ch + 9
        stage_index = max(1, int(raw.get("stage_index") or idx))
        name = str(raw.get("stage_name") or raw.get("stage") or f"阶段 {stage_index}").strip()[:160]
        pacing_role = str(raw.get("pacing_role") or "").strip()[:120]
        analysis = str(raw.get("analysis_thinking") or raw.get("analysis") or "").strip()[:4000]
        overview = str(raw.get("overview") or raw.get("goal") or "").strip()[:6000]
        snapshot = _clean_str_list(raw.get("target_entity_snapshot"), max_items=20, max_len=240)
        review_gate = str(raw.get("review_gate") or "").strip()[:24]
        review_md = str(raw.get("review_markdown") or "").strip()[:12000]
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

    if replace_all:
        keep_ids = {s["id"] for s in normalized}
        old_rows = conn.execute(
            "SELECT id, review_gate, review_markdown FROM app_studio_volume_stage "
            "WHERE project_id = ? AND branch_id = ? AND volume_id = ?",
            (project_id, branch_id, vid),
        ).fetchall()
        old_reviews = {str(r["id"]): (str(r["review_gate"] or ""), str(r["review_markdown"] or "")) for r in old_rows}
        for s in normalized:
            if not s["review_gate"] and s["id"] in old_reviews:
                s["review_gate"], s["review_markdown"] = old_reviews[s["id"]]
        for r in old_rows:
            if str(r["id"]) not in keep_ids:
                conn.execute("DELETE FROM app_studio_volume_stage WHERE id = ?", (r["id"],))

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

    rows = conn.execute(
        "SELECT * FROM app_studio_volume_stage WHERE project_id = ? AND branch_id = ? AND volume_id = ? "
        "ORDER BY stage_index ASC, start_chapter ASC, rowid ASC",
        (project_id, branch_id, vid),
    ).fetchall()
    return [_serialize_stage_row(r) for r in rows]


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
    cur = conn.execute(
        "DELETE FROM app_studio_volume_stage WHERE id = ? AND project_id = ? AND branch_id = ?",
        (sid, project_id, branch_id),
    )
    conn.execute(
        "UPDATE app_studio_chapter_plan_ext SET stage_id = '' WHERE project_id = ? AND branch_id = ? AND stage_id = ?",
        (project_id, branch_id, sid),
    )
    return cur.rowcount > 0


def save_chapter_plan_exts(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    items: list[Mapping[str, Any]],
    now_ts: str,
) -> list[dict[str, Any]]:
    ensure_outline_schema(conn)
    saved: list[dict[str, Any]] = []
    for raw in items[:200]:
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


def _parse_range_from_stage_label(label: str, default_start: int, default_span: int = 10) -> tuple[int, int]:
    m = re.search(r"第?\s*(\d+)\s*[-~—至到]\s*(\d+)\s*章?", str(label or ""))
    if m:
        s, e = int(m.group(1)), int(m.group(2))
        if 1 <= s <= e:
            return s, e
    return default_start, default_start + max(1, default_span) - 1


def import_wizard_outline_ext(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    payload: Mapping[str, Any],
    now_ts: str,
) -> dict[str, Any]:
    """承接开书四站立项 Step 3/4 产出的结构化卷目标、四幕 beats 与每章出场人物，不再拍扁丢失。"""
    ensure_outline_schema(conn)
    volume_id = str(payload.get("volume_id") or "").strip()
    if not volume_id:
        raise ValueError("缺少 volume_id")
    guide_in = payload.get("volume_guide") if isinstance(payload.get("volume_guide"), Mapping) else {}
    beats_raw = payload.get("beats") if isinstance(payload.get("beats"), list) else []
    chapter_exts_raw = payload.get("chapter_exts") if isinstance(payload.get("chapter_exts"), list) else []

    saved_guide = save_volume_guide(
        conn,
        project_id,
        branch_id,
        volume_id,
        {
            **dict(guide_in),
            "stage_count_hint": max(1, min(100, len(beats_raw) or int(guide_in.get("stage_count_hint") or 4))),
        },
        now_ts,
    )

    stages_to_save: list[dict[str, Any]] = []
    cursor = 1
    for idx, beat in enumerate(beats_raw, start=1):
        if not isinstance(beat, Mapping):
            continue
        raw_stage = str(beat.get("stage") or beat.get("stage_name") or f"阶段 {idx}").strip()
        goal = str(beat.get("goal") or beat.get("overview") or "").strip()
        start_ch, end_ch = _parse_range_from_stage_label(raw_stage, cursor, 10)
        cursor = end_ch + 1
        stages_to_save.append(
            {
                "id": f"stg_{uuid.uuid4().hex[:12]}",
                "stage_index": idx,
                "stage_name": raw_stage,
                "start_chapter": start_ch,
                "end_chapter": end_ch,
                "pacing_role": ["开篇起势", "阻力爬坡", "中段反转", "卷末收束"][min(idx - 1, 3)],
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

    first_stage_id = saved_stages[0]["id"] if saved_stages else ""
    enriched_exts: list[dict[str, Any]] = []
    for idx, ext in enumerate(chapter_exts_raw, start=1):
        if not isinstance(ext, Mapping):
            continue
        matched_stage = resolve_stage_for_ordinal(saved_stages, idx)
        enriched_exts.append(
            {
                **dict(ext),
                "volume_id": volume_id,
                "stage_id": str(ext.get("stage_id") or (matched_stage["id"] if matched_stage else first_stage_id)),
            }
        )
    saved_exts = save_chapter_plan_exts(conn, project_id, branch_id, enriched_exts, now_ts)
    return {
        "volume_guide": saved_guide,
        "stages": saved_stages,
        "chapter_exts": saved_exts,
    }


def resolve_stage_for_ordinal(stages: list[dict[str, Any]], ordinal: int) -> dict[str, Any] | None:
    if not stages:
        return None
    for st in stages:
        if int(st.get("start_chapter") or 1) <= ordinal <= int(st.get("end_chapter") or 1):
            return st
    if ordinal < int(stages[0].get("start_chapter") or 1):
        return stages[0]
    return stages[-1]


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
        total_stages = max(len(stages), int((guide or {}).get("stage_count_hint") or len(stages) or 1))
        cur_idx = int(active_stage.get("stage_index") or 1)
        prev_stage = next((s for s in stages if int(s.get("stage_index") or 0) == cur_idx - 1), None)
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
    volumes = blueprint.get("volumes") if isinstance(blueprint.get("volumes"), list) else []
    vol_obj = next((v for v in volumes if isinstance(v, Mapping) and str(v.get("id") or "") == vol_id), None)
    if vol_obj is None and volumes:
        # 按 plan_id 或 chapter_id 反查所在卷
        for v in volumes:
            if not isinstance(v, Mapping):
                continue
            for pc in v.get("chapters") or []:
                if isinstance(pc, Mapping) and (
                    (plan_id and str(pc.get("id") or "") == plan_id)
                    or (cid and str(pc.get("chapter_id") or "") == cid)
                ):
                    vol_obj = v
                    vol_id = str(v.get("id") or "")
                    break
            if vol_obj is not None:
                break

    out: dict[str, Any] = {}
    cur_ordinal = 0
    for idx, ch in enumerate(all_chapters, start=1):
        if str(ch.get("id") or "") == cid:
            cur_ordinal = idx
            break

    # 1. 下一章大纲防剧透红线（优先从所属卷的规划章纲中查找下一章，次选正文目录的下一章目标）
    next_boundary: dict[str, str] | None = None
    if isinstance(vol_obj, Mapping):
        planned_list = [pc for pc in (vol_obj.get("chapters") or []) if isinstance(pc, Mapping)]
        cur_p_idx = -1
        for i, pc in enumerate(planned_list):
            if (plan_id and str(pc.get("id") or "") == plan_id) or (cid and str(pc.get("chapter_id") or "") == cid):
                cur_p_idx = i
                break
            if str(pc.get("title") or "").strip() and str(pc.get("title") or "").strip() == str(chapter_row.get("title") or "").strip():
                cur_p_idx = i
                break
        if 0 <= cur_p_idx < len(planned_list) - 1:
            nxt = planned_list[cur_p_idx + 1]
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
                out["volume_writing_guide"] = compiled[:1000]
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
            if st:
                out["current_stage_guidance"] = {
                    "stage_index": st["stage_index"],
                    "total_stages": len(stages),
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
    ensure_outline_schema(conn)
    chapters = service.chapter_rows(conn)
    ch = next((item for item in chapters if str(item.get("id") or "") == str(chapter_id or "")), None)
    bp = service.workspace.blueprint_row(conn, project_id, branch_id).get("blueprint") or {}
    if ch is None:
        return {"ok": True, "chapter": None, "quickview": {}}
    qv = build_chapter_anti_spoiler_and_guide(conn, project_id, branch_id, ch, chapters, bp)
    vol_id = str(ch.get("volume_id") or "")
    plan_id = str(ch.get("plan_id") or "")
    volumes = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
    vol_obj = next((v for v in volumes if isinstance(v, Mapping) and str(v.get("id") or "") == vol_id), None)
    planned = None
    if isinstance(vol_obj, Mapping):
        for pc in vol_obj.get("chapters") or []:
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
    ensure_outline_schema(conn)
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    bp_row = service.workspace.blueprint_row(conn, project_id, branch_id)
    bp = bp_row.get("blueprint") or {}
    volumes = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
    vol = next((v for v in volumes if isinstance(v, Mapping) and str(v.get("id") or "") == volume_id), None)
    if vol is None:
        raise ValueError("未找到对应的分卷，请刷新大纲后重试")
    planned = next((c for c in (vol.get("chapters") or []) if isinstance(c, Mapping) and str(c.get("id") or "") == plan_id), None)
    if planned is None:
        raise ValueError("未找到对应的章纲条目，请先保存章纲")

    existing_chapters = service.chapter_rows(conn)
    linked = None
    if planned.get("chapter_id"):
        linked = next((c for c in existing_chapters if c["id"] == planned["chapter_id"]), None)
    if linked is None:
        linked = next((c for c in existing_chapters if c.get("plan_id") == plan_id), None)
    if linked is not None:
        return {
            "ok": True,
            "already_exists": True,
            "chapter": linked,
            "chapters": existing_chapters,
            "blueprint": bp,
        }

    ts = service.now()
    next_ord = len(existing_chapters) + 1
    title = str(planned.get("title") or f"第 {next_ord} 章").strip()[:500]
    goal = str(planned.get("goal") or "").strip()[:5000]
    pov = str(planned.get("pov") or "").strip()[:500]
    hook = str(planned.get("hook") or "").strip()[:5000]
    scenes = planned.get("scenes") if isinstance(planned.get("scenes"), list) else []
    scene_plan_txt = "\n".join(
        f"{i + 1}. {str(s.get('title') or '').strip()}：{str(s.get('goal') or '').strip()}"
        for i, s in enumerate(scenes)
        if isinstance(s, Mapping)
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
    bp = service.workspace.blueprint_row(conn, pid, bid).get("blueprint") or {}
    vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
    vol = next((v for v in vols if isinstance(v, Mapping) and str(v.get("id") or "") == volume_id), None)
    vol_title = str((vol or {}).get("title") or "当前分卷")
    vol_summary = str((vol or {}).get("summary") or "")
    proj_row = conn.execute(
        "SELECT p.name AS title, COALESCE(m.genre, '') AS genre FROM project p "
        "LEFT JOIN app_project_meta m ON m.project_id = p.id WHERE p.id = ?",
        (pid,),
    ).fetchone()
    project_title = str(proj_row["title"] if proj_row else "")
    genre = str(proj_row["genre"] if proj_row else bp.get("genre") or "")
    existing = read_outline_meta(conn, pid, bid)["volume_guides"].get(volume_id) or {}
    stage_count = int(existing.get("stage_count_hint") or 4)
    fallback = _offline_generate_volume_guide(vol_title, vol_summary, project_title, genre, stage_count)

    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = bool(settings_payload.get("connections") or settings_payload.get("base_url"))
    role_routing = read_role_routing(conn, pid, settings_payload)
    cfg = resolve_role_cfg(conn, pid, settings_payload, role_routing.get("editor_connection_id", ""), "outline", moyu_model_connections)
    use_ai = (not force_offline) and bool(cfg) and (not is_synthetic_cfg(cfg, has_saved_settings=has_saved_cfg))
    if not use_ai:
        if existing.get("main_target"):
            fallback["main_target"] = existing["main_target"]
        if existing.get("climax_goal"):
            fallback["climax_goal"] = existing["climax_goal"]
        fallback["compiled_guide_text"] = compile_volume_guide_text(fallback)
        saved = save_volume_guide(conn, pid, bid, volume_id, fallback, service.now())
        return {"ok": True, "source": "offline", "model_used": "", "volume_guide": saved}

    sys_prompt = (
        "你是资深百万字商业网文总策划。请为当前分卷输出一份高密度、防写崩、防穿帮的《结构化卷纲与单卷写作指南》JSON。\n"
        "严格要求：\n"
        "1. main_target 必须写清主角本卷主线目标及可量化数据变化；\n"
        "2. branch_lines 给 1~3 条支线（每条含 name 和 overview）；\n"
        "3. target_entity_snapshot 给 2~5 条卷末必须收束的实体精确状态快照（境界/实力/资产/势力归属）；\n"
        "4. common_sense（≤3条本卷世界常识）、cognitive_taboos（≤3条土著绝对不知道的认知禁区，专治穿越穿帮）；\n"
        "5. volume_rules（3~5条具体可执行动作抓手）、negative_style_bans（2~3条纯负向文风禁令，只写禁止做什么）；\n"
        "6. 仅输出合法 JSON 对象，字段名严格为：main_target, branch_lines, climax_goal, target_entity_snapshot, "
        "stage_count_hint, common_sense, cognitive_taboos, core_conflict, emotional_rhythm, volume_rules, negative_style_bans。"
    )
    user_prompt = (
        f"作品：《{project_title}》（题材：{genre or '长篇网文'}）\n"
        f"全书核心梗概：{str(bp.get('premise') or '')[:600]}\n"
        f"全书创作约定：{str(bp.get('contract') or '')[:800]}\n"
        f"当前分卷：{vol_title}\n"
        f"当前卷摘要：{vol_summary[:1800]}\n"
        + (f"作者本次补充要求：{user_hint[:600]}\n" if user_hint else "")
    )
    conn.commit()
    parsed, _raw = call_conception_llm(
        moyu_provider, cfg, sys_prompt, user_prompt,
        preferred_max_tokens=4096, temperature=0.55, idle_timeout=90, total_timeout=180,
        stage_label="volume_guide", task="outline", service=service, pid=pid, bid=bid,
    )
    merged = dict(fallback)
    if isinstance(parsed, Mapping):
        for k in (
            "main_target", "branch_lines", "climax_goal", "target_entity_snapshot", "stage_count_hint",
            "common_sense", "cognitive_taboos", "core_conflict", "emotional_rhythm", "volume_rules", "negative_style_bans",
        ):
            if parsed.get(k):
                merged[k] = parsed[k]
    merged["compiled_guide_text"] = compile_volume_guide_text(merged)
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
    bp = service.workspace.blueprint_row(conn, pid, bid).get("blueprint") or {}
    vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
    vol = next((v for v in vols if isinstance(v, Mapping) and str(v.get("id") or "") == volume_id), None)
    vol_title = str((vol or {}).get("title") or "当前分卷")
    vol_summary = str((vol or {}).get("summary") or "")
    meta = read_outline_meta(conn, pid, bid)
    guide = meta["volume_guides"].get(volume_id) or {}
    # 计算本卷起始章号（前序分卷已规划章数 + 1）
    start_chapter = 1
    for v in vols:
        if not isinstance(v, Mapping):
            continue
        if str(v.get("id") or "") == volume_id:
            break
        start_chapter += max(1, len(v.get("chapters") or []))
    cnt = max(1, min(50, int(stage_count or guide.get("stage_count_hint") or 4)))
    span = max(1, min(500, int(chapters_per_stage or 10)))
    fallback = _offline_generate_volume_stages(
        vol_title, vol_summary, cnt, start_chapter, span, str(guide.get("climax_goal") or "")
    )

    settings_payload = moyu_model_connections._payload(conn, pid)
    has_saved_cfg = bool(settings_payload.get("connections") or settings_payload.get("base_url"))
    role_routing = read_role_routing(conn, pid, settings_payload)
    cfg = resolve_role_cfg(conn, pid, settings_payload, role_routing.get("editor_connection_id", ""), "outline", moyu_model_connections)
    use_ai = (not force_offline) and bool(cfg) and (not is_synthetic_cfg(cfg, has_saved_settings=has_saved_cfg))
    if not use_ai:
        saved = save_volume_stages(conn, pid, bid, volume_id, fallback, service.now(), replace_all=True)
        return {"ok": True, "source": "offline", "model_used": "", "stages": saved}

    sys_prompt = (
        "你是资深百万字网文架构师。请按「雪花阶段防崩法」将当前分卷拆分为连续的阶段故事线 JSON。\n"
        "硬性配速规则：\n"
        f"1. 一共拆为 {cnt} 个连续阶段，每阶段约 {span} 章，start_chapter 与 end_chapter 严格首尾连续无跳章、无重叠；\n"
        "2. 前半阶段严禁提前打穿卷末终极高潮；中段主线达成度控制在 50% 以内并设置强反转；最后一阶段才收束到本卷末实体状态快照；\n"
        "3. 每个阶段必须写作者第一人称 analysis_thinking（交代布局思路、爽点与阶段末钩子）和具体可量化 target_entity_snapshot；\n"
        "4. 仅输出 JSON 对象：{\"stages\": [{\"stage_name\", \"start_chapter\", \"end_chapter\", \"pacing_role\", "
        "\"analysis_thinking\", \"overview\", \"target_entity_snapshot\": [\"...\"]}]}"
    )
    user_prompt = (
        f"当前分卷：{vol_title}（起始建议第 {start_chapter} 章）\n"
        f"卷摘要：{vol_summary[:1800]}\n"
        f"本卷主线目标：{str(guide.get('main_target') or '')[:600]}\n"
        f"本卷终极高潮：{str(guide.get('climax_goal') or '')[:500]}\n"
        f"本卷末状态快照：{json.dumps(guide.get('target_entity_snapshot') or [], ensure_ascii=False)}\n"
        f"本卷写作指南：{str(guide.get('compiled_guide_text') or '')[:800]}\n"
        + (f"作者本次要求：{user_hint[:600]}\n" if user_hint else "")
    )
    conn.commit()
    parsed, _raw = call_conception_llm(
        moyu_provider, cfg, sys_prompt, user_prompt,
        preferred_max_tokens=6144, temperature=0.6, idle_timeout=110, total_timeout=220,
        stage_label="volume_stages", task="outline", service=service, pid=pid, bid=bid,
    )
    raw_list = parsed.get("stages") if isinstance(parsed, Mapping) and isinstance(parsed.get("stages"), list) else None
    final_stages: list[dict[str, Any]] = []
    if raw_list:
        cursor = start_chapter
        for idx, item in enumerate(raw_list[:50], start=1):
            if not isinstance(item, Mapping):
                continue
            try:
                sc = max(cursor, int(item.get("start_chapter") or cursor))
            except (TypeError, ValueError):
                sc = cursor
            try:
                ec = max(sc, int(item.get("end_chapter") or (sc + span - 1)))
            except (TypeError, ValueError):
                ec = sc + span - 1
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
    if not final_stages:
        final_stages = fallback
    saved = save_volume_stages(conn, pid, bid, volume_id, final_stages, service.now(), replace_all=True)
    save_volume_guide(conn, pid, bid, volume_id, {"stage_count_hint": len(saved)}, service.now())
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
    idx_in_list = next((i for i, s in enumerate(siblings) if s["id"] == stage["id"]), -1)
    if idx_in_list > 0:
        prev_end = siblings[idx_in_list - 1]["end_chapter"]
        if stage["start_chapter"] != prev_end + 1:
            issues.append(f"与上一阶段（止于第 {prev_end} 章）章节区间不连续，当前起点为第 {stage['start_chapter']} 章。")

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
    has_saved_cfg = bool(settings_payload.get("connections") or settings_payload.get("base_url"))
    role_routing = read_role_routing(conn, pid, settings_payload)
    cfg = resolve_role_cfg(conn, pid, settings_payload, role_routing.get("editor_connection_id", ""), "outline", moyu_model_connections)
    use_ai = (not force_offline) and bool(cfg) and (not is_synthetic_cfg(cfg, has_saved_settings=has_saved_cfg))

    final_gate = gate
    final_md = offline_md
    model_used = ""
    if use_ai:
        sys_prompt = (
            "你是资深商业网文总编，请对当前「阶段故事线」做前置结构审稿（审改分离，不直接写正文）。\n"
            "重点查 6 项：① 阶段目标是否清晰可兑现；② 是否有空转注水风险；③ 是否提前写穿卷末高潮；"
            "④ 阶段跨度与配速是否合理；⑤ 阶段末实体快照是否可量化收束；⑥ 与下一阶段接口是否有硬钩子。\n"
            "仅输出 JSON：{\"quality_gate\": \"pass\"|\"revise\"|\"block\", \"review_markdown\": \"中文Markdown审稿意见\"}"
        )
        user_prompt = (
            f"当前阶段：第 {stage['stage_index']}/{len(siblings)} 阶段《{stage['stage_name']}》（第 {stage['start_chapter']}-{stage['end_chapter']} 章）\n"
            f"定位：{stage['pacing_role']}\n"
            f"阶段概述：{stage['overview']}\n"
            f"作者思考：{stage['analysis_thinking']}\n"
            f"阶段末快照：{json.dumps(stage['target_entity_snapshot'], ensure_ascii=False)}\n"
            f"所属分卷主线：{guide.get('main_target', '')}\n"
            f"所属分卷高潮：{guide.get('climax_goal', '')}\n"
            f"本机规则初检提示：{'；'.join(issues) if issues else '无硬伤'}\n"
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
            model_used = str(cfg.get("model") or "")

    now_ts = service.now()
    conn.execute(
        "UPDATE app_studio_volume_stage SET review_gate = ?, review_markdown = ?, updated_at = ? WHERE id = ?",
        (final_gate, final_md, now_ts, stage_id),
    )
    updated_row = conn.execute("SELECT * FROM app_studio_volume_stage WHERE id = ?", (stage_id,)).fetchone()
    if updated_row is None:
        raise LookupError("该阶段在审稿期间已被删除，请刷新阶段列表")
    return {
        "ok": True,
        "source": "ai" if model_used else "offline",
        "model_used": model_used,
        "stage": _serialize_stage_row(updated_row),
    }
