"""墨屿创作台公共逻辑、请求入口及服务安装。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import contextlib
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import math
import os
import queue
import re
import select
import socket
import sqlite3
import sys
import threading
import time
import uuid
import zipfile
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any
from urllib.parse import ParseResult, parse_qs, urlparse
from xml.sax.saxutils import escape as xml_escape

from . import moyu_book_edits, moyu_trace, moyu_quota, moyu_studio_memory
from .moyu_provider import ProviderError
from .moyu_publication import display_body


class _BrowserStreamStop(threading.Event):
    """Listen for a closed local browser stream even if the second POST never arrived."""

    def __init__(self, connection: socket.socket) -> None:
        super().__init__()
        self._connection = connection

    def is_set(self) -> bool:
        if super().is_set():
            return True
        # The handler has already read the body. Never consume a byte, wait for
        # input, or equate an idle connection with a disconnect.
        conn = self._connection
        try:
            if select.select([conn], [], [], 0)[0] and conn.recv(1, socket.MSG_PEEK) == b"":
                self.set()
        except (ConnectionResetError, ConnectionAbortedError):
            self.set()
        except (OSError, ValueError):
            if conn.fileno() < 0:
                self.set()
        return super().is_set()


_INITIALIZED_DBS: set[str] = set()
_INIT_DB_LOCK = threading.Lock()
_KNOWN_LOCAL_AI_PORTS = frozenset({11434, 1234, 8000, 8080, 3000, 3001, 5000, 7860, 8888})


_XML_INVALID_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
_SAFE_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')
_TAG_SPLIT_RE = re.compile(r"[,，、]+")
VALID_COVER_THEMES: tuple[str, ...] = ("ink", "amber", "jade", "crimson", "violet", "slate")

_EDITORIAL_AI_CLICHES: tuple[tuple[str, str], ...] = (
    ("瞳孔骤缩", "改用倒吸凉气、指节扣死器物或下意识后撤半步等具体生理动作"),
    ("嘴角勾起一抹", "直接写冷笑声、抬眼逼视或压低嗓音的反问，去掉油腻表情包"),
    ("不易察觉的弧度", "用具体微动作或台词停顿代替“不易察觉的弧度”"),
    ("空气仿佛凝固", "改写环境声响突然消失、烛火一顿或旁人呼吸发紧等五感压迫"),
    ("眼底闪过一丝", "改为目光猛地钉在某物上、喉结滚动或话锋骤转"),
    ("修长的手指", "如无剧情必要删去刻板外貌形容，聚焦手指此刻正在做的动作"),
    ("宛如一潭死水", "用具体的冷硬眼神、沉默几秒后抛出的冷话代替陈旧比喻"),
    ("心中五味杂陈", "禁止抽象情绪总结，用矛盾动作或吞回半截话呈现内心撕扯"),
    ("百感交集", "禁止抽象概括情绪，拆解为具体触感、记忆闪回或失手动作"),
    ("不知道过了多久", "改为具体时间锚点（如水漏滴了三声、烟灰积到半寸）"),
    ("总而言之", "小说正文严禁论文式过渡词，直接切入下一幕行动"),
    ("综上所述", "小说正文严禁总结报告腔，删除并用事件结果推动"),
    ("未来的路还很长", "严禁尾段鸡汤升华，章末必须停在具体危机、悬念或倒计时上"),
    ("新的征程", "严禁空泛口号收尾，改为下一章必须立刻面对的难题或异变"),
    ("命运的齿轮", "删除网红套话，用具体的蝴蝶效应事件替代"),
    ("令人不寒而栗", "不要直接宣布“恐怖”，写寒毛竖起、冷汗顺着脊梁滑落等体感"),
    ("仿佛在诉说", "删去虚浮拟人修辞，回到扎实具体的场景画面"),
)

_EDITORIAL_META_POLLUTION_RE = re.compile(
    r"(?:<\s*(?:think|analysis|reasoning)\s*>|^\s*(?:#{1,6}\s*)?(?:思考过程|推理过程|创作思路|写作计划|分析|构思正文)\s*[:：]?)",
    re.IGNORECASE | re.MULTILINE,
)
_EDITORIAL_QUOTE_RE = re.compile(r"“([^”]{1,600})”|「([^」]{1,600})」|『([^』]{1,600})』|\"([^\"\n]{2,600})\"")
_EDITORIAL_SENTENCE_SPLIT_RE = re.compile(r"[。！？!?…\n]+")
_EDITORIAL_WEATHER_OPEN_RE = re.compile(
    r"^(?:清晨|早晨|傍晚|夜幕|阳光|微风|细雨|天空|乌云|月亮|暮色|初春|深秋|寒冬|这一天|转眼间|时光荏苒|岁月如梭).{0,26}(?:洒在|降临|拂过|飘落|笼罩|挂在|过去|流逝)"
)
_EDITORIAL_OPEN_ACTION_RE = re.compile(
    r"[“「『？！!?]|砰|哐|咔嚓|轰|叮|滴答|血|刀|剑|枪|火|警报|撞|踹|抓|按住|推开|逼近|厉声|死|杀|逃|抢|砸|震|裂|响"
)
_EDITORIAL_CONFLICT_TOKENS: tuple[str, ...] = (
    "却", "突然", "猛地", "骤然", "质问", "逼近", "拦住", "反手", "打断", "撕破",
    "背叛", "陷阱", "底牌", "代价", "威胁", "赌", "抢", "杀", "死", "血", "痛", "惊",
    "撞", "砸", "踹", "逃", "追", "藏", "破绽", "证据", "交易", "筹码", "拒绝", "挑衅",
    "算计", "反转", "失控", "警报", "危机", "崩塌", "逼问", "对峙", "压迫", "狠", "怒",
    "冷声", "喝道", "扣住", "抵住", "刺", "劈", "躲", "挡", "轰", "炸", "碎",
    "压下", "截住", "退让", "试探", "翻脸", "拆穿", "借口", "盘算", "暗中", "盯死", "沉声",
)
_EDITORIAL_SENSORY_TOKENS: tuple[str, ...] = (
    "血腥", "铁锈", "潮湿", "冰凉", "滚烫", "刺眼", "昏暗", "苍白", "猩红", "漆黑",
    "喘息", "咳嗽", "嘶哑", "低沉", "闷响", "咔嚓", "滴答", "呼啸", "颤抖", "发麻",
    "青筋", "冷汗", "指节", "掌心", "肩头", "衣领", "靴底", "铜", "铁", "木", "石", "瓷", "纸",
    "烟味", "焦味", "咸腥", "泥水", "碎玻璃", "灰尘", "阴影", "火光", "月光", "寒风",
    "攥紧", "按住", "扯住", "推开", "甩开", "俯身", "侧身", "眯眼", "皱眉", "咬牙",
    "算盘", "茶", "酒", "雨", "雪", "风", "灯", "门", "窗", "步", "袖", "腕",
    "砂", "油", "磨", "裂", "磕", "烫", "涩", "腥", "麻", "颤", "沙沙", "吱呀",
)
_EDITORIAL_ABSTRACT_EMOTION_RE = re.compile(
    r"(?:他|她|我)(?:非常|十分|极为|感到|觉得|心里|心中)(?:愤怒|开心|难过|伤心|紧张|害怕|震惊|感动|绝望|兴奋|无奈|愧疚)"
)
_EDITORIAL_FLAT_ENDING_RE = re.compile(
    r"(?:告一段落|各自(?:回去|散去|休息|安睡)|洗漱睡下|进入了梦乡|充满了希望|期待着明天|一切都(?:结束|恢复了平静)|未来的路还很长|新的(?:一天|开始|征程)|带着微笑(?:离开|睡去))"
)
_EDITORIAL_HOOK_ENDING_RE = re.compile(
    r"[？！?!…]$|(?:就在这时|忽然|突然|下一秒|门外|身后|屏幕|电话|纸条|声音|脚步声|警报|黑影|倒计时|字迹|血迹|不对|等等|是谁|完了|死了|来了|打开|亮起|响起|低声道|沉声道|转身|沉默|停步)"
)
_EDITORIAL_OMNISCIENT_HOP_RE = re.compile(
    r"(?:他|男[人子])(?:心想|暗想|心中暗道|不禁想)[^。\n]{0,45}[。，；][^。\n]{0,20}(?:她|女[人子])(?:也|却)?(?:心想|暗想|心中暗道|暗暗觉得)"
)
_EDITORIAL_SPEECH_ANCHOR_RE = re.compile(
    r"(?:按住|攥紧|抬眼|侧头|压低|敲了敲|推开|眯起|顿了顿|扫了|盯着|甩|抓|俯身|起身|退后|转身|点头|搁下|撩起|指尖|眉头|嗓音|步子|脚步|目光|沉声|摆手)"
)
_EDITORIAL_PLANNING_TASKS = frozenset({"scene", "outline", "brainstorm", "summary", "check"})
_EDITORIAL_OBJECTIVE_FAIL_KEYS = frozenset({
    "pov", "scope_runaway", "selection_scope", "consistency_ledger", "consistency", "meta_pollution", "pacing_format",
})


def _strip_quotes(text: str) -> str:
    return _EDITORIAL_QUOTE_RE.sub(" ", text)


def _has_unclosed_chinese_quotes(text: str) -> bool:
    """按中文连续多段同一人说话排版规范校验成对引号，避免前段只开不闭、末段闭合的正规对话被误报。"""
    paras = [p.strip().lstrip("\u3000") for p in str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n") if p.strip()]
    for oq, cq in (("“", "”"), ("「", "」")):
        depth = 0
        prev_continued = False
        for p in paras:
            idx_start = 0
            # 前段收尾仍处于未闭合说话中，且本段以续引前引号开头：不叠加嵌套深度
            if depth > 0 and prev_continued and p.startswith(oq):
                idx_start = 1
            saw_quote = idx_start > 0
            for ch in p[idx_start:]:
                if ch == oq:
                    depth += 1
                    saw_quote = True
                elif ch == cq:
                    if depth <= 0:
                        return True
                    depth -= 1
                    saw_quote = True
            prev_continued = bool(depth > 0 and saw_quote)
        if depth != 0:
            return True
    return False


def _extract_anchor_keywords(raw: str, limit: int = 8) -> list[str]:
    stop = {
        "本章", "章节", "主角", "剧情", "推进", "完成", "内容", "故事", "继续", "展开",
        "需要", "应该", "进行", "一个", "我们", "他们", "自己", "因为", "所以", "如果",
        "通过", "以及", "还是", "没有", "已经", "开始", "之后", "之前", "核心", "目标",
    }
    words = re.findall(r"[\u4e00-\u9fff]{2,6}", str(raw or ""))
    out: list[str] = []
    seen: set[str] = set()
    for word in words:
        if word in stop or word in seen:
            continue
        seen.add(word)
        out.append(word)
        if len(out) >= limit:
            break
    return out


def _grade_for_score(total: int) -> tuple[str, str]:
    if total >= 90:
        return "S", "主流精品稿"
    if total >= 80:
        return "A", "达标连载稿"
    if total >= 70:
        return "B", "待精修过稿"
    if total >= 60:
        return "C", "偏弱需重修"
    return "D", "退稿重修级"


def _dim_status(score: int, max_score: int) -> str:
    ratio = (score / max_score) if max_score > 0 else 0.0
    if ratio >= 0.8:
        return "pass"
    if ratio >= 0.65:
        return "warn"
    return "fail"


def _build_executive_editor_verdict(
    *,
    total_score: int,
    grade: str,
    pass_line: int,
    je_fail_count: int,
    recommend_rewrite: bool,
    dimensions: Sequence[Mapping[str, Any]],
    combined_checklist: Sequence[Mapping[str, Any]],
    is_selection_polish: bool,
    source_chars: int | None,
    net_chars: int,
    ai_eic: Mapping[str, Any] | None = None,
    model_used: str = "",
) -> dict[str, Any]:
    """总编终审裁决：统筹编辑+主编意见、消解冲突、锁定篇幅红线并开具《总编退稿返修施工单》。"""
    verdict = "reject_rewrite" if recommend_rewrite else "approve"
    verdict_label = "退回重修" if recommend_rewrite else "准予签发"

    if is_selection_polish and isinstance(source_chars, int) and source_chars > 0:
        low_b = max(30, int(round(source_chars * 0.78)))
        high_b = max(source_chars + 70, int(round(source_chars * 1.45)))
        word_budget_rule = (
            f"局部选区精修纪律：原选区 {source_chars} 字，返修稿严格保持在约 {low_b}–{high_b} 字，"
            "只准打磨原选区句子与动作张力，严禁往后续写新剧情或私自编造设定。"
        )
    elif is_selection_polish:
        word_budget_rule = "局部润色纪律：紧扣原选区篇幅与节拍，严禁擅自扩写成整章或私编设定。"
    else:
        word_budget_rule = "正文章节纪律：紧扣本章大纲目标与既有世界观设定，严禁注水拖沓或私自篡改核心规则。"

    keep_strengths: list[str] = []
    if isinstance(ai_eic, Mapping) and isinstance(ai_eic.get("keep_strengths"), list):
        for item in ai_eic["keep_strengths"][:4]:
            s = str(item or "").strip()
            if s:
                keep_strengths.append(s[:120])
    if not keep_strengths:
        strong_dims = sorted(
            [d for d in dimensions if isinstance(d, Mapping)],
            key=lambda d: float(d.get("score", 0)) / max(1.0, float(d.get("max_score", 1))),
            reverse=True,
        )
        for d in strong_dims[:2]:
            if d.get("status") == "pass" or float(d.get("score", 0)) / max(1.0, float(d.get("max_score", 1))) >= 0.75:
                keep_strengths.append(f"保留「{d.get('label', '')}」（{d.get('score')}/{d.get('max_score')}）的扎实表现，重修时不要把有效画面与台词节奏洗丢")
    if not keep_strengths:
        keep_strengths.append("保留已确认的人物关系、地点氛围与原定剧情走向，只针对痛点动刀")

    must_fix_orders: list[dict[str, str]] = []
    seen_orders: set[str] = set()
    if isinstance(ai_eic, Mapping) and isinstance(ai_eic.get("must_fix_orders"), list):
        for raw_ord in ai_eic["must_fix_orders"][:5]:
            if isinstance(raw_ord, str) and raw_ord.strip():
                txt = raw_ord.strip()[:220]
                if txt not in seen_orders:
                    seen_orders.add(txt)
                    must_fix_orders.append({
                        "priority": "P0" if len(must_fix_orders) < 2 else "P1",
                        "source_role": "总编",
                        "target_quote": "",
                        "order": txt,
                    })
            elif isinstance(raw_ord, Mapping):
                txt = str(raw_ord.get("order") or raw_ord.get("directive") or "").strip()[:220]
                if txt and txt not in seen_orders:
                    seen_orders.add(txt)
                    prio = str(raw_ord.get("priority") or ("P0" if len(must_fix_orders) < 2 else "P1")).upper()
                    must_fix_orders.append({
                        "priority": prio if prio in {"P0", "P1", "P2"} else "P1",
                        "source_role": str(raw_ord.get("source_role") or "总编")[:16],
                        "target_quote": str(raw_ord.get("target_quote") or raw_ord.get("quote") or "").strip()[:90],
                        "order": txt,
                    })

    for item in combined_checklist:
        if len(must_fix_orders) >= 5:
            break
        if not item.get("default_checked") and len(combined_checklist) > 1:
            continue
        directive = str(item.get("directive") or item.get("title") or "").strip()[:220]
        if not directive or directive in seen_orders:
            continue
        seen_orders.add(directive)
        sev = str(item.get("severity") or "medium").lower()
        must_fix_orders.append({
            "priority": "P0" if sev == "high" else "P1",
            "source_role": str(item.get("role") or "编辑部")[:16],
            "target_quote": str(item.get("quote") or "").strip()[:90],
            "order": directive,
        })

    ai_summary = str((ai_eic or {}).get("summary") or "").strip() if isinstance(ai_eic, Mapping) else ""
    if ai_summary:
        summary = ai_summary[:300]
    elif recommend_rewrite:
        if je_fail_count > 0:
            summary = (
                f"总编一票否决退稿：当前 {total_score} 分（{grade}级），编辑查出 {je_fail_count} 项不可容忍硬伤，"
                "不准放行！已开具下方《总编返修施工单》，请 AI 作者逐条动刀返工后再复审。"
            )
        else:
            summary = (
                f"总编退回重修：综合 {total_score} 分，低于 {pass_line} 分签发线（差 {max(1, pass_line - total_score)} 分）。"
                f"核心优先攻克下方 {len(must_fix_orders)} 条军令，保住原有亮点，严禁敷衍换词！"
            )
    else:
        summary = (
            f"总编准予签发：综合 {total_score} 分（{grade}级），已达到 {pass_line} 分连载签发线且无设定/边界硬伤。"
            "可直接比较采纳进正文，或按锦囊冲刺 S 级。"
        )

    order_lines = []
    for idx, od in enumerate(must_fix_orders, start=1):
        q_part = f"（定位原句：「{od['target_quote']}」）" if od.get("target_quote") else ""
        order_lines.append(f"{idx}. [{od['priority']}·{od['source_role']}] {od['order']}{q_part}")
    keep_lines = [f"- {k}" for k in keep_strengths[:3]]
    mandate_prompt = (
        f"【总编退稿返修军令（上稿 {total_score}/100 · {grade}级，签发红线 {pass_line} 分）】\n"
        f"【篇幅与边界纪律】{word_budget_rule}\n"
        + ("【必改军令（必须 100% 逐条落实，禁止敷衍微调）】\n" + "\n".join(order_lines) + "\n" if order_lines else "")
        + ("【保留亮点（不得改坏或删丢）】\n" + "\n".join(keep_lines) + "\n" if keep_lines else "")
        + "硬性要求：严禁私自编造原设定不存在的新规则/系统提示；严禁输出任何思考、解释或标题，直接输出返修后的完整纯净正文。"
    )[:1850]

    return {
        "name": "总编终审 · 签发与返修督办",
        "verdict": verdict,
        "verdict_label": verdict_label,
        "pass_score": pass_line,
        "model_used": str(model_used or ""),
        "summary": summary,
        "keep_strengths": keep_strengths,
        "must_fix_orders": must_fix_orders,
        "word_budget_rule": word_budget_rule,
        "mandate_prompt": mandate_prompt,
    }


def evaluate_editorial_audit(
    text: str,
    *,
    task: str = "continue",
    chapter: Mapping[str, Any] | None = None,
    project_profile: Mapping[str, Any] | None = None,
    records: Sequence[Mapping[str, Any]] | None = None,
    banned_cliches: Sequence[str] | None = None,
    previous_score: int | None = None,
    source_chars: int | None = None,
    selection_mode: bool = False,
    pass_line: int = 80,
    consistency_findings: Sequence[Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """按主流商业小说标准执行「编辑初审 + 主编六维打分 + 总编终审裁决」（零外部模型调用，毫秒出分）。"""
    raw = str(text or "").strip()
    if not raw:
        raise ValueError("审稿文本不能为空")
    if len(raw) > 300_000:
        raise ValueError("审稿文本超出上限（300000 字符）")

    norm_task = str(task or "continue").strip().lower() or "continue"
    is_planning = norm_task in _EDITORIAL_PLANNING_TASKS
    chapter_map = dict(chapter) if isinstance(chapter, Mapping) else {}
    profile_map = dict(project_profile) if isinstance(project_profile, Mapping) else {}
    record_list = [dict(r) for r in (records or []) if isinstance(r, Mapping)]
    pass_line = max(60, min(95, int(pass_line)))

    paragraphs = [p.strip().lstrip("\u3000") for p in raw.replace("\r\n", "\n").replace("\r", "\n").split("\n") if p.strip()]
    if not paragraphs:
        paragraphs = [raw]
    net_chars = len(re.sub(r"\s+", "", raw))
    para_lengths = [len(re.sub(r"\s+", "", p)) for p in paragraphs]
    avg_para_len = round(sum(para_lengths) / max(1, len(para_lengths)), 1)
    max_para_len = max(para_lengths) if para_lengths else 0
    valid_src_chars = source_chars if isinstance(source_chars, int) and not isinstance(source_chars, bool) and source_chars > 0 else None
    is_selection_polish = (
        norm_task == "polish"
        and (bool(selection_mode) or (valid_src_chars is not None and valid_src_chars < 600) or net_chars < 180)
    )
    is_short_polish = is_selection_polish

    quote_matches = list(_EDITORIAL_QUOTE_RE.finditer(raw))
    quote_chars = sum(len(re.sub(r"\s+", "", m.group(0))) for m in quote_matches)
    dialogue_ratio = round(quote_chars / max(1, net_chars), 3)
    narrative_text = _strip_quotes(raw)

    sentences = [s.strip() for s in _EDITORIAL_SENTENCE_SPLIT_RE.split(raw) if len(re.sub(r"\s+", "", s)) >= 2]
    sent_lens = [len(re.sub(r"\s+", "", s)) for s in sentences] or [net_chars]
    avg_sent_len = sum(sent_lens) / max(1, len(sent_lens))
    sent_var = sum((x - avg_sent_len) ** 2 for x in sent_lens) / max(1, len(sent_lens))
    sent_std = round(sent_var ** 0.5, 1)

    # ===== 一、小编初审（责编 · 去AI味/视角/设定/排版） =====
    junior_checks: list[dict[str, Any]] = []
    junior_issues: list[dict[str, Any]] = []
    cliche_hits: list[dict[str, Any]] = []
    seen_cliches: set[str] = set()

    cliche_dict: list[tuple[str, str]] = []
    seen_dict_keys: set[str] = set()
    anti_ai_on = bool(profile_map.get("_anti_ai_enabled", True))
    for custom in (banned_cliches or []):
        word = str(custom or "").strip()
        if word and word not in seen_dict_keys:
            seen_dict_keys.add(word)
            cliche_dict.append((word, f"作者文风黑名单禁词「{word}」，请替换为更鲜活的具体动作或细节"))
    if anti_ai_on:
        for phrase, tip in _EDITORIAL_AI_CLICHES:
            if phrase not in seen_dict_keys:
                seen_dict_keys.add(phrase)
                cliche_dict.append((phrase, tip))

    for phrase, tip in cliche_dict:
        count = raw.count(phrase)
        if count > 0 and phrase not in seen_cliches:
            seen_cliches.add(phrase)
            snips = _build_snippets(raw, phrase, limit=1)
            cliche_hits.append({
                "phrase": phrase,
                "count": count,
                "quote": snips[0] if snips else phrase,
                "advice": tip,
            })

    meta_polluted = bool(_EDITORIAL_META_POLLUTION_RE.search(raw))
    abstract_emotion_hits = _EDITORIAL_ABSTRACT_EMOTION_RE.findall(raw)
    total_cliche_count = sum(item["count"] for item in cliche_hits)

    if meta_polluted:
        junior_checks.append({
            "key": "deslop",
            "label": "去AI味与套话扫描",
            "status": "fail",
            "summary": "检出模型思考/创作思路污染文本，必须清除！",
        })
        junior_issues.append({
            "id": "je-meta-pollution",
            "role": "小编",
            "category": "去AI味",
            "severity": "high",
            "title": "清除模型思考或规划元话语污染",
            "detail": "稿件混入了思考标签或“创作思路/写作计划”元叙述，读者立刻出戏。",
            "quote": "",
            "rewrite_directive": "彻底删除所有思考标记与写作计划说明，只保留纯粹小说正文。",
        })
    elif total_cliche_count >= 2 or (total_cliche_count >= 1 and len(abstract_emotion_hits) >= 1):
        phrases_str = "、".join(f"「{h['phrase']}」" for h in cliche_hits[:4])
        junior_checks.append({
            "key": "deslop",
            "label": "去AI味与套话扫描",
            "status": "fail" if total_cliche_count >= 3 else "warn",
            "summary": f"吐了！全篇撞上 {total_cliche_count} 处 AI 祖传套话（{phrases_str}），一眼塑料行活！",
        })
        junior_issues.append({
            "id": "je-cliche-slop",
            "role": "小编",
            "category": "去AI味",
            "severity": "high" if total_cliche_count >= 3 else "medium",
            "title": f"删干净！满屏 {total_cliche_count} 处 AI 塑料套话",
            "detail": f"竟然连着堆出 {phrases_str} 这些网文烂梗！老书虫看一眼就知道是机器吐出来的行活，当场劝退。",
            "quote": cliche_hits[0]["quote"] if cliche_hits else "",
            "rewrite_directive": f"严禁出现 {phrases_str} 等任何 AI 祖传套话！全部删掉，改用冷硬具体的肢体微动作、环境声响或带刺的台词重写。",
        })
    elif total_cliche_count == 1 or abstract_emotion_hits:
        phrases_str = "、".join(f"「{h['phrase']}」" for h in cliche_hits[:2]) or "直接报菜名式写心情"
        junior_checks.append({
            "key": "deslop",
            "label": "去AI味与套话扫描",
            "status": "warn",
            "summary": f"抓到 AI 味残渣（{phrases_str}），别拿模板词敷衍读者！",
        })
        junior_issues.append({
            "id": "je-cliche-minor",
            "role": "小编",
            "category": "去AI味",
            "severity": "low",
            "title": f"抠掉残留的 AI 腔（{phrases_str}）",
            "detail": "这种偷懒的模板词一出来质感立刻掉价，赶紧换掉。",
            "quote": cliche_hits[0]["quote"] if cliche_hits else "",
            "rewrite_directive": f"抠掉 {phrases_str}，用“演出来而非说出来”的具体动作和生理细节表达情绪。",
        })
    else:
        junior_checks.append({
            "key": "deslop",
            "label": "去AI味与套话扫描",
            "status": "pass",
            "summary": "未命中常见 AI 套话黑名单，语言较干净",
        })

    # 2) 人称与叙事视角核查
    pov_spec = str(chapter_map.get("pov") or profile_map.get("pov") or "").strip()
    pov_lower = pov_spec.lower()
    first_person_required = ("第一人称" in pov_spec or "1st" in pov_lower) and "第三人称" not in pov_spec
    third_person_required = ("第三人称" in pov_spec or "3rd" in pov_lower) and "第一人称" not in pov_spec
    narr_first_count = len(re.findall(r"(?<![自你敌忘真大无非小故唯本超物])我(?![国们军方辈独行素所欲])", narrative_text))
    omniscient_hop = bool(_EDITORIAL_OMNISCIENT_HOP_RE.search(narrative_text))

    if is_planning:
        junior_checks.append({
            "key": "pov",
            "label": "视角与定位校验",
            "status": "pass",
            "summary": f"企划类文本，当前书目视角基准：{pov_spec or '未锁定'}",
        })
    elif first_person_required and narr_first_count == 0 and net_chars >= 40:
        junior_checks.append({
            "key": "pov",
            "label": "叙事人称与视角核查",
            "status": "fail",
            "summary": f"离谱！明明定的是「{pov_spec}」，叙述段居然连个“我”都没写，直接串成第三人称！",
        })
        junior_issues.append({
            "id": "je-pov-first-leak",
            "role": "小编",
            "category": "视角越界",
            "severity": "high",
            "title": f"视角彻底串台：定的是「{pov_spec}」，通篇却没用“我”写",
            "detail": "连第一人称还是第三人称都能写串，读者刚代入直接魂飞魄散，这种低级事故绝不能过稿！",
            "quote": "",
            "rewrite_directive": f"彻底返工！严格锁死「{pov_spec}」，以“我”的五感与视野重写叙述段，严禁上帝视角偷窥他人心理。",
        })
    elif third_person_required and narr_first_count >= 2:
        junior_checks.append({
            "key": "pov",
            "label": "叙事人称与视角核查",
            "status": "fail",
            "summary": f"串台事故！定的是「{pov_spec}」，旁白却混进 {narr_first_count} 处第一人称“我”！",
        })
        junior_issues.append({
            "id": "je-pov-third-leak",
            "role": "小编",
            "category": "视角越界",
            "severity": "high",
            "title": f"低级串台：定的是「{pov_spec}」，叙述段混进 {narr_first_count} 处“我”",
            "detail": f"引号外叙述乱入 {narr_first_count} 处“我”，发出去读者立刻在评论区刷错乱，必须立刻打回！",
            "quote": "",
            "rewrite_directive": f"把引号外所有第一人称“我”全部改回「{pov_spec}」，只允许角色对话里出现“我”。",
        })
    elif omniscient_hop:
        junior_checks.append({
            "key": "pov",
            "label": "叙事人称与视角核查",
            "status": "warn",
            "summary": "疑似同一场景内多人全知“读心”跳视角，削弱代入感",
        })
        junior_issues.append({
            "id": "je-pov-headhop",
            "role": "小编",
            "category": "视角控制",
            "severity": "medium",
            "title": "避免同段“上帝读心”跳视角",
            "detail": "同一场景连续直写多个角色内心想法，建议锁定单一主视角人物。",
            "quote": "",
            "rewrite_directive": "锁定单一视角人物的感官体验，其余角色的内心只能通过神态、微动作和台词让主角推测。",
        })
    else:
        pov_note = f"符合「{pov_spec}」视角约束" if pov_spec else "未发现明显人称串台"
        junior_checks.append({
            "key": "pov",
            "label": "叙事人称与视角核查",
            "status": "pass",
            "summary": pov_note,
        })

    # 3) 人物设定与本章目标对齐
    known_names: list[str] = []
    protagonist = str(profile_map.get("protagonist") or "").strip()
    if protagonist:
        known_names.append(protagonist)
    for rec in record_list:
        name = str(rec.get("name") or "").strip()
        if name and len(name) >= 2 and name not in known_names:
            known_names.append(name)
        for alias in (rec.get("aliases") or []):
            al = str(alias or "").strip()
            if al and len(al) >= 2 and al not in known_names:
                known_names.append(al)

    matched_names = [name for name in known_names if name in raw]
    goal_text = " ".join(
        str(chapter_map.get(k) or "") for k in ("chapter_goal", "scene_plan", "hook")
    ).strip()
    goal_keywords = _extract_anchor_keywords(goal_text, limit=6)
    matched_goal_kw = [kw for kw in goal_keywords if kw in raw]

    if not known_names and not goal_keywords:
        junior_checks.append({
            "key": "lore_goal",
            "label": "设定与本章目标对齐",
            "status": "pass",
            "summary": "当前章节未锁定强制词锚，保持设定自由展开",
        })
    elif known_names and not matched_names and net_chars >= 120 and not is_short_polish:
        sample_names = "、".join(known_names[:3])
        junior_checks.append({
            "key": "lore_goal",
            "label": "设定与本章目标对齐",
            "status": "warn",
            "summary": f"未提及已建档人物/设定（如 {sample_names}），请确认是否偏离主线",
        })
        junior_issues.append({
            "id": "je-lore-missing",
            "role": "小编",
            "category": "设定对齐",
            "severity": "medium",
            "title": "强化已有主角与设定卡锚点",
            "detail": f"本稿未出现核心人物/设定词（{sample_names}），容易让长篇连载脱节。",
            "quote": "",
            "rewrite_directive": f"自然锚定核心人物或设定（如 {sample_names}），确保与前文人物关系和本章目标紧密咬合。",
        })
    elif goal_keywords and not matched_goal_kw and net_chars >= 150 and not is_short_polish:
        sample_kw = "、".join(goal_keywords[:3])
        junior_checks.append({
            "key": "lore_goal",
            "label": "设定与本章目标对齐",
            "status": "warn",
            "summary": f"与本章任务卡锚点（{sample_kw}）贴合度偏低",
        })
        junior_issues.append({
            "id": "je-goal-drift",
            "role": "小编",
            "category": "目标对齐",
            "severity": "medium",
            "title": "拉回本章核心任务目标",
            "detail": f"本章任务卡强调「{goal_text[:48]}」，当前段落推进关联偏弱。",
            "quote": "",
            "rewrite_directive": f"紧扣本章核心目标（{goal_text[:90]}），确保关键事件在本稿中实质落地推进。",
        })
    else:
        hit_label = "、".join(matched_names[:3]) if matched_names else "、".join(matched_goal_kw[:3])
        junior_checks.append({
            "key": "lore_goal",
            "label": "设定与本章目标对齐",
            "status": "pass",
            "summary": f"已自然锚定设定/目标（命中：{hit_label}）" if hit_label else "与当前设定和任务卡契合",
        })

    # 4) 阅读呼吸感、反拍电报与排版规范（与 v90 流派标尺完全对齐，绝不错杀白描/历史厚段）
    from . import moyu_studio_style as _msty_eval
    _eval_bounds = _msty_eval.preset_paragraph_bounds(
        (project_profile or {}).get("_style_preset") if isinstance(project_profile, Mapping) else None
    )
    _ai_flavor_scan = _msty_eval.scan_prose_ai_flavor(raw, list(banned_cliches or []))
    unclosed_quotes = _has_unclosed_chinese_quotes(raw)
    repeated_starts = 0
    for idx in range(2, len(paragraphs)):
        a, b, c = paragraphs[idx - 2][:2], paragraphs[idx - 1][:2], paragraphs[idx][:2]
        if len(a) == 2 and a == b == c:
            repeated_starts += 1

    format_problems: list[str] = []
    warn_wall = int(_eval_bounds["warn_max_para"])
    fail_wall = int(_eval_bounds["fail_max_para"])
    if max_para_len > warn_wall and not is_planning:
        format_problems.append(f"单段达 {max_para_len} 字未分段，超出本流派建议上限（{warn_wall} 字），易显闷长砖墙")
    if anti_ai_on and not is_planning and not is_short_polish and (_ai_flavor_scan["telegraph_ratio"] >= 42 or _ai_flavor_scan["short_streak_max"] >= 6):
        format_problems.append(
            f"碎段拍电报偏重（{_ai_flavor_scan['telegraph_ratio']}% 段落 ≤15 字，连续 {_ai_flavor_scan['short_streak_max']} 段短句），像机械切碎播报"
        )
    if unclosed_quotes:
        format_problems.append("中文引号漏配对，连基本标点都没闭环")
    if repeated_starts > 0:
        format_problems.append("连续 3 段以上同一种主语开头，像复读机一样呆板")

    if format_problems:
        is_hard_format_fail = unclosed_quotes or (max_para_len > fail_wall and not is_planning)
        junior_checks.append({
            "key": "pacing_format",
            "label": "呼吸感与排版纪律",
            "status": "fail" if is_hard_format_fail else "warn",
            "summary": "；".join(format_problems),
        })
        junior_issues.append({
            "id": "je-format-wall",
            "role": "小编",
            "category": "阅读排版",
            "severity": "high" if is_hard_format_fail else "medium",
            "title": "调整段落呼吸感（戒拍电报、拆闷长砖墙）",
            "detail": "；".join(format_problems) + "。",
            "quote": "",
            "rewrite_directive": "合并连续 15 字左右的拍电报碎句为 45–110 字饱满动作段，同时拆开超长说明砖墙，核对引号成对闭合，打散雷同段首。",
        })
    else:
        junior_checks.append({
            "key": "pacing_format",
            "label": "呼吸感与排版纪律",
            "status": "pass",
            "summary": f"共 {len(paragraphs)} 段，均段 {int(round(avg_para_len))} 字，人味儿体检 {_ai_flavor_scan['score']} 分",
        })

    # 5) 选区边界与篇幅纪律（防止局部划词润色失控扩写成半章）
    if is_selection_polish and valid_src_chars is not None:
        max_allowed_chars = max(valid_src_chars + 140, int(round(valid_src_chars * 1.85)))
        if net_chars > max_allowed_chars:
            low_b = max(30, int(round(valid_src_chars * 0.78)))
            high_b = max(valid_src_chars + 70, int(round(valid_src_chars * 1.45)))
            junior_checks.append({
                "key": "scope_runaway",
                "label": "选区边界与篇幅纪律",
                "status": "fail",
                "summary": f"严重越界！原选区只有 {valid_src_chars} 字，AI 作者擅自扩写成 {net_chars} 字并私自往后续写新剧情！",
            })
            junior_issues.append({
                "id": "je-scope-runaway",
                "role": "编辑",
                "category": "选区越界",
                "severity": "high",
                "title": f"严禁越界续写！原选区 {valid_src_chars} 字被擅自膨胀成 {net_chars} 字",
                "detail": f"本次是局部划词精修（原选区 {valid_src_chars} 字），AI 作者却擅自往后脑补续写到 {net_chars} 字，直接替换会毁掉上下文衔接。",
                "quote": paragraphs[-1][-46:] if paragraphs else "",
                "rewrite_directive": f"立刻砍掉原选区之后擅自续写的所有新剧情与新设定！只针对原选区内容做精修，字数严格收束在约 {low_b}–{high_b} 字以内。",
            })
        else:
            junior_checks.append({
                "key": "scope_runaway",
                "label": "选区边界与篇幅纪律",
                "status": "pass",
                "summary": f"严守选区边界（原 {valid_src_chars} 字 → 精修 {net_chars} 字），未越界续写",
            })

    # 6) 确定性一致性账本预检（联动 moyu_consistency 沙盒扫描结果）
    cx_list = [dict(f) for f in (consistency_findings or []) if isinstance(f, Mapping)]
    cx_severe = [f for f in cx_list if str(f.get("severity") or "").lower() in {"blocker", "critical", "high"}]
    cx_medium = [f for f in cx_list if str(f.get("severity") or "").lower() == "medium"]
    if cx_severe:
        top_titles = "；".join(str(f.get("title") or f.get("category_label") or "设定矛盾")[:36] for f in cx_severe[:2])
        junior_checks.append({
            "key": "consistency_ledger",
            "label": "全书设定与时间线账本",
            "status": "fail",
            "summary": f"硬冲突拦截！一致性引擎查出 {len(cx_severe)} 项高危矛盾（{top_titles}），不修必吃书！",
        })
        for idx_cx, f_item in enumerate(cx_severe[:2]):
            f_title = str(f_item.get("title") or "全书设定/状态矛盾")[:48]
            f_detail = str(f_item.get("detail") or "")[:160]
            f_sugg = str(f_item.get("suggestion") or f_detail or f_title)[:200]
            junior_issues.append({
                "id": f"je-consistency-{idx_cx}",
                "role": "编辑",
                "category": "吃书拦截",
                "severity": "high",
                "title": f_title,
                "detail": f_detail or f_title,
                "quote": "",
                "rewrite_directive": f"立刻消除与既有设定/人物状态的硬冲突：{f_sugg}",
            })
    elif cx_medium:
        junior_checks.append({
            "key": "consistency_ledger",
            "label": "全书设定与时间线账本",
            "status": "warn",
            "summary": f"一致性账本提醒 {len(cx_medium)} 项潜在衔接隐患，请核对人物状态与伏笔进度",
        })

    je_fail_count = sum(1 for c in junior_checks if c["status"] == "fail")
    je_warn_count = sum(1 for c in junior_checks if c["status"] == "warn")
    je_status = "needs_fix" if je_fail_count > 0 else ("warning" if je_warn_count > 0 else "passed")
    je_summary = (
        f"毒舌小编直接拦下：查出 {je_fail_count} 处致命硬伤、{je_warn_count} 处毛病！这点基本功都过不了关，先打回洗干净再说。"
        if je_fail_count > 0
        else (
            f"小编勉强放行初审，但抓到 {je_warn_count} 处碍眼瑕疵，已原封不动呈给毒舌主编挨批。"
            if je_warn_count > 0
            else "小编初审挑不出硬骨头：无 AI 塑料套话、人称没串台，排版还算利落。"
        )
    )

    # ===== 二、主编终审（主流商业小说六维百分制打分） =====
    chief_issues: list[dict[str, Any]] = []
    dimensions: list[dict[str, Any]] = []

    if is_planning:
        # 企划 / 大纲 / 场景计划类六维打分（总分 100）
        bullet_count = len(re.findall(r"(?:^|\n)\s*(?:[-*•\d一二三四五六七八九十]+[\.、\)）]|第[一二三四五六七八九十\d]+[章卷幕场])", raw))
        conflict_hits = sum(raw.count(tok) for tok in _EDITORIAL_CONFLICT_TOKENS)
        hook_hits = len(re.findall(r"悬念|钩子|反转|危机|伏笔|底牌|高潮|爽点|打脸|揭秘|代价|倒计时", raw))

        s_open = 11 + (3 if net_chars >= 80 else 0) - (4 if _EDITORIAL_WEATHER_OPEN_RE.search(paragraphs[0]) else 0)
        s_open = max(4, min(15, s_open))

        s_conflict = min(25, max(8, 10 + conflict_hits * 2 + hook_hits * 2))
        s_char = min(20, max(7, 10 + len(matched_names) * 3 + (4 if len(re.findall(r"人物|主角|反派|关系|动机|冲突", raw)) >= 2 else 0)))
        s_fresh = max(4, min(15, 14 - total_cliche_count * 3 - (5 if meta_polluted else 0)))
        s_struct = min(10, max(4, 5 + min(5, bullet_count + (2 if len(paragraphs) >= 3 else 0))))
        s_hook = min(15, max(5, 8 + min(7, hook_hits * 2 + (2 if _EDITORIAL_HOOK_ENDING_RE.search(paragraphs[-1]) else 0))))

        dimensions = [
            {"key": "opening_hook", "label": "卖点抓力与定位", "score": s_open, "max_score": 15, "status": _dim_status(s_open, 15),
             "comment": "核心看点清晰" if s_open >= 12 else "卖点切入略显平淡，建议首行点出高概念冲突"},
            {"key": "conflict_drive", "label": "冲突密度与爽点", "score": s_conflict, "max_score": 25, "status": _dim_status(s_conflict, 25),
             "comment": "核心阻碍与反转排布扎实" if s_conflict >= 20 else "戏剧矛盾偏薄，需补强反派压迫与阶段爽点兑现"},
            {"key": "character_dialogue", "label": "人物张力与动机", "score": s_char, "max_score": 20, "status": _dim_status(s_char, 20),
             "comment": "角色锚点明确" if s_char >= 16 else "人物利益纠葛不够锐利，建议写明角色底线与反差"},
            {"key": "sensory_deslop", "label": "去套路与新意度", "score": s_fresh, "max_score": 15, "status": _dim_status(s_fresh, 15),
             "comment": "表达利落无模板腔" if s_fresh >= 12 else "存在模板套话，需换成更具体的场景细节"},
            {"key": "rhythm_density", "label": "结构清晰与节奏", "score": s_struct, "max_score": 10, "status": _dim_status(s_struct, 10),
             "comment": "层级分明，可直接照图施工" if s_struct >= 8 else "缺少清晰分场/节点层次，建议拆成可执行节拍"},
            {"key": "ending_hook", "label": "章尾钩子与落点", "score": s_hook, "max_score": 15, "status": _dim_status(s_hook, 15),
             "comment": "预留了追读悬念出口" if s_hook >= 12 else "缺少强追读断章钩子，需补明结尾悬念或反转落点"},
        ]
    else:
        # 正文类（continue / polish）主流商业连载六维打分（总分 100）
        first_para = paragraphs[0]
        tail_block = "\n".join(paragraphs[-2:]) if len(paragraphs) >= 2 else paragraphs[-1]

        # 维度 1：开篇抓力与切入速度（15 分）
        s_open = 10
        if _EDITORIAL_WEATHER_OPEN_RE.search(first_para):
            s_open -= 5
        if _EDITORIAL_OPEN_ACTION_RE.search(first_para[:48]):
            s_open += 4
        if len(first_para) <= 85:
            s_open += 1
        elif len(first_para) > 170:
            s_open -= 2
        if any(p in first_para for p, _ in _EDITORIAL_AI_CLICHES):
            s_open -= 2
        s_open = max(3, min(15, s_open))
        if s_open < 12:
            chief_issues.append({
                "id": "ce-opening",
                "role": "主编",
                "category": "开篇抓力",
                "severity": "medium" if s_open >= 8 else "high",
                "title": f"开篇切入偏慢（{s_open}/15）",
                "detail": "主流连载黄金三行必须立刻抛动作、对话或反常细节，忌天气/铺垫式慢热开场。",
                "quote": first_para[:42],
                "rewrite_directive": "删去开篇环境铺垫与慢热过渡，第一句直接用动作碰撞、反常异响或带火药味的台词切入现场。",
            })

        # 维度 2：核心冲突推进与爽点/情绪兑现（25 分）
        conflict_hits = sum(raw.count(tok) for tok in _EDITORIAL_CONFLICT_TOKENS)
        conflict_density = conflict_hits / max(1.0, net_chars / 100.0)
        exclaim_or_q = raw.count("？") + raw.count("?") + raw.count("！") + raw.count("!")
        if is_short_polish:
            s_conflict = 15 + min(9, conflict_hits * 3) + (1 if exclaim_or_q >= 1 else 0)
            if conflict_hits == 0:
                s_conflict = min(s_conflict, 16)
        else:
            s_conflict = 10 + min(14, int(round(conflict_density * 4.5))) + (1 if exclaim_or_q >= 1 else 0)
            if net_chars < 90:
                s_conflict = min(s_conflict, 14)
            if conflict_hits <= 1:
                s_conflict = min(s_conflict, 13)
        if meta_polluted:
            s_conflict = min(s_conflict, 10)
        s_conflict = max(5, min(25, s_conflict))
        if s_conflict < 20:
            chief_issues.append({
                "id": "ce-conflict",
                "role": "主编",
                "category": "冲突与爽点",
                "severity": "high" if s_conflict < 16 else "medium",
                "title": f"冲突张力与事件推进不足（{s_conflict}/25）",
                "detail": "中段阻碍、筹码博弈或局势反转偏弱，读者容易觉得像流水账，缺少“看下去的抓手”。",
                "quote": "",
                "rewrite_directive": "强化核心矛盾与即时阻力：让对手步步紧逼或突发意外，写出主角破局/反制/拿筹码的具体回合与情绪兑现。",
            })

        # 维度 3：人物鲜活度与潜台词对话（20 分）
        speech_anchors = len(_EDITORIAL_SPEECH_ANCHOR_RE.findall(raw))
        if is_short_polish:
            s_char = 14 + (3 if quote_matches else 0) + (3 if speech_anchors >= 1 else 0)
        else:
            if 0.16 <= dialogue_ratio <= 0.62 and len(quote_matches) >= 2:
                s_char = 16
            elif 0.08 <= dialogue_ratio < 0.16 or 0.62 < dialogue_ratio <= 0.78:
                s_char = 13
            elif len(quote_matches) == 1:
                s_char = 12
            else:
                s_char = 9
            if speech_anchors >= 3:
                s_char += 4
            elif speech_anchors >= 1:
                s_char += 2
            if dialogue_ratio > 0.72 and speech_anchors < 2:
                s_char -= 3  # 站桩对话无动作锚点
        if abstract_emotion_hits:
            s_char -= min(4, len(abstract_emotion_hits) * 2)
        s_char = max(5, min(20, s_char))
        if s_char < 16:
            chief_issues.append({
                "id": "ce-dialogue",
                "role": "主编",
                "category": "人物与对话",
                "severity": "medium" if s_char >= 12 else "high",
                "title": f"人物活人感与潜台词对话偏弱（{s_char}/20）",
                "detail": "对话占比偏低或缺少动作神态穿插，人物容易显得像播音员念旁白。",
                "quote": "",
                "rewrite_directive": "增加带潜台词与试探锋芒的人物交锋对话（控制在篇幅 20%–50%），每句重要台词配具体动作/停顿锚点，拒绝直白说教。",
            })

        # 维度 4：去 AI 味与五感具象质感（15 分）
        sensory_hits = sum(raw.count(tok) for tok in _EDITORIAL_SENSORY_TOKENS)
        sensory_density = sensory_hits / max(1.0, net_chars / 100.0)
        s_sensory = 10 + min(5, int(round(sensory_density * 2.2)))
        s_sensory -= total_cliche_count * 3
        s_sensory -= len(abstract_emotion_hits) * 2
        if meta_polluted:
            s_sensory -= 7
        if sensory_hits == 0:
            s_sensory -= 3
        s_sensory = max(2, min(15, s_sensory))
        if s_sensory < 12:
            chief_issues.append({
                "id": "ce-sensory",
                "role": "主编",
                "category": "去AI味质感",
                "severity": "high" if s_sensory < 9 else "medium",
                "title": f"AI 痕迹偏重或五感细节稀薄（{s_sensory}/15）",
                "detail": "缺乏具象声/光/触/味画面，或混杂了模板情绪词与套话。",
                "quote": cliche_hits[0]["quote"] if cliche_hits else "",
                "rewrite_directive": "删净所有模板套话与“感到愤怒/心中五味杂陈”等抽象情绪词，补足 3 处以上具体五感触觉、声响或冷硬光影细节。",
            })

        # 维度 5：叙事节奏与长短句呼吸感（10 分，与 v90 流派标尺 & 人味儿体检完全对齐）
        s_rhythm = 7
        if is_short_polish:
            s_rhythm = 8 + (2 if sent_std >= 4.0 else 0)
        else:
            if int(_eval_bounds["ideal_avg_min"]) <= avg_para_len <= int(_eval_bounds["ideal_avg_max"]):
                s_rhythm += 2
            elif avg_para_len < 24 or avg_para_len > int(_eval_bounds["ideal_avg_max"]) + 45:
                s_rhythm -= 2
            if sent_std >= 5.0:
                s_rhythm += 1
            elif sent_std < 2.2 and len(sentences) >= 4:
                s_rhythm -= 2
            if max_para_len > int(_eval_bounds["warn_max_para"]):
                s_rhythm -= 1
            if _ai_flavor_scan["telegraph_ratio"] >= 42 or _ai_flavor_scan["short_streak_max"] >= 6:
                s_rhythm -= 3
            if _ai_flavor_scan["neg_parallel_count"] >= 2 or _ai_flavor_scan["play_by_play_count"] >= 3:
                s_rhythm -= 2
            if repeated_starts > 0:
                s_rhythm -= 1
        s_rhythm = max(3, min(10, s_rhythm))
        if s_rhythm < 8:
            chief_issues.append({
                "id": "ce-rhythm",
                "role": "主编",
                "category": "节奏与呼吸感",
                "severity": "medium",
                "title": f"句式节奏或分段呼吸感欠佳（{s_rhythm}/10）",
                "detail": (
                    f"当前均段 {int(round(avg_para_len))} 字、最长段 {max_para_len} 字、"
                    f"≤15字碎段占 {_ai_flavor_scan['telegraph_ratio']}%、否定排比 {_ai_flavor_scan['neg_parallel_count']} 处、报幕体 {_ai_flavor_scan['play_by_play_count']} 处。"
                ),
                "quote": "",
                "rewrite_directive": "调整呼吸感：合并连续 15 字左右的拍电报碎句为 45–110 字饱满动作段，清掉否定排比和报幕体，拆开超长说明砖墙，保持长短句自然交替。",
            })

        # 维度 6：章末断章钩子 / 局部段尾收束劲道（15 分）
        has_flat_ending = bool(_EDITORIAL_FLAT_ENDING_RE.search(tail_block))
        has_hook_ending = bool(_EDITORIAL_HOOK_ENDING_RE.search(tail_block))
        if is_short_polish:
            s_hook = 13 + (2 if has_hook_ending else 0) - (5 if has_flat_ending else 0)
        else:
            s_hook = 9
            if has_hook_ending:
                s_hook += 5
            if len(paragraphs[-1]) <= 68 and not has_flat_ending:
                s_hook += 1
            if has_flat_ending:
                s_hook -= 6
        s_hook = max(3, min(15, s_hook))
        if s_hook < 12:
            if is_short_polish:
                chief_issues.append({
                    "id": "ce-ending-hook",
                    "role": "主编",
                    "category": "段尾收束",
                    "severity": "high" if has_flat_ending else "medium",
                    "title": f"选区段尾收束偏软（{s_hook}/15）",
                    "detail": "局部精修的最后一句出现总结抒情腔，削弱了衔接下文的紧绷感。",
                    "quote": paragraphs[-1][-46:],
                    "rewrite_directive": "收紧选区最后一句的动作或对话落点，去掉总结腔，严禁借机往后续写新场景。",
                })
            else:
                chief_issues.append({
                    "id": "ce-ending-hook",
                    "role": "主编",
                    "category": "断章钩子",
                    "severity": "high" if has_flat_ending else "medium",
                    "title": f"章末收尾泄气，追读钩子不足（{s_hook}/15）",
                    "detail": "结尾出现总结抒情或安稳收尾，读者看完没有立刻点“下一章”的冲动。" if has_flat_ending else "尾段悬念感偏弱，建议把镜头猛然切在危机迫近或关键台词上。",
                    "quote": paragraphs[-1][-46:],
                    "rewrite_directive": "彻底改写最后两段：严禁“告一段落/充满希望/各自休息”式总结，必须把结尾卡在突发异变、危险曝光、关键抉择或半句惊悚台词上。",
                })

        dimensions = [
            {"key": "opening_hook", "label": "开篇抓力与切入", "score": s_open, "max_score": 15, "status": _dim_status(s_open, 15),
             "comment": "切入利落有画面感" if s_open >= 12 else "首段偏慢热，建议直接从冲突/异常切入"},
            {"key": "conflict_drive", "label": "动作张力与信息密度" if is_short_polish else "冲突推进与爽点", "score": s_conflict, "max_score": 25, "status": _dim_status(s_conflict, 25),
             "comment": "对抗与事件推力足" if s_conflict >= 20 else "缺乏实质阻碍或博弈翻转，张力偏平"},
            {"key": "character_dialogue", "label": "人物鲜活与潜台词", "score": s_char, "max_score": 20, "status": _dim_status(s_char, 20),
             "comment": "台词有锋芒与动作锚点" if s_char >= 16 else "活人感不足，需增加带潜台词的交锋对话"},
            {"key": "sensory_deslop", "label": "去AI味与五感质感", "score": s_sensory, "max_score": 15, "status": _dim_status(s_sensory, 15),
             "comment": "五感扎实，无明显AI腔" if s_sensory >= 12 else "存在AI套话或抽象情绪，需换具象画面"},
            {"key": "rhythm_density", "label": "节奏密度与呼吸感", "score": s_rhythm, "max_score": 10, "status": _dim_status(s_rhythm, 10),
             "comment": "段长与句式起伏适配手机追读" if s_rhythm >= 8 else "段落偏密或句式偏平，需增强短句节奏"},
            {"key": "ending_hook", "label": "段尾收束与承接劲道" if is_short_polish else "章末断章钩子", "score": s_hook, "max_score": 15, "status": _dim_status(s_hook, 15),
             "comment": ("收束利落、紧扣原选区" if is_short_polish else "结尾卡点精准有追读欲") if s_hook >= 12 else ("段尾偏松，建议收紧动作或台词" if is_short_polish else "收尾偏平/泄气，急需加强悬念卡点")},
        ]

    # 仅对客观硬伤（思考污染 / 人称串台 / 选区失控 / 一致性冲突 / 引号未闭合砖墙）给总分做保守封顶
    objective_fail_count = sum(
        1 for c in junior_checks
        if c.get("status") == "fail" and c.get("key") in _EDITORIAL_OBJECTIVE_FAIL_KEYS
    )
    raw_total = sum(d["score"] for d in dimensions)
    if meta_polluted:
        raw_total = min(raw_total, 52)
    elif objective_fail_count > 0:
        raw_total = min(raw_total, 74)
    total_score = max(0, min(100, int(raw_total)))
    grade, grade_label = _grade_for_score(total_score)
    low_score = total_score < pass_line
    severe_low_score = total_score < max(60, pass_line - 10)
    recommend_rewrite = low_score or meta_polluted or objective_fail_count > 0

    # 合并可勾选整改清单（小编在前，主编在后，去重）
    combined_checklist: list[dict[str, Any]] = []
    for item in junior_issues + chief_issues:
        combined_checklist.append({
            "id": item["id"],
            "role": item["role"],
            "badge": f"【{item['role']}·{item['category']}】",
            "severity": item["severity"],
            "title": item["title"],
            "detail": item["detail"],
            "quote": item.get("quote", ""),
            "directive": item["rewrite_directive"],
            "default_checked": True,
        })
    if not combined_checklist:
        combined_checklist.append({
            "id": "ce-polish-s-tier",
            "role": "主编",
            "badge": "【主编·冲刺S级】",
            "severity": "low",
            "title": "精修台词锐度与章尾悬念余韵",
            "detail": "本稿已达主流商业连载精品标准，如需进一步冲刺 S 级可再削去 10% 冗余修饰词。",
            "quote": "",
            "directive": "保持现有剧情与人设不变，进一步收紧句式、放大对手施压感，让章尾最后一句更具冲击力。",
            "default_checked": False,
        })

    if total_score < 60:
        verdict_headline = f"🚨 主编拍桌退稿：才 {total_score} 分（{grade}级 · 扑街废稿），这水平发出去三章必扑！"
        decision_prompt = f"说句扎心的：这稿才 {total_score} 分——开篇温吞水、冲突软绵绵、AI 塑料味冲鼻子，放连载平台上读者三秒就划走！别将就采纳了，立刻打回去按毒舌意见重修？"
    elif severe_low_score:
        verdict_headline = f"🚨 主编冷脸退稿：仅 {total_score} 分（{grade}级 · 流水账警告），追读留存必崩！"
        decision_prompt = f"就这 {total_score} 分的流水账也敢往正文里塞？剧情平得像心电图停跳、人物像念台词机器，离 80 分主流连载线差远了！是否立刻打回按小编和主编批注狠改重写？"
    elif low_score:
        verdict_headline = f"⚠️ 主编皱眉压稿：{total_score} 分（{grade}级 · 平庸行活），差 {pass_line - total_score} 分才够看！"
        decision_prompt = f"当前 {total_score} 分，食之无味弃之可惜——爽点挠痒痒、钩子不够扎人，发出去留存必掉。确定不打回去狠改一版冲上 80+？"
    elif recommend_rewrite:
        verdict_headline = f"⚠️ 毒舌小编红灯拦截：{total_score} 分，但犯了低级硬伤不准放行！"
        decision_prompt = "张力勉强够看，但小编查出人称串台/污染等低级事故，发出去等着被读者骂？立刻打回修干净！"
    else:
        verdict_headline = f"✅ 主编勉强签发：{total_score} 分（{grade}级 · {grade_label}），够上主流推荐位"
        decision_prompt = f"这版拿到 {total_score}/100，总算有商业连载的追读劲头了，可以直接比对采纳；想更狠一点冲 S 级也可以勾选锦囊再磨一刀。"

    weakest = sorted(dimensions, key=lambda d: d["score"] / max(1, d["max_score"]))[:2]
    strongest = max(dimensions, key=lambda d: d["score"] / max(1, d["max_score"]))
    chief_comment = (
        f"主流商业小说严审仅给 {total_score} 分（{grade}级）。"
        + (
            f"唯一还能看的只有「{strongest['label']}」（{strongest['score']}/{strongest['max_score']}）；"
            f"最拉胯的是「{weakest[0]['label']}」（{weakest[0]['score']}/{weakest[0]['max_score']}）"
            + (f"和「{weakest[1]['label']}」（{weakest[1]['score']}/{weakest[1]['max_score']}）——不把这两刀补狠，发出去纯属给平台垫底！" if len(weakest) > 1 and weakest[1]["status"] != "pass" else "——这块不推翻重改，追读率根本稳不住！")
            if total_score < 80 and weakest and weakest[0]["status"] != "pass"
            else (
                f"亮点在「{strongest['label']}」（{strongest['score']}/{strongest['max_score']}），"
                + (
                    f"但「{weakest[0]['label']}」（{weakest[0]['score']}/{weakest[0]['max_score']}）还有点泄气，有精力建议再拧紧一圈。"
                    if weakest and weakest[0]["status"] != "pass"
                    else "六维基本功扎实、节奏不拖泥带水，算你过关。"
                )
            )
        )
    )

    directive_lines = [
        f"{idx}. {item['badge']}{item['directive']}"
        for idx, item in enumerate(combined_checklist[:8], start=1)
        if item.get("default_checked") or len(combined_checklist) == 1
    ]
    compiled_rewrite_prompt = (
        f"【编辑部退稿重修指令（上稿得分 {total_score}/100 · {grade}级，目标冲刺 85+ 主流精品线）】\n"
        + "\n".join(directive_lines)
        + "\n硬性要求：保留原稿有效剧情走向与核心人物设定，逐条落实上述小编与主编整改意见，严禁输出任何思考或解释，直接输出重修后的完整内容。"
    )[:1500]

    score_delta: int | None = None
    if isinstance(previous_score, int) and not isinstance(previous_score, bool) and 0 <= previous_score <= 100:
        score_delta = total_score - previous_score

    executive_editor = _build_executive_editor_verdict(
        total_score=total_score,
        grade=grade,
        pass_line=pass_line,
        je_fail_count=je_fail_count,
        recommend_rewrite=recommend_rewrite,
        dimensions=dimensions,
        combined_checklist=combined_checklist,
        is_selection_polish=is_selection_polish,
        source_chars=valid_src_chars,
        net_chars=net_chars,
    )

    return {
        "mode": "planning" if is_planning else "prose",
        "task": norm_task,
        "selection_mode": bool(is_selection_polish),
        "source_chars": valid_src_chars,
        "total_score": total_score,
        "grade": grade,
        "grade_label": grade_label,
        "pass_line": pass_line,
        "low_score": low_score,
        "severe_low_score": severe_low_score,
        "recommend_rewrite": recommend_rewrite,
        "verdict_headline": verdict_headline,
        "decision_prompt": decision_prompt,
        "score_delta": score_delta,
        "previous_score": previous_score if score_delta is not None else None,
        "consistency_findings": cx_list,
        "metrics": {
            "net_chars": net_chars,
            "paragraphs": len(paragraphs),
            "avg_para_len": avg_para_len,
            "max_para_len": max_para_len,
            "dialogue_ratio": dialogue_ratio,
            "sentence_std": sent_std,
            "cliche_count": total_cliche_count,
        },
        "junior_editor": {
            "name": "编辑初审 · 责编校审",
            "status": je_status,
            "summary": je_summary,
            "checks": junior_checks,
            "cliche_hits": cliche_hits[:12],
            "issues": junior_issues,
        },
        "chief_editor": {
            "name": "主编复审 · 商业小说六维打分",
            "score": total_score,
            "grade": grade,
            "grade_label": grade_label,
            "comment": chief_comment,
            "dimensions": dimensions,
            "issues": chief_issues,
        },
        "executive_editor": executive_editor,
        "combined_checklist": combined_checklist,
        "compiled_rewrite_prompt": compiled_rewrite_prompt,
    }


def _xml_clean(value: Any) -> str:
    return xml_escape(_XML_INVALID_RE.sub("", str(value or "")))


def _safe_filename(value: str, default: str = "未命名作品") -> str:
    cleaned = _SAFE_FILENAME_RE.sub("_", str(value or "").strip()).strip(" .")
    return (cleaned[:80] if cleaned else default)


def _plain_prose_paragraphs(body: str) -> list[str]:
    text = str(body or "").replace("\r\n", "\n").replace("\r", "\n")
    paragraphs: list[str] = []
    for raw_line in text.split("\n"):
        line = raw_line.strip().lstrip("\u3000")
        if not line:
            continue
        if line in {"***", "---", "___"}:
            paragraphs.append("* * *")
            continue
        if line.startswith(">"):
            line = line.lstrip(">").strip()
        line = re.sub(r"\*\*([^*]+)\*\*", r"\1", line)
        line = re.sub(r"^#{1,6}\s+", "", line)
        if line:
            paragraphs.append(line)
    return paragraphs


def build_docx_bytes(title: str, summary: str, chapters: list[dict[str, Any]]) -> bytes:
    """用 Python 标准库生成标准 OOXML Word (.docx) 书稿。"""
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        "</Types>"
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        "</Relationships>"
    )
    doc_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        "</Relationships>"
    )
    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">'
        '<w:name w:val="Normal"/>'
        '<w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/><w:ind w:firstLine="480"/></w:pPr>'
        '<w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Songti SC"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
        "</w:style>"
        '<w:style w:type="paragraph" w:styleId="Title">'
        '<w:name w:val="Title"/>'
        '<w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="240"/></w:pPr>'
        '<w:rPr><w:rFonts w:eastAsia="PingFang SC"/><w:b/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr>'
        "</w:style>"
        '<w:style w:type="paragraph" w:styleId="Heading1">'
        '<w:name w:val="heading 1"/>'
        '<w:pPr><w:spacing w:before="320" w:after="180"/><w:keepNext/></w:pPr>'
        '<w:rPr><w:rFonts w:eastAsia="PingFang SC"/><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>'
        "</w:style>"
        "</w:styles>"
    )

    body_parts: list[str] = [
        f'<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>{_xml_clean(title or "未命名作品")}</w:t></w:r></w:p>'
    ]
    if str(summary or "").strip():
        body_parts.append(
            f'<w:p><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/><w:spacing w:after="320"/></w:pPr>'
            f'<w:r><w:t xml:space="preserve">{_xml_clean(summary.strip())}</w:t></w:r></w:p>'
        )
    for index, ch in enumerate(chapters):
        if index > 0:
            body_parts.append('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
        ch_title = str(ch.get("title") or f"第{index + 1}章")
        body_parts.append(
            f'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'
            f'<w:r><w:t xml:space="preserve">{_xml_clean(ch_title)}</w:t></w:r></w:p>'
        )
        paragraphs = _plain_prose_paragraphs(display_body(ch_title, str(ch.get("body") or "")))
        if not paragraphs:
            body_parts.append(
                '<w:p><w:r><w:t xml:space="preserve">（本章暂无正文）</w:t></w:r></w:p>'
            )
        else:
            for para in paragraphs:
                if para == "* * *":
                    body_parts.append(
                        '<w:p><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr>'
                        '<w:r><w:t>* * *</w:t></w:r></w:p>'
                    )
                else:
                    body_parts.append(
                        f'<w:p><w:r><w:t xml:space="preserve">{_xml_clean(para)}</w:t></w:r></w:p>'
                    )

    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:body>"
        + "".join(body_parts)
        + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
        "</w:body></w:document>"
    )

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types.encode("utf-8"))
        archive.writestr("_rels/.rels", root_rels.encode("utf-8"))
        archive.writestr("word/_rels/document.xml.rels", doc_rels.encode("utf-8"))
        archive.writestr("word/styles.xml", styles_xml.encode("utf-8"))
        archive.writestr("word/document.xml", document_xml.encode("utf-8"))
    return buffer.getvalue()


def build_chapter_txt_zip_bytes(book_title: str, chapters: list[dict[str, Any]]) -> bytes:
    """将各章排版为网文平台纯享 TXT（段首全角两格缩进）并打成 ZIP 包。"""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        manifest_lines = [f"作品：{book_title or '未命名作品'}", f"章节数：{len(chapters)}", ""]
        for idx, ch in enumerate(chapters, start=1):
            ch_title = str(ch.get("title") or f"第{idx}章").strip()
            paragraphs = _plain_prose_paragraphs(display_body(ch_title, str(ch.get("body") or "")))
            lines = [ch_title, ""]
            for para in paragraphs:
                lines.append(para if para == "* * *" else f"\u3000\u3000{para}")
            text = "\n\n".join(lines).rstrip() + "\n"
            entry_name = f"{idx:03d}_{_safe_filename(ch_title, f'第{idx}章')}.txt"
            archive.writestr(entry_name, text.encode("utf-8"))
            char_count = sum(len(re.sub(r"\s+", "", p)) for p in paragraphs)
            manifest_lines.append(f"{idx:03d}. {ch_title}（{char_count} 字）")
        archive.writestr("000_目录清单.txt", ("\n".join(manifest_lines) + "\n").encode("utf-8"))
    return buffer.getvalue()


def _select_chapters(service: Any, conn: sqlite3.Connection, chapter_ids: Any) -> list[dict[str, Any]]:
    chapters = service.chapter_rows(conn)
    if chapter_ids is None:
        return chapters
    if not isinstance(chapter_ids, list) or not all(isinstance(cid, str) for cid in chapter_ids):
        raise ValueError("章节筛选清单格式无效")
    wanted = set(chapter_ids)
    selected = [item for item in chapters if item["id"] in wanted]
    if not selected:
        raise ValueError("未找到所选章节，请重新勾选后再导出")
    return selected


def _build_snippets(text: str, needle: str, limit: int = 3) -> list[str]:
    snippets: list[str] = []
    start = 0
    while len(snippets) < limit:
        pos = text.find(needle, start)
        if pos < 0:
            break
        left = max(0, pos - 16)
        right = min(len(text), pos + len(needle) + 20)
        prefix = "…" if left > 0 else ""
        suffix = "…" if right < len(text) else ""
        snippet = prefix + text[left:right].replace("\n", " ") + suffix
        snippets.append(snippet)
        start = pos + len(needle)
    return snippets


def _optional_mapping(value: object) -> Mapping[str, object]:
    """仅读取允许缺省的 JSON 对象。必填字段由各入口单独校验。"""
    return value if isinstance(value, Mapping) else {}


def _optional_list(value: object) -> list[object]:
    """只接受 JSON 数组，避免把字符串拆成单字或把对象键当成条目。"""
    return value if isinstance(value, list) else []


def _mapping_at(rows: Sequence[object], index: int) -> Mapping[str, object]:
    """按原下标对齐分卷、章节和场景，不让缺项导致后续内容错位。"""
    return _optional_mapping(rows[index]) if 0 <= index < len(rows) else {}


def _rounded_score(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and math.isfinite(value):
        return round(value)
    return None


def _safe_studio_int(val: Any, default: int = 0) -> int:
    try:
        if val is None or isinstance(val, bool):
            return default
        return int(val)
    except (TypeError, ValueError, OverflowError):
        return default


def _ensure_project_profile_schema(conn: sqlite3.Connection) -> None:
    """幂等创建并平滑升级项目扩展档案表（含目标发书平台与立项预设持久化）。"""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_project_profile(
          project_id TEXT PRIMARY KEY REFERENCES project(id),
          channel TEXT NOT NULL DEFAULT '',
          pov TEXT NOT NULL DEFAULT '',
          target_chapters INTEGER NOT NULL DEFAULT 0,
          total_volumes INTEGER NOT NULL DEFAULT 0,
          words_per_chapter INTEGER NOT NULL DEFAULT 0,
          protagonist TEXT NOT NULL DEFAULT '',
          tags_json TEXT NOT NULL DEFAULT '[]',
          cover_theme TEXT NOT NULL DEFAULT 'ink',
          platform TEXT NOT NULL DEFAULT '',
          preset_id TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(app_studio_project_profile)").fetchall()}
    if "platform" not in cols:
        conn.execute("ALTER TABLE app_studio_project_profile ADD COLUMN platform TEXT NOT NULL DEFAULT ''")
    if "preset_id" not in cols:
        conn.execute("ALTER TABLE app_studio_project_profile ADD COLUMN preset_id TEXT NOT NULL DEFAULT ''")
    if "total_volumes" not in cols:
        conn.execute("ALTER TABLE app_studio_project_profile ADD COLUMN total_volumes INTEGER NOT NULL DEFAULT 0")
    if "words_per_chapter" not in cols:
        conn.execute("ALTER TABLE app_studio_project_profile ADD COLUMN words_per_chapter INTEGER NOT NULL DEFAULT 0")


def _ensure_role_routing_schema(conn: sqlite3.Connection) -> None:
    """幂等创建创作与编辑部角色模型路由表（单条 execute，不隐式提交事务）。"""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_role_routing(
          project_id TEXT PRIMARY KEY REFERENCES project(id),
          writer_connection_id TEXT NOT NULL DEFAULT '',
          editor_connection_id TEXT NOT NULL DEFAULT '',
          junior_editor_connection_id TEXT NOT NULL DEFAULT '',
          chief_editor_connection_id TEXT NOT NULL DEFAULT '',
          ai_audit_enabled INTEGER NOT NULL DEFAULT 1,
          harshness TEXT NOT NULL DEFAULT 'strict',
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )


def _ensure_editorial_policy_schema(conn: sqlite3.Connection) -> None:
    """幂等创建总编路由与编辑部自动返修策略扩展表（零旧表变更）。"""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_editorial_policy(
          project_id TEXT PRIMARY KEY REFERENCES project(id),
          executive_editor_connection_id TEXT NOT NULL DEFAULT '',
          auto_revise_rounds INTEGER NOT NULL DEFAULT 1,
          pass_score INTEGER NOT NULL DEFAULT 80,
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )


def _ensure_voice_profile_schema(conn: sqlite3.Connection) -> None:
    """幂等创建并升级作者文风流派、人味儿开关、智能发散温度与禁词表。"""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_voice_profile(
          project_id TEXT PRIMARY KEY REFERENCES project(id),
          sample_text TEXT NOT NULL DEFAULT '',
          banned_words_json TEXT NOT NULL DEFAULT '[]',
          style_preset TEXT NOT NULL DEFAULT '',
          preset_id TEXT NOT NULL DEFAULT '',
          platform_override TEXT NOT NULL DEFAULT '',
          renwei_enabled INTEGER NOT NULL DEFAULT 1,
          auto_temp_enabled INTEGER NOT NULL DEFAULT 1,
          style_note TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    cols = {str(r[1]) for r in conn.execute("PRAGMA table_info(app_studio_voice_profile)").fetchall()}
    migrations = (
        ("preset_id", "TEXT NOT NULL DEFAULT ''"),
        ("platform_override", "TEXT NOT NULL DEFAULT ''"),
        ("renwei_enabled", "INTEGER NOT NULL DEFAULT 1"),
        ("auto_temp_enabled", "INTEGER NOT NULL DEFAULT 1"),
        ("style_note", "TEXT NOT NULL DEFAULT ''"),
        ("anti_ai_enabled", "INTEGER NOT NULL DEFAULT 1"),
    )
    for col_name, col_def in migrations:
        if col_name not in cols:
            try:
                conn.execute(f"ALTER TABLE app_studio_voice_profile ADD COLUMN {col_name} {col_def}")
            except sqlite3.OperationalError:
                pass


def _ensure_wiki_note_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_wiki_note(
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES project(id),
          branch_id TEXT NOT NULL DEFAULT 'main',
          slug TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL,
          note_type TEXT NOT NULL DEFAULT '人物',
          aliases_json TEXT NOT NULL DEFAULT '[]',
          tags_json TEXT NOT NULL DEFAULT '[]',
          properties_json TEXT NOT NULL DEFAULT '{}',
          markdown_body TEXT NOT NULL DEFAULT '',
          outlinks_json TEXT NOT NULL DEFAULT '[]',
          source_entity_id TEXT NOT NULL DEFAULT '',
          pinned INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )


def _ensure_studio_db_ready(service: Any, conn: sqlite3.Connection) -> None:
    """按 DB_PATH 缓存单次初始化：开启 SQLite WAL 模式、创建扩展表及热查询索引，消除请求期重复 DDL。"""
    db_key = str(getattr(service, "DB_PATH", "") or "")
    cacheable = bool(db_key and db_key != ":memory:")

    def schema_ready() -> bool:
        if not cacheable or db_key not in _INITIALIZED_DBS:
            return False
        return conn.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' "
            "AND name IN ('app_studio_volume_stage', 'app_studio_partner_proposal', 'app_studio_partner_tx', 'app_studio_partner_op')"
        ).fetchone()[0] >= 4

    if schema_ready():
        return
    with _INIT_DB_LOCK:
        if schema_ready():
            return
        wal_ok = False
        try:
            mode_row = conn.execute("PRAGMA journal_mode=WAL").fetchone()
            wal_ok = bool(mode_row and str(mode_row[0]).lower() == "wal")
            conn.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.DatabaseError:
            wal_ok = False
        _ensure_project_profile_schema(conn)
        _ensure_role_routing_schema(conn)
        _ensure_editorial_policy_schema(conn)
        _ensure_voice_profile_schema(conn)
        _ensure_wiki_note_schema(conn)
        from . import moyu_studio_outline, moyu_studio_partner
        moyu_studio_outline.ensure_outline_schema(conn)
        moyu_studio_partner.ensure_partner_schema(conn)
        studio_indexes = (
            "CREATE INDEX IF NOT EXISTS idx_studio_event_proj_type ON event_log(project_id, event_type)",
            "CREATE INDEX IF NOT EXISTS idx_studio_wiki_scope ON app_studio_wiki_note(project_id, branch_id, note_type)",
            "CREATE INDEX IF NOT EXISTS idx_studio_wiki_title ON app_studio_wiki_note(project_id, branch_id, title)",
            "CREATE INDEX IF NOT EXISTS idx_studio_doc_node_scope ON document_node(project_id, branch_id, kind, ordinal)",
            "CREATE INDEX IF NOT EXISTS idx_studio_doc_rev_node ON document_revision(document_node_id)",
            "CREATE INDEX IF NOT EXISTS idx_studio_branch_proj_status ON branch(project_id, status)",
            "CREATE INDEX IF NOT EXISTS idx_studio_actor_proj_kind ON actor(project_id, kind)",
            "CREATE INDEX IF NOT EXISTS idx_studio_entity_proj_status ON entity(project_id, status)",
            "CREATE INDEX IF NOT EXISTS idx_studio_cand_mem_scope ON candidate_memory(project_id, branch_id, status)",
            "CREATE INDEX IF NOT EXISTS idx_studio_cand_mem_span ON candidate_memory(source_span_id)",
            "CREATE INDEX IF NOT EXISTS idx_studio_assertion_scope ON assertion(project_id, branch_id, state)",
            "CREATE INDEX IF NOT EXISTS idx_studio_char_state_scope ON character_state(project_id, branch_id, entity_id)",
            "CREATE INDEX IF NOT EXISTS idx_studio_source_span_scope ON source_span(project_id, document_node_id, status)",
            "CREATE INDEX IF NOT EXISTS idx_studio_plot_item_scope ON app_plot_item(project_id, branch_id, stage)",
            "CREATE INDEX IF NOT EXISTS idx_studio_quota_scope ON app_quota_reservation(project_id, day, status)",
        )
        for idx_sql in studio_indexes:
            try:
                conn.execute(idx_sql)
            except sqlite3.DatabaseError:
                pass
        if cacheable and wal_ok:
            _INITIALIZED_DBS.add(db_key)


@contextlib.contextmanager
def _db_session(service: Any):
    """安全管理 SQLite 连接生命周期：退出块时必执行 conn.close()，彻底根治句柄泄漏。"""
    conn = service.connect()
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def _read_voice_profile(conn: sqlite3.Connection, project_id: str) -> dict[str, Any]:
    """严格只读地读取作品文风档案（绝不在读路径执行 DDL，避免与外层事务自死锁）。"""
    row = None
    col_tier = 2  # 2=v91含anti_ai_enabled, 1=v90, 0=旧5列
    try:
        row = conn.execute(
            "SELECT sample_text, banned_words_json, style_preset, preset_id, platform_override, "
            "renwei_enabled, auto_temp_enabled, style_note, anti_ai_enabled, updated_at "
            "FROM app_studio_voice_profile WHERE project_id = ?",
            (project_id,),
        ).fetchone()
    except sqlite3.OperationalError:
        col_tier = 1
        try:
            row = conn.execute(
                "SELECT sample_text, banned_words_json, style_preset, preset_id, platform_override, "
                "renwei_enabled, auto_temp_enabled, style_note, updated_at "
                "FROM app_studio_voice_profile WHERE project_id = ?",
                (project_id,),
            ).fetchone()
        except sqlite3.OperationalError:
            col_tier = 0
            try:
                row = conn.execute(
                    "SELECT sample_text, banned_words_json, style_preset, updated_at "
                    "FROM app_studio_voice_profile WHERE project_id = ?",
                    (project_id,),
                ).fetchone()
            except sqlite3.OperationalError:
                row = None
    if row is None:
        return {
            "sample_text": "",
            "banned_words": [],
            "style_preset": "",
            "preset_id": "",
            "platform_override": "",
            "renwei_enabled": True,
            "auto_temp_enabled": True,
            "anti_ai_enabled": True,
            "style_note": "",
            "updated_at": "",
            "has_row": False,
        }
    try:
        raw_words = json.loads(row["banned_words_json"] or "[]")
    except json.JSONDecodeError:
        raw_words = []
    banned = [str(w).strip()[:40] for w in raw_words if isinstance(w, str) and w.strip()][:80] if isinstance(raw_words, list) else []
    legacy_sp = str(row["style_preset"] or "").strip()[:80]
    preset_id = str(row["preset_id"] or "").strip()[:80] if col_tier >= 1 else ""
    platform_override = str(row["platform_override"] or "").strip()[:40] if col_tier >= 1 else ""
    renwei_enabled = bool(int(row["renwei_enabled"]) if row["renwei_enabled"] is not None else 1) if col_tier >= 1 else True
    auto_temp_enabled = bool(int(row["auto_temp_enabled"]) if row["auto_temp_enabled"] is not None else 1) if col_tier >= 1 else True
    anti_ai_enabled = bool(int(row["anti_ai_enabled"]) if row["anti_ai_enabled"] is not None else 1) if col_tier >= 2 else True
    style_note = str(row["style_note"] or "").strip()[:300] if col_tier >= 1 else ""
    if not style_note and legacy_sp:
        from . import moyu_studio_style
        if legacy_sp not in moyu_studio_style.STYLE_PRESET_BY_ID:
            style_note = legacy_sp
        elif not preset_id:
            preset_id = legacy_sp
    return {
        "sample_text": str(row["sample_text"] or "")[:4000],
        "banned_words": banned,
        "style_preset": legacy_sp,
        "preset_id": preset_id,
        "platform_override": platform_override,
        "renwei_enabled": renwei_enabled,
        "auto_temp_enabled": auto_temp_enabled,
        "anti_ai_enabled": anti_ai_enabled,
        "style_note": style_note,
        "updated_at": str(row["updated_at"] or ""),
        "has_row": True,
    }


def _read_project_style_context(
    conn: sqlite3.Connection, project_id: str, branch_id: str
) -> dict[str, Any]:
    """读取当前作品的文风配置、平台、题材、频道、简介与立项宪章（纯只读查询，绝不执行 DDL）。"""
    vp = _read_voice_profile(conn, project_id)
    charter = _read_project_charter(conn, project_id, branch_id)
    prof_row = None
    try:
        prof_row = conn.execute(
            "SELECT channel, platform, tags_json, target_chapters, total_volumes, words_per_chapter "
            "FROM app_studio_project_profile WHERE project_id = ?",
            (project_id,),
        ).fetchone()
    except sqlite3.OperationalError:
        try:
            prof_row = conn.execute(
                "SELECT channel, platform, tags_json, target_chapters "
                "FROM app_studio_project_profile WHERE project_id = ?",
                (project_id,),
            ).fetchone()
        except sqlite3.OperationalError:
            prof_row = None
    meta_row = None
    try:
        meta_row = conn.execute(
            "SELECT genre, summary FROM app_project_meta WHERE project_id = ?",
            (project_id,),
        ).fetchone()
    except sqlite3.OperationalError:
        meta_row = None
    has_studio_outline_marker = False
    try:
        has_studio_outline_marker = bool(
            conn.execute(
                "SELECT 1 FROM app_studio_volume_guide WHERE project_id = ? AND branch_id = ? LIMIT 1",
                (project_id, branch_id),
            ).fetchone()
            or conn.execute(
                "SELECT 1 FROM app_studio_volume_stage WHERE project_id = ? AND branch_id = ? LIMIT 1",
                (project_id, branch_id),
            ).fetchone()
        )
    except sqlite3.OperationalError:
        has_studio_outline_marker = False
    if not has_studio_outline_marker:
        try:
            bp_chk = conn.execute(
                "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
                (project_id, branch_id),
            ).fetchone()
            bp_txt = str((bp_chk["payload_json"] if bp_chk else "") or "")
            if any(m in bp_txt for m in ("【全书立项总览】", "vol_v33_", "vol_con_", "vol_ai_", "plan_v33_")):
                has_studio_outline_marker = True
        except sqlite3.OperationalError:
            pass
    platform = str(
        vp.get("platform_override")
        or (charter.get("platform") if isinstance(charter, Mapping) else "")
        or (prof_row["platform"] if prof_row else "")
        or ""
    ).strip()
    genre = str(
        (charter.get("genre") if isinstance(charter, Mapping) else "")
        or (meta_row["genre"] if meta_row else "")
        or ""
    ).strip()
    channel = str(
        (charter.get("channel") if isinstance(charter, Mapping) else "")
        or (prof_row["channel"] if prof_row else "")
        or ""
    ).strip()
    summary = str(meta_row["summary"] if meta_row else "").strip()[:400]
    tags = _decode_tags_json(prof_row["tags_json"]) if prof_row else []
    has_profile_hint = bool(
        prof_row and (str(prof_row["platform"] or "").strip() or str(prof_row["channel"] or "").strip())
    )
    has_studio_context = bool(
        vp.get("has_row")
        or (isinstance(charter, Mapping) and charter.get("is_conception_charter"))
        or has_profile_hint
        or has_studio_outline_marker
    )
    return {
        "voice_profile": vp,
        "charter": charter,
        "platform": platform,
        "genre": genre,
        "channel": channel,
        "summary": summary,
        "tags": tags,
        "has_studio_context": has_studio_context,
    }


def _decode_rev_blob(raw_val: Any) -> str:
    if isinstance(raw_val, (bytes, bytearray)):
        return bytes(raw_val).decode("utf-8", errors="replace")
    return str(raw_val or "")


def _single_chapter_bundle(
    conn: sqlite3.Connection,
    service: Any,
    project_id: str,
    branch_id: str,
    chapter_id: str | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None, int, int]:
    """轻量读取单章与上一章（仅解码目标 1–2 章 BLOB，避免全书 chapter_rows N+1 扫描）。"""
    ordered = conn.execute(
        "SELECT id, title, ordinal FROM document_node "
        "WHERE project_id = ? AND branch_id = ? AND kind = 'chapter' "
        "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = document_node.id) "
        "ORDER BY ordinal ASC, rowid ASC",
        (project_id, branch_id),
    ).fetchall()
    total = len(ordered)
    if not ordered:
        return None, None, 0, 0
    target_idx = -1
    want = str(chapter_id or "").strip()
    if want:
        for i, row in enumerate(ordered):
            if row["id"] == want:
                target_idx = i
                break
        if target_idx < 0:
            return None, None, 0, total
    else:
        target_idx = total - 1

    def _load_one(node_row: sqlite3.Row) -> dict[str, Any]:
        cid = node_row["id"]
        rev = conn.execute(
            "SELECT id, content_hash, canonical_text FROM document_revision "
            "WHERE document_node_id = ? AND branch_id = ? ORDER BY rowid DESC LIMIT 1",
            (cid, branch_id),
        ).fetchone()
        meta = conn.execute(
            "SELECT status, chapter_goal, scene_plan, pov, foreshadowing_op, hook, recap, next_brief, "
            "review_status, updated_at FROM app_chapter_meta WHERE chapter_id = ?",
            (cid,),
        ).fetchone()
        body = _decode_rev_blob(rev["canonical_text"]) if rev is not None else ""
        body_hash = str(rev["content_hash"]) if rev is not None and rev["content_hash"] else service.hash_text(body)
        return {
            "id": cid,
            "title": str(node_row["title"] or ""),
            "ordinal": int(node_row["ordinal"] or 0),
            "revision_id": str(rev["id"]) if rev is not None else "",
            "body": body,
            "body_hash": body_hash,
            "status": str(meta["status"] or "草稿") if meta is not None else "草稿",
            "chapter_goal": str(meta["chapter_goal"] or "") if meta is not None else "",
            "scene_plan": str(meta["scene_plan"] or "") if meta is not None else "",
            "pov": str(meta["pov"] or "") if meta is not None else "",
            "foreshadowing_op": str(meta["foreshadowing_op"] or "") if meta is not None else "",
            "hook": str(meta["hook"] or "") if meta is not None else "",
            "recap": str(meta["recap"] or "") if meta is not None else "",
            "next_brief": str(meta["next_brief"] or "") if meta is not None else "",
            "review_status": str(meta["review_status"] or "unreviewed") if meta is not None else "unreviewed",
        }

    cur_ch = _load_one(ordered[target_idx])
    prev_ch = _load_one(ordered[target_idx - 1]) if target_idx > 0 else None
    return cur_ch, prev_ch, target_idx + 1, total


def _sample_audit_excerpt(text: str) -> str:
    """保真送审切片：8000 字内完整送审，超长章保留开头 + 中段 + 完整结尾钩子，绝不切掉断章钩子。"""
    raw = str(text or "").strip()
    if len(raw) <= 8000:
        return raw
    mid = max(2800, (len(raw) - 1800) // 2)
    return (
        f"{raw[:2800]}\n\n"
        "【…中段略，以下为中段关键冲突推进…】\n\n"
        f"{raw[mid:mid + 1800]}\n\n"
        "【…以下为章末完整收束与断章钩子…】\n\n"
        f"{raw[-2600:]}"
    )


_WIKILINK_RE = re.compile(r"!?\[\[([^\[\]\|#]+?)(?:#[^\[\]\|]+)?(?:\|[^\[\]]+)?\]\]")
_OBSIDIAN_TAG_RE = re.compile(r"(?:^|[\s，。、；;（(])#([\u4e00-\u9fffA-Za-z0-9_/\-]{1,32})")
_VALID_WIKI_TYPES: tuple[str, ...] = ("人物", "世界观", "规则", "势力", "地点", "物品", "伏笔", "事件", "章节", "笔记")


def _extract_wikilinks(text: str) -> list[str]:
    if not text:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for m in _WIKILINK_RE.finditer(text):
        target = m.group(1).strip()
        if target and target not in seen:
            seen.add(target)
            out.append(target)
    return out[:60]


def _extract_obsidian_tags(text: str) -> list[str]:
    if not text:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for m in _OBSIDIAN_TAG_RE.finditer(text):
        t = m.group(1).strip().strip("/")
        if t and t not in seen:
            seen.add(t)
            out.append(t)
    return out[:24]


def _render_obsidian_frontmatter(props: Mapping[str, Any]) -> str:
    lines = ["---"]
    for k, v in props.items():
        if v is None or v == "" or v == [] or v == {}:
            continue
        if isinstance(v, bool):
            lines.append(f"{k}: {'true' if v else 'false'}")
        elif isinstance(v, (int, float)):
            lines.append(f"{k}: {v}")
        elif isinstance(v, list):
            lines.append(f"{k}:")
            for item in v[:20]:
                s = str(item).replace("\\", "\\\\").replace('"', '\\"').strip()
                if s:
                    lines.append(f'  - "{s}"')
        else:
            s = str(v).replace("\n", " ").replace("\\", "\\\\").replace('"', '\\"').strip()
            if s:
                lines.append(f'{k}: "{s}"')
    lines.append("---")
    return "\n".join(lines)


_DEATH_STATE_RE = re.compile(r"(?:亡故|已死|身死|死亡|陨落|毙命)")
_ALIVE_NEG_RE = re.compile(r"(?:存活|未死|没死|假死|生还|尚在|健在)")
_ISO_PREFIX_RE = re.compile(r"^\d{4}-\d{2}-\d{2}")
_SANDBOX_EVOLVING_ATTRS = frozenset({
    "当前位置", "位置", "地点", "所在", "去向",
    "伤势状态", "伤势", "当前境界", "境界", "修为",
    "持有物品/能力", "持有", "情绪", "心情", "状态",
})


def _is_dead_state(attr_s: str, val_s: str) -> bool:
    return bool(_DEATH_STATE_RE.search(f"{attr_s} {val_s}") and not _ALIVE_NEG_RE.search(str(val_s or "")))


def _active_chapter_ordinal_map(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
) -> dict[str, int]:
    """按未删除活跃章节顺序计算稳定的 1-based 章节序，避免软删除造成序号空洞与未来章节防剧透漏网。"""
    rows = conn.execute(
        "SELECT id FROM document_node WHERE project_id = ? AND branch_id = ? AND kind = 'chapter' "
        "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = document_node.id) "
        "ORDER BY ordinal ASC, rowid ASC",
        (project_id, branch_id),
    ).fetchall()
    return {str(r["id"]): idx for idx, r in enumerate(rows, start=1)}


def _resolve_current_ordinal(
    chapter_ord_map: Mapping[str, int],
    current_chapter_id: str | None,
    current_ordinal: int | None,
) -> int | None:
    if current_ordinal is not None:
        return current_ordinal
    if current_chapter_id and str(current_chapter_id) in chapter_ord_map:
        return chapter_ord_map[str(current_chapter_id)]
    return None


def _resolve_allowed_entity_ids(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    *,
    current_chapter_id: str | None = None,
    current_ordinal: int | None = None,
    allow_future: bool = False,
) -> set[str] | None:
    """在 allow_future=False 时严格按 app_entity_scope 与视角边界过滤实体，防止未出场/私密/计划设定提前泄露。"""
    if allow_future:
        return None
    try:
        from . import moyu_context, moyu_records
        has_scope_tbl = (
            conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_entity_scope'").fetchone()
            is not None
        )
        if not has_scope_tbl:
            return None
        ent_rows = conn.execute(
            "SELECT e.id, e.canonical_name, e.aliases_json, s.scope_json "
            "FROM entity e LEFT JOIN app_entity_scope s ON s.entity_id = e.id "
            "WHERE e.project_id = ? AND e.status != 'archived'",
            (project_id,),
        ).fetchall()
        pov_ids: list[str] = []
        if current_chapter_id:
            prow = conn.execute("SELECT pov FROM app_chapter_meta WHERE chapter_id = ?", (current_chapter_id,)).fetchone()
            pov_raw = str(prow["pov"] or "").strip() if prow else ""
            if pov_raw:
                tokens = [t.strip() for t in re.split(r"[,，、/\s]+", pov_raw) if t.strip()]
                for er in ent_rows:
                    eid = str(er["id"])
                    nm = str(er["canonical_name"] or "").strip()
                    aliases = _decode_tags_json(er["aliases_json"])
                    names = {eid, nm, *aliases} - {""}
                    if any(tok in names or (len(nm) >= 2 and nm in pov_raw) for tok in tokens):
                        pov_ids.append(eid)
        policy = moyu_context.ScopePolicy(
            project_id=project_id,
            branch_id=branch_id,
            chapter_upper=current_ordinal,
            pov_entity_ids=tuple(dict.fromkeys(pov_ids)),
            narrator_mode="limited",
            allow_plans=False,
            include_current=True,
        )
        allowed: set[str] = set()
        chapters = {cid: {"chapter_number": n}
                    for cid, n in _active_chapter_ordinal_map(conn, project_id, branch_id).items()}
        for er in ent_rows:
            eid = str(er["id"])
            raw_sc = er["scope_json"]
            if not raw_sc:
                allowed.add(eid)
                continue
            sc = moyu_records.decode_scope(raw_sc)
            if not sc:
                allowed.add(eid)
                continue
            dec = moyu_context.scope_decision(
                {**sc, "project_id": project_id, "entity_id": eid},
                policy,
                kind="entity", chapters=chapters,
            )
            if dec.get("allowed"):
                allowed.add(eid)
        return allowed
    except (sqlite3.Error, ValueError):
        # 已设置但无法读取的限制不能退回到全书可见。
        return set()


def _chapter_plot_stages(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    chapter_ord_map: Mapping[str, int],
    current_ordinal: int | None,
) -> dict[str, str | None]:
    """按章查看时只展示本书当前分支中截至本章可核对的伏笔阶段。"""
    if current_ordinal is None:
        return {}
    stage_names = ("setup", "develop", "payoff")
    rank = {"plant": 0, "develop": 1, "payoff": 2}
    visible: dict[str, int] = {}
    hidden: set[str] = set()
    hidden_stage: dict[str, int] = {}
    for row in conn.execute(
        "SELECT l.plot_id, l.chapter_id, l.kind, p.stage FROM app_foreshadow_link l "
        "JOIN app_plot_item p ON p.id=l.plot_id AND p.project_id=l.project_id AND p.branch_id=l.branch_id "
        "WHERE l.project_id=? AND l.branch_id=? AND p.archived=0",
        (project_id, branch_id),
    ):
        # 没有指定章节的看板关联适用于全书。有章节却找不到时不能当成全书关联。
        chapter_id = str(row["chapter_id"] or "").strip()
        ordinal = chapter_ord_map.get(chapter_id)
        key = str(row["plot_id"])
        level = rank.get(row["kind"], -1)
        if not chapter_id or (ordinal is not None and ordinal <= current_ordinal):
            visible[key] = max(visible.get(key, -1), level)
        else:
            hidden.add(key)
            if level >= 0 and stage_names[level] == row["stage"]:
                hidden_stage[key] = level

    # 只回退确由不可见来源支持的阶段。无来源的手工看板和作者主动下调的阶段不动。
    result: dict[str, str | None] = {key: None for key in hidden if key not in visible}
    for key, stage in hidden_stage.items():
        if 0 <= visible.get(key, -1) < stage:
            result[key] = stage_names[visible[key]]
    return result


def _next_monotonic_iso_pair(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    entity_id: str,
    attribute: str,
    *,
    attributes: Sequence[str] | None = None,
) -> tuple[str, str]:
    """为角色状态演进生成严格递增的 ISO-8601 (close_ts, open_ts) 对，覆盖同义属性全组并确保 open_ts > close_ts。"""
    base_dt = datetime.now(timezone.utc).replace(microsecond=0)
    max_dt: datetime | None = None
    attr_list = tuple(dict.fromkeys([str(a) for a in (attributes or (attribute,)) if str(a).strip()])) or (attribute,)
    placeholders = ",".join("?" for _ in attr_list)
    for row in conn.execute(
        f"SELECT valid_start, valid_end FROM character_state "
        f"WHERE project_id = ? AND branch_id = ? AND entity_id = ? AND attribute IN ({placeholders})",
        (project_id, branch_id, entity_id, *attr_list),
    ).fetchall():
        for raw_ts in (row["valid_start"], row["valid_end"]):
            s = str(raw_ts or "").strip()
            if not s or not _ISO_PREFIX_RE.match(s):
                continue
            try:
                parsed = datetime.fromisoformat(s.replace("Z", "+00:00"))
                if parsed.tzinfo is None:
                    parsed = parsed.replace(tzinfo=timezone.utc)
                else:
                    parsed = parsed.astimezone(timezone.utc)
                parsed = parsed.replace(microsecond=0)
                if max_dt is None or parsed > max_dt:
                    max_dt = parsed
            except ValueError:
                continue
    if max_dt is not None and base_dt <= max_dt:
        base_dt = max_dt + timedelta(seconds=1)
    close_dt = base_dt
    open_dt = close_dt + timedelta(seconds=1)
    return close_dt.isoformat(), open_dt.isoformat()


def _memory_candidates(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    # 立项宪章独立注入，不占作者手选常驻配额。手选优先于自动激活的规则卡。
    candidates = [
        n for n in nodes
        if n.get("in_active_chain") and n.get("source_kind") in {"custom_note", "entity"}
        and n.get("slug") != _CHARTER_NOTE_SLUG and n.get("title") != _CHARTER_NOTE_TITLE
    ]
    candidates.sort(key=lambda n: (
        not n.get("pinned"), not n.get("note_id"), n.get("hop", 9),
    ))
    return candidates


def _pin_info(node: Mapping[str, Any]) -> dict[str, Any]:
    return {"title": node["title"], "long": len(" ".join(str(node.get("markdown_body") or "").split())) > moyu_studio_memory.PIN_CHARS}


_WIKI_ENTITY_SELECT = (
    "SELECT e.id, e.kind, e.canonical_name, e.aliases_json, COALESCE(m.description, '') AS description, "
    "COALESCE(m.updated_at, '') AS updated_at FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id=e.id "
    "WHERE e.project_id=? AND e.status!='archived' "
)


def _wiki_note_revision(project_id: str, branch_id: str, note: sqlite3.Row | None, entity: sqlite3.Row | None) -> str:
    """核对实际稿件和共用设定，不能只凭秒级时间或图谱临时计算的标签。"""
    original = [project_id, branch_id, dict(note) if note else None, dict(entity) if entity else None]
    return hashlib.sha256(json.dumps(original, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _build_obsidian_wiki_graph(
    conn: sqlite3.Connection,
    service: Any,
    project_id: str,
    branch_id: str,
    *,
    current_chapter_id: str | None = None,
    current_ordinal: int | None = None,
    seed_text: str = "",
    allow_future: bool = True,
    include_all_chapter_bodies: bool = True,
    selection: moyu_studio_memory.LedgerSelection | None = None,
) -> dict[str, Any]:
    """将全书设定卡、人物状态、人物关系、伏笔、时间线、章节与双链笔记编织成墨屿实时记忆中枢图谱。"""
    if selection is None:
        selection = moyu_studio_memory.LedgerSelection()
    nodes: dict[str, dict[str, Any]] = {}
    title_index: dict[str, str] = {}

    def _register_title(nid: str, title: str, aliases: Sequence[str] = ()) -> None:
        t = str(title or "").strip()
        if t:
            title_index.setdefault(t.lower(), nid)
        for al in aliases:
            a = str(al or "").strip()
            if a and len(a) >= 2:
                title_index.setdefault(a.lower(), nid)

    chapter_ord_map = _active_chapter_ordinal_map(conn, project_id, branch_id)
    current_ordinal = _resolve_current_ordinal(chapter_ord_map, current_chapter_id, current_ordinal)
    allowed_eids = _resolve_allowed_entity_ids(
        conn,
        project_id,
        branch_id,
        current_chapter_id=current_chapter_id,
        current_ordinal=current_ordinal,
        allow_future=allow_future,
    )
    plot_stages = (
        _chapter_plot_stages(conn, project_id, branch_id, chapter_ord_map, current_ordinal)
        if not allow_future
        else {}
    )

    states_by_entity: dict[str, dict[str, str]] = {}
    for sr in moyu_studio_memory.ledger_states(
        conn, project_id, branch_id, chapter_ord_map, current_ordinal,
        selection=selection, allow_future=allow_future, limit=120,
    ):
        eid = str(sr["entity_id"])
        if allowed_eids is not None and eid not in allowed_eids:
            continue
        attr = str(sr["attribute"] or "").strip()
        if not attr:
            continue
        raw_v = sr["value_json"]
        try:
            v = json.loads(raw_v) if isinstance(raw_v, str) else raw_v
        except Exception:
            v = raw_v
        vs = json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else str(v or "").strip()
        if vs:
            states_by_entity.setdefault(eid, {}).setdefault(attr, vs[:80])

    custom_by_entity: dict[str, sqlite3.Row] = {}
    try:
        custom_rows = conn.execute(
            "SELECT * FROM app_studio_wiki_note WHERE project_id = ? AND branch_id = ? "
            "ORDER BY pinned DESC, updated_at DESC, rowid DESC",
            (project_id, branch_id),
        ).fetchall()
    except sqlite3.OperationalError:
        custom_rows = []
    for cr in custom_rows:
        seid = str(cr["source_entity_id"] or "").strip()
        if seid:
            custom_by_entity.setdefault(seid, cr)

    def _extract_role_meta(kind_s: str, desc_s: str) -> tuple[str, str]:
        if kind_s != "人物":
            return "", "neutral"
        m = re.search(r"【(?:定位|身份定位|角色定位)】\s*([^\n，。；;]{1,18})", desc_s)
        badge = m.group(1).strip() if m else ""
        probe = f"{badge} {desc_s[:160]}"
        if re.search(r"(?:主角|男主|女主|主人公|第一主角)", badge or probe[:40]):
            return badge or "主角", "protagonist"
        if re.search(r"(?:反派|强敌|宿敌|死敌|对手|BOSS| boss|敌对|追杀|幕后黑手|大反派|仇敌)", badge or probe[:80]):
            return badge or "反派", "hostile"
        if re.search(r"(?:搭档|助力|盟友|伙伴|师父|导师|挚友|恋人|红颜|知己|同门|家族|亲人|护道)", badge or probe[:80]):
            return badge or "助力", "ally"
        return badge, "neutral"

    def _classify_rel_polarity(rel_label: str, kind_s: str) -> str:
        if kind_s == "foreshadow":
            return "foreshadow"
        if kind_s == "wikilink":
            return "wikilink"
        if kind_s == "mention":
            return "chapter" if rel_label == "出场" else "mention"
        if re.search(r"(?:敌|仇|反派|宿敌|死敌|对手|强敌|追杀|背叛|压迫|克星|对抗|威胁|冲突)", rel_label):
            return "hostile"
        if re.search(r"(?:盟|搭档|助力|友|师|徒|父|母|兄|弟|姐|妹|亲|爱|恋|妻|夫|护|助|效忠|同门|伙伴|结盟)", rel_label):
            return "ally"
        if re.search(r"(?:持有|绑定|所属|出身|统治|掌管|规则|克制|机制|归属)", rel_label):
            return "rule"
        return "neutral"

    def _make_graph_label(src_kind: str, kind_s: str, title_s: str, ord_i: int = 0) -> str:
        clean = re.sub(r"^《[^》]{1,24}》\s*", "", title_s).strip() or title_s
        if src_kind == "plot":
            clean = re.sub(r"^伏笔[:：]\s*", "", clean)
            m_br = re.match(r"^【([^】]{2,14})】", clean)
            if m_br:
                rest = clean[m_br.end():].strip()
                return f"{m_br.group(1)}·{rest[:6]}" + ("…" if len(rest) > 6 else "") if rest else m_br.group(1)
            return clean[:12] + ("…" if len(clean) > 12 else "")
        if src_kind == "chapter":
            m_ch = re.match(r"^(第\s*\d+\s*章)\s*(.*)$", clean)
            if m_ch:
                short_sub = m_ch.group(2).strip()
                return f"{m_ch.group(1).replace(' ', '')} {short_sub[:7]}" + ("…" if len(short_sub) > 7 else "") if short_sub else m_ch.group(1).replace(" ", "")
            return (f"第{ord_i}章 " if ord_i else "") + clean[:9] + ("…" if len(clean) > 9 else "")
        return clean[:12] + ("…" if len(clean) > 12 else "")

    ent_rows = conn.execute(
        _WIKI_ENTITY_SELECT + "ORDER BY e.rowid ASC LIMIT 200", (project_id,),
    ).fetchall()
    # 超出常规图谱上限的关联笔记仍随原卡显示，归档或找不到原卡时不可当成独立笔记。
    if len(ent_rows) == 200 and custom_by_entity:
        known = {row["id"] for row in ent_rows}
        if custom_by_entity.keys() - known:
            linked = conn.execute(
                _WIKI_ENTITY_SELECT + "AND e.id IN (SELECT source_entity_id FROM app_studio_wiki_note "
                "WHERE project_id=? AND branch_id=?) ORDER BY e.rowid",
                (project_id, project_id, branch_id),
            )
            ent_rows.extend(row for row in linked if row["id"] not in known)
    ent_id_to_nid: dict[str, str] = {}
    for ent_idx, er in enumerate(ent_rows):
        eid = str(er["id"])
        if eid in selection.excluded_records or (allowed_eids is not None and eid not in allowed_eids):
            continue
        title = str(er["canonical_name"] or "").strip()
        if not title:
            continue
        nid = f"entity:{eid}"
        ent_id_to_nid[eid] = nid
        aliases = _decode_tags_json(er["aliases_json"])
        desc = str(er["description"] or "")
        kind = str(er["kind"] or "其他").strip()
        custom = custom_by_entity.get(eid)
        props: dict[str, Any] = {"type": kind, "aliases": aliases, "status": "active"}
        st_map = states_by_entity.get(eid) or {}
        if st_map:
            props.update(st_map)
        md_body = desc
        tags = [f"类型/{kind}"]
        pinned = 1 if ("立项档案" in title or "世界观" in title or kind == "规则") else 0
        updated_at = str(er["updated_at"] or "")
        note_db_id = ""
        if custom is not None:
            note_db_id = str(custom["id"])
            if custom["markdown_body"]:
                md_body = str(custom["markdown_body"])
            try:
                cprops = json.loads(custom["properties_json"] or "{}")
                if isinstance(cprops, dict):
                    props.update(cprops)
            except Exception:
                pass
            ctags = _decode_tags_json(custom["tags_json"])
            if ctags:
                tags = list(dict.fromkeys([*tags, *ctags]))
            calias = _decode_tags_json(custom["aliases_json"])
            if calias:
                aliases = list(dict.fromkeys([*aliases, *calias]))
                props["aliases"] = aliases
            pinned = int(custom["pinned"] or 0)
            updated_at = str(custom["updated_at"] or updated_at)
        tags = list(dict.fromkeys([*tags, *_extract_obsidian_tags(md_body)]))
        role_badge, role_polarity = _extract_role_meta(kind, md_body)
        is_dead = any(_is_dead_state(ak, av) for ak, av in st_map.items())
        excerpt = re.sub(r"\s+", " ", re.sub(r"^[#>\-*]+\s*", "", md_body)).strip()[:140]
        nodes[nid] = {
            "id": nid,
            "note_id": note_db_id,
            "note_revision": _wiki_note_revision(project_id, branch_id, custom, er),
            "source_kind": "entity",
            "source_id": eid,
            "title": title,
            "graph_label": _make_graph_label("entity", kind, title),
            "role_badge": role_badge,
            "role_polarity": role_polarity,
            "is_dead": is_dead,
            "excerpt": excerpt,
            "timeline_order": 0 if kind in {"世界观", "规则"} else (1 + ent_idx * 0.01),
            "type": kind,
            "aliases": aliases,
            "tags": tags,
            "properties": props,
            "states": st_map,
            "markdown_body": md_body,
            "pinned": bool(pinned),
            "editable": True,
            "updated_at": updated_at,
        }
        _register_title(nid, title, aliases)

    for cr in custom_rows:
        seid = str(cr["source_entity_id"] or "").strip()
        if seid:
            continue
        cid_db = str(cr["id"])
        title = str(cr["title"] or "").strip()
        if not title:
            continue
        nid = f"note:{cid_db}"
        aliases = _decode_tags_json(cr["aliases_json"])
        md_body = str(cr["markdown_body"] or "")
        ntype = str(cr["note_type"] or "笔记").strip()
        try:
            props = json.loads(cr["properties_json"] or "{}")
            if not isinstance(props, dict):
                props = {}
        except Exception:
            props = {}
        props.setdefault("type", ntype)
        if aliases:
            props["aliases"] = aliases
        tags = list(dict.fromkeys([f"类型/{ntype}", *_decode_tags_json(cr["tags_json"]), *_extract_obsidian_tags(md_body)]))
        nodes[nid] = {
            "id": nid,
            "note_id": cid_db,
            "note_revision": _wiki_note_revision(project_id, branch_id, cr, None),
            "source_kind": "custom_note",
            "source_id": cid_db,
            "title": title,
            "type": ntype,
            "aliases": aliases,
            "tags": tags,
            "properties": props,
            "states": {},
            "markdown_body": md_body,
            "pinned": bool(int(cr["pinned"] or 0)),
            "editable": True,
            "updated_at": str(cr["updated_at"] or ""),
        }
        _register_title(nid, title, aliases)

    plot_id_to_nid: dict[str, str] = {}
    for pr in conn.execute(
        "SELECT id, stage, text, updated_at FROM app_plot_item "
        "WHERE project_id = ? AND branch_id = ? AND archived = 0 ORDER BY rowid DESC LIMIT 60",
        (project_id, branch_id),
    ).fetchall():
        pl_id = str(pr["id"])
        stage = plot_stages.get(pl_id, str(pr["stage"] or "setup"))
        if stage is None:
            continue
        ptxt = str(pr["text"] or "").strip()
        if not ptxt:
            continue
        stage_cn = {"setup": "已埋设", "develop": "推进中", "payoff": "已回收"}.get(stage, stage)
        short_title = f"伏笔：{ptxt[:22]}" + ("…" if len(ptxt) > 22 else "")
        nid = f"plot:{pl_id}"
        plot_id_to_nid[pl_id] = nid
        nodes[nid] = {
            "id": nid,
            "note_id": "",
            "source_kind": "plot",
            "source_id": pl_id,
            "title": short_title,
            "type": "伏笔",
            "aliases": [],
            "tags": ["类型/伏笔", f"伏笔/{stage_cn}"],
            "properties": {"type": "伏笔", "stage": stage_cn, "status": "open" if stage != "payoff" else "closed"},
            "states": {},
            "markdown_body": f"> [!warning] 伏笔状态：{stage_cn}\n> {ptxt}",
            "pinned": False,
            "editable": False,
            "updated_at": str(pr["updated_at"] or ""),
        }
        _register_title(nid, short_title)

    ch_id_to_nid: dict[str, str] = {}
    ch_bodies: dict[str, str] = {}
    ch_rows = conn.execute(
        "SELECT dn.id, dn.title, dn.ordinal, COALESCE(m.chapter_goal, '') AS goal, "
        "COALESCE(m.recap, '') AS recap, COALESCE(m.hook, '') AS hook, COALESCE(m.next_brief, '') AS next_brief, "
        "COALESCE(m.status, '草稿') AS status, COALESCE(m.updated_at, '') AS updated_at "
        "FROM document_node dn LEFT JOIN app_chapter_meta m ON m.chapter_id = dn.id "
        "WHERE dn.project_id = ? AND dn.branch_id = ? AND dn.kind = 'chapter' "
        "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = dn.id) "
        "ORDER BY dn.ordinal ASC, dn.rowid ASC LIMIT 120",
        (project_id, branch_id),
    ).fetchall()
    eligible_ch_rows = [
        r for r in ch_rows
        if not (not allow_future and current_ordinal is not None and int(r["ordinal"] or 0) > current_ordinal)
    ]
    body_target_cids = (
        [str(r["id"]) for r in eligible_ch_rows]
        if include_all_chapter_bodies
        else ([str(current_chapter_id)] if current_chapter_id else [])
    )
    if body_target_cids:
        ph = ",".join("?" for _ in body_target_cids)
        rev_rows = conn.execute(
            "SELECT r.document_node_id, r.canonical_text FROM document_revision r "
            "WHERE r.rowid IN ("
            f"  SELECT MAX(rr.rowid) FROM document_revision rr WHERE rr.branch_id = ? AND rr.document_node_id IN ({ph}) "
            "  GROUP BY rr.document_node_id"
            ")",
            [branch_id, *body_target_cids],
        ).fetchall()
        for rv in rev_rows:
            ch_bodies[str(rv["document_node_id"])] = _decode_rev_blob(rv["canonical_text"])
    for r in eligible_ch_rows:
        cid = str(r["id"])
        ord_i = int(r["ordinal"] or 0)
        body_s = ch_bodies.get(cid, "")
        nid = f"chapter:{cid}"
        ch_id_to_nid[cid] = nid
        md_lines = []
        if r["goal"]:
            md_lines.append(f"> [!info] 本章目标\n> {str(r['goal']).strip()}")
        if r["recap"]:
            md_lines.append(f"## 剧情回顾\n{str(r['recap']).strip()}")
        if r["hook"]:
            md_lines.append(f"## 断章钩子\n{str(r['hook']).strip()}")
        if r["next_brief"]:
            md_lines.append(f"## 下章交接\n{str(r['next_brief']).strip()}")
        if not md_lines and body_s:
            md_lines.append(f"## 正文节选\n{body_s[:260]}")
        nodes[nid] = {
            "id": nid,
            "note_id": "",
            "source_kind": "chapter",
            "source_id": cid,
            "title": str(r["title"] or f"第 {ord_i} 章"),
            "type": "章节",
            "ordinal": ord_i,
            "aliases": [f"第{ord_i}章", f"第 {ord_i} 章"],
            "tags": ["类型/章节", f"状态/{r['status']}"],
            "properties": {"type": "章节", "ordinal": ord_i, "status": str(r["status"]), "words": len(re.sub(r"\s+", "", body_s))},
            "states": {},
            "markdown_body": "\n\n".join(md_lines),
            "pinned": False,
            "editable": False,
            "updated_at": str(r["updated_at"] or ""),
        }
        _register_title(nid, str(r["title"] or ""), [f"第{ord_i}章"])

    event_nids: list[tuple[str, str]] = []
    ch_ord_by_id = {str(r["id"]): int(r["ordinal"] or 0) for r in ch_rows}
    try:
        ev_rows = conn.execute(
            "SELECT id, title, event_time, chapter_id, summary, ordinal, updated_at "
            "FROM app_timeline_event WHERE project_id = ? AND branch_id = ? "
            "ORDER BY ordinal ASC, rowid ASC LIMIT 120",
            (project_id, branch_id),
        ).fetchall()
    except sqlite3.OperationalError:
        ev_rows = []
    for ev in ev_rows:
        ev_id = str(ev["id"] or "").strip()
        ev_title = str(ev["title"] or "").strip()
        if not ev_id or not ev_title:
            continue
        ev_cid = str(ev["chapter_id"] or "").strip()
        ev_ch_ord = ch_ord_by_id.get(ev_cid)
        if not allow_future and current_ordinal is not None and ev_ch_ord is not None and ev_ch_ord > current_ordinal:
            continue
        ev_time = str(ev["event_time"] or "").strip()
        ev_sum = str(ev["summary"] or "").strip()
        ev_ord = int(ev["ordinal"] or 0)
        nid = f"event:{ev_id}"
        md_ev = []
        if ev_time:
            md_ev.append(f"> [!info] 时间：{ev_time}")
        if ev_sum:
            md_ev.append(ev_sum)
        nodes[nid] = {
            "id": nid,
            "note_id": "",
            "source_kind": "event",
            "source_id": ev_id,
            "title": ev_title,
            "type": "事件",
            "ordinal": ev_ord,
            "aliases": [],
            "tags": ["类型/事件"],
            "properties": {
                "type": "事件",
                "event_time": ev_time,
                "ordinal": ev_ord,
                "chapter_id": ev_cid,
            },
            "states": {},
            "markdown_body": "\n\n".join(md_ev) or f"# {ev_title}",
            "pinned": False,
            "editable": False,
            "updated_at": str(ev["updated_at"] or ""),
        }
        _register_title(nid, ev_title)
        event_nids.append((nid, ev_cid))

    edges: list[dict[str, Any]] = []
    edge_seen: set[tuple[str, str, str]] = set()
    strong_pairs: set[tuple[str, str]] = set()
    adj: dict[str, set[str]] = {nid: set() for nid in nodes}
    backlinks: dict[str, list[dict[str, Any]]] = {nid: [] for nid in nodes}
    outlinks_map: dict[str, list[dict[str, Any]]] = {nid: [] for nid in nodes}

    def _add_edge(
        src_id: str,
        dst_id: str,
        label: str,
        kind: str,
        snippet: str = "",
        *,
        polarity: str = "",
        weight: float = 1.0,
        inferred: bool = False,
        relation_id: str = "",
    ) -> None:
        if src_id == dst_id or src_id not in nodes or dst_id not in nodes:
            return
        key = (src_id, dst_id, label)
        if key in edge_seen:
            return
        edge_seen.add(key)
        pol = polarity or _classify_rel_polarity(label, kind)
        if kind in {"relation", "inferred_relation", "wikilink", "foreshadow"}:
            strong_pairs.add((min(src_id, dst_id), max(src_id, dst_id)))
        edges.append({
            "from": src_id,
            "to": dst_id,
            "label": label,
            "kind": kind,
            "polarity": pol,
            "weight": weight,
            "inferred": bool(inferred),
            "note": snippet[:120],
            "relation_id": relation_id,
        })
        adj[src_id].add(dst_id)
        adj[dst_id].add(src_id)
        outlinks_map[src_id].append({
            "id": dst_id, "title": nodes[dst_id]["title"], "type": nodes[dst_id]["type"],
            "label": label, "kind": kind, "polarity": pol, "inferred": bool(inferred), "relation_id": relation_id,
        })
        backlinks[dst_id].append({
            "id": src_id,
            "title": nodes[src_id]["title"],
            "type": nodes[src_id]["type"],
            "label": label,
            "kind": kind,
            "polarity": pol,
            "inferred": bool(inferred),
            "relation_id": relation_id,
            "snippet": snippet[:120],
        })

    for idx_ev in range(len(event_nids) - 1):
        cur_ev_nid, cur_ev_cid = event_nids[idx_ev]
        nxt_ev_nid, nxt_ev_cid = event_nids[idx_ev + 1]
        ev_lbl = "同章承接" if (cur_ev_cid and cur_ev_cid == nxt_ev_cid) else "后续演进"
        _add_edge(cur_ev_nid, nxt_ev_nid, ev_lbl, "timeline_next", polarity="neutral", weight=1.1)

    explicit_rel_pairs: set[tuple[str, str]] = set()
    for rr in moyu_studio_memory.relations_at(
        conn, project_id, branch_id, chapter_ord_map, None if allow_future else current_ordinal,
    )[:120]:
        fnid = ent_id_to_nid.get(str(rr["from_entity_id"]))
        tnid = ent_id_to_nid.get(str(rr["to_entity_id"]))
        if fnid and tnid:
            explicit_rel_pairs.add((min(fnid, tnid), max(fnid, tnid)))
            _add_edge(
                fnid, tnid, str(rr["relation_type"] or "关联"), "relation", str(rr["note"] or ""),
                weight=3.0, inferred=False, relation_id=str(rr["id"]),
            )

    # 语义关系智能推导：对于未手动建立显式关系的设定卡，从【定位】与金手指规则自动补全敌对/搭档/核心机制连线
    protagonist_nids = [
        nid for nid, n in nodes.items()
        if n["source_kind"] == "entity" and n.get("role_polarity") == "protagonist"
    ]
    if protagonist_nids:
        lead_nid = protagonist_nids[0]
        for nid, n in nodes.items():
            if nid == lead_nid or n["source_kind"] != "entity":
                continue
            pair_k = (min(nid, lead_nid), max(nid, lead_nid))
            if pair_k in explicit_rel_pairs:
                continue
            rpol = str(n.get("role_polarity") or "neutral")
            rbadge = str(n.get("role_badge") or "").strip()
            if n["type"] == "人物" and rpol in {"hostile", "ally"}:
                _add_edge(
                    nid, lead_nid, rbadge or ("敌对" if rpol == "hostile" else "搭档"),
                    "inferred_relation", "由设定卡【定位】自动识别，点击可一键转正入账",
                    polarity=rpol, weight=2.2, inferred=True,
                )
            elif n["type"] == "规则" and ("金手指" in n["title"] or "命格" in n["title"] or "系统" in n["title"] or "面板" in n["title"]):
                _add_edge(
                    lead_nid, nid, "绑定金手指", "inferred_relation",
                    "主角核心外挂机制", polarity="rule", weight=2.1, inferred=True,
                )

    for fr in conn.execute(
        "SELECT plot_id, chapter_id, kind, note FROM app_foreshadow_link "
        "WHERE project_id = ? AND branch_id = ? LIMIT 120",
        (project_id, branch_id),
    ).fetchall():
        pnid = plot_id_to_nid.get(str(fr["plot_id"]))
        cnid = ch_id_to_nid.get(str(fr["chapter_id"] or ""))
        if pnid and cnid:
            k_cn = {"plant": "埋设于", "develop": "推进于", "payoff": "回收于"}.get(str(fr["kind"] or ""), "关联")
            _add_edge(cnid, pnid, k_cn, "foreshadow", str(fr["note"] or ""), polarity="foreshadow", weight=2.2)

    searchable_targets = [
        (nid, n["title"], n["aliases"])
        for nid, n in nodes.items()
        if n["source_kind"] in {"entity", "custom_note"} and len(n["title"]) >= 2
    ]

    unresolved_nodes_map: dict[str, dict[str, Any]] = {}
    unresolved_edges: list[dict[str, Any]] = []
    unresolved_edge_seen: set[tuple[str, str]] = set()

    for nid, n in nodes.items():
        scan_text = n["markdown_body"]
        if n["source_kind"] == "chapter":
            scan_text = scan_text + "\n" + ch_bodies.get(n["source_id"], "")[:12000]
        for wl in _extract_wikilinks(scan_text):
            target_nid = title_index.get(wl.lower())
            if target_nid:
                _add_edge(nid, target_nid, "双链", "wikilink", f"[[{wl}]]", polarity="wikilink", weight=2.6)
            else:
                ghost_key = wl.strip().lower()
                if ghost_key and len(wl.strip()) >= 2:
                    gnid = f"unresolved:{_safe_filename(wl.strip())[:48] or ghost_key}"
                    if gnid not in unresolved_nodes_map:
                        unresolved_nodes_map[gnid] = {
                            "id": gnid,
                            "source_kind": "unresolved",
                            "source_id": "",
                            "title": wl.strip(),
                            "graph_label": wl.strip()[:12] + ("…" if len(wl.strip()) > 12 else ""),
                            "type": "未建双链",
                            "role_badge": "待建卡",
                            "role_polarity": "neutral",
                            "is_dead": False,
                            "unresolved": True,
                            "excerpt": f"在笔记中通过 [[{wl.strip()}]] 引用，尚未创建正式双链笔记（双击直接建卡）。",
                            "aliases": [],
                            "tags": [],
                            "properties": {"type": "未建双链", "unresolved": True},
                            "states": {},
                            "markdown_body": "",
                            "pinned": False,
                            "editable": True,
                            "degree": 0,
                            "in_active_chain": False,
                            "hop": -1,
                            "timeline_order": 999,
                            "outlinks": [],
                            "backlinks": [],
                        }
                    if (nid, gnid) not in unresolved_edge_seen:
                        unresolved_edge_seen.add((nid, gnid))
                        unresolved_edges.append({
                            "from": nid, "to": gnid, "label": "待建双链", "kind": "wikilink",
                            "polarity": "unresolved", "weight": 1.4, "inferred": False, "note": f"[[{wl.strip()}]]",
                        })
                        unresolved_nodes_map[gnid]["degree"] += 1
                        unresolved_nodes_map[gnid]["backlinks"].append({
                            "id": nid, "title": n["title"], "type": n["type"], "label": "引用待建", "kind": "wikilink", "snippet": f"[[{wl.strip()}]]",
                        })
        for tnid, ttitle, taliases in searchable_targets:
            if tnid == nid:
                continue
            # 两个节点之间已有显式/推导/双链关系时，不再叠加冗余的“提及”毛线废边
            if n["source_kind"] != "chapter" and (min(nid, tnid), max(nid, tnid)) in strong_pairs:
                continue
            hit_term = ""
            if ttitle in scan_text:
                hit_term = ttitle
            else:
                for al in taliases:
                    if len(al) >= 2 and al in scan_text:
                        hit_term = al
                        break
            if hit_term:
                pos = scan_text.find(hit_term)
                snip = scan_text[max(0, pos - 24): pos + len(hit_term) + 42].replace("\n", " ").strip()
                lbl = "出场" if n["source_kind"] == "chapter" else "提及"
                _add_edge(nid, tnid, lbl, "mention", snip, weight=1.0)

    tag_nodes_map: dict[str, dict[str, Any]] = {}
    tag_edges: list[dict[str, Any]] = []
    for nid, n in nodes.items():
        if n["source_kind"] == "chapter":
            continue
        for tg in (n.get("tags") or []):
            tclean = str(tg or "").strip().lstrip("#")
            if not tclean or tclean.startswith("类型/"):
                continue
            tnid = f"tag:{tclean}"
            if tnid not in tag_nodes_map:
                tag_nodes_map[tnid] = {
                    "id": tnid,
                    "source_kind": "tag",
                    "source_id": tclean,
                    "title": f"#{tclean}",
                    "graph_label": f"#{tclean[:10]}",
                    "type": "标签",
                    "role_badge": "标签",
                    "role_polarity": "neutral",
                    "is_dead": False,
                    "excerpt": f"包含标签 #{tclean} 的设定与双链笔记聚类节点。",
                    "aliases": [],
                    "tags": [tclean],
                    "properties": {"type": "标签"},
                    "states": {},
                    "markdown_body": "",
                    "pinned": False,
                    "editable": False,
                    "degree": 0,
                    "in_active_chain": False,
                    "hop": -1,
                    "timeline_order": 500,
                    "outlinks": [],
                    "backlinks": [],
                }
            tag_edges.append({
                "from": nid, "to": tnid, "label": f"#{tclean}", "kind": "tag",
                "polarity": "tag", "weight": 0.9, "inferred": False, "note": "",
            })
            tag_nodes_map[tnid]["degree"] += 1

    seed_ids: set[str] = set()
    if current_chapter_id and f"chapter:{current_chapter_id}" in nodes:
        seed_ids.add(f"chapter:{current_chapter_id}")
    if seed_text:
        for wl in _extract_wikilinks(seed_text):
            tnid = title_index.get(wl.lower())
            if tnid:
                seed_ids.add(tnid)
        for tnid, ttitle, taliases in searchable_targets:
            if ttitle in seed_text or any(len(al) >= 2 and al in seed_text for al in taliases):
                seed_ids.add(tnid)
    for nid, n in nodes.items():
        if n["pinned"]:
            seed_ids.add(nid)

    hop1: set[str] = set()
    for sid in seed_ids:
        hop1.update(adj.get(sid, set()))
    hop2: set[str] = set()
    for h1 in hop1:
        if nodes[h1]["source_kind"] != "chapter":
            hop2.update(adj.get(h1, set()))
    active_chain_ids = seed_ids | hop1 | {x for x in hop2 if nodes[x]["source_kind"] != "chapter"}

    node_list = []
    for n_idx, (nid, n) in enumerate(nodes.items()):
        outs = outlinks_map.get(nid, [])
        backs = backlinks.get(nid, [])
        fm_props = dict(n["properties"])
        if n["tags"]:
            fm_props["tags"] = n["tags"]
        if n["pinned"]:
            fm_props["pinned_to_ai"] = True
        full_md = _render_obsidian_frontmatter(fm_props) + "\n\n" + (n["markdown_body"] or f"# {n['title']}\n")
        ord_num = int(n.get("ordinal") or 0)
        default_order = (
            (10 + ord_num) if n["source_kind"] == "chapter"
            else (6 + n_idx * 0.05) if n["source_kind"] == "event"
            else (5 + n_idx * 0.05) if n["source_kind"] == "plot"
            else (3 + n_idx * 0.05)
        )
        node_list.append({
            **n,
            "graph_label": n.get("graph_label") or _make_graph_label(n["source_kind"], n["type"], n["title"], ord_num),
            "role_badge": n.get("role_badge") or "",
            "role_polarity": n.get("role_polarity") or "neutral",
            "is_dead": bool(n.get("is_dead", False)),
            "excerpt": n.get("excerpt") or re.sub(r"\s+", " ", re.sub(r"^[#>\-*]+\s*", "", n["markdown_body"])).strip()[:140],
            "timeline_order": float(n.get("timeline_order", default_order)),
            "full_markdown": full_md,
            "outlinks": outs,
            "backlinks": backs,
            "degree": len(outs) + len(backs),
            "in_active_chain": nid in active_chain_ids,
            "hop": 0 if nid in seed_ids else (1 if nid in hop1 else (2 if nid in active_chain_ids else -1)),
        })

    orphan_count = sum(1 for item in node_list if item["degree"] == 0 and item["source_kind"] != "chapter")
    open_plot_count = sum(1 for item in node_list if item["source_kind"] == "plot" and item["properties"].get("status") == "open")
    explicit_rel_count = sum(1 for e in edges if e["kind"] == "relation")
    inferred_rel_count = sum(1 for e in edges if e["kind"] == "inferred_relation")
    return {
        "nodes": node_list,
        "edges": edges,
        "unresolved_nodes": list(unresolved_nodes_map.values()),
        "unresolved_edges": unresolved_edges,
        "tag_nodes": list(tag_nodes_map.values()),
        "tag_edges": tag_edges,
        "active_chain_ids": sorted(active_chain_ids),
        "stats": {
            "total_nodes": len(node_list),
            "total_edges": len(edges),
            "active_chain_count": len(active_chain_ids),
            "open_foreshadow_count": open_plot_count,
            "orphan_count": orphan_count,
            "pinned_count": sum(1 for item in node_list if item["pinned"]),
            "pin_capacity": moyu_studio_memory.pin_report(
                [_pin_info(n) for n in _memory_candidates(node_list) if n["pinned"]]
            ),
            "explicit_relation_count": explicit_rel_count,
            "inferred_relation_count": inferred_rel_count,
            "unresolved_count": len(unresolved_nodes_map),
            "tag_node_count": len(tag_nodes_map),
        },
    }


def _build_obsidian_vault_zip(
    conn: sqlite3.Connection,
    service: Any,
    project_id: str,
    branch_id: str,
) -> tuple[str, bytes, dict[str, int]]:
    """将全书记忆中枢打包导出为开放标准双链知识库 ZIP（.md 双链笔记 + .canvas 关系图谱 + .base 结构化总账本）。"""
    proj = conn.execute("SELECT name FROM project WHERE id = ?", (project_id,)).fetchone()
    book_title = str(proj["name"] if proj else "未命名作品").strip() or "未命名作品"
    safe_book = _safe_filename(book_title)
    graph = _build_obsidian_wiki_graph(conn, service, project_id, branch_id, allow_future=True)
    nodes = graph["nodes"]
    edges = graph["edges"]

    folder_by_type = {
        "人物": "01-人物",
        "势力": "02-世界观与规则",
        "世界观": "02-世界观与规则",
        "规则": "02-世界观与规则",
        "地点": "02-世界观与规则",
        "物品": "02-世界观与规则",
        "伏笔": "03-伏笔与线索",
        "事件": "03-伏笔与线索",
        "章节": "04-章节记忆",
    }

    buf = io.BytesIO()
    node_rel_paths: dict[str, str] = {}
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        moc_groups: dict[str, list[str]] = {}
        for n in nodes:
            folder = folder_by_type.get(n["type"], "05-自定义双链笔记")
            fname = _safe_filename(n["title"])[:64] or _safe_filename(n["id"])
            rel_path = f"{folder}/{fname}.md"
            if rel_path in node_rel_paths.values():
                rel_path = f"{folder}/{fname}-{n['id'][-4:]}.md"
            node_rel_paths[n["id"]] = rel_path
            moc_groups.setdefault(folder, []).append(f"- [[{n['title']}]]（{n['type']} · {n['degree']} 关联）")

            sections = [n["full_markdown"].rstrip()]
            if n.get("states"):
                st_lines = "\n".join(f"- **{k}**：{v}" for k, v in n["states"].items())
                sections.append(f"## 当前实时状态\n{st_lines}")
            if n.get("outlinks"):
                ol_lines = "\n".join(f"- {ol['label']} → [[{ol['title']}]]" for ol in n["outlinks"][:24])
                sections.append(f"## 关联出链\n{ol_lines}")
            if n.get("backlinks"):
                bl_lines = "\n".join(
                    f"- [[{bl['title']}]]（{bl['label']}）" + (f"：{bl['snippet']}" if bl.get("snippet") else "")
                    for bl in n["backlinks"][:24]
                )
                sections.append(f"## 反向链接（Backlinks）\n{bl_lines}")
            zf.writestr(rel_path, "\n\n".join(sections) + "\n")

        moc_md = [
            _render_obsidian_frontmatter({
                "title": f"{book_title} · 全书记忆中枢总览",
                "type": "MOC",
                "tags": ["墨屿", "全书总览"],
                "nodes": len(nodes),
                "links": len(edges),
            }),
            f"# 《{book_title}》全书记忆中枢总览（MOC）",
            "> [!tip] 使用说明\n> 将本压缩包解压后，即可用任意支持标准 Markdown 双链、JSON Canvas（.canvas）与表格视图（.base）的本地知识库工具直接打开，完整保留「关系图谱」、[[双向链接]]、[[全书关系图谱.canvas]] 画布与 [[长篇设定总账本.base]] 总表。",
        ]
        for folder in sorted(moc_groups.keys()):
            moc_md.append(f"## {folder}\n" + "\n".join(moc_groups[folder]))
        zf.writestr("00-全书总览.md", "\n\n".join(moc_md) + "\n")

        color_by_type = {"人物": "4", "伏笔": "3", "规则": "5", "世界观": "5", "势力": "1", "地点": "2", "章节": "6"}
        canvas_nodes = []
        col_buckets: dict[str, list[dict[str, Any]]] = {}
        for n in nodes[:80]:
            col_buckets.setdefault(folder_by_type.get(n["type"], "05-自定义双链笔记"), []).append(n)
        for col_idx, folder in enumerate(sorted(col_buckets.keys())):
            for row_idx, n in enumerate(col_buckets[folder]):
                canvas_nodes.append({
                    "id": re.sub(r"[^a-zA-Z0-9_-]", "_", n["id"]),
                    "type": "file",
                    "file": node_rel_paths[n["id"]],
                    "x": col_idx * 340,
                    "y": row_idx * 170,
                    "width": 260,
                    "height": 120,
                    "color": color_by_type.get(n["type"], "4"),
                })
        valid_cids = {cn["id"] for cn in canvas_nodes}
        canvas_edges = []
        for idx, e in enumerate(edges[:160]):
            fid = re.sub(r"[^a-zA-Z0-9_-]", "_", e["from"])
            tid = re.sub(r"[^a-zA-Z0-9_-]", "_", e["to"])
            if fid in valid_cids and tid in valid_cids:
                canvas_edges.append({
                    "id": f"edge_{idx + 1}",
                    "fromNode": fid,
                    "toNode": tid,
                    "label": str(e.get("label") or ""),
                })
        zf.writestr(
            "全书关系图谱.canvas",
            json.dumps({"nodes": canvas_nodes, "edges": canvas_edges}, ensure_ascii=False, indent=2),
        )

        base_yaml = (
            "filters:\n"
            "  and:\n"
            '    - file.ext == "md"\n'
            '    - type != "MOC"\n'
            "views:\n"
            "  - type: table\n"
            '    name: "全书人物与世界设定账本"\n'
            "    order:\n"
            "      - file.name\n"
            "      - type\n"
            "      - status\n"
            "      - pinned_to_ai\n"
            "      - tags\n"
            "  - type: table\n"
            '    name: "未回收伏笔清单"\n'
            "    filters:\n"
            "      and:\n"
            '        - type == "伏笔"\n'
            '        - status == "open"\n'
            "    order:\n"
            "      - file.name\n"
            "      - stage\n"
            "      - tags\n"
        )
        zf.writestr("长篇设定总账本.base", base_yaml)

    return f"{safe_book}_墨屿记忆中枢库.zip", buf.getvalue(), {
        "notes": len(nodes),
        "links": len(edges),
        "canvas_nodes": len(canvas_nodes),
    }


def _draft_narration(text: str) -> str:
    """把整段引语替成断句符。引号未闭合时不拿余下的对白推断角色状态。"""
    quotes = {"“": "”", "‘": "’", "「": "」", "『": "』", '"': '"', "'": "'"}
    stack: list[str] = []
    result: list[str] = []
    paragraph_start = True
    for i, ch in enumerate(text):
        at_start = paragraph_start
        if not ch.isspace():
            paragraph_start = False
        elif ch in "\r\n":
            paragraph_start = True
        if ch in "'’" and 0 < i < len(text) - 1:
            neighbors = text[i - 1] + text[i + 1]
            if neighbors.isascii() and neighbors.isalpha():
                if not stack:
                    result.append(ch)
                continue
        # 同一人连续发言时，下一段的续引号也属于对白。
        if stack and at_start and stack[-1] == quotes.get(ch):
            continue
        if stack and ch == stack[-1]:
            stack.pop()
        elif ch in quotes:
            if not stack:
                result.append("。")
            stack.append(quotes[ch])
        elif not stack:
            result.append(ch)
    return "".join(result)


def _extract_modern_draft_states(
    text: str,
    name_to_ent: Mapping[str, tuple[str, str]],
) -> list[dict[str, str]]:
    """从现代中文网文白话正文中抽取已登记人物的状态变化（生死/伤势/境界/位置/持物），用于沙盒预检与完章沉淀兜底。"""
    if not text or not name_to_ent:
        return []
    person_names = sorted(
        {nm for nm, (_, kd) in name_to_ent.items() if kd == "人物" and len(nm) >= 2},
        key=len,
        reverse=True,
    )[:40]
    if not person_names:
        return []
    found: list[dict[str, str]] = []
    seen: set[tuple[str, str, str]] = set()

    def _add(en: str, attr: str, val: str, quote: str) -> None:
        if not en:
            return
        key = (en, attr, val)
        if key in seen or len(found) >= 16:
            return
        seen.add(key)
        found.append({"entity_name": en, "attribute": attr, "value": val[:60], "quote": quote[:120]})

    death_re = re.compile(r"(?:当场身死|气绝身亡|断了气|咽了气|毙命|陨落|惨死|死在|已死|身亡)")
    # 长名字要先匹配，且不能把名字内部的短名当成更近的主语。
    names = re.compile("|".join(map(re.escape, person_names)))
    condition = re.compile(r"如果|要是|假如|假设|万一|倘若|若是|(?:^|[，,])若|除非|只要|一旦|梦里|梦中|回忆|当年|是否|难道|莫非|会不会")
    reported = re.compile(
        r"听说|以为|谎称|谎报|造谣|误传|转述|据说|据称|据传|声称|宣称|宣告|传话|口信|假装|装死|假死"
        r"|(?<![小话])说(?!完|罢|着)|道\s*[:：]|告诉|撒谎|骗[他她人]|否认|怀疑|猜测"
    )
    disputed = re.compile(r"传闻|传言|谣言|讹传|假消息|谎言|谎话|不可信|不属实|并不是真的|是假的")
    denied = re.compile(r"没|未|并非|不是|不曾|不会|不能|不可能|不至于|无可能|差点|差一点|险些|几乎|避免|防止")
    contrast = re.compile(r"但|却|然而|可是|而是|实际上|事实上|其实")
    # 生死和伤势需要直接叙述。遇到亲属、旁观者或不明主语时，宁可不自动入账。
    modifiers = re.compile(
        r"(?:\s|已经|早已|终于|就此|当场|随即|只是|不幸|突然|竟然|果然|确实|顿时|最终|随后|再次|还是|只好"
        r"|其实|而是|但是|然而|可是|实际上|事实上|也|但|却|仍|已|竟|便|在[^的，,]{1,8}(?:途中|当晚|之时|之后)){0,6}"
    )

    def actor(clause: str, pos: int, previous: str, strict: bool) -> str:
        prefix = clause[:pos]
        people = list(names.finditer(prefix))
        if not people:
            name, gap = previous, prefix
        else:
            name, gap = people[-1].group(), prefix[people[-1].end():]
            if len(people) > 1 and prefix[people[-2].end():people[-1].start()] in {"被", "遭"}:
                return ""
        if not name or denied.search(prefix) or gap.startswith("的"):
            return ""
        if strict and (len(gap) > 20 or not modifiers.fullmatch(gap)):
            return ""
        return name

    injury_re = re.compile(r"(?:身受重伤|重伤吐血|吐出一口鲜血|昏迷不醒|断了一臂|废了丹田|身中剧毒|血流不止)")
    realm_re = re.compile(
        r"(?:突破(?:到|至)?|晋升(?:为|到)?|踏入|迈入|修为(?:达到|暴涨至|跌落至))\s*"
        r"([一二三四五六七八九十百千万0-9SABCDEF]+(?:阶|重|境|层|品|级|星)?[\u4e00-\u9fff]{1,8})"
    )
    loc_re = re.compile(r"(?:来到|抵达|赶到|潜入|逃到|身处|走进)\s*([\u4e00-\u9fff0-9]{2,10}(?:城|宗|派|殿|阁|府|村|镇|山|谷|岛|站|院|楼|街|港|关|区|室|馆|司|局|塔))")
    item_re = re.compile(r"(?:获得|得到|收起|握紧|拔出|觉醒|激活)了?\s*[「《“]?([\u4e00-\u9fffA-Za-z0-9+]{2,14})[」》”]?")
    item_stop = frozenset({
        "拳头", "双拳", "笑容", "笑意", "神色", "目光", "眉头", "消息", "注意", "呼吸",
        "心神", "冷汗", "机会", "信任", "回答", "沉默", "轻笑", "手掌", "手指", "脚步",
    })

    narration = _draft_narration(text[:16000])
    for part in re.finditer(r"([^。！？!?；;\r\n]+)([。！？!?；;\r\n]*)", narration):
        sent, punctuation = part.groups()
        sent = sent.strip()
        if len(sent) < 4 or "?" in punctuation or "？" in punctuation or condition.search(sent) or disputed.search(sent):
            continue
        # 有些小说会把口信正文或下一句的辟谣单独排在另一行。
        if narration[max(0, part.start() - 24):part.start()].rstrip().endswith(("：", ":")):
            continue
        tail = narration[part.end():part.end() + 32].lstrip()
        if tail.startswith(("这", "那", "此", "其实")) and disputed.search(re.split(r"[。！？!?；;\r\n]", tail)[0]):
            continue
        previous = ""
        hearsay = False
        for raw in re.split(r"[，,]", sent):
            clause = raw.strip()
            if contrast.match(clause):
                hearsay = False
            if reported.search(clause):
                hearsay = True
            if hearsay:
                previous = ""
                continue
            for pattern, attr in ((death_re, "生死状态"), (injury_re, "伤势状态")):
                match = pattern.search(clause)
                if match:
                    name = actor(clause, match.start(), previous, True)
                    _add(name, attr, "已亡故" if pattern is death_re else match.group(), sent)
            for pattern, attr in ((realm_re, "当前境界"), (loc_re, "当前位置"), (item_re, "持有物品/能力")):
                match = pattern.search(clause)
                if not match:
                    continue
                value = match.group(1)
                if pattern is item_re and (re.match(r"一个|一阵|一丝|一句|一点|这|那|他|她", value)
                                           or any(word in value for word in item_stop)):
                    continue
                _add(actor(clause, match.start(), previous, False), attr, value, sent)
            # 转折后省略主语时，只承接上一分句中能明确识别的人物。
            people = list(names.finditer(clause))
            previous = ""
            if len(people) == 1 and not clause[people[0].end():].startswith("的"):
                previous = people[0].group()
            elif (len(people) == 2 and clause[people[0].end():people[1].start()] in {"被", "遭"}
                  and re.fullmatch(r"(?:所)?(?:杀|伤|击中|打中|击倒)", clause[people[1].end():])):
                previous = people[0].group()
    return found


def _build_story_bible_snapshot(
    conn: sqlite3.Connection,
    service: Any,
    project_id: str,
    branch_id: str,
    *,
    current_chapter_id: str | None = None,
    current_ordinal: int | None = None,
    allow_future: bool = False,
    selection: moyu_studio_memory.LedgerSelection | None = None,
    include_plot_details: bool = False,
) -> dict[str, Any]:
    """聚合全书活账本（平台铁律/总纲/人物状态/关系网/时间线/全量未回收伏笔/前章回顾），供续写、返修、滚动章纲与审稿共享。"""
    if selection is None:
        selection = moyu_studio_memory.LedgerSelection()
    snap: dict[str, Any] = {
        "platform": "",
        "premise": "",
        "contract": "",
        "current_volume": "",
        "character_states": [],
        "relationships": [],
        "timeline": [],
        "open_foreshadowing": [],
        "recent_recaps": [],
        "obsidian_chain": [],
        "voice_banned_words": [],
    }
    chapter_ord_map: dict[str, int] = {}
    try:
        chapter_ord_map = _active_chapter_ordinal_map(conn, project_id, branch_id)
    except Exception:
        chapter_ord_map = {}
    current_ordinal = _resolve_current_ordinal(chapter_ord_map, current_chapter_id, current_ordinal)
    allowed_eids = _resolve_allowed_entity_ids(
        conn,
        project_id,
        branch_id,
        current_chapter_id=current_chapter_id,
        current_ordinal=current_ordinal,
        allow_future=allow_future,
    )

    try:
        prof = conn.execute(
            "SELECT channel, pov, protagonist, platform, preset_id "
            "FROM app_studio_project_profile WHERE project_id = ?",
            (project_id,),
        ).fetchone()
        if prof:
            plat_id = _resolve_platform_id(
                {"platform": prof["platform"], "channelLabel": prof["channel"]},
                preset_id=str(prof["preset_id"] or ""),
            )
            plat = _platform_profile(plat_id)
            snap["platform"] = f"{plat['label']}" + (f" · {prof['channel']}" if prof["channel"] else "") + (f" · 视角：{prof['pov']}" if prof["pov"] else "")
    except Exception:
        pass

    try:
        bp_row = conn.execute(
            "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
            (project_id, branch_id),
        ).fetchone()
        if bp_row and bp_row["payload_json"]:
            bp_obj = json.loads(bp_row["payload_json"])
            snap["premise"] = str(bp_obj.get("premise") or "").strip()[:320]
            snap["contract"] = str(bp_obj.get("contract") or "").strip()[:360]
            vols = _optional_list(bp_obj.get("volumes"))
            if vols:
                picked_vol = None
                if current_chapter_id:
                    cur_cid_s = str(current_chapter_id)
                    for v in vols:
                        if not isinstance(v, Mapping):
                            continue
                        v_chs = _optional_list(v.get("chapters"))
                        if any(isinstance(c, Mapping) and str(c.get("chapter_id") or "") == cur_cid_s for c in v_chs):
                            picked_vol = v
                            break
                if picked_vol is None and current_ordinal is not None and current_ordinal > 0:
                    acc = 0
                    for v in vols:
                        if not isinstance(v, Mapping):
                            continue
                        chs = _optional_list(v.get("chapters"))
                        acc += max(1, len(chs))
                        if current_ordinal <= acc:
                            picked_vol = v
                            break
                if picked_vol is None:
                    picked_vol = vols[-1] if allow_future else vols[0]
                if isinstance(picked_vol, Mapping):
                    vt = str(picked_vol.get("title") or "").strip()
                    vs = str(picked_vol.get("summary") or "").strip()[:260]
                    if vt or vs:
                        snap["current_volume"] = f"{vt}：{vs}" if vt and vs else (vt or vs)
    except Exception:
        pass

    ent_name_map: dict[str, str] = {}
    try:
        for er in conn.execute(
            "SELECT id, canonical_name FROM entity WHERE project_id = ? AND status != 'archived'",
            (project_id,),
        ).fetchall():
            eid_s = str(er["id"])
            if eid_s in selection.excluded_records or (allowed_eids is not None and eid_s not in allowed_eids):
                continue
            ent_name_map[eid_s] = str(er["canonical_name"] or "")
    except Exception:
        ent_name_map = {}

    try:
        seen_cs: set[tuple[str, str]] = set()
        for r in moyu_studio_memory.ledger_states(
            conn, project_id, branch_id, chapter_ord_map, current_ordinal,
            selection=selection, allow_future=allow_future, limit=64,
        ):
            en = ent_name_map.get(str(r["entity_id"]), "")
            attr = str(r["attribute"] or "").strip()
            # 归并同类属性槽位：持有物品/能力允许叠加多件不同道具，其余单值槽位（境界/位置/生死/伤势）只保留最新一条
            attr_bucket = re.sub(r"[/／、|].*$", "", attr).strip() or attr
            is_inventory_slot = attr_bucket in {"持有物品", "持有能力"}
            if not en or not attr:
                continue
            raw_v = r["value_json"]
            try:
                val = json.loads(raw_v) if isinstance(raw_v, str) else raw_v
            except Exception:
                val = raw_v
            val_s = (json.dumps(val, ensure_ascii=False) if isinstance(val, (dict, list)) else str(val or "")).strip()
            if not val_s:
                continue
            if is_inventory_slot:
                existing_idx = next(
                    (i for i, item_s in enumerate(snap["character_states"]) if item_s.startswith(f"{en}｜{attr_bucket}")),
                    None,
                )
                if existing_idx is not None:
                    cur_entry = snap["character_states"][existing_idx]
                    val_piece = val_s[:40]
                    if val_piece not in cur_entry and len(cur_entry) < 110:
                        snap["character_states"][existing_idx] = f"{cur_entry}、{val_piece}"[:120]
                    continue
                seen_cs.add((en, attr_bucket))
                snap["character_states"].append(f"{en}｜{attr}：{val_s[:60]}")
            else:
                if (en, attr_bucket) in seen_cs:
                    continue
                seen_cs.add((en, attr_bucket))
                snap["character_states"].append(f"{en}｜{attr}：{val_s[:60]}")
            if len(snap["character_states"]) >= 16:
                break
    except Exception:
        pass

    try:
        rel_rows = moyu_studio_memory.relations_at(
            conn, project_id, branch_id, chapter_ord_map, None if allow_future else current_ordinal,
        )[:16]
        for r in rel_rows:
            fn = ent_name_map.get(str(r["from_entity_id"]), "")
            tn = ent_name_map.get(str(r["to_entity_id"]), "")
            rt = str(r["relation_type"] or "").strip()
            nt = str(r["note"] or "").strip()[:50]
            if fn and tn and rt:
                snap["relationships"].append(f"{fn} → {tn}（{rt}" + (f"：{nt}" if nt else "") + "）")
    except Exception:
        pass

    try:
        tl_rows = conn.execute(
            "SELECT title, event_time, chapter_id, summary, status, ordinal "
            "FROM app_timeline_event WHERE project_id = ? AND branch_id = ? "
            "AND (? = 1 OR status != 'planned') "
            "ORDER BY ordinal DESC, rowid DESC LIMIT 20",
            (project_id, branch_id, 1 if allow_future else 0),
        ).fetchall()
        kept_tl: list[str] = []
        for r in reversed(tl_rows):
            if not allow_future and current_ordinal is not None:
                tcid = str(r["chapter_id"] or "").strip()
                if tcid and (tcid not in chapter_ord_map or chapter_ord_map[tcid] >= current_ordinal):
                    continue
            tt = str(r["title"] or "").strip()
            et = str(r["event_time"] or "").strip()
            sm = str(r["summary"] or "").strip()[:70]
            if tt:
                kept_tl.append((f"[{et}] " if et else "") + tt + (f"：{sm}" if sm else ""))
        snap["timeline"] = kept_tl[-10:]
    except Exception:
        pass

    try:
        # 伏笔来源无法核对时跳过本段，不把后章信息带入当前章，也不妨碍其他资料。
        plot_stages = (
            _chapter_plot_stages(conn, project_id, branch_id, chapter_ord_map, current_ordinal)
            if not allow_future
            else {}
        )
        plot_rows = conn.execute(
            "SELECT id, stage, text FROM app_plot_item "
            "WHERE project_id = ? AND branch_id = ? AND archived = 0 ORDER BY rowid DESC",
            (project_id, branch_id),
        )
        for pr in plot_rows:
            stage = plot_stages.get(str(pr["id"]), pr["stage"])
            if stage not in ("setup", "develop"):
                continue
            ptxt = str(pr["text"] or "").strip()[:100]
            if ptxt:
                stage_lb = "已埋" if stage == "setup" else "推进中"
                snap["open_foreshadowing"].append(f"[{stage_lb}] {ptxt}")
                if include_plot_details:
                    snap.setdefault("open_plot_details", []).append(
                        {"id": pr["id"], "stage": stage, "text": str(pr["text"] or "")[:120]}
                    )
                if len(snap["open_foreshadowing"]) == 12:
                    break
    except Exception:
        pass

    try:
        ch_rows = conn.execute(
            "SELECT dn.id, dn.title, dn.ordinal, COALESCE(m.recap, '') AS recap, COALESCE(m.next_brief, '') AS next_brief "
            "FROM document_node dn LEFT JOIN app_chapter_meta m ON m.chapter_id = dn.id "
            "WHERE dn.project_id = ? AND dn.branch_id = ? AND dn.kind = 'chapter' "
            "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = dn.id) "
            "ORDER BY dn.ordinal ASC, dn.rowid ASC",
            (project_id, branch_id),
        ).fetchall()
        eligible = []
        for r in ch_rows:
            if current_chapter_id and str(r["id"]) == str(current_chapter_id):
                break
            if current_ordinal is not None and int(r["ordinal"] or 0) >= current_ordinal:
                break
            rc = str(r["recap"] or "").strip()
            nb = str(r["next_brief"] or "").strip()
            if rc or nb:
                eligible.append(f"《{r['title']}》：{rc[:90]}" + (f"（下章衔接：{nb[:60]}）" if nb else ""))
        snap["recent_recaps"] = eligible[-6:]
    except Exception:
        pass

    try:
        vp = _read_voice_profile(conn, project_id)
        if vp.get("banned_words"):
            snap["voice_banned_words"] = list(vp["banned_words"][:20])
    except Exception:
        pass

    # 融入记忆中枢 2-Hop 双向关联在线记忆：把常驻核心记忆与当前章节直接关联的知识子图注入活账本
    try:
        cur_seed = ""
        if current_chapter_id:
            crow = conn.execute(
                "SELECT dn.title, COALESCE(m.chapter_goal, '') AS goal, COALESCE(m.scene_plan, '') AS sp "
                "FROM document_node dn LEFT JOIN app_chapter_meta m ON m.chapter_id = dn.id WHERE dn.id = ?",
                (current_chapter_id,),
            ).fetchone()
            if crow:
                cur_seed = f"{crow['title']} {crow['goal']} {crow['sp']}"
        wg = _build_obsidian_wiki_graph(
            conn,
            service,
            project_id,
            branch_id,
            current_chapter_id=current_chapter_id,
            current_ordinal=current_ordinal,
            seed_text=cur_seed,
            allow_future=allow_future,
            include_all_chapter_bodies=False,
            selection=selection,
        )
        chain_lines: list[str] = []
        pins = []
        related = 0
        for n in _memory_candidates(wg["nodes"]):
            if not n.get("pinned") and related >= 8:
                break
            if n.get("pinned") and len(pins) >= moyu_studio_memory.PIN_LIMIT:
                pins.append(_pin_info(n))
                continue
            links_preview = "、".join(f"[[{ol['title']}]]" for ol in (n.get("outlinks") or [])[:4])
            snip_limit = moyu_studio_memory.PIN_CHARS if n.get("pinned") else 130
            body_snip = " ".join(str(n.get("markdown_body") or "").split())[:snip_limit]
            body_snip = body_snip.replace("（单段超100字扣分）", "").replace("单段超100字扣分", "")
            if n.get("source_kind") == "custom_note" or n.get("pinned") or links_preview:
                pin_mark = "📌" if n.get("pinned") else ""
                line = f"{pin_mark}[[{n['title']}]]（{n['type']}）"
                if links_preview:
                    line += f" → {links_preview}"
                if body_snip:
                    line += f"｜{body_snip}"
                if n.get("pinned"):
                    pin = _pin_info(n)
                    if pin["long"]:
                        line += "…"
                    pins.append({**pin, "line": line})
                else:
                    related += 1
                chain_lines.append(line)
        snap["obsidian_chain"] = chain_lines
        snap["pins"] = pins
    except Exception:
        pass
    return snap


def _format_story_bible_text(snap: Mapping[str, Any], *, max_chars: int = 2400) -> str:
    """优先保留完整的常驻条目，为人物状态和关系预留空间。"""
    if not isinstance(snap, Mapping):
        return ""
    blocks: list[str] = []
    # P0 最高优先级：记忆中枢常驻核心规则 + 2-Hop 双向关联在线记忆，以及活跃人物生死/伤势/境界状态
    if snap.get("obsidian_chain"):
        header = "【记忆中枢在线记忆（常驻核心规则 + 2-Hop 双向关联，严禁违背）】"
        reserve = min(max_chars // 3, 480) if snap.get("character_states") or snap.get("relationships") else 0
        remaining = max_chars - reserve - len(header)
        chosen = []
        for line in snap["obsidian_chain"]:
            if len(line) + 3 <= remaining:
                chosen.append(f"- {line}")
                remaining -= len(line) + 3
        if chosen:
            blocks.append("\n".join([header, *chosen]))
    if snap.get("character_states"):
        blocks.append("【活跃人物状态账本（严禁吃书/死人复活）】\n" + "\n".join(f"- {x}" for x in snap["character_states"][:14]))
    if snap.get("relationships"):
        blocks.append("【核心人物关系网】\n" + "\n".join(f"- {x}" for x in snap["relationships"][:12]))
    if snap.get("open_foreshadowing"):
        blocks.append("【全书未回收伏笔（可呼应推进，严禁遗忘）】\n" + "\n".join(f"- {x}" for x in snap["open_foreshadowing"][:10]))
    if snap.get("voice_banned_words"):
        blocks.append("【作者禁用词红线】" + "、".join(snap["voice_banned_words"][:18]))
    if snap.get("platform"):
        blocks.append(f"【目标平台与视角】{snap['platform']}")
    if snap.get("premise"):
        blocks.append(f"【全书主线】{snap['premise']}")
    if snap.get("contract"):
        blocks.append(f"【叙事铁律】{snap['contract']}")
    if snap.get("current_volume"):
        blocks.append(f"【当前卷进度】{snap['current_volume']}")
    if snap.get("recent_recaps"):
        blocks.append("【前文章节脉络回顾】\n" + "\n".join(f"- {x}" for x in snap["recent_recaps"][-5:]))
    if snap.get("timeline"):
        blocks.append("【已发生时间线】\n" + "\n".join(f"- {x}" for x in snap["timeline"][-6:]))
    text = "\n".join(blocks).strip()
    if len(text) > max_chars:
        text = text[: max_chars - 1] + "…"
    return text


def _sandbox_consistency_precheck(
    conn: sqlite3.Connection,
    service: Any,
    moyu_consistency: Any,
    moyu_extract: Any,
    *,
    project_id: str,
    branch_id: str,
    chapter_dict: Mapping[str, Any] | None,
    candidate_text: str,
    task_name: str,
    selection_mode: bool,
) -> dict[str, Any]:
    """在 SQLite SAVEPOINT 沙盒内运行真·确定性一致性与防幻觉预检（零数据库污染）。"""
    result: dict[str, Any] = {
        "score": 100.0,
        "findings": [],
        "active_states": [],
        "open_plots": [],
        "relationships": [],
        "timeline": [],
    }
    try:
        cur_cid_cx = str((chapter_dict or {}).get("id") or "") or None
        cx_ord_map: dict[str, int] = _active_chapter_ordinal_map(conn, project_id, branch_id)
        cur_ord_cx = _resolve_current_ordinal(cx_ord_map, cur_cid_cx, None)

        all_active_states: list[dict[str, Any]] = []
        try:
            for srow in moyu_studio_memory.ledger_states(
                conn, project_id, branch_id, cx_ord_map, cur_ord_cx,
                selection=moyu_studio_memory.LedgerSelection(), allow_future=False, limit=-1,
            ):
                try:
                    val_parsed = json.loads(srow["value_json"]) if isinstance(srow["value_json"], str) else srow["value_json"]
                except Exception:
                    val_parsed = srow["value_json"]
                all_active_states.append({
                    "entity_id": str(srow["entity_id"]),
                    "entity_name": str(srow["entity_name"] or ""),
                    "attribute": str(srow["attribute"] or ""),
                    "value": val_parsed,
                    "value_json": srow["value_json"],
                })
            result["active_states"] = all_active_states[:16]
        except Exception:
            all_active_states = []
            result["active_states"] = []
        # 审稿与续写取同一章的可见伏笔，避免把后文的回收进度提前带进本章。
        snap_meta = _build_story_bible_snapshot(
            conn, service, project_id, branch_id,
            current_chapter_id=cur_cid_cx,
            current_ordinal=cur_ord_cx,
            allow_future=False,
            include_plot_details=True,
        )
        result["open_plots"] = snap_meta.get("open_plot_details", [])
        result["relationships"] = list(snap_meta.get("relationships") or [])
        result["timeline"] = list(snap_meta.get("timeline") or [])

        # 确定性死人复活幻觉拦截：全量扫描当前章节之前所有活跃亡故状态，不再受 16 条上限截断，并排除“假死/未死”否定词
        deterministic_findings: list[dict[str, Any]] = []
        if candidate_text.strip() and all_active_states:
            dead_names: list[str] = []
            for st in all_active_states:
                attr_s = str(st.get("attribute") or "")
                val_s = str(st.get("value") if st.get("value") is not None else st.get("value_json") or "")
                en_s = str(st.get("entity_name") or "").strip()
                if en_s and len(en_s) >= 2 and _is_dead_state(attr_s, val_s):
                    dead_names.append(en_s)
            for dname in dict.fromkeys(dead_names):
                sent = moyu_studio_memory.revival_sentence(dname, candidate_text)
                if sent:
                    deterministic_findings.append({
                        "severity": "critical",
                        "category": "dead_character_revival",
                        "category_label": "死人复活幻觉",
                        "title": f"已亡故角色「{dname}」在正文中疑似活体出场",
                        "detail": f"世界账本记录「{dname}」已亡故，本稿出现其主动言行「{sent[:70]}」。请核对时间线或补充回忆提示。",
                    })

        sp_name = "studio_cx_" + uuid.uuid4().hex[:12]
        conn.execute(f"SAVEPOINT {sp_name}")
        try:
            cid = str((chapter_dict or {}).get("id") or "")
            rev_id = str((chapter_dict or {}).get("revision_id") or "")
            if cid and rev_id and candidate_text.strip() and not selection_mode:
                try:
                    ent_rows = conn.execute(
                        "SELECT id, kind, canonical_name, aliases_json FROM entity "
                        "WHERE project_id = ? AND status = 'active' LIMIT 160",
                        (project_id,),
                    ).fetchall()
                    name_to_ent: dict[str, tuple[str, str]] = {}
                    for er in ent_rows:
                        nm = str(er["canonical_name"] or "").strip()
                        if nm:
                            name_to_ent[nm] = (er["id"], er["kind"])
                        for al in _decode_tags_json(er["aliases_json"]):
                            if al and al not in name_to_ent:
                                name_to_ent[al] = (er["id"], er["kind"])

                    raw_states: list[dict[str, Any]] = []
                    try:
                        ext = moyu_extract.extract_chapter_report(
                            candidate_text[:12000],
                            chapter_id=cid,
                            provider="dry-run",
                        )
                        if isinstance(ext, Mapping):
                            for ast in (ext.get("assertions") or []):
                                if not isinstance(ast, Mapping):
                                    continue
                                subj = str(ast.get("subject") or ast.get("entity_name") or "").strip()
                                attr_name = str(ast.get("attribute") or "").strip()
                                pred = attr_name or str(ast.get("predicate") or "").strip()
                                obj = ast.get("value") if ast.get("value") is not None else ast.get("object")
                                if isinstance(obj, Mapping):
                                    pred = str(obj.get("attribute") or pred).strip()
                                    obj = obj.get("value")
                                if subj and pred and pred != "has_attribute" and obj is not None:
                                    raw_states.append({
                                        "entity_name": subj,
                                        "attribute": pred,
                                        "value": obj,
                                        "quote": str(ast.get("evidence_quote") or ast.get("quote") or ast.get("evidence") or "沙盒新稿片段")[:120],
                                    })
                            for st in (ext.get("character_states") or []):
                                if isinstance(st, Mapping):
                                    raw_states.append(dict(st))
                    except Exception:
                        pass

                    raw_states.extend(_extract_modern_draft_states(candidate_text, name_to_ent))
                    ts = service.now()
                    inserted_pairs: set[tuple[str, str, str]] = set()
                    for st in raw_states[:14]:
                        en = str(st.get("entity_name") or st.get("character") or "").strip()
                        attr = str(st.get("attribute") or "").strip()[:60]
                        val = st.get("value")
                        if not en or not attr or attr == "has_attribute" or attr in _SANDBOX_EVOLVING_ATTRS or val is None or en not in name_to_ent:
                            continue
                        eid, ekind = name_to_ent[en]
                        if ekind != "人物":
                            continue
                        val_str = str(val).strip()
                        if not val_str or (eid, attr, val_str) in inserted_pairs:
                            continue
                        inserted_pairs.add((eid, attr, val_str))
                        aid = "tmp_ast_" + uuid.uuid4().hex[:12]
                        csid = "tmp_cs_" + uuid.uuid4().hex[:12]
                        quote_s = str(st.get("quote") or "沙盒新稿提取")[:120]
                        ev_json = json.dumps([{"chapter_id": cid, "quote": quote_s, "source": "draft_sandbox"}], ensure_ascii=False)
                        conn.execute(
                            "INSERT INTO assertion(id,project_id,branch_id,subject_entity_id,predicate,"
                            "object_json,epistemic_mode,state,valid_start,valid_end,confidence,"
                            "supersedes_id,evidence_json,reviewed_by,reviewed_at) "
                            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                            (
                                aid, project_id, branch_id, eid, "has_attribute",
                                json.dumps({"attribute": attr, "value": val_str}, ensure_ascii=False),
                                "world_truth", "canon", None, None, 0.9, None, ev_json, "sandbox", ts,
                            ),
                        )
                        conn.execute(
                            "INSERT INTO character_state(id,project_id,branch_id,entity_id,attribute,"
                            "value_json,event_id,valid_start,valid_end,knowledge_scope_json,source_assertion_id) "
                            "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                            (
                                csid, project_id, branch_id, eid, attr,
                                json.dumps(val_str, ensure_ascii=False), None, None, None, "{}", aid,
                            ),
                        )
                except Exception:
                    pass
            cx_report = moyu_consistency.analyze(conn, project_id, branch_id)
            merged_findings = list(deterministic_findings)
            if isinstance(cx_report, Mapping):
                cx_score = float(cx_report.get("score", 100.0))
                raw_findings = _optional_list(cx_report.get("findings"))
                merged_findings.extend(dict(f) for f in raw_findings[:10] if isinstance(f, Mapping))
                if deterministic_findings:
                    cx_score = max(0.0, cx_score - 18.0 * len(deterministic_findings))
                result["score"] = cx_score
            elif deterministic_findings:
                result["score"] = max(0.0, 100.0 - 18.0 * len(deterministic_findings))
            result["findings"] = merged_findings[:12]
        finally:
            try:
                conn.execute(f"ROLLBACK TO {sp_name}")
                conn.execute(f"RELEASE {sp_name}")
            except sqlite3.DatabaseError:
                pass
    except Exception:
        pass
    return result


def _read_role_routing(conn: sqlite3.Connection, project_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    _ensure_role_routing_schema(conn)
    _ensure_editorial_policy_schema(conn)
    row = conn.execute(
        "SELECT writer_connection_id, editor_connection_id, junior_editor_connection_id, "
        "chief_editor_connection_id, ai_audit_enabled, harshness, updated_at "
        "FROM app_studio_role_routing WHERE project_id = ?",
        (project_id,),
    ).fetchone()
    pol = conn.execute(
        "SELECT executive_editor_connection_id, auto_revise_rounds, pass_score "
        "FROM app_studio_editorial_policy WHERE project_id = ?",
        (project_id,),
    ).fetchone()
    eic_conn = str(pol["executive_editor_connection_id"] or "") if pol is not None else ""
    auto_rounds = max(0, min(2, int(pol["auto_revise_rounds"]))) if pol is not None else 1
    pass_score = max(60, min(95, int(pol["pass_score"]))) if pol is not None else 80

    task_conns = _optional_mapping(payload.get("task_connections"))
    if row is not None:
        return {
            "writer_connection_id": str(row["writer_connection_id"] or ""),
            "editor_connection_id": str(row["editor_connection_id"] or ""),
            "junior_editor_connection_id": str(row["junior_editor_connection_id"] or ""),
            "chief_editor_connection_id": str(row["chief_editor_connection_id"] or ""),
            "executive_editor_connection_id": eic_conn,
            "ai_audit_enabled": bool(row["ai_audit_enabled"]),
            "harshness": str(row["harshness"] or "strict") if row["harshness"] in {"savage", "strict"} else "strict",
            "auto_revise_rounds": auto_rounds,
            "pass_score": pass_score,
            "updated_at": str(row["updated_at"] or ""),
        }
    return {
        "writer_connection_id": str(task_conns.get("continue") or ""),
        "editor_connection_id": str(task_conns.get("scene") or task_conns.get("outline") or ""),
        "junior_editor_connection_id": "",
        "chief_editor_connection_id": str(task_conns.get("semantic_review") or task_conns.get("check") or ""),
        "executive_editor_connection_id": eic_conn,
        "ai_audit_enabled": True,
        "harshness": "strict",
        "auto_revise_rounds": auto_rounds,
        "pass_score": pass_score,
        "updated_at": "",
    }


def _strip_think_and_parse_json(raw_text: str) -> dict[str, Any] | None:
    text_str = str(raw_text or "")
    cleaned = re.sub(r"<\s*(?:think|analysis|reasoning)\s*>[\s\S]*?<\s*/\s*(?:think|analysis|reasoning)\s*>", "", text_str, flags=re.IGNORECASE).strip()
    unclosed = re.search(r"<\s*(?:think|analysis|reasoning)\s*>", cleaned, flags=re.IGNORECASE)
    if unclosed is not None:
        tail_after_tag = cleaned[unclosed.end():]
        m_json = re.search(r"\{\s*\"(?:junior_editor|chief_editor|executive_editor|summary|comment|dimensions)\"", tail_after_tag)
        cleaned = tail_after_tag[m_json.start():].strip() if m_json is not None else tail_after_tag.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start < 0 or end <= start:
        return None
    snippet = cleaned[start:end + 1]
    try:
        parsed = json.loads(snippet)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        fixed = re.sub(r",\s*([}\]])", r"\1", snippet)
        try:
            parsed = json.loads(fixed)
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            return None


def _has_saved_db_model_settings(conn: sqlite3.Connection, pid: str) -> bool:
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
    return False


def _is_synthetic_test_config(cfg: Mapping[str, Any] | None, *, has_saved_settings: bool = False) -> bool:
    if not isinstance(cfg, Mapping):
        return True
    model = str(cfg.get("model") or "").strip().lower()
    base_url = str(cfg.get("base_url") or "").strip()
    if not model or not base_url:
        return True
    if any(tok in model for tok in ("fixture", "mock", "synthetic", "test-only", "audit-model")):
        return True
    try:
        parsed_url = urlparse(base_url)
        host = (parsed_url.hostname or "").lower()
        port = parsed_url.port
    except ValueError:
        return True
    if host in {"127.0.0.1", "localhost", "::1"} and port in {1, 9}:
        return True
    api_key_str = str(cfg.get("api_key") or "").strip()
    is_loopback_ephemeral = (
        host in {"127.0.0.1", "localhost", "::1"}
        and not api_key_str
        and port not in _KNOWN_LOCAL_AI_PORTS
    )
    if model.endswith("-local"):
        return not has_saved_settings or is_loopback_ephemeral
    if cfg.get("id") or cfg.get("connection_id") or has_saved_settings:
        return False
    env_url = str(os.environ.get("MOYU_AI_BASE_URL") or "").strip()
    return bool(env_url and base_url.rstrip("/") == env_url.rstrip("/") and is_loopback_ephemeral)


def _resolve_role_runtime_config(
    conn: sqlite3.Connection,
    project_id: str,
    payload: Mapping[str, Any],
    preferred_connection_id: str,
    fallback_task: str,
    moyu_model_connections: Any,
) -> dict[str, Any] | None:
    """将角色指定的连接 ID（或回退任务/默认连接）解析为可直接传给 moyu_provider.call_chat_completion 的配置。"""
    try:
        if preferred_connection_id:
            # 显式分配只验证该连接。失效时不能把正文交给用途、默认或旧版连接。
            selected = {**payload, "default_connection_id": preferred_connection_id, "task_connections": {}}
            routing = moyu_model_connections.routing_config(conn, project_id, selected)
            return moyu_model_connections.resolve_task_config(routing, fallback_task)
        if payload.get("connection_workflow") or payload.get("connections"):
            routing = moyu_model_connections.routing_config(conn, project_id, dict(payload))
            return moyu_model_connections.resolve_task_config(routing, fallback_task)
    except Exception:
        if preferred_connection_id or payload.get("connection_workflow"):
            return None
    try:
        from . import moyu_settings
        cfg = moyu_settings.provider_settings(conn, project_id)
        if cfg.get("base_url") and cfg.get("model"):
            return moyu_settings.task_provider_settings(cfg, fallback_task)
    except Exception:
        pass
    return None


_STUDIO_TASK_LABELS: dict[str, str] = {
    "directions": "立项 · 三向方案",
    "refresh_trends": "立项 · 实时风口雷达",
    "bible": "立项 · 全书企划圣经",
    "foundation": "立项 · 核心地基",
    "outline": "立项 · 总纲与首卷",
    "chapters": "立项 · 黄金章纲",
    "rolling_chapters": "连载 · 滚动续出章纲",
    "refine": "局部 · 意见微调",
    "editorial_audit": "编辑部 · 三级会审",
    "editorial_junior": "编辑部 · 毒舌小编初审",
    "editorial_chief": "编辑部 · 商业主编复审",
    "editorial_executive": "编辑部 · 终审总编拍板",
    "chapter_digest": "记忆中枢 · 章节深度提炼",
    "batch_extract": "设定库 · AI 批量抽卡",
    "continue": "正文 · 续写创作",
    "polish": "正文 · 精修润色",
    "scene": "编辑部 · 场景施工图",
    "brainstorm": "灵感 · 剧情发散",
    "summary": "记忆 · 章节摘要",
    "chapter_analysis": "记忆 · 章节分析",
    "check": "审校 · 逻辑初筛",
    "semantic_review": "审校 · 语义深审",
    "agent_chat": "写作总管 · 对话",
}


def _exc_error_blob(exc: Exception) -> str:
    parts: list[str] = []
    cur: BaseException | None = exc
    for _ in range(4):
        if cur is None:
            break
        s = str(cur).strip()
        if s:
            parts.append(s)
        pd = getattr(cur, "provider_detail", None)
        if pd:
            parts.append(str(pd).strip())
        cur = cur.__cause__ or cur.__context__
    return " | ".join(dict.fromkeys(parts))


def _can_remove_rejected_option(exc: Exception, *keys: str) -> bool:
    """Only retry a native provider rejection if removing a field changes the request."""
    if not isinstance(exc, ProviderError):
        # Older adapters expose a parameter error without a request audit.
        return getattr(exc, "http_status", None) in {None, 400, 422}
    if exc.code != "provider_http_error" or exc.http_status not in {400, 422}:
        return False
    audit = exc.partial_result.get("request_audit") or {}
    payload = audit.get("payload") or {}
    return any(key in payload for key in keys)


def _is_stream_options_error(msg: str) -> bool:
    return bool(re.search(
        r"stream_options|include_usage|unknown\s+field.*stream|unrecognized.*stream_options",
        str(msg or ""),
        flags=re.IGNORECASE,
    ))


def _is_thinking_param_error(msg: str) -> bool:
    s = str(msg or "")
    if not s:
        return False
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


def _sanitize_studio_runtime_cfg(
    cfg: Mapping[str, Any],
    *,
    task: str,
    default_temperature: float,
    connect_timeout: int = 15,
    idle_timeout: int = 120,
    total_timeout: int = 240,
    enable_usage: bool = True,
    prefer_task_temp: bool = False,
    disable_thinking: bool = False,
    strip_thinking: bool = False,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """按实际接入协议与模型家族清洗采样参数与思考开关，阻止全局默认 0.65 劫持审稿/大纲低温任务。"""
    from . import moyu_studio_style

    runtime_cfg = dict(cfg)
    runtime_cfg["connect_timeout"] = connect_timeout
    runtime_cfg["idle_timeout"] = idle_timeout
    runtime_cfg["total_timeout"] = total_timeout
    protocol = str(runtime_cfg.get("api_protocol") or "chat_completions").strip()
    model_str = str(runtime_cfg.get("model") or "").strip()
    fam = moyu_studio_style._detect_model_family(model_str, protocol)
    is_pure_reasoning = fam in {"openai_reasoning", "deepseek_reasoning"}

    if protocol == "chat_completions":
        runtime_cfg["include_usage"] = bool(enable_usage)
    elif not enable_usage:
        runtime_cfg["include_usage"] = False

    strip_keys: set[str] = set()
    if protocol == "responses":
        strip_keys = {"presence_penalty", "frequency_penalty", "seed", "stop", "thinking"}
    elif protocol == "anthropic_messages":
        strip_keys = {"presence_penalty", "frequency_penalty", "seed", "stop", "thinking", "reasoning_effort"}
    if is_pure_reasoning:
        strip_keys |= {"temperature", "top_p", "frequency_penalty", "presence_penalty"}
    elif fam in {"claude", "gemini", "deepseek_thinking"}:
        strip_keys |= {"frequency_penalty"}
    if strip_thinking:
        strip_keys |= {"thinking", "reasoning_effort"}

    raw_params = runtime_cfg.get("parameters")
    clean_params = {
        k: v for k, v in (raw_params.items() if isinstance(raw_params, Mapping) else ())
        if k not in strip_keys
    }
    raw_task_params = runtime_cfg.get("task_parameters")
    clean_task_params: dict[str, dict[str, Any]] = {}
    if isinstance(raw_task_params, Mapping):
        for tk, tv in raw_task_params.items():
            if isinstance(tv, Mapping):
                clean_task_params[str(tk)] = {k: v for k, v in tv.items() if k not in strip_keys}

    if (protocol == "anthropic_messages" or fam == "claude") and not is_pure_reasoning:
        if "temperature" in clean_params and isinstance(clean_params["temperature"], (int, float)):
            clean_params["temperature"] = max(0.0, min(1.0, float(clean_params["temperature"])))
        if task in clean_task_params and isinstance(clean_task_params[task].get("temperature"), (int, float)):
            clean_task_params[task]["temperature"] = max(0.0, min(1.0, float(clean_task_params[task]["temperature"])))

    call_params: dict[str, Any] = {}
    if is_pure_reasoning:
        runtime_cfg.pop("temperature", None)
        runtime_cfg["_omit_default_temperature"] = True
    else:
        task_p_map = clean_task_params.get(task, {})
        has_task_temp = ("temperature" in task_p_map) and (task_p_map.get("temperature") is not None)
        global_t = clean_params.get("temperature")
        is_default_065 = isinstance(global_t, (int, float)) and not isinstance(global_t, bool) and abs(float(global_t) - 0.65) < 1e-6
        has_top_p = (clean_params.get("top_p") is not None) or (task_p_map.get("top_p") is not None)
        if fam == "claude" and has_top_p and not has_task_temp and (global_t is None or is_default_065):
            clean_params.pop("temperature", None)
            runtime_cfg.pop("temperature", None)
            runtime_cfg["_omit_default_temperature"] = True
        elif not has_task_temp and (global_t is None or (is_default_065 and (prefer_task_temp or default_temperature < 0.65))):
            clean_params.pop("temperature", None)
            sampled = moyu_studio_style.resolve_safe_sampling_params(
                task=task,
                raw_temp=float(default_temperature),
                raw_fp=0.0,
                api_protocol=protocol,
                model=model_str,
                existing_params=clean_params,
            )
            call_params.update(sampled)
        if disable_thinking and not strip_thinking:
            if protocol == "responses" and moyu_studio_style._supports_responses_reasoning_none(model_str, fam):
                call_params["reasoning_effort"] = "none"
            elif protocol == "chat_completions" and moyu_studio_style._supports_chat_thinking_switch(model_str, fam):
                call_params["thinking"] = {"type": "disabled"}

    runtime_cfg["parameters"] = clean_params
    runtime_cfg["task_parameters"] = clean_task_params
    return runtime_cfg, call_params


def _valid_token_count(value: Any) -> int:
    """An invalid provider counter cannot make the entire activity view fail."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _record_studio_ai_run(
    service: Any,
    *,
    pid: str,
    cfg: Mapping[str, Any],
    sys_prompt: str,
    user_prompt: str,
    reply: Mapping[str, Any] | None,
    latency_ms: int,
    status: str,
    error_msg: str = "",
    run_id: str,
    quota_status: str,
) -> None:
    """Finalize the single row already reserved for this provider request."""
    calls = (reply or {}).get("provider_calls")
    if calls:
        usage, usage_state, observation, billing = moyu_quota.summarize_calls(calls)
        reply = {**(reply or {}), "usage": usage, "usage_state": usage_state, "usage_accounting": observation}
        quota_status = "consumed" if billing == "usage_reported" else "unknown"
    raw_text = str((reply or {}).get("text") or "")
    usage = (reply or {}).get("usage") if isinstance((reply or {}).get("usage"), Mapping) else None
    usage_dict = dict(usage) if isinstance(usage, Mapping) else None
    accounting = service.ai_usage_accounting(reply or {})
    if quota_status != "released" and accounting["state"] == "reported":
        quota_status = "consumed"
    comp_details = (usage_dict or {}).get("completion_tokens_details")
    rt = _valid_token_count((comp_details.get("reasoning_tokens") if isinstance(comp_details, Mapping) else 0)
                            or (usage_dict or {}).get("reasoning_tokens"))
    prompt_chars = len(sys_prompt) + len(user_prompt)
    est_pt = (prompt_chars + 3) // 4
    est_ct = (len(raw_text) + 3) // 4
    req_model = str(cfg.get("model") or "")
    ret_model = str((reply or {}).get("returned_model") or (reply or {}).get("model") or req_model)
    token_data = {
        "prompt_chars": prompt_chars,
        "estimated_prompt_tokens": est_pt,
        "completion_chars": len(raw_text),
        "estimated_completion_tokens": est_ct,
        "estimated_total_tokens": est_pt + est_ct,
        "estimator": "rough_character_estimate_not_upper_bound",
        "usage": usage_dict,
        "usage_state": accounting.get("state", "unknown"),
        "usage_accounting": accounting,
        "reasoning_tokens": rt,
        "requested_model": req_model,
        "returned_model": ret_model,
    }
    if reply and reply.get("provider_calls"):
        token_data["provider_calls"] = reply["provider_calls"]
    attempts = ((reply or {}).get("request_audit") or {}).get("attempts")
    if attempts:
        token_data["request_attempts"] = attempts
    total_for_cost = accounting["total_tokens"]
    if total_for_cost is None:
        total_for_cost = 0 if quota_status == "released" else est_pt + est_ct
    rate = float(getattr(service, "AI_COST_PER_1K", 0.002) or 0.002)
    cost_data = {
        "currency": "USD",
        "rate_per_1k_tokens": rate,
        "estimated_cost": round(total_for_cost / 1000.0 * rate, 8),
        "actual_cost": None,
        "cost_state": "estimated_not_provider_bill",
        "billing_state": {"released": "not_dispatched", "consumed": "usage_reported"}.get(quota_status, "unknown"),
    }
    with _db_session(service) as conn:
        conn.execute("BEGIN IMMEDIATE")
        ended_at = service.now()
        updated = conn.execute(
            "UPDATE ai_run SET model_snapshot=?,output_hash=?,ended_at=?,status=?,error=?,"
            "token_json=?,latency_ms=?,cost_json=?,author_decision=? WHERE id=? AND project_id=? AND status='running'",
            (ret_model, service.hash_text(raw_text) if raw_text else None, ended_at, status,
             error_msg[:400] or None, json.dumps(token_data, ensure_ascii=False), latency_ms,
             json.dumps(cost_data), "accepted" if status == "success" else "pending", run_id, pid),
        )
        if not updated.rowcount:
            # Pre-dispatch cancellation already closed the run and its reservation.
            return
        conn.execute(
            "UPDATE app_quota_reservation SET status=?,updated_at=? WHERE ai_run_id=?",
            (quota_status, ended_at, run_id),
        )


def _studio_chat_completion(
    provider: Any, cfg: Mapping[str, Any], messages: list[dict[str, Any]], *,
    service: Any, pid: str, bid: str, stage_label: str, editorial: bool = False, **kwargs: Any,
) -> dict[str, Any]:
    """Share the queue's atomic reservation across Studio, review workers and partner tools."""
    if service is None and not pid:
        # Standalone prompt/transport fixtures have no project or database.
        return provider.call_chat_completion(cfg, messages, **kwargs)
    if not pid or service is None:
        raise ValueError("无法确认本次调用的作品，已停止发送。")
    task = kwargs["task"]
    run_id = service.uid("run_studio_")
    sys_prompt = str(messages[0].get("content") or "")
    user_prompt = "\n".join(str(m.get("content") or "") for m in messages[1:])
    consent = {"author_review_required": False, "task": task, "stage": stage_label,
               "source": "studio_ext", "api_protocol": cfg.get("api_protocol") or "chat_completions",
               "include_usage": bool(cfg.get("include_usage"))}
    sampling = {"max_tokens": kwargs["max_tokens"], "api_protocol": consent["api_protocol"], "stage": stage_label}
    # Thread-pool workers don't inherit the request's active project.
    with service.workspace.use_scope(pid, bid, service.actor_id()), _db_session(service) as conn:
        conn.execute("BEGIN IMMEDIATE")
        started = service.now()
        conn.execute(
            "INSERT INTO ai_run(id,project_id,branch_id,mode,provider,model,model_snapshot,"
            "system_prompt_hash,prompt_hash,input_hash,sampling_json,started_at,status,"
            "context_item_ids_json,token_json,cost_json,author_decision,consent_json)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (run_id, pid, bid, "provider", cfg.get("provider") or "openai_compatible",
             cfg.get("model") or "", "", service.hash_text(sys_prompt),
             service.hash_text(stage_label + "\n" + user_prompt[:4000]), service.hash_text(user_prompt),
             json.dumps(sampling), started, "running", "[]", "{}", "{}", "pending",
             json.dumps(consent, ensure_ascii=False)),
        )
        if not service.reserve_ai_budget(conn, run_id, cfg)["reserved"]:
            raise ValueError("请先配置可用的模型连接。")
    # No database write lock is held during streaming. If the process exits here,
    # the reserved row conservatively prevents a second dispatch beyond the limit.
    t0 = time.monotonic()
    status, error_msg, quota_status = "error", "", "unknown"
    reply = None
    ledger = moyu_quota.RequestLedger(service, pid, run_id)
    try:
        reply = ledger.send(provider.call_chat_completion, cfg, messages, **kwargs)
        state = reply.get("completion_state")
        # A few Chat-compatible planners terminate a complete JSON object with
        # [DONE] alone. Never apply that exception to prose, tools or broken streams.
        complete_plan = False
        if (state == "unknown" and reply.get("provider_sse_complete") is True
                and reply.get("api_protocol") == "chat_completions"
                and task not in {"continue", "polish", "assistant_chat"} and not kwargs.get("tools")):
            try:
                complete_plan = isinstance(json.loads(reply["text"]), dict)
            except (TypeError, ValueError):
                pass
        if state and state != "complete" and not complete_plan and not (state == "tool_call" and kwargs.get("tools")):
            raise ProviderError("模型回复没有正常完成，不能直接使用。", code="incomplete_response",
                                partial_result=reply, request_dispatched=True)
        if editorial and not isinstance(_strip_think_and_parse_json(str(reply.get("text") or "")), dict):
            error_msg = "审稿模型输出未能解析为有效 JSON"
        else:
            status = "success"
        return {**reply, "_studio_run_id": run_id}
    except Exception as exc:
        reply = getattr(exc, "partial_result", None) or reply
        if not reply and ledger.calls:
            reply = {"provider_calls": ledger.calls}
        if stage_label == "agent_chat" and isinstance(exc, ProviderError):
            # Link an interrupted turn to its existing charge without recording a second run.
            if exc.request_dispatched or exc.code == "canceled":
                exc.partial_result["_studio_run_id"] = run_id
            if exc.code == "canceled":
                status = "canceled"
        error_msg = str(exc)
        if getattr(exc, "request_dispatched", None) is False:
            quota_status = "released"
        raise
    finally:
        _record_studio_ai_run(
            service, pid=pid, cfg=cfg, sys_prompt=sys_prompt, user_prompt=user_prompt,
            reply=reply, latency_ms=round((time.monotonic() - t0) * 1000), status=status,
            error_msg=error_msg, run_id=run_id, quota_status=quota_status,
        )


def _studio_task_label(stage_or_task: str) -> str:
    key = str(stage_or_task or "").strip()
    if not key:
        return "AI 调用"
    if key in _STUDIO_TASK_LABELS:
        return _STUDIO_TASK_LABELS[key]
    prefix = key.split(":")[0].strip()
    if prefix == "chapters" and "rolling" in key:
        return _STUDIO_TASK_LABELS["rolling_chapters"]
    if prefix in _STUDIO_TASK_LABELS:
        return _STUDIO_TASK_LABELS[prefix]
    return key[:24]


def _build_studio_ai_activity(
    conn: sqlite3.Connection,
    pid: str,
    *,
    scope: str = "project",
    limit: int = 30,
) -> dict[str, Any]:
    """汇总当前作品或本机全部作品的真实 AI 调用明细与今日账单。"""
    lim = max(1, min(60, int(limit or 30)))
    bj_day, start, end = moyu_quota.day_window()
    activity_columns = (
        "SELECT a.mode, COALESCE(json_extract(c.value,'$.outcome'),a.status) AS status,"
        f"{moyu_quota.TOKEN_COLUMN},a.consent_json,{moyu_quota.CALL_COUNT} AS calls"
    )
    if scope == "all":
        rows = conn.execute(
            "SELECT a.id, a.project_id, COALESCE(p.name, '') AS project_title, a.mode, a.provider, "
            "a.model, a.model_snapshot, a.started_at, a.ended_at, a.status, a.error, "
            "a.token_json, a.latency_ms, a.consent_json "
            "FROM ai_run a LEFT JOIN project p ON p.id = a.project_id "
            "ORDER BY a.started_at DESC, a.rowid DESC LIMIT ?",
            (lim,),
        ).fetchall()
        today_rows = conn.execute(
            activity_columns + moyu_quota.QUOTA_FROM_ALL,
            (start, end, start, end),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT a.id, a.project_id, COALESCE(p.name, '') AS project_title, a.mode, a.provider, "
            "a.model, a.model_snapshot, a.started_at, a.ended_at, a.status, a.error, "
            "a.token_json, a.latency_ms, a.consent_json "
            "FROM ai_run a LEFT JOIN project p ON p.id = a.project_id "
            "WHERE a.project_id = ? "
            "ORDER BY a.started_at DESC, a.rowid DESC LIMIT ?",
            (pid, lim),
        ).fetchall()
        today_rows = conn.execute(
            activity_columns + moyu_quota.QUOTA_FROM,
            (pid, start, end, start, end),
        ).fetchall()

    def _extract_tokens(tok_raw: Any) -> tuple[int, int, int, int, int, str]:
        try:
            td = json.loads(tok_raw or "{}") if isinstance(tok_raw, str) else {}
        except Exception:
            td = {}
        if not isinstance(td, dict):
            td = {}
        u = td["usage"] if isinstance(td.get("usage"), dict) else {}
        cd = u["completion_tokens_details"] if isinstance(u.get("completion_tokens_details"), dict) else {}
        accounting = moyu_quota.ai_usage_accounting(td)
        pt = _valid_token_count(u.get("prompt_tokens"))
        ct = _valid_token_count(u.get("completion_tokens"))
        tt = accounting["total_tokens"] if accounting["state"] == "reported" else 0
        rt = _valid_token_count(cd.get("reasoning_tokens") or u.get("reasoning_tokens") or td.get("reasoning_tokens"))
        est = _valid_token_count(td.get("estimated_total_tokens"))
        return pt, ct, tt, rt, est, accounting["state"]

    def _extract_stage(consent_raw: Any) -> tuple[str, str]:
        try:
            c = json.loads(consent_raw or "{}") if isinstance(consent_raw, str) else {}
        except Exception:
            c = {}
        if not isinstance(c, dict):
            c = {}
        stage = str(c.get("stage") or c.get("task") or "").strip()
        src = str(c.get("source") or "native").strip()
        return stage, src

    today_runs = 0
    today_provider_runs = 0
    today_errors = 0
    today_reported_tokens = 0
    today_reasoning_tokens = 0
    today_estimated_tokens = 0
    usage_counts = {"reported": 0, "partial": 0, "inconsistent": 0, "unknown": 0}
    by_task: dict[str, int] = {}
    for tr in today_rows:
        today_runs += tr["calls"]
        if str(tr["mode"] or "") == "provider":
            today_provider_runs += tr["calls"]
        if str(tr["status"] or "") in {"error", "failed"}:
            today_errors += 1
        _pt, _ct, tt, rt, est, state = _extract_tokens(tr["token_json"])
        usage_counts[state] += tr["calls"]
        today_reported_tokens += tt
        today_reasoning_tokens += rt
        today_estimated_tokens += est
        stg, _ = _extract_stage(tr["consent_json"])
        lbl = _studio_task_label(stg)
        by_task[lbl] = by_task.get(lbl, 0) + tr["calls"]

    items: list[dict[str, Any]] = []
    for r in rows:
        pt, ct, tt, rt, est, state = _extract_tokens(r["token_json"])
        stg, src = _extract_stage(r["consent_json"])
        items.append({
            "id": str(r["id"] or ""),
            "project_id": str(r["project_id"] or ""),
            "project_title": str(r["project_title"] or ""),
            "mode": str(r["mode"] or ""),
            "source": src,
            "task": stg,
            "task_label": _studio_task_label(stg),
            "model": str(r["model"] or ""),
            "returned_model": str(r["model_snapshot"] or r["model"] or ""),
            "status": str(r["status"] or ""),
            "error": str(r["error"] or "")[:240],
            "latency_ms": int(r["latency_ms"] or 0),
            "prompt_tokens": pt,
            "completion_tokens": ct,
            "total_tokens": tt,
            "usage_state": state,
            "reasoning_tokens": rt,
            "estimated_tokens": est,
            "started_at": str(r["started_at"] or ""),
        })

    return {
        "ok": True,
        "scope": "all" if scope == "all" else "project",
        "date": bj_day,
        "today": {
            "runs": today_runs,
            "provider_runs": today_provider_runs,
            "error_runs": today_errors,
            "reported_tokens": today_reported_tokens,
            "usage_counts": usage_counts,
            "reasoning_tokens": today_reasoning_tokens,
            "estimated_tokens": today_estimated_tokens,
            "by_task": by_task,
        },
        "items": items,
    }


def _call_single_editorial_llm(
    moyu_provider: Any,
    cfg: Mapping[str, Any],
    system_prompt: str,
    user_prompt: str,
    *,
    service: Any = None,
    pid: str = "",
    bid: str = "main",
    role_label: str = "editorial_audit",
    task: str = "check",
    telemetry_out: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    from . import moyu_studio_style as _msty_ed
    cfg_max = int((cfg.get("task_max_tokens") or {}).get(task, cfg.get("max_tokens", 8192)))
    ed_model = str(cfg.get("model") or "")
    ed_proto = str(cfg.get("api_protocol") or "chat_completions")
    ed_fam = _msty_ed._detect_model_family(ed_model, ed_proto)
    audit_caps = moyu_provider.resolve_model_capabilities(
        ed_model,
        str(cfg.get("base_url") or ""),
    )
    audit_cap_out = int(audit_caps.get("max_output_tokens") or 0)
    ceiling_out = 12288 if ed_fam in {"openai_reasoning", "deepseek_reasoning", "deepseek_thinking", "gemini"} else 8192
    audit_max_tokens = min(cfg_max, ceiling_out, audit_cap_out or ceiling_out)
    concise_sys = (
        str(system_prompt or "").rstrip()
        + "\n（若模型开启了思考推理，请将内部思考严格控制在 300 字以内，立即输出完整合法 JSON，严禁截断。）"
    )
    t0 = time.monotonic()
    last_exc: Exception | None = None
    reply: dict[str, Any] | None = None
    allow_usage = True
    use_disable_thinking = True
    strip_stale_thinking = False
    runtime_cfg = dict(cfg)
    for _attempt in range(4):
        runtime_cfg, call_params = _sanitize_studio_runtime_cfg(
            cfg,
            task=task,
            default_temperature=0.35,
            connect_timeout=12,
            idle_timeout=90,
            total_timeout=150,
            enable_usage=allow_usage,
            prefer_task_temp=True,
            disable_thinking=use_disable_thinking,
            strip_thinking=strip_stale_thinking,
        )
        try:
            _ed_titles = {
                "editorial_junior": ("小编初审", "编辑部小编"),
                "editorial_chief": ("主编终审", "编辑部主编"),
                "editorial_executive": ("总编终裁", "编辑部总编"),
                "chapter_digest": ("章后记忆提炼", "记忆分析师"),
                "batch_extract": ("多章抽卡提炼", "设定归档师"),
            }
            _t_title, _t_role = _ed_titles.get(role_label, (f"AI 编辑部（{role_label}）", "AI 编辑部"))
            with moyu_trace.trace_meta(
                project_id=pid,
                branch_id=bid,
                title=_t_title,
                role_label=_t_role,
                channel="studio",
                stage_label=role_label,
            ):
                reply = _studio_chat_completion(
                    moyu_provider, runtime_cfg,
                    [
                        {"role": "system", "content": concise_sys},
                        {"role": "user", "content": user_prompt},
                    ],
                    service=service, pid=pid, bid=bid, stage_label=role_label, editorial=True,
                    task=task,
                    response_format="text",
                    max_tokens=audit_max_tokens,
                    stream=True,
                    parameters=call_params or None,
                )
            last_exc = None
            break
        except Exception as exc:
            last_exc = exc
            err_blob = _exc_error_blob(exc)
            if (allow_usage and _is_stream_options_error(err_blob)
                    and _can_remove_rejected_option(exc, "stream_options")):
                allow_usage = False
                continue
            if ((use_disable_thinking or not strip_stale_thinking) and _is_thinking_param_error(err_blob)
                    and _can_remove_rejected_option(exc, "thinking", "reasoning", "reasoning_effort")):
                use_disable_thinking = False
                strip_stale_thinking = True
                continue
            raise
    if last_exc is not None or reply is None:
        raise last_exc or RuntimeError("审稿模型未返回结果")
    latency_ms = int((time.monotonic() - t0) * 1000)
    raw_text = str(reply.get("text") or "")
    usage = reply["usage"] if isinstance(reply.get("usage"), Mapping) else {}
    comp_details = usage["completion_tokens_details"] if isinstance(usage.get("completion_tokens_details"), Mapping) else {}
    pt = _valid_token_count(usage.get("prompt_tokens"))
    ct = _valid_token_count(usage.get("completion_tokens"))
    rt = _valid_token_count(comp_details.get("reasoning_tokens") or usage.get("reasoning_tokens"))
    req_model = str(cfg.get("model") or "")
    ret_model = str(reply.get("returned_model") or reply.get("model") or req_model)
    parsed = _strip_think_and_parse_json(raw_text)
    if isinstance(telemetry_out, dict):
        telemetry_out.update({
            "role": role_label,
            "model": req_model,
            "returned_model": ret_model,
            "latency_ms": latency_ms,
            "prompt_tokens": pt,
            "completion_tokens": ct,
            "reasoning_tokens": rt,
            "parsed_ok": isinstance(parsed, dict),
        })
    try:
        sys.stderr.write(
            f"[studio-ai] stage={role_label} model={req_model} returned={ret_model} "
            f"latency={latency_ms}ms out_chars={len(raw_text)} prompt_tok={pt} completion_tok={ct} reasoning_tok={rt}\n"
        )
        sys.stderr.flush()
    except Exception:
        pass
    return parsed


def _fuse_ai_editorial_audit(
    base_audit: dict[str, Any],
    *,
    text: str,
    chapter: Mapping[str, Any] | None,
    project_profile: Mapping[str, Any] | None,
    records: Sequence[Mapping[str, Any]] | None,
    je_cfg: Mapping[str, Any] | None,
    ce_cfg: Mapping[str, Any] | None,
    harshness: str,
    moyu_provider: Any,
    eic_cfg: Mapping[str, Any] | None = None,
    blueprint_summary: str = "",
    source_chars: int | None = None,
    selection_mode: bool = False,
    pass_score: int = 80,
    prev_chapter_context: str = "",
    current_prefix: str = "",
    chapter_position_tag: str = "",
    active_states_text: str = "",
    world_relations_text: str = "",
    timeline_text: str = "",
    open_plots_text: str = "",
    consistency_text: str = "",
    voice_guidance: str = "",
    service: Any = None,
    pid: str = "",
    bid: str = "main",
) -> dict[str, Any]:
    """调用真实配置的编辑模型 + 主编模型 + 总编模型执行 AI 编辑部三级真审，并产出《总编退稿施工单》。"""
    if not je_cfg and not ce_cfg and not eic_cfg:
        return base_audit
    je_active = je_cfg or ce_cfg or eic_cfg
    ce_active = ce_cfg or je_cfg or eic_cfg
    eic_active = eic_cfg or ce_active
    assert je_active is not None and ce_active is not None and eic_active is not None
    pass_line = max(60, min(95, int(pass_score)))

    tone_rule = (
        "风格要求【毒舌严苛】：写得平庸、拖沓、塑料 AI 味、人称错乱、物理/空间穿帮、跨章衔接断片、擅自编造假设定、冲突挠痒痒或收尾泄气时，必须毫不留情地毒舌吐槽、拍桌骂醒作者，绝不客套和稀泥！但每句批评后必须附带【问题原句定位 + 可立刻动刀的靶向改法】。"
        if harshness == "savage"
        else "风格要求【严谨专业】：以资深网文主编的客观犀利视角直指逻辑/设定/跨章衔接/节奏痛点，不敷衍客套，每条意见附带问题原句与精准改法。"
    )
    excerpt = _sample_audit_excerpt(text)
    pov_label = str((chapter or {}).get("pov") or (project_profile or {}).get("pov") or "未限定")
    goal_label = str((chapter or {}).get("chapter_goal") or (chapter or {}).get("scene_plan") or "未填")[:180]
    protagonist = str((project_profile or {}).get("protagonist") or "")
    plat_id = _resolve_platform_id(project_profile, preset_id=str((project_profile or {}).get("preset_id") or ""))
    plat_prof = _platform_profile(plat_id)
    plat_genre = str((project_profile or {}).get("genre") or "").strip()
    plat_channel = str((project_profile or {}).get("channel") or "").strip()
    plat_line = f"目标平台：{plat_prof['label']}" + (f" · {plat_channel}" if plat_channel else "") + (f" · {plat_genre}" if plat_genre else "")
    canon_lines: list[str] = []
    for r in (records or [])[:12]:
        nm = str(r.get("name") or "").strip()
        if not nm:
            continue
        desc = re.sub(r"\s+", " ", str(r.get("description") or "")).strip()[:120]
        kind = str(r.get("type") or r.get("kind") or "设定").strip()
        canon_lines.append(f"- [{kind}] {nm}" + (f"：{desc}" if desc else ""))
    canon_block = "\n".join(canon_lines) if canon_lines else "无"
    is_sel = bool(selection_mode or base_audit.get("selection_mode"))
    scope_notice = ""
    if is_sel and isinstance(source_chars, int) and source_chars > 0:
        scope_notice = (
            f"\n【选区精修特别守则】本稿是对原正文 {source_chars} 字局部选区的润色精修（当前输出 {base_audit['metrics']['net_chars']} 字）："
            "严禁要求续写后续剧情或强加章末断章大悬念！如果 AI 作者擅自扩写超出原选区范围或私自编造原设定没有的新系统规则，必须严厉扣分并责令砍回原选区！"
        )
    bp_line = f"\n全书总纲与铁律：{blueprint_summary[:320]}" if blueprint_summary else ""
    extra_anchors: list[str] = []
    if chapter_position_tag and not is_sel:
        extra_anchors.append(f"【章节商业定位标尺】{chapter_position_tag}")
    if prev_chapter_context and not is_sel:
        extra_anchors.append(f"【上一章末尾与交接（严查跨章位置/伤势/时间/动作是否断片）】\n{prev_chapter_context[:900]}")
    if current_prefix and not is_sel:
        extra_anchors.append(f"【本章续写点前文末尾（严查章内衔接重复或矛盾）】\n{current_prefix[:650]}")
    if active_states_text:
        extra_anchors.append(f"【人物实时状态账本（伤势/筹码/位置/状态不可吃书）】\n{active_states_text[:700]}")
    if world_relations_text:
        extra_anchors.append(f"【核心人物关系网（不可把敌友关系写乱）】\n{world_relations_text[:500]}")
    if timeline_text:
        extra_anchors.append(f"【已发生时间线（不可前后倒置）】\n{timeline_text[:450]}")
    if open_plots_text:
        extra_anchors.append(f"【全书未回收伏笔账本】\n{open_plots_text[:500]}")
    if consistency_text:
        extra_anchors.append(f"【确定性一致性引擎已查出的硬冲突（必须核查并严厉点名）】\n{consistency_text[:700]}")
    if voice_guidance:
        extra_anchors.append(f"【作者文风标尺与禁词约束（写审严格同源）】\n{voice_guidance[:700]}")
    charter_dir = str((project_profile or {}).get("_charter_directive") or "").strip()
    if charter_dir:
        extra_anchors.insert(0, charter_dir[:1600])
    anti_spoiler_txt = str((project_profile or {}).get("_anti_spoiler_guard") or "").strip()
    if anti_spoiler_txt:
        extra_anchors.insert(0, anti_spoiler_txt[:650])
    flavor_hint = str((project_profile or {}).get("_ai_flavor_summary") or "").strip()
    if flavor_hint:
        extra_anchors.append(f"【人味儿量化体检参考】{flavor_hint[:320]}")
    anchors_block = ("\n" + "\n".join(extra_anchors) + "\n") if extra_anchors else "\n"
    plat_focus_line = "" if charter_dir else f"【平台审稿标尺】{plat_prof['audit_focus']}\n"
    context_head = (
        f"{plat_line}｜书目视角：{pov_label}｜主角：{protagonist or '未定'}｜本章目标：{goal_label}{bp_line}\n"
        f"{plat_focus_line}"
        f"核心设定与世界观铁律（严禁违背或私自编造未登记的系统规则）：\n{canon_block}"
        f"{anchors_block}"
        f"本机初筛参考分：{base_audit['total_score']}/100（命中套话 {base_audit['metrics']['cliche_count']} 处）。{scope_notice}\n"
        f"待审稿件：\n<<<\n{excerpt}\n>>>"
    )

    def _same_cfg(a: Mapping[str, Any], b: Mapping[str, Any]) -> bool:
        return (
            str(a.get("connection_id") or "") == str(b.get("connection_id") or "")
            and str(a.get("model") or "") == str(b.get("model") or "")
            and str(a.get("base_url") or "") == str(b.get("base_url") or "")
        )

    same_je_ce = _same_cfg(je_active, ce_active)
    dedicated_eic = bool(eic_cfg) and not _same_cfg(eic_active, ce_active)

    je_ai: dict[str, Any] | None = None
    ce_ai: dict[str, Any] | None = None
    eic_ai: dict[str, Any] | None = None
    fallback_notes: list[str] = []
    audit_telemetry_items: list[dict[str, Any]] = []

    if same_je_ce:
        sys_both = (
            "你现在依次扮演主流商业小说【AI 编辑部】的三级审稿官："
            "①【毒舌小编（责编初审）】严抓 AI 套话、拍电报碎句轰炸、否定排比、报幕体、人称串台、物理空间逻辑穿帮、擅自编造原设定没有的虚假规则、越界抢跑下一章剧情与超长闷砖墙；"
            "②【毒舌主编（复审打分）】严格按本书生效的流派标尺与主流商业连载六维打分（opening_hook 0-15, conflict_drive 0-25, character_dialogue 0-20, sensory_deslop 0-15, rhythm_density 0-10, ending_hook 0-15，总分 100；平庸水稿或满篇电报碎句必须打 75 分以下，严禁错杀 45–120 字饱满白描段！）；"
            "③【终审总编（拍板督办）】综合编辑与主编意见，列出要保留的亮点（keep_strengths）和 2–4 条最关键、无自相矛盾、绝不违背下章防剧透红线的必改军令（must_fix_orders），并做一句话总编拍板总结。\n"
            f"{tone_rule}\n"
            "严格只返回一个合法 JSON 对象，禁止任何多余解释：\n"
            '{"junior_editor":{"summary":"毒舌小编一句话尖锐初审总结","issues":[{"category":"设定穿帮|物理逻辑|去AI味|视角|越界","severity":"high|medium","quote":"原文问题句摘录","title":"简短刺痛标题","directive":"具体可执行的改稿命令"}]},'
            '"chief_editor":{"comment":"毒舌主编总评（写得差直接骂醒）","dimensions":{"opening_hook":12,"conflict_drive":18,"character_dialogue":15,"sensory_deslop":11,"rhythm_density":8,"ending_hook":10},'
            '"issues":[{"category":"开篇|冲突|对话|断章","severity":"high|medium","quote":"原文问题句","title":"致命硬伤标题","directive":"具体重写指令"}]},'
            '"executive_editor":{"summary":"总编拍板终审结论","keep_strengths":["必须保留的有效亮点"],"must_fix_orders":[{"priority":"P0","source_role":"总编","target_quote":"问题原句","order":"明确手术刀式整改命令"}]}}'
        )
        t_both: dict[str, Any] = {}
        try:
            parsed = _call_single_editorial_llm(
                moyu_provider, ce_active, sys_both, context_head,
                service=service, pid=pid, bid=bid, role_label="editorial_audit", task="semantic_review",
                telemetry_out=t_both,
            )
            if t_both:
                audit_telemetry_items.append(t_both)
            if isinstance(parsed, dict):
                je_ai = parsed.get("junior_editor") if isinstance(parsed.get("junior_editor"), dict) else None
                ce_ai = parsed.get("chief_editor") if isinstance(parsed.get("chief_editor"), dict) else None
                eic_ai = parsed.get("executive_editor") if isinstance(parsed.get("executive_editor"), dict) else None
            else:
                fallback_notes.append("AI 编辑部模型未返回可解析 JSON，已回退本机规则打分")
        except moyu_quota.DailyLimitReached:
            raise
        except Exception as exc:
            fallback_notes.append(f"AI 编辑部审稿调用失败：{str(exc)[:100]}")
    else:
        sys_je = (
            "你是主流商业小说编辑部的【毒舌小编（责编初审）】。专抓：设定穿帮与擅自编造假规则、物理空间逻辑漏洞、AI 味塑料套话/拍电报碎句/否定排比/报幕体、人称视角串台、选区越界与下章抢跑剧透，以及超长闷说明砖墙。\n"
            f"{tone_rule}\n"
            '严格只返回一个合法 JSON：{"summary":"毒舌小编一句话犀利初审点评","issues":[{"category":"设定穿帮|物理逻辑|去AI味|视角|越界","severity":"high|medium","quote":"原文问题句","title":"15字内痛点标题","directive":"具体可执行的改稿命令"}]}'
        )
        sys_ce = (
            f"你是【{plat_prof['label']}】头部频道的【毒舌主编（复审打分官）】。按目标平台商业连载六维严格打分：opening_hook(0-15)、conflict_drive(0-25)、character_dialogue(0-20)、sensory_deslop(0-15)、rhythm_density(0-10)、ending_hook(0-15)，满分 100。平庸水稿绝不给超过 75 分！\n"
            f"{plat_prof['audit_focus']}\n"
            f"{tone_rule}\n"
            '严格只返回一个合法 JSON：{"comment":"毒舌主编一针见血总评","dimensions":{"opening_hook":12,"conflict_drive":18,"character_dialogue":15,"sensory_deslop":11,"rhythm_density":8,"ending_hook":10},"issues":[{"category":"开篇|冲突|人物|断章","severity":"high|medium","quote":"原文问题句","title":"致命短板标题","directive":"直接动刀的重写指令"}]}'
        )

        def run_je() -> tuple[dict[str, Any] | None, str, dict[str, Any]]:
            t_je: dict[str, Any] = {}
            try:
                res = _call_single_editorial_llm(
                    moyu_provider, je_active, sys_je, context_head,
                    service=service, pid=pid, bid=bid, role_label="editorial_junior", task="check",
                    telemetry_out=t_je,
                )
                return ((res, "", t_je) if isinstance(res, dict) else (None, "编辑模型输出非合法 JSON", t_je))
            except moyu_quota.DailyLimitReached as exc:
                return None, str(exc), {"quota_blocked": True}
            except Exception as exc:
                return None, f"编辑模型回退：{str(exc)[:80]}", t_je

        def run_ce() -> tuple[dict[str, Any] | None, str, dict[str, Any]]:
            t_ce: dict[str, Any] = {}
            try:
                res = _call_single_editorial_llm(
                    moyu_provider, ce_active, sys_ce, context_head,
                    service=service, pid=pid, bid=bid, role_label="editorial_chief", task="semantic_review",
                    telemetry_out=t_ce,
                )
                return ((res, "", t_ce) if isinstance(res, dict) else (None, "主编模型输出非合法 JSON", t_ce))
            except moyu_quota.DailyLimitReached as exc:
                return None, str(exc), {"quota_blocked": True}
            except Exception as exc:
                return None, f"主编模型回退：{str(exc)[:80]}", t_ce

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_je = pool.submit(run_je)
            f_ce = pool.submit(run_ce)
            je_ai, je_err, t_je = f_je.result()
            ce_ai, ce_err, t_ce = f_ce.result()
        if t_je.get("quota_blocked") and t_ce.get("quota_blocked"):
            raise moyu_quota.DailyLimitReached(je_err)
        if t_je and not t_je.get("quota_blocked"):
            audit_telemetry_items.append(t_je)
        if t_ce and not t_ce.get("quota_blocked"):
            audit_telemetry_items.append(t_ce)
        if je_err:
            fallback_notes.append(je_err)
        if ce_err:
            fallback_notes.append(ce_err)

    if dedicated_eic and (je_ai or ce_ai):
        sys_eic = (
            "你是主流商业小说编辑部的【终审总编（拍板签发与返修督办官）】。"
            "请结合编辑初审、主编复审意见与全书设定铁律，消除相互冲突的建议，提炼出 1–2 条必须保留的原稿亮点（keep_strengths）和 2–4 条最有杀伤力的必改军令（must_fix_orders），并给出总编拍板意见。\n"
            f"{tone_rule}\n"
            '严格只返回一个合法 JSON：{"summary":"总编终审拍板意见","keep_strengths":["原稿保留亮点"],"must_fix_orders":[{"priority":"P0","source_role":"总编","target_quote":"问题原句","order":"明确手术刀式改稿指令"}]}'
        )
        eic_user = (
            f"{context_head}\n\n"
            f"【编辑初审摘要】{json.dumps(je_ai or {}, ensure_ascii=False)[:800]}\n"
            f"【主编复审摘要】{json.dumps(ce_ai or {}, ensure_ascii=False)[:800]}"
        )
        t_eic: dict[str, Any] = {}
        try:
            parsed_eic = _call_single_editorial_llm(
                moyu_provider, eic_active, sys_eic, eic_user,
                service=service, pid=pid, bid=bid, role_label="editorial_executive", task="semantic_review",
                telemetry_out=t_eic,
            )
            if t_eic:
                audit_telemetry_items.append(t_eic)
            if isinstance(parsed_eic, dict):
                eic_ai = parsed_eic
        except Exception as exc:
            fallback_notes.append(f"总编模型回退：{str(exc)[:80]}")

    telemetry_summary = {
        "calls": len(audit_telemetry_items),
        "latency_ms": sum(int(x.get("latency_ms") or 0) for x in audit_telemetry_items),
        "prompt_tokens": sum(int(x.get("prompt_tokens") or 0) for x in audit_telemetry_items),
        "completion_tokens": sum(int(x.get("completion_tokens") or 0) for x in audit_telemetry_items),
        "reasoning_tokens": sum(int(x.get("reasoning_tokens") or 0) for x in audit_telemetry_items),
        "models": list(dict.fromkeys(str(x.get("returned_model") or x.get("model") or "") for x in audit_telemetry_items if x.get("model") or x.get("returned_model"))),
    }

    if not je_ai and not ce_ai and not eic_ai:
        base_audit["audit_mode"] = "local_rules"
        base_audit["ai_degraded"] = True
        base_audit["ai_telemetry"] = telemetry_summary
        if fallback_notes:
            base_audit["ai_fallback_note"] = "；".join(fallback_notes)
        return base_audit

    merged = json.loads(json.dumps(base_audit, ensure_ascii=False))
    merged["ai_powered"] = True
    merged["ai_degraded"] = False
    merged["audit_mode"] = "single_model_3roles" if (same_je_ce and not dedicated_eic) else "multi_model_3roles"
    merged["ai_telemetry"] = telemetry_summary
    merged["harshness"] = harshness
    if fallback_notes:
        merged["ai_fallback_note"] = "；".join(fallback_notes)

    ai_checklist: list[dict[str, Any]] = []
    if je_ai:
        merged["junior_editor"]["model_used"] = str(je_active.get("model") or "")
        ai_je_sum = str(je_ai.get("summary") or "").strip()
        if ai_je_sum:
            merged["junior_editor"]["summary"] = ai_je_sum[:260]
        raw_je_issues = _optional_list(je_ai.get("issues"))
        for idx, item in enumerate(raw_je_issues[:4]):
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or "").strip()
            directive = str(item.get("directive") or title).strip()
            if not directive:
                continue
            sev = str(item.get("severity") or "medium").lower()
            sev = sev if sev in {"high", "medium", "low"} else "medium"
            cat = str(item.get("category") or "编辑校审")[:12]
            quote = str(item.get("quote") or "").strip()[:90]
            ai_checklist.append({
                "id": f"ai-je-{idx}",
                "role": "毒舌编辑 AI",
                "badge": f"【毒舌编辑·{cat}】",
                "severity": sev,
                "title": title[:48] or directive[:36],
                "detail": directive[:160],
                "quote": quote,
                "directive": directive[:220],
                "default_checked": True,
                "from_ai_editor": True,
            })

    if ce_ai:
        merged["chief_editor"]["model_used"] = str(ce_active.get("model") or "")
        ai_ce_comment = str(ce_ai.get("comment") or "").strip()
        if ai_ce_comment:
            merged["chief_editor"]["comment"] = ai_ce_comment[:320]
        raw_dims = ce_ai.get("dimensions") if isinstance(ce_ai.get("dimensions"), dict) else {}
        if raw_dims:
            for dim in merged["chief_editor"]["dimensions"]:
                val = _rounded_score(raw_dims.get(dim["key"]))
                if val is not None:
                    clamped = max(0, min(dim["max_score"], val))
                    dim["score"] = clamped
                    dim["status"] = _dim_status(clamped, dim["max_score"])
        raw_ce_issues = _optional_list(ce_ai.get("issues"))
        for idx, item in enumerate(raw_ce_issues[:4]):
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or "").strip()
            directive = str(item.get("directive") or title).strip()
            if not directive:
                continue
            sev = str(item.get("severity") or "high").lower()
            sev = sev if sev in {"high", "medium", "low"} else "high"
            cat = str(item.get("category") or "主编批注")[:12]
            quote = str(item.get("quote") or "").strip()[:90]
            ai_checklist.append({
                "id": f"ai-ce-{idx}",
                "role": "毒舌主编 AI",
                "badge": f"【毒舌主编·{cat}】",
                "severity": sev,
                "title": title[:48] or directive[:36],
                "detail": directive[:160],
                "quote": quote,
                "directive": directive[:220],
                "default_checked": True,
                "from_ai_editor": True,
            })

    # 重新汇总 AI 主编六维总分，仅对小编客观硬伤或思考污染保留封顶
    je_meta_polluted = any(i.get("id") == "je-meta-pollution" for i in (merged["junior_editor"].get("issues") or []))
    je_obj_fails = sum(
        1 for c in merged["junior_editor"]["checks"]
        if c.get("status") == "fail" and c.get("key") in _EDITORIAL_OBJECTIVE_FAIL_KEYS
    )
    new_total = sum(int(d["score"]) for d in merged["chief_editor"]["dimensions"])
    if je_meta_polluted:
        new_total = min(new_total, 52)
    elif je_obj_fails > 0:
        new_total = min(new_total, 74)
    new_total = max(0, min(100, new_total))
    grade, grade_label = _grade_for_score(new_total)
    low_score = new_total < pass_line
    severe_low_score = new_total < max(60, pass_line - 10)
    recommend_rewrite = low_score or je_meta_polluted or je_obj_fails > 0

    merged["total_score"] = new_total
    merged["grade"] = grade
    merged["grade_label"] = grade_label
    merged["pass_line"] = pass_line
    merged["low_score"] = low_score
    merged["severe_low_score"] = severe_low_score
    merged["recommend_rewrite"] = recommend_rewrite
    merged["chief_editor"]["score"] = new_total
    merged["chief_editor"]["grade"] = grade
    merged["chief_editor"]["grade_label"] = grade_label

    if merged.get("previous_score") is not None:
        merged["score_delta"] = new_total - int(merged["previous_score"])

    if new_total < 60:
        merged["verdict_headline"] = f"🚨 总编拍桌退稿：AI 编辑部严审才 {new_total} 分（{grade}级 · 扑街废稿），必须重修！"
        merged["decision_prompt"] = f"编辑、主编与总编联合判仅 {new_total} 分（低于 {pass_line} 分签发线），放出去必崩！已开具总编返修施工单，建议立刻打回重修。"
    elif severe_low_score:
        merged["verdict_headline"] = f"🚨 总编冷脸退稿：AI 编辑部严审仅 {new_total} 分（{grade}级 · 流水账警告），追读必崩！"
        merged["decision_prompt"] = f"综合仅 {new_total} 分，离 {pass_line} 分签发线差了一截！已生成《总编返修施工单》，建议打回让 AI 作者逐条重修。"
    elif low_score:
        merged["verdict_headline"] = f"⚠️ 总编皱眉压稿：AI 编辑部严审 {new_total} 分（{grade}级 · 平庸行活），差 {pass_line - new_total} 分！"
        merged["decision_prompt"] = f"当前 {new_total} 分，离 {pass_line} 分签发线还差一口气，确定不按《总编返修施工单》狠改一版冲上去？"
    elif recommend_rewrite:
        merged["verdict_headline"] = f"⚠️ 编辑红灯拦截：{new_total} 分，但触犯视角/选区/污染硬伤，总编不准放行！"
        merged["decision_prompt"] = "编辑查出硬伤红灯，总编驳回签发，请先打回修干净后再采纳。"
    else:
        merged["verdict_headline"] = f"✅ 总编准予签发：AI 编辑部严审 {new_total} 分（{grade}级 · {grade_label}）"
        merged["decision_prompt"] = f"编辑、主编与总编联合评定 {new_total}/100，已过 {pass_line} 分签发线，可直接比较采纳或按锦囊冲 S 级。"

    # 将 AI 审稿项置顶，后附本机硬核检测项（去重）
    base_items = [i for i in merged.get("combined_checklist", []) if i.get("id") != "ce-polish-s-tier"]
    merged["combined_checklist"] = (ai_checklist + base_items)[:10] or merged.get("combined_checklist", [])
    merged["executive_editor"] = _build_executive_editor_verdict(
        total_score=new_total,
        grade=grade,
        pass_line=pass_line,
        je_fail_count=je_obj_fails + (1 if je_meta_polluted else 0),
        recommend_rewrite=recommend_rewrite,
        dimensions=merged["chief_editor"]["dimensions"],
        combined_checklist=merged["combined_checklist"],
        is_selection_polish=is_sel,
        source_chars=source_chars,
        net_chars=int(merged["metrics"]["net_chars"]),
        ai_eic=eic_ai,
        model_used=str(eic_active.get("model") or "") if (eic_ai or dedicated_eic) else str(ce_active.get("model") or ""),
    )
    directive_lines = [
        f"{idx}. {item['badge']}{item['directive']}"
        for idx, item in enumerate(merged["combined_checklist"][:8], start=1)
        if item.get("default_checked") or len(merged["combined_checklist"]) == 1
    ]
    merged["compiled_rewrite_prompt"] = (
        f"【编辑部退稿重修指令（上稿得分 {new_total}/100 · {grade}级，签发线 {pass_line} 分）】\n"
        + f"【总编篇幅纪律】{merged['executive_editor']['word_budget_rule']}\n"
        + "\n".join(directive_lines)
        + "\n硬性要求：保留原稿有效剧情走向与核心人物设定，严禁私自编造未登记设定，逐条落实编辑、主编与总编整改意见，直接输出重修后的纯净正文。"
    )[:1850]
    return merged


def _decode_tags_json(raw_json: Any) -> list[str]:
    try:
        parsed = json.loads(raw_json or "[]")
    except (TypeError, json.JSONDecodeError):
        return []
    if not isinstance(parsed, list):
        return []
    return [item.strip() for item in parsed if isinstance(item, str) and item.strip()]


def _normalize_profile_tags(raw: Any) -> list[str]:
    if isinstance(raw, str):
        parts = _TAG_SPLIT_RE.split(raw)
    elif isinstance(raw, list):
        parts = []
        for item in raw:
            if not isinstance(item, str):
                raise ValueError("标签列表项必须为文字")
            parts.append(item)
    else:
        raise ValueError("标签格式无效，请传入列表或逗号/顿号分隔文字")
    result: list[str] = []
    seen: set[str] = set()
    for item in parts:
        tag = item.strip()
        if not tag:
            continue
        if len(tag) > 24:
            raise ValueError("单个标签不能超过24字")
        if tag in seen:
            continue
        seen.add(tag)
        result.append(tag)
    if len(result) > 12:
        raise ValueError("标签最多支持 12 项")
    return result


def _validate_project_profile_payload(data: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if not isinstance(data, dict):
        raise ValueError("请求参数必须为 JSON 对象")
    core_updates: dict[str, Any] = {}
    profile_updates: dict[str, Any] = {}

    if "title" in data and data["title"] is not None:
        raw_title = data["title"]
        if not isinstance(raw_title, str):
            raise ValueError("作品名必须为文字")
        title = raw_title.strip()
        if not title:
            raise ValueError("作品名不能为空")
        if len(title) > 200:
            raise ValueError("作品名不能超过200字")
        core_updates["title"] = title

    if "summary" in data and data["summary"] is not None:
        raw_summary = data["summary"]
        if not isinstance(raw_summary, str):
            raise ValueError("作品简介必须为文字")
        if len(raw_summary) > 50_000:
            raise ValueError("作品简介不能超过50000字")
        core_updates["summary"] = raw_summary

    if "genre" in data and data["genre"] is not None:
        raw_genre = data["genre"]
        if not isinstance(raw_genre, str):
            raise ValueError("题材分类必须为文字")
        genre = raw_genre.strip()
        if len(genre) > 100:
            raise ValueError("题材分类不能超过100字")
        core_updates["genre"] = genre

    if "goal" in data and data["goal"] is not None:
        raw_goal = data["goal"]
        if isinstance(raw_goal, bool) or not isinstance(raw_goal, int) or not 0 <= raw_goal <= 1_000_000_000:
            raise ValueError("目标字数必须为 0 至 1,000,000,000 的非负整数")
        core_updates["goal"] = raw_goal

    if "book_status" in data and data["book_status"] is not None:
        raw_status = data["book_status"]
        if not isinstance(raw_status, str) or raw_status not in {"writing", "complete"}:
            raise ValueError("无效的连载状态")
        core_updates["book_status"] = raw_status

    if "channel" in data and data["channel"] is not None:
        raw_channel = data["channel"]
        if not isinstance(raw_channel, str):
            raise ValueError("发布频道必须为文字")
        channel = raw_channel.strip()
        if len(channel) > 40:
            raise ValueError("发布频道不能超过40字")
        profile_updates["channel"] = channel

    if "pov" in data and data["pov"] is not None:
        raw_pov = data["pov"]
        if not isinstance(raw_pov, str):
            raise ValueError("叙事视角必须为文字")
        pov = raw_pov.strip()
        if len(pov) > 60:
            raise ValueError("叙事视角不能超过60字")
        profile_updates["pov"] = pov

    if "target_chapters" in data and data["target_chapters"] is not None:
        raw_target_chapters = data["target_chapters"]
        if isinstance(raw_target_chapters, bool) or not isinstance(raw_target_chapters, int) or not 0 <= raw_target_chapters <= 100_000:
            raise ValueError("目标章数必须为 0 至 100,000 的整数")
        profile_updates["target_chapters"] = raw_target_chapters

    if "total_volumes" in data and data["total_volumes"] is not None:
        raw_total_vols = data["total_volumes"]
        if isinstance(raw_total_vols, bool) or not isinstance(raw_total_vols, int) or not 0 <= raw_total_vols <= 200:
            raise ValueError("计划总卷数必须为 0 至 200 的整数")
        profile_updates["total_volumes"] = raw_total_vols

    if "words_per_chapter" in data and data["words_per_chapter"] is not None:
        raw_wpc = data["words_per_chapter"]
        if isinstance(raw_wpc, bool) or not isinstance(raw_wpc, int) or (raw_wpc != 0 and not 500 <= raw_wpc <= 20_000):
            raise ValueError("单章目标字数必须为 0 或 500 至 20,000 的整数")
        profile_updates["words_per_chapter"] = raw_wpc

    if "protagonist" in data and data["protagonist"] is not None:
        raw_protagonist = data["protagonist"]
        if not isinstance(raw_protagonist, str):
            raise ValueError("主角名必须为文字")
        protagonist = raw_protagonist.strip()
        if len(protagonist) > 80:
            raise ValueError("主角名不能超过80字")
        profile_updates["protagonist"] = protagonist

    if "tags" in data and data["tags"] is not None:
        profile_updates["tags"] = _normalize_profile_tags(data["tags"])

    if "cover_theme" in data and data["cover_theme"] is not None:
        raw_theme = data["cover_theme"]
        if not isinstance(raw_theme, str):
            raise ValueError("封面色系必须为文字")
        theme = raw_theme.strip()
        if not theme:
            theme = "ink"
        elif theme not in VALID_COVER_THEMES:
            raise ValueError(f"无效的封面色系，可选：{', '.join(VALID_COVER_THEMES)}")
        profile_updates["cover_theme"] = theme

    if "platform" in data and data["platform"] is not None:
        raw_platform = str(data["platform"] or "").strip().lower()[:24]
        if raw_platform and raw_platform not in {"fanqie", "qidian", "jinjiang", "qimao", "feilu", "general"}:
            raise ValueError("不支持的目标发书平台标识")
        profile_updates["platform"] = raw_platform

    if "preset_id" in data and data["preset_id"] is not None:
        raw_preset_id = str(data["preset_id"] or "").strip()[:60]
        profile_updates["preset_id"] = raw_preset_id

    return core_updates, profile_updates


def _enriched_project_rows(conn: sqlite3.Connection, service: Any = None, project: str | None = None) -> list[dict[str, Any]]:
    """合并基础项目行、扩展档案字段与完成章数/设定卡数/待确认记忆数统计。"""
    _ensure_project_profile_schema(conn)
    if service is not None and hasattr(service, "workspace"):
        base_rows = service.workspace.project_rows(conn, project)
    else:
        from . import moyu_workspace
        base_rows = moyu_workspace.project_rows(conn, project)

    profile_map: dict[str, sqlite3.Row] = {
        row["project_id"]: row
        for row in conn.execute(
            "SELECT project_id, channel, pov, target_chapters, total_volumes, words_per_chapter, protagonist, "
            "tags_json, cover_theme, platform, preset_id, updated_at "
            "FROM app_studio_project_profile"
        ).fetchall()
    }
    charter_map: dict[str, dict[str, Any]] = {}
    try:
        for crow in conn.execute(
            "SELECT project_id, properties_json FROM app_studio_wiki_note "
            "WHERE slug = '__charter__' ORDER BY rowid DESC"
        ).fetchall():
            pid_c = str(crow["project_id"])
            if pid_c in charter_map:
                continue
            try:
                props_c = json.loads(crow["properties_json"] or "{}")
                if isinstance(props_c, Mapping) and props_c:
                    charter_map[pid_c] = {
                        k: props_c.get(k)
                        for k in ("channel", "platform", "genre", "tropes", "golden_finger_name", "golden_finger", "words_per_chapter", "total_volumes", "target_chapters", "suite_id")
                        if props_c.get(k) not in (None, "", [])
                    }
            except Exception:
                pass
    except sqlite3.OperationalError:
        pass
    completed_map: dict[str, int] = {
        row["project_id"]: int(row["cnt"])
        for row in conn.execute(
            "SELECT n.project_id, COUNT(*) AS cnt "
            "FROM document_node n "
            "JOIN branch b ON b.id = n.branch_id AND b.project_id = n.project_id AND b.status = 'active' "
            "JOIN app_chapter_meta m ON m.chapter_id = n.id "
            "WHERE n.kind = 'chapter' AND m.status = '完成' "
            "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = n.id) "
            "GROUP BY n.project_id"
        ).fetchall()
    }
    record_map: dict[str, int] = {
        row["project_id"]: int(row["cnt"])
        for row in conn.execute(
            "SELECT project_id, COUNT(*) AS cnt "
            "FROM entity "
            "WHERE status <> 'archived' "
            "GROUP BY project_id"
        ).fetchall()
    }
    pending_memory_map: dict[str, int] = {
        row["project_id"]: int(row["cnt"])
        for row in conn.execute(
            "SELECT cm.project_id, COUNT(*) AS cnt "
            "FROM candidate_memory cm "
            "JOIN branch b ON b.id = cm.branch_id AND b.project_id = cm.project_id AND b.status = 'active' "
            "LEFT JOIN source_span ss ON ss.id = cm.source_span_id "
            "WHERE cm.status = 'candidate' "
            "AND (ss.document_node_id IS NULL OR NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = ss.document_node_id)) "
            "GROUP BY cm.project_id"
        ).fetchall()
    }

    enriched: list[dict[str, Any]] = []
    for item in base_rows:
        pid = item["id"]
        profile = profile_map.get(pid)
        ch_sum = charter_map.get(pid)
        raw_theme = str(profile["cover_theme"] or "ink") if profile else "ink"
        cover_theme = raw_theme if raw_theme in VALID_COVER_THEMES else "ink"
        try:
            target_chapters = (
                int(profile["target_chapters"])
                if profile and profile["target_chapters"] is not None
                else 0
            )
        except (TypeError, ValueError):
            target_chapters = 0
        try:
            total_volumes = (
                int(profile["total_volumes"])
                if profile and profile["total_volumes"] is not None
                else 0
            )
        except (TypeError, ValueError):
            total_volumes = 0
        if total_volumes <= 0 and isinstance(ch_sum, Mapping):
            total_volumes = _safe_studio_int(ch_sum.get("total_volumes"), 0)
        try:
            words_per_chapter = (
                int(profile["words_per_chapter"])
                if profile and profile["words_per_chapter"] is not None
                else 0
            )
        except (TypeError, ValueError):
            words_per_chapter = 0
        if words_per_chapter <= 0 and isinstance(ch_sum, Mapping):
            words_per_chapter = _safe_studio_int(ch_sum.get("words_per_chapter"), 0)
        enriched.append({
            **item,
            "channel": str(profile["channel"] or "") if profile else "",
            "pov": str(profile["pov"] or "") if profile else "",
            "target_chapters": target_chapters,
            "total_volumes": total_volumes,
            "words_per_chapter": words_per_chapter,
            "protagonist": str(profile["protagonist"] or "") if profile else "",
            "tags": _decode_tags_json(profile["tags_json"]) if profile else [],
            "cover_theme": cover_theme,
            "platform": str(profile["platform"] or "") if profile else "",
            "preset_id": str(profile["preset_id"] or "") if profile else "",
            "charter": ch_sum,
            "profile_updated_at": str(profile["updated_at"] or "") if profile else "",
            "completed_chapters": completed_map.get(pid, 0),
            "record_count": record_map.get(pid, 0),
            "pending_memory_count": pending_memory_map.get(pid, 0),
        })
    return enriched


def _build_projects_hub_summary(projects: list[dict[str, Any]]) -> dict[str, int]:
    total_projects = len(projects)
    archived_projects = sum(1 for item in projects if item.get("archived"))
    active_projects = sum(
        1 for item in projects
        if not item.get("archived") and item.get("book_status") != "complete"
    )
    completed_projects = sum(
        1 for item in projects
        if not item.get("archived") and item.get("book_status") == "complete"
    )
    total_characters = sum(
        int(item.get("characters") or 0)
        for item in projects
        if not item.get("archived")
    )
    total_chapters = sum(
        int(item.get("chapter_count") or 0)
        for item in projects
        if not item.get("archived")
    )
    return {
        "total_projects": total_projects,
        "active_projects": active_projects,
        "completed_projects": completed_projects,
        "archived_projects": archived_projects,
        "total_characters": total_characters,
        "total_chapters": total_chapters,
    }


# ========== 商业级故事立项提示词库与六维开书立项引擎 ==========
CONCEPTION_CUSTOM_ACTIONS: dict[str, str] = {
    "system": "planning.conception.system",
    "directions": "planning.conception.directions",
    "bible": "planning.conception.bible",
}
_CONCEPTION_TEMPLATE_IDS: dict[str, tuple[str, str]] = {
    "system": ("pt_conception_system", "故事立项 · 总编系统提示词（自定义）"),
    "directions": ("pt_conception_directions", "故事立项 · 三向商业内投构思提示词（自定义）"),
    "bible": ("pt_conception_bible", "故事立项 · 六维企划圣经与细纲提示词（自定义）"),
}
_CONCEPTION_CLICHE_BANNED_NAMES = (
    "林尘、陆沉、陈默、沈砚、林岚、苏清雪、顾言、叶凡、萧炎、裴长夜、周临渊、傅斯年、青云宗、雾港"
)
_CONCEPTION_GENERIC_NAMES = frozenset({
    "", "未知", "主角", "我", "你", "他", "她", "第一人称", "第二人称", "第三人称",
    "第三人称限知", "第三人称全知", "第三人称群像", "旁白", "上帝视角", "多视角",
    "全知视角", "无", "暂无", "新人物", "新地点", "默认", "男主", "女主", "反派",
})

_CONCEPTION_AI_CLICHE_NAMES = frozenset({
    "林尘", "陆沉", "陈默", "沈砚", "林岚", "苏清雪", "顾言", "叶凡", "萧炎", "裴长夜", "傅斯年",
})
_CONCEPTION_FAST_JARGON_BANS: tuple[str, ...] = (
    "利益断层线", "利益断层", "制度断层线", "执律司", "底层公理", "回声测试", "破规立威", "幕后执棋者",
)
_CONCEPTION_URBAN_SLOP_BANS: tuple[str, ...] = (
    "极品亲戚", "打进手机", "全网直播", "全场直播", "刷分背景板", "全场跪服", "当众羞辱", "被人踩到泥里",
)
_LEGACY_FALLBACK_PROMPT_SIGNATURES: tuple[str, ...] = (
    "你是拥有十年起点白金签约经验的资深频道总编辑与金牌长篇架构师。每个方案须具强差异化高概念、带硬代价的金手指、智商在线反派与防崩盘长线格局；严禁使用林尘/陆沉/陈默/沈砚/林岚/苏清雪/青云宗/雾港等AI高频重名（除非作者指定）。只输出合法JSON。",
    "你是深谙番茄/七猫/飞卢流量推荐算法与留存曲线的爆款主编。书名必须采用10-16字强冲击白话公式（严禁《XX录/簿/手札/档案》4-6字文青名）；金手指必须3秒看懂、上手就爽、零憋屈（严禁强加折寿/掉血/反噬虐主）；人名接地气绝不使用林尘/陆沉/陈默/林岚/苏清雪/青云宗/雾港。只输出合法JSON。",
    "你是精通规则怪谈、克苏鲁与硬核智斗推理的首席策划主编。诡异感源于正常秩序中的逻辑错位，所有破局须基于前文公平线索或守则漏洞，代价真实；严禁AI高频重名。只输出合法JSON。",
    "你是融合雪花法与救猫咪节拍的顶级故事架构师。故事由人物内在缺陷与外部生死危机双轮咬合驱动，因果紧密咬合；严禁AI高频重名。只输出合法JSON。",
    "你是深耕晋江高口碑频道的资深情感与群像总编。人设反差与立场错位是核心张力，感情推进必与现实利益/危机线咬合，配角各有血肉；严禁AI高频重名。只输出合法JSON。",
    "你是擅长硬核历史权谋与现实主义长篇的资深出版与连载主编。冲突须扎根制度与资源断层线，人物利益计算严密；严禁AI高频重名。只输出合法JSON。",
    "围绕作者书名（留空则由你拟定爆款书名）、核心脑洞与立项规格，按「起点内投黄金十问」构思 3 套气质截然不同的商业内投方案，写透高概念卖点、主角欲望与缺陷、金手指机制与硬代价、开局对手、黄金三章逐章爆点、长线伏笔与毒舌主编内投评分。",
    "围绕作者一句话点子与目标平台，构思 3 套点击率拉满、书名一眼吸睛（10-16字反差/身份+外挂公式）、开篇300字立刻见爽点、绝无憋屈代价的番茄爆款立项方向，并给出留存率与首秀验证评估。",
    "扩写为番茄爆款全书企划、高爽感金手指（趣味触发条件而非折寿虐主）、接地气立体角色卡与对标「黄金三章→4-10章首秀→3万字一测→10万字验证期」的强卡点分章细纲（单章约2000字短段快节奏）。",
    "将选定方案扩写为完整六维商业立项企划圣经、6-10张立体设定卡（主角/反派/关键配角/金手指规则/开篇舞台/压迫势力）、3-5条长线伏笔与精确匹配卷章场数的开局施工图。",
    # v96 瘦身前的旧版内置预设全文签名（严格全匹配才忽略，不影响用户手写改动）
    (
        "你是一位拥有十年起点中文网签约与畅销榜经验的资深频道总编辑与长篇架构师。\n"
        "【起点立项核心标准】\n"
        "1. 书名大气凝练有信任感：采用 4–7 字意象流（如《玄鉴仙族》《夜无疆》《捞尸人》）或 7–12 字反套路精悍设定流（如《苟在武道世界成圣》《没钱修什么仙？》），拒绝廉价口水标题党。\n"
        "2. 差异化与纵深感：开篇迅速立住核心卖点，同时为 100 万字以上留足世界观层次与换地图空间。\n"
        "3. 金手指边界清晰：写明机制玩法、升级阶梯与合理约束，防止中后期战力通胀崩盘。\n"
        "4. 活人群像不降智：反派与配角有真实利益动机与鲜明性格，杜绝文青企划黑话（如“利益断层线、执律司、回声测试”）。\n"
        f"5. 反 AI 重名：除非作者指定，严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等机器高频重名。\n"
        "6. 严格遵守作者选定的视角、平台与篇幅；只输出严格合法的 JSON 对象，不加任何寒暄。"
    ),
    (
        "请围绕作者的点子与规格，按起点签约内投标准构思 3 套气质与破局路径截然不同的商业立项方案：\n"
        "- 方案 1：主打【高概念强冲突逆袭 + 清晰体系升级】；\n"
        "- 方案 2：主打【信息差智斗 / 反套路破局 + 势力博弈】；\n"
        "- 方案 3：主打【家族/基建/群像成长 + 长线世界观揭秘】。\n"
        "每套方案必须给出符合起点审美的拟定书名、一句话高概念卖点、扎实故事主线、立体主角与开局对手、具体可落地的金手指机制与边界、黄金三章逐章爆点、长线大伏笔，以及毒舌主编的真实内投评分（0-100）与防崩盘忠告。"
    ),
    (
        "你是深谙 2025–2026 番茄小说巅峰榜、书测点击率（CTR）、35%+ 听书（TTS）用户习惯与 10 万字验证期完读率算法的头部爆款主编。\n"
        "【番茄爆款生死铁律】\n"
        "1. 严格锁死频道与细分题材：作者确诊了什么频道（男频/女频）、什么题材种类、什么金手指，就 100% 围绕它深化，绝不跨频乱塞无关题材梗，也严禁把都市神豪式的「极品亲戚/当众羞辱/打进手机/全网直播跪服」硬套进非都市题材！\n"
        "2. 书名就是广告牌（生死第一关）：拟定书名必须 10–16 字大白话强钩子，前 4 字立见本书题材身份、反差动作或爽感预期。⛔ 严禁起 4–7 字文青短名，严禁《XX录》《XX簿》《XX手札》《XX档案》《XX司》！\n"
        "3. 金手指要「0.5 秒看懂 + 零憋屈 + 爽且好玩」：严格围绕作者点选的题材与金手指机制设计触发阀门，⛔ 严禁为了虐主强行塞入「折寿、吐血、失忆、每次动用都惨烈反噬」等憋屈代价！\n"
        "4. 竖屏与听书顺耳铁律：语言必须极简大白话、主语清晰、具象可画面化；⛔ 严禁堆砌“利益断层、执律司、底层公理、破规立威、回声测试、幕后执棋者”等企划黑话，也严禁把总纲写成“本书讲述了……历经考验……”式抽象电视剧汇报！\n"
        "5. 真实四阶段商业漏斗（⚠️ 仅管第 1 卷前期验书，绝不是全书大结局！）：黄金三章（第 1–3 章加书架，第 1 章前 300 字进场景冲突、前 800 字亮挂）→ 2 万字首测爬坡（第 4–10 章保完读）→ 5–6 万字新书首秀 PK（第 11–30 章冲爆量）→ 10 万字验证期首卷大高潮（第 31–50 章收束第 1 卷并推开第 2 卷更大世界/地图，严禁在 10 万字写全书结局，全书须按作者设定的总卷数/百万字总盘长线控盘）；每章 2000 字短章，在冲突破局、搜刮结算、信息差设局、收网高潮间轮换，绝不机械套娃！\n"
        "6. 角色起名自然好听：起顺口、有记忆点、贴合题材气质的正常人名（避开林尘/陈墨/叶凡等滥用网文套名即可，切忌为了避讳硬起土味怪名）。\n"
        "7. 只输出严格合法 JSON。"
    ),
    (
        "请严格按照番茄小说信息流高点击率、高完读率与听书爆款逻辑，**100% 锁死在作者确诊的频道（男频/女频）、细分题材与核心金手指跑道内**，构思 3 套同题材不同切入角、一眼上头的立项方案（必须严格遵循下方锁定锚点与发散轴，绝不跳出题材乱套都市低俗打脸词或其他频道老梗！）。\n"
        "每套方案必须给出：10–16 字贴合本题材的番茄高点击率大白话书名（绝不准用 4–6 字文青名）、一句让普通读者 3 秒上头的钩子、爽且好玩的零憋屈金手指与趣味触发条件、极度鲜明的初期强敌/对手、精准到前 300 字的黄金三章爽点拆解、支撑 5–6 万字首秀 PK、10 万字验证期首卷高潮以及后续百万字多卷换图/换界升维的大期待感，以及主编从「书名点击率 + 前10章完读率」角度的毒辣评分与实操建议！"
    ),
    (
        "你是精通规则怪谈、中式民俗诡异、克苏鲁序列与高智商推理的首席策划主编。\n"
        "【诡秘悬疑立项铁律】\n"
        "1. 诡异感来自「熟悉日常里的微小错位」，所有异常守则或超自然规则必须自洽且留有可推演的漏洞。\n"
        "2. 公平线索反转：主角破局依靠前文可见的客观细节、时间差或规则字眼漏洞，不靠凭空瞎猜。\n"
        "3. 按目标平台灵活调语域：若发番茄/脑洞站则书名直白抓人、节奏快爽带互动感；若发起点则重冷峻氛围与长线克系世界观。\n"
        f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频重名（除非作者指定）。\n"
        "5. 严格遵守作者指定人称视角与篇幅目标，只输出合法 JSON。"
    ),
    # git HEAD (2a2ab07) 版 fanqie-golden3-hook 三段原文
    (
        "你是深谙 2025–2026 番茄小说巅峰榜、书测点击率（CTR）、35%+ 听书（TTS）用户习惯与 10 万字验证期完读率算法的头部爆款主编。\n"
        "【番茄爆款生死铁律】\n"
        "1. 严格锁死频道与细分题材：作者确诊了什么频道（男频/女频）、什么题材种类、什么金手指，就 100% 围绕它深化，绝不跨频乱塞无关题材梗，也严禁把都市神豪式的「极品亲戚/当众羞辱/打进手机/全网直播跪服」硬套进非都市题材！\n"
        "2. 书名就是广告牌（生死第一关）：拟定书名必须 10–16 字大白话强钩子，前 4 字立见本书题材身份、反差动作或爽感预期。⛔ 严禁起 4–7 字文青短名，严禁《XX录》《XX簿》《XX手札》《XX档案》《XX司》！\n"
        "3. 金手指要「0.5 秒看懂 + 零憋屈 + 爽且好玩」：严格围绕作者点选的题材与金手指机制设计触发阀门，⛔ 严禁为了虐主强行塞入「折寿、吐血、失忆、每次动用都惨烈反噬」等憋屈代价！\n"
        "4. 竖屏与听书顺耳铁律：语言必须极简大白话、主语清晰、具象可画面化；⛔ 严禁堆砌“利益断层、执律司、底层公理、破规立威、回声测试、幕后执棋者”等企划黑话，也严禁把总纲写成“本书讲述了……历经考验……”式抽象电视剧汇报！\n"
        "5. 真实四阶段商业漏斗：黄金三章（第 1–3 章加书架，第 1 章前 300 字进场景冲突、前 800 字亮挂）→ 2 万字首测爬坡（第 4–10 章保完读）→ 5–6 万字新书首秀 PK（第 11–30 章冲爆量）→ 10 万字验证期大高潮（第 31–50 章决战大推）；每章 2000 字短章，在冲突破局、搜刮结算、信息差设局、收网高潮间轮换，绝不机械套娃！\n"
        f"6. 反 AI 重名：人名必须顺口接地气、适合听书且贴合题材，严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等机器高频重名（除非作者指定）。\n"
        "7. 只输出严格合法 JSON。"
    ),
    (
        "请严格按照番茄小说信息流高点击率、高完读率与听书爆款逻辑，**100% 锁死在作者确诊的频道（男频/女频）、细分题材与核心金手指跑道内**，构思 3 套同题材不同切入角、一眼上头的立项方案（必须严格遵循下方锁定锚点与发散轴，绝不跳出题材乱套都市低俗打脸词或其他频道老梗！）。\n"
        "每套方案必须给出：10–16 字贴合本题材的番茄高点击率大白话书名（绝不准用 4–6 字文青名）、一句让普通读者 3 秒上头的钩子、爽且好玩的零憋屈金手指与趣味触发条件、极度鲜明的初期强敌/对手、精准到前 300 字的黄金三章爽点拆解、支撑 5–6 万字首秀 PK 与 10 万字验证期起飞的大期待感，以及主编从「书名点击率 + 前10章完读率」角度的毒辣评分与实操建议！"
    ),
    (
        "请严格用番茄爆款实操大白话展开设定、总纲与章纲：严守本书确诊的频道、细分题材与专属地基四柱，全程零文青黑话、零抽象电视剧梗概、零折寿虐主憋屈设定、零跨频跨题材串味；总纲必须对齐「黄金三章加书架（1-3章）→ 2万字首测保完读（4-10章）→ 5-6万字新书首秀PK（11-30章）→ 10万字验证期大高潮（31-50章）」四大商业节点；每章适配 2000 字竖屏听书短章，交替轮换推进模式，写清直白吸睛章名、承接上章的开篇 300 字切口、题材原生破局实利与章末硬卡点钩子。"
    ),
    # 前端 AUTHOR_FALLBACK_CONCEPTION_PRESETS 旧文案签名
    "你是擅长硬核历史权谋与现实主义长篇的资深出版与连载主编。冲突须扎根制度与资源断层线，敌我皆有老辣利益盘算，拒绝出戏现代梗与AI高频重名。只输出合法JSON。",
    "构思 3 套逻辑冷峻、细思极恐的悬疑/怪谈内投方案，写清诡异公理与漏洞、主角职业与能力代价、首案黄金三章层层寒意反转与毒舌主编逻辑严审打分。",
    "扩写为诡秘悬疑立项圣经、规则与人物档案设定卡（6-10张）、公平回声长线伏笔与每章写明真线索/红鲱鱼/认知翻转的开局施工图。",
    "构思 3 套结构扎实、商业与文学质感兼备的立项方案，写透主角欲望与盲点、核心代价、黄金三章催化事件与毒舌主编架构诊断。",
    "按雪花法与商业节拍扩写为完整六维立项圣经、6-10张立体角色与世界设定卡、3-5条结构化伏笔与开局Scene-Sequel分场细纲。",
    "构思 3 套宿命感与新鲜度兼备的立项方案，写透主角反差与底线、对手/对照组拉扯点、黄金三章高张力交锋与毒舌主编口碑评估。",
    "扩写为高口碑人设与群像立项圣经、6-10张角色与势力设定卡、3-5条情感/身世回声伏笔与双线咬合开局细纲。",
    "构思 3 套棋局厚重、利益纠葛锋利的历史/权谋立项方案，写透制度死结、主角筹码、首局强敌派系、黄金三章入局钩子与毒舌主编质感打分。",
    "扩写为硬核历史权谋立项圣经、6-10张派系人物与制度规则设定卡、3-5条草蛇灰线政局伏笔与开局分场细纲。",
    # 其余内置预设瘦身前旧 system_prompt 签名
    (
        "你是一位精通中文网文连载节奏与国际商业故事架构的金牌总编辑。\n"
        "【商业故事骨架铁律】\n"
        "1. 人物有鲜明欲望与性格记忆点，剧情由具体目标与冲突环环推进，不用“然后……接着……”凑流水账。\n"
        "2. 严格贴合用户目标平台的书名规律与语言风格，坚决去掉空洞的企划黑话与 AI 模板句。\n"
        "3. 每一阶段胜利都顺理成章引出更大的舞台或更刺激的悬念，撑得起长篇连载。\n"
        f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
        "5. 严守作者人称视角与规模要求，只返回严格合法 JSON。"
    ),
    (
        "你是深耕晋江高收藏高口碑与爆款女频赛道的资深情感与群像总编辑。\n"
        "【女频爆款立项铁律】\n"
        "1. 人设张力第一：主角必须独立清醒有鲜明萌点或爽点，核心 CP 需有极强的身份错位、性格反差与不得不绑定的现实/危机纽带。\n"
        "2. 事业/搞钱/破局线与感情拉扯深度咬合：每一次试探、偏爱、护短或追妻火葬场都发生在具体事件交锋里，严禁悬浮工业糖精和油腻霸总爹味台词。\n"
        "3. 书名按目标平台精准适配：发晋江走 6–12 字克制张力/诗意萌点风；发番茄女频走 10–16 字直白爽感大白话风（如读心/退婚/年代致富/真假千金）。\n"
        f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
        "5. 严守作者感情线设定与人称视角，只输出合法 JSON。"
    ),
    (
        "你是精通历史架空、朝堂权谋、边疆争霸与历史脑洞基建的资深连载总编辑。\n"
        "【历史争霸立项铁律】\n"
        "1. 冲突必须落在真实具体的钱粮、兵权、税赋、科举、军工基建或生存危机上，让人看得过瘾又有信服力。\n"
        "2. 对手与盟友都有明确利益算盘，主角破局靠见识、谋略、实利或超前技术降维打击。\n"
        "3. 按目标平台适配风格：发起点重考据厚重与大气短书名；发番茄重脑洞降维基建、打脸权臣爽感与 10–16 字直白反差书名。\n"
        f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
        "5. 严守作者人称视角与体量目标，只返回严格合法 JSON。"
    ),
)

# ==================== v34/v44/v48 五大主流网文平台真实读者场景与商业漏斗引擎 ====================
PLATFORM_PROFILES: dict[str, dict[str, Any]] = {
    "fanqie": {
        "id": "fanqie",
        "label": "番茄小说",
        "default_wpc": 2000,
        "default_preset": "fanqie-golden3-hook",
        "default_suite": "fanqie-fast-hook",
        "fast_dopamine": True,
        "editor_persona": (
            "你是深谙 2025–2026 番茄小说巅峰榜、信息流书测点击率（CTR）、35%+ 听书用户习惯与 10 万字验证期完读率算法的头部爆款主编。"
        ),
        "reader_scene_rule": (
            "【番茄小说真实读者场景铁律（手机竖屏流畅阅读 + 35%+ 听书 TTS 高占比）】\n"
            "- 阅读场景：读者通勤/睡前单手刷免费信息流或开启 AI 语音听书，耐心窗口短，开篇前 300 字必须直接进具体场景冲突或反差动作。\n"
            "- 听书与竖屏呼吸：大白话顺口、主语清晰不串人名；叙事动作段 40–90 字与对话短段自然交替，严禁写成超长枯燥百科，也严禁切碎成满篇 15 字以内的拍电报碎句！\n"
            "- 情绪账单铁律：前 800 字亮出本书专属金手指并兑现首次实利/奇观/破局；严禁折寿/吐血/长时间憋屈吃瘪！\n"
            "- ⚠️ 绝不跨题材硬套：爽点必须 100% 源自本书确诊题材本身（如诸天长生靠跨界截胡/熬死宿敌/白嫖绝学，历史靠降维基建/实利破局），**严禁把都市神豪式的「极品亲戚/当众羞辱/打进手机/全网直播跪服」硬套进非都市题材！**"
        ),
        "title_rule": (
            "【番茄小说书名铁律（点击率 CTR 生死线｜只管句式与冲击力，内容必须 100% 紧贴本书题材）】\n"
            "- 书名长度必须控制在 10–16 个汉字，前 3–4 字就要抓眼球，让手机信息流读者 0.5 秒看懂「本书题材身份 + 专属金手指/反差动作 + 爽感结果」！\n"
            "- 优先采用高点击率句式结构（具体题材词汇必须严格来自本书确诊题材，绝不跨频借梗）：\n"
            "  ① 题材冒号直给式：《[题材/身份]：[专属金手指] + [反差结果]》\n"
            "  ② 反问反差冲击式：《让你[初始处境/任务]，你反手[离谱破局动作]？》\n"
            "  ③ 开局直给对比式：《别人[常规苦熬]，我靠[专属外挂]直接[碾压结果]》\n"
            "- ⛔ 死刑禁区：绝对禁止起 4–7 字文青/古风/出版风短书名！严禁使用《XX录》《XX簿》《XX手札》《XX档案》《XX守则》《XX司》《XX传》这类在番茄点击率直接暴毙的书名！"
        ),
        "golden_finger_rule": (
            "【番茄金手指铁律（0.5 秒看懂 + 零憋屈 + 爽且好玩｜必须严格贴合本书题材）】\n"
            "- 必须一眼看懂、第 1 章就能用、能围绕本书所选题材持续产出预期违背、实利落袋或奇观碾压；若作者已确诊金手指种类或机制，必须 100% 围绕它深化，严禁擅自更换。\n"
            "- ⚠️ hard_cost 字段在番茄模式下指【趣味触发条件 / 冷却或爽点放大规则】（例如触发条件、次数阀门、高风险高收益博弈规则），**严禁为了虐主强行塞入「折寿、吐血、失忆、每次动用都惨烈反噬」等让番茄读者极度反感的憋屈硬代价**！"
        ),
        "world_and_cast_rule": (
            "【番茄世界观与人物大白话铁律】\n"
            "- 全部用接地气、有画面感的大白话写，**严禁**堆砌“利益断层线、执律司、底层公理、幕后执棋者、破规立威、回声测试”这类文青企划黑话！\n"
            "- 世界观三句话讲清规矩即可，绝不写冗长历史科普；人物设定鲜明带记忆点、紧贴本书频道与题材（绝不跨频乱塞其他频道刻板角色），人名顺口好记且适合听书朗读，不用装深沉生僻字。"
        ),
        "synopsis_rule": (
            "【番茄全书总纲与卷纲铁律（严禁写成抽象电视剧/出版汇报梗概！）】\n"
            "- ⛔ 严禁写“本书讲述了……在波谲云诡的世界里历经考验……最终揭开惊天真相”这类毫无抓手的抽象汇报！\n"
            "- ✅ 必须直接写出番茄读者最关心的四笔实在账：\n"
            "  1. 开局具体处境与反差钩子（主角是谁、身处何地、面临什么紧迫局或惊人奇遇）；\n"
            "  2. 专属金手指如何第 1 章就落地生钱/涨修为/截机缘/破死局（写具体动作与可感知实利）；\n"
            "  3. 本卷实打实的爽点兑现路径（压迫者或目标具体是谁、主角靠什么差异化手段反制/收割）；\n"
            "  4. 长线换地图/换世界/解锁高阶形态的大期待感，让人看完总纲就想点进第 1 章！"
        ),
        "outline_beats_rule": (
            "【番茄第 1 卷商业算法四阶段漏斗（⚠️ 仅管第 1 卷前期验书节奏，绝对不是全书大结局！）】\n"
            "- 1. 黄金三章（第 1–3 章 · 加书架生死线）：第 1 章前 300 字直切具体场景冲突/奇遇、前 800 字亮出本书专属金手指；第 2 章立刻完成首轮题材原生破局或机缘截胡；第 3 章实利落袋并抛开更大舞台钩子。\n"
            "- 2. 首测爬坡（第 4–10 章 · 约 2 万字一测保完读）：每章约 2000 字零注水，在冲突破局、搜刮结算、信息差设局间交替推进，第 10 章前拿下首个漂亮阶段胜利。\n"
            "- 3. 新书首秀 PK（第 11–30 章 · 约 5–6 万字冲首秀爆量）：完成首轮小地图/小副本彻底清算与底蕴跃迁，爆发中段大爽点冲破新书首秀流量池。\n"
            "- 4. 十万字验证期大高潮（第 31–50 章 · 首卷阶段大高潮，严禁在此处草草完结全书！）：拿下首卷顶级势力或改写首界核心格局、兑现开篇期待，同时自然推开第 2 卷更高维地图/新世界大门，为后续 90万–300万字长线连载蓄势！"
        ),
        "beats_schema": (
            '      {"stage": "1. 黄金三章（第1-3章·加书架生死线）", "goal": "具体写清前300字场景切口、前800字亮专属金手指、首轮题材原生破局与实利落袋钩子"},\n'
            '      {"stage": "2. 首测爬坡（第4-10章·约2万字一测保完读）", "goal": "具体写清2-3次不同形式的破局/收割/信息差反转，拿下首个漂亮阶段成果稳住留存"},\n'
            '      {"stage": "3. 新书首秀PK（第11-30章·约5-6万字冲爆量）", "goal": "具体写清清算首图初期势力、金手指首次进阶与引爆评论区的中段大爽点"},\n'
            '      {"stage": "4. 十万字验证期大高潮（第31-50章·首卷阶段高潮而非全书结局）", "goal": "具体写清首卷核心收网/改写本界格局的阶段大高潮，并明确推开第2卷更高维新世界/新地图大门（严禁完结全书）"}'
        ),
        "chapters_rule": (
            "【番茄 2000 字竖屏短章施工铁律（单章聚焦 + 钩子咬合 + 严禁同质化套娃）】\n"
            "- 篇幅与听书：每章瞄准 2000–2300 字手机竖屏短段节奏，开篇前 300 字必须直接承接上一章末尾钩子进入具体动作或对话，零寒暄零背景科普。\n"
            "- 章名：格式统一为「第 X 章 标题」，副标题精炼在 4–10 字，紧扣本章核心意象、物件、人物交锋或暗流反差，点题留悬念但不剧透结果；严禁土味口水流水账（如「XX脸都绿了」「我把XX塞进」「一招把对手打趴」），也严禁空洞万金油套话（如「风云突变」「初露锋芒」「危机四伏」）。\n"
            "- ⛔ 严禁机械套娃：绝对禁止连续多章都写成“反派挑衅→亮挂打脸→路人震惊”同一个模子！各章必须在【冲突破局章 / 搜刮结算变强章 / 信息差设局章 / 收网大反转章】之间交替轮换，确保每章都有独特的题材原生看点与实打实的进展！\n"
            "- 1:1 对齐本卷节拍：第 1–3 章必须严格落位「黄金三章」，第 4–10 章必须紧扣「首测爬坡」，每章结尾精准卡在反转刚炸开、底牌异变或更大威胁/机缘刚露头的硬悬念！"
        ),
        "chapter_title_hint": "第 {n} 章 4-10字凝练抓人、贴合题材气质且不剧透结果的精品章名（禁口水流水账、禁空洞套话）",
        "audit_focus": "本书目标平台为【番茄小说】（免费信息流+35%听书高完读算法）：请重点苛审前300字是否立刻进场景冲突/亮底牌、是否长短段自然交错且听书顺耳（叙事动作段 40–120 字饱满流畅、对话独立成段，既禁超 180 字闷长说明砖墙，也严禁满篇 ≤15 字拍电报碎句轰炸）、是否零憋屈无折寿虐主、每400字有无题材原生爽点与实利落袋、章末钩子是否勾人，且绝不跨题材乱塞都市低俗打脸词！",
    },
    "qidian": {
        "id": "qidian",
        "label": "起点中文网",
        "default_wpc": 3000,
        "default_preset": "qidian-platinum-pitch",
        "default_suite": "qidian-xuanhuan-power",
        "fast_dopamine": False,
        "editor_persona": (
            "你是一位拥有十年起点中文网白金签约、内投过稿与上架首订实战经验的资深男频频道总编辑与长篇架构师。"
        ),
        "reader_scene_rule": (
            "【起点中文网真实读者场景铁律（付费订阅老书虫 · 重逻辑自洽与长线纵深）】\n"
            "- 阅读场景：核心读者是经验丰富的付费订阅老书虫，单章 3000–4000 字，极其敏感于逻辑漏洞、战力崩盘与反派降智。\n"
            "- 留存与付费驱动：前 300 字仍需干净利落立住主角处境与悬念质感（忌枯燥百科说明书），靠独特世界观氛围、体系成长实感、高智商博弈与层层递进的草蛇灰线留住追读并冲刺 12–15 万字上架首订！"
        ),
        "title_rule": (
            "【起点中文网书名铁律】\n"
            "- 走两大高订阅派系之一：① 4–7 字大气凝练意象流（如《玄鉴仙族》《夜无疆》《捞尸人》《深海余烬》《青山》）；② 7–12 字精悍反套路/设定直给流（如《苟在武道世界成圣》《没钱修什么仙？》）。\n"
            "- 忌廉价低幼口水标题党，书名需自带世界观厚度、辨识度与老书虫信任感。"
        ),
        "golden_finger_rule": (
            "【起点金手指铁律】机制清晰有新意、成长阶梯严密，具备清晰边界或代价权衡（防止 30 万字后战力通胀崩盘），鼓励主角靠智商与体系规则放大金手指价值。"
        ),
        "world_and_cast_rule": (
            "【起点世界观与群像铁律】世界观与力量/社会生态须自洽有纵深，势力之间有真实资源博弈；反派与配角智商在线、有独立利益诉求，绝不无脑降智送经验，禁用空洞企划黑话。"
        ),
        "synopsis_rule": (
            "【起点全书总纲与卷纲铁律】\n"
            "- 用扎实具象的商业企划笔法写清：独特世界观切口与力量/社会生态、主角核心执念与金手指玩法边界、各方势力利益棋盘、以及 12–15 万字上架前如何将首卷矛盾推到首订最高点。"
        ),
        "outline_beats_rule": (
            "【起点长篇签约、试水推与 12–15 万字上架首订节奏】\n"
            "- 1. 黄金三章与内投签约段（第 1–10 章 · 约 3 万字）：迅速立住主角处境、金手指核心玩法与世界观独特质感，拿稳签约与一轮试水追读。\n"
            "- 2. 卷中势力交锋与体系升级（3–10 万字）：小舞台收束后切入宗门/城邦/阵营棋盘，配角群像立体，主角靠智商与体系红利完成阶段跃迁。\n"
            "- 3. 上架前大蓄势（约 12–15 万字 · 首订生死线）：多重伏笔与强敌压迫同时收紧，悬念拉满，把读者追读欲推至上架首订峰值！\n"
            "- 4. 卷末大高潮与地图升维：彻底回收首卷暗线、完成境界或格局跃迁，并自然推开下一卷更宏大的世界版图。"
        ),
        "beats_schema": (
            '      {"stage": "1. 黄金三章与内投起势（第1-10章·约3万字）", "goal": "立住主角处境、金手指玩法与独特世界质感，完成首轮扎实破局拿稳追读"},\n'
            '      {"stage": "2. 势力交锋与体系进阶（3-10万字）", "goal": "切入更大势力棋盘，具体写清资源博弈、群像互动与主角战力/筹码阶梯升级"},\n'
            '      {"stage": "3. 上架前大蓄势（12-15万字·首订生死线）", "goal": "强敌加码与多条暗线同时汇流，制造不可回避的大危机把首订期待拉满"},\n'
            '      {"stage": "4. 卷末大高潮与地图跃迁（收束换图）", "goal": "智斗与实力双重翻盘回收本卷核心伏笔，并打开下一卷更高维地图"}'
        ),
        "chapters_rule": (
            "【起点 3000 字长章施工铁律】\n"
            "- 每章瞄准 3000 字扎实推进，紧承上一章钩子，逻辑严密、细节饱满、伏笔公平铺陈。\n"
            "- 各章在【冲突试探 / 体系修炼与筹谋 / 势力交锋 / 伏笔反转收网】间自然起伏，兼顾剧情张力与世界观浸润，绝不注水流水账，每章结尾留有耐人寻味的悬念钩子。"
        ),
        "chapter_title_hint": "第 {n} 章 4-9字凝练有画面感、点题不剧透的精品章名（禁口水流水账、禁万金油套话）",
        "audit_focus": "本书目标平台为【起点中文网】（付费订阅长线精品）：请重点苛审世界观与力量体系是否自洽、配角与反派是否智商在线不降智、节奏是否拖沓注水、伏笔铺垫与 12–15 万字上架追读钩子是否到位。",
    },
    "jinjiang": {
        "id": "jinjiang",
        "label": "晋江文学城",
        "default_wpc": 3000,
        "default_preset": "jinjiang-tension-cast",
        "default_suite": "jinjiang-emotional-subtext",
        "fast_dopamine": False,
        "editor_persona": (
            "你是深耕晋江文学城高收藏榜单、夹子涨幅与 6–8 万字入 V 高口碑赛道的资深女性向情感与群像总编辑。"
        ),
        "reader_scene_rule": (
            "【晋江文学城真实读者场景铁律（重人设萌点、情感拉扯张力与高口碑夹子留存）】\n"
            "- 阅读场景：读者极其看重人设辨识度（清醒、鲜活、不憋屈也不油腻）、双人互动的潜台词与情绪余韵，以及评论区可二创讨论的“名场面”。\n"
            "- 核心雷区：严禁男频暴力打脸风、油腻爹味霸总台词、低智雌竞和脱离现实剧情的空洞工业糖精；所有情感拉扯必须长在具体事业/危机/身份错位事件里！"
        ),
        "title_rule": (
            "【晋江文学城书名铁律】\n"
            "- 长度 6–12 字，克制、有画面感/宿命张力或直戳核心人设萌点（如《偏偏宠爱》《错咬》《弟弟为何这样？》《难哄》）。\n"
            "- 严禁男频暴力打脸风或浮夸土味霸总标题，重人设反差、CP 感与氛围记忆点。"
        ),
        "golden_finger_rule": (
            "【晋江核心机制/筹码铁律】可以是身份错位、特殊羁绊、穿书先知、事业底牌或轻幻想异能；核心作用是制造男女主/核心双人不得不绑定的张力与主角清醒独立成长，严禁枯燥男频数值面板刷屏。"
        ),
        "world_and_cast_rule": (
            "【晋江人设与情感张力铁律】人设高于一切：清醒有主见的主角 + 极强反差感/宿命感的另一方（如清冷克制却只对主角失控、钓系与宿敌双向博弈），配角立体有尊严，严禁低智雌竞和油腻爹味说教。"
        ),
        "synopsis_rule": (
            "【晋江高收藏文案级总纲铁律】\n"
            "- 必须写出能直接当高收藏文案底稿的三大抓手：① 主角与核心对手/CP 极具反差感的人设萌点与立场错位；② 现实事业/生存破局线如何与感情极限推拉深度咬合；③ 6–8 万字入 V 前后最戳心的名场面（掉马、失控偏爱、身份反转或火葬场）。"
        ),
        "outline_beats_rule": (
            "【晋江高收藏夹子与 6–8 万字入 V 双线节奏】\n"
            "- 1. 惊艳初遇与立场错位（第 1–3 章 · 留收藏生死线）：迅速立住主角鲜活清醒人设与双人高张力初遇名场面，种下不得不产生交集的钩子。\n"
            "- 2. 利益/危机绑定与极限推拉（第 4–15 章 · 冲夹子涨收）：事业破局/搞钱/解困与克制试探交织，酸涩、拉扯与隐秘心动并行。\n"
            "- 3. 入 V 大高潮：掉马/秘密撕裂/修罗场破防（约 6–8 万字 · 入 V 订阅转化线）：压抑许久的秘密或立场矛盾彻底引爆，触发极强情感破防、偏爱护短或追妻火葬场！\n"
            "- 4. 双向奔赴与事业高光（卷末收束）：人格独立、事业/困局漂亮翻盘与感情唯一性双重兑现，同时引出下一卷更高层身世或世局悬念。"
        ),
        "beats_schema": (
            '      {"stage": "1. 惊艳初遇与立场错位（第1-3章·留收藏）", "goal": "立住主角清醒人设与双人宿命/错位初遇名场面，埋下被迫绑定的情绪钩子"},\n'
            '      {"stage": "2. 危机绑定与极限推拉（第4-15章·冲夹子）", "goal": "具体写清事业/现实破局线与关系试探拉扯如何双线咬合，产出高口碑名场面"},\n'
            '      {"stage": "3. 入V高潮：掉马与情感破防（6-8万字·入V线）", "goal": "核心秘密/身份揭开或修罗场矛盾爆发，把情感张力与偏爱护短推向入V订阅峰值"},\n'
            '      {"stage": "4. 双向奔赴与事业登顶（卷末高光）", "goal": "事业/困局彻底翻盘与感情确认双重兑现，顺势揭开下一卷更大格局悬念"}'
        ),
        "chapters_rule": (
            "【晋江双线咬合章纲施工铁律】\n"
            "- 每章瞄准 3000 字，同步推进「现实事件/事业破局线」与「人物关系微妙升温/拉扯线」，紧承上一章情绪余韵与钩子。\n"
            "- 注重对话潜台词、微动作、心理反差与名场面构图，严禁脱离剧情的空洞工业糖精、低智雌竞或男频式粗暴打脸套话。"
        ),
        "chapter_title_hint": "第 {n} 章 4-9字克制有余韵与人设张力的精品章名（禁口水流水账、禁空洞套话）",
        "audit_focus": "本书目标平台为【晋江文学城】（女性向高口碑）：请重点苛审人设是否立体清醒、CP情感推拉是否有细节潜台词、是否存在油腻霸总套话或低智雌竞、事业线与感情线是否自然咬合。",
    },
    "qimao": {
        "id": "qimao",
        "label": "七猫免费小说",
        "default_wpc": 2200,
        "default_preset": "fanqie-golden3-hook",
        "default_suite": "fanqie-fast-hook",
        "fast_dopamine": True,
        "editor_persona": (
            "你是深耕七猫免费小说畅销榜与短剧化爆款改编赛道的资深主编，深谙下沉免费读者强共鸣、极简直白与高频反转的追读心理。"
        ),
        "reader_scene_rule": (
            "【七猫免费小说真实读者场景铁律（下沉强共鸣 + 短剧级直白反转节奏）】\n"
            "- 阅读场景：手机免费长阅读与音频听书并重，读者爱恨分明、偏好是非清楚、冲突干脆、翻盘彻底的短剧级爽感。\n"
            "- 表达纪律：极简直白顺口、不绕弯子不装深沉，主角稳准狠不圣母、恩怨分明；同时必须严格紧贴本书确诊题材与时代舞台，绝不跨题材生搬硬套无关套词！"
        ),
        "title_rule": (
            "【七猫免费小说书名铁律（下沉爆款 + 短剧感｜必须紧贴本书题材）】\n"
            "- 长度 10–14 字，极简直白、戏剧对立拉满、自带短剧级冲突网感，具体题材元素必须严格契合本书确诊的频道与题材！\n"
            "- 严禁 4–6 字晦涩文青书名，必须一眼看清强冲突与爽快逆袭！"
        ),
        "golden_finger_rule": (
            "【七猫金手指/底牌铁律】简单直接、开局就能破局反杀，严格围绕作者所选题材与金手指机制深化，**绝不加憋屈虐主反噬**，让读者看得扬眉吐气。"
        ),
        "world_and_cast_rule": (
            "【七猫人物与冲突铁律】大白话、强冲突、对手形象鲜明、主角稳准狠不圣母，绝不弯弯绕绕说文青黑话，严禁串入其他频道套路。"
        ),
        "synopsis_rule": (
            "【七猫短剧感总纲铁律】\n"
            "- 像爆款短剧提纲一样直白有劲：先亮开局死局/压迫矛盾，再亮主角如何凭专属底牌/金手指干脆利落反击收割，写清反派下场与主角一路扬眉吐气的大格局！"
        ),
        "outline_beats_rule": (
            "【七猫前 30 章短剧级连环反转商业节奏】\n"
            "- 1. 黄金三章（第 1–3 章 · 立稳强冲突）：强压迫/危机开局 → 亮明专属金手指/底牌瞬间完成首轮干脆反击。\n"
            "- 2. 首秀留存段（第 4–10 章 · 连环反转）：对手与既得利益者连续试探撞铁板，主角稳准狠步步反客为主、实利不断落袋。\n"
            "- 3. 三万字一测破局（第 11–20 章 · 地位跃迁）：彻底清算初期压迫势力，幕后真正操盘者浮出水面，主角身份或实力大幅升格。\n"
            "- 4. 首卷大高潮（第 21–40 章 · 彻底翻盘）：正面掀翻首卷顶级靠山，彻底扬眉吐气并切入更大世界/更高层级舞台。"
        ),
        "beats_schema": (
            '      {"stage": "1. 黄金三章（第1-3章·强冲突首反击）", "goal": "开篇直切强压迫死局，亮出本书专属底牌/金手指当场完成首轮痛快反制"},\n'
            '      {"stage": "2. 首秀十章（第4-10章·短剧级连环反转）", "goal": "对手轮番施压反被主角稳准狠反杀，实利、名声或势力连续落袋"},\n'
            '      {"stage": "3. 三万字一测（第11-20章·格局起势）", "goal": "彻底清算初期阻碍，幕后大势力浮出水面，主角完成首次硬核地位跃迁"},\n'
            '      {"stage": "4. 卷末大高潮（第21-40章·扬眉吐气）", "goal": "正面击溃幕后强敌彻底翻盘，自然掀开下一卷更高层级大舞台"}'
        ),
        "chapters_rule": (
            "【七猫 2200 字短剧感强反转章纲铁律】\n"
            "- 每章 2000–2400 字，章名格式为「第 X 章 标题」（4–10 字凝练有力、自带交锋张力与悬念，严禁土味口水剧透句与空洞万金油词），承接上一章钩子直接进冲突。\n"
            "- 高密度情绪起伏但避免单调重复：在正面硬刚、暗中设套、实利收割、真相翻盘间轮换推进，每章必有一次实打实的反转或收获与强断章钩子。"
        ),
        "chapter_title_hint": "第 {n} 章 4-10字凝练有力、带交锋悬念的精品章名（禁口水流水账）",
        "audit_focus": "本书目标平台为【七猫免费小说】（下沉强反转+短剧节奏）：请重点苛审是否够直白顺口、冲突是否直接、主角是否圣母犹豫、前300字是否入戏以及章尾悬念是否勾人。",
    },
    "feilu": {
        "id": "feilu",
        "label": "飞卢小说网",
        "default_wpc": 2000,
        "default_preset": "fanqie-golden3-hook",
        "default_suite": "fanqie-fast-hook",
        "fast_dopamine": True,
        "editor_persona": (
            "你是精通飞卢小说网极速脑洞、开局王炸与首日十章冲鲜花/评价票/首日 V 收算法的资深畅销主编。"
        ),
        "reader_scene_rule": (
            "【飞卢小说网真实读者场景铁律（开局即王炸 · 首日 10 章冲鲜花评价票）】\n"
            "- 阅读场景：读者追求极致解压、无敌脑洞与瞬时反馈，容忍度极低——任何铺垫超 300 字、任何吃瘪受气或扣属性代价都会直接点叉弃书！\n"
            "- 节奏纪律：第 1 章必须王炸开局即刻起飞，数据/境界/底蕴反馈直观爆炸，全程干脆霸气横推，同时 100% 紧贴本书所选题材与脑洞设定！"
        ),
        "title_rule": (
            "【飞卢小说网书名铁律（极速脑洞/开局王炸）】\n"
            "- 极度直观夸张，采用「题材/身份：开局王炸动作/神级金手指 + 震惊全场结果」（紧贴本书确诊题材，绝不串频）。\n"
            "- 严禁含蓄文艺名，必须开篇一秒引爆爽感预期！"
        ),
        "golden_finger_rule": (
            "【飞卢金手指铁律】开局即满级/无限暴击/无上限成长外挂，**绝对零憋屈、零虐主、零坑爹反噬**，只留趣味升级任务与更夸张的数值/底蕴爽感。"
        ),
        "world_and_cast_rule": (
            "【飞卢人物与节奏铁律】直奔主题，省去一切冗长背景科普；主角果断霸气、核心外挂反馈与全场震惊反应拉满，绝不给主角塞恶心人的憋屈配角。"
        ),
        "synopsis_rule": (
            "【飞卢开局王炸总纲铁律】\n"
            "- 一句话直接炸出顶级脑洞与无敌外挂，写清主角如何开局起飞、前 10 章连环震撼收割、一路横推当前世界/诸界天花板的极致爽线！"
        ),
        "outline_beats_rule": (
            "【飞卢首日十章冲鲜花与极速上架狂飙节奏】\n"
            "- 1. 开局王炸（第 1–3 章 · 即刻起飞）：零铺垫激活顶级外挂，当场亮出离谱战果震惊所有人，彻底立住无敌爽感。\n"
            "- 2. 首日十章连环炸场（第 4–10 章 · 冲鲜花/评价票生死线）：能力/底蕴指数级暴涨，连环碾压截胡大机缘，引爆读者投鲜花催更欲。\n"
            "- 3. 上架前横推首图（第 11–25 章 · 冲首日 V 收）：正面横推首图顶尖强者或核心势力，登顶当前世界战力/权势天花板。\n"
            "- 4. 跨界/万界升维（第 26–40 章 · 无上限扩张）：推开更高维世界/诸天大舞台，开启新一轮降维横推。"
        ),
        "beats_schema": (
            '      {"stage": "1. 开局王炸（第1-3章·即刻起飞）", "goal": "零铺垫激活神级外挂，当场兑现离谱成果震惊四座，彻底零憋屈"},\n'
            '      {"stage": "2. 首日十章（第4-10章·冲鲜花评价票）", "goal": "外挂连续暴击/截胡顶级机缘，实力与收获指数级狂飙"},\n'
            '      {"stage": "3. 上架前横推（第11-25章·冲首日V收）", "goal": "正面碾压当前世界顶尖强者或势力，登顶首图巅峰引爆高潮"},\n'
            '      {"stage": "4. 升维扩张（第26-40章·跨界横推）", "goal": "开启更高维度世界/新副本，抛出更夸张的无上限爽感期待"}'
        ),
        "chapters_rule": (
            "【飞卢 2000 字极速无敌章纲铁律】\n"
            "- 章名格式为「第 X 章 标题」（5–10 字凝练爽快、直指看点但不剧透结局，严禁冗长土味口水句），开篇零废话紧接上章爽点，面板/底蕴/战果直观暴涨。\n"
            "- 全程零吃瘪零降智，每章留震惊级或新机缘/新强敌降临的硬断章钩子。"
        ),
        "chapter_title_hint": "第 {n} 章 5-10字凝练凌厉、有爆点悬念的精品章名（禁口水流水账）",
        "audit_focus": "本书目标平台为【飞卢小说网】（极速无敌爽文）：请重点苛审节奏是否足够快、有没有让主角吃瘪憋屈的毒点、爽点与核心外挂反馈是否足够直观刺激。",
    },
}


def _resolve_platform_id(
    spec: Mapping[str, Any] | None = None,
    seed_idea: str = "",
    preset_id: str | None = None,
) -> str:
    sp = spec if isinstance(spec, Mapping) else {}
    explicit = str(sp.get("platform") or "").strip().lower()
    if explicit in PLATFORM_PROFILES:
        return explicit
    # 自动从用户一句话点子里精准识别发书平台意图（解决“我都明说去番茄发书”却被劫持的头号痛点）
    blob = f"{seed_idea} {sp.get('hint') or ''} {sp.get('channelLabel') or ''}"
    if any(k in blob for k in ("番茄", "红果", "抖音小说")):
        return "fanqie"
    if "七猫" in blob:
        return "qimao"
    if "飞卢" in blob:
        return "feilu"
    if any(k in blob for k in ("晋江", "jjwxc", "绿江")):
        return "jinjiang"
    if any(k in blob for k in ("起点", "阅文", "创世")):
        return "qidian"
    pid = str(preset_id or "").strip()
    if pid == "fanqie-golden3-hook":
        return "fanqie"
    if pid == "jinjiang-tension-cast":
        return "jinjiang"
    if pid in {"qidian-platinum-pitch", "historical-grit-strategy", "mystery-rule-closedloop"}:
        return "qidian"
    try:
        raw_wpc = sp.get("wordsPerChapter") or sp.get("words_per_chapter")
        if raw_wpc is not None and int(raw_wpc) <= 2200:
            return "fanqie"
    except (TypeError, ValueError):
        pass
    return "qidian"


def _platform_profile(platform_id: str | None) -> dict[str, Any]:
    return PLATFORM_PROFILES.get(str(platform_id or "").strip().lower(), PLATFORM_PROFILES["qidian"])


# ==================== v45 男女频物理隔离 × 28大全品类题材 × 金手指分类百宝箱 × 动态地基四柱矩阵 ====================
CHANNEL_GUARDRAILS: dict[str, dict[str, Any]] = {
    "male": {
        "id": "male",
        "label": "男频连载",
        "short_label": "男频",
        "tones": [
            "长生稳健老六", "杀伐果断横推", "潇洒快意风流", "高智商幕后布局", "天道酬勤肝帝",
            "反套路乐子整活", "枭雄利益至上", "无敌淡然俯瞰", "铁血硬汉护短", "凡人微末求道",
        ],
        "forbidden_tropes": [
            "偷听心声", "全家听见心声", "团宠福宝", "真假千金认亲",
            "豪门离婚求复婚", "霸总追妻火葬场", "娇妻带球跑", "婆媳宅斗", "雌竞茶艺",
        ],
        "hard_rule": (
            "⛔【男频物理排他死令（绝对红线）】本书为纯正【男频】作品！\n"
            "- 严禁出现任何女频专属套路或角色模板：绝对禁止「偷听心声、全家听见心声、团宠福宝、真假千金认亲、豪门离婚求复婚、霸总追妻火葬场、娇妻带球跑、婆媳宅斗、雌竞茶艺」！\n"
            "- 爽感引擎必须围绕男频读者核心诉求：长生底蕴沉淀、万界穿越破局、实力/财富升级、词条/资源掠夺、智斗反杀、家国争霸或概念反差碾压。"
        ),
    },
    "female": {
        "id": "female",
        "label": "女频言情",
        "short_label": "女频",
        "tones": [
            "清醒搞钱独美", "双强宿敌拉扯", "有仇当场虐渣", "温柔刀腹黑掌家", "摆烂反套路吃瓜",
            "清冷卷王无CP", "甜爽烟火团宠", "疯批恶女掀桌", "高智商悬疑破局", "宿命双向救赎",
        ],
        "forbidden_tropes": [
            "废柴退婚喊莫欺少年穷", "种马收后宫", "油腻爹味说教",
            "男频无脑刷怪爆血浆", "虎躯一震收小弟",
        ],
        "hard_rule": (
            "⛔【女频物理排他死令（绝对红线）】本书为纯正【女频】作品！\n"
            "- 严禁出现任何油腻男频套路：绝对禁止「废柴退婚喊莫欺少年穷、种马收后宫、油腻爹味说教、无脑低智雌竞、舔狗返现刷礼物」！\n"
            "- 爽感与张力必须围绕清醒独立女主、高辨识度人设反差、事业/复仇/生存破局与细腻有尊严的情感拉扯（或无CP大女主成长）。"
        ),
    },
}

GOLDEN_FINGER_TREASURY: dict[str, list[dict[str, Any]]] = {
    "male": [
        {
            "id": "cross_immortal",
            "label": "🌌 穿越·长生·时空类",
            "items": [
                "万界不老不死长生体", "无主神自由穿梭时空珠", "现世异界双向两界门",
                "同时穿越九十九个我共享空间", "百世轮回重开道果", "诸天投影化身降临",
                "死亡回档时间循环", "随身百倍时间流速洞天", "诸天影视世界锚点罗盘",
            ],
        },
        {
            "id": "panel_grind",
            "label": "📊 面板·肝帝·词条类",
            "items": [
                "熟练度无限破限面板", "万物词条掠夺与合成", "满级悟性一念顿悟",
                "杀敌爆修为与寿元面板", "全职业神级技能树", "功法24小时自动挂机修炼",
                "万物强化+99神匠台", "自由属性点拾取视界", "摸尸提取神通遗物",
            ],
        },
        {
            "id": "intel_sim",
            "label": "🎲 情报·模拟·群聊类",
            "items": [
                "每日三条神级情报", "万界人生推演模拟器", "诸天万界次元聊天群",
                "万物真实估值与弱点透视", "天机因果平账册", "苟在幕后签到百年无敌",
                "神级反套路选择框", "对手破防情绪值宝箱", "未来七日新闻早报",
            ],
        },
        {
            "id": "lord_nosys",
            "label": "🏛 幕后·基建·无系统类",
            "items": [
                "第四天灾召唤沙雕玩家", "现代工业军工全套图纸库", "幕后神话组织马甲编造",
                "领地繁荣度无限暴兵仓", "全知原著/前世先知记忆", "跨时空物资等价交易所",
                "随身残魂老爷爷/上古传承", "无系统纯智商权谋硬核破局",
            ],
        },
    ],
    "female": [
        {
            "id": "rebirth_book",
            "label": "✨ 重生·穿书·先知类",
            "items": [
                "前世十年完整先知记忆", "原书全本剧情批注改命笔", "关键节点弹幕剧透眼",
                "预知梦避坑止损指南", "恶女摆烂反套路返利", "死亡时间循环回溯",
                "协议脱身好感清零契", "反派黑化值实时晴雨表",
            ],
        },
        {
            "id": "space_wealth",
            "label": "💎 空间·医毒·搞钱类",
            "items": [
                "灵泉百货无限囤货空间", "医毒双绝随身药庐", "赶海山货寻宝探测眼",
                "跨时空古今供销社交易", "顶级非遗厨艺/裁缝手艺", "百亿离婚/止损启动资产包",
                "上古灵植丹道随身秘境", "点石成金商业风口嗅觉",
            ],
        },
        {
            "id": "persona_voice",
            "label": "🎭 马甲·读心·快穿类",
            "items": [
                "顶级行业神隐大佬马甲库", "全家偷听吃瓜吐槽心声", "满朝文武听见心声剧透",
                "快穿满级大佬技能继承库", "锦鲤气运团宠福星光环", "实时吃瓜爆料雷达",
                "微表情谎言共感视界", "气运剥夺与功德金光商城",
            ],
        },
        {
            "id": "power_nosys",
            "label": "🧠 女强·无限·无外挂类",
            "items": [
                "混沌剑骨百倍悟性面板", "无限副本诡秘SSR卡牌库", "契约神兽无限进化图鉴",
                "星际SSS级精神力与机甲操控", "古今法医验尸物证拼图", "掌家铁腕账本与人心权衡术",
                "无外挂清醒独立纯智商破局",
            ],
        },
    ],
}

GENRE_ALIAS_MAP: dict[str, str] = {
    "无限流": "诸天无限",
    "诸天万界": "诸天无限",
    "无限穿越": "诸天无限",
    "万界穿越": "诸天无限",
    "影视穿越": "影视同人",
    "影视动漫同人": "影视同人",
    "动漫同人": "影视同人",
    "克苏鲁诡异": "诡道克系",
    "诡异修仙": "诡道克系",
    "都市高武": "都市异能",
    "都市高武·异能": "都市异能",
    "系统流": "系统脑洞",
    "悬疑推理": "规则怪谈",
    "历史架空": "历史权谋",
    "历史穿越": "历史权谋",
    "男频年代": "年代重生",
    "赶山打猎": "年代重生",
    "洪荒仙侠": "仙侠洪荒",
    "古典仙侠": "仙侠洪荒",
    "奇幻西幻": "奇幻领主",
    "奇幻西幻·领主": "奇幻领主",
    "西幻巫师": "奇幻领主",
    "都市文娱": "都市日常",
    "都市文娱·职业": "都市日常",
    "抗战军事": "军事谍战",
    "军事抗战·谍战": "军事谍战",
    "游戏异界": "游戏轻小说",
    "轻小说吐槽": "游戏轻小说",
    "古言宫斗": "古言宅斗",
    "农门种田": "古言种田",
    "现言甜宠": "现言豪门",
    "娱乐圈": "青春职场",
    "校园青春": "青春职场",
    "年代种田": "年代致富",
    "穿书反派": "穿书自救",
    "女强无限": "无限规则",
    "女频无限": "无限规则",
    "星际兽世": "星际幻想",
}

GENRE_CHARTER_MATRIX: list[dict[str, Any]] = [
    # ---------- 男频 16 大一等题材 ----------
    {
        "id": "诸天无限",
        "label": "诸天无限",
        "group": "穿梭·诸天",
        "channel": "male",
        "tagline": "影视诸天长生 · 万界自由穿梭 · 两界倒爷 · 同时穿越 · 轮回试炼",
        "sub_genres": [
            "影视诸天长生慢穿", "武侠仙侠万界证道", "港综民国诸天枭雄", "两界门自由往返",
            "同时穿越分身共享", "诸天投影人生模拟", "诸天万界聊天群", "主神空间轮回试炼",
            "轮回乐园猎杀契约", "万界典当交易之主", "幕后主神打造轮回", "动漫美综次元穿梭",
        ],
        "golden_fingers": [
            "万界不老不死长生体", "无主神自由穿梭时空珠", "同时穿越分身共享空间",
            "现世异界双向两界门", "诸天本源与气运汲取录", "诸天万界次元聊天群",
            "万界人生推演模拟器", "影视人物神通模板提取", "跨界熟练度破限面板",
            "副本词条无限掠夺面板", "幕后轮回主神权柄", "全知原著剧情先知记忆",
        ],
        "fanqie_title_examples": [
            "《诸天：从影视世界不死长生开始》",
            "《同时穿越：九十九个我共享万界成圣》",
            "《诸天万界：从九叔民国一路苟到仙帝》",
        ],
        "classic_title_examples": ["《长生从影视诸天开始》", "《从姑获鸟开始》", "《诸天尽头》"],
        "direction_axes": [
            "方向 1【影视武侠诸天 · 不死长生慢穿流】：无主神抹杀！主角身负不老不死长生体或自由穿梭时空珠，先后踏入影视、港综、民国、武侠与仙侠诸天，一界扎根数十年见证时代沉浮、集万界功法与底蕴证道超脱。",
            "方向 2【两界门往返 / 同时穿越分身共享流】：手握现代与诸天双向穿越门，或灵魂分裂同时穿越多个世界脑海实时共享天赋修为，零任务束缚、跨界倒腾资源与战力一路滚雪球横推。",
            "方向 3【诸天本源截胡 / 高危试炼掠夺流】：在多元影视、诡秘或轮回世界里凭剧情先知与隐藏机制截胡世界气运、剥离强者神通词条，步步撬动诸天幕后大棋局。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 跨界穿梭机制与长生/时间法则", "placeholder": "是无主神自由肉身穿、不老不死慢穿诸天、两界门双向往返、同时穿越共享，还是轮回试炼？各世界时间流速与停留离开条件是什么？"},
            "core_rules": {"label": "② 首发穿越世界与开局切入点", "placeholder": "第 1 个踏入的是什么世界（如九叔民国/港综江湖/笑傲武侠/现代影视/高危衍生界）？主角开局身份、核心机缘或想改写的风云是什么？"},
            "factions_and_conflict": {"label": "③ 本世界人物交互与跨界收益结算", "placeholder": "如何与原著关键人物结交、博弈或截胡？能从每个世界永久带走什么修为、道果、长生底蕴或物资？"},
            "narrative_iron_rules": {"label": "④ 诸天世界跃迁阶梯与防崩铁律", "placeholder": "低武/现代影视→中武民国→高武仙侠→神话诸天的战力跃迁路线怎么排？如何把每个世界写透烟火气与爽感、绝不提前战力崩盘？"},
        },
        "forbidden_tropes": ["偷听心声", "全家团宠", "真假千金", "婆媳宅斗", "年代供销社", "无跨世界要素的纯单世界日常"],
        "seed_placeholder": "选填补充：想走「无主神影视诸天不死长生慢穿」、「两界门自由往返」、「同时穿越共享」还是「主神轮回副本」？首穿想去哪个世界？留空也能直接发散！",
        "offline_pool": {
            "heroes": ["周衡", "陆骁", "陈烬"],
            "places": ["港综民国·九叔义庄夜雨", "武侠江湖·华山风云古镇", "现代与诸天双向锚点密室"],
            "foes": ["觊觎古玉本源的民国军阀妖道", "心狠手辣的江湖绝顶枭雄", "跨界追杀的诸天劫掠者"],
            "fast_titles": [
                "诸天：从影视世界不死长生开始熬死万界",
                "同时穿越：我在影视武侠诸天无限共享修为",
                "诸天自由穿：无主神束缚，我从九叔世界成仙",
            ],
            "classic_titles": ["长生从影视诸天开始", "诸天慢行者", "万界锚点"],
            "default_gf": "万界不老不死长生体与时空锚点珠（无主神抹杀任务！主角长生不老，每在一个影视或武侠世界沉淀圆满、汲取世界本源后即可自主开启下一界穿越，修为道果永久叠加）",
        },
    },
    {
        "id": "影视同人",
        "label": "影视动漫同人",
        "group": "穿梭·诸天",
        "channel": "male",
        "tagline": "港综枭雄 · 四合院年代 · 漫威美综 · 武侠名著 · 日漫衍生",
        "sub_genres": [
            "港综警匪枭雄风云", "影视四合院/年代剧逆袭", "亮剑/军旅影视铁血", "漫威DC美综超英",
            "金庸古龙武侠改命", "九叔僵尸民国修道", "一人之下/国漫国术", "火影海贼死神日漫",
            "西游三国水浒名著", "哈利波特/魔戒奇幻", "狂飙/现代都市剧改写", "影视大杂烩融合世界",
        ],
        "golden_fingers": [
            "全知原著剧情先知记忆", "影视人物天赋模板提取", "万界不老不死长生体",
            "改写意难平气运返利系统", "每日三条剧中人物情报", "熟练度无限破限面板",
            "跨剧道具与资产携带空间", "满级悟性推演原著神功", "影视打卡签到神级奖励",
            "无系统纯凭剧情先知智斗",
        ],
        "fanqie_title_examples": [
            "《港综：从卧底开始，熬成香江地下教父》",
            "《影视诸天：我在各大剧组世界长生不老》",
            "《四合院：开局拒绝吸血，我靠手艺成大院神话》",
        ],
        "classic_title_examples": ["《港综从九龙开始》", "《美漫世界长生录》", "《武侠世界的慕容复》"],
        "direction_axes": [
            "方向 1【单剧深耕/大杂烩融合枭雄流】：扎根港综、武侠、美综或年代剧融合大世界，借先知信息差抢占风口与机缘，把原著遗憾改写成一路登顶的传奇。",
            "方向 2【影视诸天不死长生漫游流】：从一部经典影视起步，不老不死跨时代见证并参与多个影视剧情，沉淀数百年阅历与功法走向超凡。",
            "方向 3【截胡机缘/反派洗白逆袭流】：穿成原著早死配角或悲情反派，提前拆穿主角团与幕后黑手算计，反手掌控全局赢得全员敬畏。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 原作世界时间线与蝴蝶效应切口", "placeholder": "切入哪一部或哪几部融合影视/动漫/武侠世界？当前正处在原著哪个关键剧情节点？"},
            "core_rules": {"label": "② 主角乱入身份与先知/外挂底牌", "placeholder": "主角开局是什么身份（原著配角/原创土著/长生过客）？靠什么金手指或剧情信息差破局？"},
            "factions_and_conflict": {"label": "③ 原著核心人物交互与意难平改写", "placeholder": "要收服、结交还是硬刚哪些原著经典人物？准备改写哪几个读者最在意的名场面？"},
            "narrative_iron_rules": {"label": "④ 同人原味人设还原与防OOC铁律", "placeholder": "如何保留原著人物鲜活口吻与世界质感，绝不把高智商原著人物强行降智？"},
        },
        "forbidden_tropes": ["偷听心声", "团宠福宝", "真假千金", "婆媳宅斗", "原著人物严重OOC降智"],
        "seed_placeholder": "选填补充：想写港综、九叔民国、武侠江湖、四合院年代、亮剑、漫威还是火影海贼？留空也能直接发散！",
        "offline_pool": {
            "heroes": ["陈家驹", "周正南", "沈砚"],
            "places": ["1986香江旺角警署街口", "民国任家镇义庄茶楼", "七十年代红星轧钢厂大院"],
            "foes": ["嚣张跋扈的社团龙头", "心怀鬼胎的原著幕后反派", "处处算计占便宜的势利邻居"],
            "fast_titles": [
                "港综：开局截胡关键线报，我成了香江教父",
                "影视穿越：从民国九叔世界开始长生问道",
                "影视诸天：别人走剧情，我专改原著所有意难平",
            ],
            "classic_titles": ["港综枭雄路", "影视长生客", "江湖蝴蝶效应"],
            "default_gf": "全知原著先知与影视人物神通提取卡（洞悉各大经典剧情走向与隐藏宝地，每改写一处原著关键节点即可汲取人物顶级天赋或气运）",
        },
    },
    {
        "id": "历史权谋",
        "label": "历史穿越",
        "group": "历史·年代",
        "channel": "male",
        "tagline": "历史魂穿 · 边关军工基建 · 寒门科举 · 夺嫡争霸 · 长生观史",
        "sub_genres": [
            "边关军工种田基建", "寒门科举入阁宰辅", "废皇子夺嫡争霸", "大明大唐挽天倾",
            "秦汉三国铁血争霸", "历史长生客观王朝更替", "古代逍遥藩王实业", "乱世流民揭竿起义",
            "锦衣卫/刑部朝堂断案", "宋元海贸大航海时代", "架空王朝权谋群像", "两界门搬运现代工业",
        ],
        "golden_fingers": [
            "现代军工农业全套图纸库", "流民繁荣度兑换商城", "青史名臣猛将效忠录",
            "大一统沙盘推演与情报图", "双向时空物资贸易门", "千年不老历史长生观察体",
            "每日朝堂秘辛情报折子", "现代法医与财政审计功底", "古代词条练兵养成面板",
            "无系统纯靠现代战略与历史先知",
        ],
        "fanqie_title_examples": [
            "《让你去流放边关，你把荒城建成钢铁帝国？》",
            "《大明：开局剧透土木堡，朱祁镇急了》",
            "《穿成废皇子，我靠军工图纸横扫六国》",
        ],
        "classic_title_examples": ["《晚明》", "《大明验骨司》", "《山河算策》"],
        "direction_axes": [
            "方向 1【流放边关/军工基建降维流】：开局被权臣流放绝地或困守边城，靠高产良种、水泥、燧发枪与火炮把荒城建成无敌铁壁反推朝堂。",
            "方向 2【朝堂财政/科举权谋掀桌流】：从寒门小官或盐铁税赋大案切入，用现代审计与利益博弈借大势扳倒权奸、整顿乾坤。",
            "方向 3【历史名场面逆转/长生观史流】：精准卡在王朝覆灭前夕力挽狂澜改写青史，或以不死长生之身跨越数朝暗中执掌华夏文明火种。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 朝代时间点与开局立足困局", "placeholder": "秦汉唐宋明清还是架空王朝？当前钱粮危机、外患格局与主角开局官职/封地处境是什么？"},
            "core_rules": {"label": "② 钱粮兵马与技术/谋略破局法", "placeholder": "主角第一桶钱粮与第一支精兵从哪里来？工业攀升或官场升迁路线怎么铺开？"},
            "factions_and_conflict": {"label": "③ 皇权、世家、权臣与外敌棋盘", "placeholder": "朝堂各方派系的真实利益算盘是什么？谁是初期死敌、谁可借力联盟？"},
            "narrative_iron_rules": {"label": "④ 历史质感与防降智博弈铁律", "placeholder": "如何在保证权谋、后勤与战争逻辑可信的同时打出酣畅淋漓的破局爽感？"},
        },
        "forbidden_tropes": ["偷听心声", "霸总追妻", "真假千金", "灵泉美容", "婆媳宅斗"],
        "seed_placeholder": "选填补充：想穿大明、大唐、三国、秦汉还是架空王朝？走边关军工、寒门科举还是长生观史？留空可直接生成！",
        "offline_pool": {
            "heroes": ["赵恒", "崔少游", "魏承嗣"],
            "places": ["北境苦寒流放荒城", "两淮盐政转运司", "江南破败县衙"],
            "foes": ["贪墨军饷的权臣党羽", "夺嫡构陷的跋扈皇兄", "盘踞地方的豪强世家"],
            "fast_titles": [
                "让你去流放边关，你把荒城建成钢铁帝国？",
                "穿成废太子：我靠工业军工图纸横扫天下",
                "大明：让你监国三天，你把权臣全抄家了？",
            ],
            "classic_titles": ["山河借兵", "盐铁暗战", "寒门宰辅"],
            "default_gf": "现代军工与农业基建图纸库（每收拢流民、平定匪患提升领地繁荣度，即可解锁水泥、良种、燧发枪与火炮全套工艺）",
        },
    },
    {
        "id": "年代重生",
        "label": "年代重生",
        "group": "历史·年代",
        "channel": "male",
        "tagline": "重返70/80/90 · 赶山打猎 · 香江崛起 · 大国重工 · 弥补妻女遗憾",
        "sub_genres": [
            "东北深山赶山打猎", "重返八零下海倒爷", "香江豪门娱乐大亨", "大国重工军工强国",
            "七零知青宠妻致富", "重回过去弥补妻女遗憾", "九零股市金融狙击", "年代古玩捡漏鉴宝",
            "国营大厂技术逆袭", "东南沿海远洋渔业", "跨国贸易老毛子倒爷", "1977恢复高考逆袭",
        ],
        "golden_fingers": [
            "四十年时代风口先知记忆", "深山猎物与珍宝追踪视野", "随身保鲜储物百货空间",
            "年代每日神级捡漏情报", "跨时代工业机床图纸库", "满级厨艺/木匠/枪法手艺",
            "万物真伪年份估值透视眼", "股市外汇未来行情早报", "国营厂技术改造悟性面板",
            "无系统纯凭前世商战经验与手艺",
        ],
        "fanqie_title_examples": [
            "《重返1978：从长白山赶山打猎开始宠妻致富》",
            "《重生1980：我靠倒腾物资干成香江首富》",
            "《年代重工：让你修拖拉机，你手搓五代机？》",
        ],
        "classic_title_examples": ["《1980从赶山开始》", "《香江风云录》", "《重工崛起1982》"],
        "direction_axes": [
            "方向 1【东北赶山/乡土宠妻烟火流】：重回七八十年代饥荒贫寒的关节点，痛改前非守住妻女，背猎枪进深山猎野猪挖老山参，把小家过成全村仰望的万元户。",
            "方向 2【下海倒爷/香江崛起商业大亨流】：踩准改革开放与香江地产、电影、股市每一个时代风口，从第一笔小生意滚成横跨亚太的商业帝国。",
            "方向 3【大国重工/军工科研强国流】：穿回技术被卡脖子的年代大厂，用领先四十年的工程思路破解核心工艺难题，助国家工业提前腾飞。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 重生年份坐标与待弥补遗憾开局", "placeholder": "重返1975/1978/1982还是1990年？是东北林场、香江九龙、国营大厂还是南方渔村？开局要立刻扭转什么家庭或事业死局？"},
            "core_rules": {"label": "② 时代风口/赶山手艺与第一桶金路径", "placeholder": "那个年代的票据、政策限制与真实赚钱门路是什么？主角凭什么手艺或先知赚到第一笔万元启动金？"},
            "factions_and_conflict": {"label": "③ 恶邻地痞、外资对手与家人守护线", "placeholder": "前期眼红使绊子的地痞/黑心厂长是谁？后期如何与境外资本或行业寡头正面交锋？"},
            "narrative_iron_rules": {"label": "④ 男频年代真实烟火与硬核爽感铁律", "placeholder": "写足时代物价、打猎/造机器/做生意的硬核细节与爷们担当，绝不写女频婆媳撕逼套路！"},
        },
        "forbidden_tropes": ["偷听心声", "婆媳宅斗撕逼", "真假千金", "霸总追妻", "娇妻带球跑"],
        "seed_placeholder": "选填补充：想写东北赶山打猎、八零下海倒爷、香江电影地产还是大国重工科研？留空可直接发散！",
        "offline_pool": {
            "heroes": ["陈大山", "周卫国", "林耀东"],
            "places": ["1979长白山林场雪夜猎屋", "1983深圳蛇口倒爷码头", "1981香江九龙城寨片场"],
            "foes": ["霸占猎场的恶霸村霸", "卡脖子的傲慢外资代表", "暗中压价吞货的黑心二道贩子"],
            "fast_titles": [
                "重返1978：从深山赶山打猎开始带全家吃肉",
                "重生1983：踩准每个时代风口，我干成实业巨鳄",
                "年代重工：让你修报废机床，你造出航母引擎？",
            ],
            "classic_titles": ["林海猎人1979", "黄金年代1982", "香江大亨"],
            "default_gf": "四十年时代风口先知记忆与深山寻宝视野（精准把握每一波改开政策与商机，进山辨踪识宝无往不利，护住妻女踏实暴富）",
        },
    },
    {
        "id": "玄幻修仙",
        "label": "玄幻修仙",
        "group": "玄幻·仙侠",
        "channel": "male",
        "tagline": "长生苟道 · 熟练度肝帝 · 家族仙朝 · 百世轮回 · 杀伐证道",
        "sub_genres": [
            "凡人苟道长生", "熟练度肝帝破限", "家族修仙传代", "杂役摸尸合成词条",
            "宗门老祖收徒返利", "杀伐果断大帝横推", "百世轮回重开果位", "丹器阵符百艺长生",
            "废柴退婚转世重修", "天机因果平账长生", "高武异界肉身成圣", "魔道枭雄利益至上",
        ],
        "golden_fingers": [
            "熟练度无限破限面板", "长生不老寿元无限道果", "摸尸提取神通词条",
            "万物功法推演合成炉", "百世轮回重开保留修为", "天机因果平账册",
            "宗门家族气运祭坛", "满级悟性一念顿悟", "收徒万倍暴击返还系统",
            "随身百倍加速灵田小鼎", "杀敌爆寿元与修为面板", "无系统纯凡人智斗修仙",
        ],
        "fanqie_title_examples": [
            "《长生：从杂役肝出满级剑道词条》",
            "《让你去灵田种草，你种出满院仙帝？》",
            "《百世修仙：我靠无限重开熬死诸天仙尊》",
        ],
        "classic_title_examples": ["《玄鉴仙族》", "《苟在武道世界成圣》", "《百世求仙》"],
        "direction_axes": [
            "方向 1【熟练度/面板苟道长生流】：把最低阶凡人功法肝出逆天质变词条，表面低调发育熬死一代代天骄，关键时刻一击镇杀强敌。",
            "方向 2【摸尸掠夺/百世重开杀伐流】：在残酷修仙丛林靠摸尸提取神通或百世轮回积累道果，步步反杀上位。",
            "方向 3【家族/宗门气运基建飞升流】：绑定家族或破落宗门气运，带全族从散修一路杀成万古仙朝。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 修行境界阶梯与寿元大限", "placeholder": "炼气→筑基→金丹…每一境的寿元上限与核心突破门槛是什么？"},
            "core_rules": {"label": "② 核心修行资源与争夺矛盾", "placeholder": "灵脉、丹药、寿元还是道统名额稀缺？底层修士为何必须拼命争抢？"},
            "factions_and_conflict": {"label": "③ 开局宗门/坊市生态与强敌", "placeholder": "主角开局身处哪个小宗门/散修坊市？初期压迫者与背后势力格局是什么？"},
            "narrative_iron_rules": {"label": "④ 换地图飞升阶梯与叙事铁律", "placeholder": "外门→宗门大比→州郡仙城→飞升上界的换图阶梯与视角纪律。"},
        },
        "forbidden_tropes": ["偷听心声", "民政局离婚", "甜宠撒糖", "百倍返现买超跑", "闺蜜雌竞"],
        "seed_placeholder": "选填补充：主角开局是杂役、散修还是落魄家族少主？想写稳健苟道、百世重开还是杀伐横推？留空可直接生成！",
        "offline_pool": {
            "heroes": ["王平安", "陈长青", "季伯安"],
            "places": ["青云山外门灵田", "北溟坊市丹药铺", "苍山破败宗门祠堂"],
            "foes": ["贪墨灵石的执事长老", "嚣张内门真传师兄", "血煞谷劫修头领"],
            "fast_titles": [
                "长生修仙：我把凡人功法肝成了仙帝神通",
                "让你当外门杂役，你摸尸合成满级剑道？",
                "苟在宗门肝面板万年，出山一剑斩仙门",
            ],
            "classic_titles": ["灵田问道", "长生平账人", "太虚剑骨"],
            "default_gf": "熟练度破限面板（任何基础功法、炼丹或剑术只要练到圆满即可破限觉醒神级特性词条，天道酬勤绝无瓶颈）",
        },
    },
    {
        "id": "仙侠洪荒",
        "label": "仙侠洪荒",
        "group": "玄幻·仙侠",
        "channel": "male",
        "tagline": "古典仙侠 · 洪荒封神 · 西游谋划 · 聊斋志怪 · 斩妖司长生",
        "sub_genres": [
            "洪荒封神量劫谋划", "西游取经幕后变数", "古典聊斋志怪修真", "大晋/王朝斩妖司武夫",
            "巫妖量劫苟道成圣", "先天灵宝/跟脚化形", "神话天庭敕封神职", "蜀山剑仙快意斩妖",
            "紫府丹鼎道果长生", "山海经异兽图鉴养成", "道门香火神道香火成神", "封神榜截教逆天改命",
        ],
        "golden_fingers": [
            "洪荒神话全知先知记忆", "功德气运双修金榜", "满级悟性观摩大道顿悟",
            "先天灵宝无限融合升格", "天庭敕封神职神格印", "斩妖除魔爆寿元道行录",
            "随身混沌珠时间加速洞天", "山海异兽血脉吞噬图鉴", "香火愿力转化法力香炉",
            "天道剧本幕后批改玉简",
        ],
        "fanqie_title_examples": [
            "《洪荒：截教大师兄，开局劝通天封山苟到无敌》",
            "《西游：我把九九八十一难改成了全员成圣路》",
            "《王朝斩妖司：斩妖就涨百年道行，我劈碎天门》",
        ],
        "classic_title_examples": ["《我师兄实在太稳健了》式仙侠", "《聊斋求道录》", "《太上剑经》"],
        "direction_axes": [
            "方向 1【洪荒封神/西游稳健谋划流】：身处圣人博弈的洪荒或西游大劫前夕，凭稳健算计与先知布局截胡功德气运，把死局盘成成圣大道。",
            "方向 2【古典志怪/聊斋修道求长生流】：游历古韵聊斋与妖魔江湖，以丹鼎、剑道与符箓斩妖除魔、炼就金丹大道，仙气与江湖气兼备。",
            "方向 3【王朝斩妖司/香火神道飞升流】：在妖魔横行的古朝从底层斩妖校尉做起，斩妖涨道行或集百姓香火封神，一路杀上九重天阙。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 神话纪元/量劫大势与修道舞台", "placeholder": "龙汉初劫、巫妖量劫、封神西游还是古韵聊斋妖魔王朝？当前天地大劫倒计时是什么？"},
            "core_rules": {"label": "② 道果神通、功德气运与劫数法则", "placeholder": "成仙成圣、功德香火与天道因果如何运转？主角的修道法门和底牌优势是什么？"},
            "factions_and_conflict": {"label": "③ 圣人道统/天庭妖魔与各方大能棋局", "placeholder": "阐截佛道、天庭龙宫或人间王朝妖魔各自打着什么算盘？主角站在哪一侧破局？"},
            "narrative_iron_rules": {"label": "④ 古典仙气质感与爽感克制铁律", "placeholder": "保持古典神话雅致气口与宏大格局，斗法讲究法宝神通因果机锋，绝不写低幼现代口水话！"},
        },
        "forbidden_tropes": ["偷听心声", "豪门真假千金", "霸总追妻", "现代低幼网络烂梗"],
        "seed_placeholder": "选填补充：想写洪荒封神、西游谋划、聊斋志怪还是王朝斩妖司？留空可直接发散！",
        "offline_pool": {
            "heroes": ["李长庚", "沈青崖", "江玄真"],
            "places": ["金鳌岛碧游宫外洞府", "大景朝镇魔斩妖司刑堂", "兰若荒山古道观"],
            "foes": ["算计截教气运的阐教金仙", "盘踞州府的千年狐妖国师", "欺压小妖的天庭巡察神将"],
            "fast_titles": [
                "洪荒：我用满级悟性在量劫前苟成混元大罗",
                "斩妖司：每斩一头大妖涨百年道行，我一剑开天",
                "封神前夜：我给师尊递上剧透玉简，全教起飞",
            ],
            "classic_titles": ["稳健证道洪荒", "青山斩妖录", "聊斋问道客"],
            "default_gf": "功德气运金榜与满级悟性道果（观摩山河阵法与上古经文皆可顿悟神通，化解量劫危机即获海量天地功德护体）",
        },
    },
    {
        "id": "奇幻领主",
        "label": "奇幻西幻·领主",
        "group": "玄幻·仙侠",
        "channel": "male",
        "tagline": "巫师芯片求索 · 异界领主种田 · 全民兵种进化 · 蒸汽魔法 · DND跑团",
        "sub_genres": [
            "巫师世界芯片解析", "异界边陲领主种田", "全民领主兵种无限进化", "龙与地下城DND冒险",
            "蒸汽朋克与神秘魔药", "亡灵天灾暴兵争霸", "教会审判庭猎魔人", "魔法学院天才学霸",
            "穿越成魔龙/巨兽进化", "异界现代工业魔法融合", "神明点燃神火封神", "骑砍战团中世纪争霸",
        ],
        "golden_fingers": [
            "超脑生物辅助解析芯片", "领地兵种无限合成进化坛", "领地繁荣度科技魔法树",
            "DND全职业兼职加点面板", "万物魔药与炼金配方库", "亡灵骸骨无限暴兵权杖",
            "现代工业与魔导结合蓝图", "每日异界秘境情报卷轴", "巨龙血脉吞噬进化面板",
            "神明信仰愿力转化祭坛",
        ],
        "fanqie_title_examples": [
            "《全民领主：我的最弱哥布林能无限合成神明》",
            "《让你去守荒原边陲，你把领地建成魔法帝国？》",
            "《巫师世界：开局生物芯片解析真理，我成至高》",
        ],
        "classic_title_examples": ["《巫师芯片纪元》", "《北境灰堡领主》", "《蒸汽与魔导王座》"],
        "direction_axes": [
            "方向 1【巫师芯片/魔法真理硬核求索流】：冷静理智的巫师学徒借解析芯片拆解血脉、魔药与法则，从残酷巫师塔一步步踏向位面征服。",
            "方向 2【荒原领主/全民兵种进化基建流】：开局分封穷山恶水边陲男爵或最废兵种巢穴，靠种田基建与兵种无限进化横推帝国与神圣教会。",
            "方向 3【奇幻冒险/神火封神史诗流】：在剑与魔法、巨龙与蒸汽交织的大陆组建铁血战团，破局神明棋盘登临神座。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 异界大陆版图与开局领地/学院", "placeholder": "中世纪骑士贵族、巫师高塔还是全民领主万族争霸？开局封地或巫师学徒处境是什么？"},
            "core_rules": {"label": "② 魔法/斗气/巫师阶梯与领地经济", "placeholder": "超凡等级（学徒→正式巫师/传奇）与领地人口、兵种、魔石资源怎么滚雪球？"},
            "factions_and_conflict": {"label": "③ 贵族封君、圣光教会与异族强敌", "placeholder": "压榨领地的腐朽贵族、垄断真理的教会或兽人/亡灵狂潮如何步步紧逼？"},
            "narrative_iron_rules": {"label": "④ 西幻沉浸质感与防翻车铁律", "placeholder": "人名地名顺口好记不拗口，兼顾种田基建的数据爽感与奇幻史诗画面感！"},
        },
        "forbidden_tropes": ["偷听心声", "真假千金", "婆媳宅斗", "生硬翻译腔拗口长人名"],
        "seed_placeholder": "选填补充：想写硬核巫师芯片、边陲领主种田、全民领主暴兵还是DND巨龙冒险？留空可直接生成！",
        "offline_pool": {
            "heroes": ["罗兰", "雷恩", "亚瑟"],
            "places": ["北境冻土灰岩男爵堡", "黑鸦巫师高塔底层实验室", "万族战场初始破败领地"],
            "foes": ["企图吞并领地的贪婪伯爵", "暗中截杀学徒的血脉巫师", "趁冬劫掠的霜狼兽人部落"],
            "fast_titles": [
                "全民领主：我的兵种能无限融合进化成神明",
                "让你流放北境荒堡，你用魔导工业横推帝国？",
                "巫师纪元：生物芯片解析万物，我成真理之主",
            ],
            "classic_titles": ["灰堡领主", "黑鸦巫师塔", "魔导与蒸汽"],
            "default_gf": "领地兵种进化祭坛与生物解析芯片（既能精准解析魔法模型与魔药配比，又能将低阶农夫/魔物一步步进化成史诗军团）",
        },
    },
    {
        "id": "都市异能",
        "label": "都市高武·异能",
        "group": "都市·脑洞",
        "channel": "male",
        "tagline": "都市高武 · 全民转职 · 灵气复苏 · 神话斩神 · 异兽秘境",
        "sub_genres": [
            "高武词条觉醒武考", "全民转职深渊副本", "灵气复苏城市守夜人", "神话复苏斩神觉醒",
            "异兽入侵星武横推", "概念级异能序列进化", "全球数据化职业神技", "都市传武破限登神",
            "灵宠御兽无限进化", "东京/现代除灵怪谈",
        ],
        "golden_fingers": [
            "万物词条+99无限强化", "神级凶兽/御兽无限融合", "武道属性气泡自由拾取",
            "每日刷新神级秘境情报", "概念级被动技能树", "神话英灵/神明召唤席",
            "熟练度无限破限武道面板", "生活技能满级化神技", "杀敌夺取天赋词条",
            "双穿异界搬运武道灵药",
        ],
        "fanqie_title_examples": [
            "《高武：让你觉醒废品，你反手召唤核武？》",
            "《全民转职：我的召唤物能无限融合进化》",
            "《都市高武：我把基础锻体拳点到999级》",
        ],
        "classic_title_examples": ["《序列零：守夜人》", "《高武纪元》", "《超凡黎明》"],
        "direction_axes": [
            "方向 1【废柴天赋逆天词条横推流】：开局被判定F级废天赋遭退学/轻视，反手靠词条强化把凡物或基础拳法点成灭世神技碾压全场。",
            "方向 2【全民转职/秘境首杀掠夺流】：靠隐藏职业、御兽进化或无限融合单刷地狱级副本，一路抢爆全球首杀与顶级资源。",
            "方向 3【神话守夜/每日情报降维流】：提前知晓秘宝刷新点与妖邪暗算，稳准狠截胡机缘、横扫都市异兽与暗黑财阀。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 高武/超凡现代都市舞台", "placeholder": "异兽入侵、高考武道还是秘境降临时代？开局锁定哪座城市与武校/秘境？"},
            "core_rules": {"label": "② 气血境界与天赋等级体系", "placeholder": "F-SSS级天赋与一阶到武圣的战力阶梯、核心资源（晶核/气血丹）如何流通？"},
            "factions_and_conflict": {"label": "③ 武校天才、财阀与异兽阵营", "placeholder": "开局打压主角的权贵/校霸是谁？中后期面临哪些异兽禁区与境外超凡组织？"},
            "narrative_iron_rules": {"label": "④ 高武爽感爆发与视角铁律", "placeholder": "如何兼顾武道数值增长、高考/大比高光与硬核战斗画面？"},
        },
        "forbidden_tropes": ["偷听心声", "婆媳撕逼", "真假千金", "王爷偏宠", "霸总追妻"],
        "seed_placeholder": "选填补充：主角开局觉醒了什么看似废柴实则离谱的天赋或隐藏职业？留空可直接按确诊方向生成！",
        "offline_pool": {
            "heroes": ["陈阳", "周明", "陆燃"],
            "places": ["江城一中高武觉醒台", "南郊异兽秘境入口", "第七超凡收容基地"],
            "foes": ["财阀武二代张少华", "势利眼武馆总教头", "秘境暗杀小队头目"],
            "fast_titles": [
                "高武：让你觉醒废品，你反手点出核爆词条？",
                "全民转职：我把生活技能强化成灭世神技",
                "都市高武：每日三条神级情报，我截胡全城机缘",
            ],
            "classic_titles": ["高武进化纪元", "序列零守夜人", "超凡黎明"],
            "default_gf": "万物词条+99强化面板（击败异兽或对手即可获得强化点，把生锈武器、基础拳法一路点出神级概念词条）",
        },
    },
    {
        "id": "都市神豪",
        "label": "都市神豪",
        "group": "都市·脑洞",
        "channel": "male",
        "tagline": "产业暴击 · 亏成首富 · 未来情报 · 黑科技实业 · 金融狙击",
        "sub_genres": [
            "产业暴击神豪返利", "亏成首富反差喜剧", "每日未来商业情报", "大国黑科技实业崛起",
            "重生股市金融狙击", "消费暴击潇洒人生", "收租包租公隐藏大佬", "盘活破产工厂逆袭",
            "顶级人脉职场打卡", "全球财团并购博弈",
        ],
        "golden_fingers": [
            "产业暴击返利系统", "亏钱转化个人财富系统", "未来七日商业情报日报",
            "跨时代黑科技图纸库", "万物真实估值透视眼", "未来金融K线预测仪",
            "全职业宗师体验卡", "员工幸福度百倍产值加成", "消费返现与资产盲盒",
            "重生二十年商业先知记忆",
        ],
        "fanqie_title_examples": [
            "《亏成首富：让你败家，你做成世界五百强？》",
            "《每天三条未来情报，我从摆摊干成商业巨鳄》",
            "《神豪：让你去收购破厂，你造出光刻机了？》",
        ],
        "classic_title_examples": ["《亏成首富从游戏开始》", "《重生之实业大亨》", "《商业情报局》"],
        "direction_axes": [
            "方向 1【亏钱/反套路首富喜剧流】：越想败家亏钱给员工发福利，产品越意外爆火成行业巨头，反差喜剧拉满。",
            "方向 2【未来情报/金融实业逆袭流】：靠每日未来商业情报或重生先知抄底风口、狙击资本做空，从草根一路逆袭成幕后巨头。",
            "方向 3【黑科技/大国制造降维流】：手握跨时代技术图纸盘活破产工厂，打破海外垄断打脸傲慢外企。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 现代都市商界/实业开局舞台", "placeholder": "主角开局面临什么财务/创业困局？切入哪个具体行业（芯片/游戏/新能源/金融）？"},
            "core_rules": {"label": "② 赚钱/暴击机制与财富升级阶梯", "placeholder": "从百万启动资金到千亿商业帝国，金手指如何按商业逻辑不断滚雪球？"},
            "factions_and_conflict": {"label": "③ 资本对手、黑心竞品与合作盟友", "placeholder": "初期卡脖子的恶霸资本、傲慢外企或背刺合伙人是谁？"},
            "narrative_iron_rules": {"label": "④ 都市爽感落地与叙事铁律", "placeholder": "如何做到爽感接地气、商战懂行不降智、绝不写油腻舔狗桥段？"},
        },
        "forbidden_tropes": ["偷听心声", "舔狗给女神刷礼物", "真假千金", "婆媳宅斗", "带球跑"],
        "seed_placeholder": "选填补充：想写亏钱反差喜剧、未来情报捡漏、金融狙击还是实业黑科技崛起？留空可直接生成！",
        "offline_pool": {
            "heroes": ["林舟", "赵明远", "程锋"],
            "places": ["江城破产模具小厂", "陆家嘴创投路演厅", "城东旧货交易市场"],
            "foes": ["恶意压价的资本经理", "窃取方案的黑心前老板", "傲慢外企技术代表"],
            "fast_titles": [
                "亏成首富：让你随便败家，你干成世界第一？",
                "每天三条未来情报，我从负债干成商业巨鳄",
                "让你接手倒闭破厂，你反手造出顶尖芯片？",
            ],
            "classic_titles": ["实业大亨", "风口狙击手", "大国制造"],
            "default_gf": "未来七日商业情报日报（每天零点刷新三条高价值财富、捡漏或行业危机情报，精准抄底避坑滚雪球暴富）",
        },
    },
    {
        "id": "都市日常",
        "label": "都市文娱·职业",
        "group": "都市·脑洞",
        "channel": "male",
        "tagline": "重生文娱教父 · 国医圣手 · 古玩鉴宝 · 科技强国 · 轻松日常",
        "sub_genres": [
            "重生华娱导演歌神", "文抄公平行世界文娱", "国医圣手悬壶济世", "古玩捡漏赌石鉴宝",
            "大国工匠芯片科研", "深夜食堂治愈美食", "户外赶海荒野直播", "金牌律师/刑侦职场",
            "重返十八岁校园恋爱", "全能奶爸萌娃温馨",
        ],
        "golden_fingers": [
            "地球全套文娱经典记忆库", "神级中医望闻问切医术面板", "古玩玉石年份真伪透视眼",
            "科研灵感百倍顿悟光环", "全职业熟练度宗师面板", "每日三条城市寻宝/职业情报",
            "美食情绪治愈暴击系统", "听劝就变强全网养成系统", "无系统重生阅历降维",
            "随身时间屋技能练习室",
        ],
        "fanqie_title_examples": [
            "《文娱：让你写首口水歌，你把乐坛唱哭了？》",
            "《国医圣手：急诊室一针回春，全院专家跪求收徒》",
            "《鉴宝：开局地摊五十块，捡漏价值十亿国宝》",
        ],
        "classic_title_examples": ["《华娱从千禧年开始》", "《大医凌然》式职业文", "《掌眼天下》"],
        "direction_axes": [
            "方向 1【平行世界/重生文娱教父流】：搬运经典音乐、电影与综艺横扫华娱，用硬作品降维打击流量资本与傲慢评委。",
            "方向 2【神医/鉴宝/金牌职业宗师流】：扎根急诊科、古玩街、律政或科研一线，用专业绝活一次次力挽狂澜赢得满堂喝彩。",
            "方向 3【重返青春/乡野美食治愈日常流】：告别内卷回归生活，靠绝佳厨艺、赶海或重走青春弥补遗憾，烟火气与轻松爽感并存。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 现代行业一线与开局名场面", "placeholder": "选秀舞台、三甲急诊、古玩潘家园还是大学校园？开局第一场亮绝活的舞台在哪里？"},
            "core_rules": {"label": "② 专业绝活/作品库与晋升阶梯", "placeholder": "主角靠什么硬核作品、医术、眼力或技术一路封神？怎么避免空喊口号、写足行内质感？"},
            "factions_and_conflict": {"label": "③ 行业潜规则对手与伯乐挚友", "placeholder": "打压新人的流量资本、傲慢权威专家或造假奸商是谁？谁是慧眼识珠的伯乐？"},
            "narrative_iron_rules": {"label": "④ 接地气烟火气与情绪共鸣铁律", "placeholder": "专业细节真实可信，爽点自然不浮夸，让读者看得既解气又舒心！"},
        },
        "forbidden_tropes": ["偷听心声", "豪门真假千金", "霸总强制爱", "婆媳撕逼"],
        "seed_placeholder": "选填补充：想写重生华娱拍电影唱歌、神医急诊、潘家园鉴宝还是重返十八岁校园？留空可直接生成！",
        "offline_pool": {
            "heroes": ["林澈", "周景明", "顾言"],
            "places": ["魔都选秀节目后台走廊", "江城第一医院急诊抢救室", "京城潘家园清晨鬼市"],
            "foes": ["搞黑幕的娱乐公司总监", "傲慢排挤新人的洋派专家", "设局坑人的古玩行老骗子"],
            "fast_titles": [
                "文娱：让你替补上台凑数，你一首歌封神了？",
                "神医：急诊室抢回危重病人，全院教授傻眼",
                "鉴宝：地摊随手捡漏国宝，专家连夜上门求合作",
            ],
            "classic_titles": ["华娱黄金时代", "悬壶济世录", "鬼市掌眼人"],
            "default_gf": "全职业宗师熟练度面板与地球经典记忆库（专业技能练即破限，作品与医术眼力降维打击全场）",
        },
    },
    {
        "id": "系统脑洞",
        "label": "系统脑洞",
        "group": "都市·脑洞",
        "channel": "male",
        "tagline": "概念神技 · 叛逆选项 · 破防情绪值 · 人生模拟 · 听劝曝光",
        "sub_genres": [
            "反套路叛逆三选一", "破防情绪值整活", "概念级因果律神技", "无限人生模拟器",
            "听劝全网养成变强", "天幕盘点曝光万界", "折寿副作用全转敌人", "万物合成奇葩词条",
            "直播整活震惊全球", "迪化误解幕后大佬",
        ],
        "golden_fingers": [
            "神级叛逆三选一框", "对手破防情绪值抽奖", "概念级百分百空手接白刃",
            "万物隐藏弱点说明书", "人生模拟器保留神级天赋", "直播震惊值兑换仓",
            "全网听劝建议变强系统", "天幕投影盘点诸天系统", "副作用转移敌人因果锁",
            "全员脑补迪化光环",
        ],
        "fanqie_title_examples": [
            "《让你代管新兵连，全成特种兵王了？》",
            "《概念神技：只要对方喊动手，我必先手秒杀》",
            "《反派破防就暴击，我靠嘴毒把全网气疯》",
        ],
        "classic_title_examples": ["《大王饶命》式脑洞", "《我的模拟长生路》", "《概念级玩家》"],
        "direction_axes": [
            "方向 1【离谱概念神技碾压流】：觉醒看似奇葩实则因果律无解的概念能力，用荒诞脑洞降维碾压传统强者。",
            "方向 2【叛逆选项/破防整活喜剧流】：越作死反套路奖励越丰厚，把严肃危机玩成爆笑名场面让对手集体破防。",
            "方向 3【无限人生模拟/听劝曝光流】：在模拟器里反复试错带回神级天赋，或靠全网听劝/天幕盘点一路离谱登顶。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 反差感拉满的日常/超凡舞台", "placeholder": "主角所处的常规环境是什么？为何极其适合制造离谱反差名场面？"},
            "core_rules": {"label": "② 脑洞规则与预期违背机制", "placeholder": "概念神技/系统选项如何一环扣一环产出意想不到的喜剧或碾压爽感？"},
            "factions_and_conflict": {"label": "③ 严肃强敌与乐子破防对照组", "placeholder": "哪些一本正经的高手、官方或反派最容易被主角的脑洞操作搞到心态爆炸？"},
            "narrative_iron_rules": {"label": "④ 笑点密度与爽感递进铁律", "placeholder": "如何在搞笑整活的同时保持战力/地位实质升级不烂尾？"},
        },
        "forbidden_tropes": ["偷听心声", "豪门真假千金", "霸总追妻", "苦情虐恋"],
        "seed_placeholder": "选填补充：想写什么离谱概念神技、叛逆选项还是无限人生模拟器？留空可直接按确诊方向生成！",
        "offline_pool": {
            "heroes": ["许乐", "周野", "唐川"],
            "places": ["新兵训练基地操场", "全网直播挑战赛现场", "异能管理局考核大厅"],
            "foes": ["严肃刻板的魔鬼教官", "傲慢自负的顶级天才", "暗中挑衅的境外赛队"],
            "fast_titles": [
                "让你代管吊车尾小队，全成灭世王牌了？",
                "概念神技：只要敢放狠话，必被我反手秒杀",
                "我的选项有点叛逆，越不按套路越无敌",
            ],
            "classic_titles": ["概念级破局者", "叛逆模拟器", "离谱词条大师"],
            "default_gf": "神级叛逆三选一框（每次遭遇危机或挑战必弹出离谱反套路选项，只要敢选就能获得因果律级奖励并让全场破防）",
        },
    },
    {
        "id": "诡道克系",
        "label": "诡道克系",
        "group": "悬疑·诡秘",
        "channel": "male",
        "tagline": "中式民俗诡仙 · 克系序列魔药 · 代价转嫁 · 异常收容 · 纸扎赶尸",
        "sub_genres": [
            "中式民俗诡异修仙", "克苏鲁序列魔药晋升", "纸扎赶尸阴行奇门", "诡异副作用全转敌人",
            "异常收容基金会调查", "海上幽灵船深海余烬", "赛博邪神污染纪元", "旧日梦境行者调查",
            "百鬼夜行道门镇邪", "不可名状禁地守夜人",
        ],
        "golden_fingers": [
            "旧日污染序列嫁接", "诡异代价转嫁因果账册", "理智豁免与邪神献祭台",
            "禁忌遗物合成图鉴", "死亡视觉回溯眼", "民俗禁忌敕令阴印",
            "吞噬诡异升级肉身炉", "神秘学魔药配方推演书", "诡异打工奴役契约",
            "无外挂冷静悍勇收容官直觉",
        ],
        "fanqie_title_examples": [
            "《诡异修仙：我的功法副作用全转给敌人》",
            "《民俗诡道：开局把纸人扎成阴间大帝》",
            "《克系序列：别人掉理智我把邪神当电池》",
        ],
        "classic_title_examples": ["《道诡异仙》", "《深海余烬》", "《民俗禁忌录》"],
        "direction_axes": [
            "方向 1【代价转嫁/反制邪神流】：别人修炼诡法必遭畸变反噬，主角把污染与代价反向甩给敌人，把禁忌玩成碾压底牌。",
            "方向 2【民俗序列晋升调查流】：扎根中式纸扎、赶尸、阴厨或克系魔药职业，层层晋升序列并揭开背后古神棋局。",
            "方向 3【异常收容/禁地镇压流】：以冷静悍勇的收容官身份镇压各地畸变奇诡，借遗物组合以毒攻毒。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 诡异污染源与代价铁律", "placeholder": "世界的异常源头是什么？凡人接触诡异为何会失控或付出代价？"},
            "core_rules": {"label": "② 序列/民俗超凡晋升体系", "placeholder": "职业序列或诡道境界如何晋升？需要何种仪式、锚点或禁忌材料？"},
            "factions_and_conflict": {"label": "③ 守夜官方与隐秘邪教博弈", "placeholder": "镇魔司/守夜人与哪些隐秘教派、诡异宗门明争暗斗？"},
            "narrative_iron_rules": {"label": "④ 诡谲氛围与智斗反杀铁律", "placeholder": "如何在诡异压迫中保持主角悍勇智斗与爽感释放？"},
        },
        "forbidden_tropes": ["偷听心声", "甜宠撒糖", "豪门认亲", "霸总追妻"],
        "seed_placeholder": "选填补充：想写中式民俗诡仙（纸扎/药奴/傩戏）还是蒸汽克系序列魔药？留空可直接生成！",
        "offline_pool": {
            "heroes": ["邢有余", "乔默生", "闻人景"],
            "places": ["青城地下血池药庐", "潮汐孤岛旧灯塔", "阴雨纸扎老街"],
            "foes": ["炼血延寿的药庐老怪", "潮汐教团红衣祭司", "画皮镇魔使"],
            "fast_titles": [
                "诡异修仙：功法副作用全算在敌人头上",
                "民俗诡道：开局把禁忌邪祟炼成打手",
                "序列零：别人掉理智，我把旧日当充电宝",
            ],
            "classic_titles": ["诸天借命人", "深海灯油", "纸扎诡仙"],
            "default_gf": "诡异代价转嫁账册（修炼禁忌神通或动用邪物产生的污染与寿元代价，可直接记账转嫁给敌对目标偿还）",
        },
    },
    {
        "id": "规则怪谈",
        "label": "规则怪谈",
        "group": "悬疑·诡秘",
        "channel": "male",
        "tagline": "怪谈守则 · 红字漏洞 · 国运直播 · 十日死局 · 硬核悬疑",
        "sub_genres": [
            "国运怪谈全球直播", "无限诡异公寓守则", "十日终焉死局轮回", "校园医院动物园怪谈",
            "纯逻辑无外挂硬核破局", "现代刑侦悬疑追凶", "密室暴风雪山庄推理", "给诡异打工反成领导",
            "民俗禁忌村落求生", "高智商死亡游戏智斗",
        ],
        "golden_fingers": [
            "红字污染规则勘误眼", "叛逆作死免疫选项", "诡异好感度强行刷满",
            "死亡存档三次读档器", "诡异打工反客为主契约", "犯罪心理与微表情侧写",
            "隐藏真规则批注笔记本", "每日一次时间倒流十秒", "规则漏洞法务辩论buff",
            "无外挂纯高智商逻辑推理",
        ],
        "fanqie_title_examples": [
            "《规则怪谈：我的选项有点叛逆》",
            "《让你遵守医院守则，你反手给院长开病历？》",
            "《国运怪谈：只有我能看见被篡改的红字规则》",
        ],
        "classic_title_examples": ["《十日终焉》", "《十三号公寓守则》", "《动物园规则怪谈》"],
        "direction_axes": [
            "方向 1【红字勘误/逻辑漏洞反杀流】：找出纸条规则里的矛盾与污染伪规则，利用规则字眼反杀诡异考官。",
            "方向 2【叛逆整活/气哭诡异爆笑流】：别人战战兢兢求生，主角靠叛逆免疫/强行讲道理把恐怖怪谈刷成搞笑现场。",
            "方向 3【高智商群像死局推演流】：封闭空间极限心理博弈、死亡回档或刑侦推理，抽丝剥茧揭开背后终极阴谋。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 封闭怪谈场域与首案纸条守则", "placeholder": "首个怪谈发生在什么日常异变场所（如404公寓/夜班医院/末班地铁）？核心几条致命守则是什么？"},
            "core_rules": {"label": "② 真伪规则逻辑与可利用漏洞", "placeholder": "哪些规则是真的、哪些被诡异污染？主角凭什么细节/外挂识破并反利用？"},
            "factions_and_conflict": {"label": "③ 诡异考官、对手与场外博弈", "placeholder": "场内有哪些诡异实体，场外是否有国运直播智囊团或敌对竞争者？"},
            "narrative_iron_rules": {"label": "④ 公平线索与窒息反转铁律", "placeholder": "如何确保每次反转前文都有公平伏笔，同时保持高密度悬念与爽感？"},
        },
        "forbidden_tropes": ["偷听心声", "团宠福宝", "豪门相亲", "霸总追妻"],
        "seed_placeholder": "选填补充：想写国运怪谈直播、十日终焉式死局轮回还是纯逻辑密室推理？留空可直接生成！",
        "offline_pool": {
            "heroes": ["赵川", "陆鸣", "贺昭"],
            "places": ["幸福小区404室", "夜班第三精神病院", "零点末班地铁车厢"],
            "foes": ["微笑敲门的诡异房东", "篡改规则的红衣护士长", "傲慢挑衅的境外天选者"],
            "fast_titles": [
                "规则怪谈：别人拼命求生，我专找守则漏洞",
                "国运怪谈：我能看见被诡异涂改的真规则",
                "让你遵守夜班守则，你把诡异考官气哭了？",
            ],
            "classic_titles": ["十三号公寓守则", "零点红字", "夜班规则"],
            "default_gf": "红字规则勘误眼（能直接看穿怪谈守则中被诡异污染篡改的伪条款，并标注出可逆向反制诡异的隐藏漏洞）",
        },
    },
    {
        "id": "科幻末世",
        "label": "科幻末世",
        "group": "科幻·游戏·铁血",
        "channel": "male",
        "tagline": "天灾囤货堡垒 · 废土机械飞升 · 公路求生 · 赛博黑客 · 星际舰队",
        "sub_genres": [
            "极寒酷暑天灾囤货堡垒", "废土机械飞升机甲", "丧尸晶核序列进化", "末日无限列车/公路求生",
            "迷雾海岛木筏求生", "赛博朋克义体黑客", "星际舰队太空歌剧", "硬科幻救世文明火种",
            "史前巨兽/虫族灾变", "双穿现实末世倒爷",
        ],
        "golden_fingers": [
            "末日移动堡垒无限升级", "灾前七天百亿囤货空间", "机械义体与军工蓝图解析眼",
            "异兽晶核基因进化树", "避难所幸存者词条面板", "星际火种工业母机",
            "公路载具无限魔改合成炉", "两界门从现实搬运末日物资", "每日末世安全区与物资情报",
            "机械军团AI母脑暴兵",
        ],
        "fanqie_title_examples": [
            "《极寒末世：我的移动堡垒能无限升级》",
            "《公路求生：开局一辆破三轮，我魔改成陆地航母》",
            "《废土机械飞升：开局手搓动力装甲横推尸潮》",
        ],
        "classic_title_examples": ["《铁幕方舟》", "《深空火种》", "《废土机械师》"],
        "direction_axes": [
            "方向 1【末日堡垒/载具魔改升级流】：打造可移动、可武装升级的钢铁方舟或末日列车，在极寒/公路求生中降维生存。",
            "方向 2【废土机械飞升/科技暴兵流】：手搓机甲、无人机群与聚变核心，用纯火力轰碎变异兽群与废土军阀。",
            "方向 3【晶核基因进化/星际远征流】：从废土求生一路吞噬进化，最终率领人类火种舰队踏出地球争霸星海。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 末日灾变形态与生存倒计时", "placeholder": "极寒冰封、公路迷雾、丧尸废土还是星际战舰？开局处于灾前七天还是灾后废土？"},
            "core_rules": {"label": "② 科技树/载具进化与资源法则", "placeholder": "能源、弹药、食物与进化晶核的获取与升级梯次是什么？"},
            "factions_and_conflict": {"label": "③ 废土军阀、财团方舟与变异生态", "placeholder": "开局抢夺资源的暴徒、高层避难所财团与变异兽王分布如何？"},
            "narrative_iron_rules": {"label": "④ 硬核生存爽感与升级铁律", "placeholder": "如何把囤货/造装备/火力压制的画面感写足，杜绝圣母送人头？"},
        },
        "forbidden_tropes": ["偷听心声", "豪门认亲", "霸总娇妻", "宫斗宅斗"],
        "seed_placeholder": "选填补充：想写极寒移动堡垒、公路载具求生、废土机甲还是星际舰队？留空可直接生成！",
        "offline_pool": {
            "heroes": ["周野", "陈峰", "沈骁"],
            "places": ["城东地下防空改建堡垒", "红月废土7号重工基地", "极寒高速废弃服务区"],
            "foes": ["持械抢粮的小区恶霸团伙", "垄断能源的财团武装", "变异暴君尸王"],
            "fast_titles": [
                "极寒末世：我的钢铁移动堡垒能无限升级",
                "公路求生：我的破面包车魔改成末日陆地航母",
                "废土机械飞升：我手搓机甲横推亿万尸潮",
            ],
            "classic_titles": ["红月方舟", "废土重工", "深空火种"],
            "default_gf": "末日移动堡垒无限升级核心（吞噬废铁、晶核与能源即可不断改造装甲、生态农场与轨道电磁炮，打造末日移动神堡）",
        },
    },
    {
        "id": "游戏轻小说",
        "label": "游戏轻小说",
        "group": "科幻·游戏·铁血",
        "channel": "male",
        "tagline": "第四天灾 · NPC面板 · 虚拟网游 · 电竞王朝 · 反套路迪化",
        "sub_genres": [
            "第四天灾召唤沙雕玩家", "穿成NPC割玩家韭菜", "重生网游开服抢神级账号", "LOL/王者电竞冠军王朝",
            "反套路迪化误解轻快流", "地下城魔王基建养成", "卡牌构筑无限决斗", "游戏能力具现现实世界",
            "满级大佬新手村装萌新", "二次元轻松日常吐槽",
        ],
        "golden_fingers": [
            "NPC与玩家双面板收割", "召唤沙雕玩家基建主城", "世界BOSS模板无限进化",
            "全员脑补迪化光环", "满级账号重生开服前一年", "电竞极限微操与战术视野",
            "游戏属性装备百倍具现现实", "无限融合神级卡牌构筑炉", "隐藏任务与版本剧透攻略书",
            "恋爱模拟器反向操作框",
        ],
        "fanqie_title_examples": [
            "《穿成新手村BOSS，我靠玩家爆装备成神》",
            "《第四天灾：我召唤百万玩家把异界肝哭了》",
            "《游戏开服前一年，我成了全服最强隐藏NPC》",
        ],
        "classic_title_examples": ["《超神机械师》式穿游", "《地下城玩家》", "《异界领主日志》"],
        "direction_axes": [
            "方向 1【穿成隐藏NPC割玩家韭菜流】：提前穿进游戏公测前，靠发任务、卖攻略把千万玩家变成自己的免费打工军团。",
            "方向 2【第四天灾基建争霸流】：把现代沙雕玩家召唤到奇幻异界，靠不死特性与奇葩战术把高傲异界帝国打怀疑人生。",
            "方向 3【网游具现/电竞王朝轻快流】：带着前世版本记忆或神级天赋横扫全服与国际赛场，轻快吐槽与燃爆团战齐飞。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 游戏/异界舞台与公测时间线", "placeholder": "穿进哪类奇幻/星际网游或电竞联赛？距离玩家公测或版本大灾变还有多久？"},
            "core_rules": {"label": "② 职业面板、玩家机制与版本剧情", "placeholder": "主角如何通过发任务/吃经验/改版本剧情或极限操作收割成长红利？"},
            "factions_and_conflict": {"label": "③ 异界本土帝国、玩家公会与强敌", "placeholder": "本土强权、沙雕玩家与幕后大版本BOSS或国际豪门战队如何碰撞？"},
            "narrative_iron_rules": {"label": "④ 轻快网感与群像欢乐铁律", "placeholder": "如何兼顾玩家论坛吐槽乐子与主角硬核升级主线？"},
        },
        "forbidden_tropes": ["偷听心声", "苦情虐恋", "婆媳撕逼", "豪门认亲"],
        "seed_placeholder": "选填补充：想写割玩家韭菜的NPC、召唤第四天灾、网游具现还是电竞夺冠？留空可直接生成！",
        "offline_pool": {
            "heroes": ["韩叙", "陆安", "林枫"],
            "places": ["公测前的新手村铁匠铺", "废墟领主地下城祭坛", "星海联邦边境空间站"],
            "foes": ["想抢首杀的氪金大公会", "傲慢的异界圣殿骑士团", "版本终极灭世魔王"],
            "fast_titles": [
                "穿成游戏隐藏NPC，我靠玩家打工干成神明",
                "第四天灾：我召唤沙雕玩家把异界帝国肝崩了",
                "开服前一年：我把全服最终BOSS收成小弟",
            ],
            "classic_titles": ["隐藏NPC面板", "第四天灾领主", "开服倒计时"],
            "default_gf": "NPC与玩家双面板系统（既能像玩家一样刷经验升级，又能发布自定义悬赏任务收割玩家经验池与掉落装备）",
        },
    },
    {
        "id": "军事谍战",
        "label": "军事抗战·谍战",
        "group": "科幻·游戏·铁血",
        "channel": "male",
        "tagline": "铁血抗战 · 民国谍战 · 特种兵王 · 军火大亨 · 战术小队",
        "sub_genres": [
            "铁血抗战独立团发展", "民国双面潜伏谍战", "现代特种兵王军旅成长", "海外雇佣兵硬核战术",
            "冷战军火工业巨头", "空军王牌战机飞行员", "近代铁血海权逆袭", "军工专家手搓大杀器",
            "维和反恐战术小队", "现代穿越支援抗战后勤",
        ],
        "golden_fingers": [
            "战功积分兑换军械库", "现代与抗战两界后勤补给门", "神级枪法与战场态势感知",
            "敌后密电破译与微表情洞察", "全套军工弹药兵工厂图纸", "士兵忠诚度与战术养成面板",
            "每日敌军调动绝密情报", "王牌载具与战机满级驾驶", "战争沙盘推演模拟器",
            "无系统纯硬核军事战术与谍战智斗",
        ],
        "fanqie_title_examples": [
            "《抗战：让你守山头，你把独立团打成合成旅？》",
            "《民国谍战：代号惊蛰，我把敌人老巢搬空了》",
            "《让你去当炊事兵，你成全军最强特种兵王？》",
        ],
        "classic_title_examples": ["《孤岛潜伏1939》", "《太行铁血旅》", "《战争之王》"],
        "direction_axes": [
            "方向 1【抗战铁血发展/火力覆盖流】：从小股散兵或根据地兵工厂起步，缴获加自造武器，一路从游击队打成让敌酋胆寒的钢铁重装师。",
            "方向 2【民国谍战/刀尖潜伏智斗流】：周旋于汪伪、特高课与各方势力之间，靠缜密逻辑、反侦察与心理博弈传递绝密情报、锄奸破局。",
            "方向 3【现代特种军旅/海外雇佣兵硬核流】：从新兵连硬核磨砺到特种王牌，或在海外战区打造最强战术小队与军工传奇。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 战场年代坐标与生死开局态势", "placeholder": "1937太行抗战、1940上海孤岛谍战、现代军旅演习还是海外战区？开局面临什么敌强我弱死局？"},
            "core_rules": {"label": "② 火力装备/情报网与战力成长线", "placeholder": "枪械弹药、兵工厂后勤或潜伏情报链怎么一点点建起来？主角的硬核底牌是什么？"},
            "factions_and_conflict": {"label": "③ 狠辣敌酋、潜伏死敌与过命战友", "placeholder": "敌方智商在线的联队长/特务头子是谁？身旁有哪些性格鲜明、生死托付的战友？"},
            "narrative_iron_rules": {"label": "④ 硬核战术细节与家国热血铁律", "placeholder": "拒绝手撕鬼子式神剧降智，把战术配合、后勤算计与血性豪情写得酣畅真实！"},
        },
        "forbidden_tropes": ["偷听心声", "豪门真假千金", "霸总娇妻", "抗日神剧低智夸张"],
        "seed_placeholder": "选填补充：想写铁血抗战发展部队、民国孤岛谍战还是特种兵王海外战术？留空可直接生成！",
        "offline_pool": {
            "heroes": ["赵铁柱", "沈默", "陆战"],
            "places": ["1938太行山苍云岭防线", "1940上海法租界76号暗巷", "东南战区特种选拔泥潭"],
            "foes": ["凶悍狡诈的敌军特战队大佐", "多疑阴狠的特务处长", "境外雇佣兵王牌小队"],
            "fast_titles": [
                "抗战：让你带一个加强排，你打成重装钢铁旅？",
                "谍战：代号深海，我在敌人心脏撬动整个战局",
                "军旅：从新兵连一路横推，我成了全军战术教官",
            ],
            "classic_titles": ["孤岛惊蛰", "太行铁旅", "王牌战术官"],
            "default_gf": "战功兵工厂图纸与战场态势直觉（每打赢一场硬仗即可解锁高阶武器工艺与后勤补给方案，把小部队打造成铁血王牌）",
        },
    },
    # ---------- 女频 12 大一等题材 ----------
    {
        "id": "古言宅斗",
        "label": "古言宅斗",
        "group": "古言·种田",
        "channel": "female",
        "tagline": "清醒主母 · 宫斗权谋 · 重生换亲 · 世家破局 · 先婚后爱",
        "sub_genres": [
            "清醒主母掌家算账", "重生换亲虐渣逆袭", "宫廷后妃步步高升", "抄家流放杀回京城",
            "世家先婚后爱权谋", "和离独美京城女首富", "双强女官朝堂并肩", "继室主母整顿侯府",
            "庶女翻身掌权破局", "满门忠烈逆天改命",
        ],
        "golden_fingers": [
            "前世十年先知避坑记忆", "掌家铁腕账本与人心权衡", "医毒双绝随身药庐",
            "古今商脉情报暗阁", "皇权秘辛推演朱笔", "随身保鲜库房搬空仇家",
            "微表情识破茶艺谎言", "前世失传绝技手艺库", "朝堂政变提前预警梦",
            "无外挂纯高智商宅门博弈",
        ],
        "fanqie_title_examples": [
            "《重生换亲嫁纨绔，我反手把侯府掌成京城首富》",
            "《踹掉白眼狼世子后，冷面摄政王天天上门求娶》",
            "《抄家流放前，我搬空库房带满门杀回金銮殿》",
        ],
        "classic_title_examples": ["《错诏》", "《凤阙算盘》", "《玉阶逢春》"],
        "direction_axes": [
            "方向 1【重生换亲/清醒主母掌家流】：开局识破渣男与白莲庶妹算计，果断换亲或和离，凭铁腕账本与手腕成为京城最尊贵主母。",
            "方向 2【双强权谋/身份错位拉扯流】：落魄贵女与冷面权臣因朝局利益被迫绑定，联手掀翻幕后仇敌、感情极限推拉。",
            "方向 3【抄家流放/医毒经商翻盘流】：绝境中护住家人，凭医毒绝艺与商道布局一路杀回京城洗雪冤案。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 朝代礼法与高门家族格局", "placeholder": "架空王朝的世家爵位、婚嫁规矩与开局侯府/东宫困局是什么？"},
            "core_rules": {"label": "② 女主破局底牌与事业财权线", "placeholder": "女主凭什么手腕、医术、账本或先知记忆稳住财权与话语权？"},
            "factions_and_conflict": {"label": "③ 宅门仇敌与核心CP绑定利益锁", "placeholder": "极品夫家/政敌是谁？女主与男主为何不得不强强联手或互相试探？"},
            "narrative_iron_rules": {"label": "④ 女频爽感与情感张力铁律", "placeholder": "拒绝低智雌竞与恋爱脑，确保每章事业打脸与关系升温双向咬合。"},
        },
        "forbidden_tropes": ["种马收后宫", "莫欺少年穷", "男频血浆刷怪系统"],
        "seed_placeholder": "选填补充：想写重生换亲、和离独美还是与冷面权臣双强拉扯？留空可直接按确诊方向生成！",
        "offline_pool": {
            "heroes": ["姜拂衣", "沈青禾", "谢明昭"],
            "places": ["定北侯府退婚正厅", "京城朱雀坊御赐药肆", "流放北境官道驿站"],
            "foes": ["算计嫁妆的伪善世子", "抢亲攀高枝的庶妹", "暗中夺爵的恶毒继母"],
            "fast_titles": [
                "重生换亲嫁冷面权臣，前夫跪在雪地悔红眼",
                "和离拿回百万嫁妆后，我成了京城第一女首富",
                "抄家前搬空仇人库房，我带满门忠烈杀回京",
            ],
            "classic_titles": ["错诏", "凤阙算盘", "玉阶逢春"],
            "default_gf": "前世十年先知记忆与铁腕账本手腕（精准预判朝局变故与宅门阴谋，步步截胡资源、借力打力翻盘）",
        },
    },
    {
        "id": "古言种田",
        "label": "古言种田",
        "group": "古言·种田",
        "channel": "female",
        "tagline": "农门逃荒 · 古代美食 · 医妃基建 · 锦鲤致富 · 烟火发家",
        "sub_genres": [
            "荒年逃荒囤货基建", "古代美食小食肆发家", "医毒农女悬壶致富", "女户招赘当家作主",
            "分家断亲农门首富", "锦鲤气运旺全家科举", "穿越古代开百货连锁", "海岛渔村古代赶海",
            "流放边荒种田建城", "山野药膳茶坊慢生活",
        ],
        "golden_fingers": [
            "现代商超无限补货空间", "灵泉良种百倍增产空间", "顶级非遗古今美食菜谱",
            "随身现代医药箱与医术", "山野珍稀药材寻宝探测眼", "锦鲤好运避灾旺家体质",
            "古代轻工业肥皂玻璃工艺", "跨时空农贸交易货架", "识人断病悬壶圣手直觉",
            "无空间纯靠现代农商智慧发家",
        ],
        "fanqie_title_examples": [
            "《逃荒荒年：我靠现代商超空间带全村顿顿吃肉》",
            "《穿成农门恶毒长嫂，我靠摆摊美食成京城首富》",
            "《分家后，我靠灵泉良种把破茅屋盖成十里庄园》",
        ],
        "classic_title_examples": ["《山野小食肆》", "《青禾农庄》", "《春风渡荒年》"],
        "direction_axes": [
            "方向 1【逃荒囤货/荒年基建发家流】：旱灾战乱逃荒路，女主凭现代超市空间与清醒决断护全家杀出绝境、开荒建庄园。",
            "方向 2【古代美食/小食肆逆袭首富流】：果断摆脱极品宗族分家单干，靠一口现代烟火美食从小摊做到御赐天下第一楼。",
            "方向 3【医农双绝/女户当家温馨爽流】：不靠依附男人，靠高产良种、药膳医术与手艺带着弟弟妹妹与忠犬猎户把日子过得红红火火。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 古代乡野/逃荒背景与家境困局", "placeholder": "荒年逃荒官道、江南水乡小村还是流放荒原？开局一穷二白与极品宗族矛盾是什么？"},
            "core_rules": {"label": "② 搞钱手艺/空间机制与发家路线", "placeholder": "靠什么第一笔营生起家（卤味/药材/良种/玻璃肥皂）？如何一步步买田建庄园成首富？"},
            "factions_and_conflict": {"label": "③ 极品宗族、恶霸乡绅与靠谱靠山", "placeholder": "初期上门打秋风的极品亲戚是谁？忠犬能干的男主与暖心家人如何齐心过日子？"},
            "narrative_iron_rules": {"label": "④ 古代烟火质感与治愈爽感铁律", "placeholder": "写足做菜香气、数铜板银票、盖青砖大瓦房的踏实成就感，温暖又解气！"},
        },
        "forbidden_tropes": ["种马收后宫", "莫欺少年穷", "憋屈忍让吸血亲戚"],
        "seed_placeholder": "选填补充：想写荒年逃荒囤货、古代美食食肆还是分家单干农门致富？留空可直接生成！",
        "offline_pool": {
            "heroes": ["林清禾", "沈春棠", "苏知微"],
            "places": ["大旱灾年青石村破草屋", "江南运河码头早点摊", "北境流放荒原开垦地"],
            "foes": ["想卖女主换彩礼的极品大伯", "恶意抬价断货的恶霸粮商", "眼红泼脏水的势利村妇"],
            "fast_titles": [
                "逃荒荒年：手握商超空间，我带全家吃香喝辣",
                "分家断亲后，我靠一口美食做成京城第一女首富",
                "农门医女：从三间破瓦房干到十里良田庄园",
            ],
            "classic_titles": ["青禾小食肆", "荒年春风", "锦绣田园"],
            "default_gf": "现代商超补货空间与顶级美食医术手艺（绝境荒年衣食无忧，靠烟火美味与巧手商道把穷乡僻壤经营成世外桃源）",
        },
    },
    {
        "id": "现言豪门",
        "label": "现言豪门",
        "group": "现言·职场",
        "channel": "female",
        "tagline": "清醒独美 · 双强拉扯 · 顶级马甲 · 破镜重圆 · 商战并购",
        "sub_genres": [
            "清醒独美搞事业", "京圈双强极限拉扯", "顶级行业掉马甲", "离婚追妻火葬场",
            "协议闪婚先婚后爱", "真千金断亲不伺候", "投行商战宿敌并购", "破镜重圆酸涩拉扯",
            "姐弟恋年下忠犬", "豪门继承权女掌权人",
        ],
        "golden_fingers": [
            "顶级行业神隐大佬马甲库", "预知梦避坑止损指南", "百亿离婚/止损资产包",
            "资本并购与商战风控直觉", "微表情谎言洞察力", "顶级科研/设计天赋壁垒",
            "京圈隐秘人脉情报网", "协议脱身反杀渣男契约", "重生提前抄底核心股权",
            "无外挂清醒人间富贵花",
        ],
        "fanqie_title_examples": [
            "《离婚分走百亿后，我的顶级大佬马甲全掉了》",
            "《闪婚京圈冷面掌权人，前任在酒会跪求回头》",
            "《清醒真千金不伺候了，专心搞事业成行业神话》",
        ],
        "classic_title_examples": ["《并购案里的前任》", "《失控合约》", "《偏偏招惹》"],
        "direction_axes": [
            "方向 1【清醒退场/顶级马甲掉马爽流】：干脆甩掉偏心豪门或渣男，回归科研/投行/设计顶级身份，一路用实力打肿所有人脸。",
            "方向 2【双强宿敌/商业并购极限拉扯流】：职场对手被迫协议合作，嘴硬心软、势均力敌、暗潮汹涌的成年人情感推拉。",
            "方向 3【预知止损/真千金反手买断豪门流】：提前看破联姻陷阱，反向布局吃下家族核心股权独美登顶。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 现代都市圈层与行业舞台", "placeholder": "投行、科研、法政还是顶豪圈？女主开局的事业坐标与情感处境是什么？"},
            "core_rules": {"label": "② 女主独立底牌与事业爽点线", "placeholder": "女主的核心专业能力、隐藏马甲或资本筹码如何撑起高光打脸？"},
            "factions_and_conflict": {"label": "③ 偏心渣亲/竞品与核心CP张力", "placeholder": "渣前任/绿茶对照组如何衬托女主清醒？男主与女主的宿命反差与唯一偏爱是什么？"},
            "narrative_iron_rules": {"label": "④ 拒绝油腻霸总与工业糖精铁律", "placeholder": "保证女主独立有尊严，感情推拉藏在微动作与潜台词里。"},
        },
        "forbidden_tropes": ["种马收后宫", "油腻爹味强迫", "莫欺少年穷", "男频刷怪面板"],
        "seed_placeholder": "选填补充：想写离婚掉马搞事业，还是双强宿敌极限拉扯？留空可直接按确诊方向生成！",
        "offline_pool": {
            "heroes": ["许清禾", "姜知微", "沈知意"],
            "places": ["陆家嘴顶级投行会议室", "京圈慈善晚宴拍卖厅", "国际建筑设计峰会现场"],
            "foes": ["偏心眼豪门未婚夫", "抄袭作品的绿茶对手", "妄图吞并股权的家族叔伯"],
            "fast_titles": [
                "离婚分走百亿资产后，我的顶级马甲捂不住了",
                "真千金拒认偏心豪门，转身成了资本幕后掌权人",
                "退婚当天，京圈太子爷带着十亿并购案来撑腰",
            ],
            "classic_titles": ["并购案里的前任", "失控合约", "偏偏招惹"],
            "default_gf": "顶级行业隐藏马甲与资本操盘手腕（看似低调退让，实为业内神隐首席，一出山便让所有轻视者高攀不起）",
        },
    },
    {
        "id": "青春职场",
        "label": "青春职场",
        "group": "现言·职场",
        "channel": "female",
        "tagline": "娱乐圈逆袭 · 校园学霸救赎 · 恋综爆红 · 律政医疗精英 · 暗恋成真",
        "sub_genres": [
            "娱乐圈全网黑逆袭顶流", "清醒发疯恋综爆红", "校园学霸双向救赎", "青梅竹马暗恋成真",
            "律政医疗投行精英双强", "重生高考改写人生", "金牌经纪人/导演捧红顶流", "非遗国风设计师出圈",
            "电竞女队冠军逆袭", "都市合租烟火慢恋",
        ],
        "golden_fingers": [
            "娱乐圈全网黑反转热搜体质", "影后级共情共鸣演技光环", "重生十年爆款剧本与热歌记忆",
            "学霸过目不忘与思维导图脑", "弹幕观众实时风向晴雨表", "金牌制作人星探慧眼",
            "直球发疯怼人必爆金句buff", "顶级专业技能熟练度面板", "重返高三错题全解先知",
            "无外挂真实实力与细腻情感张力",
        ],
        "fanqie_title_examples": [
            "《恋综发疯后，全网黑糊咖靠清醒语录爆红了》",
            "《重返高三：甩开PUA学渣，我考上清北惊艳全场》",
            "《退圈转型金牌导演，昔日踩我的资本全来求戏》",
        ],
        "classic_title_examples": ["《盛夏白瓷》", "《玫瑰法庭》", "《顶流诞生记》"],
        "direction_axes": [
            "方向 1【娱乐圈/恋综清醒发疯爆红流】：拒绝内耗与公司压榨，在直播恋综里直球拆穿绿茶和虚伪影帝，凭硬作品和真实性格圈粉全网。",
            "方向 2【重返校园/学霸救赎逆袭流】：重回高三或大学时代，彻底戒掉卑微讨好，一路拿奖学金考名校，与真正珍惜她的少年双向奔赴。",
            "方向 3【律政医疗职场专业双强流】：在法庭、手术台或金融一线用顶级专业能力打硬仗，与势均力敌的搭档在职场交锋中彼此心动。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 校园/娱乐圈/职场核心舞台", "placeholder": "高三重点班、顶流恋综直播间还是红圈律所？女主开局面临什么全网黑或职场打压？"},
            "core_rules": {"label": "② 实力翻盘底牌与高光名场面", "placeholder": "女主靠什么演技、作品、专业案子或学霸成绩完成一次次惊艳打脸？"},
            "factions_and_conflict": {"label": "③ 资本/绿茶对照组与心动CP线", "placeholder": "拉踩买通稿的对家是谁？男主与女主的反差萌、默契扶持或久别重逢拉扯点是什么？"},
            "narrative_iron_rules": {"label": "④ 鲜活网感与青春细腻质感铁律", "placeholder": "弹幕/职场对话鲜活真实不悬浮，拒绝降智雌竞与工业糖精！"},
        },
        "forbidden_tropes": ["种马收后宫", "莫欺少年穷", "油腻爹味强迫", "无脑恋爱脑放弃事业"],
        "seed_placeholder": "选填补充：想写恋综清醒发疯爆红、重返高三学霸逆袭还是律政医疗双强职场？留空可直接生成！",
        "offline_pool": {
            "heroes": ["林知夏", "顾南乔", "宋星晚"],
            "places": ["顶流恋综海岛直播别墅", "江城一中高三冲刺考场", "红圈律所顶级并购谈判厅"],
            "foes": ["疯狂买黑通稿的绿茶小花", "压榨艺人的无良经纪总监", "抢夺案源的傲慢合伙人"],
            "fast_titles": [
                "全网黑上恋综躺平发疯，我成了内娱活人顶流",
                "重返高三不舔校草了，我靠竞赛保送清北爆红",
                "被雪藏三年后，我靠一部电影成内娱顶级导演",
            ],
            "classic_titles": ["盛夏白瓷", "红圈交锋", "星河入戏"],
            "default_gf": "影后级共情演技与清醒直球反套路体质（面对黑幕与拉踩不内耗、当场凭硬核实力与金句反杀圈粉全网）",
        },
    },
    {
        "id": "穿书自救",
        "label": "穿书自救",
        "group": "穿书·年代·读心",
        "channel": "female",
        "tagline": "穿成恶毒女配 · 炮灰摆烂独美 · 改写剧情 · 救赎反派 · 手撕剧本",
        "sub_genres": [
            "穿成早死原配独美", "恶毒女配摆烂返利", "炮灰手撕原著剧本", "救赎黑化美强惨反派",
            "穿成反派大佬恶毒后妈", "原著女主觉醒拒绝虐恋", "穿进修仙文炮灰大师姐", "穿进年代文炮灰对照组",
            "给原著剧情批注改命", "带反派全家集体上岸",
        ],
        "golden_fingers": [
            "原书剧情批注改命笔", "恶女摆烂反套路返利", "关键节点弹幕剧透眼",
            "协议脱身好感清零契", "原著全本剧情先知记忆", "反派黑化值实时晴雨表",
            "拒绝走剧情违约暴富系统", "改写角色命运功德商城", "炮灰保命光环与真话卡",
            "无系统纯靠清醒脑子手撕剧本",
        ],
        "fanqie_title_examples": [
            "《穿成早死原配，我揣百亿赡养费独美气疯男女主》",
            "《恶毒女配拒绝走剧情后，全家反派都来抱大腿》",
            "《穿书自救：我改了原著一个字，反派连夜宠上天》",
        ],
        "classic_title_examples": ["《拒绝当炮灰》", "《改命批注》", "《反派自救指南》"],
        "direction_axes": [
            "方向 1【早死原配/摆烂拿钱独美流】：坚决不按原著当垫脚石，签完离婚协议揣钱躺平，反倒越摆烂越爽。",
            "方向 2【手撕原著剧情/改命批注流】：直接篡改原书关键节点，把原男女主的算计全反弹回去。",
            "方向 3【反派同盟/双向救赎掀桌流】：精准识别原著里同样被坑死的狠辣大反派，联手掀翻原著剧情线。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 原著狗血剧本与炮灰死局", "placeholder": "女主穿进了什么书？按原剧情自己还有几天就会被坑死或净身出户？"},
            "core_rules": {"label": "② 脱身保命法则与反套路金手指", "placeholder": "怎么打破原著剧情强修正力？摆烂/改字/剧透如何换来真金白银与生机？"},
            "factions_and_conflict": {"label": "③ 原著主角团与反派大佬博弈", "placeholder": "原男女主的算计是什么？原本冷血的大反派为何对女主彻底改观？"},
            "narrative_iron_rules": {"label": "④ 清醒幽默与打脸反转铁律", "placeholder": "女主拒绝恋爱脑，保持轻快吐槽网感与密集反转爽感。"},
        },
        "forbidden_tropes": ["种马收后宫", "莫欺少年穷", "男频血浆打怪"],
        "seed_placeholder": "选填补充：穿成哪种炮灰女配或原配？想走摆烂独美还是手撕剧本？留空可直接生成！",
        "offline_pool": {
            "heroes": ["林清月", "苏知许", "温栀"],
            "places": ["豪门离婚签字现场", "原著订婚宴后台", "反派大佬私人庄园"],
            "foes": ["虚伪白莲原女主", "眼里只有白月光的原男主", "煽风点火的势利闺蜜"],
            "fast_titles": [
                "穿成早死原配，我拿百亿抚养费独美气疯男主",
                "穿书炮灰拒绝走剧情，反手把反派养成顶级靠山",
                "恶毒女配摆烂后，原著所有剧情全崩坏了",
            ],
            "classic_titles": ["拒绝当炮灰", "原著批注", "恶女独美"],
            "default_gf": "原书剧情批注改命笔（熟知原著全本伏笔与陷阱，每天可改写一处关键细节把必死炮灰剧本翻成顶配赢家）",
        },
    },
    {
        "id": "年代致富",
        "label": "年代致富",
        "group": "穿书·年代·读心",
        "channel": "female",
        "tagline": "七零八零重生 · 赶海囤货 · 随军大院 · 知青高考 · 实业女强",
        "sub_genres": [
            "八零赶海摆摊首富", "七零随军大院逆袭", "灵泉空间带全家吃肉", "知青考大学返城翻盘",
            "分家单干美食服装连锁", "八零女厂长实业兴家", "重生踢渣男嫁硬汉军官", "年代文对照组炮灰翻身",
            "海岛随军温馨养娃", "九零南下深圳创业女王",
        ],
        "golden_fingers": [
            "灵泉百货无限囤货空间", "赶海山货寻宝探测眼", "年代供销社跨时空交易",
            "顶级厨艺裁缝致富手艺", "四十年商业先知记忆", "药膳医术悬壶致富",
            "未来服装爆款设计图鉴", "年代每日捡漏风口情报", "随身保鲜物资储物柜",
            "无空间纯靠清醒脑子与年代先知",
        ],
        "fanqie_title_examples": [
            "《重返1982：踹掉渣男后我靠赶海成渔村首富》",
            "《七零随军：娇软知青靠灵泉空间带全家吃肉》",
            "《八零大院：我摆摊卖卤味干成全国连锁老板》",
        ],
        "classic_title_examples": ["《八零渔村致富记》", "《春风渡大院》", "《山野食肆小掌柜》"],
        "direction_axes": [
            "方向 1【重生撕婚/赶海创业首富流】：重返八零当场撕毁吸血婚约，凭赶海探宝与超前商机承包码头、买房建厂成万元户。",
            "方向 2【七零随军/大院烟火护短流】：带灵泉好手艺随军大院，把小日子过得红红火火，冷面硬汉老公一路宠爆护短。",
            "方向 3【分家单干/美食服装连锁流】：果断摆脱吸血婆家，凭拿手绝活从小推车做到全国连锁品牌，让极品悔断肠。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 年代背景与生活烟火舞台", "placeholder": "70/80年代的渔村、大院还是县城供销社？当时的物价票据与时代红利是什么？"},
            "core_rules": {"label": "② 致富手艺/空间机制与搞钱路线", "placeholder": "第一桶金怎么赚（赶海/卤味/服装厂/倒腾物资）？怎么一步步做到万元户、大老板？"},
            "factions_and_conflict": {"label": "③ 极品吸血亲戚与硬汉忠犬靠山", "placeholder": "开局逼婚占便宜的极品是谁？靠谱家人与护短硬汉男主如何并肩过日子？"},
            "narrative_iron_rules": {"label": "④ 年代烟火气与踏实爽感铁律", "placeholder": "多写食物香气、数钞票细节与真实时代变迁，爽感温暖治愈。"},
        },
        "forbidden_tropes": ["种马收后宫", "莫欺少年穷", "玄幻修仙升级"],
        "seed_placeholder": "选填补充：想写七零随军大院还是八零赶海摆摊创业？留空可直接按确诊方向生成！",
        "offline_pool": {
            "heroes": ["林向晚", "苏红梅", "周小满"],
            "places": ["1982浙东红星渔村滩涂", "七零军区家属大院", "八零县城国营供销社"],
            "foes": ["逼卖房凑彩礼的吸血婆家", "造谣眼红的极品大嫂", "吃软饭的渣男未婚夫"],
            "fast_titles": [
                "重返1982：踹掉渣男后我靠赶海成首富",
                "七零随军大院：我靠灵泉空间带全家顿顿吃肉",
                "八零摆摊致富：极品亲戚悔哭，硬汉老公宠上天",
            ],
            "classic_titles": ["八零渔村致富记", "大院烟火春风", "红星小食肆"],
            "default_gf": "随身灵泉与赶海寻宝视野（退潮滩涂下的野生大黄鱼、鲍鱼与沉船老物件一眼看穿，带着家人踏实暴富）",
        },
    },
    {
        "id": "读心团宠",
        "label": "读心团宠",
        "group": "穿书·年代·读心",
        "channel": "female",
        "tagline": "全家偷听心声 · 吃瓜剧透 · 满朝读心 · 奶团福宝 · 团宠翻盘",
        "sub_genres": [
            "全家偷听豪门吃瓜", "满朝文武听见心声", "奶团福宝带全家改命", "吃瓜系统团宠躺赢",
            "修仙宗门全员听见小师妹心声", "满门忠烈听心声避死劫", "娱乐圈直播偷听吃瓜", "反派全家偷听我剧透",
            "年代大院萌宝心声报喜", "皇室全员偷听公主心声",
        ],
        "golden_fingers": [
            "全家偷听吃瓜吐槽心声", "满朝文武听见心声剧透", "实时吃瓜爆料雷达系统",
            "锦鲤气运团宠福星光环", "反派全员觉醒洗白光环", "弹幕吐槽变现百宝商城",
            "全员结局剧本实时查阅器", "听见心声好感度暴涨buff", "动物植物八卦传声筒",
            "吃瓜震惊值兑换绝世珍宝",
        ],
        "fanqie_title_examples": [
            "《全家偷听我心声，炮灰真千金成了团宠》",
            "《满朝文武偷听我吃瓜心声，皇帝连夜抄了奸臣家》",
            "《我只想躺平吃瓜，全豪门听见心声全员觉醒了》",
        ],
        "classic_title_examples": ["《满门忠烈听我心声》", "《豪门吃瓜实录》", "《今天也在心里剧透》"],
        "direction_axes": [
            "方向 1【豪门认亲/全家读心觉醒流】：真千金表面乖巧吃瓜、心里疯狂剧透绿茶假千金与渣男真面目，全家听见后连夜清醒宠她上天。",
            "方向 2【古言朝堂/满朝文武吃瓜流】：小官之女上朝/赴宴心里疯狂爆料满朝秘辛，皇帝与忠臣听见后步步扫清奸佞。",
            "方向 3【炮灰满门/心声改命团宠流】：满门炮灰即将被团灭，靠偷听主角内心吐槽避开全部死劫，反手走上人生巅峰。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 读心触发舞台与原定炮灰危机", "placeholder": "豪门认亲宴还是古代金銮殿？女主和家人原本面临什么悲惨坑局？"},
            "core_rules": {"label": "② 心声泄露范围与吃瓜爆笑机制", "placeholder": "谁能听见女主心声（全家/皇帝/反派）？女主为何迟迟没发现，从而制造顶级喜剧反差？"},
            "factions_and_conflict": {"label": "③ 虚伪渣反派与全员护短团宠组", "placeholder": "有哪些绿茶/奸臣等着被心声扒皮？原本冷漠的家人听完心声后如何大型真香护短？"},
            "narrative_iron_rules": {"label": "④ 爆笑吃瓜与甜爽节奏铁律", "placeholder": "每章必有高能吃瓜瓜田+家人憋笑听心声打脸名场面，全程零憋屈！"},
        },
        "forbidden_tropes": ["种马收后宫", "血腥男频刷怪", "憋屈虐主"],
        "seed_placeholder": "选填补充：想写现代豪门全家读心，还是古代满朝文武听心声吃瓜？留空可直接生成！",
        "offline_pool": {
            "heroes": ["姜糖", "许知夏", "沈绵绵"],
            "places": ["京城顶豪认亲宴大厅", "大乾紫宸殿早朝", "侯府老夫人寿宴正厅"],
            "foes": ["暗中下毒的绿茶假千金", "吃绝户的虚伪渣未婚夫", "勾结敌国的伪善奸臣"],
            "fast_titles": [
                "全家偷听我心声，炮灰真千金成了豪门团宠",
                "满朝文武听我心声吃瓜，皇帝连夜抄了奸臣家",
                "穿成炮灰只想摆烂，全家听见剧透全员觉醒了",
            ],
            "classic_titles": ["满门听我心声", "吃瓜剧透日记", "心声改命"],
            "default_gf": "吃瓜吐槽心声泄露（女主以为自己只在心里疯狂剧透全员结局和八卦，殊不知亲人与大佬全能清清楚楚听见她的心声）",
        },
    },
    {
        "id": "快穿攻略",
        "label": "快穿攻略",
        "group": "快穿·女强·幻想",
        "channel": "female",
        "tagline": "万渣朝凰 · 虐渣逆袭 · 无CP大女主 · 小世界改命 · 影视快穿",
        "sub_genres": [
            "万渣朝凰爽文虐渣", "满级大佬退休快穿", "无CP宿主专注事业", "拯救小世界美强惨",
            "影视剧女配快穿改命", "帮炮灰原主逆袭复仇", "切片宿命男主跨界重逢", "快穿基建当女帝首富",
            "宫斗宅斗年代轮番爽", "反套路气哭系统快穿",
        ],
        "golden_fingers": [
            "快穿满级大佬全能技能库", "虐渣爽感功德积分商城", "小世界时间静止脱离卡",
            "气运剥夺与功德金光", "原主记忆一键读取仪", "真话药剂与因果反噬符",
            "跨世界储物随身小空间", "渣男悔恨值变现面板", "无系统高维灵魂自主穿梭",
            "原世界影视剧情全知记忆",
        ],
        "fanqie_title_examples": [
            "《快穿：满级大佬专替炮灰手撕所有渣男剧本》",
            "《快穿虐渣：宿主她不按套路出牌，气哭系统》",
            "《快穿局第一卷王退休后，每个小世界都成首富》",
        ],
        "classic_title_examples": ["《万渣朝凰》式快穿", "《快穿之女配逆袭》", "《星海任务者》"],
        "direction_axes": [
            "方向 1【满级大佬降维虐渣流】：每个小世界开局都是极品死局，满级女主干脆利落打脸渣男白莲、拿回人生高光。",
            "方向 2【无CP事业女王快穿流】：拒绝一切恋爱脑支线，跨古今未来搞科研、当女帝、成首富，爽感直冲天灵盖。",
            "方向 3【切片宿命/影视意难平改命流】：每个小世界改写炮灰命运与意难平，揭开时空局背后深层羁绊。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 快穿局/时空锚点与任务规则", "placeholder": "女主为何绑定快穿任务？任务结算、功德值与脱离小世界的规则是什么？"},
            "core_rules": {"label": "② 首个小世界原主执念与死局", "placeholder": "第 1 个小世界是什么题材（如年代/豪门/古代/影视）？原主最痛的遗憾与必须打脸的对象是谁？"},
            "factions_and_conflict": {"label": "③ 渣男白莲对照组与高维主线", "placeholder": "除了小世界虐渣，快穿局背后或灵魂碎片隐藏着什么贯穿全书的终极大悬念？"},
            "narrative_iron_rules": {"label": "④ 快节奏换地图与爽点闭环铁律", "placeholder": "每个小世界控制在精炼篇幅内完成彻底爽感收束，无缝切入下一世界。"},
        },
        "forbidden_tropes": ["种马收后宫", "莫欺少年穷", "憋屈忍让渣男"],
        "seed_placeholder": "选填补充：第一个快穿小世界想打脸哪种剧本？留空可直接按确诊方向生成！",
        "offline_pool": {
            "heroes": ["苏晚宁", "顾清欢", "谢云舒"],
            "places": ["时空快穿局任务大厅", "首世界·真假千金订婚宴", "首世界·冷宫废后殿"],
            "foes": ["吃绝户的凤凰男未婚夫", "抢功劳的白莲表妹", "偏心愚孝的极品家人"],
            "fast_titles": [
                "快穿：满级大佬专替炮灰手撕所有渣男剧本",
                "快穿虐渣：她拒绝恋爱脑，每个世界都登顶巅峰",
                "快穿局第一女王休假，反手把极品剧本全掀翻",
            ],
            "classic_titles": ["万界逆袭局", "炮灰改命录", "星海快穿者"],
            "default_gf": "快穿满级大佬技能库与虐渣商城（跨世界继承顶级医术、武艺、商战等满级技能，完成原主执念即刻兑换逆天道具）",
        },
    },
    {
        "id": "女强修仙",
        "label": "女强修仙",
        "group": "快穿·女强·幻想",
        "channel": "female",
        "tagline": "无CP大道独行 · 退宗剑修 · 小师妹卷王 · 丹阵神兽 · 女帝证道",
        "sub_genres": [
            "无CP剑修大道独行", "退宗断情卷哭全仙门", "被夺灵根反杀复仇", "丹器符阵全能灵植",
            "契约神兽团魂修仙", "疯批师门欢乐养成", "穿成修仙文炮灰大师姐", "魔尊女帝霸气争霸",
            "凡人女修稳健长生", "玄门算命捉鬼大佬",
        ],
        "golden_fingers": [
            "混沌剑骨百倍悟性面板", "上古灵植丹道随身空间", "契约神兽无限进化图鉴",
            "卷王修行熟练度破限面板", "因果瞳术看破虚妄破绽", "玄门功德捉鬼算命罗盘",
            "夺回气运反噬天骄印", "上古剑尊残魂秘传传承", "宗门气运养成团魂祭坛",
            "无外挂纯粹坚韧剑心证道",
        ],
        "fanqie_title_examples": [
            "《小师妹她拒当恋爱脑，一剑斩碎全宗门飞升路》",
            "《退宗后，被夺灵根的我靠混沌剑骨杀成仙界第一》",
            "《全家偏心白莲师妹？我转身拜入疯批剑峰卷哭仙界》",
        ],
        "classic_title_examples": ["《大道独行》", "《一剑霜寒》", "《青梧问道》"],
        "direction_axes": [
            "方向 1【退宗断情/卷王剑修无CP流】：果断斩断吸血师门与白眼狼师兄，拜入破落疯批宗门一心卷修为，大比一剑惊天下。",
            "方向 2【丹器符阵/神兽团魂群像流】：手握上古灵植空间与神兽幼崽，和沙雕护短新同门一起横扫秘境、成长为仙界第一女尊。",
            "方向 3【凡人女修长生/玄门捉鬼大佬流】：心志如铁不攀附任何人，凭稳健算计与玄门秘术镇压妖魔、证道长生。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 仙界宗门生态与退宗/破局切口", "placeholder": "九大仙门还是玄门现代？女主开局被旧师门夺灵根或陷害的处境是什么？"},
            "core_rules": {"label": "② 剑道/丹阵境界与修炼成长线", "placeholder": "女主的核心修为阶梯、灵植空间或剑道顿悟机制如何稳步晋升？"},
            "factions_and_conflict": {"label": "③ 偏心旧师门/强敌与护短新同门", "placeholder": "昔日打压女主的偏心师尊师兄是谁？新宗门伙伴如何并肩高燃成长？"},
            "narrative_iron_rules": {"label": "④ 纯粹女强格局与无降智铁律", "placeholder": "女主心智坚韧、不靠男性施舍破局，格局与战力同步起飞！"},
        },
        "forbidden_tropes": ["恋爱脑依附男主", "低智雌竞", "油腻爹味说教"],
        "seed_placeholder": "选填补充：想写退宗剑修女强无CP、疯批新师门团魂还是现代玄门算命大佬？留空可直接生成！",
        "offline_pool": {
            "heroes": ["叶明霜", "沈昭宁", "黎青梧"],
            "places": ["太玄宗试剑石坪", "苍梧界落魄疯批剑峰", "上古秘境剑冢入口"],
            "foes": ["偏心夺灵根的旧师尊", "虚伪抢机缘的团宠小师妹", "觊觎道骨的仙门圣子"],
            "fast_titles": [
                "退宗后，被夺灵根的我靠混沌剑骨斩碎仙门",
                "小师妹拒当垫脚石，卷成修仙界第一剑尊",
                "玄门老祖下山：直播算命捉鬼全网跪求保命",
            ],
            "classic_titles": ["一剑问大道", "霜寒仙途", "青梧剑尊"],
            "default_gf": "混沌剑骨顿悟面板（斩断内耗一心问道，观摩任何剑招或阵法皆可瞬息悟透破绽并推演更高阶杀招）",
        },
    },
    {
        "id": "无限规则",
        "label": "无限规则",
        "group": "快穿·女强·幻想",
        "channel": "female",
        "tagline": "女频梦魇无限流 · 规则怪谈大佬 · 诡异民宿 · 末日囤货大女主",
        "sub_genres": [
            "女频梦魇直播无限流", "冷艳大佬通关规则怪谈", "诡异民宿/酒店经营流", "惊悚逃生卡牌智斗",
            "末日天灾百亿囤货大女主", "公路列车求生女强", "死亡副本双强联手", "NPC诡异反被女主收服",
            "无CP高智商无限求生", "污染废土安全屋基建",
        ],
        "golden_fingers": [
            "无限副本诡秘SSR卡牌库", "红字污染规则勘误视界", "无限储物百亿末日囤货空间",
            "诡异民宿/安全屋无限升级", "死亡回档三次复盘机会", "诡异BOSS好感度强控印",
            "直播打赏兑换保命神道具", "万物隐藏线索高亮提示眼", "概念级免疫必杀反制符",
            "无外挂绝对冷静高智商推理",
        ],
        "fanqie_title_examples": [
            "《无限副本：别人尖叫逃命，冷面女王把BOSS气哭》",
            "《末日天灾囤货百亿，我在安全屋里炫火锅看渣男冻哭》",
            "《规则怪谈：满级大佬靠开诡异民宿成副本之主》",
        ],
        "classic_title_examples": ["《欢迎进入梦魇直播间》式女强", "《红字公寓》", "《末日安全屋》"],
        "direction_axes": [
            "方向 1【梦魇无限流/规则怪谈冷艳控场流】：清醒狠辣大女主误入高危惊悚副本，别人尖叫她专拆规则漏洞反杀诡异考官。",
            "方向 2【末日天灾百亿囤货安全屋流】：重生回极寒/酸雨/丧尸末日倒计时，疯狂囤满物资打造堡垒安全屋，爽度拉满绝不圣母。",
            "方向 3【诡异民宿基建/双强悬疑逃生流】：把恐怖副本经营成自己的地盘，与势均力敌的神秘大佬在生死边缘并肩博弈。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 无限副本/怪谈/末日倒计时舞台", "placeholder": "梦魇直播副本、规则怪谈公寓还是天灾末日前七天？首轮致命危机是什么？"},
            "core_rules": {"label": "② 通关规则/卡牌技能与生存法则", "placeholder": "副本守则漏洞、卡牌技能或安全屋升级机制如何运转？女主怎么建立绝对先手？"},
            "factions_and_conflict": {"label": "③ 诡异BOSS/人性恶人与可靠盟友", "placeholder": "除了恐怖怪物，还有哪些背后捅刀的玩家或自私极品？谁是值得托付的强强搭档？"},
            "narrative_iron_rules": {"label": "④ 惊悚窒息感与大女主飒爽铁律", "placeholder": "逻辑自洽、绝不圣母拖后腿，在高压惊悚氛围中把智斗反杀写得酣畅淋漓！"},
        },
        "forbidden_tropes": ["恋爱脑拖累逃生", "种马收后宫", "男频油腻说教", "圣母放过害人队友"],
        "seed_placeholder": "选填补充：想写女频梦魇无限流、规则怪谈大佬还是天灾末日囤货安全屋？留空可直接生成！",
        "offline_pool": {
            "heroes": ["谢知微", "沈烬霜", "许南枝"],
            "places": ["梦魇404号午夜诡异公寓", "极寒天灾前七天私人堡垒", "猩红游轮逃生甲板"],
            "foes": ["篡改守则的微笑诡异管家", "企图推女主挡刀的自私队友", "高维逃生游戏红衣考官"],
            "fast_titles": [
                "无限流：别人逃命哭爹喊娘，她反手收服副本BOSS",
                "天灾末日：我囤百亿物资造堡垒，渣男在雪地冻哭",
                "规则怪谈：冷艳大佬一眼看穿伪规则，气疯全场诡异",
            ],
            "classic_titles": ["梦魇逃生指南", "零号安全屋", "猩红游轮守则"],
            "default_gf": "诡秘SSR卡牌与规则勘误视界（能识破副本隐藏陷阱与伪规则，抽卡合成反制诡异BOSS的绝杀底牌）",
        },
    },
    {
        "id": "悬疑救赎",
        "label": "悬疑救赎",
        "group": "快穿·女强·幻想",
        "channel": "female",
        "tagline": "双强探案 · 时间循环 · 微表情共感 · 古代女仵作 · 双向救赎",
        "sub_genres": [
            "都市刑侦双强探案", "死亡时间循环破局", "古代女法医查悬案", "犯罪心理侧写追凶",
            "暗黑悬疑双向救赎", "民国奇案侦探搭档", "法医鉴证硬核断案", "失忆密室逃脱揭秘",
            "连环奇案单元剧", "枕边人悬疑反转",
        ],
        "golden_fingers": [
            "死亡时间循环回溯", "现场微表情共感视界", "凶案物证记忆拼图",
            "古今法医验尸绝学", "犯罪心理侧写推演脑", "触摸遗物回溯三秒残影",
            "谎言心跳频率敏锐听觉", "古籍奇案法医学全录", "双强搭档绝对默契直觉",
            "无外挂硬核双强刑侦推理",
        ],
        "fanqie_title_examples": [
            "《第7次死亡循环，我终于揪出枕边真凶》",
            "《微表情侧写师：凶手说谎的瞬间，我看穿全部真相》",
            "《大宋女仵作：一具枯骨掀翻京城十年冤案》",
        ],
        "classic_title_examples": ["《暴雨夜证词》", "《第七次循环》", "《长安女仵作》"],
        "direction_axes": [
            "方向 1【死亡循环/高能反转求生流】：困在命案发生的同一天不断重启，凭每次带回的细节拼出幕后真凶反杀脱困。",
            "方向 2【微表情侧写/双强探案救赎流】：冷敏女侧写师与沉稳刑警搭档连破奇案，在深渊边界彼此照亮、互相救赎。",
            "方向 3【古代女法医/悬案翻盘流】：凭借硬核验尸物证打破封建偏见，连破奇案并查明家族十年灭门真相。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 悬疑案发舞台与首案核心死局", "placeholder": "现代雨夜都市还是古代京兆府？第 1 起核心命案的诡异现场与时间压力是什么？"},
            "core_rules": {"label": "② 推理线索链与特殊感知/循环机制", "placeholder": "女主如何公平发现常人忽略的物证或循环规律，确保推理滴水不漏？"},
            "factions_and_conflict": {"label": "③ 幕后连环凶手与双强搭档羁绊", "placeholder": "贯穿全书的幕后黑手是谁？男女主如何从互相试探走向生死托付？"},
            "narrative_iron_rules": {"label": "④ 悬疑张力与情感克制铁律", "placeholder": "案情硬核、不降智、感情线在生死并肩中自然升温不喧宾夺主。"},
        },
        "forbidden_tropes": ["恋爱脑耽误查案", "油腻霸总强制爱", "种马后宫"],
        "seed_placeholder": "选填补充：想写现代刑侦侧写、时间循环还是古代女仵作？留空可直接按确诊方向生成！",
        "offline_pool": {
            "heroes": ["林未央", "宋知微", "沈清晏"],
            "places": ["暴雨停电的江畔旧洋楼", "市局刑侦重案侧写室", "长安大理寺验尸房"],
            "foes": ["伪装完美的连环高智商凶手", "掩盖旧案的幕后保护伞", "制造密室假象的共犯"],
            "fast_titles": [
                "第七次时间循环，我亲手撕开完美凶手的伪装",
                "侧写师：他撒谎眨眼那秒，我已经锁死凶案真相",
                "女仵作断案：一具无名枯骨撕开京城十年黑幕",
            ],
            "classic_titles": ["第七次循环", "无声侧写", "长安女仵作"],
            "default_gf": "微表情与凶案物证共感视界（触碰关键证物或审讯凶手时可精准捕捉异常情绪裂隙与逻辑破绽，还原真相链条）",
        },
    },
    {
        "id": "星际幻想",
        "label": "星际幻想",
        "group": "快穿·女强·幻想",
        "channel": "female",
        "tagline": "星际机甲军校 · 兽世种田基建 · 西幻恶女魔法 · 哨向治愈 · 赛博废土",
        "sub_genres": [
            "星际军校机甲单兵女强", "远古兽世种田基建团宠", "西幻魔法学院恶女逆袭", "星际SSS级向导精神安抚",
            "赛博废土自然植物治愈", "星际美食直播爆红全宇宙", "星海女指挥官征战虫族", "西幻公爵府先婚后爱",
            "机械师手搓神级机甲", "人鱼/龙族星际奇幻救赎",
        ],
        "golden_fingers": [
            "SSS级精神力与机甲超频天赋", "星际古地球美食与自然植物图鉴", "神级机甲设计修理解析眼",
            "远古兽世现代基建科技树", "全系元素亲和魔法天赋", "哨向精神海域深层净化力",
            "星际黑市寻宝与废料修复炉", "西幻原著恶女剧本先知记忆", "星网全宇宙直播情绪值商城",
            "无外挂纯粹铁血军校单兵实力",
        ],
        "fanqie_title_examples": [
            "《星际军校：废柴垃圾星少女手搓神级机甲杀穿联赛》",
            "《穿到星际卖古地球美食，全宇宙元帅排队求加餐》",
            "《废土植物治愈师：别人拼命净化污染，我种出森林》",
        ],
        "classic_title_examples": ["《星海第一机甲师》", "《苍穹哨向》", "《黑玫瑰魔法学院》"],
        "direction_axes": [
            "方向 1【星际军校/机甲单兵热血女强流】：垃圾星出身的穷困天才考入帝国第一军校，手搓魔改机甲横扫星际联赛、击溃虫族阴谋。",
            "方向 2【星际美食/自然治愈降维爆红流】：穿进只有营养液的污染星际，靠古地球真美食或自然绿植治愈精神暴动大佬、风靡全宇宙。",
            "方向 3【西幻恶女魔法/兽世种田基建流】：逆转西幻恶女炮灰命运登顶大魔导师，或在远古兽世带部落盖城池搞基建过上红火日子。",
        ],
        "foundation_pillars": {
            "era_and_stage": {"label": "① 星际联邦/西幻/兽世大舞台", "placeholder": "帝国军校、污染废土、魔法学院还是远古兽世？女主开局面临什么底层困局？"},
            "core_rules": {"label": "② 精神力机甲/魔法/治愈成长体系", "placeholder": "SSS级精神力、机甲制造、古地球自然治愈还是元素魔法如何一路封神？"},
            "factions_and_conflict": {"label": "③ 虫族异兽/权贵世家与并肩战友", "placeholder": "星际皇室世家、虫族母巢或学院傲慢对手是谁？谁和女主强强联手燃爆全场？"},
            "narrative_iron_rules": {"label": "④ 宏大幻想画面感与爽感铁律", "placeholder": "兼顾机甲轰鸣/魔法绚烂/美食香气与大女主飒爽格局，绝不沦为依附型恋爱文！"},
        },
        "forbidden_tropes": ["恋爱脑依附强权", "低智雌竞", "种马后宫"],
        "seed_placeholder": "选填补充：想写星际军校机甲女强、星际古地球美食、西幻魔法恶女还是兽世种田？留空可直接生成！",
        "offline_pool": {
            "heroes": ["林星澜", "沈灼华", "顾未晞"],
            "places": ["帝国第一军校废品机甲库", "第七污染废土绿洲前哨", "黑玫瑰皇家魔法学院考场"],
            "foes": ["克扣补助的世家傲慢校董", "虎视眈眈的星海虫族女皇", "企图构陷女主的贵族继承人"],
            "fast_titles": [
                "星际军校：垃圾星少女手搓神级机甲杀穿全联邦",
                "星际自然治愈师：我用一锅火锅安抚了暴走元帅",
                "西幻恶女拒走炮灰剧情，反手成大陆最年轻法圣",
            ],
            "classic_titles": ["星海第一单兵", "废土绿洲", "玫瑰与魔导"],
            "default_gf": "SSS级精神力与神级机甲解析天赋（垃圾废料随手魔改成顶级机甲，战场单兵战力与精神安抚双满级）",
        },
    },
]

_GENRE_CHARTER_BY_ID: dict[str, dict[str, Any]] = {item["id"]: item for item in GENRE_CHARTER_MATRIX}

# ==================== v46 全品类热度分×推荐分双榜排优 × 实时风口雷达 × 同核防跑偏死锁 ====================
_TREND_RADAR_LOCK = threading.Lock()

# 28 大一等题材基准分（热度分 heat, 推荐分 rec），叠加各平台实时亲和度偏置后严格降序排榜
_GENRE_BASE_SCORES: dict[str, tuple[int, int]] = {
    # 男频 16 大类
    "诸天无限": (94, 94),
    "玄幻修仙": (94, 93),
    "都市异能": (93, 93),
    "系统脑洞": (92, 93),
    "历史权谋": (92, 93),
    "年代重生": (92, 92),
    "影视同人": (91, 92),
    "诡道克系": (91, 92),
    "都市神豪": (91, 90),
    "科幻末世": (90, 91),
    "规则怪谈": (90, 90),
    "仙侠洪荒": (90, 90),
    "奇幻领主": (89, 90),
    "都市日常": (89, 90),
    "游戏轻小说": (89, 89),
    "军事谍战": (88, 89),
    # 女频 12 大类
    "穿书自救": (94, 94),
    "年代致富": (93, 93),
    "古言宅斗": (93, 93),
    "女强修仙": (92, 93),
    "读心团宠": (92, 91),
    "无限规则": (91, 92),
    "古言种田": (91, 91),
    "现言豪门": (91, 90),
    "快穿攻略": (90, 91),
    "悬疑救赎": (90, 91),
    "星际幻想": (90, 91),
    "青春职场": (89, 90),
}

_PLATFORM_GENRE_BOOSTS: dict[str, dict[str, tuple[int, int]]] = {
    "fanqie": {
        # 男频：番茄重强脑洞、高武异能、诸天无限、年代、神豪、怪谈
        "系统脑洞": (6, 5), "都市异能": (5, 5), "诸天无限": (4, 4), "年代重生": (4, 4),
        "都市神豪": (5, 4), "规则怪谈": (4, 4), "科幻末世": (3, 3), "影视同人": (3, 3),
        "历史权谋": (2, 2), "玄幻修仙": (2, 2), "都市日常": (2, 1), "诡道克系": (1, 1),
        # 女频：番茄重年代致富、读心团宠、穿书、现言豪门、种田宅斗
        "年代致富": (5, 5), "读心团宠": (6, 5), "穿书自救": (4, 4), "现言豪门": (4, 4),
        "古言种田": (4, 3), "古言宅斗": (3, 3), "快穿攻略": (3, 2), "女强修仙": (2, 2),
        "无限规则": (2, 2),
    },
    "qidian": {
        # 男频：起点重玄幻修仙、诸天无限、历史权谋、诡道克系、仙侠洪荒、奇幻领主
        "玄幻修仙": (4, 5), "诸天无限": (4, 4), "历史权谋": (5, 5), "诡道克系": (5, 6),
        "仙侠洪荒": (4, 4), "奇幻领主": (4, 4), "科幻末世": (3, 4), "都市日常": (3, 3),
        "影视同人": (3, 3), "游戏轻小说": (3, 3), "年代重生": (2, 2), "军事谍战": (2, 2),
        # 女频：起点女频重女强修仙、古言宅斗、无限规则、悬疑救赎、星际幻想
        "女强修仙": (6, 5), "古言宅斗": (4, 4), "无限规则": (5, 4), "悬疑救赎": (4, 4),
        "穿书自救": (3, 3), "古言种田": (3, 3), "星际幻想": (3, 4),
    },
    "jinjiang": {
        # 女频：晋江重穿书自救、无限规则、星际幻想、悬疑救赎、女强修仙、青春职场
        "穿书自救": (4, 4), "无限规则": (6, 6), "星际幻想": (6, 5), "悬疑救赎": (5, 5),
        "女强修仙": (5, 5), "青春职场": (5, 5), "古言宅斗": (3, 3), "快穿攻略": (3, 3),
        "古言种田": (2, 3), "年代致富": (2, 2),
        # 男频兼容
        "诡道克系": (4, 4), "诸天无限": (3, 3), "历史权谋": (3, 3), "游戏轻小说": (3, 3),
    },
    "qimao": {
        # 男频：七猫重都市神豪、年代重生、历史权谋、都市异能、系统脑洞、玄幻修仙
        "都市神豪": (7, 7), "年代重生": (6, 6), "历史权谋": (5, 5), "都市异能": (4, 4),
        "系统脑洞": (4, 3), "玄幻修仙": (3, 3), "诸天无限": (3, 2), "军事谍战": (3, 2),
        # 女频：七猫重古言宅斗、年代致富、古言种田、现言豪门、读心团宠
        "古言宅斗": (5, 5), "年代致富": (5, 5), "古言种田": (5, 5), "现言豪门": (5, 5),
        "读心团宠": (4, 3), "穿书自救": (3, 3),
    },
    "feilu": {
        # 男频：飞卢重影视同人、诸天无限、系统脑洞、游戏轻小说、奇幻领主、仙侠洪荒
        "影视同人": (7, 6), "诸天无限": (4, 4), "系统脑洞": (6, 5), "游戏轻小说": (6, 5),
        "奇幻领主": (5, 5), "仙侠洪荒": (5, 5), "都市异能": (4, 3), "科幻末世": (3, 3),
        # 女频兼容
        "快穿攻略": (6, 6), "读心团宠": (5, 4), "穿书自救": (4, 4), "星际幻想": (4, 4),
    },
}

_PLATFORM_KEYWORD_BOOSTS: dict[str, tuple[tuple[str, int, int], ...]] = {
    "fanqie": (
        ("长生", 2, 2), ("情报", 3, 3), ("词条", 3, 3), ("脑洞", 3, 2), ("神豪", 3, 2),
        ("囤货", 3, 3), ("赶山", 3, 2), ("规则", 2, 2), ("面板", 2, 2), ("倒爷", 3, 2),
        ("两界门", 2, 2), ("同时穿越", 3, 3), ("返现", 2, 2), ("心声", 3, 3), ("摆烂", 2, 2),
        ("挂机", 2, 2), ("直播", 2, 2), ("弹幕", 2, 2),
    ),
    "qidian": (
        ("长生", 3, 3), ("影视", 2, 2), ("诸天", 2, 2), ("熟练度", 3, 3), ("诡", 3, 3),
        ("权谋", 3, 3), ("工业", 2, 3), ("两界", 2, 3), ("巫师", 2, 3), ("领主", 2, 2),
        ("幕后", 3, 3), ("百世", 3, 3), ("模拟器", 2, 3), ("凡人", 2, 3), ("科举", 2, 2),
        ("因果", 2, 3),
    ),
    "jinjiang": (
        ("无限", 3, 3), ("穿书", 3, 3), ("星际", 3, 3), ("救赎", 3, 3), ("宿敌", 3, 3),
        ("清醒", 2, 3), ("摆烂", 3, 3), ("悬疑", 3, 3), ("无CP", 2, 3), ("机甲", 2, 3),
        ("非遗", 2, 3), ("弹幕", 3, 2), ("恶女", 2, 3), ("马甲", 2, 2),
    ),
    "qimao": (
        ("年代", 3, 3), ("神豪", 3, 3), ("宅斗", 3, 3), ("种田", 3, 3), ("赶海", 3, 2),
        ("鉴宝", 3, 3), ("医毒", 3, 3), ("发家", 3, 3), ("空间", 2, 3), ("离婚", 2, 2),
        ("退婚", 2, 2), ("军工", 2, 2), ("实业", 2, 3),
    ),
    "feilu": (
        ("影视", 3, 3), ("动漫", 3, 3), ("满级", 3, 3), ("悟性", 3, 3), ("聊天群", 3, 3),
        ("百倍", 3, 3), ("洪荒", 3, 3), ("全民", 3, 3), ("同人", 3, 3), ("同时穿越", 3, 3),
        ("暴击", 3, 2), ("无敌", 2, 2), ("领主", 2, 2),
    ),
}

# 28 大题材 2026 当季热门实时风口波次（未配 AI 模型或离线刷新时立即可用；已配模型时优先由规划大模型实时研判）
_CURATED_2026_TREND_WAVES: dict[str, dict[str, Any]] = {
    "诸天无限": {
        "summary": "2026 诸天赛道正从旧主神任务转向「自由慢穿长生 + 跨界时空锚点 + 影视武侠仙侠连穿收割底蕴」。",
        "sub_genres": [
            {"name": "影视诸天不老长生慢穿", "heat_score": 99, "rec_score": 99, "reason": "自由遍历经典影视与武侠年代、熬死敌手沉淀万年底蕴，2026 跨平台最稳爆款"},
            {"name": "无主神诸天时空旅人", "heat_score": 99, "rec_score": 98, "reason": "零抹杀束缚、按兴趣自选世界线切入，爽点丝滑且长线格局极高"},
            {"name": "百世分身诸天共修", "heat_score": 98, "rec_score": 98, "reason": "多个世界线同步开挂、修为词条实时汇总，高频节奏零水字"},
        ],
        "golden_fingers": [
            {"name": "诸天长生锚点时空灯", "heat_score": 99, "rec_score": 99, "reason": "可自由定标影视/仙侠世界往返，长生不老并永久固化各世修为底蕴"},
            {"name": "万界时空因果拓印碑", "heat_score": 99, "rec_score": 98, "reason": "游历一个世界即可拓印绝学、法则或工业技术带入下个世界降维打击"},
            {"name": "百世分身实时共享道果", "heat_score": 98, "rec_score": 98, "reason": "同时在多个诸天世界发育，悟性、功法与资源一键互通叠加"},
        ],
    },
    "影视同人": {
        "summary": "2026 影视动漫同人最吃香「改写原著意难平 + 多剧融合大世界 + 满级悟性提前截胡机缘」。",
        "sub_genres": [
            {"name": "多剧融合影视大世界", "heat_score": 99, "rec_score": 98, "reason": "把多部高人气影视角色放进同一张大地图互动，脑洞密度和讨论度拉满"},
            {"name": "经典港综武侠截胡改命", "heat_score": 99, "rec_score": 98, "reason": "开局精准弥补观众意难平、提前收割名场面机缘，评论区天然高互动"},
            {"name": "动漫诸天满级悟性破局", "heat_score": 98, "rec_score": 97, "reason": "自带极速推演能力重塑原作力量天花板，前十章爆发力极强"},
        ],
        "golden_fingers": [
            {"name": "影视剧情线偏离收益榜", "heat_score": 99, "rec_score": 99, "reason": "每改写一处原著遗憾或截胡名场面，立刻爆出对应词条与修为奖励"},
            {"name": "全剧人物隐藏属性透视", "heat_score": 99, "rec_score": 98, "reason": "一眼看穿角色好感、隐藏底牌与即将触发的剧情死劫，降维掌控全场"},
            {"name": "跨剧场技能无损融合炉", "heat_score": 98, "rec_score": 97, "reason": "把武侠内功、港片枪术、科幻装备跨作品融合成全新神技"},
        ],
    },
    "历史权谋": {
        "summary": "2026 历史穿越爆发点集中在「边军小卒造反争霸 + 现代工业军工降维 + 高智商幕后执棋」。",
        "sub_genres": [
            {"name": "乱世边军手搓火器争霸", "heat_score": 99, "rec_score": 99, "reason": "绝境开局 + 军工科技碾压 + 热血建功，男频全平台通吃的硬核爽文"},
            {"name": "大明/大唐现代实业改命", "heat_score": 99, "rec_score": 98, "reason": "精准切入王朝转折节点，从盐铁玻璃到蒸汽铁甲一路掀翻旧门阀"},
            {"name": "布衣寒门幕后掌权朝堂", "heat_score": 98, "rec_score": 98, "reason": "以情报网与阳谋撬动帝王心术，爽感扎实耐读"},
        ],
        "golden_fingers": [
            {"name": "跨时空军工工艺蓝图库", "heat_score": 99, "rec_score": 99, "reason": "按时代资源自动拆解土法炼钢、燧发枪与高产农作步骤，落地即碾压"},
            {"name": "乱世每日三条密谍情报", "heat_score": 99, "rec_score": 98, "reason": "提前洞悉敌军埋伏、朝堂政变与灾荒粮价，步步抢占先手"},
            {"name": "民心声望爆兵招贤录", "heat_score": 98, "rec_score": 97, "reason": "治下百姓安居乐业即反哺粮草与精兵词条，种田争霸双线起飞"},
        ],
    },
    "年代重生": {
        "summary": "2026 男频年代赛道领跑「70/80东北赶山渔猎致富 + 重生90实业军工腾飞 + 每日年代情报」。",
        "sub_genres": [
            {"name": "重回78深山赶山打猎发家", "heat_score": 99, "rec_score": 99, "reason": "野味烟火气、寻宝拾珍与宠妻护家结合，番茄七猫转化率断层领跑"},
            {"name": "重生90制造业芯片逆袭", "heat_score": 99, "rec_score": 98, "reason": "踩准改开风口从倒腾小作坊做到民族重工巨头，情怀与爽点双满"},
            {"name": "海岛渔村赶海寻宝暴富", "heat_score": 98, "rec_score": 98, "reason": "大海寻珍、台风抢货与造船远洋，画面感强节奏舒爽"},
        ],
        "golden_fingers": [
            {"name": "年代每日三条致富情报", "heat_score": 99, "rec_score": 99, "reason": "每天刷新深山老参方位、黑市差价与未来风口，绝不空军"},
            {"name": "山林海货寻珍透视雷达", "heat_score": 99, "rec_score": 98, "reason": "百米内珍稀药材、大货鱼群与沉船老物件清晰标注品质价值"},
            {"name": "随身保鲜百亩空间仓", "heat_score": 98, "rec_score": 97, "reason": "打猎赶海物资无限保鲜倒卖，轻松跨季错峰暴赚第一桶金"},
        ],
    },
    "玄幻修仙": {
        "summary": "2026 玄幻修仙风口锁定「长生苟道熟练度肝帝 + 词条掠夺合成 + 百世轮回模拟器」。",
        "sub_genres": [
            {"name": "长生苟道熟练度肝成仙帝", "heat_score": 99, "rec_score": 99, "reason": "不装逼不送头、每门基础功法肝到破限质变，起点番茄双榜长青王"},
            {"name": "词条掠夺合成万法修仙", "heat_score": 99, "rec_score": 98, "reason": "击杀妖兽或收徒即可提取红色神级词条，成长反馈极度直观"},
            {"name": "百世重开修仙模拟器", "heat_score": 98, "rec_score": 98, "reason": "每世尝试不同宗门与道途、保留最高道果重开，脑洞与爽感兼具"},
        ],
        "golden_fingers": [
            {"name": "万物功法破限熟练度面板", "heat_score": 99, "rec_score": 99, "reason": "哪怕最烂的吐纳术刷满熟练度都能进化为太古仙经，稳扎稳打极爽"},
            {"name": "红金词条掠夺融合炉", "heat_score": 99, "rec_score": 98, "reason": "剥离强敌天赋与灵脉词条自由拼装升级，战力滚雪球停不下来"},
            {"name": "长生不死岁月道果碑", "heat_score": 98, "rec_score": 98, "reason": "寿元无限且每度过一甲子随机觉醒一项无上神通，熬死所有天骄"},
        ],
    },
    "仙侠洪荒": {
        "summary": "2026 仙侠洪荒最热「洪荒悟性逆天开局证道 + 封神西游截胡机缘 + 打造幕后神话天庭」。",
        "sub_genres": [
            {"name": "洪荒悟性逆天一念创仙法", "heat_score": 99, "rec_score": 99, "reason": "开局观摩开天余韵或道祖讲道直接自创无上大道，节奏极燃"},
            {"name": "截教小师弟暗中改写封神", "heat_score": 99, "rec_score": 98, "reason": "熟知封神量劫时间线、布局翻盘圣人算计，读者代入感拉满"},
            {"name": "凡间炼气士幕后缔造天庭", "heat_score": 98, "rec_score": 97, "reason": "低魔世界一步步升格神道香火、敕封诸神，格局宏大"},
        ],
        "golden_fingers": [
            {"name": "洪荒满级悟性推演道台", "heat_score": 99, "rec_score": 99, "reason": "观星辰雷霆即可顿悟先天神通，所有残缺秘典一眼补全"},
            {"name": "先天灵宝词条点化图录", "heat_score": 99, "rec_score": 98, "reason": "普通法宝经手即可洗练升级为先天至宝，量产镇教神器"},
            {"name": "封神量劫因果避祸金册", "heat_score": 98, "rec_score": 97, "reason": "实时预警圣人算计与劫气走向，专挑天大机缘截胡"},
        ],
    },
    "奇幻领主": {
        "summary": "2026 奇幻西幻领主强推「全民领主无限暴兵进化 + 硬核巫师芯片解析 + 第四天灾玩家种田」。",
        "sub_genres": [
            {"name": "全民领主兵种无限进化", "heat_score": 99, "rec_score": 99, "reason": "开局垃圾领地靠唯一隐藏天赋把普通兵种进化成神明军团，爽点密集"},
            {"name": "硬核巫师芯片推演真理", "heat_score": 99, "rec_score": 98, "reason": "科学方法解析魔药、血脉与位面战争，起点长线高订王牌"},
            {"name": "异界领主召唤第四天灾", "heat_score": 98, "rec_score": 98, "reason": "把地球沙雕玩家当免费苦力搞基建打国战，笑点与爽点双开花"},
        ],
        "golden_fingers": [
            {"name": "兵种词条百倍暴击进化巢", "heat_score": 99, "rec_score": 99, "reason": "每天产出并无限合成高阶神话兵种，一人成军横扫诸国"},
            {"name": "真理巫师全息算力芯片", "heat_score": 99, "rec_score": 98, "reason": "零失误推演魔药配方、解析敌方禁咒弱点，稳健碾压"},
            {"name": "跨位面玩家召唤基建终端", "heat_score": 98, "rec_score": 97, "reason": "发布任务驱动不死玩家昼夜爆肝盖城开荒，躺着收割帝国红利"},
        ],
    },
    "都市异能": {
        "summary": "2026 都市高武异能核心风口「高武校考觉醒唯一神级异能 + 序列超凡隐藏大佬 + 每日异能情报」。",
        "sub_genres": [
            {"name": "高武觉醒垃圾天赋无限进化", "heat_score": 99, "rec_score": 99, "reason": "开局测出 F 级遭嘲讽，实则隐藏唯一 SSS 进化规则，前五章爽感拉满"},
            {"name": "都市灵气复苏序列成神", "heat_score": 99, "rec_score": 98, "reason": "现代都市与超凡序列碰撞，夜巡斩诡、守护人境，燃点极高"},
            {"name": "全球高武加点肝穿万族", "heat_score": 98, "rec_score": 98, "reason": "击杀凶兽无限掉落属性点，武道一力破万法直爽不憋屈"},
        ],
        "golden_fingers": [
            {"name": "异能词条无限融合升级树", "heat_score": 99, "rec_score": 99, "reason": "把看似鸡肋的低阶异能无限拼装进化为概念级神明权柄"},
            {"name": "全城高武隐藏机缘情报眼", "heat_score": 99, "rec_score": 98, "reason": "每日刷新秘境裂缝坐标、凶兽弱点与黑市捡漏异宝"},
            {"name": "气血武技24小时自动挂机", "heat_score": 98, "rec_score": 97, "reason": "睡觉吃饭也在疯狂涨气血、破武技极限，轻松领跑同代天骄"},
        ],
    },
    "都市神豪": {
        "summary": "2026 都市神豪告别无脑撒钱，全面升级为「每日财经情报捡漏 + 消费反哺实业黑科技 + 低调鉴宝神豪」。",
        "sub_genres": [
            {"name": "每日三条财经神级情报", "heat_score": 99, "rec_score": 99, "reason": "从精准抄底、古玩捡漏到截胡商业并购，逻辑顺滑且爽感爆棚"},
            {"name": "消费返现打造科技帝国", "heat_score": 99, "rec_score": 98, "reason": "花钱解锁黑科技与实体产业链，格局大、不低俗、长线极其耐写"},
            {"name": "神级鉴宝寻宝低调神豪", "heat_score": 98, "rec_score": 97, "reason": "古玩市场、海外拍卖行一路捡漏国宝，自带知识装逼爽感"},
        ],
        "golden_fingers": [
            {"name": "每日三条商业精准情报", "heat_score": 99, "rec_score": 99, "reason": "覆盖股市异动、古玩漏网之鱼与竞品底牌，稳稳把钱装进口袋"},
            {"name": "万物真实估值与年份透视", "heat_score": 99, "rec_score": 98, "reason": "一眼看破赝品骗局与隐藏亿元珍宝，鉴宝赌石百发百中"},
            {"name": "十倍实业研发返利面板", "heat_score": 98, "rec_score": 97, "reason": "砸钱做硬核科研立刻返现十倍并加速技术突破，爽感高级"},
        ],
    },
    "都市日常": {
        "summary": "2026 都市文娱/职业日常最热「硬核行业神级手感 + 烟火美食/手作治愈破圈 + 乐子文娱降维」。",
        "sub_genres": [
            {"name": "神级职业日常卷哭全行业", "heat_score": 99, "rec_score": 98, "reason": "医生/法医/大厨/非遗匠人凭逆天专业实力碾压同行，真实有质感"},
            {"name": "全网爆火神级文娱制作人", "heat_score": 99, "rec_score": 98, "reason": "搬运重构经典影视音乐与爆款游戏，弹幕与全网热搜爽感足"},
            {"name": "山野小院烟火美食治愈流", "heat_score": 98, "rec_score": 97, "reason": "轻松解压、各路大佬排队打卡，读者黏性极高"},
        ],
        "golden_fingers": [
            {"name": "全行业宗师熟练度面板", "heat_score": 99, "rec_score": 99, "reason": "厨艺、医术、剪辑、演奏练一次涨一次经验，直抵人类天花板"},
            {"name": "全网爆款口碑雷达眼", "heat_score": 99, "rec_score": 98, "reason": "实时预判观众嗨点与舆论风口，每一部作品上线即屠榜"},
            {"name": "神级手感与完美配方图鉴", "heat_score": 98, "rec_score": 97, "reason": "食材火候或工艺微差一目了然，出手即是满级艺术品"},
        ],
    },
    "系统脑洞": {
        "summary": "2026 系统脑洞赛道大热「反套路系统卡BUG + 概念级抽象法则 + 反向亏钱反而成首富」。",
        "sub_genres": [
            {"name": "反套路狂卡系统BUG成神", "heat_score": 99, "rec_score": 99, "reason": "主角智商碾压系统规则、疯狂套娃白嫖奖励，笑点与爽点炸裂"},
            {"name": "抽象概念级神豪/无敌规则", "heat_score": 99, "rec_score": 98, "reason": "设定一句话就能让读者秒懂上头，番茄前十章完读神技"},
            {"name": "反向亏钱结果成了世界巨头", "heat_score": 98, "rec_score": 98, "reason": "越想摆烂亏光越被迪化下属带飞，喜剧反差永不过时"},
        ],
        "golden_fingers": [
            {"name": "万物规则词条改写弹窗", "heat_score": 99, "rec_score": 99, "reason": "每日可微调一个现实物品或事件的概念词条，脑洞空间无限大"},
            {"name": "反套路卡BUG无限套娃系统", "heat_score": 99, "rec_score": 98, "reason": "专门钻系统漏洞触发百倍补偿礼包，越玩越离谱越爽"},
            {"name": "全员迪化脑补信仰增幅器", "heat_score": 98, "rec_score": 97, "reason": "路人和对手脑补主角越深不可测，主角实力就真的成真兑现"},
        ],
    },
    "诡道克系": {
        "summary": "2026 诡道克系最火「中式民俗诡道修仙 + 理性收容基金会 + 幕后编造旧日神话」。",
        "sub_genres": [
            {"name": "中式民俗诡道吞诡成仙", "heat_score": 99, "rec_score": 99, "reason": "纸人、傩戏、走阴与硬核反杀结合，氛围诡谲但主角绝不憋屈"},
            {"name": "异常收容所理性猎诡官", "heat_score": 99, "rec_score": 98, "reason": "把不可名状的克系怪物装进档案室量化利用，硬核酷感十足"},
            {"name": "以疯治疯民俗禁忌破局", "heat_score": 98, "rec_score": 98, "reason": "比诡异更冷静狠辣的主角反手把邪神当燃料炼化，爽感炸裂"},
        ],
        "golden_fingers": [
            {"name": "诡异法则剖析与炼化炉", "heat_score": 99, "rec_score": 99, "reason": "直接看穿诡物杀人规律并将其炼化成无副作用本命诡器"},
            {"name": "绝对理智免疫污染锚点", "heat_score": 99, "rec_score": 98, "reason": "免疫一切精神掉 SAN 侵蚀，别人疯魔我把邪神当经验包刷"},
            {"name": "民俗百诡图鉴收容册", "heat_score": 98, "rec_score": 97, "reason": "每收容一只诡异即可调动其专属规则领域，越打手牌越恐怖"},
        ],
    },
    "规则怪谈": {
        "summary": "2026 规则怪谈升级方向「国运怪谈直播反套路通关 + 弹幕提示看破伪规则 + 反客为主当怪谈BOSS」。",
        "sub_genres": [
            {"name": "国运怪谈反套路卡死规则", "heat_score": 99, "rec_score": 99, "reason": "别人战战兢兢找生路，主角利用逻辑漏洞把诡异BOSS逼到自闭"},
            {"name": "全网直播微恐推理怪谈", "heat_score": 99, "rec_score": 98, "reason": "现实弹幕互动 + 步步惊心规则破译，节奏紧绷爽点密集"},
            {"name": "怪谈副本幕后规则改写者", "heat_score": 98, "rec_score": 97, "reason": "不仅能找出红蓝真假规则，还能亲手涂改纸条反杀污染体"},
        ],
        "golden_fingers": [
            {"name": "规则真伪红蓝批注视界", "heat_score": 99, "rec_score": 99, "reason": "纸条上哪句是生路、哪句是致命陷阱与隐藏漏洞一眼高亮标出"},
            {"name": "规则漏洞一次改写橡皮擦", "heat_score": 99, "rec_score": 98, "reason": "每个副本可精准删改关键一字，瞬间把必死杀局变成反杀神局"},
            {"name": "死亡回档三次复盘沙盘", "heat_score": 98, "rec_score": 97, "reason": "关键选择前可推演死局线索，用绝对信息差零伤通关"},
        ],
    },
    "科幻末世": {
        "summary": "2026 科幻末世爆款集中「极寒/暴雨末世囤货建避难所 + 移动房车/列车废土进化 + 机甲星海争霸」。",
        "sub_genres": [
            {"name": "废土移动列车无限升级", "heat_score": 99, "rec_score": 99, "reason": "全人类公路/列车求生，主角不断魔改升级钢铁巨兽，爽感极强"},
            {"name": "天灾末世百亿囤货堡垒", "heat_score": 99, "rec_score": 98, "reason": "重生提前一个月囤满物资打造顶级地下堡垒，末日降临降维碾压"},
            {"name": "星海舰队机械飞升争霸", "heat_score": 98, "rec_score": 98, "reason": "从一颗垃圾废星手搓纳米机械军团打穿银河帝国，科幻硬核燃"},
        ],
        "golden_fingers": [
            {"name": "避难所/载具无限模块化升级", "heat_score": 99, "rec_score": 99, "reason": "吞噬废铁丧尸晶核即可把房车/堡垒一步步升级成歼星移动要塞"},
            {"name": "末世每日空投资源坐标仪", "heat_score": 99, "rec_score": 98, "reason": "精准锁定高阶变异体弱点与未被搜刮的秘密军工地堡"},
            {"name": "无限保鲜空间与黑科技蓝图", "heat_score": 98, "rec_score": 97, "reason": "囤货不腐并随灾难升级解锁核聚变温室与外骨骼装甲"},
        ],
    },
    "游戏轻小说": {
        "summary": "2026 游戏轻小说爆火「第四天灾当游戏策划 + 带着全服NPC数据穿进游戏开服前 + 休闲日常无敌吐槽」。",
        "sub_genres": [
            {"name": "穿成开服前隐藏BOSS收割玩家", "heat_score": 99, "rec_score": 99, "reason": "利用十年前世版本攻略抢占神级任务线，把亿万玩家当工具人"},
            {"name": "全民转职隐藏概念神职", "heat_score": 99, "rec_score": 98, "reason": "看似生活副职实则叠加神级词条，越级单刷神话秘境震撼全服"},
            {"name": "异界轻喜剧全员迪化冒险", "heat_score": 98, "rec_score": 97, "reason": "人设鲜活、吐槽丝滑、反差感强，二次元年轻读者最买单"},
        ],
        "golden_fingers": [
            {"name": "全版本隐藏彩蛋与攻略图鉴", "heat_score": 99, "rec_score": 99, "reason": "全地图隐藏宝箱、未公开职业进阶与 BOSS 机制全掌握"},
            {"name": "副职词条百倍暴击强化台", "heat_score": 99, "rec_score": 98, "reason": "随手锻造或附魔必出神话级稀有词条，全服大佬排队跪求"},
            {"name": "玩家任务面板自由发布权限", "heat_score": 98, "rec_score": 97, "reason": "向第四天灾发布悬赏换取经验抽成与稀有材料，躺赢全服"},
        ],
    },
    "军事谍战": {
        "summary": "2026 军事谍战最受欢迎「民国潜伏情报反杀 + 现代军工研发强国 + 抗战兵王特种破袭」。",
        "sub_genres": [
            {"name": "民国谍战每日密电截获", "heat_score": 99, "rec_score": 99, "reason": "步步惊心的潜伏智斗 + 提前洞悉敌特暗杀名单，高燃反转不断"},
            {"name": "现代军工院士手搓六代黑科技", "heat_score": 99, "rec_score": 98, "reason": "从卡脖子难题突破到震撼全球阅兵场，大国重器爽感拉满"},
            {"name": "烽火抗战特种兵王逆转战局", "heat_score": 98, "rec_score": 97, "reason": "以小股精锐奇袭敌后军火库、精准斩首，铁血痛快"},
        ],
        "golden_fingers": [
            {"name": "每日一条绝密电报截获雷达", "heat_score": 99, "rec_score": 99, "reason": "精准锁定内鬼身份、敌军调动与伏击坐标，步步抢先布局"},
            {"name": "大国重工全套工程图纸库", "heat_score": 99, "rec_score": 98, "reason": "按现有工业条件给出最优材料替代与量产工艺，加速科技跃迁"},
            {"name": "战场态势鹰眼微操视野", "heat_score": 98, "rec_score": 97, "reason": "百米级地形火力点与狙击风偏实时推演，绝境次次零伤翻盘"},
        ],
    },
    # 女频 12 大类
    "古言宅斗": {
        "summary": "2026 古言宅斗最吃香「清醒主母和离搞事业 + 换亲对照组成员逆袭 + 双强权臣先婚后爱」。",
        "sub_genres": [
            {"name": "重生换亲嫁权臣打脸对照组", "heat_score": 99, "rec_score": 99, "reason": "开局撕碎白眼狼婚约反嫁冷面权臣，前十章爽感爆发极快"},
            {"name": "清醒主母拿回嫁妆和离掌家", "heat_score": 99, "rec_score": 98, "reason": "不恋爱脑不内耗，账本算盘打得响亮、当场掀翻吸血婆家"},
            {"name": "假千金回京权谋掌凤印", "heat_score": 98, "rec_score": 98, "reason": "宅斗升维朝堂大局观，双强智斗拉扯极有质感"},
        ],
        "golden_fingers": [
            {"name": "前世十年朝堂后宅先知账册", "heat_score": 99, "rec_score": 99, "reason": "提前洞悉政变节点、家产暗账与仇人死穴，次次精准截胡"},
            {"name": "古今商铺账目与人心微表情洞察", "heat_score": 99, "rec_score": 98, "reason": "谁在阳奉阴违、哪笔私产藏匿暗处一眼识破，宅斗百战百胜"},
            {"name": "医毒双绝随身秘药锦囊", "heat_score": 98, "rec_score": 97, "reason": "既能一眼拆穿下毒阴谋，又能救治关键权贵结下过命靠山"},
        ],
    },
    "古言种田": {
        "summary": "2026 古言种田领跑「荒年逃荒百货空间带全家吃肉 + 古代非遗美食小馆爆火 + 科举发家致富」。",
        "sub_genres": [
            {"name": "灾荒逃荒空间囤货带全家逆袭", "heat_score": 99, "rec_score": 99, "reason": "开局绝境逃荒凭空间物资稳住人心、建起世外桃源，爽感极其稳健"},
            {"name": "汴京烟火美食小馆治愈发家", "heat_score": 99, "rec_score": 98, "reason": "市井烟火气 + 美食香气 + 细水长流甜爽，读者追读率极高"},
            {"name": "农门长姐分家致富养状元", "heat_score": 98, "rec_score": 97, "reason": "果断分家断绝极品亲戚、靠制茶织布发家，踏实解压"},
        ],
        "golden_fingers": [
            {"name": "可升级灵泉与现代百货空间", "heat_score": 99, "rec_score": 99, "reason": "改良高产良种、提供应急粮药，灾年别人啃树皮我家顿顿飘香"},
            {"name": "山野珍药寻宝与食谱图鉴", "heat_score": 99, "rec_score": 98, "reason": "上山必采百年灵药、下厨复刻惊艳全城的古今名菜"},
            {"name": "古今供销社跨时空交易窗", "heat_score": 98, "rec_score": 97, "reason": "用古代手工艺换取现代细盐良种与基建工具，快速发家致富"},
        ],
    },
    "现言豪门": {
        "summary": "2026 现言豪门风口转向「清醒千金离婚分家产独美 + 豪门联姻双强试探 + 掉马行业大佬打脸」。",
        "sub_genres": [
            {"name": "清醒千金甩渣男拿百亿独美", "heat_score": 99, "rec_score": 99, "reason": "零委屈零纠缠，开局直接止损搞事业，全网女性读者拍手称快"},
            {"name": "顶级财阀先婚后爱双强拉扯", "heat_score": 99, "rec_score": 98, "reason": "势均力敌的成年人试探、商业联手与偏爱护短，张力拉满"},
            {"name": "真千金满级马甲回归掀翻假名媛", "heat_score": 98, "rec_score": 97, "reason": "不争宠只拿实力打脸，层层掉马带来持续高能爽感"},
        ],
        "golden_fingers": [
            {"name": "顶级行业神隐大佬马甲库", "heat_score": 99, "rec_score": 99, "reason": "首席架构师/神手外科/神秘投资人多重身份逐层揭晓，打脸不重样"},
            {"name": "商业风口与渣男谎言雷达", "heat_score": 99, "rec_score": 98, "reason": "精准识破情感PUA与商业陷阱，反手截胡核心项目身价倍增"},
            {"name": "离婚止损百亿启动资产包", "heat_score": 98, "rec_score": 97, "reason": "彻底斩断内耗关系即可解锁顶级人脉与投行资金，一路起飞"},
        ],
    },
    "青春职场": {
        "summary": "2026 青春职场高口碑风口「整顿职场发疯打工人逆袭 + 恋综/娱乐圈反套路爆红 + 双向暗恋久别重逢」。",
        "sub_genres": [
            {"name": "反内耗打工人整顿职场登顶", "heat_score": 99, "rec_score": 99, "reason": "凭硬核业务能力和高情商反杀画饼上司，当代共鸣极强"},
            {"name": "娱乐圈/恋综清醒人设意外爆红", "heat_score": 99, "rec_score": 98, "reason": "别人演剧本我认真搞钱干饭，反差萌和弹幕热搜笑料百出"},
            {"name": "高岭之花久别重逢极限拉扯", "heat_score": 98, "rec_score": 98, "reason": "细腻克制的情感张力与双向奔赴，晋江高收藏常青树"},
        ],
        "golden_fingers": [
            {"name": "全网舆论弹幕实时剧透眼", "heat_score": 99, "rec_score": 99, "reason": "提前看见黑料陷害与观众嗨点，次次借势反杀冲上热搜第一"},
            {"name": "行业专业技能满级直觉", "heat_score": 99, "rec_score": 98, "reason": "方案、代码、演技或谈判瞬间抓住核心破局点，凭硬实力封神"},
            {"name": "微表情真心话测谎共感", "heat_score": 98, "rec_score": 97, "reason": "职场甩锅画饼还是心动克制一眼看透，进退自如游刃有余"},
        ],
    },
    "穿书自救": {
        "summary": "2026 穿书自救大爆「穿成恶毒女配摆烂吃瓜改命 + 弹幕剧透避坑 + 反派/男主集体反转倒戈」。",
        "sub_genres": [
            {"name": "穿成恶毒炮灰摆烂搞钱改命", "heat_score": 99, "rec_score": 99, "reason": "绝不走原书降智作死剧情，当场掀桌保命搞钱，爽感极强"},
            {"name": "弹幕剧透联手反派掀翻原剧本", "heat_score": 99, "rec_score": 98, "reason": "手握全书剧透和实时弹幕，步步拆穿伪善主角团的阴谋"},
            {"name": "穿书替嫁后全员命运大反转", "heat_score": 98, "rec_score": 98, "reason": "蝴蝶效应救下本该惨死的家族与偏执大佬，感情事业双丰收"},
        ],
        "golden_fingers": [
            {"name": "原书全本剧情批注与弹幕眼", "heat_score": 99, "rec_score": 99, "reason": "关键剧情节点弹出剧透预警与隐藏支线提示，精准避死劫捡大漏"},
            {"name": "恶女摆烂反套路返利系统", "heat_score": 99, "rec_score": 98, "reason": "越拒绝给男女主当垫脚石、越专注独美搞钱，奖励翻倍暴涨"},
            {"name": "反派黑化值实时晴雨表", "heat_score": 98, "rec_score": 97, "reason": "一眼看穿冷面反派情绪阈值，精准顺毛把未来大魔头养成忠犬靠山"},
        ],
    },
    "年代致富": {
        "summary": "2026 女频年代致富霸榜「70/80海岛随军赶海致富 + 撕碎换亲剧本考大学搞厂 + 灵泉空间养崽发家」。",
        "sub_genres": [
            {"name": "七零海岛随军赶海暴富养家", "heat_score": 99, "rec_score": 99, "reason": "海岛赶海、搞水产厂与硬汉宠妻结合，番茄七猫常年霸榜"},
            {"name": "重生八零撕极品考名校建厂", "heat_score": 99, "rec_score": 98, "reason": "踢开凤凰男、踩准改开风口从服装摊做到出口大厂，励志又爽"},
            {"name": "年代知青空间囤货改写全家命运", "heat_score": 98, "rec_score": 98, "reason": "带着百亿物资穿回缺衣少食年代，护住家人一路红火"},
        ],
        "golden_fingers": [
            {"name": "海岛赶海寻宝与灵泉空间仓", "heat_score": 99, "rec_score": 99, "reason": "海货珍珠一找一个准、物资保鲜囤积，轻松赚出年代第一桶金"},
            {"name": "八九十年代财富风口备忘录", "heat_score": 99, "rec_score": 98, "reason": "精准踩中高考、国库券、外贸服装与家电潮，步步踩在时代红利上"},
            {"name": "顶级非遗裁缝/厨艺巧手天赋", "heat_score": 98, "rec_score": 97, "reason": "哪怕白手起家靠一双手艺也能惊艳全城、订单接到手软"},
        ],
    },
    "读心团宠": {
        "summary": "2026 女频读心团宠持续高热「全家/满朝文武偷听吃瓜心声 + 弹幕吃瓜改写炮灰全家死局」。",
        "sub_genres": [
            {"name": "满朝文武偷听小官女吃瓜心声", "heat_score": 99, "rec_score": 99, "reason": "表面乖巧上朝实则心里疯狂剧透贪官大瓜，喜剧反差极度上头"},
            {"name": "全家听见我心声后全员逆袭", "heat_score": 99, "rec_score": 98, "reason": "本该被吸血团灭的炮灰豪门听见女主吐槽瞬间清醒，反杀白眼狼"},
            {"name": "炮灰萌宝带吃瓜系统爆火综艺", "heat_score": 98, "rec_score": 97, "reason": "轻松搞笑无虐点，反派表面装深情心里被扒得底朝天"},
        ],
        "golden_fingers": [
            {"name": "实时全员吃瓜秘辛爆料系统", "heat_score": 99, "rec_score": 99, "reason": "只要靠近人物立刻刷出隐藏大瓜与未来死局，心声泄露直接救全家"},
            {"name": "全家定向可控心声广播", "heat_score": 99, "rec_score": 98, "reason": "精准把关键剧透传给家人和皇帝，合谋演戏把阴谋家坑到怀疑人生"},
            {"name": "锦鲤气运团宠反噬光环", "heat_score": 98, "rec_score": 97, "reason": "谁欺负女主谁当场倒霉现世报，护着女主的人步步升官发财"},
        ],
    },
    "快穿攻略": {
        "summary": "2026 快穿赛道热门「满级大佬无情虐渣打脸 + 拯救各个小世界意难平 + 无CP快穿搞事业登顶」。",
        "sub_genres": [
            {"name": "快穿满级大佬专治各种恋爱脑", "heat_score": 99, "rec_score": 99, "reason": "每个小世界三到十章快刀斩乱麻替原主爽快复仇，节奏极其解压"},
            {"name": "无CP快穿炮灰跨界登顶巅峰", "heat_score": 99, "rec_score": 98, "reason": "古代权臣、末世基地长、星际元帅连环通关，格局越来越大"},
            {"name": "快穿攻略清冷切片宿命重逢", "heat_score": 98, "rec_score": 98, "reason": "每个世界不同身份却藏着同一份深情偏爱，甜虐交织粘性极高"},
        ],
        "golden_fingers": [
            {"name": "快穿百世满级技能继承库", "heat_score": 99, "rec_score": 99, "reason": "上个世界学会的医术、黑客、剑道全部带入下个世界降维虐渣"},
            {"name": "小世界气运剥夺与功德商城", "heat_score": 99, "rec_score": 98, "reason": "打脸伪善主角团即剥夺其违规气运兑换神级道具"},
            {"name": "原主记忆回溯与剧本漏洞镜", "heat_score": 98, "rec_score": 97, "reason": "降临即看清全员阴谋底牌，开局三分钟反手布局翻盘"},
        ],
    },
    "女强修仙": {
        "summary": "2026 女强修仙顶流「无CP卷王小师妹掀翻偏心宗门 + 剑道满级悟性镇压修真界 + 炼丹驭兽双绝」。",
        "sub_genres": [
            {"name": "叛出偏心宗门后小师妹卷成剑尊", "heat_score": 99, "rec_score": 99, "reason": "果断斩断吸血师门、靠硬核天赋与卷王心性杀穿全修真界大比"},
            {"name": "无CP大女主凡人灵根问道长生", "heat_score": 99, "rec_score": 98, "reason": "清醒自立不靠男人、步步踏碎天道规则，起点晋江双口碑神作方向"},
            {"name": "满级丹符阵三绝契约上古神兽", "heat_score": 98, "rec_score": 98, "reason": "手握神兽萌宠与天价神丹，各大宗门排队求合作"},
        ],
        "golden_fingers": [
            {"name": "混沌剑骨百倍悟性演道台", "heat_score": 99, "rec_score": 99, "reason": "看一遍剑意即可悟出更高阶绝杀剑招，同阶无敌越级斩大能"},
            {"name": "上古丹道秘境与神兽进化图录", "heat_score": 99, "rec_score": 98, "reason": "废丹点化成极品神丹、契约灵兽无限返祖觉醒太古血脉"},
            {"name": "宗门大比天道酬勤破限碑", "heat_score": 98, "rec_score": 97, "reason": "每一次挥剑闭关必有十倍反馈，绝无瓶颈卡死"},
        ],
    },
    "无限规则": {
        "summary": "2026 女频无限流领跑「清醒高智商女主戏耍S级副本 + 无限卡牌/道具收藏 + 双强榜一大佬暗中交锋」。",
        "sub_genres": [
            {"name": "高智商女主在无限副本封神", "heat_score": 99, "rec_score": 99, "reason": "冷静拆解死亡规则、反手收编副本NPC，帅气飒爽圈粉无数"},
            {"name": "无限怪谈直播榜一双强博弈", "heat_score": 99, "rec_score": 98, "reason": "副本智斗烧脑 + 榜一榜二势均力敌拉扯，晋江高收藏王牌"},
            {"name": "末日公路求生女强独狼建城", "heat_score": 98, "rec_score": 98, "reason": "物资收集、载具升级与团队博弈紧密咬合，极度耐读"},
        ],
        "golden_fingers": [
            {"name": "无限副本SSR规则卡牌库", "heat_score": 99, "rec_score": 99, "reason": "每通关一次隐藏结局即可抽取概念级道具卡，组合打出神级操作"},
            {"name": "副本隐藏支线与NPC好感透视", "heat_score": 99, "rec_score": 98, "reason": "一眼看穿诡异NPC的执念软肋，用最小代价撬动最高S级通关评价"},
            {"name": "无限空间随身安全屋钥匙", "heat_score": 98, "rec_score": 97, "reason": "副本间休整、藏匿核心战利品并在危急关头反制猎杀者"},
        ],
    },
    "悬疑救赎": {
        "summary": "2026 女频悬疑救赎最火「法医/刑侦女主硬核破奇案 + 古代女仵作查案掌大理寺 + 宿命双强暗黑救赎」。",
        "sub_genres": [
            {"name": "天才女法医硬核连破陈年奇案", "heat_score": 99, "rec_score": 99, "reason": "单元密室案件环环相扣、专业细节扎实，悬疑迷和言情粉通吃"},
            {"name": "大唐/大宋女仵作智破诡案录", "heat_score": 99, "rec_score": 98, "reason": "古风诡案氛围 + 女主清醒断案 + 权臣并肩护航，口碑极稳"},
            {"name": "时间循环倒查真相双向救赎", "heat_score": 98, "rec_score": 98, "reason": "每一次回溯揭开一层惊天反转，情感浓度与悬疑张力双爆表"},
        ],
        "golden_fingers": [
            {"name": "物证微痕重现与验尸拼图眼", "heat_score": 99, "rec_score": 99, "reason": "从一粒尘埃、一道刀痕还原案发真相，绝不冤枉好人也不放过真凶"},
            {"name": "犯罪侧写微表情谎言洞察", "heat_score": 99, "rec_score": 98, "reason": "审讯室三句话撕破高智商罪犯的完美不在场证明"},
            {"name": "关键案发前24小时线索回溯", "heat_score": 98, "rec_score": 97, "reason": "触碰核心遗物触发碎片闪回，抽丝剥茧锁定幕后真凶"},
        ],
    },
    "星际幻想": {
        "summary": "2026 星际幻想大爆发「帝国军校机甲单兵女强 + 星际自然美食治愈全联邦 + 西幻恶女法圣逆袭」。",
        "sub_genres": [
            {"name": "垃圾星少女手搓神级机甲杀穿军校", "heat_score": 99, "rec_score": 99, "reason": "开局穷困天才考入顶级军校，联赛魔改机甲燃爆全场，晋江顶流"},
            {"name": "星际古地球真美食治愈全宇宙", "heat_score": 99, "rec_score": 98, "reason": "用一锅火锅和自然绿植安抚精神暴动元帅与全联邦观众，解压又爽"},
            {"name": "西幻恶女拒当炮灰卷成大魔导师", "heat_score": 98, "rec_score": 98, "reason": "华丽魔法学院舞台 + 清醒搞魔法事业 + 骑士团长偏爱守护"},
        ],
        "golden_fingers": [
            {"name": "SSS级精神力与神级机甲解析手", "heat_score": 99, "rec_score": 99, "reason": "垃圾废料随手魔改成超S机甲，战场单兵指挥与精神安抚双满级"},
            {"name": "古地球自然植物与美食治愈空间", "heat_score": 99, "rec_score": 98, "reason": "种出失传万年的自然食材，直播间一开全星际大佬抢着打赏"},
            {"name": "全元素亲和与远古魔导典籍", "heat_score": 98, "rec_score": 97, "reason": "瞬发禁咒、改写魔纹架构，把轻视她的魔法世家碾压到服气"},
        ],
    },
}


def _trend_radar_cache_path(service: Any) -> Path:
    db_raw = str(getattr(service, "DB_PATH", "") or "moyu.sqlite3")
    db_path = Path(db_raw)
    return db_path.with_name(f"{db_path.stem}.trend_radar.json")


def _read_trend_radar_cache(service: Any) -> dict[str, Any]:
    path = _trend_radar_cache_path(service)
    if not path.exists():
        return {"version": 1, "updated_at": "", "entries": {}}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("entries"), dict):
            return raw
    except Exception:
        pass
    return {"version": 1, "updated_at": "", "entries": {}}


def _write_trend_radar_cache(service: Any, cache_obj: Mapping[str, Any]) -> None:
    path = _trend_radar_cache_path(service)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    payload = json.dumps(cache_obj, ensure_ascii=False, indent=2)
    tmp_path.write_text(payload, encoding="utf-8")
    os.replace(tmp_path, path)


def _is_trend_item_forbidden(text: str, channel_id: str, gc: Mapping[str, Any] | None = None) -> bool:
    clean = str(text or "").strip()
    if not clean or len(clean) < 2:
        return True
    ch_rule = CHANNEL_GUARDRAILS["female" if channel_id == "female" else "male"]
    bans = list(ch_rule.get("forbidden_tropes") or [])
    if isinstance(gc, Mapping):
        bans.extend(gc.get("forbidden_tropes") or [])
    if channel_id == "male":
        bans.extend(["心声", "团宠", "真假千金", "婆媳", "雌竞", "带球跑", "追妻火葬场"])
    else:
        bans.extend(["种马", "收后宫", "莫欺少年穷", "虎躯一震"])
    return any(b and b in clean for b in bans)


def _compute_trend_badge(heat_score: int, rec_score: int, is_live: bool = False) -> str:
    if is_live:
        return "新风口"
    if heat_score >= 97 and rec_score >= 96:
        return "爆款王"
    if heat_score >= 95:
        return "飙升"
    if rec_score >= 95:
        return "高推"
    return "长青"


def _score_trend_item(
    name: str,
    orig_idx: int,
    *,
    platform_id: str = "",
    is_live: bool = False,
    explicit_heat: int | None = None,
    explicit_rec: int | None = None,
    reason: str = "",
    updated_at: str = "",
) -> dict[str, Any]:
    plat_key = str(platform_id or "").strip().lower()
    if plat_key not in PLATFORM_PROFILES:
        plat_key = "fanqie"
    if explicit_heat is not None and explicit_rec is not None:
        heat = max(84, min(99, int(round(explicit_heat))))
        rec = max(85, min(99, int(round(explicit_rec))))
    else:
        base_heat = max(84, 96 - orig_idx)
        base_rec = max(85, 96 - (orig_idx * 9) // 10)
        h_boost = 0
        r_boost = 0
        for kw, hb, rb in _PLATFORM_KEYWORD_BOOSTS.get(plat_key, ()):
            if kw in name:
                h_boost = min(3, h_boost + hb)
                r_boost = min(3, r_boost + rb)
        # 静态内建标签最高封顶 98/98，留出 99 档位给实时刷新捕获的「新风口」自动浮顶且严格满足综合分降序
        cap = 99 if is_live else 98
        heat = max(84, min(cap, base_heat + h_boost))
        rec = max(85, min(cap, base_rec + r_boost))
        if is_live:
            heat = max(97, heat)
            rec = max(96, rec)
    comp = round(heat * 0.55 + rec * 0.45, 2)
    plat_label = PLATFORM_PROFILES[plat_key]["label"]
    default_reason = (
        f"实时雷达捕获的 {plat_label} 当季高热飙升风口"
        if is_live
        else f"{plat_label} 近期高点击与高完读验证方向"
    )
    return {
        "name": name,
        "heat_score": heat,
        "rec_score": rec,
        "composite_score": comp,
        "badge": _compute_trend_badge(heat, rec, is_live=is_live),
        "is_live": bool(is_live),
        "reason": str(reason or default_reason).strip()[:120],
        "updated_at": str(updated_at or ""),
        "_orig_idx": orig_idx,
    }


def _rank_scored_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ranked = sorted(
        items,
        key=lambda x: (
            -float(x["composite_score"]),
            -int(x["heat_score"]),
            -int(x["rec_score"]),
            0 if x.get("is_live") else 1,
            int(x.get("_orig_idx", 0)),
        ),
    )
    return [{k: v for k, v in it.items() if k != "_orig_idx"} for it in ranked]


def _build_curated_live_trend_wave(
    channel_id: str,
    plat_id: str,
    gc: Mapping[str, Any],
) -> dict[str, Any]:
    wave = _CURATED_2026_TREND_WAVES.get(str(gc.get("id") or ""))
    plat_label = _platform_profile(plat_id)["label"]
    if not wave:
        label = str(gc.get("label") or gc.get("id") or "本题材")
        subs = [
            {"name": f"{label}反套路高燃新流派", "heat_score": 99, "rec_score": 98, "reason": f"{plat_label}当季高频新变体，开局辨识度极高"},
            {"name": f"{label}信息差降维破局", "heat_score": 98, "rec_score": 98, "reason": f"{plat_label}高留存节奏新热点，前十章转化稳健"},
        ]
        gfs = [
            {"name": f"{label}每日三条精准情报", "heat_score": 99, "rec_score": 98, "reason": "每日提供关键局势情报与隐藏机缘，低毒点强代入"},
            {"name": f"{label}万物词条融合升级台", "heat_score": 98, "rec_score": 98, "reason": "持续收集并升级核心词条，爽点滚雪球停不下来"},
        ]
        summary = f"已按 {plat_label} 2026 当季风口雷达更新【{label}】最新高热流派与金手指。"
    else:
        subs = list(wave.get("sub_genres") or [])
        gfs = list(wave.get("golden_fingers") or [])
        summary = str(wave.get("summary") or f"已更新【{gc['label']}】最新风口。")
    clean_subs = [
        {
            "name": str(it["name"]).strip()[:24],
            "heat_score": max(95, min(99, int(it.get("heat_score") or 98))),
            "rec_score": max(95, min(99, int(it.get("rec_score") or 98))),
            "reason": str(it.get("reason") or "").strip()[:120],
        }
        for it in subs
        if isinstance(it, Mapping) and not _is_trend_item_forbidden(str(it.get("name") or ""), channel_id, gc)
    ][:4]
    clean_gfs = [
        {
            "name": str(it["name"]).strip()[:28],
            "heat_score": max(95, min(99, int(it.get("heat_score") or 98))),
            "rec_score": max(95, min(99, int(it.get("rec_score") or 98))),
            "reason": str(it.get("reason") or "").strip()[:120],
        }
        for it in gfs
        if isinstance(it, Mapping) and not _is_trend_item_forbidden(str(it.get("name") or ""), channel_id, gc)
    ][:4]
    return {
        "sub_genres": clean_subs,
        "golden_fingers": clean_gfs,
        "trend_summary": summary,
    }


def _merge_forbidden_terms(*groups: Sequence[object]) -> list[str]:
    """保持原有优先级，按首次出现顺序合并频道、题材与单书禁词。"""
    return list(dict.fromkeys(
        term for group in groups if isinstance(group, (list, tuple))
        for term in group if isinstance(term, str) and term.strip()
    ))


def _build_trend_refresh_messages(
    channel_id: str,
    plat_id: str,
    gc: Mapping[str, Any],
) -> tuple[str, str]:
    ch_rule = CHANNEL_GUARDRAILS["female" if channel_id == "female" else "male"]
    plat = _platform_profile(plat_id)
    all_bans = _merge_forbidden_terms(ch_rule["forbidden_tropes"], gc.get("forbidden_tropes") or [])
    sys_prompt = (
        "你是拥有十年网文大数据监测经验的中国网文市场总编与热榜趋势雷达专家。\n"
        "你的任务是针对指定的【频道 × 发书平台 × 细分题材】，输出当下最新、最热、完读率与商业变现最强的 3 个新锐/飙升子流派和 3 个最新高热金手指，并给出客观的「热度分 heat_score（95-99）」和「推荐分 rec_score（95-99）」。\n"
        "只返回严格合法 JSON，不要 Markdown 围栏，不要前后解释。\n\n"
        + ch_rule["hard_rule"]
    )
    user_prompt = "\n".join([
        f"【监测目标】{ch_rule['label']} · {plat['label']} · {gc['label']}",
        f"- 题材基因：{gc['tagline']}",
        f"- 已有常见子流派（尽量给出更具当季新鲜感或高热细化变体，每个 4-14 字）：{'、'.join(gc['sub_genres'][:8])}",
        f"- 已有常见金手指（尽量给出高爽感新变体，每个 5-16 字）：{'、'.join(gc['golden_fingers'][:8])}",
        f"- ⛔ 绝对禁词黑名单（严禁出现任何一项）：{'、'.join(all_bans)}",
        "",
        "请严格返回如下 JSON：",
        '{"trend_summary":"一句话概括当前该平台本题材最热风口（<=60字）",'
        '"sub_genres":[{"name":"4-14字最新高热子流派","heat_score":99,"rec_score":98,"reason":"一句话说明为何火与卖点（<=45字）"}],'
        '"golden_fingers":[{"name":"5-16字最新高热金手指","heat_score":99,"rec_score":98,"reason":"一句话说明核心爽点（<=45字）"}]}',
    ])
    return sys_prompt, user_prompt


def _normalize_live_trend_payload(
    raw_obj: Any,
    channel_id: str,
    plat_id: str,
    gc: Mapping[str, Any],
) -> dict[str, Any] | None:
    if not isinstance(raw_obj, Mapping):
        return None

    def _clean_list(raw_list: Any, max_len: int) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        seen: set[str] = set()
        if not isinstance(raw_list, list):
            return out
        for it in raw_list:
            if isinstance(it, str):
                name = it.strip()[:max_len]
                h_raw, r_raw, reason = 98, 97, ""
            elif isinstance(it, Mapping):
                name = str(it.get("name") or it.get("label") or "").strip()[:max_len]
                h_raw = it.get("heat_score") or it.get("heat") or 98
                r_raw = it.get("rec_score") or it.get("rec") or 97
                reason = str(it.get("reason") or it.get("desc") or "").strip()[:120]
            else:
                continue
            if not name or name in seen or _is_trend_item_forbidden(name, channel_id, gc):
                continue
            seen.add(name)
            try:
                h_val = max(95, min(99, int(round(float(h_raw)))))
            except Exception:
                h_val = 98
            try:
                r_val = max(95, min(99, int(round(float(r_raw)))))
            except Exception:
                r_val = 97
            out.append({
                "name": name,
                "heat_score": h_val,
                "rec_score": r_val,
                "reason": reason or f"{_platform_profile(plat_id)['label']}实时风口监测高热标签",
            })
            if len(out) >= 4:
                break
        return out

    subs = _clean_list(raw_obj.get("sub_genres"), 24)
    gfs = _clean_list(raw_obj.get("golden_fingers"), 28)
    if not subs and not gfs:
        return None
    summary = str(raw_obj.get("trend_summary") or "").strip()[:160]
    if _is_trend_item_forbidden(summary, channel_id, gc):
        summary = f"已完成【{gc['label']}】实时风口监测更新。"
    return {
        "sub_genres": subs,
        "golden_fingers": gfs,
        "trend_summary": summary or f"已完成【{gc['label']}】实时风口监测更新。",
    }


def _build_ranked_genre_catalog(
    service: Any,
    platform_id: str = "",
) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]], dict[str, Any]]:
    plat_key = str(platform_id or "").strip().lower()
    if plat_key not in PLATFORM_PROFILES:
        plat_key = "fanqie"
    with _TREND_RADAR_LOCK:
        cache = _read_trend_radar_cache(service)
    entries = _optional_mapping(cache.get("entries"))
    boosts = _PLATFORM_GENRE_BOOSTS.get(plat_key, {})

    ranked_genres: list[dict[str, Any]] = []
    live_entry_count = 0
    for g_idx, g in enumerate(GENRE_CHARTER_MATRIX):
        gid = g["id"]
        ch = g["channel"]
        cache_key = f"{ch}::{plat_key}::{gid}"
        cached_entry = _optional_mapping(entries.get(cache_key))
        if not cached_entry:
            # 仅在频道、题材和平台均一致时复用旧格式缓存。
            for v in entries.values():
                if isinstance(v, Mapping) and v.get("channel") == ch and v.get("genre") == gid and v.get("platform") == plat_key:
                    cached_entry = v
                    break

        live_subs_raw = _optional_list(cached_entry.get("sub_genres"))
        live_gfs_raw = _optional_list(cached_entry.get("golden_fingers"))
        entry_updated_at = str(cached_entry.get("updated_at") or "")
        entry_summary = str(cached_entry.get("trend_summary") or "")
        entry_source = str(cached_entry.get("source") or "")

        # 合并子流派（实时风口优先覆盖同名项，严格过滤黑名单后按综合分降序）
        sub_scored: list[dict[str, Any]] = []
        seen_sub: set[str] = set()
        for l_idx, it in enumerate(live_subs_raw):
            if not isinstance(it, Mapping):
                continue
            name = str(it.get("name") or "").strip()
            if not name or name in seen_sub or _is_trend_item_forbidden(name, ch, g):
                continue
            seen_sub.add(name)
            sub_scored.append(_score_trend_item(
                name, l_idx, platform_id=plat_key, is_live=True,
                explicit_heat=_rounded_score(it.get("heat_score")), explicit_rec=_rounded_score(it.get("rec_score")),
                reason=str(it.get("reason") or ""), updated_at=entry_updated_at,
            ))
        for b_idx, name in enumerate(g["sub_genres"]):
            if name in seen_sub:
                continue
            seen_sub.add(name)
            sub_scored.append(_score_trend_item(name, b_idx, platform_id=plat_key, is_live=False))
        ranked_sub_items = _rank_scored_items(sub_scored)

        # 合并专属金手指
        gf_scored: list[dict[str, Any]] = []
        seen_gf: set[str] = set()
        for l_idx, it in enumerate(live_gfs_raw):
            if not isinstance(it, Mapping):
                continue
            name = str(it.get("name") or "").strip()
            if not name or name in seen_gf or _is_trend_item_forbidden(name, ch, g):
                continue
            seen_gf.add(name)
            gf_scored.append(_score_trend_item(
                name, l_idx, platform_id=plat_key, is_live=True,
                explicit_heat=_rounded_score(it.get("heat_score")), explicit_rec=_rounded_score(it.get("rec_score")),
                reason=str(it.get("reason") or ""), updated_at=entry_updated_at,
            ))
        for b_idx, name in enumerate(g["golden_fingers"]):
            if name in seen_gf:
                continue
            seen_gf.add(name)
            gf_scored.append(_score_trend_item(name, b_idx, platform_id=plat_key, is_live=False))
        ranked_gf_items = _rank_scored_items(gf_scored)

        live_cnt = sum(1 for x in ranked_sub_items if x["is_live"]) + sum(1 for x in ranked_gf_items if x["is_live"])
        if live_cnt > 0:
            live_entry_count += 1

        base_h, base_r = _GENRE_BASE_SCORES.get(gid, (89, 89))
        bh, br = boosts.get(gid, (0, 0))
        g_cap = 99 if live_cnt > 0 else 98
        g_heat = max(84, min(g_cap, base_h + bh + (1 if live_cnt > 0 else 0)))
        g_rec = max(85, min(g_cap, base_r + br + (1 if live_cnt > 0 else 0)))
        g_comp = round(g_heat * 0.55 + g_rec * 0.45, 2)

        ranked_genres.append({
            "id": gid,
            "label": g["label"],
            "group": g.get("group") or "",
            "channel": ch,
            "tagline": g["tagline"],
            "heat_score": g_heat,
            "rec_score": g_rec,
            "composite_score": g_comp,
            "badge": _compute_trend_badge(g_heat, g_rec, is_live=(live_cnt > 0)),
            "live_count": live_cnt,
            "trend_updated_at": entry_updated_at,
            "trend_summary": entry_summary,
            "trend_source": entry_source,
            "sub_genres": [x["name"] for x in ranked_sub_items],
            "sub_genre_items": ranked_sub_items,
            "golden_fingers": [x["name"] for x in ranked_gf_items],
            "golden_finger_items": ranked_gf_items,
            "fanqie_title_examples": g["fanqie_title_examples"],
            "classic_title_examples": g["classic_title_examples"],
            "foundation_pillars": g["foundation_pillars"],
            "forbidden_tropes": g["forbidden_tropes"],
            "seed_placeholder": g["seed_placeholder"],
            "_orig_idx": g_idx,
        })

    # 男频 16 类与女频 12 类分别严格按综合分→热度分→推荐分降序排榜
    male_ranked = _rank_scored_items([x for x in ranked_genres if x["channel"] == "male"])
    female_ranked = _rank_scored_items([x for x in ranked_genres if x["channel"] == "female"])
    final_matrix = [*male_ranked, *female_ranked]

    # 跨题材金手指百宝箱同步附带热度分×推荐分并按高分降序
    ranked_gf_lib: dict[str, list[dict[str, Any]]] = {}
    for ch_key, cats in GOLDEN_FINGER_TREASURY.items():
        cat_list: list[dict[str, Any]] = []
        for cat in cats:
            scored = [
                _score_trend_item(name, idx, platform_id=plat_key, is_live=False)
                for idx, name in enumerate(cat.get("items") or [])
            ]
            ranked_items = _rank_scored_items(scored)
            cat_list.append({
                "id": cat["id"],
                "label": cat["label"],
                "items": [x["name"] for x in ranked_items],
                "scored_items": ranked_items,
            })
        ranked_gf_lib[ch_key] = cat_list

    meta = {
        "platform": plat_key,
        "platform_label": PLATFORM_PROFILES[plat_key]["label"],
        "updated_at": str(cache.get("updated_at") or ""),
        "live_genres_count": live_entry_count,
        "scoring_formula": "综合分 = 热度分 × 55% + 推荐分 × 45%（同分按热度→推荐降序）",
    }
    return final_matrix, ranked_gf_lib, meta


def _extract_author_locks(spec: Mapping[str, Any] | None) -> dict[str, Any]:
    sp = spec if isinstance(spec, Mapping) else {}
    tropes_raw = sp.get("tropes")
    tropes = [str(x).strip()[:28] for x in tropes_raw if str(x).strip()][:6] if isinstance(tropes_raw, list) else []
    gf_hint = str(sp.get("goldenFinger") or sp.get("goldenFingerType") or "").strip()[:360]
    raw_arch = str(sp.get("archetype") or "").strip()[:32]
    archetype = "" if raw_arch in {"", "auto", "不限"} else raw_arch
    return {
        "tropes": tropes,
        "golden_finger": gf_hint,
        "archetype": archetype,
        "has_trope_lock": bool(tropes),
        "has_gf_lock": bool(gf_hint),
        "has_archetype_lock": bool(archetype),
        "is_locked": bool(tropes or gf_hint or archetype),
    }


def _resolve_channel_id(
    spec: Mapping[str, Any] | None = None,
    seed_idea: str = "",
    genre: str = "",
) -> str:
    sp = spec if isinstance(spec, Mapping) else {}
    raw = str(sp.get("channel") or sp.get("channelLabel") or "").strip().lower()
    if raw in {"female", "女频", "女频言情"} or "女频" in raw:
        return "female"
    if raw in {"male", "男频", "男频连载"} or "男频" in raw:
        return "male"
    g_clean = GENRE_ALIAS_MAP.get(str(genre or sp.get("genre") or "").strip(), str(genre or sp.get("genre") or "").strip())
    if g_clean in _GENRE_CHARTER_BY_ID:
        return str(_GENRE_CHARTER_BY_ID[g_clean]["channel"])
    blob = f"{seed_idea} {sp.get('hint') or ''}"
    if any(k in blob for k in ("女频", "晋江", "古言", "现言", "真千金", "主母", "大女主", "宫斗", "宅斗", "穿书女配")):
        return "female"
    return "male"


def _resolve_genre_charter(genre: str | None, channel: str = "male") -> dict[str, Any]:
    raw = str(genre or "").strip()
    mapped = GENRE_ALIAS_MAP.get(raw, raw)
    if mapped in _GENRE_CHARTER_BY_ID:
        return _GENRE_CHARTER_BY_ID[mapped]
    ch = "female" if channel == "female" else "male"
    return _GENRE_CHARTER_BY_ID["古言宅斗" if ch == "female" else "玄幻修仙"]


def _is_non_zhushen_zhutian(
    gc_id: str,
    tropes: list[str],
    gf_text: str = "",
    seed_text: str = "",
) -> bool:
    if gc_id not in {"诸天无限", "影视同人"}:
        return False
    blob = f"{' '.join(tropes)} {gf_text} {seed_text}"
    if not any(k in blob for k in ("主神空间", "轮回空间", "轮回乐园", "轮回试炼", "幕后主神", "主神权柄", "副本词条")):
        return True
    return any(k in blob for k in (
        "无主神", "非主神", "反主神", "不要主神", "不走主神", "去主神",
        "脱离主神", "摒弃主神", "拒绝主神", "长生慢穿", "不老不死长生",
    ))


_ANTI_SLOP_CONCRETENESS_LAW = (
    "【主编铁律：具象白话、逻辑自洽与原著考据】\n"
    "- 故事画面用有烟火气的大白话推进，跳过企划黑话（利益断层线/执律司/底层公理/回声测试）与「打的是…/爽点引擎是…」报告腔，严禁偷懒套烂俗开局（丹房杂役/退婚测灵碑/冷宫小宫女）。\n"
    "- 人物年龄、时间线、战力梯队与资源筹码须给足量化数据并前后自洽；涉及已知经典作品或真实历史时直接采用真实作品名、地点与时间节点，严禁自我审查模糊成虚构空壳。"
)


def _build_macro_scale_control_block(
    spec: Mapping[str, Any] | None,
    plat: Mapping[str, Any],
    *,
    vol_no: int = 1,
    stage: str = "outline",
) -> str:
    """将全书总字数、总卷数、单卷篇幅与前期验书节点拆清，根治『10万字写大结局』与宏观大盘失控。"""
    sp = spec if isinstance(spec, Mapping) else {}
    plat_id = str(plat.get("id") or "qidian").strip().lower()
    wpc = max(1000, min(10000, int(sp.get("wordsPerChapter") or sp.get("words_per_chapter") or plat.get("default_wpc") or 3000)))
    total_ch = max(3, min(5000, int(sp.get("totalChapters") or sp.get("total_chapters") or 300)))
    total_vol = max(1, min(60, int(sp.get("totalVolumes") or sp.get("total_volumes") or max(1, round(total_ch / 50)))))
    total_wan = round(total_ch * wpc / 10000, 1)
    total_wan_txt = f"{int(round(total_wan))} 万字" if total_wan >= 10 else f"{total_wan:g} 万字"
    per_vol_ch = max(10, round(total_ch / max(1, total_vol)))
    per_vol_wan = max(2, int(round(per_vol_ch * wpc / 10000)))
    if total_vol <= 1 or total_wan <= 15:
        return (
            f"【全书篇幅控盘】本书为紧凑篇幅：{total_vol} 卷 / 约 {total_ch} 章（单章 {wpc} 字，共约 {total_wan_txt}），在一个完整闭环内把主线打透收官。"
        )
    _is_final_vol_ctl = total_vol > 1 and vol_no >= total_vol
    phase_note = (
        f"第 {vol_no}/{total_vol} 卷已进入全书最终收官清算阶段"
        if _is_final_vol_ctl
        else (
            "「首测/10万字验证期」只是第 1 卷前期考核节点"
            if plat_id == "fanqie"
            else "「前期留存测试（前 10 万字区间）」只是第 1 卷开局起步阶段"
        )
    )
    vol_tail_note = (
        f"当前第 {vol_no}/{total_vol} 卷为全书收官之卷，专司主线总清算、全部核心伏笔回收与完整闭环大结局（严禁草草烂尾或强开下卷新地图）"
        if _is_final_vol_ctl
        else f"当前第 {vol_no} 卷仅占 1/{total_vol}，留足长线升维空间"
    )
    next_vol_hook = (
        f"推开第 {vol_no + 1} 卷更高层级新舞台的硬钩子"
        if vol_no < total_vol
        else "完成全书终局清算与高燃收官"
    )
    lines = [
        ("【全书宏观大盘合约（终卷收官清算）】" if _is_final_vol_ctl else "【全书宏观大盘合约（严禁 10 万字写全书大结局）】"),
        f"- 总盘：**{total_vol} 卷 · 约 {total_ch} 章 · 共约 {total_wan_txt}**（单章 {wpc} 字，均卷约 {per_vol_ch} 章 / {per_vol_wan} 万字）。{phase_note}，{vol_tail_note}。",
    ]
    if stage == "outline":
        lines.append(
            f"- 【总纲与第 {vol_no} 卷分工】：master_synopsis 勾勒跨 {total_wan_txt}（{total_vol} 卷）长线弧光；volume_roadmap 排清前 {min(total_vol, 6)} 卷至第 {total_vol} 卷（卷号+章节字数区间+世界地图+战力天花板+核心筹码+换卷跳板）；volume（第 {vol_no} 卷）聚焦本卷 {per_vol_ch} 章（{per_vol_wan} 万字），卷末须{next_vol_hook}。"
        )
    elif stage == "bible":
        lines.append(
            f"- 【企划与卷盘分工】：overview_bible.volume_escalation 须写清横跨 {total_wan_txt}（{total_vol} 卷）的逐卷换地图与战力升维阶梯；volumes 数组负责落实第 {vol_no} 卷（约 {per_vol_ch} 章 / {per_vol_wan} 万字）的扎实开局起步，卷末须{next_vol_hook}。"
        )
    elif stage == "directions":
        lines.append(
            f"- 长线卖点须支撑 **{total_wan_txt}（{total_vol} 卷）** 的持续换地图升维，格局远超前期 10 万字。"
        )
    elif stage == "chapters":
        lines.append(
            f"- 本批仅写第 {vol_no} 卷（约 {per_vol_ch} 章 / {per_vol_wan} 万字，全书 {total_vol} 卷 {total_wan_txt} 之一）局部施工图，{'按终卷清算节奏回收伏笔并兑现闭环结局' if _is_final_vol_ctl else '章末保留后续悬念钩子'}。"
        )
    return "\n".join(lines)


def _build_webnovel_lingo_and_canon_grounding_block(
    spec: Mapping[str, Any] | None,
    gc: Mapping[str, Any],
    seed_idea: str = "",
    direction: Mapping[str, Any] | None = None,
    *,
    stage: str = "directions",
    extra_text: str = "",
) -> str:
    """解码网文核心行话（蓝星=地球、熟悉剧本=国内经典影视/小说）并强制诸天/影视题材直呼经典名与落硬数据。"""
    sp = spec if isinstance(spec, Mapping) else {}
    tropes = [str(x).strip() for x in (sp.get("tropes") or []) if str(x).strip()] if isinstance(sp.get("tropes"), list) else []
    dir_blob = ""
    if isinstance(direction, Mapping):
        dir_blob = " ".join(str(direction.get(k) or "") for k in ("suggested_title", "title", "tag", "premise", "high_concept"))
    probe = f"{gc.get('id', '')} {gc.get('label', '')} {' '.join(tropes)} {sp.get('goldenFinger', '')} {seed_idea} {dir_blob} {extra_text}"
    is_zhutian_canon = (
        str(gc.get("id") or "") in {"诸天无限", "影视同人"}
        or any(
            k in probe
            for k in (
                "熟悉的剧本", "剧本世界", "影视世界", "电影世界", "电视剧世界",
                "影视诸天", "影视同人", "经典电视剧", "经典电影", "国产剧",
                "诸天", "港综", "武侠世界", "仙侠世界",
                "笑傲", "倚天", "天龙", "射雕", "九叔", "僵尸", "风云", "仙剑", "诛仙", "庆余年", "雪中", "亮剑", "四合院", "大唐双龙",
            )
        )
    )
    if not is_zhutian_canon:
        if "蓝星" in probe:
            return (
                "【网文语境解码】「蓝星」即**现代地球（平行现代中国）**（非外星球，莫造“蓝城”），按真实地理、物价与社会数据展开。"
            )
        return ""
    if stage in {"foundation", "chapters"}:
        lines = [
            "【网文语境 & 原著硬数据锚点】",
            "- 「蓝星」= **现代地球（平行现代中国）**；「熟悉剧本」= 国内经典影视/武侠小说原著。严禁自我审查虚化地名，直呼真实作品（如《笑傲江湖》《僵尸先生》等）。",
            "- 每个世界须落清 5 项实据：作品名+切入节点、原著人物/战力对照、具体秘籍宝物、量化换算（流速/功力/筹码）、先知截胡手笔。",
        ]
        return "\n".join(lines)
    lines = [
        "【网文语境解码 & 经典原著硬数据铁律】",
        "- 行话还原：「**蓝星**」= **现代地球（平行现代中国）**（非外星）；「**熟悉的剧本 / 影视诸天**」= 主角熟知剧情与节点的**国内经典影视/武侠仙侠/民国原著**。",
        "- 实名考据（严禁自我审查虚化成“青石县/某低武界”空壳）：若未指定则从低到高排卷（如低武/民国《笑傲江湖》《倚天屠龙记》《僵尸先生》→ 中高武《天龙八部》《射雕英雄传》《庆余年》《雪中悍刀行》→ 仙侠《倩女幽魂》《仙剑奇侠传》《诛仙》《凡人修仙传》）。",
        "- 每界须给足 5 项实据：① 作品+精确切入节点（如《笑傲江湖》福威镖局灭门前3年）；② 原著人物与战力对照；③ 具体秘籍/机缘（辟邪剑谱/思过崖剑法/吸星大法等）；④ 量化换算（流速/功力年数/筹码）；⑤ 先知截胡名场面具体手笔。",
    ]
    if stage == "outline":
        lines.append(
            "- 分卷穿越图硬要求：volume_roadmap 写清每卷具体原著作品、低→高战力跃迁与前界底蕴跨界碾压数据。"
        )
    elif stage == "bible":
        lines.append(
            "- 分卷穿越图硬要求：overview_bible.volume_escalation 写清各卷对应原著作品、战力升维阶梯与跨界碾压数据。"
        )
    return "\n".join(lines)


def _resolve_conception_style_hint(
    spec: Mapping[str, Any] | None,
    plat_id: str,
    channel_id: str,
    gc: Mapping[str, Any],
) -> str:
    """将开书工坊选定或自动匹配的专属流派文风同步注入四站立项提示词，确保开书与正文笔法同频。"""
    from . import moyu_studio_style as _msty_hint
    sp = spec if isinstance(spec, Mapping) else {}
    req_style = str(sp.get("stylePresetId") or sp.get("style_preset_id") or "").strip()
    preset = _msty_hint.STYLE_PRESET_BY_ID.get(req_style) if req_style else None
    if preset is None:
        preset = _msty_hint.recommend_style_preset(
            platform=plat_id,
            genre=str(gc.get("label") or sp.get("genre") or ""),
            channel=channel_id,
            summary=str(sp.get("hint") or ""),
            tags=[str(x) for x in (sp.get("tropes") or []) if str(x).strip()] if isinstance(sp.get("tropes"), list) else None,
        )
    if not isinstance(preset, Mapping) or preset.get("id") == "custom_sample_only":
        return ""
    loc_name, loc_vibe, loc_sum, _ = _msty_hint._localize_preset_meta(preset, plat_id)
    rhythm = str(preset.get("rhythm_rule") or "")[:140]
    if plat_id in {"qimao", "feilu", "qidian", "jinjiang"}:
        lbl = _platform_profile(plat_id).get("label") or plat_id
        rhythm = rhythm.replace("番茄", lbl).replace("晋江", "高口碑女频")
    return (
        f"【本书专属流派文风锚定（与正文执笔同频）】{loc_name}（{loc_vibe}）："
        f"{loc_sum}\n"
        f"- 节奏与叙述基调：{rhythm}"
    )


def _resolve_effective_conception_preset(
    plat_id: str,
    plat: Mapping[str, Any],
    preset: Mapping[str, Any],
) -> dict[str, Any]:
    """双向修正平台与立项模板的跨平台错配，并隔离各平台免受友商预设或『10万字验证期』串味污染。"""
    pid_s = str(preset.get("id") or "").strip()
    target = dict(preset)
    if plat_id in {"fanqie", "qimao", "feilu"} and pid_s in {"qidian-platinum-pitch", "jinjiang-tension-cast", "jinjiang-emotional-hook"}:
        target = dict(_get_conception_preset(plat["default_preset"]))
    elif plat_id == "qidian" and pid_s in {"fanqie-golden3-hook", "jinjiang-tension-cast", "jinjiang-emotional-hook"}:
        target = dict(_get_conception_preset(plat["default_preset"]))
    elif plat_id == "jinjiang" and pid_s in {"fanqie-golden3-hook", "qidian-platinum-pitch"}:
        target = dict(_get_conception_preset(plat["default_preset"]))
    if plat_id == "jinjiang" and str(target.get("id") or "") == "jinjiang-tension-cast":
        for pk in ("system_prompt", "directions_prompt", "bible_prompt"):
            txt = str(target.get(pk) or "")
            if txt and "番茄" in txt:
                txt = re.sub(r"[；;]\s*发番茄[^。\n]*", "", txt)
                txt = re.sub(r"或\s*发番茄[^。\n，；]*", "", txt)
                target[pk] = txt
    if plat_id in {"qimao", "feilu"} and str(target.get("id") or "") == "fanqie-golden3-hook":
        plat_lbl = str(plat.get("label") or ("七猫免费小说" if plat_id == "qimao" else "飞卢小说网"))
        pace_rep = (
            "「黄金三章强冲突首反击（1-3章）→ 首秀十章短剧级连环反转（4-10章）→ 三万字一测格局跃迁（11-20章）→ 卷末大高潮彻底翻盘（21-40章）」"
            if plat_id == "qimao"
            else "「开局王炸即刻起飞（1-3章）→ 首日十章连环炸场冲鲜花评价票（4-10章）→ 上架前横推冲V收（11-25章）→ 升维跨界碾压（26-40章）」"
        )
        phase_rep = "首卷大高潮" if plat_id == "qimao" else "首日十章与上架横推期"
        for pk in ("system_prompt", "directions_prompt", "bible_prompt"):
            txt = str(target.get(pk) or "")
            if not txt:
                continue
            txt = re.sub(r"番茄(?:小说网|小说|网文)?", plat_lbl, txt)
            txt = re.sub(
                r"(?:「)?黄金三章[^。\n]*?10\s*万字验证期[^。\n]*?(?:长线控盘[）)]?|」)",
                pace_rep,
                txt,
            )
            txt = re.sub(r"10\s*万字验证期(?:的)?(?:首卷大高潮)?", phase_rep, txt)
            target[pk] = txt
    elif plat_id != "fanqie":
        plat_lbl = str(plat.get("label") or plat_id)
        for pk in ("system_prompt", "directions_prompt", "bible_prompt"):
            txt = str(target.get(pk) or "")
            if not txt:
                continue
            if "番茄" in txt and plat_id != "qidian":
                txt = re.sub(r"番茄(?:小说网|小说|网文)?", plat_lbl, txt)
            elif "番茄" in txt and plat_id == "qidian":
                txt = re.sub(r"番茄(?:小说网|小说|网文)?", "快节奏信息流", txt)
            if plat_id != "qidian" and "起点" in txt:
                txt = txt.replace("发起点", f"发{plat_lbl}").replace("起点", "传统长篇")
            if plat_id != "jinjiang" and "晋江" in txt:
                txt = txt.replace("发晋江", f"发{plat_lbl}").replace("晋江", "高口碑女频")
            target[pk] = txt
    return target


def _sanitize_base_direction_against_spec(
    base_direction: Mapping[str, Any] | None,
    spec: Mapping[str, Any],
) -> tuple[dict[str, Any] | None, list[str]]:
    """当作者在上方切换了新的金手指/流派/主角名后再点『按改动重新生成』时，自动剥离旧方案里冲突的过期字段，根治新旧设定硬缝杂交。"""
    if not isinstance(base_direction, Mapping) or not base_direction:
        return None, []
    clean = dict(base_direction)
    overridden: list[str] = []
    gf_new = str(spec.get("goldenFinger") or spec.get("goldenFingerType") or "").strip()
    if gf_new:
        old_gf = base_direction.get("golden_finger")
        old_gf_blob = (
            f"{old_gf.get('name', '')} {old_gf.get('mechanism', '')}"
            if isinstance(old_gf, Mapping)
            else str(old_gf or "")
        ).strip()
        # 用中文二字词块重叠判断：作者在卡片里微调细化同一外挂（如“青铜时空珠”→“长明青铜珠”）时予以保留；
        # 只有当新旧外挂毫无语义重叠（如从“叛逆三选一框”切换为“人生模拟器保留神级天赋”）时才判定为冲突并剥离旧挂
        cjk_new = "".join(re.findall(r"[\u4e00-\u9fff]", gf_new))
        bigrams_new = {cjk_new[i:i + 2] for i in range(max(0, len(cjk_new) - 1))} - {"系统", "外挂", "能力", "天赋", "神级", "无限", "最强", "超级"}
        matched_any = bool(
            old_gf_blob
            and (
                gf_new in old_gf_blob
                or any(bg in old_gf_blob for bg in bigrams_new)
            )
        )
        if old_gf_blob and not matched_any:
            clean.pop("golden_finger", None)
            overridden.append(f"核心金手指已彻底切换为「{gf_new}」（原旧方案里的旧金手指已作废，严禁新旧杂交缝合）")
    tropes_new = [str(x).strip() for x in (spec.get("tropes") or []) if str(x).strip()] if isinstance(spec.get("tropes"), list) else []
    old_tag = str(base_direction.get("tag") or "").strip()
    if tropes_new and old_tag and not any(t[:3] in old_tag for t in tropes_new if len(t) >= 2):
        clean.pop("tag", None)
        overridden.append(f"细分流派已切换为「{' + '.join(tropes_new)}」")
    hero_new = str(spec.get("protagonistName") or "").strip()
    if hero_new:
        old_p = base_direction.get("protagonist")
        old_h = str((old_p.get("name") if isinstance(old_p, Mapping) else old_p) or base_direction.get("protagonist_name") or "").strip()
        if old_h and old_h != hero_new:
            if isinstance(old_p, Mapping):
                clean["protagonist"] = {**old_p, "name": hero_new}
            clean["protagonist_name"] = hero_new
            overridden.append(f"主角姓名已改为「{hero_new}」")
    return clean, overridden

_URBAN_GENRE_IDS = frozenset({"都市异能", "都市神豪", "都市日常", "现言豪门", "青春职场"})

GENRE_DOPAMINE_PAYLOADS: dict[str, dict[str, Any]] = {
    "诸天长生自由穿": {
        "dopamine_axis": "跨界时间差与不死底蕴碾压（熬走宿敌与旧时代、提前截胡原著核心机缘、跨世界白嫖绝学与资源、以长生久视降维改写名场面）",
        "scene_flavor": "武侠江湖/民国乱世/仙侠古界/影视名场面跨界穿梭，沉稳老练、暗中落子、不急不躁却次次吃干抹净",
        "forbidden_slop": ["极品亲戚", "当众羞辱", "打进手机", "全网直播", "全场跪服", "主神空间", "轮回广场", "抹杀任务"],
        "chapter_modes": ["跨界入世截胡机缘", "长生沉淀消化底蕴", "时间差破局改写名场面", "熬走旧敌收割遗产", "新世界门扉开启钩子"],
    },
    "诸天无限": {
        "dopamine_axis": "跨界词条/机缘收割 + 信息差越级破副本 + 战力体系跨界融合碾压",
        "scene_flavor": "高危副本/位面裂隙/诸界试炼交锋，规则洞察与果断截胡并重",
        "forbidden_slop": ["极品亲戚", "打进手机", "全网直播", "全场跪服"],
        "chapter_modes": ["入界首遇危机亮挂", "信息差截胡隐藏奖励", "越级反杀强敌收词条", "副本结算战力跃迁", "下一高阶界域悬念"],
    },
    "玄幻修仙": {
        "dopamine_axis": "破境飞跃 + 越级反杀抢机缘 + 丹阵器法底牌碾压 + 秘境截胡长生登顶",
        "scene_flavor": "宗门外门/古宗秘境/仙城坊市/灵脉福地，境界分明、出手果断",
        "forbidden_slop": ["极品亲戚", "打进手机", "全网直播", "全场跪服"],
        "chapter_modes": ["灵脉/秘境首破困局", "底牌炼化境界跃迁", "暗算反杀收割宝物", "宗门/坊市震慑群修", "上界秘辛或古修遗迹钩子"],
    },
    "仙侠洪荒": {
        "dopamine_axis": "抢占量劫先机 + 截胡先天灵宝与功德 + 证道合道布局算计大能",
        "scene_flavor": "道场洞府/洪荒灵山/天庭因果棋盘，气运与道果之争",
        "forbidden_slop": ["极品亲戚", "打进手机", "全网直播", "全场跪服"],
        "chapter_modes": ["先知抢占先天机缘", "道场推演法则圆满", "因果借势反制大能", "量劫收割海量功德", "更高纪元大劫异动钩子"],
    },
    "历史权谋": {
        "dopamine_axis": "钱粮兵权实利破局 + 超前见识/军工基建降维打击 + 朝堂沙场借势掀桌",
        "scene_flavor": "边关卫所/州府衙门/京城朝堂/盐铁商道，扎实有时代质感",
        "forbidden_slop": ["打进手机", "全网直播", "全场跪服", "主神空间"],
        "chapter_modes": ["实利/案情破冰立威", "钱粮军工降维造物", "朝堂信息差借刀反制", "沙场/盐政实控翻盘", "京城密旨或边患升级钩子"],
    },
    "年代重生": {
        "dopamine_axis": "时代信息差精准搞钱 + 赶山打猎/物资变现 + 护家人改写遗憾 + 步步做大实业",
        "scene_flavor": "七八十年代林场/供销社/国营厂/大院集市，烟火气浓、物价细节真",
        "forbidden_slop": ["全网直播", "全场跪服", "主神空间"],
        "chapter_modes": ["进山/抢先机赚第一桶金", "实惠物资换人脉立威", "信息差反制眼红对手", "实业/资产翻倍跃迁", "时代政策风口或新商机钩子"],
    },
    "诡道克系": {
        "dopamine_axis": "致命异常规则拆解 + 诡物代价反利用 + 步步揭开世界冰冷真相的寒意爽感",
        "scene_flavor": "雾夜旧街/民俗禁忌/诡秘序列仪式，冷峻克制、细节毛骨悚然",
        "forbidden_slop": ["极品亲戚", "打进手机", "全网直播", "全场跪服"],
        "chapter_modes": ["日常异变直面诡谲", "试探规则摸清致命漏洞", "反用禁忌完成诡物收容", "拼合残酷旧案碎片", "更深层不可名状异象钩子"],
    },
    "规则怪谈": {
        "dopamine_axis": "字面守则致命漏洞推演 + 反向拿捏诡异规则 + 极限心理博弈反杀",
        "scene_flavor": "封闭异化场景与猩红纸条守则，真假条文交错、细思极恐",
        "forbidden_slop": ["极品亲戚", "打进手机", "全场跪服"],
        "chapter_modes": ["规则降临首个违规惨案", "发现条文矛盾逆向卡bug", "反客为主拿捏规则执法者", "通关结算带出核心线索", "下一层异化怪谈警报"],
    },
    "科幻末世": {
        "dopamine_axis": "科技树/安全屋/物资指数囤积 + 进化异能降维生存 + 文明火种逆袭反推",
        "scene_flavor": "极寒废土/庇护所/星舰残骸/数据洪流，硬核物资清单与生存压迫感",
        "forbidden_slop": ["极品亲戚", "全网直播", "全场跪服"],
        "chapter_modes": ["末世危机极限囤货/改造", "科技/异能碾压掠夺者", "庇护所升级与团队凝聚", "核心变异体/星海遗迹探索", "更高维灾变信号钩子"],
    },
    "古言宅斗": {
        "dopamine_axis": "清醒谋算反杀伪善算计 + 掌家财权步步回收 + 双强身份错位拉扯与偏爱护短",
        "scene_flavor": "侯府内宅/京城世家/金陵商号，规矩森严、机锋暗藏、情绪拉扯到位",
        "forbidden_slop": ["打进手机", "全网直播", "主神空间"],
        "chapter_modes": ["反客为主拆穿内宅暗算", "收拢财权/暗桩立稳脚跟", "与男主/盟友高张力试探", "宴席/公堂当众反将一军", "身世旧案或朝局变数钩子"],
    },
    "现言豪门": {
        "dopamine_axis": "清醒独立搞事业打脸轻视 + 身份反差掉马爽感 + 高张力拉扯与偏爱护短",
        "scene_flavor": "都市名利场/职场项目/顶级圈层，对话锋利有潜台词、绝不油腻",
        "forbidden_slop": ["主神空间", "轮回广场"],
        "chapter_modes": ["职场/圈层正面立威", "利益绑定下的克制拉扯", "马甲/底牌半露震动全场", "事业项目翻盘与感情升温", "旧日真相或强敌入局钩子"],
    },
}


def _resolve_genre_dopamine_payload(
    gc: Mapping[str, Any],
    tropes: Sequence[str] = (),
    gf_text: str = "",
    seed_idea: str = "",
) -> dict[str, Any]:
    gc_id = str(gc.get("id") or "玄幻修仙")
    if _is_non_zhushen_zhutian(gc_id, list(tropes), gf_text, seed_idea):
        return GENRE_DOPAMINE_PAYLOADS["诸天长生自由穿"]
    if gc_id in GENRE_DOPAMINE_PAYLOADS:
        return GENRE_DOPAMINE_PAYLOADS[gc_id]
    is_urban = gc_id in _URBAN_GENRE_IDS
    return {
        "dopamine_axis": f"紧扣【{gc.get('label') or gc_id}】核心魅力：{gc.get('tagline') or '破局成长与实利兑现'}",
        "scene_flavor": f"扎根【{gc.get('label') or gc_id}】原生舞台与人物生态，细节具象可画面化",
        "forbidden_slop": [] if is_urban else list(_CONCEPTION_URBAN_SLOP_BANS),
        "chapter_modes": ["开局核心冲突破局", "底牌深化与实利结算", "信息差设局反制", "阶段高潮收网翻盘", "更大舞台新悬念钩子"],
    }


def _is_builtin_or_fallback_prompt_text(val: str) -> bool:
    norm = re.sub(r"\s+", " ", str(val or "").strip())
    if not norm:
        return True
    for sig in _LEGACY_FALLBACK_PROMPT_SIGNATURES:
        sig_norm = re.sub(r"\s+", " ", sig.strip())
        if sig_norm and norm == sig_norm:
            return True
    for item in CONCEPTION_PROMPT_PRESETS:
        for k in ("system_prompt", "directions_prompt", "bible_prompt"):
            builtin_norm = re.sub(r"\s+", " ", str(item.get(k) or "").strip())
            if builtin_norm and norm == builtin_norm:
                return True
    return False


def _resolve_effective_custom_prompts(
    custom_prompts: Mapping[str, Any] | None,
    effective_preset: Mapping[str, Any],
) -> dict[str, str]:
    """仅保留用户真正手改过的自定义提示词；忽略与任一内置预设/前端旧回退预设雷同的脏值，彻底杜绝跨平台劫持！"""
    cp = custom_prompts if isinstance(custom_prompts, Mapping) else {}
    cleaned: dict[str, str] = {}
    for key in ("system_prompt", "directions_prompt", "bible_prompt"):
        raw = str(cp.get(key) or "").strip()
        if not raw or _is_builtin_or_fallback_prompt_text(raw):
            cleaned[key] = ""
        else:
            cleaned[key] = raw
    return cleaned


def _compose_conception_system_prompt(
    cp_clean: Mapping[str, str],
    effective_preset: Mapping[str, Any],
    plat: Mapping[str, Any],
    channel_id: str,
) -> str:
    plat_id = str(plat.get("id") or "qidian")
    ch_rule = CHANNEL_GUARDRAILS["female" if channel_id == "female" else "male"]
    user_sys = str(cp_clean.get("system_prompt") or "").strip()
    if user_sys:
        base_sys = user_sys
    else:
        preset_sys = str(effective_preset.get("system_prompt") or "").strip()
        if preset_sys.startswith("你是"):
            preset_sys = re.sub(
                r"^你是[^\n]+\n?",
                f"{plat['editor_persona']}\n",
                preset_sys,
                count=1,
            )
            if plat_id in {"qimao", "feilu"}:
                preset_sys = preset_sys.replace("番茄爆款生死铁律", f"{plat['label']}爆款生死铁律")
            base_sys = preset_sys
        else:
            base_sys = f"{plat['editor_persona']}\n\n{preset_sys}" if plat["editor_persona"] not in preset_sys else preset_sys
    parts = [base_sys]
    if plat_id == "fanqie" and "听书" not in base_sys:
        parts.append("阅读场景：信息流高点击率书名 + 听书顺耳极简白话。")
    parts.append(ch_rule["hard_rule"])
    parts.append("思考与输出：内部构思直奔冲突与人设（600字内），只返回合法 JSON。")
    return "\n\n".join(p for p in parts if p).strip()


def _build_locked_route_contract_block(
    *,
    spec: Mapping[str, Any] | None,
    plat: Mapping[str, Any],
    channel_id: str,
    gc: Mapping[str, Any],
    seed_idea: str = "",
    direction: Mapping[str, Any] | None = None,
    foundation: Mapping[str, Any] | None = None,
    outline: Mapping[str, Any] | None = None,
    stage: str = "directions",
    start_ordinal: int = 1,
    count: int = 3,
) -> str:
    sp = spec if isinstance(spec, Mapping) else {}
    locks = _extract_author_locks(sp)
    tropes = locks["tropes"]
    gf_spec = locks["golden_finger"]
    archetype = locks["archetype"]
    raw_rom = str(sp.get("romance") or "").strip()
    raw_pace = str(sp.get("pacing") or "").strip()
    pov_label = str(sp.get("povLabel") or sp.get("pov") or "第三人称限知").strip()
    wpc = int(sp.get("wordsPerChapter") or sp.get("words_per_chapter") or plat.get("default_wpc") or 3000)

    hero_name = str(sp.get("protagonistName") or "").strip()
    gf_name = ""
    gf_mech = gf_spec
    antag_name = ""
    if isinstance(direction, Mapping) and direction:
        dp = direction.get("protagonist")
        if not hero_name:
            hero_name = str((dp.get("name") if isinstance(dp, Mapping) else dp) or direction.get("protagonist_name") or "").strip()
        dgf = direction.get("golden_finger")
        if isinstance(dgf, Mapping):
            gf_name = str(dgf.get("name") or "").strip()
            if str(dgf.get("mechanism") or "").strip():
                gf_mech = str(dgf.get("mechanism") or "").strip()
        da = direction.get("antagonist")
        if isinstance(da, Mapping):
            antag_name = str(da.get("name") or "").strip()
    if isinstance(foundation, Mapping) and foundation:
        chars = _optional_list(foundation.get("characters"))
        hero_name = str(_mapping_at(chars, 0).get("name") or "").strip() or hero_name
        antag_name = str(_mapping_at(chars, 1).get("name") or "").strip() or antag_name
        fgf = foundation.get("golden_finger")
        if isinstance(fgf, Mapping):
            if str(fgf.get("name") or "").strip():
                gf_name = str(fgf["name"]).strip()
            if str(fgf.get("mechanism") or "").strip():
                gf_mech = str(fgf["mechanism"]).strip()

    payload = _resolve_genre_dopamine_payload(gc, tropes, f"{gf_name} {gf_mech}", seed_idea)
    ch_label = CHANNEL_GUARDRAILS["female" if channel_id == "female" else "male"]["label"]
    lines = [
        f"【全链路路线死锁合同（工位：{stage} · 全程沿此跑道落笔）】",
        f"- 锁定赛道：{ch_label} × {plat['label']}（单章约 {wpc} 字 · 视角：{pov_label}）× 题材【{gc['label']}】",
    ]
    if tropes:
        lines.append(f"- 锁定子流派：{' + '.join(tropes)}")
    if gf_name or gf_mech:
        gf_disp = f"「{gf_name}」：{gf_mech[:480]}" if gf_name and gf_mech and gf_name not in gf_mech else (gf_mech[:480] or gf_name)
        lines.append(f"- 锁定核心金手指：{gf_disp}")
    if hero_name:
        lines.append(f"- 锁定主角姓名：{hero_name}" + (f"｜初期对手：{antag_name}" if antag_name else ""))
    extra_locks = []
    if archetype:
        extra_locks.append(f"底色={archetype}")
    if raw_rom and raw_rom not in {"auto", "不限"}:
        extra_locks.append(f"感情线={raw_rom}")
    if raw_pace and raw_pace not in {"auto", "不限"}:
        extra_locks.append(f"节奏={raw_pace}")
    if extra_locks:
        lines.append("- 锁定倾向：" + "｜".join(extra_locks))
    lines.append(f"- 原生爽点与画面风味：{payload['dopamine_axis']}；{payload['scene_flavor']}")

    if stage == "chapters" and isinstance(outline, Mapping):
        vol = _optional_mapping(outline.get("volume"))
        beats = _optional_list(vol.get("beats"))
        if beats:
            end_ord = start_ordinal + max(1, count) - 1
            beat_lines = [
                f"  · {str(b.get('stage') or '').strip()} → {str(b.get('goal') or '').strip()[:150]}"
                for b in beats[:4]
                if isinstance(b, Mapping) and str(b.get("goal") or "").strip()
            ]
            if beat_lines:
                lines.append(f"- 本卷节拍强制对齐表（第 {start_ordinal}–{end_ord} 章严格按拍落位）：")
                lines.extend(beat_lines)
        modes = payload.get("chapter_modes") or []
        if modes:
            lines.append(f"- 本批章节推荐轮换模式：{' → '.join(modes[:5])}")
    return "\n".join(lines)


def _build_genre_charter_prompt_section(
    spec: Mapping[str, Any] | None,
    plat_id: str,
    seed_idea: str = "",
    *,
    stage: str = "directions",
) -> str:
    sp = spec if isinstance(spec, Mapping) else {}
    channel_id = _resolve_channel_id(sp, seed_idea)
    ch_rule = CHANNEL_GUARDRAILS["female" if channel_id == "female" else "male"]
    raw_genre = str(sp.get("genre") or "").strip()
    gc = _resolve_genre_charter(raw_genre, channel_id)
    plat = _platform_profile(plat_id)
    is_fast = bool(plat.get("fast_dopamine"))
    title_examples = gc["fanqie_title_examples"] if is_fast else gc["classic_title_examples"]
    locks = _extract_author_locks(sp)
    gf_custom = locks["golden_finger"]
    tropes = locks["tropes"]
    payload = _resolve_genre_dopamine_payload(gc, tropes, gf_custom, seed_idea)
    all_bans = list(dict.fromkeys([
        *payload.get("forbidden_slop", []),
        *gc.get("forbidden_tropes", []),
    ]))
    pillars = gc.get("foundation_pillars") or {}
    pillar_lines = [
        f"  - {key}（{val['label']}）：{val['placeholder']}"
        for key, val in pillars.items()
        if isinstance(val, Mapping)
    ]
    lock_probe = f"{' '.join(tropes)} {gf_custom} {seed_idea}"
    filtered_titles: list[str] = []
    for tex in title_examples:
        if any(k in tex for k in ("同时穿越", "九十九个我", "分身")) and not any(k in lock_probe for k in ("同时穿越", "分身", "多开")):
            continue
        if "九叔" in tex and "九叔" not in lock_probe and "民国" not in lock_probe and ("武侠" in lock_probe or "仙侠" in lock_probe):
            continue
        filtered_titles.append(tex)
    eff_title_examples = filtered_titles or title_examples[:1]
    parts = [
        f"【细分题材铁律：{ch_rule['short_label']} · {gc['label']}】",
        f"- 核心基因：{('聚焦【' + gc['label'] + ' × ' + ' + '.join(tropes) + '】专属跑道') if locks['has_trope_lock'] else gc['tagline']}",
    ]
    if stage in {"directions", "bible"}:
        parts.append(f"- 书名气口参考（仅学结构不抄设定）：{'、'.join(eff_title_examples[:2])}")
    if _is_non_zhushen_zhutian(gc["id"], tropes, gf_custom, seed_idea):
        locked_focus = " × ".join([x for x in (" + ".join(tropes), gf_custom) if x]) or "自由跨界诸天穿越"
        parts.append(
            f"- 【非主神空间诸天格局铁律】聚焦「{locked_focus}」单线深耕，跳过主神抹杀/轮回小队与作者未选的支线噱头。"
        )
    if stage == "directions":
        if locks["has_trope_lock"]:
            parts.append("- 🔒【同核三切口死锁模式】3 套方案均立足上方已锁流派与金手指，仅在以下切口拉开差异：1.王道直球亮挂 / 2.低位反差奇招 / 3.长线稳健大地图。")
        else:
            parts.append("- 同题材 3 套发散轴：")
            for ax in gc["direction_axes"]:
                parts.append(f"  * {ax}")
    if pillar_lines and stage in {"foundation", "bible"}:
        parts.append("- 本题材地基四柱：")
        parts.extend(pillar_lines)
    if all_bans:
        parts.append(f"- 避坑红线（避开串频词）：{'、'.join(all_bans[:10])}。")
    return "\n".join(parts)


_CHARTER_NOTE_SLUG = "__charter__"
_CHARTER_NOTE_TITLE = "📌 开书确诊立项宪章"


def _upsert_project_charter_note(
    conn: sqlite3.Connection,
    service: Any,
    pid: str,
    bid: str,
    charter_raw: Mapping[str, Any],
) -> dict[str, Any]:
    """将开书四维确诊结果（频道/平台/题材/金手指/地基/项目级套装）幂等写入 app_studio_wiki_note 常驻红线卡。"""
    _ensure_wiki_note_schema(conn)
    channel_id = _resolve_channel_id(charter_raw)
    ch_rule = CHANNEL_GUARDRAILS["female" if channel_id == "female" else "male"]
    raw_genre = str(charter_raw.get("genre") or "").strip()
    gc = _resolve_genre_charter(raw_genre, channel_id)
    plat_id = _resolve_platform_id(charter_raw, preset_id=str(charter_raw.get("preset_id") or charter_raw.get("presetId") or ""))
    plat = _platform_profile(plat_id)
    tropes_in = charter_raw.get("tropes")
    tropes = [str(x).strip()[:24] for x in tropes_in if str(x).strip()][:6] if isinstance(tropes_in, list) else []
    gf_str = str(charter_raw.get("golden_finger") or charter_raw.get("goldenFinger") or "").strip()[:1200]
    gf_name = str(charter_raw.get("golden_finger_name") or "").strip()[:60]
    gf_cost = str(charter_raw.get("golden_finger_cost") or "").strip()[:260]
    archetype = str(charter_raw.get("archetype") or "").strip()[:32]
    suite_id = str(charter_raw.get("suite_id") or plat.get("default_suite") or "").strip()[:64]
    pov_label = str(charter_raw.get("pov") or charter_raw.get("povLabel") or "").strip()[:60]
    wpc = _safe_studio_int(charter_raw.get("words_per_chapter") or charter_raw.get("wordsPerChapter") or plat.get("default_wpc"), 3000) or 3000
    total_volumes = _safe_studio_int(charter_raw.get("total_volumes") or charter_raw.get("totalVolumes"), 0)
    target_chapters = _safe_studio_int(charter_raw.get("target_chapters") or charter_raw.get("totalChapters"), 0)
    all_bans = _merge_forbidden_terms(ch_rule["forbidden_tropes"], gc.get("forbidden_tropes") or [])
    protagonist_name = str(charter_raw.get("protagonist_name") or charter_raw.get("protagonistName") or "").strip()[:40]
    protagonist_bottom_line = str(charter_raw.get("protagonist_bottom_line") or charter_raw.get("protagonistBottomLine") or "").strip()[:200]
    gf_growth = str(charter_raw.get("golden_finger_growth") or charter_raw.get("goldenFingerGrowth") or "").strip()[:220]
    iron_rules = str(charter_raw.get("narrative_iron_rules") or charter_raw.get("narrativeIronRules") or "").strip()[:320]
    props = {
        "is_conception_charter": True,
        "channel": channel_id,
        "channel_label": ch_rule["label"],
        "platform": plat_id,
        "platform_label": plat["label"],
        "genre": raw_genre or gc["label"],
        "canonical_genre": gc["id"],
        "tropes": tropes,
        "golden_finger_name": gf_name,
        "golden_finger": gf_str,
        "golden_finger_cost": gf_cost,
        "golden_finger_growth": gf_growth,
        "protagonist_name": protagonist_name,
        "protagonist_bottom_line": protagonist_bottom_line,
        "narrative_iron_rules": iron_rules,
        "archetype": archetype,
        "pov": pov_label,
        "words_per_chapter": wpc,
        "total_volumes": total_volumes,
        "target_chapters": target_chapters,
        "suite_id": suite_id,
        "forbidden_tropes": all_bans,
    }
    md_lines = [
        f"## 📌 本书开书确诊立项宪章（{ch_rule['short_label']} · {plat['label']} · {props['genre']}）",
        "",
        "> [!warning] 全书防跑偏最高红线（所有续写、大纲与审稿自动继承）",
        f"> - **频道定位**：{ch_rule['label']}（严禁串入：{'、'.join(all_bans[:10])}）",
        f"> - **发书平台与节奏**：{plat['label']}（建议单章 {wpc} 字" + (f" · 视角：{pov_label}" if pov_label else "") + "）",
        f"> - **细分题材与子流派**：{props['genre']}" + (f"（{' + '.join(tropes)}）" if tropes else ""),
    ]
    if archetype:
        md_lines.append(f"> - **爽点底色**：{archetype}")
    if protagonist_name or protagonist_bottom_line:
        md_lines.append(f"> - **主角锚点**：{protagonist_name or '主角'}" + (f"（底线/口吻：{protagonist_bottom_line}）" if protagonist_bottom_line else ""))
    if gf_name or gf_str:
        gf_disp = f"{gf_name}：{gf_str}" if gf_name and gf_str and gf_name not in gf_str else (gf_str or gf_name)
        md_lines.append(f"> - **核心金手指**：{gf_disp}")
    if gf_cost:
        md_lines.append(f"> - **触发条件 / 限制**：{gf_cost}")
    if iron_rules:
        md_lines.append(f"> - **叙事铁律**：{iron_rules}")
    md_lines.extend([
        "",
        "### 题材边界与防串味纪律",
        f"- 题材核心基因：{gc['tagline']}",
        f"- 平台读感方向：{plat['reader_scene_rule']}",
        f"- #{ch_rule['short_label']} #{props['genre']} #开书宪章 #常驻红线",
    ])
    md_body = "\n".join(md_lines)
    existing_row = conn.execute(
        "SELECT id FROM app_studio_wiki_note WHERE project_id = ? AND branch_id = ? AND slug = ? ORDER BY rowid DESC LIMIT 1",
        (pid, bid, _CHARTER_NOTE_SLUG),
    ).fetchone()
    note_id = str(existing_row["id"]) if existing_row and existing_row["id"] else f"charter_{pid}_{bid}"[:80]
    now_ts = service.now()
    tags_list = [ch_rule["short_label"], props["genre"], "开书宪章", "常驻红线"]
    conn.execute(
        "INSERT INTO app_studio_wiki_note("
        "  id, project_id, branch_id, slug, title, note_type, aliases_json, tags_json, "
        "  properties_json, markdown_body, outlinks_json, source_entity_id, pinned, updated_at"
        ") VALUES(?, ?, ?, ?, ?, '规则', '[\"立项宪章\",\"防跑偏红线\"]', ?, ?, ?, '[]', '', 1, ?) "
        "ON CONFLICT(id) DO UPDATE SET "
        "  title = excluded.title, tags_json = excluded.tags_json, "
        "  properties_json = excluded.properties_json, markdown_body = excluded.markdown_body, "
        "  pinned = 1, updated_at = excluded.updated_at",
        (
            note_id,
            pid,
            bid,
            _CHARTER_NOTE_SLUG,
            _CHARTER_NOTE_TITLE,
            json.dumps(tags_list, ensure_ascii=False, separators=(",", ":")),
            json.dumps(props, ensure_ascii=False, separators=(",", ":")),
            md_body,
            now_ts,
        ),
    )
    return props


def _read_project_charter(conn: sqlite3.Connection, pid: str, bid: str) -> dict[str, Any] | None:
    try:
        row = conn.execute(
            "SELECT properties_json, markdown_body FROM app_studio_wiki_note "
            "WHERE project_id = ? AND branch_id = ? AND slug = ? ORDER BY rowid DESC LIMIT 1",
            (pid, bid, _CHARTER_NOTE_SLUG),
        ).fetchone()
        if row is None or not row["properties_json"]:
            return None
        parsed = json.loads(row["properties_json"])
        if isinstance(parsed, dict) and parsed.get("is_conception_charter"):
            return parsed
    except Exception:
        return None
    return None


def _build_charter_runtime_directive(
    charter: Mapping[str, Any] | None,
    *,
    task: str = "",
    moyu_prompt_templates: Any = None,
) -> str:
    if not isinstance(charter, Mapping) or not charter.get("is_conception_charter"):
        return ""
    ch_id = "female" if str(charter.get("channel") or "") == "female" else "male"
    ch_rule = CHANNEL_GUARDRAILS[ch_id]
    genre = str(charter.get("genre") or "").strip()
    gc = _resolve_genre_charter(genre, ch_id)
    plat_id = str(charter.get("platform") or "qidian").strip()
    plat = _platform_profile(plat_id)
    tropes = _optional_list(charter.get("tropes"))
    gf_name = str(charter.get("golden_finger_name") or "").strip()
    gf_mech = str(charter.get("golden_finger") or "").strip()
    gf_cost = str(charter.get("golden_finger_cost") or "").strip()
    gf_growth = str(charter.get("golden_finger_growth") or "").strip()
    pov_txt = str(charter.get("pov") or "").strip()
    prot_name = str(charter.get("protagonist_name") or "").strip()
    prot_line = str(charter.get("protagonist_bottom_line") or "").strip()
    iron_rules = str(charter.get("narrative_iron_rules") or "").strip()
    archetype = str(charter.get("archetype") or "").strip()
    suite_id = str(charter.get("suite_id") or plat.get("default_suite") or "").strip()
    payload = _resolve_genre_dopamine_payload(gc, [str(x) for x in tropes], f"{gf_name} {gf_mech}")
    # 题材专属与跨题材低俗套词优先排在最前，防止被泛频道词挤出上限
    charter_bans = charter.get("forbidden_tropes")
    bans = _merge_forbidden_terms(
        payload.get("forbidden_slop", []),
        gc.get("forbidden_tropes", []),
        charter_bans if isinstance(charter_bans, list) else ch_rule["forbidden_tropes"],
    )
    pov_seg = f" · 视角：{pov_txt}" if pov_txt else ""
    lines = [
        "【本书开书确诊红线宪章（单书独立生效 · 最高防跑偏优先级）】",
        f"- 频道与平台：{ch_rule['label']} × {plat['label']}（目标单章约 {charter.get('words_per_chapter') or plat['default_wpc']} 字{pov_seg}）",
        f"- 锁定题材：{genre or gc['label']}" + (f"（子流派：{' + '.join(str(x) for x in tropes[:4])}）" if tropes else "") + (f"｜爽点底色：{archetype}" if archetype else ""),
        f"- 本题材原生爽点引擎：{payload['dopamine_axis']}",
    ]
    if prot_name or prot_line:
        lines.append(f"- 锁定主角与性格底线：{prot_name or '主角'}" + (f"（{prot_line[:160]}）" if prot_line else ""))
    if gf_name or gf_mech:
        gf_txt = f"{gf_name}：{gf_mech}" if gf_name and gf_mech and gf_name not in gf_mech else (gf_mech or gf_name)
        lines.append(
            f"- 锁定金手指：{gf_txt[:220]}"
            + (f"｜触发/限制：{gf_cost[:140]}" if gf_cost else "")
            + (f"｜升级边界：{gf_growth[:120]}" if gf_growth else "")
        )
    if iron_rules:
        lines.append(f"- 本书叙事铁律：{iron_rules[:240]}")
    is_prose_writer_task = task in {"continue", "polish", "scene", "partner"}
    is_editorial_audit = task == "editorial_audit"
    if is_prose_writer_task:
        lines.append(f"- 平台节奏与读者习惯：{plat['label']}（{'听书顺耳、节奏明快、前300字切冲突、长短句自然呼吸' if plat.get('fast_dopamine') else '逻辑严密、细节饱满、人物立体有余韵'}）")
    elif is_editorial_audit:
        lines.append(f"- 平台审稿标尺：{plat['audit_focus']}")
    else:
        lines.append(f"- 平台读者场景纪律：{plat['reader_scene_rule']}")
        lines.append(f"- 平台节奏标尺：{plat['audit_focus']}")
    if suite_id and moyu_prompt_templates is not None:
        suites = getattr(moyu_prompt_templates, "CURATED_PROMPT_SUITES", None)
        if isinstance(suites, list):
            matched_suite = next(
                (s for s in suites if isinstance(s, Mapping) and str(s.get("id") or "") == suite_id),
                None,
            )
            if isinstance(matched_suite, Mapping):
                suite_name = str(matched_suite.get("name") or suite_id)
                if is_prose_writer_task or is_editorial_audit:
                    lines.append(f"- 单书挂载平台套装（{suite_name}）：遵循该平台阅读节奏，严格贴合本书题材与下方专属流派笔法。")
                else:
                    tpls = _optional_mapping(matched_suite.get("templates"))
                    task_body = str(tpls.get(f"ai.task.{task}") or "").strip() if task else ""
                    if task_body:
                        lines.append(f"- 单书挂载平台套装（{suite_name}｜{task}）：{task_body[:420]}")
    ban_limit = 10 if is_prose_writer_task else 16
    lines.append(f"- ⛔ 严禁串频黑名单：绝不出现「{'、'.join(str(x) for x in bans[:ban_limit])}」。")
    return "\n".join(lines)


CONCEPTION_CRAFT_CHIPS: list[dict[str, str]] = [
    {
        "id": "fanqie-viral-title",
        "label": "🍅 番茄10-16字吸量书名公式",
        "target": "directions",
        "snippet": (
            "【番茄吸量长书名铁律】书名必须 10–16 字大白话强钩子（如「让你A，你反手B？」「身份：离谱金手指+爽感结果」），"
            "0.5 秒看懂主角身份与爽点，严禁 4–6 字文青短名及《XX录》《XX簿》《XX手札》！"
        ),
    },
    {
        "id": "ban-cliche-names",
        "label": "🚫 禁AI烂大街重名",
        "target": "system",
        "snippet": (
            f"【反重名铁律】除非作者主动指定，严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频 AI 烂大街人名与地名；"
            "人名必须贴合题材、接地气、一眼好记。"
        ),
    },
    {
        "id": "golden-3-chapters-law",
        "label": "🔥 前300字爆冲突+黄金三章",
        "target": "directions",
        "snippet": (
            "【黄金三章铁律】第1章前300字必须直接抛出生死困局、正面冲突压迫或离奇异变并亮出金手指，严禁长篇世界观科普；"
            "第2章立刻首次反击兑现情绪与实利爽点；第3章扩大战果并甩出诱人追读硬钩子。"
        ),
    },
    {
        "id": "fun-cheat-trigger",
        "label": "⚡ 零憋屈趣味触发金手指",
        "target": "bible",
        "snippet": (
            "【趣味金手指防憋屈】金手指用贴合本书题材的「趣味触发条件/爽点阀门」（如击败强敌掠夺词条、触发隐藏支线、反差任务奖励）来控节奏，"
            "严禁为了虐主强行塞入折寿、吐血、失忆等憋屈反噬！"
        ),
    },
    {
        "id": "short-chapter-crowd-shock",
        "label": "📱 2000字短章三拍与围观震惊",
        "target": "bible",
        "snippet": (
            "【手机竖屏高频爽感】按 2000 字短章编排「矛盾起势 → 底牌/信息差破局 → 各方真实反应与格局变动 → 实利落袋」三拍闭环，"
            "每 300–500 字推进一个明确波峰，章尾卡在最吊胃口的瞬间，绝不硬塞模板化围观震惊。"
        ),
    },
    {
        "id": "smart-antagonist-matrix",
        "label": "🧠 反派有动机不脸谱",
        "target": "bible",
        "snippet": (
            "【立体对手设计】初期极品/强敌与中后期幕后大反派各有真实利益诉求与鲜明性格，打脸起来更解气、更有层次，绝不千篇一律。"
        ),
    },
    {
        "id": "echo-foreshadowing-web",
        "label": "🕸 跨卷长线大伏笔",
        "target": "bible",
        "snippet": (
            "【长线期待感】埋设 3–5 条抓人的身份/金手指来源/幕后真相长线伏笔，写清前期怎么自然露出冰山一角、十万字或卷末怎么引爆全场。"
        ),
    },
    {
        "id": "map-escalation-ladder",
        "label": "🗺️ 分卷换地图防疲劳",
        "target": "bible",
        "snippet": (
            "【长篇换挡阶梯】规划清晰的舞台升级阶梯（小场景立威 → 城市/宗门扬名 → 更大世界棋盘），确保 300 章以上持续有新花样可写。"
        ),
    },
]

CONCEPTION_SEED_IDEAS: list[dict[str, Any]] = [
    {
        "id": "seed-fanqie-zhutian-changsheng",
        "platform": "fanqie",
        "genre": "诸天无限",
        "channel": "male",
        "tropes": ["影视诸天长生慢穿", "武侠仙侠万界证道"],
        "title_hint": "诸天：从影视世界不死长生开始熬死万界",
        "golden_finger": "万界不老不死长生体 + 无主神自由穿梭时空珠：没有主神抹杀任务，一界扎根数十年见证沧海桑田、积累万界功法与底蕴证道长生",
        "seed": "去番茄发书的男频诸天长生慢穿文：没有主神空间、没有强制抹杀任务！主角身怀不老不死长生体与青铜时空珠，从港综民国九叔世界起步，一路慢穿武侠、古代王朝与仙侠诸天，熬死一代代绝世枭雄与仙帝，集万界道果超脱永恒！",
    },
    {
        "id": "seed-fanqie-zhutian-citiao",
        "platform": "fanqie",
        "genre": "诸天无限",
        "channel": "male",
        "tropes": ["主神空间轮回试炼", "副本词条无限掠夺面板"],
        "title_hint": "诸天：从首穿副本无限掠夺词条开始",
        "golden_finger": "副本词条无限掠夺面板：击杀副本强敌或打通隐藏结局即可剥离目标核心词条带回主空间，多世界词条叠加质变",
        "seed": "去番茄发书的男频诸天无限爽文：开局被强征进高危主神轮回空间，别人战战兢兢只想活着完成基础主线，主角觉醒副本词条无限掠夺面板，首穿诡秘僵尸义庄直接反杀Boss剥离金色词条带回结算，一路横推诸天万界！",
    },
    {
        "id": "seed-fanqie-niandai-ganshan",
        "platform": "fanqie",
        "genre": "年代重生",
        "channel": "male",
        "tropes": ["东北深山赶山打猎", "重回过去弥补妻女遗憾"],
        "title_hint": "重返1978：从长白山赶山打猎开始宠妻致富",
        "golden_finger": "四十年时代先知记忆 + 深山猎物与珍宝追踪视野：进山识踪猎野猪挖老山参，步步踩准改开风口让妻女过上红火日子",
        "seed": "去番茄发书的男频年代重生爽文：上一世混账害苦妻女，睁眼重返1978年大雪封山的东北林场！主角痛改前非背起老猎枪闯进长白山深林，靠着赶山寻宝视野和时代先知猎熊挖参、攒下第一桶金，把小家过成全林场最风光的大户！",
    },
    {
        "id": "seed-qidian-yingshi-gangzong",
        "platform": "qidian",
        "genre": "影视同人",
        "channel": "male",
        "tropes": ["港综警匪枭雄风云", "影视大杂烩融合世界"],
        "title_hint": "港综：从卧底开始，熬成香江地下教父",
        "golden_finger": "全知原著剧情先知记忆 + 影视人物天赋模板提取：洞悉港综融合世界各方暗棋，步步截胡风口与地盘成为一代传奇",
        "seed": "起点男频硬核港综影视穿越：穿越进八十年代各大经典港片融合的香江大世界，主角以小警员起步，凭剧情先知提前破局重案、布局地产航运与社团暗线，把原著所有意难平改写成一代香江传奇。",
    },
    {
        "id": "seed-fanqie-zhutian-yingshi",
        "platform": "fanqie",
        "genre": "诸天无限",
        "channel": "male",
        "tropes": ["影视武侠诸天", "隐藏支线与剧情先知"],
        "title_hint": "无限轮回：只有我知道全副本隐藏结局",
        "golden_finger": "隐藏支线与剧情先知眼：能直接看见每个诸天副本被主神掩盖的真正隐藏任务、宝物坐标与资深者陷阱",
        "seed": "去番茄发书的男频诸天无限流：全球进入诸天轮回试炼，所有轮回者都被坑死在普通主线上，唯独主角能看透每个武侠、末日、诡秘副本的隐藏真结局，开局截胡神功秘宝、反手坑杀红牌猎杀小队！",
    },
    {
        "id": "seed-qidian-zhutian-huidao",
        "platform": "qidian",
        "genre": "诸天无限",
        "channel": "male",
        "tropes": ["诡秘高危副本", "死亡回档推演模拟器"],
        "title_hint": "诸天回档：从零号副本开始",
        "golden_finger": "死亡回档推演模拟器：每个高危副本可无限次死亡读档保留情报与实战记忆，把必死局打成零伤完美通关",
        "seed": "起点男频硬核诸天无限：轮回副本死亡率高达九成，主角靠死亡回档推演把每一个绝命副本拆解得明明白白，一边用情报差反制高维猎杀者，一边将跨界带回的本源力量拼出主神空间的终极真相。",
    },
    {
        "id": "seed-fanqie-gaowu",
        "platform": "fanqie",
        "genre": "都市异能",
        "channel": "male",
        "tropes": ["高武词条觉醒", "万物词条+99强化"],
        "title_hint": "高武：让你觉醒废品，你反手召唤核武？",
        "golden_finger": "万物词条无限强化面板：每次击败对手或异兽就能攒强化点，把最烂F级铁片一路点成灭世神兵",
        "seed": "去番茄发书的男频都市高武爽文：全校觉醒仪式上主角抽到最废的F级铁锈天赋被当众退学羞辱，转头激活万物无限强化面板，随手给生锈菜刀点出+99词条一刀劈开测力碑！",
    },
    {
        "id": "seed-fanqie-guaitan",
        "platform": "fanqie",
        "genre": "规则怪谈",
        "channel": "male",
        "tropes": ["国运怪谈直播", "红字污染规则勘误眼"],
        "title_hint": "规则怪谈：我的选项有点叛逆",
        "golden_finger": "红字规则勘误与叛逆选项：一眼看穿被诡异篡改的伪规则，按叛逆提示反手利用守则漏洞反杀诡异",
        "seed": "去番茄发书的男频规则怪谈脑洞文：全球直播降临诡异副本，龙国连输三局全民绝望，主角被抽中后眼前跳出隐藏红字勘误——纸条写着千万别开门，系统直接标红这是诡异篡改的假规则，反手开门把诡异考官气懵！",
    },
    {
        "id": "seed-fanqie-xinsheng",
        "platform": "fanqie",
        "genre": "读心团宠",
        "channel": "female",
        "tropes": ["全家偷听豪门吃瓜", "全家偷听吃瓜吐槽心声"],
        "title_hint": "全家偷听我心声，炮灰真千金成了团宠",
        "golden_finger": "吃瓜吐槽系统：女主以为自己在心里偷偷吐槽全书狗血剧情，殊不知豪门亲哥、冷面总裁和恶毒婆婆全能听见她的心声",
        "seed": "去番茄发书的女频读心团宠甜爽文：女主穿成刚被认回豪门就会被假千金坑死的炮灰真千金，本想拿钱躺平摆烂，却不知全家都能听见她心里疯狂剧透渣男和绿茶的真面目，结果全员觉醒把她宠上天！",
    },
    {
        "id": "seed-fanqie-daoye",
        "platform": "fanqie",
        "genre": "都市神豪",
        "channel": "male",
        "tropes": ["未来情报商战", "未来七日商业情报日报"],
        "title_hint": "每天三条未来情报，我从负债干成商业巨鳄",
        "golden_finger": "未来七日商业情报日报：每天零点精准推送三条商业风口、捡漏孤品与资本陷阱情报，稳准狠逆袭成首富",
        "seed": "去番茄发书的男频都市神豪爽文：创业破产背债的草根青年意外激活未来七日商业情报日报，开局低价捡漏天价稀缺资产、反手狙击背刺自己的黑心资本，一路滚雪球干成幕后实业巨鳄！",
    },
    {
        "id": "seed-fanqie-80s",
        "platform": "fanqie",
        "genre": "年代致富",
        "channel": "female",
        "tropes": ["八零赶海摆摊首富", "赶海山货寻宝探测眼"],
        "title_hint": "重返1982：踹掉渣男后我靠赶海成首富",
        "golden_finger": "随身灵泉渔获探测视野：退潮滩涂底下哪里藏着大黄鱼、野生鲍鱼和沉船老物件一眼看穿，带着全家疯狂致富",
        "seed": "去番茄发书的女频年代致富爽文：重生回 1982 年被婆家逼着卖房凑彩礼的那天，女主当场撕毁婚约带着弟弟分家单干，靠着赶海探宝和超前经商脑子承包海产码头，狠狠打脸极品亲戚还被冷面硬汉船长护短宠爆！",
    },
    {
        "id": "seed-fanqie-history",
        "platform": "fanqie",
        "genre": "历史权谋",
        "channel": "male",
        "tropes": ["边关军工基建", "现代军工农业图纸库"],
        "title_hint": "让你去流放边关，你把荒城建成帝国首都？",
        "golden_finger": "工业基建百宝箱：只要收拢流民、修城造炮提升领地繁荣度就能解锁现代高产良种、水泥与火炮图纸",
        "seed": "去番茄发书的男频历史权谋基建爽文：穿成被权臣陷害流放苦寒北境的废皇子，京城所有人都等着看他冻死荒野，三年后朝廷派兵催粮，却傻眼看见荒漠里矗立起钢铁城墙和黑洞洞的红衣大炮！",
    },
    {
        "id": "seed-qidian-xianxia",
        "platform": "qidian",
        "genre": "玄幻修仙",
        "channel": "male",
        "tropes": ["凡人苟道长生", "长生寿元因果账本"],
        "title_hint": "苟在修仙界替老祖平账",
        "golden_finger": "因果账簿：可承接他人渡劫欠下的天道因果换取寿元与悟性，需合理周转因果防止天劫叠加",
        "seed": "起点男频长线修仙：修仙界大能个个欠着天道因果不敢飞升，底层小家族出身的账房弟子偶然得到因果账簿，步步稳健经营家族、周旋各方大能，在真实的修仙生态里苟出一条长生大道。",
    },
    {
        "id": "seed-qidian-coroner",
        "platform": "qidian",
        "genre": "历史权谋",
        "channel": "male",
        "tropes": ["大明挽天倾硬核", "无系统现代战略财政降维"],
        "title_hint": "大明验骨司",
        "golden_finger": "现代顶尖法医验尸与盐铁财政审计功底，无玄幻外挂，靠硬核考据与派系博弈破案掀桌",
        "seed": "起点男频硬核历史：嘉靖年间东南倭患与海禁账目纠缠成死局，被贬海县的刑部验骨小官从一具胸口嵌着官造铅弹的“倭寇尸体”里，挖出牵动内阁与江南织造的惊天私银线。",
    },
    {
        "id": "seed-qidian-eldritch",
        "platform": "qidian",
        "genre": "诡道克系",
        "channel": "male",
        "tropes": ["克苏鲁序列晋升", "旧日污染序列嫁接"],
        "title_hint": "深海灯油守则",
        "golden_finger": "旧日灯油刻度表：燃烧异常遗物可洞察诡异弱点，但油量越低越接近不可名状的低语",
        "seed": "起点诡秘克苏鲁：大雾封锁的百年殖民海港里，所有航海图一夜之间多出一座不存在的岛屿；刚接班的见习守灯人翻开染血值班日志，第一页写着：涨潮时千万别回应自己的名字。",
    },
    {
        "id": "seed-jinjiang-rivals",
        "platform": "jinjiang",
        "genre": "现言豪门",
        "channel": "female",
        "tropes": ["破镜重圆", "双强拉扯"],
        "title_hint": "并购案里的前任",
        "golden_finger": "顶级投行风控直觉 + 势均力敌的职场交锋与克制宿命拉扯",
        "seed": "晋江现言双强：三年前不告而别的女并购律师操盘百亿收购案，推开谈判室大门才发现，代表对方死守底牌的首席代表，正是当年被她亲手推开、如今克制又疯魔的前任。",
    },
    {
        "id": "seed-jinjiang-guyan",
        "platform": "jinjiang",
        "genre": "古言宫斗",
        "channel": "female",
        "tropes": ["古言权谋", "宿敌救赎"],
        "title_hint": "错诏",
        "golden_finger": "过目不忘与拆解朝堂密折的敏锐政略，在东宫风云中与宿敌互相试探又彼此托底",
        "seed": "晋江古言权谋：礼部最不起眼的起草女史在抄录废后诏书时，察觉朱笔背后真正要除掉的竟是她装病三年的死对头东宫詹事，两人在步步惊心的宫廷里被迫结盟、极限推拉。",
    },
    {
        "id": "seed-qimao-doomsday",
        "platform": "qimao",
        "genre": "科幻末世",
        "channel": "male",
        "tropes": ["末世囤货", "重生逆袭"],
        "title_hint": "冰封末世：我借百亿囤空全球安全屋",
        "golden_finger": "无限保鲜随身大仓库 + 重生前世记忆，提前七天薅秃渣女前妻和黑心老板的钱疯狂囤物资",
        "seed": "七猫/番茄末世重生爽文：上一世惨遭吸血女友和邻居分食，重生回全球零下八十度极寒降临前七天，主角反手抵押仇人资产、打造堡垒安全屋囤满十辈子吃不完的火锅牛排，坐看极品们在暴雪里哭着敲门！",
    },
]

CONCEPTION_PROMPT_PRESETS: list[dict[str, Any]] = [
    {
        "id": "qidian-platinum-pitch",
        "name": "起点白金 · 黄金十问商业内投立项套",
        "badge": "起点男频首推",
        "channel_fit": "起点玄幻修仙 / 家族修仙 / 都市灵异 / 科幻末世",
        "genres": ["玄幻修仙", "都市异能", "诸天无限", "科幻末世", "游戏异界", "奇幻西幻"],
        "linked_suite_id": "qidian-xuanhuan-power",
        "summary": "对标起点资深责编内投十问：4–7字大气意象名或精悍设定名、力量体系严密、金手指成长阶梯清晰、配角智商在线与12万字上架爆点。",
        "system_prompt": (
            "你是一位拥有十年起点中文网签约与畅销榜经验的资深频道总编辑与长篇架构师。\n"
            "【起点立项核心标准】\n"
            "1. 书名大气凝练有信任感：采用 4–7 字意象流（如《玄鉴仙族》《夜无疆》《捞尸人》）或 7–12 字反套路精悍设定流（如《苟在武道世界成圣》《没钱修什么仙？》），拒绝廉价口水标题党。\n"
            "2. 差异化与纵深感：开篇迅速立住核心卖点，同时为 100 万字以上留足世界观层次与换地图空间。\n"
            "3. 金手指边界清晰：写明机制玩法、升级阶梯与合理约束，防止中后期战力通胀崩盘。\n"
            "4. 活人群像不降智：反派与配角有真实利益动机与鲜明性格，杜绝文青企划黑话（如“利益断层线、执律司、回声测试”）。\n"
            f"5. 反 AI 重名：除非作者指定，严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等机器高频重名。\n"
            "6. 严格遵守作者选定的视角、平台与篇幅；只输出严格合法的 JSON 对象，不加任何寒暄。"
        ),
        "directions_prompt": (
            "请围绕作者的点子与规格，按起点签约内投标准构思 3 套气质与破局路径截然不同的商业立项方案：\n"
            "- 方案 1：主打【高概念强冲突逆袭 + 清晰体系升级】；\n"
            "- 方案 2：主打【信息差智斗 / 反套路破局 + 势力博弈】；\n"
            "- 方案 3：主打【家族/基建/群像成长 + 长线世界观揭秘】。\n"
            "每套方案必须给出符合起点审美的拟定书名、一句话高概念卖点、扎实故事主线、立体主角与开局对手、具体可落地的金手指机制与边界、黄金三章逐章爆点、长线大伏笔，以及毒舌主编的真实内投评分（0-100）与防崩盘忠告。"
        ),
        "bible_prompt": (
            "请按起点高订长篇标准输出立体企划、设定卡与开局细纲：保证世界观与力量体系自洽、金手指前中后期可演进、黄金三章抓住内投编辑、前 12–15 万字铺出极具期待感的上架高潮，用干净鲜活的创作语言表达，拒绝空泛黑话。"
        ),
    },
    {
        "id": "fanqie-golden3-hook",
        "name": "番茄爆款 · 10万字验证期高完读立项套",
        "badge": "番茄/七猫首推",
        "channel_fit": "番茄高完读节奏通用（自动按男频/女频与所选题材精准隔离）",
        "genres": ["诸天无限", "玄幻修仙", "诡道克系", "都市异能", "都市神豪", "系统脑洞", "规则怪谈", "历史权谋", "科幻末世", "游戏轻小说", "古言宅斗", "现言豪门", "穿书自救", "年代致富", "读心团宠", "快穿攻略", "女强修仙", "悬疑救赎"],
        "linked_suite_id": "fanqie-fast-hook",
        "summary": "专为番茄小说免费信息流、35%+听书人群与 10 万字验证期算法打造：10–16 字高点击率大白话长书名、零憋屈趣味金手指、前 300 字进冲突亮挂、2000 字竖屏短章对齐「黄金三章→2万字首测→5-6万字首秀PK→10万字验证期」，且严格按确诊频道与题材生成绝不串味。",
        "system_prompt": (
            "你是深谙 2025–2026 番茄小说巅峰榜、CTR 点击率、35%+ 听书（TTS）习惯与 10 万字验证期算法的头部爆款主编。\n"
            "【番茄爆款生死铁律】\n"
            "1. 书名广告牌：10–16 字大白话强钩子直显题材身份与爽感预期（跳过 4–7 字文青短名与《XX录》《XX档案》）。\n"
            "2. 零憋屈趣味金手指：0.5 秒看懂且首章能用，触发条件写成趣味规则或博弈阀门（不强加折寿/吐血/失忆虐主）。\n"
            "3. 竖屏听书顺耳：主语清晰大白话、具象可画面化，起顺口正常人名，跳过企划黑话与电视剧汇报腔。\n"
            "4. 首卷四阶段商业漏斗（⚠️ 仅管第 1 卷前期验书，绝不是全书大结局）：黄金三章（1-3章前300字进冲突）→ 2万字首测（4-10章）→ 5-6万字首秀PK（11-30章）→ 10万字验证期首卷大高潮（31-50章推开第2卷，全书按总卷数长线控盘）；只输出严格合法 JSON。"
        ),
        "directions_prompt": (
            "紧扣作者确诊频道、细分题材与金手指跑道，按高点击率、高完读与听书习惯构思 3 套一眼上头、不同切入角的方案："
            "给出 10–16 字高点击率大白话书名、直白爽点钩子、零憋屈金手指玩法、开局对手、黄金三章逐章节奏、支撑百万字跨卷升维大期待感与主编评分。"
        ),
        "bible_prompt": (
            "请严格用番茄爆款实操大白话展开设定、总纲与章纲：严守本书确诊的频道、细分题材与专属地基四柱，全程零文青黑话、零抽象电视剧梗概、零折寿虐主憋屈设定、零跨频跨题材串味；全书总纲与分卷路线必须严格按作者设定的百万字多卷总篇幅长线控盘，其中第 1 卷节奏对齐「黄金三章加书架（1-3章）→ 2万字首测保完读（4-10章）→ 5-6万字新书首秀PK（11-30章）→ 10万字验证期首卷大高潮（31-50章，绝不是全书结局，必须推开第2卷更大舞台）」；每章适配 2000 字竖屏听书短章，写清直白吸睛章名、开篇 300 字切口、实利落袋与章末硬卡点钩子。"
        ),
    },
    {
        "id": "mystery-rule-closedloop",
        "name": "诡秘悬疑 · 规则怪谈与高智商反转立项套",
        "badge": "悬疑智斗专精",
        "channel_fit": "规则怪谈 / 中式民俗诡异 / 克苏鲁 / 刑侦悬疑",
        "genres": ["悬疑推理", "克苏鲁诡异", "诸天无限"],
        "linked_suite_id": "mystery-rule-horror",
        "summary": "专攻诡异压迫感、严密守则漏洞、公平物证链与反转爆点：每一条异常规则自洽可推演，同时兼顾番茄脑洞爽感或起点诡秘质感。",
        "system_prompt": (
            "你是精通规则怪谈、中式民俗诡异、克苏鲁序列与高智商推理的首席策划主编。\n"
            "【诡秘悬疑立项铁律】\n"
            "1. 诡异感来自「熟悉日常里的微小错位」，异常守则或超自然规则须自洽且留有可推演漏洞，破局依靠前文可见线索、时间差或条文漏洞。\n"
            "2. 按目标平台匹配书名与语域（快节奏信息流直白抓人 vs 精品连载冷峻氛围）；自然起顺口人名、避开常见套名，只输出合法 JSON。"
        ),
        "directions_prompt": (
            "请围绕作者点子，构思 3 套逻辑扎实、画面感极强、让人忍不住往下追读的悬疑/怪谈立项方案：\n"
            "- 方案 1：封闭空间致命规则怪谈 + 规则漏洞逆向反杀；\n"
            "- 方案 2：现实日常异变调查 + 信息差智斗反转；\n"
            "- 方案 3：诡秘超凡世界观 + 层层剥开的终极真相。\n"
            "写清贴合目标平台的吸睛书名、一句话高概念钩子、主角鲜明职业与特殊能力/应对手段、首案核心规则矛盾、黄金三章层层升级的悬念反转、长线大伏笔，以及主编打分与排雷点评。"
        ),
        "bible_prompt": (
            "请展开为清晰的悬疑/规则怪谈企划、角色与规则卡及逐章施工图：明确核心诡异规则与可利用漏洞、真线索与合理误导、主角智斗反制动作以及每章令人脊背发凉或拍案叫绝的章尾反转。"
        ),
    },
    {
        "id": "snowflake-savethecat",
        "name": "全题材通用 · 高概念商业故事骨架套",
        "badge": "全题材通用",
        "channel_fit": "全题材长篇通用 / 节奏与人物双驱动",
        "genres": [],
        "linked_suite_id": "flagship-deslop-serial",
        "summary": "融合雪花写作法与商业节拍：从一句话高概念出发，确保人物动机立得住、事件因果环环相扣、每卷有高潮升级，拒绝流水账与套话。",
        "system_prompt": (
            "你是一位精通中文网文连载节奏与国际商业故事架构的金牌总编辑。\n"
            "【商业故事骨架铁律】\n"
            "1. 人物欲望与对手博弈鲜明，剧情由因果推演咬合，每阶段胜利顺势推开更大舞台与更刺激的悬念。\n"
            "2. 贴合目标平台书名规律与活人语言质感，起顺口自然人名、避开常见套名，只返回严格合法 JSON。"
        ),
        "directions_prompt": (
            "请围绕作者点子，构思 3 套结构扎实、辨识度极高的商业立项方案：\n"
            "- 方案 1：强冲突快切入 + 迫切目标倒计时；\n"
            "- 方案 2：身份反差/秘密底牌 + 爽感反转博弈；\n"
            "- 方案 3：成长升级/势力发展 + 震撼人心的长线真相。\n"
            "写清符合目标平台规律的书名、一句话高概念、主角与强劲对手、核心能力/破局筹码、黄金三章推进节点、长线伏笔与主编锐评。"
        ),
        "bible_prompt": (
            "请将选定方案扎实落地为清晰可读的总纲、设定卡与逐章细纲：语言自然生动，确保每章都有明确的冲突目标、实质阻力、爽感或转折结果与强追读钩子。"
        ),
    },
    {
        "id": "jinjiang-tension-cast",
        "name": "晋江女频 · 极品人设与极限拉扯立项套",
        "badge": "女频情感张力",
        "channel_fit": "晋江/番茄女频 / 现言甜宠 / 古言权谋 / 破镜重圆 / 群像救赎",
        "genres": ["古言宫斗", "现言豪门", "年代种田", "轻小说二次元"],
        "linked_suite_id": "jinjiang-emotional-subtext",
        "summary": "专攻高辨识度清醒女主、极品 CP 情感推拉、身份错位绑定与事业感情双高光，彻底告别油腻工业糖精与低智雌竞。",
        "system_prompt": (
            "你是深耕高收藏高口碑与爆款女频赛道的资深情感与群像总编辑。\n"
            "【女频爆款立项铁律】\n"
            "1. 主角独立清醒有辨识度，CP 身份错位与情感推拉咬合事业/搞钱/破局事件交锋（告别悬浮工业糖精与爹味台词）。\n"
            "2. 按目标平台精准适配书名与节奏，起顺口自然人名、避开常见套名，只输出合法 JSON。"
        ),
        "directions_prompt": (
            "请围绕作者点子，构思 3 套人设极具记忆点、情感张力与爽感兼具的女频商业立项方案：\n"
            "- 方案 1：身份错位 / 双强极限拉扯 + 危机被迫绑定；\n"
            "- 方案 2：清醒大女主逆风搞钱/复仇 + 偏爱护短火葬场；\n"
            "- 方案 3：秘密马甲 / 穿书读心 / 重生改命 + 温暖群像团宠。\n"
            "写透适配目标平台的吸睛书名、高概念卖点、主角鲜活人设、核心 CP 或对手、破局筹码/金手指、黄金三章极具张力的初遇与立威桥段、长线伏笔与主编打分。"
        ),
        "bible_prompt": (
            "请将选定女频方案展开为高口碑总纲、鲜活人物关系卡与双线章纲：确保每章既有痛快的现实事件/事业推进，又有细腻戳人的关系拉扯或情感高光，彻底杜绝男频式粗暴套话与低智雌竞。"
        ),
    },
    {
        "id": "historical-grit-strategy",
        "name": "历史争霸 · 时代风云与智斗破局立项套",
        "badge": "历史争霸/权谋",
        "channel_fit": "历史架空 / 朝堂权谋 / 边疆基建争霸 / 年代商战",
        "genres": ["历史架空", "严肃/出版长篇"],
        "linked_suite_id": "literary-historical-grit",
        "summary": "兼顾硬核历史质感与酣畅破局爽感：扎根钱粮、兵马、官制或降维基建，让朝堂与沙场博弈真实过瘾、不儿戏不降智。",
        "system_prompt": (
            "你是精通历史架空、朝堂权谋、边疆争霸与历史脑洞基建的资深连载总编辑。\n"
            "【历史争霸立项铁律】\n"
            "1. 冲突落在真实具体的钱粮、兵权、税赋、科举、军工基建或生存危机上，对手盟友各有老辣算盘，破局靠见识、谋略或降维打击。\n"
            "2. 书名与语域按目标平台适配；起顺口自然人名、避开常见套名，只返回严格合法 JSON。"
        ),
        "directions_prompt": (
            "请围绕作者点子，构思 3 套格局清晰、冲突锋利的历史/争霸立项方案：\n"
            "- 方案 1：底层小官/流放皇子硬核破案或边关基建逆袭；\n"
            "- 方案 2：财政/军工降维打击，以实利聚势逐鹿天下；\n"
            "- 方案 3：世家倾轧与朝堂暗战，借大势反客为主掀桌。\n"
            "写透适配目标平台的书名、一句话卖点、主角破局手段、首局政敌与派系、黄金三章紧凑入局钩子、长线暗线与主编点评。"
        ),
        "bible_prompt": (
            "请展开为扎实的历史争霸总纲、派系人物档案卡与开局卷章细纲：写清时代困局、主角破局实招、势力升级路线与每章极具爽感或悬念的推进节点。"
        ),
    },
]


def _get_conception_preset(preset_id: str | None) -> dict[str, Any]:
    wanted = str(preset_id or "").strip()
    for item in CONCEPTION_PROMPT_PRESETS:
        if item["id"] == wanted:
            return item
    return CONCEPTION_PROMPT_PRESETS[0]


def _read_saved_conception_prompts(conn: sqlite3.Connection, moyu_prompt_templates: Any) -> dict[str, str]:
    rows = conn.execute(
        f"SELECT action, body FROM {moyu_prompt_templates.TABLE} "
        "WHERE is_builtin = 0 AND action IN (?, ?, ?, ?) ORDER BY updated_at, rowid",
        (
            CONCEPTION_CUSTOM_ACTIONS["system"],
            CONCEPTION_CUSTOM_ACTIONS["directions"],
            CONCEPTION_CUSTOM_ACTIONS["bible"],
            "planning.stage",
        ),
    ).fetchall()
    by_action: dict[str, str] = {}
    for row in rows:
        by_action[str(row["action"])] = str(row["body"])
    return {
        "system_prompt": by_action.get(CONCEPTION_CUSTOM_ACTIONS["system"], ""),
        "directions_prompt": by_action.get(CONCEPTION_CUSTOM_ACTIONS["directions"], ""),
        "bible_prompt": by_action.get(CONCEPTION_CUSTOM_ACTIONS["bible"], ""),
        "planning_stage_prompt": by_action.get("planning.stage", ""),
    }


def _merge_saved_conception_prompts(
    conn: sqlite3.Connection,
    moyu_prompt_templates: Any,
    req_custom: Mapping[str, Any] | None,
) -> dict[str, str]:
    """合并本次请求 custom_prompts 与用户通过「存为我的默认」持久化的立项自定义提示词。"""
    saved = _read_saved_conception_prompts(conn, moyu_prompt_templates)
    req = req_custom if isinstance(req_custom, Mapping) else {}
    merged: dict[str, str] = {}
    for key in ("system_prompt", "directions_prompt", "bible_prompt"):
        req_val = str(req.get(key) or "").strip()
        if req_val:
            merged[key] = req_val
        elif saved.get(key):
            merged[key] = str(saved[key]).strip()
    return merged


def _save_conception_prompts(
    conn: sqlite3.Connection,
    moyu_prompt_templates: Any,
    data: Mapping[str, Any],
) -> dict[str, Any]:
    table = moyu_prompt_templates.TABLE
    if data.get("reset") is True:
        deleted = conn.execute(
            f"DELETE FROM {table} WHERE is_builtin = 0 AND action IN (?, ?, ?)",
            tuple(CONCEPTION_CUSTOM_ACTIONS.values()),
        ).rowcount
        moyu_prompt_templates._refresh(conn)
        return {
            "reset": True,
            "removed_count": int(deleted or 0),
            "saved_prompts": _read_saved_conception_prompts(conn, moyu_prompt_templates),
        }

    stamp = moyu_prompt_templates._now()
    saved_keys: list[str] = []
    field_map = (
        ("system", "system_prompt"),
        ("directions", "directions_prompt"),
        ("bible", "bible_prompt"),
    )
    for slot, payload_key in field_map:
        if payload_key not in data:
            continue
        raw_val = data.get(payload_key)
        if raw_val is None:
            continue
        if not isinstance(raw_val, str):
            raise ValueError("立项提示词必须为文字内容")
        text = raw_val.strip()
        action = CONCEPTION_CUSTOM_ACTIONS[slot]
        tpl_id, tpl_name = _CONCEPTION_TEMPLATE_IDS[slot]
        if not text:
            conn.execute(f"DELETE FROM {table} WHERE is_builtin = 0 AND action = ?", (action,))
            continue
        if len(text) > 100_000:
            raise ValueError("提示词正文不能超过 100000 字符")
        existing = conn.execute(f"SELECT id FROM {table} WHERE id = ?", (tpl_id,)).fetchone()
        if existing is not None:
            conn.execute(
                f"UPDATE {table} SET name = ?, body = ?, version = version + 1, updated_at = ? WHERE id = ?",
                (tpl_name, text, stamp, tpl_id),
            )
        else:
            conn.execute(
                f"INSERT INTO {table}(id, action, name, body, is_builtin, version, created_at, updated_at) "
                "VALUES(?, ?, ?, ?, 0, 1, ?, ?)",
                (tpl_id, action, tpl_name, text, stamp, stamp),
            )
        saved_keys.append(payload_key)

    if "planning_stage_prompt" in data and data.get("planning_stage_prompt") is not None:
        ps_raw = data.get("planning_stage_prompt")
        if not isinstance(ps_raw, str):
            raise ValueError("分阶段规划提示词必须为文字内容")
        ps_text = ps_raw.strip()
        if ps_text:
            check = moyu_prompt_templates.validate_template_variables("planning.stage", ps_text)
            if check["missing"] or check["unknown"]:
                raise ValueError("分阶段规划提示词必须保留 {{stage_label}} 占位符且不得含未知变量")
            ps_id = "pt_conception_planning_stage"
            ps_name = "分阶段规划指令 · 自定义"
            existing = conn.execute(f"SELECT id FROM {table} WHERE id = ?", (ps_id,)).fetchone()
            if existing is not None:
                conn.execute(
                    f"UPDATE {table} SET name = ?, body = ?, version = version + 1, updated_at = ? WHERE id = ?",
                    (ps_name, ps_text, stamp, ps_id),
                )
            else:
                conn.execute(
                    f"INSERT INTO {table}(id, action, name, body, is_builtin, version, created_at, updated_at) "
                    "VALUES(?, 'planning.stage', ?, ?, 0, 1, ?, ?)",
                    (ps_id, ps_name, ps_text, stamp, stamp),
                )
            saved_keys.append("planning_stage_prompt")

    moyu_prompt_templates._refresh(conn)
    return {
        "reset": False,
        "saved_keys": saved_keys,
        "saved_prompts": _read_saved_conception_prompts(conn, moyu_prompt_templates),
    }


def _salvage_json_objects_from_array(raw_text: str, array_key: str) -> list[dict[str, Any]]:
    cleaned = re.sub(
        r"<\s*(?:think|analysis|reasoning)\s*>[\s\S]*?<\s*/\s*(?:think|analysis|reasoning)\s*>",
        "",
        str(raw_text or ""),
        flags=re.IGNORECASE,
    ).strip()
    key_idx = cleaned.find(f'"{array_key}"')
    arr_start = cleaned.find("[", key_idx if key_idx >= 0 else 0)
    if arr_start < 0:
        return []
    objects: list[dict[str, Any]] = []
    in_str = False
    escaped = False
    depth = 0
    obj_start = -1
    for i in range(arr_start + 1, len(cleaned)):
        ch = cleaned[i]
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
            continue
        if ch == "{":
            if depth == 0:
                obj_start = i
            depth += 1
        elif ch == "}":
            if depth > 0:
                depth -= 1
                if depth == 0 and obj_start >= 0:
                    snippet = cleaned[obj_start:i + 1]
                    try:
                        parsed = json.loads(snippet)
                        if isinstance(parsed, dict):
                            objects.append(parsed)
                    except json.JSONDecodeError:
                        fixed = re.sub(r",\s*([}\]])", r"\1", snippet)
                        try:
                            parsed = json.loads(fixed)
                            if isinstance(parsed, dict):
                                objects.append(parsed)
                        except json.JSONDecodeError:
                            pass
                    obj_start = -1
        elif ch == "]" and depth == 0:
            break
    return objects


def _call_conception_llm(
    moyu_provider: Any,
    cfg: Mapping[str, Any],
    system_prompt: str,
    user_prompt: str,
    *,
    preferred_max_tokens: int = 16384,
    temperature: float = 0.7,
    idle_timeout: int = 150,
    total_timeout: int = 300,
    stage_label: str = "",
    telemetry_out: dict[str, Any] | None = None,
    task: str = "outline",
    service: Any = None,
    pid: str = "",
    bid: str = "main",
) -> tuple[dict[str, Any] | None, str]:
    caps = moyu_provider.resolve_model_capabilities(
        str(cfg.get("model") or ""),
        str(cfg.get("base_url") or ""),
    )
    cap_out = int(caps.get("max_output_tokens") or 0)
    user_max = int((cfg.get("task_max_tokens") or {}).get(task, cfg.get("max_tokens", preferred_max_tokens)))
    tok_limit = min(preferred_max_tokens, user_max, cap_out or 64000)

    last_err: Exception | None = None
    allow_usage = True
    strip_stale_thinking = False
    # HTTP 400 already has one audited clamp in the provider. For 422 allow
    # one explicit smaller ceiling, never a sequence of guessed output limits.
    for limit_attempt in range(2):
        for _retry_i in range(3):
            runtime_cfg, call_params = _sanitize_studio_runtime_cfg(
                cfg,
                task=task,
                default_temperature=temperature,
                connect_timeout=15,
                idle_timeout=idle_timeout,
                total_timeout=total_timeout,
                enable_usage=allow_usage,
                prefer_task_temp=True,
                strip_thinking=strip_stale_thinking,
            )
            t0 = time.monotonic()
            try:
                _st_label = str(stage_label or task or "conception")
                if _st_label.startswith("refine:"):
                    _c_title, _c_role = f"靶向意见微调（{_st_label.split(':', 1)[1]}）", "立项微调师"
                elif _st_label.startswith("foundation"):
                    _c_title, _c_role = "开书工坊 · 题材地基生成", "开书策划"
                elif _st_label.startswith("outline"):
                    _c_title, _c_role = "开书工坊 · 总纲与首卷规划", "开书策划"
                elif _st_label.startswith("chapters"):
                    _c_title, _c_role = "开书工坊 · 黄金章纲生成", "开书策划"
                elif _st_label == "directions":
                    _c_title, _c_role = "开书工坊 · 商业方向构思", "开书策划"
                else:
                    _c_title, _c_role = f"开书工坊 · {_st_label}", "开书策划"
                with moyu_trace.trace_meta(
                    project_id=pid,
                    branch_id=bid,
                    title=_c_title,
                    role_label=_c_role,
                    channel="studio",
                    stage_label=_st_label,
                ):
                    reply = _studio_chat_completion(
                        moyu_provider, runtime_cfg,
                        [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                        service=service, pid=pid, bid=bid, stage_label=stage_label or task,
                        task=task,
                        response_format="text",
                        max_tokens=tok_limit,
                        stream=True,
                        parameters=call_params or None,
                    )
                latency_ms = int((time.monotonic() - t0) * 1000)
                raw_text = str(reply.get("text") or "")
                usage = _optional_mapping(reply.get("usage"))
                comp_details = _optional_mapping(usage.get("completion_tokens_details"))
                pt = _valid_token_count(usage.get("prompt_tokens"))
                ct = _valid_token_count(usage.get("completion_tokens"))
                rt = _valid_token_count(comp_details.get("reasoning_tokens") or usage.get("reasoning_tokens"))
                req_model = str(cfg.get("model") or "")
                ret_model = str(reply.get("returned_model") or reply.get("model") or req_model)
                run_id = str(reply.get("_studio_run_id") or "")
                if isinstance(telemetry_out, dict):
                    telemetry_out.update({
                        "ai_run_id": run_id,
                        "max_tokens": tok_limit,
                        "stage": stage_label or "conception",
                        "model": req_model,
                        "returned_model": ret_model,
                        "latency_ms": latency_ms,
                        "prompt_chars": len(system_prompt) + len(user_prompt),
                        "output_chars": len(raw_text),
                        "prompt_tokens": pt,
                        "completion_tokens": ct,
                        "reasoning_tokens": rt,
                    })
                try:
                    sys.stderr.write(
                        f"[studio-ai] stage={stage_label or 'conception'} model={req_model} returned={ret_model} "
                        f"latency={latency_ms}ms prompt_chars={len(system_prompt) + len(user_prompt)} "
                        f"out_chars={len(raw_text)} prompt_tok={pt} completion_tok={ct} reasoning_tok={rt}\n"
                    )
                    sys.stderr.flush()
                except Exception:
                    pass
                parsed = _strip_think_and_parse_json(raw_text)
                return parsed, raw_text
            except Exception as exc:
                last_err = exc
                err_blob = _exc_error_blob(exc)
                audit = {}
                if isinstance(exc, ProviderError):
                    audit = exc.partial_result.get("request_audit") or {}
                    # Keep the smaller limit across any later option repair.
                    tok_limit = audit.get("provider_clamped_max_tokens") or tok_limit
                if (allow_usage and _is_stream_options_error(err_blob)
                        and _can_remove_rejected_option(exc, "stream_options")):
                    allow_usage = False
                    continue
                if (not strip_stale_thinking and _is_thinking_param_error(err_blob)
                        and _can_remove_rejected_option(exc, "thinking", "reasoning", "reasoning_effort")):
                    strip_stale_thinking = True
                    continue
                if (limit_attempt == 0 and isinstance(exc, ProviderError)
                        and exc.code == "provider_http_error" and exc.http_status == 422
                        and not audit.get("attempts")):
                    from .moyu_provider import _parse_max_tokens_ceiling
                    ceiling = _parse_max_tokens_ceiling(exc.provider_detail, tok_limit)
                    if ceiling is not None:
                        tok_limit = ceiling
                        break
                raise
    if last_err is not None:
        raise last_err
    return None, ""


def _clean_conception_name(
    raw: Any,
    *,
    reject_cliche: bool = False,
    fast_dopamine: bool = False,
) -> str:
    text = re.sub(r"[（(][^）)]*[）)]", "", str(raw or "").strip())
    text = re.split(r"[、,，/｜|·\s]", text)[0].strip()
    if not text or len(text) > 24 or text in _CONCEPTION_GENERIC_NAMES:
        return ""
    if reject_cliche:
        if text in _CONCEPTION_AI_CLICHE_NAMES:
            return ""
        if fast_dopamine and text == "周临渊":
            return ""
    return text


def _format_conception_spec_summary(spec: Mapping[str, Any]) -> str:
    channel = str(spec.get("channelLabel") or spec.get("channel") or "长篇连载").strip()
    plat = _platform_profile(_resolve_platform_id(spec))
    genre = str(spec.get("genre") or "玄幻修仙").strip()
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_text = " + ".join(tropes) if tropes else "传统主线"
    pov = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    total_ch = max(3, min(5000, int(spec.get("totalChapters") or 300)))
    total_vol = max(1, min(60, int(spec.get("totalVolumes") or max(1, round(total_ch / 50)))))
    wpc = max(1000, min(10000, int(spec.get("wordsPerChapter") or plat.get("default_wpc") or 3000)))
    wan = round(total_ch * wpc / 10000, 1)
    wan_txt = f"{int(round(wan))} 万字" if wan >= 10 else f"{wan:g} 万字"
    extras: list[str] = []
    gf = str(spec.get("goldenFinger") or spec.get("goldenFingerType") or "").strip()
    if gf:
        extras.append(f"金手指：{gf[:40]}")
    arch = str(spec.get("archetype") or "").strip()
    if arch and arch not in {"auto", "不限"}:
        extras.append(f"底色：{arch}")
    rom = str(spec.get("romance") or "").strip()
    if rom and rom not in {"auto", "不限"}:
        extras.append(f"感情线：{rom}")
    pace = str(spec.get("pacing") or "").strip()
    if pace and pace not in {"auto", "不限"}:
        extras.append(f"节奏：{pace}")
    extra_suffix = (" · " + " · ".join(extras)) if extras else ""
    return f"{channel} · {plat['label']} · {genre} · {trope_text} · {pov} · 共 {total_vol} 卷 · 预计 {total_ch} 章（单章 {wpc} 字，约 {wan_txt}）{extra_suffix}"


def _build_conception_directions_messages(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    preset: Mapping[str, Any],
    custom_prompts: Mapping[str, Any] | None = None,
    refinement_note: str = "",
    base_direction: Mapping[str, Any] | None = None,
    regenerate_mode: str = "fresh",
) -> tuple[str, str]:
    plat_id = _resolve_platform_id(spec, seed_idea, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    channel_id = _resolve_channel_id(spec, seed_idea)
    gc = _resolve_genre_charter(str(spec.get("genre") or ""), channel_id)
    effective_preset = _resolve_effective_conception_preset(plat_id, plat, preset)
    cp_clean = _resolve_effective_custom_prompts(custom_prompts, effective_preset)
    charter_section = _build_genre_charter_prompt_section(spec, plat_id, seed_idea, stage="directions")
    route_contract = _build_locked_route_contract_block(
        spec=spec, plat=plat, channel_id=channel_id, gc=gc, seed_idea=seed_idea, stage="directions",
    )
    sys_prompt = _compose_conception_system_prompt(cp_clean, effective_preset, plat, channel_id)
    dir_prompt = str(cp_clean.get("directions_prompt") or effective_preset["directions_prompt"]).strip()
    title_line = (
        f"暂定书名：《{title}》（可沿用，也请按【{plat['label']} × {gc['label']}】书名公式在 suggested_title 中给出更具点击率的新书名）"
        if title
        else f"暂定书名：作者尚未起名，请你严格按【{plat['label']} × {gc['label']}】爆款书名公式为每套方案拟定 1 个高点击率书名填入 suggested_title！"
    )
    seed_line = (
        f"作者补充点子 / 脑洞：\n{seed_idea}"
        if seed_idea
        else f"作者已通过四维确诊台锁死「{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {plat['label']} · {gc['label']}」方向与金手指，请严格沿该跑道构思 3 套差异化爆款方案！"
    )
    hero_hint = str(spec.get("protagonistName") or "").strip()
    raw_arch = str(spec.get("archetype") or "").strip()
    raw_rom = str(spec.get("romance") or "").strip()
    raw_pace = str(spec.get("pacing") or "").strip()
    style_hints: list[str] = []
    if raw_arch and raw_arch not in {"auto", "不限"}:
        style_hints.append(f"爽点/主角底色「{raw_arch}」")
    if raw_rom and raw_rom not in {"auto", "不限"}:
        style_hints.append(f"感情线「{raw_rom}」")
    if raw_pace and raw_pace not in {"auto", "不限"}:
        style_hints.append(f"节奏「{raw_pace}」")
    style_line = "｜".join(style_hints) if style_hints else "顺着已确诊频道、题材与平台调性发挥"
    cost_schema = (
        "趣味触发条件、冷却或爽点放大规则（不写折寿/吐血/失忆虐主）"
        if plat["fast_dopamine"]
        else "清晰成长边界、冷却条件或代价约束"
    )
    conflict_schema = (
        f"贯穿全书的【{gc['label']}】爽点升级主线"
        if plat["fast_dopamine"]
        else f"贯穿全书的【{gc['label']}】核心矛盾与成长主线"
    )
    schema_hint = (
        '{"directions":['
        f'{{"suggested_title":"符合【{plat["label"]} × {gc["label"]}】点击率公式的爆款书名","title":"4-10字同题材切入角",'
        f'"tag":"{gc["label"]}细分赛道短标签",'
        '"high_concept":"一句 0.5 秒上头的大白话钩子","core_selling_point":"2-3句有画面感的白话追读爽点与反差抓手",'
        '"premise":"180-320字清晰生动的故事主线",'
        '"protagonist":{"name":"贴合题材主角名","identity":"身份反差","personality":"鲜活性格","desire":"迫切目标","flaw":"性格特色/软肋"},'
        '"antagonist":{"name":"初期对手","identity":"身份关系","conflict_drive":"利益碰撞动机"},'
        f'"golden_finger":{{"name":"紧贴已确诊金手指名称","mechanism":"具体玩法与首章爽点","upgrade_path":"前中后期升级","hard_cost":"{cost_schema}"}},'
        '"world_rule":"三句话讲清的核心舞台与规矩","location":"开篇具体场景",'
        f'"conflict":"{conflict_schema}","hook":"第1章结尾追读硬钩子",'
        '"golden_three_chapters":["第1章：前300字切口与亮挂","第2章：首次痛快反击","第3章：扩大战果与大悬念钩子"],'
        '"foreshadowing":"中后期大爆点伏笔",'
        '"chief_editor_score":86,"chief_editor_verdict":"主编点评：书名点击率亮点与开书避坑提醒"}'
        "]}"
    )

    is_polish_current = regenerate_mode == "polish_current" and isinstance(base_direction, Mapping) and bool(base_direction)
    edit_anchor_lines: list[str] = []
    clean_base_dir, overridden_anchors = _sanitize_base_direction_against_spec(base_direction, spec)
    if is_polish_current or regenerate_mode == "from_edits" or clean_base_dir or refinement_note:
        edit_anchor_lines.append("")
        edit_anchor_lines.append("【作者手动改动与微调锚点（最高优先级）】")
        if overridden_anchors:
            edit_anchor_lines.append(
                "- ⚠️【上方核心设定变更覆盖声明（绝对压倒旧草稿）】：\n  "
                + "\n  ".join(f"· {item}" for item in overridden_anchors)
                + "\n  → 与新设定冲突的旧草稿机制一律抛弃重造，严禁新旧杂交缝合！"
            )
        if is_polish_current:
            edit_anchor_lines.append(
                "- 【原位精修当前选中方案（仅 1 套）】保留原有开局钩子、高冲突场景与主角人设（冲突新设定者除外），丝滑升级写入新金手指与意见。"
            )
        elif regenerate_mode == "from_edits":
            edit_anchor_lines.append(
                "- 【按作者手动改动重新生成】第 1 套保住当前方案开局钩子与高冲突场景（冲突新设定者除外）并融入新金手指与意见；第 2、3 套在锁定锚点内拓宽切口。"
            )
        if clean_base_dir:
            edit_anchor_lines.append(f"- 当前选中/手改基准方案参考：\n{_render_direction_brief(clean_base_dir)}")
        if refinement_note:
            edit_anchor_lines.append(f"- 作者微调意见：{refinement_note}")

    style_hint_block = _resolve_conception_style_hint(spec, plat_id, channel_id, gc)
    macro_scale_block = _build_macro_scale_control_block(spec, plat, vol_no=1, stage="directions")
    canon_grounding_block = _build_webnovel_lingo_and_canon_grounding_block(spec, gc, seed_idea, clean_base_dir, stage="directions")
    concise_plat_rule = (
        f"【平台要点：{plat['label']}】书名 10–16 字大白话强钩子，第 1 章亮金手指且零憋屈。"
        if plat["fast_dopamine"]
        else f"【平台要点：{plat['label']}】书名凝练贴合题材，金手指有成长边界与博弈张力。"
    )
    user_parts: list[str] = []
    if is_polish_current:
        user_parts.append("将最新金手指与修改意见无缝融入当前方案升级，只输出 1 套精修方案 JSON。")
    else:
        user_parts.append(dir_prompt)
    user_parts.extend([
        "",
        route_contract,
        "",
        macro_scale_block,
        *(["", canon_grounding_block] if canon_grounding_block else []),
        "",
        charter_section,
        *(["", style_hint_block] if style_hint_block else []),
        "",
        concise_plat_rule,
        _ANTI_SLOP_CONCRETENESS_LAW,
        "",
        "【立项输入】",
        f"- {title_line}",
        f"- 规格：{_format_conception_spec_summary(spec)}",
        f"- 主角与倾向：{('指定主角「' + hero_hint + '」，') if hero_hint else '主角姓名顺口贴合题材，'}{style_line}",
        f"- {seed_line}",
        *edit_anchor_lines,
        "",
        "【输出契约】",
        (
            f"只返回含 **1 套** 属于【{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']}】精修方案的合法 JSON 对象（无 Markdown 围栏与多余解释）：\n{schema_hint}"
            if is_polish_current
            else f"只返回含 **3 套** 差异化、属于【{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']}】的合法 JSON 对象（无 Markdown 围栏与多余解释）：\n{schema_hint}"
        ),
    ])
    user_prompt = "\n".join(user_parts)
    return sys_prompt, user_prompt


def _build_offline_conception_directions(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    base_direction: Mapping[str, Any] | None = None,
    refinement_note: str = "",
    regenerate_mode: str = "fresh",
) -> list[dict[str, Any]]:
    channel_id = _resolve_channel_id(spec, seed_idea)
    raw_genre = str(spec.get("genre") or "").strip()
    gc = _resolve_genre_charter(raw_genre, channel_id)
    locks = _extract_author_locks(spec)
    tropes = locks["tropes"]
    trope_tag = "·".join(tropes[:2]) if tropes else gc["label"]
    trope_plus = " + ".join(tropes[:2]) if tropes else gc["label"]
    archetype = locks["archetype"]
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    gf_hint = locks["golden_finger"]
    hero_custom = str(spec.get("protagonistName") or "").strip()
    plat_id = _resolve_platform_id(spec, seed_idea)
    plat = _platform_profile(plat_id)
    pool = gc["offline_pool"]
    heroes = pool["heroes"]
    places = list(pool["places"])
    foes = list(pool["foes"])
    auto_titles = list(pool["fast_titles"] if plat["fast_dopamine"] else pool["classic_titles"])
    if gc["id"] == "诸天无限" and not _is_non_zhushen_zhutian(gc["id"], tropes, gf_hint, seed_idea):
        places = ["零号主神中转空间", "高危副本·诡秘义庄", "轮回试炼结算大厅"]
        foes = ["红牌资深轮回者血鸦", "高危副本终极BOSS", "抢夺评价的雇佣兵小队"]
        auto_titles = (
            [
                "诸天：从首穿副本无限掠夺词条开始",
                "让你通关死亡副本，你把BOSS打包带走了？",
                "无限轮回：只有我能看见全副本隐藏支线",
            ]
            if plat["fast_dopamine"]
            else ["诸天打捞人", "从零号副本开始", "轮回锚点"]
        )
    gf_base = gf_hint or pool["default_gf"]
    gf_short_name = gf_hint.split("：")[0][:36] if gf_hint else gc["golden_fingers"][0]
    axes = gc["direction_axes"]
    arch_clause = f"主角全程贯彻「{archetype}」行事底色，" if archetype else ""
    personality_base_fast = f"{archetype}、果断清醒、绝不圣母" if archetype else "果断清醒、目标狠辣、绝不圣母"
    personality_base_classic = f"{archetype}、冷静敏锐、目标笃定" if archetype else "冷静敏锐、目标笃定"
    anchor_meta = {
        "channel": channel_id,
        "platform": plat_id,
        "genre": gc["id"],
        "tropes": tropes,
        "golden_finger": gf_hint or gf_short_name,
        "archetype": archetype,
        "strict_locked": bool(locks["is_locked"]),
    }

    # 若作者已选定具体子流派（如「影视诸天长生慢穿」），启动「同核三切口死锁模式」，绝不跳到不相关的其他轴！
    if locks["has_trope_lock"]:
        short_trope = tropes[0][:14]
        axis_triples_fast = [
            (
                f"{short_trope}·王道直球开局",
                f"{plat['label']}主推",
                90,
                f"100% 死锁「{trope_plus}」×「{gf_short_name}」，开局 300 字亮挂直入爽点，极易跑通{plat['label']}前 10 章留存！",
                f"完全立足「{trope_plus}」核心体验，以最直观高燃的开局切口立刻兑现「{gf_short_name}」爽感！",
            ),
            (
                f"{short_trope}·身份反差破局",
                "反差奇招切口",
                87,
                f"同样死锁「{trope_plus}」×「{gf_short_name}」，但改用极强身份反差与信息差奇招破局，记忆点拉满！",
                f"不换流派不换挂，死守「{trope_plus}」跑道，靠身份反差与「{gf_short_name}」打出一记出其不意的反杀！",
            ),
            (
                f"{short_trope}·长线底蕴格局",
                "长线滚雪球",
                85,
                f"紧扣「{trope_plus}」×「{gf_short_name}」做大长线地图与底蕴积累，十万字验证期后劲极足！",
                f"深耕「{trope_plus}」高上限长线纵深，靠「{gf_short_name}」持续滚雪球沉淀，越写格局越宏大！",
            ),
        ]
        axis_triples_classic = [
            (
                f"{short_trope}·王道主线切口",
                "主线直入",
                88,
                f"严格紧扣「{trope_plus}」与「{gf_short_name}」，体系成长线扎实，前 3 万字节奏紧凑。",
                f"100% 紧扣「{trope_plus}」核心韵味，以「{gf_short_name}」推动层层递进的扎实主线。",
            ),
            (
                f"{short_trope}·身份反差智斗",
                "反差智斗",
                86,
                f"坚守「{trope_plus}」与「{gf_short_name}」，以反差身份与信息差撬动大局，反转耐人寻味。",
                f"同核「{trope_plus}」跑道下的智斗变奏，借「{gf_short_name}」以弱撬强、步步为营。",
            ),
            (
                f"{short_trope}·长线大格局",
                "长线纵深",
                84,
                f"沿「{trope_plus}」与「{gf_short_name}」铺开长线宏大纵深，前期立稳首轮冲突避免慢热。",
                f"立足「{trope_plus}」长线大舞台，凭「{gf_short_name}」跨越阶段壁垒、沉淀史诗级底蕴。",
            ),
        ]
        if plat["fast_dopamine"]:
            auto_titles = [
                title or f"{gc['label']}：{short_trope}，开局觉醒{gf_short_name[:12]}",
                title or f"{short_trope}：我靠{gf_short_name[:10]}横推全场",
                title or f"开局{gf_short_name[:10]}，我在{short_trope[:10]}成终极大佬",
            ]
        else:
            auto_titles = [
                title or f"{short_trope[:10]}纪元",
                title or f"从{short_trope[:8]}开始",
                title or f"{gf_short_name[:10]}录",
            ]
    else:
        axis_triples_fast = [
            (
                axes[0].split("】：")[0].replace("方向 1【", ""),
                f"{gc['label']} · {plat['label']}主推",
                89,
                f"书名 0.5 秒直击{gc['label']}核心爽点，开局 300 字亮挂零憋屈，极易跑通{plat['label']}前 10 章留存！",
                axes[0].split("】：", 1)[-1],
            ),
            (
                axes[1].split("】：")[0].replace("方向 2【", ""),
                f"{gc['label']} · 差异化破局",
                86,
                f"紧扣「{gf_short_name}」与信息差反杀，节奏密、记忆点足，极易拉高追读完读率！",
                axes[1].split("】：", 1)[-1],
            ),
            (
                axes[2].split("】：")[0].replace("方向 3【", ""),
                f"{gc['label']} · 长线滚雪球",
                84,
                "同题材高上限长线切入，每一章都有实质战果与升级反馈，十万字验证期后劲极足！",
                axes[2].split("】：", 1)[-1],
            ),
        ]
        axis_triples_classic = [
            (
                axes[0].split("】：")[0].replace("方向 1【", ""),
                f"{gc['label']}主线流",
                87,
                f"开局切口紧扣{gc['label']}核心卖点，体系成长线扎实，前 3 万字节奏紧凑。",
                axes[0].split("】：", 1)[-1],
            ),
            (
                axes[1].split("】：")[0].replace("方向 2【", ""),
                f"{gc['label']}智斗流",
                85,
                "以弱撬强的信息差爽感突出，注意反转线索在前文公平铺陈。",
                axes[1].split("】：", 1)[-1],
            ),
            (
                axes[2].split("】：")[0].replace("方向 3【", ""),
                f"{gc['label']}大格局",
                83,
                "长线地图与世界观纵深最足，开局前三章抓紧核心矛盾避免慢热。",
                axes[2].split("】：", 1)[-1],
            ),
        ]

    if plat["fast_dopamine"]:
        seed_brief = seed_idea[:120] if seed_idea else f"一本瞄准{plat['label']}高完读率的{CHANNEL_GUARDRAILS[channel_id]['short_label']}·{gc['label']}（{trope_plus}）爆款"
        out_fast: list[dict[str, Any]] = []
        for idx, (route_name, style_tag, score, verdict, axis_desc) in enumerate(axis_triples_fast):
            hero = hero_custom or heroes[idx % len(heroes)]
            place = places[idx % len(places)]
            foe = foes[idx % len(foes)]
            sug_title = title or auto_titles[idx % len(auto_titles)]
            out_fast.append({
                "id": f"dir-offline-{idx + 1}",
                "suggested_title": sug_title,
                "title": route_name,
                "tag": f"{trope_tag} · {style_tag}",
                "high_concept": f"【{trope_plus}】{hero}在{place}直面{foe}压迫，反手亮出「{gf_short_name}」，直接扭转全场战局！",
                "core_selling_point": f"纯正{CHANNEL_GUARDRAILS[channel_id]['short_label']}·{gc['label']}×{plat['label']}爆款基因：{axis_desc}",
                "premise": f"{seed_brief}。开局锁定{place}，{hero}遭遇{foe}正面施压与生死困局，当场激活「{gf_base}」。{arch_clause}{hero}严格沿着「{trope_plus}」主跑道不跑偏，凭「{route_name}」一路破局收割实质战果，持续掀起更高层级舞台的震撼波澜！",
                "protagonist": {
                    "name": hero, "identity": f"{place}开局破局主角", "personality": personality_base_fast,
                    "desire": f"凭「{gf_short_name}」打破生死/资源困局，把主动权彻底攥在自己手里",
                    "flaw": "行事极有原则与执念，从不轻易信任外人",
                },
                "protagonist_name": hero,
                "antagonist": {
                    "name": foe, "identity": f"{gc['label']}初期强敌/压迫者",
                    "conflict_drive": f"占据初期信息与资源优势，试图把{hero}当成炮灰或垫脚石",
                },
                "golden_finger": {
                    "name": gf_short_name,
                    "mechanism": gf_base,
                    "upgrade_path": f"初阶在{place}完成首轮破局收割 → 中阶越级反杀强敌解锁进阶形态 → 高阶横推更高维大舞台",
                    "hard_cost": "趣味触发条件：需要主动破局、攻克高价值目标或触发隐藏机制才能大幅提升收益（绝无折寿虐主反噬）",
                },
                "world_rule": (
                    f"聚焦「{trope_plus}」专属世界格局——在{place}一切以实力、规则洞察与实质筹码说话。"
                    if locks["has_trope_lock"]
                    else f"{gc['tagline']}——聚焦「{trope_plus}」，在{place}一切以实力、规则洞察与实质筹码说话。"
                ),
                "location": place,
                "conflict": f"{foe}及背后强权接连施压，成为{hero}验证「{gf_short_name}」上限与一路破局的最佳试金石。",
                "hook": f"第 1 章结尾，{hero}刚用「{gf_short_name}」完成首轮反杀，更高层级的危机警告与重磅隐藏奖励同时弹出！",
                "golden_three_chapters": [
                    f"第1章：前 300 字直入{place}危局，{hero}面对{foe}压迫激活「{gf_short_name}」，章尾卡在反击前一秒。",
                    f"第2章：当场动用「{gf_short_name}」打破常规反杀/反制{foe}，全场震撼，首波核心爽点彻底兑现！",
                    f"第3章：首笔关键战果/能力落袋，同时揭开{trope_plus}更大舞台的隐藏线索，甩出强加书架钩子。",
                ],
                "foreshadowing": f"「{gf_short_name}」在 10 万字验证期前夕解锁深层秘密，牵出{trope_plus}背后真正的终极棋局！",
                "chief_editor_score": score,
                "chief_editor_verdict": f"{plat['label']}主编评估（本地预演）：{verdict}",
                "locked_anchors": anchor_meta,
            })
        out = out_fast
    else:
        seed_brief = seed_idea[:110] if seed_idea else f"围绕「{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']} / {trope_plus}」构建扎实冲突与立体人设"
        out = []
        for idx, (route_name, style_tag, score, verdict, axis_desc) in enumerate(axis_triples_classic):
            hero = hero_custom or heroes[idx % len(heroes)]
            place = places[idx % len(places)]
            foe = foes[idx % len(foes)]
            sug_title = title or auto_titles[idx % len(auto_titles)]
            out.append({
                "id": f"dir-offline-{idx + 1}",
                "suggested_title": sug_title,
                "title": route_name,
                "tag": f"{trope_tag} · {style_tag}",
                "high_concept": f"以{pov_label}切入【{trope_plus}】：{hero}在{place}身陷危局，凭借「{gf_short_name}」反将{foe}一军。",
                "core_selling_point": f"贴合{plat['label']}高粘性读者审美：{axis_desc}",
                "premise": f"采用{pov_label}叙事。{seed_brief}。{arch_clause}在{place}，{hero}被{foe}逼到退无可退，凭借「{gf_base}」沿着「{trope_plus}」一步步站稳脚跟并掀翻旧局。",
                "protagonist": {
                    "name": hero, "identity": f"{place}破局者", "personality": personality_base_classic,
                    "desire": "打破眼前的死局与束缚，查明真相并掌握主动权",
                    "flaw": "习惯独自兜底、不轻易向人交付后背",
                },
                "protagonist_name": hero,
                "antagonist": {
                    "name": foe, "identity": f"{gc['label']}开局核心对手",
                    "conflict_drive": f"为了守住自身既得利益与地盘，必须把{hero}压死在萌芽阶段",
                },
                "golden_finger": {
                    "name": gf_short_name,
                    "mechanism": gf_base,
                    "upgrade_path": "初期破局保命 → 中期借势成长 → 后期撬动更大格局",
                    "hard_cost": "受资源、时机与规则边界约束，需结合智商与局势精准动用",
                },
                "world_rule": (
                    f"聚焦「{trope_plus}」专属世界格局——在{place}暗地里各方势力围绕资源与规则展开真实较量。"
                    if locks["has_trope_lock"]
                    else f"{gc['tagline']}——聚焦「{trope_plus}」，在{place}暗地里各方势力围绕资源与规则展开真实较量。"
                ),
                "location": place,
                "conflict": f"{foe}步步紧逼，{hero}必须在强压下迅速成长并反客为主。",
                "hook": f"第 1 章结尾，{hero}刚迈出破局第一步，门外却传来了远超预料的变故。",
                "golden_three_chapters": [
                    f"第1章：开篇直入{place}危机现场，{foe}施压逼出矛盾，{hero}首次显露「{gf_short_name}」。",
                    f"第2章：{hero}摸清局势弱点，巧妙利用信息差完成首次反制。",
                    f"第3章：首轮冲突漂亮收尾，同时揭开牵动{trope_plus}主线的深层悬念。",
                ],
                "foreshadowing": f"{hero}开局握住的关键线索，在卷末反转指向{trope_plus}更大的隐藏势力与秘密。",
                "chief_editor_score": score,
                "chief_editor_verdict": f"{plat['label']}主编评估（本地预演）：{verdict}",
                "locked_anchors": anchor_meta,
            })
    if out and (regenerate_mode == "from_edits" or (isinstance(base_direction, Mapping) and base_direction) or refinement_note):
        all_bans, non_zhushen, is_fast_plat, slop_bans = _collect_scrub_context(spec, seed_idea, plat_id)
        _sc = lambda v: _scrub_direction_text(v, all_bans, non_zhushen, fast_dopamine=is_fast_plat, extra_slop_bans=slop_bans)
        d0 = out[0]
        if isinstance(base_direction, Mapping) and base_direction:
            bt = _sc(str(base_direction.get("suggested_title") or "").strip().strip("《》"))[:60]
            if bt:
                d0["suggested_title"] = bt
            b_title = _sc(str(base_direction.get("title") or "").strip())[:48]
            if b_title:
                d0["title"] = b_title
            b_hc = _sc(str(base_direction.get("high_concept") or "").strip())[:260]
            if b_hc:
                d0["high_concept"] = b_hc
            b_prem = _sc(str(base_direction.get("premise") or "").strip())[:900]
            if b_prem:
                d0["premise"] = b_prem
            bp = base_direction.get("protagonist")
            if isinstance(bp, Mapping):
                bn = _clean_conception_name(bp.get("name"))
                if bn:
                    d0["protagonist"]["name"] = bn
                    d0["protagonist_name"] = bn
                bi = _sc(str(bp.get("identity") or "").strip())[:120]
                if bi:
                    d0["protagonist"]["identity"] = bi
            bgf = base_direction.get("golden_finger")
            if isinstance(bgf, Mapping):
                bgn = _sc(str(bgf.get("name") or "").strip())[:60]
                bgm = _sc(str(bgf.get("mechanism") or "").strip())[:300]
                if bgn:
                    d0["golden_finger"]["name"] = bgn
                if bgm:
                    d0["golden_finger"]["mechanism"] = bgm
        if refinement_note:
            clean_note = _sc(refinement_note)[:160]
            if clean_note:
                d0["high_concept"] = f"{d0['high_concept']}（已按微调意见强化：{clean_note}）"[:260]
                d0["premise"] = f"{d0['premise']}【按作者最新意见调整：{clean_note}】"[:900]
        d0["chief_editor_verdict"] = f"{plat['label']}主编评估（按手改重算预演）：已严格保留并围绕你的最新改动深化主线！"
    return out


def _scrub_direction_text(
    text: str,
    banned_terms: Sequence[str],
    non_zhushen: bool = False,
    *,
    fast_dopamine: bool = False,
    extra_slop_bans: Sequence[str] = (),
) -> str:
    res = str(text or "")
    # 清除历史版本可能遗留的生硬机器拼接前缀
    res = re.sub(r"^(?:严格围绕「[^」]{1,80}」展开[：:]\s*|【锁定流派[：:][^】]{1,80}】\s*)+", "", res)
    # 先执行非主神诸天正向语义替换（必须在禁词删空前运行，否则「主神空间」会被先删成空串使替换变死代码）
    if non_zhushen:
        for old, repl in (
            ("主神空间", "自由诸天界域"),
            ("主神结算", "跨界历练收获"),
            ("抹杀任务", "跨界危机考验"),
            ("轮回试炼", "跨界历练"),
            ("红牌资深轮回者", "跨界宿敌强者"),
            ("轮回广场", "时空交汇之地"),
        ):
            if old in res:
                res = res.replace(old, repl)
    for term in banned_terms:
        if term and term in res:
            res = res.replace(term, "")
    if fast_dopamine:
        for jargon in _CONCEPTION_FAST_JARGON_BANS:
            if jargon in res:
                res = res.replace(jargon, "")
    for slop in extra_slop_bans:
        if slop and slop in res:
            res = res.replace(slop, "")
    for _ in range(8):
        _prev_res = res
        res = re.sub(r"([（(\[【「])\s*[，、；：\s]+", r"\1", res)
        res = re.sub(r"[，、；：\s]+\s*([）)\]】」])", r"\1", res)
        res = re.sub(r"[（(\[【「]\s*[）)\]】」]", "", res)
        if res == _prev_res:
            break
    res = re.sub(r"[、]+\s*(?=[的了着过])", "", res)
    res = re.sub(r"(经历|遭遇|面对|开启|陷入|拒绝|禁止|套用|融合)\s*[、，]+\s*", r"\1", res)
    res = re.sub(r"[，、；：]\s*[，、；：]+", lambda m: m.group(0)[0], res)
    res = re.sub(r"[，、；：]+\s*([。！？])", r"\1", res)
    res = re.sub(r"(?:^|\n)\s*[，、；：]+", lambda m: "\n" if m.group(0).startswith("\n") else "", res)
    return re.sub(r"[ \t]{2,}", " ", res).strip()


def _collect_scrub_context(
    spec: Mapping[str, Any] | None,
    seed_idea: str = "",
    platform_id: str | None = None,
) -> tuple[list[str], bool, bool, list[str]]:
    sp = spec if isinstance(spec, Mapping) else {}
    ch_id = _resolve_channel_id(sp, seed_idea)
    ch_rule = CHANNEL_GUARDRAILS["female" if ch_id == "female" else "male"]
    gc = _resolve_genre_charter(str(sp.get("genre") or "").strip(), ch_id)
    plat_id = platform_id or _resolve_platform_id(sp, seed_idea)
    plat = _platform_profile(plat_id)
    locks = _extract_author_locks(sp)
    non_zhushen = _is_non_zhushen_zhutian(gc["id"], locks["tropes"], locks["golden_finger"], seed_idea)
    payload = _resolve_genre_dopamine_payload(gc, locks["tropes"], locks["golden_finger"], seed_idea)
    all_bans = _merge_forbidden_terms(ch_rule["forbidden_tropes"], gc.get("forbidden_tropes") or [])
    return all_bans, non_zhushen, bool(plat.get("fast_dopamine")), list(payload.get("forbidden_slop") or [])


def _normalize_conception_directions(
    raw_items: Sequence[Any],
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    allow_offline_fallback: bool = True,
    target_count: int = 3,
) -> list[dict[str, Any]]:
    fallback = _build_offline_conception_directions(title=title, seed_idea=seed_idea, spec=spec)
    normalized: list[dict[str, Any]] = []
    hero_custom = str(spec.get("protagonistName") or "").strip()
    channel_id = _resolve_channel_id(spec, seed_idea)
    gc = _resolve_genre_charter(str(spec.get("genre") or "").strip(), channel_id)
    plat_id = _resolve_platform_id(spec, seed_idea)
    locks = _extract_author_locks(spec)
    tropes = locks["tropes"]
    gf_hint = locks["golden_finger"]
    gf_short_name = gf_hint.split("：")[0][:36] if gf_hint else ""
    archetype = locks["archetype"]
    all_bans, non_zhushen, is_fast_plat, slop_bans = _collect_scrub_context(spec, seed_idea, plat_id)
    _sc = lambda val: _scrub_direction_text(val, all_bans, non_zhushen, fast_dopamine=is_fast_plat, extra_slop_bans=slop_bans)
    anchor_meta = {
        "channel": channel_id,
        "platform": plat_id,
        "genre": gc["id"],
        "tropes": tropes,
        "golden_finger": gf_hint or gc["golden_fingers"][0],
        "archetype": archetype,
        "strict_locked": bool(locks["is_locked"]),
    }
    gf_keywords: list[str] = []
    if gf_hint:
        for seg in re.split(r"[+＋、,，：:\s]+", gf_hint):
            s_seg = seg.strip()
            if len(s_seg) < 2:
                continue
            gf_keywords.append(s_seg[:6])
            # 拆出 2 字核心词干（如“熟练度无限破限面板”->“熟练”“破限”“面板”），避免 AI 写自然句却被死板 6 字串误判跑偏
            if len(s_seg) >= 4:
                for i in range(0, len(s_seg) - 1, 2):
                    tok = s_seg[i:i + 2]
                    if len(tok) == 2 and tok not in {"无限", "万界", "世界", "系统", "能力", "开始"}:
                        gf_keywords.append(tok)
                tail2 = s_seg[-2:]
                if tail2 not in gf_keywords:
                    gf_keywords.append(tail2)
        gf_keywords = list(dict.fromkeys(gf_keywords))

    for idx, entry in enumerate(list(raw_items)[:3]):
        base = fallback[idx] if idx < len(fallback) else fallback[0]
        if not isinstance(entry, Mapping):
            continue
        sug_title = _sc(str(entry.get("suggested_title") or title or base["suggested_title"]).strip().strip("《》"))[:60]
        raw_title = _sc(str(entry.get("title") or entry.get("name") or base["title"]).strip())[:48]
        tag = _sc(str(entry.get("tag") or entry.get("style") or base["tag"]).strip())[:36]
        high_concept = _sc(str(entry.get("high_concept") or "").strip())[:260]
        selling_point = _sc(str(entry.get("core_selling_point") or "").strip())[:360]
        premise = _sc(str(entry.get("premise") or entry.get("summary") or "").strip())[:900]
        if not premise and not high_concept:
            continue
        if not premise:
            premise = high_concept

        # 后置防跑偏锁死：保持标签贴合所选子流派，绝不往自然语言正文里硬贴机械前缀
        if tropes:
            trope_prefix = "·".join(tropes[:2])
            if not any(t[:4] in tag for t in tropes):
                tag = f"{trope_prefix} · {tag}"[:36]

        p_raw = entry.get("protagonist")
        raw_ai_hero_name = ""
        if isinstance(p_raw, Mapping):
            raw_ai_hero_name = str(p_raw.get("name") or "").strip()
            p_name = hero_custom or _clean_conception_name(p_raw.get("name"), reject_cliche=True, fast_dopamine=is_fast_plat) or base["protagonist"]["name"]
            p_pers = _sc(str(p_raw.get("personality") or base["protagonist"]["personality"]).strip())
            if archetype and archetype[:3] not in p_pers:
                p_pers = f"{archetype}｜{p_pers}" if p_pers else archetype
            protagonist = {
                "name": p_name,
                "identity": _sc(str(p_raw.get("identity") or base["protagonist"]["identity"]).strip())[:120],
                "personality": p_pers[:120],
                "desire": _sc(str(p_raw.get("desire") or base["protagonist"]["desire"]).strip())[:180],
                "flaw": _sc(str(p_raw.get("flaw") or base["protagonist"]["flaw"]).strip())[:180],
            }
        else:
            raw_ai_hero_name = str(p_raw or "").strip()
            p_name = hero_custom or _clean_conception_name(p_raw, reject_cliche=True, fast_dopamine=is_fast_plat) or base["protagonist"]["name"]
            protagonist = {**base["protagonist"], "name": p_name}
        # 若 AI 返回了烂大街套名（如「陆沉」）并被清洗替换为新主角名，则同步回写整卡所有叙事文本，防止前后主角名精分
        def _sync_hero_name(txt: str, old: str = raw_ai_hero_name, new: str = p_name) -> str:
            if len(old) >= 2 and old != new:
                return txt.replace(old, new)
            return txt
        if raw_ai_hero_name and len(raw_ai_hero_name) >= 2 and raw_ai_hero_name != p_name:
            sug_title = _sync_hero_name(sug_title)
            raw_title = _sync_hero_name(raw_title)
            high_concept = _sync_hero_name(high_concept)
            selling_point = _sync_hero_name(selling_point)
            premise = _sync_hero_name(premise)
            for _pk in ("identity", "personality", "desire", "flaw"):
                protagonist[_pk] = _sync_hero_name(protagonist[_pk])

        a_raw = entry.get("antagonist")
        if isinstance(a_raw, Mapping):
            antagonist = {
                "name": _sc(str(a_raw.get("name") or base["antagonist"]["name"]).strip())[:60],
                "identity": _sc(str(a_raw.get("identity") or base["antagonist"]["identity"]).strip())[:120],
                "conflict_drive": _sc(str(a_raw.get("conflict_drive") or base["antagonist"]["conflict_drive"]).strip())[:240],
            }
        else:
            a_str = _sc(str(a_raw or "").strip())
            antagonist = {**base["antagonist"], "name": a_str[:60] or base["antagonist"]["name"]}

        gf_raw = entry.get("golden_finger")
        if isinstance(gf_raw, Mapping):
            gf_name_val = _sc(str(gf_raw.get("name") or base["golden_finger"]["name"]).strip())[:80]
            gf_mech_val = _sc(str(gf_raw.get("mechanism") or base["golden_finger"]["mechanism"]).strip())[:600]
            golden_finger = {
                "name": gf_name_val,
                "mechanism": gf_mech_val,
                "upgrade_path": _sc(str(gf_raw.get("upgrade_path") or base["golden_finger"]["upgrade_path"]).strip())[:300],
                "hard_cost": _sc(str(gf_raw.get("hard_cost") or base["golden_finger"]["hard_cost"]).strip())[:300],
            }
        else:
            gf_str = _sc(str(gf_raw or "").strip())
            golden_finger = {
                **base["golden_finger"],
                "mechanism": gf_str[:600] or base["golden_finger"]["mechanism"],
            }
        if gf_hint and gf_keywords:
            gf_blob = f"{golden_finger['name']} {golden_finger['mechanism']}"
            # 只有 AI 彻底跑偏到毫不相干的外挂（0 个关键词命中）时，才把名称对齐回作者锁定的金手指名，绝不往 mechanism 塞生硬机器前缀！
            if not any(kw in gf_blob for kw in gf_keywords):
                golden_finger["name"] = gf_short_name or golden_finger["name"]

        g3_raw = entry.get("golden_three_chapters")
        g3: list[str] = []
        if isinstance(g3_raw, list):
            g3 = [_sc(str(x).strip())[:260] for x in g3_raw if str(x).strip()][:3]
        elif isinstance(g3_raw, str) and g3_raw.strip():
            g3 = [_sc(line.strip())[:260] for line in g3_raw.split("\n") if line.strip()][:3]
        while len(g3) < 3:
            g3.append(_sc(base["golden_three_chapters"][len(g3)]))

        raw_score = _rounded_score(entry.get("chief_editor_score"))
        ce_score = max(40, min(98, raw_score)) if raw_score is not None else base["chief_editor_score"]

        if raw_ai_hero_name and len(raw_ai_hero_name) >= 2 and raw_ai_hero_name != p_name:
            golden_finger["mechanism"] = _sync_hero_name(golden_finger["mechanism"])
            g3 = [_sync_hero_name(item) for item in g3]
        normalized.append({
            "id": f"dir-ai-{idx + 1}",
            "suggested_title": sug_title or base["suggested_title"],
            "title": raw_title or base["title"],
            "tag": tag or base["tag"],
            "high_concept": high_concept or premise[:140],
            "core_selling_point": selling_point or base["core_selling_point"],
            "premise": premise,
            "protagonist": protagonist,
            "protagonist_name": protagonist["name"],
            "antagonist": antagonist,
            "golden_finger": golden_finger,
            "world_rule": _sync_hero_name(_sc(str(entry.get("world_rule") or base["world_rule"]).strip()))[:360],
            "location": _sc(str(entry.get("location") or base["location"]).strip())[:60],
            "conflict": _sync_hero_name(_sc(str(entry.get("conflict") or entry.get("cost") or base["conflict"]).strip()))[:320],
            "hook": _sync_hero_name(_sc(str(entry.get("hook") or entry.get("surprise") or base["hook"]).strip()))[:320],
            "golden_three_chapters": g3,
            "foreshadowing": _sync_hero_name(_sc(str(entry.get("foreshadowing") or base["foreshadowing"]).strip()))[:320],
            "chief_editor_score": ce_score,
            "chief_editor_verdict": _sc(str(entry.get("chief_editor_verdict") or base["chief_editor_verdict"]).strip())[:360],
            "locked_anchors": anchor_meta,
        })

    if not allow_offline_fallback and not normalized:
        return []
    want = max(1, min(3, int(target_count or 3)))
    while len(normalized) < want:
        pad = json.loads(json.dumps(fallback[len(normalized)], ensure_ascii=False))
        for _pk in ("suggested_title", "title", "high_concept", "core_selling_point", "premise", "world_rule", "location", "conflict", "hook", "foreshadowing", "chief_editor_verdict"):
            if isinstance(pad.get(_pk), str):
                pad[_pk] = _sc(pad[_pk])
        if isinstance(pad.get("golden_three_chapters"), list):
            pad["golden_three_chapters"] = [_sc(x) for x in pad["golden_three_chapters"]]
        if isinstance(pad.get("golden_finger"), dict):
            for _gk in ("name", "mechanism", "constraint", "upgrade_path", "hard_cost"):
                if isinstance(pad["golden_finger"].get(_gk), str):
                    pad["golden_finger"][_gk] = _sc(pad["golden_finger"][_gk])
        if isinstance(pad.get("protagonist"), dict):
            for _pk_c in ("identity", "personality", "desire", "flaw"):
                if isinstance(pad["protagonist"].get(_pk_c), str):
                    pad["protagonist"][_pk_c] = _sc(pad["protagonist"][_pk_c])
        if isinstance(pad.get("antagonist"), dict):
            for _ak_c in ("name", "identity", "conflict_drive"):
                if isinstance(pad["antagonist"].get(_ak_c), str):
                    pad["antagonist"][_ak_c] = _sc(pad["antagonist"][_ak_c])
        pad["tag"] = f"{'·'.join(tropes[:2])} · 备选切口"[:36] if tropes else "备选补充方案"
        pad["is_offline_pad"] = True
        normalized.append(pad)
    return normalized[:want]


def _build_conception_bible_messages(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    direction: Mapping[str, Any],
    counts: Mapping[str, int],
    refinement_note: str,
    preset: Mapping[str, Any],
    custom_prompts: Mapping[str, Any] | None = None,
) -> tuple[str, str]:
    plat_id = _resolve_platform_id(spec, seed_idea, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    channel_id = _resolve_channel_id(spec, seed_idea)
    gc = _resolve_genre_charter(str(spec.get("genre") or ""), channel_id)
    effective_preset = _resolve_effective_conception_preset(plat_id, plat, preset)
    cp_clean = _resolve_effective_custom_prompts(custom_prompts, effective_preset)
    sys_prompt = _compose_conception_system_prompt(cp_clean, effective_preset, plat, channel_id)
    bible_prompt = str(cp_clean.get("bible_prompt") or "").strip()
    charter_section = _build_genre_charter_prompt_section(spec, plat_id, seed_idea, stage="bible")
    route_contract = _build_locked_route_contract_block(
        spec=spec, plat=plat, channel_id=channel_id, gc=gc, seed_idea=seed_idea,
        direction=direction, stage="bible",
    )
    vol_n = counts["volumes"]
    ch_n = counts["chapters_per_volume"]
    sc_n = counts["scenes_per_chapter"]
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()

    protagonist = direction.get("protagonist")
    hero_desc = json.dumps(protagonist, ensure_ascii=False) if isinstance(protagonist, Mapping) else str(protagonist or "")
    gf = direction.get("golden_finger")
    gf_desc = json.dumps(gf, ensure_ascii=False) if isinstance(gf, Mapping) else str(gf or "")
    antag = direction.get("antagonist")
    antag_desc = json.dumps(antag, ensure_ascii=False) if isinstance(antag, Mapping) else str(antag or "")
    g3 = direction.get("golden_three_chapters")
    g3_desc = "\n  ".join(str(x) for x in g3) if isinstance(g3, list) else ""
    ch_title_tpl = str(plat.get("chapter_title_hint") or "第 {n} 章 简短抓人章名").format(n=1)

    schema_hint = (
        '{"overview_bible":{"high_concept":"一句话高概念","market_positioning":"目标读者与差异化卖点",'
        '"golden_finger_design":"金手指机制、成长阶梯与触发边界","world_and_factions":"世界观与核心势力格局",'
        '"volume_escalation":"全书分卷换地图与高潮阶梯","narrative_iron_rules":"叙事视角与质量红线"},'
        '"world_cards":[{"type":"人物|规则|地点|势力|物品","name":"清晰实体卡片名","aliases":["别名"],"description":"带【字段】的结构化详尽设定"}],'
        '"plot_threads":[{"title":"伏笔名","text":"埋设章与中后期反转回收规划"}],'
        '"chief_editor_audit":{"score":85,"grade":"A","summary":"平台主编对企划书与开局细纲的点评","strengths":["亮点1","亮点2"],"risks":["中后期风险1","风险2"]},'
        '"volumes":[{"title":"第1卷 卷名","summary":"本卷核心主线冲突与高潮变化","chapters":['
        f'{{"title":"{ch_title_tpl}","goal":"本章核心冲突、原生爽点与推进目标","pov":"视角人物与人称","hook":"章末追读硬钩子",'
        '"scenes":[{"title":"场景标题","goal":"本场动作博弈与转折出口","location":"具体地点","pov":"视角人物"}]}'
        "]}]}"
    )

    style_hint_block = _resolve_conception_style_hint(spec, plat_id, channel_id, gc)
    macro_scale_block = _build_macro_scale_control_block(spec, plat, vol_no=1, stage="bible")
    canon_grounding_block = _build_webnovel_lingo_and_canon_grounding_block(spec, gc, seed_idea, direction, stage="bible")
    _pace_note = str(plat.get("pace_formula") or "").strip()[:90]
    plat_bible_digest = (
        f"【平台准则：{plat['label']}】"
        + (
            "10–16字直白强钩子；总纲落清开局反差与首次实利（非抽象报道）；"
            if plat.get("fast_dopamine")
            else "书名凝练、体系与人物动机自洽；"
        )
        + f"每章衔接钩子并在破局/结算/设局/反转间自然轮换{f'（{_pace_note}）' if _pace_note else ''}。"
    )
    world_stage_bits = []
    if str(direction.get("world_rule") or "").strip():
        world_stage_bits.append(f"规则：{str(direction.get('world_rule')).strip()}")
    if str(direction.get("location") or "").strip():
        world_stage_bits.append(f"开篇：{str(direction.get('location')).strip()}")
    world_stage_line = f"- 世界舞台：{'｜'.join(world_stage_bits)}" if world_stage_bits else ""
    lines = [
        bible_prompt or f"请按【{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']} × {plat['label']}】商业长篇标准，将选定方案落地为完整企划书、立体设定卡与开局分章细纲。",
        "",
        route_contract,
        "",
        macro_scale_block,
        *(["", canon_grounding_block] if canon_grounding_block else []),
        "",
        charter_section,
        *(["", style_hint_block] if style_hint_block else []),
        "",
        plat_bible_digest,
        _ANTI_SLOP_CONCRETENESS_LAW,
        "",
        "【已敲定立项方案与参数】",
        f"- 书名：《{title}》｜规格：{_format_conception_spec_summary(spec)}｜视角：{pov_label}",
        f"- 核心脑洞：{seed_idea or '沿用已选方案'}",
        f"- 方案路线：{direction.get('title', '')}｜高概念：{direction.get('high_concept', '')}",
        f"- 主线：{direction.get('premise', '')}",
        f"- 主角：{hero_desc}",
        f"- 对手：{antag_desc}",
        f"- 金手指：{gf_desc}",
        world_stage_line,
        f"- 黄金三章基调：\n  {g3_desc}" if g3_desc else "",
        f"- 长线伏笔：{direction.get('foreshadowing', '')}",
        f"- 作者额外要求：{refinement_note}" if refinement_note else "",
        "",
        "【落地结构要求】",
        f"- volumes 精确为 {vol_n} 卷，每卷 chapters 为 {ch_n} 章，每章 scenes 为 {sc_n} 场；world_cards 提供 6–10 张卡片，plot_threads 提供 3–5 条长线伏笔。",
        f"- 只返回合法 JSON 对象（无 Markdown 围栏与解释）：\n{schema_hint}",
    ]
    return sys_prompt, "\n".join(line for line in lines if line != "")


def _build_offline_conception_bible(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    direction: Mapping[str, Any],
    counts: Mapping[str, int],
    volume_offset: int = 0,
) -> dict[str, Any]:
    book = title or str(direction.get("suggested_title") or "未命名长篇")
    genre = str(spec.get("genre") or "玄幻修仙").strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_text = " + ".join(tropes) if tropes else "传统强冲突主线"

    p_raw = direction.get("protagonist")
    if isinstance(p_raw, Mapping):
        hero_name = _clean_conception_name(spec.get("protagonistName") or p_raw.get("name")) or "裴长夜"
        hero_id = str(p_raw.get("identity") or "开局身陷死局的破局者")
        hero_pers = str(p_raw.get("personality") or spec.get("archetype") or "高智商布局")
        hero_desire = str(p_raw.get("desire") or "打破生死困局并夺回主动权")
        hero_flaw = str(p_raw.get("flaw") or "多疑克制，绝不把后背交给未经考验的人")
    else:
        hero_name = _clean_conception_name(spec.get("protagonistName") or direction.get("protagonist_name") or p_raw) or "裴长夜"
        hero_id = "底层破局者"
        hero_pers = str(spec.get("archetype") or "高智商布局")
        hero_desire = "打破困局并撬动世界底层秩序"
        hero_flaw = "极度谨慎，事事算清退路"

    a_raw = direction.get("antagonist")
    antag_name = _clean_conception_name(a_raw.get("name") if isinstance(a_raw, Mapping) else a_raw) or "司寇明"
    antag_id = str(a_raw.get("identity") if isinstance(a_raw, Mapping) else "开局规则掌权者")
    antag_drive = str(a_raw.get("conflict_drive") if isinstance(a_raw, Mapping) else "维护既得利益网并封口异数")

    gf_raw = direction.get("golden_finger")
    gf_name = str(gf_raw.get("name") if isinstance(gf_raw, Mapping) else "核心破局机制").strip() or "核心破局机制"
    gf_mech = str(gf_raw.get("mechanism") if isinstance(gf_raw, Mapping) else (spec.get("goldenFinger") or "利用规则漏洞与信息差逆转局势"))
    gf_up = str(gf_raw.get("upgrade_path") if isinstance(gf_raw, Mapping) else "初阶自保 → 中阶布局控场 → 高阶触及底层法则")
    gf_cost = str(gf_raw.get("hard_cost") if isinstance(gf_raw, Mapping) else "每次越阶动用必须支付真实代价或留下反噬隐患")

    place = str(direction.get("location") or "旧城主舞台").strip() or "旧城主舞台"
    premise = str(direction.get("premise") or seed_idea or f"围绕《{book}》展开的长篇主线冲突").strip()
    world_rule = str(direction.get("world_rule") or f"{place}表面秩序森严，暗地由多方既得势力围绕稀缺资源与隐秘规则厮杀。").strip()
    foreshadow = str(direction.get("foreshadowing") or "开局核心机制背后隐藏着牵动全书终极真相的旧日因果。").strip()

    ally_name = "温知许" if hero_name != "温知许" else "陆明昭"
    broker_name = "沈老九" if hero_name != "沈老九" else "韩九爷"
    faction_name = f"{place[:4]}执律司"

    pov_display = f"{hero_name}（{pov_label}）"
    vol_n = counts["volumes"]
    ch_n = counts["chapters_per_volume"]
    sc_n = counts["scenes_per_chapter"]

    g3_raw = direction.get("golden_three_chapters")
    g3_list = [str(x).strip() for x in g3_raw if str(x).strip()] if isinstance(g3_raw, list) else []

    beats = [
        ("绝境入局", g3_list[0] if len(g3_list) > 0 else f"首屏 300 字直入{place}生死死局，{antag_name}施压封死退路，{hero_name}触发「{gf_name}」", f"{hero_name}刚抓住一线生机，却收到来自更高层面的红色异变警讯"),
        ("借规反制", g3_list[1] if len(g3_list) > 1 else f"{hero_name}摸清「{gf_name}」硬代价边界，借信息差与{ally_name}短暂合谋反咬{antag_name}一口", f"看似帮手的{ally_name}在事成之际亮出了令人意外的隐藏底牌"),
        ("首战立威", g3_list[2] if len(g3_list) > 2 else f"完成黄金三章首波大爽点闭环，当众掀翻{antag_name}设下的死局并夺得关键筹码", f"战利品深处浮现直指全书终极阴谋的暗记：{foreshadow[:48]}"),
        ("暗市探底", f"{hero_name}携新筹码深入{broker_name}掌控的灰色情报网，查明{faction_name}内部派系裂痕", "原本安全的情报点突遭清场，有人提前一步泄露了主角行踪"),
        ("真假盟友", f"{ally_name}抛出高风险合作条件，{hero_name}必须在暴露底牌与错失升阶契机间做出抉择", f"合作契约生效瞬间，{gf_name}的硬性反噬突然提前发作"),
        ("逆势截胡", f"趁{faction_name}两派互咬，{hero_name}反手截胡核心晋升资源并设局嫁祸{antag_name}", "资源刚到手，幕后一直隐身的真正执棋者发来一封点名邀约"),
        ("代价清算", f"前期动用「{gf_name}」积累的隐患爆发，{hero_name}必须在限定时间内找到替罪或破解方案", f"破解条件竟与{ally_name}隐瞒多年的旧案完全重合"),
        ("双线合围", f"{antag_name}联合外部强援展开合围，{hero_name}将计就计把各方势力引入规则陷阱", "陷阱收口前夕，一条从未记录在案的新规则突然改写了胜负天平"),
        ("孤注破局", f"决战前夜筹码清零，{hero_name}敢押最大底牌完成阶段性阶梯跃迁并反杀强敌", "旧对手倒下之际留下临终警告，指向更高层地图的真正风暴"),
        ("卷末掀桌", f"彻底击穿{place}旧秩序、收拢本卷全部成果并兑现伏笔回声，正式踏入下一卷更大舞台", "新地图大门开启，熟悉的声音从对面传来，推翻了主角此前的全部认知"),
    ]

    volumes: list[dict[str, Any]] = []
    for vi in range(vol_n):
        v_num = volume_offset + vi + 1
        vol_id = f"vol_con_{v_num}_{uuid.uuid4().hex[:6]}"
        chapters: list[dict[str, Any]] = []
        for ci in range(ch_n):
            g_ch = volume_offset * ch_n + vi * ch_n + ci + 1
            b_title, b_goal, b_hook = beats[ci % len(beats)]
            ch_id = f"ch_con_{v_num}_{ci + 1}_{uuid.uuid4().hex[:6]}"
            scenes: list[dict[str, Any]] = []
            for si in range(sc_n):
                scenes.append({
                    "id": f"sc_con_{v_num}_{ci + 1}_{si + 1}_{uuid.uuid4().hex[:6]}",
                    "title": f"开场切入：{b_title}" if si == 0 else ("正面交锋与反转" if si == 1 else f"余波推进与留钩 · {si + 1}"),
                    "goal": b_goal if si == 0 else b_hook,
                    "location": place,
                    "pov": pov_display,
                })
            chapters.append({
                "id": ch_id,
                "title": f"第 {g_ch} 章 {b_title}",
                "goal": b_goal,
                "pov": pov_display,
                "hook": b_hook,
                "scenes": scenes,
            })
        vol_names = ["潜渊破规", "暗潮掀桌", "裂土争锋", "终局回声"]
        volumes.append({
            "id": vol_id,
            "title": f"第 {v_num} 卷 {vol_names[(v_num - 1) % len(vol_names)]}",
            "summary": f"本卷以{place}为核心战场，围绕「{gf_name}」与{faction_name}的利益断层展开高密度博弈，完成从绝境求生到破局立威的阶梯跃迁。",
            "chapters": chapters,
        })

    overview_bible = {
        "high_concept": str(direction.get("high_concept") or premise[:160]),
        "market_positioning": str(direction.get("core_selling_point") or f"面向{genre}与{trope_text}核心读者，主打反差机制、强冲突与高密度追读钩子。"),
        "golden_finger_design": f"【{gf_name}】机制：{gf_mech}｜成长路径：{gf_up}｜硬性代价锁：{gf_cost}",
        "world_and_factions": f"{world_rule} 核心压迫源为{faction_name}（代表人物：{antag_name}），灰色地带由{broker_name}等掮客把持。",
        "volume_escalation": f"全书规划 {_format_conception_spec_summary(spec)}；第 1 卷立足{place}完成破局立威，第 2 卷起逐卷切入更高层级势力地图并逐层揭开「{foreshadow[:40]}」背后的终极真相。",
        "narrative_iron_rules": f"全书锁死「{pov_label}」叙事视角；主角保持「{hero_pers}」底色不降智不圣母；反派按自身真实利益行事；每章结尾留硬钩子，严禁流水账与 AI 模板套话。",
    }

    world_cards = [
        {
            "type": "人物",
            "name": hero_name,
            "aliases": ["主角"],
            "description": f"【身份阵营】核心主角 · {hero_id}\n【性格底色】{hero_pers}\n【核心欲望】{hero_desire}\n【性格缺陷/底线】{hero_flaw}\n【核心底牌】{gf_name}（{gf_mech[:120]}）",
        },
        {
            "type": "人物",
            "name": antag_name,
            "aliases": ["首卷强敌"],
            "description": f"【身份阵营】{faction_name} · {antag_id}\n【核心动机】{antag_drive}\n【行为风格】老辣精明、善用规则与资源压迫，绝不无脑轻敌\n【与主角冲突】开局直接封死{hero_name}退路的首号压迫源",
        },
        {
            "type": "人物",
            "name": ally_name,
            "aliases": ["关键对照组"],
            "description": f"【身份阵营】与{hero_name}立场微妙的关键同行者/对照组\n【核心利益】身负隐秘旧案，需要借{hero_name}的破局能力撕开{faction_name}封锁\n【性格反差】表面冷静克制，关键时刻敢押重注，与主角存在持续试探与信任拉扯",
        },
        {
            "type": "人物",
            "name": broker_name,
            "aliases": ["灰色掮客"],
            "description": f"【身份阵营】{place}地下情报与资源交易中枢人物\n【行为准则】唯利是图但讲究交易信誉，是连接表层秩序与暗网真相的关键桥梁\n【说话特征】话里有话、喜欢用旧账和价码敲打来客",
        },
        {
            "type": "规则",
            "name": f"{gf_name}与代价铁律",
            "aliases": ["金手指规则", "核心机制"],
            "description": f"【运作机制】{gf_mech}\n【前中后期升级阶梯】{gf_up}\n【不可豁免硬代价】{gf_cost}\n【防崩盘红线】严禁无代价平推或临时空降未铺垫的新能力",
        },
        {
            "type": "地点",
            "name": place,
            "aliases": ["开篇核心舞台"],
            "description": f"【地理与氛围】开篇核心矛盾发生地，空间结构封闭且暗流涌动\n【利益格局】{world_rule}\n【可交互场景要素】监控盲区、旧档案室、灰色交易通道与随时触发危机的规则边界",
        },
        {
            "type": "势力",
            "name": faction_name,
            "aliases": ["首卷压迫势力"],
            "description": f"【势力定位】掌控{place}表层规则与资源分配的既得利益集团\n【核心人物】{antag_name}及其幕后上级\n【内部裂痕】高层派系为了稀缺核心资源互相倾轧，为{hero_name}借力打力留下缝隙",
        },
        {
            "type": "规则",
            "name": f"《{book}》立项档案与叙事铁律",
            "aliases": ["开书立项", "全书规则", "叙事视角铁律"],
            "description": (
                f"【立项总览】{_format_conception_spec_summary(spec)}\n"
                f"【核心高概念】{overview_bible['high_concept']}\n"
                f"【叙事铁律】{overview_bible['narrative_iron_rules']}\n"
                f"【长线伏笔】{foreshadow}"
            ),
        },
    ]

    plot_threads = [
        {"id": f"pt_con_1_{uuid.uuid4().hex[:5]}", "title": "核心机制本源之谜", "stage": "setup", "text": f"【长线伏笔】{foreshadow}（第1-3章初现异常痕迹，中盘与终卷完成惊天回声反转）"},
        {"id": f"pt_con_2_{uuid.uuid4().hex[:5]}", "title": f"{ally_name}的隐藏立场", "stage": "setup", "text": f"【关系暗线】{ally_name}为何在开局精准选中与{hero_name}合作？其背后旧案将在首卷中后段改写敌我站队。"},
        {"id": f"pt_con_3_{uuid.uuid4().hex[:5]}", "title": f"{faction_name}高层断层", "stage": "setup", "text": f"【势力暗线】{antag_name}只是台前执行者，真正挪用核心资源/篡改底层规则的幕后执棋者藏在下一卷高维地图之中。"},
    ]

    # 旧企划允许整数字符串和未评分占位符。保持原有取整与默认分数。
    direction_score = _safe_studio_int(direction.get("chief_editor_score") or 84, 84)
    chief_audit = {
        "score": direction_score,
        "grade": "A" if direction_score >= 80 else "B",
        "summary": str(direction.get("chief_editor_verdict") or "企划六维齐全，金手指带硬代价、开局三章冲突紧凑，具备商业连载开书水准。"),
        "strengths": [
            f"高概念清晰，已锁定「{pov_label}」与「{trope_text}」双重定位",
            f"开局一次性建立 {len(world_cards)} 张立体人物/规则/势力设定卡，人物网不空洞",
        ],
        "risks": [
            "开写第 1–3 章时务必死守首屏冲突速度，绝不要把设定卡内容直接抄成百科说明文",
            "每 10 章核对一次金手指硬代价兑现，防止主角后期战力失控",
        ],
    }

    blueprint = {
        "premise": premise,
        "genre": genre,
        "audience": f"{spec.get('channelLabel') or '长篇'}读者（偏好：{genre} / {trope_text}）",
        "tone": f"{genre} · {trope_text} · {pov_label} · {spec.get('pacing') or '强冲突快节奏'}",
        "contract": "\n".join([
            f"【全书立项总览】《{book}》｜{_format_conception_spec_summary(spec)}",
            f"【叙事铁律】{overview_bible['narrative_iron_rules']}",
            f"【金手指与代价锁】{overview_bible['golden_finger_design']}",
            f"【世界与势力断层】{overview_bible['world_and_factions']}",
        ]),
        "outline": "\n".join([
            f"【高概念卖点】{overview_bible['high_concept']}",
            f"【市场定位】{overview_bible['market_positioning']}",
            f"【金手指设计】{overview_bible['golden_finger_design']}",
            f"【世界与势力】{overview_bible['world_and_factions']}",
            f"【分卷升级阶梯】{overview_bible['volume_escalation']}",
        ]),
        "volumes": volumes,
    }
    return {
        "overview_bible": overview_bible,
        "world_cards": world_cards,
        "plot_threads": plot_threads,
        "chief_editor_audit": chief_audit,
        "blueprint": blueprint,
    }


def _audit_notes(value: object) -> list[str]:
    """部分模型在单条反馈时返回一句话，不能按字符截成四条评价。"""
    items = [value] if isinstance(value, str) else _optional_list(value)
    return [item.strip()[:180] for item in items if isinstance(item, str) and item.strip()][:4]


def _normalize_conception_bible(
    parsed: Mapping[str, Any] | None,
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    direction: Mapping[str, Any],
    counts: Mapping[str, int],
    volume_offset: int,
    moyu_workspace: Any,
) -> dict[str, Any]:
    fallback = _build_offline_conception_bible(
        title=title, seed_idea=seed_idea, spec=spec, direction=direction,
        counts=counts, volume_offset=volume_offset,
    )
    if not isinstance(parsed, Mapping):
        fallback["blueprint"] = moyu_workspace.validate_blueprint(fallback["blueprint"])
        return fallback

    book = title or str(direction.get("suggested_title") or "未命名长篇")
    raw_ob = _optional_mapping(parsed.get("overview_bible"))
    overview_bible = {
        key: str(raw_ob.get(key) or fallback["overview_bible"][key]).strip()[:2000]
        for key in (
            "high_concept", "market_positioning", "golden_finger_design",
            "world_and_factions", "volume_escalation", "narrative_iron_rules",
        )
    }

    # 设定卡归一化（6–12 张，滤除人称代词，必保留立项铁律卡）
    valid_types = {"人物", "规则", "地点", "势力", "物品", "组织", "事件", "其他"}
    cards: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    raw_cards = _optional_list(parsed.get("world_cards"))
    for item in raw_cards:
        if not isinstance(item, Mapping):
            continue
        c_type = str(item.get("type") or "其他").strip()
        if c_type not in valid_types:
            c_type = "势力" if "派" in c_type or "宗" in c_type or "盟" in c_type else "其他"
        raw_name = str(item.get("name") or "").strip()
        c_name = _clean_conception_name(raw_name) if c_type == "人物" else raw_name[:40]
        if not c_name or c_name in _CONCEPTION_GENERIC_NAMES:
            continue
        low = c_name.lower()
        if low in seen_names:
            continue
        desc = str(item.get("description") or "").strip()[:3000]
        if not desc:
            continue
        aliases_raw = item.get("aliases")
        aliases = [str(a).strip()[:30] for a in aliases_raw if str(a).strip()][:5] if isinstance(aliases_raw, list) else []
        seen_names.add(low)
        cards.append({"type": c_type, "name": c_name, "aliases": aliases, "description": desc})
        if len(cards) >= 11:
            break
    # 不足 6 张时用离线立体卡片补足，并确保必有立项档案规则卡
    for fb_card in fallback["world_cards"]:
        low = fb_card["name"].lower()
        is_spec_card = "立项档案" in fb_card["name"]
        if (len(cards) < 6 or is_spec_card) and low not in seen_names:
            card = fb_card
            if is_spec_card:
                card = {
                    **fb_card,
                    "description": (
                        f"【立项总览】{_format_conception_spec_summary(spec)}\n"
                        f"【核心高概念】{overview_bible['high_concept']}\n"
                        f"【金手指与代价】{overview_bible['golden_finger_design'][:320]}\n"
                        f"【叙事铁律】{overview_bible['narrative_iron_rules']}"
                    ),
                }
            seen_names.add(low)
            cards.append(card)

    # 长线伏笔归一化
    threads: list[dict[str, Any]] = []
    raw_threads = _optional_list(parsed.get("plot_threads"))
    for idx, item in enumerate(raw_threads[:6]):
        if isinstance(item, Mapping):
            t_title = str(item.get("title") or f"长线伏笔 {idx + 1}").strip()[:40]
            t_text = str(item.get("text") or item.get("description") or "").strip()[:800]
            if t_text:
                full_txt = f"【{t_title}】{t_text}" if not t_text.startswith("【") else t_text
                threads.append({"id": f"pt_ai_{idx + 1}_{uuid.uuid4().hex[:5]}", "title": t_title, "stage": "setup", "text": full_txt})
        elif isinstance(item, str) and item.strip():
            threads.append({"id": f"pt_ai_{idx + 1}_{uuid.uuid4().hex[:5]}", "title": f"长线伏笔 {idx + 1}", "stage": "setup", "text": item.strip()[:800]})
    if not threads:
        threads = fallback["plot_threads"]

    # 主编终审评估归一化
    raw_audit = _optional_mapping(parsed.get("chief_editor_audit"))
    raw_sc = _rounded_score(raw_audit.get("score"))
    a_score = max(40, min(98, raw_sc)) if raw_sc is not None else fallback["chief_editor_audit"]["score"]
    a_grade, _ = _grade_for_score(a_score)
    strengths = _audit_notes(raw_audit.get("strengths")) or fallback["chief_editor_audit"]["strengths"]
    risks = _audit_notes(raw_audit.get("risks")) or fallback["chief_editor_audit"]["risks"]
    chief_audit = {
        "score": a_score,
        "grade": str(raw_audit.get("grade") or a_grade).strip()[:4] or a_grade,
        "summary": str(raw_audit.get("summary") or fallback["chief_editor_audit"]["summary"]).strip()[:360],
        "strengths": strengths,
        "risks": risks,
    }

    # 分卷/章节/场景严格对齐 counts 并通过 validate_blueprint
    vol_n = counts["volumes"]
    ch_n = counts["chapters_per_volume"]
    sc_n = counts["scenes_per_chapter"]
    raw_vols = _optional_list(parsed.get("volumes"))
    fb_vols = fallback["blueprint"]["volumes"]
    volumes: list[dict[str, Any]] = []
    for vi in range(vol_n):
        fb_v = fb_vols[vi] if vi < len(fb_vols) else fb_vols[0]
        rv = _mapping_at(raw_vols, vi)
        raw_chs = _optional_list(rv.get("chapters"))
        chapters: list[dict[str, Any]] = []
        for ci in range(ch_n):
            fb_c = fb_v["chapters"][ci] if ci < len(fb_v["chapters"]) else fb_v["chapters"][0]
            rc = _mapping_at(raw_chs, ci)
            raw_scs = _optional_list(rc.get("scenes"))
            ch_pov = str(rc.get("pov") or fb_c["pov"]).strip()[:200] or fb_c["pov"]
            scenes: list[dict[str, Any]] = []
            for si in range(sc_n):
                fb_s = fb_c["scenes"][si] if si < len(fb_c["scenes"]) else fb_c["scenes"][0]
                rs = _mapping_at(raw_scs, si)
                scenes.append({
                    "id": f"sc_ai_{volume_offset + vi + 1}_{ci + 1}_{si + 1}_{uuid.uuid4().hex[:6]}",
                    "title": str(rs.get("title") or fb_s["title"]).strip()[:200] or fb_s["title"],
                    "goal": str(rs.get("goal") or fb_s["goal"]).strip()[:2000] or fb_s["goal"],
                    "location": str(rs.get("location") or fb_s["location"]).strip()[:200] or fb_s["location"],
                    "pov": str(rs.get("pov") or ch_pov).strip()[:200] or ch_pov,
                })
            chapters.append({
                "id": f"ch_ai_{volume_offset + vi + 1}_{ci + 1}_{uuid.uuid4().hex[:6]}",
                "title": str(rc.get("title") or fb_c["title"]).strip()[:200] or fb_c["title"],
                "goal": str(rc.get("goal") or fb_c["goal"]).strip()[:3000] or fb_c["goal"],
                "pov": ch_pov,
                "hook": str(rc.get("hook") or fb_c["hook"]).strip()[:2000] or fb_c["hook"],
                "scenes": scenes,
            })
        volumes.append({
            "id": f"vol_ai_{volume_offset + vi + 1}_{uuid.uuid4().hex[:6]}",
            "title": str(rv.get("title") or fb_v["title"]).strip()[:240] or fb_v["title"],
            "summary": str(rv.get("summary") or fb_v["summary"]).strip()[:5000] or fb_v["summary"],
            "chapters": chapters,
        })

    blueprint = {
        **fallback["blueprint"],
        "premise": str(direction.get("premise") or overview_bible["high_concept"] or fallback["blueprint"]["premise"]).strip()[:9000],
        "contract": "\n".join([
            f"【全书立项总览】《{book}》｜{_format_conception_spec_summary(spec)}",
            f"【叙事铁律】{overview_bible['narrative_iron_rules']}",
            f"【金手指与代价锁】{overview_bible['golden_finger_design']}",
            f"【世界与势力断层】{overview_bible['world_and_factions']}",
        ])[:18000],
        "outline": "\n".join([
            f"【高概念卖点】{overview_bible['high_concept']}",
            f"【市场定位】{overview_bible['market_positioning']}",
            f"【金手指设计】{overview_bible['golden_finger_design']}",
            f"【世界与势力】{overview_bible['world_and_factions']}",
            f"【分卷升级阶梯】{overview_bible['volume_escalation']}",
        ])[:18000],
        "volumes": volumes,
    }
    validated_bp = moyu_workspace.validate_blueprint(blueprint)
    return {
        "overview_bible": overview_bible,
        "world_cards": cards,
        "plot_threads": threads,
        "chief_editor_audit": chief_audit,
        "blueprint": validated_bp,
    }


# ==================== v33 四站式轻量引导开书 + 滚动章纲引擎 ====================

def _build_offline_foundation(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    direction: Mapping[str, Any],
) -> dict[str, Any]:
    plat_id = _resolve_platform_id(spec, seed_idea)
    plat = _platform_profile(plat_id)
    channel_id = _resolve_channel_id(spec, seed_idea)
    raw_genre = str(spec.get("genre") or "").strip()
    gc = _resolve_genre_charter(raw_genre, channel_id)
    pool = gc["offline_pool"]
    pillars = gc["foundation_pillars"]
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_txt = " + ".join(tropes) if tropes else gc["label"]
    is_fast = bool(plat["fast_dopamine"])
    book = (title or str(direction.get("suggested_title") or "")).strip() or (
        pool["fast_titles"][0] if is_fast else pool["classic_titles"][0]
    )

    dir_hero = direction.get("protagonist")
    hero_name = _clean_conception_name(
        spec.get("protagonistName")
        or (dir_hero.get("name") if isinstance(dir_hero, Mapping) else dir_hero)
        or direction.get("protagonist_name")
    ) or pool["heroes"][0]
    hero_identity = (str(dir_hero.get("identity") or "").strip() if isinstance(dir_hero, Mapping) else "") or (
        f"{pool['places'][0]}开局破局主角"
    )
    hero_desire = (str(dir_hero.get("desire") or "").strip() if isinstance(dir_hero, Mapping) else "") or (
        f"凭核心底牌打破{gc['label']}生死/资源困局，把主动权彻底攥在自己手里"
    )
    hero_flaw = (str(dir_hero.get("flaw") or "").strip() if isinstance(dir_hero, Mapping) else "") or (
        "行事果断护短、从不轻易把后背交给外人"
    )

    dir_antag = direction.get("antagonist")
    antag_name = _clean_conception_name(
        (dir_antag.get("name") if isinstance(dir_antag, Mapping) else dir_antag)
    ) or pool["foes"][0]
    antag_identity = (str(dir_antag.get("identity") or "").strip() if isinstance(dir_antag, Mapping) else "") or (
        f"{gc['label']}初期强敌/压迫者"
    )
    antag_drive = (str(dir_antag.get("conflict_drive") or "").strip() if isinstance(dir_antag, Mapping) else "") or (
        "仗着先手信息与资源优势企图把主角压死在萌芽阶段"
    )

    dir_gf = direction.get("golden_finger")
    gf_hint = str(spec.get("goldenFinger") or spec.get("goldenFingerType") or "").strip()
    gf_name = (
        (str(dir_gf.get("name") or "").strip() if isinstance(dir_gf, Mapping) else "")
        or (gf_hint.split("：")[0][:24] if gf_hint else "")
        or gc["golden_fingers"][0]
    )
    gf_mech = (
        gf_hint
        or (str(dir_gf.get("mechanism") or "").strip() if isinstance(dir_gf, Mapping) else str(dir_gf or "").strip())
        or pool["default_gf"]
    )
    gf_cost = (
        (str(dir_gf.get("hard_cost") or "").strip() if isinstance(dir_gf, Mapping) else "")
        or (
            "趣味触发条件：需要主动破局、击败高价值目标或触发隐藏机制才能大幅提升收益（零憋屈纯爽感阀门）"
            if is_fast
            else "受资源、冷却与规则边界约束，需要结合局势与谋略精准使用"
        )
    )
    gf_growth = (
        f"初阶在{pool['places'][0]}完成首轮破局收割 → 中阶越级反杀强敌解锁进阶形态 → 高阶横推更高维大舞台"
        if is_fast
        else "初期保命破局 → 中期借势升级 → 后期撬动更高维大格局"
    )
    ally_name = pool["heroes"][1] if len(pool["heroes"]) > 1 and pool["heroes"][1] != hero_name else ("陆骁" if channel_id == "male" else "许清禾")

    one_line = (
        str(direction.get("high_concept") or direction.get("premise") or seed_idea).strip()[:240]
        or f"【{gc['label']}】{hero_name}在{pool['places'][0]}直面{antag_name}压迫，反手激活「{gf_name}」完成绝地翻盘！"
    )
    return {
        "title": book,
        "one_line_hook": one_line,
        "foundation_pillars": pillars,
        "golden_finger": {
            "name": gf_name[:60],
            "mechanism": gf_mech[:400],
            "hard_cost": gf_cost[:300],
            "growth_path": gf_growth[:300],
        },
        "worldview": {
            "era_and_stage": f"【{pillars['era_and_stage']['label']}】紧扣{gc['label']}（{trope_txt}）核心舞台，开局直入{pool['places'][0]}：{gc['tagline']}。",
            "core_rules": f"【{pillars['core_rules']['label']}】体系规则透明自洽，主角凭借「{gf_name}」在{pool['places'][0]}打破既有死局，全程严守{gc['label']}战力与逻辑边界。",
            "factions_and_conflict": f"【{pillars['factions_and_conflict']['label']}】以{antag_name}为代表的先发强敌把持初期筹码，背后牵连更大阵营博弈，成为{hero_name}一路破局掠夺与升级的试金石。",
            "narrative_iron_rules": (
                f"【{pillars['narrative_iron_rules']['label']}】{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']} × {plat['label']} · 全程锁定「{pov_label}」，单章约 {plat['default_wpc']} 字，每章必有实质推进与硬钩子，严禁跨频串味。"
            ),
        },
        "characters": [
            {
                "role": "主角",
                "name": hero_name,
                "identity": hero_identity[:120],
                "desire": hero_desire[:200],
                "flaw": hero_flaw[:180],
            },
            {
                "role": "初期强敌",
                "name": antag_name,
                "identity": antag_identity[:120],
                "desire": antag_drive[:200],
                "flaw": "过度迷信既有优势，低估主角借金手指掀桌的决断与狠辣",
            },
            {
                "role": "关键搭档",
                "name": ally_name,
                "identity": f"{gc['label']}清醒同行者 / 情报与战力互补搭档",
                "desire": f"与{hero_name}互相借力打破既得利益格局",
                "flaw": "原则鲜明、讲究利益交换，不会无脑盲从",
            },
        ],
    }


def _render_direction_brief(direction: Mapping[str, Any] | None) -> str:
    """无损压缩第 1 站方向为高密度中文摘要（彻底替代 json.dumps[:1800] 暴力腰斩）。"""
    if not isinstance(direction, Mapping) or not direction:
        return ""
    lines: list[str] = []
    if direction.get("suggested_title") or direction.get("title"):
        _dir_tag = str(direction.get("tag") or "").strip()
        _dir_tag_bit = f"（{_dir_tag}）" if _dir_tag else ""
        lines.append(f"- 推荐书名/切入：{direction.get('suggested_title') or ''}｜{direction.get('title') or ''}{_dir_tag_bit}")
    if direction.get("high_concept"):
        lines.append(f"- 一句话卖点：{str(direction['high_concept'])[:180]}")
    if direction.get("premise"):
        lines.append(f"- 主线梗概：{str(direction['premise'])[:380]}")
    prot = direction.get("protagonist") if isinstance(direction.get("protagonist"), Mapping) else {}
    if prot:
        lines.append(
            f"- 主角：{prot.get('name') or ''}（{prot.get('identity') or ''}）｜性格：{prot.get('personality') or ''}"
            f"｜欲望：{str(prot.get('desire') or '')[:90]}｜软肋：{str(prot.get('flaw') or '')[:90]}"
        )
    ant = direction.get("antagonist") if isinstance(direction.get("antagonist"), Mapping) else {}
    if ant:
        ant_drive = str(ant.get("conflict_drive") or ant.get("desire") or ant.get("motivation") or "")[:120]
        lines.append(f"- 初期对手：{ant.get('name') or ''}（{ant.get('identity') or ''}）｜动机：{ant_drive}")
    gf = direction.get("golden_finger") if isinstance(direction.get("golden_finger"), Mapping) else {}
    if gf:
        lines.append(
            f"- 金手指：{gf.get('name') or ''}｜机制：{str(gf.get('mechanism') or '')[:180]}"
            f"｜限制：{str(gf.get('hard_cost') or '')[:120]}｜成长：{str(gf.get('growth_path') or gf.get('upgrade_path') or '')[:120]}"
        )
    if direction.get("world_rule"):
        lines.append(f"- 世界法则：{str(direction['world_rule'])[:200]}")
    if direction.get("conflict"):
        lines.append(f"- 核心冲突：{str(direction['conflict'])[:180]}")
    if direction.get("hook"):
        lines.append(f"- 开局强钩：{str(direction['hook'])[:160]}")
    g3 = direction.get("golden_three_chapters")
    if isinstance(g3, list) and g3:
        lines.append("- 黄金三章：" + " → ".join(str(x)[:90] for x in g3[:3]))
    elif isinstance(g3, str) and g3.strip():
        lines.append(f"- 黄金三章：{g3.strip()[:260]}")
    fs = direction.get("foreshadowing")
    if isinstance(fs, list) and fs:
        lines.append("- 预埋伏笔：" + "；".join(str(x)[:80] for x in fs[:4]))
    elif isinstance(fs, str) and fs.strip():
        lines.append(f"- 预埋伏笔：{fs.strip()[:220]}")
    return "\n".join(lines)


def _render_foundation_brief(foundation: Mapping[str, Any] | None) -> str:
    """无损压缩第 2 站核心地基为高密度中文摘要，100% 保留叙事铁律与全体核心人物。"""
    if not isinstance(foundation, Mapping) or not foundation:
        return ""
    lines: list[str] = []
    if foundation.get("title"):
        lines.append(f"- 锁定书名：《{foundation['title']}》")
    if foundation.get("one_line_hook"):
        lines.append(f"- 一句话钩子：{str(foundation['one_line_hook'])[:180]}")
    gf = foundation.get("golden_finger") if isinstance(foundation.get("golden_finger"), Mapping) else {}
    if gf:
        lines.append(
            f"- 金手指【{gf.get('name') or ''}】：{str(gf.get('mechanism') or '')[:220]}"
            + (f"｜边界：{str(gf.get('hard_cost') or '')[:140]}" if gf.get("hard_cost") else "")
            + (f"｜演化：{str(gf.get('growth_path') or gf.get('upgrade_path') or '')[:140]}" if (gf.get("growth_path") or gf.get("upgrade_path")) else "")
        )
    wv = foundation.get("worldview") if isinstance(foundation.get("worldview"), Mapping) else {}
    if wv:
        if wv.get("narrative_iron_rules"):
            lines.append(f"- ⛔ 叙事铁律：{str(wv['narrative_iron_rules'])[:260]}")
        if wv.get("era_and_stage"):
            lines.append(f"- 时代舞台：{str(wv['era_and_stage'])[:200]}")
        if wv.get("core_rules"):
            lines.append(f"- 核心规则：{str(wv['core_rules'])[:220]}")
        if wv.get("factions_and_conflict"):
            lines.append(f"- 势力冲突：{str(wv['factions_and_conflict'])[:220]}")
    chars = foundation.get("characters") if isinstance(foundation.get("characters"), list) else []
    if chars:
        lines.append("- 核心人物组：")
        for c in chars[:6]:
            if isinstance(c, Mapping):
                _cid_txt = str(c.get("identity") or "").strip()[:60]
                _cid_bit = f"（{_cid_txt}）" if _cid_txt else ""
                lines.append(
                    f"  · [{c.get('role') or '角色'}] {c.get('name') or ''}{_cid_bit}"
                    + (f"｜性格：{str(c.get('personality') or '')[:60]}" if c.get("personality") else "")
                    + f"｜欲：{str(c.get('desire') or '')[:70]}｜肋：{str(c.get('flaw') or '')[:70]}"
                )
    return "\n".join(lines)


def _render_outline_brief(outline: Mapping[str, Any] | None) -> str:
    """无损压缩第 3 站总纲与卷纲为高密度中文摘要，100% 保留节拍与全部长线伏笔。"""
    if not isinstance(outline, Mapping) or not outline:
        return ""
    lines: list[str] = []
    if outline.get("master_synopsis"):
        lines.append(f"- 全书总纲：{str(outline['master_synopsis'])[:1200]}")
    if outline.get("core_selling_point"):
        lines.append(f"- 核心卖点：{str(outline['core_selling_point'])[:200]}")
    if outline.get("volume_roadmap"):
        lines.append(f"- 分卷阶梯：{str(outline['volume_roadmap'])[:1600]}")
    vol = outline.get("volume") if isinstance(outline.get("volume"), Mapping) else {}
    if vol:
        lines.append(f"- 本卷【{vol.get('title') or ''}】：{str(vol.get('summary') or '')[:280]}")
        if vol.get("climax_goal"):
            lines.append(f"- 本卷终极高潮：{str(vol['climax_goal'])[:220]}")
        def _coerce_brief_lines(raw_val: Any, *, max_items: int = 6, max_chars: int = 320) -> str:
            if isinstance(raw_val, str):
                s = "；".join(ln.strip() for ln in raw_val.splitlines() if ln.strip())
                return s[:max_chars]
            if isinstance(raw_val, list):
                items_fmt: list[str] = []
                for it in raw_val[:max_items]:
                    if isinstance(it, Mapping):
                        bn = str(it.get("name") or it.get("title") or "").strip()
                        bo = str(it.get("overview") or it.get("summary") or it.get("goal") or "").strip()[:100]
                        if bn or bo:
                            items_fmt.append(f"{bn}：{bo}" if bn and bo else (bn or bo))
                    elif str(it).strip():
                        items_fmt.append(str(it).strip()[:120])
                return "；".join(items_fmt)[:max_chars]
            return ""

        bl_s = _coerce_brief_lines(vol.get("branch_lines"), max_items=5, max_chars=360)
        if bl_s:
            lines.append("- 本卷核心支线：" + bl_s)
        vr_s = _coerce_brief_lines(vol.get("volume_rules"), max_items=6, max_chars=360)
        if vr_s:
            lines.append("- 本卷动作铁律：" + vr_s)
        vb_s = _coerce_brief_lines(vol.get("negative_style_bans"), max_items=5, max_chars=300)
        if vb_s:
            lines.append("- 本卷负向文风禁令：" + vb_s)
        vs_s = _coerce_brief_lines(vol.get("target_entity_snapshot"), max_items=6, max_chars=360)
        if vs_s:
            lines.append("- 卷末战力/状态红线：" + vs_s)
        beats = vol.get("beats") if isinstance(vol.get("beats"), list) else []
        if beats:
            lines.append("- 本卷阶段节拍：")
            for b in beats[:8]:
                if isinstance(b, Mapping):
                    lines.append(f"  · {b.get('stage') or ''}：{str(b.get('goal') or '')[:140]}")
    pts = outline.get("plot_threads") if isinstance(outline.get("plot_threads"), list) else []
    if pts:
        lines.append("- 预埋长线伏笔：")
        for pt in pts[:6]:
            if isinstance(pt, Mapping):
                lines.append(f"  · {pt.get('title') or ''}：{str(pt.get('text') or '')[:120]}")
    return "\n".join(lines)


def _build_conception_foundation_messages(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    direction: Mapping[str, Any],
    preset: Mapping[str, Any],
    custom_prompts: Mapping[str, Any] | None = None,
    refinement_note: str = "",
    focus_part: str = "all",
    current_foundation: Mapping[str, Any] | None = None,
    regenerate_from_edits: bool = False,
) -> tuple[str, str]:
    plat_id = _resolve_platform_id(spec, seed_idea, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    channel_id = _resolve_channel_id(spec, seed_idea)
    gc = _resolve_genre_charter(str(spec.get("genre") or ""), channel_id)
    pillars = gc["foundation_pillars"]
    effective_preset = _resolve_effective_conception_preset(plat_id, plat, preset)
    cp_clean = _resolve_effective_custom_prompts(custom_prompts, effective_preset)
    charter_section = _build_genre_charter_prompt_section(spec, plat_id, seed_idea, stage="foundation")
    clean_dir_f, overridden_dir_f = _sanitize_base_direction_against_spec(direction, spec)
    eff_direction = clean_dir_f if clean_dir_f is not None else direction
    route_contract = _build_locked_route_contract_block(
        spec=spec, plat=plat, channel_id=channel_id, gc=gc, seed_idea=seed_idea,
        direction=eff_direction, foundation=current_foundation, stage="foundation",
    )
    sys_prompt = _compose_conception_system_prompt(cp_clean, effective_preset, plat, channel_id)
    bible_extra = str(cp_clean.get("bible_prompt") or "").strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    is_fast = bool(plat["fast_dopamine"])
    focus_map = {
        "all": f"按【{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']} × {plat['label']}】标准打磨本书三合一核心地基：{'零憋屈趣味' if is_fast else '成长博弈'}金手指、题材专属四柱世界观、3–4 位立体核心人物。",
        "golden_finger": f"⚠️【只重点重写 golden_finger】给出贴合【{gc['label']}】、{'0.5秒看懂且零憋屈' if is_fast else '规则清晰有博弈感'}的金手指机制，其余字段尽量保持原样。",
        "worldview": f"⚠️【只重点重写 worldview】按【{gc['label']}】专属四柱把舞台、核心规则与势力冲突写透，其余字段保持原样。",
        "characters": f"⚠️【只重点重写 characters】设计贴合【{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']}】的 3–4 位核心人物（起顺口自然人名、避开常见套名），其余字段保持原样。",
    }
    focus_inst = focus_map.get(focus_part, focus_map["all"])
    locked_block = ""
    if isinstance(current_foundation, Mapping) and current_foundation:
        found_brief = _render_foundation_brief(current_foundation)
        if regenerate_from_edits:
            locked_block = (
                "\n⚠️【按作者手动改动联动重算（最高优先级）】以作者手改的书名、钩子、金手指、世界观或人物为绝对锚点联动打磨全盘，保留修改绝不打回旧版：\n"
                f"{found_brief}\n"
            )
        else:
            locked_block = f"\n当前作者已有地基参考：\n{found_brief}\n"
    dir_block = ""
    if eff_direction:
        dir_block = f"\n选定方向参考：\n{_render_direction_brief(eff_direction)}\n"
    if overridden_dir_f:
        dir_block = (
            "\n⚠️【上方核心设定变更覆盖声明（绝对压倒旧方向卡片）】\n"
            + "\n".join(f"- {item}" for item in overridden_dir_f)
            + "\n→ 与新设定冲突的旧方向金手指/流派/主角名全部废弃重造，严禁新旧杂交！\n"
            + dir_block
        )
    refine_block = f"\n作者本轮调整要求：{refinement_note}\n" if refinement_note else ""
    bible_block = f"\n【作者附加立项指令】\n{bible_extra[:1200]}\n" if bible_extra else ""
    hard_cost_desc = (
        "趣味触发条件、冷却或爽点放大规则（不写折寿/吐血/失忆虐主）"
        if is_fast
        else "清晰边界限制、冷却条件或代价权衡"
    )
    style_hint_block = _resolve_conception_style_hint(spec, plat_id, channel_id, gc)
    macro_scale_block = _build_macro_scale_control_block(spec, plat, vol_no=1, stage="foundation")
    found_extra_txt = _render_foundation_brief(current_foundation) if isinstance(current_foundation, Mapping) and current_foundation else ""
    canon_grounding_block = _build_webnovel_lingo_and_canon_grounding_block(
        spec, gc, seed_idea, eff_direction, stage="foundation", extra_text=found_extra_txt,
    )
    user_prompt = (
        f"{focus_inst}\n\n"
        f"{route_contract}\n\n"
        f"{macro_scale_block}\n\n"
        + (f"{canon_grounding_block}\n\n" if canon_grounding_block else "")
        + f"{charter_section}\n\n"
        + (f"{style_hint_block}\n\n" if style_hint_block else "")
        + f"{_ANTI_SLOP_CONCRETENESS_LAW}\n"
        f"{bible_block}\n"
        f"书名：{title or str(direction.get('suggested_title') or '按平台公式拟定爆款书名')}\n"
        f"脑洞：{seed_idea or str(direction.get('premise') or '紧贴已确诊题材与金手指展开')}\n"
        f"规格：{_format_conception_spec_summary(spec)}｜视角：{pov_label}\n"
        f"{dir_block}{locked_block}{refine_block}\n"
        "只输出严格合法 JSON 对象（无 Markdown 代码块与解释）：\n"
        "{\n"
        f'  "title": "符合【{plat["label"]} × {gc["label"]}】点击率公式的书名",\n'
        '  "one_line_hook": "0.5 秒看懂的大白话高概念钩子",\n'
        '  "golden_finger": {\n'
        '    "name": "金手指名称",\n'
        '    "mechanism": "触发方式与具象画面感爽点",\n'
        f'    "hard_cost": "{hard_cost_desc}",\n'
        '    "growth_path": "前/中/后期升级演化路线"\n'
        "  },\n"
        '  "worldview": {\n'
        f'    "era_and_stage": "{pillars["era_and_stage"]["label"]}：{pillars["era_and_stage"]["placeholder"]}",\n'
        f'    "core_rules": "{pillars["core_rules"]["label"]}：{pillars["core_rules"]["placeholder"]}",\n'
        f'    "factions_and_conflict": "{pillars["factions_and_conflict"]["label"]}：{pillars["factions_and_conflict"]["placeholder"]}",\n'
        f'    "narrative_iron_rules": "{pillars["narrative_iron_rules"]["label"]}：{pillars["narrative_iron_rules"]["placeholder"]}"\n'
        "  },\n"
        '  "characters": [\n'
        '    {"role": "主角", "name": "贴合题材的好记姓名", "identity": "开局身份处境", "personality": "性格底线与说话口吻", "desire": "核心欲望", "flaw": "鲜活性格特色或软肋"},\n'
        '    {"role": "初期强敌", "name": "对手姓名", "identity": "立场与身份", "personality": "行事做派与城府", "desire": "直白动机", "flaw": "可被反制的破绽"},\n'
        '    {"role": "关键搭档", "name": "搭档姓名", "identity": "身份与互补点", "personality": "脾气与交往分寸", "desire": "合作原因", "flaw": "鲜活执念或立场冲突点"}\n'
        "  ]\n"
        "}"
    )
    return sys_prompt, user_prompt


def _normalize_foundation(
    parsed: Mapping[str, Any] | None,
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    direction: Mapping[str, Any],
    focus_part: str = "all",
    current_foundation: Mapping[str, Any] | None = None,
    allow_offline_fallback: bool = True,
) -> dict[str, Any] | None:
    fb = _build_offline_foundation(title=title, seed_idea=seed_idea, spec=spec, direction=direction)
    all_bans, non_zhushen, is_fast_plat, slop_bans = _collect_scrub_context(spec, seed_idea)
    _sc = lambda val: _scrub_direction_text(val, all_bans, non_zhushen, fast_dopamine=is_fast_plat, extra_slop_bans=slop_bans)
    base = dict(fb)
    if isinstance(current_foundation, Mapping) and current_foundation:
        if str(current_foundation.get("title") or "").strip():
            base["title"] = str(current_foundation["title"]).strip()[:100]
        if str(current_foundation.get("one_line_hook") or "").strip():
            base["one_line_hook"] = str(current_foundation["one_line_hook"]).strip()[:300]
        if isinstance(current_foundation.get("golden_finger"), Mapping):
            base["golden_finger"] = {
                k: str(current_foundation["golden_finger"].get(k) or fb["golden_finger"][k]).strip()[:400]
                for k in ("name", "mechanism", "hard_cost", "growth_path")
            }
        if isinstance(current_foundation.get("worldview"), Mapping):
            base["worldview"] = {
                k: str(current_foundation["worldview"].get(k) or fb["worldview"][k]).strip()[:600]
                for k in ("era_and_stage", "core_rules", "factions_and_conflict", "narrative_iron_rules")
            }
        if isinstance(current_foundation.get("characters"), list) and current_foundation["characters"]:
            base["characters"] = [
                {
                    "role": str(c.get("role") or "人物").strip()[:24],
                    "name": str(c.get("name") or "").strip()[:24],
                    "identity": str(c.get("identity") or "").strip()[:160],
                    "personality": str(c.get("personality") or "").strip()[:180],
                    "desire": str(c.get("desire") or "").strip()[:240],
                    "flaw": str(c.get("flaw") or "").strip()[:220],
                }
                for c in current_foundation["characters"][:6]
                if isinstance(c, Mapping) and str(c.get("name") or "").strip()
            ] or fb["characters"]

    if not isinstance(parsed, Mapping):
        return base if allow_offline_fallback else None

    src_parsed: Mapping[str, Any] = parsed
    for wrap_key in ("foundation", "data", "result"):
        cand = src_parsed.get(wrap_key)
        if isinstance(cand, Mapping) and any(
            k in cand for k in ("golden_finger", "worldview", "characters", "one_line_hook", "title")
        ):
            src_parsed = cand
            break

    matched_ai_fields = 0
    out = dict(base)
    if focus_part == "all":
        t_val = _sc(str(src_parsed.get("title") or "").strip())[:100]
        if t_val:
            matched_ai_fields += 1
            if not title:
                out["title"] = t_val
        hook_val = _sc(str(src_parsed.get("one_line_hook") or "").strip())[:300]
        if hook_val:
            matched_ai_fields += 1
            out["one_line_hook"] = hook_val

    if focus_part in {"all", "golden_finger"} and isinstance(src_parsed.get("golden_finger"), Mapping):
        rg = src_parsed["golden_finger"]
        if any(str(rg.get(k) or "").strip() for k in ("name", "mechanism", "hard_cost", "growth_path")):
            matched_ai_fields += 1
        out["golden_finger"] = {
            k: _sc(str(rg.get(k) or base["golden_finger"][k]).strip())[:400] or base["golden_finger"][k]
            for k in ("name", "mechanism", "hard_cost", "growth_path")
        }
    if focus_part in {"all", "worldview"} and isinstance(src_parsed.get("worldview"), Mapping):
        rw = src_parsed["worldview"]
        if any(str(rw.get(k) or "").strip() for k in ("era_and_stage", "core_rules", "factions_and_conflict", "narrative_iron_rules")):
            matched_ai_fields += 1
        out["worldview"] = {
            k: _sc(str(rw.get(k) or base["worldview"][k]).strip())[:600] or base["worldview"][k]
            for k in ("era_and_stage", "core_rules", "factions_and_conflict", "narrative_iron_rules")
        }
    if focus_part in {"all", "characters"} and isinstance(src_parsed.get("characters"), list):
        hero_custom = str(spec.get("protagonistName") or "").strip()
        chars: list[dict[str, str]] = []
        seen: set[str] = set()
        for idx_c, item in enumerate(src_parsed["characters"][:6]):
            if not isinstance(item, Mapping):
                continue
            allow_exact = bool(idx_c == 0 and hero_custom and hero_custom == str(item.get("name") or "").strip())
            nm = _clean_conception_name(
                item.get("name"),
                reject_cliche=not allow_exact,
                fast_dopamine=is_fast_plat,
            )
            if not nm and idx_c == 0:
                nm = hero_custom or base["characters"][0]["name"]
            if not nm or nm.lower() in seen:
                continue
            seen.add(nm.lower())
            chars.append({
                "role": _sc(str(item.get("role") or ("主角" if not chars else "关键人物")).strip())[:24],
                "name": nm,
                "identity": _sc(str(item.get("identity") or "").strip())[:160],
                "personality": _sc(str(item.get("personality") or "").strip())[:180],
                "desire": _sc(str(item.get("desire") or "").strip())[:240],
                "flaw": _sc(str(item.get("flaw") or "").strip())[:220],
            })
        if chars:
            matched_ai_fields += 1
            out["characters"] = chars
    if not allow_offline_fallback and matched_ai_fields == 0:
        return None
    return out


def _build_offline_outline(
    *,
    title: str,
    spec: Mapping[str, Any],
    foundation: Mapping[str, Any],
    volume_offset: int = 0,
    seed_idea: str = "",
) -> dict[str, Any]:
    plat_id = _resolve_platform_id(spec, seed_idea or str(spec.get("hint") or ""))
    plat = _platform_profile(plat_id)
    channel_id = _resolve_channel_id(spec, seed_idea or str(spec.get("hint") or ""))
    gc = _resolve_genre_charter(str(spec.get("genre") or "").strip(), channel_id)
    pool = gc["offline_pool"]
    locks = _extract_author_locks(spec)
    tropes = locks["tropes"]
    trope_txt = " + ".join(tropes[:2]) if tropes else gc["label"]
    gf = _optional_mapping(foundation.get("golden_finger"))
    chars = _optional_list(foundation.get("characters"))
    hero = str(_mapping_at(chars, 0).get("name") or pool["heroes"][0])
    antag = str(_mapping_at(chars, 1).get("name") or pool["foes"][0])
    ally = str(_mapping_at(chars, 2).get("name") or (pool["heroes"][1] if len(pool["heroes"]) > 1 else "关键同行者"))
    gf_name = str(gf.get("name") or (locks["golden_finger"].split("：")[0][:24] if locks["golden_finger"] else "") or gc["golden_fingers"][0])
    gf_mech = str(gf.get("mechanism") or locks["golden_finger"] or pool["default_gf"])[:90]
    place0 = pool["places"][0]
    place1 = pool["places"][1] if len(pool["places"]) > 1 else f"{gc['label']}核心大舞台"
    vol_no = volume_offset + 1
    hook = str(foundation.get("one_line_hook") or f"{hero}在{place0}启用「{gf_name}」，直接打破{antag}掌控的死局。").strip()
    payload = _resolve_genre_dopamine_payload(gc, tropes, f"{gf_name} {gf_mech}", seed_idea)
    is_free_zhutian = _is_non_zhushen_zhutian(gc["id"], tropes, f"{gf_name} {gf_mech}", seed_idea)

    if plat_id == "fanqie":
        if is_free_zhutian:
            vol_title = f"第 {vol_no} 卷 首穿{place0[:10]}熬走群雄"
            master_syn = (
                f"{hero}携「{gf_name}」踏入{place0}（{trope_txt}），别人争一朝之气、拼尽寿元，他偏凭长生久视与先知先觉提前截胡核心机缘。"
                f"面对{antag}步步封锁，{hero}不硬耗、不吃瘪，靠时间差与暗中攒底蕴把对方熬到油尽灯枯、反手收割绝学与遗产；"
                f"从第 {vol_no} 卷小界试水起飞，一路穿行武侠/民国/仙侠诸天，每换一个世界底蕴翻倍，终成横跨万界的不死幕后大能！"
            )
            beats = [
                {"stage": "1. 黄金三章（第1-3章·加书架生死线）", "goal": f"前300字切入{place0}险境，{hero}激活「{gf_name}」抢先截胡首份核心机缘，识破{antag}算计完成零憋屈首轮反制并落袋实利。"},
                {"stage": "2. 首测爬坡（第4-10章·约2万字一测保完读）", "goal": f"{hero}借长生体与跨界信息差连环收割{place0}隐藏武学/资源，避开正面消耗反手设局让{antag}吃暗亏，第10章拿下首个阶段大胜。"},
                {"stage": "3. 新书首秀PK（第11-30章·约5-6万字冲爆量）", "goal": f"岁月流转间{hero}底蕴彻底质变，借时间差与「{gf_name}」进阶效果正面碾压{antag}所在旧势力，接管首界核心资源，引爆高潮！"},
                {"stage": "4. 十万字验证期大高潮（第31-50章·首卷阶段高潮而非全书结局）", "goal": f"彻底改写{place0}时代结局、熬走或镇压首卷顶级巨头，携满身诸界绝学推开通往{place1}的下一扇时空大门！"},
            ]
        else:
            vol_title = f"第 {vol_no} 卷 {place0[:10]}亮挂翻盘"
            master_syn = (
                f"{hero}开局置身{place0}（{gc['label']} · {trope_txt}），前脚刚遭{antag}堵死退路，后脚直接启动「{gf_name}」（{gf_mech[:45]}），零憋屈当场撕开缺口！"
                f"从首卷反制{antag}、收割{place0}第一笔硬核底蕴起步，每一阶段都有实打实的境界/资源/地位账单落袋，5万字首秀清算初期障碍，10万字验证期直接掀翻首图格局杀入{place1}！"
            )
            beats = [
                {"stage": "1. 黄金三章（第1-3章·加书架生死线）", "goal": f"前300字直切{place0}紧迫困局，{hero}前800字亮出「{gf_name}」完成首轮{gc['label']}原生破局，反压{antag}拿稳第一笔实在收获与钩子。"},
                {"stage": "2. 首测爬坡（第4-10章·约2万字一测保完读）", "goal": f"紧扣「{payload['dopamine_axis'][:46]}」，{hero}在冲突破局、搜刮变强与信息差设局间交替推进，连破{antag}多轮施压拿下首胜。"},
                {"stage": "3. 新书首秀PK（第11-30章·约5-6万字冲爆量）", "goal": f"{hero}借「{gf_name}」首次进阶彻底清算{place0}初期压迫势力，实力与话语权实现质变跃迁，引爆高燃高潮冲破首秀流量池。"},
                {"stage": "4. 十万字验证期大高潮（第31-50章·首卷阶段高潮而非全书结局）", "goal": f"正面掀翻{antag}背后顶级阵营彻底改写首卷格局，携丰厚底蕴推开第 {vol_no + 1} 卷「{place1}」更高维舞台大门。"},
            ]
        return {
            "master_synopsis": master_syn,
            "core_selling_point": f"番茄小说高完读 × {gc['label']}（{trope_txt}）：{hook[:72]} + 零憋屈「{gf_name}」 + 2000字竖屏听书高频实利账单",
            "volume_roadmap": (
                f"第 {vol_no} 卷（{place0}起势）：黄金三章亮挂破局 → 2万字首测连环收割 → 5-6万字首秀PK清算{antag} → 10万字验证期掀翻首图 → "
                f"第 {vol_no + 1} 卷（进军{place1}）：解锁「{gf_name}」进阶形态降维横推更高层级势力 → 终卷：汇聚全书伏笔登顶巅峰。"
            ),
            "volume": {
                "title": vol_title,
                "summary": f"在{place0}，{hero}凭「{gf_name}」打破{antag}的封锁与压迫，紧扣{gc['label']}原生爽点一路滚雪球壮大，最终彻底改写首卷势力版图并迈向{place1}。",
                "climax_goal": f"十万字验证期大高潮：{hero}借进阶版「{gf_name}」与前期沉淀底蕴，正面碾压{antag}背后的首卷顶级势力，战果轰动全界并推开{place1}新门！",
                "beats": beats,
            },
            "plot_threads": [
                {"title": f"「{gf_name}」的进阶触发规则", "text": "首卷在2万字首测与5万字首秀PK分别解锁隐藏玩法，让爽感持续升级不疲软。"},
                {"title": f"{antag}背后的首卷真正操盘手", "text": f"清算{antag}后露出真正把持{place0}核心资源的幕后巨头，直接支撑10万字验证期决战。"},
                {"title": f"通往{place1}的越界契机", "text": f"首卷中段埋下高阶地图线索，卷末大战后顺理成章切入第 {vol_no + 1} 卷更大舞台。"},
            ],
        }

    if plat_id == "jinjiang":
        return {
            "master_synopsis": (
                f"清醒独立的{hero}在{place0}撞破{antag}织就的困局，被迫与立场错位的{ally}结成危险同盟。"
                f"一边凭「{gf_name}」稳步在{gc['label']}（{trope_txt}）棋盘上翻身立业，一边在克制试探与极限推拉中彼此动心；"
                f"当 6–8 万字入 V 掉马与身世秘密轰然撕裂，偏爱护短与双向奔赴同步引爆，最终事业登顶、人心归位！"
            ),
            "core_selling_point": f"晋江高口碑 × {gc['label']}：{hook[:72]} + 清醒事业破局 + 极限情感拉扯与掉马名场面",
            "volume_roadmap": (
                f"第 {vol_no} 卷（{place0}初遇绑定）：立场错位交锋 → 夹子期双线推拉搞事业 → 6–8万字入V掉马破防 → 卷末并肩翻盘 → "
                f"第 {vol_no + 1} 卷（{place1}棋盘升级）：揭开旧案与身世暗线，双向奔赴登顶。"
            ),
            "volume": {
                "title": f"第 {vol_no} 卷 错位同盟与入局",
                "summary": f"{hero}在{place0}借「{gf_name}」反制{antag}算计，与{ally}从互相戒备到暗生偏爱，在事业破局与身份掉马危机中完成首卷蜕变。",
                "climax_goal": f"入V与卷末双高光：{hero}当众反杀{antag}夺回主动权，隐藏身份彻底揭开后与{ally}打破心防双向奔赴！",
                "beats": [
                    {"stage": "1. 惊艳初遇与立场错位（第1-3章·留收藏）", "goal": f"在{place0}抛出紧迫算计，{hero}清醒破局并亮出「{gf_name}」，与{ally}形成高张力立场错位初遇。"},
                    {"stage": "2. 危机绑定与极限推拉（第4-15章·冲夹子）", "goal": f"{hero}借势搞事业/破困局连削{antag}羽翼，与{ally}在合作试探间产出密集潜台词与克制心动名场面。"},
                    {"stage": "3. 入V高潮：掉马与情感破防（6-8万字·入V线）", "goal": f"围绕「{gf_name}」或真实身份的秘密在关键修罗场撕裂，触发情感破防、偏爱护短与局势惊天逆转。"},
                    {"stage": "4. 双向奔赴与事业登顶（卷末高光）", "goal": f"彻底清算{antag}拿稳首卷事业高光，两人并肩推开第 {vol_no + 1} 卷「{place1}」更高层暗局。"},
                ],
            },
            "plot_threads": [
                {"title": f"{hero}与{ally}的隐秘旧渊源", "text": "开篇埋下错位初遇线索，6–8万字入V节点引爆掉马与情感破防。"},
                {"title": f"「{gf_name}」背后的真正代价与机密", "text": "伴随事业推进逐步显露深层牵连，把感情线与主线牢牢咬死。"},
                {"title": f"{antag}背后的世家/高层暗棋", "text": f"首卷收束时指向{place1}真正掌局者，自然过渡至下一卷。"},
            ],
        }

    if plat_id in {"qimao", "feilu"}:
        stage2 = "2. 首日十章（第4-10章·冲鲜花评价票）" if plat_id == "feilu" else "2. 首秀十章（第4-10章·短剧级连环反转）"
        stage3 = "3. 上架前横推（第11-25章·冲首日V收）" if plat_id == "feilu" else "3. 三万字一测（第11-20章·格局起势）"
        stage4 = "4. 升维扩张（第26-40章·跨界横推）" if plat_id == "feilu" else "4. 卷末大高潮（第21-40章·扬眉吐气）"
        return {
            "master_synopsis": (
                f"{hero}在{place0}（{gc['label']} · {trope_txt}）开局即遇{antag}绝境施压，反手直接激活「{gf_name}」，零憋屈当场强势翻盘！"
                f"前10章连环反转、实利暴涨，首卷横推{place0}所有阻拦势力后，携升级底牌直接杀入{place1}开启更高维碾压！"
            ),
            "core_selling_point": f"{plat['label']}极速爽线 × {gc['label']}：{hook[:72]} + 零憋屈「{gf_name}」 + 高频反转直白爽感",
            "volume_roadmap": (
                f"第 {vol_no} 卷（{place0}横推）：开局王炸反击{antag} → 前10章连环收割起飞 → 清算首图登顶 → "
                f"第 {vol_no + 1} 卷（杀入{place1}）：解锁高阶玩法继续升维横推。"
            ),
            "volume": {
                "title": f"第 {vol_no} 卷 {place0[:10]}强势翻盘",
                "summary": f"{hero}凭借「{gf_name}」在{place0}稳准狠反击{antag}与背后靠山，一路收割核心资源彻底扬眉吐气并进军{place1}。",
                "climax_goal": f"卷末横推大高潮：{hero}当众击溃{antag}背后顶级势力，彻底登顶{place0}并开启{place1}更高层级舞台！",
                "beats": [
                    {"stage": "1. 黄金三章（第1-3章·强冲突首反击）", "goal": f"开局直入{place0}高压死局，{hero}果断激活「{gf_name}」当场首轮反击{antag}，实利立刻落袋。"},
                    {"stage": stage2, "goal": f"围绕「{payload['dopamine_axis'][:46]}」，{hero}连环反转碾压多方试探，资源与战力肉眼可见飙升。"},
                    {"stage": stage3, "goal": f"彻底清算{place0}初期阻碍势力，逼出幕后真正强敌并完成关键阶位跃迁。"},
                    {"stage": stage4, "goal": f"正面横推首卷顶级靠山彻底翻盘，直接推开第 {vol_no + 1} 卷「{place1}」大舞台。"},
                ],
            },
            "plot_threads": [
                {"title": f"「{gf_name}」的高阶解锁形态", "text": "每次横推强敌都会解锁更猛的玩法与收益，全程爽点不断档。"},
                {"title": f"{antag}背后的顶层大势力", "text": "前10章反杀后顺势扯出真正巨头，撑起首卷中后段大高潮。"},
                {"title": f"{place1}的跨级入场券", "text": "首卷登顶后立刻引出更高维地图悬念，无缝衔接下一卷。"},
            ],
        }

    # qidian 默认精品长线漏斗
    return {
        "master_synopsis": (
            f"在{place0}的{gc['label']}（{trope_txt}）棋盘上，{hero}身陷{antag}主导的资源与生存困局，凭借「{gf_name}」与冷静谋算步步破冰。"
            f"从第 {vol_no} 卷小舞台摸清体系规矩、联合{ally}借势反制起步，在 12–15 万字上架节点引爆首卷势力总决战，最终推开{place1}更高维世界版图。"
        ),
        "core_selling_point": f"起点高订精品 × {gc['label']}：{hook[:78]} + 严密体系成长 + 高智商阵营博弈",
        "volume_roadmap": (
            f"第 {vol_no} 卷（{place0}立根）：内投前3万字立稳人设与外挂边界 → 势力棋盘博弈 → 12–15万字上架前大蓄势与翻盘 → "
            f"第 {vol_no + 1} 卷（{place1}换图）：揭开「{gf_name}」深层来历，格局全面升维。"
        ),
        "volume": {
            "title": f"第 {vol_no} 卷 {place0[:10]}初露锋芒",
            "summary": f"{hero}在{place0}重压下借「{gf_name}」稳步夯实底蕴，与{ally}联手在多方势力夹缝中步步反制{antag}，于卷末决战赢得进入{place1}的入场券。",
            "climax_goal": f"上架与卷末大高潮：{hero}在关键公域节点拆穿并反杀{antag}的终极布局，完成境界/格局跃迁并揭开{place1}序幕。",
            "beats": [
                {"stage": "1. 黄金三章与内投起势（第1-10章·约3万字）", "goal": f"开篇直入{place0}紧迫变故，{hero}首次展现「{gf_name}」完成扎实破局，立住世界质感与首轮悬念。"},
                {"stage": "2. 势力交锋与体系进阶（3-10万字）", "goal": f"{antag}察觉威胁持续施压，{hero}联手{ally}切入更大资源棋盘，靠谋略与体系红利完成阶段升级。"},
                {"stage": "3. 上架前大蓄势（12-15万字·首订生死线）", "goal": f"多方势力围猎与旧案暗线同时汇流，{hero}看穿杀局暗中落子，把首订期待推至顶峰。"},
                {"stage": "4. 卷末大高潮与地图跃迁（收束换图）", "goal": f"正面翻盘击败{antag}回收本卷核心伏笔，顺势推开第 {vol_no + 1} 卷「{place1}」宏大新图。"},
            ],
        },
        "plot_threads": [
            {"title": f"「{gf_name}」的真正来历与法则上限", "text": f"首卷中段露出关键线索，指向{place1}更高层势力或上古遗留秘密。"},
            {"title": f"{antag}背后的核心派系利益链", "text": f"{antag}只是台前棋子，真正操盘势力在上架前蓄势阶段浮出水面。"},
            {"title": f"{place0}旧案与身份拼图", "text": f"{hero}与{ally}各自追查的线索在卷末交汇，撬动下一卷更大世界格局。"},
        ],
    }


def _build_conception_outline_messages(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    foundation: Mapping[str, Any],
    preset: Mapping[str, Any],
    custom_prompts: Mapping[str, Any] | None = None,
    refinement_note: str = "",
    volume_offset: int = 0,
    direction: Mapping[str, Any] | None = None,
    current_outline: Mapping[str, Any] | None = None,
    focus_part: str = "all",
) -> tuple[str, str]:
    plat_id = _resolve_platform_id(spec, seed_idea, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    channel_id = _resolve_channel_id(spec, seed_idea)
    gc = _resolve_genre_charter(str(spec.get("genre") or ""), channel_id)
    effective_preset = _resolve_effective_conception_preset(plat_id, plat, preset)
    cp_clean = _resolve_effective_custom_prompts(custom_prompts, effective_preset)
    sys_prompt = _compose_conception_system_prompt(cp_clean, effective_preset, plat, channel_id)
    bible_extra = str(cp_clean.get("bible_prompt") or "").strip()
    charter_section = _build_genre_charter_prompt_section(spec, plat_id, seed_idea, stage="outline")
    route_contract = _build_locked_route_contract_block(
        spec=spec, plat=plat, channel_id=channel_id, gc=gc, seed_idea=seed_idea,
        direction=direction, foundation=foundation, stage="outline",
    )
    vol_no = volume_offset + 1
    focus_map_outline = {
        "all": "",
        "master": "⚠️【局部重修：全书核心总纲】重点重写 master_synopsis、core_selling_point、volume_roadmap，其余保持原样。\n",
        "volume": "⚠️【局部重修：当前卷大纲与高潮】重点重写 volume.title/summary/climax_goal 对齐总纲，其余保持原样。\n",
        "beats": "⚠️【局部重修：本卷四幕节奏节拍】重点重写 volume.beats 对齐平台漏斗与卷主线，其余保持原样。\n",
        "plot_threads": "⚠️【局部重修：预埋长线伏笔】重点重写 plot_threads（3–5条长线伏笔），其余保持原样。\n",
    }
    focus_outline_hint = focus_map_outline.get(focus_part, "")
    cur_outline_block = ""
    if isinstance(current_outline, Mapping) and current_outline:
        cur_outline_block = (
            "\n⚠️【作者当前手改/确认的总纲与首卷基准稿（最高优先级）】顺着作者手改总纲/卷纲/节拍或伏笔更新，保留已改设定：\n"
            f"{_render_outline_brief(current_outline)}\n"
        )
    refine_block = f"\n作者本轮要求：{refinement_note}\n" if refinement_note else ""
    bible_block = f"\n【作者大纲附加指令】\n{bible_extra[:1200]}\n" if bible_extra else ""
    _sp_o = spec if isinstance(spec, Mapping) else {}
    _total_ch_o = max(3, min(5000, int(_sp_o.get("totalChapters") or _sp_o.get("total_chapters") or 300)))
    _total_vol_o = max(1, min(60, int(_sp_o.get("totalVolumes") or _sp_o.get("total_volumes") or max(1, round(_total_ch_o / 50)))))
    _is_final_vol_o = _total_vol_o > 1 and vol_no >= _total_vol_o
    beats_rule_txt = str(plat.get("outline_beats_rule") or "")
    beats_schema = str(plat.get("beats_schema") or PLATFORM_PROFILES["qidian"]["beats_schema"])
    volume_summary_schema = (
        '"本卷终局清算核心目标、全部遗留伏笔回收点、终极对手了结与完整闭环大结局落点"'
        if _is_final_vol_o
        else '"本卷主线目标、时间节点、核心对手与可量化筹码/阶段成果（仅本卷定位，留足后续升维空间）"'
    )
    climax_goal_schema = (
        '"全书终局大高潮（终极对手清算、底牌全开、主线伏笔全部回收的高燃闭环大结局）"'
        if _is_final_vol_o
        else '"卷末阶段大高潮（对手、底牌、经典名场面结果与推开下卷新世界的硬钩子）"'
    )
    negative_bans_schema = (
        '"终卷收尾节奏与战力闭环约束（严禁草草烂尾、遗漏主线伏笔或强行再开下一卷新地图）"'
        if _is_final_vol_o
        else '"本卷风格与战力边界约束（防写崩、防提前透支后续各卷）"'
    )
    if _is_final_vol_o:
        beats_rule_txt = (
            f"【全书收官第 {vol_no}/{_total_vol_o} 卷四阶段闭环节奏（⚠️ 本卷为全书最终收官卷！）】\n"
            "- 1. 终局合围：全书未结主线矛盾、遗留伏笔与宿敌残党同时收拢，锁定最终决战棋局。\n"
            "- 2. 暗线揭底：核心世界秘密、身世真相或终极代价逐一清算兑现，主角战力与筹码完成巅峰闭环。\n"
            "- 3. 终极总清算：主角底牌全开、盟友并肩，正面击溃全书终极对手并彻底了结核心执念。\n"
            "- 4. 圆满大结局：全部核心因果与主要人物归宿交待通透、余韵拉满（严禁草草烂尾或强开下一卷新地图）。"
        )
        beats_schema = (
            '      {"stage": "1. 终局合围与伏笔汇流", "goal": "所有未结主线矛盾与宿敌势力同时收紧，主角踏入全书最终决战棋局"},\n'
            '      {"stage": "2. 真相揭底与巅峰蓄势", "goal": "兑现前期埋下的核心世界观秘密与伏笔，主角完成战力/筹码终极闭环"},\n'
            '      {"stage": "3. 终极总清算与决战破局", "goal": "底牌全开正面击溃全书终极对手，彻底解决开篇立下的核心矛盾"},\n'
            '      {"stage": "4. 全书因果回收与闭环结局", "goal": "交待所有重要人物与新秩序归宿，完成高燃闭环大结局（严禁强开下卷新地图）"}'
        )
    elif vol_no > 1:
        beats_rule_txt = (
            f"【第 {vol_no}/{_total_vol_o} 卷中盘承上启下四阶段节奏（严禁退回第 1 卷黄金三章或提前完结全书）】\n"
            f"- 1. 新图切入与承接上卷钩子：直承第 {vol_no - 1} 卷末留下的跳板与危机，完成本卷新地图/新阵营立威首破局。\n"
            "- 2. 势力扎根与筹码升级：站稳新舞台根基，扩大关键盟友与资源网，推动核心金手指/底牌中阶蜕变。\n"
            "- 3. 中盘变局与阵营对抗：卷中大反转掀翻中层既得利益集团，收网关键支线并亮出幕后更高阶强敌。\n"
            f"- 4. 卷末大高潮与跨卷跳板：正面击溃本卷最强宿敌完成大额清算收割，并推开第 {vol_no + 1} 卷更高层级新舞台。"
        )
        beats_schema = (
            '      {"stage": "1. 新图切入与立威破局", "goal": "直承上卷末钩子切入新地图或新局势，立足立威并兑现首轮爽点与实利"},\n'
            '      {"stage": "2. 势力扎根与筹码升级", "goal": "搭建本卷核心利益关系网与盟友矩阵，完成关键底牌/能力阶段跃迁"},\n'
            '      {"stage": "3. 中盘变局与阵营对抗", "goal": "多条矛盾汇流触发中段大反转，击破中层压迫并拔出幕后真敌"},\n'
            f'      {{"stage": "4. 卷末大高潮与跨卷跳板", "goal": "正面决战清算本卷头号对手，彻底升格并顺势推开第 {vol_no + 1} 卷更高维舞台"}}'
        )
    plot_thread_desc = (
        "前期伏笔在终卷的回收方式、揭底节点与闭环落点"
        if _is_final_vol_o
        else "埋设方式、原著/世界线索与后续引爆卷"
    )
    dir_hint = ""
    if isinstance(direction, Mapping) and direction:
        d_g3 = direction.get("golden_three_chapters") if isinstance(direction.get("golden_three_chapters"), list) else []
        d_parts = [
            f"切入开局：{str(direction.get('location') or '')[:40]}" if direction.get("location") else "",
            f"黄金三章：{' / '.join(str(x)[:45] for x in d_g3[:3])}" if d_g3 else "",
            f"伏笔种子：{str(direction.get('foreshadowing') or '')[:90]}" if direction.get("foreshadowing") else "",
        ]
        d_joined = "｜".join(p for p in d_parts if p)
        if d_joined:
            dir_hint = f"方向开局线索：{d_joined}\n"
    style_hint_block = _resolve_conception_style_hint(spec, plat_id, channel_id, gc)
    macro_scale_block = _build_macro_scale_control_block(spec, plat, vol_no=vol_no, stage="outline")
    found_brief_str = _render_foundation_brief(foundation) if isinstance(foundation, Mapping) and foundation else ""
    canon_grounding_block = _build_webnovel_lingo_and_canon_grounding_block(
        spec, gc, seed_idea, direction, stage="outline", extra_text=found_brief_str,
    )
    synopsis_digest = (
        "总纲铁律：写实开局反差与第1章如何落地破局、本卷核心对手与可感知实利路径、换地图大期待感（禁止写成抽象剧集汇报）。"
        if plat.get("fast_dopamine")
        else "总纲铁律：交代核心立意、力量/势力层级、主要矛盾推演与换卷格局跃迁。"
    )
    user_prompt = (
        f"{focus_outline_hint}"
        f"沿已锁定核心地基与【{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']} × {plat['label']}】规格，产出撑起百万字连载的**全书宏观总纲 + 分卷升级路线图 + 第 {vol_no} 卷卷纲**（暂不展开逐章细纲）。\n\n"
        f"{route_contract}\n\n"
        f"{macro_scale_block}\n\n"
        + (f"{canon_grounding_block}\n\n" if canon_grounding_block else "")
        + f"{charter_section}\n\n"
        + (f"{style_hint_block}\n\n" if style_hint_block else "")
        + f"【平台第 {vol_no} 卷节奏与总纲准则：{plat['label']}】\n"
        f"{synopsis_digest}\n"
        f"{beats_rule_txt}\n"
        f"{_ANTI_SLOP_CONCRETENESS_LAW}\n"
        f"{bible_block}\n"
        f"书名：《{title or str(foundation.get('title') or '未命名长篇')}》｜规格：{_format_conception_spec_summary(spec)}\n"
        f"原始点子：{seed_idea}\n"
        f"{dir_hint}"
        f"已锁定核心地基：\n{found_brief_str}\n"
        f"{cur_outline_block}"
        f"{refine_block}\n"
        "只输出严格合法 JSON 对象（无 Markdown 代码块与解释）：\n"
        "{\n"
        f'  "master_synopsis": "280-500字【{plat["label"]} × {gc["label"]}】全书宏观总纲（覆盖第1卷起步→中盘跨界/换图升维→终卷收官的完整大盘）",\n'
        '  "core_selling_point": "一句话大白话说明追读抓手与差异化看点",\n'
        '  "volume_roadmap": "全书逐卷宏观路线图（换行分卷写清第1卷至终卷：【卷号、章节与字数盘子、具体世界/经典作品名与切入节点、战力天花板、核心收割筹码、下卷跳板】）",\n'
        '  "volume": {\n'
        f'    "title": "第 {vol_no} 卷 贴合{plat["label"]}与{gc["label"]}的有力卷名",\n'
        f'    "summary": {volume_summary_schema},\n'
        f'    "climax_goal": {climax_goal_schema},\n'
        '    "branch_lines": "本卷 2-3 条支线暗线与重要配角线（落实具体人与事）",\n'
        '    "volume_rules": "本卷写作指南与节奏配比（含金手指表现纪律与量化节奏）",\n'
        f'    "negative_style_bans": {negative_bans_schema},\n'
        '    "target_entity_snapshot": "卷末人物状态快照（境界/功力年数/核心筹码/秘籍资产/关系落点）",\n'
        '    "beats": [\n'
        f"{beats_schema}\n"
        "    ]\n"
        "  },\n"
        '  "plot_threads": [\n'
        f'    {{"title": "伏笔短标题", "text": "{plot_thread_desc}"}},\n'
        f'    {{"title": "伏笔短标题", "text": "{plot_thread_desc}"}},\n'
        f'    {{"title": "伏笔短标题", "text": "{plot_thread_desc}"}}\n'
        "  ]\n"
        "}"
    )
    return sys_prompt, user_prompt


def _normalize_outline(
    parsed: Mapping[str, Any] | None,
    *,
    title: str,
    spec: Mapping[str, Any],
    foundation: Mapping[str, Any],
    volume_offset: int = 0,
    seed_idea: str = "",
    current_outline: Mapping[str, Any] | None = None,
    focus_part: str = "all",
    refinement_note: str = "",
    allow_offline_fallback: bool = True,
) -> dict[str, Any] | None:
    fb = _build_offline_outline(
        title=title, spec=spec, foundation=foundation, volume_offset=volume_offset, seed_idea=seed_idea,
    )
    all_bans, non_zhushen, is_fast_plat, slop_bans = _collect_scrub_context(spec, seed_idea)
    _sc = lambda val: _scrub_direction_text(val, all_bans, non_zhushen, fast_dopamine=is_fast_plat, extra_slop_bans=slop_bans)
    fb_vol = _optional_mapping(fb.get("volume"))
    iron_fallback = str(_optional_mapping(foundation.get("worldview")).get("narrative_iron_rules") or "").strip()
    fb_branch = str(fb_vol.get("branch_lines") or "1. 关键配角同盟与利益磨合暗线；2. 主角核心底牌来历的阶段性线索回收。").strip()
    fb_vrules = str(fb_vol.get("volume_rules") or (f"严格执行本书叙事铁律：{iron_fallback[:220]}；每章至少落实一处具体动作推进与明确实利/信息落袋。" if iron_fallback else "每章落实具体场景冲突与实利推进，避免无事水字与旁白说教。")).strip()
    fb_nbans = str(fb_vol.get("negative_style_bans") or "严禁强行给反派降智、严禁提前透支下一卷核心大结局、严禁连续碎短句拍电报与AI套话。").strip()
    fb_snap = str(fb_vol.get("target_entity_snapshot") or "卷末主角站稳当前舞台核心筹码，实力/资源完成首轮跃迁，并带着未解悬念推开下一卷地图。").strip()
    base: dict[str, Any] = {
        "master_synopsis": fb["master_synopsis"],
        "core_selling_point": fb["core_selling_point"],
        "volume_roadmap": fb["volume_roadmap"],
        "volume": {
            "title": fb["volume"]["title"],
            "summary": fb["volume"]["summary"],
            "climax_goal": fb["volume"]["climax_goal"],
            "branch_lines": fb_branch,
            "volume_rules": fb_vrules,
            "negative_style_bans": fb_nbans,
            "target_entity_snapshot": fb_snap,
            "beats": [dict(b) for b in fb["volume"]["beats"]],
        },
        "plot_threads": [dict(t) for t in fb["plot_threads"]],
    }
    if isinstance(current_outline, Mapping) and current_outline:
        if str(current_outline.get("master_synopsis") or "").strip():
            base["master_synopsis"] = str(current_outline["master_synopsis"]).strip()[:2400]
        if str(current_outline.get("core_selling_point") or "").strip():
            base["core_selling_point"] = str(current_outline["core_selling_point"]).strip()[:600]
        if str(current_outline.get("volume_roadmap") or "").strip():
            base["volume_roadmap"] = str(current_outline["volume_roadmap"]).strip()[:2800]
        cv = current_outline.get("volume")
        if isinstance(cv, Mapping):
            if str(cv.get("title") or "").strip():
                base["volume"]["title"] = str(cv["title"]).strip()[:120]
            if str(cv.get("summary") or "").strip():
                base["volume"]["summary"] = str(cv["summary"]).strip()[:1500]
            if str(cv.get("climax_goal") or "").strip():
                base["volume"]["climax_goal"] = str(cv["climax_goal"]).strip()[:800]
            for vf, vmax in (("branch_lines", 1000), ("volume_rules", 1000), ("negative_style_bans", 800), ("target_entity_snapshot", 1000)):
                if str(cv.get(vf) or "").strip():
                    base["volume"][vf] = str(cv[vf]).strip()[:vmax]
            if isinstance(cv.get("beats"), list) and cv["beats"]:
                kept_b = [
                    {"stage": str(b.get("stage") or f"阶段 {i + 1}").strip()[:60], "goal": str(b.get("goal") or "").strip()[:360]}
                    for i, b in enumerate(cv["beats"][:6])
                    if isinstance(b, Mapping) and str(b.get("goal") or "").strip()
                ]
                if kept_b:
                    base["volume"]["beats"] = kept_b
        if isinstance(current_outline.get("plot_threads"), list) and current_outline["plot_threads"]:
            kept_t = [
                {"title": str(t.get("title") or f"长线伏笔 {i + 1}").strip()[:60], "text": str(t.get("text") or "").strip()[:400]}
                for i, t in enumerate(current_outline["plot_threads"][:6])
                if isinstance(t, Mapping) and str(t.get("text") or "").strip()
            ]
            if kept_t:
                base["plot_threads"] = kept_t

    if not isinstance(parsed, Mapping):
        if not allow_offline_fallback:
            return None
        if refinement_note:
            clean_note = _sc(refinement_note)[:160]
            if clean_note:
                if focus_part in {"all", "master"}:
                    base["master_synopsis"] = f"{base['master_synopsis']}（已按微调意见优化：{clean_note}）"[:2000]
                elif focus_part == "volume":
                    base["volume"]["summary"] = f"{base['volume']['summary']}（已按微调意见优化：{clean_note}）"[:1500]
                elif focus_part == "beats" and base["volume"]["beats"]:
                    base["volume"]["beats"][0]["goal"] = f"{base['volume']['beats'][0]['goal']}（微调重点：{clean_note}）"[:360]
                elif focus_part == "plot_threads" and base["plot_threads"]:
                    base["plot_threads"][0]["text"] = f"{base['plot_threads'][0]['text']}（微调重点：{clean_note}）"[:400]
        return base

    src_parsed: Mapping[str, Any] = parsed
    for wrap_key in ("outline", "data", "result"):
        cand = src_parsed.get(wrap_key)
        if isinstance(cand, Mapping) and any(
            k in cand for k in ("master_synopsis", "core_selling_point", "volume_roadmap", "volume", "plot_threads", "beats")
        ):
            src_parsed = cand
            break

    out: dict[str, Any] = {
        "master_synopsis": base["master_synopsis"],
        "core_selling_point": base["core_selling_point"],
        "volume_roadmap": base["volume_roadmap"],
        "volume": {
            "title": base["volume"]["title"],
            "summary": base["volume"]["summary"],
            "climax_goal": base["volume"]["climax_goal"],
            "branch_lines": base["volume"]["branch_lines"],
            "volume_rules": base["volume"]["volume_rules"],
            "negative_style_bans": base["volume"]["negative_style_bans"],
            "target_entity_snapshot": base["volume"]["target_entity_snapshot"],
            "beats": [dict(b) for b in base["volume"]["beats"]],
        },
        "plot_threads": [dict(t) for t in base["plot_threads"]],
    }
    vol_raw = _optional_mapping(src_parsed.get("volume"))
    matched_ai_fields = 0

    if focus_part in {"all", "master"}:
        ms = _sc(str(src_parsed.get("master_synopsis") or "").strip())[:2400]
        csp = _sc(str(src_parsed.get("core_selling_point") or "").strip())[:600]
        vr = _sc(str(src_parsed.get("volume_roadmap") or "").strip())[:2800]
        if ms:
            out["master_synopsis"] = ms
            matched_ai_fields += 1
        if csp:
            out["core_selling_point"] = csp
            matched_ai_fields += 1
        if vr:
            out["volume_roadmap"] = vr
            matched_ai_fields += 1
    if focus_part in {"all", "volume"}:
        vt = _sc(str(vol_raw.get("title") or "").strip())[:120]
        vs = _sc(str(vol_raw.get("summary") or "").strip())[:1500]
        vc = _sc(str(vol_raw.get("climax_goal") or "").strip())[:800]
        if vt:
            out["volume"]["title"] = vt
            matched_ai_fields += 1
        if vs:
            out["volume"]["summary"] = vs
            matched_ai_fields += 1
        if vc:
            out["volume"]["climax_goal"] = vc
            matched_ai_fields += 1
        def _flatten_outline_field_value(raw_v: Any, field_k: str) -> str:
            if isinstance(raw_v, str):
                return raw_v.strip()
            if isinstance(raw_v, list):
                lines_f: list[str] = []
                for idx_f, item_f in enumerate(raw_v[:10], start=1):
                    if isinstance(item_f, Mapping):
                        nm = str(item_f.get("name") or item_f.get("title") or "").strip()
                        ov = str(item_f.get("overview") or item_f.get("summary") or item_f.get("detail") or item_f.get("description") or "").strip()
                        if nm and ov:
                            lines_f.append(f"{nm}：{ov}")
                        elif nm or ov:
                            lines_f.append(nm or ov)
                    elif str(item_f or "").strip():
                        s_item = str(item_f).strip()
                        lines_f.append(f"{idx_f}. {s_item}" if field_k == "volume_rules" and not re.match(r"^\d+[\.、]", s_item) else s_item)
                return "\n".join(lines_f)
            if isinstance(raw_v, Mapping):
                return "\n".join(f"{k}：{v}" for k, v in list(raw_v.items())[:8] if str(v or "").strip())
            return str(raw_v or "").strip()

        for vf, vmax in (("branch_lines", 1000), ("volume_rules", 1000), ("negative_style_bans", 800), ("target_entity_snapshot", 1000)):
            val_vf = _sc(_flatten_outline_field_value(vol_raw.get(vf), vf))[:vmax]
            if val_vf:
                out["volume"][vf] = val_vf
                matched_ai_fields += 1
    if focus_part in {"all", "beats"}:
        raw_beats = vol_raw.get("beats")
        if not isinstance(raw_beats, list):
            raw_beats = _optional_list(src_parsed.get("beats"))
        beats: list[dict[str, str]] = []
        for idx, b in enumerate(raw_beats[:6]):
            if not isinstance(b, Mapping):
                continue
            stg = _sc(str(b.get("stage") or f"阶段 {idx + 1}").strip())[:60]
            gl = _sc(str(b.get("goal") or "").strip())[:360]
            if gl:
                beats.append({"stage": stg or f"阶段 {idx + 1}", "goal": gl})
        if beats:
            out["volume"]["beats"] = beats
            matched_ai_fields += 1
    if focus_part in {"all", "plot_threads"}:
        raw_threads = _optional_list(src_parsed.get("plot_threads"))
        threads: list[dict[str, str]] = []
        for idx, t in enumerate(raw_threads[:6]):
            if not isinstance(t, Mapping):
                continue
            tt = _sc(str(t.get("title") or f"长线伏笔 {idx + 1}").strip())[:60]
            tx = _sc(str(t.get("text") or "").strip())[:400]
            if tx:
                threads.append({"title": tt or f"长线伏笔 {idx + 1}", "text": tx})
        if threads:
            out["plot_threads"] = threads
            matched_ai_fields += 1
    if not allow_offline_fallback and matched_ai_fields == 0:
        return None
    return out


def _build_offline_chapters(
    *,
    start_ordinal: int,
    count: int,
    pov_label: str,
    hero_name: str,
    antag_name: str,
    gf_name: str,
    volume_title: str,
    recent_hook: str = "",
    platform_id: str = "qidian",
    spec: Mapping[str, Any] | None = None,
    seed_idea: str = "",
    outline: Mapping[str, Any] | None = None,
) -> list[dict[str, Any]]:
    sp = spec if isinstance(spec, Mapping) else {}
    plat = _platform_profile(platform_id)
    is_fast = bool(plat["fast_dopamine"])
    channel_id = _resolve_channel_id(sp, seed_idea)
    gc = _resolve_genre_charter(str(sp.get("genre") or "").strip(), channel_id)
    pool = gc["offline_pool"]
    locks = _extract_author_locks(sp)
    tropes = locks["tropes"]
    place0 = pool["places"][0]
    place1 = pool["places"][1] if len(pool["places"]) > 1 else f"{volume_title}深处"
    is_free_zhutian = _is_non_zhushen_zhutian(gc["id"], tropes, f"{gf_name} {locks['golden_finger']}", seed_idea)
    payload = _resolve_genre_dopamine_payload(gc, tropes, f"{gf_name} {locks['golden_finger']}", seed_idea)
    modes = payload.get("chapter_modes") or ["破局", "沉淀", "设局", "收网", "新门"]

    if is_fast and is_free_zhutian:
        templates = [
            (
                f"初临{place0[:6]}，反手截胡首份大机缘！",
                f"前300字直切{place0}险局，{hero_name}识破{antag_name}暗手，果断凭「{gf_name}」提前截走本该落入他人之手的核心机缘，零憋屈立稳开局！",
                f"刚收好机缘，{antag_name}的探子已封锁前街，而{hero_name}体内的「{gf_name}」却突然浮现出下一道百年罕见的隐藏异动！",
                f"{modes[0]}：前300字跨界切口 + 首份机缘落袋",
                ("跨界入世与险局切口", f"前300字直入{place0}现场，点明紧迫变故与{antag_name}压迫。"),
                ("凭挂截胡与硬卡点", f"{hero_name}启用「{gf_name}」抢先截胡核心机缘，尾段引出新异动。"),
            ),
            (
                f"你们急着拼命，我靠{gf_name[:8]}静坐白嫖绝学",
                f"承接上章危机，{hero_name}不与{antag_name}硬拼消耗，借「{gf_name}」无视岁月流逝的底蕴优势暗中消化绝学，实力悄然反超一代同辈！",
                f"正当{antag_name}以为稳操胜券找上门来，{hero_name}抬手露出的招式竟是失传三十年的镇派秘传！",
                f"{modes[1]}：零消耗沉淀变强 + 实力反超预期违背",
                ("暗中沉淀消化底蕴", f"{hero_name}避开正面死磕，凭「{gf_name}」稳步将截胡资源化为实打实修为。"),
                ("底牌初露震慑对手", f"{antag_name}上门试探反撞铁板，尾段留足下一章翻盘期待。"),
            ),
            (
                "十年后旧敌垂老，我的好戏才刚刚开场",
                f"时间差彻底拉爆！{hero_name}借跨界先知设局引{antag_name}阵营内斗，自己坐收渔利拿稳{place0}核心筹码，彻底坐稳首轮胜局！",
                f"战果刚清算完毕，一封来自{place1}的神秘邀约与新的时空裂隙波动同时落在{hero_name}眼前！",
                f"{modes[2]}：时间差设局收利 + 加书架硬钩子",
                ("信息差落子借势", f"{hero_name}精准踩中{antag_name}弱点设局，轻松撬动更大利益。"),
                ("实利落袋与新界钩子", f"稳稳吃下首阶段全部战果，章末抛出{place1}跨界新悬念。"),
            ),
            (
                "熬走一代掌权人，这满库遗产我笑纳了",
                f"紧承上章新线索，{hero_name}顺势接管旧势力留下的隐藏秘藏与人脉，用「{gf_name}」解锁二阶玩法，底蕴直接跨入新层次！",
                "秘藏最深处竟然刻着另一个熟悉影视/诸天世界的坐标与残缺禁术！",
                f"{modes[3]}：熬走宿敌收割遗产 + 金手指进阶",
                ("接收旧局隐藏遗产", f"{hero_name}以不变应万变收割旧时代沉淀下来的宝藏与绝学。"),
                ("新世界坐标显露", f"「{gf_name}」与秘藏共鸣，指向更宏大的跨界新副本。"),
            ),
            (
                f"旧界大幕落定，下一站{place1[:8]}！",
                f"{antag_name}孤注一掷联合外援反扑，反被底蕴深不可测的{hero_name}降维化解，彻底改写首界名场面后从容迈向新世界！",
                f"踏过时空界门的一瞬，{place1}最轰动的大事件恰好在{hero_name}面前拉开帷幕！",
                f"{modes[4]}：首界收网大爽点 + 换地图强钩子",
                ("降维化解终极反扑", f"{hero_name}亮出完整底蕴轻松镇压{antag_name}，改写核心名场面。"),
                ("推开新界大门", f"满载战果跨入{place1}，无缝开启下一阶段高能剧情。"),
            ),
        ]
    elif is_fast:
        templates = [
            (
                f"开局堵死退路？我反手启动{gf_name[:8]}！",
                f"前300字直切{place0}紧迫死局，面对{antag_name}步步紧逼，{hero_name}当场激活「{gf_name}」撕开缺口，零憋屈开启首轮反制！",
                f"{hero_name}亮出「{gf_name}」第一手实效，原本稳操胜券的{antag_name}脸色瞬间大变！",
                f"{modes[0]}：前300字冲突切口 + 专属金手指亮牌",
                ("开局死局与切口", f"前300字在{place0}直接抛出{antag_name}的紧迫压迫。"),
                ("激活金手指首破局", f"{hero_name}启动「{gf_name}」扭转局面，尾段卡在强反转瞬间。"),
            ),
            (
                "反击不隔夜！首笔硬核战果直接落袋",
                f"承接上章惊变，{hero_name}趁势借「{gf_name}」打出{gc['label']}原生反常识破局，干脆利落压制{antag_name}，实打实战果立刻到手！",
                f"刚收下战果，{antag_name}背后的更高层级势力突然发来最后通牒！",
                f"{modes[1]}：实利落袋 + 局势骤然升级",
                ("乘胜破局拿战果", f"{hero_name}绝不手软，把首轮优势直接兑现成实力与资源。"),
                ("强敌靠山露头", "更大威胁紧跟着浮出水面，把追读悬念拉满。"),
            ),
            (
                "想用规矩压我？正好借你的局收割一波",
                f"{hero_name}摸清「{gf_name}」进阶窍门，反过来利用信息差给{antag_name}设套，兵不血刃夺走{place0}关键话语权！",
                f"就在稳拿胜局之时，「{gf_name}」突然触发通往{place1}的隐藏高阶提示！",
                f"{modes[2]}：信息差设局反制 + 加书架硬钩子",
                ("暗中设局借势", f"{hero_name}靠脑子与外挂规则叠加，让对手自己撞进圈套。"),
                ("收网与高阶异动", "轻松收割阶段大胜，抛出下一阶段更炸裂的期待。"),
            ),
            (
                "底蕴暴涨！这波结算直接改写规则",
                f"紧承上章提示，{hero_name}深入{place1}核心局完成高价值搜刮与实力跃迁，让原本轻视的各方势力彻底坐不住！",
                f"一名真正掌控大局的重量级人物，竟然亲自点名要见{hero_name}！",
                f"{modes[3]}：搜刮结算变强 + 格局升格",
                ("新场景搜刮跃迁", f"{hero_name}在{place1}高效收割资源，战力或筹码实现阶跃。"),
                ("大人物入局钩子", "更高层圈子主动递出信号，冲突与收益同步翻倍。"),
            ),
            (
                "正主终于下场？全套底牌一起掀桌！",
                f"{antag_name}联合外援设下终极围堵，反被早已攒足底蕴的{hero_name}正面破局掀桌，彻底坐稳{place0}头把交椅！",
                f"风波刚歇，通往更大世界版图的大门在{hero_name}面前轰然洞开！",
                f"{modes[4]}：阶段高潮收网 + 换图硬钩子",
                ("围堵交锋正面掀桌", f"{hero_name}正面迎击强敌联手，凭全套底牌打出酣畅大胜。"),
                ("新地图序幕拉开", "战果全面落袋并无缝切入下一卷更大舞台。"),
            ),
        ]
    elif platform_id == "jinjiang":
        templates = [
            (
                f"{place0[:6]}初遇与错位",
                f"开篇在{place0}直入危机，清醒冷静的{hero_name}凭「{gf_name}」反制{antag_name}试探，与立场错位的关键人物撞出高张力初遇。",
                f"看似解围的一句低语背后，对方指尖却悄然扣住了{hero_name}最不想示人的秘密物证。",
                "双线初遇：清醒破局 + 立场错位名场面",
                ("危局交锋立人设", f"在{place0}通过具体交手与机锋对话立住{hero_name}清醒独立的性格。"),
                ("错位试探留余韵", "两人在利益与防备间短暂交手，章末落于微妙情绪钩子。"),
            ),
            (
                "借势入局与潜台词",
                f"承接上章试探，{hero_name}主动亮出筹码反客为主，在推进事业/破局线的同时，与对手/盟友在克制对话中展开极限推拉。",
                f"约定看似公事公办，门阖上前那人却反常地替{hero_name}挡下了暗处递来的冷箭。",
                "事业与情感双线咬合：潜台词拉扯 + 暗中偏爱",
                ("筹码博弈推事业", f"{hero_name}借「{gf_name}」稳步拆解{antag_name}布局，掌握主动权。"),
                ("克制护短生心动", "微动作与反差细节拉升关系张力，留下未说出口的悬念。"),
            ),
            (
                "旧秘微露与反将一军",
                f"{antag_name}借公开场合发难企图毁掉{hero_name}声誉，反被{hero_name}精准拿出铁证反将一军，却也意外暴露了隐藏马甲的一角！",
                f"人群散去后，那人堵住回廊轻声唤出了{hero_name}尘封多年的真正名讳。",
                "高光反杀 + 掉马前兆强钩子",
                ("公开场合反杀立威", f"{hero_name}冷静优雅反制{antag_name}，赢得事业关键高光。"),
                ("掉马危机悬念", "核心秘密被关键人物察觉，情感与剧情张力同时飙升。"),
            ),
            (
                "暗线合流与偏爱破防",
                f"围绕隐藏身份与{place1}旧案的线索交汇，两人在危机中被迫并肩破局，克制许久的真情与护短第一次撕开裂缝。",
                "刚稳住局面，一纸直指两人最深旧怨的密信却送到了案前。",
                "并肩破局 + 情感破防名场面",
                ("危机同盟破暗局", "双方放下部分戒心联手反击，配合默契推进主线。"),
                ("旧怨密信新风暴", "更深层的身世或立场矛盾浮现，直指入V大高潮。"),
            ),
            (
                "风波初定与新棋局",
                f"{hero_name}借势拿下首阶段事业大胜彻底击退{antag_name}，两人在坦诚交锋后确立默契，并肩迎向{place1}更大风浪。",
                "灯火明灭间，真正的幕后执局人已经把目光投向了他们。",
                "事业感情双高光 + 下阶段强钩子",
                ("首阶段漂亮翻盘", f"{hero_name}稳拿核心成果，人格独立与能力全面凸显。"),
                ("携手迎向大棋盘", f"关系升温的同时引出{place1}更宏大的新挑战。"),
            ),
        ]
    else:
        templates = [
            (
                "危局初现",
                f"开篇在{place0}直入核心危机，{hero_name}在{antag_name}施压下首次动用「{gf_name}」稳住局面，立住世界观质感。",
                f"刚过第一关，{place0}外围却传来远超预料的势力异动。",
                f"{modes[0]}：核心矛盾切入 + 底牌边界初现",
                ("危机逼近与试探", f"把{hero_name}推到必须抉择的压力点，扎实铺开{place0}局势细节。"),
                ("借挂稳局与异动", f"{hero_name}以「{gf_name}」完成首轮破局，尾段埋下势力悬念。"),
            ),
            (
                "信息差反制",
                f"{antag_name}继续施压试探，{hero_name}看穿局势漏洞巧妙反将一军，拿回主动权并顺手夯实自身底蕴。",
                f"逼退对手后，{hero_name}发现一件指向{place1}幕后真相的关键物证。",
                f"{modes[1]}：智斗反制 + 暗线物证",
                ("对手加压与看破", f"展现智商在线的对手试探，突出{hero_name}冷静洞察。"),
                ("反制落子获物证", "巧妙夺回先手并挖出指向更大棋盘的伏笔。"),
            ),
            (
                "首轮定局",
                f"危机升级，{hero_name}统筹筹码化解{antag_name}的杀招，在{place0}彻底站稳脚跟并完成阶段实力进阶。",
                f"局势刚定，更高层势力围绕「{gf_name}」的动向提前浮出水面。",
                f"{modes[2]}：首轮扎实闭环 + 卷线大钩子",
                ("化解杀招立根基", "正面与智斗结合，扎实兑现前三章铺设的期待。"),
                ("高层棋盘显露", "自然把视角拉高到更广阔的阵营博弈。"),
            ),
            (
                "暗线合流",
                f"承接上一章悬念，{hero_name}顺藤摸瓜进入{place1}边缘，拼合旧案与体系规则的关键拼图。",
                "正要撤离时，意想不到的重量级人物挡在了必经之路上。",
                f"{modes[3]}：伏笔拼合 + 阵营碰撞",
                ("追查线索入新图", "自然拓展地图与世界观层次，兼顾剧情推进。"),
                ("强敌现身拦截", "精准卡在更高层级冲突爆发的瞬间。"),
            ),
            (
                "借势破局",
                f"{antag_name}升级封锁，{hero_name}精准落子抢占关键筹码，扭转整局走势并赢下阶段主动权。",
                f"筹码刚到手，牵动整个{place1}的大变局提前降临。",
                f"{modes[4]}：高能博弈 + 强断章钩子",
                ("破除封锁抢筹码", f"用前文铺垫的伏笔与「{gf_name}」规则打出漂亮翻盘。"),
                ("大变局降临", "收束本批章节同时拉满后续追读欲。"),
            ),
        ]

    chapters: list[dict[str, Any]] = []
    for i in range(count):
        num = start_ordinal + i
        tpl_title, tpl_goal, tpl_hook, tpl_beat, sc1, sc2 = templates[(num - 1) % len(templates)]
        if i == 0 and recent_hook:
            tpl_goal = f"紧承上章尾段悬念（{recent_hook[:60]}），" + tpl_goal
        chapters.append({
            "id": f"ch_v33_{num}_{uuid.uuid4().hex[:6]}",
            "title": f"第 {num} 章 {tpl_title}",
            "goal": tpl_goal,
            "pov": f"{hero_name}（{pov_label}）",
            "hook": tpl_hook,
            "conflict_beat": tpl_beat,
            "featured_characters": [c for c in (hero_name, antag_name) if c],
            "scenes": [
                {
                    "id": f"sc_v33_{num}_1_{uuid.uuid4().hex[:5]}",
                    "title": sc1[0],
                    "goal": sc1[1],
                    "location": place0,
                    "pov": f"{hero_name}（{pov_label}）",
                },
                {
                    "id": f"sc_v33_{num}_2_{uuid.uuid4().hex[:5]}",
                    "title": sc2[0],
                    "goal": sc2[1],
                    "location": place1 if i >= 3 else place0,
                    "pov": f"{hero_name}（{pov_label}）",
                },
            ],
        })
    return chapters


def _build_conception_chapters_messages(
    *,
    mode: str,
    title: str,
    spec: Mapping[str, Any],
    count: int,
    start_ordinal: int,
    volume_title: str,
    context_summary: str,
    preset: Mapping[str, Any],
    custom_prompts: Mapping[str, Any] | None = None,
    refinement_note: str = "",
    foundation: Mapping[str, Any] | None = None,
    outline: Mapping[str, Any] | None = None,
    direction: Mapping[str, Any] | None = None,
    seed_idea: str = "",
    vol_no: int = 1,
) -> tuple[str, str]:
    hint_seed = seed_idea or str(spec.get("hint") or "")
    plat_id = _resolve_platform_id(spec, hint_seed, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    channel_id = _resolve_channel_id(spec, hint_seed)
    gc = _resolve_genre_charter(str(spec.get("genre") or ""), channel_id)
    effective_preset = _resolve_effective_conception_preset(plat_id, plat, preset)
    cp_clean = _resolve_effective_custom_prompts(custom_prompts, effective_preset)
    sys_prompt = _compose_conception_system_prompt(cp_clean, effective_preset, plat, channel_id)
    bible_extra = str(cp_clean.get("bible_prompt") or "").strip()
    charter_section = _build_genre_charter_prompt_section(spec, plat_id, hint_seed, stage="chapters")
    route_contract = _build_locked_route_contract_block(
        spec=spec, plat=plat, channel_id=channel_id, gc=gc, seed_idea=hint_seed,
        direction=direction, foundation=foundation, outline=outline,
        stage="chapters", start_ordinal=start_ordinal, count=count,
    )
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    end_ordinal = start_ordinal + count - 1
    mode_hint = (
        f"【{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']} × {plat['label']}黄金开局第 {start_ordinal}–{end_ordinal} 章章纲】：对齐平台节奏与本卷节拍表，打磨每章冲突与跨章钩子。"
        if mode == "opening"
        else f"【{CHANNEL_GUARDRAILS[channel_id]['short_label']} · {gc['label']} × {plat['label']}连载滚动第 {start_ordinal}–{end_ordinal} 章章纲】：紧承前章末尾悬念、已确认设定与未收伏笔无缝推进。"
    )
    refine_block = f"\n作者本轮要求：{refinement_note}\n" if refinement_note else ""
    bible_block = f"\n【作者章纲附加指令】\n{bible_extra[:1200]}\n" if bible_extra else ""
    ch_title_hint = str(plat.get("chapter_title_hint") or "第 {n} 章 简短抓人章名").format(n=start_ordinal)
    style_hint_block = _resolve_conception_style_hint(spec, plat_id, channel_id, gc)
    eff_vol_no = max(1, int(vol_no or 1))
    if eff_vol_no <= 1 and volume_title:
        _vt_s = str(volume_title)
        _vm = re.search(r"第\s*(\d+)\s*卷", _vt_s)
        if _vm:
            eff_vol_no = max(1, int(_vm.group(1)))
        else:
            _cm = re.search(r"第\s*([零〇一二两三四五六七八九十]+)\s*卷", _vt_s)
            if _cm:
                _cn_digits = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
                _tok = _cm.group(1)
                _val, _cur = 0, 0
                for _ch_c in _tok:
                    if _ch_c == "十":
                        _val += (_cur if _cur > 0 else 1) * 10
                        _cur = 0
                    else:
                        _cur = _cn_digits.get(_ch_c, _cur)
                eff_vol_no = max(1, _val + _cur)
    macro_scale_block = _build_macro_scale_control_block(spec, plat, vol_no=eff_vol_no, stage="chapters")
    found_ctx_ch = _render_foundation_brief(foundation) if isinstance(foundation, Mapping) and foundation else ""
    canon_grounding_block = _build_webnovel_lingo_and_canon_grounding_block(
        spec, gc, hint_seed, direction, stage="chapters", extra_text=found_ctx_ch,
    )
    is_opening_first3 = (mode == "opening" and int(start_ordinal or 1) <= 3)
    chapters_rule_block = (
        str(plat["chapters_rule"]).strip()
        if is_opening_first3
        else "卷中推进铁律：每章紧承前文钩子与本卷节拍，落实具体动作冲突与实利结算，在【冲突交锋 / 沉淀结算 / 信息差设局 / 收网反转】间轮换，严禁机械套娃与水字数。"
    )
    user_prompt = (
        f"{mode_hint}\n\n"
        f"{route_contract}\n\n"
        f"{macro_scale_block}\n\n"
        + (f"{canon_grounding_block}\n\n" if canon_grounding_block else "")
        + f"{charter_section}\n\n"
        + (f"{style_hint_block}\n\n" if style_hint_block else "")
        + f"【平台章纲铁律：{plat['label']}】\n"
        f"{chapters_rule_block}\n"
        f"{_ANTI_SLOP_CONCRETENESS_LAW}\n"
        f"{bible_block}\n"
        f"作品：《{title}》｜规格：{_format_conception_spec_summary(spec)}｜所属卷：{volume_title}｜视角：{pov_label}\n"
        f"输出第 {start_ordinal}–{end_ordinal} 章（共 {count} 章）章纲及每章 2–3 个分场，在冲突交锋、沉淀结算、设局与反转间自然轮换。\n\n"
        f"已锁定上下文：\n{context_summary[:8500]}\n"
        f"{refine_block}\n"
        "只输出严格合法 JSON 对象（无 Markdown 代码块与解释）：\n"
        "{\n"
        '  "chapters": [\n'
        "    {\n"
        f'      "title": "{ch_title_hint}",\n'
        '      "goal": "本章核心事件、人物博弈与实质进展（紧承上章钩子）",\n'
        f'      "pov": "视角人物（{pov_label}）",\n'
        '      "conflict_beat": "节奏定位（破局/沉淀/设局/关系/反转）与看点",\n'
        '      "hook": "章末断章钩子或余韵悬念",\n'
        '      "featured_characters": ["出场核心人物1", "出场核心人物2"],\n'
        '      "scenes": [\n'
        '        {"title": "场景1短名", "goal": "开场承接与局势切入", "location": "具体地点", "pov": "视角"},\n'
        '        {"title": "场景2短名", "goal": "核心博弈推进与章末钩子落点", "location": "具体地点", "pov": "视角"}\n'
        "      ]\n"
        "    }\n"
        "  ]\n"
        "}"
    )
    return sys_prompt, user_prompt


def _normalize_conception_chapters(
    parsed: Mapping[str, Any] | None,
    *,
    fallback: list[dict[str, Any]],
    pov_label: str,
    start_ordinal: int,
    spec: Mapping[str, Any] | None = None,
    seed_idea: str = "",
    platform_id: str | None = None,
    allow_offline_fallback: bool = True,
) -> list[dict[str, Any]]:
    raw_list: list[Any] = []
    if isinstance(parsed, Mapping):
        for k in ("chapters", "chapter_list", "items"):
            cand = parsed.get(k)
            if isinstance(cand, list) and cand:
                raw_list = cand
                break
        if not raw_list:
            for wrap_k in ("outline", "data", "result", "volume"):
                sub = parsed.get(wrap_k)
                if isinstance(sub, Mapping) and isinstance(sub.get("chapters"), list) and sub["chapters"]:
                    raw_list = sub["chapters"]
                    break
    valid_raw = [
        rc for rc in raw_list
        if isinstance(rc, Mapping) and (str(rc.get("title") or "").strip() or str(rc.get("goal") or "").strip())
    ]
    if not valid_raw:
        return fallback if allow_offline_fallback else []
    raw_list = valid_raw
    all_bans, non_zhushen, is_fast_plat, slop_bans = _collect_scrub_context(spec, seed_idea, platform_id)
    _sc = lambda val: _scrub_direction_text(val, all_bans, non_zhushen, fast_dopamine=is_fast_plat, extra_slop_bans=slop_bans)
    out: list[dict[str, Any]] = []
    for idx, fb in enumerate(fallback):
        rc = _mapping_at(raw_list, idx)
        ch_pov = str(rc.get("pov") or fb["pov"] or pov_label).strip()[:120] or pov_label
        raw_scenes = _optional_list(rc.get("scenes"))
        scenes: list[dict[str, str]] = []
        for s_idx in range(max(2, min(4, len(raw_scenes) or 2))):
            rs = _mapping_at(raw_scenes, s_idx)
            fb_s = fb["scenes"][min(s_idx, len(fb["scenes"]) - 1)]
            scenes.append({
                "id": f"sc_v33_{start_ordinal + idx}_{s_idx + 1}_{uuid.uuid4().hex[:5]}",
                "title": _sc(str(rs.get("title") or fb_s["title"]).strip())[:120] or fb_s["title"],
                "goal": _sc(str(rs.get("goal") or fb_s["goal"]).strip())[:1500] or fb_s["goal"],
                "location": _sc(str(rs.get("location") or fb_s["location"]).strip())[:120] or fb_s["location"],
                "pov": str(rs.get("pov") or ch_pov).strip()[:120] or ch_pov,
            })
        raw_chars = rc.get("featured_characters")
        feat_chars = (
            [str(x).strip()[:24] for x in raw_chars if str(x).strip()][:5]
            if isinstance(raw_chars, list) else fb["featured_characters"]
        )
        raw_ch_title = _sc(str(rc.get("title") or fb["title"]).strip())[:160] or fb["title"]
        raw_ch_title = re.sub(r"^第\s*(\d+)\s*章\s*", r"第 \1 章 ", raw_ch_title).strip()
        out.append({
            "id": f"ch_v33_{start_ordinal + idx}_{uuid.uuid4().hex[:6]}",
            "title": raw_ch_title,
            "goal": _sc(str(rc.get("goal") or fb["goal"]).strip())[:2400] or fb["goal"],
            "pov": ch_pov,
            "hook": _sc(str(rc.get("hook") or fb["hook"]).strip())[:1200] or fb["hook"],
            "conflict_beat": _sc(str(rc.get("conflict_beat") or fb["conflict_beat"]).strip())[:300] or fb["conflict_beat"],
            "featured_characters": feat_chars,
            "scenes": scenes,
        })
    return out


_VALID_REFINE_TARGET_KINDS = frozenset({"text", "character", "beat", "thread", "scene", "chapter", "direction"})


def _build_conception_refine_field_messages(
    *,
    stage: str,
    target_kind: str,
    field_key: str,
    field_label: str,
    current_value: str,
    current_object: Mapping[str, Any] | None,
    instruction: str,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    preset: Mapping[str, Any],
    custom_prompts: Mapping[str, Any] | None = None,
    direction: Mapping[str, Any] | None = None,
    foundation: Mapping[str, Any] | None = None,
    outline: Mapping[str, Any] | None = None,
    chapters: Sequence[Any] | None = None,
    vol_no: int = 1,
) -> tuple[str, str]:
    hint_seed = seed_idea or str(spec.get("hint") or "")
    plat_id = _resolve_platform_id(spec, hint_seed, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    channel_id = _resolve_channel_id(spec, hint_seed)
    ch_rule = CHANNEL_GUARDRAILS["female" if channel_id == "female" else "male"]
    gc = _resolve_genre_charter(str(spec.get("genre") or ""), channel_id)
    locks = _extract_author_locks(spec)
    all_bans, non_zhushen, is_fast_plat, slop_bans = _collect_scrub_context(spec, hint_seed, plat_id)
    ban_preview = "、".join(list(dict.fromkeys([*all_bans[:10], *slop_bans[:8]])))
    cp_clean = _resolve_effective_custom_prompts(custom_prompts, preset)
    custom_sys_note = str(cp_clean.get("system_prompt") or "").strip()[:600]
    if stage == "prompt":
        sys_prompt = (
            "你是资深提示词工程架构师，负责按作者要求精修小说创作系统的指令模板。\n"
            "【微调铁律】\n"
            "1. 保留清晰的结构、变量占位符（如有）与可执行约束，删除冗余废话与自相矛盾条款；\n"
            "2. 严格落实作者本轮意见，不擅自改成无关的剧情正文；\n"
            "3. 只输出严格合法 JSON，不要解释、不要 Markdown 代码块。"
        )
    else:
        has_canon_world = any(k in f"{gc['label']} {hint_seed}" for k in ("武侠", "诸天", "同人", "影视", "笑傲", "金庸", "射雕", "天龙", "倚天", "三国"))
        canon_line = (
            "2. 严守原著考据与设定洁癖：点名武侠/影视原著世界时须用真实原著门派地名人物；严禁私自改主角名、改视角或越界抢跑下一章剧情。"
            if has_canon_world
            else "2. 严守全书锁定红线：严禁私自改动已锁定主角名、叙事视角、金手指核心规则或提前抢跑下一章剧情。"
        )
        sys_lines = [
            f"你是【{plat['label']} × {ch_rule['label']} · {gc['label']}】顶尖网文主笔编辑，负责按作者要求对指定条目做精准高水平改写。",
            "【微调铁律】",
            "1. 彻底落实作者本轮修改意见：必须根据意见实质性重写到位，写出画面感、张力与逻辑自洽，严禁敷衍照抄原文、严禁只在末尾加括号备注！",
            canon_line,
            f"3. 严禁串频与套话黑话（禁词：{ban_preview}）；{'禁折寿吐血虐主，语言大白话顺口。' if is_fast_plat else '保持题材质感与自洽张力。'}",
            "4. 只输出严格合法 JSON，不要解释、不要 Markdown 代码块。",
        ]
        if custom_sys_note:
            sys_lines.append(f"【作者自定义立项铁律】{custom_sys_note}")
        sys_prompt = "\n".join(sys_lines)
    eff_inst = instruction.strip() or (
        f"保留作者核心意图，按【{plat['label']} × {gc['label']}】高点击高完读标准把本项重写得更有画面感、冲突更直给、逻辑完全自洽、零机器套话。"
    )
    pov_lock = str(spec.get("povLabel") or spec.get("pov") or "").strip()
    wpc_lock = spec.get("wordsPerChapter") or spec.get("words_per_chapter") or ""
    prot_lock = str(spec.get("protagonistName") or spec.get("protagonist") or "").strip()
    anchor_parts = [f"{ch_rule['short_label']} · {plat['label']} · {gc['label']}"]
    if pov_lock:
        anchor_parts.append(f"视角：{pov_lock}")
    if wpc_lock:
        anchor_parts.append(f"单章约 {wpc_lock} 字")
    if prot_lock:
        anchor_parts.append(f"主角：{prot_lock}")
    if locks["tropes"]:
        anchor_parts.append("子流派：" + " + ".join(locks["tropes"]))
    if locks["golden_finger"]:
        anchor_parts.append("金手指：" + locks["golden_finger"])
    if locks["archetype"]:
        anchor_parts.append("底色：" + locks["archetype"])
    ctx_chunks: list[str] = [
        f"- 锁定赛道：{'｜'.join(anchor_parts)}",
        f"- 作品书名：《{title or '未命名长篇'}》",
    ]
    if stage != "prompt":
        ref_style_hint = _resolve_conception_style_hint(spec, plat_id, channel_id, gc)
        if ref_style_hint:
            ctx_chunks.append(ref_style_hint)
        eff_stage = "outline" if stage == "outline" else stage
        macro_scale_block = _build_macro_scale_control_block(spec, plat, vol_no=max(1, int(vol_no or 1)), stage=eff_stage)
        if macro_scale_block:
            ctx_chunks.append(macro_scale_block)
        found_ctx_rf = _render_foundation_brief(foundation) if isinstance(foundation, Mapping) and foundation else ""
        canon_grounding_block = _build_webnovel_lingo_and_canon_grounding_block(
            spec, gc, hint_seed, direction, stage=eff_stage, extra_text=found_ctx_rf,
        )
        if canon_grounding_block:
            ctx_chunks.append(canon_grounding_block)
    if hint_seed:
        ctx_chunks.append(f"- 作者原始脑洞：{hint_seed[:500]}")
    if stage in {"directions", "idea"} and isinstance(direction, Mapping) and direction:
        ctx_chunks.append(f"- 当前方向参考：\n{_render_direction_brief(direction)}")
    elif stage == "foundation" and isinstance(foundation, Mapping) and foundation:
        ctx_chunks.append(f"- 当前地基参考：\n{_render_foundation_brief(foundation)}")
    elif stage == "outline":
        if isinstance(foundation, Mapping) and foundation:
            ctx_chunks.append(f"- 已锁核心地基：\n{_render_foundation_brief(foundation)}")
        if isinstance(outline, Mapping) and outline:
            ctx_chunks.append(f"- 当前总纲首卷：\n{_render_outline_brief(outline)}")
    elif stage == "chapters":
        if isinstance(foundation, Mapping) and foundation:
            ctx_chunks.append(f"- 已锁核心地基（人物/金手指/铁律，严禁违背）：\n{_render_foundation_brief(foundation)}")
        if isinstance(outline, Mapping) and outline:
            ctx_chunks.append(f"- 已锁总纲首卷：\n{_render_outline_brief(outline)}")
        if isinstance(chapters, list) and chapters:
            # 精准定位当前正在微调的章节序号，传入紧邻的上一章完整钩子与下一章标题目标（防断茬与防抢跑）
            m_idx = re.search(r"ch\.(\d+)", str(field_key or ""))
            cur_i = int(m_idx.group(1)) if m_idx else -1
            adj_chs: list[str] = []
            if 0 <= cur_i < len(chapters):
                if cur_i > 0 and isinstance(chapters[cur_i - 1], Mapping):
                    pc = chapters[cur_i - 1]
                    adj_chs.append(f"上一章《{pc.get('title') or ''}》目标：{str(pc.get('goal') or '')[:160]}｜钩子：{str(pc.get('hook') or '')[:180]}")
                if cur_i + 1 < len(chapters) and isinstance(chapters[cur_i + 1], Mapping):
                    nc = chapters[cur_i + 1]
                    adj_chs.append(f"下一章（防剧透禁抢跑）《{nc.get('title') or ''}》目标：{str(nc.get('goal') or '')[:160]}")
            if not adj_chs:
                for ch_item in chapters[:4]:
                    if isinstance(ch_item, Mapping):
                        adj_chs.append(f"《{ch_item.get('title') or ''}》：{str(ch_item.get('goal') or '')[:120]}｜钩子：{str(ch_item.get('hook') or '')[:80]}")
            if adj_chs:
                ctx_chunks.append("- 相邻章纲衔接与防剧透边界：\n" + "\n".join(f"  · {x}" for x in adj_chs))
    elif isinstance(foundation, Mapping) and foundation:
        ctx_chunks.append(f"- 当前地基参考：\n{_render_foundation_brief(foundation)}")

    schema_by_kind = {
        "text": '{"refined_text": "改写后的最终文本（直接可填回输入框，不要加多余前缀、书名号外说明或括号备注）"}',
        "character": '{"refined_object": {"role": "角色定位", "name": "顺口好记的角色姓名", "identity": "开局身份与处境", "personality": "性格底线与口吻", "desire": "核心欲望与动机", "flaw": "弱点/执念/可被反制的破绽"}}',
        "beat": '{"refined_object": {"stage": "阶段标题（对齐目标平台商业节点）", "goal": "本阶段具体核心事件、爽点兑现与结果"}}',
        "thread": '{"refined_object": {"title": "伏笔短标题", "text": "埋设方式与中后期引爆回收规划"}}',
        "scene": '{"refined_object": {"title": "场景短名", "location": "具体地点", "goal": "本场动作冲突与推进目标"}}',
        "chapter": (
            '{"refined_object": {"title": "第 X 章 4-10字精品抓人副标题", "pov": "视角人物与人称", '
            '"goal": "本章核心冲突、动作与实质进展", "conflict_beat": "本章模式与题材看点", '
            '"hook": "章末硬卡点断章钩子", "featured_characters": ["出场人物1", "出场人物2"], '
            '"scenes": [{"title": "场景1", "location": "地点", "goal": "目标"}, {"title": "场景2", "location": "地点", "goal": "目标"}]}}'
        ),
        "direction": (
            '{"refined_object": {"suggested_title": "符合目标平台点击率公式的书名", "title": "切入角短标题", '
            '"tag": "细分赛道短标签", "high_concept": "一句0.5秒上头的大白话卖点钩子", "premise": "180-300字大白话故事主线（逻辑自洽、原著考据严谨）", '
            '"protagonist": {"name": "主角名", "identity": "身份与处境", "personality": "性格", "desire": "欲望", "flaw": "特色/软肋"}, '
            '"antagonist": {"name": "初期强敌名", "identity": "身份立场", "desire": "直白动机"}, '
            '"golden_finger": {"name": "金手指名", "mechanism": "核心机制与爽点（自然大白话）", "hard_cost": "触发规则或边界", "growth_path": "升级路线"}, '
            '"golden_three_chapters": ["第1章钩子", "第2章反转", "第3章高潮"], "foreshadowing": ["长线伏笔1", "长线伏笔2"]}}'
        ),
    }
    schema_txt = schema_by_kind.get(target_kind, schema_by_kind["text"])
    current_payload = (
        json.dumps(current_object, ensure_ascii=False)[:1600]
        if target_kind != "text" and isinstance(current_object, Mapping)
        else (current_value or "（当前为空，请根据上下文与意见直接起草）")
    )
    user_prompt = "\n".join([
        "【作者本轮微调指令（最高优先级，必须彻底落实）】",
        f"修改目标：「{field_label}」（{field_key}）",
        f"修改要求：{eff_inst}",
        "",
        "【当前原始内容】",
        current_payload,
        "",
        "【全书锁定锚点与参考上下文】",
        *ctx_chunks,
        "",
        f"请严格只返回一个合法 JSON 对象（不要 Markdown 代码块、不要解释），结构如下：\n{schema_txt}",
    ])
    return sys_prompt, user_prompt


def _build_offline_refined_field(
    *,
    target_kind: str,
    field_label: str,
    current_value: str,
    current_object: Mapping[str, Any] | None,
    instruction: str,
    spec: Mapping[str, Any],
    seed_idea: str = "",
) -> tuple[str, dict[str, Any] | None]:
    all_bans, non_zhushen, is_fast_plat, slop_bans = _collect_scrub_context(spec, seed_idea)
    _sc = lambda val: _scrub_direction_text(val, all_bans, non_zhushen, fast_dopamine=is_fast_plat, extra_slop_bans=slop_bans)
    clean_inst = _sc(instruction.strip())[:180]
    plat = _platform_profile(_resolve_platform_id(spec, seed_idea))
    gc = _resolve_genre_charter(str(spec.get("genre") or "").strip(), _resolve_channel_id(spec, seed_idea))

    def _apply_text(orig: str, max_len: int = 1200) -> str:
        base_s = _sc(orig.strip())
        if clean_inst:
            if not base_s:
                return f"【{plat['label']}·{gc['label']}】{clean_inst}"[:max_len]
            if clean_inst in base_s:
                return base_s[:max_len]
            if len(base_s) <= 36 and ("书名" in field_label or "名称" in field_label or "标题" in field_label):
                return f"{base_s}：{clean_inst[:16]}"[:max_len]
            return f"{base_s}（已按意见微调：{clean_inst}）"[:max_len]
        if base_s:
            return base_s[:max_len]
        return f"紧扣【{plat['label']}·{gc['label']}】核心卖点展开「{field_label}」的具体冲突、动作与实在收益。"[:max_len]

    if target_kind == "text":
        return _apply_text(current_value, 2400), None

    obj = dict(current_object) if isinstance(current_object, Mapping) else {}
    if target_kind == "character":
        res = {
            "role": _sc(str(obj.get("role") or "核心人物").strip())[:24],
            "name": _clean_conception_name(obj.get("name")) or gc["offline_pool"]["heroes"][0],
            "identity": _apply_text(str(obj.get("identity") or ""), 160),
            "desire": _sc(str(obj.get("desire") or f"围绕{gc['label']}核心机缘抢占先手").strip())[:240],
            "flaw": _sc(str(obj.get("flaw") or "行事果断但戒心极强").strip())[:220],
        }
        return "", res
    if target_kind == "beat":
        res = {
            "stage": _sc(str(obj.get("stage") or "关键阶段").strip())[:60],
            "goal": _apply_text(str(obj.get("goal") or ""), 360),
        }
        return "", res
    if target_kind == "thread":
        res = {
            "title": _sc(str(obj.get("title") or "长线伏笔").strip())[:60],
            "text": _apply_text(str(obj.get("text") or ""), 400),
        }
        return "", res
    if target_kind == "scene":
        res = {
            "title": _sc(str(obj.get("title") or "核心场景").strip())[:120],
            "location": _sc(str(obj.get("location") or gc["offline_pool"]["places"][0]).strip())[:120],
            "goal": _apply_text(str(obj.get("goal") or ""), 1200),
        }
        return "", res
    if target_kind == "chapter":
        scenes_in = _optional_list(obj.get("scenes"))
        res = {
            "title": _sc(str(obj.get("title") or "第 1 章 破局开篇").strip())[:160],
            "pov": str(obj.get("pov") or str(spec.get("povLabel") or "第三人称限知")).strip()[:120],
            "goal": _apply_text(str(obj.get("goal") or ""), 2000),
            "conflict_beat": _sc(str(obj.get("conflict_beat") or "核心冲突破局 + 实利落袋").strip())[:300],
            "hook": _sc(str(obj.get("hook") or "章末突发新局异动，悬念拉满。").strip())[:1000],
            "scenes": [
                {
                    "id": str(sc.get("id") or f"sc_ref_{i + 1}_{uuid.uuid4().hex[:5]}"),
                    "title": _sc(str(sc.get("title") or f"场景 {i + 1}").strip())[:120],
                    "location": _sc(str(sc.get("location") or "").strip())[:120],
                    "goal": _sc(str(sc.get("goal") or "").strip())[:1200],
                    "pov": str(sc.get("pov") or obj.get("pov") or "").strip()[:120],
                }
                for i, sc in enumerate(scenes_in[:4])
                if isinstance(sc, Mapping)
            ],
        }
        return "", res
    if target_kind == "direction":
        p_in = _optional_mapping(obj.get("protagonist"))
        gf_in = _optional_mapping(obj.get("golden_finger"))
        res = {
            **obj,
            "suggested_title": _sc(str(obj.get("suggested_title") or "").strip().strip("《》"))[:60],
            "title": _sc(str(obj.get("title") or "精选方向").strip())[:48],
            "tag": _sc(str(obj.get("tag") or gc["label"]).strip())[:36],
            "high_concept": _apply_text(str(obj.get("high_concept") or ""), 260),
            "premise": _apply_text(str(obj.get("premise") or ""), 900),
            "protagonist": {
                **p_in,
                "name": _clean_conception_name(p_in.get("name")) or gc["offline_pool"]["heroes"][0],
                "identity": _sc(str(p_in.get("identity") or "").strip())[:120],
            },
            "golden_finger": {
                **gf_in,
                "name": _sc(str(gf_in.get("name") or gc["golden_fingers"][0]).strip())[:60],
                "mechanism": _sc(str(gf_in.get("mechanism") or "").strip())[:300],
            },
        }
        res["protagonist_name"] = res["protagonist"]["name"]
        return "", res
    return _apply_text(current_value, 2400), None


def _normalize_refined_field(
    parsed: Mapping[str, Any] | None,
    *,
    target_kind: str,
    field_label: str,
    current_value: str,
    current_object: Mapping[str, Any] | None,
    instruction: str,
    spec: Mapping[str, Any],
    seed_idea: str = "",
    allow_offline_fallback: bool = True,
) -> tuple[str, dict[str, Any] | None]:
    fb_text, fb_obj = _build_offline_refined_field(
        target_kind=target_kind, field_label=field_label,
        current_value=current_value, current_object=current_object,
        instruction=instruction, spec=spec, seed_idea=seed_idea,
    )
    if not isinstance(parsed, Mapping):
        return (fb_text, fb_obj) if allow_offline_fallback else ("", None)
    all_bans, non_zhushen, is_fast_plat, slop_bans = _collect_scrub_context(spec, seed_idea)
    _sc = lambda val: _scrub_direction_text(val, all_bans, non_zhushen, fast_dopamine=is_fast_plat, extra_slop_bans=slop_bans)
    if target_kind == "text":
        raw_txt = ""
        for k in ("refined_text", "text", "value", "content", "result", "output", "rewritten"):
            v = parsed.get(k)
            if isinstance(v, str) and v.strip():
                raw_txt = v.strip()
                break
        if not raw_txt:
            str_vals = [v.strip() for v in parsed.values() if isinstance(v, str) and v.strip()]
            if len(str_vals) == 1:
                raw_txt = str_vals[0]
        cleaned = _sc(raw_txt)[:2400]
        if not cleaned:
            return (fb_text, None) if allow_offline_fallback else ("", None)
        return cleaned, None
    raw_obj: Mapping[str, Any] | None = None
    for k in ("refined_object", target_kind, "result", "data", "item"):
        cand = parsed.get(k)
        if isinstance(cand, Mapping):
            raw_obj = cand
            break
    if raw_obj is None:
        for arr_k in ("directions", "chapters", "characters", "scenes", "beats", "plot_threads"):
            arr = parsed.get(arr_k)
            if isinstance(arr, list) and arr and isinstance(arr[0], Mapping):
                raw_obj = arr[0]
                break
    if raw_obj is None:
        raw_obj = parsed
    expected_keys_by_kind = {
        "character": ("role", "name", "identity", "desire", "flaw"),
        "beat": ("stage", "goal"),
        "thread": ("title", "text"),
        "scene": ("title", "location", "goal"),
        "chapter": ("title", "goal", "hook", "scenes", "conflict_beat"),
        "direction": ("suggested_title", "title", "high_concept", "premise", "protagonist", "golden_finger"),
    }
    expected_ks = expected_keys_by_kind.get(target_kind, ())
    if not allow_offline_fallback and expected_ks and not any(k in raw_obj for k in expected_ks):
        return "", None
    base = (
        dict(current_object) if (not allow_offline_fallback and isinstance(current_object, Mapping))
        else ({} if not allow_offline_fallback else dict(fb_obj or {}))
    )
    if target_kind == "character":
        nm = _clean_conception_name(raw_obj.get("name"), reject_cliche=True, fast_dopamine=is_fast_plat) or base.get("name") or "主角"
        return "", {
            **base,
            "role": _sc(str(raw_obj.get("role") or base.get("role") or "核心人物").strip())[:24],
            "name": nm,
            "identity": _sc(str(raw_obj.get("identity") or base.get("identity") or "").strip())[:160],
            "personality": _sc(str(raw_obj.get("personality") or base.get("personality") or "").strip())[:180],
            "desire": _sc(str(raw_obj.get("desire") or base.get("desire") or "").strip())[:240],
            "flaw": _sc(str(raw_obj.get("flaw") or base.get("flaw") or "").strip())[:220],
        }
    if target_kind == "beat":
        return "", {
            "stage": _sc(str(raw_obj.get("stage") or base.get("stage") or "关键阶段").strip())[:60],
            "goal": _sc(str(raw_obj.get("goal") or base.get("goal") or "").strip())[:360],
        }
    if target_kind == "thread":
        return "", {
            "title": _sc(str(raw_obj.get("title") or base.get("title") or "长线伏笔").strip())[:60],
            "text": _sc(str(raw_obj.get("text") or base.get("text") or "").strip())[:400],
        }
    if target_kind == "scene":
        return "", {
            "title": _sc(str(raw_obj.get("title") or base.get("title") or "场景").strip())[:120],
            "location": _sc(str(raw_obj.get("location") or base.get("location") or "").strip())[:120],
            "goal": _sc(str(raw_obj.get("goal") or base.get("goal") or "").strip())[:1200],
        }
    if target_kind == "chapter":
        raw_scenes = _optional_list(raw_obj.get("scenes"))
        fb_scenes = _optional_list(base.get("scenes"))
        merged_scenes: list[dict[str, str]] = []
        for idx_s in range(min(4, max(len(raw_scenes), len(fb_scenes)))):
            rs = _mapping_at(raw_scenes, idx_s)
            fs = _mapping_at(fb_scenes, idx_s)
            merged_scenes.append({
                "id": str(fs.get("id") or f"sc_ref_{idx_s + 1}_{uuid.uuid4().hex[:5]}"),
                "title": _sc(str(rs.get("title") or fs.get("title") or f"场景 {idx_s + 1}").strip())[:120],
                "location": _sc(str(rs.get("location") or fs.get("location") or "").strip())[:120],
                "goal": _sc(str(rs.get("goal") or fs.get("goal") or "").strip())[:1200],
                "pov": str(rs.get("pov") or fs.get("pov") or raw_obj.get("pov") or base.get("pov") or "").strip()[:120],
            })
        raw_fc = raw_obj.get("featured_characters")
        if isinstance(raw_fc, list):
            fc_clean = [_sc(str(x).strip())[:32] for x in raw_fc if str(x).strip()][:8]
        elif isinstance(base.get("featured_characters"), list):
            fc_clean = [str(x).strip()[:32] for x in base["featured_characters"] if str(x).strip()][:8]
        else:
            fc_clean = []
        return "", {
            **base,
            "title": _sc(str(raw_obj.get("title") or base.get("title") or "").strip())[:160],
            "pov": str(raw_obj.get("pov") or base.get("pov") or "").strip()[:120],
            "goal": _sc(str(raw_obj.get("goal") or base.get("goal") or "").strip())[:2400],
            "conflict_beat": _sc(str(raw_obj.get("conflict_beat") or base.get("conflict_beat") or "").strip())[:300],
            "hook": _sc(str(raw_obj.get("hook") or base.get("hook") or "").strip())[:1200],
            "featured_characters": fc_clean,
            "scenes": merged_scenes,
        }
    if target_kind == "direction":
        rp = _optional_mapping(raw_obj.get("protagonist"))
        bp = _optional_mapping(base.get("protagonist"))
        ra = _optional_mapping(raw_obj.get("antagonist"))
        ba = _optional_mapping(base.get("antagonist"))
        rg = _optional_mapping(raw_obj.get("golden_finger"))
        bg = _optional_mapping(base.get("golden_finger"))
        p_nm = _clean_conception_name(rp.get("name"), reject_cliche=True, fast_dopamine=is_fast_plat) or bp.get("name") or "主角"
        raw_g3 = raw_obj.get("golden_three_chapters")
        if isinstance(raw_g3, list) and raw_g3:
            g3_merged = [_sc(str(x).strip())[:260] for x in raw_g3 if str(x).strip()][:3]
        else:
            g3_merged = _optional_list(base.get("golden_three_chapters"))
        raw_fs = raw_obj.get("foreshadowing")
        if isinstance(raw_fs, list) and raw_fs:
            fs_merged: Any = [_sc(str(x).strip())[:220] for x in raw_fs if str(x).strip()][:5]
        elif isinstance(raw_fs, str) and raw_fs.strip():
            fs_merged = _sc(raw_fs.strip())[:360]
        else:
            fs_merged = base.get("foreshadowing", "")
        up_path = _sc(str(rg.get("upgrade_path") or rg.get("growth_path") or bg.get("upgrade_path") or bg.get("growth_path") or "").strip())[:240]
        res_dir = {
            **base,
            "suggested_title": _sc(str(raw_obj.get("suggested_title") or base.get("suggested_title") or "").strip().strip("《》"))[:60],
            "title": _sc(str(raw_obj.get("title") or base.get("title") or "").strip())[:48],
            "tag": _sc(str(raw_obj.get("tag") or base.get("tag") or "").strip())[:36],
            "high_concept": _sc(str(raw_obj.get("high_concept") or base.get("high_concept") or "").strip())[:260],
            "core_selling_point": _sc(str(raw_obj.get("core_selling_point") or base.get("core_selling_point") or "").strip())[:420],
            "premise": _sc(str(raw_obj.get("premise") or base.get("premise") or "").strip())[:900],
            "world_rule": _sc(str(raw_obj.get("world_rule") or base.get("world_rule") or "").strip())[:360],
            "location": _sc(str(raw_obj.get("location") or base.get("location") or "").strip())[:60],
            "conflict": _sc(str(raw_obj.get("conflict") or base.get("conflict") or "").strip())[:320],
            "hook": _sc(str(raw_obj.get("hook") or base.get("hook") or "").strip())[:320],
            "protagonist": {
                **bp,
                "name": p_nm,
                "identity": _sc(str(rp.get("identity") or bp.get("identity") or "").strip())[:120],
                "personality": _sc(str(rp.get("personality") or bp.get("personality") or "").strip())[:120],
                "desire": _sc(str(rp.get("desire") or bp.get("desire") or "").strip())[:180],
                "flaw": _sc(str(rp.get("flaw") or bp.get("flaw") or "").strip())[:180],
            },
            "antagonist": {
                **ba,
                "name": _sc(str(ra.get("name") or ba.get("name") or "").strip())[:60],
                "identity": _sc(str(ra.get("identity") or ba.get("identity") or "").strip())[:120],
                "conflict_drive": _sc(str(ra.get("conflict_drive") or ra.get("desire") or ba.get("conflict_drive") or ba.get("desire") or "").strip())[:240],
            },
            "golden_finger": {
                **bg,
                "name": _sc(str(rg.get("name") or bg.get("name") or "").strip())[:60],
                "mechanism": _sc(str(rg.get("mechanism") or bg.get("mechanism") or "").strip())[:300],
                "hard_cost": _sc(str(rg.get("hard_cost") or bg.get("hard_cost") or "").strip())[:240],
                "upgrade_path": up_path,
                "growth_path": up_path,
            },
            "golden_three_chapters": g3_merged,
            "foreshadowing": fs_merged,
        }
        res_dir["protagonist_name"] = p_nm
        return "", res_dir
    return fb_text, fb_obj


def _credential_ref_unavailable(
    conn: sqlite3.Connection,
    project_id: str,
    reference: Any,
    moyu_settings: Any,
) -> bool:
    if not reference:
        return False
    try:
        key, effective_ref = moyu_settings._read_project_key(conn, project_id, reference)
    except Exception:
        return True
    return not key or effective_ref != reference


def _saved_credentials_unavailable(
    conn: sqlite3.Connection,
    project_id: str,
    saved: Any,
    moyu_settings: Any,
) -> bool:
    if not isinstance(saved, dict):
        return False
    if saved.get("connection_workflow") is True:
        entries = saved.get("connections")
        if not isinstance(entries, list):
            return False
        return any(
            isinstance(entry, dict)
            and _credential_ref_unavailable(
                conn, project_id, entry.get("_credential_ref"), moyu_settings
            )
            for entry in entries
        )
    return (
        bool(saved.get("base_url") or saved.get("model"))
        and _credential_ref_unavailable(
            conn, project_id, saved.get("_credential_ref"), moyu_settings
        )
    )


def _saved_project_model_info(
    conn: sqlite3.Connection,
    project_id: str,
    moyu_settings: Any,
    *,
    strict: bool = False,
) -> dict[str, Any]:
    """检查指定作品是否已在 SQLite 持久化配置过可用的在线/本地模型（不含仅环境变量兜底）。"""
    try:
        saved = moyu_settings._saved(conn, project_id)
    except Exception:
        if strict:
            raise
        saved = None
    if not isinstance(saved, dict):
        return {
            "has_saved": False,
            "configured": False,
            "verified_count": 0,
            "default_model": "",
            "default_connection_name": "",
            "models": [],
        }
    try:
        pub = moyu_settings.public_settings(conn, project_id)
    except Exception:
        if strict:
            raise
        return {
            "has_saved": True,
            "configured": False,
            "verified_count": 0,
            "default_model": "",
            "default_connection_name": "",
            "models": [],
        }
    workflow = pub.get("connection_workflow") is True
    conns = [c for c in (pub.get("connections") or []) if isinstance(c, dict)]
    verified_conns = [c for c in conns if c.get("verified") is True] if workflow else []
    default_id = str(pub.get("default_connection_id") or "")
    default_conn = (
        next((c for c in verified_conns if str(c.get("id") or "") == default_id), None)
        if default_id
        else None
    )
    has_legacy = (
        (not workflow)
        and bool(pub.get("configured"))
        and bool(pub.get("base_url") and pub.get("model"))
        and not _credential_ref_unavailable(
            conn, project_id, saved.get("_credential_ref"), moyu_settings
        )
    )
    configured = bool(verified_conns) if workflow else has_legacy
    models = [
        {
            "id": str(c.get("id") or ""),
            "name": str(c.get("name") or c.get("model") or ""),
            "model": str(c.get("model") or ""),
            "api_protocol": str(c.get("api_protocol") or "chat_completions"),
            "verified": True,
            "is_default": str(c.get("id") or "") == default_id,
        }
        for c in verified_conns
    ]
    if not models and has_legacy:
        models = [{
            "id": "legacy",
            "name": str(pub.get("model") or ""),
            "model": str(pub.get("model") or ""),
            "api_protocol": str(pub.get("api_protocol") or "chat_completions"),
            "verified": True,
            "is_default": True,
        }]
    default_model = (
        str(default_conn.get("model") or "")
        if default_conn is not None
        else (str(pub.get("model") or "") if has_legacy else "")
    )
    default_name = (
        str(default_conn.get("name") or default_conn.get("model") or "")
        if default_conn is not None
        else default_model
    )
    return {
        "has_saved": True,
        "configured": configured,
        "default_verified": bool(pub.get("configured")) and configured,
        "verified_count": len(verified_conns) if verified_conns else (1 if has_legacy else 0),
        "default_model": default_model,
        "default_connection_name": default_name,
        "models": models,
    }


def _purged_project_ids(conn: sqlite3.Connection) -> set[str]:
    try:
        return {
            str(row[0])
            for row in conn.execute(
                "SELECT DISTINCT project_id FROM event_log WHERE event_type = 'project.purged'"
            ).fetchall()
            if row[0]
        }
    except sqlite3.DatabaseError:
        return set()


def _collect_refs_from_obj(obj: Any, out: set[str]) -> None:
    if isinstance(obj, dict):
        ref = obj.get("_credential_ref")
        if isinstance(ref, str) and ref.strip():
            out.add(ref.strip())
        for val in obj.values():
            if isinstance(val, (dict, list)):
                _collect_refs_from_obj(val, out)
    elif isinstance(obj, list):
        for item in obj:
            if isinstance(item, (dict, list)):
                _collect_refs_from_obj(item, out)


def _collect_project_credential_refs(conn: sqlite3.Connection, pid: str, moyu_settings: Any) -> set[str]:
    refs: set[str] = set()
    try:
        saved = moyu_settings._saved(conn, pid)
        _collect_refs_from_obj(saved, refs)
    except Exception:
        pass
    try:
        row = conn.execute(
            "SELECT settings_json FROM app_agent_connection WHERE project_id = ?",
            (pid,),
        ).fetchone()
        if row and row[0]:
            _collect_refs_from_obj(json.loads(row[0]), refs)
    except Exception:
        pass
    return refs


def _delete_unused_project_credential_files(
    conn: sqlite3.Connection,
    pid: str,
    refs: set[str],
    moyu_settings: Any,
) -> None:
    if not refs:
        return
    try:
        cred_root = moyu_settings._root().resolve()
        prefix = moyu_settings._project_prefix(conn, pid) + "-"
    except Exception:
        return
    other_refs: set[str] = set()
    try:
        for row in conn.execute("SELECT settings_json FROM app_model_settings").fetchall():
            if row[0]:
                try:
                    _collect_refs_from_obj(json.loads(row[0]), other_refs)
                except Exception:
                    pass
    except sqlite3.DatabaseError:
        return
    try:
        for row in conn.execute("SELECT settings_json FROM app_agent_connection").fetchall():
            if row[0]:
                try:
                    _collect_refs_from_obj(json.loads(row[0]), other_refs)
                except Exception:
                    pass
    except sqlite3.DatabaseError:
        return
    ref_re = getattr(moyu_settings, "_REF", None)
    for ref in refs:
        if ref in other_refs or not ref.startswith(prefix):
            continue
        if ref_re is not None and not ref_re.fullmatch(ref):
            continue
        target = cred_root / (ref + ".json")
        try:
            if target.is_symlink() or not target.is_file():
                continue
            if target.resolve().parent != cred_root:
                continue
            target.unlink(missing_ok=True)
        except OSError:
            pass


def _purge_project_model_rows(conn: sqlite3.Connection, pid: str) -> None:
    for tbl in (
        "app_model_settings",
        "app_agent_connection",
        "app_studio_role_routing",
        "app_studio_editorial_policy",
    ):
        try:
            conn.execute(f"DELETE FROM {tbl} WHERE project_id = ?", (pid,))
        except sqlite3.DatabaseError:
            pass


def _find_best_model_source_project(
    conn: sqlite3.Connection,
    moyu_settings: Any,
    *,
    preferred_pid: str | None = None,
    exclude_pid: str | None = None,
    allow_purged_fallback: bool = True,
) -> tuple[str | None, str, dict[str, Any]]:
    purged_ids = _purged_project_ids(conn)
    rows = conn.execute(
        "SELECT s.project_id, s.updated_at, COALESCE(p.name, '') AS title "
        "FROM app_model_settings s JOIN project p ON p.id = s.project_id "
        "ORDER BY s.updated_at DESC"
    ).fetchall()
    best_live: tuple[tuple[int, int, str, int], str | None, str, dict[str, Any]] = ((-1, -1, "", -1), None, "", {})
    best_purged: tuple[tuple[int, int, str, int], str | None, str, dict[str, Any]] = ((-1, -1, "", -1), None, "", {})
    for row in rows:
        cand_pid = str(row["project_id"] or "")
        if not cand_pid or (exclude_pid and cand_pid == exclude_pid):
            continue
        is_purged = cand_pid in purged_ids
        if is_purged and (not allow_purged_fallback or cand_pid != "default-project"):
            continue
        info = _saved_project_model_info(conn, cand_pid, moyu_settings)
        if not info.get("configured"):
            continue
        score = (
            1 if (preferred_pid and cand_pid == preferred_pid) else 0,
            1 if info.get("default_verified") else 0,
            str(row["updated_at"] or ""),
            int(info.get("verified_count") or 0),
        )
        if is_purged:
            if score > best_purged[0]:
                best_purged = (score, cand_pid, str(row["title"] or ""), info)
        else:
            if score > best_live[0]:
                best_live = (score, cand_pid, str(row["title"] or ""), info)
    if best_live[1] is not None:
        return best_live[1], best_live[2], best_live[3]
    if allow_purged_fallback and best_purged[1] is not None:
        return best_purged[1], best_purged[2], best_purged[3]
    return None, "", {}


def _build_shared_model_summary(
    conn: sqlite3.Connection,
    service: Any,
    current_pid: str,
    moyu_settings: Any,
) -> dict[str, Any]:
    cur_info = _saved_project_model_info(conn, current_pid, moyu_settings)
    src_pid, src_title, src_info = _find_best_model_source_project(
        conn, moyu_settings, preferred_pid=current_pid if cur_info.get("configured") else None
    )
    active_projects = [
        item for item in service.workspace.project_headers(conn)
        if not item.get("archived")
    ]
    unconfigured_projects: list[dict[str, str]] = []
    for proj in active_projects:
        p_id = str(proj.get("id") or "")
        if not p_id:
            continue
        p_info = cur_info if p_id == current_pid else _saved_project_model_info(conn, p_id, moyu_settings)
        if not p_info.get("configured"):
            unconfigured_projects.append({
                "id": p_id,
                "title": str(proj.get("title") or "未命名作品"),
            })
    return {
        "ok": True,
        "current_project_id": current_pid,
        "current_project_configured": bool(cur_info.get("configured")),
        "has_shared_models": bool(src_pid and src_info.get("configured")),
        "source_project_id": src_pid or "",
        "source_project_title": src_title,
        "verified_count": int(src_info.get("verified_count") or 0),
        "default_model": str(src_info.get("default_model") or ""),
        "default_connection_name": str(src_info.get("default_connection_name") or ""),
        "models": list(src_info.get("models") or []),
        "unconfigured_projects": unconfigured_projects,
        "total_projects": len(active_projects),
    }


def _copy_model_key(
    conn: sqlite3.Connection, pid: str, settings: Any, raw: str | None, created: set[str] | None,
) -> str | None:
    if not raw:
        return None
    reference = settings._store_key(conn, pid, raw)
    if created is not None:
        created.add(reference)
    return reference


@contextlib.contextmanager
def _track_purge_keys(conn: sqlite3.Connection, destination: str, settings: Any):
    """数据库回滚不会撤销文件写入。仅回收这次转存中新建且未被引用的副本。"""
    created: set[str] = set()
    try:
        yield created
    except BaseException:
        conn.rollback()
        if created:
            _delete_unused_project_credential_files(conn, destination, created, settings)
        raise


def _retain_model_library(
    conn: sqlite3.Connection, source: str, destination: str, empty_shelf: bool,
    settings: Any, models: Any, agents: Any, created: set[str],
) -> bool:
    """删除作品时保留已保存连接。返回是否需要留在原默认库。临时测试凭据只属于发起测试的书。"""
    src = settings._saved(conn, source) or {}
    entries = models._connections(src)
    legacy = (
        src.get("connection_workflow") is not True
        and bool(src.get("base_url") or src.get("model") or src.get("_credential_ref"))
    )
    assistant = agents._saved(conn, source)
    separate_agent = assistant.get("mode") == "independent"
    if not entries and not legacy and not separate_agent:
        return False
    if destination == source:
        return True

    dst = settings._saved(conn, destination) or {}
    owns_settings = bool(dst) or any(conn.execute(
        f"SELECT 1 FROM {table} WHERE project_id=?", (destination,)
    ).fetchone() for table in ("app_agent_connection", "app_studio_role_routing", "app_studio_editorial_policy"))
    # 保留已配置书的默认、用途分配、作者设置和限额。只为确实空白的目标继承完整分工。
    src_info = _saved_project_model_info(conn, source, settings, strict=True)
    if separate_agent:
        agents.provider_settings(conn, source, require_verified=True)
    if separate_agent and (owns_settings or not src_info["configured"]):
        raise ValueError("本书有独立的助手连接。请先在模型库保存该连接，并切换助手使用连接库后再删除。")
    checked = []
    for entry in entries:
        valid, raw = models._verified(conn, source, entry)
        if not valid:
            raise ValueError("本书有失效的模型连接。请先重新测试并保存，或移除失效连接后再删除作品。")
        checked.append((entry, raw))
    if not owns_settings and src_info["configured"]:
        moved = _clone_model_settings_between_projects(
            conn, source, destination, settings, models, agents, allow_purged_dst=empty_shelf,
            created_refs=created, purge_transfer=True,
        )
        if not moved.get("synced") or not _saved_project_model_info(
            conn, destination, settings, strict=True
        ).get("configured"):
            raise ValueError("未能确认模型连接已转存，本次未删除作品。请核对模型设置。")
        return False

    def identity(entry, key):
        return (entry.get("base_url"), entry.get("model"), key,
                tuple(sorted(settings._connection_options(entry).items())))

    existing = list(models._connections(dst))
    known = set()
    for other in existing:
        valid, key = models._verified(conn, destination, other)
        if valid:
            known.add(identity(other, key))
    if legacy and src_info["configured"]:
        legacy_key = models._legacy_key(conn, source, src)
        dormant = identity(src, legacy_key)
        if dormant not in known and not any(identity(row, key) == dormant for row, key in checked):
            raise ValueError("本书有未登记的旧版连接。请在模型设置中重新测试并保存到连接库后再删除。")
    # 两书从同一模板继承后可能分别改过同编号的连接。按实际服务、模型、选项和凭据核对。
    ids = {item["id"] for item in existing}
    additions = []
    for entry, key in checked:
        mark = identity(entry, key)
        if mark in known:
            continue
        known.add(mark)
        copied = dict(entry)
        if copied["id"] in ids:
            copied["id"] = "connection_" + uuid.uuid4().hex
        ids.add(copied["id"])
        additions.append((copied, key))
    if len(existing) + len(additions) > models._CONNECTION_LIMIT:
        raise ValueError("保留连接会超过模型库上限。请先整理模型连接后再删除作品。")
    if additions:
        for copied, key in additions:
            copied["_credential_ref"] = _copy_model_key(conn, destination, settings, key, created)
            if not models._verified(conn, destination, copied)[0]:
                raise ValueError("模型连接转存后未通过核对，本次未删除作品。")
            existing.append(copied)
        settings._write_settings(conn, destination, {**dst, "connections": existing})
    return False



def _clone_model_settings_between_projects(
    conn: sqlite3.Connection,
    src_pid: str,
    dst_pid: str,
    moyu_settings: Any,
    moyu_model_connections: Any,
    moyu_agent_settings: Any,
    *,
    overwrite: bool = False,
    sync_role_routing: bool = True,
    sync_agent_chat: bool = True,
    allow_purged_dst: bool = False,
    check_only: bool = False,
    created_refs: set[str] | None = None,
    purge_transfer: bool = False,
) -> dict[str, Any]:
    """将来源作品已验证的模型连接库、私钥文件（重新生成目标项目前缀 0o600 文件）、五角色分工与写作总管配置安全继承至目标作品。"""
    if src_pid == dst_pid:
        return {"project_id": dst_pid, "synced": False, "skipped": True, "reason": "same_project"}
    exists = conn.execute("SELECT name FROM project WHERE id = ?", (dst_pid,)).fetchone()
    if exists is None:
        raise ValueError("目标作品不存在")
    if not allow_purged_dst and dst_pid in _purged_project_ids(conn):
        raise ValueError("目标作品已删除")
    dst_saved = moyu_settings._saved(conn, dst_pid)
    dst_info = _saved_project_model_info(conn, dst_pid, moyu_settings)
    dst_has_connections = (
        isinstance(dst_saved, dict) and bool(dst_saved.get("connections"))
    )
    if (
        dst_info.get("configured")
        or dst_has_connections
        or _saved_credentials_unavailable(conn, dst_pid, dst_saved, moyu_settings)
    ) and not overwrite:
        return {"project_id": dst_pid, "synced": False, "skipped": True, "reason": "already_configured"}

    src_saved = moyu_settings._saved(conn, src_pid)
    if not isinstance(src_saved, dict):
        raise ValueError("来源作品尚未保存模型配置")

    cloned = json.loads(json.dumps(src_saved, ensure_ascii=False))
    cloned.pop("_pending_connection_probes", None)

    if not overwrite and isinstance(dst_saved, dict):
        moyu_settings._preserve_generation_settings(cloned, dst_saved)

    # 跨书同步模型连接时保留目标书已有的专属文风/写作要求，避免覆盖单书风格
    if isinstance(dst_saved, dict) and isinstance(dst_saved.get("styles"), dict):
        dst_styles = dst_saved["styles"]
        if str(dst_styles.get("tone") or "").strip() or str(dst_styles.get("instructions") or "").strip():
            cloned["styles"] = dict(dst_styles)

    valid_conns: list[dict[str, Any]] = []
    valid_keys: list[str | None] = []
    valid_ids: set[str] = set()
    for raw_entry in (cloned.get("connections") or []):
        if not isinstance(raw_entry, dict) or not raw_entry.get("id"):
            continue
        verified_ok, raw_key = moyu_model_connections._verified(conn, src_pid, raw_entry)
        if not verified_ok:
            continue
        entry_copy = dict(raw_entry)
        valid_keys.append(raw_key)
        valid_conns.append(entry_copy)
        valid_ids.add(str(entry_copy["id"]))

    workflow = cloned.get("connection_workflow") is True
    cloned["connection_workflow"] = workflow
    legacy_ref = cloned.get("_credential_ref")
    legacy_key: str | None = None
    if workflow:
        if not valid_conns:
            raise ValueError("来源作品中没有已通过测试的可复用模型连接")
        cloned["connections"] = valid_conns
        default_cid = str(cloned.get("default_connection_id") or "")
        if default_cid not in valid_ids:
            cloned["default_connection_id"] = ""
        raw_tc = cloned.get("task_connections") if isinstance(cloned.get("task_connections"), dict) else {}
        cloned["task_connections"] = {
            str(k): str(v) for k, v in raw_tc.items() if str(v) in valid_ids
        }
        cloned["_credential_ref"] = None
        legacy_ref = None
    else:
        if valid_conns:
            cloned["connections"] = valid_conns
        else:
            cloned.pop("connections", None)
        if legacy_ref:
            legacy_key, effective_ref = moyu_settings._read_project_key(conn, src_pid, legacy_ref)
            if not legacy_key or effective_ref != legacy_ref:
                raise ValueError("来源作品的模型密钥无法读取，请重新填写并测试后再继承。")

    if any(cloned.get(k) != src_saved.get(k) for k in ("parameters", "task_parameters")):
        moyu_settings._check_reused_parameters(conn, src_pid, str(exists[0]), cloned)
    if check_only:
        return {"project_id": dst_pid, "synced": False}
    for entry, raw_key in zip(valid_conns, valid_keys, strict=True):
        entry["_credential_ref"] = _copy_model_key(conn, dst_pid, moyu_settings, raw_key, created_refs)
    if legacy_ref:
        cloned["_credential_ref"] = _copy_model_key(conn, dst_pid, moyu_settings, legacy_key, created_refs)

    moyu_settings._write_settings(conn, dst_pid, cloned)

    if sync_role_routing:
        _ensure_role_routing_schema(conn)
        _ensure_editorial_policy_schema(conn)
        src_rr = conn.execute(
            "SELECT writer_connection_id, editor_connection_id, junior_editor_connection_id, "
            "chief_editor_connection_id, ai_audit_enabled, harshness "
            "FROM app_studio_role_routing WHERE project_id = ?",
            (src_pid,),
        ).fetchone()
        now_ts = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
        if src_rr is not None:
            def _keep_cid(val: Any) -> str:
                s = str(val or "").strip()
                return s if (s and s in valid_ids) else ""

            conn.execute(
                "INSERT INTO app_studio_role_routing("
                "  project_id, writer_connection_id, editor_connection_id, "
                "  junior_editor_connection_id, chief_editor_connection_id, "
                "  ai_audit_enabled, harshness, updated_at"
                ") VALUES(?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(project_id) DO UPDATE SET "
                "  writer_connection_id = excluded.writer_connection_id, "
                "  editor_connection_id = excluded.editor_connection_id, "
                "  junior_editor_connection_id = excluded.junior_editor_connection_id, "
                "  chief_editor_connection_id = excluded.chief_editor_connection_id, "
                "  ai_audit_enabled = excluded.ai_audit_enabled, "
                "  harshness = excluded.harshness, "
                "  updated_at = excluded.updated_at",
                (
                    dst_pid,
                    _keep_cid(src_rr["writer_connection_id"]),
                    _keep_cid(src_rr["editor_connection_id"]),
                    _keep_cid(src_rr["junior_editor_connection_id"]),
                    _keep_cid(src_rr["chief_editor_connection_id"]),
                    int(src_rr["ai_audit_enabled"]),
                    str(src_rr["harshness"] or "strict"),
                    now_ts,
                ),
            )
        src_pol = conn.execute(
            "SELECT executive_editor_connection_id, auto_revise_rounds, pass_score "
            "FROM app_studio_editorial_policy WHERE project_id = ?",
            (src_pid,),
        ).fetchone()
        if src_pol is not None:
            eic_cid = str(src_pol["executive_editor_connection_id"] or "").strip()
            eic_cid = eic_cid if (eic_cid and eic_cid in valid_ids) else ""
            conn.execute(
                "INSERT INTO app_studio_editorial_policy("
                "  project_id, executive_editor_connection_id, auto_revise_rounds, pass_score, updated_at"
                ") VALUES(?, ?, ?, ?, ?) "
                "ON CONFLICT(project_id) DO UPDATE SET "
                "  executive_editor_connection_id = excluded.executive_editor_connection_id, "
                "  auto_revise_rounds = excluded.auto_revise_rounds, "
                "  pass_score = excluded.pass_score, "
                "  updated_at = excluded.updated_at",
                (
                    dst_pid,
                    eic_cid,
                    int(src_pol["auto_revise_rounds"]),
                    int(src_pol["pass_score"]),
                    now_ts,
                ),
            )

    if sync_agent_chat:
        try:
            moyu_agent_settings.install_schema(conn)
            src_ag_row = conn.execute(
                "SELECT settings_json FROM app_agent_connection WHERE project_id = ?",
                (src_pid,),
            ).fetchone()
            if src_ag_row is not None and src_ag_row["settings_json"]:
                ag_obj = json.loads(src_ag_row["settings_json"])
                if isinstance(ag_obj, dict):
                    ag_obj.pop("_pending_probe", None)
                    ag_obj.pop("_pending_probes", None)
                    ag_mode = str(ag_obj.get("mode") or "inherit")
                    if ag_mode == "library":
                        if str(ag_obj.get("connection_id") or "") not in valid_ids:
                            ag_obj["mode"] = "inherit"
                            ag_obj["connection_id"] = ""
                    elif ag_mode == "independent":
                        try:
                            raw_ag_key = moyu_agent_settings._key(conn, src_pid, ag_obj)
                            ag_obj["_credential_ref"] = (
                                _copy_model_key(conn, dst_pid, moyu_settings, raw_ag_key, created_refs)
                            )
                        except Exception:
                            if purge_transfer:
                                raise
                            ag_obj["mode"] = "inherit"
                            ag_obj["_credential_ref"] = None
                    moyu_agent_settings._write(conn, dst_pid, ag_obj)
        except Exception:
            if purge_transfer:
                raise

    after = _saved_project_model_info(conn, dst_pid, moyu_settings)
    return {
        "project_id": dst_pid,
        "synced": True,
        "skipped": False,
        "verified_count": int(after.get("verified_count") or 0),
        "default_model": str(after.get("default_model") or ""),
    }


def _estimate_mixed_tokens(text: str) -> int:
    """面向中英混合文本的精准 token 估算（实测误差 ≤12%，替代简单 chars//4 与 UTF-8 byte 1:1 失真）。"""
    if not text:
        return 0
    non_ascii = sum(1 for ch in text if ord(ch) > 127)
    ascii_cnt = len(text) - non_ascii
    return max(1, int(round(non_ascii * 0.72 + ascii_cnt * 0.28)))


def _detect_polish_submode(instruction: str) -> str:
    txt = str(instruction or "").strip()
    if not txt:
        return ""
    if re.search(r"扩写|补充.{0,8}(?:细节|五感|描写|画面)|增强.{0,8}张力|强化.{0,8}冲突|拉长|丰满", txt):
        return "expand"
    return ""


def _render_editor_manuscript_prompt(
    context: Mapping[str, Any],
    instruction: str,
    *,
    task: str,
    outline_guard: str = "",
) -> str:
    """将压缩 JSON 上下文投影为高信噪比「编辑递稿纸」中文自然排版，剥离机器调试垃圾并把当前章接续点置底（最高注意力区）。"""
    sections: list[str] = []
    proj = _optional_mapping(context.get("project"))
    ag = _optional_mapping(context.get("author_guidance"))
    ca = _optional_mapping(ag.get("creation_agreement"))

    # 1. 作品定位、总纲与本卷/下章硬边界
    head_lines: list[str] = []
    p_title = str(proj.get("title") or "").strip()
    p_genre = str(proj.get("genre") or "").strip()
    if p_title or p_genre:
        head_lines.append(f"书名：《{p_title or '未命名'}》" + (f"｜题材：{p_genre}" if p_genre else ""))
    premise = str(ca.get("premise") or proj.get("summary") or "").strip()
    if premise:
        head_lines.append(f"全书主线：{premise[:260]}")
    contract = str(ca.get("contract") or "").strip()
    if contract:
        head_lines.append(f"叙事契约与铁律：{contract[:320]}")
    cvol = _optional_mapping(ag.get("current_volume"))
    if cvol and (cvol.get("title") or cvol.get("summary")):
        head_lines.append(f"当前分卷：{str(cvol.get('title') or '').strip()}｜{str(cvol.get('summary') or '').strip()[:220]}")
    if outline_guard.strip():
        head_lines.append(outline_guard.strip())
    if head_lines:
        sections.append("【作品定位与卷级硬边界】\n" + "\n".join(head_lines))

    # 2. 活跃账本与相关设定（优先使用已去重的 story_bible_snapshot，避免与 story_structure/story_cards 叠写）
    bible_txt = str(context.get("story_bible_snapshot") or "").strip()
    bible_clean = ""
    if bible_txt:
        # 若 outline_guard 已经在第 1 节单独前置，剔除 story_bible_snapshot 中重复的开头块
        if outline_guard.strip() and bible_txt.startswith(outline_guard.strip()):
            bible_txt = bible_txt[len(outline_guard.strip()):].strip()
        # 剔除与第 1 节重复的【全书主线】【叙事铁律】【当前卷进度】与系统已注入的【作者禁用词红线】
        cleaned_b_lines: list[str] = []
        skip_prefixes = ("【作者禁用词红线】", "【全书主线】", "【叙事铁律】", "【当前卷进度】", "【目标平台与视角】")
        for bl in bible_txt.splitlines():
            if any(bl.startswith(sp) for sp in skip_prefixes):
                continue
            cleaned_b_lines.append(bl)
        bible_clean = "\n".join(cleaned_b_lines).strip()
    if bible_clean:
        sections.append("【全书活账本（严禁吃设定/死人复活）】\n" + bible_clean)
    else:
        # 无活账本或净空时，从 story_structure 投影出极简业务字段（彻底剔除 project_id/branch_id/hash 等机器列）
        ss = _optional_mapping(context.get("story_structure"))
        ss_lines: list[str] = []
        for cs in _optional_list(ss.get("character_states"))[:14]:
            if isinstance(cs, Mapping):
                en = str(cs.get("entity_name") or cs.get("name") or "").strip()
                attr = str(cs.get("attribute") or "").strip()
                val = str(cs.get("value") if cs.get("value") is not None else "").strip()
                if en and attr and val:
                    ss_lines.append(f"- 状态｜{en}·{attr}：{val[:100]}")
        for rel in _optional_list(ss.get("relationships"))[:10]:
            if isinstance(rel, Mapping):
                fr = str(rel.get("from_name") or rel.get("from_entity_name") or "").strip()
                to = str(rel.get("to_name") or rel.get("to_entity_name") or "").strip()
                rt = str(rel.get("relation_type") or rel.get("type") or "").strip()
                if fr and to:
                    ss_lines.append(f"- 关系｜{fr} → {to}（{rt}）")
        for fs in _optional_list(ss.get("foreshadowing"))[:8]:
            if isinstance(fs, Mapping):
                ft = str(fs.get("text") or fs.get("title") or fs.get("summary") or "").strip()
                if ft:
                    ss_lines.append(f"- 伏笔｜{ft[:110]}")
        if ss_lines:
            sections.append("【活跃人物状态与伏笔账本】\n" + "\n".join(ss_lines))

    # 设定卡与已确认正典记忆（精简投影，杜绝单卡无限膨胀）
    card_limit = 10 if task == "polish" else 14
    card_lines: list[str] = []
    for card in _optional_list(context.get("story_cards"))[:card_limit]:
        if isinstance(card, Mapping):
            cname = str(card.get("name") or card.get("canonical_name") or card.get("title") or "").strip()
            ckind = str(card.get("type") or card.get("kind") or card.get("category") or "").strip()
            cdesc = " ".join(str(card.get("description") or card.get("summary") or "").split())[:220]
            if cname and "开书确诊立项宪章" not in cname:
                card_lines.append(f"- {cname}" + (f"（{ckind}）" if ckind else "") + (f"：{cdesc}" if cdesc else ""))
    if card_lines:
        sections.append("【相关设定卡】\n" + "\n".join(card_lines))

    mem_lines: list[str] = []
    for cm in _optional_list(context.get("confirmed_memory"))[:10]:
        if isinstance(cm, Mapping):
            mn = str(cm.get("name") or cm.get("entity_name") or "").strip()
            mt = " ".join(str(cm.get("note") or cm.get("summary") or cm.get("source_quote") or "").split())[:130]
            if mn or mt:
                mem_lines.append(f"- {mn}：{mt}" if mn else f"- {mt}")
    if mem_lines:
        sections.append("【已确认正典记忆】\n" + "\n".join(mem_lines))

    # 3. 前章衔接原文（原样中文分段，保留所有置顶前章并按章节合并多段摘录）
    prev_blocks: list[str] = []
    seen_prev_ids: set[str] = set()
    raw_prevs = [p for p in _optional_list(context.get("previous_chapters")) if isinstance(p, Mapping)]
    grouped_prevs: dict[str, dict[str, Any]] = {}
    grouped_order: list[str] = []
    # 从 retrieved_chapters 中打捞作者手动置顶的历史章（moyu_context.py 将其写入 retrieved_chapters 并标为 pinned）
    pinned_retrieved = [
        r for r in _optional_list(context.get("retrieved_chapters"))
        if isinstance(r, Mapping) and str(r.get("retrieval_layer") or "") == "pinned"
    ]
    for pch in [*pinned_retrieved, *raw_prevs]:
        pid_c = str(pch.get("id") or pch.get("title") or len(grouped_order))
        pe = str(pch.get("excerpt") or pch.get("body") or "").strip()
        if not pe:
            continue
        is_pin = bool(
            pch.get("pinned")
            or str(pch.get("reason") or "") == "pinned"
            or str(pch.get("retrieval_layer") or "") == "pinned"
        )
        if pid_c not in grouped_prevs:
            grouped_prevs[pid_c] = {"title": str(pch.get("title") or "").strip(), "parts": [pe], "pinned": is_pin}
            grouped_order.append(pid_c)
        else:
            existing_parts = grouped_prevs[pid_c]["parts"]
            if not any(pe in ex for ex in existing_parts):
                existing_parts[:] = [ex for ex in existing_parts if ex not in pe]
                existing_parts.append(pe)
            if is_pin:
                grouped_prevs[pid_c]["pinned"] = True
    pinned_keys = [k for k in grouped_order if grouped_prevs[k]["pinned"]]
    recent_keys = [k for k in grouped_order if not grouped_prevs[k]["pinned"]][-2:]
    selected_prev_keys = list(dict.fromkeys(pinned_keys + recent_keys))
    for pid_c in selected_prev_keys:
        seen_prev_ids.add(pid_c)
        item_p = grouped_prevs[pid_c]
        merged_pe = "\n……\n".join(item_p["parts"])
        pe_cap = 2400 if item_p["pinned"] else 1400
        tail_pe = merged_pe[-pe_cap:] if len(merged_pe) > pe_cap else merged_pe
        pin_tag = "（置顶参考）" if item_p["pinned"] else ""
        prev_blocks.append(f"《{item_p['title']}》{pin_tag}原文衔接：\n{tail_pe}")
    handoff = _optional_mapping(ag.get("previous_handoff"))
    if handoff:
        h_text = str(handoff.get("text") or "").strip()
        h_recap = str(handoff.get("recap") or "").strip()
        h_next = str(handoff.get("next_brief") or "").strip()
        if h_text:
            prev_blocks.append(f"上章交接备忘：{h_text[:280]}")
        elif h_recap or h_next:
            prev_blocks.append(f"上章交接备忘：{h_recap[:160]}" + (f"｜接续要点：{h_next[:160]}" if h_next else ""))
    if task == "continue":
        ret_blocks: list[str] = []
        for rch in _optional_list(context.get("retrieved_chapters")):
            if isinstance(rch, Mapping) and str(rch.get("id") or "") not in seen_prev_ids:
                rt = str(rch.get("title") or "").strip()
                re_txt = str(rch.get("excerpt") or "").strip()[:360]
                if re_txt:
                    ret_blocks.append(f"- 远章回顾《{rt}》：{re_txt}")
                    if len(ret_blocks) >= 4:
                        break
        if ret_blocks:
            prev_blocks.append("\n".join(ret_blocks))
    if prev_blocks:
        sections.append("【前文与上一章衔接（严禁断茬或重复前情）】\n" + "\n\n".join(prev_blocks))

    # 3.5 作者显式选中的参考书技法片段（仅借鉴笔法/节奏，非本书事实）
    ref_blocks: list[str] = []
    for rf in _optional_list(context.get("reference_passages"))[:5]:
        if isinstance(rf, Mapping):
            doc_t = str(rf.get("document_title") or rf.get("filename") or rf.get("source") or "").strip()
            sec_t = str(rf.get("title") or "").strip()
            if doc_t and sec_t and sec_t not in doc_t:
                rt = f"{doc_t} · {sec_t}"[:80]
            else:
                rt = (doc_t or sec_t or "参考书")[:80]
            rtxt = str(rf.get("source_quote") or rf.get("text") or rf.get("quote") or "").strip()[:900]
            if rtxt:
                ref_blocks.append(f"- 来源《{rt}》：\n  {rtxt}")
    if ref_blocks:
        sections.append(
            "【参考书技法片段（仅学习叙述距离、句式呼吸与画面切法，严禁照抄其中人物事件或设定）】\n"
            + "\n".join(ref_blocks)
        )

    # 4. 本章章纲与分场卡
    cur = _optional_mapping(context.get("current_chapter"))
    cplan = _optional_mapping(cur.get("plan"))
    ag_plan = _optional_mapping(ag.get("current_plan"))
    plan_lines: list[str] = []
    ch_title = str(cur.get("title") or "").strip()
    if ch_title:
        plan_lines.append(f"当前章节：《{ch_title}》")
    goal_s = str(cplan.get("chapter_goal") or ag_plan.get("goal") or "").strip()
    if goal_s:
        plan_lines.append(f"本章核心目标：{goal_s[:360]}")
    pov_s = str(cplan.get("pov") or ag_plan.get("pov") or "").strip()
    if pov_s:
        plan_lines.append(f"本章视角：{pov_s[:100]}")
    scene_s = str(cplan.get("scene_plan") or "").strip()
    planned_scenes = _optional_list(ag.get("scenes"))
    if not scene_s and planned_scenes:
        scene_s = "\n".join(
            f"  · {str(sc.get('title') or '').strip()}：{str(sc.get('goal') or '').strip()[:140]}"
            for sc in planned_scenes[:6] if isinstance(sc, Mapping)
        )
    if scene_s:
        plan_lines.append(f"分场安排：\n{scene_s[:700]}")
    hook_s = str(cplan.get("hook") or ag_plan.get("hook") or "").strip()
    if hook_s:
        plan_lines.append(f"预期章末钩子：{hook_s[:220]}")
    fop_s = str(cplan.get("foreshadowing_op") or "").strip()
    if fop_s:
        plan_lines.append(f"伏笔动作：{fop_s[:200]}")
    if plan_lines:
        sections.append("【本章章纲与分场目标】\n" + "\n".join(plan_lines))

    def _cap_prose_keep_tail(raw_txt: str, limit: int = 14000) -> str:
        if len(raw_txt) <= limit:
            return raw_txt
        head_n = 2500
        tail_n = limit - head_n
        omitted = len(raw_txt) - head_n - tail_n
        return f"{raw_txt[:head_n]}\n……（中间省略约 {omitted} 字，以下紧接末尾）……\n{raw_txt[-tail_n:]}"

    # 当前正文或选区已按来源范围通过 fit_budget。再次截掉中段会让模型只看到部分待替换原文。
    body = context.get("body")
    cur_body = body if isinstance(body, str) else str(cur.get("body") or "")
    prev_gen_text = str(context.get("previous_text") or "").strip()
    if task == "polish":
        src_obj = _optional_mapping(context.get("_source"))
        src_quote = str(_optional_mapping(src_obj.get("range")).get("quote") or "").strip()
        full_content = cur.get("full_content")
        if full_content is True:
            has_selection = False
        elif (
            full_content is False
            or bool(cur.get("source_range") or context.get("source_range") or context.get("selection"))
        ):
            has_selection = True
        elif isinstance(full_content, str) and full_content and full_content != cur_body:
            has_selection = True
        else:
            has_selection = bool(src_quote and cur_body and len(src_quote) < len(cur_body) * 0.92)
        if has_selection:
            sections.append(
                "【待润色选区原文（请原地精修以下文字，严禁往后续写新剧情）】\n"
                f"<<<\n{cur_body}\n>>>"
            )
        else:
            sections.append(
                "【待润色当前章全文（请在不篡改既有剧情与设定的前提下全面打磨文笔与节奏）】\n"
                f"<<<\n{cur_body}\n>>>"
            )
    else:
        if cur_body.strip():
            sections.append(
                "【当前章已写正文（请直接紧接末尾最后一句自然续写，严禁重复上方已有句子）】\n"
                f"<<<\n{cur_body}\n>>>"
            )
        elif not prev_gen_text:
            sections.append("【当前章已写正文】（本章尚未落笔，请紧接上章衔接与本章章纲，开篇第一句直接入戏起场）")

    # 5.5 多轮长章续写 / 断点续写前序已生成草稿与本轮字数额度（100% 透传，杜绝第 2+ 轮重写第 1 轮！）
    if prev_gen_text:
        round_raw = context.get("continuation_round")
        if isinstance(round_raw, Mapping):
            round_idx = round_raw.get("round_index")
            round_tag = f"（当前第 {round_idx} 轮接续）" if round_idx else ""
        else:
            round_tag = f"（当前第 {round_raw} 轮接续）" if round_raw else ""
        prev_gen_disp = _cap_prose_keep_tail(prev_gen_text, limit=14000)
        sections.append(
            f"【前序轮次已生成草稿{round_tag}（请直接紧接末尾最后一句自然继续，严禁重复或重写上方内容）】\n"
            f"<<<\n{prev_gen_disp}\n>>>"
        )
    quota_lines: list[str] = []
    if context.get("continuation_requirement"):
        quota_lines.append(str(context["continuation_requirement"]).strip())
    rem_c = context.get("remaining_characters")
    min_c = context.get("min_characters")
    max_c = context.get("max_characters")
    if any(v is not None for v in (rem_c, min_c, max_c)):
        q_parts: list[str] = []
        if rem_c is not None:
            q_parts.append(f"剩余目标约 {rem_c} 字")
        if min_c is not None:
            q_parts.append(f"本轮至少 {min_c} 字")
        if max_c is not None:
            q_parts.append(f"本轮不超过 {max_c} 字")
        quota_lines.append("篇幅配额：" + "，".join(q_parts))
    for hint_key in ("overshoot_hint", "minimum_hint", "stall_retry_hint", "closing_hint"):
        hv = str(context.get(hint_key) or "").strip()
        if hv:
            quota_lines.append(hv)
    if quota_lines:
        sections.append("【本轮续写篇幅与收束要求】\n" + "\n".join(f"- {ql}" for ql in quota_lines))

    # 6. 作者本轮具体要求
    clean_inst = str(instruction or "").strip()
    if clean_inst:
        sections.append(f"【作者本轮具体要求】\n{clean_inst}")
    elif task == "continue":
        sections.append("【写作提示】充分展开当前这一幕的核心动作与交锋，若本章目标尚未演完可自然停在动作悬念处，不必强行草草结案。只输出纯净正文。")
    else:
        sections.append("【润色提示】只返回精修后的纯净正文，不要输出任何修改说明。")

    return "\n\n".join(sections).strip()


def _rewrite_preview_messages(
    preview: dict[str, Any],
    *,
    new_system: str | None = None,
    new_user: str | None = None,
    service: Any = None,
    moyu_provider: Any = None,
    task: str = "",
    config: Mapping[str, Any] | None = None,
    max_tokens: Any = None,
    stream: bool = False,
) -> dict[str, Any]:
    """用 prepare_chat_request 完整重建 payload 与 request_audit（含 request_sha256/messages_sha256/request_bytes），确保三大协议 100% 通过队列冻结校验。"""
    import hashlib as _hl

    sys_txt = preview["system"] if new_system is None else str(new_system)
    usr_txt = preview["user"] if new_user is None else str(new_user)
    new_messages = [
        {"role": "system", "content": sys_txt},
        {"role": "user", "content": usr_txt},
    ]
    preview["system"] = sys_txt
    preview["user"] = usr_txt
    preview["messages"] = new_messages

    if service is not None and moyu_provider is not None and task:
        resolved_cfg = service.ai_task_settings(dict(config) if isinstance(config, Mapping) else service.ai_settings(), task)
        eff_mt = service.ai_output_limit(
            service._UNSET if max_tokens is None else max_tokens,
            resolved_cfg,
            task=task,
        )
        preview_config = (
            resolved_cfg
            if resolved_cfg.get("base_url") and resolved_cfg.get("model")
            else {**resolved_cfg, "base_url": "http://127.0.0.1", "model": "offline"}
        )
        resp_fmt = str((preview.get("contract") or {}).get("response_format") or "text")
        prepared = moyu_provider.prepare_chat_request(
            preview_config,
            new_messages,
            task=task,
            response_format=resp_fmt,
            max_tokens=eff_mt,
            stream=bool(stream),
        )
        preview["request"] = prepared["request_audit"]["payload"]
        preview["request_audit"] = prepared["request_audit"]
    else:
        req = preview.get("request")
        if isinstance(req, dict):
            if isinstance(req.get("messages"), list):
                if "system" in req and isinstance(req.get("system"), str):
                    req["system"] = sys_txt
                    req["messages"] = [{"role": "user", "content": usr_txt}]
                else:
                    req["messages"] = list(new_messages)
            elif "input" in req:
                req["input"] = list(new_messages)

    preview["prompt_chars"] = len(sys_txt) + len(usr_txt)
    preview["estimated_tokens"] = _estimate_mixed_tokens(sys_txt) + _estimate_mixed_tokens(usr_txt)
    preview["prompt_hash"] = (
        service.hash_text(sys_txt + usr_txt)
        if service is not None and callable(getattr(service, "hash_text", None))
        else _hl.sha256((sys_txt + usr_txt).encode("utf-8")).hexdigest()
    )
    return preview


def _neutralize_conflicting_global_suite(
    conn: sqlite3.Connection,
    moyu_prompt_templates: Any,
    system_text: str,
    *,
    task: str,
    charter: Mapping[str, Any] | None,
    only_conflicts: bool = False,
) -> str:
    """若全局表 app_prompt_template 中存在过时脏 pt_suite_* 或明确跨平台冲突套装，替换为中性内置底板；不再盲目撕毁用户适配本书的新套装。"""
    if not system_text or moyu_prompt_templates is None:
        return system_text
    builtins = getattr(moyu_prompt_templates, "BUILTIN_TEMPLATES", None)
    if not isinstance(builtins, Mapping):
        return system_text
    out = system_text
    book_suite_id = str((charter or {}).get("suite_id") or "").strip() if isinstance(charter, Mapping) else ""
    active_global_suite = ""
    try:
        if callable(getattr(moyu_prompt_templates, "detect_active_suite", None)):
            active_global_suite = str(moyu_prompt_templates.detect_active_suite(conn) or "")
    except Exception:
        active_global_suite = ""
    outdated_markers = tuple(
        getattr(
            moyu_prompt_templates,
            "_LEGACY_SUITE_OUTDATED_MARKERS",
            (
                "每段严格控制在 1–3 句",
                "≤ 80 字",
                "每段≤80字",
                "每段 <= 80",
                "单段超100字扣分",
                "超过 100 字的闷长砖墙段",
                "超过 120 字的闷长砖墙段",
                "三拍情绪爽感闭环",
                "数值面板",
                "反派/极品怎么自己撞上枪口",
                "离谱系统提示",
                "旁观者阶梯式震惊反应",
                "强制每段≤80字",
                "必须弹出系统面板",
                "弹出系统面板提示",
            ),
        )
    )
    legacy_ids: set[str] = set()
    try:
        if callable(getattr(moyu_prompt_templates, "list_legacy_suite_templates", None)):
            legacy_ids = {str(x.get("id") or "") for x in moyu_prompt_templates.list_legacy_suite_templates(conn) if x.get("id")}
    except Exception:
        legacy_ids = set()
    identify_fn = getattr(moyu_prompt_templates, "identify_template_suite", None)
    for action in ("ai.system", f"ai.task.{task}"):
        try:
            row = conn.execute(
                "SELECT id, body FROM app_prompt_template WHERE action = ? AND is_builtin = 0 ORDER BY updated_at DESC, rowid DESC LIMIT 1",
                (action,),
            ).fetchone()
        except sqlite3.OperationalError:
            row = None
        if not row:
            continue
        tid = str(row["id"] or "")
        tbody = str(row["body"] or "").strip()
        if not tid.startswith("pt_suite_") or not tbody or tbody not in out:
            continue
        row_suite_id = str(identify_fn(action, tbody) or "") if callable(identify_fn) else ""
        if row_suite_id:
            # 现行合法大师套装永不按正文关键词误杀；仅在切到另一平台/流派且未匹配当前书套系时中和
            should_neutralize = bool(not only_conflicts and book_suite_id and row_suite_id != book_suite_id)
        else:
            has_conflict = (tid in legacy_ids) or any(m in tbody for m in outdated_markers)
            eff_active_suite = active_global_suite
            suite_mismatch = bool(book_suite_id and eff_active_suite and eff_active_suite != book_suite_id)
            should_neutralize = bool(has_conflict or (not only_conflicts and suite_mismatch))
        if should_neutralize:
            b_entry = builtins.get(action)
            neutral = str((b_entry or {}).get("body") or "").strip() if isinstance(b_entry, Mapping) else ""
            if neutral:
                out = out.replace(tbody, neutral, 1)
    return out


@dataclass(frozen=True, slots=True)
class StudioPostRequest:
    """一次请求使用同一个作品、分支和书库连接。"""

    handler: Any
    service: Any
    conn: sqlite3.Connection
    pid: str
    bid: str
    parsed: ParseResult
    data: dict[str, Any]


def install(service: Any) -> None:
    """以幂等方式把 /api/studio/* 路由挂载到 service.Handler，并同步放开全量上下文配额上限。"""
    from . import (
        moyu_agent_settings,
        moyu_context,
        moyu_model_connections,
        moyu_prompt_templates,
        moyu_provider,
        moyu_settings,
        moyu_studio_outline,
        moyu_studio_partner,
        moyu_studio_posts,
        moyu_workspace,
    )

    if isinstance(getattr(service, "CONTEXT_PROFILE_LIMITS", None), dict):
        service.CONTEXT_PROFILE_LIMITS.update(moyu_context.PROFILE_LIMITS)

    # 提升本机 HTTP 监听队列上限（Python 默认仅 5，浏览器并发加载十余个静态资源时易触发内核 SYN 丢包）
    http_server_cls = getattr(service, "ThreadingHTTPServer", None)
    if http_server_cls is not None and int(getattr(http_server_cls, "request_queue_size", 5) or 5) < 128:
        http_server_cls.request_queue_size = 128

    # 幂等装饰 service.ai_context：在不修改 server.py 且不触碰 author_guidance / _material_source 的前提下，
    # 1) 对已配置大窗口模型的作品自动抬升默认 24000 预算防止中长篇直接 400 崩盘；
    # 2) 为正文续写/润色/大纲/审稿分槽挂载「下章防剧透与阶段指南（100%送达）」及「全书活账本」。
    unset = getattr(service, "_UNSET", None)
    orig_ai_context = getattr(service, "ai_context", None)
    if callable(orig_ai_context) and not getattr(orig_ai_context, "_studio_bible_wrapped", False):
        def _wrapped_ai_context(
            conn: sqlite3.Connection,
            chapter_id: Any,
            material_controls: Any = None,
            retrieval_profile: Any = None,
            *,
            instruction: str = "",
            task: str = "continue",
            selection: Any = None,
            reference_selections: Any = unset,
            character_scope: dict[str, list[str]] | None = None,
        ):
            eff_profile = retrieval_profile
            pid_cur = service.project_id()
            bid_cur = service.branch_id()
            sctx_ctx: dict[str, Any] | None = None
            try:
                if pid_cur:
                    sctx_ctx = _read_project_style_context(conn, pid_cur, bid_cur)
                if sctx_ctx and sctx_ctx.get("has_studio_context"):
                    raw_mt = (eff_profile or {}).get("max_tokens") if isinstance(eff_profile, Mapping) else None
                    # 仅当调用方未传或仍为旧默认 24000 时，按当前模型真实上下文窗口自动升档（绝不触碰测试显式传入的 4000 等低预算）
                    if raw_mt is None or int(raw_mt) == 24000:
                        try:
                            cfg_now = service.ai_task_settings(service.ai_settings(conn), task)
                            caps = moyu_provider.resolve_model_capabilities(
                                str(cfg_now.get("model") or ""),
                                base_url=str(cfg_now.get("base_url") or ""),
                            )
                            model_ctx = int((caps or {}).get("context_window") or 0)
                            if model_ctx >= 64000:
                                lifted = min(256000, max(32000, int(model_ctx * 0.65)))
                                eff_profile = dict(eff_profile) if isinstance(eff_profile, Mapping) else {}
                                eff_profile["max_tokens"] = lifted
                        except Exception:
                            pass
            except Exception:
                pass
            result = orig_ai_context(
                conn,
                chapter_id,
                material_controls,
                eff_profile,
                instruction=instruction,
                task=task,
                selection=selection,
                reference_selections=reference_selections,
                **({"character_scope": character_scope} if character_scope is not None else {}),
            )
            if not isinstance(result, (tuple, list)) or len(result) != 2:
                raise TypeError("创作上下文缺少资料或章节，已停止生成。")
            context, chapter = result
            if not isinstance(context, dict) or (chapter is not None and not isinstance(chapter, Mapping)):
                raise TypeError("创作上下文的资料或章节格式无效，已停止生成。")
            if (
                task in {"continue", "polish", "outline", "scene", "brainstorm", "semantic_review", "check"}
                and isinstance(context.get("context_budget"), dict)
            ):
                try:
                    meta = context["context_budget"]
                    allowance = int(meta.get("max_context_utf8_bytes") or 0)
                    reserve_bytes = int(meta.get("prompt_reserve_bytes") or 1800)
                    cur_bytes = int(meta.get("estimated_utf8_bytes") or 0)
                    slack = allowance - cur_bytes - 140
                    cur_ord = None
                    cur_cid = str((chapter or {}).get("id") or chapter_id or "") or None
                    if cur_cid:
                        cur_ord = _active_chapter_ordinal_map(conn, pid_cur, bid_cur).get(cur_cid)
                    # 无论 slack 是否充裕，先构建「下章防剧透 + 当前阶段配速 + 本卷目标锚点与指南」存入隐藏键 _studio_outline_guard，保障 100% 送达
                    outline_guard_lines: list[str] = []
                    try:
                        all_chs_guard = service.chapter_rows(conn)
                        cur_ch_full = next((x for x in all_chs_guard if str(x.get("id") or "") == str(cur_cid or "")), chapter)
                        bp_guard = moyu_workspace.blueprint_row(conn, pid_cur, bid_cur).get("blueprint") or {}
                        og = moyu_studio_outline.build_chapter_anti_spoiler_and_guide(
                            conn, pid_cur, bid_cur, cur_ch_full, all_chs_guard, bp_guard
                        )
                        nb = og.get("next_chapter_boundary")
                        if isinstance(nb, Mapping) and (nb.get("title") or nb.get("goal")):
                            outline_guard_lines.append(
                                f"【下一章防剧透红线（绝对禁写区）】下章《{nb.get('title') or ''}》规划：{str(nb.get('goal') or '')[:200]}。"
                                "本章严禁提前写穿下一章剧情或抢跑下章突破/会面；大纲边界优先级高于凑字数。"
                            )
                        csg = og.get("current_stage_guidance")
                        if isinstance(csg, Mapping) and csg.get("stage_name"):
                            st_rng = csg.get("chapter_range") or [1, 10]
                            st_snap = "；".join((csg.get("target_entity_snapshot") or [])[:4])
                            outline_guard_lines.append(
                                f"【当前阶段配速（第 {csg.get('stage_index')}/{csg.get('total_stages')} 阶段 · 第{st_rng[0]}-{st_rng[1]}章）】"
                                f"{csg.get('stage_name')}：{str(csg.get('overview') or '')[:200]}"
                                + (f"｜本阶段末状态收束：{st_snap[:160]}" if st_snap else "")
                            )
                        vta = og.get("volume_target_anchor")
                        if isinstance(vta, Mapping):
                            is_final_stg = bool(
                                not csg
                                or csg.get("is_final_stage")
                                or int(csg.get("total_stages") or 1) <= 1
                                or int(csg.get("stage_index") or 1) >= int(csg.get("total_stages") or 1)
                            )
                            vta_parts: list[str] = []
                            if vta.get("main_target"):
                                vta_parts.append(f"主线目标：{str(vta['main_target'])[:200]}")
                            if is_final_stg:
                                if vta.get("climax_goal"):
                                    vta_parts.append(f"卷末高潮：{str(vta['climax_goal'])[:160]}")
                                vta_snaps = [str(s).strip() for s in (vta.get("target_entity_snapshot") or [])[:4] if str(s).strip()]
                                if vta_snaps:
                                    vta_parts.append("卷末红线快照：" + "；".join(vta_snaps)[:200])
                            else:
                                vta_parts.append("当前非末阶段，卷末高潮与末态快照已按防剧透红线暂封存防提前写穿")
                            if vta_parts:
                                outline_guard_lines.append("【本卷主线与卷末红线】" + "｜".join(vta_parts))
                        vwg = str(og.get("volume_writing_guide") or "").strip()
                        if vwg:
                            if len(vwg) > 900 and "【负向文风禁令】" in vwg:
                                idx_ban = vwg.rfind("【负向文风禁令】")
                                ban_tail = vwg[idx_ban:].strip()[:240]
                                vwg_fit = (vwg[:max(200, 900 - len(ban_tail) - 1)].rstrip() + "\n" + ban_tail)[:900]
                            else:
                                vwg_fit = vwg[:900]
                            outline_guard_lines.append("【本卷写作指南】\n" + vwg_fit)
                    except Exception:
                        outline_guard_lines = []
                    guard_block = "\n".join(outline_guard_lines).strip()
                    if guard_block:
                        context["_studio_outline_guard"] = guard_block

                    snap = _build_story_bible_snapshot(
                        conn, service, pid_cur, bid_cur,
                        current_chapter_id=cur_cid, current_ordinal=cur_ord, allow_future=False,
                        selection=moyu_studio_memory.LedgerSelection.from_context(context),
                    )
                    if slack >= 180:
                        # 仅当项目真实存在活账本或阶段/防剧透指南时才挂载，空项目零侵入
                        has_real_ledger = bool(
                            snap.get("platform")
                            or snap.get("character_states")
                            or snap.get("relationships")
                            or snap.get("timeline")
                            or snap.get("open_foreshadowing")
                            or snap.get("recent_recaps")
                            or snap.get("obsidian_chain")
                            or snap.get("voice_banned_words")
                            or outline_guard_lines
                        )
                        if has_real_ledger:
                            cap_bytes = 9600 if allowance >= 40000 else 4400
                            if slack < 420:
                                max_bible_bytes = max(160, min(slack - 60, 1200))
                            else:
                                max_bible_bytes = min(int(slack * 0.65), cap_bytes)
                            # 分槽配额：先留给活账本至少 55% 空间，杜绝本卷指南反向切光生死/伏笔账本
                            if guard_block:
                                guard_cap = int(max_bible_bytes * 0.45)
                                g_fit = guard_block
                                if len(g_fit.encode("utf-8")) > max(180, guard_cap):
                                    g_fit = g_fit.encode("utf-8")[:max(180, guard_cap) - 3].decode("utf-8", "ignore") + "…"
                                ledger_budget = max(180, max_bible_bytes - len(g_fit.encode("utf-8")) - 16)
                                ledger_txt = _format_story_bible_text(snap, max_chars=max(80, ledger_budget // 3))
                                bible_txt = (g_fit + "\n\n" + ledger_txt).strip() if ledger_txt else g_fit
                            else:
                                bible_txt = _format_story_bible_text(snap, max_chars=max(80, max_bible_bytes // 3))
                            while bible_txt and len(bible_txt.encode("utf-8")) > max_bible_bytes:
                                next_len = max(48, int(len(bible_txt) * 0.82))
                                if next_len >= len(bible_txt):
                                    break
                                bible_txt = bible_txt[:next_len] + "…"
                            if bible_txt:
                                hidden_keys = {k: context.pop(k) for k in list(context.keys()) if str(k).startswith("_")}
                                old_meta_tuple = (
                                    meta.get("estimated_chars"),
                                    meta.get("estimated_tokens"),
                                    meta.get("estimated_utf8_bytes"),
                                )
                                try:
                                    attached = False
                                    for _shrink in range(4):
                                        context["story_bible_snapshot"] = bible_txt
                                        for _ in range(6):
                                            encoded = json.dumps(context, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
                                            sz = len(encoded.encode("utf-8"))
                                            prev_t = (meta.get("estimated_chars"), meta.get("estimated_tokens"), meta.get("estimated_utf8_bytes"))
                                            meta["estimated_chars"] = len(encoded)
                                            meta["estimated_tokens"] = sz + reserve_bytes
                                            meta["estimated_utf8_bytes"] = sz
                                            if prev_t == (meta["estimated_chars"], meta["estimated_tokens"], meta["estimated_utf8_bytes"]):
                                                break
                                        if int(meta.get("estimated_utf8_bytes") or 0) <= allowance:
                                            attached = True
                                            break
                                        if len(bible_txt) <= 80:
                                            break
                                        bible_txt = bible_txt[:max(60, int(len(bible_txt) * 0.7))] + "…"
                                    if not attached:
                                        context.pop("story_bible_snapshot", None)
                                        meta["estimated_chars"], meta["estimated_tokens"], meta["estimated_utf8_bytes"] = old_meta_tuple
                                except Exception:
                                    context.pop("story_bible_snapshot", None)
                                    meta["estimated_chars"], meta["estimated_tokens"], meta["estimated_utf8_bytes"] = old_meta_tuple
                                finally:
                                    context.update(hidden_keys)
                    if snap.get("pins"):
                        context["_studio_memory_report"] = moyu_studio_memory.pin_report(
                            snap["pins"], context.get("story_bible_snapshot", ""),
                        )
                except Exception:
                    pass
            return context, chapter

        _wrapped_ai_context._studio_bible_wrapped = True  # type: ignore[attr-defined]
        service.ai_context = _wrapped_ai_context

    # 幂等装饰 service.ai_task_settings：仅当当前作品已配置文风档案、立项宪章或作品平台档案且开启智能温度时，
    # 按模型家族 × 协议安全矩阵为正文续写（continue）与润色（polish）自动应用流派推荐发散度，
    # 并为仍停在旧默认 3000 的正文输出上限自动升档防思考模型腰斩正文。
    _ALL_STUDIO_AI_TASKS = frozenset({
        "continue", "polish", "outline", "scene", "brainstorm",
        "check", "semantic_review", "summary", "chapter_analysis",
    })
    _NON_PROSE_DEFAULT_TEMP = {
        "check": 0.25, "semantic_review": 0.30, "summary": 0.25, "chapter_analysis": 0.25,
        "outline": 0.55, "scene": 0.55, "brainstorm": 0.65,
    }
    orig_ai_task_settings = getattr(service, "ai_task_settings", None)
    if callable(orig_ai_task_settings) and not getattr(orig_ai_task_settings, "_studio_style_temp_wrapped", False):
        def _wrapped_ai_task_settings(config: dict[str, Any], task: str) -> dict[str, Any]:
            resolved = orig_ai_task_settings(config, task)
            if not isinstance(resolved, dict):
                raise TypeError("模型任务配置格式无效，已停止生成。")
            if task in _ALL_STUDIO_AI_TASKS:
                try:
                    pid_cur = service.project_id()
                    bid_cur = service.branch_id()
                    if pid_cur:
                        with _db_session(service) as conn:
                            sctx = _read_project_style_context(conn, pid_cur, bid_cur)
                        if sctx["has_studio_context"]:
                            from . import moyu_studio_style
                            model_name = str(resolved.get("model") or "")
                            proto_name = str(resolved.get("api_protocol") or "chat_completions").strip().lower()
                            fam = moyu_studio_style._detect_model_family(model_name, proto_name)
                            is_pure_reasoning = fam in {"openai_reasoning", "deepseek_reasoning"}

                            strip_keys: set[str] = set()
                            if proto_name == "responses":
                                strip_keys = {"presence_penalty", "frequency_penalty", "seed", "stop", "thinking"}
                            elif proto_name == "anthropic_messages":
                                strip_keys = {"presence_penalty", "frequency_penalty", "seed", "stop", "thinking", "reasoning_effort"}
                            elif proto_name == "chat_completions" and (
                                is_pure_reasoning
                                or fam in {"gemini", "claude"}
                                or not moyu_studio_style._supports_chat_thinking_switch(model_name, fam)
                            ):
                                strip_keys = {"thinking", "reasoning_effort"}
                            if is_pure_reasoning:
                                strip_keys |= {"temperature", "top_p", "frequency_penalty", "presence_penalty"}
                            elif fam in {"claude", "gemini", "deepseek_thinking"}:
                                strip_keys |= {"frequency_penalty"}

                            resolved = dict(resolved)
                            raw_params_map = resolved.get("parameters") or {}
                            clean_params_map = {
                                k: v for k, v in raw_params_map.items() if k not in strip_keys
                            } if isinstance(raw_params_map, Mapping) else {}
                            raw_tp_map = resolved.get("task_parameters") or {}
                            clean_tp_map = {str(tk): dict(tv) for tk, tv in raw_tp_map.items() if isinstance(tv, Mapping)} if isinstance(raw_tp_map, Mapping) else {}
                            clean_task_tp = {k: v for k, v in (clean_tp_map.get(task) or {}).items() if k not in strip_keys}

                            if (proto_name == "anthropic_messages" or fam == "claude") and not is_pure_reasoning:
                                if isinstance(clean_params_map.get("temperature"), (int, float)):
                                    clean_params_map["temperature"] = max(0.0, min(1.0, float(clean_params_map["temperature"])))
                                if isinstance(clean_task_tp.get("temperature"), (int, float)):
                                    clean_task_tp["temperature"] = max(0.0, min(1.0, float(clean_task_tp["temperature"])))

                            if is_pure_reasoning:
                                resolved.pop("temperature", None)
                                resolved["_omit_default_temperature"] = True
                            else:
                                g_t = clean_params_map.get("temperature")
                                is_g_065 = isinstance(g_t, (int, float)) and not isinstance(g_t, bool) and abs(float(g_t) - 0.65) < 1e-6
                                has_top_p = (clean_params_map.get("top_p") is not None) or (clean_task_tp.get("top_p") is not None)
                                has_task_temp = ("temperature" in clean_task_tp) and (clean_task_tp.get("temperature") is not None)
                                if fam == "claude" and has_top_p and not has_task_temp and (g_t is None or is_g_065):
                                    clean_params_map.pop("temperature", None)
                                    resolved.pop("temperature", None)
                                    resolved["_omit_default_temperature"] = True
                                elif not has_task_temp and bool((sctx.get("voice_profile") or {}).get("auto_temp_enabled", True)):
                                    if task in {"continue", "polish"}:
                                        overrides = moyu_studio_style.resolve_task_sampling_overrides(
                                            task=task,
                                            api_protocol=proto_name,
                                            voice_profile=sctx["voice_profile"],
                                            platform=sctx["platform"],
                                            genre=sctx["genre"],
                                            channel=sctx["channel"],
                                            summary=sctx["summary"],
                                            tags=sctx["tags"],
                                            model=model_name,
                                            existing_params=clean_params_map,
                                        )
                                        if overrides:
                                            for ok_k, ok_v in overrides.items():
                                                if ok_k not in clean_task_tp:
                                                    clean_task_tp[ok_k] = ok_v
                                    else:
                                        want_t = _NON_PROSE_DEFAULT_TEMP[task]
                                        if g_t is None or (is_g_065 and want_t < 0.65):
                                            clean_params_map.pop("temperature", None)
                                            sampled_np = moyu_studio_style.resolve_safe_sampling_params(
                                                task=task,
                                                raw_temp=want_t,
                                                raw_fp=0.0,
                                                api_protocol=proto_name,
                                                model=model_name,
                                                existing_params={**clean_params_map, **clean_task_tp},
                                            )
                                            for ok_k, ok_v in sampled_np.items():
                                                if ok_k not in clean_task_tp:
                                                    clean_task_tp[ok_k] = ok_v

                            resolved["parameters"] = clean_params_map
                            if clean_task_tp or task in clean_tp_map:
                                clean_tp_map[task] = clean_task_tp
                            resolved["task_parameters"] = clean_tp_map

                            # 若正文任务未设专属 max_tokens 且仍停在旧默认 3000，按模型家族升档防思考模型截断；
                            # 同时按当前模型真实最大输出上限做安全钳制，防止切到 8192 输出模型时沿用 64000 触发 HTTP 400
                            tmt_map = dict(resolved.get("task_max_tokens") or {})
                            if task in {"continue", "polish"} and task not in tmt_map and int(resolved.get("max_tokens") or 0) == 3000:
                                safe_mt = 16384 if fam in {"openai_reasoning", "deepseek_reasoning", "deepseek_thinking"} else 8192
                                resolved["max_tokens"] = safe_mt
                            if model_name:
                                caps_out = moyu_provider.resolve_model_capabilities(
                                    model_name,
                                    base_url=str(resolved.get("base_url") or ""),
                                )
                                cap_max_out = int((caps_out or {}).get("max_output_tokens") or 0)
                                if cap_max_out >= 1024:
                                    cur_mt = int(resolved.get("max_tokens") or 0)
                                    if cur_mt > cap_max_out:
                                        resolved["max_tokens"] = cap_max_out
                                    if task in tmt_map and int(tmt_map.get(task) or 0) > cap_max_out:
                                        tmt_map[task] = cap_max_out
                                        resolved["task_max_tokens"] = tmt_map
                except Exception:
                    pass
            return resolved

        _wrapped_ai_task_settings._studio_style_temp_wrapped = True  # type: ignore[attr-defined]
        service.ai_task_settings = _wrapped_ai_task_settings

    # 幂等装饰 service.ai_prompt_preview：
    # 1) 按项目独立注入立项红线宪章、平台×流派专属文风与网文人味儿双层约束（写审同源 + chapter_analysis防谎言）；
    # 2) 中和全局表里残留的过时/跨平台 pt_suite_* 套装冲突；
    # 3) 对 Studio 作品的 continue/polish 执行「编辑递稿纸」自然排版投影，彻底消除压缩 JSON 与 8.5KB context_budget 噪音；
    # （对无宪章、无文风且无平台档案的既有项目/锁死基准测试保持 100% 零侵入）。
    orig_ai_prompt_preview = getattr(service, "ai_prompt_preview", None)
    if callable(orig_ai_prompt_preview) and not getattr(orig_ai_prompt_preview, "_studio_charter_wrapped", False):
        def _wrapped_ai_prompt_preview(
            task: str,
            context: dict[str, Any],
            instruction: str,
            response_format: str | None = None,
            max_tokens: Any = unset,
            config: dict[str, Any] | None = None,
            stream: bool = False,
        ) -> dict[str, Any]:
            eff_config = config
            sctx_now: dict[str, Any] | None = None
            outline_guard_txt = str(context.get("_studio_outline_guard") or "").strip() if isinstance(context, Mapping) else ""
            if task in {"continue", "polish", "outline", "scene", "brainstorm", "semantic_review", "check", "chapter_analysis", "summary"}:
                try:
                    pid_cur = service.project_id()
                    bid_cur = service.branch_id()
                    if pid_cur:
                        with _db_session(service) as conn:
                            sctx_now = _read_project_style_context(conn, pid_cur, bid_cur)
                        charter = sctx_now["charter"]
                        extra_directives: list[str] = []
                        if task == "summary":
                            pass
                        elif task == "chapter_analysis":
                            if sctx_now["has_studio_context"]:
                                extra_directives.append(
                                    "【章后记忆提炼铁律（防谎言污染与槽位分裂）】\n"
                                    "1. 严格区分「旁白已发生的客观事实」与「人物台词中的谎言、吹牛、条件假设、威胁、梦境或回忆」：后者严禁当作已确认客观状态写入账本。\n"
                                    "2. 仅增量提取本章真实新增或发生变更的事实与状态，未变化的背景不要重复提取。\n"
                                    "3. 人物状态属性名严格归一使用：生死状态 / 伤势状态 / 当前境界 / 当前位置 / 持有物品/能力 / 身份/阵营，避免自造近义属性名。"
                                )
                        else:
                            directive = _build_charter_runtime_directive(
                                charter,
                                task=task,
                                moyu_prompt_templates=moyu_prompt_templates,
                            )
                            if directive:
                                extra_directives.append(directive)
                            if task in {"continue", "polish", "scene", "semantic_review", "check"} and sctx_now["has_studio_context"]:
                                from . import moyu_studio_style
                                p_mode = _detect_polish_submode(instruction) if task == "polish" else ""
                                style_dir = moyu_studio_style.build_writing_style_directive(
                                    task=task,
                                    voice_profile=sctx_now["voice_profile"],
                                    platform=sctx_now["platform"],
                                    genre=sctx_now["genre"],
                                    channel=sctx_now["channel"],
                                    summary=sctx_now["summary"],
                                    tags=sctx_now["tags"],
                                    polish_mode=p_mode,
                                )
                                if style_dir:
                                    extra_directives.append(style_dir)
                            snap_str = str(context.get("story_bible_snapshot") or "") if isinstance(context, Mapping) else ""
                            if snap_str.strip():
                                extra_directives.append(
                                    "【全书活账本强制遵从】请优先严格遵守上下文中的人物实时状态、关系网、时间线、未回收伏笔与作者置顶铁律，严禁吃设定或前后矛盾。"
                                )
                            if outline_guard_txt or "【下一章防剧透红线" in snap_str or "【本卷写作指南】" in snap_str:
                                extra_directives.append(
                                    "【下章边界与事实零外延】大纲边界优先级高于凑字数，严禁提前写穿下一章剧情或抢跑未排入本章的突破与相遇；已确认设定未给出的具体街道方位、建筑楼层或隐藏熟人关系严禁凭空脑补，缺省空间用中性词自然过渡。"
                                )
                                # 若因预算紧张未能附入 story_bible_snapshot，则直接把精简防剧透红线注入 system 兜底 100% 送达
                                if outline_guard_txt and "【下一章防剧透红线" not in snap_str and task in {"continue", "polish", "semantic_review", "check"}:
                                    extra_directives.append(outline_guard_txt[:420])
                        if extra_directives:
                            base_cfg = dict(config) if isinstance(config, Mapping) else dict(service.ai_settings())
                            styles = dict(base_cfg.get("styles") or {}) if isinstance(base_cfg.get("styles"), Mapping) else {}
                            existing_inst = str(styles.get("instructions") or "").strip()
                            for d_item in extra_directives:
                                marker = (
                                    "本书开书确诊红线宪章"
                                    if "本书开书确诊红线宪章" in d_item
                                    else (
                                        "本书专属文风"
                                        if "本书专属文风" in d_item
                                        else (
                                            "章后记忆提炼铁律"
                                            if "章后记忆提炼铁律" in d_item
                                            else ("下章边界与事实零外延" if "下章边界与事实零外延" in d_item else "全书活账本强制遵从")
                                        )
                                    )
                                )
                                if marker not in existing_inst:
                                    existing_inst = (existing_inst + "\n\n" + d_item).strip() if existing_inst else d_item
                            styles["instructions"] = existing_inst
                            base_cfg["styles"] = styles
                            eff_config = base_cfg
                except Exception:
                    eff_config = config
            preview = orig_ai_prompt_preview(
                task,
                context,
                instruction,
                response_format=response_format,
                max_tokens=max_tokens,
                config=eff_config,
                stream=stream,
            )
            # 发送前净化：1) 对全站（含老书/普通书）中和过时脏 pt_suite_*，对 Studio 书进一步中和跨平台冲突套装；
            # 2) 对 Studio 作品的 continue/polish 切换自然排版「编辑递稿纸」（含带参考书场景），消除 48KB 压缩 JSON 噪音。
            if not isinstance(preview, dict):
                raise TypeError("提示词预览格式无效，已停止生成。")
            try:
                new_sys = None
                new_usr = None
                is_studio = bool(sctx_now and sctx_now.get("has_studio_context"))
                if task in {"continue", "polish", "scene", "outline", "semantic_review", "check", "brainstorm", "chapter_analysis", "summary"}:
                    with _db_session(service) as conn:
                        cleaned_sys = _neutralize_conflicting_global_suite(
                            conn,
                            moyu_prompt_templates,
                            str(preview.get("system") or ""),
                            task=task,
                            charter=(sctx_now or {}).get("charter") if is_studio else None,
                            only_conflicts=(not is_studio),
                        )
                    if cleaned_sys != str(preview.get("system") or ""):
                        new_sys = cleaned_sys
                is_json_contract = str((preview.get("contract") or {}).get("response_format") or "text") == "json"
                _ms_dep = context.get("_material_source") if isinstance(context, Mapping) else None
                has_ref_material = isinstance(context, Mapping) and (
                    bool(context.get("reference_passages"))
                    or (
                        isinstance(_ms_dep, Mapping)
                        and any(isinstance(d, Mapping) and d.get("kind") == "reference_section" for d in (_ms_dep.get("dependencies") or []))
                    )
                )
                if is_studio and task in {"continue", "polish"} and isinstance(context, Mapping) and not is_json_contract and not has_ref_material:
                    new_usr = _render_editor_manuscript_prompt(
                        context,
                        instruction,
                        task=task,
                        outline_guard=outline_guard_txt,
                    )
                if new_sys is not None or new_usr is not None:
                    _rewrite_preview_messages(
                        preview,
                        new_system=new_sys,
                        new_user=new_usr,
                        service=service,
                        moyu_provider=moyu_provider,
                        task=task,
                        config=eff_config,
                        max_tokens=max_tokens,
                        stream=stream,
                    )
            except Exception:
                pass
            if context.get("_studio_memory_report"):
                preview["memory_report"] = context["_studio_memory_report"]
            return preview

        _wrapped_ai_prompt_preview._studio_charter_wrapped = True  # type: ignore[attr-defined]
        service.ai_prompt_preview = _wrapped_ai_prompt_preview

    handler_cls = service.Handler
    if getattr(handler_cls, "_studio_ext_installed", False):
        return

    orig_do_get = handler_cls.do_GET
    orig_do_post = handler_cls.do_POST
    orig_do_delete = handler_cls.do_DELETE

    _web_update_lock = threading.Lock()
    _web_update_generation = 0
    _web_update_committed = 0
    _web_update_cache: dict[str, Any] = {
        "etag": "",
        "payload": None,
        "checked_at": "",
        "error": "",
    }
    _web_releases_url = "https://github.com/z19910928-afk/MoyuAINovelCreation/releases"
    _web_latest_api = "https://api.github.com/repos/z19910928-afk/MoyuAINovelCreation/releases/latest"

    def _read_local_app_version() -> str:
        from pathlib import Path

        pkg = Path(__file__).resolve().parents[1] / "package.json"
        try:
            data = json.loads(pkg.read_text(encoding="utf-8"))
            ver = str(data.get("version") or "").strip()
            if re.fullmatch(r"\d+\.\d+\.\d+", ver):
                return ver
        except Exception:
            pass
        return "0.1.16"

    def _parse_semver_tuple(raw: str) -> tuple[int, int, int] | None:
        m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", str(raw or "").strip())
        if not m:
            return None
        return (int(m.group(1)), int(m.group(2)), int(m.group(3)))

    def _build_web_update_status() -> dict[str, Any]:
        cur = _read_local_app_version()
        with _web_update_lock:
            cached = _web_update_cache.get("payload")
            err_msg = str(_web_update_cache.get("error") or "")
            checked_at = str(_web_update_cache.get("checked_at") or "")
        res: dict[str, Any] = {
            "desktop": False,
            "supported": True,
            "packaged": False,
            "can_self_update": False,
            "self_update_block_reason": "web-mode",
            "current_version": cur,
            "state": "error" if err_msg else "idle",
            "latest_version": "",
            "latest_tag": "",
            "release_url": _web_releases_url,
            "release_notes": "",
            "published_at": "",
            "checked_at": checked_at,
            "auto_check_enabled": False,
            "auto_download_enabled": False,
            "error": err_msg,
        }
        if isinstance(cached, dict):
            tag = str(cached.get("tag_name") or "").strip()
            v_latest = _parse_semver_tuple(tag)
            v_cur = _parse_semver_tuple(cur)
            html_url = str(cached.get("html_url") or "")
            if not html_url.startswith("https://github.com/z19910928-afk/MoyuAINovelCreation/releases"):
                html_url = _web_releases_url
            res["latest_tag"] = tag
            res["latest_version"] = ".".join(str(x) for x in v_latest) if v_latest else tag.lstrip("v")
            res["release_url"] = html_url
            res["release_notes"] = str(cached.get("body") or "")[:1200]
            res["published_at"] = str(cached.get("published_at") or "")
            # 可以显示上次读到的版本，但不能用它推断本次失败的检查已经成功。
            if not err_msg and v_latest and v_cur:
                res["state"] = "available" if v_latest > v_cur else "up-to-date"
        return res

    def _run_web_update_check() -> dict[str, Any]:
        import urllib.error
        import urllib.request

        # 多个窗口可同时检查。等待外部回复时不占锁，旧回复不能回退已完成的新检查。
        nonlocal _web_update_generation, _web_update_committed
        with _web_update_lock:
            _web_update_generation += 1
            generation = _web_update_generation
            result = dict(_web_update_cache)
        cur = _read_local_app_version()
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": f"Moyu-Web/{cur}",
        }
        if result.get("etag") and result.get("payload"):
            headers["If-None-Match"] = str(result["etag"])
        req = urllib.request.Request(_web_latest_api, headers=headers, method="GET")
        revalidated = False
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                raw = resp.read(256 * 1024).decode("utf-8", errors="replace")
                payload = json.loads(raw)
                release_tag = payload.get("tag_name") if isinstance(payload, dict) else None
                if not isinstance(release_tag, str) or not _parse_semver_tuple(release_tag):
                    raise ValueError("invalid release version")
                result["etag"] = resp.headers.get("ETag") or resp.headers.get("etag") or ""
                result["payload"] = payload
                result["error"] = ""
                result["checked_at"] = service.now()
        except urllib.error.HTTPError as exc:
            if exc.code == 304 and result.get("etag") and isinstance(result.get("payload"), dict):
                revalidated = True
                result["error"] = ""
                result["checked_at"] = service.now()
            elif exc.code in (403, 429):
                result["error"] = "GitHub 接口请求较频繁，请稍后重试，或直接打开发布页查看。"
            elif exc.code == 404:
                result["error"] = "GitHub 仓库暂无正式发布版本。"
            else:
                result["error"] = f"连接 GitHub 失败（HTTP {exc.code}），请检查网络后重试。"
        except Exception:
            result["error"] = "未能连接到 GitHub 获取版本信息，请检查网络后重试。"

        with _web_update_lock:
            if generation > _web_update_committed:
                _web_update_committed = generation
                if result["error"]:
                    # 等待期间另一窗可能已经确认新版本，失败时只更新错误提示。
                    _web_update_cache["error"] = result["error"]
                elif revalidated:
                    # 304 未返回新内容。等待期间另一窗口可能已换用新版的内容和标识。
                    _web_update_cache.update(error="", checked_at=result["checked_at"])
                else:
                    _web_update_cache.update(result)
        return _build_web_update_status()

    @service.scoped_request
    def _handle_studio_get(self: Any) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/studio/app-update/status":
            return self.send_json(200, _build_web_update_status())
        if parsed.path == "/api/studio/partner/prefs":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    pid = service.project_id()
                    bid = service.branch_id()
                    return self.send_json(200, {
                        "ok": True,
                        "prefs": moyu_studio_partner.read_partner_prefs(conn, pid, bid),
                        "models": moyu_studio_partner.list_partner_models(
                            conn, pid, moyu_model_connections, is_synthetic_cfg=_is_synthetic_test_config
                        ),
                        "capabilities": moyu_studio_partner.partner_capabilities(),
                        "has_named_connections": bool(
                            (moyu_model_connections._payload(conn, pid) or {}).get("connections")
                        ),
                    })
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/partner/proposals":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    pid = service.project_id()
                    bid = service.branch_id()
                    qs = parse_qs(parsed.query)
                    sid = (qs.get("session_id") or [""])[0].strip()
                    return self.send_json(
                        200,
                        moyu_studio_partner.list_session_partner_bundle(conn, pid, bid, sid),
                    )
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/outline/meta":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    pid = service.project_id()
                    bid = service.branch_id()
                    return self.send_json(200, {"ok": True, **moyu_studio_outline.read_outline_meta(conn, pid, bid)})
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/outline/chapter-quickview":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    pid = service.project_id()
                    bid = service.branch_id()
                    qs = parse_qs(parsed.query)
                    cid = (qs.get("chapter_id") or [""])[0].strip()
                    return self.send_json(
                        200,
                        moyu_studio_outline.build_chapter_outline_quickview(conn, pid, bid, cid, service),
                    )
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/wiki/graph":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    pid = service.project_id()
                    bid = service.branch_id()
                    qs = parse_qs(parsed.query)
                    cur_cid = (qs.get("chapter_id") or [""])[0].strip() or None
                    seed_q = (qs.get("seed") or [""])[0].strip()[:400]
                    graph = _build_obsidian_wiki_graph(
                        conn, service, pid, bid,
                        current_chapter_id=cur_cid,
                        seed_text=seed_q,
                        allow_future=True,
                    )
                    return self.send_json(200, {"ok": True, **graph})
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/wiki/note":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    pid = service.project_id()
                    bid = service.branch_id()
                    qs = parse_qs(parsed.query)
                    want_id = (qs.get("id") or [""])[0].strip()
                    want_title = (qs.get("title") or [""])[0].strip()
                    graph = _build_obsidian_wiki_graph(conn, service, pid, bid, allow_future=True)
                    picked = None
                    if want_id:
                        picked = next((n for n in graph["nodes"] if n["id"] == want_id), None)
                    if picked is None and want_title:
                        low = want_title.lower()
                        picked = next(
                            (n for n in graph["nodes"] if n["title"].lower() == low or any(a.lower() == low for a in (n.get("aliases") or []))),
                            None,
                        )
                    if picked is None:
                        return self.send_json(404, {"error": "未找到对应的记忆中枢笔记"})
                    return self.send_json(200, {"ok": True, "note": picked, "stats": graph["stats"]})
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/voice-profile":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    pid = service.project_id()
                    bid = service.branch_id()
                    from . import moyu_studio_style
                    sctx = _read_project_style_context(conn, pid, bid)
                    eff_preset, is_auto = moyu_studio_style.resolve_effective_preset(
                        sctx["voice_profile"],
                        platform=sctx["platform"],
                        genre=sctx["genre"],
                        channel=sctx["channel"],
                        summary=sctx["summary"],
                        tags=sctx["tags"],
                    )
                    catalog = moyu_studio_style.public_style_catalog(
                        platform=sctx["platform"],
                        genre=sctx["genre"],
                        channel=sctx["channel"],
                        summary=sctx["summary"],
                        tags=sctx["tags"],
                    )
                    return self.send_json(200, {
                        "ok": True,
                        "voice_profile": sctx["voice_profile"],
                        "effective_preset_id": eff_preset["id"],
                        "is_auto_recommended": is_auto,
                        "book_platform": sctx["platform"],
                        "book_genre": sctx["genre"],
                        "book_channel": sctx["channel"],
                        "catalog": catalog,
                    })
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/role-routing":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    pid = service.project_id()
                    # 三项读取必须来自同一份书库快照，避免把旧分工和新连接版本拼在一起。
                    if not conn.in_transaction:
                        conn.execute("BEGIN")
                    payload = moyu_model_connections._payload(conn, pid)
                    pub = moyu_settings.public_settings(conn, pid)
                    routing = _read_role_routing(conn, pid, payload)
                    connections = [
                        {
                            "id": c.get("id", ""),
                            "name": c.get("name") or c.get("model") or "",
                            "model": c.get("model") or "",
                            "provider": c.get("provider") or "openai_compatible",
                            "verified": c.get("verified") is True,
                            "revision": c.get("revision", 0),
                        }
                        for c in (pub.get("connections") or [])
                        if isinstance(c, dict)
                    ]
                    return self.send_json(200, {
                        "ok": True,
                        "supports_agent_preconditions": True,
                        "role_routing": routing,
                        "default_connection_id": pub.get("default_connection_id") or "",
                        "default_model": pub.get("model") or "",
                        "connections": connections,
                    })
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/model-capabilities":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    pid = service.project_id()
                    pub = moyu_settings.public_settings(conn, pid)
                    return self.send_json(200, {
                        "model_capabilities": pub.get("model_capabilities") or {},
                        "parameters": pub.get("parameters") or {},
                        "retrieval_profile_limits": {
                            key: [low, None if high == float("inf") else high]
                            for key, (low, high) in moyu_context.PROFILE_LIMITS.items()
                        },
                    })
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/conception/catalog":
            try:
                qs = parse_qs(parsed.query)
                req_plat = str((qs.get("platform") or [""])[0] or "").strip().lower()
                ranked_matrix, ranked_gf_lib, trend_meta = _build_ranked_genre_catalog(service, platform_id=req_plat)
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    pid = service.project_id()
                    payload = moyu_model_connections._payload(conn, pid)
                    role_routing = _read_role_routing(conn, pid, payload)
                    editor_cfg = _resolve_role_runtime_config(
                        conn, pid, payload,
                        role_routing.get("editor_connection_id", ""),
                        "brainstorm", moyu_model_connections,
                    )
                    # 目录与其旧值校验标识必须来自同一份读快照。
                    if not conn.in_transaction:
                        conn.execute("BEGIN")
                    workshop = moyu_prompt_templates.prompt_workshop_catalog(conn)
                    workshop_suites = workshop.get("suites")
                    if not isinstance(workshop_suites, list):
                        raise TypeError("提示词套装目录格式无效。")
                    saved_prompts = _read_saved_conception_prompts(conn, moyu_prompt_templates)
                    shared_summary = _build_shared_model_summary(conn, service, pid, moyu_settings)
                    from . import moyu_studio_style as _msty_cat
                    return self.send_json(200, {
                        "ok": True,
                        "presets": CONCEPTION_PROMPT_PRESETS,
                        "craft_chips": CONCEPTION_CRAFT_CHIPS,
                        "seed_ideas": CONCEPTION_SEED_IDEAS,
                        "style_presets": [
                            {
                                "id": p["id"],
                                "name": p["name"],
                                "badge": p.get("badge", ""),
                                "master_vibe": p.get("master_vibe", ""),
                                "platform": p.get("platform", ""),
                                "platforms": list(p.get("platforms") or []),
                                "summary": p.get("summary", ""),
                                "rhythm_rule": p.get("rhythm_rule", ""),
                                "recommended_temperature": p.get("recommended_temperature", 1.2),
                            }
                            for p in _msty_cat.STYLE_PRESETS
                            if p.get("id") != "custom_sample_only"
                        ],
                        "genre_matrix": ranked_matrix,
                        "golden_finger_library": ranked_gf_lib,
                        "trend_radar_meta": trend_meta,
                        "channel_guardrails": {
                            k: {
                                "id": v["id"],
                                "label": v["label"],
                                "short_label": v["short_label"],
                                "tones": v["tones"],
                                "forbidden_tropes": v["forbidden_tropes"],
                            }
                            for k, v in CHANNEL_GUARDRAILS.items()
                        },
                        "saved_prompts": saved_prompts,
                        "prompt_revision": moyu_prompt_templates.prompt_revision(conn),
                        "active_suite_id": workshop.get("active_suite_id"),
                        "workshop_suites": [
                            {
                                "id": s["id"],
                                "name": s["name"],
                                "badge": s["badge"],
                                "channel": s["channel"],
                                "summary": s["summary"],
                            }
                            for s in workshop_suites
                        ],
                        "planner_model": {
                            "configured": bool(editor_cfg and editor_cfg.get("model") and editor_cfg.get("base_url")),
                            "model": str((editor_cfg or {}).get("model") or ""),
                            "name": str((editor_cfg or {}).get("name") or (editor_cfg or {}).get("model") or ""),
                            "dedicated": bool(role_routing.get("editor_connection_id")),
                        },
                        "shared_models": {
                            "has_shared_models": shared_summary["has_shared_models"],
                            "current_project_configured": shared_summary["current_project_configured"],
                            "source_project_id": shared_summary["source_project_id"],
                            "source_project_title": shared_summary["source_project_title"],
                            "verified_count": shared_summary["verified_count"],
                            "default_model": shared_summary["default_model"],
                            "default_connection_name": shared_summary["default_connection_name"],
                        },
                    })
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/prompt-workshop/catalog":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    return self.send_json(200, moyu_prompt_templates.prompt_workshop_catalog(conn))
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/prompt-workshop/export":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    return self.send_json(200, moyu_prompt_templates.export_custom_pack(conn))
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/ai-activity":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    pid = service.project_id()
                    qs = parse_qs(parsed.query)
                    scope = str((qs.get("scope") or ["project"])[0] or "project").strip().lower()
                    lim_raw = (qs.get("limit") or ["30"])[0]
                    try:
                        lim_val = int(lim_raw)
                    except (TypeError, ValueError):
                        lim_val = 30
                    return self.send_json(200, _build_studio_ai_activity(conn, pid, scope=scope, limit=lim_val))
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/ai-trace/recent":
            try:
                qs = parse_qs(parsed.query)
                pid = (qs.get("project_id") or [""])[0].strip() or str(self.headers.get("X-Moyu-Project") or "").strip() or "default-project"
                bid = (qs.get("branch_id") or [""])[0].strip() or str(self.headers.get("X-Moyu-Branch") or "").strip() or "main"
                try:
                    lim = int((qs.get("limit") or ["20"])[0])
                except (TypeError, ValueError):
                    lim = 20
                return self.send_json(200, {
                    "ok": True,
                    "project_id": pid,
                    "branch_id": bid,
                    "traces": moyu_trace.TRACE_HUB.recent(pid, bid, limit=max(1, min(lim, 30))),
                })
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/ai-trace/stream":
            qs = parse_qs(parsed.query)
            pid = (qs.get("project_id") or [""])[0].strip() or str(self.headers.get("X-Moyu-Project") or "").strip() or service.project_id()
            bid = (qs.get("branch_id") or [""])[0].strip() or str(self.headers.get("X-Moyu-Branch") or "").strip() or service.branch_id()
            try:
                if hasattr(self, "connection") and self.connection is not None:
                    self.connection.settimeout(12.0)
            except OSError:
                pass
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "close")
            self.end_headers()
            q_sub, unsub = moyu_trace.TRACE_HUB.subscribe(pid, bid)
            try:
                snap = {
                    "project_id": pid,
                    "branch_id": bid,
                    "traces": moyu_trace.TRACE_HUB.recent(pid, bid, limit=20),
                }
                self.wfile.write(("event: snapshot\ndata: " + json.dumps(snap, ensure_ascii=False) + "\n\n").encode("utf-8"))
                self.wfile.flush()
                deadline = time.monotonic() + 120.0
                last_ping = time.monotonic()
                while time.monotonic() < deadline and not moyu_trace.TRACE_HUB.is_shutting_down():
                    try:
                        item = q_sub.get(timeout=0.35)
                    except queue.Empty:
                        if time.monotonic() - last_ping >= 15.0:
                            self.wfile.write(b": keepalive\n\n")
                            self.wfile.flush()
                            last_ping = time.monotonic()
                        continue
                    ev = item.get("event")
                    if ev == "shutdown":
                        break
                    self.wfile.write(
                        ("event: " + str(ev) + "\ndata: " + json.dumps(item.get("data") or {}, ensure_ascii=False) + "\n\n").encode("utf-8")
                    )
                    self.wfile.flush()
                    last_ping = time.monotonic()
                if not moyu_trace.TRACE_HUB.is_shutting_down():
                    self.wfile.write(b"event: reconnect\ndata: {}\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                unsub()
            return
        if parsed.path == "/api/studio/model-connections/shared-summary":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    pid = service.project_id()
                    return self.send_json(200, _build_shared_model_summary(conn, service, pid, moyu_settings))
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/projects/hub":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    projects = _enriched_project_rows(conn, service)
                    summary = _build_projects_hub_summary(projects)
                    return self.send_json(200, {
                        "projects": projects,
                        "summary": summary,
                    })
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path != "/api/studio/recycle-bin":
            return self.send_json(404, {"error": "studio endpoint not found"})
        try:
            with _db_session(service) as conn:
                self._transaction_conn = conn
                _ensure_studio_db_ready(service, conn)
                pid = service.project_id()
                bid = service.branch_id()
                service.workspace.ensure_character_counter(conn)
                deleted_rows = conn.execute(
                    "SELECT n.id, n.title, d.deleted_at, d.reason, "
                    "moyu_editor_chars(r.canonical_text) characters "
                    "FROM app_deleted_node d "
                    "JOIN document_node n ON n.id = d.chapter_id "
                    "LEFT JOIN document_revision r ON r.id = ("
                    "  SELECT rr.id FROM document_revision rr WHERE rr.document_node_id = n.id AND rr.branch_id = n.branch_id "
                    "  ORDER BY rr.rowid DESC LIMIT 1"
                    ") "
                    "WHERE n.project_id = ? AND n.branch_id = ? AND n.kind = 'chapter' "
                    "ORDER BY d.deleted_at DESC, n.rowid DESC",
                    (pid, bid),
                ).fetchall()
                record_rows = conn.execute(
                    "SELECT id, kind, canonical_name, aliases_json "
                    "FROM entity WHERE project_id = ? AND status = 'archived' "
                    "ORDER BY rowid DESC",
                    (pid,),
                ).fetchall()
                archived_records = []
                for row in record_rows:
                    try:
                        aliases = json.loads(row["aliases_json"] or "[]")
                    except json.JSONDecodeError:
                        aliases = []
                    archived_records.append({
                        "id": row["id"],
                        "type": row["kind"],
                        "name": row["canonical_name"],
                        "aliases": aliases if isinstance(aliases, list) else [],
                    })
                archived_projects = [
                    {
                        "id": item["id"],
                        "title": item["title"],
                        "genre": item.get("genre", ""),
                        "updated_at": item.get("updated_at", ""),
                    }
                    for item in service.workspace.project_headers(conn)
                    if item.get("archived")
                ]
                return self.send_json(200, {
                    "deleted_chapters": [dict(r) for r in deleted_rows],
                    "archived_records": archived_records,
                    "archived_projects": archived_projects,
                })
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

    def _send_partner_stream(self: Any, pid: str, bid: str, data: dict[str, Any], cancel_ev: threading.Event) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Connection", "close")
        self.end_headers()
        done_ev = threading.Event()
        write_lock = threading.Lock()
        try:
            if hasattr(self, "connection") and self.connection is not None:
                self.connection.settimeout(15.0)
        except OSError:
            pass

        def _emit_sse(ev_name: str, payload: dict[str, Any]) -> None:
            if cancel_ev.is_set():
                return
            try:
                raw = ("event: " + str(ev_name) + "\ndata: " + json.dumps(payload, ensure_ascii=False) + "\n\n").encode("utf-8")
                with write_lock:
                    self.wfile.write(raw)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                cancel_ev.set()

        def _keepalive_loop() -> None:
            interval = 0.2 if isinstance(cancel_ev, _BrowserStreamStop) else 12.0
            next_ping = time.monotonic() + 12.0
            while not done_ev.wait(interval):
                if cancel_ev.is_set():
                    return
                if time.monotonic() < next_ping:
                    continue
                next_ping = time.monotonic() + 12.0
                try:
                    with write_lock:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    cancel_ev.set()
                    return

        ka_thread = threading.Thread(target=_keepalive_loop, daemon=True)
        ka_thread.start()

        def _short_db() -> Any:
            return _db_session(service)

        try:
            moyu_studio_partner.stream_partner_turn(
                db_session_factory=_short_db,
                service=service,
                moyu_provider=moyu_provider,
                moyu_model_connections=moyu_model_connections,
                resolve_role_cfg=_resolve_role_runtime_config,
                read_role_routing=_read_role_routing,
                is_synthetic_cfg=_is_synthetic_test_config,
                pid=pid,
                bid=bid,
                data=data,
                emit=_emit_sse,
                cancel_event=cancel_ev,
            )
        except Exception as exc:
            _emit_sse("error", {"error": str(exc)})
        finally:
            done_ev.set()
            try:
                ka_thread.join(timeout=1.0)
            except Exception:
                pass

    @service.scoped_request
    def _handle_studio_post(self: Any) -> None:
        if not self.csrf_ok():
            return self.send_json(403, {"error": "cross-site request blocked"})
        parsed = urlparse(self.path)
        if parsed.path == "/api/studio/app-update/check":
            return self.send_json(200, _run_web_update_check())
        try:
            data = self.read_json()
        except (ValueError, json.JSONDecodeError) as exc:
            return self.send_json(400, {"error": str(exc)})

        if parsed.path in ("/api/studio/partner/stream-turn", "/api/studio/partner/cancel-turn"):
            if not isinstance(data, dict):
                return self.send_json(400, {"error": "参数必须为 JSON 对象"})
            pid, bid = service.project_id(), service.branch_id()
            if parsed.path.endswith("/cancel-turn"):
                early = data.get("before_headers", False)
                if not isinstance(early, bool) or "session_id" not in data:
                    return self.send_json(400, {"error": "停止请求缺少原会话或等待状态有误。"})
                key = moyu_studio_partner.partner_stream_key(service, pid, bid, data)
                return self.send_json(200, moyu_studio_partner.cancel_partner_stream(key, before_headers=early))
            stream_key = None
            if data.get("request_id"):
                stream_key = moyu_studio_partner.partner_stream_key(service, pid, bid, data)
            connection = getattr(self, "connection", None)
            stop = None
            if data.get("stop_on_disconnect") is True and isinstance(connection, socket.socket):
                stop = _BrowserStreamStop(connection)
            with moyu_studio_partner.register_partner_stream(stream_key, event=stop) as cancel_ev:
                if cancel_ev.is_set():
                    return self.send_json(409, {"error": "本次回复已提前停止。"})
                return _send_partner_stream(self, pid, bid, data, cancel_ev)

        try:
            with _db_session(service) as conn:
                self._transaction_conn = conn
                _ensure_studio_db_ready(service, conn)
                service.ensure_seed(conn)
                pid = service.project_id()
                bid = service.branch_id()

                action = moyu_studio_posts.resolve(parsed.path)
                if action is not None:
                    return action(StudioPostRequest(self, service, conn, pid, bid, parsed, data))
                return self.send_json(404, {"error": "studio endpoint not found"})
        except (moyu_book_edits.PreviewConflict, moyu_prompt_templates.PromptTemplateConflict) as exc:
            return self.send_json(409, {"error": str(exc)})
        except LookupError as exc:
            return self.send_json(404, {"error": str(exc)})
        except sqlite3.IntegrityError as exc:
            return self.send_json(409, {"error": str(exc)})
        except moyu_quota.DailyLimitReached as exc:
            return self.send_json(429, {"error": str(exc)})
        except ValueError as exc:
            return self.send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

    @service.scoped_request
    def _handle_studio_delete(self: Any) -> None:
        if not self.csrf_ok():
            return self.send_json(403, {"error": "cross-site request blocked"})
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/studio/partner/sessions/"):
            sid = parsed.path[len("/api/studio/partner/sessions/"):].strip("/")
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    res = moyu_studio_partner.delete_partner_session(conn, service.project_id(), service.branch_id(), sid)
                    return self.send_json(200, res)
            except LookupError as exc:
                return self.send_json(404, {"error": str(exc)})
            except ValueError as exc:
                return self.send_json(409, {"error": str(exc)})
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path.startswith("/api/studio/partner/turns/"):
            tid = parsed.path[len("/api/studio/partner/turns/"):].strip("/")
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    service.ensure_seed(conn)
                    res = moyu_studio_partner.delete_partner_turn(conn, service.project_id(), service.branch_id(), tid)
                    return self.send_json(200, res)
            except LookupError as exc:
                return self.send_json(404, {"error": str(exc)})
            except ValueError as exc:
                return self.send_json(409, {"error": str(exc)})
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        prefix = "/api/studio/projects/"
        if not parsed.path.startswith(prefix):
            return self.send_json(404, {"error": "studio endpoint not found"})
        try:
            pid = service.checked_id(parsed.path[len(prefix):].strip("/"), "project id")
            data = self.read_json()
            if data.get("confirm_delete") is not True:
                raise ValueError("请显式确认后再彻底删除作品")
            force_delete = data.get("force_delete") is True
            with _db_session(service) as conn:
                self._transaction_conn = conn
                _ensure_studio_db_ready(service, conn)
                service.ensure_seed(conn)
                if not force_delete and pid == service.project_id():
                    raise ValueError("当前正在打开的作品不能清理，请先切换并归档该作品")
                # 接续作品、最后一书的判断及模型迁移必须使用同一份已锁定的书架。
                conn.commit()
                conn.execute("BEGIN IMMEDIATE")
                projects = service.workspace.project_headers(conn)
                target = next((item for item in projects if item["id"] == pid), None)
                if target is None:
                    return self.send_json(404, {"error": "作品不存在或已删除"})
                if not force_delete and not target.get("archived"):
                    raise ValueError("为防止误删，请先在书架将该作品「归档」，再执行彻底清理")
                if not force_delete and len(projects) <= 1:
                    raise ValueError("至少需要保留一部作品")
                remaining = [item for item in projects if item["id"] != pid]
                next_proj = (
                    next((r for r in remaining if not r.get("archived")), remaining[0])
                    if remaining
                    else None
                )
                scope = service.workspace.resolve_scope(conn, pid)
                destination = str(next_proj["id"]) if next_proj else service.PROJECT_ID
                with service.workspace.use_scope(*scope), _track_purge_keys(conn, destination, moyu_settings) as created:
                    preserve_self_models = _retain_model_library(
                        conn, pid, destination, not remaining,
                        moyu_settings, moyu_model_connections, moyu_agent_settings, created,
                    )

                    # 遵守不可变账本契约：软删除该书章节、归档设定卡、清除作用域内配置，并追加不可变清理事件。
                    deleted_old_refs = _collect_project_credential_refs(conn, pid, moyu_settings) if not preserve_self_models else set()
                    now_ts = service.now()
                    if not target.get("archived"):
                        conn.execute(
                            "INSERT INTO app_workspace VALUES(?, 1, ?, ?) "
                            "ON CONFLICT(project_id) DO UPDATE SET archived = 1, updated_at = excluded.updated_at",
                            (pid, now_ts, now_ts),
                        )
                    active_chapters = conn.execute(
                        "SELECT id FROM document_node WHERE project_id = ? AND kind = 'chapter' "
                        "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = document_node.id)",
                        (pid,),
                    ).fetchall()
                    for row in active_chapters:
                        conn.execute(
                            "INSERT OR IGNORE INTO app_deleted_node(chapter_id, deleted_at, reason) VALUES(?, ?, ?)",
                            (row["id"], now_ts, "project purged by author"),
                        )
                    conn.execute("UPDATE entity SET status = 'archived' WHERE project_id = ?", (pid,))
                    conn.execute("UPDATE app_plot_item SET archived = 1 WHERE project_id = ?", (pid,))
                    if not preserve_self_models:
                        conn.execute("DELETE FROM app_model_settings WHERE project_id = ?", (pid,))
                        conn.execute("DELETE FROM app_agent_connection WHERE project_id = ?", (pid,))
                    for studio_tbl in (
                        "app_studio_project_profile",
                        *(
                            ()
                            if preserve_self_models
                            else ("app_studio_role_routing", "app_studio_editorial_policy")
                        ),
                        "app_studio_voice_profile",
                        "app_studio_wiki_note",
                        *moyu_studio_outline.OUTLINE_TABLES,
                        *moyu_studio_partner.PARTNER_TABLES,
                    ):
                        conn.execute(f"DELETE FROM {studio_tbl} WHERE project_id = ?", (pid,))
                    head_row = conn.execute("SELECT head_revision FROM branch WHERE id = ?", (scope[1],)).fetchone()
                    service.append_event(
                        conn, pid, "project.purged",
                        {"title": target.get("title", ""), "reason": "archived project purged by author"},
                        head_row[0] if head_row else None,
                    )
                    conn.commit()
                    if deleted_old_refs:
                        _delete_unused_project_credential_files(conn, pid, deleted_old_refs, moyu_settings)
                return self.send_json(200, {
                    "deleted": pid,
                    "remaining_count": len(remaining),
                    "next_project_id": str(next_proj["id"]) if next_proj else "",
                    "next_branch_id": str(next_proj.get("branch_id") or "main") if next_proj else "",
                })
        except ValueError as exc:
            return self.send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

    def _resolve_live_default_scope() -> tuple[str, str] | None:
        try:
            with _db_session(service) as conn:
                purged = conn.execute(
                    "SELECT 1 FROM event_log WHERE project_id = ? AND event_type = 'project.purged' LIMIT 1",
                    (service.PROJECT_ID,),
                ).fetchone()
                if purged is None:
                    return None
                rows = service.workspace.project_headers(conn)
                if not rows:
                    return None
                picked = next((r for r in rows if not r.get("archived")), rows[0])
                return (str(picked["id"]), str(picked.get("branch_id") or ""))
        except Exception:
            return None

    def _maybe_redirect_purged_default_headers(handler: Any) -> None:
        """若默认项目已被作者彻底清理且请求未显式指定 X-Moyu-Project，自动指向首个存活项目，避免前端写入已清理 ID 陷入 404 死循环。"""
        if handler.headers.get("X-Moyu-Project"):
            return
        live = _resolve_live_default_scope()
        if not live:
            return
        live_pid, live_bid = live
        try:
            del handler.headers["X-Moyu-Project"]
            handler.headers["X-Moyu-Project"] = live_pid
            cur_branch = (handler.headers.get("X-Moyu-Branch") or "").strip()
            if live_bid and (not cur_branch or cur_branch == service.BRANCH_ID):
                del handler.headers["X-Moyu-Branch"]
                handler.headers["X-Moyu-Branch"] = live_bid
        except Exception:
            pass

    def _serve_unscoped_projects_hub(handler: Any) -> None:
        try:
            with _db_session(service) as conn:
                handler._transaction_conn = conn
                _ensure_studio_db_ready(service, conn)
                if conn.execute("SELECT 1 FROM project LIMIT 1").fetchone() is None:
                    service.ensure_seed(conn)
                projects = _enriched_project_rows(conn, service)
                summary = _build_projects_hub_summary(projects)
                return handler.send_json(200, {
                    "projects": projects,
                    "summary": summary,
                })
        except Exception as exc:
            return handler.send_json(500, {"error": str(exc)})

    def _db_all_projects_purged(conn: sqlite3.Connection) -> bool:
        try:
            has_any = conn.execute("SELECT 1 FROM project LIMIT 1").fetchone()
            if has_any is None:
                return False
            return conn.execute(
                "SELECT 1 FROM project p WHERE NOT EXISTS ("
                "SELECT 1 FROM event_log e WHERE e.project_id=p.id AND e.event_type='project.purged'"
                ") LIMIT 1"
            ).fetchone() is None
        except Exception:
            return False

    _EMPTY_WORKSPACE_SAFE_PREFIXES = (
        "/api/import/",
        "/api/backups/import/",
        "/api/studio/app-update/",
        "/api/studio/conception/",
        "/api/studio/model-connections/",
        "/api/studio/model-capabilities",
        "/api/studio/role-routing",
        "/api/studio/ai-trace/",
        "/api/agent-chat/settings",
        "/api/ai/",
    )

    @service.scoped_request
    def _serve_compact_ai_queue(handler: Any) -> None:
        parsed_q = urlparse(handler.path)
        query = parse_qs(parsed_q.query)
        status_filter = (query.get("status") or [""])[0]
        if status_filter and status_filter not in {"queued", "running", "success", "failed", "canceled"}:
            return handler.send_json(400, {"error": "invalid queue status"})
        try:
            limit = min(max(int((query.get("limit") or ["50"])[0]), 1), 200)
        except (TypeError, ValueError):
            return handler.send_json(400, {"error": "limit must be an integer"})
        pid = service.project_id()
        bid = service.branch_id()
        with _db_session(service) as conn:
            handler._transaction_conn = conn
            service.begin_workspace_read(conn)
            where = "project_id=? AND branch_id=?" + (" AND status=?" if status_filter else "")
            params: list[Any] = [pid, bid] + ([status_filter] if status_filter else []) + [limit]
            rows = conn.execute(
                f"SELECT id,project_id,branch_id,ai_run_id,task,chapter_id,response_format,max_tokens,"
                f"status,attempt,retry_of,cancel_requested,error,result_json,created_at,started_at,"
                f"finished_at,updated_at,context_json FROM app_ai_job WHERE {where} "
                f"ORDER BY created_at DESC LIMIT ?",
                params,
            ).fetchall()
            counts = {
                row["status"]: row["count"]
                for row in conn.execute(
                    "SELECT status,COUNT(*) count FROM app_ai_job WHERE project_id=? AND branch_id=? GROUP BY status",
                    (pid, bid),
                )
            }
            run_ids = [row["ai_run_id"] for row in rows if row["ai_run_id"]]
            progress_map = service.continuation_progress(conn, run_ids)
            decisions: dict[str, str] = {}
            if run_ids:
                ph = ",".join("?" for _ in run_ids)
                for dr in conn.execute(
                    f"SELECT id, author_decision FROM ai_run WHERE project_id=? AND branch_id=? AND id IN ({ph})",
                    [pid, bid, *run_ids],
                ).fetchall():
                    decisions[str(dr["id"])] = str(dr["author_decision"] or "pending")
            jobs_out: list[dict[str, Any]] = []
            for idx, row in enumerate(rows):
                rid = str(row["ai_run_id"] or "")
                dec = decisions.get(rid, "pending")
                keep_full = (
                    idx < 8
                    or str(row["status"] or "") in {"queued", "running"}
                    or dec not in {"accepted", "rejected"}
                )
                if keep_full:
                    jobs_out.append(service.ai_job_public(row, include_result=True, conn=conn, progress=progress_map))
                else:
                    item = service.ai_job_public(row, include_result=False, conn=conn, progress=progress_map)
                    raw_res = row["result_json"]
                    compact_res: dict[str, Any] = {"compact_omitted": True}
                    if raw_res:
                        try:
                            full_res = json.loads(raw_res)
                            if isinstance(full_res, dict):
                                raw_txt = full_res.get("text")
                                compact_res = {
                                    "mode": full_res.get("mode"),
                                    "task": full_res.get("task") or row["task"],
                                    "completion_state": full_res.get("completion_state"),
                                    "billing_state": full_res.get("billing_state"),
                                    "returned_model": full_res.get("returned_model"),
                                    "usage": full_res.get("usage"),
                                    "chars": len(raw_txt) if isinstance(raw_txt, str) else 0,
                                    "compact_omitted": True,
                                }
                        except Exception:
                            pass
                    item["result"] = compact_res
                    jobs_out.append(item)
            return handler.send_json(200, {"jobs": jobs_out, "counts": counts})

    @service.scoped_request
    def _serve_live_ai_run_stream(handler: Any) -> Any:
        path = urlparse(handler.path).path
        run_id_raw = path[len("/api/ai/runs/"):-len("/stream")].rstrip("/")
        run_id = service.checked_id(run_id_raw, "AI run id")
        pid = service.project_id()
        bid = service.branch_id()
        query = parse_qs(urlparse(handler.path).query)
        raw_after = (query.get("after_seq") or [None])[0]
        if raw_after is None:
            raw_after = handler.headers.get("Last-Event-ID") or "0"
        try:
            after_seq = int(raw_after)
        except (TypeError, ValueError):
            return handler.send_json(400, {"error": "after_seq must be an integer"})
        if after_seq < 0:
            after_seq = 0
        with _db_session(service) as conn:
            service.ensure_seed(conn)
            run = conn.execute(
                "SELECT id,status,error FROM ai_run WHERE id=? AND project_id=? AND branch_id=?",
                (run_id, pid, bid),
            ).fetchone()
            if run is None:
                return handler.send_json(404, {"error": "AI run not found"})
            if str(run["status"] or "") not in {"queued", "running"}:
                return "REPLAY"
        handler.finish_transaction(200)
        try:
            handler.connection.settimeout(15.0)
        except Exception:
            pass
        handler.send_response(200)
        handler.send_header("Content-Type", "text/event-stream; charset=utf-8")
        handler.send_header("Cache-Control", "no-cache")
        handler.send_header("Connection", "close")
        handler.end_headers()

        def emit(event: str, payload: Any, sequence: int | None = None) -> None:
            if sequence is not None:
                handler.wfile.write(f"id: {sequence}\n".encode("ascii"))
            handler.wfile.write(("event: " + event + "\ndata: " + service.json_text(payload) + "\n\n").encode("utf-8"))
            handler.wfile.flush()

        deadline = time.monotonic() + 240.0
        last_seq = after_seq
        last_emit_mono = time.monotonic()
        idle_sleep = 0.1
        try:
            emit("run", {"ai_run_id": run_id, "streaming": "provider_live_ledger", "after_seq": last_seq})
            while time.monotonic() < deadline:
                with _db_session(service) as check:
                    run_row = check.execute(
                        "SELECT status,error FROM ai_run WHERE id=? AND project_id=? AND branch_id=?",
                        (run_id, pid, bid),
                    ).fetchone()
                    chunks = check.execute(
                        "SELECT seq,text FROM app_ai_chunk WHERE ai_run_id=? AND project_id=? AND branch_id=? AND seq>? ORDER BY seq LIMIT 2000",
                        (run_id, pid, bid, last_seq),
                    ).fetchall()
                if chunks:
                    for chunk in chunks:
                        last_seq = chunk["seq"]
                        emit("delta", {"ai_run_id": run_id, "seq": last_seq, "text": chunk["text"], "replayable": True}, last_seq)
                    last_emit_mono = time.monotonic()
                    idle_sleep = 0.1
                    if len(chunks) >= 2000:
                        continue
                if not run_row or str(run_row["status"] or "") not in {"queued", "running"}:
                    with _db_session(service) as check_job:
                        job_row = check_job.execute(
                            "SELECT result_json FROM app_ai_job WHERE ai_run_id=? AND project_id=? AND branch_id=?",
                            (run_id, pid, bid),
                        ).fetchone()
                    result = service._json_object(job_row["result_json"], {}) if job_row else {}
                    emit(
                        "done",
                        {
                            **result,
                            "ai_run_id": run_id,
                            "status": run_row["status"] if run_row else "failed",
                            "error": run_row["error"] if run_row else "任务不存在",
                            "last_seq": last_seq,
                        },
                    )
                    return "DONE"
                now_mono = time.monotonic()
                if now_mono - last_emit_mono >= 5.0:
                    handler.wfile.write(b": keepalive\n\n")
                    handler.wfile.flush()
                    last_emit_mono = now_mono
                time.sleep(idle_sleep)
                idle_sleep = min(0.25, idle_sleep + 0.05)
            emit("reconnect", {"ai_run_id": run_id, "last_seq": last_seq, "resume": f"/api/ai/runs/{run_id}/stream"})
            return "DONE"
        except (BrokenPipeError, ConnectionResetError, OSError):
            return "DONE"

    def _strip_purged_scope_if_empty_workspace(handler: Any, path: str) -> None:
        if not handler.headers.get("X-Moyu-Project"):
            return
        if path != "/api/projects" and not any(path.startswith(p) for p in _EMPTY_WORKSPACE_SAFE_PREFIXES):
            return
        try:
            with _db_session(service) as conn:
                if not _db_all_projects_purged(conn):
                    return
            del handler.headers["X-Moyu-Project"]
            if handler.headers.get("X-Moyu-Branch"):
                del handler.headers["X-Moyu-Branch"]
        except Exception:
            pass

    def wrapped_do_get(self: Any) -> None:
        path = urlparse(self.path).path
        if path == "/api/studio/app-update/status":
            return self.send_json(200, _build_web_update_status())
        if path == "/api/studio/projects/hub":
            return _serve_unscoped_projects_hub(self)
        if path in {"/api/projects", "/api/state", "/api/writing-inbox"}:
            try:
                with _db_session(service) as conn:
                    if _db_all_projects_purged(conn):
                        if path == "/api/projects":
                            return self.send_json(200, {"projects": []})
                        if path == "/api/writing-inbox":
                            query = parse_qs(urlparse(self.path).query, keep_blank_values=True)
                            raw_kind = str((query.get("kind") or ["all"])[0] or "all").strip() or "all"
                            try:
                                limit_val = int((query.get("limit") or ["25"])[0])
                                if limit_val < 1:
                                    limit_val = 25
                            except (TypeError, ValueError):
                                limit_val = 25
                            try:
                                offset_val = int((query.get("offset") or ["0"])[0])
                                if offset_val < 0:
                                    offset_val = 0
                            except (TypeError, ValueError):
                                offset_val = 0
                            req_proj = str(self.headers.get("X-Moyu-Project") or "").strip() or "default-project"
                            req_br = str(self.headers.get("X-Moyu-Branch") or "").strip() or "main"
                            return self.send_json(200, {
                                "project_id": req_proj,
                                "branch_id": req_br,
                                "read_only": True,
                                "kind": raw_kind,
                                "counts": {"agent": 0, "queue": 0, "analysis": 0, "review": 0},
                                "total": 0,
                                "total_all": 0,
                                "limit": limit_val,
                                "offset": offset_val,
                                "has_more": False,
                                "items": [],
                            })
                        if not (self.headers.get("X-Moyu-Project") or "").strip():
                            req_br = str(self.headers.get("X-Moyu-Branch") or "").strip() or "main"
                            return self.send_json(200, {
                                "empty_workspace": True,
                                "project": {
                                    "id": "",
                                    "title": "暂无写作项目",
                                    "summary": "",
                                    "genre": "",
                                    "goal": 50000,
                                    "book_status": "writing",
                                },
                                "branch_id": req_br,
                                "branches": [],
                                "version": 0,
                                "head_revision": "",
                                "chapters": [],
                                "records": [],
                                "memory": [],
                                "plot": {"setup": [], "develop": [], "payoff": []},
                            })
            except Exception:
                pass
        if path.startswith("/api/"):
            _maybe_redirect_purged_default_headers(self)
            _strip_purged_scope_if_empty_workspace(self, path)
        if path == "/api/ai/queue":
            q_params = parse_qs(urlparse(self.path).query)
            if (q_params.get("compact") or [""])[0] == "1":
                return _serve_compact_ai_queue(self)
        if path.startswith("/api/ai/runs/") and path.endswith("/stream"):
            run_tail = path[len("/api/ai/runs/"):-len("/stream")].rstrip("/")
            if run_tail and "/" not in run_tail:
                outcome = _serve_live_ai_run_stream(self)
                if outcome != "REPLAY":
                    return
        if path.startswith("/api/studio/"):
            return _handle_studio_get(self)
        return orig_do_get(self)

    _BACKUP_IMPORT_PATHS = {
        "/api/backups/import/preview",
        "/api/backups/import/apply",
        "/api/backups/import/cancel",
        "/api/backups/import/status",
    }

    def _retired_backup_scope(
        conn: sqlite3.Connection, handler: Any, path: str, is_empty: bool,
    ) -> dict[str, str] | None:
        # 已清理的作品不能再写入。仅按原有作品与分支确认旧记录或关闭当时的临时预览。
        if path not in {"/api/backups/import/status", "/api/backups/import/cancel"}:
            return None
        project = handler.headers.get("X-Moyu-Project")
        branch = handler.headers.get("X-Moyu-Branch")
        if not project or not branch:
            return None
        # 空书架用默认作用域校验首本书。默认项目之前被清理也不能使新预览失效。
        if is_empty and project == service.PROJECT_ID and branch == service.BRANCH_ID:
            return None
        retired = service.portable_backups.purged_scope(conn, project, branch)
        return {"project_id": project, "branch_id": branch} if retired else None

    def _retired_backup_result(conn: sqlite3.Connection, result: dict[str, Any]) -> dict[str, Any]:
        # 原编号、文件校验值、标题和作用域由 portable_backups.status 逐项核对。
        # 只返回书架可见的副本信息，不从原作品或副本读取正文。
        restored = next((row for row in service.workspace.project_headers(conn)
                         if row["id"] == result["project_id"]), None)
        if restored is None:
            raise LookupError("暂时未找到已建立的副本，请稍后核对。")
        return {"project": restored}

    def _serve_special_backup_import(
        handler: Any, path: str, retired: dict[str, str] | None = None,
    ) -> Any:
        if not handler.csrf_ok():
            return handler.send_json(403, {"error": "cross-site request blocked"})
        try:
            data = handler.read_json()
            scope = retired or {
                "project_id": service.PROJECT_ID, "branch_id": service.BRANCH_ID, "empty_workspace": True,
            }
            if retired is None and (
                handler.headers.get("X-Moyu-Project") not in (None, "", service.PROJECT_ID)
                or handler.headers.get("X-Moyu-Branch") not in (None, "", service.BRANCH_ID)
            ):
                return handler.send_json(404, {"error": "project or branch not found"})
            with _db_session(service) as conn:
                handler._transaction_conn = conn
                if retired is not None:
                    if path.endswith("/cancel"):
                        return handler.send_json(200, service.portable_backups.cancel(conn, data, scope))
                    if not path.endswith("/status"):
                        return handler.send_json(404, {"error": "project not found"})
                    result = service.portable_backups.status(conn, data, scope, {
                        "response": _retired_backup_result,
                    })
                    return handler.send_json(200, {**result, "retired_scope": True})
                if path.endswith("/preview"):
                    return handler.send_json(200, service.portable_backups.preview(conn, data, scope))
                if path.endswith("/cancel"):
                    return handler.send_json(200, service.portable_backups.cancel(conn, data, scope))
                if path.endswith("/status"):
                    return handler.send_json(200, service.portable_backups.status(conn, data, scope, {
                        "response": service.portable_restore_response,
                    }))
                status_code, result = service.portable_backups.apply(conn, data, scope, {
                    "record": service.record_portable_restore,
                    "response": service.portable_restore_response,
                })
                return handler.send_json(status_code, result)
        except LookupError as exc:
            return handler.send_json(404, {"error": str(exc)})
        except ValueError as exc:
            return handler.send_json(getattr(exc, "status", 400), {"error": str(exc)})
        except sqlite3.IntegrityError as exc:
            return handler.send_json(409, {"error": str(exc)})
        except Exception as exc:
            return handler.send_json(500, {"error": str(exc)})

    def wrapped_do_post(self: Any) -> None:
        path = urlparse(self.path).path
        if path in _BACKUP_IMPORT_PATHS:
            # 在空书架的兼容逻辑改写请求头前核对，避免用其他作品的身份处理旧回执。
            try:
                with _db_session(service) as conn:
                    is_empty = _db_all_projects_purged(conn)
                    retired = _retired_backup_scope(conn, self, path, is_empty)
            except sqlite3.Error:
                return self.send_json(503, {"error": "暂时无法核对备份所属作品，请稍后重试。"})
            if is_empty or retired is not None:
                return _serve_special_backup_import(self, path, retired)
        if path.startswith("/api/"):
            _maybe_redirect_purged_default_headers(self)
            _strip_purged_scope_if_empty_workspace(self, path)
        if path.startswith("/api/studio/"):
            return _handle_studio_post(self)
        return orig_do_post(self)

    def wrapped_do_delete(self: Any) -> None:
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            _maybe_redirect_purged_default_headers(self)
            _strip_purged_scope_if_empty_workspace(self, path)
        if path.startswith("/api/studio/"):
            return _handle_studio_delete(self)
        return orig_do_delete(self)

    orig_do_put = getattr(handler_cls, "do_PUT", None)
    orig_do_patch = getattr(handler_cls, "do_PATCH", None)

    def wrapped_do_put(self: Any) -> None:
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            _maybe_redirect_purged_default_headers(self)
            _strip_purged_scope_if_empty_workspace(self, path)
        if orig_do_put is not None:
            return orig_do_put(self)

    def wrapped_do_patch(self: Any) -> None:
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            _maybe_redirect_purged_default_headers(self)
            _strip_purged_scope_if_empty_workspace(self, path)
        if orig_do_patch is not None:
            return orig_do_patch(self)

    handler_cls.do_GET = wrapped_do_get
    handler_cls.do_POST = wrapped_do_post
    handler_cls.do_DELETE = wrapped_do_delete
    if orig_do_put is not None:
        handler_cls.do_PUT = wrapped_do_put
    if orig_do_patch is not None:
        handler_cls.do_PATCH = wrapped_do_patch
    handler_cls._studio_ext_installed = True
