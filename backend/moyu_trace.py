"""Real-time AI execution & reasoning trace hub for Moyu Studio.

Captures live pipeline stages, context summaries, real model reasoning/thinking
streams, output progress, and token telemetry across every AI call without
mutating provider prose/JSON contracts or writing thinking text into chapters.
"""
from __future__ import annotations

import atexit
import contextlib
import contextvars
import json
import queue
import re
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Iterator, Mapping, Sequence

MAX_TRACES_PER_SCOPE = 30
MAX_THINKING_CHARS = 24_000
MAX_OUTPUT_PREVIEW_CHARS = 360
SUBSCRIBER_QUEUE_MAX = 32
_TRACE_EMIT_INTERVAL_SEC = 0.25

_ACTIVE_META: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "moyu_ai_trace_meta", default=None
)

_TASK_DEFAULTS: dict[str, tuple[str, str, str]] = {
    # task: (channel, title, role_label)
    "assistant_chat": ("chat", "灵感助手回复", "灵感助手"),
    "agent_chat": ("chat", "AI 助手回复", "AI 助手"),
    "continue": ("studio", "续写正文", "AI 作家"),
    "polish": ("studio", "润色修订", "AI 作家"),
    "outline": ("studio", "大纲规划", "故事策划"),
    "scene": ("studio", "场景细纲", "故事策划"),
    "brainstorm": ("studio", "灵感发散", "故事策划"),
    "summary": ("studio", "章节摘要", "记忆整理"),
    "check": ("studio", "一致性核查", "质量审校"),
    "chapter_analysis": ("studio", "章后记忆分析", "记忆分析师"),
    "semantic_review": ("studio", "故事审稿", "审稿主编"),
    "probe": ("probe", "模型连接测试", "连接检测"),
}

_STAGE_LABELS: dict[str, str] = {
    "preparing": "正在装配创作资料",
    "connecting": "正在连接模型服务",
    "thinking": "模型深度思考中",
    "generating": "正在实时生成内容",
    "finalizing": "正在校验与整理结果",
    "done": "已完成",
    "canceled": "已停止",
    "error": "执行未完成",
}

_THINK_OPEN_RE = re.compile(r"<\s*(think|thinking|thought|analysis|reasoning)\s*>", re.IGNORECASE)
_THINK_CLOSE_RE = re.compile(r"<\s*/\s*(think|thinking|thought|analysis|reasoning)\s*>", re.IGNORECASE)


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _redact(text: str, secret: str) -> str:
    if not text:
        return ""
    if secret and secret in text:
        return text.replace(secret, "[REDACTED]")
    return text


def _resolve_scope(project_id: str | None = None, branch_id: str | None = None) -> tuple[str, str]:
    pid = str(project_id or "").strip()
    bid = str(branch_id or "").strip()
    if not pid or not bid:
        try:
            from . import moyu_workspace
            scope = moyu_workspace.current_scope()
            if isinstance(scope, tuple) and len(scope) >= 2:
                if not pid and scope[0]:
                    pid = str(scope[0])
                if not bid and scope[1]:
                    bid = str(scope[1])
        except Exception:
            pass
    return pid or "default-project", bid or "main"


def extract_context_summary(messages: Sequence[Mapping[str, Any]] | None, task: str) -> list[str]:
    """Safely derive a concise, human-readable list of materials sent to the model."""
    summary: list[str] = []
    if not messages:
        return summary
    total_chars = 0
    user_text = ""
    try:
        for msg in messages:
            if not isinstance(msg, Mapping):
                continue
            content = msg.get("content")
            if isinstance(content, str):
                total_chars += len(content)
                if msg.get("role") == "user":
                    user_text = content
            elif isinstance(content, list):
                for part in content:
                    if isinstance(part, Mapping) and isinstance(part.get("text"), str):
                        total_chars += len(part["text"])
                        if msg.get("role") == "user":
                            user_text += part["text"]
    except Exception:
        pass

    if user_text and "<manuscript>" in user_text and "</manuscript>" in user_text:
        try:
            raw_json = user_text.split("<manuscript>", 1)[1].split("</manuscript>", 1)[0].strip()
            material = json.loads(raw_json)
            if isinstance(material, dict):
                cur_ch = material.get("current_chapter")
                if isinstance(cur_ch, dict):
                    ch_title = str(cur_ch.get("title") or "").strip()
                    if ch_title:
                        summary.append(f"当前章：《{ch_title[:24]}》")
                prev_chs = material.get("recent_chapters") or material.get("previous_chapters") or material.get("chapters")
                if isinstance(prev_chs, list) and prev_chs:
                    summary.append(f"参考前文：{len(prev_chs)} 章")
                records = material.get("records") or material.get("world_records") or material.get("entities")
                if isinstance(records, list) and records:
                    summary.append(f"设定人物：{len(records)} 条")
                memories = material.get("memories") or material.get("memory") or material.get("story_facts")
                if isinstance(memories, list) and memories:
                    summary.append(f"已确认记忆：{len(memories)} 条")
                if material.get("story_bible_snapshot"):
                    summary.append("已挂载全书活账本")
                refs = material.get("reference_passages")
                if isinstance(refs, list) and refs:
                    summary.append(f"参考片段：{len(refs)} 处")
                if material.get("blueprint"):
                    summary.append("已带入创作总纲")
        except Exception:
            pass

    if total_chars > 0:
        if total_chars >= 1000:
            summary.append(f"输入上下文：约 {total_chars:,} 字")
        else:
            summary.append(f"输入上下文：{total_chars} 字")
    return summary[:6]


@contextlib.contextmanager
def trace_meta(
    *,
    project_id: str | None = None,
    branch_id: str | None = None,
    title: str = "",
    role_label: str = "",
    channel: str = "",
    stage_label: str = "",
    context_summary: Sequence[str] | None = None,
    extra: Mapping[str, Any] | None = None,
) -> Iterator[None]:
    """Attach human-friendly metadata for nested call_chat_completion invocations."""
    prev = _ACTIVE_META.get()
    merged = dict(prev) if isinstance(prev, dict) else {}
    if project_id:
        merged["project_id"] = str(project_id)
    if branch_id:
        merged["branch_id"] = str(branch_id)
    if title:
        merged["title"] = str(title)
    if role_label:
        merged["role_label"] = str(role_label)
    if channel:
        merged["channel"] = str(channel)
    if stage_label:
        merged["stage_label"] = str(stage_label)
    if context_summary is not None:
        merged["context_summary"] = [str(item) for item in context_summary if str(item).strip()][:6]
    if isinstance(extra, Mapping):
        merged["extra"] = {**(merged.get("extra") or {}), **dict(extra)}
    token = _ACTIVE_META.set(merged)
    try:
        yield
    finally:
        _ACTIVE_META.reset(token)


class _InlineThinkParser:
    """Read-only streaming splitter for inline <think>...</think> blocks.

    Never modifies provider prose; only classifies text for the trace panel.
    """

    def __init__(self) -> None:
        self._buf = ""
        self._in_think = False
        self.saw_inline_think = False

    def feed(self, piece: str) -> tuple[str, str]:
        """Return (thinking_delta, visible_delta)."""
        if not piece:
            return "", ""
        self._buf += piece
        think_out: list[str] = []
        vis_out: list[str] = []
        while self._buf:
            if not self._in_think:
                m = _THINK_OPEN_RE.search(self._buf)
                if m:
                    if m.start() > 0:
                        vis_out.append(self._buf[:m.start()])
                    self._buf = self._buf[m.end():]
                    self._in_think = True
                    self.saw_inline_think = True
                    continue
                # Hold back possible partial opening tag like "<thi"
                lt = self._buf.rfind("<")
                if lt >= 0 and len(self._buf) - lt <= 14:
                    if lt > 0:
                        vis_out.append(self._buf[:lt])
                        self._buf = self._buf[lt:]
                    break
                vis_out.append(self._buf)
                self._buf = ""
            else:
                m = _THINK_CLOSE_RE.search(self._buf)
                if m:
                    if m.start() > 0:
                        think_out.append(self._buf[:m.start()])
                    self._buf = self._buf[m.end():]
                    self._in_think = False
                    continue
                lt = self._buf.rfind("<")
                if lt >= 0 and len(self._buf) - lt <= 16:
                    if lt > 0:
                        think_out.append(self._buf[:lt])
                        self._buf = self._buf[lt:]
                    break
                think_out.append(self._buf)
                self._buf = ""
        return "".join(think_out), "".join(vis_out)

    def flush(self) -> tuple[str, str]:
        if not self._buf:
            return "", ""
        rem = self._buf
        self._buf = ""
        return (rem, "") if self._in_think else ("", rem)


class TraceSession:
    """Active handle bound to a single model invocation."""

    def __init__(self, hub: StudioAITraceHub, trace_id: str, scope: tuple[str, str], secret: str) -> None:
        self._hub = hub
        self.trace_id = trace_id
        self._scope = scope
        self._secret = secret
        self._inline = _InlineThinkParser()
        self._last_emit_mono = 0.0
        self._last_output_emit_mono = 0.0
        self._sent_first_thinking = False
        self._sent_first_output = False
        self._thinking_start_mono: float | None = None
        self._thinking_end_mono: float | None = None
        self._finished = False

    def mark_connecting(self) -> None:
        if self._finished:
            return
        self._hub._update(
            self._scope,
            self.trace_id,
            stage="connecting",
            step_updates=[("context", "done", None), ("connect", "running", None)],
            force_emit=True,
        )

    def append_thinking(self, piece: str, *, mode: str = "streaming", cumulative: bool = False) -> None:
        if self._finished or not piece:
            return
        clean = _redact(piece, self._secret)
        if not clean:
            return
        now = time.monotonic()
        if self._thinking_start_mono is None:
            self._thinking_start_mono = now
        self._thinking_end_mono = now
        thinking_ms = int((self._thinking_end_mono - self._thinking_start_mono) * 1000)
        force = (not self._sent_first_thinking) or (now - self._last_emit_mono) >= _TRACE_EMIT_INTERVAL_SEC
        if force:
            self._sent_first_thinking = True
            self._last_emit_mono = now
        self._hub._append_thinking(
            self._scope,
            self.trace_id,
            clean,
            mode=mode,
            cumulative=cumulative,
            thinking_ms=thinking_ms,
            force_emit=force,
        )

    def append_output(self, piece: str) -> None:
        if self._finished or not piece:
            return
        clean = _redact(piece, self._secret)
        if not clean:
            return
        think_part, vis_part = self._inline.feed(clean)
        if think_part:
            self.append_thinking(think_part, mode="inline_tag", cumulative=False)
        if vis_part:
            now = time.monotonic()
            force = (not self._sent_first_output) or (now - self._last_output_emit_mono) >= _TRACE_EMIT_INTERVAL_SEC
            if force:
                self._sent_first_output = True
                self._last_output_emit_mono = now
            self._hub._append_output(
                self._scope,
                self.trace_id,
                vis_part,
                force_emit=force,
                omit_thinking_text=True,
            )

    def finish(
        self,
        status: str,
        *,
        returned_model: str = "",
        usage: Mapping[str, Any] | None = None,
        error: str = "",
        elapsed_ms: int | None = None,
    ) -> None:
        if self._finished:
            return
        self._finished = True
        think_rem, vis_rem = self._inline.flush()
        if think_rem:
            self._hub._append_thinking(
                self._scope, self.trace_id, think_rem, mode="inline_tag", cumulative=False,
                thinking_ms=int(((self._thinking_end_mono or time.monotonic()) - (self._thinking_start_mono or time.monotonic())) * 1000),
                force_emit=False,
            )
        if vis_rem:
            self._hub._append_output(self._scope, self.trace_id, vis_rem, force_emit=False)
        self._hub._finish(
            self._scope,
            self.trace_id,
            status=status,
            returned_model=_redact(str(returned_model or ""), self._secret),
            usage=usage,
            error=_redact(str(error or ""), self._secret),
            elapsed_ms=elapsed_ms,
        )


class StudioAITraceHub:
    """Thread-safe, per-(project, branch) live trace store and pub-sub hub."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._seq = 0
        self._scopes: dict[tuple[str, str], list[dict[str, Any]]] = {}
        self._subscribers: dict[tuple[str, str], list[queue.Queue[dict[str, Any]]]] = {}
        self._shutdown = threading.Event()

    def is_shutting_down(self) -> bool:
        return self._shutdown.is_set()

    def shutdown(self) -> None:
        self._shutdown.set()
        with self._lock:
            for subs in self._subscribers.values():
                for q in subs:
                    try:
                        q.put_nowait({"event": "shutdown"})
                    except queue.Full:
                        pass

    def _next_seq(self) -> int:
        self._seq += 1
        return self._seq

    def _public_snapshot(self, rec: dict[str, Any], *, include_thinking_text: bool = True) -> dict[str, Any]:
        elapsed = rec.get("elapsed_ms")
        if rec.get("status") == "running" and isinstance(rec.get("_started_mono"), (int, float)):
            elapsed = max(0, int((time.monotonic() - rec["_started_mono"]) * 1000))
        thinking_text = rec["thinking_text"] if include_thinking_text else ""
        snap = {
            "id": rec["id"],
            "project_id": rec["project_id"],
            "branch_id": rec["branch_id"],
            "task": rec["task"],
            "channel": rec["channel"],
            "title": rec["title"],
            "role_label": rec["role_label"],
            "model": rec["model"],
            "returned_model": rec["returned_model"],
            "api_protocol": rec["api_protocol"],
            "status": rec["status"],
            "stage": rec["stage"],
            "stage_label": rec["stage_label"],
            "steps": [dict(s) for s in rec["steps"]],
            "context_summary": list(rec["context_summary"]),
            "thinking_mode": rec["thinking_mode"],
            "thinking_text": thinking_text,
            "thinking_chars": rec["thinking_chars"],
            "thinking_truncated": rec["thinking_truncated"],
            "thinking_ms": rec["thinking_ms"],
            "output_chars": rec["output_chars"],
            "output_preview": rec["output_preview"],
            "prompt_tokens": rec["prompt_tokens"],
            "completion_tokens": rec["completion_tokens"],
            "reasoning_tokens": rec["reasoning_tokens"],
            "started_at": rec["started_at"],
            "updated_at": rec["updated_at"],
            "elapsed_ms": int(elapsed or 0),
            "error": rec["error"],
            "seq": rec["seq"],
        }
        if not include_thinking_text and rec["thinking_chars"] > 0:
            snap["thinking_text_unchanged"] = True
        return snap

    def _broadcast_locked(self, scope: tuple[str, str], event_name: str, payload: dict[str, Any]) -> None:
        subs = self._subscribers.get(scope)
        if not subs:
            return
        msg = {"event": event_name, "data": payload}
        coalesce_id = (
            payload.get("id")
            if event_name == "trace" and isinstance(payload, dict) and payload.get("status") == "running"
            else None
        )
        coalesce_has_thought = bool(payload.get("thinking_text")) if coalesce_id else False
        for q in list(subs):
            if coalesce_id:
                try:
                    with q.mutex:
                        q_items = q.queue
                        if q_items:
                            kept = []
                            for existing in q_items:
                                ex_data = existing.get("data") if isinstance(existing, dict) else None
                                same_running = (
                                    isinstance(existing, dict)
                                    and existing.get("event") == "trace"
                                    and isinstance(ex_data, dict)
                                    and ex_data.get("id") == coalesce_id
                                    and ex_data.get("status") == "running"
                                    # 若新帧省略了 thinking_text 而旧帧带有 thinking_text，避免丢弃首次思考快照
                                    and (coalesce_has_thought or not ex_data.get("thinking_text"))
                                )
                                if not same_running:
                                    kept.append(existing)
                            if len(kept) != len(q_items):
                                q_items.clear()
                                q_items.extend(kept)
                except Exception:
                    pass
            try:
                q.put_nowait(msg)
            except queue.Full:
                try:
                    with q.mutex:
                        q_items = q.queue
                        evict_idx = next(
                            (
                                idx for idx, existing in enumerate(q_items)
                                if isinstance(existing, dict)
                                and existing.get("event") == "trace"
                                and isinstance(existing.get("data"), dict)
                                and existing["data"].get("status") == "running"
                                and not existing["data"].get("thinking_text")
                            ),
                            0,
                        )
                        if q_items:
                            del q_items[evict_idx]
                        q_items.append(msg)
                        q.not_empty.notify()
                except Exception:
                    try:
                        q.get_nowait()
                    except queue.Empty:
                        pass
                    try:
                        q.put_nowait(msg)
                    except queue.Full:
                        pass

    def _find_locked(self, scope: tuple[str, str], trace_id: str) -> dict[str, Any] | None:
        items = self._scopes.get(scope)
        if not items:
            return None
        for item in reversed(items):
            if item["id"] == trace_id:
                return item
        return None

    def begin_provider_trace(
        self,
        *,
        task: str,
        model: str,
        api_protocol: str,
        messages: Sequence[Mapping[str, Any]] | None,
        secret: str = "",
        thinking_disabled: bool = False,
    ) -> TraceSession:
        meta = _ACTIVE_META.get() or {}
        pid, bid = _resolve_scope(meta.get("project_id"), meta.get("branch_id"))
        scope = (pid, bid)
        default_channel, default_title, default_role = _TASK_DEFAULTS.get(
            str(task or ""), ("studio", f"AI 任务（{task}）", "AI 助手")
        )
        channel = str(meta.get("channel") or default_channel)
        title = str(meta.get("title") or default_title)
        role_label = str(meta.get("role_label") or default_role)
        ctx_summary = list(meta.get("context_summary") or []) or extract_context_summary(messages, task)
        now_iso = _now_iso()
        trace_id = "trace_" + uuid.uuid4().hex[:16]
        ctx_detail = " · ".join(ctx_summary[:3]) if ctx_summary else "已装配本轮提示词"
        steps = [
            {"key": "context", "label": "读取资料", "status": "done", "detail": ctx_detail},
            {"key": "connect", "label": "连接模型", "status": "running", "detail": _redact(str(model or ""), secret)},
            {"key": "thinking", "label": "深度思考", "status": "skipped" if thinking_disabled else "pending",
             "detail": "已按设置关闭思考" if thinking_disabled else ""},
            {"key": "generating", "label": "生成输出", "status": "pending", "detail": ""},
        ]
        rec: dict[str, Any] = {
            "id": trace_id,
            "project_id": pid,
            "branch_id": bid,
            "task": str(task or "continue"),
            "channel": channel,
            "title": title,
            "role_label": role_label,
            "model": _redact(str(model or ""), secret),
            "returned_model": "",
            "api_protocol": str(api_protocol or "chat_completions"),
            "status": "running",
            "stage": "connecting",
            "stage_label": _STAGE_LABELS["connecting"],
            "steps": steps,
            "context_summary": ctx_summary,
            "thinking_mode": "disabled" if thinking_disabled else "pending",
            "thinking_text": "",
            "thinking_chars": 0,
            "thinking_truncated": False,
            "thinking_ms": 0,
            "output_chars": 0,
            "output_preview": "",
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "reasoning_tokens": 0,
            "started_at": now_iso,
            "updated_at": now_iso,
            "_started_mono": time.monotonic(),
            "elapsed_ms": 0,
            "error": "",
            "seq": 0,
            "_thinking_emitted_chars": 0,
        }
        with self._lock:
            rec["seq"] = self._next_seq()
            bucket = self._scopes.setdefault(scope, [])
            bucket.append(rec)
            if len(bucket) > MAX_TRACES_PER_SCOPE:
                del bucket[:-MAX_TRACES_PER_SCOPE]
            if channel != "probe":
                self._broadcast_locked(scope, "trace", self._public_snapshot(rec))
        return TraceSession(self, trace_id, scope, secret)

    def _set_step_locked(self, rec: dict[str, Any], key: str, status: str, detail: str | None = None) -> None:
        for step in rec["steps"]:
            if step["key"] == key:
                step["status"] = status
                if detail is not None:
                    step["detail"] = detail
                return

    def _update(
        self,
        scope: tuple[str, str],
        trace_id: str,
        *,
        stage: str | None = None,
        step_updates: Sequence[tuple[str, str, str | None]] = (),
        force_emit: bool = False,
    ) -> None:
        with self._lock:
            rec = self._find_locked(scope, trace_id)
            if rec is None or rec["status"] != "running":
                return
            if stage:
                rec["stage"] = stage
                rec["stage_label"] = _STAGE_LABELS.get(stage, stage)
            for key, st, detail in step_updates:
                self._set_step_locked(rec, key, st, detail)
            rec["updated_at"] = _now_iso()
            rec["seq"] = self._next_seq()
            if force_emit and rec["channel"] != "probe":
                self._broadcast_locked(scope, "trace", self._public_snapshot(rec))

    def _append_thinking(
        self,
        scope: tuple[str, str],
        trace_id: str,
        piece: str,
        *,
        mode: str,
        cumulative: bool,
        thinking_ms: int,
        force_emit: bool,
    ) -> None:
        with self._lock:
            rec = self._find_locked(scope, trace_id)
            if rec is None or rec["status"] != "running":
                return
            if rec["thinking_mode"] == "disabled":
                # 严守隐私与关闭思考合同：用户显式关闭思考时，绝不保存或展示服务商意外返回的思考原文
                self._set_step_locked(rec, "thinking", "skipped", "已按设置关闭思考（已屏蔽意外思考字段）")
                rec["updated_at"] = _now_iso()
                rec["seq"] = self._next_seq()
                return
            if cumulative:
                # Responses .done events send full text; only replace when longer than streamed content
                if len(piece) > rec["thinking_chars"]:
                    rec["thinking_chars"] = len(piece)
                    if len(piece) > MAX_THINKING_CHARS:
                        rec["thinking_text"] = piece[:MAX_THINKING_CHARS]
                        rec["thinking_truncated"] = True
                    else:
                        rec["thinking_text"] = piece
            else:
                rec["thinking_chars"] += len(piece)
                if len(rec["thinking_text"]) < MAX_THINKING_CHARS:
                    room = MAX_THINKING_CHARS - len(rec["thinking_text"])
                    rec["thinking_text"] += piece[:room]
                    if len(piece) > room:
                        rec["thinking_truncated"] = True
                else:
                    rec["thinking_truncated"] = True
            if rec["thinking_mode"] in {"pending", "direct"}:
                rec["thinking_mode"] = mode
            rec["thinking_ms"] = max(rec["thinking_ms"], int(thinking_ms))
            if rec["stage"] in {"preparing", "connecting", "thinking"}:
                rec["stage"] = "thinking"
                rec["stage_label"] = _STAGE_LABELS["thinking"]
            self._set_step_locked(rec, "connect", "done")
            self._set_step_locked(
                rec,
                "thinking",
                "running" if rec["output_chars"] == 0 else "done",
                f"已思考 {rec['thinking_chars']} 字",
            )
            rec["updated_at"] = _now_iso()
            rec["seq"] = self._next_seq()
            if force_emit and rec["channel"] != "probe":
                rec["_thinking_emitted_chars"] = len(rec["thinking_text"])
                self._broadcast_locked(scope, "trace", self._public_snapshot(rec))

    def _append_output(
        self,
        scope: tuple[str, str],
        trace_id: str,
        piece: str,
        *,
        force_emit: bool,
        omit_thinking_text: bool = False,
    ) -> None:
        with self._lock:
            rec = self._find_locked(scope, trace_id)
            if rec is None or rec["status"] != "running":
                return
            rec["output_chars"] += len(piece)
            if len(rec["output_preview"]) < MAX_OUTPUT_PREVIEW_CHARS:
                room = MAX_OUTPUT_PREVIEW_CHARS - len(rec["output_preview"])
                rec["output_preview"] += piece[:room]
            self._set_step_locked(rec, "connect", "done")
            if rec["thinking_chars"] > 0:
                self._set_step_locked(rec, "thinking", "done", f"已思考 {rec['thinking_chars']} 字")
            elif rec["thinking_mode"] == "pending":
                rec["thinking_mode"] = "direct"
                self._set_step_locked(rec, "thinking", "skipped", "直出模式（模型未返回思考过程）")
            rec["stage"] = "generating"
            rec["stage_label"] = _STAGE_LABELS["generating"]
            self._set_step_locked(rec, "generating", "running", f"已生成 {rec['output_chars']} 字")
            rec["updated_at"] = _now_iso()
            rec["seq"] = self._next_seq()
            if force_emit and rec["channel"] != "probe":
                cur_think_len = len(rec["thinking_text"])
                can_omit = bool(omit_thinking_text and rec.get("_thinking_emitted_chars", 0) >= cur_think_len and cur_think_len > 0)
                if not can_omit:
                    rec["_thinking_emitted_chars"] = cur_think_len
                self._broadcast_locked(
                    scope, "trace",
                    self._public_snapshot(rec, include_thinking_text=not can_omit),
                )

    def _finish(
        self,
        scope: tuple[str, str],
        trace_id: str,
        *,
        status: str,
        returned_model: str,
        usage: Mapping[str, Any] | None,
        error: str,
        elapsed_ms: int | None,
    ) -> None:
        with self._lock:
            rec = self._find_locked(scope, trace_id)
            if rec is None:
                return
            rec["status"] = status
            if returned_model:
                rec["returned_model"] = returned_model
            if isinstance(usage, Mapping):
                def _count(value: Any, alias: Any, previous: int) -> int:
                    # A provider may also send compatibility aliases. An explicit
                    # zero takes precedence over those aliases, just like any count.
                    if value is None:
                        value = alias
                    if isinstance(value, bool) or (isinstance(value, float) and not value.is_integer()):
                        return previous
                    try:
                        return max(0, int(value))
                    except (TypeError, ValueError, OverflowError):
                        return previous

                details = usage.get("completion_tokens_details")
                reasoning = details.get("reasoning_tokens") if isinstance(details, Mapping) else None
                rec["prompt_tokens"] = _count(
                    usage.get("prompt_tokens"), usage.get("input_tokens"), rec["prompt_tokens"] or 0)
                rec["completion_tokens"] = _count(
                    usage.get("completion_tokens"), usage.get("output_tokens"), rec["completion_tokens"] or 0)
                rec["reasoning_tokens"] = _count(
                    reasoning, usage.get("reasoning_tokens"), rec["reasoning_tokens"] or 0)
            if elapsed_ms is not None:
                rec["elapsed_ms"] = max(0, int(elapsed_ms))
            elif isinstance(rec.get("_started_mono"), (int, float)):
                rec["elapsed_ms"] = max(0, int((time.monotonic() - rec["_started_mono"]) * 1000))
            rec["error"] = error
            self._set_step_locked(rec, "connect", "done" if status != "error" or rec["thinking_chars"] or rec["output_chars"] else "error")
            if rec["thinking_chars"] > 0:
                self._set_step_locked(rec, "thinking", "done", f"思考 {rec['thinking_chars']} 字")
            elif rec["thinking_mode"] == "pending":
                if rec["reasoning_tokens"] > 0:
                    rec["thinking_mode"] = "hidden_tokens"
                    self._set_step_locked(rec, "thinking", "done", f"内部推理 {rec['reasoning_tokens']} token（模型未公开原文）")
                else:
                    rec["thinking_mode"] = "direct"
                    self._set_step_locked(rec, "thinking", "skipped", "直出模式（未返回思考过程）")
            if status == "success":
                rec["stage"] = "done"
                rec["stage_label"] = _STAGE_LABELS["done"]
                self._set_step_locked(rec, "generating", "done", f"共 {rec['output_chars']} 字")
            elif status == "canceled":
                rec["stage"] = "canceled"
                rec["stage_label"] = _STAGE_LABELS["canceled"]
                self._set_step_locked(rec, "generating", "skipped", "已手动停止")
            else:
                rec["stage"] = "error"
                rec["stage_label"] = _STAGE_LABELS["error"]
                self._set_step_locked(rec, "generating", "error", error[:80] if error else "调用失败")
            rec["updated_at"] = _now_iso()
            rec["seq"] = self._next_seq()
            if rec["channel"] != "probe":
                self._broadcast_locked(scope, "trace", self._public_snapshot(rec))

    def recent(self, project_id: str, branch_id: str, *, limit: int = 20, include_probes: bool = False) -> list[dict[str, Any]]:
        scope = _resolve_scope(project_id, branch_id)
        with self._lock:
            items = list(self._scopes.get(scope) or [])
            if not include_probes:
                items = [item for item in items if item.get("channel") != "probe"]
            items = items[-max(1, min(limit, MAX_TRACES_PER_SCOPE)):]
            return [self._public_snapshot(item) for item in reversed(items)]

    def clear_scope(self, project_id: str, branch_id: str) -> None:
        scope = _resolve_scope(project_id, branch_id)
        with self._lock:
            bucket = self._scopes.get(scope)
            if bucket is not None:
                self._scopes[scope] = [item for item in bucket if item.get("status") == "running"]
            self._broadcast_locked(scope, "cleared", {"project_id": scope[0], "branch_id": scope[1]})

    def subscribe(self, project_id: str, branch_id: str) -> tuple[queue.Queue[dict[str, Any]], Any]:
        scope = _resolve_scope(project_id, branch_id)
        q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=SUBSCRIBER_QUEUE_MAX)
        with self._lock:
            subs = self._subscribers.setdefault(scope, [])
            while len(subs) >= 16:
                stale = subs.pop(0)
                try:
                    stale.put_nowait({"event": "shutdown", "data": {}})
                except queue.Full:
                    try:
                        stale.get_nowait()
                    except queue.Empty:
                        pass
                    try:
                        stale.put_nowait({"event": "shutdown", "data": {}})
                    except queue.Full:
                        pass
            subs.append(q)

        def unsubscribe() -> None:
            with self._lock:
                subs = self._subscribers.get(scope)
                if subs and q in subs:
                    subs.remove(q)
                    if not subs:
                        self._subscribers.pop(scope, None)

        return q, unsubscribe


TRACE_HUB = StudioAITraceHub()
atexit.register(TRACE_HUB.shutdown)


def begin_provider_trace(**kwargs: Any) -> TraceSession | None:
    try:
        return TRACE_HUB.begin_provider_trace(**kwargs)
    except Exception:
        return None
