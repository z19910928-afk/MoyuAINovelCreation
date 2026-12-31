'use strict';

// 三栏布局。

let authorWorkbenchResultsOpen=false;

function authorSetResultsOpen(open){authorWorkbenchResultsOpen=!!open}

let authorWorkbenchResultsSection='workbenchCandidateSection';

function authorRevealWorkbenchSection(id,behavior='auto'){
 const panel=document.querySelector('#workbenchResults'),section=document.getElementById(id);
 if(!panel||!section)return;
 authorWorkbenchResultsOpen=true;authorWorkbenchResultsSection=id;panel.hidden=false;
 try{sessionStorage.setItem('moyu.studio.explicitResults','1')}catch{}
 if(typeof authorSetRightPaneMode==='function')authorSetRightPaneMode('results',{uncollapse:true});
 panel.querySelectorAll('.workbench-rail-section').forEach(item=>item.hidden=item!==section);
 panel.querySelectorAll('[data-rail-section]').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.railSection===id)));
 panel.querySelector('.workbench-rail-scroll')?.scrollTo({top:0,behavior});
 if(id==='workbenchAgentSection')editorSurface.showAgent();
}

let authorPaneResizeGlobalsBound=false;

function authorSyncRightReopenStatus(mode='idle',val=0){
 const reopen=document.querySelector('[data-right-pane-reopen]');
 if(!reopen)return;
 if(mode==='streaming'){
  reopen.textContent=val>0?`✦ AI 助手 · ✍️ ${val}字`:'✦ AI 助手 · ✍️ 创作中';
  reopen.classList.add('is-busy');
 }else if(mode==='audited'&&typeof val==='number'){
  reopen.textContent=`✦ AI 助手 · ${val}分`;
  reopen.classList.remove('is-busy');
 }else{
  reopen.textContent='✦ AI 助手';
  reopen.classList.remove('is-busy');
 }
}

// 只有焦点所在的面板将要消失时才交接，后台刷新不得抢走正文选区。
function authorFocusRightControl(collapsed){
 const selector=collapsed?'[data-right-pane-reopen]':document.body.classList.contains('studio-right-results')?
  '#workbenchResults [data-workbench-results-close]':view==='editor'?
  '#agentChat [data-right-pane-tab="results"]':'#agentChat [data-right-pane-collapse]';
 document.querySelector(selector)?.focus({preventScroll:true});
}

function authorSetRightCollapsed(collapsed,{persist=true,userAction=false}={}){
 const flag=!!collapsed;
 if(userAction)authorRememberRightIntent(flag);
 if(persist){
  try{localStorage.setItem(AUTHOR_RIGHT_COLLAPSED_KEY,flag?'1':'0')}catch{}
 }
 const wasCollapsed=document.body.classList.contains('studio-right-collapsed');
 const active=!authorIsHubMode()&&flag;
 const transfer=wasCollapsed!==active&&document.activeElement?.closest(
  active?'#agentChat,#workbenchResults':'[data-right-pane-reopen]');
 document.body.classList.toggle('studio-right-collapsed',active);
 if(wasCollapsed&&!active){
  requestAnimationFrame(()=>globalThis.MoyuAgentChat?.onRevealed?.());
 }
 const btn=document.querySelector('[data-workbench-right-toggle]');
 if(btn){
  btn.setAttribute('aria-pressed',String(active));
  btn.textContent=active?'展开灵感助手':'收起灵感助手';
 }
 const reopen=document.querySelector('[data-right-pane-reopen]');
 if(reopen){
  reopen.hidden=!active||authorIsHubMode()||(view==='editor'&&(authorFocusModeActive||authorZenModeActive));
 }
 if(transfer)authorFocusRightControl(active);
}

function authorSetRightPaneMode(mode,{uncollapse=true,clearExplicit=false}={}){
 authorSelectRightMode(mode);
 if(authorRightPaneMode==='chat'&&clearExplicit){try{sessionStorage.removeItem('moyu.studio.explicitResults')}catch{}}
 if(uncollapse)authorSetRightCollapsed(false,{persist:true,userAction:true});
 const isResults=view==='editor'&&authorRightPaneMode==='results';
 const transfer=document.activeElement?.closest(isResults?'#agentChat':'#workbenchResults');
 authorSetResultsOpen(isResults);
 const panel=document.querySelector('#workbenchResults');
 if(panel)panel.hidden=!isResults;
 document.body.classList.toggle('studio-right-results',isResults);
 if(transfer)authorFocusRightControl(false);
 if(isResults&&typeof authorRenderWorkbenchTraceSlot==='function')authorRenderWorkbenchTraceSlot();
 document.querySelectorAll('[data-right-pane-tab]').forEach(btn=>{
  btn.setAttribute('aria-selected',String(btn.dataset.rightPaneTab===authorRightPaneMode));
 });
}

function authorSyncRightPaneAuditBadge(audit){
 document.querySelectorAll('[data-right-pane-tab="results"]').forEach(btn=>{
  const old=btn.querySelector('.studio-right-badge');
  if(audit&&typeof audit.total_score==='number'){
   const badge=old||document.createElement('span');
   const passed=audit.executive_editor?.verdict==='approve'||audit.total_score>=80;
   const tone=passed?'is-pass':(audit.total_score>=65?'is-warn':'is-fail');
   const style=`studio-right-badge ${tone}`,label=`${audit.total_score}分`;
   if(badge.className!==style)badge.className=style;
   if(badge.textContent!==label)badge.textContent=label;
   if(!old)btn.append(badge);
  }else old?.remove();
 });
}

function authorEnsureRightPaneChrome(){
 const sidebar=document.querySelector('.sidebar');
 if(sidebar&&!sidebar.querySelector('[data-pane-resizer="nav"]')){
  const navHandle=document.createElement('div');
  navHandle.className='studio-pane-resizer is-nav';
  navHandle.dataset.paneResizer='nav';
  navHandle.setAttribute('role','separator');
  navHandle.setAttribute('aria-orientation','vertical');
  navHandle.setAttribute('tabindex','0');
  navHandle.title='左右拖动调整左侧导航宽度（双击恢复默认）';
  navHandle.setAttribute('aria-label','调整左侧导航宽度');
  sidebar.append(navHandle);
 }
 const chatHost=document.querySelector('#agentChat');
 if(chatHost){
  if(!chatHost.querySelector('[data-pane-resizer="right"]')){
   const handle=document.createElement('div');
   handle.className='studio-pane-resizer is-right';
   handle.dataset.paneResizer='right';
   handle.setAttribute('role','separator');
   handle.setAttribute('aria-orientation','vertical');
   handle.setAttribute('tabindex','0');
   handle.title='左右拖动调整灵感助手宽度（双击恢复默认）';
   handle.setAttribute('aria-label','调整灵感助手宽度');
   chatHost.prepend(handle);
  }
  chatHost.querySelector('[data-right-mode-bar]')?.remove();
  chatHost.querySelector('#studioRightAiDock')?.remove();
  if(view!=='editor'){
   const floatSel=document.querySelector('#studioSelectionMenu');
   if(floatSel)floatSel.hidden=true;
  }
  const headActions=chatHost.querySelector('.agent-chat-head-actions');
  if(headActions){
   let archiveBtn=headActions.querySelector('[data-right-pane-tab="results"]');
   if(!archiveBtn){
    archiveBtn=document.createElement('button');
    archiveBtn.type='button';
    archiveBtn.className='studio-head-archive-btn';
    archiveBtn.dataset.rightPaneTab='results';
    archiveBtn.setAttribute('aria-selected','false');
    archiveBtn.title='查看本章档案：审校报告、AI 参考依据与任务记录';
    archiveBtn.setAttribute('aria-label','查看本章档案：审校报告、参考依据与任务记录');
    archiveBtn.textContent='档案';
    headActions.prepend(archiveBtn);
   }
   archiveBtn.hidden=view!=='editor';
   if(!headActions.querySelector('[data-right-pane-collapse]')){
    const colBtn=document.createElement('button');
    colBtn.type='button';
    colBtn.className='agent-chat-icon studio-chat-head-collapse';
    colBtn.dataset.rightPaneCollapse='';
    colBtn.title='收起 AI 助手侧栏';
    colBtn.setAttribute('aria-label','收起 AI 助手侧栏');
    colBtn.textContent='⇥';
    headActions.append(colBtn);
   }
  }
 }
 const workspace=document.querySelector('.workspace');
 if(workspace&&!workspace.querySelector('[data-right-pane-reopen]')){
  const reopen=document.createElement('button');
  reopen.type='button';
  reopen.className='studio-right-reopen-pill';
  reopen.dataset.rightPaneReopen='';
  reopen.title='展开 AI 助手侧栏';
  reopen.setAttribute('aria-label','展开 AI 助手侧栏');
  reopen.textContent='✦ AI 助手';
  reopen.hidden=true;
  workspace.append(reopen);
 }
 if(workspace&&!workspace.querySelector('[data-left-pane-reopen]')){
  const leftReopen=document.createElement('button');
  leftReopen.type='button';
  leftReopen.className='studio-left-reopen-pill';
  leftReopen.dataset.leftPaneReopen='';
  leftReopen.title='展开章节目录栏';
  leftReopen.setAttribute('aria-label','展开章节目录栏');
  leftReopen.textContent='📑 目录';
  leftReopen.hidden=true;
  workspace.append(leftReopen);
 }
 document.querySelectorAll('[data-right-pane-tab]').forEach(btn=>{
  btn.onclick=()=>{
   if(btn.dataset.rightPaneTab==='results'){
    authorRevealWorkbenchSection(authorWorkbenchResultsSection||'workbenchCandidateSection');
   }else{
    authorSetRightPaneMode('chat',{uncollapse:true,clearExplicit:true});
   }
  };
 });
 document.querySelectorAll('[data-right-pane-collapse]').forEach(btn=>{
  btn.onclick=()=>{
   authorSetRightCollapsed(true,{persist:true,userAction:true});
   authorSyncPaneWidthsToViewport();
  };
 });
 document.querySelectorAll('[data-right-pane-reopen]').forEach(btn=>{
  btn.onclick=()=>{
   authorSetRightCollapsed(false,{persist:true,userAction:true});
   authorSyncPaneWidthsToViewport();
  };
 });
 document.querySelectorAll('[data-left-pane-reopen]').forEach(btn=>{
  btn.onclick=()=>{
   try{localStorage.setItem(AUTHOR_LIBRARY_COLLAPSED_KEY,'0')}catch{}
   authorSyncLibraryCollapsed(false);
   authorSyncPaneWidthsToViewport();
  };
 });
 if(view==='editor'){
  authorSetRightPaneMode(authorWorkbenchResultsOpen?'results':'chat',{uncollapse:false});
  authorSyncLibraryCollapsed(authorReadLibraryCollapsed());
 }
 authorSetRightCollapsed(authorShouldRightBeCollapsed(),{persist:false,userAction:false});
 if(aiDraft?._editorialAudit)authorSyncRightPaneAuditBadge(aiDraft._editorialAudit);
}

function authorBindPaneResizers(){
 document.querySelectorAll('[data-pane-resizer]').forEach(handle=>{
  if(handle.dataset.resizerBound==='1')return;
  handle.dataset.resizerBound='1';
  const side=handle.dataset.paneResizer;
  handle.addEventListener('dblclick',()=>{
   if(side==='sheet-left'||side==='sheet-right'){
    const nextW=authorEditorPreferences.content_width>=1400?920:1600;
    authorPreviewSheetWidth(nextW);
    authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
    authorSaveEditorPreferences('content_width');
    toast(nextW>=1400?'写作区已切换为铺满宽屏（1600px）':'写作区已切换为标准舒适宽度（920px）');
    return;
   }
   const cur=authorReadPaneWidths();
   const next=side==='left'?{...cur,left:AUTHOR_DEFAULT_PANE_WIDTHS.left}:
    side==='nav'?{...cur,nav:AUTHOR_DEFAULT_PANE_WIDTHS.nav}:
    {...cur,right:AUTHOR_DEFAULT_PANE_WIDTHS.right};
   authorApplyPaneWidths(next,true);
   toast(side==='left'?'左侧目录栏已恢复默认宽度':side==='nav'?'左侧导航栏已恢复默认宽度':'右侧灵感助手栏已恢复默认宽度');
  });
  handle.addEventListener('keydown',event=>{
   if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
   event.preventDefault();
   const step=event.shiftKey?40:20;
   const delta=event.key==='ArrowRight'?step:-step;
   if(side==='sheet-left'||side==='sheet-right'){
    const sign=side==='sheet-right'?1:-1;
    const nextW=authorEditorPreferences.content_width+delta*sign;
    authorPreviewSheetWidth(nextW);
    authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
    authorSaveEditorPreferences('content_width');
    return;
   }
   const cur=authorMeasureLivePaneWidths();
   const next=side==='left'?{...cur,left:cur.left+delta}:
    side==='nav'?{...cur,nav:cur.nav+delta}:
    {...cur,right:cur.right-delta};
   authorApplyPaneWidths(next,true);
  });
  handle.addEventListener('pointerdown',event=>{
   if(event.button!==0&&event.pointerType==='mouse')return;
   event.preventDefault();
   const startX=event.clientX;
   const isSheet=side==='sheet-left'||side==='sheet-right';
   const sheetEl=isSheet?document.querySelector('[data-manuscript-sheet]'):null;
   const startSheetW=sheetEl?Math.round(sheetEl.getBoundingClientRect().width):authorEditorPreferences.content_width;
   const startWidths=authorMeasureLivePaneWidths();
   let latest=startWidths;
   let latestSheetW=startSheetW;
   let snapCollapseSide='';
   handle.classList.add('is-dragging');
   document.body.classList.add('is-resizing-panes');
   try{handle.setPointerCapture(event.pointerId)}catch{}
   const onMove=ev=>{
    const dx=ev.clientX-startX;
    if(isSheet){
     const sign=side==='sheet-right'?1:-1;
     const rawW=startSheetW+dx*2*sign;
     const [minW,maxW]=authorEditorPreferenceLimits.content_width;
     latestSheetW=Math.round(Math.max(minW,Math.min(maxW,rawW)));
     authorPreviewSheetWidth(latestSheetW);
     if(dx*sign>0)authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:false});
     authorApplyEditorPreferences();
     authorShowResizeHud(`写作区宽度：${authorEditorPreferences.content_width} px`);
     return;
    }
    snapCollapseSide='';
    if(side==='left'&&startWidths.left+dx<96){
     snapCollapseSide='left';
     authorShowResizeHud('松手自动收起目录栏');
     return;
    }
    if(side==='right'&&startWidths.right-dx<165){
     snapCollapseSide='right';
     authorShowResizeHud('松手自动收起灵感助手');
     return;
    }
    const target=side==='left'
     ?{left:startWidths.left+dx,right:startWidths.right,nav:startWidths.nav}
     :side==='nav'
     ?{left:startWidths.left,right:startWidths.right,nav:startWidths.nav+dx}
     :{left:startWidths.left,right:startWidths.right-dx,nav:startWidths.nav};
    latest=authorApplyPaneWidths(target,false);
    authorShowResizeHud(side==='left'?`目录栏：${latest.left} px`:side==='nav'?`左侧导航：${latest.nav} px`:`灵感助手：${latest.right} px`);
   };
   const onEnd=ev=>{
    handle.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing-panes');
    authorHideResizeHud();
    try{handle.releasePointerCapture(ev.pointerId)}catch{}
    window.removeEventListener('pointermove',onMove);
    window.removeEventListener('pointerup',onEnd);
    window.removeEventListener('pointercancel',onEnd);
    if(isSheet){
     authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
     authorSaveEditorPreferences('content_width');
    }else if(snapCollapseSide==='left'){
     try{localStorage.setItem(AUTHOR_LIBRARY_COLLAPSED_KEY,'1')}catch{}
     authorSyncLibraryCollapsed(true);
     authorSyncPaneWidthsToViewport();
     toast('已收起目录栏，点击左边缘「📑 目录」可随时展开');
    }else if(snapCollapseSide==='right'){
     authorSetRightCollapsed(true,{persist:true,userAction:true});
     authorSyncPaneWidthsToViewport();
     toast('已收起右侧栏，点击右边缘「💡 灵感助手」可随时展开');
    }else{
     authorApplyPaneWidths(latest,true);
    }
   };
   window.addEventListener('pointermove',onMove);
   window.addEventListener('pointerup',onEnd);
   window.addEventListener('pointercancel',onEnd);
  });
 });
 if(!authorPaneResizeGlobalsBound){
  authorPaneResizeGlobalsBound=true;
  window.addEventListener('resize',()=>{
   if(!authorIsHubMode()){
    authorSetRightCollapsed(authorShouldRightBeCollapsed(),{persist:false,userAction:false});
    authorSyncPaneWidthsToViewport();
   }
  });
 }
}

function authorShowChatPane(){
 if(view==='editor')authorSetRightPaneMode('chat',{uncollapse:true});
 else authorSetRightCollapsed(false);
}
function authorSyncChatChrome(){
 if(authorIsHubMode())return;
 authorEnsureRightPaneChrome();
 authorBindPaneResizers();
 const branch=document.querySelector('#agentChatBranch');
 if(branch&&/^branch_[a-f0-9-]{8,}$/i.test(branch.textContent.trim())){
  branch.title=`当前分支：${branch.textContent.trim()}`;
  branch.textContent='分支草稿';
 }
}
