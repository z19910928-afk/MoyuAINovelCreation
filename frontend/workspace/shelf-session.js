'use strict';

// 窗口的书架、选书和菜单状态。

let authorProjects=[];

let authorHubLoadedFromServer=false;

// 当前窗口的作品编号由 app.js 在读取本地草稿前恢复。
const AUTHOR_LAST_VIEW_KEY='moyu.studio.lastView';

const AUTHOR_HUB_RECENT_KEY='moyu.studio.lastOpenedMap';

let authorHubActive=false;

let authorHubReturnSettings=false;

let authorHubSummary=null;

const authorProjectProfiles=new Map();

function authorReadEnteredProject(){
 if(location.protocol==='file:')return 'offline-file';
 return readWindowValue(AUTHOR_HUB_SESSION_KEY)||'';
}

function authorReadLastOpenedMap(){
 try{const raw=JSON.parse(localStorage.getItem(AUTHOR_HUB_RECENT_KEY)||'{}');return raw&&typeof raw==='object'?raw:{}}catch{return {}}
}

function authorTouchLastOpened(id){
 if(!id)return;
 try{
  const map=authorReadLastOpenedMap();
  map[String(id)]=Date.now();
  localStorage.setItem(AUTHOR_HUB_RECENT_KEY,JSON.stringify(map));
 }catch{}
}

function authorMarkProjectEntered(id){
 authorHubActive=false;
 authorHubReturnSettings=false;
 const target=String(id||requestedProject||state?.project?.id||'default-project');
 authorTouchLastOpened(target);
 try{if(location.protocol!=='file:'&&target)sessionStorage.setItem(AUTHOR_HUB_SESSION_KEY,target)}catch{}
}

function authorExitToProjectHub(){
 if(editorCompositionBlocksNavigation())return false;
 if(location.protocol==='file:'){setWorkspaceView('library');render();return}
 authorHubActive=true;
 authorHubReturnSettings=false;
 try{sessionStorage.removeItem(AUTHOR_HUB_SESSION_KEY)}catch{}
 setWorkspaceView('library');
 render();
}

function authorOpenHubConnections(){
 if(editorCompositionBlocksNavigation())return false;
 if(location.protocol==='file:'){setWorkspaceView('settings');render();return}
 authorHubActive=true;
 authorHubReturnSettings=true;
 try{sessionStorage.removeItem(AUTHOR_HUB_SESSION_KEY)}catch{}
 setWorkspaceView('settings');
 render();
}

function authorOpenWorkspaceSettings(scrollToSelector=''){
 if(editorCompositionBlocksNavigation())return false;
 if(typeof authorCloseTopbarMenus==='function')authorCloseTopbarMenus();
 authorMarkProjectEntered(requestedProject);
 setWorkspaceView('settings');
 render({keepSettings:true});
 if(scrollToSelector){
  requestAnimationFrame(()=>document.querySelector(scrollToSelector)?.scrollIntoView({block:'start'}));
 }
}

globalThis.authorOpenWorkspaceSettings=authorOpenWorkspaceSettings;

function authorIsHubConnectionsMode(){
 return location.protocol!=='file:'&&authorHubActive&&view==='settings'&&authorHubReturnSettings;
}

function authorIsHubMode(){
 return location.protocol!=='file:'&&authorHubActive&&(view==='library'||authorIsHubConnectionsMode());
}

function authorReturnToSafeShelf(){
 authorHubActive=true;
 if(view!=='library'&&!(view==='settings'&&authorHubReturnSettings)){
 authorHubReturnSettings=false;
 setWorkspaceView('library');
 }
}

function authorSyncShelfView(){
 if(view==='library'&&location.protocol!=='file:'){
 authorHubActive=true;
 authorHubReturnSettings=false;
 try{sessionStorage.removeItem(AUTHOR_HUB_SESSION_KEY);sessionStorage.removeItem(AUTHOR_LAST_VIEW_KEY)}catch{}
 }
 if(view!=='library'&&!(view==='settings'&&authorHubReturnSettings)){
 authorHubActive=false;
 authorHubReturnSettings=false;
 try{if(location.protocol!=='file:'&&view)sessionStorage.setItem(AUTHOR_LAST_VIEW_KEY,view)}catch{}
 }
}

function authorRestoreShelfView(){
 if(location.protocol!=='file:'&&!authorReadEnteredProject()){
 authorHubActive=true;
 setWorkspaceView('library');
 }else{
 authorHubActive=false;
 try{
 const savedV=sessionStorage.getItem(AUTHOR_LAST_VIEW_KEY);
 if(savedV&&savedV!=='library'&&Object.hasOwn(views,savedV))setWorkspaceView(savedV);
 else if(location.protocol!=='file:'&&authorReadEnteredProject())setWorkspaceView('editor');
 }catch{}
 }
}

function authorCacheHubProjects(list,summary=null){
 if(Array.isArray(list)){
  authorProjects=list;
  authorHubLoadedFromServer=true;
  list.forEach(item=>{if(item?.id)authorProjectProfiles.set(item.id,{...(authorProjectProfiles.get(item.id)||{}),...item})});
 }
 if(summary&&typeof summary==='object')authorHubSummary=summary;
}

function authorClearShelfOverview(){
 authorProjects=[];
 authorHubLoadedFromServer=true;
 authorHubSummary={total_projects:0,active_projects:0,completed_projects:0,archived_projects:0,total_words:0};
}

function authorForgetShelfProject(id){
 authorProjects=authorProjects.filter(p=>p.id!==id);
}

function authorCacheProfile(id,data){authorProjectProfiles.set(id,data)}

function authorHubFallbackProjects(){
 if(authorHubLoadedFromServer)return authorProjects;
 if(authorProjects.length)return authorProjects;
 const fallbackId=requestedProject||state?.project?.id||'';
 if(!fallbackId||!state?.project)return [];
 return [{
  id:fallbackId,
  title:state.project.title||'未命名长篇',
  summary:state.project.summary||'',
  genre:state.project.genre||'',
  goal:Number(state.project.goal??50000),
  book_status:state.project.book_status||'writing',
  archived:0,
  updated_at:'',
  branch_id:state.branch_id||'main',
  chapter_count:Array.isArray(state.chapters)?state.chapters.length:0,
  characters:words(),
  completed_chapters:Array.isArray(state.chapters)?state.chapters.filter(c=>c.status==='完成').length:0,
  record_count:Array.isArray(state.records)?state.records.length:0,
  pending_memory_count:Array.isArray(state.memory)?state.memory.filter(m=>['待确认','candidate'].includes(m.status)).length:0
 }];
}

function authorRememberProject(project){
 if(!project?.id)throw new Error('作品已经保存，但服务没有返回作品身份，请从书架重新打开');
 const existing=authorProjects.findIndex(item=>item.id===project.id);
 // 保存回执换一份列表，旧书架读取据此识别并保留刚登记的作品和分支。
 authorProjects=existing<0?[...authorProjects,project]:
  authorProjects.map((item,index)=>index===existing?{...item,...project}:item);
 authorProjectProfiles.set(project.id,{...(authorProjectProfiles.get(project.id)||{}),...project});
 // 保存回执已使之前的书架请求失效，不再等它完成才显示新条目。
 if(view==='library')bookNavigation.showShelf();
 return project;
}

function authorCloseTopbarMenus(){
 [['#topModulesBtn','#topModulesMenu'],['#topExportMenuBtn','#topExportMenu']].forEach(([btnSel,menuSel])=>{
  const btn=document.querySelector(btnSel),menu=document.querySelector(menuSel);
  if(menu)menu.hidden=true;
  if(btn)btn.setAttribute('aria-expanded','false');
 });
}
