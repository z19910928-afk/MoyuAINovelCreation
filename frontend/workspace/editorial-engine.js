'use strict';

// 审校规则与评分缓存。

/* ========== Studio 实时创作直播舱 + 小编·主编双审打分 + 低分一键打回重修闭环 ========== */
const MoyuStudioEditorialAudit=(()=>{
 const AI_CLICHES=[
  ['瞳孔骤缩','改用倒吸凉气、指节扣死器物或下意识后撤半步等具体生理动作'],
  ['嘴角勾起一抹','直接写冷笑声、抬眼逼视或压低嗓音的反问，去掉油腻表情包'],
  ['不易察觉的弧度','用具体微动作或台词停顿代替“不易察觉的弧度”'],
  ['空气仿佛凝固','改写环境声响突然消失、烛火一顿或旁人呼吸发紧等五感压迫'],
  ['眼底闪过一丝','改为目光猛地钉在某物上、喉结滚动或话锋骤转'],
  ['修长的手指','如无剧情必要删去刻板外貌形容，聚焦手指正在做的动作'],
  ['宛如一潭死水','用冷硬眼神、沉默几秒后抛出的冷话代替陈旧比喻'],
  ['心中五味杂陈','禁止抽象情绪总结，用矛盾动作或吞回半截话呈现内心撕扯'],
  ['百感交集','禁止抽象概括情绪，拆解为具体触感、记忆闪回或失手动作'],
  ['不知道过了多久','改为具体时间锚点（如水漏滴了三声、烟灰积到半寸）'],
  ['总而言之','小说正文严禁论文式过渡词，直接切入下一幕行动'],
  ['综上所述','小说正文严禁总结报告腔，删除并用事件结果推动'],
  ['未来的路还很长','严禁尾段鸡汤升华，章末必须停在具体危机、悬念或倒计时上'],
  ['新的征程','严禁空泛口号收尾，改为下一章必须立刻面对的难题或异变'],
  ['命运的齿轮','删除网红套话，用具体的蝴蝶效应事件替代'],
  ['令人不寒而栗','不要直接宣布“恐怖”，写寒毛竖起、冷汗滑落等体感'],
  ['仿佛在诉说','删去虚浮拟人修辞，回到扎实具体的场景画面']
 ];
 const META_RE=/(?:<\s*(?:think|analysis|reasoning)\s*>|^\s*(?:#{1,6}\s*)?(?:思考过程|推理过程|创作思路|写作计划|分析|构思正文)\s*[:：]?)/im;
 const QUOTE_RE=/“([^”]{1,600})”|「([^」]{1,600})」|『([^』]{1,600})』|"([^"\n]{2,600})"/g;
 const WEATHER_OPEN_RE=/^(?:清晨|早晨|傍晚|夜幕|阳光|微风|细雨|天空|乌云|月亮|暮色|初春|深秋|寒冬|这一天|转眼间|时光荏苒|岁月如梭).{0,26}(?:洒在|降临|拂过|飘落|笼罩|挂在|过去|流逝)/;
 const OPEN_ACTION_RE=/[“「『？！!?]|砰|哐|咔嚓|轰|叮|滴答|血|刀|剑|枪|火|警报|撞|踹|抓|按住|推开|逼近|厉声|死|杀|逃|抢|砸|震|裂|响/;
 const CONFLICT_TOKENS=['却','突然','猛地','骤然','质问','逼近','拦住','反手','打断','撕破','背叛','陷阱','底牌','代价','威胁','赌','抢','杀','死','血','痛','惊','撞','砸','踹','逃','追','藏','破绽','证据','交易','筹码','拒绝','挑衅','算计','反转','失控','警报','危机','崩塌','逼问','对峙','压迫','狠','怒','冷声','喝道','扣住','抵住','刺','劈','躲','挡','轰','炸','碎','压下','截住','退让','试探','翻脸','拆穿','借口','盘算','暗中','盯死','沉声'];
 const SENSORY_TOKENS=['血腥','铁锈','潮湿','冰凉','滚烫','刺眼','昏暗','苍白','猩红','漆黑','喘息','咳嗽','嘶哑','低沉','闷响','咔嚓','滴答','呼啸','颤抖','发麻','青筋','冷汗','指节','掌心','肩头','衣领','靴底','铜','铁','木','烟味','焦味','咸腥','泥水','碎玻璃','灰尘','阴影','火光','月光','寒风','攥紧','按住','扯住','推开','甩开','俯身','侧身','眯眼','皱眉','咬牙','砂','油','磨','裂','磕','烫','涩','腥','麻','颤','石','瓷','纸','算盘','茶','酒','雨','雪','风','灯','门','窗','步','袖','腕','沙沙','吱呀'];
 const ABSTRACT_EMO_RE=/(?:他|她|我)(?:非常|十分|极为|感到|觉得|心里|心中)(?:愤怒|开心|难过|伤心|紧张|害怕|震惊|感动|绝望|兴奋|无奈|愧疚)/g;
 const FLAT_END_RE=/(?:告一段落|各自(?:回去|散去|休息|安睡)|洗漱睡下|进入了梦乡|充满了希望|期待着明天|一切都(?:结束|恢复了平静)|未来的路还很长|新的(?:一天|开始|征程)|带着微笑(?:离开|睡去))/;
 const HOOK_END_RE=/[？！?!…]$|(?:就在这时|忽然|突然|下一秒|门外|身后|屏幕|电话|纸条|声音|脚步声|警报|黑影|倒计时|字迹|血迹|不对|等等|是谁|完了|死了|来了|打开|亮起|响起|低声道|沉声道|转身|沉默|停步)/;
 const OMNI_HOP_RE=/(?:他|男[人子])(?:心想|暗想|心中暗道|不禁想)[^。\n]{0,45}[。，；][^。\n]{0,20}(?:她|女[人子])(?:也|却)?(?:心想|暗想|心中暗道|暗暗觉得)/;
 const SPEECH_ANCHOR_RE=/(?:按住|攥紧|抬眼|侧头|压低|敲了敲|推开|眯起|顿了顿|扫了|盯着|甩|抓|俯身|起身|退后|指尖|眉头|嗓音|步子|脚步|目光|转身|点头|搁下|撩起|沉声|摆手)/g;
 const PLANNING_TASKS=new Set(['scene','outline','brainstorm','summary','check']);
 const OBJECTIVE_FAIL_KEYS=new Set(['pov','scope_runaway','selection_scope','consistency_ledger','consistency','meta_pollution','pacing_format']);

 // 只在原候选仍在使用时保留它的评分。改稿会产生新的键，旧请求也就无法写回。
 const auditInputs=new WeakMap(),auditCache=new WeakMap();
 const displayVersions=new WeakMap();
 let nextDisplayVersion=0;
 function displayVersion(audit){
  if(!displayVersions.has(audit))displayVersions.set(audit,++nextDisplayVersion);
  return displayVersions.get(audit);
 }
 const serverInFlight=new Set();
 const scoreHistory=new Map();
 const autoServerAuditedRuns=new Set();
 const editorialUiState=new Map();
 function setBoundedCache(map,key,val,limit=60){
  if(map.has(key))map.delete(key);
  map.set(key,val);
  while(map.size>limit){
   const oldest=map.keys().next().value;
   if(oldest===undefined)break;
   map.delete(oldest);
  }
 }
 function getUiState(runId){
  const k=String(runId||'default');
  if(!editorialUiState.has(k)){
   setBoundedCache(editorialUiState,k,{detailsOpen:false,checkedIds:null,authorNote:''},60);
  }
  return editorialUiState.get(k);
 }

 function netLen(s){return Array.from(String(s||'').replace(/\s+/g,'')).length}
 function countSubstr(hay,needle){
  if(!hay||!needle)return 0;
  let c=0,pos=0;
  while((pos=hay.indexOf(needle,pos))!==-1){c++;pos+=needle.length}
  return c;
 }
 function snippetOf(text,needle){
  const pos=text.indexOf(needle);if(pos<0)return needle;
  const l=Math.max(0,pos-14),r=Math.min(text.length,pos+needle.length+18);
  return `${l>0?'…':''}${text.slice(l,r).replace(/\n/g,' ')}${r<text.length?'…':''}`;
 }
 function hasUnclosedChineseQuotes(text){
  const paras=String(text||'').replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n').map(l=>l.trim().replace(/^[\u3000]+/,'')).filter(Boolean);
  for(const [oq,cq] of [['“','”'],['「','」']]){
   let depth=0,prevContinued=false;
   for(const p of paras){
    let startIdx=0;
    if(depth>0&&prevContinued&&p.startsWith(oq))startIdx=1;
    let sawQuote=startIdx>0;
    for(let i=startIdx;i<p.length;i++){
     const ch=p[i];
     if(ch===oq){depth++;sawQuote=true}
     else if(ch===cq){if(depth<=0)return true;depth--;sawQuote=true}
    }
    prevContinued=depth>0&&sawQuote;
   }
   if(depth!==0)return true;
  }
  return false;
 }
 function gradeOf(total){
  if(total>=90)return ['S','精品爆款稿'];
  if(total>=80)return ['A','及格连载稿'];
  if(total>=70)return ['B','勉强能看·需大修'];
  if(total>=60)return ['C','平庸水稿·建议打回'];
  return ['D','扑街废稿·必须退稿'];
 }
 function dimStatus(score,maxScore){
  const r=maxScore>0?score/maxScore:0;
  return r>=0.8?'pass':r>=0.65?'warn':'fail';
 }
 function extractGoalKeywords(raw){
  const stop=new Set(['本章','章节','主角','剧情','推进','完成','内容','故事','继续','展开','需要','应该','进行','一个','我们','他们','自己','因为','所以','如果','通过','以及','还是','没有','已经','开始','之后','之前','核心','目标']);
  const hits=String(raw||'').match(/[\u4e00-\u9fff]{2,6}/g)||[];
  const out=[];
  for(const w of hits){if(!stop.has(w)&&!out.includes(w)){out.push(w);if(out.length>=6)break}}
  return out;
 }
 function activeProjectProfile(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'';
  const hubItem=Array.isArray(authorProjects)?authorProjects.find(p=>p.id===pid):null;
  const localSpec=typeof MoyuStudioBookWizard!=='undefined'&&pid?MoyuStudioBookWizard.loadBookSpec(pid):null;
  return {
   pov:hubItem?.pov||localSpec?.pov||'',
   protagonist:hubItem?.protagonist||localSpec?.protagonist||'',
   genre:hubItem?.genre||state?.project?.genre||'',
   channel:hubItem?.channel||localSpec?.channel||''
  };
 }
 function activeBannedCliches(){
  try{
   if(typeof MoyuStudioVoiceProfile!=='undefined'){
    const prof=typeof MoyuStudioVoiceProfile.loadProfile==='function'
     ?MoyuStudioVoiceProfile.loadProfile()
     :MoyuStudioVoiceProfile.load?.();
    const list=Array.isArray(prof?.customBanned)?prof.customBanned:(Array.isArray(prof?.bannedCliches)?prof.bannedCliches:[]);
    if(list.length)return list.filter(Boolean);
   }
  }catch{}
  return [];
 }
 function historyKey(chapterId,task){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default';
  const branch=typeof state==='undefined'?'main':state?.branch_id||state?.project?.branch_id||'main';
  return JSON.stringify([pid,branch,chapterId||'none',task||'continue']);
 }
 function rememberRewriteBaseline(chapterId,task,audit,runId){
  if(!audit||typeof audit.total_score!=='number')return;
  const k=historyKey(chapterId,task);
  const prev=scoreHistory.get(k);
  const round=(prev?.round||0)+1;
  scoreHistory.set(k,{score:audit.total_score,grade:audit.grade,runId:runId||'',round,at:Date.now()});
 }
 function getRewriteBaseline(chapterId,task,currentRunId){
  const entry=scoreHistory.get(historyKey(chapterId,task));
  if(!entry)return null;
  if(currentRunId&&entry.runId===currentRunId)return null;
  return entry;
 }

 const roundHistory=new Map();

 function recordRound(chapterId,task,candidate,audit){
  if(!candidate||!audit||typeof audit.total_score!=='number')return [];
  const k=historyKey(chapterId,task);
  const list=roundHistory.get(k)||[];
  const runId=candidate.ai_run_id||candidate._editorialSnapshotId||`local_${Date.now()}`;
  const existingIdx=list.findIndex(item=>item.runId===runId);
  const roundNum=Number(candidate._editorialRound||audit.rewrite_round||(existingIdx>=0?list[existingIdx].round:list.length+1))||1;
  const entry={
   round:roundNum,
   runId,
   score:audit.total_score,
   grade:audit.grade,
   verdict:audit.executive_editor?.verdict||(audit.recommend_rewrite?'reject_rewrite':'approve'),
   chars:netLen(candidate.text||''),
   text:String(candidate.text||''),
   audit,
   candidate
  };
  if(existingIdx>=0)list[existingIdx]=entry;
  else list.push(entry);
  list.sort((a,b)=>a.round-b.round);
  if(list.length>6)list.splice(0,list.length-6);
  roundHistory.delete(k);roundHistory.set(k,list);
  while(roundHistory.size>20){
   const oldest=roundHistory.keys().next().value;
   if(oldest===undefined)break;
   roundHistory.delete(oldest);
  }
  return list;
 }
 function clearHistory(){
  roundHistory.clear();
  scoreHistory.clear();
 }
 function getRounds(chapterId,task){
  return (roundHistory.get(historyKey(chapterId,task))||[]).slice();
 }
 function buildLocalExecutiveVerdict({totalScore,grade,passLine,jeFail,recommendRewrite,dimensions,combinedChecklist,isSelectionPolish,sourceChars}){
  const verdict=recommendRewrite?'reject_rewrite':'approve';
  const verdictLabel=recommendRewrite?'退回重修':'准予签发';
  const wordBudgetRule=isSelectionPolish&&sourceChars>0
   ?`局部选区精修纪律：原选区 ${sourceChars} 字，返修稿请紧贴约 ${Math.max(30,Math.round(sourceChars*0.78))}–${Math.max(sourceChars+70,Math.round(sourceChars*1.45))} 字，只打磨原选区句子与张力，严禁往后续写新剧情。`
   :isSelectionPolish
    ?'局部润色纪律：紧扣原选区篇幅与节拍，严禁擅自扩写成整章或私编设定。'
    :'正文章节纪律：紧扣本章目标与既有世界观设定，严禁注水或私编未确认规则。';
  const strongDims=[...dimensions].sort((a,b)=>(b.score/Math.max(1,b.max_score))-(a.score/Math.max(1,a.max_score)));
  const keepStrengths=strongDims.filter(d=>d.status==='pass'||(d.score/Math.max(1,d.max_score))>=0.75).slice(0,2)
   .map(d=>`保留「${d.label}」（${d.score}/${d.max_score}）的有效表现，重修时不要把好句子洗丢`);
  if(!keepStrengths.length)keepStrengths.push('保留已确认的人物关系与原定剧情走向，只对症下药动刀');
  const mustFixOrders=combinedChecklist.filter(i=>i.default_checked||combinedChecklist.length===1).slice(0,5).map(i=>({
   priority:i.severity==='high'?'P0':'P1',
   source_role:i.role||'编辑部',
   target_quote:i.quote||'',
   order:i.directive||i.title
  }));
  const summary=recommendRewrite
   ?(jeFail>0
    ?`总编一票否决退稿：当前 ${totalScore} 分（${grade}级），编辑检出 ${jeFail} 项红灯硬伤，绝不放行！已开具《总编返修施工单》督办重写。`
    :`总编退回重修：综合 ${totalScore} 分低于 ${passLine} 分签发线（差 ${Math.max(1,passLine-totalScore)} 分），已开具 ${mustFixOrders.length} 条必改军令。`)
   :`总编准予签发：综合 ${totalScore} 分（${grade}级），达到 ${passLine} 分签发线且无设定/边界硬伤。`;
  const orderLines=mustFixOrders.map((od,i)=>`${i+1}. [${od.priority}·${od.source_role}] ${od.order}${od.target_quote?`（定位原句：「${od.target_quote}」）`:''}`);
  const mandatePrompt=(`【总编退稿返修军令（上稿 ${totalScore}/100 · ${grade}级，签发红线 ${passLine} 分）】\n`
   +`【篇幅与边界纪律】${wordBudgetRule}\n`
   +(orderLines.length?`【必改军令（必须逐条落实，禁止敷衍微调）】\n${orderLines.join('\n')}\n`:'')
   +`【保留亮点】\n${keepStrengths.map(k=>`- ${k}`).join('\n')}\n`
   +'硬性要求：严禁私自编造原设定不存在的新规则/系统提示；严禁输出任何思考或解释，直接输出返修后的纯净小说正文。').slice(0,1850);
  return {
   name:'总编终审 · 签发与返修督办',
   verdict,verdict_label:verdictLabel,pass_score:passLine,model_used:'',
   summary,keep_strengths:keepStrengths,must_fix_orders:mustFixOrders,
   word_budget_rule:wordBudgetRule,mandate_prompt:mandatePrompt
  };
 }

 function evaluateLocal(text,ctx={}){
  const raw=String(text||'').trim();
  const normTask=String(ctx.task||'continue').toLowerCase()||'continue';
  const isPlanning=PLANNING_TASKS.has(normTask);
  const ch=ctx.chapter||chapter()||{};
  const prof=ctx.projectProfile||activeProjectProfile();
  const recs=Array.isArray(ctx.records)?ctx.records:(Array.isArray(state?.records)?state.records:[]);
  const customCliches=Array.isArray(ctx.bannedCliches)?ctx.bannedCliches:activeBannedCliches();
  const passLine=Math.max(60,Math.min(95,Number(ctx.passLine??authorStudioRoleRouting?.pass_score??80)||80));

  const paragraphs=raw.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n').map(l=>l.trim().replace(/^[\u3000]+/,'')).filter(Boolean);
  if(!paragraphs.length)paragraphs.push(raw);
  const chars=netLen(raw);
  const pLens=paragraphs.map(netLen);
  const avgPara=Math.round((pLens.reduce((a,b)=>a+b,0)/Math.max(1,pLens.length))*10)/10;
  const maxPara=Math.max(...pLens,0);
  const sourceChars=typeof ctx.sourceChars==='number'&&ctx.sourceChars>0?ctx.sourceChars:null;
  const isSelectionPolish=normTask==='polish'&&(Boolean(ctx.selectionMode)||(sourceChars!==null&&sourceChars<600)||chars<180);
  const isShortPolish=isSelectionPolish;

  const quoteMatches=[...raw.matchAll(QUOTE_RE)];
  const quoteChars=quoteMatches.reduce((acc,m)=>acc+netLen(m[0]),0);
  const dialogueRatio=Math.round((quoteChars/Math.max(1,chars))*1000)/1000;
  const narrativeText=raw.replace(QUOTE_RE,' ');

  const sentences=raw.split(/[。！？!?…\n]+/).map(s=>s.trim()).filter(s=>netLen(s)>=2);
  const sLens=sentences.length?sentences.map(netLen):[chars];
  const avgSent=sLens.reduce((a,b)=>a+b,0)/Math.max(1,sLens.length);
  const sentStd=Math.round(Math.sqrt(sLens.reduce((a,x)=>a+(x-avgSent)**2,0)/Math.max(1,sLens.length))*10)/10;

  // 一、小编初审
  const juniorChecks=[],juniorIssues=[],clicheHits=[];
  const seenCliche=new Set();
  const dict=[];
  const seenDict=new Set();
  for(const w of customCliches){
   const clean=String(w||'').trim();
   if(clean&&!seenDict.has(clean)){seenDict.add(clean);dict.push([clean,`作者黑名单禁词「${clean}」，请替换为更鲜活的具体动作或细节`])}
  }
  for(const [phrase,advice] of AI_CLICHES){
   if(!seenDict.has(phrase)){seenDict.add(phrase);dict.push([phrase,advice])}
  }
  for(const [phrase,advice] of dict){
   const cnt=countSubstr(raw,phrase);
   if(cnt>0&&!seenCliche.has(phrase)){
    seenCliche.add(phrase);
    clicheHits.push({phrase,count:cnt,quote:snippetOf(raw,phrase),advice});
   }
  }
  const metaPolluted=META_RE.test(raw);
  const abstractEmo=raw.match(ABSTRACT_EMO_RE)||[];
  const totalCliche=clicheHits.reduce((a,b)=>a+b.count,0);

  if(metaPolluted){
   juniorChecks.push({key:'deslop',label:'去AI味与套话扫描',status:'fail',summary:'检出模型思考/创作思路污染文本，必须清除！'});
   juniorIssues.push({id:'je-meta-pollution',role:'小编',category:'去AI味',severity:'high',title:'清除模型思考或规划元话语污染',detail:'稿件混入了思考标签或“创作思路/写作计划”元叙述。',quote:'',rewrite_directive:'彻底删除所有思考标记与写作计划说明，只保留纯粹小说正文。'});
  }else if(totalCliche>=2||(totalCliche>=1&&abstractEmo.length>=1)){
   const list=clicheHits.slice(0,4).map(h=>`「${h.phrase}」`).join('、');
   juniorChecks.push({key:'deslop',label:'去AI味与套话扫描',status:totalCliche>=3?'fail':'warn',summary:`命中 ${totalCliche} 处网文 AI 高频套话（${list}）`});
   juniorIssues.push({id:'je-cliche-slop',role:'小编',category:'去AI味',severity:totalCliche>=3?'high':'medium',title:`清除 ${totalCliche} 处 AI 套话与油腻惯用语`,detail:`检测到 ${list} 等陈词滥调，商业读者极易识别为 AI 腔。`,quote:clicheHits[0]?.quote||'',rewrite_directive:`严禁使用 ${list} 等 AI 套话；改用具体肢体微动作、环境声响或潜台词台词重写这些句子。`});
  }else if(totalCliche===1||abstractEmo.length>0){
   const list=clicheHits.slice(0,2).map(h=>`「${h.phrase}」`).join('、')||'抽象情绪直白贴标签';
   juniorChecks.push({key:'deslop',label:'去AI味与套话扫描',status:'warn',summary:`发现少量套话/直白情绪（${list}），建议打磨`});
   juniorIssues.push({id:'je-cliche-minor',role:'小编',category:'去AI味',severity:'low',title:`打磨残留套话（${list}）`,detail:'个别句子偏概括或套路，换成具体感官动作会更像真人老作者。',quote:clicheHits[0]?.quote||'',rewrite_directive:`替换掉 ${list}，用“展示而非告知”的动作细节表达人物状态。`});
  }else{
   juniorChecks.push({key:'deslop',label:'去AI味与套话扫描',status:'pass',summary:'未命中常见 AI 套话黑名单，语言较干净'});
  }

  const povSpec=String(ch.pov||prof.pov||'').trim();
  const povLow=povSpec.toLowerCase();
  const needFirst=(povSpec.includes('第一人称')||povLow.includes('1st'))&&!povSpec.includes('第三人称');
  const needThird=(povSpec.includes('第三人称')||povLow.includes('3rd'))&&!povSpec.includes('第一人称');
  const _negIPrev='自你敌忘真大无非小故唯本超物',_negINext='国们军方辈独行素所欲';
  let narrFirst=0;
  for(let _ii=0;_ii<narrativeText.length;_ii++){
   if(narrativeText[_ii]==='我'){
    const _pr=_ii>0?narrativeText[_ii-1]:'',_nx=_ii+1<narrativeText.length?narrativeText[_ii+1]:'';
    if((!_pr||!_negIPrev.includes(_pr))&&(!_nx||!_negINext.includes(_nx)))narrFirst++;
   }
  }
  const omniHop=OMNI_HOP_RE.test(narrativeText);

  if(isPlanning){
   juniorChecks.push({key:'pov',label:'视角与定位校验',status:'pass',summary:`企划类文本，书目视角基准：${povSpec||'未锁定'}`});
  }else if(needFirst&&narrFirst===0&&chars>=40){
   juniorChecks.push({key:'pov',label:'叙事人称与视角核查',status:'fail',summary:`设定为「${povSpec}」，但叙述段完全未出现“我”（疑似串成第三人称）`});
   juniorIssues.push({id:'je-pov-first-leak',role:'小编',category:'视角越界',severity:'high',title:`人称写串：设定为「${povSpec}」，正文未用“我”叙述`,detail:'引号外叙述缺少第一人称“我”。',quote:'',rewrite_directive:`严格统一为「${povSpec}」，以“我”的所见所闻所感重写叙述段。`});
  }else if(needThird&&narrFirst>=2){
   juniorChecks.push({key:'pov',label:'叙事人称与视角核查',status:'fail',summary:`设定为「${povSpec}」，但引号外叙述混入 ${narrFirst} 处“我”`});
   juniorIssues.push({id:'je-pov-third-leak',role:'小编',category:'视角越界',severity:'high',title:`人称串台：设定为「${povSpec}」，叙述段混入第一人称“我”`,detail:`引号外叙述出现 ${narrFirst} 处“我”。`,quote:'',rewrite_directive:`将引号外所有第一人称“我”的叙述修正为「${povSpec}」，仅保留台词内的“我”。`});
  }else if(omniHop){
   juniorChecks.push({key:'pov',label:'叙事人称与视角核查',status:'warn',summary:'疑似同一场景内多人全知“读心”跳视角'});
   juniorIssues.push({id:'je-pov-headhop',role:'小编',category:'视角控制',severity:'medium',title:'避免同段“上帝读心”跳视角',detail:'建议锁定单一视角人物的感官体验。',quote:'',rewrite_directive:'锁定单一视角人物感官，其余角色内心通过微动作和台词让主角推测。'});
  }else{
   juniorChecks.push({key:'pov',label:'叙事人称与视角核查',status:'pass',summary:povSpec?`符合「${povSpec}」视角约束`:'未发现明显人称串台'});
  }

  const knownNames=[];
  if(String(prof.protagonist||'').trim())knownNames.push(String(prof.protagonist).trim());
  for(const rec of recs){
   const nm=String(rec?.name||'').trim();
   if(nm.length>=2&&!knownNames.includes(nm))knownNames.push(nm);
   for(const al of (Array.isArray(rec?.aliases)?rec.aliases:[])){
    const a=String(al||'').trim();
    if(a.length>=2&&!knownNames.includes(a))knownNames.push(a);
   }
  }
  const matchedNames=knownNames.filter(n=>raw.includes(n));
  const goalStr=[ch.chapter_goal,ch.scene_plan,ch.hook].filter(Boolean).join(' ').trim();
  const goalKws=extractGoalKeywords(goalStr);
  const matchedGoalKws=goalKws.filter(k=>raw.includes(k));
  if(!knownNames.length&&!goalKws.length){
   juniorChecks.push({key:'lore_goal',label:'设定与本章目标对齐',status:'pass',summary:'当前章节未锁定强制词锚，保持设定自由展开'});
  }else if(knownNames.length&&!matchedNames.length&&chars>=120&&!isShortPolish){
   const sample=knownNames.slice(0,3).join('、');
   juniorChecks.push({key:'lore_goal',label:'设定与本章目标对齐',status:'warn',summary:`未提及已建档人物/设定（如 ${sample}）`});
   juniorIssues.push({id:'je-lore-missing',role:'小编',category:'设定对齐',severity:'medium',title:'强化已有主角与设定卡锚点',detail:`本稿未出现核心人物/设定词（${sample}）。`,quote:'',rewrite_directive:`自然锚定核心人物或设定（如 ${sample}），确保与前文人物关系和本章目标紧密咬合。`});
  }else if(goalKws.length&&!matchedGoalKws.length&&chars>=150&&!isShortPolish){
   const sample=goalKws.slice(0,3).join('、');
   juniorChecks.push({key:'lore_goal',label:'设定与本章目标对齐',status:'warn',summary:`与本章任务卡锚点（${sample}）贴合度偏低`});
   juniorIssues.push({id:'je-goal-drift',role:'小编',category:'目标对齐',severity:'medium',title:'拉回本章核心任务目标',detail:`本章任务卡强调「${goalStr.slice(0,48)}」，当前段落关联偏弱。`,quote:'',rewrite_directive:`紧扣本章核心目标（${goalStr.slice(0,90)}），确保关键事件实质落地推进。`});
  }else{
   const hitLabel=(matchedNames.length?matchedNames:matchedGoalKws).slice(0,3).join('、');
   juniorChecks.push({key:'lore_goal',label:'设定与本章目标对齐',status:'pass',summary:hitLabel?`已自然锚定设定/目标（命中：${hitLabel}）`:'与当前设定和任务卡契合'});
  }

  const unclosedQ=hasUnclosedChineseQuotes(raw);
  let repeatedStarts=0;
  for(let i=2;i<paragraphs.length;i++){
   const a=paragraphs[i-2].slice(0,2),b=paragraphs[i-1].slice(0,2),cc=paragraphs[i].slice(0,2);
   if(a.length===2&&a===b&&b===cc)repeatedStarts++;
  }
  const fmtProbs=[];
  if(maxPara>180&&!isPlanning)fmtProbs.push(`存在 ${maxPara} 字超长“砖墙段”（手机端建议单段 ≤ 140 字）`);
  if(unclosedQ)fmtProbs.push('中文引号未成对闭合');
  if(repeatedStarts>0)fmtProbs.push('连续 3 段以上段首句式雷同');
  if(fmtProbs.length){
   juniorChecks.push({key:'pacing_format',label:'手机端呼吸感与排版',status:(isPlanning||(!unclosedQ&&maxPara<=240))?'warn':'fail',summary:fmtProbs.join('；')});
   juniorIssues.push({id:'je-format-wall',role:'小编',category:'阅读排版',severity:'medium',title:'优化网文分段呼吸感与标点规范',detail:fmtProbs.join('；')+'。',quote:'',rewrite_directive:'按主流手机连载习惯拆分超长段落（每段 2–4 句、对话独立成段），核对引号成对闭合，错开连续段首主语。'});
  }else{
   juniorChecks.push({key:'pacing_format',label:'手机端呼吸感与排版',status:'pass',summary:`共 ${paragraphs.length} 段，均段 ${Math.round(avgPara)} 字，节奏清晰易读`});
  }

  if(isSelectionPolish&&sourceChars){
   const maxAllowed=Math.max(sourceChars+140,Math.round(sourceChars*1.85));
   if(chars>maxAllowed){
    const lowB=Math.max(30,Math.round(sourceChars*0.78)),highB=Math.max(sourceChars+70,Math.round(sourceChars*1.45));
    juniorChecks.push({key:'scope_runaway',label:'选区边界与篇幅纪律',status:'fail',summary:`严重越界！原选区仅 ${sourceChars} 字，AI 作者擅自扩写成了 ${chars} 字并私自往后续写新剧情！`});
    juniorIssues.push({id:'je-scope-runaway',role:'编辑',category:'选区越界',severity:'high',title:`严禁越界续写！原选区 ${sourceChars} 字膨胀成了 ${chars} 字`,detail:`本次是局部划词精修（原选区 ${sourceChars} 字），AI 作者擅自往后续写到 ${chars} 字，必须砍回原选区范围。`,quote:paragraphs[paragraphs.length-1]?.slice(-46)||'',rewrite_directive:`立刻砍掉原选区之后擅自续写的所有新剧情与新设定！只针对原选区精修，字数紧贴约 ${lowB}–${highB} 字。`});
   }else{
    juniorChecks.push({key:'scope_runaway',label:'选区边界与篇幅纪律',status:'pass',summary:`严守选区边界（原 ${sourceChars} 字 → 精修 ${chars} 字）`});
   }
  }

  const jeFail=juniorChecks.filter(c=>c.status==='fail').length;
  const jeWarn=juniorChecks.filter(c=>c.status==='warn').length;
  const jeStatus=jeFail>0?'needs_fix':jeWarn>0?'warning':'passed';
  const jeSummary=jeFail>0
   ?`毒舌小编直接拦下：查出 ${jeFail} 处致命硬伤、${jeWarn} 处刺眼毛病，原样放出去评论区能把作者喷自闭！`
   :jeWarn>0
    ?`毒舌小编皱眉放行：挑出 ${jeWarn} 处毛病，姑且递给主编，做好挨批准备。`
    :'小编逐行挑刺完毕：暂未抓到 AI 套话污染或人称串台，已转交主编上强度。';

  // 二、主编六维打分
  const chiefIssues=[];
  let dimensions=[];
  if(isPlanning){
   const bullets=(raw.match(/(?:^|\n)\s*(?:[-*•\d一二三四五六七八九十]+[\.、\)）]|第[一二三四五六七八九十\d]+[章卷幕场])/g)||[]).length;
   const cHits=CONFLICT_TOKENS.reduce((a,t)=>a+countSubstr(raw,t),0);
   const hHits=(raw.match(/悬念|钩子|反转|危机|伏笔|底牌|高潮|爽点|打脸|揭秘|代价|倒计时/g)||[]).length;
   const sOpen=Math.max(4,Math.min(15,11+(chars>=80?3:0)-(WEATHER_OPEN_RE.test(paragraphs[0])?4:0)));
   const sConflict=Math.min(25,Math.max(8,10+cHits*2+hHits*2));
   const sChar=Math.min(20,Math.max(7,10+matchedNames.length*3+((raw.match(/人物|主角|反派|关系|动机|冲突/g)||[]).length>=2?4:0)));
   const sFresh=Math.max(4,Math.min(15,14-totalCliche*3-(metaPolluted?5:0)));
   const sStruct=Math.min(10,Math.max(4,5+Math.min(5,bullets+(paragraphs.length>=3?2:0))));
   const sHook=Math.min(15,Math.max(5,8+Math.min(7,hHits*2+(HOOK_END_RE.test(paragraphs[paragraphs.length-1])?2:0))));
   dimensions=[
    {key:'opening_hook',label:'卖点抓力与定位',score:sOpen,max_score:15,status:dimStatus(sOpen,15),comment:sOpen>=12?'核心看点清晰':'卖点切入略平，建议首行点出高概念冲突'},
    {key:'conflict_drive',label:'冲突密度与爽点',score:sConflict,max_score:25,status:dimStatus(sConflict,25),comment:sConflict>=20?'核心阻碍与反转排布扎实':'戏剧矛盾偏薄，需补强反派压迫与阶段爽点'},
    {key:'character_dialogue',label:'人物张力与动机',score:sChar,max_score:20,status:dimStatus(sChar,20),comment:sChar>=16?'角色锚点明确':'人物利益纠葛不够锐利，建议写明底线与反差'},
    {key:'sensory_deslop',label:'去套路与新意度',score:sFresh,max_score:15,status:dimStatus(sFresh,15),comment:sFresh>=12?'表达利落无模板腔':'存在模板套话，需换更具体场景细节'},
    {key:'rhythm_density',label:'结构清晰与节奏',score:sStruct,max_score:10,status:dimStatus(sStruct,10),comment:sStruct>=8?'层级分明，可直接照图施工':'缺少清晰分场/节点层次，建议拆成可执行节拍'},
    {key:'ending_hook',label:'章尾钩子与落点',score:sHook,max_score:15,status:dimStatus(sHook,15),comment:sHook>=12?'预留了追读悬念出口':'缺少强追读断章钩子，需补明结尾悬念落点'}
   ];
  }else{
   const firstPara=paragraphs[0];
   const tailBlock=paragraphs.length>=2?paragraphs.slice(-2).join('\n'):paragraphs[paragraphs.length-1];

   let sOpen=10;
   if(WEATHER_OPEN_RE.test(firstPara))sOpen-=5;
   if(OPEN_ACTION_RE.test(firstPara.slice(0,48)))sOpen+=4;
   if(firstPara.length<=85)sOpen+=1;else if(firstPara.length>170)sOpen-=2;
   if(AI_CLICHES.some(([p])=>firstPara.includes(p)))sOpen-=2;
   sOpen=Math.max(3,Math.min(15,sOpen));
   if(sOpen<12)chiefIssues.push({id:'ce-opening',role:'主编',category:'开篇抓力',severity:sOpen>=8?'medium':'high',title:`开篇切入偏慢（${sOpen}/15）`,detail:'主流连载黄金三行必须立刻抛动作、对话或反常细节，忌天气/铺垫式慢热开场。',quote:firstPara.slice(0,42),rewrite_directive:'删去开篇环境铺垫与慢热过渡，第一句直接用动作碰撞、反常异响或带火药味的台词切入现场。'});

   const cHits=CONFLICT_TOKENS.reduce((a,t)=>a+countSubstr(raw,t),0);
   const cDensity=cHits/Math.max(1,chars/100);
   const qMarks=countSubstr(raw,'？')+countSubstr(raw,'?')+countSubstr(raw,'！')+countSubstr(raw,'!');
   let sConflict=isShortPolish
    ?(15+Math.min(9,cHits*3)+(qMarks>=1?1:0))
    :(10+Math.min(14,Math.round(cDensity*4.5))+(qMarks>=1?1:0));
   if(isShortPolish){
    if(cHits===0)sConflict=Math.min(sConflict,16);
   }else{
    if(chars<90)sConflict=Math.min(sConflict,14);
    if(cHits<=1)sConflict=Math.min(sConflict,13);
   }
   if(metaPolluted)sConflict=Math.min(sConflict,10);
   sConflict=Math.max(5,Math.min(25,sConflict));
   if(sConflict<20)chiefIssues.push({id:'ce-conflict',role:'主编',category:'冲突与爽点',severity:sConflict<16?'high':'medium',title:`冲突张力与事件推进不足（${sConflict}/25）`,detail:'中段阻碍、筹码博弈或局势反转偏弱，读者容易觉得像流水账。',quote:'',rewrite_directive:'强化核心矛盾与即时阻力：让对手步步紧逼或突发意外，写出主角破局/反制/拿筹码的具体回合与情绪兑现。'});

   const anchors=(raw.match(SPEECH_ANCHOR_RE)||[]).length;
   let sChar;
   if(isShortPolish){
    sChar=14+(quoteMatches.length?3:0)+(anchors>=1?3:0);
   }else{
    if(dialogueRatio>=0.16&&dialogueRatio<=0.62&&quoteMatches.length>=2)sChar=16;
    else if((dialogueRatio>=0.08&&dialogueRatio<0.16)||(dialogueRatio>0.62&&dialogueRatio<=0.78))sChar=13;
    else if(quoteMatches.length===1)sChar=12;
    else sChar=9;
    if(anchors>=3)sChar+=4;else if(anchors>=1)sChar+=2;
    if(dialogueRatio>0.72&&anchors<2)sChar-=3;
   }
   if(abstractEmo.length)sChar-=Math.min(4,abstractEmo.length*2);
   sChar=Math.max(5,Math.min(20,sChar));
   if(sChar<16)chiefIssues.push({id:'ce-dialogue',role:'主编',category:'人物与对话',severity:sChar>=12?'medium':'high',title:`人物活人感与潜台词对话偏弱（${sChar}/20）`,detail:'对话占比偏低或缺少动作神态穿插，人物容易显得像播音员念旁白。',quote:'',rewrite_directive:'增加带潜台词与试探锋芒的人物交锋对话（控制在篇幅 20%–50%），每句重要台词配具体动作/停顿锚点。'});

   const sensHits=SENSORY_TOKENS.reduce((a,t)=>a+countSubstr(raw,t),0);
   const sensDensity=sensHits/Math.max(1,chars/100);
   let sSensory=10+Math.min(5,Math.round(sensDensity*2.2))-totalCliche*3-abstractEmo.length*2-(metaPolluted?7:0)-(sensHits===0?3:0);
   sSensory=Math.max(2,Math.min(15,sSensory));
   if(sSensory<12)chiefIssues.push({id:'ce-sensory',role:'主编',category:'去AI味质感',severity:sSensory<9?'high':'medium',title:`AI 痕迹偏重或五感细节稀薄（${sSensory}/15）`,detail:'缺乏具象声/光/触/味画面，或混杂了模板情绪词与套话。',quote:clicheHits[0]?.quote||'',rewrite_directive:'删净所有模板套话与抽象情绪词，补足 3 处以上具体五感触觉、声响或冷硬光影细节。'});

   let sRhythm=7;
   if(isShortPolish){sRhythm=8+(sentStd>=4?2:0)}
   else{
    if(avgPara>=22&&avgPara<=105)sRhythm+=2;else if(avgPara>145)sRhythm-=3;
    if(sentStd>=5)sRhythm+=1;else if(sentStd<2.2&&sentences.length>=4)sRhythm-=2;
    if(maxPara>180)sRhythm-=2;
    if(repeatedStarts>0)sRhythm-=1;
   }
   sRhythm=Math.max(3,Math.min(10,sRhythm));
   if(sRhythm<8)chiefIssues.push({id:'ce-rhythm',role:'主编',category:'节奏与呼吸感',severity:'medium',title:`句式节奏或分段呼吸感欠佳（${sRhythm}/10）`,detail:`当前均段 ${Math.round(avgPara)} 字、最长段 ${maxPara} 字，长短句交替张力不够。`,quote:'',rewrite_directive:'调整节奏：紧张动作处切短句加快鼓点，单段控制在 35–95 字内，关键动作或台词单独成行。'});

   const flatEnd=FLAT_END_RE.test(tailBlock);
   const hookEnd=HOOK_END_RE.test(tailBlock);
   let sHook=isShortPolish
    ?(13+(hookEnd?2:0)-(flatEnd?5:0))
    :(9+(hookEnd?5:0)+(paragraphs[paragraphs.length-1].length<=68&&!flatEnd?1:0)-(flatEnd?6:0));
   sHook=Math.max(3,Math.min(15,sHook));
   if(sHook<12){
    if(isShortPolish){
     chiefIssues.push({id:'ce-ending-hook',role:'主编',category:'段尾收束',severity:flatEnd?'high':'medium',title:`选区段尾收束偏软（${sHook}/15）`,detail:'局部精修的最后一句出现总结抒情腔，削弱了衔接下文的紧绷感。',quote:paragraphs[paragraphs.length-1].slice(-46),rewrite_directive:'收紧选区最后一句的动作或对话落点，去掉总结腔，严禁借机往后续写新场景。'});
    }else{
     chiefIssues.push({id:'ce-ending-hook',role:'主编',category:'断章钩子',severity:flatEnd?'high':'medium',title:`章末收尾泄气，追读钩子不足（${sHook}/15）`,detail:flatEnd?'结尾出现总结抒情或安稳收尾，读者看完没有立刻点“下一章”的冲动。':'尾段悬念感偏弱，建议把镜头猛然切在危机迫近或关键台词上。',quote:paragraphs[paragraphs.length-1].slice(-46),rewrite_directive:'彻底改写最后两段：严禁“告一段落/充满希望/各自休息”式总结，必须把结尾卡在突发异变、危险曝光或半句惊悚台词上。'});
    }
   }

   dimensions=[
    {key:'opening_hook',label:'开篇抓力与切入',score:sOpen,max_score:15,status:dimStatus(sOpen,15),comment:sOpen>=12?'切入利落有画面感':'首段偏慢热，建议直接从冲突/异常切入'},
    {key:'conflict_drive',label:isShortPolish?'动作张力与信息密度':'冲突推进与爽点',score:sConflict,max_score:25,status:dimStatus(sConflict,25),comment:sConflict>=20?'对抗与事件推力足':'缺乏实质阻碍或博弈翻转，张力偏平'},
    {key:'character_dialogue',label:'人物鲜活与潜台词',score:sChar,max_score:20,status:dimStatus(sChar,20),comment:sChar>=16?'台词有锋芒与动作锚点':'活人感不足，需增加带潜台词的交锋对话'},
    {key:'sensory_deslop',label:'去AI味与五感质感',score:sSensory,max_score:15,status:dimStatus(sSensory,15),comment:sSensory>=12?'五感扎实，无明显AI腔':'存在AI套话或抽象情绪，需换具象画面'},
    {key:'rhythm_density',label:'节奏密度与呼吸感',score:sRhythm,max_score:10,status:dimStatus(sRhythm,10),comment:sRhythm>=8?'段长与句式起伏适配手机追读':'段落偏密或句式偏平，需增强短句节奏'},
    {key:'ending_hook',label:isShortPolish?'段尾收束与承接劲道':'章末断章钩子',score:sHook,max_score:15,status:dimStatus(sHook,15),comment:sHook>=12?(isShortPolish?'收束利落、紧扣原选区':'结尾卡点精准有追读欲'):(isShortPolish?'段尾偏松，建议收紧动作或台词':'收尾偏平/泄气，急需加强悬念卡点')}
   ];
  }

  const objFailCount=juniorChecks.filter(c=>c.status==='fail'&&OBJECTIVE_FAIL_KEYS.has(c.key)).length;
  let rawTotal=dimensions.reduce((a,d)=>a+d.score,0);
  if(metaPolluted)rawTotal=Math.min(rawTotal,52);
  else if(objFailCount>0)rawTotal=Math.min(rawTotal,74);
  const totalScore=Math.max(0,Math.min(100,Math.round(rawTotal)));
  const [grade,gradeLabel]=gradeOf(totalScore);
  const lowScore=totalScore<passLine;
  const severeLowScore=totalScore<Math.max(60,passLine-10);
  const recommendRewrite=lowScore||metaPolluted||objFailCount>0;

  const combinedChecklist=[...juniorIssues,...chiefIssues].map(it=>({
   id:it.id,role:it.role,badge:`【${it.role}·${it.category}】`,severity:it.severity,
   title:it.title,detail:it.detail,quote:it.quote||'',directive:it.rewrite_directive,default_checked:true
  }));
  if(!combinedChecklist.length){
   combinedChecklist.push({
    id:'ce-polish-s-tier',role:'主编',badge:'【主编·冲刺S级】',severity:'low',
    title:'精修台词锐度与章尾悬念余韵',
    detail:'本稿已达主流商业连载精品标准，如需进一步冲刺 S 级可再削去 10% 冗余修饰词。',
    quote:'',directive:'保持现有剧情与人设不变，进一步收紧句式、放大对手施压感，让章尾最后一句更具冲击力。',default_checked:false
   });
  }

  const verdictHeadline=severeLowScore
   ?`🚨 主编拍桌退稿：才 ${totalScore} 分（${grade}级 · ${gradeLabel}），这水平发出去三章必扑！`
   :lowScore
    ?`💢 主编冷脸退修：${totalScore} 分（${grade}级 · ${gradeLabel}），离 80 分连载及格线还差 ${passLine-totalScore} 分！`
    :recommendRewrite
     ?`💢 小编红灯拦稿：虽勉强 ${totalScore} 分，但带着硬伤绝不许硬发！`
     :`✅ 主编勉强签发：${totalScore} 分（${grade}级 · ${gradeLabel}），算过关了`;
  const decisionPrompt=severeLowScore
   ?`才 ${totalScore} 分，纯属劝退读者的水稿/废稿！千万别直接采纳——立刻点「打回重修」，让 AI 照着毒舌小编和主编的红笔批注推倒改狠！`
   :lowScore
    ?`只有 ${totalScore} 分，放到网文连载区留不住追读！建议打回去让 AI 照着毒舌审核意见把节奏、冲突和套话一次性修到位。`
    :recommendRewrite
     ?'文笔虽勉强够线，但小编查出人称串台/排版硬伤，不改直接发会挨骂，建议先打回修干净。'
     :`达到商业连载及格线（${totalScore}/100），可直接比较采纳；若想冲 90+ 精品爆款线，照着下面意见再磨一轮。`;

  const sortedDims=[...dimensions].sort((a,b)=>(a.score/a.max_score)-(b.score/b.max_score));
  const strongest=sortedDims[sortedDims.length-1];
  const w1=sortedDims[0],w2=sortedDims[1];
  const chiefComment=`按商业连载毒舌标尺打 ${totalScore} 分（${grade}级）。唯一能看的是「${strongest.label}」（${strongest.score}/${strongest.max_score}）；`
   +(w1.status!=='pass'
    ?`最拉胯的是「${w1.label}」（${w1.score}/${w1.max_score}）${w2&&w2.status!=='pass'?`和「${w2.label}」（${w2.score}/${w2.max_score}），赶紧大改！`:'，赶紧补强！'}`
    :'六个维度居然没被我挑出硬伤，算是能发出去追更的成品了。');

  const baseline=ctx.previousScore!=null
   ?{score:ctx.previousScore,round:1}
   :getRewriteBaseline(ch.id,normTask,ctx.runId);
  const prevScore=baseline&&typeof baseline.score==='number'?baseline.score:null;
  const scoreDelta=prevScore!==null?totalScore-prevScore:null;

  const executiveEditor=buildLocalExecutiveVerdict({
   totalScore,grade,passLine,jeFail,recommendRewrite,dimensions,combinedChecklist,isSelectionPolish,sourceChars
  });

  return {
   source:'local',
   mode:isPlanning?'planning':'prose',
   task:normTask,
   selection_mode:Boolean(isSelectionPolish),
   source_chars:sourceChars,
   total_score:totalScore,
   grade,grade_label:gradeLabel,pass_line:passLine,
   low_score:lowScore,severe_low_score:severeLowScore,recommend_rewrite:recommendRewrite,
   verdict_headline:verdictHeadline,decision_prompt:decisionPrompt,
   previous_score:prevScore,score_delta:scoreDelta,rewrite_round:baseline?.round||0,
   metrics:{net_chars:chars,paragraphs:paragraphs.length,avg_para_len:avgPara,max_para_len:maxPara,dialogue_ratio:dialogueRatio,sentence_std:sentStd,cliche_count:totalCliche},
   junior_editor:{name:'编辑初审 · 责编校审',status:jeStatus,summary:jeSummary,checks:juniorChecks,cliche_hits:clicheHits.slice(0,12),issues:juniorIssues},
   chief_editor:{name:'主编复审 · 商业小说六维打分',score:totalScore,grade,grade_label:gradeLabel,comment:chiefComment,dimensions,issues:chiefIssues},
   executive_editor:executiveEditor,
   combined_checklist:combinedChecklist,
   compiled_rewrite_prompt:compileRewriteNotes({total_score:totalScore,grade,pass_line:passLine,executive_editor:executiveEditor,combined_checklist:combinedChecklist},null,'')
  };
 }

 function compileRewriteNotes(audit,checkedIds,authorNote=''){
  const list=Array.isArray(audit?.combined_checklist)?audit.combined_checklist:[];
  const selected=Array.isArray(checkedIds)&&checkedIds.length
   ?list.filter(item=>checkedIds.includes(item.id))
   :list.filter(item=>item.default_checked);
  const chosen=selected.length?selected:list.slice(0,4);
  const lines=chosen.slice(0,8).map((item,idx)=>`${idx+1}. ${item.badge}${item.directive}${item.quote?`（定位原句：「${item.quote}」）`:''}`);
  const extra=String(authorNote||'').trim();
  if(extra)lines.push(`${lines.length+1}. 【作者钦定意见（最高优先）】${extra}`);
  const eicRule=audit?.executive_editor?.word_budget_rule?`【总编篇幅纪律】${audit.executive_editor.word_budget_rule}\n`:'';
  const passLine=audit?.pass_line||80;
  return (`【总编退稿返修施工单（上稿得分 ${audit?.total_score??0}/100 · ${audit?.grade||'C'}级，签发红线 ${passLine} 分）】\n`
   +eicRule
   +lines.join('\n')
   +'\n硬性要求：保留原稿有效亮点与核心人物设定，严禁私自编造未登记的新规则，逐条落实编辑、主编与总编整改军令，严禁输出任何思考或解释，直接输出返修后的纯净正文。').slice(0,1850);
 }

 function candidateSelectionMeta(candidate){
  const isSel=Boolean((candidate?.task==='polish')&&(candidate?.source?.mode==='replace'||candidate?._selectionOrigin));
  const quote=String(candidate?.source?.range?.quote||'');
  const srcChars=isSel&&quote?netLen(quote):(typeof candidate?._sourceChars==='number'?candidate._sourceChars:null);
  return {selectionMode:isSel,sourceChars:srcChars&&srcChars>0?srcChars:null};
 }

 function cacheKey(candidate){
  const src=candidate.source;
  const identity=JSON.stringify([requestedProject,state.branch_id||state.project?.branch_id||'main',
   src?.chapter_id||activeChapter,src?.source_revision_id,src?.source_body_hash,src?.mode,src?.range?.start,src?.range?.end,
   candidate.ai_run_id||candidate._editorialSnapshotId,candidate.task]);
  const prev=auditInputs.get(candidate);
  if(prev&&prev.identity===identity&&prev.text===candidate.text)return prev;
  const key={identity,text:candidate.text};
  auditInputs.set(candidate,key);
  return key;
 }

 function evaluateForCandidate(candidate){
  if(!candidate||!String(candidate.text||'').trim())return null;
  const key=cacheKey(candidate);
  if(auditCache.has(key))return auditCache.get(key);
  const ch=chapter(candidate.source?.chapter_id)||chapter();
  const {selectionMode,sourceChars}=candidateSelectionMeta(candidate);
  const res=evaluateLocal(candidate.text,{task:candidate.task||'continue',chapter:ch,runId:candidate.ai_run_id,selectionMode,sourceChars});
  auditCache.set(key,res);
  return res;
 }

 function isServerAuditing(candidate){
  if(!candidate||!String(candidate.text||'').trim())return false;
  return serverInFlight.has(cacheKey(candidate));
 }

 // 任务卡或前文变动可能不产生新的本章版本。仅在审校使用期间保留原字段引用。
 function watchDraft(chapterId){
  const projectKeys=['summary','genre','goal'];
  const project=projectKeys.map(name=>state.project?.[name]);
  const fields=['id','revision_id',...Object.keys(CHAPTER_DRAFT_LABELS)];
  const index=state.chapters.findIndex(item=>item.id===chapterId);
  const prior=state.chapters.slice(0,index+1).map(item=>fields.map(name=>item[name]));
  return ()=>index>=0&&projectKeys.every((name,i)=>project[i]===state.project?.[name])&&
   prior.every((row,i)=>fields.every((name,j)=>state.chapters[i]?.[name]===row[j]));
 }

 function syncChapterReviewStatus(chapterReview){
  if(!chapterReview?.chapter_id||!['passed','needs_revision'].includes(chapterReview.review_status))return;
  const targetCh=chapter(chapterReview.chapter_id);
  if(targetCh){
   targetCh.review_status=chapterReview.review_status;
   if(chapterReview.reviewed_at)targetCh.reviewed_at=chapterReview.reviewed_at;
   if(chapterReview.review)targetCh.review=chapterReview.review;
  }
  refreshChapterReviewPill(targetCh);
 }

 async function requestAudit(candidate,ctx,automatic,onUpdated){
  if(!backendOnline||!candidate||!String(candidate.text||'').trim())return null;
  const ch=ctx.chapter||chapter(candidate.source?.chapter_id)||chapter();
  if(!ch||ch.id!==activeChapter||candidate.source&&(!candidateScopeCurrent(candidate)||candidate.source.chapter_id!==ch.id))return null;
  const key=cacheKey(candidate);
  if(serverInFlight.has(key))return null;
  const stillHere=currentNavigation(),body=ch.body,revision=ch.revision_id;
  const unchanged=watchDraft(ch.id);
  const ownsCard=()=>stillHere()&&cacheKey(candidate)===key&&chapter()?.body===body&&chapter()?.revision_id===revision&&
   (candidate._inspectionOnly?authorManuscriptAuditTarget===candidate:aiDraft===candidate)&&
   !['accepted','rejected'].includes(candidate.decision);
  const current=()=>ownsCard()&&unchanged();
  if(!current())return null;
  const {selectionMode,sourceChars}=candidateSelectionMeta(candidate);
  const baseline=ctx.previousScore!=null
   ?{score:ctx.previousScore,round:1}
   :getRewriteBaseline(ch.id,candidate.task||'continue',candidate.ai_run_id);
  serverInFlight.add(key);
  try{
   const resp=await authorJSON('/api/studio/editorial-audit',{
    method:'POST',
    headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'},
    body:JSON.stringify({
     text:candidate.text,
     task:candidate.task||'continue',
     chapter_id:ch.id,
     banned_cliches:activeBannedCliches(),
     previous_score:baseline?.score??null,
     source_chars:ctx.sourceChars??sourceChars,
     selection_mode:ctx.selectionMode??selectionMode,
     platform:authorProjectProfile(requestedProject).platform||'',
     preset_id:authorProjectProfile(requestedProject).preset_id||'',
     use_ai_models:automatic?authorStudioRoleRouting?.ai_audit_enabled!==false:true,
     force_ai_audit:automatic?undefined:ctx.forceAiAudit!==false
    })
   });
   // 本地评分与后台评分共用一张卡。不能在按下和松开之间换掉按钮，或把点击转给尚未看到的意见。
   const release=authorWaitForControlRelease('[data-editorial-scorecard]');
   if(release)await release;
   if(!current())return null;
   const srv=resp?.audit;
   if(!srv||!Number.isFinite(srv.total_score))throw new Error('本次审校未返回完整评分，请稍后重试');
   if(resp.chapter_review?.chapter_id===ch.id&&key.text===body)syncChapterReviewStatus(resp.chapter_review);
   const cur=auditCache.get(key);
   const merged={
    ...srv,
    source:'server',
    rewrite_round:Number(candidate._editorialRound||baseline?.round||cur?.rewrite_round||1)
   };
   if(automatic){
    const llmItems=(cur?.combined_checklist||[]).filter(i=>i.from_llm);
    merged.combined_checklist=[...llmItems,...(srv.combined_checklist||[])];
   }
   auditCache.set(key,merged);
   candidate._editorialAudit=merged;
   return merged;
  }finally{
   serverInFlight.delete(key);
   if(typeof onUpdated==='function'&&ownsCard()){
    // 即使结果已过期，当前卡片也要结束等待。不要带过期评分触发后续返修。
    const valid=unchanged();
    if(!valid)auditCache.delete(key);
    onUpdated(valid?auditCache.get(key)||null:null);
   }
  }
 }
 function refreshFromServer(candidate,ctx={}){
  return requestAudit(candidate,ctx,false);
 }

 function enrichFromServer(candidate,ctx={},onUpdated=null){
  if(!backendOnline||!candidate||!String(candidate.text||'').trim())return;
  if(['accepted','rejected'].includes(candidate.decision))return;
  // 手改候选只更新本机评分，避免自动发起额外的模型请求。
  if(candidate.author_edited||candidate.originalText&&candidate.text!==candidate.originalText)return;
  const runId=String(candidate.ai_run_id||'');
  const isFreshLive=Boolean(runId&&typeof authorLiveSessionRunIds!=='undefined'&&authorLiveSessionRunIds.has(runId));
  if(!isFreshLive||autoServerAuditedRuns.has(runId))return;
  const key=cacheKey(candidate);
  if(auditCache.get(key)?.source==='server'||serverInFlight.has(key))return;
  autoServerAuditedRuns.add(runId);
  void requestAudit(candidate,ctx,true,onUpdated).catch(()=>{});
 }

 function renderScorecardHTML(audit,opts={}){
  if(!audit)return '';
  const stateCls=audit.severe_low_score?'is-severe':audit.low_score?'is-low':'is-passed';
  const bannerCls=audit.severe_low_score?'is-severe':audit.low_score?'is-low':'is-passed';
  const deltaHtml=typeof audit.score_delta==='number'
   ?`<span class="studio-score-delta ${audit.score_delta>0?'is-up':audit.score_delta<0?'is-down':'is-flat'}">${audit.score_delta>0?`📈 上稿 ${audit.previous_score} 分 → 本稿 ${audit.total_score} 分（+${audit.score_delta} 分）`:audit.score_delta<0?`📉 上稿 ${audit.previous_score} 分 → 本稿 ${audit.total_score} 分（${audit.score_delta} 分）`:`↔ 与上稿持平（${audit.total_score} 分）`}</span>`
   :'';
  const rounds=Array.isArray(opts.rounds)?opts.rounds:[];
  const activeRunId=opts.activeRunId||'';
  let roundsBarHtml='';
  if(rounds.length>1){
   const bestRound=[...rounds].sort((a,b)=>b.score-a.score)[0];
   const regressed=bestRound&&bestRound.runId!==activeRunId&&bestRound.score>audit.total_score;
   roundsBarHtml=`<div class="studio-ed-rounds-bar" aria-label="编辑部多轮返修轨迹">
    <span class="studio-ed-rounds-label">🔄 返修轨迹</span>
    <div class="studio-ed-rounds-pills">${rounds.map(r=>`<button type="button" class="studio-ed-round-pill ${r.runId===activeRunId?'is-active':''} ${r.verdict==='approve'?'is-pass':'is-fail'}" data-editorial-switch-round="${esc(r.runId)}" title="点击查看第 ${r.round} 稿（${r.chars} 字 · ${r.score} 分）">第${r.round}稿 · ${r.score}分${r.runId===bestRound?.runId?' ★':''}</button>`).join('')}</div>
    ${regressed?`<small class="studio-ed-regress-tip">提示：第 ${bestRound.round} 稿得分更高（${bestRound.score} 分），点上方胶囊可一键切回最优稿</small>`:''}
   </div>`;
  }
  const jeChecksHtml=(audit.junior_editor?.checks||[]).map(c=>{
   const ico=c.status==='pass'?'✓':c.status==='warn'?'!':'✕';
   return `<span class="studio-je-pill" data-check-status="${esc(c.status)}" title="${esc(c.summary)}">${ico} ${esc(c.label)}</span>`;
  }).join('');
  const cliches=audit.junior_editor?.cliche_hits||[];
  const clicheHtml=cliches.length
   ?`<div class="studio-je-cliches"><span>命中套话：</span>${cliches.slice(0,6).map(h=>`<code title="${esc(h.advice)}">${esc(h.phrase)} ×${h.count}</code>`).join('')}</div>`
   :'';
  const dimsHtml=(audit.chief_editor?.dimensions||[]).map(d=>{
   const pct=Math.max(4,Math.min(100,Math.round((d.score/Math.max(1,d.max_score))*100)));
   return `<div class="studio-dim-row" data-dim-status="${esc(d.status)}">
    <div class="studio-dim-head"><span>${esc(d.label)}</span><span>${d.score}/${d.max_score}</span></div>
    <div class="studio-dim-bar"><i style="width:${pct}%"></i></div>
    <div class="studio-dim-comment">${esc(d.comment)}</div>
   </div>`;
  }).join('');
  const eic=audit.executive_editor||buildLocalExecutiveVerdict({
   totalScore:audit.total_score,grade:audit.grade,passLine:audit.pass_line||80,
   jeFail:(audit.junior_editor?.checks||[]).filter(c=>c.status==='fail').length,
   recommendRewrite:audit.recommend_rewrite,dimensions:audit.chief_editor?.dimensions||[],
   combinedChecklist:audit.combined_checklist||[],isSelectionPolish:Boolean(audit.selection_mode),sourceChars:audit.source_chars||null
  });
  const eicApprove=eic.verdict==='approve';
  const eicOrdersHtml=(eic.must_fix_orders||[]).length
   ?`<ol class="studio-eic-orders">${eic.must_fix_orders.slice(0,5).map(od=>`<li><span class="studio-eic-prio is-${esc(String(od.priority||'P1').toLowerCase())}">${esc(od.priority||'P1')}</span><div><strong>${esc(od.order)}</strong>${od.target_quote?`<small>原句定位：「${esc(od.target_quote)}」</small>`:''}</div></li>`).join('')}</ol>`
   :'';
  const eicKeepHtml=(eic.keep_strengths||[]).length
   ?`<div class="studio-eic-keep"><span>💎 保留亮点：</span>${esc(eic.keep_strengths.slice(0,2).join('；'))}</div>`
   :'';
  const eicTel=audit.ai_telemetry||{};
  const eicTelSec=eicTel.latency_ms?` · ${(Number(eicTel.latency_ms)/1000).toFixed(1)}s`:'';
  const eicModeLabel=audit.ai_powered
   ?(audit.audit_mode==='multi_model_3roles'?'多模型分席三审':'单模型三审')
   :(opts.aiAuditing?'AI 三审中…':'本机规则初筛');
  const eicModelTag=audit.ai_powered
   ?`<span class="studio-role-model-pill is-savage-ai">🤖 ${esc(eicModeLabel)} · ${esc(eic.model_used||audit.chief_editor?.model_used||(eicTel.models||[])[0]||'AI模型')}${esc(eicTelSec)}</span>`
   :`<span class="studio-role-model-pill">📏 ${esc(eicModeLabel)} · 签发线 ${eic.pass_score||80} 分</span>`;
  const fallbackNoticeHtml=(!opts.aiAuditing&&!audit.ai_powered&&(audit.ai_degraded||audit.ai_fallback_note))
   ?`<div class="studio-ed-fallback-alert" role="alert">⚠️ AI 三级会审未能完成，当前展示为本机规则快评（0 费用）：${esc(audit.ai_fallback_note||'模型暂未返回可解析结果')}</div>`
   :((!opts.aiAuditing&&audit.ai_powered&&audit.ai_fallback_note)
    ?`<div class="studio-ed-fallback-alert is-partial" role="status">ℹ️ 部分审稿席位已回退：${esc(audit.ai_fallback_note)}</div>`
    :'');
  const checklist=audit.combined_checklist||[];
  const uiKey=activeRunId||opts.snapshotId||'default';
  const uiState=getUiState(uiKey);
  if(uiState.checkedIds===null){
   uiState.checkedIds=new Set(checklist.filter(i=>i.default_checked).map(i=>i.id));
  }
  const checkedCount=checklist.filter(i=>uiState.checkedIds.has(i.id)).length;
  const checklistHtml=checklist.map(item=>`<label class="studio-editorial-check-item" data-severity="${esc(item.severity||'medium')}">
   <input type="checkbox" data-editorial-check="${esc(item.id)}" ${uiState.checkedIds.has(item.id)?'checked':''}>
   <div><span class="studio-editorial-check-badge">${esc(item.badge)}</span><strong>${esc(item.title)}</strong>${item.quote?`<small class="studio-check-quote">原句：「${esc(item.quote)}」</small>`:''}<small>${esc(item.directive)}</small></div>
  </label>`).join('');
  const prefillNote=uiState.authorNote||(opts.authorNote??authorReadChapterNote());
  const needsRework=!eicApprove||Boolean(audit.recommend_rewrite);
  const rewriteBtnLabel=needsRework
   ?(opts.inspectionOnly?'↺ 按总编施工单重写':'↺ 总编督办 · 打回重修')
   :'✨ 按施工单再精修';
  const rewriteBtnCls=needsRework?'primary-btn studio-editorial-rewrite-btn is-urgent':'ghost-btn studio-editorial-rewrite-btn';
  const canLLM=typeof authorAIModelConfigured==='function'?authorAIModelConfigured():false;
  const jeModelUsed=String(audit.junior_editor?.model_used||'').trim();
  const ceModelUsed=String(audit.chief_editor?.model_used||'').trim();
  const jeBadgeHtml=opts.aiAuditing&&!jeModelUsed
   ?'<span class="studio-role-model-pill is-auditing">🤖 编辑校审中…</span>'
   :jeModelUsed
    ?`<span class="studio-role-model-pill is-savage-ai">🤖 ${esc(jeModelUsed)}</span>`
    :`<span>${audit.metrics?.net_chars||0} 字 · ${audit.metrics?.paragraphs||0} 段</span>`;
  const ceBadgeHtml=opts.aiAuditing&&!ceModelUsed
   ?'<span class="studio-role-model-pill is-auditing">🤖 主编打分中…</span>'
   :ceModelUsed
    ?`<span class="studio-role-model-pill is-savage-ai">🤖 ${esc(ceModelUsed)}</span>`
    :`<span>${audit.source==='server'?'联动全书设定':'本机初筛'}</span>`;
  const allMustFix=Array.isArray(eic.must_fix_orders)?eic.must_fix_orders:[];
  const topOrdersHtml=allMustFix.length
   ?`<ol class="studio-eic-orders">${allMustFix.slice(0,4).map(od=>`<li><span class="studio-eic-prio is-${esc(String(od.priority||'P1').toLowerCase())}">${esc(od.priority||'P1')}</span><div><strong>${esc(od.order)}</strong>${od.target_quote?`<small>原句：「${esc(od.target_quote)}」</small>`:''}</div></li>`).join('')}${allMustFix.length>4?`<li class="studio-eic-orders-more">另有 ${allMustFix.length-4} 条必改军令，展开下方四审详情查看全部</li>`:''}</ol>`
   :'';
  return `<div class="studio-editorial-card ${stateCls}" data-editorial-scorecard data-ui-key="${esc(uiKey)}" data-score="${audit.total_score}" data-grade="${esc(audit.grade)}" data-ai-powered="${audit.ai_powered?'1':'0'}">
   ${roundsBarHtml}
   ${fallbackNoticeHtml}
   <div class="studio-editorial-top is-compact">
    <div class="studio-score-badge grade-${esc(audit.grade)}" aria-label="编辑部综合评分 ${audit.total_score} 分">
     <strong>${audit.total_score}</strong><span>${esc(audit.grade)}级</span>
    </div>
    <div class="studio-editorial-headline">
     <div class="studio-eic-head">
      <div class="studio-eic-title"><strong>🏛 总编裁决</strong><span class="studio-eic-stamp ${eicApprove?'is-approve':'is-reject'}">${eicApprove?'✅ 准予签发':'🚨 退回重修'}</span></div>
      ${eicModelTag}
     </div>
     <p class="studio-eic-summary">${esc(eic.summary||audit.chief_editor?.comment||'')}</p>
     ${deltaHtml}
    </div>
   </div>
   ${eicKeepHtml}
   ${topOrdersHtml}
   <div class="studio-editorial-actions is-compact">
    <button type="button" class="${rewriteBtnCls}" data-editorial-rewrite>${rewriteBtnLabel}</button>
    ${canLLM?`<button type="button" class="ghost-btn" data-editorial-llm-review title="立即调用编辑 + 主编 + 总编 AI 模型重新会审">🧠 AI 三级真审</button>`:''}
    <button type="button" class="ghost-btn studio-ed-partner-btn" data-editorial-to-partner title="把本次审稿意见与必改军令带去灵感搭档，逐条精修正文">💬 带去灵感搭档改稿</button>
   </div>
   <details class="studio-ed-details" data-editorial-details ${uiState.detailsOpen?'open':''}>
    <summary><span>展开四审详情与自定批注</span><small class="studio-ed-details-stat">6维 · ${checkedCount}/${checklist.length}项</small></summary>
    <div class="studio-ed-details-body">
     ${eic.word_budget_rule?`<div class="studio-eic-rule">📐 ${esc(eic.word_budget_rule)}</div>`:''}
     <div class="studio-editorial-roles">
      <div class="studio-role-box">
       <div class="studio-role-box-head"><span>👩‍💻 毒舌编辑初审</span>${jeBadgeHtml}</div>
       <p class="studio-role-summary">${esc(audit.junior_editor?.summary||'')}</p>
       <div class="studio-je-checks">${jeChecksHtml}</div>
       ${clicheHtml}
      </div>
      <div class="studio-role-box">
       <div class="studio-role-box-head"><span>👨‍⚖️ 商业主编六维（签发线 ${audit.pass_line||80}）</span>${ceBadgeHtml}</div>
       <div class="studio-editorial-dims">${dimsHtml}</div>
      </div>
     </div>
     <div class="studio-editorial-checklist" role="group" aria-label="编辑部审核整改清单">${checklistHtml}</div>
     <div class="studio-editorial-author-note">
      <label>✍️ 作者钦定修改意见（最高优先）：</label>
      <input type="text" data-editorial-author-note maxlength="400" value="${esc(prefillNote)}" placeholder="例如：保留血池对话，删掉虚假规则，把结尾写冷硬">
     </div>
    </div>
   </details>
  </div>`;
 }

 function bindScorecardEvents(host,audit,{context='editor',onRewrite,onDeepLLM,onAdopt,onSwitchRound,canTransfer}={}){
  if(!host||!audit)return;
  const card=host.querySelector('[data-editorial-scorecard]');
  const uiState=getUiState(card?.dataset.uiKey||'default');
  const detailsEl=host.querySelector('[data-editorial-details]');
  if(detailsEl){
   detailsEl.addEventListener('toggle',()=>{uiState.detailsOpen=detailsEl.open});
  }
  host.querySelectorAll('[data-editorial-check]').forEach(cb=>{
   cb.addEventListener('change',()=>{
    if(!uiState.checkedIds)uiState.checkedIds=new Set();
    if(cb.checked)uiState.checkedIds.add(cb.dataset.editorialCheck);
    else uiState.checkedIds.delete(cb.dataset.editorialCheck);
   });
  });
  const noteInput=host.querySelector('[data-editorial-author-note]');
  if(noteInput){
   noteInput.addEventListener('input',()=>{
    uiState.authorNote=noteInput.value;
    if(noteInput.isConnected)authorSaveChapterNote(noteInput.value);
    document.querySelectorAll('[data-editorial-author-note],[data-theater-author-note]').forEach(el=>{
     if(el!==noteInput&&el.value!==noteInput.value)el.value=noteInput.value;
    });
   });
  }
  host.querySelectorAll('[data-editorial-switch-round]').forEach(btn=>btn.addEventListener('click',()=>{
   if(typeof onSwitchRound==='function')onSwitchRound(btn.dataset.editorialSwitchRound);
  }));
  host.querySelector('[data-editorial-rewrite]')?.addEventListener('click',async e=>{
   const btn=e.currentTarget;
   const checkedIds=[...host.querySelectorAll('[data-editorial-check]:checked')].map(cb=>cb.dataset.editorialCheck);
   const authorNote=noteInput?.value||'';
   const notes=compileRewriteNotes(audit,checkedIds,authorNote);
   if(typeof onRewrite==='function'){
    btn.disabled=true;
    try{await onRewrite({checkedIds,authorNote,notes,audit,context})}
    finally{if(btn.isConnected)btn.disabled=false}
   }
  });
  host.querySelector('[data-editorial-llm-review]')?.addEventListener('click',async e=>{
   const btn=e.currentTarget;
   if(typeof onDeepLLM==='function'){
    btn.disabled=true;
    const oldTxt=btn.textContent;
    btn.textContent='🏛 编辑+主编+总编会审中…';
    try{await onDeepLLM({audit,context})}
    finally{if(btn.isConnected){btn.disabled=false;btn.textContent=oldTxt}}
   }
  });
  host.querySelector('[data-editorial-adopt]')?.addEventListener('click',()=>{
   if(typeof onAdopt==='function')onAdopt();
  });
  host.querySelector('[data-editorial-to-partner]')?.addEventListener('click',()=>{
   // 报告可以保留供阅读，转交给助手之前必须确认它仍对应当前稿件。
   if(!card?.isConnected||!canTransfer?.())return toast('审校依据已变化，请打开对应章节并重新审校。');
   globalThis.MoyuAgentChat?.openWithAudit?.(audit,chapter());
  });
 }

 function appendDeepLLMCritiques(candidate,critiques){
  if(!candidate||!Array.isArray(critiques)||!critiques.length)return null;
  const key=cacheKey(candidate);
  const existing=auditCache.get(key)||evaluateForCandidate(candidate);
  if(!existing)return null;
  const added=critiques.slice(0,5).map((item,idx)=>({
   id:`llm-chief-${Date.now()}-${idx}`,
   role:'大模型主编',
   badge:'【大模型主编·深审】',
   severity:'high',
   title:String(item.title||item.category||'深度审稿指出问题').slice(0,48),
   detail:String(item.description||item.message||'').slice(0,140),
   quote:'',
   directive:String(item.suggestion||item.description||item.message||item.title||'按主编意见精修本段').slice(0,180),
   default_checked:true,
   from_llm:true
  }));
  const next={
   ...existing,
   combined_checklist:[...added,...(existing.combined_checklist||[]).filter(i=>!i.from_llm)]
  };
  auditCache.set(key,next);
  candidate._editorialAudit=next;
  return next;
 }

 return {
  watchDraft,evaluateLocal,evaluateForCandidate,enrichFromServer,refreshFromServer,isServerAuditing,compileRewriteNotes,displayVersion,
  rememberRewriteBaseline,getRewriteBaseline,recordRound,getRounds,clearHistory,renderScorecardHTML,bindScorecardEvents,
  appendDeepLLMCritiques
 };
})();

let authorManuscriptAuditTarget=null;

function authorResetEditorial(){
 authorManuscriptAuditTarget=null;

}

function authorTargetManuscript(value){authorManuscriptAuditTarget=value}
