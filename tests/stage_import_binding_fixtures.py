"""Offline regression for wizard imports whose first stage starts after the volume begins."""
from contextlib import closing
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_studio_ext, moyu_studio_outline as outline, moyu_workspace, server


class StageImportBindings(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        moyu_studio_ext.install(server)

    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="stage-import-")))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(home), "MOYU_DB": str(home / "book.db"),
            "MOYU_CREDENTIALS_DIR": str(home / "creds"), "MOYU_BACKUP_DIR": str(home / "backups"),
        }, clear=True))
        self.enterContext(patch.object(server, "DB_PATH", home / "book.db"))
        provider = self.enterContext(patch.object(server, "call_ai_provider", side_effect=AssertionError("offline only")))
        self.addCleanup(provider.assert_not_called)
        server.init_db()
        self.conn = self.enterContext(closing(server.connect()))
        moyu_studio_ext._ensure_studio_db_ready(server, self.conn)
        book = server.new_project(self.conn, {"title": "雨夜的船票"})
        scope = moyu_workspace.resolve_scope(self.conn, book["project"]["id"])
        self.pid, self.bid, _ = scope
        self.enterContext(moyu_workspace.use_scope(*scope))
        server.ensure_seed(self.conn)
        first = server.chapter_rows(self.conn)[0]

        def plan(i):
            return {"id": f"p{i}", "title": f"沿路第{i}站", "goal": f"点燃灯芯{i}"}

        bp = {"volumes": [
            {"id": "v1", "title": "航程", "chapters": [{**plan(1), "chapter_id": first["id"]}, plan(2), plan(3)]},
            {"id": "v2", "title": "归港", "chapters": [plan(i) for i in range(4, 10)]},
        ]}
        moyu_workspace.put_blueprint(self.conn, self.pid, self.bid, {"expected_version": 0, "blueprint": bp})
        for i in range(2, 10):
            outline.materialize_single_chapter_plan(
                self.conn, server, self.pid, self.bid, "v1" if i < 4 else "v2", f"p{i}"
            )
        self.conn.commit()
        self.chapters = server.chapter_rows(self.conn)
        self.assertEqual(len(self.chapters), 9)
        self.assertEqual([x["plan_id"] for x in self.chapters[1:]], [f"p{i}" for i in range(2, 10)])

    def load_stages(self, exts):
        result = outline.import_wizard_outline_ext(
            self.conn, self.pid, self.bid, {
                "volume_id": "v2",
                "beats": [{"stage": "第2-3章"}, {"stage": "第4-5章"}],
                "volume_guide": {"main_target": "循灯归航", "climax_goal": "琉璃石塔显形",
                                 "target_entity_snapshot": ["白鹭落下衔回金环"]},
                "chapter_exts": exts,
            }, server.now(), require_saved_volume=True,
        )
        self.conn.commit()
        stages = result["stages"]
        self.assertEqual([(x["start_chapter"], x["end_chapter"]) for x in stages], [(5, 6), (7, 8)])
        return [x["id"] for x in stages], [x["stage_id"] for x in result["chapter_exts"]]

    def test_leading_gap_does_not_expose_the_finale_to_the_previous_stage(self):
        ids, links = self.load_stages([{"plan_id": f"p{i}"} for i in range(4, 10)])
        for i, expected in enumerate((None, 1, 1, 2, 2, None), 4):
            with self.subTest(chapter=i):
                ch = self.chapters[i - 1]
                qv = outline.build_chapter_outline_quickview(self.conn, self.pid, self.bid, ch["id"], server)["quickview"]
                context, _ = server.ai_context(self.conn, ch["id"], task="continue")
                guard = context["_studio_outline_guard"]
                self.assertIn("循灯归航", guard)
                for marker in ("琉璃石塔显形", "白鹭落下衔回金环"):
                    self.assertEqual(marker in guard, expected == 2)
                self.assertEqual(qv.get("current_stage_guidance", {}).get("stage_index"), expected)
        self.assertEqual(links, ["", ids[0], ids[0], ids[1], ids[1], ""])

    def test_leading_gap_relative_ordinals_and_false_evidence(self):
        scenarios = [
            [(8, 5, 2)],
            [(7, 4, 2), (8, 5, 2)],
            [(8, 5, 2), (7, 4, 2)],
            [(4, 4, None), (5, 5, 1)],
            [(5, 5, 1), (4, 4, None)],
            [(5, 5, 1)],
        ]
        for entries in scenarios:
            with self.subTest(entries=entries):
                exts = [
                    {"plan_id": f"p{plan}", "ordinal": number}
                    for plan, number, _ in entries
                ]
                ids, links = self.load_stages(exts)
                self.assertEqual(links, [ids[i - 1] if i is not None else "" for _, _, i in entries])
                for chapter, _, target in entries:
                    with self.subTest(entries=entries, chapter=chapter):
                        ch = self.chapters[chapter - 1]
                        qv = outline.build_chapter_outline_quickview(self.conn, self.pid, self.bid, ch["id"], server)["quickview"]
                        context, _ = server.ai_context(self.conn, ch["id"], task="continue")
                        guard = context["_studio_outline_guard"]
                        self.assertIn("循灯归航", guard)
                        for marker in ("琉璃石塔显形", "白鹭落下衔回金环"):
                            self.assertEqual(marker in guard, target == 2)
                        self.assertEqual(qv.get("current_stage_guidance", {}).get("stage_index"), target)

    def test_sparse_plan_extensions_use_their_saved_positions(self):
        ids, links = self.load_stages([{"plan_id": "p8"}, {"plan_id": "p4"}, {"plan_id": "p6"}])
        self.assertEqual(links, [ids[1], "", ids[0]])

    def test_explicit_local_and_global_numbers_start_at_the_volume(self):
        for numbers in ((1, 3, 5), (4, 6, 8)):
            with self.subTest(numbers=numbers):
                ids, links = self.load_stages([{"plan_id": f"p{i}", "ordinal": n}
                                               for i, n in zip((4, 6, 8), numbers, strict=True)])
                self.assertEqual(links, ["", ids[0], ids[1]])

    def test_missing_long_term_case_framing(self):
        for last in (7, 8):
            for mode in ("local", "global", ""):
                for reverse in (False, True):
                    pair = [{"plan_id": "p4"}, {"plan_id": f"p{last}"}]
                    if reverse:
                        pair.reverse()
                    if mode:
                        for ext, number in zip(pair, (4, last) if not reverse else (last, 4), strict=True):
                            ext["ordinal"] = number - 3 if mode == "local" else number
                    with self.subTest(last=last, mode=mode or "none", reverse=reverse):
                        ids, links = self.load_stages(pair)
                        self.assertEqual(links, ["" if ext["plan_id"] == "p4" else ids[1] for ext in pair])
                        for index, expected in enumerate((4, 6, last)):
                            ch = self.chapters[expected - 1]
                            context, _ = server.ai_context(self.conn, ch["id"], task="continue")
                            for field in ("卷末高潮：", "卷末红线快照："):
                                self.assertEqual(field in context["_studio_outline_guard"], index == 2)

    def test_stage_id_clear_and_empty_selection(self):
        ids, links = self.load_stages([{"plan_id": f"p{i}", "stage_id": ""} for i in range(4, 10)])
        self.assertEqual(links, [""] * 6)
        for i in range(4, 10):
            with self.subTest(chapter=i):
                ch = self.chapters[i - 1]
                qv = outline.build_chapter_outline_quickview(self.conn, self.pid, self.bid, ch["id"], server)["quickview"]
                expected = (None, 1, 1, 2, 2, None)[i - 4]
                self.assertEqual(qv.get("current_stage_guidance", {}).get("stage_index"), expected)
        for stage_id, expected in ((ids[1], 2), (ids[0], 1), ("", None)):
            with self.subTest(stage_id=stage_id):
                result = outline.import_wizard_outline_ext(self.conn, self.pid, self.bid,
                    {"volume_id": "v2", "chapter_exts": [{"plan_id": "p4", "stage_id": stage_id}]}, server.now(), require_saved_volume=True)
                self.assertEqual(result["chapter_exts"][0]["stage_id"], stage_id)
                self.conn.commit()
                ch = self.chapters[3]
                qv = outline.build_chapter_outline_quickview(self.conn, self.pid, self.bid, ch["id"], server)["quickview"]
                self.assertEqual(qv.get("current_stage_guidance", {}).get("stage_index"), expected)


if __name__ == "__main__":
    unittest.main()
