'use strict';

// 候选与生成控制。

registerWorkspaceView("tasks",()=>`${authorPageHead('生成任务','<button class="ghost-btn" data-action="refreshTasks">↻</button>')}
 <div id="studioTasksQuotaHost"></div>
 <div id="taskList" class="task-list"><div class="empty">正在读取任务…</div></div>`);

registerWorkspaceAction("refreshTasks",()=>scheduleQueue(0));

function authorPruneWizardBrainstormCandidates(){
 if(typeof candidateStore==='undefined'||!(candidateStore instanceof Map))return;
 let changed=false;
 for(const [key,item] of [...candidateStore.entries()]){
  if(authorIsWizardInternalBrainstorm(item)&&forgetWritingCandidate(key,item))changed=true;
 }
 if(typeof aiDraft!=='undefined'&&aiDraft&&authorIsWizardInternalBrainstorm(aiDraft)){
  setCurrentCandidate(null);changed=true;
  if(typeof rememberCandidateView==='function')rememberCandidateView(null);
  if(typeof displayCandidate==='function'&&typeof activeCandidate==='function')displayCandidate(activeCandidate());
 }
 if(changed&&typeof persistCandidates==='function')persistCandidates();
}

let authorAutopilotLongChapter=true;

function authorRefreshAutopilotBar(){
 const host=document.querySelector('#studioAutopilotBar');
 if(!host||view!=='editor')return;
 const c=chapter();
 const pendingMemoryCount=c?state.memory.filter(m=>m.source_chapter_id===c.id&&!['accepted','已确认','rejected','已拒绝','retracted','已撤回'].includes(m.status)).length:0;
 const matchedJob=aiDraft?.job_id?(Array.isArray(queueJobs)?queueJobs.find(j=>j.id===aiDraft.job_id):null):null;
 const activeProseDraft=aiDraft&&['continue','polish'].includes(aiDraft.task)&&aiDraft.source?.chapter_id===c?.id&&!aiDraft.failed&&!['failed','canceled','unknown'].includes(matchedJob?.status)?aiDraft:null;
 const hasActiveProseJob=Boolean(c&&Array.isArray(queueJobs)&&queueJobs.some(j=>j.chapter_id===c.id&&['continue','polish'].includes(j.task)&&['queued','running'].includes(j.status)));
 const configured=authorAIModelConfigured();
 const step=MoyuStudioBookWizard.computeChapterStep({
  configured,
  backendOnline:Boolean(backendOnline),
  busy:Boolean(aiBusy||hasActiveProseJob),
  draft:activeProseDraft,
  chapter:c,
  chapters:state.chapters,
  pendingMemoryCount,
  bookStatus:state.project?.book_status||'writing'
 });
 const showBudgetToggle=step.key==='write_chapter'&&configured;
 const bookTargetWords=Math.max(1500,Math.min(10000,Number(authorProjectProfile(state.project?.id)?.words_per_chapter||3000)||3000));
 const longChapterLabel=bookTargetWords%1000===0?`${bookTargetWords/1000}千字`:`${(bookTargetWords/1000).toFixed(1)}千字`;
 const nextSig=JSON.stringify([step.key,step.badge,step.progressText,step.primaryLabel,step.primaryDisabled,step.secondaryLabel,showBudgetToggle,authorAutopilotLongChapter,longChapterLabel]);
 if(host.dataset.autopilotSig===nextSig&&host.firstElementChild)return;
 host.dataset.autopilotSig=nextSig;
 host.dataset.autopilotStep=step.key;
 host.innerHTML=`<div class="studio-autopilot-row">
  <div class="studio-autopilot-main">
   <span class="studio-autopilot-badge">${esc(step.badge)}</span>
   <span class="studio-autopilot-progress" title="${esc(step.progressText)}">${esc(step.progressText)}</span>
   ${showBudgetToggle?`<label class="studio-autopilot-toggle" title="开启后自动分多轮续写，目标约 ${bookTargetWords.toLocaleString()} 字（随本书立项单章目标自动适配）"><input type="checkbox" id="studioAutopilotBudget" ${authorAutopilotLongChapter?'checked':''}><span>${esc(longChapterLabel)}</span></label>`:''}
  </div>
  <div class="studio-autopilot-actions">
   <button type="button" class="primary-btn studio-autopilot-pri" data-autopilot-primary="${esc(step.primaryAction)}" ${step.primaryDisabled?'disabled':''}>${esc(step.primaryLabel)}</button>
   ${step.secondaryLabel?`<button type="button" class="ghost-btn studio-autopilot-sec" data-autopilot-action="${esc(step.secondaryAction)}">${esc(step.secondaryLabel)}</button>`:''}
  </div>
 </div>`;
 const budgetBox=host.querySelector('#studioAutopilotBudget');
 if(budgetBox)budgetBox.onchange=()=>{authorAutopilotLongChapter=budgetBox.checked};
 host.querySelectorAll('[data-action]').forEach(btn=>btn.onclick=()=>actions[btn.dataset.action]?.(btn));
 const runAction=async actionName=>{
  if(actionName==='openWizard')return actions.openWizard({mode:'new'});
  if(actionName==='extendPlan')return actions.openWizard({mode:'extend'});
  if(actionName==='openMultiAgent')return actions.openMultiAgent();
  if(actionName==='openSettings'){authorOpenWorkspaceSettings();return}
  if(actionName==='finalCheck')return actions.finalCheck();
  if(actionName==='openMemory'||actionName==='chapterAnalysis')return actions.chapterAnalysis();
  if(actionName==='showCandidate'){authorRevealWorkbenchSection('workbenchCandidateSection');return}
  if(actionName==='adopt'){
   authorRevealWorkbenchSection('workbenchCandidateSection');
   document.querySelector('#aiAdopt')?.click();
   return;
  }
  if(actionName==='jumpNextUnfinished'){
   const next=state.chapters.find(item=>item&&item.status!=='完成');
   if(next){openWorkspaceChapter(next.id);render()}
   return;
  }
  if(actionName==='generateChapter'){
   const current=chapter();if(!current)return;
   if(!authorInExplicitResultsMode())globalThis.MoyuAgentChat?.ensureVisible?.();
   const taskSel=document.querySelector('#aiTask');
   if(taskSel){taskSel.value='continue';taskSel.dispatchEvent(new Event('change',{bubbles:true}))}
   const budgetEl=document.querySelector('#aiBudgetContinuation');
   if(budgetEl)budgetEl.checked=Boolean(authorAutopilotLongChapter&&aiStatus?.configured);
   const instrEl=document.querySelector('#aiInstruction');
   if(instrEl&&!instrEl.value.trim()){
    const goalPart=current.chapter_goal?`本章目标：${current.chapter_goal.slice(0,200)}。`:'';
    const scenePart=current.scene_plan?`请按场景计划自然展开并留出章尾悬念。`:'请承接前文并推动核心冲突，章尾留下悬念。';
    const voicePart=(!backendOnline&&typeof MoyuStudioVoiceProfile!=='undefined')?MoyuStudioVoiceProfile.buildStyleDirective(undefined,{task:'continue'}):'';
    instrEl.value=`请严格结合已确认的人物设定与前文事实写出本章完整正文。${goalPart}${scenePart}${voicePart?'\n'+voicePart:''}`.slice(0,1950);
    instrEl.dispatchEvent(new Event('input',{bubbles:true}));
   }
   generateAI();
   setTimeout(authorRefreshAutopilotBar,60);
   return;
  }
  if(actionName==='finishChapter'){
   const current=chapter();if(!current)return;
   const idx=state.chapters.findIndex(item=>item.id===current.id);
   const prev=idx>0?state.chapters[idx-1]:null;
   let patched=false;
   if(!String(current.chapter_goal||'').trim()){current.chapter_goal=`完成《${current.title||'本章'}》核心剧情推进`;patched=true}
   if(!String(current.scene_plan||'').trim()){current.scene_plan=current.chapter_goal;patched=true}
   if(!String(current.pov||'').trim()){current.pov=prev?.pov||state.records.find(r=>r.type==='人物')?.name||'主角';patched=true}
   const stillHere=currentNavigation();
   if(patched){save();if(backendOnline&&!await syncBackend())return}
   if(!stillHere())return;
   await actions.finishChapter({finalCheckAfterFinish:step.finalCheckAfterFinish===true});
  }
 };
 host.querySelector('[data-autopilot-primary]')?.addEventListener('click',e=>runAction(e.currentTarget.dataset.autopilotPrimary));
 host.querySelector('[data-autopilot-action]')?.addEventListener('click',e=>runAction(e.currentTarget.dataset.autopilotAction));
}

async function generateAI(...args){
  const prevDraft=aiDraft;
  const startedInEditor=view==='editor'&&!aiBusy&&backendOnline;
  if(startedInEditor){
   authorExpandTheater();
   if(!authorInExplicitResultsMode())globalThis.MoyuAgentChat?.ensureVisible?.();
   const taskVal=document.querySelector('#aiTask')?.value||'continue';
   authorStartTheaterTimer();
   authorRenderLiveTheaterStreaming({
    task:taskVal,label:AI_TASK_NAMES[taskVal]||'正文生成',model:aiStatus?.model||'创作助手',
    text:'',chars:0,progressText:'已下达写作指令，主笔正在构思并准备实时吐字…',canCancel:true
   });
  }
  const res=await submitWritingJob.apply(this,args);
  if(startedInEditor&&aiDraft===prevDraft&&!aiBusy){
   authorStopTheaterTimer();
   editorSurface.reviewCandidate(aiDraft);
  }
  return res;
}

function displayCandidate(candidate){
  if(candidate&&authorIsWizardInternalBrainstorm(candidate)){
   authorPruneWizardBrainstormCandidates();
   const cleanNext=typeof activeCandidate==='function'?activeCandidate():null;
   const res=renderCandidateDetails(cleanNext&&!authorIsWizardInternalBrainstorm(cleanNext)?cleanNext:null);
   authorRefreshAutopilotBar();
   return res;
  }
  const result=renderCandidateDetails(candidate);
  authorRefreshAutopilotBar();
  editorSurface.reviewCandidate(candidate);
  return result;
}
