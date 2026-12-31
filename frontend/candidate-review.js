'use strict';

/* ========== Studio 逐条红绿改稿差分引擎 ========== */
const MoyuStudioDiff=(()=>{
 function splitSegments(text,paragraphOnly=false){
  const source=String(text??'');
  if(!source)return [];
  const paragraphs=source.match(/[^\r\n]+[\r\n]*|[\r\n]+/g)||[source];
  if(paragraphOnly)return paragraphs;
  const out=[];
  for(const para of paragraphs){
   const parts=para.match(/[^。！？；!?;…\r\n]+[。！？；!?;…]*[\r\n]*|[。！？；!?;…]+[\r\n]*|[\r\n]+/g);
   // 段首标点属于后面的句子。单独对齐一个“！”会跨过真正相同的句子，导致选择错段。
   if(parts?.length>1&&/^[\s。！？；!?;…]+$/.test(parts[0]))parts.splice(0,2,parts[0]+parts[1]);
   if(parts&&parts.length){for(const part of parts)out.push(part)}
   else out.push(para);
  }
  return out;
 }
 function lcsOps(a,b){
  const m=a.length,n=b.length;
  const dp=Array.from({length:m+1},()=>new Int32Array(n+1));
  for(let i=m-1;i>=0;i-=1){
   const row=dp[i],next=dp[i+1],ai=a[i];
   for(let j=n-1;j>=0;j-=1){
    row[j]=ai===b[j]?next[j+1]+1:Math.max(next[j],row[j+1]);
   }
  }
  const ops=[];
  let i=0,j=0;
  while(i<m&&j<n){
   if(a[i]===b[j]){ops.push({type:'equal',text:a[i]});i+=1;j+=1}
   else if(dp[i+1][j]>=dp[i][j+1]){ops.push({type:'del',text:a[i]});i+=1}
   else{ops.push({type:'add',text:b[j]});j+=1}
  }
  while(i<m){ops.push({type:'del',text:a[i]});i+=1}
  while(j<n){ops.push({type:'add',text:b[j]});j+=1}
  return ops;
 }
 function buildHunks(beforeText,afterText){
  const before=String(beforeText??''),after=String(afterText??'');
  if(before===after)return before?[{id:'h0',type:'equal',before,after,choice:'accept'}]:[];
  // 新增、删除或超大段落直接整段核对，避免构造没有必要的对比矩阵。
  const whole=()=>[{id:'h0',type:'change',before,after,choice:'accept'}];
  if(!before||!after||before.length+after.length>400000)return whole();
  let segA=splitSegments(before,false),segB=splitSegments(after,false);
  if((segA.length+1)*(segB.length+1)>120000||segA.length+segB.length>8000){
   segA=splitSegments(before,true);segB=splitSegments(after,true);
  }
  if((segA.length+1)*(segB.length+1)>120000||segA.length+segB.length>8000){
   return whole();
  }
  const ops=lcsOps(segA,segB),hunks=[];
  let pendingDel='',pendingAdd='',eqBuf='';
  const flushEq=()=>{if(eqBuf){hunks.push({id:'h'+hunks.length,type:'equal',before:eqBuf,after:eqBuf,choice:'accept'});eqBuf=''}};
  const flushChange=()=>{
   if(pendingDel||pendingAdd){
    hunks.push({id:'h'+hunks.length,type:'change',before:pendingDel,after:pendingAdd,choice:'accept'});
    pendingDel='';pendingAdd='';
   }
  };
  for(const op of ops){
   if(op.type==='equal'){flushChange();eqBuf+=op.text}
   else{flushEq();if(op.type==='del')pendingDel+=op.text;else pendingAdd+=op.text}
  }
  flushChange();flushEq();
  // 无论怎样断句，接受全部和保留全部都必须逐字还原。
  if(compose(hunks)!==after||hunks.map(h=>h.before).join('')!==before)return whole();
  return hunks;
 }
 function compose(hunks){
  return (hunks||[]).map(item=>item.type==='change'&&item.choice==='reject'?item.before:item.after).join('');
 }
 return {splitSegments,buildHunks,compose};
})();
globalThis.MoyuStudioDiff=MoyuStudioDiff;

// 候选对比和选区原位替换共用一把锁，只有持有方才能释放。
let adopting=false;
function beginCandidateAdoption(){
 if(adopting)return null;
 adopting=true;
 let released=false;
 return ()=>{
  if(released)return;
  released=true;adopting=false;
  editorSurface.presentCandidate(activeCandidate());
 };
}

// 各入口共用这一份快照。等待存盘或网络返回时，不读后来在后台刷新的候选文本。
function snapshotCandidate(draft){
 if(!draft?.ai_run_id||!draft.source?.range||!candidateScopeCurrent(draft))throw new Error('请回到这份候选的来源作品和章节');
 const issue=candidateDecisionIssue(draft);
 if(issue)throw new Error(issue);
 if(candidateReadOnly(draft))throw new Error(draft.material_issue||'这份候选仅供查看，请按当前稿件生成新候选');
 if(draft.safe_to_apply===false)throw new Error('这份候选未通过完整性检查，请重新生成');
 const source={...draft.source,range:{...draft.source.range}};
 const target=chapter(source.chapter_id);
 if(!target||target.id!==activeChapter)throw new Error('请先切换到候选的来源章节');
 const body=target.body,runId=draft.ai_run_id,text=draft.text,originalText=draft.originalText;
 if(!['append','replace','structure'].includes(source.mode)||typeof text!=='string'||!text.trim())
  throw new Error('候选内容不完整，请重新生成');
 if(target.revision_id!==source.source_revision_id)throw new Error('原稿已修改，请按新稿重新生成');
 const sameLocation=currentNavigation();
 const sameScope=()=>sameLocation()&&candidateScopeCurrent({source})&&activeChapter===source.chapter_id;
 const current=()=>{
  const latest=chapter(source.chapter_id),other=candidateStore.get(runId);
  const next=draft.source;
  return sameScope()&&!!latest&&latest.body===body&&latest.revision_id===source.source_revision_id&&
   (!other||other===draft)&&draft.ai_run_id===runId&&draft.text===text&&draft.originalText===originalText&&
   !candidateReadOnly(draft)&&!candidateDecisionIssue(draft)&&draft.safe_to_apply!==false&&candidateScopeCurrent(draft)&&
   next.chapter_id===source.chapter_id&&next.source_revision_id===source.source_revision_id&&
   next.source_body_hash===source.source_body_hash&&next.mode===source.mode&&
   next.range?.start===source.range.start&&next.range?.end===source.range.end&&next.range?.quote===source.range.quote;
 };
 return {draft,source,runId,text,originalText,body,sameScope,current};
}

function candidateSelectionIssue(snapshot,chosen){
 if(!snapshot.current())return candidateDecisionIssue(snapshot.draft)||'原稿或候选已经变化。请关闭比较窗口，重新核对后再采纳。';
 if(chosen===snapshot.source.range.quote&&snapshot.source.mode==='replace')return '当前选择与原文相同，未改动正文。';
 if(!chosen.trim())return '请选择要采纳的内容。';
 return candidateOutputIssues({...snapshot.draft,text:chosen}).join('；');
}

// 首次采纳正文必须返回写入后的修订。后来编辑或撤销过时，复核只确认曾经采纳，不补记撤销。
function candidateReceiptState(snapshot,payload,result,sentVersion){
 if(result?.applied!==true||typeof result.idempotent!=='boolean')return null;
 const {source,body}=snapshot,remote=normalizeState(result.state);
 if(!remote||remote.project.id!==source.project_id||(remote.branch_id||remote.project.branch_id||'main')!==source.branch_id||
    !Number.isSafeInteger(remote.version)||(confirmedState?.project?.id===source.project_id&&remote.version<(confirmedState.version??0))||
    !remote.chapters.length||
    new Set(remote.chapters.map(item=>item.id)).size!==remote.chapters.length)return null;
 // 首次采纳一定登记作者决定，哪怕只写总纲、不改章节版本。只读复核可以返回相同的书库版本。
 if(!result.idempotent&&Number.isSafeInteger(sentVersion)&&remote.version<=sentVersion)return null;
 const updated=result.chapter;
 if(result.idempotent&&updated===undefined)return remote;
 const saved=remote.chapters.find(item=>item.id===source.chapter_id);
 if(!saved)return null;
 if(source.mode==='structure'){
  if(updated!==undefined||saved.body!==body||saved.revision_id!==source.source_revision_id)return null;
  const {structured}=payload;
  if(structured&&snapshot.draft.task==='scene'){
   try{if(!MoyuSync.sameDraft(JSON.parse(saved.scene_plan),structured))return null}catch{return null}
  }
  if(structured&&snapshot.draft.task==='summary'&&
    (!Array.isArray(structured.events)||!Array.isArray(structured.open_threads)||
     saved.recap!==structured.events.join('\n')||saved.next_brief!==structured.open_threads.join('\n')))return null;
  return remote;
 }
 if(updated?.id!==source.chapter_id||typeof updated.revision_id!=='string'||!updated.revision_id||
    updated.revision_id===source.source_revision_id||saved.revision_id!==updated.revision_id||saved.body!==updated.body)return null;
 const expected=source.mode==='append'?body+payload.replacement:
  body.slice(0,MoyuSync.utf16Offset(body,source.range.start))+payload.replacement+body.slice(MoyuSync.utf16Offset(body,source.range.end));
 return saved.body===expected?remote:null;
}

async function sendReviewedCandidate(snapshot,chosenText){
 const {draft,source,runId,text,originalText,body,current}=snapshot;
 const issue=candidateSelectionIssue(snapshot,chosenText);
 if(issue)throw new Error(issue);
 const [bodyHash,candidateHash]=await Promise.all([sha256(body),sha256(chosenText)]);
 if(bodyHash!==source.source_body_hash||!current())throw new Error('原稿或候选已修改，请重新核对');
 const replacement=source.mode==='append'?`${body?'\n\n':''}${chosenText}`:chosenText;
 let structured=draft.structured;
 if(source.mode==='structure'&&chosenText!==originalText){
  try{structured=JSON.parse(chosenText)}catch{throw new Error('候选内容格式有误，请保持字段完整或重新生成')}
 }
 const payload={
  ...source,start:source.range.start,end:source.range.end,replacement,structured,candidate_hash:candidateHash,
  decision:chosenText===originalText?'accepted':'edited',expected_head:confirmedState?.head_revision,
  reason:chosenText===text?'作者查看差异后确认采纳':'作者逐条筛选差异后确认采纳'};
 let sentVersion;
 try{
  return await durableOperation(`${API_BASE}/ai/runs/${encodeURIComponent(runId)}/apply`,'POST',payload,current,result=>{
   // 在更新编辑器和清空对照稿之前确认回执，避免旧稿先被当作已保存稿。
   if(!candidateReceiptState(snapshot,payload,result,sentVersion)){
    const error=new Error('采纳回执无法核对');
    error.receiptUnknown=true;
    throw error;
   }
  },()=>{sentVersion=confirmedState?.version});
 }catch(error){
  if(!error.receiptUnknown)throw error;
 }
 // 回执不明时，保留当次确认的内容。即使轮询已经看到“已采纳”，仍可只读核对。
 snapshot.pendingReceipt={payload:MoyuSync.copy(payload),chosenText};
 throw new Error('未收到保存回执。');
}

async function readCandidateReceipt(snapshot){
 const {sameScope,source,runId,pendingReceipt}=snapshot;
 const base=confirmedState;
 const unchanged=()=>sameScope()&&confirmedState===base&&!independentWrite&&!syncInFlight&&!mergePending&&!isDirty();
 if(!unchanged())throw new Error('请先保存当前稿件并处理冲突，再核对采纳结果。');
 let response,result;
 try{
  response=await fetch(`${API_BASE}/ai/runs/${encodeURIComponent(runId)}/apply-receipt`,{
   method:'POST',headers:{'Content-Type':'application/json','X-Moyu-Project':source.project_id,'X-Moyu-Branch':source.branch_id},
   body:JSON.stringify(pendingReceipt.payload),signal:AbortSignal.timeout(30000)});
  result=await response.json();
 }catch{throw new Error('书库暂时没有返回核对结果，请稍后重试。')}
 if(!response.ok)throw new Error(result?.error||'暂时无法核对采纳结果，请稍后再试。');
 if(!unchanged())throw new Error('核对期间稿件或作品已变化，请重新核对。');
 if(result?.applied===false){
  delete snapshot.pendingReceipt;
  throw new Error('尚未查到这次采纳记录，未重复写入。请核对原稿后再决定是否采纳。');
 }
 const remote=candidateReceiptState(snapshot,pendingReceipt.payload,result);
 if(!remote||!result.idempotent)
  throw new Error('采纳记录与当前作品无法核对，请刷新后检查原稿。');
 receiveState(remote,base);
 delete snapshot.pendingReceipt;
 return result;
}

async function commitReviewedCandidate(snapshot,chosenText){
 const {draft,source,text,body,sameScope}=snapshot;
 if(snapshot.pendingReceipt&&chosenText!==snapshot.pendingReceipt.chosenText)
  throw new Error('上次采纳尚未核对，请先确认写入结果。');
 const result=snapshot.pendingReceipt?await readCandidateReceipt(snapshot):await sendReviewedCandidate(snapshot,chosenText);
 if(!sameScope())return result;
 // 撤销只回退本次正文替换。已经采纳的任务仍保留记录，防止再次写入。
 // 回执丢失后重试，只有服务端确认仍是那次采纳写入的版本才允许补记撤销。
 const latest=chapter(source.chapter_id);
 if(source.mode!=='structure'&&typeof result.chapter?.body==='string'&&result.chapter.revision_id&&
    result.chapter.id===source.chapter_id&&latest?.revision_id===result.chapter.revision_id&&
    result.chapter.revision_id!==source.source_revision_id&&latest.body===result.chapter.body&&
    typeof authorRememberUndo==='function'){
  authorRememberUndo({id:source.chapter_id,body},result.chapter.body);
 }
 return {...result,retainedEdit:finishCandidateDecision(draft,'accepted',text)};
}

function showCandidateDifference(draft,opts={}){
 if(adopting||document.querySelector('[data-candidate-review]'))return;
 let snapshot;
 try{snapshot=snapshotCandidate(draft)}catch(error){toast(error.message);return}
 const {source,body,text}=snapshot;
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.candidateReview='1';
 const previous=document.activeElement,append=source.mode==='append',structure=source.mode==='structure';
 const before=append?(Array.from(body.slice(-400)).slice(-160).join('')||'本章还没有正文'):source.range.quote||'';
 const target={outline:'故事总纲',scene:'本章场景计划',summary:'章节回顾与下一章任务',check:'本章审稿记录',brainstorm:'创意方向'}[draft.task]||'创作资料';
 const title=structure?`确认写入${target}`:append?'确认续写到章末':before===body?'确认整章改稿':'确认替换选中内容';
 const location=structure?'保存到创作资料，正文不变':append?'在原稿末尾另起一段':`将替换原文 ${candidateCharacters(before)} 字`;
 const hunks=structure||append?[]:MoyuStudioDiff.buildHunks(before,text);
 const changes=hunks.filter(h=>h.type==='change');
 const currentMerged=()=>changes.length?MoyuStudioDiff.compose(hunks):text;
 let index=0;
 function hunkHtml(item){
  if(item.type==='equal'){
   const snippet=Array.from(item.before.trim());
   if(!snippet.length)return '';
   const short=snippet.length>72?snippet.slice(0,34).join('')+' …… '+snippet.slice(-28).join(''):snippet.join('');
   return `<div class="studio-diff-context">${esc(short)}</div>`;
  }
  index++;
  return `<article class="studio-diff-hunk" data-hunk-id="${item.id}" data-choice="accept">
   <div class="studio-diff-hunk-bar"><span>第 ${index} 处${item.before&&item.after?'修改':item.after?'新增':'删除'}</span><div class="studio-diff-hunk-actions">
    <button type="button" class="studio-diff-btn" data-hunk-id="${item.id}" data-hunk-choice="accept">接受</button>
    <button type="button" class="studio-diff-btn" data-hunk-id="${item.id}" data-hunk-choice="reject">保留原文</button>
   </div></div>
   <div class="studio-diff-lines">${item.before?`<div class="studio-diff-del">− ${esc(item.before)}</div>`:''}${item.after?`<div class="studio-diff-add">+ ${esc(item.after)}</div>`:''}</div>
  </article>`;
 }
 wrap.innerHTML=`<div class="modal candidate-modal candidate-review" role="dialog" aria-modal="true" aria-labelledby="candidate-review-title">
  <h3 id="candidate-review-title">${title}</h3>
  <p class="modal-help">《${esc(chapter(source.chapter_id).title||'来源章节')}》 · ${location}</p>
  ${changes.length?`<section class="studio-diff-panel" aria-label="逐条比较改动">
   <div class="studio-diff-head"><span class="studio-diff-summary" data-diff-summary aria-live="polite"></span><div class="studio-diff-bulk"><button type="button" class="ghost-btn" data-diff-all="accept">全部接受</button><button type="button" class="ghost-btn" data-diff-all="reject">全部保留原文</button></div></div>
   <div class="studio-diff-list" data-diff-list>${hunks.map(hunkHtml).join('')}</div>
  </section>`:''}
  <div class="candidate-columns"><section><h4>${append?'原文末尾':structure?'来源正文':'修改前'}</h4><pre></pre></section><section><h4>候选内容</h4><pre data-merged-preview></pre></section></div>
  <div class="modal-actions"><span data-result-note role="status"></span><button type="button" class="ghost-btn" data-close>继续比较</button><button type="button" class="primary-btn" data-apply>确认采纳</button></div>
 </div>`;
 document.body.append(wrap);
 const find=selector=>wrap.querySelector(selector);
 find('.candidate-columns pre').textContent=before;
 const preview=find('[data-merged-preview]'),applyBtn=find('[data-apply]'),closeBtn=find('[data-close]'),note=find('[data-result-note]');
 const controls=[...wrap.querySelectorAll('button')];
 const articles=[...wrap.querySelectorAll('article[data-hunk-id]')];
 function update(){
  if(changes.length){
   const accepted=changes.filter(h=>h.choice==='accept').length;
   find('[data-diff-summary]').textContent=`共 ${changes.length} 处改动 · 接受 ${accepted} 处 · 保留原文 ${changes.length-accepted} 处`;
   articles.forEach((el,i)=>{
    el.dataset.choice=changes[i].choice;
    for(const btn of el.querySelectorAll('button')){
     const active=String(btn.dataset.hunkChoice===changes[i].choice);
     btn.dataset.active=active;btn.setAttribute('aria-pressed',active);
    }
   });
  }
  const merged=currentMerged(),issue=candidateSelectionIssue(snapshot,merged);
  preview.textContent=merged;
  note.textContent=issue||(structure?`将写入${target}`:`将${append?'续写':'采用'} ${candidateCharacters(merged)} 字 · 采纳后可撤销`);
  note.dataset.issue=String(!!issue);
  applyBtn.disabled=adopting||!!issue;
 }
 wrap.querySelectorAll('[data-diff-all],[data-hunk-choice]').forEach(btn=>btn.onclick=()=>{
  if(adopting)return;
  for(const item of changes){
   if(btn.dataset.diffAll||btn.dataset.hunkId===item.id)item.choice=btn.dataset.diffAll||btn.dataset.hunkChoice;
  }
  update();
 });
 function close(){
  wrap.remove();if(previous?.isConnected)previous.focus({preventScroll:true});
 }
 closeBtn.onclick=()=>{if(!adopting)close()};
 wrap.addEventListener('keydown',event=>{
  event.stopPropagation();
  if(event.key==='Escape'){event.preventDefault();if(!adopting)close()}
  if(event.key!=='Tab')return;
  const enabled=controls.filter(btn=>!btn.disabled);
  if(!enabled.length){event.preventDefault();return}
  if(event.shiftKey&&document.activeElement===enabled[0]){event.preventDefault();enabled.at(-1).focus()}
  else if(!event.shiftKey&&document.activeElement===enabled.at(-1)){event.preventDefault();enabled[0].focus()}
 });
 applyBtn.onclick=async()=>{
  if(adopting||applyBtn.disabled)return;
  const chosenText=currentMerged();
  const release=beginCandidateAdoption();if(!release)return;
  controls.forEach(btn=>btn.disabled=true);applyBtn.textContent=snapshot.pendingReceipt?'正在核对…':'正在保存…';
  try{
   const result=await commitReviewedCandidate(snapshot,chosenText);
   close();
   if(!snapshot.sameScope())return;
   if(!result.retainedEdit&&!draft.candidate_revision?.parent_run_id&&typeof authorSetRightPaneMode==='function'){
    authorSetRightPaneMode('chat',{uncollapse:false,clearExplicit:true});
   }
   render();
   if(typeof opts.onApplied==='function'){try{opts.onApplied({draft,result,chosenText})}catch{}}
   if(result.retainedEdit){
    if(aiDraft?.ai_run_id===snapshot.runId&&typeof authorRevealWorkbenchSection==='function')authorRevealWorkbenchSection('workbenchCandidateSection');
    toast('已按确认时的内容采纳。另一页的手改候选已单独保留，请复制核对。');
    return;
   }
   toast(structure?'已保存到'+target:result.idempotent&&!result.chapter?'这份候选曾经采纳过，已保留最新正文':'候选已保存，可在正文工具栏撤销');
  }catch(error){
   if(!wrap.isConnected){toast('请刷新核对已保存的内容');return}
   const pending=!!snapshot.pendingReceipt;
   controls.forEach(btn=>btn.disabled=pending&&btn!==applyBtn&&btn!==closeBtn);
   applyBtn.textContent=pending?'核对采纳结果':'确认采纳';
   applyBtn.disabled=!pending&&!!candidateSelectionIssue(snapshot,chosenText);
   note.dataset.issue='true';note.textContent=pending?error.message+' 请核对上次采纳结果，不会重复写入。':`采纳未完成：${error.message}`;
   (pending?applyBtn:closeBtn).focus({preventScroll:true});
  }finally{release()}
 };
 update();closeBtn.focus({preventScroll:true});
}
