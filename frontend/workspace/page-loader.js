'use strict';

// 页面切换与数据装载。

async function authorCanLeaveCurrentView(targetView='',current=()=>true){
 if(view!=='blueprint'||!authorBlueprintDirty)return true;
 if(await authorSaveBlueprint())return true;
 if(!current())return false;
 if(targetView==='settings'){
  if(!authorCacheBlueprint())return false;
  toast('规划草稿已暂存本机，正在打开「模型与风格」');
  return true;
 }
 if(authorBlueprintConflict){
  authorMergeBlueprint();
  return false;
 }
 if(!authorBlueprint){
  return true;
 }
 if(authorBlueprintLocked()){
  toast('正在保存或采用规划，请稍候');
  return false;
 }
 return false;
}

let authorNavigationRequest=0;
// 助手在点下“查看结果”时登记跳转意图。等结果返回、准备真正切页时，重新核对规划和来源位置。
function authorBeginNavigation(valid=()=>true){
 const origin=currentNavigation(),request=++authorNavigationRequest;
 const current=()=>request===authorNavigationRequest&&origin()&&valid();
 return async target=>Object.hasOwn(views,target)&&current()&&await authorCanLeaveCurrentView(target,current)&&current();
}

async function authorNavigateTo(target,onEnter,mayEnter=authorBeginNavigation()){
 if(!await mayEnter(target)||editorCompositionBlocksNavigation())return false;
 if(target==='library'){authorExitToProjectHub();return true}
 if(target==='settings'){authorOpenWorkspaceSettings();return true}
 onEnter?.();
 authorMarkProjectEntered(requestedProject);
 setWorkspaceView(target);render();
 return true;
}

async function authorLoadPage({backupShelf=false,missingBranch=false}={}){
 const token=authorNextPageLoad();const owner=requestedProject;const which=view;
 const samePage=()=>token===authorLoadToken&&owner===requestedProject&&which===view;
 // 同一页也可能已经收到新书或恢复副本的回执，不能再采纳之前的书架。
 const shelf=authorProjects;
 let shelfCurrent=()=>shelf===authorProjects;
 let settingsSequence=null;
 if(which==='settings'&&location.protocol==='file:'){
  const host=document.querySelector('#settingsHost');
  if(host)host.innerHTML='<div class="settings-unavailable" role="status"><h3>请在墨屿软件中配置模型</h3><p>当前打开的是网页文件，无法安全保存密钥或连接模型。打开已安装的墨屿，进入“模型与风格”即可配置；使用网页版时，请从正在运行的本机创作工作台进入。</p></div>';
  return;
 }
 try{
  if(which==='library'){
   shelfCurrent=authorBeginShelfRead();
   let data;
   if(!backupShelf){
    try{data=await authorReadShelf()}
    catch{if(!samePage()||!shelfCurrent())return}
   }
   if(!data)data=await authorReadShelf('/api/projects');
   if(!samePage()||!shelfCurrent())return;
   authorCacheHubProjects(data.projects,data.summary);
   authorHealStaleRequestedProject(data.projects,{missingBranch});
   authorRenderProjects();
  }
  if(which==='blueprint'){
   if(typeof authorMountBlueprintPromptBar==='function')void authorMountBlueprintPromptBar();
   if(authorBlueprintDirty||authorBlueprintLocked()){authorRenderBlueprint();await authorLoadPlanning(owner);return}
   const data=await authorJSON('/api/blueprint');if(token!==authorLoadToken||owner!==requestedProject)return;
   const draft=authorReadBlueprintDraft();
   authorReceiveBlueprint(data,draft);
   await authorLoadPlanning(owner);
  }
  if(which==='settings'){
   settingsSequence=authorBeginSettingsOperation();
   // 首次读取也必须检查正文。残缺的设置不能套上默认值后作为旧版表单提交。
   const signal=AbortSignal.timeout(30000);
   const read=async path=>{
    try{
     const result=await authorJSON(path,{signal});
     if(!signal.aborted)return result;
    }catch(error){if(!signal.aborted)throw error}
    throw new Error('读取模型设置超时，请重试。');
   };
   const data=await read('/api/ai/settings');
   if(token!==authorLoadToken||owner!==requestedProject||settingsSequence!==authorSettingsSeq)return;
   const settings=data?.settings===undefined?data:data.settings;
   const invalid=()=>new Error('未取得完整的写作设置，请重新读取。');
   if(!authorHasWritingSettings(settings,{allowLegacy:true,allowSeparateLibrary:true}))throw invalid();
   // 旧服务的连接列表需单独读取，和首次读取共用一次时限。
   if(settings.connections===undefined){
    const library=await read('/api/ai/connections');
    if(token!==authorLoadToken||owner!==requestedProject||settingsSequence!==authorSettingsSeq)return;
    if(!authorHasWritingSettings({...settings,connections:library?.connections},{allowLegacy:true}))throw invalid();
    settings.connections=library.connections;settings.legacy=library.legacy||null;
    settings.connection_workflow=library.connection_workflow===true;
   }
   await loadAIStatus();
   if(token!==authorLoadToken||owner!==requestedProject||settingsSequence!==authorSettingsSeq||view!=='settings')return;
   authorAcceptSettings(settings);authorRenderSettings();
   if(typeof authorMountRoleRoutingCard==='function'){
    authorMountRoleRoutingCard(document.querySelector('#studioRoleRoutingHost'));
   }
  }
  if(which==='backups'){
   const data=await authorJSON('/api/backups');if(token!==authorLoadToken||owner!==requestedProject)return;
   authorReceiveBackups(data);
  }
  if(which==='references'){
   const data=await authorJSON('/api/references');if(token!==authorLoadToken||owner!==requestedProject)return;
   authorReceiveReferences(data);
  }
 }catch(error){
  if(!samePage())return;
  if(which==='library'&&!shelfCurrent())return;
  if(/project not found/i.test(String(error?.message||''))&&which!=='library'&&shelf===authorProjects){
   try{
    shelfCurrent=authorBeginShelfRead();
    const hub=await authorReadShelf();
    if(!samePage())return;
    if(shelfCurrent()){
     authorCacheHubProjects(hub.projects,hub.summary);
     if(authorHealStaleRequestedProject(hub.projects))return;
    }
   }catch{}
  }
  if(samePage()&&
   (which!=='settings'||settingsSequence===authorSettingsSeq)){
   const restorePosition=which==='settings'?authorKeepSettingsPosition():null;
   if(which==='settings')document.querySelector('#studioSettingsQuotaHost > [aria-busy="true"]')?.remove();
   const host=document.querySelector({library:'#projectList',blueprint:'#blueprintHost',settings:'#settingsHost',backups:'#backupList',references:'#referenceList'}[which]||'#taskList');if(host)host.innerHTML=`<div class="empty">${esc(error.message)}<button class="ghost-btn" data-author-reload>重新连接</button></div>`;
   // 自动恢复与手动点击共用一次重读，避免同时发起两次请求。
   const retry=host?.querySelector('[data-author-reload]');
   retry?.addEventListener('click',async()=>{
    if(retry.disabled)return;
    retry.disabled=true;
    try{await authorLoadPage()}finally{if(retry.isConnected)retry.disabled=false}
   });
   restorePosition?.();
  }
 }
}
