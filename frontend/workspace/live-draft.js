'use strict';

// 正文预览、审阅意见与滚动同步。

function authorDisposeCenterObservers(){
 if(authorCenterDraftObserver){
  try{authorCenterDraftObserver.disconnect()}catch{}
  authorCenterDraftObserver=null;
 }
 if(authorCenterResizeObserver){
  try{authorCenterResizeObserver.disconnect()}catch{}
  authorCenterResizeObserver=null;
 }
 authorCenterStageSig='';
}

let authorCenterStageSig='';

const authorChapterNotes=new Map();
function authorNoteKey(){
 return JSON.stringify([requestedProject,state.branch_id||state.project?.branch_id||'main',activeChapter]);
}
function authorReadChapterNote(){return authorChapterNotes.get(authorNoteKey())||''}
function authorSaveChapterNote(text){
 const key=authorNoteKey();
 authorChapterNotes.delete(key);
 if(text)authorChapterNotes.set(key,text);
 if(authorChapterNotes.size>100)authorChapterNotes.delete(authorChapterNotes.keys().next().value);
}
function authorForgetChapterNotes(project){
 for(const key of authorChapterNotes.keys())if(JSON.parse(key)[0]===project)authorChapterNotes.delete(key);
}

let authorCenterDraftCollapsed=false;

let authorCenterStreamScrolledKey='';

let authorCenterDraftObserver=null;

let authorCenterResizeObserver=null;

let authorCenterLastChapterId='';

const authorDismissedFailedRuns=new Set();

function authorDismissFailedRun(key){authorDismissedFailedRuns.add(key)}

// 只记录作者主动点开的已处理任务。日常采纳、拒绝和后台刷新不能自动展开历史稿。
let authorTaskRecord=null;
function authorStartTaskPreview(candidate){
 const run=String(candidate.ai_run_id||candidate.job_id||'');
 authorDismissedFailedRuns.delete(run);
 authorCenterDraftCollapsed=false;
 authorTaskRecord=['accepted','rejected'].includes(candidate.decision)?{run,here:currentNavigation()}:null;
}

function authorIsTaskRecord(candidate){
 return !!authorTaskRecord&&authorTaskRecord.here()&&
  String(candidate.ai_run_id||candidate.job_id||'')===authorTaskRecord.run;
}

function authorAutoGrowTextarea(el,minPx=40,{growOnly=false}={}){
 if(!el||el.offsetParent===null)return;
 const scroller=el.closest('.workbench-manuscript');
 const prevTop=scroller?scroller.scrollTop:0;
 if(el.style.overflowY!=='hidden')el.style.overflowY='hidden';
 if(el.style.minHeight!=='0px')el.style.minHeight='0px';
 const curH=parseFloat(el.style.height)||0;
 if(growOnly&&curH>=minPx){
  const measured=el.scrollHeight+2;
  if(measured<=curH){
   if(el.style.height!==`${curH}px`)el.style.height=`${curH}px`;
   return;
  }
  const nextH=Math.max(minPx,measured);
  el.style.height=`${nextH}px`;
  if(scroller&&scroller.scrollTop!==prevTop)scroller.scrollTop=prevTop;
  return;
 }
 el.style.height='0px';
 const nextH=Math.max(minPx,el.scrollHeight+2);
 if(el.style.height!==`${nextH}px`)el.style.height=`${nextH}px`;
 if(scroller&&scroller.scrollTop!==prevTop)scroller.scrollTop=prevTop;
}

function authorResetManuscriptAutoGrow(){
 const bodyEl=document.querySelector('#chapterBody');
 if(bodyEl){
  bodyEl.style.height='';
  bodyEl.style.minHeight='';
  bodyEl.style.overflowY='';
  delete bodyEl.dataset.autoGrownKey;
 }
 const outEl=document.querySelector('#aiOutput');
 if(outEl){
  outEl.style.height='';
  outEl.style.minHeight='';
  outEl.style.overflowY='';
  delete outEl.dataset.autoGrownKey;
 }
}

function authorAutoGrowManuscriptPair({streaming=false}={}){
 const sheet=document.querySelector('.studio-manuscript-sheet');
 if(!sheet||!sheet.classList.contains('has-ai-draft'))return;
 const bodyEl=document.querySelector('#chapterBody');
 const outEl=document.querySelector('#aiOutput');
 const sheetW=Math.round(sheet.clientWidth||0);
 if(bodyEl){
  const rawVal=String(bodyEl.value||'');
  const empty=!rawVal.trim();
  const focused=document.activeElement===bodyEl;
  sheet.classList.toggle('is-empty-body',empty);
  if(empty&&!focused){
   if(bodyEl.style.overflowY!=='hidden')bodyEl.style.overflowY='hidden';
   if(bodyEl.style.minHeight!=='0px')bodyEl.style.minHeight='0px';
   if(bodyEl.style.height!=='12px')bodyEl.style.height='12px';
   bodyEl.dataset.autoGrownKey=`${sheetW}:empty`;
  }else{
   const bodyKey=`${sheetW}:${rawVal.length}:${focused?1:0}`;
   if(!streaming||bodyEl.dataset.autoGrownKey!==bodyKey){
    authorAutoGrowTextarea(bodyEl,empty?36:40,{growOnly:false});
    bodyEl.dataset.autoGrownKey=bodyKey;
   }
  }
 }
 if(outEl&&!authorCenterDraftCollapsed){
  authorAutoGrowTextarea(outEl,72,{growOnly:streaming});
 }
}

function authorScrollToCenterDraft({focusOutput=false}={}){
 const stage=document.querySelector('#studioCenterDraftStage');
 if(!stage||stage.hidden)return;
 if(authorCenterDraftCollapsed){
  authorCenterDraftCollapsed=false;
  const bodyWrap=stage.querySelector('#studioCenterDraftBody');
  const colBtn=stage.querySelector('[data-center-draft-collapse]');
  if(bodyWrap)bodyWrap.hidden=false;
  if(colBtn)colBtn.textContent='▾';
  authorAutoGrowManuscriptPair();
 }
 const target=stage.querySelector('#aiOutput')||stage;
 target.scrollIntoView({behavior:'smooth',block:'nearest'});
 if(focusOutput){
  const outEl=document.querySelector('#aiOutput');
  if(outEl&&!outEl.readOnly)outEl.focus({preventScroll:true});
 }
}

function authorAutoSizeCenterOutput(outEl){
 if(!outEl)return;
 authorAutoGrowTextarea(outEl,72);
}

// 正文和分析更新会改变稿纸高度。文末工具按下或菜单打开期间继续接收结果，
// 只延后稿纸重排，松开或关闭时再核对当前作品、章节和最新候选。
const authorPendingDraftLayout=new WeakMap();
function authorResumeDraftLayout(menu){
 if(menu.open)return;
 const pending=authorPendingDraftLayout.get(menu);
 if(!pending)return;
 authorPendingDraftLayout.delete(menu);
 if(menu.isConnected&&pending.current()&&pending.draft===aiDraft)authorSyncCenterDraftStage(pending.options);
}

// 第一次展开章后分析或故事审稿会在正文上方插入工具栏，再把短稿收紧。
// 正在正文中操作时先接收任务，等用户离开后再排版，避免同一坐标指向另一个字。
function authorWaitForAnalysisLayout(options,stage){
 if(options.mode!=='analysis'||!stage?.hidden)return false;
 const sheet=stage.closest('.studio-manuscript-sheet');
 return sheet?.querySelector('#chapterBody:is(:focus,:hover,:active),#chapterTitle:is(:focus,:hover,:active)')||
  stage.closest('.workbench-manuscript')?.matches(':active');
}

function authorSyncCenterDraftStage(options={}){
 const stage=document.querySelector('#studioCenterDraftStage');
 const toolbar=document.querySelector('.studio-editor-bottom-tools');
 const menu=toolbar?.querySelector('details.studio-toolbar-more');
 if(menu&&view==='editor'){
  if(menu.open||authorDeferControlRefresh(toolbar,()=>authorResumeDraftLayout(menu),()=>true)||
     authorWaitForAnalysisLayout(options,stage)){
   authorPendingDraftLayout.set(menu,{current:currentNavigation(),draft:aiDraft,options});
   return;
  }
  authorPendingDraftLayout.delete(menu);
 }
 const {
 mode='hidden',label='',model='',text=null,chars=null,metaText='',canCancel=false,candidate=null,scrollKey=''
}=options;
 const draftHead=document.querySelector('#studioCenterDraftHead');
 const sheet=document.querySelector('.studio-manuscript-sheet');
 const railLink=document.querySelector('#studioRailDraftLink');
 const railLinkText=document.querySelector('#studioRailDraftLinkText');
 if(!stage||view!=='editor')return;
 const visible=mode!=='hidden';
 stage.hidden=!visible;
 stage.dataset.stageState=mode;
 if(draftHead){
  draftHead.hidden=!visible;
  draftHead.dataset.stageState=mode;
 }
 if(sheet){
  sheet.classList.toggle('has-ai-draft',visible);
  const bodyEl=document.querySelector('#chapterBody');
  const rawBody=String(bodyEl?bodyEl.value:(chapter()?.body||''));
  const bodyChars=Array.from(rawBody.replace(/\s/g,'')).length;
  sheet.classList.toggle('is-short-body',visible&&bodyChars<120);
  sheet.classList.toggle('is-empty-body',visible&&!rawBody.trim());
 }
 if(!visible){
  authorCenterStageSig='';
  authorResetManuscriptAutoGrow();
  if(railLink)railLink.hidden=true;
  authorCenterStreamScrolledKey='';
  authorCenterDraftCollapsed=false;
  return;
 }
 const curCid=chapter()?.id||'';
 if(curCid&&authorCenterLastChapterId&&authorCenterLastChapterId!==curCid){
  authorCenterDraftCollapsed=false;
 }
 authorCenterLastChapterId=curCid;
 const outEl=document.querySelector('#aiOutput');
 const headScope=draftHead||stage;
 const headingEl=headScope.querySelector('#studioCenterDraftHeading');
 const stageSigNow=JSON.stringify([mode,curCid,label,model,typeof text==='string'?text.length:-1,chars,metaText,canCancel,authorCenterDraftCollapsed,candidate?.ai_run_id||'',candidate?.decision||'',candidate?.complete?1:0,outEl?outEl.value.length:0]);
 if(mode==='streaming'&&stageSigNow===authorCenterStageSig&&stage.dataset.stageState===mode&&headingEl?.textContent?.includes('实时执笔')&&outEl&&typeof text==='string'&&outEl.value===text)return;
 authorCenterStageSig=stageSigNow;
 const charsEl=headScope.querySelector('#studioCenterDraftChars');
 const metaEl=headScope.querySelector('#studioCenterDraftMeta');
 const bodyWrap=stage.querySelector('#studioCenterDraftBody');
 const colBtn=headScope.querySelector('[data-center-draft-collapse]');
 const noteRow=stage.querySelector('#studioCenterDraftNoteRow');
 const stopBtn=headScope.querySelector('[data-center-draft-stop]');
 const copyBtn=headScope.querySelector('[data-center-draft-copy]');
 const clearBtn=headScope.querySelector('[data-center-draft-clear]');
 const adoptBtn=headScope.querySelector('[data-center-draft-adopt]');
 const dismissBtn=headScope.querySelector('[data-center-draft-dismiss]');
 const nativeAdopt=document.querySelector('#aiAdopt');
 const nativeCopy=document.querySelector('#aiCopy');
 const nativeClear=document.querySelector('#aiClear');
 const scroller=stage.closest('.workbench-manuscript');
 const wasNearBottom=scroller?(scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight)<110:false;

 const keyNow=scrollKey||label||'streaming';
 const isNewStreamRun=authorCenterStreamScrolledKey!==keyNow;
 if(mode==='streaming'){
  authorCenterDraftCollapsed=false;
  if(bodyWrap)bodyWrap.hidden=false;
  if(outEl){
   outEl.readOnly=true;
   if(typeof text==='string'&&outEl.value!==text)outEl.value=text;
   if(isNewStreamRun||!String(outEl.value||'').trim())outEl.style.height='';
   outEl.classList.toggle('is-empty',!String(outEl.value||'').trim());
  }
  authorAutoGrowManuscriptPair({streaming:!isNewStreamRun});
  if(wasNearBottom&&scroller)scroller.scrollTop=scroller.scrollHeight;
  const liveChars=chars!=null?chars:Array.from(String(outEl?.value||'').replace(/\s/g,'')).length;
  if(headingEl)headingEl.textContent=`✍️ AI 正在正文区实时执笔 · ${label||'正文生成'}`;
  if(charsEl)charsEl.textContent=`${liveChars.toLocaleString()} 字`;
  if(metaEl){metaEl.textContent=metaText||model||'流式落笔中…';metaEl.hidden=false}
  if(noteRow)noteRow.hidden=false;
  if(stopBtn)stopBtn.hidden=!canCancel;
  if(dismissBtn)dismissBtn.hidden=true;
  if(copyBtn){copyBtn.hidden=true}
  if(clearBtn){clearBtn.hidden=true}
  if(adoptBtn){adoptBtn.hidden=true}
  if(railLink)railLink.hidden=true;
  if(isNewStreamRun){
   authorCenterStreamScrolledKey=keyNow;
   requestAnimationFrame(()=>authorScrollToCenterDraft());
  }
 }else{
  authorCenterStreamScrolledKey='';
  const liveText=outEl?outEl.value:String(text??candidate?.text??'');
  const liveChars=chars!=null?chars:Array.from(String(liveText||'').replace(/\s/g,'')).length;
  if(bodyWrap)bodyWrap.hidden=authorCenterDraftCollapsed;
  if(outEl){
   outEl.classList.toggle('is-empty',!String(liveText||'').trim());
  }
  authorAutoGrowManuscriptPair();
  const taskName=AI_TASK_NAMES[candidate?.task]||label||'AI 正文';
  const isAnalysis=mode==='analysis';
  const isPartial=mode==='partial';
  const history=mode==='record';
  const readOnlyNote=candidate?.restored_read_only?'恢复的历史稿件 · 仅供阅读':candidate?.materials_read_only?'原稿已变化 · 仅供阅读':'已衔接到正文下方，可直接修改后并入原稿';
  if(headingEl){
   const status=candidate?.decision==='rejected'?'已拒绝':'已采纳';
   headingEl.textContent=history?`${taskName}记录 · ${status} · 只读`:isPartial?`⚠️ 未完整结束 · 已保留 ${taskName}片段`:isAnalysis?`📋 ${taskName}结果`:`✨ AI 生成${taskName}`;
  }
  if(charsEl)charsEl.textContent=`${liveChars.toLocaleString()} 字`;
  if(metaEl){
   const badge=candidateEditConflicts.has(candidate)?'两页修改不同，请先核对候选':
    metaText||(history?(candidate.retained_edit?'保留的手改稿，仅供复制':'仅供阅读与复制'):isPartial?'仅供阅读与复制':isAnalysis?'分析摘要':readOnlyNote);
   metaEl.textContent=badge;
   metaEl.hidden=!badge;
  }
  if(noteRow)noteRow.hidden=true;
  if(stopBtn)stopBtn.hidden=true;
  const isReadOnlyNotice=Boolean(history||isPartial||candidate?.restored_read_only||candidate?.materials_read_only);
  if(copyBtn){copyBtn.hidden=false;copyBtn.disabled=nativeCopy?nativeCopy.disabled:!String(liveText||'').trim()}
  if(clearBtn){clearBtn.hidden=isReadOnlyNotice;clearBtn.disabled=nativeClear?nativeClear.disabled:false}
  if(adoptBtn){
   adoptBtn.hidden=isReadOnlyNotice;
   adoptBtn.textContent=nativeAdopt?.textContent||'比较并采纳';
   adoptBtn.disabled=nativeAdopt?nativeAdopt.disabled:true;
  }
  if(dismissBtn){dismissBtn.hidden=!isReadOnlyNotice}
  if(railLink){
   railLink.hidden=false;
   if(railLinkText)railLinkText.textContent=history?'查看下方的只读记录':`📝 ${isPartial?'保留片段':isAnalysis?taskName:'AI 正文'}已无缝衔接在正文区（${liveChars.toLocaleString()} 字）`;
  }
 }
 if(bodyWrap)bodyWrap.hidden=authorCenterDraftCollapsed;
 if(colBtn)colBtn.textContent=authorCenterDraftCollapsed?'▸':'▾';
}

function authorBindCenterDraftStage(){
 const stage=document.querySelector('#studioCenterDraftStage');
 const headScope=document.querySelector('#studioCenterDraftHead')||stage;
 if(!stage||stage.dataset.bound==='1')return;
 stage.dataset.bound='1';
 const menu=document.querySelector('details.studio-toolbar-more');
 menu?.addEventListener('toggle',()=>authorResumeDraftLayout(menu));
 const resumeAfterInput=()=>{
  if(!menu||!authorPendingDraftLayout.has(menu))return;
  // 等焦点转移和原生点击完成再重排。若已切章或有更新的结果，旧回调会失效。
  setTimeout(()=>authorResumeDraftLayout(menu),0);
 };
 const editor=stage.closest('.workbench-manuscript');
 editor?.addEventListener('pointerup',resumeAfterInput);
 editor?.addEventListener('pointercancel',resumeAfterInput);
 for(const [selector,complete] of [['[data-center-draft-stop]',false],['[data-center-draft-clear]',true]]){
  const button=headScope.querySelector(selector);
  authorGuardButtonAction(button,authorCaptureCandidateAction);
  button?.addEventListener('click',()=>{
   if(aiDraft&&!!aiDraft.complete===complete)document.querySelector('#aiClear')?.click();
  });
 }
 headScope.querySelector('[data-center-draft-copy]')?.addEventListener('click',()=>document.querySelector('#aiCopy')?.click());
 headScope.querySelector('[data-center-draft-adopt]')?.addEventListener('click',()=>document.querySelector('#aiAdopt')?.click());
 headScope.querySelector('[data-center-draft-dismiss]')?.addEventListener('click',()=>{
  const runKey=String(aiDraft?.ai_run_id||aiDraft?.job_id||'');
  if(stage.dataset.stageState==='record')authorTaskRecord=null;
  else if(runKey)authorDismissedFailedRuns.add(runKey);
  authorSyncCenterDraftStage({mode:'hidden'});
  const th=document.querySelector('#studioLiveTheater');if(th)th.hidden=true;
 });
 headScope.querySelector('[data-center-draft-collapse]')?.addEventListener('click',()=>{
  authorCenterDraftCollapsed=!authorCenterDraftCollapsed;
  const bodyWrap=stage.querySelector('#studioCenterDraftBody');
  const colBtn=headScope.querySelector('[data-center-draft-collapse]');
  if(bodyWrap)bodyWrap.hidden=authorCenterDraftCollapsed;
  if(colBtn)colBtn.textContent=authorCenterDraftCollapsed?'▸':'▾';
  if(!authorCenterDraftCollapsed)authorAutoGrowManuscriptPair();
 });
 stage.querySelector('[data-theater-author-note]')?.addEventListener('input',e=>{
  if(e.target.isConnected)authorSaveChapterNote(e.target.value);
 });
 document.querySelector('[data-jump-center-draft]')?.addEventListener('click',()=>authorScrollToCenterDraft({focusOutput:true}));
 const syncNativeActionMirror=()=>{
  const adoptBtn=headScope.querySelector('[data-center-draft-adopt]');
  const copyBtn=headScope.querySelector('[data-center-draft-copy]');
  const clearBtn=headScope.querySelector('[data-center-draft-clear]');
  const nAdopt=document.querySelector('#aiAdopt');
  const nCopy=document.querySelector('#aiCopy');
  const nClear=document.querySelector('#aiClear');
  if(adoptBtn&&nAdopt){adoptBtn.disabled=nAdopt.disabled;if(nAdopt.textContent)adoptBtn.textContent=nAdopt.textContent}
  if(copyBtn&&nCopy)copyBtn.disabled=nCopy.disabled;
  if(clearBtn&&nClear)clearBtn.disabled=nClear.disabled;
 };
 if(authorCenterDraftObserver){
  try{authorCenterDraftObserver.disconnect()}catch{}
  authorCenterDraftObserver=null;
 }
 if(typeof MutationObserver==='function'){
  const mo=new MutationObserver(syncNativeActionMirror);
  for(const sel of ['#aiAdopt','#aiCopy','#aiClear']){
   const n=document.querySelector(sel);
   if(n)mo.observe(n,{attributes:true,attributeFilter:['disabled'],childList:true,characterData:true,subtree:true});
  }
  authorCenterDraftObserver=mo;
 }
 if(authorCenterResizeObserver){
  try{authorCenterResizeObserver.disconnect()}catch{}
  authorCenterResizeObserver=null;
 }
 const sheetEl=document.querySelector('.studio-manuscript-sheet');
 if(sheetEl&&typeof ResizeObserver==='function'){
  let lastWidth=Math.round(sheetEl.clientWidth||0);
  let prevWidth=lastWidth;
  let lastFlipAt=0;
  let roRaf=0;
  const ro=new ResizeObserver(entries=>{
   const w=Math.round(entries[0]?.contentRect?.width||sheetEl.getBoundingClientRect().width||0);
   if(!w||Math.abs(w-lastWidth)<2)return;
   const now=performance.now();
   if(w===prevWidth&&now-lastFlipAt<300){
    lastWidth=w;
    return;
   }
   prevWidth=lastWidth;
   lastWidth=w;
   lastFlipAt=now;
   if(roRaf)return;
   roRaf=requestAnimationFrame(()=>{
    roRaf=0;
    if(sheetEl.isConnected&&sheetEl.classList.contains('has-ai-draft'))authorAutoGrowManuscriptPair();
   });
  });
  ro.observe(sheetEl);
  authorCenterResizeObserver=ro;
 }
 const bodyEl=document.querySelector('#chapterBody');
 bodyEl?.addEventListener('input',()=>{
  const sheet=document.querySelector('.studio-manuscript-sheet');
  if(sheet&&sheet.classList.contains('has-ai-draft')){
   const bodyChars=Array.from(String(bodyEl.value||'').replace(/\s/g,'')).length;
   sheet.classList.toggle('is-short-body',bodyChars<120);
   sheet.classList.toggle('is-empty-body',!String(bodyEl.value||'').trim());
   authorAutoGrowTextarea(bodyEl,String(bodyEl.value||'').trim()?40:36);
  }
 });
 bodyEl?.addEventListener('focus',()=>{
  const sheet=document.querySelector('.studio-manuscript-sheet');
  if(sheet&&sheet.classList.contains('has-ai-draft')&&!String(bodyEl.value||'').trim()){
   authorAutoGrowTextarea(bodyEl,36);
  }
 });
 const titleEl=document.querySelector('#chapterTitle');
 titleEl?.addEventListener('blur',resumeAfterInput);
 titleEl?.addEventListener('pointerleave',resumeAfterInput);
 bodyEl?.addEventListener('pointerleave',resumeAfterInput);
 bodyEl?.addEventListener('blur',()=>{
  resumeAfterInput();
  const sheet=document.querySelector('.studio-manuscript-sheet');
  if(sheet&&sheet.classList.contains('has-ai-draft')&&!String(bodyEl.value||'').trim()){
   authorAutoGrowManuscriptPair();
  }
 });
 const outEl=stage.querySelector('#aiOutput');
 outEl?.addEventListener('input',()=>{
  const sheet=document.querySelector('.studio-manuscript-sheet');
  if(sheet&&sheet.classList.contains('has-ai-draft')){
   authorAutoGrowTextarea(outEl,72);
  }
 });
}
