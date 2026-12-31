"""墨屿全项目 AI 创作助手引擎（三模式协同 + 原生 Function Calling + 12 项全项目工具 + 事务账本与一键撤销）。

- 问（consult）：只读全书检索与分析，物理屏蔽所有写工具，绝不改动任何数据。
- 改（propose，默认）：全书读写能力，所有修改均以可视化对比提案卡片落库，确认后写入且支持一键撤销。
- 执行（agent）：风险分级自动执行（L1/L2 直接写入并落盘回滚快照；L3 高风险操作仍强制退回待确认提案卡片），每轮操作支持一键整批撤销。
"""
from __future__ import annotations

from contextlib import AbstractContextManager, ExitStack, closing, contextmanager
from datetime import datetime, timedelta
import hashlib
import json
import re
import sqlite3
import threading
import time
from typing import Any, Callable, Mapping, NamedTuple

from . import moyu_studio_outline, moyu_workspace
from . import moyu_studio_partner_tools as _tools

PARTNER_TABLES = (
    "app_studio_partner_proposal",
    "app_studio_partner_prefs",
    "app_studio_partner_tx",
    "app_studio_partner_op",
)

VALID_EXECUTION_MODES = ("consult", "propose", "agent")

_TOOL_CALL_RE = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.DOTALL | re.IGNORECASE)

# 向后兼容 re-export
locate_prose_patch = _tools.locate_prose_patch
enrich_prose_edits = _tools.enrich_prose_edits
partner_capabilities = _tools.partner_capabilities_summary


_DbSessionFactory = Callable[[], AbstractContextManager[sqlite3.Connection]]


@contextmanager
def _partner_project_scope(
    service: Any,
    pid: str,
    bid: str,
    *,
    conn: sqlite3.Connection | None = None,
    db_session_factory: _DbSessionFactory | None = None,
):
    """确保任何脱离 HTTP scoped_request 的直调入口都绑定到真实目标 (pid, bid, actor_id) 上。"""
    if not pid or not bid:
        yield
        return

    default_pid = str(getattr(service, "PROJECT_ID", "default") or "default")
    target_actor = str(getattr(service, "ACTOR_ID", "author") or "author") if pid == default_pid else f"author_{pid}"

    def lookup_actor(db: sqlite3.Connection) -> str:
        row = db.execute(
            "SELECT id FROM actor WHERE project_id=? AND kind='user' ORDER BY rowid LIMIT 1",
            (pid,),
        ).fetchone()
        return str(row[0]) if row and row[0] else target_actor

    try:
        if conn is not None:
            target_actor = lookup_actor(conn)
        else:
            opener: _DbSessionFactory | None = db_session_factory or getattr(service, "connect", None)
            if opener is not None:
                session = opener()
                # 原生 SQLite 连接退出时只结束事务。包装器则自管连接，不能关闭借来的连接。
                with closing(session) if isinstance(session, sqlite3.Connection) else session as db:
                    target_actor = lookup_actor(db)
    except sqlite3.Error:
        # 建库初期可能还没有 actor 表，沿用作品的默认作者。
        pass
    current = moyu_workspace.current_scope()
    if current is None and callable(getattr(service, "project_id", None)) and callable(getattr(service, "branch_id", None)):
        actor_id = getattr(service, "actor_id", None)
        current = (service.project_id(), service.branch_id(), actor_id() if callable(actor_id) else target_actor)
    if current == (pid, bid, target_actor):
        yield
        return
    with moyu_workspace.use_scope(pid, bid, target_actor):
        yield


def ensure_partner_schema(conn: sqlite3.Connection) -> None:
    """幂等初始化 4 张助手表，并平滑为旧库 app_studio_partner_prefs 补齐 execution_mode 列。"""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_partner_proposal(
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          session_id TEXT NOT NULL DEFAULT '',
          turn_id TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          target_kind TEXT NOT NULL DEFAULT '',
          target_id TEXT NOT NULL DEFAULT '',
          payload_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'pending',
          result_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_partner_prefs(
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          model_connection_id TEXT NOT NULL DEFAULT '',
          thinking_enabled INTEGER NOT NULL DEFAULT 1,
          execution_mode TEXT NOT NULL DEFAULT 'propose',
          updated_at TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (project_id, branch_id)
        )
        """
    )
    cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(app_studio_partner_prefs)").fetchall()}
    if "execution_mode" not in cols:
        conn.execute("ALTER TABLE app_studio_partner_prefs ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'propose'")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_partner_tx(
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          session_id TEXT NOT NULL DEFAULT '',
          turn_id TEXT NOT NULL DEFAULT '',
          mode TEXT NOT NULL DEFAULT 'propose',
          summary TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'committed',
          op_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT '',
          rolled_back_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_partner_op(
          id TEXT PRIMARY KEY,
          tx_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          seq INTEGER NOT NULL DEFAULT 0,
          tool_name TEXT NOT NULL DEFAULT '',
          target_kind TEXT NOT NULL DEFAULT '',
          target_id TEXT NOT NULL DEFAULT '',
          action TEXT NOT NULL DEFAULT '',
          risk_level TEXT NOT NULL DEFAULT 'L1',
          title TEXT NOT NULL DEFAULT '',
          before_snapshot_json TEXT NOT NULL DEFAULT '{}',
          after_snapshot_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'applied',
          created_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_studio_partner_prop_session "
        "ON app_studio_partner_proposal(project_id, branch_id, session_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_studio_partner_tx_session "
        "ON app_studio_partner_tx(project_id, branch_id, session_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_studio_partner_op_tx "
        "ON app_studio_partner_op(project_id, branch_id, tx_id, seq)"
    )


def _json_loads(raw: Any, fallback: Any) -> Any:
    return _tools._json_loads(raw, fallback)


def _json_dumps(value: Any) -> str:
    return _tools._json_dumps(value)


def _short_uid(prefix: str) -> str:
    return _tools._short_uid(prefix)


def _normalize_mode(raw: Any, default: str = "propose") -> str:
    val = str(raw or "").strip().lower()
    if val in VALID_EXECUTION_MODES:
        return val
    return default


def _read_state_version(conn: sqlite3.Connection, pid: str) -> int:
    row = conn.execute("SELECT version FROM app_state_version WHERE project_id=?", (pid,)).fetchone()
    return int(row["version"]) if row and row["version"] is not None else 0


class _PartnerWriteCanceled(Exception):
    """停止当前尚未完成的工具，保留前序改动及其撤销记录。"""


@contextmanager
def _partner_write_unit(conn: sqlite3.Connection, *, cancel_event: threading.Event | None = None):
    """调用方可捕获单项失败继续处理，业务写入与撤销记录必须一起生效。"""
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    conn.execute("SAVEPOINT partner_write")
    try:
        if cancel_event is not None and cancel_event.is_set():
            raise _PartnerWriteCanceled
        yield
        if cancel_event is not None and cancel_event.is_set():
            raise _PartnerWriteCanceled
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK TO partner_write")
            conn.execute("RELEASE partner_write")
        raise
    else:
        conn.execute("RELEASE partner_write")


# ---------------------------------------------------------------------------
# 1. 每本书偏好、模式与快捷模型列表
# ---------------------------------------------------------------------------

def read_partner_prefs(conn: sqlite3.Connection, pid: str, bid: str) -> dict[str, Any]:
    ensure_partner_schema(conn)
    row = conn.execute(
        "SELECT model_connection_id, thinking_enabled, execution_mode, updated_at "
        "FROM app_studio_partner_prefs WHERE project_id=? AND branch_id=?",
        (pid, bid),
    ).fetchone()
    if not row:
        return {
            "model_connection_id": "",
            "thinking_enabled": True,
            "execution_mode": "propose",
            "updated_at": "",
        }
    return {
        "model_connection_id": str(row["model_connection_id"] or ""),
        "thinking_enabled": bool(int(row["thinking_enabled"] if row["thinking_enabled"] is not None else 1)),
        "execution_mode": _normalize_mode(row["execution_mode"], "propose"),
        "updated_at": str(row["updated_at"] or ""),
    }


class PartnerPrefsConflict(ValueError):
    def __init__(self, prefs: dict[str, Any]):
        super().__init__("本书助手设置已有变化，未覆盖较新的设置。")
        self.prefs = prefs


def save_partner_prefs(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    payload: Mapping[str, Any],
    now_iso: str,
) -> dict[str, Any]:
    # 将核对与写入放在同一把写锁下。旧客户端不带版本，仍沿用原保存方式。
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    cur = read_partner_prefs(conn, pid, bid)
    if "expected_updated_at" in payload:
        expected = payload["expected_updated_at"]
        if not isinstance(expected, str):
            raise ValueError("助手设置版本无效，请重新读取")
        if expected != cur["updated_at"]:
            keys = ("execution_mode", "thinking_enabled", "model_connection_id")
            changes = {key: payload[key] for key in keys if key in payload}
            if changes and all(cur[key] == value for key, value in changes.items()):
                return cur  # 收到重复请求，内容已生效，无需重写。
            raise PartnerPrefsConflict(cur)
    # 服务时间只精确到秒。连续点击、改回原值也必须能区分先后。
    if cur["updated_at"]:
        try:
            previous = datetime.fromisoformat(cur["updated_at"])
            if datetime.fromisoformat(now_iso) <= previous:
                now_iso = (previous + timedelta(microseconds=1)).isoformat()
        except (TypeError, ValueError, OverflowError):
            # 旧备份时间格式无法比较时，使用本次服务时间。
            pass
    if "model_connection_id" in payload:
        cur["model_connection_id"] = str(payload.get("model_connection_id") or "").strip()[:160]
    if "thinking_enabled" in payload:
        cur["thinking_enabled"] = bool(payload.get("thinking_enabled"))
    if "execution_mode" in payload:
        cur["execution_mode"] = _normalize_mode(payload.get("execution_mode"), cur["execution_mode"])
    cur["updated_at"] = now_iso
    conn.execute(
        """
        INSERT INTO app_studio_partner_prefs(
          project_id, branch_id, model_connection_id, thinking_enabled, execution_mode, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, branch_id) DO UPDATE SET
          model_connection_id = excluded.model_connection_id,
          thinking_enabled = excluded.thinking_enabled,
          execution_mode = excluded.execution_mode,
          updated_at = excluded.updated_at
        """,
        (pid, bid, cur["model_connection_id"], 1 if cur["thinking_enabled"] else 0, cur["execution_mode"], now_iso),
    )
    return cur


def _has_saved_db_model_settings(
    conn: sqlite3.Connection,
    pid: str,
    *,
    include_agent: bool = False,
) -> bool:
    """直查 SQLite 判断当前作品是否真实保存了模型配置，避免 _payload() 回填环境变量导致误判。"""
    try:
        row_ms = conn.execute(
            "SELECT settings_json FROM app_model_settings WHERE project_id=?",
            (pid,),
        ).fetchone()
        if row_ms is not None and row_ms[0]:
            parsed_ms = json.loads(row_ms[0])
            if isinstance(parsed_ms, dict) and (
                parsed_ms.get("connections") or parsed_ms.get("base_url") or parsed_ms.get("model")
            ):
                return True
    except (sqlite3.DatabaseError, TypeError, json.JSONDecodeError):
        pass
    if include_agent:
        try:
            from . import moyu_agent_settings
            saved_agent = moyu_agent_settings._saved(conn, pid)
            if saved_agent.get("mode") == "independent" and (
                saved_agent.get("base_url") or saved_agent.get("model")
            ):
                return True
            if saved_agent.get("mode") == "library" and saved_agent.get("connection_id"):
                return True
        except Exception:
            pass
    return False


def list_partner_models(
    conn: sqlite3.Connection,
    pid: str,
    moyu_model_connections: Any,
    is_synthetic_cfg: Any = None,
) -> list[dict[str, Any]]:
    models: list[dict[str, Any]] = []
    seen: set[str] = set()
    payload: Any = {}
    try:
        payload = moyu_model_connections._payload(conn, pid)
        raw_conns = payload.get("connections") if isinstance(payload, Mapping) else []
        if isinstance(raw_conns, list):
            for item in raw_conns:
                if not isinstance(item, Mapping):
                    continue
                cid = str(item.get("id") or "").strip()
                if not cid or cid in seen:
                    continue
                model_name = str(item.get("model") or "").strip()
                label = str(item.get("label") or item.get("name") or model_name or cid).strip()
                base_url = str(item.get("base_url") or "").strip()
                if not model_name and not base_url:
                    continue
                seen.add(cid)
                models.append({
                    "id": cid,
                    "label": label,
                    "model": model_name,
                    "provider": str(item.get("provider") or item.get("api_protocol") or ""),
                })
    except Exception:
        pass
    try:
        from . import moyu_agent_settings
        pub = moyu_agent_settings.public_settings(conn, pid)
        if pub.get("configured") and pub.get("model"):
            skip_synthetic = False
            if callable(is_synthetic_cfg):
                has_saved_db = _has_saved_db_model_settings(conn, pid, include_agent=True)
                rt_cfg = moyu_agent_settings.provider_settings(conn, pid, require_verified=False)
                if is_synthetic_cfg(rt_cfg, has_saved_settings=has_saved_db):
                    skip_synthetic = True
            if not skip_synthetic:
                models.insert(0, {
                    "id": "__agent_chat__",
                    "label": f"默认模型（{pub.get('model')}）",
                    "model": str(pub.get("model") or ""),
                    "provider": str(pub.get("provider") or ""),
                })
    except Exception:
        pass
    return models


def _friendly_model_label(raw_name: str, fallback: str = "当前模型") -> str:
    txt = str(raw_name or "").strip()
    if not txt:
        return fallback
    low = txt.lower()
    if any(tok in low for tok in ("-stub", "_stub", "-mock", "_mock", "fixture", "synthetic")):
        return fallback
    return txt


def _resolve_partner_runtime_config(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    requested_conn_id: str,
    thinking_enabled: bool,
    moyu_model_connections: Any,
    resolve_role_cfg: Any,
    read_role_routing: Any,
) -> tuple[dict[str, Any] | None, str]:
    prefs = read_partner_prefs(conn, pid, bid)
    chosen_id = (requested_conn_id or prefs.get("model_connection_id") or "").strip()
    cfg: dict[str, Any] | None = None
    display_name = ""
    settings_payload = moyu_model_connections._payload(conn, pid)
    raw_conns = settings_payload.get("connections") if isinstance(settings_payload, Mapping) else []
    conn_name_by_id: dict[str, str] = {}
    conn_name_by_model: dict[str, str] = {}
    if isinstance(raw_conns, list):
        for item in raw_conns:
            if not isinstance(item, Mapping):
                continue
            cid = str(item.get("id") or "").strip()
            cname = str(item.get("label") or item.get("name") or "").strip()
            cmodel = str(item.get("model") or "").strip()
            if cid and cname:
                conn_name_by_id[cid] = cname
            if cmodel and cname and cmodel not in conn_name_by_model:
                conn_name_by_model[cmodel] = cname
    if chosen_id in {"", "__agent_chat__"}:
        try:
            from . import moyu_agent_settings
            acfg = moyu_agent_settings.provider_settings(conn, pid)
            if isinstance(acfg, Mapping) and acfg.get("base_url") and acfg.get("model"):
                cfg = dict(acfg)
                display_name = _friendly_model_label(
                    conn_name_by_id.get(str(acfg.get("connection_id") or ""))
                    or str(acfg.get("name") or acfg.get("model") or ""),
                    fallback="AI 助手模型",
                )
        except Exception:
            cfg = None
    if cfg is None and chosen_id == "__agent_chat__":
        raise ValueError("写作总管连接不可用，请重新测试或为写作搭档重新选择模型。")
    if cfg is None:
        role_routing = read_role_routing(conn, pid, settings_payload)
        first_conn_id = str(raw_conns[0].get("id") or "") if (isinstance(raw_conns, list) and raw_conns and isinstance(raw_conns[0], Mapping)) else ""
        pref_id = chosen_id or role_routing.get("editor_connection_id", "") or first_conn_id
        resolved = resolve_role_cfg(
            conn, pid, settings_payload, pref_id, "assistant_chat", moyu_model_connections
        )
        if isinstance(resolved, Mapping) and resolved.get("base_url") and resolved.get("model"):
            cfg = dict(resolved)
            cid_hit = str(cfg.get("id") or cfg.get("connection_id") or pref_id or "").strip()
            display_name = _friendly_model_label(
                conn_name_by_id.get(cid_hit)
                or str(cfg.get("label") or cfg.get("name") or "")
                or conn_name_by_model.get(str(cfg.get("model") or ""))
                or str(cfg.get("model") or ""),
                fallback="AI 助手模型",
            )
    if cfg is None:
        if chosen_id:
            raise ValueError("写作搭档所选连接已失效，请重新测试或重新选择模型。")
        return None, ""
    if not thinking_enabled:
        cfg["thinking_mode"] = "disabled"
    return cfg, display_name or _friendly_model_label(str(cfg.get("model") or ""), fallback="AI 助手模型")


def _compute_partner_max_tokens(moyu_provider: Any, cfg: Mapping[str, Any]) -> int:
    """在作者配置的输出上限内，根据模型能力分配工具调用预算。"""
    default_cap = 8192
    model = str(cfg.get("model") or "")
    base_url = str(cfg.get("base_url") or "")
    try:
        caps = (
            moyu_provider.resolve_model_capabilities(model, base_url=base_url)
            if hasattr(moyu_provider, "resolve_model_capabilities")
            else {}
        )
        max_out = int((caps or {}).get("max_output_tokens") or 0)
        if max_out >= 16_384:
            default_cap = 12_288
        elif 0 < max_out < 16_384:
            default_cap = max_out
    except Exception:
        pass
    try:
        learned = moyu_provider._lookup_learned_output_ceiling(base_url, model)
        if isinstance(learned, int) and 0 < learned < default_cap:
            default_cap = learned
    except Exception:
        pass
    user_max = (cfg.get("task_max_tokens") or {}).get("assistant_chat", cfg.get("max_tokens"))
    return min(default_cap, int(user_max)) if user_max is not None else default_cap


# ---------------------------------------------------------------------------
# 2. 正文局部改稿写入（杜绝 applied_count == 0 伪装成功）
# ---------------------------------------------------------------------------

def apply_prose_patches_to_chapter(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    chapter_id: str,
    patches: list[Mapping[str, Any]],
    *,
    review: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    with _partner_project_scope(service, pid, bid, conn=conn):
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        return _apply_prose_patches_to_chapter_impl(conn, service, pid, bid, chapter_id, patches, review=review)


def _apply_prose_patches_to_chapter_impl(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    chapter_id: str,
    patches: list[Mapping[str, Any]],
    *,
    review: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    chapters = service.chapter_rows(conn)
    ch = next((c for c in chapters if str(c.get("id") or "") == chapter_id), None)
    if ch is None:
        raise LookupError("未找到目标正文章节")
    before_body = str(ch.get("body") or "")
    review = review or {}
    revision = review.get("source_revision_id", "")
    digest = review.get("source_body_hash", "")
    reviewed = review.get("reviewed_body_hash", "")
    if any((revision, digest, reviewed)) and not all((revision, digest, reviewed)):
        raise ValueError("缺少审阅版本或正文核对信息，请重新审阅。")
    cur_body, results = _tools.reviewed_prose_changes(
        ch, patches, source_revision_id=revision, source_body_hash=digest, reviewed_body_hash=reviewed,
    )
    prop_id = str(review.get("proposal_id") or "").strip()
    tx_id = ""
    if prop_id:
        row = conn.execute(
            "SELECT * FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
            (prop_id, pid, bid),
        ).fetchone()
        if row is None or row["kind"] != "prose_edits" or row["target_id"] != chapter_id or row["status"] != "pending":
            raise ValueError("改稿提案已处理或与章节不符，请刷新后重新审阅。")
        payload = _json_loads(row["payload_json"], {})
        if not isinstance(payload, Mapping):
            raise ValueError("改稿提案内容无效，请重新生成。")
        # 先按整卡采纳的规则校验原提案，避免未选中的损坏条目造成内部错误。
        by_id = {edit["id"]: edit for edit in _tools.selected_prose_edits(payload, None)}
        accepted_ids = [patch.get("id") for patch in patches]
        if len(set(accepted_ids)) != len(patches) or any(
            patch.get("id") not in by_id or any(
                patch.get(key) != by_id[patch["id"]].get(key)
                for key in ("old_text", "new_text", "context_before", "context_after")
            ) for patch in patches
        ):
            raise ValueError("所选改稿与原提案不符，请重新审阅。")
        # Reuse the same claim, session read-only checks and undo record as whole-card acceptance.
        applied = apply_partner_proposal(conn, service, pid, bid, prop_id, options={
            "accepted_ids": accepted_ids, "reviewed_body_hash": service.hash_text(cur_body),
        })
        tx_id = applied["tx_id"]
    elif not service.update_chapter(conn, chapter_id, {"body": cur_body}):
        raise LookupError("更新章节正文失败")
    applied_count = len(results)
    updated = next((c for c in service.chapter_rows(conn) if str(c.get("id") or "") == chapter_id), None)
    br_row = conn.execute("SELECT head_revision FROM branch WHERE id=? AND project_id=?", (bid, pid)).fetchone()
    return {
        "ok": True,
        "chapter_id": chapter_id,
        "applied_count": applied_count,
        "total_count": len(patches),
        "before_body": before_body,
        "tx_id": tx_id,
        "results": results,
        "chapter": updated,
        "chapters": service.chapter_rows(conn),
        "version": _read_state_version(conn, pid),
        "head_revision": str(br_row["head_revision"]) if br_row and br_row["head_revision"] else None,
    }


# ---------------------------------------------------------------------------
# 3. 7 层上下文工程（含模式纪律、禁词表、完整计数与干净正文）
# ---------------------------------------------------------------------------

_PARTNER_PROSE_CANCEL_RE = re.compile(
    r"(?:先?别写正文|不要写正文|暂不写(?:正文)?|先不写(?:正文)?|不写正文|别直接写|不要直接写|不要动正文|先不写这一章|只分析|仅分析|先只讨论)"
)
_PARTNER_NON_PROSE_TARGET_RE = re.compile(
    r"(?:大纲|总纲|卷纲|分卷|章纲|细纲|阶段纲|设定卡?|人设卡?|角色卡?|人物卡?|人物设定|世界观|立项|宪章|企划|脑暴|思路|提纲|概要|大方向|总结|复盘|审稿报告|评测|目录)"
)
_PARTNER_EXPLICIT_PROSE_RE = re.compile(
    r"(?:写正文|续写正文|正文续写|正文润色|润色正文|改写正文|修改正文|扩写正文|精修正文|写首稿|补写新段)"
)
_PARTNER_NEW_PROSE_RE = re.compile(
    r"(?:续写|接着写|写首稿|补写新段|写正文|扩写正文|写一章|写这一章|"
    r"(?:帮我写|写一?下?|生成|起草|开写)(?:一?下?|一?段)?(?:正文|第.{0,6}章(?!\s*(?:的)?\s*(?:章纲|细纲|大纲|纲|提纲|概要|目标|标题|规划))|这一章|一章|下一段|开头|首稿|草稿|正文片段|场景|桥段|片段|冲突戏|对话戏))"
)
_PARTNER_EXPAND_PROSE_RE = re.compile(r"(?:扩写|补充细节|丰满|拉长|增强张力)")
_PARTNER_EDIT_PROSE_RE = re.compile(r"(?:润色|精修|改写正文|改这一段|修改正文|扩写|补充细节|丰满|拉长|增强张力)")


def _detect_partner_prose_intent(text: str) -> tuple[bool, bool, bool]:
    """统一判定用户消息是否属于正文起草/续写/润色，避免大纲/章纲/角色卡或否定写正文句误触发。"""
    s = str(text or "").strip()
    if not s:
        return False, False, False
    if _PARTNER_PROSE_CANCEL_RE.search(s):
        return False, False, False
    if _PARTNER_NON_PROSE_TARGET_RE.search(s) and not _PARTNER_EXPLICIT_PROSE_RE.search(s):
        return False, False, False
    wants_new = bool(_PARTNER_NEW_PROSE_RE.search(s))
    wants_expand = bool(_PARTNER_EXPAND_PROSE_RE.search(s))
    wants_any = wants_new or bool(_PARTNER_EDIT_PROSE_RE.search(s))
    return wants_new, wants_expand, wants_any


def _read_latest_review_for_chapter(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    chapter_id: str,
    *,
    chapter: Mapping[str, Any] | None = None,
) -> dict[str, Any] | None:
    return _tools._read_latest_review(conn, pid, bid, chapter_id, chapter=chapter)


def _slice_clean_prose(text: str, max_chars: int = 8500) -> str:
    src = str(text or "")
    if len(src) <= max_chars:
        return src
    return src[:max_chars].rstrip() + "\n\n…（后续正文已按预算省略，可调用 read_chapter_text 按行号或关键词继续查阅）"


def _volume_plans(volume: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    plans = volume.get("chapters")
    return [plan for plan in plans if isinstance(plan, Mapping)] if isinstance(plans, list) else []


def _selection_text(ref: Mapping[str, Any]) -> str:
    rng = ref.get("range")
    selected = rng.get("quote") if isinstance(rng, Mapping) else None
    if not isinstance(selected, str) or not selected.strip():
        selected = ref.get("quote")
    return selected if isinstance(selected, str) else ""


def _selection_bounds(ref: Mapping[str, Any], chapter: Mapping[str, Any], text: str) -> tuple[int, int] | None:
    """浏览器传入按字符计数的原文坐标。只有缺少坐标的老引用才可按唯一引文定位。"""
    for key, field in (("project_id", "project_id"), ("branch_id", "branch_id"),
                       ("source_revision_id", "revision_id"), ("source_body_hash", "body_hash")):
        if key in ref and ref[key] != chapter.get(field):
            return None
    body = chapter["body"]
    span = ref.get("range")
    if isinstance(span, Mapping) and ("start" in span or "end" in span):
        start, end = span.get("start"), span.get("end")
        if (type(start) is int and type(end) is int and 0 <= start < end <= len(body)
                and body[start:end] == text):
            return start, end
        return None
    start = body.find(text)
    if start < 0 or body.find(text, start + 1) >= 0:
        return None
    return start, start + len(text)


def _within_selection(ctx: Mapping[str, Any], prepared: Mapping[str, Any]) -> bool:
    """有划选时，模型返回的每处正文改动必须落在发送时同章同版的某个选区内。"""
    if not ctx.get("quoted_refs"):
        return True
    payload = prepared["payload"]
    if prepared["kind"] != "prose_edits":
        if prepared["kind"] == "chapter_op":
            return prepared["action"] not in {"append_prose", "replace_body", "soft_delete", "create", "restore"}
        return prepared.get("target_kind") != "replace_across_book"
    spans = ctx["selection_spans"]
    if len(spans) != len(ctx["quoted_refs"]):
        return False
    for edit in payload["edits"]:
        start = edit.get("source_start")
        if type(start) is not int or not isinstance(edit.get("old_text"), str):
            return False
        end = start + len(edit["old_text"])
        if not any(cid == payload.get("chapter_id") and revision == payload.get("source_revision_id")
                   and left <= start < end <= right for cid, revision, left, right in spans):
            return False
    return True


def build_partner_context(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    *,
    session_id: str = "",
    focus: Mapping[str, Any] | None = None,
    chapter_id: str = "",
    include_chapter: bool = True,
    mention_refs: list[Mapping[str, Any]] | None = None,
    references: list[Mapping[str, Any]] | None = None,
    audit_context: Mapping[str, Any] | None = None,
    execution_mode: str | None = None,
    user_intent_hint: str = "",
) -> dict[str, Any]:
    moyu_studio_outline.ensure_outline_schema(conn)
    ensure_partner_schema(conn)

    prefs = read_partner_prefs(conn, pid, bid)
    mode = _normalize_mode(execution_mode, prefs["execution_mode"])

    proj_row = conn.execute(
        "SELECT p.name AS title, COALESCE(m.genre, '') AS genre, COALESCE(m.summary, '') AS summary "
        "FROM project p LEFT JOIN app_project_meta m ON m.project_id = p.id WHERE p.id = ?",
        (pid,),
    ).fetchone()
    proj_title = str(proj_row["title"] if proj_row else "未命名作品")
    proj_genre = str(proj_row["genre"] if proj_row else "")

    prof_row = None
    try:
        prof_row = conn.execute(
            "SELECT channel, platform, pov, protagonist, tags_json FROM app_studio_project_profile WHERE project_id=?",
            (pid,),
        ).fetchone()
    except sqlite3.DatabaseError:
        pass
    vp_dict: dict[str, Any] = {}
    try:
        vrow_full = conn.execute(
            "SELECT sample_text, banned_words_json, style_preset, preset_id, platform_override, "
            "renwei_enabled, auto_temp_enabled, anti_ai_enabled, style_note FROM app_studio_voice_profile WHERE project_id=?",
            (pid,),
        ).fetchone()
        if vrow_full:
            vp_dict = {
                "sample_text": str(vrow_full["sample_text"] or ""),
                "banned_words": _json_loads(vrow_full["banned_words_json"], []),
                "style_preset": str(vrow_full["style_preset"] or ""),
                "preset_id": str(vrow_full["preset_id"] or ""),
                "platform_override": str(vrow_full["platform_override"] or ""),
                "renwei_enabled": bool(int(vrow_full["renwei_enabled"]) if vrow_full["renwei_enabled"] is not None else 1),
                "auto_temp_enabled": bool(int(vrow_full["auto_temp_enabled"]) if vrow_full["auto_temp_enabled"] is not None else 1),
                "anti_ai_enabled": bool(int(vrow_full["anti_ai_enabled"]) if vrow_full["anti_ai_enabled"] is not None else 1),
                "style_note": str(vrow_full["style_note"] or ""),
            }
    except sqlite3.DatabaseError:
        try:
            vrow_v90 = conn.execute(
                "SELECT sample_text, banned_words_json, style_preset, preset_id, platform_override, "
                "renwei_enabled, auto_temp_enabled, style_note FROM app_studio_voice_profile WHERE project_id=?",
                (pid,),
            ).fetchone()
            if vrow_v90:
                vp_dict = {
                    "sample_text": str(vrow_v90["sample_text"] or ""),
                    "banned_words": _json_loads(vrow_v90["banned_words_json"], []),
                    "style_preset": str(vrow_v90["style_preset"] or ""),
                    "preset_id": str(vrow_v90["preset_id"] or ""),
                    "platform_override": str(vrow_v90["platform_override"] or ""),
                    "renwei_enabled": bool(int(vrow_v90["renwei_enabled"]) if vrow_v90["renwei_enabled"] is not None else 1),
                    "auto_temp_enabled": bool(int(vrow_v90["auto_temp_enabled"]) if vrow_v90["auto_temp_enabled"] is not None else 1),
                    "anti_ai_enabled": True,
                    "style_note": str(vrow_v90["style_note"] or ""),
                }
        except sqlite3.DatabaseError:
            try:
                vrow_leg = conn.execute(
                    "SELECT sample_text, banned_words_json, style_preset FROM app_studio_voice_profile WHERE project_id=?",
                    (pid,),
                ).fetchone()
                if vrow_leg:
                    vp_dict = {
                        "sample_text": str(vrow_leg["sample_text"] or ""),
                        "banned_words": _json_loads(vrow_leg["banned_words_json"], []),
                        "style_preset": str(vrow_leg["style_preset"] or ""),
                        "anti_ai_enabled": True,
                    }
            except sqlite3.DatabaseError:
                pass
    banned_words = vp_dict.get("banned_words") or []
    style_preset = str(vp_dict.get("style_preset") or "")

    with _partner_project_scope(service, pid, bid, conn=conn):
        bp_row = service.workspace.blueprint_row(conn, pid, bid)
        bp = bp_row.get("blueprint") if isinstance(bp_row, Mapping) else {}
        if not isinstance(bp, dict):
            bp = {}
        outline_meta = moyu_studio_outline.read_outline_meta(conn, pid, bid)
        chapters = service.chapter_rows(conn)
    records = _tools.load_records(conn, pid)

    focus_obj = dict(focus) if isinstance(focus, Mapping) else {}
    f_kind = str(focus_obj.get("kind") or ("chapter" if chapter_id else "book_master")).strip() or "chapter"
    f_id = str(focus_obj.get("id") or (chapter_id if f_kind == "chapter" else "")).strip()
    f_vol_id = str(focus_obj.get("volumeId") or focus_obj.get("volume_id") or "").strip()

    layers: list[str] = []

    # Layer 1: 全书目录树（显式标注总数 + 活体台账计数，不再静默截断）
    raw_volumes = bp.get("volumes")
    vols = [v for v in raw_volumes if isinstance(v, Mapping)] if isinstance(raw_volumes, list) else []
    tree_lines = [f"《{proj_title}》（题材：{proj_genre or bp.get('genre') or '未设'}）"]
    if prof_row:
        meta_bits = [
            f"平台：{prof_row['platform']}" if prof_row["platform"] else "",
            f"频道：{prof_row['channel']}" if prof_row["channel"] else "",
            f"视角：{prof_row['pov']}" if prof_row["pov"] else "",
            f"主角：{prof_row['protagonist']}" if prof_row["protagonist"] else "",
        ]
        meta_str = " · ".join(x for x in meta_bits if x)
        if meta_str:
            tree_lines.append(meta_str)
    if bp.get("premise"):
        tree_lines.append(f"核心卖点：{str(bp.get('premise'))[:480]}")
    if bp.get("outline"):
        tree_lines.append(f"全书总纲与分卷路线图：{str(bp.get('outline'))[:1400]}")
    if bp.get("contract"):
        tree_lines.append(f"创作约定：{str(bp.get('contract'))[:360]}")

    ch_pos_by_id = {str(ch.get("id") or ""): i for i, ch in enumerate(chapters, 1)}
    plan_to_ch_pos: dict[str, int] = {}
    for ch_i, ch in enumerate(chapters, 1):
        p_link = str(ch.get("plan_id") or "").strip()
        if p_link:
            plan_to_ch_pos[p_link] = ch_i

    deleted_ch_ids: set[str] = set()
    try:
        deleted_ch_ids = {
            str(r["chapter_id"])
            for r in conn.execute(
                "SELECT d.chapter_id FROM app_deleted_node d "
                "JOIN document_node n ON n.id = d.chapter_id WHERE n.project_id = ?",
                (pid,),
            ).fetchall()
        }
    except sqlite3.DatabaseError:
        deleted_ch_ids = set()

    vol_limit = 16
    for vi, v in enumerate(vols[:vol_limit]):
        vid = str(v.get("id") or "")
        star = " ⭐" if (f_kind == "volume" and f_id == vid) else ""
        tree_lines.append(f"- 分卷[{vid}] {v.get('title') or f'第{vi+1}卷'}{star}")
        stages = outline_meta["stages_by_volume"].get(vid) or []
        for st in stages[:10]:
            st_star = " ⭐" if (f_kind == "stage" and f_id == st["id"]) else ""
            tree_lines.append(f"  · 阶段[{st['id']}] {st['stage_name']}（第{st['start_chapter']}-{st['end_chapter']}章）{st_star}")
        plans = _volume_plans(v)
        for idx_p, pc in enumerate(plans[:28], 1):
            pc_id = str(pc.get("id") or "")
            pc_star = " ⭐" if (f_kind == "chapter_plan" and f_id == pc_id) else ""
            linked_cid = str(pc.get("chapter_id") or "").strip()
            linked_pos = ch_pos_by_id.get(linked_cid) or plan_to_ch_pos.get(pc_id) or 0
            if linked_pos:
                pos_tag = f"关联第{linked_pos}章"
            elif linked_cid and linked_cid in deleted_ch_ids:
                pos_tag = f"本卷第{idx_p}份章纲·关联正文已进回收站"
            else:
                pos_tag = f"本卷第{idx_p}份章纲"
            tree_lines.append(f"  · 章纲[{pc_id}]（{pos_tag}）存储标题=「{pc.get('title') or '未命名章纲'}」{pc_star}")
        if len(plans) > 28:
            tree_lines.append(f"  · （本卷共 {len(plans)} 份章纲，已列前 28 份，其余请用 search_project 查阅）")
    if len(vols) > vol_limit:
        tree_lines.append(f"（全书共 {len(vols)} 卷，已列前 {vol_limit} 卷）")

    if chapters:
        ch_limit = 40
        tree_lines.append(f"已建正文章节（共 {len(chapters)} 章{f'，已列前 {ch_limit} 章' if len(chapters) > ch_limit else ''}）：")
        for idx_c, ch in enumerate(chapters[:ch_limit], 1):
            ch_id = str(ch.get("id") or "")
            ch_star = " ⭐" if (f_kind == "chapter" and (f_id == ch_id or chapter_id == ch_id)) else ""
            wc = len(re.sub(r"\s+", "", str(ch.get("body") or "")))
            tree_lines.append(f"  · 正文[{ch_id}]（第{idx_c}章）存储标题=「{ch.get('title') or '未命名'}」（{wc}字 · {ch.get('status') or '草稿'}）{ch_star}")
    if records:
        rec_limit = 32
        rec_brief = "、".join(f"{r['name']}({r['type']}:{r['id']})" for r in records[:rec_limit])
        more_hint = f"（已列前 {rec_limit}/{len(records)} 张，其余可用 search_project 检索）" if len(records) > rec_limit else ""
        tree_lines.append(f"设定卡（共 {len(records)} 张）{more_hint}：{rec_brief}")

    # 活体世界台账计数摘要
    try:
        st_cnt = int(conn.execute("SELECT COUNT(*) FROM character_state WHERE project_id=? AND branch_id=? AND (valid_end IS NULL OR valid_end='')", (pid, bid)).fetchone()[0])
        rel_cnt = int(conn.execute("SELECT COUNT(*) FROM app_story_relation WHERE project_id=? AND branch_id=? AND status!='archived'", (pid, bid)).fetchone()[0])
        unpaid_cnt = int(conn.execute("SELECT COUNT(*) FROM app_plot_item WHERE project_id=? AND branch_id=? AND archived=0 AND stage IN ('setup','develop')", (pid, bid)).fetchone()[0])
        tl_cnt = int(conn.execute("SELECT COUNT(*) FROM app_timeline_event WHERE project_id=? AND branch_id=?", (pid, bid)).fetchone()[0])
        wiki_cnt = int(conn.execute("SELECT COUNT(*) FROM app_studio_wiki_note WHERE project_id=? AND branch_id=?", (pid, bid)).fetchone()[0])
        tree_lines.append(
            f"活体台账概览：人物状态 {st_cnt} 条 · 关系网 {rel_cnt} 条 · 待收伏笔 {unpaid_cnt} 条 · 时间线 {tl_cnt} 条 · Wiki 笔记 {wiki_cnt} 篇（按需调用 query_world_ledger 查阅）"
        )
    except sqlite3.DatabaseError:
        pass

    tree_text = "\n".join(tree_lines)
    layers.append("【L1 · 全书目录与焦点地图】\n" + tree_text)
    l1_item = {"layer": "全书目录树", "label": f"{len(vols)} 卷 · {len(chapters)} 章 · {len(records)} 设定卡", "chars": len(tree_text), "active": True}

    # Layer 2: 当前中栏焦点（干净正文，绝不给每行加 L1: 污染摘录；非章节焦点不误挂无关章节防剧透边界）
    focus_label = "当前焦点"
    focus_detail = ""
    _is_chapter_focus = f_kind == "chapter"
    active_ch = (
        next((c for c in chapters if str(c.get("id") or "") == (f_id or chapter_id)), None)
        if _is_chapter_focus
        else None
    )
    if f_kind == "book_master":
        focus_label = f"全书总纲 · {proj_title}"
        focus_detail = (
            f"题材(genre)：{bp.get('genre') or proj_genre}\n"
            f"基调(tone)：{bp.get('tone') or ''}\n"
            f"目标读者(audience)：{bp.get('audience') or ''}\n"
            f"核心梗概(premise)：{bp.get('premise') or ''}\n"
            f"全书总纲(outline)：{bp.get('outline') or ''}\n"
            f"创作约定(contract)：{bp.get('contract') or ''}"
        )
    elif f_kind == "volume":
        vol = next((v for v in vols if str(v.get("id") or "") == f_id), None)
        if vol:
            focus_label = f"分卷卷纲 · {vol.get('title') or f_id}"
            g = outline_meta["volume_guides"].get(f_id) or {}
            st_list = outline_meta["stages_by_volume"].get(f_id) or []
            focus_detail = (
                f"分卷 ID：{f_id}\n分卷标题(title)：{vol.get('title') or ''}\n"
                f"卷纲脉络(summary)：{vol.get('summary') or ''}\n"
                f"本卷主线目标(main_target)：{g.get('main_target') or ''}\n"
                f"卷末终极高潮(climax_goal)：{g.get('climax_goal') or ''}\n"
                f"支线剧情(branch_lines)：{_tools._format_val(g.get('branch_lines'))}\n"
                f"卷末快照(target_entity_snapshot)：{_tools._format_val(g.get('target_entity_snapshot'))}\n"
                f"核心矛盾(core_conflict)：{g.get('core_conflict') or ''}\n"
                f"节奏爽点(emotional_rhythm)：{g.get('emotional_rhythm') or ''}\n"
                f"世界常识(common_sense)：{_tools._format_val(g.get('common_sense'))}\n"
                f"认知禁区(cognitive_taboos)：{_tools._format_val(g.get('cognitive_taboos'))}\n"
                f"本卷动作铁律/写作指南(volume_rules)：{_tools._format_val(g.get('volume_rules'))}\n"
                f"负向文风禁令(negative_style_bans)：{_tools._format_val(g.get('negative_style_bans'))}\n"
                f"阶段数：{len(st_list)} 个"
            )
    elif f_kind == "stage":
        st_found = None
        for vid, slist in outline_meta["stages_by_volume"].items():
            for st in slist:
                if st["id"] == f_id:
                    st_found = st
                    f_vol_id = vid
                    break
        if st_found:
            focus_label = f"阶段故事线 · {st_found['stage_name']}"
            focus_detail = (
                f"阶段 ID：{st_found['id']}（所属分卷 {f_vol_id}，第 {st_found['start_chapter']}-{st_found['end_chapter']} 章）\n"
                f"阶段名称(stage_name)：{st_found['stage_name']}\n"
                f"节奏定位(pacing_role)：{st_found['pacing_role']}\n"
                f"作者布局思考(analysis_thinking)：{st_found['analysis_thinking']}\n"
                f"本阶段剧情总述(overview)：{st_found['overview']}\n"
                f"阶段末实体快照(target_entity_snapshot)：{_tools._format_val(st_found['target_entity_snapshot'])}"
            )
    elif f_kind == "chapter_plan":
        match = next((
            (volume, plan) for volume in vols
            if not f_vol_id or str(volume.get("id") or "") == f_vol_id
            for plan in _volume_plans(volume) if str(plan.get("id") or "") == f_id
        ), None)
        if match is not None:
            vol, pc = match
            f_vol_id = str(vol.get("id") or "")
            ext = outline_meta["chapter_plan_exts"].get(f_id) or {}
            focus_label = f"章纲 · {pc.get('title') or f_id}"
            focus_detail = (
                f"章纲 ID：{f_id}（所属分卷 {f_vol_id}）\n"
                f"章节标题(title)：{pc.get('title') or ''}\n"
                f"叙事视角(pov)：{pc.get('pov') or ''}\n"
                f"本章细纲与冲突目标(goal)：{pc.get('goal') or ''}\n"
                f"核心爽点节拍(conflict_beat)：{ext.get('conflict_beat') or ''}\n"
                f"章末断章钩子(hook)：{pc.get('hook') or ''}\n"
                f"出场人物与设定(featured_entities)：{'、'.join(ext.get('featured_entities') or [])}\n"
                f"量化目标(target_metrics)：{ext.get('target_metrics') or ''}\n"
                f"分场施工图(scenes)：{_tools._format_val(pc.get('scenes'))}"
            )
    elif f_kind == "record":
        rec = next((r for r in records if r["id"] == f_id), None)
        if rec:
            focus_label = f"{rec['type']}卡 · {rec['name']}"
            focus_detail = (
                f"设定卡 ID：{rec['id']}\n名称：{rec['name']}\n分类：{rec['type']}\n"
                f"别名：{'、'.join(rec['aliases'])}\n详细设定：\n{rec['description']}"
            )
    elif f_kind in {"world", "plot", "dashboard"}:
        focus_label = {"world": "世界观与设定库", "plot": "伏笔与时间线看板", "dashboard": "作品总览"}.get(f_kind, "全书视图")
        focus_detail = f"作者当前停留在「{focus_label}」页面，如需读取具体设定卡、Wiki、伏笔或关系网，请直接调用对应只读工具。"
    else:
        if active_ch:
            focus_label = f"正文 · {active_ch.get('title') or '当前章节'}"
            if include_chapter:
                body_str = str(active_ch.get("body") or "")
                word_cnt = len(re.sub(r"\s+", "", body_str))
                focus_detail = (
                    f"章节 ID：{active_ch['id']}\n标题：{active_ch.get('title') or ''}\n"
                    f"本章目标：{active_ch.get('chapter_goal') or ''}\n"
                    f"视角：{active_ch.get('pov') or ''} · 出口钩子：{active_ch.get('hook') or ''}\n"
                    f"正文原文（共 {word_cnt} 字，不含行号）：\n"
                    + _slice_clean_prose(body_str, max_chars=8500)
                )
            else:
                focus_detail = f"章节 ID：{active_ch['id']}（未勾选携带正文，仅提供标题与目标：{active_ch.get('chapter_goal') or ''}）"

    if focus_detail:
        layers.append(f"【L2 · 当前中栏焦点：{focus_label}】\n{focus_detail}")
    l2_item = {"layer": "当前焦点", "label": focus_label if focus_detail else "未选中焦点", "chars": len(focus_detail), "active": bool(focus_detail)}

    # Layer 3: @ 引用资料
    mention_blocks: list[str] = []
    for ref in (mention_refs or [])[:8]:
        if not isinstance(ref, Mapping):
            continue
        mkind = str(ref.get("kind") or ref.get("type") or "").strip().lower()
        mid = str(ref.get("id") or "").strip()
        mname = str(ref.get("name") or ref.get("label") or "").strip()
        if mkind in {"record", "entity", "character", "world"} or any(r["id"] == mid for r in records):
            rec = next((r for r in records if r["id"] == mid or (not mid and mname and r["name"] == mname)), None)
            if rec:
                mention_blocks.append(f"@{rec['name']}（{rec['type']} · ID:{rec['id']}）\n{rec['description'][:4000]}")
        elif mkind == "chapter" or any(str(c.get("id") or "") == mid for c in chapters):
            ch = next((c for c in chapters if str(c.get("id") or "") == mid or (not mid and mname and str(c.get("title") or "") == mname)), None)
            if ch:
                mention_blocks.append(f"@{ch.get('title')}（正文 · ID:{ch['id']}）\n{_slice_clean_prose(str(ch.get('body') or ''), 4500)}")
        elif mkind == "volume":
            v = next((x for x in vols if str(x.get("id") or "") == mid), None)
            if v:
                mention_blocks.append(f"@{v.get('title')}（分卷 · ID:{mid}）\n{str(v.get('summary') or '')[:3000]}")
        elif mname and ref.get("snippet"):
            mention_blocks.append(f"@{mname}\n{str(ref.get('snippet') or '')[:3000]}")
    m_text = "\n\n".join(mention_blocks)
    if m_text:
        layers.append("【L3 · 作者显式 @ 引用的完整资料】\n" + m_text)
    l3_item = {"layer": "@ 引用资料", "label": f"{len(mention_blocks)} 份完整资料" if mention_blocks else "未引用", "chars": len(m_text), "active": bool(mention_blocks)}

    # Layer 4: 划选正文片段
    quote_blocks: list[str] = []
    quoted_refs: list[str] = []
    selection_spans: list[tuple[str, str, int, int]] = []
    active_quote = ""
    for qi, qref in enumerate((references or [])[:4]):
        if not isinstance(qref, Mapping):
            continue
        selected = _selection_text(qref)
        quote = selected.strip()
        if quote:
            quoted_refs.append(quote)
            q_cid = str(qref.get("chapter_id") or chapter_id or "")
            q_ch = next((c for c in chapters if str(c.get("id") or "") == q_cid), None)
            bounds = _selection_bounds(qref, q_ch, selected) if q_ch else None
            if bounds and q_ch:
                selection_spans.append((q_cid, q_ch["revision_id"], *bounds))
            if (bounds and len(quoted_refs) == 1 and active_ch is not None and q_cid == str(active_ch["id"])
                    and str(active_ch.get("body") or "").count(quote) == 1):
                active_quote = quote
            quote_blocks.append(f"选区 #{qi+1}（《{(q_ch or {}).get('title') or '正文'}》 ID:{q_cid}）：\n{quote[:2500]}")
    q_text = "\n\n".join(quote_blocks)
    if q_text:
        layers.append("【L4 · 作者划选的正文片段】\n" + q_text)
    l4_item = {"layer": "划选正文", "label": f"{len(quote_blocks)} 处原文片段" if quote_blocks else "未划选", "chars": len(q_text), "active": bool(quote_blocks)}

    # Layer 5: 最新审稿（结构化投影为可读中文清单，杜绝残缺 JSON 污染上下文）
    rev_text = ""
    raw_rev_obj: Mapping[str, Any] | None = None
    if isinstance(audit_context, Mapping) and audit_context:
        raw_rev_obj = audit_context
    elif active_ch and f_kind == "chapter":
        rev = _read_latest_review_for_chapter(conn, pid, bid, str(active_ch["id"]), chapter=active_ch)
        if rev and isinstance(rev.get("data"), Mapping):
            raw_rev_obj = rev["data"]
    if isinstance(raw_rev_obj, Mapping):
        r_lines: list[str] = []
        r_status = str(raw_rev_obj.get("status") or raw_rev_obj.get("verdict") or "").strip()
        r_score = raw_rev_obj.get("score")
        r_head = str(raw_rev_obj.get("verdict_headline") or raw_rev_obj.get("summary") or "").strip()
        if r_status or r_score is not None or r_head:
            r_lines.append(f"审稿结论：{r_status or '待确认'}" + (f" · {r_score}分" if r_score is not None else "") + (f"｜{r_head[:180]}" if r_head else ""))
        for blk in (raw_rev_obj.get("blocking") or raw_rev_obj.get("checklist") or [])[:8]:
            if isinstance(blk, Mapping):
                bt = str(blk.get("title") or blk.get("category") or blk.get("issue") or "").strip()
                bd = str(blk.get("rewrite_directive") or blk.get("detail") or blk.get("suggestion") or "").strip()[:140]
                if bt or bd:
                    r_lines.append(f"- [{blk.get('severity') or '重点'}] {bt}：{bd}")
            elif isinstance(blk, str) and blk.strip():
                r_lines.append(f"- {blk.strip()[:160]}")
        for warn in (raw_rev_obj.get("warnings") or [])[:5]:
            if isinstance(warn, str) and warn.strip():
                r_lines.append(f"- [提示] {warn.strip()[:140]}")
        for iss in (raw_rev_obj.get("issues") or [])[:8]:
            if isinstance(iss, Mapping):
                r_lines.append(f"- {str(iss.get('title') or iss.get('category') or '问题')}：{str(iss.get('detail') or iss.get('suggestion') or '')[:140]}")
        rev_text = "\n".join(r_lines).strip() or _json_dumps(raw_rev_obj)[:1600]
    if rev_text:
        layers.append("【L5 · 本章最新编辑部审稿/质检意见】\n" + rev_text[:2200])
    l5_item = {"layer": "最新审稿", "label": "已带入审校问题清单" if rev_text else "暂无待修审稿", "chars": len(rev_text), "active": bool(rev_text)}

    # Layer 6: 历史对话（由新到旧按完整 (user, assistant) 问答对分级压缩：优先保最近 3 轮完整上下文，绝不截断最新一轮或拆散成单边 role 触发 Anthropic 400）
    history_messages: list[dict[str, Any]] = []
    if session_id:
        turns_desc = list(conn.execute(
            "SELECT content, reply FROM app_agent_chat_turn "
            "WHERE session_id=? AND project_id=? AND branch_id=? "
            "ORDER BY rowid DESC LIMIT 8",
            (session_id, pid, bid),
        ).fetchall())
        hist_budget = 4800
        used_hist = 0
        kept_pairs: list[tuple[str, str]] = []
        for idx_rev, t in enumerate(turns_desc):
            is_recent = idx_rev < 3
            u_cap = 1100 if is_recent else 180
            a_cap = 1300 if is_recent else 220
            u = str(t["content"] or "").strip()
            a = str(t["reply"] or "").strip()
            if not u or not a:
                continue
            u_s = u[:u_cap] + ("…" if len(u) > u_cap else "")
            a_s = a[:a_cap] + ("…" if len(a) > a_cap else "")
            pair_len = len(u_s) + len(a_s)
            if kept_pairs and (used_hist + pair_len > hist_budget):
                break
            kept_pairs.append((u_s, a_s))
            used_hist += pair_len
        for u_s, a_s in reversed(kept_pairs):
            history_messages.append({"role": "user", "content": u_s})
            history_messages.append({"role": "assistant", "content": a_s})
        l6_item = {
            "layer": "历史对话",
            "label": f"最近 {len(kept_pairs)} 轮上下文（由新到旧整对保留）" if kept_pairs else "首轮对话",
            "chars": sum(len(m["content"]) for m in history_messages),
            "active": bool(kept_pairs),
        }
    else:
        l6_item = {"layer": "历史对话", "label": "首轮对话", "chars": 0, "active": False}

    # Layer 0: 执行模式纪律 + 本书立项宪章 + 防剧透边界 + 动态文风红线 + 工具规范
    mode_rules = {
        "consult": (
            "当前运行模式：【问 · 只读咨询模式】。\n"
            "- 你拥有全书只读查阅权限（search_project / read_entity / read_chapter_text / query_world_ledger / run_quality_check），绝不修改任何数据。\n"
            "- 若作者提出需要落盘修改，请先给出精准方案，并提示作者将输入框右上角模式切换为「改」或「执行」。\n"
        ),
        "propose": (
            "当前运行模式：【改 · 提案审阅模式（默认）】。\n"
            "- 你拥有全项目完整读写权限，但所有写工具调用都只会生成「待确认修改对比提案卡片」，数据在作者点击确认前**尚未写入数据库**。\n"
            "- 凡是作者要求修改正文、调整大纲、增改设定卡、维护关系网/伏笔/时间线/Wiki/禁词，必须直接调用对应写工具产出可点击卡片，绝不只停留在口头建议！\n"
            "- ⛔ 严禁在回复中对作者说「已写入」「已直接落盘」「已修改完成」——必须明确告知「已生成修改对比提案卡片，请点击下方卡片上的『确认写入』按钮使其生效」。\n"
        ),
        "agent": (
            "当前运行模式：【执行 · 自动落盘模式（带一键撤销保护）】。\n"
            "- 低中风险操作（设定/大纲/新建章/局部改稿/台账等）将自动落盘并记录事务回滚快照；高风险操作（整章覆盖/删除/归档/大范围全书替换）仍强制生成待确认提案卡片（此时同样不可谎报已落盘）。\n"
            "- 动手修改前务必先核对准确 ID 与原文；绝不臆造未查证的 ID 或剧情；操作完成后用简洁中文汇报已完成的改动。\n"
        ),
    }[mode]

    # 读取本书立项红线宪章与当前章防剧透红线（让搭档与正文写手共享同一套红线，不再两张皮）
    charter_block = ""
    anti_spoiler_block = ""
    anti_spoiler_active = False
    anti_spoiler_label = ""
    try:
        from . import moyu_studio_ext as _mext_p
        ch_dict_p = _mext_p._read_project_charter(conn, pid, bid)
        if ch_dict_p:
            c_dir = _mext_p._build_charter_runtime_directive(ch_dict_p, task="partner")
            if c_dir:
                charter_block = c_dir[:650] + "\n"
    except Exception:
        pass
    if active_ch is not None:
        try:
            og_p = moyu_studio_outline.build_chapter_anti_spoiler_and_guide(conn, pid, bid, active_ch, chapters, bp)
            guard_parts: list[str] = []
            nb_p = og_p.get("next_chapter_boundary")
            next_title = str(nb_p.get("title") or "") if isinstance(nb_p, Mapping) else ""
            next_goal = str(nb_p.get("goal") or "") if isinstance(nb_p, Mapping) else ""
            has_next_boundary = bool(next_title or next_goal)
            has_sealed_climax = False
            if has_next_boundary:
                guard_parts.append(
                    f"【下一章防剧透红线】下章《{next_title}》规划：{next_goal[:180]}（写稿/改稿严禁抢跑下章剧情）。"
                )
            csg_p = og_p.get("current_stage_guidance")
            if isinstance(csg_p, Mapping) and csg_p.get("stage_name"):
                guard_parts.append(
                    f"【当前阶段配速】{csg_p.get('stage_name')}：{str(csg_p.get('overview') or '')[:220]}"
                )
            vta_p = og_p.get("volume_target_anchor")
            if isinstance(vta_p, Mapping) and (vta_p.get("main_target") or vta_p.get("climax_goal")):
                is_final_p = bool(
                    not csg_p
                    or csg_p.get("is_final_stage")
                    or int(csg_p.get("total_stages") or 1) <= 1
                    or int(csg_p.get("stage_index") or 1) >= int(csg_p.get("total_stages") or 1)
                )
                mt_txt = str(vta_p.get("main_target") or "").strip()[:200]
                cg_txt = str(vta_p.get("climax_goal") or "").strip()[:160]
                if mt_txt:
                    vta_line = f"【本卷主线目标】{mt_txt}"
                    if is_final_p and cg_txt:
                        vta_line += f"｜卷末高潮：{cg_txt}"
                    elif not is_final_p:
                        has_sealed_climax = True
                        vta_line += "（当前非末阶段，卷末高潮与末态快照已按防剧透红线暂封存）"
                    guard_parts.append(vta_line)
                elif cg_txt:
                    if is_final_p:
                        guard_parts.append(f"【本卷卷末高潮】{cg_txt}")
                    else:
                        has_sealed_climax = True
                        guard_parts.append("【本卷防剧透状态】当前非末阶段，卷末高潮与末态快照已按防剧透红线暂封存")
            vwg_p = str(og_p.get("volume_writing_guide") or "").strip()
            if vwg_p:
                guard_parts.append(f"【本卷写作指南】{vwg_p[:600]}")
            if guard_parts:
                anti_spoiler_block = "\n".join(guard_parts) + "\n"
            anti_spoiler_active = bool(has_next_boundary or has_sealed_climax)
            if has_next_boundary and has_sealed_climax:
                anti_spoiler_label = f"已开防剧透：护航下章《{next_title[:16] or '下章'}》边界 · 已封存卷末高潮"
            elif has_next_boundary:
                anti_spoiler_label = f"已开防剧透：禁止抢跑下章《{next_title[:16] or '下章'}》"
            elif has_sealed_climax:
                anti_spoiler_label = "已开防剧透：非末阶段已封存卷末高潮与末态快照"
        except Exception:
            pass

    voice_block = ""
    # consult 纯咨询及大纲/设定讨论不注入冗余正文改稿铁律；仅当焦点在章节正文或用户显式请求写/改/润/扩写正文时才注入
    wants_new_prose, wants_expand, wants_prose_cmd = _detect_partner_prose_intent(str(user_intent_hint or ""))
    wants_prose_touch = _is_chapter_focus or wants_prose_cmd
    proj_summary_s = str(proj_row["summary"] if proj_row else "")
    prof_platform_s = str(prof_row["platform"] if prof_row else "")
    prof_channel_s = str(prof_row["channel"] if prof_row else "")
    prof_tags_s = _json_loads(prof_row["tags_json"], []) if prof_row else []
    style_sampling_ctx = {
        "voice_profile": dict(vp_dict),
        "platform": prof_platform_s,
        "genre": proj_genre or str(bp.get("genre") or ""),
        "channel": prof_channel_s,
        "summary": proj_summary_s,
        "tags": prof_tags_s if isinstance(prof_tags_s, list) else [],
    }
    if mode != "consult" and wants_prose_touch:
        try:
            from . import moyu_studio_style
            style_task = "partner_continue" if wants_new_prose else "partner_prose_edit"
            style_dir = moyu_studio_style.build_writing_style_directive(
                task=style_task,
                voice_profile=vp_dict,
                platform=prof_platform_s,
                genre=style_sampling_ctx["genre"],
                channel=prof_channel_s,
                summary=proj_summary_s,
                tags=style_sampling_ctx["tags"],
                polish_mode="expand" if (wants_expand and not wants_new_prose) else "",
            )
            if style_dir:
                voice_block = style_dir + "\n"
        except Exception:
            if style_preset or banned_words:
                bw_str = "、".join(str(w) for w in banned_words[:40])[:240]
                voice_block = (
                    f"文风与禁词红线：{f'预设={style_preset}；' if style_preset else ''}"
                    f"{f'绝对禁用词={bw_str}' if bw_str else ''}\n"
                )

    if mode == "consult":
        core_disciplines = (
            "核心纪律：\n"
            "1. 全程简体中文，结论凝练直给，不编造不存在的设定；未知 ID 或原文先调 search_project / read_entity(kind=chapters_overview) / read_chapter_text 核实。\n"
            "2. 结合目录、宪章与前文给出可执行方案；大纲语义常识：「蓝星」=现代地球/平行中国，「熟悉剧本」=国内经典影视/小说（直呼真实书名与量化数据），10万字验证期仅是首卷前期节点，不可提前写完大结局。\n\n"
        )
    else:
        core_disciplines = (
            "核心纪律：\n"
            "1. 全程简体中文，不客套不编造设定；未知 ID 或原文先调 search_project / read_entity(kind=chapters_overview) / read_chapter_text 查实，遇错误或 missed_samples 立刻核查重试。\n"
            "2. 正文路由：局部改句用 edit_chapter_prose（old_text 原文摘取、绝不带行号；有【L4】只改选区）；空章首稿/续写用 manage_chapter(action=append_prose)；全章重写用 manage_chapter(action=replace_body)。\n"
            "3. 优先原生函数调用，兼容文本可用独立一行 <tool_call>{\"name\":\"工具名\",\"arguments\":{...}}</tool_call>。\n"
            "4. 严格执行作者指令（含「第 X 章」标题增删直改存储标题）；大纲语境：「蓝星」=现代地球、「熟悉剧本」=国内经典影视/小说（直呼真实作品与数据），按全书多卷控盘，不在10万字写结局。\n\n"
        )

    system_rules = (
        "你是「墨屿」长篇小说创作台的全项目 AI 创作搭档兼主编，熟悉整本书的大纲、正文、人物设定、状态台账、关系图谱、伏笔与时间线。\n"
        + mode_rules
        + charter_block
        + anti_spoiler_block
        + voice_block
        + core_disciplines
    )
    system_prompt = system_rules + "\n\n".join(layers)
    mode_cn = {"consult": "只读咨询", "propose": "安全提案", "agent": "自动执行(可撤销)"}[mode]
    l0_item = {
        "layer": "运行模式与纪律",
        "label": f"{mode_cn} · {'5 项只读工具' if mode == 'consult' else '12 项全项目工具'}",
        "chars": len(system_rules),
        "active": True,
    }
    summary_items = [l0_item, l1_item, l2_item, l3_item, l4_item, l5_item, l6_item]
    accounted_total = sum(int(x["chars"]) for x in summary_items)

    return {
        "system_prompt": system_prompt,
        "history_messages": history_messages,
        "summary_items": summary_items,
        "total_chars": accounted_total,
        "execution_mode": mode,
        "capabilities": partner_capabilities(),
        "focus_label": focus_label,
        "focus_kind": f_kind,
        "focus_id": f_id,
        "focus_volume_id": f_vol_id,
        "voice_block": voice_block,
        "anti_spoiler_active": anti_spoiler_active,
        "anti_spoiler_label": anti_spoiler_label,
        "style_sampling_ctx": style_sampling_ctx,
        "focus_detail": focus_detail,
        "active_chapter_id": str(active_ch["id"]) if active_ch else "",
        "quoted_refs": quoted_refs,
        "selection_spans": selection_spans,
        "active_quote": active_quote,
    }


# ---------------------------------------------------------------------------
# 4. 工具解析（兼容文本 <tool_call>）、提案记录与事务账本管理
# ---------------------------------------------------------------------------

def parse_tool_calls(text: str) -> tuple[str, list[dict[str, Any]]]:
    calls: list[dict[str, Any]] = []
    if not text:
        return "", calls

    def _collect(match: re.Match[str]) -> str:
        raw = match.group(1).strip()
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw).strip()
        parsed = None
        try:
            parsed = json.loads(raw)
        except Exception:
            m = re.search(r"\{.*\}", raw, re.DOTALL)
            if m:
                try:
                    parsed = json.loads(m.group(0))
                except Exception:
                    parsed = None
        if isinstance(parsed, dict) and parsed.get("name"):
            args = parsed.get("arguments")
            if not isinstance(args, dict):
                args = {k: v for k, v in parsed.items() if k != "name"}
            calls.append({"id": _short_uid("tc_"), "name": str(parsed["name"]).strip(), "arguments": args})
        elif raw:
            m_name = re.search(r'"name"\s*:\s*"([^"]+)"', raw)
            calls.append({
                "id": _short_uid("tc_"),
                "name": str(m_name.group(1)).strip() if m_name else "unknown_tool",
                "arguments": {},
                "raw_arguments": raw[:500],
                "arguments_parse_error": "tool_call JSON 解析失败（语法不完整或存在未转义换行）",
            })
        return ""

    clean_text = _TOOL_CALL_RE.sub(_collect, text)
    clean_text = re.sub(r"\n{3,}", "\n\n", clean_text).strip()
    return clean_text, calls


def _public_proposal_row(row: sqlite3.Row | None) -> dict[str, Any]:
    if row is None:
        return {}
    payload = _json_loads(row["payload_json"], {})
    result = _json_loads(row["result_json"], {})
    if row["kind"] == "chapter_op" and isinstance(payload, dict) and payload.get("action") == "update_meta":
        try:
            payload["diffs"] = _tools.chapter_meta_diffs(payload.get("changes"), payload.get("diffs"))
        except ValueError as exc:
            payload["diffs"] = [{"field": "error", "label": "无法确认写入", "before": "", "after": str(exc)}]
    return {
        "id": str(row["id"]),
        "session_id": str(row["session_id"]),
        "turn_id": str(row["turn_id"]),
        "kind": str(row["kind"]),
        "title": str(row["title"]),
        "summary": str(row["summary"]),
        "target_kind": str(row["target_kind"]),
        "target_id": str(row["target_id"]),
        "risk_level": str(payload.get("_risk_level") or "L1") if isinstance(payload, dict) else "L1",
        "payload": payload,
        "status": str(row["status"] or "pending"),
        "result": result,
        "tx_id": str(result.get("tx_id") or "") if isinstance(result, dict) else "",
        "created_at": str(row["created_at"] or ""),
        "updated_at": str(row["updated_at"] or ""),
    }


def _insert_proposal_from_prepared(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    session_id: str,
    turn_id: str,
    prepared: Mapping[str, Any],
    now_iso: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    prop_id = _short_uid("prop_")
    payload = dict(prepared.get("payload") or {})
    payload["_risk_level"] = str(prepared.get("risk_level") or "L1")
    payload["_tool_name"] = str(prepared.get("tool_name") or "")
    conn.execute(
        """
        INSERT INTO app_studio_partner_proposal
        (id, project_id, branch_id, session_id, turn_id, kind, title, summary,
         target_kind, target_id, payload_json, status, result_json, created_at, updated_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '{}', ?, ?)
        """,
        (
            prop_id, pid, bid, session_id, turn_id,
            str(prepared["kind"]), str(prepared["title"]), str(prepared["summary"]),
            str(prepared["target_kind"]), str(prepared["target_id"]),
            _json_dumps(payload), now_iso, now_iso,
        ),
    )
    return _public_proposal_row(conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (prop_id,)).fetchone())


def _create_tx_row(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    session_id: str,
    turn_id: str,
    mode: str,
    summary: str,
    now_iso: str,
) -> str:
    tx_id = _short_uid("tx_")
    conn.execute(
        """
        INSERT INTO app_studio_partner_tx
        (id, project_id, branch_id, session_id, turn_id, mode, summary, status, op_count, created_at, rolled_back_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, 'committed', 0, ?, '')
        """,
        (tx_id, pid, bid, session_id, turn_id, mode, summary[:400], now_iso),
    )
    return tx_id


def _append_tx_op(
    conn: sqlite3.Connection,
    tx_id: str,
    pid: str,
    bid: str,
    seq: int,
    prepared: Mapping[str, Any],
    before_snap: Mapping[str, Any],
    after_snap: Mapping[str, Any],
    now_iso: str,
    proposal_id: str = "",
) -> dict[str, Any]:
    op_id = _short_uid("op_")
    fingerprint = _tools.chapter_undo_fingerprint(conn, pid, bid, before_snap)
    after_snap = {**after_snap, "_undo_fingerprint": fingerprint}
    if proposal_id:
        after_snap["_proposal_id"] = proposal_id
    conn.execute(
        """
        INSERT INTO app_studio_partner_op
        (id, tx_id, project_id, branch_id, seq, tool_name, target_kind, target_id, action,
         risk_level, title, before_snapshot_json, after_snapshot_json, status, created_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?)
        """,
        (
            op_id, tx_id, pid, bid, seq,
            str(prepared.get("tool_name") or ""),
            str(prepared.get("target_kind") or ""),
            str(prepared.get("target_id") or ""),
            str(prepared.get("action") or ""),
            str(prepared.get("risk_level") or "L1"),
            str(prepared.get("title") or ""),
            _json_dumps(before_snap),
            _json_dumps(after_snap),
            now_iso,
        ),
    )
    conn.execute(
        "UPDATE app_studio_partner_tx SET op_count = op_count + 1 WHERE id=?",
        (tx_id,),
    )
    return {
        "id": op_id,
        "tx_id": tx_id,
        "seq": seq,
        "tool_name": str(prepared.get("tool_name") or ""),
        "target_kind": str(prepared.get("target_kind") or ""),
        "target_id": str(prepared.get("target_id") or ""),
        "action": str(prepared.get("action") or ""),
        "risk_level": str(prepared.get("risk_level") or "L1"),
        "title": str(prepared.get("title") or ""),
        "status": "applied",
        "created_at": now_iso,
    }


def _public_tx_rows(conn: sqlite3.Connection, pid: str, bid: str, session_id: str) -> list[dict[str, Any]]:
    tx_rows = conn.execute(
        "SELECT * FROM app_studio_partner_tx WHERE project_id=? AND branch_id=? AND session_id=? ORDER BY rowid ASC",
        (pid, bid, session_id),
    ).fetchall()
    if not tx_rows:
        return []
    op_rows = conn.execute(
        "SELECT id, tx_id, seq, tool_name, target_kind, target_id, action, risk_level, title, status, created_at "
        "FROM app_studio_partner_op WHERE project_id=? AND branch_id=? AND tx_id IN ("
        + ",".join("?" for _ in tx_rows)
        + ") ORDER BY seq ASC",
        (pid, bid, *[str(r["id"]) for r in tx_rows]),
    ).fetchall()
    ops_by_tx: dict[str, list[dict[str, Any]]] = {}
    for op in op_rows:
        ops_by_tx.setdefault(str(op["tx_id"]), []).append(dict(op))
    out: list[dict[str, Any]] = []
    for tx in tx_rows:
        tid = str(tx["id"])
        out.append({
            "id": tid,
            "session_id": str(tx["session_id"]),
            "turn_id": str(tx["turn_id"]),
            "mode": str(tx["mode"]),
            "summary": str(tx["summary"]),
            "status": str(tx["status"]),
            "op_count": int(tx["op_count"] or 0),
            "created_at": str(tx["created_at"]),
            "rolled_back_at": str(tx["rolled_back_at"] or ""),
            "ops": ops_by_tx.get(tid, []),
        })
    return out


def list_session_partner_bundle(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    session_id: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    rows = conn.execute(
        "SELECT * FROM app_studio_partner_proposal "
        "WHERE project_id=? AND branch_id=? AND session_id=? ORDER BY rowid ASC",
        (pid, bid, session_id),
    ).fetchall()
    proposals = [_public_proposal_row(r) for r in rows]
    transactions = _public_tx_rows(conn, pid, bid, session_id)
    turn_meta: dict[str, Any] = {}
    t_rows = conn.execute(
        "SELECT t.id AS turn_id, j.result_json "
        "FROM app_agent_chat_turn t JOIN app_ai_job j ON j.id = t.job_id "
        "WHERE t.project_id=? AND t.branch_id=? AND t.session_id=? ORDER BY t.rowid ASC",
        (pid, bid, session_id),
    ).fetchall()
    for tr in t_rows:
        res = _json_loads(tr["result_json"], {})
        if isinstance(res, dict) and res.get("mode") == "partner_stream":
            turn_meta[str(tr["turn_id"])] = {
                "reasoning": str(res.get("reasoning") or ""),
                "tool_events": res.get("tool_events") if isinstance(res.get("tool_events"), list) else [],
                "model": str(res.get("model") or ""),
                "focus_label": str(res.get("focus_label") or ""),
                "execution_mode": str(res.get("execution_mode") or "propose"),
                "tx_id": str(res.get("tx_id") or ""),
            }
    return {"ok": True, "proposals": proposals, "transactions": transactions, "turn_meta": turn_meta}


# ---------------------------------------------------------------------------
# 5. 安全提案确认写入、批量应用、放弃与一键回滚
# ---------------------------------------------------------------------------

def _require_writable_partner_history(
    conn: sqlite3.Connection, pid: str, bid: str, row: sqlite3.Row,
) -> None:
    """恢复的提案和撤销快照只能回看，不能重放。"""
    # 旧版移植会生成“表名 + UUID4”的编号，但无会话的记录没有只读标志。
    # 本机原生编号是 prop_ 或 tx_ 加 14 位，不能按缺会话一概拒绝。
    detached_copy = not row["session_id"] and re.fullmatch(
        r"app_studio_partner_(?:proposal|tx)_[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}", row["id"]
    )
    if str(row["status"]).startswith("restored_") or detached_copy:
        raise ValueError("从备份恢复的历史记录只读，请新建对话继续。")
    if not row["session_id"]:
        return
    session = conn.execute(
        "SELECT restored_read_only FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
        (row["session_id"], pid, bid),
    ).fetchone()
    if session is None or session["restored_read_only"]:
        raise ValueError("对话只读或已不存在，请新建对话继续。")


def _check_saved_selection(
    conn: sqlite3.Connection,
    service: Any,
    row: sqlite3.Row,
    payload: Mapping[str, Any],
    options: Mapping[str, Any] | None = None,
) -> None:
    """旧卡生成时可能没有限制写入范围。确认时只相信发出请求时存下的原文选区。"""
    kind = row["kind"]
    if not row["turn_id"] or not row["session_id"]:
        return  # 不属于对话的本机操作由原有的草稿版本核对保护。
    if kind not in {"prose_edits", "chapter_op"} and row["target_kind"] != "replace_across_book":
        return
    turn = conn.execute(
        "SELECT chapter_id, references_json, context_json FROM app_agent_chat_turn "
        "WHERE id=? AND session_id=? AND project_id=? AND branch_id=?",
        (row["turn_id"], row["session_id"], row["project_id"], row["branch_id"]),
    ).fetchone()
    message = "无法确认原选区，或本次修改超出选区。请重新选择原文并生成提案。"
    if turn is None:
        if str(row["turn_id"]).startswith("chatturn_"):
            raise ValueError(message)
        return  # 早期本机直接生成的操作未关联对话轮次。
    refs = _json_loads(turn["references_json"], None)
    context = _json_loads(turn["context_json"], None)
    if (not isinstance(refs, list) or not isinstance(context, Mapping)
            or context.get("quoted_manuscript", refs) != refs):
        raise ValueError(message)
    if not refs:
        return
    spans = []
    checked = dict(payload)
    if kind == "prose_edits":
        chapters = {ch["id"]: ch for ch in service.chapter_rows(conn)}
        for ref in refs:
            if not isinstance(ref, Mapping):
                raise ValueError(message)
            cid = str(ref.get("chapter_id") or turn["chapter_id"] or "")
            chapter = chapters.get(cid)
            selected = _selection_text(ref)
            bounds = _selection_bounds(ref, chapter, selected) if chapter and selected.strip() else None
            if not bounds or not chapter:
                raise ValueError(message)
            spans.append((cid, chapter["revision_id"], *bounds))
        checked["edits"] = _tools.selected_prose_edits(payload, options)
    prepared = {"kind": kind, "target_kind": row["target_kind"], "action": payload.get("action"), "payload": checked}
    if not _within_selection({"quoted_refs": refs, "selection_spans": spans}, prepared):
        raise ValueError(message)


def apply_partner_proposal(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    proposal_id: str,
    options: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    with _partner_project_scope(service, pid, bid, conn=conn), _partner_write_unit(conn):
        return _apply_partner_proposal_impl(conn, service, pid, bid, proposal_id, options=options)


def _apply_partner_proposal_impl(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    proposal_id: str,
    options: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    row = conn.execute(
        "SELECT * FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
        (proposal_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到这条修改提案")
    _require_writable_partner_history(conn, pid, bid, row)
    if row["status"] == "applied":
        return {"ok": True, "already_applied": True, "proposal": _public_proposal_row(row)}
    if row["status"] == "dismissed":
        raise ValueError("该提案已放弃，如需采纳请重新发起讨论")
    payload = _json_loads(row["payload_json"], {})
    if row["status"] == "pending":
        _check_saved_selection(conn, service, row, payload, options)
    claimed = conn.execute(
        "UPDATE app_studio_partner_proposal SET status='applying' "
        "WHERE id=? AND project_id=? AND branch_id=? AND status='pending'",
        (proposal_id, pid, bid),
    )
    if claimed.rowcount != 1:
        latest = conn.execute(
            "SELECT * FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
            (proposal_id, pid, bid),
        ).fetchone()
        if latest is not None and latest["status"] == "applied":
            return {"ok": True, "already_applied": True, "proposal": _public_proposal_row(latest)}
        raise ValueError("该提案正在处理中或状态已变化，请刷新后再试")

    kind = str(row["kind"])
    now_iso = service.now()
    result_info, before_snap, after_snap = _tools.execute_structured_operation(
        conn, service, pid, bid, kind, payload, now_iso, options=options
    )
    tx_id = _create_tx_row(
        conn, pid, bid, str(row["session_id"]), str(row["turn_id"]),
        "propose", str(row["title"]), now_iso,
    )
    _append_tx_op(
        conn, tx_id, pid, bid, 1,
        {
            "tool_name": str(payload.get("_tool_name") or kind),
            "target_kind": str(row["target_kind"]),
            "target_id": str(row["target_id"]),
            "action": str(payload.get("action") or payload.get("mode") or "apply"),
            "risk_level": str(payload.get("_risk_level") or "L1"),
            "title": str(row["title"]),
        },
        before_snap, after_snap, now_iso, proposal_id=proposal_id,
    )
    result_info["tx_id"] = tx_id
    conn.execute(
        "UPDATE app_studio_partner_proposal SET status='applied', result_json=?, updated_at=? WHERE id=?",
        (_json_dumps(result_info), now_iso, proposal_id),
    )
    updated_row = conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (proposal_id,)).fetchone()
    return {
        "ok": True,
        "tx_id": tx_id,
        "proposal": _public_proposal_row(updated_row),
        "result": result_info,
        "version": _read_state_version(conn, pid),
    }


def batch_apply_partner_proposals(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    proposal_ids: list[str],
) -> dict[str, Any]:
    with _partner_project_scope(service, pid, bid, conn=conn), _partner_write_unit(conn):
        return _batch_apply_partner_proposals_impl(conn, service, pid, bid, proposal_ids)


def _batch_apply_partner_proposals_impl(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    proposal_ids: list[str],
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    # 严格按传入顺序去重，防止同一提案 ID 被重复执行或造成批量回滚
    clean_ids = list(dict.fromkeys(str(x).strip() for x in proposal_ids if str(x).strip()))
    if not clean_ids:
        raise ValueError("请选择至少一条待应用提案")
    now_iso = service.now()
    rows = []
    seen_sids: set[str] = set()
    for prop_id in clean_ids:
        r = conn.execute(
            "SELECT * FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
            (prop_id, pid, bid),
        ).fetchone()
        if r is None or r["status"] != "pending":
            raise ValueError("部分提案已失效或已处理，本次未写入，请刷新核对。")
        if _json_loads(r["payload_json"], {}).get("_risk_level") not in {"L1", "L2"}:
            raise ValueError("高风险或风险等级不明的提案需要逐条确认，本次未批量写入。")
        rows.append(r)
        seen_sids.add(str(r["session_id"]))
    if len(seen_sids) != 1 or len({r["turn_id"] for r in rows}) != 1:
        raise ValueError("请分开确认不同轮次的提案。")
    for row in rows:
        _require_writable_partner_history(conn, pid, bid, row)
        _check_saved_selection(conn, service, row, _json_loads(row["payload_json"], {}))
    sess_id = str(rows[0]["session_id"])
    turn_id = str(rows[0]["turn_id"])
    tx_id = _create_tx_row(conn, pid, bid, sess_id, turn_id, "propose", f"批量确认 {len(rows)} 项改动", now_iso)
    applied_proposals: list[dict[str, Any]] = []
    for seq, row in enumerate(rows, start=1):
        prop_id = str(row["id"])
        lock_cur = conn.execute(
            "UPDATE app_studio_partner_proposal SET status='applying', updated_at=? WHERE id=? AND status='pending'",
            (now_iso, prop_id),
        )
        if lock_cur.rowcount != 1:
            raise ValueError("提案状态已变化，本次未批量写入。")
        kind = str(row["kind"])
        payload = _json_loads(row["payload_json"], {})
        result_info, before_snap, after_snap = _tools.execute_structured_operation(
            conn, service, pid, bid, kind, payload, now_iso
        )
        _append_tx_op(
            conn, tx_id, pid, bid, seq,
            {
                "tool_name": str(payload.get("_tool_name") or kind),
                "target_kind": str(row["target_kind"]),
                "target_id": str(row["target_id"]),
                "action": str(payload.get("action") or payload.get("mode") or "apply"),
                "risk_level": str(payload.get("_risk_level") or "L1"),
                "title": str(row["title"]),
            },
            before_snap, after_snap, now_iso, proposal_id=prop_id,
        )
        result_info["tx_id"] = tx_id
        conn.execute(
            "UPDATE app_studio_partner_proposal SET status='applied', result_json=?, updated_at=? WHERE id=?",
            (_json_dumps(result_info), now_iso, prop_id),
        )
        updated_r = conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (prop_id,)).fetchone()
        applied_proposals.append(_public_proposal_row(updated_r))
    return {
        "ok": True,
        "tx_id": tx_id,
        "applied_count": len(applied_proposals),
        "proposals": applied_proposals,
        "version": _read_state_version(conn, pid),
    }


def _op_proposal_id(op: sqlite3.Row) -> str:
    after = _json_loads(op["after_snapshot_json"], {})
    return str(after.get("_proposal_id") or "") if isinstance(after, Mapping) else ""


def _proposal_matches_op(proposal: sqlite3.Row, op: sqlite3.Row) -> bool:
    return bool(str(proposal["title"] or "").strip()) and all(
        str(op[key] or "") == str(proposal[key] or "")
        for key in ("target_kind", "target_id", "title")
    )


def _same_proposal_turn(proposal: sqlite3.Row, tx: sqlite3.Row) -> bool:
    return all(
        not (proposal[key] and tx[key]) or str(proposal[key]) == str(tx[key])
        for key in ("session_id", "turn_id")
    )


def _tx_proposal_candidates(
    conn: sqlite3.Connection, pid: str, bid: str, tx: sqlite3.Row,
) -> list[sqlite3.Row]:
    if tx["session_id"] and tx["turn_id"]:
        rows = conn.execute(
            "SELECT * FROM app_studio_partner_proposal "
            "WHERE project_id=? AND branch_id=? AND status='applied' AND session_id=? AND turn_id=?",
            (pid, bid, tx["session_id"], tx["turn_id"]),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM app_studio_partner_proposal "
            "WHERE project_id=? AND branch_id=? AND status='applied'",
            (pid, bid),
        ).fetchall()
    return [row for row in rows if _same_proposal_turn(row, tx)]


def _tx_proposal_owners(
    conn: sqlite3.Connection, pid: str, bid: str, tx: sqlite3.Row, ops: list[sqlite3.Row],
) -> set[str]:
    """以事务内记录为准确认提案归属；旧记录独立核对同轮同目标同标题的已采纳候选。"""
    if tx["mode"] != "propose":
        return set()
    markers = [(op, _op_proposal_id(op)) for op in ops]
    if any(prop_id for _, prop_id in markers):
        grouped: dict[str, list[sqlite3.Row]] = {}
        for op, prop_id in markers:
            if prop_id:
                grouped.setdefault(prop_id, []).append(op)
        owners: set[str] = set()
        for prop_id, matched in grouped.items():
            if len(matched) != 1:
                raise ValueError("事务与提案的归属存在歧义，已保留当前内容，本次未撤销。")
            pr = conn.execute(
                "SELECT * FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
                (prop_id, pid, bid),
            ).fetchone()
            if pr is None or pr["status"] != "applied":
                continue
            if not _same_proposal_turn(pr, tx) or not _proposal_matches_op(pr, matched[0]):
                raise ValueError("事务与提案的归属不一致，已保留当前内容，本次未撤销。")
            owners.add(prop_id)
        return owners

    candidates = _tx_proposal_candidates(conn, pid, bid, tx)
    owners = set()
    for op in ops:
        matched = [pr for pr in candidates if _proposal_matches_op(pr, op)]
        if len(matched) > 1:
            raise ValueError("无法唯一确认提案与事务的归属，已保留当前内容，本次未撤销。")
        if not matched:
            continue
        prop_id = str(matched[0]["id"])
        if prop_id in owners:
            raise ValueError("同一提案对应多项改动，归属存在歧义，已保留当前内容，本次未撤销。")
        owners.add(prop_id)
    return owners


def rollback_partner_tx(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    tx_id: str,
    *,
    expected_op_count: int | None = None,
    proposal_id: str = "",
) -> dict[str, Any]:
    with _partner_project_scope(service, pid, bid, conn=conn), _partner_write_unit(conn):
        return _rollback_partner_tx_impl(conn, service, pid, bid, tx_id, expected_op_count, proposal_id)


def _rollback_partner_tx_impl(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    tx_id: str,
    expected_op_count: int | None,
    proposal_id: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    tx = conn.execute(
        "SELECT * FROM app_studio_partner_tx WHERE id=? AND project_id=? AND branch_id=?",
        (tx_id, pid, bid),
    ).fetchone()
    if tx is None:
        raise LookupError("未找到该笔改动记录")
    _require_writable_partner_history(conn, pid, bid, tx)
    ops = conn.execute(
        "SELECT * FROM app_studio_partner_op WHERE tx_id=? AND project_id=? AND branch_id=? ORDER BY seq DESC",
        (tx_id, pid, bid),
    ).fetchall()
    owners: set[str] | None = None
    if proposal_id:
        owners = _tx_proposal_owners(conn, pid, bid, tx, ops)
        if proposal_id not in owners:
            raise ValueError("提案与事务的归属不一致，已保留当前内容，本次未撤销。")
    if expected_op_count is not None and (
        type(expected_op_count) is not int or expected_op_count != tx["op_count"]
    ):
        raise ValueError(f"本批共 {tx['op_count']} 项改动，请刷新后核对整批内容再撤销。")
    if tx["status"] == "rolled_back":
        return {"ok": True, "already_rolled_back": True, "tx_id": tx_id, "version": _read_state_version(conn, pid)}
    if not ops or len(ops) != tx["op_count"]:
        raise ValueError("撤销记录不完整，为保护现稿已停止操作。")
    if owners is None:
        owners = _tx_proposal_owners(conn, pid, bid, tx, ops)
    now_iso = service.now()
    for op in ops:
        snap = _json_loads(op["before_snapshot_json"], {})
        if not isinstance(snap, Mapping) or not snap.get("kind") or op["status"] != "applied":
            raise ValueError("撤销记录不完整，为保护现稿已停止操作。")
        after = _json_loads(op["after_snapshot_json"], {})
        if not isinstance(after, Mapping) or not after.get("_undo_fingerprint"):
            raise ValueError("旧记录缺少写入后的版本信息，无法安全撤销，已保留当前内容。")
        current = _tools.chapter_undo_fingerprint(conn, pid, bid, snap)
        if current != after["_undo_fingerprint"]:
            raise ValueError("相关内容在写入后有新改动，已保留当前内容，本次未撤销。")
        _tools.rollback_single_snapshot(conn, service, pid, bid, snap, now_iso)
        conn.execute("UPDATE app_studio_partner_op SET status='rolled_back' WHERE id=?", (op["id"],))

    conn.execute(
        "UPDATE app_studio_partner_tx SET status='rolled_back', rolled_back_at=? WHERE id=?",
        (now_iso, tx_id),
    )
    for prop_id in owners:
        conn.execute(
            "UPDATE app_studio_partner_proposal SET status='rolled_back', updated_at=? "
            "WHERE id=? AND project_id=? AND branch_id=? AND status='applied'",
            (now_iso, prop_id, pid, bid),
        )
    return {
        "ok": True,
        "tx_id": tx_id,
        "rolled_back_ops": len(ops),
        "version": _read_state_version(conn, pid),
    }


def rollback_partner_proposal(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    proposal_id: str,
) -> dict[str, Any]:
    with _partner_project_scope(service, pid, bid, conn=conn):
        return _rollback_partner_proposal_impl(conn, service, pid, bid, proposal_id)


def _rollback_partner_proposal_impl(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    proposal_id: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    row = conn.execute(
        "SELECT id, status, result_json, session_id FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
        (proposal_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到该提案")
    _require_writable_partner_history(conn, pid, bid, row)
    if row["status"] == "rolled_back":
        return {"ok": True, "already_rolled_back": True, "proposal_id": proposal_id}
    if row["status"] != "applied":
        raise ValueError("该提案尚未确认写入，无法撤销。")
    res = _json_loads(row["result_json"], {})
    tx_id = str(res.get("tx_id") or "") if isinstance(res, dict) else ""
    if not tx_id:
        raise ValueError("该提案缺少可撤销的事务快照记录（可能为旧版本写入）")
    rb = rollback_partner_tx(conn, service, pid, bid, tx_id, expected_op_count=1, proposal_id=proposal_id)
    updated = conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (proposal_id,)).fetchone()
    return {**rb, "proposal": _public_proposal_row(updated)}


def dismiss_partner_proposal(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    proposal_id: str,
    now_iso: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    row = conn.execute(
        "SELECT * FROM app_studio_partner_proposal WHERE id=? AND project_id=? AND branch_id=?",
        (proposal_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到这条修改提案")
    _require_writable_partner_history(conn, pid, bid, row)
    if row["status"] == "dismissed":
        return {"ok": True, "proposal": _public_proposal_row(row)}
    if row["status"] == "applied":
        raise ValueError("该提案已确认写入，如需还原请点击「撤销」")
    # 旧页的放弃按钮不能改写已撤销的历史或正在处理的提案。
    changed = conn.execute(
        "UPDATE app_studio_partner_proposal SET status='dismissed', updated_at=? "
        "WHERE id=? AND project_id=? AND branch_id=? AND status='pending'",
        (now_iso, proposal_id, pid, bid),
    )
    if changed.rowcount != 1:
        raise ValueError("提案状态已变化，请刷新后核对，本次未放弃。")
    updated = conn.execute("SELECT * FROM app_studio_partner_proposal WHERE id=?", (proposal_id,)).fetchone()
    return {"ok": True, "proposal": _public_proposal_row(updated)}


# ---------------------------------------------------------------------------
# 6. 会话与消息管理
# ---------------------------------------------------------------------------

def ensure_chat_session(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    session_id: str = "",
    initial_title: str = "新对话",
) -> dict[str, Any]:
    if session_id:
        row = conn.execute(
            "SELECT * FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
            (session_id, pid, bid),
        ).fetchone()
        if row is not None:
            if row["restored_read_only"]:
                raise ValueError("备份恢复的对话仅供回看，请新建对话继续。")
            return {
                "id": str(row["id"]),
                "project_id": str(row["project_id"]),
                "branch_id": str(row["branch_id"]),
                "title": str(row["title"]),
                "created_at": str(row["created_at"]),
                "updated_at": str(row["updated_at"]),
                "restored_read_only": bool(row["restored_read_only"]),
            }
        raise ValueError("该对话已不存在，请刷新历史或新建对话。")
    new_id = service.uid("chat_")
    req_id = service.uid("req_")
    now_iso = service.now()
    title = (str(initial_title or "新对话").strip() or "新对话")[:36]
    conn.execute(
        "INSERT INTO app_agent_chat_session(id,project_id,branch_id,title,request_id,created_at,updated_at,restored_read_only) "
        "VALUES(?,?,?,?,?,?,?,0)",
        (new_id, pid, bid, title, req_id, now_iso, now_iso),
    )
    return {
        "id": new_id,
        "project_id": pid,
        "branch_id": bid,
        "title": title,
        "created_at": now_iso,
        "updated_at": now_iso,
        "restored_read_only": False,
    }


def rename_partner_session(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    session_id: str,
    title: str,
    now_iso: str,
) -> dict[str, Any]:
    clean = str(title or "").strip()[:80]
    if not clean:
        raise ValueError("对话标题不能为空")
    row = conn.execute(
        "SELECT id, restored_read_only FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
        (session_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到该对话会话")
    if row["restored_read_only"]:
        raise ValueError("历史恢复对话为只读，无法重命名")
    conn.execute("UPDATE app_agent_chat_session SET title=?, updated_at=? WHERE id=?", (clean, now_iso, session_id))
    updated = conn.execute("SELECT * FROM app_agent_chat_session WHERE id=?", (session_id,)).fetchone()
    return {
        "ok": True,
        "session": {
            "id": str(updated["id"]),
            "project_id": str(updated["project_id"]),
            "branch_id": str(updated["branch_id"]),
            "title": str(updated["title"]),
            "created_at": str(updated["created_at"]),
            "updated_at": str(updated["updated_at"]),
            "restored_read_only": bool(updated["restored_read_only"]),
        },
    }


# Streamed turns have no job row until the last fragment is persisted.
# A database write lock protects the initial handoff, never the network call.
_reply_lock = threading.Lock()
_active_replies: set[tuple[str, str, str]] = set()


# Use the session supplied when sending, even if a new chat acquires an ID later.
_StreamKey = tuple[str, str, str, str]
_streams: dict[_StreamKey, threading.Event] = {}
_early_stops: dict[_StreamKey, float] = {}


def partner_stream_key(service: Any, pid: str, bid: str, data: Mapping[str, Any]) -> _StreamKey:
    sid, rid = data.get("session_id", ""), data.get("request_id")
    if not isinstance(sid, str) or not isinstance(rid, str) or not rid:
        raise ValueError("请指定本次回复的会话和请求编号。")
    if sid:
        service.checked_id(sid, "session_id")
    return pid, bid, sid, service.checked_id(rid, "request_id")


def _expire_stops() -> None:
    now = time.monotonic()
    while _early_stops:
        first = next(iter(_early_stops))
        if _early_stops[first] > now:
            break
        del _early_stops[first]


@contextmanager
def register_partner_stream(key: _StreamKey | None, *, event: threading.Event | None = None):
    if event is None:
        event = threading.Event()
    if key is None:  # Older callers can still disconnect without sending an ID.
        yield event
        return
    with _reply_lock:
        _expire_stops()
        if key in _streams:
            raise ValueError("本次回复正在处理，请勿重复发送。")
        if _early_stops.pop(key, None) is not None:
            event.set()
        _streams[key] = event
    try:
        yield event
    finally:
        with _reply_lock:
            del _streams[key]


def cancel_partner_stream(key: _StreamKey, *, before_headers: bool) -> dict[str, str]:
    # The two local HTTP requests can reach different handler threads out of order.
    # Remember only an early ID for a bounded time, never a prompt or a manuscript.
    status = "not_active"
    with _reply_lock:
        _expire_stops()
        event = _streams.get(key)
        if event is not None:
            event.set()
            status = "signaled"
        elif before_headers and (key in _early_stops or len(_early_stops) < 256):
            _early_stops.setdefault(key, time.monotonic() + 30)
            status = "queued"
    return {"status": status, "session_id": key[2], "request_id": key[3]}


@contextmanager
def _reserve_reply(pid: str, bid: str, session_id: str):
    key = (pid, bid, session_id)
    with _reply_lock:
        if key in _active_replies:
            raise ValueError("助手正在回复，请等待当前回复完成。")
        _active_replies.add(key)
    try:
        yield
    finally:
        with _reply_lock:
            _active_replies.discard(key)


def _check_chat_deletion(conn: sqlite3.Connection, pid: str, bid: str, session_id: str) -> None:
    with _reply_lock:
        streaming = (pid, bid, session_id) in _active_replies
    if streaming or conn.execute(
        "SELECT 1 FROM app_agent_chat_turn t JOIN app_ai_job j ON j.id=t.job_id "
        "WHERE t.session_id=? AND t.project_id=? AND t.branch_id=? AND j.status IN ('queued','running')",
        (session_id, pid, bid),
    ).fetchone():
        raise ValueError("助手正在回复，请先停止或等待回复完成再删除。")


def delete_partner_session(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    session_id: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    row = conn.execute(
        "SELECT id, restored_read_only FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?",
        (session_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到该对话会话")
    if int(row["restored_read_only"] or 0):
        raise ValueError("从备份恢复的历史对话为只读记录，不能删除")
    _check_chat_deletion(conn, pid, bid, session_id)
    tx_ids = [str(r["id"]) for r in conn.execute("SELECT id FROM app_studio_partner_tx WHERE session_id=? AND project_id=? AND branch_id=?", (session_id, pid, bid)).fetchall()]
    for tid in tx_ids:
        conn.execute("DELETE FROM app_studio_partner_op WHERE tx_id=? AND project_id=? AND branch_id=?", (tid, pid, bid))
    conn.execute("DELETE FROM app_studio_partner_tx WHERE session_id=? AND project_id=? AND branch_id=?", (session_id, pid, bid))
    conn.execute("DELETE FROM app_studio_partner_proposal WHERE session_id=? AND project_id=? AND branch_id=?", (session_id, pid, bid))
    conn.execute("DELETE FROM app_agent_chat_action WHERE session_id=? AND project_id=? AND branch_id=?", (session_id, pid, bid))
    conn.execute("DELETE FROM app_agent_chat_turn WHERE session_id=? AND project_id=? AND branch_id=?", (session_id, pid, bid))
    conn.execute("DELETE FROM app_agent_chat_session WHERE id=? AND project_id=? AND branch_id=?", (session_id, pid, bid))
    return {"ok": True, "deleted": session_id}


def delete_partner_turn(
    conn: sqlite3.Connection,
    pid: str,
    bid: str,
    turn_id: str,
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    base_id = str(turn_id or "").strip()
    for suffix in ("_user", "_assistant"):
        if base_id.endswith(suffix):
            base_id = base_id[:-len(suffix)]
    row = conn.execute(
        "SELECT t.id, t.session_id, s.restored_read_only "
        "FROM app_agent_chat_turn t "
        "LEFT JOIN app_agent_chat_session s ON s.id = t.session_id "
        "WHERE t.id=? AND t.project_id=? AND t.branch_id=?",
        (base_id, pid, bid),
    ).fetchone()
    if row is None:
        raise LookupError("未找到该条对话轮次")
    if int(row["restored_read_only"] or 0):
        raise ValueError("从备份恢复的历史对话为只读记录，不能删除单轮记录")
    _check_chat_deletion(conn, pid, bid, str(row["session_id"]))
    tx_ids = [str(r["id"]) for r in conn.execute("SELECT id FROM app_studio_partner_tx WHERE turn_id=? AND project_id=? AND branch_id=?", (base_id, pid, bid)).fetchall()]
    for tid in tx_ids:
        conn.execute("DELETE FROM app_studio_partner_op WHERE tx_id=? AND project_id=? AND branch_id=?", (tid, pid, bid))
    conn.execute("DELETE FROM app_studio_partner_tx WHERE turn_id=? AND project_id=? AND branch_id=?", (base_id, pid, bid))
    conn.execute("DELETE FROM app_studio_partner_proposal WHERE turn_id=? AND project_id=? AND branch_id=?", (base_id, pid, bid))
    conn.execute("DELETE FROM app_agent_chat_action WHERE turn_id=? AND project_id=? AND branch_id=?", (base_id, pid, bid))
    conn.execute("DELETE FROM app_agent_chat_turn WHERE id=? AND project_id=? AND branch_id=?", (base_id, pid, bid))
    return {"ok": True, "deleted_turn_id": base_id, "session_id": str(row["session_id"])}


# ---------------------------------------------------------------------------
# 7. 持久化完成轮次
# ---------------------------------------------------------------------------

def _persist_partner_turn(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    session_id: str,
    turn_id: str,
    request_id: str,
    user_content: str,
    reply_text: str,
    reasoning_text: str,
    tool_events: list[dict[str, Any]],
    references: list[Any],
    chapter_id: str,
    focus_label: str,
    model_name: str,
    now_iso: str,
    *,
    execution_mode: str = "propose",
    tx_id: str = "",
    include_chapter: bool = True,
    turn_status: str = "success",
    error_text: str | None = None,
    actual_prompt_chars: int = 0,
    elapsed_ms: int = 0,
    recorded_run_id: str = "",
    output_limit: int = 8192,
) -> dict[str, str]:
    job_id = service.uid("job_")
    ai_run_id = recorded_run_id or service.uid("run_")
    req_hash = hashlib.sha256(f"{session_id}:{request_id}:{user_content}".encode("utf-8")).hexdigest()
    result_payload = {
        "mode": "partner_stream",
        "execution_mode": execution_mode,
        "tx_id": tx_id,
        "text": reply_text,
        "reasoning": reasoning_text,
        "tool_events": tool_events,
        "model": model_name,
        "focus_label": focus_label,
        "complete": turn_status == "success",
        "completion_state": "complete" if turn_status == "success" else turn_status,
    }
    ctx_payload: dict[str, Any] = {
        "project_materials_included": True,
        "chapter_context_included": bool(chapter_id and include_chapter),
        "quoted_manuscript": references,
        "focus_label": focus_label,
        "execution_mode": execution_mode,
        "_agent_chat": {"chat_session_id": session_id, "chat_turn_id": turn_id},
    }
    if chapter_id:
        ctx_payload["current_chapter"] = {"id": chapter_id}
    consent_data = {
        "author_review_required": execution_mode != "agent",
        "task": "assistant_chat",
        "source": "partner_stream",
        "execution_mode": execution_mode,
        "focus_label": focus_label,
    }
    tool_calls_json = _json_dumps([ev.get("name") for ev in tool_events if isinstance(ev, Mapping)])
    # Attach the turn to its final real request, keeping tool metadata and usage
    # without generating a second charge for persisting the conversation.
    if recorded_run_id:
        run = conn.execute(
            "SELECT consent_json FROM ai_run WHERE id=? AND project_id=? AND branch_id=?",
            (recorded_run_id, pid, bid),
        ).fetchone()
        if run is None:
            raise ValueError("未找到本次对话的模型调用记录。")
        metadata = {**_json_loads(run["consent_json"], {}), **consent_data}
        conn.execute(
            "UPDATE ai_run SET consent_json=?,tool_calls_json=? WHERE id=?",
            (_json_dumps(metadata), tool_calls_json, recorded_run_id),
        )
    else:
        hash_fn = getattr(service, "hash_text", lambda s: hashlib.sha256(str(s).encode("utf-8")).hexdigest())
        ai_mode = "offline" if model_name in {"", "offline", "本机离线助手"} else "provider"
        prompt_chars = int(actual_prompt_chars) if actual_prompt_chars > 0 else len(user_content)
        completion_chars = len(reply_text)
        def _mix_tok(n_chars: int, txt: str = "") -> int:
            if txt:
                na = sum(1 for c in txt if ord(c) > 127)
                return max(1, int(round(na * 0.72 + (len(txt) - na) * 0.28)))
            return max(1, int(round(n_chars * 0.62)))
        est_p = _mix_tok(prompt_chars)
        est_c = _mix_tok(completion_chars, reply_text)
        token_data = {
            "prompt_chars": prompt_chars,
            "estimated_prompt_tokens": est_p,
            "completion_chars": completion_chars,
            "estimated_completion_tokens": est_c,
            "estimated_total_tokens": est_p + est_c,
            "estimator": "partner_mixed_cjk_estimate",
        }
        conn.execute(
            "INSERT INTO ai_run("
            "  id, project_id, branch_id, mode, provider, model, model_snapshot, "
            "  system_prompt_hash, prompt_hash, input_hash, output_hash, "
            "  sampling_json, tool_calls_json, seed, started_at, ended_at, "
            "  status, error, context_item_ids_json, token_json, latency_ms, "
            "  cost_json, author_decision, consent_json"
            ") VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                ai_run_id, pid, bid, ai_mode, ai_mode, model_name or "partner", model_name or "",
                hash_fn("partner_stream_system"), req_hash, hash_fn(_json_dumps(ctx_payload)),
                hash_fn(reply_text) if reply_text else None,
                _json_dumps({"max_tokens": output_limit, "response_format": "text"}),
                tool_calls_json,
                None, now_iso, now_iso, turn_status, error_text, "[]", _json_dumps(token_data), max(0, int(elapsed_ms)), "{}",
                "accepted", _json_dumps(consent_data),
            ),
        )
    job_cols = [r["name"] for r in conn.execute("PRAGMA table_info(app_ai_job)").fetchall()]
    row_map: dict[str, Any] = {
        "id": job_id, "project_id": pid, "branch_id": bid, "ai_run_id": ai_run_id,
        "task": "assistant_chat", "chapter_id": chapter_id if chapter_id else None,
        "instruction": user_content[:4000], "context_json": _json_dumps(ctx_payload),
        "response_format": "text", "max_tokens": output_limit, "status": turn_status,
        "attempt": 1, "retry_of": None, "cancel_requested": 0, "error": error_text,
        "result_json": _json_dumps(result_payload),
        "created_at": now_iso, "started_at": now_iso, "finished_at": now_iso, "updated_at": now_iso,
    }
    use_cols = [c for c in job_cols if c in row_map]
    conn.execute(
        f"INSERT INTO app_ai_job({','.join(use_cols)}) VALUES({','.join('?' for _ in use_cols)})",
        tuple(row_map[c] for c in use_cols),
    )
    conn.execute(
        "INSERT INTO app_agent_chat_turn VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            turn_id, pid, bid, session_id, request_id, req_hash, user_content,
            _json_dumps(references), chapter_id if chapter_id else None, "{}",
            _json_dumps(ctx_payload), job_id, reply_text, turn_status, now_iso, now_iso,
        ),
    )
    cur_sess = conn.execute("SELECT title FROM app_agent_chat_session WHERE id=?", (session_id,)).fetchone()
    next_title = user_content.strip().splitlines()[0][:32] if (cur_sess and cur_sess["title"] == "新对话") else (cur_sess["title"] if cur_sess else "新对话")
    conn.execute("UPDATE app_agent_chat_session SET title=?, updated_at=? WHERE id=?", (next_title or "灵感讨论", now_iso, session_id))
    return {"job_id": job_id, "created_at": now_iso}


# ---------------------------------------------------------------------------
# 8. 真流式思考与工具过滤代理
# ---------------------------------------------------------------------------

class _PartnerStreamTraceProxy:
    def __init__(
        self,
        inner: Any,
        on_reasoning: Callable[[str], None],
        *,
        thinking_disabled: bool = False,
        secret: str = "",
    ) -> None:
        from . import moyu_provider as _mp
        self._inner = inner
        self._on_reasoning = on_reasoning
        self._thinking_disabled = bool(thinking_disabled)
        self._secret = str(secret or "")
        self._redactor = _mp._SecretStream(self._secret)
        self.reasoning_full = ""
        self._seen_len = 0

    def append_thinking(self, piece: str, *, mode: str = "streaming", cumulative: bool = False) -> None:
        if self._thinking_disabled:
            return
        if piece:
            if cumulative:
                delta = piece[self._seen_len:] if len(piece) > self._seen_len else ""
                self._seen_len = len(piece)
                safe_delta = delta.replace(self._secret, "[已隐藏密钥]") if (self._secret and delta) else delta
            else:
                safe_delta = self._redactor.feed(piece)
            if safe_delta:
                self.reasoning_full += safe_delta
                try:
                    self._on_reasoning(safe_delta)
                except Exception:
                    pass
        if self._inner is not None:
            try:
                self._inner.append_thinking(piece, mode=mode, cumulative=cumulative)
            except Exception:
                pass

    def flush_thinking(self) -> None:
        if self._thinking_disabled:
            return
        tail = self._redactor.feed("", final=True)
        if tail:
            self.reasoning_full += tail
            try:
                self._on_reasoning(tail)
            except Exception:
                pass

    def append_output(self, piece: str) -> None:
        if self._inner is not None:
            try:
                self._inner.append_output(piece)
            except Exception:
                pass

    def __getattr__(self, name: str) -> Any:
        if self._inner is not None:
            return getattr(self._inner, name)
        return lambda *a, **k: None


class _ToolTagStreamFilter:
    """流式输出过滤器：屏蔽兼容模式下的 <tool_call>...</tool_call> 文本块不闪现给作者。"""

    def __init__(self, emit_token: Callable[[str], None]) -> None:
        self._emit = emit_token
        self.received_text = False
        self._buf = ""
        self._in_tag = False
        self._closed = False
        self._lock = threading.Lock()

    def on_chunk(self, chunk: dict[str, Any]) -> None:
        with self._lock:
            if not self._closed and chunk.get("text"):
                self.received_text = True
                self.feed(str(chunk["text"]))

    def close(self) -> None:
        with self._lock:
            self._closed = True

    def feed(self, piece: str) -> None:
        if not piece:
            return
        self._buf += piece
        while self._buf:
            if self._in_tag:
                end_idx = self._buf.lower().find("</tool_call>")
                if end_idx >= 0:
                    self._buf = self._buf[end_idx + len("</tool_call>"):]
                    self._in_tag = False
                    continue
                if len(self._buf) > 40000:
                    self._buf = ""
                return
            low = self._buf.lower()
            start_idx = low.find("<tool_call>")
            if start_idx >= 0:
                if start_idx > 0:
                    self._emit(self._buf[:start_idx])
                self._buf = self._buf[start_idx + len("<tool_call>"):]
                self._in_tag = True
                continue
            hold = 0
            tag = "<tool_call>"
            for k in range(min(len(tag) - 1, len(low)), 0, -1):
                if low.endswith(tag[:k]):
                    hold = k
                    break
            ready = self._buf[:-hold] if hold else self._buf
            if ready:
                self._emit(ready)
            self._buf = self._buf[-hold:] if hold else ""
            return

    def flush(self) -> None:
        if not self._in_tag and self._buf:
            self._emit(self._buf)
        self._buf = ""


# ---------------------------------------------------------------------------
# 9. 干净诚实的离线模式（彻底移除假武侠硬编码数据与盲弹提案）
# ---------------------------------------------------------------------------

def _offline_compact_quote(text: str) -> str:
    """只生成可对照的局部精简建议，不把离线说明拼入作者正文。"""
    compact = re.sub(r"再一次(?!性)", "再次", text).replace("在这个时候", "此时").replace("在那个时候", "那时")
    return re.sub(
        r"^把([\u4e00-\u9fff]{1,8})(写|画|放|留|挂|贴|刻|摆)在(这里|那里)([。！!]?)$",
        r"在\3\2\1\4", compact,
    )


def _offline_partner_turn(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    session_id: str,
    turn_id: str,
    user_content: str,
    ctx: Mapping[str, Any],
    emit: Callable[[str, dict[str, Any]], None],
    *, cancel_event: threading.Event | None = None,
) -> tuple[str, str, list[dict[str, Any]], list[dict[str, Any]]]:
    def stopped() -> bool:
        return cancel_event is not None and cancel_event.is_set()

    tool_events: list[dict[str, Any]] = []
    if stopped():
        return "", "", tool_events, []
    call_id = _short_uid("tc_")
    emit("tool_start", {"call_id": call_id, "name": "search_project", "label": "检索全书真实资料", "args_preview": user_content[:24]})
    if stopped():
        return "", "", tool_events, []
    s_res = _tools.execute_read_tool(conn, service, pid, bid, "search_project", {"query": user_content[:24], "limit": 6}, ctx["active_chapter_id"])
    ev = {"call_id": call_id, "name": "search_project", "label": "检索全书真实资料", "ok": True, "summary": s_res["summary"]}
    tool_events.append(ev)
    emit("tool_end", ev)

    if stopped():
        return "", "", tool_events, []
    hits = (s_res.get("result") or {}).get("hits") or []
    hit_lines = "\n".join(f"- **{h['title']}**（{h['kind']}）：{h['snippet'][:70]}" for h in hits[:4])

    proposals: list[dict[str, Any]] = []
    quote = str(ctx.get("active_quote") or "")
    if (quote and ctx["execution_mode"] in {"propose", "agent"}
            and re.search(r"(?:改|写|变)[得的]?(?:更|再|稍微)?紧凑|精简|缩短|压缩", user_content)
            and not _NO_WRITE_DISCUSSION_RE.search(user_content)
            and not _PURE_ANALYSIS_ONLY_RE.search(user_content)):
        refined = _offline_compact_quote(quote)
        if refined != quote:
            prepared = _tools.prepare_write_operation(
                conn, service, pid, bid, "edit_chapter_prose",
                {
                    "chapter_id": ctx["active_chapter_id"],
                    "summary": f"本地规则精简选区（{len(quote)} 字 → {len(refined)} 字）",
                    "edits": [{"old_text": quote, "new_text": refined, "reason": "离线精简建议，请核对语义与语气。"}],
                },
                ctx["active_chapter_id"], ctx["focus_kind"], ctx["focus_id"], ctx["focus_volume_id"],
            )
            if prepared.get("ok") and _within_selection(ctx, prepared):
                try:
                    with _partner_write_unit(conn, cancel_event=cancel_event):
                        prop = _insert_proposal_from_prepared(conn, pid, bid, session_id, turn_id, prepared, service.now())
                except _PartnerWriteCanceled:
                    return "", "", tool_events, []
                proposals.append(prop)
                emit("proposal", {"proposal": prop})
    outcome = (
        "已按本地规则生成 1 份精简建议，未改动正文，请核对后再采纳。"
        if proposals else "本次仅检索本地资料，未改动正文，也未生成改稿提案。"
    )
    reply = (
        f"本次使用本机离线模式。已结合你的当前焦点「**{ctx['focus_label']}**」完成本地检索：\n\n"
        + (f"**全书相关条目**：\n{hit_lines}\n\n" if hit_lines else "暂未在全书资料中检索到直接匹配条目。\n\n")
        + outcome + "\n\n"
        + "> 请在输入框下方选择已连接的模型，或在右上角「··· → 模型与风格设置」中配置模型后，即可使用全项目读写、局部改稿与自动执行功能。"
    )
    for i in range(0, len(reply), 36):
        if stopped():
            break
        emit("token", {"delta": reply[i:i + 36]})
        time.sleep(0.005)
    return reply, "", tool_events, proposals


def _looks_like_unsupported_tools_error(exc: Exception) -> bool:
    status = getattr(exc, "http_status", None)
    if status not in {400, 422}:
        return False
    detail = str(getattr(exc, "provider_detail", "") or str(exc)).lower()
    if any(k in detail for k in (
        "max_tokens", "max_completion_tokens", "max_output_tokens", "context_length",
        "stream_options", "include_usage", "thinking", "reasoning_effort", "reasoning.effort", "enable_thinking",
    )):
        return False
    return bool(re.search(r"\b(?:tools?|tool_choice|tool_calls?|functions?|function_call)\b", detail))


def _partner_exc_err_blob(exc: Exception) -> str:
    detail = str(getattr(exc, "provider_detail", "") or "").strip()
    base = str(exc or "").strip()
    if detail and detail not in base:
        return f"{base} | detail: {detail}" if base else detail
    return base or detail


def _partner_is_stream_options_error(exc: Exception) -> bool:
    status = getattr(exc, "http_status", None)
    if status not in {400, 422, None}:
        return False
    return bool(re.search(
        r"stream_options|include_usage",
        _partner_exc_err_blob(exc),
        flags=re.IGNORECASE,
    ))


def _partner_is_thinking_param_error(exc: Exception) -> bool:
    status = getattr(exc, "http_status", None)
    if status not in {400, 422, None}:
        return False
    s = _partner_exc_err_blob(exc)
    has_field = bool(re.search(
        r"thinking|reasoning_effort|reasoning\.effort|enable_thinking|['\"]reasoning['\"]|\breasoning\b",
        s,
        flags=re.IGNORECASE,
    ))
    has_reason = bool(re.search(
        r"unknown|unrecognized|unsupported|not\s+supported|invalid|extra\s+inputs|extra_forbidden|"
        r"not\s+allowed|not\s+permitted|cannot\s+find\s+field|unexpected\s+keyword",
        s,
        flags=re.IGNORECASE,
    ))
    return has_field and has_reason


# ---------------------------------------------------------------------------
# 10. 主引擎：stream_partner_turn（三模式 + 原生工具 + 自愈重试 + 事务回滚）
# ---------------------------------------------------------------------------

_EXPLICIT_WRITE_INTENT_RE = re.compile(
    r"(?:修改|改一下|改成|改为|改名|重命名|优化标题|优化章节|统一标题|统一格式|加上|补上|补齐|添上|添加|新增|新建|创建|删除|删掉|去掉|移除|恢复|还原|重写|润色|精修|扩写|续写|同步|写入|执行|帮我改|帮我加|帮我写|帮我补|帮我删|帮我建|我要看到第几章|加上第几章|补上第几章|显示第几章|第几章不显示|没有第几章|不显示第几章)"
)
_PURE_ANALYSIS_ONLY_RE = re.compile(
    r"^\s*(?:为什么|怎么看|评价一下|点评一下|分析一下|总结一下|帮我分析|帮我点评|帮我总结|帮我查一下|查一下|看一下|说说|讲讲|解释一下|请问|什么意思|怎么理解)"
)
_NO_WRITE_DISCUSSION_RE = re.compile(
    r"(?:要不要|是否需要|先讨论|暂不直接改写|不直接改正文|不要直接改|先别改|不要改|先聊聊|仅分析|只分析)"
)
_REFUSAL_OR_TABLE_EXCUSE_RE = re.compile(
    r"(?:不需要改|无需修改|无需改|不用改|现状.*满足|已经满足|自动编号|自动生成|改坏|没有可改|提案如下|建议标题|\|\s*章\s*\|)"
)


def _looks_like_explicit_write_intent(user_text: str) -> bool:
    txt = str(user_text or "").strip()
    if not txt:
        return False
    # 先拦截明确只讨论/暂不改写/纯分析提问，避免误触发写工具催促
    if _NO_WRITE_DISCUSSION_RE.search(txt):
        return False
    if _PURE_ANALYSIS_ONLY_RE.search(txt) and not re.search(r"(?:并|然后|直接|顺便|立刻).{0,6}(?:改|写|加|删|补|建)", txt):
        return False
    return bool(_EXPLICIT_WRITE_INTENT_RE.search(txt))


def _should_nudge_unexecuted_write(user_text: str, reply_text: str) -> bool:
    if not _looks_like_explicit_write_intent(user_text):
        return False
    rep = str(reply_text or "").strip()
    if not rep:
        return True
    if _REFUSAL_OR_TABLE_EXCUSE_RE.search(rep):
        return True
    # 若模型只回了一句简短澄清提问且未找借口推脱，允许等待作者答复
    return not (len(rep) < 160 and rep.endswith(("？", "?")))


class _PreparedTurn(NamedTuple):
    session: dict[str, Any]
    context: dict[str, Any]
    config: dict[str, Any] | None
    model_name: str


def stream_partner_turn(
    *,
    db_session_factory: _DbSessionFactory,
    service: Any,
    moyu_provider: Any,
    moyu_model_connections: Any,
    resolve_role_cfg: Any,
    read_role_routing: Any,
    is_synthetic_cfg: Any,
    pid: str,
    bid: str,
    data: Mapping[str, Any],
    emit: Callable[[str, dict[str, Any]], None],
    cancel_event: threading.Event | None = None,
) -> None:
    with _partner_project_scope(service, pid, bid, db_session_factory=db_session_factory), ExitStack() as active:
        return _stream_partner_turn_impl(
            active=active,
            db_session_factory=db_session_factory,
            service=service,
            moyu_provider=moyu_provider,
            moyu_model_connections=moyu_model_connections,
            resolve_role_cfg=resolve_role_cfg,
            read_role_routing=read_role_routing,
            is_synthetic_cfg=is_synthetic_cfg,
            pid=pid,
            bid=bid,
            data=data,
            emit=emit,
            cancel_event=cancel_event,
        )


def _stream_partner_turn_impl(
    *,
    active: ExitStack,
    db_session_factory: _DbSessionFactory,
    service: Any,
    moyu_provider: Any,
    moyu_model_connections: Any,
    resolve_role_cfg: Any,
    read_role_routing: Any,
    is_synthetic_cfg: Any,
    pid: str,
    bid: str,
    data: Mapping[str, Any],
    emit: Callable[[str, dict[str, Any]], None],
    cancel_event: threading.Event | None = None,
) -> None:
    if cancel_event is not None and cancel_event.is_set():
        return
    user_content = str(data.get("content") or "").strip()
    if not user_content:
        emit("error", {"error": "请输入想讨论的内容"})
        return
    if len(user_content) > 8000:
        emit("error", {"error": "单次消息请控制在 8000 字以内"})
        return

    req_session_id = str(data.get("session_id") or "").strip()
    request_id = str(data.get("request_id") or "").strip() or service.uid("req_")
    focus = data.get("focus") if isinstance(data.get("focus"), Mapping) else {}
    chapter_id = str(data.get("chapter_id") or "").strip()
    include_chapter = bool(data.get("include_chapter", True))
    mentions = data.get("mention_refs")
    mention_refs = [m for m in mentions if isinstance(m, Mapping)] if isinstance(mentions, list) else []
    raw_references = data.get("references")
    references = [r for r in raw_references if isinstance(r, Mapping)] if isinstance(raw_references, list) else []
    audit_context = data.get("audit_context") if isinstance(data.get("audit_context"), Mapping) else None
    requested_conn_id = str(data.get("model_connection_id") or "").strip()
    thinking_enabled = bool(data.get("thinking_enabled", True))
    force_offline = bool(data.get("force_offline", False))
    requested_mode = data.get("execution_mode")

    turn_id = service.uid("chatturn_")

    # Stage A: 短事务初始化会话、幂等重放检查、加载 7 层上下文与运行时配置
    replay_payload: dict[str, Any] | None = None
    prepared_turn: _PreparedTurn | None = None
    with db_session_factory() as conn:
        service.ensure_seed(conn)
        ensure_partner_schema(conn)
        moyu_studio_outline.ensure_outline_schema(conn)
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        sess = ensure_chat_session(conn, service, pid, bid, req_session_id, initial_title=user_content[:32])
        session_id = sess["id"]
        active.enter_context(_reserve_reply(pid, bid, session_id))
        if request_id:
            dup = conn.execute(
                "SELECT id, content, reply, job_id, status FROM app_agent_chat_turn "
                "WHERE project_id=? AND branch_id=? AND session_id=? AND request_id=?",
                (pid, bid, session_id, request_id),
            ).fetchone()
            if dup is not None:
                if dup["content"] != user_content:
                    raise ValueError("同一次消息的内容已变化，请创建新的消息。")
                job_res = {}
                if dup["job_id"]:
                    jrow = conn.execute("SELECT result_json FROM app_ai_job WHERE id=?", (dup["job_id"],)).fetchone()
                    if jrow and jrow["result_json"]:
                        saved_result = _json_loads(jrow["result_json"], {})
                        if isinstance(saved_result, Mapping):
                            job_res = saved_result
                dup_props = [
                    _public_proposal_row(pr)
                    for pr in conn.execute(
                        "SELECT * FROM app_studio_partner_proposal "
                        "WHERE project_id=? AND branch_id=? AND turn_id=? ORDER BY rowid ASC",
                        (pid, bid, str(dup["id"])),
                    ).fetchall()
                ]
                replay_payload = {
                    "turn_id": str(dup["id"]),
                    "session_id": session_id,
                    "session": sess,
                    "reply": str(dup["reply"] or ""),
                    "status": str(dup["status"]),
                    "reasoning": str(job_res.get("reasoning") or ""),
                    "tool_events": job_res.get("tool_events") if isinstance(job_res.get("tool_events"), list) else [],
                    "proposals": dup_props,
                    "tx_id": str(job_res.get("tx_id") or ""),
                    "execution_mode": str(job_res.get("execution_mode") or "propose"),
                    "model": str(job_res.get("model") or ""),
                    "source": "idempotent_replay",
                }
        if replay_payload is None:
            ctx = build_partner_context(
                conn, service, pid, bid,
                session_id=session_id,
                focus=focus,
                chapter_id=chapter_id,
                include_chapter=include_chapter,
                mention_refs=mention_refs,
                references=references,
                audit_context=audit_context,
                execution_mode=str(requested_mode) if requested_mode is not None else None,
                user_intent_hint=user_content,
            )
            if force_offline:
                cfg, model_name = None, "本机离线助手"
            else:
                cfg, model_name = _resolve_partner_runtime_config(
                    conn, pid, bid, requested_conn_id, thinking_enabled,
                    moyu_model_connections, resolve_role_cfg, read_role_routing,
                )
                has_saved = _has_saved_db_model_settings(conn, pid, include_agent=True)
                if not cfg or is_synthetic_cfg(cfg, has_saved_settings=has_saved):
                    cfg, model_name = None, "本机离线助手"
            prepared_turn = _PreparedTurn(sess, ctx, cfg, model_name)

    # 事务结束后才向前端发消息。重放只读已存结果，不再生成或调用任何工具。
    if replay_payload is not None:
        emit("session", {"session": replay_payload["session"]})
        emit("done", replay_payload)
        return
    if prepared_turn is None:
        raise RuntimeError("写作搭档会话初始化未完成，未开始生成。")
    sess, ctx, cfg, model_name = prepared_turn
    session_id = sess["id"]
    execution_mode = ctx["execution_mode"]
    emit("session", {"session": sess})
    emit("meta", {
        "turn_id": turn_id,
        "session_id": session_id,
        "model": model_name,
        "execution_mode": execution_mode,
        "focus_label": ctx["focus_label"],
        "context_chars": ctx["total_chars"],
        "thinking_enabled": thinking_enabled,
        "anti_spoiler_active": bool(ctx.get("anti_spoiler_active")),
        "anti_spoiler_label": str(ctx.get("anti_spoiler_label") or ""),
    })

    if cfg is None:
        with db_session_factory() as conn:
            reply, reasoning, tool_events, proposals = _offline_partner_turn(
                conn, service, pid, bid, session_id, turn_id, user_content, ctx, emit,
                cancel_event=cancel_event,
            )
            offline_status = "canceled" if cancel_event is not None and cancel_event.is_set() else "success"
            if offline_status == "canceled":
                reply = "已停止本次离线处理。" + ("已生成的建议仍可查看。" if proposals else "")
            turn_record = _persist_partner_turn(
                conn, service, pid, bid, session_id, turn_id, request_id,
                user_content, reply, reasoning, tool_events, references,
                ctx["active_chapter_id"], ctx["focus_label"], model_name, service.now(),
                execution_mode=execution_mode, turn_status=offline_status,
                include_chapter=include_chapter,
            )
        emit("done", {
            "turn_id": turn_id,
            "session_id": session_id,
            "session": sess,
            "reply": reply,
            "reasoning": reasoning,
            "tool_events": tool_events,
            "proposals": proposals,
            "execution_mode": execution_mode,
            "model": model_name,
            "status": offline_status,
            "source": "offline",
            "turn_record": turn_record,
        })
        return

    # Stage B: 真实 LLM 多步真流式对话循环（最多 10 步 + 原生 Function Calling 优先 + 自动降级兼容）
    active_tool_schemas = _tools.get_tool_schemas_for_mode(execution_mode)
    native_tools_supported = True
    from .moyu_studio_ext import _can_remove_rejected_option, _studio_chat_completion
    max_tokens_budget = _compute_partner_max_tokens(moyu_provider, cfg)
    recorded_run_id = ""
    recorded_limit = max_tokens_budget

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": ctx["system_prompt"]},
        *ctx["history_messages"],
        {"role": "user", "content": user_content},
    ]
    all_reasoning_parts: list[str] = []
    all_reply_parts: list[str] = []
    all_tool_events: list[dict[str, Any]] = []
    all_proposals: list[dict[str, Any]] = []
    turn_tx_id = ""
    turn_tx_ops: list[dict[str, Any]] = []
    turn_tx_seq = 0

    import time as _ptime
    turn_started_mono = _ptime.monotonic()
    from . import moyu_trace, moyu_studio_style as _msty_p

    _wants_new_prose_turn, _, _wants_prose_write = _detect_partner_prose_intent(user_content)
    style_sampling = ctx.get("style_sampling_ctx")
    _partner_style_ctx = style_sampling if isinstance(style_sampling, Mapping) else {}

    def _prepare_run_cfg(
        *,
        allow_usage: bool = True,
        allow_disable_thinking: bool = True,
        strip_stale_thinking: bool = False,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        run_cfg = dict(cfg)
        proto = str(run_cfg.get("api_protocol") or "chat_completions").strip().lower()
        cur_model = str(run_cfg.get("model") or model_name or "")
        fam_p = _msty_p._detect_model_family(cur_model, proto)
        is_pure_reasoning = fam_p in {"openai_reasoning", "deepseek_reasoning"}
        if proto == "chat_completions":
            run_cfg["include_usage"] = bool(allow_usage)
        elif not allow_usage:
            run_cfg["include_usage"] = False

        strip_keys: set[str] = set()
        if proto == "responses":
            strip_keys = {"thinking", "presence_penalty", "frequency_penalty", "seed", "stop"}
        elif proto == "anthropic_messages":
            strip_keys = {"thinking", "reasoning_effort", "presence_penalty", "frequency_penalty", "seed", "stop"}
        if is_pure_reasoning:
            strip_keys |= {"temperature", "top_p", "presence_penalty", "frequency_penalty"}
        elif fam_p in {"claude", "gemini", "deepseek_thinking"}:
            strip_keys |= {"frequency_penalty"}
        if strip_stale_thinking or (
            proto == "chat_completions"
            and not thinking_enabled
            and not _msty_p._supports_chat_thinking_switch(cur_model, fam_p)
        ):
            strip_keys |= {"thinking", "reasoning_effort"}

        raw_base_params = run_cfg.get("parameters")
        clean_base: dict[str, Any] = {}
        if isinstance(raw_base_params, Mapping):
            clean_base = {k: v for k, v in raw_base_params.items() if k not in strip_keys}
        raw_tp_p = run_cfg.get("task_parameters")
        clean_tp_p: dict[str, dict[str, Any]] = {}
        if isinstance(raw_tp_p, Mapping):
            for tk_p, tv_p in raw_tp_p.items():
                if isinstance(tv_p, Mapping):
                    clean_tp_p[str(tk_p)] = {k: v for k, v in tv_p.items() if k not in strip_keys}

        if (proto == "anthropic_messages" or fam_p == "claude") and not is_pure_reasoning:
            if isinstance(clean_base.get("temperature"), (int, float)):
                clean_base["temperature"] = min(1.0, max(0.0, float(clean_base["temperature"])))
            for tv_p in clean_tp_p.values():
                if isinstance(tv_p.get("temperature"), (int, float)):
                    tv_p["temperature"] = min(1.0, max(0.0, float(tv_p["temperature"])))

        call_params: dict[str, Any] = {}
        if is_pure_reasoning:
            run_cfg.pop("temperature", None)
            run_cfg["_omit_default_temperature"] = True
        else:
            tp_chat = clean_tp_p.get("assistant_chat", {})
            has_task_temp = ("temperature" in tp_chat) and (tp_chat.get("temperature") is not None)
            base_t = clean_base.get("temperature")
            cfg_mode = str(run_cfg.get("mode") or "").strip().lower()
            is_default_065 = isinstance(base_t, (int, float)) and not isinstance(base_t, bool) and abs(float(base_t) - 0.65) < 1e-6
            is_default_lib_035 = (
                isinstance(base_t, (int, float))
                and not isinstance(base_t, bool)
                and abs(float(base_t) - 0.35) < 1e-6
                and (
                    cfg_mode == "library"
                    or (str(run_cfg.get("connection_scope") or "").strip().lower() == "agent_chat" and cfg_mode != "independent")
                )
            )
            is_agent_default_035 = (
                isinstance(base_t, (int, float))
                and not isinstance(base_t, bool)
                and abs(float(base_t) - 0.35) < 1e-6
                and cfg_mode in {"", "library", "inherit", "independent"}
            )
            has_top_p = (clean_base.get("top_p") is not None) or (tp_chat.get("top_p") is not None)
            user_explicit_temp = has_task_temp or (base_t is not None and not is_default_065 and not is_default_lib_035)
            if fam_p == "claude" and has_top_p and not has_task_temp and (base_t is None or is_default_065 or is_agent_default_035):
                clean_base.pop("temperature", None)
                run_cfg.pop("temperature", None)
                run_cfg["_omit_default_temperature"] = True
            elif not user_explicit_temp:
                if is_default_065 or is_default_lib_035:
                    clean_base.pop("temperature", None)
                if _wants_prose_write and _partner_style_ctx:
                    style_task_p = "partner_continue" if _wants_new_prose_turn else "partner_prose_edit"
                    call_params = _msty_p.resolve_task_sampling_overrides(
                        task=style_task_p,
                        api_protocol=proto,
                        voice_profile=_partner_style_ctx.get("voice_profile"),
                        platform=str(_partner_style_ctx.get("platform") or ""),
                        genre=str(_partner_style_ctx.get("genre") or ""),
                        channel=str(_partner_style_ctx.get("channel") or ""),
                        summary=str(_partner_style_ctx.get("summary") or ""),
                        tags=_partner_style_ctx.get("tags") if isinstance(_partner_style_ctx.get("tags"), list) else [],
                        model=cur_model,
                        existing_params=clean_base,
                    )
                if not call_params:
                    raw_t = 0.85 if _wants_prose_write else (0.65 if execution_mode == "consult" else 0.52)
                    call_params = _msty_p.resolve_safe_sampling_params(
                        task=("partner_continue" if _wants_new_prose_turn else "partner_prose_edit") if _wants_prose_write else "outline",
                        raw_temp=raw_t,
                        raw_fp=0.0,
                        api_protocol=proto,
                        model=cur_model,
                        existing_params=clean_base,
                    )
            if not thinking_enabled and allow_disable_thinking and not strip_stale_thinking:
                if proto == "responses" and _msty_p._supports_responses_reasoning_none(cur_model, fam_p):
                    call_params["reasoning_effort"] = "none"
                elif proto == "chat_completions" and _msty_p._supports_chat_thinking_switch(cur_model, fam_p):
                    call_params["thinking"] = {"type": "disabled"}

        run_cfg["parameters"] = clean_base
        run_cfg["task_parameters"] = clean_tp_p
        return run_cfg, call_params

    max_steps = 10
    seen_write_sigs: set[str] = set()
    failed_auto_write = False
    empty_write_nudged = False
    partner_allow_usage = True
    partner_allow_disable_thinking = True
    partner_strip_stale_thinking = False
    for step in range(max_steps):
        if cancel_event and cancel_event.is_set():
            break

        # Keep only the visible stream, never incomplete tool text or internal reasoning.
        visible_parts: list[str] = []

        def _emit_token(delta: str, *, parts: list[str] = visible_parts) -> None:
            if delta and not (cancel_event is not None and cancel_event.is_set()):
                parts.append(delta)
                emit("token", {"delta": delta})

        inner_trace = moyu_trace.begin_provider_trace(
            task="agent_chat",
            model=model_name,
            api_protocol=str(cfg.get("api_protocol") or "chat_completions"),
            messages=[m for m in messages if m.get("role") in {"system", "user", "assistant"}],
            secret=str(cfg.get("api_key") or ""),
            thinking_disabled=not thinking_enabled,
        )
        proxy = _PartnerStreamTraceProxy(
            inner_trace,
            lambda d: emit("reasoning", {"delta": d}),
            thinking_disabled=not thinking_enabled,
            secret=str(cfg.get("api_key") or ""),
        )

        try:
            for _attempt in range(4):
                # 每次重试单独缓存未完成的工具标签，前一次的迟到片段不能混进本次回答。
                stream_filter = _ToolTagStreamFilter(_emit_token)
                run_cfg, call_params = _prepare_run_cfg(
                    allow_usage=partner_allow_usage,
                    allow_disable_thinking=partner_allow_disable_thinking,
                    strip_stale_thinking=partner_strip_stale_thinking,
                )
                call_kwargs: dict[str, Any] = {
                    "task": "assistant_chat",
                    "response_format": "text",
                    "max_tokens": max_tokens_budget,
                    "stream": True,
                    "parameters": call_params,
                    "on_chunk": stream_filter.on_chunk,
                    "cancel_event": cancel_event,
                    "_trace_session": proxy,
                }
                if native_tools_supported and active_tool_schemas:
                    call_kwargs["tools"] = active_tool_schemas
                    call_kwargs["tool_choice"] = "auto"

                try:
                    res = _studio_chat_completion(
                        moyu_provider, run_cfg, messages, service=service, pid=pid, bid=bid,
                        stage_label="agent_chat", **call_kwargs,
                    )
                    recorded_run_id = res["_studio_run_id"]
                    break
                except Exception as exc_first:
                    if cancel_event is not None and cancel_event.is_set():
                        raise
                    if not visible_parts:
                        if (partner_allow_usage and _partner_is_stream_options_error(exc_first)
                                and _can_remove_rejected_option(exc_first, "stream_options")):
                            partner_allow_usage = False
                            continue
                        if ((partner_allow_disable_thinking or not partner_strip_stale_thinking)
                                and _partner_is_thinking_param_error(exc_first)
                                and _can_remove_rejected_option(exc_first, "thinking", "reasoning", "reasoning_effort")):
                            partner_allow_disable_thinking = False
                            partner_strip_stale_thinking = True
                            continue
                        # 兼容不支持原生 tools 参数的老旧兼容代理：原地降级整个 messages 为严格交替纯文本模式并重发
                        if (native_tools_supported and active_tool_schemas
                                and _looks_like_unsupported_tools_error(exc_first)
                                and _can_remove_rejected_option(exc_first, "tools")):
                            native_tools_supported = False
                            flattened: list[dict[str, Any]] = []
                            for m in messages:
                                role_m = str(m.get("role") or "")
                                if role_m == "system":
                                    flattened.append({"role": "system", "content": str(m.get("content") or "")})
                                    continue
                                if role_m == "tool":
                                    t_txt = f"[工具 {m.get('name') or 'tool'} 返回]\n{str(m.get('content') or '')}"
                                    if flattened and flattened[-1]["role"] == "user":
                                        flattened[-1]["content"] = (flattened[-1]["content"] + "\n\n" + t_txt).strip()
                                    else:
                                        flattened.append({"role": "user", "content": t_txt})
                                    continue
                                if role_m in {"user", "assistant"}:
                                    txt_m = str(m.get("content") or "").strip()
                                    if not txt_m and role_m == "assistant" and m.get("tool_calls"):
                                        tc_names = "、".join(str(tc.get("name") or "") for tc in m["tool_calls"] if isinstance(tc, Mapping))
                                        txt_m = f"（已调用工具：{tc_names}）"
                                    if not txt_m:
                                        continue
                                    if flattened and flattened[-1]["role"] == role_m:
                                        flattened[-1]["content"] = (flattened[-1]["content"] + "\n\n" + txt_m).strip()
                                    else:
                                        flattened.append({"role": role_m, "content": txt_m})
                            messages[:] = flattened
                            continue
                    raise
                finally:
                    stream_filter.close()
            else:
                raise RuntimeError("模型参数兼容重试已用尽，未收到有效回复。")
            proxy.flush_thinking()
            stream_filter.flush()
            if inner_trace is not None:
                try:
                    inner_trace.finish(status="completed", usage=res.get("usage"))
                except Exception:
                    pass
        except Exception as exc:
            if inner_trace is not None:
                try:
                    inner_trace.finish(status="failed", error=str(exc))
                except Exception:
                    pass
            # 已派发但尚未产生文字的中断也必须留回执，重放同一条消息不可再次发送。
            partial = getattr(exc, "partial_result", None)
            failed_run_id = partial.get("_studio_run_id") if isinstance(partial, Mapping) else None
            if failed_run_id:
                recorded_run_id = failed_run_id
            if visible_parts:
                all_reply_parts.append("".join(visible_parts))
            if cancel_event is not None and cancel_event.is_set():
                break
            if failed_run_id or all_proposals or turn_tx_ops or any(p.strip() for p in all_reply_parts):
                partial_reply = "\n\n".join(p for p in all_reply_parts if p).strip()
                if not partial_reply:
                    retained = len(all_proposals) + len(turn_tx_ops)
                    partial_reply = (f"生成中断，已保留此前的 {retained} 项提案或改动。" if retained else
                                     "本次请求未正常完成，请核对调用记录后再发起新消息。")
                try:
                    with db_session_factory() as conn_err:
                        _persist_partner_turn(
                            conn_err, service, pid, bid, session_id, turn_id, request_id,
                            user_content, partial_reply, "\n\n---\n\n".join(all_reasoning_parts).strip(),
                            all_tool_events, references, ctx["active_chapter_id"], ctx["focus_label"],
                            model_name, service.now(), execution_mode=execution_mode, tx_id=turn_tx_id,
                            include_chapter=include_chapter, turn_status="failed", error_text=str(exc)[:300],
                            recorded_run_id=recorded_run_id, output_limit=recorded_limit,
                        )
                except Exception:
                    pass
            emit("error", {"error": str(exc), "turn_id": turn_id, "preserved_proposals": len(all_proposals)})
            return

        if cancel_event is not None and cancel_event.is_set():
            if visible_parts:
                all_reply_parts.append("".join(visible_parts))
            break
        raw_text = str(res.get("text") or "")
        if proxy.reasoning_full.strip():
            all_reasoning_parts.append(proxy.reasoning_full.strip())

        # 同时合并原生 Function Calling 结果和兼容文本 <tool_call> 调用
        clean_text, text_tool_calls = parse_tool_calls(raw_text)
        raw_tool_calls = res.get("tool_calls")
        native_tool_calls = raw_tool_calls if isinstance(raw_tool_calls, list) else []
        used_native_this_step = bool(native_tool_calls)
        merged_calls: list[dict[str, Any]] = []
        for tc in native_tool_calls:
            if isinstance(tc, Mapping) and tc.get("name"):
                merged_calls.append({
                    "id": str(tc.get("id") or _short_uid("tc_")),
                    "name": str(tc["name"]).strip(),
                    "arguments": dict(tc["arguments"]) if isinstance(tc.get("arguments"), Mapping) else {},
                    "raw_arguments": str(tc.get("raw_arguments") or ""),
                    "arguments_parse_error": str(tc.get("arguments_parse_error") or ""),
                    "native": True,
                })
        for tc in text_tool_calls:
            merged_calls.append({**tc, "native": False})

        if clean_text:
            all_reply_parts.append(clean_text)

        if not merged_calls:
            if (
                execution_mode in {"propose", "agent"}
                and not empty_write_nudged
                and step < max_steps - 1
                and not all_proposals
                and not turn_tx_ops
                and _should_nudge_unexecuted_write(user_content, clean_text)
            ):
                empty_write_nudged = True
                if clean_text:
                    messages.append({"role": "assistant", "content": clean_text})
                    if visible_parts:
                        emit("token", {"delta": "\n\n"})
                elif messages and messages[-1].get("role") == "user":
                    messages.append({"role": "assistant", "content": "（正在核对修改目标并准备调用工具）"})
                mode_label = "改 · 提案审阅" if execution_mode == "propose" else "执行 · 自动落盘"
                messages.append({
                    "role": "user",
                    "content": (
                        f"【系统执行校验】当前处于「{mode_label}」模式，作者刚才发出了明确的修改诉求（{user_content[:120]}），"
                        "但你尚未调用任何写工具（当前 0 提案、0 落盘）。严禁再口头解释、反驳或编造“系统会自动编号/现状已满足”推脱，"
                        "请立刻严格按作者要求调用对应写工具（如 manage_chapter / manage_outline / edit_chapter_prose / manage_record_and_state / manage_wiki_and_graph / manage_world_ledger 等）产出提案或直接落盘。"
                    ),
                })
                continue
            break

        # 执行本轮工具调用（短事务）
        tool_result_records: list[tuple[str, str, str, bool]] = []  # (call_id, name, json_str, is_native)
        had_read_tool = False
        had_failed_tool = False
        had_missed_samples = False
        step_created_write_output = False

        with db_session_factory() as conn:
            ensure_partner_schema(conn)
            now_iso = service.now()
            for call in merged_calls:
                if cancel_event is not None and cancel_event.is_set():
                    break
                tname = call["name"]
                targs = call["arguments"]
                call_id = str(call.get("id") or _short_uid("tc_"))
                is_native_call = bool(call.get("native"))
                label = _tools.TOOL_LABELS.get(tname, tname)
                preview = str(
                    targs.get("query") or targs.get("name") or targs.get("title")
                    or targs.get("summary") or targs.get("action") or targs.get("id") or ""
                )[:44]
                emit("tool_start", {"call_id": call_id, "name": tname, "label": label, "args_preview": preview})

                # 发送 tool_start 时也可能刚发现客户端已经停止。
                if cancel_event is not None and cancel_event.is_set():
                    break

                # 0. 工具参数 JSON 解析失败兜底反馈（杜绝静默传空对象 {} 导致误报）
                parse_err = str(call.get("arguments_parse_error") or "").strip()
                if parse_err:
                    had_failed_tool = True
                    ev = {"call_id": call_id, "name": tname, "label": label, "ok": False, "summary": "工具参数 JSON 格式不完整，已提示模型修正重试"}
                    all_tool_events.append(ev)
                    emit("tool_end", ev)
                    tool_result_records.append((
                        call_id, tname,
                        _json_dumps({
                            "ok": False,
                            "error": f"工具参数 JSON 解析失败：{parse_err}",
                            "hint": "你刚才输出的工具参数 JSON 可能因单次字数过长被截断或包含未转义引号/换行，请缩短单次写入内容或拆分为两次调用，确保输出严格合法的 JSON 后重试。",
                        }),
                        is_native_call,
                    ))
                    continue

                # 1. 只读工具（全模式允许，严格异常保护防止 SSE 中途崩溃）
                if tname in _tools.READ_TOOL_NAMES:
                    had_read_tool = True
                    try:
                        t_res = _tools.execute_read_tool(conn, service, pid, bid, tname, targs, ctx["active_chapter_id"])
                    except Exception as read_exc:
                        t_res = {"ok": False, "summary": f"只读查询异常：{str(read_exc)[:70]}", "result": {"error": str(read_exc)[:240]}}
                    ok_flag = bool(t_res.get("ok"))
                    if not ok_flag:
                        had_failed_tool = True
                    ev = {
                        "call_id": call_id, "name": tname, "label": label,
                        "ok": ok_flag, "summary": str(t_res.get("summary") or ""),
                        **({"jump": t_res["jump"]} if t_res.get("jump") else {}),
                    }
                    all_tool_events.append(ev)
                    emit("tool_end", ev)
                    tool_result_records.append((call_id, tname, _json_dumps(t_res.get("result"))[:10000], is_native_call))
                    continue

                # 2. 写工具
                if tname in _tools.WRITE_TOOL_NAMES:
                    # 问（consult）模式物理硬拦截
                    if execution_mode == "consult":
                        had_failed_tool = True
                        ev = {"call_id": call_id, "name": tname, "label": label, "ok": False, "summary": "当前为「问 · 只读咨询」模式，已拦截写入"}
                        all_tool_events.append(ev)
                        emit("tool_end", ev)
                        tool_result_records.append((
                            call_id, tname,
                            _json_dumps({"error": "readonly_consult_mode", "hint": "当前为只读咨询模式，不可修改数据。请向作者说明方案并建议切换至「改」或「执行」模式。"}),
                            is_native_call,
                        ))
                        continue

                    write_sig = tname + ":" + json.dumps(targs, ensure_ascii=False, sort_keys=True)
                    if write_sig in seen_write_sigs:
                        ev = {"call_id": call_id, "name": tname, "label": label, "ok": True, "summary": "该项改动本轮已提交，已自动去重"}
                        all_tool_events.append(ev)
                        emit("tool_end", ev)
                        tool_result_records.append((
                            call_id, tname,
                            _json_dumps({"skipped_duplicate": True, "hint": "该项改动本轮已提交，请继续处理其余章节/项目，或直接向作者总结结果。"}),
                            is_native_call,
                        ))
                        continue

                    try:
                        prepared = _tools.prepare_write_operation(
                            conn, service, pid, bid, tname, targs,
                            ctx["active_chapter_id"], ctx["focus_kind"], ctx["focus_id"], ctx["focus_volume_id"],
                        )
                        if prepared.get("ok") and not _within_selection(ctx, prepared):
                            prepared = {"ok": False, "error": "改动超出划选正文或原稿版本已变化，请核对选区后再修改。"}
                    except Exception as prep_exc:
                        prepared = {"ok": False, "error": f"写工具参数解析异常：{str(prep_exc)[:180]}"}
                    if not prepared.get("ok"):
                        had_failed_tool = True
                        if execution_mode == "agent" and prepared.get("invalid_chapter_meta"):
                            failed_auto_write = True
                        err_msg = str(prepared.get("error") or "参数校验未通过")
                        ev = {"call_id": call_id, "name": tname, "label": label, "ok": False, "summary": err_msg[:80]}
                        all_tool_events.append(ev)
                        emit("tool_end", ev)
                        tool_result_records.append((call_id, tname, _json_dumps(prepared)[:3000], is_native_call))
                        continue
                    risk = str(prepared.get("risk_level") or "L1")
                    if execution_mode == "agent" and risk in {"L1", "L2"}:
                        try:
                            with _partner_write_unit(conn, cancel_event=cancel_event):
                                res_info, before_snap, after_snap = _tools.execute_structured_operation(
                                    conn, service, pid, bid, str(prepared["kind"]), prepared["payload"], now_iso
                                )
                                tx_id = turn_tx_id or _create_tx_row(
                                    conn, pid, bid, session_id, turn_id, "agent",
                                    f"自动执行 · {prepared['title']}", now_iso,
                                )
                                op_pub = _append_tx_op(
                                    conn, tx_id, pid, bid, turn_tx_seq + 1, prepared, before_snap, after_snap, now_iso,
                                )
                        except _PartnerWriteCanceled:
                            break
                        except Exception as exec_err:
                            had_failed_tool = True
                            failed_auto_write = True
                            ev = {"call_id": call_id, "name": tname, "label": label, "ok": False, "summary": f"执行失败：{str(exec_err)[:70]}"}
                            all_tool_events.append(ev)
                            emit("tool_end", ev)
                            tool_result_records.append((call_id, tname, _json_dumps({"error": str(exec_err)}), is_native_call))
                            continue

                        # 失败的调用可以重试，只有业务写入和撤销记录都完成才算已提交。
                        seen_write_sigs.add(write_sig)
                        turn_tx_id = tx_id
                        turn_tx_seq += 1
                        turn_tx_ops.append(op_pub)
                        step_created_write_output = True
                        ev = {
                            "call_id": call_id, "name": tname, "label": label,
                            "ok": True, "executed": True, "tx_id": turn_tx_id,
                            "summary": f"已写入：{prepared['title']}",
                        }
                        all_tool_events.append(ev)
                        emit("tool_end", ev)
                        br_tx = conn.execute("SELECT head_revision FROM branch WHERE id=? AND project_id=?", (bid, pid)).fetchone()
                        emit("tx_op", {
                            "tx_id": turn_tx_id,
                            "op": op_pub,
                            "version": _read_state_version(conn, pid),
                            "head_revision": str(br_tx["head_revision"]) if br_tx and br_tx["head_revision"] else None,
                        })
                        exec_tool_res: dict[str, Any] = {
                            "executed": True, "tx_id": turn_tx_id, "title": prepared["title"], "result": res_info,
                        }
                        if prepared.get("payload", {}).get("skipped_unlocated"):
                            had_missed_samples = True
                            exec_tool_res["skipped_unlocated"] = prepared["payload"]["skipped_unlocated"]
                            exec_tool_res["missed_samples"] = prepared["payload"].get("missed_samples") or []
                            exec_tool_res["retry_hint"] = "有部分 old_text 未在正文中精确匹配被跳过，请调用 read_chapter_text 核对漏掉的原文后补发一次 edit_chapter_prose。"
                        tool_result_records.append((
                            call_id, tname,
                            _json_dumps(exec_tool_res),
                            is_native_call,
                        ))
                        continue

                    # 改（propose）模式，或 agent 模式的 L3 高风险操作 -> 生成可视化安全提案卡片
                    try:
                        with _partner_write_unit(conn, cancel_event=cancel_event):
                            prop = _insert_proposal_from_prepared(conn, pid, bid, session_id, turn_id, prepared, now_iso)
                    except _PartnerWriteCanceled:
                        break
                    seen_write_sigs.add(write_sig)
                    all_proposals.append(prop)
                    step_created_write_output = True
                    ev = {
                        "call_id": call_id, "name": tname, "label": label,
                        "ok": True, "risk_level": risk,
                        "summary": f"{'高风险待确认：' if risk == 'L3' else ''}{prop['title']}",
                    }
                    all_tool_events.append(ev)
                    emit("tool_end", ev)
                    emit("proposal", {"proposal": prop})
                    prop_tool_res: dict[str, Any] = {
                        "proposal_id": prop["id"],
                        "title": prop["title"],
                        "risk_level": risk,
                        "status": "pending_author_confirmation",
                        "notice": "已生成待确认提案卡片，数据尚未写入数据库！严禁向作者说『已写入/已落盘』，请提醒作者点击卡片上的『确认写入』按钮。",
                    }
                    if prepared.get("payload", {}).get("skipped_unlocated"):
                        had_missed_samples = True
                        prop_tool_res["skipped_unlocated"] = prepared["payload"]["skipped_unlocated"]
                        prop_tool_res["missed_samples"] = prepared["payload"].get("missed_samples") or []
                        prop_tool_res["retry_hint"] = "有部分 old_text 未在正文中精确匹配被跳过，请调用 read_chapter_text 核对漏掉的原文后补发一次 edit_chapter_prose。"
                    tool_result_records.append((
                        call_id, tname,
                        _json_dumps(prop_tool_res),
                        is_native_call,
                    ))
                    continue

                # 3. 未知工具
                had_failed_tool = True
                ev = {"call_id": call_id, "name": tname, "label": label, "ok": False, "summary": f"未注册工具：{tname}"}
                all_tool_events.append(ev)
                emit("tool_end", ev)
                tool_result_records.append((call_id, tname, _json_dumps({"error": f"unknown_tool:{tname}"}), is_native_call))

        if cancel_event is not None and cancel_event.is_set():
            break

        # 原生 Function Calling 模式下必须把工具结果回传给模型，允许其分批处理多章并自然收尾；
        # 仅在兼容文本 <tool_call> 降级模式下，若无读工具、无失败且已有正文输出，提前结束避免重复输出。
        if (not used_native_this_step) and (not had_read_tool) and (not had_failed_tool) and (not had_missed_samples) and step_created_write_output and clean_text:
            break

        # 把本步工具结果按对应协议回填给模型继续推理（严禁在 Anthropic 协议下紧跟 tool_result 再追加 role=user 导致连双 user 400）
        if used_native_this_step and native_tools_supported:
            messages.append({
                "role": "assistant",
                "content": clean_text,
                "tool_calls": [
                    {
                        "id": call["id"],
                        "name": call["name"],
                        "arguments": call["arguments"],
                    }
                    for call in merged_calls if call.get("native")
                ],
            })
            last_tool_msg_idx = -1
            for cid_r, tname_r, res_str, is_nat in tool_result_records:
                if is_nat:
                    messages.append({"role": "tool", "tool_call_id": cid_r, "name": tname_r, "content": res_str})
                    last_tool_msg_idx = len(messages) - 1
            non_native = [f"[{tn}] {rs}" for _, tn, rs, is_nat in tool_result_records if not is_nat]
            if non_native:
                extra_txt = "\n\n补充工具执行结果：\n" + "\n".join(non_native)
                cur_proto = str(cfg.get("api_protocol") or "chat_completions").strip().lower()
                if cur_proto == "anthropic_messages" and last_tool_msg_idx >= 0:
                    messages[last_tool_msg_idx]["content"] = str(messages[last_tool_msg_idx].get("content") or "") + extra_txt
                else:
                    messages.append({"role": "user", "content": extra_txt.strip()})
        else:
            messages.append({"role": "assistant", "content": raw_text or clean_text or "（已发起工具调用）"})
            summary_lines = "\n\n".join(f"[工具 {tn} 返回]\n{rs}" for _, tn, rs, _ in tool_result_records)
            retry_note = "注意：上方有工具校验失败，请务必根据 error/hint 修正参数后立即重试。" if had_failed_tool else "请基于上述真实工具结果，用清晰简洁的中文回复作者（若仍需修改项目内容请继续调用对应工具）。"
            messages.append({"role": "user", "content": f"工具执行结果如下：\n\n{summary_lines}\n\n{retry_note}"})

        if visible_parts:
            emit("token", {"delta": "\n\n"})

    # 若工具循环结束但仍没有面向作者的自然语言总结，执行 1 次轻量无工具总结，杜绝冷冰冰的「已处理完成。」
    if not any(p.strip() for p in all_reply_parts) and (all_tool_events or all_proposals or turn_tx_ops) and not (cancel_event and cancel_event.is_set()):
        digest_lines = [f"- {ev.get('label') or ev.get('name')}：{'成功' if ev.get('ok') else '未成功'}（{ev.get('summary') or ''}）" for ev in all_tool_events[-10:]]
        if turn_tx_ops:
            digest_lines.append(f"- 本轮已在「执行」模式下自动写入 {len(turn_tx_ops)} 项改动（支持一键撤销）。")
        if all_proposals:
            digest_lines.append(f"- 本轮已生成 {len(all_proposals)} 份修改提案卡片等待作者核对确认。")
        summary_parts: list[str] = []

        def emit_summary(delta: str) -> None:
            if delta and not (cancel_event is not None and cancel_event.is_set()):
                summary_parts.append(delta)
                emit("token", {"delta": delta})

        summary_filter = _ToolTagStreamFilter(emit_summary)
        try:
            run_cfg, call_params = _prepare_run_cfg(
                allow_usage=partner_allow_usage,
                allow_disable_thinking=partner_allow_disable_thinking,
                strip_stale_thinking=partner_strip_stale_thinking,
            )
            sum_msgs = [
                {"role": "system", "content": "你是墨屿小说创作助手。请基于已完成的操作记录，用 2-4 句精炼友好的简体中文向作者汇报结果，不要输出 JSON 或标签。"},
                {"role": "user", "content": f"作者请求：{user_content}\n\n本轮操作记录：\n" + "\n".join(digest_lines)},
            ]
            try:
                sum_res = _studio_chat_completion(
                    moyu_provider, run_cfg, sum_msgs, service=service, pid=pid, bid=bid,
                    stage_label="agent_chat", task="assistant_chat", response_format="text",
                    max_tokens=min(1024, max_tokens_budget), stream=True, parameters=call_params,
                    on_chunk=summary_filter.on_chunk,
                    cancel_event=cancel_event,
                )
            finally:
                summary_filter.close()
            recorded_run_id = sum_res["_studio_run_id"]
            recorded_limit = min(1024, max_tokens_budget)
            if cancel_event is None or not cancel_event.is_set():
                if not summary_filter.received_text:
                    summary_filter.feed(str(sum_res.get("text") or ""))
                summary_filter.flush()
        except Exception as exc:
            record = getattr(exc, "partial_result", None)
            if isinstance(record, Mapping) and record.get("_studio_run_id"):
                recorded_run_id = record["_studio_run_id"]
                recorded_limit = min(1024, max_tokens_budget)
        if summary_parts:
            all_reply_parts.append("".join(summary_parts))
        elif cancel_event is None or not cancel_event.is_set():
            if turn_tx_ops:
                fb = f"已完成 {len(turn_tx_ops)} 项修改并自动写入，如有需要可点击下方「撤销本轮改动」一键恢复。"
            elif all_proposals:
                fb = f"已为你准备好 {len(all_proposals)} 份修改提案卡片，请在下方核对对比后一键应用。"
            else:
                fb = "已查阅相关资料，请告诉我你希望如何继续推进。"
            all_reply_parts.append(fb)
            emit("token", {"delta": fb})

    was_canceled = bool(cancel_event and cancel_event.is_set())
    failed_without_writes = failed_auto_write and not turn_tx_ops and not all_proposals and not was_canceled
    final_status = "canceled" if was_canceled else "failed" if failed_without_writes else "success"
    error_text = "自动修改未成功，作品未写入。请核对工具记录后重试。" if failed_without_writes else None
    if error_text:
        all_reply_parts = [error_text]
    final_reply = "\n\n".join(p for p in all_reply_parts if p).strip() or (
        "已按你的指令停止本次生成。" if was_canceled else "已为你完成处理，请查看上方工具记录与卡片。"
    )
    final_reasoning = "\n\n---\n\n".join(all_reasoning_parts).strip()

    actual_p_chars = sum(len(str(m.get("content") or "")) for m in messages)
    elapsed_ms_total = int(round((_ptime.monotonic() - turn_started_mono) * 1000))
    with db_session_factory() as conn:
        turn_record = _persist_partner_turn(
            conn, service, pid, bid, session_id, turn_id, request_id,
            user_content, final_reply, final_reasoning, all_tool_events, references,
            ctx["active_chapter_id"], ctx["focus_label"], model_name, service.now(),
            execution_mode=execution_mode, tx_id=turn_tx_id,
            include_chapter=include_chapter, turn_status=final_status, error_text=error_text,
            actual_prompt_chars=actual_p_chars, elapsed_ms=elapsed_ms_total,
            recorded_run_id=recorded_run_id, output_limit=recorded_limit,
        )
        sess_row = conn.execute("SELECT * FROM app_agent_chat_session WHERE id=?", (session_id,)).fetchone()
        if sess_row:
            sess = {
                "id": str(sess_row["id"]),
                "project_id": str(sess_row["project_id"]),
                "branch_id": str(sess_row["branch_id"]),
                "title": str(sess_row["title"]),
                "created_at": str(sess_row["created_at"]),
                "updated_at": str(sess_row["updated_at"]),
                "restored_read_only": bool(sess_row["restored_read_only"]),
            }
        tx_obj = None
        if turn_tx_id:
            tx_row = conn.execute("SELECT * FROM app_studio_partner_tx WHERE id=?", (turn_tx_id,)).fetchone()
            if tx_row:
                tx_obj = {
                    "id": turn_tx_id,
                    "session_id": session_id,
                    "turn_id": turn_id,
                    "mode": str(tx_row["mode"]),
                    "summary": str(tx_row["summary"]),
                    "status": str(tx_row["status"]),
                    "op_count": len(turn_tx_ops),
                    "created_at": str(tx_row["created_at"]),
                    "ops": turn_tx_ops,
                }
        state_ver = _read_state_version(conn, pid)

    emit("done", {
        "turn_id": turn_id,
        "session_id": session_id,
        "session": sess,
        "reply": final_reply,
        "status": final_status,
        "reasoning": final_reasoning,
        "tool_events": all_tool_events,
        "proposals": all_proposals,
        "transaction": tx_obj,
        "tx_id": turn_tx_id,
        "execution_mode": execution_mode,
        "version": state_ver,
        "model": model_name,
        "source": "ai",
        "turn_record": turn_record,
    })


# ---------------------------------------------------------------------------
# 11. 一键定稿：把本轮讨论沉淀为当前焦点的结构化安全提案
# ---------------------------------------------------------------------------

def finalize_focus_from_session(
    *,
    conn: sqlite3.Connection,
    service: Any,
    moyu_provider: Any,
    moyu_model_connections: Any,
    call_conception_llm: Any,
    resolve_role_cfg: Any,
    read_role_routing: Any,
    is_synthetic_cfg: Any,
    pid: str,
    bid: str,
    data: Mapping[str, Any],
) -> dict[str, Any]:
    with _partner_project_scope(service, pid, bid, conn=conn):
        return _finalize_focus_from_session_impl(
            conn=conn,
            service=service,
            moyu_provider=moyu_provider,
            moyu_model_connections=moyu_model_connections,
            call_conception_llm=call_conception_llm,
            resolve_role_cfg=resolve_role_cfg,
            read_role_routing=read_role_routing,
            is_synthetic_cfg=is_synthetic_cfg,
            pid=pid,
            bid=bid,
            data=data,
        )


def _finalize_focus_from_session_impl(
    *,
    conn: sqlite3.Connection,
    service: Any,
    moyu_provider: Any,
    moyu_model_connections: Any,
    call_conception_llm: Any,
    resolve_role_cfg: Any,
    read_role_routing: Any,
    is_synthetic_cfg: Any,
    pid: str,
    bid: str,
    data: Mapping[str, Any],
) -> dict[str, Any]:
    ensure_partner_schema(conn)
    moyu_studio_outline.ensure_outline_schema(conn)
    session_id = str(data.get("session_id") or "").strip()
    focus = data.get("focus") if isinstance(data.get("focus"), Mapping) else {}
    chapter_id = str(data.get("chapter_id") or "").strip()
    force_offline = bool(data.get("force_offline", False))

    sess = ensure_chat_session(conn, service, pid, bid, session_id, initial_title="讨论定稿")
    session_id = sess["id"]
    ctx = build_partner_context(
        conn, service, pid, bid,
        session_id=session_id,
        focus=focus,
        chapter_id=chapter_id,
        include_chapter=True,
        execution_mode="propose",
    )
    if not ctx["history_messages"] and not str(data.get("extra_note") or "").strip():
        raise ValueError("当前对话还没有可定稿的讨论内容，请先与助手讨论几句")

    transcript = "\n".join(
        f"{'作者' if m['role'] == 'user' else '助手'}：{m['content'][:1200]}"
        for m in ctx["history_messages"][-8:]
    )
    extra_note = str(data.get("extra_note") or "").strip()
    if extra_note:
        transcript += f"\n补充要求：{extra_note}"

    f_kind = ctx["focus_kind"]
    f_id = ctx["focus_id"]
    f_vol_id = ctx["focus_volume_id"]
    turn_id = service.uid("chatturn_")
    now_iso = service.now()

    cfg, model_name = None, "本机离线助手"
    if not force_offline:
        cfg, model_name = _resolve_partner_runtime_config(
            conn, pid, bid, str(data.get("model_connection_id") or ""), True,
            moyu_model_connections, resolve_role_cfg, read_role_routing,
        )
    use_ai = bool(cfg) and not is_synthetic_cfg(
        cfg, has_saved_settings=_has_saved_db_model_settings(conn, pid, include_agent=True)
    )

    target_ch_obj = (
        next((c for c in service.chapter_rows(conn) if str(c["id"]) == ctx["active_chapter_id"]), None)
        if f_kind == "chapter"
        else None
    )
    is_empty_chapter = bool(f_kind == "chapter" and target_ch_obj is not None and not str(target_ch_obj.get("body") or "").strip())
    if f_kind == "record":
        tool_name = "manage_record_and_state"
    elif f_kind == "chapter":
        tool_name = "manage_chapter" if is_empty_chapter else "edit_chapter_prose"
    else:
        tool_name = "manage_outline"
    args_out: dict[str, Any] = {}
    telemetry: dict[str, Any] = {}

    if use_ai:
        if f_kind == "record":
            schema_hint = '{"action":"update","summary":"一句话说明定稿内容","name":"设定名","type":"分类","aliases":[],"description":"定稿后的完整设定说明"}'
        elif f_kind == "chapter" and is_empty_chapter:
            schema_hint = '{"action":"append_prose","summary":"定稿起草说明","text":"按本轮讨论生成的完整首稿正文"}'
        elif f_kind == "chapter":
            schema_hint = '{"summary":"定稿改稿说明","edits":[{"old_text":"原文精确段落","new_text":"改写后段落","reason":"修改理由"}]}'
        elif f_kind == "volume":
            schema_hint = '{"summary":"定稿说明","changes":{"summary":"定稿后的卷纲脉络","main_target":"本卷主线目标","climax_goal":"卷末终极高潮"}}'
        elif f_kind == "stage":
            schema_hint = '{"summary":"定稿说明","changes":{"stage_name":"阶段名","pacing_role":"节奏定位","analysis_thinking":"作者布局思考","overview":"本阶段剧情总述"}}'
        elif f_kind == "chapter_plan":
            schema_hint = '{"summary":"定稿说明","changes":{"title":"章名","goal":"本章细纲与冲突目标","conflict_beat":"爽点节拍","hook":"章末断章钩子"}}'
        else:
            schema_hint = '{"summary":"定稿说明","changes":{"premise":"核心卖点","outline":"全书总纲","contract":"创作约定"}}'

        voice_fin = str(ctx.get("voice_block") or "").strip() if f_kind == "chapter" else ""
        focus_detail_fin = str(ctx.get("focus_detail") or "").strip()
        if len(focus_detail_fin) > 4200:
            focus_detail_fin = focus_detail_fin[:1800] + "\n…（中段略）…\n" + focus_detail_fin[-2200:]
        sys_p = (
            "你是资深小说总编。请将刚才作者与 AI 助手的讨论结论，提炼为当前焦点的定稿 JSON。\n"
            f"当前焦点类型：{f_kind}（{ctx['focus_label']}）。\n"
            + (f"{voice_fin}\n" if voice_fin else "")
            + f"只输出严格合法的 JSON 对象，结构如下：\n{schema_hint}"
        )
        usr_p = (
            f"【当前焦点信息】{ctx['focus_label']}（kind={f_kind}, id={f_id}）\n"
            + (f"{focus_detail_fin}\n\n" if focus_detail_fin else "")
            + f"【本轮讨论记录】\n{transcript[:4500]}"
        )
        conn.commit()
        from . import moyu_studio_style as _msty_fin
        fin_safe = _msty_fin.resolve_safe_sampling_params(
            task="partner_prose_edit" if f_kind == "chapter" else "outline",
            raw_temp=0.78 if f_kind == "chapter" else 0.35,
            raw_fp=0.0,
            api_protocol=str((cfg or {}).get("api_protocol") or "chat_completions"),
            model=str((cfg or {}).get("model") or model_name or ""),
            existing_params=(cfg or {}).get("parameters") or {},
        )
        fin_temp = fin_safe.get("temperature")
        parsed, _raw = call_conception_llm(
            moyu_provider, cfg, sys_p, usr_p,
            preferred_max_tokens=6144 if f_kind == "chapter" else 3072,
            temperature=float(fin_temp) if fin_temp is not None else 1.0,
            idle_timeout=90, total_timeout=180,
            stage_label="partner_finalize", telemetry_out=telemetry,
            task="polish" if f_kind == "chapter" else "outline",
            service=service, pid=pid, bid=bid,
        )
        if isinstance(parsed, Mapping):
            args_out = dict(parsed)
    else:
        digest = "；".join(
            m["content"].strip().splitlines()[0][:60]
            for m in ctx["history_messages"][-4:]
            if m["role"] == "user"
        ) or extra_note[:100]
        if f_kind == "record":
            args_out = {
                "action": "update", "record_id": f_id,
                "summary": "按本轮讨论整合设定卡定稿提案",
                "append_description": f"【本轮讨论定稿补充】{digest}",
            }
        elif f_kind == "volume":
            args_out = {"summary": "按本轮讨论整合分卷卷纲定稿提案", "changes": {"main_target": f"【定稿】{digest}"}}
        elif f_kind == "stage":
            args_out = {"summary": "按本轮讨论整合阶段故事线定稿提案", "changes": {"analysis_thinking": f"【定稿】{digest}"}}
        elif f_kind == "chapter_plan":
            args_out = {"summary": "按本轮讨论整合章纲定稿提案", "changes": {"conflict_beat": f"【定稿】{digest}"}}
        elif f_kind == "book_master":
            args_out = {"summary": "按本轮讨论整合全书总纲定稿提案", "changes": {"contract": f"【定稿】{digest}"}}
        elif is_empty_chapter:
            args_out = {
                "action": "append_prose",
                "chapter_id": ctx["active_chapter_id"],
                "summary": "按本轮讨论起草本章首稿正文提案",
                "text": f"　　{digest}",
            }
        else:
            ch = target_ch_obj
            paras = [p.strip() for p in re.split(r"\n+", str((ch or {}).get("body") or "")) if len(p.strip()) >= 8]
            if paras:
                args_out = {
                    "chapter_id": ctx["active_chapter_id"],
                    "summary": "按本轮讨论生成正文定稿修改提案",
                    "edits": [{"old_text": paras[0], "new_text": paras[0] + f"（{digest[:24]}）", "reason": "按本轮讨论落入正文"}],
                }

    if tool_name == "manage_outline":
        args_out.setdefault("target_kind", f_kind if f_kind in {"book_master", "volume", "stage", "chapter_plan"} else "book_master")
        args_out.setdefault("target_id", f_id)
        args_out.setdefault("volume_id", f_vol_id)
        args_out.setdefault("action", "update")
    elif tool_name == "manage_record_and_state":
        args_out.setdefault("record_id", f_id)
        args_out.setdefault("action", "update")
    elif tool_name == "manage_chapter":
        args_out.setdefault("action", "append_prose")
        args_out.setdefault("chapter_id", ctx["active_chapter_id"])
    elif tool_name == "edit_chapter_prose":
        args_out.setdefault("chapter_id", ctx["active_chapter_id"])

    prepared = _tools.prepare_write_operation(
        conn, service, pid, bid, tool_name, args_out, ctx["active_chapter_id"], f_kind, f_id, f_vol_id
    )
    if not prepared.get("ok"):
        raise ValueError(str(prepared.get("error") or "当前讨论未提取出与原稿不同的可写入改动，请补充更具体的修改意见"))

    prop = _insert_proposal_from_prepared(conn, pid, bid, session_id, turn_id, prepared, now_iso)
    reply_text = f"已根据本轮讨论整理好「**{prop['title']}**」，请核对下方前后对比无误后点击确认写入。"
    _persist_partner_turn(
        conn, service, pid, bid, session_id, turn_id, service.uid("fin_"),
        f"按本轮讨论整理定稿（{ctx['focus_label']}）",
        reply_text, "", [], [], ctx["active_chapter_id"], ctx["focus_label"],
        model_name if use_ai else "offline", now_iso,
        recorded_run_id=telemetry.get("ai_run_id", ""), output_limit=telemetry.get("max_tokens", 8192),
    )
    return {
        "ok": True,
        "source": "ai" if use_ai else "offline",
        "session_id": session_id,
        "turn_id": turn_id,
        "reply": reply_text,
        "proposal": prop,
    }
