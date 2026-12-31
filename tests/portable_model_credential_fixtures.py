import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import moyu_backups, moyu_provider, moyu_settings


class PortableModelCredentialFixtures(unittest.TestCase):
    def _base(self):
        return {
            "base_url": "https://api.example.invalid/v1",
            "model": "synthetic-model",
            "models": {"continue": "synthetic-model"},
            "parameters": {"temperature": 0.2, "max_tokens": 64},
            "task_parameters": {"continue": {"temperature": 0.1}},
            "daily_limit": 100,
            "styles": {"tone": "neutral"},
        }

    def _export_restore(self, settings):
        exported = json.loads(moyu_backups._portable_model_settings(json.dumps(settings)))
        restored = json.loads(moyu_backups._portable_model_settings(json.dumps(exported), restoring=True))
        return exported, restored

    def _assert_cannot_send(self, config):
        with self.assertRaises(moyu_provider.ProviderError):
            moyu_provider.prepare_chat_request({**config, **(_params := moyu_settings._provider_parameters(config))}, [{"role": "user", "content": "synthetic"}], max_tokens=_params["max_tokens"])

    def _assert_can_send(self, config):
        request = moyu_provider.prepare_chat_request({**config, **(_params := moyu_settings._provider_parameters(config))}, [{"role": "user", "content": "synthetic"}], max_tokens=_params["max_tokens"])
        self.assertIsInstance(request, dict)

    def test_round_trip_old_credential_reference_clears_base_url(self):
        settings = self._base()
        settings["_credential_ref"] = "synthetic-credential-ref"
        exported, restored = self._export_restore(settings)
        self.assertEqual(exported["base_url"], "")
        self.assertEqual(restored["base_url"], "")
        self.assertEqual(restored["model"], "synthetic-model")
        self.assertEqual(restored["models"], {"continue": "synthetic-model"})
        self.assertEqual(restored["parameters"]["temperature"], 0.2)
        self.assertEqual(restored["task_parameters"], {"continue": {"temperature": 0.1}})
        self.assertEqual(restored["daily_limit"], 100)
        self.assertEqual(restored["styles"], {"tone": "neutral"})
        self.assertIsNone(restored["_credential_ref"])
        self.assertNotIn("synthetic-credential-ref", json.dumps(restored))
        self._assert_cannot_send(restored)

    def test_direct_restore_old_reference_and_inline_credentials(self):
        for key in ("_credential_ref", "api_key", "token", "authorization"):
            with self.subTest(key=key):
                settings = self._base()
                settings[key] = "synthetic-private-value"
                restored = json.loads(
                    moyu_backups._portable_model_settings(json.dumps(settings), restoring=True)
                )
                self.assertEqual(restored["base_url"], "")
                self.assertEqual(restored["model"], "synthetic-model")
                self.assertEqual(restored["parameters"]["max_tokens"], 64)
                self.assertEqual(restored["daily_limit"], 100)
                self.assertNotIn("synthetic-private-value", json.dumps(restored))
                self._assert_cannot_send(restored)

    def test_credential_with_unrelated_truthy_fields_still_clears_base_url(self):
        settings = self._base()
        settings["connection"] = True
        settings["workflow"] = True
        settings["_credential_ref"] = "synthetic-credential-ref"
        restored = json.loads(
            moyu_backups._portable_model_settings(json.dumps(settings), restoring=True)
        )
        self.assertEqual(restored["base_url"], "")
        self.assertEqual(restored["model"], "synthetic-model")
        self.assertNotIn("synthetic-credential-ref", json.dumps(restored))
        self._assert_cannot_send(restored)

    def test_local_and_remote_passwordless_configs_are_unchanged(self):
        for base_url in ("http://127.0.0.1:11434/v1", "https://api.example.invalid/v1"):
            with self.subTest(base_url=base_url):
                settings = self._base()
                settings["base_url"] = base_url
                exported, restored = self._export_restore(settings)
                self.assertEqual(exported["base_url"], base_url)
                self.assertEqual(restored["base_url"], base_url)
                self.assertEqual(restored["model"], "synthetic-model")
                self.assertEqual(restored["daily_limit"], 100)
                self._assert_can_send(restored)

    def test_empty_reference_is_treated_as_passwordless(self):
        for empty in (None, ""):
            with self.subTest(empty=empty):
                settings = self._base()
                settings["_credential_ref"] = empty
                restored = json.loads(
                    moyu_backups._portable_model_settings(json.dumps(settings), restoring=True)
                )
                self.assertEqual(restored["base_url"], "https://api.example.invalid/v1")
                self.assertIsNone(restored["_credential_ref"])
                self._assert_can_send(restored)

    def test_whitespace_reference_is_treated_as_passwordless(self):
        settings = self._base()
        settings["_credential_ref"] = "   \t\n"
        restored = json.loads(
            moyu_backups._portable_model_settings(json.dumps(settings), restoring=True)
        )
        self.assertEqual(restored["base_url"], "https://api.example.invalid/v1")
        self._assert_can_send(restored)

    def test_connection_workflow_keeps_existing_behavior(self):
        settings = self._base()
        settings["connection_workflow"] = True
        settings["_credential_ref"] = "synthetic-credential-ref"
        restored = json.loads(
            moyu_backups._portable_model_settings(json.dumps(settings), restoring=True)
        )
        self.assertEqual(restored["base_url"], "")
        self.assertEqual(restored["model"], "")
        self.assertEqual(restored["models"], {})
        self.assertIsNone(restored["_credential_ref"])
        self.assertNotIn("synthetic-credential-ref", json.dumps(restored))
        self._assert_cannot_send(restored)


if __name__ == "__main__":
    unittest.main()
