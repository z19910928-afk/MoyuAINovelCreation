"""墨屿 AI 助手全项目 12 工具箱、风险分级与事务快照回滚引擎。

设计原则：
1. 5 个只读工具 + 7 个写工具覆盖整本书全部实体（立项/文风/大纲/章节/正文/设定卡与人物状态/Wiki与关系网/伏笔时间线记忆与全书替换/实时质检）。
2. 所有写操作均经过同一份结构化执行器，自动采集 before_snapshot / after_snapshot，
   支持「改（提案确认）」「执行（风险分级自动执行+一键撤销）」「批量应用」共用一套可靠内核。
3. 严禁静默盲回退（绝不 `or vols[0]`、`or chapters[0]`、更新未命中绝不偷偷转新建、applied_count==0 绝不标成功）。
4. 正文回滚永远通过 service.update_chapter 追加新 revision，绝不触碰不可变 document_revision 触发器。
"""
from __future__ import annotations

import copy
import difflib
import json
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping

from . import moyu_studio_outline


# ---------------------------------------------------------------------------
# 通用小工具
# ---------------------------------------------------------------------------

_LINE_PREFIX_RE = re.compile(r"^(?:L\d+:\s*)", re.IGNORECASE)

READ_TOOL_NAMES = frozenset({
    "search_project",
    "read_entity",
    "read_chapter_text",
    "query_world_ledger",
    "run_quality_check",
    # 旧名兼容别名
    "search_materials",
    "get_material_detail",
    "get_chapter_excerpt",
    "get_latest_review",
})

WRITE_TOOL_NAMES = frozenset({
    "manage_project_settings",
    "manage_outline",
    "manage_chapter",
    "edit_chapter_prose",
    "manage_record_and_state",
    "manage_wiki_and_graph",
    "manage_world_ledger",
    # 旧名兼容别名
    "propose_outline_patch",
    "propose_record_patch",
    "propose_prose_edits",
})

TOOL_LABELS: dict[str, str] = {
    "search_project": "全书检索资料",
    "read_entity": "读取项目对象详情",
    "read_chapter_text": "查阅章节正文与修订",
    "query_world_ledger": "查阅全书状态与台账",
    "run_quality_check": "运行实时一致性与质量检查",
    "manage_project_settings": "调整作品立项与文风设置",
    "manage_outline": "管理总纲/卷纲/阶段/章纲",
    "manage_chapter": "管理正文章节与目录",
    "edit_chapter_prose": "精确局部改写正文",
    "manage_record_and_state": "管理设定卡与人物状态",
    "manage_wiki_and_graph": "管理 Wiki 笔记与关系图谱",
    "manage_world_ledger": "管理伏笔/时间线/记忆与全书替换",
    # 旧名兼容
    "search_materials": "检索全书设定与大纲",
    "get_material_detail": "读取完整资料详情",
    "get_chapter_excerpt": "查阅章节正文段落",
    "get_latest_review": "查看最新审稿报告",
    "propose_outline_patch": "调整大纲结构",
    "propose_record_patch": "调整设定卡",
    "propose_prose_edits": "局部精修正文",
}

FIELD_LABELS: dict[str, str] = {
    "title": "标题",
    "genre": "题材流派",
    "tone": "读者与基调",
    "audience": "目标读者",
    "premise": "核心梗概",
    "outline": "全书总纲",
    "contract": "创作约定",
    "summary": "简介/卷纲脉络",
    "goal": "字数/本章目标",
    "book_status": "连载状态",
    "channel": "频道",
    "platform": "目标平台",
    "protagonist": "主角",
    "tags": "标签",
    "target_chapters": "目标章数",
    "total_volumes": "计划总卷数",
    "words_per_chapter": "单章字数",
    "cover_theme": "封面主题",
    "preset_id": "题材预设",
    "banned_words": "文风禁词",
    "style_preset": "文风预设",
    "sample_text": "文风样稿",
    "platform_override": "目标文风平台",
    "renwei_enabled": "网文人味儿引擎",
    "auto_temp_enabled": "智能发散温度",
    "style_note": "补充笔法要求",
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
    "rolling_recap_text": "前文滚动摘要",
    "stage_count_hint": "建议阶段数",
    "compiled_guide_text": "编译版写作指南",
    "stage_name": "阶段名称",
    "start_chapter": "起始章",
    "end_chapter": "结束章",
    "pacing_role": "节奏定位",
    "analysis_thinking": "作者布局思考",
    "overview": "阶段剧情总述",
    "pov": "叙事视角",
    "hook": "章末断章钩子",
    "conflict_beat": "爽点与压迫节拍",
    "featured_entities": "出场人物与设定",
    "target_metrics": "量化实力变化",
    "scenes": "分场施工图",
    "chapter_goal": "本章目标",
    "recap": "本章摘要",
    "next_brief": "下章衔接提示",
    "status": "状态",
    "name": "设定名称",
    "type": "设定分类",
    "aliases": "别名称呼",
    "description": "详细设定说明",
    "markdown_body": "笔记正文",
    "note_type": "笔记分类",
    "relation_type": "关系类型",
    "note": "关系说明",
    "text": "伏笔内容",
    "stage": "伏笔阶段",
    "event_time": "事件时间",
}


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


def _norm_ws(text: str) -> str:
    return re.sub(r"[ \t\r]+", " ", str(text or "")).strip()


def _char_count(text: str) -> int:
    return len(re.sub(r"\s+", "", str(text or "")))


def strip_line_number_prefixes(text: str) -> str:
    """清除模型可能从上下文误抄的 `L12: ` 行号前缀，逐行安全清洗。"""
    raw = str(text or "")
    if not raw:
        return ""
    lines = raw.splitlines()
    if not lines:
        return raw
    if any(_LINE_PREFIX_RE.match(ln) for ln in lines):
        return "\n".join(_LINE_PREFIX_RE.sub("", ln, count=1) for ln in lines)
    return raw


def _format_val(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, str):
        return val.strip()
    if isinstance(val, list):
        parts: list[str] = []
        for item in val:
            if isinstance(item, dict):
                head = str(item.get("title") or item.get("name") or "")
                body = str(item.get("goal") or item.get("overview") or "")
                parts.append(f"{head}：{body}" if (head and body) else (head or _json_dumps(item)))
            else:
                s = str(item or "").strip()
                if s:
                    parts.append(s)
        return "\n".join(parts)
    if isinstance(val, dict):
        return _json_dumps(val)
    return str(val)


def build_diff_fields(before_map: Mapping[str, Any], changes: Mapping[str, Any]) -> list[dict[str, str]]:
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
            "label": FIELD_LABELS.get(k, k),
            "before": before_s[:1200],
            "after": after_s[:1600],
        })
    return diffs


def _next_monotonic_iso_pair(
    conn: sqlite3.Connection, pid: str, bid: str, entity_id: str, attribute: str
) -> tuple[str, str]:
    now_dt = datetime.now(timezone.utc)
    rows = conn.execute(
        "SELECT valid_start, valid_end FROM character_state "
        "WHERE project_id=? AND branch_id=? AND entity_id=? AND attribute=?",
        (pid, bid, entity_id, attribute),
    ).fetchall()
    latest = now_dt
    for r in rows:
        for col in ("valid_start", "valid_end"):
            raw = str(r[col] or "").strip()
            if not raw:
                continue
            try:
                parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
                if parsed.tzinfo is None:
                    parsed = parsed.replace(tzinfo=timezone.utc)
                if parsed > latest:
                    latest = parsed
            except Exception:
                pass
    close_dt = latest + timedelta(milliseconds=10)
    open_dt = close_dt + timedelta(milliseconds=10)
    return (
        close_dt.isoformat().replace("+00:00", "Z"),
        open_dt.isoformat().replace("+00:00", "Z"),
    )


def load_records(conn: sqlite3.Connection, pid: str, include_archived: bool = False) -> list[dict[str, Any]]:
    cond = "" if include_archived else "AND e.status <> 'archived'"
    rows = conn.execute(
        "SELECT e.id, e.kind AS type, e.canonical_name AS name, e.aliases_json, e.status, "
        "COALESCE(m.description, '') AS description "
        f"FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
        f"WHERE e.project_id = ? {cond} ORDER BY e.rowid ASC",
        (pid,),
    ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        aliases_raw = _json_loads(r["aliases_json"], [])
        if isinstance(aliases_raw, dict):
            aliases = [str(x) for x in (aliases_raw.get("aliases") or []) if str(x).strip()]
        elif isinstance(aliases_raw, list):
            aliases = [str(x) for x in aliases_raw if str(x).strip()]
        else:
            aliases = []
        out.append({
            "id": str(r["id"]),
            "type": str(r["type"] or "其他"),
            "name": str(r["name"] or ""),
            "aliases": aliases,
            "status": str(r["status"] or "active"),
            "description": str(r["description"] or ""),
        })
    return out


# ---------------------------------------------------------------------------
# 1. 原生 Function Calling 工具定义（12 个高内聚全项目工具）
# ---------------------------------------------------------------------------

READ_TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "name": "search_project",
        "description": "使用全文索引与结构化检索搜索全书（正文、设定卡、总纲/卷纲/阶段/章纲、Wiki笔记、伏笔、时间线、记忆）。优先用于查找目标 ID 或核实前文事实。",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "要搜索的关键词或短语"},
                "kind": {
                    "type": "string",
                    "enum": ["all", "chapter", "record", "outline", "wiki", "plot", "timeline", "memory"],
                    "description": "限定范围，默认 all",
                },
                "limit": {"type": "integer", "description": "最大返回条数，默认 16"},
            },
            "required": ["query"],
        },
    },
    {
        "name": "read_entity",
        "description": "按类型与 ID/名称读取单个项目对象完整字段；当需要核对多章标题、序号、状态或目标时，优先一次调用 kind=chapters_overview 批量读取，严禁逐章循环调用。",
        "parameters": {
            "type": "object",
            "properties": {
                "kind": {
                    "type": "string",
                    "enum": [
                        "project_profile", "book_master", "volume", "stage",
                        "chapter_plan", "chapter", "chapters_overview", "record", "wiki_note",
                        "voice_profile", "recycle_bin",
                    ],
                },
                "id": {"type": "string", "description": "目标 ID 或精确名称（project_profile/book_master/chapters_overview/voice_profile/recycle_bin 可省略）"},
            },
            "required": ["kind"],
        },
    },
    {
        "name": "read_chapter_text",
        "description": "按行范围或关键词查阅指定章节的干净正文原文（无行号污染，可直接摘录作为 edit_chapter_prose 的 old_text）、章末摘要及历史修订记录。",
        "parameters": {
            "type": "object",
            "properties": {
                "chapter_id": {"type": "string", "description": "章节 ID（可留空以读取当前焦点章）"},
                "start_line": {"type": "integer", "description": "起始行号（1起），默认 1"},
                "end_line": {"type": "integer", "description": "结束行号，默认起始行+80"},
                "query": {"type": "string", "description": "按关键词定位其前后段落"},
                "include_revisions": {"type": "boolean", "description": "是否返回最近修订摘要"},
            },
        },
    },
    {
        "name": "query_world_ledger",
        "description": "查阅全书活体设定台账：人物最新状态（生死/伤势/境界/位置）、关系网边、未回收或全部伏笔、时间线事件、候选记忆、Wiki 关系图谱。",
        "parameters": {
            "type": "object",
            "properties": {
                "kind": {
                    "type": "string",
                    "enum": ["all", "character_states", "relationships", "foreshadowing", "timeline", "memory", "wiki_graph"],
                },
                "entity_name": {"type": "string", "description": "可选：按人物或实体名称筛选"},
                "limit": {"type": "integer", "description": "每类最大条数，默认 30"},
            },
        },
    },
    {
        "name": "run_quality_check",
        "description": "运行实时质量检查：查阅最新审稿报告(latest_review)、实时一致性与禁词体检(consistency)、全书替换影响预览(replace_preview)或全书结构健康度(book_health)。",
        "parameters": {
            "type": "object",
            "properties": {
                "check_type": {
                    "type": "string",
                    "enum": ["latest_review", "consistency", "replace_preview", "book_health"],
                },
                "chapter_id": {"type": "string", "description": "目标章节 ID"},
                "find_text": {"type": "string", "description": "仅 replace_preview 需要：待查找文本"},
            },
            "required": ["check_type"],
        },
    },
]

WRITE_TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "name": "manage_project_settings",
        "description": "修改作品立项档案（书名/题材/简介/频道/平台/POV/主角/标签/目标字数）或作者文风预设与禁词表（voice_profile）。",
        "parameters": {
            "type": "object",
            "properties": {
                "section": {"type": "string", "enum": ["profile", "charter", "voice_profile"]},
                "changes": {
                    "type": "object",
                    "description": (
                        "规范字段键值对（严禁编造未列出字段）："
                        "section=profile/charter 允许 title, genre, summary, goal, book_status, channel, platform, pov, protagonist, target_chapters, total_volumes, words_per_chapter, tags, cover_theme, preset_id；"
                        "section=voice_profile 允许 preset_id(流派预设ID), platform_override(平台), renwei_enabled(bool), auto_temp_enabled(bool), anti_ai_enabled(bool), style_note(补充笔法), style_preset, banned_words(字符串数组), sample_text。"
                    ),
                },
                "summary": {"type": "string", "description": "一句话说明本次修改目的"},
            },
            "required": ["section", "changes"],
        },
    },
    {
        "name": "manage_outline",
        "description": "管理全书总纲、分卷卷纲、阶段故事线与章纲：支持 update（更新）、create（新建分卷/阶段/章纲）、delete（删除，高风险需确认）、reorder（重排）、materialize（将章纲一键建为正文章节）。",
        "parameters": {
            "type": "object",
            "properties": {
                "target_kind": {"type": "string", "enum": ["book_master", "volume", "stage", "chapter_plan"]},
                "action": {"type": "string", "enum": ["update", "create", "delete", "reorder", "materialize"]},
                "target_id": {"type": "string", "description": "更新/删除/实体化时的目标 ID"},
                "volume_id": {"type": "string", "description": "所属分卷 ID"},
                "changes": {
                    "type": "object",
                    "description": (
                        "新增或修改的规范字段对象（严禁自创未列出字段名）："
                        "target_kind=book_master 允许 genre, tone, audience, premise, outline, contract；"
                        "target_kind=volume 允许 title(分卷标题), summary(本卷卷纲与主线脉络), main_target(本卷主线目标), climax_goal(卷末终极高潮), "
                        "branch_lines(支线数组 [{name,overview}] 或每行「支线名：概述」), target_entity_snapshot(卷末状态快照数组或每行一条), "
                        "core_conflict(核心矛盾公式), emotional_rhythm(节奏与爽点定位), common_sense(世界常识数组), cognitive_taboos(土著认知禁区数组), "
                        "volume_rules(本卷动作铁律/写作指南数组), negative_style_bans(负向文风禁令数组), rolling_recap_text(滚动摘要), stage_count_hint；"
                        "target_kind=stage 允许 stage_name, start_chapter, end_chapter, pacing_role, analysis_thinking, overview, target_entity_snapshot；"
                        "target_kind=chapter_plan 允许 title, goal, pov, hook, scenes(场景数组 [{title,location,goal,pov?}]), featured_entities, conflict_beat, target_metrics。"
                    ),
                },
                "order_ids": {"type": "array", "items": {"type": "string"}, "description": "reorder 时的目标 ID 顺序"},
                "summary": {"type": "string", "description": "修改摘要"},
            },
            "required": ["target_kind", "action"],
        },
    },
    {
        "name": "manage_chapter",
        "description": (
            "管理正文章节：新建章节(create)、修改标题/目标/视角/钩子/状态/摘要(update_meta)、空章起草首稿或文末续写(append_prose)、"
            "整章推倒重写(replace_body, 高风险需确认)、重排(reorder)、归属分卷(assign_volume)、软删除(soft_delete)或恢复(restore)。"
            "注意：局部精修或修改划选句段请用 edit_chapter_prose，勿误用 replace_body。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["create", "update_meta", "append_prose", "replace_body", "reorder", "assign_volume", "soft_delete", "restore"],
                },
                "chapter_id": {"type": "string"},
                "title": {"type": "string"},
                "body": {"type": "string"},
                "status": {"type": "string", "enum": ["草稿", "进行中", "完成"]},
                "volume_id": {"type": "string"},
                "plan_id": {"type": "string"},
                "chapter_goal": {"type": "string"},
                "pov": {"type": "string"},
                "hook": {"type": "string"},
                "recap": {"type": "string"},
                "next_brief": {"type": "string"},
                "order_ids": {"type": "array", "items": {"type": "string"}},
                "reason": {"type": "string"},
                "summary": {"type": "string"},
            },
            "required": ["action"],
        },
    },
    {
        "name": "edit_chapter_prose",
        "description": "对指定章节的局部句子或段落进行精确对比修改。old_text 必须一字不差摘自正文（严禁带 L1: 行号前缀），new_text 仅含替换后的正文文本。",
        "parameters": {
            "type": "object",
            "properties": {
                "chapter_id": {"type": "string", "description": "目标章节 ID"},
                "summary": {"type": "string", "description": "本次改稿重点"},
                "edits": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "old_text": {"type": "string"},
                            "new_text": {"type": "string"},
                            "reason": {"type": "string"},
                            "context_before": {"type": "string"},
                            "context_after": {"type": "string"},
                        },
                        "required": ["old_text", "new_text"],
                    },
                },
            },
            "required": ["edits"],
        },
    },
    {
        "name": "manage_record_and_state",
        "description": "管理设定卡（人物/地点/势力/物品/规则/世界观等）与人物最新状态（character_state）。更新设定卡时未提供的字段会保留原值，可用 append_description 安全追加说明。",
        "parameters": {
            "type": "object",
            "properties": {
                "target": {"type": "string", "enum": ["record", "character_state"]},
                "action": {"type": "string", "enum": ["create", "update", "archive", "restore"]},
                "record_id": {"type": "string"},
                "name": {"type": "string", "description": "设定卡名或 character_state 对应的人物全名"},
                "type": {"type": "string"},
                "aliases": {"type": "array", "items": {"type": "string"}},
                "description": {"type": "string"},
                "append_description": {"type": "string", "description": "在原有设定说明后追加的内容"},
                "scope": {"type": "object", "description": "可选作用域配置：允许键 known_by(数组), available_from(章号), private(布尔)"},
                "attribute": {"type": "string", "description": "仅 character_state：优先使用 生死状态/伤势状态/当前境界/当前位置/持有物品/能力/身份/阵营"},
                "value": {"type": "string", "description": "仅 character_state：最新状态值"},
                "chapter_ordinal": {"type": "integer"},
                "summary": {"type": "string"},
            },
            "required": ["target", "action"],
        },
    },
    {
        "name": "manage_wiki_and_graph",
        "description": "创建、更新或删除知识库 Wiki 笔记（app_studio_wiki_note）以及人物/势力关系图谱连线（app_story_relation）。",
        "parameters": {
            "type": "object",
            "properties": {
                "target": {"type": "string", "enum": ["wiki_note", "relation"]},
                "action": {"type": "string", "enum": ["upsert", "delete"]},
                "note_id": {"type": "string"},
                "title": {"type": "string"},
                "note_type": {"type": "string"},
                "aliases": {"type": "array", "items": {"type": "string"}},
                "tags": {"type": "array", "items": {"type": "string"}},
                "properties": {"type": "object"},
                "markdown_body": {"type": "string"},
                "pinned": {"type": "boolean"},
                "relation_id": {"type": "string"},
                "from_name": {"type": "string"},
                "to_name": {"type": "string"},
                "relation_type": {"type": "string"},
                "note": {"type": "string"},
                "summary": {"type": "string"},
            },
            "required": ["target"],
        },
    },
    {
        "name": "manage_world_ledger",
        "description": "管理全书伏笔（setup/develop/payoff）、时间线事件、候选记忆，批量写入世界账本，或安全执行全书替换（超过 20 处或 3 章将强制弹窗确认）。",
        "parameters": {
            "type": "object",
            "properties": {
                "target": {"type": "string", "enum": ["foreshadow", "timeline", "memory", "batch_commit", "replace_across_book"]},
                "action": {"type": "string", "enum": ["create", "update", "archive", "delete", "apply"]},
                "plot_id": {"type": "string"},
                "plot_text": {"type": "string"},
                "stage": {"type": "string", "enum": ["setup", "develop", "payoff"]},
                "chapter_id": {"type": "string"},
                "note": {"type": "string"},
                "event_id": {"type": "string"},
                "title": {"type": "string"},
                "event_time": {"type": "string"},
                "event_summary": {"type": "string"},
                "status": {"type": "string"},
                "memory_id": {"type": "string"},
                "kind": {"type": "string"},
                "name": {"type": "string"},
                "find_text": {"type": "string"},
                "replace_text": {"type": "string"},
                "chapter_ids": {"type": "array", "items": {"type": "string"}},
                "batch": {
                    "type": "object",
                    "description": (
                        "batch_commit 批量台账对象，允许键："
                        "character_states:[{entity_name, attribute, value, chapter_ordinal?}], "
                        "relationships:[{from_name, to_name, relation_type, note?}], "
                        "timeline_events:[{title, event_time?, event_summary?}], "
                        "foreshadow_updates:[{plot_id?, plot_text, stage, note?}]。"
                    ),
                },
                "summary": {"type": "string"},
            },
            "required": ["target"],
        },
    },
]


def get_tool_schemas_for_mode(execution_mode: str) -> list[dict[str, Any]]:
    if execution_mode == "consult":
        return list(READ_TOOL_SCHEMAS)
    return [*READ_TOOL_SCHEMAS, *WRITE_TOOL_SCHEMAS]


def partner_capabilities_summary() -> list[dict[str, Any]]:
    """返回面向作者展示的全项目权限清单（用于「上下文与权限」弹层）。"""
    return [
        {"group": "全书检索与读取", "scope": "所有模式可用", "items": ["全文搜索（FTS5）", "项目档案与禁词", "总纲/卷纲/阶段/章纲", "正文段落与修订历史", "设定卡/状态/关系网/伏笔/时间线/Wiki", "实时一致性与审稿检查"]},
        {"group": "构思与大纲设定", "scope": "改模式提案 / 执行模式自动(可撤销)", "items": ["修改立项与文风禁词", "新建/更新/重排/实体化大纲", "新建/增量更新设定卡与人物状态", "编辑 Wiki 笔记与关系图谱", "登记伏笔、时间线与记忆"]},
        {"group": "正文修改与章节管理", "scope": "改模式提案 / 执行模式可撤销写入", "items": ["新建章节与修改章节元信息", "精确局部改写正文句段", "章末续写追加", "全书小范围替换（≤20处且≤3章）"]},
        {"group": "高风险操作保护", "scope": "任何模式均强制确认", "items": ["整章重写覆盖", "删除章节/大纲/笔记/关系", "归档设定卡", "大范围全书批量替换"]},
    ]


# ---------------------------------------------------------------------------
# 2. 三层正文补丁定位（剥离行号前缀）
# ---------------------------------------------------------------------------

def locate_prose_patch(
    body: str,
    old_text: str,
    context_before: str = "",
    context_after: str = "",
) -> dict[str, Any]:
    source = str(body or "")
    target = strip_line_number_prefixes(str(old_text or ""))
    before = strip_line_number_prefixes(str(context_before or ""))
    after = strip_line_number_prefixes(str(context_after or ""))
    if not target:
        return {"found": False, "tier": 0, "start": -1, "end": -1, "score": 0.0}

    # Tier 1: 精确子串匹配（多处命中时用前后文消歧）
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

    # Tier 2: 前后文锚定切片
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

    # Tier 3: 规范化滑动窗口模糊匹配（有界防卡顿）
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
        old_text = strip_line_number_prefixes(str(item.get("old_text") or item.get("original") or "")).strip()
        new_raw = item.get("new_text") if "new_text" in item else item.get("replacement", "")
        new_text = strip_line_number_prefixes(str(new_raw if new_raw is not None else ""))
        reason = str(item.get("reason") or item.get("rationale") or "").strip()[:300]
        if not old_text or old_text == new_text:
            continue
        ctx_before = strip_line_number_prefixes(str(item.get("context_before") or ""))
        ctx_after = strip_line_number_prefixes(str(item.get("context_after") or ""))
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


# ---------------------------------------------------------------------------
# 3. 5 个只读工具统一执行器（含旧名别名）
# ---------------------------------------------------------------------------

def _review_ts_sort_key(raw_ts: Any) -> tuple[float, str]:
    s = str(raw_ts or "").strip()
    if not s:
        return (0.0, "")
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return (dt.timestamp(), s)
    except Exception:
        return (0.0, s)


def _read_latest_review(conn: sqlite3.Connection, pid: str, bid: str, chapter_id: str) -> dict[str, Any] | None:
    if not chapter_id:
        return None
    sr_item: dict[str, Any] | None = None
    try:
        row = conn.execute(
            "SELECT id, payload_json, updated_at FROM app_story_review "
            "WHERE project_id=? AND branch_id=? AND chapter_id=? ORDER BY rowid DESC LIMIT 1",
            (pid, bid, chapter_id),
        ).fetchone()
        if row:
            parsed = _json_loads(row["payload_json"], {})
            if isinstance(parsed, dict) and parsed:
                sr_item = {"source": "story_review", "id": str(row["id"]), "updated_at": str(row["updated_at"] or ""), "data": parsed}
    except sqlite3.DatabaseError:
        sr_item = None
    meta_item: dict[str, Any] | None = None
    try:
        meta = conn.execute(
            "SELECT review_status, review_json, reviewed_at FROM app_chapter_meta WHERE chapter_id=?",
            (chapter_id,),
        ).fetchone()
        if meta and meta["review_json"] and meta["review_json"] != "{}":
            parsed_m = _json_loads(meta["review_json"], {})
            if isinstance(parsed_m, dict) and parsed_m:
                meta_item = {"source": "chapter_meta", "updated_at": str(meta["reviewed_at"] or ""), "data": parsed_m}
    except sqlite3.DatabaseError:
        meta_item = None
    if meta_item and sr_item:
        if _review_ts_sort_key(meta_item["updated_at"]) >= _review_ts_sort_key(sr_item["updated_at"]):
            sr_data = sr_item["data"]
            raw_findings = sr_data.get("findings")
            if isinstance(raw_findings, list) and raw_findings:
                sr_issues = [
                    f for f in raw_findings
                    if isinstance(f, Mapping) and str(f.get("status") or "pending").lower() in {"pending", "needs_revision"}
                ]
            else:
                sr_issues = sr_data.get("issues") or sr_data.get("blocking") or []
            if isinstance(sr_issues, list) and sr_issues:
                merged_data = dict(meta_item["data"])
                warns = list(merged_data.get("warnings") or []) if isinstance(merged_data.get("warnings"), list) else []
                warns.append(f"另有较早语义审稿记录存在 {len(sr_issues)} 项提醒")
                merged_data["warnings"] = warns
                return {**meta_item, "data": merged_data}
            return meta_item
        return sr_item
    return meta_item or sr_item


def execute_read_tool(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    raw_name: str,
    args: Mapping[str, Any],
    default_chapter_id: str,
) -> dict[str, Any]:
    alias_map = {
        "search_materials": "search_project",
        "get_material_detail": "read_entity",
        "get_chapter_excerpt": "read_chapter_text",
        "get_latest_review": "run_quality_check",
    }
    name = alias_map.get(raw_name, raw_name)
    if raw_name == "get_latest_review":
        args = {"check_type": "latest_review", **dict(args)}

    # --- Tool 1: search_project ---
    if name == "search_project":
        query = str(args.get("query") or "").strip()
        kind = str(args.get("kind") or "all").strip().lower()
        try:
            limit = max(1, min(40, int(args.get("limit") or 16)))
        except (TypeError, ValueError):
            limit = 16
        hits: list[dict[str, Any]] = []
        seen_keys: set[tuple[str, str]] = set()

        def _push(h_kind: str, h_id: str, title: str, snippet: str, extra: dict[str, Any] | None = None) -> None:
            key = (h_kind, h_id)
            if key in seen_keys or len(hits) >= limit:
                return
            seen_keys.add(key)
            item: dict[str, Any] = {"kind": h_kind, "id": h_id, "title": title, "snippet": snippet[:220]}
            if extra:
                item.update(extra)
            hits.append(item)

        # 优先调用 FTS5 全文检索（含章节/实体/伏笔/时间线/记忆等）
        if query and hasattr(service, "search_rows"):
            try:
                fts_kind_map = {"chapter": "chapter", "record": "record", "plot": "plot", "timeline": "timeline", "memory": "memory"}
                fts_filters = {"kind": fts_kind_map[kind]} if kind in fts_kind_map else None
                for row in service.search_rows(conn, query, limit=limit, filters=fts_filters):
                    rk = str(row.get("kind") or "")
                    if kind != "all" and kind in fts_kind_map and rk != fts_kind_map[kind]:
                        continue
                    _push(
                        rk or "item",
                        str(row.get("id") or ""),
                        str(row.get("title") or ""),
                        str(row.get("snippet") or row.get("text") or ""),
                        {"source_chapter_id": row.get("source_chapter_id") or ""},
                    )
            except Exception:
                pass

        q_low = query.lower()
        if kind in {"all", "record"} and len(hits) < limit:
            for r in load_records(conn, pid):
                hay = f"{r['name']} {r['type']} {' '.join(r['aliases'])} {r['description']}".lower()
                if not q_low or q_low in hay:
                    _push("record", r["id"], r["name"], r["description"][:180], {"type": r["type"]})
        if kind in {"all", "outline"} and len(hits) < limit:
            bp = (service.workspace.blueprint_row(conn, pid, bid).get("blueprint") or {})
            meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
            for v in (bp.get("volumes") or []):
                if not isinstance(v, Mapping):
                    continue
                vid = str(v.get("id") or "")
                vtxt = f"{v.get('title') or ''} {v.get('summary') or ''}".lower()
                if not q_low or q_low in vtxt:
                    _push("volume", vid, str(v.get("title") or vid), str(v.get("summary") or "")[:180])
                for st in (meta["stages_by_volume"].get(vid) or []):
                    stxt = f"{st['stage_name']} {st['overview']} {st['analysis_thinking']}".lower()
                    if not q_low or q_low in stxt:
                        _push("stage", st["id"], st["stage_name"], st["overview"][:180], {"volume_id": vid})
                for pc in (v.get("chapters") or []):
                    if not isinstance(pc, Mapping):
                        continue
                    ptxt = f"{pc.get('title') or ''} {pc.get('goal') or ''} {pc.get('hook') or ''}".lower()
                    if not q_low or q_low in ptxt:
                        _push("chapter_plan", str(pc.get("id") or ""), str(pc.get("title") or ""), str(pc.get("goal") or "")[:180], {"volume_id": vid})
        if kind in {"all", "wiki"} and len(hits) < limit:
            try:
                wrows = conn.execute(
                    "SELECT id, title, note_type, markdown_body, tags_json FROM app_studio_wiki_note "
                    "WHERE project_id=? AND branch_id=? ORDER BY pinned DESC, updated_at DESC",
                    (pid, bid),
                ).fetchall()
                for wr in wrows:
                    hay = f"{wr['title']} {wr['note_type']} {wr['tags_json']} {wr['markdown_body']}".lower()
                    if not q_low or q_low in hay:
                        _push("wiki_note", str(wr["id"]), str(wr["title"]), str(wr["markdown_body"] or "")[:180], {"note_type": str(wr["note_type"] or "")})
            except sqlite3.DatabaseError:
                pass
        if kind in {"all", "chapter"} and len(hits) < limit:
            for ch in service.chapter_rows(conn):
                body = str(ch.get("body") or "")
                ctitle = str(ch.get("title") or "")
                if not q_low or q_low in ctitle.lower() or q_low in body.lower():
                    pos = body.lower().find(q_low) if q_low else 0
                    snip = body[max(0, pos - 40):pos + 160] if pos >= 0 else body[:160]
                    _push("chapter", str(ch["id"]), ctitle, snip)
        if kind in {"all", "plot"} and len(hits) < limit:
            try:
                prows = conn.execute(
                    "SELECT id, stage, text FROM app_plot_item WHERE project_id=? AND branch_id=? AND archived=0",
                    (pid, bid),
                ).fetchall()
                for pr in prows:
                    if not q_low or q_low in str(pr["text"] or "").lower():
                        _push("plot", str(pr["id"]), f"[{pr['stage']}] {str(pr['text'])[:40]}", str(pr["text"] or ""))
            except sqlite3.DatabaseError:
                pass
        if kind in {"all", "timeline"} and len(hits) < limit:
            try:
                trows = conn.execute(
                    "SELECT id, title, event_time, summary FROM app_timeline_event WHERE project_id=? AND branch_id=? ORDER BY ordinal ASC",
                    (pid, bid),
                ).fetchall()
                for tr in trows:
                    hay = f"{tr['title']} {tr['event_time']} {tr['summary']}".lower()
                    if not q_low or q_low in hay:
                        _push("timeline", str(tr["id"]), str(tr["title"]), f"{tr['event_time']} {tr['summary']}")
            except sqlite3.DatabaseError:
                pass
        return {
            "ok": True,
            "summary": f"找到 {len(hits)} 条相关资料" if hits else f"未找到与「{query}」匹配的资料",
            "result": {"query": query, "kind": kind, "count": len(hits), "hits": hits},
        }

    # --- Tool 2: read_entity ---
    if name == "read_entity":
        kind = str(args.get("kind") or "record").strip().lower()
        target = str(args.get("id") or args.get("id_or_name") or args.get("name") or "").strip()

        if kind == "project_profile":
            proj = conn.execute(
                "SELECT p.id, p.name, COALESCE(m.genre,'') AS genre, COALESCE(m.summary,'') AS summary, "
                "COALESCE(m.goal,50000) AS goal, COALESCE(m.book_status,'writing') AS book_status "
                "FROM project p LEFT JOIN app_project_meta m ON m.project_id=p.id WHERE p.id=?",
                (pid,),
            ).fetchone()
            prof = None
            try:
                prof = conn.execute(
                    "SELECT * FROM app_studio_project_profile WHERE project_id=?",
                    (pid,),
                ).fetchone()
            except sqlite3.DatabaseError:
                pass
            voice = None
            try:
                voice = conn.execute(
                    "SELECT sample_text, banned_words_json, style_preset FROM app_studio_voice_profile WHERE project_id=?",
                    (pid,),
                ).fetchone()
            except sqlite3.DatabaseError:
                pass
            prof_keys = set(prof.keys()) if prof else set()
            from . import moyu_studio_ext as _mext_rp
            ch_props = _mext_rp._read_project_charter(conn, pid, bid) or {}
            tc_val = int(prof["target_chapters"] or 0) if prof else 0
            if tc_val <= 0:
                tc_val = _mext_rp._safe_studio_int(ch_props.get("target_chapters"), 0)
            tv_val = int(prof["total_volumes"] or 0) if ("total_volumes" in prof_keys and prof["total_volumes"] is not None) else 0
            if tv_val <= 0:
                tv_val = _mext_rp._safe_studio_int(ch_props.get("total_volumes"), 0)
            wpc_val = int(prof["words_per_chapter"] or 0) if ("words_per_chapter" in prof_keys and prof["words_per_chapter"] is not None) else 0
            if wpc_val <= 0:
                wpc_val = _mext_rp._safe_studio_int(ch_props.get("words_per_chapter"), 0)
            res_obj = {
                "project_id": pid,
                "title": str(proj["name"]) if proj else "",
                "genre": str(proj["genre"]) if proj else "",
                "summary": str(proj["summary"]) if proj else "",
                "goal": int(proj["goal"]) if proj else 50000,
                "book_status": str(proj["book_status"]) if proj else "writing",
                "channel": str(prof["channel"]) if prof else str(ch_props.get("channel") or ""),
                "platform": str(prof["platform"]) if prof else str(ch_props.get("platform") or ""),
                "pov": str(prof["pov"]) if prof else str(ch_props.get("pov") or ""),
                "protagonist": str(prof["protagonist"]) if prof else str(ch_props.get("protagonist_name") or ""),
                "target_chapters": tc_val,
                "total_volumes": tv_val,
                "words_per_chapter": wpc_val,
                "tags": _json_loads(prof["tags_json"], []) if prof else list(ch_props.get("tropes") or []),
                "voice_profile": {
                    "style_preset": str(voice["style_preset"]) if voice else "",
                    "banned_words": _json_loads(voice["banned_words_json"], []) if voice else [],
                    "sample_text": str(voice["sample_text"] or "")[:1200] if voice else "",
                },
            }
            return {"ok": True, "summary": f"已读取作品档案《{res_obj['title']}》", "result": res_obj}

        if kind == "voice_profile":
            voice = None
            has_ext_cols = False
            try:
                voice = conn.execute(
                    "SELECT sample_text, banned_words_json, style_preset, preset_id, platform_override, "
                    "renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note, updated_at "
                    "FROM app_studio_voice_profile WHERE project_id=?",
                    (pid,),
                ).fetchone()
                has_ext_cols = True
            except sqlite3.DatabaseError:
                try:
                    voice = conn.execute(
                        "SELECT sample_text, banned_words_json, style_preset, updated_at FROM app_studio_voice_profile WHERE project_id=?",
                        (pid,),
                    ).fetchone()
                except sqlite3.DatabaseError:
                    pass
            res_obj = {
                "style_preset": str(voice["style_preset"]) if voice else "",
                "preset_id": str(voice["preset_id"]) if (voice and has_ext_cols) else "",
                "platform_override": str(voice["platform_override"]) if (voice and has_ext_cols) else "",
                "renwei_enabled": bool(int(voice["renwei_enabled"]) if voice["renwei_enabled"] is not None else 1) if (voice and has_ext_cols) else True,
                "auto_temp_enabled": bool(int(voice["auto_temp_enabled"]) if voice["auto_temp_enabled"] is not None else 1) if (voice and has_ext_cols) else True,
                "anti_ai_enabled": bool(int(voice["anti_ai_enabled"]) if voice["anti_ai_enabled"] is not None else 1) if (voice and has_ext_cols) else True,
                "style_note": str(voice["style_note"] or "") if (voice and has_ext_cols) else "",
                "banned_words": _json_loads(voice["banned_words_json"], []) if voice else [],
                "sample_text": str(voice["sample_text"] or "")[:2400] if voice else "",
            }
            return {"ok": True, "summary": f"已读取文风与禁词表（{len(res_obj['banned_words'])} 个禁词）", "result": res_obj}

        if kind == "chapters_overview":
            chs_all = service.chapter_rows(conn)
            off_raw = args.get("offset")
            lim_raw = args.get("limit")
            offset_i = max(0, _safe_int(off_raw, 0))
            limit_i = max(1, min(60, _safe_int(lim_raw, 50)))
            sliced = chs_all[offset_i:offset_i + limit_i]
            items = [
                {
                    "ordinal": idx_o,
                    "id": str(c.get("id") or ""),
                    "title": str(c.get("title") or ""),
                    "status": str(c.get("status") or ""),
                    "volume_id": str(c.get("volume_id") or ""),
                    "plan_id": str(c.get("plan_id") or ""),
                    "chars": len(re.sub(r"\s+", "", str(c.get("body") or ""))),
                    "chapter_goal": str(c.get("chapter_goal") or "")[:64],
                }
                for idx_o, c in enumerate(sliced, offset_i + 1)
            ]
            has_more = (offset_i + len(items)) < len(chs_all)
            return {
                "ok": True,
                "summary": f"已批量读取第 {offset_i + 1}-{offset_i + len(items)}/{len(chs_all)} 个正文章节元信息" if items else f"全书共 {len(chs_all)} 个正文章节",
                "result": {
                    "total_chapters": len(chs_all),
                    "offset": offset_i,
                    "limit": limit_i,
                    "has_more": has_more,
                    "chapters": items,
                },
            }

        if kind == "recycle_bin":
            rows = conn.execute(
                "SELECT n.id, n.title, n.ordinal, d.deleted_at, d.reason "
                "FROM app_deleted_node d JOIN document_node n ON n.id=d.chapter_id "
                "WHERE n.project_id=? AND n.branch_id=? ORDER BY d.deleted_at DESC",
                (pid, bid),
            ).fetchall()
            items = [dict(r) for r in rows]
            return {"ok": True, "summary": f"回收站共有 {len(items)} 个已删除章节", "result": {"deleted_chapters": items}}

        bp = (service.workspace.blueprint_row(conn, pid, bid).get("blueprint") or {})
        meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)

        if kind == "book_master":
            return {
                "ok": True,
                "summary": "已读取全书总纲与立项约定",
                "result": {
                    "genre": bp.get("genre", ""),
                    "tone": bp.get("tone", ""),
                    "audience": bp.get("audience", ""),
                    "premise": bp.get("premise", ""),
                    "outline": bp.get("outline", ""),
                    "contract": bp.get("contract", ""),
                    "volume_count": len(bp.get("volumes") or []),
                },
            }

        if kind == "record":
            recs = load_records(conn, pid, include_archived=True)
            rec = next((r for r in recs if r["id"] == target or r["name"] == target), None)
            if not rec:
                suggestions = [f"{r['name']}({r['id']})" for r in recs[:12]]
                return {"ok": False, "summary": f"未找到设定卡「{target}」", "result": {"error": "not_found", "available_records": suggestions}}
            scope = {}
            try:
                scope = service.records_store.read_scope(conn, rec["id"])
            except Exception:
                pass
            states = [
                {
                    "id": str(r["id"]),
                    "attribute": str(r["attribute"]),
                    "value": _json_loads(r["value_json"], r["value_json"]),
                    "valid_start": str(r["valid_start"] or ""),
                    "valid_end": str(r["valid_end"] or ""),
                }
                for r in conn.execute(
                    "SELECT id, attribute, value_json, valid_start, valid_end FROM character_state "
                    "WHERE project_id=? AND branch_id=? AND entity_id=? ORDER BY rowid DESC LIMIT 20",
                    (pid, bid, rec["id"]),
                ).fetchall()
            ]
            return {
                "ok": True,
                "summary": f"已读取设定卡《{rec['name']}》（{len(rec['description'])} 字，{len(states)} 条状态）",
                "jump": {"kind": "record", "recordId": rec["id"]},
                "result": {**rec, "scope": scope, "character_states": states},
            }

        if kind == "volume":
            vols = [v for v in (bp.get("volumes") or []) if isinstance(v, Mapping)]
            v = next((x for x in vols if str(x.get("id") or "") == target or str(x.get("title") or "") == target), None)
            if not v:
                return {
                    "ok": False,
                    "summary": f"未找到分卷「{target}」",
                    "result": {"error": "not_found", "available_volumes": [{"id": str(x.get("id") or ""), "title": str(x.get("title") or "")} for x in vols]},
                }
            vid = str(v.get("id") or "")
            guide_defaults = {
                "volume_id": vid,
                "main_target": "",
                "climax_goal": "",
                "branch_lines": [],
                "target_entity_snapshot": [],
                "core_conflict": "",
                "emotional_rhythm": "",
                "common_sense": [],
                "cognitive_taboos": [],
                "volume_rules": [],
                "negative_style_bans": [],
                "rolling_recap_text": "",
                "stage_count_hint": 4,
                "compiled_guide_text": "",
            }
            guide_full = {**guide_defaults, **(meta["volume_guides"].get(vid) or {})}
            stages_list = meta["stages_by_volume"].get(vid) or []
            return {
                "ok": True,
                "summary": f"已读取卷纲《{v.get('title') or vid}》",
                "jump": {"kind": "volume", "id": vid},
                "result": {"guide": guide_full, "stages": stages_list, "volume": dict(v)},
            }

        if kind == "stage":
            for vid, slist in meta["stages_by_volume"].items():
                for st in slist:
                    if st["id"] == target or st["stage_name"] == target:
                        return {
                            "ok": True,
                            "summary": f"已读取阶段《{st['stage_name']}》",
                            "jump": {"kind": "stage", "volumeId": vid, "stageId": st["id"]},
                            "result": {**st, "volume_id": vid},
                        }
            return {"ok": False, "summary": f"未找到阶段「{target}」", "result": {"error": "not_found"}}

        if kind == "chapter_plan":
            for v in (bp.get("volumes") or []):
                if not isinstance(v, Mapping):
                    continue
                vid = str(v.get("id") or "")
                for pc in (v.get("chapters") or []):
                    if isinstance(pc, Mapping) and (str(pc.get("id") or "") == target or str(pc.get("title") or "") == target):
                        pid_c = str(pc.get("id") or "")
                        return {
                            "ok": True,
                            "summary": f"已读取章纲《{pc.get('title') or target}》",
                            "jump": {"kind": "chapter_plan", "volumeId": vid, "planId": pid_c},
                            "result": {"volume_id": vid, "plan": dict(pc), "ext": meta["chapter_plan_exts"].get(pid_c) or {}},
                        }
            return {"ok": False, "summary": f"未找到章纲「{target}」", "result": {"error": "not_found"}}

        if kind == "chapter":
            chapters = service.chapter_rows(conn)
            ch = next((c for c in chapters if str(c.get("id") or "") == target or str(c.get("title") or "") == target), None)
            if not ch:
                return {
                    "ok": False,
                    "summary": f"未找到章节「{target}」",
                    "result": {"error": "not_found", "available_chapters": [{"id": str(c["id"]), "title": str(c.get("title") or "")} for c in chapters[:30]]},
                }
            body = str(ch.get("body") or "")
            return {
                "ok": True,
                "summary": f"已读取章节《{ch.get('title')}》（{_char_count(body)} 字）",
                "jump": {"kind": "chapter", "chapterId": str(ch["id"])},
                "result": {
                    "id": str(ch["id"]),
                    "title": str(ch.get("title") or ""),
                    "status": str(ch.get("status") or "草稿"),
                    "volume_id": str(ch.get("volume_id") or ""),
                    "plan_id": str(ch.get("plan_id") or ""),
                    "chapter_goal": str(ch.get("chapter_goal") or ""),
                    "pov": str(ch.get("pov") or ""),
                    "hook": str(ch.get("hook") or ""),
                    "recap": str(ch.get("recap") or ""),
                    "next_brief": str(ch.get("next_brief") or ""),
                    "word_count": len(re.sub(r"\s+", "", body)),
                    "excerpt": body[:4500],
                },
            }

        if kind == "wiki_note":
            try:
                wr = conn.execute(
                    "SELECT * FROM app_studio_wiki_note WHERE project_id=? AND branch_id=? AND (id=? OR title=? OR slug=?) LIMIT 1",
                    (pid, bid, target, target, target),
                ).fetchone()
            except sqlite3.DatabaseError:
                wr = None
            if not wr:
                return {"ok": False, "summary": f"未找到 Wiki 笔记「{target}」", "result": {"error": "not_found"}}
            return {
                "ok": True,
                "summary": f"已读取 Wiki 笔记《{wr['title']}》",
                "result": {
                    "id": str(wr["id"]),
                    "title": str(wr["title"]),
                    "note_type": str(wr["note_type"] or ""),
                    "aliases": _json_loads(wr["aliases_json"], []),
                    "tags": _json_loads(wr["tags_json"], []),
                    "properties": _json_loads(wr["properties_json"], {}),
                    "markdown_body": str(wr["markdown_body"] or ""),
                    "outlinks": _json_loads(wr["outlinks_json"], []),
                    "pinned": bool(wr["pinned"]),
                },
            }

        return {"ok": False, "summary": f"不支持的资料类型：{kind}", "result": {"error": "invalid_kind"}}

    # --- Tool 3: read_chapter_text ---
    if name == "read_chapter_text":
        cid = str(args.get("chapter_id") or default_chapter_id or "").strip()
        chapters = service.chapter_rows(conn)
        ch = next((c for c in chapters if str(c.get("id") or "") == cid or (cid and str(c.get("title") or "") == cid)), None)
        if not ch:
            return {
                "ok": False,
                "summary": f"未找到章节「{cid}」",
                "result": {
                    "error": "chapter_not_found",
                    "hint": "请使用下方有效 chapter_id 重新调用",
                    "available_chapters": [{"id": str(c["id"]), "title": str(c.get("title") or "")} for c in chapters[:40]],
                },
            }
        cid = str(ch["id"])
        body = str(ch.get("body") or "")
        lines = body.splitlines()
        query = str(args.get("query") or "").strip()
        try:
            start_ln = max(1, int(args.get("start_line") or 1))
        except (TypeError, ValueError):
            start_ln = 1
        try:
            end_ln = max(start_ln, int(args.get("end_line") or (start_ln + 80)))
        except (TypeError, ValueError):
            end_ln = start_ln + 80
        if query:
            hit_idx = next((i for i, ln in enumerate(lines) if query in ln), None)
            if hit_idx is not None:
                start_ln = max(1, hit_idx - 6 + 1)
                end_ln = min(len(lines), hit_idx + 35 + 1)
        sliced = lines[start_ln - 1:end_ln]
        clean_excerpt = "\n".join(sliced)[:6500]
        res_payload: dict[str, Any] = {
            "chapter_id": cid,
            "title": str(ch.get("title") or ""),
            "total_lines": len(lines),
            "line_range": f"{start_ln}-{min(end_ln, len(lines))}",
            "word_count": len(re.sub(r"\s+", "", body)),
            "recap": str(ch.get("recap") or ""),
            "next_brief": str(ch.get("next_brief") or ""),
            "excerpt": clean_excerpt,
            "note": "excerpt 为干净正文（不含行号前缀），调用 edit_chapter_prose 时请直接逐字摘录其中的句段。",
        }
        if args.get("include_revisions"):
            revs = conn.execute(
                "SELECT id, operation, created_at, length(canonical_text) AS bytes_len "
                "FROM document_revision WHERE document_node_id=? AND branch_id=? ORDER BY rowid DESC LIMIT 10",
                (cid, bid),
            ).fetchall()
            res_payload["revisions"] = [dict(r) for r in revs]
        return {
            "ok": True,
            "summary": f"已查阅《{ch.get('title')}》第 {start_ln}–{min(end_ln, len(lines))} 行",
            "jump": {"kind": "chapter", "chapterId": cid},
            "result": res_payload,
        }

    # --- Tool 4: query_world_ledger ---
    if name == "query_world_ledger":
        kind = str(args.get("kind") or "all").strip().lower()
        ent_filter = str(args.get("entity_name") or "").strip().lower()
        try:
            limit = max(1, min(60, int(args.get("limit") or 30)))
        except (TypeError, ValueError):
            limit = 30
        out: dict[str, Any] = {}
        if kind in {"all", "character_states"}:
            rows = conn.execute(
                "SELECT cs.id, e.canonical_name AS entity_name, cs.attribute, cs.value_json, cs.valid_start "
                "FROM character_state cs JOIN entity e ON e.id = cs.entity_id "
                "WHERE cs.project_id=? AND cs.branch_id=? AND (cs.valid_end IS NULL OR cs.valid_end='') "
                "ORDER BY cs.rowid DESC LIMIT ?",
                (pid, bid, limit),
            ).fetchall()
            out["character_states"] = [
                {"id": str(r["id"]), "entity": str(r["entity_name"]), "attribute": str(r["attribute"]), "value": _json_loads(r["value_json"], r["value_json"])}
                for r in rows
                if not ent_filter or ent_filter in str(r["entity_name"]).lower()
            ]
        if kind in {"all", "relationships"}:
            rows = conn.execute(
                "SELECT r.id, ef.canonical_name AS from_name, et.canonical_name AS to_name, r.relation_type, r.note "
                "FROM app_story_relation r "
                "JOIN entity ef ON ef.id = r.from_entity_id JOIN entity et ON et.id = r.to_entity_id "
                "WHERE r.project_id=? AND r.branch_id=? AND r.status != 'archived' ORDER BY r.rowid DESC LIMIT ?",
                (pid, bid, limit),
            ).fetchall()
            out["relationships"] = [
                {"id": str(r["id"]), "from": str(r["from_name"]), "to": str(r["to_name"]), "relation_type": str(r["relation_type"]), "note": str(r["note"] or "")}
                for r in rows
                if not ent_filter or ent_filter in str(r["from_name"]).lower() or ent_filter in str(r["to_name"]).lower()
            ]
        if kind in {"all", "foreshadowing"}:
            rows = conn.execute(
                "SELECT id, stage, text, updated_at FROM app_plot_item "
                "WHERE project_id=? AND branch_id=? AND archived=0 ORDER BY rowid DESC LIMIT ?",
                (pid, bid, limit),
            ).fetchall()
            out["foreshadowing"] = [dict(r) for r in rows]
        if kind in {"all", "timeline"}:
            rows = conn.execute(
                "SELECT id, title, event_time, chapter_id, summary, status, ordinal "
                "FROM app_timeline_event WHERE project_id=? AND branch_id=? ORDER BY ordinal ASC LIMIT ?",
                (pid, bid, limit),
            ).fetchall()
            out["timeline"] = [dict(r) for r in rows]
        if kind in {"all", "memory"}:
            rows = conn.execute(
                "SELECT id, kind, payload_json, status, confidence FROM candidate_memory "
                "WHERE project_id=? AND branch_id=? AND status IN ('candidate','accepted') ORDER BY rowid DESC LIMIT ?",
                (pid, bid, limit),
            ).fetchall()
            out["memory"] = [
                {"id": str(r["id"]), "kind": str(r["kind"]), "status": str(r["status"]), "payload": _json_loads(r["payload_json"], {})}
                for r in rows
            ]
        if kind in {"all", "wiki_graph"}:
            try:
                wrows = conn.execute(
                    "SELECT id, title, note_type, tags_json, pinned FROM app_studio_wiki_note "
                    "WHERE project_id=? AND branch_id=? ORDER BY pinned DESC, updated_at DESC LIMIT ?",
                    (pid, bid, limit),
                ).fetchall()
                out["wiki_notes"] = [
                    {"id": str(r["id"]), "title": str(r["title"]), "note_type": str(r["note_type"]), "tags": _json_loads(r["tags_json"], []), "pinned": bool(r["pinned"])}
                    for r in wrows
                ]
            except sqlite3.DatabaseError:
                out["wiki_notes"] = []
        total = sum(len(v) for v in out.values() if isinstance(v, list))
        return {"ok": True, "summary": f"已读取全书台账共 {total} 条记录", "result": out}

    # --- Tool 5: run_quality_check ---
    if name == "run_quality_check":
        ctype = str(args.get("check_type") or "consistency").strip().lower()
        cid = str(args.get("chapter_id") or default_chapter_id or "").strip()

        if ctype == "latest_review":
            rev = _read_latest_review(conn, pid, bid, cid)
            if not rev:
                return {"ok": True, "summary": "本章暂无历史审稿报告", "result": {"found": False, "chapter_id": cid}}
            return {"ok": True, "summary": "已读取本章最新审稿报告", "result": {"found": True, "review": rev}}

        if ctype == "replace_preview":
            find_text = str(args.get("find_text") or "")
            if not find_text:
                return {"ok": False, "summary": "请提供要预览查找的 find_text", "result": {"error": "missing_find_text"}}
            matches: list[dict[str, Any]] = []
            total_hits = 0
            for ch in service.chapter_rows(conn):
                body = str(ch.get("body") or "")
                cnt = body.count(find_text)
                if cnt > 0:
                    total_hits += cnt
                    pos = body.find(find_text)
                    matches.append({
                        "chapter_id": str(ch["id"]),
                        "title": str(ch.get("title") or ""),
                        "count": cnt,
                        "sample": body[max(0, pos - 24):pos + len(find_text) + 32],
                    })
            return {
                "ok": True,
                "summary": f"全书共命中 {total_hits} 处（涉及 {len(matches)} 章）",
                "result": {"find_text": find_text, "total_hits": total_hits, "chapter_count": len(matches), "chapters": matches},
            }

        if ctype == "book_health":
            chapters = service.chapter_rows(conn)
            recs = load_records(conn, pid)
            unpaid = conn.execute(
                "SELECT COUNT(*) FROM app_plot_item WHERE project_id=? AND branch_id=? AND archived=0 AND stage IN ('setup','develop')",
                (pid, bid),
            ).fetchone()[0]
            empty_ch = [str(c.get("title") or c["id"]) for c in chapters if len(re.sub(r"\s+", "", str(c.get("body") or ""))) < 50]
            total_words = sum(len(re.sub(r"\s+", "", str(c.get("body") or ""))) for c in chapters)
            return {
                "ok": True,
                "summary": f"全书共 {len(chapters)} 章 {total_words} 字 · {len(recs)} 设定卡 · {unpaid} 条待收伏笔",
                "result": {
                    "chapter_count": len(chapters),
                    "total_words": total_words,
                    "record_count": len(recs),
                    "unpaid_foreshadows": int(unpaid),
                    "empty_or_short_chapters": empty_ch[:15],
                },
            }

        # consistency：实时检测本章禁词命中、空章、死亡角色复出与未收伏笔提醒
        findings: list[dict[str, Any]] = []
        chapters = service.chapter_rows(conn)
        target_ch = next((c for c in chapters if str(c["id"]) == cid), None) if cid else None
        body = str((target_ch or {}).get("body") or "")
        # 1. 文风禁词检测
        try:
            vrow = conn.execute("SELECT banned_words_json FROM app_studio_voice_profile WHERE project_id=?", (pid,)).fetchone()
            banned = _json_loads(vrow["banned_words_json"], []) if vrow else []
            for bw in banned:
                w = str(bw or "").strip()
                if w and w in body:
                    findings.append({"severity": "warn", "type": "banned_word", "detail": f"正文命中禁词「{w}」共 {body.count(w)} 次"})
        except sqlite3.DatabaseError:
            pass
        # 2. 已死亡/退场人物检测
        if body:
            dead_rows = conn.execute(
                "SELECT e.canonical_name, cs.attribute, cs.value_json FROM character_state cs "
                "JOIN entity e ON e.id=cs.entity_id "
                "WHERE cs.project_id=? AND cs.branch_id=? AND (cs.valid_end IS NULL OR cs.valid_end='')",
                (pid, bid),
            ).fetchall()
            for dr in dead_rows:
                val_s = str(_json_loads(dr["value_json"], dr["value_json"]))
                ename = str(dr["canonical_name"] or "")
                if ename and any(k in val_s for k in ("死亡", "已死", "身亡", "阵亡")) and ename in body:
                    findings.append({
                        "severity": "high",
                        "type": "character_state_conflict",
                        "detail": f"人物「{ename}」当前状态为「{val_s}」，但本章正文出现其姓名，请确认是否为回忆/提及而非吃书复活。",
                    })
        # 3. 待回收伏笔
        unpaid_rows = conn.execute(
            "SELECT id, stage, text FROM app_plot_item "
            "WHERE project_id=? AND branch_id=? AND archived=0 AND stage IN ('setup','develop') ORDER BY rowid ASC LIMIT 12",
            (pid, bid),
        ).fetchall()
        rev = _read_latest_review(conn, pid, bid, cid) if cid else None
        return {
            "ok": True,
            "summary": f"实时体检完成：{len(findings)} 项提醒 · {len(unpaid_rows)} 条待收伏笔",
            "result": {
                "chapter_id": cid,
                "findings": findings,
                "unpaid_foreshadows": [dict(r) for r in unpaid_rows],
                "latest_review": rev["data"] if rev else None,
            },
        }

    return {"ok": False, "summary": f"未知只读工具：{raw_name}", "result": {"error": "unknown_tool"}}


# ---------------------------------------------------------------------------
# 4. 写操作规范化、字段白名单别名对齐与风险等级判定（绝不静默丢字段或盲回退！）
# ---------------------------------------------------------------------------

_PROJECT_PROFILE_KEYS = frozenset({
    "title", "genre", "summary", "goal", "book_status",
    "channel", "platform", "pov", "protagonist", "target_chapters", "total_volumes", "words_per_chapter",
    "tags", "cover_theme", "preset_id",
})
_PROJECT_PROFILE_ALIASES: dict[str, str] = {
    "name": "title", "book_title": "title", "project_name": "title",
    "description": "summary", "synopsis": "summary", "blurb": "summary", "intro": "summary",
    "word_goal": "goal", "target_words": "goal", "word_count_goal": "goal",
    "status": "book_status",
    "main_character": "protagonist", "lead": "protagonist",
    "perspective": "pov", "viewpoint": "pov",
    "chapters_goal": "target_chapters", "volumes_goal": "total_volumes", "chapter_words": "words_per_chapter",
}

def _safe_int(val: Any, default: int = 0) -> int:
    """安全解析模型传入的整数参数（兼容 '第3章'、'3'、None 等，绝不抛 ValueError 崩断 SSE）。"""
    if isinstance(val, bool) or val is None:
        return default
    if isinstance(val, int):
        return val
    if isinstance(val, float):
        return int(val)
    s = str(val).strip()
    if not s:
        return default
    m = re.search(r"-?\d+", s)
    if m:
        try:
            return int(m.group(0))
        except ValueError:
            return default
    return default


_VOICE_PROFILE_KEYS = frozenset({
    "sample_text", "banned_words", "style_preset",
    "preset_id", "platform_override", "renwei_enabled", "auto_temp_enabled", "anti_ai_enabled", "style_note",
})
_VOICE_PROFILE_ALIASES: dict[str, str] = {
    "banned": "banned_words", "forbidden_words": "banned_words", "ban_words": "banned_words",
    "preset": "preset_id", "style": "style_preset", "writing_style": "style_note", "note": "style_note",
    "sample": "sample_text", "voice_sample": "sample_text", "reference_text": "sample_text",
    "platform": "platform_override", "anti_ai": "anti_ai_enabled",
}

_BOOK_MASTER_KEYS = frozenset({"genre", "tone", "audience", "premise", "outline", "contract"})
_BOOK_MASTER_ALIASES: dict[str, str] = {
    "summary": "premise", "logline": "premise", "core_premise": "premise", "selling_point": "premise", "hook": "premise",
    "master_outline": "outline", "story_outline": "outline", "main_outline": "outline", "plot_outline": "outline",
    "rules": "contract", "conventions": "contract", "writing_contract": "contract", "agreement": "contract",
    "target_audience": "audience", "readers": "audience", "reader_group": "audience",
    "style": "tone", "atmosphere": "tone", "vibe": "tone",
    "category": "genre", "type": "genre",
}

_VOLUME_GUIDE_KEYS = frozenset({
    "main_target", "climax_goal", "branch_lines", "target_entity_snapshot",
    "core_conflict", "emotional_rhythm", "common_sense", "cognitive_taboos",
    "volume_rules", "negative_style_bans", "rolling_recap_text",
    "stage_count_hint", "compiled_guide_text",
})
_VOLUME_KEYS = frozenset({"title", "summary"}) | _VOLUME_GUIDE_KEYS
_VOLUME_ALIASES: dict[str, str] = {
    "name": "title", "volume_title": "title",
    "main_theme": "summary", "theme": "summary", "volume_summary": "summary", "outline": "summary",
    "overview": "summary", "synopsis": "summary", "description": "summary", "main_plot": "summary",
    "main_goal": "main_target", "volume_goal": "main_target", "goal": "main_target", "core_goal": "main_target", "target": "main_target",
    "climax": "climax_goal", "end_climax": "climax_goal", "volume_climax": "climax_goal", "final_climax": "climax_goal",
    "subplots": "branch_lines", "sub_plots": "branch_lines", "side_lines": "branch_lines", "branches": "branch_lines", "side_plots": "branch_lines",
    "volume_end_snapshot": "target_entity_snapshot", "end_snapshot": "target_entity_snapshot",
    "entity_snapshot": "target_entity_snapshot", "snapshot": "target_entity_snapshot",
    "state_snapshot": "target_entity_snapshot", "end_state": "target_entity_snapshot",
    "conflict": "core_conflict", "central_conflict": "core_conflict",
    "rhythm": "emotional_rhythm", "pacing": "emotional_rhythm", "cool_points": "emotional_rhythm",
    "world_common_sense": "common_sense", "world_rules": "common_sense",
    "taboos": "cognitive_taboos", "forbidden_knowledge": "cognitive_taboos",
    "rules": "volume_rules", "action_rules": "volume_rules",
    "bans": "negative_style_bans", "style_bans": "negative_style_bans", "negative_bans": "negative_style_bans", "banned_style": "negative_style_bans",
    "recap": "rolling_recap_text", "rolling_recap": "rolling_recap_text",
    "stages_count": "stage_count_hint", "stage_count": "stage_count_hint",
}
_VOLUME_WRITING_GUIDE_ALIASES = frozenset({"writing_guide", "guide", "style_guide", "volume_guide", "writing_rules"})

_STAGE_KEYS = frozenset({
    "stage_name", "start_chapter", "end_chapter", "pacing_role",
    "analysis_thinking", "overview", "target_entity_snapshot",
})
_STAGE_ALIASES: dict[str, str] = {
    "name": "stage_name", "title": "stage_name", "stage": "stage_name",
    "summary": "overview", "description": "overview", "goal": "overview", "plot": "overview",
    "thinking": "analysis_thinking", "analysis": "analysis_thinking", "author_thinking": "analysis_thinking",
    "snapshot": "target_entity_snapshot", "end_snapshot": "target_entity_snapshot", "entity_snapshot": "target_entity_snapshot",
    "pacing": "pacing_role", "role": "pacing_role",
    "start": "start_chapter", "end": "end_chapter",
}

_CHAPTER_PLAN_KEYS = frozenset({
    "title", "goal", "pov", "hook", "scenes",
    "featured_entities", "conflict_beat", "target_metrics",
})
_CHAPTER_PLAN_ALIASES: dict[str, str] = {
    "name": "title", "chapter_title": "title",
    "chapter_goal": "goal", "summary": "goal", "outline": "goal", "description": "goal",
    "end_hook": "hook", "cliffhanger": "hook",
    "beat": "conflict_beat", "beats": "conflict_beat", "conflict": "conflict_beat", "cool_beat": "conflict_beat",
    "entities": "featured_entities", "characters": "featured_entities", "featured_characters": "featured_entities", "cast": "featured_entities",
    "metrics": "target_metrics", "targets": "target_metrics", "progress": "target_metrics",
}

_CHAPTER_META_KEYS = frozenset({"title", "status", "chapter_goal", "pov", "hook", "recap", "next_brief"})
_CHAPTER_META_ALIASES: dict[str, str] = {
    "name": "title", "goal": "chapter_goal", "summary": "recap", "end_hook": "hook", "next": "next_brief",
}

_RECORD_KEYS = frozenset({"name", "type", "aliases", "description", "append_description", "scope"})
_RECORD_ALIASES: dict[str, str] = {
    "title": "name", "entity_name": "name",
    "kind": "type", "category": "type",
    "desc": "description", "content": "description", "detail": "description",
    "append": "append_description",
}

_OUTLINE_ENVELOPE_KEYS = frozenset({"target_kind", "action", "target_id", "volume_id", "order_ids", "changes", "summary"})


def _normalize_changes_map(
    raw: Mapping[str, Any],
    allowed_keys: frozenset[str],
    alias_map: Mapping[str, str],
    *,
    volume_mode: bool = False,
) -> tuple[dict[str, Any], list[str]]:
    """将模型提交的 changes 映射为严格规范字段名，并返回未被识别的非法字段列表。

    精确规范键优先于别名键；卷纲模式下支持 writing_guide 对象展开或映射至本卷动作铁律，
    并对列表型字段做入库同口径清洗，确保预览卡片与数据库写入 100% 一致。
    """
    normalized: dict[str, Any] = {}
    unknown: list[str] = []

    # 第一遍：先收精确规范键，保证精确键不被别名覆盖
    for raw_k, val in raw.items():
        if val is None:
            continue
        k = str(raw_k).strip()
        if k in allowed_keys:
            normalized[k] = val

    # 第二遍：处理别名与卷纲 writing_guide 特殊展开
    for raw_k, val in raw.items():
        if val is None:
            continue
        k = str(raw_k).strip()
        if k in allowed_keys:
            continue
        k_low = k.lower()
        if volume_mode and k_low in _VOLUME_WRITING_GUIDE_ALIASES:
            if isinstance(val, Mapping):
                sub_norm, sub_unk = _normalize_changes_map(val, allowed_keys, alias_map, volume_mode=False)
                for sk, sv in sub_norm.items():
                    if sk not in normalized:
                        normalized[sk] = sv
                unknown.extend(f"{k}.{u}" for u in sub_unk)
            else:
                target_slot = "compiled_guide_text" if "volume_rules" in normalized else "volume_rules"
                if target_slot not in normalized:
                    normalized[target_slot] = val
            continue
        canon = alias_map.get(k) or alias_map.get(k_low)
        if canon and canon in allowed_keys:
            if canon not in normalized:
                normalized[canon] = val
        else:
            unknown.append(k)

    # 第三遍：对卷纲/阶段/章纲的结构化列表字段做入库同口径规范化
    if volume_mode:
        if "branch_lines" in normalized:
            normalized["branch_lines"] = moyu_studio_outline._clean_branch_lines(normalized["branch_lines"])
        if "target_entity_snapshot" in normalized:
            normalized["target_entity_snapshot"] = moyu_studio_outline._clean_str_list(
                normalized["target_entity_snapshot"], max_items=20, max_len=240
            )
        if "common_sense" in normalized:
            normalized["common_sense"] = moyu_studio_outline._clean_str_list(
                normalized["common_sense"], max_items=8, max_len=140
            )
        if "cognitive_taboos" in normalized:
            normalized["cognitive_taboos"] = moyu_studio_outline._clean_str_list(
                normalized["cognitive_taboos"], max_items=8, max_len=140
            )
        if "volume_rules" in normalized:
            normalized["volume_rules"] = moyu_studio_outline._clean_str_list(
                normalized["volume_rules"], max_items=10, max_len=260
            )
        if "negative_style_bans" in normalized:
            normalized["negative_style_bans"] = moyu_studio_outline._clean_str_list(
                normalized["negative_style_bans"], max_items=8, max_len=240
            )
    else:
        if "target_entity_snapshot" in normalized and "stage_name" in allowed_keys:
            normalized["target_entity_snapshot"] = moyu_studio_outline._clean_str_list(
                normalized["target_entity_snapshot"], max_items=20, max_len=240
            )
        if "featured_entities" in normalized and "conflict_beat" in allowed_keys:
            normalized["featured_entities"] = moyu_studio_outline._clean_str_list(
                normalized["featured_entities"], max_items=24, max_len=80
            )

    return normalized, unknown


def _unknown_fields_error(scope_label: str, unknown_keys: list[str], allowed_keys: frozenset[str]) -> dict[str, Any]:
    allowed_sorted = sorted(allowed_keys)
    return {
        "ok": False,
        "error": f"{scope_label}包含系统不支持的字段：{', '.join(unknown_keys)}",
        "rejected_fields": unknown_keys,
        "allowed_fields": allowed_sorted,
        "hint": f"严禁自创字段名。请仅使用以下规范字段重新调用：{', '.join(allowed_sorted)}",
    }


def _normalize_batch_commit(raw_batch: Mapping[str, Any]) -> tuple[dict[str, list[dict[str, Any]]], int]:
    """统一清洗 batch_commit 四类世界台账条目（兼容常见字段别名），返回 (规范化批次, 有效条数)。"""
    out: dict[str, list[dict[str, Any]]] = {
        "character_states": [],
        "relationships": [],
        "timeline_events": [],
        "foreshadow_updates": [],
    }
    for st in (raw_batch.get("character_states") or [])[:16]:
        if not isinstance(st, Mapping):
            continue
        ename = str(st.get("entity_name") or st.get("name") or st.get("entity") or "").strip()
        attr = str(st.get("attribute") or st.get("attr") or st.get("key") or "").strip()
        val = str(st.get("value") or st.get("val") or st.get("state") or "").strip()
        if ename and attr and val:
            item: dict[str, Any] = {"entity_name": ename, "attribute": attr, "value": val}
            if st.get("chapter_ordinal"):
                try:
                    item["chapter_ordinal"] = int(st["chapter_ordinal"])
                except Exception:
                    pass
            out["character_states"].append(item)

    for rel in (raw_batch.get("relationships") or [])[:12]:
        if not isinstance(rel, Mapping):
            continue
        fn = str(rel.get("from_name") or rel.get("from") or rel.get("source") or rel.get("source_name") or "").strip()
        tn = str(rel.get("to_name") or rel.get("to") or rel.get("target") or rel.get("target_name") or "").strip()
        rt = str(rel.get("relation_type") or rel.get("type") or rel.get("relation") or "").strip()
        nt = str(rel.get("note") or rel.get("description") or "").strip()
        if fn and tn and fn != tn and rt:
            out["relationships"].append({
                "from_name": fn, "to_name": tn, "from": fn, "to": tn,
                "relation_type": rt, "note": nt,
            })

    for ev in (raw_batch.get("timeline_events") or [])[:8]:
        if not isinstance(ev, Mapping):
            continue
        title = str(ev.get("title") or ev.get("name") or "").strip()
        if title:
            ev_sum = str(ev.get("event_summary") or ev.get("summary") or ev.get("description") or "").strip()
            out["timeline_events"].append({
                "title": title,
                "event_time": str(ev.get("event_time") or ev.get("time") or "").strip(),
                "event_summary": ev_sum,
                "summary": ev_sum,
            })

    for fs in (raw_batch.get("foreshadow_updates") or [])[:10]:
        if not isinstance(fs, Mapping):
            continue
        pid_f = str(fs.get("plot_id") or fs.get("id") or "").strip()
        ptext = str(fs.get("plot_text") or fs.get("text") or fs.get("content") or fs.get("title") or "").strip()
        stage = str(fs.get("stage") or fs.get("action") or "develop").strip().lower()
        if stage not in {"setup", "develop", "payoff"}:
            stage = "develop"
        if pid_f or ptext:
            out["foreshadow_updates"].append({
                "plot_id": pid_f, "plot_text": ptext, "stage": stage,
                "note": str(fs.get("note") or "").strip(),
            })

    total = sum(len(v) for v in out.values())
    return out, total


def prepare_write_operation(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    raw_name: str,
    args: Mapping[str, Any],
    default_chapter_id: str,
    focus_kind: str,
    focus_id: str,
    focus_volume_id: str,
) -> dict[str, Any]:
    """校验并规范化 7 个写工具（含旧工具别名），返回：
    - ok=False: {"ok": False, "error": str, "hint": str, ...}（喂回模型自愈重试）
    - ok=True: {"ok": True, "kind": str, "tool_name": str, "risk_level": "L1"|"L2"|"L3",
                "title": str, "summary": str, "target_kind": str, "target_id": str,
                "action": str, "payload": dict}
    """
    alias = {
        "propose_outline_patch": "manage_outline",
        "propose_record_patch": "manage_record_and_state",
        "propose_prose_edits": "edit_chapter_prose",
    }
    tool_name = alias.get(raw_name, raw_name)

    # --- 1. manage_project_settings ---
    if tool_name == "manage_project_settings":
        section = str(args.get("section") or "profile").strip().lower()
        if section not in {"profile", "charter", "voice_profile"}:
            return {"ok": False, "error": f"无效 section={section}，仅支持 profile / charter / voice_profile"}
        raw_changes = dict(args.get("changes")) if isinstance(args.get("changes"), Mapping) else {}
        if not raw_changes:
            return {"ok": False, "error": "changes 不能为空对象"}
        allowed_sec = _VOICE_PROFILE_KEYS if section == "voice_profile" else _PROJECT_PROFILE_KEYS
        alias_sec = _VOICE_PROFILE_ALIASES if section == "voice_profile" else _PROJECT_PROFILE_ALIASES
        changes, unknown_keys = _normalize_changes_map(raw_changes, allowed_sec, alias_sec)
        if unknown_keys:
            return _unknown_fields_error(f"manage_project_settings({section})", unknown_keys, allowed_sec)
        if not changes:
            return {"ok": False, "error": "changes 中没有有效可写字段", "allowed_fields": sorted(allowed_sec)}
        before_map: dict[str, Any] = {}
        if section == "voice_profile":
            try:
                vr = conn.execute(
                    "SELECT sample_text, banned_words_json, style_preset, preset_id, platform_override, "
                    "renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note FROM app_studio_voice_profile WHERE project_id=?",
                    (pid,),
                ).fetchone()
                if vr:
                    before_map = {
                        "sample_text": str(vr["sample_text"] or ""),
                        "banned_words": _json_loads(vr["banned_words_json"], []),
                        "style_preset": str(vr["style_preset"] or ""),
                        "preset_id": str(vr["preset_id"] or ""),
                        "platform_override": str(vr["platform_override"] or ""),
                        "renwei_enabled": bool(int(vr["renwei_enabled"]) if vr["renwei_enabled"] is not None else 1),
                        "auto_temp_enabled": bool(int(vr["auto_temp_enabled"]) if vr["auto_temp_enabled"] is not None else 1),
                        "anti_ai_enabled": bool(int(vr["anti_ai_enabled"]) if vr["anti_ai_enabled"] is not None else 1),
                        "style_note": str(vr["style_note"] or ""),
                    }
            except sqlite3.DatabaseError:
                pass
            title = "更新文风设定与禁词表"
        else:
            pr = conn.execute(
                "SELECT p.name AS title, COALESCE(m.genre,'') AS genre, COALESCE(m.summary,'') AS summary, "
                "COALESCE(m.goal,50000) AS goal, COALESCE(m.book_status,'writing') AS book_status "
                "FROM project p LEFT JOIN app_project_meta m ON m.project_id=p.id WHERE p.id=?",
                (pid,),
            ).fetchone()
            if pr:
                before_map.update(dict(pr))
            try:
                pp = conn.execute("SELECT * FROM app_studio_project_profile WHERE project_id=?", (pid,)).fetchone()
                if pp:
                    pp_keys = set(pp.keys())
                    before_map.update({
                        "channel": str(pp["channel"] or ""),
                        "pov": str(pp["pov"] or ""),
                        "target_chapters": int(pp["target_chapters"] or 0),
                        "total_volumes": int(pp["total_volumes"] or 0) if ("total_volumes" in pp_keys and pp["total_volumes"] is not None) else 0,
                        "words_per_chapter": int(pp["words_per_chapter"] or 0) if ("words_per_chapter" in pp_keys and pp["words_per_chapter"] is not None) else 0,
                        "protagonist": str(pp["protagonist"] or ""),
                        "tags": _json_loads(pp["tags_json"], []),
                        "cover_theme": str(pp["cover_theme"] or ""),
                        "platform": str(pp["platform"] or ""),
                        "preset_id": str(pp["preset_id"] or ""),
                    })
            except sqlite3.DatabaseError:
                pass
            title = "更新立项宪章与作品档案" if section == "charter" else "更新作品立项档案"
        diffs = build_diff_fields(before_map, changes)
        if not diffs:
            return {"ok": False, "error": "提交的字段值与当前设置完全一致，未产生实质改动"}
        return {
            "ok": True,
            "kind": "project_settings",
            "tool_name": tool_name,
            "risk_level": "L1",
            "action": "update",
            "target_kind": section,
            "target_id": pid,
            "title": title,
            "summary": str(args.get("summary") or f"建议调整 {len(diffs)} 项作品设置").strip()[:400],
            "payload": {"section": section, "changes": changes, "diffs": diffs},
        }

    # --- 2. manage_outline (含 propose_outline_patch) ---
    if tool_name == "manage_outline":
        target_kind = str(args.get("target_kind") or focus_kind or "").strip().lower()
        if target_kind not in {"book_master", "volume", "stage", "chapter_plan"}:
            return {"ok": False, "error": f"无效的 target_kind=「{target_kind}」，必须是 book_master / volume / stage / chapter_plan"}
        action = str(args.get("action") or "update").strip().lower()
        if action not in {"update", "create", "delete", "reorder", "materialize"}:
            return {"ok": False, "error": f"无效的 action=「{action}」"}
        target_id = str(args.get("target_id") or (focus_id if focus_kind == target_kind else "")).strip()
        vol_id = str(args.get("volume_id") or focus_volume_id or (target_id if target_kind == "volume" else "")).strip()
        raw_changes = dict(args.get("changes")) if isinstance(args.get("changes"), Mapping) else {}
        if not raw_changes and action in {"update", "create"}:
            raw_changes = {k: v for k, v in args.items() if k not in _OUTLINE_ENVELOPE_KEYS and v is not None}

        outline_spec = {
            "book_master": (_BOOK_MASTER_KEYS, _BOOK_MASTER_ALIASES, False),
            "volume": (_VOLUME_KEYS, _VOLUME_ALIASES, True),
            "stage": (_STAGE_KEYS, _STAGE_ALIASES, False),
            "chapter_plan": (_CHAPTER_PLAN_KEYS, _CHAPTER_PLAN_ALIASES, False),
        }
        allowed_ol, alias_ol, is_vol_mode = outline_spec[target_kind]
        changes: dict[str, Any] = {}
        if action in {"update", "create"} and raw_changes:
            changes, unknown_keys = _normalize_changes_map(raw_changes, allowed_ol, alias_ol, volume_mode=is_vol_mode)
            if unknown_keys:
                return _unknown_fields_error(f"manage_outline({target_kind})", unknown_keys, allowed_ol)

        bp = (service.workspace.blueprint_row(conn, pid, bid).get("blueprint") or {})
        meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
        vols = [v for v in (bp.get("volumes") or []) if isinstance(v, Mapping)]

        if action == "reorder":
            order_ids = [str(x).strip() for x in (args.get("order_ids") or []) if str(x).strip()]
            if not order_ids:
                return {"ok": False, "error": "reorder 需要提供非空的 order_ids 列表"}
            return {
                "ok": True,
                "kind": "outline_patch",
                "tool_name": tool_name,
                "risk_level": "L1",
                "action": "reorder",
                "target_kind": target_kind,
                "target_id": vol_id or target_id or "master",
                "title": f"重排大纲顺序（{len(order_ids)} 项）",
                "summary": str(args.get("summary") or "调整大纲节点排列顺序").strip()[:400],
                "payload": {"action": "reorder", "target_kind": target_kind, "volume_id": vol_id, "order_ids": order_ids, "diffs": [{"field": "order", "label": "顺序", "before": "", "after": " → ".join(order_ids[:8])}]},
            }

        if action == "materialize":
            if target_kind != "chapter_plan" or not target_id:
                return {"ok": False, "error": "materialize 仅支持 chapter_plan，且必须提供有效的 target_id（章纲 ID）"}
            found_plan = None
            found_vid = ""
            for v in vols:
                for pc in (v.get("chapters") or []):
                    if isinstance(pc, Mapping) and str(pc.get("id") or "") == target_id:
                        found_plan = dict(pc)
                        found_vid = str(v.get("id") or "")
                        break
            if not found_plan:
                return {"ok": False, "error": f"未找到章纲「{target_id}」，请先用 search_project 查询章纲 ID"}
            return {
                "ok": True,
                "kind": "outline_patch",
                "tool_name": tool_name,
                "risk_level": "L1",
                "action": "materialize",
                "target_kind": "chapter_plan",
                "target_id": target_id,
                "title": f"章纲实体化建章 · {found_plan.get('title') or target_id}",
                "summary": str(args.get("summary") or f"将章纲《{found_plan.get('title') or target_id}》转化为真实正文章节并双向绑定").strip()[:400],
                "payload": {"action": "materialize", "target_kind": "chapter_plan", "target_id": target_id, "volume_id": found_vid, "diffs": [{"field": "title", "label": "新建章节", "before": "未实体化", "after": str(found_plan.get("title") or target_id)}]},
            }

        if action == "delete":
            if target_kind == "book_master":
                return {"ok": False, "error": "不能删除全书总纲"}
            if not target_id:
                return {"ok": False, "error": "delete 操作必须提供明确的 target_id"}
            return {
                "ok": True,
                "kind": "outline_patch",
                "tool_name": tool_name,
                "risk_level": "L3",
                "action": "delete",
                "target_kind": target_kind,
                "target_id": target_id,
                "title": f"删除大纲节点 · {target_id}",
                "summary": str(args.get("summary") or f"高风险操作：删除 {target_kind}（{target_id}）").strip()[:400],
                "payload": {"action": "delete", "target_kind": target_kind, "target_id": target_id, "volume_id": vol_id, "diffs": [{"field": "delete", "label": "删除节点", "before": target_id, "after": "移除"}]},
            }

        if action == "create":
            if target_kind == "book_master":
                action = "update"
            else:
                if not changes:
                    return {"ok": False, "error": "create 操作需要提供 changes（如 title / stage_name / summary / goal）"}
                if target_kind in {"stage", "chapter_plan"} and not vol_id:
                    return {
                        "ok": False,
                        "error": f"新建 {target_kind} 必须指定 volume_id",
                        "available_volumes": [{"id": str(v.get("id") or ""), "title": str(v.get("title") or "")} for v in vols],
                    }
                if target_kind in {"stage", "chapter_plan"} and not any(str(v.get("id") or "") == vol_id for v in vols):
                    return {
                        "ok": False,
                        "error": f"指定的 volume_id=「{vol_id}」不存在",
                        "available_volumes": [{"id": str(v.get("id") or ""), "title": str(v.get("title") or "")} for v in vols],
                    }
                diffs = build_diff_fields({}, changes)
                label_name = str(changes.get("title") or changes.get("stage_name") or target_kind)
                return {
                    "ok": True,
                    "kind": "outline_patch",
                    "tool_name": tool_name,
                    "risk_level": "L1",
                    "action": "create",
                    "target_kind": target_kind,
                    "target_id": target_id,
                    "title": f"新建{ {'volume':'分卷','stage':'阶段','chapter_plan':'章纲'}[target_kind] } · {label_name}",
                    "summary": str(args.get("summary") or f"新建 {target_kind}《{label_name}》").strip()[:400],
                    "payload": {"action": "create", "target_kind": target_kind, "target_id": target_id, "volume_id": vol_id, "changes": changes, "diffs": diffs},
                }

        # action == "update"（绝不盲兜 vols[0]！）
        if not changes:
            return {"ok": False, "error": "更新大纲时 changes 不能为空"}
        before_map = {}
        display_title = "大纲修改"
        if target_kind == "book_master":
            before_map = {k: bp.get(k, "") for k in ("genre", "tone", "audience", "premise", "outline", "contract")}
            display_title = "全书核心总纲修改"
            target_id = "master"
        elif target_kind == "volume":
            v = next((x for x in vols if str(x.get("id") or "") == target_id or (target_id and str(x.get("title") or "") == target_id)), None)
            if not v:
                return {
                    "ok": False,
                    "error": f"未找到分卷「{target_id}」，请先核实真实分卷 ID",
                    "available_volumes": [{"id": str(x.get("id") or ""), "title": str(x.get("title") or "")} for x in vols],
                }
            target_id = str(v.get("id") or "")
            vol_id = target_id
            g = meta["volume_guides"].get(target_id) or {}
            before_map = {"title": v.get("title", ""), "summary": v.get("summary", ""), **g}
            display_title = f"卷纲修改 · {v.get('title') or target_id}"
        elif target_kind == "stage":
            st = None
            for vid, slist in meta["stages_by_volume"].items():
                for item in slist:
                    if item["id"] == target_id or (target_id and item["stage_name"] == target_id):
                        st = item
                        target_id = item["id"]
                        vol_id = vid
                        break
            if not st:
                return {"ok": False, "error": f"未找到阶段故事线「{target_id}」，请先用 read_entity(kind='volume') 查看真实阶段 ID"}
            before_map = dict(st)
            display_title = f"阶段故事线修改 · {st['stage_name']}"
        elif target_kind == "chapter_plan":
            pc_found = None
            for v in vols:
                for pc in (v.get("chapters") or []):
                    if isinstance(pc, Mapping) and (str(pc.get("id") or "") == target_id or (target_id and str(pc.get("title") or "") == target_id)):
                        pc_found = dict(pc)
                        target_id = str(pc.get("id") or "")
                        vol_id = str(v.get("id") or vol_id)
                        break
            if not pc_found:
                return {"ok": False, "error": f"未找到章纲「{target_id}」，请先用 search_project(kind='outline') 查询真实章纲 ID"}
            ext = meta["chapter_plan_exts"].get(target_id) or {}
            before_map = {**pc_found, **ext}
            display_title = f"章纲修改 · {pc_found.get('title') or target_id}"

        diffs = build_diff_fields(before_map, changes)
        if not diffs:
            return {"ok": False, "error": "提交的大纲字段与当前内容一致，未产生实质改动"}
        return {
            "ok": True,
            "kind": "outline_patch",
            "tool_name": tool_name,
            "risk_level": "L1",
            "action": "update",
            "target_kind": target_kind,
            "target_id": target_id,
            "title": display_title,
            "summary": str(args.get("summary") or f"建议调整 {len(diffs)} 项大纲内容").strip()[:400],
            "payload": {"action": "update", "target_kind": target_kind, "target_id": target_id, "volume_id": vol_id, "changes": changes, "diffs": diffs},
        }

    # --- 3. manage_chapter ---
    if tool_name == "manage_chapter":
        action = str(args.get("action") or "").strip().lower()
        if action not in {"create", "update_meta", "append_prose", "replace_body", "reorder", "assign_volume", "soft_delete", "restore"}:
            return {"ok": False, "error": f"不支持的章节操作 action=「{action}」"}
        chapters = service.chapter_rows(conn)
        cid = str(args.get("chapter_id") or (default_chapter_id if action not in {"create", "restore", "reorder"} else "")).strip()

        if action == "create":
            nested_c = dict(args.get("changes")) if isinstance(args.get("changes"), Mapping) else {}
            title = str(args.get("title") or nested_c.get("title") or nested_c.get("name") or "").strip()
            if not title:
                return {"ok": False, "error": "新建章节必须提供 title"}
            body = str(args.get("body") if args.get("body") is not None else (args.get("content") or args.get("text") or nested_c.get("body") or nested_c.get("content") or ""))
            payload = {
                "action": "create",
                "title": title,
                "body": body,
                "status": str(args.get("status") or nested_c.get("status") or "草稿"),
                "volume_id": str(args.get("volume_id") or nested_c.get("volume_id") or ""),
                "plan_id": str(args.get("plan_id") or nested_c.get("plan_id") or ""),
                "chapter_goal": str(args.get("chapter_goal") or args.get("goal") or nested_c.get("chapter_goal") or nested_c.get("goal") or ""),
                "pov": str(args.get("pov") or nested_c.get("pov") or ""),
                "hook": str(args.get("hook") or nested_c.get("hook") or ""),
                "diffs": [{"field": "title", "label": "新建章节", "before": "", "after": f"《{title}》（初始 {_char_count(body)} 字）"}],
            }
            return {
                "ok": True, "kind": "chapter_op", "tool_name": tool_name, "risk_level": "L1",
                "action": "create", "target_kind": "chapter", "target_id": "",
                "title": f"新建正文章节 · {title}",
                "summary": str(args.get("summary") or f"新建正文章节《{title}》").strip()[:400],
                "payload": payload,
            }

        if action == "reorder":
            order_ids = [str(x).strip() for x in (args.get("order_ids") or []) if str(x).strip()]
            if not order_ids:
                return {"ok": False, "error": "reorder 需要提供非空 order_ids"}
            return {
                "ok": True, "kind": "chapter_op", "tool_name": tool_name, "risk_level": "L1",
                "action": "reorder", "target_kind": "chapter", "target_id": cid,
                "title": f"调整章节目录顺序（{len(order_ids)} 章）",
                "summary": str(args.get("summary") or "按指定顺序重排正文章节").strip()[:400],
                "payload": {"action": "reorder", "order_ids": order_ids, "diffs": [{"field": "order", "label": "章节顺序", "before": "", "after": " → ".join(order_ids[:8])}]},
            }

        if action == "restore":
            if not cid:
                return {"ok": False, "error": "restore 需要提供已删除章节的 chapter_id（可用 read_entity(kind='recycle_bin') 查阅）"}
            drow = conn.execute(
                "SELECT n.id, n.title FROM app_deleted_node d JOIN document_node n ON n.id=d.chapter_id "
                "WHERE n.id=? AND n.project_id=? AND n.branch_id=?",
                (cid, pid, bid),
            ).fetchone()
            if not drow:
                return {"ok": False, "error": f"回收站中未找到章节「{cid}」"}
            return {
                "ok": True, "kind": "chapter_op", "tool_name": tool_name, "risk_level": "L1",
                "action": "restore", "target_kind": "chapter", "target_id": cid,
                "title": f"恢复已删除章节 · {drow['title']}",
                "summary": str(args.get("summary") or f"从回收站恢复《{drow['title']}》").strip()[:400],
                "payload": {"action": "restore", "chapter_id": cid, "diffs": [{"field": "status", "label": "恢复章节", "before": "回收站", "after": str(drow["title"])}]},
            }

        ch = next((c for c in chapters if str(c["id"]) == cid or (cid and str(c.get("title") or "") == cid)), None)
        if not ch:
            return {
                "ok": False,
                "error": f"未找到章节「{cid}」，请确认真实 chapter_id",
                "available_chapters": [{"id": str(c["id"]), "title": str(c.get("title") or "")} for c in chapters[:30]],
            }
        cid = str(ch["id"])
        ctitle = str(ch.get("title") or cid)

        if action == "update_meta":
            raw_meta: dict[str, Any] = {}
            if isinstance(args.get("changes"), Mapping):
                raw_meta.update(args["changes"])
            for k in ("title", "status", "chapter_goal", "pov", "hook", "recap", "next_brief", "goal", "end_hook", "next"):
                if k in args and args[k] is not None and k not in raw_meta:
                    raw_meta[k] = args[k]
            changes, unknown_keys = _normalize_changes_map(raw_meta, _CHAPTER_META_KEYS, _CHAPTER_META_ALIASES)
            if unknown_keys:
                return _unknown_fields_error("manage_chapter(update_meta)", unknown_keys, _CHAPTER_META_KEYS)
            diffs = build_diff_fields(ch, changes)
            if not diffs:
                return {"ok": False, "error": "没有需要更新的章节元信息字段（或新值与原值一致）"}
            return {
                "ok": True, "kind": "chapter_op", "tool_name": tool_name, "risk_level": "L1",
                "action": "update_meta", "target_kind": "chapter", "target_id": cid,
                "title": f"更新章节信息 · {ctitle}",
                "summary": str(args.get("summary") or f"更新《{ctitle}》{len(diffs)} 项元信息").strip()[:400],
                "payload": {"action": "update_meta", "chapter_id": cid, "changes": changes, "diffs": diffs},
            }

        if action == "assign_volume":
            vid = str(args.get("volume_id") or "").strip()
            plan_id = str(args.get("plan_id") or "").strip()
            return {
                "ok": True, "kind": "chapter_op", "tool_name": tool_name, "risk_level": "L1",
                "action": "assign_volume", "target_kind": "chapter", "target_id": cid,
                "title": f"归属分卷 · {ctitle}",
                "summary": str(args.get("summary") or f"将《{ctitle}》归入分卷 {vid or '未分组'}").strip()[:400],
                "payload": {"action": "assign_volume", "chapter_id": cid, "volume_id": vid, "plan_id": plan_id, "diffs": [{"field": "volume_id", "label": "所属分卷", "before": str(ch.get("volume_id") or "未分组"), "after": vid or "未分组"}]},
            }

        if action == "append_prose":
            add_text = str(args.get("body") or args.get("content") or args.get("text") or "").strip()
            if not add_text:
                return {"ok": False, "error": "append_prose 必须提供非空 body"}
            return {
                "ok": True, "kind": "chapter_op", "tool_name": tool_name, "risk_level": "L2",
                "action": "append_prose", "target_kind": "chapter", "target_id": cid,
                "title": f"章末续写追加 · {ctitle}（+{_char_count(add_text)} 字）",
                "summary": str(args.get("summary") or f"在《{ctitle}》末尾追加新段落").strip()[:400],
                "payload": {"action": "append_prose", "chapter_id": cid, "body": add_text, "diffs": [{"field": "body", "label": "文末追加正文", "before": "（保留前文全部内容）", "after": add_text[:1400]}]},
            }

        if action == "replace_body":
            new_body = str(args.get("body") or args.get("content") or args.get("text") or "")
            if not new_body.strip():
                return {"ok": False, "error": "replace_body 必须提供非空 body"}
            old_wc = len(re.sub(r"\s+", "", str(ch.get("body") or "")))
            new_wc = len(re.sub(r"\s+", "", new_body))
            return {
                "ok": True, "kind": "chapter_op", "tool_name": tool_name, "risk_level": "L3",
                "action": "replace_body", "target_kind": "chapter", "target_id": cid,
                "title": f"整章正文重写 · {ctitle}（{old_wc} → {new_wc} 字）",
                "summary": str(args.get("summary") or f"高风险操作：以新正文覆盖《{ctitle}》（将保留历史修订）").strip()[:400],
                "payload": {"action": "replace_body", "chapter_id": cid, "body": new_body, "diffs": [{"field": "body", "label": "整章覆盖预览", "before": str(ch.get("body") or "")[:600], "after": new_body[:1000]}]},
            }

        if action == "soft_delete":
            return {
                "ok": True, "kind": "chapter_op", "tool_name": tool_name, "risk_level": "L3",
                "action": "soft_delete", "target_kind": "chapter", "target_id": cid,
                "title": f"移入回收站 · {ctitle}",
                "summary": str(args.get("summary") or f"高风险操作：软删除章节《{ctitle}》（可从回收站恢复）").strip()[:400],
                "payload": {"action": "soft_delete", "chapter_id": cid, "reason": str(args.get("reason") or "AI 助手按指令移入回收站"), "diffs": [{"field": "status", "label": "移入回收站", "before": ctitle, "after": "已移入回收站（可恢复）"}]},
            }

    # --- 4. edit_chapter_prose (含 propose_prose_edits) ---
    if tool_name == "edit_chapter_prose":
        cid = str(args.get("chapter_id") or default_chapter_id or "").strip()
        chapters = service.chapter_rows(conn)
        ch = next((c for c in chapters if str(c["id"]) == cid or (cid and str(c.get("title") or "") == cid)), None)
        if not ch:
            return {
                "ok": False,
                "error": f"未找到目标章节「{cid}」，严禁替其他章节修改",
                "available_chapters": [{"id": str(c["id"]), "title": str(c.get("title") or "")} for c in chapters[:30]],
            }
        cid = str(ch["id"])
        body = str(ch.get("body") or "")
        raw_edits = args.get("edits") if isinstance(args.get("edits"), list) else []
        if not raw_edits:
            return {"ok": False, "error": "edits 必须为非空数组，每项包含 old_text 和 new_text"}
        enriched = enrich_prose_edits(body, raw_edits)
        if not enriched:
            return {"ok": False, "error": "edits 中没有产生实际文本变化的条目（old_text 为空或与 new_text 相同）"}
        unlocated = [e for e in enriched if not e.get("located")]
        located = [e for e in enriched if e.get("located")]
        if not located:
            missed = [e["old_text"][:50] for e in unlocated[:3]]
            return {
                "ok": False,
                "error": f"全部 {len(unlocated)} 条改稿均未在《{ch.get('title')}》正文中定位到原文",
                "missed_samples": missed,
                "hint": "请先调用 read_chapter_text 获取干净原文（不要带 L1: 行号前缀），再将一字不差的原句填入 old_text 重试。",
            }
        # 仅保留成功定位的条目（若部分未定位，显式写入 summary 与 missed_samples 提醒模型补修，绝不静默丢漏）
        display_title = f"正文逐条改稿 · {ch.get('title') or '当前章节'}（{len(located)} 处）"
        summary = str(args.get("summary") or f"共提出 {len(located)} 处精确局部改稿，可在正文中逐条对比采纳").strip()[:340]
        missed_samples = [e["old_text"][:50] for e in unlocated[:4]] if unlocated else []
        if unlocated:
            summary += f"（注意：另有 {len(unlocated)} 处原文未精确匹配已跳过）"
        return {
            "ok": True,
            "kind": "prose_edits",
            "tool_name": tool_name,
            "risk_level": "L2",
            "action": "edit_prose",
            "target_kind": "chapter",
            "target_id": cid,
            "title": display_title,
            "summary": summary,
            "payload": {
                "chapter_id": cid,
                "chapter_title": str(ch.get("title") or ""),
                "edits": located,
                "skipped_unlocated": len(unlocated),
                "missed_samples": missed_samples,
            },
        }

    # --- 5. manage_record_and_state (含 propose_record_patch) ---
    if tool_name == "manage_record_and_state":
        target = str(args.get("target") or "record").strip().lower()
        nested_r = dict(args.get("changes")) if isinstance(args.get("changes"), Mapping) else {}
        if target == "character_state":
            ename = str(args.get("name") or args.get("entity_name") or args.get("entity") or nested_r.get("name") or nested_r.get("entity_name") or "").strip()
            attr = str(args.get("attribute") or args.get("attr") or nested_r.get("attribute") or nested_r.get("attr") or "").strip()[:60]
            val = str(args.get("value") or args.get("val") or args.get("state") or nested_r.get("value") or nested_r.get("state") or "").strip()[:160]
            if not ename or not attr or not val:
                return {"ok": False, "error": "更新 character_state 必须提供 name（人物名）、attribute（属性）和 value（最新状态）"}
            return {
                "ok": True,
                "kind": "character_state_op",
                "tool_name": tool_name,
                "risk_level": "L1",
                "action": "upsert",
                "target_kind": "character_state",
                "target_id": ename,
                "title": f"更新人物状态 · {ename}（{attr}）",
                "summary": str(args.get("summary") or f"记录 {ename} 的「{attr}」更新为「{val}」").strip()[:400],
                "payload": {
                    "entity_name": ename,
                    "attribute": attr,
                    "value": val,
                    "chapter_ordinal": _safe_int(args.get("chapter_ordinal") if args.get("chapter_ordinal") is not None else nested_r.get("chapter_ordinal"), 0),
                    "diffs": [{"field": attr, "label": f"{ename} · {attr}", "before": "旧状态", "after": val}],
                },
            }

        action = str(args.get("action") or args.get("mode") or "update").strip().lower()
        if action not in {"create", "update", "archive", "restore"}:
            return {"ok": False, "error": f"无效设定卡操作 action=「{action}」"}
        raw_rec_fields: dict[str, Any] = dict(nested_r)
        for k in ("name", "title", "entity_name", "type", "kind", "category", "aliases", "description", "desc", "content", "detail", "append_description", "append", "scope"):
            if k in args and args[k] is not None and k not in raw_rec_fields:
                raw_rec_fields[k] = args[k]
        norm_rec, unknown_rec = _normalize_changes_map(raw_rec_fields, _RECORD_KEYS, _RECORD_ALIASES)
        if unknown_rec:
            return _unknown_fields_error("manage_record_and_state(record)", unknown_rec, _RECORD_KEYS)
        rid = str(args.get("record_id") or (focus_id if focus_kind == "record" and action != "create" else "")).strip()
        records = load_records(conn, pid, include_archived=(action == "restore"))
        existing = next((r for r in records if r["id"] == rid), None)
        lookup_name = str(norm_rec.get("name") or "").strip()
        if not existing and lookup_name and action != "create":
            existing = next((r for r in records if r["name"] == lookup_name or lookup_name in r["aliases"]), None)

        if action == "create":
            rname = lookup_name
            if not rname:
                return {"ok": False, "error": "新建设定卡必须提供 name"}
            dup = next((r for r in records if r["name"] == rname and r["status"] != "archived"), None)
            if dup and not args.get("allow_duplicate"):
                return {
                    "ok": False,
                    "error": f"设定卡《{rname}》已存在（ID: {dup['id']}），如需补充请使用 action='update' 并传入 record_id='{dup['id']}'",
                }
            changes = {
                "name": rname,
                "type": str(norm_rec.get("type") or "人物"),
                "aliases": norm_rec.get("aliases") if norm_rec.get("aliases") is not None else [],
                "description": str(norm_rec.get("description") or ""),
            }
            if isinstance(norm_rec.get("scope"), Mapping):
                changes["scope"] = dict(norm_rec["scope"])
            diffs = build_diff_fields({}, changes)
            return {
                "ok": True, "kind": "record_patch", "tool_name": tool_name, "risk_level": "L1",
                "action": "create", "target_kind": "record", "target_id": "",
                "title": f"新建设定卡 · {rname}",
                "summary": str(args.get("summary") or f"新增设定卡《{rname}》").strip()[:400],
                "payload": {"mode": "create", "action": "create", "record_id": "", "changes": changes, "diffs": diffs},
            }

        # update / archive / restore：严禁未命中时静默降级为 create！
        if not existing:
            similar = [f"{r['name']}({r['id']})" for r in records[:15]]
            return {
                "ok": False,
                "error": f"未找到要{action}的设定卡（record_id={rid!r}, name={lookup_name!r}）。如确需新建，请显式传 action='create'。",
                "available_records": similar,
            }
        rid = existing["id"]
        if action in {"archive", "restore"}:
            risk = "L3" if action == "archive" else "L1"
            label_act = "归档设定卡" if action == "archive" else "恢复设定卡"
            return {
                "ok": True, "kind": "record_patch", "tool_name": tool_name, "risk_level": risk,
                "action": action, "target_kind": "record", "target_id": rid,
                "title": f"{label_act} · {existing['name']}",
                "summary": str(args.get("summary") or f"{label_act}《{existing['name']}》").strip()[:400],
                "payload": {"mode": action, "action": action, "record_id": rid, "changes": {}, "diffs": [{"field": "status", "label": "状态", "before": existing["status"], "after": "archived" if action == "archive" else "active"}]},
            }

        # update：增量保留未传入的字段，支持 append_description
        changes: dict[str, Any] = {}
        for k in ("name", "type", "aliases", "description"):
            if k in norm_rec and norm_rec[k] is not None:
                changes[k] = norm_rec[k]
        if norm_rec.get("append_description"):
            add_desc = str(norm_rec["append_description"]).strip()
            if add_desc:
                base_desc = str(changes.get("description", existing["description"]) or "").rstrip()
                changes["description"] = f"{base_desc}\n{add_desc}".strip() if base_desc else add_desc
        if isinstance(norm_rec.get("scope"), Mapping):
            changes["scope"] = dict(norm_rec["scope"])
        if not changes:
            return {"ok": False, "error": "更新设定卡时未提供任何需要修改的字段"}
        diffs = build_diff_fields(existing, changes)
        if not diffs and "scope" not in changes:
            return {"ok": False, "error": "设定卡改动内容与原值完全一致"}
        return {
            "ok": True, "kind": "record_patch", "tool_name": tool_name, "risk_level": "L1",
            "action": "update", "target_kind": "record", "target_id": rid,
            "title": f"更新设定卡 · {changes.get('name') or existing['name']}",
            "summary": str(args.get("summary") or f"修订设定卡《{existing['name']}》").strip()[:400],
            "payload": {"mode": "update", "action": "update", "record_id": rid, "changes": changes, "diffs": diffs or [{"field": "scope", "label": "作用域设置", "before": "", "after": _json_dumps(changes.get("scope"))}]},
        }

    # --- 6. manage_wiki_and_graph ---
    if tool_name == "manage_wiki_and_graph":
        target = str(args.get("target") or "wiki_note").strip().lower()
        action = str(args.get("action") or "upsert").strip().lower()
        if target not in {"wiki_note", "relation"} or action not in {"upsert", "delete"}:
            return {"ok": False, "error": "manage_wiki_and_graph 仅支持 target=wiki_note|relation 且 action=upsert|delete"}
        risk = "L3" if action == "delete" else "L1"
        nested_w = dict(args.get("changes")) if isinstance(args.get("changes"), Mapping) else {}
        if target == "wiki_note":
            title_s = str(args.get("title") or args.get("name") or nested_w.get("title") or nested_w.get("name") or "").strip()
            note_id = str(args.get("note_id") or args.get("id") or nested_w.get("note_id") or "").strip()
            if action == "upsert" and not title_s and not note_id:
                return {"ok": False, "error": "创建或更新 Wiki 笔记必须提供 title 或 note_id"}
            if action == "delete" and not note_id and not title_s:
                return {"ok": False, "error": "删除 Wiki 笔记必须提供 note_id 或 title"}
            body_val = None
            for bk in ("markdown_body", "body", "content", "markdown", "text"):
                if bk in args and args[bk] is not None:
                    body_val = args[bk]
                    break
                if bk in nested_w and nested_w[bk] is not None:
                    body_val = nested_w[bk]
                    break
            note_type_val = str(args.get("note_type") or args.get("type") or args.get("kind") or nested_w.get("note_type") or "设定")
            aliases_val = args.get("aliases") if isinstance(args.get("aliases"), list) else (nested_w.get("aliases") if isinstance(nested_w.get("aliases"), list) else None)
            tags_val = args.get("tags") if isinstance(args.get("tags"), list) else (nested_w.get("tags") if isinstance(nested_w.get("tags"), list) else None)
            props_val = dict(args["properties"]) if isinstance(args.get("properties"), Mapping) else (dict(nested_w["properties"]) if isinstance(nested_w.get("properties"), Mapping) else None)
            pinned_val = args.get("pinned") if "pinned" in args else (nested_w.get("pinned") if "pinned" in nested_w else None)
            payload = {
                "target": "wiki_note",
                "action": action,
                "note_id": note_id,
                "title": title_s,
                "note_type": note_type_val,
                "aliases": aliases_val,
                "tags": tags_val,
                "properties": props_val,
                "markdown_body": body_val,
                "pinned": pinned_val,
                "diffs": [{"field": "markdown_body", "label": f"Wiki 笔记《{title_s or note_id}》", "before": "", "after": ("删除笔记" if action == "delete" else str(body_val or title_s)[:900])}],
            }
            return {
                "ok": True, "kind": "wiki_graph_op", "tool_name": tool_name, "risk_level": risk,
                "action": action, "target_kind": "wiki_note", "target_id": note_id or title_s,
                "title": f"{'删除' if action == 'delete' else '写入'} Wiki 笔记 · {title_s or note_id}",
                "summary": str(args.get("summary") or f"{'删除' if action == 'delete' else '更新'}知识库笔记《{title_s or note_id}》").strip()[:400],
                "payload": payload,
            }
        # relation
        rel_id = str(args.get("relation_id") or args.get("id") or nested_w.get("relation_id") or "").strip()
        fn = str(args.get("from_name") or args.get("from") or args.get("source") or args.get("source_name") or nested_w.get("from_name") or nested_w.get("from") or "").strip()
        tn = str(args.get("to_name") or args.get("to") or args.get("target_name") or args.get("dest_name") or nested_w.get("to_name") or nested_w.get("to") or "").strip()
        rt = str(args.get("relation_type") or args.get("type") or args.get("relation") or nested_w.get("relation_type") or nested_w.get("type") or "").strip()
        rel_note = str(args.get("note") or args.get("description") or args.get("detail") or nested_w.get("note") or "")[:240]
        if action == "upsert" and (not fn or not tn or fn == tn or not rt):
            return {"ok": False, "error": "写入关系边必须提供不同的 from_name、to_name 和 relation_type"}
        if action == "delete" and not rel_id and not (fn and tn):
            return {"ok": False, "error": "删除关系边需要提供 relation_id 或 from_name + to_name"}
        return {
            "ok": True, "kind": "wiki_graph_op", "tool_name": tool_name, "risk_level": risk,
            "action": action, "target_kind": "relation", "target_id": rel_id or f"{fn}->{tn}",
            "title": f"{'删除' if action == 'delete' else '维护'}关系连线 · {fn} → {tn}（{rt}）" if fn else f"删除关系连线 · {rel_id}",
            "summary": str(args.get("summary") or f"{'删除' if action == 'delete' else '记录'}人物关系：{fn} → {tn}（{rt}）").strip()[:400],
            "payload": {
                "target": "relation", "action": action, "relation_id": rel_id,
                "from_name": fn, "to_name": tn, "relation_type": rt, "note": rel_note,
                "diffs": [{"field": "relation_type", "label": "关系图谱", "before": "", "after": f"{fn} → {tn}：{rt} {rel_note}".strip()}],
            },
        }

    # --- 7. manage_world_ledger ---
    if tool_name == "manage_world_ledger":
        target = str(args.get("target") or "").strip().lower()
        action = str(args.get("action") or "create").strip().lower()
        if target == "replace_across_book":
            find_text = str(args.get("find_text") or "")
            replace_text = str(args.get("replace_text") or "")
            if not find_text or find_text == replace_text:
                return {"ok": False, "error": "replace_across_book 需要提供非空且不同的 find_text 与 replace_text"}
            scope_ids = {str(x).strip() for x in (args.get("chapter_ids") or []) if str(x).strip()}
            hit_chapters = []
            total_hits = 0
            for ch in service.chapter_rows(conn):
                if scope_ids and str(ch["id"]) not in scope_ids:
                    continue
                cnt = str(ch.get("body") or "").count(find_text)
                if cnt > 0:
                    total_hits += cnt
                    hit_chapters.append({"chapter_id": str(ch["id"]), "title": str(ch.get("title") or ""), "count": cnt})
            if total_hits == 0:
                return {"ok": False, "error": f"全书未命中「{find_text}」，无法替换"}
            # 超过 20 处或超过 3 章自动升格为 L3 强制确认
            risk = "L2" if (total_hits <= 20 and len(hit_chapters) <= 3) else "L3"
            return {
                "ok": True, "kind": "world_ledger_op", "tool_name": tool_name, "risk_level": risk,
                "action": "apply", "target_kind": "replace_across_book", "target_id": pid,
                "title": f"全书替换 · 「{find_text}」→「{replace_text}」（{len(hit_chapters)} 章 {total_hits} 处）",
                "summary": str(args.get("summary") or f"在 {len(hit_chapters)} 章共 {total_hits} 处将「{find_text}」替换为「{replace_text}」").strip()[:400],
                "payload": {
                    "target": "replace_across_book", "find_text": find_text, "replace_text": replace_text,
                    "chapter_ids": [h["chapter_id"] for h in hit_chapters], "total_hits": total_hits,
                    "diffs": [{"field": "replace", "label": f"影响 {len(hit_chapters)} 章 / {total_hits} 处", "before": find_text, "after": replace_text}],
                },
            }

        if target == "foreshadow":
            plot_id = str(args.get("plot_id") or args.get("id") or "").strip()
            plot_text = str(args.get("plot_text") or args.get("text") or args.get("content") or args.get("title") or "").strip()
            stage = str(args.get("stage") or "setup").strip().lower()
            if stage not in {"setup", "develop", "payoff"}:
                stage = "setup"
            if action == "create" and not plot_text:
                return {"ok": False, "error": "新建伏笔必须提供 plot_text"}
            if action in {"update", "archive"} and not plot_id and not plot_text:
                return {"ok": False, "error": "更新或归档伏笔必须提供 plot_id 或精确 plot_text"}
            risk = "L3" if action == "archive" else "L1"
            return {
                "ok": True, "kind": "world_ledger_op", "tool_name": tool_name, "risk_level": risk,
                "action": action, "target_kind": "foreshadow", "target_id": plot_id or plot_text[:40],
                "title": f"伏笔台账 · {plot_text[:28] or plot_id}（{stage}）",
                "summary": str(args.get("summary") or f"伏笔操作：{action} · {stage}").strip()[:400],
                "payload": {
                    "target": "foreshadow", "action": action, "plot_id": plot_id, "plot_text": plot_text,
                    "stage": stage, "chapter_id": str(args.get("chapter_id") or default_chapter_id or ""),
                    "note": str(args.get("note") or ""),
                    "diffs": [{"field": "text", "label": f"伏笔（{stage}）", "before": "", "after": plot_text or f"阶段更新为 {stage}"}],
                },
            }

        if target == "timeline":
            nested_t = dict(args.get("changes")) if isinstance(args.get("changes"), Mapping) else {}
            ev_id = str(args.get("event_id") or args.get("id") or nested_t.get("event_id") or "").strip()
            ev_title = str(args.get("title") or args.get("name") or nested_t.get("title") or "").strip()
            ev_time = str(args.get("event_time") or args.get("time") or args.get("when") or nested_t.get("event_time") or nested_t.get("time") or "")
            ev_summary = str(args.get("event_summary") or args.get("description") or args.get("detail") or nested_t.get("event_summary") or nested_t.get("summary") or nested_t.get("description") or "")
            if action == "create" and not ev_title:
                return {"ok": False, "error": "新建时间线事件必须提供 title"}
            if action in {"update", "delete"} and not ev_id:
                return {"ok": False, "error": "更新或删除时间线事件必须提供 event_id"}
            risk = "L3" if action == "delete" else "L1"
            return {
                "ok": True, "kind": "world_ledger_op", "tool_name": tool_name, "risk_level": risk,
                "action": action, "target_kind": "timeline", "target_id": ev_id or ev_title[:40],
                "title": f"时间线 · {ev_title or ev_id}",
                "summary": str(args.get("summary") or f"时间线{action}：{ev_title or ev_id}").strip()[:400],
                "payload": {
                    "target": "timeline", "action": action, "event_id": ev_id, "title": ev_title,
                    "event_time": ev_time,
                    "chapter_id": str(args.get("chapter_id") or default_chapter_id or ""),
                    "event_summary": ev_summary,
                    "status": str(args.get("status") or nested_t.get("status") or "occurred"),
                    "diffs": [{"field": "title", "label": "时间线事件", "before": "", "after": f"{ev_time} {ev_title} {ev_summary}".strip()[:500]}],
                },
            }

        if target == "memory":
            mem_id = str(args.get("memory_id") or args.get("id") or "").strip()
            m_name = str(args.get("name") or args.get("title") or "").strip()
            m_kind = str(args.get("kind") or "fact").strip()
            m_note = str(args.get("note") or args.get("text") or args.get("content") or args.get("description") or "")
            if action == "create" and not m_name:
                return {"ok": False, "error": "新建记忆条目必须提供 name"}
            if action in {"update", "archive"} and not mem_id:
                return {"ok": False, "error": "更新记忆状态必须提供 memory_id"}
            return {
                "ok": True, "kind": "world_ledger_op", "tool_name": tool_name, "risk_level": "L1",
                "action": action, "target_kind": "memory", "target_id": mem_id or m_name[:40],
                "title": f"记忆条目 · {m_name or mem_id}",
                "summary": str(args.get("summary") or f"记忆台账{action}").strip()[:400],
                "payload": {
                    "target": "memory", "action": action, "memory_id": mem_id, "kind": m_kind,
                    "name": m_name, "note": m_note, "status": str(args.get("status") or "accepted"),
                    "diffs": [{"field": "name", "label": "故事记忆", "before": "", "after": f"{m_name} {m_note}".strip()}],
                },
            }

        if target == "batch_commit":
            raw_batch = dict(args.get("batch")) if isinstance(args.get("batch"), Mapping) else {}
            norm_batch, valid_total = _normalize_batch_commit(raw_batch)
            if valid_total == 0:
                return {
                    "ok": False,
                    "error": "batch_commit 未包含任何字段完整的有效台账条目",
                    "hint": "请确保 batch 内条目包含规范键：character_states(entity_name,attribute,value)、relationships(from_name,to_name,relation_type)、timeline_events(title,event_time,event_summary)、foreshadow_updates(plot_text,stage)。",
                }
            parts = []
            for k, lbl in (("character_states", "状态"), ("relationships", "关系"), ("timeline_events", "时间线"), ("foreshadow_updates", "伏笔")):
                if norm_batch[k]:
                    parts.append(f"{lbl}×{len(norm_batch[k])}")
            return {
                "ok": True, "kind": "world_ledger_op", "tool_name": tool_name, "risk_level": "L1",
                "action": "apply", "target_kind": "batch_commit", "target_id": pid,
                "title": f"批量入库世界台账（{' · '.join(parts)}）",
                "summary": str(args.get("summary") or f"同步写入 {'、'.join(parts)}").strip()[:400],
                "payload": {"target": "batch_commit", "chapter_id": str(args.get("chapter_id") or default_chapter_id or ""), "batch": norm_batch, "diffs": [{"field": "batch", "label": "世界台账批量更新", "before": "", "after": " · ".join(parts)}]},
            }

        return {"ok": False, "error": f"不支持的 manage_world_ledger target=「{target}」"}

    return {"ok": False, "error": f"未注册的写工具：{raw_name}"}


# ---------------------------------------------------------------------------
# 5. 统一结构化操作执行器（自动采集回滚快照 before_snapshot）
# ---------------------------------------------------------------------------

def _ensure_entity_by_name(conn: sqlite3.Connection, service: Any, pid: str, name: str, kind: str, now_iso: str, created_ids: list[str]) -> str:
    row = conn.execute(
        "SELECT id FROM entity WHERE project_id=? AND canonical_name=? AND status<>'archived' LIMIT 1",
        (pid, name),
    ).fetchone()
    if row:
        return str(row["id"])
    eid = service.uid("ent_")
    conn.execute(
        "INSERT INTO entity(id,project_id,kind,canonical_name,aliases_json,status) VALUES(?,?,?,?,?,?)",
        (eid, pid, kind, name, "[]", "active"),
    )
    conn.execute("INSERT INTO app_entity_meta(entity_id,description,updated_at) VALUES(?,?,?)", (eid, "", now_iso))
    decl = service.records_store.normalize_scope({})
    service.records_store.write_scope(conn, eid, decl, now_iso)
    created_ids.append(eid)
    return eid


def execute_structured_operation(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    op_kind: str,
    payload: Mapping[str, Any],
    now_iso: str,
    options: Mapping[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """执行任意一个已规范化的写操作，返回 (result_info, before_snapshot, after_snapshot)。"""

    # 1. project_settings
    if op_kind == "project_settings":
        section = str(payload.get("section") or "profile")
        raw_changes = payload.get("changes") if isinstance(payload.get("changes"), Mapping) else {}
        allowed_sec = _VOICE_PROFILE_KEYS if section == "voice_profile" else _PROJECT_PROFILE_KEYS
        alias_sec = _VOICE_PROFILE_ALIASES if section == "voice_profile" else _PROJECT_PROFILE_ALIASES
        changes, _ = _normalize_changes_map(raw_changes, allowed_sec, alias_sec)
        if not changes:
            raise ValueError("项目设置更新未命中任何有效规范字段，本次未写入")
        if section == "voice_profile":
            cols = {str(r[1]) for r in conn.execute("PRAGMA table_info(app_studio_voice_profile)").fetchall()}
            for col_name, col_def in (
                ("preset_id", "TEXT NOT NULL DEFAULT ''"),
                ("platform_override", "TEXT NOT NULL DEFAULT ''"),
                ("renwei_enabled", "INTEGER NOT NULL DEFAULT 1"),
                ("auto_temp_enabled", "INTEGER NOT NULL DEFAULT 1"),
                ("anti_ai_enabled", "INTEGER NOT NULL DEFAULT 1"),
                ("style_note", "TEXT NOT NULL DEFAULT ''"),
            ):
                if col_name not in cols:
                    try:
                        conn.execute(f"ALTER TABLE app_studio_voice_profile ADD COLUMN {col_name} {col_def}")
                    except sqlite3.OperationalError:
                        pass
            old_row = conn.execute(
                "SELECT sample_text, banned_words_json, style_preset, preset_id, platform_override, "
                "renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note FROM app_studio_voice_profile WHERE project_id=?",
                (pid,),
            ).fetchone()
            before_snap = {"kind": "voice_profile", "existed": old_row is not None, "row": dict(old_row) if old_row else {}}
            sample_text = str(changes.get("sample_text", old_row["sample_text"] if old_row else ""))[:8000]
            style_preset = str(changes.get("style_preset", old_row["style_preset"] if old_row else ""))[:120]
            preset_id = str(changes.get("preset_id", old_row["preset_id"] if old_row else ""))[:80]
            platform_override = str(changes.get("platform_override", old_row["platform_override"] if old_row else ""))[:40]
            renwei_enabled = 1 if (bool(changes["renwei_enabled"]) if "renwei_enabled" in changes else (bool(old_row["renwei_enabled"]) if old_row else True)) else 0
            auto_temp_enabled = 1 if (bool(changes["auto_temp_enabled"]) if "auto_temp_enabled" in changes else (bool(old_row["auto_temp_enabled"]) if old_row else True)) else 0
            anti_ai_enabled = 1 if (bool(changes["anti_ai_enabled"]) if "anti_ai_enabled" in changes else (bool(old_row["anti_ai_enabled"]) if old_row else True)) else 0
            style_note = str(changes.get("style_note", old_row["style_note"] if old_row else ""))[:300]
            if "banned_words" in changes:
                bw_raw = changes["banned_words"]
                bw_list = [x.strip() for x in re.split(r"[、,，\n]+", bw_raw) if x.strip()] if isinstance(bw_raw, str) else [str(x).strip() for x in (bw_raw or []) if str(x).strip()]
            else:
                bw_list = _json_loads(old_row["banned_words_json"], []) if old_row else []
            conn.execute(
                "INSERT INTO app_studio_voice_profile("
                "project_id, sample_text, banned_words_json, style_preset, preset_id, "
                "platform_override, renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note, updated_at"
                ") VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET "
                "sample_text=excluded.sample_text, banned_words_json=excluded.banned_words_json, "
                "style_preset=excluded.style_preset, preset_id=excluded.preset_id, "
                "platform_override=excluded.platform_override, renwei_enabled=excluded.renwei_enabled, "
                "auto_temp_enabled=excluded.auto_temp_enabled, anti_ai_enabled=excluded.anti_ai_enabled, "
                "style_note=excluded.style_note, updated_at=excluded.updated_at",
                (pid, sample_text, _json_dumps(bw_list[:200]), style_preset, preset_id, platform_override, renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note, now_iso),
            )
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return (
                {"target_kind": "voice_profile", "banned_words_count": len(bw_list), "preset_id": preset_id, "written_fields": sorted(changes.keys())},
                before_snap,
                {"style_preset": style_preset, "preset_id": preset_id, "banned_words": bw_list[:50]},
            )
        from . import moyu_studio_ext as _mext_t
        _mext_t._ensure_project_profile_schema(conn)
        old_proj = conn.execute("SELECT name FROM project WHERE id=?", (pid,)).fetchone()
        old_meta = conn.execute("SELECT summary, genre, goal, book_status FROM app_project_meta WHERE project_id=?", (pid,)).fetchone()
        old_prof = conn.execute("SELECT * FROM app_studio_project_profile WHERE project_id=?", (pid,)).fetchone()
        old_charter_row = None
        if section == "charter":
            try:
                old_charter_row = conn.execute(
                    "SELECT id, title, tags_json, properties_json, markdown_body FROM app_studio_wiki_note "
                    "WHERE project_id=? AND branch_id=? AND slug=? ORDER BY rowid DESC LIMIT 1",
                    (pid, bid, _mext_t._CHARTER_NOTE_SLUG),
                ).fetchone()
            except sqlite3.DatabaseError:
                old_charter_row = None
        before_snap = {
            "kind": "project_profile",
            "project_name": str(old_proj["name"]) if old_proj else "",
            "meta_existed": old_meta is not None,
            "meta": dict(old_meta) if old_meta else {},
            "profile_existed": old_prof is not None,
            "profile": dict(old_prof) if old_prof else {},
            "charter_synced": section == "charter",
            "charter_existed": old_charter_row is not None,
            "charter_note": dict(old_charter_row) if old_charter_row else {},
        }
        if "title" in changes and str(changes["title"] or "").strip():
            conn.execute("UPDATE project SET name=? WHERE id=?", (str(changes["title"]).strip()[:200], pid))
        summary = str(changes.get("summary", old_meta["summary"] if old_meta else ""))[:4000]
        genre = str(changes.get("genre", old_meta["genre"] if old_meta else ""))[:120]
        try:
            goal = max(1000, int(changes.get("goal", old_meta["goal"] if old_meta else 50000)))
        except Exception:
            goal = int(old_meta["goal"]) if old_meta else 50000
        book_status = str(changes.get("book_status", old_meta["book_status"] if old_meta else "writing"))[:40]
        conn.execute(
            "INSERT INTO app_project_meta(project_id,summary,genre,goal,book_status,updated_at) VALUES(?,?,?,?,?,?) "
            "ON CONFLICT(project_id) DO UPDATE SET summary=excluded.summary, genre=excluded.genre, "
            "goal=excluded.goal, book_status=excluded.book_status, updated_at=excluded.updated_at",
            (pid, summary, genre, goal, book_status, now_iso),
        )
        old_prof_d = dict(old_prof) if old_prof else {}
        channel = str(changes.get("channel", old_prof_d.get("channel", "")))[:80]
        pov = str(changes.get("pov", old_prof_d.get("pov", "")))[:80]
        protagonist = str(changes.get("protagonist", old_prof_d.get("protagonist", "")))[:120]
        platform = str(changes.get("platform", old_prof_d.get("platform", "")))[:80]
        cover_theme = str(changes.get("cover_theme", old_prof_d.get("cover_theme", "ink")))[:40]
        preset_id = str(changes.get("preset_id", old_prof_d.get("preset_id", "")))[:80]
        try:
            target_ch = max(0, int(changes.get("target_chapters", old_prof_d.get("target_chapters", 0))))
        except Exception:
            target_ch = int(old_prof_d.get("target_chapters") or 0)
        try:
            total_vol = max(0, int(changes.get("total_volumes", old_prof_d.get("total_volumes", 0))))
        except Exception:
            total_vol = int(old_prof_d.get("total_volumes") or 0)
        try:
            wpc_val = max(0, int(changes.get("words_per_chapter", old_prof_d.get("words_per_chapter", 0))))
        except Exception:
            wpc_val = int(old_prof_d.get("words_per_chapter") or 0)
        if "tags" in changes:
            traw = changes["tags"]
            tags = [x.strip() for x in re.split(r"[、,，]+", traw) if x.strip()] if isinstance(traw, str) else [str(x).strip() for x in (traw or []) if str(x).strip()]
        else:
            tags = _json_loads(old_prof_d.get("tags_json"), [])
        conn.execute(
            "INSERT INTO app_studio_project_profile(project_id,channel,pov,target_chapters,total_volumes,words_per_chapter,protagonist,tags_json,cover_theme,platform,preset_id,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET "
            "channel=excluded.channel, pov=excluded.pov, target_chapters=excluded.target_chapters, "
            "total_volumes=excluded.total_volumes, words_per_chapter=excluded.words_per_chapter, "
            "protagonist=excluded.protagonist, tags_json=excluded.tags_json, cover_theme=excluded.cover_theme, "
            "platform=excluded.platform, preset_id=excluded.preset_id, updated_at=excluded.updated_at",
            (pid, channel, pov, target_ch, total_vol, wpc_val, protagonist, _json_dumps(tags[:24]), cover_theme, platform, preset_id, now_iso),
        )
        if section == "charter":
            cur_ch_props = _mext_t._read_project_charter(conn, pid, bid) or {}
            merged_ch = {
                **dict(cur_ch_props),
                "genre": genre or cur_ch_props.get("genre", ""),
                "channel": channel or cur_ch_props.get("channel", ""),
                "platform": platform or cur_ch_props.get("platform", ""),
                "pov": pov or cur_ch_props.get("pov", ""),
                "protagonist_name": protagonist or cur_ch_props.get("protagonist_name", ""),
                "tropes": tags[:6] if ("tags" in changes or not cur_ch_props.get("tropes")) else cur_ch_props.get("tropes"),
                "preset_id": preset_id or cur_ch_props.get("preset_id", ""),
            }
            if wpc_val > 0 or not merged_ch.get("words_per_chapter"):
                merged_ch["words_per_chapter"] = wpc_val or 3000
            if total_vol > 0 or not merged_ch.get("total_volumes"):
                merged_ch["total_volumes"] = total_vol or 0
            if target_ch > 0:
                merged_ch["target_chapters"] = target_ch
            _mext_t._upsert_project_charter_note(conn, service, pid, bid, merged_ch)
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return {"target_kind": section, "project_id": pid}, before_snap, dict(changes)

    # 2. outline_patch
    if op_kind == "outline_patch":
        action = str(payload.get("action") or "update")
        target_kind = str(payload.get("target_kind") or "")
        target_id = str(payload.get("target_id") or "")
        vol_id = str(payload.get("volume_id") or "")
        changes = payload.get("changes") if isinstance(payload.get("changes"), Mapping) else {}
        bp_row = service.workspace.blueprint_row(conn, pid, bid)
        before_bp = json.loads(_json_dumps(bp_row.get("blueprint") or {}))
        bp = json.loads(_json_dumps(before_bp))
        bp_ver = bp_row.get("version")
        before_meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
        before_snap: dict[str, Any] = {
            "kind": "outline_snapshot",
            "blueprint": before_bp,
            "volume_guides": before_meta.get("volume_guides") or {},
            "stages_by_volume": before_meta.get("stages_by_volume") or {},
            "chapter_plan_exts": before_meta.get("chapter_plan_exts") or {},
            "created_chapter_id": "",
        }

        if action == "materialize":
            vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
            pc = None
            for v in vols:
                if isinstance(v, dict):
                    for item in (v.get("chapters") or []):
                        if isinstance(item, dict) and str(item.get("id") or "") == target_id:
                            pc = item
                            vol_id = str(v.get("id") or vol_id)
                            break
            if pc is None:
                raise LookupError("未找到目标章纲")
            existing_cid = str(pc.get("chapter_id") or "")
            if existing_cid and any(str(c["id"]) == existing_cid for c in service.chapter_rows(conn)):
                return {"target_kind": "chapter_plan", "plan_id": target_id, "chapter_id": existing_cid, "already_materialized": True}, before_snap, {"chapter_id": existing_cid}
            new_cid = service.create_chapter(conn, {
                "title": str(pc.get("title") or "未命名章节"),
                "body": "",
                "status": "草稿",
                "chapter_goal": str(pc.get("goal") or ""),
                "pov": str(pc.get("pov") or ""),
                "hook": str(pc.get("hook") or ""),
            })
            pc["chapter_id"] = new_cid
            service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            conn.execute(
                "INSERT INTO app_chapter_structure(chapter_id,project_id,branch_id,volume_id,plan_id,scenes_json,updated_at) "
                "VALUES(?,?,?,?,?,?,?) ON CONFLICT(chapter_id) DO UPDATE SET volume_id=excluded.volume_id, plan_id=excluded.plan_id, updated_at=excluded.updated_at",
                (new_cid, pid, bid, vol_id, target_id, _json_dumps(pc.get("scenes") or []), now_iso),
            )
            before_snap["created_chapter_id"] = new_cid
            return {"target_kind": "chapter_plan", "plan_id": target_id, "chapter_id": new_cid, "volume_id": vol_id}, before_snap, {"chapter_id": new_cid}

        if action == "reorder":
            order_ids = [str(x) for x in (payload.get("order_ids") or [])]
            if target_kind == "volume":
                vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
                by_id = {str(v.get("id") or ""): v for v in vols if isinstance(v, dict)}
                reordered = [by_id[i] for i in order_ids if i in by_id] + [v for v in vols if isinstance(v, dict) and str(v.get("id") or "") not in set(order_ids)]
                bp["volumes"] = reordered
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            elif target_kind == "chapter_plan":
                vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
                for v in vols:
                    if isinstance(v, dict) and str(v.get("id") or "") == vol_id:
                        chs = v.get("chapters") if isinstance(v.get("chapters"), list) else []
                        by_id = {str(c.get("id") or ""): c for c in chs if isinstance(c, dict)}
                        v["chapters"] = [by_id[i] for i in order_ids if i in by_id] + [c for c in chs if isinstance(c, dict) and str(c.get("id") or "") not in set(order_ids)]
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            return {"target_kind": target_kind, "reordered": order_ids}, before_snap, {"order_ids": order_ids}

        if action == "delete":
            if target_kind == "volume":
                bp["volumes"] = [v for v in (bp.get("volumes") or []) if not (isinstance(v, dict) and str(v.get("id") or "") == target_id)]
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            elif target_kind == "stage":
                conn.execute("DELETE FROM app_studio_volume_stage WHERE project_id=? AND branch_id=? AND id=?", (pid, bid, target_id))
                conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            elif target_kind == "chapter_plan":
                for v in (bp.get("volumes") or []):
                    if isinstance(v, dict) and isinstance(v.get("chapters"), list):
                        v["chapters"] = [c for c in v["chapters"] if not (isinstance(c, dict) and str(c.get("id") or "") == target_id)]
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            return {"target_kind": target_kind, "deleted_id": target_id}, before_snap, {"deleted_id": target_id}

        if action == "create":
            vols = bp.setdefault("volumes", [])
            if target_kind == "volume":
                changes_v, _ = _normalize_changes_map(changes, _VOLUME_KEYS, _VOLUME_ALIASES, volume_mode=True)
                new_vid = target_id or _short_uid("vol_")
                vols.append({"id": new_vid, "title": str(changes_v.get("title") or "新分卷").strip(), "summary": str(changes_v.get("summary") or ""), "chapters": []})
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
                g_patch = {k: changes_v[k] for k in _VOLUME_GUIDE_KEYS if k in changes_v}
                if g_patch:
                    moyu_studio_outline.save_volume_guide(conn, pid, bid, new_vid, g_patch, now_iso)
                return {"target_kind": "volume", "volume_id": new_vid, "action": "create", "written_fields": sorted(changes_v.keys())}, before_snap, {"volume_id": new_vid}
            if target_kind == "stage":
                changes_s, _ = _normalize_changes_map(changes, _STAGE_KEYS, _STAGE_ALIASES)
                new_sid = target_id or _short_uid("stg_")
                stage_obj = {
                    "id": new_sid,
                    "stage_name": str(changes_s.get("stage_name") or "新阶段").strip(),
                    "start_chapter": max(1, _safe_int(changes_s.get("start_chapter"), 1)),
                    "end_chapter": max(1, _safe_int(changes_s.get("end_chapter"), 10)),
                    "pacing_role": str(changes_s.get("pacing_role") or ""),
                    "analysis_thinking": str(changes_s.get("analysis_thinking") or ""),
                    "overview": str(changes_s.get("overview") or ""),
                    "target_entity_snapshot": moyu_studio_outline._clean_str_list(changes_s.get("target_entity_snapshot"), max_items=20, max_len=240),
                }
                moyu_studio_outline.save_volume_stages(conn, pid, bid, vol_id, [stage_obj], now_iso, replace_all=False)
                conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
                return {"target_kind": "stage", "volume_id": vol_id, "stage_id": new_sid, "action": "create", "written_fields": sorted(changes_s.keys())}, before_snap, {"stage_id": new_sid}
            if target_kind == "chapter_plan":
                changes_p, _ = _normalize_changes_map(changes, _CHAPTER_PLAN_KEYS, _CHAPTER_PLAN_ALIASES)
                v = next((x for x in vols if isinstance(x, dict) and str(x.get("id") or "") == vol_id), None)
                if v is None:
                    raise LookupError(f"未找到所属分卷 {vol_id}")
                new_pid = target_id or _short_uid("plan_")
                pc_obj = {
                    "id": new_pid,
                    "title": str(changes_p.get("title") or "新章纲").strip(),
                    "goal": str(changes_p.get("goal") or ""),
                    "pov": str(changes_p.get("pov") or ""),
                    "hook": str(changes_p.get("hook") or ""),
                    "scenes": changes_p.get("scenes") if isinstance(changes_p.get("scenes"), list) else [],
                }
                v.setdefault("chapters", []).append(pc_obj)
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
                ext_patch: dict[str, Any] = {"plan_id": new_pid, "volume_id": vol_id}
                for ek in ("featured_entities", "conflict_beat", "target_metrics"):
                    if ek in changes_p:
                        ext_patch[ek] = changes_p[ek]
                if len(ext_patch) > 2:
                    moyu_studio_outline.save_chapter_plan_exts(conn, pid, bid, [ext_patch], now_iso)
                return {"target_kind": "chapter_plan", "volume_id": vol_id, "plan_id": new_pid, "action": "create", "written_fields": sorted(changes_p.keys())}, before_snap, {"plan_id": new_pid}

        # action == "update"（防空写：0 有效字段直接抛 ValueError，绝不假装「已写入」！）
        if target_kind == "book_master":
            changes_m, _ = _normalize_changes_map(changes, _BOOK_MASTER_KEYS, _BOOK_MASTER_ALIASES)
            written_m: list[str] = []
            for k in ("genre", "tone", "audience", "premise", "outline", "contract"):
                if k in changes_m and changes_m[k] is not None:
                    bp[k] = str(changes_m[k])
                    written_m.append(k)
            if not written_m:
                raise ValueError("全书总纲更新未命中任何有效字段，本次未写入")
            saved_bp = service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            return {"target_kind": "book_master", "blueprint_version": saved_bp.get("version"), "written_fields": written_m}, before_snap, dict(changes_m)

        if target_kind == "volume":
            changes_v, _ = _normalize_changes_map(changes, _VOLUME_KEYS, _VOLUME_ALIASES, volume_mode=True)
            vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
            v = next((x for x in vols if isinstance(x, dict) and str(x.get("id") or "") == target_id), None)
            if v is None:
                raise LookupError(f"未找到分卷 {target_id}")
            bp_dirty = False
            written_v: list[str] = []
            if "title" in changes_v and str(changes_v["title"] or "").strip():
                v["title"] = str(changes_v["title"]).strip()
                bp_dirty = True
                written_v.append("title")
            if "summary" in changes_v and changes_v["summary"] is not None:
                v["summary"] = str(changes_v["summary"])
                bp_dirty = True
                written_v.append("summary")
            guide_patch = {k: changes_v[k] for k in _VOLUME_GUIDE_KEYS if k in changes_v}
            if not bp_dirty and not guide_patch:
                raise ValueError("卷纲更新未命中任何可落盘字段（请核对字段名），本次未写入")
            if bp_dirty:
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            if guide_patch:
                moyu_studio_outline.save_volume_guide(conn, pid, bid, target_id, guide_patch, now_iso)
                written_v.extend(sorted(guide_patch.keys()))
                if not bp_dirty:
                    conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "volume", "volume_id": target_id, "written_fields": written_v}, before_snap, dict(changes_v)

        if target_kind == "stage":
            changes_s, _ = _normalize_changes_map(changes, _STAGE_KEYS, _STAGE_ALIASES)
            existing_stages = before_meta["stages_by_volume"].get(vol_id) or []
            st = next((dict(s) for s in existing_stages if s["id"] == target_id), None)
            if st is None:
                raise LookupError("未找到目标阶段故事线")
            written_s: list[str] = []
            for k in ("stage_name", "pacing_role", "analysis_thinking", "overview"):
                if k in changes_s and changes_s[k] is not None:
                    st[k] = str(changes_s[k])
                    written_s.append(k)
            for k in ("start_chapter", "end_chapter"):
                if k in changes_s and changes_s[k] is not None:
                    try:
                        st[k] = max(1, int(changes_s[k]))
                        written_s.append(k)
                    except Exception:
                        pass
            if "target_entity_snapshot" in changes_s:
                st["target_entity_snapshot"] = moyu_studio_outline._clean_str_list(changes_s["target_entity_snapshot"], max_items=20, max_len=240)
                written_s.append("target_entity_snapshot")
            if not written_s:
                raise ValueError("阶段故事线更新未命中任何有效字段，本次未写入")
            moyu_studio_outline.save_volume_stages(conn, pid, bid, vol_id, [st], now_iso, replace_all=False)
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "stage", "volume_id": vol_id, "stage_id": target_id, "written_fields": written_s}, before_snap, dict(changes_s)

        if target_kind == "chapter_plan":
            changes_p, _ = _normalize_changes_map(changes, _CHAPTER_PLAN_KEYS, _CHAPTER_PLAN_ALIASES)
            vols = bp.get("volumes") if isinstance(bp.get("volumes"), list) else []
            pc = None
            for v in vols:
                if isinstance(v, dict):
                    for item in (v.get("chapters") or []):
                        if isinstance(item, dict) and str(item.get("id") or "") == target_id:
                            pc = item
                            vol_id = str(v.get("id") or vol_id)
                            break
            if pc is None:
                raise LookupError("未找到目标章纲")
            written_p: list[str] = []
            bp_plan_dirty = False
            for k in ("title", "goal", "pov", "hook"):
                if k in changes_p and changes_p[k] is not None:
                    pc[k] = str(changes_p[k])
                    written_p.append(k)
                    bp_plan_dirty = True
            if "scenes" in changes_p and isinstance(changes_p["scenes"], list):
                pc["scenes"] = changes_p["scenes"]
                written_p.append("scenes")
                bp_plan_dirty = True
            ext_patch = {"plan_id": target_id, "volume_id": vol_id}
            for ek in ("featured_entities", "conflict_beat", "target_metrics"):
                if ek in changes_p:
                    ext_patch[ek] = changes_p[ek]
                    written_p.append(ek)
            if not written_p:
                raise ValueError("章纲更新未命中任何有效字段，本次未写入")
            if bp_plan_dirty:
                service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp, "expected_version": bp_ver})
            if len(ext_patch) > 2:
                moyu_studio_outline.save_chapter_plan_exts(conn, pid, bid, [ext_patch], now_iso)
                if not bp_plan_dirty:
                    conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            linked_cid = str(pc.get("chapter_id") or "").strip()
            if not linked_cid:
                st_link = conn.execute(
                    "SELECT chapter_id FROM app_chapter_structure WHERE project_id=? AND branch_id=? AND plan_id=?",
                    (pid, bid, target_id),
                ).fetchone()
                if st_link and st_link["chapter_id"]:
                    linked_cid = str(st_link["chapter_id"])
            if linked_cid and bp_plan_dirty:
                linked_ch = next((c for c in service.chapter_rows(conn) if str(c["id"]) == linked_cid), None)
                if linked_ch is not None:
                    ch_patch: dict[str, Any] = {
                        "chapter_goal": pc.get("goal", ""),
                        "pov": pc.get("pov", ""),
                        "hook": pc.get("hook", ""),
                    }
                    if "title" in changes_p and str(changes_p.get("title") or "").strip():
                        before_snap["linked_chapter_title_before"] = {
                            "chapter_id": linked_cid,
                            "title": str(linked_ch.get("title") or ""),
                        }
                        ch_patch["title"] = str(pc.get("title") or "").strip()
                    service.update_chapter(conn, linked_cid, ch_patch)
            return {"target_kind": "chapter_plan", "volume_id": vol_id, "plan_id": target_id, "written_fields": written_p}, before_snap, dict(changes_p)

    # 3. chapter_op
    if op_kind == "chapter_op":
        action = str(payload.get("action") or "")
        if action == "create":
            new_cid = service.create_chapter(conn, {
                "title": str(payload.get("title") or "未命名章节"),
                "body": str(payload.get("body") or ""),
                "status": str(payload.get("status") or "草稿"),
                "chapter_goal": str(payload.get("chapter_goal") or ""),
                "pov": str(payload.get("pov") or ""),
                "hook": str(payload.get("hook") or ""),
            })
            vid = str(payload.get("volume_id") or "")
            plan_id = str(payload.get("plan_id") or "")
            if vid or plan_id:
                conn.execute(
                    "INSERT INTO app_chapter_structure(chapter_id,project_id,branch_id,volume_id,plan_id,scenes_json,updated_at) "
                    "VALUES(?,?,?,?,?,'[]',?) ON CONFLICT(chapter_id) DO UPDATE SET volume_id=excluded.volume_id, plan_id=excluded.plan_id, updated_at=excluded.updated_at",
                    (new_cid, pid, bid, vid, plan_id, now_iso),
                )
            return {"target_kind": "chapter", "chapter_id": new_cid, "action": "create"}, {"kind": "chapter_created", "chapter_id": new_cid}, {"chapter_id": new_cid}

        if action == "reorder":
            order_ids = [str(x) for x in (payload.get("order_ids") or [])]
            old_ords = [
                {"id": str(r["id"]), "ordinal": int(r["ordinal"])}
                for r in conn.execute(
                    "SELECT id, ordinal FROM document_node WHERE project_id=? AND branch_id=? AND kind='chapter' ORDER BY ordinal ASC",
                    (pid, bid),
                ).fetchall()
            ]
            for idx, cid_o in enumerate(order_ids, start=1):
                conn.execute("UPDATE document_node SET ordinal=? WHERE id=? AND project_id=? AND branch_id=?", (idx, cid_o, pid, bid))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "chapter", "reordered": order_ids}, {"kind": "chapter_reorder", "old_ordinals": old_ords}, {"order_ids": order_ids}

        cid = str(payload.get("chapter_id") or "")
        if action == "restore":
            drow = conn.execute("SELECT deleted_at, reason FROM app_deleted_node WHERE chapter_id=?", (cid,)).fetchone()
            conn.execute("DELETE FROM app_deleted_node WHERE chapter_id=?", (cid,))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return (
                {"target_kind": "chapter", "chapter_id": cid, "action": "restore"},
                {"kind": "chapter_restored", "chapter_id": cid, "deleted_at": str(drow["deleted_at"]) if drow else now_iso, "reason": str(drow["reason"]) if drow else ""},
                {"chapter_id": cid},
            )

        ch = next((c for c in service.chapter_rows(conn) if str(c["id"]) == cid), None)
        if ch is None:
            raise LookupError(f"未找到目标章节 {cid}")

        if action == "soft_delete":
            reason = str(payload.get("reason") or "AI 助手软删除")
            conn.execute("INSERT OR REPLACE INTO app_deleted_node(chapter_id,deleted_at,reason) VALUES(?,?,?)", (cid, now_iso, reason))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "chapter", "chapter_id": cid, "action": "soft_delete"}, {"kind": "chapter_soft_deleted", "chapter_id": cid}, {"deleted": True}

        if action == "assign_volume":
            old_st = conn.execute("SELECT volume_id, plan_id FROM app_chapter_structure WHERE chapter_id=?", (cid,)).fetchone()
            before_snap = {"kind": "chapter_volume", "chapter_id": cid, "existed": old_st is not None, "volume_id": str(old_st["volume_id"]) if old_st else "", "plan_id": str(old_st["plan_id"]) if old_st else ""}
            vid = str(payload.get("volume_id") or "")
            plan_id = str(payload.get("plan_id") or (old_st["plan_id"] if old_st else ""))
            conn.execute(
                "INSERT INTO app_chapter_structure(chapter_id,project_id,branch_id,volume_id,plan_id,scenes_json,updated_at) "
                "VALUES(?,?,?,?,?,'[]',?) ON CONFLICT(chapter_id) DO UPDATE SET volume_id=excluded.volume_id, plan_id=excluded.plan_id, updated_at=excluded.updated_at",
                (cid, pid, bid, vid, plan_id, now_iso),
            )
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "chapter", "chapter_id": cid, "volume_id": vid}, before_snap, {"volume_id": vid}

        if action == "update_meta":
            changes = dict(payload.get("changes") or {})
            before_snap: dict[str, Any] = {
                "kind": "chapter_body_or_meta",
                "chapter_id": cid,
                "before": {k: ch.get(k, "") for k in ("title", "status", "chapter_goal", "pov", "hook", "recap", "next_brief")},
            }
            service.update_chapter(conn, cid, changes)
            # 标题改动时同步联动蓝图关联章纲标题，避免目录与大纲双轨漂移
            if "title" in changes and str(changes.get("title") or "").strip():
                try:
                    st_row = conn.execute("SELECT volume_id, plan_id FROM app_chapter_structure WHERE chapter_id=?", (cid,)).fetchone()
                    plan_id_link = str(st_row["plan_id"] or "") if st_row else ""
                    bp_row = service.workspace.blueprint_row(conn, pid, bid)
                    bp_v = bp_row.get("version")
                    bp_obj = copy.deepcopy(bp_row.get("blueprint") or {})
                    changed_bp = False
                    for vol_i in bp_obj.get("volumes") or []:
                        for pc_i in vol_i.get("chapters") or []:
                            if not isinstance(pc_i, dict):
                                continue
                            if (plan_id_link and str(pc_i.get("id") or "") == plan_id_link) or str(pc_i.get("chapter_id") or "") == cid:
                                before_snap["plan_title_before"] = {"plan_id": str(pc_i.get("id") or ""), "title": str(pc_i.get("title") or "")}
                                pc_i["title"] = str(changes["title"]).strip()
                                changed_bp = True
                                break
                        if changed_bp:
                            break
                    if changed_bp:
                        service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp_obj, "expected_version": bp_v})
                except Exception:
                    pass
            return {"target_kind": "chapter", "chapter_id": cid, "action": "update_meta"}, before_snap, changes

        if action == "append_prose":
            old_body = str(ch.get("body") or "")
            add_body = str(payload.get("body") or "")
            new_body = (old_body.rstrip() + "\n\n" + add_body.lstrip()) if old_body.strip() else add_body
            service.update_chapter(conn, cid, {"body": new_body})
            return (
                {"target_kind": "chapter", "chapter_id": cid, "action": "append_prose", "added_chars": len(add_body)},
                {"kind": "chapter_body_or_meta", "chapter_id": cid, "before": {"body": old_body}},
                {"body_chars": len(new_body)},
            )

        if action == "replace_body":
            old_body = str(ch.get("body") or "")
            new_body = str(payload.get("body") or "")
            service.update_chapter(conn, cid, {"body": new_body})
            return (
                {"target_kind": "chapter", "chapter_id": cid, "action": "replace_body", "body_chars": len(new_body)},
                {"kind": "chapter_body_or_meta", "chapter_id": cid, "before": {"body": old_body}},
                {"body_chars": len(new_body)},
            )

    # 4. prose_edits
    if op_kind == "prose_edits":
        cid = str(payload.get("chapter_id") or "")
        edits = list(payload.get("edits") or [])
        accepted_ids = (options or {}).get("accepted_ids")
        if isinstance(accepted_ids, list):
            id_set = {str(x) for x in accepted_ids}
            edits = [e for e in edits if str(e.get("id") or "") in id_set]
            if not edits:
                raise ValueError("未勾选任何待应用的改稿条目，本次未写入正文。")
        ch = next((c for c in service.chapter_rows(conn) if str(c["id"]) == cid), None)
        if ch is None:
            raise LookupError("未找到目标正文章节")
        old_body = str(ch.get("body") or "")
        cur_body = old_body
        applied_count = 0
        results: list[dict[str, Any]] = []
        for idx, patch in enumerate(edits):
            loc = locate_prose_patch(cur_body, str(patch.get("old_text") or ""), str(patch.get("context_before") or ""), str(patch.get("context_after") or ""))
            if not loc["found"]:
                results.append({"index": idx, "id": patch.get("id", ""), "applied": False, "reason": "未在当前正文中定位到原文"})
                continue
            matched_seg = cur_body[loc["start"]:loc["end"]]
            rep_txt = str(patch.get("new_text") or "")
            if matched_seg.startswith("\u3000\u3000") and not rep_txt.startswith("\u3000") and rep_txt.strip():
                rep_txt = "\u3000\u3000" + rep_txt.lstrip(" ")
            elif matched_seg.startswith("\u3000") and not rep_txt.startswith("\u3000") and rep_txt.strip():
                rep_txt = "\u3000" + rep_txt.lstrip(" ")
            cur_body = cur_body[:loc["start"]] + rep_txt + cur_body[loc["end"]:]
            applied_count += 1
            results.append({"index": idx, "id": patch.get("id", ""), "applied": True, "tier": loc["tier"]})
        if edits and applied_count == 0:
            raise ValueError("未能定位任何待修改原文（可能正文已变动），本次未写入，请重新生成改稿建议。")
        if applied_count > 0:
            service.update_chapter(conn, cid, {"body": cur_body})
        return (
            {"target_kind": "chapter", "chapter_id": cid, "applied_count": applied_count, "total_count": len(edits), "results": results},
            {"kind": "chapter_body_or_meta", "chapter_id": cid, "before": {"body": old_body}},
            {"applied_count": applied_count},
        )

    # 5. record_patch
    if op_kind == "record_patch":
        action = str(payload.get("action") or payload.get("mode") or "update")
        rid = str(payload.get("record_id") or "")
        changes = payload.get("changes") if isinstance(payload.get("changes"), Mapping) else {}
        aliases_raw = changes.get("aliases")
        if isinstance(aliases_raw, str):
            aliases = [x.strip() for x in re.split(r"[、,，\n]+", aliases_raw) if x.strip()]
        elif isinstance(aliases_raw, list):
            aliases = [str(x).strip() for x in aliases_raw if str(x).strip()]
        else:
            aliases = None

        if action == "create" or not rid:
            new_id = service.uid("ent_")
            rtype = service.bounded_text(changes.get("type") or "其他", 100, "record type")
            rname = service.bounded_text(changes.get("name") or "未命名", 500, "record name")
            rdesc = service.bounded_text(changes.get("description") or "", 20_000, "record description")
            raliases = service.aliases_input(aliases or [])
            decl = service.records_store.normalize_scope(changes.get("scope") if isinstance(changes.get("scope"), Mapping) else {})
            conn.execute(
                "INSERT INTO entity(id,project_id,kind,canonical_name,aliases_json,status) VALUES(?,?,?,?,?,?)",
                (new_id, pid, rtype, rname, service.json_text(raliases), "active"),
            )
            conn.execute("INSERT INTO app_entity_meta(entity_id,description,updated_at) VALUES(?,?,?)", (new_id, rdesc, now_iso))
            service.records_store.write_scope(conn, new_id, decl, now_iso)
            service.append_event(conn, new_id, "entity.created", {"type": rtype, "name": rname, "aliases": raliases, "description": rdesc, **decl})
            return (
                {"target_kind": "record", "record_id": new_id, "mode": "create", "name": rname},
                {"kind": "record_created", "record_id": new_id},
                {"record_id": new_id, "name": rname},
            )

        cur = conn.execute(
            "SELECT e.kind, e.canonical_name, e.aliases_json, e.status, COALESCE(m.description,'') AS description "
            "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id=e.id WHERE e.id=? AND e.project_id=?",
            (rid, pid),
        ).fetchone()
        if cur is None:
            raise LookupError("目标设定卡不存在")
        prev_scope = service.records_store.read_scope(conn, rid)
        before_snap = {
            "kind": "record_updated",
            "record_id": rid,
            "kind_val": str(cur["kind"]),
            "canonical_name": str(cur["canonical_name"]),
            "aliases_json": str(cur["aliases_json"] or "[]"),
            "status": str(cur["status"] or "active"),
            "description": str(cur["description"] or ""),
            "scope": prev_scope,
        }
        if action in {"archive", "restore"}:
            next_status = "archived" if action == "archive" else "active"
            conn.execute("UPDATE entity SET status=? WHERE id=? AND project_id=?", (next_status, rid, pid))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "record", "record_id": rid, "mode": action, "name": str(cur["canonical_name"])}, before_snap, {"status": next_status}

        rtype = service.bounded_text(changes.get("type", cur["kind"]), 100, "record type")
        rname = service.bounded_text(changes.get("name", cur["canonical_name"]), 500, "record name")
        rdesc = service.bounded_text(changes.get("description", cur["description"]), 20_000, "record description")
        old_aliases = _json_loads(cur["aliases_json"], [])
        if isinstance(old_aliases, dict):
            old_aliases = old_aliases.get("aliases", [])
        raliases = service.aliases_input(aliases if aliases is not None else old_aliases)
        decl = service.records_store.normalize_scope(changes.get("scope") if isinstance(changes.get("scope"), Mapping) else {}, prev_scope)
        conn.execute("UPDATE entity SET kind=?, canonical_name=?, aliases_json=? WHERE id=? AND project_id=?", (rtype, rname, service.json_text(raliases), rid, pid))
        conn.execute("INSERT OR REPLACE INTO app_entity_meta(entity_id,description,updated_at) VALUES(?,?,?)", (rid, rdesc, now_iso))
        service.records_store.write_scope(conn, rid, decl, now_iso)
        service.append_event(conn, rid, "entity.updated", {"type": rtype, "name": rname, "aliases": raliases, "description": rdesc, **decl})
        return {"target_kind": "record", "record_id": rid, "mode": "update", "name": rname}, before_snap, {"record_id": rid, "name": rname}

    # 6. character_state_op
    if op_kind == "character_state_op":
        ename = str(payload.get("entity_name") or "").strip()
        attr = str(payload.get("attribute") or "").strip()
        val = str(payload.get("value") or "").strip()
        ord_num = int(payload.get("chapter_ordinal") or 0)
        created_entities: list[str] = []
        eid = _ensure_entity_by_name(conn, service, pid, ename, "人物", now_iso, created_entities)
        closed_ids = [
            str(r["id"]) for r in conn.execute(
                "SELECT id FROM character_state WHERE project_id=? AND branch_id=? AND entity_id=? AND attribute=? AND (valid_end IS NULL OR valid_end='')",
                (pid, bid, eid, attr),
            ).fetchall()
        ]
        close_iso, open_iso = _next_monotonic_iso_pair(conn, pid, bid, eid, attr)
        if closed_ids:
            conn.execute(
                "UPDATE character_state SET valid_end=? WHERE project_id=? AND branch_id=? AND entity_id=? AND attribute=? AND (valid_end IS NULL OR valid_end='')",
                (close_iso, pid, bid, eid, attr),
            )
        csid = f"cs_{uuid.uuid4().hex[:12]}"
        kscope = _json_dumps({"available_from": ord_num}) if ord_num else "{}"
        conn.execute(
            "INSERT INTO character_state(id,project_id,branch_id,entity_id,attribute,value_json,event_id,valid_start,valid_end,knowledge_scope_json,source_assertion_id) "
            "VALUES(?,?,?,?,?,?,NULL,?,NULL,?,NULL)",
            (csid, pid, bid, eid, attr, _json_dumps(val), open_iso, kscope),
        )
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return (
            {"target_kind": "character_state", "id": csid, "entity_id": eid, "attribute": attr, "value": val},
            {"kind": "character_state_inserted", "state_id": csid, "reopen_ids": closed_ids, "created_entities": created_entities},
            {"state_id": csid, "value": val},
        )

    # 7. wiki_graph_op
    if op_kind == "wiki_graph_op":
        target = str(payload.get("target") or "wiki_note")
        action = str(payload.get("action") or "upsert")
        if target == "wiki_note":
            nid = str(payload.get("note_id") or "").strip()
            title_s = str(payload.get("title") or "").strip()
            existing = None
            if nid:
                existing = conn.execute("SELECT * FROM app_studio_wiki_note WHERE id=? AND project_id=? AND branch_id=?", (nid, pid, bid)).fetchone()
            if existing is None and title_s:
                existing = conn.execute("SELECT * FROM app_studio_wiki_note WHERE project_id=? AND branch_id=? AND title=? LIMIT 1", (pid, bid, title_s)).fetchone()
            if action == "delete":
                if existing is None:
                    raise LookupError("未找到待删除的 Wiki 笔记")
                before_snap = {"kind": "wiki_note_deleted", "row": dict(existing)}
                conn.execute("DELETE FROM app_studio_wiki_note WHERE id=?", (existing["id"],))
                conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
                return {"target_kind": "wiki_note", "deleted_id": str(existing["id"])}, before_snap, {"deleted": True}
            if existing is not None:
                before_snap = {"kind": "wiki_note_updated", "row": dict(existing)}
                n_title = title_s or str(existing["title"])
                n_type = str(payload.get("note_type") or existing["note_type"] or "设定")
                n_aliases = _json_dumps(payload["aliases"]) if payload.get("aliases") is not None else str(existing["aliases_json"] or "[]")
                n_tags = _json_dumps(payload["tags"]) if payload.get("tags") is not None else str(existing["tags_json"] or "[]")
                n_props = _json_dumps(payload["properties"]) if payload.get("properties") is not None else str(existing["properties_json"] or "{}")
                n_body = str(payload["markdown_body"]) if payload.get("markdown_body") is not None else str(existing["markdown_body"] or "")
                n_pin = (1 if payload["pinned"] else 0) if payload.get("pinned") is not None else int(existing["pinned"] or 0)
                outlinks = re.findall(r"\[\[([^\[\]]+)\]\]", n_body)
                conn.execute(
                    "UPDATE app_studio_wiki_note SET title=?, note_type=?, aliases_json=?, tags_json=?, properties_json=?, markdown_body=?, outlinks_json=?, pinned=?, updated_at=? WHERE id=?",
                    (n_title, n_type, n_aliases, n_tags, n_props, n_body, _json_dumps(outlinks[:64]), n_pin, now_iso, existing["id"]),
                )
                conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
                return {"target_kind": "wiki_note", "note_id": str(existing["id"]), "mode": "update"}, before_snap, {"note_id": str(existing["id"])}
            new_nid = nid or _short_uid("wiki_")
            n_body = str(payload.get("markdown_body") or "")
            outlinks = re.findall(r"\[\[([^\[\]]+)\]\]", n_body)
            conn.execute(
                "INSERT INTO app_studio_wiki_note(id,project_id,branch_id,slug,title,note_type,aliases_json,tags_json,properties_json,markdown_body,outlinks_json,source_entity_id,pinned,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    new_nid, pid, bid, new_nid, title_s or "未命名笔记", str(payload.get("note_type") or "设定"),
                    _json_dumps(payload.get("aliases") or []), _json_dumps(payload.get("tags") or []),
                    _json_dumps(payload.get("properties") or {}), n_body, _json_dumps(outlinks[:64]), "",
                    1 if payload.get("pinned") else 0, now_iso,
                ),
            )
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "wiki_note", "note_id": new_nid, "mode": "create"}, {"kind": "wiki_note_created", "note_id": new_nid}, {"note_id": new_nid}

        # relation
        rel_id = str(payload.get("relation_id") or "").strip()
        fn = str(payload.get("from_name") or "").strip()
        tn = str(payload.get("to_name") or "").strip()
        rt = str(payload.get("relation_type") or "").strip()
        nt = str(payload.get("note") or "").strip()
        if action == "delete":
            row = conn.execute("SELECT * FROM app_story_relation WHERE id=? AND project_id=? AND branch_id=?", (rel_id, pid, bid)).fetchone() if rel_id else None
            if row is None and fn and tn:
                row = conn.execute(
                    "SELECT r.* FROM app_story_relation r JOIN entity ef ON ef.id=r.from_entity_id JOIN entity et ON et.id=r.to_entity_id "
                    "WHERE r.project_id=? AND r.branch_id=? AND ef.canonical_name=? AND et.canonical_name=? AND r.status!='archived' LIMIT 1",
                    (pid, bid, fn, tn),
                ).fetchone()
            if row is None:
                raise LookupError("未找到待删除的人物关系连线")
            conn.execute("UPDATE app_story_relation SET status='archived', updated_at=? WHERE id=?", (now_iso, row["id"]))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "relation", "deleted_id": str(row["id"])}, {"kind": "relation_updated", "row": dict(row)}, {"deleted": True}

        created_entities: list[str] = []
        feid = _ensure_entity_by_name(conn, service, pid, fn, "人物", now_iso, created_entities)
        teid = _ensure_entity_by_name(conn, service, pid, tn, "人物", now_iso, created_entities)
        dup = conn.execute(
            "SELECT * FROM app_story_relation WHERE project_id=? AND branch_id=? AND from_entity_id=? AND to_entity_id=? AND relation_type=? AND status!='archived'",
            (pid, bid, feid, teid, rt),
        ).fetchone()
        if dup is not None:
            before_snap = {"kind": "relation_updated", "row": dict(dup)}
            conn.execute("UPDATE app_story_relation SET note=?, updated_at=? WHERE id=?", (nt or dup["note"], now_iso, dup["id"]))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "relation", "relation_id": str(dup["id"]), "mode": "update"}, before_snap, {"relation_id": str(dup["id"])}
        new_rid = f"rel_{uuid.uuid4().hex[:12]}"
        conn.execute(
            "INSERT INTO app_story_relation(id,project_id,branch_id,from_entity_id,to_entity_id,relation_type,note,status,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?,'active',?,?)",
            (new_rid, pid, bid, feid, teid, rt, nt, now_iso, now_iso),
        )
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return (
            {"target_kind": "relation", "relation_id": new_rid, "mode": "create"},
            {"kind": "relation_created", "relation_id": new_rid, "created_entities": created_entities},
            {"relation_id": new_rid},
        )

    # 8. world_ledger_op
    if op_kind == "world_ledger_op":
        target = str(payload.get("target") or "")
        action = str(payload.get("action") or "create")

        if target == "replace_across_book":
            find_text = str(payload.get("find_text") or "")
            replace_text = str(payload.get("replace_text") or "")
            scope_ids = set(payload.get("chapter_ids") or [])
            before_bodies: dict[str, str] = {}
            total_hits = 0
            for ch in service.chapter_rows(conn):
                cid_r = str(ch["id"])
                if scope_ids and cid_r not in scope_ids:
                    continue
                old_b = str(ch.get("body") or "")
                cnt = old_b.count(find_text)
                if cnt > 0:
                    before_bodies[cid_r] = old_b
                    service.update_chapter(conn, cid_r, {"body": old_b.replace(find_text, replace_text)})
                    total_hits += cnt
            return (
                {"target_kind": "replace_across_book", "chapters_updated": len(before_bodies), "total_hits": total_hits},
                {"kind": "multi_chapter_bodies", "before_bodies": before_bodies},
                {"chapters_updated": len(before_bodies), "total_hits": total_hits},
            )

        if target == "foreshadow":
            plot_id = str(payload.get("plot_id") or "").strip()
            plot_text = str(payload.get("plot_text") or "").strip()
            stage = str(payload.get("stage") or "setup").strip()
            ch_id = str(payload.get("chapter_id") or "").strip() or None
            note_s = str(payload.get("note") or "").strip()[:240]
            row = None
            if plot_id:
                row = conn.execute("SELECT * FROM app_plot_item WHERE id=? AND project_id=? AND branch_id=?", (plot_id, pid, bid)).fetchone()
            elif plot_text:
                row = conn.execute("SELECT * FROM app_plot_item WHERE project_id=? AND branch_id=? AND archived=0 AND text=?", (pid, bid, plot_text)).fetchone()
            if action == "archive":
                if row is None:
                    raise LookupError("未找到要归档的伏笔")
                conn.execute("UPDATE app_plot_item SET archived=1, updated_at=? WHERE id=?", (now_iso, row["id"]))
                conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
                return {"target_kind": "foreshadow", "plot_id": str(row["id"]), "archived": True}, {"kind": "plot_updated", "row": dict(row)}, {"archived": True}
            if row is not None:
                before_snap = {"kind": "plot_updated", "row": dict(row), "created_link_id": ""}
                conn.execute("UPDATE app_plot_item SET stage=?, text=?, updated_at=? WHERE id=?", (stage, plot_text or row["text"], now_iso, row["id"]))
                pid_use = str(row["id"])
            else:
                pid_use = plot_id or _short_uid("plot_")
                before_snap = {"kind": "plot_created", "plot_id": pid_use, "created_link_id": ""}
                conn.execute(
                    "INSERT INTO app_plot_item(id,project_id,branch_id,stage,text,created_at,updated_at,archived) VALUES(?,?,?,?,?,?,?,0)",
                    (pid_use, pid, bid, stage, plot_text or "未命名伏笔", now_iso, now_iso),
                )
            if ch_id:
                lkind = "plant" if stage == "setup" else stage
                lid = _short_uid("fl_")
                conn.execute(
                    "INSERT INTO app_foreshadow_link(id,project_id,branch_id,plot_id,chapter_id,kind,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                    (lid, pid, bid, pid_use, ch_id, lkind, note_s, now_iso, now_iso),
                )
                before_snap["created_link_id"] = lid
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "foreshadow", "plot_id": pid_use, "stage": stage}, before_snap, {"plot_id": pid_use, "stage": stage}

        if target == "timeline":
            ev_id = str(payload.get("event_id") or "").strip()
            if action == "delete":
                row = conn.execute("SELECT * FROM app_timeline_event WHERE id=? AND project_id=? AND branch_id=?", (ev_id, pid, bid)).fetchone()
                if row is None:
                    raise LookupError("未找到要删除的时间线事件")
                conn.execute("DELETE FROM app_timeline_event WHERE id=?", (ev_id,))
                conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
                return {"target_kind": "timeline", "deleted_id": ev_id}, {"kind": "timeline_deleted", "row": dict(row)}, {"deleted": True}
            if action == "update" and ev_id:
                row = conn.execute("SELECT * FROM app_timeline_event WHERE id=? AND project_id=? AND branch_id=?", (ev_id, pid, bid)).fetchone()
                if row is None:
                    raise LookupError("未找到目标时间线事件")
                conn.execute(
                    "UPDATE app_timeline_event SET title=?, event_time=?, summary=?, status=?, updated_at=? WHERE id=?",
                    (
                        str(payload.get("title") or row["title"]),
                        str(payload.get("event_time") or row["event_time"]),
                        str(payload.get("event_summary") or row["summary"]),
                        str(payload.get("status") or row["status"]),
                        now_iso, ev_id,
                    ),
                )
                conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
                return {"target_kind": "timeline", "event_id": ev_id}, {"kind": "timeline_updated", "row": dict(row)}, {"event_id": ev_id}
            new_ev = ev_id or _short_uid("tl_")
            max_ord = conn.execute("SELECT COALESCE(MAX(ordinal),0) FROM app_timeline_event WHERE project_id=? AND branch_id=?", (pid, bid)).fetchone()[0]
            ch_id = str(payload.get("chapter_id") or "").strip() or None
            conn.execute(
                "INSERT INTO app_timeline_event(id,project_id,branch_id,title,event_time,chapter_id,entity_ids_json,summary,status,ordinal,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,'[]',?,?,?, ?,?)",
                (new_ev, pid, bid, str(payload.get("title") or "新事件")[:80], str(payload.get("event_time") or "")[:48], ch_id, str(payload.get("event_summary") or "")[:300], str(payload.get("status") or "occurred"), int(max_ord) + 1, now_iso, now_iso),
            )
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "timeline", "event_id": new_ev}, {"kind": "timeline_created", "event_id": new_ev}, {"event_id": new_ev}

        if target == "memory":
            mem_id = str(payload.get("memory_id") or "").strip()
            if action in {"update", "archive"} and mem_id:
                row = conn.execute("SELECT * FROM candidate_memory WHERE id=? AND project_id=? AND branch_id=?", (mem_id, pid, bid)).fetchone()
                if row is None:
                    raise LookupError("未找到目标记忆条目")
                next_st = "rejected" if action == "archive" else str(payload.get("status") or "accepted")
                conn.execute("UPDATE candidate_memory SET status=?, reviewed_at=? WHERE id=?", (next_st, now_iso, mem_id))
                conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
                return {"target_kind": "memory", "memory_id": mem_id, "status": next_st}, {"kind": "memory_updated", "row": dict(row)}, {"status": next_st}
            new_mid = mem_id or _short_uid("mem_")
            m_payload = {"name": str(payload.get("name") or ""), "text": str(payload.get("note") or payload.get("name") or ""), "source": "partner"}
            actor_id = service.actor_id()
            conn.execute(
                "INSERT INTO candidate_memory(id,project_id,branch_id,source_span_id,entity_id,kind,payload_json,status,confidence,created_at,reviewed_at,reviewed_by,created_by) "
                "VALUES(?,?,?,NULL,NULL,?,?,?,1.0,?,?,?,?)",
                (new_mid, pid, bid, str(payload.get("kind") or "fact")[:40], _json_dumps(m_payload), str(payload.get("status") or "accepted"), now_iso, now_iso, actor_id, actor_id),
            )
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
            return {"target_kind": "memory", "memory_id": new_mid}, {"kind": "memory_created", "memory_id": new_mid}, {"memory_id": new_mid}

        if target == "batch_commit":
            raw_batch = payload.get("batch") if isinstance(payload.get("batch"), Mapping) else {}
            batch, _ = _normalize_batch_commit(raw_batch)
            ch_id = str(payload.get("chapter_id") or "")
            sub_snaps: list[dict[str, Any]] = []
            counts = {"character_states": 0, "relationships": 0, "timeline_events": 0, "foreshadow_updates": 0}
            for st in batch["character_states"]:
                _, b_s, _ = execute_structured_operation(conn, service, pid, bid, "character_state_op", st, now_iso)
                sub_snaps.append(b_s)
                counts["character_states"] += 1
            for rel in batch["relationships"]:
                _, b_s, _ = execute_structured_operation(
                    conn, service, pid, bid, "wiki_graph_op",
                    {"target": "relation", "action": "upsert", "from_name": rel["from_name"], "to_name": rel["to_name"], "relation_type": rel["relation_type"], "note": rel.get("note", "")},
                    now_iso,
                )
                sub_snaps.append(b_s)
                counts["relationships"] += 1
            for ev in batch["timeline_events"]:
                _, b_s, _ = execute_structured_operation(
                    conn, service, pid, bid, "world_ledger_op",
                    {"target": "timeline", "action": "create", "title": ev["title"], "event_time": ev.get("event_time", ""), "event_summary": ev.get("event_summary", ""), "chapter_id": ch_id},
                    now_iso,
                )
                sub_snaps.append(b_s)
                counts["timeline_events"] += 1
            for fs in batch["foreshadow_updates"]:
                _, b_s, _ = execute_structured_operation(
                    conn, service, pid, bid, "world_ledger_op",
                    {"target": "foreshadow", "action": "update" if fs.get("plot_id") else "create", "plot_id": fs.get("plot_id", ""), "plot_text": fs.get("plot_text", ""), "stage": fs.get("stage") or "develop", "chapter_id": ch_id, "note": fs.get("note", "")},
                    now_iso,
                )
                sub_snaps.append(b_s)
                counts["foreshadow_updates"] += 1
            if sum(counts.values()) == 0:
                raise ValueError("批量世界台账未能写入任何有效记录，请检查条目字段")
            return {"target_kind": "batch_commit", "counts": counts}, {"kind": "composite", "sub_snapshots": sub_snaps}, counts

    raise ValueError(f"不支持的写入操作类型：{op_kind}")


# ---------------------------------------------------------------------------
# 6. 逆序快照回滚引擎（绝不违反不可变 document_revision 约束）
# ---------------------------------------------------------------------------

def rollback_single_snapshot(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    snap: Mapping[str, Any],
    now_iso: str,
) -> None:
    kind = str(snap.get("kind") or "")
    if not kind:
        return

    if kind == "composite":
        for sub in reversed(list(snap.get("sub_snapshots") or [])):
            if isinstance(sub, Mapping):
                rollback_single_snapshot(conn, service, pid, bid, sub, now_iso)
        return

    if kind == "chapter_body_or_meta":
        cid = str(snap.get("chapter_id") or "")
        before = snap.get("before") if isinstance(snap.get("before"), Mapping) else {}
        if cid and before:
            service.update_chapter(conn, cid, dict(before))
        plan_tb = snap.get("plan_title_before") if isinstance(snap.get("plan_title_before"), Mapping) else None
        if plan_tb and plan_tb.get("plan_id"):
            try:
                bp_row = service.workspace.blueprint_row(conn, pid, bid)
                bp_v = bp_row.get("version")
                bp_obj = copy.deepcopy(bp_row.get("blueprint") or {})
                changed_bp = False
                for vol_i in bp_obj.get("volumes") or []:
                    for pc_i in vol_i.get("chapters") or []:
                        if isinstance(pc_i, dict) and str(pc_i.get("id") or "") == str(plan_tb["plan_id"]):
                            pc_i["title"] = str(plan_tb.get("title") or "")
                            changed_bp = True
                            break
                    if changed_bp:
                        break
                if changed_bp:
                    service.workspace.put_blueprint(conn, pid, bid, {"blueprint": bp_obj, "expected_version": bp_v})
            except Exception:
                pass
        return

    if kind == "multi_chapter_bodies":
        for cid_r, old_b in (snap.get("before_bodies") or {}).items():
            service.update_chapter(conn, str(cid_r), {"body": str(old_b)})
        return

    if kind == "chapter_created":
        cid = str(snap.get("chapter_id") or "")
        if cid:
            conn.execute("INSERT OR REPLACE INTO app_deleted_node(chapter_id,deleted_at,reason) VALUES(?,?,?)", (cid, now_iso, "一键撤销 AI 新建章节"))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "chapter_soft_deleted":
        cid = str(snap.get("chapter_id") or "")
        if cid:
            conn.execute("DELETE FROM app_deleted_node WHERE chapter_id=?", (cid,))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "chapter_restored":
        cid = str(snap.get("chapter_id") or "")
        if cid:
            conn.execute("INSERT OR REPLACE INTO app_deleted_node(chapter_id,deleted_at,reason) VALUES(?,?,?)", (cid, str(snap.get("deleted_at") or now_iso), str(snap.get("reason") or "")))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "chapter_reorder":
        for item in (snap.get("old_ordinals") or []):
            conn.execute("UPDATE document_node SET ordinal=? WHERE id=? AND project_id=? AND branch_id=?", (int(item["ordinal"]), str(item["id"]), pid, bid))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "chapter_volume":
        cid = str(snap.get("chapter_id") or "")
        if snap.get("existed"):
            conn.execute("UPDATE app_chapter_structure SET volume_id=?, plan_id=?, updated_at=? WHERE chapter_id=?", (str(snap.get("volume_id") or ""), str(snap.get("plan_id") or ""), now_iso, cid))
        else:
            conn.execute("DELETE FROM app_chapter_structure WHERE chapter_id=?", (cid,))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "outline_snapshot":
        bp_row = service.workspace.blueprint_row(conn, pid, bid)
        service.workspace.put_blueprint(conn, pid, bid, {"blueprint": snap.get("blueprint") or {}, "expected_version": bp_row.get("version")})
        conn.execute("DELETE FROM app_studio_volume_guide WHERE project_id=? AND branch_id=?", (pid, bid))
        for vid, g in (snap.get("volume_guides") or {}).items():
            if isinstance(g, Mapping):
                moyu_studio_outline.save_volume_guide(conn, pid, bid, str(vid), dict(g), now_iso)
        conn.execute("DELETE FROM app_studio_volume_stage WHERE project_id=? AND branch_id=?", (pid, bid))
        for vid, slist in (snap.get("stages_by_volume") or {}).items():
            if isinstance(slist, list) and slist:
                moyu_studio_outline.save_volume_stages(conn, pid, bid, str(vid), slist, now_iso, replace_all=False)
        conn.execute("DELETE FROM app_studio_chapter_plan_ext WHERE project_id=? AND branch_id=?", (pid, bid))
        exts = list((snap.get("chapter_plan_exts") or {}).values())
        if exts:
            moyu_studio_outline.save_chapter_plan_exts(conn, pid, bid, exts, now_iso)
        created_cid = str(snap.get("created_chapter_id") or "")
        if created_cid:
            conn.execute("INSERT OR REPLACE INTO app_deleted_node(chapter_id,deleted_at,reason) VALUES(?,?,?)", (created_cid, now_iso, "撤销章纲实体化"))
        linked_tb = snap.get("linked_chapter_title_before") if isinstance(snap.get("linked_chapter_title_before"), Mapping) else None
        if linked_tb and linked_tb.get("chapter_id"):
            try:
                service.update_chapter(conn, str(linked_tb["chapter_id"]), {"title": str(linked_tb.get("title") or "")})
            except Exception:
                pass
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "record_created":
        rid = str(snap.get("record_id") or "")
        if rid:
            conn.execute("UPDATE entity SET status='archived' WHERE id=? AND project_id=?", (rid, pid))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "record_updated":
        rid = str(snap.get("record_id") or "")
        if rid:
            conn.execute(
                "UPDATE entity SET kind=?, canonical_name=?, aliases_json=?, status=? WHERE id=? AND project_id=?",
                (str(snap.get("kind_val") or "其他"), str(snap.get("canonical_name") or ""), str(snap.get("aliases_json") or "[]"), str(snap.get("status") or "active"), rid, pid),
            )
            conn.execute("INSERT OR REPLACE INTO app_entity_meta(entity_id,description,updated_at) VALUES(?,?,?)", (rid, str(snap.get("description") or ""), now_iso))
            if isinstance(snap.get("scope"), Mapping):
                service.records_store.write_scope(conn, rid, dict(snap["scope"]), now_iso)
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "character_state_inserted":
        sid = str(snap.get("state_id") or "")
        if sid:
            conn.execute("DELETE FROM character_state WHERE id=? AND project_id=? AND branch_id=?", (sid, pid, bid))
        for old_id in (snap.get("reopen_ids") or []):
            conn.execute("UPDATE character_state SET valid_end=NULL WHERE id=? AND project_id=? AND branch_id=?", (str(old_id), pid, bid))
        for ceid in (snap.get("created_entities") or []):
            conn.execute("UPDATE entity SET status='archived' WHERE id=? AND project_id=?", (str(ceid), pid))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "wiki_note_created":
        conn.execute("DELETE FROM app_studio_wiki_note WHERE id=? AND project_id=? AND branch_id=?", (str(snap.get("note_id") or ""), pid, bid))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind in {"wiki_note_updated", "wiki_note_deleted"}:
        r = snap.get("row") if isinstance(snap.get("row"), Mapping) else {}
        if r.get("id"):
            conn.execute(
                "INSERT OR REPLACE INTO app_studio_wiki_note(id,project_id,branch_id,slug,title,note_type,aliases_json,tags_json,properties_json,markdown_body,outlinks_json,source_entity_id,pinned,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    r["id"], pid, bid, r.get("slug", ""), r.get("title", ""), r.get("note_type", "设定"),
                    r.get("aliases_json", "[]"), r.get("tags_json", "[]"), r.get("properties_json", "{}"),
                    r.get("markdown_body", ""), r.get("outlinks_json", "[]"), r.get("source_entity_id", ""),
                    int(r.get("pinned") or 0), now_iso,
                ),
            )
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "relation_created":
        conn.execute("UPDATE app_story_relation SET status='archived', updated_at=? WHERE id=? AND project_id=? AND branch_id=?", (now_iso, str(snap.get("relation_id") or ""), pid, bid))
        for ceid in (snap.get("created_entities") or []):
            conn.execute("UPDATE entity SET status='archived' WHERE id=? AND project_id=?", (str(ceid), pid))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "relation_updated":
        r = snap.get("row") if isinstance(snap.get("row"), Mapping) else {}
        if r.get("id"):
            conn.execute(
                "UPDATE app_story_relation SET relation_type=?, note=?, status=?, updated_at=? WHERE id=?",
                (r.get("relation_type", ""), r.get("note", ""), r.get("status", "active"), now_iso, r["id"]),
            )
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "plot_created":
        if snap.get("created_link_id"):
            conn.execute("DELETE FROM app_foreshadow_link WHERE id=?", (str(snap["created_link_id"]),))
        conn.execute("UPDATE app_plot_item SET archived=1, updated_at=? WHERE id=? AND project_id=? AND branch_id=?", (now_iso, str(snap.get("plot_id") or ""), pid, bid))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "plot_updated":
        if snap.get("created_link_id"):
            conn.execute("DELETE FROM app_foreshadow_link WHERE id=?", (str(snap["created_link_id"]),))
        r = snap.get("row") if isinstance(snap.get("row"), Mapping) else {}
        if r.get("id"):
            conn.execute("UPDATE app_plot_item SET stage=?, text=?, archived=?, updated_at=? WHERE id=?", (r.get("stage", "setup"), r.get("text", ""), int(r.get("archived") or 0), now_iso, r["id"]))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "timeline_created":
        conn.execute("DELETE FROM app_timeline_event WHERE id=? AND project_id=? AND branch_id=?", (str(snap.get("event_id") or ""), pid, bid))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind in {"timeline_updated", "timeline_deleted"}:
        r = snap.get("row") if isinstance(snap.get("row"), Mapping) else {}
        if r.get("id"):
            conn.execute(
                "INSERT OR REPLACE INTO app_timeline_event(id,project_id,branch_id,title,event_time,chapter_id,entity_ids_json,summary,status,ordinal,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    r["id"], pid, bid, r.get("title", ""), r.get("event_time", ""), r.get("chapter_id"),
                    r.get("entity_ids_json", "[]"), r.get("summary", ""), r.get("status", "occurred"),
                    int(r.get("ordinal") or 0), r.get("created_at", now_iso), now_iso,
                ),
            )
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "memory_created":
        conn.execute("UPDATE candidate_memory SET status='rejected', reviewed_at=? WHERE id=? AND project_id=? AND branch_id=?", (now_iso, str(snap.get("memory_id") or ""), pid, bid))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "memory_updated":
        r = snap.get("row") if isinstance(snap.get("row"), Mapping) else {}
        if r.get("id"):
            conn.execute("UPDATE candidate_memory SET status=?, reviewed_at=? WHERE id=?", (r.get("status", "candidate"), now_iso, r["id"]))
            conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "voice_profile":
        if snap.get("existed"):
            r = snap.get("row") or {}
            cols_rb = {str(x[1]) for x in conn.execute("PRAGMA table_info(app_studio_voice_profile)").fetchall()}
            if "anti_ai_enabled" not in cols_rb:
                try:
                    conn.execute("ALTER TABLE app_studio_voice_profile ADD COLUMN anti_ai_enabled INTEGER NOT NULL DEFAULT 1")
                except sqlite3.OperationalError:
                    pass
            conn.execute(
                "INSERT OR REPLACE INTO app_studio_voice_profile("
                "project_id,sample_text,banned_words_json,style_preset,preset_id,platform_override,renwei_enabled,auto_temp_enabled,anti_ai_enabled,style_note,updated_at"
                ") VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    pid, r.get("sample_text", ""), r.get("banned_words_json", "[]"), r.get("style_preset", ""),
                    r.get("preset_id", ""), r.get("platform_override", ""),
                    int(r.get("renwei_enabled", 1)), int(r.get("auto_temp_enabled", 1)),
                    int(r.get("anti_ai_enabled", 1)),
                    r.get("style_note", ""), now_iso,
                ),
            )
        else:
            conn.execute("DELETE FROM app_studio_voice_profile WHERE project_id=?", (pid,))
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return

    if kind == "project_profile":
        from . import moyu_studio_ext as _mext_rb
        _mext_rb._ensure_project_profile_schema(conn)
        if snap.get("project_name"):
            conn.execute("UPDATE project SET name=? WHERE id=?", (str(snap["project_name"]), pid))
        if snap.get("meta_existed"):
            m = snap.get("meta") or {}
            conn.execute(
                "INSERT OR REPLACE INTO app_project_meta(project_id,summary,genre,goal,book_status,updated_at) VALUES(?,?,?,?,?,?)",
                (pid, m.get("summary", ""), m.get("genre", ""), int(m.get("goal") or 50000), m.get("book_status", "writing"), now_iso),
            )
        else:
            conn.execute("DELETE FROM app_project_meta WHERE project_id=?", (pid,))
        if snap.get("profile_existed"):
            p = snap.get("profile") or {}
            conn.execute(
                "INSERT OR REPLACE INTO app_studio_project_profile(project_id,channel,pov,target_chapters,total_volumes,words_per_chapter,protagonist,tags_json,cover_theme,platform,preset_id,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    pid,
                    p.get("channel", ""),
                    p.get("pov", ""),
                    int(p.get("target_chapters") or 0),
                    int(p.get("total_volumes") or 0),
                    int(p.get("words_per_chapter") or 0),
                    p.get("protagonist", ""),
                    p.get("tags_json", "[]"),
                    p.get("cover_theme", "ink"),
                    p.get("platform", ""),
                    p.get("preset_id", ""),
                    now_iso,
                ),
            )
        else:
            conn.execute("DELETE FROM app_studio_project_profile WHERE project_id=?", (pid,))
        if snap.get("charter_synced"):
            if snap.get("charter_existed"):
                cn = snap.get("charter_note") or {}
                cn_id = cn.get("id")
                conn.execute(
                    "DELETE FROM app_studio_wiki_note WHERE project_id=? AND branch_id=? AND slug=? AND id<>?",
                    (pid, bid, _mext_rb._CHARTER_NOTE_SLUG, cn_id),
                )
                conn.execute(
                    "UPDATE app_studio_wiki_note SET title=?, tags_json=?, properties_json=?, markdown_body=?, updated_at=? WHERE id=?",
                    (cn.get("title", _mext_rb._CHARTER_NOTE_TITLE), cn.get("tags_json", "[]"), cn.get("properties_json", "{}"), cn.get("markdown_body", ""), now_iso, cn_id),
                )
            else:
                conn.execute(
                    "DELETE FROM app_studio_wiki_note WHERE project_id=? AND branch_id=? AND slug=?",
                    (pid, bid, _mext_rb._CHARTER_NOTE_SLUG),
                )
        conn.execute("UPDATE app_state_version SET version=version+1 WHERE project_id=?", (pid,))
        return
