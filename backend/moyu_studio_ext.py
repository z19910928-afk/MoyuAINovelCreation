"""墨屿旗舰创作台后端扩展路由（零表结构变更，兼容 22 项核心字节锁）。"""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import contextlib
from datetime import datetime, timedelta, timezone
import io
import json
import os
import re
import sqlite3
import threading
import uuid
import zipfile
from collections.abc import Mapping, Sequence
from typing import Any
from urllib.parse import parse_qs, urlparse
from xml.sax.saxutils import escape as xml_escape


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
    ("深吸一口气", "用攥紧衣角、抵住桌沿或咽下血腥味等更有张力的缓冲动作"),
    ("心中五味杂陈", "禁止抽象情绪总结，用矛盾动作或吞回半截话呈现内心撕扯"),
    ("百感交集", "禁止抽象概括情绪，拆解为具体触感、记忆闪回或失手动作"),
    ("不知道过了多久", "改为具体时间锚点（如水漏滴了三声、烟灰积到半寸）"),
    ("总而言之", "小说正文严禁论文式过渡词，直接切入下一幕行动"),
    ("综上所述", "小说正文严禁总结报告腔，删除并用事件结果推动"),
    ("未来的路还很长", "严禁尾段鸡汤升华，章末必须停在具体危机、悬念或倒计时上"),
    ("新的征程", "严禁空泛口号收尾，改为下一章必须立刻面对的难题或异变"),
    ("命运的齿轮", "删除网红套话，用具体的蝴蝶效应事件替代"),
    ("令人不寒而栗", "不要直接宣布“恐怖”，写寒毛竖起、冷汗顺着脊梁滑落等体感"),
    ("不由得", "减少过滤词，直接呈现人物的反应和动作"),
    ("不禁", "减少过滤词，直接写出人物做了什么"),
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
    r"[“「『？！!?]|砰|哐|咔嚓|轰|叮|滴答|血|刀|剑|枪|火|警报|撞|踹|抓|按住|推开|逼近|冷笑|厉声|死|杀|逃|抢|砸|震|裂|响"
)
_EDITORIAL_CONFLICT_TOKENS: tuple[str, ...] = (
    "却", "突然", "猛地", "骤然", "冷笑", "质问", "逼近", "拦住", "反手", "打断", "撕破",
    "背叛", "陷阱", "底牌", "代价", "威胁", "赌", "抢", "杀", "死", "血", "痛", "惊",
    "撞", "砸", "踹", "逃", "追", "藏", "破绽", "证据", "交易", "筹码", "拒绝", "挑衅",
    "算计", "反转", "失控", "警报", "危机", "崩塌", "逼问", "对峙", "压迫", "狠", "怒",
    "冷声", "喝道", "扣住", "抵住", "刺", "劈", "躲", "挡", "轰", "炸", "碎",
)
_EDITORIAL_SENSORY_TOKENS: tuple[str, ...] = (
    "血腥", "铁锈", "潮湿", "冰凉", "滚烫", "刺眼", "昏暗", "苍白", "猩红", "漆黑",
    "喘息", "咳嗽", "嘶哑", "低沉", "闷响", "咔嚓", "滴答", "呼啸", "颤抖", "发麻",
    "青筋", "冷汗", "指节", "掌心", "喉结", "肩头", "衣领", "靴底", "铜", "铁", "木",
    "烟味", "焦味", "咸腥", "泥水", "碎玻璃", "灰尘", "阴影", "火光", "月光", "寒风",
    "攥紧", "按住", "扯住", "推开", "甩开", "俯身", "侧身", "眯眼", "皱眉", "咬牙",
    "砂", "油", "磨", "裂", "磕", "烫", "涩", "腥", "麻", "颤",
)
_EDITORIAL_ABSTRACT_EMOTION_RE = re.compile(
    r"(?:他|她|我)(?:非常|十分|极为|感到|觉得|心里|心中)(?:愤怒|开心|难过|伤心|紧张|害怕|震惊|感动|绝望|兴奋|无奈|愧疚)"
)
_EDITORIAL_FLAT_ENDING_RE = re.compile(
    r"(?:告一段落|各自(?:回去|散去|休息|安睡)|洗漱睡下|进入了梦乡|充满了希望|期待着明天|一切都(?:结束|恢复了平静)|未来的路还很长|新的(?:一天|开始|征程)|带着微笑(?:离开|睡去))"
)
_EDITORIAL_HOOK_ENDING_RE = re.compile(
    r"[？！?!…]$|(?:就在这时|忽然|突然|下一秒|门外|身后|屏幕|电话|纸条|声音|脚步声|警报|黑影|倒计时|字迹|血迹|不对|等等|是谁|完了|死了|来了|打开|亮起|响起|低声道|冷笑道)"
)
_EDITORIAL_OMNISCIENT_HOP_RE = re.compile(
    r"(?:他|男[人子])(?:心想|暗想|心中暗道|不禁想)[^。\n]{0,45}[。，；][^。\n]{0,20}(?:她|女[人子])(?:也|却)?(?:心想|暗想|心中暗道|暗暗觉得)"
)
_EDITORIAL_SPEECH_ANCHOR_RE = re.compile(
    r"(?:按住|攥紧|抬眼|侧头|冷笑|压低|敲了敲|推开|眯起|顿了顿|扫了|盯着|甩|抓|俯身|起身|退后|指尖|喉结|眉头|嗓音|步子|脚步|目光)"
)
_EDITORIAL_PLANNING_TASKS = frozenset({"scene", "outline", "brainstorm", "summary", "check"})


def _strip_quotes(text: str) -> str:
    return _EDITORIAL_QUOTE_RE.sub(" ", text)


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
    for custom in (banned_cliches or []):
        word = str(custom or "").strip()
        if word and word not in seen_dict_keys:
            seen_dict_keys.add(word)
            cliche_dict.append((word, f"作者文风黑名单禁词「{word}」，请替换为更鲜活的具体动作或细节"))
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
    narr_first_count = len(re.findall(r"我(?![国们军方辈])", narrative_text))
    narr_third_count = len(re.findall(r"(?:他|她)(?!们)", narrative_text))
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

    # 4) 手机阅读呼吸感与排版规范
    unclosed_quotes = (raw.count("“") != raw.count("”")) or (raw.count("「") != raw.count("」"))
    repeated_starts = 0
    for idx in range(2, len(paragraphs)):
        a, b, c = paragraphs[idx - 2][:2], paragraphs[idx - 1][:2], paragraphs[idx][:2]
        if len(a) == 2 and a == b == c:
            repeated_starts += 1

    format_problems: list[str] = []
    if max_para_len > 180 and not is_planning:
        format_problems.append(f"一段硬塞了 {max_para_len} 字不换行！手机屏幕上一整坨黑字砖墙，想把读者眼睛看瞎吗？")
    if unclosed_quotes:
        format_problems.append("中文引号漏配对，连基本标点都没闭环")
    if repeated_starts > 0:
        format_problems.append("连续 3 段以上同一种主语开头，像复读机一样呆板")

    if format_problems:
        junior_checks.append({
            "key": "pacing_format",
            "label": "手机端呼吸感与排版",
            "status": "warn" if not unclosed_quotes and max_para_len <= 240 else "fail",
            "summary": "；".join(format_problems),
        })
        junior_issues.append({
            "id": "je-format-wall",
            "role": "小编",
            "category": "阅读排版",
            "severity": "medium",
            "title": "拆掉黑字砖墙段！修好手机阅读呼吸感",
            "detail": "；".join(format_problems) + "。",
            "quote": "",
            "rewrite_directive": "按主流手机连载阅读习惯立刻拆分所有超长段落（每段 2–4 句、对话独立成段），核对所有引号成对闭合，打散雷同段首。",
        })
    else:
        junior_checks.append({
            "key": "pacing_format",
            "label": "手机端呼吸感与排版",
            "status": "pass",
            "summary": f"共 {len(paragraphs)} 段，均段 {int(round(avg_para_len))} 字，手机阅读还算利落",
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
            s_conflict = 15 + min(8, conflict_hits * 3) + (2 if exclaim_or_q >= 1 else 0)
            if conflict_hits == 0:
                s_conflict = min(s_conflict, 16)
        else:
            s_conflict = 10 + min(11, int(round(conflict_density * 4.2))) + min(4, exclaim_or_q)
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

        # 维度 5：叙事节奏与手机阅读呼吸感（10 分）
        s_rhythm = 7
        if is_short_polish:
            s_rhythm = 8 + (2 if sent_std >= 4.0 else 0)
        else:
            if 22 <= avg_para_len <= 105:
                s_rhythm += 2
            elif avg_para_len > 145:
                s_rhythm -= 3
            if sent_std >= 5.0:
                s_rhythm += 1
            elif sent_std < 2.2 and len(sentences) >= 4:
                s_rhythm -= 2
            if max_para_len > 180:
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
                "detail": f"当前均段 {int(round(avg_para_len))} 字、最长段 {max_para_len} 字，长短句交替张力不够。",
                "quote": "",
                "rewrite_directive": "调整节奏：紧张动作处切短句加快鼓点，单段控制在 35–95 字内，关键动作或台词单独成行制造压迫感。",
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

    # 对小编硬伤（如第一人称写串/模型思考污染/选区越界膨胀）给总分做保守封顶，确保绝不会出现“人称写错还给 90 分”
    raw_total = sum(d["score"] for d in dimensions)
    if meta_polluted:
        raw_total = min(raw_total, 52)
    elif je_fail_count > 0:
        raw_total = min(raw_total, 74)
    total_score = max(0, min(100, int(raw_total)))
    grade, grade_label = _grade_for_score(total_score)
    low_score = total_score < pass_line
    severe_low_score = total_score < max(60, pass_line - 10)
    recommend_rewrite = low_score or je_fail_count > 0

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
        paragraphs = _plain_prose_paragraphs(ch.get("body", ""))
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
            paragraphs = _plain_prose_paragraphs(ch.get("body", ""))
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


def _ensure_project_profile_schema(conn: sqlite3.Connection) -> None:
    """幂等创建并平滑升级项目扩展档案表（含目标发书平台与立项预设持久化）。"""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_project_profile(
          project_id TEXT PRIMARY KEY REFERENCES project(id),
          channel TEXT NOT NULL DEFAULT '',
          pov TEXT NOT NULL DEFAULT '',
          target_chapters INTEGER NOT NULL DEFAULT 0,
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
          harshness TEXT NOT NULL DEFAULT 'savage',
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
    """幂等创建作者个人文风样本与禁词表（使后端审稿与自动返修共享文风约束）。"""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_studio_voice_profile(
          project_id TEXT PRIMARY KEY REFERENCES project(id),
          sample_text TEXT NOT NULL DEFAULT '',
          banned_words_json TEXT NOT NULL DEFAULT '[]',
          style_preset TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )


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
    if cacheable and db_key in _INITIALIZED_DBS:
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_studio_wiki_note'").fetchone() is not None:
            return
    with _INIT_DB_LOCK:
        if cacheable and db_key in _INITIALIZED_DBS:
            if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_studio_wiki_note'").fetchone() is not None:
                return
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.DatabaseError:
            pass
        _ensure_project_profile_schema(conn)
        _ensure_role_routing_schema(conn)
        _ensure_editorial_policy_schema(conn)
        _ensure_voice_profile_schema(conn)
        _ensure_wiki_note_schema(conn)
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
        if cacheable:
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
    _ensure_voice_profile_schema(conn)
    row = conn.execute(
        "SELECT sample_text, banned_words_json, style_preset, updated_at "
        "FROM app_studio_voice_profile WHERE project_id = ?",
        (project_id,),
    ).fetchone()
    if row is None:
        return {"sample_text": "", "banned_words": [], "style_preset": "", "updated_at": ""}
    try:
        raw_words = json.loads(row["banned_words_json"] or "[]")
    except json.JSONDecodeError:
        raw_words = []
    banned = [str(w).strip()[:40] for w in raw_words if isinstance(w, str) and w.strip()][:80] if isinstance(raw_words, list) else []
    return {
        "sample_text": str(row["sample_text"] or "")[:4000],
        "banned_words": banned,
        "style_preset": str(row["style_preset"] or "")[:80],
        "updated_at": str(row["updated_at"] or ""),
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
_CHAPTER_ORD_STR_RE = re.compile(r"^第\s*(\d+)\s*章$")
_ISO_PREFIX_RE = re.compile(r"^\d{4}-\d{2}-\d{2}")
_SANDBOX_EVOLVING_ATTRS = frozenset({
    "当前位置", "位置", "地点", "所在", "去向",
    "伤势状态", "伤势", "当前境界", "境界", "修为",
    "持有物品/能力", "持有", "情绪", "心情", "状态",
})


def _is_dead_state(attr_s: str, val_s: str) -> bool:
    return bool(_DEATH_STATE_RE.search(f"{attr_s} {val_s}") and not _ALIVE_NEG_RE.search(str(val_s or "")))


def _parse_ordinal_hint(raw: Any, chapter_ord_map: Mapping[str, int]) -> int | None:
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw
    s = str(raw or "").strip()
    if not s:
        return None
    if s in chapter_ord_map:
        return chapter_ord_map[s]
    if s.isdigit():
        return int(s)
    m = _CHAPTER_ORD_STR_RE.match(s)
    if m:
        return int(m.group(1))
    return None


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
                kind="entity",
            )
            if dec.get("allowed"):
                allowed.add(eid)
        return allowed
    except Exception:
        return None


def _future_only_plot_ids(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    chapter_ord_map: Mapping[str, int],
    current_ordinal: int | None,
) -> set[str]:
    if current_ordinal is None:
        return set()
    by_plot: dict[str, list[int]] = {}
    for row in conn.execute(
        "SELECT plot_id, chapter_id FROM app_foreshadow_link WHERE project_id = ? AND branch_id = ?",
        (project_id, branch_id),
    ).fetchall():
        cid = str(row["chapter_id"] or "").strip()
        if cid and cid in chapter_ord_map:
            by_plot.setdefault(str(row["plot_id"]), []).append(chapter_ord_map[cid])
    return {
        pid_k for pid_k, ords in by_plot.items()
        if ords and all(o > current_ordinal for o in ords)
    }


def _next_monotonic_iso_pair(
    conn: sqlite3.Connection,
    project_id: str,
    branch_id: str,
    entity_id: str,
    attribute: str,
) -> tuple[str, str]:
    """为角色状态演进生成严格递增的 ISO-8601 (close_ts, open_ts) 对，确保 open_ts > close_ts 且兼容一致性区间校验。"""
    base_dt = datetime.now(timezone.utc).replace(microsecond=0)
    max_dt: datetime | None = None
    for row in conn.execute(
        "SELECT valid_start, valid_end FROM character_state "
        "WHERE project_id = ? AND branch_id = ? AND entity_id = ? AND attribute = ?",
        (project_id, branch_id, entity_id, attribute),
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
) -> dict[str, Any]:
    """将全书设定卡、人物状态、人物关系、伏笔、时间线、章节与双链笔记编织成墨屿实时记忆中枢图谱。"""
    _ensure_wiki_note_schema(conn)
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

    chapter_ord_map: dict[str, int] = {
        str(r["id"]): int(r["ordinal"] or 0)
        for r in conn.execute(
            "SELECT id, ordinal FROM document_node WHERE project_id = ? AND branch_id = ? AND kind = 'chapter' "
            "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = document_node.id)",
            (project_id, branch_id),
        ).fetchall()
    }
    current_ordinal = _resolve_current_ordinal(chapter_ord_map, current_chapter_id, current_ordinal)
    allowed_eids = _resolve_allowed_entity_ids(
        conn,
        project_id,
        branch_id,
        current_chapter_id=current_chapter_id,
        current_ordinal=current_ordinal,
        allow_future=allow_future,
    )
    future_plots = (
        _future_only_plot_ids(conn, project_id, branch_id, chapter_ord_map, current_ordinal)
        if not allow_future
        else set()
    )

    states_by_entity: dict[str, dict[str, str]] = {}
    for sr in conn.execute(
        "SELECT entity_id, attribute, value_json, valid_start, COALESCE(knowledge_scope_json, '{}') AS ks "
        "FROM character_state WHERE project_id = ? AND branch_id = ? "
        "AND (valid_end IS NULL OR valid_end = '') ORDER BY rowid DESC LIMIT 120",
        (project_id, branch_id),
    ).fetchall():
        eid = str(sr["entity_id"])
        if allowed_eids is not None and eid not in allowed_eids:
            continue
        if not allow_future:
            v_ord = _parse_ordinal_hint(sr["valid_start"], chapter_ord_map)
            if current_ordinal is not None and v_ord is not None and v_ord > current_ordinal:
                continue
            try:
                ks = json.loads(sr["ks"] or "{}")
            except Exception:
                ks = {}
            if isinstance(ks, Mapping):
                avail_raw = ks.get("available_from")
                if current_ordinal is not None and avail_raw not in (None, ""):
                    avail_ord = _parse_ordinal_hint(avail_raw, chapter_ord_map)
                    if avail_ord is None or avail_ord > current_ordinal:
                        continue
                if ks.get("private") or ks.get("known_by") or ks.get("entities") or ks.get("characters") or str(ks.get("epistemic_mode") or "") in {"author_plan", "character_belief"}:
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
    custom_rows = conn.execute(
        "SELECT id, slug, title, note_type, aliases_json, tags_json, properties_json, markdown_body, outlinks_json, source_entity_id, pinned, updated_at "
        "FROM app_studio_wiki_note WHERE project_id = ? AND branch_id = ? ORDER BY pinned DESC, updated_at DESC, rowid DESC",
        (project_id, branch_id),
    ).fetchall()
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
        "SELECT e.id, e.kind, e.canonical_name, e.aliases_json, COALESCE(m.description, '') AS description, COALESCE(m.updated_at, '') AS updated_at "
        "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
        "WHERE e.project_id = ? AND e.status != 'archived' ORDER BY e.rowid ASC LIMIT 200",
        (project_id,),
    ).fetchall()
    ent_id_to_nid: dict[str, str] = {}
    for ent_idx, er in enumerate(ent_rows):
        eid = str(er["id"])
        if allowed_eids is not None and eid not in allowed_eids:
            continue
        title = str(er["canonical_name"] or "").strip()
        if not title:
            continue
        nid = f"entity:{eid}"
        ent_id_to_nid[eid] = nid
        aliases = _decode_tags_json(er["aliases_json"])
        desc = str(er["description"] or "").strip()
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
            if str(custom["markdown_body"] or "").strip():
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
        if seid and (seid in ent_id_to_nid or (allowed_eids is not None and seid not in allowed_eids)):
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
        if pl_id in future_plots:
            continue
        ptxt = str(pr["text"] or "").strip()
        if not ptxt:
            continue
        stage = str(pr["stage"] or "setup")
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

    explicit_rel_pairs: set[tuple[str, str]] = set()
    for rr in conn.execute(
        "SELECT id, from_entity_id, to_entity_id, relation_type, note FROM app_story_relation "
        "WHERE project_id = ? AND branch_id = ? AND status != 'archived' LIMIT 120",
        (project_id, branch_id),
    ).fetchall():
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
    sentences = [s.strip() for s in re.split(r"[。！？!?；;\n]+", text[:16000]) if len(s.strip()) >= 4]
    found: list[dict[str, str]] = []
    seen: set[tuple[str, str, str]] = set()

    def _add(en: str, attr: str, val: str, quote: str) -> None:
        key = (en, attr, val)
        if key in seen or len(found) >= 16:
            return
        seen.add(key)
        found.append({"entity_name": en, "attribute": attr, "value": val[:60], "quote": quote[:120]})

    death_re = re.compile(r"(?:当场身死|气绝身亡|断了气|咽了气|毙命|陨落|惨死|死在|已死|身亡)")
    neg_death_re = re.compile(r"(?:没死|未死|差点死|险些丧命|装死|假死|以为.{0,6}死|如果.{0,6}死|死不了)")
    injury_re = re.compile(r"(?:身受重伤|重伤吐血|吐出一口鲜血|昏迷不醒|断了一臂|废了丹田|身中剧毒|血流不止)")
    realm_re = re.compile(
        r"(?:突破(?:到|至)?|晋升(?:为|到)?|踏入|迈入|修为(?:达到|暴涨至|跌落至))\s*"
        r"([一二三四五六七八九十百千万0-9SABCDEF]+(?:阶|重|境|层|品|级|星)?[\u4e00-\u9fff]{1,8})"
    )
    loc_re = re.compile(r"(?:来到|抵达|赶到|潜入|逃到|身处|走进)\s*([\u4e00-\u9fff0-9]{2,10}(?:城|宗|派|殿|阁|府|村|镇|山|谷|岛|站|院|楼|街|港|关|区|室|馆|司|局|塔))")
    item_re = re.compile(r"(?:获得|得到|收起|握紧|拔出|觉醒了|激活了)\s*[「《“]?([\u4e00-\u9fffA-Za-z0-9+]{2,14})[」》”]?")

    for sent in sentences:
        matched_persons = [nm for nm in person_names if nm in sent]
        if not matched_persons:
            continue
        actor = matched_persons[0]
        if death_re.search(sent) and not neg_death_re.search(sent):
            _add(actor, "生死状态", "已亡故", sent)
        elif injury_re.search(sent):
            m_inj = injury_re.search(sent)
            _add(actor, "伤势状态", m_inj.group(0) if m_inj else "重伤", sent)
        m_rm = realm_re.search(sent)
        if m_rm:
            _add(actor, "当前境界", m_rm.group(1), sent)
        m_loc = loc_re.search(sent)
        if m_loc:
            _add(actor, "当前位置", m_loc.group(1), sent)
        m_it = item_re.search(sent)
        if m_it and not re.search(r"^(?:一个|一阵|一丝|一句|一点|这|那|他|她)", m_it.group(1)):
            _add(actor, "持有物品/能力", m_it.group(1), sent)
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
) -> dict[str, Any]:
    """聚合全书活账本（平台铁律/总纲/人物状态/关系网/时间线/全量未回收伏笔/前章回顾），供续写、返修、滚动章纲与审稿共享。"""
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
        chapter_ord_map = {
            str(r["id"]): int(r["ordinal"] or 0)
            for r in conn.execute(
                "SELECT id, ordinal FROM document_node WHERE project_id = ? AND branch_id = ? AND kind = 'chapter' "
                "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = document_node.id)",
                (project_id, branch_id),
            ).fetchall()
        }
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
    future_plots = (
        _future_only_plot_ids(conn, project_id, branch_id, chapter_ord_map, current_ordinal)
        if not allow_future
        else set()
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
            vols = bp_obj.get("volumes") if isinstance(bp_obj.get("volumes"), list) else []
            if vols:
                picked_vol = None
                if current_ordinal is not None and current_ordinal > 0:
                    acc = 0
                    for v in vols:
                        if not isinstance(v, Mapping):
                            continue
                        chs = v.get("chapters") if isinstance(v.get("chapters"), list) else []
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
            if allowed_eids is not None and eid_s not in allowed_eids:
                continue
            ent_name_map[eid_s] = str(er["canonical_name"] or "")
    except Exception:
        ent_name_map = {}

    try:
        cs_rows = conn.execute(
            "SELECT entity_id, attribute, value_json, valid_start, valid_end, COALESCE(knowledge_scope_json, '{}') AS knowledge_scope_json "
            "FROM character_state WHERE project_id = ? AND branch_id = ? "
            "AND (valid_end IS NULL OR valid_end = '') "
            "ORDER BY rowid DESC LIMIT 64",
            (project_id, branch_id),
        ).fetchall()
        seen_cs: set[tuple[str, str]] = set()
        for r in cs_rows:
            if not allow_future:
                v_ord = _parse_ordinal_hint(r["valid_start"], chapter_ord_map)
                if current_ordinal is not None and v_ord is not None and v_ord > current_ordinal:
                    continue
                try:
                    kscope = json.loads(r["knowledge_scope_json"] or "{}")
                except Exception:
                    kscope = {}
                if isinstance(kscope, Mapping):
                    avail_raw = kscope.get("available_from")
                    if current_ordinal is not None and avail_raw not in (None, ""):
                        avail_ord = _parse_ordinal_hint(avail_raw, chapter_ord_map)
                        if avail_ord is None or avail_ord > current_ordinal:
                            continue
                    if (
                        kscope.get("private")
                        or kscope.get("known_by")
                        or kscope.get("entities")
                        or kscope.get("characters")
                        or str(kscope.get("epistemic_mode") or "") in {"author_plan", "character_belief"}
                    ):
                        continue
            en = ent_name_map.get(str(r["entity_id"]), "")
            attr = str(r["attribute"] or "").strip()
            if not en or not attr or (en, attr) in seen_cs:
                continue
            seen_cs.add((en, attr))
            raw_v = r["value_json"]
            try:
                val = json.loads(raw_v) if isinstance(raw_v, str) else raw_v
            except Exception:
                val = raw_v
            val_s = json.dumps(val, ensure_ascii=False) if isinstance(val, (dict, list)) else str(val or "")
            if val_s.strip():
                snap["character_states"].append(f"{en}｜{attr}：{val_s.strip()[:60]}")
            if len(snap["character_states"]) >= 16:
                break
    except Exception:
        pass

    try:
        rel_rows = conn.execute(
            "SELECT from_entity_id, to_entity_id, relation_type, note "
            "FROM app_story_relation WHERE project_id = ? AND branch_id = ? AND status != 'archived' "
            "ORDER BY rowid DESC LIMIT 16",
            (project_id, branch_id),
        ).fetchall()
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
        plot_rows = conn.execute(
            "SELECT id, stage, text FROM app_plot_item "
            "WHERE project_id = ? AND branch_id = ? AND archived = 0 AND stage IN ('setup', 'develop') "
            "ORDER BY rowid DESC LIMIT 12",
            (project_id, branch_id),
        ).fetchall()
        for pr in plot_rows:
            if str(pr["id"]) in future_plots:
                continue
            ptxt = str(pr["text"] or "").strip()[:100]
            if ptxt:
                stage_lb = "已埋" if pr["stage"] == "setup" else "推进中"
                snap["open_foreshadowing"].append(f"[{stage_lb}] {ptxt}")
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
        )
        chain_lines: list[str] = []
        active_nodes = [
            n for n in wg["nodes"]
            if n.get("in_active_chain") and n.get("source_kind") in {"custom_note", "entity"}
        ]
        active_nodes.sort(key=lambda x: (0 if x.get("pinned") else 1, 0 if x.get("source_kind") == "custom_note" else 1, x.get("hop", 9)))
        for n in active_nodes[:10]:
            links_preview = "、".join(f"[[{ol['title']}]]" for ol in (n.get("outlinks") or [])[:4])
            snip_limit = 220 if n.get("pinned") else 130
            body_snip = " ".join(str(n.get("markdown_body") or "").split())[:snip_limit]
            if n.get("source_kind") == "custom_note" or n.get("pinned") or links_preview:
                pin_mark = "📌" if n.get("pinned") else ""
                line = f"{pin_mark}[[{n['title']}]]（{n['type']}）"
                if links_preview:
                    line += f" → {links_preview}"
                if body_snip:
                    line += f"｜{body_snip}"
                chain_lines.append(line)
        snap["obsidian_chain"] = chain_lines[:8]
    except Exception:
        pass
    return snap


def _format_story_bible_text(snap: Mapping[str, Any], *, max_chars: int = 2400) -> str:
    """将全书活账本按高优先级顺序格式化为紧凑高信息密度文本（常驻核心记忆与人物生死状态置顶永不被末尾截断）。"""
    if not isinstance(snap, Mapping):
        return ""
    blocks: list[str] = []
    # P0 最高优先级：记忆中枢常驻核心规则 + 2-Hop 双向关联在线记忆，以及活跃人物生死/伤势/境界状态
    if snap.get("obsidian_chain"):
        blocks.append("【记忆中枢在线记忆（常驻核心规则 + 2-Hop 双向关联，严禁违背）】\n" + "\n".join(f"- {x}" for x in snap["obsidian_chain"][:8]))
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
        cx_ord_map: dict[str, int] = {
            str(r["id"]): int(r["ordinal"] or 0)
            for r in conn.execute(
                "SELECT id, ordinal FROM document_node WHERE project_id = ? AND branch_id = ? AND kind = 'chapter' "
                "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = document_node.id)",
                (project_id, branch_id),
            ).fetchall()
        }
        cur_ord_cx = _resolve_current_ordinal(cx_ord_map, cur_cid_cx, None)

        all_active_states: list[dict[str, Any]] = []
        try:
            for srow in conn.execute(
                "SELECT cs.entity_id, e.canonical_name AS entity_name, cs.attribute, cs.value_json, "
                "cs.valid_start, COALESCE(cs.knowledge_scope_json, '{}') AS ks "
                "FROM character_state cs JOIN entity e ON e.id = cs.entity_id "
                "WHERE cs.project_id = ? AND cs.branch_id = ? AND e.status != 'archived' "
                "AND (cs.valid_end IS NULL OR cs.valid_end = '') ORDER BY cs.rowid DESC",
                (project_id, branch_id),
            ).fetchall():
                v_ord = _parse_ordinal_hint(srow["valid_start"], cx_ord_map)
                if cur_ord_cx is not None and v_ord is not None and v_ord > cur_ord_cx:
                    continue
                try:
                    ks = json.loads(srow["ks"] or "{}")
                except Exception:
                    ks = {}
                if isinstance(ks, Mapping):
                    avail_raw = ks.get("available_from")
                    if cur_ord_cx is not None and avail_raw not in (None, ""):
                        avail_ord = _parse_ordinal_hint(avail_raw, cx_ord_map)
                        if avail_ord is None or avail_ord > cur_ord_cx:
                            continue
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
        try:
            plot_rows = conn.execute(
                "SELECT id, stage, text FROM app_plot_item "
                "WHERE project_id = ? AND branch_id = ? AND archived = 0 AND stage IN ('setup', 'develop') "
                "ORDER BY rowid DESC LIMIT 12",
                (project_id, branch_id),
            ).fetchall()
            result["open_plots"] = [
                {"id": r["id"], "stage": r["stage"], "text": str(r["text"] or "")[:120]}
                for r in plot_rows
            ]
        except Exception:
            result["open_plots"] = []

        snap_meta = _build_story_bible_snapshot(
            conn, service, project_id, branch_id,
            current_chapter_id=cur_cid_cx,
            current_ordinal=cur_ord_cx,
            allow_future=False,
        )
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
            mem_ctx_re = re.compile(r"(?:回忆|想起|梦到|墓碑|牌位|遗物|死前|生前|祭拜|坟前|昔日|当年)")
            act_ctx_re = re.compile(r"(?:笑道|冷笑|说道|开口|转身|走进|拍案|喝道|抬手|拔剑|挥手|盯着|怒道)")
            for dname in set(dead_names):
                for sent in re.split(r"[。！？!?\n]+", candidate_text):
                    if dname in sent and act_ctx_re.search(sent) and not mem_ctx_re.search(sent):
                        deterministic_findings.append({
                            "severity": "critical",
                            "category": "dead_character_revival",
                            "category_label": "死人复活幻觉",
                            "title": f"已亡故角色「{dname}」在正文中异常活体出场",
                            "detail": f"世界账本记录「{dname}」已亡故，但本稿出现其主动言行：「{sent.strip()[:70]}」。如属回忆请明确写清时空线索。",
                        })
                        break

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
                raw_findings = cx_report.get("findings") if isinstance(cx_report.get("findings"), list) else []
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

    task_conns = payload.get("task_connections") if isinstance(payload.get("task_connections"), Mapping) else {}
    if row is not None:
        return {
            "writer_connection_id": str(row["writer_connection_id"] or ""),
            "editor_connection_id": str(row["editor_connection_id"] or ""),
            "junior_editor_connection_id": str(row["junior_editor_connection_id"] or ""),
            "chief_editor_connection_id": str(row["chief_editor_connection_id"] or ""),
            "executive_editor_connection_id": eic_conn,
            "ai_audit_enabled": bool(row["ai_audit_enabled"]),
            "harshness": str(row["harshness"] or "savage") if row["harshness"] in {"savage", "strict"} else "savage",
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
        "harshness": "savage",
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


def _is_synthetic_test_config(cfg: Mapping[str, Any] | None, *, has_saved_settings: bool = False) -> bool:
    if not isinstance(cfg, Mapping):
        return True
    model = str(cfg.get("model") or "").strip().lower()
    base_url = str(cfg.get("base_url") or "").strip()
    if not model or not base_url:
        return True
    if (
        any(tok in model for tok in ("fixture", "mock", "synthetic", "test-only", "audit-model"))
        or model.endswith("-local")
    ):
        return True
    try:
        parsed_url = urlparse(base_url)
        host = (parsed_url.hostname or "").lower()
        port = parsed_url.port
    except ValueError:
        return True
    if host in {"127.0.0.1", "localhost", "::1"} and port in {1, 9}:
        return True
    if cfg.get("id") or cfg.get("connection_id") or has_saved_settings:
        return False
    env_url = str(os.environ.get("MOYU_AI_BASE_URL") or "").strip()
    if (
        env_url
        and base_url.rstrip("/") == env_url.rstrip("/")
        and host in {"127.0.0.1", "localhost", "::1"}
        and not str(cfg.get("api_key") or "").strip()
        and port not in _KNOWN_LOCAL_AI_PORTS
    ):
        return True
    return False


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
        if payload.get("connection_workflow") or payload.get("connections"):
            routing = moyu_model_connections.routing_config(conn, project_id, dict(payload))
            if preferred_connection_id:
                route = moyu_model_connections._route(conn, project_id, dict(payload), preferred_connection_id)
                if route and not route.get("_invalid"):
                    key = moyu_model_connections._private_key(conn, project_id, route.get("credential_ref"))
                    resolved = {k: v for k, v in routing.items() if k != "_connection_routes"}
                    resolved.update({k: v for k, v in route.items() if k not in {"_verified_signature", "_invalid"}})
                    resolved["api_key"] = key
                    resolved["task_models"] = {}
                    return resolved
            return moyu_model_connections.resolve_task_config(routing, fallback_task)
    except Exception:
        pass
    try:
        from . import moyu_settings
        cfg = moyu_settings.provider_settings(conn, project_id)
        if cfg.get("base_url") and cfg.get("model"):
            return moyu_settings.task_provider_settings(cfg, fallback_task)
    except Exception:
        pass
    return None


def _call_single_editorial_llm(
    moyu_provider: Any,
    cfg: Mapping[str, Any],
    system_prompt: str,
    user_prompt: str,
) -> dict[str, Any] | None:
    runtime_cfg = dict(cfg)
    runtime_cfg["connect_timeout"] = 8
    runtime_cfg["idle_timeout"] = 55
    runtime_cfg["total_timeout"] = 75
    try:
        cfg_max = int(cfg.get("max_tokens") or 12288)
    except (TypeError, ValueError):
        cfg_max = 12288
    audit_max_tokens = max(4096, min(cfg_max, 16384))
    concise_sys = (
        str(system_prompt or "").rstrip()
        + "\n（若模型开启了思考推理，请将内部思考严格控制在 300 字以内，立即输出完整合法 JSON，严禁截断。）"
    )
    params: dict[str, Any] = {"temperature": 0.35}
    reply = moyu_provider.call_chat_completion(
        runtime_cfg,
        [
            {"role": "system", "content": concise_sys},
            {"role": "user", "content": user_prompt},
        ],
        task="check",
        response_format="text",
        max_tokens=audit_max_tokens,
        stream=False,
        parameters=params,
    )
    return _strip_think_and_parse_json(str(reply.get("text") or ""))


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
        extra_anchors.append(f"【作者个人文风与禁用词约束】\n{voice_guidance[:400]}")
    anchors_block = ("\n" + "\n".join(extra_anchors) + "\n") if extra_anchors else "\n"
    context_head = (
        f"{plat_line}｜书目视角：{pov_label}｜主角：{protagonist or '未定'}｜本章目标：{goal_label}{bp_line}\n"
        f"【平台审稿标尺】{plat_prof['audit_focus']}\n"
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

    if same_je_ce:
        sys_both = (
            "你现在依次扮演主流商业小说【AI 编辑部】的三级审稿官："
            "①【毒舌小编（责编初审）】严抓 AI 套话、人称串台、物理空间逻辑穿帮（如身高距离/动作不可能同时成立）、擅自编造原设定没有的虚假规则、局部润色越界续写与砖墙排版；"
            "②【毒舌主编（复审打分）】严格按主流商业连载六维打分（opening_hook 0-15, conflict_drive 0-25, character_dialogue 0-20, sensory_deslop 0-15, rhythm_density 0-10, ending_hook 0-15，总分 100；平庸水稿必须打 75 分以下，严禁虚高打同情分！）；"
            "③【终审总编（拍板督办）】综合编辑与主编意见，列出要保留的亮点（keep_strengths）和 2–4 条最关键、无自相矛盾的必改军令（must_fix_orders），并做一句话总编拍板总结。\n"
            f"{tone_rule}\n"
            "严格只返回一个合法 JSON 对象，禁止任何多余解释：\n"
            '{"junior_editor":{"summary":"毒舌小编一句话尖锐初审总结","issues":[{"category":"设定穿帮|物理逻辑|去AI味|视角|越界","severity":"high|medium","quote":"原文问题句摘录","title":"简短刺痛标题","directive":"具体可执行的改稿命令"}]},'
            '"chief_editor":{"comment":"毒舌主编总评（写得差直接骂醒）","dimensions":{"opening_hook":12,"conflict_drive":18,"character_dialogue":15,"sensory_deslop":11,"rhythm_density":8,"ending_hook":10},'
            '"issues":[{"category":"开篇|冲突|对话|断章","severity":"high|medium","quote":"原文问题句","title":"致命硬伤标题","directive":"具体重写指令"}]},'
            '"executive_editor":{"summary":"总编拍板终审结论","keep_strengths":["必须保留的有效亮点"],"must_fix_orders":[{"priority":"P0","source_role":"总编","target_quote":"问题原句","order":"明确手术刀式整改命令"}]}}'
        )
        try:
            parsed = _call_single_editorial_llm(moyu_provider, ce_active, sys_both, context_head)
            if isinstance(parsed, dict):
                je_ai = parsed.get("junior_editor") if isinstance(parsed.get("junior_editor"), dict) else None
                ce_ai = parsed.get("chief_editor") if isinstance(parsed.get("chief_editor"), dict) else None
                eic_ai = parsed.get("executive_editor") if isinstance(parsed.get("executive_editor"), dict) else None
            else:
                fallback_notes.append("AI 编辑部模型未返回可解析 JSON，已回退本机规则打分")
        except Exception as exc:
            fallback_notes.append(f"AI 编辑部审稿调用回退：{str(exc)[:80]}")
    else:
        sys_je = (
            "你是主流商业小说编辑部的【毒舌小编（责编初审）】。专抓：设定穿帮与擅自编造假规则、物理空间逻辑漏洞（如高度/距离矛盾）、AI 味塑料套话、人称视角串台、选区越界扩写与手机砖墙段。\n"
            f"{tone_rule}\n"
            '严格只返回一个合法 JSON：{"summary":"毒舌小编一句话犀利初审点评","issues":[{"category":"设定穿帮|物理逻辑|去AI味|视角|越界","severity":"high|medium","quote":"原文问题句","title":"15字内痛点标题","directive":"具体可执行的改稿命令"}]}'
        )
        sys_ce = (
            f"你是【{plat_prof['label']}】头部频道的【毒舌主编（复审打分官）】。按目标平台商业连载六维严格打分：opening_hook(0-15)、conflict_drive(0-25)、character_dialogue(0-20)、sensory_deslop(0-15)、rhythm_density(0-10)、ending_hook(0-15)，满分 100。平庸水稿绝不给超过 75 分！\n"
            f"{plat_prof['audit_focus']}\n"
            f"{tone_rule}\n"
            '严格只返回一个合法 JSON：{"comment":"毒舌主编一针见血总评","dimensions":{"opening_hook":12,"conflict_drive":18,"character_dialogue":15,"sensory_deslop":11,"rhythm_density":8,"ending_hook":10},"issues":[{"category":"开篇|冲突|人物|断章","severity":"high|medium","quote":"原文问题句","title":"致命短板标题","directive":"直接动刀的重写指令"}]}'
        )

        def run_je() -> tuple[dict[str, Any] | None, str]:
            try:
                res = _call_single_editorial_llm(moyu_provider, je_active, sys_je, context_head)
                return (res, "") if isinstance(res, dict) else (None, "编辑模型输出非合法 JSON")
            except Exception as exc:
                return None, f"编辑模型回退：{str(exc)[:60]}"

        def run_ce() -> tuple[dict[str, Any] | None, str]:
            try:
                res = _call_single_editorial_llm(moyu_provider, ce_active, sys_ce, context_head)
                return (res, "") if isinstance(res, dict) else (None, "主编模型输出非合法 JSON")
            except Exception as exc:
                return None, f"主编模型回退：{str(exc)[:60]}"

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_je = pool.submit(run_je)
            f_ce = pool.submit(run_ce)
            je_ai, je_err = f_je.result()
            ce_ai, ce_err = f_ce.result()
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
        try:
            parsed_eic = _call_single_editorial_llm(moyu_provider, eic_active, sys_eic, eic_user)
            if isinstance(parsed_eic, dict):
                eic_ai = parsed_eic
        except Exception as exc:
            fallback_notes.append(f"总编模型回退：{str(exc)[:60]}")

    if not je_ai and not ce_ai and not eic_ai:
        if fallback_notes:
            base_audit["ai_fallback_note"] = "；".join(fallback_notes)
        return base_audit

    merged = json.loads(json.dumps(base_audit, ensure_ascii=False))
    merged["ai_powered"] = True
    merged["harshness"] = harshness
    if fallback_notes:
        merged["ai_fallback_note"] = "；".join(fallback_notes)

    ai_checklist: list[dict[str, Any]] = []
    if je_ai:
        merged["junior_editor"]["model_used"] = str(je_active.get("model") or "")
        ai_je_sum = str(je_ai.get("summary") or "").strip()
        if ai_je_sum:
            merged["junior_editor"]["summary"] = ai_je_sum[:260]
        raw_je_issues = je_ai.get("issues") if isinstance(je_ai.get("issues"), list) else []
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
                val = raw_dims.get(dim["key"])
                if isinstance(val, (int, float)) and not isinstance(val, bool):
                    clamped = max(0, min(dim["max_score"], int(round(val))))
                    dim["score"] = clamped
                    dim["status"] = _dim_status(clamped, dim["max_score"])
        raw_ce_issues = ce_ai.get("issues") if isinstance(ce_ai.get("issues"), list) else []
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

    # 重新汇总 AI 主编六维总分，同时保留编辑确定性硬伤封顶
    je_hard_fails = sum(1 for c in merged["junior_editor"]["checks"] if c.get("status") == "fail")
    new_total = sum(int(d["score"]) for d in merged["chief_editor"]["dimensions"])
    if je_hard_fails > 0:
        new_total = min(new_total, 74)
    new_total = max(0, min(100, new_total))
    grade, grade_label = _grade_for_score(new_total)
    low_score = new_total < pass_line
    severe_low_score = new_total < max(60, pass_line - 10)
    recommend_rewrite = low_score or je_hard_fails > 0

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
        je_fail_count=je_hard_fails,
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


def _enriched_project_rows(conn: sqlite3.Connection, service: Any = None) -> list[dict[str, Any]]:
    """合并基础项目行、扩展档案字段与完成章数/设定卡数/待确认记忆数统计。"""
    _ensure_project_profile_schema(conn)
    if service is not None and hasattr(service, "workspace"):
        base_rows = service.workspace.project_rows(conn)
    else:
        from . import moyu_workspace
        base_rows = moyu_workspace.project_rows(conn)

    profile_map: dict[str, sqlite3.Row] = {
        row["project_id"]: row
        for row in conn.execute(
            "SELECT project_id, channel, pov, target_chapters, protagonist, "
            "tags_json, cover_theme, platform, preset_id, updated_at "
            "FROM app_studio_project_profile"
        ).fetchall()
    }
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
        enriched.append({
            **item,
            "channel": str(profile["channel"] or "") if profile else "",
            "pov": str(profile["pov"] or "") if profile else "",
            "target_chapters": target_chapters,
            "protagonist": str(profile["protagonist"] or "") if profile else "",
            "tags": _decode_tags_json(profile["tags_json"]) if profile else [],
            "cover_theme": cover_theme,
            "platform": str(profile["platform"] or "") if profile else "",
            "preset_id": str(profile["preset_id"] or "") if profile else "",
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

# ==================== v34 五大主流网文平台实战规则引擎（2025–2026 市场对标） ====================
PLATFORM_PROFILES: dict[str, dict[str, Any]] = {
    "fanqie": {
        "id": "fanqie",
        "label": "番茄小说",
        "default_wpc": 2000,
        "default_preset": "fanqie-golden3-hook",
        "default_suite": "fanqie-fast-hook",
        "fast_dopamine": True,
        "title_rule": (
            "【番茄小说书名铁律（点击率 CTR 生死线）】\n"
            "- 书名长度必须控制在 10–16 个汉字，前 3–4 字就要抓眼球，让手机信息流读者 0.5 秒看懂「主角是谁/什么身份 + 什么离谱金手指或反差动作 + 会发生什么爽事」！\n"
            "- 优先套用已验证的番茄高点击率公式：\n"
            "  ① 反问反差公式：《让你代管新兵连，全成特种兵了？》《高武：让你觉醒废品，你反手召唤核武？》\n"
            "  ② 场景/身份冒号公式：《规则怪谈：我的选项有点叛逆》《重返1988：抢先迎娶前妻闺蜜》《全民转职：我的召唤物能无限融合》\n"
            "  ③ 大反差/数字直给公式：《大一实习，你跑去749收容怪物？》《时停起手，邪神也得给我跪下》《假千金被赶出门后，亿万首富跪求我叫妈》\n"
            "  ④ 热门情绪梗公式：《全家偷听我心声，我成了团宠》《末世前七天，我借千亿搬空全球仓库》\n"
            "- ⛔ 死刑禁区：绝对禁止起 4–7 字文青/古风/出版风短书名！严禁使用《XX录》《XX簿》《XX手札》《XX档案》《XX守则》《XX司》《XX传》这类在番茄点击率直接暴毙的书名！"
        ),
        "golden_finger_rule": (
            "【番茄金手指铁律（零憋屈 + 爽且好玩）】\n"
            "- 必须一眼看懂、第 1 章就能用、能持续产出喜剧反差或碾压爽感（如花钱百倍返现、反派破防攒情绪值抽奖、每日刷新三条叛逆选项、万物隐藏词条/弱点说明书、两界倒爷物资差价、全家偷听吐槽心声）。\n"
            "- ⚠️ hard_cost 字段在番茄模式下指【趣味触发条件 / 冷却或爽点放大规则】（例如“必须让对手破防才算积分”“每天只能改 3 个词条”“花在别人身上才能返现”），**严禁为了虐主强行塞入「折寿、吐血、失忆、每次动用都惨烈反噬」等让番茄读者极度反感的憋屈硬代价**！"
        ),
        "world_and_cast_rule": (
            "【番茄世界观与人物大白话铁律】\n"
            "- 全部用接地气、有画面感的大白话写，**严禁**堆砌“利益断层线、执律司、底层公理、幕后执棋者、破规立威、回声测试”这类文青企划黑话！\n"
            "- 世界观三句话讲清规矩即可，绝不写冗长历史科普；人物设定鲜明带记忆点：爽利有脑的主角 + 欠揍贪婪的初期极品/打脸对照组 + 自带反差萌或嘴替吐槽属性的关键搭档/大佬；人名要接地气顺口（如陈阳、周明、林小满、苏晚、赵大虎、许平安），绝不用装深沉古风偏僻字。"
        ),
        "outline_beats_rule": (
            "【番茄 10 万字验证期算法节奏（必须严格对齐商业留存节点）】\n"
            "- 1. 黄金三章（第 1–3 章 · 加书架生死线）：第 1 章前 300 字进冲突、前 800 字亮金手指；第 2 章立刻完成第一次痛快打脸/奇观展示；第 3 章收益落袋并引出更大舞台钩子。\n"
            "- 2. 首秀爬坡（第 4–10 章 · 保读完率防腰斩）：每章约 2000 字，绝不注水，连环推进 2–3 次打脸/反转/路人围观震惊，第 10 章前拿下第一个漂亮阶段胜利。\n"
            "- 3. 一测爆点（约 3 万字 · 身份/实力首次惊艳全场）：彻底清算初期极品与小反派，主角资源/地位/声望完成首次跃迁。\n"
            "- 4. 十万字验证期大高潮（冲大推起飞）：爆发足以引爆评论区的阶段大爽点与身份曝光/越级碾压，同时自然掀开更大地图与新期待。"
        ),
        "chapters_rule": (
            "【番茄 2000 字短章施工铁律】\n"
            "- 每章瞄准 2000–2300 字手机竖屏阅读习惯；章名要直白吸睛带冲突或反差笑点（如「第1章 刚觉醒F级废物，反手抽出核弹词条？」「第2章 校花退婚？不好意思我先退！」），严禁 4 字文青章名（如「绝境入局」「借规反制」）。\n"
            "- 每章目标必须写清：开篇 300 字冲突切口 → 压迫/挑衅 → 亮挂预期违背与围观震惊 → 实利落袋 + 章末硬卡点钩子。"
        ),
        "audit_focus": "本书目标平台为【番茄小说】（免费信息流高完读算法）：请重点苛审前300字有没有立刻进冲突/亮底牌、是否文青腔说教或砖墙长段（单段超过100字扣分）、主角有没有憋屈受气、每400字有没有情绪爽点与章末追读钩子；不要用慢热严肃文学标准误伤爽快短句！",
    },
    "qidian": {
        "id": "qidian",
        "label": "起点中文网",
        "default_wpc": 3000,
        "default_preset": "qidian-platinum-pitch",
        "default_suite": "qidian-xuanhuan-power",
        "fast_dopamine": False,
        "title_rule": (
            "【起点中文网书名铁律】\n"
            "- 走两大高订阅派系之一：① 4–7 字大气凝练意象流（如《玄鉴仙族》《夜无疆》《捞尸人》《深海余烬》《青山》）；② 7–12 字精悍反套路/设定直给流（如《苟在武道世界成圣》《没钱修什么仙？》）。\n"
            "- 忌廉价低幼口水标题党，书名需自带世界观厚度、辨识度与老书虫信任感。"
        ),
        "golden_finger_rule": (
            "【起点金手指铁律】机制清晰有新意、成长阶梯严密，具备清晰边界或代价权衡（防止 30 万字后战力通胀崩盘），鼓励主角靠智商与体系规则放大金手指价值。"
        ),
        "world_and_cast_rule": (
            "【起点世界观与群像铁律】世界观与力量/社会生态须自洽有纵深，势力之间有真实资源博弈；反派与配角智商在线、有独立利益诉求，绝不无脑降智送经验。"
        ),
        "outline_beats_rule": (
            "【起点长篇签约与上架节奏】\n"
            "- 1. 黄金三章与内投前 3 万字：迅速立住主角处境、金手指玩法与世界观独特质感，拿稳签约内投。\n"
            "- 2. 卷中势力交锋与地图拓展：小舞台收束后平滑过渡到更大宗门/城市/阵营棋盘。\n"
            "- 3. 上架前大蓄势（约 12–15 万字）：埋设多重悬念与强敌压迫，拉满首订期待。\n"
            "- 4. 卷末大高潮与境界/格局跃迁：彻底回收本卷伏笔并打开下一卷更高维地图。"
        ),
        "chapters_rule": (
            "【起点 3000 字长章施工铁律】逻辑严密、细节扎实、伏笔公平铺陈，兼顾剧情推进与世界观自然渗透，每章有明确冲突进展与章尾悬念。"
        ),
        "audit_focus": "本书目标平台为【起点中文网】（付费订阅长线精品）：请重点苛审世界观与力量体系是否自洽、配角与反派是否智商在线不降智、节奏是否拖沓注水、伏笔铺垫与章尾追读钩子是否到位。",
    },
    "jinjiang": {
        "id": "jinjiang",
        "label": "晋江文学城",
        "default_wpc": 3000,
        "default_preset": "jinjiang-tension-cast",
        "default_suite": "jinjiang-emotional-subtext",
        "fast_dopamine": False,
        "title_rule": (
            "【晋江文学城书名铁律】\n"
            "- 长度 6–12 字，克制、有画面感/宿命张力或直戳核心人设萌点（如《偏偏宠爱》《错咬》《弟弟为何这样？》《难哄》）。\n"
            "- 严禁男频暴力打脸风或浮夸土味霸总标题，重人设反差、CP 感与氛围记忆点。"
        ),
        "golden_finger_rule": (
            "【晋江核心机制/筹码铁律】可以是身份错位、特殊羁绊、穿书先知、事业底牌或轻幻想异能；核心作用是制造男女主/核心双人不得不绑定的张力与女主清醒独立成长，严禁枯燥男频数值面板刷屏。"
        ),
        "world_and_cast_rule": (
            "【晋江人设与情感张力铁律】人设高于一切：清醒有主见的主角 + 极强反差感/宿命感的另一方（如清冷克制却只对主角失控、钓系与宿敌双向博弈），配角立体有尊严，严禁低智雌竞和油腻爹味说教。"
        ),
        "outline_beats_rule": (
            "【晋江高收藏情感与事业双线节奏】\n"
            "- 1. 惊艳初遇与立场错位（第 1–3 章）：迅速立住主角鲜活人设与双人关系张力。\n"
            "- 2. 危机/利益绑定与极限推拉（前中段）：事业破局与克制试探交织，酸涩与心动并行。\n"
            "- 3. 秘密揭开/掉马与情感破防（中后段）：误会升级或立场撕裂，引出高能情感爆发与偏爱护短。\n"
            "- 4. 双向奔赴与事业高光（卷末高潮）：人格独立、事业登顶与感情唯一性双重兑现。"
        ),
        "chapters_rule": (
            "【晋江章纲施工铁律】每章同步推进「现实事件/事业线」与「人物关系微妙升温/拉扯线」，注重对话潜台词、微动作与情绪余韵，严禁脱离剧情的空洞工业糖精。"
        ),
        "audit_focus": "本书目标平台为【晋江文学城】（女性向高口碑）：请重点苛审人设是否立体清醒、CP情感推拉是否有细节潜台词、是否存在油腻霸总套话或低智雌竞、事业线与感情线是否自然咬合。",
    },
    "qimao": {
        "id": "qimao",
        "label": "七猫免费小说",
        "default_wpc": 2200,
        "default_preset": "fanqie-golden3-hook",
        "default_suite": "fanqie-fast-hook",
        "fast_dopamine": True,
        "title_rule": (
            "【七猫免费小说书名铁律（下沉爆款 + 短剧感）】\n"
            "- 长度 10–14 字，极简直白、戏剧对立拉满、自带短剧级冲突网感（如《警报！真龙出狱！》《80大院：踹掉恋爱脑，被大佬宠爆》《重生1982：致富从宠妻开始》）。\n"
            "- 严禁 4–6 字晦涩文青书名，必须一眼看清极致委屈与爽快逆袭！"
        ),
        "golden_finger_rule": (
            "【七猫金手指/底牌铁律】简单直接、开局就能打脸（神医传承、战神底牌、年代重生先知、随身空间、顶级豪门真身份），**绝不加憋屈虐主反噬**，让读者看得扬眉吐气。"
        ),
        "world_and_cast_rule": (
            "【七猫人物与冲突铁律】大白话、强烟火气、极品亲戚/势利眼反派形象鲜明欠揍，主角稳准狠不圣母，绝不弯弯绕绕说文青黑话。"
        ),
        "outline_beats_rule": (
            "【七猫前 30 章短剧级连环反转节奏】\n"
            "- 1. 黄金三章：极致退婚/净身出户/受辱开局 → 亮明神医/重生/底牌瞬间首轮打脸。\n"
            "- 2. 前 10 章：极品亲戚与小反派轮番作死撞铁板，赚钱/治病/护短爽感不断。\n"
            "- 3. 前 30 章：幕后大人物撑腰或真实身份曝光，全家/前任火葬场。\n"
            "- 4. 卷末跃迁：彻底扬眉吐气并切入更大商界/豪门/时代大舞台。"
        ),
        "chapters_rule": (
            "【七猫短段强反转章纲铁律】每章 2000–2500 字，章名直白有火药味，高密度情绪起伏，每章必有一次实打实的反转打脸或发家收获与强钩子。"
        ),
        "audit_focus": "本书目标平台为【七猫免费小说】（下沉强反转+短剧节奏）：请重点苛审是否够直白顺口、冲突是否直接、主角是否圣母犹豫、前300字是否入戏以及章尾悬念是否勾人。",
    },
    "feilu": {
        "id": "feilu",
        "label": "飞卢小说网",
        "default_wpc": 2000,
        "default_preset": "fanqie-golden3-hook",
        "default_suite": "fanqie-fast-hook",
        "fast_dopamine": True,
        "title_rule": (
            "【飞卢小说网书名铁律（极速脑洞/开局王炸）】\n"
            "- 极度直观夸张，采用「题材/身份：开局王炸动作/神级金手指 + 震惊全场结果」（如《全民领主：我的兵种能无限进化》《名义：开局进部，汉大帮献上忠诚》《开局满级悟性，我吓哭全宗门》）。\n"
            "- 严禁含蓄文艺名，必须开篇一秒引爆爽感预期！"
        ),
        "golden_finger_rule": (
            "【飞卢金手指铁律】开局即满级/无限暴击/无敌数据面板，**绝对零憋屈、零虐主、零坑爹反噬**，只留趣味升级任务与更夸张的数值爽感。"
        ),
        "world_and_cast_rule": (
            "【飞卢人物与节奏铁律】直奔主题，省去一切冗长背景科普；主角果断霸气、数据面板与全场震惊反应拉满。"
        ),
        "outline_beats_rule": (
            "【飞卢极速狂飙节奏】\n"
            "- 1. 第 1–3 章：开局王炸绑定无敌系统，当场起飞震惊所有人。\n"
            "- 2. 第 4–10 章：数值暴涨连续碾压，收服势力/震撼全网。\n"
            "- 3. 上架前大高潮：正面横推顶尖强敌，登顶当前地图战力/权力巅峰。\n"
            "- 4. 跨界/万界扩张：开启更宏大的诸天/星际/更高层级碾压舞台。"
        ),
        "chapters_rule": (
            "【飞卢 2000 字极速章纲铁律】章名直接带爆点，开篇零废话、数据面板直观暴涨、全程无憋屈、每章留震惊级断章钩子。"
        ),
        "audit_focus": "本书目标平台为【飞卢小说网】（极速无敌爽文）：请重点苛审节奏是否足够快、有没有让主角吃瘪憋屈的毒点、爽点与面板反馈是否足够直观刺激。",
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
    return "qidian"


def _platform_profile(platform_id: str | None) -> dict[str, Any]:
    return PLATFORM_PROFILES.get(str(platform_id or "").strip().lower(), PLATFORM_PROFILES["qidian"])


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
            "【黄金三章铁律】第1章前300字必须直接抛出生死困局、当众羞辱或离奇异变并亮出金手指，严禁长篇世界观科普；"
            "第2章立刻首次反击打脸兑现情绪爽点；第3章扩大战果并甩出诱人追读硬钩子。"
        ),
    },
    {
        "id": "fun-cheat-trigger",
        "label": "⚡ 零憋屈趣味触发金手指",
        "target": "bible",
        "snippet": (
            "【趣味金手指防憋屈】金手指用「好玩触发条件/节奏阀门」（如让反派破防攒情绪值、花钱百倍返现、每日三条叛逆选项）来控节奏，"
            "严禁为了虐主强行塞入折寿、吐血、失忆等憋屈反噬！"
        ),
    },
    {
        "id": "short-chapter-crowd-shock",
        "label": "📱 2000字短章三拍与围观震惊",
        "target": "bible",
        "snippet": (
            "【手机竖屏高频爽感】按 2000 字短章编排「挑衅压迫 → 亮挂反转 → 路人/弹幕/反派阶梯式震惊 → 收益落袋」三拍闭环，"
            "每 300–500 字给一个情绪波峰或笑点，章尾卡在最吊胃口的瞬间。"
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
        "id": "seed-fanqie-gaowu",
        "platform": "fanqie",
        "genre": "都市异能",
        "channel": "male",
        "tropes": ["都市高武", "面板加点"],
        "title_hint": "高武：让你觉醒废品，你反手召唤核武？",
        "golden_finger": "万物词条无限强化面板：每次被嘲讽或击败对手就能攒强化点，把最烂F级铁片一路点成灭世神兵",
        "seed": "去番茄发书的都市高武爽文：全校觉醒仪式上主角抽到最废的F级铁锈天赋被当众退学羞辱，转头激活万物无限强化面板，随手给生锈菜刀点出+99词条一刀劈开测力碑！",
    },
    {
        "id": "seed-fanqie-guaitan",
        "platform": "fanqie",
        "genre": "诸天无限",
        "channel": "male",
        "tropes": ["规则怪谈", "搞笑整活"],
        "title_hint": "规则怪谈：我的选项有点叛逆",
        "golden_finger": "叛逆提示系统：每次怪谈危机都会弹出一条离谱的“作死叛逆选项”，只要敢照做不仅免疫诡异必杀，还能当场反向收服诡异",
        "seed": "去番茄发书的规则怪谈脑洞文：全球直播降临诡异副本，龙国连输三局全民绝望，主角被抽中后眼前跳出隐藏叛逆选项——规则叫别开门，系统叫他开门给诡异一个大逼兜还问对方买不买保险！",
    },
    {
        "id": "seed-fanqie-xinsheng",
        "platform": "fanqie",
        "genre": "现言豪门",
        "channel": "female",
        "tropes": ["偷听心声", "团宠吃瓜"],
        "title_hint": "全家偷听我心声，炮灰真千金成了团宠",
        "golden_finger": "吃瓜吐槽系统：主角以为自己在心里偷偷吐槽全书狗血剧情，殊不知豪门亲哥、冷面总裁和恶毒婆婆全能听见她的心声",
        "seed": "去番茄发书的女频穿书甜爽文：女主穿成刚被认回豪门就会被假千金坑死的炮灰真千金，本想拿钱躺平摆烂，却不知全家都能听见她心里疯狂剧透渣男和绿茶的真面目，结果全员觉醒把她宠上天！",
    },
    {
        "id": "seed-fanqie-daoye",
        "platform": "fanqie",
        "genre": "都市异能",
        "channel": "male",
        "tropes": ["两界倒爷", "系统流"],
        "title_hint": "两界倒爷：一箱方便面换走女帝传国玉玺",
        "golden_finger": "双界杂货铺传送门：能把现代廉价超市物资带去大旱灾荒古代/修仙界换天价古董功法，双向降维暴富",
        "seed": "去番茄发书的两界穿梭爽文：负债倒闭的社区小超市老板发现仓库后门通向闹大饥荒的古代皇城，一箱矿泉水和压缩饼干竟然换回一尊真金玉玺，从此开启现代买豪车、异界养女帝的双向起飞路！",
    },
    {
        "id": "seed-fanqie-80s",
        "platform": "fanqie",
        "genre": "年代种田",
        "channel": "female",
        "tropes": ["年代重生", "发家致富"],
        "title_hint": "重返1982：踹掉渣男后我靠赶海成首富",
        "golden_finger": "随身灵泉渔获探测视野：退潮滩涂底下哪里藏着大黄鱼、野生鲍鱼和沉船老物件一眼看穿，带着全家疯狂致富",
        "seed": "去番茄发书的年代爽文：重生回 1982 年被婆家逼着卖房凑彩礼的那天，女主当场撕毁婚约带着弟弟分家单干，靠着赶海探宝和超前经商脑子承包海产码头，狠狠打脸极品亲戚还被冷面硬汉船长护短宠爆！",
    },
    {
        "id": "seed-fanqie-history",
        "platform": "fanqie",
        "genre": "历史架空",
        "channel": "male",
        "tropes": ["历史脑洞", "基建爽文"],
        "title_hint": "让你去流放边关，你把荒城建成帝国首都？",
        "golden_finger": "工业基建百宝箱：只要收拢流民、修城造炮提升领地繁荣度就能解锁现代高产良种、水泥与火炮图纸",
        "seed": "去番茄发书的历史脑洞爽文：穿成被权臣陷害流放苦寒北境的废皇子，京城所有人都等着看他冻死荒野，三年后朝廷派兵催粮，却傻眼看见荒漠里矗立起钢铁城墙和黑洞洞的红衣大炮！",
    },
    {
        "id": "seed-qidian-xianxia",
        "platform": "qidian",
        "genre": "玄幻修仙",
        "channel": "male",
        "tropes": ["苟道长生", "家族修仙"],
        "title_hint": "苟在修仙界替老祖平账",
        "golden_finger": "因果账簿：可承接他人渡劫欠下的天道因果换取寿元与悟性，需合理周转因果防止天劫叠加",
        "seed": "起点长线修仙：修仙界大能个个欠着天道因果不敢飞升，底层小家族出身的账房弟子偶然得到因果账簿，步步稳健经营家族、周旋各方大能，在真实的修仙生态里苟出一条长生大道。",
    },
    {
        "id": "seed-qidian-coroner",
        "platform": "qidian",
        "genre": "历史架空",
        "channel": "male",
        "tropes": ["硬核智斗权谋", "无系统传统"],
        "title_hint": "大明验骨司",
        "golden_finger": "现代顶尖法医验尸与盐铁财政审计功底，无玄幻外挂，靠硬核考据与派系博弈破案掀桌",
        "seed": "起点硬核历史：嘉靖年间东南倭患与海禁账目纠缠成死局，被贬海县的刑部验骨小官从一具胸口嵌着官造铅弹的“倭寇尸体”里，挖出牵动内阁与江南织造的惊天私银线。",
    },
    {
        "id": "seed-qidian-eldritch",
        "platform": "qidian",
        "genre": "克苏鲁诡异",
        "channel": "suspense",
        "tropes": ["克系序列晋升", "悬疑智斗"],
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
        "channel_fit": "番茄男女频 / 高武系统 / 规则怪谈 / 偷听心声 / 年代空间 / 两界倒爷",
        "genres": ["都市异能", "诸天无限", "游戏异界", "科幻末世", "年代种田", "玄幻修仙", "现言豪门", "古言宫斗", "历史架空"],
        "linked_suite_id": "fanqie-fast-hook",
        "summary": "专为番茄小说免费信息流与 10 万字验证期算法打造：10–16 字高点击率大白话长书名、零憋屈趣味金手指、前 300 字进冲突亮挂、2000 字短章高频爽点与围观震惊闭环。",
        "system_prompt": (
            "你是深谙 2025–2026 番茄小说巅峰榜、书测点击率（CTR）与 10 万字验证期完读率算法的头部爆款主编。\n"
            "【番茄爆款生死铁律】\n"
            "1. 书名就是广告牌（生死第一关）：拟定书名必须 10–16 字大白话强钩子，前 4 字立见反差或情绪（如《让你代管新兵连，全成特种兵了？》《规则怪谈：我的选项有点叛逆》《全家偷听我心声，炮灰真千金成了团宠》）。⛔ 严禁起 4–7 字文青短名，严禁《XX录》《XX簿》《XX手札》《XX档案》《XX司》！\n"
            "2. 金手指要「0.5 秒看懂 + 零憋屈 + 爽且好玩」：通过趣味触发规则/爽感阀门控节奏（如花钱百倍返现、反派破防攒情绪值、每日叛逆选项、两界物资倒卖），⛔ 严禁为了虐主强行塞入「折寿、吐血、失忆、每次动用都惨烈反噬」等憋屈代价！\n"
            "3. 语言必须极简大白话、极具网感与画面感：⛔ 严禁堆砌“利益断层、执律司、底层公理、破规立威、回声测试、幕后执棋者”等装腔作势的企划黑话！\n"
            "4. 黄金三章 + 10 万字验证期节奏：第 1 章前 300 字进冲突、前 800 字亮金手指；第 2 章立刻首波打脸兑现情绪价值；第 3 章收益落袋并抛大钩子；每章适配 2000 字手机竖屏短章，第 4–10 章连环小高潮保读完率，3 万字一测爆点、10 万字验证期大高潮！\n"
            f"5. 反 AI 重名：人名必须顺口接地气，严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等机器高频重名（除非作者指定）。\n"
            "6. 严守作者指定的频道（男频/女频）、点子诉求与视角，只输出严格合法 JSON。"
        ),
        "directions_prompt": (
            "请严格按照番茄小说信息流高点击率、高完读率爆款逻辑，围绕作者的一句话点子构思 3 套一眼上头、马上能过书测的立项方案：\n"
            "- 方案 1：主打【极致身份反差 + 开局直给亮挂打脸】；\n"
            "- 方案 2：主打【脑洞整活 / 偷听心声 / 信息差降维碾压 + 围观震惊喜剧感】；\n"
            "- 方案 3：主打【绝境翻盘 / 物资倒爷 / 囤货基建滚雪球爆爽流】。\n"
            "每套方案必须给出：10–16 字番茄高点击率大白话书名（绝不准用 4–6 字文青名）、一句让普通读者 3 秒上头的钩子、爽且好玩的零憋屈金手指与趣味触发条件、极度欠揍让人想看他被打脸的初期极品/对手、精准到前 300 字的黄金三章爽点拆解、支撑 10 万字验证期起飞的大期待感，以及主编从「书名点击率 + 前10章读完率」角度的毒辣评分与实操建议！"
        ),
        "bible_prompt": (
            "请严格用番茄爆款实操大白话展开设定、总纲与章纲：全程零文青黑话、零折寿虐主憋屈设定；总纲必须对齐「黄金三章加书架 → 第4-10章首秀保完读 → 3万字一测爽点 → 10万字验证期大高潮」四大商业节点；每章适配 2000 字短章，写清直白吸睛章名、开篇 300 字冲突、主角亮挂反转、路人/反派震惊打脸和章末硬卡点钩子。"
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
            "1. 诡异感来自「熟悉日常里的微小错位」，所有异常守则或超自然规则必须自洽且留有可推演的漏洞。\n"
            "2. 公平线索反转：主角破局依靠前文可见的客观细节、时间差或规则字眼漏洞，不靠凭空瞎猜。\n"
            "3. 按目标平台灵活调语域：若发番茄/脑洞站则书名直白抓人、节奏快爽带互动感；若发起点则重冷峻氛围与长线克系世界观。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频重名（除非作者指定）。\n"
            "5. 严格遵守作者指定人称视角与篇幅目标，只输出合法 JSON。"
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
            "1. 人物有鲜明欲望与性格记忆点，剧情由具体目标与冲突环环推进，不用“然后……接着……”凑流水账。\n"
            "2. 严格贴合用户目标平台的书名规律与语言风格，坚决去掉空洞的企划黑话与 AI 模板句。\n"
            "3. 每一阶段胜利都顺理成章引出更大的舞台或更刺激的悬念，撑得起长篇连载。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
            "5. 严守作者人称视角与规模要求，只返回严格合法 JSON。"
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
            "你是深耕晋江高收藏高口碑与爆款女频赛道的资深情感与群像总编辑。\n"
            "【女频爆款立项铁律】\n"
            "1. 人设张力第一：主角必须独立清醒有鲜明萌点或爽点，核心 CP 需有极强的身份错位、性格反差与不得不绑定的现实/危机纽带。\n"
            "2. 事业/搞钱/破局线与感情拉扯深度咬合：每一次试探、偏爱、护短或追妻火葬场都发生在具体事件交锋里，严禁悬浮工业糖精和油腻霸总爹味台词。\n"
            "3. 书名按目标平台精准适配：发晋江走 6–12 字克制张力/诗意萌点风；发番茄女频走 10–16 字直白爽感大白话风（如读心/退婚/年代致富/真假千金）。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
            "5. 严守作者感情线设定与人称视角，只输出合法 JSON。"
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
            "1. 冲突必须落在真实具体的钱粮、兵权、税赋、科举、军工基建或生存危机上，让人看得过瘾又有信服力。\n"
            "2. 对手与盟友都有明确利益算盘，主角破局靠见识、谋略、实利或超前技术降维打击。\n"
            "3. 按目标平台适配风格：发起点重考据厚重与大气短书名；发番茄重脑洞降维基建、打脸权臣爽感与 10–16 字直白反差书名。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
            "5. 严守作者人称视角与体量目标，只返回严格合法 JSON。"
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


def _is_max_tokens_range_error(msg: str) -> bool:
    return bool(re.search(
        r"max_tokens|max_completion_tokens|maximum|range|有效范围|exceeds|must be <=|less than or equal|4096|8192",
        str(msg or ""),
        flags=re.IGNORECASE,
    ))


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
) -> tuple[dict[str, Any] | None, str]:
    caps = moyu_provider.resolve_model_capabilities(
        str(cfg.get("model") or ""),
        str(cfg.get("base_url") or ""),
    )
    cap_out = int(caps.get("max_output_tokens") or 0)
    first_max = min(64000, max(preferred_max_tokens, cap_out)) if cap_out > 0 else preferred_max_tokens
    tiers = [first_max]
    for fallback_cap in (16384, 8192, 4096):
        if fallback_cap < tiers[-1]:
            tiers.append(fallback_cap)

    last_err: Exception | None = None
    for idx, tok_limit in enumerate(tiers):
        runtime_cfg = dict(cfg)
        runtime_cfg["connect_timeout"] = 15
        runtime_cfg["idle_timeout"] = idle_timeout
        runtime_cfg["total_timeout"] = total_timeout
        try:
            reply = moyu_provider.call_chat_completion(
                runtime_cfg,
                [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                task="outline",
                response_format="text",
                max_tokens=tok_limit,
                stream=True,
                parameters={"temperature": temperature},
            )
            raw_text = str(reply.get("text") or "")
            parsed = _strip_think_and_parse_json(raw_text)
            return parsed, raw_text
        except Exception as exc:
            last_err = exc
            if idx + 1 < len(tiers) and _is_max_tokens_range_error(str(exc)):
                continue
            raise
    if last_err is not None:
        raise last_err
    return None, ""


def _clean_conception_name(raw: Any) -> str:
    text = re.sub(r"[（(][^）)]*[）)]", "", str(raw or "").strip())
    text = re.split(r"[、,，/｜|·\s]", text)[0].strip()
    if not text or len(text) > 24 or text in _CONCEPTION_GENERIC_NAMES:
        return ""
    return text


def _format_conception_spec_summary(spec: Mapping[str, Any]) -> str:
    channel = str(spec.get("channelLabel") or spec.get("channel") or "长篇连载").strip()
    genre = str(spec.get("genre") or "玄幻修仙").strip()
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_text = " + ".join(tropes) if tropes else "传统主线"
    pov = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    total_ch = max(3, min(5000, int(spec.get("totalChapters") or 300)))
    total_vol = max(1, min(60, int(spec.get("totalVolumes") or max(1, round(total_ch / 50)))))
    wpc = max(1000, min(10000, int(spec.get("wordsPerChapter") or 3000)))
    wan = round(total_ch * wpc / 10000, 1)
    wan_txt = f"{int(round(wan))} 万字" if wan >= 10 else f"{wan:g} 万字"
    return f"{channel} · {genre} · {trope_text} · {pov} · 共 {total_vol} 卷 · 预计 {total_ch} 章（单章 {wpc} 字，约 {wan_txt}）"


def _build_conception_directions_messages(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
    preset: Mapping[str, Any],
    custom_prompts: Mapping[str, Any] | None = None,
) -> tuple[str, str]:
    cp = custom_prompts if isinstance(custom_prompts, Mapping) else {}
    plat_id = _resolve_platform_id(spec, seed_idea, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    effective_preset = _get_conception_preset(plat["default_preset"]) if (
        plat_id in {"fanqie", "qimao", "feilu"} and str(preset.get("id") or "") == "qidian-platinum-pitch"
    ) else preset
    sys_prompt = str(cp.get("system_prompt") or effective_preset["system_prompt"]).strip()
    dir_prompt = str(cp.get("directions_prompt") or effective_preset["directions_prompt"]).strip()
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_text = "、".join(tropes) if tropes else "紧贴点子与目标平台热门元素自动发挥"
    title_line = (
        f"暂定书名：《{title}》（可沿用，也请按目标平台爆款书名公式在 suggested_title 中给出更具点击率的新书名）"
        if title
        else f"暂定书名：作者尚未起名，请你严格按【{plat['label']}】爆款书名铁律为每套方案拟定 1 个高点击率书名填入 suggested_title！"
    )
    seed_line = f"作者核心点子 / 脑洞：\n{seed_idea}" if seed_idea else "作者暂未填具体点子，请结合目标平台当下最爆赛道自由构思 3 个极具点击率的新鲜脑洞。"
    gf = str(spec.get("goldenFinger") or "").strip()
    hero_hint = str(spec.get("protagonistName") or "").strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    raw_arch = str(spec.get("archetype") or "").strip()
    raw_rom = str(spec.get("romance") or "").strip()
    raw_pace = str(spec.get("pacing") or "").strip()
    style_hints: list[str] = []
    if raw_arch and raw_arch not in {"auto", "不限"}:
        style_hints.append(f"主角底色「{raw_arch}」")
    if raw_rom and raw_rom not in {"auto", "不限"}:
        style_hints.append(f"感情线「{raw_rom}」")
    if raw_pace and raw_pace not in {"auto", "不限"}:
        style_hints.append(f"节奏「{raw_pace}」")
    style_line = "｜".join(style_hints) if style_hints else "完全顺着作者点子与目标平台调性自然发挥，不要擅自套入刻板模板"
    cost_schema = (
        "趣味触发条件、冷却或爽点放大规则（严禁写折寿/吐血/失忆等虐主代价）"
        if plat["fast_dopamine"]
        else "清晰的成长边界、冷却条件或代价约束"
    )
    conflict_schema = (
        "贯穿全书的爽点升级主线与大期待感"
        if plat["fast_dopamine"]
        else "贯穿全书的核心矛盾与成长主线"
    )
    schema_hint = (
        '{"directions":['
        f'{{"suggested_title":"严格符合【{plat["label"]}】点击率公式的爆款书名","title":"4-10字方案切入角",'
        '"tag":"平台赛道短标签",'
        '"high_concept":"一句让读者 0.5 秒上头的大白话卖点钩子","core_selling_point":"目标读者画像、爽点引擎与差异化爆点",'
        '"premise":"180-320字清晰生动的故事主线（大白话，禁用企划黑话）",'
        '"protagonist":{"name":"接地气好记主角名","identity":"身份反差","personality":"鲜活性格","desire":"迫切目标","flaw":"可爱执念或性格萌点/软肋"},'
        '"antagonist":{"name":"初期极品或强劲对手","identity":"身份与关系","conflict_drive":"为何找主角麻烦的直白动机"},'
        f'"golden_finger":{{"name":"一眼看懂的金手指/核心能力名","mechanism":"具体玩法与首章就能用的爽点","upgrade_path":"前中后期玩法升级","hard_cost":"{cost_schema}"}},'
        '"world_rule":"三句话讲清的核心舞台与规矩","location":"开篇具体场景",'
        f'"conflict":"{conflict_schema}","hook":"第1章结尾让人忍不住点下一章的硬钩子",'
        '"golden_three_chapters":["第1章：前300字切口与亮金手指","第2章：首次痛快反击/打脸兑现","第3章：扩大战果与大悬念钩子"],'
        '"foreshadowing":"吊足胃口的中后期大爆点伏笔",'
        '"chief_editor_score":86,"chief_editor_verdict":"平台主编实话点评：书名点击率亮点与开书避坑提醒"}'
        "]}"
    )

    user_prompt = "\n".join([
        dir_prompt,
        "",
        f"【目标发书平台强制准则：{plat['label']}】",
        plat["title_rule"],
        plat["golden_finger_rule"],
        plat["world_and_cast_rule"],
        "",
        "【本次立项输入资料】",
        f"- 目标发书平台：{plat['label']}（建议单章 {plat['default_wpc']} 字）",
        f"- {title_line}",
        f"- 立项规格总览：{_format_conception_spec_summary(spec)}",
        f"- 核心流派标签：{trope_text}",
        f"- 叙事人称：{pov_label}",
        f"- 金手指构想：{gf or ('作者留空，请你设计一眼看懂、零憋屈且好玩能连环出爽点的金手指' if plat['fast_dopamine'] else '作者留空，请你为每套方案设计独特且可持续成长的金手指/破局筹码')}",
        f"- 主角与风格倾向：{('指定主角名「' + hero_hint + '」，') if hero_hint else '主角姓名由你起名（接地气易记、严禁烂大街重名），'}{style_line}",
        f"- {seed_line}",
        "",
        "【输出契约】",
        f"请严格只返回一个包含 3 套截然不同方案的合法 JSON 对象（不要 Markdown 围栏，不要前后解释），字段结构如下：\n{schema_hint}",
    ])
    return sys_prompt, user_prompt


def _build_offline_conception_directions(
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
) -> list[dict[str, Any]]:
    genre = str(spec.get("genre") or "玄幻修仙").strip() or "玄幻修仙"
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_tag = "·".join(tropes[:2]) if tropes else genre
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    gf_hint = str(spec.get("goldenFinger") or "").strip()
    hero_custom = str(spec.get("protagonistName") or "").strip()
    plat_id = _resolve_platform_id(spec, seed_idea)
    plat = _platform_profile(plat_id)

    if plat["fast_dopamine"]:
        # 番茄 / 七猫 / 飞卢 离线预演池：接地气人名 + 10-16字吸量长书名 + 零憋屈趣味金手指
        fast_pools: dict[str, tuple[list[str], list[str], list[str], list[str]]] = {
            "都市异能": (["陈阳", "周明", "林小满"], ["江城高武觉醒台", "南郊老旧社区超市", "第七异常收容局"], ["张少华", "势利眼表哥", "黑心武馆教头"], ["高武：让你觉醒废品，你反手点出神级词条？", "两界倒爷：我用泡面换走异界半壁江山", "大一实习，你跑去749把邪神当宠物养？"]),
            "诸天无限": (["赵川", "陆鸣", "许安"], ["零号规则怪谈直播间", "幸福小区404室", "诡异医院值班室"], ["高傲外国天选者", "诡异房东", "恶毒监管员"], ["规则怪谈：我的选项有点叛逆", "让你遵守怪谈规则，你反手把诡异气哭了？", "全球直播：别人求生我靠整活通关怪谈"]),
            "现言豪门": (["苏晚", "姜糖", "许知夏"], ["豪门认亲宴大厅", "离婚冷静期民政局门口", "京圈顶级拍卖会"], ["绿茶假千金", "傲慢渣男未婚夫", "偏心豪门养母"], ["全家偷听我心声，炮灰真千金成了团宠", "离婚后，禁欲大佬每天都在求复婚", "假千金被赶出门后，亿万首富跪求我回家"]),
            "古言宫斗": (["沈青禾", "苏绵绵", "陆明珠"], ["侯府退婚正厅", "流放北境破官道", "京城御赐药铺"], ["白莲花庶妹", "薄情世子未婚夫", "贪心恶毒继母"], ["穿成恶毒女配后，全家偷听我心声翻盘了", "流放逃荒：我靠千亿超市空间带全家吃肉", "踹掉渣男世子后，冷面摄政王天天来蹭饭"]),
            "年代种田": (["林招娣", "周向阳", "苏红梅"], ["1982浙东红星渔村", "八零大院筒子楼", "公社供销社门口"], ["吸血极品婆家", "眼红村霸亲戚", "势利眼知青"], ["重返1982：踹掉渣男后我靠赶海成首富", "80大院：我靠随身空间带全家顿顿吃肉", "重生八零：靠前世记忆我成了万元户"]),
            "历史架空": (["赵恒", "周安", "陈平"], ["北境苦寒流放荒城", "大乾午门天牢", "江南破败小县衙"], ["跋扈权臣管家", "夺嫡恶毒皇兄", "贪腐知府"], ["让你去流放边关，你把荒城建成帝国首都？", "历史脑洞：让你监国，你造出红衣大炮了？", "穿成废太子：我靠工业数据库横扫六国"]),
            "科幻末世": (["周野", "陈峰", "林舟"], ["极寒降临前七天城东仓库", "废土地下防空堡垒", "末日高速服务区"], ["吸血前女友一家", "黑心房产老板", "嚣张小区恶霸"], ["末世前七天，我借千亿搬空全球超市仓库", "零下八十度：我在堡垒吃火锅，极品全跪了", "天灾求生：我的随身空间能无限复制物资"]),
            "玄幻修仙": (["王平安", "陈大牛", "李长青"], ["外门杂役灵田", "宗门测灵大殿", "荒废山神破庙"], ["仗势欺人内门师兄", "势利眼管事长老", "退婚宗门天骄"], ["修仙：让你当杂役种地，你种出满院仙帝？", "开局绑定情绪值系统，我气哭全宗老祖", "苟在宗门签满十年，出山一剑斩碎仙门"]),
        }
        heroes, places, foes, auto_titles = fast_pools.get(
            genre,
            (["陈阳", "周明", "苏晚"], ["江城老街", "觉醒测试广场", "繁华商业大厅"], ["势利眼极品亲戚", "傲慢大少", "黑心上司"], [
                f"让你在{genre}当炮灰，你反手无敌全场了？",
                f"{genre}：开局觉醒离谱金手指，全网看傻了",
                f"穿进{genre}第一天，我靠反差操作直接起飞",
            ]),
        )
        seed_brief = seed_idea[:120] if seed_idea else f"一本瞄准{plat['label']}高完读率的{genre}爆款爽文"
        gf_base = gf_hint or "反派破防情绪值面板（只要让对手吃瘪、打脸极品或制造全场震惊就能疯狂暴涨强化点，直接兑换神级奖励）"
        angles = [
            ("直给打脸爽感线", f"{plat['label']}强打脸", 88, f"书名 0.5 秒直戳痛点，开局 300 字亮挂零憋屈，极易跑通{plat['label']}前 10 章留存！"),
            ("反差整活爆笑线", f"{plat['label']}脑洞整活", 86, "喜剧反差+围观震惊感拉满，天然适合评论区刷梗和短视频推书，留存天花板高！"),
            ("滚雪球暴富/升级线", f"{plat['label']}滚雪球", 84, "每一章都有实打实的面板/资产/地位收获，十万字验证期追读稳，注意节奏保持紧凑！"),
        ]
        out_fast: list[dict[str, Any]] = []
        for idx, (route_name, style_tag, score, verdict) in enumerate(angles):
            hero = hero_custom or heroes[idx % len(heroes)]
            place = places[idx % len(places)]
            foe = foes[idx % len(foes)]
            sug_title = title or auto_titles[idx % len(auto_titles)]
            out_fast.append({
                "id": f"dir-offline-{idx + 1}",
                "suggested_title": sug_title,
                "title": route_name,
                "tag": f"{trope_tag} · {style_tag}",
                "high_concept": f"{hero}在{place}惨遭{foe}当众刁难，反手亮出「{gf_base[:34]}」，直接把全场看傻！",
                "core_selling_point": f"纯正{plat['label']}爆款基因：0.5 秒看懂、前 300 字爆发冲突、零憋屈当场打脸、2000 字短章爽感密集！",
                "premise": f"{seed_brief}。开局在{place}，{hero}被{foe}踩到泥里百般羞辱，所有人都以为他彻底完了，没想到{hero}当场激活「{gf_base}」。不废话、不忍气吞声，{hero}一路用反常识神操作把极品与反派脸都打肿，带着实打实的收益和全场震惊一路起飞！",
                "protagonist": {
                    "name": hero, "identity": f"{place}逆袭主角", "personality": "果断爽利、有仇当场报、绝不圣母",
                    "desire": "当场打脸极品翻身逆袭，把资源与话语权全攥回自己手里",
                    "flaw": "护短嘴毒、最看不得别人装逼，但吃软不吃硬",
                },
                "protagonist_name": hero,
                "antagonist": {
                    "name": foe, "identity": "开局最欠揍的极品/打脸对照组",
                    "conflict_drive": f"贪婪势利、自以为稳吃{hero}，拼命往主角枪口上撞",
                },
                "golden_finger": {
                    "name": gf_hint[:14] if gf_hint else "情绪值无限暴击面板",
                    "mechanism": gf_base,
                    "upgrade_path": "初阶小打脸攒资源 → 中阶越级碾压震惊全城 → 高阶解锁隐藏词条横推大地图",
                    "hard_cost": "趣味触发条件：必须主动搞事打脸、让对手破防或完成奇葩反差任务才能暴涨进度（绝无折寿虐主反噬）",
                },
                "world_rule": f"{place}表面人人踩低捧高，其实全看硬实力与底牌，谁能打破常规谁就是全场焦点。",
                "location": place,
                "conflict": f"{foe}和背后靠山轮番上门找茬，反倒一次次沦为{hero}升级刷爽点的垫脚石。",
                "hook": f"第 1 章结尾，{hero}刚随手露出一手逆天操作，全场瞬间死寂，{foe}手里的杯子“啪”地摔了个粉碎！",
                "golden_three_chapters": [
                    f"第1章：前 300 字直入{place}当众羞辱/退婚/危机现场，{hero}瞬间激活「{gf_base[:22]}」，章尾卡在反击前一秒。",
                    f"第2章：当众亮出底牌反手狠狠打脸{foe}，围观群众从嘲笑到彻底傻眼，首波情绪爽点拉满！",
                    f"第3章：第一桶金/首份重磅奖励落袋，刚准备收场却引来更大佬亲自找上门，甩出超强加书架钩子。",
                ],
                "foreshadowing": f"主角的离谱金手指在 10 万字验证期前夕解锁隐藏终极形态，牵出更震撼的大舞台与隐藏身世！",
                "chief_editor_score": score,
                "chief_editor_verdict": f"{plat['label']}主编评估（本地预演）：{verdict}",
            })
        return out_fast

    # 起点 / 晋江 等长线精品离线池（彻底清除二代 AI 烂大街名与克系黑话）
    pools: dict[str, tuple[list[str], list[str], list[str], list[str]]] = {
        "玄幻修仙": (["季伯安", "谢青岩", "陈平安"], ["白玉京外城坊市", "北溟灵矿营", "青州小家族祠堂"], ["司寇明", "内门执法堂主", "金丹老祖亲传"], ["苟在修仙界替老祖平账", "灵田问道", "长生账簿"]),
        "都市异能": (["周屿", "程远", "许知年"], ["江城旧船厂", "南港夜班地铁站", "第七异常物证仓"], ["秦骁", "异常清算专员", "黑市收容掮客"], ["万物补丁师", "城市异常物档案", "我在七号站修补世界"]),
        "诸天无限": (["唐叙", "黎青梧", "陆铮"], ["零号环线末班车", "十三号钟表回廊", "灰雾中转站"], ["白枭", "高维审计官", "红牌清道夫"], ["无限条款漏洞", "零号环线", "高维死契"]),
        "悬疑推理": (["宋庭深", "贺昭", "陆寻"], ["临江旧法医室", "北站停运邮局", "青石巷典当行"], ["杜明远", "匿名寄信人", "旧案善后组长"], ["无声证词", "零点密室回声", "旧案复勘"]),
        "克苏鲁诡异": (["乔默生", "闻人景", "顾寒舟"], ["潮汐孤岛灯塔", "雾岬疗养院", "沉钟修道院"], ["潮汐教团祭司", "旧日抄经人", "雾港治安官"], ["深海灯油守则", "雾岬值班日志", "沉钟海域"]),
        "历史架空": (["崔少游", "魏承嗣", "杨慎之"], ["两淮盐政转运司", "雁门军械库", "京畿大理寺"], ["严世昌", "江南织造总管", "枢密院承旨"], ["大明验骨司", "山河算策", "盐铁暗战"]),
        "古言宫斗": (["姜拂衣", "柳清嘉", "谢明昭"], ["东宫起居注阁", "朱雀坊药肆", "尚宫局藏书楼"], ["萧景珩", "贵妃母族长史", "御前女官长"], ["错诏", "凤阙算盘", "玉阶逢春"]),
        "现言豪门": (["许清禾", "姜知微", "沈知意"], ["陆家嘴投行顶层", "港岛旧拍卖行", "京城古建修复院"], ["周叙白", "对家并购合伙人", "家族信托执行官"], ["并购案里的前任", "失控合约", "偏偏招惹"]),
    }
    heroes, places, foes, auto_titles = pools.get(
        genre,
        (["季伯安", "唐叙", "许清禾"], ["旧城钟表局", "临海货运码头", "老街档案馆"], ["司寇明", "特派审计员", "幕后掮客"], ["长夜弈局", "破局之人", "山河暗涌"]),
    )
    seed_brief = seed_idea[:110] if seed_idea else f"围绕「{genre} / {trope_tag}」构建扎实冲突与立体人设"
    gf_base = gf_hint or "独特机制/破局底牌（前期精准保命破局，随剧情层层升级）"
    angles = [
        ("高概念硬核破局", "强冲突逆袭", 86, "开局切口干脆有力，体系成长线扎实，注意前 3 万字保持节奏密度。"),
        ("信息差与智斗反杀", "智斗掀桌流", 84, "以弱撬强的信息差爽感强，要确保反转线索在前文自然铺过。"),
        ("群像成长与长线格局", "长线精品流", 82, "长线地图拓展空间最足，开局前三章需抓紧核心矛盾避免慢热。"),
    ]
    out: list[dict[str, Any]] = []
    for idx, (route_name, style_tag, score, verdict) in enumerate(angles):
        hero = hero_custom or heroes[idx % len(heroes)]
        place = places[idx % len(places)]
        foe = foes[idx % len(foes)]
        sug_title = title or auto_titles[idx % len(auto_titles)]
        out.append({
            "id": f"dir-offline-{idx + 1}",
            "suggested_title": sug_title,
            "title": route_name,
            "tag": f"{trope_tag} · {style_tag}",
            "high_concept": f"以{pov_label}切入：{hero}在{place}身陷危局，凭借「{gf_base[:36]}」反将{foe}一军。",
            "core_selling_point": f"贴合{plat['label']}高粘性读者审美：人设鲜活、逻辑扎实、每章有实质推进与强追读钩子。",
            "premise": f"采用{pov_label}叙事。{seed_brief}。在{place}，看似不起眼的{hero}被{foe}逼到退无可退，意外掌握了「{gf_base}」的核心门道，一步步在错综复杂的势力格局里站稳脚跟并掀翻旧局。",
            "protagonist": {
                "name": hero, "identity": f"{place}破局者", "personality": "冷静敏锐、目标笃定",
                "desire": "打破眼前的死局与束缚，查明真相并掌握主动权",
                "flaw": "习惯独自兜底、不轻易向人交付后背",
            },
            "protagonist_name": hero,
            "antagonist": {
                "name": foe, "identity": "开局核心对手",
                "conflict_drive": f"为了守住自身既得利益与地盘，必须把{hero}压死在萌芽阶段",
            },
            "golden_finger": {
                "name": gf_hint[:14] if gf_hint else "核心破局机制",
                "mechanism": gf_base,
                "upgrade_path": "初期破局保命 → 中期借势成长 → 后期撬动更大格局",
                "hard_cost": "受资源、时机与规则边界约束，需结合智商与局势精准动用",
            },
            "world_rule": f"{place}表面秩序井然，暗地里各方势力围绕资源与话语权明争暗斗。",
            "location": place,
            "conflict": f"{foe}步步紧逼，{hero}必须在强压下迅速成长并反客为主。",
            "hook": f"第 1 章结尾，{hero}刚迈出破局第一步，门外却传来了远超预料的变故。",
            "golden_three_chapters": [
                f"第1章：开篇直入{place}危机现场，{foe}施压逼出矛盾，{hero}首次显露底牌。",
                f"第2章：{hero}摸清局势弱点，巧妙利用信息差完成首次反制。",
                f"第3章：首轮冲突漂亮收尾，同时揭开牵动本卷主线的深层悬念。",
            ],
            "foreshadowing": f"{hero}开局握住的关键线索，在卷末反转指向更大的隐藏势力与秘密。",
            "chief_editor_score": score,
            "chief_editor_verdict": f"{plat['label']}主编评估（本地预演）：{verdict}",
        })
    return out


def _normalize_conception_directions(
    raw_items: Sequence[Any],
    *,
    title: str,
    seed_idea: str,
    spec: Mapping[str, Any],
) -> list[dict[str, Any]]:
    fallback = _build_offline_conception_directions(title=title, seed_idea=seed_idea, spec=spec)
    normalized: list[dict[str, Any]] = []
    hero_custom = str(spec.get("protagonistName") or "").strip()

    for idx, entry in enumerate(list(raw_items)[:3]):
        base = fallback[idx] if idx < len(fallback) else fallback[0]
        if not isinstance(entry, Mapping):
            continue
        sug_title = str(entry.get("suggested_title") or title or base["suggested_title"]).strip().strip("《》")[:60]
        raw_title = str(entry.get("title") or entry.get("name") or base["title"]).strip()[:48]
        tag = str(entry.get("tag") or entry.get("style") or base["tag"]).strip()[:36]
        high_concept = str(entry.get("high_concept") or "").strip()[:260]
        selling_point = str(entry.get("core_selling_point") or "").strip()[:360]
        premise = str(entry.get("premise") or entry.get("summary") or "").strip()[:900]
        if not premise and not high_concept:
            continue
        if not premise:
            premise = high_concept

        p_raw = entry.get("protagonist")
        if isinstance(p_raw, Mapping):
            p_name = hero_custom or _clean_conception_name(p_raw.get("name")) or base["protagonist"]["name"]
            protagonist = {
                "name": p_name,
                "identity": str(p_raw.get("identity") or base["protagonist"]["identity"]).strip()[:120],
                "personality": str(p_raw.get("personality") or base["protagonist"]["personality"]).strip()[:120],
                "desire": str(p_raw.get("desire") or base["protagonist"]["desire"]).strip()[:180],
                "flaw": str(p_raw.get("flaw") or base["protagonist"]["flaw"]).strip()[:180],
            }
        else:
            p_name = hero_custom or _clean_conception_name(p_raw) or base["protagonist"]["name"]
            protagonist = {**base["protagonist"], "name": p_name}

        a_raw = entry.get("antagonist")
        if isinstance(a_raw, Mapping):
            antagonist = {
                "name": str(a_raw.get("name") or base["antagonist"]["name"]).strip()[:60],
                "identity": str(a_raw.get("identity") or base["antagonist"]["identity"]).strip()[:120],
                "conflict_drive": str(a_raw.get("conflict_drive") or base["antagonist"]["conflict_drive"]).strip()[:240],
            }
        else:
            a_str = str(a_raw or "").strip()
            antagonist = {**base["antagonist"], "name": a_str[:60] or base["antagonist"]["name"]}

        gf_raw = entry.get("golden_finger")
        if isinstance(gf_raw, Mapping):
            golden_finger = {
                "name": str(gf_raw.get("name") or base["golden_finger"]["name"]).strip()[:80],
                "mechanism": str(gf_raw.get("mechanism") or base["golden_finger"]["mechanism"]).strip()[:300],
                "upgrade_path": str(gf_raw.get("upgrade_path") or base["golden_finger"]["upgrade_path"]).strip()[:240],
                "hard_cost": str(gf_raw.get("hard_cost") or base["golden_finger"]["hard_cost"]).strip()[:240],
            }
        else:
            gf_str = str(gf_raw or "").strip()
            golden_finger = {
                **base["golden_finger"],
                "mechanism": gf_str[:300] or base["golden_finger"]["mechanism"],
            }

        g3_raw = entry.get("golden_three_chapters")
        g3: list[str] = []
        if isinstance(g3_raw, list):
            g3 = [str(x).strip()[:260] for x in g3_raw if str(x).strip()][:3]
        elif isinstance(g3_raw, str) and g3_raw.strip():
            g3 = [line.strip()[:260] for line in g3_raw.split("\n") if line.strip()][:3]
        while len(g3) < 3:
            g3.append(base["golden_three_chapters"][len(g3)])

        raw_score = entry.get("chief_editor_score")
        if isinstance(raw_score, (int, float)) and not isinstance(raw_score, bool):
            ce_score = max(40, min(98, int(round(raw_score))))
        else:
            ce_score = base["chief_editor_score"]

        normalized.append({
            "id": f"dir-ai-{idx + 1}",
            "suggested_title": sug_title or base["suggested_title"],
            "title": raw_title,
            "tag": tag,
            "high_concept": high_concept or premise[:140],
            "core_selling_point": selling_point or base["core_selling_point"],
            "premise": premise,
            "protagonist": protagonist,
            "protagonist_name": protagonist["name"],
            "antagonist": antagonist,
            "golden_finger": golden_finger,
            "world_rule": str(entry.get("world_rule") or base["world_rule"]).strip()[:360],
            "location": str(entry.get("location") or base["location"]).strip()[:60],
            "conflict": str(entry.get("conflict") or entry.get("cost") or base["conflict"]).strip()[:320],
            "hook": str(entry.get("hook") or entry.get("surprise") or base["hook"]).strip()[:320],
            "golden_three_chapters": g3,
            "foreshadowing": str(entry.get("foreshadowing") or base["foreshadowing"]).strip()[:320],
            "chief_editor_score": ce_score,
            "chief_editor_verdict": str(entry.get("chief_editor_verdict") or base["chief_editor_verdict"]).strip()[:360],
        })

    while len(normalized) < 3:
        pad = dict(fallback[len(normalized)])
        pad["tag"] = "备选补充方案"
        normalized.append(pad)
    return normalized[:3]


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
    cp = custom_prompts if isinstance(custom_prompts, Mapping) else {}
    sys_prompt = str(cp.get("system_prompt") or preset["system_prompt"]).strip()
    bible_prompt = str(cp.get("bible_prompt") or preset["bible_prompt"]).strip()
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

    schema_hint = (
        '{"overview_bible":{"high_concept":"一句话高概念","market_positioning":"目标读者与差异化卖点",'
        '"golden_finger_design":"金手指机制、成长阶梯与硬代价锁","world_and_factions":"世界观与利益断层线",'
        '"volume_escalation":"全书分卷换地图与高潮阶梯","narrative_iron_rules":"叙事视角与质量红线"},'
        '"world_cards":[{"type":"人物|规则|地点|势力|物品","name":"卡片名（禁泛称代词）","aliases":["别名"],"description":"带【字段】的结构化详尽设定"}],'
        '"plot_threads":[{"title":"伏笔名","text":"埋设章与中后期反转回收规划"}],'
        '"chief_editor_audit":{"score":85,"grade":"A","summary":"毒舌主编对整份企划书与开局细纲的尖锐评估","strengths":["亮点1","亮点2"],"risks":["中后期风险预警1","风险预警2"]},'
        '"volumes":[{"title":"第1卷 卷名","summary":"本卷核心主线冲突与高潮变化","chapters":['
        '{"title":"第1章 章节名","goal":"本章核心冲突、爽点/反转推进与任务目标","pov":"视角人物与人称","hook":"章末强追读断章钩子",'
        '"scenes":[{"title":"场景标题","goal":"本场动作博弈与转折出口","location":"具体地点","pov":"视角人物"}]}'
        "]}]}"
    )

    lines = [
        bible_prompt,
        "",
        "【已敲定立项方案与参数】",
        f"- 作品书名：《{title}》",
        f"- 全书规格：{_format_conception_spec_summary(spec)}",
        f"- 叙事人称铁律：{pov_label}（所有章节与场景的 pov 必须严格遵守）",
        f"- 核心脑洞种子：{seed_idea or '沿用已选方案'}",
        f"- 已选方案路线：{direction.get('title', '')}｜高概念：{direction.get('high_concept', '')}",
        f"- 故事主线：{direction.get('premise', '')}",
        f"- 核心主角：{hero_desc}",
        f"- 开局对手/压迫源：{antag_desc}",
        f"- 金手指与代价：{gf_desc}",
        f"- 世界规则：{direction.get('world_rule', '')}｜开篇舞台：{direction.get('location', '')}",
        f"- 黄金三章基调：\n  {g3_desc}" if g3_desc else "",
        f"- 长线伏笔种子：{direction.get('foreshadowing', '')}",
        f"- 作者额外打磨要求：{refinement_note}" if refinement_note else "",
        "",
        f"【本次落地结构硬要求】",
        f"- volumes 数组长度必须精确为 {vol_n} 卷，每卷 chapters 数组长度必须精确为 {ch_n} 章，每章 scenes 数组长度必须精确为 {sc_n} 场。",
        "- world_cards 必须提供 6 到 10 张高质量立体设定卡（至少含：核心主角、开局反派/压迫者、1-2位鲜活配角、金手指/体系硬规则、核心开篇舞台、核心势力阵营）。",
        "- plot_threads 必须提供 3 到 5 条贯穿全书的长线伏笔。",
        f"- 严格只返回一个合法 JSON 对象（不要 Markdown 围栏与多余解释），结构如下：\n{schema_hint}",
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
        ("暗市探底", f"{hero_name}携新筹码深入{broker_name}掌控的灰色情报网，查明{faction_name}内部派系裂痕", f"原本安全的情报点突遭清场，有人提前一步泄露了主角行踪"),
        ("真假盟友", f"{ally_name}抛出高风险合作条件，{hero_name}必须在暴露底牌与错失升阶契机间做出抉择", f"合作契约生效瞬间，{gf_name}的硬性反噬突然提前发作"),
        ("逆势截胡", f"趁{faction_name}两派互咬，{hero_name}反手截胡核心晋升资源并设局嫁祸{antag_name}", f"资源刚到手，幕后一直隐身的真正执棋者发来一封点名邀约"),
        ("代价清算", f"前期动用「{gf_name}」积累的隐患爆发，{hero_name}必须在限定时间内找到替罪或破解方案", f"破解条件竟与{ally_name}隐瞒多年的旧案完全重合"),
        ("双线合围", f"{antag_name}联合外部强援展开合围，{hero_name}将计就计把各方势力引入规则陷阱", f"陷阱收口前夕，一条从未记录在案的新规则突然改写了胜负天平"),
        ("孤注破局", f"决战前夜筹码清零，{hero_name}敢押最大底牌完成阶段性阶梯跃迁并反杀强敌", f"旧对手倒下之际留下临终警告，指向更高层地图的真正风暴"),
        ("卷末掀桌", f"彻底击穿{place}旧秩序、收拢本卷全部成果并兑现伏笔回声，正式踏入下一卷更大舞台", f"新地图大门开启，熟悉的声音从对面传来，推翻了主角此前的全部认知"),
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
                    "title": f"开场切入：{b_title}" if si == 0 else (f"正面交锋与反转" if si == 1 else f"余波推进与留钩 · {si + 1}"),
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

    chief_audit = {
        "score": int(direction.get("chief_editor_score") or 84),
        "grade": "A" if int(direction.get("chief_editor_score") or 84) >= 80 else "B",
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
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    raw_ob = parsed.get("overview_bible") if isinstance(parsed.get("overview_bible"), Mapping) else {}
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
    raw_cards = parsed.get("world_cards") if isinstance(parsed.get("world_cards"), list) else []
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
            if is_spec_card:
                fb_card = {
                    **fb_card,
                    "description": (
                        f"【立项总览】{_format_conception_spec_summary(spec)}\n"
                        f"【核心高概念】{overview_bible['high_concept']}\n"
                        f"【金手指与代价】{overview_bible['golden_finger_design'][:320]}\n"
                        f"【叙事铁律】{overview_bible['narrative_iron_rules']}"
                    ),
                }
            seen_names.add(low)
            cards.append(fb_card)

    # 长线伏笔归一化
    threads: list[dict[str, Any]] = []
    raw_threads = parsed.get("plot_threads") if isinstance(parsed.get("plot_threads"), list) else []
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
    raw_audit = parsed.get("chief_editor_audit") if isinstance(parsed.get("chief_editor_audit"), Mapping) else {}
    raw_sc = raw_audit.get("score")
    a_score = max(40, min(98, int(round(raw_sc)))) if isinstance(raw_sc, (int, float)) and not isinstance(raw_sc, bool) else fallback["chief_editor_audit"]["score"]
    a_grade, _ = _grade_for_score(a_score)
    strengths = [str(x).strip()[:180] for x in (raw_audit.get("strengths") or []) if str(x).strip()][:4] or fallback["chief_editor_audit"]["strengths"]
    risks = [str(x).strip()[:180] for x in (raw_audit.get("risks") or []) if str(x).strip()][:4] or fallback["chief_editor_audit"]["risks"]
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
    raw_vols = parsed.get("volumes") if isinstance(parsed.get("volumes"), list) else []
    fb_vols = fallback["blueprint"]["volumes"]
    volumes: list[dict[str, Any]] = []
    for vi in range(vol_n):
        fb_v = fb_vols[vi] if vi < len(fb_vols) else fb_vols[0]
        rv = raw_vols[vi] if vi < len(raw_vols) and isinstance(raw_vols[vi], Mapping) else {}
        raw_chs = rv.get("chapters") if isinstance(rv.get("chapters"), list) else []
        chapters: list[dict[str, Any]] = []
        for ci in range(ch_n):
            fb_c = fb_v["chapters"][ci] if ci < len(fb_v["chapters"]) else fb_v["chapters"][0]
            rc = raw_chs[ci] if ci < len(raw_chs) and isinstance(raw_chs[ci], Mapping) else {}
            raw_scs = rc.get("scenes") if isinstance(rc.get("scenes"), list) else []
            ch_pov = str(rc.get("pov") or fb_c["pov"]).strip()[:200] or fb_c["pov"]
            scenes: list[dict[str, Any]] = []
            for si in range(sc_n):
                fb_s = fb_c["scenes"][si] if si < len(fb_c["scenes"]) else fb_c["scenes"][0]
                rs = raw_scs[si] if si < len(raw_scs) and isinstance(raw_scs[si], Mapping) else {}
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
    plat = _platform_profile(_resolve_platform_id(spec, seed_idea))
    genre = str(spec.get("genre") or "玄幻修仙").strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_txt = " + ".join(tropes) if tropes else genre
    is_fast = bool(plat["fast_dopamine"])
    book = (title or str(direction.get("suggested_title") or "")).strip() or (
        f"让你在{genre}当炮灰，你反手无敌全场了？" if is_fast else "未命名长篇"
    )

    dir_hero = direction.get("protagonist")
    hero_name = _clean_conception_name(
        spec.get("protagonistName")
        or (dir_hero.get("name") if isinstance(dir_hero, Mapping) else dir_hero)
        or direction.get("protagonist_name")
    ) or ("陈阳" if is_fast else "季伯安")
    hero_identity = (str(dir_hero.get("identity") or "").strip() if isinstance(dir_hero, Mapping) else "") or (
        f"开局被人看扁的{genre}逆袭主角" if is_fast else f"{genre}底层破局者"
    )
    hero_desire = (str(dir_hero.get("desire") or "").strip() if isinstance(dir_hero, Mapping) else "") or (
        "有仇当场报，把钱、实力和尊严全都抢回自己手里" if is_fast else "打破眼前困局，掌握自身命运并查明真相"
    )
    hero_flaw = (str(dir_hero.get("flaw") or "").strip() if isinstance(dir_hero, Mapping) else "") or (
        "嘴毒护短、最看不惯别人装逼，但吃软不吃硬" if is_fast else "行事极度稳健，习惯留三层后手"
    )

    dir_antag = direction.get("antagonist")
    antag_name = _clean_conception_name(
        (dir_antag.get("name") if isinstance(dir_antag, Mapping) else dir_antag)
    ) or ("张少华" if is_fast else "严世昌")
    antag_identity = (str(dir_antag.get("identity") or "").strip() if isinstance(dir_antag, Mapping) else "") or (
        "势利眼极品反派/打脸对照组" if is_fast else "初期既得利益强敌"
    )
    antag_drive = (str(dir_antag.get("conflict_drive") or "").strip() if isinstance(dir_antag, Mapping) else "") or (
        "仗着身份欺压主角，结果每次都自己撞到铁板上" if is_fast else "守住自身地盘并清剿越线威胁"
    )

    dir_gf = direction.get("golden_finger")
    gf_name = (str(dir_gf.get("name") or "").strip() if isinstance(dir_gf, Mapping) else "") or (
        "反派破防情绪值暴击面板" if is_fast else "因果词条推演系统"
    )
    gf_mech = (
        str(spec.get("goldenFinger") or "").strip()
        or (str(dir_gf.get("mechanism") or "").strip() if isinstance(dir_gf, Mapping) else str(dir_gf or "").strip())
        or (
            "只要让对手吃瘪破防、打脸极品或制造全场震惊就能疯狂暴涨点数，直接强化技能、物品或兑换神级奖励"
            if is_fast
            else "洞察对手与物品隐藏信息，随境界与历练逐步解锁更强破局手段"
        )
    )
    gf_cost = (
        (str(dir_gf.get("hard_cost") or "").strip() if isinstance(dir_gf, Mapping) else "")
        or (
            "趣味触发条件：必须主动反击搞事、触发围观震惊或完成奇葩反差任务才能暴涨进度（零憋屈纯爽感阀门）"
            if is_fast
            else "受资源、冷却与规则边界约束，需要结合局势与谋略精准使用"
        )
    )
    gf_growth = (
        "初阶当场小打脸赚第一桶金 → 中阶越级碾压震惊全城 → 高阶解锁隐藏词条横推更大地图"
        if is_fast
        else "初期保命破局 → 中期借势升级 → 后期撬动更高维大格局"
    )

    one_line = (
        str(direction.get("high_concept") or direction.get("premise") or seed_idea).strip()[:240]
        or (
            f"{hero_name}开局被{antag_name}当众踩在脚下，反手亮出「{gf_name}」，直接把全场看傻！"
            if is_fast
            else f"{hero_name}在{genre}绝境中凭借「{gf_name}」反制{antag_name}，步步闯出新天地。"
        )
    )
    return {
        "title": book,
        "one_line_hook": one_line,
        "golden_finger": {
            "name": gf_name[:60],
            "mechanism": gf_mech[:400],
            "hard_cost": gf_cost[:300],
            "growth_path": gf_growth[:300],
        },
        "worldview": {
            "era_and_stage": (
                f"紧扣「{trope_txt}」接地气大白话舞台：表面踩低捧高、人人都爱看笑话，开局直接锁定热闹好打脸的小场景，前 300 字马上开干！"
                if is_fast
                else f"以「{trope_txt}」为核心舞台：表面秩序井然，暗中各方势力明争暗斗，开局锁定紧凑小地图方便前三章快速立住矛盾。"
            ),
            "core_rules": (
                f"规则简单透明、一眼看懂：实力与资源说话，主角靠「{gf_name}」的趣味机制打破常规，全程爽快推进不憋屈。"
                if is_fast
                else f"体系等级与运转边界清晰自洽，不吃设定、不突然战力崩盘，所有破局都有迹可循。"
            ),
            "factions_and_conflict": (
                f"由{antag_name}和背后靠山把持初期资源，四周还有眼红看热闹的势力与识货大佬，正好给{hero_name}一路打脸升级当台阶。"
                if is_fast
                else f"以{antag_name}代表的既得阵营与暗处竞争派系互相牵制，为主角留出借力破局的空间。"
            ),
            "narrative_iron_rules": (
                f"目标平台【{plat['label']}】· 全程锁定「{pov_label}」· 手机竖屏短段大白话，单章约 {plat['default_wpc']} 字，每章必有情绪爽点与硬钩子。"
                if is_fast
                else f"目标平台【{plat['label']}】· 全程锁定「{pov_label}」，拒绝跳视角与注水，每章推进核心矛盾并留追读钩子。"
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
                "role": "初期强敌" if not is_fast else "开局极品/对手",
                "name": antag_name,
                "identity": antag_identity[:120],
                "desire": antag_drive[:200],
                "flaw": "贪婪自大、死活不信主角有底牌，每次装逼都被打肿脸" if is_fast else "迷信既有地位，低估主角的决断与后手",
            },
            {
                "role": "关键搭档",
                "name": "林小满" if is_fast else "许清禾",
                "identity": "嘴替吐槽担当 / 关键眼线或反差萌大佬" if is_fast else "掌握核心线索的清醒同行者",
                "desire": "跟着主角一起爽快翻身、看极品吃瘪" if is_fast else "查明旧案真相并与主角互利合作",
                "flaw": "管不住好奇心，一遇大事总爱神吐槽" if is_fast else "原则极强，关键节点立场犀利",
            },
        ],
    }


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
) -> tuple[str, str]:
    cp = custom_prompts if isinstance(custom_prompts, Mapping) else {}
    plat_id = _resolve_platform_id(spec, seed_idea, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    effective_preset = _get_conception_preset(plat["default_preset"]) if (
        plat_id in {"fanqie", "qimao", "feilu"} and str(preset.get("id") or "") == "qidian-platinum-pitch"
    ) else preset
    sys_prompt = str(cp.get("system_prompt") or effective_preset["system_prompt"]).strip()
    bible_extra = str(cp.get("bible_prompt") or effective_preset.get("bible_prompt") or "").strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    is_fast = bool(plat["fast_dopamine"])
    focus_map = {
        "all": (
            f"请按【{plat['label']}】爆款标准打磨本书「三合一核心地基」：爽且好玩的金手指、大白话接地气世界观、鲜明好记的核心人物组（3–4 位）。"
            if is_fast
            else f"请按【{plat['label']}】标准完整打磨本书「三合一核心地基」：金手指（含机制与成长线）、世界观规则、核心人物组（3–4 位）。"
        ),
        "golden_finger": (
            "⚠️ 作者对世界观和人物已满意，请【只重点重写 golden_finger】给出更有脑洞、0.5秒看懂、零憋屈且能连环出爽点的金手指机制（绝不强加折寿反噬），其余字段尽量保持原设定一致！"
            if is_fast
            else "⚠️ 作者对世界观和人物已满意，请【只重点重写 golden_finger】给出更有脑洞、更具成长性与博弈感的金手指机制，其余字段尽量保持原设定一致！"
        ),
        "worldview": f"⚠️ 作者对金手指和人物已满意，请【只重点重写 worldview】按【{plat['label']}】风格把舞台、规矩和阵营冲突写得更清晰生动，其余字段尽量保持原设定一致！",
        "characters": f"⚠️ 作者对金手指和世界观已满意，请【只重点重写 characters】设计更有张力和化学反应的 3–4 位核心人物（严禁{_CONCEPTION_CLICHE_BANNED_NAMES}等高频套名），其余字段尽量保持原设定一致！",
    }
    focus_inst = focus_map.get(focus_part, focus_map["all"])
    locked_block = ""
    if isinstance(current_foundation, Mapping) and current_foundation:
        locked_block = f"\n当前作者已拍板的现有地基参考：\n{json.dumps(current_foundation, ensure_ascii=False)[:2200]}\n"
    dir_block = ""
    if direction:
        dir_block = f"\n作者选定的切入方向：\n{json.dumps(direction, ensure_ascii=False)[:1800]}\n"
    refine_block = f"\n作者本轮特别调整要求：{refinement_note}\n" if refinement_note else ""
    bible_block = f"\n【大纲与设定附加指令】\n{bible_extra[:600]}\n" if bible_extra else ""
    hard_cost_desc = (
        "趣味触发条件、冷却或爽点放大规则（⛔ 严禁强行写折寿、吐血、失忆等憋屈虐主代价！）"
        if is_fast
        else "清晰的边界限制、冷却条件或代价权衡"
    )
    user_prompt = (
        f"{focus_inst}\n\n"
        f"【目标发书平台强制准则：{plat['label']}】\n"
        f"{plat['title_rule']}\n"
        f"{plat['golden_finger_rule']}\n"
        f"{plat['world_and_cast_rule']}\n"
        f"{bible_block}\n"
        f"书名：{title or str(direction.get('suggested_title') or '请严格按平台公式拟定爆款书名')}\n"
        f"一句话脑洞：{seed_idea or str(direction.get('premise') or '结合规格自由构思')}\n"
        f"题材与规格：{_format_conception_spec_summary(spec)}\n"
        f"叙事人称：{pov_label}\n"
        f"{dir_block}{locked_block}{refine_block}\n"
        "请只输出一个合法 JSON 对象（不要 Markdown 代码块、不要解释），结构严格如下：\n"
        "{\n"
        f'  "title": "严格符合【{plat["label"]}】点击率公式的最终推荐书名",\n'
        '  "one_line_hook": "一句让读者 0.5 秒上头的大白话高概念钩子",\n'
        '  "golden_finger": {\n'
        '    "name": "一眼看懂的金手指/外挂名称",\n'
        '    "mechanism": "具体触发方式与核心爽点效果（具体可画面化，拒绝空话）",\n'
        f'    "hard_cost": "{hard_cost_desc}",\n'
        '    "growth_path": "前/中/后期升级演化路线"\n'
        "  },\n"
        '  "worldview": {\n'
        '    "era_and_stage": "核心舞台与开局小场景（大白话，绝不写企划黑话）",\n'
        '    "core_rules": "核心规矩 / 力量或升级体系",\n'
        '    "factions_and_conflict": "2–3 个核心阵营/对手及其直白冲突",\n'
        '    "narrative_iron_rules": "本书目标平台、叙事视角与节奏纪律"\n'
        "  },\n"
        '  "characters": [\n'
        '    {"role": "主角", "name": "接地气好记姓名", "identity": "开局身份处境", "desire": "核心欲望", "flaw": "鲜活性格特色或软肋"},\n'
        '    {"role": "初期强敌", "name": "对手姓名", "identity": "立场与身份", "desire": "直白动机", "flaw": "可被打脸反制的破绽"},\n'
        '    {"role": "关键搭档", "name": "搭档姓名", "identity": "身份与反差感", "desire": "合作原因", "flaw": "鲜活小毛病或冲突点"}\n'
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
) -> dict[str, Any]:
    fb = _build_offline_foundation(title=title, seed_idea=seed_idea, spec=spec, direction=direction)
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
                    "desire": str(c.get("desire") or "").strip()[:240],
                    "flaw": str(c.get("flaw") or "").strip()[:220],
                }
                for c in current_foundation["characters"][:6]
                if isinstance(c, Mapping) and str(c.get("name") or "").strip()
            ] or fb["characters"]

    if not isinstance(parsed, Mapping):
        return base

    out = dict(base)
    if focus_part == "all":
        t_val = str(parsed.get("title") or "").strip()[:100]
        if t_val and not title:
            out["title"] = t_val
        hook_val = str(parsed.get("one_line_hook") or "").strip()[:300]
        if hook_val:
            out["one_line_hook"] = hook_val

    if focus_part in {"all", "golden_finger"} and isinstance(parsed.get("golden_finger"), Mapping):
        rg = parsed["golden_finger"]
        out["golden_finger"] = {
            k: str(rg.get(k) or base["golden_finger"][k]).strip()[:400] or base["golden_finger"][k]
            for k in ("name", "mechanism", "hard_cost", "growth_path")
        }
    if focus_part in {"all", "worldview"} and isinstance(parsed.get("worldview"), Mapping):
        rw = parsed["worldview"]
        out["worldview"] = {
            k: str(rw.get(k) or base["worldview"][k]).strip()[:600] or base["worldview"][k]
            for k in ("era_and_stage", "core_rules", "factions_and_conflict", "narrative_iron_rules")
        }
    if focus_part in {"all", "characters"} and isinstance(parsed.get("characters"), list):
        chars: list[dict[str, str]] = []
        seen: set[str] = set()
        for item in parsed["characters"][:6]:
            if not isinstance(item, Mapping):
                continue
            nm = _clean_conception_name(item.get("name"))
            if not nm or nm.lower() in seen:
                continue
            seen.add(nm.lower())
            chars.append({
                "role": str(item.get("role") or ("主角" if not chars else "关键人物")).strip()[:24],
                "name": nm,
                "identity": str(item.get("identity") or "").strip()[:160],
                "desire": str(item.get("desire") or "").strip()[:240],
                "flaw": str(item.get("flaw") or "").strip()[:220],
            })
        if chars:
            out["characters"] = chars
    return out


def _build_offline_outline(
    *,
    title: str,
    spec: Mapping[str, Any],
    foundation: Mapping[str, Any],
    volume_offset: int = 0,
) -> dict[str, Any]:
    plat = _platform_profile(_resolve_platform_id(spec, str(spec.get("hint") or "")))
    is_fast = bool(plat["fast_dopamine"])
    book = (title or str(foundation.get("title") or "")).strip() or "未命名长篇"
    gf = foundation.get("golden_finger") if isinstance(foundation.get("golden_finger"), Mapping) else {}
    chars = foundation.get("characters") if isinstance(foundation.get("characters"), list) else []
    hero = str((chars[0] if chars and isinstance(chars[0], Mapping) else {}).get("name") or "主角")
    antag = str((chars[1] if len(chars) > 1 and isinstance(chars[1], Mapping) else {}).get("name") or "初期对手")
    gf_name = str(gf.get("name") or "核心金手指")
    vol_no = volume_offset + 1
    hook = str(foundation.get("one_line_hook") or f"{hero}凭借「{gf_name}」在绝境中反客为主。").strip()
    if is_fast:
        return {
            "master_synopsis": (
                f"《{book}》讲述{hero}开局被人踩到泥里，直接激活「{gf_name}」，零憋屈当场反击打脸{antag}。"
                f"从第 {vol_no} 卷一路靠高密度爽点、预期违背与全场震惊滚雪球做大，最终登顶全图焦点！"
            ),
            "core_selling_point": f"{plat['label']}高完读组合：{hook[:80]} + 零憋屈趣味金手指 + 2000字短章高频打脸与震惊爽感",
            "volume_roadmap": (
                f"第 {vol_no} 卷：开局反杀{antag}与极品圈子，10 万字验证期引爆全城/全网震惊 → "
                f"第 {vol_no + 1} 卷：踏入更大地图与顶级圈层，解锁「{gf_name}」进阶形态降维碾压 → "
                f"终卷：横推幕后顶级阵营，彻底登顶。"
            ),
            "volume": {
                "title": f"第 {vol_no} 卷 开局翻盘震全场",
                "summary": f"{hero}凭借「{gf_name}」一路痛快反击{antag}及其靠山，从被所有人看不起到全场跪服，彻底坐稳新舞台话语权。",
                "climax_goal": f"十万字验证期大高潮：{hero}在全城/全网注视下当众掀翻{antag}幕后大靠山，身份或终极底牌轰动全场！",
                "beats": [
                    {"stage": "1. 黄金三章（第 1–3 章 · 加书架）", "goal": f"前 300 字爆发当众羞辱/危机，{hero}亮出「{gf_name}」当场首轮打脸{antag}，收获第一笔硬通货与强钩子。"},
                    {"stage": "2. 首秀爬坡（第 4–10 章 · 保完读）", "goal": f"极品亲戚与小反派轮番作死撞枪口，{hero}靠反差操作连环打脸、引发围观群众阶梯式震惊。"},
                    {"stage": "3. 一测爆点（约 3 万字 · 身份起飞）", "goal": f"彻底清算初期所有憋屈障碍，收获大人物赏识或核心资产，资源与实力迈上新台阶。"},
                    {"stage": "4. 十万字验证期大高潮（冲大推）", "goal": f"当众正面击溃{antag}背后顶级靠山，引爆全场震惊并自然掀开第 {vol_no + 1} 卷更大舞台。"},
                ],
            },
            "plot_threads": [
                {"title": f"「{gf_name}」的隐藏进阶词条", "text": f"前期只露出冰山一角，3 万字与 10 万字节点连续解锁更离谱的新玩法，拉满长期期待感。"},
                {"title": f"{antag}背后的神秘大靠山", "text": f"打倒小反派后才发现对方背后牵着更大圈层的资源垄断者，顺理成章引出下一轮大打脸。"},
                {"title": "主角隐藏身世 / 更大舞台邀请函", "text": f"首卷末尾突然送来一张来自更高层级圈子的请帖，直接吊足读者点进下一卷的胃口。"},
            ],
        }
    return {
        "master_synopsis": (
            f"《{book}》讲述{hero}身处困局却凭「{gf_name}」与过人决断步步破局。"
            f"从第 {vol_no} 卷小舞台立威起步，联合关键同行者撬动{antag}背后的势力格局，最终揭开更高层世界真相。"
        ),
        "core_selling_point": f"强高概念卖点（{hook[:90]}）+ 体系成长感 + 智商在线博弈",
        "volume_roadmap": (
            f"第 {vol_no} 卷：小舞台破局立威，反制{antag}拿到上升门票 → "
            f"第 {vol_no + 1} 卷：切入更大势力棋盘，揭开「{gf_name}」深层来历 → "
            f"终卷：重塑格局登顶巅峰。"
        ),
        "volume": {
            "title": f"第 {vol_no} 卷 初露锋芒",
            "summary": f"{hero}在重压下借「{gf_name}」迅速成长，在多方势力夹缝中步步反制{antag}并赢得立足之地。",
            "climax_goal": f"{hero}在关键公开节点借势反制{antag}，收获阶段性大胜并开启更大地图悬念。",
            "beats": [
                {"stage": "1. 黄金开局（第 1–3 章）", "goal": f"开篇抛出紧迫矛盾，{hero}首次展现「{gf_name}」完成首轮反制。"},
                {"stage": "2. 结盟博弈（前中段）", "goal": f"{antag}察觉威胁持续施压，{hero}联合关键搭档抢占关键筹码。"},
                {"stage": "3. 格局升级（上架前蓄势）", "goal": f"冲突升级牵动多方势力，{hero}看穿对手布局暗中落子反制。"},
                {"stage": "4. 卷末大高潮（收束）", "goal": f"当众翻盘击败{antag}，回收首卷伏笔并打开第 {vol_no + 1} 卷新舞台。"},
            ],
        },
        "plot_threads": [
            {"title": f"「{gf_name}」的真正来历", "text": f"首卷中段露出线索，指向更高维势力或上代遗留秘密。"},
            {"title": f"{antag}背后的核心派系", "text": f"{antag}只是台前人物，真正操盘的势力在卷末露出端倪。"},
            {"title": "旧案与身份拼图", "text": f"主角与搭档各自追查的线索在卷末交汇，引出更大世界观悬念。"},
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
) -> tuple[str, str]:
    cp = custom_prompts if isinstance(custom_prompts, Mapping) else {}
    plat_id = _resolve_platform_id(spec, seed_idea, str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    effective_preset = _get_conception_preset(plat["default_preset"]) if (
        plat_id in {"fanqie", "qimao", "feilu"} and str(preset.get("id") or "") == "qidian-platinum-pitch"
    ) else preset
    sys_prompt = str(cp.get("system_prompt") or effective_preset["system_prompt"]).strip()
    bible_extra = str(cp.get("bible_prompt") or effective_preset.get("bible_prompt") or "").strip()
    vol_no = volume_offset + 1
    is_fast = bool(plat["fast_dopamine"])
    refine_block = f"\n作者本轮特别调整要求：{refinement_note}\n" if refinement_note else ""
    bible_block = f"\n【大纲附加指令】\n{bible_extra[:600]}\n" if bible_extra else ""
    beats_schema = (
        '      {"stage": "1. 黄金三章（第1-3章·加书架）", "goal": "前300字冲突+亮挂+首轮痛快打脸"},\n'
        '      {"stage": "2. 首秀爬坡（第4-10章·保完读）", "goal": "连环小高潮、极品打脸与围观震惊"},\n'
        '      {"stage": "3. 一测爆点（约3万字·起飞）", "goal": "清算初期障碍，资产/实力/地位跃迁"},\n'
        '      {"stage": "4. 十万字验证期大高潮", "goal": "全场轰动级反转爽点 + 开启新地图"}'
        if is_fast
        else (
            '      {"stage": "1. 黄金开局（第1-3章）", "goal": "具体事件、立住人设与首轮冲突"},\n'
            '      {"stage": "2. 势力交锋（前中段）", "goal": "具体事件、关系推进与实力升级"},\n'
            '      {"stage": "3. 中后段蓄势与危机升级", "goal": "强敌加码、线索汇聚与关键抉择"},\n'
            '      {"stage": "4. 卷末大高潮（收束）", "goal": "终极破局翻盘并开启下一卷新局"}'
        )
    )
    user_prompt = (
        f"作者已【锁定核心地基】（书名、金手指、世界观、核心人物均已拍板，严禁擅自更改主角名或推翻已定金手指）。\n"
        f"请你严格按【{plat['label']}】商业节奏，在此地基之上产出全书总纲与第 {vol_no} 卷节奏骨架（远粗近细，暂不展开逐章细纲）。\n\n"
        f"{plat['outline_beats_rule']}\n"
        f"{bible_block}\n"
        f"书名：《{title or str(foundation.get('title') or '未命名长篇')}》\n"
        f"原始点子：{seed_idea}\n"
        f"规格：{_format_conception_spec_summary(spec)}\n"
        f"已锁定核心地基：\n{json.dumps(foundation, ensure_ascii=False)[:2600]}\n"
        f"{refine_block}\n"
        "请只输出一个合法 JSON 对象（不要 Markdown 代码块、不要解释），结构如下：\n"
        "{\n"
        '  "master_synopsis": "180-300字全书总纲（大白话生动清晰，拒绝黑话）",\n'
        '  "core_selling_point": "核心商业爽点与追读期待感",\n'
        '  "volume_roadmap": "全书分卷地图与升级阶梯",\n'
        '  "volume": {\n'
        f'    "title": "第 {vol_no} 卷 接地气有力卷名",\n'
        '    "summary": "本卷核心矛盾与主线推进",\n'
        '    "climax_goal": "本卷卷末大高潮与爆点",\n'
        '    "beats": [\n'
        f"{beats_schema}\n"
        "    ]\n"
        "  },\n"
        '  "plot_threads": [\n'
        '    {"title": "伏笔短标题", "text": "埋设方式与后续爆点"},\n'
        '    {"title": "伏笔短标题", "text": "埋设方式与后续爆点"},\n'
        '    {"title": "伏笔短标题", "text": "埋设方式与后续爆点"}\n'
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
) -> dict[str, Any]:
    fb = _build_offline_outline(title=title, spec=spec, foundation=foundation, volume_offset=volume_offset)
    if not isinstance(parsed, Mapping):
        return fb
    vol_raw = parsed.get("volume") if isinstance(parsed.get("volume"), Mapping) else {}
    raw_beats = vol_raw.get("beats") if isinstance(vol_raw.get("beats"), list) else []
    beats: list[dict[str, str]] = []
    for idx, b in enumerate(raw_beats[:6]):
        if not isinstance(b, Mapping):
            continue
        stg = str(b.get("stage") or f"阶段 {idx + 1}").strip()[:60]
        gl = str(b.get("goal") or "").strip()[:360]
        if gl:
            beats.append({"stage": stg, "goal": gl})
    if not beats:
        beats = fb["volume"]["beats"]

    raw_threads = parsed.get("plot_threads") if isinstance(parsed.get("plot_threads"), list) else []
    threads: list[dict[str, str]] = []
    for idx, t in enumerate(raw_threads[:6]):
        if not isinstance(t, Mapping):
            continue
        tt = str(t.get("title") or f"长线伏笔 {idx + 1}").strip()[:60]
        tx = str(t.get("text") or "").strip()[:400]
        if tx:
            threads.append({"title": tt, "text": tx})
    if not threads:
        threads = fb["plot_threads"]

    return {
        "master_synopsis": str(parsed.get("master_synopsis") or fb["master_synopsis"]).strip()[:2000] or fb["master_synopsis"],
        "core_selling_point": str(parsed.get("core_selling_point") or fb["core_selling_point"]).strip()[:600] or fb["core_selling_point"],
        "volume_roadmap": str(parsed.get("volume_roadmap") or fb["volume_roadmap"]).strip()[:1200] or fb["volume_roadmap"],
        "volume": {
            "title": str(vol_raw.get("title") or fb["volume"]["title"]).strip()[:120] or fb["volume"]["title"],
            "summary": str(vol_raw.get("summary") or fb["volume"]["summary"]).strip()[:1500] or fb["volume"]["summary"],
            "climax_goal": str(vol_raw.get("climax_goal") or fb["volume"]["climax_goal"]).strip()[:800] or fb["volume"]["climax_goal"],
            "beats": beats,
        },
        "plot_threads": threads,
    }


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
) -> list[dict[str, Any]]:
    is_fast = bool(_platform_profile(platform_id)["fast_dopamine"])
    templates = (
        [
            (f"当众羞辱？反手激活{gf_name[:8]}！", f"前 300 字直切{antag_name}当众踩低羞辱现场，{hero_name}直接激活「{gf_name}」，零憋屈准备当场反击！", f"{hero_name}淡定亮出第一手底牌，围观人群瞬间鸦雀无声，{antag_name}脸色骤变！", "300字冲突切口 + 金手指到账"),
            (f"打脸不隔夜！全场看傻了", f"{antag_name}还在嘴硬嘲讽，{hero_name}当众用「{gf_name}」打出离谱效果，极品脸被抽肿、围观路人疯狂倒吸凉气！", f"首笔丰厚收益刚落袋，{antag_name}背后更大的靠山突然带着人杀到了门口。", "当众暴爽打脸 + 阶梯式围观震惊"),
            (f"以为搬救兵就稳了？正好一起刷奖励！", f"面对升级版挑衅，{hero_name}借反差操作轻松碾压新对手，当场收获大佬赏识或重磅资源，彻底坐稳风头！", f"面板突然弹出一条全城级隐藏新提示，直指下一个更炸裂的暴富/升级机会。", "爽点连环兑现 + 加书架硬钩子"),
            (f"换个场地继续爆爽，幕后人坐不住了", f"紧承上一章提示，{hero_name}踏入新场景轻松破局，顺手收服关键搭档，让原本看笑话的圈子集体破防。", f"一道顶级大人物的急电突然打进手机：点名要见{hero_name}！", "新场景爽点 + 身份升格"),
            (f"全员震动！这哪是新人分明是大佬", f"{antag_name}勾结外援设局围堵，反被{hero_name}反客为主当成全场直播的刷分背景板，彻底扬眉吐气！", f"风波刚定，更大的跨界/升级舞台大门悄然打开。", "高潮碾压 + 强断章钩子"),
        ]
        if is_fast
        else [
            ("开局入局", f"开篇直入核心危机，{hero_name}在{antag_name}施压下首次动用「{gf_name}」稳住局面。", f"刚过第一关，门外却传来远超预料的变故。", "核心矛盾切入 + 底牌初现"),
            ("信息差反制", f"{antag_name}继续施压试探，{hero_name}利用局势漏洞巧妙反将一军，拿回主动权。", f"逼退对手后，{hero_name}发现指向幕后真相的关键物证。", "智斗反制 + 悬念升级"),
            ("首轮立威", f"危机升级，{hero_name}与搭档默契配合化解{antag_name}的杀招，彻底站稳脚跟。", "局势刚定，更高层势力的动向提前浮出水面。", "首轮爽点闭环 + 卷线大钩子"),
            ("暗线合流", f"承接上一章悬念，{hero_name}顺藤摸瓜进入关键场所，与搭档拼合核心真相。", "正要撤离时，意想不到的故人挡在了退路上。", "悬念反转 + 阵营碰撞"),
            ("借势破局", f"{antag_name}升级封锁，{hero_name}精准落子抢占关键筹码，扭转整局走势。", "筹码刚到手，更大的时代变局提前降临。", "高能博弈 + 强断章钩子"),
        ]
    )
    chapters: list[dict[str, Any]] = []
    for i in range(count):
        num = start_ordinal + i
        tpl_title, tpl_goal, tpl_hook, tpl_beat = templates[(num - 1) % len(templates)]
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
                    "title": "挑衅压迫与开场切口" if is_fast else "危机逼近与试探",
                    "goal": f"前 300 字直接抛冲突，把{hero_name}与{antag_name}推上正面交锋。" if is_fast else f"把{hero_name}推到必须抉择的压力点，铺开局势细节。",
                    "location": f"{volume_title}核心现场",
                    "pov": f"{hero_name}（{pov_label}）",
                },
                {
                    "id": f"sc_v33_{num}_2_{uuid.uuid4().hex[:5]}",
                    "title": "亮挂打脸与章末硬卡点" if is_fast else "反制落子与断章钩子",
                    "goal": f"{hero_name}靠「{gf_name}」反手打脸引发全场震惊，收下收益并卡在硬悬念！" if is_fast else f"{hero_name}借「{gf_name}」完成破局，并在尾段抛出强悬念。",
                    "location": "冲突交锋处",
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
) -> tuple[str, str]:
    cp = custom_prompts if isinstance(custom_prompts, Mapping) else {}
    plat_id = _resolve_platform_id(spec, str(spec.get("hint") or ""), str(preset.get("id") or ""))
    plat = _platform_profile(plat_id)
    effective_preset = _get_conception_preset(plat["default_preset"]) if (
        plat_id in {"fanqie", "qimao", "feilu"} and str(preset.get("id") or "") == "qidian-platinum-pitch"
    ) else preset
    sys_prompt = str(cp.get("system_prompt") or effective_preset["system_prompt"]).strip()
    bible_extra = str(cp.get("bible_prompt") or effective_preset.get("bible_prompt") or "").strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    end_ordinal = start_ordinal + count - 1
    mode_hint = (
        f"这是【{plat['label']}黄金开局第 {start_ordinal}–{end_ordinal} 章可执行章纲】：请严格按目标平台节奏打磨每章冲突、爽点/拉扯节拍与断章钩子！"
        if mode == "opening"
        else f"这是【{plat['label']}连载中滚动续出第 {start_ordinal}–{end_ordinal} 章章纲】：必须紧承最近已写正文末尾悬念、已确认设定与未回收伏笔无缝推进，严禁吃设定、严禁推翻已发生事实！"
    )
    refine_block = f"\n作者本轮特别指示：{refinement_note}\n" if refinement_note else ""
    bible_block = f"\n【大纲与章纲附加指令】\n{bible_extra[:500]}\n" if bible_extra else ""
    ch_title_hint = (
        f"第 {start_ordinal} 章 直白吸睛带冲突或笑点的番茄章名"
        if plat["fast_dopamine"]
        else f"第 {start_ordinal} 章 简短抓人章名"
    )
    user_prompt = (
        f"{mode_hint}\n\n"
        f"{plat['chapters_rule']}\n"
        f"{bible_block}\n"
        f"作品：《{title}》｜目标平台：{plat['label']}｜规格：{_format_conception_spec_summary(spec)}｜所属卷：{volume_title}｜目标视角：{pov_label}\n"
        f"请精准输出连续 {count} 章（从第 {start_ordinal} 章到第 {end_ordinal} 章）的可执行章纲与每章 2 个分场施工点。\n\n"
        f"已锁定上下文与依据：\n{context_summary[:6000]}\n"
        f"{refine_block}\n"
        "请只输出一个合法 JSON 对象（不要 Markdown 代码块、不要解释），格式如下：\n"
        "{\n"
        '  "chapters": [\n'
        "    {\n"
        f'      "title": "{ch_title_hint}",\n'
        '      "goal": "本章核心冲突与剧情推进目标（大白话具体事件，不写空话）",\n'
        f'      "pov": "视角人物（{pov_label}）",\n'
        '      "conflict_beat": "核心爽点 / 反转 / 围观震惊或情感拉扯节拍（一句话）",\n'
        '      "hook": "章末具体断章钩子（悬念/危机/反转）",\n'
        '      "featured_characters": ["出场核心人物1", "出场核心人物2"],\n'
        '      "scenes": [\n'
        '        {"title": "场景1短名", "goal": "开场冲突与推进目标", "location": "具体地点", "pov": "视角"},\n'
        '        {"title": "场景2短名", "goal": "高潮反转与收束钩子", "location": "具体地点", "pov": "视角"}\n'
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
) -> list[dict[str, Any]]:
    raw_list = parsed.get("chapters") if isinstance(parsed, Mapping) and isinstance(parsed.get("chapters"), list) else []
    if not raw_list:
        return fallback
    out: list[dict[str, Any]] = []
    for idx, fb in enumerate(fallback):
        rc = raw_list[idx] if idx < len(raw_list) and isinstance(raw_list[idx], Mapping) else {}
        ch_pov = str(rc.get("pov") or fb["pov"] or pov_label).strip()[:120] or pov_label
        raw_scenes = rc.get("scenes") if isinstance(rc.get("scenes"), list) else []
        scenes: list[dict[str, str]] = []
        for s_idx in range(max(2, min(4, len(raw_scenes) or 2))):
            rs = raw_scenes[s_idx] if s_idx < len(raw_scenes) and isinstance(raw_scenes[s_idx], Mapping) else {}
            fb_s = fb["scenes"][min(s_idx, len(fb["scenes"]) - 1)]
            scenes.append({
                "id": f"sc_v33_{start_ordinal + idx}_{s_idx + 1}_{uuid.uuid4().hex[:5]}",
                "title": str(rs.get("title") or fb_s["title"]).strip()[:120] or fb_s["title"],
                "goal": str(rs.get("goal") or fb_s["goal"]).strip()[:1500] or fb_s["goal"],
                "location": str(rs.get("location") or fb_s["location"]).strip()[:120] or fb_s["location"],
                "pov": str(rs.get("pov") or ch_pov).strip()[:120] or ch_pov,
            })
        raw_chars = rc.get("featured_characters")
        feat_chars = (
            [str(x).strip()[:24] for x in raw_chars if str(x).strip()][:5]
            if isinstance(raw_chars, list) else fb["featured_characters"]
        )
        out.append({
            "id": f"ch_v33_{start_ordinal + idx}_{uuid.uuid4().hex[:6]}",
            "title": str(rc.get("title") or fb["title"]).strip()[:160] or fb["title"],
            "goal": str(rc.get("goal") or fb["goal"]).strip()[:2400] or fb["goal"],
            "pov": ch_pov,
            "hook": str(rc.get("hook") or fb["hook"]).strip()[:1200] or fb["hook"],
            "conflict_beat": str(rc.get("conflict_beat") or fb["conflict_beat"]).strip()[:300] or fb["conflict_beat"],
            "featured_characters": feat_chars,
            "scenes": scenes,
        })
    return out


def install(service: Any) -> None:
    """以幂等方式把 /api/studio/* 路由挂载到 service.Handler，并同步放开全量上下文配额上限。"""
    from . import moyu_analysis, moyu_consistency, moyu_context, moyu_extract, moyu_model_connections, moyu_prompt_templates, moyu_provider, moyu_settings, moyu_workspace

    if isinstance(getattr(service, "CONTEXT_PROFILE_LIMITS", None), dict):
        service.CONTEXT_PROFILE_LIMITS.update(moyu_context.PROFILE_LIMITS)

    # 幂等装饰 service.ai_context：在不修改 server.py 且不触碰 author_guidance / _material_source 的前提下，
    # 仅在预算有足够安全余量时为正文续写/润色动态挂载「全书活账本（story_bible_snapshot）」，杜绝长篇失忆与吃伏笔。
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
            reference_selections: Any = getattr(service, "_UNSET", None),
        ):
            context, chapter = orig_ai_context(
                conn,
                chapter_id,
                material_controls,
                retrieval_profile,
                instruction=instruction,
                task=task,
                selection=selection,
                reference_selections=reference_selections,
            )
            if (
                isinstance(context, dict)
                and task in {"continue", "polish"}
                and isinstance(context.get("context_budget"), dict)
            ):
                try:
                    pid_cur = service.project_id()
                    bid_cur = service.branch_id()
                    meta = context["context_budget"]
                    allowance = int(meta.get("max_context_utf8_bytes") or 0)
                    reserve_bytes = int(meta.get("prompt_reserve_bytes") or 1800)
                    cur_bytes = int(meta.get("estimated_utf8_bytes") or 0)
                    slack = allowance - cur_bytes - 180
                    if slack >= 420:
                        cur_ord = None
                        cur_cid = str((chapter or {}).get("id") or chapter_id or "") or None
                        if cur_cid:
                            ord_row = conn.execute(
                                "SELECT ordinal FROM document_node WHERE id = ?",
                                (cur_cid,),
                            ).fetchone()
                            if ord_row is not None and ord_row["ordinal"] is not None:
                                cur_ord = int(ord_row["ordinal"])
                        snap = _build_story_bible_snapshot(
                            conn,
                            service,
                            pid_cur,
                            bid_cur,
                            current_chapter_id=cur_cid,
                            current_ordinal=cur_ord,
                            allow_future=False,
                        )
                        # 仅当项目真实存在活账本内容时才挂载，空项目零侵入
                        has_real_ledger = bool(
                            snap.get("platform")
                            or snap.get("character_states")
                            or snap.get("relationships")
                            or snap.get("timeline")
                            or snap.get("open_foreshadowing")
                            or snap.get("recent_recaps")
                            or snap.get("obsidian_chain")
                            or snap.get("voice_banned_words")
                        )
                        if has_real_ledger:
                            cap_bytes = 9600 if allowance >= 40000 else 4400
                            max_bible_bytes = min(int(slack * 0.65), cap_bytes)
                            # UTF-8 中文按约 3 字节估算字符预算并二次按字节精确裁切
                            bible_txt = _format_story_bible_text(snap, max_chars=max(120, max_bible_bytes // 3))
                            while bible_txt and len(bible_txt.encode("utf-8")) > max_bible_bytes:
                                bible_txt = bible_txt[: max(60, int(len(bible_txt) * 0.85))] + "…"
                            if bible_txt:
                                hidden_keys = {k: context.pop(k) for k in list(context.keys()) if str(k).startswith("_")}
                                old_meta_tuple = (
                                    meta.get("estimated_chars"),
                                    meta.get("estimated_tokens"),
                                    meta.get("estimated_utf8_bytes"),
                                )
                                context["story_bible_snapshot"] = bible_txt
                                try:
                                    for _ in range(6):
                                        encoded = json.dumps(context, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
                                        sz = len(encoded.encode("utf-8"))
                                        prev_t = (meta.get("estimated_chars"), meta.get("estimated_tokens"), meta.get("estimated_utf8_bytes"))
                                        meta["estimated_chars"] = len(encoded)
                                        meta["estimated_tokens"] = sz + reserve_bytes
                                        meta["estimated_utf8_bytes"] = sz
                                        if prev_t == (meta["estimated_chars"], meta["estimated_tokens"], meta["estimated_utf8_bytes"]):
                                            break
                                    if int(meta.get("estimated_utf8_bytes") or 0) > allowance:
                                        context.pop("story_bible_snapshot", None)
                                        meta["estimated_chars"], meta["estimated_tokens"], meta["estimated_utf8_bytes"] = old_meta_tuple
                                except Exception:
                                    context.pop("story_bible_snapshot", None)
                                    meta["estimated_chars"], meta["estimated_tokens"], meta["estimated_utf8_bytes"] = old_meta_tuple
                                finally:
                                    context.update(hidden_keys)
                except Exception:
                    pass
            return context, chapter

        _wrapped_ai_context._studio_bible_wrapped = True  # type: ignore[attr-defined]
        service.ai_context = _wrapped_ai_context

    handler_cls = service.Handler
    if getattr(handler_cls, "_studio_ext_installed", False):
        return

    orig_do_get = handler_cls.do_GET
    orig_do_post = handler_cls.do_POST
    orig_do_delete = handler_cls.do_DELETE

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
        return "0.1.8"

    def _parse_semver_tuple(raw: str) -> tuple[int, int, int] | None:
        m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", str(raw or "").strip())
        if not m:
            return None
        return (int(m.group(1)), int(m.group(2)), int(m.group(3)))

    def _build_web_update_status() -> dict[str, Any]:
        cur = _read_local_app_version()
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
            if v_latest and v_cur:
                res["state"] = "available" if v_latest > v_cur else "up-to-date"
        return res

    def _run_web_update_check() -> dict[str, Any]:
        import urllib.error
        import urllib.request

        cur = _read_local_app_version()
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": f"Moyu-Web/{cur}",
        }
        if _web_update_cache.get("etag") and _web_update_cache.get("payload"):
            headers["If-None-Match"] = str(_web_update_cache["etag"])
        req = urllib.request.Request(_web_latest_api, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                raw = resp.read(256 * 1024).decode("utf-8", errors="replace")
                payload = json.loads(raw)
                etag = resp.headers.get("ETag") or resp.headers.get("etag") or ""
                if etag:
                    _web_update_cache["etag"] = etag
                _web_update_cache["payload"] = payload if isinstance(payload, dict) else None
                _web_update_cache["error"] = ""
                _web_update_cache["checked_at"] = service.now()
        except urllib.error.HTTPError as exc:
            if exc.code == 304 and isinstance(_web_update_cache.get("payload"), dict):
                _web_update_cache["error"] = ""
                _web_update_cache["checked_at"] = service.now()
            elif exc.code in (403, 429):
                _web_update_cache["error"] = "GitHub 接口请求较频繁，请稍后重试，或直接打开发布页查看。"
            elif exc.code == 404:
                _web_update_cache["error"] = "GitHub 仓库暂无正式发布版本。"
            else:
                _web_update_cache["error"] = f"连接 GitHub 失败（HTTP {exc.code}），请检查网络后重试。"
        except Exception:
            _web_update_cache["error"] = "未能连接到 GitHub 获取版本信息，请检查网络后重试。"
        return _build_web_update_status()

    @service.scoped_request
    def _handle_studio_get(self: Any) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/studio/app-update/status":
            return self.send_json(200, _build_web_update_status())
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
                    return self.send_json(200, {"ok": True, "voice_profile": _read_voice_profile(conn, pid)})
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/role-routing":
            try:
                with _db_session(service) as conn:
                    self._transaction_conn = conn
                    _ensure_studio_db_ready(service, conn)
                    pid = service.project_id()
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
                        }
                        for c in (pub.get("connections") or [])
                        if isinstance(c, dict)
                    ]
                    return self.send_json(200, {
                        "ok": True,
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
                    workshop = moyu_prompt_templates.prompt_workshop_catalog(conn)
                    saved_prompts = _read_saved_conception_prompts(conn, moyu_prompt_templates)
                    return self.send_json(200, {
                        "ok": True,
                        "presets": CONCEPTION_PROMPT_PRESETS,
                        "craft_chips": CONCEPTION_CRAFT_CHIPS,
                        "seed_ideas": CONCEPTION_SEED_IDEAS,
                        "saved_prompts": saved_prompts,
                        "active_suite_id": workshop.get("active_suite_id"),
                        "workshop_suites": [
                            {
                                "id": s["id"],
                                "name": s["name"],
                                "badge": s["badge"],
                                "channel": s["channel"],
                                "summary": s["summary"],
                            }
                            for s in (workshop.get("suites") or [])
                        ],
                        "planner_model": {
                            "configured": bool(editor_cfg and editor_cfg.get("model") and editor_cfg.get("base_url")),
                            "model": str((editor_cfg or {}).get("model") or ""),
                            "name": str((editor_cfg or {}).get("name") or (editor_cfg or {}).get("model") or ""),
                            "dedicated": bool(role_routing.get("editor_connection_id")),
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
                deleted_rows = conn.execute(
                    "SELECT n.id, n.title, d.deleted_at, d.reason, "
                    "COALESCE(length(CAST(r.canonical_text AS TEXT)), 0) characters "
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
                    for item in service.workspace.project_rows(conn)
                    if item.get("archived")
                ]
                return self.send_json(200, {
                    "deleted_chapters": [dict(r) for r in deleted_rows],
                    "archived_records": archived_records,
                    "archived_projects": archived_projects,
                })
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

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

        try:
            with _db_session(service) as conn:
                self._transaction_conn = conn
                _ensure_studio_db_ready(service, conn)
                service.ensure_seed(conn)
                pid = service.project_id()
                bid = service.branch_id()

                if parsed.path == "/api/studio/wiki/note":
                    if not isinstance(data, dict):
                        raise ValueError("双链笔记参数必须为 JSON 对象")
                    _ensure_wiki_note_schema(conn)
                    now_ts = service.now()
                    if data.get("delete") is True:
                        target_nid = str(data.get("note_id") or data.get("id") or "").strip()
                        if target_nid.startswith("note:"):
                            target_nid = target_nid[5:]
                        if not target_nid:
                            raise ValueError("缺少待删除的笔记编号")
                        conn.commit()
                        conn.execute("BEGIN IMMEDIATE")
                        conn.execute(
                            "DELETE FROM app_studio_wiki_note WHERE id = ? AND project_id = ? AND branch_id = ?",
                            (target_nid, pid, bid),
                        )
                        conn.commit()
                        return self.send_json(200, {"ok": True, "deleted": target_nid})

                    title_in = str(data.get("title") or "").strip()[:80]
                    if not title_in:
                        raise ValueError("笔记标题不能为空")
                    ntype_in = str(data.get("type") or data.get("note_type") or "笔记").strip()
                    if ntype_in not in _VALID_WIKI_TYPES:
                        ntype_in = "笔记"
                    md_in = str(data.get("markdown_body") or data.get("body") or "").strip()[:24000]
                    raw_aliases = data.get("aliases")
                    aliases_list = (
                        [str(x).strip()[:32] for x in raw_aliases[:12] if str(x).strip()]
                        if isinstance(raw_aliases, list)
                        else [s.strip()[:32] for s in _TAG_SPLIT_RE.split(str(raw_aliases or "")) if s.strip()][:12]
                    )
                    raw_tags = data.get("tags")
                    tags_list = (
                        [str(x).strip().lstrip("#")[:32] for x in raw_tags[:16] if str(x).strip()]
                        if isinstance(raw_tags, list)
                        else [s.strip().lstrip("#")[:32] for s in _TAG_SPLIT_RE.split(str(raw_tags or "")) if s.strip()][:16]
                    )
                    tags_list = list(dict.fromkeys([*tags_list, *_extract_obsidian_tags(md_in)]))[:24]
                    props_in = data.get("properties") if isinstance(data.get("properties"), dict) else {}
                    outlinks_in = _extract_wikilinks(md_in)
                    pinned_in = 1 if data.get("pinned") else 0
                    source_eid = str(data.get("source_entity_id") or "").strip()[:80]
                    note_id_in = str(data.get("note_id") or "").strip()[:80]
                    if note_id_in.startswith("note:"):
                        note_id_in = note_id_in[5:]

                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    if source_eid:
                        ent_owner = conn.execute(
                            "SELECT id FROM entity WHERE id = ? AND project_id = ? AND status != 'archived'",
                            (source_eid, pid),
                        ).fetchone()
                        if ent_owner is None:
                            conn.rollback()
                            raise ValueError("关联设定实体不存在或不属于当前作品")
                    if note_id_in:
                        existing_note = conn.execute(
                            "SELECT project_id, branch_id FROM app_studio_wiki_note WHERE id = ?",
                            (note_id_in,),
                        ).fetchone()
                        if existing_note is not None:
                            if str(existing_note["project_id"]) != pid or str(existing_note["branch_id"]) != bid:
                                conn.rollback()
                                raise ValueError("无权修改其他作品或分支的链式笔记")
                        else:
                            note_id_in = ""
                    if not note_id_in and source_eid:
                        ex = conn.execute(
                            "SELECT id FROM app_studio_wiki_note WHERE project_id = ? AND branch_id = ? AND source_entity_id = ?",
                            (pid, bid, source_eid),
                        ).fetchone()
                        if ex is not None:
                            note_id_in = str(ex["id"])
                    if not note_id_in:
                        note_id_in = f"wn_{uuid.uuid4().hex[:12]}"
                    slug = _safe_filename(title_in)[:64] or note_id_in
                    conn.execute(
                        "INSERT INTO app_studio_wiki_note("
                        "  id, project_id, branch_id, slug, title, note_type, aliases_json, tags_json, "
                        "  properties_json, markdown_body, outlinks_json, source_entity_id, pinned, updated_at"
                        ") VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                        "ON CONFLICT(id) DO UPDATE SET "
                        "  slug = excluded.slug, title = excluded.title, note_type = excluded.note_type, "
                        "  aliases_json = excluded.aliases_json, tags_json = excluded.tags_json, "
                        "  properties_json = excluded.properties_json, markdown_body = excluded.markdown_body, "
                        "  outlinks_json = excluded.outlinks_json, pinned = excluded.pinned, updated_at = excluded.updated_at",
                        (
                            note_id_in, pid, bid, slug, title_in, ntype_in,
                            json.dumps(aliases_list, ensure_ascii=False),
                            json.dumps(tags_list, ensure_ascii=False),
                            json.dumps(props_in, ensure_ascii=False),
                            md_in,
                            json.dumps(outlinks_in, ensure_ascii=False),
                            source_eid, pinned_in, now_ts,
                        ),
                    )
                    if source_eid:
                        conn.execute(
                            "INSERT INTO app_entity_meta(entity_id, description, updated_at) VALUES(?, ?, ?) "
                            "ON CONFLICT(entity_id) DO UPDATE SET description = excluded.description, updated_at = excluded.updated_at",
                            (source_eid, md_in[:4000], now_ts),
                        )
                    conn.commit()
                    graph = _build_obsidian_wiki_graph(conn, service, pid, bid, allow_future=True)
                    saved_nid = f"entity:{source_eid}" if source_eid else f"note:{note_id_in}"
                    saved_node = next((n for n in graph["nodes"] if n["id"] == saved_nid), None)
                    return self.send_json(200, {"ok": True, "note": saved_node, "graph": graph})

                if parsed.path in {"/api/studio/wiki/export-vault", "/api/studio/wiki/export-obsidian"}:
                    filename, raw_zip, meta = _build_obsidian_vault_zip(conn, service, pid, bid)
                    return self.send_json(200, {
                        "ok": True,
                        "filename": filename,
                        "mime_type": "application/zip",
                        "data_base64": base64.b64encode(raw_zip).decode("ascii"),
                        **meta,
                    })

                if parsed.path == "/api/studio/wiki/relation":
                    if not isinstance(data, dict):
                        raise ValueError("关系参数必须为 JSON 对象")
                    now_ts = service.now()
                    cur_cid = str(data.get("chapter_id") or "").strip() or None
                    if data.get("delete") is True:
                        rel_id_del = str(data.get("relation_id") or "").strip()
                        if not rel_id_del:
                            raise ValueError("缺少待删除的关系编号")
                        conn.commit()
                        conn.execute("BEGIN IMMEDIATE")
                        conn.execute(
                            "UPDATE app_story_relation SET status = 'archived', updated_at = ? "
                            "WHERE id = ? AND project_id = ? AND branch_id = ?",
                            (now_ts, rel_id_del, pid, bid),
                        )
                        conn.commit()
                        graph = _build_obsidian_wiki_graph(conn, service, pid, bid, current_chapter_id=cur_cid, allow_future=True)
                        return self.send_json(200, {"ok": True, "deleted": rel_id_del, "graph": graph})

                    rel_type = str(data.get("relation_type") or "").strip()[:32]
                    rel_note = str(data.get("note") or "").strip()[:180]
                    if not rel_type:
                        raise ValueError("请填写关系类型（如：宿敌、搭档、师徒、持有）")

                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    ent_rows_r = conn.execute(
                        "SELECT id, canonical_name, aliases_json FROM entity WHERE project_id = ? AND status != 'archived'",
                        (pid,),
                    ).fetchall()
                    valid_eids = {str(r["id"]) for r in ent_rows_r}
                    name_map_r: dict[str, str] = {}
                    for r in ent_rows_r:
                        nm = str(r["canonical_name"] or "").strip()
                        if nm:
                            name_map_r[nm] = str(r["id"])
                        for al in _decode_tags_json(r["aliases_json"]):
                            if al and al not in name_map_r:
                                name_map_r[al] = str(r["id"])

                    def _resolve_or_create_ent(raw_id: str, raw_name: str, default_kind: str = "人物") -> str:
                        cid_s = str(raw_id or "").strip()
                        if cid_s.startswith("entity:"):
                            cid_s = cid_s[7:]
                        elif cid_s.startswith("note:"):
                            nid_lookup = cid_s[5:]
                            nrow = conn.execute(
                                "SELECT source_entity_id, title, note_type FROM app_studio_wiki_note "
                                "WHERE id = ? AND project_id = ? AND branch_id = ?",
                                (nid_lookup, pid, bid),
                            ).fetchone()
                            if nrow is not None:
                                seid_n = str(nrow["source_entity_id"] or "").strip()
                                if seid_n and seid_n in valid_eids:
                                    return seid_n
                                if not raw_name:
                                    raw_name = str(nrow["title"] or "")
                                if str(nrow["note_type"] or "") in {"人物", "地点", "物品", "势力", "规则", "世界观", "其他"}:
                                    default_kind = str(nrow["note_type"])
                            cid_s = ""
                        if cid_s and cid_s in valid_eids:
                            return cid_s
                        nm_s = str(raw_name or "").strip()[:48]
                        if not nm_s:
                            return ""
                        if nm_s in name_map_r:
                            return name_map_r[nm_s]
                        new_eid = f"ent_{uuid.uuid4().hex[:12]}"
                        conn.execute(
                            "INSERT INTO entity(id, project_id, kind, canonical_name, aliases_json, status) "
                            "VALUES(?, ?, ?, ?, '[]', 'active')",
                            (new_eid, pid, default_kind, nm_s),
                        )
                        conn.execute(
                            "INSERT OR REPLACE INTO app_entity_meta(entity_id, description, updated_at) VALUES(?, ?, ?)",
                            (new_eid, "在关系图谱中快速建立的设定实体", now_ts),
                        )
                        valid_eids.add(new_eid)
                        name_map_r[nm_s] = new_eid
                        return new_eid

                    feid = _resolve_or_create_ent(str(data.get("from_entity_id") or ""), str(data.get("from_name") or ""))
                    teid = _resolve_or_create_ent(str(data.get("to_entity_id") or ""), str(data.get("to_name") or ""))
                    if not feid or not teid or feid == teid:
                        conn.rollback()
                        raise ValueError("请选择两个不同的设定实体建立关系")

                    dup_r = conn.execute(
                        "SELECT id FROM app_story_relation "
                        "WHERE project_id = ? AND branch_id = ? AND from_entity_id = ? AND to_entity_id = ? AND relation_type = ? AND status != 'archived'",
                        (pid, bid, feid, teid, rel_type),
                    ).fetchone()
                    if dup_r is not None:
                        rel_id = str(dup_r["id"])
                        if rel_note:
                            conn.execute("UPDATE app_story_relation SET note = ?, updated_at = ? WHERE id = ?", (rel_note, now_ts, rel_id))
                    else:
                        rel_id = f"rel_{uuid.uuid4().hex[:12]}"
                        conn.execute(
                            "INSERT INTO app_story_relation(id, project_id, branch_id, from_entity_id, to_entity_id, "
                            "relation_type, note, status, created_at, updated_at, evidence_json) "
                            "VALUES(?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, '{}')",
                            (rel_id, pid, bid, feid, teid, rel_type, rel_note, now_ts, now_ts),
                        )
                    conn.commit()
                    graph = _build_obsidian_wiki_graph(conn, service, pid, bid, current_chapter_id=cur_cid, allow_future=True)
                    return self.send_json(200, {"ok": True, "relation_id": rel_id, "graph": graph})

                if parsed.path == "/api/studio/voice-profile":
                    if not isinstance(data, dict):
                        raise ValueError("文风配置必须为 JSON 对象")
                    sample_text = str(data.get("sample_text") or "").strip()[:4000]
                    raw_banned = data.get("banned_words")
                    if raw_banned is None:
                        banned_words: list[str] = []
                    elif isinstance(raw_banned, list):
                        banned_words = [str(w).strip()[:40] for w in raw_banned if isinstance(w, str) and w.strip()][:80]
                    elif isinstance(raw_banned, str):
                        banned_words = [w.strip()[:40] for w in _TAG_SPLIT_RE.split(raw_banned) if w.strip()][:80]
                    else:
                        raise ValueError("禁用词列表格式无效")
                    style_preset = str(data.get("style_preset") or "").strip()[:80]
                    now_ts = service.now()
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    conn.execute(
                        "INSERT INTO app_studio_voice_profile(project_id, sample_text, banned_words_json, style_preset, updated_at) "
                        "VALUES(?, ?, ?, ?, ?) "
                        "ON CONFLICT(project_id) DO UPDATE SET "
                        "sample_text = excluded.sample_text, banned_words_json = excluded.banned_words_json, "
                        "style_preset = excluded.style_preset, updated_at = excluded.updated_at",
                        (pid, sample_text, json.dumps(banned_words, ensure_ascii=False), style_preset, now_ts),
                    )
                    vp = _read_voice_profile(conn, pid)
                    conn.commit()
                    return self.send_json(200, {"ok": True, "voice_profile": vp})

                if parsed.path == "/api/studio/chapter-auto-digest":
                    if not isinstance(data, dict):
                        raise ValueError("参数必须为 JSON 对象")
                    target_cid = str(data.get("chapter_id") or "").strip() or None
                    cur_ch, prev_ch, ord_num, total_chs = _single_chapter_bundle(conn, service, pid, bid, target_cid)
                    if cur_ch is None:
                        raise ValueError("目标章节不存在或已删除")
                    body_val = str(data.get("body") if data.get("body") is not None else cur_ch.get("body") or "").strip()
                    paras = [p.strip() for p in body_val.replace("\r\n", "\n").split("\n") if p.strip()]
                    first_p = paras[0][:90] if paras else ""
                    last_p = paras[-1][-110:] if paras else ""
                    bp_goal = ""
                    bp_pov = ""
                    bp_row = conn.execute(
                        "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
                        (pid, bid),
                    ).fetchone()
                    if bp_row and bp_row["payload_json"]:
                        try:
                            bp_obj = json.loads(bp_row["payload_json"])
                            for vol in (bp_obj.get("volumes") or []):
                                for bch in (vol.get("chapters") or []):
                                    if str(bch.get("title") or "").strip() == cur_ch["title"].strip():
                                        bp_goal = str(bch.get("goal") or bch.get("summary") or "").strip()[:240]
                                        bp_pov = str(bch.get("pov") or "").strip()[:80]
                                        break
                                if bp_goal:
                                    break
                        except (TypeError, json.JSONDecodeError):
                            pass
                    prof_row = conn.execute(
                        "SELECT pov, protagonist FROM app_studio_project_profile WHERE project_id = ?",
                        (pid,),
                    ).fetchone()
                    auto_pov = (
                        cur_ch["pov"].strip()
                        or bp_pov
                        or (prev_ch["pov"].strip() if prev_ch else "")
                        or (str(prof_row["pov"] or "").strip() if prof_row else "")
                        or (f"{str(prof_row['protagonist']).strip()}（第三人称限知）" if prof_row and prof_row["protagonist"] else "第三人称限知")
                    )
                    auto_goal = (
                        cur_ch["chapter_goal"].strip()
                        or bp_goal
                        or (prev_ch["next_brief"].strip()[:180] if prev_ch and prev_ch.get("next_brief") else "")
                        or (f"推进《{cur_ch['title']}》主线：{first_p}" if first_p else f"完成《{cur_ch['title']}》核心剧情推进")
                    )
                    auto_scene = (
                        cur_ch["scene_plan"].strip()
                        or (f"开场：{first_p[:56]} → 收束：{last_p[:56]}" if first_p and last_p and first_p != last_p else auto_goal)
                    )
                    auto_recap = cur_ch["recap"].strip() or (f"{first_p[:70]}……{last_p[-70:]}" if len(body_val) > 160 else body_val[:140])
                    auto_hook = cur_ch["hook"].strip() or last_p[:110]
                    auto_next = cur_ch["next_brief"].strip() or (f"承接《{cur_ch['title']}》尾段悬念（{last_p[-60:]}）继续推进。" if last_p else "")

                    # 同步提炼本章世界账本变动（人物状态/关系/时间线/伏笔推进/新实体），默认先走零成本现代白话规则抽取，若显式请求且已配模型则增强提炼
                    ent_rows_dig = conn.execute(
                        "SELECT id, kind, canonical_name, aliases_json FROM entity "
                        "WHERE project_id = ? AND status != 'archived' LIMIT 160",
                        (pid,),
                    ).fetchall()
                    name_to_ent_dig: dict[str, tuple[str, str]] = {}
                    for er in ent_rows_dig:
                        nm = str(er["canonical_name"] or "").strip()
                        if nm:
                            name_to_ent_dig[nm] = (er["id"], er["kind"])
                        for al in _decode_tags_json(er["aliases_json"]):
                            if al and al not in name_to_ent_dig:
                                name_to_ent_dig[al] = (er["id"], er["kind"])

                    ledger_states = _extract_modern_draft_states(body_val, name_to_ent_dig)
                    ledger_relations: list[dict[str, str]] = []
                    ledger_timeline: list[dict[str, str]] = []
                    ledger_foreshadow: list[dict[str, str]] = []
                    ledger_new_entities: list[dict[str, str]] = []
                    use_ai_digest = bool(data.get("use_ai", False))
                    digest_source = "heuristic"

                    # 规则兜底：如正文满 200 字，自动生成 1 条关键时间线事件，并扫描是否呼应已有未回收伏笔
                    if len(body_val) >= 120:
                        ledger_timeline.append({
                            "title": f"《{cur_ch['title']}》关键推进",
                            "event_time": f"第 {ord_num} 章",
                            "summary": (auto_recap or first_p)[:120],
                        })
                    open_plots_dig = conn.execute(
                        "SELECT id, stage, text FROM app_plot_item "
                        "WHERE project_id = ? AND branch_id = ? AND archived = 0 AND stage IN ('setup', 'develop') "
                        "ORDER BY rowid DESC LIMIT 12",
                        (pid, bid),
                    ).fetchall()
                    for op in open_plots_dig:
                        pt = str(op["text"] or "").strip()
                        tokens = [w for w in re.findall(r"[\u4e00-\u9fff]{2,5}", pt) if w not in {"主角", "反派", "发现", "开始", "之后", "自己", "因为", "所以", "突然"}]
                        hits = [w for w in tokens[:8] if w in body_val]
                        if len(hits) >= 2:
                            ledger_foreshadow.append({
                                "plot_id": str(op["id"]),
                                "plot_text": pt[:90],
                                "action": "develop",
                                "note": f"本章正文提及「{'、'.join(hits[:3])}」，推进了该条伏笔。",
                            })

                    if use_ai_digest and len(body_val) >= 80:
                        try:
                            settings_payload_dig = moyu_model_connections._payload(conn, pid)
                            rr_dig = _read_role_routing(conn, pid, settings_payload_dig)
                            dig_cfg = _resolve_role_runtime_config(
                                conn, pid, settings_payload_dig,
                                rr_dig.get("editor_connection_id") or rr_dig.get("junior_editor_connection_id") or "",
                                "summary", moyu_model_connections,
                            )
                            has_saved_dig = bool(settings_payload_dig.get("connections") or settings_payload_dig.get("model"))
                            if dig_cfg and dig_cfg.get("base_url") and not _is_synthetic_test_config(dig_cfg, has_saved_settings=has_saved_dig):
                                known_names = [str(er["canonical_name"]) for er in ent_rows_dig[:30] if er["canonical_name"]]
                                plot_ctx = "\n".join(f"- [{p['id']}] {str(p['text'] or '')[:80]}" for p in open_plots_dig[:8])
                                sys_dig = (
                                    "你是长篇小说【世界账本记录官】，负责在作者写完一章后精准提炼章节回顾与世界观变化，防止后续章节失忆、吃设定或漏伏笔。"
                                    "严格只输出合法 JSON 对象，禁止 Markdown 围栏与多余说明。"
                                )
                                usr_dig = (
                                    f"章节：《{cur_ch['title']}》（第 {ord_num} 章）\n"
                                    f"已知核心设定/人物：{('、'.join(known_names)) or '暂无'}\n"
                                    f"未回收伏笔清单：\n{plot_ctx or '暂无'}\n\n"
                                    f"本章正文：\n<<<\n{_sample_audit_excerpt(body_val)}\n>>>\n\n"
                                    "请提取严格 JSON（无变化的数组留空 []，绝不胡编；人物名必须优先完全使用【已知核心设定/人物】中的标准全称；不要为未出场或无变化角色输出「原文未提及」占位条）：\n"
                                    '{"recap":"80-160字本章精准剧情摘要","hook":"本章结尾悬念钩子","next_brief":"下一章必须承接的局面与任务",'
                                    '"character_states":[{"entity_name":"人物名","attribute":"生死状态|伤势状态|当前境界|当前位置|持有物品/能力","value":"最新状态","quote":"原文依据短句"}],'
                                    '"relationships":[{"from":"人物A","to":"人物B","relation_type":"宿敌|盟友|师徒|上下级|暧昧|反目","note":"本章关系变化说明"}],'
                                    '"timeline_events":[{"title":"12字内关键事件名","event_time":"时间标记","summary":"一句话经过"}],'
                                    '"foreshadow_updates":[{"plot_id":"已有伏笔id或空","plot_text":"伏笔内容","action":"setup|develop|payoff","note":"本章推进或新埋说明"}],'
                                    '"new_entities":[{"kind":"人物|地点|物品|势力|规则","name":"新出场关键名称","description":"一句话定位"}]}'
                                )
                                conn.commit()
                                parsed_dig, _raw_dig = _call_conception_llm(
                                    moyu_provider, dig_cfg, sys_dig, usr_dig,
                                    preferred_max_tokens=2048, temperature=0.25,
                                    idle_timeout=45, total_timeout=90,
                                )
                                if isinstance(parsed_dig, Mapping):
                                    digest_source = "ai"
                                    if str(parsed_dig.get("recap") or "").strip():
                                        auto_recap = str(parsed_dig["recap"]).strip()
                                    if str(parsed_dig.get("hook") or "").strip():
                                        auto_hook = str(parsed_dig["hook"]).strip()
                                    if str(parsed_dig.get("next_brief") or "").strip():
                                        auto_next = str(parsed_dig["next_brief"]).strip()
                                    if isinstance(parsed_dig.get("character_states"), list) and parsed_dig["character_states"]:
                                        ledger_states = [
                                            {
                                                "entity_name": str(x.get("entity_name") or "").strip()[:32],
                                                "attribute": str(x.get("attribute") or "状态").strip()[:32],
                                                "value": str(x.get("value") or "").strip()[:80],
                                                "quote": str(x.get("quote") or "").strip()[:120],
                                            }
                                            for x in parsed_dig["character_states"][:8]
                                            if isinstance(x, Mapping) and str(x.get("entity_name") or "").strip() and str(x.get("value") or "").strip()
                                        ]
                                    if isinstance(parsed_dig.get("relationships"), list):
                                        ledger_relations = [
                                            {
                                                "from": str(x.get("from") or "").strip()[:32],
                                                "to": str(x.get("to") or "").strip()[:32],
                                                "relation_type": str(x.get("relation_type") or "关联").strip()[:24],
                                                "note": str(x.get("note") or "").strip()[:100],
                                            }
                                            for x in parsed_dig["relationships"][:6]
                                            if isinstance(x, Mapping) and str(x.get("from") or "").strip() and str(x.get("to") or "").strip()
                                        ]
                                    if isinstance(parsed_dig.get("timeline_events"), list) and parsed_dig["timeline_events"]:
                                        ledger_timeline = [
                                            {
                                                "title": str(x.get("title") or "").strip()[:48],
                                                "event_time": str(x.get("event_time") or f"第 {ord_num} 章").strip()[:32],
                                                "summary": str(x.get("summary") or "").strip()[:140],
                                            }
                                            for x in parsed_dig["timeline_events"][:4]
                                            if isinstance(x, Mapping) and str(x.get("title") or "").strip()
                                        ]
                                    if isinstance(parsed_dig.get("foreshadow_updates"), list):
                                        ledger_foreshadow = [
                                            {
                                                "plot_id": str(x.get("plot_id") or "").strip()[:80],
                                                "plot_text": str(x.get("plot_text") or "").strip()[:120],
                                                "action": str(x.get("action") or "develop").strip() if str(x.get("action") or "").strip() in {"setup", "develop", "payoff"} else "develop",
                                                "note": str(x.get("note") or "").strip()[:120],
                                            }
                                            for x in parsed_dig["foreshadow_updates"][:6]
                                            if isinstance(x, Mapping) and (str(x.get("plot_id") or "").strip() or str(x.get("plot_text") or "").strip())
                                        ]
                                    if isinstance(parsed_dig.get("new_entities"), list):
                                        ledger_new_entities = [
                                            {
                                                "kind": str(x.get("kind") or "人物").strip() if str(x.get("kind") or "").strip() in {"人物", "地点", "物品", "势力", "规则", "世界观", "其他"} else "其他",
                                                "name": str(x.get("name") or "").strip()[:36],
                                                "description": str(x.get("description") or "").strip()[:160],
                                            }
                                            for x in parsed_dig["new_entities"][:6]
                                            if isinstance(x, Mapping) and str(x.get("name") or "").strip() and str(x.get("name") or "").strip() not in name_to_ent_dig
                                        ]
                        except Exception:
                            pass

                    return self.send_json(200, {
                        "ok": True,
                        "source": digest_source,
                        "chapter_id": cur_ch["id"],
                        "ordinal": ord_num,
                        "total_chapters": total_chs,
                        "digest": {
                            "chapter_goal": auto_goal[:400],
                            "scene_plan": auto_scene[:400],
                            "pov": auto_pov[:120],
                            "recap": auto_recap[:360],
                            "hook": auto_hook[:220],
                            "next_brief": auto_next[:300],
                        },
                        "ledger_updates": {
                            "character_states": ledger_states,
                            "relationships": ledger_relations,
                            "timeline_events": ledger_timeline,
                            "foreshadow_updates": ledger_foreshadow,
                            "new_entities": ledger_new_entities,
                        },
                    })

                if parsed.path == "/api/studio/world-ledger/commit":
                    if not isinstance(data, dict):
                        raise ValueError("世界账本写入参数必须为 JSON 对象")
                    target_cid = str(data.get("chapter_id") or "").strip() or None
                    cur_ch_wl, _, ord_wl, _ = _single_chapter_bundle(conn, service, pid, bid, target_cid)
                    cid_wl = str(cur_ch_wl["id"]) if cur_ch_wl else None
                    now_ts = service.now()
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")

                    ent_rows_wl = conn.execute(
                        "SELECT id, kind, canonical_name, aliases_json FROM entity WHERE project_id = ? AND status != 'archived'",
                        (pid,),
                    ).fetchall()
                    name_to_id: dict[str, str] = {}
                    id_to_kind: dict[str, str] = {}
                    for er in ent_rows_wl:
                        eid_s = str(er["id"])
                        id_to_kind[eid_s] = str(er["kind"] or "其他")
                        nm = str(er["canonical_name"] or "").strip()
                        if nm:
                            name_to_id[nm] = eid_s
                        for al in _decode_tags_json(er["aliases_json"]):
                            if al and al not in name_to_id:
                                name_to_id[al] = eid_s

                    counts = {"entities": 0, "character_states": 0, "relationships": 0, "timeline_events": 0, "foreshadow_updates": 0, "digest_saved": False}

                    def _ensure_entity_id(ename: str, default_kind: str = "人物", desc: str = "") -> str:
                        clean = str(ename or "").strip()[:48]
                        if not clean:
                            return ""
                        if clean in name_to_id:
                            return name_to_id[clean]
                        # 同类型唯一简称/全称防重匹配（如人物「周伯」→「老铁匠周伯」），严禁跨类型误并
                        if len(clean) >= 2:
                            fuzzy_hits = [
                                eid for nm, eid in name_to_id.items()
                                if len(nm) >= 2
                                and id_to_kind.get(eid) == default_kind
                                and (clean in nm or nm in clean)
                            ]
                            uniq_hits = list(dict.fromkeys(fuzzy_hits))
                            if len(uniq_hits) == 1:
                                name_to_id[clean] = uniq_hits[0]
                                return uniq_hits[0]
                        new_eid = f"ent_{uuid.uuid4().hex[:12]}"
                        conn.execute(
                            "INSERT INTO entity(id, project_id, kind, canonical_name, aliases_json, status) "
                            "VALUES(?, ?, ?, ?, '[]', 'active')",
                            (new_eid, pid, default_kind, clean),
                        )
                        conn.execute(
                            "INSERT OR REPLACE INTO app_entity_meta(entity_id, description, updated_at) VALUES(?, ?, ?)",
                            (new_eid, desc[:300], now_ts),
                        )
                        name_to_id[clean] = new_eid
                        id_to_kind[new_eid] = default_kind
                        counts["entities"] += 1
                        return new_eid

                    # 1. 可选落盘本章 recap/hook/next_brief（不递增 state.version，避免 409；若缺少 meta 行则自动补建）
                    dig_in = data.get("digest") if isinstance(data.get("digest"), Mapping) else None
                    if dig_in and cid_wl:
                        meta_row = conn.execute("SELECT chapter_id FROM app_chapter_meta WHERE chapter_id = ?", (cid_wl,)).fetchone()
                        clean_dig = {
                            col: str(dig_in.get(col) or "").strip()[:lim]
                            for col, lim in (("recap", 360), ("hook", 220), ("next_brief", 300), ("chapter_goal", 400), ("scene_plan", 400), ("pov", 120))
                        }
                        if any(clean_dig.values()):
                            if meta_row is None:
                                conn.execute(
                                    "INSERT INTO app_chapter_meta("
                                    "  chapter_id, status, chapter_goal, scene_plan, pov, foreshadowing_op, hook, next_brief, recap, updated_at"
                                    ") VALUES(?, '草稿', ?, ?, ?, '', ?, ?, ?, ?)",
                                    (
                                        cid_wl,
                                        clean_dig["chapter_goal"],
                                        clean_dig["scene_plan"],
                                        clean_dig["pov"],
                                        clean_dig["hook"],
                                        clean_dig["next_brief"],
                                        clean_dig["recap"],
                                        now_ts,
                                    ),
                                )
                                counts["digest_saved"] = True
                            else:
                                updates_sql: list[str] = []
                                updates_val: list[Any] = []
                                for col, val_s in clean_dig.items():
                                    if val_s:
                                        updates_sql.append(f"{col} = ?")
                                        updates_val.append(val_s)
                                updates_sql.append("updated_at = ?")
                                updates_val.append(now_ts)
                                updates_val.append(cid_wl)
                                conn.execute(f"UPDATE app_chapter_meta SET {', '.join(updates_sql)} WHERE chapter_id = ?", updates_val)
                                counts["digest_saved"] = True

                    # 2. 新设定实体
                    for ne in (data.get("new_entities") if isinstance(data.get("new_entities"), list) else [])[:12]:
                        if not isinstance(ne, Mapping):
                            continue
                        nm = str(ne.get("name") or "").strip()[:48]
                        if not nm or nm in name_to_id:
                            continue
                        kd = str(ne.get("kind") or "人物").strip()
                        if kd not in {"人物", "地点", "物品", "势力", "规则", "世界观", "其他"}:
                            kd = "其他"
                        _ensure_entity_id(nm, kd, str(ne.get("description") or "").strip())

                    # 3. 人物状态变化（同实体同属性旧状态写入严格单调 ISO-8601 valid_end/valid_start，并在 knowledge_scope_json 标注 available_from）
                    for st in (data.get("character_states") if isinstance(data.get("character_states"), list) else [])[:16]:
                        if not isinstance(st, Mapping):
                            continue
                        en = str(st.get("entity_name") or "").strip()[:48]
                        attr = str(st.get("attribute") or "").strip()[:60]
                        val = str(st.get("value") or "").strip()[:120]
                        if not en or not attr or not val:
                            continue
                        eid = _ensure_entity_id(en, "人物", f"在《{cur_ch_wl['title'] if cur_ch_wl else '正文'}》中记录状态：{attr}={val}")
                        if not eid:
                            continue
                        close_iso, open_iso = _next_monotonic_iso_pair(conn, pid, bid, eid, attr)
                        conn.execute(
                            "UPDATE character_state SET valid_end = ? "
                            "WHERE project_id = ? AND branch_id = ? AND entity_id = ? AND attribute = ? "
                            "AND (valid_end IS NULL OR valid_end = '')",
                            (close_iso, pid, bid, eid, attr),
                        )
                        csid = f"cs_{uuid.uuid4().hex[:12]}"
                        kscope_str = json.dumps({"available_from": int(ord_wl)}, ensure_ascii=False) if ord_wl else "{}"
                        conn.execute(
                            "INSERT INTO character_state(id, project_id, branch_id, entity_id, attribute, "
                            "value_json, event_id, valid_start, valid_end, knowledge_scope_json, source_assertion_id) "
                            "VALUES(?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, NULL)",
                            (csid, pid, bid, eid, attr, json.dumps(val, ensure_ascii=False), open_iso, kscope_str),
                        )
                        counts["character_states"] += 1

                    # 4. 人物关系（按 from/to/relation_type 去重更新）
                    for rel in (data.get("relationships") if isinstance(data.get("relationships"), list) else [])[:12]:
                        if not isinstance(rel, Mapping):
                            continue
                        fn = str(rel.get("from") or "").strip()[:48]
                        tn = str(rel.get("to") or "").strip()[:48]
                        rt = str(rel.get("relation_type") or "").strip()[:32]
                        nt = str(rel.get("note") or "").strip()[:160]
                        if not fn or not tn or fn == tn or not rt:
                            continue
                        feid = _ensure_entity_id(fn, "人物")
                        teid = _ensure_entity_id(tn, "人物")
                        if not feid or not teid or feid == teid:
                            continue
                        dup = conn.execute(
                            "SELECT id FROM app_story_relation "
                            "WHERE project_id = ? AND branch_id = ? AND from_entity_id = ? AND to_entity_id = ? AND relation_type = ? AND status != 'archived'",
                            (pid, bid, feid, teid, rt),
                        ).fetchone()
                        if dup is not None:
                            if nt:
                                conn.execute("UPDATE app_story_relation SET note = ?, updated_at = ? WHERE id = ?", (nt, now_ts, dup["id"]))
                        else:
                            rid = f"rel_{uuid.uuid4().hex[:12]}"
                            conn.execute(
                                "INSERT INTO app_story_relation(id, project_id, branch_id, from_entity_id, to_entity_id, "
                                "relation_type, note, status, created_at, updated_at, evidence_json) "
                                "VALUES(?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, '{}')",
                                (rid, pid, bid, feid, teid, rt, nt, now_ts, now_ts),
                            )
                        counts["relationships"] += 1

                    # 5. 时间线事件
                    max_ord_row = conn.execute(
                        "SELECT COALESCE(MAX(ordinal), 0) FROM app_timeline_event WHERE project_id = ? AND branch_id = ?",
                        (pid, bid),
                    ).fetchone()
                    next_tl_ord = int(max_ord_row[0] or 0)
                    for ev in (data.get("timeline_events") if isinstance(data.get("timeline_events"), list) else [])[:8]:
                        if not isinstance(ev, Mapping):
                            continue
                        tt = str(ev.get("title") or "").strip()[:80]
                        if not tt:
                            continue
                        et = str(ev.get("event_time") or (f"第 {ord_wl} 章" if ord_wl else "")).strip()[:48]
                        sm = str(ev.get("summary") or "").strip()[:240]
                        dup_tl = conn.execute(
                            "SELECT id FROM app_timeline_event WHERE project_id = ? AND branch_id = ? AND title = ? AND COALESCE(chapter_id, '') = ?",
                            (pid, bid, tt, cid_wl or ""),
                        ).fetchone()
                        if dup_tl is None:
                            next_tl_ord += 1
                            tlid = f"tl_{uuid.uuid4().hex[:12]}"
                            conn.execute(
                                "INSERT INTO app_timeline_event(id, project_id, branch_id, title, event_time, chapter_id, "
                                "entity_ids_json, summary, status, ordinal, created_at, updated_at, evidence_json) "
                                "VALUES(?, ?, ?, ?, ?, ?, '[]', ?, 'occurred', ?, ?, ?, '{}')",
                                (tlid, pid, bid, tt, et, cid_wl, sm, next_tl_ord, now_ts, now_ts),
                            )
                            counts["timeline_events"] += 1

                    # 6. 伏笔埋设 / 推进 / 回收（同步 app_plot_item + app_foreshadow_link）
                    for fs in (data.get("foreshadow_updates") if isinstance(data.get("foreshadow_updates"), list) else [])[:10]:
                        if not isinstance(fs, Mapping):
                            continue
                        plot_id = str(fs.get("plot_id") or "").strip()[:80]
                        plot_text = str(fs.get("plot_text") or "").strip()[:200]
                        raw_action = str(fs.get("action") or "develop").strip()
                        action_map = {
                            "setup": "setup", "plant": "setup", "埋下": "setup", "埋设": "setup",
                            "develop": "develop", "推进": "develop",
                            "payoff": "payoff", "回收": "payoff", "收束": "payoff", "揭晓": "payoff",
                        }
                        action = action_map.get(raw_action.lower(), action_map.get(raw_action, "develop"))
                        note_s = str(fs.get("note") or "").strip()[:200]
                        if plot_id:
                            exists_p = conn.execute(
                                "SELECT id FROM app_plot_item WHERE id = ? AND project_id = ? AND branch_id = ?",
                                (plot_id, pid, bid),
                            ).fetchone()
                            if exists_p is not None:
                                conn.execute(
                                    "UPDATE app_plot_item SET stage = ?, updated_at = ? WHERE id = ?",
                                    (action, now_ts, plot_id),
                                )
                            else:
                                plot_id = ""
                        if not plot_id and plot_text:
                            dup_plot = conn.execute(
                                "SELECT id FROM app_plot_item WHERE project_id = ? AND branch_id = ? AND archived = 0 AND text = ?",
                                (pid, bid, plot_text),
                            ).fetchone()
                            if dup_plot is not None:
                                plot_id = str(dup_plot["id"])
                                conn.execute(
                                    "UPDATE app_plot_item SET stage = ?, updated_at = ? WHERE id = ?",
                                    (action, now_ts, plot_id),
                                )
                            else:
                                plot_id = f"plot_{uuid.uuid4().hex[:12]}"
                                conn.execute(
                                    "INSERT INTO app_plot_item(id, project_id, branch_id, stage, text, created_at, updated_at, archived) "
                                    "VALUES(?, ?, ?, ?, ?, ?, ?, 0)",
                                    (plot_id, pid, bid, action, plot_text, now_ts, now_ts),
                                )
                        if plot_id:
                            link_kind = "plant" if action == "setup" else action
                            dup_fl = conn.execute(
                                "SELECT id FROM app_foreshadow_link "
                                "WHERE project_id = ? AND branch_id = ? AND plot_id = ? AND COALESCE(chapter_id, '') = ? AND kind = ?",
                                (pid, bid, plot_id, cid_wl or "", link_kind),
                            ).fetchone()
                            if dup_fl is None:
                                flid = f"fl_{uuid.uuid4().hex[:12]}"
                                conn.execute(
                                    "INSERT INTO app_foreshadow_link(id, project_id, branch_id, plot_id, chapter_id, kind, note, created_at, updated_at, evidence_json) "
                                    "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')",
                                    (flid, pid, bid, plot_id, cid_wl, link_kind, note_s or plot_text, now_ts, now_ts),
                                )
                                counts["foreshadow_updates"] += 1

                    conn.commit()
                    return self.send_json(200, {"ok": True, "committed": counts})

                if parsed.path == "/api/studio/maintenance/compact-chunks":
                    # 显式安全运维：只清理已终态、有 result_json 或已 purged 项目的整组历史流式 chunk，严格排除多轮续写失败断点
                    if not isinstance(data, dict) or data.get("confirm") is not True:
                        raise ValueError("请传 confirm=true 确认执行历史流式碎片清理")
                    keep_recent = max(0, min(50, int(data.get("keep_recent_runs", 5))))
                    all_projects = bool(data.get("all_projects") is True)
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    if all_projects:
                        keep_rows = conn.execute(
                            "SELECT id FROM ai_run ORDER BY started_at DESC, rowid DESC LIMIT ?",
                            (keep_recent,),
                        ).fetchall() if keep_recent > 0 else []
                        cand_runs = conn.execute(
                            "SELECT r.id, r.project_id, r.status AS r_status, COALESCE(r.consent_json, '') AS consent_json, "
                            "COALESCE(j.status, '') AS j_status, COALESCE(j.result_json, '') AS result_json "
                            "FROM ai_run r LEFT JOIN app_ai_job j ON j.ai_run_id = r.id "
                            "WHERE EXISTS (SELECT 1 FROM app_ai_chunk c WHERE c.ai_run_id = r.id)"
                        ).fetchall()
                    else:
                        keep_rows = conn.execute(
                            "SELECT id FROM ai_run WHERE project_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?",
                            (pid, keep_recent),
                        ).fetchall() if keep_recent > 0 else []
                        cand_runs = conn.execute(
                            "SELECT r.id, r.project_id, r.status AS r_status, COALESCE(r.consent_json, '') AS consent_json, "
                            "COALESCE(j.status, '') AS j_status, COALESCE(j.result_json, '') AS result_json "
                            "FROM ai_run r LEFT JOIN app_ai_job j ON j.ai_run_id = r.id "
                            "WHERE r.project_id = ? AND EXISTS (SELECT 1 FROM app_ai_chunk c WHERE c.ai_run_id = r.id)",
                            (pid,),
                        ).fetchall()
                    keep_ids = {str(r["id"]) for r in keep_rows}
                    purged_pids = {
                        str(r["project_id"])
                        for r in conn.execute("SELECT DISTINCT project_id FROM event_log WHERE event_type = 'project.purged'").fetchall()
                    }
                    purge_run_ids: list[str] = []
                    for r in cand_runs:
                        rid = str(r["id"])
                        if rid in keep_ids:
                            continue
                        is_purged = str(r["project_id"]) in purged_pids
                        r_done = str(r["r_status"]) in {"success", "failed", "canceled"}
                        j_done = str(r["j_status"]) in {"", "success", "failed", "canceled"}
                        if not (is_purged or (r_done and j_done)):
                            continue
                        if str(r["r_status"]) in {"failed", "canceled"} and "budgeted_continuation" in str(r["consent_json"]):
                            continue
                        if not is_purged and not str(r["result_json"]).strip() and str(r["r_status"]) == "success":
                            continue
                        purge_run_ids.append(rid)
                    deleted_chunks = 0
                    for rid in purge_run_ids:
                        cur_del = conn.execute("DELETE FROM app_ai_chunk WHERE ai_run_id = ?", (rid,))
                        deleted_chunks += int(cur_del.rowcount or 0)
                    conn.commit()
                    try:
                        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                    except sqlite3.DatabaseError:
                        pass
                    return self.send_json(200, {
                        "ok": True,
                        "compacted_runs": len(purge_run_ids),
                        "deleted_chunks": deleted_chunks,
                    })

                if parsed.path == "/api/studio/model-capabilities/sync":
                    force = bool(data.get("force", False))
                    custom_ctx = data.get("custom_context_window")
                    custom_out = data.get("custom_max_output")
                    target_conn_id = data.get("connection_id")
                    if custom_ctx is not None:
                        if isinstance(custom_ctx, bool) or not isinstance(custom_ctx, int) or not 4_096 <= custom_ctx <= 10_000_000:
                            raise ValueError("自定义上下文窗口必须为 4,096 至 10,000,000 的整数")
                    if custom_out is not None:
                        if isinstance(custom_out, bool) or not isinstance(custom_out, int) or not 256 <= custom_out <= 128_000:
                            raise ValueError("自定义最大输出上限必须为 256 至 128,000 的整数")
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    payload = moyu_model_connections._payload(conn, pid)
                    changed = False
                    entries = list(payload.get("connections") or [])
                    active_id = str(target_conn_id or payload.get("default_connection_id") or "")
                    active_entry = next((item for item in entries if item.get("id") == active_id), None)
                    if active_entry is not None and (custom_ctx is not None or custom_out is not None or "custom_context_window" in data or "custom_max_output" in data):
                        updated_entry = dict(active_entry)
                        if "custom_context_window" in data:
                            if custom_ctx is None:
                                updated_entry.pop("_custom_context_window", None)
                            else:
                                updated_entry["_custom_context_window"] = custom_ctx
                        if "custom_max_output" in data:
                            if custom_out is None:
                                updated_entry.pop("_custom_max_output", None)
                            else:
                                updated_entry["_custom_max_output"] = custom_out
                        payload["connections"] = [updated_entry if item.get("id") == active_entry.get("id") else item for item in entries]
                        active_entry = updated_entry
                        changed = True
                    if active_entry is not None:
                        caps = moyu_provider.resolve_model_capabilities(
                            active_entry.get("model", ""), active_entry.get("base_url", ""),
                            active_entry.get("_discovered_capabilities"),
                            custom_context_window=active_entry.get("_custom_context_window"),
                            custom_max_output=active_entry.get("_custom_max_output"),
                        )
                        active_protocol = active_entry.get("api_protocol", "chat_completions")
                    else:
                        caps = moyu_provider.resolve_model_capabilities(
                            payload.get("model", ""), payload.get("base_url", ""),
                            custom_context_window=custom_ctx, custom_max_output=custom_out,
                        )
                        active_protocol = payload.get("api_protocol", "chat_completions")
                    upgraded_max = None
                    current_params = dict(payload.get("parameters") or {})
                    current_max = current_params.get("max_tokens", 3000)
                    if caps.get("known") and caps.get("max_output_tokens") and (force or current_max <= 4096):
                        min_allowed = 16 if active_protocol == "responses" else 1
                        target_max = max(min_allowed, min(128_000, int(caps["max_output_tokens"])))
                        if current_max != target_max:
                            payload["parameters"] = {**current_params, "max_tokens": target_max}
                            upgraded_max = target_max
                            changed = True
                    if changed:
                        moyu_settings._write_settings(conn, pid, payload)
                    pub = moyu_settings.public_settings(conn, pid)
                    return self.send_json(200, {
                        "synced": changed,
                        "upgraded_max_tokens": upgraded_max,
                        "capabilities": pub.get("model_capabilities") or caps,
                        "settings": pub,
                    })

                if parsed.path == "/api/studio/conception/save-prompt":
                    if not isinstance(data, dict):
                        raise ValueError("请求参数必须为 JSON 对象")
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    saved = _save_conception_prompts(conn, moyu_prompt_templates, data)
                    conn.commit()
                    return self.send_json(200, {"ok": True, **saved})

                if parsed.path == "/api/studio/conception/directions":
                    if not isinstance(data, dict):
                        raise ValueError("请求参数必须为 JSON 对象")
                    title = str(data.get("title") or "").strip()[:100]
                    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
                    spec = data.get("spec") if isinstance(data.get("spec"), Mapping) else {}
                    preset = _get_conception_preset(data.get("preset_id"))
                    custom_prompts = data.get("custom_prompts") if isinstance(data.get("custom_prompts"), Mapping) else {}
                    force_offline = bool(data.get("force_offline", False))
                    force_ai = bool(data.get("force_ai", False))
                    sys_prompt, user_prompt = _build_conception_directions_messages(
                        title=title, seed_idea=seed_idea, spec=spec, preset=preset, custom_prompts=custom_prompts,
                    )
                    settings_payload = moyu_model_connections._payload(conn, pid)
                    role_routing = _read_role_routing(conn, pid, settings_payload)
                    editor_cfg = _resolve_role_runtime_config(
                        conn, pid, settings_payload,
                        role_routing.get("editor_connection_id", ""),
                        "brainstorm", moyu_model_connections,
                    )
                    use_ai = (not force_offline) and bool(editor_cfg) and (force_ai or not _is_synthetic_test_config(editor_cfg))
                    conn.commit()
                    if not use_ai:
                        dirs = _build_offline_conception_directions(title=title, seed_idea=seed_idea, spec=spec)
                        return self.send_json(200, {
                            "ok": True,
                            "source": "offline",
                            "model_used": "",
                            "notice": "",
                            "compiled_prompt": {"system": sys_prompt, "user": user_prompt},
                            "directions": dirs,
                        })
                    assert editor_cfg is not None
                    parsed_obj, raw_text = _call_conception_llm(
                        moyu_provider, editor_cfg, sys_prompt, user_prompt,
                        preferred_max_tokens=16384, temperature=0.72, idle_timeout=150, total_timeout=300,
                    )
                    raw_list = parsed_obj.get("directions") if isinstance(parsed_obj, dict) and isinstance(parsed_obj.get("directions"), list) else []
                    notice = ""
                    if not raw_list:
                        salvaged = _salvage_json_objects_from_array(raw_text, "directions")
                        if salvaged:
                            raw_list = salvaged
                            notice = f"模型思考非常充分，已自动无损抢救出 {len(salvaged)} 套完整商业内投方案并补齐备选。"
                    if not raw_list:
                        raise ValueError("模型未返回有效的商业立项方案 JSON，请点重试或适当精简自定义提示词后再试")
                    dirs = _normalize_conception_directions(raw_list, title=title, seed_idea=seed_idea, spec=spec)
                    return self.send_json(200, {
                        "ok": True,
                        "source": "ai",
                        "model_used": str(editor_cfg.get("model") or ""),
                        "notice": notice,
                        "compiled_prompt": {"system": sys_prompt, "user": user_prompt},
                        "directions": dirs,
                    })

                if parsed.path == "/api/studio/conception/bible":
                    if not isinstance(data, dict):
                        raise ValueError("请求参数必须为 JSON 对象")
                    direction = data.get("direction") if isinstance(data.get("direction"), Mapping) else {}
                    title = str(data.get("title") or direction.get("suggested_title") or "").strip()[:100] or "未命名长篇"
                    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
                    spec = data.get("spec") if isinstance(data.get("spec"), Mapping) else {}
                    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
                    raw_counts = data.get("counts") if isinstance(data.get("counts"), Mapping) else {}
                    counts = {
                        "volumes": max(1, min(4, int(raw_counts.get("volumes") or 1))),
                        "chapters_per_volume": max(1, min(20, int(raw_counts.get("chapters_per_volume") or 10))),
                        "scenes_per_chapter": max(1, min(4, int(raw_counts.get("scenes_per_chapter") or 2))),
                    }
                    volume_offset = max(0, min(50, int(data.get("volume_offset") or 0)))
                    preset = _get_conception_preset(data.get("preset_id"))
                    custom_prompts = data.get("custom_prompts") if isinstance(data.get("custom_prompts"), Mapping) else {}
                    force_offline = bool(data.get("force_offline", False))
                    force_ai = bool(data.get("force_ai", False))
                    sys_prompt, user_prompt = _build_conception_bible_messages(
                        title=title, seed_idea=seed_idea, spec=spec, direction=direction,
                        counts=counts, refinement_note=refinement_note, preset=preset, custom_prompts=custom_prompts,
                    )
                    settings_payload = moyu_model_connections._payload(conn, pid)
                    role_routing = _read_role_routing(conn, pid, settings_payload)
                    editor_cfg = _resolve_role_runtime_config(
                        conn, pid, settings_payload,
                        role_routing.get("editor_connection_id", ""),
                        "outline", moyu_model_connections,
                    )
                    use_ai = (not force_offline) and bool(editor_cfg) and (force_ai or not _is_synthetic_test_config(editor_cfg))
                    conn.commit()
                    if not use_ai:
                        res = _normalize_conception_bible(
                            None, title=title, seed_idea=seed_idea, spec=spec, direction=direction,
                            counts=counts, volume_offset=volume_offset, moyu_workspace=moyu_workspace,
                        )
                        return self.send_json(200, {
                            "ok": True,
                            "source": "offline",
                            "model_used": "",
                            "notice": "",
                            "compiled_prompt": {"system": sys_prompt, "user": user_prompt},
                            **res,
                        })
                    assert editor_cfg is not None
                    parsed_obj, raw_text = _call_conception_llm(
                        moyu_provider, editor_cfg, sys_prompt, user_prompt,
                        preferred_max_tokens=24576, temperature=0.62, idle_timeout=180, total_timeout=360,
                    )
                    notice = ""
                    if parsed_obj is None:
                        salvaged_cards = _salvage_json_objects_from_array(raw_text, "world_cards")
                        salvaged_vols = _salvage_json_objects_from_array(raw_text, "volumes")
                        if salvaged_cards or salvaged_vols:
                            parsed_obj = {"world_cards": salvaged_cards, "volumes": salvaged_vols}
                            notice = "模型输出的企划书非常详尽，已自动抢救完整设定卡与卷章细纲并补全结构。"
                    if parsed_obj is None:
                        raise ValueError("模型未返回完整的立项企划 JSON，请点重试或减少本次首建章数后再试")
                    res = _normalize_conception_bible(
                        parsed_obj, title=title, seed_idea=seed_idea, spec=spec, direction=direction,
                        counts=counts, volume_offset=volume_offset, moyu_workspace=moyu_workspace,
                    )
                    return self.send_json(200, {
                        "ok": True,
                        "source": "ai",
                        "model_used": str(editor_cfg.get("model") or ""),
                        "notice": notice,
                        "compiled_prompt": {"system": sys_prompt, "user": user_prompt},
                        **res,
                    })

                if parsed.path == "/api/studio/conception/foundation":
                    if not isinstance(data, dict):
                        raise ValueError("请求参数必须为 JSON 对象")
                    direction = data.get("direction") if isinstance(data.get("direction"), Mapping) else {}
                    title = str(data.get("title") or direction.get("suggested_title") or "").strip()[:100]
                    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
                    spec = data.get("spec") if isinstance(data.get("spec"), Mapping) else {}
                    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
                    focus_part = str(data.get("focus_part") or "all").strip()
                    if focus_part not in {"all", "golden_finger", "worldview", "characters"}:
                        focus_part = "all"
                    current_foundation = data.get("current_foundation") if isinstance(data.get("current_foundation"), Mapping) else None
                    preset = _get_conception_preset(data.get("preset_id"))
                    custom_prompts = data.get("custom_prompts") if isinstance(data.get("custom_prompts"), Mapping) else {}
                    force_offline = bool(data.get("force_offline", False))
                    force_ai = bool(data.get("force_ai", False))
                    sys_prompt, user_prompt = _build_conception_foundation_messages(
                        title=title, seed_idea=seed_idea, spec=spec, direction=direction,
                        preset=preset, custom_prompts=custom_prompts,
                        refinement_note=refinement_note, focus_part=focus_part,
                        current_foundation=current_foundation,
                    )
                    settings_payload = moyu_model_connections._payload(conn, pid)
                    has_saved_cfg = bool(settings_payload.get("connections") or settings_payload.get("base_url"))
                    role_routing = _read_role_routing(conn, pid, settings_payload)
                    editor_cfg = _resolve_role_runtime_config(
                        conn, pid, settings_payload,
                        role_routing.get("editor_connection_id", ""),
                        "brainstorm", moyu_model_connections,
                    )
                    use_ai = (not force_offline) and bool(editor_cfg) and (
                        force_ai or not _is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
                    )
                    conn.commit()
                    if not use_ai:
                        found = _normalize_foundation(
                            None, title=title, seed_idea=seed_idea, spec=spec, direction=direction,
                            focus_part=focus_part, current_foundation=current_foundation,
                        )
                        return self.send_json(200, {
                            "ok": True, "source": "offline", "model_used": "", "focus_part": focus_part,
                            "foundation": found,
                        })
                    assert editor_cfg is not None
                    parsed_obj, _raw_text = _call_conception_llm(
                        moyu_provider, editor_cfg, sys_prompt, user_prompt,
                        preferred_max_tokens=8192, temperature=0.68, idle_timeout=120, total_timeout=240,
                    )
                    if parsed_obj is None:
                        raise ValueError("模型未返回有效的核心地基 JSON，请点重试")
                    found = _normalize_foundation(
                        parsed_obj, title=title, seed_idea=seed_idea, spec=spec, direction=direction,
                        focus_part=focus_part, current_foundation=current_foundation,
                    )
                    return self.send_json(200, {
                        "ok": True, "source": "ai", "model_used": str(editor_cfg.get("model") or ""),
                        "focus_part": focus_part, "foundation": found,
                    })

                if parsed.path == "/api/studio/conception/outline":
                    if not isinstance(data, dict):
                        raise ValueError("请求参数必须为 JSON 对象")
                    foundation = data.get("foundation") if isinstance(data.get("foundation"), Mapping) else {}
                    title = str(data.get("title") or foundation.get("title") or "").strip()[:100] or "未命名长篇"
                    seed_idea = str(data.get("seed_idea") or (data.get("spec") or {}).get("hint") or "").strip()[:3000]
                    spec = data.get("spec") if isinstance(data.get("spec"), Mapping) else {}
                    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
                    volume_offset = max(0, min(50, int(data.get("volume_offset") or 0)))
                    preset = _get_conception_preset(data.get("preset_id"))
                    custom_prompts = data.get("custom_prompts") if isinstance(data.get("custom_prompts"), Mapping) else {}
                    force_offline = bool(data.get("force_offline", False))
                    force_ai = bool(data.get("force_ai", False))
                    sys_prompt, user_prompt = _build_conception_outline_messages(
                        title=title, seed_idea=seed_idea, spec=spec, foundation=foundation,
                        preset=preset, custom_prompts=custom_prompts,
                        refinement_note=refinement_note, volume_offset=volume_offset,
                    )
                    settings_payload = moyu_model_connections._payload(conn, pid)
                    has_saved_cfg = bool(settings_payload.get("connections") or settings_payload.get("base_url"))
                    role_routing = _read_role_routing(conn, pid, settings_payload)
                    editor_cfg = _resolve_role_runtime_config(
                        conn, pid, settings_payload,
                        role_routing.get("editor_connection_id", ""),
                        "outline", moyu_model_connections,
                    )
                    use_ai = (not force_offline) and bool(editor_cfg) and (
                        force_ai or not _is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
                    )
                    conn.commit()
                    if not use_ai:
                        outline = _normalize_outline(
                            None, title=title, spec=spec, foundation=foundation, volume_offset=volume_offset,
                        )
                        return self.send_json(200, {
                            "ok": True, "source": "offline", "model_used": "", "outline": outline,
                        })
                    assert editor_cfg is not None
                    parsed_obj, _raw_text = _call_conception_llm(
                        moyu_provider, editor_cfg, sys_prompt, user_prompt,
                        preferred_max_tokens=8192, temperature=0.64, idle_timeout=120, total_timeout=240,
                    )
                    if parsed_obj is None:
                        raise ValueError("模型未返回有效的总纲与首卷 JSON，请点重试")
                    outline = _normalize_outline(
                        parsed_obj, title=title, spec=spec, foundation=foundation, volume_offset=volume_offset,
                    )
                    return self.send_json(200, {
                        "ok": True, "source": "ai", "model_used": str(editor_cfg.get("model") or ""),
                        "outline": outline,
                    })

                if parsed.path == "/api/studio/conception/chapters":
                    if not isinstance(data, dict):
                        raise ValueError("请求参数必须为 JSON 对象")
                    mode = str(data.get("mode") or "opening").strip()
                    if mode not in {"opening", "rolling"}:
                        mode = "opening"
                    count = max(1, min(8, int(data.get("count") or 3)))
                    refinement_note = str(data.get("refinement_note") or "").strip()[:1500]
                    spec = dict(data.get("spec")) if isinstance(data.get("spec"), Mapping) else {}
                    seed_idea_req = str(data.get("seed_idea") or "").strip()[:3000]
                    if seed_idea_req and not spec.get("hint"):
                        spec["hint"] = seed_idea_req
                    preset = _get_conception_preset(data.get("preset_id"))
                    custom_prompts = data.get("custom_prompts") if isinstance(data.get("custom_prompts"), Mapping) else {}
                    force_offline = bool(data.get("force_offline", False))
                    force_ai = bool(data.get("force_ai", False))

                    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
                    hero_name = "主角"
                    antag_name = "对手"
                    gf_name = "核心能力"
                    volume_title = "第 1 卷"
                    target_volume_id = str(data.get("volume_id") or "").strip()
                    start_ordinal = max(1, int(data.get("start_ordinal") or 1))
                    recent_hook = ""

                    if mode == "rolling":
                        # 滚动续出章纲：从当前项目 SQLite 实时读取平台档案、蓝图、设定卡、未回收伏笔与最近 3 章正文尾段
                        _ensure_project_profile_schema(conn)
                        proj_row = conn.execute(
                            "SELECT p.name AS title, COALESCE(m.genre, '') AS genre, COALESCE(m.summary, '') AS summary "
                            "FROM project p LEFT JOIN app_project_meta m ON m.project_id = p.id WHERE p.id = ?",
                            (pid,),
                        ).fetchone()
                        title = str(data.get("title") or (proj_row["title"] if proj_row else "") or "未命名长篇").strip()[:100]
                        prof_row = conn.execute(
                            "SELECT channel, pov, protagonist, tags_json, platform, preset_id "
                            "FROM app_studio_project_profile WHERE project_id = ?",
                            (pid,),
                        ).fetchone()
                        spec = dict(spec)
                        if proj_row and proj_row["genre"] and not spec.get("genre"):
                            spec["genre"] = str(proj_row["genre"]).strip()
                        if prof_row:
                            if prof_row["pov"]:
                                pov_label = str(prof_row["pov"]).strip()
                                spec.setdefault("povLabel", pov_label)
                            if prof_row["protagonist"]:
                                hero_name = str(prof_row["protagonist"]).strip()
                            if prof_row["channel"] and not spec.get("channelLabel"):
                                spec["channelLabel"] = str(prof_row["channel"]).strip()
                            if prof_row["platform"] and not spec.get("platform"):
                                spec["platform"] = str(prof_row["platform"]).strip()
                            if prof_row["tags_json"] and not spec.get("tropes"):
                                spec["tropes"] = _decode_tags_json(prof_row["tags_json"])
                            if not data.get("preset_id") and prof_row["preset_id"]:
                                preset = _get_conception_preset(str(prof_row["preset_id"]))
                        bp_row = conn.execute(
                            "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
                            (pid, bid),
                        ).fetchone()
                        bp_obj: dict[str, Any] = {}
                        if bp_row and bp_row["payload_json"]:
                            try:
                                bp_obj = json.loads(bp_row["payload_json"])
                            except (TypeError, json.JSONDecodeError):
                                bp_obj = {}
                        vols = bp_obj.get("volumes") if isinstance(bp_obj.get("volumes"), list) else []
                        planned_total = sum(len(v.get("chapters") or []) for v in vols if isinstance(v, Mapping))
                        target_vol = next(
                            (v for v in vols if isinstance(v, Mapping) and str(v.get("id") or "") == target_volume_id),
                            vols[-1] if vols and isinstance(vols[-1], Mapping) else None,
                        )
                        if isinstance(target_vol, Mapping):
                            target_volume_id = str(target_vol.get("id") or "")
                            volume_title = str(target_vol.get("title") or "第 1 卷")
                        ch_rows = conn.execute(
                            "SELECT dn.id, dn.title, dn.ordinal, COALESCE(m.chapter_goal, '') AS chapter_goal, "
                            "COALESCE(m.hook, '') AS hook, COALESCE(m.next_brief, '') AS next_brief, "
                            "COALESCE(m.recap, '') AS recap "
                            "FROM document_node dn "
                            "LEFT JOIN app_chapter_meta m ON m.chapter_id = dn.id "
                            "WHERE dn.project_id = ? AND dn.branch_id = ? AND dn.kind = 'chapter' "
                            "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = dn.id) "
                            "ORDER BY dn.ordinal ASC, dn.rowid ASC",
                            (pid, bid),
                        ).fetchall()
                        start_ordinal = max(len(ch_rows), planned_total) + 1
                        recent_lines: list[str] = []
                        for r in ch_rows[-3:]:
                            rev = conn.execute(
                                "SELECT canonical_text FROM document_revision "
                                "WHERE document_node_id = ? AND branch_id = ? ORDER BY rowid DESC LIMIT 1",
                                (r["id"], bid),
                            ).fetchone()
                            body_s = _decode_rev_blob(rev["canonical_text"]) if rev is not None else ""
                            tail = body_s.strip()[-500:]
                            recent_lines.append(
                                f"- 《{r['title']}》 目标：{str(r['chapter_goal'] or '')[:120]}｜"
                                f"钩子：{str(r['hook'] or r['next_brief'] or '')[:120]}"
                                + (f"\n  正文尾段：…{tail}" if tail else "（尚未落笔）")
                            )
                            if r["hook"] or r["next_brief"] or tail:
                                recent_hook = str(r["hook"] or r["next_brief"] or tail[-90:]).strip()
                        rec_rows = conn.execute(
                            "SELECT e.kind, e.canonical_name, COALESCE(m.description, '') AS description "
                            "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
                            "WHERE e.project_id = ? AND e.status != 'archived' LIMIT 16",
                            (pid,),
                        ).fetchall()
                        for rr in rec_rows:
                            if rr["kind"] == "人物" and hero_name == "主角":
                                hero_name = str(rr["canonical_name"] or "主角")
                            elif rr["kind"] == "人物" and antag_name == "对手" and str(rr["canonical_name"]) != hero_name:
                                antag_name = str(rr["canonical_name"])
                            elif rr["kind"] in {"规则", "物品"} and gf_name == "核心能力":
                                gf_name = str(rr["canonical_name"])
                        plot_rows = conn.execute(
                            "SELECT stage, text FROM app_plot_item "
                            "WHERE project_id = ? AND branch_id = ? AND archived = 0 AND stage IN ('setup', 'develop') "
                            "ORDER BY rowid DESC LIMIT 8",
                            (pid, bid),
                        ).fetchall()
                        roll_bible = _build_story_bible_snapshot(
                            conn, service, pid, bid, allow_future=True
                        )
                        roll_ledger_txt = _format_story_bible_text(roll_bible, max_chars=2400)
                        ctx_parts = [
                            f"【全书题材与梗概】{spec.get('genre') or ''}｜{str(bp_obj.get('premise') or (proj_row['summary'] if proj_row else '') or '')[:500]}",
                            f"【创作契约与基调】{str(bp_obj.get('contract') or bp_obj.get('tone') or '')[:450]}",
                            f"【当前卷大纲】{volume_title}：{str((target_vol or {}).get('summary') or '')[:600]}",
                            "【已确认设定】\n" + "\n".join(
                                f"- [{rr['kind']}] {rr['canonical_name']}：{str(rr['description'] or '')[:120]}"
                                for rr in rec_rows[:10]
                            ),
                            (f"【全书世界活账本（状态/关系/时间线/未回收伏笔/前章脉络）】\n{roll_ledger_txt}" if roll_ledger_txt else "【未回收伏笔】\n" + ("\n".join(f"- {pr['text'][:120]}" for pr in plot_rows) or "（暂无）")),
                            "【最近章节进展与最新正文尾段】\n" + ("\n".join(recent_lines) or "（刚开书，暂无已写章节）"),
                        ]
                        context_summary = "\n\n".join(ctx_parts)
                    else:
                        foundation = data.get("foundation") if isinstance(data.get("foundation"), Mapping) else {}
                        outline = data.get("outline") if isinstance(data.get("outline"), Mapping) else {}
                        title = str(data.get("title") or foundation.get("title") or "未命名长篇").strip()[:100]
                        chars = foundation.get("characters") if isinstance(foundation.get("characters"), list) else []
                        if chars and isinstance(chars[0], Mapping) and chars[0].get("name"):
                            hero_name = str(chars[0]["name"]).strip()
                        if len(chars) > 1 and isinstance(chars[1], Mapping) and chars[1].get("name"):
                            antag_name = str(chars[1]["name"]).strip()
                        gf = foundation.get("golden_finger") if isinstance(foundation.get("golden_finger"), Mapping) else {}
                        if gf.get("name"):
                            gf_name = str(gf["name"]).strip()
                        vol = outline.get("volume") if isinstance(outline.get("volume"), Mapping) else {}
                        volume_title = str(vol.get("title") or "第 1 卷").strip()
                        context_summary = (
                            f"【锁定核心地基】\n{json.dumps(foundation, ensure_ascii=False)[:2200]}\n\n"
                            f"【锁定总纲与首卷节奏】\n{json.dumps(outline, ensure_ascii=False)[:2200]}"
                        )

                    resolved_plat = _resolve_platform_id(spec, str(spec.get("hint") or ""), str(preset.get("id") or ""))
                    fallback_chs = _build_offline_chapters(
                        start_ordinal=start_ordinal, count=count, pov_label=pov_label,
                        hero_name=hero_name, antag_name=antag_name, gf_name=gf_name,
                        volume_title=volume_title, recent_hook=recent_hook,
                        platform_id=resolved_plat,
                    )
                    sys_prompt, user_prompt = _build_conception_chapters_messages(
                        mode=mode, title=title, spec=spec, count=count, start_ordinal=start_ordinal,
                        volume_title=volume_title, context_summary=context_summary,
                        preset=preset, custom_prompts=custom_prompts, refinement_note=refinement_note,
                    )
                    settings_payload = moyu_model_connections._payload(conn, pid)
                    has_saved_cfg = bool(settings_payload.get("connections") or settings_payload.get("base_url"))
                    role_routing = _read_role_routing(conn, pid, settings_payload)
                    editor_cfg = _resolve_role_runtime_config(
                        conn, pid, settings_payload,
                        role_routing.get("editor_connection_id", ""),
                        "outline", moyu_model_connections,
                    )
                    use_ai = (not force_offline) and bool(editor_cfg) and (
                        force_ai or not _is_synthetic_test_config(editor_cfg, has_saved_settings=has_saved_cfg)
                    )
                    conn.commit()
                    if not use_ai:
                        return self.send_json(200, {
                            "ok": True, "source": "offline", "model_used": "", "mode": mode,
                            "volume_id": target_volume_id, "volume_title": volume_title,
                            "start_ordinal": start_ordinal, "chapters": fallback_chs,
                        })
                    assert editor_cfg is not None
                    parsed_obj, raw_text = _call_conception_llm(
                        moyu_provider, editor_cfg, sys_prompt, user_prompt,
                        preferred_max_tokens=12288, temperature=0.66, idle_timeout=150, total_timeout=280,
                    )
                    if parsed_obj is None:
                        salvaged = _salvage_json_objects_from_array(raw_text, "chapters")
                        if salvaged:
                            parsed_obj = {"chapters": salvaged}
                    if parsed_obj is None:
                        raise ValueError("模型未返回有效的章纲 JSON，请点重试或减少本次生成章数")
                    chapters_out = _normalize_conception_chapters(
                        parsed_obj, fallback=fallback_chs, pov_label=pov_label, start_ordinal=start_ordinal,
                    )
                    return self.send_json(200, {
                        "ok": True, "source": "ai", "model_used": str(editor_cfg.get("model") or ""),
                        "mode": mode, "volume_id": target_volume_id, "volume_title": volume_title,
                        "start_ordinal": start_ordinal, "chapters": chapters_out,
                    })

                if parsed.path == "/api/studio/prompt-workshop/apply-suite":
                    suite_id = str(data.get("suite_id") or "").strip()
                    only_action = data.get("only_action")
                    if only_action is not None and not isinstance(only_action, str):
                        raise ValueError("动作标识必须为文字")
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        applied = moyu_prompt_templates.apply_prompt_suite(
                            conn, suite_id, only_action=only_action
                        )
                        conn.commit()
                    except Exception:
                        conn.rollback()
                        moyu_prompt_templates._refresh(conn)
                        raise
                    moyu_prompt_templates._refresh(conn)
                    return self.send_json(200, applied)

                if parsed.path == "/api/studio/prompt-workshop/restore-all":
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        restored = moyu_prompt_templates.restore_all_builtin_prompts(conn)
                        conn.commit()
                    except Exception:
                        conn.rollback()
                        moyu_prompt_templates._refresh(conn)
                        raise
                    moyu_prompt_templates._refresh(conn)
                    return self.send_json(200, restored)

                if parsed.path == "/api/studio/prompt-workshop/import":
                    items = data.get("templates")
                    replace_existing = bool(data.get("replace_existing", False))
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        imported = moyu_prompt_templates.import_prompt_pack(
                            conn, items, replace_existing=replace_existing
                        )
                        conn.commit()
                    except Exception:
                        conn.rollback()
                        moyu_prompt_templates._refresh(conn)
                        raise
                    moyu_prompt_templates._refresh(conn)
                    return self.send_json(200, imported)

                if parsed.path == "/api/studio/chapters/reorder":
                    chapter_ids = data.get("chapter_ids")
                    if not isinstance(chapter_ids, list) or not chapter_ids:
                        raise ValueError("请提供有效的章节顺序清单")
                    if len(set(chapter_ids)) != len(chapter_ids):
                        raise ValueError("章节顺序包含重复编号")
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    existing = [item["id"] for item in service.chapter_rows(conn)]
                    if set(chapter_ids) != set(existing):
                        raise ValueError("章节清单与当前作品现有章节不一致，请刷新后重试")
                    for ordinal, cid in enumerate(chapter_ids, start=1):
                        conn.execute(
                            "UPDATE document_node SET ordinal = ? WHERE id = ? AND project_id = ? AND branch_id = ?",
                            (ordinal, cid, pid, bid),
                        )
                    head = conn.execute("SELECT head_revision FROM branch WHERE id = ?", (bid,)).fetchone()[0]
                    # append_event 内部已递增 app_state_version.version，不再手工重复 +1 避免引发前端保存 409
                    service.append_event(conn, pid, "chapters.reordered", {"chapter_ids": chapter_ids}, head)
                    ver_row = conn.execute("SELECT version FROM app_state_version WHERE project_id = ?", (pid,)).fetchone()
                    latest_ver = int(ver_row["version"]) if ver_row is not None else 0
                    return self.send_json(200, {"chapters": service.chapter_rows(conn), "version": latest_ver})

                if parsed.path in {"/api/studio/export/docx", "/api/studio/export/txt-zip"}:
                    state = service.state_from_db(conn)
                    project = state.get("project") or {}
                    title = str(project.get("title") or "未命名作品")
                    summary = str(project.get("summary") or "")
                    selected = _select_chapters(service, conn, data.get("chapter_ids"))
                    safe_title = _safe_filename(title)
                    if parsed.path.endswith("/docx"):
                        raw = build_docx_bytes(title, summary, selected)
                        return self.send_json(200, {
                            "filename": f"{safe_title}.docx",
                            "mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                            "data_base64": base64.b64encode(raw).decode("ascii"),
                            "chapter_count": len(selected),
                        })
                    raw = build_chapter_txt_zip_bytes(title, selected)
                    return self.send_json(200, {
                        "filename": f"{safe_title}_分章纯享TXT.zip",
                        "mime_type": "application/zip",
                        "data_base64": base64.b64encode(raw).decode("ascii"),
                        "chapter_count": len(selected),
                    })

                if parsed.path == "/api/studio/replace-across-book":
                    find_text = data.get("find")
                    replace_text = data.get("replace", "")
                    preview_only = bool(data.get("preview_only", True))
                    include_titles = bool(data.get("include_titles", False))
                    if not isinstance(find_text, str) or not find_text or len(find_text) > 500:
                        raise ValueError("查找关键词不能为空且不超过 500 字")
                    if not isinstance(replace_text, str) or len(replace_text) > 500:
                        raise ValueError("替换文字格式无效或超过 500 字")
                    selected = _select_chapters(service, conn, data.get("chapter_ids"))
                    matches = []
                    total_replacements = 0
                    for ch in selected:
                        body = str(ch.get("body") or "")
                        title_str = str(ch.get("title") or "")
                        body_count = body.count(find_text)
                        title_count = title_str.count(find_text) if include_titles else 0
                        count = body_count + title_count
                        if count <= 0:
                            continue
                        total_replacements += count
                        matches.append({
                            "chapter_id": ch["id"],
                            "title": title_str,
                            "count": count,
                            "snippets": _build_snippets(body, find_text, limit=3),
                        })
                    if preview_only or not matches:
                        return self.send_json(200, {
                            "preview_only": True,
                            "matches": matches,
                            "updated_chapters": 0,
                            "total_replacements": total_replacements,
                        })
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    # 在写锁内重读最新章节正文，杜绝并发保存被旧快照静默覆写
                    fresh_selected = _select_chapters(service, conn, data.get("chapter_ids"))
                    updated_chapters = 0
                    actual_matches = []
                    actual_total = 0
                    for ch in fresh_selected:
                        cur_body = str(ch.get("body") or "")
                        cur_title = str(ch.get("title") or "")
                        c_cnt = cur_body.count(find_text) + (cur_title.count(find_text) if include_titles else 0)
                        if c_cnt <= 0:
                            continue
                        actual_total += c_cnt
                        actual_matches.append({
                            "chapter_id": ch["id"],
                            "title": cur_title,
                            "count": c_cnt,
                            "snippets": _build_snippets(cur_body, find_text, limit=3),
                        })
                        next_body = cur_body.replace(find_text, replace_text)
                        next_title = cur_title.replace(find_text, replace_text) if include_titles else cur_title
                        if service.update_chapter(conn, ch["id"], {"title": next_title, "body": next_body}):
                            updated_chapters += 1
                    return self.send_json(200, {
                        "preview_only": False,
                        "matches": actual_matches,
                        "updated_chapters": updated_chapters,
                        "total_replacements": actual_total,
                        "state": service.state_from_db(conn),
                    })

                if parsed.path == "/api/studio/role-routing":
                    if not isinstance(data, dict):
                        raise ValueError("角色模型配置必须为 JSON 对象")
                    role_fields = (
                        "writer_connection_id",
                        "editor_connection_id",
                        "junior_editor_connection_id",
                        "chief_editor_connection_id",
                        "executive_editor_connection_id",
                    )
                    payload = moyu_model_connections._payload(conn, pid)
                    pub = moyu_settings.public_settings(conn, pid)
                    verified_ids = {
                        c.get("id") for c in (pub.get("connections") or [])
                        if isinstance(c, dict) and c.get("verified") is True and c.get("id")
                    }
                    current_routing = _read_role_routing(conn, pid, payload)
                    next_vals = dict(current_routing)
                    for field in role_fields:
                        if field in data:
                            val = str(data.get(field) or "").strip()
                            if val and val not in verified_ids:
                                raise ValueError("所选角色模型连接未通过测试或不存在，请先测试并保存该模型")
                            next_vals[field] = val
                    if "ai_audit_enabled" in data:
                        next_vals["ai_audit_enabled"] = bool(data.get("ai_audit_enabled"))
                    if "harshness" in data:
                        h = str(data.get("harshness") or "savage").strip()
                        if h not in {"savage", "strict"}:
                            raise ValueError("审稿严格度仅支持 savage 或 strict")
                        next_vals["harshness"] = h
                    if "auto_revise_rounds" in data:
                        raw_ar = data.get("auto_revise_rounds")
                        if isinstance(raw_ar, bool) or not isinstance(raw_ar, int) or not (0 <= raw_ar <= 2):
                            raise ValueError("自动返修轮数仅支持 0、1 或 2")
                        next_vals["auto_revise_rounds"] = raw_ar
                    if "pass_score" in data:
                        raw_ps = data.get("pass_score")
                        if isinstance(raw_ps, bool) or not isinstance(raw_ps, int) or not (60 <= raw_ps <= 95):
                            raise ValueError("总编签发及格线需在 60–95 分之间")
                        next_vals["pass_score"] = raw_ps
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    _ensure_role_routing_schema(conn)
                    _ensure_editorial_policy_schema(conn)
                    now_ts = service.now()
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
                            pid,
                            next_vals["writer_connection_id"],
                            next_vals["editor_connection_id"],
                            next_vals["junior_editor_connection_id"],
                            next_vals["chief_editor_connection_id"],
                            1 if next_vals["ai_audit_enabled"] else 0,
                            next_vals["harshness"],
                            now_ts,
                        ),
                    )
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
                            pid,
                            next_vals.get("executive_editor_connection_id", ""),
                            int(next_vals.get("auto_revise_rounds", 1)),
                            int(next_vals.get("pass_score", 80)),
                            now_ts,
                        ),
                    )
                    # 若当前项目已有模型连接库，同步映射至原生 task_connections（不发任何外部模型调用）
                    saved_settings = moyu_settings._saved(conn, pid)
                    if isinstance(saved_settings, dict) and (saved_settings.get("connection_workflow") or saved_settings.get("connections")):
                        tc = dict(saved_settings.get("task_connections") or {})
                        mapping_pairs = [
                            (next_vals["writer_connection_id"], ("continue", "polish")),
                            (next_vals["editor_connection_id"], ("scene", "outline", "brainstorm")),
                            (next_vals["chief_editor_connection_id"], ("semantic_review", "check")),
                        ]
                        for conn_id, tkeys in mapping_pairs:
                            for tk in tkeys:
                                if conn_id:
                                    tc[tk] = conn_id
                                elif tk in tc and (
                                    (tk in {"continue", "polish"} and "writer_connection_id" in data)
                                    or (tk in {"scene", "outline", "brainstorm"} and "editor_connection_id" in data)
                                    or (tk in {"semantic_review", "check"} and "chief_editor_connection_id" in data)
                                ):
                                    tc.pop(tk, None)
                        updated_settings = {**saved_settings, "task_connections": tc}
                        moyu_settings._write_settings(conn, pid, updated_settings)
                    next_vals["updated_at"] = now_ts
                    pub_after = moyu_settings.public_settings(conn, pid)
                    return self.send_json(200, {
                        "ok": True,
                        "role_routing": next_vals,
                        "task_connections": pub_after.get("task_connections") or {},
                        "settings": pub_after,
                    })

                if parsed.path == "/api/studio/editorial-audit":
                    text = data.get("text")
                    task_name = str(data.get("task") or "continue")
                    chapter_id = data.get("chapter_id")
                    banned_cliches = data.get("banned_cliches")
                    previous_score = data.get("previous_score")
                    source_chars = data.get("source_chars")
                    selection_mode = bool(data.get("selection_mode", False))
                    use_ai_models = bool(data.get("use_ai_models", True))
                    force_ai_audit = bool(data.get("force_ai_audit", False))
                    if not isinstance(text, str) or not text.strip():
                        raise ValueError("待审核内容不能为空")
                    if banned_cliches is not None and (
                        not isinstance(banned_cliches, list)
                        or not all(isinstance(item, str) for item in banned_cliches)
                    ):
                        raise ValueError("黑名单格式无效")
                    if previous_score is not None and (
                        isinstance(previous_score, bool) or not isinstance(previous_score, int)
                    ):
                        previous_score = None
                    if source_chars is not None and (
                        isinstance(source_chars, bool) or not isinstance(source_chars, int) or source_chars <= 0
                    ):
                        source_chars = None
                    _ensure_project_profile_schema(conn)
                    prof_row = conn.execute(
                        "SELECT channel, pov, target_chapters, protagonist, tags_json, cover_theme, platform, preset_id "
                        "FROM app_studio_project_profile WHERE project_id = ?",
                        (pid,),
                    ).fetchone()
                    meta_row = conn.execute(
                        "SELECT summary, genre FROM app_project_meta WHERE project_id = ?",
                        (pid,),
                    ).fetchone()
                    profile_dict: dict[str, Any] = {
                        "channel": prof_row["channel"] if prof_row else "",
                        "pov": prof_row["pov"] if prof_row else "",
                        "protagonist": prof_row["protagonist"] if prof_row else "",
                        "tags": _decode_tags_json(prof_row["tags_json"]) if prof_row else [],
                        "platform": prof_row["platform"] if prof_row else "",
                        "preset_id": prof_row["preset_id"] if prof_row else "",
                        "genre": meta_row["genre"] if meta_row else "",
                        "summary": meta_row["summary"] if meta_row else "",
                    }
                    chapter_dict, prev_chapter_dict, ch_ord, total_chs = (
                        _single_chapter_bundle(conn, service, pid, bid, chapter_id.strip())
                        if isinstance(chapter_id, str) and chapter_id.strip()
                        else (None, None, 0, 0)
                    )
                    voice_prof = _read_voice_profile(conn, pid)
                    merged_banned: list[str] = list(banned_cliches or [])
                    for vw in voice_prof.get("banned_words") or []:
                        if vw not in merged_banned:
                            merged_banned.append(vw)
                    rec_rows = conn.execute(
                        "SELECT e.kind, e.canonical_name, e.aliases_json, COALESCE(m.description, '') AS description "
                        "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
                        "WHERE e.project_id = ? AND e.status != 'archived' LIMIT 80",
                        (pid,),
                    ).fetchall()
                    records_list: list[dict[str, Any]] = []
                    for rrow in rec_rows:
                        records_list.append({
                            "kind": rrow["kind"],
                            "name": rrow["canonical_name"],
                            "aliases": _decode_tags_json(rrow["aliases_json"]),
                            "description": str(rrow["description"] or "")[:240],
                        })
                    bp_row = conn.execute(
                        "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
                        (pid, bid),
                    ).fetchone()
                    blueprint_summary = ""
                    if bp_row and bp_row["payload_json"]:
                        try:
                            bp_obj = json.loads(bp_row["payload_json"])
                            bp_parts = [
                                str(bp_obj.get("premise") or "").strip()[:180],
                                str(bp_obj.get("contract") or "").strip()[:160],
                            ]
                            blueprint_summary = "｜".join(p for p in bp_parts if p)
                        except (TypeError, json.JSONDecodeError):
                            blueprint_summary = ""

                    cx_pre = _sandbox_consistency_precheck(
                        conn, service, moyu_consistency, moyu_extract,
                        project_id=pid, branch_id=bid,
                        chapter_dict=chapter_dict, candidate_text=text,
                        task_name=task_name, selection_mode=selection_mode,
                    )
                    prev_chapter_ctx = ""
                    if prev_chapter_dict is not None:
                        prev_tail = str(prev_chapter_dict.get("body") or "").strip()[-600:]
                        prev_parts = [f"上一章《{prev_chapter_dict.get('title') or ''}》"]
                        if prev_chapter_dict.get("recap"):
                            prev_parts.append(f"回顾：{str(prev_chapter_dict['recap'])[:160]}")
                        if prev_chapter_dict.get("next_brief"):
                            prev_parts.append(f"交接：{str(prev_chapter_dict['next_brief'])[:160]}")
                        if prev_tail:
                            prev_parts.append(f"末尾原文：…{prev_tail}")
                        prev_chapter_ctx = "\n".join(prev_parts)
                    current_prefix_txt = ""
                    if task_name == "continue" and chapter_dict is not None and not selection_mode:
                        ch_body_existing = str(chapter_dict.get("body") or "").strip()
                        if ch_body_existing and service.hash_text(text) != chapter_dict.get("body_hash"):
                            current_prefix_txt = ch_body_existing[-600:]
                    ch_pos_tag = ""
                    if ch_ord > 0:
                        if ch_ord <= 3:
                            ch_pos_tag = f"🔥 黄金三章第 {ch_ord} 章（生死留存严审：首 300 字必须爆发具体矛盾、核心设定与硬代价清晰自洽、章末必须留强悬念断章钩子）"
                        elif ch_ord % 10 == 0:
                            ch_pos_tag = f"阶段小高潮卡点章（第 {ch_ord}/{total_chs} 章：需兑现前期铺垫与爽点并开启下阶段危机）"
                        else:
                            ch_pos_tag = f"常规连载第 {ch_ord}/{total_chs} 章（紧承上章悬念推进主线，严禁注水拖沓）"
                    active_states_txt = "\n".join(
                        f"- {s.get('entity_name') or s.get('name') or '角色'}｜{s.get('attribute') or ''}：{s.get('value') if s.get('value') is not None else ''}"
                        for s in (cx_pre.get("active_states") or [])[:14]
                    )
                    open_plots_txt = "\n".join(
                        f"- [{'埋设' if p.get('stage') == 'setup' else '推进中'}] {p.get('text') or ''}"
                        for p in (cx_pre.get("open_plots") or [])[:12]
                    )
                    world_relations_txt = "\n".join(
                        f"- {r}" for r in (cx_pre.get("relationships") or [])[:12]
                    )
                    timeline_txt = "\n".join(
                        f"- {t}" for t in (cx_pre.get("timeline") or [])[:8]
                    )
                    cx_findings_txt = "\n".join(
                        f"- [{str(f.get('severity') or '').upper()}·{f.get('category_label') or '一致性'}] {f.get('title') or ''}：{str(f.get('detail') or '')[:110]}"
                        for f in (cx_pre.get("findings") or [])[:6]
                    )
                    voice_guide_txt = ""
                    if voice_prof.get("sample_text") or voice_prof.get("banned_words"):
                        vp_parts = []
                        if voice_prof.get("banned_words"):
                            vp_parts.append("作者禁用词：" + "、".join(voice_prof["banned_words"][:20]))
                        if voice_prof.get("sample_text"):
                            vp_parts.append("作者文风样本节选：" + " ".join(voice_prof["sample_text"].split())[:260])
                        voice_guide_txt = "\n".join(vp_parts)

                    settings_payload = moyu_model_connections._payload(conn, pid)
                    has_saved_cfg = bool(settings_payload.get("connections") or settings_payload.get("model"))
                    role_routing = _read_role_routing(conn, pid, settings_payload)
                    pass_line = int(role_routing.get("pass_score", 80))
                    je_cfg = None
                    ce_cfg = None
                    eic_cfg = None
                    if use_ai_models and (role_routing.get("ai_audit_enabled", True) or force_ai_audit):
                        je_cfg = _resolve_role_runtime_config(
                            conn, pid, settings_payload,
                            role_routing.get("junior_editor_connection_id", ""),
                            "check", moyu_model_connections,
                        )
                        ce_cfg = _resolve_role_runtime_config(
                            conn, pid, settings_payload,
                            role_routing.get("chief_editor_connection_id", ""),
                            "semantic_review", moyu_model_connections,
                        )
                        if role_routing.get("executive_editor_connection_id"):
                            eic_cfg = _resolve_role_runtime_config(
                                conn, pid, settings_payload,
                                role_routing.get("executive_editor_connection_id", ""),
                                "semantic_review", moyu_model_connections,
                            )
                        if not force_ai_audit:
                            if _is_synthetic_test_config(je_cfg, has_saved_settings=has_saved_cfg):
                                je_cfg = None
                            if _is_synthetic_test_config(ce_cfg, has_saved_settings=has_saved_cfg):
                                ce_cfg = None
                            if _is_synthetic_test_config(eic_cfg, has_saved_settings=has_saved_cfg):
                                eic_cfg = None
                    audit = evaluate_editorial_audit(
                        text,
                        task=task_name,
                        chapter=chapter_dict,
                        project_profile=profile_dict,
                        records=records_list,
                        banned_cliches=merged_banned,
                        previous_score=previous_score,
                        source_chars=source_chars,
                        selection_mode=selection_mode,
                        pass_line=pass_line,
                        consistency_findings=cx_pre.get("findings") or [],
                    )
                    audit["harshness"] = role_routing.get("harshness", "savage")
                    audit["ai_powered"] = False
                    audit["consistency_score"] = cx_pre.get("score", 100.0)
                    audit["chapter_position"] = ch_pos_tag
                    # 释放 SQLite 事务后再发外部模型审稿，防止持锁阻塞
                    conn.commit()
                    if je_cfg or ce_cfg or eic_cfg:
                        audit = _fuse_ai_editorial_audit(
                            audit,
                            text=text,
                            chapter=chapter_dict,
                            project_profile=profile_dict,
                            records=records_list,
                            je_cfg=je_cfg,
                            ce_cfg=ce_cfg,
                            eic_cfg=eic_cfg,
                            harshness=role_routing.get("harshness", "savage"),
                            moyu_provider=moyu_provider,
                            blueprint_summary=blueprint_summary,
                            source_chars=source_chars,
                            selection_mode=selection_mode,
                            pass_score=pass_line,
                            prev_chapter_context=prev_chapter_ctx,
                            current_prefix=current_prefix_txt,
                            chapter_position_tag=ch_pos_tag,
                            active_states_text=active_states_txt,
                            world_relations_text=world_relations_txt,
                            timeline_text=timeline_txt,
                            open_plots_text=open_plots_txt,
                            consistency_text=cx_findings_txt,
                            voice_guidance=voice_guide_txt,
                        )
                    # 安全打通：现稿全文通过总编签发且无未决人工语义审稿阻断时，加写锁重验最新非删章 hash 后回写（零竞态、零 409）
                    chapter_review_sync = None
                    if (
                        not selection_mode
                        and chapter_dict is not None
                        and chapter_dict.get("id")
                        and service.hash_text(text) == chapter_dict.get("body_hash")
                        and int((audit.get("metrics") or {}).get("net_chars") or 0) >= 60
                        and (audit.get("executive_editor") or {}).get("verdict") == "approve"
                        and not audit.get("recommend_rewrite")
                    ):
                        try:
                            cid_sync = str(chapter_dict["id"])
                            conn.commit()
                            conn.execute("BEGIN IMMEDIATE")
                            live_rev = conn.execute(
                                "SELECT dr.content_hash FROM document_node dn "
                                "JOIN document_revision dr ON dr.document_node_id = dn.id AND dr.branch_id = dn.branch_id "
                                "WHERE dn.id = ? AND dn.project_id = ? AND dn.branch_id = ? "
                                "AND NOT EXISTS (SELECT 1 FROM app_deleted_node d WHERE d.chapter_id = dn.id) "
                                "ORDER BY dr.rowid DESC LIMIT 1",
                                (cid_sync, pid, bid),
                            ).fetchone()
                            if live_rev is not None and str(live_rev["content_hash"] or "") == str(chapter_dict["body_hash"]):
                                sem_gate = moyu_analysis.review_publication_gate(conn, {"project_id": pid, "branch_id": bid}, cid_sync)
                                if not (sem_gate.get("issues") or []):
                                    checked_at = service.now()
                                    fp_now = service.review_fingerprint(conn, cid_sync)
                                    rev_payload = {
                                        "chapter_id": cid_sync,
                                        "status": "passed",
                                        "score": int(audit["total_score"]),
                                        "grade": str(audit.get("grade") or "A"),
                                        "blocking": [],
                                        "warnings": [],
                                        "checked_at": checked_at,
                                        "source_hash": chapter_dict["body_hash"],
                                        "fingerprint": fp_now,
                                        "review_kind": "studio_editorial_eic",
                                        "verdict_headline": str(audit.get("verdict_headline") or ""),
                                        "checks": {
                                            "characters": int((audit.get("metrics") or {}).get("net_chars") or 0),
                                            "semantic_review_issues": 0,
                                        },
                                    }
                                    cur_upd = conn.execute(
                                        "UPDATE app_chapter_meta SET review_status = ?, review_json = ?, reviewed_at = ?, updated_at = ? "
                                        "WHERE chapter_id = ?",
                                        ("passed", service.json_text(rev_payload), checked_at, checked_at, cid_sync),
                                    )
                                    if cur_upd.rowcount == 0:
                                        conn.execute(
                                            "INSERT OR IGNORE INTO app_chapter_meta(chapter_id, status, review_status, review_json, reviewed_at, updated_at) "
                                            "VALUES(?, '草稿', ?, ?, ?, ?)",
                                            (cid_sync, "passed", service.json_text(rev_payload), checked_at, checked_at),
                                        )
                                    conn.commit()
                                    chapter_review_sync = {
                                        "chapter_id": cid_sync,
                                        "review_status": "passed",
                                        "reviewed_at": checked_at,
                                        "review": rev_payload,
                                    }
                                else:
                                    conn.rollback()
                            else:
                                conn.rollback()
                        except Exception:
                            try:
                                conn.rollback()
                            except Exception:
                                pass
                            chapter_review_sync = None
                    resp_payload: dict[str, Any] = {"ok": True, "audit": audit}
                    if chapter_review_sync is not None:
                        resp_payload["chapter_review"] = chapter_review_sync
                    return self.send_json(200, resp_payload)

                if parsed.path == "/api/studio/editorial-rewrite":
                    if not isinstance(data, dict):
                        raise ValueError("返修请求必须为 JSON 对象")
                    task_name = str(data.get("task") or "continue").strip().lower()
                    if task_name not in {"continue", "polish"}:
                        raise ValueError("靶向返修仅支持正文续写（continue）或局部润色（polish）")
                    chapter_id = data.get("chapter_id")
                    if chapter_id:
                        chapter_id = service.checked_id(chapter_id, "chapter id")
                    chapter_obj, prev_ch_rw, _, _ = _single_chapter_bundle(conn, service, pid, bid, chapter_id)
                    if chapter_obj is None:
                        raise ValueError("请先创建章节后再执行返修" if not chapter_id else "目标章节不存在或已删除")
                    chapter_id = chapter_obj["id"]

                    rejected_text = str(data.get("rejected_text") or "").strip()
                    notes = str(data.get("notes") or "").strip()
                    author_note = str(data.get("author_note") or "").strip()
                    if not notes and not author_note:
                        raise ValueError("请至少提供一条编辑部审核意见或作者返修要求")
                    raw_keep = data.get("keep_strengths")
                    keep_list = [str(x).strip()[:140] for x in raw_keep[:4] if str(x).strip()] if isinstance(raw_keep, list) else []
                    prev_score = data.get("previous_score")
                    round_index = max(1, min(10, int(data.get("round_index") or 2)))

                    quota = service.ai_quota_snapshot(conn)
                    settings_payload = moyu_model_connections._payload(conn, pid)
                    role_routing = _read_role_routing(conn, pid, settings_payload)
                    writer_cfg = _resolve_role_runtime_config(
                        conn, pid, settings_payload,
                        role_routing.get("writer_connection_id", ""),
                        task_name, moyu_model_connections,
                    )
                    if not writer_cfg:
                        writer_cfg = service.ai_task_settings(service.ai_settings(conn), task_name)
                    if quota["enforced"] and quota["remaining_runs"] <= 0 and writer_cfg.get("base_url"):
                        return self.send_json(429, {"error": "daily AI quota exhausted", "quota": quota})

                    source = service.candidate_source(conn, task_name, chapter_obj, data.get("source"))
                    is_replace = bool(source and source.get("mode") == "replace")
                    sel_quote = str((source.get("range") or {}).get("quote") or "") if is_replace else ""
                    sel_chars = len(re.sub(r"\s+", "", sel_quote)) if sel_quote else 0
                    selection = (
                        {
                            "range": source["range"],
                            "revision_id": source["source_revision_id"],
                            "chapter_hash": source["source_body_hash"],
                        }
                        if source and task_name == "polish"
                        else None
                    )
                    # 不含硬字数正则触发词的纯净 instruction，防止原生 /apply 的字数合同误拦（完整总编军令见 frozen_request 消息顶部）
                    safe_preview = (
                        re.sub(
                            r"\d+\s*(?:[-–—~～至到]\s*\d+\s*)?[万千百十]?字(?:左右|上下|以内|以上)?",
                            "约定篇幅",
                            author_note[:240],
                        )
                        if author_note
                        else "逐条落实总编退稿返修军令，守住原有亮点与选区篇幅边界"
                    )
                    clean_instruction = f"按 AI 编辑部第 {round_index} 轮总编返修施工单重写：{safe_preview}"[:400]
                    material_controls = data.get("material_controls") if isinstance(data.get("material_controls"), dict) else None
                    retrieval_profile = service.normalize_context_profile(data.get("retrieval_profile"))
                    context, _ = service.ai_context(
                        conn, chapter_id, material_controls, retrieval_profile,
                        instruction=clean_instruction, task=task_name, selection=selection,
                    )
                    context["_source"] = source

                    # 读取项目档案、总纲与核心设定卡，确保 AI 作者绝不编造虚假规则
                    _ensure_project_profile_schema(conn)
                    prof_row = conn.execute(
                        "SELECT channel, pov, protagonist, platform, preset_id FROM app_studio_project_profile WHERE project_id = ?",
                        (pid,),
                    ).fetchone()
                    pov_rule = str(chapter_obj.get("pov") or (prof_row["pov"] if prof_row else "") or "严格沿用原稿视角")
                    rw_plat = _platform_profile(_resolve_platform_id(
                        {"platform": prof_row["platform"] if prof_row else "", "channelLabel": prof_row["channel"] if prof_row else ""},
                        preset_id=str(prof_row["preset_id"] or "") if prof_row else "",
                    ))
                    rw_ord_map = {
                        str(r["id"]): int(r["ordinal"] or 0)
                        for r in conn.execute(
                            "SELECT id, ordinal FROM document_node WHERE project_id = ? AND branch_id = ? AND kind = 'chapter'",
                            (pid, bid),
                        ).fetchall()
                    }
                    rw_allowed_eids = _resolve_allowed_entity_ids(
                        conn,
                        pid,
                        bid,
                        current_chapter_id=chapter_id,
                        current_ordinal=rw_ord_map.get(str(chapter_id)),
                        allow_future=False,
                    )
                    rec_rows = conn.execute(
                        "SELECT e.id, e.kind, e.canonical_name, COALESCE(m.description, '') AS description "
                        "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
                        "WHERE e.project_id = ? AND e.status != 'archived' LIMIT 40",
                        (pid,),
                    ).fetchall()
                    canon_str = "\n".join(
                        f"- [{r['kind']}] {r['canonical_name']}：{' '.join(str(r['description'] or '').split())[:140]}"
                        for r in rec_rows
                        if r["canonical_name"] and (rw_allowed_eids is None or str(r["id"]) in rw_allowed_eids)
                    )[:3000] or "（沿用现有章节设定）"
                    bp_row = conn.execute(
                        "SELECT payload_json FROM app_blueprint WHERE project_id = ? AND branch_id = ?",
                        (pid, service.branch_id()),
                    ).fetchone()
                    bp_brief = ""
                    if bp_row and bp_row["payload_json"]:
                        try:
                            bp_obj = json.loads(bp_row["payload_json"])
                            bp_brief = f"全书总纲：{str(bp_obj.get('premise') or '')[:220]}\n叙事铁律：{str(bp_obj.get('contract') or '')[:220]}"
                        except (TypeError, json.JSONDecodeError):
                            bp_brief = ""

                    if is_replace and sel_chars > 0:
                        low_b = max(30, int(round(sel_chars * 0.78)))
                        high_b = max(sel_chars + 70, int(round(sel_chars * 1.45)))
                        scope_rule = (
                            f"【局部选区铁律】你现在只能精修用户划选的那一段原文（原选区约 {sel_chars} 字），"
                            f"输出篇幅请紧贴原选区（约 {low_b}–{high_b} 字），确保能无缝嵌回原句位置！严禁往后续写新场景或后续剧情！"
                        )
                    else:
                        scope_rule = (
                            "【正文章节铁律】承接本章已有正文尾部继续推进，紧扣本章目标与场景脉络，"
                            "开篇直入冲突、中段博弈推进、章末留硬悬念钩子。"
                        )

                    sys_prompt = (
                        "你是【墨屿 AI 编辑部】的主笔 AI 作者，正在执行【总编督办退稿返修】任务。\n"
                        "【最高优先级】下方《总编退稿返修军令》与作者钦定批注的优先级高于一切！你必须逐条彻底解决被点名批评的每一项问题（包括物理空间逻辑穿帮、私自编造设定、AI 塑料套话、人称串台、选区越界），绝不允许换几个近义词敷衍交差！\n"
                        f"【目标平台写作风格】本书目标发书平台为【{rw_plat['label']}】：{rw_plat['audit_focus']}\n"
                        f"【叙事视角铁律】{pov_rule}\n"
                        f"{scope_rule}\n"
                        "【设定忠实红线】严禁私自发明原设定库没有的系统新规、惩罚倒计时或新设定名词！\n"
                        "【纯净输出】禁止输出思考过程、审稿回复、修改说明、标题或代码围栏，只直接输出返修后的纯净小说正文。"
                    )

                    chapter_tail = str(chapter_obj.get("body") or "")[-1400:]
                    voice_rw = _read_voice_profile(conn, pid)
                    user_parts = [
                        f"【当前章节】《{chapter_obj.get('title') or ''}》",
                        f"【本章目标】{str(chapter_obj.get('chapter_goal') or '紧承上文自然推进')[:260]}",
                    ]
                    if bp_brief:
                        user_parts.append(bp_brief)
                    user_parts.append(f"【已确认世界观与人物设定】\n{canon_str}")
                    prev_ctx_lines: list[str] = []
                    for pch in (context.get("previous_chapters") or [])[-2:]:
                        if isinstance(pch, Mapping):
                            pt = str(pch.get("title") or "").strip()
                            pe = " ".join(str(pch.get("excerpt") or pch.get("body") or "").split())[-420:]
                            if pt or pe:
                                prev_ctx_lines.append(f"- 《{pt}》：{pe}")
                    if not prev_ctx_lines and prev_ch_rw is not None and prev_ch_rw.get("body"):
                        prev_ctx_lines.append(f"- 《{prev_ch_rw.get('title') or ''}》末尾：…{str(prev_ch_rw['body'])[-420:]}")
                    if prev_ctx_lines:
                        user_parts.append("【前文与近章衔接（返修严禁与前章事件/状态矛盾）】\n" + "\n".join(prev_ctx_lines))
                    mem_lines: list[str] = []
                    for cm in (context.get("confirmed_memory") or [])[:10]:
                        if isinstance(cm, Mapping):
                            mn = str(cm.get("name") or cm.get("entity_name") or "").strip()
                            mt = str(cm.get("note") or cm.get("text") or cm.get("summary") or "").strip()[:120]
                            if mn or mt:
                                mem_lines.append(f"- {mn}：{mt}" if mn else f"- {mt}")
                    if mem_lines:
                        user_parts.append("【已确认正典记忆与人物状态】\n" + "\n".join(mem_lines))
                    rw_bible_snap = _build_story_bible_snapshot(
                        conn, service, pid, bid,
                        current_chapter_id=chapter_id,
                        allow_future=False,
                    )
                    rw_bible_txt = _format_story_bible_text(rw_bible_snap, max_chars=1000 if is_replace else 2200)
                    if rw_bible_txt:
                        user_parts.append(f"【全书世界活账本（返修严禁违背人物状态/敌友关系/时间线/未回收伏笔）】\n{rw_bible_txt}")
                    if voice_rw.get("sample_text") or voice_rw.get("banned_words"):
                        vp_rw_parts: list[str] = []
                        if voice_rw.get("banned_words"):
                            vp_rw_parts.append("严禁出现以下作者黑名单禁用词：" + "、".join(voice_rw["banned_words"][:24]))
                        if voice_rw.get("sample_text"):
                            vp_rw_parts.append("贴合以下作者代表作笔法节奏：\n" + voice_rw["sample_text"][:500])
                        user_parts.append("【作者个人文风与禁词铁律】\n" + "\n".join(vp_rw_parts))
                    if is_replace and sel_quote:
                        user_parts.append(f"【必须原地替换的选区原文（约 {sel_chars} 字）】\n<<<\n{sel_quote}\n>>>")
                    elif chapter_tail:
                        user_parts.append(f"【本章已有正文末尾（请紧接此处，切勿重复已写段落）】\n<<<\n{chapter_tail}\n>>>")
                    if rejected_text:
                        score_tag = f"（上稿得分 {prev_score}/100）" if isinstance(prev_score, int) else ""
                        user_parts.append(
                            f"【第 {max(1, round_index - 1)} 稿被退回草稿{score_tag}（仅作靶向动刀参考，必须彻底修掉其中被批的问题句）】\n"
                            f"<<<\n{rejected_text[:4500]}\n>>>"
                        )
                    if keep_list:
                        user_parts.append("【总编指定保留的亮点】\n" + "\n".join(f"- {k}" for k in keep_list))
                    user_parts.append(f"【总编退稿返修军令与整改清单（必须 100% 落实）】\n{notes[:1850]}")
                    if author_note:
                        user_parts.append(f"【人类作者钦定修改意见（最高优先）】\n{author_note[:500]}")
                    user_parts.append("请现在直接输出返修后的纯净小说正文：")
                    user_prompt = "\n\n".join(user_parts)

                    eff_max_tokens = service.ai_output_limit(data.get("max_tokens", service._UNSET), writer_cfg, task=task_name)
                    frozen_payload = None
                    if writer_cfg.get("base_url") and writer_cfg.get("model"):
                        conn_opts = moyu_settings._connection_options(writer_cfg)
                        prep_cfg = {
                            **writer_cfg,
                            "task_models": {},
                            "parameters": {},
                            "task_parameters": {},
                            "task_max_tokens": {},
                            **conn_opts,
                        }
                        messages = [
                            {"role": "system", "content": sys_prompt},
                            {"role": "user", "content": user_prompt},
                        ]
                        frozen_payload = moyu_provider.prepare_chat_request(
                            prep_cfg,
                            messages,
                            task=task_name,
                            response_format="text",
                            max_tokens=service.ai_output_limit(eff_max_tokens),
                            stream=True,
                            parameters={"temperature": 0.72},
                        )["payload"]

                    queued = service.create_ai_job(
                        conn,
                        task_name,
                        context,
                        clean_instruction,
                        "text",
                        eff_max_tokens,
                        provider_config=writer_cfg,
                        frozen_request=frozen_payload,
                    )
                    conn.commit()
                    service.start_ai_worker(queued["id"])
                    return self.send_json(202, {
                        "ok": True,
                        "job": queued,
                        "model_used": str(writer_cfg.get("model") or ""),
                        "round_index": round_index,
                    })

                profile_prefix = "/api/studio/projects/"
                profile_suffix = "/profile"
                if parsed.path.startswith(profile_prefix) and parsed.path.endswith(profile_suffix):
                    raw_pid = (
                        parsed.path[len(profile_prefix):-len(profile_suffix)]
                        if len(parsed.path) > len(profile_prefix) + len(profile_suffix)
                        else ""
                    )
                    target_pid = service.checked_id(raw_pid, "project id")
                    existing_proj = conn.execute(
                        "SELECT id FROM project p WHERE p.id = ? "
                        "AND NOT EXISTS ("
                        "  SELECT 1 FROM event_log e WHERE e.project_id = p.id AND e.event_type = 'project.purged'"
                        ")",
                        (target_pid,),
                    ).fetchone()
                    if existing_proj is None:
                        return self.send_json(404, {"error": "作品不存在"})
                    core_updates, profile_updates = _validate_project_profile_payload(data)
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    _ensure_project_profile_schema(conn)
                    now_ts = service.now()
                    if core_updates:
                        if "title" in core_updates:
                            conn.execute(
                                "UPDATE project SET name = ? WHERE id = ?",
                                (core_updates["title"], target_pid),
                            )
                        old_meta = conn.execute(
                            "SELECT summary, genre, goal, book_status "
                            "FROM app_project_meta WHERE project_id = ?",
                            (target_pid,),
                        ).fetchone()
                        next_summary = (
                            core_updates["summary"]
                            if "summary" in core_updates
                            else (old_meta["summary"] if old_meta else "")
                        )
                        next_genre = (
                            core_updates["genre"]
                            if "genre" in core_updates
                            else (old_meta["genre"] if old_meta else "")
                        )
                        next_goal = (
                            core_updates["goal"]
                            if "goal" in core_updates
                            else (old_meta["goal"] if old_meta else 50000)
                        )
                        next_book_status = (
                            core_updates["book_status"]
                            if "book_status" in core_updates
                            else (old_meta["book_status"] if old_meta else "writing")
                        )
                        conn.execute(
                            "INSERT INTO app_project_meta("
                            "  project_id, summary, genre, goal, book_status, updated_at"
                            ") VALUES(?, ?, ?, ?, ?, ?) "
                            "ON CONFLICT(project_id) DO UPDATE SET "
                            "  summary = excluded.summary, genre = excluded.genre, "
                            "  goal = excluded.goal, book_status = excluded.book_status, "
                            "  updated_at = excluded.updated_at",
                            (target_pid, next_summary, next_genre, next_goal, next_book_status, now_ts),
                        )
                        conn.execute(
                            "INSERT INTO app_workspace(project_id, archived, created_at, updated_at) "
                            "VALUES(?, 0, ?, ?) "
                            "ON CONFLICT(project_id) DO UPDATE SET updated_at = excluded.updated_at",
                            (target_pid, now_ts, now_ts),
                        )
                    if profile_updates:
                        old_prof = conn.execute(
                            "SELECT channel, pov, target_chapters, protagonist, tags_json, cover_theme, platform, preset_id "
                            "FROM app_studio_project_profile WHERE project_id = ?",
                            (target_pid,),
                        ).fetchone()
                        next_channel = (
                            profile_updates["channel"]
                            if "channel" in profile_updates
                            else (old_prof["channel"] if old_prof else "")
                        )
                        next_pov = (
                            profile_updates["pov"]
                            if "pov" in profile_updates
                            else (old_prof["pov"] if old_prof else "")
                        )
                        next_target_chapters = (
                            profile_updates["target_chapters"]
                            if "target_chapters" in profile_updates
                            else (old_prof["target_chapters"] if old_prof else 0)
                        )
                        next_protagonist = (
                            profile_updates["protagonist"]
                            if "protagonist" in profile_updates
                            else (old_prof["protagonist"] if old_prof else "")
                        )
                        next_tags_json = (
                            json.dumps(profile_updates["tags"], ensure_ascii=False, separators=(",", ":"))
                            if "tags" in profile_updates
                            else (old_prof["tags_json"] if old_prof else "[]")
                        )
                        next_cover_theme = (
                            profile_updates["cover_theme"]
                            if "cover_theme" in profile_updates
                            else (old_prof["cover_theme"] if old_prof else "ink")
                        )
                        next_platform = (
                            profile_updates["platform"]
                            if "platform" in profile_updates
                            else (old_prof["platform"] if old_prof else "")
                        )
                        next_preset_id = (
                            profile_updates["preset_id"]
                            if "preset_id" in profile_updates
                            else (old_prof["preset_id"] if old_prof else "")
                        )
                        conn.execute(
                            "INSERT INTO app_studio_project_profile("
                            "  project_id, channel, pov, target_chapters, protagonist, "
                            "  tags_json, cover_theme, platform, preset_id, updated_at"
                            ") VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                            "ON CONFLICT(project_id) DO UPDATE SET "
                            "  channel = excluded.channel, pov = excluded.pov, "
                            "  target_chapters = excluded.target_chapters, "
                            "  protagonist = excluded.protagonist, tags_json = excluded.tags_json, "
                            "  cover_theme = excluded.cover_theme, platform = excluded.platform, "
                            "  preset_id = excluded.preset_id, updated_at = excluded.updated_at",
                            (
                                target_pid,
                                next_channel,
                                next_pov,
                                next_target_chapters,
                                next_protagonist,
                                next_tags_json,
                                next_cover_theme,
                                next_platform,
                                next_preset_id,
                                now_ts,
                            ),
                        )
                    updated_project = next(
                        (item for item in _enriched_project_rows(conn, service) if item["id"] == target_pid),
                        None,
                    )
                    if updated_project is None:
                        return self.send_json(404, {"error": "作品不存在"})
                    return self.send_json(200, {"ok": True, "project": updated_project})

                return self.send_json(404, {"error": "studio endpoint not found"})
        except LookupError as exc:
            return self.send_json(404, {"error": str(exc)})
        except sqlite3.IntegrityError as exc:
            return self.send_json(409, {"error": str(exc)})
        except ValueError as exc:
            return self.send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

    @service.scoped_request
    def _handle_studio_delete(self: Any) -> None:
        if not self.csrf_ok():
            return self.send_json(403, {"error": "cross-site request blocked"})
        parsed = urlparse(self.path)
        prefix = "/api/studio/projects/"
        if not parsed.path.startswith(prefix):
            return self.send_json(404, {"error": "studio endpoint not found"})
        try:
            pid = service.checked_id(parsed.path[len(prefix):].strip("/"), "project id")
            data = self.read_json()
            if data.get("confirm_delete") is not True:
                raise ValueError("请显式确认后再彻底清理已归档作品")
            with _db_session(service) as conn:
                self._transaction_conn = conn
                _ensure_studio_db_ready(service, conn)
                service.ensure_seed(conn)
                if pid == service.project_id():
                    raise ValueError("当前正在打开的作品不能清理，请先切换并归档该作品")
                projects = service.workspace.project_rows(conn)
                target = next((item for item in projects if item["id"] == pid), None)
                if target is None:
                    return self.send_json(404, {"error": "作品不存在或已清理"})
                if not target.get("archived"):
                    raise ValueError("为防止误删，请先在书架将该作品「归档」，再执行彻底清理")
                if len(projects) <= 1:
                    raise ValueError("至少需要保留一部作品")
                conn.commit()
                conn.execute("BEGIN IMMEDIATE")
                scope = service.workspace.resolve_scope(conn, pid)
                with service.workspace.use_scope(*scope):
                    # 遵守不可变账本契约：软删除该书章节、归档设定卡、清除密钥引用，并追加不可变清理事件。
                    now_ts = service.now()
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
                    conn.execute("DELETE FROM app_model_settings WHERE project_id = ?", (pid,))
                    conn.execute("DELETE FROM app_agent_connection WHERE project_id = ?", (pid,))
                    for studio_tbl in ("app_studio_project_profile", "app_studio_role_routing", "app_studio_editorial_policy", "app_studio_voice_profile", "app_studio_wiki_note"):
                        try:
                            conn.execute(f"DELETE FROM {studio_tbl} WHERE project_id = ?", (pid,))
                        except sqlite3.DatabaseError:
                            pass
                    head_row = conn.execute("SELECT head_revision FROM branch WHERE id = ?", (scope[1],)).fetchone()
                    service.append_event(
                        conn, pid, "project.purged",
                        {"title": target.get("title", ""), "reason": "archived project purged by author"},
                        head_row[0] if head_row else None,
                    )
                return self.send_json(200, {"deleted": pid})
        except ValueError as exc:
            return self.send_json(400, {"error": str(exc)})
        except Exception as exc:
            return self.send_json(500, {"error": str(exc)})

    def wrapped_do_get(self: Any) -> None:
        if urlparse(self.path).path.startswith("/api/studio/"):
            return _handle_studio_get(self)
        return orig_do_get(self)

    def wrapped_do_post(self: Any) -> None:
        if urlparse(self.path).path.startswith("/api/studio/"):
            return _handle_studio_post(self)
        return orig_do_post(self)

    def wrapped_do_delete(self: Any) -> None:
        if urlparse(self.path).path.startswith("/api/studio/"):
            return _handle_studio_delete(self)
        return orig_do_delete(self)

    handler_cls.do_GET = wrapped_do_get
    handler_cls.do_POST = wrapped_do_post
    handler_cls.do_DELETE = wrapped_do_delete
    handler_cls._studio_ext_installed = True
