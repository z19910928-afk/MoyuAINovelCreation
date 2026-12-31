'use strict';

// 侧栏上下文的有效期与占位内容。

let authorWorkbenchContextSequence=0;

function authorNextContextRequest(){return ++authorWorkbenchContextSequence}

function authorCandidateEmptyHtml(){
 return `<div class="studio-ed-empty-card"><p class="studio-ed-empty-title">当前章节尚无审校报告</p><p class="studio-ed-empty-desc">点击下方按钮可由总编为本章正文打分并给出修改建议；每次 AI 执笔完稿后也会自动留存在这里。</p><button type="button" class="primary-btn studio-ed-empty-btn" data-editorial-audit-current>🔍 审校当前章</button></div>`;
}

function authorWorkbenchContextStale(){
 const host=document.querySelector('#workbenchContext');if(!host)return;
 ++authorWorkbenchContextSequence;
 let note=host.querySelector('[data-context-state]');
 if(!note){note=document.createElement('p');note.dataset.contextState='';host.prepend(note)}
 note.className='workbench-context-state context-stale';note.textContent='稿件或要求已变化，请保存并刷新依据';
}

function authorRefreshWorkbenchKnowledge(){
 const ok=authorRefreshWorkbenchLibrary({keepScroll:true});
 if(ok)authorWorkbenchContextStale();
 return ok;
}

async function authorLoadWorkbenchContext(saveFirst=false){
 if(!authorBackgroundReadsAllowed())return;
 const host=document.querySelector('#workbenchContext'),c=chapter();if(!host||!c||!backendOnline||state.project?.id!==requestedProject)return;
 const scope={...authorAgentScope(),chapter:c.id},sequence=authorNextContextRequest();
 const stillCurrent=authorReadStillCurrent();
 const current=()=>stillCurrent()&&sequence===authorWorkbenchContextSequence&&scope.owner===requestedProject&&
  scope.branch===(state.branch_id||'main')&&scope.chapter===activeChapter&&view==='editor'&&document.querySelector('#workbenchContext')===host;
 try{
  // 新章可能仍在等待定时保存。书库确认前没有该章，提前查询会显示错误或空的章纲。
  const recorded=()=>confirmedState?.project?.id===scope.owner&&
   (confirmedState.branch_id||'main')===scope.branch&&confirmedState.chapters.some(row=>row.id===scope.chapter);
  if(saveFirst||!recorded()){
   const saved=await syncBackend();
   if(!current())return;
   if(!saved||!recorded())throw new Error('请先保存或合并当前稿件，再刷新本章依据');
  }
  if(!current())return;
  if(typeof MoyuStudioModelCapabilities?.activeCapabilities==='function'&&!MoyuStudioModelCapabilities.activeCapabilities().known&&typeof authorAutoSyncModelCapabilities==='function'){
   await authorAutoSyncModelCapabilities().catch(()=>{});
   if(!current())return;
  }
  const task=document.querySelector('#aiTask')?.value||'continue',instruction=document.querySelector('#aiInstruction')?.value||'';
  const query=new URLSearchParams({chapter_id:c.id,task,instruction,materials:JSON.stringify(materialControls()),retrieval_profile:JSON.stringify(retrievalProfile())});
  const [pack,qvRes]=await Promise.all([
   authorJSON('/api/context?'+query,{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}}),
   authorJSON('/api/studio/outline/chapter-quickview?chapter_id='+encodeURIComponent(c.id),{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}}).catch(()=>null)
  ]);
  if(!current())return;
  const budget=pack.budget||{},knowledge=budget.knowledge_scope||{},structure=pack.story_structure||{},conflicts=structure.conflicts||[];
  const sources=[...(pack.previous_chapters||[]).map(item=>({...item,label:'近章'})),...(pack.retrieved_chapters||[]).map(item=>({...item,label:'召回'}))];
  const stale=isDirty();
  const qv=qvRes?.quickview||{},qvCh=qvRes?.chapter||{};
  const qvStage=qv.current_stage_guidance||null,qvNext=qv.next_chapter_boundary||null,qvVol=qv.volume_target_anchor||null;
  const qvGoalTrim=String(qvCh.goal||'').trim();
  const chGoalTrim=String(c.chapter_goal||'').trim();
  const sameGoalShown=Boolean(qvGoalTrim&&chGoalTrim&&qvGoalTrim===chGoalTrim);
  const quickviewHtml=(qvCh.goal||qvStage||qvNext||qvVol||qv.volume_writing_guide)?`<section class="studio-context-quickview" aria-label="大纲与防剧透速查">
   <div class="studio-context-qv-head"><strong>${authorTreeSvgIcon('outline')} 大纲与防剧透速查</strong>${qvCh.plan_id&&qvCh.volume_id?`<button type="button" class="studio-qv-jump" data-qv-open-plan="${esc(qvCh.plan_id)}" data-qv-vol="${esc(qvCh.volume_id)}">改章纲</button>`:''}</div>
   ${qvCh.goal?`<div class="studio-qv-row"><span>本章章纲</span><p>${esc(String(qvCh.goal).slice(0,180))}</p></div>`:''}
   ${qvStage?`<div class="studio-qv-row"><span>当前阶段（第${qvStage.stage_index}/${qvStage.total_stages}段 · 第${qvStage.chapter_range?.[0]}–${qvStage.chapter_range?.[1]}章）</span><p><strong>${esc(qvStage.stage_name)}</strong>：${esc(String(qvStage.overview||'').slice(0,150))}</p></div>`:''}
   ${qvVol?.main_target?`<div class="studio-qv-row"><span>本卷主线</span><p>${esc(String(qvVol.main_target).slice(0,140))}</p></div>`:''}
   ${qvNext?`<div class="studio-qv-row is-guard"><span>下章防剧透红线（禁提前写穿）</span><p class="studio-qv-next-line"><strong class="studio-qv-next-title">${esc(qvNext.title||'下一章')}</strong>${qvNext.goal?`：${esc(String(qvNext.goal).slice(0,140))}`:''}</p></div>`:''}
   ${qv.volume_writing_guide?`<details class="studio-qv-guide"><summary>本卷写作指南生效中（${qv.volume_writing_guide.length} 字）</summary><pre>${esc(qv.volume_writing_guide)}</pre></details>`:''}
  </section>`:'';
  host.innerHTML=`${quickviewHtml}<p class="workbench-context-state ${stale?'context-stale':''}" data-context-state>${stale?'当前有未保存改动 · 以下为已保存稿件资料':'已保存稿件资料 · '+esc(AI_TASK_NAMES[task]||task)}</p>
   <div class="workbench-context-counts"><span><strong>${(pack.records||[]).length}</strong>设定</span><span><strong>${(pack.memory||[]).length}</strong>确认记忆</span><span><strong>${sources.length}</strong>来源章节</span></div>
   <dl class="workbench-goals">${sameGoalShown?'':`<div><dt>本章目标</dt><dd>${esc(c.chapter_goal||'尚未填写')}</dd></div>`}<div><dt>当前视角</dt><dd>${esc(c.pov||'尚未指定')}</dd></div></dl>
   ${sources.map(item=>`<details class="workbench-evidence"><summary>${esc(item.label)} · ${esc(item.title)}</summary><blockquote>${esc(item.evidence?.source_quote||'此来源没有可展示的摘录，请查看完整上下文。')}</blockquote><small>来源版本 ${esc(item.evidence?.source_revision_id||'未提供')} · ${item.source_range?.start??'?'}–${item.source_range?.end??'?'}</small></details>`).join('')}
   ${(pack.records||[]).map(item=>`<button type="button" class="workbench-source-link" data-workbench-record="${safeId(item.id)}">${esc(item.type||'设定')} · ${esc(item.name)}</button>`).join('')}
   ${(pack.memory||[]).map(item=>`<button type="button" class="workbench-source-link" data-workbench-memory="${safeId(item.id)}">已确认 · ${esc(item.name)}</button>`).join('')}
   <div class="workbench-context-check"><strong>范围与冲突</strong><p>${Number(knowledge.filtered_count||0)} 条超出本章范围的资料已过滤 · ${conflicts.length} 条记忆冲突</p>
   ${(knowledge.warnings||[]).slice(0,4).map(item=>`<p class="check-bad">${esc(typeof item==='string'?item:item.message||item.reason||'资料范围需要核对')}</p>`).join('')}
   ${conflicts.slice(0,4).map(item=>`<p class="check-bad">${esc(item.message||item.description||item.entity_id||'记忆之间存在冲突，请核对原句')}</p>`).join('')}</div>`;
  host.querySelector('[data-qv-open-plan]')?.addEventListener('click',e=>void authorOpenCenterTarget({kind:'chapter_plan',volumeId:e.currentTarget.dataset.qvVol,planId:e.currentTarget.dataset.qvOpenPlan}));
  host.querySelectorAll('[data-workbench-record]').forEach(button=>button.onclick=()=>authorOpenCenterTarget({kind:'record',recordId:button.dataset.workbenchRecord},{ensureOutline:false}));
  host.querySelectorAll('[data-workbench-memory]').forEach(button=>button.onclick=()=>showMemoryEvidence(button.dataset.workbenchMemory));
 }catch(error){if(current())host.innerHTML=`<p class="form-error" role="alert">${esc(error.message)}</p><p class="workbench-empty">依据未读取，不能据此判断没有冲突。</p>`}
}
