'use strict';

// 仪表盘与写作记录。

/* ========== Studio 每日码字目标与近 12 周写作热力图 ========== */
const MoyuStudioWritingLog=(()=>{
 function dateKey(input=new Date()){
  const d=input instanceof Date?input:new Date(input);
  if(Number.isNaN(d.getTime()))return '';
  const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,'0'),day=String(d.getDate()).padStart(2,'0');
  return `${y}-${m}-${day}`;
 }
 function bookId(){
  return (typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default-project';
 }
 function storageKey(pid=bookId()){
  return `moyu.studio.writingLog:${pid}`;
 }
 // 今日字数和日目标保存在同一条记录中。读错时不能把默认值当作旧数据写回。
 const incomplete=new Set(),pending=new Map();
 function readStored(key,checked){
  try{
   const raw=localStorage.getItem(key);
   if(raw===null)return {dailyGoal:2000,days:{}};
   const data=JSON.parse(raw);
   const validRecord=v=>v&&typeof v==='object'&&!Array.isArray(v);
   if(!validRecord(data)||('days'in data&&!validRecord(data.days)))throw new Error();
   const goal='dailyGoal'in data?Number(data.dailyGoal):2000;
   if(!Number.isFinite(goal)||goal<100||goal>100000)throw new Error();
   return {...data,dailyGoal:Math.round(goal),days:data.days||{}};
  }catch{
   if(checked)throw new Error('暂时读不到本书写作记录，已保留原记录。请稍后重试。');
   return {dailyGoal:2000,days:{},unavailable:true};
  }
 }
 function writeData(key,data){
  const raw=JSON.stringify(data);
  try{
   localStorage.setItem(key,raw);
   if(localStorage.getItem(key)!==raw)throw new Error();
  }catch{throw new Error('未能确认保存写作记录。请检查本机存储后重试。')}
 }
 function setDailyGoal(goal,expected){
  const clean=Math.max(100,Math.min(100000,Math.round(Number(goal)||2000)));
  // 已在手动设置的锁内，只改落盘值。排队中的字数会单独累加。
  const key=storageKey(),data=readStored(key,true);
  if(expected!==undefined&&data.dailyGoal!==expected&&data.dailyGoal!==clean)
   throw new Error('另一个窗口已修改日目标。请取消后重新打开核对。');
  data.dailyGoal=clean;writeData(key,data);return clean;
 }
 function addDays(data,days){
  for(const [day,add] of days){
   const old=day in data.days?Number(data.days[day]):0;
   if(!Number.isFinite(old)||old<0||!Number.isFinite(old+add))throw new Error('本书写作记录异常');
   data.days[day]=old+add;
  }
  return data;
 }
 function readData(checked=false){
  const key=storageKey(),data=readStored(key,checked),job=pending.get(key);
  // 本窗口立刻看见已输入的字数。显示用的合计不能直接写回本机。
  if(!job||data.unavailable)return data;
  try{return addDays(data,job.days)}
  catch(error){
   if(checked)throw error;
   return {...data,unavailable:true};
  }
 }
 function saveDays(key,days){
  const data=addDays(readStored(key,true),days);
  writeData(key,data);
  return data;
 }
 function failed(key){
  if(incomplete.has(key))return;
  incomplete.add(key);
  // 只提示一次，不打断正文输入。若已切书，不把上本书的失败记到当前作品。
  try{
   const here=key===storageKey();
   if(here&&typeof document!=='undefined'){
    const warning=document.querySelector('[data-writing-log-failed]');
    if(warning)warning.hidden=false;
   }
   if(typeof toast==='function')toast((here?'本书':'另一部作品')+'有部分字数未能记录，请在项目管理页核对统计。',4500);
  }catch{/* 页面卸载期间仍保留本窗口的失败标记 */}
 }
 async function flushDays(owner,key,job){
  while(job.days.size){
   const days=job.days;
   try{
    // 与手动日目标共用作品锁。等待时合并每一天的增量，持锁后才重读。
    await authorWithWritingToolLock('daily',owner,()=>{
     job.days=new Map();
     saveDays(key,days);
    },true);
    if(job.days===days)throw new Error('未执行写作统计保存');
   }catch{
    // 写后确认失败时可能已经写入，不能重放同一批。后续输入单独排队。
    failed(key);
    if(job.days===days)break;
   }
  }
  pending.delete(key);
 }
 function recordDelta(delta,now=new Date()){
  const add=Math.round(Number(delta)||0),day=dateKey(now);
  if(!Number.isFinite(add)||add<=0||!day)return readData();
  const owner=bookId(),key=storageKey(owner);
  try{
   const job=pending.get(key);
   if(job)job.days.set(day,(job.days.get(day)||0)+add);
   else{
    const days=new Map([[day,add]]);
    if(!globalThis.navigator?.locks?.request&&!globalThis.indexedDB?.open)return saveDays(key,days);
    const next={days};
    pending.set(key,next);
    void flushDays(owner,key,next);
   }
  }catch{failed(key)}
  return readData();
 }
 function incompleteHistory(){return incomplete.has(storageKey())}
 function hasPendingHistory(){return pending.size>0}
 function computeMetrics(days={},dailyGoal=2000,chapters=[],now=new Date()){
  const safeGoal=Math.max(100,Math.round(Number(dailyGoal)||2000));
  const todayDate=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  const todayStr=dateKey(todayDate);
  const merged={};
  Object.entries(days||{}).forEach(([k,v])=>{
   const num=Math.max(0,Math.round(Number(v)||0));
   if(num>0)merged[k]=num;
  });
  // 没有逐日记录的旧书才按章节估算，同一天更新的章节要合并，不能只算第一章。
  const recorded=new Set(Object.keys(merged));
  (Array.isArray(chapters)?chapters:[]).forEach(ch=>{
   const key=dateKey(ch?.updated);
   if(!key||key===todayStr||recorded.has(key))return;
   const len=Array.from(String(ch?.body||'').replace(/\s/g,'')).length;
   if(len>0)merged[key]=(merged[key]||0)+len;
  });
  const todayWords=merged[todayStr]||0;
  const pct=Math.min(100,Math.round((todayWords/safeGoal)*100));
  let weekWords=0;
  for(let i=0;i<7;i+=1){
   const d=new Date(todayDate);d.setDate(todayDate.getDate()-i);
   weekWords+=merged[dateKey(d)]||0;
  }
  let streak=0;
  const startOffset=todayWords>0?0:1;
  for(let i=startOffset;i<365;i+=1){
   const d=new Date(todayDate);d.setDate(todayDate.getDate()-i);
   if((merged[dateKey(d)]||0)>0)streak+=1;
   else break;
  }
  const cells=[];
  let activeDays=0;
  for(let i=83;i>=0;i-=1){
   const d=new Date(todayDate);d.setDate(todayDate.getDate()-i);
   const key=dateKey(d);
   const count=merged[key]||0;
   if(count>0)activeDays+=1;
   const ratio=count/safeGoal;
   const level=count<=0?0:ratio>=1?4:ratio>=0.65?3:ratio>=0.3?2:1;
   cells.push({date:key,words:count,level,isToday:i===0});
  }
  return {todayStr,todayWords,dailyGoal:safeGoal,pct,weekWords,streak,activeDays,cells};
 }
 return {dateKey,readData,setDailyGoal,recordDelta,computeMetrics,incompleteHistory,hasPendingHistory};
})();

globalThis.MoyuStudioWritingLog=MoyuStudioWritingLog;
registerWorkspaceExitCheck('writing-log',()=>MoyuStudioWritingLog.hasPendingHistory());

registerWorkspaceView("dashboard",function(){
 const totalWords=words();
 const doneCount=state.chapters.filter(c=>c.status==='完成').length;
 const pendingMem=state.memory.filter(m=>['待确认','candidate'].includes(m.status)).length;
 const bookGoal=Number(state.project.goal??50000);
 const bookPct=bookGoal>0?Math.min(100,Math.round(totalWords/bookGoal*100))+'%':'未设目标';
 const prof=authorProjectProfile(requestedProject);
 const logData=MoyuStudioWritingLog.readData();
 const m=MoyuStudioWritingLog.computeMetrics(logData.days,logData.dailyGoal,state.chapters);
 const resumeChapter=state.chapters.find(c=>c.id===activeChapter)||state.chapters.slice().reverse()[0];
 const recentHtml=state.chapters.slice().reverse().slice(0,5).map(c=>`<div class="chapter-row" data-chapter="${safeId(c.id)}"><div class="chapter-number">${state.chapters.indexOf(c)+1}</div><div><strong>${esc(c.title)}</strong><small>${new Date(c.updated).toLocaleDateString('zh-CN')} · ${chapterNetCharacters(c)} 字</small></div><div class="chapter-status">${esc(c.status)}</div></div>`).join('')||'<div class="empty">还没有章节，点右上角开始写第一章。</div>';
 const heatCells=m.cells.map(cell=>`<span class="studio-heat-cell${cell.isToday?' is-today':''}" data-level="${cell.level}" title="${esc(cell.date)} · ${cell.words.toLocaleString()} 字" aria-label="${esc(cell.date)} 写作 ${cell.words} 字"></span>`).join('');
 const statusPill=state.project.book_status==='complete'?'<span class="studio-hub-pill is-complete">已完稿</span>':'<span class="studio-hub-pill">连载中</span>';
 return `<div class="view-head studio-dashboard-head"><div><h2>《${esc(state.project.title)}》<span>项目管理</span></h2><p>集中管理当前写作项目的档案规格、分卷大纲、章节进度、人物记忆与多智能体创作流程。</p></div><div class="view-head-actions">${resumeChapter?`<button type="button" class="primary-btn" data-dashboard-resume="${safeId(resumeChapter.id)}">✍️ 进入正文写作</button>`:''}<button type="button" class="ghost-btn" data-pm-edit-profile>⚙️ 编辑项目档案</button><button type="button" class="ghost-btn studio-wizard-launch" data-studio-book-wizard>✨ AI 开书补全</button>${state.project.book_status==='complete'?'':'<button class="ghost-btn" data-action="newChapter">＋ 新建章节</button>'}</div></div>
 <section class="studio-pm-profile-card" aria-label="当前写作项目档案与创作规格">
  <div class="studio-pm-profile-head">
   <div>
    <h3>当前项目档案与规格</h3>
    <div class="studio-pm-tags">
     ${statusPill}
     ${prof.channel?`<span class="studio-pm-tag is-accent">${esc(prof.channel)}</span>`:''}
     ${state.project.genre?`<span class="studio-pm-tag">${esc(state.project.genre)}</span>`:'<span class="studio-pm-tag">未设题材流派</span>'}
     ${prof.pov?`<span class="studio-pm-tag">${esc(prof.pov)}</span>`:'<span class="studio-pm-tag">未限定人称视角</span>'}
     ${(prof.tags||[]).slice(0,4).map(t=>`<span class="studio-pm-tag">#${esc(t)}</span>`).join('')}
    </div>
   </div>
   <div class="studio-pm-profile-actions">
    <button type="button" class="ghost-btn" data-pm-edit-profile>✏️ 修改书名 / 规格</button>
    <button type="button" class="ghost-btn" data-dashboard-jump="backups">📦 本书备份</button>
    <button type="button" class="ghost-btn" data-pm-quick-export>🚀 快速导出</button>
   </div>
  </div>
  <div class="studio-pm-specs-grid">
   <div class="studio-pm-spec"><small>核心主角</small><strong>${esc(prof.protagonist||'未填写')}</strong></div>
   <div class="studio-pm-spec"><small>叙事人称</small><strong>${esc(prof.pov||'暂未限定')}</strong></div>
   <div class="studio-pm-spec"><small>章节规划进度</small><strong>${state.chapters.length}${prof.target_chapters?` / ${prof.target_chapters} 章`:' 章'}（${doneCount} 完成）</strong></div>
   <div class="studio-pm-spec"><small>目标字数完成度</small><strong>${bookGoal>0?`${totalWords.toLocaleString()} / ${bookGoal.toLocaleString()}（${bookPct}）`:bookPct}</strong></div>
  </div>
  <div class="studio-pm-summary"><strong>一句话故事核心</strong><p>${esc(state.project.summary||'尚未填写本书简介。点击右上角「修改书名 / 规格」补充故事核心、流派与主角信息，便于 AI 长期紧扣主线。')}</p></div>
 </section>
 <section class="studio-pm-modules-grid" aria-label="本书五大工程模块总控台">
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">📐</span><span class="studio-pm-module-badge">蓝图大纲</span></div>
   <h4>创作规划与分卷</h4>
   <p>管理总纲、分卷脉络、章纲与场景细纲，一键生成实体章节。</p>
   <div class="studio-pm-module-actions"><button type="button" class="ghost-btn" data-dashboard-jump="blueprint">打开规划</button></div>
  </article>
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">📖</span><span class="studio-pm-module-badge">${doneCount}/${state.chapters.length} 章</span></div>
   <h4>章节工作台与连写</h4>
   <p>沉浸式写稿、AI 续写与划词精修、红绿对比采纳、历史版本回溯。</p>
   <div class="studio-pm-module-actions">${resumeChapter?`<button type="button" class="primary-btn" data-dashboard-resume="${safeId(resumeChapter.id)}">继续写作</button>`:'<button type="button" class="ghost-btn" data-dashboard-jump="editor">打开工作台</button>'}</div>
  </article>
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">🗂️</span><span class="studio-pm-module-badge">${state.records.length} 卡 · ${pendingMem} 待审</span></div>
   <h4>人物设定与记忆中枢</h4>
   <p>维护人物、势力、道具与长期正典记忆，防止长篇写偏写忘。</p>
   <div class="studio-pm-module-actions"><button type="button" class="ghost-btn" data-dashboard-jump="world">设定库</button><button type="button" class="ghost-btn" data-dashboard-jump="memory">记忆中枢</button></div>
  </article>
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">🤖</span><span class="studio-pm-module-badge">4 专家协作</span></div>
   <h4>智能体编辑部与提示词</h4>
   <p>4 位专家协同策划写稿审稿，并可一键切换 8 套墨屿大师提示词。</p>
   <div class="studio-pm-module-actions"><button type="button" class="ghost-btn" data-dashboard-jump="assistant">打开编辑部</button><button type="button" class="ghost-btn" data-dashboard-jump="prompts">提示词工坊</button></div>
  </article>
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">🛡️</span><span class="studio-pm-module-badge">审校与交付</span></div>
   <h4>一致性体检与出版</h4>
   <p>检测人物状态、时间线与伏笔回收，随时导出 TXT / Word / EPUB。</p>
   <div class="studio-pm-module-actions"><button type="button" class="ghost-btn" data-dashboard-jump="consistency">全书体检</button><button type="button" class="ghost-btn" data-dashboard-jump="story">节奏诊断</button></div>
  </article>
 </section>
 ${authorOnboardingCard()}
 <div class="stats">
  <div class="stat-card"><div class="stat-label">全书总字数</div><div class="stat-value">${totalWords.toLocaleString()}</div><div class="stat-note">${bookGoal>0?'全书目标 '+bookGoal.toLocaleString()+' 字':'全书未设目标'}</div></div>
  <div class="stat-card"><div class="stat-label">章节数</div><div class="stat-value">${state.chapters.length}</div><div class="stat-note">${doneCount} 章已完成</div></div>
  <div class="stat-card"><div class="stat-label">设定卡片</div><div class="stat-value">${state.records.length}</div><div class="stat-note">人物、地点与其他设定</div></div>
  <div class="stat-card"><div class="stat-label">全书进度</div><div class="stat-value">${bookPct}</div><div class="stat-note">${bookGoal>0?'按全书目标字数计算':'可在项目档案中设置'}</div></div>
 </div>
 <div class="dashboard-grid">
  <section class="panel"><div class="panel-title"><h3>最近章节</h3><span>${state.chapters.length} 个章节</span></div><div class="chapter-list">${recentHtml}</div></section>
  <section class="panel studio-rhythm-panel">
   <div class="panel-title"><div><h3>今日码字目标与写作热力图</h3><p class="panel-subtitle">近 12 周共活跃 ${m.activeDays} 天 · 近 7 天累计 ${m.weekWords.toLocaleString()} 字</p></div><button type="button" class="ghost-btn studio-goal-edit-btn" data-studio-goal-btn>调整日目标</button></div>
   ${logData.unavailable?'<p class="form-error" role="status">暂时读不到本书写作记录。下方按默认目标和可用章节估算，稍后可重新打开核对。</p>':
     `<p class="form-error" data-writing-log-failed role="status" ${MoyuStudioWritingLog.incompleteHistory()?'':'hidden'}>本次写作有部分字数未能记录，统计可能不准。正文保存情况请看保存提示。</p>`}
   <div class="studio-goal-summary">
    <div class="studio-goal-numbers"><strong>${m.todayWords.toLocaleString()}</strong><span>/ ${m.dailyGoal.toLocaleString()} 字（${m.pct}%）</span></div>
    <span class="studio-streak-pill" title="按每日新增字数统计连续写作天数">${m.streak>0?`连续写作 ${m.streak} 天`:'今天开始打卡'}</span>
   </div>
   <div class="studio-goal-bar" role="progressbar" aria-valuenow="${m.pct}" aria-valuemin="0" aria-valuemax="100" aria-label="今日码字进度"><span style="width:${m.pct}%"></span></div>
   <div class="studio-heatmap-wrap">
    <div class="studio-heatmap-grid" role="img" aria-label="近12周每日写作热力图">${heatCells}</div>
    <div class="studio-heatmap-legend"><span>12 周前</span><span class="studio-heatmap-scale">少 <i data-level="0"></i><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i> 多</span><span>今天</span></div>
   </div>
   <div class="studio-rhythm-shortcuts">
    ${resumeChapter?`<button type="button" class="ghost-btn" data-dashboard-resume="${safeId(resumeChapter.id)}">回到《${esc(resumeChapter.title)}》</button>`:''}
    <button type="button" class="ghost-btn" data-dashboard-jump="story">📊 全书节奏与人物诊断</button>
    <button type="button" class="ghost-btn" data-dashboard-jump="consistency">全书一致性体检</button>
    <button type="button" class="ghost-btn" data-dashboard-jump="plot">打开伏笔看板</button>
   </div>
  </section>
 </div>`;
});

function authorBindDashboardView(){
 document.querySelectorAll('[data-hub-return]').forEach(btn=>btn.onclick=()=>authorExitToProjectHub());
 document.querySelectorAll('[data-pm-edit-profile]').forEach(btn=>btn.onclick=()=>actions.editProfile(requestedProject));
 document.querySelectorAll('[data-pm-quick-export]').forEach(btn=>btn.onclick=()=>document.querySelector('#studioQuickExportBtn')?.click());
 document.querySelectorAll('[data-dashboard-resume]').forEach(btn=>btn.onclick=()=>{
  openWorkspaceChapter(btn.dataset.dashboardResume);render();
 });
 document.querySelectorAll('[data-dashboard-jump]').forEach(btn=>btn.onclick=()=>{
  setWorkspaceView(btn.dataset.dashboardJump);render();
 });
 document.querySelector('[data-studio-goal-btn]')?.addEventListener('click',event=>{
  if(!event.currentTarget.isConnected)return;
  let current;
  try{current=MoyuStudioWritingLog.readData(true).dailyGoal}catch(error){return toast(error.message)}
  const wrap=authorForm('设置每日写作目标',`<p class="modal-help">设定你希望每天完成的字数目标，仪表盘会自动统计当日完成度、连更天数与热力图深浅。</p>
  <div class="studio-goal-presets">${[1000,2000,3000,5000].map(n=>`<button type="button" class="ghost-btn" data-goal-preset="${n}">${n.toLocaleString()} 字/天</button>`).join('')}</div>
  <label>自定义每日目标（字）<input id="studioDailyGoalInput" type="number" min="100" max="100000" step="1" value="${current}" required></label>`,async w=>{
   const val=Number(w.querySelector('#studioDailyGoalInput').value);
   if(!Number.isInteger(val)||val<100||val>100000)throw new Error('请输入 100 到 100,000 之间的字数目标');
   const scope=currentWorkspace();
   const saved=await authorSaveWritingTool('daily',w.querySelector('#studioDailyGoalInput'),
    ()=>MoyuStudioWritingLog.setDailyGoal(val,current));
   if(!w.isConnected||!isCurrentWorkspace(scope))return;
   render();toast(`每日写作目标已更新为 ${saved.toLocaleString()} 字`);
  },'保存目标');
  wrap.querySelectorAll('[data-goal-preset]').forEach(btn=>btn.onclick=()=>{
   wrap.querySelector('#studioDailyGoalInput').value=btn.dataset.goalPreset;
  });
 });
}

function authorOnboardingCard(){
 const configured=authorAIModelConfigured();
 const hasRealChapters=state.chapters.some(c=>!MoyuStudioBookWizard.isDefaultPlaceholderChapter(c)&&MoyuStudioTypesetter.countNetChars(c.body)>=60);
 const hasRealTitle=state.project?.title&&state.project.title!=='未命名长篇';
 if(configured&&hasRealTitle&&hasRealChapters)return '';
 const step1Done=configured,step2Done=hasRealTitle&&state.chapters.length>=2;
 return `<section class="studio-onboarding-card" id="studioOnboardingCard">
  <div class="studio-onboarding-head">
   <div><h3>🚀 三步开启你的 AI 长篇小说创作</h3><p>按下面顺序点完，即可由 4 位 AI 编辑部专家陪你从书名一路写到完结。</p></div>
   <button type="button" class="ghost-btn" data-action="startWriting">使用经典五问开书</button>
  </div>
  <ol class="studio-onboarding-steps">
   <li class="${step1Done?'is-done':''}">
    <span class="studio-ob-num">${step1Done?'✓':'1'}</span>
    <div><strong>连接 AI 大模型</strong><small>${step1Done?`已接通 ${esc(aiStatus?.model||'默认模型')}`:'填入服务商地址与密钥（支持 OpenAI / DeepSeek / 通义 / Anthropic 原生 / 本机 Ollama）'}</small></div>
    <button type="button" class="${step1Done?'ghost-btn':'primary-btn'}" data-dashboard-jump="settings">${step1Done?'调整模型':'去配置模型'}</button>
   </li>
   <li class="${step2Done?'is-done':''}">
    <span class="studio-ob-num">${step2Done?'✓':'2'}</span>
    <div><strong>只填书名，一键生成全书大纲与人物卡</strong><small>${step2Done?`《${esc(state.project.title)}》已建好 ${state.chapters.length} 章框架`:'挑一个故事方向，自动搭好卷章大纲和核心设定'}</small></div>
    <button type="button" class="${step1Done&&!step2Done?'primary-btn':'ghost-btn'}" data-studio-book-wizard>✨ AI 开书向导</button>
   </li>
   <li>
    <span class="studio-ob-num">3</span>
    <div><strong>进入工作台 / 4 人编辑部连续写章</strong><small>支持划词润色、双版 PK、一键排版、红绿对比采纳与自动防穿帮</small></div>
    <button type="button" class="${step1Done&&step2Done?'primary-btn':'ghost-btn'}" data-dashboard-jump="assistant">打开编辑部</button>
   </li>
  </ol>
 </section>`;
}
