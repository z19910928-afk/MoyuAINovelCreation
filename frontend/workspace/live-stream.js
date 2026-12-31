'use strict';

// 生成流状态。

let authorTheaterCollapsed=true;

let authorTheaterTimer=null;

let authorTheaterStartedAt=0;

let authorTheaterManualStream=null;

function authorStopTheaterTimer(){
 if(authorTheaterTimer){clearInterval(authorTheaterTimer);authorTheaterTimer=null}
}

function authorClearManualStream(){authorTheaterManualStream=null}
function authorExpandTheater(){authorTheaterCollapsed=false}
function authorRegisterLiveRun(id){if(id)authorLiveSessionRunIds.add(id)}
function authorResetLiveStream(){
 authorStopTheaterTimer();
 authorClearManualStream();
 authorTheaterCollapsed=true;
 authorLiveSessionRunIds.clear();
}

function authorStartTheaterTimer(){
 authorStopTheaterTimer();
 authorTheaterStartedAt=Date.now();
 authorTheaterTimer=setInterval(()=>{
  const el=document.querySelector('[data-theater-elapsed]');
  if(!el){authorStopTheaterTimer();return}
  const sec=Math.max(0,Math.floor((Date.now()-authorTheaterStartedAt)/1000));
  el.textContent=`已耗时 ${sec}s`;
 },1000);
}

function authorBeginLiveTheaterStream({task='continue',label='',model='',selectionRange=null}={}){
 authorTheaterCollapsed=false;
 authorTheaterManualStream={task,label:label||(AI_TASK_NAMES[task]||'AI 创作'),model:model||aiStatus?.model||'创作助手',text:'',chars:0,selectionRange,active:true};
 authorStartTheaterTimer();
 authorRenderLiveTheaterStreaming({
  task,label:authorTheaterManualStream.label,model:authorTheaterManualStream.model,
  text:'',chars:0,progressText:'正在连接模型并落笔…',canCancel:false
 });
}

function authorUpdateLiveTheaterStream(text,{task='polish',chars=0}={}){
 if(!authorTheaterManualStream)authorTheaterManualStream={task,label:AI_TASK_NAMES[task]||'划词精修',model:aiStatus?.model||'创作助手',active:true};
 authorTheaterManualStream.text=text;
 authorTheaterManualStream.chars=chars||Array.from(String(text||'').replace(/\s/g,'')).length;
 authorRenderLiveTheaterStreaming({
  task:authorTheaterManualStream.task,label:authorTheaterManualStream.label,model:authorTheaterManualStream.model,
  text,chars:authorTheaterManualStream.chars,progressText:`实时流式吐字中 · 已写 ${authorTheaterManualStream.chars} 字`,canCancel:false
 });
}

function authorInExplicitResultsMode(){
 const panel=document.querySelector('#workbenchResults');
 return Boolean(typeof authorRightPaneMode!=='undefined'&&authorRightPaneMode==='results'&&panel&&!panel.hidden);
}

function authorEndLiveTheaterStreamError(message,actions=[]){
 authorStopTheaterTimer();
 authorTheaterManualStream=null;
 const candSec=document.querySelector('#workbenchCandidateSection');
 if(candSec)candSec.dataset.streaming='0';
 if(typeof authorSyncRightReopenStatus==='function')authorSyncRightReopenStatus('idle');
 const outEl=document.querySelector('#aiOutput');
 if(outEl&&String(outEl.value||'').trim()){
  authorSyncCenterDraftStage({mode:'partial',label:'本次生成',text:outEl.value,metaText:message||'任务中断，已保留已生成文字'});
 }else{
  authorSyncCenterDraftStage({mode:'hidden'});
 }
 globalThis.MoyuAgentChat?.upsertActivity?.({
  id:'studio-prose-live',kind:'prose',status:'error',
  title:'✦ AI 执笔未完成',
  summary:message||'任务中断，请核对生成任务。',html:'',onMount:null,
  actions:[
   ...(outEl&&String(outEl.value||'').trim()?[{label:'↙ 查看保留片段',onClick:()=>authorScrollToCenterDraft()}]:[]),
   ...actions
  ]
 });
 const host=document.querySelector('#studioLiveTheater');
 if(!host)return;
 host.hidden=false;
 host.dataset.theaterState='severe';
 host.innerHTML=`<div class="studio-theater-head"><div class="studio-theater-title"><span class="studio-theater-live-dot"></span><strong>生成未完成</strong></div><div class="studio-theater-head-actions"><button type="button" class="ghost-btn" data-theater-hide>收起</button></div></div><p class="form-error" role="alert" style="margin:0">${esc(message||'任务中断')}</p>`;
 host.querySelector('[data-theater-hide]')?.addEventListener('click',()=>{host.hidden=true});
}

function authorRenderLiveTheaterStreaming({task='continue',label='',model='',text='',chars=0,progressText='',canCancel=true}={}){
 const host=document.querySelector('#studioLiveTheater');
 const candSec=document.querySelector('#workbenchCandidateSection');
 if(candSec)candSec.dataset.streaming='1';
 if(typeof authorSyncRightReopenStatus==='function')authorSyncRightReopenStatus('streaming',chars);
 if(view!=='editor')return;
 const taskTitle=label||AI_TASK_NAMES[task]||'正文生成';
 const elapsed=authorTheaterStartedAt?Math.max(0,Math.floor((Date.now()-authorTheaterStartedAt)/1000)):0;
 const job=aiDraft?.job_id;
 const stopCurrent=()=>{
  if(job&&aiDraft?.job_id===job&&!aiDraft.complete)document.querySelector('#aiClear')?.click();
 };
 // 正文实时吐字直接呈现在中间写作区，运行状态与思考过程统一呈现在右侧 AI 窗口
 authorSyncCenterDraftStage({
  mode:'streaming',
  label:taskTitle,
  model:model||aiStatus?.model||'创作助手',
  text,
  chars,
  metaText:progressText||`${model||aiStatus?.model||'创作助手'} · 实时流式落笔中`,
  canCancel,
  scrollKey:`stream:${task}:${taskTitle}`
 });
 globalThis.MoyuAgentChat?.upsertActivity?.({
  id:'studio-prose-live',kind:'prose',status:'running',html:'',onMount:null,
  title:`✦ AI 执笔 · ${taskTitle}`,
  model:model||aiStatus?.model||'',
  summary:progressText||(chars>0?`实时流式落笔中 · 已写 ${chars.toLocaleString()} 字（正文已在中间写作区实时衔接）`:'正在连接模型并实时落笔…'),
  actions:[
   {label:'↙ 定位正文',onClick:()=>authorScrollToCenterDraft()},
   ...(canCancel?[{label:'⏹ 叫停',danger:true,onClick:stopCurrent}]:[])
  ]
 });
 if(!host)return;
 host.hidden=false;
 host.dataset.theaterState='streaming';
 if(host.dataset.theaterMode==='streaming'&&host.querySelector('[data-theater-chars]')){
  const charEl=host.querySelector('[data-theater-chars]');
  if(charEl)charEl.textContent=`${chars.toLocaleString()} 字`;
  const progEl=host.querySelector('[data-theater-progress]');
  if(progEl&&progressText)progEl.textContent=progressText;
  return;
 }
 host.dataset.theaterMode='streaming';
 host.innerHTML=`<div class="studio-theater-head">
  <div class="studio-theater-title">
   <span class="studio-theater-live-dot" aria-hidden="true"></span>
   <strong>🎬 AI 执笔进度 · ${esc(taskTitle)}</strong>
   <span class="studio-theater-meta-pill">${esc(model||aiStatus?.model||'创作助手')}</span>
   <span class="studio-theater-meta-pill" data-theater-chars>${chars.toLocaleString()} 字</span>
   <span class="studio-theater-meta-pill" data-theater-elapsed>已耗时 ${elapsed}s</span>
  </div>
  <div class="studio-theater-head-actions">
   <button type="button" class="ghost-btn" data-theater-jump-center>↙ 看中间正文</button>
   ${canCancel?'<button type="button" class="ghost-btn" data-theater-stop>⏹ 叫停</button>':''}
  </div>
 </div>
 <div class="studio-theater-stepper" aria-label="AI 编辑部四级审校进度">
  <span class="studio-theater-step" data-step-state="active"><b>1</b><span>✍️ AI作者执笔</span></span>
  <span class="studio-theater-step" data-step-state="idle"><b>2</b><span>👩‍💻 编辑校审</span></span>
  <span class="studio-theater-step" data-step-state="idle"><b>3</b><span>👨‍⚖️ 主编打分</span></span>
  <span class="studio-theater-step" data-step-state="idle"><b>4</b><span>🏛 总编裁决</span></span>
 </div>
 <div class="studio-theater-progress-bar">
  <span class="studio-theater-meta-pill" data-theater-progress>${esc(progressText||'正文已在中间写作区实时呈现，完稿后自动送交编辑、主编、总编审校…')}</span>
 </div>`;
 host.querySelector('[data-theater-stop]')?.addEventListener('click',stopCurrent);
 host.querySelector('[data-theater-jump-center]')?.addEventListener('click',()=>authorScrollToCenterDraft());
}

const authorLiveSessionRunIds=new Set();
