'use strict';

// 章序与建章。

function authorDetectChapterOrderIssue(groups=authorOrderedChapterGroups()){
 for(const g of groups){
  if(g.chapters.length<2)continue;
  let prevNum=null;
  for(const c of g.chapters){
   const n=authorExtractChapterOrderNum(c.title);
   if(n!==null){
    if(prevNum!==null&&n<prevNum)return true;
    prevNum=n;
   }
  }
 }
 return false;
}

async function authorAutoSortChaptersByNumber(){
 if(state.project.book_status==='complete')return toast('全书已完稿，请先解除完稿锁定');
 const groups=authorOrderedChapterGroups();
 const bpVolumes=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const planOrder=new Map();
 bpVolumes.forEach((v,vi)=>{
  (v.chapters||[]).forEach((pc,ci)=>{
   if(pc?.id)planOrder.set(pc.id,vi*10000+ci);
   if(pc?.chapter_id)planOrder.set(pc.chapter_id,vi*10000+ci);
  });
 });
 const origIdx=new Map(state.chapters.map((c,i)=>[c.id,i]));
 const reordered=[];
 for(const g of groups){
  const sorted=g.chapters.slice().sort((a,b)=>{
   const na=authorExtractChapterOrderNum(a.title);
   const nb=authorExtractChapterOrderNum(b.title);
   if(na!==null&&nb!==null&&na!==nb)return na-nb;
   const pa=planOrder.get(a.plan_id)??planOrder.get(a.id)??999999;
   const pb=planOrder.get(b.plan_id)??planOrder.get(b.id)??999999;
   if(pa!==pb)return pa-pb;
   return (origIdx.get(a.id)||0)-(origIdx.get(b.id)||0);
  });
  reordered.push(...sorted.map(c=>c.id));
 }
 try{
  if(backendOnline){
   await durableOperation('/api/studio/chapters/reorder','POST',{chapter_ids:reordered});
   render();toast('已按分卷与章号理顺章节顺序');return;
  }
  reorderDraftChapters(reordered);
  render();toast('已按分卷与章号理顺章节顺序');
 }catch(error){toast(`理顺章序失败：${error.message}`)}
}

function authorBookProgress(totalWords){
 const goal=Number(state.project?.goal??50000);
 const pct=goal>0?Math.min(100,Math.round(totalWords/goal*100)):0;
 return {text:`${totalWords.toLocaleString()}${goal>0?' / '+goal.toLocaleString():''} 字`,
  label:goal>0?pct+'%':'未设目标',goal,pct};
}

function authorChapterMasterCardHtml(groups=authorOrderedChapterGroups()){
 const {text,label,goal,pct}=authorBookProgress(words());
 const totalCh=state.chapters.length;
 const doneCh=state.chapters.filter(c=>c.status==='完成').length;
 const namedVols=groups.filter(g=>!g.isUngrouped).length;
 const hasOrderIssue=authorDetectChapterOrderIssue(groups)&&state.project.book_status!=='complete';
 const collapsed=authorIsTreeCollapsed('ch:master');
 return `<div class="studio-tree-master ${collapsed?'is-collapsed':''}" data-tree-branch="ch:master">
  <div class="studio-tree-master-head">
   <button type="button" class="studio-tree-caret" data-tree-toggle="ch:master" aria-expanded="${!collapsed}" title="${collapsed?'展开正文总览':'折叠正文总览'}">${collapsed?'▸':'▾'}</button>
   <span class="studio-tree-master-tag">总</span>
   <strong class="studio-tree-master-title">全书进度</strong>
   <span class="studio-tree-count">${totalCh} 章</span>
  </div>
  <div class="studio-tree-master-body" ${collapsed?'hidden':''}>
   <div class="studio-tree-progress-row"><span>${text}</span><strong>${label}</strong></div>
   ${goal>0?`<div class="studio-tree-progress-bar" role="progressbar" aria-label="全书目标进度" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>`:''}
   <div class="studio-tree-master-meta"><span>${namedVols?`${namedVols} 卷 · `:''}<span data-completed-chapters>${doneCh}</span>/${totalCh} 已完稿</span>${hasOrderIssue?'<button type="button" class="studio-tree-pill-btn is-warn" data-studio-sort-chapters title="检测到章号顺序倒挂，点击按章号自动理顺">⇅ 理顺章序</button>':''}</div>
  </div>
 </div>`;
}

function authorChapterList(){
 const groups=authorOrderedChapterGroups();
 const total=state.chapters.length;
 const locked=state.project.book_status==='complete';
 const trashIcon=authorTreeSvgIcon('trash');
 const bpVolumes=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const catalog=authorVolumeIndex(bpVolumes);
 const defaultTargetVol=bpVolumes[0]?{volumeId:bpVolumes[0].id,title:catalog.label(bpVolumes[0].id)}:null;
 return groups.map(g=>{
  const volKey=authorChapterGroupKey(g);
  const collapseKey='vol:'+volKey;
  const rawCollapsed=authorIsTreeCollapsed(collapseKey);
  const collapsed=rawCollapsed&&!(groups.length===1&&g.chapters.some(c=>c.id===activeChapter)&&!authorTreeUserToggled?.has?.(collapseKey));
  const isUngrouped=g.isUngrouped;
  const volumeAction=isUngrouped?'点击整理未归卷章节':'点击编辑本卷卷纲';
  const volSelected=authorCenterTarget?.kind==='volume'&&authorCenterTarget.id===volKey;
  const icon=authorTreeSvgIcon(isUngrouped?'folder':'volume');
  const headAction=!locked&&catalog.label(g.volumeId)
   ?`<button type="button" class="studio-tree-mini-btn studio-vol-add-ch" data-volume-add-ch="${esc(g.volumeId)}" title="在本卷下新建章节" aria-label="在本卷下新建章节">＋</button>`
   :(!locked&&isUngrouped&&defaultTargetVol
    ?`<button type="button" class="studio-tree-pill-btn studio-vol-quick-adopt" data-volume-adopt-ungrouped="${esc(defaultTargetVol.volumeId)}" title="将未归卷章节一键归入「${esc(defaultTargetVol.title)}」">归卷</button>`
    :'');
  return `<div class="chapter-group studio-tree-branch ${collapsed?'is-collapsed':''}" data-tree-branch="${esc(collapseKey)}"><div class="studio-tree-branch-head studio-volume-head ${volSelected?'is-volume-active':''}" data-volume-open="${esc(volKey)}" data-volume-title="${esc(g.title)}" data-volume-count="${g.words}" data-volume-action="${volumeAction}" title="${volumeAction} · ${g.words.toLocaleString()} 字" ><button type="button" class="studio-tree-caret" data-tree-toggle="${esc(collapseKey)}" aria-expanded="${!collapsed}" title="${collapsed?'展开此卷':'折叠此卷'}">${collapsed?'▸':'▾'}</button><h3>${esc(g.label)}</h3>${headAction}</div><div class="studio-tree-children" ${collapsed?'hidden':''}>${g.chapters.length?g.chapters.map(c=>{
   const idx=state.chapters.findIndex(item=>item.id===c.id);
   const chNum=idx>=0?idx+1:0;
   const shownTitle=authorDisplayChapterTitle(c.title,chNum);
   const chWords=chapterNetCharacters(c);
   const tools=locked?'':`<span class="chapter-row-tools"><button type="button" class="icon-btn chapter-mini-btn" data-chapter-move="${safeId(c.id)}" data-dir="-1" title="上移章节" aria-label="上移章节" ${idx<=0?'disabled':''}>↑</button><button type="button" class="icon-btn chapter-mini-btn" data-chapter-move="${safeId(c.id)}" data-dir="1" title="下移章节" aria-label="下移章节" ${idx>=total-1?'disabled':''}>↓</button><button type="button" class="icon-btn chapter-mini-btn danger-btn" data-chapter-delete="${safeId(c.id)}" title="${total<=1?'至少保留一章':'移入回收站'}" aria-label="删除章节" ${total<=1?'disabled':''}>${trashIcon}</button></span>`;
   return `<div class="chapter-item-row"><button class="chapter-select ${!authorCenterTarget&&c.id===activeChapter?'active':''}" data-chapter="${safeId(c.id)}" data-chapter-count="${chWords}" title="${esc(shownTitle)}（${chWords} 字 · ${esc(c.status)}）"><span class="studio-ch-title">${authorChapterTitleHtml(c.title,chNum)}</span></button>${tools}</div>`;
  }).join(''):'<p class="studio-tree-subempty">本卷暂无章节，点 ＋ 新增</p>'}</div></div>`;
 }).join('');
}

async function authorAssignChaptersToVolume(chapterIds,volumeId,{silent=false,autoSort=false,guard=null,fromUngrouped=false}={}){
 if(state.project.book_status==='complete')return toast('全书已完稿，请先解除完稿锁定');
 const ids=(Array.isArray(chapterIds)?chapterIds:[chapterIds]).map(x=>String(x||'').trim()).filter(Boolean);
 if(!ids.length)return false;
 const scope=currentWorkspace();
 const targetVolId=String(volumeId||'').trim();
 const targetVol=(Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[]).find(v=>v.id===targetVolId)||null;
 try{
  if(backendOnline){
   const prior=new Map(state.chapters.map(item=>[item.id,item.volume_id||'']));
   const expected=Object.fromEntries(ids.map(id=>[id,fromUngrouped?'':prior.get(id)]));
   // 新建卷的规划可能仍在写入。等目标卷保存后再发调卷请求，保留打开时的原卷。
   if(targetVol&&!authorBlueprintBase?.volumes?.some(v=>v.id===targetVolId)&&
      (authorBlueprintDirty||authorBlueprintPromise)&&!await authorSaveBlueprint())
    throw new Error('请先保存分卷规划');
   if(!isCurrentWorkspace(scope)||guard&&!guard())return false;
   await durableOperation('/api/studio/chapters/assign-volume','POST',
    {chapter_ids:ids,volume_id:targetVolId,expected_volume_ids:expected},guard);
   if(!isCurrentWorkspace(scope)||guard&&!guard())return false;
   const assigned=new Map(state.chapters.map(item=>[item.id,item.volume_id||'']));
   if(ids.some(id=>assigned.get(id)!==targetVolId))throw new Error('未能确认章节归属，请刷新后核对');
  }else{
   for(const cid of ids){
    const item=state.chapters.find(ch=>ch.id===cid);
    if(item){item.volume_id=targetVolId;item.volume_title=targetVol?.title||''}
   }
   save();
  }
  if(autoSort&&authorDetectChapterOrderIssue()){
   await authorAutoSortChaptersByNumber();
   return true;
  }
  render();
  if(!silent){
   toast(targetVol?`已归入「${targetVol.title}」`:'已取消分卷归属');
  }
  return true;
 }catch(error){
  if(!silent&&isCurrentWorkspace(scope))toast(`归属分卷失败：${error.message}`);
  return false;
 }
}

// 规划常在正文之后返回。只更新这一行，保留正文、输入法和已经展开的任务面板。
function authorRefreshVolumeSelector(){
 const plan=document.querySelector('.chapter-plan'),c=chapter();
 if(!plan||!c)return;
 const old=plan.querySelector('.studio-plan-volume-row');
 const volumes=authorBlueprint?.volumes;
 if(!volumes?.length||state.project.book_status==='complete'){old?.remove();return}
 const index=authorVolumeIndex(volumes),id=index.resolve(c);
 const selected=index.label(id)?id:'';
 const placeholder=!selected&&(c.volume_title||c.volume_id)?'请核对分卷':'未归卷';
 const row=document.createElement('div');
 row.className='studio-plan-volume-row';
 row.innerHTML=`<label><span>所属分卷</span><select id="chapterVolumeSelect" aria-label="所属分卷"><option value="">${placeholder}</option>${index.options(selected)}</select></label>${selected?'<button type="button" class="ghost-btn" data-open-current-volume>查看本卷卷纲 ↗</button>':''}`;
 row.dataset.chapterId=c.id;
 if(old?.isEqualNode(row))return;
 if(old&&authorDeferControlRefresh(old,authorRefreshVolumeSelector,()=>old.dataset.chapterId===c.id))return;
 const select=row.querySelector('select');
 select.onchange=async()=>{
  if(!row.isConnected||activeChapter!==c.id)return;
  select.disabled=true;
  try{
   if(!await authorAssignChaptersToVolume([c.id],select.value))select.value=selected;
  }finally{select.disabled=false}
 };
 const viewButton=row.querySelector('[data-open-current-volume]');
 if(viewButton)viewButton.onclick=()=>{
  if(row.isConnected&&activeChapter===c.id)void authorOpenVolumeInCenter(selected,index.label(selected));
 };
 if(old)old.replaceWith(row);else plan.querySelector('summary')?.after(row);
}


function authorResolveTargetVolumeForNewChapter(explicitVolumeId=null){
 const explicit=String(explicitVolumeId||'').trim();
 if(explicit)return explicit;
 if(authorSelectedVolumeId)return authorSelectedVolumeId==='__ungrouped__'||String(authorSelectedVolumeId).startsWith('title:')?'':authorSelectedVolumeId;
 const cur=chapter();
 if(cur){
  const catalog=authorVolumeIndex(),id=catalog.resolve(cur);
  return !authorBlueprintVersion||catalog.label(id)?id:'';
 }
 const groups=authorOrderedChapterGroups();
 const namedGroups=groups.filter(g=>g.volumeId);
 if(namedGroups.length)return namedGroups[namedGroups.length-1].volumeId;
 return '';
}

async function authorCreateChapterInVolume(explicitVolumeId=null){
 if(editorCompositionBlocksNavigation())return false;
 if(state.project.book_status==='complete')return toast('全书已完稿，请先在终稿检查中恢复写作');
 const targetVolId=authorResolveTargetVolumeForNewChapter(explicitVolumeId);
 const targetVol=targetVolId?(authorBlueprint?.volumes||[]).find(v=>v.id===targetVolId):null;
 if(targetVolId&&authorBlueprintVersion&&!targetVol)return toast('目标分卷已变化，请先核对分卷再新建章节');
 const cur=chapter();
 const c={
  id:crypto.randomUUID(),
  title:`第 ${state.chapters.length+1} 章`,
  body:'',status:'草稿',updated:Date.now(),
  volume_id:targetVolId,
  volume_title:targetVol?.title||'',
  chapter_goal:'',next_brief:'',scene_plan:'',
  pov:cur?.pov||'',recap:'',hook:'',foreshadowing_op:''
 };
 const scope=currentWorkspace();
 appendDraftChapter(c);
 selectWorkspaceChapter(c.id);
 authorSetCenterTarget(null);
 setCurrentCandidate(null);
 setWorkspaceView('editor');
 render();
 if(targetVolId&&backendOnline){
  if(!await syncBackend()||!isCurrentWorkspace(scope))return;
  const assigned=await authorAssignChaptersToVolume([c.id],targetVolId,{silent:true,fromUngrouped:true});
  if(!isCurrentWorkspace(scope))return;
  if(!assigned)return toast('新章节已保存，但分卷尚未关联，请在目录里重新选择分卷');
 }
 toast(targetVol?`已在「${targetVol.title}」下新建《${c.title}》`:`已新建《${c.title}》`);
}
