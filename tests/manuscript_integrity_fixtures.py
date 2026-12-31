"""Exercise the real full-book sync path against an isolated database."""
import copy
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
from urllib import request, error

sys.dont_write_bytecode = True
code = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(code))


def run(directory):
    for key in list(os.environ):
        if key.startswith("MOYU_"):
            del os.environ[key]
    os.environ.update(HOME=str(directory), MOYU_DB=str(directory / "test.sqlite3"),
                      MOYU_CREDENTIALS_DIR=str(directory / "keys"),
                      MOYU_BACKUP_DIR=str(directory / "backups"), MOYU_AUTO_BACKUP="0")
    from backend import server, moyu_studio_ext
    moyu_studio_ext.install(server)
    assert server.DB_PATH == directory / "test.sqlite3"
    server.init_db()
    class Quiet(server.Handler):
        def log_message(self, *args):
            pass
    http = server.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    thread = threading.Thread(target=http.serve_forever, daemon=True)
    thread.start()
    local = request.build_opener(request.ProxyHandler({}))
    base = f"http://127.0.0.1:{http.server_port}/api/"

    def call(path, data=None, method=None, allowed=(200, 201)):
        body = None if data is None else json.dumps(data, ensure_ascii=False).encode()
        req = request.Request(base + path, data=body, method=method, headers={"Content-Type": "application/json"})
        try:
            with local.open(req, timeout=10) as r:
                status, result = r.status, json.load(r)
        except error.HTTPError as exc:
            status, result = exc.code, json.load(exc)
        assert status in allowed, (path, status, str(result)[:220])
        return result

    def put(state, allowed=(200,)):
        return call('state', {**state, 'expected_head': state['head_revision']}, 'PUT', allowed)

    def check(case, data):
        print(case, json.dumps(data, ensure_ascii=False, separators=(",", ":")))

    def counts():
        with closing(sqlite3.connect(server.DB_PATH)) as connection:
            return [connection.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]
                    for table in ("document_revision", "event_log", "deletion_event")]

    try:
        original = call('state')
        original['chapters'][0].update(title='第一章', body='云起南山。')
        original['chapters'].append(dict(id='second', title='第二章', body='云散天明。', status='草稿'))
        first = put(original)
        cid = first['chapters'][0]['id']
        for field in server.CHAPTER_META_TEXT_LIMITS:
            original = call("state")
            author_a, author_b = copy.deepcopy(original), copy.deepcopy(original)
            author_a["chapters"][0][field] = "甲已安排主角登山"
            old_counts = counts()
            saved = put(author_a)
            assert saved["version"] == original["version"] + 1
            assert saved["head_revision"] == original["head_revision"]
            assert counts() == [old_counts[0], old_counts[1] + 1, old_counts[2]]
            author_b["chapters"][1]["body"] += "乙写在第二章的句子。"
            assert "error" in put(author_b, (409,))
            assert call("state")["chapters"][0][field] == "甲已安排主角登山"
            assert put(saved)["version"] == saved["version"]
        check("章节计划单项更新，旧窗口拒绝覆盖，原文版本和重复保存稳定", list(server.CHAPTER_META_TEXT_LIMITS))

        package = call("state")
        ids = [cid, "second"]
        moved = call("studio/chapters/reorder", {"chapter_ids": ids[::-1]})
        assert [c["id"] for c in moved["chapters"]] == ids[::-1]
        call("backups", {})
        current = call("state")
        package.update(version=current["version"], head_revision=current["head_revision"])
        recovered = put(package)
        assert [c["id"] for c in recovered["chapters"]] == ids
        assert [c["revision_id"] for c in call("state")["chapters"]] == [c["revision_id"] for c in package["chapters"]]
        old_counts = counts()
        for chapters in ([], [{"title":"缺少编号","body":"不能导入"}], [recovered["chapters"][1]] * 2):
            put({**recovered, "chapters":chapters}, (400,))
            assert counts() == old_counts
        assert not call("studio/recycle-bin")["deleted_chapters"]
        check("恢复章节原序且拒绝空白、无编号、重复编号的整书覆盖", ids)

        compact = copy.deepcopy(recovered)
        compact["shared_body_ids"] = [cid]
        shared = compact["chapters"][0]
        prior = shared.pop("body")
        shared["chapter_goal"] = "改计划，保留本章原文"
        compact["chapters"][1]["body"] += "后章新增。"
        for bad_ids in ([], [cid, cid], [None], ["other"], "bad"):
            put({**compact, "shared_body_ids": bad_ids}, (400,))
        for key, value in (("revision_id", "stale"), ("body","错误替换")):
            item = copy.deepcopy(compact)
            item["chapters"][0][key] = value
            put(item, (400,))
        item = copy.deepcopy(compact)
        item["chapters"][1].pop("body")
        put(item,(400,))
        for key in ("version", "head_revision"):
            item = copy.deepcopy(compact)
            item[key] = None
            put(item,(400,409))
        assert counts() == old_counts
        saved = put(compact)
        assert saved["chapters"][0]["body"] == prior
        assert saved["chapters"][0]["chapter_goal"] == shared["chapter_goal"]
        assert saved["chapters"][1]["body"].endswith("后章新增。")
        assert "error" in put(compact,(409,))
        check("精简请求逐章核对版本，异常清单拒绝且不产生写入", True)
    finally:
        http.shutdown()
        http.server_close()
        thread.join(timeout=3)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix='moyu-review03-') as folder:
        run(Path(folder))
