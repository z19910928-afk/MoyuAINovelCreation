#!/usr/bin/env python3
"""Exercise release scoring with synthetic samples, including failing CLI runs."""
from __future__ import annotations

import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.evaluation_runner import evaluate_fixture  # noqa: E402


class EvaluationGates(unittest.TestCase):
    def setUp(self) -> None:
        source = ROOT / "tests/fixtures/evaluation_pass.json"
        self.fixture = json.loads(source.read_text(encoding="utf-8"))
        self.assertNotIn("executable", self.fixture)

    def check_cli(self, *args: str, expected: int) -> dict:
        run = subprocess.run(
            [sys.executable, "-B", str(ROOT / "scripts/evaluation_runner.py"), *args],
            capture_output=True, text=True, encoding="utf-8", timeout=30,
        )
        self.assertEqual(run.returncode, expected, run.stderr)
        snapshot = json.loads(run.stdout)
        self.assertIs(snapshot["passed"], expected == 0)
        return snapshot

    def test_fixed_graph_allows_ancestors_in_map_and_list(self) -> None:
        self.assertTrue(evaluate_fixture(self.fixture)["passed"])
        self.fixture["branch_graph"] = [{"id": "alt", "parent_id": "main"}]
        self.assertTrue(evaluate_fixture(self.fixture)["passed"])

    def test_prediction_cannot_expand_or_switch_branches(self) -> None:
        for override in ({}, {"allowed_branches": ["alt", "main", "other"]}, {"requested_branch": "other"}):
            with self.subTest(override=override):
                fixture = copy.deepcopy(self.fixture)
                fixture["predictions"].update(override, facts=[{"branch": "other"}])
                result = evaluate_fixture(fixture)
                self.assertFalse(result["passed"])
                self.assertEqual(result["metric_values"]["branch_leakage"], 1.0)
        self.fixture["predictions"]["requested_branch"] = "other"
        self.assertFalse(evaluate_fixture(self.fixture)["passed"])

    def test_missing_scope_cannot_be_replaced_by_self_reported_metrics(self) -> None:
        del self.fixture["active_branch"]
        self.fixture["predictions"]["metrics"] = {"branch_leakage": 0}
        self.assertFalse(evaluate_fixture(self.fixture)["passed"])
        self.fixture["gold"]["allowed_branches"] = ["alt", "main"]
        self.assertTrue(evaluate_fixture(self.fixture)["passed"])

    def test_custom_limits_may_tighten_but_not_disable_defaults(self) -> None:
        for invalid in ([], {}, {"maximum": 0}, {"max": None}, {"max": 1}, {"min": 1, "max": 0}):
            with self.subTest(invalid=invalid):
                self.fixture["thresholds"] = {"branch_leakage": invalid}
                result = evaluate_fixture(self.fixture)
                self.assertFalse(result["passed"])
                self.assertEqual(result["thresholds"]["branch_leakage"]["rule"], {"max": 0})
        self.fixture["thresholds"] = {"freshness_p95_ms": 7000, "conflict_recall_hard": 1}
        self.assertTrue(evaluate_fixture(self.fixture)["passed"])
        self.fixture["thresholds"] = {"freshness_p95_ms": 100}
        self.assertFalse(evaluate_fixture(self.fixture)["passed"])

    def test_cli_rejects_incomplete_files_and_empty_selection(self) -> None:
        with tempfile.TemporaryDirectory(prefix="moyu-eval-") as folder:
            file = Path(folder) / "set.json"
            report = self.check_cli("--fixtures-dir", folder, expected=1)
            self.assertEqual(report["fixtures"], [])
            self.assertTrue(report["errors"])
            for data in ([self.fixture, None], {"fixtures": [self.fixture, 3]}, {"fixtures": self.fixture}):
                with self.subTest(container=type(data).__name__):
                    file.write_text(json.dumps(data), encoding="utf-8")
                    result = self.check_cli("--fixture", str(file), expected=1)
                    self.assertTrue(result["errors"])
            file.write_text(json.dumps([self.fixture, self.fixture]), encoding="utf-8")
            self.assertEqual(len(self.check_cli("--fixture", str(file), expected=0)["fixtures"]), 2)


if __name__ == "__main__":
    unittest.main()
