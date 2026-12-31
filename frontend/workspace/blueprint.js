'use strict';

// 规划草稿与大纲操作。

let authorBlueprint=null;

let authorBlueprintVersion=null;

let authorBlueprintDirty=false;

let authorBlueprintBase=null;

let authorBlueprintConflict=null;

let authorBlueprintApply=null;

const authorBlueprintFrozen=new WeakMap();

let authorBlueprintTimer=null;

let authorBlueprintPromise=null;

function authorResetBlueprintWrites(){
 clearTimeout(authorBlueprintTimer);authorBlueprintTimer=null;authorBlueprintPromise=null;authorBlueprintApply=null;
}

function authorResetBlueprintState(){
 authorBlueprint=null;authorBlueprintVersion=null;authorBlueprintDirty=false;authorBlueprintBase=null;authorBlueprintConflict=null;
}

let authorEditorBlueprintRequest=null;

function authorCancelBlueprintLoad(){authorEditorBlueprintRequest=null}

function authorBeginBlueprintApply(identity){
 // 助手、规划页、开书和顺延共用同一份稿，换入口也不能接管尚未结束的采用。
 if(authorBlueprintLocked())throw new Error('另一份规划正在采用，请稍候');
 if(authorBlueprintDirty||authorBlueprintPromise||authorBlueprintConflict)
  throw new Error('请先保存或合并当前规划');
 authorBlueprintApply=identity;
 clearTimeout(authorBlueprintTimer);
 authorRenderBlueprint();
}

function authorEndBlueprintApply(identity){
 if(authorBlueprintApply!==identity)return;
 authorBlueprintApply=null;
 authorRenderBlueprint();
}

function authorBlueprintLocked(){
 return authorBlueprintApply?.owner===requestedProject&&authorBlueprintApply.branch===(state.branch_id||'main');
}

// 助手、聊天、规划页和开书向导都从同一份采用记录确认规划和版本。
function authorAppliedWorkflowVersion(workflow,workflowId){
 const version=workflow?.application?.result_version;
 if(typeof workflowId!=='string'||!workflowId.trim()||workflow?.id!==workflowId||workflow.applied!==true||
    !Number.isSafeInteger(version)||version<0)
  throw new Error('未确认本次采用的规划及版本，请核对原任务。');
 return version;
}

function authorAppliedTaskVersion(task,workflowId){
 if(task?.mode!=='plan'||task.status!=='review_ready'||task.restored_read_only)
  throw new Error('未确认本次采用的规划，请核对原任务。');
 return authorAppliedWorkflowVersion(task.planning_workflow,workflowId);
}

function authorReceiveAppliedBlueprint(data,workflowId,expected){
 // 重复确认时，服务可能同时带回采用后的最新版本。不能把别处再次保存的稿当成本次结果。
 const version=authorAppliedWorkflowVersion(data?.workflow,workflowId);
 if(data.applied!==true||version!==data.version||!Number.isSafeInteger(expected)||expected<0||
    version!==expected+1||data.workflow.source_version!==expected||version<authorBlueprintVersion||
    authorBlueprintDirty||authorBlueprintConflict||authorBlueprintPromise)
  throw new Error('无法确认这次采用的内容，请重新读取创作规划后核对。');
 authorReceiveBlueprint(data);
}


function authorBlueprintDraftScope(){
 return cacheKey(`:blueprint:${state.branch_id||state.project?.branch_id||'main'}`);
}
function authorBlueprintDraftKey(){return windowDrafts.member(authorBlueprintDraftScope())}
function authorReadBlueprintDraft(){
 try{return JSON.parse(windowDrafts.read(authorBlueprintDraftScope())||'null')}catch{return null}
}

function authorCacheBlueprint(){
 if(!authorBlueprint)return true;
 const key=authorBlueprintDraftScope();
 if(!authorBlueprintDirty&&!authorBlueprintConflict){windowDrafts.discard(key);return true}
 const ok=windowDrafts.write(key,JSON.stringify({
  blueprint:authorBlueprint,base:authorBlueprintConflict?.base||authorBlueprintBase,version:authorBlueprintVersion
 }));
 if(!ok)toast('浏览器无法保留规划草稿，请保持页面打开并重试保存');
 return ok;
}

function authorStageBlueprint(){
 authorBlueprintDirty=true;
 authorCacheBlueprint();
}
function authorSetBlueprintField(field,value){authorBlueprint[field]=value}
function authorAppendBlueprintVolume(volume){
 authorBlueprint.volumes??=[];
 authorBlueprint.volumes.push(volume);
}
// 按原对象确认仍是打开的那条章纲，在校验完所有分场后才一次性更新。
function authorApplyChapterPlan(volumeId,previous,next){
 if(authorBlueprintLocked()||authorBlueprintPromise||authorBlueprintConflict)throw new Error('请先完成当前规划的保存或合并');
 const volume=authorBlueprint?.volumes?.find(item=>item.id===volumeId);
 if(!volume||(!previous&&!next))throw new Error('未找到对应分卷或章纲');
 const chapters=[...(volume.chapters||[])];
 const index=previous?chapters.indexOf(previous):chapters.length;
 if(index<0||next&&(!next.id||previous&&next.id!==previous.id||chapters.some((row,i)=>i!==index&&row.id===next.id)))
  throw new Error('章纲已变化，请重新打开');
 if(next)chapters[index]=next;
 else chapters.splice(index,1);
 return authorSaveVolumeChange(volume,{...volume,chapters});
}
function authorUpsertVolume(id,title,summary){
 const volume=authorBlueprint.volumes?.find(item=>item.id===id);
 return authorSaveVolumeChange(volume,{...(volume||{id,chapters:[]}),title,summary});
}

// 详情另有自己的本机草稿。规划写入失败时撤回这一卷，避免下次保存别的内容时一并提交。
// 书库版本变化时由 authorReceiveBlueprint 依据新版本处理，不能退回旧快照。
async function authorSaveVolumeChange(previous,next){
 const scope=currentWorkspace(),bp=authorBlueprint,version=authorBlueprintVersion;
 const volumes=bp.volumes??=[];
 const index=previous?volumes.indexOf(previous):volumes.length;
 if(index<0||authorBlueprintLocked()||authorBlueprintPromise||authorBlueprintConflict)
  throw new Error('规划已变化，请重新打开');
 const sent=MoyuSync.copy(next);
 if(previous)volumes[index]=next;
 else authorAppendBlueprintVolume(next);
 authorStageBlueprint();
 const edit=previous?{index,previous,next,sent}:null;
 if(await authorSaveBlueprint({notify:false,edit}))return true;
 if(isCurrentWorkspace(scope)&&authorBlueprint===bp&&authorBlueprintVersion===version&&
    !authorBlueprintConflict&&bp.volumes===volumes&&volumes[index]===next&&MoyuSync.equal(next,sent)){
  if(previous)volumes[index]=previous;
  else volumes.splice(index,1);
  authorBlueprintDirty=!MoyuSync.equal(bp,authorBlueprintBase);
  authorCacheBlueprint();
  authorRenderBlueprint();
 }
 return false;
}

function authorBlueprintChanged(){
 authorBlueprintDirty=true;authorCacheBlueprint();clearTimeout(authorBlueprintTimer);
 authorBlueprintTimer=setTimeout(authorSaveBlueprint,700);
}

function authorReceiveBlueprint(data,draft,edit=null){
 if(Number.isInteger(data?.version)&&Number.isInteger(authorBlueprintVersion)&&data.version<authorBlueprintVersion)return;
 if(!authorHasBlueprintReply(data))throw new Error('未收到完整规划回执，请重新读取');
 const remote=data.blueprint;
 const local=draft?.blueprint;
 // 回执丢失后重新读取的对象字段顺序可能不同，同一份新卷不应误判为两处冲突。
 let merged=local&&!MoyuSync.sameDraft(local,remote)?MoyuSync.merge(draft.base||remote,local,remote):{value:remote,conflicts:[]};
 // 另一窗口已提交不同字段。未确认的详情仍在独立草稿中，不能让它跟着下次保存总纲入库。
 // 同一处发生冲突时继续保留双方版本。若这次修改被后续编辑替换，也不撤回后续编辑。
 if(edit&&!merged.conflicts.length&&local?.volumes?.[edit.index]===edit.next&&MoyuSync.equal(edit.next,edit.sent)){
  const volumes=[...local.volumes];
  volumes[edit.index]=edit.previous;
  merged=MoyuSync.merge(draft.base||remote,{...local,volumes},remote);
 }
 authorBlueprint=merged.value;authorBlueprintVersion=data.version;authorBlueprintBase=MoyuSync.copy(remote);
 authorBlueprintDirty=!MoyuSync.equal(authorBlueprint,remote);
 // 已合并的部分沿用新版本，只有仍在核对的字段保留双方编辑前的值。
 authorBlueprintConflict=merged.conflicts.length?{base:merged.conflictBase??draft.base??remote,remote,conflicts:merged.conflicts}:null;
 authorCacheBlueprint();authorRenderBlueprint();
 if(view==='editor'&&document.querySelector('.workbench-library')){
  editorSurface.refreshLibrary({keepScroll:true,restoreActive:true});
 }
}

async function authorEnsureBlueprintReady({force=false}={}){
 const scope=currentWorkspace(),readable=authorReadStillCurrent();
 if(!force&&!authorBlueprint&&authorEditorBlueprintRequest?.promise){
  try{await authorEditorBlueprintRequest.promise}catch{}
 }
 requireWorkspace(scope);
 if((force||!authorBlueprint)&&backendOnline){
  try{
   const data=await authorJSON('/api/blueprint',{headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'}});
   if(isCurrentWorkspace(scope)&&!authorBlueprintLocked()){
    // 自动刷新不能把有分歧的另一处内容当成已确认的基线。初次加载失败时仍读取本窗口的草稿。
    const draft=authorBlueprintDirty||authorBlueprintConflict
     ?{blueprint:authorBlueprint,base:authorBlueprintConflict?.base||authorBlueprintBase}
     :authorBlueprintVersion==null?authorReadBlueprintDraft():null;
    authorReceiveBlueprint(data,draft);
   }
  }catch{}
 }
 requireWorkspace(scope);
 if(!authorBlueprint&&backendOnline){
  toast('未能读取创作规划，请重试。原有草稿仍保留。');
  return null;
 }
 if(!authorBlueprint){
  authorBlueprint={premise:state.project?.summary||'',genre:state.project?.genre||'',audience:'',tone:'',contract:'',outline:'',volumes:[]};
 }
 if(readable()&&backendOnline&&authorOutlineMeta.scope!==authorOutlineScopeKey()){
  void authorEnsureOutlineMetaReady().then(()=>{if(readable()&&isCurrentWorkspace(scope)&&view==='editor')editorSurface.refreshLibrary({keepScroll:true})});
 }
 return authorBlueprint;
}

async function authorEditMasterOutlineModal(){
 if(authorBlueprintLocked())return toast('正在采用完整规划，请稍候');
 const bp=await authorEnsureBlueprintReady();if(!bp)return;
 authorForm('编辑全书总纲与立项核',`
  <label>一句话核心卖点（总纲核）<textarea id="masterOutlinePremise" rows="3" placeholder="主角是谁、面临什么绝境、金手指与核心爽点是什么">${escTextarea(bp.premise||state.project?.summary||'')}</textarea></label>
  <div class="settings-fields">
   <label>题材流派<input id="masterOutlineGenre" value="${esc(bp.genre||state.project?.genre||'')}" placeholder="例如：诸天无限 / 玄幻"></label>
   <label>基调与节奏<input id="masterOutlineTone" value="${esc(bp.tone||'')}" placeholder="例如：快爽强钩子 / 暗黑悬疑"></label>
  </div>
  <label>全书故事总纲<textarea id="masterOutlineBody" rows="5" placeholder="从开篇破局、中盘升级到终局高潮的主线脉络">${escTextarea(typeof bp.outline==='string'?bp.outline:JSON.stringify(bp.outline||'',null,2))}</textarea></label>
  <label>叙事铁律与创作约定<textarea id="masterOutlineContract" rows="3" placeholder="例如：第三人称限知、不降智、不圣母、每章留硬钩子">${escTextarea(bp.contract||'')}</textarea></label>
 `,async w=>{
  if(authorBlueprintLocked())throw new Error('正在采用完整规划，请稍候');
  authorBlueprint.premise=w.querySelector('#masterOutlinePremise').value.trim();
  authorBlueprint.genre=w.querySelector('#masterOutlineGenre').value.trim();
  authorBlueprint.tone=w.querySelector('#masterOutlineTone').value.trim();
  authorBlueprint.outline=w.querySelector('#masterOutlineBody').value.trim();
  authorBlueprint.contract=w.querySelector('#masterOutlineContract').value.trim();
  authorBlueprintDirty=true;authorCacheBlueprint();
  if(!await authorSaveBlueprint())throw new Error('总纲未保存，草稿已保留');
  if(view==='editor')editorSurface.refreshLibrary({keepScroll:true});
  else authorRenderBlueprint();
 },'保存全书总纲');
}

registerWorkspaceView("blueprint",()=>`${authorPageHead('故事立项与创作规划','<button type="button" class="primary-btn studio-wizard-launch" data-studio-book-wizard>🎯 AI 故事立项工坊</button><button class="ghost-btn" data-action="addVolume">＋ 卷</button><button class="ghost-btn" data-action="materializePlan">建立章节</button><button class="ghost-btn" data-action="saveBlueprint">保存规划</button>')}
 <fieldset id="studioBlueprintPromptBar" class="studio-bp-prompt-bar" aria-label="故事立项与规划提示词控制台" ${authorBlueprintLocked()?'disabled':''}></fieldset>
 <section class="planning-workflow"><div class="planning-heading"><h3>分阶段规划</h3><button class="ghost-btn" data-action="beginPlanning">新规划</button></div>
 <div id="planningWorkflowHost"><div class="empty">正在读取阶段…</div></div></section>
 <div id="blueprintHost"><div class="empty">正在读取规划…</div></div>`);

function authorLoadEditorBlueprint(){
 if(!backendOnline)return;
 const owner=requestedProject,branch=state.branch_id||'main';
 if(owner&&authorOutlineMeta.scope!==`${owner}:${branch}`){
  void authorEnsureOutlineMetaReady().then(()=>{
   if(view==='editor'&&requestedProject===owner&&(state.branch_id||'main')===branch){
    editorSurface.refreshLibrary({keepScroll:true});
   }
  });
 }
 if(authorBlueprint)return;
 if(authorEditorBlueprintRequest?.owner===owner&&authorEditorBlueprintRequest.branch===branch)return;
 const request={owner,branch};authorEditorBlueprintRequest=request;
 request.promise=(async()=>{
  try{
   const data=await authorJSON('/api/blueprint',{headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch}});
   if(authorEditorBlueprintRequest!==request||owner!==requestedProject||branch!==(state.branch_id||'main')||
    authorBlueprint||authorBlueprintDirty||authorBlueprintLocked())return;
   const draft=authorReadBlueprintDraft();
   authorReceiveBlueprint(data,draft);
  }catch{}
  finally{if(authorEditorBlueprintRequest===request)authorEditorBlueprintRequest=null}
 })();
}

function authorRenderBlueprint(){
 // 采用规划期间整体禁用。保留栏内各项自己的保存状态，重新挂载的控件也能随规划一起解除锁定。
 const prompts=document.querySelector('#studioBlueprintPromptBar');
 if(prompts)prompts.disabled=authorBlueprintLocked();
 const host=document.querySelector('#blueprintHost');
 if(!authorBlueprint)return;
 if(!host){
  if(view==='editor')editorSurface.refreshLibrary({keepScroll:true});
  return;
 }
 const b=authorBlueprint;host.innerHTML=`${authorBlueprintConflict?'<p class="form-error">另一处也修改了规划，当前草稿已保留。<button class="ghost-btn" data-blueprint-merge>核对并合并</button></p>':''}<div class="blueprint-fields">
 ${[['premise','一句话故事'],['genre','题材'],['audience','读者'],['tone','风格基调'],['contract','创作约定'],['outline','故事总纲']].map(([key,label])=>
 `<label>${label}${['genre','audience','tone'].includes(key)?`<input data-blueprint-field="${key}" value="${esc(b[key]||'')}">`:
 `<textarea data-blueprint-field="${key}">${escTextarea(typeof b[key]==='string'?b[key]:JSON.stringify(b[key]||'',null,2))}</textarea>`}</label>`).join('')}</div>
 <div class="plan-volumes">${(()=>{const numbers=authorPlanOrder(b.volumes).numbers;return (b.volumes||[]).map((v,vi)=>`<section class="plan-volume" draggable="true" data-drag-volume="${vi}" data-volume-id="${safeId(v.id)}"><header><div class="studio-plan-heading-main"><span class="studio-drag-grip" title="按住拖拽调整分卷顺序" aria-hidden="true">⋮⋮</span><div><h3>${esc(v.title)}</h3><p>${esc(v.summary||'')}</p></div></div>
 <div class="plan-actions"><button class="ghost-btn" data-plan-move="volume" data-index="${vi}" data-direction="-1" title="上移卷" ${vi===0?'disabled':''}>↑</button>
 <button class="ghost-btn" data-plan-move="volume" data-index="${vi}" data-direction="1" title="下移卷" ${vi===b.volumes.length-1?'disabled':''}>↓</button>
 <button class="ghost-btn" data-volume-recap="${safeId(v.id)}" title="汇总本卷各章进展并写入分卷摘要">📜 滚动摘要</button>
 <button class="ghost-btn" data-volume-edit="${safeId(v.id)}">编辑卷</button><button class="ghost-btn" data-plan-add-chapter="${safeId(v.id)}">＋ 章节</button></div></header>
 ${(v.chapters||[]).map((c,ci)=>{const pNum=numbers.get(c.id);return `<div class="plan-chapter" draggable="true" data-drag-chapter="${ci}" data-drag-volume-id="${safeId(v.id)}"><div class="plan-chapter-heading"><div class="studio-plan-heading-main"><span class="studio-drag-grip" title="按住拖拽调整章节顺序或跨卷移动" aria-hidden="true">⋮⋮</span><div><strong>${authorChapterTitleHtml(c.title,pNum)}</strong><p>${esc(c.goal||'')}</p></div></div>
 <div class="plan-actions"><button class="ghost-btn" data-plan-move="chapter" data-volume="${safeId(v.id)}" data-index="${ci}" data-direction="-1" title="上移章节" ${ci===0?'disabled':''}>↑</button>
 <button class="ghost-btn" data-plan-move="chapter" data-volume="${safeId(v.id)}" data-index="${ci}" data-direction="1" title="下移章节" ${ci===v.chapters.length-1?'disabled':''}>↓</button>
 <button class="ghost-btn" data-plan-edit-chapter="${safeId(c.id)}" data-volume="${safeId(v.id)}">编辑</button><button class="ghost-btn" data-plan-add-scene="${safeId(c.id)}" data-volume="${safeId(v.id)}">＋ 场景</button></div></div>
 ${(c.scenes||[]).map((s,si)=>`<div class="plan-scene"><span>${si+1}</span><div><strong>${esc(s.title)}</strong><small>${esc(s.goal||'')} · ${esc(s.pov||c.pov||'')} · ${esc(s.location||'')}</small></div>
 <button class="ghost-btn" data-plan-edit-scene="${safeId(s.id)}" data-chapter="${safeId(c.id)}" data-volume="${safeId(v.id)}">编辑</button></div>`).join('')}</div>`}).join('')}</section>`).join('')})()||'<div class="empty">还没有卷章规划。</div>'}</div>`;
 host.querySelectorAll('[data-blueprint-field]').forEach(input=>input.oninput=()=>{
  if(authorBlueprintLocked())return;
  authorBlueprint[input.dataset.blueprintField]=input.value;authorBlueprintChanged();
 });
 host.querySelectorAll('[data-volume-recap]').forEach(button=>button.onclick=()=>actions.volumeRecap(button.dataset.volumeRecap));
 host.querySelectorAll('[data-volume-edit]').forEach(button=>button.onclick=()=>authorVolumeForm(authorBlueprint.volumes.find(v=>v.id===button.dataset.volumeEdit)));
 host.querySelectorAll('[data-plan-add-chapter]').forEach(button=>button.onclick=()=>authorPlannedChapterForm(button.dataset.planAddChapter));
 host.querySelectorAll('[data-plan-edit-chapter]').forEach(button=>button.onclick=()=>authorPlannedChapterForm(button.dataset.volume,button.dataset.planEditChapter));
 host.querySelectorAll('[data-plan-add-scene]').forEach(button=>button.onclick=()=>authorSceneForm(button.dataset.volume,button.dataset.planAddScene));
 host.querySelectorAll('[data-plan-edit-scene]').forEach(button=>button.onclick=()=>authorSceneForm(button.dataset.volume,button.dataset.chapter,button.dataset.planEditScene));
 host.querySelectorAll('[data-plan-move]').forEach(button=>button.onclick=async()=>{
  if(authorBlueprintLocked())return;
  const rows=button.dataset.planMove==='volume'?authorBlueprint.volumes:authorBlueprint.volumes.find(v=>v.id===button.dataset.volume)?.chapters;
  const i=Number(button.dataset.index),j=i+Number(button.dataset.direction);if(!rows||j<0||j>=rows.length)return;
  [rows[i],rows[j]]=[rows[j],rows[i]];authorBlueprintDirty=true;authorCacheBlueprint();if(await authorSaveBlueprint())authorRenderBlueprint();
 });
 host.querySelector('[data-blueprint-merge]')?.addEventListener('click',authorMergeBlueprint);
 document.querySelectorAll('#blueprintHost input,#blueprintHost textarea,#blueprintHost button,[data-action="addVolume"],[data-action="materializePlan"],[data-action="saveBlueprint"],[data-action="beginPlanning"],[data-planning-empty-start]').forEach(control=>{
  if(authorBlueprintLocked()){if(!authorBlueprintFrozen.has(control))authorBlueprintFrozen.set(control,control.disabled);control.disabled=true}
  else if(authorBlueprintFrozen.has(control)){control.disabled=authorBlueprintFrozen.get(control);authorBlueprintFrozen.delete(control)}
 });
 if(typeof authorBindBlueprintDrag==='function')authorBindBlueprintDrag(host);
}

function authorMergeBlueprint(){
 const pending=authorBlueprintConflict;if(!pending||authorBlueprintLocked())return;
 authorForm('核对规划修改',pending.conflicts.map((conflict,index)=>`<label>${esc(conflict.path)}<select data-blueprint-choice="${index}">
  <option value="local">保留本机草稿</option><option value="remote">使用另一处修改</option></select></label>
  <div class="plan-grid"><pre class="prompt-preview">${esc(JSON.stringify(conflict.local,null,2))}</pre><pre class="prompt-preview">${esc(JSON.stringify(conflict.remote,null,2))}</pre></div>`).join(''),async wrap=>{
  if(pending!==authorBlueprintConflict||authorBlueprintLocked())throw new Error('规划又有修改，请关闭后重新核对');
  const choices={};wrap.querySelectorAll('[data-blueprint-choice]').forEach(select=>{
   const conflict=pending.conflicts[Number(select.dataset.blueprintChoice)];choices[conflict.path]=conflict[select.value];
  });
  const result=MoyuSync.merge(pending.base,authorBlueprint,pending.remote,choices);
  if(result.conflicts.length)throw new Error('规划仍有不同修改，请重新核对');
  authorBlueprint=result.value;authorBlueprintConflict=null;authorBlueprintDirty=true;authorCacheBlueprint();
  if(!await authorSaveBlueprint())throw new Error('合并规划尚未保存，草稿已保留');
  authorRenderBlueprint();
 },'保存合并规划');
}

async function authorSaveBlueprint({notify=true,edit=null}={}){
 if(!authorBlueprint||authorBlueprintLocked())return false;
 if(authorBlueprintConflict){authorCacheBlueprint();authorRenderBlueprint();return false}
 clearTimeout(authorBlueprintTimer);
 if(authorBlueprintPromise){
  const pending=authorBlueprintPromise,saved=await pending;
  if(authorBlueprintPromise===pending)authorBlueprintPromise=null;
  if(!saved)return false;if(authorBlueprintDirty)return authorSaveBlueprint({notify});return true;
 }
 const sent=MoyuSync.copy(authorBlueprint),scope=currentWorkspace(),expected=authorBlueprintVersion;
 authorBlueprintPromise=(async()=>{
 let verifyReceipt=false;
 try{
  const result=await durableOperation('/api/blueprint','PUT',{blueprint:sent,expected_version:expected});
  if(!isCurrentWorkspace(scope))return false;
  // 只补核对服务已经确认的写入。断网或请求被拒仍交由作者确认下一步，例如归卷。
  verifyReceipt=!authorHasBlueprintReply(result)||result.version!==expected+1||!MoyuSync.sameDraft(sent,result.blueprint);
  if(verifyReceipt)
   throw new Error('未收到完整规划回执，请核对后重试');
  authorBlueprint=MoyuSync.merge(sent,authorBlueprint,result.blueprint).value;
  authorBlueprintVersion=result.version;authorBlueprintBase=MoyuSync.copy(result.blueprint);
  authorBlueprintDirty=!MoyuSync.equal(authorBlueprint,result.blueprint);authorCacheBlueprint();
  if(notify)toast('规划已经保存');
  return true;
 }catch(error){
  if(!isCurrentWorkspace(scope))return false;
  authorCacheBlueprint();
  let message='未能确认规划已保存，草稿已保留';
  if(isCurrentWorkspace(scope))try{
   const remote=await authorJSON('/api/blueprint');
   if(!isCurrentWorkspace(scope))return false;
   const matching=MoyuSync.sameDraft(remote.blueprint,sent);
   if(remote.version===expected&&!matching)message='规划未保存，草稿已保留';
   if(remote.version!==authorBlueprintVersion){
    const confirmed=remote.version===expected+1&&matching;
    authorReceiveBlueprint(remote,{blueprint:authorBlueprint,base:authorBlueprintConflict?.base||authorBlueprintBase,version:authorBlueprintVersion},edit);
    if(confirmed&&!authorBlueprintDirty&&!authorBlueprintConflict){
     if(!verifyReceipt){
      toast('书库已有这份规划，操作回执中断，请核对后继续。');
      return false;
     }
     if(notify)toast('已从书库核对，规划已保存');
     return true;
    }
   }
  }catch{}
  if(!isCurrentWorkspace(scope))return false;
  toast(`${message}。${error.message}`);return false;
 }
 })();
 const pending=authorBlueprintPromise;
 try{
  const saved=await pending;
  if(authorBlueprintPromise===pending)authorBlueprintPromise=null;
  if(saved&&authorBlueprintDirty)return authorSaveBlueprint({notify});
  return saved;
 }finally{if(authorBlueprintPromise===pending)authorBlueprintPromise=null}
}

function authorVolumeForm(item){
 if(authorBlueprintLocked())return toast('正在采用完整规划，请稍候');
 if(!authorBlueprint)return toast('请等待规划读取完成');
 let x=MoyuSync.copy(item)||{};authorForm(item?'编辑卷':'新增卷',`<label>卷名<input id="volumeTitle" value="${esc(x.title||'')}" maxlength="500" required></label><label>主要变化<textarea id="volumeSummary">${escTextarea(x.summary||'')}</textarea></label>`,async w=>{
  if(authorBlueprintLocked())throw new Error('正在采用完整规划，请稍候');
  const current=x.id?authorBlueprint.volumes?.find(row=>row.id===x.id):x;
  if(!current||['title','summary'].some(key=>!MoyuSync.equal(current[key],x[key])))
   throw new Error('卷已变化，请保留输入后重新打开核对');
  const v={...current,id:x.id||crypto.randomUUID(),title:w.querySelector('#volumeTitle').value.trim(),summary:w.querySelector('#volumeSummary').value,chapters:current.chapters||[]};
  if(!v.title)throw new Error('请填写卷名');
  authorBlueprint.volumes??=[];if(x.id)authorBlueprint.volumes[authorBlueprint.volumes.indexOf(current)]=v;else authorBlueprint.volumes.push(v);
  x=MoyuSync.copy(v);
  authorBlueprintDirty=true;authorCacheBlueprint();if(!await authorSaveBlueprint())throw new Error('规划未保存，请保留当前页面再重试');if(view==='editor'){authorSelectVolume(v.id);render()}else authorRenderBlueprint();
 });
}

function authorPlannedChapterForm(volumeId,chapterId){
 if(authorBlueprintLocked())return toast('正在采用完整规划，请稍候');
 const v=authorBlueprint?.volumes?.find(v=>v.id===volumeId);if(!v)return;
 let x=MoyuSync.copy(v.chapters?.find(c=>c.id===chapterId))||{};
 if(chapterId&&!x.id)return toast('章节规划已变化，请重新打开');
 authorForm(chapterId?'编辑章节规划':'新增章节规划',`<label>章节标题<input id="planChapterTitle" value="${esc(x.title||'')}" required></label>
 <label>本章目标<textarea id="planChapterGoal">${escTextarea(x.goal||'')}</textarea></label><label>视角<input id="planChapterPov" value="${esc(x.pov||'')}"></label>
 <label>章节出口<textarea id="planChapterHook">${escTextarea(x.hook||'')}</textarea></label>`,async w=>{
  if(authorBlueprintLocked())throw new Error('正在采用完整规划，请稍候');
  const volume=authorBlueprint.volumes?.find(v=>v.id===volumeId);if(!volume)throw new Error('卷已变化，请重新打开规划');
  const current=x.id?volume.chapters?.find(row=>row.id===x.id):x;
  if(!current||['title','goal','pov','hook'].some(key=>!MoyuSync.equal(current[key],x[key])))
   throw new Error('章节规划已变化，请保留输入后重新打开核对');
  const row={...current,id:x.id||crypto.randomUUID(),title:w.querySelector('#planChapterTitle').value.trim(),goal:w.querySelector('#planChapterGoal').value,pov:w.querySelector('#planChapterPov').value,hook:w.querySelector('#planChapterHook').value,scenes:current.scenes||[]};
  if(!row.title)throw new Error('请填写章节标题');
  volume.chapters??=[];if(x.id)volume.chapters[volume.chapters.indexOf(current)]=row;else volume.chapters.push(row);
  x=MoyuSync.copy(row);
  authorBlueprintDirty=true;authorCacheBlueprint();if(!await authorSaveBlueprint())throw new Error('规划未保存，请保留当前页面再重试');authorRenderBlueprint();
 });
}

function authorSceneForm(volumeId,chapterId,sceneId){
 if(authorBlueprintLocked())return toast('正在采用完整规划，请稍候');
 const c=authorBlueprint?.volumes?.find(v=>v.id===volumeId)?.chapters?.find(c=>c.id===chapterId);if(!c)return;
 let x=MoyuSync.copy(c.scenes?.find(s=>s.id===sceneId))||{};
 if(sceneId&&!x.id)return toast('场景已变化，请重新打开');
 authorForm(sceneId?'编辑场景':'新增场景',`<label>场景名<input id="planSceneTitle" value="${esc(x.title||'')}" required></label>
 <label>场景目标<textarea id="planSceneGoal">${escTextarea(x.goal||'')}</textarea></label><label>地点<input id="planSceneLocation" value="${esc(x.location||'')}"></label>
 <label>视角<input id="planScenePov" value="${esc(x.pov||c.pov||'')}"></label>`,async w=>{
  if(authorBlueprintLocked())throw new Error('正在采用完整规划，请稍候');
  const currentChapter=authorBlueprint.volumes?.find(v=>v.id===volumeId)?.chapters?.find(c=>c.id===chapterId);
  if(!currentChapter)throw new Error('章节规划已变化，请重新打开');
  const current=x.id?currentChapter.scenes?.find(row=>row.id===x.id):x;
  if(!current||['title','goal','location','pov'].some(key=>!MoyuSync.equal(current[key],x[key])))
   throw new Error('场景已变化，请保留输入后重新打开核对');
  const row={...current,id:x.id||crypto.randomUUID(),title:w.querySelector('#planSceneTitle').value.trim(),goal:w.querySelector('#planSceneGoal').value,location:w.querySelector('#planSceneLocation').value,pov:w.querySelector('#planScenePov').value};
  if(!row.title)throw new Error('请填写场景名');currentChapter.scenes??=[];if(x.id)currentChapter.scenes[currentChapter.scenes.indexOf(current)]=row;else currentChapter.scenes.push(row);
  x=MoyuSync.copy(row);
  authorBlueprintDirty=true;authorCacheBlueprint();if(!await authorSaveBlueprint())throw new Error('规划未保存，请保留当前页面再重试');authorRenderBlueprint();
 });
}

registerWorkspaceAction("addVolume",()=>authorVolumeForm());

registerWorkspaceAction("saveBlueprint",authorSaveBlueprint);

let authorMaterializingPlan=null;
registerWorkspaceAction("materializePlan",async()=>{
 if(authorMaterializingPlan&&isCurrentWorkspace(authorMaterializingPlan))return toast('正在同步卷章，请稍候');
 if(!authorBlueprint)return toast('请等待规划读取完成');
 const scope=currentWorkspace(),here=currentNavigation();
 authorMaterializingPlan=scope;
 try{
  if(!await authorSaveBlueprint()||!here())return;
  const expected=authorBlueprintVersion,base=authorBlueprintBase;
  const result=await durableOperation('/api/blueprint/materialize','POST',{expected_version:expected},here);
  if(!isCurrentWorkspace(scope))return;
  // 建章会写回章节编号并推进规划版本。编辑页已有规划时不会再读，必须接收这份回执。
  const linked=authorHasBlueprintReply(result)&&result.version===expected+1&&
   result.blueprint.volumes.length===base.volumes.length&&result.blueprint.volumes.every((vol,i)=>{
    const sent=base.volumes[i];
    return vol.id===sent.id&&vol.chapters.length===sent.chapters.length&&
     vol.chapters.every((plan,j)=>plan.id===sent.chapters[j].id&&plan.chapter_id);
   });
  if(!linked)throw new Error('未收到完整建章回执，请重新读取规划并核对目录');
  const draft=authorBlueprintDirty||authorBlueprintConflict?
   {blueprint:authorBlueprint,base:authorBlueprintConflict?.base||base}:null;
  authorReceiveBlueprint(result,draft);
  if(here()){render();toast('卷章计划已接入正文目录')}
 }catch(error){if(here())toast(`章节建立结果请核对：${error.message}`)}
 finally{if(authorMaterializingPlan===scope)authorMaterializingPlan=null}
});

function authorBindBlueprintDrag(host){
 if(!host||!authorBlueprint||authorBlueprintLocked())return;
 let drag=null;
 const clearMarks=()=>host.querySelectorAll('.is-dragging,.is-drop-target').forEach(el=>el.classList.remove('is-dragging','is-drop-target'));
 host.querySelectorAll('[data-drag-volume]').forEach(volEl=>{
  const vi=Number(volEl.dataset.dragVolume);
  const volId=volEl.dataset.volumeId;
  volEl.addEventListener('dragstart',event=>{
   if(event.target.closest?.('[data-drag-chapter]'))return;
   drag={kind:'volume',index:vi,volumeId:volId};
   volEl.classList.add('is-dragging');
   try{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',JSON.stringify(drag))}catch{}
  });
  volEl.addEventListener('dragend',()=>{clearMarks();drag=null});
  volEl.addEventListener('dragover',event=>{
   if(!drag)return;
   if(drag.kind==='volume'&&drag.index===vi)return;
   event.preventDefault();
   try{event.dataTransfer.dropEffect='move'}catch{}
   volEl.classList.add('is-drop-target');
  });
  volEl.addEventListener('dragleave',event=>{if(!volEl.contains(event.relatedTarget))volEl.classList.remove('is-drop-target')});
  volEl.addEventListener('drop',async event=>{
   if(!drag)return;
   if(drag.kind==='chapter'&&event.target.closest?.('[data-drag-chapter]'))return;
   event.preventDefault();clearMarks();
   if(authorBlueprintLocked())return;
   if(drag.kind==='volume'&&drag.index!==vi){
    authorBlueprint.volumes=MoyuStudioReorder.reorderList(authorBlueprint.volumes,drag.index,vi);
    authorBlueprintDirty=true;authorCacheBlueprint();
    if(await authorSaveBlueprint()){authorRenderBlueprint();toast('分卷顺序已更新')}
   }else if(drag.kind==='chapter'){
    authorBlueprint.volumes=MoyuStudioReorder.moveChapter(authorBlueprint.volumes,drag.volumeId,drag.index,volId,null);
    authorBlueprintDirty=true;authorCacheBlueprint();
    if(await authorSaveBlueprint()){authorRenderBlueprint();toast('章节已移动到目标分卷')}
   }
   drag=null;
  });
 });
 host.querySelectorAll('[data-drag-chapter]').forEach(chEl=>{
  const ci=Number(chEl.dataset.dragChapter);
  const volId=chEl.dataset.dragVolumeId;
  chEl.addEventListener('dragstart',event=>{
   event.stopPropagation();
   drag={kind:'chapter',index:ci,volumeId:volId};
   chEl.classList.add('is-dragging');
   try{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',JSON.stringify(drag))}catch{}
  });
  chEl.addEventListener('dragend',()=>{clearMarks();drag=null});
  chEl.addEventListener('dragover',event=>{
   if(!drag||drag.kind!=='chapter')return;
   if(drag.volumeId===volId&&drag.index===ci)return;
   event.preventDefault();event.stopPropagation();
   try{event.dataTransfer.dropEffect='move'}catch{}
   chEl.classList.add('is-drop-target');
  });
  chEl.addEventListener('dragleave',event=>{if(!chEl.contains(event.relatedTarget))chEl.classList.remove('is-drop-target')});
  chEl.addEventListener('drop',async event=>{
   if(!drag||drag.kind!=='chapter')return;
   if(drag.volumeId===volId&&drag.index===ci)return;
   event.preventDefault();event.stopPropagation();clearMarks();
   if(authorBlueprintLocked())return;
   authorBlueprint.volumes=MoyuStudioReorder.moveChapter(authorBlueprint.volumes,drag.volumeId,drag.index,volId,ci);
   authorBlueprintDirty=true;authorCacheBlueprint();
   if(await authorSaveBlueprint()){authorRenderBlueprint();toast('章节顺序已更新')}
   drag=null;
  });
 });
}
