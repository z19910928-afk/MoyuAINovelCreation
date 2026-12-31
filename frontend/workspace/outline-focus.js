'use strict';

// 目录与中栏定位。

let authorCenterTarget=null,authorCenterLoad=null;

function authorClearCenterTarget(){authorCenterTarget=null;authorCenterLoad=null}

function authorGetCenterFocusInfo(){
 if(typeof view!=='undefined'&&view!=='editor'){
  const nonEditor={
   world:{kind:'world',id:'',title:'设定库',label:'世界观与设定库'},
   blueprint:{kind:'book_master',id:'master',title:state.project?.title||'创作规划',label:'全书总纲与规划'},
   plot:{kind:'plot',id:'',title:'伏笔时间线',label:'伏笔与时间线'},
   dashboard:{kind:'dashboard',id:'',title:state.project?.title||'作品总览',label:'作品总览'},
   memory:{kind:'world',id:'',title:'记忆复核',label:'候选记忆复核'},
   story:{kind:'plot',id:'',title:'故事结构',label:'故事结构与时间线'},
   consistency:{kind:'world',id:'',title:'一致性检查',label:'一致性检查'}
  };
  if(nonEditor[view])return nonEditor[view];
 }
 const target=authorCenterTarget;
 if(!target){
  const c=chapter();
  return {kind:'chapter',id:c?.id||'',title:c?.title||'当前章节',label:c?`正文 · ${c.title}`:'正文'};
 }
 if(target.kind==='book_master'){
  return {kind:'book_master',id:'master',title:state.project?.title||'全书总纲',label:'全书总纲'};
 }
 if(target.kind==='volume'){
  const vol=authorResolveSelectedVolumeRecord();
  return {kind:'volume',id:vol?.id||target.id||'',title:vol?.title||'分卷卷纲',label:`卷纲 · ${vol?.title||'分卷'}`};
 }
 if(target.kind==='stage'){
  const stages=authorOutlineMeta.stages_by_volume?.[target.volumeId]||[];
  const st=stages.find(s=>s.id===target.stageId);
  return {kind:'stage',id:target.stageId,volumeId:target.volumeId,title:st?.stage_name||'阶段故事线',label:`阶段 · ${st?.stage_name||'阶段故事线'}`};
 }
 if(target.kind==='chapter_plan'){
  const vol=(authorBlueprint?.volumes||[]).find(v=>v.id===target.volumeId);
  const pc=(vol?.chapters||[]).find(c=>c.id===target.planId);
  return {kind:'chapter_plan',id:target.planId,volumeId:target.volumeId,title:pc?.title||'章纲',label:`章纲 · ${pc?.title||'章纲'}`};
 }
 if(target.kind==='record'){
  const rec=state.records.find(r=>r.id===target.recordId);
  return {kind:'record',id:target.recordId,title:rec?.name||'设定卡',label:`${rec?.type||'设定'} · ${rec?.name||'设定卡'}`};
 }
 return {kind:'chapter',id:chapter()?.id||'',title:chapter()?.title||'',label:'正文'};
}

function authorSetCenterTarget(target,load=null){
 authorCenterLoad=load;
 authorCenterTarget=target||null;
 authorSelectVolume(target?.kind==='volume'?target.id:null);
 const toastEl=document.querySelector('#toast');
 if(toastEl)toastEl.classList.remove('show');
 try{window.dispatchEvent(new CustomEvent('moyu:center-focus-changed',{detail:authorGetCenterFocusInfo()}))}catch{}
}

async function authorOpenCenterTarget(target,{ensureOutline=true}={}){
 if(editorCompositionBlocksNavigation())return false;
 const scope=authorOutlineScopeKey();
 const master=target?.kind==='book_master',detail=['volume','stage','chapter_plan'].includes(target?.kind);
 // 目录和正文可以先显示，详情表单必须等自己的规划和指南齐备。
 // 加载期间其他界面也可能触发 render，不能用暂时的空值挂载可编辑表单。
 const needsVersion=()=>!authorBlueprint||!Number.isSafeInteger(authorBlueprintVersion);
 const load=backendOnline&&(master?needsVersion():detail&&(needsVersion()||authorOutlineMeta.scope!==scope||authorOutlineMetaPromise))
  ?{failed:false}:null;
 authorSetCenterTarget(target,load);
 setWorkspaceView('editor');
 const active=currentNavigation();
 if(load)render();
 if(backendOnline&&(ensureOutline||load)){
  try{
   if(master)await authorEnsureBlueprintReady({force:!!authorBlueprint&&needsVersion()});
   else if(detail)await Promise.all([
    authorEnsureBlueprintReady({force:!!authorBlueprint&&needsVersion()}),authorEnsureOutlineMetaReady()
   ]);
  }catch(error){
   if(!active()||authorCenterTarget!==target)return;
   if(!load)throw error;
   load.failed=true;
  }
  if(authorCenterTarget!==target||authorCenterLoad!==load||authorOutlineScopeKey()!==scope)return;
  if(load){
   load.failed=load.failed||!backendOnline||needsVersion()||(detail&&authorOutlineMeta.scope!==scope);
   if(!load.failed)authorCenterLoad=null;
  }
  if(!active())return;
 }
 render();
 // 手机端整页滚动。切到阶段时从标题开始，避免沿用卷纲底部的滚动位置。
 if(target?.kind==='stage'&&window.matchMedia('(max-width:699px)').matches){
  document.querySelector('#studioStageWorkspace')?.scrollIntoView({block:'start',behavior:'instant'});
 }
}

// 设定分卷只认编号。旧稿只有卷名时，唯一同名才能确定归属。
function authorVolumeIndex(volumes=authorBlueprint?.volumes){
 const items=Array.isArray(volumes)?volumes:[],byTitle=new Map(),labels=new Map();
 const titleOf=v=>String(v?.title||'').trim();
 for(const v of items){
  const name=titleOf(v);
  if(v?.id&&name)byTitle.set(name,byTitle.has(name)?null:v.id);
 }
 items.forEach((v,i)=>{
  if(!v?.id)return;
  const name=titleOf(v);
  labels.set(v.id,!name?`第 ${i+1} 卷`:byTitle.get(name)===null?`第 ${i+1} 卷 · ${name}`:name);
 });
 return {
  label:id=>labels.get(id),
  resolve:chapter=>chapter?.volume_id||byTitle.get(String(chapter?.volume_title||'').trim())||'',
  options:id=>[...labels].map(([key,label])=>`<option value="${esc(key)}"${key===id?' selected':''}>${esc(label)}</option>`).join('')
 };
}

function authorChapterGroupKey(group){
 return group.volumeId||(group.isUngrouped?'__ungrouped__':'title:'+group.title);
}

function authorOrderedChapterGroups(){
 const bpVolumes=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const groups=new Map(),index=authorVolumeIndex(bpVolumes);
 const groupFor=(volumeId,title)=>{
  const item={volumeId,title:title||'章节',isUngrouped:!volumeId&&!title};
  const key=authorChapterGroupKey(item);
  if(!groups.has(key))groups.set(key,{...item,label:index.label(volumeId)||item.title,chapters:[],words:0,doneCount:0});
  return groups.get(key);
 };
 // 启用分卷后按大纲顺序预留空卷，卷名变化不会改变绑定关系。
 if(state.chapters.some(c=>c.volume_id||c.volume_title)){
  for(const v of bpVolumes){
   if(!v?.id)continue;
   const title=String(v.title||'').trim();
   groupFor(v.id,title||'未命名卷');
  }
 }
 for(const c of state.chapters){
  const title=String(c.volume_title||'').trim();
  const id=index.resolve(c);
  const group=groupFor(id,title||(id?'未命名卷':''));
  group.chapters.push(c);
  group.words+=chapterNetCharacters(c);
  if(c.status==='完成')group.doneCount+=1;
 }
 const list=[...groups.values()];
 return list.filter(g=>!g.isUngrouped).concat(list.filter(g=>g.isUngrouped));
}

async function authorOpenVolumeInCenter(volKey,volTitle=''){
 if(!volKey)return;
 const set=authorReadTreeCollapsedSet();
 if(volTitle&&set.delete('vol:'+volKey)){
  authorWriteTreeCollapsedSet(set);
 }
 return authorOpenCenterTarget({kind:'volume',id:volKey});
}

function authorResolveSelectedVolumeRecord(){
 if(!authorSelectedVolumeId)return null;
 const bpVolumes=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 if(authorSelectedVolumeId==='__ungrouped__'){
  return {isUngrouped:true,id:'__ungrouped__',title:'未归卷章节',summary:'',chapters:[]};
 }
 let vol=bpVolumes.find(v=>v.id===authorSelectedVolumeId)||null;
 if(!vol&&String(authorSelectedVolumeId).startsWith('title:')){
  const t=String(authorSelectedVolumeId).slice(6);
  vol={id:'',title:t,summary:'',chapters:[]};
 }
 if(!vol){
  const g=authorOrderedChapterGroups().find(item=>item.volumeId===authorSelectedVolumeId);
  if(g)vol={id:g.volumeId,title:g.title,summary:'',chapters:[]};
 }
 return vol?{isUngrouped:false,...vol}:null;
}

window.MoyuStudioCenter={
 getFocusInfo:()=>authorGetCenterFocusInfo(),
 getTarget:()=>authorCenterTarget,
 openTarget:(target)=>authorOpenCenterTarget(target),
 displayChapterTitle:(ch)=>{
  if(!ch)return '';
  const idx=Array.isArray(state?.chapters)?state.chapters.findIndex(item=>item.id===ch.id):-1;
  return authorDisplayChapterTitle(ch.title,idx>=0?idx+1:0);
 },
 openChapter:(cid)=>{
  if(!cid)return;
  openWorkspaceChapter(cid);
  render();
 },
 reloadOutline:async()=>{
  const active=currentNavigation(),target=authorCenterTarget;
  try{await Promise.all([authorEnsureBlueprintReady({force:true}),authorEnsureOutlineMetaReady({force:true})])}
  catch(error){if(active())throw error;return}
  if(!active()||target!==authorCenterTarget)return;
  if(view==='editor'&&!target){editorSurface.refreshLibrary({keepScroll:true});return}
  if(view==='editor'||view==='blueprint')render({keepLibraryFilter:true});
 },
 reloadAll:(()=>{
  let reloadSeq=0;
  return async()=>{
   const readable=authorReadStillCurrent();
   if(!readable())return;
   const seq=++reloadSeq;
   const scope=currentWorkspace(),opPid=scope.owner,active=currentNavigation(),target=authorCenterTarget;
   if(typeof hydrate==='function')await hydrate();
   if(!readable()||seq!==reloadSeq||!isCurrentWorkspace(scope))return;
   await Promise.all([
    authorEnsureBlueprintReady({force:true}).catch(()=>null),
    authorEnsureOutlineMetaReady({force:true}).catch(()=>null),
    typeof MoyuStudioVoiceProfile!=='undefined'?MoyuStudioVoiceProfile.fetchServerState(opPid,{force:true}).catch(()=>null):Promise.resolve()
   ]);
   if(!readable()||seq!==reloadSeq||!isCurrentWorkspace(scope))return;
   invalidateStory();
   void bookNavigation.refreshProfile(opPid);
   // 提案仍属于本书，但作者已离开原位置时只更新目录，不动新页面的输入。
   if(!active()||target!==authorCenterTarget){
    if(view==='editor')editorSurface.refreshLibrary({keepScroll:true});
    return;
   }
   if(authorCenterTarget){
    const ct=authorCenterTarget;
    const vols=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
    if(ct.kind==='volume'){
     const present=vols.some(v=>v?.id===ct.id)||
      authorOrderedChapterGroups().some(g=>!g.volumeId&&authorChapterGroupKey(g)===ct.id);
     if(!present)authorSetCenterTarget(null);
    }
    else if(ct.kind==='stage'&&!(authorOutlineMeta.stages_by_volume?.[ct.volumeId]||[]).some(s=>s?.id===ct.stageId))authorSetCenterTarget(null);
    else if(ct.kind==='chapter_plan'&&!vols.some(v=>Array.isArray(v?.chapters)&&v.chapters.some(p=>p?.id===ct.planId)))authorSetCenterTarget(null);
    else if(ct.kind==='record'&&!(state.records||[]).some(r=>r?.id===ct.recordId))authorSetCenterTarget(null);
   }
   // 旧页面的助手回复不能重画新页面，特别是尚未提交的设置。
   if(!['settings','search','prompts'].includes(view))render({keepLibraryFilter:true});
  };
 })()
};
