'use strict';

// 切换作品、激活与失败回退。

let authorHubProfileFetchSeq=0;

function authorInvalidateHubProfile(){++authorHubProfileFetchSeq}

// 详情的后台刷新和书架页读的是同一份列表。谁先返回不应决定最终书架。
function authorBeginShelfRead(){
 const seq=++authorHubProfileFetchSeq,projects=authorProjects,current=authorReadStillCurrent();
 return ()=>seq===authorHubProfileFetchSeq&&projects===authorProjects&&current();
}

async function authorReadShelf(path='/api/studio/projects/hub'){
 const data=await authorJSON(path);
 const ids=new Set();
 if(!Array.isArray(data?.projects)||data.projects.some(p=>{
  if(typeof p?.id!=='string'||!safeId(p.id)||ids.has(p.id))return true;
  ids.add(p.id);return false;
 }))
  throw new Error('书架列表不完整，请重新读取');
 return data;
}

function authorClearProjectLocalDraft(pid){
 if(!pid)return;
 windowDrafts.forgetProject(pid);
 forgetInstructionDrafts(pid);
 authorDetailDrafts.forget(pid);
 authorPromptDrafts.forget(pid);
 authorForgetChapterNotes(pid);
 try{
  const root=`${KEY}:${pid}`,prefix=root+':';
  localStorage.removeItem(root);
  for(let i=localStorage.length-1;i>=0;i--){
   const k=localStorage.key(i);
   if(k&&k.startsWith(prefix))localStorage.removeItem(k);
  }
  const openedMap=authorReadLastOpenedMap();
  if(openedMap&&Object.prototype.hasOwnProperty.call(openedMap,pid)){
   delete openedMap[pid];
   localStorage.setItem(AUTHOR_HUB_RECENT_KEY,JSON.stringify(openedMap));
  }
 }catch{}
}

function authorConfirmLeavingReview(){
 if(!MoyuProseReview.hasPending())return true;
 if(MoyuProseReview.isSaving()){
  toast('精修正在保存，请稍后再切换作品。');return false;
 }
 return confirm('本窗口还有未保存或待核对的精修选择。切换作品将放弃这些选择，已提交的修改不会撤回。仍要切换吗？');
}

function authorPreserveShelfDraft(){
 if(authorDeferWizardRecovery()||editorCompositionBlocksNavigation())return false;
 // 刚输入的内容可能仍在等待写入。旧书已不在书架时，不能再向书库提交它。
 if(draftHasContent&&(draftTimer||mergePending||isDirty())&&!cacheDraft()){
  saveIndicator();toast('无法保留当前离线稿，请先另存稿件。');return false;
 }
 if(authorBlueprintDirty&&!authorCacheBlueprint())return false;
 flushPendingCandidates();
 if(hasUnstoredCandidateEdits()){
  toast('本页候选修改尚未保存，已暂停自动切书。请先复制留存。');return false;
 }
 return authorConfirmLeavingReview();
}

function authorResetToEmptyShelf({skipRender=false,discardDraft=false}={}){
 if(!discardDraft&&!authorPreserveShelfDraft())return false;
 authorClearShelfOverview();
 try{sessionStorage.removeItem(AUTHOR_HUB_SESSION_KEY)}catch{}
 authorActivateProjectScope('','main',{
  empty_workspace:true,
  project:{id:'',title:'暂无写作项目',summary:'',genre:'',goal:50000,book_status:'writing'},
  branch_id:'main',
  branches:[],
  version:0,
  head_revision:'',
  chapters:[],
  records:[],
  memory:[],
  plot:{setup:[],develop:[],payoff:[]}
 });
 authorReturnToSafeShelf();
 if(typeof saveIndicator==='function')saveIndicator();
 if(!skipRender)render();
 if(view==='library'){
  const badge=document.querySelector('#studioHubTotalCount');
  if(badge)badge.textContent='0';
  bookNavigation.showShelf();
 }
 globalThis.MoyuAgentChat?.sync?.();
 return true;
}

function authorHealStaleRequestedProject(projects,{missingBranch=false}={}){
 if(!Array.isArray(projects))return false;
 if(!projects.length){
  const alreadyEmpty=!requestedProject&&state?.empty_workspace===true;
  const inSafeHub=view==='library'||(view==='settings'&&authorHubReturnSettings);
  if(alreadyEmpty&&inSafeHub){
   if(view==='library'){
    const badge=document.querySelector('#studioHubTotalCount');
    if(badge)badge.textContent='0';
    bookNavigation.showShelf();
   }
   return false;
  }
  if(!authorResetToEmptyShelf({skipRender:inSafeHub}))return false;
  return !inSafeHub;
 }
 const remembered=requestedProject&&projects.find(p=>p?.id===requestedProject);
 if(remembered&&(!missingBranch||!remembered.branch_id||remembered.branch_id===state.branch_id))return false;
 const fallback=remembered||projects.find(p=>!p.archived)||projects[0];
 if(!fallback?.id)return false;
 if(!authorPreserveShelfDraft())return false;
 authorActivateProjectScope(fallback.id,fallback.branch_id);
 if(!authorIsHubMode())authorExitToProjectHub();
 try{
  const entered=sessionStorage.getItem(AUTHOR_HUB_SESSION_KEY)||'';
  if(entered&&!projects.some(p=>p?.id===entered))sessionStorage.removeItem(AUTHOR_HUB_SESSION_KEY);
 }catch{}
 // 每次切换都发起自己的读取，hydrate 会忽略迟到的旧响应。
 void hydrate().then(async loaded=>{
  if(!loaded||requestedProject!==fallback.id)return;
  if(backendOnline)await loadAIStatus().catch(()=>{});
  if(requestedProject!==fallback.id)return;
  globalThis.MoyuAgentChat?.sync?.();
  if(view==='library')bookNavigation.showShelf();
  // 换书读回已加载新设置时，迟到的模型状态不能再次覆盖正在编辑的连接。
  else if(view==='settings'&&!document.querySelector('#settingsHost #modelSettings'))await bookNavigation.loadPage();
 }).catch(()=>{});
 return true;
}

async function authorRefreshHubProfile(pid=requestedProject,{recover=false,missingBranch=false}={}){
 if(pid!==requestedProject||!authorBackgroundReadsAllowed()||(!backendOnline&&!recover)||location.protocol==='file:')return;
 const current=authorBeginShelfRead();
 try{
  const data=await authorReadShelf();
  if(!current()||pid!==requestedProject)return;
  authorCacheHubProjects(data.projects,data.summary);
  authorHealStaleRequestedProject(data.projects,{missingBranch});
  if(view==='library')bookNavigation.showShelf();
  else if(view==='dashboard'&&(!pid||pid===requestedProject))render();
 }catch{
  // 此次刷新可能已经取代书架页的读取。失败时也要有备用列表和手动重试入口。
  if(current()&&pid===requestedProject&&view==='library')
   await bookNavigation.loadPage({backupShelf:true,missingBranch});
 }
}

let authorSwitchChain=Promise.resolve();

function authorSwitchProject(id){
 const switching=authorSwitchChain.catch(()=>{}).then(()=>authorPerformProjectSwitch(id));
 authorSwitchChain=switching.catch(()=>{});return switching;
}

// 手动切书、自动回退和删除后的接续必须同时更换稿件、保存基线与缓存位置。
function authorActivateProjectScope(id,branch,emptyState=null){
 for(const id of ['studioRecycleModal','studioToolkitModal','studioBatchRunnerModal','studioBatchExtractModal'])
  document.querySelector('#'+id+' [data-close]')?.click();
 authorResetPlotState();
 authorCancelBlueprintLoad();
 authorNextPageLoad();authorInvalidateHubProfile();
 document.querySelector('[data-merge-dialog]')?.remove();
 authorDisposeCenterObservers();
 authorPruneEditorHistory(id);
 MoyuStudioEditorialAudit.clearHistory();
 invalidateReferenceScope();
 authorInvalidatePortablePreview();
 authorDestroyStoryGraph();
 authorChainModalClose?.('scope');
 authorBookWizardClose?.(authorIsHubMode()&&!authorProjectSwitchActive?'shelf-refresh':'project-switch');
 authorRollingOutlineClose?.();
 MoyuProseReview.close();
 authorCloseSelectionTools();
 authorResetLiveStream();
 authorClearCenterTarget();
 authorResetOutline();
 authorResetEditorial();
 authorClearRewriteState();
 authorAbortPrivateStreams();
 authorResetMemoryGraph();
 replaceWorkspaceData(id,branch,emptyState);
 authorResetBlueprintWrites();
 authorInvalidateCatalog();
 try{
  if(location.protocol==='http:'||location.protocol==='https:'){
   const nextUrl=new URL(location.href);
   if(id){
    nextUrl.searchParams.set('project',id);
    nextUrl.searchParams.set('branch',state.branch_id||'main');
   }else{
    nextUrl.searchParams.delete('project');nextUrl.searchParams.delete('branch');
   }
   window.history.replaceState(null,'',nextUrl.pathname+nextUrl.search+nextUrl.hash);
  }
 }catch{}
 authorResetBlueprintState();
 authorInvalidateSettings();
 authorResetWorldFilter();
 focusInboxAgent(null);
 authorClearPlanning();

}

let authorProjectSwitchActive=false;

async function authorPerformProjectSwitch(id){
 if(editorCompositionBlocksNavigation())return false;
 authorProjectSwitchActive=true;
 try{
 if(id===requestedProject){
  const loaded=backendOnline&&state.project.id===id||await hydrate();
  if(id!==requestedProject)return false;
  authorMarkProjectEntered(id);
  setWorkspaceView('editor');render();
  if(loaded&&aiStatus.readState&&aiStatus.readState!=='loading')await loadAIStatus();
  authorRefreshHubProfile(id);
  return !!loaded&&backendOnline&&requestedProject===id&&state.project.id===id;
 }
 // 另一窗口若异常结束，可能没有机会发出 pagehide。重新查看窗口锁后再接管离线稿。
 await windowDrafts.clearAbandonedWriters(id);
 if(requestedProject&&backendOnline&&!await syncBackend()){toast('当前草稿需要先保存或合并，切换已暂停');return false}
 if(authorBlueprintDirty&&!await authorSaveBlueprint())return false;
 // 保存等待期间，作者也可能刚刚开始输入下一句。
 if(editorCompositionBlocksNavigation())return false;
 if(!cacheDraft()&&(isDirty()||mergePending||draftCache?.pending)){
  saveIndicator();
  toast('当前草稿未能保存，已暂停切换作品。请先另存稿件。');
  if(desktopOffline)showDesktopRecovery();
  return false;
 }
 flushPendingCandidates();
 if(hasUnstoredCandidateEdits()&&!confirm('本页有候选修改尚未保存，切换作品后可能无法取回。建议先取消，核对候选并另存需要保留的文字。仍要切换吗？'))return false;
 if(!authorConfirmLeavingReview())return false;
 authorActivateProjectScope(id,authorProjects.find(p=>p.id===id)?.branch_id);
 authorMarkProjectEntered(id);
 setWorkspaceView('editor');render();const loaded=await hydrate();if(loaded){await loadAIStatus();authorRefreshHubProfile(id)}scheduleQueue(0);
 return !!loaded&&backendOnline&&requestedProject===id&&state.project.id===id;
 }finally{
  authorProjectSwitchActive=false;
 }
}

async function authorOpenCommittedProject(project,wrap,label){
 authorRememberProject(project);authorLockCommittedForm(wrap);
 let opened=false;
 try{opened=await authorSwitchProject(project.id)}catch{}
 if(opened)return;
 authorBindOpenRetry(wrap,project);
 wrap.querySelector('[type="submit"],[data-import-confirm]').textContent='重新打开作品';
 throw new Error(`${label}已经保存，但暂时无法打开。请重新打开这份作品，原作品继续保留。`);
}
