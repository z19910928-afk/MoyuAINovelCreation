#!/usr/bin/env python3
"""跨项目模型迁移补充边界回归。复用既有合成夹具，不改动 14 题。"""
from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend import moyu_settings


def _load_fixtures():
    path = Path(__file__).with_name("model_credential_clone_fixtures.py")
    spec = importlib.util.spec_from_file_location("_model_credential_clone_fixtures", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_FIXTURES = _load_fixtures()


class ModelCredentialCloneBoundaryTests(unittest.TestCase):
    setUp = _FIXTURES.ModelCredentialCloneTests.setUp
    _new_project = staticmethod(_FIXTURES.ModelCredentialCloneTests._new_project)
    _write_legacy = staticmethod(_FIXTURES.ModelCredentialCloneTests._write_legacy)
    _connection = staticmethod(_FIXTURES.ModelCredentialCloneTests._connection)
    _missing_ref = staticmethod(_FIXTURES.ModelCredentialCloneTests._missing_ref)
    _clone = staticmethod(_FIXTURES.ModelCredentialCloneTests._clone)
    _credential_files = _FIXTURES.ModelCredentialCloneTests._credential_files

    def test_default_unselected_workflow_connections_stay_inactive_on_clone(self):
        with self.conn as conn:
            connection = self._connection(conn, self.source)
            self._write_legacy(conn, self.source, workflow=True, connections=[connection])
            self._clone(conn, self.source, self.target)
            saved = moyu_settings._saved(conn, self.target)
            public = moyu_settings.public_settings(conn, self.target)
            self.assertTrue(saved.get("connection_workflow"))
            self.assertEqual(saved.get("default_connection_id"), "")
            self.assertFalse(public["configured"])
            self.assertEqual(public["model"], "")
            self.assertEqual([item["id"] for item in saved.get("connections", [])], [connection["id"]])

    def test_target_invalid_legacy_credential_is_not_overwritten_without_permission(self):
        with self.conn as conn:
            other = self._new_project(conn, "其他书")
            foreign_ref = moyu_settings._store_key(conn, other, "fixture-foreign-key")
            for kind in ("missing", "foreign"):
                with self.subTest(kind=kind):
                    source = self._new_project(conn, "来源" + kind)
                    target = self._new_project(conn, "目标" + kind)
                    source_ref = moyu_settings._store_key(conn, source, "fixture-source-key")
                    self._write_legacy(conn, source, ref=source_ref)
                    reference = (
                        self._missing_ref(conn, target)
                        if kind == "missing" else foreign_ref
                    )
                    self._write_legacy(
                        conn, target, ref=reference,
                        base_url="https://target.invalid/v1", model="target-model",
                    )
                    before = moyu_settings._saved(conn, target)
                    before_files = self._credential_files()
                    result = self._clone(conn, source, target)
                    self.assertTrue(result.get("skipped"))
                    self.assertFalse(result.get("synced"))
                    self.assertEqual(moyu_settings._saved(conn, target), before)
                    self.assertEqual(self._credential_files(), before_files)

    def test_target_invalid_legacy_credential_can_be_overwritten_when_requested(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源")
            target = self._new_project(conn, "目标")
            source_ref = moyu_settings._store_key(conn, source, "fixture-source-key")
            self._write_legacy(conn, source, ref=source_ref)
            self._write_legacy(
                conn, target, ref=self._missing_ref(conn, target),
                base_url="https://target.invalid/v1", model="target-model",
            )
            self._clone(conn, source, target, overwrite=True)
            saved = moyu_settings._saved(conn, target)
            public = moyu_settings.public_settings(conn, target)
            self.assertEqual(saved.get("model"), "fixture-model")
            self.assertNotEqual(saved.get("_credential_ref"), source_ref)
            self.assertTrue(
                saved.get("_credential_ref", "").startswith(
                    moyu_settings._project_prefix(conn, target) + "-"
                )
            )
            self.assertEqual(
                moyu_settings._read_project_key(conn, target, saved.get("_credential_ref"))[0],
                "fixture-source-key",
            )
            self.assertTrue(public["configured"])

    def test_target_saved_verified_connection_is_not_overwritten_without_permission(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源连接保护")
            target = self._new_project(conn, "目标连接保护")
            source_ref = moyu_settings._store_key(conn, source, "fixture-source-key")
            self._write_legacy(conn, source, ref=source_ref)
            target_connection = self._connection(
                conn, target, model="saved-conn-model", key="fixture-saved-conn-key"
            )
            self._write_legacy(
                conn, target, model="", base_url="",
                workflow=False, connections=[target_connection],
            )
            before = moyu_settings._saved(conn, target)
            before_files = self._credential_files()
            result = self._clone(conn, source, target)
            self.assertTrue(result.get("skipped"))
            self.assertFalse(result.get("synced"))
            self.assertNotIn("default_model", result)
            self.assertEqual(moyu_settings._saved(conn, target), before)
            self.assertEqual(self._credential_files(), before_files)
            self.assertEqual(
                moyu_settings._read_project_key(
                    conn, target, target_connection["_credential_ref"]
                )[0],
                "fixture-saved-conn-key",
            )

    def test_target_saved_invalid_connection_is_not_overwritten_without_permission(self):
        with self.conn as conn:
            for workflow in (False, True):
                with self.subTest(workflow=workflow):
                    source = self._new_project(conn, f"来源失效连接{workflow}")
                    target = self._new_project(conn, f"目标失效连接{workflow}")
                    source_ref = moyu_settings._store_key(
                        conn, source, f"fixture-source-key-{workflow}"
                    )
                    self._write_legacy(conn, source, ref=source_ref)
                    broken_connection = dict(self._connection(
                        conn, target,
                        model=f"broken-conn-model-{workflow}",
                        key=f"fixture-broken-conn-key-{workflow}",
                    ))
                    broken_connection["_verified_signature"] = "invalid"
                    broken_connection["last_probe"] = {
                        **broken_connection.get("last_probe", {}),
                        "success": False,
                    }
                    if not workflow:
                        broken_connection["_credential_ref"] = self._missing_ref(conn, target)
                    self._write_legacy(
                        conn, target, model="", base_url="",
                        workflow=workflow, connections=[broken_connection],
                    )
                    before = moyu_settings._saved(conn, target)
                    before_files = self._credential_files()
                    result = self._clone(conn, source, target)
                    self.assertTrue(result.get("skipped"))
                    self.assertFalse(result.get("synced"))
                    self.assertEqual(moyu_settings._saved(conn, target), before)
                    self.assertEqual(self._credential_files(), before_files)

    def test_target_saved_connection_can_be_overwritten_when_explicitly_requested(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源显式覆盖")
            target = self._new_project(conn, "目标显式覆盖")
            source_ref = moyu_settings._store_key(conn, source, "fixture-source-key")
            self._write_legacy(conn, source, ref=source_ref)
            target_connection = self._connection(
                conn, target, model="saved-conn-model", key="fixture-saved-conn-key"
            )
            self._write_legacy(
                conn, target, model="", base_url="",
                workflow=False, connections=[target_connection],
            )
            result = self._clone(conn, source, target, overwrite=True)
            self.assertTrue(result.get("synced"))
            self.assertFalse(result.get("skipped"))
            self.assertEqual(result.get("default_model"), "fixture-model")
            self.assertEqual(result.get("verified_count"), 1)
            saved = moyu_settings._saved(conn, target)
            public = moyu_settings.public_settings(conn, target)
            self.assertEqual(saved.get("model"), "fixture-model")
            self.assertIsNone(saved.get("connections"))
            self.assertNotEqual(saved.get("_credential_ref"), source_ref)
            self.assertEqual(
                moyu_settings._read_project_key(conn, target, saved.get("_credential_ref"))[0],
                "fixture-source-key",
            )
            self.assertTrue(public["configured"])

    def test_empty_target_still_syncs(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源空库")
            target = self._new_project(conn, "目标空库")
            source_ref = moyu_settings._store_key(conn, source, "fixture-source-key")
            self._write_legacy(conn, source, ref=source_ref)
            before = moyu_settings._saved(conn, target)
            self.assertFalse(isinstance(before, dict) and before.get("connections"))
            result = self._clone(conn, source, target)
            self.assertTrue(result.get("synced"))
            self.assertFalse(result.get("skipped"))
            self.assertIn("default_model", result)
            self.assertEqual(result.get("default_model"), "fixture-model")
            saved = moyu_settings._saved(conn, target)
            public = moyu_settings.public_settings(conn, target)
            self.assertEqual(saved.get("model"), "fixture-model")
            self.assertEqual(saved.get("base_url"), "http://127.0.0.1:18080/v1")
            self.assertTrue(public["configured"])

    def test_target_with_only_generation_parameters_and_styles_still_syncs(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源仅生成参数")
            target = self._new_project(conn, "目标仅生成参数")
            source_ref = moyu_settings._store_key(conn, source, "fixture-source-key")
            source_params = {"temperature": 0.2, "max_tokens": 500}
            target_params = {"temperature": 0.9, "max_tokens": 2000}
            target_styles = {"tone": "冷峻克制", "instructions": "保持短句"}
            self._write_legacy(conn, source, ref=source_ref, parameters=source_params)
            self._write_legacy(
                conn, target, model="", base_url="",
                workflow=False, connections=[], parameters=target_params,
            )
            target_saved = dict(moyu_settings._saved(conn, target))
            target_saved["styles"] = dict(target_styles)
            moyu_settings._write_settings(conn, target, target_saved)
            conn.commit()
            before = dict(moyu_settings._saved(conn, target))
            self.assertFalse(before.get("connections"))
            result = self._clone(conn, source, target)
            self.assertTrue(result.get("synced"))
            self.assertFalse(result.get("skipped"))
            self.assertEqual(result.get("default_model"), "fixture-model")
            saved = moyu_settings._saved(conn, target)
            self.assertEqual(saved.get("model"), "fixture-model")
            self.assertEqual(saved.get("parameters"), target_params)
            self.assertNotEqual(saved.get("parameters"), source_params)
            self.assertEqual(saved.get("styles"), target_styles)
            self.assertTrue(moyu_settings.public_settings(conn, target)["configured"])

    def test_source_without_valid_default_clone_keeps_usage_and_reports_no_default(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源无默认")
            target = self._new_project(conn, "目标无默认")
            connection = self._connection(conn, source, model="conn-model")
            self._write_legacy(
                conn, source, workflow=True, connections=[connection],
            )
            source_saved = dict(moyu_settings._saved(conn, source))
            source_saved["task_connections"] = {"continue": connection["id"]}
            moyu_settings._write_settings(conn, source, source_saved)
            conn.commit()
            result = self._clone(conn, source, target)
            self.assertTrue(result.get("synced"))
            self.assertFalse(result.get("skipped"))
            self.assertIn("default_model", result)
            self.assertEqual(result.get("default_model"), "")
            self.assertEqual(result.get("verified_count"), 1)
            saved = moyu_settings._saved(conn, target)
            self.assertTrue(saved.get("connection_workflow"))
            self.assertEqual(saved.get("default_connection_id"), "")
            self.assertEqual(
                [item.get("id") for item in saved.get("connections", [])],
                [connection["id"]],
            )
            self.assertEqual(
                saved.get("task_connections"),
                {"continue": connection["id"]},
            )
            summary = _FIXTURES.studio._saved_project_model_info(
                conn, target, moyu_settings
            )
            self.assertTrue(summary["configured"])
            self.assertFalse(summary["default_verified"])
            self.assertEqual(summary["verified_count"], 1)
            self.assertEqual(summary["default_model"], "")
            self.assertEqual(summary["default_connection_name"], "")
            self.assertEqual(
                [item.get("id") for item in summary["models"]],
                [connection["id"]],
            )
            self.assertFalse(summary["models"][0]["is_default"])
            public = moyu_settings.public_settings(conn, target)
            self.assertNotIn("default_model", public)
            self.assertFalse(public["configured"])
            self.assertEqual(public["model"], "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
