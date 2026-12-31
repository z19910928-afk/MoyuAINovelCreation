"""逐条改稿、整卡写入与撤回的本机临时库检查。"""
import unittest
from typing import ClassVar

import studio_ext_fixtures as studio
from backend import moyu_studio_partner as partner, moyu_studio_partner_tools as tools, server


class ProseReviewTests(unittest.TestCase):
    # Share only the local HTTP fixture, not the larger Studio test collection.
    setUpClass = classmethod(studio.StudioExtAndAnthropicTests.setUpClass.__func__)
    tearDownClass = classmethod(studio.StudioExtAndAnthropicTests.tearDownClass.__func__)
    setUp = studio.StudioExtAndAnthropicTests.setUp
    tearDown = studio.StudioExtAndAnthropicTests.tearDown
    api = studio.StudioExtAndAnthropicTests.api
    endpoint = "/api/studio/partner/chapters/apply-patches"
    body = "🌙陈明说：“我会等你。”\n李青说：“我会等你。”"
    one: ClassVar[dict[str, str]] = {"old_text": "：“我会等你。", "new_text": "：“十年我也等。", "context_before": "陈明说", "context_after": "”"}

    def prepare(self):
        with server.connect() as db:
            server.ensure_seed(db)
            pid, bid = server.project_id(), server.branch_id()
            cid = server.create_chapter(db, {"title": "第一章", "body": self.body})
            operation = tools.prepare_write_operation(
                db, server, pid, bid, "edit_chapter_prose",
                {"chapter_id": cid, "edits": [self.one, {"old_text": "李青", "new_text": "林安"}]},
                cid, "chapter", cid, "",
            )
            self.assertTrue(operation["ok"], operation)
            proposal = partner._insert_proposal_from_prepared(db, pid, bid, "", "", operation, server.now())
        payload = proposal["payload"]
        return dict(chapter_id=cid, proposal_id=proposal["id"], patches=payload["edits"],
                    source_revision_id=payload["source_revision_id"], source_body_hash=payload["source_body_hash"],
                    reviewed_body_hash=server.hash_text(self.body.replace("李青", "林安").replace("我会等你", "十年我也等", 1)))

    def read(self, cid):
        return next(ch for ch in self.api("GET", "/api/state")[1]["chapters"] if ch["id"] == cid)["body"]

    def test_ambiguous_or_inexact_is_not_writable(self):
        for before in ("", "李雨说"):
            edit = {**self.one, "context_before": before}
            self.assertFalse(tools.enrich_prose_edits(self.body, [edit])[0]["located"])
            with self.assertRaises(ValueError):
                tools.reviewed_prose_changes({"body": self.body}, [edit])

    def test_revision_changed_cannot_steal_another_speakers_line(self):
        request = self.prepare()
        cid = request["chapter_id"]
        changed = self.body.replace("我会等你", "不必再来", 1)
        with server.connect() as db:
            server.update_chapter(db, cid, {"body": changed})
        self.assertEqual(self.api("POST", self.endpoint, request)[0], 400)
        with self.assertRaises(ValueError), server.connect() as db:
            partner.apply_partner_proposal(db, server, server.project_id(), server.branch_id(), request["proposal_id"])
        self.assertEqual(self.read(cid), changed)

    def test_shared_anchors_preview_and_no_replay(self):
        req = self.prepare()
        cid = req["chapter_id"]
        self.assertEqual(self.api("POST", self.endpoint, {**req, "reviewed_body_hash": "wrong"})[0], 400)
        self.assertEqual(self.read(cid), self.body)
        status, result = self.api("POST", self.endpoint, req)
        self.assertEqual(status, 200, result)
        self.assertEqual(result["applied_count"], 2)
        self.assertTrue(result["tx_id"])
        self.assertEqual(self.read(cid), "🌙陈明说：“十年我也等。”\n林安说：“我会等你。”")
        self.assertEqual(self.api("POST", self.endpoint, req)[0], 400)

    def test_old_client_subset_and_overlapping_edits(self):
        req = self.prepare()
        with self.assertRaises(ValueError):
            tools.reviewed_prose_changes({"body": self.body}, [self.one, self.one])
        old = {key: req[key] for key in ("chapter_id", "proposal_id")}
        status, result = self.api("POST", self.endpoint, {**old, "patches": req["patches"][:1]})
        self.assertEqual(status, 200, result)
        self.assertEqual(self.read(req["chapter_id"]), self.body.replace("我会等你", "十年我也等", 1))


if __name__ == "__main__":
    unittest.main(verbosity=2)
