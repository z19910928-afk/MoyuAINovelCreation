'use strict';

// 审校结果与打回重写。

const authorAutoRevisedRunIds=new Set();
// 同一窗口中，未确认的返修按来源章节、版本和选区隔离，不缓存正文或批注。
const authorUnconfirmedRewrites=new Set();
const authorManualRewrites=new WeakSet();
function authorMarkRewritePending(key,pending){
 if(pending)authorUnconfirmedRewrites.add(key);
 else authorUnconfirmedRewrites.delete(key);
 // 刷新窗口时仍需提醒。禁用页面存储时至少保护当前页面。
 try{
  if(pending)sessionStorage.setItem(key,'1');
  else sessionStorage.removeItem(key);
 }catch{}
}

function authorCheckGenerationTasks(){
 setWorkspaceView('tasks');
 render();
}

let authorFeedProseSig='';
let authorEditorialRewriting=false;
let authorRewriteChoice=0;
let authorPendingRewrite=null;

function authorClearRewriteState(){authorFeedProseSig='';authorAutoRevisedRunIds.clear();authorEditorialRewriting=false}

function authorBindEditorialNewsroomBar(){
 authorEnsureWorkbenchTraceBound();
 const autoSel=document.querySelector('#studioAutoReviseSelect');
 if(autoSel){
  autoSel.value=String(Math.max(0,Math.min(2,Number(authorStudioRoleRouting?.auto_revise_rounds??1))));
  autoSel.onchange=async()=>{
   const rounds=Math.max(0,Math.min(2,Number(autoSel.value)||0));
   // 返修轮数按作品生效。切章后刷新新控件，但较新的选择优先。
   const choice=++authorRewriteChoice;
   if(!backendOnline){
    authorSetRewriteRounds(rounds);
    toast('离线时返修轮数仅在当前页面生效');
    return;
   }
   const workspace=currentWorkspace(),card=authorRoleRoutingSeq;
   const current=()=>choice===authorRewriteChoice&&card===authorRoleRoutingSeq&&isCurrentWorkspace(workspace);
   const headers={'X-Moyu-Project':workspace.owner,'X-Moyu-Branch':workspace.branch};
   const before=authorRoleRoutingLoadedFor===JSON.stringify([workspace.owner,workspace.branch])
    ?authorStudioRoleRouting?.auto_revise_rounds:1;
   const prior=authorPendingRewrite;
   const updateVisible=routing=>{
    if(routing)authorSetRoleRouting(routing);
    const visible=document.querySelector('#studioAutoReviseSelect');
    if(visible)visible.value=String(routing?.auto_revise_rounds??before??1);
   };
   const read=async()=>{
    const {role_routing:routing}=await authorJSON('/api/studio/role-routing',{headers});
    if(![0,1,2].includes(routing?.auto_revise_rounds))throw new Error('未读到返修轮数');
    return routing;
   };
   autoSel.disabled=true;
   try{
    // 旧服务不会比较原值。先检查书库，允许本窗口切章前刚提交、仍在等回执的那次修改。
    const latest=await read();
    if(!current())return;
    const expected=latest.auto_revise_rounds;
    const own=prior&&prior.card===card&&isCurrentWorkspace(prior.workspace)&&prior.rounds===expected;
    if(expected!==before&&expected!==rounds&&!own){
     updateVisible(latest);
     toast('返修轮数未能保存。其他窗口已修改，已显示书库最新轮数，请核对后重选。',4500);
     return;
    }
    authorPendingRewrite={workspace,card,rounds,choice};
    const saved=await authorJSON('/api/studio/role-routing',{
     method:'POST',headers,body:JSON.stringify({auto_revise_rounds:rounds,expected_values:{auto_revise_rounds:expected}})
    });
    if(!current())return;
    if(saved?.role_routing?.auto_revise_rounds!==rounds)throw new Error('书库未确认返修轮数');
    updateVisible(saved.role_routing);
    if(!autoSel.isConnected)return;
   }catch(error){
    if(!current())return;
    const latest=await read().catch(()=>null);
    if(!current())return;
    updateVisible(latest);
    if(!latest)toast('返修轮数未能保存或核实。暂时显示原值，请检查工作区连接后重试。',4500);
    else if(latest.auto_revise_rounds===rounds)toast('已重新读取，书库轮数与所选一致。');
    else toast('返修轮数未能保存。'+error.message+'。已显示书库最新轮数，请核对后重选。',4500);
    return;
   }finally{
    if(authorPendingRewrite?.choice===choice)authorPendingRewrite=null;
    autoSel.disabled=false;
   }
   toast(rounds===0?'已关闭自动返修，审稿后将由你手动决定是否打回':`已开启编辑部自动闭环：未过签发线将自动打回重修最多 ${rounds} 轮`);
  };
 }
 const candSecEl=document.querySelector('#workbenchCandidateSection');
 if(candSecEl&&candSecEl.dataset.auditClickBound!=='1'){
  candSecEl.dataset.auditClickBound='1';
  candSecEl.addEventListener('click',e=>{
   if(e.target.closest('[data-editorial-audit-current]'))void authorRunCurrentManuscriptEditorialAudit();
  });
 }
}

async function authorRunCurrentManuscriptEditorialAudit(){
 const stillHere=currentNavigation();
 const ch=chapter();
 if(!ch)return toast('请先选择一个章节');
 const bodyEl=document.querySelector('#chapterBody');
 if(bodyEl&&editorInputBindings.get(bodyEl)?.composing)return toast('请先完成当前输入，再审校正文');
 const originalBody=ch.body;
 const fullBody=String(bodyEl?bodyEl.value:(ch.body||''));
 const start=bodyEl?bodyEl.selectionStart:0,end=bodyEl?bodyEl.selectionEnd:0;
 if(Array.from(fullBody.replace(/\s/g,'')).length<20)return toast('当前章节正文不足 20 字，请先写一段或让 AI 作者执笔');
 if(backendOnline&&!await syncBackend())return toast('当前稿件尚未保存，请先处理保存提示');
 if(!stillHere()||!chapter()||chapter().body!==originalBody||bodyEl&&bodyEl.value!==fullBody)return;
 const fresh=chapter();
 const bodyText=String(fresh.body||'');
 if(bodyEl&&MoyuSync.editorText(bodyText)!==fullBody)return toast('当前稿件已变化，请重新选择审校范围');
 const rawStart=MoyuSync.sourceOffset(bodyText,start);
 const rawSel=bodyEl&&end>start?bodyText.slice(rawStart,MoyuSync.sourceOffset(bodyText,end)):'';
 const selChars=Array.from(rawSel.replace(/\s/g,'')).length;
 const useSel=selChars>=20;
 const rangeStart=useSel?MoyuSync.codepointOffset(bodyText,rawStart):0;
 const rangeEnd=useSel?rangeStart+Array.from(rawSel).length:Array.from(bodyText).length;
 const auditText=useSel?rawSel:bodyText;
 const source={
  project_id:requestedProject,branch_id:state.branch_id||'main',chapter_id:fresh.id,
  source_revision_id:fresh.revision_id,source_body_hash:await sha256(bodyText),
  range:{start:rangeStart,end:rangeEnd,quote:auditText},mode:'replace'
 };
 if(!stillHere()||chapter()?.body!==bodyText)return;
 const target={
  task:'polish',text:auditText,originalText:auditText,complete:true,decision:'pending',
  source,_selectionOrigin:useSel,_inspectionOnly:true,_editorialRound:1,
  _editorialSnapshotId:`inspect_${fresh.id}_${Date.now()}`,
  _sourceChars:Array.from(auditText.replace(/\s/g,'')).length,
  _pinnedOverRunId:aiDraft?.ai_run_id||'__none__',
  _pinnedChapterId:fresh.id
 };
 authorTargetManuscript(target);
 if(authorInExplicitResultsMode())authorRevealWorkbenchSection('workbenchCandidateSection');
 else globalThis.MoyuAgentChat?.ensureVisible?.({forceChat:true});
 const railHost=document.querySelector('#studioCandidateAuditHost');
 const theater=document.querySelector('#studioLiveTheater');
 const localAudit=MoyuStudioEditorialAudit.evaluateForCandidate(target);
 target._editorialAudit=localAudit;
 const ownsCard=()=>stillHere()&&authorManuscriptAuditTarget===target;
 const unchanged=MoyuStudioEditorialAudit.watchDraft(fresh.id);
 const current=()=>ownsCard()&&unchanged();
 const renderInspect=auditObj=>{
  if(!auditObj||!current())return;
  if(theater){
   theater.hidden=true;
   theater.innerHTML='';
  }
  if(typeof authorSyncRightPaneAuditBadge==='function')authorSyncRightPaneAuditBadge(auditObj);
  const auditingNow=MoyuStudioEditorialAudit.isServerAuditing(target);
  const html=MoyuStudioEditorialAudit.renderScorecardHTML(auditObj,{
   context:'editor',canAdopt:false,selectionOrigin:useSel,inspectionOnly:true,snapshotId:target._editorialSnapshotId,
   aiAuditing:auditingNow
  });
  const bindInspect=container=>{
   MoyuStudioEditorialAudit.bindScorecardEvents(container,auditObj,{
    context:'editor',
    canTransfer:()=>current()&&target._editorialAudit===auditObj&&
     (!bodyEl||bodyEl.value===fullBody&&!editorInputBindings.get(bodyEl)?.composing),
    onRewrite:payload=>current()?authorExecuteEditorialRewrite(target,payload):toast('原稿已变化，请重新审校'),
    onDeepLLM:async()=>{
     if(!current())return toast('原稿已变化，请重新审校');
     const srv=await MoyuStudioEditorialAudit.refreshFromServer(target,{chapter:fresh,forceAiAudit:true,selectionMode:useSel,sourceChars:target._sourceChars});
     if(srv)renderInspect(srv);
    }
   });
  };
  if(railHost){
   railHost.innerHTML=html;
   bindInspect(railHost);
   document.querySelector('#workbenchCandidateSection')?.classList.remove('is-empty-audit');
  }
  globalThis.MoyuAgentChat?.upsertActivity?.({
   id:'studio-editorial-audit',kind:'audit',status:auditingNow?'running':'done',attachFinishedTrace:!auditingNow,
   title:`🔍 本章审校 · ${fresh.title||'当前章节'}`,
   model:auditObj.executive_editor?.model_used||'',
   summary:auditingNow?'正在审校正文并生成总编评分…':`${auditObj.total_score} 分（${auditObj.executive_editor?.verdict_label||'已出分'}）`,
   html,
   onMount:cardEl=>{const body=cardEl.querySelector('.studio-feed-ai-body');if(body)bindInspect(body)}
  });
 };
 renderInspect(localAudit);
 if(backendOnline){
  try{
   const srv=await MoyuStudioEditorialAudit.refreshFromServer(target,{chapter:fresh,forceAiAudit:authorAIModelConfigured(),selectionMode:useSel,sourceChars:target._sourceChars});
   if(!current()){
    if(ownsCard())toast('审校依据已变化，请重新审校。');
    return;
   }
   if(!srv)return;
   renderInspect(srv);
   toast(`AI 编辑部现稿审校完成：${srv.total_score} 分（${srv.executive_editor?.verdict_label||'已出分'}）`);
  }catch(error){
   if(current())toast(`现稿审校已出本机评分（AI 会审提示：${error.message}）`);
   else if(ownsCard())toast('审校依据已变化，请重新审校。');
  }
 }
}

async function authorExecuteEditorialRewrite(candidate,{notes,authorNote='',audit,isAutoLoop=false,roundIndex=null}){
 if(!candidate||authorEditorialRewriting||(isAutoLoop&&authorManualRewrites.has(candidate)))return;
 const ch=chapter();
 const source=candidate.source;
 if(!ch||!candidateScopeCurrent(candidate)||source.chapter_id!==ch.id||
    candidate.restored_read_only||candidate.materials_read_only)return toast('返修来源已变化，请重新审校');
 const stillHere=currentNavigation();
 const initialBody=ch.body;
 const parentRun=aiDraft?.ai_run_id,parentText=aiDraft?.text;
 const initialText=candidate.text;
 const task=candidate.task;
 const key=KEY+':editorial-pending:'+JSON.stringify([source.project_id,source.branch_id,ch.id,source.source_revision_id,task,
  candidate.ai_run_id||'',source.range?.start,source.range?.end]);
 const pending=authorUnconfirmedRewrites.has(key)||readWindowValue(key)==='1';
 if(pending&&(isAutoLoop||
    !confirm('上次返修可能已经提交，请先核对「生成任务」与用量。再次提交可能重复计费，仍要提交吗？')))return;
 const curRound=Math.max(1,Number(candidate._editorialRound||audit?.rewrite_round||1));
 const nextRound=roundIndex||curRound+1;
 if(audit)MoyuStudioEditorialAudit.recordRound(ch?.id,task,candidate,audit);
 MoyuStudioEditorialAudit.rememberRewriteBaseline(ch?.id,task,audit,candidate.ai_run_id);

 if(backendOnline&&['continue','polish'].includes(task)){
  if(!isAutoLoop)authorManualRewrites.add(candidate);
  const opPid=requestedProject,opBid=state.branch_id||'main';
  const workspace=currentWorkspace();
  const sameScope=()=>isCurrentWorkspace(workspace);
  // 任务仍可归档在来源章节。只有发起返修的同一页、同一稿可以接收文字或错误提示。
  const stillOwnsPreview=()=>stillHere()&&chapter()?.body===initialBody&&candidate.text===initialText&&
   aiDraft?.ai_run_id===parentRun&&aiDraft?.text===parentText&&(!isAutoLoop||parentRun===candidate.ai_run_id)&&
   (!candidate._inspectionOnly||authorManuscriptAuditTarget===candidate)&&
   !['accepted','rejected'].includes(candidate.decision)&&!['accepted','rejected'].includes(aiDraft?.decision);
  const canSend=()=>stillOwnsPreview()&&chapter()?.revision_id===source.source_revision_id&&
   !candidate.restored_read_only&&!candidate.materials_read_only&&candidateScopeCurrent(candidate);
  const ctrl=new AbortController();
  authorTrackPrivateStream(ctrl);
  authorEditorialRewriting=ctrl;
  let activeRewriteJobId='',received=false;
  try{
   if(!await syncBackend())throw new Error('请先保存当前稿件');
   if(!stillOwnsPreview())return;
   const fresh=chapter(ch.id)||ch;
   const currentBodyHash=await sha256(fresh.body);
   if(!stillOwnsPreview())return;
   // 不在修改后的正文里另找第一次出现的同一句，也不把过期返修改成篇尾续写。
   if(!canSend()||(source.source_body_hash&&source.source_body_hash!==currentBodyHash)){
    return toast('原稿已变化，请重新审校后再决定是否返修');
   }
   const reqSource={...source,source_body_hash:currentBodyHash};
   const startPreview=()=>{
    authorMarkRewritePending(key,true);
    authorExpandTheater();
    if(!authorInExplicitResultsMode())globalThis.MoyuAgentChat?.ensureVisible?.();
    authorStartTheaterTimer();
    const loopPrefix=isAutoLoop?`🏛 总编自动退回返修（第 ${nextRound} 稿）`:`🏛 总编督办靶向返修（第 ${nextRound} 稿）`;
    authorRenderLiveTheaterStreaming({
     task,label:`${loopPrefix} · 上稿 ${audit?.total_score??0} 分`,model:candidate.model||aiStatus?.model,
     text:'',chars:0,progressText:'总编已下发《返修施工单》，AI 作者正在逐条动刀重写…',canCancel:false
    });
   };
   const resp=await durableOperation('/api/studio/editorial-rewrite','POST',{
    chapter_id:fresh.id,
    task,
    source:reqSource,
    parent_run_id:candidate.ai_run_id||'',
    rejected_text:String(candidate.text||''),
    notes:String((isAutoLoop&&audit?.executive_editor?.mandate_prompt)?audit.executive_editor.mandate_prompt:(notes||audit?.executive_editor?.mandate_prompt||audit?.compiled_rewrite_prompt||'')).slice(0,1950),
    author_note:String(authorNote||'').slice(0,500),
    keep_strengths:Array.isArray(audit?.executive_editor?.keep_strengths)?audit.executive_editor.keep_strengths:[],
    previous_score:typeof audit?.total_score==='number'?audit.total_score:null,
    round_index:nextRound,
    platform:authorProjectProfile(opPid).platform||'',
    preset_id:authorProjectProfile(opPid).preset_id||'',
    material_controls:materialControls(),
    retrieval_profile:retrievalProfile()
   },canSend,()=>{received=true},startPreview);
   if(!sameScope())return;
   const job=resp?.job;
   if(!job?.id||!job.ai_run_id)throw new Error('返修任务编号尚未确认');
   const runId=job.ai_run_id;
   authorRegisterLiveRun(runId);
   activeRewriteJobId=job.id;
   reservePrivateStream(activeRewriteJobId,ctrl);
   try{
    const respStream=await fetch(`/api/ai/runs/${encodeURIComponent(runId)}/stream`,{
     headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},signal:ctrl.signal
    });
    if(respStream.ok&&respStream.body){
     const reader=respStream.body.getReader();const dec=new TextDecoder();let streamText='',buf='',lastRwAt=0,dirtyRw=false;
     const flushRw=()=>{
      if(!dirtyRw||!stillOwnsPreview())return;
      dirtyRw=false;
      const liveChars=Array.from(streamText.replace(/\s/g,'')).length;
      authorUpdateLiveTheaterStream(streamText,{task,chars:liveChars,jobId:job.id,runId});
      const outEl=document.querySelector('#aiOutput');
      if(outEl&&outEl.value!==streamText)outEl.value=streamText;
     };
     let doneEv=false;
     try{
      while(sameScope()&&!doneEv){
       const {done,value}=await reader.read();
       if(done)break;
       if(!sameScope())break;
       buf+=dec.decode(value,{stream:true});
       const parts=buf.split(/\r?\n\r?\n/);buf=parts.pop()||'';
       for(const part of parts){
        const parsed=authorParsePrivateSSEBlock(part);
        if(parsed.done){doneEv=true;break}
        if(parsed.text){streamText+=parsed.text;dirtyRw=true}
       }
       if(dirtyRw&&sameScope()&&Date.now()-lastRwAt>=150){lastRwAt=Date.now();flushRw()}
      }
      if(!doneEv&&sameScope()){
       buf+=dec.decode();
       if(buf.trim()){
        for(const part of buf.split(/\r?\n\r?\n/)){
         const parsed=authorParsePrivateSSEBlock(part);
         if(parsed.done){doneEv=true;break}
         if(parsed.text){streamText+=parsed.text;dirtyRw=true}
        }
       }
      }
      if(sameScope())flushRw();
     }finally{
      reader.cancel().catch(()=>{});
     }
    }
   }catch{}
   if(!sameScope())return;
   let finishedJob=null;
   for(let i=0;i<240;i++){
    if(!sameScope()||ctrl.signal.aborted)return;
    const found=await authorJSON(`/api/ai/jobs/${encodeURIComponent(job.id)}`,{headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid}});
    if(!sameScope())return;
    if(found&&found.status==='success'){finishedJob=found;break}
    if(found&&['failed','canceled','unknown'].includes(found.status))throw new Error(found.error||`返修任务未完成（${found.status}）`);
    await new Promise(r=>{setTimeout(r,650)});
   }
   if(!sameScope())return;
   if(!finishedJob)throw new Error('返修等待超时，请到「任务进度」查看');
   rememberJobSource(finishedJob.id,reqSource);
   const draft=(typeof receiveCandidateJob==='function'?receiveCandidateJob(finishedJob):null)||{
    ...(finishedJob.result||{}),task,
    text:String(finishedJob.result?.structured?.content||finishedJob.result?.text||'').trim(),
    originalText:String(finishedJob.result?.structured?.content||finishedJob.result?.text||'').trim(),
    model:finishedJob.model||resp.model_used||aiStatus.model,
    ai_run_id:finishedJob.ai_run_id,job_id:finishedJob.id,
    source:finishedJob.source||reqSource,complete:true,decision:'pending',last_seq:1
   };
   draft._selectionOrigin=Boolean(candidate._selectionOrigin||reqSource?.mode==='replace');
   draft._editorialRound=nextRound;
   draft._editorialParentRunId=candidate.ai_run_id||'';
   storeWritingCandidate(draft);
   authorMarkRewritePending(key,false);
   if(!stillOwnsPreview())return;
   if(authorReadChapterNote()===authorNote)authorSaveChapterNote('');
   authorTargetManuscript(null);
   if(!setCurrentCandidate(draft))return;
   if(typeof rememberCandidateView==='function')rememberCandidateView(draft);
   displayCandidate(draft);
   toast(`第 ${nextRound} 稿靶向返修已交稿，AI 编辑部正在复审打分…`);
   return;
  }catch(error){
   // 返修服务会冻结审校意见与被退回的文字。普通生成会改读当前下拉框，不能替代原请求。
   const uncertain=received||error.receiptUnknown;
   if(!uncertain&&!pending)authorMarkRewritePending(key,false);
   if(stillOwnsPreview()&&!ctrl.signal.aborted){
    const message=uncertain?'返修可能已提交，请先核对「生成任务」与用量，避免重复计费。':`返修未完成：${error.message}`;
    const onClick=()=>{
     if(!canSend())return toast('作品、章节或稿件已变化，请重新审校');
     if(uncertain)return authorCheckGenerationTasks();
     // 启动时曾清空预览。只还原原候选，不触发新一轮模型审校。
     if(aiDraft===candidate&&candidate.complete){
      renderCandidateDetails(candidate);
      authorSyncCenterDraftStage({mode:'ready',candidate});
     }
     authorRevealWorkbenchSection('workbenchCandidateSection');
    };
    authorEndLiveTheaterStreamError(message,[{label:uncertain?'核对生成任务':'返回本章审校',primary:true,onClick}]);
    toast(message);
   }
  }finally{
   if(activeRewriteJobId)releasePrivateStream(activeRewriteJobId,ctrl);
   try{ctrl.abort()}catch{}
   authorReleasePrivateStream(ctrl);
   if(authorEditorialRewriting===ctrl)authorEditorialRewriting=false;
  }
  return;
 }
 toast(backendOnline?'请在正文候选或本章审校中发起返修':'请先恢复连接，再核对审校意见');
}

async function authorRunDeepLLMChiefReview(candidate){
 if(!candidate||!String(candidate.text||'').trim())return;
 if(!backendOnline||!authorAIModelConfigured())return toast('请先在「模型与风格」连接大模型，再召唤编辑+主编+总编 AI 会审');
 const ch=chapter(candidate.source?.chapter_id)||chapter();
 const stillHere=currentNavigation(),text=candidate.text;
 const current=()=>stillHere()&&aiDraft===candidate&&candidate.text===text;
 if(!current())return;
 try{
  const updated=await MoyuStudioEditorialAudit.refreshFromServer(candidate,{chapter:ch,forceAiAudit:true});
  if(!current()||!updated)return;
  authorSyncLiveTheaterAndAudit(candidate);
  if(updated.ai_powered){
   const models=[updated.junior_editor?.model_used,updated.chief_editor?.model_used,updated.executive_editor?.model_used].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' + ');
   toast(`AI 编辑部三级会审完成（${models||'已配置模型'}）：综合 ${updated.total_score} 分 · 总编${updated.executive_editor?.verdict_label||'已裁决'}！`);
  }else{
   toast(updated.ai_fallback_note?`已刷新评分（${updated.total_score} 分；模型会审提示：${updated.ai_fallback_note}）`:`已刷新 AI 编辑部评分：${updated.total_score} 分（${updated.grade}级）`);
  }
 }catch(error){
  if(!current())return;
  authorSyncLiveTheaterAndAudit(candidate);
  toast(`AI 编辑部会审失败：${error.message}`);
 }
}

function authorSyncLiveTheaterAndAudit(candidate){
 const theater=document.querySelector('#studioLiveTheater');
 const railHost=document.querySelector('#studioCandidateAuditHost');
 const candSec=document.querySelector('#workbenchCandidateSection');
 if(view!=='editor')return;
 if(!candidate||authorIsWizardInternalBrainstorm(candidate)){
  if(!authorTheaterManualStream?.active&&!authorEditorialRewriting){
   authorStopTheaterTimer();
   if(theater&&!authorManuscriptAuditTarget)theater.hidden=true;
   if(candSec){
    candSec.dataset.streaming='0';
    candSec.classList.remove('is-has-draft');
    if(!authorManuscriptAuditTarget){
     candSec.classList.add('is-empty-audit');
     const h3=candSec.querySelector('h3');
     if(h3)h3.textContent='本章审校';
    }
   }
   if(typeof authorSyncRightReopenStatus==='function'&&!authorManuscriptAuditTarget)authorSyncRightReopenStatus('idle');
   authorSyncCenterDraftStage({mode:'hidden'});
  }
  if(railHost&&!authorManuscriptAuditTarget){railHost.dataset.renderSig='';railHost.innerHTML=authorCandidateEmptyHtml()}
  return;
 }
 const incomplete=typeof terminalCandidateFailure==='function'&&terminalCandidateFailure(candidate);
 const decided=['accepted','rejected'].includes(candidate.decision);

 if(!candidate.complete&&!incomplete){
  if(candSec){candSec.classList.add('is-has-draft');candSec.classList.remove('is-empty-audit')}
  if(candidate.ai_run_id)authorRegisterLiveRun(candidate.ai_run_id);
  authorTargetManuscript(null);
  authorClearManualStream();
  if(!authorTheaterTimer)authorStartTheaterTimer();
  const txt=String(candidate.text||'');
  const chars=Array.from(txt.replace(/\s/g,'')).length;
  const prog=typeof continuationProgress==='function'?continuationProgress(candidate):'';
  authorRenderLiveTheaterStreaming({
   task:candidate.task,
   label:candidate._editorialRound>1?`AI 作者返修第 ${candidate._editorialRound} 稿 · ${AI_TASK_NAMES[candidate.task]||'正文'}`:(candidate.candidate_revision?`重修中 · ${AI_TASK_NAMES[candidate.task]||'正文'}`:(AI_TASK_NAMES[candidate.task]||'正文生成')),
   model:candidate.model||aiStatus?.model,
   text:txt,chars,
   progressText:prog||(candidate.job_status==='queued'?'排队等待模型响应，马上开始流式落笔…':`AI 作者流式落笔中 · 已收到 ${chars.toLocaleString()} 字`),
   canCancel:true
  });
  if(railHost)railHost.innerHTML='';
  return;
 }

 authorStopTheaterTimer();
 authorClearManualStream();
 if(candSec)candSec.dataset.streaming='0';
 if(typeof authorSyncRightReopenStatus==='function')authorSyncRightReopenStatus('idle');

 if(incomplete){
  if(railHost){railHost.dataset.renderSig='';railHost.innerHTML=authorCandidateEmptyHtml()}
  const failKey=String(candidate.ai_run_id||candidate.job_id||'incomplete');
  const hasPartial=Boolean(String(candidate.text||'').trim());
  if(candSec){
   candSec.classList.toggle('is-has-draft',hasPartial);
   candSec.classList.add('is-empty-audit');
  }
  if(hasPartial&&!authorDismissedFailedRuns.has(failKey)){
   authorSyncCenterDraftStage({mode:'partial',candidate,label:AI_TASK_NAMES[candidate.task]||'正文'});
  }else{
   authorSyncCenterDraftStage({mode:'hidden'});
  }
  if(authorDismissedFailedRuns.has(failKey)){
   if(theater)theater.hidden=true;
   return;
  }
  const rawReason=String(candidate.error||candidate.failure_reason||candidate.stop_reason||'').trim();
  const reasonText=rawReason||'模型回复超过长度上限或连接中断';
  // 旧任务可能是返修、整理或未知计费状态。只有任务页可以按原编号判断是否允许重试。
  const stillHere=currentNavigation();
  const checkTask=()=>{
   if(stillHere()&&candidateScopeCurrent(candidate)&&aiDraft===candidate)authorCheckGenerationTasks();
  };
  globalThis.MoyuAgentChat?.upsertActivity?.({
   id:'studio-prose-live',kind:'prose',status:'error',
   title:hasPartial?'⚠️ 生成未完整结束（已保留片段）':'⚠️ 上次生成未完成',
   summary:reasonText,html:'',onMount:null,
   actions:[
    ...(hasPartial?[{label:'↙ 查看保留片段',onClick:()=>authorScrollToCenterDraft()}]:[]),
    {label:'核对生成任务',primary:true,onClick:checkTask}
   ]
  });
  if(theater){
   theater.hidden=false;
   theater.dataset.theaterMode='failed';
   theater.dataset.theaterState='severe';
   theater.innerHTML=`<div class="studio-theater-head">
    <div class="studio-theater-title"><span class="studio-theater-live-dot"></span><strong>⚠️ ${hasPartial?'本次生成未完整结束（已保留部分片段）':'上次生成未完成'}：${esc(reasonText)}</strong></div>
    <div class="studio-theater-head-actions">
     ${hasPartial?'<button type="button" class="ghost-btn" data-theater-view-partial>↙ 查看中间保留片段</button>':''}
     <button type="button" class="ghost-btn" data-theater-tasks>核对生成任务</button>
     <button type="button" class="ghost-btn" data-theater-hide>× 关闭提示</button>
    </div>
   </div>`;
   theater.querySelector('[data-theater-view-partial]')?.addEventListener('click',()=>authorScrollToCenterDraft());
   theater.querySelector('[data-theater-tasks]')?.addEventListener('click',checkTask);
   theater.querySelector('[data-theater-hide]')?.addEventListener('click',()=>{
    authorDismissFailedRun(failKey);
    theater.hidden=true;
    authorSyncCenterDraftStage({mode:'hidden'});
    if(!hasPartial&&aiDraft===candidate){setCurrentCandidate(null)}
   });
  }
  return;
 }

 if(authorManuscriptAuditTarget&&candidate.complete){
  const curCid=chapter()?.id||'';
  if(authorManuscriptAuditTarget._pinnedChapterId===curCid&&(candidate.ai_run_id||'__none__')===authorManuscriptAuditTarget._pinnedOverRunId){
   return;
  }
  authorTargetManuscript(null);
 }

 const text=String(candidate.text||'').trim();
 const isAnalysis=typeof isAnalysisCandidate==='function'&&isAnalysisCandidate(candidate);
 const outFocused=document.activeElement===document.querySelector('#aiOutput');
 if((!text&&!outFocused)||decided){
  if(theater)theater.hidden=true;
  if(candSec){
   candSec.classList.toggle('is-has-draft',Boolean((text&&!decided)||candidate.candidate_revision?.parent_run_id));
   if(!decided){
    candSec.classList.add('is-empty-audit');
    const h3=candSec.querySelector('h3');
    if(h3&&!text)h3.textContent='本章审校';
   }
  }
  if(railHost&&!decided){railHost.dataset.renderSig='';railHost.innerHTML=authorCandidateEmptyHtml()}
  if(decided&&text&&authorIsTaskRecord(candidate)){
   if(railHost&&!railHost.querySelector('[data-history-note]')){
    railHost.dataset.renderSig='';
    railHost.innerHTML='<div class="studio-ed-empty-card" data-history-note><p class="studio-ed-empty-title">历史记录</p><p>这条任务已经处理。回看或复制不会修改当前正文。</p></div>';
   }
   authorSyncCenterDraftStage({mode:'record',candidate});
  }else authorSyncCenterDraftStage({mode:'hidden'});
  return;
 }
 if(candSec)candSec.classList.toggle('is-has-draft',Boolean(text));
 if(!text&&outFocused){
  authorSyncCenterDraftStage({mode:'ready',candidate,chars:0});
  return;
 }
 if(isAnalysis){
  if(theater)theater.hidden=true;
  if(candSec)candSec.classList.add('is-has-draft');
  if(railHost){railHost.dataset.renderSig='';railHost.innerHTML=authorCandidateEmptyHtml()}
  authorSyncCenterDraftStage({mode:'analysis',candidate});
  return;
 }

 const audit=MoyuStudioEditorialAudit.evaluateForCandidate(candidate);
 if(!audit)return;
 candidate._editorialAudit=audit;
 const ch=chapter(candidate.source?.chapter_id)||chapter();
 const rounds=MoyuStudioEditorialAudit.recordRound(ch?.id,candidate.task||'continue',candidate,audit);
 MoyuStudioEditorialAudit.enrichFromServer(candidate,{},()=>{
  if(aiDraft&&aiDraft.ai_run_id===candidate.ai_run_id&&view==='editor'){
   authorSyncLiveTheaterAndAudit(candidate);
  }
 });
 const aiAuditingNow=MoyuStudioEditorialAudit.isServerAuditing(candidate);
 if(typeof authorSyncRightPaneAuditBadge==='function')authorSyncRightPaneAuditBadge(audit);

 const canAdoptNow=Boolean(candidate.complete&&!decided&&!candidate.truncated&&!candidate.restored_read_only&&!candidate.materials_read_only);
 const cardHtml=MoyuStudioEditorialAudit.renderScorecardHTML(audit,{
  context:'editor',
  canAdopt:canAdoptNow,
  selectionOrigin:Boolean(candidate._selectionOrigin),
  aiAuditing:aiAuditingNow,
  rounds,
  activeRunId:candidate.ai_run_id||''
 });

 // 同一总分、同样数量的意见，也可能引用完全不同的段落。页面只保留编号，不复制正文。
 const renderSig=JSON.stringify([candidate.ai_run_id||'',MoyuStudioEditorialAudit.displayVersion(audit),aiAuditingNow,canAdoptNow,rounds.length]);
 const reviewedText=candidate.text;
 const wireCard=container=>{
  MoyuStudioEditorialAudit.bindScorecardEvents(container,audit,{
   context:'editor',
   canTransfer:()=>aiDraft===candidate&&candidate._editorialAudit===audit&&candidate.text===reviewedText&&
    candidateScopeCurrent(candidate)&&candidate.source.chapter_id===activeChapter&&
    !['accepted','rejected'].includes(candidate.decision),
   onRewrite:payload=>aiDraft===candidate&&candidate._editorialAudit===audit?
    authorExecuteEditorialRewrite(candidate,payload):toast('候选或审校意见已变化，请核对当前稿件'),
   onDeepLLM:()=>authorRunDeepLLMChiefReview(candidate),
   onAdopt:()=>{
    if(candidate._selectionOrigin&&typeof showCandidateDifference==='function'){
     showCandidateDifference(candidate,{onApplied:()=>toast('精修稿已精准替换原文')});
     return;
    }
    if(typeof adoptAI==='function'){adoptAI();return}
    document.querySelector('#aiAdopt')?.click();
   },
   onSwitchRound:targetRunId=>{
    const picked=rounds.find(r=>r.runId===targetRunId)?.candidate||candidateStore.get(targetRunId);
    if(picked){
     if(!setCurrentCandidate(picked))return;
     if(typeof rememberCandidateView==='function')rememberCandidateView(picked);
     displayCandidate(picked);
     toast(`已切换到第 ${picked._editorialRound||1} 稿（${picked._editorialAudit?.total_score??''} 分）`);
    }
   }
  });
 };

 if(railHost){
  const renderScorecard=()=>{
   if(railHost.contains(document.activeElement))return;
   if(railHost.dataset.renderSig===renderSig&&railHost.querySelector('[data-editorial-scorecard]'))return;
   railHost.dataset.renderSig=renderSig;
   railHost.innerHTML=cardHtml;
   wireCard(railHost);
   candSec?.classList.remove('is-empty-audit');
  };
  // 服务器评分比本地预评多几行时，不能把“比较并采纳”推到鼠标下方。
  // 只推迟评分卡的绘制。采纳状态、稿件版本和可用性仍按最新数据判断。
  const refresh=()=>{
   if(view==='editor'&&railHost.isConnected&&aiDraft===candidate&&candidate._editorialAudit===audit&&
      candidateScopeCurrent(candidate)&&candidate.source?.chapter_id===activeChapter&&
      !['accepted','rejected'].includes(candidate.decision))renderScorecard();
  };
  if(!candSec||!authorDeferControlRefresh(candSec,refresh,()=>true))renderScorecard();
 }
 if(globalThis.MoyuAgentChat?.upsertActivity){
  const netChars=Array.from(text.replace(/\s/g,'')).length;
  if(authorFeedProseSig!==renderSig){
   authorFeedProseSig=renderSig;
   globalThis.MoyuAgentChat.upsertActivity({
    id:'studio-prose-live',kind:'prose',status:aiAuditingNow?'running':'done',attachFinishedTrace:!aiAuditingNow,
    title:`✦ AI 执笔与审校 · ${AI_TASK_NAMES[candidate.task]||'正文'}`,
    model:candidate.model||audit.executive_editor?.model_used||aiStatus?.model||'',
    summary:aiAuditingNow
     ?`已生成 ${netChars.toLocaleString()} 字（已衔接在中间正文下方），正在审校打分…`
     :`已生成 ${netChars.toLocaleString()} 字（已衔接在中间正文下方），综合 ${audit.total_score} 分 · ${audit.executive_editor?.verdict_label||'已出分'}`,
    html:cardHtml,
    actions:[
     {label:'↙ 定位正文',onClick:()=>authorScrollToCenterDraft()},
     ...(canAdoptNow?[{label:'✓ 比较并采纳',primary:true,onClick:()=>{if(typeof adoptAI==='function')adoptAI();else document.querySelector('#aiAdopt')?.click()}}]:[])
    ],
    onMount:cardEl=>{const body=cardEl.querySelector('.studio-feed-ai-body');if(body)wireCard(body)}
   });
  }
 }
 const outBox=document.querySelector('#aiOutput');
 if(outBox)outBox.classList.toggle('is-empty',!text);
 authorSyncCenterDraftStage({mode:'ready',candidate});
 if(typeof authorSyncRightReopenStatus==='function')authorSyncRightReopenStatus(decided?'idle':'audited',audit.total_score);
 if(theater){
  theater.hidden=true;
 }

 // 自动闭环运转：未过总编签发线时，由编辑部内部自动退回 AI 作者靶向重修（严格按 ai_run_id 去重防死循环）
 const maxAutoRounds=Math.max(0,Math.min(2,Number(authorStudioRoleRouting?.auto_revise_rounds??1)));
 const curRound=Math.max(1,Number(candidate._editorialRound||1));
 const waitServer=backendOnline&&(authorStudioRoleRouting?.ai_audit_enabled!==false)&&audit.source!=='server';
 const hasOutputIssues=typeof candidateOutputIssues==='function'&&candidateOutputIssues(candidate).length>0;
 const sourceStillCurrent=!candidate.source||chapter(candidate.source.chapter_id)?.revision_id===candidate.source.source_revision_id;
 const unedited=()=>!candidate.author_edited&&(!candidate.originalText||candidate.text===candidate.originalText);
 const shouldAutoLoop=Boolean(
  unedited()&&backendOnline&&authorAIModelConfigured()&&!decided&&!candidate._inspectionOnly&&!authorEditorialRewriting
  &&['continue','polish'].includes(candidate.task)
  &&!hasOutputIssues&&sourceStillCurrent&&!candidate.candidate_revision&&!authorManualRewrites.has(candidate)
  &&!waitServer&&!aiAuditingNow
  &&Boolean(audit.ai_powered)
  &&maxAutoRounds>0&&curRound<=maxAutoRounds
  &&audit.recommend_rewrite
  &&candidate.ai_run_id&&authorLiveSessionRunIds.has(candidate.ai_run_id)&&!authorAutoRevisedRunIds.has(candidate.ai_run_id)
  &&!candidate.restored_read_only&&!candidate.materials_read_only
 );
 if(shouldAutoLoop){
  const stillHere=currentNavigation();
  authorAutoRevisedRunIds.add(candidate.ai_run_id);
  const passLine=audit.pass_line||80;
  toast(`🏛 总编拦截第 ${curRound} 稿（${audit.total_score} 分未过 ${passLine} 分签发线）→ 自动打回 AI 作者重写第 ${curRound+1} 稿！`);
  setTimeout(()=>{
   const stillPending=!['accepted','rejected'].includes(candidate.decision)&&!['accepted','rejected'].includes(aiDraft?.decision);
   const stillClean=!(typeof candidateOutputIssues==='function'&&candidateOutputIssues(candidate).length>0);
   const stillCurrent=!candidate.source||chapter(candidate.source.chapter_id)?.revision_id===candidate.source.source_revision_id;
   if(stillHere()&&aiDraft===candidate&&unedited()&&candidate._editorialAudit===audit&&stillPending&&stillClean&&stillCurrent&&!authorEditorialRewriting){
    void authorExecuteEditorialRewrite(candidate,{
     notes:audit.executive_editor?.mandate_prompt||audit.compiled_rewrite_prompt,
     audit,isAutoLoop:true,roundIndex:curRound+1
    });
   }
  },450);
 }
}
