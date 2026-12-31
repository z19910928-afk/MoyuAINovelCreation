'use strict';

// 分阶段规划任务。

let authorPlanning=null;

let authorPlanningRows=[];

let authorPlanningSelected=null;

function authorSelectPlanningTask(id){authorPlanningSelected=id}

let authorPlanningMissing=false;

let authorPlanningTimer=null,authorPlanningSequence=0;

let authorPlanningBusy=false;

function authorClearPlanning(){
 clearTimeout(authorPlanningTimer);authorPlanningTimer=null;++authorPlanningSequence;authorPlanning=null;authorPlanningRows=[];authorPlanningSelected=null;authorPlanningMissing=false;authorPlanningBusy=false;
}

const authorPlanningStages=[['overview','总纲'],['volumes','卷'],['chapters','章'],['scenes','场景']];

function authorPlanningPreview(stage,candidate,blueprint=authorPlanning?.blueprint){
 if(!candidate)return '';
 if(stage==='overview')return `<dl class="planning-overview">${[['premise','故事核心'],['genre','题材'],['audience','读者'],['tone','基调'],['contract','创作约定']].map(([key,label])=>
  `<div><dt>${label}</dt><dd>${esc(candidate[key]||'')}</dd></div>`).join('')}</dl>`;
 return (candidate.volumes||[]).map(volume=>`<section class="planning-volume"><h4>${esc(volume.title||
  blueprint?.volumes?.find(item=>item.id===volume.id)?.title||'卷')}</h4>
  ${stage==='volumes'?`<p>${esc(volume.summary)}</p>`:(volume.chapters||[]).map(chapter=>`<div class="planning-chapter"><strong>${esc(chapter.title||
   blueprint?.volumes?.flatMap(item=>item.chapters||[]).find(item=>item.id===chapter.id)?.title||'章节')}</strong>
   ${stage==='chapters'?`<p>${esc(chapter.goal)}<br>视角：${esc(chapter.pov)}<br>章节出口：${esc(chapter.hook)}</p>`:
    `<ol>${(chapter.scenes||[]).map(scene=>`<li><strong>${esc(scene.title)}</strong><p>${esc(scene.goal)} · ${esc(scene.location)} · ${esc(scene.pov)}</p></li>`).join('')}</ol>`}</div>`).join('')}</section>`).join('');
}

async function authorLoadPlanning(owner=requestedProject){
 clearTimeout(authorPlanningTimer);
 const scope=currentWorkspace(),seq=++authorPlanningSequence,wanted=authorPlanningSelected;
 const current=()=>isCurrentWorkspace(scope)&&owner===requestedProject&&view==='blueprint'&&seq===authorPlanningSequence;
 let data;
 try{data=await authorJSON('/api/planning-workflows')}
 catch(error){if(current()&&wanted===authorPlanningSelected)throw error;return}
 if(!current()||wanted!==authorPlanningSelected)return;
 authorPlanningRows=data.workflows||[];
 authorPlanning=authorPlanningRows.find(row=>row.id===wanted)||(wanted?null:authorPlanningRows[0]||null);
 authorPlanningMissing=!!wanted&&!authorPlanning;
 authorPlanningSelected=authorPlanning?.id||wanted||null;authorRenderPlanning();
 const attempt=authorPlanning?.attempt;
 if(authorPlanning?.status==='active'&&['queued','running'].includes(attempt?.status)){
  authorPlanningTimer=setTimeout(()=>current()&&authorLoadPlanning(owner).catch(error=>{
   if(!isCurrentWorkspace(scope)||view!=='blueprint'||seq+1!==authorPlanningSequence)return;
   const host=document.querySelector('#planningWorkflowHost');if(host)host.innerHTML=`<p class="form-error">${esc(error.message)}</p><button class="ghost-btn" data-planning-refresh>重新连接</button>`;
   host?.querySelector('[data-planning-refresh]')?.addEventListener('click',()=>authorLoadPlanning());
  }),800);
 }
}

function authorRenderPlanning(){
 const host=document.querySelector('#planningWorkflowHost');if(!host)return;
 const workflow=authorPlanning;
 // 同一轮从排队变成生成时仍可停止。换书、换阶段或已有候选时须由作者重新决定。
 const attemptKey=row=>{
  if(row?.status!=='active')return '';
  const step=row.attempt;
  return JSON.stringify([currentWorkspace(),row.id,row.stage,row.version,step?.id,step?.job_id,
   ['queued','running'].includes(step?.status)?'pending':step?.status]);
 };
 const target=attemptKey(workflow);
 // 触屏松开可能把点击交给刚换到原位的确认或采用按钮。先留在原位，失效时立即禁用。
 if(!authorPlanningBusy&&authorDeferControlRefresh(host,authorRenderPlanning,button=>button.hasAttribute('data-planning-cancel'))){
  const pressed=host.querySelector('[data-planning-cancel]');
  if(!target||pressed.dataset.planningCancel!==target)pressed.disabled=true;
  return;
 }
 if(!workflow){
  host.innerHTML=authorPlanningMissing?
   '<div class="empty">这条任务对应的创作规划记录不在当前规划历史中，未自动打开其他规划。<button class="ghost-btn" data-planning-latest>查看当前最新规划</button></div>':
   '<div class="studio-planning-empty-card"><div class="studio-planning-empty-copy"><strong>尚未开启分阶段规划流程</strong><p>分阶段规划可引导 AI 依次推进「总纲 → 分卷 → 章纲 → 场景」四步确认，也可以直接使用上方「AI 故事立项工坊」一步起书。</p></div><button type="button" class="ghost-btn" data-planning-empty-start>＋ 开始分阶段规划</button></div>';
  host.querySelector('[data-planning-empty-start]')?.addEventListener('click',()=>actions.beginPlanning?.());
  host.querySelector('[data-planning-latest]')?.addEventListener('click',()=>{
   authorPlanningMissing=false;authorPlanningSelected=null;
   authorLoadPlanning().catch(error=>toast(error.message));
  });
  return;
 }
 const attempt=workflow.attempt;const completed=workflow.status==='completed';const canceled=workflow.status==='canceled';
 const running=['queued','running'].includes(attempt?.status);const unknown=attempt?.status==='unknown';
 const candidateReady=attempt?.status==='complete'&&!completed&&!canceled;
 const stageLabel=authorPlanningStages.find(([key])=>key===workflow.stage)?.[1]||'';
 const status=workflow.applied?'已采用':canceled?'已停止':completed?'四阶段已确认':candidateReady?'候选待确认':
  ({queued:'排队中',running:'生成中',unknown:'请求结果未知',failed:'当前阶段未完成'})[attempt?.status]||'待生成';
 host.innerHTML=`${authorPlanningRows.length>1?`<label class="planning-history">规划记录<select data-planning-history aria-label="规划记录">
  ${authorPlanningRows.map(row=>`<option value="${safeId(row.id)}" ${row.id===workflow.id?'selected':''}>${esc(row.initial?.premise?.slice(0,40)||'规划')} · ${esc(row.created_at)}</option>`).join('')}</select></label>`:''}
  <ol class="planning-steps">${authorPlanningStages.map(([key,label],index)=>
  `<li class="${index<workflow.stage_index?'confirmed':key===workflow.stage&&!completed?'current':''}">${index+1}. ${label}</li>`).join('')}</ol>
  <div class="planning-heading"><span data-planning-status>${esc(status)}</span><div class="plan-actions">
  ${!completed&&!canceled?`<button class="ghost-btn" data-planning-cancel>停止规划</button>`:''}
  ${!completed&&!canceled&&!running&&!unknown&&!candidateReady?`<button class="primary-btn" data-planning-start>${attempt?.status==='failed'?'重做当前阶段':'生成'+stageLabel}</button>`:''}
  ${candidateReady?'<button class="primary-btn" data-planning-confirm>确认本阶段</button>':''}
  ${completed&&!workflow.applied?'<button class="primary-btn" data-planning-apply>采用完整规划</button>':''}
  <button class="ghost-btn" data-planning-refresh title="刷新规划">刷新</button></div></div>
  ${unknown?'<p class="form-error">上次请求是否计费还不明确，已保留记录，未重复发送。</p>':''}
  ${attempt?.error?`<p class="form-error">${esc(attempt.error)}</p>`:''}
  ${canceled&&workflow.cancel_reason?`<p class="modal-help">${esc(workflow.cancel_reason)}</p>`:''}
  <div class="planning-candidate">${authorPlanningPreview(workflow.stage,attempt?.candidate)}</div>
  <p class="form-error" data-planning-error role="alert"></p>`;
 host.querySelector('[data-planning-history]')?.addEventListener('change',event=>{
  authorPlanningSelected=event.target.value;authorLoadPlanning().catch(error=>toast(error.message));
 });
 host.querySelector('[data-planning-refresh]')?.addEventListener('click',()=>authorLoadPlanning().catch(error=>toast(error.message)));
 const action=async(kind,payload)=>{
  const checkAttempt=kind==='start'||kind==='cancel';
  const valid=()=>host.isConnected&&(!checkAttempt||
   (target&&authorPlanningSelected===workflow.id&&attemptKey(authorPlanning)===target));
  if(authorPlanningBusy||!valid())return;
  const actionIdentity=currentWorkspace(),{owner,branch}=actionIdentity;
  let failure='',attemptPending=false;
  const readable=authorReadStillCurrent();
  const previousFailure=host.querySelector('[data-planning-error]');
  if(previousFailure)previousFailure.textContent='';
  authorPlanningBusy=actionIdentity;host.querySelectorAll('button,select').forEach(control=>control.disabled=true);
  try{
   if(authorBlueprintDirty&&!await authorSaveBlueprint())throw new Error('当前规划需要先保存');
   if(!isCurrentWorkspace(actionIdentity)||!valid())return;
   if(kind==='apply'){
    authorBeginBlueprintApply(actionIdentity);
   }
   attemptPending=checkAttempt;
   const result=await authorJSON(`/api/planning-workflows/${encodeURIComponent(workflow.id)}/${kind}`,
    {method:'POST',headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch},body:JSON.stringify(payload)});
   if(!isCurrentWorkspace(actionIdentity))return;
   attemptPending=false;
   if(kind==='apply'){
    if(authorBlueprintApply!==actionIdentity||!authorBlueprintLocked())return;
    authorReceiveAppliedBlueprint(result,workflow.id,workflow.source_version);
   }
   await authorLoadPlanning(owner);scheduleQueue(0);
  }catch(error){
   failure=error.message||'规划操作尚未完成';
   // 另一窗口可能已完成新一轮。重新读取，不能自动重发生成或停止。
   if(attemptPending&&readable()&&host.isConnected&&isCurrentWorkspace(actionIdentity)&&authorPlanningSelected===workflow.id){
    try{await authorLoadPlanning(owner)}
    catch{failure+='。未能刷新规划，请稍后手动刷新。'}
   }
  }finally{
   authorEndBlueprintApply(actionIdentity);
   if(authorPlanningBusy===actionIdentity){
    authorPlanningBusy=false;
    authorRenderPlanning();
    if(failure&&isCurrentWorkspace(actionIdentity)&&authorPlanning?.id===workflow.id&&host.isConnected){
     const errorHost=host.querySelector('[data-planning-error]');
     if(errorHost)errorHost.textContent=failure;
     if(attemptPending)toast(failure);
    }
   }
  }
 };
 const identity={expected_stage:workflow.stage,expected_version:workflow.version};
 // 重做同一阶段不会改变阶段版本。绑定屏幕上这一次，避免另一窗口重做后再发一轮。
 const attemptIdentity={...identity,attempt_id:attempt?.id??null,expected_attempt_status:attempt?.status??null};
 host.querySelector('[data-planning-start]')?.addEventListener('click',()=>action('start',attemptIdentity));
 host.querySelector('[data-planning-confirm]')?.addEventListener('click',()=>action('confirm',
  {...identity,attempt_id:attempt.id,candidate_hash:attempt.candidate_hash}));
 const stop=host.querySelector('[data-planning-cancel]');
 if(stop){
  stop.dataset.planningCancel=target;
  stop.addEventListener('click',()=>action('cancel',attemptIdentity));
 }
 host.querySelector('[data-planning-apply]')?.addEventListener('click',()=>action('apply',{expected_source_version:workflow.source_version}));
 if(authorPlanningBusy?.owner===requestedProject&&authorPlanningBusy.branch===(state.branch_id||'main'))
  host.querySelectorAll('button,select').forEach(control=>control.disabled=true);
}

// 立项提示词只在作者主动保存后才更新全库。编辑中的文字按本窗口、作品、分支和动作暂存。
let authorBlueprintPromptSeq=0;
let authorPromptWrite=null;
const authorPromptDrafts=(()=>{
 const fallback=new Map();
 registerWorkspaceExitCheck('planning-prompt',()=>!!authorPromptWrite||fallback.size>0);
 function read(key){
  try{
   const draft=JSON.parse(fallback.get(key)??windowDrafts.read(key)??'null');
   return typeof draft?.body==='string'&&typeof draft?.base==='string'?draft:null;
  }catch{return null}
 }
 function write(key,body,base){
  const raw=JSON.stringify({body,base});
  if(windowDrafts.write(key,raw)){fallback.delete(key);return true}
  fallback.set(key,raw);
  return false;
 }
 function clear(key){fallback.delete(key);windowDrafts.discard(key)}
 function forget(pid){
  for(const key of fallback.keys())if(key.startsWith(KEY+':'+pid+':'))fallback.delete(key);
 }
 return {read,write,clear,forget,temporary:key=>fallback.has(key)};
})();

// 接口按创建顺序列出模板。实际执行按更新时间选用，时间相同才由后创建的模板优先。
function authorActivePrompt(rows,tab){
 const action=tab==='conception.system'?'planning.conception.system':tab;
 let current=null;
 for(const row of rows){
  if(row.action!==action)continue;
  if(!current||current.is_builtin||(!row.is_builtin&&row.updated_at>=current.updated_at))current=row;
 }
 return current;
}

async function authorMountBlueprintPromptBar(){
 const host=document.querySelector('#studioBlueprintPromptBar');
 if(!host||view!=='blueprint'||!backendOnline||location.protocol==='file:')return;
 const seq=++authorBlueprintPromptSeq,workspace=currentWorkspace();
 const alive=()=>seq===authorBlueprintPromptSeq&&host.isConnected&&view==='blueprint'&&isCurrentWorkspace(workspace);
 const headers={'X-Moyu-Project':workspace.owner,'X-Moyu-Branch':workspace.branch};
 const keyFor=tab=>KEY+':'+workspace.owner+':planning-prompt:'+JSON.stringify([workspace.branch,tab]);
 const loadTemplates=async()=>{
  const data=await authorJSON('/api/prompt-templates',{headers});
  if(!Array.isArray(data?.templates))throw new Error('没有读到可用的提示词清单');
  if(!data.prompt_revision)throw new Error('未读到提示词版本，请重新加载');
  return data;
 };
 // 提示词与规划并行读取。加载时保留同一套标题和控件布局，避免挤走下方正在点击的按钮。
 const promptHead=({loading=false,suites=[],activeSuiteId,activeSuite,savedConc={},expanded=false})=>{
  return `<div class="studio-bp-prompt-head">
    <div class="studio-bp-prompt-copy">
     <div class="studio-bp-prompt-title-row">
      <strong>⚡ 故事立项与大纲提示词控制台</strong>
      ${loading?'<span class="studio-bp-suite-pill studio-bp-prompt-loading" role="status">正在读取大师提示词状态</span>':activeSuite
       ?`<span class="studio-bp-suite-pill is-active">✓ 正文/大纲大师套装：${esc(activeSuite.name)}</span>`
       :'<span class="studio-bp-suite-pill is-warn">尚未启用大师提示词套装</span>'}
      ${(savedConc.system_prompt||savedConc.directions_prompt||savedConc.bible_prompt)
       ?'<span class="studio-bp-suite-pill is-active">💾 立项工坊已启用你的自定义默认提示词</span>'
       :''}
     </div>
     <small>大师套装控制正文续写、润色、大纲与三审模板；上方「立项工坊总编提示词」与工坊内「存为我的默认」将持久生效于四站开书与滚动章纲。</small>
    </div>
    <div class="studio-bp-prompt-actions"${loading?' aria-hidden="true"':''}>
     <select ${loading?'disabled':'id="bpSuiteSelect"'} aria-label="快捷切换大师提示词套装">
      <option value="">${activeSuite?'切换大师提示词套装':'⚡ 启用大师提示词套装'}</option>
      ${suites.map(s=>`<option value="${esc(s.id)}" ${s.id===activeSuiteId?'selected':''}>${esc(s.name)}</option>`).join('')}
     </select>
     <button type="button" class="ghost-btn" ${loading?'disabled':'data-bp-toggle-editor'}>${expanded?'收起编辑':'✏️ 立项提示词'}</button>
     <button type="button" class="ghost-btn" ${loading?'disabled':'data-bp-open-workshop'}>⚡ 提示词工坊</button>
    </div>
   </div>`;
 };
 // 自动恢复草稿、长套装名或失败提示会改变高度。等当前操作松开后再让页面伸缩。
 const keepPressedAction=()=>{
  const pressed=document.querySelector('.planning-workflow button:active');
  if(!pressed)return;
  host.style.height=host.getBoundingClientRect().height+'px';
  host.style.overflow='hidden';
  const events=new AbortController();
  const unlock=()=>{
   events.abort();
   requestAnimationFrame(()=>{host.style.height='';host.style.overflow=''});
  };
  for(const type of ['pointerup','pointercancel','keyup','pagehide'])
   window.addEventListener(type,unlock,{signal:events.signal,capture:true});
  window.addEventListener('blur',unlock,{signal:events.signal});
  pressed.addEventListener('blur',unlock,{signal:events.signal});
 };
 host.innerHTML=promptHead({loading:true});
 try{
  if(authorPromptWrite)await authorPromptWrite.catch(()=>{});
  if(!alive())return;
  const [cat,initial]=await Promise.all([authorFetchConceptionCatalog(true),loadTemplates()]);
  const templates=initial.templates;
  let revision=initial.prompt_revision;
  if(!alive())return;
  if(!cat)throw new Error('暂时不能读取立项提示词和套装，请重新读取');
  const suites=Array.isArray(cat.workshop_suites)?cat.workshop_suites:[];
  const activeSuiteId=cat?.active_suite_id||null;
  const activeSuite=suites.find(s=>s.id===activeSuiteId)||null;
  const savedConc=cat?.saved_prompts||{};
  const defaultSystem=(cat?.presets?.[0]||AUTHOR_FALLBACK_CONCEPTION_PRESETS[0])?.system_prompt||'';
  const tabBodies={
   'planning.stage':{label:'分阶段大纲规划提示词（必须保留 {{stage_label}}）'},
   'ai.task.outline':{label:'卷章推进大纲提示词（ai.task.outline）'},
   'ai.task.brainstorm':{label:'故事立项脑暴提示词（ai.task.brainstorm）'},
   'conception.system':{label:'AI 故事立项工坊 · 总编系统提示词'}
  };
  const bodyFor=(rows,tab)=>authorActivePrompt(rows,tab)?.body??(tab==='conception.system'?defaultSystem:'');
  const tabs=Object.keys(tabBodies);
  for(const tab of tabs)tabBodies[tab].val=bodyFor(templates,tab);
  let activeTab=tabs.find(tab=>authorPromptDrafts.read(keyFor(tab)));
  let expanded=!!activeTab;
  activeTab||=tabs[0];
  let notice='',savingTab='';

  const draftNotice=()=>{
   const key=keyFor(activeTab),draft=authorPromptDrafts.read(key);
   if(authorPromptDrafts.temporary(key))return '暂时不能写入本机，请保持窗口打开并尽快保存或复制本条。';
   if(draft&&draft.base!==tabBodies[activeTab].val)return '已有其他修改，保留了本窗口草稿。保存时请核对。';
   return draft?'本条已暂存在本窗口，尚未应用。':'';
  };
  const updateNotice=()=>{
   if(!alive())return;
   const el=host.querySelector('.studio-bp-prompt-note');
   if(el)el.textContent=notice||draftNotice();
   const save=host.querySelector('[data-bp-save-prompt]');
   const suite=host.querySelector('#bpSuiteSelect');
   if(suite)suite.disabled=!!authorPromptWrite;
   if(save)save.disabled=!!authorPromptWrite;
   const discard=host.querySelector('[data-bp-discard-prompt]');
   if(discard){
    discard.disabled=!!authorPromptWrite;
    discard.hidden=!authorPromptDrafts.read(keyFor(activeTab));
   }
  };
  const savePrompt=async()=>{
   if(authorPromptWrite||!alive()||authorBlueprintLocked())return;
   const tab=activeTab,key=keyFor(tab),field=host.querySelector('#bpPromptTextarea');
   if(!field)return;
   const text=field.value,body=text.trim();
   if(!body){notice='提示词正文不能为空';updateNotice();return}
   const base=authorPromptDrafts.read(key)?.base??tabBodies[tab].val;
   authorPromptDrafts.write(key,text,base);
   savingTab=tab;
   const write=async()=>{
    // 失联后重试也要先取有效版本。已入库的首次新建不能重复创建。
    const latest=await loadTemplates();
    if(!alive())return;
    const remote=bodyFor(latest.templates,tab);
    const writeHeaders={...headers,'X-Moyu-Prompt-Revision':latest.prompt_revision};
    if(remote!==body){
     if(remote!==base&&!confirm('此提示词已有其他修改。用本次提交的内容覆盖当前生效版本？取消可继续保留草稿。'))return;
     if(tab==='conception.system'||tab==='planning.stage'){
      const name=tab==='conception.system'?'system_prompt':'planning_stage_prompt';
      const result=await authorJSON('/api/studio/conception/save-prompt',{
       method:'POST',headers:writeHeaders,body:JSON.stringify({[name]:body})
      });
      if(result?.saved_prompts?.[name]!==body)throw new Error('未能确认新提示词已生效，请重试');
      if(revision===latest.prompt_revision)revision=result.prompt_revision;
     }else{
      const existing=authorActivePrompt(latest.templates,tab);
      const update=existing&&!existing.is_builtin;
      const name=tab==='ai.task.outline'?'大纲任务指令 · 自定义':'立项脑暴指令 · 自定义';
      const url='/api/prompt-templates'+(update?'/'+encodeURIComponent(existing.id):'');
      const saved=await authorJSON(url,{method:update?'PUT':'POST',headers:writeHeaders,
       body:JSON.stringify(update?{body}:{action:tab,name,body})});
      if(!saved?.id||saved.action!==tab||saved.body!==body)throw new Error('未能确认提示词已保存，请重试');
      if(revision===latest.prompt_revision)revision=saved.prompt_revision;
     }
    }
    if(!isCurrentWorkspace(workspace))return;
    authorInvalidateCatalog();
    tabBodies[tab].val=body;
    const current=authorPromptDrafts.read(key);
    const changed=current&&current.body!==text;
    if(changed)authorPromptDrafts.write(key,current.body,body);
    else authorPromptDrafts.clear(key);
    if(!alive())return;
    if(activeTab===tab){
     if(!changed&&field.isConnected&&field.value===text)field.value=body;
     notice=changed?'提交已保存，后来输入的文字还需再次保存。':'已保存并生效。';
    }
    toast('规划与立项提示词已保存');
   };
   const pending=authorPromptWrite=write();
   notice='正在保存提示词…';
   updateNotice();
   try{await pending}
   catch(error){if(alive()){
    const message=error.message||'保存失败';
    if(activeTab===tab)notice=message;
    else toast(message);
   }}
   finally{
    if(authorPromptWrite===pending)authorPromptWrite=null;
    savingTab='';
    if(notice==='正在保存提示词…')notice='';
    updateNotice();
   }
  };
  const renderBar=()=>{
   if(!alive())return;
   const cur=tabBodies[activeTab];
   const draft=authorPromptDrafts.read(keyFor(activeTab));
   host.innerHTML=`${promptHead({suites,activeSuiteId,activeSuite,savedConc,expanded})}
   ${expanded?`<div class="studio-bp-prompt-editor">
    <div class="studio-conception-prompt-tabs" role="tablist">
     <button type="button" role="tab" class="studio-conception-tab" data-bp-ptab="planning.stage" aria-selected="${activeTab==='planning.stage'}">分阶段大纲提示词</button>
     <button type="button" role="tab" class="studio-conception-tab" data-bp-ptab="ai.task.outline" aria-selected="${activeTab==='ai.task.outline'}">卷章大纲提示词</button>
     <button type="button" role="tab" class="studio-conception-tab" data-bp-ptab="ai.task.brainstorm" aria-selected="${activeTab==='ai.task.brainstorm'}">立项脑暴提示词</button>
     <button type="button" role="tab" class="studio-conception-tab" data-bp-ptab="conception.system" aria-selected="${activeTab==='conception.system'}">立项工坊总编提示词</button>
    </div>
    <label class="studio-conception-editor-label">
     <span>${esc(cur.label)} · 保存后本机书库的所有作品共用</span>
     <textarea id="bpPromptTextarea" rows="5" spellcheck="false"></textarea>
    </label>
    <div class="studio-bp-editor-foot">
     <span class="studio-bp-prompt-note" role="status">${esc(notice)}</span>
     <button type="button" class="ghost-btn" data-bp-discard-prompt hidden>放弃本条草稿</button>
     <button type="button" class="primary-btn" data-bp-save-prompt>💾 保存本条提示词</button>
    </div>
   </div>`:(notice?`<p class="studio-bp-prompt-note" role="status">${esc(notice)}</p>`:'')}`;

   host.querySelector('#bpSuiteSelect')?.addEventListener('change',async event=>{
    const select=event.target,sid=select.value;
    if(!sid||authorPromptWrite||!alive()||authorBlueprintLocked()){select.value=activeSuiteId||'';return}
    const pending=authorPromptWrite=authorJSON('/api/studio/prompt-workshop/apply-suite',{
     method:'POST',headers:{...headers,'X-Moyu-Prompt-Revision':revision},body:JSON.stringify({suite_id:sid})
    });
    updateNotice();
    let saved=false;
    try{
     await pending;
     if(!isCurrentWorkspace(workspace))return;
     authorInvalidateCatalog();
     saved=true;
    }catch(error){
     if(alive()){
      select.value=activeSuiteId||'';
      notice=error.message||'切换套装失败';
      toast(notice);
     }
    }finally{
     if(authorPromptWrite===pending)authorPromptWrite=null;
     updateNotice();
    }
    if(saved&&alive()){
     toast('已启用提示词套装，本窗口未提交的提示词仍以草稿保留。');
     void authorMountBlueprintPromptBar();
    }
   });
   host.querySelector('[data-bp-toggle-editor]')?.addEventListener('click',()=>{expanded=!expanded;notice='';renderBar()});
   host.querySelectorAll('[data-bp-ptab]').forEach(btn=>btn.onclick=()=>{activeTab=btn.dataset.bpPtab;notice='';renderBar()});
   const input=host.querySelector('#bpPromptTextarea');
   if(input)input.value=draft?.body??cur.val;
   input?.addEventListener('input',()=>{
    if(!input.isConnected||!alive())return;
    const key=keyFor(activeTab),current=authorPromptDrafts.read(key);
    if(savingTab!==activeTab&&input.value===cur.val)authorPromptDrafts.clear(key);
    else authorPromptDrafts.write(key,input.value,current?.base??cur.val);
    notice='';
    updateNotice();
   });
   input?.addEventListener('keydown',event=>{
    if(!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='s')return;
    event.preventDefault();
    if(!event.isComposing&&event.keyCode!==229&&!event.repeat)void savePrompt();
   });
   host.querySelector('[data-bp-save-prompt]')?.addEventListener('click',savePrompt);
   host.querySelector('[data-bp-discard-prompt]')?.addEventListener('click',()=>{
    if(authorPromptWrite||!alive()||!confirm('放弃本条尚未提交的修改并重新读取生效版本？'))return;
    authorPromptDrafts.clear(keyFor(activeTab));
    void authorMountBlueprintPromptBar();
   });
   updateNotice();
  };
  keepPressedAction();
  renderBar();
 }catch(error){
  if(!alive())return;
  keepPressedAction();
  host.innerHTML=`<p class="form-error" role="alert">${esc(error.message||'暂时不能读取提示词')}</p>
   <button type="button" class="ghost-btn" data-bp-retry-prompt>重新读取提示词</button>`;
  host.querySelector('[data-bp-retry-prompt]').onclick=()=>{if(alive())void authorMountBlueprintPromptBar()};
 }
}

registerWorkspaceAction("beginPlanning",()=>{
 // 打开表单时记录书库版本。可选的两次写入按前一次保存回执接续。
 let promptBase=backendOnline&&location.protocol!=='file:'
  ?authorJSON('/api/prompt-templates').then(data=>data.prompt_revision).catch(()=>null):null;
 return authorForm('新建分阶段规划',`<label>一句话故事<textarea id="planningPremise" maxlength="10000" required>${escTextarea(authorBlueprint?.premise||state.project.summary||'')}</textarea></label>
 <div class="settings-fields"><label>卷数<input id="planningVolumes" type="number" min="1" step="1" value="2" required></label>
 <label>每卷章节<input id="planningChapters" type="number" min="1" step="1" value="2" required></label>
 <label>每章场景<input id="planningScenes" type="number" min="1" step="1" value="2" required></label></div>
 <p class="modal-help">卷数与每卷章节不设小额上限，可按长篇实际体量填写（如 50、100、200 章）；单卷章数很多时，也可用「分卷驾驶舱 → 阶段故事线 / 顺延章纲」分批展开，避免单次模型输出过长。</p>
 <details class="studio-conception-inline-prompt">
  <summary>⚡ 规划提示词设置（可选：一键启用大师套装或微调分阶段规划提示词）</summary>
  <label><span>同步启用大师规划提示词套装（不选则沿用当前生效模板）</span><select id="planningSuiteSelect"><option value="">沿用当前已生效提示词</option>${AUTHOR_MANUAL_SUITE_OPTIONS.filter(([id])=>id).map(([id,label])=>`<option value="${esc(id)}">${esc(label)}</option>`).join('')}</select></label>
  <label><span>自定义分阶段规划提示词（选填，必须保留 {{stage_label}} 占位符）</span><textarea id="planningStageCustomPrompt" rows="3" placeholder="留空沿用当前模板；如需覆盖请包含 {{stage_label}}，例如：只规划本阶段：{{stage_label}}。强化冲突密度与章末追读钩子…"></textarea></label>
 </details>`,async wrap=>{
 const scope=currentWorkspace(),owner=scope.owner;
 const current=()=>wrap.isConnected&&isCurrentWorkspace(scope);
 const headers={'X-Moyu-Project':owner,'X-Moyu-Branch':scope.branch};
 if(!await syncBackend())throw new Error('当前稿件需要先保存');
 if(!current())return;
 if(authorBlueprintDirty&&!await authorSaveBlueprint())throw new Error('当前规划需要先保存');
 if(!current())return;
 const existing=authorPlanningRows.find(row=>row.status==='active');
 if(existing?.status==='active')throw new Error('请先停止当前规划，再开始新规划');
 const chosenSuite=wrap.querySelector('#planningSuiteSelect')?.value||'';
 const customStagePrompt=wrap.querySelector('#planningStageCustomPrompt')?.value.trim()||'';
 const writePrompts=async(path,body)=>{
  const base=await promptBase;
  if(!current())return;
  if(!base)throw new Error('没有读到书库提示词版本，请保留输入并重新打开规划。');
  const saved=await authorJSON(path,{method:'POST',headers:{...headers,'X-Moyu-Prompt-Revision':base},body:JSON.stringify(body)});
  promptBase=saved.prompt_revision;
  authorInvalidateCatalog();
 };
 if(chosenSuite){
  await writePrompts('/api/studio/prompt-workshop/apply-suite',{suite_id:chosenSuite});
  if(!current())return;
 }
 if(customStagePrompt){
  await writePrompts('/api/studio/conception/save-prompt',{planning_stage_prompt:customStagePrompt});
  if(!current())return;
 }
 const initial={premise:wrap.querySelector('#planningPremise').value.trim(),genre:authorBlueprint?.genre||state.project.genre||'',
  audience:authorBlueprint?.audience||'',tone:authorBlueprint?.tone||'',contract:authorBlueprint?.contract||'',
  counts:{volumes:Number(wrap.querySelector('#planningVolumes').value),
   chapters_per_volume:Number(wrap.querySelector('#planningChapters').value),scenes_per_chapter:Number(wrap.querySelector('#planningScenes').value)}};
 const created=await authorJSON('/api/planning-workflows',{method:'POST',headers,body:JSON.stringify({initial})});
 if(!current())return;
 authorPlanningSelected=created.id;
 await authorLoadPlanning(owner);
 if(current())void authorMountBlueprintPromptBar();
},'建立规划');
});

registerWorkspaceAction("openPlanning",id=>{authorPlanningSelected=id;setWorkspaceView('blueprint');render()});
