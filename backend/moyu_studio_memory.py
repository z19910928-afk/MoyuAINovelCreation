"""按章节回放世界账本，供写作提示和关系图使用。所有查询限制在当前书和分支。"""
from __future__ import annotations

import json
import re
import sqlite3
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from . import moyu_context


@dataclass(frozen=True)
class LedgerSelection:
    """一次写作中实际选用的状态和用户明确排除的卡片。独立查账没有材料清单。"""

    state_ids: frozenset[str] | None = None
    excluded_records: frozenset[str] = frozenset()

    @classmethod
    def from_context(cls, context: Mapping[str, Any]) -> LedgerSelection:
        states = (context.get("story_structure") or {}).get("character_states") or []
        choices = (context.get("material_controls") or {}).get("records")
        return cls(
            state_ids=frozenset(str(row["id"]) for row in states if row.get("id")),
            excluded_records=frozenset(
                str(key) for key, option in choices.items()
                if isinstance(option, Mapping) and option.get("omit")
            ) if isinstance(choices, Mapping) else frozenset(),
        )


def ledger_states(conn: sqlite3.Connection, project: str, branch: str,
                  order: Mapping[str, int], through: int | None, *,
                  selection: LedgerSelection, allow_future: bool, limit: int) -> Iterable[dict[str, Any]]:
    """图谱与正文账本共用范围规则。已被原文证据、视角或预算过滤的状态不能回流。"""
    policy = moyu_context.ScopePolicy(project, branch, through)
    chapters = {cid: {"chapter_number": ordinal} for cid, ordinal in order.items()}
    rows = conn.execute(
        """SELECT cs.id, cs.project_id, cs.branch_id, cs.entity_id, e.canonical_name AS entity_name,
                  cs.attribute, cs.value_json, cs.valid_start, cs.valid_end, cs.knowledge_scope_json
           FROM character_state cs JOIN entity e ON e.id=cs.entity_id AND e.project_id=cs.project_id
           WHERE cs.project_id=? AND cs.branch_id=? AND e.status!='archived'
           AND (cs.valid_end IS NULL OR cs.valid_end='' OR cs.knowledge_scope_json LIKE '%"studio_ledger"%')
           ORDER BY cs.rowid DESC""",
        (project, branch),
    )
    # 先回放，再看材料选择与数量上限。否则后来补写的章节会挤掉较早的状态。
    for row in moyu_context.chapter_states_at((dict(r) for r in rows), order, None if allow_future else through):
        if limit == 0:
            break
        if row["valid_end"]:
            continue
        if selection.state_ids is not None and row["id"] not in selection.state_ids:
            continue
        if row["entity_id"] in selection.excluded_records:
            continue
        if not allow_future:
            try:
                scope = json.loads(row["knowledge_scope_json"] or "{}")
            except (TypeError, ValueError):
                continue
            if not isinstance(scope, dict):
                continue
            # 旧书可能将章节编号写进有效期。保留原先对无法解析的揭晓日期的保护。
            available = scope.get("available_from")
            if through is not None and available not in (None, ""):
                number = order.get(str(available)) or moyu_context.chapter_number(available)
                if number is None:
                    continue
                scope["available_from"] = number
            start = row["valid_start"]
            item = {"entity_id": row["entity_id"], "knowledge_scope": scope,
                    "valid_start": order.get(str(start), start)}
            if not moyu_context.scope_decision(item, policy, kind="character_state", chapters=chapters)["allowed"]:
                continue
        yield row
        limit -= 1


_ALLIES = ("盟友", "同盟", "合作", "搭档", "挚友", "好友", "信任", "伙伴")
_ENEMIES = ("宿敌", "死敌", "仇敌", "敌人", "反目", "死仇", "对手", "追杀")


def _opposites(label: str) -> tuple[str, ...]:
    if re.search(r"不|非|假|伪|曾|前|昔日|表面", label):
        return ()
    if any(word in label for word in _ENEMIES):
        return _ALLIES
    if any(word in label for word in _ALLIES):
        return _ENEMIES
    return ()


def _versions(conn: sqlite3.Connection, project: str, branch: str,
              order: Mapping[str, int], through: int | None,
              pair: tuple[str, str] | None = None) -> list[dict[str, Any]]:
    # 沿用备份已识别的 source_chapter_id。旧手工关系没有章节，视为初始设定。
    query = """SELECT r.*, r.rowid AS seq, a.canonical_name AS fn, b.canonical_name AS tn
               FROM app_story_relation r
               JOIN entity a ON a.id=r.from_entity_id AND a.project_id=r.project_id
               JOIN entity b ON b.id=r.to_entity_id AND b.project_id=r.project_id
               WHERE r.project_id=? AND r.branch_id=?"""
    args = (project, branch)
    if pair:
        query += """ AND ((r.from_entity_id=? AND r.to_entity_id=?)
                       OR (r.from_entity_id=? AND r.to_entity_id=?))"""
        args += (*pair, *reversed(pair))
    versions = []
    for row in conn.execute(query, args):
        try:
            meta = json.loads(row["evidence_json"] or "{}")
        except (ValueError, TypeError):
            meta = {}
        if not isinstance(meta, dict):
            meta = {}
        if row["status"] == "archived" and not meta.get("studio_superseded"):
            continue  # 作者主动移除的关系不参与历史回放。
        cid = str(meta.get("source_chapter_id") or "")
        ordinal = order.get(cid) if cid else 0
        if ordinal is None or (through is not None and ordinal > through):
            continue
        versions.append({**dict(row), "ordinal": ordinal, "meta": meta})
    versions.sort(key=lambda v: (v["ordinal"], v["seq"]))
    return versions


def _replay(versions: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """按当前目录顺序覆盖同向同类备注、互斥关系。同一章内以最后一次入账为准。"""
    active: dict[tuple[str, str, str], dict[str, Any]] = {}
    for item in versions:
        a, b, label = item["from_entity_id"], item["to_entity_id"], item["relation_type"]
        if item["meta"].get("studio_ledger"):
            for opposite in _opposites(label):
                active.pop((a, b, opposite), None)
                active.pop((b, a, opposite), None)
        active.pop((a, b, label), None)
        active[a, b, label] = item
    return list(reversed(active.values()))


def relations_at(conn: sqlite3.Connection, project: str, branch: str,
                 order: Mapping[str, int], through: int | None) -> list[dict[str, Any]]:
    return _replay(_versions(conn, project, branch, order, through))


def record_relation(conn: sqlite3.Connection, project: str, branch: str,
                    order: Mapping[str, int], chapter_id: str | None,
                    a: str, b: str, label: str, note: str, now: str) -> None:
    """由调用方事务包裹。保留各章变更，同时维护旧版读取的全书现行状态。"""
    versions = _versions(conn, project, branch, order, None, (a, b))
    ordinal = order[chapter_id] if chapter_id else 0
    at_chapter = _replay(v for v in versions if v["ordinal"] <= ordinal)
    previous = next((v for v in at_chapter if v["from_entity_id"] == a
                     and v["to_entity_id"] == b and v["relation_type"] == label), None)
    if previous and previous["ordinal"] == ordinal and previous["meta"].get("studio_ledger"):
        if note and note != previous["note"]:
            conn.execute("UPDATE app_story_relation SET note=?,updated_at=? WHERE id=?",
                         (note, now, previous["id"]))
        return
    meta: dict[str, Any] = {"studio_ledger": True}
    if chapter_id:
        meta["source_chapter_id"] = chapter_id
    conn.execute(
        """INSERT INTO app_story_relation(id, project_id, branch_id, from_entity_id, to_entity_id,
           relation_type, note, status, created_at, updated_at, evidence_json)
           VALUES(?,?,?,?,?,?,?,'active',?,?,?)""",
        ("rel_" + uuid.uuid4().hex[:12], project, branch, a, b, label,
         note or (previous["note"] if previous else ""), now, now, json.dumps(meta)),
    )
    versions = _versions(conn, project, branch, order, None, (a, b))
    current_ids = {v["id"] for v in _replay(versions)}
    for v in versions:
        archived = v["id"] not in current_ids
        if archived == (v["status"] == "archived"):
            continue
        if archived:
            v["meta"]["studio_superseded"] = True
        else:
            v["meta"].pop("studio_superseded", None)
        conn.execute("UPDATE app_story_relation SET status=?, evidence_json=?, updated_at=? WHERE id=?",
                     ("archived" if archived else "active", json.dumps(v["meta"], ensure_ascii=False),
                      now, v["id"]))


# 仅将亡者本人明确执行的动作升级为严重冲突。姓名作宾语、遗体或追忆描写不据此扣分。
_FLASHBACK = re.compile(r"回忆|想起|记得|梦(?:到|见|中|里)|幻觉|生前|死前|昔日|当年|往昔|如果|假如|要是|仿佛|好像|录[像音]|视频里")
_ACTIVE_VERB = re.compile(
    r"^(?:[，,]?\s*(?:又|正|还|已经|忽然|突然|竟然?|亲自|慢慢|缓缓|随即|终于|猛地|悄悄|轻轻|低声|大声|沉声|笑着|抬手|伸手)){0,3}"
    r"[，,]?\s*(?:笑道|冷笑|说道|开口|转身|走[进出到向来过]|推开|敲[开门]|拍案|喝道|抬手|拔剑|挥手|盯着|怒道|伸手|举起|冲[入上出]|"
    r"问道|说[道着了：:“]|问[道了：:“]|回答|喊道|叫道|坐下|站起|起身|跑[向进来出]|端起|拿起|点头|摇头|睁开|回到|回头|迈步)"
)


def revival_sentence(name: str, text: str) -> str:
    for sent in re.split(r"[。！？!?\n]+", text):
        if name not in sent or _FLASHBACK.search(sent):
            continue
        for match in re.finditer(re.escape(name), sent):
            prefix = sent[:match.start()].rstrip()
            if prefix.endswith(("对", "向", "为", "给", "替", "着", "与", "同", "和", "让", "请", "叫", "朝")):
                continue
            if _ACTIVE_VERB.match(sent[match.end():]):
                return sent.strip()
    return ""


PIN_LIMIT = 24
PIN_CHARS = 220


def pin_report(pins: list[dict[str, Any]], delivered: str | None = None) -> dict[str, Any]:
    """预估用于记忆中枢，实发版另核对最终账本。仅回传标题，不将遗漏内容加入提示词。"""
    omitted, partial = [], []
    for i, pin in enumerate(pins):
        if i >= PIN_LIMIT or (delivered is not None and pin["line"] not in delivered):
            omitted.append(pin["title"])
        elif pin["long"]:
            partial.append(pin["title"])
    return {
        "limit": PIN_LIMIT, "chars": PIN_CHARS, "total": len(pins),
        "omitted_count": len(omitted), "omitted": omitted[:10],
        "shortened_count": len(partial), "shortened": partial[:10],
    }
