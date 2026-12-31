'use strict';

// 立项规则与存储。

const MoyuStudioBookWizard=(()=>{
 const SPEC_KEY_PREFIX='moyu.studio.bookspec.';
 const PLATFORMS=[
  {id:'fanqie',label:'番茄小说',shortLabel:'番茄',icon:'🍅',badge:'免费爆款',defaultPreset:'fanqie-golden3-hook',defaultWpc:2000,desc:'10-16字吸睛长书名 · 首屏强钩子 · 零憋屈高频爽感 · 默认2000字短章'},
  {id:'qidian',label:'起点中文网',shortLabel:'起点',icon:'📘',badge:'付费长篇',defaultPreset:'qidian-platinum-pitch',defaultWpc:3000,desc:'扎实世界观与硬核升级体系 · 反派智商在线 · 百万字不崩盘'},
  {id:'jinjiang',label:'晋江文学城',shortLabel:'晋江',icon:'🌸',badge:'女频口碑',defaultPreset:'jinjiang-tension-cast',defaultWpc:3000,desc:'高辨识度人设反差 · 情感拉扯与事业双线 · 立体群像高口碑'},
  {id:'qimao',label:'七猫免费',shortLabel:'七猫',icon:'🐱',badge:'下沉长连载',defaultPreset:'fanqie-golden3-hook',defaultWpc:2000,desc:'情绪直接拉满 · 极简阅读门槛 · 强代入逆袭打脸 · 默认2000字短章'},
  {id:'feilu',label:'飞卢脑洞',shortLabel:'飞卢',icon:'⚡',badge:'极速高概念',defaultPreset:'fanqie-golden3-hook',defaultWpc:2000,desc:'开局即神级外挂 · 100%高能密集无铺垫 · 绝对零憋屈'}
 ];
 const CHANNELS=[
  {id:'male',label:'男频连载',desc:'升级打怪 · 爽点强推进'},
  {id:'female',label:'女频言情',desc:'情感拉扯 · 大女主成长'},
  {id:'suspense',label:'悬疑脑洞',desc:'规则推理 · 反转强钩子'},
  {id:'light',label:'轻小说二次元',desc:'人设鲜明 · 轻快吐槽'},
  {id:'literary',label:'严肃/出版长篇',desc:'人物弧光 · 质感叙事'}
 ];
 const GENRES=['玄幻修仙','都市异能','诸天无限','科幻末世','悬疑推理','历史架空','克苏鲁诡异','游戏异界','古言宫斗','现言豪门','年代种田','奇幻西幻'];
 const TROPES=[
  '系统流','无限流','面板加点','模拟器/词条','重生/穿越','穿书/反派自救','规则怪谈','苟道长生',
  '幕后黑手','迪化误解流','宗门/领地基建','直播/国运曝光','退婚/废柴逆袭','马甲掉马','读心/弹幕剧透','追妻/破镜重圆',
  '硬核智斗权谋','克系序列晋升','日常轻松吐槽','无系统传统'
 ];
 const POVS=[
  {id:'third_limited',label:'第三人称限知',badge:'他/她 · 推荐',desc:'镜头紧跟主角所见所闻，兼顾悬念与爽感，长篇网文最稳妥',
   rule:'全书严格采用第三人称限知视角（以主角“他/她”为主视角，镜头紧贴主角感知，严禁混用第一人称“我”做旁白，不随意泄露主角此刻不可能知道的秘密）。'},
  {id:'first_person',label:'第一人称主视角',badge:'「我」· 强代入',desc:'全程以「我」叙事，代入感与临场压迫感拉满，适合无限流/悬疑/知乎体',
   rule:'全书严格采用第一人称主视角（全程以“我”行文，只描写“我”亲眼所见、亲耳所闻与切身心理，严禁切回第三人称称呼主角或开启上帝视角）。'},
  {id:'third_multi',label:'第三人称多视角群像',badge:'多线群像',desc:'按章或按场景切换核心阵营人物视角，适合权谋争霸与大群像',
   rule:'全书采用第三人称多视角群像叙事：单个场景内锁定单一视角人物不跳视角，跨章可切换核心角色展示多阵营博弈。'},
  {id:'third_omniscient',label:'第三人称全知视角',badge:'宏观俯瞰',desc:'叙述者可纵览全局因果与各方暗棋，适合史诗历史与传统长篇',
   rule:'全书采用第三人称全知视角，兼具宏观叙事掌控感与细腻人物刻画，保持叙述口吻统一克制。'},
  {id:'second_person',label:'第二人称实验视角',badge:'「你」· 怪谈',desc:'以「你」直面诡异守则与生死抉择，适合规则怪谈与沉浸跑团风',
   rule:'全书采用第二人称「你」叙事，营造强烈临场交互与规则压迫感。'}
 ];
 const TOTAL_SCALES=[
  {id:'micro',label:'精品短篇',chapters:20,volumes:1,wordsPerChapter:3000,desc:'约 20 章 · 6 万字'},
  {id:'novella',label:'轻快中篇',chapters:80,volumes:2,wordsPerChapter:3000,desc:'约 80 章 · 24 万字'},
  {id:'standard_long',label:'标准长篇（推荐）',chapters:300,volumes:6,wordsPerChapter:3000,desc:'约 300 章 · 90 万字'},
  {id:'mega',label:'百万大长篇',chapters:600,volumes:10,wordsPerChapter:3000,desc:'约 600 章 · 180 万字'},
  {id:'epic',label:'超长篇巨制',chapters:1000,volumes:16,wordsPerChapter:3000,desc:'约 1000 章 · 300 万字'}
 ];
 const WORDS_PER_CHAPTER_OPTIONS=[2000,3000,4000,5000];
 const SCALES=[
  {id:'short',label:'黄金三章试水',desc:'1 卷 · 先建前 3 章细纲',volumes:1,chapters_per_volume:3,scenes_per_chapter:2},
  {id:'standard',label:'开局十章（推荐）',desc:'1 卷 · 先建前 10 章细纲',volumes:1,chapters_per_volume:10,scenes_per_chapter:2},
  {id:'medium',label:'首卷二十章',desc:'2 卷 · 先建前 20 章细纲',volumes:2,chapters_per_volume:10,scenes_per_chapter:2},
  {id:'long',label:'长卷三十章',desc:'3 卷 · 先建前 30 章细纲',volumes:3,chapters_per_volume:10,scenes_per_chapter:2}
 ];
 const ARCHETYPES=['杀伐果断','稳健苟道','高智商布局','清冷理智','毒舌腹黑','疯批乐子人','温柔坚韧','凡人求生'];
 const ROMANCES=['无CP搞事业','单女主纯爱','双强互宠','宿敌变知己','群像羁绊','多女主'];
 const PACINGS=['黄金三章快爽强钩子','诡谲悬疑层层反转','扎实铺垫慢热厚重','轻松诙谐反套路'];
 const CHANNEL_TONES={
  male:['长生稳健老六','杀伐果断横推','潇洒快意风流','高智商幕后布局','天道酬勤肝帝','反套路乐子整活','枭雄利益至上','无敌淡然俯瞰','铁血硬汉护短','凡人微末求道'],
  female:['清醒搞钱独美','双强宿敌拉扯','有仇当场虐渣','温柔刀腹黑掌家','摆烂反套路吃瓜','清冷卷王无CP','甜爽烟火团宠','疯批恶女掀桌','高智商悬疑破局','宿命双向救赎']
 };
 const GOLDEN_FINGER_LIBRARY={
  male:[
   {id:'cross_immortal',label:'🌌 穿越·长生·时空类',items:['万界不老不死长生体','无主神自由穿梭时空珠','现世异界双向两界门','同时穿越九十九个我共享空间','百世轮回重开道果','诸天投影化身降临','死亡回档时间循环','随身百倍时间流速洞天','诸天影视世界锚点罗盘']},
   {id:'panel_grind',label:'📊 面板·肝帝·词条类',items:['熟练度无限破限面板','万物词条掠夺与合成','满级悟性一念顿悟','杀敌爆修为与寿元面板','全职业神级技能树','功法24小时自动挂机修炼','万物强化+99神匠台','自由属性点拾取视界','摸尸提取神通遗物']},
   {id:'intel_sim',label:'🎲 情报·模拟·群聊类',items:['每日三条神级情报','万界人生推演模拟器','诸天万界次元聊天群','万物真实估值与弱点透视','天机因果平账册','苟在幕后签到百年无敌','神级反套路选择框','对手破防情绪值宝箱','未来七日新闻早报']},
   {id:'lord_nosys',label:'🏛 幕后·基建·无系统类',items:['第四天灾召唤沙雕玩家','现代工业军工全套图纸库','幕后神话组织马甲编造','领地繁荣度无限暴兵仓','全知原著/前世先知记忆','跨时空物资等价交易所','随身残魂老爷爷/上古传承','无系统纯智商权谋硬核破局']}
  ],
  female:[
   {id:'rebirth_book',label:'✨ 重生·穿书·先知类',items:['前世十年完整先知记忆','原书全本剧情批注改命笔','关键节点弹幕剧透眼','预知梦避坑止损指南','恶女摆烂反套路返利','死亡时间循环回溯','协议脱身好感清零契','反派黑化值实时晴雨表']},
   {id:'space_wealth',label:'💎 空间·医毒·搞钱类',items:['灵泉百货无限囤货空间','医毒双绝随身药庐','赶海山货寻宝探测眼','跨时空古今供销社交易','顶级非遗厨艺/裁缝手艺','百亿离婚/止损启动资产包','上古灵植丹道随身秘境','点石成金商业风口嗅觉']},
   {id:'persona_voice',label:'🎭 马甲·读心·快穿类',items:['顶级行业神隐大佬马甲库','全家偷听吃瓜吐槽心声','满朝文武听见心声剧透','快穿满级大佬技能继承库','锦鲤气运团宠福星光环','实时吃瓜爆料雷达','微表情谎言共感视界','气运剥夺与功德金光商城']},
   {id:'power_nosys',label:'🧠 女强·无限·无外挂类',items:['混沌剑骨百倍悟性面板','无限副本诡秘SSR卡牌库','契约神兽无限进化图鉴','星际SSS级精神力与机甲操控','古今法医验尸物证拼图','掌家铁腕账本与人心权衡术','无外挂清醒独立纯智商破局']}
  ]
 };
 const GENRE_ALIAS_MAP={
  '无限流':'诸天无限','诸天万界':'诸天无限','无限穿越':'诸天无限','万界穿越':'诸天无限',
  '影视穿越':'影视同人','影视动漫同人':'影视同人','动漫同人':'影视同人',
  '克苏鲁诡异':'诡道克系','诡异修仙':'诡道克系','都市高武':'都市异能','都市高武·异能':'都市异能',
  '系统流':'系统脑洞','悬疑推理':'规则怪谈','历史架空':'历史权谋','历史穿越':'历史权谋',
  '男频年代':'年代重生','赶山打猎':'年代重生','洪荒仙侠':'仙侠洪荒','古典仙侠':'仙侠洪荒',
  '奇幻西幻':'奇幻领主','奇幻西幻·领主':'奇幻领主','西幻巫师':'奇幻领主',
  '都市文娱':'都市日常','都市文娱·职业':'都市日常','抗战军事':'军事谍战','军事抗战·谍战':'军事谍战',
  '游戏异界':'游戏轻小说','轻小说吐槽':'游戏轻小说','古言宫斗':'古言宅斗','农门种田':'古言种田',
  '现言甜宠':'现言豪门','娱乐圈':'青春职场','校园青春':'青春职场','年代种田':'年代致富',
  '穿书反派':'穿书自救','女强无限':'无限规则','女频无限':'无限规则','星际兽世':'星际幻想'
 };
 const GENRE_MATRIX=[
  {id:'诸天无限',label:'诸天无限',group:'穿梭·诸天',channel:'male',tagline:'影视诸天长生 · 万界自由穿梭 · 两界倒爷 · 同时穿越 · 轮回试炼',
   sub_genres:['影视诸天长生慢穿','武侠仙侠万界证道','港综民国诸天枭雄','两界门自由往返','同时穿越分身共享','诸天投影人生模拟','诸天万界聊天群','主神空间轮回试炼','轮回乐园猎杀契约','万界典当交易之主','幕后主神打造轮回','动漫美综次元穿梭'],
   golden_fingers:['万界不老不死长生体','无主神自由穿梭时空珠','同时穿越分身共享空间','现世异界双向两界门','诸天本源与气运汲取录','诸天万界次元聊天群','万界人生推演模拟器','影视人物神通模板提取','跨界熟练度破限面板','副本词条无限掠夺面板','幕后轮回主神权柄','全知原著剧情先知记忆'],
   foundation_pillars:{
    era_and_stage:{label:'① 跨界穿梭机制与长生/时间法则',placeholder:'是无主神自由肉身穿、不老不死慢穿诸天、两界门双向往返、同时穿越共享，还是轮回试炼？各世界时间流速与停留离开条件是什么？'},
    core_rules:{label:'② 首发穿越世界与开局切入点',placeholder:'第 1 个踏入的是什么世界（如九叔民国/港综江湖/笑傲武侠/现代影视/高危衍生界）？主角开局身份、核心机缘或想改写的风云是什么？'},
    factions_and_conflict:{label:'③ 本世界人物交互与跨界收益结算',placeholder:'如何与原著关键人物结交、博弈或截胡？能从每个世界永久带走什么修为、道果、长生底蕴或物资？'},
    narrative_iron_rules:{label:'④ 诸天世界跃迁阶梯与防崩铁律',placeholder:'低武/现代影视→中武民国→高武仙侠→神话诸天的战力跃迁路线怎么排？如何把每个世界写透烟火气与爽感、绝不提前战力崩盘？'}
   },
   seed_placeholder:'选填补充：想走「无主神影视诸天不死长生慢穿」、「两界门自由往返」、「同时穿越共享」还是「主神轮回副本」？首穿想去哪个世界？留空也能直接发散！'},
  {id:'影视同人',label:'影视动漫同人',group:'穿梭·诸天',channel:'male',tagline:'港综枭雄 · 四合院年代 · 漫威美综 · 武侠名著 · 日漫衍生',
   sub_genres:['港综警匪枭雄风云','影视四合院/年代剧逆袭','亮剑/军旅影视铁血','漫威DC美综超英','金庸古龙武侠改命','九叔僵尸民国修道','一人之下/国漫国术','火影海贼死神日漫','西游三国水浒名著','哈利波特/魔戒奇幻','狂飙/现代都市剧改写','影视大杂烩融合世界'],
   golden_fingers:['全知原著剧情先知记忆','影视人物天赋模板提取','万界不老不死长生体','改写意难平气运返利系统','每日三条剧中人物情报','熟练度无限破限面板','跨剧道具与资产携带空间','满级悟性推演原著神功','影视打卡签到神级奖励','无系统纯凭剧情先知智斗'],
   foundation_pillars:{
    era_and_stage:{label:'① 原作世界时间线与蝴蝶效应切口',placeholder:'切入哪一部或哪几部融合影视/动漫/武侠世界？当前正处在原著哪个关键剧情节点？'},
    core_rules:{label:'② 主角乱入身份与先知/外挂底牌',placeholder:'主角开局是什么身份（原著配角/原创土著/长生过客）？靠什么金手指或剧情信息差破局？'},
    factions_and_conflict:{label:'③ 原著核心人物交互与意难平改写',placeholder:'要收服、结交还是硬刚哪些原著经典人物？准备改写哪几个读者最在意的名场面？'},
    narrative_iron_rules:{label:'④ 同人原味人设还原与防OOC铁律',placeholder:'如何保留原著人物鲜活口吻与世界质感，绝不把高智商原著人物强行降智？'}
   },
   seed_placeholder:'选填补充：想写港综、九叔民国、武侠江湖、四合院年代、亮剑、漫威还是火影海贼？留空也能直接发散！'},
  {id:'历史权谋',label:'历史穿越',group:'历史·年代',channel:'male',tagline:'历史魂穿 · 边关军工基建 · 寒门科举 · 夺嫡争霸 · 长生观史',
   sub_genres:['边关军工种田基建','寒门科举入阁宰辅','废皇子夺嫡争霸','大明大唐挽天倾','秦汉三国铁血争霸','历史长生客观王朝更替','古代逍遥藩王实业','乱世流民揭竿起义','锦衣卫/刑部朝堂断案','宋元海贸大航海时代','架空王朝权谋群像','两界门搬运现代工业'],
   golden_fingers:['现代军工农业全套图纸库','流民繁荣度兑换商城','青史名臣猛将效忠录','大一统沙盘推演与情报图','双向时空物资贸易门','千年不老历史长生观察体','每日朝堂秘辛情报折子','现代法医与财政审计功底','古代词条练兵养成面板','无系统纯靠现代战略与历史先知'],
   foundation_pillars:{
    era_and_stage:{label:'① 朝代时间点与开局立足困局',placeholder:'秦汉唐宋明清还是架空王朝？当前钱粮危机、外患格局与主角开局官职/封地处境是什么？'},
    core_rules:{label:'② 钱粮兵马与技术/谋略破局法',placeholder:'主角第一桶钱粮与第一支精兵从哪里来？工业攀升或官场升迁路线怎么铺开？'},
    factions_and_conflict:{label:'③ 皇权、世家、权臣与外敌棋盘',placeholder:'朝堂各方派系的真实利益算盘是什么？谁是初期死敌、谁可借力联盟？'},
    narrative_iron_rules:{label:'④ 历史质感与防降智博弈铁律',placeholder:'如何在保证权谋、后勤与战争逻辑可信的同时打出酣畅淋漓的破局爽感？'}
   },
   seed_placeholder:'选填补充：想穿大明、大唐、三国、秦汉还是架空王朝？走边关军工、寒门科举还是长生观史？留空可直接生成！'},
  {id:'年代重生',label:'年代重生',group:'历史·年代',channel:'male',tagline:'重返70/80/90 · 赶山打猎 · 香江崛起 · 大国重工 · 弥补妻女遗憾',
   sub_genres:['东北深山赶山打猎','重返八零下海倒爷','香江豪门娱乐大亨','大国重工军工强国','七零知青宠妻致富','重回过去弥补妻女遗憾','九零股市金融狙击','年代古玩捡漏鉴宝','国营大厂技术逆袭','东南沿海远洋渔业','跨国贸易老毛子倒爷','1977恢复高考逆袭'],
   golden_fingers:['四十年时代风口先知记忆','深山猎物与珍宝追踪视野','随身保鲜储物百货空间','年代每日神级捡漏情报','跨时代工业机床图纸库','满级厨艺/木匠/枪法手艺','万物真伪年份估值透视眼','股市外汇未来行情早报','国营厂技术改造悟性面板','无系统纯凭前世商战经验与手艺'],
   foundation_pillars:{
    era_and_stage:{label:'① 重生年份坐标与待弥补遗憾开局',placeholder:'重返1975/1978/1982还是1990年？是东北林场、香江九龙、国营大厂还是南方渔村？'},
    core_rules:{label:'② 时代风口/赶山手艺与第一桶金路径',placeholder:'那个年代的票据、政策限制与真实赚钱门路是什么？主角凭什么赚到第一笔万元启动金？'},
    factions_and_conflict:{label:'③ 恶邻地痞、外资对手与家人守护线',placeholder:'前期眼红使绊子的地痞/黑心厂长是谁？后期如何与境外资本或行业寡头正面交锋？'},
    narrative_iron_rules:{label:'④ 男频年代真实烟火与硬核爽感铁律',placeholder:'写足时代物价、打猎/造机器/做生意的硬核细节与爷们担当，绝不写女频婆媳撕逼套路！'}
   },
   seed_placeholder:'选填补充：想写东北赶山打猎、八零下海倒爷、香江电影地产还是大国重工科研？留空可直接发散！'},
  {id:'玄幻修仙',label:'玄幻修仙',group:'玄幻·仙侠',channel:'male',tagline:'长生苟道 · 熟练度肝帝 · 家族仙朝 · 百世轮回 · 杀伐证道',
   sub_genres:['凡人苟道长生','熟练度肝帝破限','家族修仙传代','杂役摸尸合成词条','宗门老祖收徒返利','杀伐果断大帝横推','百世轮回重开果位','丹器阵符百艺长生','废柴退婚转世重修','天机因果平账长生','高武异界肉身成圣','魔道枭雄利益至上'],
   golden_fingers:['熟练度无限破限面板','长生不老寿元无限道果','摸尸提取神通词条','万物功法推演合成炉','百世轮回重开保留修为','天机因果平账册','宗门家族气运祭坛','满级悟性一念顿悟','收徒万倍暴击返还系统','随身百倍加速灵田小鼎','杀敌爆寿元与修为面板','无系统纯凡人智斗修仙'],
   foundation_pillars:{
    era_and_stage:{label:'① 修行境界阶梯与寿元大限',placeholder:'炼气→筑基→金丹…每一境的寿元上限与核心突破门槛是什么？'},
    core_rules:{label:'② 核心修行资源与争夺矛盾',placeholder:'灵脉、丹药、寿元还是道统名额稀缺？底层修士为何必须拼命争抢？'},
    factions_and_conflict:{label:'③ 开局宗门/坊市生态与强敌',placeholder:'主角开局身处哪个小宗门/散修坊市？初期压迫者与背后势力格局是什么？'},
    narrative_iron_rules:{label:'④ 换地图飞升阶梯与叙事铁律',placeholder:'外门→宗门大比→州郡仙城→飞升上界的换图阶梯与视角纪律。'}
   },
   seed_placeholder:'选填补充：主角开局是杂役、散修还是落魄家族少主？想写稳健苟道、百世重开还是杀伐横推？留空可直接生成！'},
  {id:'仙侠洪荒',label:'仙侠洪荒',group:'玄幻·仙侠',channel:'male',tagline:'古典仙侠 · 洪荒封神 · 西游谋划 · 聊斋志怪 · 斩妖司长生',
   sub_genres:['洪荒封神量劫谋划','西游取经幕后变数','古典聊斋志怪修真','大晋/王朝斩妖司武夫','巫妖量劫苟道成圣','先天灵宝/跟脚化形','神话天庭敕封神职','蜀山剑仙快意斩妖','紫府丹鼎道果长生','山海经异兽图鉴养成','道门香火神道香火成神','封神榜截教逆天改命'],
   golden_fingers:['洪荒神话全知先知记忆','功德气运双修金榜','满级悟性观摩大道顿悟','先天灵宝无限融合升格','天庭敕封神职神格印','斩妖除魔爆寿元道行录','随身混沌珠时间加速洞天','山海异兽血脉吞噬图鉴','香火愿力转化法力香炉','天道剧本幕后批改玉简'],
   foundation_pillars:{
    era_and_stage:{label:'① 神话纪元/量劫大势与修道舞台',placeholder:'龙汉初劫、巫妖量劫、封神西游还是古韵聊斋妖魔王朝？当前天地大劫倒计时是什么？'},
    core_rules:{label:'② 道果神通、功德气运与劫数法则',placeholder:'成仙成圣、功德香火与天道因果如何运转？主角的修道法门和底牌优势是什么？'},
    factions_and_conflict:{label:'③ 圣人道统/天庭妖魔与各方大能棋局',placeholder:'阐截佛道、天庭龙宫或人间王朝妖魔各自打着什么算盘？主角站在哪一侧破局？'},
    narrative_iron_rules:{label:'④ 古典仙气质感与爽感克制铁律',placeholder:'保持古典神话雅致气口与宏大格局，斗法讲究法宝神通因果机锋，绝不写低幼现代口水话！'}
   },
   seed_placeholder:'选填补充：想写洪荒封神、西游谋划、聊斋志怪还是王朝斩妖司？留空可直接发散！'},
  {id:'奇幻领主',label:'奇幻西幻·领主',group:'玄幻·仙侠',channel:'male',tagline:'巫师芯片求索 · 异界领主种田 · 全民兵种进化 · 蒸汽魔法 · DND跑团',
   sub_genres:['巫师世界芯片解析','异界边陲领主种田','全民领主兵种无限进化','龙与地下城DND冒险','蒸汽朋克与神秘魔药','亡灵天灾暴兵争霸','教会审判庭猎魔人','魔法学院天才学霸','穿越成魔龙/巨兽进化','异界现代工业魔法融合','神明点燃神火封神','骑砍战团中世纪争霸'],
   golden_fingers:['超脑生物辅助解析芯片','领地兵种无限合成进化坛','领地繁荣度科技魔法树','DND全职业兼职加点面板','万物魔药与炼金配方库','亡灵骸骨无限暴兵权杖','现代工业与魔导结合蓝图','每日异界秘境情报卷轴','巨龙血脉吞噬进化面板','神明信仰愿力转化祭坛'],
   foundation_pillars:{
    era_and_stage:{label:'① 异界大陆版图与开局领地/学院',placeholder:'中世纪骑士贵族、巫师高塔还是全民领主万族争霸？开局封地或巫师学徒处境是什么？'},
    core_rules:{label:'② 魔法/斗气/巫师阶梯与领地经济',placeholder:'超凡等级（学徒→正式巫师/传奇）与领地人口、兵种、魔石资源怎么滚雪球？'},
    factions_and_conflict:{label:'③ 贵族封君、圣光教会与异族强敌',placeholder:'压榨领地的腐朽贵族、垄断真理的教会或兽人/亡灵狂潮如何步步紧逼？'},
    narrative_iron_rules:{label:'④ 西幻沉浸质感与防翻车铁律',placeholder:'人名地名顺口好记不拗口，兼顾种田基建的数据爽感与奇幻史诗画面感！'}
   },
   seed_placeholder:'选填补充：想写硬核巫师芯片、边陲领主种田、全民领主暴兵还是DND巨龙冒险？留空可直接生成！'},
  {id:'都市异能',label:'都市高武·异能',group:'都市·脑洞',channel:'male',tagline:'都市高武 · 全民转职 · 灵气复苏 · 神话斩神 · 异兽秘境',
   sub_genres:['高武词条觉醒武考','全民转职深渊副本','灵气复苏城市守夜人','神话复苏斩神觉醒','异兽入侵星武横推','概念级异能序列进化','全球数据化职业神技','都市传武破限登神','灵宠御兽无限进化','东京/现代除灵怪谈'],
   golden_fingers:['万物词条+99无限强化','神级凶兽/御兽无限融合','武道属性气泡自由拾取','每日刷新神级秘境情报','概念级被动技能树','神话英灵/神明召唤席','熟练度无限破限武道面板','生活技能满级化神技','杀敌夺取天赋词条','双穿异界搬运武道灵药'],
   foundation_pillars:{
    era_and_stage:{label:'① 高武/超凡现代都市舞台',placeholder:'异兽入侵、高考武道还是秘境降临时代？开局锁定哪座城市与武校/秘境？'},
    core_rules:{label:'② 气血境界与天赋等级体系',placeholder:'F-SSS级天赋与一阶到武圣的战力阶梯、核心资源（晶核/气血丹）如何流通？'},
    factions_and_conflict:{label:'③ 武校天才、财阀与异兽阵营',placeholder:'开局打压主角的权贵/校霸是谁？中后期面临哪些异兽禁区与境外超凡组织？'},
    narrative_iron_rules:{label:'④ 高武爽感爆发与视角铁律',placeholder:'如何兼顾武道数值增长、高考/大比高光与硬核战斗画面？'}
   },
   seed_placeholder:'选填补充：主角开局觉醒了什么看似废柴实则离谱的天赋或隐藏职业？留空可直接按确诊方向生成！'},
  {id:'都市神豪',label:'都市神豪',group:'都市·脑洞',channel:'male',tagline:'产业暴击 · 亏成首富 · 未来情报 · 黑科技实业 · 金融狙击',
   sub_genres:['产业暴击神豪返利','亏成首富反差喜剧','每日未来商业情报','大国黑科技实业崛起','重生股市金融狙击','消费暴击潇洒人生','收租包租公隐藏大佬','盘活破产工厂逆袭','顶级人脉职场打卡','全球财团并购博弈'],
   golden_fingers:['产业暴击返利系统','亏钱转化个人财富系统','未来七日商业情报日报','跨时代黑科技图纸库','万物真实估值透视眼','未来金融K线预测仪','全职业宗师体验卡','员工幸福度百倍产值加成','消费返现与资产盲盒','重生二十年商业先知记忆'],
   foundation_pillars:{
    era_and_stage:{label:'① 现代都市商界/实业开局舞台',placeholder:'主角开局面临什么财务/创业困局？切入哪个具体行业（芯片/游戏/新能源/金融）？'},
    core_rules:{label:'② 赚钱/暴击机制与财富升级阶梯',placeholder:'从百万启动资金到千亿商业帝国，金手指如何按商业逻辑不断滚雪球？'},
    factions_and_conflict:{label:'③ 资本对手、黑心竞品与合作盟友',placeholder:'初期卡脖子的恶霸资本、傲慢外企或背刺合伙人是谁？'},
    narrative_iron_rules:{label:'④ 都市爽感落地与叙事铁律',placeholder:'如何做到爽感接地气、商战懂行不降智、绝不写油腻舔狗桥段？'}
   },
   seed_placeholder:'选填补充：想写亏钱反差喜剧、未来情报捡漏、金融狙击还是实业黑科技崛起？留空可直接生成！'},
  {id:'都市日常',label:'都市文娱·职业',group:'都市·脑洞',channel:'male',tagline:'重生文娱教父 · 国医圣手 · 古玩鉴宝 · 科技强国 · 轻松日常',
   sub_genres:['重生华娱导演歌神','文抄公平行世界文娱','国医圣手悬壶济世','古玩捡漏赌石鉴宝','大国工匠芯片科研','深夜食堂治愈美食','户外赶海荒野直播','金牌律师/刑侦职场','重返十八岁校园恋爱','全能奶爸萌娃温馨'],
   golden_fingers:['地球全套文娱经典记忆库','神级中医望闻问切医术面板','古玩玉石年份真伪透视眼','科研灵感百倍顿悟光环','全职业熟练度宗师面板','每日三条城市寻宝/职业情报','美食情绪治愈暴击系统','听劝就变强全网养成系统','无系统重生阅历降维','随身时间屋技能练习室'],
   foundation_pillars:{
    era_and_stage:{label:'① 现代行业一线与开局名场面',placeholder:'选秀舞台、三甲急诊、古玩潘家园还是大学校园？开局第一场亮绝活的舞台在哪里？'},
    core_rules:{label:'② 专业绝活/作品库与晋升阶梯',placeholder:'主角靠什么硬核作品、医术、眼力或技术一路封神？怎么避免空喊口号、写足行内质感？'},
    factions_and_conflict:{label:'③ 行业潜规则对手与伯乐挚友',placeholder:'打压新人的流量资本、傲慢权威专家或造假奸商是谁？谁是慧眼识珠的伯乐？'},
    narrative_iron_rules:{label:'④ 接地气烟火气与情绪共鸣铁律',placeholder:'专业细节真实可信，爽点自然不浮夸，让读者看得既解气又舒心！'}
   },
   seed_placeholder:'选填补充：想写重生华娱拍电影唱歌、神医急诊、潘家园鉴宝还是重返十八岁校园？留空可直接生成！'},
  {id:'系统脑洞',label:'系统脑洞',group:'都市·脑洞',channel:'male',tagline:'概念神技 · 叛逆选项 · 破防情绪值 · 人生模拟 · 听劝曝光',
   sub_genres:['反套路叛逆三选一','破防情绪值整活','概念级因果律神技','无限人生模拟器','听劝全网养成变强','天幕盘点曝光万界','折寿副作用全转敌人','万物合成奇葩词条','直播整活震惊全球','迪化误解幕后大佬'],
   golden_fingers:['神级叛逆三选一框','对手破防情绪值抽奖','概念级百分百空手接白刃','万物隐藏弱点说明书','人生模拟器保留神级天赋','直播震惊值兑换仓','全网听劝建议变强系统','天幕投影盘点诸天系统','副作用转移敌人因果锁','全员脑补迪化光环'],
   foundation_pillars:{
    era_and_stage:{label:'① 反差感拉满的日常/超凡舞台',placeholder:'主角所处的常规环境是什么？为何极其适合制造离谱反差名场面？'},
    core_rules:{label:'② 脑洞规则与预期违背机制',placeholder:'概念神技/系统选项如何一环扣一环产出意想不到的喜剧或碾压爽感？'},
    factions_and_conflict:{label:'③ 严肃强敌与乐子破防对照组',placeholder:'哪些一本正经的高手、官方或反派最容易被主角的脑洞操作搞到心态爆炸？'},
    narrative_iron_rules:{label:'④ 笑点密度与爽感递进铁律',placeholder:'如何在搞笑整活的同时保持战力/地位实质升级不烂尾？'}
   },
   seed_placeholder:'选填补充：想写什么离谱概念神技、叛逆选项还是无限人生模拟器？留空可直接按确诊方向生成！'},
  {id:'诡道克系',label:'诡道克系',group:'悬疑·诡秘',channel:'male',tagline:'中式民俗诡仙 · 克系序列魔药 · 代价转嫁 · 异常收容 · 纸扎赶尸',
   sub_genres:['中式民俗诡异修仙','克苏鲁序列魔药晋升','纸扎赶尸阴行奇门','诡异副作用全转敌人','异常收容基金会调查','海上幽灵船深海余烬','赛博邪神污染纪元','旧日梦境行者调查','百鬼夜行道门镇邪','不可名状禁地守夜人'],
   golden_fingers:['旧日污染序列嫁接','诡异代价转嫁因果账册','理智豁免与邪神献祭台','禁忌遗物合成图鉴','死亡视觉回溯眼','民俗禁忌敕令阴印','吞噬诡异升级肉身炉','神秘学魔药配方推演书','诡异打工奴役契约','无外挂冷静悍勇收容官直觉'],
   foundation_pillars:{
    era_and_stage:{label:'① 诡异污染源与代价铁律',placeholder:'世界的异常源头是什么？凡人接触诡异为何会失控或付出代价？'},
    core_rules:{label:'② 序列/民俗超凡晋升体系',placeholder:'职业序列或诡道境界如何晋升？需要何种仪式、锚点或禁忌材料？'},
    factions_and_conflict:{label:'③ 守夜官方与隐秘邪教博弈',placeholder:'镇魔司/守夜人与哪些隐秘教派、诡异宗门明争暗斗？'},
    narrative_iron_rules:{label:'④ 诡谲氛围与智斗反杀铁律',placeholder:'如何在诡异压迫中保持主角悍勇智斗与爽感释放？'}
   },
   seed_placeholder:'选填补充：想写中式民俗诡仙（纸扎/药奴/傩戏）还是蒸汽克系序列魔药？留空可直接生成！'},
  {id:'规则怪谈',label:'规则怪谈',group:'悬疑·诡秘',channel:'male',tagline:'怪谈守则 · 红字漏洞 · 国运直播 · 十日死局 · 硬核悬疑',
   sub_genres:['国运怪谈全球直播','无限诡异公寓守则','十日终焉死局轮回','校园医院动物园怪谈','纯逻辑无外挂硬核破局','现代刑侦悬疑追凶','密室暴风雪山庄推理','给诡异打工反成领导','民俗禁忌村落求生','高智商死亡游戏智斗'],
   golden_fingers:['红字污染规则勘误眼','叛逆作死免疫选项','诡异好感度强行刷满','死亡存档三次读档器','诡异打工反客为主契约','犯罪心理与微表情侧写','隐藏真规则批注笔记本','每日一次时间倒流十秒','规则漏洞法务辩论buff','无外挂纯高智商逻辑推理'],
   foundation_pillars:{
    era_and_stage:{label:'① 封闭怪谈场域与首案纸条守则',placeholder:'首个怪谈发生在什么日常异变场所（如404公寓/夜班医院/末班地铁）？核心几条致命守则是什么？'},
    core_rules:{label:'② 真伪规则逻辑与可利用漏洞',placeholder:'哪些规则是真的、哪些被诡异污染？主角凭什么细节/外挂识破并反利用？'},
    factions_and_conflict:{label:'③ 诡异考官、对手与场外博弈',placeholder:'场内有哪些诡异实体，场外是否有国运直播智囊团或敌对竞争者？'},
    narrative_iron_rules:{label:'④ 公平线索与窒息反转铁律',placeholder:'如何确保每次反转前文都有公平伏笔，同时保持高密度悬念与爽感？'}
   },
   seed_placeholder:'选填补充：想写国运怪谈直播、十日终焉式死局轮回还是纯逻辑密室推理？留空可直接生成！'},
  {id:'科幻末世',label:'科幻末世',group:'科幻·游戏·铁血',channel:'male',tagline:'天灾囤货堡垒 · 废土机械飞升 · 公路求生 · 赛博黑客 · 星际舰队',
   sub_genres:['极寒酷暑天灾囤货堡垒','废土机械飞升机甲','丧尸晶核序列进化','末日无限列车/公路求生','迷雾海岛木筏求生','赛博朋克义体黑客','星际舰队太空歌剧','硬科幻救世文明火种','史前巨兽/虫族灾变','双穿现实末世倒爷'],
   golden_fingers:['末日移动堡垒无限升级','灾前七天百亿囤货空间','机械义体与军工蓝图解析眼','异兽晶核基因进化树','避难所幸存者词条面板','星际火种工业母机','公路载具无限魔改合成炉','两界门从现实搬运末日物资','每日末世安全区与物资情报','机械军团AI母脑暴兵'],
   foundation_pillars:{
    era_and_stage:{label:'① 末日灾变形态与生存倒计时',placeholder:'极寒冰封、公路迷雾、丧尸废土还是星际战舰？开局处于灾前七天还是灾后废土？'},
    core_rules:{label:'② 科技树/载具进化与资源法则',placeholder:'能源、弹药、食物与进化晶核的获取与升级梯次是什么？'},
    factions_and_conflict:{label:'③ 废土军阀、财团方舟与变异生态',placeholder:'开局抢夺资源的暴徒、高层避难所财团与变异兽王分布如何？'},
    narrative_iron_rules:{label:'④ 硬核生存爽感与升级铁律',placeholder:'如何把囤货/造装备/火力压制的画面感写足，杜绝圣母送人头？'}
   },
   seed_placeholder:'选填补充：想写极寒移动堡垒、公路载具求生、废土机甲还是星际舰队？留空可直接生成！'},
  {id:'游戏轻小说',label:'游戏轻小说',group:'科幻·游戏·铁血',channel:'male',tagline:'第四天灾 · NPC面板 · 虚拟网游 · 电竞王朝 · 反套路迪化',
   sub_genres:['第四天灾召唤沙雕玩家','穿成NPC割玩家韭菜','重生网游开服抢神级账号','LOL/王者电竞冠军王朝','反套路迪化误解轻快流','地下城魔王基建养成','卡牌构筑无限决斗','游戏能力具现现实世界','满级大佬新手村装萌新','二次元轻松日常吐槽'],
   golden_fingers:['NPC与玩家双面板收割','召唤沙雕玩家基建主城','世界BOSS模板无限进化','全员脑补迪化光环','满级账号重生开服前一年','电竞极限微操与战术视野','游戏属性装备百倍具现现实','无限融合神级卡牌构筑炉','隐藏任务与版本剧透攻略书','恋爱模拟器反向操作框'],
   foundation_pillars:{
    era_and_stage:{label:'① 游戏/异界舞台与公测时间线',placeholder:'穿进哪类奇幻/星际网游或电竞联赛？距离玩家公测或版本大灾变还有多久？'},
    core_rules:{label:'② 职业面板、玩家机制与版本剧情',placeholder:'主角如何通过发任务/吃经验/改版本剧情或极限操作收割成长红利？'},
    factions_and_conflict:{label:'③ 异界本土帝国、玩家公会与强敌',placeholder:'本土强权、沙雕玩家与幕后大版本BOSS或国际豪门战队如何碰撞？'},
    narrative_iron_rules:{label:'④ 轻快网感与群像欢乐铁律',placeholder:'如何兼顾玩家论坛吐槽乐子与主角硬核升级主线？'}
   },
   seed_placeholder:'选填补充：想写割玩家韭菜的NPC、召唤第四天灾、网游具现还是电竞夺冠？留空可直接生成！'},
  {id:'军事谍战',label:'军事抗战·谍战',group:'科幻·游戏·铁血',channel:'male',tagline:'铁血抗战 · 民国谍战 · 特种兵王 · 军火大亨 · 战术小队',
   sub_genres:['铁血抗战独立团发展','民国双面潜伏谍战','现代特种兵王军旅成长','海外雇佣兵硬核战术','冷战军火工业巨头','空军王牌战机飞行员','近代铁血海权逆袭','军工专家手搓大杀器','维和反恐战术小队','现代穿越支援抗战后勤'],
   golden_fingers:['战功积分兑换军械库','现代与抗战两界后勤补给门','神级枪法与战场态势感知','敌后密电破译与微表情洞察','全套军工弹药兵工厂图纸','士兵忠诚度与战术养成面板','每日敌军调动绝密情报','王牌载具与战机满级驾驶','战争沙盘推演模拟器','无系统纯硬核军事战术与谍战智斗'],
   foundation_pillars:{
    era_and_stage:{label:'① 战场年代坐标与生死开局态势',placeholder:'1937太行抗战、1940上海孤岛谍战、现代军旅演习还是海外战区？开局面临什么敌强我弱死局？'},
    core_rules:{label:'② 火力装备/情报网与战力成长线',placeholder:'枪械弹药、兵工厂后勤或潜伏情报链怎么一点点建起来？主角的硬核底牌是什么？'},
    factions_and_conflict:{label:'③ 狠辣敌酋、潜伏死敌与过命战友',placeholder:'敌方智商在线的联队长/特务头子是谁？身旁有哪些性格鲜明、生死托付的战友？'},
    narrative_iron_rules:{label:'④ 硬核战术细节与家国热血铁律',placeholder:'拒绝手撕鬼子式神剧降智，把战术配合、后勤算计与血性豪情写得酣畅真实！'}
   },
   seed_placeholder:'选填补充：想写铁血抗战发展部队、民国孤岛谍战还是特种兵王海外战术？留空可直接生成！'},
  {id:'古言宅斗',label:'古言宅斗',group:'古言·种田',channel:'female',tagline:'清醒主母 · 宫斗权谋 · 重生换亲 · 世家破局 · 先婚后爱',
   sub_genres:['清醒主母掌家算账','重生换亲虐渣逆袭','宫廷后妃步步高升','抄家流放杀回京城','世家先婚后爱权谋','和离独美京城女首富','双强女官朝堂并肩','继室主母整顿侯府','庶女翻身掌权破局','满门忠烈逆天改命'],
   golden_fingers:['前世十年先知避坑记忆','掌家铁腕账本与人心权衡','医毒双绝随身药庐','古今商脉情报暗阁','皇权秘辛推演朱笔','随身保鲜库房搬空仇家','微表情识破茶艺谎言','前世失传绝技手艺库','朝堂政变提前预警梦','无外挂纯高智商宅门博弈'],
   foundation_pillars:{
    era_and_stage:{label:'① 朝代礼法与高门家族格局',placeholder:'架空王朝的世家爵位、婚嫁规矩与开局侯府/东宫困局是什么？'},
    core_rules:{label:'② 女主破局底牌与事业财权线',placeholder:'女主凭什么手腕、医术、账本或先知记忆稳住财权与话语权？'},
    factions_and_conflict:{label:'③ 宅门仇敌与核心CP绑定利益锁',placeholder:'极品夫家/政敌是谁？女主与男主为何不得不强强联手或互相试探？'},
    narrative_iron_rules:{label:'④ 女频爽感与情感张力铁律',placeholder:'拒绝低智雌竞与恋爱脑，确保每章事业打脸与关系升温双向咬合。'}
   },
   seed_placeholder:'选填补充：想写重生换亲、和离独美还是与冷面权臣双强拉扯？留空可直接按确诊方向生成！'},
  {id:'古言种田',label:'古言种田',group:'古言·种田',channel:'female',tagline:'农门逃荒 · 古代美食 · 医妃基建 · 锦鲤致富 · 烟火发家',
   sub_genres:['荒年逃荒囤货基建','古代美食小食肆发家','医毒农女悬壶致富','女户招赘当家作主','分家断亲农门首富','锦鲤气运旺全家科举','穿越古代开百货连锁','海岛渔村古代赶海','流放边荒种田建城','山野药膳茶坊慢生活'],
   golden_fingers:['现代商超无限补货空间','灵泉良种百倍增产空间','顶级非遗古今美食菜谱','随身现代医药箱与医术','山野珍稀药材寻宝探测眼','锦鲤好运避灾旺家体质','古代轻工业肥皂玻璃工艺','跨时空农贸交易货架','识人断病悬壶圣手直觉','无空间纯靠现代农商智慧发家'],
   foundation_pillars:{
    era_and_stage:{label:'① 古代乡野/逃荒背景与家境困局',placeholder:'荒年逃荒官道、江南水乡小村还是流放荒原？开局一穷二白与极品宗族矛盾是什么？'},
    core_rules:{label:'② 搞钱手艺/空间机制与发家路线',placeholder:'靠什么第一笔营生起家（卤味/药材/良种/玻璃肥皂）？如何一步步买田建庄园成首富？'},
    factions_and_conflict:{label:'③ 极品宗族、恶霸乡绅与靠谱靠山',placeholder:'初期上门打秋风的极品亲戚是谁？忠犬能干的男主与暖心家人如何齐心过日子？'},
    narrative_iron_rules:{label:'④ 古代烟火质感与治愈爽感铁律',placeholder:'写足做菜香气、数铜板银票、盖青砖大瓦房的踏实成就感，温暖又解气！'}
   },
   seed_placeholder:'选填补充：想写荒年逃荒囤货、古代美食食肆还是分家单干农门致富？留空可直接生成！'},
  {id:'现言豪门',label:'现言豪门',group:'现言·职场',channel:'female',tagline:'清醒独美 · 双强拉扯 · 顶级马甲 · 破镜重圆 · 商战并购',
   sub_genres:['清醒独美搞事业','京圈双强极限拉扯','顶级行业掉马甲','离婚追妻火葬场','协议闪婚先婚后爱','真千金断亲不伺候','投行商战宿敌并购','破镜重圆酸涩拉扯','姐弟恋年下忠犬','豪门继承权女掌权人'],
   golden_fingers:['顶级行业神隐大佬马甲库','预知梦避坑止损指南','百亿离婚/止损资产包','资本并购与商战风控直觉','微表情谎言洞察力','顶级科研/设计天赋壁垒','京圈隐秘人脉情报网','协议脱身反杀渣男契约','重生提前抄底核心股权','无外挂清醒人间富贵花'],
   foundation_pillars:{
    era_and_stage:{label:'① 现代都市圈层与行业舞台',placeholder:'投行、科研、法政还是顶豪圈？女主开局的事业坐标与情感处境是什么？'},
    core_rules:{label:'② 女主独立底牌与事业爽点线',placeholder:'女主的核心专业能力、隐藏马甲或资本筹码如何撑起高光打脸？'},
    factions_and_conflict:{label:'③ 偏心渣亲/竞品与核心CP张力',placeholder:'渣前任/绿茶对照组如何衬托女主清醒？男主与女主的宿命反差与唯一偏爱是什么？'},
    narrative_iron_rules:{label:'④ 拒绝油腻霸总与工业糖精铁律',placeholder:'保证女主独立有尊严，感情推拉藏在微动作与潜台词里。'}
   },
   seed_placeholder:'选填补充：想写离婚掉马搞事业，还是双强宿敌极限拉扯？留空可直接按确诊方向生成！'},
  {id:'青春职场',label:'青春职场',group:'现言·职场',channel:'female',tagline:'娱乐圈逆袭 · 校园学霸救赎 · 恋综爆红 · 律政医疗精英 · 暗恋成真',
   sub_genres:['娱乐圈全网黑逆袭顶流','清醒发疯恋综爆红','校园学霸双向救赎','青梅竹马暗恋成真','律政医疗投行精英双强','重生高考改写人生','金牌经纪人/导演捧红顶流','非遗国风设计师出圈','电竞女队冠军逆袭','都市合租烟火慢恋'],
   golden_fingers:['娱乐圈全网黑反转热搜体质','影后级共情共鸣演技光环','重生十年爆款剧本与热歌记忆','学霸过目不忘与思维导图脑','弹幕观众实时风向晴雨表','金牌制作人星探慧眼','直球发疯怼人必爆金句buff','顶级专业技能熟练度面板','重返高三错题全解先知','无外挂真实实力与细腻情感张力'],
   foundation_pillars:{
    era_and_stage:{label:'① 校园/娱乐圈/职场核心舞台',placeholder:'高三重点班、顶流恋综直播间还是红圈律所？女主开局面临什么全网黑或职场打压？'},
    core_rules:{label:'② 实力翻盘底牌与高光名场面',placeholder:'女主靠什么演技、作品、专业案子或学霸成绩完成一次次惊艳打脸？'},
    factions_and_conflict:{label:'③ 资本/绿茶对照组与心动CP线',placeholder:'拉踩买通稿的对家是谁？男主与女主的反差萌、默契扶持或久别重逢拉扯点是什么？'},
    narrative_iron_rules:{label:'④ 鲜活网感与青春细腻质感铁律',placeholder:'弹幕/职场对话鲜活真实不悬浮，拒绝降智雌竞与工业糖精！'}
   },
   seed_placeholder:'选填补充：想写恋综清醒发疯爆红、重返高三学霸逆袭还是律政医疗双强职场？留空可直接生成！'},
  {id:'穿书自救',label:'穿书自救',group:'穿书·年代·读心',channel:'female',tagline:'穿成恶毒女配 · 炮灰摆烂独美 · 改写剧情 · 救赎反派 · 手撕剧本',
   sub_genres:['穿成早死原配独美','恶毒女配摆烂返利','炮灰手撕原著剧本','救赎黑化美强惨反派','穿成反派大佬恶毒后妈','原著女主觉醒拒绝虐恋','穿进修仙文炮灰大师姐','穿进年代文炮灰对照组','给原著剧情批注改命','带反派全家集体上岸'],
   golden_fingers:['原书剧情批注改命笔','恶女摆烂反套路返利','关键节点弹幕剧透眼','协议脱身好感清零契','原著全本剧情先知记忆','反派黑化值实时晴雨表','拒绝走剧情违约暴富系统','改写角色命运功德商城','炮灰保命光环与真话卡','无系统纯靠清醒脑子手撕剧本'],
   foundation_pillars:{
    era_and_stage:{label:'① 原著狗血剧本与炮灰死局',placeholder:'女主穿进了什么书？按原剧情自己还有几天就会被坑死或净身出户？'},
    core_rules:{label:'② 脱身保命法则与反套路金手指',placeholder:'怎么打破原著剧情强修正力？摆烂/改字/剧透如何换来真金白银与生机？'},
    factions_and_conflict:{label:'③ 原著主角团与反派大佬博弈',placeholder:'原男女主的算计是什么？原本冷血的大反派为何对女主彻底改观？'},
    narrative_iron_rules:{label:'④ 清醒幽默与打脸反转铁律',placeholder:'女主拒绝恋爱脑，保持轻快吐槽网感与密集反转爽感。'}
   },
   seed_placeholder:'选填补充：穿成哪种炮灰女配或原配？想走摆烂独美还是手撕剧本？留空可直接生成！'},
  {id:'年代致富',label:'年代致富',group:'穿书·年代·读心',channel:'female',tagline:'七零八零重生 · 赶海囤货 · 随军大院 · 知青高考 · 实业女强',
   sub_genres:['八零赶海摆摊首富','七零随军大院逆袭','灵泉空间带全家吃肉','知青考大学返城翻盘','分家单干美食服装连锁','八零女厂长实业兴家','重生踢渣男嫁硬汉军官','年代文对照组炮灰翻身','海岛随军温馨养娃','九零南下深圳创业女王'],
   golden_fingers:['灵泉百货无限囤货空间','赶海山货寻宝探测眼','年代供销社跨时空交易','顶级厨艺裁缝致富手艺','四十年商业先知记忆','药膳医术悬壶致富','未来服装爆款设计图鉴','年代每日捡漏风口情报','随身保鲜物资储物柜','无空间纯靠清醒脑子与年代先知'],
   foundation_pillars:{
    era_and_stage:{label:'① 年代背景与生活烟火舞台',placeholder:'70/80年代的渔村、大院还是县城供销社？当时的物价票据与时代红利是什么？'},
    core_rules:{label:'② 致富手艺/空间机制与搞钱路线',placeholder:'第一桶金怎么赚（赶海/卤味/服装厂/倒腾物资）？怎么一步步做到万元户、大老板？'},
    factions_and_conflict:{label:'③ 极品吸血亲戚与硬汉忠犬靠山',placeholder:'开局逼婚占便宜的极品是谁？靠谱家人与护短硬汉男主如何并肩过日子？'},
    narrative_iron_rules:{label:'④ 年代烟火气与踏实爽感铁律',placeholder:'多写食物香气、数钞票细节与真实时代变迁，爽感温暖治愈。'}
   },
   seed_placeholder:'选填补充：想写七零随军大院还是八零赶海摆摊创业？留空可直接按确诊方向生成！'},
  {id:'读心团宠',label:'读心团宠',group:'穿书·年代·读心',channel:'female',tagline:'全家偷听心声 · 吃瓜剧透 · 满朝读心 · 奶团福宝 · 团宠翻盘',
   sub_genres:['全家偷听豪门吃瓜','满朝文武听见心声','奶团福宝带全家改命','吃瓜系统团宠躺赢','修仙宗门全员听见小师妹心声','满门忠烈听心声避死劫','娱乐圈直播偷听吃瓜','反派全家偷听我剧透','年代大院萌宝心声报喜','皇室全员偷听公主心声'],
   golden_fingers:['全家偷听吃瓜吐槽心声','满朝文武听见心声剧透','实时吃瓜爆料雷达系统','锦鲤气运团宠福星光环','反派全员觉醒洗白光环','弹幕吐槽变现百宝商城','全员结局剧本实时查阅器','听见心声好感度暴涨buff','动物植物八卦传声筒','吃瓜震惊值兑换绝世珍宝'],
   foundation_pillars:{
    era_and_stage:{label:'① 读心触发舞台与原定炮灰危机',placeholder:'豪门认亲宴还是古代金銮殿？女主和家人原本面临什么悲惨坑局？'},
    core_rules:{label:'② 心声泄露范围与吃瓜爆笑机制',placeholder:'谁能听见女主心声（全家/皇帝/反派）？女主为何迟迟没发现，从而制造顶级喜剧反差？'},
    factions_and_conflict:{label:'③ 虚伪渣反派与全员护短团宠组',placeholder:'有哪些绿茶/奸臣等着被心声扒皮？原本冷漠的家人听完心声后如何大型真香护短？'},
    narrative_iron_rules:{label:'④ 爆笑吃瓜与甜爽节奏铁律',placeholder:'每章必有高能吃瓜瓜田+家人憋笑听心声打脸名场面，全程零憋屈！'}
   },
   seed_placeholder:'选填补充：想写现代豪门全家读心，还是古代满朝文武听心声吃瓜？留空可直接生成！'},
  {id:'快穿攻略',label:'快穿攻略',group:'快穿·女强·幻想',channel:'female',tagline:'万渣朝凰 · 虐渣逆袭 · 无CP大女主 · 小世界改命 · 影视快穿',
   sub_genres:['万渣朝凰爽文虐渣','满级大佬退休快穿','无CP宿主专注事业','拯救小世界美强惨','影视剧女配快穿改命','帮炮灰原主逆袭复仇','切片宿命男主跨界重逢','快穿基建当女帝首富','宫斗宅斗年代轮番爽','反套路气哭系统快穿'],
   golden_fingers:['快穿满级大佬全能技能库','虐渣爽感功德积分商城','小世界时间静止脱离卡','气运剥夺与功德金光','原主记忆一键读取仪','真话药剂与因果反噬符','跨世界储物随身小空间','渣男悔恨值变现面板','无系统高维灵魂自主穿梭','原世界影视剧情全知记忆'],
   foundation_pillars:{
    era_and_stage:{label:'① 快穿局/时空锚点与任务规则',placeholder:'女主为何绑定快穿任务？任务结算、功德值与脱离小世界的规则是什么？'},
    core_rules:{label:'② 首个小世界原主执念与死局',placeholder:'第 1 个小世界是什么题材（如年代/豪门/古代/影视）？原主最痛的遗憾与必须打脸的对象是谁？'},
    factions_and_conflict:{label:'③ 渣男白莲对照组与高维主线',placeholder:'除了小世界虐渣，快穿局背后或灵魂碎片隐藏着什么贯穿全书的终极大悬念？'},
    narrative_iron_rules:{label:'④ 快节奏换地图与爽点闭环铁律',placeholder:'每个小世界控制在精炼篇幅内完成彻底爽感收束，无缝切入下一世界。'}
   },
   seed_placeholder:'选填补充：第一个快穿小世界想打脸哪种剧本？留空可直接按确诊方向生成！'},
  {id:'女强修仙',label:'女强修仙',group:'快穿·女强·幻想',channel:'female',tagline:'无CP大道独行 · 退宗剑修 · 小师妹卷王 · 丹阵神兽 · 女帝证道',
   sub_genres:['无CP剑修大道独行','退宗断情卷哭全仙门','被夺灵根反杀复仇','丹器符阵全能灵植','契约神兽团魂修仙','疯批师门欢乐养成','穿成修仙文炮灰大师姐','魔尊女帝霸气争霸','凡人女修稳健长生','玄门算命捉鬼大佬'],
   golden_fingers:['混沌剑骨百倍悟性面板','上古灵植丹道随身空间','契约神兽无限进化图鉴','卷王修行熟练度破限面板','因果瞳术看破虚妄破绽','玄门功德捉鬼算命罗盘','夺回气运反噬天骄印','上古剑尊残魂秘传传承','宗门气运养成团魂祭坛','无外挂纯粹坚韧剑心证道'],
   foundation_pillars:{
    era_and_stage:{label:'① 仙界宗门生态与退宗/破局切口',placeholder:'九大仙门还是玄门现代？女主开局被旧师门夺灵根或陷害的处境是什么？'},
    core_rules:{label:'② 剑道/丹阵境界与修炼成长线',placeholder:'女主的核心修为阶梯、灵植空间或剑道顿悟机制如何稳步晋升？'},
    factions_and_conflict:{label:'③ 偏心旧师门/强敌与护短新同门',placeholder:'昔日打压女主的偏心师尊师兄是谁？新宗门伙伴如何并肩高燃成长？'},
    narrative_iron_rules:{label:'④ 纯粹女强格局与无降智铁律',placeholder:'女主心智坚韧、不靠男性施舍破局，格局与战力同步起飞！'}
   },
   seed_placeholder:'选填补充：想写退宗剑修女强无CP、疯批新师门团魂还是现代玄门算命大佬？留空可直接生成！'},
  {id:'无限规则',label:'无限规则',group:'快穿·女强·幻想',channel:'female',tagline:'女频梦魇无限流 · 规则怪谈大佬 · 诡异民宿 · 末日囤货大女主',
   sub_genres:['女频梦魇直播无限流','冷艳大佬通关规则怪谈','诡异民宿/酒店经营流','惊悚逃生卡牌智斗','末日天灾百亿囤货大女主','公路列车求生女强','死亡副本双强联手','NPC诡异反被女主收服','无CP高智商无限求生','污染废土安全屋基建'],
   golden_fingers:['无限副本诡秘SSR卡牌库','红字污染规则勘误视界','无限储物百亿末日囤货空间','诡异民宿/安全屋无限升级','死亡回档三次复盘机会','诡异BOSS好感度强控印','直播打赏兑换保命神道具','万物隐藏线索高亮提示眼','概念级免疫必杀反制符','无外挂绝对冷静高智商推理'],
   foundation_pillars:{
    era_and_stage:{label:'① 无限副本/怪谈/末日倒计时舞台',placeholder:'梦魇直播副本、规则怪谈公寓还是天灾末日前七天？首轮致命危机是什么？'},
    core_rules:{label:'② 通关规则/卡牌技能与生存法则',placeholder:'副本守则漏洞、卡牌技能或安全屋升级机制如何运转？女主怎么建立绝对先手？'},
    factions_and_conflict:{label:'③ 诡异BOSS/人性恶人与可靠盟友',placeholder:'除了恐怖怪物，还有哪些背后捅刀的玩家或自私极品？谁是值得托付的强强搭档？'},
    narrative_iron_rules:{label:'④ 惊悚窒息感与大女主飒爽铁律',placeholder:'逻辑自洽、绝不圣母拖后腿，在高压惊悚氛围中把智斗反杀写得酣畅淋漓！'}
   },
   seed_placeholder:'选填补充：想写女频梦魇无限流、规则怪谈大佬还是天灾末日囤货安全屋？留空可直接生成！'},
  {id:'悬疑救赎',label:'悬疑救赎',group:'快穿·女强·幻想',channel:'female',tagline:'双强探案 · 时间循环 · 微表情共感 · 古代女仵作 · 双向救赎',
   sub_genres:['都市刑侦双强探案','死亡时间循环破局','古代女法医查悬案','犯罪心理侧写追凶','暗黑悬疑双向救赎','民国奇案侦探搭档','法医鉴证硬核断案','失忆密室逃脱揭秘','连环奇案单元剧','枕边人悬疑反转'],
   golden_fingers:['死亡时间循环回溯','现场微表情共感视界','凶案物证记忆拼图','古今法医验尸绝学','犯罪心理侧写推演脑','触摸遗物回溯三秒残影','谎言心跳频率敏锐听觉','古籍奇案法医学全录','双强搭档绝对默契直觉','无外挂硬核双强刑侦推理'],
   foundation_pillars:{
    era_and_stage:{label:'① 悬疑案发舞台与首案核心死局',placeholder:'现代雨夜都市还是古代京兆府？第 1 起核心命案的诡异现场与时间压力是什么？'},
    core_rules:{label:'② 推理线索链与特殊感知/循环机制',placeholder:'女主如何公平发现常人忽略的物证或循环规律，确保推理滴水不漏？'},
    factions_and_conflict:{label:'③ 幕后连环凶手与双强搭档羁绊',placeholder:'贯穿全书的幕后黑手是谁？男女主如何从互相试探走向生死托付？'},
    narrative_iron_rules:{label:'④ 悬疑张力与情感克制铁律',placeholder:'案情硬核、不降智、感情线在生死并肩中自然升温不喧宾夺主。'}
   },
   seed_placeholder:'选填补充：想写现代刑侦侧写、时间循环还是古代女仵作？留空可直接按确诊方向生成！'},
  {id:'星际幻想',label:'星际幻想',group:'快穿·女强·幻想',channel:'female',tagline:'星际机甲军校 · 兽世种田基建 · 西幻恶女魔法 · 哨向治愈 · 赛博废土',
   sub_genres:['星际军校机甲单兵女强','远古兽世种田基建团宠','西幻魔法学院恶女逆袭','星际SSS级向导精神安抚','赛博废土自然植物治愈','星际美食直播爆红全宇宙','星海女指挥官征战虫族','西幻公爵府先婚后爱','机械师手搓神级机甲','人鱼/龙族星际奇幻救赎'],
   golden_fingers:['SSS级精神力与机甲超频天赋','星际古地球美食与自然植物图鉴','神级机甲设计修理解析眼','远古兽世现代基建科技树','全系元素亲和魔法天赋','哨向精神海域深层净化力','星际黑市寻宝与废料修复炉','西幻原著恶女剧本先知记忆','星网全宇宙直播情绪值商城','无外挂纯粹铁血军校单兵实力'],
   foundation_pillars:{
    era_and_stage:{label:'① 星际联邦/西幻/兽世大舞台',placeholder:'帝国军校、污染废土、魔法学院还是远古兽世？女主开局面临什么底层困局？'},
    core_rules:{label:'② 精神力机甲/魔法/治愈成长体系',placeholder:'SSS级精神力、机甲制造、古地球自然治愈还是元素魔法如何一路封神？'},
    factions_and_conflict:{label:'③ 虫族异兽/权贵世家与并肩战友',placeholder:'星际皇室世家、虫族母巢或学院傲慢对手是谁？谁和女主强强联手燃爆全场？'},
    narrative_iron_rules:{label:'④ 宏大幻想画面感与爽感铁律',placeholder:'兼顾机甲轰鸣/魔法绚烂/美食香气与大女主飒爽格局，绝不沦为依附型恋爱文！'}
   },
   seed_placeholder:'选填补充：想写星际军校机甲女强、星际古地球美食、西幻魔法恶女还是兽世种田？留空可直接生成！'}
 ];
 function resolveChannelId(spec={}){
  const raw=String(spec?.channel||spec?.channelLabel||'').trim().toLowerCase();
  if(raw==='female'||raw.includes('女频'))return 'female';
  if(raw==='male'||raw.includes('男频'))return 'male';
  const g=GENRE_ALIAS_MAP[String(spec?.genre||'').trim()]||String(spec?.genre||'').trim();
  const hit=GENRE_MATRIX.find(x=>x.id===g);
  return hit?hit.channel:'male';
 }
 function getChannelGenres(channel='male',matrix=GENRE_MATRIX){
  const ch=channel==='female'?'female':'male';
  const list=Array.isArray(matrix)&&matrix.length?matrix:GENRE_MATRIX;
  return list.filter(x=>x&&x.channel===ch);
 }
 function getGenreCharter(genre='',channel='',matrix=GENRE_MATRIX){
  const list=Array.isArray(matrix)&&matrix.length?matrix:GENRE_MATRIX;
  const clean=GENRE_ALIAS_MAP[String(genre||'').trim()]||String(genre||'').trim();
  const exact=list.find(x=>x&&x.id===clean);
  if(exact&&(!channel||exact.channel===channel))return exact;
  if(exact&&!channel)return exact;
  const ch=channel==='female'?'female':'male';
  return list.find(x=>x&&x.channel===ch)||list[0];
 }
 const GENRE_BASE_SCORES={
  '诸天无限':[94,94],'玄幻修仙':[94,93],'都市异能':[93,93],'系统脑洞':[92,93],
  '历史权谋':[92,93],'年代重生':[92,92],'影视同人':[91,92],'诡道克系':[91,92],
  '都市神豪':[91,90],'科幻末世':[90,91],'规则怪谈':[90,90],'仙侠洪荒':[90,90],
  '奇幻领主':[89,90],'都市日常':[89,90],'游戏轻小说':[89,89],'军事谍战':[88,89],
  '穿书自救':[94,94],'年代致富':[93,93],'古言宅斗':[93,93],'女强修仙':[92,93],
  '读心团宠':[92,91],'无限规则':[91,92],'古言种田':[91,91],'现言豪门':[91,90],
  '快穿攻略':[90,91],'悬疑救赎':[90,91],'星际幻想':[90,91],'青春职场':[89,90]
 };
 const PLATFORM_GENRE_BOOSTS={
  fanqie:{
   '系统脑洞':[6,5],'都市异能':[5,5],'诸天无限':[4,4],'年代重生':[4,4],'都市神豪':[5,4],
   '规则怪谈':[4,4],'科幻末世':[3,3],'影视同人':[3,3],'历史权谋':[2,2],'玄幻修仙':[2,2],
   '都市日常':[2,1],'诡道克系':[1,1],
   '年代致富':[5,5],'读心团宠':[6,5],'穿书自救':[4,4],'现言豪门':[4,4],'古言种田':[4,3],
   '古言宅斗':[3,3],'快穿攻略':[3,2],'女强修仙':[2,2],'无限规则':[2,2]
  },
  qidian:{
   '玄幻修仙':[4,5],'诸天无限':[4,4],'历史权谋':[5,5],'诡道克系':[5,6],'仙侠洪荒':[4,4],
   '奇幻领主':[4,4],'科幻末世':[3,4],'都市日常':[3,3],'影视同人':[3,3],'游戏轻小说':[3,3],
   '年代重生':[2,2],'军事谍战':[2,2],
   '女强修仙':[6,5],'古言宅斗':[4,4],'无限规则':[5,4],'悬疑救赎':[4,4],'穿书自救':[3,3],
   '古言种田':[3,3],'星际幻想':[3,4]
  },
  jinjiang:{
   '穿书自救':[4,4],'无限规则':[6,6],'星际幻想':[6,5],'悬疑救赎':[5,5],'女强修仙':[5,5],
   '青春职场':[5,5],'古言宅斗':[3,3],'快穿攻略':[3,3],'古言种田':[2,3],'年代致富':[2,2],
   '诡道克系':[4,4],'诸天无限':[3,3],'历史权谋':[3,3],'游戏轻小说':[3,3]
  },
  qimao:{
   '都市神豪':[7,7],'年代重生':[6,6],'历史权谋':[5,5],'都市异能':[4,4],'系统脑洞':[4,3],
   '玄幻修仙':[3,3],'诸天无限':[3,2],'军事谍战':[3,2],
   '古言宅斗':[5,5],'年代致富':[5,5],'古言种田':[5,5],'现言豪门':[5,5],'读心团宠':[4,3],
   '穿书自救':[3,3]
  },
  feilu:{
   '影视同人':[7,6],'诸天无限':[4,4],'系统脑洞':[6,5],'游戏轻小说':[6,5],'奇幻领主':[5,5],
   '仙侠洪荒':[5,5],'都市异能':[4,3],'科幻末世':[3,3],
   '快穿攻略':[6,6],'读心团宠':[5,4],'穿书自救':[4,4],'星际幻想':[4,4]
  }
 };
 const PLATFORM_KEYWORD_BOOSTS={
  fanqie:[['长生',2,2],['情报',3,3],['词条',3,3],['脑洞',3,2],['神豪',3,2],['囤货',3,3],['赶山',3,2],['规则',2,2],['面板',2,2],['倒爷',3,2],['两界门',2,2],['同时穿越',3,3],['返现',2,2],['心声',3,3],['摆烂',2,2],['挂机',2,2],['直播',2,2],['弹幕',2,2]],
  qidian:[['长生',3,3],['影视',2,2],['诸天',2,2],['熟练度',3,3],['诡',3,3],['权谋',3,3],['工业',2,3],['两界',2,3],['巫师',2,3],['领主',2,2],['幕后',3,3],['百世',3,3],['模拟器',2,3],['凡人',2,3],['科举',2,2],['因果',2,3]],
  jinjiang:[['无限',3,3],['穿书',3,3],['星际',3,3],['救赎',3,3],['宿敌',3,3],['清醒',2,3],['摆烂',3,3],['悬疑',3,3],['无CP',2,3],['机甲',2,3],['非遗',2,3],['弹幕',3,2],['恶女',2,3],['马甲',2,2]],
  qimao:[['年代',3,3],['神豪',3,3],['宅斗',3,3],['种田',3,3],['赶海',3,2],['鉴宝',3,3],['医毒',3,3],['发家',3,3],['空间',2,3],['离婚',2,2],['退婚',2,2],['军工',2,2],['实业',2,3]],
  feilu:[['影视',3,3],['动漫',3,3],['满级',3,3],['悟性',3,3],['聊天群',3,3],['百倍',3,3],['洪荒',3,3],['全民',3,3],['同人',3,3],['同时穿越',3,3],['暴击',3,2],['无敌',2,2],['领主',2,2]]
 };
 function computeTrendBadge(heat,rec,isLive=false){
  if(isLive)return '新风口';
  if(heat>=97&&rec>=96)return '爆款王';
  if(heat>=95)return '飙升';
  if(rec>=95)return '高推';
  return '长青';
 }
 function scoreTrendItem(item,origIdx,platformId='fanqie'){
  const platKey=PLATFORM_GENRE_BOOSTS[platformId]?platformId:'fanqie';
  const isObj=item&&typeof item==='object';
  const name=String(isObj?(item.name||''):(item||'')).trim();
  const isLive=Boolean(isObj&&item.is_live);
  let heat,rec;
  if(isLive&&Number.isFinite(Number(item.heat_score))&&Number.isFinite(Number(item.rec_score))){
   heat=Math.max(84,Math.min(99,Math.round(Number(item.heat_score))));
   rec=Math.max(85,Math.min(99,Math.round(Number(item.rec_score))));
  }else{
   const baseH=Math.max(84,96-origIdx);
   const baseR=Math.max(85,96-Math.floor((origIdx*9)/10));
   let hb=0,rb=0;
   for(const [kw,dh,dr] of (PLATFORM_KEYWORD_BOOSTS[platKey]||[])){
    if(name.includes(kw)){hb=Math.min(3,hb+dh);rb=Math.min(3,rb+dr)}
   }
   const cap=isLive?99:98;
   heat=Math.max(84,Math.min(cap,baseH+hb));
   rec=Math.max(85,Math.min(cap,baseR+rb));
   if(isLive){heat=Math.max(97,heat);rec=Math.max(96,rec)}
  }
  const comp=Math.round((heat*0.55+rec*0.45)*100)/100;
  return {
   name,
   heat_score:heat,
   rec_score:rec,
   composite_score:comp,
   badge:computeTrendBadge(heat,rec,isLive),
   is_live:isLive,
   reason:String((isObj&&item.reason)||'').trim()||(isLive?'实时风口雷达捕获的最新高热方向':'当前平台近期高点击高完读验证方向'),
   updated_at:String((isObj&&item.updated_at)||''),
   _origIdx:origIdx
  };
 }
 function sortScoredEntries(list){
  return [...list].sort((a,b)=>{
   if(b.composite_score!==a.composite_score)return b.composite_score-a.composite_score;
   if(b.heat_score!==a.heat_score)return b.heat_score-a.heat_score;
   if(b.rec_score!==a.rec_score)return b.rec_score-a.rec_score;
   if(Boolean(b.is_live)!==Boolean(a.is_live))return a.is_live?-1:1;
   return (a._origIdx||0)-(b._origIdx||0);
  }).map(({_origIdx,...rest})=>rest);
 }
 function rankCatalogForPlatform(matrix=GENRE_MATRIX,gfLibrary=GOLDEN_FINGER_LIBRARY,platformId='fanqie'){
  const platKey=PLATFORM_GENRE_BOOSTS[String(platformId||'').trim().toLowerCase()]?String(platformId||'').trim().toLowerCase():'fanqie';
  const boosts=PLATFORM_GENRE_BOOSTS[platKey]||{};
  const srcMatrix=Array.isArray(matrix)&&matrix.length?matrix:GENRE_MATRIX;
  const scoredGenres=srcMatrix.map((g,gIdx)=>{
   const rawSubs=(Array.isArray(g.sub_genre_items)&&g.sub_genre_items.length)?g.sub_genre_items:(Array.isArray(g.sub_genres)?g.sub_genres:[]);
   const rawGfs=(Array.isArray(g.golden_finger_items)&&g.golden_finger_items.length)?g.golden_finger_items:(Array.isArray(g.golden_fingers)?g.golden_fingers:[]);
   const subItems=sortScoredEntries(rawSubs.map((it,idx)=>scoreTrendItem(it,idx,platKey)));
   const gfItems=sortScoredEntries(rawGfs.map((it,idx)=>scoreTrendItem(it,idx,platKey)));
   const liveCount=subItems.filter(x=>x.is_live).length+gfItems.filter(x=>x.is_live).length;
   const [bh0,br0]=GENRE_BASE_SCORES[g.id]||[89,89];
   const [dh,dr]=boosts[g.id]||[0,0];
   const cap=liveCount>0?99:98;
   const gHeat=Math.max(84,Math.min(cap,bh0+dh+(liveCount>0?1:0)));
   const gRec=Math.max(85,Math.min(cap,br0+dr+(liveCount>0?1:0)));
   const gComp=Math.round((gHeat*0.55+gRec*0.45)*100)/100;
   return {
    ...g,
    heat_score:gHeat,
    rec_score:gRec,
    composite_score:gComp,
    badge:computeTrendBadge(gHeat,gRec,liveCount>0),
    live_count:liveCount,
    sub_genres:subItems.map(x=>x.name),
    sub_genre_items:subItems,
    golden_fingers:gfItems.map(x=>x.name),
    golden_finger_items:gfItems,
    _origIdx:gIdx
   };
  });
  const maleGenres=sortScoredEntries(scoredGenres.filter(x=>x.channel==='male'));
  const femaleGenres=sortScoredEntries(scoredGenres.filter(x=>x.channel==='female'));
  const srcLib=gfLibrary&&typeof gfLibrary==='object'?gfLibrary:GOLDEN_FINGER_LIBRARY;
  const rankedLib={};
  for(const ch of ['male','female']){
   const cats=Array.isArray(srcLib[ch])&&srcLib[ch].length?srcLib[ch]:(GOLDEN_FINGER_LIBRARY[ch]||[]);
   rankedLib[ch]=cats.map(cat=>{
    const rawItems=(Array.isArray(cat.scored_items)&&cat.scored_items.length)?cat.scored_items:(Array.isArray(cat.items)?cat.items:[]);
    const scored=sortScoredEntries(rawItems.map((it,idx)=>scoreTrendItem(it,idx,platKey)));
    return {...cat,items:scored.map(x=>x.name),scored_items:scored};
   });
  }
  return {platform:platKey,genre_matrix:[...maleGenres,...femaleGenres],golden_finger_library:rankedLib};
 }
 const GENERIC_NAMES=new Set(['','未知','主角','我','你','他','她','第一人称','第二人称','第三人称','第三人称限知','第三人称全知','第三人称群像','旁白','上帝视角','多视角','全知视角','无','暂无','新人物','新地点','默认']);

 function getPovMeta(povId){
  return POVS.find(item=>item.id===povId)||POVS[0];
 }
 function getChannelMeta(channelId){
  return CHANNELS.find(item=>item.id===channelId||item.label===channelId)||CHANNELS[0];
 }
 function getPlatformMeta(platformId){
  const raw=String(platformId||'').trim().toLowerCase();
  if(!raw)return null;
  return PLATFORMS.find(p=>p.id===raw||p.label.toLowerCase()===raw||p.shortLabel.toLowerCase()===raw)||null;
 }
 function detectPlatformFromText(text){
  const s=String(text||'').trim();
  if(!s)return '';
  if(/(番茄|红果|抖音小说|fanqie)/i.test(s))return 'fanqie';
  if(/(七猫|免费小说|qimao)/i.test(s))return 'qimao';
  if(/(飞卢|feilu)/i.test(s))return 'feilu';
  if(/(晋江|jjwxc|jinjiang)/i.test(s))return 'jinjiang';
  if(/(起点|创世|阅文|qidian)/i.test(s))return 'qidian';
  return '';
 }
 function isFastDopaminePlatform(platformId){
  return ['fanqie','qimao','feilu'].includes(String(platformId||'').trim().toLowerCase());
 }
 function normalizeSpec(raw={}){
  const src=raw&&typeof raw==='object'?raw:{};
  const hint=String(src.hint||'').trim().slice(0,3000);
  const platMeta=getPlatformMeta(src.platform)||getPlatformMeta(detectPlatformFromText(hint));
  const platform=platMeta?platMeta.id:'';
  const platformLabel=platMeta?platMeta.label:'';
  const channelMeta=getChannelMeta(src.channel);
  const genre=String(src.genre||'玄幻修仙').trim().slice(0,40)||'玄幻修仙';
  const tropes=Array.isArray(src.tropes)
   ?[...new Set(src.tropes.map(x=>String(x||'').trim()).filter(Boolean))].slice(0,4)
   :[];
  const povMeta=getPovMeta(src.pov);
  const totalChapters=Math.max(3,Math.min(5000,Math.round(Number(src.totalChapters)||300)));
  const defaultVols=Math.max(1,Math.min(60,Math.round(totalChapters/50)||1));
  const totalVolumes=Math.max(1,Math.min(60,Math.round(Number(src.totalVolumes)||defaultVols)));
  const defaultWpc=platMeta?platMeta.defaultWpc:3000;
  const rawWpc=Number(src.wordsPerChapter);
  const wordsPerChapter=Math.max(1000,Math.min(10000,Math.round((Number.isFinite(rawWpc)&&rawWpc>0)?rawWpc:defaultWpc)));
  const scaleId=SCALES.some(s=>s.id===src.scaleId)?src.scaleId:'standard';
  const totalScaleId=TOTAL_SCALES.some(s=>s.id===src.totalScaleId)?src.totalScaleId:'';
  return {
   platform,
   platformLabel,
   presetId:String(src.presetId||src.preset_id||'').trim().slice(0,64),
   stylePresetId:String(src.stylePresetId||src.style_preset_id||'').trim().slice(0,64),
   channel:channelMeta.id,
   channelLabel:channelMeta.label,
   genre,
   tropes,
   goldenFinger:String(src.goldenFinger||'').trim().slice(0,1200),
   pov:povMeta.id,
   povLabel:povMeta.label,
   totalScaleId,
   totalChapters,
   totalVolumes,
   wordsPerChapter,
   totalWords:totalChapters*wordsPerChapter,
   scaleId,
   protagonistName:String(src.protagonistName||'').trim().slice(0,24),
   archetype:String(src.archetype||'').trim().slice(0,24),
   romance:String(src.romance||'').trim().slice(0,24),
   pacing:String(src.pacing||'').trim().slice(0,32),
   hint,
   savedAt:Number(src.savedAt||0)
  };
 }
 // 作者仍在向导内操作时，另一个窗口也可能修改本书。本机旧记录读不到时不可当成空值。
 function bookSpecSnapshot(projectId){
  try{
   const raw=localStorage.getItem(SPEC_KEY_PREFIX+projectId);
   if(raw===null)return {projectId,raw,spec:null};
   const parsed=JSON.parse(raw);
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error();
   if('wordsPerChapter' in parsed){
    const words=Number(parsed.wordsPerChapter);
    if(!Number.isFinite(words)||words<1000||words>10000)return {projectId,raw,unreadable:true,spec:normalizeSpec(parsed)};
   }
   return {projectId,raw,spec:normalizeSpec(parsed)};
  }catch{return {projectId,unreadable:true,spec:null}}
 }
 function loadBookSpec(projectId=typeof requestedProject==='string'?requestedProject:'default'){
  return bookSpecSnapshot(projectId).spec;
 }
 function saveBookSpec(projectId,spec,expected){
  const pid=projectId||(typeof requestedProject==='string'?requestedProject:'default');
  const current=bookSpecSnapshot(pid);
  if(expected?.unreadable||current.unreadable)throw new Error('本机开书规格未能读取，原记录已保留');
  if(expected&&(expected.projectId!==pid||expected.raw!==current.raw))
   throw new Error('本机开书规格已有变化，已保留其他窗口的设置');
  const clean=normalizeSpec({...spec,savedAt:Date.now()});
  const key=SPEC_KEY_PREFIX+pid,value=JSON.stringify(clean);
  try{
   localStorage.setItem(key,value);
   if(localStorage.getItem(key)!==value)throw new Error();
  }catch{throw new Error('本机开书规格未确认保存')}
  return clean;
 }
 function formatBookScaleSummary(spec){
  const s=normalizeSpec(spec);
  const wan=(s.totalWords/10000);
  const wanText=wan>=10?`${Math.round(wan)} 万字`:`${wan.toFixed(1).replace(/\.0$/,'')} 万字`;
  return `共 ${s.totalVolumes} 卷 · 预计 ${s.totalChapters} 章 · 单章 ${s.wordsPerChapter.toLocaleString()} 字 · 约 ${wanText}`;
 }
 function formatPovLabel(heroName,povId='third_limited'){
  const hero=cleanEntityName(heroName)||'主角';
  const meta=getPovMeta(povId);
  if(meta.id==='first_person')return `${hero}（第一人称「我」）`;
  if(meta.id==='second_person')return `${hero}（第二人称「你」）`;
  if(meta.id==='third_multi')return `${hero}（第三人称多视角）`;
  if(meta.id==='third_omniscient')return `${hero}（第三人称全知）`;
  return `${hero}（第三人称限知）`;
 }
 function suggestTitles(genre='玄幻修仙',tropes=[],platform=''){
  const rawG=String(genre||'').trim();
  const g=GENRE_ALIAS_MAP[rawG]||rawG;
  const t=Array.isArray(tropes)?tropes:[];
  const fast=isFastDopaminePlatform(platform);
  const pool=[];
  if(fast){
   if(g==='诸天无限')pool.push('诸天：从影视世界不死长生开始熬死万界','同时穿越：九十九个我共享万界成圣','诸天自由穿：无主神束缚，我从九叔世界成仙','诸天万界：从武侠影视一路苟到仙帝');
   if(g==='影视同人')pool.push('港综：从卧底开始，熬成香江地下教父','影视诸天：我在各大剧组世界长生不老','四合院：开局拒绝吸血，我靠手艺成大院神话');
   if(g==='年代重生')pool.push('重返1978：从长白山赶山打猎开始宠妻致富','重生1980：我靠倒腾物资干成香江首富','年代重工：让你修拖拉机，你手搓五代机？');
   if(g==='仙侠洪荒')pool.push('洪荒：截教大师兄，开局劝通天封山苟到无敌','王朝斩妖司：斩妖就涨百年道行，我劈碎天门','西游：我把九九八十一难改成了全员成圣路');
   if(g==='奇幻领主')pool.push('全民领主：我的最弱哥布林能无限合成神明','让你去守荒原边陲，你把领地建成魔法帝国？','巫师世界：开局生物芯片解析真理，我成至高');
   if(g==='都市日常')pool.push('文娱：让你写首口水歌，你把乐坛唱哭了？','国医圣手：急诊室一针回春，全院专家跪求收徒','鉴宝：开局地摊五十块，捡漏价值十亿国宝');
   if(g==='军事谍战')pool.push('抗战：让你守山头，你把独立团打成合成旅？','民国谍战：代号惊蛰，我把敌人老巢搬空了','让你去当炊事兵，你成全军最强特种兵王？');
   if(g==='古言种田')pool.push('逃荒荒年：我靠现代商超空间带全村顿顿吃肉','穿成农门恶毒长嫂，我靠摆摊美食成京城首富');
   if(g==='青春职场')pool.push('恋综发疯后，全网黑糊咖靠清醒语录爆红了','重返高三：甩开PUA学渣，我考上清北惊艳全场');
   if(g==='无限规则')pool.push('无限副本：别人尖叫逃命，冷面女王把BOSS气哭','末日天灾囤货百亿，我在安全屋里炫火锅看渣男冻哭');
   if(g==='星际幻想')pool.push('星际军校：废柴垃圾星少女手搓神级机甲杀穿联赛','穿到星际卖古地球美食，全宇宙元帅排队求加餐');
   if(g==='规则怪谈')pool.push('规则怪谈：我的选项有点叛逆','国运怪谈：我能看见被诡异涂改的真规则','让你遵守夜班守则，你反手给院长开病历？');
   if(g==='都市异能')pool.push('高武：让你觉醒废品，你反手掏出核武？','全民转职：我把生活技能练成灭世神技','退婚当天，我的强化面板直接点满级','都市高武：每日三条神级情报，我截胡全城机缘');
   if(g==='都市神豪')pool.push('亏成首富：让你败家，你做成世界五百强？','每天三条未来情报，我从摆摊干成商业巨鳄','神豪：让你去收购破厂，你造出光刻机了？');
   if(g==='系统脑洞')pool.push('让你代管新兵连，全成特种兵王了？','概念神技：只要敢放狠话，必被我反手秒杀','反派破防就暴击，我靠嘴毒把全网气疯');
   if(g==='玄幻修仙')pool.push('让你去当杂役，你把老祖宗炼成了丹？','长生修仙：我把凡人功法肝到了大帝境','宗门签到百年，出山那天举世跪迎','退婚后，我觉醒了无限掠夺词条面板');
   if(g==='诡道克系')pool.push('诡异修仙：我的功法副作用全转给敌人','民俗诡道：开局把纸人扎成阴间大帝','克系序列：别人掉理智我把邪神当电池');
   if(g==='历史权谋')pool.push('让你去流放边关，你把荒城建成帝国首都？','穿成败家皇子，我造出火炮横推天下','大明：开局剧透土木堡，老朱连夜换太子');
   if(g==='科幻末世')pool.push('极寒末世：我的钢铁移动堡垒能无限升级','灾变前七天：我打造百亿地下方舟横扫末日','废土机械飞升：我手搓机甲横推亿万尸潮');
   if(g==='游戏轻小说')pool.push('穿成游戏隐藏NPC，我靠玩家打工干成神明','第四天灾：我召唤沙雕玩家把异界帝国肝崩了','开服前一年：我把全服最终BOSS收成小弟');
   if(g==='读心团宠')pool.push('全家偷听我心声，炮灰真千金成了团宠','满朝文武听我心声吃瓜，皇帝连夜抄了奸臣家','我只想躺平吃瓜，全豪门听见心声全员觉醒了');
   if(g==='现言豪门')pool.push('离婚分走百亿后，我的顶级大佬马甲全掉了','闪婚冷面大佬后，我的马甲天天在掉','真千金断亲暴富，五个哥哥悔红了眼');
   if(g==='年代致富')pool.push('重返1982：踹掉渣男后我靠赶海成首富','七零随军：娇软知青靠灵泉空间带全家吃肉','八零大院：我摆摊卖卤味成全国连锁老板');
   if(g==='古言宅斗')pool.push('抄家流放前，我搬空皇宫库房去种田','重生换亲嫁纨绔，我竟成了摄政王心尖宠','满门忠烈被流放，我带物资空间杀回京城');
   if(g==='穿书自救')pool.push('穿成早死原配，我揣百亿赡养费独美气疯男女主','恶毒女配拒绝走剧情后，全家反派都来抱大腿');
   if(g==='快穿攻略')pool.push('快穿：满级大佬专替炮灰手撕所有渣男剧本','快穿虐渣：她拒绝恋爱脑，每个世界都登顶巅峰');
   if(g==='女强修仙')pool.push('退宗后，被夺灵根的我靠混沌剑骨杀成仙界第一','小师妹她拒当恋爱脑，一剑斩碎全宗门飞升路');
   if(g==='悬疑救赎')pool.push('第七次时间循环，我亲手撕开完美凶手的伪装','侧写师：他撒谎眨眼那秒，我已经锁死凶案真相');
  }
  if(t.includes('无限流')||g==='诸天无限')pool.push('诸天万界打捞人','从零号副本掠夺词条开始','维度裂隙远征队','诸天终极试炼场');
  if(t.includes('系统流')||t.includes('面板加点'))pool.push('从凡人面板开始加点长生','我的词条能无限合成','熟练度面板：一剑开天门','觉醒神级面板后我一路横推');
  if(t.includes('规则怪谈')||g==='规则怪谈')pool.push('规则怪谈：我的选项有点叛逆','十三号公寓生存守则','今晚十二点别回头看镜子');
  if(t.includes('苟道长生'))pool.push('修仙：从外门药童苟到纪元终结','长生不死：我躲在藏经阁签到万年');
  if(t.includes('幕后黑手')||t.includes('迪化误解流'))pool.push('我真没想当幕后黑手','他们都以为我是隐世剑圣');
  if(t.includes('穿书/反派自救')||t.includes('重生/穿越'))pool.push('穿成反派师尊后我拒绝走剧情','重回灾变前七天：我屯满十亿物资');
  if(t.includes('宗门/领地基建'))pool.push('从破败山门建起万古仙朝','废土领主：从零重建钢铁星港');
  const byGenre={
   '玄幻修仙':['问鼎长生界','一剑斩天门','太虚炼道图','万劫长青'],
   '都市异能':['高武纪元：我靠词条一路横推','霓虹之下无凡人','序列零：城市守夜人','超凡复苏从今晚开始'],
   '都市神豪':['实业大亨','风口狙击手','大国制造','从零开始亏成首富'],
   '系统脑洞':['概念级破局者','叛逆模拟器','离谱词条大师','脑洞进化论'],
   '诸天无限':['长生从影视诸天开始','诸天慢行者','万界锚点','同时穿越共享万界'],
   '影视同人':['港综从九龙开始','影视长生客','江湖蝴蝶效应','美漫世界长生录'],
   '年代重生':['林海猎人1979','黄金年代1982','香江大亨','重工崛起'],
   '仙侠洪荒':['稳健证道洪荒','青山斩妖录','聊斋问道客','太上剑经'],
   '奇幻领主':['灰堡领主','黑鸦巫师塔','魔导与蒸汽','北境封神'],
   '都市日常':['华娱黄金时代','悬壶济世录','鬼市掌眼人','重返十八岁'],
   '军事谍战':['孤岛惊蛰','太行铁旅','王牌战术官','战争之王'],
   '古言种田':['青禾小食肆','荒年春风','锦绣田园','山野食肆'],
   '青春职场':['盛夏白瓷','红圈交锋','星河入戏','玫瑰法庭'],
   '无限规则':['梦魇逃生指南','零号安全屋','猩红游轮守则','红字公寓'],
   '星际幻想':['星海第一单兵','废土绿洲','玫瑰与魔导','苍穹哨向'],
   '规则怪谈':['十三号公寓守则','零点红字','夜班规则','十日终局'],
   '科幻末世':['深空九号幸存者','红月纪元：铁幕方舟','失控星轨','灾变后的第七座城'],
   '历史权谋':['大明海疆风云','山河借兵','寒门宰辅','江山入局'],
   '诡道克系':['旧日灯塔守望者','诡秘序列：不可名状的回响','疯人院里的星象师','纸扎诡仙'],
   '游戏轻小说':['我把全服BOSS练成了小弟','异界领主职业面板','第四天灾降临前夜','隐藏NPC日志'],
   '古言宅斗':['朱雀坊谋','凤阙春深','锦衣藏锋','长乐未央计'],
   '现言豪门':['玫瑰与暗涌','顶峰相见','京港旧梦','并购案里的前任'],
   '穿书自救':['拒绝当炮灰','改命批注','反派自救指南','恶女独美'],
   '年代致富':['八零渔村致富记','山野食肆小掌柜','春风渡大院','红星小食肆'],
   '读心团宠':['满门听我心声','吃瓜剧透日记','今天也在心里剧透','心声改命'],
   '快穿攻略':['万界逆袭局','炮灰改命录','星海快穿者','反派退散'],
   '女强修仙':['一剑问大道','霜寒仙途','梦魇卡牌','太玄剑尊'],
   '悬疑救赎':['第七次循环','无声侧写','长安女仵作','暴雨夜证词'],
   '奇幻西幻':['灰塔魔导书','霜龙与银冠','蒸汽与炼金纪元']
  }[g]||['风起江城','山河破局','星海旧约','破晓之城'];
  return [...new Set([...pool,...byGenre])].slice(0,6);
 }
 function buildSpecSummaryLine(spec){
  const s=normalizeSpec(spec);
  const tropeText=s.tropes.length?s.tropes.join(' + '):'传统主线';
  const platPrefix=s.platformLabel?`${s.platformLabel} · `:'';
  return `${platPrefix}${s.channelLabel} · ${s.genre} · ${tropeText} · ${s.povLabel} · ${formatBookScaleSummary(s)}`;
 }
 function buildSpecDirective(spec){
  if(!spec)return '';
  const s=normalizeSpec(spec);
  const povMeta=getPovMeta(s.pov);
  const parts=[`【叙事人称铁律】${povMeta.rule}`];
  if(s.platformLabel){
   const fastTip=isFastDopaminePlatform(s.platform)?'（手机端易读、长短段交替呼吸、高频推进与即时爽点反馈，禁文青腔与连续碎句拍电报）':'';
   parts.push(`【目标发书平台】${s.platformLabel}${fastTip}`);
  }
  const tags=[s.channelLabel,s.genre,...s.tropes].filter(Boolean).join(' / ');
  const styleBits=[s.archetype?`主角底色：${s.archetype}`:'',s.romance?`感情线：${s.romance}`:'',s.pacing?`节奏：${s.pacing}`:''].filter(Boolean).join('；');
  parts.push(`【题材流派与节奏】${tags}${styleBits?`；${styleBits}`:''}。`);
  if(s.goldenFinger)parts.push(`【核心金手指/机制】${s.goldenFinger.slice(0,110)}`);
  return parts.join('\n').slice(0,300);
 }
 function resolveWizardMaxTokens(tier=0,configuredMax=0,modelCaps=null){
  const userMax=Math.max(0,Math.min(128000,Math.round(Number(configuredMax)||0)));
  const capOut=Math.max(0,Math.min(128000,Math.round(Number(modelCaps?.maxOutputTokens||modelCaps?.max_output_tokens||0)||0)));
  if(tier<=-2)return 4096;
  if(tier===-1)return 8192;
  if(tier>=1)return Math.min(128000,Math.max(userMax,capOut,64000));
  return Math.min(128000,Math.max(userMax,capOut||32768));
 }
 function buildDirectionPrompt(bookTitle,spec,{compact=false}={}){
  const s=normalizeSpec(spec);
  const povMeta=getPovMeta(s.pov);
  const tropeText=s.tropes.length?s.tropes.join('、'):'不限（结合题材自然发挥）';
  const formatRule=compact
   ?'【输出格式】请只输出严格合法的 JSON 对象（不要附加解释性前后缀或 Markdown 围栏）；因当前接口单次输出容量有限，请保持表达凝练清晰以确保 JSON 完整闭合。'
   :'【输出格式】请只输出严格合法的 JSON 对象，不要附加额外寒暄或 Markdown 围栏；无需刻意压缩字数，请充分展开核心冲突、开局黄金三章钩子反转与贯穿全书的长线伏笔。';
  const lines=[
   `【开书立项构思】作者正在立项一部名为《${bookTitle}》的新书，请严格围绕以下立项设定构思：`,
   s.platformLabel?`- 目标发书平台：${s.platformLabel}`:'',
   `- 频道定位：${s.channelLabel}｜题材大类：${s.genre}`,
   `- 核心流派/玩法：${tropeText}${s.goldenFinger?`｜核心金手指或世界规则：${s.goldenFinger}`:''}`,
   `- 叙事人称与视角：${povMeta.label}（${povMeta.desc}）`,
   `- 全书预计篇幅：${formatBookScaleSummary(s)}（请按该体量设计足以支撑全书的长线核心冲突与升级/破局路径）`,
   `- 主角设定：${s.protagonistName?`暂定主角名「${s.protagonistName}」，`:''}${s.archetype?`性格底色「${s.archetype}」｜`:''}${s.romance?`感情线「${s.romance}」｜`:''}${s.pacing?`行文节奏「${s.pacing}」`:'节奏随目标平台与题材自由定调'}`,
   s.hint?`- 作者补充脑洞：${s.hint}`:'',
   `请返回严格符合 JSON 契约的 directions 数组（3 个截然不同且紧扣上述流派、人称与体量的高吸引力故事方向），每项必须包含 name（格式「方向名：含主角姓名、核心舞台与一句话高概念卖点」）、cost（核心冲突与必须付出的代价）、surprise（开局黄金三章钩子与反转）、foreshadowing（贯穿全书的关键长线伏笔）。`,
   formatRule
  ];
  return lines.filter(Boolean).join('\n');
 }
 function buildPlanningInitial(bookTitle,premise,spec,counts){
  const s=normalizeSpec(spec);
  const povMeta=getPovMeta(s.pov);
  const tropeText=s.tropes.length?s.tropes.join(' + '):'传统剧情';
  const batchCh=(counts?.volumes||1)*(counts?.chapters_per_volume||10);
  const audience=`${s.channelLabel}读者（偏好：${s.genre} / ${tropeText} / ${s.romance}）`;
  const tone=`${s.genre} · ${tropeText} · ${povMeta.label} · ${s.pacing}`;
  const contract=[
   `【全书立项总览】《${bookTitle}》｜${s.channelLabel} · ${s.genre} · 流派：${tropeText}`,
   `【叙事人称铁律】${povMeta.rule}`,
   `【全书篇幅与节奏】全书预计 ${formatBookScaleSummary(s)}；本次先精细展开开局前 ${batchCh} 章细纲，必须为后续卷留足地图升级/主线拓展空间，禁止提前把终极底牌写完。`,
   `【主角与感情线】${s.protagonistName?`主角：${s.protagonistName}；`:''}性格底色：${s.archetype}；感情线：${s.romance}；行文节奏：${s.pacing}。`,
   s.goldenFinger?`【核心金手指/底层规则】${s.goldenFinger}`:'',
   `【质量红线】人物动机合理不降智，每章结尾留下追读钩子，伏笔前后呼应。`
  ].filter(Boolean).join('\n');
  return {premise,genre:s.genre,audience,tone,contract,counts};
 }
 function salvageTruncatedDirections(rawText,title,genre='',hint='',spec=null){
  const text=String(rawText||'').trim();
  if(!text)return {recoveredCount:0,directions:[]};
  const keyIdx=text.indexOf('"directions"');
  const arrStart=text.indexOf('[',keyIdx>=0?keyIdx:0);
  if(arrStart<0)return {recoveredCount:0,directions:[]};
  const objects=[];
  let inStr=false,escaped=false,depth=0,objStart=-1;
  for(let i=arrStart+1;i<text.length;i+=1){
   const ch=text[i];
   if(inStr){
    if(escaped){escaped=false;continue}
    if(ch==='\\'){escaped=true;continue}
    if(ch==='"')inStr=false;
    continue;
   }
   if(ch==='"'){inStr=true;continue}
   if(ch==='{'){
    if(depth===0)objStart=i;
    depth+=1;
   }else if(ch==='}'){
    if(depth>0){
     depth-=1;
     if(depth===0&&objStart>=0){
      const snippet=text.slice(objStart,i+1);
      try{
       const obj=JSON.parse(snippet);
       if(obj&&typeof obj==='object'&&(obj.name||obj.title||obj.premise||obj.cost)){
        objects.push(obj);
       }
      }catch{}
      objStart=-1;
     }
    }
   }else if(ch===']'&&depth===0){
    break;
   }
  }
  if(!objects.length)return {recoveredCount:0,directions:[]};
  const parsed=parseDirections({directions:objects},title,genre,hint,spec);
  for(let idx=objects.length;idx<parsed.length;idx+=1){
   parsed[idx]={...parsed[idx],tag:'补充备选方案'};
  }
  return {recoveredCount:objects.length,directions:parsed};
 }
 function buildSpecRecord(bookTitle,spec,premise=''){
  const s=normalizeSpec(spec);
  const povMeta=getPovMeta(s.pov);
  const tropeText=s.tropes.length?s.tropes.join('、'):'传统主线';
  return {
   type:'规则',
   name:`《${bookTitle||'本作'}》立项档案与叙事铁律`,
   aliases:['开书立项','全书规则','叙事视角铁律','发书平台铁律'],
   description:[
    s.platformLabel?`【目标发书平台】${s.platformLabel}`:'',
    `【频道与题材】${s.channelLabel} · ${s.genre}`,
    `【核心流派】${tropeText}`,
    `【叙事人称】${povMeta.label} — ${povMeta.rule}`,
    `【全书预计规模】${formatBookScaleSummary(s)}`,
    (s.protagonistName||s.archetype||s.romance||s.pacing)?`【主角与节奏】${[s.protagonistName,s.archetype,s.romance?`感情线：${s.romance}`:'',s.pacing?`节奏：${s.pacing}`:''].filter(Boolean).join('｜')}`:'',
    s.goldenFinger?`【核心金手指/世界机制】${s.goldenFinger}`:'',
    premise?`【核心故事主线】${String(premise).slice(0,260)}`:''
   ].filter(Boolean).join('\n')
  };
 }

 function buildOfflineDirections(title,genre='',hint='',spec=null){
  const book=String(title||'未命名长篇').trim()||'未命名长篇';
  const s=spec?normalizeSpec({...spec,genre:genre||spec.genre,hint:hint||spec.hint}):null;
  const g=String(genre||s?.genre||'').trim()||'长篇剧情';
  const extra=String(hint||s?.hint||'').trim();
  const tropeList=s?.tropes||[];
  const tropeTag=tropeList.length?tropeList.slice(0,2).join('·'):'';
  const tropeClause=tropeList.length?`结合「${tropeList.join(' + ')}」核心玩法${s?.goldenFinger?`（${s.goldenFinger.slice(0,60)}）`:''}，`:'';
  const povClause=s?`采用${getPovMeta(s.pov).label}叙事，`:'';
  const suffix=extra?`（融入灵感：${extra.slice(0,80)}）`:'';
  const leadByGenre={
   '玄幻修仙':['许长生','玄岳宗外门','残破青铜鼎'],
   '都市异能':['陈野','江城老武馆','万物词条强化面板'],
   '诸天无限':['周阔','零号中转站','主神漏洞提示器'],
   '悬疑推理':['沈知微','南江第七码头','失踪案旧档'],
   '古风言情':['姜明月','长安朱雀坊','先帝密诏'],
   '古言宫斗':['谢知意','长乐宫东阁','前朝玉玺密诏'],
   '现言豪门':['温时安','京海云顶大厦','三年前的婚约协议'],
   '科幻末世':['韩叙','深空九号港','失控方舟核心'],
   '历史权谋':['顾明远','金陵东宫','军饷亏空案'],
   '历史架空':['顾明远','北境雁门关','流放地工业蓝图'],
   '克苏鲁诡异':['陆明舟','海雾十三号灯塔','旧日守则手抄本'],
   '游戏异界':['苏野','新手村黑铁广场','隐藏职业转职卷轴'],
   '年代种田':['许念安','东海青溪渔村','随身赶海探宝视野'],
   '奇幻西幻':['艾伦','灰塔法师学院','禁咒羊皮卷'],
   '轻小说':['白羽','樱川学园','异界契约书']
  }[g]||['江照','临江老城区','神秘奇物'];
  const hero=s?.protagonistName||leadByGenre[0];
  const [,place,macguffin]=leadByGenre;
  const fastPlat=isFastDopaminePlatform(s?.platform);
  const mechLabel=tropeList.includes('无限流')?'高危规则副本'
   :tropeList.includes('系统流')?'爽感升级系统'
   :tropeList.includes('规则怪谈')?'叛逆生存守则'
   :tropeList.includes('面板加点')?'无限词条加点面板'
   :macguffin;
  const fallbackTitles=suggestTitles(g,tropeList,s?.platform||'');
  return [
   {
    id:'dir-1',tag:`${tropeTag?tropeTag+' · ':''}${fastPlat?'开局即爽 · 强反差打脸':'强冲突逆袭'}`,
    title:fastPlat?`《${fallbackTitles[0]||book}》`:`《${book}》· 绝境反击线`,
    suggested_title:fastPlat?(fallbackTitles[0]||book):book,
    premise:`${povClause}${tropeClause}在${place}，${s?.archetype||'果决干脆'}的${hero}被当众羞辱踩低之际，当场激活「${mechLabel}」，三百字内直接反杀打脸，全场鸦雀无声，从此一路横向起飞。${suffix}`,
    protagonist:hero,location:place,
    conflict:fastPlat?`前脚踩翻势利眼和恶毒对照组，后脚更高级别的世家天骄与大势力找上门来送经验，爽点层层放大绝不憋屈。`:`表面上是生存与升级危机，实则卷入高位势力的长线博弈，每一次破局都伴随真实代价。`,
    hook:`第一章结尾，${hero}刚借「${mechLabel}」当众爆出惊人数值碾压全场，隐藏在暗处的真正大佬当场失态拍案。`
   },
   {
    id:'dir-2',tag:`${tropeTag?tropeTag+' · ':''}${fastPlat?'迪化脑补 · 全员震惊':'智斗信息差'}`,
    title:fastPlat?`《${fallbackTitles[1]||book}》`:`《${book}》· 迷局破规线`,
    suggested_title:fastPlat?(fallbackTitles[1]||book):book,
    premise:`${povClause}${tropeClause}围绕「${book}」的突发异变打破了${place}的平静。${hero}手握关于「${mechLabel}」的唯一隐藏玩法，利用信息差步步先手，把所有人玩弄于股掌之中。${suffix}`,
    protagonist:hero,location:place,
    conflict:fastPlat?`主角明明只想低调用外挂薅羊毛，结果每次出手都让全城/全网大佬疯狂脑补他是绝世高人。`:`每个看似帮忙的人都在隐瞒规则真相，线索越深入，越动摇${hero}原本坚信的阵营立场。`,
    hook:`关键人物留下一句颠覆认知的秘密后现身，所有人的目光瞬间聚焦到了${hero}身上。`
   },
   {
    id:'dir-3',tag:`${tropeTag?tropeTag+' · ':''}${fastPlat?'双向暴富 · 滚雪球起飞':'成长升级线'}`,
    title:fastPlat?`《${fallbackTitles[2]||book}》`:`《${book}》· 步步登顶线`,
    suggested_title:fastPlat?(fallbackTitles[2]||book):book,
    premise:`${povClause}${tropeClause}手握「${mechLabel}」的${hero}从${place}底层起步，在一次次关键节点与阵营博弈中疯狂滚雪球攒足底牌，${s?.romance?`以「${s.romance}」为主线`:'节奏利落干脆'}一路杀穿旧秩序。${suffix}`,
    protagonist:hero,location:place,
    conflict:`旧有既得利益者绝不容许新变数崛起，${hero}每升一阶都迎来更大舞台与更丰厚回报。`,
    hook:`首战告捷之际，更高层级的入场通知书砸在桌上，更大的风浪与机缘同时到来。`
   }
  ];
 }

 function parseDirections(raw,title,genre='',hint='',spec=null){
  const fallback=buildOfflineDirections(title,genre,hint,spec);
  const items=[];
  const structured=raw&&typeof raw==='object'?raw.structured:null;
  const rawList=Array.isArray(structured?.directions)?structured.directions:Array.isArray(raw?.directions)?raw.directions:null;
  if(rawList&&rawList.length){
   rawList.slice(0,3).forEach((entry,idx)=>{
    const base=fallback[idx]||fallback[0];
    if(typeof entry==='string'&&entry.trim()){
     const clean=entry.trim();
     items.push({...base,id:`dir-ai-${idx+1}`,tag:`AI 推荐方向 ${idx+1}`,title:`方向 ${idx+1}`,premise:clean});
    }else if(entry&&typeof entry==='object'){
     const rawName=String(entry.name||entry.title||'').trim();
     const cost=String(entry.cost||entry.conflict||entry.obstacle||'').trim();
     const surprise=String(entry.surprise||entry.hook||entry.twist||'').trim();
     const foreshadow=String(entry.foreshadowing||'').trim();
     const explicitPremise=String(entry.premise||entry.summary||entry.description||entry.direction||entry.core||entry.content||'').trim();
     const premise=explicitPremise||[rawName,cost?`核心代价：${cost}`:'',surprise?`悬念反转：${surprise}`:'',foreshadow?`关键伏笔：${foreshadow}`:''].filter(Boolean).join('；');
     if(!premise)return;
     const shortTitle=(rawName||`方向 ${idx+1}`).split(/[：:——\-]/)[0].trim().slice(0,36)||`方向 ${idx+1}`;
     const heroMatch=premise.match(/(?:主角|舵手|少年|少女|侦探|调查官|修士)[：:\s为是叫]?([\u4e00-\u9fa5]{2,3}?)(?=[在与和被从于的将把向为因以到对给让却竟已正重追发收进出登乘来去，。：:；;\s]|$)/);
     const placeMatch=premise.match(/(?:在|于|舞台[：:\s]?)([\u4e00-\u9fa5]{2,7}?(?:码头|城|港|宗|府|殿|塔|院|镇|岛|宫|坊|域|站|船))/);
     items.push({
      id:`dir-ai-${idx+1}`,
      tag:String(entry.tag||entry.style||entry.angle||`AI 推荐方向 ${idx+1}`).trim().slice(0,24),
      title:shortTitle,
      premise:premise.slice(0,600),
      protagonist:String(spec?.protagonistName||entry.protagonist||entry.hero||entry.pov||heroMatch?.[1]||base.protagonist).trim().slice(0,40),
      location:String(entry.location||entry.setting||placeMatch?.[1]||base.location).trim().slice(0,40),
      conflict:(cost||base.conflict).slice(0,240),
      hook:(surprise||base.hook).slice(0,240)
     });
    }
   });
  }else{
   const text=String(typeof raw==='string'?raw:raw?.text||'').trim();
   if(text&&!text.startsWith('【离线走向卡】')){
    const chunks=text.split(/\n(?=(?:[1-3][.、）)]|[A-C][\s:：、]|方向[一二三1-3]))/g).map(s=>s.trim()).filter(s=>s.length>14);
    chunks.slice(0,3).forEach((chunk,idx)=>{
     const base=fallback[idx]||fallback[0];
     const firstLine=chunk.split('\n')[0].replace(/^(?:[1-3][.、）)]|[A-C][\s:：、]|方向[一二三1-3][:：\s]*)/,'').trim();
     items.push({...base,id:`dir-ai-${idx+1}`,tag:`AI 推荐方向 ${idx+1}`,title:firstLine.slice(0,36)||`方向 ${idx+1}`,premise:chunk.slice(0,600)});
    });
   }
  }
  while(items.length<3)items.push(fallback[items.length]);
  return items.slice(0,3);
 }

 function buildOfflineBlueprint({title,genre='',direction,counts={volumes:1,chapters_per_volume:10,scenes_per_chapter:2},volumeOffset=0,spec=null}){
  const book=String(title||'未命名长篇').trim()||'未命名长篇';
  const s=spec?normalizeSpec({...spec,genre:genre||spec.genre}):null;
  const g=String(genre||s?.genre||'长篇小说').trim()||'长篇小说';
  const dir=direction||buildOfflineDirections(book,g,'',s)[0];
  const volCount=Math.max(1,Math.min(1000,Number(counts.volumes)||1));
  const chPerVol=Math.max(1,Math.min(10000,Number(counts.chapters_per_volume)||10));
  const scPerCh=Math.max(1,Math.min(200,Number(counts.scenes_per_chapter)||2));
  const hero=s?.protagonistName||dir.protagonist||'主角';
  const povText=s?formatPovLabel(hero,s.pov):hero;
  const place=dir.location||'核心舞台';
  const beatTemplates=[
   ['风起初遇','打破平静，抛出核心危机、流派机制与主角目标','危机露头，留下第一个不得不查的疑点'],
   ['暗流试探','主角初次动用底牌应对阻力并摸清对手规则','意外发现看似无关的人竟牵涉其中'],
   ['初尝代价','执行第一次破局计划，拿到首波爽点同时付出代价','新敌人或更高层规则骤然浮出水面'],
   ['线索交汇','旧线索与新变数交叉，揭开局部真相','背后真正的主导势力第一次露出轮廓'],
   ['局势反转','原本可靠的依仗突然失效，逼主角改弦更张','主角被迫做出一个无法回头的危险选择'],
   ['绝境反击','利用先前埋下的信息差与筹码主动反杀','赢下小局却引来更高层面的反扑'],
   ['暗线浮现','配角秘密或旧案真相曝光，改写阵营站队','主角发现真正的风险藏在身边'],
   ['中盘升级','冲突从个人安危升级为大局博弈','倒计时启动，必须赶在对手前夺回先机'],
   ['决战前夜','集结筹码与盟友，敲定孤注一掷的破局方案','临行前突生变故，原定底牌被人提前识破'],
   ['卷末高潮','正面破局揭晓本卷核心谜底，兑现伏笔与成长','尘埃落定之际，指向下一卷的更大风暴出现']
  ];
  const volumes=[];
  for(let vi=0;vi<volCount;vi+=1){
   const vNum=volumeOffset+vi+1;
   const volId=`vol_wiz_${Date.now().toString(36)}_${vNum}`;
   const chapters=[];
   for(let ci=0;ci<chPerVol;ci+=1){
    const globalCh=volumeOffset*chPerVol+vi*chPerVol+ci+1;
    const beat=beatTemplates[ci%beatTemplates.length];
    const chId=`plan_wiz_${vNum}_${ci+1}_${Date.now().toString(36)}`;
    const scenes=[];
    for(let si=0;si<scPerCh;si+=1){
     scenes.push({
      id:`scene_wiz_${vNum}_${ci+1}_${si+1}_${Date.now().toString(36)}`,
      title:si===0?`开场：${beat[0]}`:`转折：推进与留钩`,
      goal:si===0?beat[1]:beat[2],
      location:place,
      pov:povText
     });
    }
    chapters.push({
     id:chId,
     title:`第 ${globalCh} 章 ${beat[0]}`,
     goal:beat[1],
     pov:povText,
     hook:beat[2],
     scenes
    });
   }
   volumes.push({
    id:volId,
    title:`第 ${vNum} 卷 ${vNum===1?'风云初起':vNum===2?'暗局破冰':`终章风云 · ${vNum}`}`,
    summary:`围绕《${book}》核心主线展开第 ${vNum} 卷冲突：${dir.conflict||dir.premise}`.slice(0,500),
    chapters
   });
  }
  const initialMeta=s?buildPlanningInitial(book,dir.premise,s,counts):null;
  return {
   premise:dir.premise,
   genre:g,
   audience:initialMeta?.audience||'中文长篇小说读者',
   tone:initialMeta?.tone||`${g} · 节奏明快、悬念递进`,
   contract:initialMeta?.contract||'人物动机合理不降智，伏笔前后呼应，每章结尾留下追读钩子。',
   outline:`《${book}》主线：${dir.premise}\n${s?`立项定位：${buildSpecSummaryLine(s)}\n`:''}核心冲突：${dir.conflict||''}\n开篇钩子：${dir.hook||''}`.trim(),
   volumes
  };
 }

 function cleanEntityName(raw){
  const text=String(raw||'').trim().replace(/[（(][^）)]*[）)]/g,'').split(/[、,，/｜|·\s]/)[0].trim();
  if(!text||text.length>24||GENERIC_NAMES.has(text))return '';
  return text;
 }

 function extractStarterRecords(blueprint,existingRecords=[],direction=null,spec=null){
  const existing=new Set((Array.isArray(existingRecords)?existingRecords:[]).map(r=>String(r?.name||'').trim().toLocaleLowerCase()));
  const people=new Map();
  const places=new Map();
  const addPerson=(raw,note)=>{
   const name=cleanEntityName(raw);
   if(!name||existing.has(name.toLocaleLowerCase())||people.has(name)||people.size>=6)return;
   people.set(name,note);
  };
  const addPlace=(raw,note)=>{
   const name=cleanEntityName(raw);
   if(!name||existing.has(name.toLocaleLowerCase())||places.has(name)||places.size>=4)return;
   places.set(name,note);
  };
  const s=spec?normalizeSpec(spec):null;
  const heroName=s?.protagonistName||direction?.protagonist;
  if(heroName){
   addPerson(heroName,`【身份阵营】核心主角${s?`（${s.archetype} · ${getPovMeta(s.pov).label}）`:''}\n【核心欲望】${String(direction?.premise||blueprint?.premise||'推进主线目标').slice(0,120)}${s?.goldenFinger?`\n【金手指/底牌】${s.goldenFinger.slice(0,120)}`:''}\n---\n由专业开书立项向导自动建立，可在设定库随时细化。`);
  }
  if(direction?.location){
   addPlace(direction.location,`【地理位置】开篇核心舞台\n【视觉与氛围】${String(direction.conflict||'充满张力与暗流').slice(0,120)}\n---\n由专业开书立项向导自动建立。`);
  }
  (blueprint?.volumes||[]).forEach(vol=>{
   (vol?.chapters||[]).forEach(ch=>{
    if(ch?.pov)addPerson(ch.pov,`【身份阵营】视角人物（初登场：${ch.title||'规划章节'}）\n【核心欲望】${String(ch.goal||'').slice(0,120)}\n---\n由全书规划自动提炼。`);
    (ch?.scenes||[]).forEach(sc=>{
     if(sc?.pov)addPerson(sc.pov,`【身份阵营】场景人物（初登场：${ch.title||'规划章节'}）\n【核心欲望】${String(sc.goal||'').slice(0,120)}\n---\n由全书规划自动提炼。`);
     if(sc?.location)addPlace(sc.location,`【地理位置】故事关键场景（初登场：${ch.title||'规划章节'}）\n【核心规则】${String(sc.goal||'').slice(0,120)}\n---\n由全书规划自动提炼。`);
    });
   });
  });
  const records=[];
  people.forEach((description,name)=>records.push({type:'人物',name,aliases:[],description}));
  places.forEach((description,name)=>records.push({type:'地点',name,aliases:[],description}));
  if(s){
   const specCard=buildSpecRecord(s.bookTitle||'',s,blueprint?.premise||direction?.premise||'');
   if(!existing.has(specCard.name.toLocaleLowerCase()))records.push(specCard);
  }
  return records;
 }

 function isDefaultPlaceholderChapter(ch){
  if(!ch?.id||ch.status&&ch.status!=='草稿'||ch.volume_id||ch.plan_id||ch.scenes?.length)return false;
  if(['chapter_goal','scene_plan','pov','hook','foreshadowing_op','recap','next_brief','volume_title']
   .some(field=>String(ch[field]??'').trim()))return false;
  const title=String(ch.title||''),body=String(ch.body||'');
  if(title==='第一章')return !body;
  if(title!=='第一章 还没有开始的故事')return false;
  return !body||body==='把故事写在这里。\n\n提示：先写一个你最想看到的场景，不必一次写好。';
 }

 function isDefaultPlaceholderRecord(rec){
  if(!rec?.id||rec.aliases?.length||rec.known_by?.length||rec.private||rec.available_from||
   rec.valid_start||rec.valid_end||rec.knowledge_scope?.known_by?.length||rec.knowledge_scope?.private)return false;
  const {name,description,type}=rec;
  return (name==='新人物'&&(!type||type==='人物')&&description==='记录人物的欲望、秘密和变化。')||
   (name==='新地点'&&(!type||type==='地点')&&description==='记录这里的气味、规则与冲突。');
 }

 function computeChapterStep({configured=false,backendOnline=true,busy=false,draft=null,chapter=null,chapters=[],pendingMemoryCount=0,bookStatus='writing'}){
  const list=Array.isArray(chapters)?chapters:[];
  const total=list.length;
  const doneCount=list.filter(c=>c?.status==='完成').length;
  const chIndex=chapter?list.findIndex(c=>c.id===chapter.id):-1;
  const displayNo=chIndex>=0?chIndex+1:1;
  const progressText=total?`第 ${displayNo}/${total} 章 · 已完成 ${doneCount} 章`:'尚未建章';
  const bodyChars=Array.from(String(chapter?.body||'').replace(/\s/g,'')).length;
  const unfinishedRemaining=list.filter(c=>c&&c.id!==chapter?.id&&c.status!=='完成').length;

  const archivedTextIssue=()=>total&&doneCount===total&&list.some(c=>{
   let count=0;
   for(const ch of String(c.body||''))if(!/\s/.test(ch)&&++count===60)return false;
   return true;
  });
  const checkArchivedText=()=>{
   return {key:'check_archived_text',badge:'标为完成的正文待核对',progressText:`共 ${total} 章 · 有正文不足 60 字`,
    summary:'标为完成的章节中有空章或不足 60 字的正文，请先核对。',
    primaryLabel:'核对终稿问题',primaryAction:'finalCheck',primaryDisabled:false,
    secondaryLabel:'',secondaryAction:''};
  }
  if(bookStatus==='complete'){
   if(archivedTextIssue())return checkArchivedText();
   return {key:'book_complete',badge:'全书已完稿',progressText,summary:'所有章节已收尾，可以随时导出电子书或续写番外新卷。',
    primaryLabel:'🏁 终稿检查与导出电子书',primaryAction:'finalCheck',primaryDisabled:false,
    secondaryLabel:'＋ AI 续规划下一卷',secondaryAction:'extendPlan'};
  }
  if(!chapter){
   return {key:'no_chapter',badge:'待开书',progressText,summary:'点右侧专业立项向导，定好题材、流派、人称与篇幅即可一键生成大纲与章节。',
    primaryLabel:'✨ 专业 AI 开书向导',primaryAction:'openWizard',primaryDisabled:false,
    secondaryLabel:'',secondaryAction:''};
  }
  const proseDraft=draft&&(!draft.task||['continue','polish'].includes(draft.task))&&!draft.failed&&!draft.error&&!['failed','canceled','unknown'].includes(draft.status)?draft:null;
  if(busy||(proseDraft&&!proseDraft.complete&&proseDraft.decision==='pending')){
   const rounds=proseDraft?.progress?.rounds?` · 第 ${proseDraft.progress.rounds} 轮`:'';
   const chars=proseDraft?.text?` · 已产出 ${Array.from(proseDraft.text.replace(/\s/g,'')).length} 字`:'';
   return {key:'generating',badge:'AI 写作中',progressText,summary:`正在按本章大纲与已确认设定生成正文${rounds}${chars}…`,
    primaryLabel:'AI 正在写作中…',primaryAction:'showCandidate',primaryDisabled:true,
    secondaryLabel:'展开查看实时内容',secondaryAction:'showCandidate'};
  }
  if(proseDraft&&proseDraft.complete&&proseDraft.decision==='pending'&&!proseDraft.truncated){
   const draftChars=Array.from(String(proseDraft.text||'').replace(/\s/g,'')).length;
   return {key:'adopt_ready',badge:'候选待采纳',progressText,summary:`AI 已产出 ${draftChars.toLocaleString()} 字正文候选，审阅确认后即可写入本章。`,
    primaryLabel:'✓ 审阅采纳',primaryAction:'adopt',primaryDisabled:false,
    secondaryLabel:'详情',secondaryAction:'showCandidate'};
  }
  if(chapter.status==='完成'&&unfinishedRemaining===0&&total>0){
   if(archivedTextIssue())return checkArchivedText();
   if(list.some(c=>c.review_status&&c.review_status!=='passed')){
    return {key:'check_chapter_review',badge:'章节审查待核对',progressText,
     summary:'章节已标为完成，仍有审查未通过或需要重新核对。',
     primaryLabel:'核对终稿问题',primaryAction:'finalCheck',primaryDisabled:false,
     secondaryLabel:'',secondaryAction:''};
   }
   return {key:'all_chapters_done',badge:'全部章节已完成',progressText,summary:`全书 ${total} 章已全部完成！可以立即做终稿体检并导出整本小说，或继续规划下一卷。`,
    primaryLabel:'🏁 终稿体检并导出电子书',primaryAction:'finalCheck',primaryDisabled:false,
    secondaryLabel:'＋ AI 续规划下一卷',secondaryAction:'extendPlan'};
  }
  if(bodyChars<60&&chapter.status!=='完成'){
   if(!configured){
    return {key:'need_model',badge:'待写本章',progressText,summary:'本章已准备好大纲框架；连好 AI 模型即可一键写 3,000 字长章，或先试用离线示例。',
     primaryLabel:'⚙️ 先连接 AI 模型',primaryAction:'openSettings',primaryDisabled:false,
     secondaryLabel:'试用离线候选',secondaryAction:'generateChapter'};
   }
   return {key:'write_chapter',badge:'待写本章',progressText,
    summary:chapter.chapter_goal?`本章目标：${chapter.chapter_goal.slice(0,46)}${chapter.chapter_goal.length>46?'…':''}`:'已载入本章与前文资料，点一下即可按大纲直接生成正文。',
    primaryLabel:'✦ AI 按大纲写本章',primaryAction:'generateChapter',primaryDisabled:!backendOnline,
    secondaryLabel:'🤖 编辑部接力',secondaryAction:'openMultiAgent'};
  }
  if(pendingMemoryCount>0){
   return {key:'confirm_memory',badge:'记忆待确认',progressText,summary:`本章正文已有 ${bodyChars.toLocaleString()} 字，还有 ${pendingMemoryCount} 条新事实待确认后进入长篇记忆。`,
    primaryLabel:`🧠 确认本章记忆（${pendingMemoryCount} 条）`,primaryAction:'openMemory',primaryDisabled:false,
    secondaryLabel:'继续 AI 续写',secondaryAction:'generateChapter'};
  }
  if(chapter.status!=='完成'){
   const isLast=unfinishedRemaining===0;
   return {key:'finish_chapter',badge:'可归档推进',progressText,
    summary:`本章已写 ${bodyChars.toLocaleString()} 字，${isLast?'当前目录只剩本章待归档，归档后可核对终稿':'确认满意后点一下即可归档并自动切到下一章开写'}。`,
    finalCheckAfterFinish:isLast,primaryLabel:isLast?'🏁 归档本章，进入终稿检查':'→ 归档本章，开写下一章',primaryAction:'finishChapter',primaryDisabled:false,
    secondaryLabel:'🧠 提取章后记忆',secondaryAction:'chapterAnalysis'};
  }
  const nextUnfinished=list.find(c=>c&&c.status!=='完成');
  return {key:'jump_next',badge:'本章已标完成',progressText,
   summary:nextUnfinished?`本章已标完成，下一待写章节是《${nextUnfinished.title}》。`:'本章已标完成。',
   primaryLabel:nextUnfinished?`→ 去写《${nextUnfinished.title.slice(0,14)}》`:'🏁 终稿检查与导出',
   primaryAction:nextUnfinished?'jumpNextUnfinished':'finalCheck',primaryDisabled:false,
   secondaryLabel:'＋ AI 续规划下一卷',secondaryAction:'extendPlan'};
 }

 function recommendConceptionPreset(spec={}){
  const s=normalizeSpec(spec);
  const explicitPlat=getPlatformMeta(spec?.platform)?.id||detectPlatformFromText(spec?.hint||s.hint);
  if(explicitPlat==='fanqie'||explicitPlat==='qimao'||explicitPlat==='feilu')return 'fanqie-golden3-hook';
  if(explicitPlat==='jinjiang')return 'jinjiang-tension-cast';
  if(explicitPlat==='qidian')return 'qidian-platinum-pitch';
  const g=String(s.genre||'');
  const tropes=Array.isArray(s.tropes)?s.tropes:[];
  if(s.channel==='suspense'||['悬疑推理','克苏鲁诡异','诡道克系','规则怪谈','悬疑救赎','无限规则'].includes(g)||tropes.includes('规则怪谈')||tropes.includes('克系序列晋升'))return 'mystery-rule-closedloop';
  if(s.channel==='female'||['古言宫斗','古言宅斗','古言种田','现言豪门','青春职场','年代种田','年代致富','穿书自救','读心团宠','快穿攻略','女强修仙','星际幻想'].includes(g))return 'jinjiang-tension-cast';
  if(s.channel==='literary'||['历史架空','历史权谋','军事谍战'].includes(g)||tropes.includes('硬核智斗权谋'))return 'historical-grit-strategy';
  if(['都市异能','都市神豪','都市日常','系统脑洞','年代重生'].includes(g)||tropes.includes('系统流')||tropes.includes('面板加点')||tropes.includes('退婚/废柴逆袭')||tropes.includes('迪化误解流'))return 'fanqie-golden3-hook';
  if(['玄幻修仙','仙侠洪荒','诸天无限','影视同人','奇幻领主','游戏异界','游戏轻小说','科幻末世','奇幻西幻'].includes(g))return 'qidian-platinum-pitch';
  return 'snowflake-savethecat';
 }
 function composeConceptionPreview({title='',seedIdea='',spec={},systemPrompt='',stagePrompt='',stageLabel='三向商业内投构思'}={}){
  const s=normalizeSpec({...spec,hint:seedIdea||spec?.hint||''});
  const povMeta=getPovMeta(s.pov);
  const chId=resolveChannelId(s);
  const gc=getGenreCharter(s.genre,chId);
  const tropeText=s.tropes.length?s.tropes.join('、'):'结合题材自由发挥';
  const titleLine=String(title||'').trim()?`《${String(title).trim()}》`:'（暂未填书名，由 AI 拟定 3 个高点击商业书名）';
  const userPreview=[
   String(stagePrompt||'').trim(),
   '',
   `【立项确诊单 · ${stageLabel}】`,
   `- 锁定频道：${chId==='female'?'女频言情（已隔离男频套路）':'男频连载（已物理隔离偷听心声/团宠等女频套路）'}`,
   `- 目标发书平台：${s.platformLabel||'通用商业连载（自动适配）'}`,
   `- 锁定题材：${gc.label}（${gc.tagline}）`,
   `- 书名：${titleLine}`,
   `- 规格：${buildSpecSummaryLine(s)}`,
   `- 叙事视角铁律：${povMeta.label}（${povMeta.rule}）`,
   `- 细分流派：${tropeText}${s.goldenFinger?`｜锁定金手指：${s.goldenFinger}`:''}`,
   `- 主角与底色：${s.protagonistName?`暂定「${s.protagonistName}」，`:''}${[s.archetype,s.romance?`感情线：${s.romance}`:'',s.pacing?`节奏：${s.pacing}`:''].filter(Boolean).join('｜')||'随目标平台与题材自然定调'}`,
   `- 补充脑洞：${String(seedIdea||s.hint||'').trim()||'（已留空，AI 将严格围绕上述四维确诊方向发散）'}`
  ].join('\n');
  return {
   system:String(systemPrompt||'').trim(),
   user:userPreview
  };
 }

 return {
  PLATFORMS,CHANNELS,GENRES,TROPES,POVS,TOTAL_SCALES,WORDS_PER_CHAPTER_OPTIONS,SCALES,ARCHETYPES,ROMANCES,PACINGS,
  CHANNEL_TONES,GOLDEN_FINGER_LIBRARY,GENRE_ALIAS_MAP,GENRE_MATRIX,
  getPlatformMeta,detectPlatformFromText,isFastDopaminePlatform,rankCatalogForPlatform,
  getPovMeta,getChannelMeta,resolveChannelId,getChannelGenres,getGenreCharter,normalizeSpec,bookSpecSnapshot,loadBookSpec,saveBookSpec,formatBookScaleSummary,formatPovLabel,
  suggestTitles,buildSpecSummaryLine,buildSpecDirective,resolveWizardMaxTokens,buildDirectionPrompt,buildPlanningInitial,buildSpecRecord,
  buildOfflineDirections,parseDirections,salvageTruncatedDirections,buildOfflineBlueprint,extractStarterRecords,
  isDefaultPlaceholderChapter,isDefaultPlaceholderRecord,computeChapterStep,
  recommendConceptionPreset,composeConceptionPreview
 };
})();

globalThis.MoyuStudioBookWizard=MoyuStudioBookWizard;
