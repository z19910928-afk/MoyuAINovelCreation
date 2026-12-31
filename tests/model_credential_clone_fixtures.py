#!/usr/bin/env python3
"""模型继承凭据引用边界回归。仅用临时合成书库与本地替身，不访问网络。"""
from __future__ import annotations

import os
import sqlite3
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend import (
    moyu_agent_settings,
    moyu_model_connections,
    moyu_post_workspace,
    moyu_settings,
    moyu_studio_ext as studio,
)


class _Handler:
    def __init__(self):
        self.responses = []

    def send_json(self, status, payload):
        self.responses.append((status, payload))


class _Workspace:
    def project_headers(self, conn):
        return [
            {"id": row[0], "archived": 0}
            for row in conn.execute("SELECT id FROM project ORDER BY id")
        ]


class _Service:
    PROJECT_ID = "default-project"
    workspace = _Workspace()

    def checked_id(self, value, label):
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{label}无效")
        return value.strip()


class ModelCredentialCloneTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="moyu-credential-clone-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        previous_credentials = os.environ.get("MOYU_CREDENTIALS_DIR")
        previous_base = os.environ.get("MOYU_AI_BASE_URL")
        previous_model = os.environ.get("MOYU_AI_MODEL")
        for name, value in (
            ("MOYU_CREDENTIALS_DIR", previous_credentials),
            ("MOYU_AI_BASE_URL", previous_base),
            ("MOYU_AI_MODEL", previous_model),
        ):
            if value is None:
                self.addCleanup(os.environ.pop, name, None)
            else:
                self.addCleanup(os.environ.__setitem__, name, value)
        os.environ["MOYU_CREDENTIALS_DIR"] = str(self.root / "credentials")
        os.environ["MOYU_AI_BASE_URL"] = ""
        os.environ["MOYU_AI_MODEL"] = ""
        self.conn = sqlite3.connect(self.root / "book.sqlite3")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript(
            "CREATE TABLE project(id TEXT PRIMARY KEY, name TEXT NOT NULL);"
            "CREATE TABLE app_model_settings("
            "project_id TEXT PRIMARY KEY, settings_json TEXT NOT NULL, updated_at TEXT NOT NULL);"
            "CREATE TABLE event_log(project_id TEXT, event_type TEXT);"
        )
        studio._ensure_role_routing_schema(self.conn)
        studio._ensure_editorial_policy_schema(self.conn)
        moyu_agent_settings.install_schema(self.conn)
        self.source = self._new_project(self.conn, "来源书")
        self.target = self._new_project(self.conn, "目标书")

    @staticmethod
    def _new_project(conn, title, pid=None):
        pid = pid or "fixture-" + uuid.uuid4().hex
        conn.execute("INSERT INTO project(id, name) VALUES(?,?)", (pid, title))
        conn.commit()
        return pid

    @staticmethod
    def _write_legacy(
        conn,
        pid,
        *,
        ref=None,
        model="fixture-model",
        base_url="http://127.0.0.1:18080/v1",
        connections=None,
        workflow=False,
        parameters=None,
    ):
        payload = {
            "base_url": base_url,
            "model": model,
            "connection_workflow": workflow,
            "parameters": parameters or {"temperature": 0.5, "max_tokens": 1000},
            "task_parameters": {},
            "styles": {"tone": "", "instructions": ""},
            "daily_limit": 0,
            "_manual_generation_fields": ["parameters"],
            "_credential_ref": ref,
        }
        if connections is not None:
            payload["connections"] = connections
            payload["default_connection_id"] = ""
            payload["task_connections"] = {}
        moyu_settings._write_settings(conn, pid, payload)
        conn.commit()

    @staticmethod
    def _write_workflow(conn, pid, *, connections, legacy_ref=None):
        payload = {
            "base_url": "",
            "model": "",
            "connection_workflow": True,
            "connections": connections,
            "default_connection_id": connections[0]["id"],
            "task_connections": {},
            "parameters": {"temperature": 0.5, "max_tokens": 1000},
            "task_parameters": {},
            "styles": {"tone": "", "instructions": ""},
            "daily_limit": 0,
            "_manual_generation_fields": ["parameters"],
            "_credential_ref": legacy_ref,
        }
        moyu_settings._write_settings(conn, pid, payload)
        conn.commit()

    @staticmethod
    def _connection(conn, pid, *, model="conn-model", key="fixture-conn-key"):
        base_url = "https://conn.invalid/v1"
        reference = moyu_settings._store_key(conn, pid, key)
        options = moyu_settings._connection_options({})
        fingerprint = moyu_model_connections._fingerprint(key)
        signature = moyu_model_connections._signature(base_url, model, fingerprint, options)
        probe = {
            "success": True,
            "protocol_complete": True,
            "response_valid": True,
            "identity_status": "unreported",
            "model_identity_match": None,
            "returned_model": None,
            "reasoning_consistent": True,
            "configuration_stale": False,
        }
        return {
            "id": "connection_" + model,
            "name": model,
            "base_url": base_url,
            "model": model,
            "_credential_ref": reference,
            "_verified_signature": signature,
            "last_probe": probe,
            **options,
            "revision": 1,
        }

    @staticmethod
    def _missing_ref(conn, pid):
        return moyu_settings._project_prefix(conn, pid) + "-" + "0" * 32

    @staticmethod
    def _clone(conn, source, target, **kwargs):
        return studio._clone_model_settings_between_projects(
            conn, source, target, moyu_settings, moyu_model_connections, moyu_agent_settings, **kwargs,
        )

    @staticmethod
    def _sync(conn, target, data):
        handler = _Handler()
        request = studio.StudioPostRequest(
            handler=handler,
            service=_Service(),
            conn=conn,
            pid=target,
            bid="fixture-branch",
            parsed=SimpleNamespace(),
            data=data,
        )
        moyu_post_workspace.model_connections_sync_to_project(request)
        return handler.responses[-1]

    def _credential_files(self):
        directory = self.root / "credentials"
        return {path.name for path in directory.glob("*.json")}

    def test_missing_ref_is_not_configured_and_clone_leaves_target_empty(self):
        with self.conn as conn:
            self._write_legacy(conn, self.source, ref=self._missing_ref(conn, self.source))
            info = studio._saved_project_model_info(conn, self.source, moyu_settings)
            error = None
            try:
                self._clone(conn, self.source, self.target)
            except ValueError as exc:
                error = exc
            target = moyu_settings._saved(conn, self.target)
            public = moyu_settings.public_settings(conn, self.target)
            self.assertFalse(
                info["configured"],
                f"source_configured={info['configured']} "
                f"target_configured={public['configured']} "
                f"target_ref={target.get('_credential_ref') if target else 'no-settings'}",
            )
            self.assertIsInstance(error, ValueError)
            self.assertIsNone(target)

    def test_foreign_ref_is_rejected_and_other_book_key_is_not_copied(self):
        with self.conn as conn:
            other = self._new_project(conn, "其他书")
            other_ref = moyu_settings._store_key(conn, other, "fixture-other-key")
            self._write_legacy(conn, self.source, ref=other_ref)
            info = studio._saved_project_model_info(conn, self.source, moyu_settings)
            with self.assertRaises(ValueError):
                self._clone(conn, self.source, self.target)
            self.assertFalse(info["configured"])
            self.assertIsNone(moyu_settings._saved(conn, self.target))
            self.assertEqual(
                moyu_settings._read_project_key(conn, other, other_ref)[0],
                "fixture-other-key",
            )

    def test_sync_endpoint_refuses_explicit_broken_source_without_writing_target(self):
        with self.conn as conn:
            self._write_legacy(conn, self.source, ref=self._missing_ref(conn, self.source))
            with self.assertRaises(ValueError):
                self._sync(conn, self.target, {
                    "source_project_id": self.source,
                    "target_project_id": self.target,
                })
            self.assertIsNone(moyu_settings._saved(conn, self.target))

    def test_auto_sync_does_not_turn_broken_source_into_keyless_target(self):
        with self.conn as conn:
            self._write_legacy(conn, self.source, ref=self._missing_ref(conn, self.source))
            status, payload = self._sync(conn, self.target, {})
            self.assertEqual(status, 200)
            self.assertFalse(payload.get("synced"))
            self.assertEqual(payload.get("source_project_id"), "")
            self.assertIsNone(moyu_settings._saved(conn, self.target))

    def test_keyless_and_valid_refs_clone_normally(self):
        with self.conn as conn:
            keyless_target = self._new_project(conn, "免密目标")
            self._write_legacy(conn, self.source)
            self.assertTrue(studio._saved_project_model_info(conn, self.source, moyu_settings)["configured"])
            self._clone(conn, self.source, keyless_target)
            keyless_saved = moyu_settings._saved(conn, keyless_target)
            self.assertIsNotNone(keyless_saved)
            self.assertFalse(keyless_saved.get("_credential_ref"))
            self.assertTrue(moyu_settings.public_settings(conn, keyless_target)["configured"])

            valid_source = self._new_project(conn, "有效引用来源")
            valid_target = self._new_project(conn, "有效引用目标")
            valid_ref = moyu_settings._store_key(conn, valid_source, "fixture-valid-key")
            self._write_legacy(conn, valid_source, ref=valid_ref)
            self._clone(conn, valid_source, valid_target)
            copied = moyu_settings._saved(conn, valid_target)
            self.assertIsNotNone(copied)
            copied_ref = copied.get("_credential_ref")
            self.assertIsInstance(copied_ref, str)
            self.assertNotEqual(copied_ref, valid_ref)
            self.assertTrue(copied_ref.startswith(moyu_settings._project_prefix(conn, valid_target) + "-"))
            self.assertEqual(
                moyu_settings._read_project_key(conn, valid_target, copied_ref)[0],
                "fixture-valid-key",
            )
            self.assertTrue(moyu_settings.public_settings(conn, valid_target)["configured"])

    def test_remote_keyless_legacy_clones_normally(self):
        with self.conn as conn:
            self._write_legacy(
                conn, self.source, ref=None,
                base_url="https://keyless.invalid/v1", model="keyless-model",
            )
            self._clone(conn, self.source, self.target)
            public = moyu_settings.public_settings(conn, self.target)
            self.assertTrue(public["configured"])
            self.assertEqual(public["model"], "keyless-model")
            self.assertFalse(public["api_key_configured"])
            self.assertFalse(public["connection_workflow"])

    def test_legacy_active_with_invalid_saved_connection_is_not_misrejected(self):
        with self.conn as conn:
            invalid = self._connection(conn, self.source)
            invalid["_credential_ref"] = self._missing_ref(conn, self.source)
            self._write_legacy(conn, self.source, connections=[invalid])
            self._clone(conn, self.source, self.target)
            public = moyu_settings.public_settings(conn, self.target)
            self.assertTrue(public["configured"])
            self.assertEqual(public["model"], "fixture-model")
            self.assertFalse(public["connection_workflow"])

    def test_legacy_active_keeps_model_and_does_not_promote_saved_connection(self):
        with self.conn as conn:
            connection = self._connection(conn, self.source)
            self._write_legacy(conn, self.source, connections=[connection])
            self._clone(conn, self.source, self.target)
            public = moyu_settings.public_settings(conn, self.target)
            saved = moyu_settings._saved(conn, self.target)
            info = studio._saved_project_model_info(conn, self.target, moyu_settings)
            self.assertTrue(public["configured"])
            self.assertEqual(public["model"], "fixture-model")
            self.assertFalse(public["connection_workflow"])
            self.assertEqual(saved.get("default_connection_id"), "")
            self.assertEqual([item["id"] for item in saved.get("connections", [])], [connection["id"]])
            self.assertTrue(info["configured"])
            self.assertEqual(info["default_model"], "fixture-model")

    def test_legacy_broken_with_valid_saved_connection_is_not_configured(self):
        with self.conn as conn:
            self._write_legacy(
                conn, self.source,
                ref=self._missing_ref(conn, self.source),
                connections=[self._connection(conn, self.source)],
            )
            info = studio._saved_project_model_info(conn, self.source, moyu_settings)
            self.assertFalse(info["configured"])
            self.assertEqual(info["verified_count"], 0)

    def test_purge_transfer_does_not_turn_broken_legacy_into_keyless_target(self):
        with self.conn as conn:
            other = self._new_project(conn, "其他书")
            foreign_ref = moyu_settings._store_key(conn, other, "fixture-other-key")
            for kind, ref in (("missing", None), ("foreign", foreign_ref)):
                with self.subTest(kind=kind):
                    source = self._new_project(conn, "来源" + kind)
                    target = self._new_project(conn, "目标" + kind)
                    reference = ref
                    if kind == "missing":
                        reference = self._missing_ref(conn, source)
                    self._write_legacy(
                        conn, source, ref=reference,
                        connections=[self._connection(conn, source)],
                    )
                    created = set()
                    studio._retain_model_library(
                        conn, source, target, False,
                        moyu_settings, moyu_model_connections, moyu_agent_settings, created,
                    )
                    public = moyu_settings.public_settings(conn, target)
                    self.assertFalse(public["configured"])
                    self.assertFalse(public["connection_workflow"])
                    self.assertEqual(len(public["connections"]), 1)

    def test_workflow_source_ignores_stale_legacy_ref(self):
        with self.conn as conn:
            other = self._new_project(conn, "其他书")
            foreign_ref = moyu_settings._store_key(conn, other, "fixture-other-key")
            for kind in ("missing", "foreign", "unreadable"):
                with self.subTest(kind=kind):
                    source = self._new_project(conn, "来源" + kind)
                    target = self._new_project(conn, "目标" + kind)
                    if kind == "missing":
                        reference = self._missing_ref(conn, source)
                    elif kind == "foreign":
                        reference = foreign_ref
                    else:
                        reference = moyu_settings._store_key(conn, source, "fixture-stale-key")
                        stale_path = self.root / "credentials" / (reference + ".json")
                        stale_path.chmod(0o644)
                        self.addCleanup(stale_path.chmod, 0o600)
                    self._write_workflow(
                        conn, source,
                        connections=[self._connection(conn, source)],
                        legacy_ref=reference,
                    )
                    self._clone(conn, source, target)
                    public = moyu_settings.public_settings(conn, target)
                    saved = moyu_settings._saved(conn, target)
                    self.assertTrue(public["configured"])
                    self.assertTrue(public["connection_workflow"])
                    self.assertEqual(public["model"], "conn-model")
                    self.assertIsNone(saved.get("_credential_ref"))

    def test_batch_preflight_blocks_before_any_target_write(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源", "p1-source")
            target_one = self._new_project(conn, "目标一", "p2-target-one")
            target_two = self._new_project(conn, "目标二", "p3-target-two")
            source_ref = moyu_settings._store_key(conn, source, "fixture-legacy-key")
            self._write_legacy(conn, source, ref=source_ref)
            self._write_legacy(
                conn, target_two, ref=None, model="", base_url="",
                parameters={"temperature": 3, "max_tokens": 1000},
            )
            before_files = self._credential_files()
            with self.assertRaisesRegex(ValueError, "设置与该模型不兼容"):
                with conn:
                    self._sync(conn, target_one, {
                        "sync_all": True,
                        "source_project_id": source,
                    })
            self.assertIsNone(moyu_settings._saved(conn, target_one))
            self.assertEqual(self._credential_files(), before_files)

    def test_batch_overwrite_write_failure_leaves_no_new_credential_file(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源", "p1-source")
            target_one = self._new_project(conn, "目标一", "p2-target-one")
            target_two = self._new_project(conn, "目标二", "p3-target-two")
            source_ref = moyu_settings._store_key(conn, source, "fixture-legacy-key")
            self._write_legacy(conn, source, ref=source_ref)
            before_files = self._credential_files()
            real_store_key = moyu_settings._store_key

            def fail_target_two(c, pid, key):
                if pid == target_two:
                    raise OSError("fixture write failure")
                return real_store_key(c, pid, key)

            with patch.object(moyu_settings, "_store_key", side_effect=fail_target_two):
                with self.assertRaises(OSError):
                    with conn:
                        self._sync(conn, target_one, {
                            "sync_all": True,
                            "overwrite": True,
                            "source_project_id": source,
                        })
            self.assertIsNone(moyu_settings._saved(conn, target_one))
            self.assertIsNone(moyu_settings._saved(conn, target_two))
            self.assertEqual(self._credential_files(), before_files)

    def test_track_purge_keys_rolls_back_db_and_new_files(self):
        with self.conn as conn:
            source = self._new_project(conn, "来源")
            target = self._new_project(conn, "目标")
            source_ref = moyu_settings._store_key(conn, source, "fixture-legacy-key")
            self._write_legacy(conn, source, ref=source_ref)
            before_files = self._credential_files()
            with self.assertRaises(RuntimeError):
                with studio._track_purge_keys(conn, target, moyu_settings) as created:
                    self._clone(conn, source, target, created_refs=created)
                    self.assertTrue(created)
                    raise RuntimeError("fixture failure")
            self.assertIsNone(moyu_settings._saved(conn, target))
            self.assertEqual(self._credential_files(), before_files)


if __name__ == "__main__":
    unittest.main(verbosity=2)
