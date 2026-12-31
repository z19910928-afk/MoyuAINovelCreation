'use strict';

// 中栏规划视图。

// 旧审稿可能把有空档或重叠的阶段标为通过。只更正显示，保留原始审稿和并发保存依据。
function authorStageReviewBadge(stages,index,detail=false){
 const st=stages[index],gate=st.review_gate;
 if(gate==='pass'){
  const left=stages[index-1],right=stages[index+1];
  const overlap=(left&&st.start_chapter<=left.end_chapter)||(right&&right.start_chapter<=st.end_chapter);
  const gap=(left&&st.start_chapter>left.end_chapter+1)||(right&&right.start_chapter>st.end_chapter+1);
  if(overlap||gap)return {gateLabel:overlap?'章号重叠，需复审':'章号有空档，需复审',gateCls:'is-warn',previous:true};
  return {gateLabel:'审稿通过',gateCls:'is-pass'};
 }
 if(gate==='stale')return {gateLabel:'阶段已修改，需复审',gateCls:'is-warn',previous:true};
 if(gate==='block')return {gateLabel:detail?'建议先修结构':'需先修结构',gateCls:'is-fail'};
 if(gate==='revise')return {gateLabel:'建议微调',gateCls:'is-warn'};
 return {gateLabel:detail?'未做前置审稿':'未审稿',gateCls:''};
}

function authorVolumeWorkspaceHtml(){
 const vol=authorResolveSelectedVolumeRecord();
 if(!vol)return '';
 const locked=state.project.book_status==='complete';
 const bpVolumes=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const catalog=authorVolumeIndex(bpVolumes);
 const ungroupedChapters=state.chapters.filter(c=>!c.volume_id&&!c.volume_title);
 if(vol.isUngrouped){
  return `<div id="studioVolumeWorkspace" class="studio-volume-workspace" aria-label="未归卷章节整理">
   <div class="studio-volume-topbar">
    <div class="studio-volume-meta"><strong>📂 未归卷章节整理</strong><span>共 ${ungroupedChapters.length} 章尚未归属分卷</span></div>
    <div class="studio-volume-actions">
     <button type="button" class="ghost-btn" data-volume-back-chapter>← 返回章节正文</button>
     ${!locked?'<button type="button" class="primary-btn" data-volume-create-and-adopt>＋ 新建分卷并归入</button>':''}
    </div>
   </div>
   <div class="studio-volume-sheet">
    <h2 class="studio-volume-static-title">整理散落章节，统一跟随分卷管理</h2>
    <p class="studio-volume-lead">以下章节目前未绑定分卷。选择目标分卷即可一键归位，以后点击「完成本章，写下一章」或「＋ 新建章节」会自动跟随当前所在卷。</p>
    ${!locked&&bpVolumes.length&&ungroupedChapters.length?`<div class="studio-volume-adopt-bar">
     <label><span>归入目标分卷</span><select id="studioUngroupedTargetVol">${catalog.options('')}</select></label>
     <button type="button" class="primary-btn" data-volume-adopt-all-selected>✓ 全部归入所选分卷（并理顺章序）</button>
    </div>`:''}
    <div class="studio-volume-chapter-list">
     ${ungroupedChapters.length?ungroupedChapters.map(c=>{
      const chWords=chapterNetCharacters(c);
      return `<div class="studio-volume-ch-card">
       <button type="button" class="studio-volume-ch-main" data-volume-jump-chapter="${safeId(c.id)}">
        <strong>${esc(c.title)}</strong>
        <small>${chWords.toLocaleString()} 字 · ${esc(c.status)}${c.chapter_goal?` · ${esc(String(c.chapter_goal).slice(0,48))}`:''}</small>
       </button>
       ${!locked&&bpVolumes.length?`<button type="button" class="ghost-btn studio-volume-ch-btn" data-volume-assign-one="${safeId(c.id)}">归入所选卷</button>`:''}
      </div>`;
     }).join(''):'<p class="studio-volume-empty">太棒了，所有章节都已清晰归属到对应分卷之下。</p>'}
    </div>
   </div>
  </div>`;
 }
 // 中栏与左侧目录共用相同的归属规则，不能把两个空编号当成同一卷。
 const volChapters=authorOrderedChapterGroups().find(g=>authorChapterGroupKey(g)===authorSelectedVolumeId)?.chapters||[];
 if(!vol.id||!catalog.label(vol.id)){
  return `<div id="studioVolumeWorkspace" class="studio-volume-workspace" data-volume-unresolved>
   <div class="studio-volume-topbar"><strong>${esc(vol.title||'原分卷')}</strong>
    <button type="button" class="ghost-btn" data-volume-back-chapter>返回章节正文</button>
   </div>
   <div class="studio-volume-sheet">
    <p>当前规划中找不到唯一对应的分卷。${locked?'请先核对章节归属。':bpVolumes.length?'请为下列章节选择分卷，再编辑卷纲。':'请先在大纲中建立分卷。'}</p>
    <div class="studio-volume-chapter-list">${volChapters.map(c=>`<div class="studio-volume-ch-card is-compact">
     <button type="button" class="studio-volume-ch-main" data-volume-jump-chapter="${safeId(c.id)}">${esc(c.title)}</button>
     ${locked||!bpVolumes.length?'':`<select class="studio-volume-move-sel" data-volume-move-ch="${safeId(c.id)}" aria-label="为${esc(c.title)}选择分卷"><option value="">请选择分卷</option>${catalog.options('')}</select>`}
    </div>`).join('')}</div>
   </div>
  </div>`;
 }
 const volWords=volChapters.reduce((s,c)=>s+chapterNetCharacters(c),0);
 const doneCount=volChapters.filter(c=>c.status==='完成').length;
 const plannedList=Array.isArray(vol.chapters)?vol.chapters:[];
 const unmaterializedPlans=plannedList.filter(pc=>!authorFindLinkedChapterForPlan(pc));
 const guide=authorOutlineMeta.volume_guides?.[vol.id]||{};
 const stages=authorOutlineMeta.stages_by_volume?.[vol.id]||[];
 const branchLinesText=(Array.isArray(guide.branch_lines)?guide.branch_lines:[]).map(b=>`${b.name||'支线'}：${b.overview||''}`).join('\n');
 const snapshotText=(Array.isArray(guide.target_entity_snapshot)?guide.target_entity_snapshot:[]).join('\n');
 const guideOpen=Boolean(guide.compiled_guide_text||guide.core_conflict||guide.emotional_rhythm||guide.common_sense?.length||guide.cognitive_taboos?.length||guide.volume_rules?.length||guide.negative_style_bans?.length);
 const hasStructuredGuideSlots=Boolean(guide.core_conflict||guide.emotional_rhythm||guide.common_sense?.length||guide.cognitive_taboos?.length||guide.volume_rules?.length||guide.negative_style_bans?.length);
 return `<div id="studioVolumeWorkspace" class="studio-volume-workspace" data-volume-id="${esc(vol.id)}" aria-label="分卷卷纲编辑区">
  <div class="studio-volume-topbar is-two-row">
   <div class="studio-ws-head-top">
    <div class="studio-volume-meta">
     <strong>${authorTreeSvgIcon('volume')} 分卷卷纲驾驶舱</strong>
     <span>${volChapters.length} 章 · ${doneCount}/${volChapters.length} 已完稿 · ${volWords.toLocaleString()} 字${stages.length?` · ${stages.length} 个阶段`:''}</span>
    </div>
    <div class="studio-ws-head-primary">
     ${!locked?`<button type="button" class="primary-btn" id="studioVolumeSaveBtn" data-volume-save>✓ 保存卷纲</button>`:''}
    </div>
   </div>
   <div class="studio-ws-head-bar">
    <div class="studio-volume-actions">
     <button type="button" class="ghost-btn" data-volume-back-chapter>← 返回章节正文</button>
     ${!locked?`<button type="button" class="ghost-btn is-ai-action" data-volume-ai-guide="${esc(vol.id)}" title="AI 一键补全本卷主线、卷末快照与防穿帮写作指南">✨ AI 补全卷纲与指南</button>`:''}
     ${!locked?`<button type="button" class="ghost-btn is-ai-action" data-volume-roll-chapters>✨ 顺延下 3 章章纲</button>`:''}
     ${!locked?`<button type="button" class="ghost-btn" data-volume-new-chapter="${esc(vol.id)}">＋ 在本卷新建章</button>`:''}
     ${!locked?'<button type="button" class="ghost-btn" data-volume-add-next title="开启下一卷大纲">＋ 新增下一卷</button>':''}
    </div>
   </div>
  </div>
  <div class="studio-volume-sheet">
   <div class="studio-volume-title-row">
    <input type="text" id="studioVolumeTitleInput" class="studio-volume-title-input" value="${esc(vol.title||'')}" maxlength="500" placeholder="输入分卷标题，例如：第 1 卷 ……" aria-label="分卷标题" ${locked?'readonly':''}>
   </div>
   <div class="studio-volume-outline-section">
    <div class="studio-volume-section-head">
     <label for="studioVolumeSummaryInput">本卷卷纲与主线脉络</label>
     <span id="studioVolumeSaveState" class="studio-volume-save-state">${authorBlueprintDirty?'有未保存修改':'已同步至全书规划'}</span>
    </div>
    <textarea id="studioVolumeSummaryInput" class="studio-volume-summary-input" rows="3" maxlength="20000" placeholder="写清本卷的核心冲突、主角成长/爽点主线、反派博弈、高潮转折与卷末悬念……" ${locked?'readonly':''}>${escTextarea(vol.summary||'')}</textarea>
   </div>
   <div class="studio-vol-struct-grid">
    <label class="studio-vol-field"><span>本卷主线目标（量化突破与筹码）</span><textarea id="studioVolMainTarget" class="is-mid-field" rows="3" placeholder="本卷主角要达到什么境界、地位或筹码目标？" ${locked?'readonly':''}>${escTextarea(guide.main_target||'')}</textarea></label>
    <label class="studio-vol-field"><span>卷末终极高潮</span><textarea id="studioVolClimaxGoal" class="is-mid-field" rows="3" placeholder="本卷结尾正面击破什么压迫？抛出什么跨卷悬念？" ${locked?'readonly':''}>${escTextarea(guide.climax_goal||'')}</textarea></label>
    <label class="studio-vol-field"><span>支线剧情（每行一条：支线名：概述）</span><textarea id="studioVolBranchLines" class="is-tall-field" rows="4" placeholder="例如：身份暗线：隐瞒真身借势查清旧案" ${locked?'readonly':''}>${escTextarea(branchLinesText)}</textarea></label>
    <label class="studio-vol-field"><span>卷末状态快照（每行一条，防战力或资源写飞）</span><textarea id="studioVolEntitySnapshot" class="is-tall-field" rows="4" placeholder="例如：主角：境界突破至三流顶峰，手握两张底牌" ${locked?'readonly':''}>${escTextarea(snapshotText)}</textarea></label>
   </div>
   <details class="studio-vol-guide-box" ${guideOpen?'open':''}>
    <summary><span class="studio-vol-guide-title">${authorTreeSvgIcon('shield')} 本卷写作指南（≤1000字 · 自动注入阶段拆解与正文续写，防穿帮去AI味）</span><em class="studio-vol-guide-pill">${guide.compiled_guide_text?`${guide.compiled_guide_text.length} 字生效中`:'未配置'}</em></summary>
    <div class="studio-vol-guide-body">
     <div class="studio-vol-struct-grid">
      <label class="studio-vol-field"><span>核心矛盾公式（A 与 B 因 C 冲突）</span><textarea id="studioVolCoreConflict" rows="2" placeholder="例如：主角与嵩山派围绕思过崖秘籍展开生死暗战" ${locked?'readonly':''}>${escTextarea(guide.core_conflict||'')}</textarea></label>
      <label class="studio-vol-field"><span>本卷节奏与爽点定位</span><textarea id="studioVolEmotionalRhythm" rows="2" placeholder="例如：前期苟住攒底牌、中段反杀试探、卷末连环收割" ${locked?'readonly':''}>${escTextarea(guide.emotional_rhythm||'')}</textarea></label>
      <label class="studio-vol-field"><span>世界常识（每行一条）</span><textarea id="studioVolCommonSense" rows="2" ${locked?'readonly':''}>${escTextarea((guide.common_sense||[]).join('\n'))}</textarea></label>
      <label class="studio-vol-field"><span>土著认知禁区（防穿越穿帮，每行一条）</span><textarea id="studioVolTaboos" rows="2" ${locked?'readonly':''}>${escTextarea((guide.cognitive_taboos||[]).join('\n'))}</textarea></label>
      <label class="studio-vol-field"><span>本卷动作铁律（3–5条，每行一条）</span><textarea id="studioVolRules" rows="2" ${locked?'readonly':''}>${escTextarea((guide.volume_rules||[]).join('\n'))}</textarea></label>
      <label class="studio-vol-field"><span>负向文风禁令（只写禁止做什么，每行一条）</span><textarea id="studioVolStyleBans" rows="2" ${locked?'readonly':''}>${escTextarea((guide.negative_style_bans||[]).join('\n'))}</textarea></label>
     </div>
     ${(!hasStructuredGuideSlots&&guide.compiled_guide_text)?`<div class="studio-vol-field" style="margin-top:10px"><span>已生效写作指南文本</span><textarea rows="4" readonly>${escTextarea(guide.compiled_guide_text)}</textarea></div>`:''}
    </div>
   </details>
   <div class="studio-vol-stages-section">
    <div class="studio-volume-section-head">
     <h3>${authorTreeSvgIcon('stage')} 阶段故事线轨道（${stages.length} 阶段 · 防止一章写穿或连水十章）</h3>
     <div class="studio-vol-stage-tools">
      ${!locked?`<button type="button" class="ghost-btn is-ai-action" data-volume-ai-stages="${esc(vol.id)}">✨ AI 拆解阶段</button>`:''}
      ${!locked?`<button type="button" class="ghost-btn" data-volume-add-stage="${esc(vol.id)}">＋ 新增阶段</button>`:''}
     </div>
    </div>
    ${stages.length?`<div class="studio-stage-track">${stages.map((st,index)=>{
     const {gateLabel,gateCls}=authorStageReviewBadge(stages,index);
     return `<article class="studio-stage-card" data-center-open-stage="${esc(st.id)}" data-center-vol="${esc(vol.id)}">
      <div class="studio-stage-card-head">
       <strong>${esc(st.stage_name)}</strong>
       <span class="studio-stage-range">第 ${st.start_chapter}–${st.end_chapter} 章</span>
      </div>
      <div class="studio-stage-card-meta">
       ${st.pacing_role?`<span>${esc(st.pacing_role)}</span>`:''}
       <em class="studio-stage-gate ${gateCls}">${gateLabel}</em>
      </div>
      <p>${esc((st.overview||'点击进入编辑本阶段核心剧情、作者布局思考与阶段末状态快照').slice(0,96))}</p>
      ${st.target_entity_snapshot?.length?`<small class="studio-stage-snap">收束：${esc(st.target_entity_snapshot[0].slice(0,56))}</small>`:''}
     </article>`;
    }).join('')}</div>`:`<div class="studio-volume-empty">还没有拆分本卷阶段故事线。点击右上角「✨ AI 拆解阶段」即可按 4–6 个中观节奏段锁死全卷配速与收束快照。</div>`}
   </div>
   ${!locked&&ungroupedChapters.length?`<div class="studio-volume-orphan-banner">
    <div class="studio-volume-orphan-info">
     <strong>发现 ${ungroupedChapters.length} 篇尚未归卷的章节</strong>
     <span>${esc(ungroupedChapters.map(c=>c.title).join('、'))}</span>
    </div>
    <button type="button" class="primary-btn studio-volume-orphan-btn" data-volume-adopt-all="${esc(vol.id)}">✓ 全部归入本卷</button>
   </div>`:''}
   <div class="studio-volume-chapters-section">
    <div class="studio-volume-section-head">
     <h3>本卷下属正文章节（${volChapters.length} 章）</h3>
     <span class="studio-volume-hint">点击任意章节直接进入写作，新建与续写会自动跟随本卷</span>
    </div>
    <div class="studio-volume-chapter-list">
     ${volChapters.length?volChapters.map(c=>{
      const chWords=chapterNetCharacters(c);
      return `<div class="studio-volume-ch-card is-compact">
       <button type="button" class="studio-volume-ch-main" data-volume-jump-chapter="${safeId(c.id)}" title="${esc(c.title)}（${chWords.toLocaleString()} 字 · ${esc(c.status)}）">
        <span class="studio-volume-ch-title"><strong>${esc(c.title)}</strong></span>
       </button>
       ${!locked&&bpVolumes.length>1?`<select class="studio-volume-move-sel" data-volume-move-ch="${safeId(c.id)}" aria-label="调整章节所属分卷">${catalog.options(vol.id)}</select>`:''}
      </div>`;
     }).join(''):`<div class="studio-volume-empty">本卷还没有正文章节。${locked?'':'点击顶栏「＋ 在本卷新建章」即可直接开写。'}</div>`}
    </div>
   </div>
   <div class="studio-volume-plans-section">
    <div class="studio-volume-section-head">
     <h3>本卷章纲清单（共 ${plannedList.length} 条 · 待建章 ${unmaterializedPlans.length} 条）</h3>
     <div class="studio-vol-stage-tools">
      ${!locked?`<button type="button" class="ghost-btn" data-center-new-plan="${esc(vol.id)}">＋ 新建章纲</button>`:''}
      ${!locked&&unmaterializedPlans.length?'<button type="button" class="ghost-btn" data-action="materializePlan">⚡ 全部同步为正文章节</button>':''}
     </div>
    </div>
    <div class="studio-volume-chapter-list">
     ${plannedList.length?plannedList.map((pc,idx)=>{
      const linked=authorFindLinkedChapterForPlan(pc);
      return `<div class="studio-volume-ch-card is-compact ${linked?'':'is-planned'}">
       <button type="button" class="studio-volume-ch-main" data-center-open-plan="${esc(pc.id)}" data-center-vol="${esc(vol.id)}" title="${esc(pc.title||`规划第 ${idx+1} 章`)}">
        <span class="studio-volume-ch-title"><strong>${esc(pc.title||`规划第 ${idx+1} 章`)}</strong></span>
       </button>
       ${linked?`<button type="button" class="ghost-btn studio-volume-ch-btn" data-volume-jump-chapter="${safeId(linked.id)}">写正文 ↗</button>`:(!locked?`<button type="button" class="ghost-btn studio-volume-ch-btn" data-plan-materialize-one="${esc(pc.id)}" data-center-vol="${esc(vol.id)}">建章开写</button>`:'')}
      </div>`;
     }).join(''):'<p class="studio-volume-empty">本卷暂无章纲，点「＋ 新建章纲」或「✨ 顺延下 3 章章纲」快速规划。</p>'}
    </div>
   </div>
   <details class="studio-vol-recap-box" ${guide.rolling_recap_text?'open':''}>
    <summary><span class="studio-vol-guide-title">${authorTreeSvgIcon('doc')} 本卷滚动前情摘要（独立存储 · 永不覆盖上方原卷纲）</span></summary>
    <div class="studio-vol-recap-body">
     <textarea id="studioVolRollingRecap" rows="3" maxlength="6000" placeholder="已写章节的滚动前情梳理将保存在这里，自动供后续百章续写参考，绝不洗丢原卷纲和高潮目标。" ${locked?'readonly':''}>${escTextarea(guide.rolling_recap_text||'')}</textarea>
     ${!locked?`<div class="studio-vol-recap-actions"><button type="button" class="ghost-btn" data-volume-refresh-recap="${esc(vol.id)}">↻ 从已写章节汇总前情</button></div>`:''}
    </div>
   </details>
  </div>
 </div>`;
}

function authorBookMasterWorkspaceHtml(){
 const bp=authorBlueprint||{premise:state.project?.summary||'',genre:state.project?.genre||'',audience:'',tone:'',contract:'',outline:'',volumes:[]};
 const locked=state.project.book_status==='complete';
 const volumes=Array.isArray(bp.volumes)?bp.volumes:[];
 return `<div id="studioBookMasterWorkspace" class="studio-volume-workspace" aria-label="全书核心总纲编辑区">
  <div class="studio-volume-topbar is-two-row">
   <div class="studio-ws-head-top">
    <div class="studio-volume-meta"><strong>${authorTreeSvgIcon('master')} 全书核心总纲</strong><span>${volumes.length} 卷 · ${state.chapters.length} 章</span></div>
    <div class="studio-ws-head-primary">${!locked?'<button type="button" class="primary-btn" id="studioMasterSaveBtn" data-master-save>✓ 保存全书总纲</button>':''}</div>
   </div>
   <div class="studio-ws-head-bar">
    <div class="studio-volume-actions">
     <button type="button" class="ghost-btn" data-center-back-chapter>← 返回章节正文</button>
     <button type="button" class="ghost-btn is-ai-action" data-master-open-wizard>商业立项工坊</button>
    </div>
   </div>
  </div>
  <div class="studio-volume-sheet">
   <h2 class="studio-volume-static-title">${esc(state.project?.title||'未命名长篇')} · 全书立项与核心总纲</h2>
   <div class="studio-vol-struct-grid">
    <label class="studio-vol-field"><span>题材流派</span><input id="studioMasterGenre" value="${esc(bp.genre||state.project?.genre||'')}" placeholder="例如：诸天无限 / 历史权谋" ${locked?'readonly':''}></label>
    <label class="studio-vol-field"><span>目标读者与基调</span><input id="studioMasterTone" value="${esc(bp.tone||'')}" placeholder="例如：男频快爽强钩子 / 女频细腻拉扯" ${locked?'readonly':''}></label>
   </div>
   <label class="studio-vol-field"><span>核心卖点与一句话梗概</span><textarea id="studioMasterPremise" rows="3" placeholder="主角是谁、绝境是什么、金手指与核心爽点是什么？" ${locked?'readonly':''}>${escTextarea(bp.premise||state.project?.summary||'')}</textarea></label>
   <label class="studio-vol-field"><span>全书故事总纲与分卷路线</span><textarea id="studioMasterOutline" rows="6" placeholder="从开篇破局、中盘升级到终局高潮的完整主线脉络…" ${locked?'readonly':''}>${escTextarea(typeof bp.outline==='string'?bp.outline:JSON.stringify(bp.outline||'',null,2))}</textarea></label>
   <label class="studio-vol-field"><span>全书创作约定与叙事铁律</span><textarea id="studioMasterContract" rows="3" placeholder="例如：第三人称限知、主角不圣母不降智、每章结尾留硬钩子" ${locked?'readonly':''}>${escTextarea(bp.contract||'')}</textarea></label>
  </div>
 </div>`;
}

function authorStageWorkspaceHtml(){
 const target=authorCenterTarget;
 const vols=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const vol=vols.find(v=>v.id===target?.volumeId);
 const stages=authorOutlineMeta.stages_by_volume?.[target?.volumeId]||[];
 const st=stages.find(s=>s.id===target?.stageId);
 if(!st)return '';
 const locked=state.project.book_status==='complete';
 const {gateLabel,gateCls,previous}=authorStageReviewBadge(stages,stages.indexOf(st),true);
 const volPlans=Array.isArray(vol?.chapters)?vol.chapters:[];
 const planNumbers=authorPlanOrder(vols).numbers;
 const stageIds=new Set(stages.map(stage=>stage.id));
 const stagePlans=volPlans.filter(pc=>{
  const ext=authorOutlineMeta.chapter_plan_exts?.[pc.id];
  // 旧稿中的阶段可能已失效。有效的手选优先，否则与章纲工作台共用全书章号。
  if(ext?.stage_id&&stageIds.has(ext.stage_id))return ext.stage_id===st.id;
  const ord=planNumbers.get(pc.id);
  const matches=stages.filter(item=>ord>=item.start_chapter&&ord<=item.end_chapter);
  return matches.length===1&&matches[0].id===st.id;
 });
 return `<div id="studioStageWorkspace" class="studio-volume-workspace" data-stage-id="${esc(st.id)}" data-volume-id="${esc(st.volume_id)}" aria-label="阶段故事线工作台">
  <div class="studio-volume-topbar is-two-row">
   <div class="studio-ws-head-top">
    <div class="studio-volume-meta">
     <strong>${authorTreeSvgIcon('stage')} 阶段故事线</strong>
     <span class="studio-stage-volume-name" title="${esc(vol?.title||'分卷')}">${esc(vol?.title||'分卷')}</span>
     <span>第 ${stages.indexOf(st)+1}/${stages.length} 阶段 · 第 ${st.start_chapter}–${st.end_chapter} 章</span>
     <span class="studio-stage-gate ${gateCls}">${gateLabel}</span>
    </div>
    <div class="studio-ws-head-primary">
     ${!locked?`<button type="button" class="primary-btn" id="studioStageSaveBtn" data-stage-save>✓ 保存阶段</button>`:''}
    </div>
   </div>
   <div class="studio-ws-head-bar">
    <div class="studio-volume-actions">
     <button type="button" class="ghost-btn" data-center-back-volume="${esc(st.volume_id)}">← 返回卷纲</button>
     <button type="button" class="ghost-btn" data-center-back-chapter>← 返回正文</button>
     ${!locked?`<button type="button" class="ghost-btn is-ai-action" data-stage-audit="${esc(st.id)}">阶段结构审稿</button>`:''}
     ${!locked?`<button type="button" class="ghost-btn is-ai-action" data-stage-roll-chapters="${esc(st.id)}" data-volume-id="${esc(st.volume_id)}">✨ 顺延本阶段章纲</button>`:''}
    </div>
   </div>
  </div>
  <div class="studio-volume-sheet">
   <div class="studio-volume-title-row">
    <input type="text" id="studioStageNameInput" class="studio-volume-title-input" value="${esc(st.stage_name)}" maxlength="160" placeholder="例如：阶段 1 · 思过崖暗拓剑法" aria-label="阶段名称" ${locked?'readonly':''}>
   </div>
   <div class="studio-stage-range-bar">
    <label><span>起始章</span><input type="number" id="studioStageStartCh" min="1" step="1" value="${st.start_chapter}" ${locked?'readonly':''}></label>
    <label><span>结束章</span><input type="number" id="studioStageEndCh" min="1" step="1" value="${st.end_chapter}" ${locked?'readonly':''}></label>
    <label class="is-wide"><span>节奏定位</span><input type="text" id="studioStagePacingRole" value="${esc(st.pacing_role||'')}" placeholder="开篇起势 / 阻力爬坡 / 中段反转 / 高潮前夜 / 卷末收束" ${locked?'readonly':''}></label>
   </div>
   <label class="studio-vol-field"><span>作者布局思考（本阶段对主线贡献、核心爽点、阶段末硬钩子）</span><textarea id="studioStageThinking" rows="3" placeholder="以作者视角写清：为什么这样排布这一段？爽点怎么兑现？段尾留什么钩子接下一阶段？" ${locked?'readonly':''}>${escTextarea(st.analysis_thinking||'')}</textarea></label>
   <label class="studio-vol-field"><span>本阶段剧情总述（主要事件推进与人物博弈）</span><textarea id="studioStageOverview" rows="3" placeholder="写清本阶段起承转合、冲突升级、核心势力互动与主角量化成长…" ${locked?'readonly':''}>${escTextarea(st.overview||'')}</textarea></label>
   <label class="studio-vol-field"><span>阶段末实体状态快照（每行一条，用于向卷末快照精准收束）</span><textarea id="studioStageSnapshot" rows="2" placeholder="例如：第 10 章末主角内力达到十年火候，彻底抹平费彬线索" ${locked?'readonly':''}>${escTextarea((st.target_entity_snapshot||[]).join('\n'))}</textarea></label>
   ${st.review_markdown?`<section class="studio-stage-audit-box ${gateCls}"><div class="studio-stage-audit-head"><h4>${authorTreeSvgIcon('shield')} ${previous?'上次阶段结构审稿意见':'阶段结构审稿意见'}</h4><span class="studio-stage-gate ${gateCls}">${gateLabel}</span></div><div class="studio-stage-audit-md">${authorRenderAuditMarkdown(st.review_markdown)}</div></section>`:''}
   <div class="studio-volume-chapters-section">
    <div class="studio-volume-section-head">
     <h3>归属本阶段的章纲（${stagePlans.length} 条）</h3>
     ${!locked?`<button type="button" class="ghost-btn" data-center-new-plan="${esc(st.volume_id)}" data-default-stage="${esc(st.id)}">＋ 在本阶段新建章纲</button>`:''}
    </div>
    <div class="studio-volume-chapter-list">
     ${stagePlans.length?stagePlans.map((pc,i)=>{
      const linked=authorFindLinkedChapterForPlan(pc);
      return `<div class="studio-volume-ch-card is-compact ${linked?'':'is-planned'}"><button type="button" class="studio-volume-ch-main" data-center-open-plan="${esc(pc.id)}" data-center-vol="${esc(st.volume_id)}"><span class="studio-volume-ch-title"><strong>${esc(pc.title||`章纲 ${i+1}`)}</strong></span></button></div>`;
     }).join(''):'<p class="studio-volume-empty">当前阶段尚未排入章纲，点顶栏「✨ 顺延本阶段章纲」即可紧承前文生成。</p>'}
    </div>
   </div>
   ${!locked?`<div class="studio-ws-danger-zone"><span>删除此阶段故事线不会影响已生成的正文章节</span><button type="button" class="ghost-btn studio-ws-danger-btn" data-stage-delete="${esc(st.id)}">删除此阶段</button></div>`:''}
  </div>
 </div>`;
}

function authorChapterPlanWorkspaceHtml(){
 const target=authorCenterTarget;
 const vols=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const vol=vols.find(v=>v.id===target?.volumeId);
 const pc=(vol?.chapters||[]).find(c=>c.id===target?.planId);
 if(!vol||!pc)return '';
 const locked=state.project.book_status==='complete';
 const linked=authorFindLinkedChapterForPlan(pc);
 const planNum=authorPlanOrder(vols).numbers.get(pc.id);
 const showPlanNumBadge=planNum>0&&!authorHasChapterNumPrefix(pc.title);
 const stages=authorOutlineMeta.stages_by_volume?.[vol.id]||[];
 const ext=authorOutlineMeta.chapter_plan_exts?.[pc.id]||{};
 const scenes=Array.isArray(pc.scenes)?pc.scenes:[];
 const featured=(ext.featured_entities||[]).join('、');
 return `<div id="studioChapterPlanWorkspace" class="studio-volume-workspace" data-volume-id="${esc(vol.id)}" data-plan-id="${esc(pc.id)}" aria-label="章节细纲工作台">
  <div class="studio-volume-topbar is-two-row">
   <div class="studio-ws-head-top">
    <div class="studio-volume-meta">
     <strong>${authorTreeSvgIcon('outline')} 章纲工作台${planNum?` · 第 ${planNum} 章`:''}</strong>
     <span>${esc(vol.title)} · ${linked?'已关联正文章节':'待建章细纲'}</span>
    </div>
    <div class="studio-ws-head-primary">
     ${!locked?'<button type="button" class="ghost-btn" id="studioPlanSaveBtn" data-plan-save>✓ 保存章纲</button>':''}
     ${linked?`<button type="button" class="primary-btn" data-volume-jump-chapter="${safeId(linked.id)}">进入本章写正文 ↗</button>`:(!locked?`<button type="button" class="primary-btn" data-plan-materialize-open>⚡ 按此章纲建章并开写</button>`:'')}
    </div>
   </div>
   <div class="studio-ws-head-bar">
    <div class="studio-volume-actions">
     <button type="button" class="ghost-btn" data-center-back-volume="${esc(vol.id)}">← 返回卷纲</button>
     <button type="button" class="ghost-btn" data-center-back-chapter>← 返回正文</button>
    </div>
   </div>
  </div>
  <div class="studio-volume-sheet">
   <div class="studio-volume-title-row">
    ${planNum?`<span class="studio-editor-ch-num" id="studioPlanChNum" ${showPlanNumBadge?'':'hidden'}>第 ${planNum} 章</span>`:''}
    <input type="text" id="studioPlanTitleInput" class="studio-volume-title-input" value="${esc(pc.title||'')}" maxlength="500" placeholder="输入章节标题，例如：第 4 章 ……" aria-label="章纲标题" ${locked?'readonly':''}>
   </div>
   <div class="studio-vol-struct-grid">
    <label class="studio-vol-field"><span>叙事视角（POV）</span><input id="studioPlanPov" value="${esc(pc.pov||'')}" placeholder="例如：秦长庚（第三人称限知）" ${locked?'readonly':''}></label>
    <label class="studio-vol-field"><span>所属阶段故事线</span><select id="studioPlanStageSelect" ${locked?'disabled':''}><option value="">自动按章号归属</option>${stages.map(s=>`<option value="${esc(s.id)}" ${ext.stage_id===s.id?'selected':''}>${esc(s.stage_name)}（第${s.start_chapter}–${s.end_chapter}章）</option>`).join('')}</select></label>
   </div>
   <label class="studio-vol-field"><span>本章细纲与核心冲突目标</span><textarea id="studioPlanGoal" rows="3" placeholder="写清本章要推进的具体冲突、人物博弈过程与结果（建议 100 字以上以支撑 3000 字正文）…" ${locked?'readonly':''}>${escTextarea(pc.goal||'')}</textarea></label>
   <div class="studio-vol-struct-grid">
    <label class="studio-vol-field"><span>核心爽点与压迫节拍</span><textarea id="studioPlanBeat" rows="2" placeholder="本章节奏拉升与反转/爽点兑现点" ${locked?'readonly':''}>${escTextarea(ext.conflict_beat||'')}</textarea></label>
    <label class="studio-vol-field"><span>章末断章钩子</span><textarea id="studioPlanHook" rows="2" placeholder="结尾卡在什么突发异变、危险曝光或半句惊悚台词上？" ${locked?'readonly':''}>${escTextarea(pc.hook||'')}</textarea></label>
    <label class="studio-vol-field"><span>本章出场人物与关键设定（顿号或逗号分隔）</span><input id="studioPlanEntities" value="${esc(featured)}" placeholder="例如：秦长庚、费彬、崔大勺、思过崖后洞" ${locked?'readonly':''}></label>
    <label class="studio-vol-field"><span>量化实力与资源变化（可选）</span><input id="studioPlanMetrics" value="${esc(ext.target_metrics||'')}" placeholder="例如：拓得恒山剑法三招、银两余十二两" ${locked?'readonly':''}></label>
   </div>
   <div class="studio-plan-scenes-section">
    <div class="studio-volume-section-head">
     <h3>${authorTreeSvgIcon('scenes')} 分场施工图（${scenes.length} 场）</h3>
     ${!locked?'<button type="button" class="ghost-btn" data-plan-add-scene>＋ 添加场景</button>':''}
    </div>
    <div id="studioPlanScenesList" class="studio-plan-scenes-list">
     ${scenes.length?scenes.map((sc,si)=>`<div class="studio-scene-edit-card" data-scene-idx="${si}" data-scene-id="${esc(sc.id||'')}">
      <div class="studio-scene-edit-head">
       <strong>场景 ${si+1}</strong>
       ${!locked?`<button type="button" class="ghost-btn studio-scene-remove-btn" data-scene-remove="${si}">移除</button>`:''}
      </div>
      <div class="studio-vol-struct-grid">
       <label class="studio-vol-field"><span>场景名</span><input data-sc-f="title" value="${esc(sc.title||'')}" ${locked?'readonly':''}></label>
       <label class="studio-vol-field"><span>地点</span><input data-sc-f="location" value="${esc(sc.location||'')}" ${locked?'readonly':''}></label>
      </div>
      <label class="studio-vol-field"><span>本场目标与动作推进</span><textarea data-sc-f="goal" rows="2" ${locked?'readonly':''}>${escTextarea(sc.goal||'')}</textarea></label>
     </div>`).join(''):'<p class="studio-volume-empty">暂无分场，点右上角「＋ 添加场景」可拆出 2–4 个推进场次。</p>'}
    </div>
   </div>
   ${!locked?'<div class="studio-ws-danger-zone"><span>删除此条章纲不会影响已生成的正文章节</span><button type="button" class="ghost-btn studio-ws-danger-btn" data-plan-delete>删除此章纲</button></div>':''}
  </div>
 </div>`;
}

function authorRecordWorkspaceHtml(){
 const rec=state.records.find(r=>r.id===authorCenterTarget?.recordId);
 if(!rec)return '';
 const locked=state.project.book_status==='complete';
 const aliases=Array.isArray(rec.aliases)?rec.aliases.join('、'):String(rec.aliases||'');
 return `<div id="studioRecordWorkspace" class="studio-volume-workspace" data-record-id="${esc(rec.id)}" aria-label="设定卡编辑工作台">
  <div class="studio-volume-topbar">
   <div class="studio-volume-meta"><strong>${authorTreeSvgIcon('doc')} ${esc(rec.type||'设定')}设定</strong><span>主区整页编辑 · 保存后同步记忆中枢</span></div>
   <div class="studio-ws-head-primary">
    <button type="button" class="ghost-btn" data-center-back-chapter>取消</button>
    ${!locked?'<button type="button" class="primary-btn" id="studioRecordSaveBtn" data-record-save>✓ 保存设定</button>':''}
   </div>
  </div>
  <div class="studio-volume-sheet">
   <div class="studio-volume-title-row">
    <input type="text" id="studioRecordNameInput" class="studio-volume-title-input" value="${esc(rec.name||'')}" maxlength="120" placeholder="设定名称" aria-label="设定名称" ${locked?'readonly':''}>
   </div>
   <div class="studio-vol-struct-grid">
    <label class="studio-vol-field"><span>设定分类</span><select id="studioRecordTypeInput" ${locked?'disabled':''}>${['人物','地点','势力','物品','规则','世界观','时间线','伏笔','灵感','其他'].map(t=>`<option value="${t}" ${(rec.type||'其他')===t?'selected':''}>${t}</option>`).join('')}</select></label>
    <label class="studio-vol-field"><span>别名与称呼（顿号分隔）</span><input id="studioRecordAliasesInput" value="${esc(aliases)}" placeholder="例如：主角、小秦、秦师兄" ${locked?'readonly':''}></label>
   </div>
   <label class="studio-vol-field"><span>详细设定说明</span><textarea id="studioRecordDescInput" rows="10" placeholder="人物性格、动机、底牌、势力架构或世界规则细节…" ${locked?'readonly':''}>${escTextarea(rec.description||'')}</textarea></label>
   <section id="studioRecordKnowledgeInline" class="studio-record-knowledge-panel" aria-label="关联关系与原文来源">
    <div class="studio-volume-section-head">
     <h3>关联关系与原文来源</h3>
     <button type="button" class="ghost-btn" data-inline-know-refresh>↻ 刷新关联</button>
    </div>
    <div class="studio-record-knowledge-body" data-inline-know-body>
     <p class="studio-volume-empty" role="status">${backendOnline?'正在读取关联与原文…':'连接本机服务后自动展示关联关系与原文依据'}</p>
    </div>
   </section>
  </div>
 </div>`;
}

function authorCenterWorkspaceHtml(){
 if(!authorCenterTarget)return '';
 if(authorCenterLoad){
  const failed=authorCenterLoad.failed;
  return `<div class="studio-volume-workspace" data-outline-loading aria-busy="${!failed}">
   <div class="studio-volume-sheet">
    <p role="status">${failed?'未能完整读取规划和写作资料，草稿仍保留。请重新读取。':'正在读取规划和写作资料…'}</p>
    <div class="studio-volume-actions">
     ${failed?'<button type="button" class="primary-btn" data-outline-retry>重新读取</button>':''}
     <button type="button" class="ghost-btn" data-outline-return>返回章节正文</button>
    </div>
   </div>
  </div>`;
 }
 if(authorCenterTarget.kind==='volume')return authorVolumeWorkspaceHtml();
 if(authorCenterTarget.kind==='book_master')return authorBookMasterWorkspaceHtml();
 if(authorCenterTarget.kind==='stage')return authorStageWorkspaceHtml();
 if(authorCenterTarget.kind==='chapter_plan')return authorChapterPlanWorkspaceHtml();
 if(authorCenterTarget.kind==='record')return authorRecordWorkspaceHtml();
 return '';
}
