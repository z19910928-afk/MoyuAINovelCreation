"""Strict chapter selection and preview-bound whole-book replacements."""
from __future__ import annotations

import hmac
import json
import secrets
import sqlite3
from typing import Any, Callable


# Tokens contain no manuscript text and expire when the local service restarts.
_PREVIEW_KEY = secrets.token_bytes(32)


class PreviewConflict(Exception):
    """The displayed chapter list, source text or linked record is out of date."""


def selected_chapters(chapters: list[dict], data: dict) -> list[dict]:
    """Only an omitted list means all chapters. Preserve the manuscript order."""
    if not isinstance(data, dict):
        raise ValueError("请选择有效的章节清单")
    if "chapter_ids" not in data:
        return chapters
    ids = data["chapter_ids"]
    if not isinstance(ids, list) or not ids or not all(isinstance(cid, str) and cid.strip() for cid in ids):
        raise ValueError("请至少选择一个有效章节")
    wanted = set(ids)
    if len(wanted) != len(ids):
        raise ValueError("章节清单有重复，请重新选择")
    selected = [ch for ch in chapters if ch["id"] in wanted]
    if len(selected) != len(wanted):
        raise PreviewConflict("所选章节已失效或不在预览范围内，请刷新作品后重新选择")
    return selected


def _signature(service: Any, find: str, replace: str, titles: bool, record: dict | None,
               chapters: list[dict]) -> str:
    source = [(ch["id"], ch["revision_id"], ch["body_hash"], ch["title"]) for ch in chapters]
    payload = [service.project_id(), service.branch_id(), find, replace, titles, record, source]
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hmac.digest(_PREVIEW_KEY, raw, "sha256").hex()


def _rename(service: Any, conn: sqlite3.Connection, record: dict, new_name: str) -> None:
    raw = record["aliases"]
    if isinstance(raw, dict):
        raw = raw.get("aliases", [])
    aliases = service.aliases_input(raw)
    aliases.append(record["name"].strip())
    try:
        aliases = service.aliases_input([a for a in aliases if a.casefold() != new_name.casefold()])
    except ValueError as exc:
        raise ValueError("旧名无法保留为别名。别名最多 20 个，每个不超过 100 字，正文和设定卡均未更改") from exc
    updated = service.update_record(conn, record["id"], {
        "name": new_name, "aliases": aliases, "description": record["description"],
    })
    if updated is None:
        raise PreviewConflict("联动的设定卡已失效，请刷新后重新预览")


def replace_across_book(service: Any, conn: sqlite3.Connection, data: dict,
                        snippets: Callable[..., list[str]]) -> dict:
    """Validate a preview and write all changes in the handler's single transaction."""
    if not isinstance(data, dict):
        raise ValueError("替换参数无效")
    find, replace = data.get("find"), data.get("replace", "")
    preview, titles = data.get("preview_only", True), data.get("include_titles", False)
    if not isinstance(preview, bool) or not isinstance(titles, bool):
        raise ValueError("预览和标题选项无效")
    if not isinstance(find, str) or not find or len(find) > 500:
        raise ValueError("查找关键词不能为空且不超过 500 字")
    if not isinstance(replace, str) or len(replace) > 500:
        raise ValueError("替换文字格式无效或超过 500 字")
    if find == replace:
        raise ValueError("请填写与原文不同的替换文字")
    record_id = data.get("record_id")
    if "record_id" in data and (not isinstance(record_id, str) or not record_id.strip() or not replace.strip()):
        raise ValueError("联动改名需要指定设定卡和新名称")
    token: dict = {}
    if not preview:
        previous = data.get("preview_token")
        if not isinstance(previous, dict) or not previous.get("chapter_ids"):
            raise PreviewConflict("请先预览替换范围，再确认替换")
        token = previous

    # Finish initialization before taking the snapshot. Never commit between
    # checking the preview, changing the card and writing the last chapter.
    conn.commit()
    conn.execute("BEGIN" if preview else "BEGIN IMMEDIATE")
    record = None
    if record_id:
        state = service.state_from_db(conn)
        chapters = state["chapters"]
        record = next((item for item in state["records"] if item["id"] == record_id), None)
        if not record or record["name"].strip() != find.strip():
            raise PreviewConflict("设定卡已失效或名称与查找词不一致，请刷新后重新预览")
    else:
        chapters = service.chapter_rows(conn)
    if preview:
        selected = selected_chapters(chapters, data)
    else:
        # A confirmed list may narrow the preview but must never expand it.
        source = selected_chapters(chapters, token)
        signature = _signature(service, find, replace, titles, record, source)
        supplied = token.get("signature")
        if not isinstance(supplied, str) or not supplied.isascii() or not hmac.compare_digest(supplied, signature):
            raise PreviewConflict("章节、替换条件或设定卡已变化，请重新预览")
        selected = selected_chapters(source, data)

    matches = []
    matched = []
    for ch in selected:
        count = ch["body"].count(find) + (ch["title"].count(find) if titles else 0)
        if count:
            matched.append(ch)
            matches.append({"chapter_id": ch["id"], "title": ch["title"], "count": count,
                            "snippets": snippets(ch["body"], find, limit=3)})
    result = {"preview_only": preview, "matches": matches, "updated_chapters": 0,
              "total_replacements": sum(m["count"] for m in matches)}
    if preview:
        if matches:
            result["preview_token"] = {
                "chapter_ids": [ch["id"] for ch in matched],
                "signature": _signature(service, find, replace, titles, record, matched),
            }
        return result

    if not matched or len(matched) != len(selected):
        raise PreviewConflict("所选章节的匹配内容已变化，请重新预览")
    if record:
        _rename(service, conn, record, replace.strip())
    for ch in matched:
        body, title = ch["body"], ch["title"]
        # Check expansion before allocating the potentially very large result.
        if len(body) + body.count(find) * (len(replace) - len(find)) > 2_000_000:
            raise ValueError("替换后单章正文超过 200 万字，未保存任何替换")
        if titles:
            title = title.replace(find, replace)
            if len(title) > 500:
                raise ValueError("替换后的章节标题超过 500 字，未保存任何替换")
        if not service.update_chapter(conn, ch["id"], {"title": title, "body": body.replace(find, replace)}):
            raise PreviewConflict("所选章节已失效，请重新预览")
    return {**result, "updated_chapters": len(matched), "state": service.state_from_db(conn)}
