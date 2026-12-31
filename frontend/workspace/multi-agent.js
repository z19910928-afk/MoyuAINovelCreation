'use strict';

// 多角色写作。

/* ========== Studio 多智能体写作编辑部（4 角色协同接力） ========== */
const MoyuStudioMultiAgent=(()=>{
 const ROLES=[
  {id:'planner',name:'终审总编（统筹与拍板）',icon:'🏛',task:'scene',aliases:[],costLabel:'模型 · 施工图与总编裁决',desc:'拆解本章核心冲突、场景起伏与章尾强钩子，并在完稿后终审拍板签发或开具《返修施工单》。',defaultPersona:'注重冲突密度、信息差推进与章尾留钩，未过签发线绝不和稀泥，必须开出可执行的靶向返修令。'},
  {id:'lore',name:'设定核查官（本机规则红线）',icon:'🛡',task:null,aliases:[],costLabel:'0 费用本机确定性核查',desc:'动笔前 0 费用瞬间核对世界观设定卡、伏笔与人物记忆，不消耗模型额度；完稿后交由 AI 编辑部模型三审。',defaultPersona:'严守已确认设定与物理常识边界，发现假规则、穿帮或 AI 塑料套话直接红灯拦截。'},
  {id:'writer',name:'AI 作者（主笔执笔与返修）',icon:'✍️',task:'continue',aliases:[],costLabel:'模型 · 正文创作与重写',desc:'带着总编施工图与设定铁律流式执笔，接到《总编退稿返修令》后逐条靶向动刀重写直到过审。',defaultPersona:'用可观察动作和细节表现情绪，句式有节奏感，严禁私自编造设定或擅自越界扩写。'},
  {id:'critic',name:'商业主编（节奏与六维打分）',icon:'👨‍⚖️',task:'semantic_review',aliases:['check'],costLabel:'主编六维打分 + 模型深审',desc:'按主流商业小说六维标尺严格打分（及格线 80 分），揪出开篇慢热、冲突乏力与断章泄气处。',defaultPersona:'直指开篇慢热、冲突乏力、人物脸谱化与断章泄气处，每条意见给具体可改方案。'}
 ];
 const TEAM_PRESETS=[
  {id:'webnovel-fast',name:'爽文强节奏编辑部',tagline:'高密度冲突 · 强预期兑现 · 章尾强钩子',
   personas:{
    planner:'按「立目标→遇强阻→小反转→大悬念」排布场景，每章必须给出清晰爽点或悬念回报。',
    lore:'紧盯主角底牌、境界/资源数值和敌我信息差，禁止前后战力崩坏。',
    writer:'短段推进、动作利落、对话交锋带情绪落差，砍掉多余心理独白与水词。',
    critic:'重点抓注水段落、主角降智、爽点泄气和章尾钩子偏弱的问题。'
   }},
  {id:'mystery-tight',name:'悬疑烧脑推理组',tagline:'线索公平前置 · 信息差博弈 · 严查逻辑漏洞',
   personas:{
    planner:'围绕信息不对称设计试探与误导，每章埋设至少一条可复盘的细节线索。',
    lore:'严查角色知情范围、时间先后、物证去向与不在场证明冲突。',
    writer:'文风冷峻克制，把关键线索藏在动作、物品与环境细节里，不生硬点破。',
    critic:'逐句排查时间线穿帮、角色提前知道未知信息或推理跳跃。'
   }},
  {id:'literary-depth',name:'细腻质感文学组',tagline:'五感白描 · 潜台词对峙 · 人物弧光',
   personas:{
    planner:'强调场景情绪递进与人物两难选择，让每一次决定都有真实心理与现实代价。',
    lore:'守护人物性格底色、隐秘软肋与过往创伤的一贯性。',
    writer:'注重光线、声音、气味与肢体留白，让人物通过潜台词和克制反应流露情感。',
    critic:'指出说教腔、模板化形容词、情绪转折生硬或人物脸谱化处。'
   }},
  {id:'court-strategy',name:'古风权谋群像组',tagline:'多方势力牵制 · 留白交锋 · 称谓礼制严谨',
   personas:{
    planner:'兼顾明暗双线与多方势力博弈，确保对手智商在线且动机成立。',
    lore:'严盯官职礼制、人物称谓、阵营关系与前文承诺的政治筹码。',
    writer:'语言雅致凝练、收束现代网络口语，对话讲究弦外之音与气场压制。',
    critic:'重点查称谓错乱、对手强行降智、朝堂逻辑失真与现代违和词。'
   }}
 ];

 function storageKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default-project';
  return `moyu.studio.multiAgent:${pid}`;
 }
 function defaultConfig(){
  return {presetId:'webnovel-fast',personas:{},longChapter:true,criticFast:false};
 }
 // 角色要求按书共用。读取失败与从未设置是两种状态，未读到旧值时禁止用默认值覆盖。
 const pendingRoles=new Map();
 const configReadError='暂时读不到本书的角色设置，旧记录已保留。请在四角色接力工作间重新读取。';
 const pendingRoleError='本书有角色要求尚未保存。请回到四角色接力工作间重试或复制留存。';
 function readConfig(){return readStoredConfig(storageKey())}
 function readStoredConfig(key){
  try{
   const raw=localStorage.getItem(key);
   if(raw===null)return defaultConfig();
   const parsed=JSON.parse(raw);
   const record=v=>v&&typeof v==='object'&&!Array.isArray(v);
   if(!record(parsed)||
      ('personas'in parsed&&(!record(parsed.personas)||Object.values(parsed.personas).some(v=>typeof v!=='string')))||
      ('presetId'in parsed&&typeof parsed.presetId!=='string')||
      ['longChapter','criticFast'].some(k=>k in parsed&&typeof parsed[k]!=='boolean'))throw new Error();
   const cfg={...defaultConfig(),...parsed};
   if(!TEAM_PRESETS.some(p=>p.id===cfg.presetId))cfg.presetId=defaultConfig().presetId;
   return cfg;
  }catch{throw new Error(configReadError)}
 }
 function loadConfig(){
  if(pendingRoles.has(storageKey()))throw new Error(pendingRoleError);
  return readConfig();
 }
 function saveConfig(cfg,key=storageKey()){
  const raw=JSON.stringify(cfg);
  try{
   localStorage.setItem(key,raw);
   if(localStorage.getItem(key)!==raw)throw new Error();
  }catch{throw new Error('本机未能确认保存角色设置，请核对后重试。')}
  return cfg;
 }
 function configView(){
  const pending=pendingRoles.get(storageKey());
  if(pending)return {cfg:pending.cfg,pending,error:pending.error};
  try{return {cfg:readConfig()}}
  catch(e){return {cfg:defaultConfig(),error:e.message}}
 }
 function configMatches(a,b){
  return a.presetId===b.presetId&&a.longChapter===b.longChapter&&a.criticFast===b.criticFast&&
   ROLES.every(({id})=>String(a.personas[id]||'')===String(b.personas[id]||''));
 }
 function withConfigLock(key,save){
  return authorWithLocalSettingsLock('moyu:role-config:'+key.slice('moyu.studio.multiAgent:'.length),save,true);
 }
 function updateConfig(base,patch){
  const key=storageKey();
  if(pendingRoles.has(key))throw new Error(pendingRoleError);
  const job={cfg:base,saving:true};
  pendingRoles.set(key,job);
  job.done=withConfigLock(key,()=>{
   if(pendingRoles.get(key)!==job)return;
   const latest=readStoredConfig(key);
   if(!configMatches(base,latest))throw new Error('本书的角色设置已在别处改变，请核对后再操作。');
   return saveConfig({...latest,...patch},key);
  }).finally(()=>{
   if(pendingRoles.get(key)===job)pendingRoles.delete(key);
  });
  return job.done;
 }
 function savePersona(base,role,value){
  const key=storageKey(),previous=pendingRoles.get(key);
  if(previous&&!previous.role)throw new Error(pendingRoleError);
  // 等待另一窗口时可能连续输入、改动多格或重绘。每格只保留最终文字，始终与最先看到的值比较。
  const job=previous||{edits:new Map(),cfg:{...base,personas:{...base.personas}}};
  if(!job.edits.has(role))job.edits.set(role,{
   presetId:base.presetId,before:String(base.personas[role]||'')
  });
  job.role=role;
  job.cfg.personas[role]=value;
  if(job.saving)return job;
  job.error='';
  job.saving=true;
  pendingRoles.set(key,job);
  job.done=withConfigLock(key,()=>{
   // 切书仍要写到原来的书。移出作品或明确放弃时则不能再写。
   if(pendingRoles.get(key)!==job)return false;
   const latest=readStoredConfig(key);
   const personas={...latest.personas};
   for(const [id,edit] of job.edits){
    const text=job.cfg.personas[id].trim();
    const current=String(personas[id]||'');
    if(current===text)continue;
    if(current!==edit.before||latest.presetId!==edit.presetId){
     job.role=id;
     throw new Error('其他窗口已改变这项要求或流派。请复制留存，再读取新设置。');
    }
    personas[id]=text;
   }
   if(!configMatches(latest,{...latest,personas}))saveConfig({...latest,personas},key);
   pendingRoles.delete(key);
   for(const id of job.edits.keys())job.cfg.personas[id]=job.cfg.personas[id].trim();
   return true;
  }).catch(e=>{
   job.saving=false;
   job.error=e.message||'本机未能确认保存角色设置，请核对后重试。';
   return false;
  });
  return job;
 }

 function reloadConfig(){
  const cfg=readConfig();
  pendingRoles.delete(storageKey());
  return cfg;
 }
 function forgetConfig(pid){pendingRoles.delete(`moyu.studio.multiAgent:${pid}`)}
 function hasPendingConfig(){return pendingRoles.size>0}
 function getPreset(presetId){
  return TEAM_PRESETS.find(p=>p.id===presetId)||TEAM_PRESETS[0];
 }
 function effectivePersona(roleId,cfg=loadConfig()){
  const custom=String(cfg?.personas?.[roleId]||'').trim();
  if(custom)return custom;
  const preset=getPreset(cfg?.presetId);
  const role=ROLES.find(r=>r.id===roleId);
  return preset?.personas?.[roleId]||role?.defaultPersona||'';
 }
 function resolveRoleModel(roleId,settings,opts={}){
  const role=ROLES.find(r=>r.id===roleId);
  if(!role||!role.task)return {label:'确定性引擎（0 费用）',dedicated:false,configured:true};
  const s=settings||{};
  const conns=Array.isArray(s.connections)?s.connections:[];
  const taskMap=s.task_connections&&typeof s.task_connections==='object'?s.task_connections:{};
  const rr=(typeof authorStudioRoleRouting==='object'&&authorStudioRoleRouting)||null;
  const rrDirect=rr?({writer:rr.writer_connection_id,planner:rr.editor_connection_id,critic:rr.chief_editor_connection_id}[roleId]||''):'';
  const preferredOrder=roleId==='critic'&&opts?.criticFast?['check','semantic_review']:[role.task,...(Array.isArray(role.aliases)?role.aliases:[])];
  let chosenId=rrDirect||'';
  if(!chosenId){for(const taskKey of preferredOrder){if(taskMap[taskKey]){chosenId=taskMap[taskKey];break}}}
  const dedicated=Boolean(chosenId);
  const lookupId=chosenId||s.default_connection_id||'';
  const conn=lookupId?conns.find(c=>c.id===lookupId):null;
  if(conn){
   const label=conn.name||conn.model||'已配置模型';
   return {label:dedicated?`${label}（专用）`:`${label}（默认）`,dedicated,configured:true};
  }
  if(s.configured||s.model){
   return {label:`${s.model||'已配置模型'}（默认）`,dedicated:false,configured:true};
  }
  return {label:'未配置模型（离线演练）',dedicated:false,configured:false};
 }
 function formatPlannerOutput(rawResult,chapterObj){
  const st=rawResult&&typeof rawResult==='object'?rawResult.structured:null;
  if(st&&typeof st==='object'&&(st.goal||st.obstacle||st.exit||st.pov)){
   const lines=[];
   if(st.pov)lines.push(`【视角】${String(st.pov).trim()}`);
   if(st.location)lines.push(`【地点】${String(st.location).trim()}${st.time?` · ${String(st.time).trim()}`:''}`);
   if(st.goal)lines.push(`【本章目标】${String(st.goal).trim()}`);
   if(st.obstacle)lines.push(`【核心阻力】${String(st.obstacle).trim()}`);
   if(st.actions)lines.push(`【关键动作】${String(st.actions).trim()}`);
   if(st.sensory)lines.push(`【氛围细节】${String(st.sensory).trim()}`);
   if(st.exit)lines.push(`【章尾钩子】${String(st.exit).trim()}`);
   return {
    memo:lines.join('\n'),
    fields:{
     pov:String(st.pov||'').trim(),
     chapter_goal:String(st.goal||'').trim(),
     scene_plan:[st.location?`地点：${st.location}`:'',st.obstacle?`阻力：${st.obstacle}`:'',st.actions?`动作：${st.actions}`:'',st.sensory?`氛围：${st.sensory}`:''].filter(Boolean).join('\n'),
     hook:String(st.exit||'').trim()
    }
   };
  }
  const text=String(typeof rawResult==='string'?rawResult:rawResult?.text||'').trim();
  const fallback=text||`【本章目标】${chapterObj?.chapter_goal||'推进主线冲突'}\n【核心阻力】对手步步紧逼，主角必须做出不可撤回的选择\n【章尾钩子】留下引出下一章的突发悬念`;
  return {memo:fallback,fields:null};
 }
 function buildLoreChecklist({chapter:ch=null,contextPack=null,consistencyReport=null,records=[],plot=null,memory=[]}){
  const lines=[];
  const recList=Array.isArray(records)?records:[];
  const ctxRecIds=new Set((contextPack?.records||[]).map(r=>r.id));
  const povText=String(ch?.pov||'').trim();
  const titleGoal=`${ch?.title||''} ${ch?.chapter_goal||''} ${ch?.scene_plan||''}`;
  const prioritized=recList.filter(r=>ctxRecIds.has(r.id)||(povText&&r.name&&povText.includes(r.name))||(r.name&&titleGoal.includes(r.name)));
  const shownRecs=(prioritized.length?prioritized:recList).slice(0,5);
  if(shownRecs.length){
   lines.push('【核心人物与设定红线】');
   shownRecs.forEach(r=>{
    const brief=String(r.description||'暂无描述').replace(/\s+/g,' ').trim().slice(0,95);
    lines.push(`- ${r.type||'设定'}「${r.name}」：${brief}`);
   });
  }
  const ks=contextPack?.budget?.knowledge_scope;
  if(ks&&Number(ks.filtered_count)>0){
   lines.push(`【知识边界提醒】当前视角有 ${ks.filtered_count} 条隐藏/未揭示状态不可提前剧透。`);
  }
  const openPlots=[
   ...((plot?.setup||[]).map(x=>typeof x==='string'?x:x?.text)),
   ...((plot?.develop||[]).map(x=>typeof x==='string'?x:x?.text))
  ].filter(Boolean).slice(0,4);
  if(openPlots.length){
   lines.push('【待推进/待回收伏笔】');
   openPlots.forEach(t=>lines.push(`- ${String(t).slice(0,80)}`));
  }
  const confirmedMem=(Array.isArray(memory)?memory:[]).filter(m=>['已确认','accepted'].includes(m?.status)&&!m?.stale).slice(0,3);
  if(confirmedMem.length){
   lines.push('【已确认前文事实】');
   confirmedMem.forEach(m=>lines.push(`- ${m.name}：${String(m.note||m.source_quote||'').slice(0,70)}`));
  }
  const risky=(consistencyReport?.findings||[]).filter(f=>['blocker','high'].includes(f?.severity)).slice(0,3);
  if(risky.length){
   lines.push('【避坑预警（一致性引擎检出）】');
   risky.forEach(f=>lines.push(`- [${f.category_label||f.category}] ${f.title}：${String(f.detail||'').slice(0,70)}`));
  }
  if(!lines.length){
   return '【设定管家核查】当前设定库与一致性报告暂无高危冲突，请保持人物语气前后统一、严格承接上章状态。';
  }
  return lines.join('\n').slice(0,1200);
 }
 function composeWriterInstruction({preset,customPersona='',loreReminder='',plannerMemo='',loreMemo='',chapter:ch=null,extraNote=''}){
  const parts=[`【编辑部协作流派】${preset?.name||'标准长篇编辑部'}（${preset?.tagline||''}）`];
  const writerRule=String(customPersona||preset?.personas?.writer||'').trim();
  if(writerRule)parts.push(`【执笔作家要求】${writerRule}`);
  const planText=String(plannerMemo||'').trim()||[ch?.chapter_goal?`本章目标：${ch.chapter_goal}`:'',ch?.scene_plan?`场景计划：${ch.scene_plan}`:'',ch?.hook?`章尾钩子：${ch.hook}`:''].filter(Boolean).join('\n');
  if(planText)parts.push(`【总编分场施工图】\n${planText.slice(0,680)}`);
  const loreText=String(loreMemo||'').trim();
  // 提醒只在发给执笔时加入一次，不能写进可编辑的核查便签，否则改名或清空后仍会发出旧要求。
  if(loreReminder)parts.push('【作者附加提醒】'+loreReminder.slice(0,400));
  if(loreText)parts.push(`【设定管家铁律】\n${loreText.slice(0,680)}`);
  const note=String(extraNote||'').trim();
  if(note)parts.push(`【作者补充要求】${note.slice(0,220)}`);
  const voiceDirective=(typeof backendOnline!=='undefined'&&!backendOnline&&typeof MoyuStudioVoiceProfile!=='undefined')?MoyuStudioVoiceProfile.buildStyleDirective(undefined,{task:'continue'}):'';
  if(voiceDirective)parts.push(voiceDirective);
  return parts.join('\n\n').slice(0,1950);
 }
 // 先核对任务和费用回执，再匹配模型输出错误。超时和取消也可能出现“格式”等关键词。
 function canFallbackCriticJob(job){
  const result=job?.result;
  return job?.task==='semantic_review'&&job.status==='failed'&&job.execution_status==='failed'&&
   !job.cancel_requested&&!job.restored_read_only&&!job.materials_read_only&&
   ['usage_reported','not_dispatched'].includes(result?.billing_state)&&
   ['failed','truncated','invalid_evidence'].includes(result.completion_state)&&
   !/取消|中断|停止|超时|abort|cancel|interrupt|time[d _-]*out|502|503|unknown/i.test([job.error,result.error_code,result.error].join(' '));
 }
 function shouldFallbackCriticError(errMsg){
  const msg=String(errMsg||'').trim();
  if(!msg)return false;
  if(/取消|abort|至少\s*60\s*字|401|403|密钥|今日生成上限|未配置/.test(msg))return false;
  return /未完整生成|截断|超过大小上限|truncated|length|size|格式|结构|json|schema|验证|校验|超时|timeout|502|503|unknown/i.test(msg);
 }
 function composeCriticInstruction({preset,customPersona='',chapterTitle='当前章节',fastMode=false}){
  const focus=String(customPersona||preset?.personas?.critic||'').trim()||'逻辑、动机、节奏与设定一致性';
  if(fastMode){
   return `你现在担任【毒舌主编 · 轻量快审】（流派：${preset?.name||'标准长篇编辑部'}）。审稿侧重：${focus}\n请对《${chapterTitle}》做简明快审：直接给出 3–5 条最关键的逻辑、动机、节奏或设定问题（写清具体问题与改法）填入 findings 数组，把简短原文定位词填入 evidence 数组，待作者确认项填入 uncertainties 数组；直奔重点返回 JSON。`.slice(0,900);
  }
  return `你现在担任【毒舌主编】（流派：${preset?.name||'标准长篇编辑部'}）。审稿侧重：${focus}\n请对《${chapterTitle}》全文做严格审稿，找出逻辑、动机、节奏与设定问题。`.slice(0,900);
 }
 function formatCriticOutput(rawResult,opts={}){
  const st=rawResult&&typeof rawResult==='object'?rawResult.structured:null;
  const sevMap={contradiction:'矛盾',possible:'疑点',suggestion:'建议'};
  const catMap={causality:'因果',continuity:'连贯',foreshadowing:'伏笔',motivation:'动机',pacing:'节奏',pov:'视角',state:'状态',style:'文风',time:'时间'};
  if(st&&Array.isArray(st.findings)){
   const isFlatCheck=opts.mode==='check'||Array.isArray(st.evidence)||(st.findings.length>0&&typeof st.findings[0]==='string');
   const lines=[];
   if(isFlatCheck){
    const flatItems=st.findings.map(x=>typeof x==='string'?x.trim():String(x?.message||'').trim()).filter(Boolean);
    const prefix=opts.fallbackUsed?'【审稿结论 · 已自动切换轻量快审（适配思考模型）】':'【审稿结论 · 轻量快审】';
    if(!flatItems.length){
     lines.push(`${prefix}本轮未检出明显逻辑漏洞或人物 OOC，可直接沉淀章后记忆并归档推进下一章。`);
    }else{
     lines.push(`${prefix}共发现 ${flatItems.length} 条可优化项：`);
     flatItems.slice(0,10).forEach((msg,i)=>lines.push(`${i+1}. ${msg}`));
    }
    const evList=(Array.isArray(st.evidence)?st.evidence:[]).map(x=>String(x||'').trim()).filter(Boolean);
    if(evList.length)lines.push(`【原文线索】${evList.slice(0,4).join('；')}`);
    const uncList=(Array.isArray(st.uncertainties)?st.uncertainties:[]).map(x=>String(x||'').trim()).filter(Boolean);
    if(uncList.length)lines.push(`【待作者确认】${uncList.slice(0,3).join('；')}`);
    return {memo:lines.join('\n'),issuesCount:flatItems.length,mode:'check',hasNativeReview:false,fallbackUsed:Boolean(opts.fallbackUsed)};
   }
   if(!st.findings.length){
    lines.push('【审稿结论】本轮未检出明显逻辑漏洞或人物 OOC，可直接沉淀章后记忆并归档推进下一章。');
   }else{
    lines.push(`【审稿结论】共发现 ${st.findings.length} 条可优化项：`);
    st.findings.slice(0,10).forEach((f,i)=>{
     const tag=`[${sevMap[f.severity]||f.severity||'建议'}·${catMap[f.category]||f.category||'文本'}]`;
     lines.push(`${i+1}. ${tag} ${String(f.message||'').trim()}${f.suggestion?` → 建议：${String(f.suggestion).trim()}`:''}`);
    });
   }
   if(Array.isArray(st.uncertainties)&&st.uncertainties.length){
    lines.push(`【待作者确认】${st.uncertainties.slice(0,3).join('；')}`);
   }
   return {memo:lines.join('\n'),issuesCount:st.findings.length,mode:'semantic_review',hasNativeReview:true,fallbackUsed:false};
  }
  const text=String(typeof rawResult==='string'?rawResult:rawResult?.text||'').trim();
  return {memo:text||'【审稿结论】已完成离线审稿检查，建议通读节奏与人物动机后进入下一章。',issuesCount:0,mode:opts.mode||'offline',hasNativeReview:false,fallbackUsed:Boolean(opts.fallbackUsed)};
 }
 function composeRevisionPrompt(criticMemo,chapterTitle='当前章节'){
  return `请作为资深精修编辑，结合下面毒舌主编对《${chapterTitle}》的审稿意见，给我具体的最小改动精修方案（先说明每处改法，不要未经确认直接替换全文）：\n\n${String(criticMemo||'').slice(0,1400)}`;
 }
 function computePipelineSteps({sess=null,bodyChars=0,hasReadyDraft=false,chapter:ch=null}){
  const roles=sess?.roles||{};
  const stepState=r=>{
   if(!r)return 'pending';
   if(r.state==='running')return 'active';
   if(r.state==='done')return 'done';
   if(r.state==='error')return 'error';
   return 'pending';
  };
  const loreState=stepState(roles.lore);
  const plannerState=stepState(roles.planner);
  let writerState=stepState(roles.writer);
  if(writerState==='pending'&&bodyChars>=60&&!hasReadyDraft)writerState='done';
  if(writerState==='done'&&hasReadyDraft)writerState='active';
  const criticState=stepState(roles.critic);
  const finishState=ch?.status==='完成'?'done':bodyChars>=60&&!hasReadyDraft?'active':'pending';
  return [
   {id:'lore',num:1,label:'设定核红线',state:loreState},
   {id:'planner',num:2,label:'总编出施工图',state:plannerState},
   {id:'writer',num:3,label:hasReadyDraft?'待采纳成稿':'执笔成文',state:writerState},
   {id:'critic',num:4,label:'毒舌审稿',state:criticState},
   {id:'finish',num:5,label:ch?.status==='完成'?'本章已标完成':'归档下一章',state:finishState}
  ];
 }
 return {ROLES,TEAM_PRESETS,loadConfig,saveConfig,defaultConfig,
  configView,configMatches,updateConfig,savePersona,reloadConfig,hasPendingConfig,forgetConfig,
  getPreset,effectivePersona,resolveRoleModel,formatPlannerOutput,buildLoreChecklist,composeWriterInstruction,canFallbackCriticJob,shouldFallbackCriticError,composeCriticInstruction,formatCriticOutput,composeRevisionPrompt,computePipelineSteps};
})();

globalThis.MoyuStudioMultiAgent=MoyuStudioMultiAgent;

const authorMultiAgentSessions=new Map();
// 工作间重新挂载时仍核对最初审校的稿件。依据只与本机内存中的这份报告共存。
const authorDeskReviewInputs=new WeakMap();

const authorMultiAgentRelayStats={chaptersDone:0,wordsWritten:0,lastBanner:''};

// 只恢复这个窗口、这本书、这个分支和这一章的手填内容。
// 任务、评分、采纳权限和生成结果不从便签重建。
const authorDeskNoteFields=['extraNote','planner','lore','writer','critic'];
registerWorkspaceExitCheck('desk-note',()=>deskNoteCompositions.has(document.activeElement)||MoyuStudioMultiAgent.hasPendingConfig());
windowDrafts.onForget(pid=>{
 MoyuStudioMultiAgent.forgetConfig(pid);
 for(const [key,sess] of authorMultiAgentSessions)if(sess.project===pid)authorMultiAgentSessions.delete(key);
});

function authorMultiAgentSessionFor(chapterId){
 const project=requestedProject||state.project?.id||'';
 const branch=state.branch_id||state.project?.branch_id||'main';
 const key=KEY+':'+project+':desk-notes:'+JSON.stringify([branch,chapterId]);
 if(!authorMultiAgentSessions.has(key)){
  const handwritten={};
  let noteLoadFailed=false;
  if(project&&chapterId&&chapter(chapterId)){
   try{
    const raw=windowDrafts.readChecked(key);
    if(raw!==null){
     const saved=JSON.parse(raw);
     if(!saved||typeof saved!=='object'||Array.isArray(saved)||Object.keys(saved).some(field=>
      !authorDeskNoteFields.includes(field)||typeof saved[field]!=='string'))throw new Error('便签格式异常');
     Object.assign(handwritten,saved);
    }
   }catch{noteLoadFailed=true}
  }
  const role=id=>({state:'idle',memo:handwritten[id]||'',error:''});
  authorMultiAgentSessions.set(key,{
   project,noteKey:key,handwritten,noteLoadFailed,
   extraNote:handwritten.extraNote||'',
   plannerFields:null,
   roles:{
    planner:role('planner'),
    lore:role('lore'),
    writer:{...role('writer'),chars:0},
    critic:{...role('critic'),issuesCount:0}
   }
  });
 }
 return authorMultiAgentSessions.get(key);
}

function authorBindDeskText(input,current,commit){
 let range=null;
 input.addEventListener('compositionstart',()=>{
  range={visible:input.value,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection};
  setDeskNoteComposition(input,range);
 });
 input.addEventListener('input',event=>{
  if(range||event.isComposing){
   if(range&&event.inputType?.startsWith('deleteContent'))range.deleted=true;
   return;
  }
  commit();
 });
 input.addEventListener('compositionend',event=>{
  const edit=range;
  if(!edit)return;
  const finish=()=>{
   if(range!==edit)return;
   range=null;
   setDeskNoteComposition(input,null);
   if(!input.isConnected||!current())return;
   const {visible,start,end,direction}=edit;
   if(event.data===''&&!edit.deleted&&start<end&&input.value===visible.slice(0,start)+visible.slice(end)){
    input.value=visible;
    input.setSelectionRange(start,end,direction);
   }
   if(input.value!==visible)commit();
   if(edit.refreshAfterComposition)render({keepLibraryFilter:true});
  };
  if(compositionCancelPending(input,edit.visible,edit,event))setTimeout(finish,0);
  else finish();
 });
}

function authorBindDeskNotes(host,sess,ch,kept,refresh){
 const current=()=>host.isConnected&&ch&&chapter(ch.id)&&authorMultiAgentSessionFor(ch.id)===sess;
 function status(ok=true){
  const hint=host.querySelector('[data-ma-note-status]');
  const retry=host.querySelector('[data-ma-note-retry]');
  const pending=!ok||windowDrafts.hasPending(sess.noteKey);
  retry.hidden=!pending&&!sess.noteLoadFailed;
  retry.textContent=sess.noteLoadFailed?'重新读取':'重试暂存';
  const message=sess.noteLoadFailed?'原便签暂时读不到，已保护旧记录。请重新读取后再编辑。':
   pending?'手写内容还没存到本机，请先保留此窗口或复制留存。':
   '手写便签和总指示按章节暂存在本机，重开时可恢复。自动生成的内容和评分不随便签保存。';
  if(hint.textContent!==message)hint.textContent=message;
 }
 function store(){
  const ok=windowDrafts.writeBuffered(sess.noteKey,JSON.stringify(sess.handwritten));
  status(ok);saveIndicator();
  return ok;
 }
 host.querySelector('[data-ma-note-status]').addEventListener('moyu:check-draft',()=>status());
 host.querySelector('[data-ma-note-retry]').addEventListener('click',()=>{
  if(!current())return;
  if(sess.noteLoadFailed){
   authorMultiAgentSessions.delete(sess.noteKey);refresh();
  }else if(store())toast('手写内容已暂存到本机');
 });
 status();
 for(const input of host.querySelectorAll('[data-ma-memo],[data-ma-extra]')){
  if(input===kept)continue;
  const field=input.dataset.maMemo||'extraNote';
  if(!ch||!sess.project||!authorDeskNoteFields.includes(field)){input.disabled=true;continue}
  if(sess.noteLoadFailed){input.readOnly=true;input.placeholder='请先重新读取手写便签';continue}
  function commit(){
   if(!input.isConnected||!current()||input.readOnly)return;
   const value=input.value;
   if(field==='extraNote')sess.extraNote=value;
   else sess.roles[field].memo=value;
   if(sess.handwritten[field]===value&&!windowDrafts.hasPending(sess.noteKey))return;
   sess.handwritten[field]=value;
   store();
  }
  authorBindDeskText(input,current,commit);
 }
}

async function authorMultiAgentEnqueueAndWait(task,chapterObj,instruction,{responseFormat='json',budgeted=false,alive=()=>true,onStream=null,onProgress=null,resumeJobId=null,beforeSubmit=null,onQueued=null,pollTimeout=0}={}){
 const opPid=requestedProject,opBid=state.branch_id||'main';
 const workspace=currentWorkspace();
 const current=()=>alive()&&isCurrentWorkspace(workspace);
 if(!backendOnline)throw new Error('本机服务未连接，请恢复连接后再调度智能体');
 if(!await syncBackend())throw new Error('当前稿件尚未保存，请先处理保存提示');
 if(!current())return null;
 const fresh=chapter(chapterObj.id);
 if(!fresh)throw new Error('当前章节已不存在');
 const bodyText=String(fresh.body||'');
 const chars=Array.from(bodyText);
 const isContinue=task==='continue';
 const wantStream=Boolean(isContinue&&!budgeted&&responseFormat==='text'&&typeof onStream==='function');
 const source={
  project_id:requestedProject,branch_id:state.branch_id||'main',chapter_id:fresh.id,
  source_revision_id:fresh.revision_id,source_body_hash:await sha256(bodyText),
  range:isContinue?{start:chars.length,end:chars.length,quote:''}:{start:0,end:chars.length,quote:bodyText},
  mode:isContinue?'append':'structure'
 };
 const payload={
  task,chapter_id:fresh.id,instruction:String(instruction||'').slice(0,2000),source,
  material_controls:materialControls(),retrieval_profile:retrievalProfile(),reference_selections:[],
  stream:wantStream,response_format:responseFormat
 };
 if(isContinue&&budgeted&&authorAIModelConfigured())payload.budgeted_continuation={...BUDGETED_CONTINUATION_DEFAULTS};
 if(!current())return null;
 let job={id:resumeJobId};
 if(!resumeJobId){
  beforeSubmit?.();
  const queued=await durableOperation('/api/ai/queue','POST',payload,current,data=>{
   const id=(data.job||data).id;
   if(id)onQueued?.(id);
  });
  job=queued.job||queued;
 }
 const jobId=job?.id;
 if(!jobId)throw new Error('智能体任务未返回任务编号');
 if(!current())return null;
 const startedAt=Date.now();
 const streamCtrl=new AbortController();
 authorTrackPrivateStream(streamCtrl);
 reservePrivateStream(jobId,streamCtrl);
 if(wantStream&&job.ai_run_id){
  (async()=>{
   try{
    const resp=await fetch(`/api/ai/runs/${encodeURIComponent(job.ai_run_id)}/stream`,{
     headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},signal:streamCtrl.signal
    });
    if(!resp.ok||!resp.body)return;
    const reader=resp.body.getReader();const dec=new TextDecoder();let acc='',buf='',lastEmitAt=0,dirty=false,doneEv=false;
    const sameOp=()=>alive()&&requestedProject===opPid&&(state?.branch_id||'main')===opBid;
    try{
     while(sameOp()&&!doneEv){
      const {done,value}=await reader.read();if(done)break;
      if(!sameOp())break;
      buf+=dec.decode(value,{stream:true});
      const parts=buf.split(/\r?\n\r?\n/);buf=parts.pop()||'';
      for(const part of parts){
       const parsed=authorParsePrivateSSEBlock(part);
       if(parsed.done){doneEv=true;break}
       if(parsed.text){acc+=parsed.text;dirty=true}
      }
      const now=Date.now();
      if(dirty&&sameOp()&&now-lastEmitAt>=150){dirty=false;lastEmitAt=now;onStream(acc)}
     }
     if(!doneEv&&sameOp()){
      buf+=dec.decode();
      if(buf.trim()){
       for(const part of buf.split(/\r?\n\r?\n/)){
        const parsed=authorParsePrivateSSEBlock(part);
        if(parsed.done){doneEv=true;break}
        if(parsed.text){acc+=parsed.text;dirty=true}
       }
      }
     }
     if(dirty&&sameOp())onStream(acc);
    }finally{
     reader.cancel().catch(()=>{});
    }
   }catch{}
  })();
 }
 try{
  for(let attempt=0;attempt<280;attempt+=1){
   if(!alive()||streamCtrl.signal.aborted||requestedProject!==opPid||(state?.branch_id||'main')!==opBid)return null;
   const currentJob=await authorJSON(`/api/ai/jobs/${encodeURIComponent(jobId)}`,{headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},signal:pollTimeout?AbortSignal.timeout(pollTimeout):undefined});
   if(!current())return null;
   if(currentJob&&currentJob.id){
    if(resumeJobId&&(currentJob.id!==jobId||currentJob.task!==task||currentJob.chapter_id!==fresh.id||
       currentJob.source?.source_revision_id!==source.source_revision_id||currentJob.source?.source_body_hash!==source.source_body_hash))
     throw new Error('连写任务与原稿版本不一致，请到「生成任务」核对，确认后重置队列');
    if(typeof onProgress==='function'){
     const sec=Math.max(1,Math.round((Date.now()-startedAt)/1000));
     onProgress({job:currentJob,elapsedSec:sec});
    }
    if(currentJob.status==='success')return {job:currentJob,source:currentJob.source||source};
    if(['failed','canceled','unknown','interrupted'].includes(currentJob.status)){
     if(['failed','canceled'].includes(currentJob.status))onQueued?.('');
     throw new Error(currentJob.error||`智能体任务未完成（${currentJob.status}）`);
    }
   }
   await new Promise(resolve=>{setTimeout(resolve,650)});
  }
  throw new Error('智能体执行等待超时，可前往「生成任务」查看最新状态');
 }finally{
  releasePrivateStream(jobId,streamCtrl);
  try{streamCtrl.abort()}catch{}
  authorReleasePrivateStream(streamCtrl);
 }
}

// 重新读取任务或收到另一角色的结果时，更新其他区域，保留输入框本身及其祖先。
const authorMountedDesks=new WeakMap();
function authorPaintDesk(host,markup,sameSession){
 const active=document.activeElement;
 if(sameSession&&host.contains(active)&&active.matches('[data-ma-memo],[data-ma-extra],[data-ma-persona]')&&!active.readOnly){
  const template=document.createElement('template');
  template.innerHTML=markup;
  const next=template.content.querySelector(active.dataset.maPersona?'[data-ma-persona="'+active.dataset.maPersona+'"]':
   active.hasAttribute('data-ma-extra')?'[data-ma-extra]':
   '[data-ma-memo="'+active.dataset.maMemo+'"]');
  const pairs=[];
  let old=active,fresh=next;
  while(old&&fresh&&old!==host&&old.tagName===fresh.tagName){
   pairs.push([old,fresh]);
   old=old.parentNode;fresh=fresh.parentNode;
  }
  if(old===host&&fresh===template.content&&!next.readOnly){
   for(const [keep,source]of pairs){
    if(source.hasAttribute('data-state'))keep.dataset.state=source.dataset.state;
    replaceSiblings(keep,source);
   }
   return active;
  }
 }
 host.innerHTML=markup;
 return null;
}

function authorMountMultiAgentDesk(host,{initialChapterId=null,onCloseModal=null}={}){
 if(!host)return;
 if(authorMountedDesks.has(host)){authorMountedDesks.get(host)();return}
 const scope=currentWorkspace();
 let displayedSession=null,displayedConfig=null;
 let selectedChapterId=initialChapterId||activeChapter||state.chapters[0]?.id||'';
 let settingsCache=authorSettings||null;
 let refreshAudit=null;
 let relayBusy=false;
 let disposed=false;
 const alive=()=>!disposed&&host.isConnected&&isCurrentWorkspace(scope);

 async function loadSettingsOnce(){
  if(!backendOnline)return;
  try{
   const data=await authorJSON('/api/ai/settings');
   if(!alive())return;
   settingsCache=data.settings||data;
   // 模型分工返回时只更新标签，避免在选中文字和输入之间换掉原控件。
   const {criticFast}=MoyuStudioMultiAgent.loadConfig();
   for(const tag of host.querySelectorAll('.studio-ma-card .studio-ma-model-tag')){
    const role=tag.closest('[data-role]').dataset.role;
    tag.textContent=MoyuStudioMultiAgent.resolveRoleModel(role,settingsCache,{criticFast}).label;
   }
  }catch{}
 }

 function currentChapterObj(){
  return state.chapters.find(c=>c.id===selectedChapterId)||state.chapters[0]||null;
 }

 // 同一窗口中的任务按作品、分支、章节共享。重新进工作间只能查看原任务，
 // 不能因为旧面板卸载而再投一次，也不能替原接力启动下一棒。
 let shownBasis=null;
 function stillHere(ch,sess){
  return alive()&&currentChapterObj()?.id===ch.id&&authorMultiAgentSessionFor(ch.id)===sess;
 }
 function beginDeskRun(ch,sess,cfg){
  if(!stillHere(ch,sess)||sess.deskRun)return false;
  const {title,body,revision_id,chapter_goal}=ch;
  sess.deskRun={views:new Set([renderDesk]),basis:{title,body,revision_id,chapter_goal,cfg}};
  relayBusy=true;
  return true;
 }
 // 只比较本章和本次角色配置。别章修改不阻断正常接力。
 function submissionCurrent(ch,sess){
  if(!stillHere(ch,sess))return false;
  const run=sess.deskRun,from=run.basis,now=currentChapterObj();
  if(run.changed)return false;
  try{
   if(now.title===from.title&&now.body===from.body&&now.revision_id===from.revision_id&&now.chapter_goal===from.chapter_goal&&
      MoyuStudioMultiAgent.configMatches(from.cfg,MoyuStudioMultiAgent.loadConfig()))return true;
  }catch{}
  run.changed=true;
  toast('本章或角色设置已改变，请核对后重新启动。');
  return false;
 }
 function refreshDesks(run){
  const views=Array.from(run.views);
  run.views.clear();
  for(const refresh of views)refresh();
 }
 function finishDeskRun(sess){
  const run=sess.deskRun;
  if(run.jobId)run.detached=true;
  else{
   // 离页时未拿到结果，不能把手写便签误显示为正在生成或已交稿。
   for(const role of Object.values(sess.roles)){
    if(role.state==='running'){
     role.state='idle';
     role.error=run.changed?'本章或角色设置已改变，未采用本次结果，请先核对生成任务。':'未在当前工作间取得结果。如已提交任务，请先核对生成任务。';
    }
   }
   delete sess.deskRun;
  }
  refreshDesks(run);
 }
 function deskJobMatches(job,run,ch){
  return job?.id===run.jobId&&job.task===run.task&&job.chapter_id===ch.id&&
   (!job.project_id||job.project_id===scope.owner)&&(!job.branch_id||job.branch_id===scope.branch)&&
   (!job.source||(job.source.project_id===scope.owner&&job.source.branch_id===scope.branch&&job.source.chapter_id===ch.id));
 }
 async function requestDeskJob(role,task,ch,sess,prompt,options){
  const run=sess.deskRun;
  run.role=role;run.task=task;run.canFallback=false;
  const result=await authorMultiAgentEnqueueAndWait(task,ch,prompt,{
   ...options,pollTimeout:20000,alive:()=>run.jobId?stillHere(ch,sess):submissionCurrent(ch,sess),
   onQueued:id=>{run.jobId=id},
   onProgress:info=>{
    if(!deskJobMatches(info.job,run,ch))throw new Error('本章与任务不匹配，请到生成任务核对。');
    if(['success','failed','canceled','unknown','interrupted'].includes(info.job.status))run.jobId='';
    run.canFallback=MoyuStudioMultiAgent.canFallbackCriticJob(info.job);
    options.onProgress?.(info);
   }
  });
  if(result&&!submissionCurrent(ch,sess))return null;
  return result;
 }
 // 只读已提交的任务。原面板不在时不采纳结果、不写正文、不自动重试。
 async function checkDeskRun(ch,sess,run){
  if(!run.detached||run.checking||run.warning||!stillHere(ch,sess)||!authorBackgroundReadsAllowed())return;
  run.checking=true;
  let retry=false;
  try{
   const job=await authorJSON('/api/ai/jobs/'+encodeURIComponent(run.jobId),{
    headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch},signal:AbortSignal.timeout(12000)
   });
   if(!stillHere(ch,sess)||sess.deskRun!==run)return;
   if(!deskJobMatches(job,run,ch))
    throw new Error('本章与任务不匹配');
   if(['queued','running'].includes(job.status)){
    retry=true;
    return;
   }
   const result={success:'已完成，请到生成任务核对结果。',failed:'任务失败，可核对后重试。',canceled:'任务已停止。',
    interrupted:'任务中断，请先核对是否已生成。',unknown:'任务结果未知，请先核对费用与结果。'};
   if(!Object.hasOwn(result,job.status))throw new Error('未识别的任务状态');
   const role=sess.roles[run.role];
   role.state=job.status==='success'?'recorded':'error';
   role.error=job.status==='failed'&&(job.execution_status==='unknown'||job.result?.completion_state==='unknown'||job.result?.billing_state==='unknown')?
    result.unknown:result[job.status];
   delete sess.deskRun;
  }catch{
   if(stillHere(ch,sess)&&sess.deskRun===run)run.warning=true;
  }finally{
   if(retry)setTimeout(()=>{
    run.checking=false;
    if(stillHere(ch,sess)&&sess.deskRun===run)void checkDeskRun(ch,sess,run);
    else refreshDesks(run);
   },1200);
   else{run.checking=false;refreshDesks(run)}
  }
 }


 function rememberReview(audit,ch,writer){
  if(!authorDeskReviewInputs.has(audit)){
   authorDeskReviewInputs.set(audit,{runId:writer?.aiRunId,text:writer?.memo,
    title:ch.title,body:ch.body,revision:ch.revision_id});
  }
 }
 function reviewMatches(ch,sess,audit){
  const writer=sess.roles.writer,basis=authorDeskReviewInputs.get(audit);
  const current=currentChapterObj(),draft=writer?.aiRunId&&candidateStore.get(writer.aiRunId);
  return alive()&&basis&&current?.id===ch.id&&authorMultiAgentSessionFor(ch.id)===sess&&
   sess.editorialAudit===audit&&writer?.state==='done'&&writer.aiRunId===basis.runId&&
   current.title===basis.title&&current.body===basis.body&&current.revision_id===basis.revision&&
   candidateScopeCurrent(draft)&&draft.source.chapter_id===ch.id&&draft.source.source_revision_id===basis.revision&&
   !candidateReadOnly(draft)&&draft.text===basis.text&&writer.memo===basis.text;
 }

 async function runLore(ch,sess){
  sess.roles.lore={state:'running',memo:'',error:''};renderDesk();
  try{
   let contextPack=null,consistencyReport=null;
   if(backendOnline){
    const [ctxRes,conRes]=await Promise.all([
     authorJSON(`/api/context?chapter_id=${encodeURIComponent(ch.id)}&task=continue`,{signal:AbortSignal.timeout(15000)}).catch(()=>null),
     authorJSON('/api/consistency',{signal:AbortSignal.timeout(15000)}).catch(()=>null)
    ]);
    contextPack=ctxRes;consistencyReport=conRes;
   }
   if(!submissionCurrent(ch,sess))return false;
   const memo=MoyuStudioMultiAgent.buildLoreChecklist({
    chapter:ch,contextPack,consistencyReport,records:state.records,plot:state.plot,memory:state.memory
   });
   sess.roles.lore={state:'done',memo,error:''};renderDesk();
   return true;
  }catch(error){
   sess.roles.lore={state:'error',memo:sess.roles.lore.memo||'',error:error.message};renderDesk();
   return false;
  }
 }

 async function runPlanner(ch,sess,cfg){
  sess.roles.planner={state:'running',memo:sess.roles.planner.memo||'',error:''};renderDesk();
  try{
   const preset=MoyuStudioMultiAgent.getPreset(cfg.presetId);
   const persona=MoyuStudioMultiAgent.effectivePersona('planner',cfg);
   const loreHint=sess.roles.lore.memo?`\n参考设定管家核查：\n${sess.roles.lore.memo.slice(0,650)}`:'';
   const extra=sess.extraNote?`\n作者额外要求：${sess.extraNote.slice(0,260)}`:'';
   const instruction=`你现在担任【策划总编】（流派：${preset.name}）。职责要求：${persona}\n请为《${ch.title}》设计清晰的场景施工图（严格返回 pov、location、goal、obstacle、exit 等 JSON 字段）。${ch.chapter_goal?`\n原定本章目标：${ch.chapter_goal}`:''}${loreHint}${extra}`;
   const res=await requestDeskJob('planner','scene',ch,sess,instruction,{responseFormat:'json'});
   if(!res||!stillHere(ch,sess))return false;
   if(aiDraft?.job_id===res.job.id||aiDraft?.task==='scene')setCurrentCandidate(null);
   const formatted=MoyuStudioMultiAgent.formatPlannerOutput(res.job.result,ch);
   sess.plannerFields=formatted.fields;
   sess.roles.planner={state:'done',memo:formatted.memo,error:''};renderDesk();
   return true;
  }catch(error){
   sess.roles.planner={state:'error',memo:sess.roles.planner.memo||'',error:error.message};renderDesk();
   return false;
  }
 }

 async function runWriter(ch,sess,cfg){
  sess.roles.writer={state:'running',memo:sess.roles.writer.memo||'',error:'',chars:0};renderDesk();
  try{
   const preset=MoyuStudioMultiAgent.getPreset(cfg.presetId);
   const instruction=MoyuStudioMultiAgent.composeWriterInstruction({
    preset,
    customPersona:MoyuStudioMultiAgent.effectivePersona('writer',cfg),
    loreReminder:cfg.personas.lore?.trim(),
    plannerMemo:sess.roles.planner.memo,
    loreMemo:sess.roles.lore.memo,
    chapter:ch,
    extraNote:sess.extraNote
   });
   const res=await requestDeskJob('writer','continue',ch,sess,instruction,{
    responseFormat:'text',budgeted:Boolean(cfg.longChapter),
    onStream:text=>{
     sess.roles.writer.memo=text;
     sess.roles.writer.liveProgress=`实时流式写作中 · 已吐字 ${MoyuStudioTypesetter.countNetChars(text).toLocaleString()} 字`;
     const ta=host.querySelector('[data-ma-memo="writer"]');if(ta&&currentChapterObj()?.id===ch.id)ta.value=text;
     const lp=host.querySelector('[data-ma-writer-live]');if(lp)lp.textContent=sess.roles.writer.liveProgress;
    },
    onProgress:({job:j,elapsedSec})=>{
     const p=j.progress;
     const label=p&&Number(p.rounds_completed||p.round||0)>0
      ?`长章续写第 ${p.rounds_completed||p.round} 轮 · 已生成 ${Number(p.characters||0).toLocaleString()}/${Number(p.target_characters||3000).toLocaleString()} 字 · ${elapsedSec}s`
      :`执笔作家创作中… 已耗时 ${elapsedSec}s`;
     sess.roles.writer.liveProgress=label;
     const lp=host.querySelector('[data-ma-writer-live]');if(lp)lp.textContent=label;
    }
   });
   if(!res||!stillHere(ch,sess))return false;
   const text=String(res.job.result?.structured?.content||res.job.result?.text||'').trim();
   if(!text)throw new Error('执笔作家未返回有效正文内容');
   if(res.job.id&&res.source)rememberJobSource(res.job.id,res.source);
   const received=typeof receiveCandidateJob==='function'?receiveCandidateJob(res.job):null;
   const draft=received||{
    ...(res.job.result||{}),
    task:'continue',text,originalText:text,model:res.job.model||aiStatus.model,
    ai_run_id:res.job.ai_run_id,job_id:res.job.id,source:res.job.source||res.source,
    complete:true,decision:'pending',last_seq:1,
    budgeted_continuation:res.job.budgeted_continuation||null,progress:res.job.progress||null
   };
   storeWritingCandidate(draft);
   if(!setCurrentCandidate(draft))return;
   if(typeof rememberCandidateView==='function')rememberCandidateView(draft);
   if(activeChapter===ch.id&&view==='editor')displayCandidate(draft);
   const chars=Array.from(text.replace(/\s/g,'')).length;
   const prevScore=typeof sess.editorialAudit?.total_score==='number'?sess.editorialAudit.total_score:null;
   const localAudit=typeof MoyuStudioEditorialAudit!=='undefined'
    ?MoyuStudioEditorialAudit.evaluateLocal(text,{task:'continue',chapter:ch,previousScore:prevScore})
    :null;
   if(localAudit){
    sess.editorialAudit=localAudit;
    rememberReview(localAudit,ch,{aiRunId:draft.ai_run_id,memo:text});
    draft._editorialAudit=localAudit;
    if(typeof MoyuStudioEditorialAudit!=='undefined'){
     MoyuStudioEditorialAudit.enrichFromServer(draft,{chapter:ch,previousScore:prevScore},serverAudit=>{
      if(!serverAudit||!reviewMatches(ch,sess,localAudit))return;
      if(host.querySelector('[data-ma-audit-host]')?.contains(document.activeElement))return;
      authorDeskReviewInputs.set(serverAudit,authorDeskReviewInputs.get(localAudit));
      sess.editorialAudit=serverAudit;
      draft._editorialAudit=serverAudit;
      refreshAudit?.();
     });
    }
    const briefLines=[
     `【小编初审】${localAudit.junior_editor.summary}`,
     `【主编终审】${localAudit.total_score} 分（${localAudit.grade}级 · ${localAudit.grade_label}）— ${localAudit.chief_editor.comment}`,
     ...(localAudit.combined_checklist||[]).slice(0,4).map((it,idx)=>`${idx+1}. ${it.badge}${it.title}：${it.directive}`)
    ];
    if(!sess.roles.critic?.memo||sess.roles.critic?.autoDualAudit){
     sess.roles.critic={
      state:'done',memo:briefLines.join('\n'),error:'',
      issuesCount:(localAudit.combined_checklist||[]).filter(i=>i.default_checked).length,
      hasNativeReview:false,mode:'dual_audit',fallbackNote:'',autoDualAudit:true
     };
    }
   }
   sess.roles.writer={state:'done',memo:text,error:'',chars,aiRunId:draft.ai_run_id};renderDesk();
   toast(localAudit
    ?`执笔作家已交稿（${chars.toLocaleString()} 字）· 小编+主编双审 ${localAudit.total_score} 分（${localAudit.grade}级）`
    :`执笔作家已交稿（${chars.toLocaleString()} 字），可点下方「审阅并采纳本章正文」`);
   return true;
  }catch(error){
   sess.roles.writer={state:'error',memo:sess.roles.writer.memo||'',error:error.message,chars:0};renderDesk();
   return false;
  }
 }

 async function runCritic(ch,sess,cfg){
  const fresh=chapter(ch.id)||ch;
  const bodyChars=Array.from(String(fresh.body||'').replace(/\s/g,'')).length;
  if(bodyChars<60){
   sess.roles.critic={state:'error',memo:sess.roles.critic.memo||'',error:'请先采纳或写出至少 60 字正文，再请毒舌主编审稿。',issuesCount:0,hasNativeReview:false,fallbackNote:''};
   renderDesk();return false;
  }
  const preset=MoyuStudioMultiAgent.getPreset(cfg.presetId);
  const persona=MoyuStudioMultiAgent.effectivePersona('critic',cfg);
  const runFastCheck=async(fallbackUsed)=>{
   const fastInst=MoyuStudioMultiAgent.composeCriticInstruction({preset,customPersona:persona,chapterTitle:fresh.title,fastMode:true});
   const res=await requestDeskJob('critic','check',fresh,sess,fastInst,{responseFormat:'json'});
   if(!res||!stillHere(ch,sess))return false;
   if(aiDraft?.job_id===res.job.id||aiDraft?.task==='check')setCurrentCandidate(null);
   const formatted=MoyuStudioMultiAgent.formatCriticOutput(res.job.result,{mode:'check',fallbackUsed});
   sess.roles.critic={
    state:'done',
    memo:formatted.memo,
    error:'',
    issuesCount:formatted.issuesCount,
    hasNativeReview:false,
    mode:'check',
    fallbackNote:fallbackUsed?'严格审稿因思考模型截断/超限已自动切入轻量快审；建议勾选上方「⚡ 思考模型快审」下次直达。':''
   };
   renderDesk();
   toast(fallbackUsed?'已自动切换为轻量快审并完成审稿':'毒舌主编已完成轻量快审');
   return true;
  };
  sess.roles.critic={state:'running',memo:sess.roles.critic.memo||'',error:'',issuesCount:0,hasNativeReview:false,fallbackNote:''};renderDesk();
  if(cfg.criticFast){
   try{return await runFastCheck(false)}
   catch(error){
    sess.roles.critic={state:'error',memo:sess.roles.critic.memo||'',error:error.message,issuesCount:0,hasNativeReview:false,fallbackNote:''};renderDesk();
    return false;
   }
  }
  try{
   const strictInst=MoyuStudioMultiAgent.composeCriticInstruction({preset,customPersona:persona,chapterTitle:fresh.title,fastMode:false});
   const res=await requestDeskJob('critic','semantic_review',fresh,sess,strictInst,{responseFormat:'json'});
   if(!res||!stillHere(ch,sess))return false;
   const {job,source}=res,result=job.result||{};
   if(job.task!=='semantic_review'||!candidateScopeCurrent(res)||source.chapter_id!==fresh.id||
      (job.chapter_id&&job.chapter_id!==fresh.id)||!candidateIdentityMatches(res,result))
    throw new Error('审稿任务来源不符，请重新核对本章');
   if(aiDraft?.job_id===job.id||aiDraft?.task==='semantic_review')setCurrentCandidate(null);
   const formatted=MoyuStudioMultiAgent.formatCriticOutput(result,{mode:'semantic_review',fallbackUsed:false});
   // 只留本次任务的依据和原结果，不从手写便签推断报告，也不为每一章再缓存整篇原稿。
   const {project_id,branch_id,chapter_id,source_revision_id,source_body_hash}=source;
   const taskResult={task:job.task,ai_run_id:job.ai_run_id,source:{project_id,branch_id,chapter_id,source_revision_id,source_body_hash},
    story_review:{id:result.story_review?.id||result.story_review?.review_id},text:result.text||JSON.stringify(result.structured,null,2),
    restored_read_only:!!(job.restored_read_only||result.restored_read_only||job.materials_read_only||result.materials_read_only||
     !source_revision_id||!source_body_hash)};
   sess.roles.critic={state:'done',memo:formatted.memo,error:'',issuesCount:formatted.issuesCount,
    hasNativeReview:formatted.hasNativeReview,taskResult,mode:formatted.mode,fallbackNote:''};renderDesk();
   toast('毒舌主编已完成审稿');
   return true;
  }catch(error){
   if(stillHere(ch,sess)&&sess.deskRun.canFallback&&MoyuStudioMultiAgent.shouldFallbackCriticError(error.message)){
    sess.roles.critic={state:'running',memo:'严格审稿触发思考模型截断/超限，正在自动切换为「⚡ 轻量快审」重试…',error:'',issuesCount:0,hasNativeReview:false,fallbackNote:''};
    renderDesk();
    toast('严格审稿遇思考模型截断/超限，自动切入轻量快审…');
    try{return await runFastCheck(true)}
    catch(fallbackError){
     sess.roles.critic={state:'error',memo:'',error:`严格审稿失败（${error.message}），自动降级轻量快审仍未成功：${fallbackError.message}`,issuesCount:0,hasNativeReview:false,fallbackNote:''};
     renderDesk();return false;
    }
   }
   sess.roles.critic={state:'error',memo:sess.roles.critic.memo||'',error:error.message,issuesCount:0,hasNativeReview:false,fallbackNote:''};renderDesk();
   return false;
  }
 }

 // 界面显示的版本也是启动任务的依据。遇到另一窗口的改动，先刷新再由作者确认。
 function configForTask(){
  if(!alive()||!displayedConfig)return null;
  try{
   const cfg=MoyuStudioMultiAgent.loadConfig();
   // 保留焦点的输入框可能还显示着旧要求。作者没看到新要求时，先更新界面，不能直接发给模型。
   const ma=MoyuStudioMultiAgent;
   const visibleMatches=ma.ROLES.every(({id})=>{
    const field=host.querySelector('[data-ma-persona="'+id+'"]');
    return field&&!deskNoteCompositions.has(field)&&field.value.trim()===ma.effectivePersona(id,cfg).trim();
   });
   if(visibleMatches&&ma.configMatches(displayedConfig,cfg))return cfg;
   toast('本书的角色设置已改变，请核对更新后的要求再启动。');
  }catch(e){toast(e.message)}
  renderDesk();
  return null;
 }

 function bindRoleSettings(kept,initial){
  const valid=el=>alive()&&host.contains(el)&&isCurrentWorkspace(scope);
  const ma=MoyuStudioMultiAgent;
  function show(error='',pending=null){
   const hint=host.querySelector('[data-ma-config-status]');
   const retry=host.querySelector('[data-ma-config-retry]');
   const reload=host.querySelector('[data-ma-config-reload]');
   const own=pending?.role,saving=pending?.saving;
   const label=ma.ROLES.find(r=>r.id===own)?.name;
   hint.textContent=saving?'正在保存本书的角色设置…':own?`${label}的要求尚未保存。${error}`:
    error||'流派和角色要求按书保存在本机。换流派保留自定义要求，清空后沿用流派默认值。';
   retry.hidden=!own||saving;
   reload.hidden=!error||saving;
   host.querySelectorAll('[data-ma-preset],[data-ma-long],[data-ma-critic-fast]').forEach(el=>{el.disabled=!!error||!!saving});
   host.querySelectorAll('[data-ma-persona]').forEach(el=>{
    el.readOnly=!!error&&el.dataset.maPersona!==own||!!saving&&!own;
    if(pending?.edits?.has(el.dataset.maPersona))el.closest('details').open=true;
   });
   const locked=!!error||!!saving||!!displayedSession?.noteLoadFailed;
   host.querySelectorAll('[data-ma-run],[data-ma-relay]').forEach(el=>{
    el.disabled=locked||relayBusy||!currentChapterObj();
   });
  }
  function reflect(){
   const {error,pending}=ma.configView();
   show(error,pending);
  }
  let observed=null;
  function observe(job){
   if(!job?.saving||observed===job.done)return;
   observed=job.done;
   const done=job.done;
   if(!job.role){
    done.then(()=>{if(alive())renderDesk()},()=>{if(alive())renderDesk()});
    return;
   }
   done.then(saved=>{
    if(!alive()||done!==observed)return;
    const view=ma.configView();
    if(view.pending&&view.pending!==job)return;
    show(view.error,view.pending);
    if(saved&&!view.error&&!view.pending){
     for(const id of job.edits.keys()){
      const field=host.querySelector('[data-ma-persona="'+id+'"]');
      if(field&&field!==document.activeElement&&!field.value.trim()&&!job.cfg.personas[id]&&!deskNoteCompositions.has(field))
       field.value=ma.effectivePersona(id,job.cfg);
     }
     host.querySelector('[data-ma-config-status]').textContent=job.cfg.personas[job.role]?'角色要求已保存在本机':'已恢复流派的默认要求';
    }
   });
  }
  show(initial.error,initial.pending);
  observe(initial.pending);
  host.querySelector('[data-ma-config-retry]').onclick=e=>{
   if(!valid(e.currentTarget))return;
   const {pending}=ma.configView();
   if(!pending?.role||pending.saving)return;
   const job=ma.savePersona(pending.cfg,pending.role,pending.cfg.personas[pending.role]);
   show('',job);
   observe(job);
  };
  host.querySelector('[data-ma-config-reload]').onclick=e=>{
   if(!valid(e.currentTarget))return;
   const {pending}=ma.configView();
   if(pending?.saving)return;
   if(pending&&!confirm('重新读取将放弃这个窗口尚未保存的全部角色要求。请先复制留存。确认重新读取吗？'))return;
   try{ma.reloadConfig();renderDesk()}catch(err){toast(err.message)}
  };
  async function changeSetting(el,patch,notice){
   if(!valid(el)||!displayedConfig)return;
   try{
    const done=ma.updateConfig(displayedConfig,patch);
    reflect();
    if(await done&&alive())toast(notice);
   }catch(e){if(alive())toast(e.message)}
   if(alive())renderDesk();
  }

  host.querySelectorAll('[data-ma-preset]').forEach(btn=>btn.onclick=()=>{
   const presetId=btn.dataset.maPreset;
   if(presetId===displayedConfig?.presetId)return;
   changeSetting(btn,{presetId},`已切换为${ma.getPreset(presetId).name}，保留自定义要求`);
  });
  host.querySelector('[data-ma-long]').onchange=e=>{
   const longChapter=e.target.checked;
   changeSetting(e.target,{longChapter},longChapter?'已开启长章执笔':'已关闭长章执笔');
  };
  host.querySelector('[data-ma-critic-fast]').onchange=e=>{
   const criticFast=e.target.checked;
   changeSetting(e.target,{criticFast},criticFast?'已切换为轻量快审':'已切回严格审稿');
  };
  for(const field of host.querySelectorAll('[data-ma-persona]')){
   if(field===kept)continue;
   const role=field.dataset.maPersona;
   // 同一输入框可能跨越多次重绘，始终从作者上次实际看到的值做比较。
   const presetId=initial.cfg.presetId;
   let before=initial.cfg.personas[role];
   if(initial.pending?.edits?.has(role))before=before.trim();
   const current=()=>valid(field)&&!field.readOnly;
   let last=field.value;
   function commit(){
    if(!current()||field.value===last||!displayedConfig)return;
    const value=field.value;
    const base={...displayedConfig,presetId,personas:{...displayedConfig.personas,[role]:before}};
    try{
     const job=ma.savePersona(base,role,value);
     displayedConfig=job.cfg;
     before=value.trim();
     last=value;
     show('',job);
     observe(job);
    }catch{reflect()}
   }

   authorBindDeskText(field,current,commit);
   field.addEventListener('change',()=>{if(!deskNoteCompositions.has(field))commit()});
   field.addEventListener('blur',()=>{
    if(current()&&!field.value.trim()&&!deskNoteCompositions.has(field)&&!ma.configView().error){
     field.value=ma.effectivePersona(role,displayedConfig);
     last=field.value;
    }
   });
  }
 }

 async function runFullRelay(){
  const ch=currentChapterObj();if(!ch||relayBusy)return;
  const cfg=configForTask();if(!cfg)return;
  const sess=authorMultiAgentSessionFor(ch.id);
  if(!beginDeskRun(ch,sess,cfg))return;
  try{
   if(!await runLore(ch,sess))return;
   if(!stillHere(ch,sess))return;
   const planOk=await runPlanner(ch,sess,cfg);
   if(!planOk||!stillHere(ch,sess))return;
   await runWriter(ch,sess,cfg);
  }finally{
   finishDeskRun(sess);
  }
 }

 function renderDesk(){
  if(!alive())return;
  const ch=currentChapterObj();
  const sess=authorMultiAgentSessionFor(ch?.id||'none');
  // 结果回读不应打断同一章节的导航操作。仅保留与任务状态无关的入口。
  if(displayedSession===sess&&authorDeferControlRefresh(host,renderDesk,
   button=>button.matches('[data-ma-model-settings],[data-ma-voice],[data-ma-open-editor]')))return;
  const settings=MoyuStudioMultiAgent.configView(),cfg=settings.cfg;
  displayedConfig=settings.error&&!settings.pending?null:cfg;
  const statusLabel={idle:'待命',running:'工作中…',done:'已交稿',error:'待处理'};
  const run=sess.deskRun;
  relayBusy=!!run;
  if(run){
   if(!run.warning)run.views.add(renderDesk);
   if(run.detached&&ch)void checkDeskRun(ch,sess,run);
  }
  if(!run&&ch&&displayedSession===sess&&!sess.noteLoadFailed&&!settings.error&&!settings.pending&&
     shownBasis&&MoyuStudioMultiAgent.configMatches(shownBasis.cfg,cfg)&&
     shownBasis.version===state.version&&shownBasis.body===ch.body&&shownBasis.title===ch.title&&
     shownBasis.revision===ch.revision_id&&shownBasis.goal===ch.chapter_goal&&
     authorDeferControlRefresh(host,renderDesk,button=>button.matches('[data-ma-run],[data-ma-relay]')))return;
  shownBasis=ch?{cfg,version:state.version,body:ch.body,title:ch.title,revision:ch.revision_id,goal:ch.chapter_goal}:null;
  statusLabel.recorded='已完成，请核对';

  const bodyChars=Array.from(String(ch?.body||'').replace(/\s/g,'')).length;
  const hasReadyDraft=Boolean(ch&&aiDraft&&aiDraft.task==='continue'&&aiDraft.source?.chapter_id===ch.id&&aiDraft.complete&&aiDraft.decision==='pending');
  const chapterOptions=state.chapters.map((c,i)=>{
   const rawTitle=String(c.title||'未命名章节').trim();
   const label=/^第\s*\d+\s*章/.test(rawTitle)?rawTitle:`第 ${i+1} 章 · ${rawTitle}`;
   const len=chapterNetCharacters(c);
   return `<option value="${safeId(c.id)}" ${c.id===ch?.id?'selected':''}>${esc(label)}（${len}字）</option>`;
  }).join('')||'<option value="">请先创建章节</option>';
  const presetButtons=MoyuStudioMultiAgent.TEAM_PRESETS.map(p=>`<button type="button" class="studio-ma-preset-btn" data-ma-preset="${esc(p.id)}" aria-pressed="${cfg.presetId===p.id}" title="${esc(p.tagline)}">${esc(p.name)}</button>`).join('');
  const cardsHtml=MoyuStudioMultiAgent.ROLES.map(role=>{
   const rs=sess.roles[role.id]||{state:'idle',memo:'',error:''};
   const modelInfo=MoyuStudioMultiAgent.resolveRoleModel(role.id,settingsCache||aiStatus,{criticFast:cfg.criticFast});
   const personaVal=!displayedConfig?'':settings.pending?.edits?.has(role.id)?
    cfg.personas[role.id]:MoyuStudioMultiAgent.effectivePersona(role.id,cfg);
   let extraAction='';
   if(role.id==='planner'&&sess.plannerFields&&rs.state==='done'){
    extraAction=`<button type="button" class="ghost-btn" data-ma-sync-plan>写入本章任务卡</button>`;
   }else if(role.id==='writer'&&hasReadyDraft){
    extraAction=`<button type="button" class="primary-btn" data-ma-adopt>✓ 审阅并采纳</button>`;
   }else if(role.id==='critic'&&rs.state==='done'&&rs.memo){
    extraAction=`${rs.hasNativeReview?`<button type="button" class="ghost-btn" data-ma-open-review>📋 签收审稿意见</button>`:''}<button type="button" class="ghost-btn" data-ma-critic-to-chat>✦ 送灵感助手精修</button>`;
   }
   const criticModeToggle=role.id==='critic'?`<label class="studio-ma-fast-toggle" title="DeepSeek / GLM / Qwen / MiniMax 等强思考模型建议勾选，跳过超长逐字引证校验，直接快审出意见"><input type="checkbox" data-ma-critic-fast ${cfg.criticFast?'checked':''}><span>⚡ 思考模型快审（防深度思考截断）</span></label>`:'';
   return `<article class="studio-ma-card" data-role="${role.id}" data-state="${rs.state}">
    <div class="studio-ma-card-head">
     <div class="studio-ma-role-badge"><span>${role.icon}</span><strong>${esc(role.name)}</strong></div>
     <span class="studio-ma-status-pill">${esc(statusLabel[rs.state]||'待命')}</span>
    </div>
    <div class="studio-ma-model-tag" title="可在「模型与风格 → 按用途选择模型」为每个角色单独指定模型">${esc(modelInfo.label)}</div>
    ${role.id==='writer'&&rs.state==='running'?`<div class="studio-ma-live-progress" data-ma-writer-live>${esc(rs.liveProgress||'执笔作家准备动笔…')}</div>`:''}
    <p class="studio-ma-role-desc">${esc(role.desc)}</p>
    ${criticModeToggle}
    <div class="studio-ma-memo">
     <textarea rows="${role.id==='writer'?5:4}" data-ma-memo="${role.id}" ${rs.state==='running'?'readonly':''} placeholder="${role.id==='lore'?'点击下方按钮即可 0 费用自动生成本章设定铁律…':role.id==='writer'?'等待执笔作家交稿（可直接查看或作为下一棒依据）…':'交接便签会显示在这里，支持直接修改后再传给下一位专家…'}">${escTextarea(rs.memo||'')}</textarea>
    </div>
    ${rs.fallbackNote?`<p class="studio-ma-fallback-note">${esc(rs.fallbackNote)}</p>`:''}
    ${rs.error?`<p class="form-error" role="alert">${esc(rs.error)}</p>`:''}
    <details class="studio-ma-persona"><summary>微调「${esc(role.name)}」专属要求</summary>
     <textarea rows="2" aria-label="${esc(role.name)}专属要求" data-ma-persona="${role.id}" maxlength="400">${escTextarea(personaVal)}</textarea>
     ${role.id==='lore'?'<small data-ma-lore-reminder>【作者附加提醒】只将这里保存的要求交给执笔，不改变本机检查结果。</small>':''}
    </details>
    <div class="studio-ma-card-foot">
     <button type="button" class="ghost-btn" data-ma-run="${role.id}" ${relayBusy||!ch?'disabled':''}>▶ 仅跑${esc(role.name)}</button>
     ${extraAction}
    </div>
   </article>`;
  }).join('');

  const steps=MoyuStudioMultiAgent.computePipelineSteps({sess,bodyChars,hasReadyDraft,chapter:ch});
  const pipelineHtml=`<div class="studio-ma-pipeline-row">
   <div class="studio-ma-pipeline" aria-label="编辑部连写进度">${steps.map(s=>`<span class="studio-ma-step" data-step-id="${s.id}" data-step-state="${s.state}"><b class="studio-ma-step-num">${s.num}</b><span>${esc(s.label)}</span></span>`).join('')}</div>
   <span class="studio-ma-streak-pill" data-ma-streak>本轮连写 ${authorMultiAgentRelayStats.chaptersDone} 章 · 累计 ${authorMultiAgentRelayStats.wordsWritten.toLocaleString()} 字</span>
  </div>`;
  const bannerHtml=authorMultiAgentRelayStats.lastBanner?`<div class="studio-ma-handoff-banner" data-ma-handoff-banner><span>${esc(authorMultiAgentRelayStats.lastBanner)}</span><button type="button" class="ghost-btn" data-ma-dismiss-banner>知道了</button></div>`:'';
  const markup=`<div class="studio-ma-header">
   <div class="studio-ma-header-left">
    <h3>🤖 多智能体写作编辑部</h3>
    <p class="modal-help">4 位分工专家依次接力：设定管家核红线（0 费用）→ 策划总编出施工图 → 执笔作家写正文 → 毒舌主编审稿精修。</p>
   </div>
   <div class="studio-ma-header-controls">
    <select class="studio-ma-chapter-select" data-ma-chapter ${relayBusy?'disabled':''} aria-label="选择协作章节">${chapterOptions}</select>
    <button type="button" class="ghost-btn" data-ma-voice>🎨 文风与去AI味</button>
    <button type="button" class="ghost-btn" data-ma-ab-pk ${relayBusy||!ch?'disabled':''}>🎲 双版PK</button>
    <button type="button" class="ghost-btn" data-ma-batch-open ${relayBusy?'disabled':''}>📚 多章连写队列</button>
    <button type="button" class="ghost-btn" data-ma-model-settings>⚙️ 分配各角色模型</button>
   </div>
  </div>
  ${pipelineHtml}
  ${run?.detached?`<div class="studio-ma-note-storage">
   <small class="modal-help" role="status">${run.warning?'未读到原任务，请先去生成任务核对。重复启动可能再次计费。':'正在核对本章原任务，不会自动启动下一棒。'}</small>
   ${run.warning?'<button type="button" class="ghost-btn" data-ma-recheck>重新读取</button><button type="button" class="ghost-btn" data-ma-unlock>我已核对任务</button>':''}
  </div>`:''}
  ${bannerHtml}
  <div class="studio-ma-preset-bar" role="group" aria-label="编辑部流派预设">${presetButtons}</div>
  <div class="studio-ma-note-storage">
   <small class="modal-help" data-ma-config-status role="status"></small>
   <button type="button" class="ghost-btn" data-ma-config-retry hidden>重试保存角色要求</button>
   <button type="button" class="ghost-btn" data-ma-config-reload hidden>重新读取角色设置</button>
  </div>
  <div class="studio-ma-note-storage"><small class="modal-help" data-ma-note-status role="status"></small> <button type="button" class="ghost-btn" data-ma-note-retry hidden>重试暂存</button></div>
  <div class="studio-ma-extra-row">
   <input type="text" data-ma-extra value="${esc(sess.extraNote||'')}" maxlength="260" placeholder="可选：给本轮 4 人编辑部一句总指示（如：重点写林岚和船长在雾里的心理博弈）">
   <label class="studio-autopilot-toggle" title="执笔作家开启多轮字数预算，目标约 3,000 字"><input type="checkbox" data-ma-long ${cfg.longChapter?'checked':''}><span>执笔约3000字长章</span></label>
  </div>
  <div class="studio-ma-grid">${cardsHtml}</div>
  <div class="studio-ma-audit-host" data-ma-audit-host></div>
  <div class="studio-ma-footer-bar">
   <div class="studio-ma-footer-info">${ch?`当前章节：<strong>${esc(ch.title)}</strong>（正文 ${bodyChars.toLocaleString()} 字）· 接力前三棒消耗 2 次模型调用（未连模型时走离线演练）`:'请先建立章节或用「✨ 一键开书向导」建书'}</div>
   <div class="studio-ma-footer-actions">
    <button type="button" class="primary-btn" data-ma-relay ${relayBusy||!ch?'disabled':''}>${relayBusy?'编辑部接力写作中…':'🚀 启动 4 智能体接力写本章'}</button>
    ${hasReadyDraft?`<button type="button" class="primary-btn" data-ma-adopt>✓ 本页审阅并采纳</button>`:''}
    ${bodyChars>=60?`<button type="button" class="ghost-btn" data-ma-run="critic" ${relayBusy?'disabled':''}>🔍 毒舌主编审稿</button><button type="button" class="ghost-btn" data-ma-finish-stay ${relayBusy?'disabled':''} title="归档本章后直接把编辑部切到下一章，无需跳页继续连写">⚡ 归档并留本台连写</button><button type="button" class="ghost-btn" data-ma-finish ${relayBusy?'disabled':''}>→ 归档并去正文写下一章</button>`:''}
    ${ch&&view!=='editor'?`<button type="button" class="ghost-btn" data-ma-open-editor>📝 去正文精修</button>`:''}
   </div>
  </div>`;

  // 保存流派、开关或重绘交接内容都不能折起作者刚展开的角色要求。
  const sameSession=displayedSession===sess;
  const expanded=sameSession?Array.from(host.querySelectorAll('details[open] [data-ma-persona]'),el=>el.dataset.maPersona):[];
  const kept=authorPaintDesk(host,markup,sameSession);
  for(const id of expanded){
   const details=host.querySelector('[data-ma-persona="'+id+'"]')?.closest('details');
   if(details)details.open=true;
  }
  displayedSession=sess;
  if(sess.noteLoadFailed){
   host.querySelectorAll('[data-ma-run],[data-ma-relay],[data-ma-adopt],[data-ma-finish],[data-ma-finish-stay]').forEach(btn=>{btn.disabled=true});
  }
  host.querySelector('[data-ma-chapter]')?.addEventListener('change',e=>{selectedChapterId=e.target.value;renderDesk()});
  host.querySelector('[data-ma-model-settings]')?.addEventListener('click',()=>{if(onCloseModal)onCloseModal();authorOpenWorkspaceSettings()});
  host.querySelector('[data-ma-recheck]')?.addEventListener('click',()=>{
   if(stillHere(ch,sess)&&sess.deskRun===run&&run.warning){run.warning=false;renderDesk()}
  });
  host.querySelector('[data-ma-unlock]')?.addEventListener('click',()=>{
   if(!stillHere(ch,sess)||sess.deskRun!==run||!run.warning)return;
   if(!confirm('请先到生成任务核对结果。恢复按钮不会取消旧任务，再次启动可能重复计费。确认已核对？'))return;
   if(!stillHere(ch,sess)||sess.deskRun!==run||!run.warning)return;
   delete sess.deskRun;
   const role=sess.roles[run.role];
   role.state='error';role.error='已手动恢复按钮，原任务结果未确认。';
   renderDesk();
  });
  authorBindDeskNotes(host,sess,ch,kept,renderDesk);
  bindRoleSettings(kept,settings);
  host.querySelector('[data-ma-relay]')?.addEventListener('click',runFullRelay);
  host.querySelector('[data-ma-voice]')?.addEventListener('click',()=>{if(typeof authorOpenVoiceProfileModal==='function')authorOpenVoiceProfileModal()});
  host.querySelector('[data-ma-ab-pk]')?.addEventListener('click',()=>{
   const target=currentChapterObj();if(!target)return;
   if(typeof authorOpenABCompareModal==='function')authorOpenABCompareModal({mode:'chapter',chapterObj:target,onApplied:()=>{if(alive())renderDesk()}});
  });
  host.querySelector('[data-ma-batch-open]')?.addEventListener('click',()=>{
   actions.writeBatch({onUpdated:()=>{if(alive())renderDesk()}});
  });
  host.querySelectorAll('[data-ma-run]').forEach(btn=>btn.addEventListener('click',async()=>{
   const target=currentChapterObj();if(!target||relayBusy)return;
   if(!host.contains(btn)||target.id!==ch?.id||authorMultiAgentSessionFor(target.id)!==sess)return;
   const roleId=btn.dataset.maRun,latestCfg=configForTask();if(!latestCfg)return;
   if(!beginDeskRun(target,sess,latestCfg))return;
   try{
    if(roleId==='lore')await runLore(target,sess);
    else if(roleId==='planner')await runPlanner(target,sess,latestCfg);
    else if(roleId==='writer')await runWriter(target,sess,latestCfg);
    else if(roleId==='critic')await runCritic(target,sess,latestCfg);
   }finally{finishDeskRun(sess)}
  }));
  host.querySelector('[data-ma-sync-plan]')?.addEventListener('click',async()=>{
   const target=currentChapterObj();
   if(!alive()||!target||target.id!==ch?.id||authorMultiAgentSessionFor(target.id)!==sess||!sess.plannerFields)return;
   if(sess.plannerFields.pov)target.pov=sess.plannerFields.pov;
   if(sess.plannerFields.chapter_goal)target.chapter_goal=sess.plannerFields.chapter_goal;
   if(sess.plannerFields.scene_plan)target.scene_plan=sess.plannerFields.scene_plan;
   if(sess.plannerFields.hook)target.hook=sess.plannerFields.hook;
   save();
   const ok=backendOnline&&await syncBackend().catch(()=>false);
   if(isCurrentWorkspace(scope)&&currentChapterObj()?.id===target.id)
    toast(ok?'总编分场施工图已同步到本章任务卡':'任务卡只在当前窗口更新，书库尚未确认保存。请保留窗口并重试。');
  });
  host.querySelector('[data-ma-dismiss-banner]')?.addEventListener('click',()=>{authorMultiAgentRelayStats.lastBanner='';renderDesk()});
  host.querySelector('[data-ma-open-editor]')?.addEventListener('click',()=>{
   const target=currentChapterObj();if(!target)return;
   if(onCloseModal)onCloseModal();
   openWorkspaceChapter(target.id);render();
  });
  host.querySelectorAll('[data-ma-adopt]').forEach(btn=>btn.addEventListener('click',()=>{
   const target=currentChapterObj(),writer=sess.roles.writer;
   if(!alive()||!btn.isConnected||!target||target.id!==ch?.id||authorMultiAgentSessionFor(target.id)!==sess)return;
   const savedDraft=writer?.aiRunId?candidateStore.get(writer.aiRunId):aiDraft;
   if(!savedDraft||savedDraft!==aiDraft||!candidateScopeCurrent(savedDraft)||candidateReadOnly(savedDraft)||
      savedDraft.source.chapter_id!==target.id||((writer?.aiRunId||Object.hasOwn(sess.handwritten,'writer'))&&writer.memo!==savedDraft.text))
    return toast('执笔稿与当前候选不一致，请在创作台核对后再采纳。');
   if(!selectWorkspaceChapter(target.id))return;
   if(!setCurrentCandidate(savedDraft))return;
   if(typeof showCandidateDifference==='function'){
    showCandidateDifference(savedDraft,{
     onApplied:({chosenText})=>{
      authorMultiAgentRelayStats.wordsWritten+=Array.from(String(chosenText||'').replace(/\s/g,'')).length;
      if(alive())renderDesk();
     }
    });
    return;
   }
   if(onCloseModal)onCloseModal();
   if(view!=='editor'){setWorkspaceView('editor');render()}
   authorRevealWorkbenchSection('workbenchCandidateSection');
   displayCandidate(savedDraft);
   document.querySelector('#aiAdopt')?.click();
  }));
  host.querySelector('[data-ma-open-review]')?.addEventListener('click',event=>{
   const target=currentChapterObj(),taskResult=sess.roles.critic.taskResult;
   if(!alive()||!event.currentTarget.isConnected||!target||target.id!==ch?.id||authorMultiAgentSessionFor(target.id)!==sess)return;
   if(!candidateScopeCurrent(taskResult)||taskResult.source.chapter_id!==target.id)
    return toast('审稿来源不明，请到生成任务中核对原报告');
   if(!openWorkspaceChapter(target.id)||view!=='editor')return;
   if(onCloseModal)onCloseModal();
   render();
   actions.reviewChapter({taskResult});
  });
  host.querySelector('[data-ma-critic-to-chat]')?.addEventListener('click',()=>{
   const target=currentChapterObj();
   const prompt=MoyuStudioMultiAgent.composeRevisionPrompt(sess.roles.critic.memo,target?.title||'当前章节');
   if(globalThis.MoyuAgentChat?.fillDraft?.(prompt,{replace:false}))toast('已把毒舌主编审稿意见带入右侧灵感助手');
   else toast('灵感助手暂不可用');
  });
  const maAuditHost=host.querySelector('[data-ma-audit-host]');
  refreshAudit=()=>{
   if(!maAuditHost||!ch||!sess.editorialAudit||typeof MoyuStudioEditorialAudit==='undefined')return;
   const reviewed=sess.editorialAudit;
   rememberReview(reviewed,ch,sess.roles.writer);
   const matches=()=>maAuditHost.isConnected&&reviewMatches(ch,sess,reviewed);
   maAuditHost.innerHTML=MoyuStudioEditorialAudit.renderScorecardHTML(reviewed,{context:'multi_agent',hasDraft:hasReadyDraft,canAdopt:hasReadyDraft});
   MoyuStudioEditorialAudit.bindScorecardEvents(maAuditHost,reviewed,{
    context:'multi_agent',
    canTransfer:()=>ch.id===activeChapter&&matches(),
    onRewrite:async({notes,audit})=>{
     if(!matches())return toast('审校依据已变化，请先核对执笔稿并重新审校。');
     const target=currentChapterObj();if(!target||relayBusy)return;
     const latestCfg=configForTask();if(!latestCfg)return;
     if(!beginDeskRun(target,sess,latestCfg))return;
     sess.extraNote=notes.slice(0,260);
     sess.roles.critic={...(sess.roles.critic||{}),state:'done',memo:notes,autoDualAudit:true};
     sess.roles.lore={...(sess.roles.lore||{}),memo:[sess.roles.lore?.memo||'',`【上稿 ${audit.total_score} 分退稿重修指令】\n${notes}`].filter(Boolean).join('\n\n').slice(0,1200)};
     toast(`已按小编+主编审核意见打回执笔作家重修（上稿 ${audit.total_score} 分）…`);
     try{await runWriter(target,sess,latestCfg)}
     finally{finishDeskRun(sess)}
    },
    onDeepLLM:async()=>{
     const target=currentChapterObj();if(!target||relayBusy)return;
     const latestCfg=configForTask();if(!latestCfg)return;
     if(!beginDeskRun(target,sess,latestCfg))return;
     try{await runCritic(target,sess,latestCfg)}
     finally{finishDeskRun(sess)}
    },
    onAdopt:()=>matches()?host.querySelector('[data-ma-adopt]')?.click():toast('审校依据已变化，请重新审校。')
   });
  };
  refreshAudit();
  const handleFinish=async stayInView=>{
   const target=currentChapterObj();
   if(!alive()||!target||target.id!==ch?.id||authorMultiAgentSessionFor(target.id)!==sess||!selectWorkspaceChapter(target.id))return;
   if(!stayInView&&onCloseModal)onCloseModal();
   if(!stayInView&&view!=='editor'){if(!setWorkspaceView('editor'))return;render()}
   const stillHere=currentNavigation();
   const reviewOnBlock=()=>stillHere()&&(!stayInView||(alive()&&currentChapterObj()?.id===target.id));
   const idx=state.chapters.findIndex(item=>item.id===target.id);
   const prev=idx>0?state.chapters[idx-1]:null;
   let patched=false;
   if(!String(target.chapter_goal||'').trim()){target.chapter_goal=`完成《${target.title||'本章'}》核心剧情推进`;patched=true}
   if(!String(target.scene_plan||'').trim()){target.scene_plan=sess.roles.planner.memo||target.chapter_goal;patched=true}
   if(!String(target.pov||'').trim()){target.pov=prev?.pov||state.records.find(r=>r.type==='人物')?.name||'主角';patched=true}
   if(patched)save();
   // 完章入口会统一保存并核对原稿。只有该次归档明确返回待处理报告才打开审稿。
   const res=await actions.finishChapter({stayInView,reviewOnBlock});
   if(res?.ok&&res.nextChapter){
    authorMultiAgentRelayStats.chaptersDone+=1;
    if(stayInView){
     selectedChapterId=res.nextChapter.id;
     authorMultiAgentRelayStats.lastBanner=`✅ 《${target.title}》已归档！已自动切换至《${res.nextChapter.title}》，点击「🚀 启动 4 智能体接力写本章」即可连写下一章。`;
     if(alive())renderDesk();
    }
    return;
   }
  };
  host.querySelector('[data-ma-finish-stay]')?.addEventListener('click',()=>handleFinish(true));
  host.querySelector('[data-ma-finish]')?.addEventListener('click',()=>handleFinish(false));
 }

 authorMountedDesks.set(host,renderDesk);
 renderDesk();
 loadSettingsOnce();
 return ()=>{disposed=true;authorMountedDesks.delete(host)};
}

function authorOpenMultiAgentModal(){
 if(globalThis.MoyuAgentChat?.upsertActivity){
  const cur=chapter(),stillHere=currentNavigation();
  const forCurrentChapter=action=>()=>{
   if(!stillHere()||!cur||chapter()?.id!==cur.id)return toast('章节已变化，请重新打开快捷协作。');
   return action();
  };
  globalThis.MoyuAgentChat.ensureVisible({forceChat:true});
  globalThis.MoyuAgentChat.upsertActivity({
   id:'studio-multi-agent-desk',kind:'multi_agent',status:'done',
   title:`🤖 AI 快捷协作 · ${cur?.title||'当前章节'}`,
   summary:'AI 执笔、本章审校、记忆提炼与灵感对话都直接在本窗口完成：',
   actions:[
    {label:'✦ AI 按大纲执笔',primary:true,onClick:forCurrentChapter(()=>{
     const el=document.querySelector('#aiTask');
     if(el){el.value='continue';el.dispatchEvent(new Event('change',{bubbles:true}))}
     if(typeof generateAI==='function')generateAI();
    })},
    {label:'🔍 总编审现稿',onClick:forCurrentChapter(()=>void authorRunCurrentManuscriptEditorialAudit())},
    {label:'🧠 提炼本章记忆',onClick:forCurrentChapter(()=>void authorOpenWorldLedgerDigestModal({chapterId:cur?.id||''}))},
    {label:'💬 讨论本章场景',onClick:forCurrentChapter(()=>globalThis.MoyuAgentChat?.fillDraft?.(`请作为编辑部统筹，结合当前大纲与人物设定，为《${cur?.title||'本章'}》拆解冲突场景与章末钩子。`,{replace:true}))}
   ]
  });
  return;
 }
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-ma-modal">
  <div class="studio-wiz-head"><div><h3>🤖 多智能体编辑部 · 本章接力工作台</h3><p class="modal-help">手写便签和总指示只在本机暂存，不会写进章节正文。</p></div><button type="button" class="icon-btn" data-ma-modal-close aria-label="关闭编辑部窗口">×</button></div>
  <div class="studio-ma-modal-body"><div data-ma-modal-host></div></div>
 </div>`;
 document.body.append(wrap);
 const close=()=>{dispose?.();wrap.remove()};
 const dispose=authorMountMultiAgentDesk(wrap.querySelector('[data-ma-modal-host]'),{initialChapterId:activeChapter,onCloseModal:close});
 wrap.querySelector('[data-ma-modal-close]')?.addEventListener('click',close);
}

registerWorkspaceAction("openMultiAgent", authorOpenMultiAgentModal);
