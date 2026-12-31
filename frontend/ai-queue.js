'use strict';

// 统一维护候选缓存、任务轮询和正文流。工作台仅负责显示，不再覆盖同名函数。
// 任务轮询只归创建它的那次工作区会话。旧回复无权清空新请求或改写新书的任务栏。
let queueJobs=[],queueTimer=null,queueLoading=false;
let queueRequest=null;
let requestedCandidateView=null;
let candidateCachePending=false;
function requestCandidatePane(draft){
 requestedCandidateView=draft?.source?{run:draft.ai_run_id,valid:currentNavigation()}:null;
}
function takeCandidatePane(){
 const request=requestedCandidateView;
 requestedCandidateView=null;
 return !!request&&request.valid()&&request.run===aiDraft?.ai_run_id;
}
function resetQueue(){
 requestedCandidateView=null;candidateCachePending=false;pendingCandidateSync=null;
 const pending=queueRequest;queueRequest=null;pending?.abort();
 clearTimeout(queueTimer);queueTimer=null;queueLoading=false;queueJobs=[];
 clearTimeout(authorPersistTimer);authorPersistTimer=null;authorLastPersistAt=0;
 for(const controller of streamReaders.values())controller.abort();
 streamReaders.clear();jobSources.clear();authorActivePrivateStreamJobs.clear();
}
function restoreQueueJobs(rows){
 queueJobs=rows;updateTaskCount();
}
function scheduleQueue(delay=700){
 clearTimeout(queueTimer);
 queueTimer=setTimeout(()=>{queueTimer=null;void refreshQueue()},delay);
}
function parseSSE(block){
 const lines=block.split(/\r?\n/);const event=lines.find(line=>line.startsWith('event:'))?.slice(6).trim()||'message';
 const raw=lines.filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
 try{return {event,data:JSON.parse(raw)}}catch{return null}
}

const streamReaders=new Map(),jobSources=new Map(),authorActivePrivateStreamJobs=new Map();
function rememberJobSource(id,source){
 if(!id||!candidateScopeCurrent({source}))return false;
 if(!candidateIdentityMatches({source:jobSources.get(id)},{source}))return false;
 jobSources.set(id,source);
 return true;
}
function reservePrivateStream(jobId,controller){
 if(!jobId||!controller||controller.signal.aborted)return;
 const previous=authorActivePrivateStreamJobs.get(jobId);
 if(previous&&previous!==controller)previous.abort();
 authorActivePrivateStreamJobs.set(jobId,controller);
 authorAbortGlobalRunStream(jobId);
}
function releasePrivateStream(jobId,controller){
 if(authorActivePrivateStreamJobs.get(jobId)===controller)authorActivePrivateStreamJobs.delete(jobId);
}
let authorPersistTimer=null;
let authorLastPersistAt=0;
function authorAbortGlobalRunStream(jobId){
 if(!jobId||typeof streamReaders==='undefined')return;
 const prev=streamReaders.get(jobId);
 if(prev){
  try{prev.abort()}catch{}
  streamReaders.delete(jobId);
 }
}
function authorCompactCandidateStore(){
 if(typeof candidateStore==='undefined'||!(candidateStore instanceof Map)||candidateStore.size<=30)return;
 const entries=[...candidateStore.entries()];
 let kept=entries.length;
 for(const [key,item] of entries){
  if(kept<=30)break;
  if(!item||typeof item!=='object')continue;
  if(['accepted','rejected'].includes(item.decision)){
   delete item._chunks;
   delete item.protocol_observation;
   delete item._editorialAudit;
   if(kept>45&&typeof aiDraft!=='undefined'&&item!==aiDraft&&!item.retained_edit&&!candidateEdits.has(item)){
    if(forgetWritingCandidate(key,item))kept--;
   }
  }
 }
}
function hasCandidateEdit(row){
 return row?.complete&&typeof row.text==='string'&&typeof row.originalText==='string'&&
  (row.author_edited===true||row.text!==row.originalText);
}
function sameCandidateSource(a,b){
 return a?.ai_run_id===b?.ai_run_id&&a.task===b.task&&
  ['project_id','branch_id','chapter_id','source_revision_id','source_body_hash'].every(k=>a.source?.[k]===b.source?.[k]);
}
// 另一个窗口可能刚刚写入，尚未等到本页的下一轮任务刷新。
function candidateDecisionIssue(draft){
 if(candidateEditConflicts.has(draft))return '另一页也改了这份候选，请在候选文字上方核对两页。';
 const saved=loadCandidates().get(draft?.ai_run_id);
 if(!saved)return '';
 if(['accepted','rejected'].includes(saved.decision))return '另一页已经处理这份候选，请刷新核对最新记录。';
 if(hasCandidateEdit(saved)&&(!sameCandidateSource(saved,draft)||saved.originalText!==draft.originalText||saved.text!==draft.text))
  return '另一页修改了候选，请先复制本页需要保留的文字，再刷新并重新核对。';
 return '';
}
function finishCandidateDecision(draft,decision,reviewedText){
 const runId=draft.ai_run_id,latest=candidateStore.get(runId)||draft;
 const saved=loadCandidates().get(runId);
 const laterEdit=(hasCandidateEdit(saved)&&sameCandidateSource(saved,draft)&&saved.text!==reviewedText)||
  (hasCandidateEdit(latest)&&latest.text!==reviewedText);
 for(const row of new Set([draft,latest])){
  row.decision=decision;
  if(laterEdit)row.retained_edit=true;
 }
 persistCandidates({immediate:true});
 if(!aiDraft||aiDraft.ai_run_id===runId)rememberCandidateView(latest.retained_edit?latest:null);
 return !!latest.retained_edit;
}
function authorDoPersistCandidates(){
  candidateCachePending=true;
  authorCompactCandidateStore();
  for(const item of candidateStore.values()){
   const editing=candidateEdits.get(item);
   if(editing&&!backUpCandidateEdit(item,editing))return false;
  }
  const previous=loadCandidates();
  let visibleEditChanged=false;
  const written=[];
  const rows=[...candidateStore.values()].filter(isWritingCandidate).map(item=>{
   if(!item||typeof item!=='object')return item;
   const saved=previous.get(item.ai_run_id);
   previous.delete(item.ai_run_id);
   if(saved&&recoverCandidateEdit(item,saved)&&item===aiDraft)visibleEditChanged=true;
   const editing=candidateEdits.get(item);
   const decided=['accepted','rejected'].includes(item.decision);
   if(candidateEditConflicts.has(item))return saved;
   if(saved){
    const keepSaved=()=>{
     if(editing)flagCandidateConflict(item);
     return saved;
    };
    if(!sameCandidateSource(saved,item))return keepSaved();
    if(!editing&&composingCandidate(item)&&item.text!==saved.text)return saved;
    if(!editing)item.author_edit_receipts=saved.author_edit_receipts;
    if(['accepted','rejected'].includes(saved.decision)&&!decided)return keepSaved();
    // A slow or newly opened tab may still be reading the original response.
    // Carry over the human edit without changing the server's status fields.
    if(hasCandidateEdit(saved)){
     if(!item.complete||item.originalText!==saved.originalText)return keepSaved();
     if(editing&&saved.text!==editing.before&&saved.text!==item.text){
      const copy=keepSaved();
      return decided?{...copy,decision:item.decision,retained_edit:true}:copy;
     }
     // 已发出的请求不能撤回。将晚到的手改保留为只读副本，不能用已采纳的旧文字覆盖它。
     if(decided&&(saved.retained_edit||saved.text!==item.text))item.retained_edit=true;
     if(!editing){
      if(item===aiDraft&&item.text!==saved.text)visibleEditChanged=true;
      item.text=saved.text;item.author_edited=true;
     }
    }
   }
   const clean={...item};
   if(editing){
    clean.author_edited=true;
    clean.author_edit_receipts={...saved?.author_edit_receipts,[windowDrafts.member('')]:editing.id};
    written.push({item,receipts:clean.author_edit_receipts});
   }
   delete clean._editorialAudit;
   delete clean._inspectionOnly;
   delete clean._serverAuditPromise;
   delete clean._chunks;
   delete clean.protocol_observation;
   return clean;
  }).filter(Boolean);
  // 关窗后选择继续写作，或后台任务暂存时，也必须保持输入框与手改的比较基准一致。
  // 否则下一次输入会误把旧框里的文字当作基于新稿的修改，覆盖另一窗口的手改。
  if(visibleEditChanged)editorSurface.presentCandidate(aiDraft);
  // A tab opened before this job existed has no row for it at all.
  for(const saved of previous.values()){
   if(saved.retained_edit||(hasCandidateEdit(saved)&&!['accepted','rejected'].includes(saved.decision)))rows.unshift(saved);
  }
  let serialized='';
  try{serialized=JSON.stringify(rows)}catch{return false}
  // 已经手改的候选不能从生成记录恢复，跨章节也必须优先保留。
  const essential=r=>r.retained_edit||['queued','running'].includes(r.job_status)||
   (!['accepted','rejected'].includes(r.decision)&&
    (r.ai_run_id===aiDraft?.ai_run_id||r.author_edited||r.text!==r.originalText||r.revision_request?.request_id));
  if(serialized.length>1_200_000&&rows.length>12){
   const keep=rows.filter((r,i)=>i>=rows.length-12||essential(r)||
    (r.source?.chapter_id===activeChapter&&!['accepted','rejected'].includes(r.decision)));
   serialized=JSON.stringify(keep);
  }
  authorLastPersistAt=Date.now();
  const key=cacheKey(':candidates');
  function acknowledge(){
   candidateCachePending=false;
   releaseDecidedCandidateCopies(rows);
   for(const {item,receipts} of written){
    acknowledgeCandidateEdit(item,receipts);
   }
   return true;
  }
  // 另一窗口可能已写入新稿，本页仍只看得到旧快照。重复写回相同内容也会覆盖新稿。
  if(storage.get(key)===serialized||storage.set(key,serialized))return acknowledge();
  // 存储空间不足时，只缩减能从生成记录取回的条目。失败保留原有缓存并提示用户。
  const priority=rows.filter(essential);
  return priority.length>0&&priority.length<rows.length&&storage.set(key,JSON.stringify(priority))&&acknowledge();
}

function persistCandidates({immediate=false,throttled=false}={}){
  const hasRunning=[...candidateStore.values()].some(r=>r&&['queued','running'].includes(r.job_status)&&!r.complete);
  const now=Date.now();
  if(!throttled||immediate||!hasRunning||(now-authorLastPersistAt>=1500)){
   if(authorPersistTimer){clearTimeout(authorPersistTimer);authorPersistTimer=null}
   return authorDoPersistCandidates();
  }
  if(!authorPersistTimer){
   authorPersistTimer=setTimeout(()=>{
    authorPersistTimer=null;
    authorDoPersistCandidates();
   },Math.max(120,1500-(now-authorLastPersistAt)));
  }
  return true;
}

// 只为未落盘的内容补存。空闲页的任务状态、列表顺序甚至整份列表都可能落后。
function flushPendingCandidates(){
 if(candidateCachePending||authorPersistTimer||hasUnstoredCandidateEdits())persistCandidates({immediate:true});
 else syncVisibleCandidateEdit();
}

// 取消退出或在请求途中重复刷新，可能仍只读到旧副本。只补这次核对，不打断新输入。
let pendingCandidateSync=null;
function watchCandidateAfterClosePrompt(){
 pendingCandidateSync=aiDraft?.complete?{draft:aiDraft,text:aiDraft.text}:null;
}
window.addEventListener('storage',event=>{
 if(event.key!==cacheKey(':candidates'))return;
 if(recoverCandidateEdit(aiDraft))editorSurface.presentCandidate(aiDraft);
 if(!pendingCandidateSync)return;
 const {draft,text,request}=pendingCandidateSync;
 pendingCandidateSync=null;
 if(request&&request!==queueRequest)return;
 if(draft===aiDraft&&draft.text===text&&document.querySelector('#aiOutput')?.value===text&&authorBackgroundReadsAllowed())
  syncVisibleCandidateEdit();
});

// 本机的手改独立于任务列表。重复刷新、离线或服务未返回这条任务时也要读回。
function syncVisibleCandidateEdit(render=true){
 const item=aiDraft;
 if(!item?.complete||composingCandidate(item)||candidateEdits.has(item)||candidateEditConflicts.has(item)||
    item!==activeCandidate()||['accepted','rejected'].includes(item.decision))return;
 const saved=loadCandidates().get(item.ai_run_id);
 if(saved&&recoverCandidateEdit(item,saved)){if(render)editorSurface.presentCandidate(item);return}
 if(!hasCandidateEdit(saved)||saved.text===item.text||!sameCandidateSource(saved,item)||
    saved.originalText!==item.originalText||['accepted','rejected'].includes(saved.decision))return;
 item.text=saved.text;item.author_edited=true;item.author_edit_receipts=saved.author_edit_receipts;
 if(render)editorSurface.presentCandidate(item);
}
async function refreshQueue(){
  if(!authorBackgroundReadsAllowed())return;
  if(queueLoading||!backendOnline){
   const draft=aiDraft,text=draft?.text;
   syncVisibleCandidateEdit();
   if(queueLoading&&draft?.complete&&draft===aiDraft&&text===draft.text&&!composingCandidate(draft)&&
      !candidateEdits.has(draft)&&!pendingCandidateSync)pendingCandidateSync={draft,text,request:queueRequest};
   if(!backendOnline&&!queueLoading)scheduleQueue(4000);
   return;
  }
  const scope=currentWorkspace(),owner=scope.owner;
  const request=new AbortController();
  const current=()=>queueRequest===request&&isCurrentWorkspace(scope);
  queueRequest=request;queueLoading=true;
  // 只中止这次列表读取，不能中止正在生成的任务。超时覆盖响应头和正文两个阶段。
  const deadline=setTimeout(()=>request.abort(),10000);
  try{
   const qLimit=view==='tasks'?80:40;
   const response=await fetch(`${API_BASE}/ai/queue?limit=${qLimit}&compact=1`,{signal:request.signal});
   const data=await response.json();if(!current())return;
   if(request.signal.aborted)throw new Error('任务列表读取超时');
   if(!response.ok)throw new Error(data.error||'任务列表读取失败');
   queueJobs=(data.jobs||[]).filter(job=>isWritingCandidate(job)&&
    (!job.source||candidateScopeCurrent(job))&&(!job.result?.source||candidateScopeCurrent(job.result)));
   let changedAny=false;
   for(const job of [...queueJobs].reverse()){
    if(job?.result?.compact_omitted&&['accepted','rejected'].includes(job.author_decision||job.decision||'')){
     const existing=candidateStore.get(job.ai_run_id);
     if(existing){
      const nextDec=job.author_decision||job.decision||existing.decision;
      const nextBilling=job.result.billing_state??existing.billing_state;
      if(existing.decision!==nextDec||existing.job_status!==job.status||existing.billing_state!==nextBilling){
       existing.decision=nextDec;
       existing.job_status=job.status;
       existing.billing_state=nextBilling;
       changedAny=true;
      }
     }
     continue;
    }
    const draft=receiveCandidateJob(job);
    changedAny=true;
    if(draft&&(['queued','running'].includes(job.status)||
     terminalCandidateFailure(draft)&&!draft.terminal_snapshot&&!draft.terminal_replay_complete))startRunStream(job,draft,owner);
   }
   if(changedAny)persistCandidates({throttled:queueJobs.some(job=>['queued','running'].includes(job.status))});
   else syncVisibleCandidateEdit(false);
   editorSurface.presentCandidate(activeCandidate());
   if(view==='tasks'){
    document.querySelector('#taskList [data-queue-error]')?.remove();
    renderTaskList();
   }
   updateTaskCount();
  }catch(error){
   if(current()&&view==='tasks'){
    const host=document.querySelector('#taskList');
    if(host){
     let alert=host.querySelector('[data-queue-error]');
     if(!alert){
      alert=document.createElement('p');alert.className='form-error';
      alert.dataset.queueError='';alert.setAttribute('role','alert');
      if(host.querySelector('.task-row'))host.prepend(alert);
      else host.replaceChildren(alert);
     }
     alert.textContent=request.signal.aborted?'任务列表读取超时，稍后会自动重试。':error.message||'任务列表读取失败，稍后会自动重试。';
    }
   }
  }finally{
   clearTimeout(deadline);
   if(queueRequest===request){
    if(pendingCandidateSync?.request===request)pendingCandidateSync=null;
    queueRequest=null;queueLoading=false;
    if(backendOnline)scheduleQueue(queueJobs.some(job=>['queued','running'].includes(job.status))?650:4000);
   }
  }
}

if(!document._studioCompactTaskOpenBound){
 document._studioCompactTaskOpenBound=true;
 let studioCompactTaskOpenSeq=0;
 document.addEventListener('click',async event=>{
  const btn=event.target?.closest?.('#taskList [data-task-open]');
  if(!btn)return;
  const mySeq=++studioCompactTaskOpenSeq,stillHere=currentNavigation();
  const runId=btn.dataset.taskOpen;
  if(!runId)return;
  const meta=Array.isArray(queueJobs)?queueJobs.find(j=>j&&j.ai_run_id===runId):null;
  // 另一页处理过的旧任务可能只剩摘要。本页即使已有来源，也可能只缓存了首段。
  const stored=candidateStore.get(runId);
  if(stored?.source&&(stored.complete||!meta?.result?.compact_omitted))return;
  if(!meta?.id||!backendOnline)return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const opPid=requestedProject,opBid=state.branch_id||state.project?.branch_id||'main';
  btn.disabled=true;
  try{
   const fullJob=await authorJSON(`/api/ai/jobs/${encodeURIComponent(meta.id)}`,{headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid}});
   if(!stillHere()||mySeq!==studioCompactTaskOpenSeq||view!=='tasks'||opPid!==requestedProject||opBid!==(state.branch_id||state.project?.branch_id||'main'))return;
   if(fullJob?.id!==meta.id||fullJob.ai_run_id!==runId)return toast('任务编号已变化，请刷新后重新选择');
   const draft=receiveCandidateJob(fullJob);
   if(!draft?.source)return toast('该旧任务没有原稿身份，请重新生成');
   if(!candidateScopeCurrent(draft))return toast('作品或版本已切换，请回到候选的来源作品');
   if(!chapter(draft.source.chapter_id))return toast('来源章节已不存在，无法打开候选');
   persistCandidates({immediate:true});
   if(!openWorkspaceChapter(draft.source.chapter_id))return;
   if(typeof rememberCandidateView==='function')rememberCandidateView(draft);
   requestCandidatePane(draft);
   render();
   if(draft.complete&&draft.task==='chapter_analysis')actions.chapterAnalysis({taskResult:draft});
   else if(draft.complete&&draft.task==='semantic_review')actions.reviewChapter({taskResult:draft});
   else editorSurface.presentCandidate(draft);
  }catch(err){
   if(stillHere()&&mySeq===studioCompactTaskOpenSeq&&view==='tasks'&&opPid===requestedProject&&opBid===(state.branch_id||state.project?.branch_id||'main'))toast(err?.message||'读取历史任务详情失败');
  }finally{
   if(btn.isConnected)btn.disabled=false;
  }
 },true);
}

async function startRunStream(job,draft,owner){
  if(streamReaders.has(job.id)||authorActivePrivateStreamJobs.has(job.id)||draft.complete||draft.terminal_snapshot||draft.terminal_replay_complete)return;
  const branch=state.branch_id||state.project?.branch_id||'main';
  const controller=new AbortController();streamReaders.set(job.id,controller);
  let lastReplaySequence=null,finished=false,lastPersistAt=0,lastRenderAt=0,dirtyPersist=false,dirtyRender=false,doneSeen=false,renderTimer=null;
  const current=()=>owner===requestedProject&&branch===(state.branch_id||state.project?.branch_id||'main')&&
   candidateStore.get(job.ai_run_id)===draft&&draft.job_id===job.id&&draft.ai_run_id===job.ai_run_id&&candidateScopeCurrent(draft);
  const flushUI=(forcePersist=false,forceRender=forcePersist)=>{
   const now=Date.now();
   if(dirtyPersist)candidateCachePending=true;
   if(dirtyPersist&&(forcePersist||now-lastPersistAt>=2000)){
    dirtyPersist=false;lastPersistAt=now;persistCandidates({immediate:forcePersist,throttled:!forcePersist});
   }
   if(dirtyRender){
    if(forceRender||now-lastRenderAt>=160){
     if(renderTimer){clearTimeout(renderTimer);renderTimer=null}
     dirtyRender=false;lastRenderAt=now;
     if(activeChapter===draft.source?.chapter_id&&candidateScopeCurrent(draft)&&(!aiDraft||aiDraft.ai_run_id===draft.ai_run_id)){
      editorSurface.presentCandidate(draft);
     }
    }else if(!renderTimer){
     renderTimer=setTimeout(()=>{
      renderTimer=null;
      if(current()&&dirtyRender)flushUI(false,true);
     },Math.max(30,180-(now-lastRenderAt)));
    }
   }
  };
  const acceptBatch=blocks=>{
   const deltaParts=[];
   for(const block of blocks){
    const event=parseSSE(block);if(!event||!current()||event.data?.ai_run_id!==job.ai_run_id)continue;
    if(event.event==='run'&&event.data.streaming==='ledger_replay'&&
     Number.isInteger(event.data.last_seq)&&event.data.last_seq>=0){
     lastReplaySequence=event.data.last_seq;
     if(terminalCandidateFailure(draft)&&event.data.status==='unknown'){
      draft.completion_state='unknown';dirtyPersist=true;
      if(aiDraft===draft)dirtyRender=true;
     }
    }
    if(event.event==='delta'&&!draft.complete&&!draft.terminal_snapshot&&
     (['queued','running'].includes(draft.job_status)||terminalCandidateFailure(draft))&&
     Number.isInteger(event.data.seq)&&event.data.seq>Number(draft.last_seq||0)&&typeof event.data.text==='string'){
     draft.last_seq=event.data.seq;
     deltaParts.push(event.data.text);
     dirtyPersist=true;
     if(activeChapter===draft.source?.chapter_id&&candidateScopeCurrent(draft)&&(!aiDraft||aiDraft.ai_run_id===draft.ai_run_id))dirtyRender=true;
    }
    if(event.event==='done'){
     if(Number.isInteger(event.data.last_seq)&&event.data.last_seq>=0)lastReplaySequence=event.data.last_seq;
     doneSeen=true;
    }
   }
   if(deltaParts.length){
    draft.text=(draft.text||'')+deltaParts.join('');
   }
   flushUI(doneSeen);
   if(doneSeen){
    doneSeen=false;
    scheduleQueue(0);
   }
  };
  try{
   const response=await fetch(`${API_BASE}/ai/runs/${encodeURIComponent(job.ai_run_id)}/stream?after_seq=${draft.last_seq||0}`,
    {headers:{Accept:'text/event-stream','X-Moyu-Project':owner,'X-Moyu-Branch':branch},signal:controller.signal});
   if(!response.ok||!response.body)return;
   const reader=response.body.getReader();const decoder=new TextDecoder();let buffer='';
   while(true){
    if(!current()){reader.cancel().catch(()=>{});break}
    const {value,done}=await reader.read();if(done){finished=true;break}
    if(!current()){reader.cancel().catch(()=>{});break}
    buffer+=decoder.decode(value,{stream:true});const blocks=buffer.split(/\r?\n\r?\n/);buffer=blocks.pop();
    if(blocks.length)acceptBatch(blocks);
   }
   buffer+=decoder.decode();
   if(buffer.trim())acceptBatch([buffer]);
   if(finished&&current()&&terminalCandidateFailure(draft)&&lastReplaySequence!==null&&
    Number(draft.last_seq||0)>=lastReplaySequence){draft.terminal_replay_complete=true;dirtyPersist=true}
   if(current())flushUI(true);
   if(finished&&current()&&terminalCandidateFailure(draft)&&!draft.terminal_replay_complete)scheduleQueue(0);
  }catch(error){
   if(error.name!=='AbortError')draft.streamError=terminalCandidateFailure(draft)?
    '已保存的片段暂未读全，稍后可继续查看':'连接暂时中断，任务仍在本机继续';
  }finally{
   if(!finished)controller.abort();
   if(renderTimer){clearTimeout(renderTimer);renderTimer=null}
   if(current()&&(dirtyPersist||dirtyRender))flushUI(true);
   if(streamReaders.get(job.id)===controller)streamReaders.delete(job.id);
  }
}

function writingQueueOperations(){
 return {
  markPending:()=>{candidateCachePending=true},
  reset:resetQueue, persist:persistCandidates, restore:restoreQueueJobs, schedule:scheduleQueue,
  scheduled:()=>queueTimer!==null, source:id=>jobSources.get(id), rememberSource:rememberJobSource,
  decisionIssue:candidateDecisionIssue, finishDecision:finishCandidateDecision,
  jobs:()=>queueJobs, stopStream:authorAbortGlobalRunStream, reveal:requestCandidatePane
 };
}
