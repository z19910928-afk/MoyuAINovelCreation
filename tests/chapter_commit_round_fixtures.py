from __future__ import annotations

from pathlib import Path
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend import server as s


def request(base, method, path, payload=None):
    handler = object.__new__(s.Handler)
    handler.path = path
    handler.headers = {}
    handler.csrf_ok = lambda: True
    handler.read_json = lambda: payload
    handler.send_json = lambda status, result: (status, result)
    code, data = getattr(handler, "do_" + method)()
    return code, data


def main() -> None:
    with TemporaryDirectory() as directory:
        s.DB_PATH = Path(directory) / "chapter_commit_round.sqlite3"
        s.init_db()
        base = None

        state = request(base, "GET", "/api/state")[1]
        chapter = state["chapters"][0]
        assert isinstance(state.get("state_hash"), str) and len(state["state_hash"]) == 64
        blocked_status, blocked = request(base, "POST", f"/api/chapters/{chapter['id']}/commit", {"stage": "prewrite"})
        assert blocked_status == 409 and blocked["status"] == "blocked"
        precommit_status, precommit = request(base, "POST", f"/api/chapters/{chapter['id']}/commit", {"stage": "precommit"})
        assert precommit_status == 409 and precommit["status"] == "blocked"
        patch = {
            "body": "沈砚推开旧门，雨水沿着袖口滴落。\n\n门后的脚步停了一瞬。" * 4,
            "status": "进行中",
            "chapter_goal": "确认门后的声音",
            "scene_plan": "入口、阻力、转折、出口",
            "pov": "沈砚",
            "recap": "回顾",
            "next_brief": "接力",
        }
        assert request(base, "PATCH", f"/api/chapters/{chapter['id']}", patch)[0] == 200
        # 稿件或任务卡真实变化后，旧摘要必须被拒绝。
        stale_source = {
            "revision_id": chapter["revision_id"],
            "version": state["version"],
            "state_hash": state["state_hash"],
        }
        prewrite_key = "prewrite-round-key"
        precommit_key = "precommit-round-key"
        postcommit_key = "postcommit-round-key"
        prewrite_payload = {
            "stage": "prewrite",
            "expected_source": stale_source,
            "idempotency_key": prewrite_key,
        }
        stale_status, _ = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            prewrite_payload,
        )
        assert stale_status == 409
        state = request(base, "GET", "/api/state")[1]
        chapter = state["chapters"][0]
        assert state["version"] > stale_source["version"]
        assert state["state_hash"] != stale_source["state_hash"]

        # 只改 chapter_goal 的同版本操作仍必须刷新摘要，旧摘要不能绕过。
        with s.connect() as conn:
            conn.execute(
                "UPDATE app_chapter_meta SET chapter_goal=? WHERE chapter_id=?",
                ("更改了任务卡", chapter["id"]),
            )
        goal_state = request(base, "GET", "/api/state")[1]
        goal_chapter = goal_state["chapters"][0]
        assert goal_state["version"] == state["version"]
        assert goal_chapter["chapter_goal"] == "更改了任务卡"
        assert goal_state["state_hash"] != state["state_hash"]
        goal_stale_status, _ = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            {
                "stage": "prewrite",
                "expected_source": {
                    "revision_id": chapter["revision_id"],
                    "version": state["version"],
                    "state_hash": state["state_hash"],
                },
                "idempotency_key": prewrite_key,
            },
        )
        assert goal_stale_status == 409

        state = goal_state
        chapter = goal_chapter
        source = {
            "revision_id": chapter["revision_id"],
            "version": state["version"],
            "state_hash": state["state_hash"],
        }
        prewrite_request = {
            "stage": "prewrite",
            "expected_source": source,
            "idempotency_key": prewrite_key,
        }
        prewrite_status, prewrite = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            prewrite_request,
        )
        assert prewrite_status == 201 and prewrite["status"] == "passed"
        assert prewrite["state_hash"] == state["state_hash"]
        assert isinstance(prewrite["state_version"], int) and prewrite["state_version"] > state["version"]

        replay_state, replay_prewrite = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            prewrite_request,
        )
        assert replay_state == 200 and replay_prewrite["status"] == "passed"
        assert replay_prewrite["id"] == prewrite["id"]
        assert replay_prewrite["state_hash"] == prewrite["state_hash"]
        assert replay_prewrite["state_version"] == prewrite["state_version"]
        conflict_state, conflict = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            {
                "stage": "precommit",
                "expected_source": source,
                "idempotency_key": prewrite_key,
            },
        )
        assert conflict_state == 409

        # 后台事件只推进版本，不改投影摘要；带旧版本和正确摘要的后续步骤仍可通过。
        assert request(base, "POST", "/api/events", {"event_type": "ai_run.success", "payload": {}})[0] == 201
        bumped = request(base, "GET", "/api/state")[1]
        assert bumped["version"] > state["version"] and bumped["state_hash"] == state["state_hash"]
        confirm = dict(source)
        precommit_request = {
            "stage": "precommit",
            "expected_source": confirm,
            "complete_on_pass": dict(confirm),
            "idempotency_key": precommit_key,
        }
        precommit_status, precommit_result = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            precommit_request,
        )
        assert precommit_status == 201 and precommit_result["status"] == "passed"
        assert precommit_result["state_hash"] != state["state_hash"]
        assert precommit_result["id"] != prewrite["id"]
        replay_state, replay_precommit = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            precommit_request,
        )
        assert replay_state == 200 and replay_precommit["status"] == "passed"
        assert replay_precommit["id"] == precommit_result["id"]
        assert replay_precommit["state_hash"] == precommit_result["state_hash"]
        assert replay_precommit["state_version"] == precommit_result["state_version"]
        conflict_state, conflict = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            {
                "stage": "postcommit",
                "expected_source": {
                    "revision_id": chapter["revision_id"],
                    "version": precommit_result["state_version"],
                    "state_hash": precommit_result["state_hash"],
                },
                "idempotency_key": precommit_key,
            },
        )
        assert conflict_state == 409
        completed = request(base, "GET", "/api/state")[1]
        assert completed["chapters"][0]["status"] == "完成"
        assert completed["state_hash"] == precommit_result["state_hash"]
        completed_chapter = completed["chapters"][0]
        post_source = {
            "revision_id": completed_chapter["revision_id"],
            "version": completed["version"],
            "state_hash": completed["state_hash"],
        }
        postcommit_request = {
            "stage": "postcommit",
            "expected_source": post_source,
            "idempotency_key": postcommit_key,
        }
        postcommit_status, postcommit = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            postcommit_request,
        )
        assert postcommit_status == 201 and postcommit["status"] == "passed"
        assert postcommit["state_hash"] == completed["state_hash"]
        assert postcommit["id"] not in {prewrite["id"], precommit_result["id"]}
        replay_state, replay_postcommit = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            postcommit_request,
        )
        assert replay_state == 200 and replay_postcommit["status"] == "passed"
        assert replay_postcommit["id"] == postcommit["id"]
        assert replay_postcommit["state_hash"] == postcommit["state_hash"]
        assert replay_postcommit["state_version"] == postcommit["state_version"]
        conflict_state, conflict = request(
            base,
            "POST",
            f"/api/chapters/{chapter['id']}/commit",
            {
                "stage": "prewrite",
                "expected_source": source,
                "idempotency_key": postcommit_key,
            },
        )
        assert conflict_state == 409
        history_status, history = request(base, "GET", f"/api/chapters/{chapter['id']}/commits")
        assert history_status == 200 and len(history["commits"]) == 5
        assert history["commits"][0]["snapshot"]["state_hash"] == postcommit["state_hash"]
        expected_commits = {
            prewrite["id"]: (prewrite_key, prewrite["state_hash"], prewrite["state_version"]),
            precommit_result["id"]: (
                precommit_key,
                precommit_result["state_hash"],
                precommit_result["state_version"],
            ),
            postcommit["id"]: (postcommit_key, postcommit["state_hash"], postcommit["state_version"]),
        }
        snapshots_by_key = {
            item["snapshot"].get("idempotency_key"): item
            for item in history["commits"]
            if item["snapshot"].get("idempotency_key") in {prewrite_key, precommit_key, postcommit_key}
        }
        assert len(snapshots_by_key) == 3
        assert set(snapshots_by_key) == {prewrite_key, precommit_key, postcommit_key}
        actual_commits = {
            item["id"]: (
                item["snapshot"]["idempotency_key"],
                item["snapshot"]["state_hash"],
                item["snapshot"]["state_version"],
            )
            for item in snapshots_by_key.values()
        }
        assert actual_commits == expected_commits


if __name__ == "__main__":
    main()
