'use strict';

// 正文逐条审阅。

/* ========== 正文逐条审阅：所有位置均绑定打开时的原稿 ========== */
const MoyuProseReview=(()=>{
 let session=null;
 function locatePatch(body,patch){
  const src=String(body||''),target=String(patch?.old_text||'');
  const before=String(patch?.context_before||''),after=String(patch?.context_after||'');
  const needle=before+target+after;
  const hit=target?src.indexOf(needle):-1;
  if(hit<0||src.indexOf(needle,hit+1)>=0)return {found:false,tier:0,start:-1,end:-1};
  const start=hit+before.length;
  return {found:true,tier:1,start,end:start+target.length};
 }
 // 始终按原稿坐标定位，不能把刚插入的句子当成另一处待改原文。
 function currentLocation(patch){
  const loc=patch.anchor;
  if(!loc.found)return loc;
  let offset=0;
  for(const p of session.patches){
   if(p.decision!=='accepted')continue;
   if(p.anchor.end<=loc.start)offset+=p.new_text.length-p.old_text.length;
   else if(p.anchor.start<loc.end)return {found:false,tier:0};
  }
  return {...loc,start:loc.start+offset,end:loc.end+offset};
 }
 function cleanupDom(){
  document.querySelector('#studioProseReviewBar')?.remove();
  document.querySelector('#studioProseReviewSheet')?.remove();
  const bodyEl=document.querySelector('#chapterBody');
  if(bodyEl)bodyEl.hidden=false;
  const sheet=document.querySelector('.studio-manuscript-sheet');
  if(sheet)sheet.classList.remove('is-prose-reviewing');
  const ms=document.querySelector('.workbench-manuscript');
  if(ms)ms.classList.remove('is-prose-reviewing');
 }
 function close(){
  session=null;proseReviewSaving=null;
  cleanupDom();
 }
 function tierLabel(t){return t===1?'精确匹配':'原文有变化或位置不唯一，已阻止写入'}
 // 同书切章只暂停当前审阅，切回原章继续。打开后第一帧也可能晚于切章。
 function reviewingCurrentChapter(){
  return !!session&&session.projectId===requestedProject&&session.branchId===(state.branch_id||'main')&&session.chapterId===activeChapter;
 }
 function sourceChanged(){
  const ch=chapter(session.chapterId);
  return !ch||ch.revision_id!==session.revisionId||String(ch.body||'')!==session.originalBody;
 }
 function discardReview(){
  if(!reviewingCurrentChapter()||proseReviewSaving)return;
  const notice=session.receipt?'结束核对并关闭对照稿？已提交的修改不会撤回。':'退出这次审阅？已选改稿不会写入正文。';
  if(confirm(notice)){close();render()}
 }
 // 逐条回执按送审顺序编号，只含已接受项。没有关联提案的独立精修允许省略改稿编号。
 function reviewedResultsMatch(reply,accepted,requireIds){
  if(!Array.isArray(reply?.results)||reply.results.length!==accepted.length||
     reply.applied_count!==accepted.length||reply.total_count!==accepted.length)return false;
  const seen=new Set();
  return accepted.every((patch,index)=>{
   const id=patch.id??'',row=reply.results[index];
   if(typeof id!=='string'||(requireIds&&!id.trim())||(id&&seen.has(id)))return false;
   seen.add(id);
   return row?.index===index&&row.id===id&&row.applied===true;
  });
 }
 // 保存回复与作品读回是两件事。结果不明时只允许先核对，绝不自动重发。
 async function checkAfterSave(){
  const item=session;
  if(!reviewingCurrentChapter()||!item.receipt||item.checking||proseReviewSaving)return;
  const here=currentNavigation(),readable=authorReadStillCurrent();
  const current=()=>session===item&&here()&&readable()&&reviewingCurrentChapter();
  const ready=()=>!independentWrite&&!syncInFlight&&!mergePending&&!isDirty()&&!composingEditorBinding();
  if(!ready())return toast('请先完成当前输入、保存或合并，再核对精修。');
  const button=document.querySelector('[data-pr-check]');
  item.checking=true;
  if(button){button.disabled=true;button.textContent='核对中…'}
  try{
   // 不走可能触发草稿同步的重连流程，只读取保存稿。新编辑或离页后不接收旧结果。
   const base=confirmedState;
   const remote=await readServerState(item.projectId,item.branchId,AbortSignal.timeout(30000));
   if(!current())return;
   const saved=remote.chapters.find(ch=>ch.id===item.chapterId);
   if(!ready()||!base||!saved||!saved.revision_id||!Number.isSafeInteger(remote.version)||
      remote.version<base.version||confirmedState!==base)
    return toast('本章已变化或未读到完整的正文，请核对后重试。');
   receiveState(remote,base);
   const local=chapter(item.chapterId);
   if(saved.body!==local?.body||saved.revision_id!==local.revision_id)
    return toast('本窗口的正文与保存稿不同，请先核对或合并。');
   const matches=saved.body===item.workingBody;
   if(!matches&&(item.receipt==='saved'||sourceChanged()))
    return toast('当前正文与精修稿不同，已保留对照稿，请先核对。');
   // 正文相同也可能来自手改。回执不明时还要核对原对话、提案和逐条决定。
   if(item.proposalId&&item.receipt!=='saved'){
    const baseAfterRead=confirmedState,body=saved.body,revision=saved.revision_id;
    const reply=await authorJSON('/api/studio/partner/proposals?session_id='+encodeURIComponent(item.sessionId),
     {signal:AbortSignal.timeout(30000),headers:{'X-Moyu-Project':item.projectId,'X-Moyu-Branch':item.branchId}});
    if(!current())return;
    const proposal=Array.isArray(reply?.proposals)&&reply.proposals.find(p=>p?.id===item.proposalId);
    const ch=chapter(item.chapterId),result=proposal?.result;
    const verified=matches?
     proposal?.status==='applied'&&typeof proposal.tx_id==='string'&&!!proposal.tx_id.trim()&&
      result?.tx_id===proposal.tx_id&&result.chapter_id===item.chapterId&&
      reviewedResultsMatch(result,item.patches.filter(p=>p.decision==='accepted'),true):
     proposal?.status==='pending'&&!sourceChanged();
    if(reply?.ok!==true||!item.sessionId||proposal?.session_id!==item.sessionId||proposal.kind!=='prose_edits'||
       proposal.target_id!==item.chapterId||!verified||!ready()||confirmedState!==baseAfterRead||
       ch?.body!==body||ch.revision_id!==revision)
     return toast('提案已变化或无法核实，已保留对照稿，请刷新后核对。');
   }
   if(matches){
    close();render();toast('重新读取的正文与精修稿一致，未重复提交。');
    void globalThis.MoyuStudioCenter?.reloadAll?.();
    globalThis.MoyuAgentChat?.refresh?.();
    return;
   }
   item.receipt=null;
   renderReview();
   toast('本次读取仍是原稿，选择已保留。请核对后手动保存。');
  }catch{
   if(current())toast('目前无法核对，请恢复连接后重试。没有重新提交。');
  }finally{
   item.checking=false;
   if(button?.isConnected){button.disabled=false;button.textContent='重新核对'}
  }
 }
 function showChangedSource(ms){
  cleanupDom();
  const bar=document.createElement('div');
  bar.id='studioProseReviewBar';
  bar.className='studio-prose-review-bar';
  const count=choice=>session.patches.filter(p=>p.decision===choice).length;
  const status=session.receipt;
  const message=status==='saved'?'精修已保存，显示的正文还需核对。':
   status?'未收到完整的精修确认，请先核对正文。':'原稿或版本已变化，旧精修未写入。';
  bar.innerHTML=`<div class="studio-pr-meta" role="status" ${status?`data-pr-receipt="${status}"`:'data-pr-stale'}>
    <strong>${message}</strong>
    <span>本窗口保留已接受 ${count('accepted')} 处、已拒绝 ${count('rejected')} 处。${status?'重新核对只读取，不会再次提交。':'请对照新正文后重新生成建议。'}</span>
   </div>
   <details><summary>展开旧精修稿，可选取文字</summary>
    <textarea data-pr-old-draft aria-label="旧精修稿，只读" readonly rows="5" style="width:100%;max-height:25vh"></textarea>
   </details>
   <div class="studio-pr-actions">
    ${status?'<button type="button" class="primary-btn" data-pr-check>重新核对</button>':''}
    <button type="button" class="ghost-btn" data-pr-cancel>${status?'结束核对':'放弃本次审阅'}</button></div>`;
  bar.querySelector('[data-pr-check]')?.addEventListener('click',()=>void checkAfterSave());
  bar.querySelector('[data-pr-old-draft]').value=session.workingBody;
  bar.querySelector('[data-pr-cancel]').addEventListener('click',discardReview);
  ms.prepend(bar);
 }
 function renderReview(){
  if(!reviewingCurrentChapter())return;
  const ms=document.querySelector('.workbench-manuscript');
  const sheet=document.querySelector('.studio-manuscript-sheet');
  const bodyEl=document.querySelector('#chapterBody');
  if(!ms||!sheet||!bodyEl)return;
  if(session.receipt||sourceChanged())return showChangedSource(ms);
  bodyEl.hidden=true;
  sheet.classList.add('is-prose-reviewing');
  ms.classList.add('is-prose-reviewing');

  const total=session.patches.length;
  const acceptedCnt=session.patches.filter(p=>p.decision==='accepted').length;
  const rejectedCnt=session.patches.filter(p=>p.decision==='rejected').length;
  const pendingCnt=total-acceptedCnt-rejectedCnt;
  if(session.activeIdx>=total)session.activeIdx=Math.max(0,total-1);
  const cur=session.patches[session.activeIdx];
  const curLoc=cur&&cur.decision==='pending'?currentLocation(cur):null;

  let bar=document.querySelector('#studioProseReviewBar');
  if(!bar){
   bar=document.createElement('div');
   bar.id='studioProseReviewBar';
   bar.className='studio-prose-review-bar';
   bar.setAttribute('aria-label','正文逐条改稿审阅栏');
   ms.prepend(bar);
  }
  const hasEditsReady=acceptedCnt>0;
  bar.innerHTML=`<div class="studio-pr-top">
    <div class="studio-pr-meta">
     <strong>正文逐条改稿</strong>
     <span class="studio-pr-count">#${session.activeIdx+1} / ${total}</span>
     <span class="studio-pr-stats">已接受 ${acceptedCnt} · 已拒绝 ${rejectedCnt} · 待定 ${pendingCnt}</span>
     ${curLoc?`<span class="studio-pr-tier ${curLoc.found?'is-ok':'is-miss'}">${tierLabel(curLoc.tier)}</span>`:''}
    </div>
    <div class="studio-pr-actions">
     <div class="studio-pr-group">
      <button type="button" class="ghost-btn" data-pr-prev ${session.activeIdx<=0?'disabled':''}>← 上一条</button>
      <button type="button" class="ghost-btn" data-pr-next ${session.activeIdx>=total-1?'disabled':''}>下一条 →</button>
     </div>
     <span class="studio-pr-sep" aria-hidden="true"></span>
     <div class="studio-pr-group">
      <button type="button" class="primary-btn" data-pr-accept ${!curLoc?.found?'disabled':''}>✓ 接受本条</button>
      <button type="button" class="ghost-btn" data-pr-reject ${!cur||cur.decision!=='pending'?'disabled':''}>✕ 拒绝本条</button>
     </div>
     <div class="studio-pr-group is-right">
      <button type="button" class="ghost-btn" data-pr-accept-all ${pendingCnt<=0?'disabled':''}>全部接受</button>
      ${hasEditsReady?'<button type="button" class="ghost-btn" data-pr-cancel>退出不保存</button>':''}
      <button type="button" class="${hasEditsReady?'primary-btn':'ghost-btn'} studio-pr-finish" data-pr-finish>${hasEditsReady?`完成并保存（${acceptedCnt}）`:'完成并退出'}</button>
     </div>
    </div>
   </div>
   ${cur?`<div class="studio-pr-reason"><span>第 ${session.activeIdx+1} 处 · ${cur.decision==='accepted'?'已接受':cur.decision==='rejected'?'已拒绝':'待审阅'}</span><strong>${esc(cur.reason||'局部精修')}</strong></div>`:''}`;

  const located=[];
  session.patches.forEach((p,idx)=>{
   if(p.decision!=='pending')return;
   const loc=currentLocation(p);
   if(loc.found)located.push({idx,p,start:loc.start,end:loc.end,tier:loc.tier});
  });
  located.sort((a,b)=>a.start-b.start);
  const cleanSpans=[];
  let cursor=0;
  for(const sp of located){
   if(sp.start<cursor)continue;
   cleanSpans.push(sp);
   cursor=sp.end;
  }
  let html='';
  let pos=0;
  const src=session.workingBody;
  for(const sp of cleanSpans){
   if(sp.start>pos){
    const plain=src.slice(pos,sp.start).replace(/^\n+|\n+$/g,'');
    if(plain)html+=`<div class="studio-patch-plain">${esc(plain)}</div>`;
   }
   const isAct=sp.idx===session.activeIdx;
   html+=`<div class="studio-patch-hunk ${isAct?'is-active':''}" data-pr-hunk="${sp.idx}" role="button" tabindex="0">
     <div class="studio-patch-hunk-head">
      <span class="studio-patch-badge">#${sp.idx+1}${isAct?' · 当前审阅':''}</span>
      <span class="studio-patch-hunk-reason">${esc(sp.p.reason||'局部精修')}</span>
      <span class="studio-patch-hunk-tier">${tierLabel(sp.tier)}</span>
     </div>
     <div class="studio-patch-row is-del"><span class="studio-patch-tag">原</span><del class="studio-patch-del">${esc(src.slice(sp.start,sp.end))}</del></div>
     <div class="studio-patch-row is-add"><span class="studio-patch-tag">改</span><ins class="studio-patch-add">${esc(sp.p.new_text)}</ins></div>
    </div>`;
   pos=sp.end;
  }
  if(pos<src.length){
   const tail=src.slice(pos).replace(/^\n+|\n+$/g,'');
   if(tail)html+=`<div class="studio-patch-plain">${esc(tail)}</div>`;
  }

  let viewEl=document.querySelector('#studioProseReviewSheet');
  if(!viewEl){
   viewEl=document.createElement('div');
   viewEl.id='studioProseReviewSheet';
   viewEl.className='studio-prose-review-sheet';
   bodyEl.after(viewEl);
  }
  viewEl.innerHTML=`<div class="studio-prose-review-text">${html||'<p class="studio-volume-empty">本章正文为空。</p>'}</div>`;

  bar.querySelector('[data-pr-prev]')?.addEventListener('click',()=>{if(session.activeIdx>0){session.activeIdx--;renderReview()}});
  bar.querySelector('[data-pr-next]')?.addEventListener('click',()=>{if(session.activeIdx<total-1){session.activeIdx++;renderReview()}});
  bar.querySelector('[data-pr-accept]')?.addEventListener('click',()=>decideOne(session.activeIdx,'accepted'));
  bar.querySelector('[data-pr-reject]')?.addEventListener('click',()=>decideOne(session.activeIdx,'rejected'));
  bar.querySelector('[data-pr-accept-all]')?.addEventListener('click',()=>{
   if(!reviewingCurrentChapter()||proseReviewSaving)return;
   if(sourceChanged())return renderReview();
   let skipped=0;
   for(let i=0;i<session.patches.length;i++){
    if(session.patches[i].decision==='pending'&&!applyPatchInMemory(i))skipped++;
   }
   renderReview();
   toast(skipped?`有 ${skipped} 处无法唯一定位，已跳过，请核对剩余改稿`:'已全部应用待定改稿，点击「完成并保存」即可落盘');
  });
  bar.querySelector('[data-pr-cancel]')?.addEventListener('click',discardReview);
  bar.querySelector('[data-pr-finish]')?.addEventListener('click',()=>void finishAndSave());
  viewEl.querySelectorAll('[data-pr-hunk]').forEach(el=>el.addEventListener('click',()=>{
   session.activeIdx=Number(el.dataset.prHunk);
   renderReview();
  }));
  viewEl.querySelector('.studio-patch-hunk.is-active')?.scrollIntoView({block:'center',behavior:'smooth'});
 }
 function applyPatchInMemory(idx){
  if(!reviewingCurrentChapter()||proseReviewSaving)return false;
  const p=session?.patches?.[idx];
  if(!p||p.decision!=='pending')return false;
  const loc=currentLocation(p);
  if(!loc.found){toast(`第 ${idx+1} 处未能自动定位，已跳过`);p.decision='rejected';return false}
  session.workingBody=session.workingBody.slice(0,loc.start)+p.new_text+session.workingBody.slice(loc.end);
  p.decision='accepted';
  return true;
 }
 function decideOne(idx,action){
  if(!reviewingCurrentChapter()||proseReviewSaving)return;
  if(sourceChanged())return renderReview();
  if(action==='accepted'){
   if(!applyPatchInMemory(idx))return renderReview();
  }else{
   session.patches[idx].decision='rejected';
  }
  const nextPending=session.patches.findIndex((p,i)=>i>idx&&p.decision==='pending');
  if(nextPending>=0)session.activeIdx=nextPending;
  else{
   const anyPending=session.patches.findIndex(p=>p.decision==='pending');
   if(anyPending>=0)session.activeIdx=anyPending;
  }
  renderReview();
 }
 let proseReviewSaving=null;
 async function finishAndSave(){
  if(!reviewingCurrentChapter()||proseReviewSaving||session.receipt)return;
  if(sourceChanged())return renderReview();
  const activeSess=session;
  const opPid=requestedProject,opBid=state.branch_id||'main';
  const accepted=activeSess.patches.filter(p=>p.decision==='accepted');
  const cid=activeSess.chapterId;
  const propId=activeSess.proposalId;
  proseReviewSaving=activeSess;
  try{
   if(accepted.length>0){
    let receipt=null;
    const keepForCheck=()=>{
     if(session!==activeSess||requestedProject!==opPid||(state?.branch_id||'main')!==opBid)return;
     activeSess.receipt=receipt||'unknown';
     if(reviewingCurrentChapter())renderReview();
     toast(receipt==='saved'?'精修已保存，请重新核对当前正文。':'未收到完整的精修确认，请先核对正文。');
    };
    try{
     const current=()=>{
      const ch=chapter(cid);
      return session===activeSess&&requestedProject===activeSess.projectId&&
       (state.branch_id||'main')===activeSess.branchId&&activeChapter===cid&&
       ch?.revision_id===activeSess.revisionId&&ch?.body===activeSess.originalBody;
     };
     if(!current())throw new Error('原稿已变化，请退出后重新审阅');
     if(!backendOnline)throw new Error('请恢复本机服务后再保存，已保留当前审阅');
     const data={
      chapter_id:cid,proposal_id:propId,patches:accepted.map(({anchor,decision,...patch})=>patch),
      source_revision_id:activeSess.revisionId,
      source_body_hash:await sha256(activeSess.originalBody),
      reviewed_body_hash:await sha256(activeSess.workingBody)
     };
     const acknowledge=reply=>{
      receipt=reply?.ok===true&&reply.chapter_id===cid&&reply.chapter?.id===cid&&
       reply.chapter.body===activeSess.workingBody&&reviewedResultsMatch(reply,accepted,!!propId)&&
       typeof reply.tx_id==='string'&&reply.tx_id.trim()?'saved':'unknown';
     };
     const res=await durableOperation('/api/studio/partner/chapters/apply-patches','POST',data,current,acknowledge);
     if(session!==activeSess||requestedProject!==opPid||(state?.branch_id||'main')!==opBid)return;
     if(receipt!=='saved'||chapter(cid)?.body!==activeSess.workingBody)return keepForCheck();
     toast(`已将 ${res.applied_count}/${accepted.length} 处精修写入正文并保存`);
    }catch(err){
     if(receipt||err?.receiptUnknown)return keepForCheck();
     if(session===activeSess&&reviewingCurrentChapter()){
      if(sourceChanged())renderReview();
      toast(`写入改稿失败：${err.message}`);
     }
     return;
    }
   }else{
    toast('未采纳改稿，已返回原正文');
   }
   // 精修写入后可能已经换章或去了设置页，不能重建刚打开的表单。
   const shown=view==='editor'&&reviewingCurrentChapter()&&document.querySelector('#studioProseReviewBar');
   close();
   if(shown)render();
   if(shown&&accepted.length>0&&backendOnline)void globalThis.MoyuStudioCenter?.reloadAll?.();
   globalThis.MoyuAgentChat?.refresh?.();
  }finally{
   if(proseReviewSaving===activeSess)proseReviewSaving=null;
  }
 }
 function enterReviewChapter(cid){
  if(activeChapter!==cid){if(!selectWorkspaceChapter(cid))return false;setCurrentCandidate(null)}
  if(!setWorkspaceView('editor'))return false;
  authorSetCenterTarget(null);
  return true;
 }
 function open(proposal){
  if(proseReviewSaving)return toast('正在保存改稿，请稍后再打开另一份审阅');
  const payload=proposal?.payload||{};
  const cid=payload.chapter_id||proposal?.target_id||chapter()?.id||'';
  const edits=Array.isArray(payload.edits)?payload.edits:[];
  if(!cid||!edits.length)return toast('该改稿提案没有可审阅的正文补丁');
  const targetCh=chapter(cid);
  if(!targetCh)return toast('未找到目标正文章节');
  if(proposal.id&&proposal.id===session?.proposalId&&session.chapterId===cid&&
     session.projectId===requestedProject&&session.branchId===(state.branch_id||'main')){
   if(!enterReviewChapter(cid))return;
   render();requestAnimationFrame(renderReview);return;
  }
  if(!targetCh.revision_id||payload.source_revision_id&&payload.source_revision_id!==targetCh.revision_id)
   return toast('原稿版本已变化，请保存正文后重新生成改稿建议');
  const originalBody=String(targetCh.body||'');
  const patches=edits.map(e=>({...e,decision:'pending',anchor:locatePatch(originalBody,e)}));
  const spans=patches.filter(p=>p.anchor.found).map(p=>p.anchor).sort((a,b)=>a.start-b.start);
  if(spans.length!==patches.length||spans.some((loc,i)=>i>0&&loc.start<spans[i-1].end))
   return toast('原文有变化、位置不唯一或改稿重叠，请重新生成改稿建议');
  if(hasPending()&&
     !confirm('另一份审阅还有未保存的选择。继续会放弃这些选择，是否打开新审阅？'))return;
  if(!enterReviewChapter(cid))return;
  session={
   proposalId:proposal.id||'',sessionId:proposal.session_id||'',
   chapterId:cid,
   projectId:requestedProject,branchId:state.branch_id||'main',revisionId:targetCh.revision_id,
   originalBody,workingBody:originalBody,patches,
   activeIdx:0
  };
  render();
  requestAnimationFrame(()=>renderReview());
 }
 function isSaving(){return !!proseReviewSaving}
 function hasPending(){return isSaving()||(session?.receipt!=='saved'&&!!session?.patches.some(p=>p.decision!=='pending'))}
 // 同书切章只会暂停审阅。不能让聊天的整卡操作绕过逐条选择。
 function blocksProposal(id){
  return !!id&&session?.proposalId===id&&session.projectId===requestedProject&&session.branchId===(state.branch_id||'main');
 }
 return {open,close,hasPending,isSaving,blocksProposal,isActive:reviewingCurrentChapter,remountIfActive:()=>{if(reviewingCurrentChapter()&&(sourceChanged()||!document.querySelector('#studioProseReviewSheet')))renderReview()},locatePatch};
})();

globalThis.MoyuProseReview=MoyuProseReview;
// 同书切章可能暂时没有审阅栏。关窗检查以本窗口的审阅选择为准。
registerWorkspaceExitCheck('prose-review',()=>MoyuProseReview.hasPending());
