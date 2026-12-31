'use strict';

// 工作台装配入口。

connectApplication({
 books:{
  switchTo:authorSwitchProject,loadPage:authorLoadPage,showShelf:authorRenderProjects,
  emptyShelf:()=>authorResetToEmptyShelf({skipRender:authorIsHubMode()}),
  preserveDraft:authorPreserveShelfDraft,activate:authorActivateProjectScope,
  refreshProfile:authorRefreshHubProfile,refreshModels:loadAIStatus,
  savePlan:()=>!authorBlueprintDirty||authorSaveBlueprint()
 },
 editor:{
  refreshLibrary:authorRefreshWorkbenchLibrary,showAgent:authorLoadAgent,reviewCandidate:authorSyncLiveTheaterAndAudit,
  showManuscript(){if(authorCenterTarget)authorSetCenterTarget(null)},
  rememberUndo:authorRememberUndo,render:renderAuthorWorkspace,presentCandidate:displayCandidate,
  selectionChanged:()=>globalThis.MoyuAgentChat?.selectionChanged(),
  form:authorForm,hasDialog:authorHasEditorDialog,modelCapabilities:()=>MoyuStudioModelCapabilities.activeCapabilities(),
  refreshKnowledge(){if(authorRefreshWorkbenchKnowledge())authorLoadWorkbenchContext();else render()},
  chooseReference:authorChooseReference,exportMarkdown:markdownExport,editRecord,generate:generateAI
 },
 queue:writingQueueOperations(),
 review:{busy:()=>adopting,compare:showCandidateDifference}
});

// 输入法、撤销和普通输入共用同一个统计结果，只改数字，保留焦点和目录的折叠状态。
document.addEventListener('moyu:editor-counts',event=>{
 const {id,count,total}=event.detail;
 if(view!=='editor'||id!==activeChapter)return;
 const c=chapter(id);if(!c)return;
 if(event.detail.libraryChanged)authorRefreshWorkbenchLibrary({keepScroll:true});
 const {text,label,pct}=authorBookProgress(total);
 const completed=state.chapters.filter(item=>item.status==='完成').length;
 for(const badge of document.querySelectorAll('[data-completed-chapters]')){
  if(badge.textContent!==String(completed))badge.textContent=String(completed);
 }
 for(const row of document.querySelectorAll('.studio-tree-master .studio-tree-progress-row')){
  row.querySelector('span').textContent=text;
  row.querySelector('strong').textContent=label;
  const bar=row.parentElement.querySelector('.studio-tree-progress-bar');
  if(bar){bar.setAttribute('aria-valuenow',String(pct));bar.querySelector('span').style.width=`${pct}%`}
 }
 const status=document.querySelector('#chapterStatus');
 if(status&&status.value!==c.status)status.value=c.status;
 const badge=document.querySelector('#studioEditorChNum');
 if(badge)badge.hidden=authorHasChapterNumPrefix(c.title);
 const index=state.chapters.indexOf(c);
 const title=authorDisplayChapterTitle(c.title,index+1);
 for(const item of document.querySelectorAll(`.chapter-select[data-chapter="${safeId(id)}"][data-chapter-count]`)){
  const delta=count-Number(item.dataset.chapterCount);
  item.dataset.chapterCount=String(count);
  const name=item.querySelector('.studio-ch-title');
  if(name&&name.textContent!==title)name.innerHTML=authorChapterTitleHtml(c.title,index+1);
  item.title=`${title}（${count} 字 · ${c.status}）`;
  const volume=item.closest('.chapter-group')?.querySelector('.studio-volume-head');
  if(volume&&delta){
   const subtotal=Number(volume.dataset.volumeCount)+delta;
   volume.dataset.volumeCount=String(subtotal);
   volume.title=`${volume.dataset.volumeAction} · ${subtotal.toLocaleString()} 字`;
  }
 }
 authorSyncChapterGoalBar(count);
});

function authorBind(){
 authorSyncPortableScope();
 if(view==='backups')void authorRefreshPortableRecovery();
 if(view==='assistant')authorBindAssistant();
 if(view==='blueprint')document.querySelector('#studioBlueprintPromptBar')?.addEventListener('click',event=>{
  if(event.target.closest?.('[data-bp-open-workshop]'))void authorNavigateTo('prompts');
 });
 if(view==='settings'&&!authorIsHubConnectionsMode())globalThis.MoyuAgentSettings?.mount(document.querySelector('#agentSettingsHost'));
 if(view==='editor'){
  authorBindWorkbench();
  const body=document.querySelector('#chapterBody');
  if(body){
   body.oninput=()=>authorEditBody(body.value);
   body.onselect=captureSelection;body.onkeyup=captureSelection;body.onmouseup=captureSelection;
   body.addEventListener('keydown',event=>{
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='z'&&!event.isComposing&&event.keyCode!==229){
     event.preventDefault();authorUndo(event.shiftKey);
    }
   });
  }
  authorBindEditorPreferences(body);
  document.querySelectorAll('[data-format]').forEach(button=>{
   button.onmousedown=event=>event.preventDefault();button.onclick=()=>authorFormat(button.dataset.format);
  });
  document.querySelector('[data-editor-undo]')?.addEventListener('click',()=>authorUndo());
  document.querySelector('[data-editor-redo]')?.addEventListener('click',()=>authorUndo(true));
  document.querySelector('#aiRevise')?.addEventListener('click',reviseAI);
  document.querySelector('#aiOriginal')?.addEventListener('click',showOriginalCandidate);
  authorUpdateUndoControls();
  if(authorFinishing)document.querySelector('[data-action="finishChapter"]')?.setAttribute('disabled','');
 }
 if(view==='plot'){
  document.querySelectorAll('[data-plot-edit]').forEach(button=>button.onclick=()=>{
   const stage=button.dataset.plotStage,index=Number(button.dataset.plotIndex),raw=state.plot[stage][index];
   authorPlotForm(typeof raw==='string'?{text:raw}:raw,stage,index);
  });
  document.querySelectorAll('[data-plot-move]').forEach(button=>button.onclick=()=>{
   const raw=state.plot[button.dataset.plotStage][Number(button.dataset.plotIndex)];authorPlotLifecycle(typeof raw==='string'?{text:raw}:raw);
  });
 }
 if(view==='memory')authorBindMemoryActions();
 if(view==='story'){
  const panel=[...document.querySelectorAll('.story-panel-wide')].find(el=>el.querySelector('h3')?.textContent==='人物状态知识范围');
  if(panel){
   const add=document.createElement('button');add.className='ghost-btn';add.textContent='＋ 人物状态';add.onclick=()=>authorCharacterStateForm();
   panel.querySelector('.panel-title')?.append(add);
   const rows=panel.querySelectorAll('.scope-review-row');
   rows.forEach((row,index)=>{const item=storyMap.character_states?.[index];if(!item)return;const button=document.createElement('button');button.className='ghost-btn';button.textContent='编辑';button.onclick=()=>authorCharacterStateForm(item);row.append(button)});
  }
 }
}

authorPruneWizardBrainstormCandidates();

document.addEventListener('click',event=>{
 const launch=event.target?.closest?.('[data-studio-book-wizard]');
 if(!launch)return;
 event.preventDefault();
 authorOpenBookWizard({mode:launch.dataset.studioBookWizard==='extend'?'extend':'new'});
});

document.querySelector('#studioQuickExportBtn')?.addEventListener('click',()=>authorOpenQuickExportModal());

let authorLastRenderedView=null;

function renderAuthorWorkspace(keepLibraryFilter=false){
 authorDestroyStoryGraph();
 authorDisposeCenterObservers();
 const sameNonEditorView=authorLastRenderedView===view&&view!=='editor';
 const mainEl=document.querySelector('#main');
 const prevMainScroll=sameNonEditorView&&mainEl?mainEl.scrollTop:0;
 const prevWinScroll=sameNonEditorView?(window.scrollY||document.documentElement.scrollTop||0):0;
 authorRememberEditorPosition();authorCheckSelectionContext();
 authorSettingsDispose?.();
 const library=document.querySelector('.workbench-library');
 const libraryScroll=library?.dataset.projectId===requestedProject&&library.dataset.branchId===(state.branch_id||'main')?library.scrollTop:0;
 document.querySelectorAll('[data-author-chapter-report]').forEach(dialog=>dialog.remove());
 authorCancelAgentRefresh();
 authorNextContextRequest();
 authorSyncShelfView();
 const inHubConn=authorIsHubConnectionsMode();
 const inHub=authorIsHubMode();
 document.body.classList.toggle('is-project-hub',inHub);
 document.body.classList.toggle('is-hub-connections',inHubConn);
 const hubModelBtn=document.querySelector('#hubGlobalSettingsBtn');
 if(hubModelBtn){
  hubModelBtn.textContent=inHubConn?'← 返回项目大厅':'⚙️ 模型连接';
  hubModelBtn.title=inHubConn?'返回一级项目启动大厅':'配置全局大模型 API 连接';
 }
 document.body.classList.toggle('is-writing-workbench',view==='editor');
 if(view!=='editor'){authorClearFocusMode();}
 document.body.classList.toggle('workbench-focus',view==='editor'&&(authorFocusModeActive||authorZenModeActive));
 document.body.classList.toggle('studio-zen-mode',view==='editor'&&authorZenModeActive);
 document.body.classList.toggle('workbench-library-collapsed',view==='editor'&&authorReadLibraryCollapsed());
 renderActiveView(keepLibraryFilter?authorRefreshWorkbenchLibrary:null);authorBind();
 if(view==='library'){
  authorRenderProjects();
  const hubSearch=document.querySelector('#hubProjectSearch');
  if(hubSearch){
   hubSearch.oninput=()=>authorFilterShelf(hubSearch.value);
  }
  document.querySelectorAll('[data-hub-restore-backup]').forEach(btn=>btn.onclick=()=>document.querySelector('#backupFileInput')?.click());
 }
 if(view==='settings'){
  document.querySelectorAll('[data-hub-return]').forEach(btn=>btn.onclick=()=>authorExitToProjectHub());
  document.querySelectorAll('[data-hub-open-full-settings]').forEach(btn=>btn.onclick=()=>authorOpenWorkspaceSettings());
  document.querySelectorAll('[data-hub-sync-all-models]').forEach(btn=>btn.onclick=async()=>{
   btn.disabled=true;const prev=btn.textContent;btn.textContent='正在同步到全部作品…';
   try{await authorSyncSharedModelsToProject({syncAll:true,overwrite:true,silent:false})}
   finally{if(btn.isConnected){btn.disabled=false;btn.textContent=prev}}
  });
  if(typeof authorRenderAppUpdateCard==='function')void authorRenderAppUpdateCard({refresh:true});
 }
 if(view==='dashboard')authorBindDashboardView();
 if(view==='plot')authorBindPlotKanban();
 if(view==='world')authorBindWorldView();
 if(view==='references')document.querySelector('[data-studio-batch-extract]')?.addEventListener('click',()=>authorOpenBatchExtractModal());
 if(view==='search')authorEnhanceSearchView();
 if(view==='tasks')authorMountQuotaCard(document.querySelector('#studioTasksQuotaHost'),{withThinkingPreset:false});
 if(view==='story'){authorEnhanceStoryAnalytics();authorEnhanceStoryGraph()}
 if(view!=='editor'){
  document.body.classList.remove('studio-right-results');
 }
 if(!inHub){
  authorEnsureSubpageNav();
  authorEnsureRightPaneChrome();authorBindPaneResizers();authorSyncPaneWidthsToViewport();
  if(view==='editor'&&typeof authorRefreshAutopilotBar==='function')authorRefreshAutopilotBar();
 }else{
  document.body.classList.remove('studio-right-results','studio-right-collapsed');
  for(const handle of document.querySelectorAll('[data-right-pane-reopen],[data-left-pane-reopen]'))handle.hidden=true;
 }
 if(view==='editor'){
  authorRestoreChapterNavigation(libraryScroll);authorRestoreEditorPosition();
 }
 authorSyncTopbarState();
 if(view==='editor')authorLoadEditorBlueprint();
 if(['library','blueprint','settings','backups','references'].includes(view))authorLoadPage();
 globalThis.MoyuAgentChat?.sync();
 if(sameNonEditorView){
  if(mainEl&&prevMainScroll>0)mainEl.scrollTop=prevMainScroll;
  if(prevWinScroll>0)window.scrollTo(0,prevWinScroll);
 }
 authorLastRenderedView=view;
};

authorInitTopbarChrome();

document.querySelector('#editProjectBtn').onclick=()=>authorOpenProjectProfileModal(requestedProject);

document.querySelector('#hubImportBookBtn')?.addEventListener('click',()=>{
 actions.importBook?.();
});

document.querySelector('#hubGlobalSettingsBtn')?.addEventListener('click',()=>{
 if(authorIsHubConnectionsMode())authorExitToProjectHub();
 else authorOpenHubConnections();
});

document.querySelector('#hubRestoreBackupBtn')?.addEventListener('click',()=>{
 document.querySelector('#backupFileInput')?.click();
});

document.querySelectorAll('.nav-item').forEach(button=>{
 button.onclick=()=>authorNavigateTo(button.dataset.view,button.dataset.view==='inbox'?resetWritingInboxPage:null);
});

document.querySelectorAll('.nav-item').forEach(button=>{button.title=button.textContent.trim();button.setAttribute('aria-label',button.textContent.trim())});

authorInitCollapsibleNavGroups();

// 所有页面注册后再恢复上次位置。提前渲染会把尚未注册的全书待办覆盖为正文页。
async function startAuthorWorkspace(){
 if(!workspaceStartup.canStart())return;
 await windowDrafts.ready;
 if(!workspaceStartup.canStart())return;
 restoreInitialManuscript();
 installAgentChat();
 authorRestoreShelfView();
 render();
 if(!authorIsHubMode()){
  authorEnsureRightPaneChrome();
  authorBindPaneResizers();
  authorSyncPaneWidthsToViewport();
 }
 workspaceStartup.finish();
 void hydrate().then(loaded=>{
  if(loaded&&backendOnline&&view==='dashboard')authorRefreshHubProfile(requestedProject);
 });
 void loadAIStatus().catch(()=>{});
}

function bootAuthorWorkspace(){
 if(typeof workspaceStartup==='undefined'){
  const panel=document.querySelector('#studioStartup');
  panel.setAttribute('role','alert');
  panel.querySelector('strong').textContent='启动组件未能载入';
  panel.querySelector('span').textContent='请重新加载。若仍无法打开，请检查应用文件是否完整。';
  return;
 }
 startAuthorWorkspace().catch(error=>{
  workspaceStartup.fail();
  console.error('写作台启动失败',error);
 });
}
if(document.readyState==='loading')window.addEventListener('DOMContentLoaded',bootAuthorWorkspace,{once:true});
else bootAuthorWorkspace();

if(typeof MutationObserver==='function'&&document.body){
 const authorContextModalObserver=new MutationObserver(records=>{
  for(const record of records){
   for(const node of record.addedNodes){
    if(!(node instanceof Element)||node.dataset.referencePreview!=='1')continue;
    const modal=node.querySelector('.context-modal');
    if(!modal)continue;
    modal.querySelectorAll('input[data-profile]').forEach(input=>{
     const lim=typeof CONTEXT_PROFILE_LIMITS==='object'?CONTEXT_PROFILE_LIMITS[input.dataset.profile]:null;
     if(Array.isArray(lim)){input.min=String(lim[0]);input.max=String(lim[1])}
    });
    const caps=MoyuStudioModelCapabilities.activeCapabilities();
    const heading=modal.querySelector('.profile-heading');
    if(heading&&caps.known&&!heading.querySelector('.studio-cap-pill')){
     const pill=document.createElement('span');
     pill.className='studio-cap-pill';
     pill.textContent=`已按 ${caps.model||'当前模型'}（${caps.contextLabel} 上下文）自动放开上限`;
     heading.append(pill);
    }
    const resetBtn=modal.querySelector('[data-profile-reset]');
    if(resetBtn){
     resetBtn.textContent=caps.known?`恢复 ${caps.contextLabel} 最大能力配置`:'恢复默认配置';
     resetBtn.onclick=()=>{
      storage.set(cacheKey(':retrieval-profile'),'');
      const autoProfile=caps.known&&caps.retrievalProfile?caps.retrievalProfile:CONTEXT_PROFILE_DEFAULTS;
      modal.querySelectorAll('[data-profile]').forEach(input=>{
       if(autoProfile[input.dataset.profile]!==undefined)input.value=String(autoProfile[input.dataset.profile]);
      });
     };
    }
   }
  }
 });
 authorContextModalObserver.observe(document.body,{childList:true});
}

setInterval(()=>{if(!backendOnline&&!syncInFlight&&!authorProjectSwitchActive&&!document.hidden&&location.protocol!=='file:')reconnect()},5000);

window.addEventListener('online',()=>reconnect());

document.addEventListener('pointerdown',event=>{
 const settings=document.querySelector('.editor-reading-settings[open]');
 if(settings&&!settings.contains(event.target))settings.open=false;
});

document.addEventListener('keydown',event=>{
 if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
 const key=event.key.toLowerCase();
 if(key!=='escape'&&(!(event.metaKey||event.ctrlKey)||event.shiftKey||event.altKey||!['f','k'].includes(key)))return;
 if(authorHasEditorDialog())return;
 const settings=document.querySelector('.editor-reading-settings[open]');
 if(key==='escape'){
  if(settings){settings.open=false;settings.querySelector('summary').focus()}
  else if(authorZenModeActive&&view==='editor'){authorSetZenMode(false);toast('已退出专注写作模式')}
  return;
 }
 const inEditable=Boolean(event.target?.closest?.('input,textarea,[contenteditable]'));
 if(inEditable&&!event.target.closest('.workbench-manuscript'))return;
 if(key==='f'&&view==='editor'){
  const tools=authorCurrentEditorTools();
  if(tools){event.preventDefault();if(settings)settings.open=false;tools.open()}
 }
 if(key==='k'&&!authorIsHubMode()){
  if(!event.metaKey&&event.ctrlKey&&inEditable)return;
  if(typeof authorOpenChainMemoryModal==='function'){event.preventDefault();authorOpenChainMemoryModal()}
 }
});

document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'){authorRememberEditorPosition();if(draftTimer)cacheDraft()}});

window.addEventListener('pagehide',()=>{authorRememberEditorPosition();if(typeof flushPendingCandidates==='function')flushPendingCandidates()});

function workspaceCloseReasons(){
 const reasons=pendingWorkspaceEdits();
 if(adopting)reasons.push('candidate-adoption');
 if(independentWrite)reasons.push('independent-write');
 if(syncInFlight||earlierWorkspaceWrites.size)reasons.push('saving');
 if(isDirty()||composingEditorBinding())reasons.push('manuscript');
 if(mergePending)reasons.push('merge');
 if(hasUnstoredCandidateEdits()||composingCandidateBinding())reasons.push('candidate');
 if(authorDetailDrafts.unsaved())reasons.push('detail-draft');
 if(authorBlueprintDirty)reasons.push('blueprint');
 if(authorBlueprintLocked())reasons.push('blueprint-apply');
 return reasons;
}
function shouldBlockWorkspaceClose(){return workspaceCloseReasons().length>0}

window.addEventListener('beforeunload',event=>{
 authorRememberEditorPosition();
 if(draftTimer||mergePending||isDirty())cacheDraft();
 if(typeof flushPendingCandidates==='function')flushPendingCandidates();
 authorCacheBlueprint();
 windowDrafts.flush();
 if(shouldBlockWorkspaceClose()){
  watchCandidateAfterClosePrompt();
  event.preventDefault();
  event.returnValue='';
 }
});

MoyuStudioAppUpdater.init();
