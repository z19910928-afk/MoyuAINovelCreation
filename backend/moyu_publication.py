"""Exact manuscript payloads embedded in readable publication exports."""
from __future__ import annotations

import base64
import hashlib
import html
import json
import re
import zipfile
import zlib


SOURCE_PATH = "META-INF/moyu-manuscript.json"
MAX_SOURCE_BYTES = 16 * 1024 * 1024
EPUB_RATIO_CHECK_BYTES = 1024 * 1024
MAX_EPUB_RATIO = 200
_INVALID_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


CHAPTER_HEADING = re.compile(
    r"^(?:第[ \t]*[0-9０-９零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟]+"
    r"[ \t]*[章节回卷部](?:[ \t:：、.．].*|[^。！？!?]{0,100})?"
    r"|(?:序章|楔子|序言|前言|引子|尾声|后记|终章|番外)(?:[ \t:：、].*)?"
    r"|chapter[ \t]+[0-9]+(?:[ \t:：.-].*)?)$",
    re.IGNORECASE,
)


def display_body(title: str, body: str) -> str:
    """Keep the exact source. Omit only a matching first heading in the reading copy."""
    if not body or not title:
        return body
    match = re.match(r"\A[\s\ufeff]*([^\r\n]*)(?:\r\n?|\n|\Z)", body)
    if not match:
        return body
    line = match.group(1).strip()
    if re.match(r"^#{1,6}[ \t]+", line):
        line = re.sub(r"^#{1,6}[ \t]+|[ \t]+#+$", "", line).strip()
    elif not CHAPTER_HEADING.fullmatch(line):
        return body
    return body[match.end():] if line == title.strip() else body


def epub_text(text: str) -> str:
    """The XML reader normalizes line endings. The original stays in the JSON payload."""
    return _INVALID_XML.sub("\ufffd", text).replace("\r\n", "\n").replace("\r", "\n")


def epub_escape(text: str) -> str:
    return html.escape(epub_text(text))


def _epub_compression(content: bytes) -> int:
    """Stop probing once the compressed bytes already satisfy the import ratio."""
    if len(content) <= EPUB_RATIO_CHECK_BYTES:
        return zipfile.ZIP_DEFLATED
    probe = zlib.compressobj(wbits=-zlib.MAX_WBITS)
    source = memoryview(content)
    written = 0
    block = 64 * 1024
    for offset in range(0, len(content), block):
        written += len(probe.compress(source[offset:offset + block]))
        if written * MAX_EPUB_RATIO >= len(content):
            return zipfile.ZIP_DEFLATED
    written += len(probe.flush())
    return zipfile.ZIP_STORED if written * MAX_EPUB_RATIO < len(content) else zipfile.ZIP_DEFLATED


def write_epub_entry(archive: zipfile.ZipFile, filename: str, content: bytes) -> None:
    archive.writestr(filename, content, compress_type=_epub_compression(content))


def source_bytes(state, chapters):
    payload = {
        "format": "moyu-manuscript-v1", "version": 1,
        "project": {key: state["project"].get(key) for key in ("title", "genre", "summary")},
        "chapters": [{key: chapter.get(key, "") for key in ("title", "body")} for chapter in chapters],
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if len(raw) > MAX_SOURCE_BYTES:
        raise ValueError("出版正文超过当前 16 MB 支持范围，请分卷导出。")
    return raw


def decode_source(raw, expected_hash):
    if len(raw) > MAX_SOURCE_BYTES or hashlib.sha256(raw).hexdigest() != expected_hash:
        raise ValueError("出版包的正文校验失败。")
    payload = json.loads(raw)
    if (not isinstance(payload, dict) or payload.get("format") != "moyu-manuscript-v1" or
            type(payload.get("version")) is not int or payload["version"] != 1):
        raise ValueError("出版包的正文格式不受支持。")
    project = payload.get("project")
    if not isinstance(project, dict) or any(
        value is not None and not isinstance(value, str) for value in project.values()
    ):
        raise ValueError("出版包的作品资料无效。")
    chapters = payload.get("chapters")
    if not isinstance(chapters, list) or not 1 <= len(chapters) <= 2000:
        raise ValueError("出版包的章节列表无效。")
    for chapter in chapters:
        if (not isinstance(chapter, dict) or not isinstance(chapter.get("title"), str) or
                not chapter["title"].strip() or len(chapter["title"]) > 500 or
                not isinstance(chapter.get("body"), str) or len(chapter["body"]) > 2_000_000):
            raise ValueError("出版包的章节内容无效。")
    return payload


def markdown_prose(project, chapters, *, deduplicate=True):
    """The readable part of the export, shared with revision detection on import."""
    lines = ["# " + re.sub(r"[\r\n]+", " ", project.get("title") or "未命名作品"), ""]
    for index, chapter in enumerate(chapters, 1):
        title = re.sub(r"[\r\n]+", " ", chapter["title"])
        body = display_body(title, chapter["body"]) if deduplicate else chapter["body"]
        lines.extend([f"## {index}. {title}", "", body, ""])
    # A raw NUL would make the reader reject our own Markdown as a binary file.
    # JSON escapes it in the embedded source, so original text stays lossless.
    visible = "\n".join(lines).replace("\x00", "\ufffd")
    # Author text may quote the reserved comment. Keep the original verbatim
    # in the checked payload and render the leading '<' as a Markdown entity.
    return re.sub(r"<!--(?=\s*moyu-manuscript-v1\b)", "&lt;!--", visible)


def markdown(state, chapters, manifest, raw):
    project = state["project"]
    def yaml(value):
        return json.dumps(str(value or ""), ensure_ascii=False).replace("<!--", r"\u003c!--")

    lines = [
        "---", "format: moyu-markdown-v2",
        "title: " + yaml(project.get("title")), "genre: " + yaml(project.get("genre")),
        "summary: " + yaml(project.get("summary")), "chapter_count: " + str(len(chapters)),
        "source_sha256: " + yaml(manifest["source_sha256"]),
        "loss_manifest: " + yaml(json.dumps(manifest["loss_manifest"], ensure_ascii=False)),
    ]
    if any(display_body(c["title"], c["body"]) != c["body"] for c in chapters):
        lines.append("display_headings: once")
    lines.extend(["---", "", markdown_prose(project, chapters)])
    lines.extend([
        "<!-- moyu-manuscript-v1 " + hashlib.sha256(raw).hexdigest() + " " +
        base64.b64encode(raw).decode("ascii") + " -->", "",
    ])
    return "\n".join(lines).encode("utf-8")


def markdown_source(text):
    matches = list(re.finditer(r"<!-- moyu-manuscript-v1 ([0-9a-f]{64}) ([A-Za-z0-9+/=]+) -->", text))
    if not matches:
        if "<!-- moyu-manuscript-v1" in text:
            raise ValueError("出版文件的正文清单已损坏。")
        return None
    if len(matches) != 1:
        raise ValueError("出版文件包含重复正文清单。")
    marker = matches[0]
    return decode_source(base64.b64decode(marker.group(2), validate=True), marker.group(1))
