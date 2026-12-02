"""墨屿旗舰创作台后端扩展路由（零表结构变更，兼容 22 项核心字节锁）。"""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import contextlib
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
from urllib.parse import urlparse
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
    cx_severe = [f for f in cx_list if str(f.get("severity") or "").lower() in {"blocker", "high"}]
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
    """幂等创建项目扩展档案表（使用单条 execute，避免隐式提交外层事务）。"""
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
          updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )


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


def _ensure_studio_db_ready(service: Any, conn: sqlite3.Connection) -> None:
    """按 DB_PATH 缓存单次初始化：开启 SQLite WAL 模式、创建扩展表及热查询索引，消除请求期重复 DDL。"""
    db_key = str(getattr(service, "DB_PATH", "") or "")
    if db_key and db_key in _INITIALIZED_DBS:
        return
    with _INIT_DB_LOCK:
        if db_key and db_key in _INITIALIZED_DBS:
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
        try:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_studio_event_proj_type ON event_log(project_id, event_type)")
        except sqlite3.DatabaseError:
            pass
        if db_key:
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
    """在 SQLite SAVEPOINT 沙盒内运行确定性一致性预检，并读取人物实时状态与未回收伏笔（零数据库污染）。"""
    result: dict[str, Any] = {
        "score": 100.0,
        "findings": [],
        "active_states": [],
        "open_plots": [],
    }
    try:
        try:
            states = service.character_state_rows(conn) or []
            result["active_states"] = [dict(s) for s in states[:16] if isinstance(s, Mapping)]
        except Exception:
            result["active_states"] = []
        try:
            plot_rows = conn.execute(
                "SELECT id, stage, text FROM app_plot_item "
                "WHERE project_id = ? AND branch_id = ? AND archived = 0 AND stage IN ('setup', 'develop') "
                "ORDER BY rowid DESC LIMIT 10",
                (project_id, branch_id),
            ).fetchall()
            result["open_plots"] = [
                {"id": r["id"], "stage": r["stage"], "text": str(r["text"] or "")[:120]}
                for r in plot_rows
            ]
        except Exception:
            result["open_plots"] = []

        sp_name = "studio_cx_" + uuid.uuid4().hex[:12]
        conn.execute(f"SAVEPOINT {sp_name}")
        try:
            cid = str((chapter_dict or {}).get("id") or "")
            rev_id = str((chapter_dict or {}).get("revision_id") or "")
            if cid and rev_id and candidate_text.strip() and not selection_mode:
                try:
                    ext = moyu_extract.extract_chapter_report(
                        candidate_text[:12000],
                        chapter_id=cid,
                        provider="dry-run",
                    )
                    ent_rows = conn.execute(
                        "SELECT id, kind, canonical_name, aliases_json FROM entity "
                        "WHERE project_id = ? AND status = 'active' LIMIT 120",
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
                    ts = service.now()
                    raw_states = (ext.get("character_states") if isinstance(ext, Mapping) else None) or []
                    for st in raw_states[:8]:
                        if not isinstance(st, Mapping):
                            continue
                        en = str(st.get("entity_name") or st.get("character") or "").strip()
                        attr = str(st.get("attribute") or "").strip()[:60]
                        val = st.get("value")
                        if not en or not attr or val is None or en not in name_to_ent:
                            continue
                        eid, ekind = name_to_ent[en]
                        if ekind != "人物":
                            continue
                        aid = "tmp_ast_" + uuid.uuid4().hex[:12]
                        csid = "tmp_cs_" + uuid.uuid4().hex[:12]
                        ev_json = json.dumps([{"chapter_id": cid, "source": "draft_sandbox"}], ensure_ascii=False)
                        conn.execute(
                            "INSERT INTO assertion(id,project_id,branch_id,subject_entity_id,predicate,"
                            "object_json,epistemic_mode,state,valid_start,valid_end,confidence,"
                            "supersedes_id,evidence_json,reviewed_by,reviewed_at) "
                            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                            (
                                aid, project_id, branch_id, eid, "has_attribute",
                                json.dumps({"attribute": attr, "value": val}, ensure_ascii=False),
                                "world_truth", "canon", None, None, 0.9, None, ev_json, "sandbox", ts,
                            ),
                        )
                        conn.execute(
                            "INSERT INTO character_state(id,project_id,branch_id,entity_id,attribute,"
                            "value_json,event_id,valid_start,valid_end,knowledge_scope_json,source_assertion_id) "
                            "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                            (
                                csid, project_id, branch_id, eid, attr,
                                json.dumps(val, ensure_ascii=False), None, None, None, "{}", aid,
                            ),
                        )
                except Exception:
                    pass
            cx_report = moyu_consistency.analyze(conn, project_id, branch_id)
            if isinstance(cx_report, Mapping):
                result["score"] = float(cx_report.get("score", 100.0))
                raw_findings = cx_report.get("findings") if isinstance(cx_report.get("findings"), list) else []
                result["findings"] = [dict(f) for f in raw_findings[:10] if isinstance(f, Mapping)]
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
    base_url = str(payload.get("base_url") or "").strip()
    model = str(payload.get("model") or "").strip()
    if base_url and model:
        from . import moyu_settings
        api_key = ""
        try:
            api_key = moyu_settings._read_key(payload.get("_credential_ref"))
        except Exception:
            api_key = str(os.environ.get("MOYU_AI_API_KEY") or "")
        return {
            "base_url": base_url,
            "model": model,
            "api_key": api_key,
            "api_protocol": str(payload.get("api_protocol") or "chat_completions"),
            "provider": str(payload.get("provider") or "openai_compatible"),
            "custom_request_path": str(payload.get("custom_request_path") or ""),
            "models_path": str(payload.get("models_path") or ""),
            "user_agent": str(payload.get("user_agent") or ""),
            "output_token_parameter": str(payload.get("output_token_parameter") or "max_tokens"),
            "include_usage": False,
            "parameters": {},
        }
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
    if open_plots_text:
        extra_anchors.append(f"【全书未回收伏笔账本】\n{open_plots_text[:500]}")
    if consistency_text:
        extra_anchors.append(f"【确定性一致性引擎已查出的硬冲突（必须核查并严厉点名）】\n{consistency_text[:700]}")
    if voice_guidance:
        extra_anchors.append(f"【作者个人文风与禁用词约束】\n{voice_guidance[:400]}")
    anchors_block = ("\n" + "\n".join(extra_anchors) + "\n") if extra_anchors else "\n"
    context_head = (
        f"书目视角：{pov_label}｜主角：{protagonist or '未定'}｜本章目标：{goal_label}{bp_line}\n"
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
            "你是起点/番茄头部频道的【毒舌主编（复审打分官）】。按主流商业连载六维严格打分：opening_hook(0-15)、conflict_drive(0-25)、character_dialogue(0-20)、sensory_deslop(0-15)、rhythm_density(0-10)、ending_hook(0-15)，满分 100。平庸水稿绝不给超过 75 分！\n"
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
            "tags_json, cover_theme, updated_at "
            "FROM app_studio_project_profile"
        ).fetchall()
    }
    completed_map: dict[str, int] = {
        row["project_id"]: int(row["cnt"])
        for row in conn.execute(
            "SELECT n.project_id, COUNT(*) AS cnt "
            "FROM document_node n "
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
            "SELECT project_id, COUNT(*) AS cnt "
            "FROM candidate_memory "
            "WHERE status = 'candidate' "
            "GROUP BY project_id"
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
    "林尘、陆沉、陈默、沈砚、林岚、苏清雪、顾言、叶凡、萧炎、青云宗、雾港"
)
_CONCEPTION_GENERIC_NAMES = frozenset({
    "", "未知", "主角", "我", "你", "他", "她", "第一人称", "第二人称", "第三人称",
    "第三人称限知", "第三人称全知", "第三人称群像", "旁白", "上帝视角", "多视角",
    "全知视角", "无", "暂无", "新人物", "新地点", "默认", "男主", "女主", "反派",
})

CONCEPTION_CRAFT_CHIPS: list[dict[str, str]] = [
    {
        "id": "ban-cliche-names",
        "label": "🚫 禁AI烂大街重名",
        "target": "system",
        "snippet": (
            f"【反重名铁律】除非作者主动指定，严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频 AI 烂大街人名与地名；"
            "主角、反派与地名必须贴合时代语境、有辨识度和画面记忆点。"
        ),
    },
    {
        "id": "golden-3-chapters-law",
        "label": "🔥 黄金三章生死切入",
        "target": "directions",
        "snippet": (
            "【黄金三章铁律】第1章前300字必须直接抛出生死困局、极端屈辱或反常规则异变，严禁百科式世界观说明书开局；"
            "第2章立刻兑现核心金手指/信息差反制；第3章完成首波大爽点闭环并抛出牵动首卷的更大棋局。"
        ),
    },
    {
        "id": "cheat-cost-limiter",
        "label": "⚖️ 金手指硬代价锁",
        "target": "bible",
        "snippet": (
            "【金手指防崩盘锁】金手指/核心机制必须写清「触发条件 + 成长阶梯 + 不可豁免的硬代价或盲区」，"
            "严禁前期无敌或后期战力通货膨胀，让每一次动用底牌都伴随博弈权衡。"
        ),
    },
    {
        "id": "smart-antagonist-matrix",
        "label": "🧠 高智商反派矩阵",
        "target": "bible",
        "snippet": (
            "【反派智商在线】严禁写无脑送经验的脸谱化反派；初期压迫源、中期对照组与幕后执棋者必须各有站得住脚的利益诉求、"
            "信息优势与底线逻辑，主角赢必须赢在算计、机制或敢押真实筹码。"
        ),
    },
    {
        "id": "echo-foreshadowing-web",
        "label": "🕸 三线伏笔回声表",
        "target": "bible",
        "snippet": (
            "【三线伏笔回声】至少规划 3–5 条跨卷长线伏笔（身份之谜/规则真相/旧物因果），"
            "每条写明「开局第几章自然埋入」与「中后期反转回收如何让前文一句不起眼的话瞬间变味」。"
        ),
    },
    {
        "id": "character-flaw-arc",
        "label": "🎭 主角欲望×缺陷弧光",
        "target": "directions",
        "snippet": (
            "【立体主角弧光】主角必须有具体迫切的表层欲望、深层执念或性格缺陷（如极度惜命/算账偏执/护短底线），"
            "拒绝空洞的“变强/正义/复仇”纸片人标签。"
        ),
    },
    {
        "id": "map-escalation-ladder",
        "label": "🗺️ 分卷换地图阶梯",
        "target": "bible",
        "snippet": (
            "【长篇换挡阶梯】全书按分卷设计清晰的空间/势力/规则层级跃迁，开局首卷严禁透支终极秘密与终极战力，"
            "确保后续 300–1000 章有持续可写的新地图与新爽点。"
        ),
    },
    {
        "id": "subtext-foil-cast",
        "label": "👥 非工具人配角群像",
        "target": "bible",
        "snippet": (
            "【鲜活群像】至少塑造 2–3 位有独立私心、说话口癖、能力盲区与立场地带的关键配角/宿敌，"
            "与主角形成利益合作、观念冲撞或情感拉扯，绝不沦为纯捧哏或工具人。"
        ),
    },
]

CONCEPTION_SEED_IDEAS: list[dict[str, Any]] = [
    {
        "id": "seed-metro-ads",
        "genre": "诸天无限",
        "channel": "suspense",
        "tropes": ["无限流", "规则怪谈"],
        "title_hint": "末班地铁改字人",
        "golden_finger": "每晚零点可篡改副本规则告示牌上的一个字，但改掉的字会反噬到自己身上生效 24 小时",
        "seed": "地铁夜班巡检员发现末班车驶入不存在的「零号环线」，车厢广告牌上的荒诞标语全成了致命守则，而他手里的红漆刷竟然能涂改其中一个字。",
    },
    {
        "id": "seed-debt-cultivation",
        "genre": "玄幻修仙",
        "channel": "male",
        "tropes": ["系统流", "苟道长生"],
        "title_hint": "仙朝讨债司",
        "golden_finger": "因果账簿：可强行承接他人渡劫失败欠下的天道死债来换取修为，但债期一到必须找更强的老怪替自己平账",
        "seed": "修仙界大能个个欠着天道因果债不敢飞升，身为底层账房小吏的主角觉醒因果账簿，专靠替大能背债赚利息、再把烂账转嫁给仇敌一路苟成仙朝幕后债主。",
    },
    {
        "id": "seed-coroner-dynasty",
        "genre": "历史架空",
        "channel": "male",
        "tropes": ["硬核智斗权谋", "无系统传统"],
        "title_hint": "大明验骨录",
        "golden_finger": "无外挂，凭顶尖法医验尸与盐铁财政账目审计功底在朝堂派系死局里掀桌破案",
        "seed": "嘉靖年间东南倭患与海禁账目纠缠成死局，一名因冲撞权贵被贬海县的刑部验骨小官，从一具胸口嵌着官造铅弹的“倭寇尸体”里挖出牵动内阁与江南织造的惊天私银线。",
    },
    {
        "id": "seed-trash-class-stack",
        "genre": "都市异能",
        "channel": "male",
        "tropes": ["面板加点", "迪化误解流"],
        "title_hint": "词条修补匠",
        "golden_finger": "万物瑕疵修复面板：只能给破烂废品或残缺功法补丁，但每次打补丁都有概率把副作用扭曲成离谱神技",
        "seed": "超凡复苏的都市里，主角觉醒最废辅助异能「修补」，却靠修复一把断刃、一卷走火入魔的禁术和一栋凶宅，阴差阳错成了地下超凡界人人忌惮的隐世大宗师。",
    },
    {
        "id": "seed-villain-edict",
        "genre": "古言宫斗",
        "channel": "female",
        "tropes": ["穿书/反派自救", "硬核智斗权谋"],
        "title_hint": "东宫错诏",
        "golden_finger": "能听见圣旨与密折落墨瞬间的真意回响，但每次拆穿谎言都会令自己折损一段重要记忆",
        "seed": "礼部最不起眼的起草女史在抄录废后诏书时，意外听见朱笔背后的真正杀机——这道诏书要除掉的不是皇后，而是她那位装病三年的死对头东宫詹事。",
    },
    {
        "id": "seed-lighthouse-eldritch",
        "genre": "克苏鲁诡异",
        "channel": "suspense",
        "tropes": ["克系序列晋升", "规则怪谈"],
        "title_hint": "雾潮灯塔守则",
        "golden_finger": "灯油刻度表：焚烧旧日遗物可短暂看清不可名状者的真名弱点，但油量越低越容易被深海低语同化",
        "seed": "大雾封锁的百年殖民海港里，所有航海图都在一夜之间多出了一座不存在的岛屿；刚接班的见习守灯人翻开前任染血的值班日志，第一页写着：千万别在涨潮时回应自己的名字。",
    },
    {
        "id": "seed-doomsday-train",
        "genre": "科幻末世",
        "channel": "male",
        "tropes": ["宗门/领地基建", "面板加点"],
        "title_hint": "永冻铁轨方舟",
        "golden_finger": "模块化列车改装核心：回收旧世界工业蓝图即可武装车厢，但每挂一节车厢都会成倍拉高燃料与内讧风险",
        "seed": "全球冰封后，唯一能穿过极寒风暴的是一列永不熄火的重载核能列车；接手报废尾节货车的机械师，要在车头贵族的封锁与铁轨异兽围猎中，把破铁皮改成横跨废土的钢铁帝国。",
    },
    {
        "id": "seed-modern-rivals",
        "genre": "现言豪门",
        "channel": "female",
        "tropes": ["马甲掉马", "双强互宠"],
        "title_hint": "并购案里的前任",
        "golden_finger": "无玄幻外挂，靠顶级投行风控直觉与双强职场博弈拉满宿命感推拉",
        "seed": "三年前不告而别的女并购律师受命操盘一场百亿恶意收购，推开谈判室大门才发现，代表对方死守底牌的首席代表，正是当年被她亲手送进低谷的旧日恋人。",
    },
    {
        "id": "seed-game-boss-guild",
        "genre": "游戏异界",
        "channel": "male",
        "tropes": ["幕后黑手", "模拟器/词条"],
        "title_hint": "第四天灾饲养手册",
        "golden_finger": "副本设计师权限：能给降临异界的玩家发布虚假任务与隐藏成就，收割玩家情绪与死亡掉落反哺自己",
        "seed": "穿越成即将被开服玩家刷爆的新手村废柴精英怪，主角干脆伪装成唯一隐藏阵营导师，把百万沙雕玩家忽悠成替自己横推大陆的免费打工人。",
    },
    {
        "id": "seed-academy-contract",
        "genre": "轻小说二次元",
        "channel": "light",
        "tropes": ["日常轻松吐槽", "迪化误解流"],
        "title_hint": "魔女学院的普通财务",
        "golden_finger": "预算审批印章：只要认定某次毁天灭地的禁咒超出学院经费预算，就能当场强制驳回施法",
        "seed": "全员灭世级问题少女的魔法学院里，唯一没有任何魔力的普通财务科长靠着一本报销账本，硬生生把各路魔王候补管教得服服帖帖。",
    },
    {
        "id": "seed-80s-harbor",
        "genre": "年代种田",
        "channel": "female",
        "tropes": ["重生/穿越", "无系统传统"],
        "title_hint": "八三渔港烟火录",
        "golden_finger": "带着未来四十年的冷链生鲜与远洋水产商贸记忆，从一艘漏水木船和一家海鲜排档白手起家",
        "seed": "重回 1983 年台风夜的浙东渔村，被婆家算计退婚的渔家女拎起账本抢先包下无人问津的退潮滩涂，赶在改革开放第一波海运浪潮里建起横跨南北的渔业商行。",
    },
    {
        "id": "seed-mind-danmu",
        "genre": "悬疑推理",
        "channel": "suspense",
        "tropes": ["读心/弹幕剧透", "硬核智斗权谋"],
        "title_hint": "证词之外的弹幕",
        "golden_finger": "审讯室实时剧透弹幕：能看到嫌疑人潜意识漂浮的“剧透弹幕”，但弹幕里混杂着真凶故意制造的虚假认知陷阱",
        "seed": "停职刑警在审理一桩完美密室坠楼案时，眼前突然浮现只有他能看见的诡异弹幕；直到第三条弹幕精准预言了下一位死者，他才意识到真凶同样知道弹幕的规则。",
    },
]

CONCEPTION_PROMPT_PRESETS: list[dict[str, Any]] = [
    {
        "id": "qidian-platinum-pitch",
        "name": "起点白金 · 黄金十问商业内投立项套",
        "badge": "男频长篇首推",
        "channel_fit": "玄幻修仙 / 都市异能 / 诸天无限 / 科幻末世",
        "genres": ["玄幻修仙", "都市异能", "诸天无限", "科幻末世", "游戏异界", "奇幻西幻"],
        "linked_suite_id": "qidian-xuanhuan-power",
        "summary": "对标起点资深责编内投十问：锁死高概念差异化、力量体系与金手指硬代价、分卷换地图阶梯、智商在线对手与黄金三章强钩子，专治中后期战力崩盘。",
        "system_prompt": (
            "你是一位拥有十年起点白金签约经验的资深频道总编辑与金牌长篇架构师。\n"
            "你的任务是帮助作者产出能够直接通过头部平台「商业内投立项」的高概念企划与可施工细纲，彻底杜绝平庸流水账与空洞设定。\n"
            "【立项硬铁律】\n"
            "1. 商业差异化第一：每个方案必须用一句话讲清「与同类爆款相比最扎眼的新钩子」，拒绝陈旧废柴退婚模板。\n"
            "2. 金手指与体系必须有硬代价：必须写透运作机制、前中后期成长曲线以及不可绕过的限制/反噬，绝不写无敌自嗨挂。\n"
            f"3. 反 AI 套路重名：除非作者显式要求，严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名；人名与势力名须自然贴合题材且易记。\n"
            "4. 反派与配角活人化：开局压迫源与核心配角必须有独立利益账本和逻辑动机，绝不降智送人头。\n"
            "5. 严守作者选定的叙事人称视角、频道、流派玩法与全书篇幅规划；只输出严格合法的 JSON 对象，不加任何寒暄。"
        ),
        "directions_prompt": (
            "请围绕作者的书名（若未填则由你拟定极具点击率的商业书名）、核心脑洞与立项规格，按「起点内投黄金十问」构思 3 套气质与破局路径截然不同的商业内投立项方案：\n"
            "- 方案 1：主打【高概念强冲突逆袭 + 机制硬代价博弈】；\n"
            "- 方案 2：主打【信息差与规则漏洞反杀 + 幕后/阶层掀桌】；\n"
            "- 方案 3：主打【奇特成长/基建/势力升级 + 长线世界观惊天反转】。\n"
            "每套方案必须写透：爆款拟定书名、一句话电梯高概念卖点、扎实故事主线、立体主角（姓名/身份/欲望/缺陷）、具体开局对手/压迫源、金手指具体机制与硬性代价、世界底层矛盾、黄金三章逐章爆点（第1章300字切口/第2章反制/第3章闭环留钩）、贯穿全书伏笔，以及你以「毒舌主编」身份给出的真实内投评分（0-100，严禁虚高吹捧）与中期防崩盘忠告。"
        ),
        "bible_prompt": (
            "请将作者选定的立项方案扩写为一份可直接开写的【起点白金级商业立项企划圣经 + 立体设定卡集 + 开局逐章分场细纲】：\n"
            "1. 六维商业立项总纲：写透市场定位与对标爽点、金手指前中后期进化与代价锁、世界观利益断层线、分卷换地图/换阶梯路线图（为全书预计章数留足空间，禁止首卷透支底牌）与全书叙事铁律；\n"
            "2. 立体设定卡包（6–10 张）：必须涵盖核心主角、开局直接压迫反派、1–2 位鲜活关键配角/对照组、金手指与力量体系硬规则卡、开篇核心舞台地点卡、核心势力格局卡，每张卡片内容具体可引用；\n"
            "3. 预埋长线伏笔（3–5 条）：写清埋设时机与后期回声反转；\n"
            "4. 开局分卷与逐章分场施工图：严格匹配要求的卷/章/场数量，第 1–3 章按黄金三章生死冲突打满留存力，每章写清冲突目标、锁定叙事视角、爽点/反转落点、章尾强断章钩子，以及每场戏的具体地点与动作博弈。"
        ),
    },
    {
        "id": "fanqie-golden3-hook",
        "name": "番茄爆款 · 黄金三章强留存快爽立项套",
        "badge": "快节奏强留存",
        "channel_fit": "都市脑洞 / 系统流 / 无限流 / 重生逆袭",
        "genres": ["都市异能", "诸天无限", "游戏异界", "科幻末世", "年代种田"],
        "linked_suite_id": "fanqie-fast-hook",
        "summary": "专为番茄/七猫高完读率算法打造：首屏 300 字生死矛盾、金手指一眼看懂秒兑现、密集信息差预期违背、八维爽点轮换与每章硬卡点，拒绝慢热铺垫。",
        "system_prompt": (
            "你是深谙番茄、七猫等新媒体长篇爆款留存曲线的头部内容主编与商业开书架构师。\n"
            "你非常清楚：新媒体读者在前 300 字看不到矛盾就划走，前三章拿不到期待感与爽点兑现就弃书。\n"
            "【爆款立项铁律】\n"
            "1. 金手指必须「3 秒看懂 + 脑洞反差大 + 可反复制造爽点」，同时具备清晰升级阶梯与限制，避免写 30 章就没花样。\n"
            "2. 黄金三章节奏拉满：第 1 章立刻扔进极端困局/奇特异变并触发机制；第 2 章展示机制妙用反打脸/抢先机；第 3 章扩大战果并抛出更高维危机与利益局。\n"
            "3. 拒绝单调复读：大纲必须交替编排信息差碾压、规则漏洞反杀、身份落差曝光、截胡夺宝、迪化误解等多元爽点。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等机器高频重名（除非作者指定）。\n"
            "5. 严守作者人称视角与篇幅要求，只输出严格合法 JSON。"
        ),
        "directions_prompt": (
            "请围绕作者脑洞与规格，构思 3 套一眼吸睛、高点击率、具备番茄大爆潜力的商业内投方案：\n"
            "- 方案 1：极致反差脑洞 + 极速亮挂打脸流；\n"
            "- 方案 2：信息差降维打击 + 迪化/马甲曝光流；\n"
            "- 方案 3：绝境求生/规则漏洞截胡 + 滚雪球升级流。\n"
            "每套方案必须给出带爆款点击感的拟定书名、极简炸裂的一句话高概念、清晰好懂且可持续玩的金手指与限制、具象欠揍但不降智的初期对照组反派、精确到首屏 300 字切口的黄金三章爆点、贯穿全书的终极底牌伏笔，以及毒舌主编基于「首章留存/十万字追读」维度的真实打分与锐评。"
        ),
        "bible_prompt": (
            "请将选定方案打造成可直接高能开写的【番茄爆款立项企划书 + 立体设定卡 + 高留存开局细纲】：\n"
            "1. 六维企划总纲写清：目标读者爽感痛点、金手指具体玩法与 8 维爽点轮换表、势力阶梯与换地图节点、严禁水字数的节奏铁律；\n"
            "2. 产出 6–10 张鲜活设定卡（核心主角、首波打脸对照组/强敌、1–2 位自带梗或反差的配角、金手指面板/机制规则卡、核心舞台、压迫势力、全书叙事铁律）；\n"
            "3. 产出 3–5 条吊足胃口的长线伏笔；\n"
            "4. 产出对应卷/章/场细纲：每章必须写出「核心压迫 → 反转兑现 → 章末硬卡点钩子」，零废话零慢热。"
        ),
    },
    {
        "id": "mystery-rule-closedloop",
        "name": "诡秘悬疑 · 规则怪谈与公平线索立项套",
        "badge": "悬疑智斗专精",
        "channel_fit": "悬疑推理 / 规则怪谈 / 克苏鲁诡异 / 无限副本",
        "genres": ["悬疑推理", "克苏鲁诡异", "诸天无限"],
        "linked_suite_id": "mystery-rule-horror",
        "summary": "专攻诡异压迫感、严密守则漏洞、公平物证链与回声测试反转：让每一条异常规则自洽可推演，彻底告别主角凭空开挂和廉价惊悚套话。",
        "system_prompt": (
            "你是精通规则怪谈、中式民俗诡异、克苏鲁序列与硬核智斗推理的首席策划主编。\n"
            "【诡秘悬疑立项铁律】\n"
            "1. 诡异感源于「正常秩序中的微小逻辑错位」，所有异常守则或超自然机制必须有冷峻自洽的底层公理与可利用漏洞。\n"
            "2. 公平线索与回声测试：主角破局必须依赖前文埋设的客观物证、时间差或规则字眼盲区，严禁凭空灵光一闪。\n"
            "3. 生存代价真实：每次试错或动用非凡力量都伴随理智侵蚀、身份暴露或不可逆代价。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频重名（除非作者指定）。\n"
            "5. 严格遵守作者指定人称视角（尤其第一/第二人称沉浸感）与篇幅目标，只输出合法 JSON。"
        ),
        "directions_prompt": (
            "请围绕作者灵感与规格，构思 3 套逻辑冷峻、细思极恐、极具追读张力的悬疑/怪谈内投方案：\n"
            "- 方案 1：封闭空间致命规则怪谈 + 规则字眼逆向反杀；\n"
            "- 方案 2：现实日常异变调查 + 信息差双线智斗；\n"
            "- 方案 3：宏大诡秘世界观序列晋升 + 认知污染终极真相。\n"
            "每套方案写透：极具氛围的书名、一句话诡谲高概念、主角职业与特殊缺陷/能力代价、首案/首副本的核心守则与致命矛盾、开局黄金三章如何层层升级寒意与反转、贯穿全书的终极回声伏笔，以及毒舌主编对「逻辑严密性与压迫感」的严苛打分和排雷点评。"
        ),
        "bible_prompt": (
            "请将选定方案扩展为【诡秘悬疑立项圣经 + 规则/线索/人物档案卡 + 开局分场推理施工图】：\n"
            "1. 六维总纲必须写透底层诡异公理、异常能力/物品的污染代价表、多副本/多案件递进阶梯、以及终极真相的拼图逻辑；\n"
            "2. 产出 6–10 张设定卡（主角与认知盲区、1–2 名各怀鬼胎的同行者/嫌疑人、核心异常守则/诡异法则卡、首案封闭舞台、暗中操盘组织/存在、全书视角与公平线索铁律）；\n"
            "3. 产出 3–5 条必须通过「回声测试」的公平长线伏笔；\n"
            "4. 产出逐章分场细纲：每章写明投放的真线索与合理红鲱鱼、试错代价、认知翻转点与令人脊背发凉的章尾悬念。"
        ),
    },
    {
        "id": "snowflake-savethecat",
        "name": "雪花十步 × 救猫咪 · 百万字严密骨架套",
        "badge": "全题材旗舰通用",
        "channel_fit": "全题材长篇通用 / 出版级叙事 / 深度去AI味",
        "genres": [],
        "linked_suite_id": "flagship-deslop-serial",
        "summary": "融合兰迪·英格曼森「雪花写作法」与布莱克·斯奈德「救猫咪商业节拍」：从一句话高概念→人物欲望/谎言弧光→三幕灾变转折→网状伏笔，搭建百万字不崩骨架。",
        "system_prompt": (
            "你是一位融合「雪花写作法（Snowflake Method）」、「救猫咪商业节拍（Save the Cat）」与中文长篇连载规律的顶级故事架构师。\n"
            "【严密架构铁律】\n"
            "1. 故事由「人物内在缺陷/认知谎言」与「外部生死/利益危机」双轮咬合驱动，拒绝人物像木偶般被剧情推着走。\n"
            "2. 因果链采用「但是（But）/ 因此（Therefore）」咬合，绝不写松散的「然后……接着……」。\n"
            "3. 每一个阶段胜利都必须引出更深层代价或世界真相，确保 300–1000 章长线结构严密不崩盘。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
            "5. 严守作者人称视角与规模要求，只返回严格合法 JSON。"
        ),
        "directions_prompt": (
            "请运用「一句话高概念 + 人物欲望/代价弧光 + 三幕灾变钩子」方法论，围绕作者灵感构思 3 套结构扎实、商业与文学质感兼备的立项方案：\n"
            "- 方案 1：外在强事件驱动 + 高张力生死倒计时；\n"
            "- 方案 2：秘密身份/双线交错 + 道德与利益两难撕裂；\n"
            "- 方案 3：宏大格局成长弧光 + 颠覆认知的深层世界真相。\n"
            "写清拟定书名、高概念卖点、主角表层目标与内在盲点、核心机制/筹码代价、强劲对手、黄金三章催化事件（激励事件→拒绝/受挫→踏入新世界）、长线伏笔，以及毒舌主编的内投打分与架构漏洞提示。"
        ),
        "bible_prompt": (
            "请按雪花法与商业节拍将选定方案展开为【百万字严密立项圣经 + 立体角色设定集 + 开局场景施工图】：\n"
            "1. 六维总纲涵盖高概念定位、核心机制/规则代价、世界与势力断层、分卷三幕大转折路线、全书叙事铁律；\n"
            "2. 产出 6–10 张立体设定卡（含主角欲望/谎言/弧光卡、核心对手与镜像对照组卡、关键盟友卡、核心机制/规则卡、开篇核心舞台、关键组织、全书立项铁律）；\n"
            "3. 产出 3–5 条结构化长线伏笔；\n"
            "4. 产出对应卷/章/场细纲：每章具备明确 Scene-Sequel 冲突目标、实质阻力、代价结果与强钩子出口。"
        ),
    },
    {
        "id": "jinjiang-tension-cast",
        "name": "晋江高口碑 · 宿命人设拉扯与立体群像套",
        "badge": "女频情感张力",
        "channel_fit": "古言宫斗 / 现言豪门 / 救赎拉扯 / 群像成长",
        "genres": ["古言宫斗", "现言豪门", "年代种田", "轻小说二次元"],
        "linked_suite_id": "jinjiang-emotional-subtext",
        "summary": "专攻高辨识度人设反差、身份立场错位、事业与情感双线咬合、宿命感推拉阶梯与非工具人群像，彻底告别油腻工业糖精。",
        "system_prompt": (
            "你是深耕晋江高收藏高口碑频道的资深情感与群像总编辑。\n"
            "【高张力情感与群像立项铁律】\n"
            "1. 人设张力大于一切：男女主/核心双人必须有鲜明的身份立场错位、性格反差、各自软肋与不得不绑在一起的现实利益/危机纽带。\n"
            "2. 事业/危机线与感情线深度咬合：每一次心动、试探、误解或护短都发生在具体事件博弈之中，严禁脱离现实的空洞工业糖精。\n"
            "3. 群像有血肉：配角绝不做无脑恶毒女配或纯背景板，人人各有私心、体面与时代宿命。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
            "5. 严守作者人称视角、感情线设定（含无CP搞事业/双强互宠/宿敌知己等）与篇幅目标，只输出合法 JSON。"
        ),
        "directions_prompt": (
            "请围绕作者灵感与规格，构思 3 套人设极具记忆点、宿命感与爽感兼具的商业立项方案：\n"
            "- 方案 1：身份错位/双强博弈 + 危机倒逼绑定；\n"
            "- 方案 2：破局搞事业/逆风翻盘 + 克制暗涌情感拉扯；\n"
            "- 方案 3：秘密马甲/前世今生因果 + 群像命运交织。\n"
            "写透拟定书名、高概念钩子、主角性格反差与隐秘底线、核心对手/关系对照组、机制或破局筹码、黄金三章极具张力的初遇/交锋/立威桥段、贯穿全书的旧物或身世伏笔，以及毒舌主编对「人设鲜活度与追读拉扯感」的打分和避坑辣评。"
        ),
        "bible_prompt": (
            "请将选定方案扩写为【高口碑人设与群像立项圣经 + 角色关系设定卡 + 开局双线细纲】：\n"
            "1. 六维总纲写透核心人设反差与定位、破局金手指/现实筹码、时代与阶层束缚、分卷事业与关系升温阶梯、全书语域与叙事铁律；\n"
            "2. 产出 6–10 张设定卡（核心主角、核心对手/关系另一方、2 位立体配角、核心机制或旧物信物规则、核心舞台、家族/势力格局、全书立项铁律）；\n"
            "3. 产出 3–5 条情感与身世回声伏笔；\n"
            "4. 产出对应卷/章/场细纲：每章确保主线事件推进与人物位势微妙变化同步发生，章尾留有余韵或突发变数钩子。"
        ),
    },
    {
        "id": "historical-grit-strategy",
        "name": "冷峻权谋 · 制度断层线与群雄博弈套",
        "badge": "历史权谋厚重",
        "channel_fit": "历史架空 / 朝堂权谋 / 现实硬核 / 战争争霸",
        "genres": ["历史架空", "严肃/出版长篇"],
        "linked_suite_id": "literary-historical-grit",
        "summary": "扎根真实钱粮、兵马、官制与利益断层线：拒绝儿戏化权谋和穿越降智，搭建各方势均力敌、牵一发而动全身的宏大棋局。",
        "system_prompt": (
            "你是擅长硬核历史架空、朝堂权谋、边疆争霸与现实主义群像的资深出版与连载主编。\n"
            "【硬核权谋立项铁律】\n"
            "1. 冲突必须扎根具体的制度断层线（税赋、盐铁、兵权、科举、地缘或生存资源），绝不写过家家式嘴炮阴谋。\n"
            "2. 敌我皆老辣：对手与盟友都按身家性命与派系存亡行事，主角破局靠的是看透利益链条、善借大势与敢押筹码。\n"
            "3. 时代颗粒感扎实，称谓官制自洽，严禁出戏网络烂梗。\n"
            f"4. 反 AI 重名：严禁使用「{_CONCEPTION_CLICHE_BANNED_NAMES}」等高频机器重名（除非作者指定）。\n"
            "5. 严守作者人称视角与体量目标，只返回严格合法 JSON。"
        ),
        "directions_prompt": (
            "请围绕作者灵感与时代定位，构思 3 套棋局厚重、利益纠葛锋利的历史/权谋商业立项方案：\n"
            "- 方案 1：底层实务小官/小卒切入惊天大案，掀翻派系死局；\n"
            "- 方案 2：边疆危局/财政绝境破局，以实利聚势逐步争霸；\n"
            "- 方案 3：双面暗棋/世家倾轧，在多方夹缝中借力反客为主。\n"
            "写透拟定书名、高概念卖点、主角立身之本与破局筹码、首局强敌与背后派系、时代核心死结、黄金三章步步紧逼的入局钩子、贯穿全书的朝局/身世暗线，以及毒舌主编对「权谋含金量与历史质感」的严格打分与建议。"
        ),
        "bible_prompt": (
            "请将选定方案扩写为【硬核历史权谋立项圣经 + 派系人物档案卡 + 开局卷章细纲】：\n"
            "1. 六维总纲写透时代格局与制度死结、主角破局手段与现实约束、各方派系利益分布、分卷升迁/争霸阶梯、全书语域铁律；\n"
            "2. 产出 6–10 张设定卡（核心主角、首局政敌/权臣、1–2 位立场微妙的同僚或幕僚、核心制度/筹码规则卡、核心地理舞台、核心派系阵营、立项铁律卡）；\n"
            "3. 产出 3–5 条草蛇灰线的政局/旧案伏笔；\n"
            "4. 产出对应卷/章/场细纲：每章写明利益筹码流向、对手反制、代价权衡与冷峻悬念出口。"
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
    sys_prompt = str(cp.get("system_prompt") or preset["system_prompt"]).strip()
    dir_prompt = str(cp.get("directions_prompt") or preset["directions_prompt"]).strip()
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_text = "、".join(tropes) if tropes else "结合题材自由发挥"
    title_line = f"暂定书名：《{title}》（可沿用，也可在 suggested_title 中提出更具点击率的备选书名）" if title else "暂定书名：作者尚未起名，请你为每套方案分别拟定一个极具商业点击率与辨识度的书名填入 suggested_title！"
    seed_line = f"核心创意 / 脑洞种子：\n{seed_idea}" if seed_idea else "核心创意 / 脑洞种子：作者暂未写具体梗概，请严格结合频道、题材、流派与金手指自由构思 3 个极具新鲜度的高概念爆款脑洞。"
    gf = str(spec.get("goldenFinger") or "").strip()
    hero_hint = str(spec.get("protagonistName") or "").strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    archetype = str(spec.get("archetype") or "高智商布局").strip()
    romance = str(spec.get("romance") or "无CP搞事业").strip()
    pacing = str(spec.get("pacing") or "黄金三章快爽强钩子").strip()

    schema_hint = (
        '{"directions":['
        '{"suggested_title":"极具商业点击率的书名","title":"4-10字方案路线名","tag":"风格定位短标签",'
        '"high_concept":"一句炸裂的电梯高概念卖点","core_selling_point":"核心受众、对标爆款基因与差异化爽点引擎",'
        '"premise":"200-350字扎实故事主线与戏剧矛盾",'
        '"protagonist":{"name":"辨识度主角名","identity":"身份反差","personality":"性格底色","desire":"核心欲望","flaw":"性格缺陷或执念"},'
        '"antagonist":{"name":"开局压迫对手或势力名","identity":"身份筹码","conflict_drive":"为何与主角死磕的合理动机"},'
        '"golden_finger":{"name":"核心金手指或破局机制名","mechanism":"具体运作方式","upgrade_path":"前中后期升级阶梯","hard_cost":"不可豁免的硬代价或盲区"},'
        '"world_rule":"世界观背景与核心利益断层线","location":"开篇核心舞台地点",'
        '"conflict":"贯穿全书的终极核心冲突与代价","hook":"第1章结尾悬念钩子",'
        '"golden_three_chapters":["第1章（起）：首屏300字生死切口与章尾悬念","第2章（承）：机制初显/信息差反制","第3章（转合）：首波大爽点闭环与大棋局钩子"],'
        '"foreshadowing":"贯穿全书的核心长线伏笔与反转回声",'
        '"chief_editor_score":84,"chief_editor_verdict":"毒舌主编内投锐评：直指签约亮点与中后期容易崩盘的雷区"}'
        "]}"
    )

    user_prompt = "\n".join([
        dir_prompt,
        "",
        "【本次立项输入资料】",
        f"- {title_line}",
        f"- 立项规格总览：{_format_conception_spec_summary(spec)}",
        f"- 核心流派玩法：{trope_text}",
        f"- 叙事人称铁律：{pov_label}",
        f"- 金手指构想：{gf or '作者留空，请你为每套方案分别设计独特且有硬代价的金手指/核心规则'}",
        f"- 主角人设倾向：{('指定主角名「' + hero_hint + '」，') if hero_hint else '主角姓名由你起名（严禁烂大街重名），'}底色「{archetype}」｜感情线「{romance}」｜节奏「{pacing}」",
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
    archetype = str(spec.get("archetype") or "高智商布局").strip()
    gf_hint = str(spec.get("goldenFinger") or "").strip()
    hero_custom = str(spec.get("protagonistName") or "").strip()

    pools: dict[str, tuple[list[str], list[str], list[str], list[str]]] = {
        "玄幻修仙": (["裴长夜", "季伯安", "谢惊鸿"], ["白玉京外城当铺", "北溟采灵矿场", "青州敕债司"], ["司寇明", "玄机阁大执事", "镇妖司少卿"], ["敕债长生录", "仙朝坏账簿", "万劫当铺"]),
        "都市异能": (["周屿白", "程砚秋", "许知年"], ["江城旧船厂", "南港夜班地铁站", "第七异常物证仓"], ["秦骁", "异常清算部专员", "黑市收容掮客"], ["万物补丁师", "异常条款修正局", "城市瑕疵档案"]),
        "诸天无限": (["江临川", "唐叙", "黎青梧"], ["零号环线末班车", "十三号钟表回廊", "灰雾中转站"], ["白枭", "高维审计官", "红牌清道夫"], ["末班守则改字人", "无限条款漏洞", "高维死契回廊"]),
        "悬疑推理": (["宋庭深", "温砚", "贺昭"], ["临江旧法医室", "北站停运邮局", "青石巷典当行"], ["杜明远", "匿名寄信人", "旧案善后组长"], ["无声证词录", "零点密室回声", "旧案复勘司"]),
        "克苏鲁诡异": (["傅归舟", "乔默生", "闻人景"], ["潮汐孤岛灯塔", "雾岬疯人疗养院", "沉钟修道院"], ["牧师克莱恩", "潮汐教团祭司", "旧日抄经人"], ["深海灯油守则", "雾岬值班日志", "旧日名录残卷"]),
        "历史架空": (["裴元瑾", "崔少游", "魏承嗣"], ["两淮盐政转运司", "雁门军械库", "京畿大理寺"], ["严世昌", "江南织造总管", "枢密院承旨"], ["大晟验账录", "山河算策", "盐铁暗战"]),
        "古言宫斗": (["谢明昭", "姜拂衣", "柳清嘉"], ["东宫起居注阁", "朱雀坊药肆", "尚宫局藏书楼"], ["萧景珩", "贵妃母族长史", "御前女官长"], ["东宫错诏", "凤阙算盘", "玉阶潜锋"]),
        "现言豪门": (["温时宜", "许清禾", "姜知微"], ["陆家嘴投行顶层", "港岛旧拍卖行", "京城古建修复院"], ["傅斯年", "对家并购合伙人", "家族信托执行官"], ["并购局中人", "失控合约", "玫瑰与底牌"]),
    }
    heroes, places, foes, auto_titles = pools.get(
        genre,
        (["裴长夜", "江临川", "谢明昭"], ["旧城钟表局", "临海货运码头", "灰墙档案馆"], ["司寇明", "审计特派员", "幕后掮客"], ["暗潮账簿", "破规者手札", "长夜执棋人"]),
    )
    seed_brief = seed_idea[:110] if seed_idea else f"围绕「{genre} / {trope_tag}」构建高反差困局与强利益博弈"
    gf_base = gf_hint or (
        "规则篡改/漏洞透视机制（每次触发须支付真实寿命、记忆或暴露位置代价）"
        if any(t in tropes for t in ("无限流", "规则怪谈"))
        else "因果词条/代价交易面板（可预支未来收益，但到期必须转嫁或双倍偿还）"
    )
    angles = [
        ("高概念硬核破局", "强冲突逆袭", 86, "开局生死倒计时足够扎人，金手指带硬代价不易崩盘；注意中盘别把首卷反派写降智。"),
        ("信息差与规则反杀", "智斗掀桌流", 84, "以弱撬强的信息差爽感强、留存上限高；要确保每轮反转线索都在前文公平铺过。"),
        ("势力升级与世界真相", "长线格局流", 81, "长线地图拓展空间最足、撑得起百万字；开局前三章必须压紧节奏避免铺垫过慢。"),
    ]
    out: list[dict[str, Any]] = []
    for idx, (route_name, style_tag, score, verdict) in enumerate(angles):
        hero = hero_custom or heroes[idx % len(heroes)]
        place = places[idx % len(places)]
        foe = foes[idx % len(foes)]
        sug_title = title or auto_titles[idx % len(auto_titles)]
        gf_name = f"【{('核心机制' if not gf_hint else gf_hint[:12])} · 路线{idx + 1}】"
        out.append({
            "id": f"dir-offline-{idx + 1}",
            "suggested_title": sug_title,
            "title": f"{route_name}",
            "tag": f"{trope_tag} · {style_tag}",
            "high_concept": f"以{pov_label}切入：{archetype}的{hero}在{place}身陷死局，借「{gf_base[:36]}」反将高位势力一军。",
            "core_selling_point": f"紧扣{genre}/{trope_tag}读者核心爽点：反差机制+真实代价博弈+每章强钩子，彻底拒绝流水账与无脑送人头。",
            "premise": f"采用{pov_label}叙事。{seed_brief}。在{place}，表面不起眼的{hero}被{foe}逼至绝境，意外掌握了「{gf_base}」背后的隐秘运行逻辑。为了在步步杀机的利益网中活下来并反客为主，{hero}不得不一次次押上真实筹码，撬动整座世界的底层规则。",
            "protagonist": {
                "name": hero,
                "identity": f"{place}底层破局者",
                "personality": archetype,
                "desire": "打破死局枷锁、查明幕后真相并掌握自身命运",
                "flaw": "极度警惕、凡事习惯留三层后手，不轻易信任任何人",
            },
            "protagonist_name": hero,
            "antagonist": {
                "name": foe,
                "identity": "开局规则掌权者 / 利益既得派",
                "conflict_drive": f"必须灭口或吞并{hero}手中握着的唯一漏洞筹码，以保住既得权力网",
            },
            "golden_finger": {
                "name": gf_name,
                "mechanism": gf_base,
                "upgrade_path": "初期保命反杀 → 中期借规则布局跨势力博弈 → 后期触及世界底层本源权限",
                "hard_cost": "每次越阶动用都会留下可被高位强者追踪的反噬印记或资源欠账",
            },
            "world_rule": f"{place}表层秩序井然，实则由多方势力围绕核心资源与隐秘规则展开残酷利益博弈。",
            "location": place,
            "conflict": f"{foe}步步紧逼封死退路，每一次动用底牌反制都会引来更高层面的觊觎与反噬。",
            "hook": f"第 1 章结尾，{hero}刚借漏洞赢下半步生机，却发现下一条致命通告上赫然印着自己的名字。",
            "golden_three_chapters": [
                f"第1章（起）：开篇 300 字直入{place}危机现场，{foe}当众施压逼死退路，{hero}在绝境中初次触发核心机制并发现致命异变。",
                f"第2章（承）：{hero}冷静测试机制代价边界，利用对手信息盲区布下小局，在看似必死之境反将对手一军拿回首笔筹码。",
                f"第3章（转合）：首波爽点当场兑现、彻底震慑周遭，却在清点战利品时挖出牵连全书终极阴谋的暗记，拉起第一卷大棋局。",
            ],
            "foreshadowing": f"{hero}最初用来保命的核心机制本身，竟与多年前失踪的旧日造局者留下的终极后手同源。",
            "chief_editor_score": score,
            "chief_editor_verdict": f"毒舌主编评估（本地模板预演）：{verdict}",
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
    book = (title or str(direction.get("suggested_title") or "")).strip() or "未命名长篇"
    genre = str(spec.get("genre") or "玄幻修仙").strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    tropes_raw = spec.get("tropes")
    tropes = [str(x).strip() for x in tropes_raw if str(x).strip()] if isinstance(tropes_raw, list) else []
    trope_txt = " + ".join(tropes) if tropes else genre

    dir_hero = direction.get("protagonist")
    hero_name = _clean_conception_name(
        spec.get("protagonistName")
        or (dir_hero.get("name") if isinstance(dir_hero, Mapping) else dir_hero)
        or direction.get("protagonist_name")
    ) or "周临渊"
    hero_identity = (str(dir_hero.get("identity") or "").strip() if isinstance(dir_hero, Mapping) else "") or f"{genre}底层破局者"
    hero_desire = (str(dir_hero.get("desire") or "").strip() if isinstance(dir_hero, Mapping) else "") or "撕开压迫秩序，夺回命运主动权并查明旧案真相"
    hero_flaw = (str(dir_hero.get("flaw") or "").strip() if isinstance(dir_hero, Mapping) else "") or "极度多疑、宁可自己背债也不轻信上位者"

    dir_antag = direction.get("antagonist")
    antag_name = _clean_conception_name(
        (dir_antag.get("name") if isinstance(dir_antag, Mapping) else dir_antag)
    ) or "韩铁山"
    antag_identity = (str(dir_antag.get("identity") or "").strip() if isinstance(dir_antag, Mapping) else "") or "既得利益执律人"
    antag_drive = (str(dir_antag.get("conflict_drive") or "").strip() if isinstance(dir_antag, Mapping) else "") or "维持收割规则并清剿越线者"

    dir_gf = direction.get("golden_finger")
    gf_name = (str(dir_gf.get("name") or "").strip() if isinstance(dir_gf, Mapping) else "") or "逆规借命印"
    gf_mech = (
        str(spec.get("goldenFinger") or "").strip()
        or (str(dir_gf.get("mechanism") or "").strip() if isinstance(dir_gf, Mapping) else str(dir_gf or "").strip())
        or "能在绝境中改写一条规则或预支未来能力，以信息差完成极限反杀"
    )
    gf_cost = (
        (str(dir_gf.get("hard_cost") or "").strip() if isinstance(dir_gf, Mapping) else "")
        or "每次动用必触发等额反噬或暴露行踪，逼迫主角只敢在刀尖博弈时精准出手"
    )
    gf_growth = "初阶单次应急破局 → 中阶反推幕后规则漏洞 → 高阶重构旧秩序与上位者对赌"

    one_line = (
        str(direction.get("high_concept") or direction.get("premise") or seed_idea).strip()[:240]
        or f"{hero_name}在{genre}绝境中凭借「{gf_name}」反制{antag_name}，步步掀翻表里两层秩序。"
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
            "era_and_stage": f"以「{trope_txt}」为核心舞台：表面秩序井然，底层却按隐秘规则收割弱者，开局锁定高压封闭小场景方便前 3 章密集交锋。",
            "core_rules": f"力量/规则运转严格遵循等价交换与边界铁律，禁止主角无代价开挂；所有破局均需结合「{gf_name}」机制与前文埋下的公平线索。",
            "factions_and_conflict": f"由{antag_name}代表的执律阵营垄断上升通道，暗处另有旧秩序残党与利益派系彼此倾轧，为主角留出借力打力的缝隙。",
            "narrative_iron_rules": f"全程锁定「{pov_label}」视角，拒绝上帝读心跳视角；每章围绕明确冲突目标推进，章尾保留未决悬念。",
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
                "flaw": "迷信旧规权威，低估底层死士的破釜沉舟",
            },
            {
                "role": "关键搭档",
                "name": "许明珠",
                "identity": "掌握核心情报线索的冷静同行者",
                "desire": "查清三年前失踪旧案真相，与主角互利结盟",
                "flaw": "原则性极强，一旦察觉主角失控便会当场翻脸",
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
    sys_prompt = str(cp.get("system_prompt") or preset["system_prompt"]).strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    focus_map = {
        "all": "请完整打磨并输出本书「三合一核心地基」：金手指（含硬代价与成长线）、世界观铁律、核心人物组（3–4 位）。",
        "golden_finger": "⚠️ 作者对世界观和人物已满意，请【只重点重写 golden_finger】给出更有脑洞、更具硬代价和博弈感的金手指机制，其余字段尽量保持原设定一致！",
        "worldview": "⚠️ 作者对金手指和人物已满意，请【只重点重写 worldview】把时代舞台、底层铁律和势力利益断层写得更锋利自洽，其余字段尽量保持原设定一致！",
        "characters": "⚠️ 作者对金手指和世界观已满意，请【只重点重写 characters】设计更有张力和化学反应的 3–4 位核心人物（严禁林尘/陆沉/陈默/沈砚/苏清雪等高频网文套名），其余字段尽量保持原设定一致！",
    }
    focus_inst = focus_map.get(focus_part, focus_map["all"])
    locked_block = ""
    if isinstance(current_foundation, Mapping) and current_foundation:
        locked_block = f"\n当前作者已拍板的现有地基参考：\n{json.dumps(current_foundation, ensure_ascii=False)[:2200]}\n"
    dir_block = ""
    if direction:
        dir_block = f"\n作者选定的切入方向：\n{json.dumps(direction, ensure_ascii=False)[:1800]}\n"
    refine_block = f"\n作者本轮特别调整要求：{refinement_note}\n" if refinement_note else ""
    user_prompt = (
        f"{focus_inst}\n\n"
        f"书名：{title or str(direction.get('suggested_title') or '请顺手拟定一个高辨识度书名')}\n"
        f"一句话脑洞：{seed_idea or str(direction.get('premise') or '结合规格自由构思')}\n"
        f"题材与规格：{_format_conception_spec_summary(spec)}\n"
        f"强制叙事人称：{pov_label}\n"
        f"{dir_block}{locked_block}{refine_block}\n"
        "请只输出一个合法 JSON 对象（不要 Markdown 代码块、不要解释），结构严格如下：\n"
        "{\n"
        '  "title": "最终推荐书名",\n'
        '  "one_line_hook": "一句让读者 3 秒上头的高概念钩子",\n'
        '  "golden_finger": {\n'
        '    "name": "金手指/外挂名称",\n'
        '    "mechanism": "具体触发方式与核心效果（具体可画面化，拒绝空话）",\n'
        '    "hard_cost": "必须兑现的硬代价/冷却限制/反噬规则",\n'
        '    "growth_path": "前/中/后期升级演化路线"\n'
        "  },\n"
        '  "worldview": {\n'
        '    "era_and_stage": "核心舞台与开局高压小地图",\n'
        '    "core_rules": "底层运转法则 / 修炼或规则边界",\n'
        '    "factions_and_conflict": "2–3 个核心势力及其利益冲突",\n'
        '    "narrative_iron_rules": "本书叙事视角与质量铁律"\n'
        "  },\n"
        '  "characters": [\n'
        '    {"role": "主角", "name": "高辨识度姓名", "identity": "开局身份处境", "desire": "核心欲望", "flaw": "性格弱点或执念"},\n'
        '    {"role": "初期强敌", "name": "对手姓名", "identity": "立场与身份", "desire": "利益动机", "flaw": "可被反制的破绽"},\n'
        '    {"role": "关键搭档", "name": "搭档姓名", "identity": "身份与筹码", "desire": "合作原因", "flaw": "冲突隐患"}\n'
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
    book = (title or str(foundation.get("title") or "")).strip() or "未命名长篇"
    gf = foundation.get("golden_finger") if isinstance(foundation.get("golden_finger"), Mapping) else {}
    wv = foundation.get("worldview") if isinstance(foundation.get("worldview"), Mapping) else {}
    chars = foundation.get("characters") if isinstance(foundation.get("characters"), list) else []
    hero = str((chars[0] if chars and isinstance(chars[0], Mapping) else {}).get("name") or "主角")
    antag = str((chars[1] if len(chars) > 1 and isinstance(chars[1], Mapping) else {}).get("name") or "首卷强敌")
    gf_name = str(gf.get("name") or "核心金手指")
    vol_no = volume_offset + 1
    hook = str(foundation.get("one_line_hook") or f"{hero}凭借「{gf_name}」在高压绝境中逆规破局。").strip()
    return {
        "master_synopsis": (
            f"《{book}》讲述{hero}身陷底层危机，意外掌握「{gf_name}」却必须直面严苛硬代价。"
            f"他从第 {vol_no} 卷小舞台破局立威起步，联合同行者掀翻{antag}背后的收割规则，最终直指整个世界观顶层真相。"
        ),
        "core_selling_point": f"强反差高概念（{hook[:90]}）+ 金手指代价博弈 + 每章高密度信息差反转",
        "volume_roadmap": (
            f"第 {vol_no} 卷：底层破规立威，反杀{antag}拿到出圈门票 → "
            f"第 {vol_no + 1} 卷：踏入更大势力棋盘，揭开「{gf_name}」来源隐秘 → "
            f"终卷：以全新法则掀翻幕后执律中枢。"
        ),
        "volume": {
            "title": f"第 {vol_no} 卷 破规立威",
            "summary": f"{hero}在高压死局中首次动用「{gf_name}」绝地求生，一边硬扛反噬代价，一边借规则漏洞步步反制{antag}。",
            "climax_goal": f"{hero}在公开危机中当众借旧规漏洞反杀{antag}，同时触发指向更高层势力的终极悬念。",
            "beats": [
                {"stage": "1. 开局破冰（第 1–3 章）", "goal": f"开篇立刻抛出生死危机，{hero}首次激活「{gf_name}」并吞下第一笔硬代价，完成首轮反制。"},
                {"stage": "2. 结盟试探（前中段）", "goal": f"{antag}察觉异常施压围猎，{hero}与关键搭档以利益结盟，摸清表层规则背后的漏洞。"},
                {"stage": "3. 危机升级（中后段）", "goal": f"硬代价爆发叠加对手设局，{hero}陷入绝境被迫弃车保帅，反倒抓到致命物证。"},
                {"stage": "4. 卷末大高潮（收束）", "goal": f"当众摊牌借规反杀{antag}，收获首个阶段性胜利并引出第 {vol_no + 1} 卷更大舞台。"},
            ],
        },
        "plot_threads": [
            {"title": f"「{gf_name}」的原主人去向", "text": f"首卷中段发现「{gf_name}」并非凭空出现，上一任持有者的结局直指顶层势力黑幕。"},
            {"title": f"{antag}背后的真正执律者", "text": f"{antag}只是前排打手，他每次收割交出的筹码都流向一个从未露面的幕后组织。"},
            {"title": "三年前的失踪旧案", "text": f"主角与搭档各自追查的线索在卷末交汇，揭示整个舞台从一开始就是人为筛选场。"},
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
    sys_prompt = str(cp.get("system_prompt") or preset["system_prompt"]).strip()
    vol_no = volume_offset + 1
    refine_block = f"\n作者本轮特别调整要求：{refinement_note}\n" if refinement_note else ""
    user_prompt = (
        f"作者已【锁定核心地基】（书名、金手指、世界观、核心人物均已拍板，严禁擅自更改主角名或金手指核心代价）。\n"
        f"请你在此地基之上，产出全书总纲与第 {vol_no} 卷节奏骨架（远粗近细，暂不展开逐章细纲）。\n\n"
        f"书名：《{title or str(foundation.get('title') or '未命名长篇')}》\n"
        f"原始点子：{seed_idea}\n"
        f"规格：{_format_conception_spec_summary(spec)}\n"
        f"已锁定核心地基：\n{json.dumps(foundation, ensure_ascii=False)[:2600]}\n"
        f"{refine_block}\n"
        "请只输出一个合法 JSON 对象（不要 Markdown 代码块、不要解释），结构如下：\n"
        "{\n"
        '  "master_synopsis": "200-320字全书总纲（起承转合清晰，不空洞）",\n'
        '  "core_selling_point": "核心商业爽点与追读期待感",\n'
        '  "volume_roadmap": "全书分卷地图与升级阶梯",\n'
        '  "volume": {\n'
        f'    "title": "第 {vol_no} 卷 简短有力卷名",\n'
        '    "summary": "本卷核心矛盾与主线推进",\n'
        '    "climax_goal": "本卷卷末大高潮与反转爆点",\n'
        '    "beats": [\n'
        '      {"stage": "1. 开局破冰（黄金前3-5章）", "goal": "具体事件与爽点"},\n'
        '      {"stage": "2. 势力交锋（前中段）", "goal": "具体事件与升级"},\n'
        '      {"stage": "3. 绝境反噬（中后段）", "goal": "硬代价爆发与危机"},\n'
        '      {"stage": "4. 卷末大高潮（收束）", "goal": "终极反杀与开新局"}\n'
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
) -> list[dict[str, Any]]:
    templates = [
        ("绝境入局", f"开篇直切高压危机，{hero_name}陷入死局时首次触发「{gf_name}」，当场尝到硬代价却硬生生搏出一线生机。", f"刚躲过第一波杀劫，门外却传来了{antag_name}点名搜查的脚步声。", "生死危局 + 金手指首次兑现"),
        ("借规反制", f"{antag_name}借规则施压逼问，{hero_name}咬牙忍住反噬，利用对方话术与规则字眼漏洞反将一军。", f"逼退对手后，{hero_name}在对方遗落之物里发现了指向旧案的染血线索。", "高智商规则反杀 + 新谜团抛出"),
        ("首战立威", f"危机二次升级，{hero_name}与搭档临时结盟，以精巧布局当众反制{antag_name}的杀招，彻底坐稳立足之地。", "局势刚定，幕后更高层势力的传讯却提前一步落到了案头。", "爽点兑现 + 引出下一阶段危机"),
        ("暗线合流", f"承接上一章尾段悬念，{hero_name}顺藤摸瓜潜入关键场所，与关键搭档拼合出规则背后的隐秘真相。", "正要撤离时，原本死去的旧人竟出现在了通道尽头。", "悬念反转 + 阵营暗涌"),
        ("破局加码", f"{antag_name}恼羞成怒升级封锁，{hero_name}被迫在硬代价临界点冒险加码，抢先夺下决定胜负的核心筹码。", "筹码刚入手，远方钟声骤响——更大的变局提前降临了。", "高风险博弈 + 强断章钩子"),
    ]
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
                    "title": "危机逼近与试探",
                    "goal": f"把{hero_name}推到必须立刻做抉择的压力点，铺垫规则细节。",
                    "location": f"{volume_title}核心现场",
                    "pov": f"{hero_name}（{pov_label}）",
                },
                {
                    "id": f"sc_v33_{num}_2_{uuid.uuid4().hex[:5]}",
                    "title": "反制落子与断章钩子",
                    "goal": f"{hero_name}借助「{gf_name}」与细节漏洞完成破局，并在尾段抛出强悬念。",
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
    sys_prompt = str(cp.get("system_prompt") or preset["system_prompt"]).strip()
    pov_label = str(spec.get("povLabel") or spec.get("pov") or "第三人称限知").strip()
    end_ordinal = start_ordinal + count - 1
    mode_hint = (
        f"这是【黄金开局第 {start_ordinal}–{end_ordinal} 章精修章纲】：首章前 300 字必须直接引爆矛盾，每章必须有明确冲突目标、爽点/压迫节拍与让读者忍不住点下一章的断章钩子！"
        if mode == "opening"
        else f"这是【连载中滚动续出第 {start_ordinal}–{end_ordinal} 章章纲】：必须紧承最近已写正文末尾悬念、已确认设定与未回收伏笔无缝推进，严禁吃设定、严禁推翻已发生事实！"
    )
    refine_block = f"\n作者本轮特别指示：{refinement_note}\n" if refinement_note else ""
    user_prompt = (
        f"{mode_hint}\n\n"
        f"作品：《{title}》｜所属卷：{volume_title}｜目标视角：{pov_label}\n"
        f"请精准输出连续 {count} 章（从第 {start_ordinal} 章到第 {end_ordinal} 章）的可执行章纲与每章 2 个分场施工点。\n\n"
        f"已锁定上下文与依据：\n{context_summary[:4500]}\n"
        f"{refine_block}\n"
        "请只输出一个合法 JSON 对象（不要 Markdown 代码块、不要解释），格式如下：\n"
        "{\n"
        '  "chapters": [\n'
        "    {\n"
        f'      "title": "第 {start_ordinal} 章 简短抓人章名",\n'
        '      "goal": "本章核心冲突与剧情推进目标（具体事件，不写空话）",\n'
        f'      "pov": "视角人物（{pov_label}）",\n'
        '      "conflict_beat": "核心爽点 / 反转 / 压迫节拍（一句话）",\n'
        '      "hook": "章末具体断章钩子（悬念/危机/反转）",\n'
        '      "featured_characters": ["出场核心人物1", "出场核心人物2"],\n'
        '      "scenes": [\n'
        '        {"title": "场景1短名", "goal": "场景推进目标", "location": "具体地点", "pov": "视角"},\n'
        '        {"title": "场景2短名", "goal": "高潮与收束钩子", "location": "具体地点", "pov": "视角"}\n'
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

    handler_cls = service.Handler
    if getattr(handler_cls, "_studio_ext_installed", False):
        return

    orig_do_get = handler_cls.do_GET
    orig_do_post = handler_cls.do_POST
    orig_do_delete = handler_cls.do_DELETE

    @service.scoped_request
    def _handle_studio_get(self: Any) -> None:
        parsed = urlparse(self.path)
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
                    "  SELECT rr.id FROM document_revision rr WHERE rr.document_node_id = n.id "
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
                    return self.send_json(200, {
                        "ok": True,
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
                    spec = data.get("spec") if isinstance(data.get("spec"), Mapping) else {}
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
                        # 滚动续出章纲：从当前项目 SQLite 实时读取蓝图、设定卡、未回收伏笔与最近 3 章正文尾段
                        proj_row = conn.execute(
                            "SELECT p.name AS title, COALESCE(m.genre, '') AS genre, COALESCE(m.summary, '') AS summary "
                            "FROM project p LEFT JOIN app_project_meta m ON m.project_id = p.id WHERE p.id = ?",
                            (pid,),
                        ).fetchone()
                        title = str(data.get("title") or (proj_row["title"] if proj_row else "") or "未命名长篇").strip()[:100]
                        prof_row = conn.execute(
                            "SELECT pov, protagonist FROM app_studio_project_profile WHERE project_id = ?",
                            (pid,),
                        ).fetchone()
                        if prof_row:
                            if prof_row["pov"]:
                                pov_label = str(prof_row["pov"]).strip()
                            if prof_row["protagonist"]:
                                hero_name = str(prof_row["protagonist"]).strip()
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
                        ctx_parts = [
                            f"【全书梗概】{str(bp_obj.get('premise') or (proj_row['summary'] if proj_row else '') or '')[:500]}",
                            f"【当前卷大纲】{volume_title}：{str((target_vol or {}).get('summary') or '')[:600]}",
                            "【已确认设定】\n" + "\n".join(
                                f"- [{rr['kind']}] {rr['canonical_name']}：{str(rr['description'] or '')[:120]}"
                                for rr in rec_rows[:10]
                            ),
                            "【未回收伏笔】\n" + ("\n".join(f"- {pr['text'][:120]}" for pr in plot_rows) or "（暂无）"),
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
                        volume_title = str(vol.get("title") or "第 1 卷 破规立威").strip()
                        context_summary = (
                            f"【锁定核心地基】\n{json.dumps(foundation, ensure_ascii=False)[:2200]}\n\n"
                            f"【锁定总纲与首卷节奏】\n{json.dumps(outline, ensure_ascii=False)[:2200]}"
                        )

                    fallback_chs = _build_offline_chapters(
                        start_ordinal=start_ordinal, count=count, pov_label=pov_label,
                        hero_name=hero_name, antag_name=antag_name, gf_name=gf_name,
                        volume_title=volume_title, recent_hook=recent_hook,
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
                    applied = moyu_prompt_templates.apply_prompt_suite(
                        conn, suite_id, only_action=only_action
                    )
                    conn.commit()
                    return self.send_json(200, applied)

                if parsed.path == "/api/studio/prompt-workshop/restore-all":
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    restored = moyu_prompt_templates.restore_all_builtin_prompts(conn)
                    conn.commit()
                    return self.send_json(200, restored)

                if parsed.path == "/api/studio/prompt-workshop/import":
                    items = data.get("templates")
                    replace_existing = bool(data.get("replace_existing", False))
                    conn.commit()
                    conn.execute("BEGIN IMMEDIATE")
                    imported = moyu_prompt_templates.import_prompt_pack(
                        conn, items, replace_existing=replace_existing
                    )
                    conn.commit()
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
                    conn.execute(
                        "UPDATE app_state_version SET version = version + 1 WHERE project_id = ?",
                        (pid,),
                    )
                    head = conn.execute("SELECT head_revision FROM branch WHERE id = ?", (bid,)).fetchone()[0]
                    service.append_event(conn, pid, "chapters.reordered", {"chapter_ids": chapter_ids}, head)
                    return self.send_json(200, {"chapters": service.chapter_rows(conn)})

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
                    matched_ids = {item["chapter_id"] for item in matches}
                    updated_chapters = 0
                    for ch in selected:
                        if ch["id"] not in matched_ids:
                            continue
                        next_body = str(ch.get("body") or "").replace(find_text, replace_text)
                        next_title = str(ch.get("title") or "")
                        if include_titles:
                            next_title = next_title.replace(find_text, replace_text)
                        if service.update_chapter(conn, ch["id"], {"title": next_title, "body": next_body}):
                            updated_chapters += 1
                    return self.send_json(200, {
                        "preview_only": False,
                        "matches": matches,
                        "updated_chapters": updated_chapters,
                        "total_replacements": total_replacements,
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
                        "SELECT channel, pov, target_chapters, protagonist, tags_json, cover_theme "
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
                        for p in (cx_pre.get("open_plots") or [])[:10]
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
                            open_plots_text=open_plots_txt,
                            consistency_text=cx_findings_txt,
                            voice_guidance=voice_guide_txt,
                        )
                    # 安全打通：现稿全文通过总编签发且无未决人工语义审稿阻断时，同步点亮底栏「审稿：已通过」（不递增 state.version，零 409 风险）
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
                                conn.execute(
                                    "UPDATE app_chapter_meta SET review_status = ?, review_json = ?, reviewed_at = ?, updated_at = ? "
                                    "WHERE chapter_id = ?",
                                    ("passed", service.json_text(rev_payload), checked_at, checked_at, cid_sync),
                                )
                                conn.commit()
                                chapter_review_sync = {
                                    "chapter_id": cid_sync,
                                    "review_status": "passed",
                                    "reviewed_at": checked_at,
                                    "review": rev_payload,
                                }
                        except Exception:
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
                        "SELECT channel, pov, protagonist FROM app_studio_project_profile WHERE project_id = ?",
                        (pid,),
                    ).fetchone()
                    pov_rule = str(chapter_obj.get("pov") or (prof_row["pov"] if prof_row else "") or "严格沿用原稿视角")
                    rec_rows = conn.execute(
                        "SELECT e.kind, e.canonical_name, COALESCE(m.description, '') AS description "
                        "FROM entity e LEFT JOIN app_entity_meta m ON m.entity_id = e.id "
                        "WHERE e.project_id = ? AND e.status != 'archived' LIMIT 16",
                        (pid,),
                    ).fetchall()
                    canon_str = "\n".join(
                        f"- [{r['kind']}] {r['canonical_name']}：{' '.join(str(r['description'] or '').split())[:140]}"
                        for r in rec_rows
                        if r["canonical_name"]
                    ) or "（沿用现有章节设定）"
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
                            "SELECT channel, pov, target_chapters, protagonist, tags_json, cover_theme "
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
                        conn.execute(
                            "INSERT INTO app_studio_project_profile("
                            "  project_id, channel, pov, target_chapters, protagonist, "
                            "  tags_json, cover_theme, updated_at"
                            ") VALUES(?, ?, ?, ?, ?, ?, ?, ?) "
                            "ON CONFLICT(project_id) DO UPDATE SET "
                            "  channel = excluded.channel, pov = excluded.pov, "
                            "  target_chapters = excluded.target_chapters, "
                            "  protagonist = excluded.protagonist, tags_json = excluded.tags_json, "
                            "  cover_theme = excluded.cover_theme, updated_at = excluded.updated_at",
                            (
                                target_pid,
                                next_channel,
                                next_pov,
                                next_target_chapters,
                                next_protagonist,
                                next_tags_json,
                                next_cover_theme,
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
                    conn.execute("DELETE FROM app_model_settings WHERE project_id = ?", (pid,))
                    conn.execute("DELETE FROM app_agent_connection WHERE project_id = ?", (pid,))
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
