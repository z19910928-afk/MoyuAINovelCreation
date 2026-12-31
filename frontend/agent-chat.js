'use strict';

/*
 * Selected Lucide v1.8.0 icon nodes, ISC License.
 * Copyright (c) 2026 Lucide Icons and Contributors.
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 *
 * Plus, X and Square derive from Feather, MIT License.
 * Copyright (c) 2013-present Cole Bemis.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
 * of the Software, and to permit persons to whom the Software is furnished to do
 * so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
function installAgentChat(){
 const host=document.querySelector('#agentChat');if(!host)return;
 const icons={
  plus:'<path d="M5 12h14"/><path d="M12 5v14"/>',
  close:'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  stop:'<rect width="18" height="18" x="3" y="3" rx="2"/>',
  history:'<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  settings:'<path d="M14 17H5"/><path d="M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  quote:'<path d="M17 5H3"/><path d="M21 12H8"/><path d="M21 19H8"/><path d="M3 12v7"/>',
  chat:'<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>',
  send:'<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
  eye:'<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  spark:'<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
  edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
  trash:'<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  check:'<path d="M20 6 9 17l-5-5"/>',
  more:'<circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="12" r="1.5"/>',
  collapse:'<path d="M15 18l6-6-6-6"/><path d="M3 4v16"/>',
  undo:'<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>'
 };
 const icon=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.chat}</svg>`;
 const button=(name,label,attr='')=>`<button type="button" class="agent-chat-icon" title="${label}" aria-label="${label}" ${attr}>${icon(name)}</button>`;
 const automaticModelLabel='自动或离线';
 const automaticModelHint='未指定模型。优先使用写作总管，总管不可用时按编辑分工或连接顺序自动选择，也可能使用本机离线助手。想指定模型，请从列表中选择。';
 host.innerHTML=`<header class="agent-chat-head">
   <button type="button" class="agent-chat-title-trigger" data-chat-history title="切换或管理历史对话" aria-label="历史对话">
    <span class="agent-chat-brand-ico" aria-hidden="true">${icon('spark')}</span>
    <span id="agentChatTitle" class="agent-chat-title-text">新对话</span>
    <span class="agent-chat-caret" aria-hidden="true">▾</span>
   </button>
   <div class="agent-chat-head-actions">
    ${button('plus','新对话','data-chat-new')}
    ${button('more','更多操作与设置','data-chat-more aria-expanded="false"')}
   </div>
  </header>
  <div class="partner-more-menu" id="partnerMoreMenu" role="menu" hidden>
   <button type="button" class="partner-menu-item" role="menuitem" data-chat-audit-chapter hidden>审校当前章节</button>
   <button type="button" class="partner-menu-item" role="menuitem" data-chat-finalize hidden>把本轮讨论转为修改提案</button>
   <button type="button" class="partner-menu-item" role="menuitem" data-chat-ctx-preview>查看 7 层上下文与全项目权限</button>
   <div class="partner-menu-sep" role="separator"></div>
   <button type="button" class="partner-menu-item" role="menuitem" data-chat-settings>AI 模型与风格设置</button>
  </div>
  <section class="partner-ctx-popover" id="partnerCtxPopover" aria-label="本轮上下文与全项目权限" hidden></section>
  <div class="agent-chat-scope" hidden><span id="agentChatProject"></span><span class="agent-chat-branch" id="agentChatBranch"></span></div>
  <div class="agent-chat-connection" role="status" hidden><span>AI 助手还没有连接模型</span><button type="button" data-chat-configure>连接模型</button></div>
  <div id="agentChatContextSummary" class="agent-chat-context-summary" aria-label="上一轮参考范围" hidden></div>
  <div id="partnerAntiSpoilerBadge" class="partner-anti-spoiler-badge" role="status" aria-live="polite" hidden></div>
  <nav class="agent-chat-results" aria-label="当前章节结果" hidden><button type="button" data-chat-result="workbenchAgentSection">任务记录</button><button type="button" data-chat-result="workbenchCandidateSection">审校报告</button><button type="button" data-chat-result="workbenchContextSection">本章依据</button></nav>
  <section id="agentChatLiveTrace" class="agent-chat-trace-dock" aria-label="AI 运行与思考实况" hidden></section>
  <section id="agentChatActivityStrip" class="partner-activity-strip" aria-label="写作与审校后台进度" hidden></section>
  <div id="agentChatFeed" class="agent-chat-feed" role="log" aria-label="AI 创作对话与运行记录" aria-live="polite" aria-relevant="additions text"></div>
  <section class="agent-chat-history" aria-label="历史对话" hidden><div class="agent-chat-history-head"><strong>历史对话</strong><div class="agent-chat-history-head-ops"><button type="button" class="partner-mini-btn" data-chat-history-new>+ 新建</button>${button('close','关闭历史对话','data-chat-history-close')}</div></div><div class="agent-chat-history-list"></div></section>
  <form id="agentChatForm" class="agent-chat-composer">
   <div class="agent-chat-materials" hidden><span>参考范围</span><strong>作品资料</strong><span id="agentChatReferenceCount"></span></div>
   <div id="agentChatReferences" class="agent-chat-references"></div>
   <div id="agentChatMentions" class="studio-mention-chips" aria-label="已提及的作品资料"></div>
   <p id="agentChatNotice" class="agent-chat-notice" role="status"></p>
   <div class="partner-composer-capsule">
    <div class="partner-capsule-top agent-chat-context">
     <div class="partner-capsule-chips">
      <label class="partner-ctx-chip" id="partnerChapterChip" title="可额外带入当前章节正文"><input id="agentChatIncludeChapter" type="checkbox" checked><span id="agentChatChapter">当前章节</span></label>
      <span class="partner-ctx-chip is-sel" id="agentChatLiveSelChip" hidden><button type="button" class="partner-sel-label" data-chat-sel-lock title="已检测到正文划选，发送时自动只改此段"></button><button type="button" class="partner-sel-dismiss" data-chat-sel-dismiss title="本次不附带当前选区" aria-label="忽略选区">×</button></span>
     </div>
     <div class="partner-mode-seg" id="agentChatModeSegment" role="group" aria-label="AI 助手执行模式">
      <button type="button" data-partner-exec-mode="consult" aria-pressed="false" title="问：只读全书检索与分析，绝不改动任何稿件">问</button>
      <button type="button" data-partner-exec-mode="propose" aria-pressed="true" title="改（默认）：全项目权限，先出修改前后对比卡片供你确认">改</button>
      <button type="button" data-partner-exec-mode="agent" aria-pressed="false" title="执行：低中风险自动落盘（支持一键撤销），高风险仍需确认">执行</button>
     </div>
    </div>
    <textarea id="agentChatInput" aria-label="给 AI 助手的消息" maxlength="6000" placeholder="交代任务：改正文、调大纲、建设定卡（先出对比卡片确认）…" rows="2"></textarea>
    <div class="partner-composer-bar" id="partnerComposerBar">
     <div class="partner-composer-left">
      <select id="agentChatModelSelect" class="partner-model-select" aria-label="切换 AI 助手模型" title="${automaticModelHint}" aria-description="${automaticModelHint}"><option value="">${automaticModelLabel}</option></select>
      <button type="button" class="partner-chip-toggle" id="agentChatThinkingToggle" aria-pressed="true" title="开启或关闭深度思考过程">思考</button>
      <div class="partner-capsule-tools">
       <button type="button" class="partner-ctx-tool" data-chat-mention title="输入 @ 引用人物、设定、伏笔或章节">@</button>
       <button type="button" class="partner-ctx-tool" data-chat-presets title="打开快捷写作指令库">指令</button>
       <button type="button" class="partner-ctx-tool" data-chat-quote title="引用所选正文">${icon('quote')}</button>
       <button type="button" class="partner-ctx-tool" data-chat-ctx-chip title="查看 7 层上下文与全项目权限">${icon('eye')}</button>
      </div>
     </div>
     <div class="partner-composer-right">
      <button class="agent-chat-send" id="agentChatSend" type="submit" title="发送消息" aria-label="发送消息">${icon('send')}</button>
     </div>
    </div>
   </div>
   <div class="partner-status-micro"><span id="agentChatSaveState" class="agent-chat-save-state">正在连接本机…</span></div>
  </form>`;
 const $=selector=>host.querySelector(selector),feed=$('#agentChatFeed'),input=$('#agentChatInput'),traceDock=$('#agentChatLiveTrace'),activityStrip=$('#agentChatActivityStrip');
 let observed='',observedScope=null,epoch=0,sessionEpoch=0,session=null,sessions=[],messages=[],activeRun=null,settings=null,contextSummary=null;
 let timer=null,loading=false,sessionsLoadedForScope=false,sendOperation=null,actionOperation=null,creating=false,polling=false,bundleRevision=0;
 let references=[],draftRevision=0,pendingSend=null,pendingCreation=null,historyOpen=false,messageSignature='',notice='',loadError='',disclosureState=new Map();
 const readOnlyPrefs=()=>({model_connection_id:'',thinking_enabled:true,execution_mode:'consult',updated_at:''});
 let partnerPrefs=readOnlyPrefs(),prefsOperation=null,prefsReadOnly=false,partnerModels=[],partnerCapabilities=[],partnerHasNamedConnections=false,partnerModeExplicit=null,partnerStream=null;
 let partnerProposals=[],partnerTransactions=[],partnerTurnMeta={},partnerAntiSpoiler={active:false,label:''},pendingAuditContext=null,ctxPreviewOpen=false,moreMenuOpen=false,activityStripExpanded=false,finalizing=false;
 let expandedProposalDiffs=new Set(),expandedBatchGroups=new Set(),autoSelDismissedKey='',lastFocusChapterId='',feedHadVisibleHeight=false;
 let studioActivities=[],studioActivitySeq=0,studioActivityTimer=null,activityStripSig='';
 const writingTasks=new Map(),actionErrors=new Map(),messageTraceLinks=new Map();

 /* ========== AI 实时运行过程与思考流订阅器（统一汇入灵感助手，兼顾开书弹窗） ========== */


 function renderTraceDock(){
  if(!traceDock)return;
  const all=traceHub.getTraces();
  if(!all.length){traceDock.hidden=true;traceDock.innerHTML='';return}
  const activeStudio=all.find(t=>t.status==='running'&&t.channel!=='chat')||null;
  const activeAny=all.find(t=>t.status==='running')||null;
  // 在创作台编辑页：所有 AI 运行过程、思考流与审校结果直接呈现在本窗口 #agentChatFeed 内，
  // 不再画顶部跳转条，也不再把作者切到其他窗口。
  if(typeof view!=='undefined'&&view==='editor'){
   traceDock.hidden=true;traceDock.innerHTML='';return;
  }
  // 非编辑页（如开书工坊/规划页）：若仅有一条正在灵感助手气泡内直播的 chat 任务且无其他记录，不在顶部重复画第二张卡
  if(activeAny&&activeAny.channel==='chat'&&running()&&all.length===1){
   traceDock.hidden=true;traceDock.innerHTML='';return;
  }
  const primary=activeStudio||all.find(t=>t.channel!=='chat')||all[0];
  if(!primary){traceDock.hidden=true;traceDock.innerHTML='';return}
  traceDock.hidden=false;
  const isRun=primary.status==='running';
  const expanded=traceHub.isDockExpanded();
  const showHistory=traceHub.isHistoryExpanded();
  // 进度会不断更新。保留同一条记录的展开按钮，切换任务或清空记录时立即重绘。
  if(authorDeferControlRefresh(traceDock,renderTraceDock,button=>
   button.matches('[data-trace-toggle-dock]')&&button.getAttribute('aria-expanded')===String(expanded)&&
   button.querySelector('[data-trace-elapsed]')?.dataset.traceElapsed===String(primary.id)))return;
  const statusIcon=isRun?'⚡':primary.status==='success'?'✓':primary.status==='canceled'?'■':'!';
  const cleanTitle=String(primary.title||primary.role_label||'AI 运行')
   .replace(/\s*[（(]\s*editorial_audit\s*[)）]/gi,' · 审校')
   .replace(/\s*[（(]\s*[a-z0-9_.-]+\s*[)）]/gi,'')
   .trim()||'AI 运行';
  const thoughtBrief=primary.thinking_chars>0?` · 思考 ${primary.thinking_chars} 字`:(primary.reasoning_tokens>0?` · 推理 ${primary.reasoning_tokens} tok`:'');
  const prevScrolls=new Map();
  traceDock.querySelectorAll('[data-trace-scroll]').forEach(el=>{
   const atBottom=el.scrollHeight-el.scrollTop-el.clientHeight<24;
   prevScrolls.set(el.dataset.traceScroll,{top:el.scrollTop,atBottom});
  });
  traceDock.innerHTML=`<div class="agent-chat-trace-bar ${isRun?'is-running':''}">
   <button type="button" class="agent-chat-trace-summary-btn" data-trace-toggle-dock aria-expanded="${expanded}">
    <span class="agent-chat-trace-badge is-${esc(primary.status)}">${statusIcon}</span>
    <span class="agent-chat-trace-summary-text">${isRun?'AI 运行中':'AI 实况'} · <strong>${esc(cleanTitle)}</strong> · ${esc(primary.returned_model||primary.model||'模型')}${esc(thoughtBrief)}</span>
    <span class="agent-chat-trace-summary-time" data-trace-elapsed="${esc(primary.id)}">${esc(traceHub.fmtSec(traceHub.liveElapsed(primary)))}</span>
    <span class="agent-chat-trace-caret" aria-hidden="true">${expanded?'▴':'▾'}</span>
   </button>
   <div class="agent-chat-trace-bar-actions">
    ${all.length>1?`<button type="button" class="agent-chat-trace-mini-btn" data-trace-toggle-history aria-expanded="${showHistory}" title="展开或收起全部最近 AI 运行与思考记录">记录(${all.length})</button>`:''}
    ${!isRun?`<button type="button" class="agent-chat-trace-mini-btn" data-trace-clear title="清空已完成的运行实况记录">清空</button>`:''}
   </div>
  </div>
  ${expanded?`<div class="agent-chat-trace-panel">${traceHub.renderTraceCard(primary,{compact:true})}</div>`:''}
  ${showHistory?`<div class="agent-chat-trace-history">${all.slice(0,15).map(item=>traceHub.renderTraceCard(item,{compact:true})).join('')}</div>`:''}`;
  traceDock.querySelector('[data-trace-toggle-dock]')?.addEventListener('click',()=>traceHub.setDockExpanded(!expanded));
  traceDock.querySelector('[data-trace-toggle-history]')?.addEventListener('click',()=>traceHub.setHistoryExpanded(!showHistory));
  traceDock.querySelector('[data-trace-clear]')?.addEventListener('click',()=>traceHub.clearFinished());
  traceHub.bindThoughtToggles(traceDock);
  traceDock.querySelectorAll('[data-trace-scroll]').forEach(el=>{
   const prev=prevScrolls.get(el.dataset.traceScroll);
   if(prev&&!prev.atBottom)el.scrollTop=prev.top;
   else el.scrollTop=el.scrollHeight;
  });
 }

 function traceForAssistantMessage(message,index){
  if(!message||message.role!=='assistant')return null;
  const chatTraces=traceHub.getChatTraces().filter(t=>t.status!=='running');
  if(!chatTraces.length)return null;
  if(messageTraceLinks.has(message.id)){
   const linkedId=messageTraceLinks.get(message.id);
   return chatTraces.find(t=>t.id===linkedId)||null;
  }
  const msgMs=Date.parse(message.created_at||'');
  if(!Number.isFinite(msgMs))return null;
  const used=new Set(messageTraceLinks.values());
  let best=null,bestDiff=120_000;
  for(const item of chatTraces){
   if(used.has(item.id))continue;
   const tMs=Date.parse(item.updated_at||item.started_at||'');
   if(!Number.isFinite(tMs))continue;
   const diff=Math.abs(msgMs-tMs);
   if(diff<bestDiff){bestDiff=diff;best=item}
  }
  if(best){messageTraceLinks.set(message.id,best.id);return best}
  return null;
 }
 const starters=[
  {id:'idea',label:'构思灵感',prompt:'我想构思一个故事。请结合已有作品资料，先给我三个有区别的故事方向，分别说清主角、核心冲突和独特看点，再和我一起打磨。'},
  {id:'character',label:'打磨人物',prompt:'我想把人物写得更鲜活。请结合已有设定，和我讨论人物的欲望、弱点、秘密和改变；资料没有明确的地方先问我。'},
  {id:'plot',label:'讨论情节',prompt:'我想讨论接下来的情节。请根据作品资料给我三个不同走向，比较人物动机、冲突和代价，先讨论，不直接改正文。'}
 ];
 const writingLabels={awaiting_authorization:'等待启动',awaiting_job:'正在执行',awaiting_adoption:'正文候选待采纳',
  awaiting_memory:'等待章后确认',awaiting_plan_confirmation:'本阶段候选待确认',awaiting_plan_application:'完整规划待采用',
  requires_action:'需要处理',review_ready:'记忆与审稿已就绪',canceled:'已停止',restored:'历史记录',unknown:'任务结果尚未确认'};
 const taskTypes={plan:'全书规划',continue:'续写正文',polish:'整章修订',inspect:'章后检查'};
 const planStages={overview:'故事总纲',volumes:'分卷规划',chapters:'章节规划',scenes:'场景规划'};
 const stepLabels={pending:'尚未开始',queued:'排队中',running:'正在生成',success:'生成完成',complete:'候选待确认',
  confirmed:'作者已确认',failed:'执行未完成',canceled:'已停止',cancelled:'已停止',interrupted:'执行中断',unknown:'结果待核对'};
 const terminal=new Set(['success','failed','canceled','cancelled','interrupted','unknown','complete','completed']);
 const legacyRunActive=()=>Boolean(activeRun&&!terminal.has(activeRun.status));
 const running=()=>Boolean(partnerStream)||legacyRunActive();
 const currentExecMode=()=>!prefsOperation&&['consult','propose','agent'].includes(partnerPrefs.execution_mode)?partnerPrefs.execution_mode:'consult';
 const usePartnerEngine=()=>partnerModeExplicit==='partner'||(partnerModeExplicit===null&&(partnerHasNamedConnections||partnerModels.length>0||Boolean(partnerPrefs.model_connection_id)))||Boolean(pendingAuditContext);
 const getCenterFocus=()=>{
  try{
   const info=globalThis.MoyuStudioCenter?.getFocusInfo?.();
   if(info&&info.kind)return info;
  }catch{}
  if(typeof view!=='undefined'&&view!=='editor'){
   const viewMap={world:{kind:'world',id:'',title:'设定库',label:'世界观与设定库'},blueprint:{kind:'book_master',id:'master',title:'创作规划',label:'全书总纲与规划'},plot:{kind:'plot',id:'',title:'伏笔时间线',label:'伏笔与时间线'},dashboard:{kind:'dashboard',id:'',title:'作品总览',label:'作品总览'}};
   if(viewMap[view])return viewMap[view];
  }
  const c=chapter();
  return {kind:'chapter',id:c?.id||'',title:c?.title||'当前章节',label:c?`正文 · ${c.title}`:'正文'};
 };
 function autoGrowInput(){
  if(!input)return;
  input.style.height='auto';
  const next=Math.max(42,Math.min(128,input.scrollHeight||42));
  input.style.height=next+'px';
 }
 async function partnerRequest(path,options={},captured=capture()){
  const response=await fetch('/api/studio/partner'+path,{...options,headers:{'Content-Type':'application/json',
   'X-Moyu-Project':captured.project,'X-Moyu-Branch':captured.branch,...options.headers}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok){
   const error=new Error(data?.error||`请求失败（${response.status}）`);
   error.responseStatus=response.status;
   if(path==='/prefs'&&response.status===409)error.currentPrefs=data.prefs;
   throw error;
  }
  return data;
 }
 function renderAntiSpoilerBadge(){
  const badge=$('#partnerAntiSpoilerBadge');
  if(!badge)return;
  const focus=getCenterFocus();
  const active=Boolean(usePartnerEngine()&&partnerAntiSpoiler.active&&focus.kind==='chapter');
  badge.hidden=!active;
  if(!active){badge.textContent='';badge.removeAttribute('title');return}
  const msg=String(partnerAntiSpoiler.label||'').trim()||'已开防剧透：护航下章边界与已封存卷末高潮';
  badge.textContent=`🛡️ ${msg}`;
  badge.title=msg;
 }
 function updateFocusPill(){
  const f=getCenterFocus();
  const auditBtn=$('[data-chat-audit-chapter]');
  if(auditBtn){
   const canAudit=typeof view!=='undefined'&&view==='editor'&&f.kind==='chapter'&&Boolean(chapter());
   auditBtn.hidden=!canAudit;
   auditBtn.disabled=!backendOnline||!canAudit;
  }
  const chip=$('#partnerChapterChip');
  const labelSpan=$('#agentChatChapter');
  const chk=$('#agentChatIncludeChapter');
  if(chip&&labelSpan&&chk){
   const c=chapter();
   chk.hidden=false;
   if(f.kind==='chapter'){
    const shown=c?(globalThis.MoyuStudioCenter?.displayChapterTitle?.(c)||c.title):'';
    labelSpan.textContent=shown?(shown.length>12?shown.slice(0,12)+'…':shown):'无章节';
    chip.title=shown?`勾选后对话附带《${shown}》正文`:'当前没有章节';
   }else{
    const short=f.title||f.label||'全书';
    labelSpan.textContent=short.length>10?short.slice(0,10)+'…':short;
    chip.title=`当前焦点：${f.label||short}（勾选可同时附带当前章节正文）`;
   }
  }
  renderAntiSpoilerBadge();
 }
 function renderPartnerComposerControls(){
  const prefsLocked=!backendOnline||!!session?.restored_read_only||!!prefsOperation||!!sendOperation;
  const sel=$('#agentChatModelSelect');
  if(sel){
   // 未指定时由服务在发送时解析分工。列表首项不一定是实际使用的模型。
   sel.title=partnerPrefs.model_connection_id?'快捷切换 AI 助手模型':automaticModelHint;
   sel.setAttribute('aria-description',sel.title);
   const opts=[`<option value="">${automaticModelLabel}</option>`,...partnerModels.map(m=>`<option value="${esc(m.id)}">${esc(m.label||m.model||m.id)}</option>`)].join('');
   if(sel.innerHTML!==opts)sel.innerHTML=opts;
   sel.value=partnerPrefs.model_connection_id||'';
   sel.disabled=prefsLocked;
  }
  const thinkBtn=$('#agentChatThinkingToggle');
  if(thinkBtn){
   thinkBtn.setAttribute('aria-pressed',String(partnerPrefs.thinking_enabled!==false));
   thinkBtn.disabled=prefsLocked;
  }
  const mode=currentExecMode();
  host.querySelectorAll('[data-partner-exec-mode]').forEach(btn=>{
   const active=btn.dataset.partnerExecMode===mode;
   btn.setAttribute('aria-pressed',String(active));
   btn.classList.toggle('is-active',active);
   btn.disabled=prefsLocked;
  });
  const finBtn=$('[data-chat-finalize]');
  if(finBtn){
   finBtn.hidden=!messages.length||!!session?.restored_read_only;
   finBtn.disabled=prefsLocked||finalizing||!!running()||!messages.length;
  }
  const ctxBtn=$('[data-chat-ctx-preview]');
  if(ctxBtn)ctxBtn.disabled=!backendOnline;
  const ctxChip=$('[data-chat-ctx-chip]');
  if(ctxChip)ctxChip.disabled=!backendOnline;
 }
 // 偏好属于作品和分支。切换会话仍共享设置，离开再返回同一本书也要丢弃旧请求。
 async function syncPartnerPrefs(patch=null){
  if(!backendOnline||!scope().project||prefsOperation?.saving)return;
  const captured=capture(),operation={saving:!!patch};
  const active=()=>prefsOperation===operation&&captured.epoch===epoch&&scopeKey(captured)===scopeKey();
  prefsOperation=operation;updateControls();
  try{
   const options={signal:AbortSignal.timeout(15000)};
   if(patch)Object.assign(options,{method:'POST',body:JSON.stringify({...patch,expected_updated_at:partnerPrefs.updated_at})});
   const data=await partnerRequest('/prefs',options,captured);
   if(!active())return;
   if(!data.prefs||!['consult','propose','agent'].includes(data.prefs.execution_mode)||
    (patch&&Object.keys(patch).some(key=>patch[key]!==data.prefs[key])))throw new Error('本机未确认设置');
   // 其他字段的保存回执不能重新开启刚因失败而暂停的自动执行。
   if(patch&&!patch.execution_mode&&partnerPrefs.execution_mode!==data.prefs.execution_mode)prefsReadOnly=true;
   partnerPrefs={...readOnlyPrefs(),...data.prefs};
   partnerModels=Array.isArray(data.models)?data.models:[];
   partnerCapabilities=Array.isArray(data.capabilities)?data.capabilities:[];
   partnerHasNamedConnections=Boolean(data.has_named_connections);
   if(patch?.execution_mode)prefsReadOnly=false;
   if(prefsReadOnly)partnerPrefs.execution_mode='consult';
   if(patch?.execution_mode||patch?.model_connection_id||partnerPrefs.execution_mode==='consult')partnerModeExplicit='partner';
   if(patch?.execution_mode){
    const modeToast={consult:'已切至「问」只读咨询模式（不修改稿件）',propose:'已切至「改」提案审阅模式（先出对比卡片确认）',agent:'已切至「执行」自动写入模式（支持撤销）'};
    toast(modeToast[patch.execution_mode]);
   }
  }catch(error){
   if(!active())return;
   if(error?.currentPrefs){
    partnerPrefs={...readOnlyPrefs(),...error.currentPrefs,execution_mode:'consult'};
    prefsReadOnly=true;partnerModeExplicit='partner';
    toast('本书助手设置已有变化，未覆盖较新的设置。本次保持只读，请核对后重新选择。');
   }else if(!patch||patch.execution_mode){
    partnerPrefs=patch?{...partnerPrefs,execution_mode:'consult'}:readOnlyPrefs();
    prefsReadOnly=true;partnerModeExplicit='partner';
    toast((patch?'模式未能保存':'未能读取本书的助手设置')+'，本次已切到只读咨询，请重新选择模式。');
   }else toast('助手设置未能保存，已保留原设置。请重试。');
  }finally{
   if(active()){prefsOperation=null;updateControls()}
  }
 }
 // 发起新查询或写入成功后，迟到的旧列表不能把已处理的提案与撤销入口还原。
 let proposalReadSequence=0;
 let unverifiedPartnerChange=null;
 async function loadPartnerProposals(sid,{preserveTurnId='',signal}={}){
  const sequence=++proposalReadSequence;
  if(!backendOnline||!sid){partnerProposals=[];partnerTransactions=[];partnerTurnMeta={};partnerAntiSpoiler={active:false,label:''};renderAntiSpoilerBadge();return}
  const captured=capture();
  try{
   const data=await partnerRequest('/proposals?session_id='+encodeURIComponent(sid),{signal},captured);
   if(sequence!==proposalReadSequence||!current(captured)||captured.sessionId!==sid||captured.bundleRevision!==bundleRevision)return;
   if(data?.ok!==true||!Array.isArray(data.proposals)||!Array.isArray(data.transactions))return;
   const remoteProps=data.proposals;
   // A read between tool steps may contain only the first card of this turn.
   const received=new Set(remoteProps.map(p=>p.id));
   const localKeep=preserveTurnId?partnerProposals.filter(p=>p.turn_id===preserveTurnId&&!received.has(p.id)):[];
   partnerProposals=[...remoteProps,...localKeep];
   partnerTransactions=data.transactions;
   if(unverifiedPartnerChange&&current(unverifiedPartnerChange))unverifiedPartnerChange=null;
   const remoteMeta=data.turn_meta&&typeof data.turn_meta==='object'?data.turn_meta:{};
   if(preserveTurnId&&!remoteMeta[preserveTurnId]&&partnerTurnMeta[preserveTurnId]){
    partnerTurnMeta={...remoteMeta,[preserveTurnId]:partnerTurnMeta[preserveTurnId]};
   }else{
    partnerTurnMeta=remoteMeta;
   }
   renderMessages();
  }catch{}
 }
 async function jumpToPartnerTarget(jump){
  if(!jump||typeof jump!=='object')return;
  const captured=capture(),mayEnter=authorBeginNavigation(()=>current(captured));
  if(!await mayEnter('editor'))return;
  if(jump.kind==='chapter'&&jump.chapterId){globalThis.MoyuStudioCenter?.openChapter?.(jump.chapterId);return}
  if(jump.kind==='volume'&&jump.id){void globalThis.MoyuStudioCenter?.openTarget?.({kind:'volume',id:jump.id});return}
  if(jump.kind==='stage'&&jump.stageId){void globalThis.MoyuStudioCenter?.openTarget?.({kind:'stage',volumeId:jump.volumeId||'',stageId:jump.stageId});return}
  if(jump.kind==='chapter_plan'&&jump.planId){void globalThis.MoyuStudioCenter?.openTarget?.({kind:'chapter_plan',volumeId:jump.volumeId||'',planId:jump.planId});return}
  if(jump.kind==='record'&&jump.recordId){void globalThis.MoyuStudioCenter?.openTarget?.({kind:'record',recordId:jump.recordId});return}
 }
 function processBarMarkup(reasoning,events,{streaming=false,open=false}={}){
  const list=Array.isArray(events)?events:[];
  const hasThought=Boolean(reasoning&&String(reasoning).trim());
  if(!hasThought&&!list.length)return '';
  const runningEv=list.find(e=>e.running);
  const okCnt=list.filter(e=>!e.running&&e.ok!==false).length;
  const errCnt=list.filter(e=>!e.running&&e.ok===false).length;
  const thoughtChars=hasThought?Array.from(String(reasoning)).length:0;
  let headText='';
  if(streaming){
   if(runningEv)headText=`正在${runningEv.label||runningEv.name}…`;
   else if(hasThought)headText=`思考中（${thoughtChars.toLocaleString()} 字）…`;
   else headText=`已调用 ${list.length} 项工具…`;
  }else{
   const bits=[];
   if(list.length){
    const execCnt=list.filter(e=>e.executed).length;
    if(execCnt)bits.push(`已执行 ${execCnt} 项操作`);
    else bits.push(`已查阅 ${okCnt||list.length} 项资料`);
    if(errCnt)bits.push(`${errCnt} 项重试`);
   }
   if(thoughtChars)bits.push(`思考 ${thoughtChars.toLocaleString()} 字`);
   headText=bits.join(' · ')||'思考与工具过程';
  }
  const stepsHtml=list.length?`<ul class="partner-process-steps">${list.map(ev=>{
   const stCls=ev.running?'is-running':ev.ok===false?'is-err':'is-ok';
   const glyph=ev.running?'<span class="partner-tool-dot" aria-hidden="true"></span>':(ev.ok===false?'✕':'✓');
   return `<li class="${stCls}"><span class="partner-step-ico">${glyph}</span><strong>${esc(ev.label||ev.name)}</strong><span>${esc(ev.summary||ev.args_preview||'处理中…')}</span>${ev.jump?`<button type="button" class="partner-tool-jump" data-partner-jump='${esc(JSON.stringify(ev.jump))}'>↗</button>`:''}</li>`;
  }).join('')}</ul>`:'';
  const thoughtHtml=hasThought?`<div class="partner-thought-body">${esc(reasoning)}</div>`:'';
  return `<details class="partner-process-bar ${streaming?'is-live':''}" ${open?'open':''}>
   <summary><span class="partner-process-dot ${streaming?'is-live':''}" aria-hidden="true">${streaming?'':'✓'}</span><span class="partner-process-title">${esc(headText)}</span><span class="partner-process-caret" aria-hidden="true">▾</span></summary>
   <div class="partner-process-body">${stepsHtml}${thoughtHtml}</div>
  </details>`;
 }
 function inPartnerBatch(prop){
  const txId=prop.tx_id||prop.result?.tx_id;
  return !!txId&&partnerTransactions.some(tx=>tx.id===txId&&tx.op_count>1);
 }
 // 批量写入先回传标题，稍后才读到完整记录。只补充时间等字段时保留正在按下的撤销按钮。
 function transactionLabels(tx){
  const names=Array.isArray(tx.ops)?tx.ops.map(op=>op.title||op.tool_name||''):[];
  const summary=names.slice(0,3).filter(Boolean).join('、')||tx.summary||'自动写入';
  return {names,summary};
 }
 function txBarMarkup(tx){
  if(!tx||!tx.id)return '';
  const rolled=tx.status==='rolled_back';
  const ops=Array.isArray(tx.ops)?tx.ops:[];
  const {summary}=transactionLabels(tx);
  const disabled=!!actionOperation||!!sendOperation||!!running()||!backendOnline||!!session?.restored_read_only;
  return `<section class="partner-tx-bar ${rolled?'is-rolled':''}" data-partner-tx="${esc(tx.id)}">
   <div class="partner-tx-info">
    <span class="partner-tx-badge">${rolled?'已撤销':'✓ 已执行'}</span>
    <span class="partner-tx-text">${rolled?`已恢复原状（共 ${tx.op_count||ops.length} 项）`:`${esc(summary)}（共 ${tx.op_count||ops.length} 项）`}</span>
   </div>
   ${rolled?'':`<button type="button" class="partner-undo-btn" data-partner-tx-rollback="${esc(tx.id)}" ${disabled?'disabled':''}>${icon('undo')}<span>${tx.op_count>1?'撤销整批':'撤销'}</span></button>`}
  </section>`;
 }
 // 精修回执中的 total_count 只计入送审的条目，原提案可能还有作者未采纳的改稿。
 function proseReceipt(row,original=row){
  if(row.kind!=='prose_edits'||!['applied','rolled_back'].includes(row.status))return null;
  const edits=original.payload?.edits,returned=row.payload?.edits,result=row.result,items=result?.results;
  const unknown={edits:[],label:'请核对正文'};
  if(!Array.isArray(edits)||!edits.length||!Array.isArray(returned)||returned.length!==edits.length||
   !Array.isArray(items)||!items.length||result.applied_count!==items.length||result.total_count!==items.length||
   !row.tx_id||row.tx_id!==result.tx_id||!result.chapter_id||result.chapter_id!==original.payload.chapter_id||
   result.chapter_id!==row.payload.chapter_id||row.session_id!==original.session_id)return unknown;
  const ids=new Set(),accepted=new Set();
  for(const [i,edit] of edits.entries()){
   const other=returned[i];
   if(typeof edit?.id!=='string'||!edit.id.trim()||ids.has(edit.id)||edit.id!==other?.id||
    edit.old_text!==other.old_text||edit.new_text!==other.new_text)return unknown;
   ids.add(edit.id);
  }
  for(const item of items){
   if(item?.applied!==true||!ids.has(item.id)||accepted.has(item.id))return unknown;
   accepted.add(item.id);
  }
  const label=row.status==='rolled_back'?'已撤销':'已写入';
  return {edits:edits.filter(edit=>accepted.has(edit.id)),label:`${label} ${accepted.size}/${edits.length} 处`};
 }
 function brokenProseCard(prop){
  if(prop?.kind!=='prose_edits'||!['pending','dismissed'].includes(prop.status||'pending'))return false;
  const edits=prop.payload?.edits,seen=new Set();
  if(!Array.isArray(edits)||!edits.length)return true;
  for(const edit of edits){
   if(typeof edit?.id!=='string'||!edit.id.trim()||seen.has(edit.id)||
    typeof edit.old_text!=='string'||!edit.old_text||typeof edit.new_text!=='string')return true;
   seen.add(edit.id);
  }
  return false;
 }
 function brokenProseMarkup(prop){
  const disabled=!!actionOperation||!!sendOperation||!!running()||!backendOnline||!!session?.restored_read_only;
  const action=prop.status==='dismissed'?'已放弃':
   `<button type="button" class="ghost-btn" data-partner-prop-dismiss="${esc(prop.id)}" ${disabled?'disabled':''}>放弃</button>`;
  return `<div class="partner-compact-prop-row" data-partner-proposal="${esc(prop.id)}">
   <span class="partner-compact-prop-main">改稿条目不完整，请重新生成。</span>
   <span class="partner-compact-prop-ops">${action}</span></div>`;
 }
 function proposalMarkup(prop,{hasBatchBar=false}={}){
  if(!prop||!prop.id)return '';
  if(brokenProseCard(prop))return brokenProseMarkup(prop);
  const st=prop.status||'pending';
  const payload=prop.payload||{};
  const isProse=prop.kind==='prose_edits';
  const diffs=Array.isArray(payload.diffs)?payload.diffs:[];
  const receipt=proseReceipt(prop);
  const edits=receipt?receipt.edits:Array.isArray(payload.edits)?payload.edits:[];
  const isHighRisk=(prop.risk_level||payload._risk_level)==='L3';
  const stLabel=receipt?receipt.label:st==='applied'?'✓ 已写入':st==='rolled_back'?'已撤销':st==='dismissed'?'已放弃':(isHighRisk?'高风险 · 待确认':'待确认');
  const stCls=receipt&&!edits.length?'is-pending':st==='applied'?'is-applied':st==='rolled_back'?'is-rolled':st==='dismissed'?'is-dismissed':(isHighRisk?'is-risk':'is-pending');
  const disabled=!!actionOperation||!!sendOperation||!!running()||!backendOnline||!!session?.restored_read_only;
  const expanded=expandedProposalDiffs.has(prop.id);
  const clip=(s,n)=>expanded||String(s||'').length<=n?String(s||''):String(s||'').slice(0,n)+'…';
  const hasLong=isProse
   ?(edits.length>3||edits.some(e=>String(e.old_text||'').length>110||String(e.new_text||'').length>130))
   :diffs.some(d=>String(d.before||'').length>120||String(d.after||'').length>160);
  const showEdits=expanded?edits:edits.slice(0,3);
  const bodyHtml=isProse
   ?`<ol class="partner-prose-preview-list">${showEdits.map((ed,i)=>`<li><div class="partner-prose-preview-reason"><strong>#${i+1}</strong><span>${esc(ed.reason||'局部精修')}</span></div><div class="partner-diff-before">${esc(clip(ed.old_text,110))}</div><div class="partner-diff-after">${esc(clip(ed.new_text,130))}</div></li>`).join('')}${!expanded&&edits.length>3?`<li class="partner-prose-more">另有 ${edits.length-3} 处改稿</li>`:''}</ol>`
   :`<div class="partner-diff-list">${diffs.map(d=>`<div class="partner-diff-row"><span class="partner-diff-field">${esc(d.label||d.field)}</span>${d.before?`<div class="partner-diff-before">${esc(clip(d.before,120))}</div>`:''}<div class="partner-diff-after">${esc(clip(d.after,160))}</div></div>`).join('')}</div>`;
  const expandBtn=hasLong?`<button type="button" class="partner-expand-link" data-partner-prop-expand="${esc(prop.id)}">${expanded?'收起详情':'展开全文对比'}</button>`:'';
  const txId=prop.tx_id||prop.result?.tx_id||'';
  const riskActionLabel=payload.action==='soft_delete'?'确认移入回收站':payload.action==='replace_body'?'确认覆盖整章':payload.action==='delete'?'确认删除':payload.action==='archive'?'确认归档':'确认高风险操作';
  const cardBtnCls=isHighRisk?'primary-btn is-risk-btn':(hasBatchBar?'ghost-btn':'primary-btn');
  const actionsHtml=st==='pending'
   ?(isProse
    ?`<div class="partner-prop-actions"><button type="button" class="${hasBatchBar?'ghost-btn':'primary-btn'}" data-partner-prop-review="${esc(prop.id)}" ${disabled?'disabled':''}>逐条审阅</button><button type="button" class="ghost-btn" data-partner-prop-apply="${esc(prop.id)}" ${disabled?'disabled':''}>写入本卡</button><button type="button" class="ghost-btn is-quiet" data-partner-prop-dismiss="${esc(prop.id)}" ${disabled?'disabled':''}>放弃</button></div>`
    :`<div class="partner-prop-actions"><button type="button" class="${cardBtnCls}" data-partner-prop-apply="${esc(prop.id)}" ${disabled?'disabled':''}>${isHighRisk?riskActionLabel:'✓ 确认写入'}</button><button type="button" class="ghost-btn is-quiet" data-partner-prop-dismiss="${esc(prop.id)}" ${disabled?'disabled':''}>放弃</button></div>`)
   :(st==='applied'&&txId&&(!receipt||edits.length)&&!inPartnerBatch(prop)
    ?`<div class="partner-prop-actions is-done-bar"><span class="partner-prop-done-hint">已写入项目</span><button type="button" class="partner-undo-btn" data-partner-prop-rollback="${esc(prop.id)}" ${disabled?'disabled':''}>${icon('undo')}<span>撤销</span></button></div>`
    :'');
  return `<section class="partner-proposal-card ${stCls}" data-partner-proposal="${esc(prop.id)}">
   <div class="partner-prop-head"><strong>${esc(receipt?'正文精修 · '+(payload.chapter_title||'当前章'):prop.title||'修改提案')}</strong><span class="partner-prop-status ${stCls}">${stLabel}</span></div>
   ${!receipt&&prop.summary?`<p class="partner-prop-summary">${esc(prop.summary)}</p>`:''}
   ${bodyHtml}
   ${expandBtn}
   ${actionsHtml}
  </section>`;
 }
 function compactProposalRowMarkup(prop){
  if(brokenProseCard(prop))return brokenProseMarkup(prop);
  const status=prop.status||'pending';
  const diffs=Array.isArray(prop?.payload?.diffs)?prop.payload.diffs:[];
  const firstDiff=diffs[0]||null;
  const beforeShort=firstDiff?.before?String(firstDiff.before).trim().slice(0,22):'';
  const afterShort=firstDiff?.after?String(firstDiff.after).trim().slice(0,26):'';
  const label=afterShort
   ?(beforeShort&&beforeShort!==afterShort?`${beforeShort} → ${afterShort}`:afterShort)
   :String(prop.title||prop.summary||'修改提案').slice(0,36);
  const receipt=proseReceipt(prop);
  const caption=receipt?receipt.label+' · '+(prop.payload?.chapter_title||'正文精修'):label;
  const stBadge=receipt?receipt.label:{pending:'待确认',applied:'已写入',dismissed:'已放弃',rolled_back:'已撤销'}[status]||status;
  const canAct=!session?.restored_read_only&&backendOnline&&!actionOperation&&!sendOperation&&!running();
  const busy=actionOperation?.actionId===prop.id;
  const ops=status==='pending'
   ?`<button type="button" class="partner-compact-btn is-ok" data-partner-prop-apply="${esc(prop.id)}" ${!canAct?'disabled':''}>${busy?'…':'写入'}</button><button type="button" class="partner-compact-btn" data-partner-prop-dismiss="${esc(prop.id)}" ${!canAct?'disabled':''}>放弃</button>`
   :(status==='applied'&&(!receipt||receipt.edits.length)&&!inPartnerBatch(prop)
    ?`<button type="button" class="partner-compact-btn" data-partner-prop-rollback="${esc(prop.id)}" ${!canAct?'disabled':''}>撤销</button>`
    :`<span class="partner-compact-st is-${esc(status)}">${esc(stBadge)}</span>`);
  return `<div class="partner-compact-prop-row is-${esc(status)}" data-partner-proposal="${esc(prop.id)}">
   <span class="partner-compact-prop-main" title="${esc(receipt?caption:prop.title||'')}${!receipt&&prop.summary?` · ${esc(prop.summary)}`:''}">${esc(caption)}</span>
   <span class="partner-compact-prop-ops">${ops}</span>
  </div>`;
 }
 function proposalsGroupMarkup(turnKey,msgProposals,{streaming=false}={}){
  if(!Array.isArray(msgProposals)||!msgProposals.length)return '';
  const pendingIds=msgProposals.filter(p=>p.status==='pending').map(p=>p.id);
  const batchableIds=msgProposals.filter(p=>p.status==='pending'&&p.risk_level!=='L3'&&!brokenProseCard(p)).map(p=>p.id);
  const hasBatch=batchableIds.length>=2;
  const canAct=!session?.restored_read_only&&backendOnline&&!actionOperation&&!sendOperation&&!running();
  // 4 项及以上批量提案默认折叠为紧凑汇总盒（顶置一键全部确认 + 每项单行速览），高风险 L3 提案强制单独确认不混入一键批量
  if(msgProposals.length>=4){
   const isExpanded=!streaming&&expandedBatchGroups.has(turnKey);
   const appliedCnt=msgProposals.filter(p=>p.status==='applied'&&proseReceipt(p)?.edits.length!==0).length;
   const statusTxt=streaming
    ?`正在准备批量修改提案（已就绪 ${msgProposals.length} 项）…`
    :(pendingIds.length
     ?`共 ${msgProposals.length} 项修改提案（${pendingIds.length} 项待确认${appliedCnt?` · ${appliedCnt} 项已写入`:''}）`
     :`共 ${msgProposals.length} 项修改提案（已全部处理）`);
   const batchBtn=(!streaming&&hasBatch)
    ?`<button type="button" class="primary-btn" data-partner-batch-apply='${esc(JSON.stringify(batchableIds))}' ${!canAct?'disabled':''}>✓ 全部确认写入（${batchableIds.length} 项）</button>`
    :'';
   const toggleBtn=!streaming
    ?`<button type="button" class="ghost-btn partner-batch-toggle" data-partner-batch-toggle="${esc(turnKey)}">${isExpanded?'收起为紧凑列表':`展开逐条对比（${msgProposals.length}）`}</button>`
    :'';
   const bodyHtml=isExpanded
    ?`<div class="partner-batch-cards">${msgProposals.map(p=>proposalMarkup(p,{hasBatchBar:hasBatch})).join('')}</div>`
    :`<div class="partner-compact-prop-list">${msgProposals.map(compactProposalRowMarkup).join('')}</div>`;
   return `<section class="partner-batch-box" data-partner-batch-group="${esc(turnKey)}">
    <header class="partner-batch-head">
     <strong>${esc(statusTxt)}</strong>
     <div class="partner-batch-head-ops">${batchBtn}${toggleBtn}</div>
    </header>
    ${bodyHtml}
   </section>`;
  }
  const batchBarHtml=(!streaming&&hasBatch)
   ?`<div class="partner-batch-bar"><button type="button" class="primary-btn" data-partner-batch-apply='${esc(JSON.stringify(batchableIds))}' ${!canAct?'disabled':''}>✓ 全部确认写入（${batchableIds.length} 项）</button></div>`
   :'';
  return msgProposals.map(p=>proposalMarkup(p,{hasBatchBar:hasBatch})).join('')+batchBarHtml;
 }
 // 书库取最近一段历史。仅当整段都是原消息从某轮提问开始的相同后缀，
 // 且最后一轮、任务与会话仍一致，才等正在操作本轮的作者松手。
 function waitForDisplayedTurn(fresh,turnId){
  const rows=fresh.messages,job=fresh.active_run;
  if(!session?.id||fresh.session?.id!==session.id||fresh.session.project_id!==session.project_id||
   fresh.session.branch_id!==session.branch_id||fresh.session.restored_read_only||session.restored_read_only||
   !job?.id||job.id!==activeRun?.id||job.status!=='success'||activeRun.status!==job.status||job.error!==activeRun.error)return null;
  if(!Array.isArray(rows)||rows.length>=messages.length||rows[0]?.role!=='user'||
   typeof rows[0].id!=='string'||!rows[0].id.endsWith('_user')||rows.at(-2)?.id!==turnId+'_user'||rows.at(-1)?.id!==turnId+'_assistant')return null;
  const start=messages.findIndex(m=>m.id===rows[0].id);
  if(start<=0||JSON.stringify(messages.slice(start))!==JSON.stringify(rows))return null;
  return authorWaitForControlRelease('[data-chat-message="'+CSS.escape(turnId+'_assistant')+'"]');
 }
 function scrollToSettledTurn(turnId){
  if(!feed)return;
  if(turnId){
   const assistantEl=feed.querySelector(`[data-chat-message="${CSS.escape(turnId+'_assistant')}"]`);
   const userEl=feed.querySelector(`[data-chat-message="${CSS.escape(turnId+'_user')}"]`);
   if(assistantEl&&feed.clientHeight>0&&assistantEl.offsetHeight>feed.clientHeight*0.82){
    const anchor=userEl||assistantEl;
    feed.scrollTop=Math.max(0,anchor.offsetTop-8);
    return;
   }
  }
  feed.scrollTop=feed.scrollHeight;
 }
 function friendlyModelName(raw){
  const s=String(raw||'').trim();
  if(!s)return '';
  const hit=partnerModels.find(m=>m.model===s||m.id===s||m.label===s);
  if(hit&&hit.label&&!/-stub|-mock|fixture/i.test(hit.label))return hit.label;
  if(/-stub|-mock|_stub|_mock|fixture|synthetic/i.test(s))return 'AI 助手模型';
  return s;
 }
 async function flushBeforePartnerWrite(){
  if(typeof syncTimer!=='undefined')clearTimeout(syncTimer);
  if(backendOnline&&typeof syncBackend==='function'){
   const ok=await syncBackend();
   if(!ok)throw new Error('当前正文草稿有未解决的同步提示，请先保存或合并后再确认写入');
  }
  if(typeof authorBlueprintDirty!=='undefined'&&authorBlueprintDirty&&typeof authorSaveBlueprint==='function'){
   const okBp=await authorSaveBlueprint();
   if(!okBp)throw new Error('当前创作规划存在未保存改动，请先保存后再确认写入');
  }
 }
 // 旧页面的回读可能在作品、目录或提案之间被浏览器取消。离页后不再由它发起下一轮请求。
 async function refreshPartnerWrite(captured,readable,{verify=false}={}){
  if(!readable())return;
  await globalThis.MoyuStudioCenter?.reloadAll?.();
  if(!readable()||!current(captured)||!session?.id)return;
  // 回执缺失时，等提案列表核对结束再开放旧卡和切换对话。已确认的操作仍可立即撤销。
  if(verify)await loadPartnerProposals(session.id,{signal:AbortSignal.timeout(30000)});
  else void loadPartnerProposals(session.id);
 }
 function reviewBlocksProposal(id){
  if(!globalThis.MoyuProseReview?.blocksProposal?.(id))return false;
  toast('这张提案正在逐条审阅。请先回到原章完成或放弃本次精修。',3500);
  return true;
 }
 // 只有书库确认了这张卡或这笔事务，才允许切换状态。回复断线时只刷新，不重发。
 async function requestPartnerChange(path,body,captured,readable,accepted){
  // 上次回执和列表都未能读取，旧卡仍显示原状态。再次操作只核对，不让它直接重发。
  if(unverifiedPartnerChange&&current(unverifiedPartnerChange)){
   notify('上次操作还需核对，本次只刷新提案和正文。请核对后再操作。');
   await refreshPartnerWrite(captured,readable,{verify:true});
   return null;
  }
  try{
   const signal=AbortSignal.timeout(30000);
   const data=await partnerRequest(path,{method:'POST',body:JSON.stringify(body),signal},captured);
   if(!signal.aborted&&data?.ok===true&&accepted(data))return data;
  }catch(error){
   if(error?.responseStatus>=400&&error.responseStatus<500)throw error;
  }
  if(!current(captured))return null;
  ++bundleRevision;
  unverifiedPartnerChange=captured;
  notify('未收到完整的操作确认，请核对正文和提案状态。没有重复提交。');
  await refreshPartnerWrite(captured,readable,{verify:true});
  return null;
 }
 function appliedProposal(row,prop,txId,already=false){
  if(!row||row.id!==prop.id||row.kind!==prop.kind||row.status!=='applied'||typeof txId!=='string'||!txId.trim()||
   row.tx_id!==txId||row.result?.tx_id!==txId)return false;
  const receipt=proseReceipt(row,prop);
  return !receipt||receipt.edits.length>0&&(already||receipt.edits.length===prop.payload.edits.length);
 }
 function confirmsProposal(data,prop,kind){
  const row=data.proposal;
  if(kind==='dismiss')return row?.id===prop.id&&row.status==='dismissed';
  if(kind==='apply'){
   const tx=data.already_applied===true?row?.tx_id:data.tx_id;
   return appliedProposal(row,prop,tx,data.already_applied===true)&&(data.tx_id===undefined||data.tx_id===tx);
  }
  if(kind!=='rollback')return false;
  if(data.already_rolled_back===true&&!row)return data.proposal_id===prop.id;
  const tx=prop.tx_id||prop.result?.tx_id;
  return row?.id===prop.id&&row.status==='rolled_back'&&typeof tx==='string'&&!!tx.trim()&&
   row.tx_id===tx&&data.tx_id===tx&&(data.rolled_back_ops===1||data.already_rolled_back===true);
 }
 async function handlePartnerProposalAction(propId,kind){
  const prop=partnerProposals.find(p=>p.id===propId)||partnerStream?.proposals?.find(p=>p.id===propId);
  if(!prop||actionOperation||sendOperation||running()||session?.restored_read_only||!backendOnline)return;
  if((prop.status||'pending')!==(kind==='rollback'?'applied':'pending'))return;
  if(kind==='review'){
   globalThis.MoyuProseReview?.open?.(prop);
   return;
  }
  if((kind==='apply'||kind==='dismiss')&&reviewBlocksProposal(propId))return;
  const captured=capture(),op={actionId:propId,proposalChange:true},readable=authorReadStillCurrent();
  actionOperation=op;renderMessages();
  try{
   if(kind==='apply'||kind==='rollback')await flushBeforePartnerWrite();
   if(!current(captured))return;
   const res=await requestPartnerChange(`/proposals/${encodeURIComponent(propId)}/${kind}`,{},captured,readable,
    data=>confirmsProposal(data,prop,kind));
   if(!res||!current(captured))return;
   ++bundleRevision;
   if(res.proposal){
    partnerProposals=partnerProposals.map(p=>p.id===propId?res.proposal:p);
    if(!partnerProposals.some(p=>p.id===propId))partnerProposals.push(res.proposal);
   }else if(kind==='rollback'&&res.already_rolled_back===true&&res.proposal_id===propId){
    // 另一窗口已撤销时书库只返回提案编号。后续补读失败也不能继续显示旧撤销按钮。
    partnerProposals=partnerProposals.map(p=>p.id===propId?{...p,status:'rolled_back'}:p);
   }
   if(kind==='apply'){
    notify('');
    const receipt=proseReceipt(res.proposal);
    toast(res.already_applied===true?`这张提案此前已处理${receipt?'，'+receipt.label:''}，此次未重复写入。`:`已确认写入：${prop.title}`);
    await refreshPartnerWrite(captured,readable);
   }else if(kind==='rollback'){
    notify('');
    toast(res.already_rolled_back===true?'这项改动此前已撤销。':proseReceipt(res.proposal)?.label||`已撤销写入：${prop.title}`);
    await refreshPartnerWrite(captured,readable);
   }else{
    toast('已放弃该修改提案');
   }
  }catch(err){if(current(captured))notify(publicError(err))}
  finally{if(actionOperation===op){actionOperation=null;renderMessages()}}
 }
 async function handlePartnerBatchApply(propIds){
  if(!Array.isArray(propIds)||!propIds.length||actionOperation||sendOperation||running()||session?.restored_read_only||!backendOnline)return;
  if(propIds.some(reviewBlocksProposal))return;
  const props=propIds.map(id=>partnerProposals.find(x=>x.id===id));
  if(props.some(p=>p?.status!=='pending'||!['L1','L2'].includes(p.risk_level))){notify('部分提案已变化或需单独确认，请刷新后核对。');return}
  const safeIds=props.map(p=>p.id);
  const captured=capture(),op={actionId:'batch_'+safeIds[0],proposalChange:true},readable=authorReadStillCurrent();
  actionOperation=op;renderMessages();
  try{
   await flushBeforePartnerWrite();
   if(!current(captured))return;
   const res=await requestPartnerChange('/proposals/batch-apply',{proposal_ids:safeIds},captured,readable,
    data=>data.applied_count===safeIds.length&&Array.isArray(data.proposals)&&data.proposals.length===safeIds.length&&
     data.proposals.every((row,i)=>appliedProposal(row,props[i],data.tx_id)));
   if(!res||!current(captured))return;
   ++bundleRevision;
   if(Array.isArray(res.proposals)){
    const byId=new Map(res.proposals.map(p=>[p.id,p]));
    partnerProposals=partnerProposals.map(p=>byId.get(p.id)||p);
    if(res.tx_id&&res.applied_count>1){
     const batch={id:res.tx_id,turn_id:res.proposals[0].turn_id,mode:'propose',status:'committed',
      op_count:res.applied_count,ops:res.proposals.map(p=>({title:p.title}))};
     partnerTransactions=[...partnerTransactions.filter(tx=>tx.id!==batch.id),batch];
    }
   }
   notify('');
   toast(`已批量确认写入 ${res.applied_count} 项改动（支持一键撤销）`);
   await refreshPartnerWrite(captured,readable);
  }catch(err){if(current(captured))notify(publicError(err))}
  finally{if(actionOperation===op){actionOperation=null;renderMessages()}}
 }
 async function handlePartnerTxRollback(txId){
  const tx=partnerTransactions.find(item=>item.id===txId);
  if(!tx||tx.status!=='committed'||actionOperation||sendOperation||running()||session?.restored_read_only||!backendOnline)return;
  const count=tx.op_count;
  if(!Number.isInteger(count)||count<1||tx.ops?.length!==count){
   notify('撤销记录不完整，请刷新后核对。');return;
  }
  if(count>1){
   const list=tx.ops.map((item,i)=>(i+1)+'．'+(item.title||item.tool_name||'项目改动')).join('\n');
   if(!window.confirm(`确认一起撤销这 ${count} 项改动吗？\n\n${list}\n\n取消将保留全部改动。`))return;
  }
  const captured=capture(),op={actionId:'tx_'+txId,proposalChange:true},readable=authorReadStillCurrent();
  actionOperation=op;renderMessages();
  try{
   await flushBeforePartnerWrite();
   if(!current(captured))return;
   const res=await requestPartnerChange(`/tx/${encodeURIComponent(txId)}/rollback`,{expected_op_count:count},captured,readable,
    data=>data.tx_id===txId&&(data.already_rolled_back===true||data.rolled_back_ops===count));
   if(!res||!current(captured))return;
   ++bundleRevision;
   partnerTransactions=partnerTransactions.map(t=>t.id===txId?{...t,status:'rolled_back'}:t);
   partnerProposals=partnerProposals.map(p=>(p.tx_id||p.result?.tx_id)===txId?{...p,status:'rolled_back'}:p);
   notify('');
   toast(res.already_rolled_back===true?'这批改动此前已撤销。':`已撤销 ${res.rolled_back_ops} 项改动`);
   await refreshPartnerWrite(captured,readable);
  }catch(err){if(current(captured))notify(publicError(err))}
  finally{if(actionOperation===op){actionOperation=null;renderMessages()}}
 }
 let ctxPreviewSeq=0;
 function stopPartnerStream(stream){
  if(stream.stopResult)return;
  // Capture the original IDs. A new chat gets a server-assigned session ID mid-stream.
  stream.stopResult=partnerRequest('/cancel-turn',{
   method:'POST',keepalive:true,signal:AbortSignal.timeout(5000),
   body:JSON.stringify({request_id:stream.requestId,session_id:stream.originalSessionId,before_headers:!stream.headersReceived})
  },stream.scope).then(result=>result?.request_id===stream.requestId&&
   result.session_id===stream.originalSessionId&&result.status==='signaled').catch(()=>false);
  stream.controller.abort();
 }
 function abortPartnerStream(){
  if(partnerStream){
   stopPartnerStream(partnerStream);
   partnerStream=null;
  }
 }
 async function toggleContextPreview(){
  const pop=$('#partnerCtxPopover');
  if(!pop)return;
  if(ctxPreviewOpen){ctxPreviewOpen=false;pop.hidden=true;return}
  const captured=captureTarget();
  ctxPreviewOpen=true;pop.hidden=false;
  const seq=++ctxPreviewSeq;
  pop.innerHTML='<div class="partner-ctx-loading">正在统计本轮 7 层上下文构成…</div>';
  try{
   const focus=getCenterFocus();
   const isChapterFocus=focus.kind==='chapter';
   const mentionRefs=(mentionController?.getMentions?.()||[]).map(m=>({kind:m.kind,id:m.id||'',name:m.title,snippet:m.snippet}));
   const data=await partnerRequest('/context-preview',{
    method:'POST',
    body:JSON.stringify({
     session_id:session?.id||'',
     focus,
     chapter_id:isChapterFocus?(chapter()?.id||''):'',
     include_chapter:isChapterFocus?$('#agentChatIncludeChapter').checked:false,
     execution_mode:currentExecMode(),
     mention_refs:mentionRefs,
     references,
     audit_context:pendingAuditContext||undefined
    })
   },captured);
   if(!ctxPreviewOpen||seq!==ctxPreviewSeq||!current(captured)||captured.target!==chatTargetVersion())return;
   const items=Array.isArray(data.summary_items)?data.summary_items:[];
   partnerAntiSpoiler={active:Boolean(data.anti_spoiler_active),label:String(data.anti_spoiler_label||'')};
   renderAntiSpoilerBadge();
   const spoilerNote=partnerAntiSpoiler.active
    ?`<div class="partner-ctx-spoiler" role="status">🛡️ ${esc(partnerAntiSpoiler.label||'已开防剧透护航')}</div>`
    :'';
   const caps=Array.isArray(data.capabilities)?data.capabilities:partnerCapabilities;
   const activeCnt=items.filter(it=>it.active!==false&&Number(it.chars||0)>0).length;
   const capsHtml=caps.length?`<div class="partner-ctx-caps"><strong>全项目读写权限说明</strong>${caps.map(g=>`<div class="partner-cap-group ${/高风险/.test(g.group)?'is-risk-cap':''}"><em>${esc(g.group)} · ${esc(g.scope)}</em><p>${esc((g.items||[]).join('、'))}</p></div>`).join('')}</div>`:'';
   pop.innerHTML=`<div class="partner-ctx-head"><strong>7 层上下文（${Number(data.total_chars||0).toLocaleString()} 字 · ${activeCnt}/${items.length} 层）</strong><button type="button" class="agent-chat-icon is-mini" data-close-ctx aria-label="关闭上下文预览">${icon('close')}</button></div>
    ${spoilerNote}
    <ul class="partner-ctx-list">${items.map(it=>{
     const isEmpty=it.active===false||Number(it.chars||0)<=0;
     return `<li class="${isEmpty?'is-empty':'is-active'}"><span class="partner-ctx-layer">${esc(it.layer)}</span><strong>${esc(it.label)}</strong><em>${Number(it.chars||0).toLocaleString()} 字</em></li>`;
    }).join('')}</ul>
    ${capsHtml}`;
   pop.querySelector('[data-close-ctx]')?.addEventListener('click',()=>{ctxPreviewOpen=false;pop.hidden=true});
  }catch(err){
   if(!ctxPreviewOpen||seq!==ctxPreviewSeq||!current(captured)||captured.target!==chatTargetVersion())return;
   pop.innerHTML=`<div class="partner-ctx-head"><strong>上下文预览失败</strong><button type="button" class="agent-chat-icon" data-close-ctx>${icon('close')}</button></div><p class="form-error">${esc(publicError(err))}</p>`;
   pop.querySelector('[data-close-ctx]')?.addEventListener('click',()=>{ctxPreviewOpen=false;pop.hidden=true});
  }
 }
 async function finalizeCurrentFocus(){
  if(finalizing||running()||prefsOperation||!backendOnline||session?.restored_read_only)return;
  finalizing=true;renderPartnerComposerControls();notify('');
  const captured=captureTarget();
  try{
   if(!await syncBackend())throw new Error('请先保存当前稿件后再定稿');
   if(!readyToSend(captured))return;
   const data=await partnerRequest('/finalize',{
    method:'POST',
    body:JSON.stringify({
     session_id:session?.id||'',
     focus:getCenterFocus(),
     chapter_id:chapter()?.id||'',
     model_connection_id:partnerPrefs.model_connection_id||''
    })
   },captured);
   if(!current(captured))return;
   ++bundleRevision;
   if(data.proposal){
    partnerProposals=[...partnerProposals.filter(p=>p.id!==data.proposal.id),data.proposal];
   }
   if(data.session_id){
    if(!session||session.id!==data.session_id){
     await loadSessions(false);
     await selectSession(data.session_id);
    }else{
     await refreshCurrentSession();
    }
   }
   toast('已按本轮讨论生成可视化定稿提案，请核对后确认写入');
  }catch(err){if(current(captured))notify(publicError(err))}
  finally{finalizing=false;renderPartnerComposerControls();renderMessages()}
 }
 function partnerAttachments(captured,refs,include){
  const chapterFocus=getCenterFocus().kind==='chapter';
  if(!refs.length&&chapterFocus&&hasLiveSelection()){
   const sel=savedSelection;
   refs.push({
    project_id:captured.project,branch_id:captured.branch,chapter_id:sel.chapter_id,
    range:{start:MoyuSync.codepointOffset(sel.body,sel.start),end:MoyuSync.codepointOffset(sel.body,sel.end),quote:sel.body.slice(sel.start,sel.end)},
    mode:'replace'
   });
  }
  const mentionRefs=(mentionController?.getMentions()||[]).map(m=>({kind:m.kind,id:m.id||'',name:m.title,snippet:m.snippet}));
  return {refs,include:chapterFocus&&include,mentionRefs,auditCtx:pendingAuditContext};
 }
 async function sendPartnerStream(content,captured,revision,{refs,include,mentionRefs,auditCtx}){
  const controller=new AbortController();
  const focus=getCenterFocus();
  const cid=focus.kind==='chapter'?(chapter()?.id||''):'';
  const execMode=currentExecMode();
  partnerStream={
   requestId:crypto.randomUUID(),originalSessionId:session?.id||'',headersReceived:false,stopResult:null,
   scope:{project:captured.project,branch:captured.branch},
   controller,turnId:'',userText:content,reasoning:'',reply:'',toolEvents:[],proposals:[],txOps:[],txId:'',
   model:'',focusLabel:focus.label||'正文',executionMode:execMode,thinkingOpen:false
  };
  let donePayload=null,paintTimer=null,reader=null;
  const commitStreamMessages=(streamObj,{fallbackText='',status='success'}={})=>{
   const tid=donePayload?.turn_id||streamObj.turnId||`local_${Date.now()}`;
   const uTxt=streamObj.userText||'';
   const rawRep=String(donePayload?.reply||streamObj.reply||'').trim();
   const hasSideOut=(streamObj.proposals?.length||0)>0||(streamObj.txOps?.length||0)>0;
   const aTxt=rawRep||(hasSideOut?(fallbackText||'已为你生成下方修改提案，请核对后确认写入。'):fallbackText);
   if(!uTxt&&!aTxt)return '';
   const uId=`${tid}_user`,aId=`${tid}_assistant`;
   // 使用本轮已入库的任务号和时间，后续回读同一轮时保留正在按下的按钮。
   // 旧服务、未完成的请求和其他轮次仍以回读结果为准。
   const record=donePayload?.turn_record;
   const confirmed=record&&status==='success'&&donePayload.status==='success'&&
    typeof streamObj.turnId==='string'&&streamObj.turnId&&donePayload.turn_id===streamObj.turnId&&
    captured.sessionId&&donePayload.session_id===captured.sessionId&&session?.id===captured.sessionId&&
    session.project_id===captured.project&&session.branch_id===captured.branch&&!session.restored_read_only&&
    captured.bundleRevision===bundleRevision&&!legacyRunActive()&&
    typeof record.job_id==='string'&&record.job_id.trim()&&typeof record.created_at==='string'&&
    Number.isFinite(Date.parse(record.created_at))&&!messages.some(m=>m.id===uId||m.id===aId);
   const nowIso=confirmed?record.created_at:new Date().toISOString();
   if(confirmed)activeRun={id:record.job_id,status,error:null};
   if(uTxt&&!messages.some(m=>m.id===uId)){
    messages=[...messages,{id:uId,role:'user',content:uTxt,created_at:nowIso,references:refs}];
   }
   if(aTxt&&!messages.some(m=>m.id===aId)){
    messages=[...messages,{id:aId,role:'assistant',content:aTxt,created_at:nowIso,status,actions:[]}];
   }
   if(tid&&!partnerTurnMeta[tid]&&(streamObj.reasoning||streamObj.toolEvents?.length)){
    partnerTurnMeta[tid]={
     reasoning:streamObj.reasoning||'',
     tool_events:streamObj.toolEvents||[],
     model:streamObj.model||'',
     execution_mode:streamObj.executionMode||execMode,
     tx_id:streamObj.txId||'',
     focus_label:streamObj.focusLabel||''
    };
   }
   return tid;
  };
  const myStream=partnerStream,readable=authorReadStillCurrent();
  renderMessages(true);
  try{
   const response=await fetch('/api/studio/partner/stream-turn',{
    method:'POST',
    signal:controller.signal,
    headers:{'Content-Type':'application/json','X-Moyu-Project':captured.project,'X-Moyu-Branch':captured.branch},
    body:JSON.stringify({
     session_id:myStream.originalSessionId,
     request_id:myStream.requestId,
     stop_on_disconnect:true,
     content,
     focus,
     chapter_id:cid,
     include_chapter:include,
     execution_mode:execMode,
     mention_refs:mentionRefs,
     references:refs,
     audit_context:(auditCtx&&(!auditCtx.chapter_id||auditCtx.chapter_id===cid))?auditCtx:undefined,
     model_connection_id:partnerPrefs.model_connection_id||'',
     thinking_enabled:partnerPrefs.thinking_enabled!==false
    })
   });
   myStream.headersReceived=true;
   controller.signal.throwIfAborted();
   if(!current(captured)||partnerStream!==myStream){stopPartnerStream(myStream);return}
   if(!response.ok){
    const errJson=await response.json().catch(()=>({}));
    throw new Error(errJson.error||`流式连接失败（${response.status}）`);
   }
   reader=response.body.getReader();
   const dec=new TextDecoder('utf-8');
   let buf='',curEvent='message';
   let lastPaint=0;
   const patchPartnerStreamInPlace=()=>{
    const liveEl=feed.querySelector('.agent-chat-message.is-streaming');
    if(!liveEl||!partnerStream)return false;
    const nearBottom=feed.scrollHeight-feed.scrollTop-feed.clientHeight<80;
    const bodyEl=liveEl.querySelector('.agent-chat-message-body.agent-chat-markdown');
    if(!bodyEl)return false;
    const procEl=liveEl.querySelector('.partner-process-bar');
    if((partnerStream.reasoning||(partnerStream.toolEvents&&partnerStream.toolEvents.length))&&!procEl)return false;
    if(partnerStream.reasoning&&!partnerStream.reply&&procEl){
     const nextProc=document.createElement('div');
     nextProc.innerHTML=processBarMarkup(partnerStream.reasoning,partnerStream.toolEvents,{streaming:true,open:partnerStream.thinkingOpen});
     const fresh=nextProc.firstElementChild;
     if(fresh)procEl.replaceWith(fresh);
    }else if(partnerStream.reply&&procEl&&partnerStream.thinkingOpen===false&&procEl.open){
     procEl.open=false;
    }
    const nextHtml=partnerStream.reply?markdown(partnerStream.reply):'<p class="partner-stream-wait">正在查阅资料并组织回复…</p>';
    if(bodyEl.innerHTML!==nextHtml)bodyEl.innerHTML=nextHtml;
    if(nearBottom)feed.scrollTop=feed.scrollHeight;
    return true;
   };
   const paint=(force=false)=>{
    if(force){
     if(paintTimer){clearTimeout(paintTimer);paintTimer=null}
     lastPaint=performance.now();
     renderMessages();
     return;
    }
    const nowMs=performance.now();
    const runPaint=()=>{
     lastPaint=performance.now();
     if(!patchPartnerStreamInPlace())renderMessages();
    };
    if(nowMs-lastPaint>=120){
     if(paintTimer){clearTimeout(paintTimer);paintTimer=null}
     runPaint();
    }else if(!paintTimer){
     paintTimer=setTimeout(()=>{
      paintTimer=null;
      if(partnerStream===myStream&&current(captured))runPaint();
     },Math.max(20,120-(nowMs-lastPaint)));
    }
   };
   const processBlock=block=>{
    let evName='message',dataLines=[];
    for(const line of block.split('\n')){
     if(line.startsWith('event:'))evName=line.slice(6).trim();
     else if(line.startsWith('data:'))dataLines.push(line.slice(5).trim());
    }
    if(!dataLines.length)return true;
    let payload={};
    try{payload=JSON.parse(dataLines.join('\n'))}catch{return true}
    if(!partnerStream||partnerStream!==myStream||!current(captured)){stopPartnerStream(myStream);return false}
    if(evName==='session'&&payload.session){
     myStream.sessionAccepted=true;
     // 流连接成功时，对话可能已在另一窗口删除。收到会话确认才清空本次输入。
     if(auditCtx===pendingAuditContext)pendingAuditContext=null;
     if(draftRevision===revision&&input.value.trim()===content){
      input.value='';autoGrowInput();references=[];mentionController?.clear();++draftRevision;renderReferences();rememberDraft();
     }
     const wasNew=!session,oldKey=draftKey();
     session=payload.session;captured.sessionId=session.id;windowDrafts.write(lastKey(),session.id);
     sessions=[session,...sessions.filter(r=>r.id!==session.id)];
     $('#agentChatTitle').textContent=session.title||'新对话';
     if(wasNew&&rememberDraft()&&oldKey!==draftKey())windowDrafts.discard(oldKey);
    }else if(evName==='meta'){
     partnerStream.turnId=payload.turn_id||'';
     partnerStream.model=payload.model||'';
     partnerStream.focusLabel=payload.focus_label||partnerStream.focusLabel;
     if('anti_spoiler_active' in payload){
      partnerAntiSpoiler={active:Boolean(payload.anti_spoiler_active),label:String(payload.anti_spoiler_label||'')};
     }
     renderAntiSpoilerBadge();
     paint(true);
    }else if(evName==='reasoning'){
     partnerStream.reasoning+=String(payload.delta||'');
     paint(false);
    }else if(evName==='tool_start'){
     partnerStream.toolEvents.push({...payload,running:true});
     paint(true);
    }else if(evName==='tool_end'){
     const idx=partnerStream.toolEvents.findIndex(e=>e.call_id===payload.call_id);
     if(idx>=0)partnerStream.toolEvents[idx]={...payload,running:false};
     else partnerStream.toolEvents.push({...payload,running:false});
     paint(true);
    }else if(evName==='token'){
     partnerStream.thinkingOpen=false;
     partnerStream.reply+=String(payload.delta||'');
     paint(false);
    }else if(evName==='proposal'&&payload.proposal){
     partnerStream.proposals.push(payload.proposal);
     partnerProposals=[...partnerProposals.filter(p=>p.id!==payload.proposal.id),payload.proposal];
     paint(true);
    }else if(evName==='tx_op'&&payload.op){
     partnerStream.txId=payload.tx_id||partnerStream.txId;
     partnerStream.txOps.push(payload.op);
     paint(true);
    }else if(evName==='error'){
     const errObj=new Error(payload.error||'流式生成发生错误');
     if(payload.turn_id&&!partnerStream.turnId)partnerStream.turnId=payload.turn_id;
     throw errObj;
    }else if(evName==='done'){
     donePayload=payload;
     partnerStream.thinkingOpen=false;
     if(payload.session){session=payload.session;captured.sessionId=session.id;windowDrafts.write(lastKey(),session.id);$('#agentChatTitle').textContent=session.title||'新对话'}
     if(Array.isArray(payload.proposals)){
      for(const pr of payload.proposals){
       partnerProposals=[...partnerProposals.filter(p=>p.id!==pr.id),pr];
      }
     }
     if(payload.transaction){
      partnerTransactions=[...partnerTransactions.filter(t=>t.id!==payload.transaction.id),payload.transaction];
     }
     if(payload.turn_id){
      partnerTurnMeta[payload.turn_id]={
       reasoning:payload.reasoning||partnerStream.reasoning,
       tool_events:payload.tool_events||partnerStream.toolEvents,
       model:payload.model||partnerStream.model,
       focus_label:partnerStream.focusLabel,
       execution_mode:payload.execution_mode||partnerStream.executionMode,
       tx_id:payload.tx_id||partnerStream.txId||''
      };
     }
     // The terminal receipt is authoritative even if the socket stays open.
     return false;
    }
    return true;
   };
   while(true){
    const {done,value}=await reader.read();
    controller.signal.throwIfAborted();
    if(!current(captured)||partnerStream!==myStream){
     if(!done)stopPartnerStream(myStream);
     break;
    }
    if(done){
     buf+=dec.decode();
     const tail=buf.trim();
     if(tail){processBlock(tail)}
     break;
    }
    buf+=dec.decode(value,{stream:true});
    const parts=buf.split(/\r?\n\r?\n/);
    buf=parts.pop()||'';
    let keepGoing=true;
    for(const block of parts){
     if(!processBlock(block)){keepGoing=false;break}
    }
    if(!keepGoing)break;
   }
   if(!current(captured)||partnerStream!==myStream)return;
   const hadAutoExec=Boolean(myStream.txId||myStream.txOps?.length);
   const finishedSessionId=session?.id||null;
   const eofWithoutDone=!donePayload;
   if(donePayload?.status==='failed')myStream.reply=donePayload.reply;
   const settledTurnId=commitStreamMessages(myStream,{
    fallbackText:eofWithoutDone?'连接提前结束，已保留目前已收到的内容与提案（如未完整可点重试）。':'',
    status:eofWithoutDone?'interrupted':(donePayload.status||'success')
   });
   if(eofWithoutDone)notify('流式连接提前结束，已尽量保留已收到内容并正在与本机对账。');
   if(paintTimer){clearTimeout(paintTimer);paintTimer=null}
   partnerStream=null;
   renderMessages(true);
   scrollToSettledTurn(settledTurnId);
   if(hadAutoExec&&readable()){
    void globalThis.MoyuStudioCenter?.reloadAll?.();
   }
   if(finishedSessionId&&readable()){
    const settledTop=feed.scrollTop;
    const [fresh]=await Promise.all([
     request('/sessions/'+encodeURIComponent(finishedSessionId),{},captured).catch(()=>null),
     loadPartnerProposals(finishedSessionId,{preserveTurnId:settledTurnId})
    ]);
    if(!readable()||!current(captured)||captured.bundleRevision!==bundleRevision)return;
    // 防止服务端尚未落盘或旧快照覆盖刚提交的本轮消息与提案
    const freshHasTurn=!settledTurnId||settledTurnId.startsWith('local_')||(Array.isArray(fresh?.messages)&&fresh.messages.some(m=>m.id===`${settledTurnId}_user`));
    if(fresh&&freshHasTurn){
     const displayed=messages,release=waitForDisplayedTurn(fresh,settledTurnId);
     if(release){
      await release;
      if(!readable()||!current(captured)||displayed!==messages||captured.bundleRevision!==bundleRevision)return;
     }
     // 长回复的提案常在底部。已经滚到提案时，回读不应把按钮移出指针下方。
     const follow=feed.scrollTop===settledTop;
     if(applyBundle(fresh,captured,{forceScroll:false})&&follow)scrollToSettledTurn(settledTurnId);
    }else if(feed.scrollTop===settledTop){
     // 提案读回已单独刷新。会话失败或缺少新一轮时，不重建按钮，也不抢回作者已滚动的位置。
     scrollToSettledTurn(settledTurnId);
    }
    void loadSessions(false);
   }
  }catch(err){
   if(!current(captured))return;
   const aborted=controller.signal.aborted||err?.name==='AbortError';
   const confirmed=aborted&&await myStream.stopResult;
   if(!current(captured)||partnerStream!==myStream)return;
   const errMsg=aborted?(confirmed?'已停止本次流式回复。本机已收到停止指令，请核对先前的改动。':
    '已停止接收，尚未确认后台状态，请核对本轮正文和提案。'):publicError(err);
   notify(errMsg);
   // 断流或报错时绝不静默蒸发已经收到的内容和提案：立刻落成可见轮次并与本机对账
   if(partnerStream&&partnerStream.controller===controller){
    const snap=partnerStream;
    const hadAny=Boolean(snap.reply?.trim()||snap.proposals?.length||snap.txOps?.length);
    const partialTurnId=(hadAny||snap.sessionAccepted)?commitStreamMessages(snap,{
     fallbackText:aborted?errMsg:`生成过程中断（${errMsg}），已为你保留前序收到的内容与提案。`,
     status:aborted?(confirmed?'canceled':'interrupted'):'failed'
    }):'';
    if(paintTimer){clearTimeout(paintTimer);paintTimer=null}
    partnerStream=null;
    renderMessages(true);
    if(partialTurnId)scrollToSettledTurn(partialTurnId);
    if(readable()&&(snap.txId||snap.txOps?.length||(aborted&&snap.executionMode==='agent'))){
     void globalThis.MoyuStudioCenter?.reloadAll?.();
    }
    const sid=session?.id||null;
    if(sid&&(hadAny||aborted)&&readable()){
     const displayed=messages;
     const proposalState=()=>JSON.stringify(partnerProposals.filter(p=>p.turn_id===partialTurnId));
     const previous=proposalState();
     const [fresh]=await Promise.all([
      request('/sessions/'+encodeURIComponent(sid),{},captured).catch(()=>null),
      loadPartnerProposals(sid,{preserveTurnId:partialTurnId})
     ]);
     const canRefresh=()=>readable()&&current(captured)&&displayed===messages&&!partnerStream&&
      !sendOperation&&!actionOperation&&captured.bundleRevision===bundleRevision;
     if(canRefresh()&&Array.isArray(fresh?.messages)&&(!partialTurnId||fresh.messages.some(m=>m.id===`${partialTurnId}_user`))){
      // A stop receipt may arrive while the author is pressing a proposal button.
      if(partialTurnId&&previous===proposalState()){
       const release=authorWaitForControlRelease('[data-chat-message="'+CSS.escape(partialTurnId+'_assistant')+'"]');
       if(release)await release;
      }
      if(canRefresh())applyBundle(fresh,captured,{forceScroll:false});
     }
    }
   }
  }finally{
   if(paintTimer)clearTimeout(paintTimer);
   if(reader)reader.cancel().catch(()=>{});
   if(partnerStream&&partnerStream.controller===controller){partnerStream=null;renderMessages(true)}
  }
 }
 function confirmChatRemoval(what){
  return window.confirm(`确认删除${what}？\n相关提案和撤销记录将一起移除，已写入的正文和设定保持不变。\n任务历史和先前的备份中仍可能有相关文字。`);
 }
 async function deleteTurnByMessage(messageId){
  if(!messageId||!backendOnline||!session||session.restored_read_only||running()||actionOperation||sendOperation)return;
  if(!confirmChatRemoval('这一轮提问和回复'))return;
  const turnId=String(messageId).replace(/_(user|assistant)$/,'');
  const captured=capture();
  try{
   const removed=await partnerRequest('/turns/'+encodeURIComponent(turnId),{method:'DELETE'},captured);
   if(!current(captured))return;
   if(removed.deleted_turn_id!==turnId||removed.session_id!==captured.sessionId)throw new Error('未能核对删除结果，请刷新对话记录');
   ++bundleRevision;
   partnerProposals=partnerProposals.filter(p=>p.turn_id!==turnId);
   partnerTransactions=partnerTransactions.filter(t=>t.turn_id!==turnId);
   delete partnerTurnMeta[turnId];
   messages=messages.filter(m=>m.id!==turnId+'_user'&&m.id!==turnId+'_assistant');
   renderMessages();
   await refreshCurrentSession();
   if(current(captured))toast('已删除该轮对话');
  }catch(err){if(current(captured))notify(publicError(err))}
 }
 // 历史重试和审校转交共用输入框。先核对是否空闲，拒绝时不能改字、改模式或发出请求。
 function canStartAssistantDraft(){
  if(session?.restored_read_only){
   notify('这是只读历史，请先点右上角“＋”新建对话。');
   return false;
  }
  if(loading||running()||sendOperation||actionOperation||creating||prefsOperation||finalizing){
   notify('助手仍在处理上一次操作，请稍后再试。');
   return false;
  }
  if(hasComposerDraft()||pendingAuditContext){
   notify('已保留当前草稿。请先处理输入框中的文字和引用，再试一次。');
   return false;
  }
  return true;
 }
 async function regenerateFromAssistantMessage(messageId){
  if(!messageId||!canStartAssistantDraft())return;
  const idx=messages.findIndex(m=>m.id===messageId&&m.role==='assistant');
  const prevUser=idx>0?messages.slice(0,idx).reverse().find(m=>m.role==='user'):null;
  if(!prevUser?.content)return;
  if(hasLiveSelection()){
   notify('正文还有选中的文字。请先取消选区或移除选区引用，再重试。');
   return;
  }
  if(!fillDraft(prevUser.content))return;
  await send();
 }
 function openWithAudit(audit,ch){
  ensureVisible({forceChat:true});
  if(!canStartAssistantDraft())return false;
  const eic=audit?.executive_editor||{};
  const orders=Array.isArray(eic.must_fix_orders)?eic.must_fix_orders:[];
  const context={
   chapter_id:ch?.id||'',
   chapter_title:ch?.title||'',
   total_score:audit?.total_score,
   grade:audit?.grade,
   verdict:eic.verdict||'',
   summary:eic.summary||'',
   must_fix_orders:orders.slice(0,5)
  };
  const topHints=orders.slice(0,3).map((o,i)=>`${i+1}. ${o.order}${o.target_quote?`（原句：「${o.target_quote}」）`:''}`).join('\n');
  const prompt=`请结合总编审校意见（当前 ${audit?.total_score??'-'} 分），为《${ch?.title||'本章'}》生成逐条局部改稿提案卡片，优先解决以下必改项：\n${topHints||'强化开篇冲突与章末钩子。'}`;
  if(!fillDraft(prompt))return false;
  pendingAuditContext=context;
  partnerModeExplicit='partner';
  if(currentExecMode()==='consult')void syncPartnerPrefs({execution_mode:'propose'});
  renderPartnerComposerControls();
  updateFocusPill();
  return true;
 }
 const scope=()=>({project:requestedProject||state.project?.id||'',branch:state.branch_id||state.project?.branch_id||'main'});
 const scopeKey=(value=scope())=>JSON.stringify([value.project,value.branch]);
 const capture=()=>({...scope(),epoch,sessionEpoch,bundleRevision,sessionId:session?.id||null});
 const currentScope=value=>value.epoch===epoch&&scopeKey(value)===observed&&scopeKey(value)===scopeKey();
 const current=value=>currentScope(value)&&value.sessionEpoch===sessionEpoch&&value.sessionId===(session?.id||null);
 // 等待正文或规划保存时，切章、换卡、切页再返回都需要作者重新核对目标。
 let lastTargetKey='',targetVersion=0;
 function chatTargetVersion(){
  const focus=getCenterFocus();
  const key=JSON.stringify([view,chapter()?.id,focus.kind,focus.id,focus.volumeId]);
  if(lastTargetKey!==key){
   lastTargetKey=key;++targetVersion;
   if(ctxPreviewOpen){ctxPreviewOpen=false;++ctxPreviewSeq;$('#partnerCtxPopover').hidden=true}
  }
  return targetVersion;
 }
 const sendSettings=()=>JSON.stringify([usePartnerEngine(),currentExecMode(),partnerPrefs.model_connection_id,partnerPrefs.thinking_enabled]);
 const captureTarget=()=>({...capture(),target:chatTargetVersion(),prefs:sendSettings()});
 function readyToSend(captured){
  if(!current(captured))return false;
  if(captured.target!==chatTargetVersion()){
   notify('已切换章节或编辑页面，消息未发送。请核对当前内容后再发送。');return false;
  }
  if(prefsOperation||sendSettings()!==captured.prefs){
   notify('助手设置已变化，消息未发送。请核对模式和模型后再发送。');return false;
  }
  return true;
 }
 const allActions=()=>messages.flatMap(message=>message.context_stale?[]:message.actions||[]);
 const boundAction=action=>allActions().find(item=>item.id===action.id&&item.kind===action.kind&&
  item.chapter_id===action.chapter_id&&item.instruction===action.instruction&&item.result?.writing_session_id===action.result?.writing_session_id);
 const taskCurrent=(action,captured,entry)=>current(captured)&&!!boundAction(action)&&writingTasks.get(action.result?.writing_session_id)===entry;
 const localKey=suffix=>{
  const saved=observedScope||scope();
  return `${KEY}:${saved.project||'default-project'}${suffix}`;
 };
 const draftKey=(sid=session?.id)=>localKey(`:agent-chat-draft:${(observedScope||scope()).branch}:${sid||'new'}`);
 function hasComposerDraft(){
  return !!(input.value||references.length||mentionController?.getMentions().length||pendingSend);
 }
 function hasUnsentChat(sid){
  if(sid===session?.id)return hasComposerDraft();
  try{
   const draft=JSON.parse(windowDrafts.read(draftKey(sid))||'null');
   return !!(draft?.content||draft?.references?.length||draft?.mentions?.length||draft?.pending);
  }catch{return true}
 }
 const lastKey=()=>localKey(`:agent-chat-last:${(observedScope||scope()).branch}`);
 const publicError=error=>error?.message||'连接暂时没有回应，请稍后重试';
 function notify(message=''){notice=message;$('#agentChatNotice').textContent=message}
 async function openSettings(){
  if(await authorNavigateTo('settings'))document.querySelector('#agentSettingsHost')?.scrollIntoView();
 }
 function fillDraft(text,{replace=false}={}){
  if(replace&&!canStartAssistantDraft())return false;
  if(session?.restored_read_only||sendOperation||creating){
   if(session?.restored_read_only)notify('当前是历史只读对话，请先点击右上角“＋”新建对话后再继续。');
   return false;
  }
  const previous=input.value,addition=String(text||'').trim();
  if(!addition)return false;
  const combined=previous?previous+'\n\n'+addition:addition;
  if(combined.length>input.maxLength){
   notify(previous?'输入草稿较长，请先整理后再添加。':'这段文字超出了输入框长度限制，请缩短后再发送。');
   return false;
  }
  input.value=combined;pendingSend=null;++draftRevision;notify('');rememberDraft();updateControls();
  input.scrollIntoView({block:'nearest'});input.focus();
  input.setSelectionRange(input.value.length,input.value.length);
  return true;
 }
 function inlineMarkdown(text){
  // Only our own formatting tags enter HTML; model text is always escaped.
  return String(text).split(/(`[^`\n]+`)/g).map(part=>{
   if(part.startsWith('`')&&part.endsWith('`'))return '<code>'+esc(part.slice(1,-1))+'</code>';
   return esc(part).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/__([^_\n]+)__/g,'<strong>$1</strong>');
  }).join('');
 }
 function markdown(text){
  const sanitized=String(text||'')
   .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi,'')
   .replace(/<tool_call>[\s\S]*$/gi,'');
  const lines=sanitized.replace(/\r\n?/g,'\n').split('\n'),blocks=[];
  let paragraph=[],list=[],listTag='',quote=[],code=null;
  const splitTableRow=row=>row.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(c=>c.trim());
  const isTableSep=row=>/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(row);
  const flushParagraph=()=>{if(paragraph.length){blocks.push('<p>'+paragraph.map(inlineMarkdown).join('<br>')+'</p>');paragraph=[]}};
  const flushList=()=>{if(list.length){blocks.push('<'+listTag+'>'+list.map(line=>'<li>'+inlineMarkdown(line)+'</li>').join('')+'</'+listTag+'>');list=[];listTag=''}};
  const flushQuote=()=>{if(quote.length){blocks.push('<blockquote>'+quote.map(inlineMarkdown).join('<br>')+'</blockquote>');quote=[]}};
  const flush=()=>{flushParagraph();flushList();flushQuote()};
  for(let i=0;i<lines.length;i++){
   const line=lines[i];
   if(code!==null){if(/^\s*```/.test(line)){blocks.push('<pre><code>'+esc(code.join('\n'))+'</code></pre>');code=null}else code.push(line);continue}
   if(/^\s*```/.test(line)){flush();code=[];continue}
   if(!line.trim()){flush();continue}
   if(line.includes('|')&&i+1<lines.length&&isTableSep(lines[i+1])){
    flush();
    const heads=splitTableRow(line);
    const bodyRows=[];
    i+=2;
    while(i<lines.length&&lines[i].trim()&&lines[i].includes('|')){
     bodyRows.push(splitTableRow(lines[i]));
     i++;
    }
    i--;
    blocks.push(`<div class="agent-chat-table-wrap"><table class="agent-chat-table"><thead><tr>${heads.map(h=>`<th>${inlineMarkdown(h)}</th>`).join('')}</tr></thead><tbody>${bodyRows.map(cols=>`<tr>${heads.map((_,ci)=>`<td>${inlineMarkdown(cols[ci]||'')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    continue;
   }
   const heading=line.match(/^#{1,6}\s+(.+)$/),item=line.match(/^\s*(?:[-+*]|\d+[.)])\s+(.+)$/),quoted=line.match(/^\s*>\s?(.*)$/);
   if(heading){flush();blocks.push('<h4>'+inlineMarkdown(heading[1])+'</h4>');continue}
   if(item){flushParagraph();flushQuote();const tag=/^\s*\d/.test(line)?'ol':'ul';if(listTag&&tag!==listTag)flushList();listTag=tag;list.push(item[1]);continue}
   if(quoted){flushParagraph();flushList();quote.push(quoted[1]);continue}
   flushList();flushQuote();paragraph.push(line);
  }
  flush();if(code!==null)blocks.push('<pre><code>'+esc(code.join('\n'))+'</code></pre>');
  return blocks.join('');
 }
 function messageComplete(message){
  return message.role==='assistant'&&!!String(message.content||'').trim()&&(message.response_recovered||!message.status||['success','complete','completed'].includes(message.status));
 }
 async function copyMessage(message){
  const captured=capture(),content=String(message?.content||'');if(!content)return;
  try{
   if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(content);
   else throw new Error('clipboard unavailable');
   if(current(captured))notify('回复已复制。');
  }catch{
   const previous=document.activeElement,temporary=document.createElement('textarea');
   temporary.value=content;temporary.className='agent-chat-copy-buffer';temporary.setAttribute('aria-label','待复制的回复');document.body.append(temporary);
   temporary.select();let copied=false;try{copied=document.execCommand('copy')}catch{}temporary.remove();previous?.focus();
   if(current(captured))notify(copied?'回复已复制。':'复制暂时不可用，请选中回复文字后复制。');
  }
 }
 let lastDraftKey='',lastDraftSnapshot='';
 function currentDraft(){
  const value={content:input.value,references,mentions:mentionController?.getMentions()||[],include_chapter:$('#agentChatIncludeChapter').checked,pending:pendingSend,
   session_request_id:pendingCreation};
  return JSON.stringify(value);
 }
 function rememberDraft(){
  const key=draftKey(),snapshot=currentDraft();
  // 暂存失败后撤销到旧值，仍要替换等待补存的中间稿。
  if(lastDraftKey===key&&snapshot===lastDraftSnapshot&&!windowDrafts.hasPending(key))return true;
  const saved=windowDrafts.writeBuffered(key,snapshot);
  if(saved){lastDraftKey=key;lastDraftSnapshot=snapshot}
  if(!saved)notify('浏览器未能保留输入草稿，请保持窗口打开。');
  return saved;
 }
 function restoreDraft(){
  // 审校意见只跟随本次转交的草稿。切对话、清空输入后不能带入下一条提问。
  pendingAuditContext=null;
  if(ctxPreviewOpen){ctxPreviewOpen=false;++ctxPreviewSeq;$('#partnerCtxPopover').hidden=true}
  let draft;try{draft=JSON.parse(windowDrafts.read(draftKey())||'null')}catch{}
  input.value=typeof draft?.content==='string'?draft.content:'';
  mentionController?.restoreMentions(draft?.mentions);
  references=Array.isArray(draft?.references)?draft.references.slice(0,3):[];
  pendingSend=draft?.pending&&typeof draft.pending.request_id==='string'?draft.pending:null;
  pendingCreation=typeof draft?.session_request_id==='string'?draft.session_request_id:null;
  $('#agentChatIncludeChapter').checked=draft?.include_chapter!==false;
  lastDraftKey=draftKey();lastDraftSnapshot=currentDraft();
  ++draftRevision;renderReferences();
 }
 async function request(path,options={},captured=capture()){
  const response=await fetch('/api/agent-chat'+path,{...options,headers:{'Content-Type':'application/json',
   'X-Moyu-Project':captured.project,'X-Moyu-Branch':captured.branch,...options.headers}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||`连接未完成（${response.status}）`);
  return data;
 }
 function savedState(){
  if(loadError)return '对话尚未读取';
  if(!backendOnline)return '本机服务未连接';
  if(sendOperation||creating)return '正在保存消息…';
  if(running())return '已保存 · AI 助手正在处理';
  if(activeRun?.status==='unknown')return '本次回复结果尚未确认';
  if(pendingSend)return '发送结果尚未确认';
  if(session?.restored_read_only)return '备份中的历史对话';
  if(prefsOperation?.saving)return '正在保存助手设置…';
  if(prefsOperation&&!session)return '正在读取本书的助手设置…';
  if(settings?.configured===false)return '请先连接 AI 模型';
  return session?'对话已保存在本机':'新对话';
 }
 // 同书对话切换会清空操作状态。收到回执或核对读回前，只暂停切换和新建，切书仍由 sync 接管。
 function updateSessionControls(){
  const locked=!!actionOperation?.proposalChange;
  $('[data-chat-new]').disabled=creating||!!sendOperation||locked;
  host.querySelectorAll('[data-chat-history-new],[data-chat-session]').forEach(button=>button.disabled=locked);
 }
 function updateControls(){
  const active=!!running(),readOnly=!!session?.restored_read_only;
  const send=$('#agentChatSend');
  const canSendUnconfigured=partnerModeExplicit==='partner'||partnerModels.length>0;
  // 保留正在被按下的图标节点，避免刷新控件时 Firefox 丢失点击。
  if(send.dataset.stopping!==String(active))send.innerHTML=icon(active?'stop':'send');
  send.type=active?'button':'submit';
  send.dataset.stopping=String(active);send.title=active?'停止本次回复':'发送消息';send.setAttribute('aria-label',send.title);
  send.disabled=!backendOnline||!!sendOperation||!!actionOperation||creating||readOnly||(!active&&(!!prefsOperation||(settings?.configured===false&&!canSendUnconfigured)||!input.value.trim()));
  input.disabled=readOnly;
  const mode=currentExecMode();
  const modeHints={
   consult:'只读咨询：问剧情、查设定、找漏洞（不会改动任何稿件）…',
   propose:'交代任务：改正文、调大纲、建设定卡（先出对比卡片确认）…',
   agent:'自动执行：直接修改全书并保留一键撤销（高风险操作仍会确认）…'
  };
  input.placeholder=readOnly?'这是恢复的历史对话，请新建对话继续。':(modeHints[mode]||modeHints.propose);
  autoGrowInput();
  const saveEl=$('#agentChatSaveState');
  const stTxt=savedState();
  saveEl.textContent=stTxt;
  saveEl.dataset.stateKind=(loadError||!backendOnline||pendingSend||activeRun?.status==='unknown')?'warn':(running()||sendOperation||creating)?'busy':'quiet';
  const connection=$('.agent-chat-connection'),hideConnection=settings?.configured!==false||partnerModels.length>0||!backendOnline;
  // 连接提示在消息上方。按住提案时暂缓改变高度，松手后和消息详情一起按最新状态刷新。
  if(connection.hidden!==hideConnection&&!authorDeferControlRefresh(feed,renderMessages,()=>true))connection.hidden=hideConnection;
  renderPartnerComposerControls();
  updateFocusPill();
  const summary=$('#agentChatContextSummary');
  const hideSummaryForPartner=usePartnerEngine()&&(partnerProposals.length>0||Object.keys(partnerTurnMeta).length>0||Boolean(partnerStream));
  summary.hidden=!contextSummary||!messages.length||hideSummaryForPartner;
  if(contextSummary){
   const parts=[];
   if(contextSummary.project_materials_included)parts.push('作品资料');
   if(contextSummary.chapter_included)parts.push(contextSummary.chapter_title||'章节正文');
   if(Number(contextSummary.reference_count)>0)parts.push(contextSummary.reference_count+'处正文引用');
   summary.textContent='上一轮参考：'+(parts.length?parts.join(' · '):'对话内容');
  }
  $('#agentChatReferenceCount').textContent=references.length?references.length+'处引用':'';
  host.querySelectorAll('[data-chat-starter],[data-chat-followup]').forEach(element=>element.disabled=readOnly||!!sendOperation||creating);
  updateSessionControls();
  const c=chapter(),included=$('#agentChatIncludeChapter');
  included.disabled=!c||readOnly;
  // 自动同步正文选区胶囊
  const selChip=$('#agentChatLiveSelChip');
  if(selChip){
   const showLive=hasLiveSelection()&&!readOnly&&!references.length;
   selChip.hidden=!showLive;
   if(showLive){
    const selLen=Array.from(savedSelection.body.slice(savedSelection.start,savedSelection.end)).length;
    const lbl=selChip.querySelector('.partner-sel-label');
    if(lbl)lbl.textContent=`✂ ${selLen}字`;
   }
  }
  $('[data-chat-quote]').disabled=!validSelection()||readOnly||references.length>=3;
  const mentionBtn=$('[data-chat-mention]');if(mentionBtn)mentionBtn.disabled=readOnly;
  const presetsBtn=$('[data-chat-presets]');if(presetsBtn)presetsBtn.disabled=readOnly;
  document.querySelectorAll('[data-agent-chat-quote]').forEach(element=>element.disabled=!validSelection()||readOnly||references.length>=3);
 }
 function relativeDate(value){
  const date=new Date(value);return Number.isNaN(date.getTime())?'':date.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
 }
 function taskEntry(action){
  const id=action.result?.writing_session_id;if(!id)return null;
  if(!writingTasks.has(id)){
   let uncertain;try{uncertain=JSON.parse(storage.get(taskUncertainKey(id))||'null')}catch{}
   writingTasks.set(id,{row:null,verified:false,error:'',sequence:0,nextRead:0,pending:null,
    uncertain:['authorize','confirm','apply'].includes(uncertain?.action)?uncertain:null});
  }
  return writingTasks.get(id);
 }
 function taskUncertainKey(id){return localKey(`:agent-chat-task-uncertain:${(observedScope||scope()).branch}:${id}`)}
 function markTaskUncertain(action,entry,value){
  entry.uncertain=value;
  if(value)storage.set(taskUncertainKey(action.result.writing_session_id),JSON.stringify(value));
  else storage.remove(taskUncertainKey(action.result.writing_session_id));
 }
 function taskMatches(action,row){
  return row?.id===action.result?.writing_session_id&&row.chapter_id===action.chapter_id&&row.mode===action.kind&&
   (typeof action.instruction!=='string'||row.query===action.instruction.trim());
 }
 function taskDelay(row){
  if(session?.restored_read_only||row?.restored_read_only)return Infinity;
  if(row?.status==='awaiting_job')return 850;
  return ['awaiting_authorization','awaiting_adoption','awaiting_memory','awaiting_plan_confirmation','awaiting_plan_application']
   .includes(row?.status)?15000:Infinity;
 }
 function taskWritable(entry,action){
  const row=entry?.row;
  return entry?.verified&&taskMatches(action,row)&&(row.mode==='plan'||!!chapter(action.chapter_id))&&!entry.uncertain&&
   !session?.restored_read_only&&!row?.restored_read_only&&!row?.source_stale&&typeof row.checkpoint_id==='string'&&!!row.checkpoint_id;
 }
 function taskCanStart(entry,action){
  const row=entry?.row;
  return taskWritable(entry,action)&&row.status==='awaiting_authorization'&&
   Number.isInteger(row.calls_used)&&Number.isInteger(row.max_calls)&&row.calls_used>=0&&row.max_calls>row.calls_used;
 }
 function taskCanPlan(entry,action,kind){
  const row=entry?.row;
  return taskWritable(entry,action)&&row.mode==='plan'&&row.status===
   (kind==='confirm'?'awaiting_plan_confirmation':'awaiting_plan_application');
 }
 function taskOperationIdentity(row){
  return JSON.stringify([row.id,row.chapter_id,row.mode,row.query,row.status,row.checkpoint_id,
   row.mode==='plan'?planningIdentity(row):null]);
 }
 function taskCanRetry(entry,action){
  const uncertain=entry?.uncertain,row=entry?.row;
  if(!row||typeof uncertain?.identity!=='string'||uncertain.identity!==taskOperationIdentity(row))return false;
  const ready={...entry,uncertain:null};
  return uncertain.action==='authorize'?taskCanStart(ready,action):
   ['confirm','apply'].includes(uncertain.action)&&taskCanPlan(ready,action,uncertain.action);
 }
 function taskSteps(row){
  const steps=Array.isArray(row.steps)?row.steps:[];
  const adopted=['awaiting_memory','review_ready'].includes(row.status)||
   steps.some(step=>['chapter_analysis','semantic_review'].includes(step.task)&&step.job_id);
  const items=steps.flatMap(step=>{
   const node=`<li data-chat-task-step="${esc(step.task)}" data-chat-step-status="${esc(step.status)}"><span class="agent-chat-step-dot" aria-hidden="true"></span><span>${esc(step.label||planStages[step.task]||step.task)}</span><small>${esc(stepLabels[step.status]||'等待核对')}</small></li>`;
   return ['continue','polish'].includes(row.mode)&&step.task===row.mode?[node,
    `<li data-chat-task-step="adoption" data-chat-step-status="${adopted?'accepted':row.status==='awaiting_adoption'?'awaiting_adoption':'pending'}"><span class="agent-chat-step-dot" aria-hidden="true"></span><span>作者采纳正文</span><small>${adopted?'已采纳':row.status==='awaiting_adoption'?'等待你决定':'等待正文候选'}</small></li>`]:[node];
  });
  return items.length?`<ol class="agent-chat-task-steps" aria-label="本次任务步骤">${items.join('')}</ol>`:'';
 }
 function planningResult(value,blueprint,depth=0){
  if(value==null||depth>8)return '';
  if(typeof value!=='object')return `<p>${esc(String(value))}</p>`;
  if(Array.isArray(value))return value.map(item=>`<div class="agent-chat-plan-item">${planningResult(item,blueprint,depth+1)}</div>`).join('');
  const labels={premise:'故事核心',genre:'题材',audience:'读者',tone:'基调',contract:'创作约定',core_conflict:'核心冲突',
   protagonist:'主角',title:'标题',summary:'梗概',volumes:'分卷',chapters:'章节',scenes:'场景',goal:'目标',
   pov:'视角',hook:'章节出口',location:'地点',characters:'人物',conflict:'冲突',outcome:'结果',description:'内容',
   counts:'规划规模',chapters_per_volume:'每卷章数',scenes_per_chapter:'每章场景数',target_words:'目标字数'};
  const parent=value.id&&!value.title?[...(blueprint?.volumes||[]),
   ...(blueprint?.volumes||[]).flatMap(volume=>volume.chapters||[])].find(item=>item.id===value.id):null;
  return (parent?.title?`<p class="agent-chat-plan-parent">${esc(parent.title)}</p>`:'')+
   Object.entries(value).filter(([key,item])=>item!=null&&!/(^id$|_id$|_hash$|^_)/.test(key)).map(([key,item])=>
   `<div class="agent-chat-plan-field"><strong>${esc(labels[key]||key)}</strong>${planningResult(item,blueprint,depth+1)}</div>`).join('');
 }
 function taskPreview(row){
  if(row.mode==='plan'){
   const workflow=row.planning_workflow,complete=['awaiting_plan_application','review_ready'].includes(row.status);
   const value=complete?workflow?.blueprint||workflow?.final_blueprint:workflow?.attempt?.candidate;
   if(!value)return '';
   return `<details class="agent-chat-task-preview" data-chat-task-preview data-chat-disclosure="plan"><summary>${esc(complete?workflow.applied?'查看已采用规划':'预览完整规划':`预览${planStages[row.stage]||'本阶段'}候选`)}</summary><div class="agent-chat-task-preview-body">${planningResult(value,workflow.blueprint)}</div></details>`;
  }
  const job=row.current_job;
  if(!['continue','polish'].includes(row.mode)||job?.task!==row.mode||job.status!=='success'||
   ['unknown','interrupted','failed'].includes(job.execution_status)||job.result?.complete===false||
   job.result?.completion_state&&!['complete','offline_complete'].includes(job.result.completion_state))return '';
  const text=job.result?.structured?.content||job.result?.text;
  return typeof text==='string'&&text.trim()?`<details class="agent-chat-task-preview" data-chat-task-preview data-chat-disclosure="prose"><summary>预览正文候选</summary><div class="agent-chat-task-preview-body agent-chat-markdown">${markdown(text)}</div></details>`:'';
 }
 function taskMarkup(action){
  const entry=taskEntry(action);if(!entry)return '';
  const row=entry.row,readOnly=session?.restored_read_only||row?.restored_read_only,source=chapter(action.chapter_id);
  const verified=entry.verified&&taskMatches(action,row);
  const label=row?.mode==='plan'&&row.status==='review_ready'?
   row.planning_workflow?.applied===true?'完整规划已采用':'采用结果待核对':writingLabels[row?.status]||'任务状态尚未核实';
  return `<div class="agent-chat-task" data-chat-writing-session="${esc(action.result.writing_session_id)}" data-chat-task-status="${esc(verified?row.status:'unverified')}">
   <div class="agent-chat-task-heading"><strong>${esc(taskTypes[action.kind]||'写作任务')}</strong><span class="agent-chat-task-state">${esc(entry.uncertain?'操作结果待核对':verified?label:row?label+' · 状态尚未核实':'正在核对任务状态…')}</span></div>
   <p class="agent-chat-task-source" data-chat-task-source>${source?'来源章 · '+esc(source.title):action.kind==='plan'?'范围 · 全书创作规划':'来源章节已不存在'}</p>
   ${verified?taskSteps(row)+taskPreview(row):''}
   ${Number.isInteger(row?.calls_used)&&Number.isInteger(row?.max_calls)?`<p class="agent-chat-task-budget">模型调用 ${row.calls_used} / 上限 ${row.max_calls} 次</p>`:''}
   ${verified&&row.mode==='plan'&&!row.planning_workflow?.id?(row.restored_read_only?'<small>历史任务没有保留对应的创作规划，原规划无法打开。</small>':'<small>本次任务的规划记录缺失，原规划无法打开。</small>'):readOnly?'<small>历史只读，保留本次任务记录。</small>':!source&&action.kind!=='plan'?'<small>请在当前作品重新选择章节并讨论。</small>':
    row?.source_stale?`<small>${row.mode==='plan'&&row.planning_workflow?.applied?'创作规划已有更新，本次成果保留供对照。':'任务依据已变化，请按当前内容重新讨论。'}</small>`:
    entry.uncertain?`<small>${!entry.uncertain.identity?'旧版记录缺少原候选校验，只能核对和回看；不会重发请求。':taskCanRetry(entry,action)?
     entry.uncertain.action==='apply'||entry.uncertain.action==='confirm'&&row.stage==='scenes'?
      '本机仍是原步骤。可手动核对并重试，不新增模型调用。':
      '本机仍是原步骤。可手动核对并重试；若此前未启动，将按当前模型额度计费。':
     '请先核对原任务，结果明确后再继续。'}</small>`:
    taskCanStart(entry,action)?'<small>启动后按当前模型额度计费。</small>':
    taskCanPlan(entry,action,'confirm')?`<small>${row.stage==='scenes'?'确认场景后即可采用完整规划。':'确认后会调用模型生成下一阶段，按当前模型额度计费。'}</small>`:
    row?.status==='awaiting_plan_application'?'<small>采用后保存到创作规划，正文保持当前内容。</small>':
    row?.status==='awaiting_adoption'?'<small>候选已生成，等你阅读后决定是否采纳。</small>':
    row?.status==='awaiting_memory'?'<small>逐项决定章后资料，再继续故事审稿。</small>':''}
   ${row?.error?`<p class="form-error">${esc(row.error)}</p>`:''}
   ${entry.error?`<p class="form-error" data-chat-task-error>${esc(entry.error)}</p>`:''}</div>`;
 }
 function actionMarkup(action){
  const done=['confirmed','executed','completed','applied'].includes(action.status),dismissed=['dismissed','rejected','canceled'].includes(action.status);
  const confirming=action.status==='confirming',canConfirm=!done&&!dismissed&&!session?.restored_read_only;
  const entry=taskEntry(action),disabled=!!actionOperation||!!sendOperation||creating||!backendOnline;
  const inspiration=action.kind==='save_inspiration',row=entry?.row,verified=entry?.verified&&taskMatches(action,row);
  const resultPrimary=verified&&!entry.uncertain&&!row.source_stale&&!row.restored_read_only&&
   (['awaiting_adoption','awaiting_memory'].includes(row.status)||row.status==='review_ready');
  const planMissing=verified&&row.mode==='plan'&&!row.planning_workflow?.id;
  const resultLabel=inspiration?'查看灵感':action.kind==='open'?'再次打开':
   planMissing?'查看任务记录':verified?({
   awaiting_adoption:'查看并采纳正文',awaiting_memory:'确认章后资料',review_ready:row.mode==='plan'?'打开创作规划':'查看本次审稿'
  })[row.status]||'查看任务记录':entry?'查看任务记录':'查看结果';
  return `<section class="agent-chat-action" data-chat-action="${esc(action.id)}"><h4>${esc(action.label||'创作建议')}</h4>
   ${inspiration?`<p class="agent-chat-inspiration-title">${esc(action.title||'故事灵感')}</p>${action.content?`<details class="agent-chat-inspiration" data-chat-disclosure="inspiration"><summary>查看灵感草稿</summary><div class="agent-chat-markdown">${markdown(action.content)}</div></details>`:''}`:action.instruction?`<p>${esc(action.instruction)}</p>`:''}<small>${dismissed?'已放弃':done?inspiration?'已保存为灵感草稿':entry?'任务已建立':'操作已保存':confirming?'确认结果待恢复，请恢复此步骤后查看进度':inspiration?'保存到设定库，供后续创作参考':action.kind==='open'?'查看当前作品内容':action.kind==='next_chapter'?'检查通过后归档本章，打开下一章；本步骤不生成正文':'建立任务后，按步骤生成并确认成果'}</small>
   ${taskMarkup(action)}<div class="agent-chat-action-buttons">${canConfirm?`<button type="button" class="primary-btn" data-chat-confirm ${disabled?'disabled':''}>${confirming?'恢复此步骤':inspiration?'保存为灵感':action.kind==='open'?'打开':Object.hasOwn(taskTypes,action.kind)?'建立任务':'确认此步骤'}</button>${action.kind!=='open'&&!confirming?`<button type="button" class="ghost-btn" data-chat-dismiss ${disabled?'disabled':''}>放弃</button>`:''}`:''}
   ${done&&taskCanStart(entry,action)?`<button type="button" class="primary-btn" data-chat-start ${disabled?'disabled':''}>启动本次任务</button>`:''}
   ${done&&taskCanPlan(entry,action,'confirm')?`<button type="button" class="primary-btn" data-chat-plan-confirm ${disabled?'disabled':''}>${row.stage==='scenes'?'确认场景规划':'确认本阶段并生成下一阶段'}</button>`:''}
   ${done&&taskCanPlan(entry,action,'apply')?`<button type="button" class="primary-btn" data-chat-plan-apply ${disabled?'disabled':''}>采用完整规划</button>`:''}
   ${done&&taskCanRetry(entry,action)?`<button type="button" class="primary-btn" data-chat-task-retry ${disabled||entry.pending?'disabled':''}>核对并重试原步骤</button>`:''}
   ${done?`<button type="button" class="${resultPrimary?'primary-btn':'ghost-btn'}" data-chat-open-result ${disabled?'disabled':''}>${resultLabel}</button>`:''}
   ${entry?`<button type="button" class="ghost-btn" data-chat-task-refresh ${disabled||entry.pending?'disabled':''}>核对进度</button>`:''}</div><p class="form-error" data-chat-action-error role="alert">${esc(actionErrors.get(action.id)?.message||'')}</p></section>`;
 }
 function ensureVisible({forceChat=false}={}){
  if(typeof authorSetRightPaneMode==='function'){
   const resultsOpen=typeof authorRightPaneMode!=='undefined'&&authorRightPaneMode==='results'&&!document.querySelector('#workbenchResults')?.hidden;
   if(forceChat||!resultsOpen){
    authorSetRightPaneMode('chat',{uncollapse:true});
   }
  }
 }
 function syncActivityTicker(){
  const hasRun=studioActivities.some(a=>a.status==='running');
  if(hasRun&&!studioActivityTimer){
   studioActivityTimer=setInterval(()=>{
    if(!studioActivities.some(a=>a.status==='running')){clearInterval(studioActivityTimer);studioActivityTimer=null;return}
    host.querySelectorAll('[data-activity-elapsed]').forEach(el=>{
     const act=studioActivities.find(a=>a.id===el.dataset.activityElapsed);
     if(act&&act.status==='running'){
      el.textContent=traceHub.fmtSec(Math.max(0,Date.now()-(act.startedAt||Date.now())));
     }
    });
   },300);
  }else if(!hasRun&&studioActivityTimer){
   clearInterval(studioActivityTimer);studioActivityTimer=null;
  }
 }
 // 按钮按下到松开之间保留目标。输入框离开后补画等待中的最新状态。
 let activityRenderPending=false;
 activityStrip?.addEventListener('focusout',()=>{
  if(activityRenderPending)setTimeout(()=>{if(activityRenderPending)renderActivityStripFromState()},0);
 });
 function activityStatusGlyph(status){
  return status==='running'?'':status==='done'?'✓':status==='canceled'?'■':'!';
 }
 function bindActivityButtons(container){
  container.querySelectorAll('[data-activity-act]').forEach(btn=>btn.onclick=()=>{
   const key=btn.dataset.activityAct||'',split=key.lastIndexOf(':');
   if(split<1)return;
   const act=studioActivities.find(item=>item.id===key.slice(0,split));
   const action=act?.actions?.[Number(key.slice(split+1))];
   // 按住期间如果任务已变化，不能用旧按钮触发新操作。
   if(!action||action.disabled||String(action.label||'')!==btn.textContent)return;
   if(typeof action.onClick==='function')action.onClick(btn,act);
  });
 }
 function renderActivityStripFromState(){
  const studioTraces=traceHub.getTraces().filter(t=>t.channel!=='chat');
  const runningStudioTrace=(typeof view!=='undefined'&&view==='editor')
   ?(studioTraces.find(t=>t.status==='running')||null)
   :null;
  const hasRunningActivity=studioActivities.some(a=>a.status==='running');
  const untrackedStudioTrace=(!hasRunningActivity&&runningStudioTrace)?runningStudioTrace:null;
  const centerFocus=typeof authorGetCenterFocusInfo==='function'?authorGetCenterFocusInfo():null;
  const visibleStudioActivities=studioActivities.filter(act=>!(act.kind==='prose'&&act.status!=='running'&&centerFocus&&centerFocus.kind!=='chapter'));
  renderActivityStrip(visibleStudioActivities,untrackedStudioTrace,studioTraces);
 }
 function upsertActivity(entry){
  if(!entry||!entry.id)return null;
  const idx=studioActivities.findIndex(a=>a.id===entry.id);
  const now=Date.now();
  if(idx>=0){
   const prev=studioActivities[idx];
   const wasRun=prev.status==='running';
   const nextRun=(entry.status??prev.status)==='running';
   const startedAt=entry.startedAt||(nextRun&&!wasRun?now:(prev.startedAt||now));
   const elapsedMs=entry.elapsedMs??(!nextRun&&wasRun?Math.max(0,now-startedAt):prev.elapsedMs);
   studioActivities[idx]={...prev,...entry,startedAt,elapsedMs,updatedAt:now};
  }else{
   studioActivities.push({
    status:'running',dismissible:true,startedAt:now,elapsedMs:0,updatedAt:now,...entry
   });
   if(studioActivities.length>6){
    const dropIdx=studioActivities.findIndex(a=>a.status!=='running');
    studioActivities.splice(dropIdx>=0?dropIdx:0,1);
   }
  }
  if(entry.autoExpand)activityStripExpanded=true;
  ++studioActivitySeq;
  syncActivityTicker();
  renderActivityStripFromState();
  return studioActivities.find(a=>a.id===entry.id)||null;
 }
 function updateActivity(id,patch){
  const existing=studioActivities.find(a=>a.id===id);
  if(!existing)return null;
  return upsertActivity({...existing,...(patch||{}),id});
 }
 function removeActivity(id){
  const before=studioActivities.length;
  studioActivities=studioActivities.filter(a=>a.id!==id);
  if(studioActivities.length!==before){
   ++studioActivitySeq;
   syncActivityTicker();
   renderActivityStripFromState();
  }
 }
 function clearActivities(){
  if(!studioActivities.length)return;
  studioActivities=studioActivities.filter(a=>a.status==='running');
  ++studioActivitySeq;
  syncActivityTicker();
  renderActivityStripFromState();
 }
 function resolveActivityTrace(act,studioTraces){
  if(!act||!studioTraces.length)return null;
  if(act.traceId){
   const exact=studioTraces.find(t=>t.id===act.traceId);
   if(exact)return exact;
  }
  if(act.status==='running'){
   return studioTraces.find(t=>t.status==='running')||null;
  }
  if(act.attachFinishedTrace){
   const started=Number(act.startedAt||0);
   return studioTraces.find(t=>{
    const ts=Date.parse(t.updated_at||t.started_at||'')||0;
    return !started||Math.abs(ts-started)<300_000;
   })||null;
  }
  return null;
 }
 function studioActivityMarkup(act,linkedTrace){
  const st=act.status||'running';
  const modelRaw=act.model||linkedTrace?.returned_model||linkedTrace?.model||'';
  const shownModel=friendlyModelName(modelRaw);
  const elapsedTxt=linkedTrace
   ?traceHub.fmtSec(traceHub.liveElapsed(linkedTrace))
   :traceHub.fmtSec(st==='running'?Math.max(0,Date.now()-(act.startedAt||Date.now())):(act.elapsedMs||0));
  const timeAttr=linkedTrace
   ?`data-trace-elapsed="${esc(linkedTrace.id)}"`
   :(st==='running'?`data-activity-elapsed="${esc(act.id)}"`:'');
  const statusGlyph=activityStatusGlyph(st);
  const stepSig=linkedTrace&&Array.isArray(linkedTrace.steps)
   ?linkedTrace.steps.map(s=>`${s.key}:${s.status}`).join('|')
   :'';
  const traceHtml=linkedTrace&&(!act.hideTrace)
   ?`<div class="studio-feed-ai-trace" data-trace-step-sig="${esc(stepSig)}">${traceHub.renderTraceCard(linkedTrace,{compact:true,hideHeader:true})}</div>`
   :'';
  const acts=Array.isArray(act.actions)?act.actions:[];
  return `<article class="studio-feed-ai-card is-${esc(st)}" data-studio-activity="${esc(act.id)}" data-activity-kind="${esc(act.kind||'generic')}">
   <header class="studio-feed-ai-head">
    <span class="studio-feed-ai-dot is-${esc(st)}" aria-hidden="true">${statusGlyph}</span>
    <strong class="studio-feed-ai-title">${esc(act.title||'AI 运行')}</strong>
    ${shownModel?`<em class="partner-msg-model">${esc(shownModel)}</em>`:''}
    <span class="studio-feed-ai-time" ${timeAttr}>${esc(elapsedTxt)}</span>
    ${st!=='running'&&act.dismissible!==false?`<button type="button" class="studio-feed-ai-close" data-activity-close="${esc(act.id)}" title="收起此运行卡片" aria-label="收起此运行卡片">×</button>`:''}
   </header>
   ${act.summary?`<p class="studio-feed-ai-summary">${esc(act.summary)}</p>`:''}
   ${traceHtml}
   ${act.html?`<div class="studio-feed-ai-body">${act.html}</div>`:''}
   ${acts.length?`<div class="studio-feed-ai-actions">${acts.map((a,i)=>`<button type="button" class="${a.primary?'primary-btn':'ghost-btn'}${a.danger?' is-danger':''}" data-activity-act="${esc(act.id)}:${i}" ${a.disabled?'disabled':''}>${esc(a.label)}</button>`).join('')}</div>`:''}
  </article>`;
 }
 function patchExpandedActivityCardsInPlace(allItems,studioTraces){
  const existingCards=[...activityStrip.querySelectorAll('.studio-feed-ai-card')];
  if(existingCards.length!==allItems.length)return false;
  for(let i=0;i<allItems.length;i++){
   const act=allItems[i];
   const cardEl=existingCards[i];
   if(!cardEl||cardEl.dataset.studioActivity!==act.id)return false;
   if((act.status||'running')!=='running')return false;
   if(act.html)return false;
   const linked=act._trace||resolveActivityTrace(act,studioTraces);
   const titleEl=cardEl.querySelector('.studio-feed-ai-title');
   if(titleEl&&titleEl.textContent!==(act.title||'AI 运行'))titleEl.textContent=act.title||'AI 运行';
   const sumEl=cardEl.querySelector('.studio-feed-ai-summary');
   if(Boolean(act.summary)!==Boolean(sumEl))return false;
   if(act.summary&&sumEl&&sumEl.textContent!==act.summary)sumEl.textContent=act.summary;
   const acts=Array.isArray(act.actions)?act.actions:[];
   const btnEls=[...cardEl.querySelectorAll('[data-activity-act]')];
   if(btnEls.length!==acts.length)return false;
   for(let b=0;b<acts.length;b++){
    if(btnEls[b].textContent!==String(acts[b].label||'')||Boolean(btnEls[b].disabled)!==Boolean(acts[b].disabled))return false;
   }
   const traceHost=cardEl.querySelector('.studio-feed-ai-trace');
   if(Boolean(linked&&!act.hideTrace)!==Boolean(traceHost))return false;
   if(linked&&traceHost){
    const thoughtEl=traceHost.querySelector('details[data-trace-thought]');
    const hasThought=linked.thinking_chars>0&&typeof linked.thinking_text==='string'&&linked.thinking_text.length>0;
    const outBar=traceHost.querySelector('.agent-chat-trace-output-bar');
    const stepSig=Array.isArray(linked.steps)?linked.steps.map(s=>`${s.key}:${s.status}`).join('|'):'';
    const prevStepSig=traceHost.dataset.traceStepSig;
    if(prevStepSig!==undefined&&prevStepSig!==stepSig)return false;
    traceHost.dataset.traceStepSig=stepSig;
    if(hasThought&&thoughtEl&&thoughtEl.dataset.traceThought===linked.id){
     const sumSpan=thoughtEl.querySelector('summary>span:first-child');
     const secStr=linked.thinking_ms>0?traceHub.fmtSec(linked.thinking_ms):traceHub.fmtSec(traceHub.liveElapsed(linked));
     const nextLabel=linked.status==='running'&&linked.stage==='thinking'
      ?`🧠 深度思考中（${secStr} · ${linked.thinking_chars} 字）`
      :`🧠 ${linked.status==='running'?'已完成思考':'思考过程'}（${secStr} · ${linked.thinking_chars} 字）`;
     if(sumSpan&&sumSpan.textContent!==nextLabel)sumSpan.textContent=nextLabel;
     const scrollEl=thoughtEl.querySelector('[data-trace-scroll]');
     if(scrollEl){
      const atBottom=scrollEl.scrollHeight-scrollEl.scrollTop-scrollEl.clientHeight<24;
      const targetText=linked.thinking_text+(linked.thinking_truncated?'\n\n…（思考内容较长，已展示前 24,000 字）':'');
      if(scrollEl.textContent!==targetText)scrollEl.textContent=targetText;
      if(atBottom)scrollEl.scrollTop=scrollEl.scrollHeight;
     }
     if(linked.output_chars>0){
      if(!outBar)return false;
      const strong=outBar.querySelector('strong');
      if(strong&&strong.textContent!==String(linked.output_chars))strong.textContent=String(linked.output_chars);
     }
    }else if(hasThought||thoughtEl){
     return false;
    }else if(linked.output_chars>0){
     if(!outBar)return false;
     const strong=outBar.querySelector('strong');
     if(strong&&strong.textContent!==String(linked.output_chars))strong.textContent=String(linked.output_chars);
    }else if(outBar){
     return false;
    }
   }
  }
  return true;
 }
 function renderActivityStrip(visibleActs,untrackedTrace,studioTraces){
  if(!activityStrip)return;
  const focused=document.activeElement;
  const card=focused?.closest('.studio-feed-ai-card');
  const editing=card&&activityStrip.contains(card)&&
   (focused.matches('input,textarea,select')||focused.isContentEditable);
  activityRenderPending=Boolean(editing&&visibleActs.some(act=>act.id===card.dataset.studioActivity));
  if(activityRenderPending)return;
  if(authorDeferControlRefresh(activityStrip,renderActivityStripFromState,button=>{
   const owner=button.closest('[data-studio-activity]');
   return owner?visibleActs.some(act=>act.id===owner.dataset.studioActivity):Boolean(visibleActs.length||untrackedTrace);
  }))return;
  const allItems=[...visibleActs];
  if(untrackedTrace){
   const cleanTitle=String(untrackedTrace.title||untrackedTrace.role_label||'AI 运行')
    .replace(/\s*[（(]\s*editorial_audit\s*[)）]/gi,' · 审校')
    .replace(/\s*[（(]\s*[a-z0-9_.-]+\s*[)）]/gi,'')
    .trim()||'AI 运行';
   allItems.push({
    id:`trace_${untrackedTrace.id}`,kind:'trace',title:cleanTitle,status:'running',
    model:untrackedTrace.returned_model||untrackedTrace.model||'',dismissible:false,_trace:untrackedTrace
   });
  }
  if(!allItems.length){
   activityStripSig='';
   activityStrip.hidden=true;activityStrip.innerHTML='';activityStripExpanded=false;return;
  }
  activityStrip.hidden=false;
  const primary=allItems.find(a=>a.status==='running')||allItems[allItems.length-1];
  const primaryStatus=primary.status||'running';
  const isRun=primaryStatus==='running';
  const linkedPrimary=primary._trace||resolveActivityTrace(primary,studioTraces);
  const stripSig=JSON.stringify([
   activityStripExpanded,primaryStatus,primary.id,primary.title,
   allItems.map(a=>{
    const lt=a._trace||resolveActivityTrace(a,studioTraces);
    return [a.id,a.status||'running',a.title,a.summary||'',a.html||'',(a.actions||[]).map(x=>[x.label,Boolean(x.disabled)]),lt?lt.id:'',lt?lt.seq:0];
   })
  ]);
  if(stripSig===activityStripSig&&activityStrip.firstElementChild)return;
  activityStripSig=stripSig;
  const elapsedTxt=linkedPrimary
   ?traceHub.fmtSec(traceHub.liveElapsed(linkedPrimary))
   :traceHub.fmtSec(isRun?Math.max(0,Date.now()-(primary.startedAt||Date.now())):(primary.elapsedMs||0));
  const timeAttr=linkedPrimary?`data-trace-elapsed="${esc(linkedPrimary.id)}"`:(isRun?`data-activity-elapsed="${esc(primary.id)}"`:'');
  const nextTitleTxt=`${primary.title||'AI 任务'}${allItems.length>1?`（+${allItems.length-1}）`:''}`;
  const existingBar=activityStrip.querySelector('.partner-activity-bar');
  const existingDot=existingBar?.querySelector('.studio-feed-ai-dot');
  const canPatchInPlace=Boolean(
   existingBar
   &&existingBar.classList.contains('is-running')===isRun
   &&existingDot?.classList.contains(`is-${primaryStatus}`)
   &&activityStrip.querySelector('[data-activity-strip-toggle]')?.getAttribute('aria-expanded')===String(activityStripExpanded)
   &&(!activityStripExpanded||patchExpandedActivityCardsInPlace(allItems,studioTraces))
  );
  if(canPatchInPlace){
   const tEl=existingBar.querySelector('.partner-activity-title');
   if(tEl&&tEl.textContent!==nextTitleTxt)tEl.textContent=nextTitleTxt;
   const timeEl=existingBar.querySelector('.partner-activity-time');
   if(timeEl){
    timeEl.textContent=elapsedTxt;
    if(linkedPrimary){
     timeEl.dataset.traceElapsed=linkedPrimary.id;
     delete timeEl.dataset.activityElapsed;
    }else if(isRun){
     timeEl.dataset.activityElapsed=primary.id;
     delete timeEl.dataset.traceElapsed;
    }else{
     delete timeEl.dataset.traceElapsed;
     delete timeEl.dataset.activityElapsed;
    }
   }
   return;
  }
  const cardsHtml=activityStripExpanded
   ?`<div class="partner-activity-drawer">${allItems.map(act=>studioActivityMarkup(act,act._trace||resolveActivityTrace(act,studioTraces))).join('')}</div>`
   :'';
  activityStrip.innerHTML=`<div class="partner-activity-bar ${isRun?'is-running':''}">
   <button type="button" class="partner-activity-toggle" data-activity-strip-toggle aria-expanded="${activityStripExpanded}">
    <span class="studio-feed-ai-dot is-${esc(primary.status||'running')}" aria-hidden="true">${activityStatusGlyph(primaryStatus)}</span>
    <strong class="partner-activity-title">${esc(nextTitleTxt)}</strong>
    <span class="partner-activity-time" ${timeAttr}>${esc(elapsedTxt)}</span>
    <span class="partner-activity-caret" aria-hidden="true">${activityStripExpanded?'▴':'▾'}</span>
   </button>
   ${!isRun?`<button type="button" class="partner-activity-clear" data-activity-strip-clear title="收起完成记录" aria-label="收起完成记录">×</button>`:''}
  </div>${cardsHtml}`;
  activityStrip.querySelector('[data-activity-strip-toggle]')?.addEventListener('click',()=>{activityStripExpanded=!activityStripExpanded;activityStripSig='';renderActivityStripFromState()});
  activityStrip.querySelector('[data-activity-strip-clear]')?.addEventListener('click',()=>{clearActivities()});
  activityStrip.querySelectorAll('[data-activity-close]').forEach(btn=>btn.onclick=()=>removeActivity(btn.dataset.activityClose));
  bindActivityButtons(activityStrip);
  for(const act of allItems){
   if(typeof act.onMount==='function'){
    const cardEl=activityStrip.querySelector(`[data-studio-activity="${CSS.escape(act.id)}"]`);
    if(cardEl){try{act.onMount(cardEl,act)}catch{}}
   }
  }
  traceHub.bindThoughtToggles(activityStrip);
 }
 let messageDetailSignature='';
 function renderMessages(force=false){
  const liveChatTrace=running()?traceHub.getRunningChat():null;
  const studioTraces=traceHub.getTraces().filter(t=>t.channel!=='chat');
  const runningStudioTrace=(typeof view!=='undefined'&&view==='editor')
   ?(studioTraces.find(t=>t.status==='running')||null)
   :null;
  const hasRunningActivity=studioActivities.some(a=>a.status==='running');
  const untrackedStudioTrace=(!hasRunningActivity&&runningStudioTrace)?runningStudioTrace:null;
  const msgTraceSigs=messages.map((m,i)=>{
   const mt=traceForAssistantMessage(m,i);
   return mt?[m.id,mt.id,mt.seq]:null;
  }).filter(Boolean);
  const centerFocus=typeof authorGetCenterFocusInfo==='function'?authorGetCenterFocusInfo():null;
  const visibleStudioActivities=studioActivities.filter(act=>!(act.kind==='prose'&&act.status!=='running'&&centerFocus&&centerFocus.kind!=='chapter'));
  // 始终独立更新顶部活动胶囊，不因卡片内输入聚焦阻塞对话流渲染
  renderActivityStrip(visibleStudioActivities,untrackedStudioTrace,studioTraces);
  const visibleTransactions=partnerTransactions.filter(tx=>tx.mode==='agent'||tx.op_count>1);
  const signature=JSON.stringify([epoch,sessionEpoch,session?.id,messages,activeRun?.id,activeRun?.status,activeRun?.error,session?.restored_read_only,loadError,loading,
   [...writingTasks].map(([id,entry])=>[id,entry.row,entry.verified,entry.error,entry.uncertain,!!entry.pending]),
   [...actionErrors],actionOperation?.actionId,!!sendOperation,!!creating,backendOnline,
   allActions().map(action=>[action.id,chapter(action.chapter_id)?.title]),
   partnerProposals,visibleTransactions.map(tx=>[tx.id,tx.turn_id,tx.mode,tx.status,tx.op_count,transactionLabels(tx)]),
   [...expandedProposalDiffs],[...expandedBatchGroups],
   centerFocus?[centerFocus.kind,centerFocus.id]:null,
   partnerStream?[partnerStream.turnId,partnerStream.reasoning.length,partnerStream.reply.length,partnerStream.toolEvents,partnerStream.proposals.length,partnerStream.txOps?.length||0,partnerStream.thinkingOpen]:null]);
  const details=JSON.stringify([liveChatTrace?[liveChatTrace.id,liveChatTrace.seq]:null,msgTraceSigs,partnerTurnMeta]);
  if(feed.clientHeight<=0){feedHadVisibleHeight=false}
  const justBecameVisible=feed.clientHeight>0&&!feedHadVisibleHeight;
  if(justBecameVisible)feedHadVisibleHeight=true;
  if(!force&&signature===messageSignature){
   // 仅思考过程或模型信息变化时保留消息操作。会话、任务或提案变化时不能操作旧内容。
   if(details===messageDetailSignature||authorDeferControlRefresh(feed,()=>renderMessages(),
    button=>button.closest('[data-chat-message]')&&!button.closest('[data-trace-scroll]'))){
    if(justBecameVisible)feed.scrollTop=feed.scrollHeight;
    updateControls();return;
   }
  }
  messageSignature=signature;
  messageDetailSignature=details;
  const nearBottom=justBecameVisible||(feed.scrollHeight-feed.scrollTop-feed.clientHeight<70),scroll=feed.scrollTop;
  const disclosureKey=node=>JSON.stringify([node.closest('[data-chat-action]')?.dataset.chatAction,node.dataset.chatDisclosure]);
  feed.querySelectorAll('[data-chat-disclosure]').forEach(node=>disclosureState.set(disclosureKey(node),
   {open:node.open,scroll:node.querySelector('.agent-chat-task-preview-body,.agent-chat-markdown')?.scrollTop||0}));
  const thoughtScrolls=new Map();
  feed.querySelectorAll('[data-trace-scroll]').forEach(el=>{
   const atBottom=el.scrollHeight-el.scrollTop-el.clientHeight<24;
   thoughtScrolls.set(el.dataset.traceScroll,{top:el.scrollTop,atBottom});
  });
  const disclosures=disclosureState;
  const turnProposalsByTurn=new Map();
  for(const pr of partnerProposals){
   const tk=pr.turn_id||'';
   if(!turnProposalsByTurn.has(tk))turnProposalsByTurn.set(tk,[]);
   turnProposalsByTurn.get(tk).push(pr);
  }
  const txByTurn=new Map();
  for(const tx of visibleTransactions){
   if(tx.turn_id){
    if(!txByTurn.has(tx.turn_id))txByTurn.set(tx.turn_id,[]);
    txByTurn.get(tx.turn_id).push(tx);
   }
  }
  const hasAnyRendered=messages.length>0||Boolean(partnerStream);
  feed.innerHTML=hasAnyRendered?messages.map((message,index)=>{
   const role=message.role==='user'?'user':message.role==='tool'?'tool':'assistant';
   const turnKey=String(message.id||'').replace(/_(user|assistant)$/,'');
   const pMeta=role==='assistant'?partnerTurnMeta[turnKey]:null;
   const boundTrace=role==='assistant'&&!pMeta?traceForAssistantMessage(message,index):null;
   const processHtml=pMeta
    ?processBarMarkup(pMeta.reasoning,pMeta.tool_events,{streaming:false,open:false})
    :(boundTrace&&(boundTrace.thinking_chars>0||boundTrace.reasoning_tokens>0)
     ?`<div class="agent-chat-msg-thought">${traceHub.renderThoughtBlock(boundTrace,{compact:true})}</div>`:'');
   const msgProposals=role==='assistant'?(turnProposalsByTurn.get(turnKey)||[]):[];
   const propHtml=proposalsGroupMarkup(turnKey,msgProposals,{streaming:false});
   const msgTxs=role==='assistant'?(txByTurn.get(turnKey)||[]):[];
   const txHtml=msgTxs.map(txBarMarkup).join('');
   const canMutate=!session?.restored_read_only&&backendOnline&&!running();
   const shownModel=friendlyModelName(pMeta?.model);
   const timeTxt=relativeDate(message.created_at);
   const isLast=index===messages.length-1;
   return `<article class="agent-chat-message ${isLast?'is-last':''}" data-chat-message="${esc(message.id)}" data-role="${role}">
    ${processHtml}
    <div class="agent-chat-message-body ${role==='assistant'?'agent-chat-markdown':''}">${role==='assistant'?markdown(message.content):esc(message.content||'')}</div>
    ${message.references?.length?`<div class="agent-chat-message-refs">${message.references.map(ref=>`<span>✂ ${esc(chapter(ref.chapter_id)?.title||'正文选区')} · ${Array.from(ref.range?.quote||'').length} 字</span>`).join('')}</div>`:''}
    ${message.context_stale?'<p class="agent-chat-message-state">回复依据是发送时的资料；资料已更新，本轮操作建议已取消。</p>':message.response_recovered?'<p class="agent-chat-message-state">已恢复为文字，未执行任何操作</p>':message.status&&['failed','canceled','cancelled','interrupted','unknown'].includes(message.status)?`<p class="agent-chat-message-state">${esc({failed:'这条回复未完成',canceled:'已停止本次回复',cancelled:'已停止本次回复',interrupted:'回复中断，请查看连接状态',unknown:'本次回复结果尚未确认，请先查看任务记录'}[message.status])}</p>`:''}
    ${(message.context_stale?[]:message.actions||[]).map(actionMarkup).join('')}
    ${txHtml}
    ${propHtml}
    ${messageComplete(message)?`<div class="agent-chat-message-tools"><span class="partner-msg-meta-hover">${shownModel?esc(shownModel):''}${shownModel&&timeTxt?' · ':''}${esc(timeTxt)}</span><div class="partner-msg-tool-btns"><button type="button" data-chat-followup="${esc(message.id)}">追问</button><button type="button" data-chat-copy="${esc(message.id)}">复制</button>${canMutate?`<button type="button" data-chat-regen="${esc(message.id)}">重试</button><button type="button" data-chat-del-turn="${esc(message.id)}">删除</button>`:''}</div></div>`:''}</article>`;
  }).join(''):`<div class="agent-chat-empty">${icon('spark')}<strong>${loadError?'对话暂时没有读取':loading?'正在读取对话…':'全项目 AI 创作助手'}</strong><p>${esc(loadError||(loading?'':'支持「问」只读分析、「改」对比提案、「执行」自动落盘与一键撤销'))}</p>${loadError?'<button type="button" data-chat-retry>重新连接</button>':loading?'':`<div class="agent-chat-starters">${starters.map(item=>`<button type="button" data-chat-starter="${item.id}">${item.label}</button>`).join('')}</div>`}</div>`;
  if(partnerStream){
   const liveTxHtml=partnerStream.txOps?.length?txBarMarkup({id:partnerStream.txId||'live',status:'committed',op_count:partnerStream.txOps.length,ops:partnerStream.txOps}):'';
   feed.insertAdjacentHTML('beforeend',`
    <article class="agent-chat-message" data-role="user"><div class="agent-chat-message-body">${esc(partnerStream.userText)}</div></article>
    <article class="agent-chat-message is-streaming is-last" data-role="assistant" aria-live="polite">
     ${processBarMarkup(partnerStream.reasoning,partnerStream.toolEvents,{streaming:true,open:partnerStream.thinkingOpen})}
     <div class="agent-chat-message-body agent-chat-markdown">${partnerStream.reply?markdown(partnerStream.reply):'<p class="partner-stream-wait">正在查阅资料并组织回复…</p>'}</div>
     ${liveTxHtml}
     ${proposalsGroupMarkup(partnerStream.turnId||'live',partnerStream.proposals,{streaming:true})}
    </article>`);
  }else if(running()){
   if(liveChatTrace){
    feed.insertAdjacentHTML('beforeend',`<div class="agent-chat-running is-rich" role="status">${traceHub.renderTraceCard(liveChatTrace,{compact:true})}</div>`);
   }else{
    feed.insertAdjacentHTML('beforeend','<div class="agent-chat-running" role="status"><span></span><span>消息已保存，正在查阅资料并组织回复…</span></div>');
   }
  }
  if(activeRun?.error&&!messages.filter(message=>message.role==='assistant').at(-1)?.response_recovered)feed.insertAdjacentHTML('beforeend',`<p class="agent-chat-message-state">${esc(activeRun.error)}</p>`);
  feed.querySelector('[data-chat-retry]')?.addEventListener('click',()=>loadSessions(true));
  feed.querySelectorAll('[data-chat-starter]').forEach(element=>element.onclick=()=>fillDraft(starters.find(item=>item.id===element.dataset.chatStarter)?.prompt));
  feed.querySelectorAll('[data-chat-followup]').forEach(element=>element.onclick=()=>{
   const message=messages.find(item=>item.id===element.dataset.chatFollowup);if(!messageComplete(message||{}))return;
   const excerpt=Array.from(String(message.content).replace(/\s+/g,' ')).slice(0,120).join('');
   fillDraft('关于你提到的“'+excerpt+'”，我想继续讨论：');
  });
  feed.querySelectorAll('[data-chat-copy]').forEach(element=>element.onclick=()=>copyMessage(messages.find(item=>item.id===element.dataset.chatCopy)));
  feed.querySelectorAll('[data-chat-regen]').forEach(element=>element.onclick=()=>void regenerateFromAssistantMessage(element.dataset.chatRegen));
  feed.querySelectorAll('[data-chat-del-turn]').forEach(element=>element.onclick=()=>void deleteTurnByMessage(element.dataset.chatDelTurn));
  feed.querySelectorAll('[data-partner-prop-apply]').forEach(el=>el.onclick=()=>void handlePartnerProposalAction(el.dataset.partnerPropApply,'apply'));
  feed.querySelectorAll('[data-partner-prop-dismiss]').forEach(el=>el.onclick=()=>void handlePartnerProposalAction(el.dataset.partnerPropDismiss,'dismiss'));
  feed.querySelectorAll('[data-partner-prop-review]').forEach(el=>el.onclick=()=>void handlePartnerProposalAction(el.dataset.partnerPropReview,'review'));
  feed.querySelectorAll('[data-partner-prop-rollback]').forEach(el=>el.onclick=()=>void handlePartnerProposalAction(el.dataset.partnerPropRollback,'rollback'));
  feed.querySelectorAll('[data-partner-prop-expand]').forEach(el=>el.onclick=()=>{
   const id=el.dataset.partnerPropExpand;
   if(expandedProposalDiffs.has(id))expandedProposalDiffs.delete(id);else expandedProposalDiffs.add(id);
   renderMessages(true);
  });
  feed.querySelectorAll('[data-partner-batch-apply]').forEach(el=>el.onclick=()=>{
   try{const ids=JSON.parse(el.dataset.partnerBatchApply);if(Array.isArray(ids))void handlePartnerBatchApply(ids)}catch{}
  });
  feed.querySelectorAll('[data-partner-batch-toggle]').forEach(el=>el.onclick=()=>{
   const tk=el.dataset.partnerBatchToggle;
   if(expandedBatchGroups.has(tk))expandedBatchGroups.delete(tk);else expandedBatchGroups.add(tk);
   renderMessages(true);
  });
  feed.querySelectorAll('[data-partner-tx-rollback]').forEach(el=>el.onclick=()=>void handlePartnerTxRollback(el.dataset.partnerTxRollback));
  feed.querySelectorAll('[data-partner-jump]').forEach(el=>el.onclick=()=>{try{jumpToPartnerTarget(JSON.parse(el.dataset.partnerJump))}catch{}});
  feed.querySelectorAll('[data-chat-action]').forEach(element=>{
   const action=allActions().find(item=>item.id===element.dataset.chatAction);
   element.querySelector('[data-chat-confirm]')?.addEventListener('click',()=>performAction(action,'confirm'));
   element.querySelector('[data-chat-dismiss]')?.addEventListener('click',()=>performAction(action,'dismiss'));
   element.querySelector('[data-chat-open-result]')?.addEventListener('click',()=>performAction(action,'result'));
   element.querySelector('[data-chat-start]')?.addEventListener('click',()=>performAction(action,'start'));
   element.querySelector('[data-chat-plan-confirm]')?.addEventListener('click',()=>performAction(action,'plan-confirm'));
   element.querySelector('[data-chat-plan-apply]')?.addEventListener('click',()=>performAction(action,'plan-apply'));
   element.querySelector('[data-chat-task-retry]')?.addEventListener('click',()=>performAction(action,'retry'));
   element.querySelector('[data-chat-task-refresh]')?.addEventListener('click',()=>readWritingTask(action,{force:true}));
  });
  feed.querySelectorAll('[data-chat-disclosure]').forEach(node=>{
   const saved=disclosures.get(disclosureKey(node));if(!saved)return;
   node.open=saved.open;const body=node.querySelector('.agent-chat-task-preview-body,.agent-chat-markdown');if(body)body.scrollTop=saved.scroll;
  });
  feed.querySelectorAll('[data-activity-close]').forEach(btn=>btn.onclick=()=>removeActivity(btn.dataset.activityClose));
  bindActivityButtons(feed);
  for(const act of studioActivities){
   if(typeof act.onMount==='function'){
    const cardEl=feed.querySelector(`[data-studio-activity="${CSS.escape(act.id)}"]`);
    if(cardEl){try{act.onMount(cardEl,act)}catch{}}
   }
  }
  traceHub.bindThoughtToggles(feed);
  feed.querySelectorAll('[data-trace-scroll]').forEach(el=>{
   const prev=thoughtScrolls.get(el.dataset.traceScroll);
   if(prev&&!prev.atBottom)el.scrollTop=prev.top;
   else el.scrollTop=el.scrollHeight;
  });
  if(nearBottom||force)feed.scrollTop=feed.scrollHeight;else feed.scrollTop=scroll;
  updateControls();
 }
 function applyBundle(data,captured,{forceScroll=false}={}){
  if(!current(captured)||captured.bundleRevision!==bundleRevision)return false;
  if(data.session&&(data.session.project_id!==captured.project||data.session.branch_id!==captured.branch))return false;
  if(data.session&&data.session.id!==captured.sessionId)return false;
  if(data.session){session=data.session;windowDrafts.write(lastKey(),session.id)}
  if(Array.isArray(data.messages))messages=data.messages;
  for(const action of allActions())if(action.status==='confirmed'&&actionErrors.get(action.id)?.kind==='confirm')actionErrors.delete(action.id);
  activeRun=data.active_run||null;settings=data.settings||settings;contextSummary=data.context_summary||null;loadError='';loading=false;
  $('#agentChatTitle').textContent=session?.title||'新对话';
  renderMessages(forceScroll);schedule();return true;
 }
 function schedule(delay){
  clearTimeout(timer);timer=null;
  if(!session||!backendOnline||document.hidden||partnerStream)return;
  if(delay===undefined){
   let nextDelay=legacyRunActive()?850:Infinity;
   for(const action of allActions()){
    const entry=taskEntry(action);
    if(entry&&!entry.pending&&Number.isFinite(entry.nextRead)){
     nextDelay=Math.min(nextDelay,Math.max(250,entry.nextRead-Date.now()));
    }
   }
   if(!Number.isFinite(nextDelay))return;
   delay=nextDelay;
  }
  timer=setTimeout(poll,delay);
 }
 let pollFailures=0;
 async function poll(){
  if(polling||!session||!backendOnline||document.hidden||partnerStream)return;
  if(sendOperation||actionOperation)return schedule(850);
  const captured=capture(),previous=activeRun?.id;polling=true;
  let hadError=false;
  try{
   if(legacyRunActive()&&activeRun?.id){
    const path='/runs/'+encodeURIComponent(activeRun.id);
    const data=await request(path,{},captured);
    if(applyBundle(data,captured)&&previous&&!legacyRunActive())loadSessions(false);
   }
   if(current(captured)&&captured.bundleRevision===bundleRevision&&!actionOperation){
    const due=new Map();
    for(const action of allActions()){
     const entry=taskEntry(action);
     if(entry&&!entry.pending&&Number.isFinite(entry.nextRead)&&entry.nextRead<=Date.now())due.set(action.result.writing_session_id,action);
    }
    await Promise.all([...due.values()].map(action=>readWritingTask(action,{captured})));
   }
   pollFailures=0;
  }catch(error){
   hadError=true;
   pollFailures=Math.min(pollFailures+1,6);
   if(current(captured)&&captured.bundleRevision===bundleRevision){loadError=publicError(error);notify(loadError);updateControls()}
  }
  finally{
   polling=false;
   if(current(captured)){
    if(hadError)schedule(Math.min(15000,850*Math.pow(2,Math.min(pollFailures,5))));
    else schedule();
   }
  }
 }
 let sessionListRequest=0;
 async function loadSessions(selectLast=false){
  if(!backendOnline||!scope().project){loading=false;renderMessages();return}
  // 切书、打开历史和后台刷新可能同时取名单。只有最后发出的请求能更新列表和错误提示。
  const captured=capture(),sequence=++sessionListRequest;
  const isLatest=()=>sequence===sessionListRequest&&current(captured);
  const restoreLast=selectLast||!sessionsLoadedForScope;
  try{
   const data=await request('/sessions',{},captured);if(!isLatest())return;
   sessionsLoadedForScope=true;
   sessions=Array.isArray(data.sessions)?data.sessions:[];settings=data.settings||settings;loadError='';
   renderHistory();
   if(restoreLast&&!session&&!partnerStream&&!sendOperation&&!creating){
    const wanted=windowDrafts.read(lastKey());
    const unsent=hasComposerDraft()||pendingCreation;
    const row=wanted==='__new__'?null:sessions.find(item=>item.id===wanted)||(!unsent&&sessions[0]);
    if(row)return selectSession(row.id,{automatic:true});
   }
   loading=false;renderMessages();
  }catch(error){if(isLatest()){loadError=publicError(error);loading=false;renderMessages()}}
 }
 async function selectSession(id,{automatic=false}={}){
  if(actionOperation?.proposalChange||!rememberDraft())return;
  abortPartnerStream();
  pollFailures=0;
  ++sessionEpoch;clearTimeout(timer);session=sessions.find(item=>item.id===id)||{id};
  writingTasks.clear();actionErrors.clear();actionOperation=null;++bundleRevision;feedHadVisibleHeight=false;
  messages=[];activeRun=null;contextSummary=null;pendingSend=null;pendingCreation=null;loadError='';loading=true;notify('');
  // 自动接续只更新当前项，不能替作者关掉刚打开的历史。
  if(automatic)renderHistory();
  else{historyOpen=false;$('.agent-chat-history').hidden=true}
  restoreDraft();renderMessages(true);
  const captured=capture();
  partnerProposals=[];partnerTransactions=[];partnerTurnMeta={};partnerAntiSpoiler={active:false,label:''};renderAntiSpoilerBadge();expandedProposalDiffs.clear();expandedBatchGroups.clear();
  try{
   const bundle=await request('/sessions/'+encodeURIComponent(id),{},captured);
   if(applyBundle(bundle,captured))void loadPartnerProposals(id);
  }
  catch(error){if(current(captured)){loadError=publicError(error);loading=false;renderMessages()}}
 }
 async function refreshCurrentSession(){
  if(!session||!backendOnline||partnerStream||sendOperation||actionOperation)return;
  const captured=capture();
  try{
   const bundle=await request('/sessions/'+encodeURIComponent(session.id),{},captured);
   if(applyBundle(bundle,captured))void loadPartnerProposals(session.id);
  }
  catch(error){if(current(captured)&&captured.bundleRevision===bundleRevision){loadError=publicError(error);notify(loadError);updateControls()}}
 }
 async function newSession(){
  if(actionOperation?.proposalChange||creating||sendOperation||!rememberDraft())return;
  abortPartnerStream();
  pollFailures=0;
  ++sessionEpoch;clearTimeout(timer);session=null;messages=[];activeRun=null;contextSummary=null;pendingSend=null;pendingCreation=null;
  partnerProposals=[];partnerTransactions=[];partnerTurnMeta={};partnerAntiSpoiler={active:false,label:''};renderAntiSpoilerBadge();pendingAuditContext=null;expandedProposalDiffs.clear();expandedBatchGroups.clear();
  writingTasks.clear();actionErrors.clear();actionOperation=null;++bundleRevision;feedHadVisibleHeight=false;
  loading=false;loadError='';historyOpen=false;$('.agent-chat-history').hidden=true;notify('');
  const titleEl=$('#agentChatTitle');if(titleEl)titleEl.textContent='新对话';
  restoreDraft();renderMessages(true);
  windowDrafts.write(lastKey(),'__new__');input.focus();
 }
 async function ensureSession(captured){
  if(session)return session;
  const operation={};creating=operation;
  pendingCreation=pendingCreation||crypto.randomUUID();rememberDraft();updateControls();
  try{
   const data=await request('/sessions',{method:'POST',body:JSON.stringify({request_id:pendingCreation})},captured);
   if(!current(captured))return null;
   const created=data.session||data;if(!created.id)throw new Error('本机未返回已保存的对话');
   const oldKey=draftKey();session=created;pendingCreation=null;captured.sessionId=session.id;windowDrafts.write(lastKey(),session.id);
   if(rememberDraft())windowDrafts.discard(oldKey);
   sessions=[session,...sessions.filter(row=>row.id!==session.id)];
   $('#agentChatTitle').textContent=session.title||'新对话';return session;
  }finally{if(creating===operation)creating=false;updateControls()}
 }
 function validSelection(){
  const c=chapter(),selected=savedSelection;
  return !!(view==='editor'&&c&&selected?.chapter_id===c.id&&selected.body===c.body&&selected.end>selected.start);
 }
 function hasLiveSelection(){
  return validSelection()&&autoSelDismissedKey!==`${savedSelection.chapter_id}:${savedSelection.start}:${savedSelection.end}`;
 }
 function renderReferences(){
  $('#agentChatReferences').innerHTML=references.map((ref,index)=>`<div class="agent-chat-reference">
   <button type="button" data-chat-reference="${index}" title="${esc(ref.range?.quote||'')}">${esc(chapter(ref.chapter_id)?.title||'正文引用')} · ${Array.from(ref.range?.quote||'').length} 字</button>
   ${button('close','移除引用',`data-chat-remove-reference="${index}"`)}</div>`).join('');
  $('#agentChatReferences').querySelectorAll('[data-chat-remove-reference]').forEach(element=>element.onclick=()=>{
   references.splice(Number(element.dataset.chatRemoveReference),1);pendingSend=null;++draftRevision;rememberDraft();renderReferences();updateControls();
  });
  $('#agentChatReferences').querySelectorAll('[data-chat-reference]').forEach(element=>element.onclick=()=>showReference(references[Number(element.dataset.chatReference)]));
 }
 function showReference(ref){
  if(!ref)return;
  document.querySelectorAll('[data-chat-reference-preview]').forEach(el=>el._close?el._close():el.remove());
  const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.chatReferencePreview='';
  wrap.innerHTML=`<div class="modal candidate-modal" role="dialog" aria-modal="true" aria-label="本次引用"><h3>本次引用</h3><p class="modal-help">${esc(chapter(ref.chapter_id)?.title||'原章节')} · ${Array.from(ref.range?.quote||'').length} 字</p>
   <blockquote class="reference-full-quote">${esc(ref.range?.quote||'')}</blockquote><div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button></div></div>`;
  const close=()=>{document.removeEventListener('keydown',onEsc);wrap.remove()};
  const onEsc=e=>{if(e.key==='Escape')close()};
  wrap._close=close;
  document.addEventListener('keydown',onEsc);
  document.body.append(wrap);
  wrap.addEventListener('click',e=>{if(e.target===wrap)close()});
  wrap.querySelector('[data-close]').onclick=close;
 }
 async function quoteSelection(){
  if(!validSelection())return notify('请先在正文里选中要讨论的文字。');
  if(references.length>=3)return notify('每次最多引用三处原文，请先移除一处。');
  const captured=capture(),selected={...savedSelection},body=selected.body,c=chapter();
  try{
   if(!await syncBackend())throw new Error('请先保存或合并稿件，再引用原文。');
   if(!current(captured)||!c||chapter()?.id!==c.id||chapter()?.body!==body)return;
   const source={project_id:captured.project,branch_id:captured.branch,chapter_id:c.id,source_revision_id:chapter(c.id)?.revision_id,
    source_body_hash:await sha256(body),range:{start:MoyuSync.codepointOffset(body,selected.start),
     end:MoyuSync.codepointOffset(body,selected.end),quote:body.slice(selected.start,selected.end)},mode:'replace'};
   if(!current(captured)||chapter()?.id!==c.id||chapter()?.body!==body)return;
   if(references.some(ref=>ref.chapter_id===source.chapter_id&&ref.range?.start===source.range.start&&ref.range?.end===source.range.end))return;
   references=references.filter(ref=>ref.chapter_id===source.chapter_id&&ref.source_body_hash===source.source_body_hash);
   references.push(source);pendingSend=null;++draftRevision;rememberDraft();renderReferences();notify('');updateControls();input.focus();
  }catch(error){if(current(captured))notify(publicError(error))}
 }
 async function send(event){
  event?.preventDefault();if(running())return cancel();
  if(sendOperation||actionOperation||creating||!input.value.trim()||session?.restored_read_only)return;
  if(prefsOperation)return notify('正在核对本书的助手设置，消息未发送，请稍后再试。');
  pollFailures=0;
  const operation={},captured=captureTarget(),content=input.value.trim(),revision=draftRevision;
  const refs=references.map(ref=>MoyuSync.copy(ref)),include=$('#agentChatIncludeChapter').checked,cid=chapter()?.id||null;
  // 只发送点击时的资料。等待保存期间新增的选区和提及属于下一份草稿。
  const attachments=usePartnerEngine()?partnerAttachments(captured,refs,include):null;
  const mentionBlock=attachments?'':mentionController?.formatContextBlock()||'';
  sendOperation=operation;captured.bundleRevision=++bundleRevision;notify('');renderMessages();
  try{
   if(!backendOnline)throw new Error('请先连接本机服务。');
   if(attachments){
    if(!await syncBackend())throw new Error('请先保存或合并当前稿件。');
    if(!readyToSend(captured))return;
    if(typeof authorBlueprintDirty!=='undefined'&&authorBlueprintDirty&&typeof authorSaveBlueprint==='function'){
     if(!await authorSaveBlueprint())throw new Error('大纲未保存，暂未发送本轮请求。请先保存大纲再试。');
     if(!readyToSend(captured))return;
    }
    sendOperation=null;
    await sendPartnerStream(content,captured,revision,attachments);
    return;
   }
   if(settings?.configured===false)throw new Error('请先连接灵感助手模型。');
   if(!await syncBackend())throw new Error('请先保存或合并当前稿件。');
   if(!readyToSend(captured))return;
   if(!await ensureSession(captured)||!readyToSend(captured))return;
   const outboundContent=mentionBlock?`${content}\n\n${mentionBlock}`:content;
   const payload={content:outboundContent,chapter_id:cid,include_chapter:include,references:refs};
   const signature=JSON.stringify(payload);
   if(!pendingSend||pendingSend.signature!==signature)pendingSend={request_id:crypto.randomUUID(),signature};
   rememberDraft();
   const data=await request('/sessions/'+encodeURIComponent(session.id)+'/messages',{method:'POST',
    body:JSON.stringify({...payload,request_id:pendingSend.request_id})},captured);
   if(!applyBundle(data,captured))return;
   pendingSend=null;
   if(draftRevision===revision&&input.value.trim()===content){input.value='';references=[];mentionController?.clear();++draftRevision;renderReferences()}
   rememberDraft();notify('');renderMessages();loadSessions(false);
  }catch(error){if(current(captured)){notify(publicError(error));rememberDraft()}}
  finally{if(sendOperation===operation){sendOperation=null;renderMessages();schedule(0)}}
 }
 async function cancel(){
  if(partnerStream){
   if(!partnerStream.stopResult)notify('正在停止本轮回复…');
   stopPartnerStream(partnerStream);
   return;
  }
  if(!running()||sendOperation||actionOperation)return;
  const captured=capture(),operation={};sendOperation=operation;captured.bundleRevision=++bundleRevision;renderMessages();
  try{applyBundle(await request('/runs/'+encodeURIComponent(activeRun.id)+'/cancel',{method:'POST',body:'{}'},captured),captured)}
  catch(error){if(current(captured))notify(publicError(error))}
  finally{if(sendOperation===operation){sendOperation=null;renderMessages();schedule(0)}}
 }
 async function writingRequest(path,options,captured){
  const response=await fetch('/api/writing-agent'+path,{signal:AbortSignal.timeout(20000),...options,headers:{'Content-Type':'application/json',
   'X-Moyu-Project':captured.project,'X-Moyu-Branch':captured.branch}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok){const error=new Error(data.error||`任务状态尚未读取（${response.status}）`);error.status=response.status;throw error}
  return data;
 }
 async function readWritingTask(action,{force=false,captured=capture()}={}){
  const entry=taskEntry(action);if(!entry||!taskCurrent(action,captured,entry)||!backendOnline)return null;
  if(entry.pending&&!force)return entry.pending;
  const sequence=++entry.sequence;
  const valid=()=>taskCurrent(action,captured,entry)&&sequence===entry.sequence;
  const pending=(async()=>{
   try{
    const data=await writingRequest('?session_id='+encodeURIComponent(action.result.writing_session_id),{},captured);
    if(!valid())return null;
    const row=data.sessions?.find(item=>item.id===action.result.writing_session_id);
    if(!taskMatches(action,row))throw new Error('写作任务与这条建议不一致，请重新核对。');
    entry.row=row;entry.verified=true;entry.error='';entry.nextRead=Date.now()+taskDelay(row);
    if(entry.uncertain&&(row.checkpoint_id!==entry.uncertain.checkpoint||row.status!==entry.uncertain.status))
     markTaskUncertain(action,entry,null);
    return row;
   }catch(error){
    if(valid()){entry.verified=false;entry.error='任务状态尚未核实：'+publicError(error);entry.nextRead=Date.now()+15000}
    return null;
   }finally{
    if(valid()){entry.pending=null;renderMessages();schedule()}
   }
  })();
  entry.pending=pending;renderMessages();return pending;
 }
 function mergeAction(action,result){
  const updated={...action,...result.action,result:{...action.result,...result.action?.result}};
  if(result.writing_session?.id&&!updated.result.writing_session_id)updated.result.writing_session_id=result.writing_session.id;
  if(result.job?.id&&!updated.result.job_id)updated.result.job_id=result.job.id;
  messages=messages.map(message=>({...message,actions:message.actions?.map(item=>item.id===action.id?updated:item)}));
  return updated;
 }
 async function startWritingTask(action,captured,retry=null){
  const entry=taskEntry(action),canStart=()=>retry?
   entry.uncertain===retry&&retry.action==='authorize'&&taskCanRetry(entry,action):taskCanStart(entry,action);
  if(!taskCurrent(action,captured,entry)||!canStart())return;
  if((authorBlueprintDirty||authorBlueprintPromise||authorBlueprintConflict)&&!await authorSaveBlueprint())throw new Error('当前规划需要先保存或合并。');
  if(!taskCurrent(action,captured,entry)||session?.restored_read_only)return;
  const row=await readWritingTask(action,{force:true,captured});
  if(!taskCurrent(action,captured,entry)||!row)return;
  if(!canStart())throw new Error('任务进度已变化，请按卡片中的当前状态继续。');
  // A fresh read invalidates older progress requests before an authorized write.
  ++entry.sequence;entry.pending=null;entry.verified=false;entry.error='';entry.nextRead=Infinity;
  markTaskUncertain(action,entry,{action:'authorize',checkpoint:row.checkpoint_id,status:row.status,
   identity:taskOperationIdentity(row)});renderMessages();
  try{
   const data=await writingRequest('/'+encodeURIComponent(row.id)+'/resume',{method:'POST',
    body:JSON.stringify({action:'authorize',checkpoint_id:row.checkpoint_id})},captured);
   if(!taskCurrent(action,captured,entry))return;
   if(!taskMatches(action,data.session))throw new Error('启动回应与这条建议不一致，请核对本次任务。');
   entry.row=data.session;entry.verified=true;markTaskUncertain(action,entry,null);entry.nextRead=Date.now()+taskDelay(data.session);
   scheduleQueue(0);
  }catch(error){
   if(!taskCurrent(action,captured,entry))return;
   if(error.status&&error.status<500)markTaskUncertain(action,entry,null);
   entry.error=entry.uncertain?'启动结果待核对，正在读取原任务；请勿重复启动。':publicError(error);
   entry.verified=false;renderMessages();
   const problem=entry.error;
   const latest=await readWritingTask(action,{force:true,captured});
   if(taskCurrent(action,captured,entry)){
    if(taskCanRetry(entry,action))entry.error='未自动重发。请核对后手动恢复原步骤。';
    else if(!latest||latest.status==='awaiting_authorization'||entry.uncertain)
     entry.error=problem+(entry.error?' '+entry.error:'');
   }
  }
 }
 function planningIdentity(row){
  const workflow=row.planning_workflow;
  return JSON.stringify([row.stage,workflow?.id,workflow?.version,workflow?.source_version,
   workflow?.attempt?.id,workflow?.attempt?.candidate_hash]);
 }
 async function receiveAppliedPlan(row,captured,valid,identity,workflowId){
  const active=()=>valid()&&authorBlueprintApply===identity&&authorBlueprintLocked();
  if(!active())return;
  const version=authorAppliedTaskVersion(row,workflowId);
  const data=await authorJSON('/api/blueprint',{headers:{'X-Moyu-Project':captured.project,'X-Moyu-Branch':captured.branch}});
  if(!active())return;
  if(authorBlueprintDirty||authorBlueprintConflict||authorBlueprintPromise)
   throw new Error('规划已采用，本机还有规划草稿，请先保存或合并再查看。');
  if(data.version!==version)throw new Error('规划已采用，现有规划又有更新，请在创作规划中核对。');
  authorReceiveBlueprint(data);
 }
 async function resumePlanningTask(action,kind,captured,retry=null){
  const entry=taskEntry(action);
  const canResume=()=>retry?entry.uncertain===retry&&retry.action===kind&&taskCanRetry(entry,action):
   taskCanPlan(entry,action,kind);
  if(!taskCurrent(action,captured,entry)||!canResume())return;
  const expected=planningIdentity(entry.row),identity={owner:captured.project,branch:captured.branch};
  const valid=()=>taskCurrent(action,captured,entry);
  if(authorBlueprintLocked())throw new Error('正在保存另一份规划，请稍候再继续。');
  if((authorBlueprintDirty||authorBlueprintPromise||authorBlueprintConflict)&&!await authorSaveBlueprint())
   throw new Error('当前规划需要先保存或合并。');
  if(!valid())return;
  const row=await readWritingTask(action,{force:true,captured});
  if(!valid()||!row)return;
  if(!canResume()||planningIdentity(row)!==expected)
   throw new Error('规划阶段或候选已变化，请阅读卡片中的最新成果后再继续。');
  if(authorBlueprintLocked()||authorBlueprintDirty||authorBlueprintPromise||authorBlueprintConflict)
   throw new Error('当前规划正在变化，请先保存或合并。');
  const workflowId=row.planning_workflow?.id;
  if(kind==='apply'){
   if(typeof workflowId!=='string'||!workflowId.trim())throw new Error('本次任务缺少规划编号，请先核对原任务。');
   authorBeginBlueprintApply(identity);
  }
  ++entry.sequence;entry.pending=null;entry.verified=false;entry.error='';entry.nextRead=Infinity;
  markTaskUncertain(action,entry,{action:kind,checkpoint:row.checkpoint_id,status:row.status,
   identity:taskOperationIdentity(row)});renderMessages();
  try{
   const data=await writingRequest('/'+encodeURIComponent(row.id)+'/resume',{method:'POST',
    body:JSON.stringify({action:kind,checkpoint_id:row.checkpoint_id})},captured);
   if(!valid())return;
   if(!taskMatches(action,data.session))throw new Error('操作回应与这条规划不一致，请核对原任务。');
   entry.row=data.session;entry.verified=true;markTaskUncertain(action,entry,null);entry.nextRead=Date.now()+taskDelay(data.session);
   if(data.session.status==='requires_action')throw new Error(data.session.error||'规划未能继续，请查看任务记录。');
   if(data.session.checkpoint_id===row.checkpoint_id)throw new Error('任务进度已经变化，本次未重复执行，请核对卡片。');
   if(kind==='apply')await receiveAppliedPlan(data.session,captured,valid,identity,workflowId);
   else scheduleQueue(0);
  }catch(error){
   if(!valid())return;
   if(error.status&&error.status<500)markTaskUncertain(action,entry,null);
   const problem=entry.uncertain?'操作结果待核对，正在读取原任务；请勿重复确认。':publicError(error);
   entry.error=problem;entry.verified=false;renderMessages();
   const latest=await readWritingTask(action,{force:true,captured});
   if(!valid())return;
   if(kind==='apply'&&latest?.status==='review_ready'){
    try{await receiveAppliedPlan(latest,captured,valid,identity,workflowId)}
    catch(refreshError){if(valid()){entry.verified=false;entry.error=publicError(refreshError)}}
   }else if(taskCanRetry(entry,action))entry.error='未自动重发。请核对后手动恢复原步骤。';
   else if(!latest||entry.uncertain)entry.error=problem+(entry.error?' '+entry.error:'');
   else if(latest.status==='requires_action'||latest.checkpoint_id===row.checkpoint_id)entry.error=publicError(error);
  }finally{
   authorEndBlueprintApply(identity);
  }
 }
 async function performAction(action,kind){
  if(!action||actionOperation||sendOperation||creating||session?.restored_read_only&&kind!=='result')return;
  const captured=capture(),startingChapter=activeChapter,operation={actionId:action.id};actionOperation=operation;
  const navigation=currentNavigation();
  const mayEnter=kind==='result'||kind==='confirm'?authorBeginNavigation(()=>current(captured)):null;
  captured.bundleRevision=++bundleRevision;actionErrors.delete(action.id);renderMessages();
  let reconcileConfirm=false;
  try{
   if(!await syncBackend())throw new Error('请先保存或合并当前稿件。');
   if(!current(captured))return;
   if(kind==='result'){
    if(!navigation())return;
    await openActionResult(action,captured,startingChapter,mayEnter);return;
   }
   if(kind==='start'){await startWritingTask(action,captured);return}
   if(kind==='plan-confirm'||kind==='plan-apply'){await resumePlanningTask(action,kind==='plan-confirm'?'confirm':'apply',captured);return}
   if(kind==='retry'){
    const entry=taskEntry(action),retry=entry?.uncertain;
    if(!taskCanRetry(entry,action))return;
    if(retry.action==='authorize')await startWritingTask(action,captured,retry);
    else await resumePlanningTask(action,retry.action,captured,retry);
    return;
   }
   const path='/actions/'+encodeURIComponent(action.id)+'/'+kind;
   const result=action.kind==='next_chapter'&&kind==='confirm'?
    await durableOperation('/api/agent-chat'+path,'POST',{confirm:true},()=>current(captured)):
    await request(path,{method:'POST',body:JSON.stringify({confirm:true})},captured);
   if(!current(captured))return;
   ++bundleRevision;
   const updated=mergeAction(action,result);
   if(kind==='confirm'){
    if(result.job?.id){rememberJobSource(result.job.id,result.job.source);scheduleQueue(0)}
    if(updated.result.writing_session_id){
     const entry=taskEntry(updated);
     if(result.writing_session&&taskMatches(updated,result.writing_session))entry.row=result.writing_session;
     renderMessages();await readWritingTask(updated,{force:true,captured});
    }else if(updated.kind==='save_inspiration')notify('灵感已保存到设定库。');
    else if(navigation())await openActionResult(updated,captured,startingChapter,mayEnter);
   }
  }catch(error){
   if(current(captured)){
    actionErrors.set(action.id,{kind,message:publicError(error)});
    if(kind==='confirm'&&(!error.status||error.status>=500))reconcileConfirm=true;
   }
  }
  finally{
   if(actionOperation===operation){actionOperation=null;if(current(captured)){++bundleRevision;renderMessages();schedule(0);if(reconcileConfirm)void refreshCurrentSession()}}
  }
 }
 async function openActionResult(action,captured,startingChapter,mayEnter){
  const result=action.result||{},cid=action.chapter_id;
  const navigation=currentNavigation();
  if(result.writing_session_id){
   const resultCurrent=()=>navigation()&&current(captured)&&activeChapter===startingChapter&&!!boundAction(action);
   const row=await readWritingTask(action,{force:true,captured});
   if(!resultCurrent())return;
   if(!row)throw new Error(taskEntry(action)?.error||'任务状态尚未核实，请先核对进度。');
   if(row.mode==='plan'){
    const workflowId=row.planning_workflow?.id;
    if(!workflowId||row.restored_read_only)
     throw new Error(row.restored_read_only?
      '这条历史任务没有保留对应的创作规划，无法打开原规划；为避免误开其他规划，本次不跳转。':
      '本次任务缺少规划记录，无法打开原规划；为避免误开其他规划，本次不跳转。');
    if(await mayEnter('blueprint')&&resultCurrent())actions.openPlanning(workflowId);
    return;
   }
   if(['awaiting_memory','review_ready'].includes(row.status)){
    const analysis=row.status==='awaiting_memory',id=row.result_refs?.[analysis?'chapter_analysis':'semantic_review']?.id;
    if(!id)throw new Error('本次成果编号缺失，请核对原任务。');
    if(!chapter(cid))throw new Error('来源章节已不存在，请查看原任务记录。');
    const data=await authorJSON((analysis?'/api/chapter-analysis':'/api/story-reviews')+'?chapter_id='+encodeURIComponent(cid),
     {headers:{'X-Moyu-Project':captured.project,'X-Moyu-Branch':captured.branch}});
    if(!resultCurrent())return;
    const reports=analysis?data.analyses:authorReviewRows(data),report=reports?.find(item=>item.id===id);
    if(!report)throw new Error('本次成果已不存在，请核对原任务。');
    if(!await mayEnter('editor')||!resultCurrent())return;
    openWorkspaceChapter(cid);render();
    const reportScope=authorChapterReportScope(cid);
    if(analysis)authorShowAnalysis(report,cid,reportScope);else authorShowStoryReview(report,cid,reportScope);
    return;
   }
   await authorOpenAgentSession(result.writing_session_id,cid,resultCurrent,row.status==='awaiting_adoption'?'workbenchCandidateSection':undefined,mayEnter);return;
  }
  if(action.kind==='save_inspiration'&&result.record_id){
   if(!await hydrate())throw new Error('灵感已保存，页面暂未读到，请恢复连接后再查看。');
   if(!navigation()||!current(captured))return;
   if(mergePending)throw new Error('灵感已保存，请先处理当前稿件的合并再查看。');
   await authorNavigateTo('world',null,mayEnter);return;
  }
  if(action.kind==='next_chapter'&&result.chapter_id){
   if(!await hydrate())throw new Error('章节交接已保存，页面暂未读到。恢复连接后可再查看结果。');
   if(!navigation()||!current(captured))return;
   if(mergePending)throw new Error('交接已保存，请先合并当前稿件，再打开下一章。');
   if(!chapter(result.chapter_id))throw new Error('下一章已不存在，请从目录核对章节。');
   if(!await mayEnter('editor'))return;
   openWorkspaceChapter(result.chapter_id);render();toast('本章已归档，下一章已打开');return;
  }
  if(result.job_id){
   if(cid&&chapter(cid)){
    if(!await mayEnter('editor'))return;
    openWorkspaceChapter(cid);render();authorRevealWorkbenchSection('workbenchCandidateSection');
   }else await authorNavigateTo('tasks',null,mayEnter);
   scheduleQueue(0);return;
  }
  const target=result.view||action.view;
  if((target==='editor'||target==='review')&&cid){
   if(!chapter(cid))throw new Error('来源章节已不存在，请从目录核对章节。');
   if(!await mayEnter('editor'))return;
   if(!openWorkspaceChapter(cid))throw new Error('来源章节已不存在，请从目录核对章节。');
   render();if(target==='review')actions.reviewChapter();return;
  }
  await authorNavigateTo(target,()=>{if(cid&&chapter(cid))selectWorkspaceChapter(cid)},mayEnter);
 }
 let historyMarkup='';
 function renderHistory(){
  const markup=sessions.map(row=>{
   const isCur=row.id===session?.id;
   return `<div class="agent-chat-history-row ${isCur?'is-current':''}"><button type="button" data-chat-session="${esc(row.id)}" aria-current="${isCur}"><span class="agent-chat-history-title-line"><strong>${esc(row.title||'新对话')}</strong>${isCur?'<em class="agent-chat-history-cur">当前</em>':''}</span><small>${esc(relativeDate(row.updated_at||row.created_at))}${row.restored_read_only?' · 历史只读':''}</small></button>${!row.restored_read_only?`<span class="agent-chat-history-ops"><button type="button" class="agent-chat-icon is-mini" data-chat-rename="${esc(row.id)}" title="重命名对话" aria-label="重命名对话">${icon('edit')}</button><button type="button" class="agent-chat-icon is-mini is-del" data-chat-delete-sess="${esc(row.id)}" title="删除对话" aria-label="删除对话">${icon('trash')}</button></span>`:''}</div>`;
  }).join('')||'<p>还没有保存的对话。</p>';
  // 后台刷新若内容相同，保留作者正在按下的按钮和键盘焦点。
  if(historyMarkup===markup)return;
  const list=$('.agent-chat-history-list');
  // 列表排序变化时不替换正在按下的会话。目标已删除或修改权限变化时立即撤下旧按钮。
  if(historyOpen&&authorDeferControlRefresh(list,renderHistory,button=>{
   const {chatSession,chatRename,chatDeleteSess}=button.dataset;
   const row=sessions.find(item=>item.id===(chatSession||chatRename||chatDeleteSess));
   return row&&(chatSession||!row.restored_read_only&&
    button.closest('.agent-chat-history-row')?.querySelector('strong')?.textContent===(row.title||'新对话'));
  }))return;
  list.innerHTML=historyMarkup=markup;
  updateSessionControls();
  $('.agent-chat-history-list').querySelectorAll('[data-chat-session]').forEach(element=>element.onclick=()=>selectSession(element.dataset.chatSession));
  $('.agent-chat-history-list').querySelectorAll('[data-chat-rename]').forEach(btn=>btn.onclick=async e=>{
   e.stopPropagation();
   const sid=btn.dataset.chatRename;
   const row=sessions.find(r=>r.id===sid);
   const nextTitle=window.prompt('输入新的对话标题：',row?.title||'新对话');
   if(!nextTitle||!nextTitle.trim())return;
   const captured=capture();
   try{
    const res=await partnerRequest(`/sessions/${encodeURIComponent(sid)}/rename`,{method:'POST',body:JSON.stringify({title:nextTitle.trim()})});
    if(currentScope(captured)&&res.session){
     ++sessionListRequest;
     sessions=sessions.map(r=>r.id===sid?res.session:r);
     if(session?.id===sid){session=res.session;$('#agentChatTitle').textContent=session.title}
     renderHistory();
     toast('对话标题已更新');
    }
   }catch(err){if(currentScope(captured))notify(publicError(err))}
  });
  $('.agent-chat-history-list').querySelectorAll('[data-chat-delete-sess]').forEach(btn=>btn.onclick=async e=>{
   e.stopPropagation();
   const sid=btn.dataset.chatDeleteSess;
   if(session?.id===sid&&(running()||actionOperation||sendOperation||finalizing))return toast('请先结束当前操作再删除对话。');
   if(hasUnsentChat(sid))return toast('请先打开这条对话，核对并另存未发内容，再清空输入和引用。');
   const row=sessions.find(item=>item.id===sid);
   if(!row||row.restored_read_only||!confirmChatRemoval('历史对话「'+(row.title||'新对话')+'」及其中全部问答'))return;
   const captured=capture();
   try{
    const removed=await partnerRequest(`/sessions/${encodeURIComponent(sid)}`,{method:'DELETE'},captured);
    if(!currentScope(captured))return;
    if(removed.deleted!==sid)throw new Error('未能核对删除结果，请刷新对话历史');
    ++sessionListRequest;
    sessions=sessions.filter(r=>r.id!==sid);
    if(session?.id===sid){
     if(hasComposerDraft()){
      renderHistory();
      notify('该对话已经删除，请先另存刚输入的文字，再新建对话。');
      return;
     }
     await newSession();
    }
    renderHistory();
    toast('已删除该条对话');
   }catch(err){if(currentScope(captured))notify(publicError(err))}
  });
 }
 function sync(){
  chatTargetVersion();
  const next=scopeKey();
  const hasProj=Boolean(scope().project);
  if(next!==observed){
   prefsOperation=null;prefsReadOnly=false;partnerPrefs=readOnlyPrefs();
   if(observed)rememberDraft();
   abortPartnerStream();
   feedHadVisibleHeight=false;
   document.querySelectorAll('[data-chat-reference-preview]').forEach(el=>el._close?el._close():el.remove());
   $('#agentChatTitle').textContent='新对话';
   observed=next;observedScope={...scope()};++epoch;++sessionEpoch;clearTimeout(timer);timer=null;session=null;sessions=[];sessionsLoadedForScope=false;messages=[];activeRun=null;settings=null;contextSummary=null;
   partnerProposals=[];partnerTransactions=[];partnerTurnMeta={};partnerAntiSpoiler={active:false,label:''};renderAntiSpoilerBadge();partnerModels=[];partnerCapabilities=[];partnerHasNamedConnections=false;partnerModeExplicit=null;pendingAuditContext=null;ctxPreviewOpen=false;moreMenuOpen=false;activityStripExpanded=false;expandedProposalDiffs.clear();autoSelDismissedKey='';
   $('#partnerCtxPopover').hidden=true;if($('#partnerMoreMenu'))$('#partnerMoreMenu').hidden=true;
   studioActivities=[];++studioActivitySeq;syncActivityTicker();
   writingTasks.clear();actionErrors.clear();messageTraceLinks.clear();++bundleRevision;
   loading=backendOnline;loadError='';sendOperation=null;actionOperation=null;creating=false;references=[];mentionController?.clear();pendingSend=null;pendingCreation=null;
   historyOpen=false;$('.agent-chat-history').hidden=true;notify('');restoreDraft();lastFocusChapterId=chapter()?.id||'';renderMessages(true);if(hasProj){loadSessions(true);void syncPartnerPrefs()}else{loading=false;sessionsLoadedForScope=true;renderMessages()}
  }else{
   if(backendOnline&&hasProj&&!sessionsLoadedForScope&&!loading){loading=true;loadSessions(true);void syncPartnerPrefs()}
   const curCid=chapter()?.id||'';
   const curFocus=getCenterFocus();
   if(curCid!==lastFocusChapterId||curFocus.kind!=='chapter'){
    partnerAntiSpoiler={active:false,label:''};
    renderAntiSpoilerBadge();
    if(curCid!==lastFocusChapterId){
     if(pendingAuditContext&&pendingAuditContext.chapter_id&&pendingAuditContext.chapter_id!==curCid)pendingAuditContext=null;
     if(references.length&&references.every(r=>r.chapter_id&&r.chapter_id!==curCid)){references=[];renderReferences()}
     autoSelDismissedKey='';
    }
    lastFocusChapterId=curCid;
   }
  }
  if(backendOnline&&hasProj)traceHub.connect(scope().project,scope().branch);
  else traceHub.closeStream();
  $('#agentChatProject').textContent=state.project.title;
  $('#agentChatProject').title=state.project.title;
  const brId=scope().branch||'main';
  const brMatched=(Array.isArray(state.branches)?state.branches:[]).find(b=>b?.id===brId||b?.branch_id===brId);
  const brLabel=brId==='main'?'主线':(brMatched?.title||brMatched?.name||(/^branch_[0-9a-f]{8,}$/i.test(brId)?'分支草稿':brId));
  $('#agentChatBranch').textContent=brLabel;
  $('.agent-chat-results').hidden=view!=='editor';renderTraceDock();updateFocusPill();renderPartnerComposerControls();renderMessages();
 }
 const mentionController=globalThis.MoyuStudioMention?.attach({
  input,chipHost:$('#agentChatMentions'),triggerButton:$('[data-chat-mention]'),
  onChange:()=>{pendingSend=null;++draftRevision;rememberDraft();updateControls()}
 })||null;
 $('#agentChatForm').addEventListener('submit',send);
 // 回复恰好完成时，松开“停止”不得提交下一份草稿，也不能停止另一轮回复。
 const sendButton=$('#agentChatSend');
 authorGuardButtonAction(sendButton,()=>{
  const target=capture(),stream=partnerStream;
  // 首条分段回复会在按下后才收到新会话编号。核对同一条流和所属作品、会话，允许这次补号。
  if(stream)return ()=>partnerStream===stream&&currentScope(target)&&target.sessionEpoch===sessionEpoch&&
   (target.sessionId===null||target.sessionId===session?.id);
  if(legacyRunActive()){
   const id=activeRun.id;
   return ()=>!partnerStream&&legacyRunActive()&&activeRun.id===id&&current(target);
  }
  const draft=captureTarget(),revision=draftRevision;
  return ()=>!running()&&revision===draftRevision&&readyToSend(draft);
 });
 sendButton.addEventListener('click',event=>{if(running()){event.preventDefault();cancel()}});

 input.addEventListener('input',()=>{
  if(!input.value.trim())pendingAuditContext=null;
  ++draftRevision;pendingSend=null;autoGrowInput();rememberDraft();updateControls();
 });
 input.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)&&!event.isComposing&&event.keyCode!==229){event.preventDefault();if(!event.repeat&&!running())send()}
 });
 $('#agentChatIncludeChapter').addEventListener('change',()=>{pendingSend=null;++draftRevision;rememberDraft();updateControls()});
 $('[data-chat-quote]').onclick=quoteSelection;
 $('[data-chat-sel-lock]')?.addEventListener('click',()=>{void quoteSelection()});
 $('[data-chat-sel-dismiss]')?.addEventListener('click',()=>{
  const c=chapter();
  if(validSelection()&&c)autoSelDismissedKey=`${c.id}:${savedSelection.start}:${savedSelection.end}`;
  updateControls();
 });
 $('[data-chat-presets]')?.addEventListener('click',()=>{
  globalThis.MoyuStudioPromptPresets?.openModal((promptText,item)=>{
   if(fillDraft(promptText,{replace:false}))toast(item?`已将「${item.title}」填入助手输入框`:'已填入助手输入框');
  },{targetLabel:'AI 助手'});
 });
 $('[data-chat-new]').onclick=newSession;
 const closeMoreMenu=()=>{moreMenuOpen=false;const m=$('#partnerMoreMenu');if(m)m.hidden=true;$('[data-chat-more]')?.setAttribute('aria-expanded','false')};
 $('[data-chat-more]')?.addEventListener('click',()=>{
  moreMenuOpen=!moreMenuOpen;
  const m=$('#partnerMoreMenu');if(m)m.hidden=!moreMenuOpen;
  $('[data-chat-more]')?.setAttribute('aria-expanded',String(moreMenuOpen));
  if(moreMenuOpen){historyOpen=false;$('.agent-chat-history').hidden=true;ctxPreviewOpen=false;$('#partnerCtxPopover').hidden=true}
 });
 $('[data-chat-settings]').onclick=()=>{closeMoreMenu();openSettings()};
 $('[data-chat-configure]').onclick=openSettings;
 $('[data-chat-history]').onclick=()=>{closeMoreMenu();historyOpen=!historyOpen;$('.agent-chat-history').hidden=!historyOpen;if(historyOpen){renderHistory();loadSessions(false)}};
 $('[data-chat-history-close]').onclick=()=>{historyOpen=false;$('.agent-chat-history').hidden=true};
 $('[data-chat-history-new]')?.addEventListener('click',()=>{historyOpen=false;$('.agent-chat-history').hidden=true;void newSession()});
 $('[data-chat-audit-chapter]')?.addEventListener('click',()=>{
  closeMoreMenu();
  if(typeof authorRunCurrentManuscriptEditorialAudit==='function')void authorRunCurrentManuscriptEditorialAudit();
 });
 $('[data-chat-ctx-preview]')?.addEventListener('click',()=>{closeMoreMenu();void toggleContextPreview()});
 $('[data-chat-ctx-chip]')?.addEventListener('click',()=>{closeMoreMenu();void toggleContextPreview()});
 $('[data-chat-finalize]')?.addEventListener('click',()=>{closeMoreMenu();void finalizeCurrentFocus()});
 host.querySelectorAll('[data-partner-exec-mode]').forEach(btn=>btn.addEventListener('click',()=>{
  const nextMode=btn.dataset.partnerExecMode;
  if(!['consult','propose','agent'].includes(nextMode))return;
  void syncPartnerPrefs({execution_mode:nextMode});
 }));
 $('#agentChatModelSelect')?.addEventListener('change',e=>{
  void syncPartnerPrefs({model_connection_id:e.target.value||''});
 });
 $('#agentChatThinkingToggle')?.addEventListener('click',()=>{
  void syncPartnerPrefs({thinking_enabled:partnerPrefs.thinking_enabled===false});
 });
 host.querySelectorAll('[data-chat-result]').forEach(element=>element.onclick=()=>authorRevealWorkbenchSection(element.dataset.chatResult));
 document.addEventListener('pointerdown',event=>{
  if(historyOpen&&!$('.agent-chat-history').contains(event.target)&&!$('[data-chat-history]').contains(event.target)){historyOpen=false;$('.agent-chat-history').hidden=true}
  if(ctxPreviewOpen&&!$('#partnerCtxPopover').contains(event.target)&&!$('[data-chat-ctx-preview]')?.contains(event.target)&&!$('[data-chat-ctx-chip]')?.contains(event.target)){ctxPreviewOpen=false;$('#partnerCtxPopover').hidden=true}
  if(moreMenuOpen&&!$('#partnerMoreMenu')?.contains(event.target)&&!$('[data-chat-more]')?.contains(event.target)){closeMoreMenu()}
 });
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&historyOpen){historyOpen=false;$('.agent-chat-history').hidden=true;$('[data-chat-history]').focus()}
  if(event.key==='Escape'&&ctxPreviewOpen){ctxPreviewOpen=false;$('#partnerCtxPopover').hidden=true}
  if(event.key==='Escape'&&moreMenuOpen){closeMoreMenu();$('[data-chat-more]')?.focus()}
 });
 let lastChatTraceSig='';
 traceHub.subscribe(()=>{
  renderTraceDock();
  renderActivityStripFromState();
  const chatTraces=traceHub.getChatTraces();
  const chatSig=chatTraces.map(t=>`${t.id}:${t.status}:${t.seq}`).join('|');
  const chatChanged=chatSig!==lastChatTraceSig;
  if(chatChanged)lastChatTraceSig=chatSig;
  if(running()||chatChanged){
   renderMessages();
  }
 });
 window.addEventListener('moyu:agent-settings-changed',()=>{notify('');loadSessions(false);void syncPartnerPrefs()});
 window.addEventListener('moyu:center-focus-changed',()=>{
  chatTargetVersion();
  const curCid=chapter()?.id||'';
  const curFocus=getCenterFocus();
  if(curCid!==lastFocusChapterId||curFocus.kind!=='chapter'){
   partnerAntiSpoiler={active:false,label:''};
   renderAntiSpoilerBadge();
  }
  if(curCid!==lastFocusChapterId){
   if(pendingAuditContext&&pendingAuditContext.chapter_id&&pendingAuditContext.chapter_id!==curCid)pendingAuditContext=null;
   if(references.length&&references.every(r=>r.chapter_id&&r.chapter_id!==curCid)){references=[];renderReferences()}
   autoSelDismissedKey='';
  }
  lastFocusChapterId=curCid;
  updateFocusPill();renderMessages(true);
 });
 document.addEventListener('visibilitychange',()=>{if(!document.hidden){if(session&&backendOnline)schedule();traceHub.onVisible()}});
 window.addEventListener('pagehide',()=>{rememberDraft();abortPartnerStream();traceHub.closeStream()});
 attachWritingAssistant({
  sync(...args){const result=sync(...args);authorSyncChatChrome();return result},
  quoteSelection(...args){authorShowChatPane();return quoteSelection(...args)},
  fillDraft(...args){authorShowChatPane();return fillDraft(...args)},
  selectionChanged:updateControls,focus:()=>input.focus(),refresh:()=>{loadSessions(false);refreshCurrentSession();return syncPartnerPrefs()},openWithAudit,ensureVisible,upsertActivity,updateActivity,removeActivity,clearActivities,isBusy:()=>Boolean(partnerStream||sendOperation||creating||legacyRunActive()),onRevealed:()=>{if(feed&&feed.clientHeight>0){feedHadVisibleHeight=true;const lastA=feed.querySelector('.agent-chat-message[data-role="assistant"].is-last');if(lastA&&lastA.offsetHeight>feed.clientHeight*0.82){const anchor=lastA.previousElementSibling||lastA;feed.scrollTop=Math.max(0,anchor.offsetTop-8)}else{feed.scrollTop=feed.scrollHeight}}}});
 sync();
}
