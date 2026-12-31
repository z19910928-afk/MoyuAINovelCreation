'use strict';

// 写作工作区。

function authorAgentForm(compact=false){
 return `<form id="writingAgent" class="settings-form agent-form ${compact?'agent-form-compact':''}">
 <label data-agent-chapter-field>章节<select id="agentChapter" ${compact?'disabled':''}>${state.chapters.map((c,i)=>`<option value="${safeId(c.id)}" ${c.id===activeChapter?'selected':''}>${esc(authorDisplayChapterTitle(c.title,i+1))}</option>`).join('')}</select></label>
 <fieldset class="agent-modes"><legend>本次任务</legend><label><input type="radio" name="agentMode" value="continue" checked>续写</label><label><input type="radio" name="agentMode" value="polish">整章修订</label><label><input type="radio" name="agentMode" value="inspect">章节检查</label><label><input type="radio" name="agentMode" value="plan">全书规划</label></fieldset>
 <label>创作要求<textarea id="agentQuery" maxlength="2000" required placeholder="这一章，你希望发生什么？"></textarea></label>
 <p class="agent-mode-scope" data-agent-mode-scope></p>
 <div class="settings-actions"><button class="primary-btn" type="submit" ${state.chapters.length?'':'disabled'}>准备写作计划</button></div>
 <p class="form-error" role="alert"></p></form>`;
}

function authorWorkbenchRail(){
 const modelLabels=modelStatusLabels();
 const hasDraftText=Boolean(aiDraft&&(String(aiDraft.text||'').trim()||!aiDraft.complete||aiDraft.candidate_revision?.parent_run_id));
 return `<section id="workbenchResults" class="workbench-results" aria-label="本章审校与依据档案" ${authorWorkbenchResultsOpen?'':'hidden'}>
 <div class="studio-pane-resizer is-right" data-pane-resizer="right" role="separator" aria-orientation="vertical" tabindex="0" title="左右拖动调整右侧栏宽度（拖到底自动收起，双击恢复默认）" aria-label="调整右侧栏宽度"></div>
 <div class="studio-results-topbar">
  <button type="button" class="studio-results-back-btn" data-right-pane-tab="chat" data-workbench-results-close aria-selected="false" title="返回 AI 助手主窗口">← AI 助手</button>
  <strong class="studio-results-title">本章档案</strong>
  <div class="studio-results-top-ops">
   <button type="button" class="studio-right-collapse-btn" data-right-pane-collapse title="收起右侧栏，扩大正文区" aria-label="收起右侧栏">⇥</button>
  </div>
 </div>
 <div class="workbench-results-head"><nav class="workbench-rail-nav" role="tablist" aria-label="本章档案分页">
 ${[['workbenchCandidateSection','审校报告'],['workbenchContextSection','本章依据'],['workbenchAgentSection','任务记录']].map(([id,label])=>`<button type="button" role="tab" aria-selected="${authorWorkbenchResultsSection===id}" aria-controls="${id}" data-rail-section="${id}">${label}</button>`).join('')}</nav></div>
 <div class="workbench-rail-scroll">
 <section id="workbenchAgentSection" class="workbench-rail-section" ${authorWorkbenchResultsSection==='workbenchAgentSection'?'':'hidden'}><div class="workbench-section-title"><h3>本章任务记录</h3><button type="button" class="workbench-link" data-workbench-view="assistant">四角色接力与全部任务</button></div>
 <div id="agentSessions" aria-live="polite"><p class="workbench-empty">正在读取本章进度…</p></div></section>
 <section id="workbenchCandidateSection" class="ai-copilot workbench-rail-section studio-ed-panel${hasDraftText?' is-has-draft':' is-empty-audit'}" ${authorWorkbenchResultsSection==='workbenchCandidateSection'?'':'hidden'}>
 <div class="ai-copilot-head studio-ed-head-compact">
  <div class="studio-ed-head-left"><h3>本章审校</h3><span class="ai-badge" id="aiBadge" role="status">${esc(modelLabels.badge)}</span>
   <button id="aiModelRetry" type="button" aria-label="重新读取本书模型状态" ${modelLabels.retry?'':'hidden'}>重试</button></div>
  <div class="studio-ed-head-right" id="studioEditorialNewsroomBar">
   <button type="button" class="ghost-btn studio-ed-audit-current-btn" data-editorial-audit-current title="重新审校当前章节正文或已划选段落，输出总编终审裁决与必改建议">↻ 重新审校</button>
   <button type="button" class="studio-ed-mini-link" data-workbench-view="settings" title="配置 AI 执笔、审校与总编所用的模型与签发标准" aria-label="模型与审校设置">⚙️</button>
  </div>
 </div>
 <div class="studio-ed-live-meta">
  <p class="ai-status" id="aiStatus"></p>
  <div id="studioWorkbenchTraceSlot" class="studio-workbench-trace-slot" hidden aria-live="polite"></div>
 </div>
 <div id="studioLiveTheater" class="studio-live-theater" hidden aria-live="polite"></div>
 <div id="studioCandidateAuditHost" class="studio-candidate-audit-host" aria-live="polite">${authorCandidateEmptyHtml()}</div>
 <div class="ai-result-meta"><span class="studio-ed-model-pill">${esc(modelLabels.model)}</span><div class="ai-actions">
 <button class="ghost-btn" id="aiCopy" ${aiDraft?'':'disabled'}>复制</button><button class="ghost-btn" id="aiClear">拒绝候选</button>
 <button class="ghost-btn" id="aiOriginal" hidden>回看原候选</button><button class="ghost-btn" id="aiRevise" disabled>整理候选</button>
 <button class="primary-btn" id="aiAdopt" ${aiDraft?.complete?'':'disabled'}>比较并采纳</button></div></div></section>
 <section id="workbenchContextSection" class="workbench-rail-section" ${authorWorkbenchResultsSection==='workbenchContextSection'?'':'hidden'}><div class="workbench-section-title"><h3>本章参考依据</h3><button type="button" class="icon-btn" data-workbench-context-refresh title="保存并刷新本章依据" aria-label="保存并刷新本章依据">↻</button></div>
 <div id="workbenchContext" aria-live="polite"><p class="workbench-empty">正在读取已保存稿件的资料…</p></div>
 <button type="button" class="workbench-link" data-action="contextPreview">完整上下文与材料控制</button></section>
 </div></section>`;
}

// 兜底：app.js 的 bind() 每次 render 后也会调 syncBudgetContinuationRow()。
// 这里让 rail 在 app.js 未加载或被改动时也能自行显隐；改默认值/显隐条件时两处必须同步。
function authorSyncBudgetContinuationRow(){
 const row=document.querySelector('#aiBudgetRow');if(!row)return false;
 row.hidden=(document.querySelector('#aiTask')?.value||'continue')!=='continue';
 return !row.hidden;
}

function authorBindWorkbench(){
 authorBindWorkbenchLibraryOnly(document.querySelector('.workbench-library'));
 document.querySelectorAll('[data-workbench-view]').forEach(button=>{
  if(button.closest('.workbench-library'))return;
  button.onclick=()=>authorOpenWorkbenchView(button.dataset.workbenchView);
 });
 document.querySelectorAll('[data-rail-section]').forEach(button=>button.onclick=()=>{
  authorRevealWorkbenchSection(button.dataset.railSection,'smooth');
 });
 document.querySelector('[data-workbench-results-open]')?.addEventListener('click',()=>authorRevealWorkbenchSection(authorWorkbenchResultsSection));
 document.querySelector('[data-agent-chat-quote]')?.addEventListener('click',()=>{
  if(typeof authorSetRightPaneMode==='function')authorSetRightPaneMode('chat',{uncollapse:true});
  globalThis.MoyuAgentChat?.quoteSelection();
 });
 document.querySelector('[data-workbench-library-toggle]')?.addEventListener('click',()=>{
  const collapsed=!authorReadLibraryCollapsed();
  try{localStorage.setItem(AUTHOR_LIBRARY_COLLAPSED_KEY,collapsed?'1':'0')}catch{}
  authorSyncLibraryCollapsed(collapsed);
  if(typeof authorSyncPaneWidthsToViewport==='function')authorSyncPaneWidthsToViewport();
 });
 authorSyncLibraryCollapsed(authorReadLibraryCollapsed());
 document.querySelector('[data-workbench-right-toggle]')?.addEventListener('click',()=>{
  if(typeof authorSetRightCollapsed==='function'){
   const next=!document.body.classList.contains('studio-right-collapsed');
   authorSetRightCollapsed(next,{persist:true,userAction:true});
   if(typeof authorSyncPaneWidthsToViewport==='function')authorSyncPaneWidthsToViewport();
  }
 });
 if(typeof authorEnsureRightPaneChrome==='function')authorEnsureRightPaneChrome();
 if(typeof authorBindPaneResizers==='function')authorBindPaneResizers();
 if(typeof authorSyncPaneWidthsToViewport==='function')authorSyncPaneWidthsToViewport();
 document.querySelector('[data-workbench-focus]')?.addEventListener('click',()=>{
  const next=!document.body.classList.contains('workbench-focus');
  authorSetFocusMode(next);
 });
 authorSyncZenUi();
 const wbProjBtn=document.querySelector('[data-workbench-project]');
 if(wbProjBtn&&wbProjBtn.id!=='topBookTitlePill')wbProjBtn.addEventListener('click',()=>document.querySelector('#editProjectBtn').click());
 document.querySelector('[data-workbench-context-refresh]')?.addEventListener('click',()=>authorLoadWorkbenchContext(true));
 document.querySelector('#aiModelRetry')?.addEventListener('click',()=>bookNavigation.refreshModels());
 document.querySelector('#aiInstruction')?.addEventListener('input',authorWorkbenchContextStale);
 document.querySelector('#aiTask')?.addEventListener('change',authorWorkbenchContextStale);
 document.querySelector('#aiTask')?.addEventListener('change',authorSyncBudgetContinuationRow);
 authorSyncBudgetContinuationRow();
 Object.keys(CHAPTER_PLAN_FIELDS).forEach(id=>document.getElementById(id)?.addEventListener('input',authorWorkbenchContextStale));
 authorBindWritingAgent();authorLoadWorkbenchContext();
 authorBindStudioEditorTools();
 authorBindInstructionMentions();
 if(typeof authorBindEditorPresets==='function')authorBindEditorPresets();
 if(globalThis.MoyuProseReview?.isActive?.())requestAnimationFrame(()=>globalThis.MoyuProseReview.remountIfActive());
 if(typeof authorRefreshAutopilotBar==='function')authorRefreshAutopilotBar();
 if(typeof authorBindPhase1Craft==='function')authorBindPhase1Craft();
 const decidedNow=Boolean(aiDraft&&['accepted','rejected'].includes(aiDraft.decision)&&!aiDraft?.candidate_revision?.parent_run_id);
 const explicitResults=(()=>{try{return sessionStorage.getItem('moyu.studio.explicitResults')==='1'}catch{return false}})();
 const forceOpenCand=takeCandidatePane()&&!!aiDraft?.ai_run_id;
 if(forceOpenCand){
  authorStartTaskPreview(aiDraft);
  authorTargetManuscript(null);
  if(window.innerWidth<1100)authorPreferTaskText();
  const current=currentNavigation(),output=document.querySelector('#aiOutput'),run=aiDraft.ai_run_id;
  // 先恢复原稿位置，随后让主动选择的记录进入视口。离开当前页或换稿后不再移动。
  requestAnimationFrame(()=>{
   if(!current()||!output?.isConnected||aiDraft?.ai_run_id!==run||!output.getClientRects().length)return;
   if(output.readOnly&&(!document.activeElement||document.activeElement===document.body||
      document.activeElement.id==='chapterBody'))output.focus({preventScroll:true});
   output.scrollIntoView({block:'nearest',behavior:'instant'});
   const panel=output.closest('.workbench-manuscript'),bar=document.querySelector('#studioCenterDraftHead');
   if(panel&&bar&&!bar.hidden){
    const gap=output.getBoundingClientRect().top-bar.getBoundingClientRect().bottom;
    if(gap<8)panel.scrollTop-=8-gap;
   }
  });
 }
 if(forceOpenCand&&window.innerWidth>=1100)authorRevealWorkbenchSection('workbenchCandidateSection');
 else if(explicitResults&&!decidedNow&&window.innerWidth>=1100&&document.querySelector('#workbenchResults')){
  // 重绘已按原标签生成档案，任务也已开始读取。恢复模式时保留作者的收起选择。
  authorSetRightPaneMode('results',{uncollapse:false});
 }
 else if(typeof authorSetRightPaneMode==='function'){
  authorSetRightPaneMode('chat',{uncollapse:false,clearExplicit:decidedNow});
 }
 document.querySelector('#aiGenerate')?.addEventListener('click',()=>{
  if(view==='editor'&&!authorInExplicitResultsMode())globalThis.MoyuAgentChat?.ensureVisible?.();
 });
 if(typeof authorBindEditorialNewsroomBar==='function')authorBindEditorialNewsroomBar();
 if(typeof authorBindCenterDraftStage==='function')authorBindCenterDraftStage();
 if(typeof authorBindVolumeWorkspace==='function')authorBindVolumeWorkspace();
 authorRefreshVolumeSelector();
 const edTitleEl=document.querySelector('#chapterTitle');
 const edNumBadge=document.querySelector('#studioEditorChNum');
 if(edTitleEl&&edNumBadge){
  edTitleEl.addEventListener('input',()=>{
   edNumBadge.hidden=authorHasChapterNumPrefix(edTitleEl.value);
  });
 }
 if(typeof authorLoadRoleRoutingQuietly==='function')void authorLoadRoleRoutingQuietly();
 if(typeof authorSyncLiveTheaterAndAudit==='function')authorSyncLiveTheaterAndAudit(aiDraft);
}

function authorFormatBranchLabel(branchId){
 const raw=String(branchId||'main').trim();
 if(!raw||raw==='main')return '主线';
 if(/^branch_[a-f0-9-]{8,}$/i.test(raw))return '分支草稿';
 return raw.length>14?raw.slice(0,12)+'…':raw;
}

function authorEditorView(){
 const c=chapter();
 const previous=c?state.chapters[state.chapters.findIndex(item=>item.id===c.id)-1]:null;
 const reviewLabel=chapterReviewLabel(c);
 const rawBranch=state.branch_id||'main';
 const autoRounds=Math.max(0,Math.min(2,Number(authorStudioRoleRouting?.auto_revise_rounds??1)));
 const centerWorkspaceHtml=authorCenterWorkspaceHtml();
 return `<div class="editor-layout desktop-workbench">${authorWorkbenchLibrary()}<div class="studio-pane-resizer is-left" data-pane-resizer="left" role="separator" aria-orientation="vertical" tabindex="0" title="左右拖动调整目录栏宽度（拖到底自动收起，双击恢复默认）" aria-label="调整目录栏宽度"></div><section class="editor-card workbench-manuscript" aria-label="章节编辑区">
 ${centerWorkspaceHtml||(c?`<div id="studioZenHud" class="studio-zen-hud" hidden>
  <span id="studioZenCount">0 字</span>
  <label class="studio-zen-toggle"><input type="checkbox" id="studioTypewriterToggle">打字机居中</label>
  <button type="button" class="ghost-btn" data-studio-zen-exit>退出专注 (Esc)</button>
 </div>
 <div id="studioFindBar" class="studio-find-bar" role="region" aria-label="文内查找与替换" hidden>
  <div class="studio-find-group"><input id="studioFindQuery" type="search" placeholder="查找正文内容…" aria-label="查找正文内容"><span id="studioFindCount" class="studio-find-count">0 处</span><button type="button" class="ghost-btn" data-find-prev title="上一处">↑</button><button type="button" class="ghost-btn" data-find-next title="下一处">↓</button></div>
  <div class="studio-find-group"><input id="studioReplaceValue" type="text" placeholder="替换为…" aria-label="替换内容"><button type="button" class="ghost-btn" data-replace-one>替换</button><button type="button" class="ghost-btn" data-replace-all>全部替换</button><button type="button" class="ghost-btn" data-find-close aria-label="关闭查找替换">×</button></div>
 </div>
 <div id="studioOutlineBar" class="studio-outline-bar" role="region" aria-label="本章段落脉络" hidden>
  <div class="studio-outline-head"><strong>本章段落速跳</strong><button type="button" class="ghost-btn" data-outline-close style="height:24px;min-height:24px;padding:0 7px;font-size:11px">收起</button></div>
  <div id="studioOutlineList" class="studio-outline-list"></div>
 </div>
 <div class="editor-footer"><span id="liveCount">${chapterNetCharacters(c)} 字</span><button type="button" class="studio-chapter-goal-pill" data-studio-chapter-goal title="点击调整单章目标字数"></button><span class="studio-reading-meta" id="studioReadingMeta"></span>
 <select id="chapterStatus" aria-label="章节状态">${['草稿','进行中','完成'].map(label=>`<option ${c.status===label?'selected':''}>${label}</option>`).join('')}</select>
 <button type="button" class="review-pill" data-action="reviewChapter" title="打开本章审稿面板（审查逻辑、动机与表达）">审稿：${reviewLabel}</button>
 ${state.project.book_status==='complete'?'':`<button type="button" class="ghost-btn studio-footer-ledger-btn" data-open-chapter-digest title="提炼本章人物状态、关系变化与伏笔推进并写入记忆中枢">🧠 提炼记忆</button><button class="ghost-btn" data-action="finishChapter" ${authorFinishing?'disabled':''}>完成本章，写下一章</button>`}</div>
 <div class="studio-manuscript-ai-dock" aria-label="AI 执笔指挥条">
  <div id="studioDockSelectionPill" class="studio-dock-sel-pill" hidden aria-live="polite"></div>
  <div class="ai-controls"><select id="aiTask" aria-label="AI 任务">
  <option value="continue">续写</option><option value="polish">润色所选文字</option><option value="scene">本章场景计划</option>
  <option value="outline">故事总纲</option><option value="brainstorm">创意方向</option><option value="summary">回顾与交接</option>
  <option value="check">连续性检查</option></select><label class="studio-ed-auto-select" title="AI 作者完稿未达签发线时，编辑部自动内部打回重修">
   <select id="studioAutoReviseSelect" aria-label="未过线自动打回重修轮数">
    <option value="0" ${autoRounds===0?'selected':''}>不自动返修</option>
    <option value="1" ${autoRounds===1?'selected':''}>自动返修 1 轮</option>
    <option value="2" ${autoRounds===2?'selected':''}>自动返修 2 轮</option>
   </select>
  </label><input id="aiInstruction" maxlength="2000" aria-label="补充要求" placeholder="给 AI 作者下达创作或修改指令">
  <button class="primary-btn" id="aiGenerate">✦ AI 执笔</button></div>
  <div class="studio-ed-composer-extras">
   <div class="studio-preset-strip is-compact" id="studioEditorPresets" aria-label="快捷写作指令"></div>
   <label class="ai-budget-toggle" id="aiBudgetRow" hidden><input type="checkbox" id="aiBudgetContinuation"> 按字数预算多轮续写（约 3,000 字）</label>
   <div class="ai-reference-row" id="aiReferenceTools" aria-live="polite"></div>
  </div>
 </div>
 <div id="studioCenterDraftHead" class="studio-center-draft-head is-top-sticky" hidden aria-label="AI 候选正文操作栏">
  <div class="studio-center-draft-title">
   <span class="studio-center-draft-dot" aria-hidden="true"></span>
   <strong id="studioCenterDraftHeading">✨ AI 续写正文</strong>
   <span class="studio-theater-meta-pill" id="studioCenterDraftChars">0 字</span>
   <span class="studio-theater-meta-pill" id="studioCenterDraftMeta" hidden></span>
  </div>
  <div class="studio-center-draft-actions">
   <button type="button" class="ghost-btn" data-center-draft-stop hidden>⏹ 叫停保留</button>
   <button type="button" class="ghost-btn" data-center-draft-copy>复制</button>
   <button type="button" class="ghost-btn" data-center-draft-clear>放弃</button>
   <button type="button" class="primary-btn" data-center-draft-adopt>比较并采纳</button>
   <button type="button" class="ghost-btn" data-center-draft-dismiss hidden title="收起此历史/保留片段显示">× 关闭</button>
   <button type="button" class="icon-btn" data-center-draft-collapse title="收起或展开 AI 生成正文" aria-label="收起或展开 AI 生成正文">▾</button>
  </div>
 </div>
 <details class="chapter-plan"><summary><span class="studio-chplan-sum-title">本章任务与回顾</span>${c.chapter_goal?`<span class="studio-chplan-sum-goal" title="${esc(String(c.chapter_goal).trim())}">${esc(String(c.chapter_goal).trim())}</span>`:''}</summary>
 ${previous?.next_brief?`<label>上章交接<textarea id="previousChapterHandoff" readonly>${escTextarea(previous.next_brief)}</textarea></label>
 ${state.project.book_status!=='complete'&&c.status!=='完成'?'<div class="plan-actions"><button type="button" class="ghost-btn" data-action="prepareChapterHandoff">承接上章，准备本章</button></div>':''}`:''}<div class="plan-grid">
 ${[['chapterGoal','chapter_goal','本章目标'],['chapterPov','pov','视角'],['chapterScenePlan','scene_plan','场景计划'],
 ['chapterForeshadowing','foreshadowing_op','伏笔动作'],['chapterRecap','recap','章节回顾'],['chapterNextBrief','next_brief','下一章任务'],
 ['chapterHook','hook','章节出口']].map(([id,key,label])=>`<label>${label}${['chapterGoal','chapterPov'].includes(id)?
 `<input id="${id}" value="${esc(c[key]||'')}">`:`<textarea id="${id}">${escTextarea(c[key]||'')}</textarea>`}</label>`).join('')}</div></details>
 <div class="studio-manuscript-sheet" data-manuscript-sheet>
  <div class="studio-sheet-resizer is-left" data-pane-resizer="sheet-left" role="separator" aria-orientation="vertical" tabindex="0" title="左右拖动直接调整写作区宽度（双击切换适中/铺满）" aria-label="调整写作区左边界"></div>
  <div class="studio-editor-title-row">
   ${(()=>{const chOrd=state.chapters.findIndex(item=>item.id===c.id)+1;const showNum=chOrd>0&&!authorHasChapterNumPrefix(c.title);return chOrd>0?`<span class="studio-editor-ch-num" id="studioEditorChNum" ${showNum?'':'hidden'}>第 ${chOrd} 章</span>`:''})()}
   <input class="title-input" id="chapterTitle" value="${esc(c.title)}" aria-label="章节标题">
  </div>
  <textarea class="chapter-editor" id="chapterBody" aria-label="章节正文">${escTextarea(c.body)}</textarea>
  <button type="button" class="ghost-btn" data-candidate-conflict hidden>另一页也修改了候选，核对两页</button>
  <section id="studioCenterDraftStage" class="studio-center-draft-stage" aria-label="AI 执笔与候选正文区" hidden>
   <div class="studio-center-draft-body" id="studioCenterDraftBody">
    <textarea class="ai-output studio-center-ai-output${aiDraft?.text?'':' is-empty'}" id="aiOutput" aria-label="AI 编辑部稿件输出" placeholder="AI 执笔生成的正文将直接衔接在正文下方，与本章稿纸融为一体…">${escTextarea(aiDraft?.text||'')}</textarea>
   </div>
   <div class="studio-center-draft-note" id="studioCenterDraftNoteRow" hidden>
    <label for="studioTheaterLiveNoteInput">✍️ 边看边记意见：</label>
    <input id="studioTheaterLiveNoteInput" type="text" data-theater-author-note maxlength="400" value="${esc(authorReadChapterNote())}" placeholder="发现节奏慢、人设偏了或想加反转？随手记下，完稿后一键按意见重修…">
   </div>
  </section>
  <div class="studio-sheet-resizer is-right" data-pane-resizer="sheet-right" role="separator" aria-orientation="vertical" tabindex="0" title="左右拖动直接调整写作区宽度（双击切换适中/铺满）" aria-label="调整写作区右边界"></div>
 </div>
 <div class="editor-toolbar studio-editor-bottom-tools" aria-label="文末排版与辅助工具">
 <button data-editor-undo title="撤销最近修改" aria-label="撤销最近修改">↶</button><button data-editor-redo title="重做最近修改" aria-label="重做最近修改">↷</button>
 <button data-format="bold" title="粗体" aria-label="粗体"><b>B</b></button><button data-format="quote" title="引用" aria-label="引用">❞</button>
 <button data-format="scene" title="场景分隔" aria-label="场景分隔">***</button>
 <button type="button" class="ghost-btn" data-studio-typeset title="一键中文小说排版：段首空两格、清理多余空行、规整弯引号">🧹 排版</button>
 <button type="button" class="ghost-btn" data-studio-find aria-pressed="false" title="文内查找与替换（⌘/Ctrl+F）">查找</button>
 <button type="button" class="ghost-btn" data-studio-outline aria-pressed="false" title="本章段落速跳">段纲</button>
 <details class="studio-toolbar-more">
  <summary title="展开更多排版、百宝箱、文风与历史工具">🛠 码字工具 ▾</summary>
  <div class="studio-toolbar-more-panel" role="menu">
   <button type="button" class="ghost-btn" data-studio-toolkit title="敏感词预检 / 朗读听书 / 灵感起名器">🛠 码字百宝箱（敏感词/听书/起名）</button>
   <button type="button" class="ghost-btn" data-studio-voice-btn title="个人文风样本与去AI味黑名单">🎨 本书文风与去AI味</button>
   <button type="button" class="ghost-btn" data-studio-copy-platform title="一键复制网文平台纯享投稿格式（去除格式符号、段首空两格）">📋 网文平台投稿复制</button>
   <button type="button" class="ghost-btn" data-action="chapterAnalysis" title="提取当前章摘要、交接与候选记忆">📑 章后记忆分析</button>
   <button class="ghost-btn" data-action="revisionHistory">🕒 本章修改历史</button>
  </div>
 </details>
 ${authorEditorPreferenceControls()}<span class="editor-meta" id="selectionState">未选文字</span><button type="button" class="ghost-btn studio-toolbar-focus-btn" data-workbench-focus aria-pressed="false" title="隐藏左右侧栏，专注正文写作">专注写作</button></div>
 `:`<div class="empty">还没有章节。${state.project.book_status==='complete'?'':'<button class="primary-btn" data-action="newChapter">新建章节</button>'}</div>`)}</section>${c?authorWorkbenchRail():''}</div>`;
}

registerWorkspaceView("editor",authorEditorView);
