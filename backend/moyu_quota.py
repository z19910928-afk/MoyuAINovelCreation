"""Shared daily model usage. Ledger timestamps remain in UTC across upgrades."""
from __future__ import annotations

from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
import sqlite3
from typing import Any, Callable

from .moyu_provider import ProviderCanceled, ProviderDispatchStopped, ProviderError, usage_accounting


BEIJING = timezone(timedelta(hours=8))


class DailyLimitReached(ValueError):
    """No new model request may be dispatched for this project today."""


def day_window(now: datetime | None = None) -> tuple[str, str, str]:
    """Return the Beijing calendar date and its half-open UTC interval."""
    local = (now or datetime.now(timezone.utc)).astimezone(BEIJING)
    start = local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    return local.date().isoformat(), start.isoformat(), (start + timedelta(days=1)).isoformat()


# One run can contain several model calls. Expand its small, bounded ledger only
# for metered multi-call runs. Old and single-call runs retain the original row.
# Use UTC instants, including for reservations created before the timezone change.
_LEDGER = (
    " FROM ai_run a LEFT JOIN app_quota_reservation q ON q.ai_run_id=a.id "
    "LEFT JOIN json_each(CASE WHEN json_valid(a.token_json) THEN a.token_json ELSE '{}' END,"
    "'$.provider_calls') c ON c.type='object' WHERE "
)
_WHEN = "COALESCE(json_extract(c.value,'$.started_at'),q.created_at)"
_ACTIVE = (
    f"(({_WHEN}>=? AND {_WHEN}<? "
    "AND q.status IN ('reserved','dispatched','consumed','unknown')) "
    "OR (q.ai_run_id IS NULL AND a.started_at>=? AND a.started_at<? "
    "AND a.mode<>'offline' AND a.status IN ('success','queued','running','unknown') "
    # An offline queue entry still has mode='queued' until completion.
    # Only exempt a known offline snapshot. Keep ambiguous legacy rows counted.
    "AND NOT (a.mode='queued' AND a.status IN ('queued','running') "
    "AND a.model='离线创作助手' AND c.key IS NULL AND CASE WHEN json_valid(a.consent_json) THEN "
    "(json_extract(a.consent_json,'$.provider_config.base_url') IS '' OR "
    "json_extract(a.consent_json,'$.provider_config.model') IS '') ELSE 0 END)))"
)
QUOTA_FROM = _LEDGER + "a.project_id=? AND " + _ACTIVE
QUOTA_FROM_ALL = _LEDGER + _ACTIVE
TOKEN_COLUMN = "COALESCE(c.value,a.token_json) AS token_json"
COST_COLUMN = "COALESCE(json_extract(c.value,'$.cost'),a.cost_json) AS cost_json"
# v0.1.16 recorded a single usage total and a validated dispatch count, but
# no per-call timestamps. Count its calls on the reserved day, its tokens once.
_PREVIOUS_CALLS = "json_extract(a.consent_json,'$.budgeted_continuation_report.dispatched_calls')"
CALL_COUNT = (
    "CASE WHEN c.key IS NULL AND a.mode='provider' AND q.ai_run_id IS NOT NULL "
    "AND json_valid(a.consent_json) THEN "
    f"CASE WHEN typeof({_PREVIOUS_CALLS})='integer' AND {_PREVIOUS_CALLS} BETWEEN 2 AND 24 "
    f"THEN {_PREVIOUS_CALLS} ELSE 1 END ELSE 1 END"
)


def used_count(conn: sqlite3.Connection, project: str, start: str, end: str) -> int:
    return conn.execute(f"SELECT COALESCE(SUM({CALL_COUNT}),0)" + QUOTA_FROM,
                        (project, start, end, start, end)).fetchone()[0]


def ai_usage_accounting(result: dict[str, Any]) -> dict[str, Any]:
    """Keep saved uncertainty when validating both new and legacy token records."""
    raw = result.get("usage")
    accounting = usage_accounting(raw, result.get("usage_accounting"))
    saved_state = result.get("usage_state")
    if saved_state is None:
        return accounting
    if not isinstance(saved_state, str) or saved_state not in {
            "unknown", "partial", "inconsistent", "reported", "not_applicable"}:
        saved_state = "inconsistent"
    if saved_state == "not_applicable":
        if accounting["state"] == "unknown":
            return accounting
        saved_state = "inconsistent"
    if saved_state == "reported" or accounting["state"] == "inconsistent":
        return accounting
    if saved_state == "unknown" and accounting["reported_tokens_lower_bound"]:
        saved_state = "partial"
    return usage_accounting(raw, {
        "state": saved_state, "total_tokens": None,
        "reported_tokens_lower_bound": accounting["reported_tokens_lower_bound"],
        "source": {"unknown": "unknown", "partial": "partial_provider_counters",
                   "inconsistent": "inconsistent_provider_counters"}[saved_state],
    })


def summarize_calls(produced: list[dict[str, Any]]) -> tuple[Any, str, dict[str, Any] | None, str]:
    """把每轮真实用量汇总成一份可核对的记账。

    只有全部轮次都报告了用量才算 ``reported``；只报告了一部分就降级为
    ``partial``，绝不把部分用量当成完整用量上报。
    """
    if not produced:
        return None, "not_applicable", None, "not_dispatched"
    observations = [ai_usage_accounting(item) for item in produced]
    if all(item["state"] == "reported" for item in observations):
        merged = {"total_tokens": sum(item["total_tokens"] for item in observations)}
        for name in ("prompt_tokens", "completion_tokens"):
            parts = [item["usage"].get(name) for item in produced]
            if all(value is not None for value in parts):
                merged[name] = sum(parts)
        return merged, "reported", None, "usage_reported"
    lower_bound = sum(item["reported_tokens_lower_bound"] for item in observations)
    state = ("inconsistent" if any(item["state"] == "inconsistent" for item in observations)
             else "partial" if any(item["state"] != "unknown" for item in observations)
             else "unknown")
    return None, state, {"state": state, "total_tokens": None,
                         "reported_tokens_lower_bound": lower_bound,
                         "source": "unknown" if state == "unknown" else state + "_provider_counters"}, "unknown"


class RequestLedger:
    """One task owner. Record a durable dispatch intent before each network write.

    The queue/Studio has already reserved the first slot. A later round or a
    parameter retry must obtain another one under the same database write lock.
    Only counts and request evidence are stored here, never prompts or replies.
    """

    def __init__(self, service: Any, project: str, run_id: str, *,
                 can_dispatch: Callable[[], bool] | None = None):
        self.can_dispatch = can_dispatch
        self.service = service
        self.project = project
        self.run_id = run_id
        self.calls: list[dict[str, Any]] = []

    def _save(self, db: sqlite3.Connection, calls: list[dict[str, Any]]) -> None:
        row = db.execute(
            "UPDATE ai_run SET token_json=json_set(token_json,'$.provider_calls',json(?)) "
            "WHERE id=? AND project_id=? AND status='running'",
            (json.dumps(calls, ensure_ascii=False, allow_nan=False), self.run_id, self.project),
        )
        if row.rowcount != 1:
            raise ValueError("模型任务已结束，不能继续发送。")

    def _before_send(self, audit: dict[str, Any]) -> None:
        from .moyu_settings import project_daily_limit

        estimate = (len(json.dumps(audit["payload"], ensure_ascii=False)) + 3) // 4
        with closing(self.service.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            reservation = db.execute(
                "SELECT status, created_at FROM app_quota_reservation WHERE ai_run_id=? AND project_id=?",
                (self.run_id, self.project),
            ).fetchone()
            if reservation and reservation[0] == "released" and db.execute(
                    "SELECT 1 FROM ai_run WHERE id=? AND project_id=? AND status='canceled'",
                    (self.run_id, self.project)).fetchone():
                raise ProviderCanceled()
            if not reservation or reservation[0] not in {"reserved", "dispatched"}:
                raise ValueError("缺少有效的模型请求预留。")
            if db.execute("SELECT 1 FROM app_ai_job WHERE ai_run_id=? AND cancel_requested=1",
                          (self.run_id,)).fetchone():
                raise ProviderCanceled()
            instant = self.service.now()
            day, start, end = day_window(datetime.fromisoformat(instant))
            expired = not start <= reservation[1] < end
            # The author may lower the daily cap after reserving a task.
            # A same-day first call already owns exactly one of the counted slots.
            limit = project_daily_limit(db, self.project)
            own_slot = int(not self.calls and not expired)
            if limit and used_count(db, self.project, start, end) - own_slot >= limit:
                raise ProviderError("已达到今日生成上限，未继续发送。", code="quota_exhausted")
            if not self.calls:
                db.execute("UPDATE app_quota_reservation SET status='dispatched',day=?,created_at=?,updated_at=? WHERE ai_run_id=?",
                           (day, instant, instant, self.run_id))
            params = audit["effective_parameters"]
            output_limit = next((params[k] for k in ("max_tokens", "max_output_tokens", "max_completion_tokens")
                                 if k in params), None)
            record = {"started_at": instant, "request_id": audit["request_id"],
                      "request_sha256": audit["request_sha256"], "max_tokens": output_limit,
                      "usage_state": "unknown", "estimated_total_tokens": estimate,
                      "cost": {"estimated_cost": round(estimate / 1000 * self.service.AI_COST_PER_1K, 8)}}
            self._save(db, [*self.calls, record])
        self.calls.append(record)

    def _settle(self, offset: int, result: dict[str, Any], *, failed: bool) -> None:
        if len(self.calls) == offset:
            return
        audit = result.get("request_audit") or {}
        attempts = audit.get("attempts") or [audit]
        by_id = {item.get("request_id"): item for item in attempts}
        for call in self.calls[offset:]:
            evidence = by_id.get(call["request_id"], {})
            if evidence.get("dispatched") is False:
                self.calls.remove(call)
                continue
            for key in ("provider_request_id", "http_status"):
                if key in evidence:
                    call[key] = evidence[key]
            call["outcome"] = "error" if failed or evidence.get("http_status", 200) != 200 else "success"
            if call["request_id"] == audit.get("request_id"):
                for key in ("usage", "usage_state", "usage_accounting"):
                    if key in result:
                        call[key] = result[key]
                call["estimated_total_tokens"] += (len(result.get("text") or "") + 3) // 4
                call["cost"]["estimated_cost"] = round(
                    call["estimated_total_tokens"] / 1000 * self.service.AI_COST_PER_1K, 8)
        if len(self.calls) > 1:
            result["provider_calls"] = self.calls.copy()
        # Preserve completed rounds even if the process stops before the next
        # dispatch or the parent result is committed.
        with closing(self.service.connect()) as db, db:
            self._save(db, self.calls)

    def send(self, sender: Callable[..., dict[str, Any]], *args: Any, **kwargs: Any) -> dict[str, Any]:
        offset = len(self.calls)
        if self.can_dispatch is not None:
            kwargs["can_dispatch"] = self.can_dispatch
        try:
            result = sender(*args, on_dispatch=self._before_send, **kwargs)
        except ProviderError as exc:
            self._settle(offset, exc.partial_result, failed=True)
            if isinstance(exc, ProviderDispatchStopped):
                # _settle removed only the explicitly unsent intent. A rejected
                # first attempt still counts if the compatibility retry stopped.
                audit = exc.partial_result.get("request_audit") or {}
                exc.confirmed_unsent = (not self.calls and not exc.request_dispatched
                                        and audit.get("request_id") == self.run_id
                                        and audit.get("dispatched") is False)
                if self.calls:
                    exc.partial_result["provider_calls"] = self.calls.copy()
            raise
        self._settle(offset, result, failed=False)
        return result
