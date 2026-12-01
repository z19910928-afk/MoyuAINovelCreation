"""墨屿旗舰创作台后端扩展路由（零表结构变更，兼容 22 项核心字节锁）。"""
from __future__ import annotations

import base64
import io
import json
import re
import sqlite3
import zipfile
from typing import Any
from urllib.parse import urlparse
from xml.sax.saxutils import escape as xml_escape


_XML_INVALID_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
_SAFE_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


def _xml_clean(value: Any) -> str:
    return xml_escape(_XML_INVALID_RE.sub("", str(value or "")))


def _safe_filename(value: str, default: str = "未命名作品") -> str:
    cleaned = _SAFE_FILENAME_RE.sub("_", str(value or "").strip()).strip(" .")
    return (cleaned[:80] if cleaned else default)


def _plain_prose_paragraphs(body: str) -> list[str]:
    text = str(body or "").replace("\r\n", "\n").replace("\r", "\n")
    paragraphs: list[str] = []
    for raw_line in text.split("\n"):
        line = raw_line.strip().lstrip("\u3000")
        if not line:
            continue
        if line in {"***", "---", "___"}:
            paragraphs.append("* * *")
            continue
        if line.startswith(">"):
            line = line.lstrip(">").strip()
        line = re.sub(r"\*\*([^*]+)\*\*", r"\1", line)
        line = re.sub(r"^#{1,6}\s+", "", line)
        if line:
            paragraphs.append(line)
    return paragraphs


def build_docx_bytes(title: str, summary: str, chapters: list[dict[str, Any]]) -> bytes:
    """用 Python 标准库生成标准 OOXML Word (.docx) 书稿。"""
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        "</Types>"
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        "</Relationships>"
    )
    doc_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        "</Relationships>"
    )
    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">'
        '<w:name w:val="Normal"/>'
        '<w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/><w:ind w:firstLine="480"/></w:pPr>'
        '<w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Songti SC"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
        "</w:style>"
        '<w:style w:type="paragraph" w:styleId="Title">'
        '<w:name w:val="Title"/>'
        '<w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="240"/></w:pPr>'
        '<w:rPr><w:rFonts w:eastAsia="PingFang SC"/><w:b/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr>'
        "</w:style>"
        '<w:style w:type="paragraph" w:styleId="Heading1">'
        '<w:name w:val="heading 1"/>'
        '<w:pPr><w:spacing w:before="320" w:after="180"/><w:keepNext/></w:pPr>'
        '<w:rPr><w:rFonts w:eastAsia="PingFang SC"/><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>'
        "</w:style>"
        "</w:styles>"
    )

    body_parts: list[str] = [
        f'<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>{_xml_clean(title or "未命名作品")}</w:t></w:r></w:p>'
    ]
    if str(summary or "").strip():
        body_parts.append(
            f'<w:p><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/><w:spacing w:after="320"/></w:pPr>'
            f'<w:r><w:t xml:space="preserve">{_xml_clean(summary.strip())}</w:t></w:r></w:p>'
        )
    for index, ch in enumerate(chapters):
        if index > 0:
            body_parts.append('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
        ch_title = str(ch.get("title") or f"第{index + 1}章")
        body_parts.append(
            f'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'
            f'<w:r><w:t xml:space="preserve">{_xml_clean(ch_title)}</w:t></w:r></w:p>'
        )
        paragraphs = _plain_prose_paragraphs(ch.get("body", ""))
        if not paragraphs:
            body_parts.append(
                '<w:p><w:r><w:t xml:space="preserve">（本章暂无正文）</w:t></w:r></w:p>'
            )
        else:
            for para in paragraphs:
                if para == "* * *":
                    body_parts.append(
                        '<w:p><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr>'
                        '<w:r><w:t>* * *</w:t></w:r></w:p>'
                    )
                else:
                    body_parts.append(
                        f'<w:p><w:r><w:t xml:space="preserve">{_xml_clean(para)}</w:t></w:r></w:p>'
                    )

    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:body>"
        + "".join(body_parts)
        + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
        "</w:body></w:document>"
    )

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types.encode("utf-8"))
        archive.writestr("_rels/.rels", root_rels.encode("utf-8"))
        archive.writestr("word/_rels/document.xml.rels", doc_rels.encode("utf-8"))
        archive.writestr("word/styles.xml", styles_xml.encode("utf-8"))
        archive.writestr("word/document.xml", document_xml.encode("utf-8"))
    return buffer.getvalue()


def build_chapter_txt_zip_bytes(book_title: str, chapters: list[dict[str, Any]]) -> bytes:
    """将各章排版为网文平台纯享 TXT（段首全角两格缩进）并打成 ZIP 包。"""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        manifest_lines = [f"作品：{book_title or '未命名作品'}", f"章节数：{len(chapters)}", ""]
        for idx, ch in enumerate(chapters, start=1):
            ch_title = str(ch.get("title") or f"第{idx}章").strip()
            paragraphs = _plain_prose_paragraphs(ch.get("body", ""))
            lines = [ch_title, ""]
            for para in paragraphs:
                lines.append(para if para == "* * *" else f"\u3000\u3000{para}")
            text = "\n\n".join(lines).rstrip() + "\n"
            entry_name = f"{idx:03d}_{_safe_filename(ch_title, f'第{idx}章')}.txt"
            archive.writestr(entry_name, text.encode("utf-8"))
            char_count = sum(len(re.sub(r"\s+", "", p)) for p in paragraphs)
            manifest_lines.append(f"{idx:03d}. {ch_title}（{char_count} 字）")
        archive.writestr("000_目录清单.txt", ("\n".join(manifest_lines) + "\n").encode("utf-8"))
    return buffer.getvalue()


def _select_chapters(service: Any, conn: sqlite3.Connection, chapter_ids: Any) -> list[dict[str, Any]]:
    chapters = service.chapter_rows(conn)
    if chapter_ids is None:
        return chapters
    if not isinstance(chapter_ids, list) or not all(isinstance(cid, str) for cid in chapter_ids):
        raise ValueError("章节筛选清单格式无效")
    wanted = set(chapter_ids)
    selected = [item for item in chapters if item["id"] in wanted]
    if not selected:
        raise ValueError("未找到所选章节，请重新勾选后再导出")
    return selected


def _build_snippets(text: str, needle: str, limit: int = 3) -> list[str]:
    snippets: list[str] = []
    start = 0
    while len(snippets) < limit:
        pos = text.find(needle, start)
        if pos < 0:
            break
        left = max(0, pos - 16)
        right = min(len(text), pos + len(needle) + 20)
        prefix = "…" if left > 0 else ""
        suffix = "…" if right < len(text) else ""
        snippet = prefix + text[left:right].replace("\n", " ") + suffix
        snippets.append(snippet)
        start = pos + len(needle)
    return snippets


def install(service: Any) -> None:
    """以幂等方式把 /api/studio/* 路由挂载到 service.Handler，并同步放开全量上下文配额上限。"""
    from . import moyu_context, moyu_model_connections, moyu_prompt_templates, moyu_provider, moyu_settings

    if isinstance(getattr(service, "CONTEXT_PROFILE_LIMITS", None), dict):
        service.CONTEXT_PROFILE_LIMITS.update(moyu_context.PROFILE_LIMITS)

    handler_cls = service.Handler
    if getattr(handler_cls, "_studio_ext_installed", False):
        return

    orig_do_get = handler_cls.do_GET
    orig_do_post = handler_cls.do_POST
    orig_do_delete = handler_cls.do_DELETE

    @service.scoped_request
    def _handle_studio_get(self: Any) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/studio/model-capabilities":
            try:
                with service.connect() as conn:
                    self._transaction_conn = conn
                    service.ensure_seed(conn)
                    pid = service.project_id()
                    pub = moyu_settings.public_settings(conn, pid)
                    return self.send_json(200, {
                        "model_capabilities": pub.get("model_capabilities") or {},
                        "parameters": pub.get("parameters") or {},
                        "retrieval_profile_limits": {
                            key: [low, None if high == float("inf") else high]
                            for key, (low, high) in moyu_context.PROFILE_LIMITS.items()
                        },
                    })
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/prompt-workshop/catalog":
            try:
                with service.connect() as conn:
                    self._transaction_conn = conn
                    service.ensure_seed(conn)
                    return self.send_json(200, moyu_prompt_templates.prompt_workshop_catalog(conn))
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/prompt-workshop/export":
            try:
                with service.connect() as conn:
                    self._transaction_conn = conn
                    service.ensure_seed(conn)
                    return self.send_json(200, moyu_prompt_templates.export_custom_pack(conn))
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path != "/api/studio/recycle-bin":
            return self.send_json(404, {"error": "studio endpoint not found"})
        try:
            with service.connect() as conn:
                self._transaction_conn = conn
                service.ensure_seed(conn)
                pid = service.project_id()
                bid = service.branch_id()
                deleted_rows = conn.execute(
                    "SELECT n.id, n.title, d.deleted_at, d.reason, "
                    "COALESCE(length(CAST(r.canonical_text AS TEXT)), 0) characters "
                    "FROM app_deleted_node d "
                    "JOIN document_node n ON n.id = d.chapter_id "
                    "LEFT JOIN document_revision r ON r.id = ("
                    "  SELECT rr.id FROM document_revision rr WHERE rr.document_node_id = n.id "
                    "  ORDER BY rr.rowid DESC LIMIT 1"
                    ") "
                    "WHERE n.project_id = ? AND n.branch_id = ? AND n.kind = 'chapter' "
                    "ORDER BY d.deleted_at DESC, n.rowid DESC",
                    (pid, bid),
                ).fetchall()
                record_rows = conn.execute(
                    "SELECT id, kind, canonical_name, aliases_json "
                    "FROM entity WHERE project_id = ? AND status = 'archived' "
                    "ORDER BY rowid DESC",
                    (pid,),
                ).fetchall()
                archived_records = []
                for row in record_rows:
                    try:
                        aliases = json.loads(row["aliases_json"] or "[]")
                    except json.JSONDecodeError:
                        aliases = []
                    archived_records.append({
                        "id": row["id"],
                        "type": row["kind"],
                        "name": row["canonical_name"],
                        "aliases": aliases if isinstance(aliases, list) else [],
                    })
                archived_projects = [
                    {
                        "id": item["id"],
                        "title": item["title"],
                        "genre": item.get("genre", ""),
                        "updated_at": item.get("updated_at", ""),
                    }
                    for item in service.workspace.project_rows(conn)
                    if item.get("archived")
                ]
                return self.send_json(200, {
                    "deleted_chapters": [dict(r) for r in deleted_rows],
                    "archived_records": archived_records,
                    "archived_projects": archived_projects,
                })
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

    @service.scoped_request
    def _handle_studio_post(self: Any) -> None:
        if not self.csrf_ok():
            return self.send_json(403, {"error": "cross-site request blocked"})
        parsed = urlparse(self.path)
        try:
            data = self.read_json()
        except (ValueError, json.JSONDecodeError) as exc:
            return self.send_json(400, {"error": str(exc)})

        try:
            with service.connect() as conn:
                self._transaction_conn = conn
                service.ensure_seed(conn)
                pid = service.project_id()
                bid = service.branch_id()

                if parsed.path == "/api/studio/model-capabilities/sync":
                    force = bool(data.get("force", False))
                    custom_ctx = data.get("custom_context_window")
                    custom_out = data.get("custom_max_output")
                    target_conn_id = data.get("connection_id")
                    if custom_ctx is not None:
                        if isinstance(custom_ctx, bool) or not isinstance(custom_ctx, int) or not 4_096 <= custom_ctx <= 10_000_000:
                            raise ValueError("自定义上下文窗口必须为 4,096 至 10,000,000 的整数")
                    if custom_out is not None:
                        if isinstance(custom_out, bool) or not isinstance(custom_out, int) or not 256 <= custom_out <= 128_000:
                            raise ValueError("自定义最大输出上限必须为 256 至 128,000 的整数")
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    payload = moyu_model_connections._payload(conn, pid)
                    changed = False
                    entries = list(payload.get("connections") or [])
                    active_id = str(target_conn_id or payload.get("default_connection_id") or "")
                    active_entry = next((item for item in entries if item.get("id") == active_id), None)
                    if active_entry is not None and (custom_ctx is not None or custom_out is not None or "custom_context_window" in data or "custom_max_output" in data):
                        updated_entry = dict(active_entry)
                        if "custom_context_window" in data:
                            if custom_ctx is None:
                                updated_entry.pop("_custom_context_window", None)
                            else:
                                updated_entry["_custom_context_window"] = custom_ctx
                        if "custom_max_output" in data:
                            if custom_out is None:
                                updated_entry.pop("_custom_max_output", None)
                            else:
                                updated_entry["_custom_max_output"] = custom_out
                        payload["connections"] = [updated_entry if item.get("id") == active_entry.get("id") else item for item in entries]
                        active_entry = updated_entry
                        changed = True
                    if active_entry is not None:
                        caps = moyu_provider.resolve_model_capabilities(
                            active_entry.get("model", ""), active_entry.get("base_url", ""),
                            active_entry.get("_discovered_capabilities"),
                            custom_context_window=active_entry.get("_custom_context_window"),
                            custom_max_output=active_entry.get("_custom_max_output"),
                        )
                        active_protocol = active_entry.get("api_protocol", "chat_completions")
                    else:
                        caps = moyu_provider.resolve_model_capabilities(
                            payload.get("model", ""), payload.get("base_url", ""),
                            custom_context_window=custom_ctx, custom_max_output=custom_out,
                        )
                        active_protocol = payload.get("api_protocol", "chat_completions")
                    upgraded_max = None
                    current_params = dict(payload.get("parameters") or {})
                    current_max = current_params.get("max_tokens", 3000)
                    if caps.get("known") and caps.get("max_output_tokens") and (force or current_max <= 4096):
                        min_allowed = 16 if active_protocol == "responses" else 1
                        target_max = max(min_allowed, min(128_000, int(caps["max_output_tokens"])))
                        if current_max != target_max:
                            payload["parameters"] = {**current_params, "max_tokens": target_max}
                            upgraded_max = target_max
                            changed = True
                    if changed:
                        moyu_settings._write_settings(conn, pid, payload)
                    pub = moyu_settings.public_settings(conn, pid)
                    return self.send_json(200, {
                        "synced": changed,
                        "upgraded_max_tokens": upgraded_max,
                        "capabilities": pub.get("model_capabilities") or caps,
                        "settings": pub,
                    })

                if parsed.path == "/api/studio/prompt-workshop/apply-suite":
                    suite_id = str(data.get("suite_id") or "").strip()
                    only_action = data.get("only_action")
                    if only_action is not None and not isinstance(only_action, str):
                        raise ValueError("动作标识必须为文字")
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    applied = moyu_prompt_templates.apply_prompt_suite(
                        conn, suite_id, only_action=only_action
                    )
                    conn.commit()
                    return self.send_json(200, applied)

                if parsed.path == "/api/studio/prompt-workshop/restore-all":
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    restored = moyu_prompt_templates.restore_all_builtin_prompts(conn)
                    conn.commit()
                    return self.send_json(200, restored)

                if parsed.path == "/api/studio/prompt-workshop/import":
                    items = data.get("templates")
                    replace_existing = bool(data.get("replace_existing", False))
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    imported = moyu_prompt_templates.import_prompt_pack(
                        conn, items, replace_existing=replace_existing
                    )
                    conn.commit()
                    return self.send_json(200, imported)

                if parsed.path == "/api/studio/chapters/reorder":
                    chapter_ids = data.get("chapter_ids")
                    if not isinstance(chapter_ids, list) or not chapter_ids:
                        raise ValueError("请提供有效的章节顺序清单")
                    if len(set(chapter_ids)) != len(chapter_ids):
                        raise ValueError("章节顺序包含重复编号")
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    existing = [item["id"] for item in service.chapter_rows(conn)]
                    if set(chapter_ids) != set(existing):
                        raise ValueError("章节清单与当前作品现有章节不一致，请刷新后重试")
                    for ordinal, cid in enumerate(chapter_ids, start=1):
                        conn.execute(
                            "UPDATE document_node SET ordinal = ? WHERE id = ? AND project_id = ? AND branch_id = ?",
                            (ordinal, cid, pid, bid),
                        )
                    conn.execute(
                        "UPDATE app_state_version SET version = version + 1 WHERE project_id = ?",
                        (pid,),
                    )
                    head = conn.execute("SELECT head_revision FROM branch WHERE id = ?", (bid,)).fetchone()[0]
                    service.append_event(conn, pid, "chapters.reordered", {"chapter_ids": chapter_ids}, head)
                    return self.send_json(200, {"chapters": service.chapter_rows(conn)})

                if parsed.path in {"/api/studio/export/docx", "/api/studio/export/txt-zip"}:
                    state = service.state_from_db(conn)
                    project = state.get("project") or {}
                    title = str(project.get("title") or "未命名作品")
                    summary = str(project.get("summary") or "")
                    selected = _select_chapters(service, conn, data.get("chapter_ids"))
                    safe_title = _safe_filename(title)
                    if parsed.path.endswith("/docx"):
                        raw = build_docx_bytes(title, summary, selected)
                        return self.send_json(200, {
                            "filename": f"{safe_title}.docx",
                            "mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                            "data_base64": base64.b64encode(raw).decode("ascii"),
                            "chapter_count": len(selected),
                        })
                    raw = build_chapter_txt_zip_bytes(title, selected)
                    return self.send_json(200, {
                        "filename": f"{safe_title}_分章纯享TXT.zip",
                        "mime_type": "application/zip",
                        "data_base64": base64.b64encode(raw).decode("ascii"),
                        "chapter_count": len(selected),
                    })

                if parsed.path == "/api/studio/replace-across-book":
                    find_text = data.get("find")
                    replace_text = data.get("replace", "")
                    preview_only = bool(data.get("preview_only", True))
                    include_titles = bool(data.get("include_titles", False))
                    if not isinstance(find_text, str) or not find_text or len(find_text) > 500:
                        raise ValueError("查找关键词不能为空且不超过 500 字")
                    if not isinstance(replace_text, str) or len(replace_text) > 500:
                        raise ValueError("替换文字格式无效或超过 500 字")
                    selected = _select_chapters(service, conn, data.get("chapter_ids"))
                    matches = []
                    total_replacements = 0
                    for ch in selected:
                        body = str(ch.get("body") or "")
                        title_str = str(ch.get("title") or "")
                        body_count = body.count(find_text)
                        title_count = title_str.count(find_text) if include_titles else 0
                        count = body_count + title_count
                        if count <= 0:
                            continue
                        total_replacements += count
                        matches.append({
                            "chapter_id": ch["id"],
                            "title": title_str,
                            "count": count,
                            "snippets": _build_snippets(body, find_text, limit=3),
                        })
                    if preview_only or not matches:
                        return self.send_json(200, {
                            "preview_only": True,
                            "matches": matches,
                            "updated_chapters": 0,
                            "total_replacements": total_replacements,
                        })
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    matched_ids = {item["chapter_id"] for item in matches}
                    updated_chapters = 0
                    for ch in selected:
                        if ch["id"] not in matched_ids:
                            continue
                        next_body = str(ch.get("body") or "").replace(find_text, replace_text)
                        next_title = str(ch.get("title") or "")
                        if include_titles:
                            next_title = next_title.replace(find_text, replace_text)
                        if service.update_chapter(conn, ch["id"], {"title": next_title, "body": next_body}):
                            updated_chapters += 1
                    return self.send_json(200, {
                        "preview_only": False,
                        "matches": matches,
                        "updated_chapters": updated_chapters,
                        "total_replacements": total_replacements,
                        "state": service.state_from_db(conn),
                    })

                return self.send_json(404, {"error": "studio endpoint not found"})
        except ValueError as exc:
            return self.send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

    @service.scoped_request
    def _handle_studio_delete(self: Any) -> None:
        if not self.csrf_ok():
            return self.send_json(403, {"error": "cross-site request blocked"})
        parsed = urlparse(self.path)
        prefix = "/api/studio/projects/"
        if not parsed.path.startswith(prefix):
            return self.send_json(404, {"error": "studio endpoint not found"})
        try:
            pid = service.checked_id(parsed.path[len(prefix):].strip("/"), "project id")
            data = self.read_json()
            if data.get("confirm_delete") is not True:
                raise ValueError("请显式确认后再彻底清理已归档作品")
            with service.connect() as conn:
                self._transaction_conn = conn
                service.ensure_seed(conn)
                if pid == service.project_id():
                    raise ValueError("当前正在打开的作品不能清理，请先切换并归档该作品")
                projects = service.workspace.project_rows(conn)
                target = next((item for item in projects if item["id"] == pid), None)
                if target is None:
                    return self.send_json(404, {"error": "作品不存在或已清理"})
                if not target.get("archived"):
                    raise ValueError("为防止误删，请先在书架将该作品「归档」，再执行彻底清理")
                if len(projects) <= 1:
                    raise ValueError("至少需要保留一部作品")
                conn.commit()
                conn.execute("BEGIN IMMEDIATE")
                scope = service.workspace.resolve_scope(conn, pid)
                with service.workspace.use_scope(*scope):
                    # 遵守不可变账本契约：软删除该书章节、归档设定卡、清除密钥引用，并追加不可变清理事件。
                    now_ts = service.now()
                    active_chapters = conn.execute(
                        "SELECT id FROM document_node WHERE project_id = ? AND kind = 'chapter' "
                        "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = document_node.id)",
                        (pid,),
                    ).fetchall()
                    for row in active_chapters:
                        conn.execute(
                            "INSERT OR IGNORE INTO app_deleted_node(chapter_id, deleted_at, reason) VALUES(?, ?, ?)",
                            (row["id"], now_ts, "project purged by author"),
                        )
                    conn.execute("UPDATE entity SET status = 'archived' WHERE project_id = ?", (pid,))
                    conn.execute("DELETE FROM app_model_settings WHERE project_id = ?", (pid,))
                    conn.execute("DELETE FROM app_agent_connection WHERE project_id = ?", (pid,))
                    head_row = conn.execute("SELECT head_revision FROM branch WHERE id = ?", (scope[1],)).fetchone()
                    service.append_event(
                        conn, pid, "project.purged",
                        {"title": target.get("title", ""), "reason": "archived project purged by author"},
                        head_row[0] if head_row else None,
                    )
                return self.send_json(200, {"deleted": pid})
        except ValueError as exc:
            return self.send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

    def wrapped_do_get(self: Any) -> None:
        if urlparse(self.path).path.startswith("/api/studio/"):
            return _handle_studio_get(self)
        return orig_do_get(self)

    def wrapped_do_post(self: Any) -> None:
        if urlparse(self.path).path.startswith("/api/studio/"):
            return _handle_studio_post(self)
        return orig_do_post(self)

    def wrapped_do_delete(self: Any) -> None:
        if urlparse(self.path).path.startswith("/api/studio/"):
            return _handle_studio_delete(self)
        return orig_do_delete(self)

    handler_cls.do_GET = wrapped_do_get
    handler_cls.do_POST = wrapped_do_post
    handler_cls.do_DELETE = wrapped_do_delete
    handler_cls._studio_ext_installed = True
