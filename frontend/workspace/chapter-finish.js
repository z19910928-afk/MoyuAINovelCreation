'use strict';

// 完章与版本。

const authorChapterFinishes=new Map();

let authorFinishing=null;

function authorFinishSource(c){
 return JSON.stringify(['title','body','chapter_goal','scene_plan','pov','next_brief','recap','hook','foreshadowing_op'].map(key=>c?.[key]||''));
}

registerWorkspaceAction("prepareChapterHandoff",async()=>{
 const c=chapter();if(!c)return;
 const scope={...authorAgentScope(),chapter_id:c.id};
 const current=()=>scope.owner===requestedProject&&scope.branch===(state.branch_id||'main')&&activeChapter===scope.chapter_id;
 try{
  if(!backendOnline||!await syncBackend())throw new Error('请先保存或合并当前稿件，再承接上章。');
  if(!current())return;
  const path=`/api/chapters/${encodeURIComponent(c.id)}/handoff`;
  const preview=await authorJSON(path,{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
  if(!current())return;
  const requestId=crypto.randomUUID();let committed=false;
  const wrap=authorForm('承接上章，准备本章',`<label>《${esc(preview.previous.title)}》的交接
   <textarea id="handoffPrevious" readonly>${escTextarea(preview.previous.next_brief)}</textarea></label>
   ${preview.previous.recap?`<details><summary>上章回顾</summary><pre class="prompt-preview">${esc(preview.previous.recap)}</pre></details>`:''}
   ${(preview.warnings||[]).map(message=>`<p class="modal-help">${esc(message)}</p>`).join('')}
   <label>本章目标<textarea id="handoffGoal" maxlength="5000" required>${escTextarea(preview.draft.chapter_goal)}</textarea></label>
   <label>场景计划<textarea id="handoffScenes" maxlength="20000">${escTextarea(preview.draft.scene_plan)}</textarea></label>
   <label>视角<input id="handoffPov" maxlength="500" value="${esc(preview.draft.pov)}"></label>`,async form=>{
    if(!current())throw new Error('作品或章节已切换，请回到原章节重新承接。');
    if(!committed){
     const data={request_id:requestId,source_token:preview.source_token,
      chapter_goal:form.querySelector('#handoffGoal').value,scene_plan:form.querySelector('#handoffScenes').value,
      pov:form.querySelector('#handoffPov').value};
     await durableOperation(path,'POST',data,current,()=>{
      committed=true;authorLockCommittedForm(form);form.querySelector('[type="submit"]').textContent='重新读取已保存任务';
     });
    }else{
     const before=MoyuSync.copy(state),remote=await readServerState(scope.owner,scope.branch);
     if(!current())throw new Error('本章任务已经保存，请回到来源章节查看。');
     receiveState(remote,before);
    }
    if(current()){render();toast('本章任务已保存，可以继续写作')}
   },'确认本章任务');
  wrap.dataset.chapterHandoff=c.id;
 }catch(error){if(current())toast(error.message)}
});

function authorNextUnfinishedChapter(id){
 return state.chapters.slice(state.chapters.findIndex(item=>item.id===id)+1).find(item=>item.status!=='完成');
}

registerWorkspaceAction("finishChapter",async(opts={})=>{
 if(authorFinishing)return toast('正在保存本章归档，请稍候');
 if(state.project.book_status==='complete')return toast('全书已完稿，请先在终稿检查中恢复写作');
 const c=chapter();if(!c||Array.from(c.body.replace(/\s/g,'')).length<60)return toast('先写出一小段完整正文，再归档');
 const owner=requestedProject,branch=state.branch_id||'main',key=JSON.stringify([owner,branch,c.id]);
 const stillHere=currentNavigation(),initial=authorFinishSource(c);
 let archived=false,notice='';
 const checkHistory='请打开“码字工具 → 本章修改历史”核对归档记录，先不要重复提交。';
 authorFinishing={owner,branch,chapterId:c.id};
 document.querySelector('[data-action="finishChapter"]')?.setAttribute('disabled','');
 try{
  if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
  const sameBook=()=>stillHere()&&owner===requestedProject&&branch===(state.branch_id||'main');
  if(!sameBook()||activeChapter!==c.id)throw new Error('作品或章节已经切换，请回到原章继续归档');
  if(authorFinishSource(chapter(c.id))!==initial)throw new Error('保存期间稿件有修改，请核对后再归档');
  let currentChapter=chapter(c.id);
  const alreadyComplete=currentChapter.status==='完成';
  const source=authorFinishSource(currentChapter);
  let finish=authorChapterFinishes.get(key);
  if(!finish||finish.source!==source){finish={source,nextId:null,done:false,receipts:{},unknown:null,afterCreateHash:''};authorChapterFinishes.set(key,finish)}
  const sourceCurrent=()=>sameBook()&&activeChapter===c.id&&authorFinishSource(chapter(c.id))===finish.source;
  const pending=state.memory.filter(m=>m.source_chapter_id===c.id&&!['accepted','已确认','rejected','已拒绝','retracted','已撤回'].includes(m.status));
  if(pending.length){
   const wrap=document.createElement('div');wrap.className='modal-backdrop';
   wrap.innerHTML=`<div class="modal"><div class="studio-wiz-head"><div><h3>🧠 本章有 ${pending.length} 条新线索待入库</h3><p class="modal-help">你可以一键全部确认并继续完成本章，或逐条核对。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭">×</button></div>
    <ul class="studio-finish-mem-list">${pending.slice(0,8).map(m=>`<li><strong>${esc(m.name||m.type||'记忆')}</strong>：${esc(String(m.note||'').slice(0,90))}</li>`).join('')}</ul>
    <div class="modal-actions"><button type="button" class="ghost-btn" data-review-each>去逐条核对</button><button type="button" class="primary-btn" data-confirm-all>✓ 一键全部确认并完章</button></div></div>`;
   document.body.append(wrap);
   wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
   wrap.querySelector('[data-review-each]').onclick=()=>{wrap.remove();actions.chapterAnalysis()};
   wrap.querySelector('[data-confirm-all]').onclick=async()=>{
    wrap.remove();
    if(!sourceCurrent()||!pending.every(m=>state.memory.includes(m)))return toast('稿件或线索已有变化，请重新核对');
    pending.forEach(m=>{m.status='已确认'});
    save();
    if(await syncBackend()&&sourceCurrent())actions.finishChapter(opts);
   };
   return {ok:false,pendingMemory:pending.length};
  }
  const needDigest=!currentChapter.chapter_goal.trim()||!currentChapter.scene_plan.trim()||!currentChapter.pov.trim()||!String(currentChapter.recap||'').trim()||!String(currentChapter.next_brief||'').trim();
  let autoLedgerUpdates=null;
  let autoDigestFetched=false;
  let autoDigestData=null;
  if(needDigest){
   let digest=null;
   if(backendOnline){
    try{
     const dResp=await authorRequestChapterDigest({'X-Moyu-Project':owner,'X-Moyu-Branch':branch},
      c.id,currentChapter.body,authorAIModelConfigured());
     digest=dResp?.digest||null;
     autoDigestData=digest;
     autoLedgerUpdates=dResp?.ledger_updates||null;
     autoDigestFetched=true;
    }catch{}
   }
   if(!sourceCurrent())throw new Error('提炼期间章节或稿件已经改变，已暂停归档，请核对后重试');
   currentChapter=chapter(c.id);
   const paras=String(currentChapter.body||'').replace(/\r\n/g,'\n').split('\n').map(s=>s.trim()).filter(Boolean);
   const firstP=(paras[0]||'').slice(0,80),lastP=(paras[paras.length-1]||'').slice(-90);
   const curIdx=state.chapters.findIndex(item=>item.id===c.id);
   const prevCh=curIdx>0?state.chapters[curIdx-1]:null;
   if(!currentChapter.chapter_goal.trim())currentChapter.chapter_goal=digest?.chapter_goal||prevCh?.next_brief?.trim()||(firstP?`推进《${currentChapter.title}》主线：${firstP}`:`完成《${currentChapter.title}》核心剧情推进`);
   if(!currentChapter.scene_plan.trim())currentChapter.scene_plan=digest?.scene_plan||(firstP&&lastP&&firstP!==lastP?`开场：${firstP.slice(0,50)} → 收束：${lastP.slice(0,50)}`:currentChapter.chapter_goal);
   if(!currentChapter.pov.trim())currentChapter.pov=digest?.pov||prevCh?.pov?.trim()||'第三人称限知';
   if(!String(currentChapter.recap||'').trim()&&digest?.recap)currentChapter.recap=digest.recap;
   if(!String(currentChapter.hook||'').trim()&&digest?.hook)currentChapter.hook=digest.hook;
   if(!String(currentChapter.next_brief||'').trim()&&digest?.next_brief)currentChapter.next_brief=digest.next_brief;
   finish.source=authorFinishSource(currentChapter);
   save();
   if(!await syncBackend())throw new Error('自动补全本章交接摘要后尚未保存，请稍后重试');
   if(!sourceCurrent())throw new Error('交接内容已改变，请重新核对本章');
   currentChapter=chapter(c.id);
  }
  finish.receipts=finish.receipts||{};finish.unknown=finish.unknown||null;
  const commitHeaders={'X-Moyu-Project':owner,'X-Moyu-Branch':branch};
  const stages=['prewrite','precommit','postcommit'];
  const chapterRevision=()=>chapter(c.id)?.revision_id||'';
  const receiptMatches=stage=>!!finish.receipts[stage]&&finish.receipts[stage].revision_id===chapterRevision()&&
   typeof finish.receipts[stage].id==='string';
  let history;
  const readHistory=async()=>{
   if(history!==undefined)return history;
   try{
    const response=await fetch(`${API_BASE}/chapters/${encodeURIComponent(c.id)}/commits`,{
     headers:{Accept:'application/json',...commitHeaders},signal:AbortSignal.timeout(30000)});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(typeof data?.error==='string'&&data.error||`归档记录读取失败（${response.status}）`);
    if(data?.chapter_id!==c.id||!Array.isArray(data.commits))throw new Error('归档记录格式异常');
    history=data.commits;
   }catch(error){history=error}
   return history;
  };
  const historyReceipt=(stage,revision)=>{
   if(!Array.isArray(history))return null;
   if(!finish.unknown||finish.unknown.stage!==stage||finish.unknown.revision!==revision)return null;
   const key=finish.unknown.idempotency_key;
   const row=typeof key==='string'&&key&&history.find(item=>item&&item.stage===stage&&['passed','overridden'].includes(item.status)&&
    item.revision_id===revision&&item.snapshot?.chapter_id===c.id&&item.snapshot?.revision_id===revision&&
    item.snapshot?.idempotency_key===key&&item.snapshot?.idempotency_key!==undefined&&
    typeof item.id==='string'&&/^commit_[0-9a-f]{32}$/.test(item.id));
   if(!row)throw new Error('上次归档结果尚未确认。'+checkHistory);
   return row?{id:row.id,revision_id:row.revision_id,status:row.status,
    state_hash:typeof row.snapshot?.state_hash==='string'?row.snapshot.state_hash:'',state_version:null}:null;
  };
  const refreshFromServer=async()=>{
   const before=MoyuSync.copy(state);
   const remote=await readServerState(owner,branch,AbortSignal.timeout(30000));
   const saved=remote.chapters.find(row=>row.id===c.id);
   if(!sameBook()||activeChapter!==c.id||!saved||authorFinishSource(saved)!==finish.source||
      !Number.isSafeInteger(remote.version))throw new Error('本章或交接内容已经变化，请回到本章重新核对');
   receiveState(remote,before);
   return saved;
  };
  let alreadyArchived=false;
  if(receiptMatches('postcommit')){
   const done=finish.receipts.postcommit;
   if(done.state_hash){
    // 重按前先回读，区分同一归档的重复点击与作者在真实修改后的再次归档。
    const saved=await refreshFromServer();
    if(saved.revision_id!==done.revision_id)throw new Error('本章或交接内容已经变化，请回到本章重新核对');
    if(state.state_hash&&(state.state_hash===done.state_hash||state.state_hash===finish.afterCreateHash))alreadyArchived=true;
    else{finish.receipts={};finish.unknown=null;finish.afterCreateHash=''}
   }else alreadyArchived=true;
  }
  if(!alreadyArchived&&(finish.unknown||Object.keys(finish.receipts).length)){
   if(finish.unknown&&!Array.isArray(await readHistory()))
    throw new Error('上次归档结果尚未确认。'+checkHistory);
   let confirmed=false;
   for(const stage of stages){
    if(receiptMatches(stage)){confirmed=true;continue}
    const row=historyReceipt(stage,chapterRevision());
    if(row){finish.receipts[stage]=row;confirmed=true}
   }
   if(finish.unknown)finish.unknown=null;
   if(confirmed){
    const saved=await refreshFromServer();
    if(saved.revision_id!==chapterRevision())throw new Error('本章或交接内容已经变化，请回到本章重新核对');
   }
   if(receiptMatches('postcommit')){
    const done=finish.receipts.postcommit;
    if(!done.state_hash||!state.state_hash||done.state_hash===state.state_hash||state.state_hash===finish.afterCreateHash)alreadyArchived=true;
    else{finish.receipts={};finish.unknown=null;finish.afterCreateHash=''}
   }
   if(!alreadyArchived&&receiptMatches('precommit')&&finish.receipts.precommit.state_hash&&state.state_hash&&
      finish.receipts.precommit.state_hash!==state.state_hash){finish.receipts={};finish.unknown=null;finish.afterCreateHash=''}
  }
  if(alreadyArchived&&chapter(c.id)?.status!=='完成'){
   await refreshFromServer();
   if(chapter(c.id)?.status!=='完成')throw new Error('归档记录与本章状态不一致，请刷新后核对本章。');
  }
  const receipts=new Set(Object.values(finish.receipts).filter(row=>row&&typeof row.id==='string').map(row=>row.id));
  for(const stage of stages){
   if(alreadyArchived)break;
   if(receiptMatches(stage))continue;
   if(!sourceCurrent())throw new Error('本章或交接内容已经变化，请回到本章重新核对');
   const saved=chapter(c.id);
   const expected={revision_id:saved.revision_id,version:state.version};
   if(typeof state.state_hash==='string'&&/^[0-9a-f]{64}$/.test(state.state_hash))expected.state_hash=state.state_hash;
   else{
    // 旧服务没有投影摘要：只读刷新版本，并核对整本稿件未变化。
    const before=MoyuSync.copy(state);
    const latest=await readServerState(owner,branch,AbortSignal.timeout(30000));
    if(!sourceCurrent()||!sameBook()||activeChapter!==c.id||!backendOnline||mergePending||saveError||activeTextComposition()||
       isDirty()||!MoyuSync.sameDraft(before,state)||!Number.isSafeInteger(latest.version)||latest.version<before.version||
       !MoyuSync.sameDraft({...before,version:latest.version},latest))
     throw new Error('稿件或当前选择已变化，请刷新后重新核对本章。');
    expected.version=latest.version;
   }
   const payload={stage,expected_source:expected,idempotency_key:crypto.randomUUID()};
   if(stage==='precommit'&&saved.status!=='完成'){
    // 不提前写入完成状态。服务端核对本次保存的稿件，通过审查才保留变更。
    payload.complete_on_pass={...expected};
   }
   let result,replySeen=false,received='',confirmedReceipt=null;
   const revision=saved.revision_id;
   const matches=data=>typeof data?.id==='string'&&/^commit_[0-9a-f]{32}$/.test(data.id)&&!receipts.has(data.id)&&
    typeof revision==='string'&&!!revision&&data.chapter_id===c.id&&data.revision_id===revision&&data.stage===stage&&
    data.snapshot?.chapter_id===c.id&&data.snapshot.revision_id===revision&&['passed','overridden'].includes(data.status)&&
    (data.state_hash===undefined||typeof data.state_hash==='string'&&/^[0-9a-f]{64}$/.test(data.state_hash)&&
     Number.isSafeInteger(data.state_version)&&data.state_version>=0);
   try{
    result=await durableOperation(`/api/chapters/${encodeURIComponent(c.id)}/commit`,'POST',payload,sourceCurrent,data=>{
     // 写入回执先于全书读回。即使后者失败，仍可区分本次已确认的步骤。
     replySeen=true;
     if(!matches(data))throw new Error('归档回执不完整或与本次提交不符');
     received=data.id;confirmedReceipt=data;
    });
   }catch(error){
    if(received){
     finish.receipts[stage]={id:confirmedReceipt.id,revision_id:confirmedReceipt.revision_id,status:confirmedReceipt.status,
      state_hash:typeof confirmedReceipt.state_hash==='string'?confirmedReceipt.state_hash:'',
      state_version:Number.isSafeInteger(confirmedReceipt.state_version)?confirmedReceipt.state_version:null};
     finish.unknown=null;
     const done=stage==='postcommit'?'本章归档快照已保存':
      stage==='precommit'?'提交前审查已通过，本章已标完成，尚未提交归档快照':'写前检查已通过，尚未提交归档快照';
     notice=done+'。书库回读中断，后续操作已暂停。'+checkHistory;
    }else if(error.receiptUnknown||replySeen){
     finish.unknown={stage,revision,idempotency_key:payload.idempotency_key};delete finish.receipts[stage];
     const step=stage==='postcommit'?'归档快照':stage==='precommit'?'提交前审查':'写前检查';
     const marked=chapter(c.id)?.status==='完成'?'本章已标完成，':'';
     notice=marked+step+'的结果尚未确认。'+(stage==='postcommit'?'后续操作已暂停。':'尚未提交归档快照。')+checkHistory;
    }
    const block=error.chapterBlock;
    if(!block||block.chapter!==c.id||block.stage!==stage||!block.revision||!opts?.reviewOnBlock)throw error;
    finish.unknown=null;delete finish.receipts[stage];
    const current=()=>sourceCurrent()&&opts.reviewOnBlock()&&block.revision===chapter(c.id)?.revision_id;
    if(!current())throw error;
    await actions.reviewChapter({gate:{issues:block.issues,current}});
    return {ok:false,error:error.message};
   }
   if(!matches(result)||result.id!==received){
    if(result?.status!=='blocked'){finish.unknown={stage,revision,idempotency_key:payload.idempotency_key};notice='未收到完整的归档回执。'+checkHistory}
    throw new Error('本章归档检查未通过，请处理后重试');
   }
   finish.receipts[stage]={id:result.id,revision_id:result.revision_id,status:result.status,
    state_hash:typeof result.state_hash==='string'?result.state_hash:'',
    state_version:Number.isSafeInteger(result.state_version)?result.state_version:null};
   finish.unknown=null;
   receipts.add(received);
  }
  archived=true;
  if(!sourceCurrent())throw new Error('本章或交接内容已经变化，请回到本章重新核对');
  const submitFinishMemory=()=>{
   if(backendOnline&&!opts?.skipLedgerModal&&typeof authorAutoCommitChapterMemoryOnFinish==='function'){
    return authorAutoCommitChapterMemoryOnFinish({
     owner,branch,chapterId:c.id,chapterTitle:currentChapter.title||c.title,
     chapterBody:currentChapter.body,
     prefetched:autoDigestFetched?{digest:autoDigestData,ledger_updates:autoLedgerUpdates}:null
    });
   }
  };
  // 仅针对明确选择终稿检查的按钮。底栏与批量归档仍按原流程进入下一章。
  if(opts?.finalCheckAfterFinish){
   finish.done=true;
   render();
   if(typeof authorRefreshTopChainBadge==='function')void authorRefreshTopChainBadge();
   await submitFinishMemory();
   if(sameBook()&&activeChapter===c.id)await actions.finalCheck();
   return {ok:true};
  }
  let next=(finish.nextId&&chapter(finish.nextId))||authorNextUnfinishedChapter(c.id)||
   (alreadyComplete?state.chapters[state.chapters.findIndex(item=>item.id===c.id)+1]:null);
  let checkVolume=false;
  if(!next){
   const inheritVol=(authorBlueprint?.volumes||[]).find(v=>v.id===currentChapter.volume_id);
   // 大纲还未读回时保留明确的卷编号，不能仅按同名卷猜测归属。
   const inheritVolId=inheritVol?.id||(!authorBlueprint&&currentChapter.volume_id)||'';
   next={id:finish.nextId||crypto.randomUUID(),title:`第 ${state.chapters.length+1} 章`,body:'',status:'草稿',updated:Date.now(),
    volume_id:inheritVolId,volume_title:inheritVol?.title||(inheritVolId&&currentChapter.volume_title)||'',
    chapter_goal:'',next_brief:'',scene_plan:'',pov:chapter(c.id).pov||'',recap:'',hook:'',foreshadowing_op:''};
   finish.nextId=next.id;appendDraftChapter(next);
   if(!await syncBackend())throw new Error('下一章保存尚未确认，请恢复连接后核对目录和草稿，先不要重复归档');
   if(inheritVolId&&backendOnline){
    try{
     await durableOperation('/api/studio/chapters/assign-volume','POST',
      {chapter_ids:[next.id],volume_id:inheritVolId,expected_volume_ids:{[next.id]:''}},sourceCurrent);
     next=chapter(next.id)||next;
     checkVolume=next.volume_id!==inheritVolId;
    }catch{checkVolume=true}
   }
   finish.afterCreateHash=typeof state.state_hash==='string'?state.state_hash:'';
  }
  if(!sourceCurrent())throw new Error('本章或交接内容已经变化，请回到本章重新核对');
  finish.nextId=next.id;finish.done=true;
  authorClearVolumeSelection();
  selectWorkspaceChapter(next.id);
  if(!opts?.stayInView)setWorkspaceView('editor');
  render();
  if(typeof authorRefreshTopChainBadge==='function')void authorRefreshTopChainBadge();
  toast(checkVolume?'本章已归档，请核对下一章的所属分卷':
   opts?.stayInView?`本章已归档，已切换至《${next.title}》`:'本章已归档，已切到下一章');
  void submitFinishMemory();
  return {ok:true,nextChapter:next};
 }catch(error){
  if(stillHere()){
   const message=notice||(archived?'本章已归档，后续操作未完成。'+error.message:'归档未完成：'+error.message);
   toast(message,notice||archived?6500:1500);
  }
  return {ok:false,error:notice||error.message};
 }
 finally{authorFinishing=null;document.querySelector('[data-action="finishChapter"]')?.removeAttribute('disabled')}
});

registerWorkspaceAction("newChapter",()=>{void authorCreateChapterInVolume()});

// 只读本章的记录。相同正文稿次可以多次送审，旧快照不能证明本次操作成功。
function authorChapterCommitHistory(data,id,revision){
 if(data?.chapter_id!==id||!Array.isArray(data.commits)||!revision)throw new Error();
 const stages={prewrite:'写前检查',precommit:'提交前审查',postcommit:'归档快照'};
 const results={passed:'通过',overridden:'作者确认放行',blocked:'未通过'};
 if(data.commits.some(row=>!row||typeof row.revision_id!=='string'||!row.revision_id))throw new Error();
 const rows=data.commits.filter(row=>row.revision_id===revision);
 if(!rows.length)return '书库暂未返回此正文版本的提交记录。请核对章节和稿件版本。';
 const lines=rows.slice(0,6).map(row=>{
  if(typeof row.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.id)||
     typeof row.stage!=='string'||!Object.hasOwn(stages,row.stage)||
     typeof row.status!=='string'||!Object.hasOwn(results,row.status)||
     row.snapshot?.chapter_id!==id||row.snapshot.revision_id!==revision||
     typeof row.created_at!=='string'||!Number.isFinite(Date.parse(row.created_at)))throw new Error();
  return new Date(row.created_at).toLocaleString('zh-CN')+' · '+stages[row.stage]+' · '+results[row.status];
 });
 return '此正文版本的最近记录，最新在前。请按时间核对，旧快照不能证明本次归档成功。\n'+lines.join('\n');
}

registerWorkspaceAction("revisionHistory",async()=>{
 const c=chapter();if(!c)return;
 const current=currentNavigation(),scope=currentWorkspace();
 try{
  if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
  if(!current())return;
  const saved=chapter(c.id),revision=saved?.revision_id,status=saved?.status,source=authorFinishSource(saved);
  const same=()=>chapter(c.id)?.revision_id===revision&&chapter(c.id)?.status===status&&authorFinishSource(chapter(c.id))===source;
  const data=await authorJSON(`/api/chapters/${encodeURIComponent(c.id)}/revisions?include_body=1&diff=1`,{
   headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}
  });
  if(!current())return;
  if(!same())return toast('本章有新修改，请重新打开修改历史。');
  const wrap=document.createElement('div');wrap.className='modal-backdrop';
  wrap.innerHTML=`<div class="modal candidate-modal"><h3>《${esc(c.title)}》历史版本</h3>
  <button type="button" class="ghost-btn" data-check-commits>核对归档记录</button>
  <p class="modal-help" data-commit-result role="status" style="white-space:pre-wrap" hidden></p>
  <div class="revision-list">${(data.revisions||[]).map((revision,index)=>`<article class="analysis-item"><strong>版本 ${data.revisions.length-index} · ${esc(revision.created_at)}</strong>
  <small>${chapterNetCharacters(revision)} 字</small><details><summary>正文与差异</summary><pre class="prompt-preview">${esc(revision.body||'')}</pre>
  <pre class="prompt-preview">${esc(revision.diff||'')}</pre></details><button class="ghost-btn" data-author-restore="${safeId(revision.id)}">预览恢复</button></article>`).join('')}</div>
  <div class="modal-actions"><button class="ghost-btn" data-close>关闭</button></div></div>`;
  document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
  const check=wrap.querySelector('[data-check-commits]'),output=wrap.querySelector('[data-commit-result]');
  check.onclick=async()=>{
   if(check.disabled||!wrap.isConnected||!current())return;
   output.hidden=false;
   if(!same()){output.textContent='本章有新修改，请重新打开修改历史。';return}
   check.disabled=true;output.textContent='正在读取本章归档记录…';
   try{
    const history=await authorJSON(`/api/chapters/${encodeURIComponent(c.id)}/commits`,{
     headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}
    });
    if(!wrap.isConnected||!current())return;
    output.textContent=same()?authorChapterCommitHistory(history,c.id,revision):'本章有新修改，请重新打开修改历史。';
   }catch{
    if(wrap.isConnected&&current())output.textContent='未能核对归档记录。请恢复连接后重新读取，先不要重复提交。';
   }finally{check.disabled=false}
  };
  wrap.querySelectorAll('[data-author-restore]').forEach(button=>button.onclick=()=>{
   if(!current()||!wrap.isConnected){wrap.remove();return toast('已离开原章节，请重新查看修改历史')}
   const revision=data.revisions.find(row=>row.id===button.dataset.authorRestore);
   authorForm('恢复为新版本',`<p class="modal-help">原有版本继续保留。恢复后，旧审稿和依赖旧原句的资料需要复核。</p><pre class="prompt-preview">${esc(revision.body||'')}</pre>`,async form=>{
    const valid=()=>current()&&wrap.isConnected&&form.isConnected;
    await durableOperation(`/api/chapters/${encodeURIComponent(c.id)}/restore-revision`,'POST',{revision_id:revision.id},valid);
    wrap.remove();if(!current())return;
    render();toast('已经恢复为新版本');
   },'确认恢复为新版本');
  });
 }catch(error){if(current())toast(`历史读取失败：${error.message}`)}
});
