"""Request-local manuscript identity and project planning primitives."""
from __future__ import annotations

import contextvars
import copy
import hashlib
import json
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any


_Scope = tuple[str, str, str]
_SCOPE: contextvars.ContextVar[_Scope | None] = contextvars.ContextVar("moyu_workspace_scope", default=None)
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")


def current_scope() -> _Scope | None:
    return _SCOPE.get()


@contextmanager
def use_scope(project_id: str, branch_id: str, actor_id: str):
    token = _SCOPE.set((project_id, branch_id, actor_id))
    try:
        yield
    finally:
        _SCOPE.reset(token)


def timestamp():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def identifier(prefix=""):
    return prefix + uuid.uuid4().hex


def validate_id(value, label="id"):
    if not isinstance(value, str) or not SAFE_ID.fullmatch(value):
        raise ValueError(f"invalid {label}")
    return value


def install_schema(conn: sqlite3.Connection):
    configure_connection(conn)
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS app_workspace(
          project_id TEXT PRIMARY KEY REFERENCES project(id),
          archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
          created_at TEXT NOT NULL,updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_blueprint(
          project_id TEXT NOT NULL REFERENCES project(id),
          branch_id TEXT NOT NULL REFERENCES branch(id),
          version INTEGER NOT NULL DEFAULT 0,
          payload_json TEXT NOT NULL DEFAULT '{}',updated_at TEXT NOT NULL,
          PRIMARY KEY(project_id,branch_id)
        );
        CREATE TABLE IF NOT EXISTS app_chapter_structure(
          chapter_id TEXT PRIMARY KEY REFERENCES document_node(id),
          project_id TEXT NOT NULL REFERENCES project(id),
          branch_id TEXT NOT NULL REFERENCES branch(id),
          volume_id TEXT NOT NULL DEFAULT '',plan_id TEXT NOT NULL DEFAULT '',
          scenes_json TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_candidate_application(
          ai_run_id TEXT PRIMARY KEY REFERENCES ai_run(id),
          project_id TEXT NOT NULL REFERENCES project(id),
          branch_id TEXT NOT NULL REFERENCES branch(id),
          chapter_id TEXT NOT NULL REFERENCES document_node(id),
          request_hash TEXT NOT NULL,source_revision_id TEXT NOT NULL,
          result_revision_id TEXT,decision_id TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_model_settings(
          project_id TEXT PRIMARY KEY REFERENCES project(id),
          settings_json TEXT NOT NULL DEFAULT '{}',updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_quota_reservation(
          ai_run_id TEXT PRIMARY KEY REFERENCES ai_run(id),
          project_id TEXT NOT NULL REFERENCES project(id),
          day TEXT NOT NULL,status TEXT NOT NULL,
          created_at TEXT NOT NULL,updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_assistant_request(
          token_hash TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES project(id),
          branch_id TEXT NOT NULL REFERENCES branch(id),
          job_id TEXT NOT NULL REFERENCES app_ai_job(id),
          created_at TEXT NOT NULL
        );
    """)


# Match the editor's Array.from(text.replace(/\s/g, '')). SQL length counts
# layout whitespace and stops at a NUL. Python \s also drops U+0085 and U+001C–1F.
_EDITOR_WHITESPACE = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006"
    "\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)


def _editor_characters(body: str | bytes | None) -> int:
    text = body.decode("utf-8", errors="replace") if isinstance(body, bytes) else body or ""
    # Avoid constructing a copy of a large manuscript without its spacing.
    return len(text) - sum(text.count(mark) for mark in _EDITOR_WHITESPACE if mark in text)


def configure_connection(conn: sqlite3.Connection) -> None:
    """Make the same character counter available to every workspace query."""
    conn.create_function("moyu_editor_chars", 1, _editor_characters, deterministic=True)


def ensure_character_counter(conn: sqlite3.Connection) -> None:
    """Also support borrowed connections opened outside server.connect().

    Replacing an existing SQLite function fails when another cursor is still
    reading. Register it only on connections that do not already have it.
    """
    if not any(row[0] == "moyu_editor_chars" and row[4] == 1 for row in conn.execute("PRAGMA function_list")):
        configure_connection(conn)


def project_headers(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Identity and display metadata only. Never load manuscripts during routing."""
    return [
        dict(row) for row in conn.execute("""
          SELECT p.id,p.name title,COALESCE(m.genre,'') genre,
            COALESCE(w.archived,0) archived,
            COALESCE(w.updated_at,m.updated_at,p.created_at) updated_at,
            (SELECT b.id FROM branch b WHERE b.project_id=p.id
              AND b.status='active' ORDER BY b.rowid LIMIT 1) branch_id
          FROM project p LEFT JOIN app_project_meta m ON m.project_id=p.id
            LEFT JOIN app_workspace w ON w.project_id=p.id
          WHERE NOT EXISTS (
            SELECT 1 FROM event_log e WHERE e.project_id=p.id AND e.event_type='project.purged'
          )
          ORDER BY p.rowid
        """)
    ]


def project_rows(conn: sqlite3.Connection, project: str | None = None) -> list[dict[str, Any]]:
    ensure_character_counter(conn)
    return [
        dict(row) for row in conn.execute("""
          SELECT p.id,p.name title,COALESCE(m.summary,'') summary,
            COALESCE(m.genre,'') genre,COALESCE(m.goal,50000) goal,
            COALESCE(m.book_status,'writing') book_status,
            COALESCE(w.archived,0) archived,
            COALESCE(w.updated_at,m.updated_at,p.created_at) updated_at,
            (SELECT b.id FROM branch b WHERE b.project_id=p.id
              AND b.status='active' ORDER BY b.rowid LIMIT 1) branch_id,
            (SELECT COUNT(*) FROM document_node n WHERE n.project_id=p.id
              AND n.branch_id=(SELECT b.id FROM branch b WHERE b.project_id=p.id
                AND b.status='active' ORDER BY b.rowid LIMIT 1)
              AND n.kind='chapter' AND NOT EXISTS
                (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id=n.id)) chapter_count,
            (SELECT COALESCE(SUM(moyu_editor_chars(r.canonical_text)),0)
              FROM document_node n JOIN document_revision r ON r.id=
                (SELECT rr.id FROM document_revision rr WHERE rr.document_node_id=n.id
                  AND rr.branch_id=n.branch_id
                  ORDER BY rr.rowid DESC LIMIT 1)
              WHERE n.project_id=p.id
                AND n.branch_id=(SELECT b.id FROM branch b WHERE b.project_id=p.id
                  AND b.status='active' ORDER BY b.rowid LIMIT 1)
                AND n.kind='chapter' AND NOT EXISTS
                (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id=n.id)) characters
          FROM project p LEFT JOIN app_project_meta m ON m.project_id=p.id
            LEFT JOIN app_workspace w ON w.project_id=p.id
          WHERE (? IS NULL OR p.id=?) AND NOT EXISTS (
            SELECT 1 FROM event_log e WHERE e.project_id=p.id AND e.event_type='project.purged'
          )
          ORDER BY p.rowid
        """, (project, project))
    ]


def resolve_scope(conn, project, branch=None):
    validate_id(project, "project id")
    if conn.execute(
        "SELECT 1 FROM project p WHERE p.id=? "
        "AND NOT EXISTS (SELECT 1 FROM event_log e WHERE e.project_id=p.id AND e.event_type='project.purged')",
        (project,),
    ).fetchone() is None:
        raise LookupError("project not found")
    if branch:
        validate_id(branch, "branch id")
        row = conn.execute("SELECT id FROM branch WHERE id=? AND project_id=?",
                           (branch, project)).fetchone()
    else:
        row = conn.execute("SELECT id FROM branch WHERE project_id=? AND status='active' ORDER BY rowid LIMIT 1",
                           (project,)).fetchone()
    if row is None:
        raise LookupError("branch not found in this project")
    actor = conn.execute("SELECT id FROM actor WHERE project_id=? AND kind='user' ORDER BY rowid LIMIT 1",
                         (project,)).fetchone()
    return project, row["id"], actor["id"] if actor else "author_" + project


def validate_blueprint(raw: Any):
    if not isinstance(raw, dict):
        raise ValueError("blueprint must be an object")
    result = {}
    limits = {"premise": 10000, "genre": 100, "audience": 1000, "tone": 3000,
              "contract": 20000, "outline": 100000}
    for key, limit in limits.items():
        value = raw.get(key, "")
        if not isinstance(value, str) or len(value) > limit:
            raise ValueError(f"invalid blueprint.{key}")
        result[key] = value
    volumes = raw.get("volumes", [])
    if not isinstance(volumes, list) or len(volumes) > 1000:
        raise ValueError("blueprint.volumes must contain at most 1000 volumes")
    result["volumes"] = []
    seen = set()
    for volume in volumes:
        if not isinstance(volume, dict):
            raise ValueError("volume must be an object")
        item = {"id": volume.get("id") or identifier("vol_"),
                "title": volume.get("title", ""), "summary": volume.get("summary", ""),
                "chapters": []}
        validate_id(item["id"], "volume id")
        if item["id"] in seen:
            raise ValueError("duplicate planning id")
        seen.add(item["id"])
        for key, limit in (("title", 500), ("summary", 20000)):
            if not isinstance(item[key], str) or len(item[key]) > limit:
                raise ValueError("invalid volume " + key)
        chapters = volume.get("chapters", [])
        if not isinstance(chapters, list) or len(chapters) > 10000:
            raise ValueError("invalid planned chapters")
        for chapter in chapters:
            if not isinstance(chapter, dict):
                raise ValueError("planned chapter must be an object")
            planned = {"id": chapter.get("id") or identifier("plan_")}
            validate_id(planned["id"], "plan id")
            if planned["id"] in seen:
                raise ValueError("duplicate planning id")
            seen.add(planned["id"])
            for key, limit in (("title", 500), ("goal", 5000), ("pov", 500), ("hook", 5000)):
                value = chapter.get(key, "")
                if not isinstance(value, str) or len(value) > limit:
                    raise ValueError("invalid planned chapter " + key)
                planned[key] = value
            scenes = chapter.get("scenes", [])
            if not isinstance(scenes, list) or len(scenes) > 200:
                raise ValueError("invalid scene list")
            planned["scenes"] = []
            for scene in scenes:
                if not isinstance(scene, dict):
                    raise ValueError("scene must be an object")
                normalized = {"id": scene.get("id") or identifier("scene_")}
                validate_id(normalized["id"], "scene id")
                if normalized["id"] in seen:
                    raise ValueError("duplicate planning id")
                seen.add(normalized["id"])
                for key, limit in (("title", 500), ("goal", 5000), ("location", 500), ("pov", 500)):
                    value = scene.get(key, "")
                    if not isinstance(value, str) or len(value) > limit:
                        raise ValueError("invalid scene " + key)
                    normalized[key] = value
                planned["scenes"].append(normalized)
            if chapter.get("chapter_id"):
                planned["chapter_id"] = validate_id(chapter["chapter_id"], "chapter id")
            item["chapters"].append(planned)
        result["volumes"].append(item)
    if len(json.dumps(result, ensure_ascii=False)) > 2_000_000:
        raise ValueError("blueprint too large")
    return result


def rolling_insert_position(chapter_volumes: list[str], volume_id: str, later_volumes: set[str]) -> int:
    """顺延前已有的章节数。生成章号、截取上文和落库排序使用同一规则。"""
    if not later_volumes:
        return len(chapter_volumes)
    # 有正文的卷接在该卷最后一章后。空卷插到后续卷之前，保留所有手写章的相对位置。
    position = next((i for i, vid in enumerate(chapter_volumes) if vid in later_volumes), len(chapter_volumes))
    for i, vid in enumerate(chapter_volumes):
        if vid == volume_id:
            position = i + 1
    return position


def blueprint_row(conn, project, branch):
    row = conn.execute("SELECT version,payload_json,updated_at FROM app_blueprint WHERE project_id=? AND branch_id=?",
                       (project, branch)).fetchone()
    return {"blueprint": json.loads(row["payload_json"]) if row else validate_blueprint({}),
            "version": row["version"] if row else 0, "updated_at": row["updated_at"] if row else None}


def public_blueprint(conn, project, branch):
    """读回或写入前检查原规划，补齐旧稿的缺省栏位。读取本身不改记录或依赖摘要。"""
    def children(parent, key, fields):
        rows = parent.get(key, [])
        if not isinstance(rows, list):
            raise ValueError("invalid planning list")
        for child in rows:
            if not isinstance(child, dict) or child.keys() - fields:
                raise ValueError("invalid planning fields")
            # 新建时可以生成编号，但读旧规划时不能让同一项每次都换编号。
            validate_id(child.get("id"), "planning id")
        return rows

    try:
        row = blueprint_row(conn, project, branch)
        plan = row["blueprint"]
        fields = {"premise", "genre", "audience", "tone", "contract", "outline", "volumes"}
        if not isinstance(plan, dict) or plan.keys() - fields:
            raise ValueError("invalid blueprint fields")
        for volume in children(plan, "volumes", {"id", "title", "summary", "chapters"}):
            for chapter in children(volume, "chapters", {"id", "title", "goal", "pov", "hook", "chapter_id", "scenes"}):
                if "chapter_id" in chapter:
                    validate_id(chapter["chapter_id"], "chapter id")
                children(chapter, "scenes", {"id", "title", "goal", "location", "pov"})
        return {**row, "blueprint": validate_blueprint(plan)}
    except (ValueError, TypeError, RecursionError) as exc:
        raise ValueError("书库中的规划格式异常，未改动原记录。请核对规划或备份。") from exc


def blueprint_dependency(conn, project, branch):
    current = blueprint_row(conn, project, branch)
    raw = json.dumps(current["blueprint"], ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return {"version": current["version"], "blueprint_hash": hashlib.sha256(raw.encode("utf-8")).hexdigest()}


def guidance_source(conn, project, branch, chapter_id):
    from .moyu_records import decode_scope

    rows = conn.execute(
        "SELECT n.id,m.chapter_goal,m.scene_plan,m.pov,m.foreshadowing_op,m.hook,m.next_brief,"
        "s.volume_id,s.plan_id,s.scenes_json FROM document_node n "
        "LEFT JOIN app_chapter_meta m ON m.chapter_id=n.id "
        "LEFT JOIN app_chapter_structure s ON s.chapter_id=n.id "
        "WHERE n.project_id=? AND n.branch_id=? AND n.kind='chapter' "
        "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id=n.id) ORDER BY n.ordinal,n.id",
        (project, branch),
    ).fetchall()
    projection = {}
    for index, row in enumerate(rows):
        if row["id"] == chapter_id:
            projection = dict(row)
            projection["previous_handoff"] = (
                {"chapter_id": rows[index - 1]["id"], "text": rows[index - 1]["next_brief"]}
                if index else None
            )
            break
    # Frozen materials depend on live POV identities and knowledge boundaries.
    projection["alias_dependencies"] = []
    for row in conn.execute(
        "SELECT e.id,e.kind,e.canonical_name,e.aliases_json,s.scope_json FROM entity e "
        "LEFT JOIN app_entity_scope s ON s.entity_id=e.id "
        "WHERE e.project_id=? AND e.status<>'archived' ORDER BY e.id", (project,),
    ):
        try:
            aliases = json.loads(row["aliases_json"] or "[]")
        except (TypeError, ValueError):
            aliases = []
        projection["alias_dependencies"].append({
            "id": row["id"], "type": row["kind"], "name": row["canonical_name"],
            "aliases": aliases, "scope": decode_scope(row["scope_json"]),
        })
    raw = json.dumps(projection, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return {**blueprint_dependency(conn, project, branch), "chapter_id": chapter_id,
            "chapter_plan_hash": hashlib.sha256(raw.encode("utf-8")).hexdigest()}


def put_blueprint(conn, project, branch, data):
    current = public_blueprint(conn, project, branch)
    expected = data.get("expected_version")
    if not isinstance(expected, int) or isinstance(expected, bool):
        raise ValueError("expected_version is required")
    if expected != current["version"]:
        raise RuntimeError("blueprint version conflict")
    if "blueprint" not in data:
        raise ValueError("未收到规划内容，本次未保存。")
    payload = validate_blueprint(data["blueprint"])
    serialized = json.dumps(payload, ensure_ascii=False)
    now = timestamp()
    if expected == 0:
        cursor = conn.execute(
            "INSERT OR IGNORE INTO app_blueprint(project_id,branch_id,version,payload_json,updated_at) "
            "VALUES(?,?,1,?,?)",
            (project, branch, serialized, now),
        )
    else:
        cursor = conn.execute(
            "UPDATE app_blueprint SET version=version+1,payload_json=?,updated_at=? "
            "WHERE project_id=? AND branch_id=? AND version=?",
            (serialized, now, project, branch, expected),
        )
    if cursor.rowcount != 1:
        raise RuntimeError("blueprint version conflict")
    return blueprint_row(conn, project, branch)


def _copy_manuscript_ids(items, prefix, name):
    """Numbers are unique within a type. A chapter and a character may share a legacy ID."""
    if not isinstance(items, list) or len(items) > 10_000:
        raise ValueError(f"请核对稿件包中的{name}列表")
    mapping = {}
    for item in items:
        if not isinstance(item, dict):
            raise ValueError(f"请核对稿件包中的{name}格式")
        old = validate_id(item.get("id"), name)
        if old in mapping:
            raise ValueError(f"稿件包中的{name}编号重复")
        item["id"] = mapping[old] = identifier(prefix)
    return mapping


def _copy_manuscript_scope(row, projects, branches, entities):
    # Only identity-bearing fields are links. Never substitute in names, quotes or chapter numbers.
    for key, links in (("project_id", projects), ("branch_id", branches), ("subject_entity_id", entities)):
        if key in row:
            if not isinstance(row[key], str):
                raise ValueError("请核对稿件包中的可见范围")
            row[key] = links.get(row[key], row[key])
    for key in ("branches", "branch_ids", "known_by", "characters", "entities"):
        if key not in row:
            continue
        links = branches if key in {"branches", "branch_ids"} else entities
        if not isinstance(row[key], list) or not all(isinstance(value, str) for value in row[key]):
            raise ValueError("请核对稿件包中的知情人物和版本")
        row[key] = [links.get(value, value) for value in row[key]]


def _check_manuscript_text(row, *keys):
    if any(key in row and not isinstance(row[key], str) for key in keys):
        raise ValueError("稿件包中的文字字段格式不正确")


def _check_manuscript_memory(memory):
    _check_manuscript_text(memory, "name", "type", "note", "source", "source_quote", "epistemic_mode", "key")
    for field in ("valid_start", "valid_end", "source_start", "source_end"):
        value = memory.get(field)
        if value is not None and (isinstance(value, bool) or not isinstance(value, (int, str))):
            raise ValueError("请核对记忆中的时间和引文位置")
    if "private" in memory.get("knowledge_scope", {}) and not isinstance(memory["knowledge_scope"]["private"], bool):
        raise ValueError("记忆的私密范围需要为开关值")


def manuscript_memory_status(value):
    """独立导入与同书替换使用同一份旧稿状态对照。"""
    statuses = {"已确认": "accepted", "待确认": "candidate", "已拒绝": "rejected", "已撤回": "rejected",
                "retracted": "rejected", "已过期": "stale", "待重新定位": "stale", "已替代": "superseded"}
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("记忆状态需要为文字")
    return statuses.get(value, value)


def remap_portable_state(state, new_project, new_branch, title=None):
    """Detach a JSON manuscript from its source before writing an independent book."""
    if not isinstance(state, dict) or not isinstance(state.get("project"), dict):
        raise ValueError("稿件包缺少作品信息")
    result = copy.deepcopy(state)
    project = result["project"]
    _check_manuscript_text(project, "title", "summary", "genre", "book_status")
    if project.get("book_status", "writing") not in {"writing", "complete"}:
        raise ValueError("请核对稿件包中的作品状态")
    projects = {validate_id(project["id"]): new_project} if project.get("id") else {}
    branches = {validate_id(state.get("branch_id") or project.get("branch_id") or "main"): new_branch}
    project["id"] = new_project
    if "branch_id" in project:
        project["branch_id"] = new_branch
    if title:
        project["title"] = title
    result.update(full_state=True, branch_id=new_branch, head_revision=None)
    for field in ("version", "expected_head", "shared_body_ids", "branch_status"):
        result.pop(field, None)

    chapters = _copy_manuscript_ids(result.get("chapters"), "ch_", "章节")
    entities = _copy_manuscript_ids(result.get("records"), "ent_", "设定卡")
    memories = _copy_manuscript_ids(result.get("memory"), "mem_", "记忆")
    if not chapters:
        raise ValueError("稿件包中没有章节")
    for chapter in result["chapters"]:
        _check_manuscript_text(chapter, "title", "status", "chapter_goal", "scene_plan", "pov",
                               "foreshadowing_op", "hook", "recap", "next_brief")
        if (not isinstance(chapter.get("title"), str) or not chapter["title"].strip()
                or not isinstance(chapter.get("body"), str) or chapter.get("status") not in {"草稿", "进行中", "完成"}):
            raise ValueError("请核对稿件包中的章节标题、正文和状态")
        chapter.update(project_id=new_project, branch_id=new_branch, review_status="unreviewed", review={}, reviewed_at=None)
        for field in ("revision_id", "body_hash", "review_json", "plan_id", "volume_id", "scenes"):
            chapter.pop(field, None)

    for row in result["records"] + result["memory"]:
        scope = row.get("knowledge_scope", {})
        if not isinstance(scope, dict):
            raise ValueError("请核对稿件包中的可见范围")
        _copy_manuscript_scope(row, projects, branches, entities)
        _copy_manuscript_scope(scope, projects, branches, entities)
        source = row.pop("source_chapter_id", None)
        if source is not None and not isinstance(source, str):
            raise ValueError("稿件包中的来源章节编号格式不正确")
        if source in chapters:
            row["source_chapter_id"] = chapters[source]
    for record in result["records"]:
        aliases = record.get("aliases")
        if aliases is not None and (not isinstance(aliases, list) or not all(isinstance(alias, str) for alias in aliases)):
            raise ValueError("请核对稿件包中的设定卡别名")
        if any(not isinstance(record.get(name), str) for name in ("type", "name", "description")):
            raise ValueError("请核对稿件包中的设定卡内容")
    for memory in result["memory"]:
        _check_manuscript_memory(memory)
        if not isinstance(memory.get("status"), str) or not isinstance(memory.get("name"), str):
            raise ValueError("请核对稿件包中的记忆内容")
        memory["status"] = manuscript_memory_status(memory["status"])
        if memory["status"] not in {"candidate", "accepted", "rejected", "stale", "superseded"}:
            raise ValueError("稿件包中的记忆状态无效")
        if memory["status"] == "accepted" and (memory.get("stale") or not memory.get("source_chapter_id")):
            raise ValueError("已确认的记忆缺少有效来源，请先在原书核对引文或使用完整备份")
        # Rebuild provenance from the actual quote and character offsets, never a foreign assertion.
        for field in ("source_span_id", "assertion_id", "source_revision_id", "current_revision_id",
                      "reviewed_by", "created_by", "approved_at", "created_at", "source_span_status"):
            memory.pop(field, None)
    plots = []
    if not isinstance(result.get("plot"), dict):
        raise ValueError("稿件包缺少伏笔列表")
    for stage in ("setup", "develop", "payoff"):
        items = result["plot"].get(stage)
        if not isinstance(items, list):
            raise ValueError("请核对稿件包中的伏笔列表")
        for item in items:
            if isinstance(item, str):
                continue
            if not isinstance(item, dict) or not isinstance(item.get("text"), str):
                raise ValueError("请核对稿件包中的伏笔内容")
            item["stage"] = stage
            plots.append(item)
    plot_links = _copy_manuscript_ids(plots, "plot_", "伏笔")
    return result, {"chapters": chapters, "records": entities, "memory": memories, "plot": plot_links}
