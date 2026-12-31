"""Exercise real publication downloads, version choice, and exact EPUB recovery."""
from __future__ import annotations

import base64
from contextlib import closing
import io
import json
from pathlib import Path
import sys
import unittest
import xml.etree.ElementTree as ET
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

sys.path[:0] = [str(Path(__file__).resolve().parents[1]), str(Path(__file__).resolve().parent)]
import publication_assistant_fixtures as publication
from backend import moyu_backups, moyu_import, moyu_studio_ext, server


CHAPTER = "OEBPS/chapter-1.xhtml"
MANIFEST = "META-INF/moyu-export-manifest.json"


def member(raw: bytes, name: str = CHAPTER) -> str:
    with ZipFile(io.BytesIO(raw)) as archive:
        return archive.read(name).decode("utf-8")


class EpubRevisions(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        moyu_studio_ext.install(server)
        publication.PublicationAssistantFixtures.setUpClass()
        cls.addClassCleanup(publication.PublicationAssistantFixtures.tearDownClass)

    def setUp(self):
        self.book = publication.PublicationAssistantFixtures()
        self.addCleanup(self.book.doCleanups)
        self.book.setUp()
        self.pid = self.book.project

    def change(self, title: str, body: str):
        status, reply = self.book.request("PATCH", "/api/chapters/" + self.book.chapter,
                                          {"title": title, "body": body, "status": "完成"}, self.pid)
        self.assertEqual(status, 200, reply)

    def test_zero_chapter_export_stays_blocked_even_with_an_override_and_records_no_event(self):
        status, book = self.book.request("POST", "/api/projects", {"title": "空白作品"}, self.pid)
        self.assertEqual(status, 201, book)
        pid = book["project"]["id"]
        status, state = self.book.request("GET", "/api/state", project=pid)
        self.assertEqual(status, 200, state)
        self.assertEqual(len(state["chapters"]), 1)
        state["chapters"][0].update(body="\n\u3000 ", status="草稿")
        status, saved = self.book.request("PUT", "/api/state", state, pid)
        self.assertEqual(status, 200, saved)
        before = self.book.snapshot()
        status, manifest = self.book.request("GET", "/api/export/manifest", project=pid)
        self.assertEqual(status, 200, manifest)
        self.assertEqual(manifest["chapter_count"], 0)
        for fmt in ("markdown", "epub"):
            with self.subTest(fmt=fmt):
                status, result = self.book.request("GET", "/api/export/" + fmt, project=pid, binary=True,
                                                   headers={"X-Moyu-Export-Override": "Author confirmed"})
                self.assertEqual(status, 409)
                self.assertIn("没有可导出的章节", result["error"])
                self.assertEqual(self.book.snapshot(), before)
        with closing(server.connect()) as conn:
            self.assertEqual(conn.execute(
                "SELECT COUNT(*) FROM event_log WHERE project_id=? AND event_type='publication.exported'", (pid,)
            ).fetchone()[0], 0)

    def test_modified_chapter_requires_a_choice_and_survives_backup(self):
        self.change("第一章 风", "第一章 风\r\n原来记载。\n")
        raw = self.book.export("epub")
        visible = member(raw).replace("第一章 风", "第一章 雨").replace("原来记载。", "改稿记载。")
        edited = publication.rewrite_epub(raw, {CHAPTER: visible.encode()})
        for version in ("revised", "original"):
            status, preview = self.book.request("POST", "/api/import/preview", {
                "filename": "作品.epub", "data_base64": base64.b64encode(edited).decode(),
            }, self.pid)
            self.assertEqual(status, 200, preview)
            self.assertIn("revision_preview", preview)
            self.assertEqual(preview["chapters"][0]["body"], "第一章 风\r\n原来记载。\n")
            selected = preview["revision_preview"]["chapters"][0]
            self.assertEqual((selected["title"], selected["body"]), ("第一章 雨", "改稿记载。\n"))
            args = {"preview_id": preview["preview_id"], "source_sha256": preview["source_sha256"]}
            before = self.book.snapshot()
            for extras in ({}, {"source_version": "revised", "chapters": preview["chapters"]}):
                self.assertEqual(self.book.request("POST", "/api/import/apply", {**args, **extras}, self.pid)[0], 400)
                self.assertEqual(self.book.snapshot(), before)
            args["source_version"] = version
            status, imported = self.book.request("POST", "/api/import/apply", args, self.pid)
            self.assertEqual(status, 201, imported)
            wanted = selected if version == "revised" else preview["chapters"][0]
            with closing(server.connect()) as conn, conn:
                saved = moyu_backups.capture(conn, imported["project"]["id"])
                restored = server.uid("restored_")
                moyu_backups.transplant(conn, saved, restored)
            status, state = self.book.request("GET", "/api/state", project=restored)
            self.assertEqual(status, 200, state)
            for field in ("title", "body"):
                self.assertEqual(state["chapters"][0][field], wanted[field])

    def test_legacy_and_current_layouts_preserve_original_and_detect_heading_reversal(self):
        self.change("第一章 风", "第一章 风\r\n船靠岸。")
        raw = self.book.export("epub")
        xml = member(raw)
        self.assertIn('preserve">船靠岸。', xml)
        doubled = xml.replace("船靠岸。", "第一章 风\n船靠岸。")
        legacy = json.loads(member(raw, MANIFEST))
        legacy["manuscript_source"].pop("display_headings", None)
        old = publication.rewrite_epub(raw, {CHAPTER: doubled.encode(), MANIFEST: json.dumps(legacy).encode()})
        for data, changed in ((raw, doubled), (old, xml)):
            parsed = moyu_import.parse_import(data, "图书.epub")
            self.assertNotIn("revision_preview", parsed)
            self.assertEqual(parsed["chapters"][0]["body"], "第一章 风\r\n船靠岸。")
            reversed_heading = publication.rewrite_epub(data, {CHAPTER: changed.encode()})
            self.assertIn("revision_preview", moyu_import.parse_import(reversed_heading, "异稿.epub"))

    def test_xml_controls_are_replaced_only_in_the_reading_copy(self):
        title, text = "同名\x1c章节", "\t<&>😀\x1c\r\n末句\ufffe\uffff\r结束。"
        self.change(title, text)
        raw = self.book.export("epub")
        for part in (CHAPTER, "OEBPS/nav.xhtml", "OEBPS/package.opf"):
            ET.fromstring(member(raw, part))
        self.assertIn("同名\ufffd章节", member(raw))
        self.assertIn("末句\ufffd\ufffd\n结束。", member(raw))
        preview = moyu_import.parse_import(raw, "作品.epub")
        self.assertNotIn("revision_preview", preview)
        self.assertEqual((preview["chapters"][0]["title"], preview["chapters"][0]["body"]), (title, text))

    def test_nul_never_turns_our_exports_into_unreadable_files(self):
        text = "前句。\x00后句。\n"
        self.change("第一章", text)
        for fmt, filename in (("markdown", "作品.md"), ("epub", "作品.epub")):
            with self.subTest(fmt=fmt):
                raw = self.book.export(fmt)
                rendered = member(raw) if fmt == "epub" else raw.decode()
                self.assertIn("前句。\ufffd后句。", rendered)
                self.assertNotIn("\x00", rendered)
                parsed = moyu_import.parse_import(raw, filename)
                self.assertNotIn("revision_preview", parsed)
                self.assertEqual(parsed["chapters"][0]["body"], text)
        with self.assertRaises(moyu_import.ImportRejected):
            moyu_import.parse_import(b"binary\x00data", "binary.md")

    def test_repetitive_long_text_roundtrips_without_relaxing_import_limits(self):
        body = "归来的旅人。" * 64_000
        self.change("远行", body)
        raw = self.book.export("epub")
        with ZipFile(io.BytesIO(raw)) as archive:
            self.assertEqual(archive.getinfo(CHAPTER).compress_type, ZIP_STORED)
            self.assertEqual(archive.getinfo("META-INF/moyu-manuscript.json").compress_type, ZIP_STORED)
            self.assertEqual(archive.getinfo("OEBPS/chapter-2.xhtml").compress_type, ZIP_DEFLATED)
            self.assertIsNone(archive.testzip())
        preview = moyu_import.parse_import(raw, "长篇.epub")
        self.assertNotIn("revision_preview", preview)
        self.assertEqual(preview["chapters"][0]["body"], body)
        oversized_ratio = publication.rewrite_epub(raw, {"额外内容.txt": b"x" * 1_100_000})
        with self.assertRaisesRegex(moyu_import.ImportRejected, "膨胀比例"):
            moyu_import.parse_import(oversized_ratio, "异常.epub")

    def test_changed_markup_retains_preamble_inline_edits_and_afterword(self):
        raw = self.book.export("epub")
        xml = member(raw).replace("<body>", "<body><p>增补前言</p>").replace("旧信", "<em>新信</em>")
        edited = publication.rewrite_epub(raw, {CHAPTER: xml.replace("</body>", "<p>后记。</p></body>").encode()})
        preview = moyu_import.parse_import(edited, "书.epub")
        self.assertIn("revision_preview", preview)
        revised = preview["revision_preview"]
        self.assertEqual(revised["metadata"]["extraction"], "visible_xhtml_text")
        for phrase in ("增补前言", "新信放回", "后记。"):
            self.assertIn(phrase, revised["chapters"][0]["body"])
        self.assertEqual(preview["chapters"][0]["body"], publication.BODY_A)

    def test_duplicate_headings_and_an_emptied_chapter_remain_distinct(self):
        raw = self.book.export("epub")
        xml = member(raw)
        empty = xml[:xml.index('preserve">') + len('preserve">')] + xml[xml.index("</pre>"):]
        edited = publication.rewrite_epub(raw, {CHAPTER: empty.encode()})
        parsed = moyu_import.parse_import(edited, "书.epub")
        self.assertIn("revision_preview", parsed)
        chapters = parsed["revision_preview"]["chapters"]
        self.assertEqual([item["title"] for item in chapters], ["同名章节", "同名章节"])
        self.assertEqual([item["body"] for item in chapters], ["", publication.BODY_B])
        self.assertNotEqual(chapters[0]["id"], chapters[1]["id"])

    def test_selected_docx_and_zip_use_ids_and_reject_invalid_ranges(self):
        for fmt in ("docx", "txt-zip"):
            route = "/api/studio/export/" + fmt
            for ids in ([], [self.book.second] * 2, [self.book.second, "missing"]):
                code, _ = self.book.request("POST", route, {"chapter_ids": ids}, self.pid)
                self.assertIn(code, (400, 409))
            code, result = self.book.request("POST", route, {"chapter_ids": [self.book.second]}, self.pid)
            self.assertEqual(code, 200, result)
            self.assertEqual(result["chapter_ids"], [self.book.second])
            path = "word/document.xml" if fmt == "docx" else "001_同名章节.txt"
            text = member(base64.b64decode(result["data_base64"]), path)
            self.assertIn("北塔还留着", text)
            self.assertNotIn("旧信放回", text)


if __name__ == "__main__":
    unittest.main()
