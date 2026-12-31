"""Model dispatch, accounting and incomplete-candidate regressions. In-memory transport only."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_provider as provider, moyu_quota, moyu_settings, moyu_studio_ext as studio, server

USAGE = {"prompt_tokens": 11, "completion_tokens": 23, "total_tokens": 34}
PROSE = "河水漫过石桥的第三级台阶，船夫提灯往南岸走去。" * 20
BUDGET = {"target_characters": 500, "max_rounds": 4}


def frame(data):
    return b"data: " + json.dumps(data, ensure_ascii=False).encode() + b"\n\n"


class Response(io.BytesIO):
    def __init__(self, body, status=200):
        super().__init__(body)
        self.status = status
        self.headers = {"Content-Type": "text/event-stream" if status == 200 else "application/json"}

    def getheader(self, key, default=""):
        return self.headers.get(key, default)


def stream(text=PROSE, *, finish="stop", done=True, usage=USAGE, **extra):
    body = frame({"model": "writer-fixture", "choices": [
        {"index": 0, "delta": {"content": text, **extra}, "finish_reason": finish}]})
    if usage is not None:
        body += frame({"choices": [], "usage": usage})
    return Response(body + (b"data: [DONE]\n\n" if done else b""))


def rejected():
    return Response(b'{"error":{"message":"max_tokens valid range 1 to 4096"}}', 400)


class DispatchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="moyu-model-ledger-")
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name)
        env = {k: v for k, v in os.environ.items() if not k.startswith(
            ("MOYU_", "LANGCHAIN_", "LANGSMITH_", "OPENAI_", "ANTHROPIC_"))}
        env.update(HOME=tmp.name, MOYU_DB=str(home / "test.db"), MOYU_BACKUP_DIR=str(home / "backup"),
                   MOYU_CREDENTIALS_DIR=str(home / "private"), LANGSMITH_TRACING="false")
        self.enterContext(patch.dict(os.environ, env, clear=True))
        self.enterContext(patch.object(server, "DB_PATH", Path(env["MOYU_DB"])))
        self.pid = server.project_id()
        self.sent = []
        self.responses = []
        owner = self

        class Connection:
            sock = None

            def __init__(self, host, *args, **kwargs):
                owner.assertEqual(host, "127.0.0.1")

            def connect(self):
                self.reply = owner.responses.pop(0)
                if self.reply is None:
                    raise ConnectionRefusedError("synthetic pre-dispatch failure")

            def request(self, method, path, body, headers):
                owner.assertEqual(method, "POST")
                owner.sent.append((headers["X-Client-Request-Id"], json.loads(body), hashlib.sha256(body).hexdigest()))
                self.reply.headers["x-request-id"] = "test-" + str(len(owner.sent))

            def getresponse(self):
                return self.reply

            def close(self):
                pass

        self.enterContext(patch.object(provider.http.client, "HTTPConnection", Connection))
        self.enterContext(patch.object(provider.http.client, "HTTPSConnection", side_effect=AssertionError("external call")))
        server.init_db()
        self.configure()

    def configure(self, daily=2, cap=3000):
        with closing(server.connect()) as db, db:
            self.chapter = dict(server.chapter_rows(db)[0])
            moyu_settings._write_settings(db, self.pid, {
                "base_url": "http://127.0.0.1/test", "model": "writer-fixture",
                "api_protocol": "chat_completions", "models": {}, "task_parameters": {},
                "daily_limit": daily, "parameters": {"max_tokens": cap},
            })
            self.cfg = moyu_settings.provider_settings(db, self.pid)

    def queue(self, budget=False, cap=3000):
        with closing(server.connect()) as db, db:
            ctx, _ = server.ai_context(db, self.chapter["id"], task="continue")
            ctx["_source"] = server.candidate_source(db, "continue", self.chapter)
            return server.create_ai_job(db, "continue", ctx, "继续写", "text", cap,
                                        budgeted_continuation=BUDGET if budget else None)["id"]

    def generate(self, *responses, budget=False, cap=3000):
        self.responses.extend(responses)
        return server.process_ai_job(self.queue(budget, cap))

    def quota(self, expected):
        with closing(server.connect()) as db:
            q = server.ai_quota_snapshot(db)
            self.assertEqual(q["used_runs"], expected)
            self.assertEqual(moyu_quota.used_count(db, self.pid, *moyu_quota.day_window()[1:]), expected)
            for scope in ("project", "all"):
                act = studio._build_studio_ai_activity(db, self.pid, scope=scope)
                self.assertEqual(act["today"]["runs"], expected)
                self.assertEqual(act["today"]["reported_tokens"], q["used_tokens"])
            return q

    def row(self, job):
        with closing(server.connect()) as db:
            row = db.execute("SELECT a.token_json,a.consent_json,a.prompt_hash,q.status "
                             "FROM ai_run a JOIN app_quota_reservation q ON q.ai_run_id=a.id WHERE a.id=?",
                             (job["ai_run_id"],)).fetchone()
            return json.loads(row[0]), json.loads(row[1]), row[2], row[3]

    def reject_apply(self, job):
        body = self.chapter["body"]
        text = job["result"]["text"]
        with closing(server.connect()) as db:
            with self.assertRaisesRegex(ValueError, "不能采纳"):
                server.apply_candidate(db, job["ai_run_id"], {"start": len(body), "end": len(body),
                                       "replacement": ("\n\n" if body else "") + text})
            self.assertEqual(server.chapter_rows(db)[0]["body"], body)

    def conception(self, *responses):
        self.responses.extend(responses)
        return studio._call_conception_llm(
            provider, self.cfg, "合成体裁", "合成规划", preferred_max_tokens=24576, service=server,
            pid=self.pid, bid=server.branch_id(), stage_label="bible")

    def test_studio_ambiguous_parameter_rejection_is_not_an_output_ceiling(self):
        self.configure(daily=0, cap=24576)
        for reason in ("temperature outside valid range", "invalid max_tokens parameter",
                       "unsupported thinking parameter"):
            self.responses.clear()
            with self.assertRaises(provider.ProviderError):
                self.conception(*(Response(json.dumps({"error": reason}).encode(), 400) for _ in range(6)))
        self.assertEqual(len(self.sent), 3)
        self.quota(3)

    def test_studio_ceiling_is_not_replayed_by_outer_loop(self):
        self.configure(daily=0, cap=24576)
        with patch.dict(provider._LEARNED_OUTPUT_CEILINGS, {}, clear=True):
            with self.assertRaises(provider.ProviderError):
                self.conception(*(rejected() for _ in range(8)))
        self.assertEqual([x[1]["max_tokens"] for x in self.sent], [24576, 4096])
        self.quota(2)

    def test_studio_explicit_ceiling_and_real_option_repair(self):
        self.configure(daily=0, cap=24576)
        for status in (400, 422):
            error = rejected()
            error.status = status
            with patch.dict(provider._LEARNED_OUTPUT_CEILINGS, {}, clear=True):
                self.assertEqual(self.conception(error, Response(b'{"error":"unknown field: stream_options"}', 400),
                                                 stream('{"ok":true}'))[0], {"ok": True})
                self.assertEqual([x[1]["max_tokens"] for x in self.sent[-3:]], [24576, 4096, 4096])
                self.assertIn("stream_options", self.sent[-2][1])
                self.assertNotIn("stream_options", self.sent[-1][1])
        self.quota(6)

    def test_editorial_rejects_unchanged_parameter_retry(self):
        self.responses.extend([Response(b'{"error":"unsupported thinking"}', 400), stream("{}")])
        with self.assertRaises(provider.ProviderError):
            studio._call_single_editorial_llm(provider, self.cfg, "合成系统", "合成内容", service=server,
                                              pid=self.pid, bid=server.branch_id())
        self.assertNotIn("thinking", self.sent[0][1])
        self.assertEqual(len(self.sent), 1)
        self.quota(1)

    def test_offline_rounds_do_not_count_as_model_dispatches(self):
        with closing(server.connect()) as db, db:
            ctx, _ = server.ai_context(db, self.chapter["id"], task="continue")
            job = server.create_ai_job(db, "continue", ctx, "继续写", "text", 3000,
                                       provider_config={**self.cfg, "base_url": "", "model": ""},
                                       budgeted_continuation=BUDGET, manual=True)
        result = server.process_ai_job(job["id"])["result"]
        self.assertEqual((result["mode"], result["billing_state"], len(self.sent)), ("offline", "not_dispatched", 0))
        report = result["budgeted_continuation"]
        self.assertGreater(report["rounds"], 0)
        self.assertEqual(report["dispatched_calls"], 0)
        with closing(server.connect()) as db:
            consent = db.execute("SELECT consent_json FROM ai_run WHERE id=?", (job["ai_run_id"],)).fetchone()
            self.assertEqual(json.loads(consent[0])["budgeted_continuation_report"], report)
        self.quota(0)

    def test_studio_cancel_before_dispatch_preserves_receipt(self):
        seen = []
        send = moyu_quota.RequestLedger._before_send

        def cancel(ledger, audit):
            with closing(server.connect()) as db, db:
                status, data = server.request_ai_cancellation(db, ledger.run_id, "停止", by_run=True)
                seen.append((status, data["status"]))
            return send(ledger, audit)

        self.responses.append(stream("{}"))
        with patch.object(moyu_quota.RequestLedger, "_before_send", cancel), self.assertRaises(provider.ProviderError):
            self.studio_call()
        self.assertEqual((seen, len(self.sent)), ([(200, "canceled")], 0))
        with closing(server.connect()) as db:
            row = db.execute("SELECT a.status,q.status,a.consent_json FROM ai_run a "
                             "JOIN app_quota_reservation q ON q.ai_run_id=a.id").fetchone()
            self.assertEqual((row[0], row[1], json.loads(row[2]).get("billing_state")),
                             ("canceled", "released", "not_dispatched"))
        self.quota(0)

    def test_ordinary_probe_is_not_cancelable_via_queue(self):
        observed = []

        def probe(config, messages, **kwargs):
            with closing(server.connect()) as db, db:
                status, result = server.request_ai_cancellation(db, kwargs["request_id"], "停止", by_run=True)
                observed.append((status, result.get("status")))
            return {"text": "连接正常", "safe_to_apply": True, "completion_state": "complete",
                    "finish_reason": "stop", "usage": USAGE, "billing_state": "usage_reported"}

        with patch.object(moyu_settings, "call_chat_completion", side_effect=probe), closing(server.connect()) as db, db:
            result = moyu_settings.probe_settings(db, self.pid, persist=False)
            self.assertTrue(result["probe"]["success"])
            row = db.execute("SELECT a.status,q.status FROM ai_run a "
                             "JOIN app_quota_reservation q ON q.ai_run_id=a.id").fetchone()
            self.assertEqual((observed, tuple(row)), ([(409, "running")], ("success", "consumed")))
        self.quota(1)

    def test_two_rounds_exhaust_budget_for_queue_studio_and_connection_probe(self):
        job = self.generate(stream("甲"*250), stream("乙"*250), budget=True)
        self.assertEqual(job["status"], "success")
        self.assertEqual(job["result"]["budgeted_continuation"]["dispatched_calls"], 2)
        self.assertEqual(self.quota(2)["used_tokens"], 68)
        with self.assertRaises(moyu_quota.DailyLimitReached):
            self.queue()
        with self.assertRaises(moyu_quota.DailyLimitReached):
            self.studio_call()
        with closing(server.connect()) as db, self.assertRaisesRegex(ValueError, "上限"):
            moyu_settings.probe_settings(db, self.pid)
        self.assertEqual(len(self.sent), 2)

    def test_second_connection_failure_keeps_first_usage_and_slot(self):
        job = self.generate(stream("甲"*250), None, budget=True)
        tokens, consent, _, status = self.row(job)
        self.assertEqual((job["status"], status, tokens["usage_state"]), ("failed", "consumed", "reported"))
        self.assertEqual(consent["billing_state"], "usage_reported")
        self.assertEqual(self.quota(1)["used_tokens"], 34)
        self.assertEqual(len(self.sent), 1)

    def test_second_sent_failure_retains_known_lower_bound(self):
        job = self.generate(stream("甲"*250), Response(b"{}", 500), budget=True)
        tokens, consent, _, status = self.row(job)
        self.assertEqual((status, tokens["usage_state"], consent["billing_state"]), ("unknown", "partial", "unknown"))
        self.assertEqual(tokens["usage_accounting"]["reported_tokens_lower_bound"], 34)
        self.assertEqual(self.quota(2)["reported_tokens_lower_bound"], 34)
        with closing(server.connect()) as db, self.assertRaisesRegex(RuntimeError, "费用|计费"):
            server.retry_ai_job(db, job["id"], {})

    def test_unexpected_local_failure_after_both_calls_keeps_durable_usage(self):
        with patch.object(server, "_budgeted_round_metrics", side_effect=RuntimeError("synthetic failure")):
            job = self.generate(stream("甲"*250), stream("乙"*250), budget=True)
        tokens, consent, _, status = self.row(job)
        self.assertEqual((job["status"], status, consent["billing_state"]), ("failed", "consumed", "usage_reported"))
        self.assertEqual(len(tokens["provider_calls"]), 2)
        self.assertEqual(self.quota(2)["used_tokens"], 68)

    def test_incomplete_and_filtered_replies_cannot_be_applied_or_reused_as_seed(self):
        self.configure(daily=0)
        for options in ({"done": False}, {"finish": "content_filter"}, {"refusal": "synthetic"}):
            with self.subTest(**options):
                job = self.generate(stream(**options), budget=True)
                self.assertEqual(job["status"], "failed")
                self.assertFalse(job["result"]["safe_to_apply"])
                self.reject_apply(job)
                with closing(server.connect()) as db, self.assertRaises(RuntimeError):
                    server.retry_ai_job(db, job["id"], {})
        self.assertEqual(self.quota(3)["used_tokens"], 102)

    def test_legacy_success_with_unfinished_round_is_not_applicable(self):
        job = self.generate(stream(), budget=True)
        self.assertEqual(job["status"], "success")
        job["result"]["budgeted_continuation"]["round_metrics"][0]["completion_state"] = "unknown"
        with closing(server.connect()) as db, db:
            db.execute("UPDATE app_ai_job SET result_json=? WHERE id=?", (json.dumps(job["result"]), job["id"]))
        self.reject_apply(job)

    def test_only_intermediate_length_stop_is_resumable(self):
        self.configure(daily=0)
        job = self.generate(stream(finish="length"), budget=True)
        self.assertEqual(job["status"], "failed")
        self.reject_apply(job)
        with closing(server.connect()) as db, self.assertRaisesRegex(RuntimeError, "未正常结束"):
            server.retry_ai_job(db, job["id"], {})
        job = self.generate(stream("甲"*250, finish="length"), stream("乙"*250), budget=True)
        self.assertEqual(job["status"], "success")
        self.assertEqual(self.quota(3)["used_tokens"], 102)

    def test_clamp_requires_a_second_slot_before_transmitting(self):
        self.configure(daily=1, cap=8192)
        job = self.generate(rejected(), stream(), cap=8192)
        self.assertEqual((job["status"], job["result"]["error_code"]), ("failed", "quota_exhausted"))
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.quota(1)["remaining_runs"], 0)

    def test_clamp_preserves_both_actual_attempts_and_frozen_body(self):
        job = self.generate(rejected(), stream(), cap=8192)
        self.assertEqual(job["status"], "success")
        self.assertEqual([c[1]["max_tokens"] for c in self.sent], [8192, 4096])
        self.assertNotEqual(self.sent[0][0], self.sent[1][0])
        tokens, consent, frozen_hash, status = self.row(job)
        self.assertEqual((status, consent["billing_state"], tokens["usage_state"]), ("unknown", "unknown", "partial"))
        self.assertEqual(tokens["usage_accounting"]["reported_tokens_lower_bound"], 34)
        audit = job["result"]["request_audit"]
        self.assertEqual(audit["request_sha256"], self.sent[1][2])
        self.assertEqual(frozen_hash, self.sent[0][2])
        self.assertEqual(consent["request_audit"]["request_sha256"], frozen_hash)
        self.assertEqual([i["provider_request_id"] for i in audit["attempts"]], ["test-1", "test-2"])
        self.assertEqual([i["request_sha256"] for i in tokens["provider_calls"]], [c[2] for c in self.sent])
        self.assertEqual(self.quota(2)["used_tokens"], 34)

    def test_clamp_connection_failure_does_not_erase_first_attempt(self):
        job = self.generate(rejected(), None, cap=8192)
        _, consent, frozen_hash, status = self.row(job)
        self.assertEqual((len(self.sent), status, consent["billing_state"]), (1, "unknown", "unknown"))
        self.assertEqual(frozen_hash, consent["request_audit"]["request_sha256"])
        self.assertEqual([entry["dispatched"] for entry in consent["request_audit"]["attempts"]], [True, False])
        self.assertEqual(self.quota(1)["remaining_runs"], 1)

    def test_ambiguous_client_error_does_not_guess_another_output_limit(self):
        job = self.generate(Response(b'{"error":{"message":"invalid max_tokens parameter"}}', 400), cap=8192)
        self.assertEqual(job["status"], "failed")
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.quota(1)["remaining_runs"], 1)

    def test_malformed_or_conflicting_usage_does_not_break_activity(self):
        self.generate(stream(usage={**USAGE, "total_tokens": 3}))
        self.generate(stream(usage={**USAGE, "prompt_tokens": "不可用"}))
        self.assertEqual(self.quota(2)["usage_counts"]["inconsistent"], 2)
        with closing(server.connect()) as db:
            act = studio._build_studio_ai_activity(db, self.pid)
        self.assertEqual(act["today"]["reported_tokens"], 0)
        self.assertTrue(all(i["usage_state"] == "inconsistent" for i in act["items"]))

    def test_overnight_reservation_cannot_exceed_dispatch_day(self):
        self.configure(daily=1)
        old = self.queue()
        with closing(server.connect()) as db, db:
            yesterday = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
            db.execute("UPDATE app_quota_reservation SET created_at=?", (yesterday,))
        self.generate(stream())
        job = server.process_ai_job(old)
        self.assertEqual((job["status"], len(self.sent)), ("failed", 1))
        self.assertIn("上限", job["error"])
        self.assertEqual(self.quota(1)["remaining_runs"], 0)

    def test_old_aggregate_counts_calls_and_never_multiplies_tokens(self):
        job = self.generate(stream("甲"*250), stream("乙"*250), budget=True)
        with closing(server.connect()) as db, db:
            db.execute("UPDATE ai_run SET token_json=json_remove(token_json,'$.provider_calls') WHERE id=?",
                       (job["ai_run_id"],))
        self.assertEqual(self.quota(2)["used_tokens"], 68)
        with self.assertRaises(moyu_quota.DailyLimitReached):
            self.queue()

    def test_rounds_on_opposite_sides_of_beijing_midnight_have_separate_days(self):
        class Clock(datetime):
            current = datetime.fromisoformat("2026-12-26T15:59:58+00:00")

            @classmethod
            def now(cls, tz=None):
                return cls.current.astimezone(tz)

        original = moyu_quota.RequestLedger._settle
        def advance(ledger, *args, **kwargs):
            original(ledger, *args, **kwargs)
            Clock.current = datetime.fromisoformat("2026-12-26T16:00:02+00:00")

        self.configure(daily=1)
        with patch.object(server, "datetime", Clock), patch.object(moyu_quota, "datetime", Clock), \
                patch.object(moyu_quota.RequestLedger, "_settle", advance):
            job = self.generate(stream("甲"*250), stream("乙"*250), budget=True)
            self.assertEqual((job["status"], len(self.sent)), ("success", 2))
            self.assertEqual(self.quota(1)["used_tokens"], 34)
            Clock.current = datetime.fromisoformat("2026-12-26T15:59:59+00:00")
            self.assertEqual(self.quota(1)["used_tokens"], 34)

    def test_two_jobs_racing_for_last_round_leave_only_three_dispatches(self):
        self.configure(daily=3)
        jobs = [self.queue(True), self.queue(True)]
        self.responses.extend(stream("甲"*250) for _ in range(4))
        gate = threading.Barrier(2, timeout=8)
        original = moyu_quota.RequestLedger._before_send

        def simultaneous(ledger, audit):
            if ledger.calls:
                gate.wait()
            original(ledger, audit)

        with patch.object(moyu_quota.RequestLedger, "_before_send", simultaneous):
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(server.process_ai_job, jobs))
        self.assertEqual(len(self.sent), 3)
        self.assertEqual(sorted(j["result"]["budgeted_continuation"]["dispatched_calls"] for j in results), [1, 2])
        self.assertEqual(self.quota(3)["used_tokens"], 102)

    def test_last_moment_cancel_stops_second_send(self):
        original = moyu_quota.RequestLedger._before_send

        def cancel(ledger, audit):
            if ledger.calls:
                with closing(server.connect()) as db, db:
                    db.execute("UPDATE app_ai_job SET cancel_requested=1 WHERE ai_run_id=?", (ledger.run_id,))
            original(ledger, audit)

        with patch.object(moyu_quota.RequestLedger, "_before_send", cancel):
            job = self.generate(stream("甲"*250), stream(), budget=True)
        self.assertEqual((job["status"], len(self.sent)), ("canceled", 1))
        self.assertEqual(self.quota(1)["used_tokens"], 34)

    def test_chat_response_identity_is_stable_except_usage_only_frames(self):
        def chunk(rid, piece, finish=None):
            return frame({"id": rid, "choices": [{"delta": {"content": piece}, "finish_reason": finish}]})

        raw = chunk("a", "甲") + chunk("b", "乙", "stop") + b"data: [DONE]\n\n"
        bad = self.generate(Response(raw))
        self.assertEqual(bad["status"], "failed")
        self.assertEqual(bad["result"]["text"], "甲")
        valid = (chunk("a", "甲", "stop") + frame({"id": "usage", "choices": [], "usage": USAGE})
                 + b"data: [DONE]\n\n")
        ok = self.generate(Response(valid))
        self.assertEqual((ok["status"], ok["result"]["provider_response_id"]), ("success", "a"))

    def test_anthropic_requires_native_end_and_consistent_identity(self):
        start = frame({"type": "message_start", "message": {"id": "a"}})
        other = frame({"type": "message_start", "message": {"id": "b"}})
        body = frame({"type": "content_block_delta", "delta": {"type": "text_delta", "text": "甲"}})
        end = frame({"type": "message_delta", "delta": {"stop_reason": "end_turn"}})
        stop = frame({"type": "message_stop"})
        def parse(raw):
            return provider.parse_sse_completion(io.BytesIO(raw), api_protocol="anthropic_messages")
        self.assertTrue(parse(start + body + end + stop)["safe_to_apply"])
        for raw in (start + body + end + b"data: [DONE]\n\n", start + body + other + end + stop,
                    start + body + end + frame({"type": "message_delta", "delta": {"stop_reason": "max_tokens"}}) + stop):
            with self.assertRaises(provider.ProviderError):
                parse(raw)

    def studio_call(self):
        return studio._studio_chat_completion(
            provider, self.cfg, [{"role": "user", "content": "合成输入"}], service=server, pid=self.pid,
            bid=server.branch_id(), stage_label="outline", task="outline", max_tokens=8192, stream=True)

    def test_studio_parameter_retry_uses_same_budget(self):
        self.responses.extend([rejected(), stream("{}")])
        run = self.studio_call()["_studio_run_id"]
        tokens, _, _, status = self.row({"ai_run_id": run})
        self.assertEqual((status, tokens["usage_state"]), ("unknown", "partial"))
        self.assertEqual(tokens["usage_accounting"]["reported_tokens_lower_bound"], 34)
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(self.quota(2)["used_tokens"], 34)

    def test_planning_compatibility_never_accepts_a_missing_end_marker(self):
        self.responses.extend([stream('{"plan":"甲"}', finish=None),
                               stream('{"plan":"甲"}', finish=None, done=False)])
        self.assertEqual(self.studio_call()["text"], '{"plan":"甲"}')
        with self.assertRaisesRegex(provider.ProviderError, "没有正常完成"):
            self.studio_call()
        self.assertEqual(self.quota(2)["used_tokens"], 68)


if __name__ == "__main__":
    unittest.main(verbosity=2)
