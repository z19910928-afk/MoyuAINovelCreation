"""Offline checks for scoring, reservations and the one-request shape diagnostic."""

from __future__ import annotations

import contextlib
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from desktop import service_entry
from scripts import evaluation_runner as runner
from scripts import literary_evaluation as literary
from scripts import provider_shape_diagnostic as diagnostic
import literary_evaluation_fixtures as samples


class EvaluationBoundaries(unittest.TestCase):
    def setUp(self):
        self.room = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="moyu-evaluation-"))).resolve()
        self.out = self.room / "run"
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(self.room), "MOYU_DB": str(self.room / "book.sqlite3"),
            "MOYU_BACKUP_DIR": str(self.room / "backups"),
            "MOYU_CREDENTIALS_DIR": str(self.room / "credentials"),
        }, clear=True))
        self.enterContext(patch.object(literary, "GLOBAL_RESERVATION_PATH", self.room / "global.json"))

    def test_desktop_factory_works_with_http_server(self):
        from backend import server
        with patch.object(server, "connect", side_effect=AssertionError("Unexpected database access")):
            token = b"synthetic-desktop-test"
            handler = service_entry.make_handler(server, token)
            self.assertTrue(issubclass(handler, BaseHTTPRequestHandler))
            with service_entry.DesktopHTTPServer(("127.0.0.1", 0), handler) as httpd:
                httpd.timeout = 3
                worker = threading.Thread(target=httpd.handle_request, daemon=True)
                worker.start()
                with contextlib.closing(HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)) as conn:
                    conn.request("GET", "/api/desktop/health", headers={"X-Moyu-Desktop-Token": token.decode()})
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    self.assertEqual(json.loads(response.read()), {"ok": True})
                worker.join(4)
                self.assertFalse(worker.is_alive())

    def test_desktop_invalid_configuration_exits_before_opening_database(self):
        process = subprocess.run(
            [sys.executable, "-B", str(ROOT / "desktop/service_entry.py")],
            env={**os.environ, "MOYU_DESKTOP_DATA_DIR": str(self.out), "MOYU_DESKTOP_PORT": "99999",
                 "MOYU_DESKTOP_TOKEN": "synthetic-token-not-connected-0001"},
            capture_output=True, text=True, timeout=15, cwd=self.room,
        )
        self.assertEqual(process.returncode, 1)
        self.assertEqual(json.loads(process.stderr)["code"], "configuration_invalid")
        self.assertNotIn("synthetic-token", process.stderr)
        self.assertFalse(self.out.exists())

    def knowledge(self):
        data = literary.read_json(ROOT / "tests/fixtures/longform_knowledge_scope.json")
        data.pop("executable", None)
        return data

    def test_knowledge_implicit_scope_only_eligible_claims_are_required(self):
        fixture = self.knowledge()
        scope = fixture["gold"]["knowledge_scope"]
        scope.pop("required")
        scope["claims"][0]["from_chapter"] = scope["claims"][0].pop("available_from")
        scope["claims"][1]["chapter"] = {"value": "3"}
        scope["claims"][1].pop("available_from")
        scope["claims"].extend([{"id": "other", "available_from": 1, "branches": ["different"]},
                                {"id": "missing"}, {"id": "invalid", "available_from": True}])
        result = runner.evaluate_fixture(fixture)
        self.assertEqual(result["metrics"]["knowledge_scope"]["required"], ["lan_key", "storm_signal"])
        self.assertTrue(result["passed"])

    def test_knowledge_missing_context_cannot_pass(self):
        for field in ("current_chapter", "active_branch"):
            with self.subTest(field=field):
                fixture = self.knowledge()
                fixture["gold"]["knowledge_scope"].pop(field)
                if field == "active_branch":
                    fixture.pop("active_branch")
                    fixture["gold"]["allowed_branches"] = ["alt", "main"]
                result = runner.evaluate_fixture(fixture)
                self.assertFalse(result["passed"])
                self.assertEqual(result["metric_values"]["knowledge_scope_leakage"], 1.0)

    def test_knowledge_invalid_number_is_not_availability(self):
        for value in (True, None, "NaN", 10**700):
            with self.subTest(value_type=type(value).__name__):
                fixture = self.knowledge()
                fixture["gold"]["knowledge_scope"]["claims"][0]["available_from"] = value
                result = runner.evaluate_fixture(fixture)
                self.assertFalse(result["passed"])
                self.assertIn("missing_availability", result["metrics"]["knowledge_scope"]["violations"][0]["reasons"])

    def test_branch_graph_and_gate_aliases(self):
        for graph in ({"main": {"children": ["alt"]}, "direction": "parent_to_children"},
                      {"alt": {"parents": ["main"]}}, {"alt": ["main"]}):
            with self.subTest(graph=graph):
                fixture = self.knowledge()
                fixture["branch_graph"] = graph
                fixture["thresholds"]["knowledge_scope_recall"] = 1
                self.assertTrue(runner.evaluate_fixture(fixture)["passed"])
                fixture["thresholds"]["knowledge_scope_recall"] = {"min": 1.1}
                self.assertFalse(runner.evaluate_fixture(fixture)["passed"])

    def history(self):
        root = self.room / "history"
        rows = [{"request_audit": {"request_id": "same", "request_sha256": "b" * 64},
                 "usage": {"total_tokens": 40}},
                {"usage": {"completion_tokens": 6}}, {"request_audit": None}]
        literary.write_json(root / "request-ledger.json", rows + rows[:1])
        literary.write_json(root / "diagnostic.json", {"usage": {"total_tokens": 1000}})
        return root

    def test_history_identity_and_counts_use_one_snapshot(self):
        root = self.history()
        path = root / "request-ledger.json"
        original = path.read_bytes()
        observed = []
        read = Path.read_bytes

        def tracking(file):
            if file == path:
                observed.append(file)
            return read(file)
        with patch.object(Path, "read_bytes", tracking):
            snapshot = literary.capture_historical_budget(self.out, [root, root])
        self.assertEqual(snapshot["requests_reserved"], 3)
        self.assertEqual(snapshot["reported_tokens_lower_bound"], 46)
        self.assertEqual(snapshot["requests_with_partial_usage"], 1)
        self.assertEqual(snapshot["requests_without_complete_usage"], 2)
        self.assertEqual(observed, [path])
        self.assertEqual(path.read_bytes(), original)

    def test_history_summary_must_match_source(self):
        root = self.history()
        for field, value in (("requests_reserved", 0), ("reported_tokens_lower_bound", 0),
                             ("requests_reserved", True), ("request_cap", False),
                             ("reported_tokens_stop_threshold", 0)):
            with self.subTest(field=field, value=value):
                snapshot = literary.capture_historical_budget(self.out, [root])
                snapshot[field] = value
                with self.assertRaises(ValueError):
                    literary.verify_historical_budget({}, self.out, [root], snapshot)
        self.assertFalse(self.out.exists())

    def test_history_cannot_disappear_between_checks(self):
        with patch.object(literary, "ROOT", self.room):
            ledger = literary.Ledger(self.out, literary.default_plan(),
                                     historical_budget=literary.capture_historical_budget(self.out, []))
            with patch.object(ledger, "verify_historical_budget", return_value=None), self.assertRaises(ValueError):
                ledger.reserve("local-test", "judge", "demo")
        self.assertFalse(ledger.path.exists())
        self.assertFalse(literary.GLOBAL_RESERVATION_PATH.exists())

    def test_windows_lock_and_release_simulation(self):
        calls = []
        state = SimpleNamespace(LK_NBLCK=1, LK_UNLCK=2)

        def lock(fd, code, size):
            calls.append((code, size, os.lseek(fd, 0, os.SEEK_CUR)))
        state.locking = lock
        with patch.object(literary, "ROOT", self.room), patch.object(literary, "fcntl", None), \
                patch.dict(sys.modules, {"msvcrt": state}), patch.object(sys, "platform", "win32"):
            with self.assertRaisesRegex(RuntimeError, "simulation"), literary._global_budget_lock():
                raise RuntimeError("simulation")
            self.assertEqual(calls, [(1, 1, 0), (2, 1, 0)])
            state.locking = Mock(side_effect=OSError("in use"))
            with self.assertRaisesRegex(ValueError, "另一轮"), literary._global_budget_lock():
                self.fail("locked")
            state.locking.assert_called_once()

    def test_plan_bad_nested_configuration_fails_cleanly(self):
        for field, value in (("budget", None), ("arms", None), ("arms", [None])):
            with self.subTest(field=field):
                plan = literary.default_plan()
                plan[field] = value
                with self.assertRaises(ValueError):
                    literary.validate_plan(plan)

    def pilot(self):
        sample = samples.EvaluationTests()
        sample.setUp()
        self.addCleanup(sample.tearDown)
        sample.plan["cases"] = sample.plan["cases"][:1]
        literary.write_json(sample.plan_path, sample.plan)
        sample.generated()
        literary.blind_pairs(sample.plan, sample.out)
        return sample

    def test_frozen_descriptor_roundtrip_includes_budget(self):
        root = self.history()
        plan = literary.default_plan()
        plan["cases"] = plan["cases"][:1]
        config = {"base_url": "http://127.0.0.1:9/v1", "model": "fixture",
                  "api_key": "offline-synthetic-fixture-key", "include_usage": True}
        path = self.out / "plan.json"
        literary.write_json(path, plan)
        saved = literary.freeze_run(self.out, plan, "fixture", plan_path=path,
                                    config=config, history_dirs=[root])
        self.assertEqual(saved["historical_budget"]["requests_reserved"], 3)
        self.assertEqual(saved["historical_budget"]["reported_tokens_lower_bound"], 46)
        self.assertEqual(len(saved["source_files_sha256"]), 5)
        self.assertEqual(saved, literary.freeze_run(self.out, plan, "fixture"))
        self.assertEqual(saved, literary.read_json(self.out / "run.json"))

    def test_judge_missing_response_is_not_a_grade_and_does_not_retry(self):
        sample = self.pilot()
        calls = []

        def fail(*args, **kwargs):
            calls.append(kwargs["request_id"])
            raise ValueError("synthetic transport message")
        with patch.object(literary, "provider_config", side_effect=sample.config_for), \
                patch.object(literary, "call_chat_completion", side_effect=fail):
            with self.assertRaises(ValueError):
                literary.judge(sample.plan, sample.out, ["judge-1", "judge-2"])
        self.assertEqual(len(calls), 1)
        row = literary.read_json(sample.out / "request-ledger.json")[-1]
        record = literary.read_json(next((sample.out / "grades").glob("*.json")))
        self.assertEqual(row["status"], "unknown")
        self.assertEqual(row["billing_state"], "unknown")
        self.assertFalse(row["automatic_retry"])
        self.assertEqual(row["request_audit"]["request_id"], calls[0])
        self.assertEqual(record["status"], "unknown")
        self.assertNotIn("grade", record)
        self.assertNotIn("synthetic transport message", json.dumps(record))

    def test_dispatch_callbacks_keep_each_sample_and_grade_identity(self):
        sample = self.pilot()
        sample.graded()
        paths = sorted((sample.out / "samples").glob("*.json")) + sorted((sample.out / "grades").glob("*.json"))
        before = {p: p.read_bytes() for p in paths}
        self.assertEqual(len(paths), 6)
        for call in sample.calls:
            callback = call["options"]["on_dispatch"]
            request_id = call["options"]["request_id"]
            with self.subTest(request_id=request_id), patch.object(literary.Ledger, "mark_dispatch") as mark, \
                    patch.object(literary, "write_json") as save:
                callback({"request_id": request_id, "dispatched": True})
                stored_path, updated = save.call_args.args
                self.assertEqual(literary.read_json(stored_path)["request_audit"]["request_id"], request_id)
                self.assertEqual(updated["id"], stored_path.stem)
                self.assertEqual(literary.read_json(sample.out / "request-ledger.json")[mark.call_args.args[0]]["request_id"],
                                 stored_path.stem)
        self.assertTrue(all(p.read_bytes() == content for p, content in before.items()))


    def test_shape_message_delta_nested_finish_and_redaction(self):
        secret = "redacted-test-token"
        payload = {"model": "model-" + secret,
                   "choices": [{"message": {"content": "private text", secret: [1, 2]},
                                "delta": {"content": "delta"}, "finish_reason": {"message": "private"}},
                               {"finish_reason": "stop"}, None],
                   "usage": {"total_tokens": 0, "prompt_tokens": True, "completion_tokens": -1},
                   "error": {"message": "private text"}}
        # Read the exact JSON representation consumed by report viewers.
        result = json.loads(json.dumps(diagnostic.event_shape(payload, secret), allow_nan=False))
        self.assertNotIn(secret, json.dumps(result))
        self.assertNotIn("private", json.dumps(result))
        self.assertEqual(result["usage"], {"total_tokens": 0})
        self.assertEqual(result["choices"][0]["message"]["fields"]["content"], {"type": "string", "chars": 12})
        self.assertEqual(result["choices"][0]["delta"]["fields"]["content"]["chars"], 5)
        self.assertEqual(result["choices"][0]["finish_reason"]["type"], "object")
        self.assertEqual(result["choices"][1]["finish_reason"], "stop")
        self.assertEqual(result["choices"][2]["type"], "null")
        self.assertEqual(result["usage_shape"]["type"], "object")
        self.assertEqual(result["error_shape"]["type"], "object")

    def test_shape_malformed_model_does_not_include_response_body(self):
        payload = {"model": {"unexpected": "private manuscript"}, "choices": "text"}
        result = diagnostic.event_shape(payload, "")
        self.assertNotIn("private manuscript", json.dumps(result))
        self.assertEqual(result["choices"], [])

    def diagnostic_run(self, number, status, content_type, payload):
        path = self.room / f"diagnostic-{number}.json"
        response = Mock(status=status)
        response.getheader.return_value = content_type
        data = io.BytesIO(payload)
        response.readline.side_effect = data.readline
        response.read.side_effect = data.read
        transport = Mock()
        transport.getresponse.return_value = response
        argv = ["diagnostic", "--base-url", "http://127.0.0.1:9/v1", "--model", "demo",
                "--output", str(path), "--execute-paid"]
        stream = io.StringIO()
        with patch.object(sys, "argv", argv), patch.dict(os.environ, {"MOYU_AI_API_KEY": "dummy-local-only"}), \
                patch.object(diagnostic.http.client, "HTTPConnection", return_value=transport), \
                patch.object(diagnostic.http.client, "HTTPSConnection", side_effect=AssertionError("no network")), \
                contextlib.redirect_stdout(stream):
            code = diagnostic.main()
            record = literary.read_json(path)
            with self.assertRaises(ValueError):
                diagnostic.main()
        transport.request.assert_called_once()
        self.assertNotIn("dummy-local-only", stream.getvalue() + path.read_text())
        return code, record

    def test_diagnostic_good_stream_and_zero_usage(self):
        payload = b'data: {"choices":[{"delta":{"content":"synthetic"}}],"usage":{"total_tokens":0}}\n\ndata: [DONE]\n\n'
        code, report = self.diagnostic_run(1, 200, "Text/Event-Stream ; charset=utf-8", payload)
        self.assertEqual(code, 0)
        self.assertTrue(report["done_received"])
        self.assertEqual(report["status"], "observed")
        self.assertEqual(report["billing_state"], "usage_reported")
        self.assertNotIn("synthetic", json.dumps(report))

    def test_diagnostic_bad_responses_fail_without_second_request(self):
        cases = [
            (429, "application/json", b'{}', "http_error"),
            (200, "application/json", b'{"error":{"message":"private"}}', "provider_error"),
            (200, "application/json", b'not json', "invalid_json"),
            (200, "text/event-stream", b'data: {"choices":[]}\n\n', "stream_incomplete"),
            (200, "text/event-stream", b'data: [DONE]\n\n', "empty_response"),
            (200, "application/json", b'x' * 1_000_001, "size_limit"),
        ]
        for i, (status, content, payload, wanted) in enumerate(cases):
            with self.subTest(wanted=wanted):
                code, report = self.diagnostic_run(i, status, content, payload)
                self.assertEqual((code, report["status"]), (1, wanted))
                self.assertEqual(report["billing_state"], "unknown")
                self.assertNotIn("private", json.dumps(report))

    def test_diagnostic_partial_or_invalid_usage_is_unknown(self):
        for i, usage in enumerate(({"prompt_tokens": 2}, {"total_tokens": -3}, {"total_tokens": True},
                                   {"total_tokens": 4, "prompt_tokens": 5})):
            with self.subTest(usage=usage):
                payload = json.dumps({"choices": [], "usage": usage}).encode()
                code, report = self.diagnostic_run(i, 200, "application/json", payload)
                self.assertEqual(code, 0)
                self.assertEqual(report["billing_state"], "unknown")

    def test_diagnostic_racing_output_stops_before_network(self):
        path = self.room / "reserved-by-another.json"
        prepare = diagnostic.prepare_chat_request

        def another_writer(*args, **kwargs):
            prepared = prepare(*args, **kwargs)
            path.write_text("already reserved", encoding="utf-8")
            return prepared

        argv = ["diagnostic", "--base-url", "http://127.0.0.1:9/v1", "--model", "demo",
                "--output", str(path), "--execute-paid"]
        with patch.object(sys, "argv", argv), patch.dict(os.environ, {"MOYU_AI_API_KEY": "dummy-local-only"}), \
                patch.object(diagnostic, "prepare_chat_request", side_effect=another_writer), \
                patch.object(diagnostic.http.client, "HTTPConnection", side_effect=AssertionError("no network")), \
                patch.object(diagnostic.http.client, "HTTPSConnection", side_effect=AssertionError("no network")), \
                self.assertRaisesRegex(ValueError, "诊断记录已存在"):
            diagnostic.main()
        self.assertEqual(path.read_text(), "already reserved")

    def test_diagnostic_no_explicit_flag_stops_before_configuration(self):
        path = self.room / "never.json"
        with patch.object(sys, "argv", ["diagnostic", "--output", str(path)]), \
                patch.object(diagnostic.getpass, "getpass", side_effect=AssertionError("no credential")), \
                patch.object(diagnostic, "prepare_chat_request", side_effect=AssertionError("no request")), \
                self.assertRaisesRegex(ValueError, "授权"):
            diagnostic.main()
        self.assertFalse(path.exists())

    def test_knowledge_uses_fixed_branch_if_claim_scope_does_not_repeat_it(self):
        fixture = self.knowledge()
        fixture["gold"]["knowledge_scope"].pop("active_branch")
        self.assertTrue(runner.evaluate_fixture(fixture)["passed"])
        fixture["gold"]["knowledge_scope"]["claims"][0]["branches"] = ["wrong"]
        self.assertFalse(runner.evaluate_fixture(fixture)["passed"])

    def test_ledger_can_reopen_frozen_source_without_repeated_directory(self):
        root = self.history()
        snapshot = literary.capture_historical_budget(self.out, [root])
        plan = literary.default_plan()
        plan["historical_budget"] = snapshot
        ledger = literary.Ledger(self.out, plan, historical_budget=snapshot)
        self.assertEqual(ledger.verify_historical_budget(), snapshot)
        self.assertFalse(ledger.path.exists())
        with self.assertRaises(ValueError):
            literary.Ledger(self.out, plan, historical_budget={**snapshot, "request_cap": 10}, history_dirs=[root])

    def test_judge_error_after_dispatch_retains_original_request_id(self):
        sample = self.pilot()
        captured = []

        def fail(*args, **kwargs):
            result = sample.response(*args, **kwargs)
            captured.append(result["request_audit"]["request_id"])
            raise ValueError("synthetic after dispatch")
        with patch.object(literary, "provider_config", side_effect=sample.config_for), \
                patch.object(literary, "call_chat_completion", side_effect=fail), self.assertRaises(ValueError):
            literary.judge(sample.plan, sample.out, ["judge-1", "judge-2"])
        self.assertEqual(len(captured), 1)
        row = literary.read_json(sample.out / "request-ledger.json")[-1]
        self.assertEqual(row["request_audit"]["request_id"], captured[0])
        self.assertIs(row["request_audit"]["dispatched"], True)
        self.assertEqual(row["status"], "unknown")
        self.assertEqual(row["billing_state"], "unknown")
        self.assertFalse(row["automatic_retry"])



if __name__ == "__main__":
    unittest.main(verbosity=2)
