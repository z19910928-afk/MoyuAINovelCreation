'use strict';

// 目录、设定树与知识链接。

async function authorCreateAndOpenChapterPlan(volumeId,defaultStageId=''){
 if(state.project.book_status==='complete')return toast('全书已完稿，请先解除完稿锁定');
 const current=currentNavigation(),target=authorCenterTarget;
 const here=()=>current()&&target===authorCenterTarget;
 try{
  await authorEnsureBlueprintReady();
  if(!here())return;
  if(authorBlueprintLocked()||authorBlueprintPromise||authorBlueprintConflict)return toast('请先完成当前规划的保存或合并');
  const vol=(authorBlueprint?.volumes||[]).find(v=>v.id===volumeId);
  if(!vol)return toast('未找到对应分卷');
  const nextNum=(vol.chapters?.length||0)+1;
  const number=authorPlanOrder(authorBlueprint.volumes).next;
  const newPlan={id:'plan_'+crypto.randomUUID().slice(0,12),title:`第 ${number} 章`,goal:'',pov:chapter()?.pov||'',hook:'',scenes:[]};
  if(!await authorApplyChapterPlan(volumeId,null,newPlan)||!here())return;
  let stageSaved=!defaultStageId;
  if(defaultStageId&&backendOnline){
   try{
    await authorJSON('/api/studio/outline/chapter-ext',{method:'POST',headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'},body:JSON.stringify({plan_id:newPlan.id,volume_id:volumeId,stage_id:defaultStageId})});
    if(!here())return;
    stageSaved=true;
    await authorEnsureOutlineMetaReady({force:true});
   }catch{stageSaved=false}
  }
  if(!here())return;
  const set=authorReadTreeCollapsedSet();set.add('volplan_open:'+volumeId);authorWriteTreeCollapsedSet(set);
  await authorOpenCenterTarget({kind:'chapter_plan',volumeId,planId:newPlan.id},{ensureOutline:false});
  toast(stageSaved?`已在「${vol.title}」新增第 ${nextNum} 条章纲`:'章纲已保存，阶段关联未确认，请在章纲中核对阶段');
 }catch(error){if(here())toast(`无法新建章纲：${error.message}`)}
}

function authorOutlineTreeHtml(prefix='ol'){
 const bp=authorBlueprint||{premise:state.project?.summary||'',genre:state.project?.genre||'',audience:'',tone:'',contract:'',outline:'',volumes:[]};
 const volumes=Array.isArray(bp.volumes)?bp.volumes:[];
 const locked=state.project.book_status==='complete';
 const masterActive=authorCenterTarget?.kind==='book_master';
 const masterHtml=`<div class="studio-outline-master-row">
  <button type="button" class="outline-select studio-outline-master-btn ${masterActive?'active':''}" data-outline-edit-master title="点击在中栏编辑全书总纲、梗概与创作约定">
   <span class="studio-ch-title">全书核心总纲</span>
  </button>
  ${locked?'':'<button type="button" class="studio-tree-mini-btn" data-outline-open-wizard title="打开 AI 故事立项与商业开书工坊" aria-label="故事立项工坊">🎯</button>'}
 </div>`;
 const planNumbers=authorPlanOrder(volumes).numbers;
 const catalog=authorVolumeIndex(volumes);
 const volumesHtml=volumes.length?volumes.map((v,vi)=>{
  const vKey=`${prefix}:vol:${v.id||vi}`;
  const vCollapsed=authorIsTreeCollapsed(vKey);
  const vChapters=Array.isArray(v.chapters)?v.chapters:[];
  const vStages=authorOutlineMeta.stages_by_volume?.[v.id]||[];
  const vSelected=authorCenterTarget?.kind==='volume'&&authorCenterTarget.id===v.id;
  return `<div class="studio-tree-branch studio-outline-vol-branch ${vCollapsed?'is-collapsed':''}" data-tree-branch="${esc(vKey)}">
   <div class="studio-tree-branch-head studio-volume-head ${vSelected?'is-volume-active':''}" data-volume-open="${esc(v.id)}" data-volume-title="${esc(v.title||`第 ${vi+1} 卷`)}" title="点击在中栏编辑本卷卷纲">
    <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(vKey)}" aria-expanded="${!vCollapsed}">${vCollapsed?'▸':'▾'}</button>
    <span class="studio-tree-branch-title" title="${esc(catalog.label(v.id)||v.title)}">${esc(catalog.label(v.id)||v.title)}</span>
    ${locked?'':`<span class="studio-tree-hover-tools"><button type="button" class="studio-tree-mini-btn" data-center-new-plan="${safeId(v.id)}" title="在本卷下新增章纲">＋</button></span>`}
   </div>
   <div class="studio-tree-children" ${vCollapsed?'hidden':''}>
    ${vStages.length?`<div class="studio-volplan-stage-strip">${vStages.map(st=>{
     const stActive=authorCenterTarget?.kind==='stage'&&authorCenterTarget.stageId===st.id;
     return `<button type="button" class="studio-volplan-stage-pill ${stActive?'active':''}" data-center-open-stage="${esc(st.id)}" data-center-vol="${esc(v.id)}" title="${esc(st.stage_name)}"><span class="studio-volplan-stage-name">${esc(st.stage_name)}</span></button>`;
    }).join('')}</div>`:''}
    ${vChapters.length?vChapters.map((pc,ci)=>{
     const linked=authorFindLinkedChapterForPlan(pc);
     const planNum=planNumbers.get(pc.id);
     const planDisplay=authorDisplayChapterTitle(pc.title,planNum);
     const activePlan=authorCenterTarget?.kind==='chapter_plan'&&authorCenterTarget.planId===pc.id;
     return `<div class="studio-outline-ch-row">
      <button type="button" class="outline-select studio-outline-ch-btn ${activePlan||(!authorCenterTarget&&linked&&linked.id===activeChapter)?'active':''}" data-outline-chapter-target="${linked?safeId(linked.id):''}" data-outline-vol="${safeId(v.id)}" data-outline-ch="${safeId(pc.id)}" title="${esc(planDisplay)}">
       <span class="studio-ch-title">${authorChapterTitleHtml(pc.title,planNum)}</span>
      </button>
      ${locked?'':`<span class="studio-tree-hover-tools"><button type="button" class="studio-tree-mini-btn" data-outline-edit-ch="${safeId(pc.id)}" data-outline-vol="${safeId(v.id)}" title="在中栏编辑本章细纲与分场">✎</button></span>`}
     </div>`;
    }).join(''):'<p class="studio-tree-subempty">本卷暂无章纲，点 ＋ 新增</p>'}
   </div>
  </div>`;
 }).join(''):`<div class="studio-tree-empty-box"><p>${authorEditorBlueprintRequest?'正在读取故事大纲…':'还没有分卷与章纲，点下方新增或用 AI 立项生成。'}</p></div>`;
 return `${masterHtml}<div class="studio-outline-tree-list" id="${prefix==='ol'?'authorOutlineTree':'authorAllOutlineTree'}">${volumesHtml}</div>`;
}

function authorIsPlaceholderStarterRecord(r){
 if(!r)return false;
 if(typeof MoyuStudioBookWizard!=='undefined'&&MoyuStudioBookWizard.isDefaultPlaceholderRecord?.(r))return true;
 return ['新人物','新地点'].includes(String(r.name||'').trim());
}

function authorClassifyWorldviewRecords(records){
 const master=[];
 const chars=[],factions=[],places=[],items=[];
 for(const r of (Array.isArray(records)?records:[])){
  const t=String(r.type||'其他').trim();
  const n=String(r.name||'').trim();
  const aliases=Array.isArray(r.aliases)?r.aliases.join(' '):'';
  const isMaster=/^(世界观|规则|体系|金手指|核心设定|总纲)$/.test(t)||/(世界观|总纲|立项档案|叙事铁律|核心铁律|金手指|续命账本|代价铁律)/.test(n)||aliases.includes('开书立项');
  if(isMaster)master.push(r);
  else if(/(人物|角色)/.test(t))chars.push(r);
  else if(/(势力|组织|阵营|门派|家族|机构)/.test(t))factions.push(r);
  else if(/(地点|场景|地图|疆域|秘境|世界)/.test(t))places.push(r);
  else items.push(r);
 }
 const sortRealFirst=arr=>arr.slice().sort((a,b)=>Number(authorIsPlaceholderStarterRecord(a))-Number(authorIsPlaceholderStarterRecord(b)));
 return {
  master:sortRealFirst(master),
  buckets:[
   {key:'chars',icon:'👤',label:'人物角色',defaultType:'人物',items:sortRealFirst(chars)},
   {key:'factions',icon:'🏛',label:'势力与组织',defaultType:'势力',items:sortRealFirst(factions)},
   {key:'places',icon:'🗺',label:'地点与场景',defaultType:'地点',items:sortRealFirst(places)},
   {key:'items',icon:'⚔️',label:'物品·功法·其他',defaultType:'物品',items:sortRealFirst(items)}
  ]
 };
}

function authorCollectActivePlotItems(){
 const stages=[['setup','埋设'],['develop','推进'],['payoff','回收']];
 const out=[];
 for(const [stage,stageLabel] of stages){
  const list=Array.isArray(state.plot?.[stage])?state.plot[stage]:[];
  list.forEach((raw,index)=>{
   const item=typeof raw==='string'?{id:'',stage,text:raw}:raw;
   if(!item||item.archived)return;
   const text=String(item.text||'').trim();
   if(!text)return;
   out.push({id:item.id||'',stage,stageLabel,index,text});
  });
 }
 return out;
}

function authorWorldviewRecordRowHtml(r,{rowClass='knowledge-select'}={}){
 const isPlaceholder=authorIsPlaceholderStarterRecord(r);
 const desc=String(r.description||'').replace(/\s+/g,' ').trim();
 const activeRec=authorCenterTarget?.kind==='record'&&authorCenterTarget.recordId===r.id;
 return `<div class="knowledge-item ${isPlaceholder?'is-placeholder':''}"><button type="button" class="${rowClass} ${activeRec?'active':''}" data-record="${safeId(r.id)}" title="${esc(r.name)}${desc?`：${esc(desc.slice(0,120))}`:''}"><strong>${esc(r.name)}${isPlaceholder?'<em class="studio-tree-placeholder-tag">示例</em>':''}</strong></button></div>`;
}

function authorCharactersTreeHtml(prefix='chars'){
 const {buckets}=authorClassifyWorldviewRecords(state.records);
 const charBucket=buckets.find(b=>b.key==='chars')||{items:[]};
 const items=charBucket.items||[];
 const key=`${prefix}:list`;
 const collapsed=authorIsTreeCollapsed(key);
 return `<div class="knowledge-group studio-tree-branch ${collapsed?'is-collapsed':''}" data-tree-branch="${esc(key)}">
  <div class="studio-tree-branch-head">
   <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(key)}" aria-expanded="${!collapsed}">${collapsed?'▸':'▾'}</button>
   <h3>全部角色 <span>${items.length}</span></h3>
   <button type="button" class="studio-tree-mini-btn studio-tree-add-btn" data-new-record-type="人物" title="新建人物角色卡" aria-label="新建人物角色卡">＋</button>
  </div>
  <div class="studio-tree-children" ${collapsed?'hidden':''}>
   ${items.length?items.map(r=>authorWorldviewRecordRowHtml(r,{rowClass:'character-select'})).join(''):`<p class="studio-tree-subempty">暂无角色，<button type="button" class="studio-inline-link" data-new-record-type="人物">点击新建角色</button></p>`}
  </div>
 </div>`;
}

function authorWorldviewTreeHtml(prefix='know',{includeChars=false}={}){
 const {master,buckets}=authorClassifyWorldviewRecords(state.records);
 const visibleBuckets=includeChars?buckets:buckets.filter(b=>b.key!=='chars');
 const plotItems=authorCollectActivePlotItems();
 const masterKey=`${prefix}:master`;
 const masterCollapsed=authorIsTreeCollapsed(masterKey);
 const masterHtml=`<div class="studio-tree-master knowledge-group ${masterCollapsed?'is-collapsed':''}" data-tree-branch="${esc(masterKey)}">
  <div class="studio-tree-master-head">
   <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(masterKey)}" aria-expanded="${!masterCollapsed}">${masterCollapsed?'▸':'▾'}</button>
   <span class="studio-tree-master-tag">总</span>
   <strong class="studio-tree-master-title">世界观与法则</strong>
   <span class="studio-tree-count">${master.length}</span>
   <button type="button" class="studio-tree-mini-btn" data-new-record-type="规则" title="新建世界观 / 核心法则 / 金手指卡" aria-label="新建世界观与法则">＋</button>
  </div>
  <div class="studio-tree-children studio-tree-master-list" ${masterCollapsed?'hidden':''}>
   ${master.length?master.map(authorWorldviewRecordRowHtml).join(''):`<p class="studio-tree-subempty">暂无世界观或法则卡，<button type="button" class="studio-inline-link" data-new-record-type="世界观">点击新建</button></p>`}
  </div>
 </div>`;
 const bucketsHtml=visibleBuckets.map(b=>{
  const key=`${prefix}:${b.key}`;
  const collapsed=authorIsTreeCollapsed(key);
  return `<div class="knowledge-group studio-tree-branch ${collapsed?'is-collapsed':''}" data-tree-branch="${esc(key)}">
   <div class="studio-tree-branch-head">
    <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(key)}" aria-expanded="${!collapsed}">${collapsed?'▸':'▾'}</button>
    <h3>${esc(b.label)} <span>${b.items.length}</span></h3>
    <button type="button" class="studio-tree-mini-btn studio-tree-add-btn" data-new-record-type="${esc(b.defaultType)}" title="新建${esc(b.label)}卡" aria-label="新建${esc(b.label)}卡">＋</button>
   </div>
   <div class="studio-tree-children" ${collapsed?'hidden':''}>
    ${b.items.length?b.items.map(authorWorldviewRecordRowHtml).join(''):`<p class="studio-tree-subempty">暂无${esc(b.label)}，点 ＋ 新建</p>`}
   </div>
  </div>`;
 }).join('');
 const plotKey=`${prefix}:plot`;
 const plotCollapsed=authorIsTreeCollapsed(plotKey);
 const plotHtml=`<div class="knowledge-group studio-tree-branch ${plotCollapsed?'is-collapsed':''}" data-tree-branch="${esc(plotKey)}">
  <div class="studio-tree-branch-head">
   <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(plotKey)}" aria-expanded="${!plotCollapsed}">${plotCollapsed?'▸':'▾'}</button>
   <h3>伏笔与暗线 <span>${plotItems.length}</span></h3>
   <button type="button" class="studio-tree-mini-btn studio-tree-add-btn" data-quick-plot-new title="新增一条伏笔或暗线" aria-label="新增伏笔">＋</button>
  </div>
  <div class="studio-tree-children" ${plotCollapsed?'hidden':''}>
   ${plotItems.length?plotItems.map(p=>`<div class="knowledge-item studio-plot-tree-item"><button type="button" class="knowledge-select studio-plot-tree-btn" data-quick-plot-stage="${esc(p.stage)}" data-quick-plot-index="${p.index}" title="${esc(p.text)}"><strong>${esc(p.text.slice(0,22))}${p.text.length>22?'…':''}</strong></button></div>`).join(''):'<p class="studio-tree-subempty">暂无伏笔，点 ＋ 新增</p>'}
  </div>
 </div>`;
 return `${masterHtml}${bucketsHtml}${plotHtml}`;
}

function authorAllTreeHtml(){
 const groups=authorOrderedChapterGroups();
 const bpVolumes=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const planChCount=bpVolumes.reduce((n,v)=>n+(Array.isArray(v.chapters)?v.chapters.length:0),0);
 const plotCount=authorCollectActivePlotItems().length;
 const sections=[
  {key:'all:outline',icon:'🧭',title:'大纲总分',badge:`${bpVolumes.length}卷·${planChCount}章`,body:authorOutlineTreeHtml('allol')},
  {key:'all:world',icon:'🌍',title:'世界观总分',badge:`${state.records.length}卡·${plotCount}伏笔`,body:authorWorldviewTreeHtml('allknow',{includeChars:true})},
  {key:'all:chapters',icon:'📖',title:'章节正文总分',badge:`${state.chapters.length}章`,body:authorChapterMasterCardHtml(groups)+groups.map(g=>{
   const key='allvol:'+authorChapterGroupKey(g);
   const collapsed=authorIsTreeCollapsed(key);
   return `<div class="studio-tree-branch ${collapsed?'is-collapsed':''}" data-tree-branch="${esc(key)}"><div class="studio-tree-branch-head"><button type="button" class="studio-tree-caret" data-tree-toggle="${esc(key)}" aria-expanded="${!collapsed}">${collapsed?'▸':'▾'}</button><span class="studio-tree-branch-title">${esc(g.label)}</span></div><div class="studio-tree-children" ${collapsed?'hidden':''}>${g.chapters.map(c=>{
    const chIdx=state.chapters.findIndex(item=>item.id===c.id);
    const chNum=chIdx>=0?chIdx+1:0;
    const shownTitle=authorDisplayChapterTitle(c.title,chNum);
    const chWords=chapterNetCharacters(c);
    return `<div class="chapter-item-row"><button class="chapter-select ${c.id===activeChapter?'active':''}" data-chapter="${safeId(c.id)}" data-chapter-count="${chWords}" title="${esc(shownTitle)}（${chWords} 字 · ${esc(c.status)}）"><span class="studio-ch-title">${authorChapterTitleHtml(c.title,chNum)}</span></button></div>`;
   }).join('')}</div></div>`;
  }).join('')}
 ];
 return sections.map(sec=>{
  const collapsed=authorIsTreeCollapsed(sec.key);
  return `<div class="studio-tree-super-root ${collapsed?'is-collapsed':''}" data-tree-branch="${esc(sec.key)}">
   <div class="studio-tree-super-head">
    <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(sec.key)}" aria-expanded="${!collapsed}">${collapsed?'▸':'▾'}</button>
    <span class="studio-tree-icon" aria-hidden="true">${sec.icon}</span>
    <strong class="studio-tree-super-title">${esc(sec.title)}</strong>
    <span class="studio-tree-count">${esc(sec.badge)}</span>
   </div>
   <div class="studio-tree-super-body" ${collapsed?'hidden':''}>${sec.body}</div>
  </div>`;
 }).join('');
}

function authorCreateTypedRecord(presetType='人物'){
 editRecord();
 const forms=document.querySelectorAll('.author-form');
 const form=forms[forms.length-1];
 const typeEl=form?.querySelector('#recordType');
 if(typeEl){
  typeEl.value=presetType;typeEl.defaultValue=typeEl.value;
  typeEl.dispatchEvent(new Event('input',{bubbles:true}));
 }
 form?.querySelector('#recordName')?.focus();
}

function authorQuickPlotModal(stage='setup',index=null){
 const stages=[['setup','埋下线索'],['develop','推进中'],['payoff','已回收']];
 const existing=(index!==null&&Array.isArray(state.plot?.[stage]))?state.plot[stage][index]:null;
 const item=existing?(typeof existing==='string'?{id:'',stage,text:existing}:existing):null;
 authorForm(item?'编辑伏笔与暗线':'新增伏笔与暗线',`
  <label>当前阶段<select id="quickPlotStage">${stages.map(([k,l])=>`<option value="${k}" ${(item?.stage||stage)===k?'selected':''}>${l}</option>`).join('')}</select></label>
  <label>伏笔内容与回收设想<textarea id="quickPlotText" rows="4" maxlength="10000" required placeholder="记录伏笔埋点、异常痕迹以及预期反转回收方向">${escTextarea(item?.text||'')}</textarea></label>
 `,async w=>{
  const nextStage=w.querySelector('#quickPlotStage').value||'setup';
  const text=w.querySelector('#quickPlotText').value.trim();
  if(!text)throw new Error('请填写伏笔内容');
  const notice=await savePlotDraft(item,stage,index,nextStage,text);
  if(view==='editor'&&typeof authorRefreshWorkbenchLibrary==='function')authorRefreshWorkbenchLibrary({keepScroll:true});
  else render();
  toast(notice||'伏笔与暗线已保存');
 },'保存伏笔');
}

function authorWorkbenchLibrary(){
 const groups=authorOrderedChapterGroups();
 const tabs=[
  ['chapters','workbenchChaptersTab','workbenchChapters','章节'],
  ['outline','workbenchOutlineTab','workbenchOutline','大纲'],
  ['characters','workbenchCharactersTab','workbenchCharacters','角色'],
  ['knowledge','workbenchKnowledgeTab','workbenchKnowledge','综合设定']
 ];
 if(!tabs.some(([k])=>k===authorWorkbenchLibraryTab))authorSelectLibraryTab('chapters');
 const locked=state.project.book_status==='complete';
 return `<aside class="chapter-sidebar workbench-library" aria-label="章节与设定目录" data-project-id="${esc(requestedProject)}" data-branch-id="${esc(state.branch_id||'main')}">
 <div class="workbench-library-head">
  <div class="studio-lib-head-title"><strong>创作目录</strong></div>
  <div class="studio-lib-head-actions">
   <button type="button" class="icon-btn" data-library-collapse-toggle title="一键折叠或展开全部分支" aria-label="一键折叠或展开全部分支">⇅</button>
   ${locked?'':'<button class="icon-btn" data-action="newChapter" title="新建章节" aria-label="新建章节">＋</button>'}
  </div>
 </div>
 <div class="workbench-library-tabs" role="tablist" aria-label="目录切换">
  ${tabs.map(([key,tabId,panelId,label])=>`<button type="button" role="tab" id="${tabId}" aria-controls="${panelId}" aria-selected="${authorWorkbenchLibraryTab===key}" data-library-tab="${key}">${label}</button>`).join('')}
 </div>
 <input class="workbench-filter" id="workbenchFilter" type="search" aria-label="筛选章节、大纲、角色或综合设定" placeholder="搜索章节、大纲、角色、设定">
 <section id="workbenchChapters" role="tabpanel" aria-labelledby="workbenchChaptersTab" ${authorWorkbenchLibraryTab==='chapters'?'':'hidden'}>
  ${authorChapterMasterCardHtml(groups)}
  <div id="authorChapterTree">${authorChapterList()}</div>
  <button class="workbench-link" type="button" data-studio-recycle-bin>🗑 回收站与恢复</button>
 </section>
 <section id="workbenchOutline" role="tabpanel" aria-labelledby="workbenchOutlineTab" ${authorWorkbenchLibraryTab==='outline'?'':'hidden'}>
  ${authorOutlineTreeHtml('ol')}
  <div class="studio-tree-footer-links">
   ${locked?'':'<button class="workbench-link studio-outline-roll-btn" type="button" data-outline-roll-chapters title="紧承最新已写正文与设定，滚动顺延生成下 3–5 章可执行章纲">✨ 顺延生成下 3 章章纲</button>'}
   ${locked?'':'<button class="workbench-link" type="button" data-outline-add-volume>＋ 新增分卷大纲</button>'}
   ${locked?'':'<button class="workbench-link" type="button" data-action="materializePlan">⚡ 同步卷章到正文目录</button>'}
   <button class="workbench-link" type="button" data-workbench-view="blueprint">↗ 打开完整故事规划页</button>
  </div>
 </section>
 <section id="workbenchCharacters" role="tabpanel" aria-labelledby="workbenchCharactersTab" ${authorWorkbenchLibraryTab==='characters'?'':'hidden'}>
  ${authorCharactersTreeHtml('chars')}
  <div class="studio-tree-footer-links">
   <button class="workbench-link" type="button" data-new-record-type="人物">＋ 新建角色</button>
   <button class="workbench-link" type="button" data-workbench-view="world">↗ 打开完整设定库</button>
  </div>
 </section>
 <section id="workbenchKnowledge" role="tabpanel" aria-labelledby="workbenchKnowledgeTab" ${authorWorkbenchLibraryTab==='knowledge'?'':'hidden'}>
  ${authorWorldviewTreeHtml('know',{includeChars:false})}
  <div class="studio-tree-footer-links">
   <button class="workbench-link" type="button" data-action="newRecord">＋ 新建设定</button>
   <button class="workbench-link" type="button" data-workbench-view="world">↗ 打开完整设定库</button>
  </div>
 </section>
 <p class="workbench-filter-empty" hidden>没有匹配的章节、大纲、角色或设定。</p></aside>`;
}

function authorRestoreChapterNavigation(scroll=0){
 const library=document.querySelector('.workbench-library');
 if(!library)return;
 library.scrollTop=scroll;
 // 作者正在翻阅筛选结果时，刷新作品和大纲都不应再将目录拉回当前章。
 const filter=library.querySelector('#workbenchFilter');
 if(filter?.value||filter===document.activeElement)return;
 const selected=library.querySelector('.chapter-select.active');
 if(!selected?.getClientRects().length)return;
 const bounds=library.getBoundingClientRect(),item=selected.getBoundingClientRect();
 const top=bounds.top+library.clientTop,bottom=top+library.clientHeight;
 if(item.top<top)library.scrollTop+=item.top-top;
 else if(item.bottom>bottom)library.scrollTop+=Math.min(item.bottom-bottom,item.top-top);
}

function authorRefreshWorkbenchLibrary({keepScroll=true,restoreActive=false}={}){
 const library=document.querySelector('.workbench-library');if(view!=='editor'||!library)return false;
 authorRefreshVolumeSelector();
 // 切书、换分支或章节已删除时必须马上同步，不能再操作旧条目。
 if(authorDeferControlRefresh(library,()=>authorRefreshWorkbenchLibrary({keepScroll,restoreActive}),button=>{
  if(library.dataset.projectId!==requestedProject||library.dataset.branchId!==(state.branch_id||'main'))return false;
  const id=button.dataset.chapter;
  return !id||state.chapters.some(chapter=>chapter.id===id);
 }))return true;
 const sameBook=library.dataset.projectId===requestedProject&&library.dataset.branchId===(state.branch_id||'main');
 const scroll=sameBook&&keepScroll?library.scrollTop:0;
 const template=document.createElement('template');
 template.innerHTML=authorWorkbenchLibrary();
 const fresh=template.content.querySelector('.workbench-library');
 if(!fresh)return false;
 library.dataset.projectId=fresh.dataset.projectId||'';
 library.dataset.branchId=fresh.dataset.branchId||'';
 // 只替换变化的分区。保留搜索框本身，才能保住焦点、选区和还没选好字的输入法。
 const children=[...fresh.children];
 if(sameBook&&children.length===library.children.length){
  children.forEach((child,index)=>{
   const old=library.children[index];
   // 大纲回来后，未归卷的组头会多一个「归卷」按钮。正文链接本身还可以继续使用。
   if(old.id==='workbenchChapters'&&child.id===old.id){
    const heads=child.querySelectorAll('[data-volume-open]');
    old.querySelectorAll('[data-volume-open]').forEach((head,n)=>{
     const next=heads[n];
     if(next&&head.dataset.volumeOpen===next.dataset.volumeOpen&&!head.isEqualNode(next)){
      head.replaceWith(next.cloneNode(true));
     }
    });
   }
   if(!old.isEqualNode(child))old.replaceWith(child);
  });
 }else library.replaceChildren(...children);
 authorBindWorkbenchLibraryOnly(library);
 const filterInput=library.querySelector('#workbenchFilter');
 if(filterInput?.value)filterInput.dispatchEvent(new Event('input'));
 if(restoreActive)authorRestoreChapterNavigation(scroll);
 else if(keepScroll)library.scrollTop=scroll;
 return true;
}

function authorLibraryPanelSelector(tab){
 return ({chapters:'#workbenchChapters',outline:'#workbenchOutline',characters:'#workbenchCharacters',knowledge:'#workbenchKnowledge',all:'#workbenchAllTree'})[tab]||'#workbenchChapters';
}

let authorWorkbenchActionSeq=0;
function authorBeginWorkbenchAction(){
 const seq=++authorWorkbenchActionSeq,here=currentNavigation(),readable=authorReadStillCurrent();
 const target=authorCenterTarget,tab=authorWorkbenchLibraryTab;
 return ()=>seq===authorWorkbenchActionSeq&&here()&&readable()&&
  target===authorCenterTarget&&tab===authorWorkbenchLibraryTab;
}

// 左侧目录和右侧档案共用同一次跳转判断。等总纲保存时，作者可能已换页或打开别的详情。
async function authorOpenWorkbenchView(next){
 const current=authorBeginWorkbenchAction();
 if(authorBlueprintDirty&&!await authorSaveBlueprint())return;
 if(current()&&setWorkspaceView(next))render();
}

function authorBindWorkbenchLibraryOnly(library){
 if(!library)return;
 authorBindRecordKnowledgeLinks(library);
 library.querySelectorAll('[data-chapter]').forEach(button=>button.onclick=()=>{
  openWorkspaceChapter(button.dataset.chapter);
  render();
 });
 library.querySelectorAll('[data-volplan-toggle]').forEach(head=>{
  const toggle=e=>{
   if(e.target?.closest?.('[data-center-new-plan]'))return;
   e.stopPropagation();
   const vid=head.dataset.volplanToggle;
   const open=authorToggleVolumePlanSubtree(vid);
   const box=head.closest('[data-volplan-box]');
   if(box){
    box.classList.toggle('is-open',open);
    head.setAttribute('aria-expanded',String(open));
    const caret=head.querySelector('.studio-tree-caret');if(caret)caret.textContent=open?'▾':'▸';
    const body=box.querySelector('.studio-volplan-body');if(body)body.hidden=!open;
   }
  };
  head.onclick=toggle;
  head.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle(e)}};
 });
 library.querySelectorAll('[data-center-open-stage]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  void authorOpenCenterTarget({kind:'stage',volumeId:btn.dataset.centerVol,stageId:btn.dataset.centerOpenStage});
 });
 library.querySelectorAll('[data-center-open-plan]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  void authorOpenCenterTarget({kind:'chapter_plan',volumeId:btn.dataset.centerVol,planId:btn.dataset.centerOpenPlan});
 });
 library.querySelectorAll('[data-center-new-plan]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  void authorCreateAndOpenChapterPlan(btn.dataset.centerNewPlan);
 });
 library.querySelectorAll('[data-volume-add-ch]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();void authorCreateChapterInVolume(btn.dataset.volumeAddCh);
 });
 library.querySelectorAll('[data-volume-adopt-ungrouped]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  const ungroupedIds=state.chapters.filter(c=>!c.volume_id&&!c.volume_title).map(c=>c.id);
  if(ungroupedIds.length)void authorAssignChaptersToVolume(ungroupedIds,btn.dataset.volumeAdoptUngrouped,{autoSort:true});
 });
 library.querySelectorAll('[data-volume-open]').forEach(head=>head.onclick=e=>{
  if(e.target?.closest?.('[data-tree-toggle],[data-volume-add-ch],[data-volume-adopt-ungrouped],[data-outline-edit-vol],[data-center-new-plan]'))return;
  void authorOpenVolumeInCenter(head.dataset.volumeOpen,head.dataset.volumeTitle||'');
 });
 library.querySelectorAll('[data-record]').forEach(button=>button.onclick=()=>authorOpenCenterTarget({kind:'record',recordId:button.dataset.record},{ensureOutline:false}));
 library.querySelectorAll('[data-action]').forEach(button=>button.onclick=()=>actions[button.dataset.action]?.(button));
 library.querySelectorAll('[data-workbench-view]').forEach(button=>button.onclick=()=>authorOpenWorkbenchView(button.dataset.workbenchView));
 library.querySelectorAll('[data-chapter-move]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorMoveChapterOrder(btn.dataset.chapterMove,Number(btn.dataset.dir));
 });
 library.querySelectorAll('[data-chapter-delete]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorDeleteChapterToRecycle(btn.dataset.chapterDelete);
 });
 library.querySelectorAll('[data-studio-recycle-bin]').forEach(btn=>btn.onclick=()=>authorOpenRecycleBinModal());
 library.querySelectorAll('[data-studio-sort-chapters]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorAutoSortChaptersByNumber();
 });
 library.querySelectorAll('[data-tree-toggle]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  const key=btn.dataset.treeToggle;
  const collapsed=authorToggleTreeCollapsed(key);
  const branch=btn.closest('[data-tree-branch]');
  if(branch){
   branch.classList.toggle('is-collapsed',collapsed);
   btn.setAttribute('aria-expanded',String(!collapsed));
   btn.textContent=collapsed?'▸':'▾';
   const child=[...branch.children].find(el=>el.matches('.studio-tree-children,.studio-tree-master-body,.studio-tree-super-body'));
   if(child)child.hidden=collapsed;
  }
 });
 const collapse=library.querySelector('[data-library-collapse-toggle]');
 if(collapse)collapse.onclick=()=>{
  const panel=library.querySelector(authorLibraryPanelSelector(authorWorkbenchLibraryTab));
  if(!panel)return;
  const branches=[...panel.querySelectorAll('[data-tree-branch]')];
  if(!branches.length)return;
  const anyExpanded=branches.some(b=>!b.classList.contains('is-collapsed'));
  const set=authorReadTreeCollapsedSet();
  branches.forEach(b=>{
   const key=b.dataset.treeBranch;
   authorRecordTreeToggle(key);
   if(anyExpanded)set.add(key);else set.delete(key);
   b.classList.toggle('is-collapsed',anyExpanded);
   const caret=b.querySelector(`:scope > div > [data-tree-toggle="${CSS.escape(key)}"]`);
   if(caret){caret.setAttribute('aria-expanded',String(!anyExpanded));caret.textContent=anyExpanded?'▸':'▾'}
   const child=[...b.children].find(el=>el.matches('.studio-tree-children,.studio-tree-master-body,.studio-tree-super-body'));
   if(child)child.hidden=anyExpanded;
  });
  authorWriteTreeCollapsedSet(set);
 };
 library.querySelectorAll('[data-outline-edit-master]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();void authorOpenCenterTarget({kind:'book_master'});
 });
 library.querySelectorAll('[data-outline-open-wizard]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  const hasVol=Array.isArray(authorBlueprint?.volumes)&&authorBlueprint.volumes.length>0;
  authorOpenBookWizard({mode:hasVol?'extend':'new'});
 });
 // 读回规划时目录本身可能重绘。按原页面与最后一次点击判断，避免重绘后误开或漏开。
 function bindOutlineAction(selector,open){
  library.querySelectorAll(selector).forEach(btn=>btn.onclick=async e=>{
   e.stopPropagation();
   const current=authorBeginWorkbenchAction();
   try{if(!await authorEnsureBlueprintReady())return}
   catch(error){if(current())toast(error.message);return}
   if(current()&&state.project.book_status!=='complete')open();
  });
 }
 bindOutlineAction('[data-outline-roll-chapters]',()=>authorOpenRollingOutlineModal());
 bindOutlineAction('[data-outline-add-volume]',()=>authorVolumeForm());
 library.querySelectorAll('[data-outline-edit-vol]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  void authorOpenVolumeInCenter(btn.dataset.outlineEditVol);
 });
 library.querySelectorAll('[data-outline-add-ch]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();void authorCreateAndOpenChapterPlan(btn.dataset.outlineAddCh);
 });
 library.querySelectorAll('[data-outline-edit-ch]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  void authorOpenCenterTarget({kind:'chapter_plan',volumeId:btn.dataset.outlineVol,planId:btn.dataset.outlineEditCh});
 });
 library.querySelectorAll('[data-outline-add-scene]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();
  authorSceneForm(btn.dataset.outlineVol,btn.dataset.outlineAddScene);
 });
 library.querySelectorAll('[data-outline-edit-scene]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();
  authorSceneForm(btn.dataset.outlineVol,btn.dataset.outlineCh,btn.dataset.outlineEditScene);
 });
 library.querySelectorAll('[data-outline-chapter-target]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  void authorOpenCenterTarget({kind:'chapter_plan',volumeId:btn.dataset.outlineVol,planId:btn.dataset.outlineCh});
 });
 library.querySelectorAll('[data-new-record-type]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorCreateTypedRecord(btn.dataset.newRecordType||'人物');
 });
 library.querySelectorAll('[data-quick-plot-new]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorQuickPlotModal('setup',null);
 });
 library.querySelectorAll('[data-quick-plot-stage]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorQuickPlotModal(btn.dataset.quickPlotStage,Number(btn.dataset.quickPlotIndex));
 });
 library.querySelectorAll('[data-library-tab]').forEach(button=>button.onclick=()=>{
  authorSelectLibraryTab(button.dataset.libraryTab);
  library.querySelectorAll('[data-library-tab]').forEach(tab=>tab.setAttribute('aria-selected',String(tab===button)));
  ['chapters','outline','characters','knowledge','all'].forEach(key=>{
   const panel=library.querySelector(authorLibraryPanelSelector(key));
   if(panel)panel.hidden=authorWorkbenchLibraryTab!==key;
  });
  library.querySelector('#workbenchFilter')?.dispatchEvent(new Event('input'));
 });
 const filter=library.querySelector('#workbenchFilter');
 if(filter)filter.oninput=()=>{
  const term=filter.value.trim().toLocaleLowerCase();
  const panel=library.querySelector(authorLibraryPanelSelector(authorWorkbenchLibraryTab));
  if(!panel)return;
  const leaves=[...panel.querySelectorAll('.chapter-select,.character-select,.knowledge-select,.outline-select')];
  leaves.forEach(button=>{
   const hit=!term||button.textContent.toLocaleLowerCase().includes(term);
   button.hidden=!hit;
   const row=button.closest('.chapter-item-row,.knowledge-item,.studio-outline-ch-row');
   if(row&&row!==button)row.hidden=!hit;
  });
  panel.querySelectorAll('.studio-tree-subbranch').forEach(sub=>{
   const hasHit=[...sub.querySelectorAll('.outline-select')].some(b=>!b.hidden);
   sub.hidden=!!term&&!hasHit;
   if(term&&hasHit){
    const kids=sub.querySelector(':scope > .studio-tree-children');
    if(kids)kids.hidden=false;
   }
  });
  panel.querySelectorAll('.chapter-group,.knowledge-group,.studio-outline-vol-branch').forEach(group=>{
   if(group.classList.contains('studio-tree-master'))return;
   const hasHit=[...group.querySelectorAll('.chapter-select,.character-select,.knowledge-select,.outline-select')].some(b=>!b.hidden);
   group.hidden=!!term&&!hasHit;
   if(term&&hasHit){
    const kids=group.querySelector(':scope > .studio-tree-children');
    if(kids)kids.hidden=false;
   }else if(!term){
    const key=group.dataset.treeBranch;
    const kids=group.querySelector(':scope > .studio-tree-children');
    if(key&&kids)kids.hidden=authorIsTreeCollapsed(key);
   }
  });
  panel.querySelectorAll('.studio-tree-master,.studio-tree-super-root').forEach(root=>{
   const hasHit=[...root.querySelectorAll('.chapter-select,.character-select,.knowledge-select,.outline-select')].some(b=>!b.hidden);
   if(term){
    root.hidden=!hasHit;
    const body=[...root.children].find(el=>el.matches('.studio-tree-children,.studio-tree-master-body,.studio-tree-super-body'));
    if(body&&hasHit)body.hidden=false;
   }else{
    root.hidden=false;
    const key=root.dataset.treeBranch;
    const body=[...root.children].find(el=>el.matches('.studio-tree-children,.studio-tree-master-body,.studio-tree-super-body'));
    if(key&&body)body.hidden=authorIsTreeCollapsed(key);
   }
  });
  const emptyEl=library.querySelector('.workbench-filter-empty');
  if(emptyEl)emptyEl.hidden=!term||leaves.some(b=>!b.hidden);
 };
}

function authorBindRecordKnowledgeLinks(host){
 if(!host)return;
 if(typeof bindRecordKnowledgeLinks==='function'){bindRecordKnowledgeLinks(host);return}
 host.querySelectorAll('[data-record-knowledge]').forEach(button=>button.onclick=()=>{
  if(typeof showRecordKnowledge==='function')showRecordKnowledge(button.dataset.recordKnowledge);
 });
}
