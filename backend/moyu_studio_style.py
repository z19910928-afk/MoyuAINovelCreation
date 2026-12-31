"""墨屿 · 平台 × 题材 × 流派专属文风库与网文「人味儿」去 AI 味双层引擎。

设计原则（100% 面向长篇网文原创工程实现）：
1. 解决 DeepSeek 等模型写网文发呆的四大根因：
   - 低温复读（默认 0.65 压死创意）→ 按流派与任务自动分档采样温度（续写 1.15–1.30，润色 0.85–0.95，大纲/审稿/工具保持低温稳健）；
   - 拍电报碎句轰炸（平均 20 字切碎一段）→ 明确长短句交替呼吸 + 原创 140–180 字白描微样片 few-shot 示范；
   - 跨题材模板口号轰炸 → 按「目标网站 × 小说题材 × 作者所选流派」精准切换专属笔法，绝不把系统弹幕硬套进武侠/历史/晋江；
   - 改稿越磨越假 → 区分「写前新写纪律」与「改稿克制纪律 + 六类 AI 腔事后扫雷」。
2. 零版权隐患：全部流派规则、白描微样片与检测逻辑均为墨屿面向中文长篇网文独立原创。
"""
from __future__ import annotations

import re
from typing import Any, Mapping


PLATFORM_META: list[dict[str, str]] = [
    {"id": "fanqie", "label": "番茄小说", "icon": "🍅", "tagline": "免费信息流 + 听书顺耳 · 节奏明快有烟火"},
    {"id": "qidian", "label": "起点中文网", "icon": "📘", "tagline": "付费长线精品 · 重逻辑质感与名家流派"},
    {"id": "jinjiang", "label": "晋江文学城", "icon": "🌸", "tagline": "女性向高口碑 · 重人设张力与潜台词留白"},
    {"id": "qimao", "label": "七猫免费", "icon": "🐱", "tagline": "强代入长连载 · 通俗顺口情绪到位"},
    {"id": "feilu", "label": "飞卢脑洞", "icon": "⚡", "tagline": "极速高概念 · 开局直给脑洞拉满"},
    {"id": "general", "label": "通用 / 实体", "icon": "✒️", "tagline": "克制白描与纯个人样稿仿写"},
]


CORE_AI_CLICHES: tuple[str, ...] = (
    "嘴角勾起一抹", "眼神微眯", "空气仿佛凝固", "修长的手指", "眼底闪过一丝",
    "不易察觉的", "心中暗道", "宛如雕塑",
    "莫名的情绪", "低沉而富有磁性", "嘴角微微上扬", "瞳孔骤缩", "浑身一震",
    "泛起一丝涟漪", "空气中弥漫着", "宛如实质", "划破寂静", "目光如炬",
    "仿佛要将人看穿", "一丝若有若无", "内心掀起惊涛骇浪", "冷笑一声",
    "淡淡地说", "缓缓开口", "声音不大却", "令人毛骨悚然", "恐怖如斯",
)

DEEPSEEK_TICS: tuple[str, ...] = (
    "没说话", "没有说话", "半晌", "缓缓", "淡淡", "微微", "顿了顿", "静了", "没动",
)


STYLE_PRESETS: list[dict[str, Any]] = [
    {
        "id": "qidian_yan_huo_jianghu",
        "name": "烟火写实江湖派",
        "badge": "武侠 / 诸天 / 草根长生首推",
        "platform": "qidian",
        "platforms": ["qidian", "fanqie", "qimao", "general"],
        "genres": ["诸天无限", "武侠", "历史", "传统武侠", "民国", "年代", "草根"],
        "keywords": ["江湖", "剑法", "内力", "长生", "刀", "侠", "市井", "客栈", "镖局", "茶肆", "衙门", "武馆"],
        "master_vibe": "偏经典底层烟火 × 实体写实武侠（白描见骨、忍中带狠）",
        "summary": "写活柴米油盐和筋骨痛感：主角有血有肉、有小算盘，动作落到实处，绝不切碎拍电报。",
        "recommended_temperature": 1.22,
        "polish_temperature": 0.90,
        "frequency_penalty": 0.16,
        "rhythm_rule": "叙事与动作段控制在 45–110 字，把环境声响、顺手小动作和人物心眼揉进同一段；对话与惊变落点用 15–35 字短段收紧。严禁连续 3 段以上写 ≤15 字的碎句拍电报，严禁把交手拆成「第一掌…第二掌…第三掌…」报幕体。",
        "craft_rules": [
            "视角死死贴在主角肉身处境里：疼是真疼、风雪割脸、手里拎着几斤铁就按几斤使劲，不说上帝视角总结。",
            "台词带江湖市井气与潜台词：装怂时顺手干活、打圆场，亮狠时不多废话，让旁人反应替主角抬轿。",
            "打斗写力学、借势与破绽：用脚步踩实、腕骨受力、器物刮擦写实感，绝不用「不是快，是刁」这类装酷否定句。",
        ],
        "mini_sample": (
            "码头的风裹着江水腥气往领子里灌，周掌柜蹲在茶棚门槛边拨拉算盘，指节冻得发红却一声没吭。他耳朵尖，早听见巷口那两双铁掌钉靴踩碎薄冰的脆响，"
            "由远及近，硬生生停在茶摊前三步。\n"
            "“老周，前儿寄存在你柜上的那口木匣呢？”领头汉子拿刀背敲了敲茶桌沿，震得粗瓷碗里的残茶晃出半圈水。\n"
            "周掌柜这才慢吞吞站直腰，拿袖口揩净铜算盘上的水渍，咧嘴赔了个混着哈气的笑：“官爷说笑了，小店日进斗茶不过三十文，"
            "哪接得住那等贵重物事？您要不嫌冷，我先给几位烫壶老姜茶暖暖手。”"
        ),
        "extra_banned": ["不是快，是刁", "不进不退", "不快不慢", "血色一寸一寸褪下去"],
    },
    {
        "id": "qidian_gou_dao_humor",
        "name": "稳健苟道轻谐派",
        "badge": "苟道修仙 / 长生老六",
        "platform": "qidian",
        "platforms": ["qidian", "fanqie", "qimao"],
        "genres": ["仙侠", "修仙", "诸天无限", "玄幻", "系统", "长生"],
        "keywords": ["苟", "稳健", "长生", "师兄", "阵法", "丹药", "老六", "宗门", "修行"],
        "master_vibe": "偏《我师兄实在太稳健了》式外怂内稳、行动反差轻喜剧",
        "summary": "表面客气懂礼、暗地连埋三层后手，吐槽长在人物实打实的谨慎习惯里，好笑而不油腻。",
        "recommended_temperature": 1.25,
        "polish_temperature": 0.90,
        "frequency_penalty": 0.16,
        "rhythm_rule": "叙事段 45–100 字，把主角心里盘算的利弊账与手上不动声色的稳妥操作连着写；反转抖包袱处用短句干脆收尾，长短错落不碎切。",
        "craft_rules": [
            "幽默来自“话很客气、手很毒辣”的行动反差，绝不靠现代网络烂梗硬搞笑。",
            "主角算账具体到资源、退路和暴露风险，像个精明过日子的老手，绝不无脑莽撞。",
            "配角各有小算盘与体面，被主角顺手坑了还觉得自己占了便宜，爽感自然高级。",
        ],
        "mini_sample": (
            "许三槐嘴上连声道谢，接过师叔递来的那瓶上品凝气丹时双手捧得比接圣旨还稳，转身回了小院却立马把丹瓶倒扣在青砖上，"
            "拿根银针挑开最底下那粒，嗅见一股淡苦杏仁味儿，这才叹了口气，从床板底下摸出个贴着「礼尚往来」的瓷罐装进去。\n"
            "“我就知道，天上掉下来的丹药，十颗里头有九颗带鱼钩。”他拍拍手上的药粉，反手给门外又多贴了两张隔音符，"
            "心里记下把下个月送给赵执事的回礼单子改成最便宜的清火茶。"
        ),
        "extra_banned": ["恐怖如斯", "此子断不可留", "天骄"],
    },
    {
        "id": "qidian_guimi_world",
        "name": "诡秘考据悬疑派",
        "badge": "西幻蒸汽 / 诡秘规则",
        "platform": "qidian",
        "platforms": ["qidian", "general"],
        "genres": ["奇幻", "玄幻", "悬疑", "科幻", "规则怪谈", "克苏鲁"],
        "keywords": ["序列", "仪式", "蒸汽", "教会", "密室", "封印", "线索", "怪谈", "侦探"],
        "master_vibe": "偏《诡秘之主》式考据质感、冷峻克制、信息差智斗",
        "summary": "重世界观器物细节与公平线索推演，用日常秩序里的微小错位制造寒意，逻辑严密不水字。",
        "recommended_temperature": 1.15,
        "polish_temperature": 0.85,
        "frequency_penalty": 0.14,
        "rhythm_rule": "观察与推理段 55–120 字，完整呈现物证细节与逻辑链；异常暴露瞬间切 15–30 字短段停顿，形成张弛反差。",
        "craft_rules": [
            "用具体器物、货币、气味、光线比例立住世界质感，绝不用「令人毛骨悚然」「一股莫名寒意」替代描写。",
            "推理过程紧扣已知线索与规则漏洞，让读者跟着主角一起算出破局法，绝不凭空灵感开挂。",
            "人物克制体面，越危险说话越稳，对话字面礼貌、底下步步试探。",
        ],
        "mini_sample": (
            "煤气灯的玻璃罩蒙了一层淡黄油垢，把长桌上的铜天平照得发暗。周明远没有急着翻开那本羊皮账册，而是先把怀表掏出来压在桌角，"
            "听着秒针咔嗒走了七下，才注意到账册右侧的火漆印虽然完整，边缘却沾着一点潮湿的蓝灰泥。这间阁楼三天前才换过铅皮屋顶，"
            "屋里根本没有能蹭出这种泥的地方。\n"
            "“房东太太说昨晚一直锁着门。”他抬起眼，目光越过茶杯腾起的热气落在对面那位年轻警官的皮鞋跟上，“可先生，您鞋边这抹灰，倒是新鲜得很。”"
        ),
        "extra_banned": ["令人毛骨悚然", "脊背发凉", "一股说不出的诡异", "心跳如擂鼓"],
    },
    {
        "id": "qidian_qunxiang_epic",
        "name": "苍凉群像权谋派",
        "badge": "历史权谋 / 家族史诗",
        "platform": "qidian",
        "platforms": ["qidian", "general"],
        "genres": ["历史", "仙侠", "玄幻", "军事", "权谋", "家族"],
        "keywords": ["朝堂", "世家", "族长", "军饷", "边关", "太守", "宗族", "王朝", "谋略"],
        "master_vibe": "偏猫腻 / 历史白金式草蛇灰线、人物风骨与利益棋盘",
        "summary": "群像个个有私心也有底线，权谋落在粮草、税赋、名分与人事上，文笔沉稳克制而不端架子。",
        "recommended_temperature": 1.20,
        "polish_temperature": 0.88,
        "frequency_penalty": 0.15,
        "rhythm_rule": "铺陈局势与人物群像用 60–120 字饱满段落，交锋点破处落 15–35 字利落短句，忌碎切、忌端着写矫情金句。",
        "craft_rules": [
            "权谋冲突落在具体利益账（田亩、盐引、兵权、宗族香火），让每方立场的算盘都经得起推敲。",
            "配角不是陪衬背景板，小人物也有怕死、护短和体面，一句话就能立住脾气。",
            "克制议论和抒情：把悲凉或威势埋在一次斟茶、一道折子、一阵晚风里，让读者自己品出来。",
        ],
        "mini_sample": (
            "户房递上来的黄册厚得能垫桌脚，沈大人只翻了头三页，手指便在「今岁秋粮实收」那一行停住，没拍案，也没斥责底下跪着的县丞，"
            "只拿指节顶开茶盖，吹了吹浮在面上的粗茶梗。\n"
            "“去岁大旱，北乡颗粒无收，县里的册子上写着减免三成；今年风调雨顺，怎么粮仓里反倒比去年少了四百石？”他喝了口温茶，"
            "声音平得像在问午饭吃什么，“刘县丞，你在这位子上坐了十二年，替本官算算，这四百石粮食是长腿跑了，还是掉进谁家地窖里发芽了？”"
        ),
        "extra_banned": ["深厚底蕴", "波谲云诡", "命运的齿轮", "棋盘之上"],
    },
    {
        "id": "qidian_rexue_combat",
        "name": "硬核燃战升级派",
        "badge": "起点玄幻 / 高武仙侠",
        "platform": "qidian",
        "platforms": ["qidian", "fanqie", "feilu"],
        "genres": ["玄幻", "高武", "仙侠", "科幻", "末世", "升级"],
        "keywords": ["突破", "战力", "秘境", "灵气", "肉身", "刀意", "战阵", "异兽", "觉醒"],
        "master_vibe": "偏起点传统燃战白金（物理分镜、硬核代价、破境实感）",
        "summary": "打斗讲究距离、重心、地形与底牌博弈，破境写出筋骨淬炼的痛感与蜕变，拒绝空喊数值。",
        "recommended_temperature": 1.20,
        "polish_temperature": 0.88,
        "frequency_penalty": 0.15,
        "rhythm_rule": "战前蓄势与招式交互用 45–100 字连贯分镜段落，杀招碰撞与胜负揭晓处切 15–30 字干脆短段，严禁「第一招/第二招」机械计数。",
        "craft_rules": [
            "用地形碎裂、气浪逼退、虎口崩裂、真气枯竭来呈现实力差，严禁「恐怖如斯」「毁天灭地」空喊。",
            "每次越级翻盘必须交待清楚借了什么巧劲、付了什么实在代价，让读者觉得赢得硬气。",
            "战斗间隙穿插对手神色微变与筹码权衡，让打斗不只是挥拳而是生死博弈。",
        ],
        "mini_sample": (
            "黑铁长枪还没戳到胸口，凌厉的枪风已经把林骁额前碎发压贴在脑门上。身后三步就是断崖，退了便成活靶，他干脆左脚狠狠碾进碎石里，"
            "借着膝盖一沉的拧劲，硬顶着枪杆侧斜着撞进对方怀里。肋下衣衫被枪缨划出一道血口，火辣辣地烧，"
            "可他左手已经抢先一步死死扣住了枪杆中段那截磨白的木纹。\n"
            "“换招太慢了。”林骁喘着粗气，虎口震得发麻，右手短刀却贴着枪杆斜抹上去，火星子在两人鼻尖前炸成一片。"
        ),
        "extra_banned": ["恐怖如斯", "毁天灭地", "宛如实质的杀意", "倒吸一口凉气"],
    },
    {
        "id": "fanqie_shuang_real",
        "name": "番茄烟火快爽派",
        "badge": "番茄 / 七猫高完读首推",
        "platform": "fanqie",
        "platforms": ["fanqie", "qimao", "qidian"],
        "genres": ["都市", "年代", "诸天无限", "玄幻", "乡村", "重生", "职场"],
        "keywords": ["番茄", "年代", "重生", "搞钱", "逆袭", "创业", "赶山", "渔村", "四合院"],
        "master_vibe": "偏番茄巅峰榜高口碑写实快爽（大白话顺耳、有烟火不拍电报）",
        "summary": "保住番茄的快节奏、听书顺耳和爽点实利，但彻底根除“20字切碎拍电报”和“系统弹幕流水账”。",
        "recommended_temperature": 1.25,
        "polish_temperature": 0.90,
        "frequency_penalty": 0.16,
        "rhythm_rule": "以 35–85 字流畅口语段为主，人物对话独立成段且带生活语气；绝不连着写一串 10 字碎段拍电报，让听书朗读自然连贯像真人讲故事。",
        "craft_rules": [
            "开篇直接进具体矛盾或实在利益账（钱、活计、面子、机缘），少废话铺垫，但每个场景要有接地气的生活细节。",
            "反击和收获干脆痛快，账算得明明白白，紧贴本书真实题材，绝不胡乱硬套都市神豪/直播/系统弹幕。",
            "人物说话像身边活人：带点脾气、口头禅和顾忌，旁人反应层次自然，绝不千篇一律「全场死寂、下巴掉地上」。",
        ],
        "mini_sample": (
            "供销社门口那杆老铁秤晃了两下，秤砣还没稳，二赖子就已经把手里那捆干蘑菇往前一推，嘴里嚷嚷着：“三斤二两，少一分钱我今儿都不挪窝！”\n"
            "周建国懒得跟他吵，伸手在竹筐底下一托，指头缝里立马蹭出一把湿乎乎的黄泥沙，当着排在后头七八个街坊的面往水泥台上一抖，"
            "啪嗒掉下来两块裹着泥的鹅卵石。\n"
            "“二赖子，山上的蘑菇长石子儿这事儿我头回见，”周建国把秤杆往怀里一收，笑呵呵地看着旁边已经围过来的大婶们，"
            "“要不你先去水龙头底下冲两遍，冲干净了，哪怕只有八两，我也按头等货的价现结给你。”"
        ),
        "extra_banned": ["全场死寂", "倒吸一口凉气", "下巴惊掉一地", "空气仿佛凝固"],
    },
    {
        "id": "fanqie_naodong_fun",
        "name": "番茄脑洞吐槽轻喜剧派",
        "badge": "脑洞 / 迪化 / 轻松日常",
        "platform": "fanqie",
        "platforms": ["fanqie", "feilu", "qimao"],
        "genres": ["脑洞", "都市脑洞", "系统", "迪化", "轻小说", "都市日常", "玄幻脑洞"],
        "keywords": ["脑洞", "系统", "迪化", "吐槽", "搞笑", "日常", "开局", "词条", "神豪"],
        "master_vibe": "偏番茄高人气脑洞轻喜剧（活人吐槽、梗长在情景里不尴尬）",
        "summary": "节奏轻快、脑洞反差密集，人物吐槽像真朋友聊天，靠错位误解和离谱实利制造笑点与爽点。",
        "recommended_temperature": 1.30,
        "polish_temperature": 0.92,
        "frequency_penalty": 0.18,
        "rhythm_rule": "叙事与吐槽段 30–80 字，对话接梗轻快，留白干脆，忌每句话都强行换行装酷、忌复读网络过气烂梗。",
        "craft_rules": [
            "笑点来自脑洞规则和常人逻辑的真实碰撞，主角心理活动鲜活自然，绝不干巴巴报系统说明书。",
            "迪化/反差爽感要给足“对方自己脑补出合理逻辑”的细节，让人看了会心一笑而不是觉得反派智障。",
            "保持松弛感与人味儿，连金手指或反派都有自己的小脾气和生活细节。",
        ],
        "mini_sample": (
            "方浩盯着手机屏幕上刚弹出来的到账短信，数了三遍零，确认自己不是熬夜熬出散光，才慢悠悠把泡面叉子插回桶盖上。\n"
            "“合着我辛辛苦苦给甲方改了八版方案换来一句「再找找感觉」，刚才随手把隔壁大爷走丢的橘猫从空调外机上抱下来，倒值五万？”"
            "他叹了口气，低头看了眼正蹲在拖鞋上舔毛的胖橘，“猫兄，商量个事儿，明天你还想往哪栋楼的窗台爬，提前微信发个定位行不？”"
        ),
        "extra_banned": ["卧槽无情", "全场石化", "彻底破防了", "直接懵逼"],
    },
    {
        "id": "fanqie_minsu_thriller",
        "name": "民俗诡异智斗快节奏派",
        "badge": "规则怪谈 / 民俗智斗",
        "platform": "fanqie",
        "platforms": ["fanqie", "qidian", "qimao"],
        "genres": ["悬疑", "灵异", "规则怪谈", "民俗", "无限流", "惊悚"],
        "keywords": ["规则", "民俗", "纸人", "守村", "诡异", "副本", "回档", "推理", "十日"],
        "master_vibe": "偏《十日终焉》/ 中式民俗智斗（异常直给、冷静博弈、反转狠）",
        "summary": "用贴地气的中式生活细节衬出冷意，不靠吓人形容词水字数，紧扣规则漏洞与人性博弈推进。",
        "recommended_temperature": 1.15,
        "polish_temperature": 0.85,
        "frequency_penalty": 0.14,
        "rhythm_rule": "场景细节与规则推演 40–95 字讲透，突发异常和反转处切 12–30 字冷峻短句，忌整章全是碎短句。",
        "craft_rules": [
            "恐怖感藏在“哪里不对劲却一时说不上来”的日常错位里（多出来的一双碗筷、早敲了一刻的更鼓），严禁替读者喊害怕。",
            "主角每一步试探都带着明确算计和退路，靠套话、验证规则边界和利用他人私心破局。",
            "中式民俗用词质朴自然，有乡村老宅/县城旧街的真实气味与声响。",
        ],
        "mini_sample": (
            "灵棚外头的白纸灯笼被穿堂风吹得一晃一晃，照得院子里那张八仙桌半明半暗。赵铁生坐下来时特意数了一眼，"
            "守夜的连他一共五个活人，桌上摆的粗瓷碗却整整齐齐码着六只，最靠里那只碗沿上还挂着半圈没散尽的米汤热气。\n"
            "没人提这事儿，坐在对面的三叔公只顾着低头剥花生，壳碎得极轻。赵铁生端起自己面前那碗凉茶抿了一口，不动声色把脚跟往门坎方向收了回来："
            "“三叔公，村里规矩，头七这顿饭，多出来的那副碗筷，是该先动，还是等鸡叫了再撤？”"
        ),
        "extra_banned": ["毛骨悚然", "寒意直冲天灵盖", "空气仿佛凝固", "一股诡异的气息"],
    },
    {
        "id": "jinjiang_subtext",
        "name": "晋江克制推拉群像派",
        "badge": "古言 / 现言 / 高张力推拉",
        "platform": "jinjiang",
        "platforms": ["jinjiang", "general"],
        "genres": ["古言", "现言", "言情", "悬疑言情", "救赎", "权谋言情", "女频"],
        "keywords": ["晋江", "古言", "现言", "宿命", "拉扯", "暗恋", "世子", "破镜重圆", "群像"],
        "master_vibe": "偏晋江高收藏口碑作者（潜台词拉扯、器物寄情、清醒不油腻）",
        "summary": "把心动、防备、偏爱藏进称呼变化、半句停顿与器物细节里，主角清醒有主见，彻底告别工业糖精。",
        "recommended_temperature": 1.20,
        "polish_temperature": 0.88,
        "frequency_penalty": 0.15,
        "rhythm_rule": "动作氛围与心绪暗涌用 45–105 字细腻呼吸段，对话试探与留白处用 15–35 字轻落，保留节奏弹性与余韵。",
        "craft_rules": [
            "感情线必须长在具体处境、立场错位或共同破局的事件里，绝不脱离剧情空发糖。",
            "人物说话留三分余地，用视线错开、手势停顿、旧物归还等具体细节传情，严禁旁白直白宣布「她动心了」。",
            "主角与配角皆有自尊与私心，严禁油腻霸总说教、无脑雌竞与浮夸宠溺套话。",
        ],
        "mini_sample": (
            "廊下积雨顺着瓦当落进石槽，滴滴答答响得人心烦。江清宁把那柄修好的油纸伞递过去时，指尖刻意避开了他的手背，"
            "只捏着伞柄最下头那截凉竹：“大人公务繁忙，这伞既已还清，日后便不必再劳烦管事往西院跑一趟了。”\n"
            "梁恪没立刻接，垂眼看着伞骨上新缠的那圈素白丝线，那是她平日里拿来系药囊的线，绕得极齐，尾端还打了个死结。"
            "停了停，他才伸手握住伞柄，替她把垂落的袖口避开檐边飘进来的雨丝：“西院墙根潮，江姑娘的旧伤，还是少淋雨的好。”"
        ),
        "extra_banned": ["嘴角勾起一抹宠溺的笑", "心里涌起一股暖流", "心尖一颤", "低沉而富有磁性"],
    },
    {
        "id": "jinjiang_light_sweet",
        "name": "晋江灵动群像甜爽派",
        "badge": "穿书 / 种田 / 轻松女频",
        "platform": "jinjiang",
        "platforms": ["jinjiang", "fanqie", "qimao"],
        "genres": ["穿书", "种田", "娱乐圈", "甜文", "美食", "女频", "日常"],
        "keywords": ["种田", "美食", "穿书", "娱乐圈", "沙雕", "养崽", "甜爽", "小生意"],
        "master_vibe": "偏晋江轻喜剧甜爽群像（口语灵动、生活气足、事业感情双在线）",
        "summary": "文字轻盈有活人毛边，写吃穿用度、小生意和日常拌嘴格外香甜鲜活，轻松上头不尬甜。",
        "recommended_temperature": 1.25,
        "polish_temperature": 0.90,
        "frequency_penalty": 0.16,
        "rhythm_rule": "日常描写 40–90 字鲜活流畅，拌嘴对话自然接茬，保留生活化语气词，不端架子也不碎切。",
        "craft_rules": [
            "生活细节要具体可感（食材火候、账本收支、衣料手感），让人读着觉得日子过得热气腾腾。",
            "主角心态通透带点小机灵，遇到刁难不内耗、顺手化解，顺便赚银子/涨口碑。",
            "双人互动有来有往、自然护短，甜味藏在顺手递来的热汤和不动声色的撑腰里。",
        ],
        "mini_sample": (
            "许小满把刚出锅的葱油饼往油纸里一折，烫得指尖直缩，还不忘给站在摊子边上等了半刻钟的梁三少多添了一筷子萝卜干。\n"
            "“别用那种眼神看我，”她拿围裙擦了擦鼻尖上的面粉，笑得见牙不见眼，“今儿排队的街坊多，这最后一张饼可是我留给自己垫肚子的，"
            "分你一半已经够意思了。要嫌弃路边摊没个雅座，前头酒楼的二楼还空着呢。”\n"
            "梁三少哼了一声，嘴上嫌油纸糙手，人却很诚实地咬了一大口，嚼着嚼着连原本皱成川字的眉头都松开了。"
        ),
        "extra_banned": ["工业糖精", "眼中满是宠溺", "低笑出声", "莫名的悸动"],
    },
    {
        "id": "literary_grounded",
        "name": "克制白描实体派",
        "badge": "现实 / 实体出版 / 深度叙事",
        "platform": "general",
        "platforms": ["general", "qidian", "jinjiang"],
        "genres": ["现实", "悬疑", "科幻", "都市", "轻小说", "文学"],
        "keywords": ["现实", "实体", "短篇", "公路", "纪实", "心理", "白描"],
        "master_vibe": "偏写实白描实体小说（事说完就停、不拔高、极强生活质地）",
        "summary": "把事情和人的表情动作原原本本写出来，不强行升华、不堆砌修辞，靠准确和克制打动人。",
        "recommended_temperature": 1.15,
        "polish_temperature": 0.85,
        "frequency_penalty": 0.14,
        "rhythm_rule": "顺着叙述气息自然分段（50–130 字与 15–35 字交替），事实说完即止，绝不在段尾加感悟升华句。",
        "craft_rules": [
            "白描为先：用准确的动词、具体物件和人物动作说话，删掉多余的形容词和副词。",
            "允许人物有说不清的犹豫、小私心与不完美，绝不把角色写成立场扁平的传声筒。",
            "段尾落在具体画面或一句平常话上，把情绪留给读者自己生出来。",
        ],
        "mini_sample": (
            "老周把修表灯往左挪过一点，镊子尖夹着那枚发黄的游丝在灯下停了很久，直到窗外最后一班公交车嗡嗡地拐过路口，才轻轻放回表盘里。"
            "桌角那碗面早就坨成一团，葱花浮在凝固的油面上。\n"
            "“明儿一早来取吧，”他头也没抬，摘下放大镜揉了揉发酸的眉心，“这老表停了七年，里头全是陈油，急不得。”"
        ),
        "extra_banned": ["岁月静好", "命运的馈赠", "折射出", "彰显了", "不禁陷入沉思"],
    },
    {
        "id": "custom_sample_only",
        "name": "纯个人样稿仿写",
        "badge": "100% 跟随作者代表作",
        "platform": "general",
        "platforms": ["fanqie", "qidian", "jinjiang", "qimao", "feilu", "general"],
        "genres": [],
        "keywords": [],
        "master_vibe": "不套任何预设流派，完全以你粘贴的个人文风样稿为准",
        "summary": "适合已有鲜明个人笔法的作者：只保留底层去 AI 味护栏，其余句式与节奏 100% 模仿你的样稿。",
        "recommended_temperature": 1.20,
        "polish_temperature": 0.88,
        "frequency_penalty": 0.15,
        "rhythm_rule": "严格贴合上方作者个人文风样稿的句长、段落呼吸与用词习惯，不擅自改成平台套路。",
        "craft_rules": [
            "以作者样稿的视角温度、叙述密度和口语比例为唯一准绳。",
            "严禁引入样本里没有的 AI 套话、否定排比和拍电报碎句轰炸。",
        ],
        "mini_sample": "",
        "extra_banned": [],
    },
]

STYLE_PRESET_BY_ID: dict[str, dict[str, Any]] = {p["id"]: p for p in STYLE_PRESETS}


def get_style_preset(preset_id: str | None) -> dict[str, Any] | None:
    key = str(preset_id or "").strip()
    return STYLE_PRESET_BY_ID.get(key)


def recommend_style_preset(
    *,
    platform: str = "",
    genre: str = "",
    channel: str = "",
    summary: str = "",
    tags: list[str] | None = None,
) -> dict[str, Any]:
    """按目标平台 × 题材 × 作品关键词自动推荐最贴合的专属流派（绝不乱跨频）。"""
    plat = str(platform or "").strip().lower()
    g = str(genre or "").strip()
    ch = str(channel or "").strip()
    ch_l = ch.lower()
    blob = f"{g} {ch} {summary} {' '.join(tags or [])}"

    is_female = (
        ch_l == "female"
        or ("女频" in ch)
        or ("女" in ch and "男" not in ch)
        or plat == "jinjiang"
        or any(k in g for k in ("古言", "现言", "言情", "甜文", "穿书", "种田", "读心团宠", "快穿攻略", "女强", "悬疑救赎", "星际幻想", "青春职场", "年代致富"))
    )
    if is_female:
        if any(k in blob for k in ("种田", "美食", "穿书", "娱乐圈", "沙雕", "养崽", "甜爽", "轻松", "团宠", "致富", "快穿")):
            return STYLE_PRESET_BY_ID["jinjiang_light_sweet"]
        return STYLE_PRESET_BY_ID["jinjiang_subtext"]

    # 诡异/悬疑/规则类优先按平台细化
    if any(k in blob for k in ("诡异", "规则怪谈", "民俗", "灵异", "十日", "惊悚", "诡道克系", "克系")):
        if plat in {"fanqie", "qimao", "feilu"}:
            return STYLE_PRESET_BY_ID["fanqie_minsu_thriller"]
        return STYLE_PRESET_BY_ID["qidian_guimi_world"]
    if any(k in blob for k in ("悬疑", "克苏鲁", "诡秘", "蒸汽", "序列", "推理", "侦探")):
        return STYLE_PRESET_BY_ID["qidian_guimi_world"]

    # 武侠/江湖/底层长生/诸天影视武侠 → 烟火写实江湖派（即使平台选番茄，武侠底子也最怕被番茄系统口号写呆！）
    if any(k in blob for k in ("武侠", "江湖", "华山", "剑法", "内力", "刀法", "烧火", "后厨", "笑傲", "侠客")):
        return STYLE_PRESET_BY_ID["qidian_yan_huo_jianghu"]

    # 苟道/稳健/轻喜剧修仙
    if any(k in blob for k in ("苟道", "稳健", "老六", "师兄", "苟住")) and any(k in blob for k in ("修仙", "仙侠", "玄幻", "长生")):
        return STYLE_PRESET_BY_ID["qidian_gou_dao_humor"]

    # 历史/权谋/家族
    if any(k in blob for k in ("历史", "权谋", "朝堂", "王朝", "世家", "三国", "大明", "大唐", "家族")):
        return STYLE_PRESET_BY_ID["qidian_qunxiang_epic"]

    # 轻小说 / 二次元 / 学院吐槽
    if any(k in blob for k in ("轻小说", "二次元", "日轻", "学院异能", "吐槽轻喜")):
        return STYLE_PRESET_BY_ID["fanqie_naodong_fun"]

    # 高武 / 末世 / 机甲硬核燃战（即使发在番茄也优先物理分镜战斗流）
    if any(k in blob for k in ("高武", "末世", "异兽", "机甲", "星际战舰")) and "搞笑" not in blob and "脑洞" not in blob:
        return STYLE_PRESET_BY_ID["qidian_rexue_combat"]

    # 番茄 / 七猫 / 飞卢平台
    if plat in {"fanqie", "qimao", "feilu"}:
        if any(k in blob for k in ("脑洞", "系统", "迪化", "吐槽", "搞笑", "神豪", "日常")):
            return STYLE_PRESET_BY_ID["fanqie_naodong_fun"]
        return STYLE_PRESET_BY_ID["fanqie_shuang_real"]

    # 起点男频玄幻/仙侠/升级/科幻
    if any(k in blob for k in ("玄幻", "仙侠", "高武", "升级", "诸天", "末世", "科幻")):
        return STYLE_PRESET_BY_ID["qidian_rexue_combat"]

    # 起点/通用都市商战/重生/年代生活流
    if any(k in blob for k in ("都市", "商战", "职场", "重生", "年代", "创业", "赶山")):
        return STYLE_PRESET_BY_ID["fanqie_shuang_real"]

    return STYLE_PRESET_BY_ID["literary_grounded"]


def preset_paragraph_bounds(preset: Mapping[str, Any] | None) -> dict[str, Any]:
    """返回指定流派的健康段长与风格标尺，供审稿与去 AI 味体检对齐，避免错杀白描/历史厚段。"""
    pid = str((preset or {}).get("id") or "")
    if pid in {"literary_grounded", "qidian_qunxiang_epic", "qidian_guimi_world"}:
        return {
            "ideal_avg_min": 38,
            "ideal_avg_max": 135,
            "warn_max_para": 230,
            "fail_max_para": 320,
            "restrained_prose": True,
        }
    if pid in {"qidian_yan_huo_jianghu", "jinjiang_subtext", "qidian_rexue_combat", "qidian_gou_dao_humor"}:
        return {
            "ideal_avg_min": 34,
            "ideal_avg_max": 120,
            "warn_max_para": 200,
            "fail_max_para": 280,
            "restrained_prose": pid in {"qidian_yan_huo_jianghu", "jinjiang_subtext"},
        }
    return {
        "ideal_avg_min": 30,
        "ideal_avg_max": 100,
        "warn_max_para": 175,
        "fail_max_para": 250,
        "restrained_prose": False,
    }


def resolve_effective_preset(
    voice_profile: Mapping[str, Any] | None,
    *,
    platform: str = "",
    genre: str = "",
    channel: str = "",
    summary: str = "",
    tags: list[str] | None = None,
) -> tuple[dict[str, Any], bool]:
    """解析当前作品生效的流派预设，返回 (preset_dict, is_auto_recommended)。"""
    vp = voice_profile if isinstance(voice_profile, Mapping) else {}
    explicit_id = str(vp.get("preset_id") or "").strip()
    if not explicit_id:
        legacy_sp = str(vp.get("style_preset") or "").strip()
        if legacy_sp in STYLE_PRESET_BY_ID:
            explicit_id = legacy_sp
    if explicit_id and explicit_id in STYLE_PRESET_BY_ID:
        return STYLE_PRESET_BY_ID[explicit_id], False
    eff_platform = str(vp.get("platform_override") or platform or "").strip()
    return recommend_style_preset(
        platform=eff_platform, genre=genre, channel=channel, summary=summary, tags=tags
    ), True


def _localize_preset_meta(
    preset: Mapping[str, Any],
    platform: str = "",
) -> tuple[str, str, str, list[str]]:
    """根据目标发布平台将流派展示名与参考语境本地化脱敏，避免向七猫/飞卢/番茄女频/起点注入他站品牌名。"""
    plat = str(platform or "").strip().lower()
    p_name = str(preset.get("name") or "")
    p_vibe = str(preset.get("master_vibe") or "")
    p_sum = str(preset.get("summary") or "")
    p_rules = [str(r) for r in (preset.get("craft_rules") or [])]

    def _sub(text: str) -> str:
        t = text
        if plat in {"qimao", "feilu"}:
            lbl = "七猫" if plat == "qimao" else "飞卢"
            t = t.replace("番茄巅峰榜", f"{lbl}畅销榜").replace("番茄女频", f"{lbl}女频").replace("番茄", lbl)
            t = t.replace("晋江高收藏", f"{lbl}高口碑女频").replace("晋江", f"{lbl}女频")
            t = t.replace("起点", f"{lbl}精品")
        elif plat == "fanqie":
            t = t.replace("晋江高收藏", "女频高完读").replace("晋江甜文", "女频甜爽").replace("晋江", "女频")
            t = t.replace("起点", "男频精品")
        elif plat == "qidian":
            t = t.replace("番茄巅峰榜", "主流畅销榜").replace("番茄", "快节奏畅销")
            t = t.replace("晋江高收藏", "女频高口碑").replace("晋江", "高口碑女频")
        elif plat == "jinjiang":
            t = t.replace("番茄巅峰榜", "快节奏信息流").replace("番茄", "信息流快节奏")
            t = t.replace("起点", "长篇叙事向")
        return t

    return _sub(p_name), _sub(p_vibe), _sub(p_sum), [_sub(r) for r in p_rules]


def build_writing_style_directive(
    *,
    task: str,
    voice_profile: Mapping[str, Any] | None = None,
    platform: str = "",
    genre: str = "",
    channel: str = "",
    summary: str = "",
    tags: list[str] | None = None,
    polish_mode: str = "",
    compact: bool = False,
    anti_ai_enabled: bool | None = None,
) -> str:
    """生成高信噪比、零废话重复的「平台×流派专属文风 + 网文人味儿双层约束」。

    - `continue` / `scene` / `partner_continue`: 激活「写前在场感 + 流派呼吸 + 150字白描微样片 + 反拍电报/反否定排比」。
    - `polish` / `partner_prose_edit`: 默认激活「克制微调（少动/保手迹/不写金句/白描优先）+ 六维 AI 腔扫雷」；
      若 `polish_mode` 为 `expand`/`intensify` 则切换为「保真扩写/提张力纪律」，不再与“少动做减法”自相矛盾。
    - `semantic_review` / `editorial_audit` / `check`: 输出同源流派审稿标尺，实现写审完全对齐。
    """
    vp = voice_profile if isinstance(voice_profile, Mapping) else {}
    renwei_on = bool(vp.get("renwei_enabled", True))
    anti_ai_on = bool(vp.get("anti_ai_enabled", True)) if anti_ai_enabled is None else bool(anti_ai_enabled)
    preset, is_auto = resolve_effective_preset(
        vp, platform=platform, genre=genre, channel=channel, summary=summary, tags=tags
    )
    sample_text = str(vp.get("sample_text") or "").strip()
    style_note = str(vp.get("style_note") or "").strip()
    if not style_note:
        legacy_sp = str(vp.get("style_preset") or "").strip()
        if legacy_sp and legacy_sp not in STYLE_PRESET_BY_ID:
            style_note = legacy_sp
    custom_banned = [str(w).strip() for w in (vp.get("banned_words") or []) if str(w).strip()]
    # 写前禁词表精简至 ≤8 个最致命词，避免“粉红大象效应”；其余 25+ 套词由后置 scan_prose_ai_flavor 零成本体检把关
    if anti_ai_on:
        merged_banned = list(dict.fromkeys([
            *custom_banned[:8],
            *(preset.get("extra_banned") or [])[:4],
            "瞳孔骤缩", "空气仿佛凝固", "嘴角勾起一抹",
        ]))[:8]
    else:
        merged_banned = list(dict.fromkeys(custom_banned[:8]))

    lines: list[str] = []
    mode_tag = "自动适配" if is_auto else "作者锁定"
    eff_plat = str(vp.get("platform_override") or platform or "").strip()
    loc_name, loc_vibe, _loc_sum, loc_rules = _localize_preset_meta(preset, eff_plat)
    lines.append(f"【本书专属文风 · {loc_name}（{mode_tag}｜{loc_vibe}）】")

    if task in {"outline", "brainstorm", "scene"}:
        for rule in loc_rules[:2]:
            lines.append(f"- 规划导向：{rule}")
        if task == "scene":
            lines.append("- 分场节奏：紧扣流派主菜推进动作博弈与转折钩子，保留鲜明角色立场与因果张力。")
        else:
            lines.append("- 大纲骨架：用直白因果写清卷/章冲突升级与爽点兑现，不替正文提前写修辞对话。")
        if style_note:
            lines.append(f"- 作者补充笔法：{style_note[:160]}")
        return "\n".join(lines).strip()

    lines.append(f"- 节奏与段落呼吸：{preset['rhythm_rule']}")
    for rule in loc_rules[:(2 if compact else 3)]:
        lines.append(f"- 笔法：{rule}")

    if task in {"semantic_review", "editorial_audit", "check"}:
        bounds = preset_paragraph_bounds(preset)
        lines.append(
            f"- 写审对齐标尺：本流派健康均段长 {bounds['ideal_avg_min']}–{bounds['ideal_avg_max']} 字，"
            f"严禁因单段 90–{bounds['warn_max_para']} 字饱满描写误判“砖墙”；须重点查杀 ≤15 字碎句拍电报轰炸、"
            "「不是X而是Y」否定排比、「第一掌/第二招」报幕体与套话复读。"
        )
        if bounds["restrained_prose"]:
            lines.append("- 克制白描豁免：允许冷静推进与留白收尾，严禁要求强加暴烈感叹号或浮夸震惊台词。")
        if style_note:
            lines.append(f"- 作者补充笔法：{style_note[:200]}")
        if merged_banned:
            lines.append(f"- 必查禁词：{'、'.join(merged_banned)}。")
        return "\n".join(lines).strip()

    if renwei_on and not compact:
        if task in {"polish", "partner_prose_edit"}:
            pm = str(polish_mode or "").strip().lower()
            if pm in {"expand", "intensify"}:
                lines.append(
                    "【保真扩写/提张力】在原场景时空因果内补实具体动作、感官锚点、器物细节与对话潜台词；"
                    + (
                        "靠动作与利害推张力，保留活人烟火手迹，不往后抢跑新剧情、不用段尾感悟和连续 ≤15 字碎句拍电报。"
                        if anti_ai_on
                        else "靠具体动作、感官锚点与人物潜台词把戏肉垫厚，不抢跑未到剧情。"
                    )
                )
            else:
                lines.append(
                    "【网文人味儿克制改稿铁律】\n"
                    "1. 少动做减法：仅修真正拗口或出戏的句段；原稿口语、语气词（呢/吧/呗/罢了）与平直陈述句先保留，不硬润成文案腔。\n"
                    + (
                        "2. 白描优先：直白写出动作、物件与动机，跳过金句对仗、段尾拔高、「不是X而是Y」否定排比、连续碎短句轰炸、招式报幕体与多余破折号。"
                        if anti_ai_on
                        else "2. 白描优先：直白写出动作、物件与人物动机，保留原本鲜活自然的句式呼吸。"
                    )
                )
        else:
            lines.append(
                "【网文人味儿（在场 = 位置 + 代价 + 呼吸）】\n"
                "1. 贴脸写感官与利害：疼、累、护食、算计与代价直接落在动作和对话潜台词上，不用旁白总结代替。\n"
                + (
                    "2. 戒掉 DeepSeek 碎句拍电报：长短段交错推进，避开连续 4 段以上 ≤15 字碎句、报幕体、独立成段拟声词、「不是X而是Y」否定排比与「没说话/半晌/缓缓/淡淡」复读，不在段尾强行升华。"
                    if anti_ai_on
                    else "2. 长短段自然呼吸：场景、对话与肢体微动作交错推进，落笔贴近人物当下心境。"
                )
            )

    if sample_text:
        lines.append(
            "【作者个人代表作样稿（最高文风准绳，模仿句式呼吸与用词质感，严禁照抄剧情）】\n"
            f"「{sample_text[:700]}」"
        )
    elif preset.get("mini_sample") and task in {"continue", "partner_continue"}:
        lines.append(
            "【本流派人味儿节奏示范（只学长短句呼吸与白描质感，严禁照抄其中人物与情节）】\n"
            f"「{preset['mini_sample']}」"
        )

    if style_note:
        lines.append(f"【作者补充笔法要求】{style_note[:240]}")
    if merged_banned:
        lines.append(f"【核心禁词红线】严禁出现：{'、'.join(merged_banned)}。")

    return "\n".join(lines).strip()


def _detect_model_family(model: str, api_protocol: str) -> str:
    """识别模型家族，用于采样温度与 frequency_penalty 的协议安全护栏。"""
    m = str(model or "").strip().lower()
    proto = str(api_protocol or "chat_completions").strip().lower()
    if proto == "anthropic_messages" or "claude" in m or any(k in m for k in ("sonnet", "opus", "haiku")):
        return "claude"
    if re.search(r"(^|[/:_-])(o1|o3|o4|gpt-5)([/:_.-]|$)", m):
        return "openai_reasoning"
    if "gemini" in m:
        return "gemini"
    if "deepseek-reasoner" in m or "deepseek-r1" in m or re.search(r"(^|[/:_-])r1([/:_-]|$)", m) or "qwq" in m:
        return "deepseek_reasoning"
    if (
        "deepseek-flash" in m
        or "deepseek-v4" in m
        or "deepseek-v3.2" in m
        or "deepseek-thinking" in m
        or ("deepseek" in m and any(k in m for k in ("thinking", "flash", "v4")))
    ):
        return "deepseek_thinking"
    if "deepseek" in m:
        return "deepseek"
    if any(k in m for k in ("gpt-4", "qwen", "glm", "kimi", "moonshot", "doubao", "minimax", "yi-", "baichuan")):
        return "openai_standard"
    return "openai_standard"


def _supports_chat_thinking_switch(model: str, fam: str) -> bool:
    """仅对明确支持 Chat Completions thinking 关闭开关的混合思考模型开放注入，避免裸 flash 误伤 Gemini。"""
    if fam in {"gemini", "claude", "openai_reasoning", "deepseek_reasoning"}:
        return False
    if fam == "deepseek_thinking":
        return True
    m = str(model or "").strip().lower()
    if not m or "gemini" in m or "claude" in m or "gpt-" in m:
        return False
    return ("deepseek" in m) or ("thinking" in m) or ("qwen" in m) or ("glm" in m)


def _supports_responses_reasoning_none(model: str, fam: str) -> bool:
    """仅对明确支持 Responses reasoning.effort=none 的混合思考模型开放关闭注入。"""
    if fam in {"gemini", "claude", "openai_reasoning", "deepseek_reasoning"}:
        return False
    if fam == "deepseek_thinking":
        return True
    m = str(model or "").strip().lower()
    if not m or "gemini" in m or "claude" in m:
        return False
    return ("deepseek" in m) or ("thinking" in m)


def resolve_safe_sampling_params(
    *,
    task: str,
    raw_temp: float,
    raw_fp: float = 0.0,
    api_protocol: str = "chat_completions",
    model: str = "",
    existing_params: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """按模型家族 × API 协议安全钳制采样参数，避免 o1/o3/o4、中转 Claude、Gemini HTTP 400 或 GPT-4o 过温发飘。"""
    proto = str(api_protocol or "chat_completions").strip().lower()
    fam = _detect_model_family(model, proto)
    exist = existing_params if isinstance(existing_params, Mapping) else {}
    if fam == "openai_reasoning":
        # OpenAI o1/o3/o4/gpt-5 推理系列不接受非 1.0 temperature 或 frequency_penalty
        return {}
    if fam == "deepseek_reasoning":
        # DeepSeek-R1/Reasoner 忽略温控且拒绝/不建议 frequency_penalty
        return {}
    prose_tasks = {"continue", "partner_continue", "polish", "partner_prose_edit"}
    if fam == "claude":
        # Claude 4.x 严禁同时传 temperature 和 top_p，温度上限 1.0，不支持 frequency_penalty
        if "top_p" in exist and exist.get("top_p") is not None:
            return {}
        if task not in prose_tasks:
            temp = max(0.15, min(0.85, float(raw_temp)))
            return {"temperature": round(temp, 2)}
        cap = 0.80 if task in {"polish", "partner_prose_edit"} else 0.95
        temp = min(cap, max(0.2, raw_temp if raw_temp <= cap else cap))
        return {"temperature": round(temp, 2)}
    if fam == "gemini":
        # Gemini 2.5/3 OpenAI 兼容端点常拒绝 frequency_penalty，推荐温度 <= 1.0
        if task not in prose_tasks:
            temp = max(0.15, min(0.85, float(raw_temp)))
            return {"temperature": round(temp, 2)}
        cap = 0.88 if task in {"polish", "partner_prose_edit"} else 1.0
        temp = min(cap, max(0.3, raw_temp if raw_temp <= cap else cap))
        return {"temperature": round(temp, 2)}
    if fam == "deepseek_thinking":
        # DeepSeek-Flash / V4 / Thinking 混合思考家族：不传 frequency_penalty；正文适度收敛，其余低温任务严禁被抬高
        if task in {"polish", "partner_prose_edit"}:
            temp = min(0.80, max(0.55, float(raw_temp) - 0.30))
        elif task in {"continue", "partner_continue"}:
            temp = min(0.95, max(0.65, float(raw_temp) - 0.28))
        else:
            temp = max(0.15, min(0.65, float(raw_temp)))
        return {"temperature": round(temp, 2)}
    if fam == "openai_standard":
        # GPT-4o / GPT-4.1 / Qwen / GLM 等：仅正文创作/润色抬至自然创意区，大纲/审稿/结构化任务严禁抬高至 0.88！
        if task in {"polish", "partner_prose_edit"}:
            temp = min(0.82, max(0.68, float(raw_temp) - 0.12))
        elif task in {"continue", "partner_continue"}:
            temp = min(1.02, max(0.88, float(raw_temp) - 0.22))
        else:
            temp = max(0.10, min(0.85, float(raw_temp)))
        out: dict[str, Any] = {"temperature": round(temp, 2)}
        if proto == "chat_completions" and task in {"continue", "partner_continue"} and raw_fp > 0:
            out["frequency_penalty"] = round(min(0.12, raw_fp), 2)
        return out
    # DeepSeek-V3 / Chat 家族：正文 1.15–1.35 + 温和 frequency_penalty，低温结构化/审稿任务保留 0.15–0.65
    temp = min(1.5, max(0.15, float(raw_temp)))
    out = {"temperature": round(temp, 2)}
    if proto == "chat_completions" and task in {"continue", "partner_continue"} and raw_fp > 0:
        out["frequency_penalty"] = round(min(0.4, raw_fp), 2)
    return out


def resolve_task_sampling_overrides(
    *,
    task: str,
    api_protocol: str,
    voice_profile: Mapping[str, Any] | None = None,
    platform: str = "",
    genre: str = "",
    channel: str = "",
    summary: str = "",
    tags: list[str] | None = None,
    model: str = "",
    existing_params: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """返回流派与模型家族双感知的创意采样参数（仅作用于正文写作/润色，绝不干扰大纲/审稿/工具低温稳定性）。"""
    if task not in {"continue", "polish", "partner_continue", "partner_prose_edit"}:
        return {}
    vp = voice_profile if isinstance(voice_profile, Mapping) else {}
    if not bool(vp.get("auto_temp_enabled", True)):
        return {}
    preset, _ = resolve_effective_preset(
        vp, platform=platform, genre=genre, channel=channel, summary=summary, tags=tags
    )
    if task == "partner_continue":
        raw_temp = min(1.08, float(preset.get("recommended_temperature") or 1.2) - 0.15)
        raw_fp = 0.0
    elif task == "partner_prose_edit":
        raw_temp = min(0.85, float(preset.get("polish_temperature") or 0.88) - 0.05)
        raw_fp = 0.0
    elif task == "polish":
        raw_temp = float(preset.get("polish_temperature") or 0.88)
        raw_fp = 0.0
    else:
        raw_temp = float(preset.get("recommended_temperature") or 1.2)
        raw_fp = float(preset.get("frequency_penalty") or 0.15)
    return resolve_safe_sampling_params(
        task=task,
        raw_temp=raw_temp,
        raw_fp=raw_fp,
        api_protocol=api_protocol,
        model=model,
        existing_params=existing_params,
    )


def scan_prose_ai_flavor(text: str, custom_banned: list[str] | None = None) -> dict[str, Any]:
    """离线毫秒级网文「人味儿 / AI 味」量化体检：同时检测碎段拍电报、否定排比、报幕体与塑料套话。"""
    src = str(text or "").strip()
    paras = [p.strip() for p in re.split(r"\r?\n+", src) if p.strip()]
    net_chars = len(re.sub(r"\s+", "", src))
    if not paras or net_chars == 0:
        return {
            "score": 100,
            "net_chars": 0,
            "paragraph_count": 0,
            "avg_paragraph_len": 0.0,
            "telegraph_ratio": 0,
            "short_streak_max": 0,
            "neg_parallel_count": 0,
            "play_by_play_count": 0,
            "dash_count": 0,
            "cliche_hits": [],
            "tic_hits": [],
            "issues": [],
        }

    p_lens = [len(re.sub(r"\s+", "", p)) for p in paras]
    avg_p = round(sum(p_lens) / len(p_lens), 1)
    short_15 = sum(1 for ln in p_lens if ln <= 15)
    telegraph_ratio = round(short_15 * 100 / len(p_lens))

    streak = 0
    max_streak = 0
    for ln in p_lens:
        if ln <= 18:
            streak += 1
            if streak > max_streak:
                max_streak = streak
        else:
            streak = 0

    neg_parallel = len(re.findall(
        r"不是[^，。！？\n]{1,16}[，,]而是|不是[^，。！？\n]{1,14}[，,]是|不[^，。！？\n]{1,6}[，,]不[^，。！？\n]{1,6}[，。]",
        src,
    ))
    play_by_play = len(re.findall(r"第[一二三四五六七八九十][掌招剑拳式步次]", src))
    dash_count = src.count("——")

    # Ignore blank entries (str.count("") matches every boundary) and malformed
    # entries from older voice profiles before deduplicating actual phrases.
    custom = custom_banned if isinstance(custom_banned, list) else []
    banned_pool = dict.fromkeys(w for w in (*CORE_AI_CLICHES, *custom) if isinstance(w, str) and w.strip())
    cliche_hits = []
    for w in banned_pool:
        c = src.count(w)
        if c > 0:
            cliche_hits.append({"phrase": w, "count": c})
    cliche_hits.sort(key=lambda x: -x["count"])

    tic_hits = []
    for w in DEEPSEEK_TICS:
        c = src.count(w)
        if c >= 2:
            tic_hits.append({"phrase": w, "count": c})
    tic_hits.sort(key=lambda x: -x["count"])

    # 综合人味儿健康分（聚集才重扣，避免误伤单处自然修辞）
    penalty = 0
    issues: list[str] = []
    if telegraph_ratio >= 38 or max_streak >= 6:
        penalty += 22 if telegraph_ratio >= 48 else 14
        issues.append(f"碎段拍电报偏重：{telegraph_ratio}% 段落 ≤15 字（最长连续 {max_streak} 段短碎句），建议合并连贯动作段至 45–90 字")
    if neg_parallel >= 2:
        penalty += min(18, neg_parallel * 5)
        issues.append(f"否定排比（不是…是…/不…不…）聚集出现 {neg_parallel} 次，易显 AI 装酷感")
    if play_by_play >= 3:
        penalty += min(16, play_by_play * 4)
        issues.append(f"出现 {play_by_play} 处「第一掌/第二招」报幕式动作拆解，建议改为连贯搏杀细节")
    cliche_total = sum(h["count"] for h in cliche_hits)
    if cliche_total > 0:
        penalty += min(24, cliche_total * 4)
        top_c = "、".join(f"{h['phrase']}×{h['count']}" for h in cliche_hits[:4])
        issues.append(f"命中 {cliche_total} 处 AI 高频套话（{top_c}）")
    if dash_count >= 5 and dash_count * 400 > net_chars:
        penalty += 8
        issues.append(f"破折号使用偏密（{dash_count} 处），建议改用句号或逗号自然断句")
    tic_excess = sum(max(0, h["count"] - 2) for h in tic_hits)
    if tic_excess >= 4:
        penalty += min(12, tic_excess * 2)
        top_t = "、".join(f"{h['phrase']}×{h['count']}" for h in tic_hits[:4])
        issues.append(f"模型惯性词复读偏多（{top_t}）")

    return {
        "score": max(15, 100 - penalty),
        "net_chars": net_chars,
        "paragraph_count": len(paras),
        "avg_paragraph_len": avg_p,
        "telegraph_ratio": telegraph_ratio,
        "short_streak_max": max_streak,
        "neg_parallel_count": neg_parallel,
        "play_by_play_count": play_by_play,
        "dash_count": dash_count,
        "cliche_hits": cliche_hits[:12],
        "tic_hits": tic_hits[:8],
        "issues": issues,
    }


def public_style_catalog(
    *,
    platform: str = "",
    genre: str = "",
    channel: str = "",
    summary: str = "",
    tags: list[str] | None = None,
) -> dict[str, Any]:
    """返回前端可直接渲染的平台×流派文风库与当前书自动推荐 ID。"""
    rec = recommend_style_preset(
        platform=platform, genre=genre, channel=channel, summary=summary, tags=tags
    )
    items = [
        {
            "id": p["id"],
            "name": p["name"],
            "badge": p["badge"],
            "platform": p["platform"],
            "platforms": p["platforms"],
            "genres": p["genres"],
            "master_vibe": p["master_vibe"],
            "summary": p["summary"],
            "rhythm_rule": p["rhythm_rule"],
            "craft_rules": p["craft_rules"],
            "mini_sample": p["mini_sample"],
            "recommended_temperature": p["recommended_temperature"],
            "recommended_for_book": p["id"] == rec["id"],
        }
        for p in STYLE_PRESETS
    ]
    return {
        "platforms": PLATFORM_META,
        "presets": items,
        "recommended_preset_id": rec["id"],
        "core_ai_cliches": list(CORE_AI_CLICHES),
    }
