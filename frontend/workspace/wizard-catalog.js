'use strict';

// 题材库与局部优化。

const AUTHOR_FALLBACK_CONCEPTION_PRESETS=[
 {
  id:'qidian-platinum-pitch',name:'起点白金 · 黄金十问商业内投立项套',badge:'起点男频首推',
  channel_fit:'起点玄幻修仙 / 家族修仙 / 都市灵异 / 科幻末世',linked_suite_id:'qidian-xuanhuan-power',
  summary:'对标起点资深责编内投十问：高概念差异化、带硬代价的金手指、分卷换地图阶梯、智商在线反派与防崩盘长线格局。',
  system_prompt:'你是一位拥有十年起点中文网签约与畅销榜经验的资深频道总编辑与长篇架构师。\n【起点立项核心标准】\n1. 书名大气凝练有信任感：采用 4–7 字意象流（如《玄鉴仙族》《夜无疆》《捞尸人》）或 7–12 字反套路精悍设定流（如《苟在武道世界成圣》《没钱修什么仙？》），拒绝廉价口水标题党。\n2. 差异化与纵深感：开篇迅速立住核心卖点，同时为 100 万字以上留足世界观层次与换地图空间。\n3. 金手指边界清晰：写明机制玩法、升级阶梯与合理约束，防止中后期战力通胀崩盘。\n4. 活人群像不降智：反派与配角有真实利益动机与鲜明性格，杜绝文青企划黑话（如“利益断层线、执律司、回声测试”）。\n5. 反 AI 重名：除非作者指定，严禁使用「林尘、陆沉、陈默、沈砚、林岚、苏清雪、顾言、叶凡、萧炎、裴长夜、周临渊、傅斯年、青云宗、雾港」等机器高频重名。\n6. 严格遵守作者选定的视角、平台与篇幅；只输出严格合法的 JSON 对象，不加任何寒暄。',
  directions_prompt:'请围绕作者的点子与规格，按起点签约内投标准构思 3 套气质与破局路径截然不同的商业立项方案：\n- 方案 1：主打【高概念强冲突逆袭 + 清晰体系升级】；\n- 方案 2：主打【信息差智斗 / 反套路破局 + 势力博弈】；\n- 方案 3：主打【家族/基建/群像成长 + 长线世界观揭秘】。\n每套方案必须给出符合起点审美的拟定书名、一句话高概念卖点、扎实故事主线、立体主角与开局对手、具体可落地的金手指机制与边界、黄金三章逐章爆点、长线大伏笔，以及毒舌主编的真实内投评分（0-100）与防崩盘忠告。',
  bible_prompt:'请按起点高订长篇标准输出立体企划、设定卡与开局细纲：保证世界观与力量体系自洽、金手指前中后期可演进、黄金三章抓住内投编辑、前 12–15 万字铺出极具期待感的上架高潮，用干净鲜活的创作语言表达，拒绝空泛黑话。'
 },
 {
  id:'fanqie-golden3-hook',name:'爆款快节奏 · 黄金开局与强钩子立项套',badge:'快节奏信息流首推',
  channel_fit:'高完读强钩子快节奏通用（自动按男频/女频与所选题材精准隔离）',linked_suite_id:'fanqie-fast-hook',
  summary:'10–16 字直白抓人书名、开篇 300 字见冲突亮外挂、零憋屈趣味触发条件、听书顺耳与首卷阶梯验证节奏。',
  system_prompt:'你是深谙 2025–2026 番茄小说巅峰榜、CTR 点击率、35%+ 听书（TTS）习惯与 10 万字验证期算法的头部爆款主编。\n【番茄爆款生死铁律】\n1. 书名广告牌：10–16 字大白话强钩子直显题材身份与爽感预期（跳过 4–7 字文青短名与《XX录》《XX档案》）。\n2. 零憋屈趣味金手指：0.5 秒看懂且首章能用，触发条件写成趣味规则或博弈阀门（不强加折寿/吐血/失忆虐主）。\n3. 竖屏听书顺耳：主语清晰大白话、具象可画面化，起顺口正常人名，跳过企划黑话与电视剧汇报腔。\n4. 首卷四阶段商业漏斗（⚠️ 仅管第 1 卷前期验书，绝不是全书大结局）：黄金三章（1-3章前300字进冲突）→ 2万字首测（4-10章）→ 5-6万字首秀PK（11-30章）→ 10万字验证期首卷大高潮（31-50章推开第2卷，全书按总卷数长线控盘）；只输出严格合法 JSON。',
  directions_prompt:'紧扣作者确诊频道、细分题材与金手指跑道，按高点击率、高完读与听书习惯构思 3 套一眼上头、不同切入角的方案：给出 10–16 字高点击率大白话书名、直白爽点钩子、零憋屈金手指玩法、开局对手、黄金三章逐章节奏、支撑百万字跨卷升维大期待感与主编评分。',
  bible_prompt:'请严格用番茄爆款实操大白话展开设定、总纲与章纲：严守本书确诊的频道、细分题材与专属地基四柱，全程零文青黑话、零抽象电视剧梗概、零折寿虐主憋屈设定、零跨频跨题材串味；全书总纲与分卷路线必须严格按作者设定的百万字多卷总篇幅长线控盘，其中第 1 卷节奏对齐「黄金三章加书架（1-3章）→ 2万字首测保完读（4-10章）→ 5-6万字新书首秀PK（11-30章）→ 10万字验证期首卷大高潮（31-50章，绝不是全书结局，必须推开第2卷更大舞台）」；每章适配 2000 字竖屏听书短章，写清直白吸睛章名、开篇 300 字切口、实利落袋与章末硬卡点钩子。'
 },
 {
  id:'mystery-rule-closedloop',name:'诡秘悬疑 · 规则怪谈与公平线索立项套',badge:'悬疑智斗专精',
  channel_fit:'悬疑推理 / 规则怪谈 / 克苏鲁诡异 / 无限副本',linked_suite_id:'mystery-rule-horror',
  summary:'正常秩序里的细微错位、可推演守则漏洞、公平物证链与反转闭环，拒绝主角凭空瞎猜。',
  system_prompt:'你是精通规则怪谈、中式民俗诡异、克苏鲁序列与高智商推理的首席策划主编。\n【诡秘悬疑立项铁律】\n1. 诡异感来自「熟悉日常里的微小错位」，异常守则或超自然规则须自洽且留有可推演漏洞，破局依靠前文可见线索、时间差或条文漏洞。\n2. 按目标平台匹配书名与语域（快节奏信息流直白抓人 vs 精品连载冷峻氛围）；自然起顺口人名、避开常见套名，只输出合法 JSON。',
  directions_prompt:'请围绕作者点子，构思 3 套逻辑扎实、画面感极强、让人忍不住往下追读的悬疑/怪谈立项方案：\n- 方案 1：封闭空间致命规则怪谈 + 规则漏洞逆向反杀；\n- 方案 2：现实日常异变调查 + 信息差智斗反转；\n- 方案 3：诡秘超凡世界观 + 层层剥开的终极真相。\n写清贴合目标平台的吸睛书名、一句话高概念钩子、主角鲜明职业与特殊能力/应对手段、首案核心规则矛盾、黄金三章层层升级的悬念反转、长线大伏笔，以及主编打分与排雷点评。',
  bible_prompt:'请展开为清晰的悬疑/规则怪谈企划、角色与规则卡及逐章施工图：明确核心诡异规则与可利用漏洞、真线索与合理误导、主角智斗反制动作以及每章令人脊背发凉或拍案叫绝的章尾反转。'
 },
 {
  id:'snowflake-savethecat',name:'雪花十步 × 救猫咪 · 百万字严密骨架套',badge:'全题材通用',
  channel_fit:'全题材长篇通用 / 节奏与人物双驱动',linked_suite_id:'flagship-deslop-serial',
  summary:'融合雪花写作法与商业节拍：从高概念出发，确保人物动机立得住、事件因果咬合、每卷有高潮升级，拒绝流水账与套话。',
  system_prompt:'你是一位精通中文网文连载节奏与国际商业故事架构的金牌总编辑。\n【商业故事骨架铁律】\n1. 人物欲望与对手博弈鲜明，剧情由因果推演咬合，每阶段胜利顺势推开更大舞台与更刺激的悬念。\n2. 贴合目标平台书名规律与活人语言质感，起顺口自然人名、避开常见套名，只返回严格合法 JSON。',
  directions_prompt:'请围绕作者点子，构思 3 套结构扎实、辨识度极高的商业立项方案：\n- 方案 1：强冲突快切入 + 迫切目标倒计时；\n- 方案 2：身份反差/秘密底牌 + 爽感反转博弈；\n- 方案 3：成长升级/势力发展 + 震撼人心的长线真相。\n写清符合目标平台规律的书名、一句话高概念、主角与强劲对手、核心能力/破局筹码、黄金三章推进节点、长线伏笔与主编锐评。',
  bible_prompt:'请将选定方案扎实落地为清晰可读的总纲、设定卡与逐章细纲：语言自然生动，确保每章都有明确的冲突目标、实质阻力、爽感或转折结果与强追读钩子。'
 },
 {
  id:'jinjiang-tension-cast',name:'高口碑女频 · 宿命人设拉扯与群像套',badge:'女频情感张力',
  channel_fit:'古言宅斗 / 现言破镜 / 救赎拉扯 / 群像成长',linked_suite_id:'jinjiang-emotional-subtext',
  summary:'高辨识度人设反差、立场错位拉扯、事业与感情双线咬合与有血肉配角群像，杜绝工业糖精。',
  system_prompt:'你是深耕高收藏高口碑与爆款女频赛道的资深情感与群像总编辑。\n【女频爆款立项铁律】\n1. 主角独立清醒有辨识度，CP 身份错位与情感推拉咬合事业/搞钱/破局事件交锋（告别悬浮工业糖精与爹味台词）。\n2. 按目标平台精准适配书名与节奏，起顺口自然人名、避开常见套名，只输出合法 JSON。',
  directions_prompt:'请围绕作者点子，构思 3 套人设极具记忆点、情感张力与爽感兼具的女频商业立项方案：\n- 方案 1：身份错位 / 双强极限拉扯 + 危机被迫绑定；\n- 方案 2：清醒大女主逆风搞钱/复仇 + 偏爱护短火葬场；\n- 方案 3：秘密马甲 / 穿书读心 / 重生改命 + 温暖群像团宠。\n写透适配目标平台的吸睛书名、高概念卖点、主角鲜活人设、核心 CP 或对手、破局筹码/金手指、黄金三章极具张力的初遇与立威桥段、长线伏笔与主编打分。',
  bible_prompt:'请将选定女频方案展开为高口碑总纲、鲜活人物关系卡与双线章纲：确保每章既有痛快的现实事件/事业推进，又有细腻戳人的关系拉扯或情感高光，彻底杜绝男频式粗暴套话与低智雌竞。'
 },
 {
  id:'historical-grit-strategy',name:'历史争霸 · 时代风云与智斗破局立项套',badge:'历史权谋厚重',
  channel_fit:'历史架空 / 朝堂权谋 / 边疆基建 / 战争争霸',linked_suite_id:'literary-historical-grit',
  summary:'扎根真实钱粮、兵马、官制与资源博弈，敌我皆老辣务实，绝不儿戏化权谋。',
  system_prompt:'你是精通历史架空、朝堂权谋、边疆争霸与历史脑洞基建的资深连载总编辑。\n【历史争霸立项铁律】\n1. 冲突落在真实具体的钱粮、兵权、税赋、科举、军工基建或生存危机上，对手盟友各有老辣算盘，破局靠见识、谋略或降维打击。\n2. 书名与语域按目标平台适配；起顺口自然人名、避开常见套名，只返回严格合法 JSON。',
  directions_prompt:'请围绕作者点子，构思 3 套格局清晰、冲突锋利的历史/争霸立项方案：\n- 方案 1：底层小官/流放皇子硬核破案或边关基建逆袭；\n- 方案 2：财政/军工降维打击，以实利聚势逐鹿天下；\n- 方案 3：世家倾轧与朝堂暗战，借大势反客为主掀桌。\n写透适配目标平台的书名、一句话卖点、主角破局手段、首局政敌与派系、黄金三章紧凑入局钩子、长线暗线与主编点评。',
  bible_prompt:'请展开为扎实的历史争霸总纲、派系人物档案卡与开局卷章细纲：写清时代困局、主角破局实招、势力升级路线与每章极具爽感或悬念的推进节点。'
 }
];

async function authorFetchConceptionCatalog(force=false,platformId=''){
 const platKey=String(platformId||'').trim().toLowerCase();
 if(authorConceptionCatalogCache&&!force&&(!platKey||authorConceptionCatalogPlatform===platKey))return authorConceptionCatalogCache;
 if(!backendOnline||location.protocol==='file:')return null;
 try{
  const workspace=currentWorkspace(),read=authorStartCatalogRead();
  const qs=platKey?`?platform=${encodeURIComponent(platKey)}`:'';
  const data=await authorJSON(`/api/studio/conception/catalog${qs}`);
  if(isCurrentWorkspace(workspace)&&data&&Array.isArray(data.presets)&&data.presets.length){
   const platform=platKey||String(data.trend_radar_meta?.platform||'');
   return authorCacheConceptionCatalog(data,platform,read)?data:null;
  }
 }catch{}
 return null;
}

function authorCreateInlineRefineController({
 wrap,
 getContext,
 syncInputs,
 readTarget,
 applyResult,
 onBusyChange,
}){
 const undoMap=new Map();
 const boundEmptyInputs=new WeakSet();
 let activePop=null;
 let activeBtn=null;
 let activeKey='';
 let busy=false;

 const closePop=()=>{
  if(activePop){activePop.remove();activePop=null}
  if(activeBtn){activeBtn.classList.remove('is-open');activeBtn=null}
  activeKey='';
 };
 const flashEls=(els)=>{
  for(const el of els){
   if(!el)continue;
   el.classList.remove('studio-wiz-flash-updated');
   void el.offsetWidth;
   el.classList.add('studio-wiz-flash-updated');
   setTimeout(()=>el.classList.remove('studio-wiz-flash-updated'),1100);
  }
 };
 // 同一位置会显示不同方案、人物或章节。按实际对象校验身份，按完整值保护后续手改。
 const capture=(btn,key,kind)=>{
  if(!btn?.isConnected||!wrap.contains(btn))return null;
  const target=readTarget(btn,key,kind);
  if(!target)return null;
  return {owner:target.owner||target.object||btn,data:JSON.stringify({value:target.value,object:target.object})};
 };
 const matches=(btn,key,kind,expected)=>{
  const now=capture(btn,key,kind);
  return !!now&&now.owner===expected.owner&&now.data===expected.data;
 };
 const findRefine=key=>wrap.querySelector(`[data-wiz-inline-refine="${CSS.escape(key)}"]`);
 const syncEmptyButtons=()=>{
  wrap.querySelectorAll('[data-wiz-inline-refine][data-refine-hide-empty="1"]').forEach(btn=>{
   const key=btn.dataset.wizInlineRefine||'';
   const sel=btn.dataset.refineTarget||'';
   const el=sel?wrap.querySelector(sel):null;
   const hasText=Boolean(el&&String(el.value||'').trim());
   btn.hidden=!hasText&&!undoMap.has(key)&&activeKey!==key;
  });
 };
 const syncUndoButtons=()=>{
  wrap.querySelectorAll('[data-wiz-inline-undo]').forEach(btn=>{
   const k=btn.dataset.wizInlineUndo||'';
   const prev=undoMap.get(k);
   btn.hidden=!prev||!matches(findRefine(k),k,prev.kind,prev.after);
  });
  syncEmptyButtons();
 };

 async function runRefine(btn,instructionText){
  if(busy)return;
  const key=btn.dataset.wizInlineRefine||'';
  const kind=btn.dataset.refineKind||'text';
  const label=btn.dataset.refineLabel||'当前内容';
  const stage=btn.dataset.refineStage||'foundation';
  syncInputs?.();
  const before=capture(btn,key,kind);
  if(!before)return;
  const pop=activePop;
  const unchanged=()=>{
   if(!pop?.isConnected||activePop!==pop||activeBtn!==btn)return false;
   syncInputs?.();
   if(matches(btn,key,kind,before))return true;
   closePop();syncUndoButtons();toast('刚刚修改了内容，已保留手稿，本次微调未覆盖。');
   return false;
  };
  const snap=JSON.parse(before.data);
  const ctx=getContext()||{};
  busy=true;
  onBusyChange?.(true);
  const goBtn=activePop?.querySelector('.studio-wiz-inline-refine-go');
  const inp=activePop?.querySelector('.studio-wiz-inline-refine-input');
  const errEl=activePop?.querySelector('.studio-wiz-inline-refine-err');
  if(goBtn){goBtn.disabled=true;goBtn.textContent='⏳ 正在微调…'}
  if(inp)inp.disabled=true;
  if(errEl){errEl.textContent='';errEl.hidden=true}
  try{
   let res;
   if(!backendOnline||location.protocol==='file:'){
    const inst=String(instructionText||'').trim();
    if(kind==='text'){
     const base=String(snap.value||'').trim();
     res={ok:true,source:'offline',target_kind:'text',refined_text:inst?(base?`${base}（已按意见微调：${inst}）`:inst):base};
    }else{
     res={ok:true,source:'offline',target_kind:kind,refined_object:{...(snap.object||{})}};
    }
   }else{
    if(!authorAIModelConfigured()&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
    if(!unchanged())return;
    res=await authorJSON('/api/studio/conception/refine-field',{
     method:'POST',
     body:JSON.stringify({
      stage,
      target_kind:kind,
      field_key:key,
      field_label:label,
      current_value:kind==='text'?String(snap.value||''):'',
      current_object:kind!=='text'?(snap.object||null):null,
      instruction:String(instructionText||'').trim(),
      title:ctx.title||'',
      seed_idea:ctx.seed_idea||'',
      spec:ctx.spec||{},
      preset_id:ctx.preset_id||'',
      custom_prompts:ctx.custom_prompts||{},
      direction:ctx.direction||null,
      foundation:ctx.foundation||null,
      outline:ctx.outline||null,
      chapters:ctx.chapters||null,
      force_offline:!authorConceptionModelReady(ctx.catalogData||null)
     })
    });
   }
   if(!unchanged())return;
   const touched=applyResult(btn,key,kind,res)||[];
   syncInputs?.();
   const after=capture(findRefine(key),key,kind);
   if(after&&after.owner===before.owner)undoMap.set(key,{kind,before,after});
   closePop();
   syncUndoButtons();
   flashEls(touched);
   const tel=res?.telemetry||{};
   const sec=tel.latency_ms?`${(Number(tel.latency_ms)/1000).toFixed(1)}s`:'';
   const rTok=Number(tel.reasoning_tokens||0)>0?` · 思考 ${tel.reasoning_tokens} tok`:'';
   if(res?.source==='ai'){
    const mLabel=String(res.model_used||tel.returned_model||tel.model||'在线模型');
    toast(`✨ ${mLabel} 已微调「${label}」${sec?`（${sec}${rTok}）`:''}· 点「↩ 撤回」可还原`);
   }else{
    toast(`⚠️ 当前为离线占位微调「${label}」（未调用在线模型，建议先连接在线模型）`);
   }
  }catch(err){
   if(errEl){errEl.textContent=err.message||'微调失败，请重试';errEl.hidden=false}
   if(goBtn){goBtn.disabled=false;goBtn.textContent='✨ 按意见微调'}
   if(inp){inp.disabled=false;inp.focus()}
  }finally{
   busy=false;
   onBusyChange?.(false);
  }
 }

 function triggerUndo(key){
  const prev=undoMap.get(key);
  if(!prev)return;
  const refineBtn=findRefine(key);
  syncInputs?.();
  closePop();
  if(!matches(refineBtn,key,prev.kind,prev.after)){
   syncUndoButtons();toast('目标或内容已经改变，已保留现在的手稿。');return;
  }
  const snap=JSON.parse(prev.before.data);
  const fakeRes=prev.kind==='text'?{refined_text:snap.value}:{refined_object:snap.object};
  const touched=applyResult(refineBtn,key,prev.kind,fakeRes)||[];
  undoMap.delete(key);
  syncInputs?.();
  syncUndoButtons();
  flashEls(touched);
  toast('↩ 已撤回本次微调');
 }

 function openForButton(btn){
  const key=btn.dataset.wizInlineRefine||'';
  if(!key)return;
  if(activeKey===key&&activePop?.isConnected){closePop();return}
  closePop();
  const label=btn.dataset.refineLabel||'当前项';
  const ph=btn.dataset.refinePlaceholder||`输入对「${label}」的微调意见（如：更接地气 / 节奏更猛 / 换个细节），回车立即微调；留空直接智能润色`;
  const pop=document.createElement('div');
  pop.className='studio-wiz-inline-refine-pop';
  pop.dataset.refineFor=key;
  pop.innerHTML=`<div class="studio-wiz-inline-refine-row">
   <span class="studio-wiz-inline-refine-tag">✨ 微调 · ${esc(label)}</span>
   <input type="text" class="studio-wiz-inline-refine-input" maxlength="400" placeholder="${esc(ph)}">
   <button type="button" class="primary-btn studio-wiz-inline-refine-go">✨ 按意见微调</button>
   ${undoMap.has(key)&&matches(btn,key,undoMap.get(key).kind,undoMap.get(key).after)?'<button type="button" class="ghost-btn studio-wiz-inline-refine-undo">↩ 撤回上次</button>':''}
   <button type="button" class="ghost-btn studio-wiz-inline-refine-cancel">收起</button>
  </div><p class="form-error studio-wiz-inline-refine-err" role="alert" hidden></p>`;
  const host=btn.closest('.studio-wiz-field,.studio-v33-char-row,.studio-v33-beat-item,.studio-v33-thread-row,.studio-v33-scene-row,.studio-v33-ch-card,.studio-v49-dir-editor,.studio-conception-editor-label,.studio-v44-step-block')||btn.parentElement;
  if(host&&(host.matches('.studio-v33-ch-card,.studio-v49-dir-editor,.studio-v44-step-block'))){
   const head=btn.closest('.studio-v33-card-head,.studio-v44-block-head,.studio-v49-ch-bar,.studio-v49-dir-ed-head');
   if(head&&head.parentElement)head.insertAdjacentElement('afterend',pop);
   else host.append(pop);
  }else if(host&&host.tagName==='LABEL'){
   host.insertAdjacentElement('afterend',pop);
  }else if(host){
   host.append(pop);
  }else{
   btn.insertAdjacentElement('afterend',pop);
  }
  activePop=pop;
  activeBtn=btn;
  btn.classList.add('is-open');
  activeKey=key;
  const inp=pop.querySelector('.studio-wiz-inline-refine-input');
  pop.querySelector('.studio-wiz-inline-refine-go')?.addEventListener('click',()=>runRefine(btn,inp?.value||''));
  const dismiss=()=>{
   if(activePop!==pop)return;
   closePop();
   if(btn.isConnected)btn.focus({preventScroll:true});
  };
  pop.querySelector('.studio-wiz-inline-refine-cancel')?.addEventListener('click',dismiss);
  pop.querySelector('.studio-wiz-inline-refine-undo')?.addEventListener('click',()=>triggerUndo(key));
  let composing=false;
  inp?.addEventListener('compositionstart',()=>{composing=true});
  inp?.addEventListener('compositionend',()=>{composing=false});
  inp?.addEventListener('keydown',e=>{
   if(e.defaultPrevented||composing||e.isComposing||e.keyCode===229||e.repeat||activePop!==pop)return;
   if(e.key==='Enter'){e.preventDefault();e.stopPropagation();runRefine(btn,inp.value)}
   else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();dismiss()}
  });
  requestAnimationFrame(()=>inp?.focus());
 }

 function bind(){
  wrap.querySelectorAll('[data-wiz-inline-refine]').forEach(btn=>{
   btn.onclick=(e)=>{e.preventDefault();e.stopPropagation();openForButton(btn)};
   if(btn.dataset.refineHideEmpty==='1'&&btn.dataset.refineTarget){
    const el=wrap.querySelector(btn.dataset.refineTarget);
    if(el&&!boundEmptyInputs.has(el)){
     boundEmptyInputs.add(el);
     el.addEventListener('input',syncEmptyButtons);
    }
   }
  });
  wrap.querySelectorAll('[data-wiz-inline-undo]').forEach(btn=>{
   btn.onclick=(e)=>{e.preventDefault();e.stopPropagation();triggerUndo(btn.dataset.wizInlineUndo)};
  });
  syncUndoButtons();
 }

 return {bind,closePop,syncEmptyButtons,hasOpen:()=>Boolean(activePop?.isConnected),undoMap};
}

function authorRefineChipHtml(key,label,{kind='text',stage='foundation',target='',placeholder='',btnText='✨ 微调',hideWhenEmpty=false}={}){
 return `<span class="studio-wiz-inline-refine-wrap"><button type="button" class="studio-wiz-inline-refine-btn" data-wiz-inline-refine="${esc(key)}" data-refine-kind="${esc(kind)}" data-refine-label="${esc(label)}" data-refine-stage="${esc(stage)}"${target?` data-refine-target="${esc(target)}"`:''}${placeholder?` data-refine-placeholder="${esc(placeholder)}"`:''}${hideWhenEmpty?' data-refine-hide-empty="1" hidden':''} title="对「${esc(label)}」输入一句话微调意见，由 AI 精准改写">${esc(btnText)}</button><button type="button" class="studio-wiz-inline-undo-btn" data-wiz-inline-undo="${esc(key)}" title="撤回刚刚这次 AI 微调" hidden>↩ 撤回</button></span>`;
}
