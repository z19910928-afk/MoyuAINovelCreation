"""墨屿旗舰创作台后端扩展路由（零表结构变更，兼容 22 项核心字节锁）。"""
from __future__ import annotations

import base64
import io
import json
import re
import sqlite3
import zipfile
from collections.abc import Mapping, Sequence
from typing import Any
from urllib.parse import urlparse
from xml.sax.saxutils import escape as xml_escape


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


def evaluate_editorial_audit(
    text: str,
    *,
    task: str = "continue",
    chapter: Mapping[str, Any] | None = None,
    project_profile: Mapping[str, Any] | None = None,
    records: Sequence[Mapping[str, Any]] | None = None,
    banned_cliches: Sequence[str] | None = None,
    previous_score: int | None = None,
) -> dict[str, Any]:
    """按主流商业小说标准执行「小编初审 + 主编六维终审打分」（零外部模型调用，毫秒出分）。"""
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

    paragraphs = [p.strip().lstrip("\u3000") for p in raw.replace("\r\n", "\n").replace("\r", "\n").split("\n") if p.strip()]
    if not paragraphs:
        paragraphs = [raw]
    net_chars = len(re.sub(r"\s+", "", raw))
    para_lengths = [len(re.sub(r"\s+", "", p)) for p in paragraphs]
    avg_para_len = round(sum(para_lengths) / max(1, len(para_lengths)), 1)
    max_para_len = max(para_lengths) if para_lengths else 0
    is_short_polish = (norm_task == "polish" and net_chars < 180)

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
            "summary": f"命中 {total_cliche_count} 处网文 AI 高频套话（{phrases_str}）",
        })
        junior_issues.append({
            "id": "je-cliche-slop",
            "role": "小编",
            "category": "去AI味",
            "severity": "high" if total_cliche_count >= 3 else "medium",
            "title": f"清除 {total_cliche_count} 处 AI 套话与油腻惯用语",
            "detail": f"检测到 {phrases_str} 等陈词滥调，商业读者极易识别为 AI 腔。",
            "quote": cliche_hits[0]["quote"] if cliche_hits else "",
            "rewrite_directive": f"严禁使用 {phrases_str} 等 AI 套话；改用具体肢体微动作、环境声响或潜台词台词重写这些句子。",
        })
    elif total_cliche_count == 1 or abstract_emotion_hits:
        phrases_str = "、".join(f"「{h['phrase']}」" for h in cliche_hits[:2]) or "抽象情绪直白贴标签"
        junior_checks.append({
            "key": "deslop",
            "label": "去AI味与套话扫描",
            "status": "warn",
            "summary": f"发现少量套话/直白情绪（{phrases_str}），建议顺手打磨",
        })
        junior_issues.append({
            "id": "je-cliche-minor",
            "role": "小编",
            "category": "去AI味",
            "severity": "low",
            "title": f"打磨残留套话（{phrases_str}）",
            "detail": "个别句子偏概括或套路，换成具体感官动作会更像真人老作者。",
            "quote": cliche_hits[0]["quote"] if cliche_hits else "",
            "rewrite_directive": f"替换掉 {phrases_str}，用“展示而非告知”的动作细节表达人物状态。",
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
            "summary": f"设定为「{pov_spec}」，但叙述段完全未出现“我”（疑似写串成第三人称）",
        })
        junior_issues.append({
            "id": "je-pov-first-leak",
            "role": "小编",
            "category": "视角越界",
            "severity": "high",
            "title": f"人称写串：本书设定为「{pov_spec}」，正文未用“我”叙述",
            "detail": "正文引号外叙述缺少第一人称“我”，出现第三人称抽离感。",
            "quote": "",
            "rewrite_directive": f"严格统一为「{pov_spec}」，以“我”的所见所闻所感重写叙述段，禁止跳出“我”的视角偷窥他人内心。",
        })
    elif third_person_required and narr_first_count >= 2:
        junior_checks.append({
            "key": "pov",
            "label": "叙事人称与视角核查",
            "status": "fail",
            "summary": f"设定为「{pov_spec}」，但引号外叙述混入 {narr_first_count} 处第一人称“我”",
        })
        junior_issues.append({
            "id": "je-pov-third-leak",
            "role": "小编",
            "category": "视角越界",
            "severity": "high",
            "title": f"人称串台：设定为「{pov_spec}」，叙述段混入第一人称“我”",
            "detail": f"引号外叙述出现 {narr_first_count} 处“我”，违反第三人称视角规范。",
            "quote": "",
            "rewrite_directive": f"将引号外所有第一人称“我”的叙述修正为「{pov_spec}」，仅保留人物台词内的“我”。",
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
        format_problems.append(f"存在 {max_para_len} 字超长“砖墙段”（手机端建议单段 ≤ 140 字）")
    if unclosed_quotes:
        format_problems.append("中文引号未成对闭合")
    if repeated_starts > 0:
        format_problems.append("连续 3 段以上段首句式雷同")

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
            "title": "优化网文分段呼吸感与标点规范",
            "detail": "；".join(format_problems) + "。",
            "quote": "",
            "rewrite_directive": "按主流手机连载阅读习惯拆分超长段落（每段 2–4 句、对话独立成段），核对所有引号成对闭合，错开连续段首主语。",
        })
    else:
        junior_checks.append({
            "key": "pacing_format",
            "label": "手机端呼吸感与排版",
            "status": "pass",
            "summary": f"共 {len(paragraphs)} 段，均段 {int(round(avg_para_len))} 字，节奏清晰易读",
        })

    je_fail_count = sum(1 for c in junior_checks if c["status"] == "fail")
    je_warn_count = sum(1 for c in junior_checks if c["status"] == "warn")
    je_status = "needs_fix" if je_fail_count > 0 else ("warning" if je_warn_count > 0 else "passed")
    je_summary = (
        f"小编初审亮红灯：发现 {je_fail_count} 项硬伤、{je_warn_count} 项提醒，建议先改再审。"
        if je_fail_count > 0
        else (
            f"小编初审通过（附 {je_warn_count} 项优化建议），已转交主编做商业小说六维打分。"
            if je_warn_count > 0
            else "小编初审全部绿灯：无 AI 套话污染、人称与排版均符合连载规范。"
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

        # 维度 6：章末断章钩子与追读力（15 分）
        has_flat_ending = bool(_EDITORIAL_FLAT_ENDING_RE.search(tail_block))
        has_hook_ending = bool(_EDITORIAL_HOOK_ENDING_RE.search(tail_block))
        if is_short_polish:
            s_hook = 12 + (2 if has_hook_ending else 0) - (5 if has_flat_ending else 0)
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
            {"key": "conflict_drive", "label": "冲突推进与爽点", "score": s_conflict, "max_score": 25, "status": _dim_status(s_conflict, 25),
             "comment": "对抗与事件推力足" if s_conflict >= 20 else "缺乏实质阻碍或博弈翻转，张力偏平"},
            {"key": "character_dialogue", "label": "人物鲜活与潜台词", "score": s_char, "max_score": 20, "status": _dim_status(s_char, 20),
             "comment": "台词有锋芒与动作锚点" if s_char >= 16 else "活人感不足，需增加带潜台词的交锋对话"},
            {"key": "sensory_deslop", "label": "去AI味与五感质感", "score": s_sensory, "max_score": 15, "status": _dim_status(s_sensory, 15),
             "comment": "五感扎实，无明显AI腔" if s_sensory >= 12 else "存在AI套话或抽象情绪，需换具象画面"},
            {"key": "rhythm_density", "label": "节奏密度与呼吸感", "score": s_rhythm, "max_score": 10, "status": _dim_status(s_rhythm, 10),
             "comment": "段长与句式起伏适配手机追读" if s_rhythm >= 8 else "段落偏密或句式偏平，需增强短句节奏"},
            {"key": "ending_hook", "label": "章末断章钩子", "score": s_hook, "max_score": 15, "status": _dim_status(s_hook, 15),
             "comment": "结尾卡点精准有追读欲" if s_hook >= 12 else "收尾偏平/泄气，急需加强悬念卡点"},
        ]

    # 对小编硬伤（如第一人称写串/模型思考污染）给总分做保守封顶，确保绝不会出现“人称写错还给 90 分”
    raw_total = sum(d["score"] for d in dimensions)
    if meta_polluted:
        raw_total = min(raw_total, 52)
    elif je_fail_count > 0:
        raw_total = min(raw_total, 74)
    total_score = max(0, min(100, int(raw_total)))
    grade, grade_label = _grade_for_score(total_score)
    pass_line = 80
    low_score = total_score < pass_line
    severe_low_score = total_score < 70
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

    if severe_low_score:
        verdict_headline = f"🚨 主编退稿预警：综合 {total_score} 分（{grade}级 · {grade_label}），未达主流小说标准！"
        decision_prompt = f"当前综合得分仅 {total_score} 分（低于 80 分主流连载精品线），存在明显短板。建议不要直接采纳，是否立即打回让 AI 按照小编和主编的审核意见重新改正？"
    elif low_score:
        verdict_headline = f"⚠️ 主编提醒：综合 {total_score} 分（{grade}级 · {grade_label}），距主流精品线差 {pass_line - total_score} 分"
        decision_prompt = f"当前综合得分 {total_score} 分（未达 80 分主流连载精品线），要不要打回去让 AI 按小编与主编的审核意见精修一遍？"
    elif recommend_rewrite:
        verdict_headline = f"⚠️ 小编红灯拦截：综合 {total_score} 分，但存在视角/格式硬伤"
        decision_prompt = "虽然正文张力达标，但小编初审发现视角或污染硬伤，建议先打回修正后再采纳。"
    else:
        verdict_headline = f"✅ 主编签发通过：综合 {total_score} 分（{grade}级 · {grade_label}）"
        decision_prompt = f"已达主流商业连载水准（{total_score}/100），可直接比较采纳；若想冲刺更高分，也可勾选锦囊继续打磨。"

    weakest = sorted(dimensions, key=lambda d: d["score"] / max(1, d["max_score"]))[:2]
    strongest = max(dimensions, key=lambda d: d["score"] / max(1, d["max_score"]))
    chief_comment = (
        f"按主流商业连载标准评定 {total_score} 分（{grade}级）。"
        f"亮点在「{strongest['label']}」（{strongest['score']}/{strongest['max_score']}）；"
        + (
            f"主要扣分项在「{weakest[0]['label']}」（{weakest[0]['score']}/{weakest[0]['max_score']}）"
            + (f"与「{weakest[1]['label']}」（{weakest[1]['score']}/{weakest[1]['max_score']}）。" if len(weakest) > 1 and weakest[1]["status"] != "pass" else "。")
            if weakest and weakest[0]["status"] != "pass"
            else "六大维度均衡扎实，具备直接连载追读力。"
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

    return {
        "mode": "planning" if is_planning else "prose",
        "task": norm_task,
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
            "name": "小编初审 · 责编校对",
            "status": je_status,
            "summary": je_summary,
            "checks": junior_checks,
            "cliche_hits": cliche_hits[:12],
            "issues": junior_issues,
        },
        "chief_editor": {
            "name": "主编终审 · 主流商业小说打分",
            "score": total_score,
            "grade": grade,
            "grade_label": grade_label,
            "comment": chief_comment,
            "dimensions": dimensions,
            "issues": chief_issues,
        },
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


def install(service: Any) -> None:
    """以幂等方式把 /api/studio/* 路由挂载到 service.Handler，并同步放开全量上下文配额上限。"""
    from . import moyu_context, moyu_model_connections, moyu_prompt_templates, moyu_provider, moyu_settings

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
        if parsed.path == "/api/studio/model-capabilities":
            try:
                with service.connect() as conn:
                    self._transaction_conn = conn
                    service.ensure_seed(conn)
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
        if parsed.path == "/api/studio/prompt-workshop/catalog":
            try:
                with service.connect() as conn:
                    self._transaction_conn = conn
                    service.ensure_seed(conn)
                    return self.send_json(200, moyu_prompt_templates.prompt_workshop_catalog(conn))
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/prompt-workshop/export":
            try:
                with service.connect() as conn:
                    self._transaction_conn = conn
                    service.ensure_seed(conn)
                    return self.send_json(200, moyu_prompt_templates.export_custom_pack(conn))
            except Exception as exc:
                return self.send_json(500, {"error": str(exc)})
        if parsed.path == "/api/studio/projects/hub":
            try:
                with service.connect() as conn:
                    self._transaction_conn = conn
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
            with service.connect() as conn:
                self._transaction_conn = conn
                service.ensure_seed(conn)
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
            with service.connect() as conn:
                self._transaction_conn = conn
                service.ensure_seed(conn)
                pid = service.project_id()
                bid = service.branch_id()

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

                if parsed.path == "/api/studio/editorial-audit":
                    text = data.get("text")
                    task_name = str(data.get("task") or "continue")
                    chapter_id = data.get("chapter_id")
                    banned_cliches = data.get("banned_cliches")
                    previous_score = data.get("previous_score")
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
                    chapter_dict: dict[str, Any] | None = None
                    if isinstance(chapter_id, str) and chapter_id.strip():
                        for ch in service.chapter_rows(conn):
                            if ch["id"] == chapter_id.strip():
                                chapter_dict = ch
                                break
                    rec_rows = conn.execute(
                        "SELECT canonical_name, aliases_json FROM entity "
                        "WHERE project_id = ? AND status != 'archived' LIMIT 80",
                        (pid,),
                    ).fetchall()
                    records_list: list[dict[str, Any]] = []
                    for rrow in rec_rows:
                        records_list.append({
                            "name": rrow["canonical_name"],
                            "aliases": _decode_tags_json(rrow["aliases_json"]),
                        })
                    audit = evaluate_editorial_audit(
                        text,
                        task=task_name,
                        chapter=chapter_dict,
                        project_profile=profile_dict,
                        records=records_list,
                        banned_cliches=banned_cliches,
                        previous_score=previous_score,
                    )
                    return self.send_json(200, {"ok": True, "audit": audit})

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
            with service.connect() as conn:
                self._transaction_conn = conn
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
