// 应用层不导入具体的界面、队列和比较窗。入口按职责提供操作，不能在运行中替换。
let bookNavigation,editorSurface,taskQueue,candidateReview;
function connectApplication({books,editor,queue,review}){
 if(bookNavigation)throw new Error('应用已经连接');
 const check=(api,methods)=>{
  for(const name of methods)if(typeof api?.[name]!=='function')throw new Error('缺少工作台操作 '+name);
  return Object.freeze(api);
 };
 const connections=[
  check(books,['switchTo','loadPage','showShelf','emptyShelf','preserveDraft','activate','refreshProfile','refreshModels','savePlan']),
  check(editor,['refreshLibrary','showAgent','reviewCandidate','showManuscript','rememberUndo','render','presentCandidate','selectionChanged','form','hasDialog',
   'modelCapabilities','refreshKnowledge','chooseReference','exportMarkdown','editRecord','generate']),
  check(queue,['reset','persist','restore','schedule','scheduled','source','rememberSource','decisionIssue','finishDecision',
   'jobs','stopStream','reveal','markPending']),
  check(review,['busy','compare'])
 ];
 [bookNavigation,editorSurface,taskQueue,candidateReview]=connections;
}

// When the app is served by server.py, SQLite is the durable source of truth.
// localStorage remains a small offline cache so the prototype still opens
// cleanly when index.html is double-clicked or hosted by a static server.
const API_BASE='/api';
const DIRTY_KEY=KEY+':dirty';
const ACTIVE_KEY=KEY+':active';
const MATERIAL_KEY=KEY+':materials';
const PROFILE_KEY=KEY+':retrieval-profile';
const CURRENT_PROJECT_KEY=KEY+':current-project';
const AUTHOR_HUB_SESSION_KEY='moyu.studio.enteredProject';
const CHAPTER_PLAN_FIELDS={chapterGoal:'chapter_goal',chapterPov:'pov',chapterScenePlan:'scene_plan',
 chapterForeshadowing:'foreshadowing_op',chapterRecap:'recap',chapterNextBrief:'next_brief',chapterHook:'hook'};
const CHAPTER_DRAFT_LABELS={title:'章节标题',body:'正文',status:'章节状态',chapter_goal:'本章目标',pov:'视角',
 scene_plan:'场景计划',foreshadowing_op:'伏笔动作',recap:'章节回顾',next_brief:'下一章任务',hook:'章节出口'};
let requestedProject=(location.protocol!=='file:'&&readWindowValue(AUTHOR_HUB_SESSION_KEY))||
 storage.get(CURRENT_PROJECT_KEY)||'';
let draftHasContent=false;
const nativeFetch=globalThis.fetch?.bind(globalThis);
const fetch=(input,options={})=>{
 if(!nativeFetch)return Promise.reject(new Error('当前浏览器无法连接本地服务'));
 const headers=new Headers(options.headers||{});
 if(String(input).startsWith('/api/')){
  // 单独打开网页时不存在同源写作服务，不能把 /api 路径解析为电脑上的文件。
  if(location.protocol==='file:')return Promise.reject(new Error('本地网页未连接书库，请在墨屿软件中打开'));
  if(requestedProject&&!headers.has('X-Moyu-Project'))headers.set('X-Moyu-Project',requestedProject);
  if(!headers.has('X-Moyu-Branch'))headers.set('X-Moyu-Branch',state?.branch_id||state?.project?.branch_id||'main');
 }
 return nativeFetch(input,{...options,headers});
};
function cacheKey(suffix=''){return `${KEY}:${requestedProject||'default-project'}${suffix}`}
const starter={project:{title:'未命名长篇',genre:'',summary:'',goal:50000,book_status:'writing'},chapters:[{id:crypto.randomUUID(),title:'第一章 还没有开始的故事',body:'把故事写在这里。\n\n提示：先写一个你最想看到的场景，不必一次写好。',status:'草稿',updated:Date.now(),chapter_goal:'',scene_plan:'',pov:'',foreshadowing_op:'',hook:'',recap:'',next_brief:'',review_status:'unreviewed',review:{}}],records:[{id:crypto.randomUUID(),type:'人物',name:'新人物',description:'记录人物的欲望、秘密和变化。'},{id:crypto.randomUUID(),type:'地点',name:'新地点',description:'记录这里的气味、规则与冲突。'}],plot:{setup:[],develop:[],payoff:[]},memory:[]};
function normalizeAliases(value){return MoyuSync.normalizeAliases(value)}
function normalizeState(x){return normalizeManuscript(x,false)}
function chapterLengthError(chapters){
 // 和书库按完整字符计数。常见短文只比较长度，长文也不必展开成字符数组。
 const over=(value,limit)=>{
  if(typeof value!=='string'||value.length<=limit)return false;
  if(value.length>limit*2)return true;
  let count=0;
  for(const _ of value)if(++count>limit)return true;
  return false;
 };
 for(let index=0;index<chapters.length;index++){
  const c=chapters[index];
  if(over(c.title,500))return `第 ${index+1} 章标题超过 500 字，请缩短后保存`;
  if(over(c.body,2000000))return `第 ${index+1} 章正文超过 200 万字，请缩短后保存`;
 }
 return '';
}
function normalizeManuscript(x,recoverLocal){
 const goal=Number(x?.project?.goal);
 if(!x||!x.project||typeof x.project.title!=='string'||Array.from(x.project.title).length>200||
  !Number.isFinite(goal)||goal<0||goal>1e9||!Array.isArray(x.chapters)||
  !Array.isArray(x.records)||!Array.isArray(x.memory)||!x.plot||typeof x.plot!=='object')return null;
 const text=(value,limit)=>typeof value==='string'&&(value.length<=limit||Array.from(value).length<=limit);
 if(!text(x.project.summary??'',50000)||!text(x.project.genre??'',100))return null;
 if(x.chapters.some(c=>!c||!safeId(c.id)||typeof c.title!=='string'||typeof c.body!=='string'||
  !['草稿','进行中','完成'].includes(c.status)))return null;
 if(!recoverLocal&&chapterLengthError(x.chapters))return null;
 if(x.records.some(r=>!r||!safeId(r.id)||!text(r.type,100)||!text(r.name,500)||!text(r.description,20000)||normalizeAliases(r.aliases)===null||
  (r.knowledge_scope!==undefined&&(!r.knowledge_scope||typeof r.knowledge_scope!=='object'||Array.isArray(r.knowledge_scope)))||
  (r.known_by!==undefined&&(!Array.isArray(r.known_by)||r.known_by.some(value=>typeof value!=='string')))))return null;
 const statuses=['待确认','已确认','已拒绝','已撤回','已过期','已替代','待重新定位','candidate','accepted','rejected','stale','superseded','retracted'];
 if(x.memory.some(m=>!m||!safeId(m.id)||!text(m.name,500)||!text(m.note??'',20000)||
  !statuses.includes(m.status)||(typeof m.confidence==='number'&&(!Number.isFinite(m.confidence)||m.confidence<0||m.confidence>1))))return null;
 const plot={};
 for(const stage of ['setup','develop','payoff']){
  if(!Array.isArray(x.plot[stage]))return null;
  if(x.plot[stage].some(v=>typeof v==='string'?!text(v,10000):!v||!safeId(v.id)||!text(v.text,10000)))return null;
  plot[stage]=x.plot[stage].map(v=>typeof v==='string'?v:{...v,stage});
 }
 const chapters=x.chapters.map(c=>({...c,updated:typeof c.updated==='number'?c.updated:Date.parse(c.updated)||0,...Object.fromEntries(
  ['chapter_goal','scene_plan','pov','foreshadowing_op','hook','recap','next_brief'].map(k=>[k,String(c[k]??'')])),
  review_status:['unreviewed','pending','passed','needs_revision','stale','failed'].includes(c.review_status)?c.review_status:'unreviewed',
  review:c.review&&typeof c.review==='object'?c.review:{},reviewed_at:c.reviewed_at??null}));
 const records=x.records.map(record=>({...record,aliases:normalizeAliases(record.aliases)}));
 return {...x,project:{...x.project,summary:String(x.project.summary??''),genre:String(x.project.genre??''),goal,
  book_status:x.project.book_status==='complete'?'complete':'writing'},chapters,records,memory:x.memory,plot};
}
const draftWriter=windowDrafts.writer;
let draftCache=null,draftTimer=null;
let state=MoyuSync.copy(starter);
let view='dashboard';let activeChapter=null;
let backendOnline=false;let syncTimer=null;let syncInFlight=false;let mutationSeq=0;
let desktopOffline=false;
let confirmedState=null;let saveError='';let mergePending=null;let syncPromise=null;let independentWrite=false;
let operationChain=Promise.resolve(),activeOperation=null;
const earlierWorkspaceWrites=new Set();
let hydrateSeq=0;let aiStatusSeq=0;
let memoryEvidenceSequence=0;const memoryEvidenceScopes=new WeakMap();
let textRequestCancel=null;
let aiBusy=false;let aiDraft=null;let aiRunId=null;let aiStatus={mode:'offline',model:'离线创作助手',configured:false};
function emptyStoryMap(){return {relationships:[],timeline:[],foreshadowing:[],conflicts:[],character_states:[],knowledge_scope:{}}}
let storyMap=emptyStoryMap(),storyScopeKey='',storyRefreshSequence=0;
let storyLoaded=false;let storyLoadedChapter=null;
let candidateStore=loadCandidates({cleanLegacyChat:true});
let savedSelection=null;let searchRequestSeq=0;
const revisionInFlight=new Set();const revisionOpening=new Set();let revisionControlSeq=0;
const editorInputBindings=new WeakMap();
const instructionDraftFallback=new Map();
const workspaceExitChecks=new Map();
function registerWorkspaceExitCheck(name,check){
 if(!name||typeof check!=='function'||workspaceExitChecks.has(name))throw new Error('退出检查重复或无效');
 workspaceExitChecks.set(name,check);
}
function pendingWorkspaceEdits(){
 const reasons=[];
 for(const [reason,check] of workspaceExitChecks){
  try{if(check())reasons.push(reason)}catch{reasons.push(reason)}
 }
 return reasons;
}
registerWorkspaceExitCheck('instruction',()=>instructionDraftFallback.size>0);
registerWorkspaceExitCheck('chat',windowDrafts.hasPending);
const instructionDraftTasks=new Set(['continue','polish','scene','outline','brainstorm','summary','check']);
let instructionDraftBinding=null;
let referenceChoice=null;let referenceScopeEpoch=0;let referenceChoiceSeq=0;
let referenceObservedScope=null;let aiPreviewSeq=0;
// 作品、版本和页面切换均有自己的有效期。离开再回来也不能复用上次的回调。
let workspaceGeneration=0,navigationGeneration=0;
function currentWorkspace(){
 return {owner:requestedProject,branch:state.branch_id||state.project?.branch_id||'main',generation:workspaceGeneration};
}
function isCurrentWorkspace(scope){
 return scope.generation===workspaceGeneration&&scope.owner===requestedProject&&
  scope.branch===(state.branch_id||state.project?.branch_id||'main');
}
function currentNavigation(){
 const scope=currentWorkspace(),sequence=navigationGeneration,source=activeChapter,screen=view;
 return ()=>isCurrentWorkspace(scope)&&sequence===navigationGeneration&&source===activeChapter&&screen===view;
}
function workspaceChapterKey(){
 const branch=state.branch_id||state.project?.branch_id||'main';
 return cacheKey(branch==='main'?':active':':active:'+branch);
}
function rememberWindowChapter(id){
 try{
  sessionStorage.setItem(cacheKey(':active-branch'),state.branch_id||state.project?.branch_id||'main');
  sessionStorage.setItem(workspaceChapterKey(),id);
 }catch{}
}
function restoredChapter(){
 const key=workspaceChapterKey();
 const saved=readWindowValue(key)||storage.get(key)||
  (!requestedProject||requestedProject==='default-project'?storage.get(ACTIVE_KEY):null);
 const id=(saved&&state.chapters.some(item=>item.id===saved)?saved:state.chapters[0]?.id)??null;
 // 书库数据尚未返回时的示例章不能替换窗口记忆。首个真实章即使没点过也要记住。
 if(id&&draftHasContent)rememberWindowChapter(id);
 return id;
}
function leaveCandidateView(){
 ++navigationGeneration;
 document.querySelectorAll('[data-candidate-review]').forEach(dialog=>dialog.remove());
 document.querySelector('#studioABCompareModal [data-close]')?.click();
}
const deskNoteCompositions=new WeakMap();
function setDeskNoteComposition(input,range){
 if(range)deskNoteCompositions.set(input,range);
 else deskNoteCompositions.delete(input);
 saveIndicator();
}
function activeTextComposition(){
 return composingEditorBinding()||composingCandidateBinding()||deskNoteCompositions.get(document.activeElement);
}
function editorCompositionBlocksNavigation(){
 if(!activeTextComposition())return false;
 toast('请先确认或取消正在输入的字，再切换。');
 return true;
}
// 导航按钮会在点击前夺走焦点，浏览器可能随即把还没选定的拼音当作确认文字。
// 按下时保留输入焦点，只在实际点击时提示，移出按钮取消时不做处理。触屏可能补发鼠标事件。
function protectComposingEditor(event){
 if(event.button!==0||(view!=='editor'&&!deskNoteCompositions.has(document.activeElement))||!event.target.closest?.(
  '[data-ma-chapter],.studio-ma-desk button,.studio-ma-modal button,'+
  '[data-chapter],[data-project-open],[data-workbench-view],.nav-item[data-view],'+
  '.topbar button,.workbench-library button,.workbench-library [role="button"],[data-subpage-view],'+
  '[data-rail-section],[data-workbench-results-close],#aiAdopt,#aiClear,#aiRevise,'+
  '[data-center-draft-adopt],[data-center-draft-clear],[data-editorial-adopt],'+
  '[data-autopilot-primary="adopt"],[data-autopilot-action="adopt"],'+
  '[data-autopilot-primary="jumpNextUnfinished"],[data-autopilot-action="jumpNextUnfinished"],'+
  '[data-studio-activity="studio-prose-live"] [data-activity-act].primary-btn'
 ))return;
 if(event.type==='click'){
  if(!editorCompositionBlocksNavigation())return;
  event.stopImmediatePropagation();
 }else if(!activeTextComposition())return;
 event.preventDefault();
}
for(const type of ['pointerdown','mousedown','click'])window.addEventListener(type,protectComposingEditor,true);
function setWorkspaceView(next){
 if(!Object.hasOwn(views,next)||(next!==view&&editorCompositionBlocksNavigation()))return false;
 if(next!==view){leaveCandidateView();view=next}
 return true;
}
function selectWorkspaceChapter(id){
 if(!id||!chapter(id))return false;
 if(id!==activeChapter){
  if(editorCompositionBlocksNavigation())return false;
  leaveCandidateView();
  activeChapter=id;
  savedSelection=null;
  setCurrentCandidate(null);
  syncReferenceScope();
 }
 rememberWindowChapter(id);
 storage.set(workspaceChapterKey(),id);
 return true;
}
function openWorkspaceChapter(id){
 if(!selectWorkspaceChapter(id))return false;
 setWorkspaceView('editor');
 // 待办、助手、审查面板等跳转也必须离开原来的分卷、章纲或人物卡详情。
 editorSurface.showManuscript();
 return true;
}
function setCurrentCandidate(candidate){
 if(candidate?.source&&(!candidateScopeCurrent(candidate)||candidate.source.chapter_id!==activeChapter))return false;
 aiDraft=candidate;
 aiRunId=candidate?.ai_run_id||null;
 return true;
}
function invalidateStory(){
 storyLoaded=false;storyLoadedChapter=null;
 ++storyRefreshSequence;
}
function invalidateModelStatus(){
 ++aiStatusSeq;
 // 设置页接管后，其自身若未读完，不可让原审校页面永远停在“读取中”。
 if(aiStatus.readState==='loading')setModelStatus({...aiStatus,readState:'error'});
}

// 旧书的请求仍需走完并受关窗保护。新书的读取和保存不能等它，旧请求结束也不能清掉新任务。
function detachWorkspaceWrites(){
 for(const pending of [syncPromise,activeOperation]){
  if(!pending)continue;
  earlierWorkspaceWrites.add(pending);
  const finish=()=>{earlierWorkspaceWrites.delete(pending)};
  pending.then(finish,finish);
 }
 syncPromise=null;syncInFlight=false;independentWrite=false;
 activeOperation=null;operationChain=Promise.resolve();
 clearTimeout(syncTimer);
}

// 切书时统一重设正文、确认版本、选区和候选缓存，页面组件不再分别写这些状态。
function replaceWorkspaceData(id,branch,emptyState){
 detachWorkspaceWrites();
 ++workspaceGeneration;leaveCandidateView();++hydrateSeq;
 invalidateModelStatus();
 // 作品切换时不得借用上一本书的连接、模型名、实测记录或额度。
 setModelStatus({mode:'offline',model:'',configured:false,readState:'unread'});
 clearTimeout(draftTimer);draftTimer=null;
 taskQueue.reset();
 backendOnline=!!emptyState&&!desktopOffline;
 requestedProject=id;
 if(id)storage.set(CURRENT_PROJECT_KEY,id);else storage.remove(CURRENT_PROJECT_KEY);
 if(emptyState){
  state=emptyState;draftHasContent=false;draftCache=null;
  confirmedState=MoyuSync.copy(state);candidateStore=new Map();
 }else{
  state=load(branch);
  // 待同步的稿件只属于原来的版本，不能用书架的默认版本重新标记。
  if(!draftHasContent||(!draftCache.dirty&&!draftCache.pending))state.branch_id=branch||state.branch_id;
  confirmedState=loadConfirmed();candidateStore=loadCandidates({cleanLegacyChat:true});
  releaseDecidedCandidateCopies(candidateStore.values());
 }
 activeChapter=restoredChapter();
 setCurrentCandidate(null);mergePending=null;saveError='';savedSelection=null;
 invalidateStory();storyMap=emptyStoryMap();
}

// 所有页面共用正文和设定列表。变更与保存应在同一轮事件内完成，
// 表单和异步任务还需在写入前确认作品版本没有切换。
function requireWorkspace(scope){
 if(!isCurrentWorkspace(scope))throw new Error('作品或版本已切换，已停止后续操作。请回到原作品核对');
}
function applyProjectFields({title,summary,genre,goal,book_status}){
 if(!Number.isSafeInteger(goal)||goal<0||goal>1e9)throw new Error('请填写有效的目标字数');
 Object.assign(state.project,{title,summary,genre,goal,book_status});
}
function appendDraftChapter(row){
 if(!safeId(row?.id)||chapter(row.id))throw new Error('章节已存在，请先核对章节目录');
 state.chapters.push(row);save();
}
function updateLinkedChapterPlan(id,plan,previous){
 const current=chapter(id);
 if(!current)return;
 const values={chapter_goal:plan.goal,pov:plan.pov,hook:plan.hook};
 let changed=false;
 for(const [field,value] of Object.entries(values)){
  if(current[field]===previous[field]&&current[field]!==value){current[field]=value;changed=true}
 }
 if(changed)save();
}
function updateDraftVolumeTitle(volumeId,title){
 let changed=false;
 for(const c of state.chapters)if(c.volume_id===volumeId&&c.volume_title!==title){
  c.volume_title=title;
  changed=true;
 }
 if(changed)save();
}
function updateOfflineRecord(id,fields){
 const rec=state.records.find(item=>item.id===id);
 if(!rec)throw new Error('设定卡已变化，请重新打开');
 Object.assign(rec,fields);save();
 const stored=cacheDraft();
 saveIndicator();
 if(!stored)throw new Error('未能暂存本机，请暂时不要关闭窗口');
}
function appendDraftRecords(rows){
 const ids=new Set(state.records.map(r=>r.id));
 for(const row of rows){
  if(!safeId(row?.id)||ids.has(row.id))throw new Error('设定卡已存在，请先核对设定库');
  ids.add(row.id);
 }
 if(rows.length){state.records.push(...rows);save()}
}
function reorderDraftChapters(ids){
 const map=new Map(state.chapters.map(c=>[c.id,c]));
 if(ids.length!==state.chapters.length||new Set(ids).size!==ids.length||ids.some(id=>!map.has(id)))
  throw new Error('章节目录变化，请重新排序');
 state.chapters=ids.map(id=>map.get(id));save();
}
function appendDraftPlotThreads(threads){
 if(threads.length){state.plot.setup.push(...threads);save()}
}
function samePlotDraft(item,stage,index){
 if(!item)return true;
 const stored=state.plot[stage]?.[index];
 return typeof stored==='string'?!item.id&&stored===item.text:
  !!stored&&stored.id===item.id&&stored.text===item.text;
}
async function savePlotDraft(item,stage,index,nextStage,text){
 const scope=currentWorkspace();
 if(!['setup','develop','payoff'].includes(nextStage)||!samePlotDraft(item,stage,index))
  throw new Error('伏笔已变化，请重新打开核对');
 if(item?.id&&backendOnline){
  await durableOperation(`/api/plot/${encodeURIComponent(item.id)}`,'PATCH',{text,stage:nextStage,
   expected_plot:{id:item.id,stage,text:item.text}},
   ()=>samePlotDraft(item,stage,index));
 }else{
  const next={...item,id:item?.id||crypto.randomUUID(),stage:nextStage,text};
  if(item&&stage===nextStage)state.plot[stage][index]=next;
  else{
   if(item)state.plot[stage].splice(index,1);
   state.plot[nextStage].push(next);
  }
  save();
  // 未联网也是一次有效的本地修改。关闭已提交的表单，避免再次提交生成两条。
  const cached=cacheDraft();
  const synced=backendOnline&&await syncBackend();
  requireWorkspace(scope);
  invalidateStory();
  if(!synced)return cached?'已留在本机草稿，连接恢复后请核对保存状态':'只保留在当前页面，请保持页面打开并另存稿件';
 }
 requireWorkspace(scope);invalidateStory();return '';
}

function prepareRestoredBranch(project){
 if(backendOnline||requestedProject!==project.id||!project.branch_id||state.branch_id===project.branch_id)return;
 if(draftHasContent&&(isDirty()||mergePending||draftCache?.pending||draftCache?.dirty))
  throw new Error('本机草稿尚未保存，不能切换到恢复的副本');
 detachWorkspaceWrites();++hydrateSeq;
 state.branch_id=project.branch_id;
}

// 离线删除可能涉及尚未到过书库的新内容。先写入并读回完整副本，
// 独立于可裁剪的回收站索引。作品和版本都相同时才允许恢复。
function offlineRecyclePrefix(){
 const {owner,branch}=currentWorkspace();
 return 'moyu.studio.recycle.offline.'+JSON.stringify([owner,branch])+':';
}
function offlineRecycleEntries(){
 const prefix=offlineRecyclePrefix(),items={chapters:new Map(),records:new Map()};
 try{
  for(let i=0;i<localStorage.length;i++){
   const key=localStorage.key(i);
   if(!key?.startsWith(prefix))continue;
   try{
    const raw=storage.get(key),entry=JSON.parse(raw);
    const kind=entry?.kind,id=safeId(entry?.item?.id);
    if(!Object.hasOwn(items,kind)||!id||key!==prefix+kind+':'+id)continue;
    items[kind].set(id,{...entry,key,raw});
   }catch{ /* 单条缓存有误时仍须列出其他完整副本。 */ }
  }
 }catch{ /* 隐私模式下书库里的回收记录仍然可用。 */ }
 return items;
}
function recycleOffline(kind,item){
 const rows=state[kind],index=rows.indexOf(item);
 if(index<0||mergePending||draftCache?.pending||syncInFlight||independentWrite)
  throw new Error('请先完成当前稿件的保存或合并');
 const key=offlineRecyclePrefix()+kind+':'+item.id;
 const entry=JSON.stringify({kind,index,item,deleted_at:new Date().toISOString()});
 if(storage.get(key)!==null)throw new Error('存在同一条目的离线副本，请先核对或导出当前稿件');
 if(!storage.set(key,entry)||storage.get(key)!==entry)
  throw new Error('无法保留离线副本，原文未移除。请先导出稿件或恢复本机连接');
 rows.splice(index,1);save();
 if(!cacheDraft()){
  rows.splice(index,0,item);save();
  // 原文已放回页面。只在草稿也能可靠写回时移除刚创建的临时副本。
  if(cacheDraft()&&storage.get(key)===entry)storage.remove(key);
  throw new Error('离线草稿未能保存，已把原文放回页面。请先导出稿件');
 }
}
function restoreOfflineItem(entry,{asCopy=false}={}){
 const {kind,key,raw,index,item}=entry;
 if(!key.startsWith(offlineRecyclePrefix())||storage.get(key)!==raw||
   (!asCopy&&state[kind].some(row=>row.id===item.id)))
  throw new Error('离线副本或作品已变化，请重新查看回收站');
 if(mergePending||draftCache?.pending||syncInFlight||independentWrite)
  throw new Error('请先完成当前稿件的保存或合并');
 const previous=state[kind],rows=previous.slice();
 let restored=item;
 if(asCopy){
  // 同号原件仍存在时，离线稿只允许另存。新章不能复用原章的修订、审阅或章纲绑定。
  const id=crypto.randomUUID(),suffix='（离线副本）';
  const name=kind==='chapters'?item.title:item.name;
  const label=typeof name==='string'&&Array.from(name+suffix).length<=500?name+suffix:name;
  restored=kind==='chapters'?{id,title:label,body:item.body,status:'草稿',updated:Date.now(),
   ...Object.fromEntries(Object.values(CHAPTER_PLAN_FIELDS).map(k=>[k,item[k]??'']))}:
   {...item,id,name:label};
 }
 rows.splice(asCopy?rows.length:Math.min(rows.length,Math.max(0,index)),0,restored);
 if(!Number.isInteger(index)||!normalizeState({...state,[kind]:rows}))
  throw new Error('离线副本内容不完整，已保留现有稿件和副本');
 state[kind]=rows;save();
 if(!cacheDraft()){
  state[kind]=previous;save();cacheDraft();
  throw new Error('本机草稿未能写入，已保留原稿和离线副本。请先另存稿件');
 }
 if(storage.get(key)===raw)storage.remove(key);
 return restored.id;
}

function referenceScope(c=chapter()){
 return {project_id:requestedProject||state.project?.id||'',branch_id:state.branch_id||state.project?.branch_id||'main',
  chapter_id:c?.id||null};
}
function referenceScopeKey(scope=referenceScope()){
 return JSON.stringify([scope.project_id,scope.branch_id,scope.chapter_id]);
}
function syncReferenceScope(){
 const key=referenceScopeKey();
 if(key!==referenceObservedScope){
  referenceObservedScope=key;referenceChoice=null;++referenceScopeEpoch;++referenceChoiceSeq;++aiPreviewSeq;
  document.querySelectorAll('[data-reference-dialog],[data-reference-preview]').forEach(wrap=>wrap.remove());
 }
 return {scope:referenceScope(),key,epoch:referenceScopeEpoch};
}
function invalidateReferenceScope(){
 referenceChoice=null;referenceObservedScope=null;++referenceScopeEpoch;++referenceChoiceSeq;++aiPreviewSeq;
 document.querySelectorAll('[data-reference-dialog],[data-reference-preview]').forEach(wrap=>wrap.remove());
}
function referenceScopeCurrent(captured){
 const current=syncReferenceScope();
 return captured.key===current.key&&captured.epoch===current.epoch;
}
function referenceSelectionReason(hit,scope=referenceScope()){
 if(!scope.chapter_id)return '请先选择写作章节';
 if(!hit||hit.project_id!==scope.project_id||hit.branch_id!==scope.branch_id)return '这段原句属于其他作品或版本';
 if(!safeId(hit.source_document_id)||!safeId(hit.source_section_id)||hit.offset_unit!=='unicode_codepoint'||
  !Number.isInteger(hit.section_start)||!Number.isInteger(hit.section_end)||
  hit.section_start<0||hit.section_end<=hit.section_start||typeof hit.source_quote!=='string'||
  hit.section_end-hit.section_start!==Array.from(hit.source_quote).length||
  ![hit.source_sha256,hit.section_hash,hit.source_hash].every(value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)))
  return '这段原句缺少完整来源，请重新搜索';
 return Array.from(hit.source_quote).length>900?'这段原句超过900字，请选择较短的完整段落':'';
}
function selectReferencePassage(hit,captured=syncReferenceScope()){
 if(!referenceScopeCurrent(captured))throw new Error('作品或章节已切换，请重新选择参考片段');
 const reason=referenceSelectionReason(hit,captured.scope);if(reason)throw new Error(reason);
 referenceChoice={selection:{document_id:hit.source_document_id,section_id:hit.source_section_id,
  section_start:hit.section_start,section_end:hit.section_end,source_sha256:hit.source_sha256,
  section_hash:hit.section_hash,source_hash:hit.source_hash},
  quote:hit.source_quote,title:String(hit.title||''),document_title:String(hit.document_title||hit.filename||'参考来源')};
 ++referenceChoiceSeq;invalidateAIPreviews();renderReferenceTools();
}
function clearReferencePassage(){
 referenceChoice=null;++referenceChoiceSeq;invalidateAIPreviews();renderReferenceTools();
}
function invalidateAIPreviews(){
 ++aiPreviewSeq;document.querySelectorAll('[data-reference-preview]').forEach(wrap=>wrap.remove());
}
function referenceRequestSnapshot(task){
 const captured=syncReferenceScope();
 if(referenceChoice&&!['continue','polish'].includes(task))throw new Error('当前任务不支持参考片段，请改为续写或润色，或撤回本次参考');
 return {...captured,sequence:referenceChoiceSeq,selections:referenceChoice?[{...referenceChoice.selection}]:[]};
}
function referenceRequestCurrent(captured){
 return referenceScopeCurrent(captured)&&captured.sequence===referenceChoiceSeq;
}
function consumeReferencePassage(captured){
 if(captured.selections.length&&referenceRequestCurrent(captured))clearReferencePassage();
}
function referencePassageMarkup(passages){
 if(!Array.isArray(passages)||!passages.length)return '';
 return `<section class="reference-preview-section"><h4>本次参考原句</h4>${passages.map(item=>
  `<p class="modal-help">${esc(item.document_title||item.filename||'参考来源')} · ${esc(item.title||item.section_title||'')}
  · ${Array.from(String(item.source_quote??item.body??'')).length} 字</p><blockquote>${esc(item.source_quote??item.body??'')}</blockquote>`).join('')}</section>`;
}
function renderReferenceTools(){
 syncReferenceScope();const host=document.querySelector('#aiReferenceTools');if(!host)return;
 const choice=referenceChoice,task=document.querySelector('#aiTask')?.value||'continue';
 host.innerHTML=`<div class="reference-current">${choice?
  `<span><strong>本次参考</strong> ${esc(choice.document_title)} · ${esc(choice.title)} · ${Array.from(choice.quote).length} 字</span>`:
  '<span>本次参考：未选择</span>'}${choice&&!['continue','polish'].includes(task)?'<small class="check-bad">当前任务不支持参考片段</small>':''}</div>
  <div class="reference-tools"><button type="button" class="ghost-btn" data-reference-pick>选择参考片段</button>
  ${choice?'<button type="button" class="ghost-btn" data-reference-inspect>查看原句</button><button type="button" class="ghost-btn" data-reference-remove>撤回</button>':''}</div>`;
 host.querySelector('[data-reference-pick]').onclick=()=>editorSurface.chooseReference();
 host.querySelector('[data-reference-remove]')?.addEventListener('click',clearReferencePassage);
 host.querySelector('[data-reference-inspect]')?.addEventListener('click',()=>{
  const captured=syncReferenceScope(),selected=referenceChoice;if(!selected)return;
  const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.referencePreview='1';
  wrap.innerHTML=`<div class="modal candidate-modal"><h3>本次参考原句</h3><p class="modal-help">${esc(selected.document_title)}
   · ${esc(selected.title)} · ${Array.from(selected.quote).length} 字</p><blockquote class="reference-full-quote">${esc(selected.quote)}</blockquote>
   <div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button><button type="button" class="ghost-btn" data-remove>撤回</button></div></div>`;
  document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
  wrap.querySelector('[data-remove]').onclick=()=>{
   if(referenceScopeCurrent(captured)&&referenceChoice===selected)clearReferencePassage();wrap.remove();
  };
 });
}
function aiRequestSnapshot(c,task,instruction,source,controls=materialControls(),profile=retrievalProfile()){
 const references=referenceRequestSnapshot(task);
 const originalSource=source||candidateSource(task,c);
 return {references,body:c.body,task,instruction,source:originalSource,
  payload:{task,chapter_id:c.id,instruction,source:originalSource,
   material_controls:MoyuSync.copy(controls),retrieval_profile:{...profile},reference_selections:references.selections}};
}
function aiRequestCurrent(snapshot){
 return referenceRequestCurrent(snapshot.references)&&chapter()?.id===snapshot.payload.chapter_id&&
  chapter()?.body===snapshot.body;
}
async function sealAIPreviewSnapshot(snapshot){
 const body=snapshot.body;snapshot.payload.source={...snapshot.source,
  source_revision_id:chapter(snapshot.payload.chapter_id)?.revision_id,source_body_hash:await sha256(body)};
 if(!aiRequestCurrent(snapshot))throw new Error('原稿或本次参考已变化，请重新预览');
}
function pinMemoryNotice(report,estimated=false){
 if(!report)return '';
 const parts=[];
 const names=(items=[],total)=>items.slice(0,4).join('、')+(total>4?'等':'');
 if(report.omitted_count)parts.push((estimated?'超出优先带入上限':'本次常驻区未带入')+report.omitted_count+'条（'+names(report.omitted,report.omitted_count)+'）');
 if(report.shortened_count)parts.push(report.shortened_count+'条仅取前'+report.chars+'字（'+names(report.shortened,report.shortened_count)+'）');
 return parts.join('。');
}
function pinMemoryPreview(report){
 const notice=pinMemoryNotice(report);
 return notice?'<p class="modal-help" role="status">📌 '+esc(notice)+'。可精简笔记或取消部分常驻后重新预览。</p>':'';
}
async function readAIPromptPreview(snapshot){
 await sealAIPreviewSnapshot(snapshot);
 const response=await fetch(`${API_BASE}/ai/prompt-preview`,{method:'POST',headers:{'Content-Type':'application/json',
  'X-Moyu-Project':snapshot.references.scope.project_id,'X-Moyu-Branch':snapshot.references.scope.branch_id},
  body:JSON.stringify(snapshot.payload)});
 const result=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(result.error||`预览读取失败（${response.status}）`);
 if(!aiRequestCurrent(snapshot))throw new Error('原稿或本次参考已变化，请重新预览');
 return result;
}
function instructionDraftScope(c=chapter()){
 if(!c?.id)return null;
 const project=requestedProject||state.project?.id||'default-project';
 const suffix=':instruction-draft:'+JSON.stringify([project,state.branch_id||state.project?.branch_id||'main',c.id]);
 return {key:KEY+':'+project+suffix,formerKey:KEY+suffix};
}
function instructionDraftKey(){
 const scope=instructionDraftScope();
 return scope?windowDrafts.member(scope.key):null;
}
function loadInstructionDraft({key,formerKey}){
 const fallback=instructionDraftFallback.get(key);
 if(fallback)return fallback;
 try{
  const draft=JSON.parse(windowDrafts.read(key,formerKey)||'null');
  if(draft&&instructionDraftTasks.has(draft.task)&&typeof draft.instruction==='string'&&draft.instruction.length<=2000)
   return {task:draft.task,instruction:draft.instruction};
 }catch{}
 return {task:'continue',instruction:''};
}
function cacheInstructionDraft(binding=instructionDraftBinding){
 if(!binding||!binding.task.isConnected||!binding.instruction.isConnected)return false;
 const draft={task:instructionDraftTasks.has(binding.task.value)?binding.task.value:'continue',
  instruction:binding.instruction.value};
 if(draft.task===binding.saved.task&&draft.instruction===binding.saved.instruction&&!instructionDraftFallback.has(binding.key))return true;
 instructionDraftFallback.set(binding.key,draft);
 const persisted=windowDrafts.write(binding.key,JSON.stringify(draft));
 if(persisted)instructionDraftFallback.delete(binding.key);
 else if(!binding.warned){binding.warned=true;toast('浏览器无法保存创作要求，刷新前请保持此页打开')}
 binding.saved=draft;return persisted;
}
function forgetInstructionDrafts(pid){
 const formerPrefix=KEY+':instruction-draft:['+JSON.stringify(pid)+',';
 const currentPrefix=KEY+':'+pid+':instruction-draft:';
 if(instructionDraftBinding?.key.startsWith(currentPrefix))instructionDraftBinding=null;
 for(const key of instructionDraftFallback.keys())if(key.startsWith(currentPrefix))instructionDraftFallback.delete(key);
 try{
  for(let i=localStorage.length-1;i>=0;i--){
   const key=localStorage.key(i);
   if(key?.startsWith(formerPrefix))storage.remove(key);
  }
 }catch{}
}
function retryInstructionDrafts(){
 cacheInstructionDraft();
 for(const [key,draft] of instructionDraftFallback){
  if(windowDrafts.write(key,JSON.stringify(draft)))instructionDraftFallback.delete(key);
 }
}
function bindInstructionDraft(){
 const task=document.querySelector('#aiTask'),instruction=document.querySelector('#aiInstruction'),scope=instructionDraftScope(),key=scope?.key;
 if(!task||!instruction||!key){instructionDraftBinding=null;return}
 if(instructionDraftBinding?.task===task&&instructionDraftBinding.instruction===instruction)return;
 const saved=loadInstructionDraft(scope);task.value=saved.task;instruction.value=saved.instruction;
 const binding={key,task,instruction,saved,warned:false};instructionDraftBinding=binding;
 // A detached editor must not overwrite a newer draft after a page or book switch.
 const capture=()=>{if(instructionDraftBinding===binding)cacheInstructionDraft(binding)};
 task.addEventListener('input',capture);task.addEventListener('change',capture);
 instruction.addEventListener('input',capture);instruction.addEventListener('change',capture);
 const clear=document.createElement('button');clear.type='button';clear.id='aiInstructionClear';clear.className='ghost-btn';
 clear.textContent='清空要求';clear.title='清空本章补充要求，恢复续写';clear.setAttribute('aria-label','清空当前章节任务和补充要求');
 clear.addEventListener('click',()=>{
  if(instructionDraftBinding!==binding||!instruction.isConnected)return;
  task.value='continue';instruction.value='';cacheInstructionDraft(binding);renderReferenceTools();instruction.focus();
 });
 document.querySelector('.ai-controls')?.append(clear);
}
function isWritingCandidate(candidate){
 return !!candidate&&candidate.task!=='assistant_chat'&&
  !authorIsWizardInternalBrainstorm(candidate);
}
function loadCandidates({cleanLegacyChat=false}={}){
 const key=cacheKey(':candidates'),raw=storage.get(key);
 let rows;
 try{rows=JSON.parse(raw||'[]')}catch{return new Map()}
 if(!Array.isArray(rows))return new Map();
 // 仅在打开作品时迁移旧版混放的讨论副本。队列轮询、关窗和核对候选只能读。
 // 直接从原列表过滤，不能用已经裁剪的界面列表覆盖另一页的手改和未知字段。
 if(cleanLegacyChat&&rows.some(row=>row?.task==='assistant_chat')){
  const kept=rows.filter(row=>row?.task!=='assistant_chat');
  const next=JSON.stringify(kept);
  if(storage.get(key)!==raw)return loadCandidates();
  if(storage.set(key,next)){
   const openKey=cacheKey(':candidate-open'),selected=storage.get(openKey);
   if(selected){
    let run;
    try{run=JSON.parse(selected)?.run_id}catch{} // 损坏的选择无法判断归属，原样保留。
    if(run&&rows.some(row=>row?.task==='assistant_chat'&&row.ai_run_id===run)&&
       !kept.some(row=>row?.ai_run_id===run)&&storage.get(openKey)===selected)storage.remove(openKey);
   }
  }
  rows=kept;
 }
 return new Map(rows.filter(isWritingCandidate).map(row=>[row.ai_run_id,row]));
}
// 候选内容及冲突信息跨窗口共享，当前查看哪份结果仅在这个窗口记忆。
const selectedCandidateFallback=new Map();
let candidateViewEpoch=0;
function candidateViewKey(chapterId=activeChapter){
 const {owner,branch}=currentWorkspace();
 return KEY+':candidate-open:'+JSON.stringify([owner,branch,chapterId]);
}
function rememberCandidateView(candidate){
 if(candidate&&(!candidateScopeCurrent(candidate)||!candidate.source.chapter_id))return;
 ++candidateViewEpoch;
 const key=candidateViewKey(candidate?.source.chapter_id||activeChapter);
 const value=JSON.stringify(candidate?{run_id:candidate.ai_run_id,chapter_id:candidate.source.chapter_id}:null);
 try{sessionStorage.setItem(key,value);selectedCandidateFallback.delete(key)}
 catch{selectedCandidateFallback.set(key,value)}
}
function activeCandidate(){
 try{
  const key=candidateViewKey();
  let raw=selectedCandidateFallback.get(key);
  if(raw===undefined)try{raw=sessionStorage.getItem(key)}catch{}
  const selection=JSON.parse(raw??storage.get(cacheKey(':candidate-open'))??'null'),candidate=candidateStore.get(selection?.run_id);
  if(selection?.chapter_id===activeChapter&&isWritingCandidate(candidate)&&candidateScopeCurrent(candidate)&&candidate.source?.chapter_id===activeChapter)return candidate;
 }catch{}
 const latest=[...candidateStore.values()].reverse().find(item=>isWritingCandidate(item)&&candidateScopeCurrent(item)&&
  item.source.chapter_id===activeChapter&&!['accepted','rejected'].includes(item.decision))||null;
 // 后台找回的旧失败片段留在任务列表，避免自动撑开正文。主动打开和当前任务仍显示。
 return terminalCandidateFailure(latest)&&latest.ai_run_id!==aiDraft?.ai_run_id?null:latest;
}
const WRITING_META_BOUNDARY='(?=[\\s，,。！？:：；;]|$)';
const WRITING_META_PATTERN=new RegExp('^\\s*(?:'+[
 '我们(?:需要|要|得)(?:先)?分析(?:这个|本次|当前)?(?:写作任务|创作任务|续写任务|润色任务|任务要求|任务)',
 '我们得精心写一段','我们要(?:续写|润色|改写)','让我(?:先)?构思(?:情节|正文)',
 '让我(?:先)?构思(?:一个|一段)?(?:约|大约)?\\d+\\s*字的(?:续写|正文)',
 '我要(?:构造|设计|规划)(?:候选正文|续写段落|段落)',
 '下面我将(?:生成|输出)(?:续写|润色|改写)后的正文'
].map(pattern=>pattern+WRITING_META_BOUNDARY).join('|')+')');
function hasProviderValidationShape(candidate,validation){
 if(candidate?.mode==='offline')return true;
 if(!validation||typeof validation!=='object'||Array.isArray(validation))return false;
 const contract=validation.contract||validation.output_contract;
 const hasOwn=(key)=>Object.prototype.hasOwnProperty.call(contract||{},key);
 const nonNegativeIntegerOrNull=(value)=>value===null||
  (Number.isInteger(value)&&value>=0);
 return typeof validation.eligible==='boolean'&&
  typeof validation.protocol_complete==='boolean'&&
  Number.isInteger(validation.characters)&&validation.characters>=0&&
  Array.isArray(validation.issues)&&contract&&typeof contract==='object'&&!Array.isArray(contract)&&
  hasOwn('minimum_characters')&&nonNegativeIntegerOrNull(contract.minimum_characters)&&
  hasOwn('maximum_characters')&&nonNegativeIntegerOrNull(contract.maximum_characters)&&
  hasOwn('counting')&&typeof contract.counting==='string'&&
  hasOwn('source')&&typeof contract.source==='string';
}
function candidateOutputIssues(candidate){
 const validation=candidate?.output_validation;
 if(!validation||typeof validation!=='object'||Array.isArray(validation)){
  // Offline drafts are intentionally local and do not carry provider checks.
  // A provider (or legacy/unknown) draft must fail closed until the server
  // records the mechanical output validation for this exact run.
  if(['continue','polish'].includes(candidate?.task)&&candidate?.mode!=='offline')
   return ['候选缺少后端输出验证，请重新生成'];
  return [];
 }
 if(!hasProviderValidationShape(candidate,validation))
  return ['候选未通过后端完整性检查，请重新生成后再采纳'];
 const text=candidate.text||'';const chars=Array.from(text).filter(char=>!/\s/u.test(char)).length;
 const contract=validation.contract||validation.output_contract||{};
 const issues=[];
 const seenCodes=new Set();
 const textRecomputedCodes=new Set(['length_out_of_range','planning_contamination','empty_output']);
 const addIssue=(code,message)=>{
  if(!message||seenCodes.has(code))return;
  seenCodes.add(code);issues.push(message);
 };
 if(contract.minimum_characters!=null&&chars<contract.minimum_characters||
  contract.maximum_characters!=null&&chars>contract.maximum_characters){
  const requirement=contract.minimum_characters!=null&&contract.maximum_characters!=null?
   `${contract.minimum_characters}至${contract.maximum_characters}字`:contract.minimum_characters!=null?
    `不少于${contract.minimum_characters}字`:`不超过${contract.maximum_characters}字`;
  addIssue('length_out_of_range',`候选${chars}字，要求${requirement}`);
 }
 if(!text.trim())addIssue('empty_output','候选没有有效正文');
 const tagged=/^[ \t]*<\s*(?:think|analysis|reasoning)\s*>/im.test(text);
 const planning=['continue','polish'].includes(candidate.task)&&text.split(/\r?\n/).some(line=>{
  const trimmed=line.trimStart();if(!trimmed||`"'“”‘’「」『』﹁﹂‹›«»《》〈〉`.includes(trimmed[0]))return false;
  return /^\s*(?:#{1,6}\s*)?(?:思考过程|推理过程|创作思路|写作计划|分析|构思正文|Analysis|Reasoning|Planning)\s*(?:[:：]|$)/i.test(line)||
   /^\s*(?:我们需要(?:回答|创作|撰写|续写|控制字数)|用户要求(?:续写|写作|创作))/.test(line)||
   WRITING_META_PATTERN.test(line)||
   /^\s*(?:We need to|The user (?:asks|wants|requested))\b/i.test(line);
 });
 if(tagged||planning)addIssue('planning_contamination','候选包含明显的模型规划或思考标记，请整理后再采纳');
 const backendIssues=Array.isArray(validation.issues)?validation.issues:[];
 for(const issue of backendIssues){
  const code=typeof issue?.code==='string'&&issue.code?issue.code:`backend_issue_${issues.length}`;
  if(textRecomputedCodes.has(code))continue;
  const description=typeof issue?.description==='string'&&issue.description?
   issue.description:'候选输出未通过后端检查，请整理后再采纳';
  addIssue(code,description);
 }
 if(validation.protocol_complete===false&&!seenCodes.has('protocol_incomplete')){
  addIssue('protocol_incomplete','模型回复未具备完整正文协议证据，请重新生成后再采纳');
 }
 if(typeof validation.eligible!=='boolean'&&!issues.length){
  addIssue('validation_ineligible','候选未通过后端完整性检查，请重新生成后再采纳');
 }else if(validation.eligible===false&&!issues.length&&!backendIssues.length){
  addIssue('validation_ineligible','候选未通过后端完整性检查，请重新生成后再采纳');
 }
 return issues;
}
const AI_TASK_NAMES={continue:'续写',polish:'润色',outline:'故事总纲',scene:'场景计划',summary:'回顾与交接',
 check:'连续性检查',brainstorm:'创意方向',chapter_analysis:'章后记忆',semantic_review:'故事审稿'};
// 多轮续写的授权完全由作者勾选决定：这里只是请求默认值，服务端不默认开启。
const BUDGETED_CONTINUATION_DEFAULTS=Object.freeze({target_characters:3000,max_rounds:6,min_round_gain:50});
function formatBudgetCount(value){const number=Number(value);return Number.isFinite(number)?Math.trunc(number).toLocaleString('en-US'):'0'}
function continuationPlan(candidate){const plan=candidate?.budgeted_continuation;return plan&&typeof plan==='object'&&!Array.isArray(plan)?plan:null}
// 后端 target_range 发的是 {minimum,maximum} 字典；历史导出里也可能是 [lower,upper] 数组，两种都要能读。
function continuationRange(plan){
 const range=plan?.target_range;
 const lower=Number(Array.isArray(range)?range[0]:range?.minimum);
 const upper=Number(Array.isArray(range)?range[1]:range?.maximum);
 return {lower:Number.isFinite(lower)?lower:null,upper:Number.isFinite(upper)?upper:null};
}
function continuationVerdict(plan){
 const characters=Number(plan?.characters),{lower,upper}=continuationRange(plan);
 if(plan?.within_tolerance===false){
  if(upper!==null&&Number.isFinite(characters)&&characters>upper)return '超出容差';
  if(lower!==null&&Number.isFinite(characters)&&characters<lower)return '未达目标';
  return '未达目标';
 }
 if(plan?.within_tolerance===true)return '容差内';
 // 数据不全（旧报告没有 within_tolerance）：先用区间事实，再退回 target_reached，不把超冲说成达标。
 if(upper!==null&&Number.isFinite(characters)&&characters>upper)return '超出容差';
 if(lower!==null&&Number.isFinite(characters)&&characters<lower)return '未达目标';
 if(plan?.target_reached===true)return '达标';
 return '未达目标';
}
function continuationWarning(plan){
 const verdict=continuationVerdict(plan),{lower,upper}=continuationRange(plan),characters=Number(plan?.characters);
 if(!Number.isFinite(characters))return '';
 if(verdict==='超出容差'&&upper!==null)return `⚠ 超出目标区间：${formatBudgetCount(characters)} 字 > 上限 ${formatBudgetCount(upper)} 字，正文未裁剪`;
 if(verdict==='未达目标'&&lower!==null)return `⚠ 未达目标区间：${formatBudgetCount(characters)} 字 < 下限 ${formatBudgetCount(lower)} 字，正文未裁剪`;
 return '';
}
function continuationSummary(candidate){
 const plan=continuationPlan(candidate);
 if(!candidate?.complete||!plan||!Number.isInteger(plan.rounds))return '';
 return `共 ${plan.rounds} 轮 · ${formatBudgetCount(plan.characters)} 字 · 目标 ${formatBudgetCount(plan.target_characters)}（${continuationVerdict(plan)}）`;
}
function continuationProgress(candidate){
 if(!candidate||candidate.complete||terminalCandidateFailure(candidate))return '';
 const plan=continuationPlan(candidate),progress=candidate.progress&&typeof candidate.progress==='object'?candidate.progress:null;
 const characters=Number(progress?.characters),target=Number(progress?.target_characters??plan?.target_characters);
 if(progress&&Number.isFinite(characters)&&characters>0){
  const round=Number.isInteger(progress.round_index)?progress.round_index:1;
  const remaining=Number.isFinite(Number(progress.remaining_characters))?Number(progress.remaining_characters):
   Math.max(0,(Number.isFinite(target)?target:0)-characters);
  return `第 ${round} 轮 · 已写 ${formatBudgetCount(characters)} / ${formatBudgetCount(target)} 字 · 还差约 ${formatBudgetCount(remaining)} 字`;
 }
 if(Number.isFinite(target))return `目标 ${formatBudgetCount(target)} 字 · 计划 ${Number(progress?.max_rounds??plan?.max_rounds)||6} 轮`;
 return '';
}
function syncBudgetContinuationRow(){
 const row=document.querySelector('#aiBudgetRow');if(!row)return;
 row.hidden=(document.querySelector('#aiTask')?.value||'continue')!=='continue';
}
function isAnalysisCandidate(candidate){return ['chapter_analysis','semantic_review'].includes(candidate?.task)}
function terminalCandidateFailure(candidate){return ['failed','canceled','unknown','interrupted'].includes(candidate?.job_status)}
function candidateReadOnly(candidate){
 return !isWritingCandidate(candidate)||!candidate.complete||terminalCandidateFailure(candidate)||candidate.truncated||isAnalysisCandidate(candidate)||
  ['accepted','rejected'].includes(candidate?.decision)||!!candidate?.restored_read_only||!!candidate?.materials_read_only;
}
const candidateCacheFailures=new WeakSet();
// Only an explicit edit may overwrite a stored edit. A background queue refresh
// must never present an old in-memory copy as a newly typed draft.
const candidateEdits=new WeakMap();
const candidateEditConflicts=new WeakSet();
// 每个窗口另存自己最后一次手改。共享候选只记已包含的编辑编号，
// 使顺序接写可以同步，同时从同一稿起笔的两页则各自保留。
function candidateEditKey(item){
 const s=item.source||{};
 return cacheKey(':candidate-edit:'+JSON.stringify([item.ai_run_id,item.job_id,item.task,s.project_id,s.branch_id,
  s.chapter_id,s.source_revision_id,s.source_body_hash]));
}
function backUpCandidateEdit(item,editing){
 if(editing.recorded)return true;
 editing.id=crypto.randomUUID();
 editing.recorded=windowDrafts.write(candidateEditKey(item),JSON.stringify({id:editing.id,text:item.text}));
 return editing.recorded;
}
function windowCandidateCopy(key){
 try{
  const copy=JSON.parse(windowDrafts.read(key));
  if(typeof copy?.id==='string'&&typeof copy.text==='string')return copy;
 }catch{}
}
// 只回收本页已经查验过的副本。旧页的回执不能清除本页刚打下的新一句。
function releaseDecidedCandidateCopies(rows){
 const slot=windowDrafts.member('');
 for(const saved of rows){
  if(!['accepted','rejected'].includes(saved.decision)||!saved.author_edit_receipts?.[slot])continue;
  const key=candidateEditKey(saved),copy=windowCandidateCopy(key);
  if(copy?.id===saved.author_edit_receipts[slot])windowDrafts.discard(key);
 }
}
// 有的输入法先通知取消，再清除框内的组字。等最后一条输入到达再判断选区。
function compositionCancelPending(input,visible,range,event){
 return event.data===''&&range&&!range.deleted&&input.value!==visible&&
  input.value!==visible.slice(0,range.start)+visible.slice(range.end);
}
const candidateCompositions=new WeakMap();
function composingCandidate(item){
 return !!item&&candidateCompositions.get(document.querySelector('#aiOutput'))?.item===item;
}
function composingCandidateBinding(){
 return composingCandidate(aiDraft)?candidateCompositions.get(document.querySelector('#aiOutput')):null;
}
function bindCandidateOutput(output){
 if(!output)return;
 const current=item=>output.isConnected&&document.querySelector('#aiOutput')===output&&view==='editor'&&
  item===aiDraft&&candidateScopeCurrent(item)&&item.source.chapter_id===activeChapter;
 const keepEditing=()=>{if(current(aiDraft)&&aiBusy&&!candidateReadOnly(aiDraft))rememberCandidateView(aiDraft)};
 output.addEventListener('focus',keepEditing);
 output.addEventListener('compositionstart',()=>{
  if(!current(aiDraft)||candidateReadOnly(aiDraft))return;
  candidateCompositions.set(output,{item:aiDraft,visible:output.value,start:output.selectionStart,
   end:output.selectionEnd,direction:output.selectionDirection,refreshAfterComposition:false});
  keepEditing();
 });
 output.addEventListener('input',event=>{
  if(!current(aiDraft))return;
  // 预览字只在输入框里显示，不写入共享候选或当前窗口的恢复副本。
  const binding=candidateCompositions.get(output);
  if(binding||event.isComposing){
   if(binding&&event.inputType?.startsWith('delete')&&!event.inputType.includes('Composition'))binding.deleted=true;
   return;
  }
  editCandidateText(event);
  keepEditing();
 });
 output.addEventListener('compositionend',event=>{
  const binding=candidateCompositions.get(output);
  if(!binding)return;
  const {item,visible,start,end,direction}=binding;
  const left=visible.slice(0,start),right=visible.slice(end);
  const finish=()=>{
   if(candidateCompositions.get(output)!==binding)return;
   candidateCompositions.delete(output);
   if(!current(item))return;
   // 取消替换时，有些内核连最初的选区一起移除。明确的删除及真实选字不回填。
   if(event.data===''&&!binding.deleted&&start<end&&output.value===left+right){
    output.value=visible;
    output.setSelectionRange(start,end,direction);
   }
   if(output.value!==visible)editCandidateText({target:output});
   if(binding.refreshAfterComposition)setTimeout(()=>{
    if(!current(item))return;
    const focused=document.activeElement===output;
    const {value,selectionStart,selectionEnd,selectionDirection,scrollTop,scrollLeft}=output;
    render({keepLibraryFilter:true});
    const next=document.querySelector('#aiOutput');
    if(focused&&item===aiDraft&&next&&next!==output&&next.value===value&&
       (document.activeElement===document.body||document.activeElement===next)){
     next.focus({preventScroll:true});
     next.setSelectionRange(selectionStart,selectionEnd,selectionDirection);
     next.scrollTop=scrollTop;next.scrollLeft=scrollLeft;
    }
   },0);
  };
  // 结束事件有时早于最终的 input。等组件收到选字结果后再核对一次。
  if(event.data?output.value!==left+event.data+right:compositionCancelPending(output,visible,binding,event))setTimeout(finish,0);
  else finish();
 });
}
function recoverCandidateEdit(item,saved){
 if(!item?.complete||composingCandidate(item)||candidateEdits.has(item)||!candidateScopeCurrent(item))return false;
 const key=candidateEditKey(item),copy=windowCandidateCopy(key);
 if(!copy)return false;
 saved??=loadCandidates().get(item.ai_run_id);
 if(!saved?.complete||key!==candidateEditKey(saved)||item.originalText!==saved.originalText)return false;
 const receipt=saved.author_edit_receipts?.[windowDrafts.member('')];
 if(copy.text===saved.text||receipt===copy.id){
  if(receipt!==copy.id||copy.text!==saved.text||['accepted','rejected'].includes(saved.decision))
   windowDrafts.discard(key);
  return false;
 }
 item.text=copy.text;
 candidateEdits.set(item,{id:copy.id,recorded:true});
 flagCandidateConflict(item);
 return true;
}
function reviewWindowCandidate(item){
 if(item!==aiDraft||!candidateEditConflicts.has(item))return;
 const saved=loadCandidates().get(item.ai_run_id);
 const sameSource=row=>row?.complete&&candidateEditKey(row)===candidateEditKey(item)&&row.originalText===item.originalText;
 if(!sameSource(saved))return toast('暂时找不到同一来源的候选，请先复制本页修改。');
 const scope=currentWorkspace(),local=item.text;
 const box=document.createElement('dialog');
 box.className='modal';box.dataset.candidateConflictDialog='';
 box.setAttribute('aria-labelledby','candidateConflictHeading');
 box.setAttribute('aria-describedby','candidateConflictHelp');
 box.innerHTML=`<h3 id="candidateConflictHeading">核对两页的候选</h3>
  <div class="candidate-edit-columns">
   <label>本页修改<textarea readonly rows="6"></textarea></label>
   <label>另一页已保存的候选<textarea readonly rows="6"></textarea></label>
  </div>
  <p id="candidateConflictHelp" class="modal-help">改用另一页会清除本页修改，章节正文不变。需要保留两份文字时，请先另存并确认文件已保存。</p>
  <p class="form-error" role="alert"></p>
  <div class="modal-actions">
   <button type="button" class="ghost-btn" data-export-both>另存两份文字</button>
   <button type="button" class="ghost-btn danger-btn" data-use-shared>放弃本页，改用另一页</button>
   <button type="button" class="primary-btn" data-cancel autofocus>保留本页，返回</button>
  </div>`;
 const [first,second]=box.querySelectorAll('textarea');
 first.value=local;second.value=saved.text;
 box.querySelector('[data-cancel]').onclick=()=>box.close();
 // 另存当前对照窗里实际显示的两个版本，不改正文、冲突记录或候选状态。
 box.querySelector('[data-export-both]').onclick=()=>{
  try{
   downloadText('候选对照.txt',`【本页修改】\n${local}\n\n【另一页已保存的候选】\n${saved.text}`,'text/plain;charset=utf-8');
  }catch{
   box.querySelector('[role="alert"]').textContent='暂时无法另存，请分别复制两份文字。';
  }
 };
 box.querySelector('[data-use-shared]').onclick=()=>{
  const current=loadCandidates().get(item.ai_run_id);
  const error=box.querySelector('[role="alert"]');
  if(!isCurrentWorkspace(scope)||item!==aiDraft||item!==activeCandidate()||item.text!==local||!candidateEditConflicts.has(item)||
     !sameSource(current)||current.text!==saved.text||current.decision!==saved.decision){
   error.textContent='候选或作品已变化。请取消后重新核对。';return;
  }
  const key=candidateEditKey(item);
  windowDrafts.discard(key);
  if(windowDrafts.read(key)!==null){error.textContent='本页副本暂时无法清除，请先复制留存。';return}
  candidateEdits.delete(item);candidateEditConflicts.delete(item);candidateCacheFailures.delete(item);
  candidateStore.set(item.ai_run_id,current);
  box.close();editorSurface.presentCandidate(current);
 };
 box.addEventListener('close',()=>{
  box.remove();
  // 部分浏览器点击按钮时不会把焦点交给它。取消后让键盘能回到原入口。
  if(isCurrentWorkspace(scope)&&aiDraft===item&&candidateEditConflicts.has(item)&&!document.querySelector('dialog[open]'))
   document.querySelector('[data-candidate-conflict]:not([hidden])')?.focus({preventScroll:true});
 },{once:true});
 document.body.append(box);box.showModal();
}

function hasUnstoredCandidateEdits(){
 for(const draft of candidateStore.values()){
  if(candidateEdits.has(draft))return true;
 }
 return false;
}
function editCandidateText(event){
 if(candidateReadOnly(aiDraft)){editorSurface.presentCandidate(aiDraft);return}
 if(!candidateEdits.has(aiDraft))candidateEdits.set(aiDraft,{before:aiDraft.text});
 else candidateEdits.get(aiDraft).recorded=false;
 aiDraft.text=event.target.value;
 if(taskQueue.persist({immediate:true})&&!candidateEdits.has(aiDraft))candidateCacheFailures.delete(aiDraft);
 else{
  if(!candidateCacheFailures.has(aiDraft))toast(candidateEditConflicts.has(aiDraft)?
   '另一页也改了这份候选，本页内容未覆盖它。请先复制本页修改。':'候选修改暂时无法保存，请先复制留存');
  candidateCacheFailures.add(aiDraft);
 }
 editorSurface.presentCandidate(aiDraft);
}
function analysisCandidatePreview(candidate){
 const label=AI_TASK_NAMES[candidate.task];
 if(!candidate.complete)return candidate.error?`${label}未完成：${candidate.error}`:`${label}正在生成，完成后显示摘要。`;
 let result=candidate.analysis||candidate.story_review||candidate.structured;
 if(!result||typeof result!=='object'||Array.isArray(result)){
  try{result=JSON.parse(candidate.text||'')}catch{result={}}
 }
 if(!result||typeof result!=='object'||Array.isArray(result))result={};
 const payload=result.structured||result.payload||result;
 const text=value=>typeof value==='string'?value:typeof value?.text==='string'?value.text:'';
 if(candidate.task==='chapter_analysis'){
  const summary=text(result.summary||payload.summary),handoff=text(result.handoff||payload.handoff||payload.next_brief);
  const rows=result.candidates||payload.candidates||payload.items||[];
  const candidates=Array.isArray(rows)?rows.filter(item=>item&&typeof item==='object'):[];
  return [label,summary?`章节回顾：\n${summary}`:'',handoff?`下一章任务：\n${handoff}`:'',
   `记忆候选：${candidates.length} 条`,
   ...candidates.map((item,index)=>`${index+1}. ${item.name||item.title||item.attribute||'待确认事实'}`)].filter(Boolean).join('\n\n');
 }
 const rows=result.findings||result.issues||payload.findings||payload.issues||[];
 const findings=Array.isArray(rows)?rows.filter(item=>item&&typeof item==='object'):[];
 const notes=result.uncertainties||payload.uncertainties||[];
 const uncertainties=Array.isArray(notes)?notes.filter(note=>typeof note==='string'&&note.trim()):[];
 return [label,findings.length?`待处理问题：${findings.length} 个`:'暂未检出可处理的问题，仍需作者复核。',
  ...findings.map((item,index)=>`${index+1}. ${[item.title||item.category||item.kind,item.description||item.message].filter(Boolean).join('：')||'待复核问题'}`),
  ...uncertainties.map(note=>`待核实：${note}`)].join('\n\n');
}
function renderCandidateDetails(candidate){
 if(!isWritingCandidate(candidate))candidate=null;
 if(!setCurrentCandidate(candidate))return;
 recoverCandidateEdit(candidate,candidate);
 const conflict=document.querySelector('[data-candidate-conflict]');
 if(conflict){
  conflict.hidden=!candidateEditConflicts.has(candidate);
  conflict.onclick=()=>reviewWindowCandidate(candidate);
 }
 const decided=['accepted','rejected'].includes(candidate?.decision),analysis=isAnalysisCandidate(candidate);
 const taskName=candidate?.candidate_revision?`整理后的${AI_TASK_NAMES[candidate.task]||'正文'}`:AI_TASK_NAMES[candidate?.task]||'AI';
 const incomplete=terminalCandidateFailure(candidate);
 const preview=analysis&&!incomplete?analysisCandidatePreview(candidate):candidate?.text||'';
 const heading=document.querySelector('.ai-copilot h3');if(heading)heading.textContent=candidate?`${taskName}${analysis?'':'候选'}`:'AI 候选';
 const output=document.querySelector('#aiOutput');if(output){
  if(output.value!==preview&&!composingCandidate(candidate))output.value=preview;
  output.readOnly=candidateReadOnly(candidate);
  output.setAttribute('aria-label',analysis?`${taskName}摘要`:'AI 候选结果');
 }
 const status=document.querySelector('#aiStatus');
 const outputIssues=analysis?[]:candidateOutputIssues(candidate);
 // 多轮续写运行中不逐轮落 chunk：只在这里如实报「第几轮 / 已写多少字」，不画进度条。
 const continuation=candidate?.complete?continuationSummary(candidate):continuationProgress(candidate);
 const budgetWarning=candidate?.complete?continuationWarning(continuationPlan(candidate)):'';
 const continuationText=continuation?`${continuation} · 字数按非空白字符计${budgetWarning?` · ${budgetWarning}`:''}`:'';
 if(status)status.textContent=candidate?.restored_read_only?'恢复的候选仅供阅读，请按当前稿件生成新候选':decided?`${taskName} · ${candidate.decision==='accepted'?'已采纳':'已拒绝'} · 历史记录`:candidate?.materials_read_only?candidate.material_issue||'使用的资料已变化，候选仅供阅读，请生成新候选':candidate?(candidate.complete?
  outputIssues.length?`候选需要整理：${outputIssues.join('；')}${continuationText?` · ${continuationText}`:''}`:
   `${analysis?`${taskName}已生成`:'候选已准备好'} · ${candidate.model||'创作助手'}${candidate.truncated?' · 输出不完整，仅可阅读':''}${continuationText?` · ${continuationText}`:''}`:
  incomplete?`${taskName}${taskStatus(candidate.completion_state==='unknown'?'unknown':candidate.job_status)} · ${candidate.error||'任务未完整结束'} · ${candidate.text?'已保留片段，仅供阅读和复制':'没有已保存的片段'}`:
   candidate.error?`${taskName}未完成：${candidate.error}`:continuation?`${candidate.job_status==='queued'?'排队中':'正在生成'} · ${continuation}`:`${analysis?`${taskName}正在生成`:'正在生成'} · 已收到 ${Array.from(candidate.text||'').length} 字`):'';
 if(status){if(continuation)status.setAttribute('data-ai-progress',continuation);else status.removeAttribute('data-ai-progress');if(budgetWarning)status.setAttribute('data-ai-warning','true');else status.removeAttribute('data-ai-warning')}
 if(status&&decided&&candidate.retained_edit){
  status.textContent='操作已经完成。以下是另行保留的手改候选，仅供复制，请与正文核对。';
 }
 if(status&&candidateCacheFailures.has(candidate)&&(!decided||candidateEdits.has(candidate))){
  status.textContent=candidateEditConflicts.has(candidate)?
   '另一页也改了这份候选。请在候选文字上方核对两页，保留需要的修改。':
   '候选修改尚未保存，请先复制留存，关闭后可能丢失。';
 }
 const adopt=document.querySelector('#aiAdopt');if(adopt){
  adopt.textContent=analysis?`查看${taskName}`:'比较并采纳';
  adopt.disabled=!candidate?.complete||incomplete||candidate.truncated||outputIssues.length>0||decided||candidateReview.busy()||candidateEditConflicts.has(candidate)||!!candidate.restored_read_only||!!candidate.materials_read_only&&!analysis;
 }
 const clear=document.querySelector('#aiClear');
 if(clear){
  const label=candidate&&!candidate.complete&&!incomplete?'停止生成':'拒绝候选';
  if(clear.textContent!==label)clear.textContent=label;
  clear.disabled=!candidate||incomplete||decided||candidateEditConflicts.has(candidate)||!!candidate.restored_read_only;
 }
 const copy=document.querySelector('#aiCopy');if(copy)copy.disabled=!preview||analysis&&!candidate.complete&&!incomplete;
 renderAIProvenance(candidate);
 updateCandidateRevisionControls();
}
async function sha256(text){
 const buffer=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(text)));
 return [...new Uint8Array(buffer)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
function candidateCharacters(text){return Array.from(String(text||'')).filter(char=>!/\s/u.test(char)).length}
function candidateLengthRequirement(candidate){
 const contract=candidate?.output_validation?.contract||candidate?.output_validation?.output_contract||{};
 const minimum=contract.minimum_characters,maximum=contract.maximum_characters;
 return minimum!=null&&maximum!=null?`${minimum}至${maximum}字`:minimum!=null?`不少于${minimum}字`:
  maximum!=null?`不超过${maximum}字`:'沿用原任务要求';
}
function candidateScopeCurrent(candidate){
 const source=candidate?.source;
 return !!source&&source.project_id===requestedProject&&source.branch_id===(state.branch_id||state.project?.branch_id||'main');
}
function candidateRevisionKey(candidate){return JSON.stringify([candidate?.source?.project_id,candidate?.source?.branch_id,candidate?.ai_run_id])}
function candidateRevisionChild(candidate){
 if(!candidate?.ai_run_id)return null;
 const runId=candidate?.revision_request?.child_run_id;
 const saved=runId&&candidateStore.get(runId);
 return saved?.candidate_revision?.parent_run_id===candidate.ai_run_id&&candidateScopeCurrent(saved)?saved:
  [...candidateStore.values()].reverse().find(item=>
  item.candidate_revision?.parent_run_id===candidate?.ai_run_id&&candidateScopeCurrent(item));
}
function candidateRevisionReason(candidate){
 if(candidateEditConflicts.has(candidate))return '另一页也改了这份候选，请先核对两页的内容';
 if(!candidate||!['continue','polish'].includes(candidate.task))return '只支持整理续写或润色正文';
 if(candidate.restored_read_only)return '恢复的候选仅供阅读，请生成新候选';
 if(candidate.materials_read_only)return candidate.material_issue||'使用的资料已变化，请生成新候选';
 if(terminalCandidateFailure(candidate))return '未完成的片段仅供阅读和复制，不能整理';
 const validation=candidate.output_validation;
 if(!hasProviderValidationShape(candidate,validation))
  return '候选缺少后端输出验证，请重新生成';
 if(candidate.reasoning_observation?.requested_disabled&&(
  candidate.reasoning_observation?.nonempty_events>0||candidate.reasoning_observation?.invalid_events>0)){
  return candidate.reasoning_observation?.invalid_events>0?
   '回复与关闭思考设置不一致；思考字段类型无法校验，本候选仅供阅读，不会自动重新发送':
   '回复与关闭思考设置不一致；本候选仅供阅读，不会自动重新发送';
 }
 if(!candidate.complete||candidate.truncated||candidate.mode!=='provider'||candidate.safe_to_apply!==true||
  candidate.completion_state!=='complete'||candidate.finish_reason!=='stop'||!candidate.originalText?.trim()){
  return '请等待模型返回完整正文；离线或不完整候选不能整理';
 }
 if(candidate.decision!=='pending')return '这份候选已有采纳或拒绝记录';
 if(candidate.text!==candidate.originalText)return '候选已被手工编辑，请保留当前修改或生成新候选';
 const source=candidate.source,current=chapter(source?.chapter_id);
 if(!candidateScopeCurrent(candidate)||source.chapter_id!==activeChapter||!current)return '请回到候选的来源章节和版本';
 if(current.revision_id!==source.source_revision_id)return '原稿已修改，请按新稿生成候选';
 return '';
}
async function ensureCandidateRevisionCurrent(candidate){
 const reason=candidateRevisionReason(candidate);if(reason)throw new Error(reason);
 const source=candidate.source,current=chapter(source.chapter_id),body=current.body;
 if(await sha256(body)!==source.source_body_hash||candidateRevisionReason(candidate)||chapter(source.chapter_id)?.body!==body){
  throw new Error('原稿已修改，这份候选保留供参考；请按新稿生成候选');
 }
}
// 相同按钮、候选和原稿已核对时，后台重绘不应在按下和松开之间将按钮禁用。
// 这里只保留界面状态。点击整理和确认提交仍会重新核对原稿。
const verifiedRevisionButtons=new WeakMap();
async function updateCandidateRevisionControls(){
 const sequence=++revisionControlSeq,candidate=aiDraft,button=document.querySelector('#aiRevise');
 const original=document.querySelector('#aiOriginal');if(original){original.hidden=!candidate?.candidate_revision;original.disabled=!candidate?.candidate_revision?.parent_run_id}
 const host=document.querySelector('.ai-result-meta');host?.querySelector('[data-ai-revision]')?.remove();
 if(candidate?.candidate_revision&&host){
  const line=document.createElement('span');line.dataset.aiRevision='1';line.className='ai-provenance-line';
  line.textContent=`整理来源：原候选 ${candidate.candidate_revision.parent_characters??'未知'} 字 · 结果仍需作者比较并采纳`;
  host.prepend(line);
 }
 if(!button)return;
 const child=candidateRevisionChild(candidate),request=candidate?.revision_request;
 const recovering=request&&request.status!=='prepared';
 const busy=candidate&&(revisionInFlight.has(candidateRevisionKey(candidate))||revisionOpening.has(candidateRevisionKey(candidate)));
 button.textContent=child?'查看整理候选':recovering?'恢复整理任务':'整理候选';
 if(busy){button.disabled=true;button.title='正在核对整理任务，请稍候';return}
 if(child||recovering){button.disabled=!candidateScopeCurrent(candidate)||!!candidate.restored_read_only||terminalCandidateFailure(candidate);button.title='读取已有整理任务，不会自动再次调用模型';return}
 const reason=candidateRevisionReason(candidate);button.title=reason||'另行生成一份整理候选，单独计入模型用量';
 if(reason||!backendOnline){button.disabled=true;return}
 const previous=verifiedRevisionButtons.get(button),body=chapter(candidate.source.chapter_id).body,hash=candidate.source.source_body_hash;
 if(previous?.candidate===candidate&&previous.body===body&&previous.hash===hash){button.disabled=false;return}
 button.disabled=true;
 try{
  await ensureCandidateRevisionCurrent(candidate);
  if(sequence===revisionControlSeq&&candidate===aiDraft&&button.isConnected){
   verifiedRevisionButtons.set(button,{candidate,body,hash});
   button.disabled=false;
  }
 }catch(error){if(sequence===revisionControlSeq&&candidate===aiDraft)button.title=error.message}
}
// 队列、改写与对话面板共用一份候选表。任务号相同也要检查作品、版本、原章，
// 防止旧回调把作者编辑过的候选重新绑定到别的原稿。
function candidateIdentityMatches(previous,next){
 if(!previous)return true;
 if(previous.job_id&&next.job_id&&previous.job_id!==next.job_id)return false;
 if(previous.task&&next.task&&previous.task!==next.task)return false;
 return ['project_id','branch_id','chapter_id','source_revision_id','source_body_hash'].every(key=>{
  const a=previous.source?.[key],b=next.source?.[key];
  return !a||!b||a===b;
 });
}
function storeWritingCandidate(draft){
 if(!draft?.ai_run_id||!candidateScopeCurrent(draft)||!draft.source.chapter_id||
    !candidateIdentityMatches(candidateStore.get(draft.ai_run_id),draft))
  throw new Error('候选来源与当前稿件不一致，请在原作品的任务列表中重新核对');
 candidateStore.set(draft.ai_run_id,draft);taskQueue.persist();
}
function forgetWritingCandidate(key,row){
 if(candidateStore.get(key)!==row||row.retained_edit||candidateEdits.has(row))return false;
 return candidateStore.delete(key);
}
function flagCandidateConflict(item){candidateEditConflicts.add(item);candidateCacheFailures.add(item)}
function acknowledgeCandidateEdit(item,receipts){
 item.author_edit_receipts=receipts;
 item.author_edited=true;
 candidateEdits.delete(item);candidateCacheFailures.delete(item);candidateEditConflicts.delete(item);
}


function receiveCandidateJob(job){
 if(!isWritingCandidate(job)||!job.ai_run_id)return null;
 let draft=candidateStore.get(job.ai_run_id);
 const result=job.result||{},source=job.source||result.source||taskQueue.source(job.id)||draft?.source;
 const identity={source,job_id:job.id,task:job.task};
 if(!candidateScopeCurrent(identity)||!source?.chapter_id||!candidateIdentityMatches(draft,identity))return null;
 if(job.chapter_id&&source.chapter_id!==job.chapter_id)return null;
 if(job.source&&result.source&&!candidateIdentityMatches({source:job.source},{source:result.source}))return null;
 if(draft?.complete&&draft.job_status==='success'&&['running','queued'].includes(job.status))return draft;
 const savedDecision=job.author_decision||result.author_decision;
 const decision=['accepted','partial','edited'].includes(savedDecision)?'accepted':savedDecision==='rejected'?'rejected':draft?.decision||'pending';
 const metadata={candidate_revision:job.candidate_revision||result.candidate_revision||draft?.candidate_revision,
  restored_read_only:!!(job.restored_read_only||result.restored_read_only),
  materials_read_only:!!(job.materials_read_only||result.materials_read_only),
  material_issue:job.material_issue||result.material_issue||'',job_status:job.status,created_at:job.created_at||draft?.created_at,
  // 运行中只有 jobs/queue 投影带 progress；完成后由 result.budgeted_continuation 接管总结行。
  progress:job.progress&&typeof job.progress==='object'?job.progress:null,
  budgeted_continuation:job.result?.budgeted_continuation||job.budgeted_continuation||draft?.budgeted_continuation||null};
 if(!draft)draft={task:job.task,text:'',originalText:'',ai_run_id:job.ai_run_id,job_id:job.id,source,complete:false,last_seq:0};
 const incomplete=['canceled','failed','unknown','interrupted'].includes(job.status);
 if(job.result&&!draft.complete&&(job.status==='success'||incomplete)){
  const prose=['continue','polish'].includes(job.task)&&result.response_format==='json';
  const text=String(prose?result.structured?.content??(incomplete?result.text||'':''):
   result.text??(result.structured?JSON.stringify(result.structured,null,2):''));
  if(job.status==='success'||text){
   draft={...draft,...result,text,originalText:text,complete:job.status==='success',truncated:!!result.truncated,
    terminal_snapshot:incomplete,error:''};
  }else{
   const {text:emptyText,...details}=result;Object.assign(draft,details);
  }
 }
 Object.assign(draft,{...metadata,task:job.task,ai_run_id:job.ai_run_id,job_id:job.id,source,decision});
 if(incomplete){draft.complete=false;draft.safe_to_apply=false;draft.error=job.error||taskStatus(job.status)}
 // 从助手或任务详情收到的新候选可能尚未经过队列的定时保存。
 if(candidateStore.get(job.ai_run_id)!==draft)taskQueue.markPending();
 candidateStore.set(job.ai_run_id,draft);
 const parent=candidateStore.get(metadata.candidate_revision?.parent_run_id);
 if(parent){
  parent.revision_request={...parent.revision_request,parent_run_id:parent.ai_run_id,project_id:source.project_id,branch_id:source.branch_id,
   status:job.status,job_id:job.id,child_run_id:job.ai_run_id};
 }
 return draft;
}
async function recoverCandidateRevision(candidate){
 if(!candidateScopeCurrent(candidate))throw new Error('作品已切换，请回到候选的来源作品恢复任务');
 const scope=currentWorkspace(),{owner,branch}=scope;
 const response=await fetch(`${API_BASE}/ai/queue?limit=200`,{headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch}});
 const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'整理任务暂未读到，请稍后恢复');
 if(!isCurrentWorkspace(scope))throw new Error('作品已切换，回到原作品后可恢复整理任务');
 const rows=(data.jobs||[]).filter(isWritingCandidate);for(const job of [...rows].reverse())receiveCandidateJob(job);
 let child=candidateRevisionChild(candidate);
 const run=await readCandidateRun(candidate.ai_run_id,owner,branch),job=run.candidate_revision_child;
 if(!isCurrentWorkspace(scope))throw new Error('作品已切换，回到原作品后可恢复整理任务');
 if(job&&job.candidate_revision?.parent_run_id===candidate.ai_run_id){child=receiveCandidateJob(job);if(!rows.some(row=>row.id===job.id))rows.unshift(job)}
 taskQueue.persist();taskQueue.restore(rows);
 return child;
}
async function readCandidateRun(runId,owner=requestedProject,branch=state.branch_id||state.project?.branch_id||'main'){
 const generation=workspaceGeneration;
 const response=await fetch(`${API_BASE}/ai/runs/${encodeURIComponent(runId)}`,{headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch}});
 const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'原候选记录暂未读到，请稍后恢复');
 if(generation!==workspaceGeneration||owner!==requestedProject||branch!==(state.branch_id||state.project?.branch_id||'main'))throw new Error('作品已切换，请回到来源作品查看');
 if(data.job&&data.job.ai_run_id===runId)receiveCandidateJob(data.job);
 return data;
}
function currentRevisionView(candidate){
 const samePage=currentNavigation(),selection=candidateViewEpoch;
 return ()=>samePage()&&selection===candidateViewEpoch&&aiDraft===candidate;
}
async function reviseAI(){
 if(composingCandidate(aiDraft))return toast('请先完成候选选字，再继续操作');
 const candidate=aiDraft;if(!candidate)return;
 if(terminalCandidateFailure(candidate))return toast('未完成的片段仅供阅读和复制，不能整理');
 const key=candidateRevisionKey(candidate);if(revisionInFlight.has(key)||revisionOpening.has(key))return;
 const current=currentRevisionView(candidate);
 revisionOpening.add(key);updateCandidateRevisionControls();
 try{
  let child=candidateRevisionChild(candidate);
  if(candidate.revision_request&&candidate.revision_request.status!=='prepared'||child){
   child=await recoverCandidateRevision(candidate);
   if(!current())return;
   if(child){rememberCandidateView(child);editorSurface.presentCandidate(child);taskQueue.schedule(0);return}
  }
  await ensureCandidateRevisionCurrent(candidate);
  if(!current())return;
  if(!candidate.revision_request){
   const candidateHash=await sha256(candidate.originalText);
   await ensureCandidateRevisionCurrent(candidate);
   if(!current())return;
   candidate.revision_request={project_id:candidate.source.project_id,branch_id:candidate.source.branch_id,
    parent_run_id:candidate.ai_run_id,request_id:crypto.randomUUID(),notes:'',candidate_hash:candidateHash,status:'prepared'};
  }
  if(!taskQueue.persist())throw new Error('浏览器无法保存整理请求，请保持候选并检查浏览器存储后重试');
  showCandidateRevisionConfirmation(candidate);
 }catch(error){if(current())toast(error.message)}
 finally{revisionOpening.delete(key);updateCandidateRevisionControls()}
}
function showCandidateRevisionConfirmation(candidate){
 if(document.querySelector('[data-revise-dialog]'))return;
 const request=candidate.revision_request,source=candidate.source,retry=request.status!=='prepared';
 const range=source.mode==='append'?'原稿末尾续写':`原稿字符 ${source.range.start}至${source.range.end}`;
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.reviseDialog=candidate.ai_run_id;
 wrap.innerHTML=`<form class="modal author-form"><h3>${retry?'恢复同一整理请求':'整理候选'}</h3>
 <p class="modal-help">原候选 ${candidateCharacters(candidate.originalText)} 字 · 原要求 ${esc(candidateLengthRequirement(candidate))}<br>
 《${esc(chapter(source.chapter_id)?.title||'来源章节')}》 · ${esc(range)}</p>
 <p class="modal-help">这次整理会单独计入模型用量。原候选继续保留，整理结果需要您再次比较并采纳。</p>
 ${retry?'<p class="modal-help">暂未查到已保存的整理任务。确认后仅重发同一请求；已收到的请求不会重复生成。</p>':''}
 <label for="candidateRevisionNotes">整理要求（可选）</label><textarea id="candidateRevisionNotes" maxlength="2000" ${retry?'readonly':''}
 placeholder="例如：按原范围压缩，纠正人物持有物品，去掉写作思考">${escTextarea(request.notes||'')}</textarea>
 <p class="form-error" role="alert"></p><div class="modal-actions"><button class="ghost-btn" type="button" data-close>取消</button>
 <button class="primary-btn" type="submit" data-revise-submit>${retry?'确认重发同一请求':'确认整理一次'}</button></div></form>`;
 const current=currentRevisionView(candidate),visible=()=>wrap.isConnected&&current();
 const close=wrap.querySelector('[data-close]'),notes=wrap.querySelector('#candidateRevisionNotes');
 const form=wrap.querySelector('form'),button=wrap.querySelector('[data-revise-submit]'),message=wrap.querySelector('.form-error');
 document.body.append(wrap);close.onclick=()=>wrap.remove();
 notes.oninput=()=>{if(request.status==='prepared'){request.notes=notes.value;taskQueue.persist()}};
 let submitting=false,verifyOnly=false;
 form.onsubmit=async event=>{
  event.preventDefault();if(submitting)return;
  if(!visible()){wrap.remove();return}
  submitting=true;button.disabled=true;notes.readOnly=true;
  const key=candidateRevisionKey(candidate);revisionInFlight.add(key);updateCandidateRevisionControls();
  let sent=false;
  try{
   const recovered=await recoverCandidateRevision(candidate);
   if(!visible()){wrap.remove();return}
   if(recovered){wrap.remove();rememberCandidateView(recovered);editorSurface.presentCandidate(recovered);taskQueue.schedule(0);return}
   if(verifyOnly){wrap.remove();showCandidateRevisionConfirmation(candidate);return}
   await ensureCandidateRevisionCurrent(candidate);
   if(!visible()){wrap.remove();return}
   if(!backendOnline)throw new Error('连接恢复后才能整理，原候选继续保留');
   if(request.status==='prepared')request.notes=notes.value;
   if(Array.from(request.notes).length>2000)throw new Error('整理要求最多2000字');
   const body=chapter(source.chapter_id).body;
   // 本机保存可能排队。直到真正发送前都允许取消，发送后只能关闭并核对结果。
   const onSending=()=>{
    const reason=candidateRevisionReason(candidate);
    if(reason||body!==chapter(source.chapter_id)?.body)throw new Error(reason||'原稿已修改，请按新稿生成候选');
    if(candidateRevisionChild(candidate))throw new Error('这份候选已有整理结果，请重新核对');
    request.status='submitting';
    if(!taskQueue.persist()){request.status=retry?'awaiting_result':'prepared';throw new Error('整理请求未能保存在浏览器，本次尚未发送')}
    sent=true;close.textContent='关闭';message.textContent='整理请求已发送，关闭本窗口不会停止任务。';
   };
   const data=await durableOperation(`${API_BASE}/ai/runs/${encodeURIComponent(candidate.ai_run_id)}/revise`,'POST',{
    candidate_hash:request.candidate_hash,request_id:request.request_id,notes:request.notes||''},visible,null,onSending);
   if(!candidateScopeCurrent(candidate))throw new Error('作品已切换，整理任务已经保留，回到原作品后查看');
   const job=data.job;
   if(!job?.id||!job.ai_run_id||job.candidate_revision?.parent_run_id!==candidate.ai_run_id)
    throw new Error('整理任务身份尚未确认，请恢复任务后再操作');
   const child=receiveCandidateJob(job);
   if(!child)throw new Error('整理结果与原候选不一致，请先核对已有任务');
   taskQueue.persist();
   if(visible()){
    rememberCandidateView(child);editorSurface.presentCandidate(child);
    toast(data.idempotent?'已恢复原整理任务':'整理任务已保存，原候选继续保留');
   }
   wrap.remove();taskQueue.schedule(0);
  }catch(error){
   if(sent){
    request.status='awaiting_result';request.error=error.message;
    if(candidateScopeCurrent(candidate))taskQueue.persist();
    verifyOnly=true;button.textContent='核对并恢复整理任务';
   }
   if(!visible()){wrap.remove();return}
   message.textContent=sent?`提交结果尚未确认：${error.message}。请先核对已有任务。`:error.message;
   notes.readOnly=retry||verifyOnly;button.disabled=false;
  }finally{submitting=false;revisionInFlight.delete(key);updateCandidateRevisionControls()}
 };
}
async function showOriginalCandidate(){
 const child=aiDraft,parentId=child?.candidate_revision?.parent_run_id;if(!parentId)return;
 const here=currentNavigation();
 const current=()=>here()&&aiDraft===child&&child.candidate_revision?.parent_run_id===parentId;
 const owner=requestedProject,branch=state.branch_id||state.project?.branch_id||'main';
 try{
  let parent=candidateStore.get(parentId);
  if(!parent){await readCandidateRun(parentId,owner,branch);parent=candidateStore.get(parentId);taskQueue.persist()}
  if(!current())return;
  if(!parent?.originalText)throw new Error('当前任务列表没有原候选，请从来源作品的历史任务继续查看');
  const wrap=document.createElement('div');wrap.className='modal-backdrop';
  wrap.innerHTML=`<div class="modal candidate-modal" data-original-candidate><h3>原候选</h3>
   <p class="modal-help">${candidateCharacters(parent.originalText)} 字 · 原要求 ${esc(candidateLengthRequirement(parent))} · ${parent.decision==='pending'?'尚未采纳':parent.decision==='accepted'?'已采纳':'已拒绝'}<br>原候选和整理候选各自保留。</p>
   <pre class="prompt-preview" data-original-text>${esc(parent.originalText)}</pre>
   <div class="modal-actions"><button class="ghost-btn" data-close>返回整理候选</button></div></div>`;
  document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 }catch(error){if(current())toast(error.message)}
}
function captureSelection(){
 const body=document.querySelector('#chapterBody');if(!body)return;
 const raw=chapter()?.body;
 const source=raw&&MoyuSync.editorText(raw)===body.value?raw:body.value;
 savedSelection={chapter_id:activeChapter,start:MoyuSync.sourceOffset(source,body.selectionStart),
  end:MoyuSync.sourceOffset(source,body.selectionEnd),body:source};
 const line=document.querySelector('#selectionState');
 if(line)line.textContent=body.selectionEnd>body.selectionStart?`已选 ${Array.from(body.value.slice(body.selectionStart,body.selectionEnd)).length} 字`:'未选文字';
 editorSurface?.selectionChanged();
}
function candidateSource(task,c){
 const chars=Array.from(c.body);let start=0,end=chars.length,mode='structure';
 if(task==='continue'){start=end;mode='append'}
 if(task==='polish'){
  const selected=savedSelection?.chapter_id===c.id&&savedSelection.body===c.body&&savedSelection.end>savedSelection.start;
  if(selected){start=MoyuSync.codepointOffset(c.body,savedSelection.start);end=MoyuSync.codepointOffset(c.body,savedSelection.end)}
  else if(chars.length>12000)throw new Error('这一章较长，请先选中需要润色的段落，再生成候选');
  mode='replace';
 }
 return {project_id:requestedProject,branch_id:state.branch_id||state.project?.branch_id||'main',
  chapter_id:c.id,source_revision_id:c.revision_id,range:{start,end,quote:chars.slice(start,end).join('')},mode};
}
// Keep the traditional project key for the first writer. A second writer must
// never clear that draft when it saves, closes, or reconnects in a different tab.
function restoreInitialManuscript(){
 releaseDecidedCandidateCopies(candidateStore.values());
 state=load(readWindowValue(cacheKey(':active-branch'))||'');
 activeChapter=restoredChapter();
 confirmedState=loadConfirmed();
}
function openDraftCache(branch=''){
 const root=cacheKey();
 let key=root,baseline=null;
 try{
  const preferred=readWindowValue(root+':draft-slot');
  const matchesBranch=slot=>{
   if(!branch)return true;
   try{
    const saved=JSON.parse(storage.get(slot));
    return (saved?.branch_id||saved?.project?.branch_id||'main')===branch;
   }catch{return false}
  };
  const matches=slot=>!windowDrafts.liveWriter(storage.get(slot+':writer'))&&matchesBranch(slot);
  if(preferred?.startsWith(root+':draft:')&&storage.get(preferred+':dirty')==='1'&&matches(preferred))key=preferred;
  else if(!storage.get(root+':dirty')||!matches(root)){
   // Closing the browser disposes sessionStorage. Pending secondary drafts
   // are still discoverable after the primary one has been resolved.
   for(let i=0;i<localStorage.length;i++){
    const k=localStorage.key(i);
    if(k?.startsWith(root+':draft:')&&k.endsWith(':dirty')&&storage.get(k)==='1'&&matches(k.slice(0,-6))){key=k.slice(0,-6);break}
   }
   // 当前仍在编辑的窗口独占离线稿。新窗口至多看到已确认的基线，不能自动提交他人修改。
   if(key===root&&storage.get(root+':dirty')==='1'&&!matches(root)){
    if(matchesBranch(root)&&storage.get(root+':conflict')!=='1')baseline=root;
    key=root+':draft:'+crypto.randomUUID();
   }
  }
 }catch{}
 return {root,key,baseline,owner:storage.get(key+':writer'),pending:storage.get(key+':conflict')==='1',
  dirty:storage.get(key+':dirty')==='1'||key===KEY+':default-project'&&storage.get(DIRTY_KEY)==='1'};
}
function load(branch=''){
 draftHasContent=false;
 draftCache=openDraftCache(branch);
 if(draftCache.baseline){
  try{
   const local=normalizeState(JSON.parse(storage.get(draftCache.baseline)));
   const saved=local&&readDraftBase(draftCache.baseline,local);
   if(saved&&saved.project.id===(requestedProject||'default-project')&&
      (!branch||(saved.branch_id||saved.project.branch_id||'main')===branch)){
    draftHasContent=true;
    return saved;
   }
   if(!branch&&local)branch=local.branch_id||local.project.branch_id||'main';
  }catch{}
 }
 const cachedValues=[storage.get(draftCache.key)||(draftCache.key===KEY+':default-project'?storage.get(KEY):null),
  storage.get(draftCache.key+':base')];
 for(const raw of cachedValues)try{
  const cached=readCachedDraft(raw);
  if(branch&&cached&&(cached.branch_id||cached.project?.branch_id||'main')!==branch)continue;
  if(cached&&!cached._draftSharedBodies&&(!cached.project.id||cached.project.id===(requestedProject||'default-project'))){
   // 重新打开的离线稿也要立即认领，避免尚未联网时被第三个窗口当作待接管的旧稿。
   if(draftCache.dirty&&windowDrafts.markWriter()&&storage.set(draftCache.key+':writer',draftWriter))
    draftCache.owner=draftWriter;
   draftHasContent=true;return cached;
  }
 }catch{}
 const placeholder=MoyuSync.copy(starter);
 if(branch)placeholder.branch_id=branch;
 return placeholder;
}
function loadConfirmed(){
 if(!draftHasContent)return null;
 if(!draftCache.dirty&&!draftCache.pending)return MoyuSync.copy(state);
 return readDraftBase(draftCache.key,state);
}
function readDraftBase(key,local){
 try{
  const base=JSON.parse(storage.get(key+':base'));
  if(base?._draftSharedBodies){
   const bodies=new Map(local.chapters.map(c=>[c.id,c.body]));
   for(const c of base.chapters)if(c.body===undefined)c.body=bodies.get(c.id);
   delete base._draftSharedBodies;
  }
  if(base?.project?.id!==local.project.id||base?.branch_id!==local.branch_id)return null;
  const bodies=base._draftSentBodies,fields=base._draftSentFields;
  delete base._draftSentBodies;
  delete base._draftSentFields;
  const normalized=normalizeState(base);
  if(normalized&&key===draftCache.key&&(Array.isArray(bodies)||Array.isArray(fields))){
   const localById=new Map(local.chapters.map(c=>[c.id,c])),sent=new Map();
   const restore=(id,name,changed)=>{
    if(typeof id!=='string'||typeof name!=='string'||!Object.hasOwn(CHAPTER_DRAFT_LABELS,name)||typeof changed!=='boolean')return;
    if(!sent.has(id))sent.set(id,new Map());
    sent.get(id).set(name,changed?null:localById.get(id)?.[name]);
   };
   if(Array.isArray(bodies))for(const item of bodies)if(Array.isArray(item))restore(item[0],'body',item[1]);
   if(Array.isArray(fields))for(const item of fields)if(Array.isArray(item))restore(item[0],item[1],item[2]);
   draftCache.sentFields=sent;
  }
  return normalized;
 }catch{return null}
}
function encodeDraftBase(base){
 // The snapshot is for a three-way merge. Omit only identical chapter bodies,
 // restoring them from the local draft on load. Never omit a changed passage.
 const localById=new Map(state.chapters.map(c=>[c.id,c]));
 // 只记哪些栏目发出后又改过。正文沿用原有的章号与标记，不多存一份文字。
 const bodies=[],fields=[];
 for(const [id,values] of draftCache.sentFields||[]){
  for(const [name,value] of values){
   const changed=localById.get(id)?.[name]!==value;
   if(name==='body')bodies.push([id,changed]);
   else fields.push([id,name,changed]);
  }
 }
 return JSON.stringify({...base,_draftSentBodies:bodies.length?bodies:undefined,
  _draftSentFields:fields.length?fields:undefined,_draftSharedBodies:true,chapters:base.chapters.map(c=>
   c.body===localById.get(c.id)?.body?{...c,body:undefined}:c)});
}
function queueDraftCache(){
 // Coalesce bursts of typing. Switching books, hiding or closing the window
 // flushes immediately, including when the backend is unavailable.
 if(!draftTimer)draftTimer=setTimeout(()=>{if(!cacheDraft())saveIndicator()},100);
}
function isDirty(){return !confirmedState||!!draftCache?.sentFields?.size||!MoyuSync.sameDraft(state,confirmedState)}
function draftScopeMatches(){
 return draftCache?.root===cacheKey()&&(!state.project.id||state.project.id===(requestedProject||'default-project'));
}
function cacheDraft(){
 clearTimeout(draftTimer);draftTimer=null;
 // A failed first read leaves a placeholder, not an offline draft for this book.
 if(!draftHasContent)return true;
 if(!draftScopeMatches()){
  saveError='草稿与当前作品不一致，请先另存稿件';return false;
 }
 const dirty=!!mergePending||draftCache.pending||isDirty();
 if(storage.get(draftCache.key+':dirty')==='1'&&storage.get(draftCache.key+':writer')!==draftCache.owner){
  if(!dirty)return true;
  draftCache.key=draftCache.root+':draft:'+crypto.randomUUID();
 }
 const {key,root}=draftCache;
 const cleanRoot=!dirty&&storage.get(root+':dirty')!=='1';
 draftCache.dirty=dirty;
 // A reload may be offline. Retain the unresolved flag even before the remote
 // state becomes available to rebuild the conflict dialog.
 if(mergePending)draftCache.pending=true;
 if(!dirty){
  for(const suffix of [':dirty',':base',':writer',':conflict'])storage.remove(key+suffix);
  if(key===KEY+':default-project')storage.remove(DIRTY_KEY);
  draftCache.owner=null;
  if(key!==root){
   storage.remove(key);
   try{if(sessionStorage.getItem(root+':draft-slot')===key)sessionStorage.removeItem(root+':draft-slot')}catch{}
   if(storage.get(root+':dirty')==='1')return true;
   draftCache.key=root;
  }
 }
 // 旧窗口切书或旧读取迟到时，不能让同书同分支已确认的离线副本倒退。
 // 仅比较原本就已同步的主缓存，不阻拦待保存稿，也不改变分支选择。
 if(cleanRoot&&state.project.id&&Number.isSafeInteger(state.version))try{
  const saved=JSON.parse(storage.get(root));
  if(saved?.project?.id===state.project.id&&
     (saved.branch_id||saved.project.branch_id||'main')===(state.branch_id||state.project.branch_id||'main')&&
     Number.isSafeInteger(saved.version)&&saved.version>state.version&&
     !saved._draftSharedBodies&&normalizeState(saved))return true;
 }catch{}
 let ok=true;
 if(dirty){
  if(key!==root)try{sessionStorage.setItem(root+':draft-slot',key)}catch{}
  draftCache.owner=draftWriter;
  ok=windowDrafts.markWriter()&&storage.set(key+':writer',draftWriter)&&storage.set(key+':dirty','1');
  if(draftCache.pending)ok=storage.set(key+':conflict','1')&&ok;
  else storage.remove(key+':conflict');
 }
 // Only unresolved fields keep their common ancestor. Other fields already
 // reflect the remote changes and must not replay those changes after reload.
 const base=mergePending?mergePending.base:confirmedState;
 if(ok&&dirty)storage.remove(key+':base');
 if(ok)ok=storage.set(draftCache.key,JSON.stringify(state));
 if(ok&&dirty&&base)ok=storage.set(key+':base',encodeDraftBase(base));
 if(!ok)saveError='浏览器无法保留离线草稿，请保持页面打开并导出稿件';
 else if(dirty&&(!backendOnline||saveError||mergePending)&&globalThis.location?.protocol==='moyu:'&&nativeFetch){
  // 离线草稿写进网页缓存后，通知本窗口尽快写盘。无正文、路径或书库标识。
  void nativeFetch('/api/desktop/draft-flush',{method:'POST',headers:{'X-Moyu-Draft':'1'},keepalive:true}).catch(()=>{});
 }
 return ok;
}
function showDesktopRecovery(){
 // A native dialog's close event is asynchronous. A second save in the same
 // turn must not be swallowed by a closed dialog awaiting removal.
 const previous=document.querySelector('#desktopRecovery');
 if(previous?.open)return;
 previous?.remove();
 const box=document.createElement('dialog');
 box.id='desktopRecovery';box.className='modal';
 box.setAttribute('role','dialog');box.setAttribute('aria-labelledby','desktopRecoveryTitle');
 box.innerHTML=`<h3 id="desktopRecoveryTitle">本机写作服务已停止</h3>
  <p class="modal-help">现在无法保存到书库。先别关闭窗口，请另存新稿，打开文件确认内容后再重启墨屿。</p>
  <p class="modal-help">正文文件保留各章标题和原文。稿件副本还包含当前作品的设定等资料。未提交的表单内容请单独复制保存。</p>
  <p class="form-error" role="alert"></p>
  <div class="modal-actions">
   <button type="button" class="ghost-btn" data-stay>留在窗口</button>
   <button type="button" class="ghost-btn" data-save="json">另存稿件副本</button>
   <button type="button" class="primary-btn" data-save="txt">另存全书正文</button>
  </div>`;
 if(location.protocol==='file:'){
  box.querySelector('h3').textContent='另存网页草稿';
  box.querySelector('.modal-help').textContent='这里没有连接书库。清理浏览器数据可能丢失草稿，请把重要内容另存到电脑。';
 }
 const warning=box.querySelector('[role="alert"]');
 if(!draftHasContent)warning.textContent='当前没有已加载的稿件。';
 else if(!cacheDraft())warning.textContent='离线草稿也未能写入，请务必先另存。';
 else warning.textContent=chapterLengthError(state.chapters);
 box.querySelector('[data-stay]').onclick=()=>box.close();
 box.addEventListener('close',()=>box.remove(),{once:true});
 for(const button of box.querySelectorAll('[data-save]')){
  button.disabled=!draftHasContent;
  button.onclick=()=>{
   try{
    if(button.dataset.save==='json'){
     downloadText(exportFilename('draft.json'),JSON.stringify(state,null,2),'application/json;charset=utf-8');
    }else{
     // Preserve whitespace and author markup. A recovery copy is not a typeset export.
     const raw=[state.project.title,...state.chapters.map(c=>c.title+'\n\n'+c.body)].join('\n\n');
     downloadText(exportFilename('草稿.txt'),raw,'text/plain;charset=utf-8');
    }
   }catch{warning.textContent='未能创建文件，请保留窗口并手动复制需要的文字。'}
  };
 }
 document.body.append(box);box.showModal();
}
function desktopServiceStopped(){
 if(location.protocol!=='moyu:')return false;
 desktopOffline=true;backendOnline=false;hydrateSeq++;clearTimeout(syncTimer);
 saveIndicator();showDesktopRecovery();
 return true;
}
function retryBufferedDrafts(){
 windowDrafts.flush();
 document.querySelectorAll('[data-ma-note-status]').forEach(hint=>hint.dispatchEvent(new Event('moyu:check-draft')));
 saveIndicator();
}
function saveIndicator(){
 const el=document.querySelector('#saveState');if(!el)return;
 if(location.protocol==='file:'&&!mergePending){
  el.dataset.status=saveError?'error':'pending';
  el.textContent=saveError?'暂存失败 · 请另存':'网页草稿 · 另存';
  el.title=saveError||'未连接书库。点此另存正文或稿件副本';
  el.onclick=showDesktopRecovery;
  return;
 }
 if(desktopOffline){
  el.dataset.status='error';el.textContent='离线另存';el.title='写作服务已停止，点此另存当前稿件';
  el.onclick=showDesktopRecovery;
  return;
 }
 if(!mergePending&&!saveError&&activeTextComposition()){
  el.dataset.status='pending';el.textContent='正在选字…';el.title='选字完成后再保存';return;
 }
 if(!mergePending&&!saveError&&!syncInFlight&&!isDirty()&&windowDrafts.hasPending()){
  el.dataset.status='error';el.textContent='草稿暂存失败';el.title='本机仍有草稿未暂存，点此重试';
  el.onclick=retryBufferedDrafts;return;
 }
 el.dataset.status=mergePending?'conflict':saveError?'error':syncInFlight?'saving':isDirty()?'pending':'saved';
 el.textContent=mergePending?'有冲突，草稿已保留':saveError?saveError:syncInFlight?'正在保存…':
  isDirty()?(backendOnline?'有新文字待保存':'离线草稿待同步'):'已保存到本机';
 el.title=el.textContent;el.onclick=()=>mergePending?showMergeConflict():reconnect();
}
async function readServerState(projectId=requestedProject,branchId=state.branch_id||state.project?.branch_id||'main',signal){
 const response=await fetch(`${API_BASE}/state`,{signal,headers:{Accept:'application/json',
  'X-Moyu-Project':projectId,'X-Moyu-Branch':branchId}});
 const data=await response.json().catch(()=>({}));
 if(signal?.aborted)throw signal.reason||new Error('读取作品超时');
 if(!response.ok)throw new Error(data.error||`读取作品失败（${response.status}）`);
 const normalized=normalizeState(data);if(!normalized)throw new Error('作品数据格式异常，当前草稿已保留');
 if(projectId&&normalized.project.id!==projectId)throw new Error('读取的作品与当前选择不一致，当前草稿已保留');
 // 无作品编号时，服务可将已被删除的默认作品重定向到另一书及其主版本。
 if((projectId||normalized.project.id==='default-project')&&(normalized.branch_id||normalized.project.branch_id||'main')!==branchId)throw new Error('读取的作品版本不一致，当前草稿已保留');
 return normalized;
}
function currentEditorInput(input,binding){
 return input.isConnected&&document.querySelector('#'+input.id)===input&&view==='editor'&&
  binding.project_id===requestedProject&&binding.branch_id===(state.branch_id||state.project?.branch_id||'main')&&
  binding.chapter_id===activeChapter;
}
function setEditorInputValue(input,value,binding=editorInputBindings.get(input)){
 if(binding&&!currentEditorInput(input,binding))return;
 // 文本框统一按单换行显示。回执先转成显示文本再比较，避免选区跳走或误报组字冲突。
 if(input.tagName==='TEXTAREA')value=MoyuSync.editorText(value);
 const before=input.value;
 // 选字期间保留开始前的文字作为合并基线，即使另一窗口恰好写了相同的拼音。
 if(binding?.composing){binding.deferred=value!==binding.visible;return}
 if(before===value){if(binding){binding.visible=value;binding.deferred=false}return}
 const change=MoyuSync.changedRange(before,value),delta=change.replacement.length-(change.end-change.start);
 const position=offset=>{
  const point=MoyuSync.codepointOffset(before,offset);
  const next=point<change.start?point:point>=change.end?point+delta:
   point===change.start?change.start:change.start+change.replacement.length;
  return MoyuSync.utf16Offset(value,next);
 };
 const start=position(input.selectionStart),end=position(input.selectionEnd),direction=input.selectionDirection;
 const scrollTop=input.scrollTop,scrollLeft=input.scrollLeft;
 input.value=value;input.setSelectionRange(start,end,direction);input.scrollTop=scrollTop;input.scrollLeft=scrollLeft;
 if(binding){binding.visible=value;binding.deferred=false}
 if(input.id==='chapterBody')captureSelection();
}
function composingEditorBinding(){
 const input=document.activeElement,binding=editorInputBindings.get(input);
 return binding?.composing&&currentEditorInput(input,binding)?binding:null;
}
function bindEditorInputSync(input,field){
 if(!input)return;
 const binding={project_id:requestedProject,branch_id:state.branch_id||state.project?.branch_id||'main',
  chapter_id:activeChapter,field,visible:input.value,composing:false,deferred:false};
 editorInputBindings.set(input,binding);
 input.addEventListener('compositionstart',()=>{
  if(!binding.deferred&&currentEditorInput(input,binding))binding.visible=input.value;
  binding.composing=true;
  binding.range={start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection};
  saveIndicator();
 });
 input.addEventListener('compositionend',event=>{
  const range=binding.range;
  if(compositionCancelPending(input,binding.visible,range,event)){
   setTimeout(()=>{
    if(binding.range===range&&currentEditorInput(input,binding))finishComposition(event);
   },0);
  }else finishComposition(event);
 });
 function finishComposition(event){
  binding.composing=false;
  // 有的内核取消组字时会连同原选区一起移除。只恢复未确认的替换，明确删除照常处理。
  const range=binding.range;binding.range=null;
  if(event.data===''&&range&&range.end>range.start&&!range.deleted&&currentEditorInput(input,binding)&&
     input.value===binding.visible.slice(0,range.start)+binding.visible.slice(range.end)){
   input.setRangeText(binding.visible.slice(range.start,range.end),range.start,range.start,'select');
   input.setSelectionRange(range.start,range.end,range.direction);
  }
  // 有的内核把确认的汉字也标为组字输入，结束后不再发普通 input。
  // 已经落在光标前的确认文字立即处理。其他次序则等浏览器完成最后一次输入。
  const commit=()=>{
   if(input.value!==binding.visible)input.dispatchEvent(new Event('input',{bubbles:true}));
  };
  if(currentEditorInput(input,binding)&&event.data&&input.value.slice(input.selectionStart-event.data.length,input.selectionStart)===event.data)commit();
  setTimeout(()=>{
   if(!currentEditorInput(input,binding)||binding.composing)return;
   commit();
   const c=chapter(binding.chapter_id);
   if(c){setEditorInputValue(input,c[field]||'',binding);refreshEditorCounts(c)}
   saveIndicator();
   if(binding.readAfterComposition){
    binding.readAfterComposition=false;
    void hydrate();
   }
   if(binding.refreshAfterComposition){
    binding.refreshAfterComposition=false;
    render({keepLibraryFilter:true});
   }
   if(mergePending)showMergeConflict();
  },0);
 }
 input.addEventListener('input',event=>{
  if(!currentEditorInput(input,binding)){event.stopImmediatePropagation();return}
  // 选词过程仅留在原控件。正文、撤销记录、草稿缓存和书库都只接收确认后的文字。
  if(binding.composing||event.isComposing){
   if(binding.range&&event.inputType?.startsWith('deleteContent'))binding.range.deleted=true;
   event.stopImmediatePropagation();return;
  }
  const c=chapter(binding.chapter_id);if(!c)return;
  const visible=input.value,previous=binding.visible,remote=c[field]||'';
  const merged=binding.deferred?MoyuSync.mergeText(previous,visible,
   input.tagName==='TEXTAREA'?MoyuSync.editorText(remote):remote):{value:visible};
  if(merged.conflict&&!mergePending){
   const snapshot=MoyuSync.copy(state),base=MoyuSync.copy(snapshot);
   base.chapters.find(row=>row.id===c.id)[field]=previous;
   mergePending={base,remote:snapshot,conflicts:[{path:`chapters/${c.id}/${field}`,base:previous,local:visible,remote}]};
  }
  binding.visible=visible;
  const value=merged.conflict?visible:merged.value;
  if(merged.conflict){
   event.stopImmediatePropagation();
   if(field==='body')editorSurface.rememberUndo(c,value);
   c[field]=value;c.updated=Date.now();
   invalidateChapterReview(c);
   save();
   refreshEditorCounts(c);
   showMergeConflict();
   return;
  }
  setEditorInputValue(input,value,binding);binding.visible=input.value;
 },true);
}
function receiveState(remote,base=confirmedState){
 const before=MoyuSync.copy(state);
 const result=base?MoyuSync.merge(base,state,remote,{},draftCache?.sentFields):{value:remote,conflicts:[]};
 if(draftCache&&!result.conflicts.length)draftCache.sentFields=null;
 confirmedState=MoyuSync.copy(remote);
 state=result.value;draftHasContent=true;
 syncReferenceScope();
 const current=chapter();
 if(current)refreshChapterReviewPill(current);
 const status=document.querySelector('#chapterStatus');
 if(current&&status&&status.value!==current.status)status.value=current.status;
 if(current)for(const [id,key] of Object.entries({chapterBody:'body',chapterTitle:'title',...CHAPTER_PLAN_FIELDS})){
  const input=document.querySelector('#'+id);const value=current[key]||'';
  if(input)setEditorInputValue(input,value);
 }
 const editor=document.querySelector('#chapterBody');
 if(current&&editor&&!editorInputBindings.get(editor)?.deferred){
  const libraryChanged=before.chapters.length!==state.chapters.length||before.chapters.some((prev,i)=>{
   const next=state.chapters[i];
   return prev.id!==next.id||prev.volume_id!==next.volume_id||
    (prev.id!==current.id&&(prev.body!==next.body||prev.title!==next.title||prev.status!==next.status));
  });
  const prev=before.chapters.find(c=>c.id===current.id);
  if(libraryChanged||prev?.body!==current.body||prev?.title!==current.title||prev?.status!==current.status||
     before.project.goal!==state.project.goal){
   refreshEditorCounts(current,libraryChanged||before.project.goal!==state.project.goal);
  }
 }
 if(result.conflicts.length){
  const next={base:result.conflictBase,remote:MoyuSync.copy(remote),conflicts:result.conflicts};
  // 重连可能读回完全相同的稿件。仅在基线、书库稿（含版本）和所有冲突逐项相同时，
  // 沿用原冲突对象，保住本页暂缓的手动稿。任何一项变化仍须重新核对。
  if(!MoyuSync.sameDraft(mergePending,next)){
   if(mergePending&&base===mergePending.base)carryMergeDrafts(next);
   mergePending=next;
  }
 }
 cacheDraft();saveIndicator();updateCandidateRevisionControls();
 return {changed:!MoyuSync.equal(before,state),conflicts:result.conflicts};
}
// 定时重连、恢复联网和点击保存状态可以同时发生。只复用同一作品及分支的读取，
// 明确要求刷新（例如保存后读回）仍要发新请求，旧响应不能覆盖它。
let pendingHydration=null;
let renderedFormScope=null;
function refreshProjectHeader(){
 const {key}=syncReferenceScope();
 if(key!==storyScopeKey){
  storyScopeKey=key;storyLoaded=false;storyLoadedChapter=null;storyMap=emptyStoryMap();++storyRefreshSequence;
 }
 const added=captureMemories();setCurrentCandidate(activeCandidate());
 document.querySelector('#projectTitle').textContent=state.project.title;document.querySelector('#projectTitle').title=state.project.title;document.querySelector('#projectMeta').textContent=`${state.chapters.length} 章 · ${words()} 字`;
 return added;
}
function renderAfterStateRead(){
 // 主模型和助手设置会分别到达。任一表单已挂载就保留它，切换作品或分支时重建页面。
 const form={settings:'#settingsHost #modelSettings, #agentSettingsHost #agentConnectionSettings',prompts:'[data-prompt-root] [data-prompt-filter]',search:'#searchInput'}[view];
 if(form&&renderedFormScope&&isCurrentWorkspace(renderedFormScope)&&document.querySelector(form)){
  if(refreshProjectHeader())save();
  updateTaskCount();
  // 主模型首次读取失败时，只重读这一部分。助手表单可能已有输入，不能重建整页。
  if(view==='settings')document.querySelector('#settingsHost [data-author-reload]')?.click();
  if(view==='search')refreshSubmittedSearch();
 }else render({keepLibraryFilter:true});
 saveIndicator();
}
async function hydrate(){
 if(location.protocol==='file:')return false;
 const sequence=++hydrateSeq;
 const active={sequence,scope:currentWorkspace(),promise:hydrateWorkspace(sequence)};
 pendingHydration=active;
 try{return await active.promise}
 finally{if(pendingHydration===active)pendingHydration=null}
}
async function hydrateWorkspace(sequence){
 const wasOnline=backendOnline,readBase=confirmedState;let owner=requestedProject;
 const readSent=draftCache?.sentFields,readingDuringWrite=!!syncPromise;
 const branch=state.branch_id||state.project?.branch_id||'main';
 const current=()=>sequence===hydrateSeq&&owner===requestedProject&&
  branch===(state.branch_id||state.project?.branch_id||'main');
 try{
  // 重连会等这次读取。回复头已到但正文被截断时，也必须结束等待并允许再次连接。
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),30000);
  let remote;
  try{
   remote=await readServerState(owner,branch,controller.signal);
   // 服务可能先写完本窗草稿，另一窗口接着修改，最后本窗才收到保存回执。
   // 等已发出的写入确认后，再以确认稿为基准处理本次读回。等待也受上面的读取时限约束。
   const writing=syncPromise||activeOperation;
   if(writing&&current()){
    const timeout=new Promise((_,reject)=>{
     controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true});
    });
    await Promise.race([writing,timeout]);
   }
   // 写入回执中断后，写入前或写入时发起的旧读取不足以确认保存结果。
   if(current()&&draftCache?.sentFields?.size&&(readingDuringWrite||readSent!==draftCache.sentFields)){
    remote=await readServerState(owner,branch,controller.signal);
   }
  }
  catch(error){
   if(controller.signal.aborted)throw new Error('读取作品超时，保留当前草稿，稍后将自动重试');
   throw error;
  }finally{clearTimeout(timer)}
  if(!current())return false;
  // 读取期间本页可能已经成功保存。旧回复不能让正文和保存基线一起倒退。
  if(confirmedState!==readBase&&confirmedState?.project?.id===owner&&
     Number.isSafeInteger(confirmedState?.version)&&Number.isSafeInteger(remote.version)&&
     remote.version<confirmedState.version)return true;
  if(remote.empty_workspace&&!owner){
   if(!state.empty_workspace)return bookNavigation.emptyShelf();
   backendOnline=true;saveError='';saveIndicator();return true;
  }
  if(!owner){
   // 默认作品已删除时，无编号的读取也会返回另一部作品。先取回那部作品的离线稿。
   owner=remote.project.id;
   if(draftCache?.root!==KEY+':'+owner){
    if(!bookNavigation.preserveDraft())return false;
    bookNavigation.activate(owner,remote.branch_id||remote.project.branch_id||'main');
    void bookNavigation.refreshModels();
    if(!current()||branch!==(remote.branch_id||remote.project.branch_id||'main'))return hydrate();
   }else{
    requestedProject=owner;storage.set(CURRENT_PROJECT_KEY,owner);
    void bookNavigation.refreshModels();
   }
  }
  if(!draftScopeMatches())throw new Error('当前作品与离线稿不一致，请先另存稿件');
  backendOnline=true;saveError='';
  // 另一窗口删除本章时，等本页选字完成再读回，以确认后的文字处理删改冲突。
  const composing=composingEditorBinding();
  if(composing&&!remote.chapters.some(c=>c.id===composing.chapter_id)){
   composing.readAfterComposition=true;return true;
  }
  // Dirty status belongs to this document. Another tab can change the shared
  // cache flag while we still have unsaved text in memory.
  const pending=draftHasContent&&(mergePending||draftCache.pending);
  const dirty=draftHasContent&&(pending||draftCache.dirty||isDirty());
  const base=mergePending?mergePending.base:confirmedState;
  if(pending&&(!base||!MoyuSync.merge(base,state,remote,{},draftCache.sentFields).conflicts.length)){
   const next={base:null,remote:MoyuSync.copy(remote),conflicts:[{path:'作品草稿',local:MoyuSync.copy(state),remote:MoyuSync.copy(remote)}]};
   carryMergeDrafts(next);
   mergePending=next;
   cacheDraft();
  }else if(base&&(dirty||composing))receiveState(remote,base);
  else if(dirty&&!confirmedState&&state.version===remote.version){
   confirmedState=MoyuSync.copy(remote);state.version=remote.version;state.head_revision=remote.head_revision;cacheDraft();
  }else if(dirty&&!confirmedState){
   mergePending={base:null,remote:MoyuSync.copy(remote),conflicts:[{path:'作品草稿',local:MoyuSync.copy(state),remote:MoyuSync.copy(remote)}]};
  }else{state=remote;draftHasContent=true;confirmedState=MoyuSync.copy(remote);cacheDraft()}
  if(!chapter())selectWorkspaceChapter(restoredChapter());
  renderAfterStateRead();if(mergePending)showMergeConflict();else if(isDirty())await syncBackend();
  // The shelf can supersede the first state request when it selects a book.
  // Start polling with the winning response, including after a reconnect.
  if(current()&&backendOnline&&requestedProject&&(!wasOnline||!taskQueue.scheduled()))taskQueue.schedule(0);
  return current();
 }catch(error){
  if(current()){
   backendOnline=false;saveError=error.message;saveIndicator();
   const missingBranch=/branch not found/i.test(error.message);
   if(owner&&(missingBranch||view!=='library'&&/project not found|作品不存在/i.test(error.message))){
    await bookNavigation.refreshProfile(owner,{recover:true,missingBranch});
   }
  }
  return false;
 }
}
async function reconnect(){
 if(desktopOffline)return;
 if(syncInFlight)return syncPromise;
 if(pendingHydration?.sequence===hydrateSeq&&isCurrentWorkspace(pendingHydration.scope))return pendingHydration.promise;
 saveError='';await hydrate();bookNavigation.refreshModels();
}
// 服务可能已写入，但回复头或正文迟迟没有送达。停止等待，重连时先读取再核对。
async function writeDraft(payload,headers,scope){
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),30000);
 try{
  const response=await fetch(`${API_BASE}/state`,{method:'PUT',headers,body:JSON.stringify(payload),signal:controller.signal});
  const data=await response.json().catch(()=>({}));
  if(controller.signal.aborted)throw controller.signal.reason;
  if(response.status===409&&isCurrentWorkspace(scope)){
   const latest=await readServerState(scope.owner,scope.branch,controller.signal);
   return {response,data,latest};
  }
  return {response,data};
 }catch(error){
  if(isCurrentWorkspace(scope)){
   backendOnline=false;
   saveError=controller.signal.aborted?'保存确认超时，已保留草稿，重连后核对':'连接中断，草稿已保留，恢复连接后继续保存';
  }
  return null;
 }finally{clearTimeout(timer)}
}
// 比对发出时的完整稿件。长篇请求可能省略未改的正文，等待期间编辑器也可能已继续输入。
function matchesDraftReceipt(sent,remote,base,previous,names){
 if(!Number.isSafeInteger(remote.version)||remote.version<(base?.version??0)||
    !sent.chapters.length||remote.chapters.length!==sent.chapters.length)return false;
 const wanted=sent.project,saved=remote.project;
 if(saved.title!==(wanted.title||'未命名长篇')||saved.summary!==(wanted.summary||'')||saved.genre!==(wanted.genre||'')||
    saved.goal!==Math.trunc(wanted.goal??50000)||saved.book_status!==(wanted.book_status||'writing'))return false;
 if(!MoyuSync.matchesDraftReferences(sent,remote))return false;
 return sent.chapters.every((chapter,index)=>{
  const received=remote.chapters[index],old=previous.get(chapter.id);
  if(received.id!==chapter.id||!received.revision_id||typeof received.revision_id!=='string')return false;
  // 只有标题、正文变动才会新建修订。状态、场景计划等单独变更可以保留原修订。
  if(old?.revision_id===received.revision_id&&(old.title!==chapter.title||old.body!==chapter.body))return false;
  return names.every(key=>received[key]===(chapter[key]??old?.[key]??'')||
   (!old&&key!=='body'&&key!=='title'&&!Object.hasOwn(chapter,key))||
   (key==='title'&&!old&&!chapter.title&&received.title==='未命名章节'));
 });
}
async function syncBackend(){
 clearTimeout(syncTimer);
 const taskScope=currentWorkspace();
 if(syncPromise){await syncPromise;return isCurrentWorkspace(taskScope)&&!isDirty()&&!mergePending}
 if(!backendOnline||mergePending||independentWrite){saveIndicator();return false}
 syncInFlight=true;saveIndicator();
 const writing=(async()=>{
  let attempts=0;
  while(isDirty()&&!mergePending&&backendOnline&&attempts++<12){
   if(!draftScopeMatches()||confirmedState?.project?.id&&confirmedState.project.id!==requestedProject){
    saveError='当前草稿与作品不一致，已暂停保存';break;
   }
   const lengthError=chapterLengthError(state.chapters);
   if(lengthError){saveError=lengthError;break}
   const sent=MoyuSync.copy(state),scope=currentWorkspace();
   const base=MoyuSync.copy(confirmedState);
   const headers={'Content-Type':'application/json'};
   if(base?.version!==undefined)headers['X-Moyu-Expected-Head']=String(base.version);
   if(base?.head_revision)headers['X-Moyu-Branch-Expected-Head']=base.head_revision;
   const payload={...MoyuSync.compactState(sent,base),version:base?.version,full_state:true,expected_head:base?.head_revision??null};
   // 回执丢失后，要区分“从未改过”和“发送后又撤销”。逐栏登记，互不牵连。
   const previous=new Map(base?.chapters.map(c=>[c.id,c]));
   const names=Object.keys(CHAPTER_DRAFT_LABELS);
   draftCache.sentFields=new Map();
   for(const c of sent.chapters){
    const old=previous.get(c.id);
    if(!old)continue;
    for(const name of names)if(old[name]!==c[name]){
     if(!draftCache.sentFields.has(c.id))draftCache.sentFields.set(c.id,new Map());
     draftCache.sentFields.get(c.id).set(name,c[name]);
    }
   }
   const receipt=await writeDraft(payload,headers,scope);
   if(!receipt||!isCurrentWorkspace(scope))break;
   const {response,data}=receipt;
   if(response.status===409){
    receiveState(receipt.latest,base);
    if(mergePending)showMergeConflict();
    continue;
   }
   if(!response.ok){
    if(response.status>=500&&draftCache.sentFields.size)backendOnline=false;
    else draftCache.sentFields=null;
    saveError=data?.error||`保存失败（${response.status}），草稿已保留`;break
   }
   const remote=normalizeState(data);
   if(!remote||remote.project.id!==scope.owner||(remote.branch_id||remote.project.branch_id||'main')!==scope.branch||
      !matchesDraftReceipt(sent,remote,base,previous,names)){
    backendOnline=false;
    saveError='保存回应的作品、版本或格式异常，正在保留当前草稿';break;
   }
   draftCache.sentFields=null;receiveState(remote,sent);saveError='';
  }
 })();
 syncPromise=writing;
 try{await writing}finally{
  if(syncPromise===writing){syncPromise=null;syncInFlight=false;cacheDraft();saveIndicator()}
 }
 if(!isCurrentWorkspace(taskScope))return false;
 if(isDirty()&&backendOnline&&!saveError&&!mergePending&&!independentWrite)syncTimer=setTimeout(syncBackend,180);
 return !isDirty()&&!mergePending&&!saveError;
}
// 手写内容独立于书稿，只在当前页面的这次未解决冲突中保留。
const mergeManualDrafts=new WeakMap();
function keepPreviousMerge(drafts,item){
 const {path,label,text}=item;
 if(!drafts.previous.some(old=>old.path===path&&old.text===text))drafts.previous.push({path,label,text});
}
// 仅沿未决冲突的重读路径传递。换版本或改为整书核对时，旧手写只供查看。
function carryMergeDrafts(next){
 const held=mergeManualDrafts.get(mergePending);
 if(!held||!isCurrentWorkspace(held.scope))return;
 // 旧窗口的放弃操作不得清除新一轮待核对稿件。
 const drafts={scope:held.scope,active:new Map(),previous:held.previous.slice()};
 for(const item of held.active.values())keepPreviousMerge(drafts,item);
 mergeManualDrafts.delete(mergePending);
 mergeManualDrafts.set(next,drafts);
}
function showMergeConflict(){
 if(!mergePending||composingEditorBinding()||document.querySelector('[data-merge-dialog]'))return;
 const pending=mergePending,scope=currentWorkspace();
 const origin=document.activeElement,stillHere=currentNavigation();
 const selection=typeof origin?.selectionStart==='number'?{
  value:origin.value,start:origin.selectionStart,end:origin.selectionEnd,direction:origin.selectionDirection,
  top:origin.scrollTop,left:origin.scrollLeft
 }:null;
 const wrap=document.createElement('dialog');wrap.className='modal conflict-modal';
 wrap.setAttribute('aria-labelledby','mergeHeading');
 wrap.setAttribute('aria-describedby','mergeHelp');
 const localValue=item=>{
  if(item.kind==='chapter-order')return state.chapters.map(c=>c.id);
  if(!pending.base)return state;
  let value=state;
  for(const part of item.path.split('/'))value=Array.isArray(value)?value.find(row=>row?.id===part):value?.[part];
  return value;
 };
 const held=mergeManualDrafts.get(pending);
 const drafts=held&&isCurrentWorkspace(held.scope)?held:{scope,active:new Map(),previous:[]};
 mergeManualDrafts.set(pending,drafts);
 for(const item of pending.conflicts){
  item.local=MoyuSync.copy(localValue(item));
  const old=drafts.active.get(item.path);
  if(old&&(old.local!==item.local||old.remote!==item.remote)){
   keepPreviousMerge(drafts,old);
   drafts.active.delete(item.path);
  }
 }
 wrap.dataset.mergeDialog='1';
 // 章节状态只能选已有值，避免填入书库无法接受的自定义状态。
 const manual=item=>typeof item.local==='string'&&typeof item.remote==='string'&&
  !/^chapters\/[^/]+\/status$/.test(item.path);
 const label=item=>{
  if(item.kind==='chapter-order')return '章节顺序（仅选择章序，两边的文字分别合并）';
  const [type,id,name]=item.path.split('/');
  if(type!=='chapters'||!Object.hasOwn(CHAPTER_DRAFT_LABELS,name))return item.path;
  const index=state.chapters.findIndex(c=>c.id===id);
  return index<0?item.path:`第 ${index+1} 章 · ${state.chapters[index].title||'未命名章节'} · ${CHAPTER_DRAFT_LABELS[name]}`;
 };
 const display=(item,value)=>{
  if(item.kind!=='chapter-order')return typeof value==='string'?value:JSON.stringify(value,null,2)??'（已删除）';
  const titles=new Map([...pending.remote.chapters,...state.chapters].map(row=>[row.id,row.title]));
  return value.map((id,index)=>`${index+1}. ${titles.get(id)||'未命名章节'}`).join('\n');
 };
 const previous=drafts.previous.length?`<section data-merge-previous aria-label="旧整理稿">
  <strong>旧整理稿（只读）</strong>
  <p class="modal-help">原稿已变化。以下旧稿只供选中复制、另存，不会自动合并或导出。放弃本次整理稿不影响本区。完成合并、切换作品或分支、离开本页或刷新后不再保留。</p>
  ${drafts.previous.map(old=>`<label><span data-merge-previous-label>${esc(old.label)}${old.text===''?'（整理时已清空）':''}</span>
   <textarea data-merge-previous-text readonly rows="4">${escTextarea(old.text)}</textarea></label>`).join('')}
  <button type="button" data-merge-previous-discard class="ghost-btn danger-btn">放弃全部旧整理稿</button>
  <div data-merge-previous-confirm role="group" aria-label="确认放弃全部旧整理稿" hidden>
   <p class="modal-help">确认放弃以上全部旧整理稿？此操作无法恢复，不会改动正文或当前整理稿。</p>
   <div class="modal-actions"><button type="button" data-merge-previous-cancel class="ghost-btn">取消</button><button type="button" data-merge-previous-confirm-yes class="ghost-btn danger-btn">确认放弃旧整理稿</button></div>
  </div>
 </section>`:'';
 wrap.innerHTML=`<h3 id="mergeHeading" tabindex="-1" autofocus>两份修改需要合并</h3>
 <p class="modal-help" id="mergeHelp">两处同时改到了同一内容。两份文字都已保留，选择后再保存。手动整理的文字仅在本页同一次冲突未变化时暂存，刷新前请先复制。</p>
 <p class="form-error" role="alert" tabindex="-1" data-merge-notice></p>
 <button type="button" class="ghost-btn danger-btn ai-hidden" data-merge-discard hidden disabled>放弃整理稿并暂缓</button>
 <div class="conflict-list">${previous}${pending.conflicts.map((item,i)=>`<section class="conflict-item" data-conflict-index="${i}">
 <strong>${esc(label(item))}</strong><div class="conflict-columns"><label>本页草稿<textarea readonly>${escTextarea(display(item,item.local))}</textarea></label>
 <label>本机已保存稿<textarea readonly>${escTextarea(display(item,item.remote))}</textarea></label></div>
 <label>合并方式<select data-merge-choice><option value="local">保留本页修改</option><option value="remote">采用已保存修改</option>${manual(item)?'<option value="manual">手动整理文字</option>':''}</select></label>
 <textarea data-merge-text class="ai-hidden" aria-label="手动整理第 ${i+1} 项">${escTextarea(typeof item.local==='string'?item.local:'')}</textarea></section>`).join('')}</div>
 <div class="modal-actions"><button class="ghost-btn" data-backup>导出本页草稿</button><button class="ghost-btn" data-close>稍后处理</button><button class="primary-btn" data-merge>合并并保存</button></div>`;
 const heading=wrap.querySelector('#mergeHeading');
 const rows=Array.from(wrap.querySelectorAll('[data-conflict-index]'),(row,i)=>{
  const item=pending.conflicts[i],select=row.querySelector('select'),input=row.querySelector('[data-merge-text]');
  const draft=drafts.active.get(item.path);
  if(draft){
   drafts.active.delete(item.path);
   input.value=draft.text;
   if(draft.show)select.value='manual';
  }
  select.onchange=()=>input.classList.toggle('ai-hidden',select.value!=='manual');
  select.onchange();
  return {item,select,input};
 });
 let composing=false;
 wrap.addEventListener('compositionstart',()=>{composing=true});
 wrap.addEventListener('compositionend',()=>{composing=false});
 const previousBox=previous&&wrap.querySelector('[data-merge-previous]');
 const previousDiscard=previous&&wrap.querySelector('[data-merge-previous-discard]');
 const previousConfirm=previous&&wrap.querySelector('[data-merge-previous-confirm]');
 const previousCancel=previous&&wrap.querySelector('[data-merge-previous-cancel]');
 const previousConfirmYes=previous&&wrap.querySelector('[data-merge-previous-confirm-yes]');
 const confirmingPrevious=()=>!!previousConfirm&&!previousConfirm.hidden;
 const cancelPreviousDiscard=()=>{
  if(!previousConfirm||!confirmingPrevious())return;
  previousConfirm.hidden=true;
  if(previousDiscard)previousDiscard.hidden=false;
  if(wrap.open&&isCurrentWorkspace(scope)&&previousDiscard)previousDiscard.focus({preventScroll:true});
 };
 const confirmPreviousDiscard=()=>{
  if(!wrap.open||composing||!confirmingPrevious())return;
  const workspaceCurrent=isCurrentWorkspace(scope);
  if(!workspaceCurrent||pending!==mergePending){
   cancelPreviousDiscard();
   if(wrap.open&&workspaceCurrent&&pending!==mergePending)warnChanged();
   return;
  }
  if(!drafts.previous.length)return cancelPreviousDiscard();
  drafts.previous.length=0;
  previousConfirm.hidden=true;
  previousDiscard.hidden=true;
  previousBox?.remove();
  if(wrap.open)heading.focus({preventScroll:true});
 };
 if(previousDiscard)previousDiscard.onclick=()=>{
  if(!wrap.open||composing||!isCurrentWorkspace(scope)||!drafts.previous.length)return;
  if(pending!==mergePending)return warnChanged();
  previousConfirm.hidden=false;
  previousDiscard.hidden=true;
  previousCancel.focus({preventScroll:true});
 };
 if(previousCancel)previousCancel.onclick=()=>cancelPreviousDiscard();
 if(previousConfirmYes)previousConfirmYes.onclick=()=>confirmPreviousDiscard();
 const later=wrap.querySelector('[data-close]'),discard=wrap.querySelector('[data-merge-discard]');
 const changed=()=>pending!==mergePending||pending.conflicts.some(item=>!MoyuSync.sameDraft(item.local,localValue(item)));
 const edited=({item,input})=>manual(item)&&input.value!==input.defaultValue;
 const warnChanged=()=>{
  if(confirmingPrevious())cancelPreviousDiscard();
  const notice=wrap.querySelector('[data-merge-notice]'),first=rows.find(edited);
  notice.textContent=first?
   '稿件已有新变化，本次未保存。手动整理稿无法带入新版本，请先复制。放弃整理稿不会改动正文。':
   '稿件已有新变化，本次未保存。请按 Esc 或点暂缓按钮关闭此窗口，再点顶部的冲突提示重新核对。';
  if(first){
   // 原按钮只返回输入区，避免连点时误丢文字。放弃需要单独操作，Esc 不会替作者确认。
   later.removeAttribute('data-close');later.textContent='继续整理';
   later.onclick=()=>{
    const {select,input}=rows.find(edited)||first;
    select.value='manual';select.onchange();input.focus();
   };
   if(drafts.previous.length)discard.textContent='放弃本次整理稿并暂缓';
   discard.hidden=false;discard.disabled=false;discard.classList.remove('ai-hidden');
   discard.setAttribute('data-close','');
  }
  notice.focus();
 };
 const postpone=(abandon=false)=>{
  if(!wrap.open||composing)return;
  if(!abandon&&rows.some(edited)&&changed())return warnChanged();
  drafts.active.clear();
  if(!abandon)for(const row of rows){
   const {item,select,input}=row;
   if(edited(row))drafts.active.set(item.path,{path:item.path,label:label(item),
    local:item.local,remote:item.remote,text:input.value,show:select.value==='manual'});
  }
  wrap.close();wrap.remove();
  if(!stillHere()||!origin?.isConnected)return;
  origin.focus({preventScroll:true});
  if(selection&&document.activeElement===origin&&origin.value===selection.value){
   origin.setSelectionRange(selection.start,selection.end,selection.direction);
   origin.scrollTop=selection.top;origin.scrollLeft=selection.left;
  }
 };
 later.onclick=()=>postpone();
 discard.onclick=()=>{if(!discard.hidden&&!discard.disabled)postpone(true)};
 wrap.addEventListener('cancel',event=>{
  event.preventDefault();
  if(confirmingPrevious())cancelPreviousDiscard();else postpone();
 });
 wrap.addEventListener('keydown',event=>{
  if(!['Tab','Escape','Enter'].includes(event.key))return;
  event.stopPropagation();
  if(event.defaultPrevented||composing||event.isComposing||event.keyCode===229)return;
  if(event.key==='Escape'){
   event.preventDefault();
   if(!event.repeat){
    if(confirmingPrevious())cancelPreviousDiscard();else postpone();
   }
   return;
  }
  if(event.key==='Enter'){
   if(event.repeat&&event.target.closest('button'))event.preventDefault();
   return;
  }
  if(event.metaKey||event.ctrlKey||event.altKey)return;
  // 只遍历当前可用控件。手动整理框会随合并方式显示或隐藏。
  const items=[...wrap.querySelectorAll('textarea,select,button')].filter(el=>
   el.tabIndex>=0&&!el.matches(':disabled')&&!el.closest('[hidden],[inert]')&&
   el.getClientRects().length&&getComputedStyle(el).visibility==='visible');
  const index=items.indexOf(document.activeElement);
  const next=event.shiftKey?(index<=0?items.length-1:index-1):index+1;
  event.preventDefault();(items[next]||items[0]||heading).focus();
 });
 wrap.querySelector('[data-backup]').onclick=()=>downloadText(exportFilename('draft.json'),JSON.stringify(state,null,2),'application/json');
 wrap.querySelector('[data-merge]').onclick=async()=>{
  if(!wrap.open||composing||!isCurrentWorkspace(scope))return;
  // 确认时重新核对所展示的冲突。等待期间可能继续输入或读回新稿，不能用旧选项覆盖。
  if(changed())return warnChanged();
  const choices={};
  for(const {item,select,input}of rows){
   choices[item.path]=select.value==='remote'?item.remote:select.value==='manual'&&manual(item)?input.value:item.local;
  }
  let next,result;
  if(!pending.base){
   next=MoyuSync.copy(choices['作品草稿']);
   next.version=pending.remote.version;next.head_revision=pending.remote.head_revision;
  }else{
   result=MoyuSync.merge(pending.base,state,pending.remote,choices,draftCache.sentFields);
   next=result.value;
  }
  // 两份合规的文字也可能合成超限内容。先按完整字符逐项核对，再确认本机能读回整书。
  const chapterLimits={chapter_goal:5000,scene_plan:20000,pov:500,foreshadowing_op:10000,
   hook:5000,recap:20000,next_brief:20000};
  const over=(value,limit)=>{
   if(typeof value!=='string'||value.length<=limit)return false;
   if(value.length>limit*2)return true;
   let count=0;
   for(const _ of value)if(++count>limit)return true;
   return false;
  };
  let lengthError='';
  if(Array.isArray(next?.chapters))for(let index=0;index<next.chapters.length&&!lengthError;index++){
   const chapter=next.chapters[index];
   if(!chapter||typeof chapter!=='object')continue;
   if(over(chapter.title,500))lengthError=`第 ${index+1} 章标题超过 500 字，请缩短后保存。`;
   else if(over(chapter.body,2000000))lengthError=`第 ${index+1} 章正文超过 200 万字，请缩短后保存。`;
   else for(const [field,limit] of Object.entries(chapterLimits))if(over(chapter[field],limit)){
    const itemLabel=label({path:`chapters/${chapter.id}/${field}`});
    const prefix=itemLabel.startsWith('第 ')?'':`第 ${index+1} 章 · `;
    lengthError=`${prefix}${itemLabel}（${field}）超过 ${limit} 字，请缩短后保存。`;
    break;
   }
  }
  if(lengthError){
   const notice=wrap.querySelector('[data-merge-notice]');
   notice.textContent=lengthError+'输入仍在窗口内，修改后可重试。';
   notice.focus();return;
  }
  if(!normalizeManuscript(next,true)){
   const notice=wrap.querySelector('[data-merge-notice]');
   notice.textContent='合并后的稿件无法完整暂存。请检查作品名（最多 200 字）、题材（100 字）、简介、设定及其他整理内容。输入仍在窗口内，修改后可重试。';
   notice.focus();return;
  }
  state=next;
  if(result?.conflicts.length){
   mergePending={...pending,base:result.conflictBase,conflicts:result.conflicts};
   cacheDraft();wrap.close();wrap.remove();showMergeConflict();return;
  }
  draftCache.sentFields=null;
  mergeManualDrafts.delete(pending);
  confirmedState=MoyuSync.copy(pending.remote);mergePending=null;draftCache.pending=false;saveError='';wrap.close();wrap.remove();cacheDraft();renderAfterStateRead();
  const saved=await syncBackend();if(saved)toast('合并后的文字已经保存');
 };
 document.body.append(wrap);
 wrap.showModal();heading.focus({preventScroll:true});
}
// 账本回执返回的是服务已接受的值。等待期间作者继续输入的值仍应留在编辑区，并进入下一次保存。
function commitChapterLedger(payload,expected,guard){
 return durableOperation('/api/studio/world-ledger/commit','POST',{...payload,expected_digest:expected},guard);
}
function reconcileDigestReceipt(before,remote,payload,receipt){
 const id=payload.chapter_id;
 const base=before.chapters.find(c=>c.id===id),local=chapter(id),saved=remote.chapters.find(c=>c.id===id);
 if(!base||!local||!saved)return;
 for(const key of ['recap','hook','next_brief']){
  const accepted=receipt.saved_digest?.[key];
  if(accepted&&saved[key]===accepted&&local[key]!==base[key])base[key]=accepted;
 }
}
function durableOperation(path,method='POST',body={},guard=null,onCommitted=null,onSending=null){
 const scope=currentWorkspace();
 const operation=operationChain.catch(()=>{}).then(()=>{
  if(!isCurrentWorkspace(scope))
   throw new Error('作品或版本已切换，请回到原作品重新操作');
  if(guard&&!guard())throw new Error('操作已过期，请重新操作');
  return performDurableOperation(path,method,body,guard,onCommitted,scope,onSending,operation);
 });
 operationChain=operation.catch(()=>{});return operation;
}
async function performDurableOperation(path,method='POST',body={},guard=null,onCommitted=null,scope,onSending,operation){
 const current=()=>isCurrentWorkspace(scope);
 const commitProjectionView=(value,chapterId,completed)=>{
  const copy=MoyuSync.copy(value||{});
  delete copy.version;delete copy.state_hash;
  for(const row of Array.isArray(copy.chapters)?copy.chapters:[]){
   delete row.review;delete row.review_status;delete row.reviewed_at;
   if(completed&&row.id===chapterId)row.status='完成';
  }
  return copy;
 };
 const legacyCommitReadback=(beforeValue,remoteValue,requestBody,chapterId)=>{
  const sent=requestBody?.expected_source?.version;
  if(!Number.isSafeInteger(sent)||!Number.isSafeInteger(remoteValue?.version)||remoteValue.version<sent)return false;
  const completed=requestBody?.stage==='precommit'&&Object.hasOwn(requestBody,'complete_on_pass');
  return MoyuSync.sameDraft(commitProjectionView(beforeValue,chapterId,completed),
   commitProjectionView(remoteValue,chapterId,completed));
 };
 const convergeCommittedChapter=(beforeValue,requestBody,receipt)=>{
  if(!current()||!beforeValue||!receipt||!Number.isSafeInteger(receipt.state_version)||receipt.state_version<0||
     typeof receipt.state_hash!=='string'||!/^[0-9a-f]{64}$/.test(receipt.state_hash)||
     typeof receipt.id!=='string'||!/^commit_[0-9a-f]{32}$/.test(receipt.id)||receipt.stage!==requestBody?.stage||
     !MoyuSync.sameDraft(beforeValue,state)||isDirty()||mergePending||saveError||activeTextComposition())return;
  const index=state.chapters.findIndex(row=>row.id===receipt.chapter_id);
  if(index<0||state.chapters[index].revision_id!==receipt.revision_id)return;
  if(requestBody?.stage==='precommit'&&requestBody.complete_on_pass&&['passed','overridden'].includes(receipt.status))
   state.chapters[index].status='完成';
  state.version=receipt.state_version;state.state_hash=receipt.state_hash;
  confirmedState=MoyuSync.copy(state);
 };
 if(!backendOnline)throw new Error('需要恢复连接后完成此操作，当前草稿已保留');
 if(!await syncBackend())throw new Error('请先保存或合并当前草稿');
 if(!current())throw new Error('作品或版本已切换，请回到原作品重新操作');
 if(guard&&!guard())throw new Error('操作已过期，请重新操作');
 const before=MoyuSync.copy(state);
 const commitMatch=method==='POST'&&path.match(/^\/api\/chapters\/([^/]+)\/commit$/);
 const chapterCommit=!!commitMatch&&['prewrite','precommit','postcommit'].includes(body?.stage);
 const commitChapterId=chapterCommit?decodeURIComponent(commitMatch[1]):'';
 // 仅读取当前正在执行的操作，不等待其后的排队任务。操作错误由原调用者处理。
 const writing=operation.catch(()=>{});
 activeOperation=writing;independentWrite=true;
 try{
  const request={method,headers:{'Content-Type':'application/json',
   'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch},body:JSON.stringify(body)};
  if(method==='DELETE'&&/^\/api\/(?:chapters|records)\//.test(path)){
   if(Number.isSafeInteger(before.version))request.headers['X-Moyu-Expected-Head']=String(before.version);
   if(before.head_revision)request.headers['X-Moyu-Branch-Expected-Head']=before.head_revision;
  }
  if(path==='/api/studio/world-ledger/commit'&&body.chapter_id){
   const source=chapter(body.chapter_id);
   if(!source)throw new Error('章节已移除，请刷新后再核对。');
   request.body=JSON.stringify({...body,expected_revision_id:source.revision_id||''});
  }
  // 设置、逐条精修和候选确认与随后的全书回读分别限时。确认前不能推定失败并重发，确认后不能当成未保存。
  const writingSettings=method==='PUT'&&path==='/api/ai/settings';
  const timedWrite=writingSettings||(method==='POST'&&(/^\/api\/chapters\/[^/]+\/commit$/.test(path)||
   path==='/api/studio/partner/chapters/apply-patches'||
   path==='/api/ai/decision'||/^\/api\/ai\/runs\/[^/]+\/apply$/.test(path)));
  if(timedWrite)request.signal=AbortSignal.timeout(30000);
  let response,data;
  if(onSending)onSending();
  try{
   response=await fetch(path,request);
   data=await response.json().catch(()=>({}));
   if(timedWrite&&request.signal.aborted)throw request.signal.reason;
  }catch(error){
   const pending=new Error(writingSettings?'未收到设置保存确认，请重读并核对。':error.message||'未收到保存回执',{cause:error});
   pending.receiptUnknown=true;
   throw pending;
  }
  if(!response.ok){
   const failure=new Error(typeof data?.error==='string'&&data.error||`操作失败（${response.status}）`);
   // 归档被故事审稿拦下时，只传递此次检查的编号和版本，不依赖错误提示文字。
   if(response.status===409&&method==='POST'&&/^\/api\/chapters\/[^/]+\/commit$/.test(path)&&
      data?.status==='blocked'&&Array.isArray(data.review?.semantic_review_gate)&&data.review.semantic_review_gate.length){
    failure.chapterBlock={chapter:data.chapter_id,revision:data.revision_id,stage:data.stage,issues:data.review.semantic_review_gate};
   }
   // 设定卡、伏笔卡冲突时更新列表，详情仍保留本窗口的输入。
   const staleRecord=response.status===409&&method==='PATCH'&&path.startsWith('/api/records/')&&body.expected_record;
   const stalePlot=[404,409].includes(response.status)&&body.expected_plot;
   const staleMemory=[404,409].includes(response.status)&&body.expected_memory;
   if((staleRecord||stalePlot||staleMemory)&&current()){
    try{
     const remote=await readServerState(scope.owner,scope.branch);
     if(current()&&!mergePending&&remote.version>=before.version&&confirmedState?.version===before.version){
      receiveState(remote,before);
      if(staleMemory)failure.memoryChanged=true;
      if(stalePlot){invalidateStory();if(view==='plot')render()}
     }
    }catch{failure.message+='。暂时无法取回新稿，请恢复连接后刷新'}
   }
   if(response.status>=500)failure.receiptUnknown=true;
   throw failure;
  }
  if(onCommitted)onCommitted(data);
  const committed=response.ok;
  // 空书架没有原作品可读回。无作品标识的请求会指向刚恢复的新书，交给恢复窗口按回执切换。
  if(path==='/api/backups/import/apply'&&before.empty_workspace&&!scope.owner&&data.project?.id)return data;
  if(current()){
   const memoryNotice=pinMemoryNotice(data.context?.memory_report);
   if(memoryNotice)toast('📌 '+memoryNotice);
   let remote;
   try{
    const returned=normalizeState(data.state);
    remote=returned?.project?.id===scope.owner&&
     (returned.branch_id||returned.project.branch_id||'main')===scope.branch?returned:
     await readServerState(scope.owner,scope.branch,timedWrite?AbortSignal.timeout(30000):undefined);
   }catch(error){
    if(chapterCommit&&committed)convergeCommittedChapter(before,body,data);
    throw error;
   }
   if(current()){
    // 回执绑定提交后的投影摘要；后台事件只推进版本时不误判，其他修改或回读失败则保留回执并暂停。
    if(chapterCommit){
     const receiptHash=typeof data?.state_hash==='string'&&/^[0-9a-f]{64}$/.test(data.state_hash)?data.state_hash:'';
     const verified=receiptHash?
      Number.isSafeInteger(data.state_version)&&data.state_version>=0&&
       typeof remote?.state_hash==='string'&&remote.state_hash===receiptHash:
      legacyCommitReadback(before,remote,body,commitChapterId);
     if(!verified||(guard&&!guard())||!backendOnline||mergePending||saveError||activeTextComposition()||
        isDirty()||!MoyuSync.sameDraft(before,state)){
      if(committed)convergeCommittedChapter(before,body,data);
      throw new Error(body.stage==='prewrite'?'写前检查后稿件或当前选择已变化，请刷新后重新核对本章。':'归档写入后稿件或当前选择已变化，请刷新后重新核对本章。');
     }
    }
    if(path==='/api/studio/world-ledger/commit')reconcileDigestReceipt(before,remote,body,data);
    receiveState(remote,before);
   }
  }
  return data;
 }finally{
  if(activeOperation===writing){
   activeOperation=null;independentWrite=false;saveIndicator();
   if(isDirty()&&!mergePending)syncTimer=setTimeout(syncBackend,180);
  }
 }
}
function modelStatusLabels(){
 const hint={unread:'未读取',loading:'读取中',error:'读取失败'}[aiStatus.readState];
 return {
  badge:hint||(aiStatus.last_probe?.success?'最近实测成功':aiStatus.configured?'已配置':'未配置模型'),
  model:hint||aiStatus.model||'未配置模型',
  retry:aiStatus.readState==='error'
 };
}
function setModelStatus(status){
 aiStatus=status;
 const labels=modelStatusLabels();
 const badge=document.querySelector('#aiBadge');
 const pill=document.querySelector('#workbenchCandidateSection .studio-ed-model-pill');
 const retry=document.querySelector('#aiModelRetry');
 if(badge)badge.textContent=labels.badge;
 if(pill)pill.textContent=labels.model;
 if(retry)retry.hidden=!labels.retry;
}
async function readModelStatus(){
 const sequence=++aiStatusSeq,owner=requestedProject;
 if(location.protocol==='file:'){
  setModelStatus({mode:'offline',model:'离线创作助手',configured:false});
  return false;
 }
 if(aiStatus.readState)setModelStatus({...aiStatus,readState:'loading'});
 // 超时覆盖回复正文。失败时允许单独重试，不阻挡切书或编辑。
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),10000);
 let status;
 try{
  const response=await fetch(`${API_BASE}/ai/status`,{headers:{Accept:'application/json'},signal:controller.signal});
  if(response.ok){
   const data=await response.json();
   if(typeof data?.configured==='boolean'&&typeof data.model==='string'&&
      data.mode===(data.configured?'provider':'offline'))status=data;
  }
 }catch{
  // 连接中断、超时或无效的回复统一显示为读取失败。
 }finally{clearTimeout(timer)}
 if(sequence!==aiStatusSeq||owner!==requestedProject)return;
 setModelStatus(status||{mode:'offline',model:'',configured:false,readState:'error'});
 return !!status;
}
function localAI(task){const c=chapter()||{};const title=c.title||'当前章节';const memory=state.memory.filter(m=>m.status==='已确认').length;const note=document.querySelector('#aiInstruction')?.value.trim();const extra=note?`\n作者要求：${note}`:'';const drafts={continue:`【离线候选·${title}】\n让角色先面对一个必须立刻回应的具体阻力，再用一个可观察的动作改变局面。继续沿用当前视角，不新增未经确认的背景事实。${extra}`,polish:`【离线润色建议·${title}】\n当前未配置模型，暂不替换正文。请先检查重复表达、抽象形容词、解释性台词，以及每段是否产生了新的动作或信息。${extra}`,outline:`【离线大纲草案】\n1. 明确主角此刻最想得到什么。\n2. 安排一个会消耗资源或暴露秘密的障碍。\n3. 让一次选择带来不可撤回的代价。\n4. 写作前回看已确认记忆 ${memory} 条。${extra}`,scene:`【离线场景卡·${title}】\n入口：从一个正在发生的动作开始。\n目标：角色在本场景结束前得到或保护一项东西。\n阻力：让对手或环境迫使角色改变计划。\n出口：留下一个下一场景必须回答的具体问题。${extra}`,summary:`【离线总结·${title}】\n请人工记录：发生了什么、谁的状态改变、时间地点是否明确、哪些线索尚未回收。${extra}`,check:`【离线连续性检查·${title}】\n已加载 ${memory} 条已确认记忆。逐项核对人物状态、时间顺序、地点移动和伏笔来源；不要把猜测写成矛盾。${extra}`,brainstorm:`【离线走向卡】\nA 直接升级冲突：代价高、节奏快。\nB 暂时退让：保留资源，但暴露新弱点。\nC 误会扩大：让角色依据不完整信息作出选择。${extra}`};return drafts[task]||drafts.scene}
function aiAuditKey(runId){return `${KEY}:ai-decision:${runId}`}
function materialControls(){try{const value=JSON.parse(storage.get(cacheKey(':materials'))||'{}');return value&&typeof value==='object'?value:{}}catch{return {}}}
function saveMaterialControls(value){storage.set(cacheKey(':materials'),JSON.stringify(value))}
const CONTEXT_PROFILE_DEFAULTS={max_tokens:24000,chapter_top_k:20,recent_window:3,memory_top_k:60,record_top_k:40,min_term_coverage:0};
// 与 backend/moyu_context.py 的 PROFILE_LIMITS 一致，避免工作台加载时再次改写。
const CONTEXT_PROFILE_LIMITS=Object.freeze({max_tokens:[4000,4000000],chapter_top_k:[0,500],recent_window:[0,200],
 memory_top_k:[0,2000],record_top_k:[0,1000],min_term_coverage:[0,1]});
function normalizeProfileValue(key,number){const [min,max]=CONTEXT_PROFILE_LIMITS[key]||[];if(!Number.isFinite(number)||min===undefined)return null;const bounded=Math.max(min,Math.min(max,number));return key==='min_term_coverage'?Number(bounded.toFixed(3)):Math.round(bounded)}
function retrievalProfile(){
  const caps=editorSurface.modelCapabilities();
  const base=caps.known&&caps.retrievalProfile?{...CONTEXT_PROFILE_DEFAULTS,...caps.retrievalProfile}:{...CONTEXT_PROFILE_DEFAULTS};
  try{
   const rawText=storage.get(cacheKey(':retrieval-profile'));
   if(!rawText)return base;
   const raw=JSON.parse(rawText||'{}');
   if(!raw||typeof raw!=='object'||!Object.keys(raw).length)return base;
   const value={...base};
   for(const key of Object.keys(CONTEXT_PROFILE_LIMITS)){
    if(!Object.prototype.hasOwnProperty.call(raw,key))continue;
    const normalized=normalizeProfileValue(key,Number(raw[key]));
    if(normalized!==null)value[key]=normalized;
   }
   return value;
  }catch{return base}
}
function saveRetrievalProfile(value){const next={...CONTEXT_PROFILE_DEFAULTS};for(const key of Object.keys(CONTEXT_PROFILE_LIMITS)){const normalized=normalizeProfileValue(key,Number(value?.[key]));if(normalized!==null)next[key]=normalized}storage.set(cacheKey(':retrieval-profile'),JSON.stringify(next));return next}
function profileQuery(){return encodeURIComponent(JSON.stringify(retrievalProfile()))}
function materialQuery(){const value=JSON.stringify(materialControls());return encodeURIComponent(value)}
function materialLabel(item){return `${item.title||item.name||'未命名'}${item.chapter?` · 第${item.chapter}章`:''}`}
function aiCandidateHash(text){let h=2166136261;for(const c of String(text||'')){h^=c.codePointAt(0);h=Math.imul(h,16777619)}return (h>>>0).toString(16)}
function aiDecisionPayload(decision,reason=''){return {ai_run_id:aiRunId||`local_${crypto.randomUUID()}`,decision,task:aiDraft?.task||'',project_id:state.project?.id||'project_default',chapter_id:chapter()?.id||null,candidate_hash:aiCandidateHash(aiDraft?.text),candidate_chars:String(aiDraft?.text||'').length,source_version:state.version??null,reason:String(reason||'').slice(0,2000),decided_at:new Date().toISOString()}}
function isMissingEndpoint(error){return /404|not found|未找到|请求失败/i.test(error?.message||'')}
async function recordAIDecision(decision,reason=''){
 const body=aiDecisionPayload(decision,reason);let audit='backend';
 if(!body.ai_run_id)body.ai_run_id=`local_${crypto.randomUUID()}`;aiRunId=body.ai_run_id;
 if(backendOnline){try{const r=await fetch(`${API_BASE}/ai/decision`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok){const e=await r.json().catch(()=>({}));throw new Error(e.error||`AI 决策接口失败（${r.status}）`)}}catch(error){
   if(!isMissingEndpoint(error))throw error;
   try{const r=await fetch(`${API_BASE}/events`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({aggregate_id:body.ai_run_id,event_type:'ai.decision',payload:body})});if(!r.ok)throw new Error(`HTTP ${r.status}`)}catch(eventError){if(!isMissingEndpoint(eventError))throw eventError;audit='local'}
 }}else audit='local';
 if(audit==='local'){try{localStorage.setItem(aiAuditKey(body.ai_run_id),JSON.stringify(body))}catch{}}
 return {audit,body}
}
function memoryStatusLabel(status,stale=false){if(stale)return '证据失效';return status==='已确认'||status==='accepted'?'已确认':status==='已拒绝'||status==='rejected'?'已拒绝':status==='stale'?'待重新定位':status==='superseded'?'已被替代':'待确认'}
function memorySourceText(memory){return String(memory.source||memory.source_chapter_id||'未标注章节')}
function memorySpanText(memory){const start=memory.source_start??memory.source_start_codepoint;const end=memory.source_end??memory.source_end_codepoint;return start!==undefined&&end!==undefined?`字符 ${start}–${end}`:'未提供字符范围'}
function memoryQuoteText(memory){const quote=String(memory.source_quote||'').trim();return quote?`“${quote.slice(0,180)}${quote.length>180?'…':''}”`:'未提供原文摘录'}
function renderAIProvenance(result){const host=document.querySelector('.ai-result-meta');if(!host)return;host.querySelector('[data-ai-provenance]')?.remove();const context=result?.context;if(!context)return;const line=document.createElement('span');line.dataset.aiProvenance='1';line.className='ai-provenance-line';const budget=context.budget?.estimated_tokens?` · 约 ${context.budget.estimated_tokens} tokens`:'';line.textContent=`来源：${context.memory_count||0} 条已确认记忆 · ${context.previous_chapter_count||0} 个近章 · ${context.retrieved_count||0} 个召回章节${budget} · 运行 ${String(aiRunId||'').slice(-8)}`;host.prepend(line)}
function dismissMemoryEvidence(){
 ++memoryEvidenceSequence;
 document.querySelectorAll('[data-memory-evidence-dialog]').forEach(wrap=>wrap.remove());
}
function memoryEvidenceScope(){
 return {owner:requestedProject,branch:state.branch_id||state.project?.branch_id||'main',
  chapter:activeChapter,view,host:document.querySelector('#main')?.firstElementChild,sequence:memoryEvidenceSequence};
}
function memoryEvidenceCurrent(scope){
 return scope&&scope.owner===requestedProject&&scope.branch===(state.branch_id||state.project?.branch_id||'main')&&
  scope.chapter===activeChapter&&scope.view===view&&scope.host===document.querySelector('#main')?.firstElementChild&&
  scope.sequence===memoryEvidenceSequence;
}
async function showMemoryEvidence(id){
 if(!backendOnline)return toast('启动 SQLite 服务后才能查看证据链');
 dismissMemoryEvidence();const scope=memoryEvidenceScope();
 try{
  const r=await fetch(`${API_BASE}/memory/${encodeURIComponent(id)}`,{headers:{
   Accept:'application/json','X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
  const data=await r.json();if(!memoryEvidenceCurrent(scope))return;
  if(!r.ok)throw new Error(data.error||`HTTP ${r.status}`);
  const m=data.memory||{};
  const rows=(data.evidence||[]).map(e=>{
   const s=e.source_span||{},cm=e.candidate_memory||{};
   return `<article class="record-card"><strong>${esc(s.chapter_title||'来源章节未找到')}</strong>
    <p class="modal-help">${esc(s.revision_id||'无 revision')} · 字符 ${s.start_codepoint??'?'}–${s.end_codepoint??'?'} · ${esc(s.status||'未知')} ${s.current===false?'· 不是当前版本':''}</p>
    <blockquote>${esc(s.quote||'未保存原文摘录')}</blockquote>
    ${e.stale?`<p class="check-bad">证据需要复核：${esc((e.stale_reasons||[]).join('、'))}</p>`:''}
    <p class="modal-help">候选记忆：${esc(cm.payload?.name||m.name||'')} · 状态 ${esc(cm.status||'未知')}</p></article>`;
  }).join('');
  const assertions=(data.assertions||[]).map(a=>`<div class="assertion-review-row">
   <p class="modal-help">正典 assertion：<code>${esc(a.id)}</code> · ${esc(a.state)}${a.stale?' · 证据失效':''}</p>
   <button class="ghost-btn" data-assertion-review="${safeId(a.id)}" data-assertion-state="${esc(a.state)}" data-memory-id="${safeId(id)}">审查状态</button></div>`).join('');
  const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.memoryEvidenceDialog='';
  wrap.innerHTML=`<div class="modal"><h3>事实依赖与证据</h3><p class="modal-help"><strong>${esc(m.name||'未命名记忆')}</strong> · ${esc(m.type||'')} · ${esc(memoryStatusLabel(m.status,m.stale))}</p>
   ${assertions||'<p class="modal-help">尚未生成正典 assertion。</p>'}
   <div class="revision-list">${rows||'<p class="modal-help">没有可定位的证据。</p>'}</div>
   <div class="modal-actions"><button class="ghost-btn" data-close>关闭</button></div></div>`;
  memoryEvidenceScopes.set(wrap,scope);document.body.append(wrap);
  wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 }catch(e){if(memoryEvidenceCurrent(scope))toast(`证据读取失败：${e.message}`)}
}
async function reviewAssertion(id,current,memoryId,scope=memoryEvidenceScope(),wrap=null){
 const stillCurrent=()=>memoryEvidenceCurrent(scope)&&(!wrap||wrap.isConnected);
 if(!stillCurrent()){wrap?.remove();return}
 if(!backendOnline)return toast('启动 SQLite 服务后才能审查 assertion');
 const next=await requestText('输入状态：canon / candidate / contradicted / superseded / retracted',
  String(current||'candidate'),{title:'审查事实状态',current:stillCurrent});
 if(next===null||!stillCurrent())return;
 const reason=await requestText('填写审查理由（建议说明证据或冲突）','',{title:'审查理由',current:stillCurrent});
 if(reason===null||!stillCurrent())return;
 try{
  const data=await durableOperation(`${API_BASE}/assertions/${encodeURIComponent(id)}/review`,'POST',{state:next.trim(),reason},stillCurrent);
  if(!stillCurrent())return;
  toast(`事实已更新为 ${data.state||next.trim()}`);showMemoryEvidence(memoryId);
 }catch(error){if(stillCurrent())toast(`事实审查失败：${error.message}`)}
}
async function submitWritingJob(options={}){
 if(aiBusy)return;
 // Click handlers pass an Event; repair flows pass a fixed review source.
 if(!options||typeof options!=='object'||typeof options.preventDefault==='function')options={};
 const fixedSource=options.source&&typeof options.source==='object'?options.source:null;
 const reviewSource=options.review_source&&typeof options.review_source==='object'?options.review_source:null;
 const c=chapter();if(!c)return toast('请先选择章节');
 cacheInstructionDraft();
 const task=document.querySelector('#aiTask')?.value||'continue';
 const instruction=document.querySelector('#aiInstruction')?.value||'';const requestBody=c.body;
 const status=document.querySelector('#aiStatus');const owner=requestedProject;
 const samePage=currentNavigation(),selectionEpoch=candidateViewEpoch;
 let source,snapshot;
 if(fixedSource){
  const branch=state.branch_id||state.project?.branch_id||'main';
  if(task!=='polish'||fixedSource.project_id!==requestedProject||fixedSource.branch_id!==branch||
   fixedSource.chapter_id!==c.id||fixedSource.mode!=='replace'){
   return toast('这条局部修订已经失去原句范围，请重新打开审稿');
  }
  source={...fixedSource,range:fixedSource.range&&{...fixedSource.range}};
 }else{
  try{source=candidateSource(task,c)}catch(error){return toast(error.message)}
 }
 try{snapshot=aiRequestSnapshot(c,task,instruction,source)}catch(error){return toast(error.message)}
 if(!backendOnline)return toast('请先恢复连接；离线时可以继续写作和保留草稿');
 aiBusy=true;if(status)status.textContent='正在保存原稿并准备候选…';
 try{
  if(!await syncBackend())throw new Error('当前稿件还未保存，请先处理保存提示');
  const original=chapter(source.chapter_id);if(!original||owner!==requestedProject||!aiRequestCurrent(snapshot))
   throw new Error('原稿、作品或本次参考已经变化，请重新生成');
  if(original.body!==requestBody)throw new Error('准备期间正文有变化，请按当前新稿重新生成');
  const currentHash=await sha256(original.body);
  if(fixedSource){
   if(source.source_revision_id!==original.revision_id||source.source_body_hash!==currentHash){
    throw new Error('审稿依据已经变化，请重新故事审稿');
   }
  }else{
   source.source_revision_id=original.revision_id;source.source_body_hash=currentHash;
  }
  const responseFormat=['outline','scene','summary','check','brainstorm','semantic_review'].includes(task)?'json':'text';
  const request={...snapshot.payload,source,stream:true,response_format:responseFormat};
  // 只有作者显式勾选、且任务确实是「续写」时才发送预算；其它任务带该字段会被服务端判 400。
  const budgetToggle=document.querySelector('#aiBudgetContinuation');
  if(task==='continue'&&budgetToggle?.checked)request.budgeted_continuation={...BUDGETED_CONTINUATION_DEFAULTS};
  if(reviewSource)request.review_source=reviewSource;
  let committedJob=null;
  const data=await durableOperation(`${API_BASE}/ai/queue`,'POST',request,
   ()=>aiRequestCurrent(snapshot),committed=>{
    const job=committed.job||committed;
    if(job.ai_run_id&&job.id){committedJob=job;consumeReferencePassage(snapshot.references)}
   }).catch(error=>{
    if(!committedJob)throw error;
    toast('候选任务已保存，页面暂未刷新；任务中心会继续读取');
    return {job:committedJob};
   });
  const job=data.job||data;const runId=job.ai_run_id;
  if(!runId||!job.id)throw new Error('任务未返回保存身份，候选仍未应用');
  if(owner!==requestedProject||!referenceScopeCurrent(snapshot.references))return;
  taskQueue.rememberSource(job.id,source);
  const pendingDraft={task,text:'',originalText:'',model:aiStatus.model,ai_run_id:runId,job_id:job.id,source:job.source||source,
   complete:false,decision:'pending',last_seq:0,
   budgeted_continuation:job.budgeted_continuation||request.budgeted_continuation||null,progress:null};
  // 任务列表可能先于提交回执读到首段。保留同一任务的对象，让已连接的流继续写入。
  const existing=candidateStore.get(runId);
  const draft=existing?.job_id===job.id&&candidateIdentityMatches(existing,pendingDraft)?existing:pendingDraft;
  storeWritingCandidate(draft);
  // 异步回执可以保存结果，不应抢走作者后来打开的候选。普通刷新不改变选择。
  if(samePage()&&selectionEpoch===candidateViewEpoch){rememberCandidateView(draft);editorSurface.presentCandidate(draft)}
  taskQueue.schedule(0);
 }catch(error){if(status&&owner===requestedProject)status.textContent=error.message;toast(error.message)}
 finally{aiBusy=false}
}
async function aiPromptContract(){
 const c=chapter();if(!c)return toast('请先选择章节');
 syncReferenceScope();
 const sequence=++aiPreviewSeq;
 try{
  const snapshot=aiRequestSnapshot(c,document.querySelector('#aiTask')?.value||'continue',
   document.querySelector('#aiInstruction')?.value||'');
  const p=await readAIPromptPreview(snapshot);if(sequence!==aiPreviewSeq)return;
  const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.referencePreview='1';
  wrap.innerHTML=`<div class="modal candidate-modal"><h3>AI 任务契约预览</h3><p class="modal-help">任务：${esc(p.task)}
   · 输出：${esc(p.contract?.output||'')} · 格式：${esc(p.contract?.response_format||'text')} · 估算 ${p.estimated_tokens||0} tokens</p>
   ${pinMemoryPreview(p.memory_report)}${referencePassageMarkup(p.reference_passages)}<pre class="ai-contract-preview">${esc(p.system||'')}\n\n${esc(p.user||'')}</pre>
   <div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button></div></div>`;
  document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 }catch(error){if(sequence===aiPreviewSeq)toast(error.message)}
}
async function adoptAI(){
 if(composingCandidate(aiDraft))return toast('请先完成候选选字，再继续操作');
 const draft=aiDraft;if(draft&&!isWritingCandidate(draft))return toast('聊天讨论不能作为正文采纳，请在写作总管中查看');
 if(terminalCandidateFailure(draft))return toast('未完成的片段仅供阅读和复制，不能采纳');
 if(!draft?.complete||!draft.text.trim())return toast('请等待候选完整生成');
 if(draft.restored_read_only)return toast('恢复的候选仅供阅读，请按当前稿件生成新候选');
 if(draft.materials_read_only&&!isAnalysisCandidate(draft))return toast(draft.material_issue||'使用的资料已变化，请生成新候选');
 if(draft.task==='chapter_analysis')return actions.chapterAnalysis({taskResult:draft});
 if(draft.task==='semantic_review')return actions.reviewChapter({taskResult:draft});
 if(candidateReview.busy()||['accepted','rejected'].includes(draft.decision))return;
 if(draft.truncated)return toast('候选输出不完整，不能采纳；请从任务中心重试');
 const outputIssues=candidateOutputIssues(draft);if(outputIssues.length)return toast(outputIssues.join('；'));
 const source=draft.source;const c=chapter();
 if(!source||source.project_id!==requestedProject||source.branch_id!==(state.branch_id||'main')||source.chapter_id!==c?.id)return toast('这份候选属于其他章节或版本，请回到来源章节');
 if(c.revision_id!==source.source_revision_id||await sha256(c.body)!==source.source_body_hash)return toast('原稿已修改，这份候选保留供参考；请按新稿重新生成');
 if(draft!==aiDraft||composingCandidate(draft))return;
 candidateReview.compare(draft);
}
// 一个按钮可能先用于停止，随后又用于提交。只接受按下时同一任务的同一操作。
// 鼠标或触屏和空格可同时按住，两种操作各自核对，不能互相消耗检查记录。
function authorGuardButtonAction(button,capture){
 if(!button)return;
 let pointer=null,keyboard=null;
 button.addEventListener('pointerdown',event=>{
  if(event.isPrimary&&event.button===0)pointer=capture();
 },true);
 button.addEventListener('pointercancel',event=>{if(event.isPrimary)pointer=null},true);
 button.addEventListener('keydown',event=>{
  if(event.key!==' '&&event.key!=='Enter')return;
  if(event.repeat||keyboard?.key===' '&&event.key==='Enter'){
   if(event.key==='Enter')event.preventDefault();
   return;
  }
  keyboard={key:event.key,valid:capture()};
 },true);
 button.addEventListener('blur',()=>{keyboard=null});
 button.addEventListener('click',event=>{
  // 转发按钮调用 click() 时已自行核对操作，不消耗尚未松开的物理按键。
  if(!event.isTrusted)return;
  const byPointer=event.detail>0||!!event.pointerType;
  const valid=byPointer?pointer:keyboard?.valid;
  if(byPointer)pointer=null;else keyboard=null;
  if(valid&&!valid()){
   event.preventDefault();
   event.stopImmediatePropagation();
  }
 },true);
}

function authorCaptureCandidateAction(){
 const id=aiDraft?.ai_run_id,job=aiDraft?.job_id,complete=!!aiDraft?.complete;
 const text=complete?aiDraft.text:null;
 return ()=>!!aiDraft&&id===aiDraft.ai_run_id&&job===aiDraft.job_id&&
  complete===!!aiDraft.complete&&(!complete||text===aiDraft.text);
}


async function clearAI(){
 if(composingCandidate(aiDraft))return toast('请先完成候选选字，再继续操作');
 const draft=aiDraft;if(!draft||['accepted','rejected'].includes(draft.decision))return;
 if(terminalCandidateFailure(draft))return toast('任务已结束，保留的片段仅供阅读和复制');
 if(draft.restored_read_only)return toast('恢复的候选仅供阅读，请按当前稿件生成新候选');
 if(!draft.complete)return cancelJob(draft.job_id);
 const issue=taskQueue.decisionIssue(draft);
 if(issue)return toast(issue);
 const text=draft.text,runId=draft.ai_run_id;
 const current=()=>aiDraft===draft&&draft.text===text&&draft.ai_run_id===runId&&candidateScopeCurrent(draft)&&
  !['accepted','rejected'].includes(draft.decision)&&!taskQueue.decisionIssue(draft);
 if(!current())return toast('这份候选已变化，请重新核对');
 try{
  const localOnly=!backendOnline;
  if(!localOnly){
   let confirmed=false;
   try{
    await durableOperation(`${API_BASE}/ai/decision`,'POST',{ai_run_id:runId,decision:'rejected',reason:'作者拒绝候选'},current,data=>{
     if(typeof data?.id!=='string'||!data.id||data.ai_run_id!==runId||
        data.decision!=='rejected'||data.author_decision!=='rejected')throw new Error('拒绝记录与当前候选不符');
     confirmed=true;
    });
   }catch(error){
    // 拒绝记录已经落库时，随后读取正文失败也不能把它当作未提交。
    if(!confirmed)throw error;
   }
  }
  if(!candidateScopeCurrent(draft))return;
  const retained=taskQueue.finishDecision(draft,'rejected',text);
  editorSurface.presentCandidate(activeCandidate());
  if(localOnly&&loadCandidates().get(runId)?.decision!=='rejected')
   return toast('拒绝仅在本页生效，重新打开时可能再次显示这份候选。');
  toast(retained?'已拒绝。另一页的手改候选已单独保留，请复制核对。':'候选已拒绝，原稿保持原样');
 }catch(error){toast(`拒绝未确认，已保留候选。${error.message}`)}
}
function taskStatus(status){return ({queued:'排队中',running:'生成中',success:'候选已完成',failed:'失败',canceled:'已停止',unknown:'执行结果未知',interrupted:'已中断'})[status]||status}
function updateTaskCount(){const el=document.querySelector('#taskCount');if(el){const n=taskQueue.jobs().filter(j=>['queued','running'].includes(j.status)).length;el.textContent=n?String(n):''}}
async function cancelJob(id){
 if(!id)return;
 try{await durableOperation(`${API_BASE}/ai/jobs/${encodeURIComponent(id)}/cancel`);taskQueue.stopStream(id);taskQueue.schedule(0);toast('停止请求已保存，迟到结果不会进入正文')}
 catch(error){toast(`停止失败：${error.message}`)}
}
const retriesInFlight=new Set();
function retryKey(id){return JSON.stringify([requestedProject,state.branch_id||state.project?.branch_id||'main',id])}
async function retryJob(id,button){
 const key=retryKey(id);
 if(!id||retriesInFlight.has(key))return;
 retriesInFlight.add(key);
 if(button)button.disabled=true;
 let receipt=null;
 try{
  const job=await durableOperation(`${API_BASE}/ai/jobs/${encodeURIComponent(id)}/retry`,'POST',{mode:'original'},
   null,result=>{receipt=result});
  if(key!==retryKey(id))return;
  taskQueue.schedule(0);
  toast(job.idempotent?`已有重试记录（${taskStatus(job.status)}），未重复发送`:'重试已进入任务列表');
 }catch(error){
  if(key!==retryKey(id))return;
  taskQueue.schedule(0);
  toast(receipt?'已有重试记录，页面暂未刷新，请到任务列表核对':`请核对重试状态：${error.message}`);
 }finally{
  retriesInFlight.delete(key);
  if(button)button.disabled=false;
  if(key===retryKey(id)&&view==='tasks')renderTaskList();
 }
}
function taskProgressLine(job){
 if(!['queued','running'].includes(job?.status))return '';
 const progress=job.progress&&typeof job.progress==='object'?job.progress:null;
 const target=Number(progress?.target_characters),name=({continue:'续写',polish:'润色',outline:'规划',scene:'场景计划',
  summary:'章节回顾',check:'连续性检查',chapter_analysis:'章后记忆',semantic_review:'故事审稿'})[job.task]||job.task;
 if(progress&&Number(progress.characters)>0)return `${name} · ${taskStatus(job.status)} · 第 ${Number.isInteger(progress.round_index)?progress.round_index:1} 轮 ${formatBudgetCount(progress.characters)}/${formatBudgetCount(target)} 字`;
 if(Number.isFinite(target))return `${name} · ${taskStatus(job.status)} · 目标 ${formatBudgetCount(target)} 字 · 计划 ${Number(progress?.max_rounds)||6} 轮`;
 return '';
}
// 队列会在后台重读。内容相同时保留原按钮，避免按住时被替换而丢掉点击。
const taskListContent=new WeakMap();
function renderTaskList(){
 const host=document.querySelector('#taskList');if(!host)return;
 const retried=new Set(taskQueue.jobs().map(job=>job.retry_of).filter(Boolean));
 const targets=new Set();
 const html=taskQueue.jobs().filter(isWritingCandidate).map(job=>{
  const c=chapter(job.chapter_id);const draft=candidateStore.get(job.ai_run_id);
  const planning=job.planning_workflow;
  const revision=job.candidate_revision||draft?.candidate_revision;
  const running=['queued','running'].includes(job.status);const error=job.error||draft?.error||'';
  const incomplete=['failed','canceled','unknown','interrupted'].includes(job.status);
  const billing=job.result?.billing_state||draft?.billing_state;
  const progressLine=taskProgressLine(job);
  const retryable=!retried.has(job.ai_run_id)&&!planning&&!job.restored_read_only&&!job.materials_read_only&&['failed','canceled'].includes(job.status)&&
   ['usage_reported','not_dispatched'].includes(billing)&&job.result?.completion_state!=='unknown'&&
   draft?.completion_state!=='unknown';
  // 进度和预览会变。只在按下的任务、生成记录和可用操作仍相同时保留按钮。
  const target=JSON.stringify([job.id,job.ai_run_id,job.chapter_id,job.task,planning?.id,
   running?'active':job.status,job.author_decision,incomplete&&!!draft?.text,
   retryable&&!retriesInFlight.has(retryKey(job.id))?billing:null]);
  targets.add(target);
  return `<article class="task-row" data-task-target="${esc(target)}"><div><strong>${esc(revision?'整理候选':({continue:'续写',polish:'润色',outline:'规划',scene:'场景计划',summary:'章节回顾',check:'连续性检查',chapter_analysis:'章后记忆',semantic_review:'故事审稿'})[job.task]||job.task)}</strong>
  <span class="record-tag">${esc(taskStatus(draft?.completion_state==='unknown'?'unknown':job.status))}</span><p>${esc(planning?'创作规划':c?.title||'来源章节')} · ${esc(job.created_at||'')}</p>
  ${progressLine?`<p class="task-progress" data-task-progress>${esc(progressLine)}</p>`:''}
  ${revision?`<p>整理原候选 ${revision.parent_characters??'未知'} 字 · ${esc(AI_TASK_NAMES[job.task]||job.task)}</p>`:''}
  ${error?`<p class="check-bad">${esc(error)}</p>`:''}${draft?.text?`<p class="task-preview">${esc(draft.text.slice(0,160))}</p>`:''}</div>
  <div class="task-actions">${running?`<button class="ghost-btn" data-task-cancel="${safeId(job.id)}">停止</button>`:''}
  ${planning?`<button class="primary-btn" data-task-planning="${safeId(planning.id)}">查看创作规划</button>`:
   job.status==='success'||incomplete?`<button class="primary-btn" data-task-open="${safeId(job.ai_run_id)}">${incomplete?(draft?.text?'查看片段':'查看记录'):['accepted','partial','edited','rejected'].includes(job.author_decision)?'查看记录':'查看候选'}</button>`:''}
  ${retryable?`<button class="ghost-btn" data-task-retry="${safeId(job.id)}" ${retriesInFlight.has(retryKey(job.id))?'disabled':''}>按原任务重试</button>`:''}</div></article>`;
 }).join('')||'<div class="empty">还没有生成任务。</div>';
 const previous=taskListContent.get(host);
 const current=previous&&isCurrentWorkspace(previous.scope);
 // 读取失败的提示在列表前面。只有队列成功返回才能清除它，重连读到的新章节名仍需更新。
 const alert=current?host.querySelector(':scope > [data-queue-error]'):null;
 if(current&&previous.first&&previous.first===(alert?alert.nextSibling:host.firstChild)){
  if(previous.html===html)return;
  if(authorDeferControlRefresh(host,renderTaskList,button=>
   targets.has(button.closest('[data-task-target]')?.dataset.taskTarget)))return;
 }
 if(alert){
  while(alert.nextSibling)alert.nextSibling.remove();
  if(targets.size)alert.insertAdjacentHTML('afterend',html);
 }else host.innerHTML=html;
 taskListContent.set(host,{scope:currentWorkspace(),html,first:alert?alert.nextSibling:host.firstChild});
 host.querySelectorAll('[data-task-cancel]').forEach(button=>button.onclick=()=>cancelJob(button.dataset.taskCancel));
 host.querySelectorAll('[data-task-retry]').forEach(button=>button.onclick=()=>retryJob(button.dataset.taskRetry,button));
 host.querySelectorAll('[data-task-planning]').forEach(button=>button.onclick=()=>actions.openPlanning(button.dataset.taskPlanning));
 host.querySelectorAll('[data-task-open]').forEach(button=>button.onclick=()=>{
  const draft=candidateStore.get(button.dataset.taskOpen);if(!draft?.source)return toast('该旧任务没有原稿身份，请重新生成');
  if(!candidateScopeCurrent(draft))return toast('作品或版本已切换，请回到候选的来源作品');
  if(!chapter(draft.source.chapter_id))return toast('来源章节已不存在，无法打开候选');
  if(!openWorkspaceChapter(draft.source.chapter_id))return;
  rememberCandidateView(draft);taskQueue.reveal(draft);render();
  if(draft.complete&&draft.task==='chapter_analysis')actions.chapterAnalysis({taskResult:draft});
  else if(draft.complete&&draft.task==='semantic_review')actions.reviewChapter({taskResult:draft});else editorSurface.presentCandidate(draft);
 });
}
function captureMemories(report=false){
 const seen=new Set(state.memory.map(m=>m.key));
 let added=false,skipped=0;
 for(const c of state.chapters){
  // 只认同一行的标记。超限不能截取半个名字或半句引文，更不能因此阻塞正文保存。
  const tags=c.body.matchAll(/(?:【|\[)(人物|物品|地点|伏笔|剧情)(?:】|\])([^\n\r\u2028\u2029，。]*)/g);
  let cursor=0,offset=0;
  for(const tag of tags){
   const [quote,type,raw]=tag,name=raw.trim(),key=type+':'+name;
   if(!name||!chapterTagFits(key,quote)){skipped++;continue}
   if(seen.has(key))continue;
   // 书库以字符计数。每次只数上个位置以后的文字，避免在长篇里重复扫描前文。
   offset+=Array.from(c.body.slice(cursor,tag.index)).length;
   cursor=tag.index;
   state.memory.push({id:crypto.randomUUID(),key,type,name,source:c.title,source_chapter_id:c.id,
    source_quote:quote,source_start:offset,source_end:offset+Array.from(quote).length,status:'待确认',
    confidence:'候选',note:'由章节标记自动捕获，确认后才进入正式记忆。'});
   seen.add(key);added=true;
  }
 }
 if(report)toast(skipped?`已跳过 ${skipped} 个空白或过长的记忆标记，正文保留原样。`:'已刷新记忆候选');
 return added;
}
function chapterTagFits(key,quote){
 const fits=(value,max)=>value.length<=max||(value.length<=max*2&&Array.from(value).length<=max);
 return fits(key,500)&&fits(quote,2000);
}
// 旧版会把无法写入书库的标记放进本机待保存稿。只在读本机草稿时排除该自动候选。
// 不改作者的正文、已确认记忆、手动笔记或来自书库的回复。
function readCachedDraft(raw){
 const draft=JSON.parse(raw);
 if(draftCache.dirty&&Array.isArray(draft?.memory)){
  draft.memory=draft.memory.filter(item=>{
   if(item?.status!=='待确认'||item.confidence!=='候选'||item.entity_id||
      item.note!=='由章节标记自动捕获，确认后才进入正式记忆。'||
      typeof item.key!=='string'||typeof item.source_quote!=='string'||
      chapterTagFits(item.key,item.source_quote))return true;
   const tag=/^(?:【|\[)(人物|物品|地点|伏笔|剧情)(?:】|\])([\s\S]+)$/.exec(item.source_quote);
   return !tag||tag[1]!==item.type||tag[2].trim()!==item.name||item.key!==item.type+':'+item.name;
  });
 }
 // 仅恢复本页尚未同步的超长输入，避免一处超限导致整本草稿在读回时被覆盖。
 // 书库回执、导入和确认基线仍校验长度。缩短之前，syncBackend 会拦截整书写入。
 return normalizeManuscript(draft,draftCache.dirty);
}
function save(){
 if(state.empty_workspace)return;
 if(!draftHasContent&&MoyuSync.equal({...state,branch_id:null},{...starter,branch_id:null})){
  saveIndicator();return;
 }
 draftHasContent=true;mutationSeq++;saveError=chapterLengthError(state.chapters);queueDraftCache();clearTimeout(syncTimer);
 if(backendOnline&&!mergePending&&!independentWrite)syncTimer=setTimeout(syncBackend,180);saveIndicator();
}
function esc(s=''){return String(s??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]))}
// 浏览器解析 textarea 时会忽略紧跟起始标签的第一个换行。仅供 HTML 模板使用。
function escTextarea(value){
 const text=esc(value);
 return /^[\r\n]/.test(text)?'\n'+text:text;
}
function safeId(v){const s=String(v??'');return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(s)?s:''}
function localSearchResults(query){
 const needle=String(query||'').trim().toLowerCase();
 if(!needle)return [];
 const chapters=state.chapters.map(c=>({type:'chapter',id:c.id,title:c.title,text:c.body,
  source_chapter_id:c.id,source_chapter_title:c.title,searchText:[c.title,c.body,c.chapter_goal,c.recap,c.hook].join(' ')}));
 const settings=state.records.map(r=>({type:'setting',id:r.id,title:`${r.type} · ${r.name}`,text:r.description,
  searchText:[r.type,r.name,r.description,Array.isArray(r.aliases)?r.aliases.join(' '):''].join(' ')}));
 return [...chapters,...settings].filter(item=>
  `${item.title||''} ${item.text||''} ${item.searchText||''}`.toLowerCase().includes(needle));
}
function searchResultEvidence(item){
 const evidence=item?.source_evidence&&typeof item.source_evidence==='object'?item.source_evidence:{};
 const range=Array.isArray(evidence.source_ranges)&&evidence.source_ranges[0]&&typeof evidence.source_ranges[0]==='object'
  ?evidence.source_ranges[0]:null;
 const quote=String(evidence.source_quote||range?.quote||'');
 const start=Number.isInteger(range?.start)?range.start:null;
 const end=Number.isInteger(range?.end)?range.end:null;
 const chapterId=String(evidence.source_chapter_id||item?.source_chapter_id||'');
 return {evidence,range,quote,start,end,chapterId};
}
function searchResultMarkup(item){
 const {evidence,range,quote,start,end,chapterId}=searchResultEvidence(item);
 const canJump=item?.type==='chapter'&&safeId(chapterId)&&quote&&start!==null&&end!==null&&
  !!evidence.source_revision_id&&!!evidence.source_body_hash;
 const evidenceLine=quote?`<div class="search-evidence"><span>原文证据：</span><q>${esc(quote)}</q>${start!==null&&end!==null?`<small>字符 ${start}–${end}</small>`:''}${canJump?`<button class="ghost-btn search-jump" type="button" data-search-jump="${safeId(chapterId)}" data-search-start="${start}" data-search-end="${end}" data-search-quote="${esc(quote)}" data-search-revision="${esc(evidence.source_revision_id)}" data-search-body-hash="${esc(evidence.source_body_hash)}">查看原文</button>`:''}</div>`:'';
 const plot=item.type==='foreshadow',linkId=plot?safeId(item.link_id):'';
 const stages={setup:'埋下',plant:'埋下',develop:'推进',payoff:'回收'};
 const title=plot?`伏笔 · ${stages[item.link_kind]||stages[item.stage]||'卡片'}`:item.title;
 const text=plot&&stages[item.link_kind]?String(item.text||'').replace(/ · (plant|develop|payoff)$/,''):item.text;
 const sourceButton=linkId&&safeId(item.id)&&safeId(chapterId)&&chapter(chapterId)?
  `<button class="ghost-btn search-jump" type="button" data-search-jump="${chapterId}" data-search-plot="${safeId(item.id)}" data-search-link="${linkId}">查看来源</button>`:'';
 const sourceLine=item.source_chapter_title?`<small>来源章节：${esc(item.source_chapter_title)}</small>`:'';
 const statusLine=item.status?`<small> · ${esc(item.status)}</small>`:'';
 const evidenceState=evidence.status&&evidence.status!=='valid'?`<small class="search-evidence-state"> · 证据${esc(evidence.status)}</small>`:'';
 return `<article class="result" data-search-result-id="${safeId(item.id)}" data-search-result-type="${esc(item.type||'')}"><strong>${esc(title)}</strong><span class="record-tag">${esc(plot?'伏笔':item.type||'结果')}</span><p>${esc(text||'')}</p>${sourceLine}${sourceButton}${statusLine}${evidenceState}${evidenceLine}</article>`;
}
function searchResultsMarkup(results,query){
 return results.length?results.map(searchResultMarkup).join(''):`<div class="empty">没有找到“${esc(query)}”</div>`;
}
async function openSearchEvidence(button){
 const {searchJump:chapterId,searchPlot:plotId,searchLink:linkId}=button.dataset;
 const c=chapter(chapterId),body=c?.body,scope=currentWorkspace(),current=currentNavigation();
 const active=()=>current()&&button.isConnected&&chapter(chapterId)===c&&c?.body===body;
 if(!c)return toast('来源章节已变化，请重新搜索后再定位');
 let start=Number(button.dataset.searchStart),end=Number(button.dataset.searchEnd),quote=button.dataset.searchQuote||'';
 let revision=button.dataset.searchRevision,bodyHash=button.dataset.searchBodyHash;
 if(plotId){
  // 搜索命中后可能已经归档、改绑或换稿。重新核对该卡片的这一条来源。
  const response=await fetch(`${API_BASE}/story/foreshadow-links`,{headers:{
   'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch,Accept:'application/json'}});
  if(!active())return;
  if(!response.ok)return toast('读取伏笔来源失败，请稍后重试');
  const result=await response.json();
  if(!active())return;
  const link=result?.foreshadowing?.find(row=>row.id===linkId&&row.plot_id===plotId&&row.chapter_id===chapterId);
  if(!link||link.chapter_title==null||link.stale||link.source_chapter_id&&link.source_chapter_id!==chapterId)
   return toast('伏笔来源已变化，请重新搜索或在情节与伏笔中核对');
  if(link.is_plan&&!link.source_quote){openWorkspaceChapter(c.id);render();return}
  start=link.source_start;end=link.source_end;quote=link.source_quote;
  revision=link.source_revision_id;bodyHash=link.chapter_hash;
 }
 const offsets=Array.from(body);
 if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>offsets.length||
  offsets.slice(start,end).join('')!==quote||!revision||c.revision_id!==revision)
  return toast('原文已经变化，请重新搜索后再定位');
 const hash=await sha256(body);
 if(!active())return;
 if(hash!==bodyHash)return toast('原文已经变化，请重新搜索后再定位');
 openWorkspaceChapter(c.id);render();
 const input=document.querySelector('#chapterBody');if(!input)return;
 input.focus();input.setSelectionRange(MoyuSync.editorOffset(c.body,start),MoyuSync.editorOffset(c.body,end));
 input.scrollTop=Math.max(0,Math.floor(start/40)*26-100);captureSelection();input.scrollIntoView({block:'center'});
}
function refreshSubmittedSearch(){
 const box=document.querySelector('#searchResults');
 if(!box?.dataset.query)return;
 const submitted=box.dataset.query;
 delete box.dataset.query;
 ++searchRequestSeq;
 // 只重查已提交且没有改动的词。用户正在改写搜索词时不应自动提交，也不能留下旧稿的定位按钮。
 if(document.querySelector('#searchInput')?.value.trim()===submitted){
  box.textContent='作品已更新，正在重新搜索…';
  void runSearch();
 }else box.textContent='作品已更新，请重新搜索。';
}
async function runSearch(){
 const q=document.querySelector('#searchInput')?.value.trim(),box=document.querySelector('#searchResults');
 const sequence=++searchRequestSeq,owner=requestedProject,branch=state.branch_id||state.project?.branch_id||'main';
 if(box)box.dataset.query=q||'';
 if(!q){if(box)box.innerHTML='<div class="empty">输入关键词，开始检索。</div>';return}
 let results=[],failure=null;
 if(backendOnline){
  try{
   const response=await fetch(`${API_BASE}/search?q=${encodeURIComponent(q)}&limit=100`,{headers:{Accept:'application/json'}});
   const data=await response.json().catch(error=>{
    if(!response.ok)return {};
    throw new Error(`搜索响应格式无效：${error.message}`);
   });
   if(!response.ok)throw new Error(data.error||`HTTP ${response.status}`);
   if(!data||typeof data!=='object'||!Array.isArray(data.results))
    throw new Error('搜索响应格式无效');
   results=data.results;
  }catch(error){failure=error;results=localSearchResults(q)}
 }else results=localSearchResults(q);
 if(sequence!==searchRequestSeq||owner!==requestedProject||branch!==(state.branch_id||state.project?.branch_id||'main')||
  view!=='search'||document.querySelector('#searchResults')!==box||
  document.querySelector('#searchInput')?.value.trim()!==q)return;
 if(failure)toast(`后端搜索失败，已使用本地草稿：${failure.message}`);
 if(box)box.innerHTML=searchResultsMarkup(results,q);
}
function headingText(v){return String(v??'').replace(/[\r\n]+/g,' ').trim()||'未命名'}
function downloadText(filename,text,type){const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
function exportFilename(ext){let base=headingText(state.project?.title||'小说项目').replace(/[\u0000-\u001f\\/:*?"<>|]+/g,'_').slice(0,80).replace(/^[. ]+|[. ]+$/g,'')||'小说项目';const stem=base.replace(/\.[^.]*$/,'');if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem))base=`作品_${base}`;return `${base}.${ext}`}
function exportableChapters(){const chapters=state.chapters||[];const last=chapters[chapters.length-1];return last&&last.status==='草稿'&&!String(last.body||'').trim()?chapters.slice(0,-1):chapters}
function finalOverrideKey(){const p={project:state.project,chapters:state.chapters,memory:state.memory,plot:state.plot};return `${KEY}:final-override:${aiCandidateHash(JSON.stringify(p))}`}
function finalOverride(){try{const raw=localStorage.getItem(finalOverrideKey());return raw?JSON.parse(raw):null}catch{return null}}
async function downloadFinalPublication(format,gate){
 const extension=format==='epub'?'epub':'md';
 const filename=exportFilename(extension);
 const headers={'X-Moyu-Export-Check':gate.exportCheck};
 if(gate.override?.reason)headers['X-Moyu-Export-Override']=encodeURIComponent(gate.override.reason);
 gate.requireCurrent();
 const response=await fetch(`${API_BASE}/export/${format}`,{headers});
 gate.requireCurrent();
 if(!response.ok){
  const detail=await response.json().catch(()=>({}));
  gate.requireCurrent();
  throw new Error(detail.issues?.join('；')||detail.error||'终稿导出未完成');
 }
 const blob=await response.blob();
 gate.requireCurrent();
 const url=URL.createObjectURL(blob);
 const a=document.createElement('a');
 a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),60000);
 if(blob.size>gate.limits?.bytes||gate.chapterCount>gate.limits?.chapters){
  const wrap=document.createElement('div');wrap.className='modal-backdrop';
  wrap.innerHTML=`<div class="modal" role="alertdialog" aria-modal="true" aria-label="导入限制">
   <h3>这份文件超过了单次导入上限</h3>
   <p>已发起下载。文件可以留作阅读，但无法整份导回墨屿。迁移作品请使用完整备份，或分卷导出正文。</p>
   <div class="modal-actions"><button class="primary-btn" data-close>知道了</button></div></div>`;
  const close=wrap.querySelector('[data-close]');close.onclick=()=>wrap.remove();
  wrap.addEventListener('keydown',event=>{if(event.key==='Escape'){event.stopPropagation();wrap.remove()}});
  document.body.append(wrap);close.focus();
 }
}
async function epubExport(){
 try{
  const gate=await verifiedFinalGate();
  if(!gate.allowed){await showFinalizationCheck();return}
  await downloadFinalPublication('epub',gate);
  toast('已导出 EPUB（包内包含损失清单）');
 }catch(error){toast(`EPUB 导出失败：${error.message}`)}
}
function matchesPublicationSource(manifest){
 if(!confirmedState||confirmedState.head_revision!==manifest.head_revision)return false;
 const project=manifest.project_metadata;
 if(!project||!['id','title','summary','genre','goal','book_status'].every(
  key=>confirmedState.project?.[key]===project[key]))return false;
 const chapters=exportableChapters();
 return Array.isArray(manifest.chapters)&&chapters.length===manifest.chapters.length&&
  chapters.every((chapter,index)=>{
   const saved=manifest.chapters[index];
   return saved.id===chapter.id&&saved.revision_id===chapter.revision_id&&
    saved.title===(chapter.title||`第 ${index+1} 章`)&&saved.status===chapter.status&&
    saved.review_status===chapter.review_status;
  });
}
function finalOverrideReasonError(reason){
 if(typeof reason!=='string')return '请填写作者覆盖理由';
 const text=reason.trim(),count=Array.from(text).length;
 if(count>2000)return '覆盖理由最多可填写 2000 个字符';
 if(Array.from(text.replace(/^[\s\u001c-\u001f\u0085]+|[\s\u001c-\u001f\u0085]+$/g,'')).length<8)
  return '覆盖理由至少需要 8 个字符';
 try{encodeURIComponent(text)}catch{return '覆盖理由中有不完整的字符，请重新填写'}
 return '';
}
async function verifiedFinalGate(){
 const scope=currentWorkspace();
 if(!backendOnline)throw new Error('连接恢复后才能核验终稿，现在可以先导出稿件 JSON');
 if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
 const sequence=mutationSeq,base=confirmedState;
 const requireCurrent=()=>{
  if(!isCurrentWorkspace(scope))throw new Error('作品已经切换，请重新检查');
  if(sequence!==mutationSeq||isDirty()||(base!==confirmedState&&!MoyuSync.sameDraft(base,confirmedState)))throw new Error('稿件发生变化，请重新检查');
 };
 requireCurrent();
 const response=await fetch('/api/export/manifest',{headers:{Accept:'application/json'}});
 const manifest=await response.json();
 requireCurrent();
 if(!response.ok)throw new Error(manifest.error||'终稿检查未完成');
 if(manifest.project_id!==scope.owner||manifest.branch_id!==scope.branch)
  throw new Error('作品已经切换，请重新检查');
 if(!Array.isArray(manifest.finalization?.issues)||!manifest.export_check)
  throw new Error('未取得完整终稿检查结果，请重试');
 if(!matchesPublicationSource(manifest))throw new Error('书库中的稿件已变化，请刷新并确认最新内容再导出');
 const issues=manifest.finalization.issues,storedOverride=finalOverride();
 const override=storedOverride?.exportCheck===manifest.export_check&&MoyuSync.equal(storedOverride.issues,issues)&&
  !finalOverrideReasonError(storedOverride.reason)?storedOverride:null;
 const empty=!manifest.chapter_count,required=manifest.finalization.required;
 return {issues,override,allowed:!empty&&!required&&(!issues.length||!!override),empty,required,
  exportCheck:manifest.export_check,requireCurrent,limits:manifest.import_limits,chapterCount:manifest.chapter_count};
}
async function showFinalizationCheck(){
 let gate;try{gate=await verifiedFinalGate();gate.requireCurrent()}catch(error){toast(error.message);return}
 const scope=currentWorkspace(),overrideKey=finalOverrideKey();
 const stillCurrent=()=>wrap.isConnected&&isCurrentWorkspace(scope)&&overrideKey===finalOverrideKey();
 const canAct=()=>{
  if(stillCurrent())return true;
  wrap.remove();toast('作品或内容已经变化，请重新打开终稿检查');return false;
 };
 const issues=gate.issues;const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const body=gate.empty?`<p class="modal-help">请先为作品填写正文，再导出终稿。</p>`:issues.length?`<p class="modal-help">${gate.required?'请先补齐章名，再重新检查终稿。':'终稿导出默认被阻断。请处理以下项目，覆盖时必须留下作者理由。'}</p><ul class="check-list">${issues.map(x=>`<li class="check-bad">阻断 · ${esc(x)}</li>`).join('')}</ul>${gate.override?`<p class="modal-help override-note">已记录作者覆盖：${esc(gate.override.reason||'未填写理由')} · ${esc(gate.override.at||'')}</p>`:''}`:'<p class="modal-help check-ok">已通过基础终稿检查，可以导出并标记全书完稿。</p>';
 const complete=state.project.book_status==='complete'?'<button class="ghost-btn" data-reopen>恢复写作</button>':`<button class="ghost-btn" data-complete ${!gate.allowed?'disabled':''}>标记全书完稿</button>`;
 const exportButton=`<button class="primary-btn" data-export ${!gate.allowed?'disabled':''}>${!gate.allowed?'处理阻断项后导出':'导出 Markdown'}</button>`;
 const overrideButton=!gate.empty&&!gate.required&&issues.length&&!gate.override?'<button class="ghost-btn" data-override>作者覆盖并记录原因</button>':'';
 wrap.innerHTML=`<div class="modal"><h3>终稿检查</h3>${body}<div class="modal-actions"><button class="ghost-btn" data-close>关闭</button>${overrideButton}${complete}${exportButton}</div></div>`;document.body.append(wrap);
 wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 wrap.querySelector('[data-override]')?.addEventListener('click',async()=>{
  if(!stillCurrent()){wrap.remove();return}
  const reason=await requestText('请填写作者覆盖理由（8 至 2000 个字符）。此理由会和当前稿件指纹一起保存在本机。','',
   {title:'作者覆盖理由',current:stillCurrent,prepare:(_dialog,input)=>{
    input.oninput=()=>input.setCustomValidity('');
    return ()=>{
     if(Array.from(input.value.trim()).length>2000){
      input.setCustomValidity(finalOverrideReasonError(input.value));input.reportValidity();return;
     }
     return input.value;
    };
   }});
  if(!stillCurrent()){wrap.remove();return}
  if(reason===null)return;
  const reasonError=finalOverrideReasonError(reason);
  if(reasonError)return toast(reasonError);
  try{
   localStorage.setItem(overrideKey,JSON.stringify({reason:reason.trim(),at:new Date().toLocaleString(),issues,exportCheck:gate.exportCheck}));
   wrap.remove();showFinalizationCheck();toast('已记录作者覆盖理由；本稿可导出。');
  }catch{toast('无法保存覆盖理由，请先导出 JSON 备份')}
 });
 wrap.querySelector('[data-export]').onclick=()=>{if(!canAct())return;wrap.remove();editorSurface.exportMarkdown()};
 wrap.querySelector('[data-complete]')?.addEventListener('click',async event=>{
  if(!canAct())return;
  const button=event.currentTarget;button.disabled=true;
  try{
   if(!(await verifiedFinalGate()).allowed)throw new Error('还有终稿阻断项未处理，请重新检查');
   if(!canAct())return;
   state.project.book_status='complete';save();
   if(!await syncBackend())throw new Error('完稿状态尚未保存，请保留页面重试');
   wrap.remove();if(isCurrentWorkspace(scope)){render();toast('已标记全书完稿')}
  }catch(error){toast(error.message);button.disabled=false}
 });
 wrap.querySelector('[data-reopen]')?.addEventListener('click',()=>{if(!canAct())return;state.project.book_status='writing';save();wrap.remove();render();toast('已恢复写作状态')});
}
const chapterWordCounts=new WeakMap();
function chapterNetCharacters(c){
 if(!c)return 0;
 let cached=chapterWordCounts.get(c);
 if(!cached||cached.body!==c.body){
  cached={body:c.body,count:Array.from(String(c.body||'').replace(/\s/g,'')).length};
  chapterWordCounts.set(c,cached);
 }
 return cached.count;
}
function words(){
 return state.chapters.reduce((total,c)=>total+chapterNetCharacters(c),0);
}
function chapterReviewLabel(c,status=chapterReviewStatus(c)){
 return {passed:'已通过',needs_revision:'需修改',stale:'已过期',pending:'未完成',failed:'失败'}[status]||'未审稿';
}
function chapterReviewStatus(c){
 // 书库核对本章及前文。若审稿回执对应旧稿，只调整显示，保留待核对的报告。
 const status=c?.review_status;
 if(status!=='passed'&&status!=='needs_revision')return status;
 if(!confirmedState)return status;
 const fields=Object.keys(CHAPTER_DRAFT_LABELS);
 for(let i=0;i<state.chapters.length;i++){
  const draft=state.chapters[i],saved=confirmedState.chapters[i];
  if(draft.id!==saved?.id||fields.some(key=>draft[key]!==saved[key]))return 'stale';
  if(draft.id===c.id)break;
 }
 return status;
}
function invalidateChapterReview(c){
 if(!c.review_status||c.review_status==='unreviewed')return;
 c.review_status='stale';
 c.review_valid=false;
 c.review={...c.review,status:'stale'};
 c.reviewed_at=null;
}
function refreshChapterReviewPill(c){
 if(!c||c.id!==activeChapter)return;
 const pill=document.querySelector('.review-pill');
 if(!pill)return;
 const status=chapterReviewStatus(c),label='审稿：'+chapterReviewLabel(c,status);
 if(pill.textContent!==label)pill.textContent=label;
 pill.classList.toggle('review-passed',status==='passed');
}
function refreshEditorCounts(c,libraryChanged=false){
 refreshChapterReviewPill(c);
 const count=chapterNetCharacters(c),total=words();
 const live=document.querySelector('#liveCount');if(live)live.textContent=`${count} 字`;
 const meta=document.querySelector('#projectMeta');if(meta)meta.textContent=`${state.chapters.length} 章 · ${total} 字`;
 document.dispatchEvent(new CustomEvent('moyu:editor-counts',{detail:{id:c.id,count,total,libraryChanged}}));
}
function chapter(id=activeChapter){return state.chapters.find(c=>c.id===id)}
// 先按注册的逆序清理旧界面，再按正序绑定新界面。各页面不得重写 render。
// 故事结构、书架、目录、开书向导、候选栏、写作任务和文末工具栏都可能在用户按下时收到后台数据。
// 保留原生点击和移开取消的行为。松开后只按最新数据重绘，不能补发点击。
let authorControlPress=null;
function authorBeginControlPress(event){
 const button=event.target.closest?.('button,[role="button"],.studio-toolbar-more > summary');
 // 只跟踪后台更新会替换的操作。分组登记，仍由浏览器决定是否产生点击。
 if(!button||button.disabled||!button.closest(
  '.story-actions,.story-card-actions,[data-story-id],[data-action="refreshStory"],'+
  '#projectList,#studioLibraryFilter,#agentSessions,#agentChatActivityStrip,'+
  '.workbench-library,.studio-wiz-modal,'+
  '#workbenchCandidateSection .ai-actions,[data-ma-audit-host] [data-editorial-scorecard],'+
  '[data-ma-model-settings],[data-ma-voice],[data-ma-open-editor],'+
  '#studioCandidateAuditHost [data-editorial-scorecard],'+
  '[data-batch-pause],[data-planning-cancel],#taskList .task-actions,'+
  '#agentChatSend,'+
  '[data-center-draft-stop],[data-center-draft-clear],[data-theater-stop],'+
  '#agentChatFeed,#agentChatLiveTrace,.agent-chat-history-list,'+
  '[data-stop-anim],#writingInboxItems,#writingInboxPagination,[data-ab-pick],'+
  '[data-ma-run],[data-ma-relay],.studio-editor-bottom-tools'
 ))return;
 const keyboard=event.type==='keydown';
 if(keyboard?event.repeat||![' ','Enter'].includes(event.key):event.button!==0||!event.isPrimary)return;
 const previous=authorControlPress;
 previous?.controller.abort();
 const controller=new AbortController();
 const press={button,controller,refresh:null};
 authorControlPress=press;
 // 另一次按下可能早于上一次延迟的重绘，仍需检查新按钮。
 if(previous?.refresh)setTimeout(previous.refresh,0);
 function end(){
  if(authorControlPress!==press)return;
  controller.abort();
  authorControlPress=null;
  press.refresh?.();
 }
 function release(e){
  if(keyboard?e.key!==event.key:e.pointerId!==event.pointerId)return;
  if(!keyboard&&event.pointerType==='touch'){
   // 触屏的 click 可能晚于 pointerup 的下一次计时。滑走或长按没有 click 时限时释放。
   const timer=setTimeout(end,500);
   controller.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
   window.addEventListener('pointerdown',next=>{if(next.isPrimary)end()},options);
   window.addEventListener('click',click=>{
    if(!click.isTrusted||click.detail===0||click.pointerId>0&&click.pointerId!==event.pointerId)return;
    // 原控件已被替换或移动时，不能误点现在占据该位置的另一项操作。
    if(!button.contains(click.target)){click.preventDefault();click.stopImmediatePropagation()}
    setTimeout(end,0);
   },options);
   return;
  }
  setTimeout(end,0);
 }
 const options={capture:true,signal:controller.signal};
 window.addEventListener(keyboard?'keyup':'pointerup',release,options);
 if(!keyboard)window.addEventListener('pointercancel',e=>{if(e.pointerId===event.pointerId)end()},options);
 window.addEventListener('blur',end,{signal:controller.signal});
 window.addEventListener('pagehide',end,options);
 if(keyboard)button.addEventListener('blur',end,options);
}
// 先于文档捕获阶段登记。按下时就绪的请求可能在下一个事件监听器前刷新界面。
window.addEventListener('pointerdown',authorBeginControlPress,true);
window.addEventListener('keydown',authorBeginControlPress,true);

// 使用正在操作的报告，等原生点击或取消处理完，再提交新评分。失焦、离页和下一次按下也会解除等待。
function authorWaitForControlRelease(selector){
 const press=authorControlPress;
 if(!press?.button.isConnected||!press.button.closest(selector))return null;
 return new Promise(resolve=>{
  press.controller.signal.addEventListener('abort',()=>resolve(),{once:true});
 });
}

function authorDeferControlRefresh(host,refresh,stillValid){
 const press=authorControlPress;
 if(!press?.button.isConnected||!host.contains(press.button)||!stillValid(press.button))return false;
 press.refresh=()=>{if(host.isConnected&&press.button.isConnected)refresh()};
 return true;
}

const renderHooks=[];
function registerRenderHooks({before,after}){
 renderHooks.push({before,after});
}
function render(options){
 // 在同一作品内重复打开设置时，避免拆掉已可编辑的表单。全局设置没有助手区，仍会切到书内设置。
 if(options?.keepSettings&&renderedFormScope&&isCurrentWorkspace(renderedFormScope)&&
    document.querySelector('#agentSettingsHost')&&document.querySelector('#modelSettings, #agentConnectionSettings'))return;
 // 任务、书架和助手均可能要求刷新。组字时不得卸载原控件，选字后合并刷新。
 const composing=activeTextComposition();
 if(composing){composing.refreshAfterComposition=true;return}
 if(draftHasContent&&state.chapters.length&&!chapter())selectWorkspaceChapter(restoredChapter());
 const title=options?.keepLibraryFilter&&document.activeElement?.id==='chapterTitle'?document.activeElement:null;
 const binding=title&&editorInputBindings.get(title);
 for(let i=renderHooks.length-1;i>=0;i--)renderHooks[i].before();
 editorSurface.render(options?.keepLibraryFilter===true);
 for(const hook of renderHooks)hook.after();
 if(binding&&!title.isConnected){
  const next=document.querySelector('#chapterTitle');
  if(next&&currentEditorInput(next,binding)&&next.value===title.value){
   next.focus({preventScroll:true});
   next.setSelectionRange(title.selectionStart,title.selectionEnd,title.selectionDirection);
   next.scrollLeft=title.scrollLeft;
  }
 }
}
function replaceSiblings(keep,source){
 const parent=keep.parentNode,next=source.parentNode;
 while(keep.previousSibling)keep.previousSibling.remove();
 while(keep.nextSibling)keep.nextSibling.remove();
 while(source.previousSibling)keep.before(next.firstChild);
 while(source.nextSibling)parent.append(source.nextSibling);
}
// 后台回读可以更新正文和目录，但不应拆掉正在筛选的输入框。明确导航、切书或换分支仍重建。
function renderWithLibraryFilter(main,markup,refreshLibrary){
 if(view==='plot'||view==='world'){
  const selector=view==='plot'?'#studioPlotFilter':'#studioWorldSearch';
  const input=main.querySelector(selector);
  if(!input||(!input.value&&input!==document.activeElement)||!renderedFormScope||!isCurrentWorkspace(renderedFormScope))return false;
  const template=document.createElement('template');
  template.innerHTML=markup;
  const next=template.content.querySelector(selector);
  if(input.parentElement?.parentElement!==main||next?.parentElement?.parentNode!==template.content)return false;
  // 先换筛选栏内的统计和按钮，再换其他栏。新卡片按新数据绑定，输入框始终留在原位。
  replaceSiblings(input,next);
  replaceSiblings(input.parentElement,next.parentElement);
  return true;
 }
 const library=main.querySelector(':scope > .desktop-workbench > .workbench-library');
 const filter=library?.querySelector('#workbenchFilter');
 if(view!=='editor'||!filter||main.childElementCount!==1||(!filter.value&&filter!==document.activeElement)||
    library.dataset.projectId!==requestedProject||library.dataset.branchId!==(state.branch_id||'main'))return false;
 const template=document.createElement('template');
 template.innerHTML=markup;
 const next=template.content.firstElementChild;
 if(!next?.matches('.desktop-workbench')||!next.firstElementChild?.matches('.workbench-library'))return false;
 const layout=library.parentElement;
 if(library!==layout.firstElementChild||template.content.childElementCount!==1)return false;
 replaceSiblings(library,next.firstElementChild);
 refreshLibrary({keepScroll:true});
 return true;
}
function renderActiveView(refreshLibrary){textRequestCancel?.();dismissMemoryEvidence();cacheInstructionDraft();
 const added=refreshProjectHeader();
 document.querySelectorAll('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
 // 启动时作品详情与书架可先后到达。留在同一书架时只更新列表，保留按下的按钮和正在输入的搜索框。
 const main=document.querySelector('#main');
 if(view!=='library'||!main.querySelector('[data-studio-project-hub]')){
  const markup=(views[view]||views.dashboard)();
  // 同一工作区读回时，保留工作间的章节选择和任务列表里的操作按钮，内容各自刷新。
  const selector={assistant:'#studioMultiAgentDesk',tasks:'#taskList'}[view];
  const keep=selector&&renderedFormScope&&isCurrentWorkspace(renderedFormScope)&&main.querySelector(':scope > '+selector);
  if(keep){
   const template=document.createElement('template');
   template.innerHTML=markup;
   const next=template.content.querySelector(selector);
   if(next?.parentNode===template.content)replaceSiblings(keep,next);
   else main.innerHTML=markup;
  }else if(!refreshLibrary||!renderWithLibraryFilter(main,markup,refreshLibrary))main.innerHTML=markup;
 }
 renderedFormScope=currentWorkspace();
 bind();ensureFinishButton();saveIndicator();updateTaskCount();
 if(view==='editor')editorSurface.presentCandidate(aiDraft);if(view==='tasks'){renderTaskList();taskQueue.schedule(0)}
 if(added)save();if(view==='story'&&backendOnline&&(!storyLoaded||storyLoadedChapter!==activeChapter))actions.refreshStory(true)}
function ensureFinishButton(){if(view!=='editor'||state.project.book_status==='complete')return;const footer=document.querySelector('.editor-footer');if(!footer||footer.querySelector('[data-action="finishChapter"]'))return;const button=document.createElement('button');button.className='ghost-btn';button.dataset.action='finishChapter';button.textContent='完成本章，写下一章';button.onclick=()=>actions.finishChapter();footer.append(button)}
function isFreshProject(){const first=state.chapters[0];return state.project.title==='未命名长篇'&&!state.project.summary&&!state.project.genre&&state.chapters.length===1&&first?.title==='第一章 还没有开始的故事'&&first?.body===starter.chapters[0].body}
function workflowCard(){if(state.project.book_status==='complete')return `<section class="workflow-card workflow-complete"><div><span class="workflow-kicker">创作路径 · 已完成</span><h3>全书已完稿</h3><p>作品已进入收尾状态。你可以先做终稿检查，再导出 Markdown；需要继续修改时可恢复写作。</p></div><button class="primary-btn" data-action="finalCheck">终稿检查</button></section>`;if(isFreshProject())return `<section class="workflow-card workflow-start"><div><span class="workflow-kicker">创作路径 · 第 1 步</span><h3>先把故事说清楚，再开始写第一幕</h3><p>用一分钟填写一句话故事设定、主角和眼前阻力，墨屿会建立故事骨架并把你带进第一章。</p><ol class="workflow-steps"><li>定义故事与主角</li><li>写出第一幕</li><li>确认记忆，再继续下一章</li></ol></div><button class="primary-btn" data-action="startWriting">开始创作</button></section>`;const completed=state.chapters.filter(c=>c.status==='完成').length;const current=state.chapters.find(c=>c.status!=='完成')||state.chapters[state.chapters.length-1];const label=current?.body.trim()?'继续写作':'开始第一幕';const copy=current?.body.trim()?`回到《${current.title}》，把本场景推进到一个不可撤回的选择。`:`《${current?.title||'下一章'}》还没有正文，从一个正在发生的动作开始。`;return `<section class="workflow-card"><div><span class="workflow-kicker">创作路径 · ${completed}/${state.chapters.length} 章完成</span><h3>${completed?`已完成 ${completed} 章，继续保持故事向前`:'故事骨架已建立，开始第一幕'}</h3><p>${esc(copy)}</p><ol class="workflow-steps"><li>写作：完成本章任务卡</li><li>审查：确认连续性与记忆</li><li>归档：进入下一章</li></ol></div><button class="primary-btn" data-action="continueWriting">${label}</button></section>`}
function storyEntityOptions(selected=''){
  const rows=state.records.filter(x=>x&&x.id);
  return rows.length?rows.map(x=>`<option value="${safeId(x.id)}" ${String(x.id)===String(selected)?'selected':''}>${esc(x.type||'设定')} · ${esc(x.name||'未命名')}</option>`).join(''):'<option value="">请先在设定库创建人物或势力</option>';
}
function storyChapterOptions(selected=''){
  return `<option value="">不绑定章节</option>${state.chapters.map((x,i)=>`<option value="${safeId(x.id)}" ${String(x.id)===String(selected)?'selected':''}>第 ${i+1} 章 · ${esc(x.title)}</option>`).join('')}`;
}
function storyEntityMultiOptions(selected=[]){
  const set=new Set(Array.isArray(selected)?selected:[]);
  return state.records.filter(x=>x&&x.id).map(x=>`<option value="${safeId(x.id)}" ${set.has(x.id)?'selected':''}>${esc(x.type||'设定')} · ${esc(x.name||'未命名')}</option>`).join('');
}
function storyPlotOptions(selected=''){
  const rows=['setup','develop','payoff'].flatMap(stage=>(state.plot?.[stage]||[]).map(x=>typeof x==='string'?{id:'',stage,text:x}:x)).filter(x=>x.id);
  const missing=selected&&!rows.some(x=>x.id===selected)?'<option value="" selected>原伏笔卡片已变化，请重新选择</option>':'';
  return rows.length?missing+rows.map(x=>`<option value="${safeId(x.id)}" ${String(x.id)===String(selected)?'selected':''}>${esc(x.stage)} · ${esc(x.text)}</option>`).join(''):'<option value="">请先在情节与伏笔中创建伏笔</option>';
}
function storyModal(title,body,onSubmit,item=null){
 const original=item?MoyuSync.copy(item):null;
 const scope=currentWorkspace(),wrap=document.createElement('div');
 wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal story-modal"><h3>${esc(title)}</h3>${body}
  <div class="form-error" role="alert"></div>
  <div class="modal-actions"><button class="ghost-btn" data-close>取消</button><button class="primary-btn" data-ok>保存结构</button></div></div>`;
 document.body.append(wrap);
 const close=wrap.querySelector('[data-close]'),button=wrap.querySelector('[data-ok]');
 const errorText=wrap.querySelector('.form-error');
 const valid=()=>wrap.isConnected&&isCurrentWorkspace(scope);
 const lockFields=locked=>{
  for(const field of wrap.querySelectorAll('input,textarea'))field.readOnly=locked;
  for(const field of wrap.querySelectorAll('select'))field.disabled=locked;
  button.disabled=locked;
 };
 close.onclick=()=>wrap.remove();
 button.onclick=async()=>{
  if(button.disabled||!wrap.isConnected)return;
  lockFields(true);
  errorText.textContent='';
  let committed=false,sending=false;
  // 正文原句的核对可能晚于取消或切书。发往服务前和排队结束后均须检查原表单。
  const submit=(path,method,data)=>{
   requireWorkspace(scope);
   if(!wrap.isConnected)throw new Error('表单已关闭');
   if(method==='PATCH'){
    if(!original?.id)throw new Error('未读到原记录，请刷新结构后重新核对。');
    data={...data,expected_story:original};
   }
   return durableOperation(path,method,data,valid,()=>{committed=true},()=>{sending=true;close.disabled=true});
  };
  try{
   requireWorkspace(scope);
   await onSubmit(wrap,submit);
   wrap.remove();
   if(!isCurrentWorkspace(scope))return;
   await actions.refreshStory(true);
   if(isCurrentWorkspace(scope))toast('故事结构已保存');
  }catch(error){
   close.disabled=false;
   if(!wrap.isConnected)return;
   if(committed)errorText.textContent='已保存到原作品。请关闭窗口，回到原作品刷新后查看。';
   else if(!valid())errorText.textContent='作品或版本已切换。请复制需要的文字，关闭后回到原作品核对。';
   else if(sending&&error.receiptUnknown)errorText.textContent='保存结果暂时无法确认。请复制文字，关闭后刷新核对，以免重复新增。';
   else{lockFields(false);errorText.textContent=`保存失败：${error.message}`}
  }
 };
 return wrap;
}
function readStoryForm(wrap,kind){
  const value=id=>wrap.querySelector(`#${id}`)?.value.trim()||'';
  if(kind==='relationship')return {from_entity_id:value('storyFrom'),to_entity_id:value('storyTo'),relation_type:value('storyRelation')||'相关',note:value('storyRelationNote')};
  if(kind==='timeline')return {title:value('storyEventTitle'),event_time:value('storyEventTime'),chapter_id:value('storyEventChapter')||null,entity_ids:[...wrap.querySelector('#storyEventEntities')?.selectedOptions||[]].map(x=>x.value),summary:value('storyEventSummary'),status:value('storyEventStatus')||'planned',ordinal:Number(value('storyEventOrdinal')||0)};
  return {plot_id:value('storyPlot'),chapter_id:value('storyForeshadowChapter')||null,kind:value('storyForeshadowKind')||'plant',note:value('storyForeshadowNote')};
}
function relationshipModal(item){
  if(!backendOnline)return toast('启动 SQLite 服务后才能编辑故事结构');
  const x=item||{};return storyModal(item?'编辑人物关系':'新增人物关系',`<p class="modal-help">关系用于提醒 AI 谁和谁之间存在稳定的目标、冲突或依赖。</p><label>起点设定<select id="storyFrom">${storyEntityOptions(x.from_entity_id)}</select></label><label>终点设定<select id="storyTo">${storyEntityOptions(x.to_entity_id)}</select></label><label>关系类型<input id="storyRelation" value="${esc(x.relation_type||'相关')}" placeholder="盟友 / 敌对 / 亲属 / 欠债"></label><label>备注<textarea id="storyRelationNote" placeholder="关系如何形成，当前状态是什么？">${escTextarea(x.note||'')}</textarea></label>`,async (w,submit)=>{const data=readStoryForm(w,'relationship');if(!data.from_entity_id||!data.to_entity_id)throw new Error('请选择两个设定');if(data.from_entity_id===data.to_entity_id)throw new Error('起点和终点不能相同');await submit(item?`/api/story/relationships/${encodeURIComponent(item.id)}`:'/api/story/relationships',item?'PATCH':'POST',data)},item);
}
function timelineModal(item){
  if(!backendOnline)return toast('启动 SQLite 服务后才能编辑故事结构');
  const x=item||{};return storyModal(item?'编辑时间线事件':'新增时间线事件',`<p class="modal-help">用事件记录“什么时候发生了什么”，帮助检查章节顺序与角色移动。</p><label>事件标题<input id="storyEventTitle" value="${esc(x.title||'')}" placeholder="例如：旧港停电，主角发现门缝里的信"></label><label>时间标记<input id="storyEventTime" value="${esc(x.event_time||'')}" placeholder="第一周·周三 / 纪元 2048"></label><label>关联章节<select id="storyEventChapter">${storyChapterOptions(x.chapter_id)}</select></label><label>涉及设定<select id="storyEventEntities" multiple size="4">${storyEntityMultiOptions(x.entity_ids)}</select></label><label>状态<select id="storyEventStatus"><option value="planned" ${x.status==='planned'?'selected':''}>计划</option><option value="canon" ${x.status==='canon'?'selected':''}>已发生</option><option value="uncertain" ${x.status==='uncertain'?'selected':''}>待确认</option></select></label><label>排序序号<input id="storyEventOrdinal" type="number" min="0" max="1000000" value="${Number(x.ordinal||0)}"></label><label>摘要<textarea id="storyEventSummary" placeholder="事件造成了什么可观察变化？">${escTextarea(x.summary||'')}</textarea></label>`,async (w,submit)=>{const data=readStoryForm(w,'timeline');if(!data.title)throw new Error('事件标题不能为空');await submit(item?`/api/story/timeline/${encodeURIComponent(item.id)}`:'/api/story/timeline',item?'PATCH':'POST',data)},item);
}
async function foreshadowSourcePayload(data,quote){
 if(!quote.trim()){
  if(['develop','payoff'].includes(data.kind))throw new Error('推进或回收伏笔需要填写当前正文中的原句');
  return data;
 }
 const sourceChapter=chapter(data.chapter_id);
 if(!sourceChapter)throw new Error('请选择原句所在章节');
 // 按用户看到的换行找位置，再取回原稿中的文字和范围，不能混用两套坐标。
 const body=sourceChapter.body,display=MoyuSync.editorText(body),text=MoyuSync.editorText(quote);
 const index=display.indexOf(text);
 if(index<0)throw new Error('该原句不在所选章节中');
 let start=MoyuSync.sourceOffset(body,index),end=MoyuSync.sourceOffset(body,index+text.length);
 if(display.indexOf(text,index+1)>=0){
  if(savedSelection?.chapter_id!==sourceChapter.id||savedSelection.body!==body||
   MoyuSync.editorText(body.slice(savedSelection.start,savedSelection.end))!==text)
   throw new Error('原句重复，请先在正文中选中具体一处，再打开此窗口');
  start=savedSelection.start;end=savedSelection.end;
 }
 return {...data,source_quote:body.slice(start,end),source_start:MoyuSync.codepointOffset(body,start),
  source_end:MoyuSync.codepointOffset(body,end),source_body_hash:await sha256(body)};
}
function foreshadowModal(item){
  if(!backendOnline)return toast('启动 SQLite 服务后才能编辑故事结构');
  const x=item||{};
  const selectedQuote=!item&&savedSelection?.chapter_id===activeChapter?savedSelection.body.slice(savedSelection.start,savedSelection.end):'';
  const plots=Object.values(state.plot).flat().filter(p=>p?.id).map(({id,stage,text})=>({id,stage,text}));
  return storyModal(item?'编辑伏笔链接':'新增伏笔链接',`<p class="modal-help">把一个伏笔卡片绑定到埋下、推进或回收它的章节，形成可追踪生命周期。</p><label>伏笔卡片<select id="storyPlot">${storyPlotOptions(x.plot_id)}</select></label><label>生命周期<select id="storyForeshadowKind"><option value="plant" ${x.kind==='plant'?'selected':''}>埋下</option><option value="develop" ${x.kind==='develop'?'selected':''}>推进</option><option value="payoff" ${x.kind==='payoff'?'selected':''}>回收</option></select></label><label>关联章节<select id="storyForeshadowChapter">${storyChapterOptions(item?x.chapter_id:activeChapter)}</select></label><label>正文原句<textarea id="storyForeshadowQuote">${escTextarea(x.source_quote||selectedQuote)}</textarea></label><label>备注<textarea id="storyForeshadowNote" placeholder="这一动作让读者知道什么，留下什么问题？">${escTextarea(x.note||'')}</textarea></label>`,async (w,submit)=>{
   let data=readStoryForm(w,'foreshadow');if(!data.plot_id)throw new Error('请先创建并选择伏笔卡片');
   data=await foreshadowSourcePayload(data,w.querySelector('#storyForeshadowQuote').value);
   data.expected_plot=plots.find(plot=>plot.id===data.plot_id);
   if(!data.expected_plot)throw new Error('伏笔卡片已变化，请重新打开核对');
   await submit(item?`/api/story/foreshadow-links/${encodeURIComponent(item.id)}`:'/api/story/foreshadow-links',item?'PATCH':'POST',data);
  },item);
}
function storyGraphSvg(relationships){
  const nodes=[];const seen=new Set();
  (relationships||[]).forEach(rel=>{
    [[rel.from_entity_id,rel.from_name,rel.from_kind],[rel.to_entity_id,rel.to_name,rel.to_kind]].forEach(([id,name,kind])=>{
      const key=String(id||name||'');if(!key||seen.has(key))return;seen.add(key);nodes.push({id:key,name:name||'未命名设定',kind:kind||'设定'});
    });
  });
  if(!nodes.length)return '<div class="empty">暂无足够关系生成图谱。先添加一条人物、势力或地点关系。</div>';
  const width=760;const columns=Math.min(4,Math.max(1,nodes.length));const rows=Math.ceil(nodes.length/columns);const height=Math.max(220,rows*116+40);const position=new Map(nodes.map((node,index)=>[node.id,{x:80+(index%columns)*(width-160)/Math.max(1,columns-1),y:58+Math.floor(index/columns)*116}]));
  const lines=(relationships||[]).map(rel=>{const from=position.get(String(rel.from_entity_id||rel.from_name||''));const to=position.get(String(rel.to_entity_id||rel.to_name||''));if(!from||!to)return '';const mid=(from.x+to.x)/2;const label=String(rel.relation_type||'相关').slice(0,18);return `<g class="story-edge"><path d="M ${from.x} ${from.y} C ${mid} ${from.y}, ${mid} ${to.y}, ${to.x} ${to.y}" marker-end="url(#story-arrow)"></path><text x="${mid}" y="${(from.y+to.y)/2-6}" text-anchor="middle">${esc(label)}</text></g>`}).join('');
  const cards=nodes.map(node=>{const p=position.get(node.id);return `<g class="story-node" tabindex="0"><title>${esc(node.name)} · ${esc(node.kind)}</title><rect x="${p.x-64}" y="${p.y-25}" width="128" height="50" rx="10"></rect><text x="${p.x}" y="${p.y-2}" text-anchor="middle">${esc(String(node.name).slice(0,16))}</text><text class="story-node-kind" x="${p.x}" y="${p.y+16}" text-anchor="middle">${esc(String(node.kind).slice(0,10))}</text></g>`}).join('');
  return `<div class="story-graph-wrap"><svg class="story-graph" viewBox="0 0 ${width} ${height}" role="img" aria-label="人物关系图"><defs><marker id="story-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z"></path></marker></defs>${lines}${cards}</svg><p class="story-graph-note">图谱只展示已保存的关系；线上的文字是关系类型，不代表因果先后。</p></div>`;
}
function storyTimelineHtml(events){
  if(!(events||[]).length)return '<div class="empty">暂无时间线事件。先记录一个改变局面的瞬间。</div>';
  return `<ol class="story-timeline">${events.map((event,index)=>{const chapterTitle=event.chapter_id?state.chapters.find(chapter=>chapter.id===event.chapter_id)?.title||'章节已删除':'未绑定章节';const status=event.status==='canon'?'已发生':event.status==='uncertain'?'待确认':'计划';const entities=(event.entity_ids||[]).map(id=>state.records.find(record=>record.id===id)?.name).filter(Boolean);return `<li class="story-timeline-item"><span class="story-timeline-dot" aria-hidden="true"></span><div class="story-timeline-content"><div class="story-timeline-heading"><span class="story-timeline-time">${esc(event.event_time||`事件 ${index+1}`)}</span><span class="story-scope-badge story-status-${esc(event.status||'planned')}">${status}</span></div><strong>${esc(event.title)}</strong><p>${esc(event.summary||'尚未填写事件摘要。')}</p><small>${esc(chapterTitle)}${entities.length?` · 涉及：${esc(entities.join('、'))}`:''}</small></div></li>`}).join('')}</ol>`;
}
function chapterNumberFromScope(value){if(typeof value==='number'&&Number.isFinite(value))return Math.trunc(value);const match=String(value||'').match(/(?:chapter|ch|第)?\s*(\d+)/i);return match?Number(match[1]):null}
function knowledgeBranches(scope){
 const list=Array.isArray(scope?.branches)&&scope.branches.length?scope.branches:scope?.branch_ids;
 return Array.isArray(list)?list.filter(id=>typeof id==='string'||Number.isInteger(id)).map(String):[];
}
function localKnowledgeReasons(item){
 const current=Math.max(1,state.chapters.findIndex(chapter=>chapter.id===activeChapter)+1);
 const branch=state.branch_id||state.project?.branch_id||'main';
 const scope=item?.knowledge_scope||{};
 const reasons=[];
 const start=chapterNumberFromScope(scope.available_from)??chapterNumberFromScope(item.valid_start);
 const end=chapterNumberFromScope(item.valid_end);
 if(start&&start>current)reasons.push('future_reveal');
 if(end&&end<current)reasons.push('state_expired');
 const branches=knowledgeBranches(scope);
 if([item.branch_id,scope.branch_id].some(id=>id!=null&&String(id)!==branch)||
   (branches.length&&!branches.includes(branch)))reasons.push('branch_scope');
 const allowed=scope.chapters;
 if(Array.isArray(allowed)&&allowed.length&&!allowed.map(chapterNumberFromScope).includes(current))reasons.push('chapter_scope');
 return reasons;
}
function knowledgeReasonLabel(reason){return ({ledger_history:'不属于当前章节的状态版本',future_state:'尚未到生效章节',expired_state:'状态已过有效期',unbounded_private_material:'私有状态未指定知情人',pov_knowledge:'当前视角尚未知晓',record_scope:'所属设定暂不可见',future_reveal:'未来章节尚未揭示',state_expired:'状态已过有效章节',branch_scope:'不属于当前分支',chapter_scope:'不属于当前章节范围'})[reason]||reason}
function knowledgeScopeHtml(){
 const states=storyMap.character_states||[],scope=storyMap.knowledge_scope||{};
 const sample=Array.isArray(scope.filtered)?scope.filtered:[];
 // 服务端的过滤明细包含多种素材且有条数上限。仅在明细缺失时对未列出的角色做本地判断。
 const complete=Array.isArray(scope.filtered)&&scope.filtered_count===sample.length;
 const filtered=new Map(sample.filter(item=>item&&(!item.kind||item.kind==='character_state'))
  .map(item=>[String(item.id),Array.isArray(item.reasons)?item.reasons:[]]));
 const rows=states.map(item=>{
  const exact=storyMap.character_scope?.[item.id];
  if(Array.isArray(exact))return {...item,reasons:exact,visible:!exact.length};
  const reasons=filtered.get(String(item.id))??(complete?[]:localKnowledgeReasons(item));
  return {...item,reasons,visible:!filtered.has(String(item.id))&&!reasons.length};
 });
 const hidden=rows.filter(item=>!item.visible);const visible=rows.length-hidden.length;const chapterIndex=Math.max(1,state.chapters.findIndex(chapter=>chapter.id===activeChapter)+1);if(!rows.length)return '<div class="empty">暂无人物状态。状态写入后，这里会显示它在当前章节是否可被 AI 看见。</div>';return `<div class="scope-summary"><strong>第 ${chapterIndex} 章可见 ${scope.character_states_visible??visible} 条</strong><span>已过滤 ${scope.character_states_filtered??hidden.length} 条</span><small>过滤只影响注入 AI 的当前上下文，不会删除原始状态。</small></div><div class="scope-review-list">${rows.map(item=>`<article class="scope-review-row ${item.visible?'scope-visible':'scope-filtered'}"><div><strong>${esc(item.entity_name||item.entity_id||'未命名人物')}</strong><span class="scope-attribute">${esc(item.attribute||'状态')}：${esc(typeof item.value==='string'?item.value:JSON.stringify(item.value??''))}</span></div><span class="story-scope-badge">${item.visible?'当前可见':'已过滤'}</span>${item.visible?`<p>时间 ${esc(item.valid_start||'未限定')}–${esc(item.valid_end||'未限定')} · 分支 ${esc(knowledgeBranches(item.knowledge_scope).join('、')||'未限定')}</p>`:`<p class="check-bad">原因：${esc(item.reasons.map(knowledgeReasonLabel).join('、')||'范围条件不满足')}</p>`}</article>`).join('')}</div>`;
}
function storyItem(kind,id){
 const rows={relationship:storyMap.relationships,timeline:storyMap.timeline,foreshadow:storyMap.foreshadowing}[kind];
 return rows?.find(row=>row.id===id);
}
function editStoryItem(kind,id){
 const item=storyItem(kind,id);
 if(!item)return toast('未读到原记录，请刷新结构后重新核对。');
 return {relationship:relationshipModal,timeline:timelineModal,foreshadow:foreshadowModal}[kind](item);
}
async function deleteStoryItem(kind,id){
  if(!backendOnline)return toast('启动 SQLite 服务后才能编辑故事结构');
  const item=storyItem(kind,id);
  if(!item)return toast('未读到原记录，请刷新结构后重新核对。');
  if(!confirm('删除这条结构记录？正文和设定卡不会被删除。'))return;
  const base={relationship:'/api/story/relationships',timeline:'/api/story/timeline',foreshadow:'/api/story/foreshadow-links'}[kind];
  const scope=currentWorkspace();
  try{
   await durableOperation(`${base}/${encodeURIComponent(id)}`,'DELETE',{reason:'author removed from story map',expected_story:MoyuSync.copy(item)});
   if(!isCurrentWorkspace(scope))return;
   await actions.refreshStory(true);
   if(isCurrentWorkspace(scope))toast('结构记录已删除');
  }catch(error){if(isCurrentWorkspace(scope))toast(`删除失败：${error.message}`)}
}
// 各个面板在脚本加载时登记入口。同名入口是编程错误，不能静默替换前一个面板。
function registerWorkspaceView(name,renderer){
 if(Object.hasOwn(views,name)||typeof renderer!=='function')throw new Error('页面入口重复或无效：'+name);
 views[name]=renderer;
}
function registerWorkspaceAction(name,handler){
 if(Object.hasOwn(actions,name)||typeof handler!=='function')throw new Error('操作入口重复或无效：'+name);
 actions[name]=handler;
}

const views={
story:()=>{const editable=backendOnline;const actionButtons=editable?'<div class="story-actions"><button class="ghost-btn" data-action="addRelationship">＋关系</button><button class="ghost-btn" data-action="addTimeline">＋事件</button><button class="ghost-btn" data-action="addForeshadow">＋伏笔链接</button></div>':'';const edit=(kind,id)=>editable?`<div class="story-card-actions"><button class="ghost-btn" data-action="edit${kind}" data-story-id="${safeId(id)}">编辑</button><button class="ghost-btn danger-btn" data-action="delete${kind}" data-story-id="${safeId(id)}">删除</button></div>`:'';return `<div class="view-head"><div><h2>故事结构</h2><p>把人物关系、时间线和伏笔生命周期变成可编辑的故事地图，写作前先校准，写作后再回看。</p></div><div class="view-head-actions"><button class="ghost-btn" data-action="refreshStory">↻ 刷新结构</button>${actionButtons}</div></div>${editable?'':'<section class="workflow-card"><div><span class="workflow-kicker">故事结构需要后端服务</span><h3>启动 SQLite 后编辑关系与时间线</h3><p>当前仍可在章节和设定库离线写作；启动本地服务后，这里的结构记录会和 AI 上下文、审查结果同步。</p></div><button class="primary-btn" data-action="refreshStory">重新连接</button></section>'}<section class="panel story-panel-wide"><div class="panel-title"><div><h3>关系图谱</h3><p class="panel-subtitle">从结构记录快速查看人物、势力和地点之间的稳定关系。</p></div><span>${storyMap.relationships.length} 条关系</span></div>${storyGraphSvg(storyMap.relationships)}</section><section class="panel story-panel-wide"><div class="panel-title"><div><h3>时间线总览</h3><p class="panel-subtitle">按排序序号和时间标记排列，计划事件与已发生事件一眼可见。</p></div><span>${storyMap.timeline.length} 个事件</span></div>${storyTimelineHtml(storyMap.timeline)}</section><section class="panel story-panel-wide"><div class="panel-title"><div><h3>人物状态知识范围</h3><p class="panel-subtitle">审查当前章节注入 AI 的状态边界，明确每条状态为何可见或被过滤。</p></div><span>${storyMap.character_states?.length||0} 条状态</span></div>${knowledgeScopeHtml()}</section><div class="story-grid"><section class="panel"><div class="panel-title"><h3>人物关系明细</h3><span>${storyMap.relationships.length} 条</span></div>${storyMap.relationships.map(r=>`<article class="result story-card"><strong>${esc(r.from_name)} → ${esc(r.to_name)}</strong><p>${esc(r.relation_type)} · ${esc(r.note||'')}</p>${edit('Relationship',r.id)}</article>`).join('')||'<div class="empty">暂无关系。点击“＋关系”把人物、势力或物品连接起来。</div>'}</section><section class="panel"><div class="panel-title"><h3>时间线明细</h3><span>${storyMap.timeline.length} 个事件</span></div>${storyMap.timeline.map(t=>`<article class="result story-card"><strong>${esc(t.event_time||'未定时间')} · ${esc(t.title)}</strong><p>${esc(t.summary||'')}</p><small>${t.chapter_id?'已绑定章节':'未绑定章节'} · ${esc(t.status||'planned')}</small>${edit('Timeline',t.id)}</article>`).join('')||'<div class="empty">暂无事件。先记录一个改变局面的瞬间。</div>'}</section></div><section class="panel story-panel-wide"><div class="panel-title"><h3>伏笔生命周期</h3><span>${storyMap.foreshadowing.length} 条链接</span></div>${storyMap.foreshadowing.map(f=>`<article class="result story-card"><strong>${esc(f.kind==='plant'?'埋下':f.kind==='develop'?'推进':'回收')} · ${esc(f.text)}</strong><p>${esc(f.chapter_title||'未绑定章节')} · ${esc(f.note||'')}</p>${edit('Foreshadow',f.id)}</article>`).join('')||'<div class="empty">暂无伏笔链接。先在“情节与伏笔”创建卡片，再绑定发生章节。</div>'}</section><section class="panel story-panel-wide"><div class="panel-title"><h3>冲突提示</h3><span>${storyMap.conflicts.length} 个</span></div>${storyMap.conflicts.map(c=>`<article class="result check-bad"><strong>冲突实体：${esc(c.entity_id)}</strong><p>记忆 ${esc(c.memory_id||'')} · ${esc(c.status||'')}，请回到记忆中枢核对证据。</p></article>`).join('')||'<div class="empty">当前没有检测到记忆冲突。</div>'}</section>`},
search:()=>`<div class="view-head"><div><h2>全文搜索</h2><p>搜索章节正文和设定卡片。</p></div></div><div class="search-box"><input id="searchInput" placeholder="搜索人物、句子、关键词…"><button class="primary-btn" data-action="search">搜索</button></div><div id="searchResults"><div class="empty">输入关键词，开始检索。</div></div>`
};
function requestText(label,initial='',{title='填写内容',current=null,prepare=null}={}){
 textRequestCancel?.();
 const owner=requestedProject,branch=state.branch_id||state.project?.branch_id||'main';
 const stillCurrent=()=>owner===requestedProject&&branch===(state.branch_id||state.project?.branch_id||'main')&&
  (!current||current());
 if(!stillCurrent())return Promise.resolve(null);
 return new Promise(resolve=>{
  const previousFocus=document.activeElement,dialog=document.createElement('dialog');
  const identifier='text-request-'+crypto.randomUUID(),heading=identifier+'-heading';
  dialog.className='modal text-request-dialog';dialog.dataset.textRequest='';
  dialog.setAttribute('aria-labelledby',heading);
  dialog.innerHTML=`<form><h3 id="${heading}">${esc(title)}</h3><label for="${identifier}">${esc(label)}</label>
   <textarea id="${identifier}" data-text-input rows="4" autocomplete="off" autofocus></textarea>
   <div class="modal-actions"><button type="button" class="ghost-btn" data-text-cancel>取消</button>
   <button type="submit" class="primary-btn" data-text-submit>确认</button></div></form>`;
  const input=dialog.querySelector('[data-text-input]');input.value=String(initial??'');input.defaultValue=input.value;
  let settled=false;
  const finish=value=>{
   if(settled)return;settled=true;
   input.value='';if(dialog.open)dialog.close();dialog.remove();
   if(textRequestCancel===cancel)textRequestCancel=null;
   if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});
   resolve(value);
  };
  const cancel=()=>finish(null);textRequestCancel=cancel;
  dialog.querySelector('[data-text-cancel]').onclick=cancel;
  const readValue=prepare?.(dialog,input)||(()=>input.value);
  dialog.querySelector('form').onsubmit=event=>{
   event.preventDefault();
   if(settled)return;
   if(!stillCurrent())return cancel();
   const value=readValue();
   if(value!==undefined)finish(value);
  };
  dialog.addEventListener('cancel',event=>{event.preventDefault();cancel()});
  dialog.addEventListener('close',cancel);
  document.body.append(dialog);
  try{dialog.showModal();input.focus();input.select()}
  catch{cancel();toast('填写窗口暂时无法打开，请重新操作')}
 });
}
function modal(title,body,onSave){const scope=currentWorkspace();const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.innerHTML=`<div class="modal"><h3>${title}</h3>${body}<div class="modal-actions"><button class="ghost-btn" data-close>取消</button><button class="primary-btn" data-ok>保存</button></div></div>`;document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();wrap.querySelector('[data-ok]').onclick=()=>{if(!isCurrentWorkspace(scope))return toast('作品或版本已切换，请保留输入内容并回到原作品重新打开');if(onSave(wrap)===false)return;wrap.remove();save();render();toast('已保存')};return wrap}
function bind(){
 document.querySelectorAll('[data-chapter]').forEach(b=>b.onclick=()=>{if(openWorkspaceChapter(b.dataset.chapter))render()});
 document.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>actions[b.dataset.action]?.(b));
 const title=document.querySelector('#chapterTitle'),body=document.querySelector('#chapterBody'),status=document.querySelector('#chapterStatus');
 if(title&&body){
  bindEditorInputSync(title,'title');bindEditorInputSync(body,'body');
  const sync=(key,input)=>{
   const c=chapter();if(!c)return;
   // 单行输入框会去除换行，多行输入框会把回车折叠成换行。只接收显示内容的实际变化。
   const raw=c[key]||'',value=input.value;
   if(value===raw||value===(input.tagName==='TEXTAREA'?MoyuSync.editorText(raw):raw.replace(/[\r\n]/g,'')))return;
   c[key]=value;c.updated=Date.now();
   invalidateChapterReview(c);
   save();refreshEditorCounts(c);
  };
  title.oninput=()=>sync('title',title);
  body.oninput=()=>sync('body',body);
  Object.entries(CHAPTER_PLAN_FIELDS).forEach(([id,key])=>{
   const input=document.querySelector('#'+id);
   if(!input)return;
   bindEditorInputSync(input,key);
   input.addEventListener('input',()=>sync(key,input));
  });
 }
 if(status){
  const scope=currentWorkspace(),id=activeChapter;
  status.onchange=()=>{
   if(!isCurrentWorkspace(scope)||id!==activeChapter||document.querySelector('#chapterStatus')!==status)return;
   const c=chapter(id);if(!c||c.status===status.value)return;
   c.status=status.value;invalidateChapterReview(c);c.updated=Date.now();
   save();refreshEditorCounts(c);toast(`章节状态已更新为“${c.status}”`);
  };
 }
 document.querySelector('#searchInput')?.addEventListener('keydown',e=>e.key==='Enter'&&actions.search());document.querySelectorAll('[data-record]').forEach(b=>b.onclick=()=>editorSurface.editRecord(b.dataset.record));document.querySelector('#aiGenerate')?.addEventListener('click',editorSurface.generate);document.querySelector('#aiAdopt')?.addEventListener('click',adoptAI);document.querySelector('#aiCopy')?.addEventListener('click',async()=>{if(!aiDraft)return;try{await navigator.clipboard.writeText(document.querySelector('#aiOutput').value);toast('候选已复制')}catch{document.querySelector('#aiOutput').select()}});document.querySelector('#aiClear')?.addEventListener('click',clearAI);const generateButton=document.querySelector('#aiGenerate');if(generateButton&&!generateButton.parentElement.querySelector('[data-context-preview]')){const preview=document.createElement('button');preview.className='ghost-btn';preview.dataset.contextPreview='1';preview.textContent='上下文预览';preview.onclick=()=>actions.contextPreview();generateButton.after(preview);const contract=document.createElement('button');contract.className='ghost-btn';contract.textContent='任务契约';contract.onclick=aiPromptContract;preview.after(contract)}
 // 回执迟到时焦点可能仍在旧稿。保护选字以及分次输入，避免一句话落在两份稿件里。
 authorGuardButtonAction(document.querySelector('#aiClear'),authorCaptureCandidateAction);
 bindCandidateOutput(document.querySelector('#aiOutput'));
 bindInstructionDraft();syncBudgetContinuationRow();
 renderReferenceTools();document.querySelector('#aiTask')?.addEventListener('change',()=>{renderReferenceTools();syncBudgetContinuationRow()});
}
window.addEventListener('beforeunload',retryInstructionDrafts);

document.addEventListener('click',e=>{
 const assertion=e.target.closest?.('[data-assertion-review]');if(!assertion)return;e.preventDefault();e.stopPropagation();
 const wrap=assertion.closest('[data-memory-evidence-dialog]'),scope=memoryEvidenceScopes.get(wrap);
 if(!memoryEvidenceCurrent(scope)){wrap?.remove();return}
 reviewAssertion(assertion.dataset.assertionReview,assertion.dataset.assertionState,assertion.dataset.memoryId,scope,wrap);
},true);
document.addEventListener('click',event=>{const button=event.target.closest?.('[data-search-jump]');if(!button)return;event.preventDefault();openSearchEvidence(button).catch(error=>toast(`原文定位失败：${error.message}`))});
async function refreshStory(silent=false){
 const sequence=++storyRefreshSequence;
 const host=document.querySelector('#main [data-action="refreshStory"]');
 if(view!=='story'||!host){storyLoaded=false;return}
 if(!backendOnline){if(silent!==true)toast('连接本机服务后才能读取故事结构');return}
 const scope=referenceScope(),key=referenceScopeKey(scope);
 const headers={Accept:'application/json','X-Moyu-Project':scope.project_id,'X-Moyu-Branch':scope.branch_id};
 // 本页可能在等待期间被关闭，或在原作品原章节重新打开。只有最新一页可以重绘。
 const current=()=>sequence===storyRefreshSequence&&host.isConnected&&view==='story'&&
  key===referenceScopeKey()&&key===storyScopeKey;
 try{
  const result=await fetch('/api/story-map',{headers});
  if(!result.ok)throw new Error(`读取失败（${result.status}）`);
  const structure=await result.json();
  if(!current())return;
  structure.knowledge_scope={};
  try{
   const context=await fetch(`/api/context?chapter_id=${encodeURIComponent(scope.chapter_id||'')}&retrieval_profile=${profileQuery()}&character_scope=1`,{headers});
   if(context.ok){
    const data=await context.json();
    structure.knowledge_scope=data.budget?.knowledge_scope||{};
    structure.character_scope=data.character_scope;
   }
  }catch{}
  if(!current())return;
  const apply=()=>{
   // 保持按下时看到的内容与按钮一致，直到浏览器完成原本的点击或取消。
   if(!current())return;
   storyMap={...structure,character_states:Array.isArray(structure.character_states)?structure.character_states:[]};
   storyLoaded=true;storyLoadedChapter=activeChapter;render();
   if(silent!==true)toast('故事结构已刷新');
  };
  if(!authorDeferControlRefresh(document.querySelector('#main'),apply,()=>true))apply();
 }catch(error){
  if(current())toast(`故事结构读取失败，请刷新重试（${error.message}）`);
 }
}
const actions={refreshStory,addRelationship:()=>relationshipModal(),addTimeline:()=>timelineModal(),addForeshadow:()=>foreshadowModal(),editRelationship:button=>editStoryItem('relationship',button?.dataset.storyId),editTimeline:button=>editStoryItem('timeline',button?.dataset.storyId),editForeshadow:button=>editStoryItem('foreshadow',button?.dataset.storyId),deleteRelationship:button=>deleteStoryItem('relationship',button?.dataset.storyId),deleteTimeline:button=>deleteStoryItem('timeline',button?.dataset.storyId),deleteForeshadow:button=>deleteStoryItem('foreshadow',button?.dataset.storyId),refreshMemory:()=>{captureMemories(true);save();render()},newRecord:()=>editorSurface.editRecord()};
actions.finalCheck=()=>showFinalizationCheck();
actions.search=runSearch;
actions.contextPreview=async()=>{
 const c=chapter();if(!c)return toast('请先选择章节');
 syncReferenceScope();
 const sequence=++aiPreviewSeq;
 try{
  const snapshot=aiRequestSnapshot(c,document.querySelector('#aiTask')?.value||'continue',
   document.querySelector('#aiInstruction')?.value||'');
  const profile=snapshot.payload.retrieval_profile,controls=snapshot.payload.material_controls;let pack;
  if(snapshot.references.selections.length&&!backendOnline)throw new Error('请先恢复连接，再核对本次参考原句');
  if(backendOnline){
   try{
    await sealAIPreviewSnapshot(snapshot);
    const previewSource={...snapshot.payload.source,range:{
     start:snapshot.payload.source.range.start,end:snapshot.payload.source.range.end}};
    const query=new URLSearchParams({chapter_id:c.id,task:snapshot.task,instruction:snapshot.instruction,
     materials:JSON.stringify(controls),retrieval_profile:JSON.stringify(profile),
     source:JSON.stringify(previewSource),reference_selections:JSON.stringify(snapshot.references.selections)});
    const response=await fetch(`${API_BASE}/context?${query}`,{headers:{
     'X-Moyu-Project':snapshot.references.scope.project_id,'X-Moyu-Branch':snapshot.references.scope.branch_id}});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||`材料预览读取失败（${response.status}）`);
    pack=result;
   }catch(error){if(snapshot.references.selections.length||!isMissingEndpoint(error))throw error;pack=null}
  }
  if(sequence!==aiPreviewSeq||!aiRequestCurrent(snapshot))return;
  if(!pack)pack={budget:{retrieved_count:0,previous_count:0,estimated_tokens:Math.ceil((c.body||'').length/4),
   retrieval:'offline',profile},current_chapter:{plan:{}},retrieved_chapters:[],previous_chapters:[],
   memory:state.memory.filter(m=>m.status==='已确认').map(m=>({id:m.id,name:m.name,source_chapter_id:m.source_chapter_id,source_span_id:m.source_span_id}))};
  const b=pack.budget||{},truncation=b.truncation||{},scope=b.knowledge_scope||{};
  const truncationNote=truncation.applied?`已裁剪 ${truncation.removed?.length||0} 项、截短 ${(truncation.clipped||[]).length} 项；固定 ${(truncation.pinned||[]).length} 项。`:'';
  const scopeNote=scope.character_states_filtered?`已隐藏 ${scope.character_states_filtered} 条超出当前章节范围的人物状态。`:'';
  const items=[...(pack.previous_chapters||[]).map(x=>({...x,kind:'chapters',label:`近章：${x.title}`})),
   ...(pack.retrieved_chapters||[]).map(x=>({...x,kind:'chapters',label:`召回：${x.title} · 相关度 ${x.relevance}`})),
   ...(pack.records||[]).map(x=>({...x,kind:'records',label:`设定：${x.type||'卡片'} · ${x.name}`})),
   ...(pack.memory||[]).map(x=>({...x,kind:'memory',label:`记忆：${x.name}`}))];
  const checked=(item,field)=>controls[item.kind]?.[item.id]?.[field]?'checked':'',shownProfile=b.profile||profile;
  const fields=[['max_tokens','预算 tokens',4000,64000,1],['chapter_top_k','召回章节',0,50,1],
   ['recent_window','近章窗口',0,10,1],['memory_top_k','记忆上限',0,120,1],['record_top_k','设定上限',0,80,1],
   ['min_term_coverage','词面覆盖下限',0,1,0.05]];
  const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.referencePreview='1';
  wrap.innerHTML=`<div class="modal context-modal"><h3>AI 材料与提示预览</h3><p class="modal-help">估算 ${b.estimated_tokens||0} tokens，
   当前预算 ${b.max_tokens||profile.max_tokens}。${esc(truncationNote)} ${esc(scopeNote)}</p>
   ${referencePassageMarkup(pack.reference_passages)}<section class="context-profile"><div class="profile-heading"><strong>上下文配置</strong></div>
   <div class="profile-grid">${fields.map(([key,label,min,max,step])=>`<label>${label}<input type="number" data-profile="${key}"
    value="${shownProfile[key]??profile[key]}" min="${min}" max="${max}" step="${step}"></label>`).join('')}</div></section>
   <div class="material-list">${items.length?items.map(x=>`<label class="material-row"><input type="checkbox" data-material-pin data-kind="${x.kind}"
    data-id="${safeId(x.id)}" ${checked(x,'pin')}> 固定 <input type="checkbox" data-material-omit data-kind="${x.kind}" data-id="${safeId(x.id)}"
    ${checked(x,'omit')}> 排除 <input type="number" class="material-order" data-material-order data-kind="${x.kind}" data-id="${safeId(x.id)}"
    value="${controls[x.kind]?.[x.id]?.order??''}" placeholder="顺序" min="0" max="999"><span>${esc(x.label)}</span></label>`).join(''):
    '<p class="modal-help">暂无可召回来源。</p>'}</div><p class="form-error" data-preview-error role="alert"></p>
   <div class="modal-actions"><button type="button" class="ghost-btn" data-profile-reset>恢复默认配置</button>
   <button type="button" class="ghost-btn" data-prompt-preview>完整 Prompt 预览</button><button type="button" class="ghost-btn" data-close>关闭</button>
   <button type="button" class="primary-btn" data-save-material>保存材料选择</button></div></div>`;
  document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
  const readProfile=()=>{
   const next={};wrap.querySelectorAll('[data-profile]').forEach(input=>{
    const key=input.dataset.profile,normalized=normalizeProfileValue(key,Number(input.value));
    next[key]=normalized!==null?normalized:profile[key];
   });return next;
  };
  const readControls=()=>{
   const next=MoyuSync.copy(controls);
   wrap.querySelectorAll('[data-material-pin],[data-material-omit],[data-material-order]').forEach(input=>{
    const kind=input.dataset.kind,id=input.dataset.id;next[kind]??={};next[kind][id]??={};
    if(input.hasAttribute('data-material-order')){
     if(input.value==='')delete next[kind][id].order;else next[kind][id].order=Number(input.value);
    }else next[kind][id][input.hasAttribute('data-material-pin')?'pin':'omit']=input.checked;
   });return next;
  };
  wrap.querySelector('[data-profile-reset]').onclick=()=>{
   wrap.querySelectorAll('[data-profile]').forEach(input=>input.value=CONTEXT_PROFILE_DEFAULTS[input.dataset.profile]);
  };
  wrap.querySelector('[data-save-material]').onclick=()=>{
   if(!referenceScopeCurrent(snapshot.references))return;
   saveMaterialControls(readControls());saveRetrievalProfile(readProfile());wrap.remove();toast('材料与上下文配置已保存');
  };
  wrap.querySelector('[data-prompt-preview]').onclick=async()=>{
   const button=wrap.querySelector('[data-prompt-preview]');button.disabled=true;
   try{
    if(!backendOnline)throw new Error('请先恢复连接，再查看完整提示');
    const request={...snapshot,payload:{...snapshot.payload,material_controls:readControls(),retrieval_profile:readProfile()}};
    const data=await readAIPromptPreview(request);
    if(!wrap.isConnected||sequence!==aiPreviewSeq)return;
    const preview=document.createElement('div');preview.className='modal-backdrop';preview.dataset.referencePreview='1';
    preview.innerHTML=`<div class="modal candidate-modal"><h3>完整 Prompt 预览</h3><p class="modal-help">${data.prompt_chars||0} 字符，
     约 ${data.estimated_tokens||0} tokens</p>${referencePassageMarkup(data.reference_passages)}
     ${pinMemoryPreview(data.memory_report)}
     <pre class="prompt-preview">${esc((data.system||'')+'\n\n'+(data.user||''))}</pre>
     <div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button></div></div>`;
    document.body.append(preview);preview.querySelector('[data-close]').onclick=()=>preview.remove();
   }catch(error){if(wrap.isConnected)wrap.querySelector('[data-preview-error]').textContent=error.message}
   finally{button.disabled=false}
  };
 }catch(error){if(sequence===aiPreviewSeq)toast(error.message)}
};
function localReview(c){const chars=chapterNetCharacters(c);const blocking=[];const warnings=[];if(chars<60)blocking.push({code:'too_short',message:'正文少于 60 个非空白字符。'});if(c.status!=='完成')blocking.push({code:'status_incomplete',message:'章节状态还不是“完成”。'});if(!c.chapter_goal)warnings.push({code:'missing_goal',message:'没有填写本章任务卡目标。'});if(!c.hook)warnings.push({code:'missing_hook',message:'没有填写章节出口或钩子。'});if(!c.recap)warnings.push({code:'missing_recap',message:'尚未沉淀章节回顾，长篇召回会变弱。'});const tags=[...c.body.matchAll(/(?:【|\[)(人物|物品|地点|势力)(?:】|\])\s*([^\n，。]+)/g)];tags.forEach(t=>{if(!state.records.some(r=>r.type===t[1]&&r.name===t[2].trim()))warnings.push({code:'unknown_entity',message:`标记实体“${t[2].trim()}”尚未进入设定库。`})});const pending=state.memory.filter(m=>m.source_chapter_id===c.id&&m.status!=='已确认').length;if(pending)warnings.push({code:'pending_memory',message:`本章仍有 ${pending} 条记忆候选未确认。`});return {chapter_id:c.id,status:blocking.length?'needs_revision':'passed',score:Math.max(0,100-blocking.length*35-warnings.length*8),blocking,warnings,checked_at:new Date().toISOString()}}
function showReviewReport(report){const wrap=document.createElement('div');wrap.className='modal-backdrop';const items=[...(report.blocking||[]).map(x=>`<li class="check-bad">阻断 · ${esc(x.message)}</li>`),...(report.warnings||[]).map(x=>`<li>建议 · ${esc(x.message)}</li>`)];wrap.innerHTML=`<div class="modal"><h3>本章审查 · ${report.score} 分</h3><p class="modal-help">审查只生成报告，不会自动改正文。${report.status==='passed'?'当前章节满足基础归档条件。':'请处理阻断项，或由作者确认后继续。'}</p>${items.length?`<ul class="check-list">${items.join('')}</ul>`:'<p class="modal-help check-ok">没有发现基础阻断项或提醒。</p>'}<div class="modal-actions"><button class="ghost-btn" data-close>关闭</button></div></div>`;document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove()}

actions.startWriting=()=>modal('开始一个新故事',`<p class="modal-help">先回答五个问题，墨屿会建立故事骨架并把你带进第一章。之后每一章都沿着“写作 → 记忆确认 → 回顾 → 下一章”推进。</p><label>作品名</label><input id="wTitle" placeholder="例如：雾中的第七码头"><label>一句话故事设定</label><textarea id="wPremise" placeholder="谁，在什么处境下，想得到什么？"></textarea><label>类型</label><input id="wGenre" placeholder="例如：悬疑 / 科幻 / 言情"><label>主角</label><input id="wHero" placeholder="姓名或身份"><label>眼前阻力</label><textarea id="wConflict" placeholder="什么正在阻止主角？本章必须付出什么代价？"></textarea>`,w=>{const title=w.querySelector('#wTitle').value.trim(),premise=w.querySelector('#wPremise').value.trim(),genre=w.querySelector('#wGenre').value.trim(),hero=w.querySelector('#wHero').value.trim(),conflict=w.querySelector('#wConflict').value.trim();if(!title||!premise||!hero||!conflict){toast('请至少填写作品名、故事设定、主角和眼前阻力');return false}state.project={...state.project,title,genre,summary:premise,book_status:'writing'};let first=state.chapters[0];if(!first||first.title==='第一章 还没有开始的故事'){first={id:crypto.randomUUID(),title:'第一章 · 起点',body:'',status:'草稿',updated:Date.now()};state.chapters=[first]}first.title='第一章 · 起点';first.body=`场景目标：让读者看见主角此刻最想得到什么。\n\n眼前阻力：${conflict}\n\n【人物】${hero}\n\n从一个正在发生的动作开始：`;first.status='进行中';first.chapter_goal=conflict;first.review_status='unreviewed';first.review={};first.updated=Date.now();selectWorkspaceChapter(first.id);if(!state.records.some(r=>r.type==='人物'&&r.name===hero))state.records.push({id:crypto.randomUUID(),type:'人物',name:hero,description:`主角。欲望来自：${premise}`});if(!state.plot.setup.some(x=>(typeof x==='string'?x:x.text)===conflict))state.plot.setup.push(conflict);setWorkspaceView('editor');aiDraft=null});
actions.continueWriting=()=>{if(state.project.book_status==='complete')return toast('全书已完稿，请先在终稿检查中恢复写作');const current=state.chapters.find(c=>c.status!=='完成')||state.chapters[state.chapters.length-1];if(!current)return actions.startWriting();openWorkspaceChapter(current.id);render()};
function recordKnowledgeOwners(record){
 const scope=record.knowledge_scope||{},lists=[record.known_by,scope.known_by,scope.characters,scope.entities]
  .filter(value=>Array.isArray(value)&&(value.length||record.private||scope.private));
 if(!lists.length)return record.private||scope.private?[]:null;
 return lists[0].filter(value=>lists.every(list=>list.includes(value)));
}
function recordScopeLabel(record){
 const scope=record.knowledge_scope||{},owners=recordKnowledgeOwners(record),parts=[];
 const start=chapterNumberFromScope(scope.available_from||record.available_from||record.valid_start||scope.valid_start);
 const end=chapterNumberFromScope(record.valid_end||scope.valid_end);
 if(start)parts.push(`第 ${start} 章起`);if(end)parts.push(`至第 ${end} 章`);
 parts.push(owners===null?'所有视角':owners.length?`知情：${owners.map(id=>state.records.find(item=>item.id===id)?.name||id).join('、')}`:'仅作者可见');
 const mode=record.epistemic_mode||scope.epistemic_mode;
 if(mode&&mode!=='world_truth')parts.push({character_belief:'人物认知',author_plan:'作者计划',narrator:'叙述信息',inference:'推测'}[mode]||mode);
 return parts.join(' · ');
}
function recordEditSnapshot(record,includeScope=false){
 if(!record)return null;
 const fields={type:record.type,name:record.name,aliases:record.aliases||[],description:record.description||''};
 if(includeScope){
  for(const key of ['knowledge_scope','known_by','private','epistemic_mode','available_from','valid_start','valid_end'])
   fields[key]=record[key]??null;
 }
 return MoyuSync.copy(fields);
}
function openRecordForm(id){
 const r=id?state.records.find(x=>x.id===id):{type:'人物',name:'',description:'',aliases:[]};if(!r)return;
 const expectedRecord=id?recordEditSnapshot(r,true):null;
 const owner=requestedProject,branch=state.branch_id||state.project?.branch_id||'main',scope=r.knowledge_scope||{},owners=recordKnowledgeOwners(r);
 const current=()=>owner===requestedProject&&branch===(state.branch_id||state.project?.branch_id||'main');
 const start=chapterNumberFromScope(scope.available_from||r.available_from||r.valid_start||scope.valid_start)||'';
 const end=chapterNumberFromScope(r.valid_end||scope.valid_end)||'';
 const visibility=owners===null?'all':owners.length?'people':'author';
 const modes={world_truth:'世界事实',character_belief:'人物认知或误信',author_plan:'尚未发生的作者计划',narrator:'叙述信息',inference:'推测'};
 editorSurface.form(id?'编辑设定':'新建设定',`<label>类型</label><input id="recordType" value="${esc(r.type)}" placeholder="人物 / 地点 / 势力 / 物品">
 <label>名称</label><input id="recordName" value="${esc(r.name)}" required>
 <label>别名</label><input id="recordAliases" value="${esc((Array.isArray(r.aliases)?r.aliases:[]).join('、'))}" placeholder="阿岚、小岚">
 <label>描述</label><textarea id="recordDesc">${escTextarea(r.description)}</textarea>
 <fieldset class="record-scope-fields"><legend>写作可见范围</legend>
 <label>信息类型<select id="recordMode">${Object.entries(modes).map(([value,label])=>`<option value="${value}" ${(r.epistemic_mode||scope.epistemic_mode||'world_truth')===value?'selected':''}>${label}</option>`).join('')}</select></label>
 <label>可用视角<select id="recordVisibility"><option value="all" ${visibility==='all'?'selected':''}>所有视角</option><option value="people" ${visibility==='people'?'selected':''}>仅指定知情人物</option><option value="author" ${visibility==='author'?'selected':''}>仅作者可见</option></select></label>
 <label>知情人物<select id="recordKnown" multiple size="3">${storyEntityMultiOptions(owners||[])}</select></label>
 <div class="settings-fields"><label>第几章起可用<input id="recordAvailable" type="number" min="1" max="10000" value="${start}" placeholder="不限"></label>
 <label>到第几章有效<input id="recordUntil" type="number" min="1" max="10000" value="${end}" placeholder="不限"></label></div></fieldset>`,async w=>{
  if(!current())throw new Error('作品已经切换，请重新打开设定');
  const aliases=normalizeAliases((w.querySelector('#recordAliases').value||'').split(/[、,，\n]/));
  if(!aliases)throw new Error('别名最多20个，每个不超过100字');
  const selected=w.querySelector('#recordVisibility').value;
  const known=selected==='people'?[...w.querySelector('#recordKnown').selectedOptions].map(option=>option.value):[];
  if(selected==='people'&&!known.length)throw new Error('请选择至少一位知情人物');
  const available=w.querySelector('#recordAvailable').value,until=w.querySelector('#recordUntil').value;
  if(available&&until&&Number(until)<Number(available))throw new Error('结束章节不能早于开始章节');
  const nextScope={...scope,known_by:known,private:selected!=='all',epistemic_mode:w.querySelector('#recordMode').value,
   available_from:available,valid_start:available,valid_end:until};
  delete nextScope.characters;delete nextScope.entities;
  const payload={type:w.querySelector('#recordType').value.trim()||'其他',name:w.querySelector('#recordName').value.trim(),
   aliases,description:w.querySelector('#recordDesc').value,knowledge_scope:nextScope,known_by:known,
   private:nextScope.private,epistemic_mode:nextScope.epistemic_mode,available_from:available,valid_start:available,valid_end:until};
  if(!payload.name)throw new Error('请填写设定名称');
  if(Array.from(payload.name).length>500||Array.from(payload.type).length>100||Array.from(payload.description).length>20000)
   throw new Error('设定名称、类型或描述超过支持的字数');
  if(id)payload.expected_record=expectedRecord;
  if(backendOnline)await durableOperation(id?`/api/records/${encodeURIComponent(id)}`:'/api/records',id?'PATCH':'POST',payload,current);
  else{
   const target=id?state.records.find(item=>item.id===id):{id:crypto.randomUUID()};
   Object.assign(target,payload);if(!id)state.records.push(target);save();
  }
  if(!current())return;
  editorSurface.refreshKnowledge();
  toast(backendOnline?'设定和可见范围已保存到本机':'设定和可见范围已保留为本页草稿');
 });
}
let toastDismissTimer=null;
function toast(t,duration=1500){
 const x=document.querySelector('#toast');
 clearTimeout(toastDismissTimer);
 x.textContent=t;
 x.classList.add('show');
 toastDismissTimer=setTimeout(()=>{
  x.classList.remove('show');
  toastDismissTimer=null;
 },duration);
}
document.querySelector('#finalCheckBtn').onclick=showFinalizationCheck;
document.querySelector('#importBtn').onclick=()=>document.querySelector('#fileInput').click();
// 章节计划等子编辑器已经处理过保存时，不再用正文的保存状态覆盖它们。
document.addEventListener('keydown',async event=>{
 if(event.defaultPrevented||!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='s')return;
 event.preventDefault();
 if(!editorSurface||event.isComposing||event.keyCode===229||event.repeat)return;
 if(editorSurface.hasDialog())return toast('请先处理当前对话框');
 if(desktopOffline)return showDesktopRecovery();
 const scope=currentWorkspace();
 if(!await bookNavigation.savePlan())return;
 if(!isCurrentWorkspace(scope))return;
 if(mergePending){showMergeConflict();return}
 if(windowDrafts.hasPending()){
  retryBufferedDrafts();
  // 只改了窗口便签或助手消息时，不为一次重试制造新的正文版本。
  if(!isDirty()&&!saveError&&!syncInFlight&&!hasUnstoredCandidateEdits())
   return toast(windowDrafts.hasPending()?'草稿暂存失败，请保持窗口打开或复制留存。':'草稿已暂存到本机');
 }
 try{
  if(hasUnstoredCandidateEdits()){
   taskQueue.persist({immediate:true});
   if(aiDraft)editorSurface.presentCandidate(aiDraft);
  }
  save();
  const saved=await syncBackend();
  if(!isCurrentWorkspace(scope)||editorSurface.hasDialog())return;
  const pending=hasUnstoredCandidateEdits();
  if(saved&&!isDirty()&&!saveError&&!mergePending){
   if(windowDrafts.hasPending())return toast('正文已保存，另有草稿暂存失败，请保持窗口打开。');
   toast(pending?'正文已保存，候选修改未保存，请先复制留存':'已保存到本机');
   return;
  }
  if(mergePending){showMergeConflict();return}
  const cached=cacheDraft();
  saveIndicator();
  const message=!cached?saveError:saveError||'已暂存草稿，尚未同步到本机书库';
  toast(pending?message+'。候选修改未保存，请先复制留存':message);
 }catch(error){if(isCurrentWorkspace(scope))toast('保存尚未完成，请保持窗口打开并检查保存状态')}
});
