'use strict';

// 写作搭档与会话。

let authorAgentRows=[];

let authorAgentTimer=null;

// 请求只归提交它的面板所有。切书后，旧请求不能锁住新面板或替它解除锁定。
const authorAgentBusy=new WeakMap();
const authorAgentContent=new WeakMap();

let authorAgentSequence=0;

function authorCancelAgentRefresh(){
 clearTimeout(authorAgentTimer);authorAgentTimer=null;authorAgentSequence++;
}

let authorAgentFocus=null;

let authorAgentExpandedScope=null;

registerWorkspaceView("assistant",()=>`${authorPageHead('四角色接力工作间','<button type="button" class="ghost-btn studio-wizard-launch" data-studio-book-wizard>✨ 一键开书向导</button>')}
 <p class="studio-subpage-hint">日常聊灵感、单章 AI 执笔与审校可在创作台右侧「AI 助手」完成；此处用于 4 位专家接力写整章，以及管理全书分步写作任务。</p>
 <section id="studioMultiAgentDesk" class="studio-ma-desk" aria-label="四角色接力工作间"></section>
 <section class="agent-overview-results"><h3>全书分步写作任务</h3>
 <div id="agentSessions" aria-live="polite"><div class="empty">正在读取写作进度…</div></div></section>`);

function authorAgentCurrentFocus(){
 if(authorAgentFocus&&!authorAgentEditorScopeCurrent(authorAgentFocus))authorAgentFocus=null;
 return authorAgentFocus;
}

async function authorOpenAgentSession(sessionId,chapterId,chatCurrent=()=>true,targetSection='workbenchAgentSection',mayEnter=null){
 const scope=authorAgentScope(),navigation=currentNavigation();
 const current=()=>navigation()&&chatCurrent();
 if(!current())return false;
 if(!chapter(chapterId))throw new Error('来源章节已不存在，请从当前作品重新选择任务。');
 if(!await syncBackend())throw new Error('请先保存或合并当前稿件。');
 if(!current())return false;
 const data=await authorJSON('/api/writing-agent?session_id='+encodeURIComponent(sessionId),
  {headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
 if(!current())return false;
 const row=data.sessions?.find(item=>item.id===sessionId);
 if(!row||row.chapter_id!==chapterId)throw new Error('写作任务与来源章节不一致，请重新打开。');
 if(mayEnter&&(!await mayEnter('editor')||!current()))return false;
 authorAgentFocus={...scope,id:sessionId,chapter_id:chapterId};
 openWorkspaceChapter(chapterId);render();
 const host=document.querySelector('#agentSessions');
 if(authorAgentEditorScopeCurrent(authorAgentFocus)&&host){
  authorAgentRows=[row];authorRenderAgent(scope,host);
  const candidate=row.status==='awaiting_adoption'&&targetSection==='workbenchCandidateSection'&&row.current_job?
   receiveCandidateJob(row.current_job):null;
  if(candidate){rememberCandidateView(candidate);displayCandidate(candidate)}
  authorRevealWorkbenchSection(candidate?'workbenchCandidateSection':'workbenchAgentSection');
 }
 return true;
}

function authorBindWritingAgent(){
 const form=document.querySelector('#writingAgent');if(!form){authorLoadAgent();return}
 const scope=authorAgentScope(),key=authorAgentDraftKey(),host=document.querySelector('#agentSessions');
 let draft;let draftRevision=0,inFlightRequestId='';try{draft=JSON.parse(storage.get(key)||'null')}catch{}
 if(draft){form.querySelector('#agentQuery').value=draft.query||'';
  if(view!=='editor'&&state.chapters.some(c=>c.id===draft.chapter_id))form.querySelector('#agentChapter').value=draft.chapter_id;
  const mode=form.querySelector(`[name="agentMode"][value="${['continue','polish','inspect','plan'].includes(draft.mode)?draft.mode:'continue'}"]`);if(mode)mode.checked=true}
 const payload=()=>({query:form.querySelector('#agentQuery').value.trim(),chapter_id:form.querySelector('#agentChapter').value,mode:form.querySelector('[name="agentMode"]:checked').value});
 const reflectMode=()=>{
  const mode=payload().mode;
  form.querySelector('[data-agent-chapter-field]').hidden=mode==='plan';
  form.querySelector('#agentQuery').placeholder=mode==='plan'?'这部小说，你想写怎样的故事？':mode==='polish'?'这一整章，你希望怎样修改？':'这一章，你希望发生什么？';
  form.querySelector('[data-agent-mode-scope]').textContent=mode==='polish'?'整章正文生成修订候选，采纳后替换本章。':
   mode==='plan'?'总纲、卷、章和场景逐阶段确认，最后采用完整规划。':mode==='inspect'?'先整理章后资料，由你逐项决定后继续故事审稿。':'正文候选采纳后整理章后资料，由你逐项决定后继续故事审稿。';
 };
 reflectMode();
 form.oninput=()=>{reflectMode();draftRevision++;const value=payload(),changed=!draft||JSON.stringify(value)!==JSON.stringify({query:draft.query,chapter_id:draft.chapter_id,mode:draft.mode});if(changed)draft={...value,request_id:draft?.request_id&&draft.request_id!==inFlightRequestId?draft.request_id:crypto.randomUUID()};storage.set(key,JSON.stringify(draft))};
 form.onsubmit=async event=>{
  event.preventDefault();const button=form.querySelector('button[type="submit"]');button.disabled=true;
  const errorHost=form.querySelector('.form-error');errorHost.textContent='';
  try{
   if(!await syncBackend())throw new Error('请先保存或合并当前稿件');
   if(!authorAgentCurrent(scope,host))return;
   const value=payload(),submitRevision=draftRevision;draft={...value,request_id:draft?.request_id||crypto.randomUUID()};
   if(!storage.set(key,JSON.stringify(draft)))throw new Error('浏览器暂时无法保留本次请求，请恢复存储后重试');
   inFlightRequestId=draft.request_id;
   await authorJSON('/api/writing-agent',{method:'POST',headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch},body:JSON.stringify(draft)});
   if(!authorAgentCurrent(scope,host))return;
   const current=payload();
   if(draftRevision===submitRevision&&JSON.stringify(current)===JSON.stringify(value)){
    storage.remove(key);draft=null;form.querySelector('#agentQuery').value='';
   }else{
    draft={...current,request_id:draft?.request_id&&draft.request_id!==inFlightRequestId?draft.request_id:crypto.randomUUID()};storage.set(key,JSON.stringify(draft));
   }
   await authorLoadAgent();
  }catch(error){if(authorAgentCurrent(scope,host))errorHost.textContent=error.message}
  finally{inFlightRequestId='';if(form.isConnected)button.disabled=false}
 };
 authorLoadAgent();
}

async function authorLoadAgent(){
 clearTimeout(authorAgentTimer);
 const scope=authorAgentScope(),host=document.querySelector('#agentSessions');if(!host)return;
 const focus=authorAgentCurrentFocus();
 const sequence=++authorAgentSequence;
 try{
  const query=focus?'?session_id='+encodeURIComponent(focus.id):
   typeof writingInboxAgentQuery==='function'?writingInboxAgentQuery(scope):'';
  const data=await authorJSON('/api/writing-agent'+query,{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
  if(sequence!==authorAgentSequence||!authorAgentCurrent(scope,host))return;
  if(focus&&(!authorAgentEditorScopeCurrent(focus)||authorAgentFocus!==focus))return;
  if(focus&&!data.sessions?.some(row=>row.id===focus.id&&row.chapter_id===focus.chapter_id))
   throw new Error('写作任务与来源章节不一致，请重新打开。');
  authorAgentRows=data.sessions||[];authorRenderAgent(scope,host);
 }catch(error){if(sequence===authorAgentSequence&&authorAgentCurrent(scope,host)){
  let alert=host.querySelector('[data-agent-error]');if(!alert){alert=document.createElement('p');alert.dataset.agentError='';alert.className='form-error';alert.setAttribute('role','alert');host.prepend(alert)}alert.textContent=error.message;
 }}finally{
  if(sequence===authorAgentSequence&&authorAgentCurrent(scope,host)&&!document.hidden){
   const hasRunning=authorAgentRows.some(row=>row&&row.status==='awaiting_job');
   const panelVisible=view==='assistant'||(view==='editor'&&authorWorkbenchResultsOpen&&authorWorkbenchResultsSection==='workbenchAgentSection');
   const hasPending=authorAgentRows.some(row=>row&&['awaiting_authorization','awaiting_adoption','awaiting_memory','awaiting_plan_confirmation','awaiting_plan_application'].includes(row.status));
   if(hasRunning)authorAgentTimer=setTimeout(authorLoadAgent,2000);
   else if(panelVisible&&hasPending)authorAgentTimer=setTimeout(authorLoadAgent,15000);
   else authorAgentTimer=null;
  }else if(sequence===authorAgentSequence){
   authorAgentTimer=null;
  }
 }
}

function authorRenderAgent(scope,host){
 const labels={awaiting_authorization:'等待启动',awaiting_job:'正在执行',awaiting_adoption:'正文候选待采纳',awaiting_memory:'等待章后确认',awaiting_plan_confirmation:'本阶段候选待确认',awaiting_plan_application:'完整规划待采用',requires_action:'需要处理',review_ready:'记忆与审稿已就绪',canceled:'已停止',restored:'历史记录'};
 const focus=authorAgentCurrentFocus(),expanded=authorAgentEditorScopeCurrent(authorAgentExpandedScope);
 const matching=view==='editor'?authorAgentRows.filter(row=>row.mode==='plan'||row.chapter_id===activeChapter)
  .sort((a,b)=>Number(['review_ready','canceled','restored'].includes(a.status))-Number(['review_ready','canceled','restored'].includes(b.status))):authorAgentRows;
 const rows=focus?matching.filter(row=>row.id===focus.id&&row.chapter_id===focus.chapter_id):view==='editor'&&!expanded?matching.slice(0,3):matching;
 const navigation=focus?'<div class="inbox-focus-note"><span>正在查看这次写作任务</span><button type="button" class="ghost-btn" data-agent-return-all>返回本章全部任务</button></div>':
  view==='editor'&&!expanded&&matching.length>3?'<div class="plan-actions"><button type="button" class="ghost-btn" data-agent-return-all>查看本章全部任务</button></div>':'';
 // 轮询与打开面板都会重读任务。要比较完整数据，按钮文字相同也可能已换了检查点。
 const items=rows.map(row=>({
  row,key:JSON.stringify([scope.owner,scope.branch,view,activeChapter,chapter(row.chapter_id)?.title,row])
 }));
 const previous=authorAgentContent.get(host);
 const same=button=>{
  const section=button.closest('[data-agent-session]');
  if(!section)return false;
  const entry=previous?.cards.get(section.dataset.agentSession);
  return entry?.node===section&&items.some(item=>item.key===entry.key);
 };
 if(authorDeferControlRefresh(host,()=>{
  if(authorAgentCurrent(scope,host))authorRenderAgent(scope,host);
 },same))return;
 host.querySelector('[data-agent-error]')?.remove();
 const cards=new Map(),nodes=[];
 const header=navigation||(rows.length?'':'<div class="empty">还没有写作任务。</div>');
 const headerKey=JSON.stringify([scope,view,activeChapter,header]);
 if(header){
  const reuse=previous?.headerKey===headerKey&&previous.header?.parentNode===host;
  const node=reuse?previous.header:authorAgentElement(header);
  if(!reuse)node.querySelector('[data-agent-return-all]')?.addEventListener('click',()=>{
   if(!authorAgentCurrent(scope,host))return;
   authorAgentFocus=null;authorAgentExpandedScope={...scope,chapter_id:activeChapter};
   host.innerHTML='<div class="empty">正在读取本章写作任务…</div>';authorLoadAgent();
  });
  nodes.push(node);
 }
 for(const {row,key} of items){
  const old=previous?.cards.get(row.id);
  const reuse=old?.key===key&&old.node.parentNode===host;
  const node=reuse?old.node:authorAgentElement(`<article class="agent-session" data-agent-session="${safeId(row.id)}" data-agent-status="${esc(row.status)}" data-agent-mode="${esc(row.mode)}">
 <div class="planning-heading"><h3>${row.mode==='plan'?'全书规划':`${row.mode==='polish'?'整章修订 · ':''}${esc(chapter(row.chapter_id)?.title||'原章节')}`}</h3><span>${esc(row.mode==='plan'&&row.status==='review_ready'?'完整规划已采用':labels[row.status]||'准备中')}</span></div>
 <p class="agent-query">${esc(row.query)}</p><ol class="agent-steps">${row.steps.map(step=>`<li><strong>${esc(step.label)}</strong><span>${esc(({pending:'尚未开始',complete:'候选已完成',confirmed:'已确认'})[step.status]||taskStatus(step.status))}</span></li>`).join('')}</ol>
 <p class="agent-budget">已生成 ${Number(row.calls_used)} / 最多 ${Number(row.max_calls)} 次</p>
 ${row.source_stale?`<p class="agent-source-stale">${row.mode==='plan'?'创作规划已变化，请核对现有规划后再处理候选。':'任务依据与当前稿件不同，请核对后再处理结果。'}</p>`:''}
 ${row.context_evidence?.source_revision_id?`<details class="agent-context-evidence"><summary>本次任务的冻结依据</summary><p>近章 ${Number(row.context_evidence.counts?.previous_chapters||0)} · 召回 ${Number(row.context_evidence.counts?.retrieved_chapters||0)} · 确认记忆 ${Number(row.context_evidence.counts?.confirmed_memory||0)} · 设定 ${Number(row.context_evidence.counts?.story_cards||0)}</p><small>来源版本 ${esc(row.context_evidence.source_revision_id||'未提供')}<br>材料指纹 ${esc(row.context_evidence.context_hash||'未提供')}</small></details>`:''}
 ${row.error?`<p class="form-error" role="alert">${esc(row.error)}</p>`:''}
 ${row.status==='awaiting_authorization'&&!row.restored_read_only?`<p>启动后最多执行 ${Number(row.max_calls)} 次模型调用，按当前模型额度计费。${row.mode==='plan'?'每阶段确认后生成下一阶段，最后由你采用完整规划。':['continue','polish'].includes(row.mode)?'正文采纳后整理章后资料，由你逐项决定后继续审稿。':'章后资料由你逐项决定后继续审稿，审稿结果保留待确认。'}</p>`:''}
 ${row.status==='awaiting_memory'&&!row.restored_read_only?'<p>章后资料已生成。每项事实、章节回顾和下一章任务都由你决定采用或不采用，未处理完可以分次保存。</p>':''}
 ${authorAgentPlanningPreview(row)}
 <div class="agent-actions">
 ${!row.restored_read_only&&row.status==='awaiting_authorization'?'<button class="primary-btn" data-agent-action="authorize">启动本次任务</button>':''}
 ${!row.restored_read_only&&row.status==='awaiting_job'?'<button class="ghost-btn" data-agent-action="advance">更新进度</button>':''}
 ${!row.restored_read_only&&row.mode==='plan'&&row.status==='awaiting_plan_confirmation'?'<button class="primary-btn" data-agent-action="confirm">确认本阶段</button>':''}
 ${!row.restored_read_only&&row.mode==='plan'&&row.status==='awaiting_plan_application'?'<button class="primary-btn" data-agent-action="apply">采用完整规划</button>':''}
 ${!row.restored_read_only&&row.mode!=='plan'&&row.current_job&&row.status!=='awaiting_memory'?'<button class="primary-btn" data-agent-open>查看当前结果</button>':''}
 ${!row.restored_read_only&&row.status==='awaiting_adoption'?'<button class="ghost-btn" data-agent-action="applied">核对采纳结果</button>':''}
 ${!row.restored_read_only&&row.status==='awaiting_memory'?'<button class="primary-btn" data-agent-analysis>确认章后资料</button><button class="ghost-btn" data-agent-action="advance">核对确认结果</button>':''}
 ${!row.restored_read_only&&row.status==='review_ready'?(row.mode==='plan'?(row.planning_workflow?.id?'<button class="ghost-btn" data-agent-planning>打开规划建立章节</button>':'<small>本次任务的规划记录缺失，原规划无法打开。</small>'):'<button class="ghost-btn" data-agent-analysis>章后记忆</button><button class="ghost-btn" data-agent-review>故事审稿</button>'):''}
 ${!row.restored_read_only&&['awaiting_authorization','awaiting_job','awaiting_adoption','awaiting_memory','awaiting_plan_confirmation','awaiting_plan_application'].includes(row.status)?'<button class="ghost-btn" data-agent-action="cancel">停止任务</button>':''}
 </div><p class="form-error" data-agent-action-error role="alert"></p></article>`);
  if(!reuse)authorBindAgentCard(scope,host,node,row);
  nodes.push(node);
  cards.set(row.id,{key,node});
 }
 // 保留未变化的按钮、键盘焦点、已展开的依据和操作错误。只换掉已经过期的行。
 const keep=new Set(nodes);
 for(const child of [...host.childNodes])if(!keep.has(child))child.remove();
 nodes.forEach((node,index)=>{
  if(host.children[index]!==node)host.insertBefore(node,host.children[index]||null);
 });
 authorAgentContent.set(host,{cards,headerKey,header:header?nodes[0]:null});
}

function authorAgentElement(html){
 const template=document.createElement('template');
 template.innerHTML=html;
 return template.content.firstElementChild;
}

function authorBindAgentCard(scope,host,section,row){
 const current=()=>host.contains(section)&&authorAgentCurrent(scope,host);
 section.querySelectorAll('[data-agent-action]').forEach(button=>button.onclick=async()=>{
  if(authorAgentBusy.has(host)||!current())return;
  const action=button.dataset.agentAction,actionIdentity={...scope};
  authorAgentBusy.set(host,actionIdentity);
  section.querySelector('[data-agent-action-error]').textContent='';
  section.querySelectorAll('button').forEach(b=>b.disabled=true);
  try{
   if(!await syncBackend())throw new Error('请先保存或合并当前稿件');
   if(!current())return;
   if(row.mode==='plan'&&authorBlueprintDirty&&!await authorSaveBlueprint())throw new Error('当前规划需要先保存');
   if(!current())return;
   const apply=row.mode==='plan'&&action==='apply';
   const workflowId=row.planning_workflow?.id;
   if(apply){
    if(row.restored_read_only||typeof workflowId!=='string'||!workflowId.trim())
     throw new Error('无法确认规划编号，请核对原任务。');
    authorBeginBlueprintApply(actionIdentity);
   }
   const result=await authorJSON(`/api/writing-agent/${encodeURIComponent(row.id)}/resume`,{method:'POST',headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch},body:JSON.stringify({action,checkpoint_id:row.checkpoint_id})});
   if(apply){
    // 切书再切回时书号和分支可能完全相同。只有原操作仍持有锁，才能读回并更新总纲。
    if(authorBlueprintApply!==actionIdentity||!authorBlueprintLocked())return;
    const task=result?.session;
    if(!task||task.id!==row.id||task.chapter_id!==row.chapter_id)
     throw new Error('未确认采用这份规划，请刷新任务后核对。');
    const version=authorAppliedTaskVersion(task,workflowId);
    const data=await authorJSON('/api/blueprint',{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
    if(authorBlueprintApply!==actionIdentity||!authorBlueprintLocked())return;
    if(data.version!==version||authorBlueprintDirty||authorBlueprintConflict||authorBlueprintPromise)
     throw new Error('规划已采用，请先在创作规划中核对最新内容。');
    authorReceiveBlueprint(data);
   }
   if(authorAgentCurrent(scope,host)){
    authorAgentBusy.delete(host);
    await authorLoadAgent();
    if(authorAgentCurrent(scope,host))scheduleQueue(0);
   }
  }catch(error){if(current())section.querySelector('[data-agent-action-error]').textContent=error.message}
  finally{
   authorEndBlueprintApply(actionIdentity);
   if(authorAgentBusy.get(host)===actionIdentity)authorAgentBusy.delete(host);
   if(section.isConnected)section.querySelectorAll('button').forEach(b=>b.disabled=false);
  }
 });
 const openChapter=()=>{
  if(!current())return false;
  if(!chapter(row.chapter_id)){toast('来源章节已不存在');return false}
  if(view==='editor'&&activeChapter===row.chapter_id)return true;
  if(!openWorkspaceChapter(row.chapter_id))return false;
  render();return true;
 };
 const openAnalysis=()=>{
  if(!openChapter())return;
  const analysisId=row.result_refs?.chapter_analysis?.id||row.current_job?.result?.analysis?.id;
  if(!analysisId){toast('本次章后资料身份缺失，请刷新任务后重试');return}
  authorOpenChapterAnalysis(row.chapter_id,analysisId);
 };
 section.querySelector('[data-agent-open]')?.addEventListener('click',()=>{
  const job=row.current_job;if(!job||!current())return;
  if(job.status==='success'&&job.task==='chapter_analysis'){openAnalysis();return}
  const candidate=receiveCandidateJob(job);if(!openChapter())return;
  if(job.status==='success'&&job.task==='semantic_review'){
   if(!candidate)return toast('本次故事审稿来源不明，请刷新任务后重试');
   actions.reviewChapter({taskResult:candidate});
  }
  else if(candidate){rememberCandidateView(candidate);displayCandidate(candidate);authorRevealWorkbenchSection('workbenchCandidateSection')}
 });
 section.querySelector('[data-agent-analysis]')?.addEventListener('click',openAnalysis);
 section.querySelector('[data-agent-review]')?.addEventListener('click',()=>{
  if(!openChapter())return;
  const reviewId=row.result_refs?.semantic_review?.id||row.current_job?.result?.story_review?.id;
  if(!reviewId)return toast('本次故事审稿身份缺失，请刷新任务后重试');
  actions.reviewChapter({reviewId});
 });
 section.querySelector('[data-agent-planning]')?.addEventListener('click',()=>{
  if(!current())return;
  const workflowId=row.planning_workflow?.id;
  if(!workflowId){toast('本次任务的规划记录缺失，无法打开原规划；为避免误开其他规划，本次不跳转。');return}
  authorSelectPlanningTask(workflowId);setWorkspaceView('blueprint');render();
 });
}

function authorAgentPlanningPreview(row){
 const workflow=row.mode==='plan'&&row.planning_workflow;if(!workflow)return '';
 const counts=workflow.initial?.counts;
 const scope=counts?`<p class="agent-plan-size">${Number(counts.volumes)} 卷 · 每卷 ${Number(counts.chapters_per_volume)} 章 · 每章 ${Number(counts.scenes_per_chapter)} 场</p>`:'';
 if(['awaiting_plan_application','review_ready'].includes(row.status)){
  return `${scope}<details class="agent-complete-planning" ${row.status==='awaiting_plan_application'?'open':''}><summary>${row.status==='review_ready'?'已采用的完整规划':'查看完整规划'}</summary>
   <div class="planning-candidate agent-planning-candidate">${authorPlanningPreview('overview',workflow.blueprint,workflow.blueprint)}
   ${authorPlanningStages.slice(1).map(([stage,label])=>`<h4>${label}规划</h4>${authorPlanningPreview(stage,workflow.blueprint,workflow.blueprint)}`).join('')}</div></details>`;
 }
 const candidate=workflow.attempt?.candidate;
 return scope+(candidate?`<div class="planning-candidate agent-planning-candidate"><h4>${esc(authorPlanningStages.find(([key])=>key===workflow.stage)?.[1]||'规划')}候选</h4>${authorPlanningPreview(workflow.stage,candidate,workflow.blueprint)}</div>`:'');
}

function authorBindAssistant(){
 authorLoadAgent();
 if(typeof authorMountMultiAgentDesk==='function')authorMountMultiAgentDesk(document.querySelector('#studioMultiAgentDesk'));
 document.querySelector('[data-agent-focus-chat]')?.addEventListener('click',()=>globalThis.MoyuAgentChat?.focus());
 document.querySelector('[data-agent-open-settings]')?.addEventListener('click',()=>authorOpenWorkspaceSettings());
 document.querySelector('[data-agent-open-tasks]')?.addEventListener('click',()=>{setWorkspaceView('tasks');render()});
}
