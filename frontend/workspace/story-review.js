'use strict';

// 章节分析与一致性复核。

function authorChapterReportScope(chapterId=activeChapter){
 const stillHere=currentNavigation();
 const {owner,branch}=currentWorkspace(),editor=document.querySelector('#chapterBody');
 return {owner,branch,chapterId,headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch},
  current:()=>stillHere()&&chapterId===activeChapter&&
   document.querySelector('#chapterBody')===editor};
}

async function authorQueueTask(task,scope=authorChapterReportScope()){
 let c=chapter(scope.chapterId);if(!c||!scope.current())throw new Error('请先选择章节');const id=c.id;
 if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
 c=chapter(id);if(!c||!scope.current())throw new Error('作品或章节已切换，请重新发起任务');
 const source=candidateSource(task,c);source.source_revision_id=c.revision_id;source.source_body_hash=await sha256(c.body);
 if(!scope.current())throw new Error('作品或章节已切换，请重新发起任务');
 const data=await durableOperation('/api/ai/queue','POST',{task,chapter_id:c.id,source,response_format:'json',stream:true,material_controls:materialControls(),retrieval_profile:retrievalProfile()},scope.current);
 const job=data.job||data;
 if(scope.current()){rememberJobSource(job.id,source);scheduleQueue(0);toast('任务已保存，可以继续写作')}
 return job;
}

// 历史任务按报告编号查找。重复运行可能共用同一份报告，不能只比运行号。
// 早期结果没有报告编号时，必须能唯一对应本次运行，不能借用本章的首条报告。
function authorTaskReport(rows,task,draft,scope){
 const analysis=task==='chapter_analysis';
 const saved=analysis?draft.analysis:draft.story_review;
 const alias=analysis?'analysis_id':'review_id';
 const id=saved?.id||saved?.[alias];
 const source=draft.source;
 if(draft.task!==task||!source||source.project_id!==scope.owner||source.branch_id!==scope.branch||source.chapter_id!==scope.chapterId){
  throw new Error('任务来源已改变，请回到对应作品、分支和章节查看');
 }
 const matches=rows.filter(item=>id?(item.id||item[alias])===id:draft.ai_run_id&&item.run_id===draft.ai_run_id);
 const match=matches.length===1?matches[0]:null;
 if(!draft.restored_read_only&&match&&(match.id||match[alias])&&match.chapter_id===scope.chapterId&&
    (!match.project_id||match.project_id===scope.owner)&&(!match.branch_id||match.branch_id===scope.branch)&&
    (!source.source_revision_id||match.source_revision_id===source.source_revision_id)&&
    (!source.source_body_hash||match.chapter_hash===source.source_body_hash))return match;
 const wrap=document.createElement('div');
 wrap.className='modal-backdrop';wrap.dataset.authorChapterReport='snapshot';
 const text=draft.text||JSON.stringify(draft.structured||saved||null,null,2);
 wrap.innerHTML=`<div class="modal analysis-modal"><h3>${analysis?'章后记忆':'故事审稿'} · 原任务记录</h3>
  <p class="modal-help">${esc(chapter(scope.chapterId)?.title||'')} · 无法核对这份报告。以下仅供阅读，不能保存决定或生成修订。</p>
  <label>当时的结果<textarea readonly>${escTextarea(text&&text!=='null'?text:'这条任务未保存结果文字。')}</textarea></label>
  <div class="modal-actions"><button class="ghost-btn" data-close>关闭</button></div></div>`;
 wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 document.body.append(wrap);
 return null;
}

async function authorOpenChapterAnalysis(chapterId=activeChapter,analysisId='',draft=null){
 const c=chapter(chapterId);if(!c)return;const scope=authorChapterReportScope(c.id);
 try{
  if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
  if(!scope.current())return;
  const data=await authorJSON(`/api/chapter-analysis?chapter_id=${encodeURIComponent(c.id)}`,{headers:scope.headers});
  if(!scope.current())return;
  const analyses=data.analyses||data.analysis?[...(data.analyses||[]),...(data.analysis?[data.analysis]:[])]:Array.isArray(data)?data:[];
  const analysis=draft?authorTaskReport(analyses,'chapter_analysis',draft,scope):
   analysisId?analyses.find(item=>(item.id||item.analysis_id)===analysisId):analyses[0];
  if(draft&&!analysis)return;
  if(analysisId&&!analysis)throw new Error('本次章后资料已不存在，请刷新任务后重试');
  authorShowAnalysis(analysis,c.id,scope);
 }catch(error){if(scope.current())toast(`章后记忆读取失败：${error.message}`)}
}

registerWorkspaceAction("chapterAnalysis",options=>authorOpenChapterAnalysis(activeChapter,'',options?.taskResult));

function authorShowAnalysis(analysis,chapterId,scope=authorChapterReportScope(chapterId)){
 if(!scope.current())return;
 const payload=analysis?.structured||analysis?.payload||analysis||{};
 const candidates=analysis?.candidates||payload.candidates||payload.items||[];
 const summarySection=analysis?.summary||payload.summary||'';const handoffSection=analysis?.handoff||payload.handoff||payload.next_brief||'';
 const summary=typeof summarySection==='string'?summarySection:summarySection.text||'';
 const handoff=typeof handoffSection==='string'?handoffSection:handoffSection.text||'';
 const sectionDecided=section=>['accepted','rejected'].includes(section?.status);
 const decisionOptions=section=>`<option value="">待决定</option><option value="accepted" ${section.status==='accepted'?'selected':''}>采用</option><option value="rejected" ${section.status==='rejected'?'selected':''}>不采用</option>`;
 const stale=analysis?.stale||analysis?.status==='stale';
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.authorChapterReport='analysis';wrap.dataset.analysisId=analysis?.id||analysis?.analysis_id||'';
 const current=()=>scope.current()&&wrap.isConnected;
 wrap.innerHTML=`<div class="modal analysis-modal"><h3>章后记忆确认</h3><p class="modal-help">${esc(chapter(chapterId)?.title||'')}
 ${stale?' · 原稿或资料需要重新核对，此批候选仅供阅读':''}</p>
 ${analysis?`<label>章节回顾<textarea id="analysisSummary" ${sectionDecided(summarySection)?'readonly':''}>${escTextarea(summary)}</textarea></label>
 <label>回顾决定<select id="analysisSummaryDecision" ${sectionDecided(summarySection)?'disabled':''}>${decisionOptions(summarySection)}</select></label>
 <label>下一章任务<textarea id="analysisHandoff" ${sectionDecided(handoffSection)?'readonly':''}>${escTextarea(handoff)}</textarea></label>
 <label>下一章任务决定<select id="analysisHandoffDecision" ${sectionDecided(handoffSection)?'disabled':''}>${decisionOptions(handoffSection)}</select></label>`:
 '<p class="modal-help">还没有本章的待确认事实。</p>'}
 <div>${candidates.map((item,index)=>`<section class="analysis-item" data-analysis-index="${index}">
 <strong>${esc(({fact:'事实',event:'事件',character_state:'人物状态',relationship:'人物关系',foreshadowing:'伏笔'})[item.type||item.kind]||item.type||item.kind||'事实')} · ${esc(item.name||item.title||item.attribute||'')}</strong>
 <label>名称<input data-analysis-name value="${esc(item.name||'')}" maxlength="500" ${sectionDecided(item)?'readonly':''}></label>
 <label>内容<textarea data-analysis-edit ${sectionDecided(item)?'readonly':''}>${escTextarea(item.note||item.description||item.summary||item.value||'')}</textarea></label>
 <div class="plan-grid"><label>资料性质<select data-analysis-mode ${sectionDecided(item)?'disabled':''}>${[['world_truth','已发生事实'],['character_belief','人物认知'],['narrator','叙述者已知'],['inference','推测'],['author_plan','作者计划']].map(([value,label])=>`<option value="${value}" ${item.epistemic_mode===value?'selected':''}>${label}</option>`).join('')}</select></label>
 <label>哪些人物知道<select data-analysis-known multiple size="3" ${sectionDecided(item)?'disabled':''}>${storyEntityMultiOptions(item.known_by||[])}</select></label></div>
 <blockquote>${esc(item.source_quote||item.quote||item.source?.quote||'无原句证据')}</blockquote>
 <div class="analysis-actions"><button class="ghost-btn" data-analysis-source="${index}">定位原句</button>
 <select data-analysis-decision aria-label="记忆决定" ${sectionDecided(item)?'disabled':''}><option value="">待决定</option><option value="accepted" ${item.status==='accepted'?'selected':''}>采用</option><option value="rejected" ${item.status==='rejected'?'selected':''}>不采用</option></select>
 <span>${esc(({candidate:'待决定',accepted:'已采用',rejected:'未采用'})[item.status]||item.status||'待决定')}</span></div></section>`).join('')||''}</div>
 <p class="form-error" role="alert"></p><div class="modal-actions"><button class="ghost-btn" data-close>关闭</button><button class="ghost-btn" data-extract>重新提取</button>
 ${analysis?`<button class="primary-btn" data-confirm-analysis ${stale?'disabled':''}>保存所选决定与回顾</button>`:''}</div></div>`;
 document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 wrap.querySelector('[data-extract]').onclick=async()=>{
  try{if(!current())return;await authorQueueTask('chapter_analysis',scope);if(!current())return;wrap.remove();setWorkspaceView('tasks');render()}
  catch(error){if(current())wrap.querySelector('.form-error').textContent=error.message}
 };
 wrap.querySelectorAll('[data-analysis-source]').forEach(button=>button.onclick=()=>{if(current())authorJumpToEvidence({source_chapter_id:chapterId,...candidates[Number(button.dataset.analysisSource)]},wrap)});
 wrap.querySelector('[data-confirm-analysis]')?.addEventListener('click',async()=>{
  if(!current())return;
  const button=wrap.querySelector('[data-confirm-analysis]');button.disabled=true;
  try{
   const decisions=[];
   for(const row of wrap.querySelectorAll('[data-analysis-index]')){
    const item=candidates[Number(row.dataset.analysisIndex)];const decision=row.querySelector('[data-analysis-decision]').value;
    if(decision&&!['accepted','rejected'].includes(item.status))decisions.push({candidate_id:item.id||item.candidate_id,decision,
     edited:{name:row.querySelector('[data-analysis-name]').value,note:row.querySelector('[data-analysis-edit]').value,
      epistemic_mode:row.querySelector('[data-analysis-mode]').value,known_by:[...row.querySelector('[data-analysis-known]').selectedOptions].map(option=>option.value)}});
   }
   const summaryDecision=wrap.querySelector('#analysisSummaryDecision')?.value||'';
   const handoffDecision=wrap.querySelector('#analysisHandoffDecision')?.value||'';
   const result=await durableOperation(`/api/chapter-analysis/${encodeURIComponent(analysis.id||analysis.analysis_id)}/confirm`,'POST',{
    source_revision_id:analysis.source_revision_id,chapter_hash:analysis.chapter_hash,decisions,
    ...(!sectionDecided(summarySection)&&summaryDecision?{summary_decision:summaryDecision,summary_text:wrap.querySelector('#analysisSummary')?.value||''}:{}),
    ...(!sectionDecided(handoffSection)&&handoffDecision?{handoff_decision:handoffDecision,handoff_text:wrap.querySelector('#analysisHandoff')?.value||''}:{})},current);
   if(!current())return;
   const saved=result.analysis||{},remaining=(saved.candidates||[]).filter(item=>!['accepted','rejected'].includes(item.status)).length+
    ['summary','handoff'].filter(name=>saved[name]?.text?.trim()&&!sectionDecided(saved[name])).length;
   wrap.remove();render();toast(remaining?`决定已保存，还有 ${remaining} 项待决定`:'章后资料已处理');
  }catch(error){if(current()){wrap.querySelector('.form-error').textContent=error.message;button.disabled=false}}
 });
}

// 归档按这次回执中的报告处理。多份时让作者选择，不能猜测列表第一份就是拦截原因。
function authorShowBlockingReviews(rows,issues,scope){
 const pending=new Map();
 for(const issue of issues){
  const id=issue?.review_id;
  const matches=rows.filter(row=>(row.id||row.review_id)===id);
  const row=matches.length===1?matches[0]:null;
  if(typeof id!=='string'||!id.trim()||issue.chapter_id!==scope.chapterId||!row||
     row.project_id!==scope.owner||row.branch_id!==scope.branch||row.chapter_id!==scope.chapterId||
     (!row.stale&&row.status!=='stale'&&row.source_revision_id!==chapter(scope.chapterId)?.revision_id))
   throw new Error('无法核对阻止归档的报告，请回到本章重新检查');
  const finding=row.findings?.find(item=>issue.issue_ids?.includes(item.id));
  pending.set(id,{row,label:finding?.message||finding?.title||issue.message||'本章审稿'});
 }
 const entries=[...pending.values()];
 if(entries.length===1)return authorShowStoryReview(entries[0].row,scope.chapterId,scope);
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal analysis-modal"><h3>归档前有多份审稿待处理</h3>
  <p class="modal-help">请选择要查看的报告。逐份处理后，再次归档本章。</p>
  ${entries.map(({row,label},index)=>`<p><button class="ghost-btn" data-blocked-review="${index}">第 ${index+1} 份 · ${esc(row.created_at||'')} ${esc(String(label).slice(0,70))}</button></p>`).join('')}
  <div class="modal-actions"><button class="ghost-btn" data-close>关闭</button></div></div>`;
 document.body.append(wrap);
 wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 wrap.querySelectorAll('[data-blocked-review]').forEach((button,i)=>button.onclick=()=>{
  if(!wrap.isConnected)return;
  wrap.remove();
  if(!scope.current())return toast('章节或原稿已变化，请重新归档核对');
  authorShowStoryReview(entries[i].row,scope.chapterId,scope);
 });
}

registerWorkspaceAction("reviewChapter",async options=>{
 const c=chapter();if(!c)return;const scope=authorChapterReportScope(c.id);
 if(options?.gate){
  const current=scope.current;
  scope.current=()=>current()&&options.gate.current();
  if(!scope.current())return;
 }
 try{
  if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
  if(!scope.current())return;
  const data=await authorJSON(`/api/story-reviews?chapter_id=${encodeURIComponent(c.id)}`,{headers:scope.headers});
  if(!scope.current())return;
  const reviews=authorReviewRows(data),draft=options?.taskResult;
  if(options?.gate)return authorShowBlockingReviews(reviews,options.gate.issues,scope);
  const review=draft?authorTaskReport(reviews,'semantic_review',draft,scope):
   options?.reviewId?reviews.find(row=>(row.id||row.review_id)===options.reviewId):reviews[0];
  if(draft&&!review)return;
  if(options?.reviewId&&!review)throw new Error('本次故事审稿已不存在，请刷新任务后重试');
  authorShowStoryReview(review,c.id,scope);
 }catch(error){if(scope.current())toast(`审稿读取失败：${error.message}`)}
});

function authorReviewRows(data){
 return Array.isArray(data)?data:[...(data.reviews||data.story_reviews||[]),...(data.story_review?[data.story_review]:[])];
}

async function authorReviewSourceCurrent(source,owner,branch){
 if(owner!==requestedProject||branch!==(state.branch_id||state.project?.branch_id||'main'))throw new Error('作品已经切换，请重新打开本章审稿');
 const c=chapter(source?.chapter_id);const range=source?.range;const body=c?.body;
 if(!c||source.project_id!==owner||source.branch_id!==branch||source.mode!=='replace'||
  !source.source_revision_id||source.source_revision_id!==c.revision_id||typeof source.source_body_hash!=='string'||
  !range||!Number.isInteger(range.start)||!Number.isInteger(range.end)||range.start<0||range.start>=range.end||
  range.end>Array.from(body).length||typeof range.quote!=='string'||Array.from(body).slice(range.start,range.end).join('')!==range.quote){
  throw new Error('原句范围或稿件版本已经变化，请重新审稿');
 }
 if(await sha256(body)!==source.source_body_hash||chapter(c.id)?.body!==body||chapter(c.id)?.revision_id!==source.source_revision_id||
  owner!==requestedProject||branch!==(state.branch_id||state.project?.branch_id||'main')){
  throw new Error('原句依据已经变化，请重新审稿');
 }
 return source;
}

async function authorReviewCurrent(review,chapterId,owner,branch){
 if(!review||review.stale||review.status==='stale')throw new Error('这份审稿已过期，请先重新故事审稿');
 if(owner!==requestedProject||branch!==(state.branch_id||state.project?.branch_id||'main'))throw new Error('作品已经切换，请重新打开本章审稿');
 if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
 if(owner!==requestedProject||branch!==(state.branch_id||state.project?.branch_id||'main'))throw new Error('作品已经切换，请重新打开本章审稿');
 const data=await authorJSON(`/api/story-reviews?chapter_id=${encodeURIComponent(chapterId)}`,
  {headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch}});
 const current=authorReviewRows(data).find(row=>(row.id||row.review_id)===(review.id||review.review_id));
 const c=chapter(chapterId);
 if(!current||current.stale||current.status==='stale'||current.project_id!==owner||current.branch_id!==branch||
  current.chapter_id!==chapterId||!c||current.source_revision_id!==c.revision_id){
  throw new Error('审稿依据已经变化，请重新故事审稿');
 }
 const body=c.body;
 if(await sha256(body)!==current.chapter_hash||chapter(chapterId)?.body!==body||
  owner!==requestedProject||branch!==(state.branch_id||state.project?.branch_id||'main')){
  throw new Error('审稿依据已经变化，请重新故事审稿');
 }
 return current;
}

async function authorReviewDecisionCurrent(review,chapterId,owner,branch){
 const sameBook=()=>owner===requestedProject&&branch===(state.branch_id||state.project?.branch_id||'main');
 if(!sameBook())throw new Error('作品已经切换，请重新打开本章审稿');
 if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
 if(!sameBook())throw new Error('作品已经切换，请重新打开本章审稿');
 const data=await authorJSON(`/api/story-reviews?chapter_id=${encodeURIComponent(chapterId)}`,
  {headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch}});
 const current=authorReviewRows(data).find(row=>(row.id||row.review_id)===(review.id||review.review_id));
 const c=chapter(chapterId),body=c?.body;
 if(!current||current.project_id!==owner||current.branch_id!==branch||current.chapter_id!==chapterId||!c){
  throw new Error('审稿问题已变化，请重新打开本章审稿');
 }
 const source=current.author_resolution_source;
 if(current.stale||current.status==='stale'){
  if(!source||source.project_id!==owner||source.branch_id!==branch||source.chapter_id!==chapterId||
   source.source_revision_id!==c.revision_id||await sha256(body)!==source.chapter_hash){
   throw new Error('当前稿件依据已经变化，请重新打开本章审稿');
  }
 }else if(current.source_revision_id!==c.revision_id||await sha256(body)!==current.chapter_hash){
  throw new Error('审稿依据已经变化，请重新打开本章审稿');
 }
 if(!sameBook()||chapter(chapterId)?.body!==body||chapter(chapterId)?.revision_id!==c.revision_id){
  throw new Error('当前稿件依据已经变化，请重新打开本章审稿');
 }
 return {review:current,guard:()=>sameBook()&&chapter(chapterId)?.body===body&&chapter(chapterId)?.revision_id===c.revision_id};
}

function authorReviewSelectSource(source,wrap){
 const c=chapter(source.chapter_id);wrap?.remove();openWorkspaceChapter(c.id);render();
 const input=document.querySelector('#chapterBody');input.focus();
 input.setSelectionRange(MoyuSync.editorOffset(c.body,source.range.start),MoyuSync.editorOffset(c.body,source.range.end));
 input.scrollTop=Math.max(0,Math.floor(source.range.start/40)*26-100);captureSelection();input.scrollIntoView({block:'center'});authorRememberEditorPosition(input);
}

function authorReviewRepairInstruction(item){
 const excerpt=(value,limit)=>{const chars=Array.from(String(value||''));return chars.length>limit?chars.slice(0,limit).join('')+'（节选）':chars.join('')};
 return ['仅修订选中的原句，保持范围外的事件、人物动机、事实和视角。只返回可以替换该原句的候选正文。',
  '审稿问题：'+excerpt(item.description||item.message||'',750),
  item.suggestion?'修订建议：'+excerpt(item.suggestion,1000):'请针对这个问题给出克制、具体的局部修订，不添加无依据的新事实。'].join('\n');
}

function authorShowStoryReview(review,chapterId,scope=authorChapterReportScope(chapterId)){
 if(!scope.current())return;
 const payload=review?.structured||review?.payload||review||{};const issues=review?.findings||review?.issues||payload.findings||payload.issues||[];
 const owner=scope.owner,branch=scope.branch;
 const stale=!!(review?.stale||review?.status==='stale');let preparing=false;
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.authorChapterReport='review';wrap.dataset.reviewId=review?.id||review?.review_id||'';
 const current=()=>scope.current()&&wrap.isConnected;
 wrap.innerHTML=`<div class="modal analysis-modal"><h3>本章审稿</h3><p class="modal-help">${esc(chapter(chapterId)?.title||'')} ·
 ${stale?'审稿依据需要重新核对，可结合当前稿逐项说明忽略或解释理由，也可重新审稿':review?'已生成故事审稿报告':'尚未完成故事审稿'}</p>
 ${issues.map((item,index)=>{
  const evidence=item.evidence||[];const targets=item.repair_targets||[];const disabled=stale||item.stale||!targets.length;
  const resolution=stale&&item.author_resolution_current?item.stale_resolution:null;
  const decision=stale?resolution?.decision||'':item.decision||'';
  const reason=stale?resolution?.reason||'':item.reason||'';
  const decided=stale?!!resolution:!!decision&&decision!=='accepted';
  return `<section class="analysis-item" data-review-issue="${index}"><strong>${esc(item.category||item.kind||'审稿项')} · ${esc(item.title||item.message||'')}</strong>
 <p class="modal-help">${esc(item.description||item.message||'')}</p>${item.suggestion?`<p class="modal-help">修订建议：${esc(item.suggestion)}</p>`:''}
 ${evidence.map((source,evidenceIndex)=>`<div data-review-evidence="${evidenceIndex}"><small>${esc(chapter(source.source_chapter_id)?.title||'来源章节')} · 原句 ${evidenceIndex+1}</small>
 <blockquote>${esc(source.source_quote||source.quote||'')}</blockquote><button class="ghost-btn" data-review-source="${index}" data-review-evidence-index="${evidenceIndex}" ${disabled?'disabled':''}>定位原句 ${evidenceIndex+1}</button></div>`).join('')||'<p class="modal-help">缺少可定位原句，请重新故事审稿。</p>'}
 <div class="analysis-actions">${evidence.length>1?`<label>修订位置<select data-review-target="${index}" aria-label="修订位置" ${disabled?'disabled':''}>
 <option value="">选择要修订的原句</option>${targets.map(target=>`<option value="${target.evidence_index}">原句 ${target.evidence_index+1} · ${esc(target.chapter_title||'来源章节')}</option>`).join('')}</select></label>`:
 `<input type="hidden" data-review-target="${index}" value="${targets[0]?.evidence_index??''}">`}
 <button class="primary-btn" data-review-repair="${index}" ${disabled?'disabled':''}>生成局部修订候选</button></div>
 <div class="analysis-actions"><select data-review-choice="${index}" ${decided?'disabled':''}><option value="">待处理</option><option value="accepted" ${decision==='accepted'?'selected':''} ${stale?'disabled':''}>需要修订</option>
 <option value="ignored" ${decision==='ignored'?'selected':''}>忽略建议</option><option value="explained" ${decision==='explained'?'selected':''}>补充解释</option></select>
 <input data-review-reason="${index}" placeholder="处理理由" value="${esc(reason)}" maxlength="2000" ${decided?'readonly':''}></div>
 <p class="modal-help" data-review-decision-note="${index}" ${decision==='accepted'?'':'hidden'}>已记为需要修订，正文尚未因此修改；可说明解释或忽略理由，改稿后也可重新审稿。</p>
 ${resolution?'<p class="modal-help">已结合当前稿保存作者处理理由。</p>':''}</section>`;
 }).join('')||'<p class="modal-help">尚无可处理的故事问题。</p>'}
 ${(review?.uncertainties||payload.uncertainties||[]).map(text=>`<p class="modal-help">${esc(text)}</p>`).join('')}
 <p class="form-error" role="alert"></p><div class="modal-actions"><button class="ghost-btn" data-close>关闭</button><button class="ghost-btn" data-base-review>基础归档检查</button>
 <button class="primary-btn" data-semantic-review>${review?'重新故事审稿':'生成故事审稿'}</button></div></div>`;
 document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 wrap.querySelector('[data-semantic-review]').onclick=async()=>{
  try{
   if(!current())return;
   await authorQueueTask('semantic_review',scope);if(!current())return;wrap.remove();setWorkspaceView('tasks');render();
  }
  catch(error){if(current())wrap.querySelector('.form-error').textContent=error.message}
 };
 wrap.querySelector('[data-base-review]').onclick=async()=>{
  try{
   if(!current())return;
   const result=await durableOperation('/api/review','POST',{chapter_id:chapterId},current);
   if(!current())return;wrap.remove();render();showReviewReport(result.report||result);
  }
  catch(error){if(current())wrap.querySelector('.form-error').textContent=error.message}
 };
 const prepare=async(index,evidenceIndex)=>{
  if(!current())throw new Error('作品或章节已切换，请重新打开本章审稿');
  const latest=await authorReviewCurrent(review,chapterId,owner,branch);
  if(!scope.current()||!wrap.isConnected)throw new Error('作品或章节已切换，请重新打开本章审稿');
  const item=latest.findings?.find(row=>row.id===(issues[index].id||issues[index].issue_id));
  const target=item?.repair_targets?.find(row=>row.evidence_index===evidenceIndex);
  if(!item||item.stale||!target)throw new Error('请明确选择这条问题中要修订的原句，无法确定时请重新审稿');
  const source=await authorReviewSourceCurrent(target.source,owner,branch);
  if(!scope.current()||!wrap.isConnected)throw new Error('作品或章节已切换，请重新打开本章审稿');
  return {item,source,review_source:{review_id:latest.id||latest.review_id,issue_id:item.id,evidence_index:evidenceIndex}};
 };
 wrap.querySelectorAll('[data-review-source]').forEach(button=>button.onclick=async()=>{
  if(preparing||!current())return;preparing=true;button.disabled=true;
  try{const ready=await prepare(Number(button.dataset.reviewSource),Number(button.dataset.reviewEvidenceIndex));authorReviewSelectSource(ready.source,wrap)}
  catch(error){if(current())wrap.querySelector('.form-error').textContent=error.message}
  finally{preparing=false;button.disabled=stale}
 });
 wrap.querySelectorAll('[data-review-repair]').forEach(button=>button.onclick=async()=>{
  if(preparing||aiBusy||!current())return;const index=Number(button.dataset.reviewRepair);const chosen=wrap.querySelector(`[data-review-target="${index}"]`).value;
  if(chosen===''){wrap.querySelector('.form-error').textContent='这条问题有多处原句，请先选择要修订的位置';return}
  preparing=true;button.disabled=true;
  try{
   const ready=await prepare(index,Number(chosen));authorReviewSelectSource(ready.source,wrap);
   document.querySelector('#aiTask').value='polish';document.querySelector('#aiInstruction').value=authorReviewRepairInstruction(ready.item);
   await generateAI({source:ready.source,review_source:ready.review_source});
  }catch(error){if(current()){wrap.querySelector('.form-error').textContent=error.message;toast(error.message)}}
  finally{preparing=false;button.disabled=stale}
 });
 wrap.querySelectorAll('[data-review-choice]').forEach(select=>select.onchange=async()=>{
  if(wrap.dataset.reviewRefreshRequired==='1'||!current())return;
  const index=Number(select.dataset.reviewChoice);const item=issues[index];const reason=wrap.querySelector(`[data-review-reason="${index}"]`).value.trim();
  const prior=stale?item.author_resolution_current?item.stale_resolution?.decision||'':'':item.decision||'';
  const decision=select.value;if(!decision)return;
  if(!reason){wrap.querySelector('.form-error').textContent='请填写简短处理理由，再选择处理结果';select.value=prior;return}
  select.disabled=true;let decisionSaved=false,savedReview=null;
  try{
   const ready=await authorReviewDecisionCurrent(review,chapterId,owner,branch);
   if(!current())return;
   const currentStale=!!(ready.review.stale||ready.review.status==='stale');
   if(currentStale&&decision==='accepted')throw new Error('旧审稿只能结合当前稿说明忽略或解释理由，请重新打开本章审稿');
   try{
    await durableOperation(`/api/story-reviews/${encodeURIComponent(review.id||review.review_id)}/issues/${encodeURIComponent(item.id||item.issue_id)}/decision`,
     'POST',{decision,reason,...(currentStale?{resolution_source:ready.review.author_resolution_source}:{})},
     ()=>current()&&ready.guard(),result=>{decisionSaved=true;savedReview=result.review});
   }catch(error){if(!decisionSaved)throw error}
   if(!savedReview)throw new Error('处理回应缺少审稿报告，请重新打开本章审稿核对结果');
   if(!current())return;
   if(!ready.guard())throw new Error('处理理由已经保存，当前稿件随后发生变化，请重新打开本章审稿');
   let currentReview;
   try{
    const data=await authorJSON(`/api/story-reviews?chapter_id=${encodeURIComponent(chapterId)}`,
     {headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch}});
    currentReview=authorReviewRows(data).find(row=>(row.id||row.review_id)===(savedReview.id||savedReview.review_id));
    if(!currentReview)throw new Error('missing saved review');
   }catch{throw new Error('处理理由已保存，但最新审稿暂时无法读取。请重新打开本章审稿核对结果。')}
   if(!current())return;
   if(!ready.guard())throw new Error('处理理由已经保存，当前稿件随后发生变化，请重新打开本章审稿');
   wrap.remove();authorShowStoryReview(currentReview,chapterId,scope);
   toast(decision==='accepted'?'已记为需要修订，正文仍需改稿或说明处理理由':'审稿处理决定已保存');
  }catch(error){
   if(!current())return;
   wrap.querySelector('.form-error').textContent=error.message;
   if(decisionSaved){
    wrap.dataset.reviewRefreshRequired='1';
    wrap.querySelectorAll('[data-review-choice],[data-review-target],[data-review-source],[data-review-repair],[data-semantic-review],[data-base-review]')
     .forEach(control=>control.disabled=true);
    wrap.querySelectorAll('[data-review-reason]').forEach(input=>input.readOnly=true);
   }else select.value=prior;
  }
  finally{if(!decisionSaved)select.disabled=stale?!!item.author_resolution_current:!!item.decision&&item.decision!=='accepted'}
 });
}
