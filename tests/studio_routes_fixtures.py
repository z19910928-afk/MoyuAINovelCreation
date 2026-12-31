"""Check the studio write registry, real HTTP dispatch and rollback in a new book."""
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
from unittest.mock import patch
from urllib import error, request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# The two export formats in each group intentionally use the same handler.
CONTRACT = """
partner/prefs partner_prefs
partner/context-preview partner_context_preview
partner/finalize partner_finalize
partner/proposals/batch-apply partner_proposals_batch_apply
partner/proposals/sample/apply partner_proposals_apply
partner/proposals/sample/rollback partner_proposals_rollback
partner/proposals/sample/dismiss partner_proposals_dismiss
partner/tx/sample/rollback partner_tx_rollback
partner/chapters/apply-patches partner_chapters_apply_patches
partner/sessions/sample/rename partner_sessions_rename
outline/volume-guide outline_volume_guide
outline/volume-guide/generate outline_volume_guide_generate
outline/stages/save outline_stages_save
outline/stages/delete outline_stages_delete
outline/stages/generate outline_stages_generate
outline/stage/audit outline_stage_audit
outline/chapter-ext outline_chapter_ext
outline/wizard-import outline_wizard_import
outline/chapter-plan/materialize outline_chapter_plan_materialize
wiki/note wiki_note
wiki/export-obsidian wiki_export_obsidian
wiki/export-vault wiki_export_obsidian
wiki/relation wiki_relation
voice-profile/scan voice_profile_scan
voice-profile voice_profile
chapter-auto-digest chapter_auto_digest
batch-extract-cards batch_extract_cards
world-ledger/commit world_ledger_commit
maintenance/compact-chunks maintenance_compact_chunks
model-capabilities/sync model_capabilities_sync
model-connections/sync-to-project model_connections_sync_to_project
ai-trace/clear ai_trace_clear
conception/save-prompt conception_save_prompt
conception/directions conception_directions
conception/refresh-trends conception_refresh_trends
conception/bible conception_bible
conception/foundation conception_foundation
conception/outline conception_outline
conception/chapters conception_chapters
conception/refine-field conception_refine_field
prompt-workshop/apply-suite prompt_workshop_apply_suite
prompt-workshop/restore-all prompt_workshop_restore_all
prompt-workshop/import prompt_workshop_import
chapters/reorder chapters_reorder
chapters/assign-volume chapters_assign_volume
export/docx export_docx
export/txt-zip export_docx
replace-across-book replace_across_book
role-routing role_routing
editorial-audit editorial_audit
editorial-rewrite editorial_rewrite
projects/sample/profile projects_profile
""".strip()


def check_role_updates(server, post, read_roles):
    """两个窗口各自修改一部分，保留未提交的任务选项，不访问任何模型。"""
    from backend import moyu_model_connections, moyu_settings

    project = server.project_id()
    route = "role-routing"

    def state():
        with closing(server.connect()) as conn:
            return (
                conn.execute("SELECT settings_json,updated_at FROM app_model_settings WHERE project_id=?", (project,)).fetchone()[:],
                conn.execute("SELECT * FROM app_studio_role_routing WHERE project_id=?", (project,)).fetchone()[:],
                conn.execute("SELECT * FROM app_studio_editorial_policy WHERE project_id=?", (project,)).fetchone()[:],
            )

    def rejected(change, code):
        before = state()
        status, reply = post(route, change)
        assert status == code and reply.get("error"), (status, reply)
        assert state() == before, change

    # 角色可继承自其中一项。初始映射故意不同，避免用默认值掩盖覆盖。
    tasks = {"continue": "one", "polish": "two", "outline": "two", "brainstorm": "one", "check": "one"}
    entries = [{"id": name, "model": name, "revision": 4, "base_url": "http://127.0.0.1:1/v1"} for name in ("one", "two")]
    initial = {"connection_workflow": True, "connections": entries, "default_connection_id": "one",
               "task_connections": tasks}
    with closing(server.connect()) as conn, conn:
        moyu_settings._write_settings(conn, project, initial)

    # 只模拟已验证状态。其余请求、版本匹配和事务全部由真实本机服务执行。
    with patch.object(moyu_model_connections, "_verified", return_value=(True, "")):
        a = read_roles()
        b = read_roles()
        assert a["role_routing"]["writer_connection_id"] == "one"
        assert b["role_routing"]["pass_score"] == 80
        status, saved = post(route, {"pass_score": 85, "expected_values": {"pass_score": 80}})
        assert status == 200 and saved["role_routing"]["pass_score"] == 85
        assert saved["task_connections"] == tasks, saved["task_connections"]
        assert {x["id"]: x["revision"] for x in a["connections"]} == {"one": 4, "two": 4}
        before = state()
        assert post(route, {})[0] == 200 and state() == before
        assert post(route, {"pass_score": 85, "expected_values": {"pass_score": 80}})[0] == 200
        rejected({"pass_score": 90, "expected_values": {"pass_score": b["role_routing"]["pass_score"]}}, 409)
        rejected({"ai_audit_enabled": "false"}, 400)
        assert post(route, {"harshness": "savage"})[1]["role_routing"]["harshness"] == "savage"
        for invalid in (None, False, True, 0, "", "  ", [], {}, "unknown"):
            rejected({"harshness": invalid}, 400)
        assert read_roles()["role_routing"]["harshness"] == "savage"
        rejected({"auto_revise_rounds": True}, 400)
        rejected({"pass_score": 90, "expected_values": {"pass_score": True}}, 400)
        rejected({"expected_values": {"pass_score": 85}}, 400)
        rejected({"writer_connection_id": ["one"]}, 400)
        rejected({"writer_connection_id": "two", "expected_connection_revisions": {"two": True}}, 400)
        rejected({"writer_connection_id": "two", "expected_connection_revisions": {"one": 4}}, 400)
        rejected({"writer_connection_id": "two", "expected_connection_revisions": {"two": 3}}, 409)
        rejected({"default_connection_id": "gone", "expected_connection_revisions": {"gone": 4}}, 409)
        status, saved = post(route, {"writer_connection_id": "two", "expected_connection_revisions": {"two": 4},
                                     "expected_values": {"writer_connection_id": "one"}})
        tasks.update({"continue": "two", "polish": "two"})
        assert status == 200 and saved["task_connections"] == tasks
        assert saved["role_routing"]["pass_score"] == 85
        # 另一窗口刚单独更改润色模型。重复提交相同分工不能把它改回去。
        tasks["polish"] = "one"
        with closing(server.connect()) as conn, conn:
            current = moyu_settings._saved(conn, project)
            moyu_settings._write_settings(conn, project, {**current, "task_connections": tasks})
        status, retry = post(route, {"writer_connection_id": "two", "expected_connection_revisions": {"two": 4},
                                     "expected_values": {"writer_connection_id": "one"}})
        assert status == 200 and retry["task_connections"] == tasks
        assert read_roles()["role_routing"]["writer_connection_id"] == "two"
        rejected({"pass_score": 95, "writer_connection_id": "",
                  "expected_values": {"writer_connection_id": "one", "pass_score": 85}}, 409)
        status, saved = post(route, {"writer_connection_id": "", "expected_values": {"writer_connection_id": "two"}})
        tasks.pop("continue")
        tasks.pop("polish")
        assert status == 200 and saved["task_connections"] == tasks
        status, saved = post(route, {"default_connection_id": "two", "expected_connection_revisions": {"two": 4}})
        assert status == 200 and saved["default_connection_id"] == "two" and saved["task_connections"] == tasks
        rejected({"default_connection_id": "", "expected_values": {"default_connection_id": "one"}}, 409)
        status, saved = post(route, {"ai_audit_enabled": False, "auto_revise_rounds": 0})
        assert status == 200 and not saved["role_routing"]["ai_audit_enabled"]
        assert saved["role_routing"]["auto_revise_rounds"] == 0 and saved["task_connections"] == tasks

        actual_public = moyu_settings.public_settings
        calls = []

        def break_reply(connection, pid):
            calls.append(connection.in_transaction)
            result = actual_public(connection, pid)
            if len(calls) == 2:
                result["bad"] = object()
            return result

        with patch.object(moyu_settings, "public_settings", break_reply):
            rejected({"editor_connection_id": "one", "pass_score": 90}, 500)
        assert read_roles()["supports_agent_preconditions"] is True
        # 旧分工卡不得用同名的新连接代替用户刚查看过的版本。
        agent = "agent-settings"
        select = {"mode": "library", "connection_id": "one", "expected_mode": "inherit",
                  "expected_connection_id": "", "expected_connection_revision": 4}
        before = state()
        assert post(agent, {**select, "expected_connection_revision": 3})[0] == 409
        assert post(agent, {**select, "connection_id": "removed"})[0] == 409
        assert post(agent, {**select, "expected_connection_revision": True})[0] == 400
        assert post(agent, {**select, "mode": "independent"})[0] == 400
        assert post(agent, {**select, "unexpected": True})[0] == 400
        status, reply = post(agent, select)
        assert status == 200 and reply["settings"]["mode"] == "library", (status, reply.get("error"))
        assert reply["settings"]["connection_id"] == "one"
        assert post(agent, select)[0] == 200
        assert post(agent, {**select, "connection_id": "two"})[0] == 409
        inherit = {"mode": "inherit", "expected_mode": "library", "expected_connection_id": "one"}
        assert post(agent, {**inherit, "expected_connection_id": "two"})[0] == 409
        assert post(agent, inherit)[1]["settings"]["mode"] == "inherit"
        assert post(agent, inherit)[0] == 200
        assert post(agent, {"mode": "inherit"})[0] == 200
        assert state() == before
        assert calls == [True, True]
        assert read_roles()["role_routing"]["pass_score"] == 85
    print("ok - repeated role saves, strict input and assistant selection conflicts")
    print("ok - partial role saves, stale edits, connection revisions and rollback")



def run(directory):
    for key in list(os.environ):
        if key.startswith("MOYU_"):
            del os.environ[key]
    db = directory / "route-test.sqlite3"
    os.environ.update(HOME=str(directory), MOYU_DB=str(db),
                      MOYU_CREDENTIALS_DIR=str(directory / "keys"), MOYU_AUTO_BACKUP="0")
    from backend import moyu_studio_ext, moyu_studio_posts as routes, server
    moyu_studio_ext.install(server)
    assert server.DB_PATH == db
    server.init_db()
    connection = sqlite3.connect(db)
    connection.execute("CREATE TABLE route_test(value TEXT)")
    connection.close()

    class QuietHandler(server.Handler):
        def log_message(self, *args):
            pass

    listener = server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
    thread = threading.Thread(target=listener.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{listener.server_port}/api/studio/"
    local = request.build_opener(request.ProxyHandler({}))

    def post(path, payload):
        if path == "agent-settings":
            return send(base.removesuffix("studio/"), "agent-chat/settings", payload)
        return send(base, path, payload)

    def send(base, path, payload):
        req = request.Request(base + path, data=json.dumps(payload).encode(),
                              headers={"Content-Type": "application/json"})
        try:
            with local.open(req, timeout=12) as response:
                return response.status, json.load(response)
        except error.HTTPError as exc:
            with exc:
                return exc.code, json.load(exc)

    real_resolve = routes.resolve

    def inspect_dispatch(path):
        # Intercept the chosen action only. Keep the HTTP handler, database,
        # branch selection, response serializer and transaction manager real.
        action = real_resolve(path)
        if action is None:
            return None

        def probe(context):
            assert context.parsed.path == path and context.service is server
            assert context.pid == server.project_id() and context.bid == server.branch_id()
            assert context.handler._transaction_conn is context.conn
            if mode := context.data.get("write"):
                context.conn.execute("INSERT INTO route_test(value) VALUES (?)", (mode,))
                if mode == "raise":
                    raise ValueError("rejected")
                if mode == "error":
                    return context.handler.send_json(409, {"error": "conflict"})
                if mode == "unserializable":
                    return context.handler.send_json(200, {"bad": object()})
            return context.handler.send_json(200, {"action": action.__name__})
        return probe

    try:
        def read_roles():
            with local.open(base + "role-routing", timeout=12) as response:
                return json.load(response)

        with local.open(base.removesuffix("studio/") + "agent-chat/settings", timeout=12) as response:
            assert json.load(response)["supports_agent_preconditions"] is True
        check_role_updates(server, post, read_roles)
        with local.open(base.removesuffix("studio/") + "agent-chat/settings", timeout=12) as response:
            details = json.load(response)
            assert details["settings"]["mode"] == "inherit"
            picks = details["settings"]["available_connections"]
            assert {c["id"]: c["revision"] for c in picks} == {"one": 4, "two": 4}
        with patch.object(routes, "resolve", inspect_dispatch):
            cases = dict(line.split() for line in CONTRACT.splitlines())
            assert len(cases) == len(routes.EXACT) + len(routes.WITH_ID)
            for path, expected in cases.items():
                status, body = post(path + "?test=1", {})
                assert (status, body) == (200, {"action": expected}), (path, status, body)
            print(f"ok - {len(cases)} write routes select the intended action")
            assert post("not-registered", {})[0] == 404
            assert post("wiki/note", [1])[0] == 400
            for mode, expected in [("raise", 400), ("error", 409), ("unserializable", 500), ("ok", 200)]:
                assert post("wiki/note", {"write": mode})[0] == expected, mode
            connection = sqlite3.connect(db)
            try:
                assert connection.execute("SELECT value FROM route_test").fetchall() == [("ok",)]
            finally:
                connection.close()
            print("ok - unknown route, invalid input, exception, error, serialization and commit")
    finally:
        listener.shutdown()
        listener.server_close()
        thread.join(5)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="moyu-studio-routes-") as tmp:
        run(Path(tmp))
