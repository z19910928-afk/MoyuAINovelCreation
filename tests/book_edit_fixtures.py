"""Real HTTP and SQLite tests for whole-book edits, isolated from author data."""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
from urllib import error, request
import zipfile


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.dont_write_bytecode = True
EDIT = "studio/replace-across-book"
EXPORTS = ["studio/export/docx", "studio/export/txt-zip"]


def run(directory: Path):
    for key in list(os.environ):
        if key.startswith("MOYU_"):
            del os.environ[key]
    os.environ.update(HOME=str(directory), MOYU_DB=str(directory / "test.sqlite3"),
                      MOYU_CREDENTIALS_DIR=str(directory / "keys"),
                      MOYU_BACKUP_DIR=str(directory / "backups"), MOYU_AUTO_BACKUP="0")
    from backend import server, moyu_studio_ext
    assert server.DB_PATH == directory / "test.sqlite3"
    moyu_studio_ext.install(server)
    server.init_db()

    class Quiet(server.Handler):
        def log_message(self, *args):
            pass

    http = server.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    thread = threading.Thread(target=http.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{http.server_port}/api/"

    def call(path, data=None, method=None, expected=(200, 201)):
        body = None if data is None else json.dumps(data, ensure_ascii=False).encode()
        req = request.Request(base + path, data=body, method=method, headers={"Content-Type": "application/json"})
        try:
            with request.build_opener(request.ProxyHandler({})).open(req, timeout=10) as response:
                status, result = response.status, json.load(response)
        except error.HTTPError as exc:
            with exc:
                status, result = exc.code, json.load(exc)
        assert status in expected, (path, status, str(result)[:200])
        return result

    def snapshot():
        state = call("state")
        with closing(sqlite3.connect(server.DB_PATH)) as db:
            counts = [db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]
                      for table in ("document_revision", "event_log", "deletion_event")]
        return state, counts

    def rejected(path, payload, status=409):
        before = snapshot()
        result = call(path, payload, expected=(status,))
        assert result.get("error") and "data_base64" not in result and "state" not in result
        assert snapshot() == before
        return result["error"]

    options = {"find": "云", "replace": "雪", "include_titles": True}

    def preview(**overrides):
        params = {**options, **overrides}
        scan = call(EDIT, {**params, "preview_only": True})
        assert scan["preview_only"] and not scan["updated_chapters"]
        assert scan["preview_token"]["chapter_ids"] == [m["chapter_id"] for m in scan["matches"]]
        return {**params, "preview_only": False, "preview_token": scan["preview_token"]}

    try:
        original = call("state")
        original["chapters"][0].update(title="第一章 云", body="云起南山。")
        original["chapters"].extend([
            dict(id="second", title="第二章", body="云散天明。", status="草稿"),
            dict(id="third", title="第三章", body="晴空。", status="草稿"),
        ])
        first = call("state", {**original, "expected_head": original["head_revision"]}, "PUT")
        cid = first["chapters"][0]["id"]
        ids = [cid, "second"]
        card = call("records", {"type": "人物", "name": "云", "description": "合成设定",
                                 "private": True, "aliases": [f"旧称{i}" for i in range(20)]})
        card_url = "records/" + card["id"]
        params = preview()
        for change in ({"find": "山"}, {"replace": "风"}, {"include_titles": False},
                       {"record_id": card["id"]}, {"preview_token": None}, {"chapter_ids": [cid, "third"]},
                       {"preview_token": {**params["preview_token"], "chapter_ids": [cid]}}):
            rejected(EDIT, {**params, **change})
        rejected(EDIT, {**options, "preview_only": False})
        rejected(EDIT, {**preview(chapter_ids=[cid]), "chapter_ids": ids})
        for invalid in (None, [], [cid, cid], [cid, None], [cid, ""]):
            rejected(EDIT, {**params, "chapter_ids": invalid}, 400)
            for route in EXPORTS:
                rejected(route, {"chapter_ids": invalid}, 400)
        print("确认必须带有效预览。改词、改选项、换卡、扩选、篡改和异常清单均拒绝，书稿与历史不变")

        call("chapters/" + cid, {"body": "云起南山。又写一朵云。"}, "PATCH")
        rejected(EDIT, params)
        params = preview()
        call("chapters/" + cid, {"body": "云起北山。又写一朵云。"}, "PATCH")
        rejected(EDIT, params)
        params = preview()
        call("chapters/" + cid, {"title": "云与山"}, "PATCH")
        rejected(EDIT, params)
        print("新增匹配、匹配数不变的正文改动、标题单改均使旧预览失效")

        params = preview(record_id=card["id"])
        message = rejected(EDIT, params, 400)
        assert "20" in message
        call(card_url, {"aliases": ["小云", "雪"]}, "PATCH")
        rejected(EDIT, params)
        params = preview(record_id=card["id"])
        call(card_url, {"description": "另一个窗口更新的描述"}, "PATCH")
        rejected(EDIT, params)
        params = preview(record_id=card["id"])
        call(card_url, {"reason": "模拟归档"}, "DELETE")
        rejected(EDIT, params)
        call(card_url + "/restore", {})
        print("第 21 个别名、别名或描述变化、卡片已归档均拒绝，正文和历史未改")

        call("chapters/second", {"title": "云" * 260}, "PATCH")
        message = rejected(EDIT, preview(record_id=card["id"], replace="白雪"), 400)
        assert "500" in message
        call("chapters/second", {"title": "第二章"}, "PATCH")
        print("先写卡和第一章，再触发第二章标题超限，卡片、正文、修订和事件均回滚")

        params = preview(record_id=card["id"])
        saved = call(EDIT, {**params, "chapter_ids": [cid]})
        assert saved["updated_chapters"] == 1 and saved["total_replacements"] == 3
        state = call("state")
        assert state == saved["state"]
        ch1, ch2, ch3 = state["chapters"]
        assert ch1["title"] == "雪与山" and ch1["body"] == "雪起北山。又写一朵雪。"
        assert ch2["body"] == "云散天明。" and ch3["body"] == "晴空。"
        renamed = next(r for r in state["records"] if r["id"] == card["id"])
        assert renamed["name"] == "雪" and renamed["aliases"] == ["小云", "云"]
        assert renamed["description"] == "另一个窗口更新的描述" and renamed["private"] is True
        rejected(EDIT, params)
        print("联动改名只改已勾选的第一章 3 处，旧名进别名，描述及可见范围保留，重复确认拒绝")

        params = preview(find="雪", replace="白雪", include_titles=False)
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(lambda _: call(EDIT, params, expected=(200, 409)), range(2)))
        assert sum("error" in result for result in outcomes) == 1
        updated = call("state")["chapters"][0]
        assert updated["body"] == "白雪起北山。又写一朵白雪。" and updated["title"] == "雪与山"
        print("同一预览同时确认两次，仅一次成功，标题未勾选时保持原样")

        for route in EXPORTS:
            doc = call(route, {"chapter_ids": ["second", cid]})
            assert doc["chapter_count"] == 2 and doc["chapter_ids"] == ids
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(doc["data_base64"]))) as archive:
                if route.endswith("/docx"):
                    text = archive.read("word/document.xml").decode()
                else:
                    assert len(archive.namelist()) == 3
                    text = "".join(archive.read(name).decode() for name in archive.namelist())
                assert "白雪起北山" in text and "云散天明" in text and "晴空" not in text

        params = preview(find="。", replace="！", chapter_ids=ids)
        call("chapters/second", {"reason": "模拟另一窗口删除"}, "DELETE")
        for selection in (ids, ["second"]):
            for route in EXPORTS:
                assert "章节" in rejected(route, {"chapter_ids": selection})
            rejected(EDIT, {**options, "chapter_ids": selection})
            rejected(EDIT, {**params, "chapter_ids": selection})
        print("已解包核对 Word 和分章 ZIP。部分缺章、全部缺章时，两种导出、预览及确认均返回 409")

        params = preview(find="白雪", replace="霜雪", include_titles=False)
        call("chapters/third", {"body": "原本没命中，后来加了白雪。"}, "PATCH")
        rejected(EDIT, {**params, "chapter_ids": [cid, "third"]})
        result = call(EDIT, params)
        assert result["updated_chapters"] == 1
        assert [ch["body"] for ch in call("state")["chapters"]] == [
            "霜雪起北山。又写一朵霜雪。", "原本没命中，后来加了白雪。"]
        print("原未命中的章节后来新增同词，显式扩选被拒绝，默认确认也不会改到该章")
    finally:
        http.shutdown()
        http.server_close()
        thread.join(timeout=3)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="moyu-book-edits-") as folder:
        run(Path(folder))
