#!/usr/bin/env python3
"""Replay the fixed legacy simulation. Reproducibility is separate from the 80% target."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from benchmarks.budgeted.capable import DEFAULT_LEGACY  # noqa: E402
from benchmarks.budgeted.run import run_suite  # noqa: E402


class LegacyLengthBenchmark(unittest.TestCase):
    def test_current_engine_reproduces_archived_3000_character_results(self) -> None:
        baseline = json.loads(DEFAULT_LEGACY.read_text(encoding="utf-8"))
        config = baseline["config"]
        self.assertEqual(config["seed"], 20261023)
        self.assertEqual(config["engine_variant"], "v1.2")
        self.assertEqual(config["q1_target_rate"], 0.80)
        self.assertEqual(config["q1_target_characters"], 3000)
        with tempfile.TemporaryDirectory(prefix="moyu-legacy-q1-") as tmp:
            records, _ = run_suite(config["seed"], Path(tmp), config["engine_variant"])

        expected = [r for r in baseline["scenarios"] if r["target_characters"] == 3000]
        actual = [r for r in records if r["target_characters"] == 3000]
        self.assertEqual(len(actual), 9)
        self.assertEqual(len(expected), 9)
        hits = sum(row["first_pass"] for row in actual)
        met = hits / len(actual) >= config["q1_target_rate"]
        print(f"旧版模拟实跑命中 {hits}/{len(actual)}，80% 目标{'已达到' if met else '未达到'}。本检查只验证复现。")
        self.assertEqual(hits, baseline["summary"]["by_target"]["3000"]["first_pass"])
        self.assertIs(met, baseline["q1_target_met"])
        # Equal totals can hide a new failure in one scenario and a gain in another.
        fields = ("id", "tier", "rounds", "characters", "stop_reason", "first_pass")
        for now, old in zip(actual, expected, strict=True):
            with self.subTest(scenario=old["id"]):
                self.assertEqual(now["target_range"], {"minimum": 2700, "maximum": 3300})
                self.assertEqual({k: now[k] for k in fields}, {k: old[k] for k in fields})


if __name__ == "__main__":
    unittest.main()
