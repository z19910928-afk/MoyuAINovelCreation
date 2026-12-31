'use strict';

// 写作任务过程面板。

let authorWorkbenchTraceBound=false;

let authorWorkbenchTraceExpanded=false;

function authorRenderWorkbenchTraceSlot(){
 const slot=document.querySelector('#studioWorkbenchTraceSlot');
 if(!slot||!globalThis.MoyuStudioAITrace)return;
 const list=globalThis.MoyuStudioAITrace.getTraces();
 const active=list.find(item=>item.channel==='studio'&&item.status==='running');
 if(!active){
  if(!slot.hidden||slot.firstChild){slot.hidden=true;slot.innerHTML=''}
  return;
 }
 if(slot.offsetParent===null&&slot.closest('[hidden]'))return;
 const picked=active;
 slot.hidden=false;
 const cleanTitle=String(picked.title||picked.role_label||'AI 编辑部')
  .replace(/\s*[（(]\s*editorial_audit\s*[)）]/gi,' · 审校')
  .replace(/\s*[（(]\s*[a-z0-9_.-]+\s*[)）]/gi,'')
  .trim()||'AI 编辑部';
 const elapsed=globalThis.MoyuStudioAITrace.fmtSec(globalThis.MoyuStudioAITrace.liveElapsed(picked));
 const existingBox=slot.querySelector('.studio-ed-running-box');
 const existingCard=existingBox?.querySelector(`[data-trace-card="${CSS.escape(picked.id)}"]`);
 if(existingBox&&existingCard){
  const timeEl=existingBox.querySelector('.studio-ed-running-time');
  if(timeEl)timeEl.textContent=elapsed;
  const scrollEl=existingCard.querySelector('[data-trace-scroll]');
  const hasThought=picked.thinking_chars>0&&typeof picked.thinking_text==='string'&&picked.thinking_text.length>0;
  if(hasThought&&scrollEl){
   const thoughtBox=scrollEl.closest('details[data-trace-thought]');
   const sumSpan=thoughtBox?.querySelector('summary>span:first-child');
   const secStr=picked.thinking_ms>0?globalThis.MoyuStudioAITrace.fmtSec(picked.thinking_ms):elapsed;
   const nextLabel=picked.stage==='thinking'?`🧠 深度思考中（${secStr} · ${picked.thinking_chars} 字）`:`🧠 已完成思考（${secStr} · ${picked.thinking_chars} 字）`;
   if(sumSpan&&sumSpan.textContent!==nextLabel)sumSpan.textContent=nextLabel;
   const atBottom=scrollEl.scrollHeight-scrollEl.scrollTop-scrollEl.clientHeight<24;
   const nextTxt=picked.thinking_text+(picked.thinking_truncated?'\n\n…（思考内容较长，已展示前 24,000 字）':'');
   if(scrollEl.textContent!==nextTxt)scrollEl.textContent=nextTxt;
   if(atBottom)scrollEl.scrollTop=scrollEl.scrollHeight;
   const outBar=existingCard.querySelector('.agent-chat-trace-output-bar strong');
   if(outBar&&picked.output_chars>0){
    if(outBar.textContent!==String(picked.output_chars))outBar.textContent=String(picked.output_chars);
    return;
   }
   if(!picked.output_chars)return;
  }else if(!hasThought&&picked.output_chars>0){
   const outBar=existingCard.querySelector('.agent-chat-trace-output-bar strong');
   const stepSig=Array.isArray(picked.steps)?picked.steps.map(s=>`${s.key}:${s.status}`).join('|'):'';
   if(outBar&&existingCard.dataset.traceStepSig===stepSig){
    if(outBar.textContent!==String(picked.output_chars))outBar.textContent=String(picked.output_chars);
    return;
   }
  }
 }
 const prevScrolls=new Map();
 slot.querySelectorAll('[data-trace-scroll]').forEach(el=>{
  prevScrolls.set(el.dataset.traceScroll,{top:el.scrollTop,atBottom:el.scrollHeight-el.scrollTop-el.clientHeight<24});
 });
 slot.innerHTML=`<div class="studio-ed-running-box">
  <div class="studio-ed-running-head">
   <span class="studio-workbench-trace-dot" aria-hidden="true"></span>
   <strong>正在运行 · ${esc(cleanTitle)}</strong>
   <span class="studio-ed-running-time" data-trace-elapsed="${esc(picked.id)}">${esc(elapsed)}</span>
  </div>
  ${globalThis.MoyuStudioAITrace.renderTraceCard(picked,{compact:true,hideHeader:true})}
 </div>`;
 const freshCard=slot.querySelector(`[data-trace-card="${CSS.escape(picked.id)}"]`);
 if(freshCard){
  freshCard.dataset.traceStepSig=Array.isArray(picked.steps)?picked.steps.map(s=>`${s.key}:${s.status}`).join('|'):'';
 }
 globalThis.MoyuStudioAITrace.bindThoughtToggles(slot);
 slot.querySelectorAll('[data-trace-scroll]').forEach(el=>{
  const prev=prevScrolls.get(el.dataset.traceScroll);
  if(prev&&!prev.atBottom)el.scrollTop=prev.top;
  else el.scrollTop=el.scrollHeight;
 });
}

function authorEnsureWorkbenchTraceBound(){
 if(globalThis.MoyuStudioAITrace&&!authorWorkbenchTraceBound){
  authorWorkbenchTraceBound=true;
  globalThis.MoyuStudioAITrace.subscribe(()=>authorRenderWorkbenchTraceSlot());
 }
 authorRenderWorkbenchTraceSlot();
}
