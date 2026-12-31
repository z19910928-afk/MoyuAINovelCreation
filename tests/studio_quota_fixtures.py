"""Studio and queue share a project budget. No external model or credentials."""
from __future__ import annotations

import json
import sys
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))
import studio_ext_fixtures as fixture
from backend import (
    moyu_model_connections, moyu_provider, moyu_quota, moyu_settings,
    moyu_studio_ext as studio, moyu_studio_partner as partner, server,
)


class StudioQuotaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture.StudioExtAndAnthropicTests.setUpClass()

    @classmethod
    def tearDownClass(cls):
        fixture.StudioExtAndAnthropicTests.tearDownClass()

    def setUp(self):
        self.host = fixture.StudioExtAndAnthropicTests()
        self.host.setUp()
        self.addCleanup(self.host.tearDown)
        self.api = self.host.api
        _, state = self.api("GET", "/api/state")
        self.pid = state["project"]["id"]
        self.bid = state.get("branch_id") or "main"
        self.cid = state["chapters"][0]["id"]
        self.configure()
        self.requests = fixture.FakeAnthropicProvider.requests
        self.requests.clear()

    def configure(self, daily=1, cap=1024, overrides=None):
        with studio._db_session(server) as conn:
            moyu_settings._write_settings(conn, self.pid, {
                "base_url": self.host.anthropic_base, "model": "claude-sonnet-4-5",
                "api_protocol": "anthropic_messages", "parameters": {"max_tokens": cap},
                "models": {}, "task_parameters": overrides or {}, "daily_limit": daily,
            })
            self.cfg = moyu_settings.provider_settings(conn, self.pid)

    def audit(self):
        return self.api("POST", "/api/studio/editorial-audit", {
            "text": "林岚握紧铁牌，转身吹熄油灯，反手拔出藏在盐袋里的短刀。",
            "chapter_id": self.cid, "use_ai_models": True,
        })

    def quota(self):
        return self.api("GET", "/api/ai/quota")[1]

    def test_review_enforces_configured_max_and_blocks_next_generation(self):
        self.assertEqual(self.audit()[0], 200)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.requests[0]["payload"]["max_tokens"], 1024)
        self.assertEqual(self.quota()["used_runs"], 1)
        self.assertEqual(self.quota()["reserved_runs"], 0)
        code, result = self.api("POST", "/api/studio/conception/directions", {"seed_idea": "铜牌"})
        self.assertEqual(code, 429, result)
        self.assertIn("上限", result["error"])
        self.assertEqual(self.audit()[0], 429)
        self.assertEqual(len(self.requests), 1)
        with studio._db_session(server) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM ai_run").fetchone()[0], 1)
            with self.assertRaisesRegex(ValueError, "上限"):
                moyu_settings.probe_settings(conn, self.pid)
        self.assertEqual(len(self.requests), 1)

    def test_per_task_override_and_small_global_limit(self):
        self.configure(daily=0, cap=256, overrides={"check": {"max_tokens": 128}})
        self.assertEqual(self.audit()[0], 200)
        # The mock returns plain text, so generating directions must fail schema validation.
        code, _ = self.api("POST", "/api/studio/conception/directions", {"seed_idea": "铜牌"})
        self.assertEqual(code, 400)
        self.assertEqual([r["payload"]["max_tokens"] for r in self.requests], [128, 256])
        self.assertEqual(self.quota()["used_runs"], 2)
        self.assertEqual(self.quota()["used_tokens"], 64)
        self.assertFalse(self.quota()["enforced"])

    def test_parallel_requests_do_not_double_spend_last_slot(self):
        entered = threading.Event()
        release = threading.Event()

        def slow(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return {"text": "{}", "usage": {"total_tokens": 6}}

        with patch.object(moyu_provider, "call_chat_completion", side_effect=slow) as send:
            with ThreadPoolExecutor(max_workers=1) as pool:
                original = pool.submit(self.audit)
                try:
                    self.assertTrue(entered.wait(5))
                    self.assertEqual(self.quota()["reserved_runs"], 1)
                    self.assertEqual(self.audit()[0], 429)
                finally:
                    release.set()
                self.assertEqual(original.result()[0], 200)
        self.assertEqual(send.call_count, 1)
        self.assertEqual(self.quota()["used_tokens"], 6)

    def test_parallel_review_workers_charge_the_selected_book(self):
        code, created = self.api("POST", "/api/projects", {"title": "铜牌", "genre": "悬疑"})
        self.assertEqual(code, 201)
        self.pid = created["project"]["id"]
        self.configure()
        headers = {"X-Moyu-Project": self.pid}
        _, state = self.api("GET", "/api/state", headers=headers)
        body = {"text": "林岚将铜牌掷入河中，转身钻进人群。", "chapter_id": state["chapters"][0]["id"]}

        def role_config(conn, pid, payload, preferred, task, connections):
            return {**self.cfg, "model": "claude-" + task}

        with patch.object(studio, "_resolve_role_runtime_config", side_effect=role_config):
            first = self.api("POST", "/api/studio/editorial-audit", body, headers=headers)
            second = self.api("POST", "/api/studio/editorial-audit", body, headers=headers)
        self.assertEqual(first[0], 200, first)
        self.assertEqual(second[0], 429, second)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.api("GET", "/api/ai/quota", headers=headers)[1]["used_runs"], 1)
        self.assertEqual(self.quota()["used_runs"], 0)
        with studio._db_session(server) as conn:
            self.assertEqual(conn.execute("SELECT project_id FROM app_quota_reservation").fetchone()[0], self.pid)

    def test_cancellation_before_dispatch_releases_slot_but_uncertain_dispatch_counts(self):
        for dispatched, expected in ((False, 0), (True, 1)):
            cancel = moyu_provider.ProviderCanceled(request_dispatched=dispatched)
            with patch.object(moyu_provider, "call_chat_completion", side_effect=cancel):
                with self.assertRaises(moyu_provider.ProviderCanceled):
                    studio._call_conception_llm(
                        moyu_provider, self.cfg, "写作", "试写", service=server, pid=self.pid, bid=self.bid,
                    )
            self.assertEqual(self.quota()["used_runs"], expected)
            self.assertEqual(self.quota()["reserved_runs"], 0)
            self.assertEqual(self.api("GET", "/api/studio/ai-activity")[1]["today"]["runs"], expected)

    def test_partner_chat_links_real_run_without_duplicate(self):
        events = []
        with patch.object(partner, "_resolve_partner_runtime_config", return_value=(self.cfg, "助手")):
            partner.stream_partner_turn(
                db_session_factory=lambda: studio._db_session(server),
                service=server, moyu_provider=moyu_provider, moyu_model_connections=moyu_model_connections,
                resolve_role_cfg=studio._resolve_role_runtime_config, read_role_routing=studio._read_role_routing,
                is_synthetic_cfg=lambda *_, **__: False, pid=self.pid, bid=self.bid,
                data={"content": "帮我分析第一章", "execution_mode": "consult", "chapter_id": self.cid},
                emit=lambda kind, body: events.append((kind, body)),
            )
        self.assertEqual(events[-1][0], "done", events[-1])
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.requests[0]["payload"]["max_tokens"], 1024)
        self.assertEqual(self.quota()["used_runs"], 1)
        with studio._db_session(server) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM ai_run").fetchone()[0], 1)
            meta = json.loads(conn.execute("SELECT consent_json FROM ai_run").fetchone()[0])
            self.assertEqual((meta["source"], meta["execution_mode"]), ("partner_stream", "consult"))
            self.assertEqual(conn.execute(
                "SELECT COUNT(*) FROM app_ai_job j JOIN app_quota_reservation q ON q.ai_run_id=j.ai_run_id"
            ).fetchone()[0], 1)

    def test_beijing_day_boundary_includes_legacy_utc_reservations(self):
        self.assertEqual(self.audit()[0], 200)
        for hour in (6, 10):
            now = datetime.fromisoformat(f"2026-12-27T{hour:02}:00:00+08:00")
            bounds = moyu_quota.day_window(now)
            self.assertEqual(bounds, ("2026-12-27", "2026-12-26T16:00:00+00:00", "2026-12-27T16:00:00+00:00"))
            with patch.object(moyu_quota, "day_window", return_value=bounds):
                for timestamp, expected in (
                    ("2026-12-26T15:59:59+00:00", 0), ("2026-12-26T16:00:00+00:00", 1),
                    ("2026-12-26T17:00:00+00:00", 1), ("2026-12-27T16:00:00+00:00", 0),
                ):
                    with studio._db_session(server) as conn:
                        conn.execute("UPDATE ai_run SET started_at=?", (timestamp,))
                        conn.execute("UPDATE app_quota_reservation SET created_at=?, day=?", (timestamp, timestamp[:10]))
                        self.assertEqual(moyu_quota.used_count(conn, self.pid, *bounds[1:]), expected)
                        self.assertEqual(server.ai_quota_snapshot(conn)["used_runs"], expected)
                        for scope in ("project", "all"):
                            act = studio._build_studio_ai_activity(conn, self.pid, scope=scope)
                            self.assertEqual((act["date"], act["today"]["runs"]), (bounds[0], expected))


if __name__ == "__main__":
    unittest.main(verbosity=2)
