"""Bounded, cancellable OpenAI-compatible Chat and Responses transport.

This module owns no database transaction. The caller must reserve its budget
before dispatch and persist each ``on_chunk`` callback in a short transaction.
Interrupted generation requests are never automatically retried. An explicit
HTTP 400 output limit rejection permits one smaller, separately metered request.
"""
from __future__ import annotations

import hashlib
import http.client
import json
import math
import re
import socket
import ssl
import threading
import time
import uuid
from datetime import datetime, timezone
from types import MappingProxyType
from typing import Any, Callable, Mapping, TypeGuard
from urllib.parse import unquote, urlsplit, urlunsplit


MAX_REQUEST_BYTES = 12_000_000
MAX_RESPONSE_BYTES = 8_000_000
MAX_LINE_BYTES = 256_000
MAX_JSON_DEPTH = 24
FINISH_REASONS = {"stop", "length", "content_filter", "tool_calls", "function_call"}
API_PROTOCOLS = {"chat_completions", "responses", "anthropic_messages"}
TRANSPORT_DEFAULTS = {
    "provider": "openai_compatible", "custom_request_path": "", "models_path": "", "user_agent": "",
}
CONNECTION_PROVIDERS = {"openai_compatible", "openai", "deepseek", "qwen", "siliconflow", "ollama"}

_CAPS_LOCK = threading.RLock()
_DISCOVERED_MODEL_CAPS: dict[tuple[str, str], dict[str, Any]] = {}
_LEARNED_OUTPUT_CEILINGS: dict[tuple[str, str], int] = {}
_CONTEXT_CAP_KEYS = (
    "context_length", "context_window", "max_context_length", "input_token_limit",
    "max_input_tokens", "max_model_len", "max_seq_len", "num_ctx", "n_ctx", "max_context_tokens",
)
_OUTPUT_CAP_KEYS = (
    "max_output_tokens", "output_token_limit", "max_completion_tokens",
    "max_tokens", "max_generated_tokens",
)
_NESTED_CAP_KEYS = ("top_provider", "limits", "architecture", "model_info", "details")
_MODEL_SUFFIX_TOKENS_RE = re.compile(r"(?i)(?:^|[-_:/@])(\d+(?:\.\d+)?)\s*([mk])(?:$|[-_:/@])")
_CEILING_RANGE_RE = re.compile(
    r"(?:\[\s*\d+\s*,\s*(\d{3,6})\s*\]|"
    r"(?:<=|less than or equal to|at most|maximum(?: is| of| allowed)?|max(?:imum)?(?: value)?(?: is)?|exceeds?|不超过|上限(?:为|是)?|1\s*(?:to|[至到~-])\s*)\s*(\d{3,6}))",
    re.IGNORECASE,
)


def _normalize_service_key(url: str) -> str:
    raw = str(url or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlsplit(raw)
        path = re.sub(r"/(?:chat/completions|responses|messages|models)/?$", "", parsed.path.rstrip("/"))
        return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}{path}"
    except ValueError:
        return raw.rstrip("/").lower()


def _positive_cap_int(value: Any, low: int, high: int) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if low <= value <= high else None
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        number = int(value)
        return number if low <= number <= high else None
    if isinstance(value, str):
        # Capability hints are optional. Invalid or excessively long digits must
        # not prevent the user from seeing the rest of a model catalogue.
        digits = value.strip().lstrip("0")
        if digits.isdecimal() and len(digits) <= len(str(high)):
            number = int(digits)
            return number if low <= number <= high else None
    return None


def extract_api_model_capabilities(row: Mapping[str, Any] | None) -> dict[str, Any]:
    """从 /models 响应条目中提取服务商声明的上下文窗口与最大输出上限。"""
    if not isinstance(row, Mapping):
        return {}
    sources: list[Mapping[str, Any]] = [row]
    for nested_key in _NESTED_CAP_KEYS:
        nested = row.get(nested_key)
        if isinstance(nested, Mapping):
            sources.append(nested)
    ctx = None
    out = None
    for source in sources:
        if ctx is None:
            for key in _CONTEXT_CAP_KEYS:
                if key in source:
                    ctx = _positive_cap_int(source.get(key), 1_024, 10_000_000)
                    if ctx is not None:
                        break
        if out is None:
            for key in _OUTPUT_CAP_KEYS:
                if key in source:
                    out = _positive_cap_int(source.get(key), 256, 256_000)
                    if out is not None:
                        break
    result: dict[str, Any] = {}
    if ctx is not None:
        result["context_window"] = ctx
    if out is not None:
        result["max_output_tokens"] = out
    return result


def _cache_discovered_caps(keys: tuple[str, ...], model: str, caps: dict[str, Any]) -> None:
    if not caps or not model:
        return
    clean_model = model.strip().lower()
    with _CAPS_LOCK:
        if len(_DISCOVERED_MODEL_CAPS) >= 2048:
            _DISCOVERED_MODEL_CAPS.clear()
        for base_key in keys:
            if base_key:
                _DISCOVERED_MODEL_CAPS[(base_key, clean_model)] = dict(caps)


def _lookup_discovered_caps(model: str, base_url: str = "", endpoint: str = "") -> dict[str, Any]:
    clean_model = str(model or "").strip().lower()
    if not clean_model:
        return {}
    keys = (_normalize_service_key(endpoint), _normalize_service_key(base_url))
    with _CAPS_LOCK:
        for base_key in keys:
            if base_key and (base_key, clean_model) in _DISCOVERED_MODEL_CAPS:
                return dict(_DISCOVERED_MODEL_CAPS[(base_key, clean_model)])
    return {}


def _record_learned_output_ceiling(base_url: str, model: str, ceiling: int) -> None:
    key = (_normalize_service_key(base_url), str(model or "").strip().lower())
    if not key[1] or not 256 <= ceiling <= 128_000:
        return
    with _CAPS_LOCK:
        if len(_LEARNED_OUTPUT_CEILINGS) >= 512:
            _LEARNED_OUTPUT_CEILINGS.clear()
        previous = _LEARNED_OUTPUT_CEILINGS.get(key)
        _LEARNED_OUTPUT_CEILINGS[key] = min(previous, ceiling) if previous else ceiling


def _lookup_learned_output_ceiling(base_url: str, model: str) -> int | None:
    key = (_normalize_service_key(base_url), str(model or "").strip().lower())
    if not key[1]:
        return None
    with _CAPS_LOCK:
        return _LEARNED_OUTPUT_CEILINGS.get(key)


def format_token_scale(value: int | None) -> str:
    if not value or value <= 0:
        return ""
    if value >= 950_000:
        millions = value / 1_000_000
        if abs(millions - round(millions)) < 0.08:
            return f"{int(round(millions))}M"
        return f"{millions:.1f}M"
    if value >= 1_000:
        if value in {131_072, 128_000}:
            return "128K"
        if value in {65_536, 64_000}:
            return "64K"
        if value in {32_768, 32_000}:
            return "32K"
        if value in {16_384, 16_000}:
            return "16K"
        if value in {8_192, 8_000}:
            return "8K"
        return f"{int(round(value / 1_000))}K"
    return str(value)


def recommended_retrieval_profile(context_window: int | None) -> dict[str, Any]:
    """根据模型真实上下文窗口生成不限速全量上下文装载配置。"""
    ctx = int(context_window or 0)
    if ctx >= 500_000:
        return {
            "max_tokens": 2_400_000, "chapter_top_k": 180, "recent_window": 60,
            "memory_top_k": 1_000, "record_top_k": 500, "min_relevance": 0.0, "min_term_coverage": 0.0,
        }
    if ctx >= 190_000:
        return {
            "max_tokens": 520_000, "chapter_top_k": 80, "recent_window": 25,
            "memory_top_k": 400, "record_top_k": 250, "min_relevance": 0.0, "min_term_coverage": 0.0,
        }
    if ctx >= 120_000:
        return {
            "max_tokens": 300_000, "chapter_top_k": 50, "recent_window": 15,
            "memory_top_k": 250, "record_top_k": 160, "min_relevance": 0.0, "min_term_coverage": 0.0,
        }
    if ctx >= 60_000:
        return {
            "max_tokens": 150_000, "chapter_top_k": 30, "recent_window": 8,
            "memory_top_k": 120, "record_top_k": 80, "min_relevance": 0.0, "min_term_coverage": 0.0,
        }
    if ctx >= 28_000:
        return {
            "max_tokens": 64_000, "chapter_top_k": 24, "recent_window": 5,
            "memory_top_k": 80, "record_top_k": 60, "min_relevance": 0.0, "min_term_coverage": 0.0,
        }
    return {
        "max_tokens": 24_000, "chapter_top_k": 20, "recent_window": 3,
        "memory_top_k": 60, "record_top_k": 40, "min_relevance": 0.0, "min_term_coverage": 0.0,
    }


def _model_forbids_temperature(model: str) -> bool:
    """判定模型是否属于禁用 temperature 采样参数的纯推理/无温控系列（含服务商前缀）。"""
    m = str(model or "").strip().lower()
    if not m:
        return False
    if "deepseek-reasoner" in m or "deepseek-r1" in m or "qwq" in m:
        return True
    return bool(re.search(r"(^|[/:_-])(o1|o3|o4|gpt-5|r1)([/:_.-]|$)", m))


def _infer_catalog_capabilities(model: str) -> dict[str, Any] | None:
    raw = str(model or "").strip().lower()
    if not raw:
        return None
    name = raw.rsplit("/", 1)[-1]
    suffix_ctx: int | None = None
    for match in _MODEL_SUFFIX_TOKENS_RE.finditer(raw):
        amount = float(match.group(1))
        unit = match.group(2).lower()
        tokens = int(round(amount * (1_000_000 if unit == "m" else 1_000)))
        if 8_000 <= tokens <= 10_000_000:
            suffix_ctx = max(suffix_ctx or 0, tokens)
    ctx: int | None = None
    out: int | None = None
    thinking = any(token in name for token in ("reasoner", "thinking", "r1", "qwq", "glm-z1"))
    if "deepseek-flash" in name or "deepseek-v4" in name:
        ctx, out, thinking = 1_000_000, 64_000, True
    elif "deepseek-reasoner" in name or "deepseek-r1" in name:
        ctx, out, thinking = 128_000, 64_000, True
    elif "deepseek-chat" in name or "deepseek-v3" in name:
        ctx, out = 128_000, 8_192
    elif any(key in name for key in ("gemini-2.5", "gemini-3", "gemini-1.5-pro", "gemini-2.0-flash", "gemini-flash")):
        ctx, out = 1_048_576, 65_536
        if any(key in name for key in ("2.5", "gemini-3", "thinking")):
            thinking = True
    elif "gpt-5" in name:
        ctx, out, thinking = 1_047_576, 64_000, True
    elif "gpt-4.1" in name:
        ctx, out = 1_047_576, 32_768
    elif re.match(r"^o[134](?:$|[-_.])", name):
        ctx, out, thinking = 200_000, 100_000, True
    elif "gpt-4o" in name:
        ctx, out = 128_000, 16_384
    elif "claude" in name and any(key in name for key in ("1m", "opus-4-6", "opus-4.6", "sonnet-4-6", "sonnet-4.6")):
        ctx, out, thinking = 1_000_000, 64_000, True
    elif "claude" in name and any(key in name for key in ("opus-4", "sonnet-4", "3-7", "3.7", "3-5", "3.5")):
        ctx, out = 200_000, 64_000
        if "3-5" not in name and "3.5" not in name:
            thinking = True
    elif "qwen-long" in name or ("qwen" in name and "1m" in name):
        ctx, out = 1_000_000, 32_768
    elif "glm-4-long" in name or "glm-long" in name:
        ctx, out = 1_000_000, 32_768
    elif "minimax" in name or "abab6.5s" in name:
        ctx, out = 1_000_000, 64_000
        if any(key in name for key in ("m1", "m2", "reason")):
            thinking = True
    elif any(key in name for key in ("kimi-k2", "kimi-latest", "moonshot-v1-auto")):
        ctx, out = 256_000, 32_768
    elif any(key in name for key in ("qwen3", "qwq", "qwen-max", "qwen-plus", "qwen-turbo", "glm-4", "glm-z1", "doubao")):
        ctx, out = 131_072, 32_768
        if any(key in name for key in ("qwen3", "qwq", "glm-z1")):
            thinking = True
    if suffix_ctx is not None:
        ctx = max(ctx or 0, suffix_ctx)
        if out is None:
            out = 64_000 if ctx >= 500_000 else 32_768 if ctx >= 120_000 else 8_192
    if ctx is None and out is None:
        return None
    return {"context_window": ctx, "max_output_tokens": out, "is_thinking": thinking}


def resolve_model_capabilities(
    model: str,
    base_url: str = "",
    raw_caps: Mapping[str, Any] | None = None,
    *,
    endpoint: str = "",
    custom_context_window: int | None = None,
    custom_max_output: int | None = None,
) -> dict[str, Any]:
    """合并作者自定义、实时 /models 元数据、运行时学到上限与内置模型能力库。"""
    api_caps = dict(raw_caps) if isinstance(raw_caps, Mapping) else {}
    cached_caps = _lookup_discovered_caps(model, base_url, endpoint)
    if cached_caps:
        api_caps = {**cached_caps, **api_caps}
    catalog = _infer_catalog_capabilities(model) or {}
    learned_cap = _lookup_learned_output_ceiling(base_url, model)

    custom_ctx = _positive_cap_int(custom_context_window, 1_024, 10_000_000)
    custom_out = _positive_cap_int(custom_max_output, 256, 128_000)
    api_ctx = _positive_cap_int(api_caps.get("context_window"), 1_024, 10_000_000)
    api_out = _positive_cap_int(api_caps.get("max_output_tokens"), 256, 256_000)
    cat_ctx = _positive_cap_int(catalog.get("context_window"), 1_024, 10_000_000)
    cat_out = _positive_cap_int(catalog.get("max_output_tokens"), 256, 128_000)

    context_window = custom_ctx or api_ctx or cat_ctx
    raw_output = custom_out or api_out or cat_out
    if raw_output is None and context_window is not None:
        raw_output = 64_000 if context_window >= 500_000 else 32_768 if context_window >= 120_000 else 8_192
    max_output_tokens = min(128_000, raw_output) if raw_output is not None else None
    if learned_cap is not None and max_output_tokens is not None:
        max_output_tokens = min(max_output_tokens, learned_cap)
    elif learned_cap is not None:
        max_output_tokens = learned_cap

    if custom_ctx or custom_out:
        source = "author_override"
    elif api_ctx or api_out:
        source = "provider_api"
    elif cat_ctx or cat_out:
        source = "model_catalog"
    else:
        source = "unknown"

    is_thinking = bool(catalog.get("is_thinking")) or any(
        token in str(model or "").lower() for token in ("reasoner", "thinking", "r1", "qwq", "glm-z1", "deepseek-flash")
    )
    known = bool(context_window or max_output_tokens)
    return {
        "known": known,
        "context_window": context_window,
        "max_output_tokens": max_output_tokens,
        "context_label": format_token_scale(context_window),
        "output_label": format_token_scale(max_output_tokens),
        "is_thinking": is_thinking,
        "source": source,
        "learned_output_ceiling": learned_cap,
        "recommended_retrieval_profile": recommended_retrieval_profile(context_window),
    }


def catalog_for_models(models: list[str], base_url: str = "", endpoint: str = "") -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for model in models:
        caps = resolve_model_capabilities(model, base_url, endpoint=endpoint)
        if caps["known"]:
            result[model] = caps
    return result


def _read_http_error_detail(response: http.client.HTTPResponse, secret: str) -> str:
    try:
        raw = response.read(8192)
    except (OSError, http.client.HTTPException):
        return ""
    if not raw:
        return ""
    text = raw.decode("utf-8", errors="replace").strip()
    if not text:
        return ""
    detail = ""
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict):
                detail = str(err.get("message") or err.get("detail") or "").strip()
            elif isinstance(err, str):
                detail = err.strip()
            if not detail:
                detail = str(parsed.get("message") or parsed.get("detail") or "").strip()
    except ValueError:
        detail = text
    detail = re.sub(r"\s+", " ", detail or text).strip()[:300]
    return _redact(detail, secret)


def _parse_max_tokens_ceiling(detail: str, requested: int) -> int | None:
    text = str(detail or "")
    if requested <= 4_096:
        return None
    if not re.search(r"max_tokens|max_completion_tokens|max_output_tokens", text, re.IGNORECASE):
        return None
    if not re.search(r"range|maximum|exceed|<=|less than|at most|valid|invalid|上限|有效范围|1\s*[至到~-]", text, re.IGNORECASE):
        return None
    candidates: list[int] = []
    for match in _CEILING_RANGE_RE.finditer(text):
        raw_num = match.group(1) or match.group(2)
        if raw_num and raw_num.isdigit():
            val = int(raw_num)
            if 1_024 <= val < requested:
                candidates.append(val)
    if candidates:
        return max(candidates)
    return None
_STRING = {"type": "string", "maxLength": 200_000}
_SHORT_STRING = {"type": "string", "maxLength": 12_000}
_STRINGS = {"type": "array", "items": _SHORT_STRING, "maxItems": 100}
_DIRECTION = {
    "type": "object",
    "required": ["name", "cost", "surprise"],
    "properties": {"name": _SHORT_STRING, "cost": _SHORT_STRING,
                   "surprise": _SHORT_STRING, "foreshadowing": _SHORT_STRING},
}
TASK_SCHEMAS: dict[str, dict[str, Any]] = {
    "continue": {"type": "object", "required": ["content"], "properties": {"content": _STRING}},
    "polish": {"type": "object", "required": ["content"], "properties": {"content": _STRING}},
    "outline": {
        "type": "object", "required": ["goal", "conflict", "turn", "scenes", "foreshadowing"],
        "properties": {"goal": _SHORT_STRING, "conflict": _SHORT_STRING, "turn": _SHORT_STRING,
                       "scenes": _STRINGS, "foreshadowing": _STRINGS},
    },
    "scene": {
        "type": "object", "required": ["pov", "location", "goal", "obstacle", "exit"],
        "properties": {key: _SHORT_STRING for key in
                       ("pov", "location", "goal", "obstacle", "exit", "time", "sensory", "actions")},
    },
    "summary": {
        "type": "object", "required": ["events", "state_changes", "open_threads"],
        "properties": {"events": _STRINGS, "state_changes": _STRINGS,
                       "open_threads": _STRINGS, "evidence": _STRING},
    },
    "check": {
        "type": "object", "required": ["findings", "evidence", "uncertainties"],
        "properties": {"findings": _STRINGS, "evidence": _STRINGS, "uncertainties": _STRINGS},
    },
    "brainstorm": {
        "type": "object", "required": ["directions"],
        "properties": {"directions": {"type": "array", "items": _DIRECTION,
                                      "minItems": 1, "maxItems": 20}},
    },
}
ChunkCallback = Callable[[dict[str, Any]], None]
DispatchCallback = Callable[[dict[str, Any]], None]


def _encoded(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def _sha(value: str | bytes) -> str:
    return hashlib.sha256(value.encode("utf-8") if isinstance(value, str) else value).hexdigest()


def _redact(value: Any, secret: str) -> Any:
    if isinstance(value, str):
        return value.replace(secret, "[密钥已隐藏]") if secret else value
    if isinstance(value, list):
        return [_redact(item, secret) for item in value]
    if isinstance(value, dict):
        return {_redact(key, secret): _redact(item, secret) for key, item in value.items()}
    return value


class ProviderError(ValueError):
    """Safe transport failure with any already-delivered candidate attached."""

    def __init__(self, message: str, *, code: str = "provider_error",
                 status: str = "failed", partial_result: dict[str, Any] | None = None,
                 request_dispatched: bool = False, http_status: int | None = None,
                 provider_detail: str = "") -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.partial_result = partial_result or {}
        self.request_dispatched = request_dispatched
        self.billing_state = "unknown" if request_dispatched else "not_dispatched"
        self.http_status = http_status
        self.provider_detail = str(provider_detail or "")[:1200]

    def public(self) -> dict[str, Any]:
        return {"error": str(self), "error_code": self.code, "status": self.status,
                "request_dispatched": self.request_dispatched,
                "billing_state": self.billing_state, "http_status": self.http_status}


class ProviderDispatchStopped(ProviderError):
    """The automatic queue stopped before this write. Earlier writes may exist."""

    def __init__(self) -> None:
        super().__init__("本机服务正在关闭，未继续发送模型请求。已发请求的用量请核对调用记录。",
                         code="automatic_dispatch_stopped", status="unknown")
        # Only the caller's ledger can confirm that *no* request was sent.
        self.confirmed_unsent = False


class ProviderInterrupted(KeyboardInterrupt):
    """Keep operator cancellation semantics while carrying the metering evidence."""

    def __init__(self, original: KeyboardInterrupt, partial_result: dict[str, Any]) -> None:
        super().__init__(*original.args)
        self.partial_result = partial_result


class ProviderCanceled(ProviderError):
    def __init__(self, *, partial_result: dict[str, Any] | None = None,
                 request_dispatched: bool = False) -> None:
        super().__init__("生成已停止；提供方是否计费尚未确认。"
                         if request_dispatched else "请求发送前已取消。",
                         code="canceled", status="canceled",
                         partial_result=partial_result,
                         request_dispatched=request_dispatched)


def _finite_number(value: Any, label: str, minimum: float, maximum: float) -> float:
    if (isinstance(value, bool) or not isinstance(value, (int, float))
            or (isinstance(value, float) and not math.isfinite(value))):
        raise ProviderError(f"{label} 必须是有效数字。", code="invalid_request")
    if value < minimum or value > maximum:
        raise ProviderError(f"{label} 超出允许范围。", code="invalid_request")
    return value


def validate_json(value: Any, schema: Mapping[str, Any], path: str = "$",
                  depth: int = 0) -> None:
    """Validate the bounded JSON-schema subset used by author-facing tasks."""
    if depth > MAX_JSON_DEPTH:
        raise ProviderError("结构化回复嵌套过深。", code="invalid_structured_output")
    alternatives = schema.get("oneOf")
    if alternatives:
        matches = 0
        for option in alternatives:
            try:
                validate_json(value, option, path, depth + 1)
            except ProviderError:
                continue
            matches += 1
        if matches != 1:
            raise ProviderError(f"结构化回复 {path} 的类型不符合约定。",
                                code="invalid_structured_output")
        return
    type_name = schema.get("type")
    types = {
        "object": lambda item: isinstance(item, dict),
        "array": lambda item: isinstance(item, list),
        "string": lambda item: isinstance(item, str),
        "integer": lambda item: isinstance(item, int) and not isinstance(item, bool),
        "number": lambda item: isinstance(item, (int, float)) and not isinstance(item, bool)
                              and (isinstance(item, int) or math.isfinite(item)),
        "boolean": lambda item: isinstance(item, bool),
        "null": lambda item: item is None,
    }
    if type_name and (type_name not in types or not types[type_name](value)):
        raise ProviderError(f"结构化回复 {path} 必须为 {type_name}。",
                            code="invalid_structured_output")
    if "enum" in schema and value not in schema["enum"]:
        raise ProviderError(f"结构化回复 {path} 的取值不符合约定。",
                            code="invalid_structured_output")
    if isinstance(value, dict):
        missing = [key for key in schema.get("required", []) if key not in value]
        if missing:
            raise ProviderError(f"结构化回复 {path} 缺少字段：{', '.join(missing)}。",
                                code="invalid_structured_output")
        if len(value) > 1000:
            raise ProviderError("结构化回复字段过多。", code="invalid_structured_output")
        properties = schema.get("properties", {})
        for key, item in value.items():
            if key not in properties and schema.get("additionalProperties") is False:
                raise ProviderError(f"结构化回复 {path} 含有未允许的字段。",
                                    code="invalid_structured_output")
            child_schema = properties.get(key, schema.get("additionalProperties", {}))
            validate_json(item, child_schema if isinstance(child_schema, Mapping) else {},
                          f"{path}.{key}", depth + 1)
    elif isinstance(value, list):
        if not schema.get("minItems", 0) <= len(value) <= schema.get("maxItems", 1000):
            raise ProviderError(f"结构化回复 {path} 的条目数量不符合约定。",
                                code="invalid_structured_output")
        for index, item in enumerate(value):
            validate_json(item, schema.get("items", {}), f"{path}[{index}]", depth + 1)
    elif isinstance(value, str):
        if not schema.get("minLength", 0) <= len(value) <= schema.get("maxLength", 200_000):
            raise ProviderError(f"结构化回复 {path} 的文字长度不符合约定。",
                                code="invalid_structured_output")
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        if ((isinstance(value, float) and not math.isfinite(value))
                or value < schema.get("minimum", -math.inf) or value > schema.get("maximum", math.inf)):
            raise ProviderError(f"结构化回复 {path} 的数字不符合约定。",
                                code="invalid_structured_output")
    elif value is not None and not isinstance(value, bool):
        raise ProviderError("结构化回复含有不支持的值。", code="invalid_structured_output")


def _load_json(raw: bytes | str, code: str = "invalid_response") -> Any:
    try:
        value = json.loads(raw, parse_constant=lambda _item: (_ for _ in ()).throw(ValueError()))
        validate_json(value, {})
        return value
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError, RecursionError):
        raise ProviderError("提供方返回的 JSON 格式无效。", code=code) from None


_CHAT_INTERNAL_MARKER = re.compile(r"</?(?:think|analysis)(?:\s|>)", re.IGNORECASE)


def normalize_chat_reply(raw: str, schema: Mapping[str, Any]) -> dict[str, Any]:
    """Keep a complete conversation readable without inventing tool actions."""
    format_issue = "总管回复中的 JSON 格式无效，请重新发送消息。"
    if any(ord(character) < 32 and character not in "\t\r\n" for character in raw):
        raise ProviderError(format_issue, code="invalid_structured_output")
    text = raw.strip().lstrip("\ufeff").strip()
    if not text or len(text) > 100_000:
        raise ProviderError("总管未返回有效回复。", code="invalid_structured_output")
    fenced = re.fullmatch(r"```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```", text,
                          re.IGNORECASE)
    candidate = fenced.group(1).strip() if fenced else text
    structured, parsed = None, False
    try:
        # Some models emit literal line breaks inside JSON strings; only chat
        # permits them, after excluding every other raw C0 control character.
        structured = json.loads(
            candidate, strict=False,
            parse_constant=lambda _item: (_ for _ in ()).throw(ValueError()))
        validate_json(structured, {})
        parsed = True
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError, RecursionError):
        # Broken protocol objects must never become author-facing prose or actions.
        if (candidate.startswith(("{", "[")) or fenced
                or re.search(r"```[ \t]*json\b|[\"'](?:reply|actions)[\"']\s*:",
                             candidate, re.IGNORECASE)):
            raise ProviderError(format_issue, code="invalid_structured_output") from None
    if not parsed:
        reply, actions = text, []
    else:
        if not isinstance(structured, dict):
            raise ProviderError("总管回复不是有效的对话内容。",
                                code="invalid_structured_output")
        reply, actions = structured.get("reply"), structured.get("actions", [])
    validate_json(reply, schema["properties"]["reply"])
    if not isinstance(reply, str) or not reply.strip():
        raise ProviderError("总管未返回有效回复。", code="invalid_structured_output")
    if _CHAT_INTERNAL_MARKER.search(reply):
        raise ProviderError("总管回复混入内部标记，请重新发送消息。",
                            code="invalid_structured_output")
    accepted = []
    action_schema = schema["properties"]["actions"]["items"]
    if isinstance(actions, list):
        for action in actions[:20]:
            if not isinstance(action, dict):
                continue
            try:
                validate_json(action, action_schema)
            except ProviderError:
                continue
            if any(_CHAT_INTERNAL_MARKER.search(value) for value in action.values()
                   if isinstance(value, str)):
                continue
            accepted.append(action)
            if len(accepted) == 4:
                break
    result = {"reply": reply.strip(), "actions": accepted}
    validate_json(result, schema)
    return result


def _api_protocol(config: Mapping[str, Any]) -> str:
    if not isinstance(config, Mapping):
        raise ProviderError("模型请求设置无效。", code="invalid_configuration")
    value = config.get("api_protocol", "chat_completions")
    if not isinstance(value, str) or value not in API_PROTOCOLS:
        raise ProviderError("接口协议必须为 Chat Completions、Responses 或 Anthropic Messages。",
                            code="invalid_configuration")
    return value


def request_messages(payload: Mapping[str, Any],
                     api_protocol: str = "chat_completions") -> list[dict[str, str]]:
    """Read an explicitly chosen protocol's unchanged text-message list."""
    protocol = _api_protocol({"api_protocol": api_protocol})
    if protocol == "anthropic_messages":
        if not isinstance(payload, Mapping) or "input" in payload:
            raise ProviderError("模型请求的消息字段与接口协议冲突。", code="invalid_request")
        raw_messages = payload.get("messages")
        if not isinstance(raw_messages, list) or not 1 <= len(raw_messages) <= 100:
            raise ProviderError("模型请求缺少有效消息列表。", code="invalid_request")
        reconstructed: list[dict[str, str]] = []
        if "system" in payload:
            system_text = payload["system"]
            if not isinstance(system_text, str) or not system_text:
                raise ProviderError("Anthropic 系统提示词必须为非空文字。", code="invalid_request")
            reconstructed.append({"role": "system", "content": system_text})
        for message in raw_messages:
            if (not isinstance(message, dict)
                    or not isinstance(message.get("role"), str)
                    or message["role"] not in {"user", "assistant"}
                    or not isinstance(message.get("content"), str)
                    or set(message) - {"role", "content"}):
                raise ProviderError("模型请求必须保留有效的角色和文字消息。", code="invalid_request")
            reconstructed.append(message)
        return reconstructed
    key, other = ("input", "messages") if protocol == "responses" else ("messages", "input")
    if not isinstance(payload, Mapping) or other in payload:
        raise ProviderError("模型请求的消息字段与接口协议冲突。",
                            code="invalid_request")
    messages = payload.get(key)
    if not isinstance(messages, list) or not 1 <= len(messages) <= 100:
        raise ProviderError("模型请求缺少有效消息列表。", code="invalid_request")
    for message in messages:
        if (not isinstance(message, dict)
                or not isinstance(message.get("role"), str)
                or message["role"] not in {"system", "developer", "user", "assistant"}
                or not isinstance(message.get("content"), str)
                or set(message) - {"role", "content", "name"}
                or (protocol == "responses" and "name" in message)):
            raise ProviderError("模型请求必须保留有效的角色和文字消息。",
                                code="invalid_request")
    return messages


def _transport_path(value: Any, label: str) -> str:
    if not isinstance(value, str) or len(value) > 2048:
        raise ProviderError(f"{label}必须为不超过2048字的路径。", code="invalid_configuration")
    if not value:
        return ""
    decoded = unquote(value)
    if (not value.startswith("/") or value.startswith("//") or decoded.startswith("//")
            or any(char in decoded for char in ("?", "#", "\\"))
            or any(ord(char) < 33 or ord(char) > 126 for char in value)
            or any(ord(char) < 33 or ord(char) == 127 for char in decoded)
            or any(part in {".", ".."} for part in decoded.split("/"))):
        raise ProviderError(
            f"{label}必须为以单个 / 开头的同域路径，不含完整网址、查询参数或上级目录。",
            code="invalid_configuration")
    return value


def transport_options(config: Mapping[str, Any]) -> dict[str, Any]:
    """Validate the shared connection fields without changing the API base."""
    provider = config.get("provider", TRANSPORT_DEFAULTS["provider"])
    if not isinstance(provider, str) or provider not in CONNECTION_PROVIDERS:
        raise ProviderError("请选择支持的模型服务类型。", code="invalid_configuration")
    user_agent = config.get("user_agent", "")
    if (not isinstance(user_agent, str) or len(user_agent) > 256
            or any(ord(char) < 32 or ord(char) > 126 for char in user_agent)):
        raise ProviderError("客户端标识必须为不超过256字的英文或数字，不能含换行。",
                            code="invalid_configuration")
    return {
        "provider": provider,
        "custom_request_path": _transport_path(config.get("custom_request_path", ""), "生成接口路径"),
        "models_path": _transport_path(config.get("models_path", ""), "模型列表路径"),
        "user_agent": user_agent.strip(),
    }


def _endpoint(base_url: str, resource: str = "chat/completions", *,
              custom_path: str = "") -> tuple[str, str, int, str]:
    if not isinstance(base_url, str) or len(base_url) > 2048 or any(ord(char) < 33 for char in base_url):
        raise ProviderError("模型服务地址无效。", code="invalid_configuration")
    try:
        parsed = urlsplit(base_url.rstrip("/"))
    except ValueError:
        raise ProviderError("模型服务地址无效。", code="invalid_configuration") from None
    host = parsed.hostname
    if parsed.scheme not in {"http", "https"} or not host or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ProviderError("模型服务地址必须为没有密码或查询参数的 HTTP/HTTPS 地址。",
                            code="invalid_configuration")
    if parsed.scheme == "http" and host.lower() not in {"localhost", "127.0.0.1", "::1"}:
        raise ProviderError("远程模型服务必须使用 HTTPS。", code="invalid_configuration")
    try:
        port = parsed.port if parsed.port is not None else (443 if parsed.scheme == "https" else 80)
        if not 1 <= port <= 65535:
            raise ValueError()
    except ValueError:
        raise ProviderError("模型服务端口无效。", code="invalid_configuration") from None
    path = parsed.path.rstrip("/")
    # A copied endpoint identifies the API base; protocol is chosen explicitly.
    for suffix in ("/chat/completions", "/responses", "/messages", "/models"):
        if path.endswith(suffix):
            path = path[:-len(suffix)]
            break
    path = _transport_path(custom_path, "接口路径") if custom_path else path + "/" + resource
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", "")), host, port, path


def _transport_endpoint(config: Mapping[str, Any], *, models: bool = False) -> dict[str, Any]:
    options = transport_options(config)
    protocol = _api_protocol(config)
    resource = ("models" if models else "responses" if protocol == "responses"
                else "messages" if protocol == "anthropic_messages" else "chat/completions")
    endpoint, host, port, path = _endpoint(
        config.get("base_url", ""), resource,
        custom_path=options["models_path" if models else "custom_request_path"])
    return {"endpoint": endpoint, "host": host, "port": port, "path": path,
            "user_agent": options["user_agent"] or "Moyu/1", "provider": options["provider"]}


def _models_connection_error(error: BaseException, *, timed_out: bool = False) -> ProviderError:
    if timed_out or isinstance(error, (TimeoutError, socket.timeout)):
        return ProviderError("获取模型列表超时，请稍后重试或手动填写模型名称。",
                             code="models_timeout")
    if isinstance(error, ssl.SSLCertVerificationError):
        return ProviderError("模型服务的安全证书验证未通过，请检查电脑时间、服务证书或网络代理的证书配置。",
                             code="models_certificate_error")
    if isinstance(error, ssl.SSLError):
        return ProviderError("与模型服务建立加密连接失败，请检查 HTTPS 服务地址或网络代理设置。",
                             code="models_tls_error")
    if isinstance(error, socket.gaierror):
        return ProviderError("无法解析模型服务的域名，请检查服务地址和网络的域名解析设置。",
                             code="models_dns_error")
    if isinstance(error, ConnectionRefusedError):
        return ProviderError("模型服务拒绝连接，请检查服务地址、端口以及服务是否正在运行。",
                             code="models_connection_refused")
    if isinstance(error, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
        return ProviderError("模型服务或网络代理提前断开了连接，请稍后重试并检查网络代理设置。",
                             code="models_connection_reset")
    return ProviderError("获取模型列表时连接中断，请检查服务地址或网络，也可手动填写模型名称。",
                         code="models_connection_interrupted")


def _require_complete_body(response: http.client.HTTPResponse) -> None:
    # read1() returns b"" on a premature EOF even with Content-Length set.
    # A parsable JSON prefix alone does not confirm a complete transmission.
    remaining = getattr(response, "length", None)
    if remaining:
        raise http.client.IncompleteRead(b"", remaining)


def list_models(config: Mapping[str, Any]) -> dict[str, Any]:
    """Read bounded model identifiers without generating or following redirects."""
    transport = _transport_endpoint(config, models=True)
    endpoint, host, port, path = (transport[key] for key in ("endpoint", "host", "port", "path"))
    secret = config.get("api_key", "")
    if not isinstance(secret, str) or len(secret) > 4096 or any(
            ord(char) < 32 or ord(char) == 127 for char in secret):
        raise ProviderError("模型密钥格式无效。", code="invalid_configuration")
    timeout = _finite_number(config.get("connect_timeout", 10), "连接超时", 0.1, 90)
    total_timeout = _finite_number(config.get("total_timeout", 30), "总超时", 0.1, 90)
    headers = {"Accept": "application/json", "User-Agent": transport["user_agent"]}
    if _api_protocol(config) == "anthropic_messages":
        headers["anthropic-version"] = "2023-06-01"
        if secret:
            headers["x-api-key"] = secret
    elif secret:
        headers["Authorization"] = "Bearer " + secret
    try:
        context = ssl.create_default_context() if endpoint.startswith("https:") else None
    except (OSError, http.client.HTTPException) as error:
        raise _models_connection_error(error) from None
    connection = None
    response = None
    started = time.monotonic()
    timed_out = threading.Event()

    def abort() -> None:
        timed_out.set()
        if connection is not None:
            _abort_connection(connection, response)

    deadline = threading.Timer(total_timeout, abort)
    deadline.daemon = True
    deadline.start()
    try:
        for attempt in range(2):
            remaining = total_timeout - (time.monotonic() - started)
            if timed_out.is_set() or remaining <= 0:
                raise _models_connection_error(TimeoutError())
            connection = (
                http.client.HTTPSConnection(host, port, timeout=min(timeout, remaining), context=context)
                if context is not None else
                http.client.HTTPConnection(host, port, timeout=min(timeout, remaining))
            )
            # A deadline abort must not silently open another socket while sending.
            connection.auto_open = 0
            try:
                connection.connect()
                if timed_out.is_set() or time.monotonic() - started >= total_timeout:
                    raise _models_connection_error(TimeoutError())
                if connection.sock:
                    connection.sock.settimeout(max(0.1, total_timeout - (time.monotonic() - started)))
                connection.request("GET", path, headers=headers)
                response = connection.getresponse()
                break
            except (OSError, http.client.HTTPException) as error:
                transient = isinstance(error, (ConnectionResetError, ssl.SSLEOFError)) or (
                    isinstance(error, ssl.SSLError)
                    and getattr(error, "reason", "") == "UNEXPECTED_EOF_WHILE_READING")
                if (attempt or response is not None or not transient or timed_out.is_set()
                        or time.monotonic() - started >= total_timeout):
                    raise
                connection.close()
        if timed_out.is_set() or time.monotonic() - started >= total_timeout:
            raise ProviderError("获取模型列表超时，请稍后重试或手动填写模型名称。",
                                code="models_timeout")
        if connection is None or response is None:
            raise _models_connection_error(http.client.HTTPException())
        if response.status != 200:
            descriptions = {
                401: "密钥无效或已过期，请检查访问密钥。",
                403: "当前密钥没有访问权限，或被服务商拒绝。",
                404: "服务没有提供标准模型列表，可继续手动填写模型名称。",
                429: "服务暂时限流或账户额度不足，请稍后再试。",
            }
            message = descriptions.get(response.status, "请检查服务地址，或稍后再试。")
            raise ProviderError(f"获取模型列表失败（HTTP {response.status}）：{message}",
                                code="models_http_error", http_status=response.status)
        content_type = response.getheader("Content-Type", "").partition(";")[0].strip().lower()
        if content_type not in {"application/json", ""}:
            raise ProviderError("模型列表接口未返回 JSON，请检查服务地址，也可手动填写模型名称。",
                                code="invalid_models_response")
        parts: list[bytes] = []
        total = 0
        while True:
            remaining = total_timeout - (time.monotonic() - started)
            if remaining <= 0:
                raise ProviderError("获取模型列表超时，请稍后重试或手动填写模型名称。",
                                    code="models_timeout")
            sock = connection.sock
            if sock is not None:
                sock.settimeout(max(0.1, remaining))
            raw = response.read1(min(65_536, MAX_RESPONSE_BYTES - total + 1))
            if not raw:
                _require_complete_body(response)
                break
            total += len(raw)
            if total > MAX_RESPONSE_BYTES:
                raise ProviderError("模型列表超过大小上限，请手动填写模型名称。",
                                    code="models_too_large")
            parts.append(raw)
        if timed_out.is_set() or time.monotonic() - started >= total_timeout:
            raise ProviderError("获取模型列表超时，请稍后重试或手动填写模型名称。",
                                code="models_timeout")
        value = _load_json(b"".join(parts), "invalid_models_response")
        data = value.get("data") if isinstance(value, dict) else None
        if not isinstance(data, list):
            raise ProviderError("服务返回的模型列表格式无效，可继续手动填写模型名称。",
                                code="invalid_models_response")
        models: list[str] = []
        discovered: dict[str, dict[str, Any]] = {}
        redacted_endpoint = _redact(endpoint, secret)
        cache_keys = (_normalize_service_key(redacted_endpoint), _normalize_service_key(str(config.get("base_url") or "")))
        for row in data:
            model = row.get("id") if isinstance(row, dict) else None
            if (not isinstance(model, str) or not model.strip() or len(model) > 200
                    or any(ord(char) < 32 or ord(char) == 127 for char in model)):
                raise ProviderError("模型列表包含无效名称，请手动填写模型名称。",
                                    code="invalid_models_response")
            safe = _redact(model, secret)
            api_caps = extract_api_model_capabilities(row)
            if api_caps:
                discovered[safe] = api_caps
            if safe not in models:
                models.append(safe)
        # Do not update limits for any row if a later row invalidates the response.
        for safe, api_caps in discovered.items():
            _cache_discovered_caps(cache_keys, safe, api_caps)
        return {"models": sorted(models, key=str.casefold), "endpoint": redacted_endpoint}
    except ProviderError:
        raise
    except (OSError, http.client.HTTPException) as error:
        raise _models_connection_error(
            error, timed_out=timed_out.is_set() or time.monotonic() - started >= total_timeout,
        ) from None
    finally:
        deadline.cancel()
        if connection is not None:
            connection.close()
        if response is not None:
            response.close()
        deadline.join(timeout=1)


_GATEWAY_COLON_PREFIXES = frozenset({
    "openrouter", "bedrock", "vertex", "azure", "dashscope", "siliconflow", "volcengine", "ark",
})
_VENDOR_COLON_PREFIXES = frozenset({
    "openai", "anthropic", "deepseek", "google", "gemini", "meta", "qwen",
    "mistral", "xai", "cohere", "moonshot", "zhipu", "glm",
})
_SAFE_COLON_SUFFIXES = frozenset({
    "free", "online", "nitro", "floor", "exacto", "beta", "latest",
})
_MODE_COLON_SUFFIXES = frozenset({
    "thinking", "extended",
})
_GENERIC_SLASH_TAIL_SEGMENTS = frozenset({
    "latest", "default", "chat", "stable", "preview",
})
_GENERIC_ROUTE_ALIAS_FAMILIES = frozenset({
    "deepseek",
})
_COLLAPSED_PREFIX_DENYLIST = frozenset({
    "ep", "deploy", "endpoint", "model", "route", "api", "svc", "id",
})
_COLLAPSED_PREFIX_TUPLE = ("ep-", "ark-ep-", "deploy-", "endpoint-")
_MODEL_TIER_OR_GEN_TOKENS = frozenset({
    "mini", "nano", "lite", "flash", "pro", "max", "plus", "ultra", "turbo",
    "haiku", "sonnet", "opus", "r1", "r2", "v1", "v2", "v3", "v4", "v5",
    "reasoner", "thinking", "extended", "o1", "o3", "o4", "prover", "coder",
})
_REASONING_MODEL_TOKENS = frozenset({
    "r1", "r2", "reasoner", "thinking", "extended", "o1", "o3", "o4",
})
_PREMIUM_TIER_TOKENS = frozenset({
    "pro", "max", "ultra", "opus", "sonnet", "plus", "prover", "coder",
})
_PARAM_SIZE_RE = re.compile(r"^\d+(?:\.\d+)?[bm]$")
_SLASH_VER_SEG_RE = re.compile(r"^v\d+(?:\.\d+)?$")
_SAFE_AT_SUFFIX_RE = re.compile(
    r"^(?:20\d{6}|20\d{2}-?\d{2}-?\d{2}|0\d{2}|latest|default)$"
)
_TRAILING_TAG_SUFFIX_RE = re.compile(
    r"-(?:latest|preview|exp|experimental|beta|alpha|stable|online|exacto|nitro|floor|free)$"
)
_TRAILING_DATE_OR_REV_RE = re.compile(
    r"(?:-20\d{2}-?\d{2}-?\d{2}|-2[3-9](?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])|-00\d)$"
)
_ALPHA_NUM_HYPHEN_RE = re.compile(r"(?<=[a-z])-(?=\d)")


def _canonical_model_id(name: str) -> str:
    raw = str(name or "").strip().lower()
    if not raw:
        return ""
    if raw.startswith("ft:"):
        return raw
    if ":" in raw:
        head0, _sep0, tail0 = raw.partition(":")
        if head0.strip() in _GATEWAY_COLON_PREFIXES and tail0.strip().startswith("ft:"):
            return tail0.strip()
    if "/" in raw:
        raw_parts = raw.split("/")
        if any(seg.strip().startswith("ft:") for seg in raw_parts):
            if (
                len(raw_parts) == 2
                and raw_parts[0].strip() in (_GATEWAY_COLON_PREFIXES | {"openai"})
                and raw_parts[1].strip().startswith("ft:")
            ):
                return raw_parts[1].strip()
            return raw
        parts = [seg.strip() for seg in raw_parts if seg.strip()]
        while len(parts) > 1 and parts[-1] in _GENERIC_SLASH_TAIL_SEGMENTS:
            parts.pop()

        def _is_meta_seg(seg: str) -> bool:
            if (
                seg in _GENERIC_SLASH_TAIL_SEGMENTS
                or _SLASH_VER_SEG_RE.fullmatch(seg)
                or _SAFE_AT_SUFFIX_RE.fullmatch(seg)
            ):
                return True
            stripped = _TRAILING_TAG_SUFFIX_RE.sub("", re.sub(r"[._]+", "-", seg)).strip("-")
            return bool(
                stripped
                and (
                    re.fullmatch(r"v\d+(?:[.-]\d+)?", stripped)
                    or _SAFE_AT_SUFFIX_RE.fullmatch(stripped)
                )
            )

        tail_parts: list[str] = []
        while len(parts) > 1 and _is_meta_seg(parts[-1]):
            tail_parts.append(parts.pop())
        if tail_parts:
            tail_parts.reverse()
            parts[-1] = f"{parts[-1]}-{'-'.join(tail_parts)}"
        if parts:
            raw = parts[-1]
    if "@" in raw:
        head, _sep, tail = raw.rpartition("@")
        if head.strip() and _SAFE_AT_SUFFIX_RE.match(tail.strip()):
            raw = head.strip()
    if ":" in raw:
        head, _sep, tail = raw.partition(":")
        h = head.strip()
        t = tail.strip()
        if h and t:
            if h in _GATEWAY_COLON_PREFIXES and t.startswith("ft:"):
                return t
            if h in _GATEWAY_COLON_PREFIXES:
                t_stem = re.sub(r"-{2,}", "-", re.sub(r"[._]+", "-", t)).strip("-")
                while t_stem:
                    st_tag = _TRAILING_TAG_SUFFIX_RE.sub("", t_stem).strip("-")
                    if st_tag and st_tag != t_stem:
                        t_stem = st_tag
                        continue
                    st_date = _TRAILING_DATE_OR_REV_RE.sub("", t_stem).strip("-")
                    if st_date and st_date != t_stem:
                        t_stem = st_date
                        continue
                    st_ver = re.sub(r"-(?:v\d+(?:-\d+)?|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$", "", t_stem).strip("-")
                    if st_ver and st_ver != t_stem:
                        t_stem = st_ver
                        continue
                    break
                if (
                    len(t) >= 4
                    and t_stem
                    and t_stem not in _MODEL_TIER_OR_GEN_TOKENS
                    and t_stem not in _GENERIC_SLASH_TAIL_SEGMENTS
                    and t_stem not in _SAFE_COLON_SUFFIXES
                    and t_stem not in _MODE_COLON_SUFFIXES
                    and t_stem not in {"base", "instruct", "embed", "embedding", "text", "model"}
                    and not _PARAM_SIZE_RE.fullmatch(t_stem)
                    and not re.fullmatch(r"v\d+(?:[.-]\d+)?", t_stem)
                    and (any(sep in t for sep in ("-", ".", "/", ":", "_")) or any(ch.isdigit() for ch in t))
                ):
                    raw = t
            elif h in _VENDOR_COLON_PREFIXES and (
                t == h or t.startswith(h + "-") or t.startswith(h + ".") or t.startswith(h + "_")
            ):
                raw = t
    if ":" in raw:
        head, _sep, tail = raw.rpartition(":")
        h = head.strip()
        t = tail.strip()
        if h:
            if t in _MODE_COLON_SUFFIXES:
                raw = f"{h}-{t}"
            elif t in _SAFE_COLON_SUFFIXES:
                raw = h
    norm = re.sub(r"[._]+", "-", raw)
    norm = re.sub(r"-{2,}", "-", norm).strip("-")
    while norm:
        stripped_tag = _TRAILING_TAG_SUFFIX_RE.sub("", norm).strip("-")
        if stripped_tag and stripped_tag != norm:
            norm = stripped_tag
            continue
        stripped_date = _TRAILING_DATE_OR_REV_RE.sub("", norm).strip("-")
        if stripped_date and stripped_date != norm:
            if (
                stripped_date in _COLLAPSED_PREFIX_DENYLIST
                or stripped_date.startswith(_COLLAPSED_PREFIX_TUPLE)
                or stripped_date.endswith(("-ep", "-deploy", "-endpoint"))
                or (len(stripped_date) < 3 and not any(ch.isdigit() for ch in stripped_date))
            ):
                break
            norm = stripped_date
            continue
        break
    return norm


def _canonical_equal(a: str, b: str) -> bool:
    if a.strip() == b.strip():
        return True
    ca = _canonical_model_id(a)
    cb = _canonical_model_id(b)
    if not ca or not cb:
        return False
    if ca == cb:
        return True
    if ca.startswith("ft:") or cb.startswith("ft:"):
        return False
    return _ALPHA_NUM_HYPHEN_RE.sub("", ca) == _ALPHA_NUM_HYPHEN_RE.sub("", cb)


def _model_family(name: str) -> str:
    canon = _canonical_model_id(name)
    if not canon or canon.startswith("ft:") or ":" in canon:
        return ""
    match = re.match(r"^([a-z]+)", canon)
    return match.group(1) if match else ""


def _model_tier_tokens(canon: str) -> set[str]:
    compact = _ALPHA_NUM_HYPHEN_RE.sub("", canon)
    toks = (
        set(re.split(r"[^a-z0-9]+", canon))
        | set(re.split(r"[^a-z0-9]+", compact))
        | set(re.split(r"(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])|[^a-z0-9]+", canon))
    )
    return {tok for tok in toks if tok in _MODEL_TIER_OR_GEN_TOKENS}


def _models_compatible(previous: str, current: str, *, requested_model: str = "",
                       allow_route_alias: bool = False) -> bool:
    if _canonical_equal(previous, current):
        return True
    if not allow_route_alias:
        return False
    req_raw = str(requested_model or "").strip()
    if not req_raw or not _canonical_equal(previous, req_raw):
        return False
    fam_req = _model_family(req_raw)
    fam_cur = _model_family(current)
    if not fam_req or fam_req not in _GENERIC_ROUTE_ALIAS_FAMILIES or fam_req != fam_cur:
        return False
    canon_req = _canonical_model_id(req_raw)
    canon_cur = _canonical_model_id(current)
    req_tiers = _model_tier_tokens(canon_req)
    cur_tiers = _model_tier_tokens(canon_cur)
    if cur_tiers - req_tiers:
        return False
    if (req_tiers & _PREMIUM_TIER_TOKENS) and not cur_tiers:
        return False
    req_is_reasoning = bool(req_tiers & _REASONING_MODEL_TOKENS)
    if req_is_reasoning:
        return canon_cur == f"{fam_req}-reasoner"
    return canon_cur == f"{fam_req}-chat"


def _prefer_model_name(previous: str, current: str, *, requested_model: str = "") -> str:
    prev = previous.strip()
    cur = current.strip()
    if prev == cur:
        return prev
    req_raw = str(requested_model or "").strip()
    if req_raw:
        prev_is_req = _canonical_equal(prev, req_raw) and (prev == req_raw or "/" in prev)
        cur_is_req = _canonical_equal(cur, req_raw) and (cur == req_raw or "/" in cur)
        if prev_is_req and not cur_is_req:
            return cur
        if cur_is_req and not prev_is_req:
            return prev
    if len(cur) > len(prev) and _canonical_equal(cur, prev):
        return cur
    return prev


def _returned_model(data: Mapping[str, Any], choice: Mapping[str, Any] | None = None,
                    *, requested_model: str = "", sse: bool = False) -> str | None:
    """Accept known gateway placements, never infer a model from a request ID."""
    observed = []
    for source in (data, choice or {}):
        if "model" not in source:
            continue
        value = source["model"]
        if sse and (value is None or (isinstance(value, str) and not value.strip())):
            continue
        if (not isinstance(value, str) or not value.strip() or len(value) > 200
                or any(ord(char) < 32 or ord(char) == 127 for char in value)):
            raise ProviderError("提供方返回的模型名称无效。", code="invalid_response")
        observed.append(value.strip())
    if len(observed) > 1 and not _models_compatible(
        observed[0], observed[1], requested_model=requested_model, allow_route_alias=False
    ):
        raise ProviderError("同一回复中的模型名称发生改变。", code="invalid_response")
    if len(observed) > 1:
        return _prefer_model_name(observed[0], observed[1], requested_model=requested_model)
    return observed[0] if observed else None


def _normalize_tools(tools: Any) -> list[dict[str, Any]]:
    if not isinstance(tools, list) or len(tools) > 64:
        raise ProviderError("工具定义列表无效。", code="invalid_request")
    normalized: list[dict[str, Any]] = []
    for item in tools:
        if not isinstance(item, Mapping):
            raise ProviderError("工具定义项必须为对象。", code="invalid_request")
        # Responses definitions are flat even when type == "function".
        spec = item.get("function", item) if item.get("type") == "function" else item
        if not isinstance(spec, Mapping):
            raise ProviderError("工具定义必须为对象。", code="invalid_request")
        name = spec.get("name")
        if not isinstance(name, str) or not name.strip() or len(name) > 100:
            raise ProviderError("工具名称无效。", code="invalid_request")
        desc = spec.get("description", "")
        if not isinstance(desc, str):
            raise ProviderError("工具描述必须为文字。", code="invalid_request")
        params = spec.get("parameters")
        if params is None or params == {}:
            params = spec.get("input_schema")
        if params is None or params == {}:
            params = {"type": "object", "properties": {}}
        if not isinstance(params, Mapping):
            raise ProviderError("工具参数 Schema 必须为对象。", code="invalid_request")
        normalized.append({
            "name": name.strip(),
            "description": desc,
            "parameters": dict(params),
        })
    return normalized


def _normalize_tool_call_entry(raw: Any, fallback_idx: int) -> dict[str, Any]:
    if not isinstance(raw, Mapping):
        raise ProviderError("助手工具调用项无效。", code="invalid_request")
    fn = raw.get("function", raw)
    if not isinstance(fn, Mapping):
        raise ProviderError("助手工具定义必须为对象。", code="invalid_request")
    name = fn.get("name")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 100:
        raise ProviderError("助手工具调用缺少有效名称。", code="invalid_request")
    call_id = raw.get("id") or raw.get("call_id") or f"call_{fallback_idx}"
    if not isinstance(call_id, str) or not call_id.strip() or len(call_id.strip()) > 128:
        raise ProviderError("助手工具调用编号无效。", code="invalid_request")
    raw_args = fn.get("arguments")
    if raw_args is None or (isinstance(raw_args, str) and not raw_args.strip()):
        raw_args = {}
    try:
        if isinstance(raw_args, Mapping):
            args_dict = dict(raw_args)
            args_json = json.dumps(args_dict, ensure_ascii=False, allow_nan=False)
        elif isinstance(raw_args, str):
            args_json = raw_args
            args_dict = json.loads(raw_args)
            if not isinstance(args_dict, dict):
                raise ValueError
        else:
            raise ValueError
        validate_json(args_dict, {})
    except (TypeError, ValueError, RecursionError):
        raise ProviderError("助手工具调用参数必须为有效的 JSON 对象。", code="invalid_request") from None
    return {"id": call_id.strip(), "name": name.strip(), "arguments_json": args_json, "arguments_dict": args_dict}


def _validate_and_format_tool_messages(
    messages: list[dict[str, Any]], protocol: str,
) -> tuple[list[dict[str, Any]], str | None]:
    """Validate and translate tool-capable message lists for each wire protocol."""
    if not isinstance(messages, list) or not 1 <= len(messages) <= 200:
        raise ProviderError("模型输入消息无效。", code="invalid_request")
    system_parts: list[str] = []
    out: list[dict[str, Any]] = []
    for msg_idx, message in enumerate(messages):
        if not isinstance(message, dict) or not isinstance(message.get("role"), str):
            raise ProviderError("模型消息必须含有角色和文字。", code="invalid_request")
        role = message["role"]
        if role not in {"system", "developer", "user", "assistant", "tool"}:
            raise ProviderError("模型消息角色无效。", code="invalid_request")
        if role == "tool":
            call_id = str(message.get("tool_call_id") or "").strip()
            content = message.get("content")
            if not call_id or not isinstance(content, str):
                raise ProviderError("工具返回消息必须包含 tool_call_id 和文字内容。", code="invalid_request")
            if protocol == "chat_completions":
                item: dict[str, Any] = {"role": "tool", "tool_call_id": call_id, "content": content}
                if isinstance(message.get("name"), str) and message["name"].strip():
                    item["name"] = message["name"].strip()[:100]
                out.append(item)
            elif protocol == "responses":
                out.append({"type": "function_call_output", "call_id": call_id, "output": content})
            elif protocol == "anthropic_messages":
                block = {"type": "tool_result", "tool_use_id": call_id, "content": content}
                if out and out[-1].get("role") == "user" and isinstance(out[-1].get("content"), list):
                    out[-1]["content"].append(block)
                else:
                    out.append({"role": "user", "content": [block]})
            continue

        raw_tcs = message.get("tool_calls")
        if role == "assistant" and isinstance(raw_tcs, list) and raw_tcs:
            content_text = message.get("content")
            if content_text is None:
                content_text = ""
            if not isinstance(content_text, str):
                raise ProviderError("模型消息正文必须为文字。", code="invalid_request")
            norm_tcs = [_normalize_tool_call_entry(tc, msg_idx * 10 + i) for i, tc in enumerate(raw_tcs)]
            if protocol == "chat_completions":
                out.append({
                    "role": "assistant",
                    "content": content_text,
                    "tool_calls": [
                        {
                            "id": tc["id"],
                            "type": "function",
                            "function": {"name": tc["name"], "arguments": tc["arguments_json"]},
                        }
                        for tc in norm_tcs
                    ],
                })
            elif protocol == "responses":
                if content_text:
                    out.append({"role": "assistant", "content": content_text})
                for tc in norm_tcs:
                    out.append({
                        "type": "function_call",
                        "call_id": tc["id"],
                        "name": tc["name"],
                        "arguments": tc["arguments_json"],
                    })
            elif protocol == "anthropic_messages":
                blocks: list[dict[str, Any]] = []
                if content_text:
                    blocks.append({"type": "text", "text": content_text})
                for tc in norm_tcs:
                    blocks.append({
                        "type": "tool_use",
                        "id": tc["id"],
                        "name": tc["name"],
                        "input": tc["arguments_dict"],
                    })
                out.append({"role": "assistant", "content": blocks})
            continue

        content_val = message.get("content")
        if not isinstance(content_val, str):
            raise ProviderError("模型消息必须含有角色和文字。", code="invalid_request")
        if protocol == "anthropic_messages" and role in {"system", "developer"}:
            if content_val:
                system_parts.append(content_val)
            continue
        out.append({"role": role, "content": content_val})
    system_text = "\n\n".join(system_parts) if system_parts else None
    if protocol == "anthropic_messages" and not out:
        raise ProviderError("Anthropic 原生接口至少需要一条用户消息。", code="invalid_request")
    return out, system_text


def prepare_chat_request(
    config: Mapping[str, Any], messages: list[dict[str, Any]], *,
    task: str = "continue", response_format: str = "text", max_tokens: int = 3000,
    stream: bool = False, parameters: Mapping[str, Any] | None = None,
    request_id: str | None = None,
    tools: list[dict[str, Any]] | None = None,
    tool_choice: Any = None,
) -> dict[str, Any]:
    """Return the exact safe payload and audit fields used for preview and send."""
    if not isinstance(config, Mapping) or response_format not in {"text", "json"}:
        raise ProviderError("模型请求设置无效。", code="invalid_request")
    if config.get("_credential_missing"):
        raise ProviderError("原连接密钥不可用，请重新填写密钥并测试后再发送。", code="invalid_configuration")
    protocol = _api_protocol(config)
    transport = _transport_endpoint(config)
    endpoint, host, port, path = (transport[key] for key in ("endpoint", "host", "port", "path"))
    task_models = config.get("task_models", {})
    if not isinstance(task_models, Mapping):
        raise ProviderError("用途模型设置无效。", code="invalid_configuration")
    model = task_models.get(task, config.get("model", ""))
    if not isinstance(model, str) or not model.strip() or len(model) > 200 or any(ord(char) < 32 for char in model):
        raise ProviderError("请配置有效的模型名称。", code="invalid_configuration")
    norm_tools = _normalize_tools(tools) if tools is not None else None
    formatted_messages: list[dict[str, Any]] | None = None
    anthropic_system_text: str | None = None
    if norm_tools is not None:
        formatted_messages, anthropic_system_text = _validate_and_format_tool_messages(messages, protocol)
    else:
        if not isinstance(messages, list) or not 1 <= len(messages) <= 100:
            raise ProviderError("模型输入消息无效。", code="invalid_request")
        for message in messages:
            if (not isinstance(message, dict) or not isinstance(message.get("role"), str)
                    or message["role"] not in {"system", "developer", "user", "assistant"}
                    or not isinstance(message.get("content"), str)):
                raise ProviderError("模型消息必须含有角色和文字。", code="invalid_request")
            if set(message) - {"role", "content", "name"}:
                raise ProviderError("模型消息包含未允许的字段。", code="invalid_request")
            if "name" in message and (not isinstance(message["name"], str) or len(message["name"]) > 100):
                raise ProviderError("模型消息名称无效。", code="invalid_request")
            if protocol == "responses" and "name" in message:
                raise ProviderError("Responses 接口不支持消息名称，请移除消息中的 name 字段。",
                                    code="invalid_request")
            if protocol == "anthropic_messages" and "name" in message:
                raise ProviderError("Anthropic 接口不支持消息名称，请移除消息中的 name 字段。",
                                    code="invalid_request")
    if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or not 1 <= max_tokens <= 128_000:
        raise ProviderError("生成长度必须为 1 至 128000 的整数。", code="invalid_request")
    if protocol == "responses" and max_tokens < 16:
        raise ProviderError("Responses 接口的生成长度至少为 16。",
                            code="invalid_request")
    if not isinstance(stream, bool):
        raise ProviderError("分段回复开关无效。", code="invalid_request")
    defaults = config.get("parameters", {})
    by_task = config.get("task_parameters", {})
    if not isinstance(defaults, Mapping) or not isinstance(by_task, Mapping) or not isinstance(by_task.get(task, {}), Mapping):
        raise ProviderError("模型参数设置无效。", code="invalid_configuration")
    if parameters is not None and not isinstance(parameters, Mapping):
        raise ProviderError("模型参数必须为对象。", code="invalid_request")
    explicit_temp = (
        "temperature" in config
        or any("temperature" in layer for layer in (defaults, by_task.get(task, {}), parameters or {}))
    )
    has_top_p = any(
        "top_p" in layer and layer.get("top_p") is not None
        for layer in (defaults, by_task.get(task, {}), parameters or {})
    )
    omit_default_temp = (
        bool(config.get("_omit_default_temperature"))
        or _model_forbids_temperature(model)
        or ((protocol == "anthropic_messages" or "claude" in model.lower()) and has_top_p and not explicit_temp)
    )
    effective: dict[str, Any] = (
        {}
        if omit_default_temp
        else {
            "temperature": config.get(
                "temperature", 0.65 if task in {"continue", "brainstorm", "scene"} else 0.35),
        }
    )
    for layer in (defaults, by_task.get(task, {}), parameters or {}):
        # These are two representations of one setting. A more specific layer
        # replaces both so an inherited switch cannot contradict its new effort.
        if "thinking" in layer or "reasoning_effort" in layer:
            effective.pop("thinking", None)
            effective.pop("reasoning_effort", None)
        effective.update(layer)
    allowed = {"temperature", "top_p", "presence_penalty", "frequency_penalty", "seed",
               "stop", "reasoning_effort", "thinking"}
    unknown = set(effective) - allowed
    if unknown:
        raise ProviderError("模型参数包含未支持的字段。", code="invalid_request")
    for key, low, high in (("temperature", 0, 2), ("top_p", 0, 1),
                           ("presence_penalty", -2, 2), ("frequency_penalty", -2, 2)):
        if key in effective:
            _finite_number(effective[key], key, low, high)
    if "seed" in effective and (isinstance(effective["seed"], bool) or not isinstance(effective["seed"], int)
                                or abs(effective["seed"]) > 2**63 - 1):
        raise ProviderError("随机种子必须为有效整数。", code="invalid_request")
    if "stop" in effective:
        stop = effective["stop"]
        if isinstance(stop, str):
            stop = [stop]
        if not isinstance(stop, list) or not 1 <= len(stop) <= 4 or any(not isinstance(item, str) or not item or len(item) > 1000 for item in stop):
            raise ProviderError("停止词必须为至多四项非空文字。", code="invalid_request")
    if "reasoning_effort" in effective:
        effort = effective["reasoning_effort"]
        if not isinstance(effort, str) or effort not in {"none", "minimal", "low", "medium", "high", "xhigh"}:
            raise ProviderError("思考强度设置无效。", code="invalid_request")
    if "thinking" in effective:
        thinking = effective["thinking"]
        if (not isinstance(thinking, Mapping) or set(thinking) != {"type"}
                or not isinstance(thinking["type"], str)
                or thinking["type"] not in {"enabled", "disabled"}):
            raise ProviderError("思考开关必须为仅含type的对象，值为enabled或disabled。", code="invalid_request")
        if "reasoning_effort" in effective and (
                (thinking["type"] == "disabled") != (effective["reasoning_effort"] == "none")):
            raise ProviderError("思考开关与思考强度冲突，请统一设置。", code="invalid_request")
        effective["thinking"] = {"type": thinking["type"]}
    token_parameter = config.get("output_token_parameter", "max_tokens")
    if not isinstance(token_parameter, str) or token_parameter not in {"max_tokens", "max_completion_tokens"}:
        raise ProviderError("输出长度参数无效。", code="invalid_configuration")
    if protocol == "responses":
        unsupported = set(effective) & {
            "presence_penalty", "frequency_penalty", "seed", "stop", "thinking",
        }
        if unsupported:
            names = "、".join(sorted(unsupported))
            raise ProviderError(
                f"Responses 接口不支持这些 Chat 参数：{names}。请在用途设置中移除后重新测试。",
                code="invalid_request")
        token_parameter = "max_output_tokens"
        transmitted = {key: value for key, value in effective.items()
                       if key != "reasoning_effort"}
        if "reasoning_effort" in effective:
            transmitted["reasoning"] = {"effort": effective["reasoning_effort"]}
        payload = {"model": model, "input": formatted_messages if formatted_messages is not None else messages,
                   token_parameter: max_tokens, **transmitted, "stream": stream, "store": False}
        if norm_tools:
            payload["tools"] = [
                {
                    "type": "function",
                    "name": t["name"],
                    "description": t["description"],
                    "parameters": t["parameters"],
                }
                for t in norm_tools
            ]
            if tool_choice is not None:
                payload["tool_choice"] = tool_choice
    elif protocol == "anthropic_messages":
        unsupported = set(effective) & {
            "presence_penalty", "frequency_penalty", "seed", "stop", "thinking", "reasoning_effort",
        }
        if unsupported:
            names = "、".join(sorted(unsupported))
            raise ProviderError(
                f"Anthropic 原生接口不支持这些参数：{names}。请在用途设置中移除后重新测试。",
                code="invalid_request")
        token_parameter = "max_tokens"
        transmitted = dict(effective)
        if formatted_messages is not None:
            system_text = anthropic_system_text
            chat_messages = formatted_messages
        else:
            system_text = None
            chat_messages = list(messages)
            if chat_messages and chat_messages[0]["role"] in {"system", "developer"}:
                system_text = chat_messages[0]["content"]
                chat_messages = chat_messages[1:]
            if not chat_messages or any(item["role"] not in {"user", "assistant"} for item in chat_messages):
                raise ProviderError("Anthropic 原生接口仅支持首条系统提示与用户/助手对话消息。",
                                    code="invalid_request")
        payload = {"model": model, "max_tokens": max_tokens, "messages": chat_messages,
                   **transmitted, "stream": stream}
        if system_text:
            payload["system"] = system_text
        if norm_tools:
            payload["tools"] = [
                {
                    "name": t["name"],
                    "description": t["description"],
                    "input_schema": t["parameters"],
                }
                for t in norm_tools
            ]
            if isinstance(tool_choice, str):
                if tool_choice == "auto":
                    payload["tool_choice"] = {"type": "auto"}
                elif tool_choice == "required":
                    payload["tool_choice"] = {"type": "any"}
            elif isinstance(tool_choice, Mapping):
                payload["tool_choice"] = dict(tool_choice)
    else:
        transmitted = effective
        payload = {"model": model, "messages": formatted_messages if formatted_messages is not None else messages,
                   token_parameter: max_tokens, **transmitted, "stream": stream}
        if norm_tools:
            payload["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": t["name"],
                        "description": t["description"],
                        "parameters": t["parameters"],
                    },
                }
                for t in norm_tools
            ]
            if tool_choice is not None:
                payload["tool_choice"] = tool_choice
    if stream:
        include_usage = config.get("include_usage", False)
        if not isinstance(include_usage, bool):
            raise ProviderError("用量回报开关无效。", code="invalid_configuration")
        if include_usage and protocol == "chat_completions":
            payload["stream_options"] = {"include_usage": True}
    if response_format == "json":
        if protocol == "responses":
            payload["text"] = {"format": {"type": "json_object"}}
        elif protocol == "chat_completions":
            payload["response_format"] = {"type": "json_object"}
    body = _encoded(payload)
    if len(body) > MAX_REQUEST_BYTES:
        raise ProviderError("模型输入超过请求大小上限。", code="invalid_request")
    secret = config.get("api_key", "")
    if not isinstance(secret, str) or len(secret) > 4096 or any(ord(char) < 32 or ord(char) == 127 for char in secret):
        raise ProviderError("模型密钥格式无效。", code="invalid_configuration")
    identifier = request_id or "moyu_" + uuid.uuid4().hex
    if not isinstance(identifier, str) or not identifier or len(identifier) > 128 or any(ord(char) < 33 or ord(char) > 126 for char in identifier):
        raise ProviderError("请求身份无效。", code="invalid_request")
    audit = {"request_id": identifier, "endpoint": endpoint, "method": "POST",
             "api_protocol": protocol,
             "provider": transport["provider"], "user_agent": transport["user_agent"],
             "requested_model": model, "request_sha256": _sha(body),
             "messages_sha256": _sha(_encoded(messages)), "request_bytes": len(body),
             "effective_parameters": {**transmitted, token_parameter: max_tokens,
                                      "stream": stream, "response_format": response_format},
             "payload": _redact(payload, secret),
             "created_at": datetime.now(timezone.utc).isoformat(),
             "dispatched": False}
    return {"endpoint": endpoint, "host": host, "port": port, "path": path,
            "api_protocol": protocol, "user_agent": transport["user_agent"],
            "payload": payload, "body": body, "request_audit": _redact(audit, secret)}


def _token_count(value: Any) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def usage_accounting(usage: Any, observation: Any = None) -> dict[str, Any]:
    """Classify token evidence without changing the provider's raw counters."""
    counters = {}
    invalid = usage is not None and not isinstance(usage, dict)
    if isinstance(usage, dict):
        for name in ("prompt_tokens", "completion_tokens", "total_tokens"):
            if name in usage:
                if _token_count(usage[name]):
                    counters[name] = usage[name]
                else:
                    invalid = True
        for name in ("prompt_tokens_details", "completion_tokens_details"):
            details = usage.get(name)
            if details is not None and (
                    not isinstance(details, dict)
                    or any(value is not None and not _token_count(value)
                           for value in details.values())):
                invalid = True
    prompt, completion, total = (
        counters.get(name) for name in ("prompt_tokens", "completion_tokens", "total_tokens"))
    lower_bound = max(total or 0, (prompt or 0) + (completion or 0))
    if total is not None:
        invalid = invalid or any(value > total for value in (prompt, completion) if value is not None)
        if prompt is not None and completion is not None:
            invalid = invalid or prompt + completion != total
    if invalid:
        state, confirmed_total, source = "inconsistent", None, "inconsistent_provider_counters"
    elif total is not None:
        state, confirmed_total, source = "reported", total, "provider_reported"
    elif prompt is not None and completion is not None:
        state, confirmed_total, source = "reported", prompt + completion, "derived_from_components"
    elif counters:
        state, confirmed_total, source = "partial", None, "partial_provider_counters"
    else:
        state, confirmed_total, source = "unknown", None, "unknown"
    if observation is not None:
        metadata_valid = isinstance(observation, dict)
        observed_state = observation.get("state") if metadata_valid else None
        observed_total = observation.get("total_tokens") if metadata_valid else None
        observed_lower = observation.get("reported_tokens_lower_bound") if metadata_valid else None
        observed_source = observation.get("source") if metadata_valid else None
        metadata_valid = metadata_valid and (
            isinstance(observed_state, str)
            and observed_state in {"unknown", "partial", "inconsistent", "reported"}
            and _token_count(observed_lower)
            and isinstance(observed_source, str)
            and "total_tokens" in observation
            and ((observed_state == "reported" and _token_count(observed_total)
                  and observed_lower == observed_total
                  and observed_source in {"provider_reported", "derived_from_components"})
                 or (observed_state != "reported" and observed_total is None
                     and observed_source == {
                         "unknown": "unknown", "partial": "partial_provider_counters",
                         "inconsistent": "inconsistent_provider_counters",
                     }.get(observed_state)
                     and (observed_state != "unknown" or observed_lower == 0))))
        if _token_count(observed_lower):
            lower_bound = max(lower_bound, observed_lower)
        if (not metadata_valid or state == "inconsistent" or observed_state == "inconsistent"
                or (observed_state == "reported" and (
                    state != "reported" or observed_total != confirmed_total))
                or (state == "reported" and (confirmed_total is None or lower_bound > confirmed_total))):
            state, confirmed_total, source = "inconsistent", None, "inconsistent_provider_counters"
        elif observed_state != "reported" and state == "reported":
            state, confirmed_total, source = "partial", None, "partial_provider_counters"
        elif observed_state == "partial" or (state == "unknown" and lower_bound):
            state, confirmed_total, source = "partial", None, "partial_provider_counters"
    return {"state": state, "total_tokens": confirmed_total,
            "reported_tokens_lower_bound": lower_bound, "source": source}


def _usage(value: Any) -> dict[str, Any] | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ProviderError("提供方用量记录的类型无效。", code="invalid_response")
    for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
        if key in value and (isinstance(value[key], bool) or not isinstance(value[key], int) or value[key] < 0):
            raise ProviderError("提供方用量记录必须为非负整数。", code="invalid_response")
    for key in ("prompt_tokens_details", "completion_tokens_details"):
        details = value.get(key)
        if details is not None and (
                not isinstance(details, dict)
                or any(not _token_count(item) for item in details.values() if item is not None)):
            raise ProviderError("提供方详细用量记录无效。", code="invalid_response")
    return value


def _content(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        texts: list[str] = []
        for item in value:
            if isinstance(item, str):
                texts.append(item)
            elif isinstance(item, dict) and item.get("type") in {"text", "output_text"} and isinstance(item.get("text"), str):
                texts.append(item["text"])
            else:
                raise ProviderError("提供方返回了不支持的正文分片。", code="invalid_response")
        return "".join(texts)
    raise ProviderError("提供方正文必须为文字。", code="invalid_response")


def _value_shape(value: Any) -> dict[str, Any]:
    if value is None:
        return {"type": "null"}
    if isinstance(value, str):
        return {"type": "string", "chars": len(value)}
    if isinstance(value, dict):
        return {"type": "object", "fields": len(value)}
    if isinstance(value, list):
        return {"type": "array", "items": len(value)}
    return {"type": type(value).__name__}


def _protocol_shape(data: Any, secret: str) -> dict[str, Any]:
    """Retain bounded protocol evidence without text or reasoning content."""
    result = _value_shape(data)
    if not isinstance(data, dict):
        return result
    result["keys"] = [_redact(str(key), secret)[:80] for key in list(data)[:32]]
    choices = data.get("choices")
    if isinstance(choices, list):
        result["choices"] = []
        for choice in choices[:2]:
            item = _value_shape(choice)
            if isinstance(choice, dict):
                finish = choice.get("finish_reason")
                item["finish_reason"] = (_redact(finish, secret)[:80]
                                         if isinstance(finish, str) else _value_shape(finish))
                for name in ("delta", "message"):
                    if name not in choice:
                        continue
                    message = choice[name]
                    item[name] = _value_shape(message)
                    if isinstance(message, dict):
                        item[name]["fields"] = {
                            _redact(str(key), secret)[:80]: _value_shape(value)
                            for key, value in list(message.items())[:32]
                        }
            result["choices"].append(item)
    if "usage" in data:
        result["usage"] = _value_shape(data["usage"])
    if "error" in data:
        result["error"] = _value_shape(data["error"])
    return result


def reasoning_field_counts(result: Mapping[str, Any]) -> tuple[int, int]:
    """Read content-free reasoning counts, falling back to older shape logs."""
    summary = result.get("reasoning_observation")
    legacy_zero = False
    if isinstance(summary, dict):
        nonempty = summary.get("nonempty_events")
        invalid = summary.get("invalid_events", 0)
        if _token_count(nonempty) and _token_count(invalid):
            if "invalid_events" in summary or nonempty > 0:
                return nonempty, invalid
            legacy_zero = True
    observation = result.get("protocol_observation")
    events = observation.get("events") if isinstance(observation, dict) else None
    nonempty = invalid = 0
    for event in events if isinstance(events, list) else []:
        if not isinstance(event, dict):
            continue
        choices = event.get("choices")
        for choice in choices if isinstance(choices, list) else []:
            if not isinstance(choice, dict):
                continue
            for key in ("delta", "message"):
                message = choice.get(key)
                fields = message.get("fields") if isinstance(message, dict) else None
                if not isinstance(fields, dict):
                    continue
                for name in ("reasoning_content", "reasoning"):
                    if name not in fields:
                        continue
                    shape = fields[name]
                    if isinstance(shape, dict) and shape.get("type") == "null":
                        continue
                    if isinstance(shape, dict) and shape.get("type") == "string":
                        characters = shape.get("chars")
                        if (isinstance(characters, int) and not isinstance(characters, bool)
                                and characters >= 0):
                            # Old zero summaries counted only reasoning_content
                            # strings, including whitespace; alias fields were missed.
                            if not legacy_zero or name == "reasoning":
                                nonempty += characters > 0
                            continue
                    invalid += 1
    return nonempty, invalid


class _SecretStream:
    """Keep a potential secret prefix until it is safe to publish that chunk."""

    def __init__(self, secret: str) -> None:
        self.secret = secret
        self.pending = ""

    def feed(self, text: str, *, final: bool = False) -> str:
        if not self.secret:
            return text
        self.pending += text
        self.pending = self.pending.replace(self.secret, "[密钥已隐藏]")
        keep = 0
        if not final:
            for size in range(min(len(self.secret) - 1, len(self.pending)), 0, -1):
                if self.pending.endswith(self.secret[:size]):
                    keep = size
                    break
        ready = self.pending[:-keep] if keep else self.pending
        self.pending = self.pending[-keep:] if keep else ""
        return ready


class _Accumulator:
    api_protocol = "chat_completions"

    def __init__(self, task: str, response_format: str, secret: str,
                 on_chunk: ChunkCallback | None, schema: Mapping[str, Any] | None,
                 *, thinking_disabled: bool = False, trace_session: Any = None,
                 requested_model: str = "") -> None:
        self.task = task
        self.response_format = response_format
        self.secret = secret
        self.on_chunk = on_chunk
        self.schema = schema or TASK_SCHEMAS.get(task, TASK_SCHEMAS["continue"])
        self._trace = trace_session
        self.requested_model = _redact(str(requested_model or "").strip(), secret)
        self.observed_models: list[str] = []
        self._route_alias_resolved = False
        self._cumulative_hasher = hashlib.sha256()
        self.redactor = _SecretStream(secret)
        self.thinking_redactor = _SecretStream(secret)
        self.chunks: list[dict[str, Any]] = []
        self.text = ""
        self.finish_reason: str | None = None
        self.usage: dict[str, Any] | None = None
        self.usage_lower_bound = 0
        self.usage_sequence_inconsistent = False
        self.returned_model: str | None = None
        self.provider_id = ""
        self.saw_done = False
        self.refused = False
        self.events_observed = 0
        self.protocol_events: list[dict[str, Any]] = []
        self.thinking_disabled = thinking_disabled
        self.reasoning_field_events = 0
        self.reasoning_nonempty_events = 0
        self.reasoning_invalid_events = 0
        self.reasoning_characters = 0
        self._tool_calls_by_index: dict[int, dict[str, Any]] = {}
        self._tool_calls_order: list[int] = []

    def _record_tool_call(
        self, index: int, *, call_id: str = "", name: str = "",
        arguments_piece: str = "", arguments_full: str | None = None,
    ) -> None:
        if index not in self._tool_calls_by_index:
            self._tool_calls_by_index[index] = {
                "id": "",
                "name": "",
                "raw_arguments": "",
            }
            self._tool_calls_order.append(index)
        entry = self._tool_calls_by_index[index]
        if call_id:
            entry["id"] = str(call_id)[:128]
        if name:
            entry["name"] = str(name)[:128]
        if arguments_full is not None:
            entry["raw_arguments"] = str(arguments_full)
        elif arguments_piece:
            entry["raw_arguments"] += str(arguments_piece)

    def extracted_tool_calls(self) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for pos, idx in enumerate(self._tool_calls_order):
            entry = self._tool_calls_by_index.get(idx)
            if not entry:
                continue
            name = str(entry.get("name") or "").strip()
            if not name:
                continue
            raw_args = _redact(str(entry.get("raw_arguments") or ""), self.secret)
            parsed_args: dict[str, Any] = {}
            parse_error = ""
            stripped_raw = raw_args.strip()
            if stripped_raw:
                loaded = None
                last_exc: Exception | None = None
                candidates = [stripped_raw]
                unfenced = re.sub(r"^```(?:json)?\s*", "", stripped_raw, flags=re.IGNORECASE)
                unfenced = re.sub(r"\s*```$", "", unfenced).strip()
                if unfenced != stripped_raw:
                    candidates.append(unfenced)
                lb = unfenced.find("{")
                rb = unfenced.rfind("}")
                if lb >= 0 and rb > lb and not unfenced.startswith(("[", '"')):
                    sub = unfenced[lb:rb + 1]
                    if sub not in candidates:
                        candidates.append(sub)
                for cand in list(candidates):
                    cleaned = re.sub(r",\s*([}\]])", r"\1", cand)
                    if cleaned not in candidates:
                        candidates.append(cleaned)
                for cand in candidates:
                    try:
                        obj = json.loads(cand)
                        if isinstance(obj, dict):
                            validate_json(obj, {})
                            loaded = obj
                            break
                        last_exc = ValueError("tool arguments must be a JSON object")
                    except Exception as exc:
                        last_exc = exc
                if isinstance(loaded, dict):
                    parsed_args = _redact(loaded, self.secret)
                else:
                    parse_error = _redact(str(last_exc or "invalid_json"), self.secret)[:200]
            call_id = _redact(str(entry.get("id") or f"call_{pos + 1}"), self.secret)
            item: dict[str, Any] = {
                "id": call_id,
                "name": _redact(name, self.secret),
                "arguments": parsed_args,
                "raw_arguments": raw_args,
            }
            if parse_error:
                item["arguments_parse_error"] = parse_error
            results.append(item)
        return results

    def append(self, piece: str, *, event: str = "message", provider_id: str = "") -> None:
        if not piece:
            return
        self.text += piece
        self._cumulative_hasher.update(piece.encode("utf-8"))
        chunk = {"seq": len(self.chunks) + 1, "text": piece,
                 "event": _redact(event, self.secret)[:80],
                 "provider_event_id": _redact(provider_id, self.secret)[:512],
                 "payload_hash": _sha(piece), "cumulative_hash": self._cumulative_hasher.hexdigest()}
        self.chunks.append(chunk)
        if self.on_chunk:
            try:
                self.on_chunk(dict(chunk))
            except Exception:
                raise ProviderError("无法保存已生成分片，连接已停止。", code="chunk_persistence_failed") from None
        if self._trace is not None:
            try:
                self._trace.append_output(piece)
            except Exception:
                pass

    def feed(self, piece: str, *, event: str = "message", provider_id: str = "") -> None:
        self.append(self.redactor.feed(piece), event=event, provider_id=provider_id)

    def _emit_thinking(self, piece: str, *, mode: str = "streaming", cumulative: bool = False) -> None:
        if not piece or self._trace is None or self.thinking_disabled:
            return
        safe = _redact(piece, self.secret) if cumulative else self.thinking_redactor.feed(piece)
        if self.secret and "[密钥已隐藏]" in safe:
            safe = safe.replace("[密钥已隐藏]", "[REDACTED]")
        if not safe:
            return
        try:
            self._trace.append_thinking(safe, mode=mode, cumulative=cumulative)
        except Exception:
            pass

    def observe_usage(self, value: Any) -> None:
        incoming = usage_accounting(value)
        previous = self.usage or {}
        for name in ("prompt_tokens", "completion_tokens", "total_tokens"):
            if (isinstance(value, dict) and _token_count(value.get(name))
                    and _token_count(previous.get(name)) and value[name] < previous[name]):
                self.usage_sequence_inconsistent = True
        self.usage_sequence_inconsistent |= incoming["state"] == "inconsistent"
        self.usage_lower_bound = max(
            self.usage_lower_bound, incoming["reported_tokens_lower_bound"])
        # Usage chunks are cumulative snapshots, not amounts to add together.
        # Preserve earlier fields if a later chunk reports only part of them.
        if isinstance(value, dict):
            merged = dict(previous)
            for name, item in value.items():
                if (name in {"prompt_tokens_details", "completion_tokens_details"}
                        and isinstance(item, dict) and isinstance(merged.get(name), dict)):
                    merged[name] = {**merged[name], **item}
                else:
                    merged[name] = item
            self.usage = _redact(merged, self.secret)
        try:
            _usage(value)
        except ProviderError:
            self.usage_sequence_inconsistent = True
            raise
        self.usage_lower_bound = max(
            self.usage_lower_bound, usage_accounting(self.usage)["reported_tokens_lower_bound"])

    def current_usage_accounting(self) -> dict[str, Any]:
        observed = usage_accounting(self.usage)
        if (self.usage_sequence_inconsistent
                or (observed["total_tokens"] is not None
                    and self.usage_lower_bound > observed["total_tokens"])):
            return usage_accounting(self.usage, {
                "state": "inconsistent", "total_tokens": None,
                "reported_tokens_lower_bound": self.usage_lower_bound,
                "source": "inconsistent_provider_counters",
            })
        observed["reported_tokens_lower_bound"] = max(
            observed["reported_tokens_lower_bound"], self.usage_lower_bound)
        return observed

    def _observe_model_name(self, model: str | None, *, allow_tail_alias: bool = False,
                            sse: bool = False) -> None:
        if model is None:
            return
        stripped = model.strip()
        if not stripped:
            return
        clean = _redact(stripped, self.secret)
        if self.returned_model is None:
            if allow_tail_alias:
                return
            if clean and clean not in self.observed_models and len(self.observed_models) < 8:
                self.observed_models.append(clean)
            self.returned_model = clean
            return
        if self.returned_model == clean:
            return
        if _canonical_equal(self.returned_model, clean):
            if clean and clean not in self.observed_models and len(self.observed_models) < 8:
                self.observed_models.append(clean)
            self.returned_model = _prefer_model_name(
                self.returned_model, clean, requested_model=self.requested_model
            )
            return
        if sse and not self._route_alias_resolved and _models_compatible(
            self.returned_model, clean, requested_model=self.requested_model, allow_route_alias=True
        ):
            if clean and clean not in self.observed_models and len(self.observed_models) < 8:
                self.observed_models.append(clean)
            self.returned_model = clean
            self._route_alias_resolved = True
            return
        if (sse and self._route_alias_resolved and self.requested_model
                and _canonical_equal(clean, self.requested_model)):
            if clean and clean not in self.observed_models and len(self.observed_models) < 8:
                self.observed_models.append(clean)
            return
        if allow_tail_alias:
            return
        if clean and clean not in self.observed_models and len(self.observed_models) < 8:
            self.observed_models.append(clean)
        raise ProviderError("同一回复中的模型名称发生改变。", code="invalid_response")

    def payload(self, data: Any, *, sse: bool, event: str = "message", provider_id: str = "") -> None:
        self.events_observed += 1
        shape = {**_protocol_shape(data, self.secret), "event_sequence": self.events_observed}
        if len(self.protocol_events) == 128:
            del self.protocol_events[112]
        self.protocol_events.append(shape)
        if not isinstance(data, dict):
            raise ProviderError("提供方回复必须为对象。", code="invalid_response")
        choices = data.get("choices")
        is_empty_usage_tail = bool(
            sse and isinstance(choices, list) and len(choices) == 0
            and (isinstance(data.get("usage"), dict) or isinstance(data.get("moderation"), dict))
        )

        if "id" in data:
            if not isinstance(data["id"], str) or len(data["id"]) > 512:
                raise ProviderError("提供方返回的请求身份无效。", code="invalid_response")
            # SSE event ids identify individual chunks. The JSON id identifies
            # the answer and must stay stable across content-bearing frames.
            identifier = _redact(data["id"], self.secret)
            if identifier and not is_empty_usage_tail:
                if self.provider_id and self.provider_id != identifier:
                    raise ProviderError("流式回复的回答编号发生改变。", code="invalid_response")
                self.provider_id = identifier
        if "usage" in data and data["usage"] is not None:
            self.observe_usage(data["usage"])
        if data.get("error") is not None or event == "error":
            raise ProviderError("提供方在生成途中返回错误。", code="provider_stream_error")

        def observe_model(choice=None):
            if is_empty_usage_tail and choice is None:
                raw_tail_model = data.get("model")
                if raw_tail_model is None or (isinstance(raw_tail_model, str) and not raw_tail_model.strip()):
                    return
            model = _returned_model(data, choice, requested_model=self.requested_model, sse=sse)
            self._observe_model_name(model, allow_tail_alias=is_empty_usage_tail, sse=sse)

        observe_model()
        if not isinstance(choices, list):
            raise ProviderError("提供方回复缺少有效候选列表。", code="invalid_response")
        if not choices:
            if sse and (isinstance(data.get("usage"), dict) or isinstance(data.get("moderation"), dict)):
                return
            raise ProviderError("提供方没有返回候选。", code="invalid_response")
        if len(choices) != 1 or not isinstance(choices[0], dict):
            raise ProviderError("提供方返回的候选数量或类型无效。", code="invalid_response")
        choice = choices[0]
        if "model" in choice:
            observe_model(choice)
        if "index" in choice and (isinstance(choice["index"], bool)
                                  or not isinstance(choice["index"], int)
                                  or choice["index"] != 0):
            raise ProviderError("提供方返回了错误候选序号。", code="invalid_response")
        finish = choice.get("finish_reason")
        # Some compatible gateways send an empty marker on unfinished SSE chunks.
        if sse and finish == "":
            finish = None
        if finish is not None:
            if not isinstance(finish, str) or finish not in FINISH_REASONS:
                raise ProviderError("提供方返回了未知结束原因。", code="invalid_response")
            if self.finish_reason is not None and self.finish_reason != finish:
                raise ProviderError("提供方重复返回了冲突的结束原因。", code="invalid_response")
            self.finish_reason = finish
        message_key = "delta" if sse else "message"
        message = choice.get(message_key)
        if message is None and isinstance(choice.get("text"), str):
            message = {"content": choice["text"]}
        if not isinstance(message, dict):
            raise ProviderError("提供方回复缺少有效正文对象。", code="invalid_response")
        # Counts cover every event; bounded shape logs can omit middle events.
        for name in ("reasoning_content", "reasoning"):
            if name not in message:
                continue
            self.reasoning_field_events += 1
            reasoning = message[name]
            if isinstance(reasoning, str):
                self.reasoning_characters += len(reasoning)
                self.reasoning_nonempty_events += bool(reasoning.strip())
                self._emit_thinking(reasoning, mode="streaming", cumulative=not sse)
            elif reasoning is not None:
                self.reasoning_invalid_events += 1
        if "role" in message and message["role"] != "assistant":
            raise ProviderError("提供方返回了错误正文角色。", code="invalid_response")
        refusal = message.get("refusal")
        if refusal is not None and not isinstance(refusal, str):
            raise ProviderError("提供方拒绝信息的类型无效。", code="invalid_response")
        self.refused = self.refused or bool(refusal)
        piece = _content(message.get("content", message.get("text")))
        if piece:
            self.feed(piece, event=event, provider_id=provider_id or self.provider_id)
        raw_tool_calls = message.get("tool_calls")
        if raw_tool_calls is not None and not isinstance(raw_tool_calls, list):
            raise ProviderError("提供方返回的工具调用列表无效。", code="invalid_response")
        if raw_tool_calls:
            for pos, tc in enumerate(raw_tool_calls):
                if not isinstance(tc, dict):
                    raise ProviderError("提供方返回的工具调用项无效。", code="invalid_response")
                self._chat_tool_call(tc, pos, sse=sse)
        elif message.get("function_call") is not None:
            self._chat_tool_call({"id": "call_0", "function": message["function_call"]}, 0, sse=sse)

    def _chat_tool_call(self, tc: Mapping[str, Any], pos: int, *, sse: bool) -> None:
        # Metadata can arrive in different events from the arguments. Never
        # combine a previous tool's arguments with a replacement name or id.
        index = tc.get("index", pos)
        if not _token_count(index):
            raise ProviderError("工具调用序号无效。", code="invalid_response")
        fn = tc.get("function")
        if fn is None and sse and tc.get("id"):
            fn = {}
        if not isinstance(fn, Mapping):
            raise ProviderError("工具调用内容必须为对象。", code="invalid_response")
        call_id = tc.get("id")
        name = fn.get("name")
        if call_id is None:
            call_id = ""
        if name is None:
            name = ""
        if (not isinstance(call_id, str) or len(call_id) > 128
                or not isinstance(name, str) or len(name) > 128 or (not sse and not name.strip())):
            raise ProviderError("工具调用编号或名称无效。", code="invalid_response")
        previous = self._tool_calls_by_index.get(index)
        if previous and ((call_id and previous["id"] and previous["id"] != call_id)
                         or (name and previous["name"] and previous["name"] != name)):
            raise ProviderError("同一工具调用的编号或名称发生改变。", code="invalid_response")
        args = fn.get("arguments")
        if isinstance(args, dict):
            # Some compatible providers return an object instead of JSON text.
            # Preserve it as a complete value. It cannot replace earlier pieces.
            try:
                args = json.dumps(args, ensure_ascii=False, allow_nan=False)
            except (TypeError, ValueError, RecursionError):
                raise ProviderError("工具调用参数格式无效。", code="invalid_response") from None
            if previous and previous["raw_arguments"] and previous["raw_arguments"] != args:
                raise ProviderError("完整工具参数与已收到的分片冲突。", code="invalid_response")
            self._record_tool_call(index, call_id=call_id, name=name, arguments_full=args)
        elif isinstance(args, str):
            if sse:
                self._record_tool_call(index, call_id=call_id, name=name, arguments_piece=args)
            else:
                self._record_tool_call(index, call_id=call_id, name=name, arguments_full=args)
        elif args is None and (call_id or name):
            self._record_tool_call(index, call_id=call_id, name=name)
        else:
            raise ProviderError("工具调用参数格式无效。", code="invalid_response")

    def result(self, *, sse: bool, state: str | None = None,
               finalize: bool = False) -> dict[str, Any]:
        if finalize:
            self.append(self.redactor.feed("", final=True), event="redaction-flush",
                        provider_id=self.provider_id)
            if self._trace is not None and not self.thinking_disabled:
                tail_think = self.thinking_redactor.feed("", final=True)
                if self.secret and "[密钥已隐藏]" in tail_think:
                    tail_think = tail_think.replace("[密钥已隐藏]", "[REDACTED]")
                if tail_think:
                    try:
                        self._trace.append_thinking(tail_think, mode="streaming", cumulative=False)
                    except Exception:
                        pass
        tool_calls = self.extracted_tool_calls()
        finish = self.finish_reason or "unknown"
        if state is None:
            state = {"stop": "complete", "length": "truncated",
                     "content_filter": "filtered", "tool_calls": "tool_call",
                     "function_call": "tool_call"}.get(finish, "unknown")
            if tool_calls and state == "complete":
                state = "tool_call"
            if self.refused:
                state = "refused"
            if sse and not self.saw_done:
                state = "unknown"
        if (finalize and self.api_protocol == "chat_completions"
                and state in {"complete", "tool_call"} and len(tool_calls) != len(self._tool_calls_order)):
            raise ProviderError("提供方返回了未完成的工具调用。", code="invalid_response")
        structured = None
        if self.response_format == "json" and self.text and state == "complete":
            if self.task == "assistant_chat":
                structured = normalize_chat_reply(self.text, self.schema)
            else:
                structured = _load_json(self.text, "invalid_structured_output")
                validate_json(structured, self.schema)
            structured = _redact(structured, self.secret)
        accounting = self.current_usage_accounting()
        return {"text": self.text, "structured": structured, "response_format": self.response_format,
                "api_protocol": self.api_protocol,
                "tool_calls": tool_calls,
                "truncated": state != "complete", "finish_reason": finish,
                "completion_state": state, "safe_to_apply": state == "complete",
                "usage": self.usage, "usage_state": accounting["state"],
                "usage_accounting": accounting,
                "returned_model": self.returned_model, "provider_response_id": self.provider_id,
                "_chunks": [dict(chunk) for chunk in self.chunks],
                "stream_transport": "provider_native_sse" if sse else "provider_json",
                "provider_sse_complete": self.saw_done if sse else None,
                "reasoning_observation": {
                    "field_events": self.reasoning_field_events,
                    "nonempty_events": self.reasoning_nonempty_events,
                    "invalid_events": self.reasoning_invalid_events,
                    "characters": self.reasoning_characters,
                    "requested_disabled": self.thinking_disabled,
                    "unexpected_reasoning": self.thinking_disabled and (
                        self.reasoning_nonempty_events > 0 or self.reasoning_invalid_events > 0),
                },
                "protocol_observation": {
                    "events_observed": self.events_observed,
                    "events_recorded": len(self.protocol_events),
                    "events_truncated": self.events_observed > len(self.protocol_events),
                    "events": list(self.protocol_events),
                    **({"observed_models": list(self.observed_models)} if len(self.observed_models) > 1 else {}),
                }}


class _ResponsesAccumulator(_Accumulator):
    """Reconcile native Responses text events with their authoritative output."""

    api_protocol = "responses"

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.response_status: str | None = None
        self.incomplete_reason: str | None = None
        self.saw_tool_call = False
        self.sequence: int | None = None
        self.output_items: dict[int, tuple[str, str]] = {}
        self.parts: dict[tuple[int, int], dict[str, Any]] = {}
        self.raw_text = ""
        self.last_text_key: tuple[int, int] | None = None

    def observe_usage(self, value: Any) -> None:
        # Retain native counters and add the aliases used by the shared ledger.
        conflict = False
        if isinstance(value, dict):
            value = dict(value)
            native = {
                target: value[source] for source, target in (
                    ("input_tokens", "prompt_tokens"), ("output_tokens", "completion_tokens"),
                    ("total_tokens", "total_tokens")) if source in value
            }
            self.usage_lower_bound = max(
                self.usage_lower_bound,
                usage_accounting(native)["reported_tokens_lower_bound"])
            for source, target in (
                    ("input_tokens", "prompt_tokens"),
                    ("output_tokens", "completion_tokens"),
                    ("input_tokens_details", "prompt_tokens_details"),
                    ("output_tokens_details", "completion_tokens_details")):
                if source not in value:
                    continue
                if target in value and value[source] != value[target]:
                    self.usage_sequence_inconsistent = True
                    conflict = True
                else:
                    value[target] = value[source]
        super().observe_usage(value)
        if conflict:
            raise ProviderError("Responses 用量字段存在冲突。",
                                code="invalid_response")

    @staticmethod
    def _index(value: Any) -> int:
        if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value < 1000:
            raise ProviderError("Responses 正文分片序号无效。", code="invalid_response")
        return value

    @staticmethod
    def _identity(value: Any) -> str:
        if (not isinstance(value, str) or not value or len(value) > 512
                or any(ord(char) < 32 or ord(char) == 127 for char in value)):
            raise ProviderError("Responses 返回的身份标识无效。",
                                code="invalid_response")
        return value

    def _metadata(self, value: Mapping[str, Any], *, sse: bool = True) -> None:
        if value.get("usage") is not None:
            self.observe_usage(value["usage"])
        model = _returned_model(value, requested_model=self.requested_model, sse=sse)
        if model is not None:
            self._observe_model_name(model, sse=sse)
        if "id" in value:
            identifier = _redact(self._identity(value["id"]), self.secret)
            if self.provider_id and self.provider_id != identifier:
                raise ProviderError("Responses 回复的身份标识发生改变。",
                                    code="invalid_response")
            self.provider_id = identifier

    def _item_identity(self, index: int, identifier: Any, kind: str) -> str:
        identifier = self._identity(identifier)
        previous = self.output_items.get(index)
        if previous is not None and previous != (identifier, kind):
            raise ProviderError("Responses 输出项目的身份或类型发生改变。",
                                code="invalid_response")
        for other, (known_id, _kind) in self.output_items.items():
            if other != index and known_id == identifier:
                raise ProviderError("Responses 输出项目的身份重复。",
                                    code="invalid_response")
        self.output_items[index] = (identifier, kind)
        return identifier

    def _text(self, output_index: Any, content_index: Any, item_id: Any,
              text: Any, *, cumulative: bool, closed: bool = False) -> str:
        key = (self._index(output_index), self._index(content_index))
        self._item_identity(key[0], item_id, "message")
        if not isinstance(text, str):
            raise ProviderError("Responses 正文分片必须为文字。",
                                code="invalid_response")
        part = self.parts.setdefault(key, {"text": "", "closed": False})
        if cumulative:
            if not text.startswith(part["text"]) or (part["closed"] and text != part["text"]):
                raise ProviderError("Responses 最终正文与已收到的分片不一致。",
                                    code="invalid_response")
            piece = text[len(part["text"]):]
        else:
            if part["closed"]:
                raise ProviderError("Responses 在正文结束后继续发送分片。",
                                    code="invalid_response")
            piece = text
        if piece:
            if self.last_text_key is not None and key < self.last_text_key:
                raise ProviderError("Responses 正文分片顺序无效。",
                                    code="invalid_response")
            self.last_text_key = key
            part["text"] += piece
            self.raw_text += piece
            self.feed(piece, event="response.output_text", provider_id=self.provider_id)
        part["closed"] = part["closed"] or closed
        return text

    def _reasoning(self, value: Any, *, cumulative: bool = False) -> None:
        self.reasoning_field_events += 1
        if isinstance(value, str):
            self.reasoning_characters += len(value)
            self.reasoning_nonempty_events += bool(value.strip())
            self._emit_thinking(value, mode="streaming", cumulative=cumulative)
        elif value is not None:
            self.reasoning_invalid_events += 1
            raise ProviderError("Responses 思考分片格式无效。",
                                code="invalid_response")

    def _part(self, part: Any, output_index: int, content_index: int,
              item_id: str, *, closed: bool) -> str:
        if not isinstance(part, dict):
            raise ProviderError("Responses 正文部分格式无效。",
                                code="invalid_response")
        kind = part.get("type")
        if kind == "output_text":
            return self._text(output_index, content_index, item_id, part.get("text"),
                              cumulative=True, closed=closed)
        if kind == "refusal":
            self._item_identity(output_index, item_id, "message")
            if not isinstance(part.get("refusal"), str):
                raise ProviderError("Responses 拒绝信息格式无效。",
                                    code="invalid_response")
            self.refused = True
            return ""
        if kind == "reasoning_text":
            self._item_identity(output_index, item_id, "reasoning")
            self._reasoning(part.get("text"), cumulative=True)
            return ""
        raise ProviderError("Responses 返回了不支持的正文类型。",
                            code="invalid_response")

    def _item(self, item: Any, index: int, *, closed: bool,
              completed: bool = False) -> tuple[str, set[tuple[int, int]]]:
        if not isinstance(item, dict) or not isinstance(item.get("type"), str):
            raise ProviderError("Responses 输出项目格式无效。",
                                code="invalid_response")
        kind = item["type"]
        identifier = self._item_identity(index, item.get("id"), kind)
        if kind == "reasoning":
            summary = item.get("summary", [])
            if not isinstance(summary, list):
                raise ProviderError("Responses 思考摘要格式无效。",
                                    code="invalid_response")
            for part in summary:
                if not isinstance(part, dict) or part.get("type") != "summary_text":
                    raise ProviderError("Responses 思考摘要格式无效。",
                                        code="invalid_response")
                self._reasoning(part.get("text"), cumulative=True)
            if "content" in item:
                content = item["content"]
                if not isinstance(content, list) or len(content) > 1000:
                    raise ProviderError("Responses 思考内容格式无效。",
                                        code="invalid_response")
                for part in content:
                    if not isinstance(part, dict) or part.get("type") != "reasoning_text":
                        raise ProviderError("Responses 思考内容格式无效。",
                                            code="invalid_response")
                    self._reasoning(part.get("text"), cumulative=True)
            return "", set()
        if kind != "message":
            if kind == "function_call":
                self.saw_tool_call = True
                call_id = str(item.get("call_id") or item.get("id") or f"call_{index}")
                fn_name = str(item.get("name") or "")
                fn_args = item.get("arguments")
                if isinstance(fn_args, str) and fn_args:
                    self._record_tool_call(index, call_id=call_id, name=fn_name, arguments_full=fn_args)
                else:
                    self._record_tool_call(index, call_id=call_id, name=fn_name)
                return "", set()
            if kind.endswith("_call") or kind in {
                    "function_call_output", "computer_call_output",
                    "local_shell_call_output", "shell_call_output", "mcp_list_tools",
                    "mcp_approval_request", "mcp_approval_response"}:
                self.saw_tool_call = True
                return "", set()
            raise ProviderError("Responses 返回了不支持的输出项目。",
                                code="invalid_response")
        if item.get("role") != "assistant":
            raise ProviderError("Responses 返回了错误的正文角色。",
                                code="invalid_response")
        status = item.get("status")
        if not isinstance(status, str) or status not in {"in_progress", "completed", "incomplete"}:
            raise ProviderError("Responses 正文项目缺少有效状态。",
                                code="invalid_response")
        if completed and status != "completed":
            raise ProviderError("Responses 声称完成，但正文项目尚未完成。",
                                code="invalid_response")
        content = item.get("content")
        if not isinstance(content, list) or len(content) > 1000:
            raise ProviderError("Responses 正文列表格式无效。",
                                code="invalid_response")
        texts = []
        keys = set()
        for content_index, part in enumerate(content):
            text = self._part(part, index, content_index, identifier, closed=closed)
            if part.get("type") == "output_text":
                keys.add((index, content_index))
            texts.append(text)
        return "".join(texts), keys

    def _snapshot(self, value: Any, *, terminal: bool,
                  expected_status: str | None = None, sse: bool = True) -> None:
        if not isinstance(value, dict):
            raise ProviderError("Responses 事件缺少回复对象。",
                                code="invalid_response")
        self._metadata(value, sse=sse)
        status = value.get("status")
        if not isinstance(status, str) or status not in {
                "completed", "incomplete", "failed", "in_progress", "queued", "cancelled"}:
            raise ProviderError("Responses 回复状态无效。",
                                code="invalid_response")
        if expected_status is not None and status != expected_status:
            raise ProviderError("Responses 结束事件与回复状态不一致。",
                                code="invalid_response")
        if value.get("error") is not None or status == "failed":
            self.response_status = "failed"
            raise ProviderError("Responses 提供方生成失败；不会自动重复发送。",
                                code="provider_stream_error")
        if not terminal:
            if status not in {"queued", "in_progress"}:
                raise ProviderError("Responses 中间事件包含错误的结束状态。",
                                    code="invalid_response")
            return
        output = value.get("output")
        if not isinstance(output, list) or len(output) > 1000:
            raise ProviderError("Responses 回复缺少有效输出列表。",
                                code="invalid_response")
        previous_keys = set(self.parts)
        previous_outputs = set(self.output_items)
        texts = []
        final_keys: set[tuple[int, int]] = set()
        for index, item in enumerate(output):
            text, keys = self._item(item, index, closed=True,
                                    completed=status == "completed")
            texts.append(text)
            final_keys.update(keys)
        if (previous_keys - final_keys or previous_outputs - set(range(len(output)))
                or "".join(texts) != self.raw_text):
            raise ProviderError("Responses 最终正文与流式正文不一致。",
                                code="invalid_response")
        details = value.get("incomplete_details")
        if status == "incomplete":
            if (not isinstance(details, dict) or not isinstance(details.get("reason"), str)
                    or details["reason"] not in {"max_output_tokens", "content_filter"}):
                raise ProviderError("Responses 截断原因无效。",
                                    code="invalid_response")
            self.incomplete_reason = details["reason"]
            self.finish_reason = (
                "length" if self.incomplete_reason == "max_output_tokens" else "content_filter")
        elif details is not None:
            raise ProviderError("Responses 回复状态与截断信息冲突。",
                                code="invalid_response")
        else:
            self.finish_reason = "tool_calls" if self.saw_tool_call else (
                "stop" if status == "completed" else None)
        self.response_status = status

    def payload(self, data: Any, *, sse: bool, event: str = "message",
                provider_id: str = "") -> None:
        self.events_observed += 1
        shape = {**_protocol_shape(data, self.secret), "event_sequence": self.events_observed}
        if len(self.protocol_events) == 128:
            del self.protocol_events[112]
        self.protocol_events.append(shape)
        if not isinstance(data, dict):
            raise ProviderError("Responses 回复必须为对象。",
                                code="invalid_response")
        if not sse:
            self._snapshot(data, terminal=True, sse=False)
            return
        kind = data.get("type")
        if not isinstance(kind, str) or event not in {"message", kind}:
            raise ProviderError("Responses 流式事件类型无效或冲突。",
                                code="invalid_response")
        sequence = data.get("sequence_number")
        if sequence is not None:
            if (not _token_count(sequence)
                    or (self.sequence is not None and sequence <= self.sequence)):
                raise ProviderError("Responses 流式事件序号无效。",
                                    code="invalid_response")
            self.sequence = sequence
        if data.get("usage") is not None:
            self.observe_usage(data["usage"])
        # Metadata normally lives inside response.* events, but do not accept
        # conflicting gateway model fields on the outer event either.
        if "model" in data:
            self._metadata({"model": data["model"]})
        if kind == "error" or data.get("error") is not None:
            raise ProviderError("Responses 提供方在生成途中返回错误。",
                                code="provider_stream_error")
        terminals = {
            "response.completed": "completed", "response.incomplete": "incomplete",
            "response.failed": "failed",
        }
        if kind in terminals:
            self._snapshot(data.get("response"), terminal=True,
                           expected_status=terminals[kind])
            self.saw_done = True
            return
        if kind in {"response.created", "response.in_progress", "response.queued"}:
            self._snapshot(data.get("response"), terminal=False)
            return
        if kind in {"response.output_text.delta", "response.output_text.done"}:
            done = kind.endswith(".done")
            self._text(data.get("output_index"), data.get("content_index"),
                       data.get("item_id"), data.get("text" if done else "delta"),
                       cumulative=done, closed=done)
            return
        if kind in {"response.content_part.added", "response.content_part.done"}:
            self._part(data.get("part"), self._index(data.get("output_index")),
                       self._index(data.get("content_index")),
                       self._identity(data.get("item_id")), closed=kind.endswith(".done"))
            return
        if kind in {"response.output_item.added", "response.output_item.done"}:
            self._item(data.get("item"), self._index(data.get("output_index")),
                       closed=kind.endswith(".done"))
            return
        if kind in {"response.refusal.delta", "response.refusal.done"}:
            self._index(data.get("output_index"))
            self._index(data.get("content_index"))
            self._item_identity(data["output_index"], data.get("item_id"), "message")
            if not isinstance(data.get("refusal" if kind.endswith(".done") else "delta"), str):
                raise ProviderError("Responses 拒绝分片格式无效。",
                                    code="invalid_response")
            self.refused = True
            return
        if kind in {"response.reasoning_text.delta", "response.reasoning_text.done",
                    "response.reasoning_summary_text.delta",
                    "response.reasoning_summary_text.done"}:
            self._item_identity(self._index(data.get("output_index")),
                                data.get("item_id"), "reasoning")
            self._index(data.get("summary_index" if "summary_text" in kind else "content_index"))
            self._reasoning(data.get("text" if kind.endswith(".done") else "delta"), cumulative=kind.endswith(".done"))
            return
        if kind in {"response.reasoning_summary_part.added",
                    "response.reasoning_summary_part.done"}:
            self._item_identity(self._index(data.get("output_index")),
                                data.get("item_id"), "reasoning")
            self._index(data.get("summary_index"))
            part = data.get("part")
            if not isinstance(part, dict) or part.get("type") != "summary_text":
                raise ProviderError("Responses 思考摘要部分格式无效。",
                                    code="invalid_response")
            self._reasoning(part.get("text"), cumulative=True)
            return
        if kind == "response.output_text.annotation.added":
            self._item_identity(self._index(data.get("output_index")),
                                data.get("item_id"), "message")
            self._index(data.get("content_index"))
            if not isinstance(data.get("annotation"), dict):
                raise ProviderError("Responses 正文注释格式无效。",
                                    code="invalid_response")
            return
        if kind in {"response.function_call_arguments.delta", "response.function_call_arguments.done"}:
            out_idx = self._index(data.get("output_index"))
            self._item_identity(out_idx, data.get("item_id"), "function_call")
            arg_val = data.get("arguments" if kind.endswith(".done") else "delta")
            if not isinstance(arg_val, str):
                raise ProviderError("Responses 工具调用参数格式无效。",
                                    code="invalid_response")
            if kind.endswith(".done"):
                self._record_tool_call(out_idx, arguments_full=arg_val)
            else:
                self._record_tool_call(out_idx, arguments_piece=arg_val)
            self.saw_tool_call = True
            return
        if kind.startswith("response.") and "_call." in kind:
            if "output_index" in data or "item_id" in data:
                self._item_identity(self._index(data.get("output_index")),
                                    data.get("item_id"), kind.split(".")[1])
            self.saw_tool_call = True
            return
        raise ProviderError("Responses 返回了不支持的流式事件。",
                            code="invalid_response")

    def result(self, *, sse: bool, state: str | None = None,
               finalize: bool = False) -> dict[str, Any]:
        if state is None:
            if sse and not self.saw_done:
                state = "unknown"
            elif self.response_status == "completed":
                state = "refused" if self.refused else (
                    "tool_call" if self.saw_tool_call else "complete")
            elif self.response_status == "incomplete":
                state = "filtered" if self.incomplete_reason == "content_filter" else "truncated"
            elif self.response_status == "cancelled":
                state = "canceled"
            else:
                state = "unknown"
        result = super().result(sse=sse, state=state, finalize=finalize)
        if state == "complete" and not result["text"].strip():
            raise ProviderError("Responses 模型没有返回正文。", code="empty_response")
        result["responses_status"] = self.response_status
        result["incomplete_reason"] = self.incomplete_reason
        return result


class _AnthropicAccumulator(_Accumulator):
    """Parse native Anthropic /v1/messages JSON and SSE streams safely."""

    api_protocol = "anthropic_messages"
    _STOP_MAP = MappingProxyType({
        "end_turn": "stop",
        "stop_sequence": "stop",
        "max_tokens": "length",
        "tool_use": "tool_calls",
        "refusal": "content_filter",
    })

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._input_tokens: int | None = None
        self._output_tokens: int | None = None

    def _observe_anthropic_usage(self, raw: Any) -> None:
        if not isinstance(raw, dict):
            return
        if "input_tokens" in raw and isinstance(raw["input_tokens"], int) and not isinstance(raw["input_tokens"], bool) and raw["input_tokens"] >= 0:
            self._input_tokens = raw["input_tokens"]
        if "output_tokens" in raw and isinstance(raw["output_tokens"], int) and not isinstance(raw["output_tokens"], bool) and raw["output_tokens"] >= 0:
            self._output_tokens = raw["output_tokens"]
        mapped: dict[str, int] = {}
        if self._input_tokens is not None:
            mapped["prompt_tokens"] = self._input_tokens
        if self._output_tokens is not None:
            mapped["completion_tokens"] = self._output_tokens
        if self._input_tokens is not None and self._output_tokens is not None:
            mapped["total_tokens"] = self._input_tokens + self._output_tokens
        if mapped:
            self.observe_usage(mapped)

    def _observe_stop_reason(self, reason: Any) -> None:
        if reason is None or reason == "":
            return
        if not isinstance(reason, str):
            raise ProviderError("Anthropic 返回了无效结束原因。", code="invalid_response")
        mapped = self._STOP_MAP.get(reason)
        if mapped is None:
            raise ProviderError("Anthropic 返回了未知结束原因。", code="invalid_response")
        if self.finish_reason and self.finish_reason != mapped:
            raise ProviderError("Anthropic 返回了冲突的结束原因。", code="invalid_response")
        if reason == "refusal":
            self.refused = True
        self.finish_reason = mapped

    def payload(self, data: Any, *, sse: bool, event: str = "message",
                provider_id: str = "") -> None:
        if not isinstance(data, dict):
            raise ProviderError("Anthropic 回复格式无效。", code="invalid_response")
        self.events_observed += 1
        if len(self.protocol_events) < 20:
            self.protocol_events.append({
                "event": _redact(event, self.secret)[:80],
                "shape": _protocol_shape(data, self.secret),
            })
        if not sse:
            if data.get("type") == "error":
                raise ProviderError("Anthropic 服务返回错误响应。", code="provider_http_error")
            model = _returned_model(data, requested_model=self.requested_model, sse=False)
            if model is not None:
                self._observe_model_name(model, sse=False)
            if isinstance(data.get("id"), str) and data["id"]:
                self.provider_id = _redact(data["id"], self.secret)[:512]
            self._observe_anthropic_usage(data.get("usage"))
            self._observe_stop_reason(data.get("stop_reason"))
            blocks = data.get("content")
            if not isinstance(blocks, list):
                raise ProviderError("Anthropic 回复缺少 content 列表。", code="invalid_response")
            for pos, block in enumerate(blocks):
                if not isinstance(block, dict):
                    continue
                if "model" in block:
                    b_model = _returned_model(block, requested_model=self.requested_model, sse=False)
                    if b_model is not None:
                        self._observe_model_name(b_model, sse=False)
                btype = block.get("type")
                if btype == "text" and isinstance(block.get("text"), str):
                    self.feed(block["text"], event=event, provider_id=provider_id or self.provider_id)
                elif btype == "tool_use":
                    tc_id = str(block.get("id") or f"toolu_{pos}")
                    tc_name = str(block.get("name") or "")
                    tc_input = block.get("input")
                    args_str = json.dumps(tc_input, ensure_ascii=False) if isinstance(tc_input, dict) else "{}"
                    self._record_tool_call(pos, call_id=tc_id, name=tc_name, arguments_full=args_str)
                elif btype in {"thinking", "redacted_thinking"}:
                    self.reasoning_field_events += 1
                    thinking_val = block.get("thinking")
                    if isinstance(thinking_val, str):
                        self.reasoning_characters += len(thinking_val)
                        self.reasoning_nonempty_events += bool(thinking_val.strip())
                        self._emit_thinking(thinking_val, mode="streaming", cumulative=True)
            return

        kind = data.get("type") or event
        if kind == "error":
            raise ProviderError("Anthropic 流式回复返回错误事件。", code="provider_stream_error")
        for candidate in (data, data.get("message"), data.get("content_block"), data.get("delta")):
            if isinstance(candidate, dict) and "model" in candidate:
                cand_model = _returned_model(candidate, requested_model=self.requested_model, sse=True)
                if cand_model is not None:
                    self._observe_model_name(cand_model, sse=True)
        if kind == "message_start":
            msg = data.get("message")
            if isinstance(msg, dict):
                if isinstance(msg.get("id"), str) and msg["id"]:
                    identifier = _redact(msg["id"], self.secret)
                    if len(identifier) > 512 or (self.provider_id and self.provider_id != identifier):
                        raise ProviderError("Anthropic 流式回复的回答编号无效或发生改变。", code="invalid_response")
                    self.provider_id = identifier
                self._observe_anthropic_usage(msg.get("usage"))
            return
        if kind == "content_block_start":
            block = data.get("content_block")
            if isinstance(block, dict):
                btype = block.get("type")
                if btype == "text" and isinstance(block.get("text"), str) and block["text"]:
                    self.feed(block["text"], event=kind, provider_id=provider_id or self.provider_id)
                elif btype == "tool_use":
                    blk_idx = data.get("index")
                    if isinstance(blk_idx, bool) or not isinstance(blk_idx, int) or blk_idx < 0:
                        blk_idx = len(self._tool_calls_order)
                    tc_id = str(block.get("id") or f"toolu_{blk_idx}")
                    tc_name = str(block.get("name") or "")
                    tc_input = block.get("input")
                    if isinstance(tc_input, dict) and tc_input:
                        self._record_tool_call(
                            blk_idx, call_id=tc_id, name=tc_name,
                            arguments_full=json.dumps(tc_input, ensure_ascii=False),
                        )
                    else:
                        self._record_tool_call(blk_idx, call_id=tc_id, name=tc_name)
                elif btype in {"thinking", "redacted_thinking"}:
                    self.reasoning_field_events += 1
            return
        if kind == "content_block_delta":
            delta = data.get("delta")
            if isinstance(delta, dict):
                dtype = delta.get("type")
                if dtype == "text_delta" and isinstance(delta.get("text"), str) and delta["text"]:
                    self.feed(delta["text"], event=kind, provider_id=provider_id or self.provider_id)
                elif dtype == "input_json_delta":
                    blk_idx = data.get("index")
                    if isinstance(blk_idx, bool) or not isinstance(blk_idx, int) or blk_idx < 0:
                        blk_idx = self._tool_calls_order[-1] if self._tool_calls_order else 0
                    piece = delta.get("partial_json")
                    if isinstance(piece, str) and piece:
                        self._record_tool_call(blk_idx, arguments_piece=piece)
                elif dtype == "thinking_delta":
                    self.reasoning_field_events += 1
                    piece = delta.get("thinking")
                    if isinstance(piece, str):
                        self.reasoning_characters += len(piece)
                        self.reasoning_nonempty_events += bool(piece.strip())
                        self._emit_thinking(piece, mode="streaming", cumulative=False)
            return
        if kind == "message_delta":
            delta = data.get("delta")
            if isinstance(delta, dict):
                self._observe_stop_reason(delta.get("stop_reason"))
            self._observe_anthropic_usage(data.get("usage"))
            return
        if kind == "message_stop":
            self.saw_done = True
            return


def _accumulator_class(protocol: str) -> type[_Accumulator]:
    if protocol == "responses":
        return _ResponsesAccumulator
    if protocol == "anthropic_messages":
        return _AnthropicAccumulator
    return _Accumulator


def _read_sse(response: Any, accumulator: _Accumulator,
              account: Callable[[bytes], None], assert_running: Callable[[], None]) -> None:
    data_lines: list[str] = []
    event_name = "message"
    event_id = ""

    def dispatch() -> None:
        nonlocal data_lines, event_name, event_id
        if not data_lines:
            event_name, event_id = "message", ""
            return
        raw_event = "\n".join(data_lines)
        saved_name, saved_id = event_name, event_id
        data_lines, event_name, event_id = [], "message", ""
        if raw_event.strip() == "[DONE]":
            if accumulator.api_protocol == "responses":
                raise ProviderError("Responses 缺少原生结束事件，不能把 [DONE] 当作生成完成。",
                                    code="invalid_response")
            if accumulator.api_protocol == "anthropic_messages":
                raise ProviderError("Anthropic 缺少 message_stop 结束事件。", code="invalid_response")
            accumulator.saw_done = True
            return
        accumulator.payload(_load_json(raw_event), sse=True,
                            event=saved_name, provider_id=saved_id)

    while not accumulator.saw_done:
        assert_running()
        raw_line = response.readline(MAX_LINE_BYTES + 1)
        if not raw_line:
            break
        account(raw_line)
        if len(raw_line) > MAX_LINE_BYTES:
            raise ProviderError("模型回复单个分片过长。", code="response_too_large")
        try:
            line = raw_line.decode("utf-8").rstrip("\r\n")
        except UnicodeDecodeError:
            raise ProviderError("模型分片不是有效 UTF-8 文字。", code="invalid_response") from None
        if not line:
            dispatch()
            continue
        if line.startswith(":"):
            continue
        field, separator, value = line.partition(":")
        if not separator:
            value = ""
        if value.startswith(" "):
            value = value[1:]
        if field == "data":
            data_lines.append(value)
        elif field == "event":
            event_name = value or "message"
        elif field == "id" and "\x00" not in value:
            event_id = value


def normalize_json_completion(data: Any, task: str = "continue",
                              response_format: str = "text",
                              schema: Mapping[str, Any] | None = None, *,
                              api_protocol: str = "chat_completions",
                              requested_model: str = "") -> dict[str, Any]:
    protocol = _api_protocol({"api_protocol": api_protocol})
    accumulator_type = _accumulator_class(protocol)
    accumulator = accumulator_type(
        task, response_format, "", None, schema, requested_model=requested_model
    )
    accumulator.payload(data, sse=False)
    return accumulator.result(sse=False, finalize=True)


def parse_sse_completion(response: Any, task: str = "continue",
                         response_format: str = "text", max_bytes: int = MAX_RESPONSE_BYTES,
                         schema: Mapping[str, Any] | None = None, *,
                         api_protocol: str = "chat_completions",
                         requested_model: str = "") -> dict[str, Any]:
    """Compatibility parser for already-opened streams and offline fixtures."""
    protocol = _api_protocol({"api_protocol": api_protocol})
    accumulator_type = _accumulator_class(protocol)
    accumulator = accumulator_type(
        task, response_format, "", None, schema, requested_model=requested_model
    )
    total = 0

    def account(raw: bytes) -> None:
        nonlocal total
        total += len(raw)
        if total > max_bytes:
            raise ProviderError("模型回复超过大小上限。", code="response_too_large")

    _read_sse(response, accumulator, account, lambda: None)
    return accumulator.result(sse=True, finalize=True)


def _abort_connection(connection: http.client.HTTPConnection,
                      response: http.client.HTTPResponse | None) -> None:
    sock = connection.sock
    if sock is None and response is not None:
        sock = getattr(getattr(getattr(response, "fp", None), "raw", None), "_sock", None)
    if sock is not None:
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
    try:
        connection.close()
    except OSError:
        pass


def call_chat_completion(
    config: Mapping[str, Any], messages: list[dict[str, Any]], *,
    task: str = "continue", response_format: str = "text", max_tokens: int = 3000,
    stream: bool = False, parameters: Mapping[str, Any] | None = None,
    on_chunk: ChunkCallback | None = None, cancel_event: threading.Event | None = None,
    on_dispatch: DispatchCallback | None = None,
    can_dispatch: Callable[[], bool] | None = None,
    request_id: str | None = None, schema: Mapping[str, Any] | None = None,
    tools: list[dict[str, Any]] | None = None, tool_choice: Any = None,
    _clamped_retry: bool = False, _trace_session: Any = None,
) -> dict[str, Any]:
    """Send once, emit safe chunks immediately, and close on cancel/deadline.

    Cancellation closes the client transport. It cannot guarantee that a remote
    provider has stopped its internal generation or its billing. No redirect is
    followed, preventing the Authorization header from reaching another host.
    """
    prepared = prepare_chat_request(config, messages, task=task,
                                    response_format=response_format, max_tokens=max_tokens,
                                    stream=stream, parameters=parameters, request_id=request_id,
                                    tools=tools, tool_choice=tool_choice)
    cancel = cancel_event or threading.Event()
    if cancel.is_set():
        raise ProviderCanceled()
    connect_timeout = _finite_number(config.get("connect_timeout", 10), "连接超时", 0.1, 90)
    idle_timeout = _finite_number(config.get("idle_timeout", 90), "等待分片超时", 0.1, 300)
    total_timeout = _finite_number(config.get("total_timeout", 300), "总超时", 0.1, 900)
    response_limit = config.get("max_response_bytes", MAX_RESPONSE_BYTES)
    if isinstance(response_limit, bool) or not isinstance(response_limit, int) or not 1 <= response_limit <= 10_000_000:
        raise ProviderError("模型回复大小上限无效。", code="invalid_configuration")
    secret = config.get("api_key", "")
    effective = prepared["payload"]
    thinking_disabled = (effective.get("thinking") == {"type": "disabled"}
                         or effective.get("reasoning_effort") == "none"
                         or effective.get("reasoning", {}).get("effort") == "none")
    from . import moyu_trace
    trace_session = _trace_session if _trace_session is not None else moyu_trace.begin_provider_trace(
        task=task,
        model=str(effective.get("model") or config.get("model") or ""),
        api_protocol=prepared["api_protocol"],
        messages=messages,
        secret=secret,
        thinking_disabled=thinking_disabled,
    )
    accumulator_type = _accumulator_class(prepared["api_protocol"])
    accumulator = accumulator_type(
        task, response_format, secret, on_chunk, schema,
        thinking_disabled=thinking_disabled, trace_session=trace_session,
        requested_model=str(effective.get("model") or config.get("model") or ""),
    )
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream" if stream else "application/json",
               "User-Agent": prepared["user_agent"], "X-Client-Request-Id": prepared["request_audit"]["request_id"]}
    if prepared["api_protocol"] == "anthropic_messages":
        headers["anthropic-version"] = "2023-06-01"
        if secret:
            headers["x-api-key"] = secret
    elif secret:
        headers["Authorization"] = "Bearer " + secret
    if prepared["endpoint"].startswith("https:"):
        connection: http.client.HTTPConnection = http.client.HTTPSConnection(
            prepared["host"], prepared["port"], timeout=connect_timeout, context=ssl.create_default_context())
    else:
        connection = http.client.HTTPConnection(prepared["host"], prepared["port"], timeout=connect_timeout)
    started = time.monotonic()
    state: dict[str, Any] = {"abort": None, "response": None, "last_activity": started,
                             "dispatched": False, "response_bytes": 0}
    finished = threading.Event()
    native_sse = False

    def watchdog() -> None:
        while not finished.wait(0.025):
            clock = time.monotonic()
            reason = "canceled" if cancel.is_set() else (
                "timeout" if clock - started >= total_timeout or (
                    native_sse and clock - state["last_activity"] >= idle_timeout) else None)
            if reason:
                state["abort"] = reason
                _abort_connection(connection, state["response"])
                return

    monitor = threading.Thread(target=watchdog, daemon=True, name="moyu-provider-watchdog")
    monitor.start()
    response: http.client.HTTPResponse | None = None

    def assert_running() -> None:
        if cancel.is_set() or state["abort"] == "canceled":
            raise ProviderCanceled(partial_result=accumulator.result(sse=native_sse, state="canceled"),
                                   request_dispatched=state["dispatched"])
        if state["abort"] == "timeout" or time.monotonic() - started >= total_timeout:
            raise ProviderError("模型回复超过等待时间；不会自动重复发送。",
                                code="timeout", status="unknown" if state["dispatched"] else "failed",
                                partial_result=accumulator.result(sse=native_sse, state="unknown"),
                                request_dispatched=state["dispatched"])

    def account(raw: bytes) -> None:
        state["response_bytes"] += len(raw)
        state["last_activity"] = time.monotonic()
        if state["response_bytes"] > response_limit:
            raise ProviderError("模型回复超过大小上限，连接已停止。", code="response_too_large")
        assert_running()

    def retain_failure(exc: ProviderError) -> ProviderError:
        exc.request_dispatched = state["dispatched"]
        if not exc.partial_result:
            exc.partial_result = accumulator.result(
                sse=native_sse, state="canceled" if isinstance(exc, ProviderCanceled) else "unknown")
        accounting = usage_accounting(
            exc.partial_result.get("usage"), exc.partial_result.get("usage_accounting"))
        exc.partial_result["usage_accounting"] = accounting
        exc.partial_result["usage_state"] = accounting["state"]
        exc.billing_state = ("usage_reported" if accounting["state"] == "reported"
                             else "unknown") if state["dispatched"] else "not_dispatched"
        prepared["request_audit"]["dispatched"] = state["dispatched"]
        if not state["dispatched"] and prepared["request_audit"].get("dispatch_state") == "dispatch_intent_recorded":
            prepared["request_audit"]["dispatch_state"] = "not_dispatched_after_intent"
        prepared["request_audit"]["response_bytes"] = state["response_bytes"]
        exc.partial_result.update({
            "request_audit": prepared["request_audit"],
            "requested_model": _redact(prepared["payload"]["model"], secret),
            "billing_state": exc.billing_state,
            "latency_ms": round((time.monotonic() - started) * 1000),
        })
        if trace_session is not None:
            try:
                trace_session.finish(
                    "canceled" if isinstance(exc, ProviderCanceled) else "error",
                    returned_model=str(exc.partial_result.get("returned_model") or ""),
                    usage=exc.partial_result.get("usage"),
                    error=str(exc),
                    elapsed_ms=exc.partial_result.get("latency_ms"),
                )
            except Exception:
                pass
        return exc

    def check_dispatch() -> None:
        if can_dispatch is not None and not can_dispatch():
            raise ProviderDispatchStopped()

    retry_clamped_tokens: int | None = None
    try:
        check_dispatch()
        connection.connect()
        assert_running()
        check_dispatch()
        if connection.sock:
            connection.sock.settimeout(max(0.1, total_timeout - (time.monotonic() - started)))
        if on_dispatch:
            dispatch_audit = {**prepared["request_audit"], "dispatched": True,
                              "dispatch_state": "dispatch_intent_recorded"}
            try:
                on_dispatch(dispatch_audit)
            except ProviderError:
                raise
            except Exception:
                raise ProviderError("无法保存发送前账本，模型请求未发送。",
                                    code="dispatch_audit_failed") from None
            prepared["request_audit"].update(dispatch_audit)
        assert_running()
        # The ledger write may have waited on another transaction. Check once
        # more here, never while reading a request that has already left.
        check_dispatch()
        # Mark before send: a failed write may have delivered a billable prefix.
        state["dispatched"] = True
        prepared["request_audit"]["dispatched"] = True
        connection.request("POST", prepared["path"], body=prepared["body"], headers=headers)
        response = connection.getresponse()
        state["response"] = response
        state["last_activity"] = time.monotonic()
        assert_running()
        header_id = response.getheader("x-request-id", "")
        prepared["request_audit"]["provider_request_id"] = _redact(header_id, secret)[:512]
        prepared["request_audit"]["http_status"] = response.status
        if response.status != 200:
            clamped_hint: int | None = None
            error_detail = ""
            if response.status in {400, 422}:
                detail = _read_http_error_detail(response, secret)
                error_detail = detail or ""
                if response.status == 400 and detail:
                    clamped = _parse_max_tokens_ceiling(detail, max_tokens)
                    if clamped is not None:
                        clamped_hint = clamped
                        _record_learned_output_ceiling(
                            str(config.get("base_url") or ""), prepared["payload"]["model"], clamped
                        )
                        if not _clamped_retry and task not in {"probe", "assistant_chat"}:
                            retry_clamped_tokens = clamped
            if retry_clamped_tokens is None:
                message = (
                    f"模型服务返回 HTTP 400（max_tokens 超出该接口有效范围，最高允许 {clamped_hint}）。"
                    if clamped_hint is not None else f"模型服务返回 HTTP {response.status}。"
                )
                raise ProviderError(
                    message, code="provider_http_error", http_status=response.status,
                    provider_detail=error_detail,
                )
        if retry_clamped_tokens is None:
            content_type = (response.getheader("Content-Type", "").partition(";")[0]).strip().lower()
            native_sse = content_type == "text/event-stream"
            if native_sse:
                if connection.sock:
                    connection.sock.settimeout(idle_timeout)
                _read_sse(response, accumulator, account, assert_running)
            else:
                if content_type not in {"application/json", ""}:
                    raise ProviderError("模型服务返回了不支持的内容类型。", code="invalid_response")
                pieces: list[bytes] = []
                while True:
                    assert_running()
                    raw = response.read1(min(65_536, response_limit - state["response_bytes"] + 1))
                    if not raw:
                        _require_complete_body(response)
                        break
                    account(raw)
                    pieces.append(raw)
                accumulator.payload(_load_json(b"".join(pieces)), sse=False,
                                    event="json-fallback" if stream else "json")
            assert_running()
            result = accumulator.result(sse=native_sse, finalize=True)
            if not result["text"].strip() and not result.get("tool_calls") and result["completion_state"] == "complete":
                raise ProviderError("模型没有返回正文。", code="empty_response")
            if stream and not native_sse:
                result["stream_transport"] = "provider_json_fallback"
            prepared["request_audit"]["response_bytes"] = state["response_bytes"]
            result["request_audit"] = prepared["request_audit"]
            result["requested_model"] = _redact(prepared["payload"]["model"], secret)
            result["billing_state"] = "usage_reported" if result["usage_state"] == "reported" else "unknown"
            result["latency_ms"] = round((time.monotonic() - started) * 1000)
            if trace_session is not None:
                try:
                    trace_session.finish(
                        "success",
                        returned_model=str(result.get("returned_model") or result.get("model") or ""),
                        usage=result.get("usage"),
                        elapsed_ms=result.get("latency_ms"),
                    )
                except Exception:
                    pass
            return result
    except ProviderError as exc:
        if not isinstance(exc, ProviderCanceled) and (cancel.is_set() or state["abort"] == "canceled"):
            exc = ProviderCanceled(partial_result=accumulator.result(sse=native_sse, state="canceled"),
                                   request_dispatched=state["dispatched"])
        raise retain_failure(exc) from None
    except KeyboardInterrupt as exc:
        retained = retain_failure(ProviderError(
            "人工中断，外部执行及费用需核实，禁止自动重发。",
            code="interrupted", status="unknown",
            partial_result=accumulator.result(sse=native_sse, state="unknown"),
            request_dispatched=state["dispatched"]))
        raise ProviderInterrupted(exc, retained.partial_result) from exc
    except (OSError, http.client.HTTPException):
        try:
            assert_running()
        except ProviderError as exc:
            raise retain_failure(exc) from None
        raise retain_failure(ProviderError(
            "模型连接中断；不会自动重复可能已计费的请求。",
            code="connection_interrupted",
            status="unknown" if state["dispatched"] else "failed",
            partial_result=accumulator.result(sse=native_sse, state="unknown"),
            request_dispatched=state["dispatched"],
        )) from None
    finally:
        finished.set()
        _abort_connection(connection, response)
        if response is not None:
            response.close()
        monitor.join(timeout=1)

    # Never combine the rejected body with the successful response id. Preserve
    # both attempts without duplicating the prompt. The caller owns the frozen
    # first body used to check explicit retries.
    first = prepared["request_audit"]

    def retain_attempts(target: dict[str, Any]) -> None:
        actual = target.setdefault("request_audit", dict(first))
        actual["provider_clamped_max_tokens"] = retry_clamped_tokens
        actual["attempts"] = [
            {k: item[k] for k in ("request_id", "request_sha256", "request_bytes", "effective_parameters",
                                   "dispatched", "http_status", "provider_request_id", "response_bytes") if k in item}
            for item in ([first, actual] if actual.get("request_id") != first["request_id"] else [first])
        ]

    try:
        retried = call_chat_completion(
            config, messages, task=task, response_format=response_format,
            max_tokens=retry_clamped_tokens, stream=stream, parameters=parameters,
            on_chunk=on_chunk, cancel_event=cancel_event, on_dispatch=on_dispatch,
            can_dispatch=can_dispatch, request_id=None, schema=schema, tools=tools, tool_choice=tool_choice,
            _clamped_retry=True, _trace_session=trace_session,
        )
    except ProviderInterrupted as exc:
        retain_attempts(exc.partial_result)
        if exc.partial_result.get("billing_state") == "not_dispatched":
            exc.partial_result["billing_state"] = "unknown"
        raise
    except ProviderError as exc:
        retain_attempts(exc.partial_result)
        if not exc.request_dispatched:
            # The second attempt did not leave this machine. The first one did.
            exc.request_dispatched = True
            exc.billing_state = "unknown"
            exc.partial_result["billing_state"] = "unknown"
        raise
    retain_attempts(retried)
    return retried
