'use strict';

let authorProjects=[];
const AUTHOR_HUB_SESSION_KEY='moyu.studio.enteredProject';
const AUTHOR_HUB_RECENT_KEY='moyu.studio.lastOpenedMap';
const AUTHOR_GENRE_PRESETS=['诸天无限','影视同人','历史权谋','年代重生','玄幻修仙','仙侠洪荒','奇幻领主','都市异能','都市神豪','都市日常','系统脑洞','诡道克系','规则怪谈','科幻末世','游戏轻小说','军事谍战','古言宅斗','古言种田','现言豪门','青春职场','穿书自救','年代致富','读心团宠','快穿攻略','女强修仙','无限规则','悬疑救赎','星际幻想'];
const AUTHOR_CHANNEL_OPTIONS=['','男频连载','女频言情','悬疑脑洞','轻小说二次元','严肃/出版长篇'];
const AUTHOR_POV_OPTIONS=['','第三人称限知','第一人称主视角','第三人称多视角群像','第三人称全知视角','第二人称实验视角'];
const AUTHOR_COVER_THEMES=[['ink','青墨（默认）'],['amber','琥珀暖金'],['jade','青瓷松翠'],['crimson','朱砂暗红'],['violet','星夜玄紫'],['slate','冷灰纪实']];
let authorHubActive=false;
let authorHubReturnSettings=false;
let authorHubSummary=null;
let authorLibrarySearch='';
let authorHubProfileFetchSeq=0;
const authorProjectProfiles=new Map();

function authorReadEnteredProject(){
 if(location.protocol==='file:')return 'offline-file';
 try{return sessionStorage.getItem(AUTHOR_HUB_SESSION_KEY)||''}catch{return ''}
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
 if(location.protocol==='file:'){view='library';render();return}
 authorHubActive=true;
 authorHubReturnSettings=false;
 try{sessionStorage.removeItem(AUTHOR_HUB_SESSION_KEY)}catch{}
 view='library';
 render();
}
function authorOpenHubConnections(){
 if(location.protocol==='file:'){view='settings';render();return}
 authorHubActive=true;
 authorHubReturnSettings=true;
 try{sessionStorage.removeItem(AUTHOR_HUB_SESSION_KEY)}catch{}
 view='settings';
 render();
}
function authorOpenWorkspaceSettings(scrollToSelector=''){
 if(typeof authorCloseTopbarMenus==='function')authorCloseTopbarMenus();
 authorMarkProjectEntered(requestedProject);
 view='settings';
 render();
 if(scrollToSelector){
  requestAnimationFrame(()=>document.querySelector(scrollToSelector)?.scrollIntoView({block:'start'}));
 }
}
globalThis.authorOpenWorkspaceSettings=authorOpenWorkspaceSettings;
async function authorCanLeaveCurrentView(targetView=''){
 if(view!=='blueprint'||!authorBlueprintDirty)return true;
 if(await authorSaveBlueprint())return true;
 if(targetView==='settings'){
  authorCacheBlueprint();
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
function authorIsHubConnectionsMode(){
 return location.protocol!=='file:'&&authorHubActive&&view==='settings'&&authorHubReturnSettings;
}
function authorIsHubMode(){
 return location.protocol!=='file:'&&authorHubActive&&(view==='library'||authorIsHubConnectionsMode());
}
function authorProjectProfile(pid=requestedProject){
 const key=String(pid||requestedProject||state?.project?.id||'default-project');
 const cached=authorProjectProfiles.get(key)||authorProjects.find(p=>p.id===key)||{};
 let spec=null;
 try{if(typeof MoyuStudioBookWizard!=='undefined')spec=MoyuStudioBookWizard.loadBookSpec(key)}catch{}
 return {
  platform:String(cached.platform||spec?.platform||'').trim(),
  preset_id:String(cached.preset_id||spec?.presetId||'').trim(),
  channel:String(cached.channel||spec?.channelLabel||'').trim(),
  pov:String(cached.pov||spec?.povLabel||'').trim(),
  target_chapters:Number(cached.target_chapters||spec?.totalChapters||0)||0,
  protagonist:String(cached.protagonist||spec?.protagonistName||'').trim(),
  tags:Array.isArray(cached.tags)&&cached.tags.length?cached.tags:(Array.isArray(spec?.tropes)?spec.tropes:[]),
  cover_theme:String(cached.cover_theme||'ink').trim()||'ink',
  completed_chapters:Number(cached.completed_chapters??(key===requestedProject?state.chapters.filter(c=>c.status==='完成').length:0))||0,
  record_count:Number(cached.record_count??(key===requestedProject?state.records.length:0))||0,
  pending_memory_count:Number(cached.pending_memory_count??(key===requestedProject?state.memory.filter(m=>['待确认','candidate'].includes(m.status)).length:0))||0
 };
}
function authorCacheHubProjects(list,summary=null){
 if(Array.isArray(list)){
  authorProjects=list;
  list.forEach(item=>{if(item?.id)authorProjectProfiles.set(item.id,{...(authorProjectProfiles.get(item.id)||{}),...item})});
 }
 if(summary&&typeof summary==='object')authorHubSummary=summary;
}
async function authorSaveProjectProfile(pid,patch){
 const id=String(pid||requestedProject||state?.project?.id||'');
 if(!id||!backendOnline)return null;
 const res=await authorJSON(`/api/studio/projects/${encodeURIComponent(id)}/profile`,{method:'POST',body:JSON.stringify(patch||{})});
 if(res?.project?.id){
  authorProjectProfiles.set(res.project.id,res.project);
  authorRememberProject(res.project);
 }
 return res?.project||null;
}
async function authorRefreshHubProfile(pid=requestedProject){
 if(!backendOnline||location.protocol==='file:')return;
 const seq=++authorHubProfileFetchSeq;
 try{
  const data=await authorJSON('/api/studio/projects/hub');
  if(seq!==authorHubProfileFetchSeq)return;
  authorCacheHubProjects(data.projects||[],data.summary||null);
  if(view==='library')authorRenderProjects();
  else if(view==='dashboard'&&(!pid||pid===requestedProject))render();
 }catch{}
}
const MoyuStudioProjectHub={
 isHubMode:authorIsHubMode,
 isHubConnectionsMode:authorIsHubConnectionsMode,
 enterProject:id=>authorSwitchProject(id),
 exitToHub:authorExitToProjectHub,
 openConnections:authorOpenHubConnections,
 profileOf:authorProjectProfile,
 saveProfile:authorSaveProjectProfile,
 refreshHub:authorRefreshHubProfile
};
globalThis.MoyuStudioProjectHub=MoyuStudioProjectHub;
let authorBlueprint=null;
let authorBlueprintVersion=null;
let authorBlueprintDirty=false;
let authorBlueprintBase=null;
let authorBlueprintConflict=null;
let authorBlueprintApply=null;
const authorBlueprintFrozen=new WeakMap();
let authorBlueprintTimer=null;
let authorBlueprintPromise=null;
let authorPlanning=null;
let authorPlanningRows=[];
let authorPlanningSelected=null;
let authorPlanningMissing=false;
let authorPlanningTimer=null;
let authorPlanningBusy=false;
const authorPlanningStages=[['overview','总纲'],['volumes','卷'],['chapters','章'],['scenes','场景']];
let authorSettings=null;
let authorSettingsSeq=0;
let authorSettingsDispose=null;
let authorBackups=[];
let authorReferences=[];
let authorLoadToken=0;
let authorReferenceDialogSeq=0;
let authorPortableSeq=0;
let authorPortableDialog=null;
let authorPortableObservedScope=null;
const authorPortablePendingKey=KEY+':portable-restore-pending';
const authorPortableUnconfirmedKey=KEY+':portable-restore-unconfirmed';
const authorPortableUnconfirmedMemory=new Map();
const authorPortableCanceling=new Map();
let authorPortableReleasePromise=null;
let authorEditorBlueprintRequest=null;
let authorSwitchChain=Promise.resolve();
const editorUndo=new Map();
const editorRedo=new Map();
const authorChapterFinishes=new Map();
let authorFinishing=null;
let authorAgentRows=[];
let authorAgentTimer=null;
let authorAgentBusy=false;
let authorAgentSequence=0;
let authorAgentFocus=null;
let authorAgentExpandedScope=null;
let authorWorkbenchContextSequence=0;
let authorWorkbenchLibraryTab='chapters';
let authorWorkbenchResultsOpen=false;
let authorWorkbenchResultsSection='workbenchAgentSection';
const authorEditorPreferenceKey=KEY+':editor-preferences:v1';
const authorEditorPositionKey=KEY+':editor-positions:v1';
const authorEditorPreferenceDefaults={font_size:16,line_height:2.05,content_width:1160};
const authorEditorPreferenceLimits={font_size:[14,24,1],line_height:[1.5,2.6,.05],content_width:[480,1800,20]};
let authorEditorPreferences=authorReadEditorPreferences();
const authorEditorPositions=authorReadEditorPositions();
let authorEditorPositionTimer=null;
let authorEditorPositionPending=null;
let authorEditorStorageMessage='';

function authorNormalizeEditorPreferences(raw){
 const next={...authorEditorPreferenceDefaults};
 for(const [key,[min,max,step]] of Object.entries(authorEditorPreferenceLimits)){
  const value=Number(raw?.[key]);
  if(Number.isFinite(value))next[key]=Number(Math.max(min,Math.min(max,min+Math.round((value-min)/step)*step)).toFixed(2));
 }
 return next;
}
function authorReadEditorPreferences(){
 try{return authorNormalizeEditorPreferences(JSON.parse(storage.get(authorEditorPreferenceKey)||'null'))}
 catch{return {...authorEditorPreferenceDefaults}}
}
function authorEditorPositionIdentity(binding){
 return binding?.project_id&&binding?.branch_id&&binding?.chapter_id?
  JSON.stringify([binding.project_id,binding.branch_id,binding.chapter_id]):null;
}
function authorReadEditorPositions(){
 const positions=new Map();
 try{
  const rows=JSON.parse(storage.get(authorEditorPositionKey)||'[]');
  if(!Array.isArray(rows))return positions;
  for(const row of rows.slice(-1000)){
   if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!row[1]||typeof row[1]!=='object')continue;
   const identity=JSON.parse(row[0]),position=row[1];
   if(!Array.isArray(identity)||identity.length!==3||!identity.every(part=>typeof part==='string'&&part.length>0&&part.length<=200))continue;
   if(typeof position.text!=='string'||!/^\d+:[a-f0-9]+$/.test(position.text)||
    !['start','end','scroll_top','scroll_left','panel_top'].every(key=>Number.isFinite(position[key])&&position[key]>=0)||
    !['forward','backward','none'].includes(position.direction))continue;
   positions.set(row[0],position);
  }
 }catch{}
 return positions;
}
function authorEditorTextIdentity(text){
 // This local view signature only prevents restoring a caret into changed text.
 let hash=2166136261;
 for(let index=0;index<text.length;index++)hash=Math.imul(hash^text.charCodeAt(index),16777619);
 return text.length+':'+(hash>>>0).toString(16);
}
function authorEditorStorageStatus(message=''){
 authorEditorStorageMessage=message;
 const status=document.querySelector('[data-editor-preferences-status]');
 if(status){status.textContent=message;status.hidden=!message}
}
function authorRememberEditorPosition(input=document.querySelector('#chapterBody')){
 clearTimeout(authorEditorPositionTimer);authorEditorPositionPending=null;
 const binding=input&&editorInputBindings.get(input),identity=authorEditorPositionIdentity(binding);
 if(!identity||input.id!=='chapterBody'||!input.isConnected||document.querySelector('#chapterBody')!==input)return;
 const panel=input.closest('.workbench-manuscript');
 authorEditorPositions.delete(identity);
 authorEditorPositions.set(identity,{text:authorEditorTextIdentity(input.value),start:input.selectionStart,
  end:input.selectionEnd,direction:input.selectionDirection||'none',scroll_top:input.scrollTop,
  scroll_left:input.scrollLeft,panel_top:panel?.scrollTop||0,focused:document.activeElement===input});
 while(authorEditorPositions.size>1000)authorEditorPositions.delete(authorEditorPositions.keys().next().value);
 if(!storage.set(authorEditorPositionKey,JSON.stringify([...authorEditorPositions])))
  authorEditorStorageStatus('浏览器未能记住阅读位置，当前窗口仍会保留位置');
}
function authorScheduleEditorPosition(input){
 authorEditorPositionPending=input;clearTimeout(authorEditorPositionTimer);
 authorEditorPositionTimer=setTimeout(()=>{
  const pending=authorEditorPositionPending;
  if(pending?.isConnected)authorRememberEditorPosition(pending);
 },120);
}
function authorRestoreEditorPosition(){
 const input=document.querySelector('#chapterBody'),binding=input&&editorInputBindings.get(input);
 const position=authorEditorPositions.get(authorEditorPositionIdentity(binding));
 if(!input||!position||position.text!==authorEditorTextIdentity(input.value))return;
 if(position.focused)input.focus({preventScroll:true});
 input.setSelectionRange(Math.min(input.value.length,position.start),Math.min(input.value.length,position.end),position.direction);
 input.scrollTop=position.scroll_top;input.scrollLeft=position.scroll_left;
 const panel=input.closest('.workbench-manuscript');if(panel)panel.scrollTop=position.panel_top;
 captureSelection();
}
function authorEditorPreferenceControls(){
 return `<details class="editor-reading-settings"><summary title="阅读设置" aria-label="阅读设置"><span aria-hidden="true">Aa</span></summary>
 <div class="editor-reading-panel" aria-label="阅读设置">
 <div class="editor-reading-heading"><strong>阅读设置</strong><button type="button" data-editor-preferences-reset title="恢复默认阅读设置" aria-label="恢复默认阅读设置">↺</button></div>
 <label for="editorFontSize">字号<output data-editor-preference-value="font_size"></output></label><input id="editorFontSize" data-editor-preference="font_size" type="range" min="14" max="24" step="1" aria-label="正文字号">
 <label for="editorLineHeight">行距<output data-editor-preference-value="line_height"></output></label><input id="editorLineHeight" data-editor-preference="line_height" type="range" min="1.5" max="2.6" step=".05" aria-label="正文行距">
 <label for="editorContentWidth">正文宽度<output data-editor-preference-value="content_width"></output></label><input id="editorContentWidth" data-editor-preference="content_width" type="range" min="480" max="1800" step="20" aria-label="正文宽度">
 <div class="editor-width-presets" role="group" aria-label="快捷写作区宽度">
  <button type="button" data-editor-width-preset="680">紧凑</button>
  <button type="button" data-editor-width-preset="920">适中</button>
  <button type="button" data-editor-width-preset="1200">宽屏</button>
  <button type="button" data-editor-width-preset="1600">铺满</button>
 </div>
 <p data-editor-preferences-status role="status" ${authorEditorStorageMessage?'':'hidden'}>${esc(authorEditorStorageMessage)}</p></div></details>`;
}
function authorApplyEditorPreferences(){
 const panel=document.querySelector('.workbench-manuscript');if(!panel)return;
 const input=panel.querySelector('#chapterBody'),scroll=input?{top:input.scrollTop,left:input.scrollLeft,panel:panel.scrollTop}:null;
 panel.style.setProperty('--editor-font-size',authorEditorPreferences.font_size+'px');
 panel.style.setProperty('--editor-line-height',String(authorEditorPreferences.line_height));
 panel.style.setProperty('--editor-content-width',authorEditorPreferences.content_width+'px');
 for(const control of panel.querySelectorAll('[data-editor-preference]'))control.value=authorEditorPreferences[control.dataset.editorPreference];
 for(const output of panel.querySelectorAll('[data-editor-preference-value]')){
  const key=output.dataset.editorPreferenceValue;
  output.value=authorEditorPreferences[key]+(key==='line_height'?' 倍':' px');
 }
 for(const presetBtn of panel.querySelectorAll('[data-editor-width-preset]')){
  presetBtn.classList.toggle('is-active',Math.abs(Number(presetBtn.dataset.editorWidthPreset)-authorEditorPreferences.content_width)<=20);
 }
 if(scroll){input.scrollTop=scroll.top;input.scrollLeft=scroll.left;panel.scrollTop=scroll.panel}
}
function authorAutoMakeRoomForSheet(targetWidth,{persist=false}={}){
 if(view!=='editor'||authorFocusModeActive||authorZenModeActive)return;
 const manuscript=document.querySelector('.workbench-manuscript');
 if(!manuscript)return;
 const cs=getComputedStyle(manuscript);
 const padX=(parseFloat(cs.paddingLeft)||0)+(parseFloat(cs.paddingRight)||0);
 const avail=manuscript.clientWidth-padX;
 if(avail<=0||targetWidth<=avail+6)return;
 const needed=Math.ceil(targetWidth-avail);
 const cur=authorMeasureLivePaneWidths();
 const vw=Math.max(360,window.innerWidth||document.documentElement.clientWidth||1280);
 const minLeft=vw<960?136:150;
 const minRight=vw<960?220:250;
 let left=cur.left,right=cur.right,rem=needed;
 const rightOpen=!authorReadRightCollapsed();
 const leftOpen=!authorReadLibraryCollapsed();
 if(rightOpen&&right>minRight){
  const cut=Math.min(rem,right-minRight);
  right-=cut;rem-=cut;
 }
 if(rem>0&&leftOpen&&left>minLeft){
  const cut=Math.min(rem,left-minLeft);
  left-=cut;rem-=cut;
 }
 if(left!==cur.left||right!==cur.right){
  authorApplyPaneWidths({left,right,nav:cur.nav},persist);
 }
}
function authorSaveEditorPreferences(){
 authorApplyEditorPreferences();
 authorEditorStorageStatus(storage.set(authorEditorPreferenceKey,JSON.stringify(authorEditorPreferences))?'':'浏览器未能记住阅读设置，当前窗口已应用');
 authorRememberEditorPosition();
}
function authorBindEditorPreferences(input){
 authorApplyEditorPreferences();
 document.querySelectorAll('[data-editor-preference]').forEach(control=>control.addEventListener('input',()=>{
  authorEditorPreferences=authorNormalizeEditorPreferences({...authorEditorPreferences,[control.dataset.editorPreference]:control.value});
  if(control.dataset.editorPreference==='content_width')authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
  authorSaveEditorPreferences();
 }));
 document.querySelectorAll('[data-editor-width-preset]').forEach(btn=>btn.addEventListener('click',()=>{
  const nextW=Number(btn.dataset.editorWidthPreset)||1160;
  authorEditorPreferences=authorNormalizeEditorPreferences({...authorEditorPreferences,content_width:nextW});
  authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
  authorSaveEditorPreferences();
 }));
 document.querySelector('[data-editor-preferences-reset]')?.addEventListener('click',()=>{
  authorEditorPreferences={...authorEditorPreferenceDefaults};authorSaveEditorPreferences();
 });
 if(!input)return;
 for(const name of ['select','keyup','mouseup','input','scroll'])input.addEventListener(name,()=>authorScheduleEditorPosition(input));
 input.addEventListener('blur',()=>authorScheduleEditorPosition(input));
 input.closest('.workbench-manuscript')?.addEventListener('scroll',()=>authorScheduleEditorPosition(input));
}

function authorBlueprintLocked(){
 return authorBlueprintApply?.owner===requestedProject&&authorBlueprintApply.branch===(state.branch_id||'main');
}
function authorBlueprintDraftKey(){
 return cacheKey(`:blueprint:${state.branch_id||'main'}`);
}
function authorCacheBlueprint(){
 if(!authorBlueprint)return;
 if(!authorBlueprintDirty&&!authorBlueprintConflict){storage.remove(authorBlueprintDraftKey());return}
 if(!storage.set(authorBlueprintDraftKey(),JSON.stringify({blueprint:authorBlueprint,base:authorBlueprintConflict?.base||authorBlueprintBase,
  version:authorBlueprintVersion})))toast('浏览器无法保留规划草稿，请保持页面打开并重试保存');
}
function authorBlueprintChanged(){
 authorBlueprintDirty=true;authorCacheBlueprint();clearTimeout(authorBlueprintTimer);
 authorBlueprintTimer=setTimeout(authorSaveBlueprint,700);
}
function authorReceiveBlueprint(data,draft){
 const remote=data.blueprint||{premise:state.project.summary,volumes:[]};
 const local=draft?.blueprint;
 const merged=local?MoyuSync.merge(draft.base||remote,local,remote):{value:remote,conflicts:[]};
 authorBlueprint=merged.value;authorBlueprintVersion=data.version;authorBlueprintBase=MoyuSync.copy(remote);
 authorBlueprintDirty=!MoyuSync.equal(authorBlueprint,remote);
 authorBlueprintConflict=merged.conflicts.length?{base:draft.base||remote,remote,conflicts:merged.conflicts}:null;
 authorCacheBlueprint();authorRenderBlueprint();
 if(view==='editor'&&document.querySelector('.workbench-library')&&typeof authorRefreshWorkbenchLibrary==='function'){
  authorRefreshWorkbenchLibrary({keepScroll:true,restoreActive:true});
 }
}

async function authorJSON(path,options={}){
 const response=await fetch(path,{...options,headers:{'Content-Type':'application/json',...(options.headers||{})}});
 const value=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(value.error||`请求未完成（${response.status}）`);
 return value;
}

const AUTHOR_SUBNAV_GROUPS=[
 [
  ['world','📚 设定库'],['memory','🧠 记忆中枢'],['blueprint','🧭 故事规划'],
  ['plot','🚩 情节与伏笔'],['story','🕸 故事结构'],['search','🔎 全文搜索']
 ],
 [
  ['assistant','✨ 编辑部'],['consistency','🛡 一致性'],['prompts','⚡ 提示词工坊'],
  ['inbox','📥 全书待办'],['tasks','⏳ 生成任务'],['backups','💾 备份中心'],
  ['references','📖 旧书参考'],['dashboard','📊 项目概览'],['settings','⚙️ 模型与风格']
 ]
];
function authorBuildSubpageNavHtml(){
 if(view==='library'||view==='editor'||authorIsHubConnectionsMode())return '';
 const group=AUTHOR_SUBNAV_GROUPS.find(g=>g.some(([k])=>k===view))||AUTHOR_SUBNAV_GROUPS[1];
 return `<nav class="studio-subpage-nav" aria-label="模块快捷切换">
  <button type="button" class="studio-subnav-back" data-subpage-back-editor>← 返回创作台</button>
  <div class="studio-subnav-pills">${group.map(([k,label])=>`<button type="button" class="studio-subnav-pill${k===view?' is-active':''}" data-subpage-view="${k}" aria-current="${k===view?'page':'false'}">${label}</button>`).join('')}</div>
 </nav>`;
}
function authorEnsureSubpageNav(){
 if(view==='library'||view==='editor'||authorIsHubConnectionsMode())return;
 const mainEl=document.querySelector('#main');
 if(!mainEl||mainEl.querySelector('.studio-subpage-nav'))return;
 const html=authorBuildSubpageNavHtml();
 if(html)mainEl.insertAdjacentHTML('afterbegin',html);
}
function authorPageHead(title,actions=''){
 return `${authorBuildSubpageNavHtml()}<div class="view-head"><div><h2>${title}</h2></div><div class="view-head-actions">${actions}</div></div>`;
}

function authorTreeCollapseKey(){
 const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default';
 return `moyu.studio.treeCollapsed.${pid}`;
}
function authorReadTreeCollapsedSet(){
 try{
  const parsed=JSON.parse(localStorage.getItem(authorTreeCollapseKey())||'[]');
  return new Set(Array.isArray(parsed)?parsed.map(String):[]);
 }catch{return new Set()}
}
function authorWriteTreeCollapsedSet(set){
 try{localStorage.setItem(authorTreeCollapseKey(),JSON.stringify([...set]))}catch{}
}
function authorIsTreeCollapsed(key){
 return authorReadTreeCollapsedSet().has(String(key));
}
function authorToggleTreeCollapsed(key,forceCollapsed){
 const set=authorReadTreeCollapsedSet();
 const k=String(key);
 const next=typeof forceCollapsed==='boolean'?forceCollapsed:!set.has(k);
 if(next)set.add(k);else set.delete(k);
 authorWriteTreeCollapsedSet(set);
 return next;
}
function authorParseChineseNumber(raw){
 const s=String(raw||'').trim();
 if(!s)return null;
 if(/^\d+$/.test(s))return Number.parseInt(s,10);
 const digits={'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
 const units={'十':10,'百':100,'千':1000,'万':10000};
 let total=0,section=0,num=0,seen=false;
 for(const ch of s){
  if(ch in digits){num=digits[ch];seen=true}
  else if(ch in units){
   const u=units[ch];seen=true;
   if(u===10000){section=(section+num)||1;total+=section*10000;section=0;num=0}
   else{section+=(num||(u===10?1:0))*u;num=0}
  }else return null;
 }
 return seen?total+section+num:null;
}
function authorExtractChapterOrderNum(title){
 const m=String(title||'').match(/第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回节话卷]/);
 return m?authorParseChineseNumber(m[1]):null;
}
function authorOrderedChapterGroups(){
 const bpVolumes=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const byTitle=new Map();
 const bpOrder=new Map();
 bpVolumes.forEach((v,idx)=>{if(v?.title)bpOrder.set(v.title,idx)});
 for(const c of state.chapters){
  const matchedVol=c.volume_id?bpVolumes.find(v=>v.id===c.volume_id):null;
  const volume=c.volume_title||matchedVol?.title||'章节';
  if(!byTitle.has(volume)){
   byTitle.set(volume,{title:volume,volumeId:c.volume_id||matchedVol?.id||'',chapters:[],words:0,doneCount:0});
  }
  const g=byTitle.get(volume);
  g.chapters.push(c);
  g.words+=Array.from(String(c.body||'').replace(/\s/g,'')).length;
  if(c.status==='完成')g.doneCount+=1;
 }
 const list=[...byTitle.values()];
 list.sort((a,b)=>{
  const aIsDefault=a.title==='章节'&&list.length>1;
  const bIsDefault=b.title==='章节'&&list.length>1;
  if(aIsDefault!==bIsDefault)return aIsDefault?1:-1;
  const ai=bpOrder.has(a.title)?bpOrder.get(a.title):9999;
  const bi=bpOrder.has(b.title)?bpOrder.get(b.title):9999;
  return ai-bi;
 });
 return list;
}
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
   if(!await syncBackend())throw new Error('请先保存当前草稿');
   const res=await authorJSON('/api/studio/chapters/reorder',{method:'POST',body:JSON.stringify({chapter_ids:reordered})});
   if(Array.isArray(res.chapters)){
    state.chapters=res.chapters;
    if(typeof res.version==='number'&&res.version>0)state.version=res.version;
    save();render();toast('已按分卷与章号理顺章节顺序');return;
   }
  }
  const map=new Map(state.chapters.map(c=>[c.id,c]));
  state.chapters=reordered.map(id=>map.get(id)).filter(Boolean);
  save();render();toast('已按分卷与章号理顺章节顺序');
 }catch(error){toast(`理顺章序失败：${error.message}`)}
}
function authorChapterMasterCardHtml(groups=authorOrderedChapterGroups()){
 const totalWords=words();
 const goal=Math.max(1,Number(state.project?.goal||50000));
 const pct=Math.min(100,Math.round(totalWords/goal*100));
 const totalCh=state.chapters.length;
 const doneCh=state.chapters.filter(c=>c.status==='完成').length;
 const namedVols=groups.filter(g=>g.title!=='章节').length;
 const hasOrderIssue=authorDetectChapterOrderIssue(groups)&&state.project.book_status!=='complete';
 const collapsed=authorIsTreeCollapsed('ch:master');
 return `<div class="studio-tree-master ${collapsed?'is-collapsed':''}" data-tree-branch="ch:master">
  <div class="studio-tree-master-head">
   <button type="button" class="studio-tree-caret" data-tree-toggle="ch:master" aria-expanded="${!collapsed}" title="${collapsed?'展开正文总览':'折叠正文总览'}">${collapsed?'▸':'▾'}</button>
   <span class="studio-tree-master-tag">总</span>
   <strong class="studio-tree-master-title">全书正文总览</strong>
   <span class="studio-tree-count">${totalCh} 章</span>
  </div>
  <div class="studio-tree-master-body" ${collapsed?'hidden':''}>
   <div class="studio-tree-progress-row"><span>${totalWords.toLocaleString()} / ${goal.toLocaleString()} 字</span><strong>${pct}%</strong></div>
   <div class="studio-tree-progress-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
   <div class="studio-tree-master-meta"><span>${namedVols?`${namedVols} 卷 · `:''}${doneCh}/${totalCh} 已完稿</span>${hasOrderIssue?'<button type="button" class="studio-tree-pill-btn is-warn" data-studio-sort-chapters title="检测到章号顺序倒挂，点击按章号自动理顺">⇅ 理顺章序</button>':''}</div>
  </div>
 </div>`;
}
function authorChapterList(){
 const groups=authorOrderedChapterGroups();
 const total=state.chapters.length;
 const locked=state.project.book_status==='complete';
 return groups.map(g=>{
  const collapseKey='vol:'+g.title;
  const collapsed=authorIsTreeCollapsed(collapseKey);
  const icon=g.title==='章节'?'📂':'📦';
  return `<div class="chapter-group studio-tree-branch ${collapsed?'is-collapsed':''}" data-tree-branch="${esc(collapseKey)}"><div class="studio-tree-branch-head"><button type="button" class="studio-tree-caret" data-tree-toggle="${esc(collapseKey)}" aria-expanded="${!collapsed}" title="${collapsed?'展开此卷':'折叠此卷'}">${collapsed?'▸':'▾'}</button><span class="studio-tree-icon" aria-hidden="true">${icon}</span><h3>${esc(g.title)}</h3><span class="studio-tree-count" title="共 ${g.chapters.length} 章 · ${g.words.toLocaleString()} 字">${g.chapters.length}</span></div><div class="studio-tree-children" ${collapsed?'hidden':''}>${g.chapters.map(c=>{
   const idx=state.chapters.findIndex(item=>item.id===c.id);
   const chWords=Array.from(String(c.body||'').replace(/\s/g,'')).length;
   const dotCls=c.status==='完成'?'is-done':c.status==='进行中'?'is-doing':'is-draft';
   const goalSnip=String(c.chapter_goal||'').replace(/\s+/g,' ').trim().slice(0,28);
   const tools=locked?'':`<span class="chapter-row-tools"><button type="button" class="icon-btn chapter-mini-btn" data-chapter-move="${safeId(c.id)}" data-dir="-1" title="上移章节" aria-label="上移章节" ${idx<=0?'disabled':''}>↑</button><button type="button" class="icon-btn chapter-mini-btn" data-chapter-move="${safeId(c.id)}" data-dir="1" title="下移章节" aria-label="下移章节" ${idx>=total-1?'disabled':''}>↓</button><button type="button" class="icon-btn chapter-mini-btn danger-btn" data-chapter-delete="${safeId(c.id)}" title="${total<=1?'至少保留一章':'移入回收站'}" aria-label="删除章节" ${total<=1?'disabled':''}>🗑</button></span>`;
   return `<div class="chapter-item-row"><button class="chapter-select ${c.id===activeChapter?'active':''}" data-chapter="${safeId(c.id)}"><span class="studio-ch-title-line"><span class="studio-ch-dot ${dotCls}" aria-hidden="true"></span><span class="studio-ch-title">${esc(c.title)}</span></span><small>${chWords} 字 · ${esc(c.status)}${goalSnip?` · ${esc(goalSnip)}`:''}</small></button>${tools}</div>`;
  }).join('')}</div></div>`;
 }).join('');
}
function authorFindLinkedChapterForPlan(pc){
 if(!pc)return null;
 if(pc.chapter_id){
  const byId=state.chapters.find(c=>c.id===pc.chapter_id);
  if(byId)return byId;
 }
 const byPlan=pc.id?state.chapters.find(c=>c.plan_id===pc.id):null;
 if(byPlan)return byPlan;
 const t=String(pc.title||'').trim();
 return t?state.chapters.find(c=>String(c.title||'').trim()===t)||null:null;
}
function authorOutlineTreeHtml(prefix='ol'){
 const bp=authorBlueprint||{premise:state.project?.summary||'',genre:state.project?.genre||'',audience:'',tone:'',contract:'',outline:'',volumes:[]};
 const prof=authorProjectProfile(requestedProject);
 const volumes=Array.isArray(bp.volumes)?bp.volumes:[];
 const masterKey=`${prefix}:master`;
 const masterCollapsed=authorIsTreeCollapsed(masterKey);
 const premiseText=String(bp.premise||state.project?.summary||'').trim();
 const outlineText=String(bp.outline||bp.contract||'').trim();
 const pills=[bp.genre||state.project?.genre,prof.channel,prof.pov].filter(Boolean).slice(0,3);
 const locked=state.project.book_status==='complete';
 const masterHtml=`<div class="studio-tree-master ${masterCollapsed?'is-collapsed':''}" data-tree-branch="${esc(masterKey)}">
  <div class="studio-tree-master-head">
   <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(masterKey)}" aria-expanded="${!masterCollapsed}">${masterCollapsed?'▸':'▾'}</button>
   <span class="studio-tree-master-tag">总</span>
   <strong class="studio-tree-master-title">全书核心总纲</strong>
   <span class="studio-tree-master-actions">
    <button type="button" class="studio-tree-mini-btn" data-outline-edit-master title="编辑全书总纲、梗概与创作约定">✎</button>
    <button type="button" class="studio-tree-mini-btn" data-outline-open-wizard title="打开 AI 故事立项与商业开书工坊">🎯</button>
   </span>
  </div>
  <div class="studio-tree-master-body" ${masterCollapsed?'hidden':''}>
   ${pills.length?`<div class="studio-tree-pills">${pills.map(p=>`<span>${esc(p)}</span>`).join('')}</div>`:''}
   <button type="button" class="outline-select studio-outline-master-preview" data-outline-edit-master>
    <strong>${esc(state.project?.title||'未命名长篇')} · 核心卖点</strong>
    <small>${esc(premiseText||'尚未填写全书一句话核心梗概，点击即可补充或点 🎯 由 AI 商业立项生成。')}</small>
    ${outlineText?`<span class="studio-outline-subnote">${esc(outlineText.slice(0,96))}${outlineText.length>96?'…':''}</span>`:''}
   </button>
  </div>
 </div>`;
 const volumesHtml=volumes.length?volumes.map((v,vi)=>{
  const vKey=`${prefix}:vol:${v.id||vi}`;
  const vCollapsed=authorIsTreeCollapsed(vKey);
  const vChapters=Array.isArray(v.chapters)?v.chapters:[];
  return `<div class="studio-tree-branch studio-outline-vol-branch ${vCollapsed?'is-collapsed':''}" data-tree-branch="${esc(vKey)}">
   <div class="studio-tree-branch-head">
    <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(vKey)}" aria-expanded="${!vCollapsed}">${vCollapsed?'▸':'▾'}</button>
    <span class="studio-tree-icon" aria-hidden="true">📑</span>
    <span class="studio-tree-branch-title" title="${esc(v.title||`第 ${vi+1} 卷`)}">${esc(v.title||`第 ${vi+1} 卷`)}</span>
    <span class="studio-tree-count">${vChapters.length}</span>
    ${locked?'':`<span class="studio-tree-hover-tools"><button type="button" class="studio-tree-mini-btn" data-outline-edit-vol="${safeId(v.id)}" title="编辑分卷大纲">✎</button><button type="button" class="studio-tree-mini-btn" data-outline-add-ch="${safeId(v.id)}" title="在本卷下新增章节细纲">＋</button></span>`}
   </div>
   <div class="studio-tree-children" ${vCollapsed?'hidden':''}>
    ${v.summary?`<p class="studio-outline-vol-summary" data-outline-edit-vol="${safeId(v.id)}" title="点击编辑本卷主线摘要">${esc(v.summary)}</p>`:''}
    ${vChapters.length?vChapters.map((pc,ci)=>{
     const linked=authorFindLinkedChapterForPlan(pc);
     const scenes=Array.isArray(pc.scenes)?pc.scenes:[];
     const cKey=`${prefix}:ch:${pc.id||`${vi}-${ci}`}`;
     const cCollapsed=authorIsTreeCollapsed(cKey);
     const linkedWords=linked?Array.from(String(linked.body||'').replace(/\s/g,'')).length:0;
     return `<div class="studio-tree-subbranch ${cCollapsed?'is-collapsed':''}" data-tree-branch="${esc(cKey)}">
      <div class="studio-outline-ch-row">
       ${scenes.length?`<button type="button" class="studio-tree-caret is-sub" data-tree-toggle="${esc(cKey)}" aria-expanded="${!cCollapsed}">${cCollapsed?'▸':'▾'}</button>`:'<span class="studio-tree-leaf-dot" aria-hidden="true">•</span>'}
       <button type="button" class="outline-select studio-outline-ch-btn ${linked&&linked.id===activeChapter?'active':''}" data-outline-chapter-target="${linked?safeId(linked.id):''}" data-outline-vol="${safeId(v.id)}" data-outline-ch="${safeId(pc.id)}" title="${linked?'点击跳转到对应正文章节':'点击编辑此章细纲'}">
        <span class="studio-outline-ch-head"><strong>${esc(pc.title||`第 ${ci+1} 章`)}</strong><em class="studio-outline-link-pill ${linked?'is-linked':''}">${linked?`${linkedWords}字`:'待建章'}</em></span>
        <small>${esc((pc.goal||pc.hook||'暂未填写本章目标，点击补充').slice(0,60))}</small>
       </button>
       ${locked?'':`<span class="studio-tree-hover-tools"><button type="button" class="studio-tree-mini-btn" data-outline-edit-ch="${safeId(pc.id)}" data-outline-vol="${safeId(v.id)}" title="编辑本章细纲">✎</button><button type="button" class="studio-tree-mini-btn" data-outline-add-scene="${safeId(pc.id)}" data-outline-vol="${safeId(v.id)}" title="新增场景施工图">＋</button></span>`}
      </div>
      ${scenes.length?`<div class="studio-tree-children is-level-3" ${cCollapsed?'hidden':''}>${scenes.map((sc,si)=>`<button type="button" class="outline-select studio-scene-leaf" data-outline-edit-scene="${safeId(sc.id)}" data-outline-vol="${safeId(v.id)}" data-outline-ch="${safeId(pc.id)}"><strong>🎬 ${si+1}. ${esc(sc.title||'未命名场景')}</strong><small>${esc([sc.goal,sc.location].filter(Boolean).join(' · ').slice(0,58)||'点击补充场景目标与地点')}</small></button>`).join('')}</div>`:''}
     </div>`;
    }).join(''):'<p class="studio-tree-subempty">本卷暂无章纲，点右上角 ＋ 新增章节细纲</p>'}
   </div>
  </div>`;
 }).join(''):`<div class="studio-tree-empty-box"><p>${authorEditorBlueprintRequest?'正在读取故事大纲…':'还没有分卷与章节细纲，可点下方「＋ 新增分卷大纲」或用 AI 故事立项一键生成。'}</p></div>`;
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
function authorWorldviewRecordRowHtml(r){
 const isPlaceholder=authorIsPlaceholderStarterRecord(r);
 const desc=String(r.description||'').replace(/\s+/g,' ').trim();
 return `<div class="knowledge-item ${isPlaceholder?'is-placeholder':''}"><button type="button" class="knowledge-select" data-record="${safeId(r.id)}"><strong>${esc(r.name)}${isPlaceholder?'<em class="studio-tree-placeholder-tag">示例</em>':''}</strong><small>${esc(desc||'点击补充详细设定')}</small></button><button type="button" class="icon-btn" data-record-knowledge="${safeId(r.id)}" title="查看关联与原文" aria-label="查看关联与原文">↗</button></div>`;
}
function authorWorldviewTreeHtml(prefix='know'){
 const {master,buckets}=authorClassifyWorldviewRecords(state.records);
 const plotItems=authorCollectActivePlotItems();
 const masterKey=`${prefix}:master`;
 const masterCollapsed=authorIsTreeCollapsed(masterKey);
 const masterHtml=`<div class="studio-tree-master knowledge-group ${masterCollapsed?'is-collapsed':''}" data-tree-branch="${esc(masterKey)}">
  <div class="studio-tree-master-head">
   <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(masterKey)}" aria-expanded="${!masterCollapsed}">${masterCollapsed?'▸':'▾'}</button>
   <span class="studio-tree-master-tag">总</span>
   <strong class="studio-tree-master-title">世界观总纲与法则</strong>
   <span class="studio-tree-count">${master.length}</span>
   <button type="button" class="studio-tree-mini-btn" data-new-record-type="规则" title="新建世界观总纲 / 核心法则 / 金手指卡" aria-label="新建世界观总纲">＋</button>
  </div>
  <div class="studio-tree-children studio-tree-master-list" ${masterCollapsed?'hidden':''}>
   ${master.length?master.map(authorWorldviewRecordRowHtml).join(''):`<p class="studio-tree-subempty">还没有世界观总纲或金手指核心卡，<button type="button" class="studio-inline-link" data-new-record-type="世界观">点击新建</button></p>`}
  </div>
 </div>`;
 const bucketsHtml=buckets.map(b=>{
  const key=`${prefix}:${b.key}`;
  const collapsed=authorIsTreeCollapsed(key);
  return `<div class="knowledge-group studio-tree-branch ${collapsed?'is-collapsed':''}" data-tree-branch="${esc(key)}">
   <div class="studio-tree-branch-head">
    <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(key)}" aria-expanded="${!collapsed}">${collapsed?'▸':'▾'}</button>
    <span class="studio-tree-icon" aria-hidden="true">${b.icon}</span>
    <h3>${esc(b.label)} <span>${b.items.length}</span></h3>
    <button type="button" class="studio-tree-mini-btn studio-tree-add-btn" data-new-record-type="${esc(b.defaultType)}" title="新建${esc(b.label)}卡" aria-label="新建${esc(b.label)}卡">＋</button>
   </div>
   <div class="studio-tree-children" ${collapsed?'hidden':''}>
    ${b.items.length?b.items.map(authorWorldviewRecordRowHtml).join(''):`<p class="studio-tree-subempty">暂无${esc(b.label)}，点右上角 ＋ 新建</p>`}
   </div>
  </div>`;
 }).join('');
 const plotKey=`${prefix}:plot`;
 const plotCollapsed=authorIsTreeCollapsed(plotKey);
 const plotHtml=`<div class="knowledge-group studio-tree-branch ${plotCollapsed?'is-collapsed':''}" data-tree-branch="${esc(plotKey)}">
  <div class="studio-tree-branch-head">
   <button type="button" class="studio-tree-caret" data-tree-toggle="${esc(plotKey)}" aria-expanded="${!plotCollapsed}">${plotCollapsed?'▸':'▾'}</button>
   <span class="studio-tree-icon" aria-hidden="true">🚩</span>
   <h3>伏笔与暗线 <span>${plotItems.length}</span></h3>
   <button type="button" class="studio-tree-mini-btn studio-tree-add-btn" data-quick-plot-new title="新增一条伏笔或暗线" aria-label="新增伏笔">＋</button>
  </div>
  <div class="studio-tree-children" ${plotCollapsed?'hidden':''}>
   ${plotItems.length?plotItems.map(p=>`<div class="knowledge-item studio-plot-tree-item"><button type="button" class="knowledge-select studio-plot-tree-btn" data-quick-plot-stage="${esc(p.stage)}" data-quick-plot-index="${p.index}"><strong><span class="studio-plot-stage-dot is-${esc(p.stage)}">${esc(p.stageLabel)}</span>${esc(p.text.slice(0,36))}${p.text.length>36?'…':''}</strong><small>${esc(p.text)}</small></button></div>`).join(''):'<p class="studio-tree-subempty">暂无伏笔脉络，点右上角 ＋ 埋下第一条线索</p>'}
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
  {key:'all:world',icon:'🌍',title:'世界观总分',badge:`${state.records.length}卡·${plotCount}伏笔`,body:authorWorldviewTreeHtml('allknow')},
  {key:'all:chapters',icon:'📖',title:'章节正文总分',badge:`${state.chapters.length}章`,body:authorChapterMasterCardHtml(groups)+groups.map(g=>{
   const key='allvol:'+g.title;
   const collapsed=authorIsTreeCollapsed(key);
   return `<div class="studio-tree-branch ${collapsed?'is-collapsed':''}" data-tree-branch="${esc(key)}"><div class="studio-tree-branch-head"><button type="button" class="studio-tree-caret" data-tree-toggle="${esc(key)}" aria-expanded="${!collapsed}">${collapsed?'▸':'▾'}</button><span class="studio-tree-icon" aria-hidden="true">${g.title==='章节'?'📂':'📦'}</span><span class="studio-tree-branch-title">${esc(g.title)}</span><span class="studio-tree-count">${g.chapters.length}</span></div><div class="studio-tree-children" ${collapsed?'hidden':''}>${g.chapters.map(c=>{
    const chWords=Array.from(String(c.body||'').replace(/\s/g,'')).length;
    const dotCls=c.status==='完成'?'is-done':c.status==='进行中'?'is-doing':'is-draft';
    return `<div class="chapter-item-row"><button class="chapter-select ${c.id===activeChapter?'active':''}" data-chapter="${safeId(c.id)}"><span class="studio-ch-title-line"><span class="studio-ch-dot ${dotCls}" aria-hidden="true"></span><span class="studio-ch-title">${esc(c.title)}</span></span><small>${chWords} 字 · ${esc(c.status)}</small></button></div>`;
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
async function authorEnsureBlueprintReady(){
 if(authorBlueprint)return authorBlueprint;
 if(authorEditorBlueprintRequest?.promise){
  try{await authorEditorBlueprintRequest.promise}catch{}
 }
 if(!authorBlueprint&&backendOnline){
  try{
   const data=await authorJSON('/api/blueprint',{headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'}});
   authorReceiveBlueprint(data);
  }catch{}
 }
 if(!authorBlueprint){
  authorBlueprint={premise:state.project?.summary||'',genre:state.project?.genre||'',audience:'',tone:'',contract:'',outline:'',volumes:[]};
 }
 return authorBlueprint;
}
async function authorEditMasterOutlineModal(){
 if(authorBlueprintLocked())return toast('正在采用完整规划，请稍候');
 const bp=await authorEnsureBlueprintReady();
 authorForm('编辑全书总纲与立项核',`
  <label>一句话核心卖点（总纲核）<textarea id="masterOutlinePremise" rows="3" placeholder="主角是谁、面临什么绝境、金手指与核心爽点是什么">${esc(bp.premise||state.project?.summary||'')}</textarea></label>
  <div class="settings-fields">
   <label>题材流派<input id="masterOutlineGenre" value="${esc(bp.genre||state.project?.genre||'')}" placeholder="例如：诸天无限 / 玄幻"></label>
   <label>基调与节奏<input id="masterOutlineTone" value="${esc(bp.tone||'')}" placeholder="例如：快爽强钩子 / 暗黑悬疑"></label>
  </div>
  <label>全书故事总纲<textarea id="masterOutlineBody" rows="5" placeholder="从开篇破局、中盘升级到终局高潮的主线脉络">${esc(typeof bp.outline==='string'?bp.outline:JSON.stringify(bp.outline||'',null,2))}</textarea></label>
  <label>叙事铁律与创作约定<textarea id="masterOutlineContract" rows="3" placeholder="例如：第三人称限知、不降智、不圣母、每章留硬钩子">${esc(bp.contract||'')}</textarea></label>
 `,async w=>{
  if(authorBlueprintLocked())throw new Error('正在采用完整规划，请稍候');
  authorBlueprint.premise=w.querySelector('#masterOutlinePremise').value.trim();
  authorBlueprint.genre=w.querySelector('#masterOutlineGenre').value.trim();
  authorBlueprint.tone=w.querySelector('#masterOutlineTone').value.trim();
  authorBlueprint.outline=w.querySelector('#masterOutlineBody').value.trim();
  authorBlueprint.contract=w.querySelector('#masterOutlineContract').value.trim();
  authorBlueprintDirty=true;authorCacheBlueprint();
  if(!await authorSaveBlueprint())throw new Error('总纲未保存，草稿已保留');
  if(view==='editor')authorRefreshWorkbenchLibrary({keepScroll:true});
  else authorRenderBlueprint();
 },'保存全书总纲');
}
function authorCreateTypedRecord(presetType='人物'){
 editRecord();
 const forms=document.querySelectorAll('.author-form');
 const form=forms[forms.length-1];
 const typeEl=form?.querySelector('#recordType');
 if(typeEl){
  typeEl.value=presetType;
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
  <label>伏笔内容与回收设想<textarea id="quickPlotText" rows="4" maxlength="10000" required placeholder="记录伏笔埋点、异常痕迹以及预期反转回收方向">${esc(item?.text||'')}</textarea></label>
 `,async w=>{
  const nextStage=w.querySelector('#quickPlotStage').value||'setup';
  const text=w.querySelector('#quickPlotText').value.trim();
  if(!text)throw new Error('请填写伏笔内容');
  if(item?.id){
   await durableOperation(`/api/plot/${encodeURIComponent(item.id)}`,'PATCH',{text,stage:nextStage});
  }else if(item&&index!==null&&Array.isArray(state.plot?.[stage])){
   state.plot[stage].splice(index,1);
   state.plot[nextStage]??=[];
   state.plot[nextStage].push({...item,id:crypto.randomUUID(),stage:nextStage,text});
   save();if(!await syncBackend())throw new Error('伏笔未保存');
  }else{
   state.plot??={setup:[],develop:[],payoff:[]};
   state.plot[nextStage]??=[];
   state.plot[nextStage].push({id:crypto.randomUUID(),stage:nextStage,text});
   save();if(!await syncBackend())throw new Error('伏笔未保存');
  }
  if(view==='editor'&&typeof authorRefreshWorkbenchLibrary==='function')authorRefreshWorkbenchLibrary({keepScroll:true});
  else render();
  toast('伏笔与暗线已保存');
 },'保存伏笔');
}

function authorWorkbenchLibrary(){
 const groups=authorOrderedChapterGroups();
 const tabs=[
  ['chapters','workbenchChaptersTab','workbenchChapters','章节'],
  ['outline','workbenchOutlineTab','workbenchOutline','大纲'],
  ['knowledge','workbenchKnowledgeTab','workbenchKnowledge','世界观']
 ];
 if(!tabs.some(([k])=>k===authorWorkbenchLibraryTab))authorWorkbenchLibraryTab='chapters';
 const locked=state.project.book_status==='complete';
 return `<aside class="chapter-sidebar workbench-library" aria-label="章节与设定目录" data-project-id="${esc(requestedProject)}" data-branch-id="${esc(state.branch_id||'main')}">
 <div class="workbench-library-head">
  <div class="studio-lib-head-title"><strong>创作目录</strong><small>总分结构</small></div>
  <div class="studio-lib-head-actions">
   <button type="button" class="icon-btn" data-library-collapse-toggle title="一键折叠或展开全部分支" aria-label="一键折叠或展开全部分支">⇅</button>
   ${locked?'':'<button class="icon-btn" data-action="newChapter" title="新建章节" aria-label="新建章节">＋</button>'}
  </div>
 </div>
 <div class="workbench-library-tabs" role="tablist" aria-label="目录切换">
  ${tabs.map(([key,tabId,panelId,label])=>`<button type="button" role="tab" id="${tabId}" aria-controls="${panelId}" aria-selected="${authorWorkbenchLibraryTab===key}" data-library-tab="${key}">${label}</button>`).join('')}
 </div>
 <input class="workbench-filter" id="workbenchFilter" type="search" aria-label="筛选章节、大纲或世界观" placeholder="查找章节、大纲、人物、世界观">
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
 <section id="workbenchKnowledge" role="tabpanel" aria-labelledby="workbenchKnowledgeTab" ${authorWorkbenchLibraryTab==='knowledge'?'':'hidden'}>
  ${authorWorldviewTreeHtml('know')}
  <div class="studio-tree-footer-links">
   <button class="workbench-link" type="button" data-action="newRecord">＋ 新建人物或设定</button>
   <button class="workbench-link" type="button" data-workbench-view="world">↗ 打开完整设定库</button>
  </div>
 </section>
 <p class="workbench-filter-empty" hidden>没有匹配的章节、大纲或世界观卡片。</p></aside>`;
}

function authorRestoreChapterNavigation(scroll=0){
 const library=document.querySelector('.workbench-library');
 if(!library)return;
 library.scrollTop=scroll;
 const selected=library.querySelector('.chapter-select.active');
 if(!selected?.getClientRects().length)return;
 const bounds=library.getBoundingClientRect(),item=selected.getBoundingClientRect();
 const top=bounds.top+library.clientTop,bottom=top+library.clientHeight;
 if(item.top<top)library.scrollTop+=item.top-top;
 else if(item.bottom>bottom)library.scrollTop+=Math.min(item.bottom-bottom,item.top-top);
}

function authorAgentForm(compact=false){
 return `<form id="writingAgent" class="settings-form agent-form ${compact?'agent-form-compact':''}">
 <label data-agent-chapter-field>章节<select id="agentChapter" ${compact?'disabled':''}>${state.chapters.map(c=>`<option value="${safeId(c.id)}" ${c.id===activeChapter?'selected':''}>${esc(c.title)}</option>`).join('')}</select></label>
 <fieldset class="agent-modes"><legend>本次任务</legend><label><input type="radio" name="agentMode" value="continue" checked>续写</label><label><input type="radio" name="agentMode" value="polish">整章修订</label><label><input type="radio" name="agentMode" value="inspect">章节检查</label><label><input type="radio" name="agentMode" value="plan">全书规划</label></fieldset>
 <label>创作要求<textarea id="agentQuery" maxlength="2000" required placeholder="这一章，你希望发生什么？"></textarea></label>
 <p class="agent-mode-scope" data-agent-mode-scope></p>
 <div class="settings-actions"><button class="primary-btn" type="submit" ${state.chapters.length?'':'disabled'}>准备写作计划</button></div>
 <p class="form-error" role="alert"></p></form>`;
}

function authorRevealWorkbenchSection(id,behavior='auto'){
 const panel=document.querySelector('#workbenchResults'),section=document.getElementById(id);
 if(!panel||!section)return;
 authorWorkbenchResultsOpen=true;authorWorkbenchResultsSection=id;panel.hidden=false;
 if(typeof authorSetRightPaneMode==='function')authorSetRightPaneMode('results',{uncollapse:true});
 panel.querySelectorAll('.workbench-rail-section').forEach(item=>item.hidden=item!==section);
 panel.querySelectorAll('[data-rail-section]').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.railSection===id)));
 panel.querySelector('.workbench-rail-scroll')?.scrollTo({top:0,behavior});
 if(id==='workbenchAgentSection'&&typeof authorLoadAgent==='function')authorLoadAgent();
}

function authorWorkbenchRail(){
 const autoRounds=Math.max(0,Math.min(2,Number(authorStudioRoleRouting?.auto_revise_rounds??1)));
 return `<section id="workbenchResults" class="workbench-results" aria-label="灵感助手 · AI 编辑部" ${authorWorkbenchResultsOpen?'':'hidden'}>
 <div class="studio-pane-resizer is-right" data-pane-resizer="right" role="separator" aria-orientation="vertical" tabindex="0" title="左右拖动调整灵感助手宽度（拖到底自动收起，双击恢复默认）" aria-label="调整灵感助手宽度"></div>
 <div class="studio-right-mode-bar" data-right-mode-bar>
  <div class="studio-right-mode-tabs" role="tablist" aria-label="灵感助手视图">
   <button type="button" role="tab" class="studio-right-mode-tab" data-right-pane-tab="chat" aria-selected="false">💬 灵感对话</button>
   <button type="button" role="tab" class="studio-right-mode-tab" data-right-pane-tab="results" aria-selected="true">🏛 AI 编辑部</button>
  </div>
  <button type="button" class="studio-right-collapse-btn" data-right-pane-collapse title="收起灵感助手，扩大正文区" aria-label="收起灵感助手">⇥</button>
 </div>
 <div class="workbench-results-head"><nav class="workbench-rail-nav" role="tablist" aria-label="写作结果">
 ${[['workbenchCandidateSection','AI 编辑部'],['workbenchAgentSection','任务进度'],['workbenchContextSection','本章依据']].map(([id,label])=>`<button type="button" role="tab" aria-selected="${authorWorkbenchResultsSection===id}" aria-controls="${id}" data-rail-section="${id}">${label}</button>`).join('')}</nav>
 <button type="button" class="icon-btn" data-workbench-results-close title="切回灵感对话" aria-label="切回灵感对话">×</button></div>
 <div class="workbench-rail-scroll">
 <section id="workbenchAgentSection" class="workbench-rail-section" ${authorWorkbenchResultsSection==='workbenchAgentSection'?'':'hidden'}><div class="workbench-section-title"><h3>本章任务</h3><button type="button" class="workbench-link" data-workbench-view="assistant">全部任务</button></div>
 <div id="agentSessions" aria-live="polite"><p class="workbench-empty">正在读取本章进度…</p></div></section>
 <section id="workbenchCandidateSection" class="ai-copilot workbench-rail-section" ${authorWorkbenchResultsSection==='workbenchCandidateSection'?'':'hidden'}>
 <div class="ai-copilot-head studio-ed-head-compact">
  <div class="studio-ed-head-left"><h3>🏛 AI 编辑部</h3><span class="ai-badge" id="aiBadge">${aiStatus.configured?'已配置':'未配置模型'}</span></div>
  <div class="studio-ed-head-right" id="studioEditorialNewsroomBar">
   <button type="button" class="ghost-btn studio-ed-audit-current-btn" data-editorial-audit-current title="审校当前章节正文或已划选段落，输出总编终审裁决与必改军令">🔍 审现稿</button>
   <label class="studio-ed-auto-select" title="AI 作者完稿未达签发线时，编辑部自动内部打回重修">
    <select id="studioAutoReviseSelect" aria-label="未过线自动打回重修轮数">
     <option value="0" ${autoRounds===0?'selected':''}>不自动返修</option>
     <option value="1" ${autoRounds===1?'selected':''}>自动返修 1 轮</option>
     <option value="2" ${autoRounds===2?'selected':''}>自动返修 2 轮</option>
    </select>
   </label>
   <button type="button" class="studio-ed-mini-link" data-workbench-view="settings" title="配置 AI 作者、毒舌编辑、商业主编、终审总编的独立模型">⚙️</button>
  </div>
 </div>
 <div class="ai-controls"><select id="aiTask" aria-label="AI 任务">
 <option value="continue">续写</option><option value="polish">润色所选文字</option><option value="scene">本章场景计划</option>
 <option value="outline">故事总纲</option><option value="brainstorm">创意方向</option><option value="summary">回顾与交接</option>
 <option value="check">连续性检查</option></select><input id="aiInstruction" maxlength="2000" aria-label="补充要求" placeholder="给 AI 作者下达创作或修改指令">
 <button class="primary-btn" id="aiGenerate">AI 作者执笔</button></div><div class="studio-preset-strip is-compact" id="studioEditorPresets" aria-label="快捷写作指令"></div><label class="ai-budget-toggle" id="aiBudgetRow" hidden><input type="checkbox" id="aiBudgetContinuation"> 按字数预算多轮续写（约 3,000 字）</label><div class="ai-reference-row" id="aiReferenceTools" aria-live="polite"></div><p class="ai-status" id="aiStatus"></p>
 <div id="studioLiveTheater" class="studio-live-theater" hidden aria-live="polite"></div>
 <div id="studioRailDraftLink" class="studio-rail-draft-link" hidden>
  <span id="studioRailDraftLinkText">📝 AI 稿件正在中间写作区呈现</span>
  <button type="button" class="ghost-btn studio-rail-jump-btn" data-jump-center-draft>↙ 定位正文</button>
 </div>
 <div id="studioCandidateAuditHost" class="studio-candidate-audit-host" aria-live="polite"></div>
 <div class="ai-result-meta"><span>${esc(aiStatus.model||'未配置模型')}</span><div class="ai-actions">
 <button class="ghost-btn" id="aiCopy" ${aiDraft?'':'disabled'}>复制</button><button class="ghost-btn" id="aiClear">拒绝 / 停止</button>
 <button class="ghost-btn" id="aiOriginal" hidden>回看原候选</button><button class="ghost-btn" id="aiRevise" disabled>整理候选</button>
 <button class="primary-btn" id="aiAdopt" ${aiDraft?.complete?'':'disabled'}>比较并采纳</button></div></div></section>
 <section id="workbenchContextSection" class="workbench-rail-section" ${authorWorkbenchResultsSection==='workbenchContextSection'?'':'hidden'}><div class="workbench-section-title"><h3>本章依据</h3><button type="button" class="icon-btn" data-workbench-context-refresh title="保存并刷新本章依据" aria-label="保存并刷新本章依据">↻</button></div>
 <div id="workbenchContext" aria-live="polite"><p class="workbench-empty">正在读取已保存稿件的资料…</p></div>
 <button type="button" class="workbench-link" data-action="contextPreview">完整上下文与材料控制</button></section>
 </div></section>`;
}

function authorWorkbenchContextStale(){
 const host=document.querySelector('#workbenchContext');if(!host)return;
 ++authorWorkbenchContextSequence;
 let note=host.querySelector('[data-context-state]');
 if(!note){note=document.createElement('p');note.dataset.contextState='';host.prepend(note)}
 note.className='workbench-context-state context-stale';note.textContent='稿件或要求已变化，请保存并刷新依据';
}

// 兜底：app.js 的 bind() 每次 render 后也会调 syncBudgetContinuationRow()。
// 这里让 rail 在 app.js 未加载或被改动时也能自行显隐；改默认值/显隐条件时两处必须同步。
function authorSyncBudgetContinuationRow(){
 const row=document.querySelector('#aiBudgetRow');if(!row)return false;
 row.hidden=(document.querySelector('#aiTask')?.value||'continue')!=='continue';
 return !row.hidden;
}

function authorRefreshWorkbenchLibrary({keepScroll=true,restoreActive=false}={}){
 const library=document.querySelector('.workbench-library');if(view!=='editor'||!library)return false;
 const filterVal=library.querySelector('#workbenchFilter')?.value||'';
 const scroll=keepScroll?library.scrollTop:0;
 const template=document.createElement('template');
 template.innerHTML=authorWorkbenchLibrary();
 const fresh=template.content.querySelector('.workbench-library');
 if(!fresh)return false;
 library.dataset.projectId=fresh.dataset.projectId||'';
 library.dataset.branchId=fresh.dataset.branchId||'';
 library.innerHTML=fresh.innerHTML;
 authorBindWorkbenchLibraryOnly(library);
 const filterInput=library.querySelector('#workbenchFilter');
 if(filterInput){
  filterInput.value=filterVal;
  if(filterVal)filterInput.dispatchEvent(new Event('input'));
 }
 if(restoreActive)authorRestoreChapterNavigation(scroll);
 else if(keepScroll)library.scrollTop=scroll;
 return true;
}

function authorRefreshWorkbenchKnowledge(){
 const ok=authorRefreshWorkbenchLibrary({keepScroll:true});
 if(ok)authorWorkbenchContextStale();
 return ok;
}

async function authorLoadWorkbenchContext(saveFirst=false){
 const host=document.querySelector('#workbenchContext'),c=chapter();if(!host||!c)return;
 const scope={...authorAgentScope(),chapter:c.id},sequence=++authorWorkbenchContextSequence;
 const current=()=>sequence===authorWorkbenchContextSequence&&scope.owner===requestedProject&&
  scope.branch===(state.branch_id||'main')&&scope.chapter===activeChapter&&view==='editor'&&document.querySelector('#workbenchContext')===host;
 try{
  if(saveFirst&&!await syncBackend())throw new Error('请先保存或合并当前稿件');
  if(!current())return;
  const task=document.querySelector('#aiTask')?.value||'continue',instruction=document.querySelector('#aiInstruction')?.value||'';
  const query=new URLSearchParams({chapter_id:c.id,task,instruction,materials:JSON.stringify(materialControls()),retrieval_profile:JSON.stringify(retrievalProfile())});
  const pack=await authorJSON('/api/context?'+query,{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
  if(!current())return;
  const budget=pack.budget||{},knowledge=budget.knowledge_scope||{},structure=pack.story_structure||{},conflicts=structure.conflicts||[];
  const sources=[...(pack.previous_chapters||[]).map(item=>({...item,label:'近章'})),...(pack.retrieved_chapters||[]).map(item=>({...item,label:'召回'}))];
  const stale=isDirty();
  host.innerHTML=`<p class="workbench-context-state ${stale?'context-stale':''}" data-context-state>${stale?'当前有未保存改动 · 以下为已保存稿件资料':'已保存稿件资料 · '+esc(AI_TASK_NAMES[task]||task)}</p>
   <div class="workbench-context-counts"><span><strong>${(pack.records||[]).length}</strong>设定</span><span><strong>${(pack.memory||[]).length}</strong>确认记忆</span><span><strong>${sources.length}</strong>来源章节</span></div>
   <dl class="workbench-goals"><div><dt>本章目标</dt><dd>${esc(c.chapter_goal||'尚未填写')}</dd></div><div><dt>当前视角</dt><dd>${esc(c.pov||'尚未指定')}</dd></div></dl>
   ${sources.map(item=>`<details class="workbench-evidence"><summary>${esc(item.label)} · ${esc(item.title)}</summary><blockquote>${esc(item.evidence?.source_quote||'此来源没有可展示的摘录，请查看完整上下文。')}</blockquote><small>来源版本 ${esc(item.evidence?.source_revision_id||'未提供')} · ${item.source_range?.start??'?'}–${item.source_range?.end??'?'}</small></details>`).join('')}
   ${(pack.records||[]).map(item=>`<button type="button" class="workbench-source-link" data-workbench-record="${safeId(item.id)}">${esc(item.type||'设定')} · ${esc(item.name)}</button>`).join('')}
   ${(pack.memory||[]).map(item=>`<button type="button" class="workbench-source-link" data-workbench-memory="${safeId(item.id)}">已确认 · ${esc(item.name)}</button>`).join('')}
   <div class="workbench-context-check"><strong>范围与冲突</strong><p>${Number(knowledge.filtered_count||0)} 条超出本章范围的资料已过滤 · ${conflicts.length} 条记忆冲突</p>
   ${(knowledge.warnings||[]).slice(0,4).map(item=>`<p class="check-bad">${esc(typeof item==='string'?item:item.message||item.reason||'资料范围需要核对')}</p>`).join('')}
   ${conflicts.slice(0,4).map(item=>`<p class="check-bad">${esc(item.message||item.description||item.entity_id||'记忆之间存在冲突，请核对原句')}</p>`).join('')}</div>`;
  host.querySelectorAll('[data-workbench-record]').forEach(button=>button.onclick=()=>editRecord(button.dataset.workbenchRecord));
  host.querySelectorAll('[data-workbench-memory]').forEach(button=>button.onclick=()=>showMemoryEvidence(button.dataset.workbenchMemory));
 }catch(error){if(current())host.innerHTML=`<p class="form-error" role="alert">${esc(error.message)}</p><p class="workbench-empty">依据未读取，不能据此判断没有冲突。</p>`}
}

function authorLibraryPanelSelector(tab){
 return ({chapters:'#workbenchChapters',outline:'#workbenchOutline',knowledge:'#workbenchKnowledge',all:'#workbenchAllTree'})[tab]||'#workbenchChapters';
}

function authorBindWorkbenchLibraryOnly(library){
 if(!library)return;
 authorBindRecordKnowledgeLinks(library);
 library.querySelectorAll('[data-chapter]').forEach(button=>button.onclick=()=>{
  if(activeChapter!==button.dataset.chapter)aiDraft=null;
  activeChapter=button.dataset.chapter;storage.set(cacheKey(':active'),activeChapter);view='editor';render();
 });
 library.querySelectorAll('[data-record]').forEach(button=>button.onclick=()=>editRecord(button.dataset.record));
 library.querySelectorAll('[data-action]').forEach(button=>button.onclick=()=>actions[button.dataset.action]?.(button));
 library.querySelectorAll('[data-workbench-view]').forEach(button=>button.onclick=async()=>{
  if(authorBlueprintDirty&&!await authorSaveBlueprint())return;
  view=button.dataset.workbenchView;render();
 });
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
 library.querySelector('[data-library-collapse-toggle]')?.addEventListener('click',()=>{
  const panel=library.querySelector(authorLibraryPanelSelector(authorWorkbenchLibraryTab));
  if(!panel)return;
  const branches=[...panel.querySelectorAll('[data-tree-branch]')];
  if(!branches.length)return;
  const anyExpanded=branches.some(b=>!b.classList.contains('is-collapsed'));
  const set=authorReadTreeCollapsedSet();
  branches.forEach(b=>{
   const key=b.dataset.treeBranch;
   if(anyExpanded)set.add(key);else set.delete(key);
   b.classList.toggle('is-collapsed',anyExpanded);
   const caret=b.querySelector(`:scope > div > [data-tree-toggle="${CSS.escape(key)}"]`);
   if(caret){caret.setAttribute('aria-expanded',String(!anyExpanded));caret.textContent=anyExpanded?'▸':'▾'}
   const child=[...b.children].find(el=>el.matches('.studio-tree-children,.studio-tree-master-body,.studio-tree-super-body'));
   if(child)child.hidden=anyExpanded;
  });
  authorWriteTreeCollapsedSet(set);
 });
 library.querySelectorAll('[data-outline-edit-master]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorEditMasterOutlineModal();
 });
 library.querySelectorAll('[data-outline-open-wizard]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();
  const hasVol=Array.isArray(authorBlueprint?.volumes)&&authorBlueprint.volumes.length>0;
  authorOpenBookWizard({mode:hasVol?'extend':'new'});
 });
 library.querySelectorAll('[data-outline-roll-chapters]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();authorOpenRollingOutlineModal();
 });
 library.querySelectorAll('[data-outline-add-volume]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();authorVolumeForm();
 });
 library.querySelectorAll('[data-outline-edit-vol]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();
  const vol=authorBlueprint?.volumes?.find(v=>v.id===btn.dataset.outlineEditVol);
  if(vol)authorVolumeForm(vol);
 });
 library.querySelectorAll('[data-outline-add-ch]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();
  authorPlannedChapterForm(btn.dataset.outlineAddCh);
 });
 library.querySelectorAll('[data-outline-edit-ch]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();
  authorPlannedChapterForm(btn.dataset.outlineVol,btn.dataset.outlineEditCh);
 });
 library.querySelectorAll('[data-outline-add-scene]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();
  authorSceneForm(btn.dataset.outlineVol,btn.dataset.outlineAddScene);
 });
 library.querySelectorAll('[data-outline-edit-scene]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();await authorEnsureBlueprintReady();
  authorSceneForm(btn.dataset.outlineVol,btn.dataset.outlineCh,btn.dataset.outlineEditScene);
 });
 library.querySelectorAll('[data-outline-chapter-target]').forEach(btn=>btn.onclick=async e=>{
  e.stopPropagation();
  const targetId=btn.dataset.outlineChapterTarget;
  if(targetId&&state.chapters.some(c=>c.id===targetId)){
   if(activeChapter!==targetId)aiDraft=null;
   activeChapter=targetId;storage.set(cacheKey(':active'),activeChapter);view='editor';render();
   return;
  }
  await authorEnsureBlueprintReady();
  authorPlannedChapterForm(btn.dataset.outlineVol,btn.dataset.outlineCh);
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
  authorWorkbenchLibraryTab=button.dataset.libraryTab;
  library.querySelectorAll('[data-library-tab]').forEach(tab=>tab.setAttribute('aria-selected',String(tab===button)));
  ['chapters','outline','knowledge','all'].forEach(key=>{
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
  const leaves=[...panel.querySelectorAll('.chapter-select,.knowledge-select,.outline-select')];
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
   const hasHit=[...group.querySelectorAll('.chapter-select,.knowledge-select,.outline-select')].some(b=>!b.hidden);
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
   const hasHit=[...root.querySelectorAll('.chapter-select,.knowledge-select,.outline-select')].some(b=>!b.hidden);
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

function authorBindWorkbench(){
 authorBindWorkbenchLibraryOnly(document.querySelector('.workbench-library'));
 document.querySelectorAll('[data-workbench-view]').forEach(button=>{
  if(button.closest('.workbench-library'))return;
  button.onclick=async()=>{
   if(authorBlueprintDirty&&!await authorSaveBlueprint())return;
   view=button.dataset.workbenchView;render();
  };
 });
 document.querySelectorAll('[data-rail-section]').forEach(button=>button.onclick=()=>{
  authorRevealWorkbenchSection(button.dataset.railSection,'smooth');
 });
 document.querySelector('[data-workbench-results-close]')?.addEventListener('click',()=>{
  if(typeof authorSetRightPaneMode==='function')authorSetRightPaneMode('chat',{uncollapse:false});
  else{authorWorkbenchResultsOpen=false;const p=document.querySelector('#workbenchResults');if(p)p.hidden=true}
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
 document.querySelector('[data-workbench-project]')?.addEventListener('click',()=>document.querySelector('#editProjectBtn').click());
 document.querySelector('[data-workbench-context-refresh]')?.addEventListener('click',()=>authorLoadWorkbenchContext(true));
 document.querySelector('#aiInstruction')?.addEventListener('input',authorWorkbenchContextStale);
 document.querySelector('#aiTask')?.addEventListener('change',authorWorkbenchContextStale);
 document.querySelector('#aiTask')?.addEventListener('change',authorSyncBudgetContinuationRow);
 authorSyncBudgetContinuationRow();
 Object.keys(CHAPTER_PLAN_FIELDS).forEach(id=>document.getElementById(id)?.addEventListener('input',authorWorkbenchContextStale));
 authorBindWritingAgent();authorLoadWorkbenchContext();
 authorBindStudioEditorTools();
 authorBindInstructionMentions();
 if(typeof authorBindEditorPresets==='function')authorBindEditorPresets();
 if(typeof authorRefreshAutopilotBar==='function')authorRefreshAutopilotBar();
 if(typeof authorBindPhase1Craft==='function')authorBindPhase1Craft();
 const hasReadyDraft=Boolean(aiDraft&&String(aiDraft.text||'').trim()&&!(typeof terminalCandidateFailure==='function'&&terminalCandidateFailure(aiDraft))&&!['accepted','rejected'].includes(aiDraft.decision));
 if(hasReadyDraft&&window.innerWidth>=1100)authorRevealWorkbenchSection('workbenchCandidateSection');
 else if(typeof authorSetRightPaneMode==='function')authorSetRightPaneMode('chat',{uncollapse:false});
 if(typeof authorBindEditorialNewsroomBar==='function')authorBindEditorialNewsroomBar();
 if(typeof authorBindCenterDraftStage==='function')authorBindCenterDraftStage();
 if(typeof authorLoadRoleRoutingQuietly==='function')void authorLoadRoleRoutingQuietly();
 if(typeof authorSyncLiveTheaterAndAudit==='function')authorSyncLiveTheaterAndAudit(aiDraft);
}

function authorBindRecordKnowledgeLinks(host){
 if(!host)return;
 if(typeof bindRecordKnowledgeLinks==='function'){bindRecordKnowledgeLinks(host);return}
 host.querySelectorAll('[data-record-knowledge]').forEach(button=>button.onclick=()=>{
  if(typeof showRecordKnowledge==='function')showRecordKnowledge(button.dataset.recordKnowledge);
 });
}

const AUTHOR_LIBRARY_COLLAPSED_KEY='moyu.workbench.libraryCollapsed';
function authorReadLibraryCollapsed(){
 try{return localStorage.getItem(AUTHOR_LIBRARY_COLLAPSED_KEY)==='1'}catch{return false}
}
function authorSyncLibraryCollapsed(collapsed){
 const active=view==='editor'&&!!collapsed;
 document.body.classList.toggle('workbench-library-collapsed',active);
 const button=document.querySelector('[data-workbench-library-toggle]');
 if(button){
  button.setAttribute('aria-pressed',String(active));
  button.textContent=active?'展开目录栏':'收起目录栏';
 }
 const leftReopen=document.querySelector('[data-left-pane-reopen]');
 if(leftReopen){
  leftReopen.hidden=!active||view!=='editor'||authorFocusModeActive||authorZenModeActive;
 }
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
 const reviewLabel={passed:'已通过',needs_revision:'需修改',stale:'已过期',pending:'未完成',failed:'失败'}[c?.review_status]||'未审稿';
 const rawBranch=state.branch_id||'main';
 return `<div class="workbench-path"><div><strong>${esc(c?.title||'章节写作')}</strong><button type="button" class="workbench-project-edit" data-workbench-project title="编辑作品档案" aria-label="编辑作品档案">⚙</button></div><span class="workbench-branch" title="当前分支：${esc(rawBranch)}">${esc(authorFormatBranchLabel(rawBranch))}</span><button type="button" class="ghost-btn" data-workbench-library-toggle aria-pressed="false">收起目录栏</button><button type="button" class="ghost-btn" data-workbench-right-toggle aria-pressed="false">收起灵感助手</button><button type="button" class="ghost-btn" data-workbench-focus aria-pressed="false">专注写作</button></div>
 <div class="editor-layout desktop-workbench">${authorWorkbenchLibrary()}<div class="studio-pane-resizer is-left" data-pane-resizer="left" role="separator" aria-orientation="vertical" tabindex="0" title="左右拖动调整目录栏宽度（拖到底自动收起，双击恢复默认）" aria-label="调整目录栏宽度"></div><section class="editor-card workbench-manuscript" aria-label="章节编辑区">
 ${c?`<div class="editor-toolbar">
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
   <button class="ghost-btn" data-action="revisionHistory">🕒 本章修改历史</button>
  </div>
 </details>
 ${authorEditorPreferenceControls()}<span class="editor-meta" id="selectionState">未选文字</span></div>
 <div id="studioZenHud" class="studio-zen-hud" hidden>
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
 <div class="studio-manuscript-sheet" data-manuscript-sheet>
  <div class="studio-sheet-resizer is-left" data-pane-resizer="sheet-left" role="separator" aria-orientation="vertical" tabindex="0" title="左右拖动直接调整写作区宽度（双击切换适中/铺满）" aria-label="调整写作区左边界"></div>
  <input class="title-input" id="chapterTitle" value="${esc(c.title)}" aria-label="章节标题">
  ${(()=>{
   const goalTxt=String(c.chapter_goal||'').trim();
   const sceneTxt=String(c.scene_plan||'').trim();
   const hookTxt=String(c.hook||'').trim();
   const bodyNet=Array.from(String(c.body||'').replace(/\s/g,'')).length;
   const hasBrief=Boolean(goalTxt||sceneTxt||hookTxt);
   if(!hasBrief&&bodyNet>=80)return '';
   const summaryPreview=goalTxt||sceneTxt||hookTxt||'尚未填写本章章纲（展开补充目标与断章钩子，AI 作者将严格照章纲落笔）';
   const writeBtnLabel=bodyNet<80?'✦ 按章纲写本章':'✦ 顺章纲续写';
   return `<details id="studioChapterBriefStrip" class="studio-ch-brief-strip${hasBrief?'':' is-empty'}">
    <summary class="studio-ch-brief-summary">
     <span class="studio-ch-brief-tag">📋 本章章纲</span>
     <span class="studio-ch-brief-text" title="${esc(summaryPreview)}">${esc(summaryPreview)}</span>
     ${hookTxt?`<span class="studio-ch-brief-hook" title="断章钩子：${esc(hookTxt)}">🪝 ${esc(hookTxt.slice(0,22))}${hookTxt.length>22?'…':''}</span>`:''}
     ${state.project.book_status!=='complete'?`<button type="button" class="studio-ch-brief-write-btn" data-brief-write-chapter title="直接把本章目标、场景与钩子交给 AI 作者执笔">${writeBtnLabel}</button>`:''}
    </summary>
    <div class="studio-ch-brief-editor">
     <label><span>📌 本章核心目标</span><input type="text" data-brief-f="chapter_goal" value="${esc(goalTxt)}" placeholder="写清本章核心冲突与必须推进的事件…"></label>
     <label><span>🎬 场景施工要点</span><textarea rows="2" data-brief-f="scene_plan" placeholder="分场步骤与场景切换…">${esc(sceneTxt)}</textarea></label>
     <label><span>🪝 章末断章钩子</span><input type="text" data-brief-f="hook" value="${esc(hookTxt)}" placeholder="留给下一章的悬念或反转…"></label>
    </div>
   </details>`;
  })()}
  <textarea class="chapter-editor" id="chapterBody" aria-label="章节正文">${esc(c.body)}</textarea>
  <section id="studioCenterDraftStage" class="studio-center-draft-stage" aria-label="AI 执笔与候选正文区" hidden>
   <div class="studio-center-draft-head">
    <div class="studio-center-draft-title">
     <span class="studio-center-draft-dot" aria-hidden="true"></span>
     <strong id="studioCenterDraftHeading">✨ AI 执笔正文</strong>
     <span class="studio-theater-meta-pill" id="studioCenterDraftChars">0 字</span>
     <span class="studio-theater-meta-pill" id="studioCenterDraftMeta" hidden></span>
    </div>
    <div class="studio-center-draft-actions">
     <button type="button" class="ghost-btn" data-center-draft-stop hidden>⏹ 叫停保留</button>
     <button type="button" class="ghost-btn" data-center-draft-copy>复制</button>
     <button type="button" class="ghost-btn" data-center-draft-clear>放弃</button>
     <button type="button" class="primary-btn" data-center-draft-adopt>比较并采纳</button>
     <button type="button" class="ghost-btn" data-center-draft-dismiss hidden title="收起此历史/保留片段显示">× 关闭</button>
     <button type="button" class="icon-btn" data-center-draft-collapse title="收起或展开 AI 候选正文" aria-label="收起或展开 AI 候选正文">▾</button>
    </div>
   </div>
   <div class="studio-center-draft-body" id="studioCenterDraftBody">
    <textarea class="ai-output studio-center-ai-output${aiDraft?.text?'':' is-empty'}" id="aiOutput" aria-label="AI 编辑部稿件输出" placeholder="AI 执笔生成的正文将直接呈现在这里，可像正文一样宽敞阅读与修改…">${esc(aiDraft?.text||'')}</textarea>
    <div class="studio-center-draft-note" id="studioCenterDraftNoteRow" hidden>
     <label for="studioTheaterLiveNoteInput">✍️ 边看边记意见：</label>
     <input id="studioTheaterLiveNoteInput" type="text" data-theater-author-note maxlength="400" value="${esc(authorLiveScratchNote)}" placeholder="发现节奏慢、人设偏了或想加反转？随手记下，完稿后一键按意见重修…">
    </div>
   </div>
  </section>
  <div class="studio-sheet-resizer is-right" data-pane-resizer="sheet-right" role="separator" aria-orientation="vertical" tabindex="0" title="左右拖动直接调整写作区宽度（双击切换适中/铺满）" aria-label="调整写作区右边界"></div>
 </div>
 <div class="editor-footer"><span id="liveCount">${Array.from(c.body.replace(/\s/g,'')).length} 字</span><button type="button" class="studio-chapter-goal-pill" data-studio-chapter-goal title="点击调整单章目标字数"></button><span class="studio-reading-meta" id="studioReadingMeta"></span>
 <select id="chapterStatus" aria-label="章节状态">${['草稿','进行中','完成'].map(label=>`<option ${c.status===label?'selected':''}>${label}</option>`).join('')}</select>
 <span class="review-pill">审稿：${reviewLabel}</span>
 ${state.project.book_status==='complete'?'':`<button type="button" class="ghost-btn studio-footer-ledger-btn" data-open-chapter-digest title="提炼本章人物状态、关系变化与伏笔推进并写入记忆中枢">🧠 提炼记忆</button><button class="ghost-btn" data-action="finishChapter" ${authorFinishing?'disabled':''}>完成本章，写下一章</button>`}</div>
 <details class="chapter-plan"><summary>本章任务与回顾${c.chapter_goal?`（${esc(String(c.chapter_goal).slice(0,28))}）`:''}</summary>
 ${previous?.next_brief?`<label>上章交接<textarea id="previousChapterHandoff" readonly>${esc(previous.next_brief)}</textarea></label>
 ${state.project.book_status!=='complete'&&c.status!=='完成'?'<div class="plan-actions"><button type="button" class="ghost-btn" data-action="prepareChapterHandoff">承接上章，准备本章</button></div>':''}`:''}<div class="plan-grid">
 ${[['chapterGoal','chapter_goal','本章目标'],['chapterPov','pov','视角'],['chapterScenePlan','scene_plan','场景计划'],
 ['chapterForeshadowing','foreshadowing_op','伏笔动作'],['chapterRecap','recap','章节回顾'],['chapterNextBrief','next_brief','下一章任务'],
 ['chapterHook','hook','章节出口']].map(([id,key,label])=>`<label>${label}${['chapterGoal','chapterPov'].includes(id)?
 `<input id="${id}" value="${esc(c[key]||'')}">`:`<textarea id="${id}">${esc(c[key]||'')}</textarea>`}</label>`).join('')}</div></details>
 `:`<div class="empty">还没有章节。${state.project.book_status==='complete'?'':'<button class="primary-btn" data-action="newChapter">新建章节</button>'}</div>`}</section>${c?authorWorkbenchRail():''}</div>`;
}

function authorEditorHistoryKey(c=chapter()){
 return JSON.stringify([requestedProject,state.branch_id||state.project?.branch_id||'main',c?.id]);
}

function authorUpdateUndoControls(){
 const c=chapter(),key=authorEditorHistoryKey(c);
 for(const [selector,history] of [['[data-editor-undo]',editorUndo],['[data-editor-redo]',editorRedo]]){
  const button=document.querySelector(selector);if(button)button.disabled=!c||!(history.get(key)?.length);
 }
}

function authorRememberUndo(c,nextBody){
 if(c.body===nextBody)return;
 const key=authorEditorHistoryKey(c),stack=editorUndo.get(key)||[];
 stack.push({before:c.body,after:nextBody});if(stack.length>80)stack.shift();
 editorUndo.set(key,stack);editorRedo.set(key,[]);authorUpdateUndoControls();
}

function authorEditBody(value,{history=true}={}){
 const c=chapter();if(!c)return;
 const prevCount=Array.from(String(c.body||'').replace(/\s/g,'')).length;
 const nextCount=Array.from(String(value||'').replace(/\s/g,'')).length;
 if(history)authorRememberUndo(c,value);
 c.body=value;c.updated=Date.now();c.review_status='stale';c.review={...c.review,status:'stale'};c.reviewed_at=null;
 if(nextCount>prevCount&&typeof MoyuStudioWritingLog!=='undefined')MoyuStudioWritingLog.recordDelta(nextCount-prevCount);
 const body=document.querySelector('#chapterBody');if(body)setEditorInputValue(body,value);
 save();const count=document.querySelector('#liveCount');if(count)count.textContent=`${nextCount} 字`;
 document.querySelector('#projectMeta').textContent=`${state.chapters.length} 章 · ${words()} 字`;
 const pill=document.querySelector('.review-pill');if(pill)pill.textContent='审稿：已过期';captureSelection();updateCandidateRevisionControls();
 authorWorkbenchContextStale();
 if(typeof authorRefreshAutopilotBar==='function')authorRefreshAutopilotBar();
 if(typeof authorSyncChapterGoalBar==='function')authorSyncChapterGoalBar(nextCount);
}

function authorUndo(reverse=false){
 const c=chapter();if(!c)return;
 if(mergePending)return toast('请先处理两窗口的改稿冲突，再撤销或重做');
 if(editorInputBindings.get(document.querySelector('#chapterBody'))?.composing)return toast('请先完成当前输入，再撤销或重做');
 const key=authorEditorHistoryKey(c),from=(reverse?editorRedo:editorUndo).get(key)||[];if(!from.length)return;
 const change=from.at(-1),result=MoyuSync.mergeText(change.after,change.before,c.body);
 if(result.conflict)return toast(`${reverse?'重做':'撤销'}位置已被另一窗口修改，当前正文已保留，请手动整理这一处`);
 const to=(reverse?editorUndo:editorRedo).get(key)||[];
 to.push({before:c.body,after:result.value});if(to.length>80)to.shift();
 from.pop();(reverse?editorUndo:editorRedo).set(key,to);authorEditBody(result.value,{history:false});authorUpdateUndoControls();
 document.querySelector('#chapterBody')?.focus();
}

function authorFormat(kind){
 const input=document.querySelector('#chapterBody');if(!input)return;
 const start=input.selectionStart,end=input.selectionEnd,text=input.value.slice(start,end);
 const replacement=kind==='bold'?`**${text||'文字'}**`:kind==='quote'?(text||'引用').split('\n').map(line=>`> ${line}`).join('\n'):'\n\n***\n\n';
 const next=input.value.slice(0,start)+replacement+input.value.slice(end);
 authorEditBody(next);input.focus();input.setSelectionRange(start,start+replacement.length);captureSelection();
}

views.editor=authorEditorView;
views.library=()=>`<div class="studio-hub-shell" data-studio-project-hub>
 <section class="studio-hub-section studio-hub-create-section" aria-label="开始新创作">
  <div class="studio-hub-section-head"><h3>开始新创作</h3></div>
  <div class="studio-hub-create-grid">
   <article class="studio-hub-create-card is-featured">
    <span class="studio-hub-create-icon" aria-hidden="true">🎯</span>
    <div class="studio-hub-create-copy">
     <h4>AI 故事立项与开书工坊</h4>
     <p>内置 6 套起点/番茄/悬疑/晋江商业内投立项提示词（全程可改），一句话脑洞生成三套主编评分方案、立体设定集与黄金开局细纲</p>
    </div>
    <button type="button" class="primary-btn studio-wizard-launch studio-hub-create-btn" data-studio-book-wizard>✨ 启动故事立项</button>
   </article>
   <article class="studio-hub-create-card">
    <span class="studio-hub-create-icon" aria-hidden="true">📝</span>
    <div class="studio-hub-create-copy">
     <h4>手动新建写作项目</h4>
     <p>自主设定书名、频道流派、叙事视角、主角与目标字数，创建后进入项目管理</p>
    </div>
    <button type="button" class="ghost-btn studio-hub-create-btn" data-action="createProject">＋ 新建项目</button>
   </article>
  </div>
 </section>

 <section class="studio-hub-section studio-hub-shelf-section" aria-label="选择已有写作项目">
  <div class="studio-hub-toolbar">
   <div class="studio-hub-toolbar-left">
    <h3>已有写作项目</h3>
    <span class="studio-hub-count-badge" id="studioHubTotalCount">${Math.max(authorProjects.length,state?.project?.id?1:0)}</span>
   </div>
   <div class="studio-hub-shelf-controls">
    <div id="studioLibraryFilter" class="studio-filter-bar studio-hub-segmented" role="group" aria-label="按作品状态筛选"></div>
    <input type="search" id="hubProjectSearch" class="studio-hub-search" value="${esc(authorLibrarySearch)}" placeholder="搜索书名、流派、主角…" aria-label="搜索写作项目" />
   </div>
  </div>
  <div id="projectList" class="book-list studio-hub-grid"><div class="empty">正在读取写作项目…</div></div>
 </section>
</div>`;
views.tasks=()=>`${authorPageHead('生成任务','<button class="ghost-btn" data-action="refreshTasks">↻</button>')}
 <div id="studioTasksQuotaHost"></div>
 <div id="taskList" class="task-list"><div class="empty">正在读取任务…</div></div>`;
views.blueprint=()=>`${authorPageHead('故事立项与创作规划','<button type="button" class="primary-btn studio-wizard-launch" data-studio-book-wizard>🎯 AI 故事立项工坊</button><button class="ghost-btn" data-action="addVolume">＋ 卷</button><button class="ghost-btn" data-action="materializePlan">建立章节</button><button class="ghost-btn" data-action="saveBlueprint">保存规划</button>')}
 <section id="studioBlueprintPromptBar" class="studio-bp-prompt-bar" aria-label="故事立项与规划提示词控制台"></section>
 <section class="planning-workflow"><div class="planning-heading"><h3>分阶段规划</h3><button class="ghost-btn" data-action="beginPlanning">新规划</button></div>
 <div id="planningWorkflowHost"><div class="empty">正在读取阶段…</div></div></section>
 <div id="blueprintHost"><div class="empty">正在读取规划…</div></div>`;
views.settings=()=>{
 if(authorIsHubConnectionsMode()){
  const currentTitle=String(state?.project?.title||'当前作品').trim()||'当前作品';
  return `<div class="studio-hub-return-banner" data-hub-settings-banner><div><strong>全局模型连接管理</strong><small>在此新增、测试并保存你的大模型服务商与 API 密钥（所有写作项目共用本机模型库）；如需配置主笔/策划/毒舌小编/主编/灵感助手五角色分工与作品文风，请点右侧按钮直接进入完整「模型与风格」页。</small></div><div class="studio-hub-banner-actions"><button type="button" class="ghost-btn" data-hub-open-full-settings>⚙️ 进入《${esc(currentTitle)}》配置五角色与文风 →</button><button type="button" class="primary-btn" data-hub-return>← 返回项目启动大厅</button></div></div><div id="settingsHost"><div class="empty">正在读取模型连接…</div></div><div id="studioAppUpdateHost"></div>`;
 }
 return `${authorPageHead('模型与风格')}<div class="studio-settings-stack"><div id="studioSettingsQuotaHost"></div><div id="settingsHost"><div class="empty">正在读取设置…</div></div><div id="studioRoleRoutingHost"></div><section id="agentSettingsHost" class="agent-settings-section"></section><div id="studioVoiceHost"></div><div id="studioAppUpdateHost"></div></div>`;
};
views.backups=()=>`${authorPageHead('备份中心','<button class="ghost-btn" data-action="importBackup">从电脑恢复 ZIP</button><button class="primary-btn" data-action="createBackup">＋ 完整备份</button>')}
 <div class="backup-scope"><strong>完整作品备份</strong><p>包含正文、历史版本、设定、记忆证据、人物关系、时间线、任务和审计记录。</p>
 <button class="ghost-btn" data-action="exportManuscript">导出稿件 JSON</button><button class="ghost-btn" data-action="importManuscript">导入稿件 JSON</button></div>
 <div id="portableRestorePending"></div>
 <div id="backupList"><div class="empty">正在读取备份…</div></div>`;
views.references=()=>`${authorPageHead('旧书与参考库','<button type="button" class="ghost-btn" data-studio-batch-extract>📥 从当前书提炼设定卡</button><button class="primary-btn" data-action="importBook">导入 TXT / MD / EPUB</button>')}
 <div id="referenceList"><div class="empty">正在读取参考来源…</div></div>`;
views.assistant=()=>`${authorPageHead('灵感助手 · 多智能体编辑部','<button type="button" class="ghost-btn studio-wizard-launch" data-studio-book-wizard>✨ 一键开书向导</button>')}
 <nav class="agent-overview-actions" aria-label="灵感助手管理"><button type="button" class="ghost-btn" data-agent-focus-chat>继续对话</button>
 <button type="button" class="ghost-btn" data-agent-open-settings>连接与角色模型设置</button><button type="button" class="ghost-btn" data-agent-open-tasks>生成任务</button></nav>
 <section id="studioMultiAgentDesk" class="studio-ma-desk" aria-label="多智能体写作编辑部"></section>
 <section class="agent-overview-results"><h3>创作进度与待处理结果</h3>
 <div id="agentSessions" aria-live="polite"><div class="empty">正在读取写作进度…</div></div></section>`;

function authorAgentDraftKey(){return cacheKey(`:writing-agent:${state.branch_id||'main'}${view==='editor'?':'+activeChapter:''}`)}
function authorAgentScope(){return {owner:requestedProject,branch:state.branch_id||'main'}}
function authorAgentCurrent(scope,host){return scope.owner===requestedProject&&scope.branch===(state.branch_id||'main')&&['assistant','editor'].includes(view)&&document.querySelector('#agentSessions')===host}
function authorAgentEditorScopeCurrent(scope){
 return !!scope&&view==='editor'&&scope.owner===requestedProject&&scope.branch===(state.branch_id||'main')&&scope.chapter_id===activeChapter;
}
function authorAgentCurrentFocus(){
 if(authorAgentFocus&&!authorAgentEditorScopeCurrent(authorAgentFocus))authorAgentFocus=null;
 return authorAgentFocus;
}
async function authorOpenAgentSession(sessionId,chapterId,chatCurrent=()=>true,targetSection='workbenchAgentSection'){
 const scope=authorAgentScope(),startingChapter=activeChapter;
 const current=()=>scope.owner===requestedProject&&scope.branch===(state.branch_id||'main')&&activeChapter===startingChapter&&chatCurrent();
 if(!current())return false;
 if(!chapter(chapterId))throw new Error('来源章节已不存在，请从当前作品重新选择任务。');
 if(!await syncBackend())throw new Error('请先保存或合并当前稿件。');
 if(!current())return false;
 const data=await authorJSON('/api/writing-agent?session_id='+encodeURIComponent(sessionId),
  {headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
 if(!current())return false;
 const row=data.sessions?.find(item=>item.id===sessionId);
 if(!row||row.chapter_id!==chapterId)throw new Error('写作任务与来源章节不一致，请重新打开。');
 authorAgentFocus={...scope,id:sessionId,chapter_id:chapterId};
 activeChapter=chapterId;storage.set(cacheKey(':active'),chapterId);view='editor';render();
 const host=document.querySelector('#agentSessions');
 if(authorAgentEditorScopeCurrent(authorAgentFocus)&&host){
  authorAgentRows=[row];authorRenderAgent(scope,host);
  const candidate=row.status==='awaiting_adoption'&&targetSection==='workbenchCandidateSection'&&row.current_job?
   receiveCandidateJob(row.current_job):null;
  if(candidate)displayCandidate(candidate);
  authorRevealWorkbenchSection(candidate?'workbenchCandidateSection':'workbenchAgentSection');
 }
 return true;
}
function authorBindWritingAgent(){
 const form=document.querySelector('#writingAgent');if(!form){authorLoadAgent();return}
 const scope=authorAgentScope(),key=authorAgentDraftKey(),host=document.querySelector('#agentSessions');
 let draft;let draftRevision=0,inFlightRequestId='';try{draft=JSON.parse(storage.get(key)||'null')}catch{}
 if(draft){form.querySelector('#agentQuery').value=draft.query||'';
  if(view!=='editor'&&state.chapters.some(c=>c.id===draft.chapter_id))form.querySelector('#agentChapter').value=draft.chapter_id;
  const mode=form.querySelector(`[name="agentMode"][value="${['continue','polish','inspect','plan'].includes(draft.mode)?draft.mode:'continue'}"]`);if(mode)mode.checked=true}
 const payload=()=>({query:form.querySelector('#agentQuery').value.trim(),chapter_id:form.querySelector('#agentChapter').value,mode:form.querySelector('[name="agentMode"]:checked').value});
 const reflectMode=()=>{
  const mode=payload().mode;
  form.querySelector('[data-agent-chapter-field]').hidden=mode==='plan';
  form.querySelector('#agentQuery').placeholder=mode==='plan'?'这部小说，你想写怎样的故事？':mode==='polish'?'这一整章，你希望怎样修改？':'这一章，你希望发生什么？';
  form.querySelector('[data-agent-mode-scope]').textContent=mode==='polish'?'整章正文生成修订候选，采纳后替换本章。':
   mode==='plan'?'总纲、卷、章和场景逐阶段确认，最后采用完整规划。':mode==='inspect'?'先整理章后资料，由你逐项决定后继续故事审稿。':'正文候选采纳后整理章后资料，由你逐项决定后继续故事审稿。';
 };
 reflectMode();
 form.oninput=()=>{reflectMode();draftRevision++;const value=payload(),changed=!draft||JSON.stringify(value)!==JSON.stringify({query:draft.query,chapter_id:draft.chapter_id,mode:draft.mode});if(changed)draft={...value,request_id:draft?.request_id&&draft.request_id!==inFlightRequestId?draft.request_id:crypto.randomUUID()};storage.set(key,JSON.stringify(draft))};
 form.onsubmit=async event=>{
  event.preventDefault();const button=form.querySelector('button[type="submit"]');button.disabled=true;
  const errorHost=form.querySelector('.form-error');errorHost.textContent='';
  try{
   if(!await syncBackend())throw new Error('请先保存或合并当前稿件');
   if(!authorAgentCurrent(scope,host))return;
   const value=payload(),submitRevision=draftRevision;draft={...value,request_id:draft?.request_id||crypto.randomUUID()};
   if(!storage.set(key,JSON.stringify(draft)))throw new Error('浏览器暂时无法保留本次请求，请恢复存储后重试');
   inFlightRequestId=draft.request_id;
   await authorJSON('/api/writing-agent',{method:'POST',headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch},body:JSON.stringify(draft)});
   if(!authorAgentCurrent(scope,host))return;
   const current=payload();
   if(draftRevision===submitRevision&&JSON.stringify(current)===JSON.stringify(value)){
    storage.remove(key);draft=null;form.querySelector('#agentQuery').value='';
   }else{
    draft={...current,request_id:draft?.request_id&&draft.request_id!==inFlightRequestId?draft.request_id:crypto.randomUUID()};storage.set(key,JSON.stringify(draft));
   }
   await authorLoadAgent();
  }catch(error){if(authorAgentCurrent(scope,host))errorHost.textContent=error.message}
  finally{inFlightRequestId='';if(form.isConnected)button.disabled=false}
 };
 authorLoadAgent();
}

async function authorLoadAgent(){
 clearTimeout(authorAgentTimer);
 const scope=authorAgentScope(),host=document.querySelector('#agentSessions');if(!host)return;
 const focus=authorAgentCurrentFocus();
 const sequence=++authorAgentSequence;
 try{
  const query=focus?'?session_id='+encodeURIComponent(focus.id):
   typeof writingInboxAgentQuery==='function'?writingInboxAgentQuery(scope):'';
  const data=await authorJSON('/api/writing-agent'+query,{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
  if(sequence!==authorAgentSequence||!authorAgentCurrent(scope,host))return;
  if(focus&&(!authorAgentEditorScopeCurrent(focus)||authorAgentFocus!==focus))return;
  if(focus&&!data.sessions?.some(row=>row.id===focus.id&&row.chapter_id===focus.chapter_id))
   throw new Error('写作任务与来源章节不一致，请重新打开。');
  authorAgentRows=data.sessions||[];if(!authorAgentBusy)authorRenderAgent(scope,host);
 }catch(error){if(sequence===authorAgentSequence&&authorAgentCurrent(scope,host)){
  let alert=host.querySelector('[data-agent-error]');if(!alert){alert=document.createElement('p');alert.dataset.agentError='';alert.className='form-error';alert.setAttribute('role','alert');host.prepend(alert)}alert.textContent=error.message;
 }}finally{
  if(sequence===authorAgentSequence&&authorAgentCurrent(scope,host)&&!document.hidden){
   const hasRunning=authorAgentRows.some(row=>row&&row.status==='awaiting_job');
   const panelVisible=view==='assistant'||(view==='editor'&&authorWorkbenchResultsOpen&&authorWorkbenchResultsSection==='workbenchAgentSection');
   const hasPending=authorAgentRows.some(row=>row&&['awaiting_authorization','awaiting_adoption','awaiting_memory','awaiting_plan_confirmation','awaiting_plan_application'].includes(row.status));
   if(hasRunning)authorAgentTimer=setTimeout(authorLoadAgent,2000);
   else if(panelVisible&&hasPending)authorAgentTimer=setTimeout(authorLoadAgent,15000);
   else authorAgentTimer=null;
  }else{
   authorAgentTimer=null;
  }
 }
}

function authorRenderAgent(scope,host){
 const labels={awaiting_authorization:'等待启动',awaiting_job:'正在执行',awaiting_adoption:'正文候选待采纳',awaiting_memory:'等待章后确认',awaiting_plan_confirmation:'本阶段候选待确认',awaiting_plan_application:'完整规划待采用',requires_action:'需要处理',review_ready:'记忆与审稿已就绪',canceled:'已停止',restored:'历史记录'};
 const focus=authorAgentCurrentFocus(),expanded=authorAgentEditorScopeCurrent(authorAgentExpandedScope);
 const matching=view==='editor'?authorAgentRows.filter(row=>row.mode==='plan'||row.chapter_id===activeChapter)
  .sort((a,b)=>Number(['review_ready','canceled','restored'].includes(a.status))-Number(['review_ready','canceled','restored'].includes(b.status))):authorAgentRows;
 const rows=focus?matching.filter(row=>row.id===focus.id&&row.chapter_id===focus.chapter_id):view==='editor'&&!expanded?matching.slice(0,3):matching;
 const navigation=focus?'<div class="inbox-focus-note"><span>正在查看这次写作任务</span><button type="button" class="ghost-btn" data-agent-return-all>返回本章全部任务</button></div>':
  view==='editor'&&!expanded&&matching.length>3?'<div class="plan-actions"><button type="button" class="ghost-btn" data-agent-return-all>查看本章全部任务</button></div>':'';
 host.innerHTML=navigation+(rows.map(row=>`<article class="agent-session" data-agent-session="${safeId(row.id)}" data-agent-status="${esc(row.status)}" data-agent-mode="${esc(row.mode)}">
 <div class="planning-heading"><h3>${row.mode==='plan'?'全书规划':`${row.mode==='polish'?'整章修订 · ':''}${esc(chapter(row.chapter_id)?.title||'原章节')}`}</h3><span>${esc(row.mode==='plan'&&row.status==='review_ready'?'完整规划已采用':labels[row.status]||'准备中')}</span></div>
 <p class="agent-query">${esc(row.query)}</p><ol class="agent-steps">${row.steps.map(step=>`<li><strong>${esc(step.label)}</strong><span>${esc(({pending:'尚未开始',complete:'候选已完成',confirmed:'已确认'})[step.status]||taskStatus(step.status))}</span></li>`).join('')}</ol>
 <p class="agent-budget">已生成 ${Number(row.calls_used)} / 最多 ${Number(row.max_calls)} 次</p>
 ${row.source_stale?`<p class="agent-source-stale">${row.mode==='plan'?'创作规划已变化，请核对现有规划后再处理候选。':'任务依据与当前稿件不同，请核对后再处理结果。'}</p>`:''}
 ${row.context_evidence?.source_revision_id?`<details class="agent-context-evidence"><summary>本次任务的冻结依据</summary><p>近章 ${Number(row.context_evidence.counts?.previous_chapters||0)} · 召回 ${Number(row.context_evidence.counts?.retrieved_chapters||0)} · 确认记忆 ${Number(row.context_evidence.counts?.confirmed_memory||0)} · 设定 ${Number(row.context_evidence.counts?.story_cards||0)}</p><small>来源版本 ${esc(row.context_evidence.source_revision_id||'未提供')}<br>材料指纹 ${esc(row.context_evidence.context_hash||'未提供')}</small></details>`:''}
 ${row.error?`<p class="form-error" role="alert">${esc(row.error)}</p>`:''}
 ${row.status==='awaiting_authorization'&&!row.restored_read_only?`<p>启动后最多执行 ${Number(row.max_calls)} 次模型调用，按当前模型额度计费。${row.mode==='plan'?'每阶段确认后生成下一阶段，最后由你采用完整规划。':['continue','polish'].includes(row.mode)?'正文采纳后整理章后资料，由你逐项决定后继续审稿。':'章后资料由你逐项决定后继续审稿，审稿结果保留待确认。'}</p>`:''}
 ${row.status==='awaiting_memory'&&!row.restored_read_only?'<p>章后资料已生成。每项事实、章节回顾和下一章任务都由你决定采用或不采用，未处理完可以分次保存。</p>':''}
 ${authorAgentPlanningPreview(row)}
 <div class="agent-actions">
 ${!row.restored_read_only&&row.status==='awaiting_authorization'?'<button class="primary-btn" data-agent-action="authorize">启动本次任务</button>':''}
 ${!row.restored_read_only&&row.status==='awaiting_job'?'<button class="ghost-btn" data-agent-action="advance">更新进度</button>':''}
 ${!row.restored_read_only&&row.mode==='plan'&&row.status==='awaiting_plan_confirmation'?'<button class="primary-btn" data-agent-action="confirm">确认本阶段</button>':''}
 ${!row.restored_read_only&&row.mode==='plan'&&row.status==='awaiting_plan_application'?'<button class="primary-btn" data-agent-action="apply">采用完整规划</button>':''}
 ${!row.restored_read_only&&row.mode!=='plan'&&row.current_job&&row.status!=='awaiting_memory'?'<button class="primary-btn" data-agent-open>查看当前结果</button>':''}
 ${!row.restored_read_only&&row.status==='awaiting_adoption'?'<button class="ghost-btn" data-agent-action="applied">核对采纳结果</button>':''}
 ${!row.restored_read_only&&row.status==='awaiting_memory'?'<button class="primary-btn" data-agent-analysis>确认章后资料</button><button class="ghost-btn" data-agent-action="advance">核对确认结果</button>':''}
 ${!row.restored_read_only&&row.status==='review_ready'?(row.mode==='plan'?(row.planning_workflow?.id?'<button class="ghost-btn" data-agent-planning>打开规划建立章节</button>':'<small>本次任务的规划记录缺失，原规划无法打开。</small>'):'<button class="ghost-btn" data-agent-analysis>章后记忆</button><button class="ghost-btn" data-agent-review>故事审稿</button>'):''}
 ${!row.restored_read_only&&['awaiting_authorization','awaiting_job','awaiting_adoption','awaiting_memory','awaiting_plan_confirmation','awaiting_plan_application'].includes(row.status)?'<button class="ghost-btn" data-agent-action="cancel">停止任务</button>':''}
 </div><p class="form-error" data-agent-action-error role="alert"></p></article>`).join('')||'<div class="empty">还没有写作任务。</div>');
 host.querySelector('[data-agent-return-all]')?.addEventListener('click',()=>{
  if(!authorAgentCurrent(scope,host))return;
  authorAgentFocus=null;authorAgentExpandedScope={...scope,chapter_id:activeChapter};
  host.innerHTML='<div class="empty">正在读取本章写作任务…</div>';authorLoadAgent();
 });
 host.querySelectorAll('[data-agent-session]').forEach(section=>{
  const row=authorAgentRows.find(item=>item.id===section.dataset.agentSession);
  section.querySelectorAll('[data-agent-action]').forEach(button=>button.onclick=async()=>{
   if(authorAgentBusy||!authorAgentCurrent(scope,host))return;
   const action=button.dataset.agentAction,actionIdentity={...scope};
   authorAgentBusy=true;section.querySelectorAll('button').forEach(b=>b.disabled=true);
   try{
    if(!await syncBackend())throw new Error('请先保存或合并当前稿件');
    if(!authorAgentCurrent(scope,host))return;
    if(row.mode==='plan'&&authorBlueprintDirty&&!await authorSaveBlueprint())throw new Error('当前规划需要先保存');
    if(!authorAgentCurrent(scope,host))return;
    if(row.mode==='plan'&&action==='apply'){authorBlueprintApply=actionIdentity;clearTimeout(authorBlueprintTimer);authorRenderBlueprint()}
    await authorJSON(`/api/writing-agent/${encodeURIComponent(row.id)}/resume`,{method:'POST',headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch},body:JSON.stringify({action,checkpoint_id:row.checkpoint_id})});
    if(row.mode==='plan'&&action==='apply'&&scope.owner===requestedProject&&scope.branch===(state.branch_id||'main')){
     const data=await authorJSON('/api/blueprint',{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
     if(scope.owner===requestedProject&&scope.branch===(state.branch_id||'main'))authorReceiveBlueprint(data);
    }
    if(authorAgentCurrent(scope,host)){authorAgentBusy=false;await authorLoadAgent();scheduleQueue(0)}
   }catch(error){if(authorAgentCurrent(scope,host))section.querySelector('[data-agent-action-error]').textContent=error.message}
   finally{
    if(authorBlueprintApply===actionIdentity){authorBlueprintApply=null;authorRenderBlueprint()}
    authorAgentBusy=false;if(section.isConnected)section.querySelectorAll('button').forEach(b=>b.disabled=false);
   }
  });
  const openChapter=()=>{
   if(!authorAgentCurrent(scope,host))return false;
   if(!chapter(row.chapter_id)){toast('来源章节已不存在');return false}
   if(view==='editor'&&activeChapter===row.chapter_id)return true;
   activeChapter=row.chapter_id;view='editor';render();return true;
  };
  const openAnalysis=()=>{
   if(!openChapter())return;
   const analysisId=row.result_refs?.chapter_analysis?.id||row.current_job?.result?.analysis?.id;
   if(!analysisId){toast('本次章后资料身份缺失，请刷新任务后重试');return}
   authorOpenChapterAnalysis(row.chapter_id,analysisId);
  };
  section.querySelector('[data-agent-open]')?.addEventListener('click',()=>{
   const job=row.current_job;if(!job||!authorAgentCurrent(scope,host))return;
   if(job.status==='success'&&job.task==='chapter_analysis'){openAnalysis();return}
   const candidate=receiveCandidateJob(job);if(!openChapter())return;
   if(job.status==='success'&&job.task==='semantic_review')actions.reviewChapter();
   else if(candidate){displayCandidate(candidate);authorRevealWorkbenchSection('workbenchCandidateSection')}
  });
  section.querySelector('[data-agent-analysis]')?.addEventListener('click',openAnalysis);
  section.querySelector('[data-agent-review]')?.addEventListener('click',()=>{if(openChapter())actions.reviewChapter()});
  section.querySelector('[data-agent-planning]')?.addEventListener('click',()=>{
   if(!authorAgentCurrent(scope,host))return;
   const workflowId=row.planning_workflow?.id;
   if(!workflowId){toast('本次任务的规划记录缺失，无法打开原规划；为避免误开其他规划，本次不跳转。');return}
   authorPlanningSelected=workflowId;view='blueprint';render();
  });
 });
}

function authorAgentPlanningPreview(row){
 const workflow=row.mode==='plan'&&row.planning_workflow;if(!workflow)return '';
 const counts=workflow.initial?.counts;
 const scope=counts?`<p class="agent-plan-size">${Number(counts.volumes)} 卷 · 每卷 ${Number(counts.chapters_per_volume)} 章 · 每章 ${Number(counts.scenes_per_chapter)} 场</p>`:'';
 if(['awaiting_plan_application','review_ready'].includes(row.status)){
  return `${scope}<details class="agent-complete-planning" ${row.status==='awaiting_plan_application'?'open':''}><summary>${row.status==='review_ready'?'已采用的完整规划':'查看完整规划'}</summary>
   <div class="planning-candidate agent-planning-candidate">${authorPlanningPreview('overview',workflow.blueprint,workflow.blueprint)}
   ${authorPlanningStages.slice(1).map(([stage,label])=>`<h4>${label}规划</h4>${authorPlanningPreview(stage,workflow.blueprint,workflow.blueprint)}`).join('')}</div></details>`;
 }
 const candidate=workflow.attempt?.candidate;
 return scope+(candidate?`<div class="planning-candidate agent-planning-candidate"><h4>${esc(authorPlanningStages.find(([key])=>key===workflow.stage)?.[1]||'规划')}候选</h4>${authorPlanningPreview(workflow.stage,candidate,workflow.blueprint)}</div>`:'');
}

function authorBindAssistant(){
 authorLoadAgent();
 if(typeof authorMountMultiAgentDesk==='function')authorMountMultiAgentDesk(document.querySelector('#studioMultiAgentDesk'));
 document.querySelector('[data-agent-focus-chat]')?.addEventListener('click',()=>globalThis.MoyuAgentChat?.focus());
 document.querySelector('[data-agent-open-settings]')?.addEventListener('click',()=>authorOpenWorkspaceSettings());
 document.querySelector('[data-agent-open-tasks]')?.addEventListener('click',()=>{view='tasks';render()});
}

async function authorLoadPage(){
 const token=++authorLoadToken;const owner=requestedProject;const which=view;
 let settingsSequence=null;
 if(which==='settings'&&location.protocol==='file:'){
  const host=document.querySelector('#settingsHost');
  if(host)host.innerHTML='<div class="settings-unavailable" role="status"><h3>请在墨屿软件中配置模型</h3><p>当前打开的是网页文件，无法安全保存密钥或连接模型。打开已安装的墨屿，进入“模型与风格”即可配置；使用网页版时，请从正在运行的本机创作工作台进入。</p></div>';
  return;
 }
 try{
  if(which==='library'){
   let data=null;
   try{
    data=await authorJSON('/api/studio/projects/hub');
    if(token!==authorLoadToken)return;
    authorCacheHubProjects(data.projects||[],data.summary||null);
   }catch{
    const fallback=await authorJSON('/api/projects');if(token!==authorLoadToken)return;
    authorCacheHubProjects(fallback.projects||[],null);
   }
   authorRenderProjects();
  }
  if(which==='blueprint'){
   if(typeof authorMountBlueprintPromptBar==='function')void authorMountBlueprintPromptBar();
   if(authorBlueprintDirty||authorBlueprintLocked()){authorRenderBlueprint();await authorLoadPlanning(owner);return}
   const data=await authorJSON('/api/blueprint');if(token!==authorLoadToken||owner!==requestedProject)return;
   let draft;try{draft=JSON.parse(storage.get(authorBlueprintDraftKey())||'null')}catch{}
   authorReceiveBlueprint(data,draft);
   await authorLoadPlanning(owner);
  }
  if(which==='settings'){
   settingsSequence=authorBeginSettingsOperation();
   const data=await authorJSON('/api/ai/settings');
   if(token!==authorLoadToken||owner!==requestedProject||settingsSequence!==authorSettingsSeq)return;
   const settings=data.settings||data;
   if(!Array.isArray(settings.connections)){
    const library=await authorJSON('/api/ai/connections');
    if(token!==authorLoadToken||owner!==requestedProject||settingsSequence!==authorSettingsSeq)return;
    settings.connections=library.connections||[];settings.legacy=library.legacy||null;
    settings.connection_workflow=library.connection_workflow===true;
   }
   await loadAIStatus();
   if(token!==authorLoadToken||owner!==requestedProject||settingsSequence!==authorSettingsSeq||view!=='settings')return;
   authorSettings=settings;authorRenderSettings();
   if(!authorIsHubConnectionsMode()&&typeof authorMountRoleRoutingCard==='function'){
    authorMountRoleRoutingCard(document.querySelector('#studioRoleRoutingHost'));
   }
  }
  if(which==='backups'){
   const data=await authorJSON('/api/backups');if(token!==authorLoadToken||owner!==requestedProject)return;
   authorBackups=data.backups||[];authorRenderBackups();
  }
  if(which==='references'){
   const data=await authorJSON('/api/references');if(token!==authorLoadToken||owner!==requestedProject)return;
   authorReferences=data.references||[];authorRenderReferences();
  }
 }catch(error){if(token===authorLoadToken&&owner===requestedProject&&
   (which!=='settings'||settingsSequence===authorSettingsSeq)){
  const host=document.querySelector({library:'#projectList',blueprint:'#blueprintHost',settings:'#settingsHost',backups:'#backupList',references:'#referenceList'}[which]||'#taskList');if(host)host.innerHTML=`<div class="empty">${esc(error.message)}<button class="ghost-btn" data-author-reload>重新连接</button></div>`;host?.querySelector('[data-author-reload]')?.addEventListener('click',authorLoadPage)
 }}
}

function authorLoadEditorBlueprint(){
 if(authorBlueprint||!backendOnline)return;
 const owner=requestedProject,branch=state.branch_id||'main';
 if(authorEditorBlueprintRequest?.owner===owner&&authorEditorBlueprintRequest.branch===branch)return;
 const request={owner,branch};authorEditorBlueprintRequest=request;
 request.promise=(async()=>{
  try{
   const data=await authorJSON('/api/blueprint',{headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch}});
   if(authorEditorBlueprintRequest!==request||owner!==requestedProject||branch!==(state.branch_id||'main')||
    authorBlueprint||authorBlueprintDirty||authorBlueprintLocked())return;
   let draft;try{draft=JSON.parse(storage.get(authorBlueprintDraftKey())||'null')}catch{}
   authorReceiveBlueprint(data,draft);
  }catch{}
  finally{if(authorEditorBlueprintRequest===request)authorEditorBlueprintRequest=null}
 })();
}

let authorLibraryFilter='all';
function authorHubFallbackProjects(){
 if(authorProjects.length)return authorProjects;
 const fallbackId=requestedProject||state?.project?.id||'default-project';
 if(!fallbackId||!state?.project)return [];
 return [{
  id:fallbackId,
  title:state.project.title||'未命名长篇',
  summary:state.project.summary||'',
  genre:state.project.genre||'',
  goal:Number(state.project.goal||50000),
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
function authorFormatHubDate(iso){
 if(!iso)return '';
 const dt=new Date(iso);
 if(Number.isNaN(dt.getTime()))return '';
 return dt.toLocaleDateString('zh-CN');
}
function authorRenderProjects(){
 const host=document.querySelector('#projectList');if(!host)return;
 const source=authorHubFallbackProjects();
 const filterBar=document.querySelector('#studioLibraryFilter');
 const countBadge=document.querySelector('#studioHubTotalCount');
 const activeCount=source.filter(p=>!p.archived&&p.book_status!=='complete').length;
 const completeCount=source.filter(p=>!p.archived&&p.book_status==='complete').length;
 const archivedCount=source.filter(p=>p.archived).length;
 if(countBadge)countBadge.textContent=String(source.length);
 if(filterBar){
  filterBar.innerHTML=[['all','全部',source.length],['active','连载中',activeCount],['complete','已完稿',completeCount],['archived','已归档',archivedCount]].map(([k,label,cnt])=>
   `<button type="button" class="studio-filter-chip" data-library-filter="${k}" aria-pressed="${authorLibraryFilter===k}">${label}<small>${cnt}</small></button>`
  ).join('');
  filterBar.querySelectorAll('[data-library-filter]').forEach(btn=>btn.onclick=()=>{authorLibraryFilter=btn.dataset.libraryFilter;authorRenderProjects()});
 }
 const query=String(authorLibrarySearch||'').trim().toLowerCase();
 const openedMap=authorReadLastOpenedMap();
 const list=source.filter(p=>{
  if(authorLibraryFilter==='active'&&(p.archived||p.book_status==='complete'))return false;
  if(authorLibraryFilter==='complete'&&(p.archived||p.book_status!=='complete'))return false;
  if(authorLibraryFilter==='archived'&&!p.archived)return false;
  if(!query)return true;
  const prof=authorProjectProfile(p.id);
  const hay=[p.title,p.genre,p.summary,prof.channel,prof.pov,prof.protagonist,...(prof.tags||[])].join(' ').toLowerCase();
  return hay.includes(query);
 }).slice().sort((a,b)=>{
  const archDiff=Number(!!a.archived)-Number(!!b.archived);
  if(archDiff)return archDiff;
  return Number(openedMap[b.id]||0)-Number(openedMap[a.id]||0);
 });
 host.innerHTML=list.map(p=>{
  const prof=authorProjectProfile(p.id);
  const chars=Number(p.characters||0);
  const goal=Number(p.goal||50000);
  const pct=goal>0?Math.min(100,Math.round(chars/goal*100)):0;
  const chapCount=Number(p.chapter_count||0);
  const recCount=Number(p.record_count??prof.record_count??0);
  const isRecent=p.id===requestedProject;
  const updatedText=authorFormatHubDate(p.updated_at);
  const coverTheme=prof.cover_theme||'ink';
  const statusBadges=[
   isRecent?'<span class="studio-hub-pill is-recent">上次创作</span>':'',
   p.archived?'<span class="studio-hub-pill is-archived">已归档</span>':(p.book_status==='complete'?'<span class="studio-hub-pill is-complete">已完稿</span>':'<span class="studio-hub-pill">连载中</span>')
  ].filter(Boolean).join('');
  const specBadges=[
   prof.channel?`<span class="studio-hub-pill is-channel">${esc(prof.channel)}</span>`:'',
   p.genre?`<span class="studio-hub-pill">${esc(p.genre)}</span>`:'',
   prof.pov?`<span class="studio-hub-pill is-pov">${esc(prof.pov)}</span>`:'',
   prof.protagonist?`<span class="studio-hub-pill">主角 · ${esc(prof.protagonist)}</span>`:''
  ].filter(Boolean).join('');
  const metaParts=[
   `${chapCount}${prof.target_chapters?`/${prof.target_chapters}`:''} 章`,
   recCount?`${recCount} 设定卡`:'',
   updatedText?`更新 ${updatedText}`:''
  ].filter(Boolean).join(' · ');
  const summaryText=String(p.summary||'').trim()||'暂未填写故事核心简介，可点右侧「档案」改名与补充设定。';
  return `<article class="book-row studio-hub-card ${isRecent?'current-book':''}${p.archived?' is-archived-book':''}" data-cover="${esc(coverTheme)}" data-project-card="${safeId(p.id)}">
   <div class="studio-hub-card-body">
    <div class="studio-hub-card-top">
     <div class="studio-hub-card-heading">
      <span class="studio-hub-cover-dot" data-cover="${esc(coverTheme)}" aria-hidden="true"></span>
      <h3 class="studio-hub-card-title" title="${esc(p.title)}">${esc(p.title)}</h3>
     </div>
     <div class="studio-hub-badges">${statusBadges}</div>
    </div>
    ${specBadges?`<div class="studio-hub-spec-pills">${specBadges}</div>`:''}
    <p class="studio-hub-card-summary">${esc(summaryText)}</p>
    <div class="studio-hub-progress${pct>=100?' is-complete':''}">
     <div class="studio-hub-progress-head">
      <span class="studio-hub-meta-inline">${metaParts}</span>
      <strong class="studio-hub-words-inline">${chars.toLocaleString()} / ${goal.toLocaleString()} 字 · ${pct}%</strong>
     </div>
     <div class="studio-hub-progress-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
    </div>
    <div class="book-actions">
     <button type="button" class="primary-btn" data-project-open="${safeId(p.id)}">${isRecent?'继续进入 →':'进入项目 →'}</button>
     <div class="studio-hub-card-subactions">
      <button type="button" class="ghost-btn" data-project-hub-edit="${safeId(p.id)}">档案</button>
      <button type="button" class="ghost-btn" data-project-copy="${safeId(p.id)}">复制</button>
      <button type="button" class="ghost-btn" data-project-archive="${safeId(p.id)}" data-archived="${p.archived?'1':'0'}">${p.archived?'恢复':'归档'}</button>
      ${p.archived&&p.id!==requestedProject&&source.length>1?`<button type="button" class="ghost-btn danger-btn" data-project-purge="${safeId(p.id)}">清理</button>`:''}
     </div>
    </div>
   </div>
  </article>`;
 }).join('')||'<div class="empty">当前筛选或搜索条件下还没有匹配的写作项目。</div>';
 host.querySelectorAll('[data-project-open]').forEach(button=>button.onclick=()=>authorSwitchProject(button.dataset.projectOpen));
 host.querySelectorAll('[data-project-hub-edit]').forEach(button=>button.onclick=()=>authorOpenProjectProfileModal(button.dataset.projectHubEdit));
 host.querySelectorAll('[data-project-copy]').forEach(button=>button.onclick=()=>authorDuplicateProject(button.dataset.projectCopy));
 host.querySelectorAll('[data-project-archive]').forEach(button=>button.onclick=()=>authorArchiveProject(button.dataset.projectArchive,button.dataset.archived==='1'));
 host.querySelectorAll('[data-project-purge]').forEach(button=>button.onclick=()=>authorPurgeArchivedProject(button.dataset.projectPurge));
}
async function authorPurgeArchivedProject(id){
 const target=authorProjects.find(p=>p.id===id);
 if(!target||!target.archived||id===requestedProject)return;
 if(!confirm(`确认彻底清理已归档作品《${target.title}》吗？\n\n清理后该作品将从书架永久移除，不会影响当前正在创作的作品。`))return;
 try{
  await authorJSON(`/api/studio/projects/${encodeURIComponent(id)}`,{method:'DELETE',body:JSON.stringify({confirm_delete:true})});
  await authorLoadPage();toast(`作品《${target.title}》已彻底清理`);
 }catch(error){toast(`清理失败：${error.message}`)}
}

function authorSwitchProject(id){
 const switching=authorSwitchChain.catch(()=>{}).then(()=>authorPerformProjectSwitch(id));
 authorSwitchChain=switching.catch(()=>{});return switching;
}

let authorStoryGraphInst=null;
let authorStoryGraphSeq=0;
let authorChainModalClose=null;
let authorBookWizardClose=null;
let authorRollingOutlineClose=null;
let authorSelectionAiToken=0;
const authorPrivateAbortControllers=new Set();
function authorAbortPrivateStreams(){
 for(const ctrl of authorPrivateAbortControllers){try{ctrl.abort()}catch{}}
 authorPrivateAbortControllers.clear();
}
function authorDestroyStoryGraph(){
 ++authorStoryGraphSeq;
 if(authorStoryGraphInst){try{authorStoryGraphInst.destroy()}catch{}authorStoryGraphInst=null}
}

async function authorPerformProjectSwitch(id){
 if(id===requestedProject){
  const loaded=backendOnline&&state.project.id===id||await hydrate();
  authorMarkProjectEntered(id);
  view='editor';render();
  authorRefreshHubProfile(id);
  return !!loaded&&backendOnline&&requestedProject===id&&state.project.id===id;
 }
 if(backendOnline&&!await syncBackend()){toast('当前草稿需要先保存或合并，切换已暂停');return false}
 if(authorBlueprintDirty&&!await authorSaveBlueprint())return false;
 cacheDraft();persistCandidates();clearTimeout(syncTimer);++authorLoadToken;
 invalidateReferenceScope();
 authorInvalidatePortablePreview();
 authorDestroyStoryGraph();
 authorChainModalClose?.();
 authorBookWizardClose?.();
 authorRollingOutlineClose?.();
 authorAbortPrivateStreams();
 authorChainGraphCache=null;authorChainBadgeKey='';++authorChainBadgeSeq;
 for(const controller of streamReaders.values())controller.abort();
 streamReaders.clear();jobSources.clear();clearTimeout(queueTimer);
 backendOnline=false;requestedProject=id;storage.set(CURRENT_PROJECT_KEY,id);
 state=load();state.branch_id=authorProjects.find(p=>p.id===id)?.branch_id||state.branch_id;
 confirmedState=loadConfirmed();candidateStore=loadCandidates();activeChapter=storage.get(cacheKey(':active'))||state.chapters[0]?.id;
 authorBlueprint=null;authorBlueprintVersion=null;authorBlueprintDirty=false;authorBlueprintBase=null;authorBlueprintConflict=null;authorSettings=null;++authorSettingsSeq;queueJobs=[];
 clearTimeout(authorPlanningTimer);authorPlanning=null;authorPlanningRows=[];authorPlanningSelected=null;authorPlanningMissing=false;authorPlanningBusy=false;
 aiDraft=null;aiRunId=null;mergePending=null;saveError='';savedSelection=null;storyLoaded=false;storyLoadedChapter=null;
 storyMap={relationships:[],timeline:[],foreshadowing:[],conflicts:[],character_states:[],knowledge_scope:{}};
 authorMarkProjectEntered(id);
 view='editor';render();const loaded=await hydrate();if(loaded){await loadAIStatus();authorRefreshHubProfile(id)}scheduleQueue(0);
 return !!loaded&&backendOnline&&requestedProject===id&&state.project.id===id;
}

function authorRememberProject(project){
 if(!project?.id)throw new Error('作品已经保存，但服务没有返回作品身份，请从书架重新打开');
 const existing=authorProjects.findIndex(item=>item.id===project.id);
 if(existing<0)authorProjects.push(project);else authorProjects[existing]={...authorProjects[existing],...project};
 authorProjectProfiles.set(project.id,{...(authorProjectProfiles.get(project.id)||{}),...project});
 return project;
}
function authorLockCommittedForm(wrap){
 wrap.querySelectorAll('input,textarea,select,[data-import-split],[data-import-merge]').forEach(control=>control.disabled=true);
}
async function authorOpenCommittedProject(project,wrap,label){
 authorRememberProject(project);authorLockCommittedForm(wrap);
 let opened=false;
 try{opened=await authorSwitchProject(project.id)}catch{}
 if(opened)return;
 wrap.querySelector('[type="submit"],[data-import-confirm]').textContent='重新打开作品';
 throw new Error(`${label}已经保存，但暂时无法打开。请重新打开这份作品，原作品继续保留。`);
}
function authorGenreChipsHtml(current=''){
 return `<div class="studio-genre-chips" role="group" aria-label="快捷选择题材流派">${AUTHOR_GENRE_PRESETS.map(g=>`<button type="button" class="studio-genre-chip${current===g?' is-active':''}" data-genre-pick="${esc(g)}" aria-pressed="${current===g}">${esc(g)}</button>`).join('')}</div>`;
}
function authorBindGenreChips(wrap,inputSelector){
 const input=wrap.querySelector(inputSelector);
 if(!input)return;
 const sync=()=>{
  const cur=input.value.trim();
  wrap.querySelectorAll('[data-genre-pick]').forEach(btn=>{
   const active=btn.dataset.genrePick===cur;
   btn.classList.toggle('is-active',active);
   btn.setAttribute('aria-pressed',String(active));
  });
 };
 wrap.querySelectorAll('[data-genre-pick]').forEach(btn=>btn.onclick=()=>{
  input.value=btn.dataset.genrePick;sync();
 });
 input.addEventListener('input',sync);
}
const AUTHOR_MANUAL_SUITE_OPTIONS=[
 ['flagship-deslop-serial','墨屿旗舰 · 深度去 AI 味长篇大师套（推荐）'],
 ['qidian-xuanhuan-power','起点白金 · 玄幻修仙 / 升级脑洞长篇套'],
 ['fanqie-fast-hook','番茄爆款 · 强钩子快节奏都市 / 系统爽文套'],
 ['mystery-rule-horror','诡秘悬疑 · 规则怪谈 / 智斗推理套'],
 ['jinjiang-emotional-subtext','晋江细腻 · 情感拉扯 / 群像古言现言套'],
 ['literary-historical-grit','冷峻文学 · 历史权谋 / 硬核现实主义套'],
 ['light-novel-vivid','轻小说 / 二次元 · 鲜活人设与高燃分镜套'],
 ['','保持极简出厂提示词（稍后自行在提示词工坊配置）']
];
function authorRecommendSuiteForGenre(genre=''){
 const g=String(genre||'');
 if(/悬疑|推理|诡异|怪谈|克苏鲁/.test(g))return 'mystery-rule-horror';
 if(/言情|古言|现言|宫斗|种田/.test(g))return 'jinjiang-emotional-subtext';
 if(/历史|权谋|现实|严肃/.test(g))return 'literary-historical-grit';
 if(/都市|系统|无限|重生/.test(g))return 'fanqie-fast-hook';
 if(/轻小说|二次元/.test(g))return 'light-novel-vivid';
 if(/玄幻|修仙|奇幻|科幻|游戏/.test(g))return 'qidian-xuanhuan-power';
 return 'flagship-deslop-serial';
}
actions.createProject=()=>{
 let createdProject=null;
 const wrap=authorForm('新建写作项目',`
  <div class="studio-create-wizard-banner">
   <div><strong>想用商业立项提示词让 AI 帮你生成三向内投方案、人物设定卡与开局细纲？</strong><small>内置 6 套起点/番茄/悬疑/晋江立项提示词，全程可见可改。</small></div>
   <button type="button" class="ghost-btn" data-switch-to-ai-wizard>🎯 切换至 AI 故事立项工坊 →</button>
  </div>
  <label>作品名<input id="newBookTitle" placeholder="例如：大明验骨录 / 末班地铁改字人" required></label>
  <div class="studio-project-form-grid">
   <label>所属频道<select id="newBookChannel">${AUTHOR_CHANNEL_OPTIONS.map(c=>`<option value="${esc(c)}">${esc(c||'不限频道')}</option>`).join('')}</select></label>
   <label>叙事人称视角<select id="newBookPov">${AUTHOR_POV_OPTIONS.map(p=>`<option value="${esc(p)}">${esc(p||'暂不限定')}</option>`).join('')}</select></label>
   <label>题材流派<input id="newBookGenre" maxlength="100" placeholder="如：无限流 / 系统流 / 悬疑推理"></label>
   <label>核心主角<input id="newBookProtagonist" maxlength="80" placeholder="例如：裴长夜 / 谢明昭"></label>
   <label>预估总章数<input id="newBookChapters" type="number" value="200" min="0" max="100000"></label>
   <label>目标总字数<input id="newBookGoal" type="number" value="50000" min="0" max="1000000000"></label>
   <label>封面色系<select id="newBookCoverTheme">${AUTHOR_COVER_THEMES.map(([k,l])=>`<option value="${k}">${l}</option>`).join('')}</select></label>
   <label>开书绑定提示词大师套装<select id="newBookPromptSuite">${AUTHOR_MANUAL_SUITE_OPTIONS.map(([id,label])=>`<option value="${esc(id)}">${esc(label)}</option>`).join('')}</select></label>
  </div>
  ${authorGenreChipsHtml('')}
  <label>一句话故事核心<textarea id="newBookSummary" maxlength="50000" placeholder="一句话概括主角、核心矛盾与最大看点…"></textarea></label>
  <details class="studio-conception-inline-prompt">
   <summary>⚡ 附加本书专属系统立项提示词 / 写作红线（可选，自动保存为立项规则卡）</summary>
   <textarea id="newBookCustomSystemPrompt" rows="3" maxlength="8000" placeholder="例如：全书严禁主角圣母心；每章结尾必留悬念钩子；禁止出现现代网络热梗……"></textarea>
  </details>`,async w=>{
  const pickedSuite=w.querySelector('#newBookPromptSuite')?.value||'';
  const customRule=w.querySelector('#newBookCustomSystemPrompt')?.value.trim()||'';
  if(!createdProject){
   const title=w.querySelector('#newBookTitle').value.trim();if(!title)throw new Error('请给新作品起个名字');
   if(Array.from(title).length>200)throw new Error('作品名不能超过200字');
   try{
    await durableOperation('/api/projects','POST',{title,summary:w.querySelector('#newBookSummary').value,
     genre:w.querySelector('#newBookGenre').value,goal:Number(w.querySelector('#newBookGoal').value)},null,data=>{
      createdProject=authorRememberProject(data.project||data.state?.project);
     });
   }catch(error){if(!createdProject)throw error}
   if(createdProject?.id){
    const rawChan=w.querySelector('#newBookChannel')?.value||'';
    const rawGenre=w.querySelector('#newBookGenre')?.value||'';
    const chanId=/女频/.test(rawChan)||MoyuStudioBookWizard.getGenreCharter(rawGenre,'').channel==='female'?'female':'male';
    const ext={
     channel:rawChan||(chanId==='female'?'女频言情':'男频连载'),
     pov:w.querySelector('#newBookPov')?.value||'',
     target_chapters:Math.max(0,Number(w.querySelector('#newBookChapters')?.value)||0),
     protagonist:w.querySelector('#newBookProtagonist')?.value.trim()||'',
     cover_theme:w.querySelector('#newBookCoverTheme')?.value||'ink',
     charter:{
      channel:chanId,
      platform:pickedSuite==='fanqie-fast-hook'?'fanqie':pickedSuite==='jinjiang-tension-cast'?'jinjiang':'qidian',
      genre:rawGenre,
      pov:w.querySelector('#newBookPov')?.value||'',
      suite_id:pickedSuite||''
     }
    };
    await authorSaveProjectProfile(createdProject.id,ext).catch(()=>{});
   }
  }
  await authorOpenCommittedProject(createdProject,w,'新作品');
  if(backendOnline&&createdProject?.id){
   if(customRule){
    await durableOperation('/api/records','POST',{
     type:'规则',name:`《${createdProject.title||'本作'}》专属立项写作铁律`,aliases:['开书立项','写作红线'],
     description:customRule,
     knowledge_scope:{known_by:[],private:false,epistemic_mode:'world_truth',available_from:'',valid_start:'',valid_end:''},
     known_by:[],private:false,epistemic_mode:'world_truth',available_from:'',valid_start:'',valid_end:''
    }).catch(()=>{});
   }
  }
  toast('新作品已创建，已将单书专属立项宪章写入记忆中枢（不污染其他作品）');
 },'创建并进入项目');
 authorBindGenreChips(wrap,'#newBookGenre');
 wrap.querySelectorAll('[data-genre-pick]').forEach(btn=>btn.addEventListener('click',()=>{
  const sel=wrap.querySelector('#newBookPromptSuite');
  if(sel)sel.value=authorRecommendSuiteForGenre(btn.dataset.genrePick||'');
 }));
 wrap.querySelector('[data-switch-to-ai-wizard]')?.addEventListener('click',()=>{
  wrap.remove();
  authorOpenBookWizard({mode:'new'});
 });
 return wrap;
};
function authorOpenProjectProfileModal(targetId=requestedProject){
 const pid=String(targetId||requestedProject||state?.project?.id||'default-project');
 const isCurrent=pid===requestedProject||pid===state?.project?.id;
 const baseItem=isCurrent?state.project:(authorProjects.find(p=>p.id===pid)||authorProjectProfiles.get(pid)||{id:pid,title:'未命名长篇',summary:'',genre:'',goal:50000,book_status:'writing'});
 const prof=authorProjectProfile(pid);
 const bodyHtml=`
  <label>作品名<input id="pTitle" value="${esc(baseItem.title||'')}" maxlength="200" required></label>
  <div class="studio-project-form-grid">
   <label>所属频道<select id="pChannel">${AUTHOR_CHANNEL_OPTIONS.map(c=>`<option value="${esc(c)}" ${prof.channel===c?'selected':''}>${esc(c||'不限频道')}</option>`).join('')}</select></label>
   <label>叙事人称视角<select id="pPov">${AUTHOR_POV_OPTIONS.map(p=>`<option value="${esc(p)}" ${prof.pov===p?'selected':''}>${esc(p||'暂不限定')}</option>`).join('')}</select></label>
   <label>题材流派<input id="pGenre" value="${esc(baseItem.genre||'')}" maxlength="100" placeholder="如：无限流 / 系统流 / 悬疑"></label>
   <label>核心主角<input id="pProtagonist" value="${esc(prof.protagonist||'')}" maxlength="80" placeholder="例如：林岚"></label>
   <label>预估总章数<input id="pTargetChapters" type="number" min="0" max="100000" value="${Number(prof.target_chapters||0)}"></label>
   <label>目标总字数<input id="pGoal" type="number" min="0" max="1000000000" value="${Number(baseItem.goal||50000)}"></label>
   <label>连载状态<select id="pBookStatus"><option value="writing" ${(baseItem.book_status||'writing')!=='complete'?'selected':''}>连载中</option><option value="complete" ${baseItem.book_status==='complete'?'selected':''}>已完稿</option></select></label>
   <label>封面色系<select id="pCoverTheme">${AUTHOR_COVER_THEMES.map(([k,l])=>`<option value="${k}" ${(prof.cover_theme||'ink')===k?'selected':''}>${l}</option>`).join('')}</select></label>
  </div>
  ${authorGenreChipsHtml(baseItem.genre||'')}
  <label>一句话简介<textarea id="pSummary" maxlength="50000">${esc(baseItem.summary||'')}</textarea></label>`;
 if(isCurrent){
  const wrap=modal('项目档案与创作规格管理',bodyHtml,w=>{
   const nextTitle=w.querySelector('#pTitle').value.trim()||'未命名长篇';
   if(Array.from(nextTitle).length>200){toast('作品名不能超过200字');return false}
   const nextSummary=w.querySelector('#pSummary').value;
   const nextGenre=w.querySelector('#pGenre').value.trim();
   const nextGoal=Math.max(0,Number(w.querySelector('#pGoal').value)||50000);
   const nextStatus=w.querySelector('#pBookStatus').value==='complete'?'complete':'writing';
   state.project.title=nextTitle;
   state.project.summary=nextSummary;
   state.project.genre=nextGenre;
   state.project.goal=nextGoal;
   state.project.book_status=nextStatus;
   const ext={
    channel:w.querySelector('#pChannel').value||'',
    pov:w.querySelector('#pPov').value||'',
    target_chapters:Math.max(0,Number(w.querySelector('#pTargetChapters').value)||0),
    protagonist:w.querySelector('#pProtagonist').value.trim(),
    cover_theme:w.querySelector('#pCoverTheme').value||'ink'
   };
   const merged={...(authorProjectProfiles.get(pid)||{}),id:pid,title:nextTitle,summary:nextSummary,genre:nextGenre,goal:nextGoal,book_status:nextStatus,...ext};
   authorProjectProfiles.set(pid,merged);
   authorRememberProject(merged);
   if(backendOnline){
    authorSaveProjectProfile(pid,ext).then(()=>{if(['dashboard','library'].includes(view))render()}).catch(()=>{});
   }
  });
  authorBindGenreChips(wrap,'#pGenre');
  return wrap;
 }
 const wrap=authorForm('编辑项目档案',bodyHtml,async w=>{
  const nextTitle=w.querySelector('#pTitle').value.trim();
  if(!nextTitle)throw new Error('作品名不能为空');
  if(Array.from(nextTitle).length>200)throw new Error('作品名不能超过200字');
  await authorSaveProjectProfile(pid,{
   title:nextTitle,
   summary:w.querySelector('#pSummary').value,
   genre:w.querySelector('#pGenre').value.trim(),
   goal:Math.max(0,Number(w.querySelector('#pGoal').value)||50000),
   book_status:w.querySelector('#pBookStatus').value==='complete'?'complete':'writing',
   channel:w.querySelector('#pChannel').value||'',
   pov:w.querySelector('#pPov').value||'',
   target_chapters:Math.max(0,Number(w.querySelector('#pTargetChapters').value)||0),
   protagonist:w.querySelector('#pProtagonist').value.trim(),
   cover_theme:w.querySelector('#pCoverTheme').value||'ink'
  });
  if(view==='library')await authorLoadPage();
  toast(`《${nextTitle}》项目档案已保存`);
 },'保存档案');
 authorBindGenreChips(wrap,'#pGenre');
 return wrap;
}
async function authorDuplicateProject(id){
 const p=authorProjects.find(p=>p.id===id);
 const title=Array.from(p?.title||'作品').slice(0,195).join('')+' · 副本';
 let copiedProject=null;
 authorForm('复制作品',`<label>新作品名<input id="copyTitle" value="${esc(title)}"></label>`,async w=>{
  if(!copiedProject){
   const title=w.querySelector('#copyTitle').value.trim();if(!title)throw new Error('请给副本起个名字');
   if(Array.from(title).length>200)throw new Error('作品名不能超过200字');
   try{
    await durableOperation(`/api/projects/${encodeURIComponent(id)}/duplicate`,'POST',{title},null,data=>{
     copiedProject=authorRememberProject(data.project||data.state?.project);
    });
   }catch(error){if(!copiedProject)throw error}
  }
  await authorOpenCommittedProject(copiedProject,w,'作品副本');toast('作品副本已打开');
 });
}
async function authorArchiveProject(id,archived){
 try{
  if(!await syncBackend())throw new Error('当前作品需要先保存或合并');
  await authorJSON(`/api/projects/${encodeURIComponent(id)}`,{method:'PATCH',body:JSON.stringify({archived:!archived})});
  await authorLoadPage();toast(archived?'作品已恢复到书架':'作品已归档，可以随时恢复');
 }catch(error){toast(error.message)}
}

function authorForm(title,body,submit,label='保存'){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.innerHTML=`<form class="modal author-form"><h3>${esc(title)}</h3>${body}
 <p class="form-error" role="alert"></p><div class="modal-actions"><button class="ghost-btn" type="button" data-close>取消</button><button class="primary-btn" type="submit">${label}</button></div></form>`;
 document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 wrap.querySelector('form').onsubmit=async event=>{
  event.preventDefault();const button=wrap.querySelector('[type="submit"]');button.disabled=true;
  try{await submit(wrap);wrap.remove()}catch(error){wrap.querySelector('.form-error').textContent=error.message;button.disabled=false}
 };
 return wrap;
}

function authorPlanningPreview(stage,candidate,blueprint=authorPlanning?.blueprint){
 if(!candidate)return '';
 if(stage==='overview')return `<dl class="planning-overview">${[['premise','故事核心'],['genre','题材'],['audience','读者'],['tone','基调'],['contract','创作约定']].map(([key,label])=>
  `<div><dt>${label}</dt><dd>${esc(candidate[key]||'')}</dd></div>`).join('')}</dl>`;
 return (candidate.volumes||[]).map(volume=>`<section class="planning-volume"><h4>${esc(volume.title||
  blueprint?.volumes?.find(item=>item.id===volume.id)?.title||'卷')}</h4>
  ${stage==='volumes'?`<p>${esc(volume.summary)}</p>`:(volume.chapters||[]).map(chapter=>`<div class="planning-chapter"><strong>${esc(chapter.title||
   blueprint?.volumes?.flatMap(item=>item.chapters||[]).find(item=>item.id===chapter.id)?.title||'章节')}</strong>
   ${stage==='chapters'?`<p>${esc(chapter.goal)}<br>视角：${esc(chapter.pov)}<br>章节出口：${esc(chapter.hook)}</p>`:
    `<ol>${(chapter.scenes||[]).map(scene=>`<li><strong>${esc(scene.title)}</strong><p>${esc(scene.goal)} · ${esc(scene.location)} · ${esc(scene.pov)}</p></li>`).join('')}</ol>`}</div>`).join('')}</section>`).join('');
}

async function authorLoadPlanning(owner=requestedProject){
 clearTimeout(authorPlanningTimer);
 const branch=state.branch_id||'main',wanted=authorPlanningSelected;
 const data=await authorJSON('/api/planning-workflows');
 if(owner!==requestedProject||branch!==(state.branch_id||'main')||view!=='blueprint'||wanted!==authorPlanningSelected)return;
 authorPlanningRows=data.workflows||[];
 authorPlanning=authorPlanningRows.find(row=>row.id===wanted)||(wanted?null:authorPlanningRows[0]||null);
 authorPlanningMissing=!!wanted&&!authorPlanning;
 authorPlanningSelected=authorPlanning?.id||wanted||null;authorRenderPlanning();
 const attempt=authorPlanning?.attempt;
 if(authorPlanning?.status==='active'&&['queued','running'].includes(attempt?.status)){
  authorPlanningTimer=setTimeout(()=>authorLoadPlanning(owner).catch(error=>{
   if(owner!==requestedProject||branch!==(state.branch_id||'main')||view!=='blueprint')return;
   const host=document.querySelector('#planningWorkflowHost');if(host)host.innerHTML=`<p class="form-error">${esc(error.message)}</p><button class="ghost-btn" data-planning-refresh>重新连接</button>`;
   host?.querySelector('[data-planning-refresh]')?.addEventListener('click',()=>authorLoadPlanning());
  }),800);
 }
}

function authorRenderPlanning(){
 const host=document.querySelector('#planningWorkflowHost');if(!host)return;
 const workflow=authorPlanning;
 if(!workflow){
  host.innerHTML=authorPlanningMissing?
   '<div class="empty">这条任务对应的创作规划记录不在当前规划历史中，未自动打开其他规划。<button class="ghost-btn" data-planning-latest>查看当前最新规划</button></div>':
   '<div class="empty">暂无分阶段规划。</div>';
  host.querySelector('[data-planning-latest]')?.addEventListener('click',()=>{
   authorPlanningMissing=false;authorPlanningSelected=null;
   authorLoadPlanning().catch(error=>toast(error.message));
  });
  return;
 }
 const attempt=workflow.attempt;const completed=workflow.status==='completed';const canceled=workflow.status==='canceled';
 const running=['queued','running'].includes(attempt?.status);const unknown=attempt?.status==='unknown';
 const candidateReady=attempt?.status==='complete'&&!completed&&!canceled;
 const stageLabel=authorPlanningStages.find(([key])=>key===workflow.stage)?.[1]||'';
 const status=workflow.applied?'已采用':canceled?'已停止':completed?'四阶段已确认':candidateReady?'候选待确认':
  ({queued:'排队中',running:'生成中',unknown:'请求结果未知',failed:'当前阶段未完成'})[attempt?.status]||'待生成';
 host.innerHTML=`${authorPlanningRows.length>1?`<label class="planning-history">规划记录<select data-planning-history aria-label="规划记录">
  ${authorPlanningRows.map(row=>`<option value="${safeId(row.id)}" ${row.id===workflow.id?'selected':''}>${esc(row.initial?.premise?.slice(0,40)||'规划')} · ${esc(row.created_at)}</option>`).join('')}</select></label>`:''}
  <ol class="planning-steps">${authorPlanningStages.map(([key,label],index)=>
  `<li class="${index<workflow.stage_index?'confirmed':key===workflow.stage&&!completed?'current':''}">${index+1}. ${label}</li>`).join('')}</ol>
  <div class="planning-heading"><span data-planning-status>${esc(status)}</span><div class="plan-actions">
  ${!completed&&!canceled?`<button class="ghost-btn" data-planning-cancel>停止规划</button>`:''}
  ${!completed&&!canceled&&!running&&!unknown&&!candidateReady?`<button class="primary-btn" data-planning-start>${attempt?.status==='failed'?'重做当前阶段':'生成'+stageLabel}</button>`:''}
  ${candidateReady?'<button class="primary-btn" data-planning-confirm>确认本阶段</button>':''}
  ${completed&&!workflow.applied?'<button class="primary-btn" data-planning-apply>采用完整规划</button>':''}
  <button class="ghost-btn" data-planning-refresh title="刷新规划">刷新</button></div></div>
  ${unknown?'<p class="form-error">上次请求是否计费还不明确，已保留记录，未重复发送。</p>':''}
  ${attempt?.error?`<p class="form-error">${esc(attempt.error)}</p>`:''}
  ${canceled&&workflow.cancel_reason?`<p class="modal-help">${esc(workflow.cancel_reason)}</p>`:''}
  <div class="planning-candidate">${authorPlanningPreview(workflow.stage,attempt?.candidate)}</div>
  <p class="form-error" data-planning-error role="alert"></p>`;
 host.querySelector('[data-planning-history]')?.addEventListener('change',event=>{
  authorPlanningSelected=event.target.value;authorLoadPlanning().catch(error=>toast(error.message));
 });
 host.querySelector('[data-planning-refresh]')?.addEventListener('click',()=>authorLoadPlanning().catch(error=>toast(error.message)));
 const action=async(kind,payload)=>{
  if(authorPlanningBusy)return;const owner=requestedProject;const branch=state.branch_id||'main';
  const actionIdentity={owner,branch};
  authorPlanningBusy=actionIdentity;host.querySelectorAll('button').forEach(button=>button.disabled=true);
  try{
   if(authorBlueprintDirty&&!await authorSaveBlueprint())throw new Error('当前规划需要先保存');
   if(owner!==requestedProject||branch!==(state.branch_id||'main'))throw new Error('作品已经切换');
   if(kind==='apply'){
    authorBlueprintApply=actionIdentity;clearTimeout(authorBlueprintTimer);authorRenderBlueprint();
   }
   const result=await authorJSON(`/api/planning-workflows/${encodeURIComponent(workflow.id)}/${kind}`,
    {method:'POST',headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch},body:JSON.stringify(payload)});
   if(owner!==requestedProject||branch!==(state.branch_id||'main'))return;
   if(kind==='apply')authorReceiveBlueprint(result);
   await authorLoadPlanning(owner);scheduleQueue(0);
  }catch(error){
   if(owner===requestedProject){const errorHost=document.querySelector('[data-planning-error]');if(errorHost)errorHost.textContent=error.message}
  }finally{
   if(authorBlueprintApply===actionIdentity){authorBlueprintApply=null;authorRenderBlueprint()}
   if(authorPlanningBusy===actionIdentity){authorPlanningBusy=false;authorRenderPlanning()}
  }
 };
 const identity={expected_stage:workflow.stage,expected_version:workflow.version};
 host.querySelector('[data-planning-start]')?.addEventListener('click',()=>action('start',identity));
 host.querySelector('[data-planning-confirm]')?.addEventListener('click',()=>action('confirm',
  {...identity,attempt_id:attempt.id,candidate_hash:attempt.candidate_hash}));
 host.querySelector('[data-planning-cancel]')?.addEventListener('click',()=>action('cancel',{}));
 host.querySelector('[data-planning-apply]')?.addEventListener('click',()=>action('apply',{expected_source_version:workflow.source_version}));
 if(authorPlanningBusy?.owner===requestedProject&&authorPlanningBusy.branch===(state.branch_id||'main'))
  host.querySelectorAll('button,select').forEach(control=>control.disabled=true);
}

let authorBlueprintPromptSeq=0;
async function authorMountBlueprintPromptBar(){
 const host=document.querySelector('#studioBlueprintPromptBar');
 if(!host||view!=='blueprint'||!backendOnline||location.protocol==='file:')return;
 const seq=++authorBlueprintPromptSeq;
 const owner=requestedProject;
 const alive=()=>seq===authorBlueprintPromptSeq&&host.isConnected&&view==='blueprint'&&requestedProject===owner;
 host.innerHTML='<p class="studio-bp-prompt-loading" role="status">正在读取本书立项与大纲提示词状态…</p>';
 try{
  const [cat,tplData]=await Promise.all([
   authorFetchConceptionCatalog(true),
   authorJSON('/api/prompt-templates').catch(()=>({templates:[]}))
  ]);
  if(!alive())return;
  const templates=Array.isArray(tplData?.templates)?tplData.templates:[];
  const effectiveOf=action=>{
   const custom=templates.filter(t=>t.action===action&&!t.is_builtin).at(-1);
   const builtin=templates.find(t=>t.action===action&&t.is_builtin);
   return custom||builtin||{action,body:'',is_builtin:true};
  };
  const suites=Array.isArray(cat?.workshop_suites)?cat.workshop_suites:[];
  const activeSuiteId=cat?.active_suite_id||null;
  const activeSuite=suites.find(s=>s.id===activeSuiteId)||null;
  const savedConc=cat?.saved_prompts||{};
  const stageTpl=effectiveOf('planning.stage');
  const outlineTpl=effectiveOf('ai.task.outline');
  const brainstormTpl=effectiveOf('ai.task.brainstorm');
  const defaultPreset=(cat?.presets||AUTHOR_FALLBACK_CONCEPTION_PRESETS)[0];
  let activeTab='planning.stage';
  let expanded=false;
  let notice='';

  const renderBar=()=>{
   if(!alive())return;
   const locked=authorBlueprintLocked();
   const tabBodies={
    'planning.stage':{label:'分阶段大纲规划提示词（必须保留 {{stage_label}}）',val:stageTpl.body||''},
    'ai.task.outline':{label:'卷章推进大纲提示词（ai.task.outline）',val:outlineTpl.body||''},
    'ai.task.brainstorm':{label:'故事立项脑暴提示词（ai.task.brainstorm）',val:brainstormTpl.body||''},
    'conception.system':{label:'AI 故事立项工坊 · 总编系统提示词',val:savedConc.system_prompt||defaultPreset.system_prompt||''}
   };
   const cur=tabBodies[activeTab]||tabBodies['planning.stage'];
   host.innerHTML=`<div class="studio-bp-prompt-head">
    <div class="studio-bp-prompt-copy">
     <div class="studio-bp-prompt-title-row">
      <strong>⚡ 故事立项与大纲提示词控制台</strong>
      ${activeSuite
       ?`<span class="studio-bp-suite-pill is-active">✓ 当前大师套装：${esc(activeSuite.name)}</span>`
       :'<span class="studio-bp-suite-pill is-warn">⚠ 尚未启用大师提示词套装（正使用极简出厂默认）</span>'}
     </div>
     <small>切换大师提示词套装或直接编辑下方的立项/规划提示词，修改立即对「AI 故事立项工坊」和「分阶段规划」生效。</small>
    </div>
    <div class="studio-bp-prompt-actions">
     <select id="bpSuiteSelect" aria-label="快捷切换大师提示词套装" ${locked?'disabled':''}>
      <option value="">${activeSuite?'切换其他大师提示词套装…':'⚡ 一键启用大师创作提示词套装…'}</option>
      ${suites.map(s=>`<option value="${esc(s.id)}" ${s.id===activeSuiteId?'selected':''}>${esc(s.name)}（${esc(s.badge)}）</option>`).join('')}
     </select>
     <button type="button" class="ghost-btn" data-bp-toggle-editor ${locked?'disabled':''}>${expanded?'收起提示词编辑':'✏️ 查看/修改立项规划提示词'}</button>
     <button type="button" class="ghost-btn" data-bp-open-workshop ${locked?'disabled':''}>⚡ 完整提示词工坊</button>
    </div>
   </div>
   ${expanded?`<div class="studio-bp-prompt-editor">
    <div class="studio-conception-prompt-tabs" role="tablist">
     <button type="button" role="tab" class="studio-conception-tab" data-bp-ptab="planning.stage" aria-selected="${activeTab==='planning.stage'}">分阶段大纲提示词</button>
     <button type="button" role="tab" class="studio-conception-tab" data-bp-ptab="ai.task.outline" aria-selected="${activeTab==='ai.task.outline'}">卷章大纲提示词</button>
     <button type="button" role="tab" class="studio-conception-tab" data-bp-ptab="ai.task.brainstorm" aria-selected="${activeTab==='ai.task.brainstorm'}">立项脑暴提示词</button>
     <button type="button" role="tab" class="studio-conception-tab" data-bp-ptab="conception.system" aria-selected="${activeTab==='conception.system'}">立项工坊总编提示词</button>
    </div>
    <label class="studio-conception-editor-label">
     <span>${esc(cur.label)}</span>
     <textarea id="bpPromptTextarea" rows="5" spellcheck="false" ${locked?'disabled':''}>${esc(cur.val)}</textarea>
    </label>
    <div class="studio-bp-editor-foot">
     <span class="studio-bp-prompt-note" role="status">${esc(notice)}</span>
     <button type="button" class="primary-btn" data-bp-save-prompt ${locked?'disabled':''}>💾 保存本条提示词</button>
    </div>
   </div>`:(notice?`<p class="studio-bp-prompt-note" role="status">${esc(notice)}</p>`:'')}`;

   host.querySelector('#bpSuiteSelect')?.addEventListener('change',async e=>{
    const sid=e.target.value;
    if(!sid)return;
    try{
     await authorJSON('/api/studio/prompt-workshop/apply-suite',{method:'POST',body:JSON.stringify({suite_id:sid})});
     authorConceptionCatalogCache=null;
     toast('已启用大师提示词套装，立项、规划与正文续写立即生效！');
     void authorMountBlueprintPromptBar();
    }catch(err){notice=err.message||'切换套装失败';renderBar()}
   });
   host.querySelector('[data-bp-toggle-editor]')?.addEventListener('click',()=>{expanded=!expanded;notice='';renderBar()});
   host.querySelector('[data-bp-open-workshop]')?.addEventListener('click',()=>{view='prompts';render()});
   host.querySelectorAll('[data-bp-ptab]').forEach(btn=>btn.onclick=()=>{activeTab=btn.dataset.bpPtab;notice='';renderBar()});
   host.querySelector('[data-bp-save-prompt]')?.addEventListener('click',async()=>{
    const body=(host.querySelector('#bpPromptTextarea')?.value||'').trim();
    if(!body){notice='提示词正文不能为空';renderBar();return}
    try{
     if(activeTab==='conception.system'){
      await authorJSON('/api/studio/conception/save-prompt',{method:'POST',body:JSON.stringify({system_prompt:body})});
      savedConc.system_prompt=body;
      authorConceptionCatalogCache=null;
     }else if(activeTab==='planning.stage'){
      await authorJSON('/api/studio/conception/save-prompt',{method:'POST',body:JSON.stringify({planning_stage_prompt:body})});
      stageTpl.body=body;
     }else{
      const existingCustom=templates.filter(t=>t.action===activeTab&&!t.is_builtin).at(-1);
      if(existingCustom){
       await authorJSON(`/api/prompt-templates/${encodeURIComponent(existingCustom.id)}`,{method:'PUT',body:JSON.stringify({body})});
      }else{
       await authorJSON('/api/prompt-templates',{method:'POST',body:JSON.stringify({action:activeTab,name:`${activeTab==='ai.task.outline'?'大纲任务指令':'立项脑暴指令'} · 自定义`,body})});
      }
      if(activeTab==='ai.task.outline')outlineTpl.body=body;
      if(activeTab==='ai.task.brainstorm')brainstormTpl.body=body;
     }
     notice='已保存并立即生效！';
     toast('规划与立项提示词已保存生效');
     renderBar();
    }catch(err){
     notice=err.message||'保存失败';
     renderBar();
    }
   });
  };
  renderBar();
 }catch{}
}

actions.beginPlanning=()=>authorForm('新建分阶段规划',`<label>一句话故事<textarea id="planningPremise" maxlength="10000" required>${esc(authorBlueprint?.premise||state.project.summary||'')}</textarea></label>
 <div class="settings-fields"><label>卷数<input id="planningVolumes" type="number" min="1" max="10" value="2" required></label>
 <label>每卷章节<input id="planningChapters" type="number" min="1" max="20" value="2" required></label>
 <label>每章场景<input id="planningScenes" type="number" min="1" max="10" value="2" required></label></div>
 <details class="studio-conception-inline-prompt">
  <summary>⚡ 规划提示词设置（可选：一键启用大师套装或微调分阶段规划提示词）</summary>
  <label><span>同步启用大师规划提示词套装（不选则沿用当前生效模板）</span><select id="planningSuiteSelect"><option value="">沿用当前已生效提示词</option>${AUTHOR_MANUAL_SUITE_OPTIONS.filter(([id])=>id).map(([id,label])=>`<option value="${esc(id)}">${esc(label)}</option>`).join('')}</select></label>
  <label><span>自定义分阶段规划提示词（选填，必须保留 {{stage_label}} 占位符）</span><textarea id="planningStageCustomPrompt" rows="3" placeholder="留空沿用当前模板；如需覆盖请包含 {{stage_label}}，例如：只规划本阶段：{{stage_label}}。强化冲突密度与章末追读钩子…"></textarea></label>
 </details>`,async wrap=>{
 const owner=requestedProject;if(!await syncBackend())throw new Error('当前稿件需要先保存');
 if(authorBlueprintDirty&&!await authorSaveBlueprint())throw new Error('当前规划需要先保存');
 if(owner!==requestedProject)throw new Error('作品已经切换');
 const existing=authorPlanningRows.find(row=>row.status==='active');
 if(existing?.status==='active')throw new Error('请先停止当前规划，再开始新规划');
 const chosenSuite=wrap.querySelector('#planningSuiteSelect')?.value||'';
 const customStagePrompt=wrap.querySelector('#planningStageCustomPrompt')?.value.trim()||'';
 if(chosenSuite){
  await authorJSON('/api/studio/prompt-workshop/apply-suite',{method:'POST',headers:{'X-Moyu-Project':owner},body:JSON.stringify({suite_id:chosenSuite})});
 }
 if(customStagePrompt){
  await authorJSON('/api/studio/conception/save-prompt',{method:'POST',headers:{'X-Moyu-Project':owner},body:JSON.stringify({planning_stage_prompt:customStagePrompt})});
 }
 const initial={premise:wrap.querySelector('#planningPremise').value.trim(),genre:authorBlueprint?.genre||state.project.genre||'',
  audience:authorBlueprint?.audience||'',tone:authorBlueprint?.tone||'',contract:authorBlueprint?.contract||'',
  counts:{volumes:Number(wrap.querySelector('#planningVolumes').value),
   chapters_per_volume:Number(wrap.querySelector('#planningChapters').value),scenes_per_chapter:Number(wrap.querySelector('#planningScenes').value)}};
 const created=await authorJSON('/api/planning-workflows',{method:'POST',headers:{'X-Moyu-Project':owner},body:JSON.stringify({initial})});
 authorPlanningSelected=created.id;
 await authorLoadPlanning(owner);
 if(typeof authorMountBlueprintPromptBar==='function')void authorMountBlueprintPromptBar();
},'建立规划');
actions.openPlanning=id=>{authorPlanningSelected=id;view='blueprint';render()};

function authorRenderBlueprint(){
 const host=document.querySelector('#blueprintHost');
 if(!authorBlueprint)return;
 if(!host){
  if(view==='editor'&&typeof authorRefreshWorkbenchLibrary==='function')authorRefreshWorkbenchLibrary({keepScroll:true});
  return;
 }
 const b=authorBlueprint;host.innerHTML=`${authorBlueprintConflict?'<p class="form-error">另一处也修改了规划，当前草稿已保留。<button class="ghost-btn" data-blueprint-merge>核对并合并</button></p>':''}<div class="blueprint-fields">
 ${[['premise','一句话故事'],['genre','题材'],['audience','读者'],['tone','风格基调'],['contract','创作约定'],['outline','故事总纲']].map(([key,label])=>
 `<label>${label}${['genre','audience','tone'].includes(key)?`<input data-blueprint-field="${key}" value="${esc(b[key]||'')}">`:
 `<textarea data-blueprint-field="${key}">${esc(typeof b[key]==='string'?b[key]:JSON.stringify(b[key]||'',null,2))}</textarea>`}</label>`).join('')}</div>
 <div class="plan-volumes">${(b.volumes||[]).map((v,vi)=>`<section class="plan-volume" draggable="true" data-drag-volume="${vi}" data-volume-id="${safeId(v.id)}"><header><div class="studio-plan-heading-main"><span class="studio-drag-grip" title="按住拖拽调整分卷顺序" aria-hidden="true">⋮⋮</span><div><h3>${esc(v.title)}</h3><p>${esc(v.summary||'')}</p></div></div>
 <div class="plan-actions"><button class="ghost-btn" data-plan-move="volume" data-index="${vi}" data-direction="-1" title="上移卷" ${vi===0?'disabled':''}>↑</button>
 <button class="ghost-btn" data-plan-move="volume" data-index="${vi}" data-direction="1" title="下移卷" ${vi===b.volumes.length-1?'disabled':''}>↓</button>
 <button class="ghost-btn" data-volume-recap="${safeId(v.id)}" title="汇总本卷各章进展并写入分卷摘要">📜 滚动摘要</button>
 <button class="ghost-btn" data-volume-edit="${safeId(v.id)}">编辑卷</button><button class="ghost-btn" data-plan-add-chapter="${safeId(v.id)}">＋ 章节</button></div></header>
 ${(v.chapters||[]).map((c,ci)=>`<div class="plan-chapter" draggable="true" data-drag-chapter="${ci}" data-drag-volume-id="${safeId(v.id)}"><div class="plan-chapter-heading"><div class="studio-plan-heading-main"><span class="studio-drag-grip" title="按住拖拽调整章节顺序或跨卷移动" aria-hidden="true">⋮⋮</span><div><strong>${esc(c.title)}</strong><p>${esc(c.goal||'')}</p></div></div>
 <div class="plan-actions"><button class="ghost-btn" data-plan-move="chapter" data-volume="${safeId(v.id)}" data-index="${ci}" data-direction="-1" title="上移章节" ${ci===0?'disabled':''}>↑</button>
 <button class="ghost-btn" data-plan-move="chapter" data-volume="${safeId(v.id)}" data-index="${ci}" data-direction="1" title="下移章节" ${ci===v.chapters.length-1?'disabled':''}>↓</button>
 <button class="ghost-btn" data-plan-edit-chapter="${safeId(c.id)}" data-volume="${safeId(v.id)}">编辑</button><button class="ghost-btn" data-plan-add-scene="${safeId(c.id)}" data-volume="${safeId(v.id)}">＋ 场景</button></div></div>
 ${(c.scenes||[]).map((s,si)=>`<div class="plan-scene"><span>${si+1}</span><div><strong>${esc(s.title)}</strong><small>${esc(s.goal||'')} · ${esc(s.pov||c.pov||'')} · ${esc(s.location||'')}</small></div>
 <button class="ghost-btn" data-plan-edit-scene="${safeId(s.id)}" data-chapter="${safeId(c.id)}" data-volume="${safeId(v.id)}">编辑</button></div>`).join('')}</div>`).join('')}</section>`).join('')||'<div class="empty">还没有卷章规划。</div>'}</div>`;
 host.querySelectorAll('[data-blueprint-field]').forEach(input=>input.oninput=()=>{
  if(authorBlueprintLocked())return;
  authorBlueprint[input.dataset.blueprintField]=input.value;authorBlueprintChanged();
 });
 host.querySelectorAll('[data-volume-recap]').forEach(button=>button.onclick=()=>authorOpenVolumeRecapModal(button.dataset.volumeRecap));
 host.querySelectorAll('[data-volume-edit]').forEach(button=>button.onclick=()=>authorVolumeForm(authorBlueprint.volumes.find(v=>v.id===button.dataset.volumeEdit)));
 host.querySelectorAll('[data-plan-add-chapter]').forEach(button=>button.onclick=()=>authorPlannedChapterForm(button.dataset.planAddChapter));
 host.querySelectorAll('[data-plan-edit-chapter]').forEach(button=>button.onclick=()=>authorPlannedChapterForm(button.dataset.volume,button.dataset.planEditChapter));
 host.querySelectorAll('[data-plan-add-scene]').forEach(button=>button.onclick=()=>authorSceneForm(button.dataset.volume,button.dataset.planAddScene));
 host.querySelectorAll('[data-plan-edit-scene]').forEach(button=>button.onclick=()=>authorSceneForm(button.dataset.volume,button.dataset.chapter,button.dataset.planEditScene));
 host.querySelectorAll('[data-plan-move]').forEach(button=>button.onclick=async()=>{
  if(authorBlueprintLocked())return;
  const rows=button.dataset.planMove==='volume'?authorBlueprint.volumes:authorBlueprint.volumes.find(v=>v.id===button.dataset.volume)?.chapters;
  const i=Number(button.dataset.index),j=i+Number(button.dataset.direction);if(!rows||j<0||j>=rows.length)return;
  [rows[i],rows[j]]=[rows[j],rows[i]];authorBlueprintDirty=true;authorCacheBlueprint();if(await authorSaveBlueprint())authorRenderBlueprint();
 });
 host.querySelector('[data-blueprint-merge]')?.addEventListener('click',authorMergeBlueprint);
 document.querySelectorAll('#blueprintHost input,#blueprintHost textarea,#blueprintHost button,#studioBlueprintPromptBar select,#studioBlueprintPromptBar textarea,#studioBlueprintPromptBar button,[data-action="addVolume"],[data-action="materializePlan"],[data-action="saveBlueprint"],[data-action="beginPlanning"]').forEach(control=>{
  if(authorBlueprintLocked()){if(!authorBlueprintFrozen.has(control))authorBlueprintFrozen.set(control,control.disabled);control.disabled=true}
  else if(authorBlueprintFrozen.has(control)){control.disabled=authorBlueprintFrozen.get(control);authorBlueprintFrozen.delete(control)}
 });
 if(typeof authorBindBlueprintDrag==='function')authorBindBlueprintDrag(host);
}
function authorMergeBlueprint(){
 const pending=authorBlueprintConflict;if(!pending||authorBlueprintLocked())return;
 authorForm('核对规划修改',pending.conflicts.map((conflict,index)=>`<label>${esc(conflict.path)}<select data-blueprint-choice="${index}">
  <option value="local">保留本机草稿</option><option value="remote">使用另一处修改</option></select></label>
  <div class="plan-grid"><pre class="prompt-preview">${esc(JSON.stringify(conflict.local,null,2))}</pre><pre class="prompt-preview">${esc(JSON.stringify(conflict.remote,null,2))}</pre></div>`).join(''),async wrap=>{
  const choices={};wrap.querySelectorAll('[data-blueprint-choice]').forEach(select=>{
   const conflict=pending.conflicts[Number(select.dataset.blueprintChoice)];choices[conflict.path]=conflict[select.value];
  });
  const result=MoyuSync.merge(pending.base,authorBlueprint,pending.remote,choices);
  if(result.conflicts.length)throw new Error('规划仍有不同修改，请重新核对');
  authorBlueprint=result.value;authorBlueprintConflict=null;authorBlueprintDirty=true;authorCacheBlueprint();
  if(!await authorSaveBlueprint())throw new Error('合并规划尚未保存，草稿已保留');
  authorRenderBlueprint();
 },'保存合并规划');
}
async function authorSaveBlueprint(){
 if(!authorBlueprint||authorBlueprintLocked())return false;
 if(authorBlueprintConflict){authorCacheBlueprint();authorRenderBlueprint();return false}
 clearTimeout(authorBlueprintTimer);
 if(authorBlueprintPromise){
  const pending=authorBlueprintPromise,saved=await pending;
  if(authorBlueprintPromise===pending)authorBlueprintPromise=null;
  if(!saved)return false;if(authorBlueprintDirty)return authorSaveBlueprint();return true;
 }
 const sent=MoyuSync.copy(authorBlueprint);const owner=requestedProject;
 authorBlueprintPromise=(async()=>{
 try{
  const result=await durableOperation('/api/blueprint','PUT',{blueprint:sent,expected_version:authorBlueprintVersion});
  if(owner!==requestedProject)return false;
  authorBlueprint=MoyuSync.merge(sent,authorBlueprint,result.blueprint||sent).value;
  authorBlueprintVersion=result.version??authorBlueprintVersion;authorBlueprintBase=MoyuSync.copy(result.blueprint||sent);
  authorBlueprintDirty=!MoyuSync.equal(authorBlueprint,result.blueprint||sent);authorCacheBlueprint();
  toast('规划已经保存');return true;
 }catch(error){
  authorCacheBlueprint();
  if(owner===requestedProject)try{
   const remote=await authorJSON('/api/blueprint');
   if(owner===requestedProject&&remote.version!==authorBlueprintVersion)
    authorReceiveBlueprint(remote,{blueprint:authorBlueprint,base:authorBlueprintBase,version:authorBlueprintVersion});
  }catch{}
  toast(`规划未保存，草稿已保留：${error.message}`);return false;
 }
 })();
 const pending=authorBlueprintPromise;
 try{
  const saved=await pending;
  if(authorBlueprintPromise===pending)authorBlueprintPromise=null;
  if(saved&&authorBlueprintDirty)return authorSaveBlueprint();
  return saved;
 }finally{if(authorBlueprintPromise===pending)authorBlueprintPromise=null}
}
function authorVolumeForm(item){
 if(authorBlueprintLocked())return toast('正在采用完整规划，请稍候');
 if(!authorBlueprint)return toast('请等待规划读取完成');
 const x=item||{};authorForm(item?'编辑卷':'新增卷',`<label>卷名<input id="volumeTitle" value="${esc(x.title||'')}" maxlength="500" required></label><label>主要变化<textarea id="volumeSummary">${esc(x.summary||'')}</textarea></label>`,async w=>{
  if(authorBlueprintLocked())throw new Error('正在采用完整规划，请稍候');
  const current=authorBlueprint.volumes?.find(v=>v.id===x.id)||x;
  const v={...current,id:x.id||crypto.randomUUID(),title:w.querySelector('#volumeTitle').value.trim(),summary:w.querySelector('#volumeSummary').value,chapters:current.chapters||[]};
  if(!v.title)throw new Error('请填写卷名');
  authorBlueprint.volumes??=[];if(item)authorBlueprint.volumes[authorBlueprint.volumes.findIndex(row=>row.id===item.id)]=v;else authorBlueprint.volumes.push(v);
  authorBlueprintDirty=true;authorCacheBlueprint();if(!await authorSaveBlueprint())throw new Error('规划未保存，请保留当前页面再重试');authorRenderBlueprint();
 });
}
function authorPlannedChapterForm(volumeId,chapterId){
 if(authorBlueprintLocked())return toast('正在采用完整规划，请稍候');
 const v=authorBlueprint?.volumes?.find(v=>v.id===volumeId);if(!v)return;
 const x=v.chapters?.find(c=>c.id===chapterId)||{};
 authorForm(chapterId?'编辑章节规划':'新增章节规划',`<label>章节标题<input id="planChapterTitle" value="${esc(x.title||'')}" required></label>
 <label>本章目标<textarea id="planChapterGoal">${esc(x.goal||'')}</textarea></label><label>视角<input id="planChapterPov" value="${esc(x.pov||'')}"></label>
 <label>章节出口<textarea id="planChapterHook">${esc(x.hook||'')}</textarea></label>`,async w=>{
  if(authorBlueprintLocked())throw new Error('正在采用完整规划，请稍候');
  const volume=authorBlueprint.volumes?.find(v=>v.id===volumeId);if(!volume)throw new Error('卷已变化，请重新打开规划');
  const current=volume.chapters?.find(c=>c.id===chapterId)||x;
  const row={...current,id:x.id||crypto.randomUUID(),title:w.querySelector('#planChapterTitle').value.trim(),goal:w.querySelector('#planChapterGoal').value,pov:w.querySelector('#planChapterPov').value,hook:w.querySelector('#planChapterHook').value,scenes:current.scenes||[]};
  if(!row.title)throw new Error('请填写章节标题');
  volume.chapters??=[];if(chapterId)volume.chapters[volume.chapters.findIndex(c=>c.id===chapterId)]=row;else volume.chapters.push(row);
  authorBlueprintDirty=true;authorCacheBlueprint();if(!await authorSaveBlueprint())throw new Error('规划未保存，请保留当前页面再重试');authorRenderBlueprint();
 });
}
function authorSceneForm(volumeId,chapterId,sceneId){
 if(authorBlueprintLocked())return toast('正在采用完整规划，请稍候');
 const c=authorBlueprint?.volumes?.find(v=>v.id===volumeId)?.chapters?.find(c=>c.id===chapterId);if(!c)return;
 const x=c.scenes?.find(s=>s.id===sceneId)||{};
 authorForm(sceneId?'编辑场景':'新增场景',`<label>场景名<input id="planSceneTitle" value="${esc(x.title||'')}" required></label>
 <label>场景目标<textarea id="planSceneGoal">${esc(x.goal||'')}</textarea></label><label>地点<input id="planSceneLocation" value="${esc(x.location||'')}"></label>
 <label>视角<input id="planScenePov" value="${esc(x.pov||c.pov||'')}"></label>`,async w=>{
  if(authorBlueprintLocked())throw new Error('正在采用完整规划，请稍候');
  const currentChapter=authorBlueprint.volumes?.find(v=>v.id===volumeId)?.chapters?.find(c=>c.id===chapterId);
  if(!currentChapter)throw new Error('章节规划已变化，请重新打开');
  const current=currentChapter.scenes?.find(s=>s.id===sceneId)||x;
  const row={...current,id:x.id||crypto.randomUUID(),title:w.querySelector('#planSceneTitle').value.trim(),goal:w.querySelector('#planSceneGoal').value,location:w.querySelector('#planSceneLocation').value,pov:w.querySelector('#planScenePov').value};
  if(!row.title)throw new Error('请填写场景名');currentChapter.scenes??=[];if(sceneId)currentChapter.scenes[currentChapter.scenes.findIndex(s=>s.id===sceneId)]=row;else currentChapter.scenes.push(row);
  authorBlueprintDirty=true;authorCacheBlueprint();if(!await authorSaveBlueprint())throw new Error('规划未保存，请保留当前页面再重试');authorRenderBlueprint();
 });
}
actions.addVolume=()=>authorVolumeForm();
actions.saveBlueprint=authorSaveBlueprint;
actions.materializePlan=async()=>{
 if(!authorBlueprint||!await authorSaveBlueprint())return;
 try{await durableOperation('/api/blueprint/materialize','POST',{expected_version:authorBlueprintVersion});render();toast('卷章计划已接入正文目录')}
 catch(error){toast(`章节建立未完成：${error.message}`)}
};
actions.refreshTasks=()=>scheduleQueue(0);

function authorProbeIdentityStatus(probe){
 if(!probe)return '';
 if(['exact','mismatch','unreported'].includes(probe.identity_status))return probe.identity_status;
 if(probe.model_identity_match===true)return 'exact';
 if(probe.returned_model&&probe.model_identity_match===false)return 'mismatch';
 return probe.success===true&&!probe.returned_model?'unreported':'';
}

function authorProbeDescription(probe,model=''){
 if(!probe)return '';
 const requested=probe.requested_model||probe.model||model;
 const identity=requested?` · 请求 ${requested}${probe.returned_model?` · 回传 ${probe.returned_model}`:''}`:'';
 const time=probe.checked_at?` · ${probe.checked_at}`:'';
 if(probe.configuration_stale)return `本次检测已失效：检测期间设置发生变化，不能验证当前设置${identity}${time}`;
 if(authorProbeIdentityStatus(probe)==='mismatch')
  return `连接检测未通过：请求模型与服务回传名称不一致${identity}${time}。按服务回传名称重新选择并测试，或向服务商确认别名。`;
 if(probe.success&&authorProbeIdentityStatus(probe)==='unreported')
  return `连接可用，服务未回传模型名称，仅验证可调用${identity}${time}`;
 return probe.success?`最近默认模型实测成功（连接回复符合要求）${identity}${time}`:
  `最近连接检测未通过：${probe.error||'模型未返回符合要求的回复'}${identity}${time}`;
}

function authorBeginSettingsOperation(){
 ++aiStatusSeq;
 return ++authorSettingsSeq;
}

function authorRenderSettings(){
 const host=document.querySelector('#settingsHost');if(!host||!authorSettings)return;
 authorSettingsDispose?.();
 const s=authorSettings,owner=requestedProject,branch=state.branch_id||'main';
 const parameters=s.parameters||{},styles=s.styles||{},taskConnections=s.task_connections||{};
 const taskParameters=s.task_parameters||{},tasks=Object.entries(AI_TASK_NAMES),clearedTasks=new Set();
 let connections=Array.isArray(s.connections)?s.connections:[],legacy=!s.connection_workflow?
  (s.legacy||(s.base_url&&s.model?{base_url:s.base_url,model:s.model,api_key_configured:s.api_key_configured,
   api_protocol:s.api_protocol,output_token_parameter:s.output_token_parameter,include_usage:s.include_usage}:null)):null;
 let editingId=legacy?'legacy':'',sourceConnectionId='',editingKeyConfigured=!!legacy?.api_key_configured,editingBaseUrl=legacy?.base_url||'';
 let receipt=null,busy=false,disposed=false,deletionDialog=null,returnedModelCandidate='';
 let modelPicker=null;
 const frozenControls=new Map();
 const reasoningOptions=[['','服务默认'],['none','关闭（通用）'],['minimal','最少'],['low','较少'],['medium','适中'],
  ['high','较多'],['xhigh','充分'],['deepseek_disabled','关闭（DeepSeek）'],['deepseek_enabled','开启（DeepSeek）']];
 const reasoningValue=value=>value.thinking?.type?'deepseek_'+value.thinking.type:value.reasoning_effort||'';
 const reasoningSelect=(value,emptyLabel)=>reasoningOptions.map(([key,label])=>
  `<option value="${key}" ${reasoningValue(value)===key?'selected':''}>${key?label:emptyLabel}</option>`).join('');
 const aliases={chapter_analysis:'summary',semantic_review:'check'},aliasLabels={summary:'回顾',check:'检查'};
 const connectionIdentity=item=>authorProbeIdentityStatus(item.last_probe||item);
 const identityWarning='连接可用，服务未回传模型名称，仅验证可调用';
 const connectionOptions=(selected='',empty='沿用默认模型')=>{
  const verified=connections.filter(item=>item.verified===true);
  const unavailable=selected&&!verified.some(item=>item.id===selected);
  const previous=unavailable&&connections.find(item=>item.id===selected);
  return `<option value="">${esc(empty)}</option>`+
   (unavailable?`<option value="${esc(selected)}" selected disabled>${esc(previous?.name||previous?.model||'原模型连接')} · 连接失效，请重新测试或重新选择</option>`:'')+
   verified.map(item=>`<option value="${esc(item.id)}" ${selected===item.id?'selected':''}>${esc(item.name||item.model)} · ${esc(item.model)}${connectionIdentity(item)==='unreported'?' · 模型名称未回传':''}</option>`).join('');
 };
 host.innerHTML=`<section class="settings-connection-section" aria-labelledby="modelConnectionHeading">
 <div class="settings-section-heading"><h3 id="modelConnectionHeading">${authorIsHubConnectionsMode()?'模型连接':'模型配置'}</h3><div class="settings-library-tools"><span id="modelConnectionCount"></span>
 <button type="button" class="primary-btn" id="connectionAdd">新增模型</button></div></div>
 ${legacy?'<p class="settings-legacy-note">现有连接继续保留，完成测试登记后可选择用途。<button type="button" class="ghost-btn" id="connectionRegisterLegacy">登记现有模型</button></p>':''}
 <div id="modelConnectionList" class="settings-connection-list"></div>
 <dialog id="connectionDialog" class="settings-connection-dialog" aria-labelledby="connectionEditorHeading">
 <form id="modelConnectionForm" class="settings-connection-form" autocomplete="off">
 <div class="settings-connection-form-heading"><h4 id="connectionEditorHeading">新增模型</h4>
 <button type="button" class="ghost-btn" id="connectionReset">清空重填</button></div>
 <div class="settings-fields">
 <label class="field-wide">服务商<select id="connectionProvider">${MoyuModelPicker.providers.map(item=>`<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('')}</select></label>
 <label>服务地址<input id="connectionBaseUrl" type="url" required value="${esc(legacy?.base_url||'')}" placeholder="https://example.com/v1"></label>
 <label>访问密钥<input id="connectionKey" type="password" autocomplete="new-password" value="" placeholder="${legacy?.api_key_configured?'已保存密钥，留空继续使用':'本机免密模型可留空'}"></label>
 <label>接入方式<select id="connectionApiProtocol"><option value="chat_completions" ${legacy?.api_protocol==='chat_completions'||!legacy?.api_protocol?'selected':''}>通用兼容（Chat）</option>
 <option value="responses" ${legacy?.api_protocol==='responses'?'selected':''}>Responses</option>
 <option value="anthropic_messages" ${legacy?.api_protocol==='anthropic_messages'?'selected':''}>Anthropic 原生（Messages）</option></select></label>
 <div class="field-wide studio-anthropic-hint"><button type="button" class="ghost-btn" id="connectionAnthropicQuick">✨ 一键填入 Anthropic (Claude) 原生地址与协议</button><small>适合直连 Claude 官方接口或原生 /v1/messages 网关</small></div>
 <label>显示名称（可选）<input id="connectionName" maxlength="100" value="" placeholder="留空时使用模型名称"></label>
 <div class="moyu-model-field"><label for="connectionModel">模型名称</label><div class="moyu-model-row"><div class="moyu-model-combobox">
 <input id="connectionModel" maxlength="200" required value="${esc(legacy?.model||'')}" placeholder="搜索、选择或手动填写模型名称" autocomplete="off" spellcheck="false" aria-describedby="connectionModelListStatus">
 <button type="button" class="ghost-btn" id="connectionModelToggle" aria-label="显示模型列表">选择模型</button>
 <div id="connectionModelList" class="moyu-model-options" hidden></div></div>
 <button type="button" class="ghost-btn" id="connectionFetchModels">获取模型列表</button></div>
 <p id="connectionModelListStatus" class="moyu-model-status" role="status" hidden></p></div></div>
 <details class="settings-transport"><summary>兼容设置</summary><div class="settings-fields">
 <label>自定义请求路径<input id="connectionRequestPath" maxlength="2048" placeholder="留空使用标准路径，例如 /v1/chat/completions"></label>
 <label>模型清单路径<input id="connectionModelsPath" maxlength="2048" placeholder="留空使用标准路径，例如 /custom/models"></label>
 <label class="field-wide">请求标识<input id="connectionUserAgent" maxlength="256" placeholder="留空使用 Moyu/1"></label></div>
 <div class="settings-compatibility"><div class="settings-fields">
 <label>输出长度参数<select id="connectionOutputTokenParameter"><option value="max_tokens" ${legacy?.output_token_parameter!=='max_completion_tokens'?'selected':''}>常规（max_tokens）</option>
 <option value="max_completion_tokens" ${legacy?.output_token_parameter==='max_completion_tokens'?'selected':''}>兼容（max_completion_tokens）</option></select></label>
 <label class="settings-checkbox"><input id="connectionIncludeUsage" type="checkbox" ${legacy?.include_usage===true?'checked':''}>请求流式用量统计</label></div></div></details>
 <dl class="settings-endpoints"><div><dt>模型请求</dt><dd id="connectionRequestEndpoint">填写服务地址后显示</dd></div>
 <div><dt>模型清单</dt><dd id="connectionModelsEndpoint">填写服务地址后显示</dd></div></dl>
 <p id="connectionSourceStatus" class="settings-source-status" role="status" hidden></p>
 <p id="connectionProbeStatus" class="settings-connection-status" role="status">${legacy?'现有配置尚未登记；测试并保存后可分配用途。':'尚未测试连接。'}</p>
 <button class="ghost-btn settings-returned-model-action" type="button" id="connectionUseReturnedModel" aria-describedby="connectionProbeStatus" hidden>使用回传名称</button>
 <p class="form-error" role="alert"></p><div class="settings-actions">
 <button class="ghost-btn" type="button" id="connectionCancel">取消</button>
 <button class="ghost-btn" type="button" id="connectionProbe">测试连接（调用模型）</button>
 <button class="ghost-btn" type="submit" id="connectionSave" disabled>仅保存</button>
 <button class="primary-btn" type="submit" id="connectionSaveDefault" disabled>保存并用于写作</button></div></form></dialog></section>
 <form id="modelSettings" class="settings-form"><div class="settings-section-heading"><h3>写作与风格</h3></div>
 <p id="modelRoutingEmpty" class="settings-routing-empty"></p><div class="settings-fields">
 <label>默认模型<select id="modelDefault">${connectionOptions(s.default_connection_id,'暂不设置默认模型')}</select></label>
 <label>创作风格<input id="modelTone" value="${esc(styles.tone||'')}"></label>
 <label class="field-wide">写作要求<textarea id="modelStyleInstructions">${esc(styles.instructions||'')}</textarea></label>
 </div><details class="settings-more-parameters" id="modelAdvancedParameters"><summary>更多写作参数</summary><div class="settings-fields">
 <label>变化程度<input id="modelTemperature" type="number" min="0" max="2" step="any" value="${parameters.temperature??''}" placeholder="按用途默认"></label>
 <label>每次输出上限<input id="modelMaxTokens" type="number" min="1" max="128000" step="1" value="${parameters.max_tokens??3000}"></label>
 <label>模型思考程度<select id="modelReasoning">${reasoningSelect(parameters,'服务默认')}</select></label>
 <label>每日生成上限<input id="modelDailyLimit" type="number" min="0" max="100000" value="${s.daily_limit??50}"></label></div></details>
 <p id="modelProtocolWarning" class="settings-protocol-warning" role="status" hidden></p>
 <details class="settings-task-section" id="modelTaskSettings"><summary id="modelTaskHeading">高级：按 9 类细分任务单独微调参数（日常直接用下方「五角色分工」即可）</summary>
 <div class="settings-task-table" role="table" aria-label="用途模型与参数"><div class="settings-task-header" role="row">
 <span role="columnheader">用途</span><span role="columnheader">模型</span><span role="columnheader">变化程度</span>
 <span role="columnheader">输出上限</span><span role="columnheader">思考程度</span><span role="columnheader" aria-label="清除用途参数"></span></div>
 ${tasks.map(([key,label])=>{
  const override=taskParameters[key]||{};
  return `<div class="settings-task-row" data-task-row="${key}" role="row"><strong role="rowheader">${label}</strong>
  <div role="cell" data-column-label="模型"><select data-task-model="${key}" aria-label="${label}模型">${connectionOptions(taskConnections[key])}</select></div>
  <div role="cell" data-column-label="变化程度"><input data-task-parameter="temperature" type="number" min="0" max="2" step="any" aria-label="${label}变化程度" value="${esc(override.temperature??'')}" placeholder="沿用全局"></div>
  <div role="cell" data-column-label="输出上限"><input data-task-parameter="max_tokens" type="number" min="1" max="128000" step="1" aria-label="${label}输出上限" value="${esc(override.max_tokens??'')}" placeholder="沿用全局"></div>
  <div role="cell" data-column-label="思考程度"><select data-task-parameter="reasoning" aria-label="${label}思考程度">${reasoningSelect(override,'沿用全局')}</select></div>
  <div role="cell"><button type="button" class="icon-btn settings-task-clear" data-task-clear="${key}" title="清除${label}用途参数" aria-label="清除${label}用途参数"><span aria-hidden="true">↺</span></button></div></div>`;
 }).join('')}</div></details>
 <p id="modelProbeStatus" class="modal-help"></p>
 <p class="form-error" role="alert"></p><div class="settings-actions">
 <button class="primary-btn" type="submit">保存设置</button></div></form>`;
 const form=host.querySelector('#modelSettings'),connectionForm=host.querySelector('#modelConnectionForm');
 form.addEventListener('invalid',event=>{
  const details=event.target.closest('details');if(details)details.open=true;
 },true);
 const connectionDialog=host.querySelector('#connectionDialog');
 const connectionKey=connectionForm.querySelector('#connectionKey'),connectionStatus=connectionForm.querySelector('#connectionProbeStatus');
 const connectionSave=connectionForm.querySelector('#connectionSave');
 const connectionSaveDefault=connectionForm.querySelector('#connectionSaveDefault');
 const returnedModelButton=connectionForm.querySelector('#connectionUseReturnedModel');
 const fetchModelsButton=connectionForm.querySelector('#connectionFetchModels');
 const current=sequence=>!disposed&&owner===requestedProject&&branch===(state.branch_id||'main')&&
  sequence===authorSettingsSeq&&view==='settings'&&form.isConnected&&connectionForm.isConnected;
 authorSettingsDispose=()=>{
  disposed=true;receipt=null;connectionKey.value='';clearReturnedModel();modelPicker?.dispose();deletionDialog?.remove();
  if(connectionDialog.open)connectionDialog.close();
  authorSettingsDispose=null;
 };
 const draft=()=>{
  const value=id=>connectionForm.querySelector('#'+id).value.trim();
  return {id:editingId,source_connection_id:sourceConnectionId,provider:value('connectionProvider'),
   base_url:value('connectionBaseUrl'),model:value('connectionModel'),api_key:value('connectionKey'),
   api_protocol:value('connectionApiProtocol'),
   custom_request_path:value('connectionRequestPath'),models_path:value('connectionModelsPath'),user_agent:value('connectionUserAgent'),
   output_token_parameter:value('connectionOutputTokenParameter'),include_usage:connectionForm.querySelector('#connectionIncludeUsage').checked};
 };
 const discoverySnapshot=()=>{
  const submitted=draft(),body={base_url:submitted.base_url,api_protocol:submitted.api_protocol,
   provider:submitted.provider,custom_request_path:submitted.custom_request_path,models_path:submitted.models_path,user_agent:submitted.user_agent};
  const reusable=editingKeyConfigured&&MoyuModelPicker.sameService(submitted.base_url,editingBaseUrl);
  if(submitted.id)body.id=submitted.id;
  if(submitted.source_connection_id)body.source_connection_id=submitted.source_connection_id;
  if(submitted.api_key||!reusable)body.api_key=submitted.api_key;
  const result=MoyuModelPicker.connection(body,reusable);
  return editingKeyConfigured&&!reusable&&!submitted.api_key?
   {...result,ready:false,hint:'服务地址已变更，请重新填写该服务的密钥。'}:result;
 };
 modelPicker=MoyuModelPicker.mount({
  input:connectionForm.querySelector('#connectionModel'),list:connectionForm.querySelector('#connectionModelList'),
  toggle:connectionForm.querySelector('#connectionModelToggle'),refresh:fetchModelsButton,
  status:connectionForm.querySelector('#connectionModelListStatus'),snapshot:discoverySnapshot,
  current:()=>connectionDialog.open&&current(authorSettingsSeq),
  request:async(body,signal)=>{
   const response=await fetch('/api/ai/connections/models',{method:'POST',headers:{
    'Content-Type':'application/json','X-Moyu-Project':owner,'X-Moyu-Branch':branch},body:JSON.stringify(body),signal});
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(result.error||`服务暂时没有返回模型列表（${response.status}）`);
   return result;
  },
 });
 const updateConnectionProtocol=()=>{
  const proto=connectionForm.querySelector('#connectionApiProtocol').value;
  connectionForm.querySelector('.settings-compatibility').hidden=proto==='responses'||proto==='anthropic_messages';
  const endpoints=MoyuModelPicker.endpoints(draft());
  connectionForm.querySelector('#connectionRequestEndpoint').textContent=endpoints?.request||'请填写有效的服务地址与路径';
  connectionForm.querySelector('#connectionModelsEndpoint').textContent=endpoints?.models||'请填写有效的服务地址与路径';
 };
 const sameReceipt=()=>!!receipt&&receipt.tuple===JSON.stringify(draft());
 const updateSaveButton=()=>{
  connectionSave.disabled=busy||!sameReceipt();connectionSaveDefault.disabled=connectionSave.disabled;
 };
 const clearReturnedModel=()=>{returnedModelCandidate='';returnedModelButton.hidden=true};
 const invalidateProbe=event=>{
  if(['connectionBaseUrl','connectionKey','connectionApiProtocol','connectionRequestPath','connectionModelsPath','connectionUserAgent'].includes(event?.target?.id)){
   updateConnectionProtocol();modelPicker.changed();
  }
  clearReturnedModel();receipt=null;updateSaveButton();connectionForm.querySelector('.form-error').textContent='';
  connectionStatus.textContent='连接信息已修改，需要重新测试。';
  connectionStatus.dataset.state='untested';delete connectionStatus.dataset.identity;
 };
 const updateRoutingStatus=()=>{
  const active=connections.find(item=>item.id===authorSettings.default_connection_id&&item.verified===true);
  form.querySelector('#modelProbeStatus').textContent=active?`已保存的默认模型：${active.name||active.model} · ${active.model}（${connectionIdentity(active)==='unreported'?identityWarning:'已通过连接测试'}）`:
   authorSettings.default_connection_id?'已保存的默认模型连接失效，请重新测试或重新选择。':
   legacy?'现有配置继续生效，完成登记后可分配用途。':'尚未分配默认模型。';
 };
 const renderLibrary=()=>{
  host.querySelector('#modelConnectionCount').textContent=`${connections.filter(item=>item.verified===true).length} 个可用模型`;
  host.querySelector('#modelConnectionList').innerHTML=connections.length?connections.map(item=>{
   const uses=tasks.filter(([key])=>authorSettings.task_connections?.[key]===item.id).map(([,label])=>label);
   if(authorSettings.default_connection_id===item.id)uses.unshift('默认');
   const unreported=item.verified===true&&connectionIdentity(item)==='unreported';
   const provider=MoyuModelPicker.providers.find(provider=>provider.id===(item.provider||'openai_compatible'))?.label||'自定义兼容服务';
   const itemCaps=typeof MoyuStudioModelCapabilities!=='undefined'?MoyuStudioModelCapabilities.resolve(item.model,item.base_url,item.capabilities):null;
   const capPill=itemCaps?.known?`<span class="studio-cap-pill">${esc(itemCaps.contextLabel?`${itemCaps.contextLabel} 上下文`:'')}${itemCaps.contextLabel&&itemCaps.outputLabel?' · ':''}${esc(itemCaps.outputLabel?`${itemCaps.outputLabel} 最大输出`:'')}</span>`:'';
   return `<article class="settings-connection-row" data-model-connection="${esc(item.id)}"><div class="settings-connection-info">
   <strong>${esc(item.name||item.model)}<span class="settings-connection-state" data-verified="${item.verified===true}" data-identity="${unreported?'unreported':''}">${item.verified===true?(unreported?'连接可用，名称未核实':'已测试并保存'):'待重新验证'}</span>${capPill}</strong>
   <span>${esc(item.model)} · ${esc(provider)} · ${item.api_protocol==='responses'?'Responses':item.api_protocol==='anthropic_messages'?'Anthropic 原生':'Chat'}</span><small>${esc(item.base_url)}</small>${unreported?`<small class="settings-connection-identity-warning">${identityWarning}</small>`:''}${uses.length?`<small>已用于：${esc(uses.join('、'))}</small>`:''}</div>
   <div class="settings-connection-actions"><button type="button" class="ghost-btn" data-connection-edit="${esc(item.id)}" ${busy?'disabled':''}>编辑</button>
   <button type="button" class="ghost-btn" data-connection-copy="${esc(item.id)}" ${busy?'disabled':''}>添加同服务模型</button>
   <button type="button" class="ghost-btn" data-connection-delete="${esc(item.id)}" ${busy?'disabled':''}>删除</button></div></article>`;
  }).join(''):'<p class="settings-library-empty">还没有模型。新增连接，测试通过后即可开始写作。</p>';
  host.querySelectorAll('[data-connection-edit]').forEach(button=>button.onclick=()=>{
   if(busy)return;
   const item=connections.find(row=>row.id===button.dataset.connectionEdit);if(!item)return;
   openConnection(item.id,item);
  });
  host.querySelectorAll('[data-connection-copy]').forEach(button=>button.onclick=()=>{
   if(busy)return;
   const item=connections.find(row=>row.id===button.dataset.connectionCopy);if(!item)return;
   openConnection('',item,{source:item.id});
  });
  host.querySelectorAll('[data-connection-delete]').forEach(button=>button.onclick=()=>{
   if(busy||disposed)return;
   const item=connections.find(row=>row.id===button.dataset.connectionDelete);if(!item)return;
   deletionDialog=authorForm('删除模型连接',`<p class="modal-help">删除“${esc(item.name||item.model)}”的连接记录，作品内容继续保留。正在使用的连接不能删除。</p>
    <label class="confirmation-check"><input type="checkbox" required>确认删除这条模型连接</label>`,async()=>{
    const sequence=authorBeginSettingsOperation();
    if(!current(sequence))throw new Error('设置页面已更新，请重新打开设置');
    receipt=null;setBusy(true);
    try{
     const result=await durableOperation('/api/ai/connections/'+encodeURIComponent(item.id),'DELETE',{},()=>current(sequence));
     if(!current(sequence))return;
     updateLibrary(result.settings,connections.filter(row=>row.id!==item.id));
     if(editingId===item.id)fillConnection('',{});
     toast('模型连接已删除');
    }finally{setBusy(false)}
   },'删除连接');
  });
 };
 const refreshConnectionOptions=()=>{
  const verified=connections.some(item=>item.verified===true);
  for(const select of form.querySelectorAll('#modelDefault,[data-task-model]')){
   const selected=select.value;
   select.innerHTML=connectionOptions(selected,select.id==='modelDefault'?'暂不设置默认模型':'沿用默认模型');
   select.disabled=busy||(!verified&&!selected);
  }
  const empty=form.querySelector('#modelRoutingEmpty');empty.hidden=verified;
  empty.textContent=legacy?'现有模型尚未登记。先测试并保存连接，再选择默认模型。':
   connections.length?'现有模型连接均待重新验证，请重新测试或调整已有用途分配。':'模型库为空，暂无可分配的模型。';
  updateTaskHints();updateRoutingStatus();
 };
 const updateLibrary=(settings,fallback=connections)=>{
  if(settings)authorSettings=settings;
  connections=Array.isArray(settings?.connections)?settings.connections:fallback;
  if(settings)legacy=!settings.connection_workflow?(settings.legacy||(settings.base_url&&settings.model?
   {base_url:settings.base_url,model:settings.model,api_key_configured:settings.api_key_configured,
    api_protocol:settings.api_protocol,output_token_parameter:settings.output_token_parameter,include_usage:settings.include_usage}:null)):null;
  renderLibrary();refreshConnectionOptions();
 };
 const fillConnection=(id,item,{discover=true,source=''}={})=>{
  clearReturnedModel();editingId=id;sourceConnectionId=source;editingKeyConfigured=!!item.api_key_configured;editingBaseUrl=item.base_url||'';receipt=null;connectionKey.value='';
  connectionForm.querySelector('#connectionProvider').value=item.provider||'openai_compatible';
  connectionForm.querySelector('#connectionName').value=source?'':item.name||'';
  connectionForm.querySelector('#connectionBaseUrl').value=item.base_url||'';
  connectionForm.querySelector('#connectionModel').value=source?'':item.model||'';
  connectionForm.querySelector('#connectionApiProtocol').value=['responses','anthropic_messages'].includes(item.api_protocol)?item.api_protocol:'chat_completions';
  connectionForm.querySelector('#connectionRequestPath').value=item.custom_request_path||'';
  connectionForm.querySelector('#connectionModelsPath').value=item.models_path||'';
  connectionForm.querySelector('#connectionUserAgent').value=item.user_agent||'';
  connectionForm.querySelector('.settings-transport').open=!!(item.custom_request_path||item.models_path||item.user_agent);
  connectionForm.querySelector('#connectionOutputTokenParameter').value=
   item.output_token_parameter==='max_completion_tokens'?'max_completion_tokens':'max_tokens';
  connectionForm.querySelector('#connectionIncludeUsage').checked=item.include_usage===true;
  connectionKey.placeholder=editingKeyConfigured?'已保存密钥，留空继续使用':'本机免密模型可留空';
  connectionForm.querySelector('#connectionEditorHeading').textContent=source?'添加同服务模型':id==='legacy'?'登记现有模型':id?'编辑模型连接':'新增模型';
  const sourceStatus=connectionForm.querySelector('#connectionSourceStatus');
  sourceStatus.hidden=!source;
  sourceStatus.textContent=source?'沿用这条连接保存在本机的密钥，请选择另一个模型并重新测试。':'';
  connectionForm.querySelector('.form-error').textContent='';
  connectionStatus.textContent=id?'编辑后需要重新测试并保存。':'尚未测试连接。';
  connectionStatus.dataset.state='untested';delete connectionStatus.dataset.identity;updateSaveButton();
  updateConnectionProtocol();modelPicker.changed({suppress:!discover,reset:true});
 };
 const openConnection=(id,item,options={})=>{
  fillConnection(id,item,options);
  if(!connectionDialog.open)connectionDialog.showModal();
  modelPicker.setDisabled(false);modelPicker.changed();
  connectionForm.querySelector(options.source?'#connectionModel':'#connectionProvider').focus();
 };
 const closeConnection=()=>{
  if(busy)return;
  modelPicker.setDisabled(true,{clear:true});
  if(connectionDialog.open)connectionDialog.close();
  fillConnection('',{},{discover:false});
 };
 const setBusy=value=>{
  modelPicker.setDisabled(value);
  busy=value;host.setAttribute('aria-busy',String(value));
  if(value){
   for(const control of host.querySelectorAll('input,textarea,select,button')){
    if(!frozenControls.has(control))frozenControls.set(control,control.disabled);
    control.disabled=true;
   }
  }else{
   for(const [control,disabled] of frozenControls)control.disabled=disabled;
   frozenControls.clear();
   if(!disposed){renderLibrary();refreshConnectionOptions();updateSaveButton();modelPicker.setDisabled(!connectionDialog.open)}
  }
 };
 const setNumber=(target,name,value)=>{
  if(value.trim()==='')delete target[name];else target[name]=Number(value);
 };
 const setReasoning=(target,value)=>{
  delete target.thinking;delete target.reasoning_effort;
  if(value.startsWith('deepseek_'))target.thinking={type:value.slice('deepseek_'.length)};
  else if(value)target.reasoning_effort=value;
 };
 const rowParameters=row=>{
  const task=row.dataset.taskRow,next=clearedTasks.has(task)?{}:{...taskParameters[task]};
  for(const name of ['temperature','max_tokens'])setNumber(next,name,row.querySelector(`[data-task-parameter="${name}"]`).value);
  setReasoning(next,row.querySelector('[data-task-parameter="reasoning"]').value);return next;
 };
 const updateProtocolHints=()=>{
  const defaultId=form.querySelector('#modelDefault').value;
  const protocol=id=>(connections.find(item=>item.id===id)||(id?'':legacy))?.api_protocol||'chat_completions';
  const defaultResponses=protocol(defaultId)==='responses',warnings=[];
  const globalThinking=form.querySelector('#modelReasoning');
  const globalLength=form.querySelector('#modelMaxTokens');
  const markThinking=(control,responses,label,value=control.value)=>{
   for(const option of control.options)if(option.value.startsWith('deepseek_'))
    option.hidden=responses&&option.value!==control.value;
   const invalid=responses&&value.startsWith('deepseek_');
   control.setCustomValidity(invalid?'Responses 不支持 DeepSeek 专用思考设置，请选择通用思考程度。':'');
   if(invalid)warnings.push(`${label}仍使用 DeepSeek 专用思考设置，请调整后保存。`);
  };
  const markLength=(control,responses,label,effective=control.value)=>{
   control.min=responses?'16':'1';
   const invalid=responses&&effective!==''&&Number(effective)<16;
   control.setCustomValidity(invalid?'Responses 的有效输出上限至少为 16；请调整该用途或它沿用的设置。':'');
   if(invalid)warnings.push(`${label}的 Responses ${control.value?'':'沿用'}输出上限至少为 16。`);
  };
  markThinking(globalThinking,defaultResponses,'默认模型');
  markLength(globalLength,defaultResponses,'默认模型');
  for(const row of form.querySelectorAll('[data-task-row]')){
   const task=row.dataset.taskRow,alias=aliases[task];
   const assigned=row.querySelector('[data-task-model]').value;
   const inheritedId=alias?form.querySelector(`[data-task-model="${alias}"]`)?.value:'';
   const responses=protocol(assigned||inheritedId||defaultId)==='responses';
   const control=row.querySelector('[data-task-parameter="reasoning"]');
   const inheritsAlias=alias&&!Object.keys(rowParameters(row)).length;
   const aliasThinking=inheritsAlias?form.querySelector(`[data-task-row="${alias}"] [data-task-parameter="reasoning"]`)?.value:'';
   const aliasLength=inheritsAlias?form.querySelector(`[data-task-row="${alias}"] [data-task-parameter="max_tokens"]`)?.value:'';
   markThinking(control,responses,AI_TASK_NAMES[task],control.value||aliasThinking||globalThinking.value);
   const length=row.querySelector('[data-task-parameter="max_tokens"]');
   markLength(length,responses,AI_TASK_NAMES[task],length.value||aliasLength||globalLength.value);
  }
  const warning=form.querySelector('#modelProtocolWarning');
  warning.hidden=!warnings.length;warning.textContent=warnings.join(' ');
 };
 const updateTaskHints=()=>{
  const rows=[...form.querySelectorAll('[data-task-row]')];
  const overrides=Object.fromEntries(rows.map(row=>[row.dataset.taskRow,rowParameters(row)]));
  for(const row of rows){
   const task=row.dataset.taskRow,alias=aliases[task];
   const inherited=alias&&!Object.keys(overrides[task]).length&&Object.keys(overrides[alias]).length;
   const hint=inherited?'沿用'+aliasLabels[alias]:'沿用全局';
   const title=alias?`未单设时沿用${AI_TASK_NAMES[alias]}用途；单设后空项沿用全局`:'留空沿用全局设置';
   row.querySelectorAll('[data-task-parameter]').forEach(control=>{
    control.title=title;
    if(control.tagName==='SELECT')control.options[0].textContent=hint;else control.placeholder=hint;
   });
   if(alias)row.querySelector('[data-task-model]').options[0].textContent=
    form.querySelector(`[data-task-model="${alias}"]`).value?'沿用'+aliasLabels[alias]+'模型':'沿用默认模型';
  }
  updateProtocolHints();
 };
 form.querySelectorAll('[data-task-clear]').forEach(button=>button.onclick=()=>{
  const row=button.closest('[data-task-row]');clearedTasks.add(button.dataset.taskClear);
  row.querySelectorAll('[data-task-parameter]').forEach(control=>control.value='');
  updateTaskHints();
 });
 form.querySelectorAll('[data-task-parameter],[data-task-model],#modelDefault,#modelReasoning,#modelMaxTokens').forEach(control=>{
  control.addEventListener('input',updateTaskHints);control.addEventListener('change',updateTaskHints);
 });
 form.querySelector('#modelDefault')?.addEventListener('change',()=>{
  const picked=connections.find(item=>item.id===form.querySelector('#modelDefault').value);
  if(!picked||typeof MoyuStudioModelCapabilities==='undefined')return;
  const caps=MoyuStudioModelCapabilities.resolve(picked.model,picked.base_url,picked.capabilities);
  const maxInput=form.querySelector('#modelMaxTokens');
  if(caps.known&&caps.maxOutputTokens&&maxInput&&Number(maxInput.value||3000)<=4096){
   maxInput.value=String(caps.maxOutputTokens);
   updateTaskHints();
   toast(`已根据 ${picked.model} 最大能力（${caps.contextLabel||'长'}上下文）自动填入 ${caps.maxOutputTokens.toLocaleString()} 输出上限`);
  }
 });
 const payload=()=>{
  const value=id=>form.querySelector('#'+id).value;
  const nextConnections={};form.querySelectorAll('[data-task-model]').forEach(select=>{
   if(select.value)nextConnections[select.dataset.taskModel]=select.value;
  });
  const nextTaskParameters={...taskParameters};
  form.querySelectorAll('[data-task-row]').forEach(row=>{
   const task=row.dataset.taskRow,next=rowParameters(row);
   if(Object.keys(next).length)nextTaskParameters[task]=next;else delete nextTaskParameters[task];
  });
  const result={default_connection_id:value('modelDefault'),task_connections:nextConnections,
   styles:{tone:value('modelTone'),instructions:value('modelStyleInstructions')},
   parameters:{...parameters},task_parameters:nextTaskParameters,daily_limit:Number(value('modelDailyLimit'))};
  setNumber(result.parameters,'temperature',value('modelTemperature'));
  setNumber(result.parameters,'max_tokens',value('modelMaxTokens'));
  setReasoning(result.parameters,value('modelReasoning'));return result;
 };
 const saveSettings=async sequence=>{
  if(!current(sequence))
   throw new Error('设置页面已更新，请重新打开设置');
  const result=await durableOperation('/api/ai/settings','PUT',payload(),
   ()=>current(sequence));
  if(!current(sequence))
   throw new Error('设置页面已更新，请重新打开设置');
  authorSettings=result.settings||result;
  await loadAIStatus();
  if(!current(sequence))
   throw new Error('设置页面已更新，请重新打开设置');
  window.dispatchEvent(new CustomEvent('moyu:main-settings-changed',
   {detail:{projectId:owner,branchId:state.branch_id||'main'}}));
  return result;
 };
 form.onsubmit=async e=>{
  e.preventDefault();if(busy)return;
  if(legacy&&!connections.some(item=>item.verified===true&&item.id===form.querySelector('#modelDefault').value)){
   form.querySelector('.form-error').textContent='请先测试并保存现有模型，再选择默认模型；当前使用的配置仍然保留。';return;
  }
  const sequence=authorBeginSettingsOperation();receipt=null;setBusy(true);
  try{await saveSettings(sequence);try{localStorage.setItem(`moyu:auto-cap-synced:${owner}:${authorSettings?.default_connection_id||authorSettings?.model||''}`,'manual')}catch{}toast('模型与风格设置已经保存');authorRenderSettings()}
  catch(error){if(current(sequence))form.querySelector('.form-error').textContent=error.message}
  finally{setBusy(false)}
 };
 host.querySelector('#connectionAdd').onclick=()=>{if(!busy)openConnection('',{})};
 host.querySelector('#connectionRegisterLegacy')?.addEventListener('click',()=>{if(!busy&&legacy)openConnection('legacy',legacy)});
 connectionForm.querySelector('#connectionCancel').onclick=closeConnection;
 connectionDialog.addEventListener('cancel',event=>{event.preventDefault();closeConnection()});
 connectionForm.querySelector('#connectionReset').onclick=()=>{if(!busy)fillConnection('',{})};
 connectionForm.querySelector('#connectionAnthropicQuick')?.addEventListener('click',()=>{
  connectionForm.querySelector('#connectionProvider').value='openai_compatible';
  connectionForm.querySelector('#connectionBaseUrl').value='https://api.anthropic.com/v1';
  connectionForm.querySelector('#connectionApiProtocol').value='anthropic_messages';
  if(!connectionForm.querySelector('#connectionModel').value.trim())connectionForm.querySelector('#connectionModel').value='claude-sonnet-4-5';
  invalidateProbe();updateConnectionProtocol();modelPicker.changed({reset:true});
  toast('已切换为 Anthropic 原生协议，请填写密钥并测试连接');
 });
 connectionForm.querySelector('#connectionProvider').addEventListener('change',()=>{
  const provider=MoyuModelPicker.providers.find(item=>item.id===connectionForm.querySelector('#connectionProvider').value);
  if(!provider)return;
  connectionKey.value='';editingKeyConfigured=false;editingBaseUrl='';sourceConnectionId='';
  connectionKey.placeholder='本机免密模型可留空';
  connectionForm.querySelector('#connectionSourceStatus').hidden=true;
  connectionForm.querySelector('#connectionBaseUrl').value=provider.base_url;
  connectionForm.querySelector('#connectionModel').value='';
  for(const id of ['connectionRequestPath','connectionModelsPath','connectionUserAgent'])connectionForm.querySelector('#'+id).value='';
  connectionForm.querySelector('#connectionApiProtocol').value='chat_completions';
  invalidateProbe();updateConnectionProtocol();modelPicker.changed({reset:true});
 });
 connectionForm.querySelectorAll('#connectionBaseUrl,#connectionModel,#connectionKey,#connectionApiProtocol,#connectionOutputTokenParameter,#connectionIncludeUsage,#connectionRequestPath,#connectionModelsPath,#connectionUserAgent').forEach(input=>{
  input.addEventListener('input',invalidateProbe);input.addEventListener('change',invalidateProbe);
 });
 connectionForm.querySelectorAll('#connectionBaseUrl,#connectionKey,#connectionApiProtocol,#connectionRequestPath,#connectionModelsPath,#connectionUserAgent').forEach(input=>{
  input.addEventListener('blur',()=>modelPicker.changed({immediate:true}));
 });
 connectionForm.querySelector('#connectionName').addEventListener('input',updateSaveButton);
 returnedModelButton.onclick=()=>{
  if(busy||disposed||!current(authorSettingsSeq)||!returnedModelCandidate)return;
  const model=returnedModelCandidate;
  connectionForm.querySelector('#connectionModel').value=model;
  invalidateProbe();
  connectionStatus.textContent=`已填入服务回传名称 ${model}，请点击“测试连接”重新验证。`;
  connectionForm.querySelector('#connectionModel').focus();
 };
 connectionForm.querySelector('#connectionProbe').onclick=async()=>{
  if(busy||!connectionForm.reportValidity())return;
  const submitted=draft(),tuple=JSON.stringify(submitted);
  const sequence=authorBeginSettingsOperation();clearReturnedModel();receipt=null;setBusy(true);
  connectionForm.querySelector('.form-error').textContent='';connectionStatus.textContent='正在测试模型真实响应…';
  connectionStatus.dataset.state='testing';delete connectionStatus.dataset.identity;
  try{
   if(!submitted.model)throw new Error('请填写模型名称');
   const snapshot=discoverySnapshot();if(!snapshot.valid)throw new Error(snapshot.hint);
   if(editingKeyConfigured&&!submitted.api_key&&!MoyuModelPicker.sameService(submitted.base_url,editingBaseUrl))
    throw new Error('服务地址已变更，请重新填写该服务的密钥后测试。');
   if(!['http:','https:'].includes(new URL(submitted.base_url).protocol))throw new Error('服务地址需要以 http:// 或 https:// 开头');
   const body={name:connectionForm.querySelector('#connectionName').value.trim(),base_url:submitted.base_url,model:submitted.model,
    provider:submitted.provider,api_protocol:submitted.api_protocol,
    custom_request_path:submitted.custom_request_path,models_path:submitted.models_path,user_agent:submitted.user_agent,
    output_token_parameter:submitted.output_token_parameter,include_usage:submitted.include_usage};
   if(submitted.id)body.id=submitted.id;if(submitted.api_key||!editingKeyConfigured)body.api_key=submitted.api_key;
   if(submitted.source_connection_id)body.source_connection_id=submitted.source_connection_id;
   const result=await durableOperation('/api/ai/connections/probe','POST',body,()=>current(sequence));
   if(!current(sequence)||tuple!==JSON.stringify(draft()))return;
   if(result.probe?.success===true&&typeof result.verification_token==='string'&&result.verification_token){
    receipt={token:result.verification_token,tuple,probe:result.probe};
    const identity=authorProbeIdentityStatus(result.probe);
    connectionStatus.textContent=identity==='unreported'?`${identityWarning}；保存后可分配用途。`:'连接测试成功，保存后可分配用途。';
    connectionStatus.dataset.state='success';connectionStatus.dataset.identity=identity;
   }else{
    connectionStatus.textContent=authorProbeDescription(result.probe,submitted.model)||'连接测试未通过，请检查地址、模型名称和密钥。';
    connectionStatus.dataset.state='failed';
    const returned=result.probe?.returned_model;
    if(authorProbeIdentityStatus(result.probe)==='mismatch'&&typeof returned==='string'&&returned.trim()&&
     returned.length<=200&&!/[\x00-\x1f\x7f]/.test(returned)){
     returnedModelCandidate=returned.trim();returnedModelButton.hidden=false;
    }
   }
  }catch(error){if(current(sequence)){connectionStatus.textContent=`连接测试未完成：${error.message}`;connectionStatus.dataset.state='failed'}}
  finally{setBusy(false)}
 };
 connectionForm.onsubmit=async event=>{
  event.preventDefault();if(busy||!connectionForm.reportValidity())return;
  if(!sameReceipt()){
   receipt=null;updateSaveButton();connectionForm.querySelector('.form-error').textContent='请先成功测试当前连接，再保存模型。';return;
  }
  const approved=receipt,name=connectionForm.querySelector('#connectionName').value.trim();
  const useAsDefault=event.submitter===connectionSaveDefault;
  const sequence=authorBeginSettingsOperation();setBusy(true);connectionForm.querySelector('.form-error').textContent='';
  try{
   const result=await durableOperation('/api/ai/connections','POST',{verification_token:approved.token,name,use_as_default:useAsDefault},()=>current(sequence));
   if(!current(sequence))return;
   receipt=null;connectionKey.value='';
   const updated=result.connection;
   updateLibrary(result.settings,updated?[...connections.filter(item=>item.id!==updated.id),updated]:connections);
   if(useAsDefault&&updated){
    form.querySelector('#modelDefault').value=updated.id;
    const savedMax=result.settings?.parameters?.max_tokens;
    const maxInput=form.querySelector('#modelMaxTokens');
    if(savedMax&&maxInput)maxInput.value=String(savedMax);
    updateTaskHints();updateRoutingStatus();
    if(typeof authorMountSettingsEnhancements==='function')authorMountSettingsEnhancements();
   }
   if(updated)fillConnection(updated.id,updated,{discover:false});
   const identity=authorProbeIdentityStatus(updated?.last_probe||approved.probe);
   connectionStatus.textContent=identity==='unreported'?`模型已保存；${identityWarning}。`:'模型已测试并保存，可在下方选择用途。';
   connectionStatus.dataset.state='saved';connectionStatus.dataset.identity=identity;
   if(connectionDialog.open)connectionDialog.close();
   modelPicker.setDisabled(true,{clear:true});
   await loadAIStatus();if(!current(sequence))return;
   window.dispatchEvent(new CustomEvent('moyu:main-settings-changed',{detail:{projectId:owner,branchId:branch}}));
   toast(useAsDefault?'模型已保存，已设为默认写作模型':'模型已保存到模型库');
  }catch(error){if(current(sequence)){
   receipt=null;connectionForm.querySelector('.form-error').textContent=`模型未保存：${error.message}；请重新测试后重试。`;
   connectionStatus.textContent='保存未完成，请重新测试当前连接。';connectionStatus.dataset.state='failed';
  }}
  finally{setBusy(false)}
 };
 renderLibrary();refreshConnectionOptions();updateSaveButton();updateConnectionProtocol();modelPicker.setDisabled(true);
 if(typeof authorMountSettingsEnhancements==='function')authorMountSettingsEnhancements();
}

function authorRenderBackups(){
 const host=document.querySelector('#backupList');if(!host)return;
 host.innerHTML=authorBackups.map(b=>`<article class="backup-row"><div><strong>${esc(b.name||b.id)}</strong><p>${esc(b.created_at||'')} · ${Number(b.size_bytes||b.bytes||0).toLocaleString()} 字节</p>
 <small>${esc(b.verified===false?'未通过校验':'校验可用')} · ${esc(b.project_title||state.project.title)}</small></div>
 <div class="backup-actions"><button class="ghost-btn" data-backup-download="${safeId(b.id)}">下载</button>
 <button class="ghost-btn" data-backup-restore="${safeId(b.id)}">恢复预览</button></div></article>`).join('')||'<div class="empty">还没有完整备份。</div>';
 host.querySelectorAll('[data-backup-download]').forEach(button=>button.onclick=async()=>{
  try{const response=await fetch(`/api/backups/${encodeURIComponent(button.dataset.backupDownload)}/download`);if(!response.ok)throw new Error('备份下载失败');const blob=await response.blob();authorDownloadBlob(`${button.dataset.backupDownload}.zip`,blob)}
  catch(error){toast(error.message)}
 });
 host.querySelectorAll('[data-backup-restore]').forEach(button=>button.onclick=()=>authorRestoreBackup(button.dataset.backupRestore));
}
function authorDownloadBlob(name,blob){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}
actions.createBackup=async()=>{
 try{await durableOperation('/api/backups','POST',{});await authorLoadPage();toast('完整备份已经创建并校验')}
 catch(error){toast(`备份未创建：${error.message}`)}
};
function authorRestoreBackup(id){
 const b=authorBackups.find(b=>b.id===id);
 let restoredProject=null;
 authorForm('从备份恢复作品',`<p class="modal-help">将用 ${esc(b?.created_at||'所选时间')} 的完整备份建立一份独立作品。当前作品和历史继续保留。</p>
 <label class="confirmation-check"><input id="restoreConfirm" type="checkbox" required>我确认建立恢复副本</label>`,async w=>{
  if(!w.querySelector('#restoreConfirm').checked)throw new Error('请先确认恢复');
  if(!restoredProject){
   try{
    await durableOperation(`/api/backups/${encodeURIComponent(id)}/restore`,'POST',{confirm:true},null,result=>{
     restoredProject=result.project;authorProjects.push(restoredProject);
    });
   }catch(error){if(!restoredProject)throw error}
  }
  if(!await authorSwitchProject(restoredProject.id)){
   w.querySelector('[type="submit"]').textContent='重新打开副本';
   throw new Error('恢复副本已建立，但暂时无法打开。请重新打开这份副本，原作品继续保留。');
  }
  toast('恢复副本已打开，原作品继续保留');
 },'建立恢复副本');
}
function authorPortableScope(){
 return {project_id:requestedProject||state.project?.id||'default-project',
  branch_id:state.branch_id||state.project?.branch_id||'main'};
}
function authorPortableScopeKey(scope=authorPortableScope()){
 return JSON.stringify([scope.project_id,scope.branch_id]);
}
function authorPortableHeaders(scope){
 return {'X-Moyu-Project':scope.project_id,'X-Moyu-Branch':scope.branch_id};
}
function authorPortableUnconfirmed(){
 let stored=[];try{stored=JSON.parse(storage.get(authorPortableUnconfirmedKey)||'[]')}catch{}
 const entries=new Map();
 for(const entry of [...(Array.isArray(stored)?stored:[]),...authorPortableUnconfirmedMemory.values()]){
  if(typeof entry?.preview_id==='string'&&/^restore_preview_[a-f0-9]{32}$/.test(entry.preview_id)&&
   typeof entry.scope?.project_id==='string'&&typeof entry.scope?.branch_id==='string')
   entries.set(entry.preview_id,{preview_id:entry.preview_id,scope:{project_id:entry.scope.project_id,
    branch_id:entry.scope.branch_id},expires_at:typeof entry.expires_at==='string'?entry.expires_at:null});
 }
 return [...entries.values()];
}
function authorWritePortableUnconfirmed(entries){
 if(!storage.set(authorPortableUnconfirmedKey,JSON.stringify(entries)))
  throw new Error('浏览器暂时无法保留备份校验身份，请稍后重试，ZIP 仍保留在电脑上。');
}
function authorRememberPortableUnconfirmed(preview,scope){
 const entry={preview_id:preview.preview_id,scope:{...scope},expires_at:preview.expires_at||null};
 authorPortableUnconfirmedMemory.set(entry.preview_id,entry);
 authorWritePortableUnconfirmed(authorPortableUnconfirmed());
 authorPortableUnconfirmedMemory.delete(entry.preview_id);
}
function authorForgetPortableUnconfirmed(token){
 authorPortableUnconfirmedMemory.delete(token);
 authorWritePortableUnconfirmed(authorPortableUnconfirmed().filter(entry=>entry.preview_id!==token));
}
function authorCancelPortable(preview,scope){
 if(!preview?.preview_id)return Promise.resolve();
 const token=preview.preview_id;
 if(authorPortableCanceling.has(token))return authorPortableCanceling.get(token);
 try{authorRememberPortableUnconfirmed(preview,scope)}catch{}
 const cancel=authorJSON('/api/backups/import/cancel',{method:'POST',headers:authorPortableHeaders(scope),
  body:JSON.stringify({preview_id:token})}).then(()=>{
   authorForgetPortableUnconfirmed(token);authorRenderPortablePending();
  }).finally(()=>authorPortableCanceling.delete(token));
 authorPortableCanceling.set(token,cancel);return cancel;
}
function authorAbandonedPortablePreviews(){
 const pending=authorPortablePending()?.request.preview_id;
 const active=authorPortableDialog?.preview?.preview_id;
 return authorPortableUnconfirmed().filter(entry=>entry.preview_id!==pending&&entry.preview_id!==active);
}
function authorReleasePortablePreviews(){
 if(authorPortableReleasePromise)return authorPortableReleasePromise;
 const release=(async()=>{
  while(true){
   const entries=authorAbandonedPortablePreviews();if(!entries.length)return;
   for(const entry of entries)await authorCancelPortable(entry,entry.scope);
  }
 })();
 authorPortableReleasePromise=release.finally(()=>{authorPortableReleasePromise=null});
 return authorPortableReleasePromise;
}
function authorInvalidatePortablePreview(){
 ++authorPortableSeq;
 const dialog=authorPortableDialog;authorPortableDialog=null;
 if(dialog){
  if(!dialog.request)authorCancelPortable(dialog.preview,dialog.scope).catch(()=>authorRenderPortablePending());
  dialog.wrap.remove();
 }
}
function authorSyncPortableScope(){
 const key=authorPortableScopeKey();
 if(authorPortableObservedScope!==key){
  authorPortableObservedScope=key;authorInvalidatePortablePreview();
 }
}
function authorPortablePending(){
 try{
  const pending=JSON.parse(storage.get(authorPortablePendingKey)||'null');
  if(pending?.scope&&pending?.request?.preview_id&&pending.request.archive_sha256&&
   typeof pending.request.title==='string')return pending;
 }catch{}
 return null;
}
function authorSavePortablePending(dialog){
 const pending={scope:dialog.receiptScope||dialog.scope,request:dialog.request,filename:dialog.filename,project:dialog.project||null};
 if(!storage.set(authorPortablePendingKey,JSON.stringify(pending)))
  throw new Error('浏览器暂时无法保存恢复身份，请稍后重试，文件仍保留在电脑上。');
}
function authorRenderPortablePending(){
 const host=document.querySelector('#portableRestorePending');if(!host)return;
 const pending=authorPortablePending();
 if(!pending){
  if(!authorAbandonedPortablePreviews().length){host.innerHTML='';return}
  host.innerHTML='<section class="portable-recovery"><strong>上次校验的备份预览仍保留</strong><p>释放旧预览后，可以重新选择完整备份。原作品继续保留。</p><p class="form-error" role="alert"></p><button type="button" class="ghost-btn" data-portable-release>释放旧预览</button></section>';
  const button=host.querySelector('[data-portable-release]');
  button.onclick=async()=>{
   button.disabled=true;
   try{await authorReleasePortablePreviews();authorRenderPortablePending()}
   catch(error){
    if(button.isConnected){host.querySelector('.form-error').textContent=error.message;button.disabled=false}
   }
  };
  return;
 }
 const same=Boolean(pending.project)||authorPortableScopeKey(pending.scope)===authorPortableScopeKey();
 host.innerHTML=`<section class="portable-recovery"><strong>${pending.project?'恢复副本已建立':'上次恢复的保存结果尚待确认'}</strong>
  <p>${esc(pending.request.title)}</p><button type="button" class="ghost-btn" data-portable-resume>
  ${same?(pending.project?'重新打开副本':'确认上次恢复结果'):'回到原作品确认恢复'}</button></section>`;
 host.querySelector('[data-portable-resume]').onclick=async()=>{
  if(!same){
   if(!await authorSwitchProject(pending.scope.project_id))return;
   if(authorPortableScopeKey(pending.scope)!==authorPortableScopeKey())return toast('请回到原作品的相同版本确认恢复');
  }
  authorPortablePreview(pending.filename,null,pending);
 };
}
actions.importBackup=async()=>{
 const pending=authorPortablePending();
 if(pending)return authorPortablePreview(pending.filename,null,pending);
 authorInvalidatePortablePreview();
 try{
  await authorReleasePortablePreviews();
  authorWritePortableUnconfirmed(authorPortableUnconfirmed());
  document.querySelector('#backupFileInput').click();
 }catch(error){authorRenderPortablePending();toast(`旧预览尚未释放：${error.message}`)}
};
document.querySelector('#backupFileInput').onchange=async event=>{
 const file=event.target.files?.[0];event.target.value='';if(!file)return;
 const pending=authorPortablePending();
 if(pending)return authorPortablePreview(pending.filename,null,pending);
 authorSyncPortableScope();authorInvalidatePortablePreview();
 const sequence=authorPortableSeq,scope=authorPortableScope();
 const current=()=>sequence===authorPortableSeq&&authorPortableScopeKey(scope)===authorPortableScopeKey();
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.portablePreview='1';
 wrap.innerHTML='<div class="modal portable-restore-modal"><h3>校验完整备份</h3><p class="modal-help portable-filename"></p><p role="status">正在读取并校验 ZIP…</p><p class="form-error" role="alert"></p><div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button></div></div>';
 wrap.querySelector('.portable-filename').textContent=file.name;document.body.append(wrap);
 authorPortableDialog={wrap,scope,filename:file.name};
 wrap.querySelector('[data-close]').onclick=authorInvalidatePortablePreview;
 let preview,requestPreview;
 try{
  if(!backendOnline)throw new Error('请先恢复连接，再校验完整备份');
  if(file.size>32*1024*1024)throw new Error('完整备份 ZIP 超过支持大小，最多 32 MiB');
  await authorReleasePortablePreviews();if(!current())return;
  authorWritePortableUnconfirmed(authorPortableUnconfirmed());
  const data_base64=bytesToBase64(new Uint8Array(await file.arrayBuffer()));if(!current())return;
  requestPreview={preview_id:'restore_preview_'+crypto.randomUUID().replace(/-/g,''),
   expires_at:new Date(Date.now()+30*60*1000).toISOString()};
  authorRememberPortableUnconfirmed(requestPreview,scope);
  authorPortableDialog.preview=requestPreview;
  preview=await authorJSON('/api/backups/import/preview',{method:'POST',headers:authorPortableHeaders(scope),
   body:JSON.stringify({filename:file.name,data_base64,preview_id:requestPreview.preview_id})});
  authorRememberPortableUnconfirmed(preview,scope);
  if(!current()||!wrap.isConnected){await authorCancelPortable(preview,scope);return}
  authorPortableDialog.preview=preview;wrap.remove();authorPortableDialog=null;
  authorPortablePreview(file.name,preview);
 }catch(error){
  if(requestPreview||preview)authorCancelPortable(requestPreview||preview,scope).catch(()=>authorRenderPortablePending());
  if(current()&&wrap.isConnected){
   wrap.querySelector('[role="status"]').textContent='完整备份尚未恢复';
   wrap.querySelector('.form-error').textContent=error.message;
  }
 }
};
function authorPortablePreview(filename,preview,pending=null){
 authorSyncPortableScope();authorInvalidatePortablePreview();
 const sequence=authorPortableSeq,receiptScope=pending?.scope||authorPortableScope();
 const scope=pending?.project?authorPortableScope():receiptScope;
 if(authorPortableScopeKey(scope)!==authorPortableScopeKey()){
  toast('请回到发起恢复的作品和版本，在备份中心确认结果');authorRenderPortablePending();return;
 }
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.portablePreview='1';
 const dialog={wrap,scope,receiptScope,preview,filename,request:pending?.request||null,project:pending?.project||null};
 authorPortableDialog=dialog;
 const current=()=>authorPortableDialog===dialog&&wrap.isConnected&&sequence===authorPortableSeq&&
  authorPortableScopeKey(scope)===authorPortableScopeKey();
 const counts=preview?.counts||{},labels={branches:'分支',chapters:'章节',revisions:'正文版本',
  reference_documents:'参考书',jobs:'历史任务',planning_workflows:'创作规划'};
 const defaults=preview?.compatibility?.absent_known_additive_tables||[];
 wrap.innerHTML=`<form class="modal portable-restore-modal"><h3>从完整备份恢复作品</h3>
  <p class="modal-help portable-filename">${esc(filename||'完整备份 ZIP')}</p>
  ${preview?`<dl class="portable-summary"><dt>原作品</dt><dd>${esc(preview.source?.title||'')}</dd>
   <dt>备份时间</dt><dd>${esc(preview.source?.created_at||'')}</dd></dl>
   <dl class="portable-counts">${Object.entries(labels).map(([key,label])=>`<div><dt>${label}</dt><dd>${Number(counts[key]||0).toLocaleString()}</dd></div>`).join('')}</dl>
   ${defaults.length?'<p class="modal-help">这份旧备份缺少后来新增的空资料表，恢复时会建立空表。</p>':''}`:
   '<p class="modal-help">继续确认上次保存的结果，同一次确认只会建立一份副本。</p>'}
  <label>恢复后的作品名<input id="portableRestoreTitle" maxlength="400" value="${esc(pending?.request.title||preview?.restore_title||'')}" ${pending?'readonly':''} required></label>
  <p class="modal-help">正文、历史和资料会恢复为独立作品。旧任务和规划只供阅读；密钥需要重新配置。</p>
  <label class="confirmation-check"><input id="portableRestoreConfirm" type="checkbox" ${pending?'checked disabled':''}>我确认建立独立作品</label>
  <p class="form-error" role="alert"></p><div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button>
  <button type="button" class="ghost-btn" data-reselect ${dialog.project?'hidden':''}>重新选择 ZIP</button>
  <button type="submit" class="primary-btn">${dialog.project?'重新打开副本':pending?'确认保存结果':'建立独立作品'}</button></div></form>`;
 document.body.append(wrap);
 wrap.querySelector('[data-close]').onclick=()=>{
  authorInvalidatePortablePreview();authorRenderPortablePending();
 };
 wrap.querySelector('[data-reselect]').onclick=async()=>{
  const reselect=wrap.querySelector('[data-reselect]');reselect.disabled=true;
  try{
   const token=dialog.request?.preview_id||preview?.preview_id;
   if(token)await authorCancelPortable({preview_id:token},receiptScope);
   if(dialog.request){
    const result=await authorJSON('/api/backups/import/status',{method:'POST',headers:authorPortableHeaders(receiptScope),
     body:JSON.stringify(dialog.request)});
    if(result.saved){
     dialog.project=authorRememberProject(result.result.project);authorSavePortablePending(dialog);
     if(current())authorPortablePreview(filename,null,{scope:receiptScope,request:dialog.request,project:dialog.project});
     return;
    }
   }
   if(!current())return;
   if(authorPortablePending()?.request.preview_id===token)storage.remove(authorPortablePendingKey);
   authorInvalidatePortablePreview();authorRenderPortablePending();document.querySelector('#backupFileInput').click();
  }catch(error){if(current())wrap.querySelector('.form-error').textContent=error.message}
  finally{if(current())reselect.disabled=false}
 };
 const form=wrap.querySelector('form'),button=form.querySelector('[type="submit"]');
 form.onsubmit=async event=>{
  event.preventDefault();if(button.disabled||!current())return;
  const errorBox=wrap.querySelector('.form-error');errorBox.textContent='';
  button.disabled=true;
  try{
   if(!dialog.request){
    const title=wrap.querySelector('#portableRestoreTitle').value.trim();
    if(!title||Array.from(title).length>200)throw new Error('作品名需要 1 到 200 字');
    if(!wrap.querySelector('#portableRestoreConfirm').checked)throw new Error('请先确认建立独立作品');
    dialog.request={preview_id:preview.preview_id,archive_sha256:preview.archive_sha256,title,confirm:true};
    try{authorSavePortablePending(dialog)}catch(error){dialog.request=null;throw error}
    try{authorForgetPortableUnconfirmed(preview.preview_id)}catch{}
    wrap.querySelector('#portableRestoreTitle').readOnly=true;
    wrap.querySelector('#portableRestoreConfirm').disabled=true;
    button.textContent='正在建立副本…';
    const committed=result=>{
     if(!result.project?.id)throw new Error('恢复结果缺少保存身份，请重新确认结果');
     dialog.project=authorRememberProject(result.project);authorSavePortablePending(dialog);
    };
    try{await durableOperation('/api/backups/import/apply','POST',dialog.request,current,committed)}
    catch(error){if(!dialog.project)throw error}
   }else if(!dialog.project){
    button.textContent='正在确认保存结果…';
    try{
     await durableOperation('/api/backups/import/apply','POST',dialog.request,current,result=>{
      if(!result.project?.id)throw new Error('恢复结果缺少保存身份，请在作品书架查找副本');
      dialog.project=authorRememberProject(result.project);authorSavePortablePending(dialog);
     });
    }catch(error){if(!dialog.project)throw error}
   }
   if(!current())return;
   authorRememberProject(dialog.project);
   if(!backendOnline&&requestedProject===dialog.project.id&&dialog.project.branch_id&&
    state.branch_id!==dialog.project.branch_id)state.branch_id=dialog.project.branch_id;
   button.textContent='正在打开副本…';
   if(!await authorSwitchProject(dialog.project.id)){
    authorPortablePreview(filename,null,{scope:receiptScope,request:dialog.request,project:dialog.project});
    const retry=authorPortableDialog;
    if(retry)retry.wrap.querySelector('.form-error').textContent='副本已经建立，暂时无法打开；请重新打开副本';
    return;
   }
   storage.remove(authorPortablePendingKey);wrap.remove();toast('完整备份已恢复为独立作品');
  }catch(error){
   if(current()){
    errorBox.textContent=error.message;
    button.textContent=dialog.project?'重新打开副本':dialog.request?'确认保存结果':'建立独立作品';
   }
  }finally{if(current())button.disabled=false}
 };
}
actions.exportManuscript=()=>{downloadText(exportFilename('json'),JSON.stringify(state,null,2),'application/json;charset=utf-8');toast('稿件 JSON 已导出，不包含完整历史与任务')};
actions.importManuscript=()=>document.querySelector('#fileInput').click();

actions.importBook=()=>document.querySelector('#bookFileInput').click();
function bytesToBase64(bytes){
 let output='';for(let start=0;start<bytes.length;start+=32768)output+=String.fromCharCode(...bytes.subarray(start,start+32768));
 return btoa(output);
}
document.querySelector('#bookFileInput').onchange=async event=>{
 const file=event.target.files?.[0];event.target.value='';if(!file)return;
 try{
  if(file.size>32*1024*1024)throw new Error('原文件超过 32 MB，请分卷导入');
  const data_base64=bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  const preview=await authorJSON('/api/import/preview',{method:'POST',body:JSON.stringify({filename:file.name,data_base64})});
  authorImportPreview(file.name,preview);
 }catch(error){toast(`旧书预览未完成：${error.message}`)}
};
function authorImportPreview(filename,preview){
 const chapters=MoyuSync.copy(preview.chapters||[]);if(!chapters.length)return toast('未找到可导入正文');
 const owner=requestedProject;let committedResult=null;
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal candidate-modal"><h3>分章预览</h3><p class="modal-help">${esc(filename)} · ${chapters.length} 章 · ${esc(preview.metadata?.encoding||'')}</p>
 <label>名称<input id="importBookTitle" value="${esc(preview.metadata?.suggested_title||filename.replace(/\.[^.]+$/,''))}"></label>
 ${authorHubActive?'<label>导入方式<select id="importBookMode"><option value="manuscript">建立独立写作项目</option></select></label>':'<label>放到哪里<select id="importBookMode"><option value="manuscript">建立独立作品</option><option value="reference">当前作品的参考来源</option></select></label>'}
 ${(preview.warnings||[]).map(item=>`<p class="modal-help check-bad">${esc(typeof item==='string'?item:item.message||JSON.stringify(item))}</p>`).join('')}
 <div class="import-chapters"></div>
 <p class="form-error" role="alert"></p><div class="modal-actions"><button class="ghost-btn" data-close>取消</button><button class="primary-btn" data-import-confirm>确认导入所见章节</button></div></div>`;
 document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 const captureTitles=()=>{for(const input of wrap.querySelectorAll('[data-import-title]'))chapters[Number(input.dataset.importTitle)].title=input.value};
 const showChapters=()=>{
  wrap.querySelector('.import-chapters').innerHTML=chapters.map((c,index)=>`<details class="analysis-item" ${index===0?'open':''}><summary>${index+1}. ${esc(c.title)} · ${Array.from(c.body||'').length.toLocaleString()} 字</summary>
  <label>标题<input data-import-title="${index}" value="${esc(c.title)}"></label><label>正文<textarea data-import-body="${index}" readonly>${esc(c.body)}</textarea></label>
  <div class="analysis-actions"><button class="ghost-btn" data-import-split="${index}">在光标处拆章</button>${index<chapters.length-1?`<button class="ghost-btn" data-import-merge="${index}">与下一章合并</button>`:''}</div></details>`).join('');
  wrap.querySelectorAll('[data-import-split]').forEach(button=>button.onclick=()=>{
   captureTitles();const index=Number(button.dataset.importSplit);const input=wrap.querySelector(`[data-import-body="${index}"]`);const position=input.selectionStart;
   if(position<=0||position>=chapters[index].body.length){wrap.querySelector('.form-error').textContent='请先在正文中点击需要拆章的位置';return}
   const c=chapters[index];chapters.splice(index,1,{...c,body:c.body.slice(0,position)},{...c,title:c.title+'（续）',body:c.body.slice(position)});
   wrap.querySelector('.form-error').textContent='';showChapters();
  });
  wrap.querySelectorAll('[data-import-merge]').forEach(button=>button.onclick=()=>{
   captureTitles();const index=Number(button.dataset.importMerge);chapters[index].body+=chapters[index+1].body;chapters.splice(index+1,1);
   wrap.querySelector('.form-error').textContent='';showChapters();
  });
 };
 showChapters();
 wrap.querySelector('[data-import-confirm]').onclick=async()=>{
  const button=wrap.querySelector('[data-import-confirm]');button.disabled=true;
  try{
   if(!committedResult){
    captureTitles();
    const mode=wrap.querySelector('#importBookMode').value;const title=wrap.querySelector('#importBookTitle').value.trim();
    if(!title)throw new Error('请填写名称');
    if(Array.from(title).length>200)throw new Error('作品或参考书名称不能超过200字');
    for(const [index,item] of chapters.entries()){
     if(!item.title.trim())throw new Error(`请填写第${index+1}章名称`);
     if(Array.from(item.title).length>500)throw new Error(`第${index+1}章名称不能超过500字`);
    }
    try{
     await durableOperation('/api/import/apply','POST',{preview_id:preview.preview_id,source_sha256:preview.source_sha256,title,mode,chapters},null,result=>{
      committedResult={...result,mode};
      if(mode==='manuscript')authorRememberProject(result.project);
      authorLockCommittedForm(wrap);
     });
    }catch(error){if(!committedResult)throw error}
   }
   if(committedResult.mode==='manuscript'){
    await authorOpenCommittedProject(committedResult.project,wrap,'导入作品');view='editor';render();
   }else{
    button.textContent='重新打开参考库';
    if(!await authorSwitchProject(owner))throw new Error('参考书已经保存，但暂时无法打开。请重新打开参考库，原作品继续保留。');
    const data=await authorJSON('/api/references');
    authorReferences=data.references||[];view='references';render();
   }
   wrap.remove();
   toast('所见章节已经完整导入');
  }catch(error){wrap.querySelector('.form-error').textContent=error.message;button.disabled=false}
 };
}
function authorRenderReferences(){
 const host=document.querySelector('#referenceList');if(!host)return;
 host.innerHTML=authorReferences.map(r=>`<article class="book-row"><div><h3>${esc(r.title)}</h3><p>${esc(r.filename||'')} · ${Number(r.metadata?.chapter_count||0)} 章 · ${Number(r.metadata?.characters||0).toLocaleString()} 字</p></div>
 <button class="ghost-btn" data-reference-open="${safeId(r.id)}">查看来源</button></article>`).join('')||'<div class="empty">还没有参考来源。</div>';
 host.querySelectorAll('[data-reference-open]').forEach(button=>button.onclick=()=>authorReferenceDialog(button.dataset.referenceOpen));
}
function authorChooseReference(){
 if(!chapter())return toast('请先选择写作章节');
 if(!backendOnline)return toast('请先恢复连接，再选择参考片段');
 return authorReferenceDialog();
}
async function authorReferenceDialog(documentId=null){
 const captured=syncReferenceScope(),token=++authorReferenceDialogSeq;
 const headers={'X-Moyu-Project':captured.scope.project_id,'X-Moyu-Branch':captured.scope.branch_id};
 document.querySelector('[data-reference-dialog]')?.remove();
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.referenceDialog='1';
 wrap.innerHTML=`<div class="modal candidate-modal reference-picker"><h3>参考来源</h3>
  <label>参考书<select id="referenceDocument" aria-label="参考书" disabled><option>正在读取…</option></select></label>
  <div class="search-box"><input id="referenceQuery" aria-label="搜索参考原句" placeholder="搜索此来源中的原句">
  <button type="button" class="primary-btn" data-reference-search disabled>搜索</button></div>
  <div id="referenceResults"><div class="empty">正在读取参考来源…</div></div>
  <p class="form-error" data-reference-error role="alert"></p><div class="modal-actions">
  ${captured.scope.chapter_id?'<button type="button" class="ghost-btn" data-reference-editor>返回写作</button>':''}
  <button type="button" class="ghost-btn" data-close>关闭</button></div></div>`;
 document.body.append(wrap);
 const current=()=>wrap.isConnected&&token===authorReferenceDialogSeq&&referenceScopeCurrent(captured);
 wrap.querySelector('[data-close]').onclick=()=>{++authorReferenceDialogSeq;wrap.remove()};
 wrap.querySelector('[data-reference-editor]')?.addEventListener('click',()=>{
  if(!current())return;++authorReferenceDialogSeq;wrap.remove();
  if(view==='editor'&&document.querySelector('#chapterBody')){renderReferenceTools();return}
  view='editor';render();
  const body=document.querySelector('#chapterBody');
  if(body&&savedSelection?.chapter_id===captured.scope.chapter_id&&savedSelection.body===body.value){
   body.setSelectionRange(savedSelection.start,savedSelection.end);captureSelection();
  }
 });
 const select=wrap.querySelector('#referenceDocument'),results=wrap.querySelector('#referenceResults');
 const searchButton=wrap.querySelector('[data-reference-search]'),errorBox=wrap.querySelector('[data-reference-error]');
 let searchSeq=0;
 const displayHits=(hits,warnings=[])=>{
  results.innerHTML=warnings.map(message=>`<p class="modal-help">${esc(message)}</p>`).join('')+
   (hits.length?hits.map((hit,index)=>{
    const reason=referenceSelectionReason(hit,captured.scope),selected=referenceChoice?.selection;
    const chosen=selected?.document_id===hit.source_document_id&&selected?.section_id===hit.source_section_id&&
     selected?.section_start===hit.section_start&&selected?.section_end===hit.section_end&&selected?.source_hash===hit.source_hash;
    return `<article class="result reference-search-result"><strong>${esc(hit.title||'')}</strong>
     <p class="reference-source-quote">${esc(hit.source_quote||'')}</p><div class="reference-hit-footer">
     <small>${esc(hit.document_title||hit.filename||'参考来源')} · ${Array.from(hit.source_quote||'').length} 字</small>
     <button type="button" class="ghost-btn" data-reference-use="${index}" ${reason?'disabled':''} title="${esc(reason||'选择这段完整原句')}">
      ${chosen?'撤回本次参考':'用于本次写作'}</button></div>${reason?`<small class="reference-choice-error">${esc(reason)}</small>`:''}</article>`;
   }).join(''):'<div class="empty">此来源没有匹配原句。</div>');
  results.querySelectorAll('[data-reference-use]').forEach(button=>button.onclick=()=>{
   if(!current())return;
   try{
    const hit=hits[Number(button.dataset.referenceUse)],selected=referenceChoice?.selection;
    if(selected?.document_id===hit.source_document_id&&selected?.section_id===hit.source_section_id&&
     selected?.section_start===hit.section_start&&selected?.section_end===hit.section_end&&selected?.source_hash===hit.source_hash)
     clearReferencePassage();
    else selectReferencePassage(hit,captured);
    errorBox.textContent='';displayHits(hits,warnings);
   }catch(error){errorBox.textContent=error.message}
  });
 };
 const showDocument=async()=>{
  const id=select.value,sequence=++searchSeq;errorBox.textContent='';
  results.innerHTML='<div class="empty">正在读取参考原文…</div>';
  try{
   const data=await authorJSON(`/api/references/${encodeURIComponent(id)}`,{headers});
   if(!current()||sequence!==searchSeq||select.value!==id)return;
   const chapters=data.chapters||data.reference?.chapters||[];
   results.innerHTML=chapters.map(c=>`<details class="analysis-item"><summary>${esc(c.title)} · ${Array.from(c.body||'').length} 字</summary>
    <pre class="prompt-preview">${esc(c.body||'')}</pre></details>`).join('')||'<div class="empty">此来源暂无正文。</div>';
  }catch(error){if(current()&&sequence===searchSeq)errorBox.textContent=error.message}
 };
 const search=async()=>{
  const query=wrap.querySelector('#referenceQuery').value.trim(),id=select.value,sequence=++searchSeq;
  if(!query||!id||!current())return;
  errorBox.textContent='';results.innerHTML='<div class="empty">正在搜索原句…</div>';
  try{
   const data=await authorJSON(`/api/references/${encodeURIComponent(id)}/search?q=${encodeURIComponent(query)}`,{headers});
   if(!current()||sequence!==searchSeq||select.value!==id||wrap.querySelector('#referenceQuery').value.trim()!==query)return;
   if(!Array.isArray(data.results))throw new Error('参考搜索返回格式异常，请重试');
   displayHits(data.results,Array.isArray(data.warnings)?data.warnings:[]);
  }catch(error){if(current()&&sequence===searchSeq)errorBox.textContent=error.message}
 };
 searchButton.onclick=search;
 wrap.querySelector('#referenceQuery').addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();search()}
 });
 select.onchange=showDocument;
 try{
  const data=await authorJSON('/api/references',{headers});if(!current())return;
  const references=Array.isArray(data.references)?data.references:[];
  select.innerHTML=references.map(item=>`<option value="${safeId(item.id)}">${esc(item.title||item.filename||'参考来源')}</option>`).join('')||
   '<option value="">暂无参考来源</option>';
  select.disabled=!references.length;searchButton.disabled=!references.length;
  if(!references.length){results.innerHTML='<div class="empty">还没有参考来源。</div>';return}
  if(documentId&&references.some(item=>item.id===documentId))select.value=documentId;
  await showDocument();
 }catch(error){if(current()){results.innerHTML='<div class="empty">参考来源暂时无法读取。</div>';errorBox.textContent=error.message}}
}

views.plot=()=>{
 const stages=[['setup','埋下线索'],['develop','推进中'],['payoff','已回收']];
 const total=stages.reduce((n,[s])=>n+(Array.isArray(state.plot?.[s])?state.plot[s].length:0),0);
 const openCount=(state.plot?.setup?.length||0)+(state.plot?.develop?.length||0);
 return `${authorPageHead('情节与伏笔','<button class="primary-btn" data-action="newPlot">＋ 伏笔</button>')}
 <div class="studio-plot-toolbar">
  <input id="studioPlotFilter" class="studio-plot-filter" type="search" placeholder="筛选伏笔关键词…" aria-label="筛选伏笔关键词">
  <span class="studio-plot-stats">共 ${total} 条伏笔 · 待回收 ${openCount} 条 · 支持拖拽换栏或一键推进</span>
 </div>
 <div class="plot-board studio-plot-board">${stages.map(([stage,label],stageIdx)=>{
  const list=Array.isArray(state.plot?.[stage])?state.plot[stage]:[];
  return `<section class="plot-col studio-plot-col" data-plot-col="${stage}">
   <header class="studio-plot-col-head"><h4>${label}</h4><span class="studio-plot-count">${list.length}</span></header>
   <div class="studio-plot-dropzone" data-plot-dropzone="${stage}">${list.map((raw,index)=>{
   const x=typeof raw==='string'?{text:raw,id:'',stage}:raw;
   const prevStage=stageIdx>0?stages[stageIdx-1][0]:'';
   const nextStage=stageIdx<stages.length-1?stages[stageIdx+1][0]:'';
   return `<article class="plot-item studio-plot-card" draggable="true" data-plot-card-id="${esc(x.id||'')}" data-plot-card-stage="${stage}" data-plot-card-index="${index}">
    <div class="studio-plot-card-top">
     <span class="studio-drag-grip" title="按住拖拽到其他栏" aria-hidden="true">⋮⋮ 拖拽换栏</span>
     <div class="studio-plot-step-btns">
      ${prevStage?`<button type="button" class="ghost-btn studio-step-btn" data-plot-step="${prevStage}" data-plot-stage="${stage}" data-plot-index="${index}" title="退回「${stages[stageIdx-1][1]}」">←</button>`:''}
      ${nextStage?`<button type="button" class="ghost-btn studio-step-btn" data-plot-step="${nextStage}" data-plot-stage="${stage}" data-plot-index="${index}" title="推进到「${stages[stageIdx+1][1]}」">→</button>`:''}
     </div>
    </div>
    <strong>${esc(x.text)}</strong>${x.stale?'<p class="check-bad">来源已变，需要复核</p>':''}
    <div class="plot-actions">
     <button type="button" class="ghost-btn" data-plot-edit="${safeId(x.id)}" data-plot-stage="${stage}" data-plot-index="${index}">编辑</button>
     <button type="button" class="ghost-btn" data-plot-move="${safeId(x.id)}" data-plot-stage="${stage}" data-plot-index="${index}">状态与原句</button>
     <button type="button" class="ghost-btn studio-plot-ai-btn" data-plot-chat="${stage}" data-plot-index="${index}" title="把这条伏笔带入右侧灵感助手讨论推进或回收方案">✦ 构思</button>
     <button type="button" class="ghost-btn danger-btn" data-plot-archive="${safeId(x.id)}" data-plot-stage="${stage}" data-plot-index="${index}">归档</button>
    </div></article>`;
  }).join('')||'<div class="empty studio-plot-empty">拖入伏笔卡片，或点右上角「＋ 伏笔」</div>'}</div></section>`;
 }).join('')}</div>`;
};
actions.newPlot=()=>authorPlotForm();
views.memory=()=>`${authorPageHead('记忆中枢','<button class="primary-btn" data-action="chapterAnalysis">提取当前章记忆</button>')}
 <div class="record-grid memory-grid">${state.memory.map(m=>`<article class="record-card memory-card">
 <span class="record-tag">${esc(m.type)} · ${esc(memoryStatusLabel(m.status,m.stale))}</span><h4>${esc(m.name)}</h4>
 <p>${esc(m.note||'')}</p><blockquote class="memory-source-quote">${esc(m.source_quote||'无可定位原句')}</blockquote>
 <small>${esc(m.source||chapter(m.source_chapter_id)?.title||'来源章节')} · ${esc(memorySpanText(m))}</small>
 <div class="memory-actions"><button class="ghost-btn" data-memory-evidence="${safeId(m.id)}">证据详情</button>
 <button class="ghost-btn" data-memory-source="${safeId(m.id)}">定位原句</button><button class="ghost-btn" data-memory-reanchor="${safeId(m.id)}">重新定位</button>
 <button class="ghost-btn" data-memory="${safeId(m.id)}" ${['已确认','accepted'].includes(m.status)&&!m.stale?'disabled':''}>确认</button>
 <button class="ghost-btn" data-memory-reject="${safeId(m.id)}">拒绝</button><button class="ghost-btn" data-memory-review="${safeId(m.id)}">重新审查</button></div>
 </article>`).join('')||'<div class="empty">还没有待确认记忆。</div>'}</div>`;
function authorPlotForm(item,stage='setup',index){
 authorForm(item?'编辑伏笔':'新增伏笔',`<label>伏笔内容<textarea id="plotText" maxlength="10000" required>${esc(item?.text||'')}</textarea></label>`,async w=>{
  const text=w.querySelector('#plotText').value.trim();if(!text)throw new Error('请填写伏笔内容');
  if(item?.id)await durableOperation(`/api/plot/${encodeURIComponent(item.id)}`,'PATCH',{text,stage});
  else if(item){state.plot[stage][index]={...item,id:crypto.randomUUID(),stage,text};save();if(!await syncBackend())throw new Error('伏笔未保存')}
  else{state.plot.setup.push({id:crypto.randomUUID(),stage:'setup',text});save();if(!await syncBackend())throw new Error('伏笔未保存')}
  render();toast('伏笔已经保存');
 });
}
async function authorPlotLifecycle(item){
 if(!item?.id){await syncBackend();render();return toast('伏笔身份已经保存，请再打开状态')}
 const owner=requestedProject,branch=state.branch_id||'main';
 let links=[];
 try{const result=await authorJSON('/api/story/foreshadow-links');links=(result.links||result.foreshadowing||result||[]).filter?.(row=>row.plot_id===item.id)||[]}
 catch(error){return toast(`伏笔来源读取失败：${error.message}`)}
 if(owner!==requestedProject||branch!==(state.branch_id||'main'))return;
 const kindLabels={plant:'埋下',develop:'推进',payoff:'回收'};
 authorForm('伏笔状态与原句',`<p class="modal-help">${esc(item.text)}</p>
 ${links.map(link=>`<p class="plot-evidence">${kindLabels[link.kind]} · ${esc(link.chapter_title||'')} · ${link.stale?'原句需复核':'已保存'} <button type="button" class="ghost-btn" data-plot-source="${safeId(link.id)}">原句</button></p>`).join('')}
 <label>来源记录<select id="plotEvidenceLink"><option value="">新增来源记录</option>
 ${links.map(link=>`<option value="${safeId(link.id)}">${kindLabels[link.kind]} · ${esc(link.chapter_title||'未绑定章节')} · ${link.stale?'原句需复核':'已保存'}</option>`).join('')}</select></label>
 <label>阶段<select id="plotStage">${[['setup','埋下'],['develop','推进'],['payoff','回收']].map(([value,label])=>`<option value="${value}" ${item.stage===value?'selected':''}>${label}</option>`).join('')}</select></label>
 <label>发生章节<select id="plotSourceChapter">${storyChapterOptions(activeChapter)}</select></label>
 <label>正文原句<textarea id="plotSourceQuote" required>${esc(savedSelection?.chapter_id===activeChapter?savedSelection.body.slice(savedSelection.start,savedSelection.end):'')}</textarea></label>
 <label>说明<textarea id="plotSourceNote"></textarea></label>`,async w=>{
  if(owner!==requestedProject||branch!==(state.branch_id||'main'))throw new Error('作品已经切换，请重新打开伏笔');
  const stage=w.querySelector('#plotStage').value;const id=w.querySelector('#plotSourceChapter').value;
  const quote=w.querySelector('#plotSourceQuote').value;
  if(!id||!quote.trim())throw new Error('请选发生章节，并填写正文中的原句');
  const data=await foreshadowSourcePayload({plot_id:item.id,chapter_id:id,kind:{setup:'plant',develop:'develop',payoff:'payoff'}[stage],
   note:w.querySelector('#plotSourceNote').value},quote);
  const linkId=w.querySelector('#plotEvidenceLink').value;
  await durableOperation(linkId?`/api/story/foreshadow-links/${encodeURIComponent(linkId)}`:'/api/story/foreshadow-links',
   linkId?'PATCH':'POST',data);
  await durableOperation(`/api/plot/${encodeURIComponent(item.id)}`,'PATCH',{stage,text:item.text});storyLoaded=false;render();toast('伏笔阶段和来源已经保存');
 },'确认阶段与原句');
 const wrap=document.querySelector('.modal-backdrop:last-of-type');
 wrap?.querySelectorAll('[data-plot-source]').forEach(button=>button.onclick=()=>authorJumpToEvidence(links.find(link=>link.id===button.dataset.plotSource),wrap));
 const selection=wrap.querySelector('#plotEvidenceLink');
 const chooseExisting=()=>{
  const kind={setup:'plant',develop:'develop',payoff:'payoff'}[wrap.querySelector('#plotStage').value];
  const matches=links.filter(link=>link.kind===kind&&link.chapter_id===wrap.querySelector('#plotSourceChapter').value);
  const stale=matches.filter(link=>link.stale);
  const match=matches.length===1?matches[0]:stale.length===1?stale[0]:null;
  selection.value=match?.id||'';
  if(match){wrap.querySelector('#plotSourceNote').value=match.note||'';
   if(!wrap.querySelector('#plotSourceQuote').value)wrap.querySelector('#plotSourceQuote').value=match.source_quote||''}
 };
 wrap.querySelector('#plotStage').onchange=chooseExisting;wrap.querySelector('#plotSourceChapter').onchange=chooseExisting;
 selection.onchange=()=>{
  const link=links.find(row=>row.id===selection.value);if(!link)return;
  wrap.querySelector('#plotStage').value={plant:'setup',develop:'develop',payoff:'payoff'}[link.kind];
  wrap.querySelector('#plotSourceChapter').value=link.chapter_id||'';
  wrap.querySelector('#plotSourceQuote').value=link.source_quote||'';wrap.querySelector('#plotSourceNote').value=link.note||'';
 };
 chooseExisting();
}

function authorJumpToEvidence(item,wrap){
 const chapterId=item?.source_chapter_id||item?.chapter_id||item?.source?.chapter_id||item?.source_span?.document_node_id;
 const quote=String(item?.source_quote||item?.quote||item?.source?.quote||item?.source_span?.quote||'');
 const c=chapter(chapterId);if(!c)return toast('来源章节已不存在');
 let start=item?.source_start??item?.start??item?.source?.start??item?.source_span?.start_codepoint;
 let end=item?.source_end??item?.end??item?.source?.end??item?.source_span?.end_codepoint;
 if(start!==undefined&&end!==undefined){
  const current=Array.from(c.body).slice(start,end).join('');
  if(quote&&current!==quote)return toast('原句位置已经变化，请先重新定位证据');
 }else{
  const position=quote?c.body.indexOf(quote):-1;
  if(position<0)return toast('原句已变化，不能定位当前稿');
  if(c.body.indexOf(quote,position+1)>=0)return toast('原句重复，需要重新确认具体范围');
  start=MoyuSync.codepointOffset(c.body,position);end=start+Array.from(quote).length;
 }
 wrap?.remove();activeChapter=chapterId;storage.set(cacheKey(':active'),chapterId);view='editor';render();
 const input=document.querySelector('#chapterBody');input.focus();
 input.setSelectionRange(MoyuSync.utf16Offset(c.body,start),MoyuSync.utf16Offset(c.body,end));
 input.scrollTop=Math.max(0,Math.floor(start/40)*26-100);captureSelection();input.scrollIntoView({block:'center'});authorRememberEditorPosition(input);
}

function authorChapterReportScope(chapterId=activeChapter){
 const owner=requestedProject,branch=state.branch_id||'main',page=view,editor=document.querySelector('#chapterBody');
 return {owner,branch,chapterId,headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch},
  current:()=>owner===requestedProject&&branch===(state.branch_id||'main')&&chapterId===activeChapter&&page===view&&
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
 if(scope.current()){jobSources.set(job.id,source);scheduleQueue(0);toast('任务已保存，可以继续写作')}
 return job;
}

async function authorOpenChapterAnalysis(chapterId=activeChapter,analysisId=''){
 const c=chapter(chapterId);if(!c)return;const scope=authorChapterReportScope(c.id);
 try{
  if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
  if(!scope.current())return;
  const data=await authorJSON(`/api/chapter-analysis?chapter_id=${encodeURIComponent(c.id)}`,{headers:scope.headers});
  if(!scope.current())return;
  const analyses=data.analyses||data.analysis?[...(data.analyses||[]),...(data.analysis?[data.analysis]:[])]:Array.isArray(data)?data:[];
  const analysis=analysisId?analyses.find(item=>item.id===analysisId):analyses[0];
  if(analysisId&&!analysis)throw new Error('本次章后资料已不存在，请刷新任务后重试');
  authorShowAnalysis(analysis,c.id,scope);
 }catch(error){if(scope.current())toast(`章后记忆读取失败：${error.message}`)}
}
actions.chapterAnalysis=()=>authorOpenChapterAnalysis();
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
 ${analysis?`<label>章节回顾<textarea id="analysisSummary" ${sectionDecided(summarySection)?'readonly':''}>${esc(summary)}</textarea></label>
 <label>回顾决定<select id="analysisSummaryDecision" ${sectionDecided(summarySection)?'disabled':''}>${decisionOptions(summarySection)}</select></label>
 <label>下一章任务<textarea id="analysisHandoff" ${sectionDecided(handoffSection)?'readonly':''}>${esc(handoff)}</textarea></label>
 <label>下一章任务决定<select id="analysisHandoffDecision" ${sectionDecided(handoffSection)?'disabled':''}>${decisionOptions(handoffSection)}</select></label>`:
 '<p class="modal-help">还没有本章的待确认事实。</p>'}
 <div>${candidates.map((item,index)=>`<section class="analysis-item" data-analysis-index="${index}">
 <strong>${esc(({fact:'事实',event:'事件',character_state:'人物状态',relationship:'人物关系',foreshadowing:'伏笔'})[item.type||item.kind]||item.type||item.kind||'事实')} · ${esc(item.name||item.title||item.attribute||'')}</strong>
 <label>名称<input data-analysis-name value="${esc(item.name||'')}" maxlength="500" ${sectionDecided(item)?'readonly':''}></label>
 <label>内容<textarea data-analysis-edit ${sectionDecided(item)?'readonly':''}>${esc(item.note||item.description||item.summary||item.value||'')}</textarea></label>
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
  try{if(!current())return;await authorQueueTask('chapter_analysis',scope);if(!current())return;wrap.remove();view='tasks';render()}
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

actions.reviewChapter=async()=>{
 const c=chapter();if(!c)return;const scope=authorChapterReportScope(c.id);
 try{
  if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
  if(!scope.current())return;
  const data=await authorJSON(`/api/story-reviews?chapter_id=${encodeURIComponent(c.id)}`,{headers:scope.headers});
  if(!scope.current())return;
  const reviews=data.reviews||data.story_reviews||data.story_review?[...(data.reviews||data.story_reviews||[]),...(data.story_review?[data.story_review]:[])]:Array.isArray(data)?data:[];
  authorShowStoryReview(reviews[0],c.id,scope);
 }catch(error){if(scope.current())toast(`审稿读取失败：${error.message}`)}
};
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
 const c=chapter(source.chapter_id);wrap?.remove();activeChapter=c.id;storage.set(cacheKey(':active'),c.id);view='editor';render();
 const input=document.querySelector('#chapterBody');input.focus();
 input.setSelectionRange(MoyuSync.utf16Offset(c.body,source.range.start),MoyuSync.utf16Offset(c.body,source.range.end));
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
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.authorChapterReport='review';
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
   await authorQueueTask('semantic_review',scope);if(!current())return;wrap.remove();view='tasks';render();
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

function authorFinishSource(c){
 return JSON.stringify(['title','body','chapter_goal','scene_plan','pov','next_brief','recap','hook','foreshadowing_op'].map(key=>c?.[key]||''));
}
actions.prepareChapterHandoff=async()=>{
 const c=chapter();if(!c)return;
 const scope={...authorAgentScope(),chapter_id:c.id};
 const current=()=>scope.owner===requestedProject&&scope.branch===(state.branch_id||'main')&&activeChapter===scope.chapter_id;
 try{
  if(!backendOnline||!await syncBackend())throw new Error('请先保存或合并当前稿件，再承接上章。');
  if(!current())return;
  const path=`/api/chapters/${encodeURIComponent(c.id)}/handoff`;
  const preview=await authorJSON(path,{headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}});
  if(!current())return;
  const requestId=crypto.randomUUID();let committed=false;
  const wrap=authorForm('承接上章，准备本章',`<label>《${esc(preview.previous.title)}》的交接
   <textarea id="handoffPrevious" readonly>${esc(preview.previous.next_brief)}</textarea></label>
   ${preview.previous.recap?`<details><summary>上章回顾</summary><pre class="prompt-preview">${esc(preview.previous.recap)}</pre></details>`:''}
   ${(preview.warnings||[]).map(message=>`<p class="modal-help">${esc(message)}</p>`).join('')}
   <label>本章目标<textarea id="handoffGoal" maxlength="5000" required>${esc(preview.draft.chapter_goal)}</textarea></label>
   <label>场景计划<textarea id="handoffScenes" maxlength="20000">${esc(preview.draft.scene_plan)}</textarea></label>
   <label>视角<input id="handoffPov" maxlength="500" value="${esc(preview.draft.pov)}"></label>`,async form=>{
    if(!current())throw new Error('作品或章节已切换，请回到原章节重新承接。');
    if(!committed){
     const data={request_id:requestId,source_token:preview.source_token,
      chapter_goal:form.querySelector('#handoffGoal').value,scene_plan:form.querySelector('#handoffScenes').value,
      pov:form.querySelector('#handoffPov').value};
     await durableOperation(path,'POST',data,current,()=>{
      committed=true;authorLockCommittedForm(form);form.querySelector('[type="submit"]').textContent='重新读取已保存任务';
     });
    }else{
     const before=MoyuSync.copy(state),remote=await readServerState(scope.owner,scope.branch);
     if(!current())throw new Error('本章任务已经保存，请回到来源章节查看。');
     receiveState(remote,before);
    }
    if(current()){render();toast('本章任务已保存，可以继续写作')}
   },'确认本章任务');
  wrap.dataset.chapterHandoff=c.id;
 }catch(error){if(current())toast(error.message)}
};
function authorNextUnfinishedChapter(id){
 return state.chapters.slice(state.chapters.findIndex(item=>item.id===id)+1).find(item=>item.status!=='完成');
}
actions.finishChapter=async(opts={})=>{
 if(authorFinishing)return toast('正在保存本章归档，请稍候');
 if(state.project.book_status==='complete')return toast('全书已完稿，请先在终稿检查中恢复写作');
 const c=chapter();if(!c||Array.from(c.body.replace(/\s/g,'')).length<60)return toast('先写出一小段完整正文，再归档');
 const owner=requestedProject,branch=state.branch_id||'main',key=JSON.stringify([owner,branch,c.id]);
 authorFinishing={owner,branch,chapterId:c.id};
 document.querySelector('[data-action="finishChapter"]')?.setAttribute('disabled','');
 try{
  if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
  const sameBook=()=>owner===requestedProject&&branch===(state.branch_id||'main');
  if(!sameBook()||activeChapter!==c.id)throw new Error('作品或章节已经切换，请回到原章继续归档');
  const currentChapter=chapter(c.id),alreadyComplete=currentChapter.status==='完成';
  const source=authorFinishSource(currentChapter);
  let finish=authorChapterFinishes.get(key);
  if(!finish||finish.source!==source){finish={source,nextId:null,done:false};authorChapterFinishes.set(key,finish)}
  const sourceCurrent=()=>sameBook()&&activeChapter===c.id&&authorFinishSource(chapter(c.id))===finish.source;
  const pending=state.memory.filter(m=>m.source_chapter_id===c.id&&!['accepted','已确认','rejected','已拒绝','retracted','已撤回'].includes(m.status));
  if(pending.length){
   const wrap=document.createElement('div');wrap.className='modal-backdrop';
   wrap.innerHTML=`<div class="modal"><div class="studio-wiz-head"><div><h3>🧠 本章有 ${pending.length} 条新线索待入库</h3><p class="modal-help">你可以一键全部确认并继续完成本章，或逐条核对。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭">×</button></div>
    <ul class="studio-finish-mem-list">${pending.slice(0,8).map(m=>`<li><strong>${esc(m.name||m.type||'记忆')}</strong>：${esc(String(m.note||'').slice(0,90))}</li>`).join('')}</ul>
    <div class="modal-actions"><button type="button" class="ghost-btn" data-review-each>去逐条核对</button><button type="button" class="primary-btn" data-confirm-all>✓ 一键全部确认并完章</button></div></div>`;
   document.body.append(wrap);
   wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
   wrap.querySelector('[data-review-each]').onclick=()=>{wrap.remove();actions.chapterAnalysis()};
   wrap.querySelector('[data-confirm-all]').onclick=async()=>{
    wrap.remove();
    pending.forEach(m=>{m.status='已确认'});
    save();
    if(await syncBackend())actions.finishChapter(opts);
   };
   return {ok:false,pendingMemory:pending.length};
  }
  const needDigest=!currentChapter.chapter_goal.trim()||!currentChapter.scene_plan.trim()||!currentChapter.pov.trim()||!String(currentChapter.recap||'').trim()||!String(currentChapter.next_brief||'').trim();
  let autoLedgerUpdates=null;
  if(needDigest){
   let digest=null;
   if(backendOnline){
    try{
     const dResp=await authorJSON('/api/studio/chapter-auto-digest',{
      method:'POST',
      headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch},
      body:JSON.stringify({chapter_id:c.id,body:currentChapter.body,use_ai:false})
     });
     digest=dResp?.digest||null;
     autoLedgerUpdates=dResp?.ledger_updates||null;
    }catch{}
   }
   const paras=String(currentChapter.body||'').replace(/\r\n/g,'\n').split('\n').map(s=>s.trim()).filter(Boolean);
   const firstP=(paras[0]||'').slice(0,80),lastP=(paras[paras.length-1]||'').slice(-90);
   const curIdx=state.chapters.findIndex(item=>item.id===c.id);
   const prevCh=curIdx>0?state.chapters[curIdx-1]:null;
   if(!currentChapter.chapter_goal.trim())currentChapter.chapter_goal=digest?.chapter_goal||prevCh?.next_brief?.trim()||(firstP?`推进《${currentChapter.title}》主线：${firstP}`:`完成《${currentChapter.title}》核心剧情推进`);
   if(!currentChapter.scene_plan.trim())currentChapter.scene_plan=digest?.scene_plan||(firstP&&lastP&&firstP!==lastP?`开场：${firstP.slice(0,50)} → 收束：${lastP.slice(0,50)}`:currentChapter.chapter_goal);
   if(!currentChapter.pov.trim())currentChapter.pov=digest?.pov||prevCh?.pov?.trim()||'第三人称限知';
   if(!String(currentChapter.recap||'').trim()&&digest?.recap)currentChapter.recap=digest.recap;
   if(!String(currentChapter.hook||'').trim()&&digest?.hook)currentChapter.hook=digest.hook;
   if(!String(currentChapter.next_brief||'').trim()&&digest?.next_brief)currentChapter.next_brief=digest.next_brief;
   save();
   if(!await syncBackend())throw new Error('自动补全本章交接摘要后尚未保存，请稍后重试');
   finish.source=authorFinishSource(chapter(c.id));
  }
  for(const stage of ['prewrite','precommit','postcommit']){
   if(!sourceCurrent())throw new Error('本章或交接内容已经变化，请回到本章重新核对');
   if(stage==='precommit'&&chapter(c.id).status!=='完成'){
    chapter(c.id).status='完成';save();if(!await syncBackend())throw new Error('本章状态尚未保存');
   }
   const result=await durableOperation(`/api/chapters/${encodeURIComponent(c.id)}/commit`,'POST',{stage},sourceCurrent);
   if(!['passed','overridden'].includes(result.status))throw new Error('本章归档检查未通过，请处理后重试');
  }
  if(!sourceCurrent())throw new Error('本章或交接内容已经变化，请回到本章重新核对');
  let next=(finish.nextId&&chapter(finish.nextId))||authorNextUnfinishedChapter(c.id)||
   (alreadyComplete?state.chapters[state.chapters.findIndex(item=>item.id===c.id)+1]:null);
  if(!next){
   next={id:finish.nextId||crypto.randomUUID(),title:`第 ${state.chapters.length+1} 章`,body:'',status:'草稿',updated:Date.now(),
    chapter_goal:'',next_brief:'',scene_plan:'',pov:chapter(c.id).pov||'',recap:'',hook:'',foreshadowing_op:''};
   finish.nextId=next.id;state.chapters.push(next);save();
   if(!await syncBackend())throw new Error('本章交接已保存，下一章尚未保存，请恢复连接后在本章继续重试');
  }
  if(!sourceCurrent())throw new Error('本章或交接内容已经变化，请回到本章重新核对');
  finish.nextId=next.id;finish.done=true;
  activeChapter=next.id;storage.set(cacheKey(':active'),next.id);
  if(!opts?.stayInView)view='editor';
  render();
  if(typeof authorRefreshTopChainBadge==='function')void authorRefreshTopChainBadge();
  const hasLedgerHits=autoLedgerUpdates&&((autoLedgerUpdates.character_states||[]).length+(autoLedgerUpdates.foreshadow_updates||[]).length+(autoLedgerUpdates.timeline_events||[]).length)>0;
  if(hasLedgerHits&&!opts?.skipLedgerModal&&typeof authorOpenWorldLedgerDigestModal==='function'){
   setTimeout(()=>authorOpenWorldLedgerDigestModal({chapterId:c.id,prefetched:{digest:null,ledger_updates:autoLedgerUpdates,chapterTitle:c.title}}),240);
  }
  toast(opts?.stayInView?`本章已归档，已切换至《${next.title}》，可直接连写下一章`:'本章已归档，已自动补齐回顾并切到下一章');
  return {ok:true,nextChapter:next};
 }catch(error){toast(`归档未完成：${error.message}`);return {ok:false,error:error.message}}
 finally{authorFinishing=null;document.querySelector('[data-action="finishChapter"]')?.removeAttribute('disabled')}
};

actions.revisionHistory=async()=>{
 const c=chapter();if(!c)return;
 try{
  if(!await syncBackend())throw new Error('当前稿件需要先保存或合并');
  const data=await authorJSON(`/api/chapters/${encodeURIComponent(c.id)}/revisions?include_body=1&diff=1`);
  const wrap=document.createElement('div');wrap.className='modal-backdrop';
  wrap.innerHTML=`<div class="modal candidate-modal"><h3>《${esc(c.title)}》历史版本</h3>
  <div class="revision-list">${(data.revisions||[]).map((revision,index)=>`<article class="analysis-item"><strong>版本 ${data.revisions.length-index} · ${esc(revision.created_at)}</strong>
  <small>${revision.characters} 字</small><details><summary>正文与差异</summary><pre class="prompt-preview">${esc(revision.body||'')}</pre>
  <pre class="prompt-preview">${esc(revision.diff||'')}</pre></details><button class="ghost-btn" data-author-restore="${safeId(revision.id)}">预览恢复</button></article>`).join('')}</div>
  <div class="modal-actions"><button class="ghost-btn" data-close>关闭</button></div></div>`;
  document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
  wrap.querySelectorAll('[data-author-restore]').forEach(button=>button.onclick=()=>{
   const revision=data.revisions.find(row=>row.id===button.dataset.authorRestore);
   authorForm('恢复为新版本',`<p class="modal-help">原有版本继续保留。恢复后，旧审稿和依赖旧原句的资料需要复核。</p><pre class="prompt-preview">${esc(revision.body||'')}</pre>`,async()=>{
    await durableOperation(`/api/chapters/${encodeURIComponent(c.id)}/restore-revision`,'POST',{revision_id:revision.id});
    wrap.remove();render();toast('已经恢复为新版本');
   },'确认恢复为新版本');
  });
 }catch(error){toast(`历史读取失败：${error.message}`)}
};

markdownExport=async()=>{
 try{
  if(!backendOnline)throw new Error('连接恢复后才能核验当前终稿；现在可以先导出稿件 JSON');
  const gate=await verifiedFinalGate();
  if(!gate.allowed){await showFinalizationCheck();return}
  const override=gate.override;const headers=override?.reason?{'X-Moyu-Export-Override':encodeURIComponent(override.reason)}:{};
  const response=await fetch('/api/export/markdown',{headers});
  if(!response.ok){const error=await response.json();throw new Error(error.issues?.join('；')||error.error||'终稿导出未完成')}
  authorDownloadBlob(exportFilename('md'),await response.blob());toast('已导出经过当前稿核验的 Markdown');
 }catch(error){toast(error.message)}
};

document.querySelector('#markdownExportBtn').onclick=()=>markdownExport();
document.querySelector('#epubExportBtn').onclick=async()=>{if(await syncBackend())epubExport();else toast('当前稿件需要先保存或合并')};
document.querySelector('#exportBtn').onclick=actions.exportManuscript;
document.querySelector('#fileInput').onchange=async event=>{
 const file=event.target.files?.[0];event.target.value='';if(!file)return;
 try{
  if(file.size>50*1024*1024)throw new Error('稿件包超过 50 MB，请使用完整备份恢复');
  const imported=normalizeState(JSON.parse(await file.text()));if(!imported)throw new Error('稿件包格式不正确，原作品保持原样');
  authorForm('导入稿件预览',`<p class="modal-help">《${esc(imported.project.title)}》 · ${imported.chapters.length} 章 ·
  ${imported.chapters.reduce((n,c)=>n+Array.from(c.body).length,0).toLocaleString()} 字</p>
  <p class="modal-help">将替换当前作品的稿件内容。原有完整作品会先创建备份；稿件 JSON 不含完整历史和任务。</p>
  <label class="confirmation-check"><input type="checkbox" id="importConfirm" required>确认替换当前作品稿件</label>`,async w=>{
   if(!w.querySelector('#importConfirm').checked)throw new Error('请先确认替换');
   await durableOperation('/api/backups','POST',{});
   const payload={...imported,project:{...imported.project,id:state.project.id},version:confirmedState.version,
    expected_head:confirmedState.head_revision??null,full_state:true};
   await durableOperation('/api/state','PUT',payload);activeChapter=state.chapters[0]?.id;view='editor';render();toast('稿件已导入并保存');
  },'备份后导入');
 }catch(error){toast(error.message)}
};

function authorBind(){
 authorSyncPortableScope();
 if(view==='backups'){
  authorRenderPortablePending();
  if(!authorPortableDialog&&!authorPortablePending()&&authorAbandonedPortablePreviews().length)
   authorReleasePortablePreviews().then(authorRenderPortablePending).catch(()=>authorRenderPortablePending());
 }
 if(view==='assistant')authorBindAssistant();
 if(view==='settings'&&!authorIsHubConnectionsMode())globalThis.MoyuAgentSettings?.mount(document.querySelector('#agentSettingsHost'));
 if(view==='editor'){
  authorBindWorkbench();
  const body=document.querySelector('#chapterBody');
  if(body){
   body.oninput=()=>authorEditBody(body.value);
   body.onselect=captureSelection;body.onkeyup=captureSelection;body.onmouseup=captureSelection;
   body.addEventListener('keydown',event=>{
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='z'&&!event.isComposing){
     event.preventDefault();authorUndo(event.shiftKey);
    }
   });
  }
  authorBindEditorPreferences(body);
  document.querySelectorAll('[data-format]').forEach(button=>{
   button.onmousedown=event=>event.preventDefault();button.onclick=()=>authorFormat(button.dataset.format);
  });
  document.querySelector('[data-editor-undo]')?.addEventListener('click',()=>authorUndo());
  document.querySelector('[data-editor-redo]')?.addEventListener('click',()=>authorUndo(true));
  document.querySelector('#aiRevise')?.addEventListener('click',reviseAI);
  document.querySelector('#aiOriginal')?.addEventListener('click',showOriginalCandidate);
  authorUpdateUndoControls();
  if(authorFinishing)document.querySelector('[data-action="finishChapter"]')?.setAttribute('disabled','');
 }
 if(view==='plot'){
  document.querySelectorAll('[data-plot-edit]').forEach(button=>button.onclick=()=>{
   const stage=button.dataset.plotStage,index=Number(button.dataset.plotIndex),raw=state.plot[stage][index];
   authorPlotForm(typeof raw==='string'?{text:raw}:raw,stage,index);
  });
  document.querySelectorAll('[data-plot-move]').forEach(button=>button.onclick=()=>{
   const raw=state.plot[button.dataset.plotStage][Number(button.dataset.plotIndex)];authorPlotLifecycle(typeof raw==='string'?{text:raw}:raw);
  });
 }
 if(view==='memory')document.querySelectorAll('[data-memory-source]').forEach(button=>button.onclick=()=>authorJumpToEvidence(state.memory.find(m=>m.id===button.dataset.memorySource)));
 if(view==='story'){
  const panel=[...document.querySelectorAll('.story-panel-wide')].find(el=>el.querySelector('h3')?.textContent==='人物状态知识范围');
  if(panel){
   const add=document.createElement('button');add.className='ghost-btn';add.textContent='＋ 人物状态';add.onclick=()=>authorCharacterStateForm();
   panel.querySelector('.panel-title')?.append(add);
   const rows=panel.querySelectorAll('.scope-review-row');
   rows.forEach((row,index)=>{const item=storyMap.character_states?.[index];if(!item)return;const button=document.createElement('button');button.className='ghost-btn';button.textContent='编辑';button.onclick=()=>authorCharacterStateForm(item);row.append(button)});
  }
 }
}

function authorCharacterStateForm(item){
 const x=item||{};const scope=x.knowledge_scope||{};
 authorForm(item?'编辑人物状态':'新增人物状态',`<label>人物<select id="stateEntity">${storyEntityOptions(x.entity_id)}</select></label>
 <label>变化项目<input id="stateAttribute" value="${esc(x.attribute||'')}" placeholder="例如：位置、伤势、持有物"></label>
 <label>当前状态<textarea id="stateValue">${esc(typeof x.value==='string'?x.value:JSON.stringify(x.value||''))}</textarea></label>
 <div class="plan-grid"><label>从第几章开始有效<input id="stateStart" type="number" min="1" value="${chapterNumberFromScope(x.valid_start)||Math.max(1,state.chapters.findIndex(c=>c.id===activeChapter)+1)}"></label>
 <label>到第几章结束（可空）<input id="stateEnd" type="number" min="1" value="${chapterNumberFromScope(x.valid_end)||''}"></label>
 <label>资料性质<select id="stateMode">${[['world_truth','已发生事实'],['character_belief','人物认知'],['narrator','叙述者已知'],['inference','推测'],['author_plan','作者计划']].map(([value,label])=>`<option value="${value}" ${scope.epistemic_mode===value?'selected':''}>${label}</option>`).join('')}</select></label>
 <label>哪些人物知道<select id="stateKnown" multiple size="3">${storyEntityMultiOptions(scope.known_by||[])}</select></label></div>`,async w=>{
  const value=id=>w.querySelector('#'+id).value;const known=[...w.querySelector('#stateKnown').selectedOptions].map(option=>option.value);
  if(!value('stateAttribute').trim()||!value('stateValue').trim())throw new Error('请填写变化项目和当前状态');
  if(value('stateMode')==='character_belief'&&!known.length)throw new Error('人物认知需要选出知情人物');
  const start=Number(value('stateStart')),end=value('stateEnd')?Number(value('stateEnd')):null;
  if(end!==null&&end<start)throw new Error('结束章节不能早于开始章节');
  await durableOperation(item?`/api/character-states/${encodeURIComponent(item.id)}`:'/api/character-states',item?'PATCH':'POST',{
   entity_id:value('stateEntity'),attribute:value('stateAttribute').trim(),value_json:JSON.stringify(value('stateValue')),
   valid_start:String(start),valid_end:end===null?null:String(end),
   knowledge_scope_json:{branches:[state.branch_id||'main'],available_from:String(start),epistemic_mode:value('stateMode'),known_by:known}});
  storyLoaded=false;await actions.refreshStory(true);toast('人物状态与知情范围已保存');
 });
}

const AUTHOR_THEME_KEY='moyu.ui.theme';
const AUTHOR_THEMES=[
 {id:'light',label:'浅白',color:'#f5f7f9',icon:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>'},
 {id:'paper',label:'宣纸',color:'#f3ede3',icon:'<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>'},
 {id:'dark',label:'暗夜',color:'#0e1318',icon:'<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'}
];
function authorReadTheme(){
 try{
  const saved=localStorage.getItem(AUTHOR_THEME_KEY);
  return AUTHOR_THEMES.some(item=>item.id===saved)?saved:'light';
 }catch{return 'light'}
}
function authorApplyTheme(themeId){
 const entry=AUTHOR_THEMES.find(item=>item.id===themeId)||AUTHOR_THEMES[0];
 if(entry.id==='light')delete document.documentElement.dataset.theme;
 else document.documentElement.dataset.theme=entry.id;
 const meta=document.querySelector('meta[name="theme-color"]');
 if(meta)meta.setAttribute('content',entry.color);
 const button=document.querySelector('#themeToggleBtn');
 if(button){
  button.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${entry.icon}</svg><span class="theme-switcher-label">${entry.label}</span>`;
  button.dataset.theme=entry.id;
 }
}
authorApplyTheme(authorReadTheme());
document.querySelector('#themeToggleBtn')?.addEventListener('click',()=>{
 const current=authorReadTheme();
 const index=AUTHOR_THEMES.findIndex(item=>item.id===current);
 const next=AUTHOR_THEMES[(index+1)%AUTHOR_THEMES.length].id;
 try{localStorage.setItem(AUTHOR_THEME_KEY,next)}catch{}
 authorApplyTheme(next);
});

/* ========== Studio 逐条红绿改稿差分引擎 ========== */
const MoyuStudioDiff=(()=>{
 function splitSegments(text,paragraphOnly=false){
  const source=String(text??'');
  if(!source)return [];
  const paragraphs=source.match(/[^\n]*\n+|[^\n]+$/g)||[source];
  if(paragraphOnly)return paragraphs;
  const out=[];
  for(const para of paragraphs){
   const parts=para.match(/[^。！？；!?;…\n]+[。！？；!?;…]*\n*|\n+/g);
   if(parts&&parts.length)out.push(...parts);
   else out.push(para);
  }
  return out;
 }
 function lcsOps(a,b){
  const m=a.length,n=b.length;
  const dp=Array.from({length:m+1},()=>new Int32Array(n+1));
  for(let i=m-1;i>=0;i-=1){
   const row=dp[i],next=dp[i+1],ai=a[i];
   for(let j=n-1;j>=0;j-=1){
    row[j]=ai===b[j]?next[j+1]+1:Math.max(next[j],row[j+1]);
   }
  }
  const ops=[];
  let i=0,j=0;
  while(i<m&&j<n){
   if(a[i]===b[j]){ops.push({type:'equal',text:a[i]});i+=1;j+=1}
   else if(dp[i+1][j]>=dp[i][j+1]){ops.push({type:'del',text:a[i]});i+=1}
   else{ops.push({type:'add',text:b[j]});j+=1}
  }
  while(i<m){ops.push({type:'del',text:a[i]});i+=1}
  while(j<n){ops.push({type:'add',text:b[j]});j+=1}
  return ops;
 }
 function buildHunks(beforeText,afterText){
  const before=String(beforeText??''),after=String(afterText??'');
  if(before===after)return before?[{id:'h0',type:'equal',before,after,choice:'accept'}]:[];
  let segA=splitSegments(before,false),segB=splitSegments(after,false);
  if(segA.length*segB.length>120000){
   segA=splitSegments(before,true);segB=splitSegments(after,true);
  }
  if(segA.length*segB.length>120000){
   return [{id:'h0',type:'change',before,after,choice:'accept'}];
  }
  const ops=lcsOps(segA,segB),hunks=[];
  let pendingDel='',pendingAdd='',eqBuf='';
  const flushEq=()=>{if(eqBuf){hunks.push({id:'h'+hunks.length,type:'equal',before:eqBuf,after:eqBuf,choice:'accept'});eqBuf=''}};
  const flushChange=()=>{
   if(pendingDel||pendingAdd){
    hunks.push({id:'h'+hunks.length,type:'change',before:pendingDel,after:pendingAdd,choice:'accept'});
    pendingDel='';pendingAdd='';
   }
  };
  for(const op of ops){
   if(op.type==='equal'){flushChange();eqBuf+=op.text}
   else{flushEq();if(op.type==='del')pendingDel+=op.text;else pendingAdd+=op.text}
  }
  flushChange();flushEq();
  return hunks;
 }
 function compose(hunks){
  return (hunks||[]).map(item=>item.type==='change'&&item.choice==='reject'?item.before:item.after).join('');
 }
 return {splitSegments,buildHunks,compose};
})();
globalThis.MoyuStudioDiff=MoyuStudioDiff;

showCandidateDifference=function(draft,opts={}){
 const source=draft.source;const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const before=source.mode==='append'?'（在原稿末尾添加）':source.range?.quote||'';
 const diffOrigin=source.mode==='append'?'':before;
 const target={outline:'故事总纲',scene:'本章场景计划',summary:'章节回顾与下一章任务',check:'本章审稿记录',brainstorm:'创意方向'}[draft.task]||'选中正文';
 const useHunks=source.mode!=='structure';
 const hunks=useHunks?MoyuStudioDiff.buildHunks(diffOrigin,draft.text):[];
 const changeHunks=hunks.filter(item=>item.type==='change');
 const currentMerged=()=>useHunks&&changeHunks.length?MoyuStudioDiff.compose(hunks):draft.text;
 wrap.innerHTML=`<div class="modal candidate-modal"><h3>确认${source.mode==='structure'?target:'改稿'}</h3>
 <p class="modal-help">《${esc(chapter(source.chapter_id)?.title||'来源章节')}》 · ${source.mode==='structure'?target:`字符 ${source.range.start}—${source.range.end}`}</p>
 ${changeHunks.length?`<section class="studio-diff-panel" aria-label="逐条红绿改稿审校">
  <div class="studio-diff-head"><span class="studio-diff-summary" data-diff-summary></span><div class="studio-diff-bulk"><button type="button" class="ghost-btn" data-diff-all="accept">全部接受</button><button type="button" class="ghost-btn" data-diff-all="reject">全部保留原文</button></div></div>
  <div class="studio-diff-list" data-diff-list></div>
 </section>`:''}
 <div class="candidate-columns"><section><h4>修改前</h4><pre>${esc(before)}</pre></section><section><h4>候选内容</h4><pre data-merged-preview>${esc(draft.text)}</pre></section></div>
 <div class="modal-actions"><button class="ghost-btn" data-close>继续比较</button><button class="primary-btn" data-apply>确认采纳</button></div></div>`;
 document.body.append(wrap);
 const previewEl=wrap.querySelector('[data-merged-preview]');
 const applyBtn=wrap.querySelector('[data-apply]');
 function renderDiffPanel(){
  if(!changeHunks.length)return;
  const acceptedCount=changeHunks.filter(item=>item.choice==='accept').length;
  const rejectedCount=changeHunks.length-acceptedCount;
  const summary=wrap.querySelector('[data-diff-summary]');
  if(summary)summary.textContent=`共 ${changeHunks.length} 处改动 · 已选接受 ${acceptedCount} 处 · 保留原文 ${rejectedCount} 处`;
  const list=wrap.querySelector('[data-diff-list]');
  if(list){
   let idx=0;
   list.innerHTML=hunks.map(item=>{
    if(item.type==='equal'){
     const snippet=item.before.trim();
     if(!snippet)return '';
     const short=snippet.length>72?snippet.slice(0,34)+' …… '+snippet.slice(-28):snippet;
     return `<div class="studio-diff-context">${esc(short)}</div>`;
    }
    idx+=1;
    const isAccept=item.choice==='accept';
    return `<article class="studio-diff-hunk" data-hunk-id="${esc(item.id)}" data-choice="${esc(item.choice)}">
     <div class="studio-diff-hunk-bar"><span>第 ${idx} 处${item.before&&item.after?'修改':item.after?'新增':'删除'}</span><div class="studio-diff-hunk-actions">
      <button type="button" class="studio-diff-btn" data-hunk-id="${esc(item.id)}" data-hunk-choice="accept" data-active="${isAccept}" aria-pressed="${isAccept}">✓ 接受</button>
      <button type="button" class="studio-diff-btn" data-hunk-id="${esc(item.id)}" data-hunk-choice="reject" data-active="${!isAccept}" aria-pressed="${!isAccept}">✕ 保留原文</button>
     </div></div>
     <div class="studio-diff-lines">${item.before?`<div class="studio-diff-del">- ${esc(item.before)}</div>`:''}${item.after?`<div class="studio-diff-add">+ ${esc(item.after)}</div>`:''}</div>
    </article>`;
   }).join('');
   list.querySelectorAll('[data-hunk-choice]').forEach(btn=>btn.onclick=()=>{
    const targetHunk=hunks.find(item=>item.id===btn.dataset.hunkId);
    if(!targetHunk)return;
    targetHunk.choice=btn.dataset.hunkChoice;
    renderDiffPanel();
   });
  }
  const merged=currentMerged();
  if(previewEl)previewEl.textContent=merged;
  const noEffectiveChange=acceptedCount===0;
  if(applyBtn&&!adopting)applyBtn.disabled=noEffectiveChange;
 }
 wrap.querySelectorAll('[data-diff-all]').forEach(btn=>btn.onclick=()=>{
  const choice=btn.dataset.diffAll;
  changeHunks.forEach(item=>{item.choice=choice});
  renderDiffPanel();
 });
 renderDiffPanel();
 wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 applyBtn.onclick=async()=>{
  if(adopting||draft.decision==='accepted')return;
  const chosenText=currentMerged();
  if(changeHunks.length&&changeHunks.every(item=>item.choice==='reject'))return toast('请至少接受一处改动，或点击“继续比较”关闭');
  adopting=true;applyBtn.disabled=true;displayCandidate(draft);
  try{
   const current=chapter(source.chapter_id);
   if(source.project_id!==requestedProject||source.branch_id!==(state.branch_id||'main')||!current||
    current.revision_id!==source.source_revision_id||await sha256(current.body)!==source.source_body_hash)throw new Error('原稿在比较期间有变化，请重新生成');
   const replacement=source.mode==='append'?`${current.body?'\n\n':''}${chosenText}`:chosenText;
   let structured=draft.structured;
   if(source.mode==='structure'&&chosenText!==draft.originalText){
    try{structured=JSON.parse(chosenText)}catch{throw new Error('结构候选格式有误，请保持字段完整或重新生成')}
   }
   const result=await durableOperation(`${API_BASE}/ai/runs/${encodeURIComponent(draft.ai_run_id)}/apply`,'POST',{
    ...source,source_body_hash:source.source_body_hash,start:source.range.start,end:source.range.end,range:source.range,
    replacement,structured,candidate_hash:await sha256(chosenText),decision:chosenText===draft.originalText?'accepted':'edited',
    expected_head:confirmedState?.head_revision,reason:chosenText===draft.text?'作者查看差异后确认采纳':'作者逐条筛选差异后确认采纳'});
   if(result.applied===false&&!result.idempotent)throw new Error('候选未应用，当前稿件保持原样');
   draft.decision='accepted';persistCandidates();rememberCandidateView(null);wrap.remove();render();
   if(typeof opts?.onApplied==='function'){try{opts.onApplied({draft,result,chosenText})}catch{}}
   toast(result.idempotent?'这份候选已采纳过':'候选已经保存');
  }catch(error){toast(`采纳未完成：${error.message}`);applyBtn.disabled=false}
  finally{adopting=false;displayCandidate(activeCandidate())}
 };
};

/* ========== Studio 文内查找替换、段落速跳与实时创作统计 ========== */
const authorSessionBaselines=new Map();
function authorUpdateReadingMeta(){
 const bodyEl=document.querySelector('#chapterBody'),metaEl=document.querySelector('#studioReadingMeta'),c=chapter();
 if(!bodyEl||!metaEl||!c)return;
 const text=bodyEl.value||'';
 const chars=Array.from(text.replace(/\s/g,'')).length;
 const paragraphs=text.split(/\n+/).filter(line=>line.trim()).length;
 const minutes=chars?Math.max(1,Math.ceil(chars/450)):0;
 const key=`${requestedProject}:${state.branch_id||'main'}:${c.id}`;
 if(!authorSessionBaselines.has(key))authorSessionBaselines.set(key,chars);
 const delta=chars-authorSessionBaselines.get(key);
 const deltaBadge=delta!==0?`<span class="studio-session-delta">本次 ${delta>0?'+':''}${delta} 字</span>`:'';
 metaEl.innerHTML=`<span>${paragraphs} 段</span><span>·</span><span>约 ${minutes} 分钟读完</span>${deltaBadge}`;
}
function authorScrollTextareaToIndex(textarea,index){
 if(!textarea)return;
 const total=Math.max(1,(textarea.value||'').length);
 const ratio=Math.max(0,Math.min(1,index/total));
 textarea.scrollTop=Math.max(0,Math.round(ratio*(textarea.scrollHeight-textarea.clientHeight)));
}
function authorBindStudioEditorTools(){
 const bodyEl=document.querySelector('#chapterBody');
 if(!bodyEl)return;
 authorUpdateReadingMeta();
 bodyEl.addEventListener('input',authorUpdateReadingMeta);

 const findBtn=document.querySelector('[data-studio-find]');
 const findBar=document.querySelector('#studioFindBar');
 const findInput=document.querySelector('#studioFindQuery');
 const replaceInput=document.querySelector('#studioReplaceValue');
 const countEl=document.querySelector('#studioFindCount');
 let matches=[],activeIndex=-1;
 function recomputeMatches(selectCurrent=false){
  const q=findInput?.value||'';
  matches=[];
  if(q){
   const hay=(bodyEl.value||'').toLowerCase(),needle=q.toLowerCase();
   let pos=0;
   while((pos=hay.indexOf(needle,pos))!==-1){matches.push(pos);pos+=Math.max(1,needle.length)}
  }
  if(!matches.length){activeIndex=-1;if(countEl)countEl.textContent=q?'0 处':'0 处';return}
  if(activeIndex<0||activeIndex>=matches.length)activeIndex=0;
  if(countEl)countEl.textContent=`${activeIndex+1} / ${matches.length}`;
  if(selectCurrent){
   const start=matches[activeIndex],end=start+q.length;
   bodyEl.focus();bodyEl.setSelectionRange(start,end);authorScrollTextareaToIndex(bodyEl,start);
  }
 }
 function toggleFindBar(open){
  if(!findBar||!findBtn)return;
  const next=typeof open==='boolean'?open:findBar.hidden;
  findBar.hidden=!next;findBtn.setAttribute('aria-pressed',String(next));
  if(next){
   const sel=(bodyEl.value||'').slice(bodyEl.selectionStart||0,bodyEl.selectionEnd||0).trim();
   if(sel&&sel.length<=60&&!sel.includes('\n')&&findInput&&!findInput.value)findInput.value=sel;
   recomputeMatches(false);
   findInput?.focus();findInput?.select();
  }
 }
 findBtn?.addEventListener('click',()=>toggleFindBar());
 findBar?.querySelector('[data-find-close]')?.addEventListener('click',()=>{toggleFindBar(false);bodyEl.focus()});
 findInput?.addEventListener('input',()=>{activeIndex=0;recomputeMatches(false)});
 findInput?.addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();if(!matches.length)recomputeMatches(false);if(matches.length){activeIndex=(activeIndex+(event.shiftKey?-1:1)+matches.length)%matches.length;recomputeMatches(true)}}
  if(event.key==='Escape'){event.preventDefault();toggleFindBar(false);bodyEl.focus()}
 });
 findBar?.querySelector('[data-find-prev]')?.addEventListener('click',()=>{
  if(!matches.length)recomputeMatches(false);
  if(matches.length){activeIndex=(activeIndex-1+matches.length)%matches.length;recomputeMatches(true)}
 });
 findBar?.querySelector('[data-find-next]')?.addEventListener('click',()=>{
  if(!matches.length)recomputeMatches(false);
  if(matches.length){activeIndex=(activeIndex+1)%matches.length;recomputeMatches(true)}
 });
 findBar?.querySelector('[data-replace-one]')?.addEventListener('click',()=>{
  const q=findInput?.value||'',rep=replaceInput?.value??'';
  if(!q)return;
  recomputeMatches(false);
  if(!matches.length)return toast('当前正文没有找到匹配文字');
  const start=matches[activeIndex],end=start+q.length;
  bodyEl.value=bodyEl.value.slice(0,start)+rep+bodyEl.value.slice(end);
  bodyEl.dispatchEvent(new Event('input',{bubbles:true}));
  bodyEl.focus();bodyEl.setSelectionRange(start,start+rep.length);
  recomputeMatches(false);
  toast('已替换 1 处，支持撤销');
 });
 findBar?.querySelector('[data-replace-all]')?.addEventListener('click',()=>{
  const q=findInput?.value||'',rep=replaceInput?.value??'';
  if(!q)return;
  recomputeMatches(false);
  if(!matches.length)return toast('当前正文没有找到匹配文字');
  const count=matches.length;
  let out='',cursor=0;
  for(const pos of matches){out+=bodyEl.value.slice(cursor,pos)+rep;cursor=pos+q.length}
  out+=bodyEl.value.slice(cursor);
  bodyEl.value=out;
  bodyEl.dispatchEvent(new Event('input',{bubbles:true}));
  recomputeMatches(false);
  toast(`已全部替换 ${count} 处，支持撤销`);
 });

 const outlineBtn=document.querySelector('[data-studio-outline]');
 const outlineBar=document.querySelector('#studioOutlineBar');
 const outlineList=document.querySelector('#studioOutlineList');
 function renderOutline(){
  if(!outlineList)return;
  const text=bodyEl.value||'',items=[];
  let offset=0,paraNum=0;
  for(const line of text.split('\n')){
   const trimmed=line.trim();
   if(trimmed){
    paraNum+=1;
    const isScene=/^(\*\*\*|---|===|#{1,3}\s)/.test(trimmed);
    if(isScene||items.length<40){
     items.push({offset,label:isScene?'场景':`P${paraNum}`,preview:trimmed.slice(0,44)+(trimmed.length>44?'…':'')});
    }
   }
   offset+=line.length+1;
  }
  outlineList.innerHTML=items.length?items.map(item=>`<button type="button" class="studio-outline-item" data-jump="${item.offset}"><small>${esc(item.label)}</small><span>${esc(item.preview)}</span></button>`).join(''):'<p class="workbench-empty" style="margin:4px 0">当前正文为空，写下第一段后即可快速定位。</p>';
  outlineList.querySelectorAll('[data-jump]').forEach(btn=>btn.onclick=()=>{
   const pos=Number(btn.dataset.jump)||0;
   bodyEl.focus();bodyEl.setSelectionRange(pos,pos);authorScrollTextareaToIndex(bodyEl,pos);
  });
 }
 outlineBtn?.addEventListener('click',()=>{
  if(!outlineBar)return;
  const next=outlineBar.hidden;
  outlineBar.hidden=!next;outlineBtn.setAttribute('aria-pressed',String(next));
  if(next)renderOutline();
 });
 outlineBar?.querySelector('[data-outline-close]')?.addEventListener('click',()=>{
  if(!outlineBar||!outlineBtn)return;
  outlineBar.hidden=true;outlineBtn.setAttribute('aria-pressed','false');
 });
 bodyEl.addEventListener('input',()=>{if(outlineBar&&!outlineBar.hidden)renderOutline()});
 globalThis.__authorToggleStudioFind=toggleFindBar;
 globalThis.__authorFindInEditor=query=>{
  const q=String(query||'').trim();if(!q)return;
  toggleFindBar(true);
  if(findInput){findInput.value=q;recomputeMatches(true)}
 };
}

/* ========== Studio @ 快捷上下文引用引擎（写作总管 & 续写指令共用） ========== */
const MoyuStudioMention=(()=>{
 function collectItems(query=''){
  const q=String(query||'').trim().toLowerCase(),items=[];
  const records=Array.isArray(state.records)?state.records:[];
  records.filter(r=>r&&!r.archived&&r.name).forEach(r=>{
   const badge=r.type||'设定';
   items.push({key:'record:'+r.id,kind:'record',badge,title:r.name,
    subtitle:(r.description||'').replace(/\s+/g,' ').slice(0,60)||'作品设定卡',
    snippet:`[${badge}·${r.name}] ${(r.description||'').replace(/\s+/g,' ').slice(0,180)}`});
  });
  const plotEntries=[];
  if(Array.isArray(state.plot)){
   state.plot.forEach((p,idx)=>plotEntries.push({item:p,stageLabel:p?.stage||'伏笔',fallbackId:`arr-${idx}`}));
  }else if(state.plot&&typeof state.plot==='object'){
   for(const [stageKey,stageLabel] of [['setup','埋下线索'],['develop','推进中'],['payoff','已回收']]){
    const bucket=Array.isArray(state.plot[stageKey])?state.plot[stageKey]:[];
    bucket.forEach((p,idx)=>plotEntries.push({item:p,stageLabel,fallbackId:`${stageKey}-${idx}`}));
   }
  }
  plotEntries.forEach(({item,stageLabel,fallbackId})=>{
   if(!item||(typeof item==='object'&&item.archived))return;
   const text=typeof item==='string'?item.trim():String(item.text||item.title||'').trim();
   if(!text)return;
   const id=typeof item==='object'&&item.id?item.id:fallbackId;
   const shortTitle=text.length>26?text.slice(0,26)+'…':text;
   items.push({key:'plot:'+id,kind:'plot',badge:'伏笔',title:shortTitle,
    subtitle:`${stageLabel} · ${text.replace(/\s+/g,' ').slice(0,52)}`,
    snippet:`[伏笔(${stageLabel})] ${text.replace(/\s+/g,' ').slice(0,180)}`});
  });
  const chapters=Array.isArray(state.chapters)?state.chapters:[];
  chapters.filter(ch=>ch&&ch.title).forEach(ch=>{
   const len=Array.from((ch.body||'').replace(/\s/g,'')).length;
   const excerpt=(ch.body||'').replace(/\s+/g,' ').slice(0,120);
   items.push({key:'chapter:'+ch.id,kind:'chapter',badge:'章节',title:ch.title,
    subtitle:`${len} 字${ch.status?' · '+ch.status:''}`,
    snippet:`[章节·${ch.title}（${len}字）] ${excerpt||'暂无正文'}`});
  });
  if(!q)return items.slice(0,12);
  return items.filter(item=>item.title.toLowerCase().includes(q)||item.badge.toLowerCase().includes(q)||item.subtitle.toLowerCase().includes(q)).slice(0,12);
 }
 function attach({input,chipHost=null,triggerButton=null,onChange=null}={}){
  if(!input)return null;
  let mentions=[],open=false,activeIdx=0,candidates=[],triggerStart=-1;
  const popover=document.createElement('div');
  popover.className='studio-mention-popover';popover.setAttribute('role','listbox');popover.setAttribute('aria-label','引用作品资料');popover.hidden=true;
  document.body.append(popover);
  function positionPopover(){
   const rect=input.getBoundingClientRect();
   const popHeight=Math.min(248,popover.scrollHeight||200);
   const spaceAbove=rect.top;
   const top=spaceAbove>popHeight+12?rect.top-popHeight-6:Math.min(window.innerHeight-popHeight-8,rect.bottom+6);
   const left=Math.max(12,Math.min(rect.left,window.innerWidth-332));
   popover.style.top=`${Math.max(8,Math.round(top))}px`;
   popover.style.left=`${Math.round(left)}px`;
  }
  function close(){open=false;popover.hidden=true;triggerStart=-1;candidates=[]}
  function renderChips(){
   if(!chipHost)return;
   chipHost.innerHTML=mentions.map((item,i)=>`<span class="studio-mention-chip" data-mention-key="${esc(item.key)}"><small>${esc(item.badge)}</small><span>${esc(item.title)}</span><button type="button" data-remove-mention="${i}" aria-label="移除引用 ${esc(item.title)}">×</button></span>`).join('');
   chipHost.querySelectorAll('[data-remove-mention]').forEach(btn=>btn.onclick=()=>{
    mentions.splice(Number(btn.dataset.removeMention),1);renderChips();onChange?.(mentions);
   });
  }
  function choose(item){
   if(!item)return;
   const pos=input.selectionStart??input.value.length;
   const start=triggerStart>=0?triggerStart:pos;
   const insert=`@${item.title} `;
   input.value=input.value.slice(0,start)+insert+input.value.slice(pos);
   const caret=start+insert.length;
   input.focus();input.setSelectionRange(caret,caret);
   if(chipHost&&!mentions.some(m=>m.key===item.key)&&mentions.length<6){
    mentions.push(item);renderChips();
   }
   close();
   input.dispatchEvent(new Event('input',{bubbles:true}));
   onChange?.(mentions);
  }
  function renderPopover(){
   if(!candidates.length){
    popover.innerHTML='<div class="studio-mention-empty">没有匹配的人物、设定、伏笔或章节</div>';
   }else{
    if(activeIdx>=candidates.length)activeIdx=0;
    popover.innerHTML=candidates.map((item,idx)=>`<button type="button" class="studio-mention-option" role="option" data-mention-idx="${idx}" aria-selected="${idx===activeIdx}"><span class="studio-mention-badge">${esc(item.badge)}</span><span class="studio-mention-meta"><strong>${esc(item.title)}</strong><small>${esc(item.subtitle)}</small></span></button>`).join('');
    popover.querySelectorAll('[data-mention-idx]').forEach(btn=>{
     btn.onmousedown=e=>{e.preventDefault();choose(candidates[Number(btn.dataset.mentionIdx)])};
    });
   }
   popover.hidden=false;open=true;positionPopover();
  }
  function detectTrigger(){
   const pos=input.selectionStart??input.value.length;
   const before=input.value.slice(0,pos);
   const match=before.match(/(?:^|[\s，。！？、；：(\[（【])@([^\s@]{0,24})$/);
   if(!match){close();return}
   triggerStart=pos-match[1].length-1;
   candidates=collectItems(match[1]);
   activeIdx=0;
   renderPopover();
  }
  input.addEventListener('input',detectTrigger);
  input.addEventListener('keydown',event=>{
   if(!open)return;
   if(event.key==='ArrowDown'){event.preventDefault();if(candidates.length){activeIdx=(activeIdx+1)%candidates.length;renderPopover()}}
   else if(event.key==='ArrowUp'){event.preventDefault();if(candidates.length){activeIdx=(activeIdx-1+candidates.length)%candidates.length;renderPopover()}}
   else if((event.key==='Enter'||event.key==='Tab')&&!event.metaKey&&!event.ctrlKey&&!event.isComposing&&candidates.length){
    event.preventDefault();event.stopPropagation();choose(candidates[activeIdx]);
   }else if(event.key==='Escape'){event.preventDefault();close()}
  });
  triggerButton?.addEventListener('click',()=>{
   if(input.disabled)return;
   const pos=input.selectionStart??input.value.length;
   const needSpace=pos>0&&!/\s/.test(input.value[pos-1]);
   const addition=(needSpace?' ':'')+'@';
   input.value=input.value.slice(0,pos)+addition+input.value.slice(pos);
   const next=pos+addition.length;
   input.focus();input.setSelectionRange(next,next);
   detectTrigger();
  });
  const onOutside=event=>{if(open&&!popover.contains(event.target)&&event.target!==input&&event.target!==triggerButton)close()};
  document.addEventListener('pointerdown',onOutside);
  return {
   getMentions:()=>mentions.slice(),
   clear:()=>{mentions=[];renderChips();close()},
   formatContextBlock:()=>mentions.length?'【提及的作品资料】\n'+mentions.map(item=>'- '+item.snippet).join('\n'):'',
   destroy:()=>{close();popover.remove();document.removeEventListener('pointerdown',onOutside)}
  };
 }
 return {collectItems,attach};
})();
globalThis.MoyuStudioMention=MoyuStudioMention;

let authorInstructionMentionController=null;
function authorBindInstructionMentions(){
 authorInstructionMentionController?.destroy();
 authorInstructionMentionController=null;
 const instruction=document.querySelector('#aiInstruction');
 if(instruction)authorInstructionMentionController=MoyuStudioMention.attach({input:instruction});
}

/* ========== Studio 自定义题材设定卡模板引擎 ========== */
const MoyuStudioCardTemplates=(()=>{
 const BUILTIN=[
  {id:'char-general',name:'人物·通用卡',type:'人物',builtin:true,fields:[
   {key:'身份阵营',placeholder:'例如：夜航船舵手 / 城防暗桩'},
   {key:'性格特征',placeholder:'外冷内热、极重承诺'},
   {key:'核心欲望',placeholder:'此刻最想得到或守住什么'},
   {key:'弱点与秘密',placeholder:'一旦暴露就会陷入危机的软肋'},
   {key:'外貌与习惯',placeholder:'标志性穿着、口癖或小动作'}
  ]},
  {id:'char-xuanhuan',name:'玄幻·修士卡',type:'人物',builtin:true,fields:[
   {key:'当前境界',placeholder:'例如：金丹初期 / 化神巅峰'},
   {key:'所属宗门',placeholder:'青云剑宗内门'},
   {key:'主修功法',placeholder:'太虚剑诀（第三重）'},
   {key:'本命法宝',placeholder:'青冥古剑（残缺）'},
   {key:'隐藏机缘',placeholder:'尚未暴露的底牌或血脉'}
  ]},
  {id:'char-mystery',name:'悬疑·嫌疑人',type:'人物',builtin:true,fields:[
   {key:'表面身份',placeholder:'古董修复师 / 受害者合伙人'},
   {key:'作案动机',placeholder:'利益冲突、旧怨或灭口需求'},
   {key:'不在场证明',placeholder:'案发当晚声称在哪里、谁能作证'},
   {key:'关键破绽',placeholder:'证词或物证上的矛盾点'},
   {key:'知情秘密',placeholder:'只有他知道的隐情'}
  ]},
  {id:'char-romance',name:'言情·情感卡',type:'人物',builtin:true,fields:[
   {key:'人设反差',placeholder:'表面克制禁欲，私下极度护短'},
   {key:'心动触发点',placeholder:'什么瞬间会动摇心防'},
   {key:'情感顾虑',placeholder:'原生家庭、身份悬殊或旧伤'},
   {key:'相处雷区',placeholder:'绝不能触碰的底线'},
   {key:'关系节点',placeholder:'初遇→试探→破防→双向奔赴'}
  ]},
  {id:'place-world',name:'地点·场景卡',type:'地点',builtin:true,fields:[
   {key:'地理位置',placeholder:'雾港第七码头北侧'},
   {key:'视觉与氛围',placeholder:'常年浓雾、铁锈味、煤油灯影'},
   {key:'核心规则',placeholder:'入夜宵禁、无通行令不得靠岸'},
   {key:'控制势力',placeholder:'港务司与盐帮共治'},
   {key:'关键出入口',placeholder:'潮落时露出的旧排水暗道'}
  ]},
  {id:'item-clue',name:'物品·法宝/线索',type:'物品',builtin:true,fields:[
   {key:'品阶分类',placeholder:'关键物证 / 地阶法宝 / 密信'},
   {key:'外形细节',placeholder:'铜钥匙齿间卡着未干红泥'},
   {key:'核心能力',placeholder:'开启旧库房或触发隐藏机关'},
   {key:'使用代价',placeholder:'每次动用损耗灵力或留下痕迹'},
   {key:'当前归属',placeholder:'第一章起由主角贴身保管'}
  ]}
 ];
 function storageKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default-project';
  return `moyu.studio.cardTemplates:${pid}`;
 }
 function loadCustom(){
  try{
   const parsed=JSON.parse(localStorage.getItem(storageKey())||'[]');
   return Array.isArray(parsed)?parsed.filter(t=>t&&t.id&&t.name&&Array.isArray(t.fields)):[];
  }catch{return []}
 }
 function saveCustom(list){
  try{localStorage.setItem(storageKey(),JSON.stringify(list))}catch{}
 }
 function listAll(){return [...BUILTIN,...loadCustom()]}
 function addCustom({name,type,fields}){
  const cleanName=String(name||'').trim().slice(0,32);
  const cleanType=String(type||'其他').trim().slice(0,24)||'其他';
  const cleanFields=(Array.isArray(fields)?fields:[])
   .map(f=>typeof f==='string'?{key:f.trim().slice(0,24),placeholder:''}:{key:String(f?.key||'').trim().slice(0,24),placeholder:String(f?.placeholder||'').trim().slice(0,60)})
   .filter(f=>f.key);
  if(!cleanName||!cleanFields.length)return null;
  const custom=loadCustom();
  const entry={id:'custom-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,6),name:cleanName,type:cleanType,builtin:false,fields:cleanFields.slice(0,12)};
  custom.push(entry);saveCustom(custom);return entry;
 }
 function removeCustom(id){
  const next=loadCustom().filter(item=>item.id!==id);saveCustom(next);return next;
 }
 function parseDescription(raw){
  const text=String(raw||'').replace(/\r\n?/g,'\n');
  const lines=text.split('\n');
  const fields=[];const rest=[];
  let inHeader=true;
  for(let i=0;i<lines.length;i+=1){
   const line=lines[i];
   if(inHeader){
    const match=line.match(/^【([^】\n]{1,28})】\s*(.*)$/);
    if(match){fields.push({key:match[1].trim(),value:match[2].trim()});continue}
    if(!line.trim()&&fields.length)continue;
    if(line.trim()==='---'&&fields.length){inHeader=false;continue}
    inHeader=false;
   }
   rest.push(line);
  }
  return {fields,freeText:rest.join('\n').trim()};
 }
 function serializeDescription(fields,freeText){
  const lines=(fields||[])
   .map(item=>({key:String(item?.key||'').trim(),value:String(item?.value||'').trim()}))
   .filter(item=>item.key&&item.value)
   .map(item=>`【${item.key}】${item.value}`);
  const free=String(freeText||'').trim();
  if(!lines.length)return free;
  if(!free)return lines.join('\n');
  return `${lines.join('\n')}\n---\n${free}`;
 }
 return {BUILTIN,listAll,loadCustom,addCustom,removeCustom,parseDescription,serializeDescription};
})();
globalThis.MoyuStudioCardTemplates=MoyuStudioCardTemplates;

let authorWorldFilterType='全部';
views.world=function(){
 const allRecords=Array.isArray(state.records)?state.records:[];
 const types=['全部',...new Set(allRecords.map(r=>r.type||'其他'))];
 if(!types.includes(authorWorldFilterType))authorWorldFilterType='全部';
 const filtered=authorWorldFilterType==='全部'?allRecords:allRecords.filter(r=>(r.type||'其他')===authorWorldFilterType);
 const chips=types.map(t=>`<button type="button" class="studio-filter-chip" data-world-type="${esc(t)}" aria-pressed="${authorWorldFilterType===t}">${esc(t)}<small>${t==='全部'?allRecords.length:allRecords.filter(r=>(r.type||'其他')===t).length}</small></button>`).join('');
 const cards=filtered.map(r=>{
  const parsed=MoyuStudioCardTemplates.parseDescription(r.description);
  const fieldsHtml=parsed.fields.length?`<dl class="studio-card-fields">${parsed.fields.slice(0,6).map(f=>`<div><dt>${esc(f.key)}</dt><dd>${esc(f.value)}</dd></div>`).join('')}</dl>`:'';
  const bodyHtml=parsed.freeText?`<p>${esc(parsed.freeText)}</p>`:(!parsed.fields.length?'<p class="workbench-empty" style="margin:0">暂无描述</p>':'');
  return `<article class="record-card"><span class="record-tag">${esc(r.type)}</span><h4>${esc(r.name)}</h4>${Array.isArray(r.aliases)&&r.aliases.length?`<small class="record-aliases">别名：${esc(r.aliases.join('、'))}</small>`:''}${fieldsHtml}${bodyHtml}<small class="record-scope">${esc(recordScopeLabel(r))}</small><div class="knowledge-card-actions"><button class="ghost-btn" data-record="${safeId(r.id)}">编辑</button><button class="ghost-btn" data-record-knowledge="${safeId(r.id)}">关联与原文</button><button class="ghost-btn danger-btn" data-record-delete="${safeId(r.id)}">移入回收站</button></div></article>`;
 }).join('');
 return `<div class="view-head"><div><h2>设定库</h2><p>按题材模板结构化管理人物、功法、线索与地点，每条设定自动同步进 AI 上下文。</p></div><div class="view-head-actions"><button type="button" class="ghost-btn" data-studio-batch-extract>📥 从章节提炼设定</button><button type="button" class="ghost-btn" data-studio-recycle-bin>🗑 回收站</button><button type="button" class="ghost-btn" data-studio-templates>🧩 卡片模板</button><button class="primary-btn" data-action="newRecord">＋ 新建设定</button></div></div>${allRecords.length?`<div class="studio-filter-bar" role="group" aria-label="按类型筛选设定">${chips}</div>`:''}<div class="record-grid">${cards||'<div class="empty">还没有设定卡片。点右上角“＋ 新建设定”并挑选一个题材模板开始吧。</div>'}</div>`;
};

function authorOpenTemplateManager(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 function renderManager(){
  const all=MoyuStudioCardTemplates.listAll();
  const listHtml=all.map(t=>`<article class="studio-tpl-item"><div><strong>${esc(t.name)}</strong><span class="record-tag">${esc(t.type)}</span>${t.builtin?'<small class="studio-tpl-badge">内置</small>':'<small class="studio-tpl-badge studio-tpl-badge--custom">自定义</small>'}<p>${esc(t.fields.map(f=>f.key).join(' · '))}</p></div>${t.builtin?'':`<button type="button" class="ghost-btn danger-btn" data-tpl-delete="${esc(t.id)}">删除</button>`}</article>`).join('');
  wrap.innerHTML=`<div class="modal studio-tpl-modal"><h3>题材设定卡模板</h3><p class="modal-help">选用或自建题材模板后，新建设定会自动出现对应结构化字段，保存时直接写入设定并供 AI 阅读。</p>
  <div class="studio-tpl-list">${listHtml}</div>
  <form class="studio-tpl-create" data-tpl-form><h4>＋ 新建自定义模板</h4>
   <div class="settings-fields"><label>模板名称<input id="tplName" placeholder="例如：科幻·机甲卡 / 权谋·朝堂官职" required></label><label>对应设定类型<input id="tplType" placeholder="例如：物品 / 势力 / 人物" value="设定"></label></div>
   <label>字段清单（每行一个字段名，最多 12 个）<textarea id="tplFields" rows="4" placeholder="型号代号&#10;核心能源&#10;武装配置&#10;驾驶限制" required></textarea></label>
   <div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button><button type="submit" class="primary-btn">保存新模板</button></div>
  </form></div>`;
  wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
  wrap.querySelectorAll('[data-tpl-delete]').forEach(btn=>btn.onclick=()=>{
   MoyuStudioCardTemplates.removeCustom(btn.dataset.tplDelete);renderManager();toast('自定义模板已删除');
  });
  wrap.querySelector('[data-tpl-form]').onsubmit=e=>{
   e.preventDefault();
   const name=wrap.querySelector('#tplName').value.trim();
   const type=wrap.querySelector('#tplType').value.trim()||'设定';
   const lines=wrap.querySelector('#tplFields').value.split(/[\n,，、]/).map(s=>s.trim()).filter(Boolean);
   const created=MoyuStudioCardTemplates.addCustom({name,type,fields:lines});
   if(!created)return toast('请填写模板名称和至少 1 个字段');
   renderManager();toast(`模板“${created.name}”已保存`);
  };
 }
 document.body.append(wrap);renderManager();
}

function authorBindWorldView(){
 document.querySelectorAll('[data-world-type]').forEach(btn=>btn.onclick=()=>{
  authorWorldFilterType=btn.dataset.worldType;render();
 });
 document.querySelector('[data-studio-templates]')?.addEventListener('click',authorOpenTemplateManager);
 document.querySelector('[data-studio-recycle-bin]')?.addEventListener('click',()=>authorOpenRecycleBinModal());
 document.querySelector('[data-studio-batch-extract]')?.addEventListener('click',()=>{if(typeof authorOpenBatchExtractModal==='function')authorOpenBatchExtractModal()});
 document.querySelectorAll('[data-record-delete]').forEach(btn=>btn.onclick=()=>authorDeleteRecordToRecycle(btn.dataset.recordDelete));
}

const authorOriginalEditRecord=editRecord;
editRecord=function(id){
 authorOriginalEditRecord(id);
 const forms=document.querySelectorAll('.author-form');
 const form=forms[forms.length-1];
 const descEl=form?.querySelector('#recordDesc');
 const typeEl=form?.querySelector('#recordType');
 if(!form||!descEl||!typeEl||form.querySelector('.studio-template-section'))return;
 const templates=MoyuStudioCardTemplates.listAll();
 const parsed=MoyuStudioCardTemplates.parseDescription(descEl.value);
 let activeTpl=null;
 if(parsed.fields.length){
  const existingKeys=new Set(parsed.fields.map(f=>f.key));
  activeTpl=templates.find(t=>t.fields.some(f=>existingKeys.has(f.key)))||null;
 }
 const section=document.createElement('div');
 section.className='studio-template-section';
 const descLabel=descEl.previousElementSibling;
 if(descLabel&&descLabel.tagName==='LABEL')descLabel.before(section);
 else descEl.before(section);
 const fieldValues=new Map(parsed.fields.map(f=>[f.key,f.value]));
 let freeNotes=parsed.freeText;

 function syncToDesc(){
  const ordered=[];
  const seen=new Set();
  if(activeTpl){
   activeTpl.fields.forEach(f=>{seen.add(f.key);const val=fieldValues.get(f.key)||'';if(val.trim())ordered.push({key:f.key,value:val.trim()})});
  }
  fieldValues.forEach((val,key)=>{if(!seen.has(key)&&val.trim())ordered.push({key,value:val.trim()})});
  descEl.value=MoyuStudioCardTemplates.serializeDescription(ordered,freeNotes);
 }
 function renderTemplateSection(){
  const pills=templates.map(t=>`<button type="button" class="studio-tpl-pill" data-pick-tpl="${esc(t.id)}" aria-pressed="${activeTpl?.id===t.id}">${esc(t.name)}</button>`).join('');
  const fieldsToShow=activeTpl?activeTpl.fields.slice():[];
  fieldValues.forEach((val,key)=>{if(val&&!fieldsToShow.some(f=>f.key===key))fieldsToShow.push({key,placeholder:''})});
  const fieldsHtml=fieldsToShow.length?`<div class="studio-tpl-fields-grid">${fieldsToShow.map(f=>`<label><span>${esc(f.key)}</span><input type="text" data-tpl-field="${esc(f.key)}" value="${esc(fieldValues.get(f.key)||'')}" placeholder="${esc(f.placeholder||'填写'+f.key)}"></label>`).join('')}</div>`:'';
  section.innerHTML=`<div class="studio-tpl-bar"><span class="studio-tpl-title">题材结构模板（可选）</span><div class="studio-tpl-pills">${pills}</div></div>${fieldsHtml}`;
  section.querySelectorAll('[data-pick-tpl]').forEach(btn=>btn.onclick=()=>{
   const chosen=templates.find(t=>t.id===btn.dataset.pickTpl)||null;
   activeTpl=activeTpl?.id===chosen?.id?null:chosen;
   if(activeTpl&&!id&&(!typeEl.value.trim()||typeEl.value.trim()==='人物'))typeEl.value=activeTpl.type;
   renderTemplateSection();
  });
  section.querySelectorAll('[data-tpl-field]').forEach(input=>{
   input.oninput=()=>{
    fieldValues.set(input.dataset.tplField,input.value);
    syncToDesc();
   };
  });
 }
 descEl.addEventListener('input',()=>{
  const re=MoyuStudioCardTemplates.parseDescription(descEl.value);
  freeNotes=re.freeText;
 });
 renderTemplateSection();
 const nameInput=form.querySelector('#recordName');
 if(id&&nameInput&&nameInput.value.trim()&&!form.querySelector('[data-record-global-rename]')){
  const renameBtn=document.createElement('button');
  renameBtn.type='button';renameBtn.className='ghost-btn studio-rename-link-btn';
  renameBtn.dataset.recordGlobalRename=id;
  renameBtn.textContent='🔁 联动修改全书正文中的该名称';
  renameBtn.onclick=()=>authorOpenGlobalReplaceModal({initialFind:nameInput.value.trim(),recordId:id});
  nameInput.closest('label')?.after(renameBtn);
 }
};

/* ========== Studio 可拖拽缩放交互式人物关系画布 ========== */
const MoyuStudioGraph=(()=>{
 function computeCircleLayout(nodes,width=820,height=440){
  const list=Array.isArray(nodes)?nodes:[];
  const map=new Map();
  if(!list.length)return map;
  if(list.length===1){map.set(list[0].id,{x:Math.round(width/2),y:Math.round(height/2)});return map}
  const cx=width/2,cy=height/2;
  const rx=Math.max(150,Math.min(width*0.36,120+list.length*24));
  const ry=Math.max(115,Math.min(height*0.35,90+list.length*16));
  list.forEach((node,i)=>{
   const angle=(-Math.PI/2)+(2*Math.PI*i)/list.length;
   map.set(node.id,{x:Math.round(cx+rx*Math.cos(angle)),y:Math.round(cy+ry*Math.sin(angle))});
  });
  return map;
 }
 function computeEdgePath(from,to,curveOffset=0){
  const dx=to.x-from.x,dy=to.y-from.y,dist=Math.hypot(dx,dy)||1;
  const ux=dx/dist,uy=dy/dist;
  const edgeT=(hw,hh)=>Math.min(hw/Math.max(1e-6,Math.abs(ux)),hh/Math.max(1e-6,Math.abs(uy)));
  const tStart=Math.min(edgeT(71,27),dist*0.42);
  const tEnd=Math.min(edgeT(76,31),dist*0.44);
  const startX=from.x+ux*tStart,startY=from.y+uy*tStart;
  const endX=to.x-ux*tEnd,endY=to.y-uy*tEnd;
  const mx=(startX+endX)/2-uy*curveOffset,my=(startY+endY)/2+ux*curveOffset;
  return {d:`M ${startX.toFixed(1)} ${startY.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}`,labelX:mx,labelY:my-7};
 }
 return {computeCircleLayout,computeEdgePath};
})();
globalThis.MoyuStudioGraph=MoyuStudioGraph;

async function authorEnhanceStoryGraph(){
 let wrap=document.querySelector('.story-graph-wrap');
 if(!wrap){
  const graphPanel=[...document.querySelectorAll('.story-panel-wide')].find(sec=>sec.querySelector('h3')?.textContent?.trim()==='关系图谱');
  if(graphPanel){
   const emptyBox=graphPanel.querySelector('.empty');
   wrap=document.createElement('div');
   wrap.className='story-graph-wrap';
   if(emptyBox)emptyBox.replaceWith(wrap);else graphPanel.append(wrap);
  }
 }
 if(!wrap)return;
 const relationships=Array.isArray(storyMap?.relationships)?storyMap.relationships:[];
 if(typeof MoyuStudioObsidianGraph!=='undefined'&&backendOnline&&location.protocol!=='file:'){
  authorDestroyStoryGraph();
  if(wrap._obsidianGraphDestroy){try{wrap._obsidianGraphDestroy()}catch{}wrap._obsidianGraphDestroy=null}
  const mySeq=authorStoryGraphSeq,myPid=requestedProject,myBid=state?.branch_id||'main';
  wrap.classList.add('studio-graph-interactive','studio-obs-embed-wrap');
  wrap.innerHTML='<div class="studio-obs-loading">正在加载全书物理关系图谱…</div>';
  try{
   const cid=chapter()?.id||'';
   const qs=cid?`?chapter_id=${encodeURIComponent(cid)}`:'';
   const graphData=await authorJSON('/api/studio/wiki/graph'+qs,{headers:{'X-Moyu-Project':myPid,'X-Moyu-Branch':myBid}});
   if(mySeq!==authorStoryGraphSeq||!wrap.isConnected||requestedProject!==myPid||(state?.branch_id||'main')!==myBid)return;
   authorChainGraphCache=graphData;
   const inst=MoyuStudioObsidianGraph.mount(wrap,{
    graph:graphData,
    initialPreset:'core',
    compact:true,
    onOpenNote:node=>{
     if(typeof authorOpenChainMemoryModal==='function')authorOpenChainMemoryModal({initialNodeId:node.id,initialMode:'note'});
    },
    onOpenChapter:cidJump=>{
     if(cidJump){activeChapter=cidJump;storage.set(cacheKey(':active'),cidJump);view='editor';render()}
    },
    onGraphUpdated:nextG=>{
     authorChainGraphCache=nextG;
     void authorRefreshTopChainBadge(true);
     if(typeof actions?.refreshStory==='function')void actions.refreshStory(true);
    },
    onOpenFullModal:()=>authorOpenChainMemoryModal({initialMode:'graph'})
   });
   authorStoryGraphInst=inst;
   wrap._obsidianGraphDestroy=()=>{if(authorStoryGraphInst===inst)authorStoryGraphInst=null;inst?.destroy?.()};
   return;
  }catch{}
 }
 if(!relationships.length)return;
 const nodes=[];const seen=new Set();const degree=new Map();
 relationships.forEach(rel=>{
  const fId=String(rel.from_entity_id||rel.from_name||''),tId=String(rel.to_entity_id||rel.to_name||'');
  if(fId)degree.set(fId,(degree.get(fId)||0)+1);
  if(tId)degree.set(tId,(degree.get(tId)||0)+1);
  [[rel.from_entity_id,rel.from_name,rel.from_kind],[rel.to_entity_id,rel.to_name,rel.to_kind]].forEach(([id,name,kind])=>{
   const key=String(id||name||'');if(!key||seen.has(key))return;seen.add(key);
   nodes.push({id:key,name:name||'未命名设定',kind:kind||'设定',recordId:state.records?.some(r=>r.id===key)?key:null});
  });
 });
 if(!nodes.length)return;
 const W=840,H=460;
 const layoutKey=`moyu.studio.graphLayout:${requestedProject||'default'}:${state.branch_id||'main'}`;
 const positions=MoyuStudioGraph.computeCircleLayout(nodes,W,H);
 try{
  const saved=JSON.parse(localStorage.getItem(layoutKey)||'null');
  if(saved&&typeof saved==='object'){
   nodes.forEach(n=>{
    const p=saved[n.id];
    if(p&&Number.isFinite(p.x)&&Number.isFinite(p.y))positions.set(n.id,{x:p.x,y:p.y});
   });
  }
 }catch{}
 function persistLayout(){
  const obj={};positions.forEach((v,k)=>{obj[k]={x:Math.round(v.x),y:Math.round(v.y)}});
  try{localStorage.setItem(layoutKey,JSON.stringify(obj))}catch{}
 }
 let zoom=1,panX=0,panY=0,selectedNodeId=null;
 const kindTone=kind=>{
  if(/人物|角色/.test(kind))return 'character';
  if(/势力|组织|宗门/.test(kind))return 'faction';
  if(/地点|场景/.test(kind))return 'place';
  return 'item';
 };
 wrap.classList.add('studio-graph-interactive');
 wrap.innerHTML=`<div class="studio-graph-toolbar" role="toolbar" aria-label="关系画布控制">
  <div class="studio-graph-tools-left">
   <button type="button" class="ghost-btn" data-graph-zoom="in" title="放大">＋</button>
   <span class="studio-graph-zoom-label" data-graph-zoom-label>100%</span>
   <button type="button" class="ghost-btn" data-graph-zoom="out" title="缩小">－</button>
   <button type="button" class="ghost-btn" data-graph-fit title="居中适配">适配画布</button>
   <button type="button" class="ghost-btn" data-graph-reset title="重新环形排布">自动排布</button>
  </div>
  <span class="studio-graph-hint">拖拽卡片自由排布 · 拖拽空白平移 · 双击卡片编辑设定</span>
 </div>
 <div class="studio-graph-stage"><svg class="story-graph studio-graph-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="可拖拽人物关系图谱">
  <defs><marker id="story-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z"></path></marker></defs>
  <g class="studio-graph-viewport" data-graph-viewport><g data-graph-edges></g><g data-graph-nodes></g></g>
 </svg></div>
 <div class="studio-graph-inspector" data-graph-inspector hidden></div>
 <p class="story-graph-note">画布位置自动保存在本机；连线文字为已保存的关系类型，支持拖拽节点、缩放画布与点击高亮关联。</p>`;

 const svg=wrap.querySelector('svg.story-graph');
 const viewport=wrap.querySelector('[data-graph-viewport]');
 const edgesGroup=wrap.querySelector('[data-graph-edges]');
 const nodesGroup=wrap.querySelector('[data-graph-nodes]');
 const zoomLabel=wrap.querySelector('[data-graph-zoom-label]');
 const inspector=wrap.querySelector('[data-graph-inspector]');

 function applyTransform(){
  viewport.setAttribute('transform',`translate(${panX.toFixed(1)},${panY.toFixed(1)}) scale(${zoom.toFixed(3)})`);
  zoomLabel.textContent=`${Math.round(zoom*100)}%`;
 }
 function incidentIds(nodeId){
  const set=new Set([nodeId]);
  relationships.forEach(rel=>{
   const f=String(rel.from_entity_id||rel.from_name||''),t=String(rel.to_entity_id||rel.to_name||'');
   if(f===nodeId)set.add(t);
   if(t===nodeId)set.add(f);
  });
  return set;
 }
 function renderInspector(){
  if(!selectedNodeId){inspector.hidden=true;inspector.innerHTML='';return}
  const node=nodes.find(n=>n.id===selectedNodeId);if(!node){inspector.hidden=true;return}
  const rels=relationships.filter(r=>String(r.from_entity_id||r.from_name||'')===node.id||String(r.to_entity_id||r.to_name||'')===node.id);
  const relSummary=rels.slice(0,4).map(r=>`${esc(r.from_name)} —${esc(r.relation_type||'相关')}→ ${esc(r.to_name)}`).join(' · ');
  inspector.hidden=false;
  inspector.innerHTML=`<div class="studio-graph-inspector-info"><strong>${esc(node.name)}</strong><span class="record-tag">${esc(node.kind)}</span><small>${relSummary||'暂无连线'}</small></div>
  <div class="studio-graph-inspector-actions">${node.recordId?`<button type="button" class="ghost-btn" data-graph-edit-record="${safeId(node.recordId)}">编辑设定卡</button><button type="button" class="ghost-btn" data-graph-knowledge="${safeId(node.recordId)}">关联与原文</button>`:''}<button type="button" class="ghost-btn" data-graph-clear>取消选中</button></div>`;
  inspector.querySelector('[data-graph-edit-record]')?.addEventListener('click',()=>editRecord(node.recordId));
  inspector.querySelector('[data-graph-knowledge]')?.addEventListener('click',()=>{if(typeof showRecordKnowledge==='function')showRecordKnowledge(node.recordId)});
  inspector.querySelector('[data-graph-clear]')?.addEventListener('click',()=>{selectedNodeId=null;draw();renderInspector()});
 }
 function draw(){
  const pairCount=new Map();
  const focusSet=selectedNodeId?incidentIds(selectedNodeId):null;
  edgesGroup.innerHTML=relationships.map(rel=>{
   const fId=String(rel.from_entity_id||rel.from_name||''),tId=String(rel.to_entity_id||rel.to_name||'');
   const from=positions.get(fId),to=positions.get(tId);if(!from||!to)return '';
   const pairKey=[fId,tId].sort().join('::');
   const seq=(pairCount.get(pairKey)||0);pairCount.set(pairKey,seq+1);
   const offset=seq===0?0:(seq%2===1?34:-34)*Math.ceil(seq/2);
   const geom=MoyuStudioGraph.computeEdgePath(from,to,offset);
   const active=!focusSet||(fId===selectedNodeId||tId===selectedNodeId);
   const label=String(rel.relation_type||'相关').slice(0,16);
   return `<g class="story-edge studio-graph-edge${active?'':' is-dimmed'}"><path d="${geom.d}" marker-end="url(#story-arrow)"></path><text x="${geom.labelX.toFixed(1)}" y="${geom.labelY.toFixed(1)}" text-anchor="middle">${esc(label)}</text></g>`;
  }).join('');
  nodesGroup.innerHTML=nodes.map(node=>{
   const p=positions.get(node.id);
   const active=!focusSet||focusSet.has(node.id);
   const isSel=selectedNodeId===node.id;
   const tone=kindTone(node.kind);
   return `<g class="story-node studio-graph-node studio-graph-node--${tone}${isSel?' is-selected':''}${active?'':' is-dimmed'}" data-graph-node="${esc(node.id)}" transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)})" tabindex="0">
    <title>${esc(node.name)} · ${esc(node.kind)}（${degree.get(node.id)||0} 条关系，可拖拽，双击编辑）</title>
    <rect x="-70" y="-26" width="140" height="52" rx="11"></rect>
    <rect class="studio-node-accent" x="-70" y="-26" width="5" height="52" rx="3"></rect>
    <text class="studio-node-name" x="2" y="-3" text-anchor="middle">${esc(String(node.name).slice(0,12))}</text>
    <text class="story-node-kind studio-node-kind" x="2" y="15" text-anchor="middle">${esc(String(node.kind).slice(0,8))} · ${degree.get(node.id)||0}连线</text>
   </g>`;
  }).join('');
  applyTransform();
 }

 function toSvgCoords(clientX,clientY){
  const rect=svg.getBoundingClientRect();
  const sx=(clientX-rect.left)*(W/Math.max(1,rect.width));
  const sy=(clientY-rect.top)*(H/Math.max(1,rect.height));
  return {sx,sy,wx:(sx-panX)/zoom,wy:(sy-panY)/zoom};
 }

 let dragState=null;
 svg.addEventListener('pointerdown',event=>{
  const nodeEl=event.target.closest?.('[data-graph-node]');
  const pt=toSvgCoords(event.clientX,event.clientY);
  if(nodeEl){
   const id=nodeEl.dataset.graphNode;
   const pos=positions.get(id);
   if(!pos)return;
   dragState={kind:'node',id,offsetX:pos.x-pt.wx,offsetY:pos.y-pt.wy,startX:event.clientX,startY:event.clientY,moved:false};
   svg.setPointerCapture?.(event.pointerId);
   event.preventDefault();
  }else{
   dragState={kind:'pan',startPanX:panX,startPanY:panY,startSx:pt.sx,startSy:pt.sy,moved:false};
   svg.setPointerCapture?.(event.pointerId);
  }
 });
 svg.addEventListener('pointermove',event=>{
  if(!dragState)return;
  const pt=toSvgCoords(event.clientX,event.clientY);
  if(dragState.kind==='node'){
   if(Math.hypot(event.clientX-dragState.startX,event.clientY-dragState.startY)>3)dragState.moved=true;
   positions.set(dragState.id,{x:pt.wx+dragState.offsetX,y:pt.wy+dragState.offsetY});
   draw();
  }else if(dragState.kind==='pan'){
   const dx=pt.sx-dragState.startSx,dy=pt.sy-dragState.startSy;
   if(Math.hypot(dx,dy)>3)dragState.moved=true;
   panX=dragState.startPanX+dx;panY=dragState.startPanY+dy;
   applyTransform();
  }
 });
 const finishDrag=event=>{
  if(!dragState)return;
  const stateSnap=dragState;dragState=null;
  try{svg.releasePointerCapture?.(event.pointerId)}catch{}
  if(stateSnap.kind==='node'){
   if(stateSnap.moved){persistLayout()}
   else{selectedNodeId=selectedNodeId===stateSnap.id?null:stateSnap.id;draw();renderInspector()}
  }else if(stateSnap.kind==='pan'&&!stateSnap.moved&&selectedNodeId){
   selectedNodeId=null;draw();renderInspector();
  }
 };
 svg.addEventListener('pointerup',finishDrag);
 svg.addEventListener('pointercancel',finishDrag);
 svg.addEventListener('dblclick',event=>{
  const nodeEl=event.target.closest?.('[data-graph-node]');
  if(!nodeEl)return;
  const node=nodes.find(n=>n.id===nodeEl.dataset.graphNode);
  if(node?.recordId)editRecord(node.recordId);
 });
 svg.addEventListener('wheel',event=>{
  if(!event.ctrlKey&&!event.metaKey)return;
  event.preventDefault();
  zoom=Math.max(0.55,Math.min(1.85,zoom*(event.deltaY<0?1.12:0.89)));
  applyTransform();
 },{passive:false});

 wrap.querySelector('[data-graph-zoom="in"]').onclick=()=>{zoom=Math.min(1.85,zoom+0.15);applyTransform()};
 wrap.querySelector('[data-graph-zoom="out"]').onclick=()=>{zoom=Math.max(0.55,zoom-0.15);applyTransform()};
 wrap.querySelector('[data-graph-fit]').onclick=()=>{zoom=1;panX=0;panY=0;applyTransform()};
 wrap.querySelector('[data-graph-reset]').onclick=()=>{
  const fresh=MoyuStudioGraph.computeCircleLayout(nodes,W,H);
  fresh.forEach((v,k)=>positions.set(k,v));
  zoom=1;panX=0;panY=0;persistLayout();draw();toast('已重置为环形布局');
 };
 draw();
}

/* ========== Studio 每日码字目标与近 12 周写作热力图 ========== */
const MoyuStudioWritingLog=(()=>{
 function dateKey(input=new Date()){
  const d=input instanceof Date?input:new Date(input);
  if(Number.isNaN(d.getTime()))return '';
  const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,'0'),day=String(d.getDate()).padStart(2,'0');
  return `${y}-${m}-${day}`;
 }
 function storageKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default-project';
  return `moyu.studio.writingLog:${pid}`;
 }
 function readData(){
  try{
   const parsed=JSON.parse(localStorage.getItem(storageKey())||'null');
   const goal=Number(parsed?.dailyGoal);
   const days=parsed?.days&&typeof parsed.days==='object'&&!Array.isArray(parsed.days)?parsed.days:{};
   return {dailyGoal:Number.isFinite(goal)&&goal>=100?Math.min(100000,Math.round(goal)):2000,days};
  }catch{return {dailyGoal:2000,days:{}}}
 }
 function writeData(data){
  try{localStorage.setItem(storageKey(),JSON.stringify(data))}catch{}
 }
 function setDailyGoal(goal){
  const clean=Math.max(100,Math.min(100000,Math.round(Number(goal)||2000)));
  const data=readData();data.dailyGoal=clean;writeData(data);return clean;
 }
 function recordDelta(delta,now=new Date()){
  const add=Math.round(Number(delta)||0);
  if(add<=0)return readData();
  const key=dateKey(now);if(!key)return readData();
  const data=readData();
  data.days[key]=(Number(data.days[key])||0)+add;
  writeData(data);
  return data;
 }
 function computeMetrics(days={},dailyGoal=2000,chapters=[],now=new Date()){
  const safeGoal=Math.max(100,Math.round(Number(dailyGoal)||2000));
  const todayDate=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  const todayStr=dateKey(todayDate);
  const merged={};
  Object.entries(days||{}).forEach(([k,v])=>{
   const num=Math.max(0,Math.round(Number(v)||0));
   if(num>0)merged[k]=num;
  });
  (Array.isArray(chapters)?chapters:[]).forEach(ch=>{
   const key=dateKey(ch?.updated);
   if(!key||key===todayStr||Object.prototype.hasOwnProperty.call(merged,key))return;
   const len=Array.from(String(ch?.body||'').replace(/\s/g,'')).length;
   if(len>0)merged[key]=(merged[key]||0)+len;
  });
  const todayWords=merged[todayStr]||0;
  const pct=Math.min(100,Math.round((todayWords/safeGoal)*100));
  let weekWords=0;
  for(let i=0;i<7;i+=1){
   const d=new Date(todayDate);d.setDate(todayDate.getDate()-i);
   weekWords+=merged[dateKey(d)]||0;
  }
  let streak=0;
  const startOffset=todayWords>0?0:1;
  for(let i=startOffset;i<365;i+=1){
   const d=new Date(todayDate);d.setDate(todayDate.getDate()-i);
   if((merged[dateKey(d)]||0)>0)streak+=1;
   else break;
  }
  const cells=[];
  let activeDays=0;
  for(let i=83;i>=0;i-=1){
   const d=new Date(todayDate);d.setDate(todayDate.getDate()-i);
   const key=dateKey(d);
   const count=merged[key]||0;
   if(count>0)activeDays+=1;
   const ratio=count/safeGoal;
   const level=count<=0?0:ratio>=1?4:ratio>=0.65?3:ratio>=0.3?2:1;
   cells.push({date:key,words:count,level,isToday:i===0});
  }
  return {todayStr,todayWords,dailyGoal:safeGoal,pct,weekWords,streak,activeDays,cells};
 }
 return {dateKey,readData,setDailyGoal,recordDelta,computeMetrics};
})();
globalThis.MoyuStudioWritingLog=MoyuStudioWritingLog;

views.dashboard=function(){
 const totalWords=words();
 const doneCount=state.chapters.filter(c=>c.status==='完成').length;
 const pendingMem=state.memory.filter(m=>['待确认','candidate'].includes(m.status)).length;
 const bookPct=state.project.goal?Math.min(100,Math.round(totalWords/state.project.goal*100)):0;
 const prof=authorProjectProfile(requestedProject);
 const logData=MoyuStudioWritingLog.readData();
 const m=MoyuStudioWritingLog.computeMetrics(logData.days,logData.dailyGoal,state.chapters);
 const resumeChapter=state.chapters.find(c=>c.id===activeChapter)||state.chapters.slice().reverse()[0];
 const recentHtml=state.chapters.slice().reverse().slice(0,5).map(c=>`<div class="chapter-row" data-chapter="${safeId(c.id)}"><div class="chapter-number">${state.chapters.indexOf(c)+1}</div><div><strong>${esc(c.title)}</strong><small>${new Date(c.updated).toLocaleDateString('zh-CN')} · ${Array.from(String(c.body||'').replace(/\s/g,'')).length} 字</small></div><div class="chapter-status">${esc(c.status)}</div></div>`).join('')||'<div class="empty">还没有章节，点右上角开始写第一章。</div>';
 const heatCells=m.cells.map(cell=>`<span class="studio-heat-cell${cell.isToday?' is-today':''}" data-level="${cell.level}" title="${esc(cell.date)} · ${cell.words.toLocaleString()} 字" aria-label="${esc(cell.date)} 写作 ${cell.words} 字"></span>`).join('');
 const statusPill=state.project.book_status==='complete'?'<span class="studio-hub-pill is-complete">已完稿</span>':'<span class="studio-hub-pill">连载中</span>';
 return `<nav class="studio-pm-breadcrumb" aria-label="界面层级">
  <button type="button" data-hub-return>← 项目启动大厅</button>
  <span class="studio-pm-breadcrumb-sep" aria-hidden="true">/</span>
  <span>二级 · 写作项目管理</span>
  <span class="studio-pm-breadcrumb-sep" aria-hidden="true">/</span>
  <strong aria-current="page">《${esc(state.project.title)}》</strong>
 </nav>
 <div class="view-head"><div><h2>《${esc(state.project.title)}》 · 项目管理</h2><p>集中管理当前写作项目的档案规格、分卷大纲、章节进度、人物记忆与多智能体创作流程。</p></div><div class="view-head-actions">${resumeChapter?`<button type="button" class="primary-btn" data-dashboard-resume="${safeId(resumeChapter.id)}">✍️ 进入正文写作</button>`:''}<button type="button" class="ghost-btn" data-pm-edit-profile>⚙️ 编辑项目档案</button><button type="button" class="ghost-btn studio-wizard-launch" data-studio-book-wizard>✨ AI 开书补全</button>${state.project.book_status==='complete'?'':'<button class="ghost-btn" data-action="newChapter">＋ 新建章节</button>'}</div></div>
 <section class="studio-pm-profile-card" aria-label="当前写作项目档案与创作规格">
  <div class="studio-pm-profile-head">
   <div>
    <h3>当前项目档案与规格</h3>
    <div class="studio-pm-tags">
     ${statusPill}
     ${prof.channel?`<span class="studio-pm-tag is-accent">${esc(prof.channel)}</span>`:''}
     ${state.project.genre?`<span class="studio-pm-tag">${esc(state.project.genre)}</span>`:'<span class="studio-pm-tag">未设题材流派</span>'}
     ${prof.pov?`<span class="studio-pm-tag">${esc(prof.pov)}</span>`:'<span class="studio-pm-tag">未限定人称视角</span>'}
     ${(prof.tags||[]).slice(0,4).map(t=>`<span class="studio-pm-tag">#${esc(t)}</span>`).join('')}
    </div>
   </div>
   <div class="studio-pm-profile-actions">
    <button type="button" class="ghost-btn" data-pm-edit-profile>✏️ 修改书名 / 规格</button>
    <button type="button" class="ghost-btn" data-dashboard-jump="backups">📦 本书备份</button>
    <button type="button" class="ghost-btn" data-pm-quick-export>🚀 快速导出</button>
   </div>
  </div>
  <div class="studio-pm-specs-grid">
   <div class="studio-pm-spec"><small>核心主角</small><strong>${esc(prof.protagonist||'未填写')}</strong></div>
   <div class="studio-pm-spec"><small>叙事人称</small><strong>${esc(prof.pov||'暂未限定')}</strong></div>
   <div class="studio-pm-spec"><small>章节规划进度</small><strong>${state.chapters.length}${prof.target_chapters?` / ${prof.target_chapters} 章`:' 章'}（${doneCount} 完成）</strong></div>
   <div class="studio-pm-spec"><small>目标字数完成度</small><strong>${totalWords.toLocaleString()} / ${Number(state.project.goal||0).toLocaleString()}（${bookPct}%）</strong></div>
  </div>
  <div class="studio-pm-summary"><strong>一句话故事核心</strong><p>${esc(state.project.summary||'尚未填写本书简介。点击右上角「修改书名 / 规格」补充故事核心、流派与主角信息，便于 AI 长期紧扣主线。')}</p></div>
 </section>
 <section class="studio-pm-modules-grid" aria-label="本书五大工程模块总控台">
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">📐</span><span class="studio-pm-module-badge">蓝图大纲</span></div>
   <h4>创作规划与分卷</h4>
   <p>管理总纲、分卷脉络、章纲与场景细纲，一键生成实体章节。</p>
   <div class="studio-pm-module-actions"><button type="button" class="ghost-btn" data-dashboard-jump="blueprint">打开规划</button></div>
  </article>
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">📖</span><span class="studio-pm-module-badge">${doneCount}/${state.chapters.length} 章</span></div>
   <h4>章节工作台与连写</h4>
   <p>沉浸式写稿、AI 续写与划词精修、红绿对比采纳、历史版本回溯。</p>
   <div class="studio-pm-module-actions">${resumeChapter?`<button type="button" class="primary-btn" data-dashboard-resume="${safeId(resumeChapter.id)}">继续写作</button>`:'<button type="button" class="ghost-btn" data-dashboard-jump="editor">打开工作台</button>'}</div>
  </article>
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">🗂️</span><span class="studio-pm-module-badge">${state.records.length} 卡 · ${pendingMem} 待审</span></div>
   <h4>人物设定与记忆中枢</h4>
   <p>维护人物、势力、道具与长期正典记忆，防止长篇写偏写忘。</p>
   <div class="studio-pm-module-actions"><button type="button" class="ghost-btn" data-dashboard-jump="world">设定库</button><button type="button" class="ghost-btn" data-dashboard-jump="memory">记忆中枢</button></div>
  </article>
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">🤖</span><span class="studio-pm-module-badge">4 专家协作</span></div>
   <h4>智能体编辑部与提示词</h4>
   <p>4 位专家协同策划写稿审稿，并可一键切换 8 套墨屿大师提示词。</p>
   <div class="studio-pm-module-actions"><button type="button" class="ghost-btn" data-dashboard-jump="assistant">打开编辑部</button><button type="button" class="ghost-btn" data-dashboard-jump="prompts">提示词工坊</button></div>
  </article>
  <article class="studio-pm-module-card">
   <div class="studio-pm-module-head"><span class="studio-pm-module-icon" aria-hidden="true">🛡️</span><span class="studio-pm-module-badge">审校与交付</span></div>
   <h4>一致性体检与出版</h4>
   <p>检测人物状态、时间线与伏笔回收，随时导出 TXT / Word / EPUB。</p>
   <div class="studio-pm-module-actions"><button type="button" class="ghost-btn" data-dashboard-jump="consistency">全书体检</button><button type="button" class="ghost-btn" data-dashboard-jump="story">节奏诊断</button></div>
  </article>
 </section>
 ${authorOnboardingCard()}
 <div class="stats">
  <div class="stat-card"><div class="stat-label">全书总字数</div><div class="stat-value">${totalWords.toLocaleString()}</div><div class="stat-note">全书目标 ${Number(state.project.goal||0).toLocaleString()} 字</div></div>
  <div class="stat-card"><div class="stat-label">章节数</div><div class="stat-value">${state.chapters.length}</div><div class="stat-note">${doneCount} 章已完成</div></div>
  <div class="stat-card"><div class="stat-label">设定卡片</div><div class="stat-value">${state.records.length}</div><div class="stat-note">人物、地点与其他设定</div></div>
  <div class="stat-card"><div class="stat-label">全书进度</div><div class="stat-value">${bookPct}%</div><div class="stat-note">按全书目标字数计算</div></div>
 </div>
 <div class="dashboard-grid">
  <section class="panel"><div class="panel-title"><h3>最近章节</h3><span>${state.chapters.length} 个章节</span></div><div class="chapter-list">${recentHtml}</div></section>
  <section class="panel studio-rhythm-panel">
   <div class="panel-title"><div><h3>今日码字目标与写作热力图</h3><p class="panel-subtitle">近 12 周共活跃 ${m.activeDays} 天 · 近 7 天累计 ${m.weekWords.toLocaleString()} 字</p></div><button type="button" class="ghost-btn studio-goal-edit-btn" data-studio-goal-btn>调整日目标</button></div>
   <div class="studio-goal-summary">
    <div class="studio-goal-numbers"><strong>${m.todayWords.toLocaleString()}</strong><span>/ ${m.dailyGoal.toLocaleString()} 字（${m.pct}%）</span></div>
    <span class="studio-streak-pill" title="按每日新增字数统计连续写作天数">${m.streak>0?`连续写作 ${m.streak} 天`:'今天开始打卡'}</span>
   </div>
   <div class="studio-goal-bar" role="progressbar" aria-valuenow="${m.pct}" aria-valuemin="0" aria-valuemax="100" aria-label="今日码字进度"><span style="width:${m.pct}%"></span></div>
   <div class="studio-heatmap-wrap">
    <div class="studio-heatmap-grid" role="img" aria-label="近12周每日写作热力图">${heatCells}</div>
    <div class="studio-heatmap-legend"><span>12 周前</span><span class="studio-heatmap-scale">少 <i data-level="0"></i><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i> 多</span><span>今天</span></div>
   </div>
   <div class="studio-rhythm-shortcuts">
    ${resumeChapter?`<button type="button" class="ghost-btn" data-dashboard-resume="${safeId(resumeChapter.id)}">回到《${esc(resumeChapter.title)}》</button>`:''}
    <button type="button" class="ghost-btn" data-dashboard-jump="story">📊 全书节奏与人物诊断</button>
    <button type="button" class="ghost-btn" data-dashboard-jump="consistency">全书一致性体检</button>
    <button type="button" class="ghost-btn" data-dashboard-jump="plot">打开伏笔看板</button>
   </div>
  </section>
 </div>`;
};

function authorBindDashboardView(){
 document.querySelectorAll('[data-hub-return]').forEach(btn=>btn.onclick=()=>authorExitToProjectHub());
 document.querySelectorAll('[data-pm-edit-profile]').forEach(btn=>btn.onclick=()=>authorOpenProjectProfileModal(requestedProject));
 document.querySelectorAll('[data-pm-quick-export]').forEach(btn=>btn.onclick=()=>document.querySelector('#studioQuickExportBtn')?.click());
 document.querySelectorAll('[data-dashboard-resume]').forEach(btn=>btn.onclick=()=>{
  activeChapter=btn.dataset.dashboardResume;storage.set(cacheKey(':active'),activeChapter);view='editor';render();
 });
 document.querySelectorAll('[data-dashboard-jump]').forEach(btn=>btn.onclick=()=>{
  view=btn.dataset.dashboardJump;render();
 });
 document.querySelector('[data-studio-goal-btn]')?.addEventListener('click',()=>{
  const current=MoyuStudioWritingLog.readData().dailyGoal;
  const wrap=authorForm('设置每日写作目标',`<p class="modal-help">设定你希望每天完成的字数目标，仪表盘会自动统计当日完成度、连更天数与热力图深浅。</p>
  <div class="studio-goal-presets">${[1000,2000,3000,5000].map(n=>`<button type="button" class="ghost-btn" data-goal-preset="${n}">${n.toLocaleString()} 字/天</button>`).join('')}</div>
  <label>自定义每日目标（字）<input id="studioDailyGoalInput" type="number" min="100" max="100000" step="100" value="${current}" required></label>`,async w=>{
   const val=Number(w.querySelector('#studioDailyGoalInput').value);
   if(!Number.isFinite(val)||val<100||val>100000)throw new Error('请输入 100 到 100,000 之间的字数目标');
   const saved=MoyuStudioWritingLog.setDailyGoal(val);
   render();toast(`每日写作目标已更新为 ${saved.toLocaleString()} 字`);
  },'保存目标');
  wrap.querySelectorAll('[data-goal-preset]').forEach(btn=>btn.onclick=()=>{
   wrap.querySelector('#studioDailyGoalInput').value=btn.dataset.goalPreset;
  });
 });
}

/* ========== Studio 伏笔三栏拖拽看板与大纲拖拽排布 ========== */
const MoyuStudioReorder=(()=>{
 const STAGES=['setup','develop','payoff'];
 function reorderList(items,fromIndex,toIndex){
  const list=Array.isArray(items)?items.slice():[];
  if(!list.length)return list;
  const from=Number(fromIndex),to=Math.max(0,Math.min(list.length-1,Number(toIndex)));
  if(!Number.isInteger(from)||from<0||from>=list.length||!Number.isInteger(to)||from===to)return list;
  const [moved]=list.splice(from,1);
  list.splice(to,0,moved);
  return list;
 }
 function moveChapter(volumes,fromVolId,fromIndex,toVolId,toIndex){
  const next=(Array.isArray(volumes)?volumes:[]).map(v=>({...v,chapters:Array.isArray(v.chapters)?v.chapters.slice():[]}));
  const src=next.find(v=>String(v.id)===String(fromVolId));
  const dst=next.find(v=>String(v.id)===String(toVolId));
  const from=Number(fromIndex);
  if(!src||!dst||!Number.isInteger(from)||from<0||from>=src.chapters.length)return next;
  const [moved]=src.chapters.splice(from,1);
  if(toIndex===null||toIndex===undefined||!Number.isInteger(Number(toIndex))){
   dst.chapters.push(moved);
  }else{
   const clamped=Math.max(0,Math.min(dst.chapters.length,Number(toIndex)));
   dst.chapters.splice(clamped,0,moved);
  }
  return next;
 }
 function stepStage(stage,delta){
  const idx=STAGES.indexOf(stage);
  if(idx<0)return null;
  const nextIdx=idx+Number(delta||0);
  return nextIdx>=0&&nextIdx<STAGES.length?STAGES[nextIdx]:null;
 }
 return {STAGES,reorderList,moveChapter,stepStage};
})();
globalThis.MoyuStudioReorder=MoyuStudioReorder;

let authorPlotBusy=false;
const authorPlotStageLabels={setup:'埋下线索',develop:'推进中',payoff:'已回收'};
async function authorMovePlotStage(fromStage,fromIndex,toStage){
 if(authorPlotBusy||!fromStage||!toStage||fromStage===toStage)return;
 const list=state.plot?.[fromStage];
 if(!Array.isArray(list)||fromIndex<0||fromIndex>=list.length)return;
 const raw=list[fromIndex];
 const item=typeof raw==='string'?{id:'',text:raw,stage:fromStage}:raw;
 if(!item?.text)return;
 authorPlotBusy=true;
 try{
  if(item.id&&backendOnline){
   await durableOperation(`/api/plot/${encodeURIComponent(item.id)}`,'PATCH',{stage:toStage,text:item.text});
   storyLoaded=false;
  }else{
   list.splice(fromIndex,1);
   state.plot[toStage]??=[];
   state.plot[toStage].push({...item,id:item.id||crypto.randomUUID(),stage:toStage});
   save();
   if(backendOnline)await syncBackend();
  }
  render();
  toast(`已移至「${authorPlotStageLabels[toStage]||toStage}」`);
 }catch(error){
  toast(`伏笔移动未完成：${error.message}`);
 }finally{
  authorPlotBusy=false;
 }
}

async function authorArchivePlotItem(stage,index){
 if(authorPlotBusy)return;
 const list=state.plot?.[stage];
 if(!Array.isArray(list)||index<0||index>=list.length)return;
 const raw=list[index];
 const item=typeof raw==='string'?{id:'',text:raw,stage}:raw;
 if(!confirm(`确认归档这条伏笔吗？\n\n${String(item.text||'').slice(0,120)}\n\n归档后将从看板隐藏，正文与历史记录保留。`))return;
 authorPlotBusy=true;
 try{
  if(item.id&&backendOnline){
   await durableOperation(`/api/plot/${encodeURIComponent(item.id)}`,'DELETE',{reason:'author archived from plot kanban'});
   storyLoaded=false;
  }else{
   list.splice(index,1);
   save();
   if(backendOnline)await syncBackend();
  }
  render();
  toast('伏笔已归档');
 }catch(error){
  toast(`伏笔归档失败：${error.message}`);
 }finally{
  authorPlotBusy=false;
 }
}

function authorBindPlotKanban(){
 const filter=document.querySelector('#studioPlotFilter');
 if(filter){
  filter.oninput=()=>{
   const q=filter.value.trim().toLocaleLowerCase();
   document.querySelectorAll('.studio-plot-card').forEach(card=>{
    card.hidden=!!q&&!card.textContent.toLocaleLowerCase().includes(q);
   });
  };
 }
 document.querySelectorAll('[data-plot-step]').forEach(btn=>btn.onclick=()=>{
  authorMovePlotStage(btn.dataset.plotStage,Number(btn.dataset.plotIndex),btn.dataset.plotStep);
 });
 document.querySelectorAll('[data-plot-archive]').forEach(btn=>btn.onclick=()=>{
  authorArchivePlotItem(btn.dataset.plotStage,Number(btn.dataset.plotIndex));
 });
 document.querySelectorAll('[data-plot-chat]').forEach(btn=>btn.onclick=()=>{
  const stage=btn.dataset.plotChat,index=Number(btn.dataset.plotIndex);
  const raw=state.plot?.[stage]?.[index];
  const text=typeof raw==='string'?raw:raw?.text;
  if(!text)return;
  const label=authorPlotStageLabels[stage]||stage;
  const prompt=`请结合当前作品资料与前文进度，帮我围绕这条处于「${label}」阶段的伏笔给出 2 个具体的推进或回收构思（先讨论思路与反转代价，不要直接改写正文）：\n【伏笔】${text}`;
  if(globalThis.MoyuAgentChat?.fillDraft?.(prompt,{replace:false}))toast('已将伏笔带入右侧灵感助手');
  else toast('灵感助手暂不可用');
 });
 let dragging=null;
 document.querySelectorAll('.studio-plot-card').forEach(card=>{
  card.addEventListener('dragstart',event=>{
   dragging={stage:card.dataset.plotCardStage,index:Number(card.dataset.plotCardIndex)};
   card.classList.add('is-dragging');
   try{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',JSON.stringify(dragging))}catch{}
  });
  card.addEventListener('dragend',()=>{
   card.classList.remove('is-dragging');
   document.querySelectorAll('.studio-plot-col.is-drop-target').forEach(col=>col.classList.remove('is-drop-target'));
   dragging=null;
  });
 });
 document.querySelectorAll('[data-plot-col]').forEach(col=>{
  const targetStage=col.dataset.plotCol;
  col.addEventListener('dragover',event=>{
   if(!dragging||dragging.stage===targetStage)return;
   event.preventDefault();
   try{event.dataTransfer.dropEffect='move'}catch{}
   col.classList.add('is-drop-target');
  });
  col.addEventListener('dragleave',event=>{
   if(!col.contains(event.relatedTarget))col.classList.remove('is-drop-target');
  });
  col.addEventListener('drop',event=>{
   event.preventDefault();
   col.classList.remove('is-drop-target');
   let payload=dragging;
   if(!payload){try{payload=JSON.parse(event.dataTransfer.getData('text/plain')||'null')}catch{}}
   if(!payload||payload.stage===targetStage)return;
   authorMovePlotStage(payload.stage,Number(payload.index),targetStage);
  });
 });
}

function authorBindBlueprintDrag(host){
 if(!host||!authorBlueprint||authorBlueprintLocked())return;
 let drag=null;
 const clearMarks=()=>host.querySelectorAll('.is-dragging,.is-drop-target').forEach(el=>el.classList.remove('is-dragging','is-drop-target'));
 host.querySelectorAll('[data-drag-volume]').forEach(volEl=>{
  const vi=Number(volEl.dataset.dragVolume);
  const volId=volEl.dataset.volumeId;
  volEl.addEventListener('dragstart',event=>{
   if(event.target.closest?.('[data-drag-chapter]'))return;
   drag={kind:'volume',index:vi,volumeId:volId};
   volEl.classList.add('is-dragging');
   try{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',JSON.stringify(drag))}catch{}
  });
  volEl.addEventListener('dragend',()=>{clearMarks();drag=null});
  volEl.addEventListener('dragover',event=>{
   if(!drag)return;
   if(drag.kind==='volume'&&drag.index===vi)return;
   event.preventDefault();
   try{event.dataTransfer.dropEffect='move'}catch{}
   volEl.classList.add('is-drop-target');
  });
  volEl.addEventListener('dragleave',event=>{if(!volEl.contains(event.relatedTarget))volEl.classList.remove('is-drop-target')});
  volEl.addEventListener('drop',async event=>{
   if(!drag)return;
   if(drag.kind==='chapter'&&event.target.closest?.('[data-drag-chapter]'))return;
   event.preventDefault();clearMarks();
   if(authorBlueprintLocked())return;
   if(drag.kind==='volume'&&drag.index!==vi){
    authorBlueprint.volumes=MoyuStudioReorder.reorderList(authorBlueprint.volumes,drag.index,vi);
    authorBlueprintDirty=true;authorCacheBlueprint();
    if(await authorSaveBlueprint()){authorRenderBlueprint();toast('分卷顺序已更新')}
   }else if(drag.kind==='chapter'){
    authorBlueprint.volumes=MoyuStudioReorder.moveChapter(authorBlueprint.volumes,drag.volumeId,drag.index,volId,null);
    authorBlueprintDirty=true;authorCacheBlueprint();
    if(await authorSaveBlueprint()){authorRenderBlueprint();toast('章节已移动到目标分卷')}
   }
   drag=null;
  });
 });
 host.querySelectorAll('[data-drag-chapter]').forEach(chEl=>{
  const ci=Number(chEl.dataset.dragChapter);
  const volId=chEl.dataset.dragVolumeId;
  chEl.addEventListener('dragstart',event=>{
   event.stopPropagation();
   drag={kind:'chapter',index:ci,volumeId:volId};
   chEl.classList.add('is-dragging');
   try{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',JSON.stringify(drag))}catch{}
  });
  chEl.addEventListener('dragend',()=>{clearMarks();drag=null});
  chEl.addEventListener('dragover',event=>{
   if(!drag||drag.kind!=='chapter')return;
   if(drag.volumeId===volId&&drag.index===ci)return;
   event.preventDefault();event.stopPropagation();
   try{event.dataTransfer.dropEffect='move'}catch{}
   chEl.classList.add('is-drop-target');
  });
  chEl.addEventListener('dragleave',event=>{if(!chEl.contains(event.relatedTarget))chEl.classList.remove('is-drop-target')});
  chEl.addEventListener('drop',async event=>{
   if(!drag||drag.kind!=='chapter')return;
   if(drag.volumeId===volId&&drag.index===ci)return;
   event.preventDefault();event.stopPropagation();clearMarks();
   if(authorBlueprintLocked())return;
   authorBlueprint.volumes=MoyuStudioReorder.moveChapter(authorBlueprint.volumes,drag.volumeId,drag.index,volId,ci);
   authorBlueprintDirty=true;authorCacheBlueprint();
   if(await authorSaveBlueprint()){authorRenderBlueprint();toast('章节顺序已更新')}
   drag=null;
  });
 });
}

/* ========== Studio 多题材 AI 快捷写作指令模板库 ========== */
const MoyuStudioPromptPresets=(()=>{
 const CATEGORIES=['节奏与爽点','人物与对话','画面与描写','悬疑与伏笔'];
 const BUILTIN=[
  {id:'pace-slow',category:'节奏与爽点',title:'慢镜头加压',builtin:true,prompt:'把这一段关键冲突放慢节奏，拆解成呼吸、眼神、停顿与细微动作，拉满压迫感，不要直接替主角总结情绪。'},
  {id:'pace-hook',category:'节奏与爽点',title:'章尾强钩子',builtin:true,prompt:'在结尾制造一个突发变数、未说出口的真相或不得不立刻应对的新危机，给读者留下强烈追读欲，保持与已确认设定一致。'},
  {id:'pace-tight',category:'节奏与爽点',title:'删水词提节奏',builtin:true,prompt:'压缩重复解释和抒情空话，只保留推动剧情的动作、对白和明确因果，让句子短促有力、节奏紧凑。'},
  {id:'char-subtext',category:'人物与对话',title:'潜台词对峙',builtin:true,prompt:'让对话双方各怀心思，不要直接摊牌，通过试探、避重就轻、反问与小动作暗中交锋，体现人物立场差异。'},
  {id:'char-contrast',category:'人物与对话',title:'强化人设反差',builtin:true,prompt:'结合已确认的人物设定，用一个具体的临场选择展现角色外表克制与内心执念的反差，避免脸谱化。'},
  {id:'char-antagonist',category:'人物与对话',title:'反派智商在线',builtin:true,prompt:'让对手基于合理利益与掌握的有限信息做出有威胁的反制，避免强行降智，让主角的破局显得更有含金量。'},
  {id:'scene-senses',category:'画面与描写',title:'五感沉浸扩写',builtin:true,prompt:'围绕当前场景补充光线、气味、温度、环境声响与触感细节，克制用词、不堆砌华丽辞藻，让读者身临其境。'},
  {id:'scene-action',category:'画面与描写',title:'打斗动作细化',builtin:true,prompt:'按「起手—试探—变招—破局—代价」写清双方距离、受力反馈与消耗，画面空间清晰，不写成抽象对波。'},
  {id:'scene-classic',category:'画面与描写',title:'雅致克制润色',builtin:true,prompt:'收束现代口语和套话，增强句式节律与画面留白，不改动原有情节走向和人物关系。'},
  {id:'plot-plant',category:'悬疑与伏笔',title:'自然埋设伏笔',builtin:true,prompt:'把后续关键线索自然藏在日常物件、环境异样或随口一句闲话里，当下合理、回头细思极恐，不要生硬点破。'},
  {id:'plot-payoff',category:'悬疑与伏笔',title:'伏笔回收构思',builtin:true,prompt:'请先结合已确认的旧线索，给我 2 种不同力度的伏笔回收方案，说明各自的反转效果与人物代价，暂不直接改写正文。'},
  {id:'plot-logic',category:'悬疑与伏笔',title:'逻辑漏洞自查',builtin:true,prompt:'请逐段核对人物知情范围、时间跨度、伤势状态和物品去向，列出可能穿帮的地方并给最小改动建议，暂不直接改写正文。'}
 ];
 function storageKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default-project';
  return `moyu.studio.promptPresets:${pid}`;
 }
 function loadCustom(){
  try{
   const parsed=JSON.parse(localStorage.getItem(storageKey())||'[]');
   return Array.isArray(parsed)?parsed.filter(p=>p&&p.id&&p.title&&p.prompt):[];
  }catch{return []}
 }
 function saveCustom(list){
  try{localStorage.setItem(storageKey(),JSON.stringify(list))}catch{}
 }
 function listAll(){return [...loadCustom(),...BUILTIN]}
 function addCustom({title,category,prompt}){
  const cleanTitle=String(title||'').trim().slice(0,24);
  const cleanCat=String(category||'自定义').trim().slice(0,16)||'自定义';
  const cleanPrompt=String(prompt||'').trim().slice(0,1000);
  if(!cleanTitle||!cleanPrompt)return null;
  const custom=loadCustom();
  const entry={id:'preset-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,6),title:cleanTitle,category:cleanCat,prompt:cleanPrompt,builtin:false};
  custom.unshift(entry);saveCustom(custom.slice(0,40));return entry;
 }
 function removeCustom(id){
  const next=loadCustom().filter(item=>item.id!==id);saveCustom(next);return next;
 }
 function filter(category='全部',query=''){
  const q=String(query||'').trim().toLocaleLowerCase();
  return listAll().filter(item=>{
   if(category==='自定义'&&item.builtin)return false;
   if(category&&category!=='全部'&&category!=='自定义'&&item.category!==category)return false;
   if(q&&!(`${item.title} ${item.category} ${item.prompt}`).toLocaleLowerCase().includes(q))return false;
   return true;
  });
 }
 return {CATEGORIES,BUILTIN,listAll,loadCustom,addCustom,removeCustom,filter};
})();

function authorOpenPromptPresetModal(onApply,{targetLabel='输入框'}={}){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 let selectedCategory='全部';
 function renderModal(){
  const cats=['全部',...MoyuStudioPromptPresets.CATEGORIES,'自定义'];
  const items=MoyuStudioPromptPresets.filter(selectedCategory,'');
  const catHtml=cats.map(cat=>`<button type="button" class="studio-filter-chip" data-preset-cat="${esc(cat)}" aria-pressed="${selectedCategory===cat}">${esc(cat)}</button>`).join('');
  const cardsHtml=items.map(item=>`<article class="studio-preset-card">
   <div class="studio-preset-card-head"><div><strong>${esc(item.title)}</strong>${item.category==='自定义'?'':`<span class="record-tag">${esc(item.category)}</span>`}${item.builtin?'':'<small class="studio-tpl-badge studio-tpl-badge--custom">自定义</small>'}</div>
   <div class="studio-preset-card-actions"><button type="button" class="primary-btn studio-preset-use" data-preset-apply="${esc(item.id)}">填入${esc(targetLabel)}</button>${item.builtin?'':`<button type="button" class="ghost-btn danger-btn" data-preset-del="${esc(item.id)}">删除</button>`}</div></div>
   <p>${esc(item.prompt)}</p></article>`).join('')||'<div class="empty">这一分类下还没有自定义指令，可以在下方新建收藏。</div>';
  wrap.innerHTML=`<div class="modal studio-preset-modal"><h3>⚡ 快捷写作指令库</h3>
   <p class="modal-help">点选后会把指令填入${esc(targetLabel)}，你可以继续补充修改，不会自动消耗模型额度。</p>
   <div class="studio-filter-bar studio-preset-cats" role="group" aria-label="按题材手法筛选指令">${catHtml}</div>
   <div class="studio-preset-list">${cardsHtml}</div>
   <form class="studio-tpl-create" data-preset-form><h4>＋ 收藏我的常用指令</h4>
    <div class="settings-fields"><label>指令短名称<input id="presetTitle" maxlength="24" placeholder="例如：悬疑·冷峻收尾" required></label>
    <label>分类<select id="presetCategory"><option value="自定义">自定义</option>${MoyuStudioPromptPresets.CATEGORIES.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></label></div>
    <label>具体要求<textarea id="presetPrompt" rows="2" maxlength="1000" placeholder="写下你常让 AI 执行的具体风格、节奏或审稿要求…" required></textarea></label>
    <div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button><button type="submit" class="primary-btn">收藏这条指令</button></div>
   </form></div>`;
  wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
  wrap.querySelectorAll('[data-preset-cat]').forEach(btn=>btn.onclick=()=>{selectedCategory=btn.dataset.presetCat;renderModal()});
  wrap.querySelectorAll('[data-preset-apply]').forEach(btn=>btn.onclick=()=>{
   const found=MoyuStudioPromptPresets.listAll().find(x=>x.id===btn.dataset.presetApply);
   if(!found)return;
   if(typeof onApply==='function')onApply(found.prompt,found);
   wrap.remove();
  });
  wrap.querySelectorAll('[data-preset-del]').forEach(btn=>btn.onclick=()=>{
   MoyuStudioPromptPresets.removeCustom(btn.dataset.presetDel);renderModal();if(typeof authorBindEditorPresets==='function')authorBindEditorPresets();toast('自定义指令已删除');
  });
  wrap.querySelector('[data-preset-form]').onsubmit=e=>{
   e.preventDefault();
   const created=MoyuStudioPromptPresets.addCustom({
    title:wrap.querySelector('#presetTitle').value,
    category:wrap.querySelector('#presetCategory').value,
    prompt:wrap.querySelector('#presetPrompt').value
   });
   if(!created)return toast('请填写指令名称与具体要求');
   selectedCategory='全部';renderModal();if(typeof authorBindEditorPresets==='function')authorBindEditorPresets();toast(`指令“${created.title}”已收藏`);
  };
 }
 document.body.append(wrap);renderModal();
}
MoyuStudioPromptPresets.openModal=authorOpenPromptPresetModal;
globalThis.MoyuStudioPromptPresets=MoyuStudioPromptPresets;

function authorBindEditorPresets(){
 const host=document.querySelector('#studioEditorPresets');
 const input=document.querySelector('#aiInstruction');
 if(!host||!input)return;
 const applyToInput=(promptText,item)=>{
  input.value=promptText;
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.focus();
  toast(item?`已填入指令「${item.title}」`:'已填入快捷指令');
 };
 host.innerHTML=`<button type="button" class="studio-preset-chip studio-preset-more" data-editor-preset-all>⚡ 常用写作指令库…</button>`;
 host.querySelector('[data-editor-preset-all]')?.addEventListener('click',()=>{
  authorOpenPromptPresetModal(applyToInput,{targetLabel:'补充要求'});
 });
}

/* ========== Studio 专业长篇开书立项向导与全书推进条 ========== */
const MoyuStudioModelCapabilities=(()=>{
 function formatScale(value){
  if(typeof MoyuModelPicker!=='undefined'&&typeof MoyuModelPicker.formatScale==='function')return MoyuModelPicker.formatScale(value);
  const n=Number(value||0);
  if(!Number.isFinite(n)||n<=0)return '';
  if(n>=950000){const m=n/1000000;return Math.abs(m-Math.round(m))<0.08?`${Math.round(m)}M`:`${m.toFixed(1)}M`}
  if(n>=1000){
   if(n===131072||n===128000)return '128K';
   if(n===65536||n===64000)return '64K';
   if(n===32768||n===32000)return '32K';
   if(n===16384||n===16000)return '16K';
   if(n===8192||n===8000)return '8K';
   return `${Math.round(n/1000)}K`;
  }
  return String(Math.round(n));
 }
 function buildRetrievalProfile(contextWindow){
  const ctx=Number(contextWindow||0);
  if(ctx>=500000)return {max_tokens:2400000,chapter_top_k:180,recent_window:60,memory_top_k:1000,record_top_k:500,min_term_coverage:0};
  if(ctx>=190000)return {max_tokens:520000,chapter_top_k:80,recent_window:25,memory_top_k:400,record_top_k:250,min_term_coverage:0};
  if(ctx>=120000)return {max_tokens:300000,chapter_top_k:50,recent_window:15,memory_top_k:250,record_top_k:160,min_term_coverage:0};
  if(ctx>=60000)return {max_tokens:150000,chapter_top_k:30,recent_window:8,memory_top_k:120,record_top_k:80,min_term_coverage:0};
  if(ctx>=28000)return {max_tokens:64000,chapter_top_k:24,recent_window:5,memory_top_k:80,record_top_k:60,min_term_coverage:0};
  return {max_tokens:24000,chapter_top_k:20,recent_window:3,memory_top_k:60,record_top_k:40,min_term_coverage:0};
 }
 function inferLocal(model){
  if(typeof MoyuModelPicker!=='undefined'&&typeof MoyuModelPicker.inferCapabilities==='function')return MoyuModelPicker.inferCapabilities(model);
  const raw=String(model||'').trim().toLowerCase();
  if(!raw)return {known:false,context_window:null,max_output_tokens:null,is_thinking:false,source:'unknown'};
  const name=raw.includes('/')?raw.slice(raw.lastIndexOf('/')+1):raw;
  let suffixCtx=null;
  for(const match of raw.matchAll(/(?:^|[-_:/@])(\d+(?:\.\d+)?)\s*([mk])(?:$|[-_:/@])/gi)){
   const tokens=Math.round(Number(match[1])*(match[2].toLowerCase()==='m'?1000000:1000));
   if(tokens>=8000&&tokens<=10000000)suffixCtx=Math.max(suffixCtx||0,tokens);
  }
  let ctx=null,out=null,thinking=/reasoner|thinking|\br1\b|qwq|glm-z1|deepseek-flash/i.test(name);
  if(/deepseek-flash|deepseek-v4/.test(name)){ctx=1000000;out=64000;thinking=true}
  else if(/deepseek-reasoner|deepseek-r1/.test(name)){ctx=128000;out=64000;thinking=true}
  else if(/deepseek-chat|deepseek-v3/.test(name)){ctx=128000;out=8192}
  else if(/gemini-(?:2\.5|3|1\.5-pro|2\.0-flash|flash)/.test(name)){ctx=1048576;out=65536;if(/2\.5|gemini-3|thinking/.test(name))thinking=true}
  else if(/gpt-5/.test(name)){ctx=1047576;out=64000;thinking=true}
  else if(/gpt-4\.1/.test(name)){ctx=1047576;out=32768}
  else if(/^o[134](?:$|[-_.])/.test(name)){ctx=200000;out=100000;thinking=true}
  else if(/gpt-4o/.test(name)){ctx=128000;out=16384}
  else if(/claude/.test(name)&&/(?:1m|opus-4[-.]6|sonnet-4[-.]6)/.test(name)){ctx=1000000;out=64000;thinking=true}
  else if(/claude/.test(name)&&/(?:opus-4|sonnet-4|3[-.]7|3[-.]5)/.test(name)){ctx=200000;out=64000;if(!/3[-.]5/.test(name))thinking=true}
  else if(/qwen-long|glm-4-long|glm-long/.test(name)||(/qwen/.test(name)&&/1m/.test(name))){ctx=1000000;out=32768}
  else if(/minimax|abab6\.5s/.test(name)){ctx=1000000;out=64000;if(/m1|m2|reason/.test(name))thinking=true}
  else if(/kimi-k2|kimi-latest|moonshot-v1-auto/.test(name)){ctx=256000;out=32768}
  else if(/qwen3|qwq|qwen-max|qwen-plus|qwen-turbo|glm-4|glm-z1|doubao/.test(name)){ctx=131072;out=32768;if(/qwen3|qwq|glm-z1/.test(name))thinking=true}
  if(suffixCtx!==null){ctx=Math.max(ctx||0,suffixCtx);if(out===null)out=ctx>=500000?64000:ctx>=120000?32768:8192}
  const known=!!(ctx||out);
  return {known,context_window:ctx,max_output_tokens:out?Math.min(128000,out):null,is_thinking:thinking,source:known?'model_catalog':'unknown'};
 }
 function resolve(model,baseUrl='',serverCaps=null){
  const srv=serverCaps&&typeof serverCaps==='object'?serverCaps:null;
  const local=inferLocal(model);
  const ctx=Number(srv?.context_window||srv?.contextWindow||local.context_window||0)||null;
  const rawOut=Number(srv?.max_output_tokens||srv?.maxOutputTokens||local.max_output_tokens||0)||null;
  const maxOutputTokens=rawOut?Math.min(128000,Math.round(rawOut)):null;
  const known=Boolean(srv?.known||ctx||maxOutputTokens);
  const profile=srv?.recommended_retrieval_profile&&typeof srv.recommended_retrieval_profile==='object'
   ?{...buildRetrievalProfile(ctx),...srv.recommended_retrieval_profile}
   :buildRetrievalProfile(ctx);
  return {
   known,
   model:String(model||''),
   contextWindow:ctx,
   maxOutputTokens,
   contextLabel:srv?.context_label||formatScale(ctx),
   outputLabel:srv?.output_label||formatScale(maxOutputTokens),
   isThinking:Boolean(srv?.is_thinking??local.is_thinking),
   source:srv?.source||local.source||'unknown',
   retrievalProfile:profile,
   approxChars:ctx?Math.round(profile.max_tokens/3):0,
  };
 }
 let cachedServerCaps=null;
 let cachedServerProject='';
 function setServerCaps(projectId,caps){
  cachedServerProject=String(projectId||'');
  cachedServerCaps=caps&&typeof caps==='object'?caps:null;
 }
 function activeCapabilities(){
  const pid=typeof requestedProject==='string'?requestedProject:'';
  const model=String(authorSettings?.model||(typeof aiStatus!=='undefined'?aiStatus?.model:'')||'');
  const baseUrl=String(authorSettings?.base_url||'');
  const serverCaps=authorSettings?.model_capabilities||(cachedServerProject===pid?cachedServerCaps:null);
  return resolve(model,baseUrl,serverCaps);
 }
 return {formatScale,buildRetrievalProfile,resolve,setServerCaps,activeCapabilities};
})();
globalThis.MoyuStudioModelCapabilities=MoyuStudioModelCapabilities;

if(typeof CONTEXT_PROFILE_LIMITS==='object'&&CONTEXT_PROFILE_LIMITS){
 CONTEXT_PROFILE_LIMITS.max_tokens=[4000,4000000];
 CONTEXT_PROFILE_LIMITS.chapter_top_k=[0,500];
 CONTEXT_PROFILE_LIMITS.recent_window=[0,200];
 CONTEXT_PROFILE_LIMITS.memory_top_k=[0,2000];
 CONTEXT_PROFILE_LIMITS.record_top_k=[0,1000];
}
if(typeof retrievalProfile==='function'){
 const authorOriginalRetrievalProfile=retrievalProfile;
 retrievalProfile=function(){
  const caps=MoyuStudioModelCapabilities.activeCapabilities();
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
  }catch{return authorOriginalRetrievalProfile()}
 };
}

const authorCapSyncInFlight=new Set();
async function authorAutoSyncModelCapabilities({force=false}={}){
 if(!backendOnline||typeof authorJSON!=='function')return null;
 const owner=requestedProject||state.project?.id||'default-project';
 const key=`${owner}:${force?'force':'auto'}`;
 if(authorCapSyncInFlight.has(key))return null;
 authorCapSyncInFlight.add(key);
 try{
  const info=await authorJSON('/api/studio/model-capabilities');
  if(!info)return null;
  const caps=info.model_capabilities||{};
  MoyuStudioModelCapabilities.setServerCaps(owner,caps);
  const curMax=Number(info.parameters?.max_tokens??3000);
  const modelKey=String(authorSettings?.default_connection_id||authorSettings?.model||aiStatus?.model||'');
  const syncMarker=`moyu:auto-cap-synced:${owner}:${modelKey}`;
  let alreadySynced=false;
  try{alreadySynced=Boolean(localStorage.getItem(syncMarker))}catch{}
  if(caps.known&&caps.max_output_tokens&&(force||(!alreadySynced&&curMax<=4096))){
   const synced=await authorJSON('/api/studio/model-capabilities/sync',{
    method:'POST',body:JSON.stringify({force})
   });
   if(synced?.capabilities)MoyuStudioModelCapabilities.setServerCaps(owner,synced.capabilities);
   if(synced?.settings){
    authorSettings=synced.settings;
    if(view==='settings'&&typeof authorMountSettingsEnhancements==='function')authorMountSettingsEnhancements();
   }
   if(synced?.upgraded_max_tokens){
    try{localStorage.setItem(syncMarker,'auto')}catch{}
    const c=MoyuStudioModelCapabilities.resolve(authorSettings?.model||aiStatus?.model||'',authorSettings?.base_url||'',synced.capabilities);
    toast(`🚀 已读取模型 ${c.model||'当前模型'} 能力（${c.contextLabel||'长'}上下文 / ${c.outputLabel||synced.upgraded_max_tokens} 最大输出），已自动按最大能力放开创作配额`);
   }
   return synced;
  }
  return info;
 }catch{return null}
 finally{authorCapSyncInFlight.delete(key)}
}

const MoyuStudioBookWizard=(()=>{
 const SPEC_KEY_PREFIX='moyu.studio.bookspec.';
 const PLATFORMS=[
  {id:'fanqie',label:'番茄小说',shortLabel:'番茄',icon:'🍅',badge:'免费爆款',defaultPreset:'fanqie-golden3-hook',defaultWpc:2000,desc:'10-16字吸睛长书名 · 首屏强钩子 · 零憋屈高频爽感 · 默认2000字短章'},
  {id:'qidian',label:'起点中文网',shortLabel:'起点',icon:'📘',badge:'付费长篇',defaultPreset:'qidian-platinum-pitch',defaultWpc:3000,desc:'扎实世界观与硬核升级体系 · 反派智商在线 · 百万字不崩盘'},
  {id:'jinjiang',label:'晋江文学城',shortLabel:'晋江',icon:'🌸',badge:'女频口碑',defaultPreset:'jinjiang-tension-cast',defaultWpc:3000,desc:'高辨识度人设反差 · 情感拉扯与事业双线 · 立体群像高口碑'},
  {id:'qimao',label:'七猫免费',shortLabel:'七猫',icon:'🐱',badge:'下沉长连载',defaultPreset:'fanqie-golden3-hook',defaultWpc:2000,desc:'情绪直接拉满 · 极简阅读门槛 · 强代入逆袭打脸 · 默认2000字短章'},
  {id:'feilu',label:'飞卢脑洞',shortLabel:'飞卢',icon:'⚡',badge:'极速高概念',defaultPreset:'fanqie-golden3-hook',defaultWpc:2000,desc:'开局即神级外挂 · 100%高能密集无铺垫 · 绝对零憋屈'}
 ];
 const CHANNELS=[
  {id:'male',label:'男频连载',desc:'升级打怪 · 爽点强推进'},
  {id:'female',label:'女频言情',desc:'情感拉扯 · 大女主成长'},
  {id:'suspense',label:'悬疑脑洞',desc:'规则推理 · 反转强钩子'},
  {id:'light',label:'轻小说二次元',desc:'人设鲜明 · 轻快吐槽'},
  {id:'literary',label:'严肃/出版长篇',desc:'人物弧光 · 质感叙事'}
 ];
 const GENRES=['玄幻修仙','都市异能','诸天无限','科幻末世','悬疑推理','历史架空','克苏鲁诡异','游戏异界','古言宫斗','现言豪门','年代种田','奇幻西幻'];
 const TROPES=[
  '系统流','无限流','面板加点','模拟器/词条','重生/穿越','穿书/反派自救','规则怪谈','苟道长生',
  '幕后黑手','迪化误解流','宗门/领地基建','直播/国运曝光','退婚/废柴逆袭','马甲掉马','读心/弹幕剧透','追妻/破镜重圆',
  '硬核智斗权谋','克系序列晋升','日常轻松吐槽','无系统传统'
 ];
 const POVS=[
  {id:'third_limited',label:'第三人称限知',badge:'他/她 · 推荐',desc:'镜头紧跟主角所见所闻，兼顾悬念与爽感，长篇网文最稳妥',
   rule:'全书严格采用第三人称限知视角（以主角“他/她”为主视角，镜头紧贴主角感知，严禁混用第一人称“我”做旁白，不随意泄露主角此刻不可能知道的秘密）。'},
  {id:'first_person',label:'第一人称主视角',badge:'「我」· 强代入',desc:'全程以「我」叙事，代入感与临场压迫感拉满，适合无限流/悬疑/知乎体',
   rule:'全书严格采用第一人称主视角（全程以“我”行文，只描写“我”亲眼所见、亲耳所闻与切身心理，严禁切回第三人称称呼主角或开启上帝视角）。'},
  {id:'third_multi',label:'第三人称多视角群像',badge:'多线群像',desc:'按章或按场景切换核心阵营人物视角，适合权谋争霸与大群像',
   rule:'全书采用第三人称多视角群像叙事：单个场景内锁定单一视角人物不跳视角，跨章可切换核心角色展示多阵营博弈。'},
  {id:'third_omniscient',label:'第三人称全知视角',badge:'宏观俯瞰',desc:'叙述者可纵览全局因果与各方暗棋，适合史诗历史与传统长篇',
   rule:'全书采用第三人称全知视角，兼具宏观叙事掌控感与细腻人物刻画，保持叙述口吻统一克制。'},
  {id:'second_person',label:'第二人称实验视角',badge:'「你」· 怪谈',desc:'以「你」直面诡异守则与生死抉择，适合规则怪谈与沉浸跑团风',
   rule:'全书采用第二人称「你」叙事，营造强烈临场交互与规则压迫感。'}
 ];
 const TOTAL_SCALES=[
  {id:'micro',label:'精品短篇',chapters:20,volumes:1,wordsPerChapter:3000,desc:'约 20 章 · 6 万字'},
  {id:'novella',label:'轻快中篇',chapters:80,volumes:2,wordsPerChapter:3000,desc:'约 80 章 · 24 万字'},
  {id:'standard_long',label:'标准长篇（推荐）',chapters:300,volumes:6,wordsPerChapter:3000,desc:'约 300 章 · 90 万字'},
  {id:'mega',label:'百万大长篇',chapters:600,volumes:10,wordsPerChapter:3000,desc:'约 600 章 · 180 万字'},
  {id:'epic',label:'超长篇巨制',chapters:1000,volumes:16,wordsPerChapter:3000,desc:'约 1000 章 · 300 万字'}
 ];
 const WORDS_PER_CHAPTER_OPTIONS=[2000,3000,4000,5000];
 const SCALES=[
  {id:'short',label:'黄金三章试水',desc:'1 卷 · 先建前 3 章细纲',volumes:1,chapters_per_volume:3,scenes_per_chapter:2},
  {id:'standard',label:'开局十章（推荐）',desc:'1 卷 · 先建前 10 章细纲',volumes:1,chapters_per_volume:10,scenes_per_chapter:2},
  {id:'medium',label:'首卷二十章',desc:'2 卷 · 先建前 20 章细纲',volumes:2,chapters_per_volume:10,scenes_per_chapter:2},
  {id:'long',label:'长卷三十章',desc:'3 卷 · 先建前 30 章细纲',volumes:3,chapters_per_volume:10,scenes_per_chapter:2}
 ];
 const ARCHETYPES=['杀伐果断','稳健苟道','高智商布局','清冷理智','毒舌腹黑','疯批乐子人','温柔坚韧','凡人求生'];
 const ROMANCES=['无CP搞事业','单女主纯爱','双强互宠','宿敌变知己','群像羁绊','多女主'];
 const PACINGS=['黄金三章快爽强钩子','诡谲悬疑层层反转','扎实铺垫慢热厚重','轻松诙谐反套路'];
 const CHANNEL_TONES={
  male:['长生稳健老六','杀伐果断横推','潇洒快意风流','高智商幕后布局','天道酬勤肝帝','反套路乐子整活','枭雄利益至上','无敌淡然俯瞰','铁血硬汉护短','凡人微末求道'],
  female:['清醒搞钱独美','双强宿敌拉扯','有仇当场虐渣','温柔刀腹黑掌家','摆烂反套路吃瓜','清冷卷王无CP','甜爽烟火团宠','疯批恶女掀桌','高智商悬疑破局','宿命双向救赎']
 };
 const GOLDEN_FINGER_LIBRARY={
  male:[
   {id:'cross_immortal',label:'🌌 穿越·长生·时空类',items:['万界不老不死长生体','无主神自由穿梭时空珠','现世异界双向两界门','同时穿越九十九个我共享空间','百世轮回重开道果','诸天投影化身降临','死亡回档时间循环','随身百倍时间流速洞天','诸天影视世界锚点罗盘']},
   {id:'panel_grind',label:'📊 面板·肝帝·词条类',items:['熟练度无限破限面板','万物词条掠夺与合成','满级悟性一念顿悟','杀敌爆修为与寿元面板','全职业神级技能树','功法24小时自动挂机修炼','万物强化+99神匠台','自由属性点拾取视界','摸尸提取神通遗物']},
   {id:'intel_sim',label:'🎲 情报·模拟·群聊类',items:['每日三条神级情报','万界人生推演模拟器','诸天万界次元聊天群','万物真实估值与弱点透视','天机因果平账册','苟在幕后签到百年无敌','神级反套路选择框','对手破防情绪值宝箱','未来七日新闻早报']},
   {id:'lord_nosys',label:'🏛 幕后·基建·无系统类',items:['第四天灾召唤沙雕玩家','现代工业军工全套图纸库','幕后神话组织马甲编造','领地繁荣度无限暴兵仓','全知原著/前世先知记忆','跨时空物资等价交易所','随身残魂老爷爷/上古传承','无系统纯智商权谋硬核破局']}
  ],
  female:[
   {id:'rebirth_book',label:'✨ 重生·穿书·先知类',items:['前世十年完整先知记忆','原书全本剧情批注改命笔','关键节点弹幕剧透眼','预知梦避坑止损指南','恶女摆烂反套路返利','死亡时间循环回溯','协议脱身好感清零契','反派黑化值实时晴雨表']},
   {id:'space_wealth',label:'💎 空间·医毒·搞钱类',items:['灵泉百货无限囤货空间','医毒双绝随身药庐','赶海山货寻宝探测眼','跨时空古今供销社交易','顶级非遗厨艺/裁缝手艺','百亿离婚/止损启动资产包','上古灵植丹道随身秘境','点石成金商业风口嗅觉']},
   {id:'persona_voice',label:'🎭 马甲·读心·快穿类',items:['顶级行业神隐大佬马甲库','全家偷听吃瓜吐槽心声','满朝文武听见心声剧透','快穿满级大佬技能继承库','锦鲤气运团宠福星光环','实时吃瓜爆料雷达','微表情谎言共感视界','气运剥夺与功德金光商城']},
   {id:'power_nosys',label:'🧠 女强·无限·无外挂类',items:['混沌剑骨百倍悟性面板','无限副本诡秘SSR卡牌库','契约神兽无限进化图鉴','星际SSS级精神力与机甲操控','古今法医验尸物证拼图','掌家铁腕账本与人心权衡术','无外挂清醒独立纯智商破局']}
  ]
 };
 const GENRE_ALIAS_MAP={
  '无限流':'诸天无限','诸天万界':'诸天无限','无限穿越':'诸天无限','万界穿越':'诸天无限',
  '影视穿越':'影视同人','影视动漫同人':'影视同人','动漫同人':'影视同人',
  '克苏鲁诡异':'诡道克系','诡异修仙':'诡道克系','都市高武':'都市异能','都市高武·异能':'都市异能',
  '系统流':'系统脑洞','悬疑推理':'规则怪谈','历史架空':'历史权谋','历史穿越':'历史权谋',
  '男频年代':'年代重生','赶山打猎':'年代重生','洪荒仙侠':'仙侠洪荒','古典仙侠':'仙侠洪荒',
  '奇幻西幻':'奇幻领主','奇幻西幻·领主':'奇幻领主','西幻巫师':'奇幻领主',
  '都市文娱':'都市日常','都市文娱·职业':'都市日常','抗战军事':'军事谍战','军事抗战·谍战':'军事谍战',
  '游戏异界':'游戏轻小说','轻小说吐槽':'游戏轻小说','古言宫斗':'古言宅斗','农门种田':'古言种田',
  '现言甜宠':'现言豪门','娱乐圈':'青春职场','校园青春':'青春职场','年代种田':'年代致富',
  '穿书反派':'穿书自救','女强无限':'无限规则','女频无限':'无限规则','星际兽世':'星际幻想'
 };
 const GENRE_MATRIX=[
  {id:'诸天无限',label:'诸天无限',group:'穿梭·诸天',channel:'male',tagline:'影视诸天长生 · 万界自由穿梭 · 两界倒爷 · 同时穿越 · 轮回试炼',
   sub_genres:['影视诸天长生慢穿','武侠仙侠万界证道','港综民国诸天枭雄','两界门自由往返','同时穿越分身共享','诸天投影人生模拟','诸天万界聊天群','主神空间轮回试炼','轮回乐园猎杀契约','万界典当交易之主','幕后主神打造轮回','动漫美综次元穿梭'],
   golden_fingers:['万界不老不死长生体','无主神自由穿梭时空珠','同时穿越分身共享空间','现世异界双向两界门','诸天本源与气运汲取录','诸天万界次元聊天群','万界人生推演模拟器','影视人物神通模板提取','跨界熟练度破限面板','副本词条无限掠夺面板','幕后轮回主神权柄','全知原著剧情先知记忆'],
   foundation_pillars:{
    era_and_stage:{label:'① 跨界穿梭机制与长生/时间法则',placeholder:'是无主神自由肉身穿、不老不死慢穿诸天、两界门双向往返、同时穿越共享，还是轮回试炼？各世界时间流速与停留离开条件是什么？'},
    core_rules:{label:'② 首发穿越世界与开局切入点',placeholder:'第 1 个踏入的是什么世界（如九叔民国/港综江湖/笑傲武侠/现代影视/高危衍生界）？主角开局身份、核心机缘或想改写的风云是什么？'},
    factions_and_conflict:{label:'③ 本世界人物交互与跨界收益结算',placeholder:'如何与原著关键人物结交、博弈或截胡？能从每个世界永久带走什么修为、道果、长生底蕴或物资？'},
    narrative_iron_rules:{label:'④ 诸天世界跃迁阶梯与防崩铁律',placeholder:'低武/现代影视→中武民国→高武仙侠→神话诸天的战力跃迁路线怎么排？如何把每个世界写透烟火气与爽感、绝不提前战力崩盘？'}
   },
   seed_placeholder:'选填补充：想走「无主神影视诸天不死长生慢穿」、「两界门自由往返」、「同时穿越共享」还是「主神轮回副本」？首穿想去哪个世界？留空也能直接发散！'},
  {id:'影视同人',label:'影视动漫同人',group:'穿梭·诸天',channel:'male',tagline:'港综枭雄 · 四合院年代 · 漫威美综 · 武侠名著 · 日漫衍生',
   sub_genres:['港综警匪枭雄风云','影视四合院/年代剧逆袭','亮剑/军旅影视铁血','漫威DC美综超英','金庸古龙武侠改命','九叔僵尸民国修道','一人之下/国漫国术','火影海贼死神日漫','西游三国水浒名著','哈利波特/魔戒奇幻','狂飙/现代都市剧改写','影视大杂烩融合世界'],
   golden_fingers:['全知原著剧情先知记忆','影视人物天赋模板提取','万界不老不死长生体','改写意难平气运返利系统','每日三条剧中人物情报','熟练度无限破限面板','跨剧道具与资产携带空间','满级悟性推演原著神功','影视打卡签到神级奖励','无系统纯凭剧情先知智斗'],
   foundation_pillars:{
    era_and_stage:{label:'① 原作世界时间线与蝴蝶效应切口',placeholder:'切入哪一部或哪几部融合影视/动漫/武侠世界？当前正处在原著哪个关键剧情节点？'},
    core_rules:{label:'② 主角乱入身份与先知/外挂底牌',placeholder:'主角开局是什么身份（原著配角/原创土著/长生过客）？靠什么金手指或剧情信息差破局？'},
    factions_and_conflict:{label:'③ 原著核心人物交互与意难平改写',placeholder:'要收服、结交还是硬刚哪些原著经典人物？准备改写哪几个读者最在意的名场面？'},
    narrative_iron_rules:{label:'④ 同人原味人设还原与防OOC铁律',placeholder:'如何保留原著人物鲜活口吻与世界质感，绝不把高智商原著人物强行降智？'}
   },
   seed_placeholder:'选填补充：想写港综、九叔民国、武侠江湖、四合院年代、亮剑、漫威还是火影海贼？留空也能直接发散！'},
  {id:'历史权谋',label:'历史穿越',group:'历史·年代',channel:'male',tagline:'历史魂穿 · 边关军工基建 · 寒门科举 · 夺嫡争霸 · 长生观史',
   sub_genres:['边关军工种田基建','寒门科举入阁宰辅','废皇子夺嫡争霸','大明大唐挽天倾','秦汉三国铁血争霸','历史长生客观王朝更替','古代逍遥藩王实业','乱世流民揭竿起义','锦衣卫/刑部朝堂断案','宋元海贸大航海时代','架空王朝权谋群像','两界门搬运现代工业'],
   golden_fingers:['现代军工农业全套图纸库','流民繁荣度兑换商城','青史名臣猛将效忠录','大一统沙盘推演与情报图','双向时空物资贸易门','千年不老历史长生观察体','每日朝堂秘辛情报折子','现代法医与财政审计功底','古代词条练兵养成面板','无系统纯靠现代战略与历史先知'],
   foundation_pillars:{
    era_and_stage:{label:'① 朝代时间点与开局立足困局',placeholder:'秦汉唐宋明清还是架空王朝？当前钱粮危机、外患格局与主角开局官职/封地处境是什么？'},
    core_rules:{label:'② 钱粮兵马与技术/谋略破局法',placeholder:'主角第一桶钱粮与第一支精兵从哪里来？工业攀升或官场升迁路线怎么铺开？'},
    factions_and_conflict:{label:'③ 皇权、世家、权臣与外敌棋盘',placeholder:'朝堂各方派系的真实利益算盘是什么？谁是初期死敌、谁可借力联盟？'},
    narrative_iron_rules:{label:'④ 历史质感与防降智博弈铁律',placeholder:'如何在保证权谋、后勤与战争逻辑可信的同时打出酣畅淋漓的破局爽感？'}
   },
   seed_placeholder:'选填补充：想穿大明、大唐、三国、秦汉还是架空王朝？走边关军工、寒门科举还是长生观史？留空可直接生成！'},
  {id:'年代重生',label:'年代重生',group:'历史·年代',channel:'male',tagline:'重返70/80/90 · 赶山打猎 · 香江崛起 · 大国重工 · 弥补妻女遗憾',
   sub_genres:['东北深山赶山打猎','重返八零下海倒爷','香江豪门娱乐大亨','大国重工军工强国','七零知青宠妻致富','重回过去弥补妻女遗憾','九零股市金融狙击','年代古玩捡漏鉴宝','国营大厂技术逆袭','东南沿海远洋渔业','跨国贸易老毛子倒爷','1977恢复高考逆袭'],
   golden_fingers:['四十年时代风口先知记忆','深山猎物与珍宝追踪视野','随身保鲜储物百货空间','年代每日神级捡漏情报','跨时代工业机床图纸库','满级厨艺/木匠/枪法手艺','万物真伪年份估值透视眼','股市外汇未来行情早报','国营厂技术改造悟性面板','无系统纯凭前世商战经验与手艺'],
   foundation_pillars:{
    era_and_stage:{label:'① 重生年份坐标与待弥补遗憾开局',placeholder:'重返1975/1978/1982还是1990年？是东北林场、香江九龙、国营大厂还是南方渔村？'},
    core_rules:{label:'② 时代风口/赶山手艺与第一桶金路径',placeholder:'那个年代的票据、政策限制与真实赚钱门路是什么？主角凭什么赚到第一笔万元启动金？'},
    factions_and_conflict:{label:'③ 恶邻地痞、外资对手与家人守护线',placeholder:'前期眼红使绊子的地痞/黑心厂长是谁？后期如何与境外资本或行业寡头正面交锋？'},
    narrative_iron_rules:{label:'④ 男频年代真实烟火与硬核爽感铁律',placeholder:'写足时代物价、打猎/造机器/做生意的硬核细节与爷们担当，绝不写女频婆媳撕逼套路！'}
   },
   seed_placeholder:'选填补充：想写东北赶山打猎、八零下海倒爷、香江电影地产还是大国重工科研？留空可直接发散！'},
  {id:'玄幻修仙',label:'玄幻修仙',group:'玄幻·仙侠',channel:'male',tagline:'长生苟道 · 熟练度肝帝 · 家族仙朝 · 百世轮回 · 杀伐证道',
   sub_genres:['凡人苟道长生','熟练度肝帝破限','家族修仙传代','杂役摸尸合成词条','宗门老祖收徒返利','杀伐果断大帝横推','百世轮回重开果位','丹器阵符百艺长生','废柴退婚转世重修','天机因果平账长生','高武异界肉身成圣','魔道枭雄利益至上'],
   golden_fingers:['熟练度无限破限面板','长生不老寿元无限道果','摸尸提取神通词条','万物功法推演合成炉','百世轮回重开保留修为','天机因果平账册','宗门家族气运祭坛','满级悟性一念顿悟','收徒万倍暴击返还系统','随身百倍加速灵田小鼎','杀敌爆寿元与修为面板','无系统纯凡人智斗修仙'],
   foundation_pillars:{
    era_and_stage:{label:'① 修行境界阶梯与寿元大限',placeholder:'炼气→筑基→金丹…每一境的寿元上限与核心突破门槛是什么？'},
    core_rules:{label:'② 核心修行资源与争夺矛盾',placeholder:'灵脉、丹药、寿元还是道统名额稀缺？底层修士为何必须拼命争抢？'},
    factions_and_conflict:{label:'③ 开局宗门/坊市生态与强敌',placeholder:'主角开局身处哪个小宗门/散修坊市？初期压迫者与背后势力格局是什么？'},
    narrative_iron_rules:{label:'④ 换地图飞升阶梯与叙事铁律',placeholder:'外门→宗门大比→州郡仙城→飞升上界的换图阶梯与视角纪律。'}
   },
   seed_placeholder:'选填补充：主角开局是杂役、散修还是落魄家族少主？想写稳健苟道、百世重开还是杀伐横推？留空可直接生成！'},
  {id:'仙侠洪荒',label:'仙侠洪荒',group:'玄幻·仙侠',channel:'male',tagline:'古典仙侠 · 洪荒封神 · 西游谋划 · 聊斋志怪 · 斩妖司长生',
   sub_genres:['洪荒封神量劫谋划','西游取经幕后变数','古典聊斋志怪修真','大晋/王朝斩妖司武夫','巫妖量劫苟道成圣','先天灵宝/跟脚化形','神话天庭敕封神职','蜀山剑仙快意斩妖','紫府丹鼎道果长生','山海经异兽图鉴养成','道门香火神道香火成神','封神榜截教逆天改命'],
   golden_fingers:['洪荒神话全知先知记忆','功德气运双修金榜','满级悟性观摩大道顿悟','先天灵宝无限融合升格','天庭敕封神职神格印','斩妖除魔爆寿元道行录','随身混沌珠时间加速洞天','山海异兽血脉吞噬图鉴','香火愿力转化法力香炉','天道剧本幕后批改玉简'],
   foundation_pillars:{
    era_and_stage:{label:'① 神话纪元/量劫大势与修道舞台',placeholder:'龙汉初劫、巫妖量劫、封神西游还是古韵聊斋妖魔王朝？当前天地大劫倒计时是什么？'},
    core_rules:{label:'② 道果神通、功德气运与劫数法则',placeholder:'成仙成圣、功德香火与天道因果如何运转？主角的修道法门和底牌优势是什么？'},
    factions_and_conflict:{label:'③ 圣人道统/天庭妖魔与各方大能棋局',placeholder:'阐截佛道、天庭龙宫或人间王朝妖魔各自打着什么算盘？主角站在哪一侧破局？'},
    narrative_iron_rules:{label:'④ 古典仙气质感与爽感克制铁律',placeholder:'保持古典神话雅致气口与宏大格局，斗法讲究法宝神通因果机锋，绝不写低幼现代口水话！'}
   },
   seed_placeholder:'选填补充：想写洪荒封神、西游谋划、聊斋志怪还是王朝斩妖司？留空可直接发散！'},
  {id:'奇幻领主',label:'奇幻西幻·领主',group:'玄幻·仙侠',channel:'male',tagline:'巫师芯片求索 · 异界领主种田 · 全民兵种进化 · 蒸汽魔法 · DND跑团',
   sub_genres:['巫师世界芯片解析','异界边陲领主种田','全民领主兵种无限进化','龙与地下城DND冒险','蒸汽朋克与神秘魔药','亡灵天灾暴兵争霸','教会审判庭猎魔人','魔法学院天才学霸','穿越成魔龙/巨兽进化','异界现代工业魔法融合','神明点燃神火封神','骑砍战团中世纪争霸'],
   golden_fingers:['超脑生物辅助解析芯片','领地兵种无限合成进化坛','领地繁荣度科技魔法树','DND全职业兼职加点面板','万物魔药与炼金配方库','亡灵骸骨无限暴兵权杖','现代工业与魔导结合蓝图','每日异界秘境情报卷轴','巨龙血脉吞噬进化面板','神明信仰愿力转化祭坛'],
   foundation_pillars:{
    era_and_stage:{label:'① 异界大陆版图与开局领地/学院',placeholder:'中世纪骑士贵族、巫师高塔还是全民领主万族争霸？开局封地或巫师学徒处境是什么？'},
    core_rules:{label:'② 魔法/斗气/巫师阶梯与领地经济',placeholder:'超凡等级（学徒→正式巫师/传奇）与领地人口、兵种、魔石资源怎么滚雪球？'},
    factions_and_conflict:{label:'③ 贵族封君、圣光教会与异族强敌',placeholder:'压榨领地的腐朽贵族、垄断真理的教会或兽人/亡灵狂潮如何步步紧逼？'},
    narrative_iron_rules:{label:'④ 西幻沉浸质感与防翻车铁律',placeholder:'人名地名顺口好记不拗口，兼顾种田基建的数据爽感与奇幻史诗画面感！'}
   },
   seed_placeholder:'选填补充：想写硬核巫师芯片、边陲领主种田、全民领主暴兵还是DND巨龙冒险？留空可直接生成！'},
  {id:'都市异能',label:'都市高武·异能',group:'都市·脑洞',channel:'male',tagline:'都市高武 · 全民转职 · 灵气复苏 · 神话斩神 · 异兽秘境',
   sub_genres:['高武词条觉醒武考','全民转职深渊副本','灵气复苏城市守夜人','神话复苏斩神觉醒','异兽入侵星武横推','概念级异能序列进化','全球数据化职业神技','都市传武破限登神','灵宠御兽无限进化','东京/现代除灵怪谈'],
   golden_fingers:['万物词条+99无限强化','神级凶兽/御兽无限融合','武道属性气泡自由拾取','每日刷新神级秘境情报','概念级被动技能树','神话英灵/神明召唤席','熟练度无限破限武道面板','生活技能满级化神技','杀敌夺取天赋词条','双穿异界搬运武道灵药'],
   foundation_pillars:{
    era_and_stage:{label:'① 高武/超凡现代都市舞台',placeholder:'异兽入侵、高考武道还是秘境降临时代？开局锁定哪座城市与武校/秘境？'},
    core_rules:{label:'② 气血境界与天赋等级体系',placeholder:'F-SSS级天赋与一阶到武圣的战力阶梯、核心资源（晶核/气血丹）如何流通？'},
    factions_and_conflict:{label:'③ 武校天才、财阀与异兽阵营',placeholder:'开局打压主角的权贵/校霸是谁？中后期面临哪些异兽禁区与境外超凡组织？'},
    narrative_iron_rules:{label:'④ 高武爽感爆发与视角铁律',placeholder:'如何兼顾武道数值增长、高考/大比高光与硬核战斗画面？'}
   },
   seed_placeholder:'选填补充：主角开局觉醒了什么看似废柴实则离谱的天赋或隐藏职业？留空可直接按确诊方向生成！'},
  {id:'都市神豪',label:'都市神豪',group:'都市·脑洞',channel:'male',tagline:'产业暴击 · 亏成首富 · 未来情报 · 黑科技实业 · 金融狙击',
   sub_genres:['产业暴击神豪返利','亏成首富反差喜剧','每日未来商业情报','大国黑科技实业崛起','重生股市金融狙击','消费暴击潇洒人生','收租包租公隐藏大佬','盘活破产工厂逆袭','顶级人脉职场打卡','全球财团并购博弈'],
   golden_fingers:['产业暴击返利系统','亏钱转化个人财富系统','未来七日商业情报日报','跨时代黑科技图纸库','万物真实估值透视眼','未来金融K线预测仪','全职业宗师体验卡','员工幸福度百倍产值加成','消费返现与资产盲盒','重生二十年商业先知记忆'],
   foundation_pillars:{
    era_and_stage:{label:'① 现代都市商界/实业开局舞台',placeholder:'主角开局面临什么财务/创业困局？切入哪个具体行业（芯片/游戏/新能源/金融）？'},
    core_rules:{label:'② 赚钱/暴击机制与财富升级阶梯',placeholder:'从百万启动资金到千亿商业帝国，金手指如何按商业逻辑不断滚雪球？'},
    factions_and_conflict:{label:'③ 资本对手、黑心竞品与合作盟友',placeholder:'初期卡脖子的恶霸资本、傲慢外企或背刺合伙人是谁？'},
    narrative_iron_rules:{label:'④ 都市爽感落地与叙事铁律',placeholder:'如何做到爽感接地气、商战懂行不降智、绝不写油腻舔狗桥段？'}
   },
   seed_placeholder:'选填补充：想写亏钱反差喜剧、未来情报捡漏、金融狙击还是实业黑科技崛起？留空可直接生成！'},
  {id:'都市日常',label:'都市文娱·职业',group:'都市·脑洞',channel:'male',tagline:'重生文娱教父 · 国医圣手 · 古玩鉴宝 · 科技强国 · 轻松日常',
   sub_genres:['重生华娱导演歌神','文抄公平行世界文娱','国医圣手悬壶济世','古玩捡漏赌石鉴宝','大国工匠芯片科研','深夜食堂治愈美食','户外赶海荒野直播','金牌律师/刑侦职场','重返十八岁校园恋爱','全能奶爸萌娃温馨'],
   golden_fingers:['地球全套文娱经典记忆库','神级中医望闻问切医术面板','古玩玉石年份真伪透视眼','科研灵感百倍顿悟光环','全职业熟练度宗师面板','每日三条城市寻宝/职业情报','美食情绪治愈暴击系统','听劝就变强全网养成系统','无系统重生阅历降维','随身时间屋技能练习室'],
   foundation_pillars:{
    era_and_stage:{label:'① 现代行业一线与开局名场面',placeholder:'选秀舞台、三甲急诊、古玩潘家园还是大学校园？开局第一场亮绝活的舞台在哪里？'},
    core_rules:{label:'② 专业绝活/作品库与晋升阶梯',placeholder:'主角靠什么硬核作品、医术、眼力或技术一路封神？怎么避免空喊口号、写足行内质感？'},
    factions_and_conflict:{label:'③ 行业潜规则对手与伯乐挚友',placeholder:'打压新人的流量资本、傲慢权威专家或造假奸商是谁？谁是慧眼识珠的伯乐？'},
    narrative_iron_rules:{label:'④ 接地气烟火气与情绪共鸣铁律',placeholder:'专业细节真实可信，爽点自然不浮夸，让读者看得既解气又舒心！'}
   },
   seed_placeholder:'选填补充：想写重生华娱拍电影唱歌、神医急诊、潘家园鉴宝还是重返十八岁校园？留空可直接生成！'},
  {id:'系统脑洞',label:'系统脑洞',group:'都市·脑洞',channel:'male',tagline:'概念神技 · 叛逆选项 · 破防情绪值 · 人生模拟 · 听劝曝光',
   sub_genres:['反套路叛逆三选一','破防情绪值整活','概念级因果律神技','无限人生模拟器','听劝全网养成变强','天幕盘点曝光万界','折寿副作用全转敌人','万物合成奇葩词条','直播整活震惊全球','迪化误解幕后大佬'],
   golden_fingers:['神级叛逆三选一框','对手破防情绪值抽奖','概念级百分百空手接白刃','万物隐藏弱点说明书','人生模拟器保留神级天赋','直播震惊值兑换仓','全网听劝建议变强系统','天幕投影盘点诸天系统','副作用转移敌人因果锁','全员脑补迪化光环'],
   foundation_pillars:{
    era_and_stage:{label:'① 反差感拉满的日常/超凡舞台',placeholder:'主角所处的常规环境是什么？为何极其适合制造离谱反差名场面？'},
    core_rules:{label:'② 脑洞规则与预期违背机制',placeholder:'概念神技/系统选项如何一环扣一环产出意想不到的喜剧或碾压爽感？'},
    factions_and_conflict:{label:'③ 严肃强敌与乐子破防对照组',placeholder:'哪些一本正经的高手、官方或反派最容易被主角的脑洞操作搞到心态爆炸？'},
    narrative_iron_rules:{label:'④ 笑点密度与爽感递进铁律',placeholder:'如何在搞笑整活的同时保持战力/地位实质升级不烂尾？'}
   },
   seed_placeholder:'选填补充：想写什么离谱概念神技、叛逆选项还是无限人生模拟器？留空可直接按确诊方向生成！'},
  {id:'诡道克系',label:'诡道克系',group:'悬疑·诡秘',channel:'male',tagline:'中式民俗诡仙 · 克系序列魔药 · 代价转嫁 · 异常收容 · 纸扎赶尸',
   sub_genres:['中式民俗诡异修仙','克苏鲁序列魔药晋升','纸扎赶尸阴行奇门','诡异副作用全转敌人','异常收容基金会调查','海上幽灵船深海余烬','赛博邪神污染纪元','旧日梦境行者调查','百鬼夜行道门镇邪','不可名状禁地守夜人'],
   golden_fingers:['旧日污染序列嫁接','诡异代价转嫁因果账册','理智豁免与邪神献祭台','禁忌遗物合成图鉴','死亡视觉回溯眼','民俗禁忌敕令阴印','吞噬诡异升级肉身炉','神秘学魔药配方推演书','诡异打工奴役契约','无外挂冷静悍勇收容官直觉'],
   foundation_pillars:{
    era_and_stage:{label:'① 诡异污染源与代价铁律',placeholder:'世界的异常源头是什么？凡人接触诡异为何会失控或付出代价？'},
    core_rules:{label:'② 序列/民俗超凡晋升体系',placeholder:'职业序列或诡道境界如何晋升？需要何种仪式、锚点或禁忌材料？'},
    factions_and_conflict:{label:'③ 守夜官方与隐秘邪教博弈',placeholder:'镇魔司/守夜人与哪些隐秘教派、诡异宗门明争暗斗？'},
    narrative_iron_rules:{label:'④ 诡谲氛围与智斗反杀铁律',placeholder:'如何在诡异压迫中保持主角悍勇智斗与爽感释放？'}
   },
   seed_placeholder:'选填补充：想写中式民俗诡仙（纸扎/药奴/傩戏）还是蒸汽克系序列魔药？留空可直接生成！'},
  {id:'规则怪谈',label:'规则怪谈',group:'悬疑·诡秘',channel:'male',tagline:'怪谈守则 · 红字漏洞 · 国运直播 · 十日死局 · 硬核悬疑',
   sub_genres:['国运怪谈全球直播','无限诡异公寓守则','十日终焉死局轮回','校园医院动物园怪谈','纯逻辑无外挂硬核破局','现代刑侦悬疑追凶','密室暴风雪山庄推理','给诡异打工反成领导','民俗禁忌村落求生','高智商死亡游戏智斗'],
   golden_fingers:['红字污染规则勘误眼','叛逆作死免疫选项','诡异好感度强行刷满','死亡存档三次读档器','诡异打工反客为主契约','犯罪心理与微表情侧写','隐藏真规则批注笔记本','每日一次时间倒流十秒','规则漏洞法务辩论buff','无外挂纯高智商逻辑推理'],
   foundation_pillars:{
    era_and_stage:{label:'① 封闭怪谈场域与首案纸条守则',placeholder:'首个怪谈发生在什么日常异变场所（如404公寓/夜班医院/末班地铁）？核心几条致命守则是什么？'},
    core_rules:{label:'② 真伪规则逻辑与可利用漏洞',placeholder:'哪些规则是真的、哪些被诡异污染？主角凭什么细节/外挂识破并反利用？'},
    factions_and_conflict:{label:'③ 诡异考官、对手与场外博弈',placeholder:'场内有哪些诡异实体，场外是否有国运直播智囊团或敌对竞争者？'},
    narrative_iron_rules:{label:'④ 公平线索与窒息反转铁律',placeholder:'如何确保每次反转前文都有公平伏笔，同时保持高密度悬念与爽感？'}
   },
   seed_placeholder:'选填补充：想写国运怪谈直播、十日终焉式死局轮回还是纯逻辑密室推理？留空可直接生成！'},
  {id:'科幻末世',label:'科幻末世',group:'科幻·游戏·铁血',channel:'male',tagline:'天灾囤货堡垒 · 废土机械飞升 · 公路求生 · 赛博黑客 · 星际舰队',
   sub_genres:['极寒酷暑天灾囤货堡垒','废土机械飞升机甲','丧尸晶核序列进化','末日无限列车/公路求生','迷雾海岛木筏求生','赛博朋克义体黑客','星际舰队太空歌剧','硬科幻救世文明火种','史前巨兽/虫族灾变','双穿现实末世倒爷'],
   golden_fingers:['末日移动堡垒无限升级','灾前七天百亿囤货空间','机械义体与军工蓝图解析眼','异兽晶核基因进化树','避难所幸存者词条面板','星际火种工业母机','公路载具无限魔改合成炉','两界门从现实搬运末日物资','每日末世安全区与物资情报','机械军团AI母脑暴兵'],
   foundation_pillars:{
    era_and_stage:{label:'① 末日灾变形态与生存倒计时',placeholder:'极寒冰封、公路迷雾、丧尸废土还是星际战舰？开局处于灾前七天还是灾后废土？'},
    core_rules:{label:'② 科技树/载具进化与资源法则',placeholder:'能源、弹药、食物与进化晶核的获取与升级梯次是什么？'},
    factions_and_conflict:{label:'③ 废土军阀、财团方舟与变异生态',placeholder:'开局抢夺资源的暴徒、高层避难所财团与变异兽王分布如何？'},
    narrative_iron_rules:{label:'④ 硬核生存爽感与升级铁律',placeholder:'如何把囤货/造装备/火力压制的画面感写足，杜绝圣母送人头？'}
   },
   seed_placeholder:'选填补充：想写极寒移动堡垒、公路载具求生、废土机甲还是星际舰队？留空可直接生成！'},
  {id:'游戏轻小说',label:'游戏轻小说',group:'科幻·游戏·铁血',channel:'male',tagline:'第四天灾 · NPC面板 · 虚拟网游 · 电竞王朝 · 反套路迪化',
   sub_genres:['第四天灾召唤沙雕玩家','穿成NPC割玩家韭菜','重生网游开服抢神级账号','LOL/王者电竞冠军王朝','反套路迪化误解轻快流','地下城魔王基建养成','卡牌构筑无限决斗','游戏能力具现现实世界','满级大佬新手村装萌新','二次元轻松日常吐槽'],
   golden_fingers:['NPC与玩家双面板收割','召唤沙雕玩家基建主城','世界BOSS模板无限进化','全员脑补迪化光环','满级账号重生开服前一年','电竞极限微操与战术视野','游戏属性装备百倍具现现实','无限融合神级卡牌构筑炉','隐藏任务与版本剧透攻略书','恋爱模拟器反向操作框'],
   foundation_pillars:{
    era_and_stage:{label:'① 游戏/异界舞台与公测时间线',placeholder:'穿进哪类奇幻/星际网游或电竞联赛？距离玩家公测或版本大灾变还有多久？'},
    core_rules:{label:'② 职业面板、玩家机制与版本剧情',placeholder:'主角如何通过发任务/吃经验/改版本剧情或极限操作收割成长红利？'},
    factions_and_conflict:{label:'③ 异界本土帝国、玩家公会与强敌',placeholder:'本土强权、沙雕玩家与幕后大版本BOSS或国际豪门战队如何碰撞？'},
    narrative_iron_rules:{label:'④ 轻快网感与群像欢乐铁律',placeholder:'如何兼顾玩家论坛吐槽乐子与主角硬核升级主线？'}
   },
   seed_placeholder:'选填补充：想写割玩家韭菜的NPC、召唤第四天灾、网游具现还是电竞夺冠？留空可直接生成！'},
  {id:'军事谍战',label:'军事抗战·谍战',group:'科幻·游戏·铁血',channel:'male',tagline:'铁血抗战 · 民国谍战 · 特种兵王 · 军火大亨 · 战术小队',
   sub_genres:['铁血抗战独立团发展','民国双面潜伏谍战','现代特种兵王军旅成长','海外雇佣兵硬核战术','冷战军火工业巨头','空军王牌战机飞行员','近代铁血海权逆袭','军工专家手搓大杀器','维和反恐战术小队','现代穿越支援抗战后勤'],
   golden_fingers:['战功积分兑换军械库','现代与抗战两界后勤补给门','神级枪法与战场态势感知','敌后密电破译与微表情洞察','全套军工弹药兵工厂图纸','士兵忠诚度与战术养成面板','每日敌军调动绝密情报','王牌载具与战机满级驾驶','战争沙盘推演模拟器','无系统纯硬核军事战术与谍战智斗'],
   foundation_pillars:{
    era_and_stage:{label:'① 战场年代坐标与生死开局态势',placeholder:'1937太行抗战、1940上海孤岛谍战、现代军旅演习还是海外战区？开局面临什么敌强我弱死局？'},
    core_rules:{label:'② 火力装备/情报网与战力成长线',placeholder:'枪械弹药、兵工厂后勤或潜伏情报链怎么一点点建起来？主角的硬核底牌是什么？'},
    factions_and_conflict:{label:'③ 狠辣敌酋、潜伏死敌与过命战友',placeholder:'敌方智商在线的联队长/特务头子是谁？身旁有哪些性格鲜明、生死托付的战友？'},
    narrative_iron_rules:{label:'④ 硬核战术细节与家国热血铁律',placeholder:'拒绝手撕鬼子式神剧降智，把战术配合、后勤算计与血性豪情写得酣畅真实！'}
   },
   seed_placeholder:'选填补充：想写铁血抗战发展部队、民国孤岛谍战还是特种兵王海外战术？留空可直接生成！'},
  {id:'古言宅斗',label:'古言宅斗',group:'古言·种田',channel:'female',tagline:'清醒主母 · 宫斗权谋 · 重生换亲 · 世家破局 · 先婚后爱',
   sub_genres:['清醒主母掌家算账','重生换亲虐渣逆袭','宫廷后妃步步高升','抄家流放杀回京城','世家先婚后爱权谋','和离独美京城女首富','双强女官朝堂并肩','继室主母整顿侯府','庶女翻身掌权破局','满门忠烈逆天改命'],
   golden_fingers:['前世十年先知避坑记忆','掌家铁腕账本与人心权衡','医毒双绝随身药庐','古今商脉情报暗阁','皇权秘辛推演朱笔','随身保鲜库房搬空仇家','微表情识破茶艺谎言','前世失传绝技手艺库','朝堂政变提前预警梦','无外挂纯高智商宅门博弈'],
   foundation_pillars:{
    era_and_stage:{label:'① 朝代礼法与高门家族格局',placeholder:'架空王朝的世家爵位、婚嫁规矩与开局侯府/东宫困局是什么？'},
    core_rules:{label:'② 女主破局底牌与事业财权线',placeholder:'女主凭什么手腕、医术、账本或先知记忆稳住财权与话语权？'},
    factions_and_conflict:{label:'③ 宅门仇敌与核心CP绑定利益锁',placeholder:'极品夫家/政敌是谁？女主与男主为何不得不强强联手或互相试探？'},
    narrative_iron_rules:{label:'④ 女频爽感与情感张力铁律',placeholder:'拒绝低智雌竞与恋爱脑，确保每章事业打脸与关系升温双向咬合。'}
   },
   seed_placeholder:'选填补充：想写重生换亲、和离独美还是与冷面权臣双强拉扯？留空可直接按确诊方向生成！'},
  {id:'古言种田',label:'古言种田',group:'古言·种田',channel:'female',tagline:'农门逃荒 · 古代美食 · 医妃基建 · 锦鲤致富 · 烟火发家',
   sub_genres:['荒年逃荒囤货基建','古代美食小食肆发家','医毒农女悬壶致富','女户招赘当家作主','分家断亲农门首富','锦鲤气运旺全家科举','穿越古代开百货连锁','海岛渔村古代赶海','流放边荒种田建城','山野药膳茶坊慢生活'],
   golden_fingers:['现代商超无限补货空间','灵泉良种百倍增产空间','顶级非遗古今美食菜谱','随身现代医药箱与医术','山野珍稀药材寻宝探测眼','锦鲤好运避灾旺家体质','古代轻工业肥皂玻璃工艺','跨时空农贸交易货架','识人断病悬壶圣手直觉','无空间纯靠现代农商智慧发家'],
   foundation_pillars:{
    era_and_stage:{label:'① 古代乡野/逃荒背景与家境困局',placeholder:'荒年逃荒官道、江南水乡小村还是流放荒原？开局一穷二白与极品宗族矛盾是什么？'},
    core_rules:{label:'② 搞钱手艺/空间机制与发家路线',placeholder:'靠什么第一笔营生起家（卤味/药材/良种/玻璃肥皂）？如何一步步买田建庄园成首富？'},
    factions_and_conflict:{label:'③ 极品宗族、恶霸乡绅与靠谱靠山',placeholder:'初期上门打秋风的极品亲戚是谁？忠犬能干的男主与暖心家人如何齐心过日子？'},
    narrative_iron_rules:{label:'④ 古代烟火质感与治愈爽感铁律',placeholder:'写足做菜香气、数铜板银票、盖青砖大瓦房的踏实成就感，温暖又解气！'}
   },
   seed_placeholder:'选填补充：想写荒年逃荒囤货、古代美食食肆还是分家单干农门致富？留空可直接生成！'},
  {id:'现言豪门',label:'现言豪门',group:'现言·职场',channel:'female',tagline:'清醒独美 · 双强拉扯 · 顶级马甲 · 破镜重圆 · 商战并购',
   sub_genres:['清醒独美搞事业','京圈双强极限拉扯','顶级行业掉马甲','离婚追妻火葬场','协议闪婚先婚后爱','真千金断亲不伺候','投行商战宿敌并购','破镜重圆酸涩拉扯','姐弟恋年下忠犬','豪门继承权女掌权人'],
   golden_fingers:['顶级行业神隐大佬马甲库','预知梦避坑止损指南','百亿离婚/止损资产包','资本并购与商战风控直觉','微表情谎言洞察力','顶级科研/设计天赋壁垒','京圈隐秘人脉情报网','协议脱身反杀渣男契约','重生提前抄底核心股权','无外挂清醒人间富贵花'],
   foundation_pillars:{
    era_and_stage:{label:'① 现代都市圈层与行业舞台',placeholder:'投行、科研、法政还是顶豪圈？女主开局的事业坐标与情感处境是什么？'},
    core_rules:{label:'② 女主独立底牌与事业爽点线',placeholder:'女主的核心专业能力、隐藏马甲或资本筹码如何撑起高光打脸？'},
    factions_and_conflict:{label:'③ 偏心渣亲/竞品与核心CP张力',placeholder:'渣前任/绿茶对照组如何衬托女主清醒？男主与女主的宿命反差与唯一偏爱是什么？'},
    narrative_iron_rules:{label:'④ 拒绝油腻霸总与工业糖精铁律',placeholder:'保证女主独立有尊严，感情推拉藏在微动作与潜台词里。'}
   },
   seed_placeholder:'选填补充：想写离婚掉马搞事业，还是双强宿敌极限拉扯？留空可直接按确诊方向生成！'},
  {id:'青春职场',label:'青春职场',group:'现言·职场',channel:'female',tagline:'娱乐圈逆袭 · 校园学霸救赎 · 恋综爆红 · 律政医疗精英 · 暗恋成真',
   sub_genres:['娱乐圈全网黑逆袭顶流','清醒发疯恋综爆红','校园学霸双向救赎','青梅竹马暗恋成真','律政医疗投行精英双强','重生高考改写人生','金牌经纪人/导演捧红顶流','非遗国风设计师出圈','电竞女队冠军逆袭','都市合租烟火慢恋'],
   golden_fingers:['娱乐圈全网黑反转热搜体质','影后级共情共鸣演技光环','重生十年爆款剧本与热歌记忆','学霸过目不忘与思维导图脑','弹幕观众实时风向晴雨表','金牌制作人星探慧眼','直球发疯怼人必爆金句buff','顶级专业技能熟练度面板','重返高三错题全解先知','无外挂真实实力与细腻情感张力'],
   foundation_pillars:{
    era_and_stage:{label:'① 校园/娱乐圈/职场核心舞台',placeholder:'高三重点班、顶流恋综直播间还是红圈律所？女主开局面临什么全网黑或职场打压？'},
    core_rules:{label:'② 实力翻盘底牌与高光名场面',placeholder:'女主靠什么演技、作品、专业案子或学霸成绩完成一次次惊艳打脸？'},
    factions_and_conflict:{label:'③ 资本/绿茶对照组与心动CP线',placeholder:'拉踩买通稿的对家是谁？男主与女主的反差萌、默契扶持或久别重逢拉扯点是什么？'},
    narrative_iron_rules:{label:'④ 鲜活网感与青春细腻质感铁律',placeholder:'弹幕/职场对话鲜活真实不悬浮，拒绝降智雌竞与工业糖精！'}
   },
   seed_placeholder:'选填补充：想写恋综清醒发疯爆红、重返高三学霸逆袭还是律政医疗双强职场？留空可直接生成！'},
  {id:'穿书自救',label:'穿书自救',group:'穿书·年代·读心',channel:'female',tagline:'穿成恶毒女配 · 炮灰摆烂独美 · 改写剧情 · 救赎反派 · 手撕剧本',
   sub_genres:['穿成早死原配独美','恶毒女配摆烂返利','炮灰手撕原著剧本','救赎黑化美强惨反派','穿成反派大佬恶毒后妈','原著女主觉醒拒绝虐恋','穿进修仙文炮灰大师姐','穿进年代文炮灰对照组','给原著剧情批注改命','带反派全家集体上岸'],
   golden_fingers:['原书剧情批注改命笔','恶女摆烂反套路返利','关键节点弹幕剧透眼','协议脱身好感清零契','原著全本剧情先知记忆','反派黑化值实时晴雨表','拒绝走剧情违约暴富系统','改写角色命运功德商城','炮灰保命光环与真话卡','无系统纯靠清醒脑子手撕剧本'],
   foundation_pillars:{
    era_and_stage:{label:'① 原著狗血剧本与炮灰死局',placeholder:'女主穿进了什么书？按原剧情自己还有几天就会被坑死或净身出户？'},
    core_rules:{label:'② 脱身保命法则与反套路金手指',placeholder:'怎么打破原著剧情强修正力？摆烂/改字/剧透如何换来真金白银与生机？'},
    factions_and_conflict:{label:'③ 原著主角团与反派大佬博弈',placeholder:'原男女主的算计是什么？原本冷血的大反派为何对女主彻底改观？'},
    narrative_iron_rules:{label:'④ 清醒幽默与打脸反转铁律',placeholder:'女主拒绝恋爱脑，保持轻快吐槽网感与密集反转爽感。'}
   },
   seed_placeholder:'选填补充：穿成哪种炮灰女配或原配？想走摆烂独美还是手撕剧本？留空可直接生成！'},
  {id:'年代致富',label:'年代致富',group:'穿书·年代·读心',channel:'female',tagline:'七零八零重生 · 赶海囤货 · 随军大院 · 知青高考 · 实业女强',
   sub_genres:['八零赶海摆摊首富','七零随军大院逆袭','灵泉空间带全家吃肉','知青考大学返城翻盘','分家单干美食服装连锁','八零女厂长实业兴家','重生踢渣男嫁硬汉军官','年代文对照组炮灰翻身','海岛随军温馨养娃','九零南下深圳创业女王'],
   golden_fingers:['灵泉百货无限囤货空间','赶海山货寻宝探测眼','年代供销社跨时空交易','顶级厨艺裁缝致富手艺','四十年商业先知记忆','药膳医术悬壶致富','未来服装爆款设计图鉴','年代每日捡漏风口情报','随身保鲜物资储物柜','无空间纯靠清醒脑子与年代先知'],
   foundation_pillars:{
    era_and_stage:{label:'① 年代背景与生活烟火舞台',placeholder:'70/80年代的渔村、大院还是县城供销社？当时的物价票据与时代红利是什么？'},
    core_rules:{label:'② 致富手艺/空间机制与搞钱路线',placeholder:'第一桶金怎么赚（赶海/卤味/服装厂/倒腾物资）？怎么一步步做到万元户、大老板？'},
    factions_and_conflict:{label:'③ 极品吸血亲戚与硬汉忠犬靠山',placeholder:'开局逼婚占便宜的极品是谁？靠谱家人与护短硬汉男主如何并肩过日子？'},
    narrative_iron_rules:{label:'④ 年代烟火气与踏实爽感铁律',placeholder:'多写食物香气、数钞票细节与真实时代变迁，爽感温暖治愈。'}
   },
   seed_placeholder:'选填补充：想写七零随军大院还是八零赶海摆摊创业？留空可直接按确诊方向生成！'},
  {id:'读心团宠',label:'读心团宠',group:'穿书·年代·读心',channel:'female',tagline:'全家偷听心声 · 吃瓜剧透 · 满朝读心 · 奶团福宝 · 团宠翻盘',
   sub_genres:['全家偷听豪门吃瓜','满朝文武听见心声','奶团福宝带全家改命','吃瓜系统团宠躺赢','修仙宗门全员听见小师妹心声','满门忠烈听心声避死劫','娱乐圈直播偷听吃瓜','反派全家偷听我剧透','年代大院萌宝心声报喜','皇室全员偷听公主心声'],
   golden_fingers:['全家偷听吃瓜吐槽心声','满朝文武听见心声剧透','实时吃瓜爆料雷达系统','锦鲤气运团宠福星光环','反派全员觉醒洗白光环','弹幕吐槽变现百宝商城','全员结局剧本实时查阅器','听见心声好感度暴涨buff','动物植物八卦传声筒','吃瓜震惊值兑换绝世珍宝'],
   foundation_pillars:{
    era_and_stage:{label:'① 读心触发舞台与原定炮灰危机',placeholder:'豪门认亲宴还是古代金銮殿？女主和家人原本面临什么悲惨坑局？'},
    core_rules:{label:'② 心声泄露范围与吃瓜爆笑机制',placeholder:'谁能听见女主心声（全家/皇帝/反派）？女主为何迟迟没发现，从而制造顶级喜剧反差？'},
    factions_and_conflict:{label:'③ 虚伪渣反派与全员护短团宠组',placeholder:'有哪些绿茶/奸臣等着被心声扒皮？原本冷漠的家人听完心声后如何大型真香护短？'},
    narrative_iron_rules:{label:'④ 爆笑吃瓜与甜爽节奏铁律',placeholder:'每章必有高能吃瓜瓜田+家人憋笑听心声打脸名场面，全程零憋屈！'}
   },
   seed_placeholder:'选填补充：想写现代豪门全家读心，还是古代满朝文武听心声吃瓜？留空可直接生成！'},
  {id:'快穿攻略',label:'快穿攻略',group:'快穿·女强·幻想',channel:'female',tagline:'万渣朝凰 · 虐渣逆袭 · 无CP大女主 · 小世界改命 · 影视快穿',
   sub_genres:['万渣朝凰爽文虐渣','满级大佬退休快穿','无CP宿主专注事业','拯救小世界美强惨','影视剧女配快穿改命','帮炮灰原主逆袭复仇','切片宿命男主跨界重逢','快穿基建当女帝首富','宫斗宅斗年代轮番爽','反套路气哭系统快穿'],
   golden_fingers:['快穿满级大佬全能技能库','虐渣爽感功德积分商城','小世界时间静止脱离卡','气运剥夺与功德金光','原主记忆一键读取仪','真话药剂与因果反噬符','跨世界储物随身小空间','渣男悔恨值变现面板','无系统高维灵魂自主穿梭','原世界影视剧情全知记忆'],
   foundation_pillars:{
    era_and_stage:{label:'① 快穿局/时空锚点与任务规则',placeholder:'女主为何绑定快穿任务？任务结算、功德值与脱离小世界的规则是什么？'},
    core_rules:{label:'② 首个小世界原主执念与死局',placeholder:'第 1 个小世界是什么题材（如年代/豪门/古代/影视）？原主最痛的遗憾与必须打脸的对象是谁？'},
    factions_and_conflict:{label:'③ 渣男白莲对照组与高维主线',placeholder:'除了小世界虐渣，快穿局背后或灵魂碎片隐藏着什么贯穿全书的终极大悬念？'},
    narrative_iron_rules:{label:'④ 快节奏换地图与爽点闭环铁律',placeholder:'每个小世界控制在精炼篇幅内完成彻底爽感收束，无缝切入下一世界。'}
   },
   seed_placeholder:'选填补充：第一个快穿小世界想打脸哪种剧本？留空可直接按确诊方向生成！'},
  {id:'女强修仙',label:'女强修仙',group:'快穿·女强·幻想',channel:'female',tagline:'无CP大道独行 · 退宗剑修 · 小师妹卷王 · 丹阵神兽 · 女帝证道',
   sub_genres:['无CP剑修大道独行','退宗断情卷哭全仙门','被夺灵根反杀复仇','丹器符阵全能灵植','契约神兽团魂修仙','疯批师门欢乐养成','穿成修仙文炮灰大师姐','魔尊女帝霸气争霸','凡人女修稳健长生','玄门算命捉鬼大佬'],
   golden_fingers:['混沌剑骨百倍悟性面板','上古灵植丹道随身空间','契约神兽无限进化图鉴','卷王修行熟练度破限面板','因果瞳术看破虚妄破绽','玄门功德捉鬼算命罗盘','夺回气运反噬天骄印','上古剑尊残魂秘传传承','宗门气运养成团魂祭坛','无外挂纯粹坚韧剑心证道'],
   foundation_pillars:{
    era_and_stage:{label:'① 仙界宗门生态与退宗/破局切口',placeholder:'九大仙门还是玄门现代？女主开局被旧师门夺灵根或陷害的处境是什么？'},
    core_rules:{label:'② 剑道/丹阵境界与修炼成长线',placeholder:'女主的核心修为阶梯、灵植空间或剑道顿悟机制如何稳步晋升？'},
    factions_and_conflict:{label:'③ 偏心旧师门/强敌与护短新同门',placeholder:'昔日打压女主的偏心师尊师兄是谁？新宗门伙伴如何并肩高燃成长？'},
    narrative_iron_rules:{label:'④ 纯粹女强格局与无降智铁律',placeholder:'女主心智坚韧、不靠男性施舍破局，格局与战力同步起飞！'}
   },
   seed_placeholder:'选填补充：想写退宗剑修女强无CP、疯批新师门团魂还是现代玄门算命大佬？留空可直接生成！'},
  {id:'无限规则',label:'无限规则',group:'快穿·女强·幻想',channel:'female',tagline:'女频梦魇无限流 · 规则怪谈大佬 · 诡异民宿 · 末日囤货大女主',
   sub_genres:['女频梦魇直播无限流','冷艳大佬通关规则怪谈','诡异民宿/酒店经营流','惊悚逃生卡牌智斗','末日天灾百亿囤货大女主','公路列车求生女强','死亡副本双强联手','NPC诡异反被女主收服','无CP高智商无限求生','污染废土安全屋基建'],
   golden_fingers:['无限副本诡秘SSR卡牌库','红字污染规则勘误视界','无限储物百亿末日囤货空间','诡异民宿/安全屋无限升级','死亡回档三次复盘机会','诡异BOSS好感度强控印','直播打赏兑换保命神道具','万物隐藏线索高亮提示眼','概念级免疫必杀反制符','无外挂绝对冷静高智商推理'],
   foundation_pillars:{
    era_and_stage:{label:'① 无限副本/怪谈/末日倒计时舞台',placeholder:'梦魇直播副本、规则怪谈公寓还是天灾末日前七天？首轮致命危机是什么？'},
    core_rules:{label:'② 通关规则/卡牌技能与生存法则',placeholder:'副本守则漏洞、卡牌技能或安全屋升级机制如何运转？女主怎么建立绝对先手？'},
    factions_and_conflict:{label:'③ 诡异BOSS/人性恶人与可靠盟友',placeholder:'除了恐怖怪物，还有哪些背后捅刀的玩家或自私极品？谁是值得托付的强强搭档？'},
    narrative_iron_rules:{label:'④ 惊悚窒息感与大女主飒爽铁律',placeholder:'逻辑自洽、绝不圣母拖后腿，在高压惊悚氛围中把智斗反杀写得酣畅淋漓！'}
   },
   seed_placeholder:'选填补充：想写女频梦魇无限流、规则怪谈大佬还是天灾末日囤货安全屋？留空可直接生成！'},
  {id:'悬疑救赎',label:'悬疑救赎',group:'快穿·女强·幻想',channel:'female',tagline:'双强探案 · 时间循环 · 微表情共感 · 古代女仵作 · 双向救赎',
   sub_genres:['都市刑侦双强探案','死亡时间循环破局','古代女法医查悬案','犯罪心理侧写追凶','暗黑悬疑双向救赎','民国奇案侦探搭档','法医鉴证硬核断案','失忆密室逃脱揭秘','连环奇案单元剧','枕边人悬疑反转'],
   golden_fingers:['死亡时间循环回溯','现场微表情共感视界','凶案物证记忆拼图','古今法医验尸绝学','犯罪心理侧写推演脑','触摸遗物回溯三秒残影','谎言心跳频率敏锐听觉','古籍奇案法医学全录','双强搭档绝对默契直觉','无外挂硬核双强刑侦推理'],
   foundation_pillars:{
    era_and_stage:{label:'① 悬疑案发舞台与首案核心死局',placeholder:'现代雨夜都市还是古代京兆府？第 1 起核心命案的诡异现场与时间压力是什么？'},
    core_rules:{label:'② 推理线索链与特殊感知/循环机制',placeholder:'女主如何公平发现常人忽略的物证或循环规律，确保推理滴水不漏？'},
    factions_and_conflict:{label:'③ 幕后连环凶手与双强搭档羁绊',placeholder:'贯穿全书的幕后黑手是谁？男女主如何从互相试探走向生死托付？'},
    narrative_iron_rules:{label:'④ 悬疑张力与情感克制铁律',placeholder:'案情硬核、不降智、感情线在生死并肩中自然升温不喧宾夺主。'}
   },
   seed_placeholder:'选填补充：想写现代刑侦侧写、时间循环还是古代女仵作？留空可直接按确诊方向生成！'},
  {id:'星际幻想',label:'星际幻想',group:'快穿·女强·幻想',channel:'female',tagline:'星际机甲军校 · 兽世种田基建 · 西幻恶女魔法 · 哨向治愈 · 赛博废土',
   sub_genres:['星际军校机甲单兵女强','远古兽世种田基建团宠','西幻魔法学院恶女逆袭','星际SSS级向导精神安抚','赛博废土自然植物治愈','星际美食直播爆红全宇宙','星海女指挥官征战虫族','西幻公爵府先婚后爱','机械师手搓神级机甲','人鱼/龙族星际奇幻救赎'],
   golden_fingers:['SSS级精神力与机甲超频天赋','星际古地球美食与自然植物图鉴','神级机甲设计修理解析眼','远古兽世现代基建科技树','全系元素亲和魔法天赋','哨向精神海域深层净化力','星际黑市寻宝与废料修复炉','西幻原著恶女剧本先知记忆','星网全宇宙直播情绪值商城','无外挂纯粹铁血军校单兵实力'],
   foundation_pillars:{
    era_and_stage:{label:'① 星际联邦/西幻/兽世大舞台',placeholder:'帝国军校、污染废土、魔法学院还是远古兽世？女主开局面临什么底层困局？'},
    core_rules:{label:'② 精神力机甲/魔法/治愈成长体系',placeholder:'SSS级精神力、机甲制造、古地球自然治愈还是元素魔法如何一路封神？'},
    factions_and_conflict:{label:'③ 虫族异兽/权贵世家与并肩战友',placeholder:'星际皇室世家、虫族母巢或学院傲慢对手是谁？谁和女主强强联手燃爆全场？'},
    narrative_iron_rules:{label:'④ 宏大幻想画面感与爽感铁律',placeholder:'兼顾机甲轰鸣/魔法绚烂/美食香气与大女主飒爽格局，绝不沦为依附型恋爱文！'}
   },
   seed_placeholder:'选填补充：想写星际军校机甲女强、星际古地球美食、西幻魔法恶女还是兽世种田？留空可直接生成！'}
 ];
 function resolveChannelId(spec={}){
  const raw=String(spec?.channel||spec?.channelLabel||'').trim().toLowerCase();
  if(raw==='female'||raw.includes('女频'))return 'female';
  if(raw==='male'||raw.includes('男频'))return 'male';
  const g=GENRE_ALIAS_MAP[String(spec?.genre||'').trim()]||String(spec?.genre||'').trim();
  const hit=GENRE_MATRIX.find(x=>x.id===g);
  return hit?hit.channel:'male';
 }
 function getChannelGenres(channel='male',matrix=GENRE_MATRIX){
  const ch=channel==='female'?'female':'male';
  const list=Array.isArray(matrix)&&matrix.length?matrix:GENRE_MATRIX;
  return list.filter(x=>x&&x.channel===ch);
 }
 function getGenreCharter(genre='',channel='',matrix=GENRE_MATRIX){
  const list=Array.isArray(matrix)&&matrix.length?matrix:GENRE_MATRIX;
  const clean=GENRE_ALIAS_MAP[String(genre||'').trim()]||String(genre||'').trim();
  const exact=list.find(x=>x&&x.id===clean);
  if(exact&&(!channel||exact.channel===channel))return exact;
  if(exact&&!channel)return exact;
  const ch=channel==='female'?'female':'male';
  return list.find(x=>x&&x.channel===ch)||list[0];
 }
 const GENRE_BASE_SCORES={
  '诸天无限':[94,94],'玄幻修仙':[94,93],'都市异能':[93,93],'系统脑洞':[92,93],
  '历史权谋':[92,93],'年代重生':[92,92],'影视同人':[91,92],'诡道克系':[91,92],
  '都市神豪':[91,90],'科幻末世':[90,91],'规则怪谈':[90,90],'仙侠洪荒':[90,90],
  '奇幻领主':[89,90],'都市日常':[89,90],'游戏轻小说':[89,89],'军事谍战':[88,89],
  '穿书自救':[94,94],'年代致富':[93,93],'古言宅斗':[93,93],'女强修仙':[92,93],
  '读心团宠':[92,91],'无限规则':[91,92],'古言种田':[91,91],'现言豪门':[91,90],
  '快穿攻略':[90,91],'悬疑救赎':[90,91],'星际幻想':[90,91],'青春职场':[89,90]
 };
 const PLATFORM_GENRE_BOOSTS={
  fanqie:{
   '系统脑洞':[6,5],'都市异能':[5,5],'诸天无限':[4,4],'年代重生':[4,4],'都市神豪':[5,4],
   '规则怪谈':[4,4],'科幻末世':[3,3],'影视同人':[3,3],'历史权谋':[2,2],'玄幻修仙':[2,2],
   '都市日常':[2,1],'诡道克系':[1,1],
   '年代致富':[5,5],'读心团宠':[6,5],'穿书自救':[4,4],'现言豪门':[4,4],'古言种田':[4,3],
   '古言宅斗':[3,3],'快穿攻略':[3,2],'女强修仙':[2,2],'无限规则':[2,2]
  },
  qidian:{
   '玄幻修仙':[4,5],'诸天无限':[4,4],'历史权谋':[5,5],'诡道克系':[5,6],'仙侠洪荒':[4,4],
   '奇幻领主':[4,4],'科幻末世':[3,4],'都市日常':[3,3],'影视同人':[3,3],'游戏轻小说':[3,3],
   '年代重生':[2,2],'军事谍战':[2,2],
   '女强修仙':[6,5],'古言宅斗':[4,4],'无限规则':[5,4],'悬疑救赎':[4,4],'穿书自救':[3,3],
   '古言种田':[3,3],'星际幻想':[3,4]
  },
  jinjiang:{
   '穿书自救':[4,4],'无限规则':[6,6],'星际幻想':[6,5],'悬疑救赎':[5,5],'女强修仙':[5,5],
   '青春职场':[5,5],'古言宅斗':[3,3],'快穿攻略':[3,3],'古言种田':[2,3],'年代致富':[2,2],
   '诡道克系':[4,4],'诸天无限':[3,3],'历史权谋':[3,3],'游戏轻小说':[3,3]
  },
  qimao:{
   '都市神豪':[7,7],'年代重生':[6,6],'历史权谋':[5,5],'都市异能':[4,4],'系统脑洞':[4,3],
   '玄幻修仙':[3,3],'诸天无限':[3,2],'军事谍战':[3,2],
   '古言宅斗':[5,5],'年代致富':[5,5],'古言种田':[5,5],'现言豪门':[5,5],'读心团宠':[4,3],
   '穿书自救':[3,3]
  },
  feilu:{
   '影视同人':[7,6],'诸天无限':[4,4],'系统脑洞':[6,5],'游戏轻小说':[6,5],'奇幻领主':[5,5],
   '仙侠洪荒':[5,5],'都市异能':[4,3],'科幻末世':[3,3],
   '快穿攻略':[6,6],'读心团宠':[5,4],'穿书自救':[4,4],'星际幻想':[4,4]
  }
 };
 const PLATFORM_KEYWORD_BOOSTS={
  fanqie:[['长生',2,2],['情报',3,3],['词条',3,3],['脑洞',3,2],['神豪',3,2],['囤货',3,3],['赶山',3,2],['规则',2,2],['面板',2,2],['倒爷',3,2],['两界门',2,2],['同时穿越',3,3],['返现',2,2],['心声',3,3],['摆烂',2,2],['挂机',2,2],['直播',2,2],['弹幕',2,2]],
  qidian:[['长生',3,3],['影视',2,2],['诸天',2,2],['熟练度',3,3],['诡',3,3],['权谋',3,3],['工业',2,3],['两界',2,3],['巫师',2,3],['领主',2,2],['幕后',3,3],['百世',3,3],['模拟器',2,3],['凡人',2,3],['科举',2,2],['因果',2,3]],
  jinjiang:[['无限',3,3],['穿书',3,3],['星际',3,3],['救赎',3,3],['宿敌',3,3],['清醒',2,3],['摆烂',3,3],['悬疑',3,3],['无CP',2,3],['机甲',2,3],['非遗',2,3],['弹幕',3,2],['恶女',2,3],['马甲',2,2]],
  qimao:[['年代',3,3],['神豪',3,3],['宅斗',3,3],['种田',3,3],['赶海',3,2],['鉴宝',3,3],['医毒',3,3],['发家',3,3],['空间',2,3],['离婚',2,2],['退婚',2,2],['军工',2,2],['实业',2,3]],
  feilu:[['影视',3,3],['动漫',3,3],['满级',3,3],['悟性',3,3],['聊天群',3,3],['百倍',3,3],['洪荒',3,3],['全民',3,3],['同人',3,3],['同时穿越',3,3],['暴击',3,2],['无敌',2,2],['领主',2,2]]
 };
 function computeTrendBadge(heat,rec,isLive=false){
  if(isLive)return '新风口';
  if(heat>=97&&rec>=96)return '爆款王';
  if(heat>=95)return '飙升';
  if(rec>=95)return '高推';
  return '长青';
 }
 function scoreTrendItem(item,origIdx,platformId='fanqie'){
  const platKey=PLATFORM_GENRE_BOOSTS[platformId]?platformId:'fanqie';
  const isObj=item&&typeof item==='object';
  const name=String(isObj?(item.name||''):(item||'')).trim();
  const isLive=Boolean(isObj&&item.is_live);
  let heat,rec;
  if(isLive&&Number.isFinite(Number(item.heat_score))&&Number.isFinite(Number(item.rec_score))){
   heat=Math.max(84,Math.min(99,Math.round(Number(item.heat_score))));
   rec=Math.max(85,Math.min(99,Math.round(Number(item.rec_score))));
  }else{
   const baseH=Math.max(84,96-origIdx);
   const baseR=Math.max(85,96-Math.floor((origIdx*9)/10));
   let hb=0,rb=0;
   for(const [kw,dh,dr] of (PLATFORM_KEYWORD_BOOSTS[platKey]||[])){
    if(name.includes(kw)){hb=Math.min(3,hb+dh);rb=Math.min(3,rb+dr)}
   }
   const cap=isLive?99:98;
   heat=Math.max(84,Math.min(cap,baseH+hb));
   rec=Math.max(85,Math.min(cap,baseR+rb));
   if(isLive){heat=Math.max(97,heat);rec=Math.max(96,rec)}
  }
  const comp=Math.round((heat*0.55+rec*0.45)*100)/100;
  return {
   name,
   heat_score:heat,
   rec_score:rec,
   composite_score:comp,
   badge:computeTrendBadge(heat,rec,isLive),
   is_live:isLive,
   reason:String((isObj&&item.reason)||'').trim()||(isLive?'实时风口雷达捕获的最新高热方向':'当前平台近期高点击高完读验证方向'),
   updated_at:String((isObj&&item.updated_at)||''),
   _origIdx:origIdx
  };
 }
 function sortScoredEntries(list){
  return [...list].sort((a,b)=>{
   if(b.composite_score!==a.composite_score)return b.composite_score-a.composite_score;
   if(b.heat_score!==a.heat_score)return b.heat_score-a.heat_score;
   if(b.rec_score!==a.rec_score)return b.rec_score-a.rec_score;
   if(Boolean(b.is_live)!==Boolean(a.is_live))return a.is_live?-1:1;
   return (a._origIdx||0)-(b._origIdx||0);
  }).map(({_origIdx,...rest})=>rest);
 }
 function rankCatalogForPlatform(matrix=GENRE_MATRIX,gfLibrary=GOLDEN_FINGER_LIBRARY,platformId='fanqie'){
  const platKey=PLATFORM_GENRE_BOOSTS[String(platformId||'').trim().toLowerCase()]?String(platformId||'').trim().toLowerCase():'fanqie';
  const boosts=PLATFORM_GENRE_BOOSTS[platKey]||{};
  const srcMatrix=Array.isArray(matrix)&&matrix.length?matrix:GENRE_MATRIX;
  const scoredGenres=srcMatrix.map((g,gIdx)=>{
   const rawSubs=(Array.isArray(g.sub_genre_items)&&g.sub_genre_items.length)?g.sub_genre_items:(Array.isArray(g.sub_genres)?g.sub_genres:[]);
   const rawGfs=(Array.isArray(g.golden_finger_items)&&g.golden_finger_items.length)?g.golden_finger_items:(Array.isArray(g.golden_fingers)?g.golden_fingers:[]);
   const subItems=sortScoredEntries(rawSubs.map((it,idx)=>scoreTrendItem(it,idx,platKey)));
   const gfItems=sortScoredEntries(rawGfs.map((it,idx)=>scoreTrendItem(it,idx,platKey)));
   const liveCount=subItems.filter(x=>x.is_live).length+gfItems.filter(x=>x.is_live).length;
   const [bh0,br0]=GENRE_BASE_SCORES[g.id]||[89,89];
   const [dh,dr]=boosts[g.id]||[0,0];
   const cap=liveCount>0?99:98;
   const gHeat=Math.max(84,Math.min(cap,bh0+dh+(liveCount>0?1:0)));
   const gRec=Math.max(85,Math.min(cap,br0+dr+(liveCount>0?1:0)));
   const gComp=Math.round((gHeat*0.55+gRec*0.45)*100)/100;
   return {
    ...g,
    heat_score:gHeat,
    rec_score:gRec,
    composite_score:gComp,
    badge:computeTrendBadge(gHeat,gRec,liveCount>0),
    live_count:liveCount,
    sub_genres:subItems.map(x=>x.name),
    sub_genre_items:subItems,
    golden_fingers:gfItems.map(x=>x.name),
    golden_finger_items:gfItems,
    _origIdx:gIdx
   };
  });
  const maleGenres=sortScoredEntries(scoredGenres.filter(x=>x.channel==='male'));
  const femaleGenres=sortScoredEntries(scoredGenres.filter(x=>x.channel==='female'));
  const srcLib=gfLibrary&&typeof gfLibrary==='object'?gfLibrary:GOLDEN_FINGER_LIBRARY;
  const rankedLib={};
  for(const ch of ['male','female']){
   const cats=Array.isArray(srcLib[ch])&&srcLib[ch].length?srcLib[ch]:(GOLDEN_FINGER_LIBRARY[ch]||[]);
   rankedLib[ch]=cats.map(cat=>{
    const rawItems=(Array.isArray(cat.scored_items)&&cat.scored_items.length)?cat.scored_items:(Array.isArray(cat.items)?cat.items:[]);
    const scored=sortScoredEntries(rawItems.map((it,idx)=>scoreTrendItem(it,idx,platKey)));
    return {...cat,items:scored.map(x=>x.name),scored_items:scored};
   });
  }
  return {platform:platKey,genre_matrix:[...maleGenres,...femaleGenres],golden_finger_library:rankedLib};
 }
 const GENERIC_NAMES=new Set(['','未知','主角','我','你','他','她','第一人称','第二人称','第三人称','第三人称限知','第三人称全知','第三人称群像','旁白','上帝视角','多视角','全知视角','无','暂无','新人物','新地点','默认']);

 function getPovMeta(povId){
  return POVS.find(item=>item.id===povId)||POVS[0];
 }
 function getChannelMeta(channelId){
  return CHANNELS.find(item=>item.id===channelId||item.label===channelId)||CHANNELS[0];
 }
 function getPlatformMeta(platformId){
  const raw=String(platformId||'').trim().toLowerCase();
  if(!raw)return null;
  return PLATFORMS.find(p=>p.id===raw||p.label.toLowerCase()===raw||p.shortLabel.toLowerCase()===raw)||null;
 }
 function detectPlatformFromText(text){
  const s=String(text||'').trim();
  if(!s)return '';
  if(/(番茄|红果|抖音小说|fanqie)/i.test(s))return 'fanqie';
  if(/(七猫|免费小说|qimao)/i.test(s))return 'qimao';
  if(/(飞卢|feilu)/i.test(s))return 'feilu';
  if(/(晋江|jjwxc|jinjiang)/i.test(s))return 'jinjiang';
  if(/(起点|创世|阅文|qidian)/i.test(s))return 'qidian';
  return '';
 }
 function isFastDopaminePlatform(platformId){
  return ['fanqie','qimao','feilu'].includes(String(platformId||'').trim().toLowerCase());
 }
 function normalizeSpec(raw={}){
  const src=raw&&typeof raw==='object'?raw:{};
  const hint=String(src.hint||'').trim().slice(0,3000);
  const platMeta=getPlatformMeta(src.platform)||getPlatformMeta(detectPlatformFromText(hint));
  const platform=platMeta?platMeta.id:'';
  const platformLabel=platMeta?platMeta.label:'';
  const channelMeta=getChannelMeta(src.channel);
  const genre=String(src.genre||'玄幻修仙').trim().slice(0,40)||'玄幻修仙';
  const tropes=Array.isArray(src.tropes)
   ?[...new Set(src.tropes.map(x=>String(x||'').trim()).filter(Boolean))].slice(0,4)
   :[];
  const povMeta=getPovMeta(src.pov);
  const totalChapters=Math.max(3,Math.min(5000,Math.round(Number(src.totalChapters)||300)));
  const defaultVols=Math.max(1,Math.min(60,Math.round(totalChapters/50)||1));
  const totalVolumes=Math.max(1,Math.min(60,Math.round(Number(src.totalVolumes)||defaultVols)));
  const defaultWpc=platMeta?platMeta.defaultWpc:3000;
  const rawWpc=Number(src.wordsPerChapter);
  const wordsPerChapter=Math.max(1000,Math.min(10000,Math.round((Number.isFinite(rawWpc)&&rawWpc>0)?rawWpc:defaultWpc)));
  const scaleId=SCALES.some(s=>s.id===src.scaleId)?src.scaleId:'standard';
  const totalScaleId=TOTAL_SCALES.some(s=>s.id===src.totalScaleId)?src.totalScaleId:'';
  return {
   platform,
   platformLabel,
   presetId:String(src.presetId||src.preset_id||'').trim().slice(0,64),
   channel:channelMeta.id,
   channelLabel:channelMeta.label,
   genre,
   tropes,
   goldenFinger:String(src.goldenFinger||'').trim().slice(0,220),
   pov:povMeta.id,
   povLabel:povMeta.label,
   totalScaleId,
   totalChapters,
   totalVolumes,
   wordsPerChapter,
   totalWords:totalChapters*wordsPerChapter,
   scaleId,
   protagonistName:String(src.protagonistName||'').trim().slice(0,24),
   archetype:String(src.archetype||'').trim().slice(0,24),
   romance:String(src.romance||'').trim().slice(0,24),
   pacing:String(src.pacing||'').trim().slice(0,32),
   hint,
   savedAt:Number(src.savedAt||0)
  };
 }
 function loadBookSpec(projectId=typeof requestedProject==='string'?requestedProject:'default'){
  try{
   if(typeof localStorage==='undefined')return null;
   const raw=JSON.parse(localStorage.getItem(SPEC_KEY_PREFIX+projectId)||'null');
   return raw&&typeof raw==='object'?normalizeSpec(raw):null;
  }catch{return null}
 }
 function saveBookSpec(projectId,spec){
  const pid=projectId||(typeof requestedProject==='string'?requestedProject:'default');
  const clean=normalizeSpec({...spec,savedAt:Date.now()});
  try{if(typeof localStorage!=='undefined')localStorage.setItem(SPEC_KEY_PREFIX+pid,JSON.stringify(clean))}catch{}
  return clean;
 }
 function formatBookScaleSummary(spec){
  const s=normalizeSpec(spec);
  const wan=(s.totalWords/10000);
  const wanText=wan>=10?`${Math.round(wan)} 万字`:`${wan.toFixed(1).replace(/\.0$/,'')} 万字`;
  return `共 ${s.totalVolumes} 卷 · 预计 ${s.totalChapters} 章 · 单章 ${s.wordsPerChapter.toLocaleString()} 字 · 约 ${wanText}`;
 }
 function formatPovLabel(heroName,povId='third_limited'){
  const hero=cleanEntityName(heroName)||'主角';
  const meta=getPovMeta(povId);
  if(meta.id==='first_person')return `${hero}（第一人称「我」）`;
  if(meta.id==='second_person')return `${hero}（第二人称「你」）`;
  if(meta.id==='third_multi')return `${hero}（第三人称多视角）`;
  if(meta.id==='third_omniscient')return `${hero}（第三人称全知）`;
  return `${hero}（第三人称限知）`;
 }
 function suggestTitles(genre='玄幻修仙',tropes=[],platform=''){
  const rawG=String(genre||'').trim();
  const g=GENRE_ALIAS_MAP[rawG]||rawG;
  const t=Array.isArray(tropes)?tropes:[];
  const fast=isFastDopaminePlatform(platform);
  const pool=[];
  if(fast){
   if(g==='诸天无限')pool.push('诸天：从影视世界不死长生开始熬死万界','同时穿越：九十九个我共享万界成圣','诸天自由穿：无主神束缚，我从九叔世界成仙','诸天万界：从武侠影视一路苟到仙帝');
   if(g==='影视同人')pool.push('港综：从卧底开始，熬成香江地下教父','影视诸天：我在各大剧组世界长生不老','四合院：开局拒绝吸血，我靠手艺成大院神话');
   if(g==='年代重生')pool.push('重返1978：从长白山赶山打猎开始宠妻致富','重生1980：我靠倒腾物资干成香江首富','年代重工：让你修拖拉机，你手搓五代机？');
   if(g==='仙侠洪荒')pool.push('洪荒：截教大师兄，开局劝通天封山苟到无敌','王朝斩妖司：斩妖就涨百年道行，我劈碎天门','西游：我把九九八十一难改成了全员成圣路');
   if(g==='奇幻领主')pool.push('全民领主：我的最弱哥布林能无限合成神明','让你去守荒原边陲，你把领地建成魔法帝国？','巫师世界：开局生物芯片解析真理，我成至高');
   if(g==='都市日常')pool.push('文娱：让你写首口水歌，你把乐坛唱哭了？','国医圣手：急诊室一针回春，全院专家跪求收徒','鉴宝：开局地摊五十块，捡漏价值十亿国宝');
   if(g==='军事谍战')pool.push('抗战：让你守山头，你把独立团打成合成旅？','民国谍战：代号惊蛰，我把敌人老巢搬空了','让你去当炊事兵，你成全军最强特种兵王？');
   if(g==='古言种田')pool.push('逃荒荒年：我靠现代商超空间带全村顿顿吃肉','穿成农门恶毒长嫂，我靠摆摊美食成京城首富');
   if(g==='青春职场')pool.push('恋综发疯后，全网黑糊咖靠清醒语录爆红了','重返高三：甩开PUA学渣，我考上清北惊艳全场');
   if(g==='无限规则')pool.push('无限副本：别人尖叫逃命，冷面女王把BOSS气哭','末日天灾囤货百亿，我在安全屋里炫火锅看渣男冻哭');
   if(g==='星际幻想')pool.push('星际军校：废柴垃圾星少女手搓神级机甲杀穿联赛','穿到星际卖古地球美食，全宇宙元帅排队求加餐');
   if(g==='规则怪谈')pool.push('规则怪谈：我的选项有点叛逆','国运怪谈：我能看见被诡异涂改的真规则','让你遵守夜班守则，你反手给院长开病历？');
   if(g==='都市异能')pool.push('高武：让你觉醒废品，你反手掏出核武？','全民转职：我把生活技能练成灭世神技','退婚当天，我的强化面板直接点满级','都市高武：每日三条神级情报，我截胡全城机缘');
   if(g==='都市神豪')pool.push('亏成首富：让你败家，你做成世界五百强？','每天三条未来情报，我从摆摊干成商业巨鳄','神豪：让你去收购破厂，你造出光刻机了？');
   if(g==='系统脑洞')pool.push('让你代管新兵连，全成特种兵王了？','概念神技：只要敢放狠话，必被我反手秒杀','反派破防就暴击，我靠嘴毒把全网气疯');
   if(g==='玄幻修仙')pool.push('让你去当杂役，你把老祖宗炼成了丹？','长生修仙：我把凡人功法肝到了大帝境','宗门签到百年，出山那天举世跪迎','退婚后，我觉醒了无限掠夺词条面板');
   if(g==='诡道克系')pool.push('诡异修仙：我的功法副作用全转给敌人','民俗诡道：开局把纸人扎成阴间大帝','克系序列：别人掉理智我把邪神当电池');
   if(g==='历史权谋')pool.push('让你去流放边关，你把荒城建成帝国首都？','穿成败家皇子，我造出火炮横推天下','大明：开局剧透土木堡，老朱连夜换太子');
   if(g==='科幻末世')pool.push('极寒末世：我的钢铁移动堡垒能无限升级','灾变前七天：我打造百亿地下方舟横扫末日','废土机械飞升：我手搓机甲横推亿万尸潮');
   if(g==='游戏轻小说')pool.push('穿成游戏隐藏NPC，我靠玩家打工干成神明','第四天灾：我召唤沙雕玩家把异界帝国肝崩了','开服前一年：我把全服最终BOSS收成小弟');
   if(g==='读心团宠')pool.push('全家偷听我心声，炮灰真千金成了团宠','满朝文武听我心声吃瓜，皇帝连夜抄了奸臣家','我只想躺平吃瓜，全豪门听见心声全员觉醒了');
   if(g==='现言豪门')pool.push('离婚分走百亿后，我的顶级大佬马甲全掉了','闪婚冷面大佬后，我的马甲天天在掉','真千金断亲暴富，五个哥哥悔红了眼');
   if(g==='年代致富')pool.push('重返1982：踹掉渣男后我靠赶海成首富','七零随军：娇软知青靠灵泉空间带全家吃肉','八零大院：我摆摊卖卤味成全国连锁老板');
   if(g==='古言宅斗')pool.push('抄家流放前，我搬空皇宫库房去种田','重生换亲嫁纨绔，我竟成了摄政王心尖宠','满门忠烈被流放，我带物资空间杀回京城');
   if(g==='穿书自救')pool.push('穿成早死原配，我揣百亿赡养费独美气疯男女主','恶毒女配拒绝走剧情后，全家反派都来抱大腿');
   if(g==='快穿攻略')pool.push('快穿：满级大佬专替炮灰手撕所有渣男剧本','快穿虐渣：她拒绝恋爱脑，每个世界都登顶巅峰');
   if(g==='女强修仙')pool.push('退宗后，被夺灵根的我靠混沌剑骨杀成仙界第一','小师妹她拒当恋爱脑，一剑斩碎全宗门飞升路');
   if(g==='悬疑救赎')pool.push('第七次时间循环，我亲手撕开完美凶手的伪装','侧写师：他撒谎眨眼那秒，我已经锁死凶案真相');
  }
  if(t.includes('无限流')||g==='诸天无限')pool.push('诸天万界打捞人','从零号副本掠夺词条开始','维度裂隙远征队','诸天终极试炼场');
  if(t.includes('系统流')||t.includes('面板加点'))pool.push('从凡人面板开始加点长生','我的词条能无限合成','熟练度面板：一剑开天门','觉醒神级面板后我一路横推');
  if(t.includes('规则怪谈')||g==='规则怪谈')pool.push('规则怪谈：我的选项有点叛逆','十三号公寓生存守则','今晚十二点别回头看镜子');
  if(t.includes('苟道长生'))pool.push('修仙：从外门药童苟到纪元终结','长生不死：我躲在藏经阁签到万年');
  if(t.includes('幕后黑手')||t.includes('迪化误解流'))pool.push('我真没想当幕后黑手','他们都以为我是隐世剑圣');
  if(t.includes('穿书/反派自救')||t.includes('重生/穿越'))pool.push('穿成反派师尊后我拒绝走剧情','重回灾变前七天：我屯满十亿物资');
  if(t.includes('宗门/领地基建'))pool.push('从破败山门建起万古仙朝','废土领主：从零重建钢铁星港');
  const byGenre={
   '玄幻修仙':['问鼎长生界','一剑斩天门','太虚炼道图','万劫长青'],
   '都市异能':['高武纪元：我靠词条一路横推','霓虹之下无凡人','序列零：城市守夜人','超凡复苏从今晚开始'],
   '都市神豪':['实业大亨','风口狙击手','大国制造','从零开始亏成首富'],
   '系统脑洞':['概念级破局者','叛逆模拟器','离谱词条大师','脑洞进化论'],
   '诸天无限':['长生从影视诸天开始','诸天慢行者','万界锚点','同时穿越共享万界'],
   '影视同人':['港综从九龙开始','影视长生客','江湖蝴蝶效应','美漫世界长生录'],
   '年代重生':['林海猎人1979','黄金年代1982','香江大亨','重工崛起'],
   '仙侠洪荒':['稳健证道洪荒','青山斩妖录','聊斋问道客','太上剑经'],
   '奇幻领主':['灰堡领主','黑鸦巫师塔','魔导与蒸汽','北境封神'],
   '都市日常':['华娱黄金时代','悬壶济世录','鬼市掌眼人','重返十八岁'],
   '军事谍战':['孤岛惊蛰','太行铁旅','王牌战术官','战争之王'],
   '古言种田':['青禾小食肆','荒年春风','锦绣田园','山野食肆'],
   '青春职场':['盛夏白瓷','红圈交锋','星河入戏','玫瑰法庭'],
   '无限规则':['梦魇逃生指南','零号安全屋','猩红游轮守则','红字公寓'],
   '星际幻想':['星海第一单兵','废土绿洲','玫瑰与魔导','苍穹哨向'],
   '规则怪谈':['十三号公寓守则','零点红字','夜班规则','十日终局'],
   '科幻末世':['深空九号幸存者','红月纪元：铁幕方舟','失控星轨','灾变后的第七座城'],
   '历史权谋':['大明海疆风云','山河借兵','寒门宰辅','江山入局'],
   '诡道克系':['旧日灯塔守望者','诡秘序列：不可名状的回响','疯人院里的星象师','纸扎诡仙'],
   '游戏轻小说':['我把全服BOSS练成了小弟','异界领主职业面板','第四天灾降临前夜','隐藏NPC日志'],
   '古言宅斗':['朱雀坊谋','凤阙春深','锦衣藏锋','长乐未央计'],
   '现言豪门':['玫瑰与暗涌','顶峰相见','京港旧梦','并购案里的前任'],
   '穿书自救':['拒绝当炮灰','改命批注','反派自救指南','恶女独美'],
   '年代致富':['八零渔村致富记','山野食肆小掌柜','春风渡大院','红星小食肆'],
   '读心团宠':['满门听我心声','吃瓜剧透日记','今天也在心里剧透','心声改命'],
   '快穿攻略':['万界逆袭局','炮灰改命录','星海快穿者','反派退散'],
   '女强修仙':['一剑问大道','霜寒仙途','梦魇卡牌','太玄剑尊'],
   '悬疑救赎':['第七次循环','无声侧写','长安女仵作','暴雨夜证词'],
   '奇幻西幻':['灰塔魔导书','霜龙与银冠','蒸汽与炼金纪元']
  }[g]||['风起江城','山河破局','星海旧约','破晓之城'];
  return [...new Set([...pool,...byGenre])].slice(0,6);
 }
 function buildSpecSummaryLine(spec){
  const s=normalizeSpec(spec);
  const tropeText=s.tropes.length?s.tropes.join(' + '):'传统主线';
  const platPrefix=s.platformLabel?`${s.platformLabel} · `:'';
  return `${platPrefix}${s.channelLabel} · ${s.genre} · ${tropeText} · ${s.povLabel} · ${formatBookScaleSummary(s)}`;
 }
 function buildSpecDirective(spec){
  if(!spec)return '';
  const s=normalizeSpec(spec);
  const povMeta=getPovMeta(s.pov);
  const parts=[`【叙事人称铁律】${povMeta.rule}`];
  if(s.platformLabel){
   const fastTip=isFastDopaminePlatform(s.platform)?'（手机短段快节奏、高频爽点、零憋屈、禁文青腔）':'';
   parts.push(`【目标发书平台】${s.platformLabel}${fastTip}`);
  }
  const tags=[s.channelLabel,s.genre,...s.tropes].filter(Boolean).join(' / ');
  const styleBits=[s.archetype?`主角底色：${s.archetype}`:'',s.romance?`感情线：${s.romance}`:'',s.pacing?`节奏：${s.pacing}`:''].filter(Boolean).join('；');
  parts.push(`【题材流派与节奏】${tags}${styleBits?`；${styleBits}`:''}。`);
  if(s.goldenFinger)parts.push(`【核心金手指/机制】${s.goldenFinger.slice(0,110)}`);
  return parts.join('\n').slice(0,300);
 }
 function resolveWizardMaxTokens(tier=0,configuredMax=0,modelCaps=null){
  const userMax=Math.max(0,Math.min(128000,Math.round(Number(configuredMax)||0)));
  const capOut=Math.max(0,Math.min(128000,Math.round(Number(modelCaps?.maxOutputTokens||modelCaps?.max_output_tokens||0)||0)));
  if(tier<=-2)return 4096;
  if(tier===-1)return 8192;
  if(tier>=1)return Math.min(128000,Math.max(userMax,capOut,64000));
  return Math.min(128000,Math.max(userMax,capOut||32768));
 }
 function buildDirectionPrompt(bookTitle,spec,{compact=false}={}){
  const s=normalizeSpec(spec);
  const povMeta=getPovMeta(s.pov);
  const tropeText=s.tropes.length?s.tropes.join('、'):'不限（结合题材自然发挥）';
  const formatRule=compact
   ?'【输出格式】请只输出严格合法的 JSON 对象（不要附加解释性前后缀或 Markdown 围栏）；因当前接口单次输出容量有限，请保持表达凝练清晰以确保 JSON 完整闭合。'
   :'【输出格式】请只输出严格合法的 JSON 对象，不要附加额外寒暄或 Markdown 围栏；无需刻意压缩字数，请充分展开核心冲突、开局黄金三章钩子反转与贯穿全书的长线伏笔。';
  const lines=[
   `【开书立项构思】作者正在立项一部名为《${bookTitle}》的新书，请严格围绕以下立项设定构思：`,
   s.platformLabel?`- 目标发书平台：${s.platformLabel}`:'',
   `- 频道定位：${s.channelLabel}｜题材大类：${s.genre}`,
   `- 核心流派/玩法：${tropeText}${s.goldenFinger?`｜核心金手指或世界规则：${s.goldenFinger}`:''}`,
   `- 叙事人称与视角：${povMeta.label}（${povMeta.desc}）`,
   `- 全书预计篇幅：${formatBookScaleSummary(s)}（请按该体量设计足以支撑全书的长线核心冲突与升级/破局路径）`,
   `- 主角设定：${s.protagonistName?`暂定主角名「${s.protagonistName}」，`:''}${s.archetype?`性格底色「${s.archetype}」｜`:''}${s.romance?`感情线「${s.romance}」｜`:''}${s.pacing?`行文节奏「${s.pacing}」`:'节奏随目标平台与题材自由定调'}`,
   s.hint?`- 作者补充脑洞：${s.hint}`:'',
   `请返回严格符合 JSON 契约的 directions 数组（3 个截然不同且紧扣上述流派、人称与体量的高吸引力故事方向），每项必须包含 name（格式「方向名：含主角姓名、核心舞台与一句话高概念卖点」）、cost（核心冲突与必须付出的代价）、surprise（开局黄金三章钩子与反转）、foreshadowing（贯穿全书的关键长线伏笔）。`,
   formatRule
  ];
  return lines.filter(Boolean).join('\n');
 }
 function buildPlanningInitial(bookTitle,premise,spec,counts){
  const s=normalizeSpec(spec);
  const povMeta=getPovMeta(s.pov);
  const tropeText=s.tropes.length?s.tropes.join(' + '):'传统剧情';
  const batchCh=(counts?.volumes||1)*(counts?.chapters_per_volume||10);
  const audience=`${s.channelLabel}读者（偏好：${s.genre} / ${tropeText} / ${s.romance}）`;
  const tone=`${s.genre} · ${tropeText} · ${povMeta.label} · ${s.pacing}`;
  const contract=[
   `【全书立项总览】《${bookTitle}》｜${s.channelLabel} · ${s.genre} · 流派：${tropeText}`,
   `【叙事人称铁律】${povMeta.rule}`,
   `【全书篇幅与节奏】全书预计 ${formatBookScaleSummary(s)}；本次先精细展开开局前 ${batchCh} 章细纲，必须为后续卷留足地图升级/主线拓展空间，禁止提前把终极底牌写完。`,
   `【主角与感情线】${s.protagonistName?`主角：${s.protagonistName}；`:''}性格底色：${s.archetype}；感情线：${s.romance}；行文节奏：${s.pacing}。`,
   s.goldenFinger?`【核心金手指/底层规则】${s.goldenFinger}`:'',
   `【质量红线】人物动机合理不降智，每章结尾留下追读钩子，伏笔前后呼应。`
  ].filter(Boolean).join('\n');
  return {premise,genre:s.genre,audience,tone,contract,counts};
 }
 function salvageTruncatedDirections(rawText,title,genre='',hint='',spec=null){
  const text=String(rawText||'').trim();
  if(!text)return {recoveredCount:0,directions:[]};
  const keyIdx=text.indexOf('"directions"');
  const arrStart=text.indexOf('[',keyIdx>=0?keyIdx:0);
  if(arrStart<0)return {recoveredCount:0,directions:[]};
  const objects=[];
  let inStr=false,escaped=false,depth=0,objStart=-1;
  for(let i=arrStart+1;i<text.length;i+=1){
   const ch=text[i];
   if(inStr){
    if(escaped){escaped=false;continue}
    if(ch==='\\'){escaped=true;continue}
    if(ch==='"')inStr=false;
    continue;
   }
   if(ch==='"'){inStr=true;continue}
   if(ch==='{'){
    if(depth===0)objStart=i;
    depth+=1;
   }else if(ch==='}'){
    if(depth>0){
     depth-=1;
     if(depth===0&&objStart>=0){
      const snippet=text.slice(objStart,i+1);
      try{
       const obj=JSON.parse(snippet);
       if(obj&&typeof obj==='object'&&(obj.name||obj.title||obj.premise||obj.cost)){
        objects.push(obj);
       }
      }catch{}
      objStart=-1;
     }
    }
   }else if(ch===']'&&depth===0){
    break;
   }
  }
  if(!objects.length)return {recoveredCount:0,directions:[]};
  const parsed=parseDirections({directions:objects},title,genre,hint,spec);
  for(let idx=objects.length;idx<parsed.length;idx+=1){
   parsed[idx]={...parsed[idx],tag:'补充备选方案'};
  }
  return {recoveredCount:objects.length,directions:parsed};
 }
 function buildSpecRecord(bookTitle,spec,premise=''){
  const s=normalizeSpec(spec);
  const povMeta=getPovMeta(s.pov);
  const tropeText=s.tropes.length?s.tropes.join('、'):'传统主线';
  return {
   type:'规则',
   name:`《${bookTitle||'本作'}》立项档案与叙事铁律`,
   aliases:['开书立项','全书规则','叙事视角铁律','发书平台铁律'],
   description:[
    s.platformLabel?`【目标发书平台】${s.platformLabel}`:'',
    `【频道与题材】${s.channelLabel} · ${s.genre}`,
    `【核心流派】${tropeText}`,
    `【叙事人称】${povMeta.label} — ${povMeta.rule}`,
    `【全书预计规模】${formatBookScaleSummary(s)}`,
    (s.protagonistName||s.archetype||s.romance||s.pacing)?`【主角与节奏】${[s.protagonistName,s.archetype,s.romance?`感情线：${s.romance}`:'',s.pacing?`节奏：${s.pacing}`:''].filter(Boolean).join('｜')}`:'',
    s.goldenFinger?`【核心金手指/世界机制】${s.goldenFinger}`:'',
    premise?`【核心故事主线】${String(premise).slice(0,260)}`:''
   ].filter(Boolean).join('\n')
  };
 }

 function buildOfflineDirections(title,genre='',hint='',spec=null){
  const book=String(title||'未命名长篇').trim()||'未命名长篇';
  const s=spec?normalizeSpec({...spec,genre:genre||spec.genre,hint:hint||spec.hint}):null;
  const g=String(genre||s?.genre||'').trim()||'长篇剧情';
  const extra=String(hint||s?.hint||'').trim();
  const tropeList=s?.tropes||[];
  const tropeTag=tropeList.length?tropeList.slice(0,2).join('·'):'';
  const tropeClause=tropeList.length?`结合「${tropeList.join(' + ')}」核心玩法${s?.goldenFinger?`（${s.goldenFinger.slice(0,60)}）`:''}，`:'';
  const povClause=s?`采用${getPovMeta(s.pov).label}叙事，`:'';
  const suffix=extra?`（融入灵感：${extra.slice(0,80)}）`:'';
  const leadByGenre={
   '玄幻修仙':['许长生','玄岳宗外门','残破青铜鼎'],
   '都市异能':['陈野','江城老武馆','万物词条强化面板'],
   '诸天无限':['周阔','零号中转站','主神漏洞提示器'],
   '悬疑推理':['沈知微','南江第七码头','失踪案旧档'],
   '古风言情':['姜明月','长安朱雀坊','先帝密诏'],
   '古言宫斗':['谢知意','长乐宫东阁','前朝玉玺密诏'],
   '现言豪门':['温时安','京海云顶大厦','三年前的婚约协议'],
   '科幻末世':['韩叙','深空九号港','失控方舟核心'],
   '历史权谋':['顾明远','金陵东宫','军饷亏空案'],
   '历史架空':['顾明远','北境雁门关','流放地工业蓝图'],
   '克苏鲁诡异':['陆明舟','海雾十三号灯塔','旧日守则手抄本'],
   '游戏异界':['苏野','新手村黑铁广场','隐藏职业转职卷轴'],
   '年代种田':['许念安','东海青溪渔村','随身赶海探宝视野'],
   '奇幻西幻':['艾伦','灰塔法师学院','禁咒羊皮卷'],
   '轻小说':['白羽','樱川学园','异界契约书']
  }[g]||['江照','临江老城区','神秘奇物'];
  const hero=s?.protagonistName||leadByGenre[0];
  const [,place,macguffin]=leadByGenre;
  const fastPlat=isFastDopaminePlatform(s?.platform);
  const mechLabel=tropeList.includes('无限流')?'高危规则副本'
   :tropeList.includes('系统流')?'爽感升级系统'
   :tropeList.includes('规则怪谈')?'叛逆生存守则'
   :tropeList.includes('面板加点')?'无限词条加点面板'
   :macguffin;
  const fallbackTitles=suggestTitles(g,tropeList,s?.platform||'');
  return [
   {
    id:'dir-1',tag:`${tropeTag?tropeTag+' · ':''}${fastPlat?'开局即爽 · 强反差打脸':'强冲突逆袭'}`,
    title:fastPlat?`《${fallbackTitles[0]||book}》`:`《${book}》· 绝境反击线`,
    suggested_title:fastPlat?(fallbackTitles[0]||book):book,
    premise:`${povClause}${tropeClause}在${place}，${s?.archetype||'果决干脆'}的${hero}被当众羞辱踩低之际，当场激活「${mechLabel}」，三百字内直接反杀打脸，全场鸦雀无声，从此一路横向起飞。${suffix}`,
    protagonist:hero,location:place,
    conflict:fastPlat?`前脚踩翻势利眼和恶毒对照组，后脚更高级别的世家天骄与大势力找上门来送经验，爽点层层放大绝不憋屈。`:`表面上是生存与升级危机，实则卷入高位势力的长线博弈，每一次破局都伴随真实代价。`,
    hook:`第一章结尾，${hero}刚借「${mechLabel}」当众爆出惊人数值碾压全场，隐藏在暗处的真正大佬当场失态拍案。`
   },
   {
    id:'dir-2',tag:`${tropeTag?tropeTag+' · ':''}${fastPlat?'迪化脑补 · 全员震惊':'智斗信息差'}`,
    title:fastPlat?`《${fallbackTitles[1]||book}》`:`《${book}》· 迷局破规线`,
    suggested_title:fastPlat?(fallbackTitles[1]||book):book,
    premise:`${povClause}${tropeClause}围绕「${book}」的突发异变打破了${place}的平静。${hero}手握关于「${mechLabel}」的唯一隐藏玩法，利用信息差步步先手，把所有人玩弄于股掌之中。${suffix}`,
    protagonist:hero,location:place,
    conflict:fastPlat?`主角明明只想低调用外挂薅羊毛，结果每次出手都让全城/全网大佬疯狂脑补他是绝世高人。`:`每个看似帮忙的人都在隐瞒规则真相，线索越深入，越动摇${hero}原本坚信的阵营立场。`,
    hook:`关键人物留下一句颠覆认知的秘密后现身，所有人的目光瞬间聚焦到了${hero}身上。`
   },
   {
    id:'dir-3',tag:`${tropeTag?tropeTag+' · ':''}${fastPlat?'双向暴富 · 滚雪球起飞':'成长升级线'}`,
    title:fastPlat?`《${fallbackTitles[2]||book}》`:`《${book}》· 步步登顶线`,
    suggested_title:fastPlat?(fallbackTitles[2]||book):book,
    premise:`${povClause}${tropeClause}手握「${mechLabel}」的${hero}从${place}底层起步，在一次次关键节点与阵营博弈中疯狂滚雪球攒足底牌，${s?.romance?`以「${s.romance}」为主线`:'节奏利落干脆'}一路杀穿旧秩序。${suffix}`,
    protagonist:hero,location:place,
    conflict:`旧有既得利益者绝不容许新变数崛起，${hero}每升一阶都迎来更大舞台与更丰厚回报。`,
    hook:`首战告捷之际，更高层级的入场通知书砸在桌上，更大的风浪与机缘同时到来。`
   }
  ];
 }

 function parseDirections(raw,title,genre='',hint='',spec=null){
  const fallback=buildOfflineDirections(title,genre,hint,spec);
  const items=[];
  const structured=raw&&typeof raw==='object'?raw.structured:null;
  const rawList=Array.isArray(structured?.directions)?structured.directions:Array.isArray(raw?.directions)?raw.directions:null;
  if(rawList&&rawList.length){
   rawList.slice(0,3).forEach((entry,idx)=>{
    const base=fallback[idx]||fallback[0];
    if(typeof entry==='string'&&entry.trim()){
     const clean=entry.trim();
     items.push({...base,id:`dir-ai-${idx+1}`,tag:`AI 推荐方向 ${idx+1}`,title:`方向 ${idx+1}`,premise:clean});
    }else if(entry&&typeof entry==='object'){
     const rawName=String(entry.name||entry.title||'').trim();
     const cost=String(entry.cost||entry.conflict||entry.obstacle||'').trim();
     const surprise=String(entry.surprise||entry.hook||entry.twist||'').trim();
     const foreshadow=String(entry.foreshadowing||'').trim();
     const explicitPremise=String(entry.premise||entry.summary||entry.description||entry.direction||entry.core||entry.content||'').trim();
     const premise=explicitPremise||[rawName,cost?`核心代价：${cost}`:'',surprise?`悬念反转：${surprise}`:'',foreshadow?`关键伏笔：${foreshadow}`:''].filter(Boolean).join('；');
     if(!premise)return;
     const shortTitle=(rawName||`方向 ${idx+1}`).split(/[：:——\-]/)[0].trim().slice(0,36)||`方向 ${idx+1}`;
     const heroMatch=premise.match(/(?:主角|舵手|少年|少女|侦探|调查官|修士)[：:\s为是叫]?([\u4e00-\u9fa5]{2,3}?)(?=[在与和被从于的将把向为因以到对给让却竟已正重追发收进出登乘来去，。：:；;\s]|$)/);
     const placeMatch=premise.match(/(?:在|于|舞台[：:\s]?)([\u4e00-\u9fa5]{2,7}?(?:码头|城|港|宗|府|殿|塔|院|镇|岛|宫|坊|域|站|船))/);
     items.push({
      id:`dir-ai-${idx+1}`,
      tag:String(entry.tag||entry.style||entry.angle||`AI 推荐方向 ${idx+1}`).trim().slice(0,24),
      title:shortTitle,
      premise:premise.slice(0,600),
      protagonist:String(spec?.protagonistName||entry.protagonist||entry.hero||entry.pov||heroMatch?.[1]||base.protagonist).trim().slice(0,40),
      location:String(entry.location||entry.setting||placeMatch?.[1]||base.location).trim().slice(0,40),
      conflict:(cost||base.conflict).slice(0,240),
      hook:(surprise||base.hook).slice(0,240)
     });
    }
   });
  }else{
   const text=String(typeof raw==='string'?raw:raw?.text||'').trim();
   if(text&&!text.startsWith('【离线走向卡】')){
    const chunks=text.split(/\n(?=(?:[1-3][.、）)]|[A-C][\s:：、]|方向[一二三1-3]))/g).map(s=>s.trim()).filter(s=>s.length>14);
    chunks.slice(0,3).forEach((chunk,idx)=>{
     const base=fallback[idx]||fallback[0];
     const firstLine=chunk.split('\n')[0].replace(/^(?:[1-3][.、）)]|[A-C][\s:：、]|方向[一二三1-3][:：\s]*)/,'').trim();
     items.push({...base,id:`dir-ai-${idx+1}`,tag:`AI 推荐方向 ${idx+1}`,title:firstLine.slice(0,36)||`方向 ${idx+1}`,premise:chunk.slice(0,600)});
    });
   }
  }
  while(items.length<3)items.push(fallback[items.length]);
  return items.slice(0,3);
 }

 function buildOfflineBlueprint({title,genre='',direction,counts={volumes:1,chapters_per_volume:10,scenes_per_chapter:2},volumeOffset=0,spec=null}){
  const book=String(title||'未命名长篇').trim()||'未命名长篇';
  const s=spec?normalizeSpec({...spec,genre:genre||spec.genre}):null;
  const g=String(genre||s?.genre||'长篇小说').trim()||'长篇小说';
  const dir=direction||buildOfflineDirections(book,g,'',s)[0];
  const volCount=Math.max(1,Math.min(10,Number(counts.volumes)||1));
  const chPerVol=Math.max(1,Math.min(30,Number(counts.chapters_per_volume)||10));
  const scPerCh=Math.max(1,Math.min(5,Number(counts.scenes_per_chapter)||2));
  const hero=s?.protagonistName||dir.protagonist||'主角';
  const povText=s?formatPovLabel(hero,s.pov):hero;
  const place=dir.location||'核心舞台';
  const beatTemplates=[
   ['风起初遇','打破平静，抛出核心危机、流派机制与主角目标','危机露头，留下第一个不得不查的疑点'],
   ['暗流试探','主角初次动用底牌应对阻力并摸清对手规则','意外发现看似无关的人竟牵涉其中'],
   ['初尝代价','执行第一次破局计划，拿到首波爽点同时付出代价','新敌人或更高层规则骤然浮出水面'],
   ['线索交汇','旧线索与新变数交叉，揭开局部真相','背后真正的主导势力第一次露出轮廓'],
   ['局势反转','原本可靠的依仗突然失效，逼主角改弦更张','主角被迫做出一个无法回头的危险选择'],
   ['绝境反击','利用先前埋下的信息差与筹码主动反杀','赢下小局却引来更高层面的反扑'],
   ['暗线浮现','配角秘密或旧案真相曝光，改写阵营站队','主角发现真正的风险藏在身边'],
   ['中盘升级','冲突从个人安危升级为大局博弈','倒计时启动，必须赶在对手前夺回先机'],
   ['决战前夜','集结筹码与盟友，敲定孤注一掷的破局方案','临行前突生变故，原定底牌被人提前识破'],
   ['卷末高潮','正面破局揭晓本卷核心谜底，兑现伏笔与成长','尘埃落定之际，指向下一卷的更大风暴出现']
  ];
  const volumes=[];
  for(let vi=0;vi<volCount;vi+=1){
   const vNum=volumeOffset+vi+1;
   const volId=`vol_wiz_${Date.now().toString(36)}_${vNum}`;
   const chapters=[];
   for(let ci=0;ci<chPerVol;ci+=1){
    const globalCh=volumeOffset*chPerVol+vi*chPerVol+ci+1;
    const beat=beatTemplates[ci%beatTemplates.length];
    const chId=`plan_wiz_${vNum}_${ci+1}_${Date.now().toString(36)}`;
    const scenes=[];
    for(let si=0;si<scPerCh;si+=1){
     scenes.push({
      id:`scene_wiz_${vNum}_${ci+1}_${si+1}_${Date.now().toString(36)}`,
      title:si===0?`开场：${beat[0]}`:`转折：推进与留钩`,
      goal:si===0?beat[1]:beat[2],
      location:place,
      pov:povText
     });
    }
    chapters.push({
     id:chId,
     title:`第 ${globalCh} 章 ${beat[0]}`,
     goal:beat[1],
     pov:povText,
     hook:beat[2],
     scenes
    });
   }
   volumes.push({
    id:volId,
    title:`第 ${vNum} 卷 ${vNum===1?'风云初起':vNum===2?'暗局破冰':`终章风云 · ${vNum}`}`,
    summary:`围绕《${book}》核心主线展开第 ${vNum} 卷冲突：${dir.conflict||dir.premise}`.slice(0,500),
    chapters
   });
  }
  const initialMeta=s?buildPlanningInitial(book,dir.premise,s,counts):null;
  return {
   premise:dir.premise,
   genre:g,
   audience:initialMeta?.audience||'中文长篇小说读者',
   tone:initialMeta?.tone||`${g} · 节奏明快、悬念递进`,
   contract:initialMeta?.contract||'人物动机合理不降智，伏笔前后呼应，每章结尾留下追读钩子。',
   outline:`《${book}》主线：${dir.premise}\n${s?`立项定位：${buildSpecSummaryLine(s)}\n`:''}核心冲突：${dir.conflict||''}\n开篇钩子：${dir.hook||''}`.trim(),
   volumes
  };
 }

 function cleanEntityName(raw){
  const text=String(raw||'').trim().replace(/[（(][^）)]*[）)]/g,'').split(/[、,，/｜|·\s]/)[0].trim();
  if(!text||text.length>24||GENERIC_NAMES.has(text))return '';
  return text;
 }

 function extractStarterRecords(blueprint,existingRecords=[],direction=null,spec=null){
  const existing=new Set((Array.isArray(existingRecords)?existingRecords:[]).map(r=>String(r?.name||'').trim().toLocaleLowerCase()));
  const people=new Map();
  const places=new Map();
  const addPerson=(raw,note)=>{
   const name=cleanEntityName(raw);
   if(!name||existing.has(name.toLocaleLowerCase())||people.has(name)||people.size>=6)return;
   people.set(name,note);
  };
  const addPlace=(raw,note)=>{
   const name=cleanEntityName(raw);
   if(!name||existing.has(name.toLocaleLowerCase())||places.has(name)||places.size>=4)return;
   places.set(name,note);
  };
  const s=spec?normalizeSpec(spec):null;
  const heroName=s?.protagonistName||direction?.protagonist;
  if(heroName){
   addPerson(heroName,`【身份阵营】核心主角${s?`（${s.archetype} · ${getPovMeta(s.pov).label}）`:''}\n【核心欲望】${String(direction?.premise||blueprint?.premise||'推进主线目标').slice(0,120)}${s?.goldenFinger?`\n【金手指/底牌】${s.goldenFinger.slice(0,120)}`:''}\n---\n由专业开书立项向导自动建立，可在设定库随时细化。`);
  }
  if(direction?.location){
   addPlace(direction.location,`【地理位置】开篇核心舞台\n【视觉与氛围】${String(direction.conflict||'充满张力与暗流').slice(0,120)}\n---\n由专业开书立项向导自动建立。`);
  }
  (blueprint?.volumes||[]).forEach(vol=>{
   (vol?.chapters||[]).forEach(ch=>{
    if(ch?.pov)addPerson(ch.pov,`【身份阵营】视角人物（初登场：${ch.title||'规划章节'}）\n【核心欲望】${String(ch.goal||'').slice(0,120)}\n---\n由全书规划自动提炼。`);
    (ch?.scenes||[]).forEach(sc=>{
     if(sc?.pov)addPerson(sc.pov,`【身份阵营】场景人物（初登场：${ch.title||'规划章节'}）\n【核心欲望】${String(sc.goal||'').slice(0,120)}\n---\n由全书规划自动提炼。`);
     if(sc?.location)addPlace(sc.location,`【地理位置】故事关键场景（初登场：${ch.title||'规划章节'}）\n【核心规则】${String(sc.goal||'').slice(0,120)}\n---\n由全书规划自动提炼。`);
    });
   });
  });
  const records=[];
  people.forEach((description,name)=>records.push({type:'人物',name,aliases:[],description}));
  places.forEach((description,name)=>records.push({type:'地点',name,aliases:[],description}));
  if(s){
   const specCard=buildSpecRecord(s.bookTitle||'',s,blueprint?.premise||direction?.premise||'');
   if(!existing.has(specCard.name.toLocaleLowerCase()))records.push(specCard);
  }
  return records;
 }

 function isDefaultPlaceholderChapter(ch){
  if(!ch||!ch.id)return false;
  const title=String(ch.title||'').trim();
  const body=String(ch.body||'').trim();
  if(title!=='第一章 还没有开始的故事')return false;
  return !body||body==='把故事写在这里。\n\n提示：先写一个你最想看到的场景，不必一次写好。'||body.startsWith('把故事写在这里。');
 }

 function isDefaultPlaceholderRecord(rec){
  if(!rec||!rec.id)return false;
  const name=String(rec.name||'').trim(),desc=String(rec.description||'').trim();
  return (name==='新人物'&&desc==='记录人物的欲望、秘密和变化。')||(name==='新地点'&&desc==='记录这里的气味、规则与冲突。');
 }

 function computeChapterStep({configured=false,backendOnline=true,busy=false,draft=null,chapter=null,chapters=[],pendingMemoryCount=0,bookStatus='writing'}){
  const list=Array.isArray(chapters)?chapters:[];
  const total=list.length;
  const doneCount=list.filter(c=>c?.status==='完成').length;
  const chIndex=chapter?list.findIndex(c=>c.id===chapter.id):-1;
  const displayNo=chIndex>=0?chIndex+1:1;
  const progressText=total?`第 ${displayNo}/${total} 章 · 已完成 ${doneCount} 章`:'尚未建章';
  const bodyChars=Array.from(String(chapter?.body||'').replace(/\s/g,'')).length;
  const unfinishedRemaining=list.filter(c=>c&&c.id!==chapter?.id&&c.status!=='完成').length;

  if(bookStatus==='complete'){
   return {key:'book_complete',badge:'全书已完稿',progressText,summary:'所有章节已收尾，可以随时导出电子书或续写番外新卷。',
    primaryLabel:'🏁 终稿检查与导出电子书',primaryAction:'finalCheck',primaryDisabled:false,
    secondaryLabel:'＋ AI 续规划下一卷',secondaryAction:'extendPlan'};
  }
  if(!chapter){
   return {key:'no_chapter',badge:'待开书',progressText,summary:'点右侧专业立项向导，定好题材、流派、人称与篇幅即可一键生成大纲与章节。',
    primaryLabel:'✨ 专业 AI 开书向导',primaryAction:'openWizard',primaryDisabled:false,
    secondaryLabel:'',secondaryAction:''};
  }
  const proseDraft=draft&&(!draft.task||['continue','polish'].includes(draft.task))&&!draft.failed&&!draft.error&&!['failed','canceled','unknown'].includes(draft.status)?draft:null;
  if(busy||(proseDraft&&!proseDraft.complete&&proseDraft.decision==='pending')){
   const rounds=proseDraft?.progress?.rounds?` · 第 ${proseDraft.progress.rounds} 轮`:'';
   const chars=proseDraft?.text?` · 已产出 ${Array.from(proseDraft.text.replace(/\s/g,'')).length} 字`:'';
   return {key:'generating',badge:'AI 写作中',progressText,summary:`正在按本章大纲与已确认设定生成正文${rounds}${chars}…`,
    primaryLabel:'AI 正在写作中…',primaryAction:'showCandidate',primaryDisabled:true,
    secondaryLabel:'展开查看实时内容',secondaryAction:'showCandidate'};
  }
  if(proseDraft&&proseDraft.complete&&proseDraft.decision==='pending'&&!proseDraft.truncated){
   const draftChars=Array.from(String(proseDraft.text||'').replace(/\s/g,'')).length;
   return {key:'adopt_ready',badge:'候选待采纳',progressText,summary:`AI 已产出 ${draftChars.toLocaleString()} 字正文候选，审阅确认后即可写入本章。`,
    primaryLabel:'✓ 审阅采纳',primaryAction:'adopt',primaryDisabled:false,
    secondaryLabel:'详情',secondaryAction:'showCandidate'};
  }
  if(chapter.status==='完成'&&unfinishedRemaining===0&&total>0){
   return {key:'all_chapters_done',badge:'全部章节已完成',progressText,summary:`全书 ${total} 章已全部完成！可以立即做终稿体检并导出整本小说，或继续规划下一卷。`,
    primaryLabel:'🏁 终稿体检并导出电子书',primaryAction:'finalCheck',primaryDisabled:false,
    secondaryLabel:'＋ AI 续规划下一卷',secondaryAction:'extendPlan'};
  }
  if(bodyChars<60&&chapter.status!=='完成'){
   if(!configured){
    return {key:'need_model',badge:'待写本章',progressText,summary:'本章已准备好大纲框架；连好 AI 模型即可一键写 3,000 字长章，或先试用离线示例。',
     primaryLabel:'⚙️ 先连接 AI 模型',primaryAction:'openSettings',primaryDisabled:false,
     secondaryLabel:'试用离线候选',secondaryAction:'generateChapter'};
   }
   return {key:'write_chapter',badge:'待写本章',progressText,
    summary:chapter.chapter_goal?`本章目标：${chapter.chapter_goal.slice(0,46)}${chapter.chapter_goal.length>46?'…':''}`:'已载入本章与前文资料，点一下即可按大纲直接生成正文。',
    primaryLabel:'✦ AI 按大纲写本章',primaryAction:'generateChapter',primaryDisabled:!backendOnline,
    secondaryLabel:'🤖 编辑部接力',secondaryAction:'openMultiAgent'};
  }
  if(pendingMemoryCount>0){
   return {key:'confirm_memory',badge:'记忆待确认',progressText,summary:`本章正文已有 ${bodyChars.toLocaleString()} 字，还有 ${pendingMemoryCount} 条新事实待确认后进入长篇记忆。`,
    primaryLabel:`🧠 确认本章记忆（${pendingMemoryCount} 条）`,primaryAction:'openMemory',primaryDisabled:false,
    secondaryLabel:'继续 AI 续写',secondaryAction:'generateChapter'};
  }
  if(chapter.status!=='完成'){
   const isLast=unfinishedRemaining===0;
   return {key:'finish_chapter',badge:'可归档推进',progressText,
    summary:`本章已写 ${bodyChars.toLocaleString()} 字，${isLast?'已是当前规划最后一章，归档后即可全书收尾导出':'确认满意后点一下即可归档并自动切到下一章开写'}。`,
    primaryLabel:isLast?'🏁 归档本章，进入终稿导出':'→ 归档本章，开写下一章',primaryAction:'finishChapter',primaryDisabled:false,
    secondaryLabel:'🧠 提取章后记忆',secondaryAction:'chapterAnalysis'};
  }
  const nextUnfinished=list.find(c=>c&&c.status!=='完成');
  return {key:'jump_next',badge:'本章已归档',progressText,
   summary:nextUnfinished?`本章已归档，下一待写章节是《${nextUnfinished.title}》。`:'本章已归档。',
   primaryLabel:nextUnfinished?`→ 去写《${nextUnfinished.title.slice(0,14)}》`:'🏁 终稿检查与导出',
   primaryAction:nextUnfinished?'jumpNextUnfinished':'finalCheck',primaryDisabled:false,
   secondaryLabel:'＋ AI 续规划下一卷',secondaryAction:'extendPlan'};
 }

 function recommendConceptionPreset(spec={}){
  const s=normalizeSpec(spec);
  const explicitPlat=getPlatformMeta(spec?.platform)?.id||detectPlatformFromText(spec?.hint||s.hint);
  if(explicitPlat==='fanqie'||explicitPlat==='qimao'||explicitPlat==='feilu')return 'fanqie-golden3-hook';
  if(explicitPlat==='jinjiang')return 'jinjiang-tension-cast';
  if(explicitPlat==='qidian')return 'qidian-platinum-pitch';
  const g=String(s.genre||'');
  const tropes=Array.isArray(s.tropes)?s.tropes:[];
  if(s.channel==='suspense'||['悬疑推理','克苏鲁诡异','诡道克系','规则怪谈','悬疑救赎','无限规则'].includes(g)||tropes.includes('规则怪谈')||tropes.includes('克系序列晋升'))return 'mystery-rule-closedloop';
  if(s.channel==='female'||['古言宫斗','古言宅斗','古言种田','现言豪门','青春职场','年代种田','年代致富','穿书自救','读心团宠','快穿攻略','女强修仙','星际幻想'].includes(g))return 'jinjiang-tension-cast';
  if(s.channel==='literary'||['历史架空','历史权谋','军事谍战'].includes(g)||tropes.includes('硬核智斗权谋'))return 'historical-grit-strategy';
  if(['都市异能','都市神豪','都市日常','系统脑洞','年代重生'].includes(g)||tropes.includes('系统流')||tropes.includes('面板加点')||tropes.includes('退婚/废柴逆袭')||tropes.includes('迪化误解流'))return 'fanqie-golden3-hook';
  if(['玄幻修仙','仙侠洪荒','诸天无限','影视同人','奇幻领主','游戏异界','游戏轻小说','科幻末世','奇幻西幻'].includes(g))return 'qidian-platinum-pitch';
  return 'snowflake-savethecat';
 }
 function composeConceptionPreview({title='',seedIdea='',spec={},systemPrompt='',stagePrompt='',stageLabel='三向商业内投构思'}={}){
  const s=normalizeSpec({...spec,hint:seedIdea||spec?.hint||''});
  const povMeta=getPovMeta(s.pov);
  const chId=resolveChannelId(s);
  const gc=getGenreCharter(s.genre,chId);
  const tropeText=s.tropes.length?s.tropes.join('、'):'结合题材自由发挥';
  const titleLine=String(title||'').trim()?`《${String(title).trim()}》`:'（暂未填书名，由 AI 拟定 3 个高点击商业书名）';
  const userPreview=[
   String(stagePrompt||'').trim(),
   '',
   `【立项确诊单 · ${stageLabel}】`,
   `- 锁定频道：${chId==='female'?'女频言情（已隔离男频套路）':'男频连载（已物理隔离偷听心声/团宠等女频套路）'}`,
   `- 目标发书平台：${s.platformLabel||'通用商业连载（自动适配）'}`,
   `- 锁定题材：${gc.label}（${gc.tagline}）`,
   `- 书名：${titleLine}`,
   `- 规格：${buildSpecSummaryLine(s)}`,
   `- 叙事视角铁律：${povMeta.label}（${povMeta.rule}）`,
   `- 细分流派：${tropeText}${s.goldenFinger?`｜锁定金手指：${s.goldenFinger}`:''}`,
   `- 主角与底色：${s.protagonistName?`暂定「${s.protagonistName}」，`:''}${[s.archetype,s.romance?`感情线：${s.romance}`:'',s.pacing?`节奏：${s.pacing}`:''].filter(Boolean).join('｜')||'随目标平台与题材自然定调'}`,
   `- 补充脑洞：${String(seedIdea||s.hint||'').trim()||'（已留空，AI 将严格围绕上述四维确诊方向发散）'}`
  ].join('\n');
  return {
   system:String(systemPrompt||'').trim(),
   user:userPreview
  };
 }

 return {
  PLATFORMS,CHANNELS,GENRES,TROPES,POVS,TOTAL_SCALES,WORDS_PER_CHAPTER_OPTIONS,SCALES,ARCHETYPES,ROMANCES,PACINGS,
  CHANNEL_TONES,GOLDEN_FINGER_LIBRARY,GENRE_ALIAS_MAP,GENRE_MATRIX,
  getPlatformMeta,detectPlatformFromText,isFastDopaminePlatform,rankCatalogForPlatform,
  getPovMeta,getChannelMeta,resolveChannelId,getChannelGenres,getGenreCharter,normalizeSpec,loadBookSpec,saveBookSpec,formatBookScaleSummary,formatPovLabel,
  suggestTitles,buildSpecSummaryLine,buildSpecDirective,resolveWizardMaxTokens,buildDirectionPrompt,buildPlanningInitial,buildSpecRecord,
  buildOfflineDirections,parseDirections,salvageTruncatedDirections,buildOfflineBlueprint,extractStarterRecords,
  isDefaultPlaceholderChapter,isDefaultPlaceholderRecord,computeChapterStep,
  recommendConceptionPreset,composeConceptionPreview
 };
})();
globalThis.MoyuStudioBookWizard=MoyuStudioBookWizard;

const AUTHOR_WIZARD_RUN_KEY='moyu.studio.wizruns';
function authorLoadWizardRunIds(){
 try{
  const list=JSON.parse(localStorage.getItem(AUTHOR_WIZARD_RUN_KEY)||'[]');
  return new Set(Array.isArray(list)?list.slice(-80):[]);
 }catch{return new Set()}
}
function authorRegisterWizardRunId(runId){
 if(!runId)return;
 const set=authorLoadWizardRunIds();
 set.add(runId);
 try{localStorage.setItem(AUTHOR_WIZARD_RUN_KEY,JSON.stringify([...set].slice(-80)))}catch{}
}
function authorIsWizardInternalBrainstorm(candidate){
 if(!candidate||candidate.task!=='brainstorm')return false;
 const runIds=authorLoadWizardRunIds();
 if(candidate.ai_run_id&&runIds.has(candidate.ai_run_id))return true;
 const instr=String(candidate.instruction||'');
 if(instr.includes('【开书立项构思】')||instr.includes('正在立项一部名为《')||instr.includes('想写一部名为《'))return true;
 const text=String(candidate.text||candidate.result?.text||'');
 if(candidate.response_format==='json'||/"directions"\s*:\s*\[/.test(text)){
  if(candidate.source?.mode==='structure'||text.includes('"foreshadowing"')||text.includes('方向一'))return true;
 }
 return false;
}
function authorPruneWizardBrainstormCandidates(){
 if(typeof candidateStore==='undefined'||!(candidateStore instanceof Map))return;
 let changed=false;
 for(const [key,item] of [...candidateStore.entries()]){
  if(authorIsWizardInternalBrainstorm(item)){candidateStore.delete(key);changed=true}
 }
 if(typeof aiDraft!=='undefined'&&aiDraft&&authorIsWizardInternalBrainstorm(aiDraft)){
  aiDraft=null;changed=true;
  if(typeof rememberCandidateView==='function')rememberCandidateView(null);
  if(typeof displayCandidate==='function'&&typeof activeCandidate==='function')displayCandidate(activeCandidate());
 }
 if(changed&&typeof persistCandidates==='function')persistCandidates();
}
if(typeof isWritingCandidate==='function'){
 const authorOriginalIsWritingCandidate=isWritingCandidate;
 isWritingCandidate=function(candidate){
  if(authorIsWizardInternalBrainstorm(candidate))return false;
  return authorOriginalIsWritingCandidate(candidate);
 };
 authorPruneWizardBrainstormCandidates();
}

let authorAutopilotLongChapter=true;
function authorAIModelConfigured(){
 return Boolean(aiStatus?.configured||aiStatus?.mode==='provider');
}
function authorRefreshAutopilotBar(){
 const host=document.querySelector('#studioAutopilotBar');
 if(!host||view!=='editor')return;
 const c=chapter();
 const pendingMemoryCount=c?state.memory.filter(m=>m.source_chapter_id===c.id&&!['accepted','已确认','rejected','已拒绝','retracted','已撤回'].includes(m.status)).length:0;
 const matchedJob=aiDraft?.job_id?(Array.isArray(queueJobs)?queueJobs.find(j=>j.id===aiDraft.job_id):null):null;
 const activeProseDraft=aiDraft&&['continue','polish'].includes(aiDraft.task)&&aiDraft.source?.chapter_id===c?.id&&!aiDraft.failed&&!['failed','canceled','unknown'].includes(matchedJob?.status)?aiDraft:null;
 const hasActiveProseJob=Boolean(c&&Array.isArray(queueJobs)&&queueJobs.some(j=>j.chapter_id===c.id&&['continue','polish'].includes(j.task)&&['queued','running'].includes(j.status)));
 const configured=authorAIModelConfigured();
 const step=MoyuStudioBookWizard.computeChapterStep({
  configured,
  backendOnline:Boolean(backendOnline),
  busy:Boolean(aiBusy||hasActiveProseJob),
  draft:activeProseDraft,
  chapter:c,
  chapters:state.chapters,
  pendingMemoryCount,
  bookStatus:state.project?.book_status||'writing'
 });
 const showBudgetToggle=step.key==='write_chapter'&&configured;
 const nextSig=JSON.stringify([step.key,step.badge,step.progressText,step.primaryLabel,step.primaryDisabled,step.secondaryLabel,showBudgetToggle,authorAutopilotLongChapter]);
 if(host.dataset.autopilotSig===nextSig&&host.firstElementChild)return;
 host.dataset.autopilotSig=nextSig;
 host.dataset.autopilotStep=step.key;
 host.innerHTML=`<div class="studio-autopilot-row">
  <div class="studio-autopilot-main">
   <span class="studio-autopilot-badge">${esc(step.badge)}</span>
   <span class="studio-autopilot-progress" title="${esc(step.progressText)}">${esc(step.progressText)}</span>
   ${showBudgetToggle?`<label class="studio-autopilot-toggle" title="开启后自动分多轮续写，目标约 3,000 字"><input type="checkbox" id="studioAutopilotBudget" ${authorAutopilotLongChapter?'checked':''}><span>3千字</span></label>`:''}
  </div>
  <div class="studio-autopilot-actions">
   <button type="button" class="primary-btn studio-autopilot-pri" data-autopilot-primary="${esc(step.primaryAction)}" ${step.primaryDisabled?'disabled':''}>${esc(step.primaryLabel)}</button>
   ${step.secondaryLabel?`<button type="button" class="ghost-btn studio-autopilot-sec" data-autopilot-action="${esc(step.secondaryAction)}">${esc(step.secondaryLabel)}</button>`:''}
  </div>
 </div>`;
 const budgetBox=host.querySelector('#studioAutopilotBudget');
 if(budgetBox)budgetBox.onchange=()=>{authorAutopilotLongChapter=budgetBox.checked};
 host.querySelectorAll('[data-action]').forEach(btn=>btn.onclick=()=>actions[btn.dataset.action]?.(btn));
 const runAction=async actionName=>{
  if(actionName==='openWizard')return authorOpenBookWizard({mode:'new'});
  if(actionName==='extendPlan')return authorOpenBookWizard({mode:'extend'});
  if(actionName==='openMultiAgent')return authorOpenMultiAgentModal();
  if(actionName==='openSettings'){authorOpenWorkspaceSettings();return}
  if(actionName==='finalCheck')return actions.finalCheck();
  if(actionName==='openMemory'||actionName==='chapterAnalysis')return actions.chapterAnalysis();
  if(actionName==='showCandidate'){authorRevealWorkbenchSection('workbenchCandidateSection');return}
  if(actionName==='adopt'){
   authorRevealWorkbenchSection('workbenchCandidateSection');
   document.querySelector('#aiAdopt')?.click();
   return;
  }
  if(actionName==='jumpNextUnfinished'){
   const next=state.chapters.find(item=>item&&item.status!=='完成');
   if(next){activeChapter=next.id;storage.set(cacheKey(':active'),next.id);aiDraft=null;view='editor';render()}
   return;
  }
  if(actionName==='generateChapter'){
   const current=chapter();if(!current)return;
   authorRevealWorkbenchSection('workbenchCandidateSection');
   const taskSel=document.querySelector('#aiTask');
   if(taskSel){taskSel.value='continue';taskSel.dispatchEvent(new Event('change',{bubbles:true}))}
   const budgetEl=document.querySelector('#aiBudgetContinuation');
   if(budgetEl)budgetEl.checked=Boolean(authorAutopilotLongChapter&&aiStatus?.configured);
   const instrEl=document.querySelector('#aiInstruction');
   if(instrEl&&!instrEl.value.trim()){
    const goalPart=current.chapter_goal?`本章目标：${current.chapter_goal.slice(0,200)}。`:'';
    const scenePart=current.scene_plan?`请按场景计划自然展开并留出章尾悬念。`:'请承接前文并推动核心冲突，章尾留下悬念。';
    const voicePart=typeof MoyuStudioVoiceProfile!=='undefined'?MoyuStudioVoiceProfile.buildStyleDirective():'';
    instrEl.value=`请严格结合已确认的人物设定与前文事实写出本章完整正文。${goalPart}${scenePart}${voicePart?'\n'+voicePart:''}`.slice(0,1950);
    instrEl.dispatchEvent(new Event('input',{bubbles:true}));
   }
   generateAI();
   setTimeout(authorRefreshAutopilotBar,60);
   return;
  }
  if(actionName==='finishChapter'){
   const current=chapter();if(!current)return;
   const idx=state.chapters.findIndex(item=>item.id===current.id);
   const prev=idx>0?state.chapters[idx-1]:null;
   let patched=false;
   if(!String(current.chapter_goal||'').trim()){current.chapter_goal=`完成《${current.title||'本章'}》核心剧情推进`;patched=true}
   if(!String(current.scene_plan||'').trim()){current.scene_plan=current.chapter_goal;patched=true}
   if(!String(current.pov||'').trim()){current.pov=prev?.pov||state.records.find(r=>r.type==='人物')?.name||'主角';patched=true}
   if(patched){save();if(backendOnline)await syncBackend()}
   await actions.finishChapter();
  }
 };
 host.querySelector('[data-autopilot-primary]')?.addEventListener('click',e=>runAction(e.currentTarget.dataset.autopilotPrimary));
 host.querySelector('[data-autopilot-action]')?.addEventListener('click',e=>runAction(e.currentTarget.dataset.autopilotAction));
}

if(typeof generateAI==='function'){
 const authorOriginalGenerateAI=generateAI;
 generateAI=async function(...args){
  const prevDraft=aiDraft;
  const startedInEditor=view==='editor'&&!aiBusy&&backendOnline;
  if(startedInEditor){
   authorTheaterCollapsed=false;
   if(typeof authorRevealWorkbenchSection==='function')authorRevealWorkbenchSection('workbenchCandidateSection');
   const taskVal=document.querySelector('#aiTask')?.value||'continue';
   authorStartTheaterTimer();
   authorRenderLiveTheaterStreaming({
    task:taskVal,label:AI_TASK_NAMES[taskVal]||'正文生成',model:aiStatus?.model||'创作助手',
    text:'',chars:0,progressText:'已下达写作指令，主笔正在构思并准备实时吐字…',canCancel:true
   });
  }
  const res=await authorOriginalGenerateAI.apply(this,args);
  if(startedInEditor&&aiDraft===prevDraft&&!aiBusy){
   authorStopTheaterTimer();
   if(typeof authorSyncLiveTheaterAndAudit==='function')authorSyncLiveTheaterAndAudit(aiDraft);
  }
  return res;
 };
}
if(typeof displayCandidate==='function'){
 const authorOriginalDisplayCandidate=displayCandidate;
 displayCandidate=function(candidate){
  if(candidate&&authorIsWizardInternalBrainstorm(candidate)){
   authorPruneWizardBrainstormCandidates();
   const cleanNext=typeof activeCandidate==='function'?activeCandidate():null;
   const res=authorOriginalDisplayCandidate(cleanNext&&!authorIsWizardInternalBrainstorm(cleanNext)?cleanNext:null);
   authorRefreshAutopilotBar();
   return res;
  }
  const result=authorOriginalDisplayCandidate(candidate);
  authorRefreshAutopilotBar();
  if(typeof authorSyncLiveTheaterAndAudit==='function')authorSyncLiveTheaterAndAudit(candidate);
  return result;
 };
}
if(typeof loadAIStatus==='function'){
 const authorOriginalLoadAIStatus=loadAIStatus;
 loadAIStatus=async function(){
  const result=await authorOriginalLoadAIStatus();
  authorRefreshAutopilotBar();
  if(backendOnline)void authorAutoSyncModelCapabilities({force:false});
  return result;
 };
}

async function authorFinalizeWizardBook({
 blueprint,direction,spec=null,workflowId=null,blueprintVersion=null,isExtend=false,
 worldCards=null,plotThreads=null,applySuiteId='',presetId='',saveCharter=true
}){
 const owner=requestedProject,branch=state.branch_id||'main';
 const headers={'X-Moyu-Project':owner,'X-Moyu-Branch':branch};
 const cleanSpec=spec?MoyuStudioBookWizard.saveBookSpec(owner,{...spec,presetId:presetId||spec.presetId||'',bookTitle:state.project?.title||''}):null;
 if(cleanSpec&&typeof MoyuStudioTypesetter!=='undefined'){
  MoyuStudioTypesetter.savePrefs({chapterGoal:cleanSpec.wordsPerChapter});
 }
 const heroFromDir=typeof direction?.protagonist==='object'?(direction.protagonist?.name||''):(direction?.protagonist_name||direction?.protagonist||'');
 let charterSaved=false;
 if(cleanSpec){
  const gfDir=typeof direction?.golden_finger==='object'&&direction.golden_finger?direction.golden_finger:{};
  const chId=MoyuStudioBookWizard.resolveChannelId(cleanSpec);
  const profPayload={
   platform:cleanSpec.platform||'',
   preset_id:presetId||cleanSpec.presetId||'',
   channel:chId==='female'?'女频言情':'男频连载',
   pov:cleanSpec.povLabel||'',
   target_chapters:Number(cleanSpec.totalChapters||0),
   protagonist:cleanSpec.protagonistName||heroFromDir||'',
   tags:Array.isArray(cleanSpec.tropes)?cleanSpec.tropes:[]
  };
  if(saveCharter!==false){
   profPayload.charter={
    channel:chId,
    platform:cleanSpec.platform||'qidian',
    genre:cleanSpec.genre||state.project?.genre||'',
    tropes:Array.isArray(cleanSpec.tropes)?cleanSpec.tropes:[],
    golden_finger_name:String(gfDir.name||'').trim(),
    golden_finger:String(gfDir.mechanism||cleanSpec.goldenFinger||'').trim(),
    golden_finger_cost:String(gfDir.hard_cost||'').trim(),
    archetype:cleanSpec.archetype||'',
    pov:cleanSpec.povLabel||'',
    words_per_chapter:Number(cleanSpec.wordsPerChapter||3000),
    suite_id:applySuiteId||'',
    preset_id:presetId||cleanSpec.presetId||''
   };
   charterSaved=true;
  }
  await authorSaveProjectProfile(owner,profPayload).catch(()=>{charterSaved=false});
 }
 let latestVersion=blueprintVersion;
 let appliedBlueprint=blueprint;
 if(workflowId){
  const applied=await authorJSON(`/api/planning-workflows/${encodeURIComponent(workflowId)}/apply`,{
   method:'POST',headers,body:JSON.stringify({expected_source_version:latestVersion})
  });
  authorReceiveBlueprint(applied);
  latestVersion=applied.version??authorBlueprintVersion;
  appliedBlueprint=applied.blueprint||blueprint;
 }else{
  const currentBp=await authorJSON('/api/blueprint',{headers});
  const baseBp=currentBp.blueprint||{};
  const mergedBp=isExtend&&Array.isArray(baseBp.volumes)&&baseBp.volumes.length
   ?{...baseBp,volumes:[...baseBp.volumes,...(blueprint.volumes||[])]}
   :blueprint;
  const saved=await durableOperation('/api/blueprint','PUT',{blueprint:mergedBp,expected_version:currentBp.version});
  authorReceiveBlueprint(saved);
  latestVersion=saved.version??authorBlueprintVersion;
  appliedBlueprint=saved.blueprint||mergedBp;
 }
 const beforeChapterIds=new Set(state.chapters.map(c=>c.id));
 await durableOperation('/api/blueprint/materialize','POST',{expected_version:latestVersion});
 const existingNames=new Set((state.records||[]).map(r=>String(r?.name||'').trim().toLocaleLowerCase()));
 const incomingCards=Array.isArray(worldCards)&&worldCards.length
  ?worldCards.filter(rec=>rec&&rec.name&&!existingNames.has(String(rec.name).trim().toLocaleLowerCase()))
  :MoyuStudioBookWizard.extractStarterRecords(appliedBlueprint,state.records,direction,cleanSpec?{...cleanSpec,bookTitle:state.project?.title||''}:null);
 let createdRecords=0;
 const createdPeople=[];
 for(const rec of incomingCards){
  try{
   await durableOperation('/api/records','POST',{
    type:rec.type||'其他',name:rec.name,aliases:rec.aliases||[],description:rec.description||'',
    knowledge_scope:{known_by:[],private:false,epistemic_mode:'world_truth',available_from:'',valid_start:'',valid_end:''},
    known_by:[],private:false,epistemic_mode:'world_truth',available_from:'',valid_start:'',valid_end:''
   },null,data=>{
    const savedRec=data?.record||state.records.find(r=>r.name===rec.name);
    if((rec.type==='人物')&&savedRec?.id)createdPeople.push({id:savedRec.id,name:rec.name,role:(rec.aliases&&rec.aliases[0])||'',desc:rec.description||''});
   });
   createdRecords+=1;
  }catch{}
 }
 // v36 开书自动焊死初始世界关联表（人物状态 + 初始关系网 + 首章伏笔锚点），告别第 1 章起 0 关联孤岛
 let createdWorldLinks=0;
 try{
  const firstChapId=state.chapters.find(c=>!MoyuStudioBookWizard.isDefaultPlaceholderChapter(c))?.id||state.chapters[0]?.id||'';
  if(createdPeople.length){
   const heroP=createdPeople[0];
   const initStates=[];
   const initRels=[];
   for(let pi=0;pi<Math.min(4,createdPeople.length);pi++){
    const p=createdPeople[pi];
    const idLine=(p.desc.match(/【身份处境】([^\n]+)/)||[])[1]||p.role||'开局登场';
    initStates.push({entity_name:p.name,attribute:'开局身份处境',value:idLine.slice(0,80)});
    if(pi>0){
     const isAntag=/反派|对手|极品|宿敌|敌/.test(p.role+p.desc);
     initRels.push({from:heroP.name,to:p.name,relation_type:isAntag?'对立/对手':'关联/助力',note:p.role||idLine.slice(0,60)});
    }
   }
   const initFs=(Array.isArray(plotThreads)?plotThreads:[]).slice(0,6).map(th=>({
    plot_text:String(th?.text||'').trim().slice(0,180),action:'setup',note:String(th?.title||'开局预埋伏笔').trim()
   })).filter(x=>x.plot_text);
   if(initStates.length||initRels.length||initFs.length){
    const wlRes=await authorJSON('/api/studio/world-ledger/commit',{
     method:'POST',headers,
     body:JSON.stringify({chapter_id:firstChapId,character_states:initStates,relationships:initRels,foreshadow_updates:initFs})
    });
    const cm=wlRes?.committed||{};
    createdWorldLinks=Number(cm.character_states||0)+Number(cm.relationships||0)+Number(cm.foreshadow_updates||0);
   }
  }
 }catch{}
 let createdThreads=0;
 if(Array.isArray(plotThreads)&&plotThreads.length&&state.plot&&Array.isArray(state.plot.setup)&&createdWorldLinks===0){
  const existedPlotTexts=new Set(state.plot.setup.map(p=>String(p?.text||'').trim()));
  for(const th of plotThreads){
   const txt=String(th?.text||'').trim();
   if(!txt||existedPlotTexts.has(txt))continue;
   state.plot.setup.push({id:crypto.randomUUID(),stage:'setup',text:txt});
   existedPlotTexts.add(txt);
   createdThreads+=1;
  }
  if(createdThreads>0){
   save();
   await syncBackend().catch(()=>{});
  }
 }
 // v44：单书独立宪章已写入本书记忆中枢（不再全局改写 app_prompt_template 污染其他作品）
 if(!isExtend&&state.chapters.length>1){
  const dummyChapters=state.chapters.filter(c=>
   MoyuStudioBookWizard.isDefaultPlaceholderChapter(c)
   ||(String(c?.title||'').trim()==='第一章'&&!String(c?.body||'').trim()&&!c?.volume_id)
  );
  for(const dummyChapter of dummyChapters){
   if(state.chapters.length<=1)break;
   try{await durableOperation(`/api/chapters/${encodeURIComponent(dummyChapter.id)}`,'DELETE',{reason:'replaced by AI book wizard'})}catch{}
  }
 }
 if(!isExtend&&createdRecords>0){
  const dummies=state.records.filter(r=>MoyuStudioBookWizard.isDefaultPlaceholderRecord(r));
  for(const dummy of dummies){
   try{await durableOperation(`/api/records/${encodeURIComponent(dummy.id)}`,'DELETE',{reason:'replaced by AI book wizard'})}catch{}
  }
 }
 const targetChapter=isExtend
  ?(state.chapters.find(c=>!beforeChapterIds.has(c.id))||state.chapters.find(c=>c.status!=='完成')||state.chapters[0])
  :(state.chapters.find(c=>c.status!=='完成')||state.chapters[0]);
 if(targetChapter){activeChapter=targetChapter.id;storage.set(cacheKey(':active'),activeChapter)}
 authorMarkProjectEntered(owner);
 aiDraft=null;storyLoaded=false;view='editor';render();
 const parts=[`${state.chapters.length} 章`];
 if(createdRecords)parts.push(`${createdRecords} 张立体设定卡`);
 if(createdThreads)parts.push(`${createdThreads} 条长线伏笔`);
 if(charterSaved)parts.push('已钉选「📌 开书确诊立项宪章」入记忆中枢（单书防串味）');
 toast(`《${state.project.title}》商业立项完成！已自动落地 ${parts.join(' · ')}`);
}

const AUTHOR_FALLBACK_CONCEPTION_PRESETS=[
 {
  id:'qidian-platinum-pitch',name:'起点白金 · 黄金十问商业内投立项套',badge:'男频长篇首推',
  channel_fit:'玄幻修仙 / 都市异能 / 诸天无限 / 科幻末世',linked_suite_id:'qidian-xuanhuan-power',
  summary:'对标起点资深责编内投十问：高概念差异化、金手指硬代价、分卷换地图阶梯、高智商反派与黄金三章生死冲突。',
  system_prompt:'你是拥有十年起点白金签约经验的资深频道总编辑与金牌长篇架构师。每个方案须具强差异化高概念、带硬代价的金手指、智商在线反派与防崩盘长线格局；严禁使用林尘/陆沉/陈默/沈砚/林岚/苏清雪/青云宗/雾港等AI高频重名（除非作者指定）。只输出合法JSON。',
  directions_prompt:'围绕作者书名（留空则由你拟定爆款书名）、核心脑洞与立项规格，按「起点内投黄金十问」构思 3 套气质截然不同的商业内投方案，写透高概念卖点、主角欲望与缺陷、金手指机制与硬代价、开局对手、黄金三章逐章爆点、长线伏笔与毒舌主编内投评分。',
  bible_prompt:'将选定方案扩写为完整六维商业立项企划圣经、6-10张立体设定卡（主角/反派/关键配角/金手指规则/开篇舞台/压迫势力）、3-5条长线伏笔与精确匹配卷章场数的开局施工图。'
 },
 {
  id:'fanqie-golden3-hook',name:'番茄爆款 · 黄金三章强留存快爽立项套',badge:'番茄/七猫首推',
  channel_fit:'都市高武 / 脑洞系统 / 规则怪谈 / 女频听心声 / 年代重生',linked_suite_id:'fanqie-fast-hook',
  summary:'10-16字强冲击长书名、300字开篇见钩子、零憋屈趣味道具外挂、十万字验证期节奏与每章硬卡点。',
  system_prompt:'你是深谙番茄/七猫/飞卢流量推荐算法与留存曲线的爆款主编。书名必须采用10-16字强冲击白话公式（严禁《XX录/簿/手札/档案》4-6字文青名）；金手指必须3秒看懂、上手就爽、零憋屈（严禁强加折寿/掉血/反噬虐主）；人名接地气绝不使用林尘/陆沉/陈默/林岚/苏清雪/青云宗/雾港。只输出合法JSON。',
  directions_prompt:'围绕作者一句话点子与目标平台，构思 3 套点击率拉满、书名一眼吸睛（10-16字反差/身份+外挂公式）、开篇300字立刻见爽点、绝无憋屈代价的番茄爆款立项方向，并给出留存率与首秀验证评估。',
  bible_prompt:'扩写为番茄爆款全书企划、高爽感金手指（趣味触发条件而非折寿虐主）、接地气立体角色卡与对标「黄金三章→4-10章首秀→3万字一测→10万字验证期」的强卡点分章细纲（单章约2000字短段快节奏）。'
 },
 {
  id:'mystery-rule-closedloop',name:'诡秘悬疑 · 规则怪谈与公平线索立项套',badge:'悬疑智斗专精',
  channel_fit:'悬疑推理 / 规则怪谈 / 克苏鲁诡异 / 无限副本',linked_suite_id:'mystery-rule-horror',
  summary:'底层诡异公理、守则漏洞表、公平物证链与回声测试终极反转，拒绝主角凭空开挂。',
  system_prompt:'你是精通规则怪谈、克苏鲁与硬核智斗推理的首席策划主编。诡异感源于正常秩序中的逻辑错位，所有破局须基于前文公平线索或守则漏洞，代价真实；严禁AI高频重名。只输出合法JSON。',
  directions_prompt:'构思 3 套逻辑冷峻、细思极恐的悬疑/怪谈内投方案，写清诡异公理与漏洞、主角职业与能力代价、首案黄金三章层层寒意反转与毒舌主编逻辑严审打分。',
  bible_prompt:'扩写为诡秘悬疑立项圣经、规则与人物档案设定卡（6-10张）、公平回声长线伏笔与每章写明真线索/红鲱鱼/认知翻转的开局施工图。'
 },
 {
  id:'snowflake-savethecat',name:'雪花十步 × 救猫咪 · 百万字严密骨架套',badge:'全题材旗舰通用',
  channel_fit:'全题材长篇通用 / 出版级叙事 / 深度去AI味',linked_suite_id:'flagship-deslop-serial',
  summary:'融合雪花写作法与救猫咪商业节拍：人物欲望/谎言弧光、三幕灾变转折与网状伏笔，搭建百万字不崩骨架。',
  system_prompt:'你是融合雪花法与救猫咪节拍的顶级故事架构师。故事由人物内在缺陷与外部生死危机双轮咬合驱动，因果紧密咬合；严禁AI高频重名。只输出合法JSON。',
  directions_prompt:'构思 3 套结构扎实、商业与文学质感兼备的立项方案，写透主角欲望与盲点、核心代价、黄金三章催化事件与毒舌主编架构诊断。',
  bible_prompt:'按雪花法与商业节拍扩写为完整六维立项圣经、6-10张立体角色与世界设定卡、3-5条结构化伏笔与开局Scene-Sequel分场细纲。'
 },
 {
  id:'jinjiang-tension-cast',name:'晋江高口碑 · 宿命人设拉扯与立体群像套',badge:'女频情感张力',
  channel_fit:'古言宫斗 / 现言豪门 / 救赎拉扯 / 群像成长',linked_suite_id:'jinjiang-emotional-subtext',
  summary:'高辨识度人设反差、身份错位禁忌、事业感情双线咬合与立体配角群像，杜绝工业糖精。',
  system_prompt:'你是深耕晋江高口碑频道的资深情感与群像总编。人设反差与立场错位是核心张力，感情推进必与现实利益/危机线咬合，配角各有血肉；严禁AI高频重名。只输出合法JSON。',
  directions_prompt:'构思 3 套宿命感与新鲜度兼备的立项方案，写透主角反差与底线、对手/对照组拉扯点、黄金三章高张力交锋与毒舌主编口碑评估。',
  bible_prompt:'扩写为高口碑人设与群像立项圣经、6-10张角色与势力设定卡、3-5条情感/身世回声伏笔与双线咬合开局细纲。'
 },
 {
  id:'historical-grit-strategy',name:'冷峻权谋 · 制度断层线与群雄博弈套',badge:'历史权谋厚重',
  channel_fit:'历史架空 / 朝堂权谋 / 现实硬核 / 战争争霸',linked_suite_id:'literary-historical-grit',
  summary:'扎根真实钱粮、兵马、官制与利益断层线，敌我皆老辣，绝不儿戏化权谋。',
  system_prompt:'你是擅长硬核历史权谋与现实主义长篇的资深出版与连载主编。冲突须扎根制度与资源断层线，敌我皆有老辣利益盘算，拒绝出戏现代梗与AI高频重名。只输出合法JSON。',
  directions_prompt:'构思 3 套棋局厚重、利益纠葛锋利的历史/权谋立项方案，写透制度死结、主角筹码、首局强敌派系、黄金三章入局钩子与毒舌主编质感打分。',
  bible_prompt:'扩写为硬核历史权谋立项圣经、6-10张派系人物与制度规则设定卡、3-5条草蛇灰线政局伏笔与开局分场细纲。'
 }
];

let authorConceptionCatalogCache=null;
let authorConceptionCatalogPlatform='';
async function authorFetchConceptionCatalog(force=false,platformId=''){
 const platKey=String(platformId||'').trim().toLowerCase();
 if(authorConceptionCatalogCache&&!force&&(!platKey||authorConceptionCatalogPlatform===platKey))return authorConceptionCatalogCache;
 if(!backendOnline||location.protocol==='file:')return null;
 try{
  const qs=platKey?`?platform=${encodeURIComponent(platKey)}`:'';
  const data=await authorJSON(`/api/studio/conception/catalog${qs}`);
  if(data&&Array.isArray(data.presets)&&data.presets.length){
   authorConceptionCatalogCache=data;
   authorConceptionCatalogPlatform=platKey||String(data.trend_radar_meta?.platform||'');
   return data;
  }
 }catch{}
 return null;
}

function authorOpenBookWizard({mode='new'}={}){
 authorBookWizardClose?.();
 const isExtend=mode==='extend';
 let targetMode=isExtend?'current':(isFreshProject()?'current':'new');
 const inheritExisting=isExtend||targetMode==='current';
 const currentTitle=inheritExisting&&state.project?.title&&state.project.title!=='未命名长篇'?state.project.title:'';
 const savedSpec=inheritExisting?MoyuStudioBookWizard.loadBookSpec(requestedProject):null;
 const savedProfile=inheritExisting?authorProjectProfile(requestedProject):null;
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 let step='idea'; // 'idea' | 'foundation' | 'outline' | 'chapters'
 let reachedStepIdx=0;
 let skipMode=false;
 let proPanelOpen=false;
 let openingCount=3;
 let title=currentTitle;
 const initPlatform=savedSpec?.platform||savedProfile?.platform||'';
 const initPlatMeta=MoyuStudioBookWizard.getPlatformMeta(initPlatform);
 const initChanRaw=savedSpec?.channel||savedProfile?.channel||(initPlatform==='jinjiang'?'female':'male');
 const initChannel=MoyuStudioBookWizard.resolveChannelId({channel:initChanRaw,genre:savedSpec?.genre||(inheritExisting?state.project?.genre:'')});
 const initGenreObj=MoyuStudioBookWizard.getGenreCharter(savedSpec?.genre||(inheritExisting?state.project?.genre:'')||(initChannel==='female'?'古言宅斗':'诸天无限'),initChannel);
 let spec=MoyuStudioBookWizard.normalizeSpec({
  ...(savedSpec||{}),
  platform:initPlatform,
  channel:initChannel,
  genre:initGenreObj.id,
  totalScaleId:savedSpec?.totalScaleId||'standard_long',
  totalChapters:savedSpec?.totalChapters||300,
  totalVolumes:savedSpec?.totalVolumes||6,
  wordsPerChapter:savedSpec?.wordsPerChapter||(initPlatMeta?initPlatMeta.defaultWpc:3000),
  scaleId:savedSpec?.scaleId||'standard',
  archetype:savedSpec?.archetype||'',
  romance:savedSpec?.romance||'',
  pacing:savedSpec?.pacing||'',
  hint:isExtend?(state.project?.summary||savedSpec?.hint||''):(savedSpec?.hint||'')
 });
 let catalogData=authorConceptionCatalogCache||{
  presets:AUTHOR_FALLBACK_CONCEPTION_PRESETS,
  genre_matrix:MoyuStudioBookWizard.GENRE_MATRIX,
  golden_finger_library:MoyuStudioBookWizard.GOLDEN_FINGER_LIBRARY,
  craft_chips:[],seed_ideas:[],saved_prompts:{},active_suite_id:null,
  planner_model:{configured:authorAIModelConfigured(),model:aiStatus?.model||'',name:aiStatus?.model||'',dedicated:false}
 };
 let platformManuallyPicked=Boolean(initPlatform);
 let wpcManuallyPicked=Boolean(savedSpec?.wordsPerChapter);
 let autoDetectedPlatformNote='';
 let selectedPresetId=(savedProfile?.preset_id&&AUTHOR_FALLBACK_CONCEPTION_PRESETS.some(p=>p.id===savedProfile.preset_id))
  ?savedProfile.preset_id
  :MoyuStudioBookWizard.recommendConceptionPreset(spec);
 let presetManuallyPicked=Boolean(savedProfile?.preset_id);
 let promptTab='system';
 let promptsDirty=false;
 let promptSaveNotice='';
 let autoApplyMasterSuite=true;
 const getPresetById=id=>(catalogData.presets||AUTHOR_FALLBACK_CONCEPTION_PRESETS).find(p=>p.id===id)||(catalogData.presets||AUTHOR_FALLBACK_CONCEPTION_PRESETS)[0];
 const initPreset=getPresetById(selectedPresetId);
 let promptDraft={
  system_prompt:String((!initPlatform&&catalogData.saved_prompts?.system_prompt)||initPreset.system_prompt||''),
  directions_prompt:String((!initPlatform&&catalogData.saved_prompts?.directions_prompt)||initPreset.directions_prompt||''),
  bible_prompt:String((!initPlatform&&catalogData.saved_prompts?.bible_prompt)||initPreset.bible_prompt||'')
 };
 let seedOffset=0;
 let directions=[];
 let selectedDirIdx=0;
 let directionModelUsed='';
 let directionNotice='';
 let foundation=null;
 let foundationModelUsed='';
 let foundationRefine='';
 let outlineData=null;
 let outlineModelUsed='';
 let outlineRefine='';
 let checkedThreadIndices=new Set();
 let openingChapters=[];
 let chaptersModelUsed='';
 let chaptersRefine='';
 let busyText='';
 let errorText='';
 let busyTickTimer=null;
 const alive=()=>wrap.isConnected;
 let lastRenderedStep=null;
 let pendingAnchor=null;
 let shellMounted=false;
 let shellStepperEl=null;
 let shellBodyEl=null;
 let shellActionsEl=null;
 const STEP_KEYS=['idea','foundation','outline','chapters'];
 let activeGfCat='genre';
 let gfComboMode=false;
 let customSubgenreDraft='';
 let trendRefreshing=false;
 let trendRefreshNotice='';
 let catalogRev=0;
 let rankedCacheKey='';
 let rankedCacheVal=null;
 const getRankedCatalog=(platOverride)=>{
  const platKey=String(platOverride||spec.platform||'fanqie').trim().toLowerCase()||'fanqie';
  const key=`${catalogRev}::${platKey}`;
  if(rankedCacheKey!==key||!rankedCacheVal){
   const rawMatrix=(Array.isArray(catalogData.genre_matrix)&&catalogData.genre_matrix.length)?catalogData.genre_matrix:MoyuStudioBookWizard.GENRE_MATRIX;
   const rawLib=(catalogData.golden_finger_library&&typeof catalogData.golden_finger_library==='object')?catalogData.golden_finger_library:MoyuStudioBookWizard.GOLDEN_FINGER_LIBRARY;
   rankedCacheVal=MoyuStudioBookWizard.rankCatalogForPlatform(rawMatrix,rawLib,platKey);
   rankedCacheKey=key;
  }
  return rankedCacheVal;
 };
 const getActiveMatrix=()=>getRankedCatalog().genre_matrix;
 const getActiveGfLibrary=(ch)=>{
  const c=ch==='female'?'female':'male';
  const lib=getRankedCatalog().golden_finger_library;
  return (lib&&Array.isArray(lib[c])&&lib[c].length)?lib[c]:(MoyuStudioBookWizard.GOLDEN_FINGER_LIBRARY[c]||[]);
 };
 const getActiveChannel=(sp=spec)=>MoyuStudioBookWizard.resolveChannelId(sp);
 const getActiveGenreMeta=(sp=spec)=>MoyuStudioBookWizard.getGenreCharter(sp.genre,getActiveChannel(sp),getActiveMatrix());
 const FALLBACK_SEEDS=[
  {platform:'fanqie',genre:'诸天无限',channel:'male',tropes:['影视诸天长生慢穿','武侠仙侠万界证道'],title_hint:'诸天：从影视世界不死长生开始熬死万界',golden_finger:'万界不老不死长生体 + 无主神自由穿梭时空珠',seed:'男频番茄诸天长生慢穿文：没有主神空间、没有抹杀任务！主角身怀不老不死长生体与青铜时空珠，从港综民国九叔世界起步，一路慢穿武侠与仙侠诸天，熬死一代代绝世枭雄与仙帝！'},
  {platform:'fanqie',genre:'年代重生',channel:'male',tropes:['东北深山赶山打猎','重回过去弥补妻女遗憾'],title_hint:'重返1978：从长白山赶山打猎开始宠妻致富',golden_finger:'四十年时代风口先知记忆 + 深山猎物与珍宝追踪视野',seed:'男频番茄年代重生爽文：重返1978年大雪封山的东北林场，痛改前非背起老猎枪进山猎熊挖参，踩准改开风口让妻女过上红火日子！'},
  {platform:'qidian',genre:'影视同人',channel:'male',tropes:['港综警匪枭雄风云','影视大杂烩融合世界'],title_hint:'港综：从卧底开始，熬成香江地下教父',golden_finger:'全知原著剧情先知记忆 + 影视人物天赋模板提取',seed:'起点男频港综影视穿越：穿越进八十年代各大港片融合的香江大世界，靠先知信息差破局重案、布局实业地产改写所有原著意难平。'},
  {platform:'fanqie',genre:'都市异能',channel:'male',tropes:['高武词条觉醒武考','全民转职深渊副本'],title_hint:'高武：让你觉醒废品，你反手掏出核武？',golden_finger:'万物词条+99无限强化',seed:'去番茄发书的男频都市高武爽文：全校觉醒仪式上主角抽到最废的F级铁锈天赋被当众退学羞辱，转头激活万物词条+99强化，随手给生锈菜刀点满词条一刀劈开测力碑！'},
  {platform:'fanqie',genre:'规则怪谈',channel:'male',tropes:['国运怪谈全球直播','无限诡异公寓守则'],title_hint:'规则怪谈：我的选项有点叛逆',golden_finger:'红字污染规则勘误眼',seed:'去番茄发书的男频规则怪谈文：全球直播降临诡异副本，主角眼前能直接看穿被污染篡改的红字假规则，专挑规则漏洞反向拿捏诡异考官！'},
  {platform:'qidian',genre:'玄幻修仙',channel:'male',tropes:['凡人苟道长生','熟练度肝帝破限'],title_hint:'长生修仙：我靠熟练度肝成道祖',golden_finger:'熟练度无限破限面板',seed:'起点男频慢热扎实修仙文：底层杂役弟子觉醒熟练度破限面板，把最基础的吐纳术与伐木刀法肝出神通词条，在宗门倾轧与寿元大限之间稳步登顶。'},
  {platform:'fanqie',genre:'读心团宠',channel:'female',tropes:['全家偷听豪门吃瓜','奶团福宝带全家改命'],title_hint:'全家偷听我心声，炮灰真千金成了团宠',golden_finger:'全家偷听吃瓜吐槽心声',seed:'去番茄发书的女频读心团宠爽文：女主穿成炮灰真千金本想拿钱躺平吃瓜，却不知全家全能听见她心里疯狂剧透假千金与渣男真面目，结果全员觉醒宠她上天！'},
  {platform:'fanqie',genre:'古言宅斗',channel:'female',tropes:['重生换亲虐渣逆袭','清醒主母掌家算账'],title_hint:'重生换亲嫁纨绔，我把侯府掌成京城首富',golden_finger:'前世十年先知避坑记忆',seed:'女频古言重生爽文：开局识破白莲庶妹与伪善世子的换亲算计，女主干脆顺水推舟，靠前世十年记忆与铁腕账本稳住财权并和冷面权臣联手掀翻政敌。'},
  {platform:'jinjiang',genre:'现言豪门',channel:'female',tropes:['清醒独美搞事业','京圈双强极限拉扯'],title_hint:'离婚分走百亿后，我的顶级马甲全掉了',golden_finger:'顶级行业神隐大佬马甲库',seed:'晋江女频清醒独美文：面对偏心豪门与白月光戏码，女主利落签字分走资产回归顶级行业首席身份，与京圈冷面掌权人在商战并购中势均力敌、极限推拉。'}
 ];
 const WIZ_ANCHOR_ATTRS=['data-wiz-platform','data-wiz-channel','data-wiz-preset','data-wiz-ptab','data-wiz-craft-chip','data-wiz-genre','data-wiz-refresh-trends','data-wiz-subgenre','data-wiz-add-subgenre','data-wiz-tone','data-wiz-gf-cat','data-wiz-gf-combo','data-wiz-gf-chip','data-wiz-trope','data-wiz-pov','data-wiz-wpc','data-wiz-seed-pick','data-wiz-pick','data-wiz-count'];
 const WIZ_ANCHOR_SELECTOR=WIZ_ANCHOR_ATTRS.map(a=>`[${a}]`).join(',');
 function captureWizAnchor(target){
  if(!shellBodyEl||!target?.closest)return;
  const el=target.closest(WIZ_ANCHOR_SELECTOR);
  if(!el||!shellBodyEl.contains(el))return;
  const attr=WIZ_ANCHOR_ATTRS.find(a=>el.hasAttribute(a));
  if(!attr)return;
  const val=el.getAttribute(attr)??'';
  pendingAnchor={attr,val,relTop:el.getBoundingClientRect().top-shellBodyEl.getBoundingClientRect().top,scrollAtCapture:shellBodyEl.scrollTop};
 }
 const stopBusyTicker=()=>{if(busyTickTimer){clearInterval(busyTickTimer);busyTickTimer=null}};
 const startBusyTicker=baseLabel=>{
  stopBusyTicker();
  const started=Date.now();
  busyText=baseLabel;
  busyTickTimer=setInterval(()=>{
   if(!alive()){stopBusyTicker();return}
   const sec=Math.max(1,Math.round((Date.now()-started)/1000));
   const nextText=`${baseLabel}（已思考 ${sec} 秒，请稍候…）`;
   busyText=nextText;
   const statusNode=wrap.querySelector('.studio-wiz-status');
   if(statusNode)statusNode.textContent=nextText;
  },1000);
 };
 const onModalEsc=e=>{if(e.key==='Escape'&&!busyText)closeWizard()};
 const closeWizard=()=>{stopBusyTicker();document.removeEventListener('keydown',onModalEsc);if(authorBookWizardClose===closeWizard)authorBookWizardClose=null;wrap.remove()};
 authorBookWizardClose=closeWizard;
 document.addEventListener('keydown',onModalEsc);
 const currentSpec=()=>MoyuStudioBookWizard.normalizeSpec({...spec,bookTitle:title});

 function syncPresetToSpecIfAuto({forcePreset=false}={}){
  if((presetManuallyPicked||promptsDirty)&&!forcePreset)return;
  const recommended=MoyuStudioBookWizard.recommendConceptionPreset(spec);
  if(recommended!==selectedPresetId||forcePreset){
   selectedPresetId=recommended;
   const p=getPresetById(recommended);
   if(p&&!promptsDirty){
    promptDraft={system_prompt:String(p.system_prompt||''),directions_prompt:String(p.directions_prompt||''),bible_prompt:String(p.bible_prompt||'')};
   }
  }
 }
 function applyPlatformSelection(platformId,{manual=true,refreshPreset=true}={}){
  const platMeta=MoyuStudioBookWizard.getPlatformMeta(platformId);
  const nextId=platMeta?platMeta.id:'';
  spec.platform=nextId;
  spec.platformLabel=platMeta?platMeta.label:'';
  if(manual){
   platformManuallyPicked=Boolean(nextId);
   autoDetectedPlatformNote='';
  }else if(platMeta){
   autoDetectedPlatformNote=`✨ 已从你的点子自动识别目标平台：${platMeta.icon} ${platMeta.label}（已同步爆款起名与 ${platMeta.defaultWpc} 字短章规格）`;
  }
  if(platMeta){
   if(!wpcManuallyPicked)spec.wordsPerChapter=platMeta.defaultWpc;
   if(platMeta.id==='jinjiang'&&getActiveChannel(spec)!=='female'){
    spec.channel='female';
    const nextG=MoyuStudioBookWizard.getGenreCharter(spec.genre,'female',getActiveMatrix());
    spec.genre=nextG.id;
    spec.tropes=[];
    seedOffset=0;
   }
   if(refreshPreset){
    presetManuallyPicked=false;
    if(!promptsDirty){
     selectedPresetId=platMeta.defaultPreset||MoyuStudioBookWizard.recommendConceptionPreset(spec);
     const p=getPresetById(selectedPresetId);
     if(p)promptDraft={system_prompt:String(p.system_prompt||''),directions_prompt:String(p.directions_prompt||''),bible_prompt:String(p.bible_prompt||'')};
    }
   }
  }else if(refreshPreset){
   presetManuallyPicked=false;
   syncPresetToSpecIfAuto({forcePreset:true});
  }
  const syncPlat=nextId||'fanqie';
  if(backendOnline&&location.protocol!=='file:'){
   authorFetchConceptionCatalog(true,syncPlat).then(cat=>{
    if(!alive()||!cat)return;
    if((spec.platform||'fanqie')!==syncPlat)return;
    catalogData=cat;catalogRev++;
    if(step==='idea'&&!busyText&&!trendRefreshing)renderWizard();
   }).catch(()=>{});
  }
 }
 async function runRefreshTrends(){
  if(trendRefreshing||busyText)return;
  syncCurrentStepInputs();
  const chId=getActiveChannel(spec);
  const gMeta=getActiveGenreMeta(spec);
  const platKey=spec.platform||'fanqie';
  trendRefreshing=true;
  errorText='';
  trendRefreshNotice=`正在雷达扫描【${(MoyuStudioBookWizard.getPlatformMeta(platKey)?.label)||'全网'} · ${gMeta.label}】最新最热流派与金手指…`;
  renderWizard();
  try{
   if(!backendOnline||location.protocol==='file:'){
    trendRefreshing=false;
    trendRefreshNotice=`离线状态下已按「${(MoyuStudioBookWizard.getPlatformMeta(platKey)?.label)||'番茄小说'}」热度×推荐分完成本地重排。`;
    renderWizard();
    return;
   }
   if(!authorAIModelConfigured()&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
   if(!alive())return;
   const res=await authorJSON('/api/studio/conception/refresh-trends',{
    method:'POST',
    body:JSON.stringify({
     channel:chId,
     platform:platKey,
     genre:gMeta.id,
     force_offline:!authorAIModelConfigured()
    })
   });
   if(!alive())return;
   if(Array.isArray(res.genre_matrix)&&res.genre_matrix.length){
    catalogData={
     ...catalogData,
     genre_matrix:res.genre_matrix,
     golden_finger_library:res.golden_finger_library||catalogData.golden_finger_library,
     trend_radar_meta:res.trend_radar_meta||catalogData.trend_radar_meta
    };
    authorConceptionCatalogCache=catalogData;
    authorConceptionCatalogPlatform=platKey;
    catalogRev++;
   }
   trendRefreshing=false;
   const addedSubs=(res.added_sub_genres||[]).length;
   const addedGfs=(res.added_golden_fingers||[]).length;
   trendRefreshNotice=res.notice||`已更新【${gMeta.label}】${addedSubs} 个新风口流派 + ${addedGfs} 个新金手指并按高分自动置顶！`;
   toast(`🔥 已实时更新「${gMeta.label}」最新风口（+${addedSubs} 流派 / +${addedGfs} 金手指）`);
   renderWizard();
  }catch(err){
   if(!alive())return;
   trendRefreshing=false;
   trendRefreshNotice='';
   errorText=`更新最新风口失败：${err.message||'请稍后重试'}`;
   renderWizard();
  }
 }
 function applyPresetSelection(presetId,{forceOverwrite=true}={}){
  const p=getPresetById(presetId);if(!p)return;
  selectedPresetId=p.id;presetManuallyPicked=true;
  if(forceOverwrite){
   promptDraft={system_prompt:String(p.system_prompt||''),directions_prompt:String(p.directions_prompt||''),bible_prompt:String(p.bible_prompt||'')};
   promptsDirty=false;
  }
 }
 function syncCurrentStepInputs(){
  const hintEl=wrap.querySelector('#wizHint');if(hintEl)spec.hint=hintEl.value;
  const gfEl=wrap.querySelector('#wizGoldenFinger');if(gfEl)spec.goldenFinger=gfEl.value.trim().slice(0,220);
  const csEl=wrap.querySelector('#wizCustomSubgenre');if(csEl)customSubgenreDraft=csEl.value;
  const titleEl=wrap.querySelector('#wizBookTitle');if(titleEl)title=titleEl.value;
  const skipTitleEl=wrap.querySelector('#wizSkipTitle');if(skipTitleEl)title=skipTitleEl.value;
  const skipPremiseEl=wrap.querySelector('#wizSkipPremise');if(skipPremiseEl)spec.hint=skipPremiseEl.value;
  const customGenreEl=wrap.querySelector('#wizCustomGenre');if(customGenreEl&&customGenreEl.value.trim())spec.genre=customGenreEl.value.trim().slice(0,40);
  const chEl=wrap.querySelector('#wizTotalChapters');if(chEl&&Number(chEl.value)>=3)spec.totalChapters=Math.max(3,Math.min(5000,Math.round(Number(chEl.value))));
  const volEl=wrap.querySelector('#wizTotalVolumes');if(volEl&&Number(volEl.value)>=1)spec.totalVolumes=Math.max(1,Math.min(60,Math.round(Number(volEl.value))));
  const heroEl=wrap.querySelector('#wizProtagonist');if(heroEl)spec.protagonistName=heroEl.value;
  const sysEl=wrap.querySelector('#wizSysPrompt');if(sysEl)promptDraft.system_prompt=sysEl.value;
  const dirEl=wrap.querySelector('#wizDirPrompt');if(dirEl)promptDraft.directions_prompt=dirEl.value;
  const bibleEl=wrap.querySelector('#wizBiblePrompt');if(bibleEl)promptDraft.bible_prompt=bibleEl.value;
  if(foundation){
   const ft=wrap.querySelector('#wizFoundTitle');if(ft){foundation.title=ft.value;title=ft.value}
   const fh=wrap.querySelector('#wizFoundHook');if(fh)foundation.one_line_hook=fh.value;
   const gfn=wrap.querySelector('#wizGfName');if(gfn)foundation.golden_finger.name=gfn.value;
   const gfm=wrap.querySelector('#wizGfMech');if(gfm)foundation.golden_finger.mechanism=gfm.value;
   const gfc=wrap.querySelector('#wizGfCost');if(gfc)foundation.golden_finger.hard_cost=gfc.value;
   const gfg=wrap.querySelector('#wizGfGrowth');if(gfg)foundation.golden_finger.growth_path=gfg.value;
   const wve=wrap.querySelector('#wizWvEra');if(wve)foundation.worldview.era_and_stage=wve.value;
   const wvr=wrap.querySelector('#wizWvRules');if(wvr)foundation.worldview.core_rules=wvr.value;
   const wvf=wrap.querySelector('#wizWvFactions');if(wvf)foundation.worldview.factions_and_conflict=wvf.value;
   const wvi=wrap.querySelector('#wizWvIron');if(wvi)foundation.worldview.narrative_iron_rules=wvi.value;
   wrap.querySelectorAll('[data-found-char-idx]').forEach(row=>{
    const chObj=foundation.characters?.[Number(row.dataset.foundCharIdx)];if(!chObj)return;
    for(const f of ['role','name','identity','desire','flaw']){const el=row.querySelector(`[data-char-f="${f}"]`);if(el)chObj[f]=el.value}
   });
   const fr=wrap.querySelector('#wizFoundRefine');if(fr)foundationRefine=fr.value;
  }
  if(outlineData){
   const os=wrap.querySelector('#wizOutlineSynopsis');if(os)outlineData.master_synopsis=os.value;
   const op=wrap.querySelector('#wizOutlineSelling');if(op)outlineData.core_selling_point=op.value;
   const orm=wrap.querySelector('#wizOutlineRoadmap');if(orm)outlineData.volume_roadmap=orm.value;
   const ovt=wrap.querySelector('#wizOutlineVolTitle');if(ovt)outlineData.volume.title=ovt.value;
   const ovs=wrap.querySelector('#wizOutlineVolSummary');if(ovs)outlineData.volume.summary=ovs.value;
   const ovc=wrap.querySelector('#wizOutlineVolClimax');if(ovc)outlineData.volume.climax_goal=ovc.value;
   wrap.querySelectorAll('[data-outline-beat-idx]').forEach(el=>{
    const b=outlineData.volume?.beats?.[Number(el.dataset.outlineBeatIdx)];if(!b)return;
    const st=el.querySelector('[data-beat-f="stage"]');if(st)b.stage=st.value;
    const gl=el.querySelector('[data-beat-f="goal"]');if(gl)b.goal=gl.value;
   });
   wrap.querySelectorAll('[data-outline-thread-idx]').forEach(el=>{
    const th=outlineData.plot_threads?.[Number(el.dataset.outlineThreadIdx)];if(!th)return;
    const tt=el.querySelector('[data-thread-f="title"]');if(tt)th.title=tt.value;
    const tx=el.querySelector('[data-thread-f="text"]');if(tx)th.text=tx.value;
   });
   const orf=wrap.querySelector('#wizOutlineRefine');if(orf)outlineRefine=orf.value;
  }
  if(openingChapters.length){
   wrap.querySelectorAll('[data-wiz-ch-idx]').forEach(card=>{
    const ch=openingChapters[Number(card.dataset.wizChIdx)];if(!ch)return;
    for(const f of ['title','pov','goal','conflict_beat','hook']){const el=card.querySelector(`[data-ch-f="${f}"]`);if(el)ch[f]=el.value}
    card.querySelectorAll('[data-wiz-sc-idx]').forEach(scRow=>{
     const sc=ch.scenes?.[Number(scRow.dataset.wizScIdx)];if(!sc)return;
     for(const f of ['title','location','goal']){const el=scRow.querySelector(`[data-sc-f="${f}"]`);if(el)sc[f]=el.value}
    });
   });
   const cr=wrap.querySelector('#wizChapRefine');if(cr)chaptersRefine=cr.value;
  }
 }

 async function ensureTargetProjectReady(bookTitle,premise,activeSpec){
  if(!backendOnline)throw new Error('本机服务未连接，请恢复连接后再开书');
  const finalTitle=String(bookTitle||'').trim()||'未命名长篇';
  const goalWords=activeSpec.totalWords;
  if(targetMode==='new'&&!isExtend){
   let created=null;
   await durableOperation('/api/projects','POST',{title:finalTitle,summary:premise,genre:activeSpec.genre,goal:goalWords},null,data=>{
    created=authorRememberProject(data.project||data.state?.project);
   });
   if(!created)throw new Error('新作品创建失败');
   await authorSwitchProject(created.id);
   targetMode='current';
  }else{
   state.project.title=finalTitle;state.project.genre=activeSpec.genre;state.project.summary=premise;
   state.project.goal=goalWords;state.project.book_status='writing';
   save();
   if(!await syncBackend())throw new Error('当前作品保存未完成，请先处理保存提示');
  }
  title=finalTitle;
  MoyuStudioBookWizard.saveBookSpec(requestedProject,{...activeSpec,bookTitle:finalTitle});
  if(typeof MoyuStudioTypesetter!=='undefined')MoyuStudioTypesetter.savePrefs({chapterGoal:activeSpec.wordsPerChapter});
 }

 async function runDirections({extraAngle=''}={}){
  if(busyText)return;
  syncCurrentStepInputs();
  const activeSpec=currentSpec();
  const seedText=[activeSpec.hint,extraAngle].filter(Boolean).join('\n');
  errorText='';
  startBusyTicker('正在准备生成 3 个切入方向…');
  renderWizard();
  if(backendOnline&&!authorAIModelConfigured()&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive()){stopBusyTicker();return}
  startBusyTicker(authorAIModelConfigured()?'AI 正在按你的一句话点子，发散 3 个切入方向':'正在生成 3 个切入方向（离线预演）');
  renderWizard();
  try{
   const res=(!backendOnline||location.protocol==='file:')
    ?{directions:MoyuStudioBookWizard.buildOfflineDirections(title||'未命名长篇',activeSpec.genre,seedText,activeSpec),source:'offline',model_used:'',notice:''}
    :await authorJSON('/api/studio/conception/directions',{
     method:'POST',body:JSON.stringify({
      title:title.trim(),seed_idea:seedText,spec:activeSpec,preset_id:selectedPresetId,
      custom_prompts:{system_prompt:promptDraft.system_prompt,directions_prompt:promptDraft.directions_prompt,bible_prompt:promptDraft.bible_prompt},
      force_offline:!authorAIModelConfigured()
     })
    });
   stopBusyTicker();if(!alive())return;
   directions=Array.isArray(res.directions)?res.directions:[];
   selectedDirIdx=0;directionModelUsed=res.model_used||'';directionNotice=res.notice||'';
   busyText='';renderWizard();
   requestAnimationFrame(()=>{wrap.querySelector('.studio-v33-dir-section')?.scrollIntoView({behavior:'smooth',block:'start'})});
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 async function runFoundation({focusPart='all',useDirection=true}={}){
  if(busyText)return;
  syncCurrentStepInputs();
  const activeSpec=currentSpec();
  const pickedDir=useDirection?(directions[selectedDirIdx]||directions[0]||{}):{};
  const finalTitle=(title.trim()||String(foundation?.title||pickedDir.suggested_title||'')).trim();
  errorText='';
  const partLabel={all:'核心地基（金手指 + 世界观 + 核心人物）',golden_finger:'金手指与硬代价',worldview:'世界观与底层铁律',characters:'核心人物组'}[focusPart]||'核心地基';
  startBusyTicker(`正在准备打磨${partLabel}…`);
  renderWizard();
  if(backendOnline&&!authorAIModelConfigured()&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive()){stopBusyTicker();return}
  startBusyTicker(authorAIModelConfigured()?`AI 正在为你打磨${partLabel}`:`正在生成${partLabel}（离线预演）`);
  renderWizard();
  try{
   const res=await authorJSON('/api/studio/conception/foundation',{
    method:'POST',body:JSON.stringify({
     title:finalTitle,seed_idea:activeSpec.hint||'',spec:activeSpec,direction:pickedDir,
     preset_id:selectedPresetId,custom_prompts:{system_prompt:promptDraft.system_prompt,directions_prompt:promptDraft.directions_prompt,bible_prompt:promptDraft.bible_prompt},
     refinement_note:foundationRefine,focus_part:focusPart,
     current_foundation:foundation,force_offline:!authorAIModelConfigured()
    })
   });
   stopBusyTicker();if(!alive())return;
   foundation=res.foundation;if(foundation?.title)title=foundation.title;
   foundationModelUsed=res.model_used||'';busyText='';
   step='foundation';reachedStepIdx=Math.max(reachedStepIdx,1);
   renderWizard();
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 async function runOutline(){
  if(busyText)return;
  syncCurrentStepInputs();
  if(!foundation){errorText='请先完成第 2 站核心地基';renderWizard();return}
  const activeSpec=currentSpec();
  errorText='';
  startBusyTicker('正在准备搭建全书总纲与首卷大纲…');
  renderWizard();
  if(backendOnline&&!authorAIModelConfigured()&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive()){stopBusyTicker();return}
  startBusyTicker(authorAIModelConfigured()?'AI 正在按你锁定的地基，搭建全书总纲与第 1 卷节奏骨架':'正在生成全书总纲与首卷大纲（离线预演）');
  renderWizard();
  try{
   const currentBp=isExtend?await authorJSON('/api/blueprint').catch(()=>({blueprint:{volumes:[]}})):{blueprint:{volumes:[]}};
   const volOffset=isExtend?(currentBp.blueprint?.volumes?.length||0):0;
   const res=await authorJSON('/api/studio/conception/outline',{
    method:'POST',body:JSON.stringify({
     title:foundation.title||title,seed_idea:activeSpec.hint||'',spec:activeSpec,foundation,
     preset_id:selectedPresetId,custom_prompts:{system_prompt:promptDraft.system_prompt,directions_prompt:promptDraft.directions_prompt,bible_prompt:promptDraft.bible_prompt},
     refinement_note:outlineRefine,volume_offset:volOffset,force_offline:!authorAIModelConfigured()
    })
   });
   stopBusyTicker();if(!alive())return;
   outlineData=res.outline;outlineModelUsed=res.model_used||'';
   checkedThreadIndices=new Set((outlineData?.plot_threads||[]).map((_,i)=>i));
   busyText='';step='outline';reachedStepIdx=Math.max(reachedStepIdx,2);
   renderWizard();
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 async function runOpeningChapters(targetCount=openingCount){
  if(busyText)return;
  syncCurrentStepInputs();
  if(!foundation||!outlineData){errorText='请先锁定总纲与首卷大纲';renderWizard();return}
  openingCount=Math.max(1,Math.min(8,Number(targetCount)||3));
  const activeSpec=currentSpec();
  errorText='';
  startBusyTicker(`正在准备生成黄金前 ${openingCount} 章章纲…`);
  renderWizard();
  if(backendOnline&&!authorAIModelConfigured()&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive()){stopBusyTicker();return}
  startBusyTicker(authorAIModelConfigured()?`AI 正在按锁定地基与总纲，精写黄金前 ${openingCount} 章可执行章纲`:`正在生成黄金前 ${openingCount} 章章纲（离线预演）`);
  renderWizard();
  try{
   const startOrd=isExtend?(state.chapters.length+1):1;
   const res=await authorJSON('/api/studio/conception/chapters',{
    method:'POST',body:JSON.stringify({
     mode:'opening',title:foundation.title||title,spec:activeSpec,foundation,outline:outlineData,
     count:openingCount,start_ordinal:startOrd,refinement_note:chaptersRefine,
     preset_id:selectedPresetId,custom_prompts:{system_prompt:promptDraft.system_prompt,directions_prompt:promptDraft.directions_prompt,bible_prompt:promptDraft.bible_prompt},
     force_offline:!authorAIModelConfigured()
    })
   });
   stopBusyTicker();if(!alive())return;
   openingChapters=Array.isArray(res.chapters)?res.chapters:[];
   chaptersModelUsed=res.model_used||'';busyText='';
   step='chapters';reachedStepIdx=Math.max(reachedStepIdx,3);
   renderWizard();
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 async function finalizeFourStationBook(){
  if(busyText)return;
  syncCurrentStepInputs();
  if(!foundation||!outlineData||!openingChapters.length){errorText='章纲数据不完整，请先生成开局章纲';renderWizard();return}
  const activeSpec=currentSpec();
  const finalTitle=String(foundation.title||title||'未命名长篇').trim()||'未命名长篇';
  const heroObj=foundation.characters?.[0]||{};
  if(heroObj.name)activeSpec.protagonistName=heroObj.name;
  if(foundation.golden_finger?.mechanism)activeSpec.goldenFinger=foundation.golden_finger.mechanism;
  const volId=`vol_v33_${Date.now().toString(36)}`;
  const beatsTxt=(outlineData.volume?.beats||[]).map(b=>`${b.stage}：${b.goal}`).join('\n');
  const volSummary=[outlineData.volume?.summary||'',outlineData.volume?.climax_goal?`【卷末高潮】${outlineData.volume.climax_goal}`:'',beatsTxt?`【节奏节拍】\n${beatsTxt}`:''].filter(Boolean).join('\n');
  const blueprint={
   premise:String(outlineData.master_synopsis||foundation.one_line_hook||activeSpec.hint||'').trim(),
   genre:activeSpec.genre,audience:activeSpec.channelLabel||'长篇读者',tone:activeSpec.pacing||'强冲突快节奏',
   contract:[
    `【全书立项总览】《${finalTitle}》｜${MoyuStudioBookWizard.buildSpecSummaryLine(activeSpec)}`,
    `【金手指与硬代价】${foundation.golden_finger.name}：${foundation.golden_finger.mechanism}｜硬代价：${foundation.golden_finger.hard_cost}`,
    `【叙事铁律】${foundation.worldview.narrative_iron_rules}`
   ].join('\n'),
   outline:[
    `【一句话高概念】${foundation.one_line_hook}`,
    `【全书总纲】${outlineData.master_synopsis}`,
    `【核心爽点】${outlineData.core_selling_point}`,
    `【分卷路线】${outlineData.volume_roadmap}`
   ].join('\n'),
   volumes:[{
    id:volId,title:String(outlineData.volume?.title||'第 1 卷 破规立威').trim(),summary:volSummary,
    chapters:openingChapters.map((ch,idx)=>({
     id:ch.id||`ch_v33_${idx+1}_${Date.now().toString(36)}`,
     title:String(ch.title||`第 ${idx+1} 章`).trim(),
     goal:[ch.goal||'',ch.conflict_beat?`【核心节拍】${ch.conflict_beat}`:''].filter(Boolean).join('\n'),
     pov:String(ch.pov||`${heroObj.name||'主角'}（${activeSpec.povLabel}）`).trim(),
     hook:String(ch.hook||'').trim(),
     scenes:(Array.isArray(ch.scenes)?ch.scenes:[]).map((sc,si)=>({
      id:sc.id||`sc_v33_${idx+1}_${si+1}_${Date.now().toString(36)}`,
      title:String(sc.title||`场景 ${si+1}`).trim(),goal:String(sc.goal||'').trim(),
      location:String(sc.location||'').trim(),pov:String(sc.pov||ch.pov||activeSpec.povLabel).trim()
     }))
    }))
   }]
  };
  const worldCards=[];
  worldCards.push(MoyuStudioBookWizard.buildSpecRecord(finalTitle,activeSpec,blueprint.premise));
  if(foundation.golden_finger?.name){
   const fastCost=MoyuStudioBookWizard.isFastDopaminePlatform(activeSpec.platform)||selectedPresetId==='fanqie-golden3-hook';
   worldCards.push({
    type:'规则',name:foundation.golden_finger.name,aliases:['核心金手指','外挂'],
    description:`【核心机制】${foundation.golden_finger.mechanism}\n【${fastCost?'趣味触发条件与爽点阀门':'硬代价与限制'}】${foundation.golden_finger.hard_cost}\n【升级路线】${foundation.golden_finger.growth_path}`
   });
  }
  const activeGenreMeta=getActiveGenreMeta(activeSpec);
  const fp=foundation.foundation_pillars||activeGenreMeta.foundation_pillars||{};
  const pEra=fp.era_and_stage?.label||'核心舞台';
  const pRules=fp.core_rules?.label||'底层法则';
  const pFac=fp.factions_and_conflict?.label||'势力与利益断层';
  const pIron=fp.narrative_iron_rules?.label||'叙事铁律';
  worldCards.push({
   type:'世界观',name:`《${finalTitle}》${activeGenreMeta.label}世界观地基`,aliases:['世界观总纲','开书立项',activeGenreMeta.label],
   description:`【${pEra}】${foundation.worldview.era_and_stage}\n【${pRules}】${foundation.worldview.core_rules}\n【${pFac}】${foundation.worldview.factions_and_conflict}\n【${pIron}】${foundation.worldview.narrative_iron_rules}`
  });
  for(const ch of (foundation.characters||[])){
   if(!ch?.name?.trim())continue;
   worldCards.push({
    type:'人物',name:ch.name.trim(),aliases:ch.role?[ch.role]:[],
    description:`【定位】${ch.role||'核心人物'}\n【身份处境】${ch.identity||''}\n【核心欲望】${ch.desire||''}\n【性格弱点】${ch.flaw||''}`
   });
  }
  const plotThreads=(outlineData.plot_threads||[]).filter((_,idx)=>checkedThreadIndices.has(idx));
  errorText='';startBusyTicker('正在建书、写入核心设定卡、立项宪章与黄金开局章纲并为你打开第 1 章');renderWizard();
  try{
   await ensureTargetProjectReady(finalTitle,blueprint.premise,activeSpec);
   if(!alive())return;
   const preset=getPresetById(selectedPresetId);
   await authorFinalizeWizardBook({
    blueprint,direction:{title:finalTitle,premise:blueprint.premise,protagonist:heroObj,golden_finger:foundation.golden_finger},
    spec:activeSpec,isExtend,worldCards,plotThreads,
    applySuiteId:autoApplyMasterSuite?(preset?.linked_suite_id||''):'',
    presetId:selectedPresetId,
    saveCharter:autoApplyMasterSuite
   });
   stopBusyTicker();closeWizard();
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 async function quickSkipAndCreate(){
  const finalTitle=(wrap.querySelector('#wizSkipTitle')?.value||title||'').trim()||'未命名长篇';
  const finalPremise=(wrap.querySelector('#wizSkipPremise')?.value||spec.hint||'').trim();
  const activeSpec=currentSpec();
  const chId=getActiveChannel(activeSpec);
  errorText='';busyText='正在快速建书并进入工作台…';renderWizard();
  try{
   await ensureTargetProjectReady(finalTitle,finalPremise,activeSpec);
   if(!alive())return;
   const preset=getPresetById(selectedPresetId);
   await authorSaveProjectProfile(requestedProject,{
    platform:activeSpec.platform||'',
    preset_id:selectedPresetId||'',
    channel:chId==='female'?'女频言情':'男频连载',
    pov:activeSpec.povLabel||'',
    target_chapters:Number(activeSpec.totalChapters||0),
    tags:Array.isArray(activeSpec.tropes)?activeSpec.tropes:[],
    charter:autoApplyMasterSuite?{
     channel:chId,
     platform:activeSpec.platform||'qidian',
     genre:activeSpec.genre||'',
     tropes:Array.isArray(activeSpec.tropes)?activeSpec.tropes:[],
     golden_finger:activeSpec.goldenFinger||'',
     archetype:activeSpec.archetype||'',
     pov:activeSpec.povLabel||'',
     words_per_chapter:Number(activeSpec.wordsPerChapter||3000),
     suite_id:preset?.linked_suite_id||'',
     preset_id:selectedPresetId||''
    }:undefined
   }).catch(()=>{});
   authorMarkProjectEntered(requestedProject);closeWizard();
   view='editor';render();
   toast(`已快速建书《${finalTitle}》，单书立项宪章已写入记忆中枢！`);
  }catch(err){if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 function ensureWizardShell(){
  if(shellMounted&&shellBodyEl?.isConnected)return;
  wrap.innerHTML=`<div class="modal studio-wiz-modal studio-wiz-modal-wide studio-v33-wiz">
   <div class="studio-wiz-head">
    <div>
     <h3>${isExtend?'✨ AI 续规划下一卷':'🎯 AI 故事立项开书工坊'}</h3>
     <p class="modal-help">先确诊男/女频、平台、题材与金手指 → 拍板题材专属地基 → 锁定总纲首卷 → 黄金章纲直接开写</p>
    </div>
    <div class="studio-v33-head-tools">
     <button type="button" id="wizHeadModelPill" class="studio-wiz-head-model-pill" data-wiz-open-settings></button>
     <button type="button" class="ghost-btn studio-wiz-head-btn" data-wiz-toggle-pro aria-expanded="false" title="展开 6 套商业提示词模板、技法积木与全书人称/体量参数">⚡ 商业提示词与规格</button>
     ${!isExtend?'<button type="button" class="ghost-btn studio-wiz-head-btn" data-wiz-skip-toggle title="老手快捷通道：跳过四站引导，直接建书进工作台">⏭ 跳过引导</button>':''}
     <button type="button" class="icon-btn" data-wiz-close aria-label="关闭向导">×</button>
    </div>
   </div>
   <ol class="studio-wiz-stepper is-4step"></ol>
   <div class="studio-wiz-body"></div>
   <div class="modal-actions"></div>
  </div>`;
  shellStepperEl=wrap.querySelector('.studio-wiz-stepper');
  shellBodyEl=wrap.querySelector('.studio-wiz-body');
  shellActionsEl=wrap.querySelector('.modal-actions');
  shellBodyEl.addEventListener('click',e=>captureWizAnchor(e.target),true);
  shellBodyEl.addEventListener('change',e=>captureWizAnchor(e.target),true);
  shellMounted=true;
 }

 function renderProDrawerHtml(s){
  if(!proPanelOpen)return '';
  const presets=catalogData.presets||AUTHOR_FALLBACK_CONCEPTION_PRESETS;
  const activePreset=getPresetById(selectedPresetId);
  const chips=Array.isArray(catalogData.craft_chips)?catalogData.craft_chips:[];
  const planner=catalogData.planner_model||{};
  const isCustomGenre=!MoyuStudioBookWizard.GENRES.includes(s.genre);
  let editorHtml='';
  if(promptTab==='preview'){
   const preview=MoyuStudioBookWizard.composeConceptionPreview({
    title,seedIdea:s.hint,spec:s,systemPrompt:promptDraft.system_prompt,
    stagePrompt:promptDraft.directions_prompt,stageLabel:'一句话发散构思'
   });
   editorHtml=`<div class="studio-conception-preview-box">
    <div class="studio-conception-preview-part"><strong>System（总编人设）</strong><pre>${esc(preview.system)}</pre></div>
    <div class="studio-conception-preview-part"><strong>User（当前点子与规格）</strong><pre>${esc(preview.user)}</pre></div>
   </div>`;
  }else if(promptTab==='directions'){
   editorHtml=`<label class="studio-conception-editor-label"><span>方向发散提示词</span><textarea id="wizDirPrompt" rows="4" spellcheck="false">${esc(promptDraft.directions_prompt)}</textarea></label>`;
  }else if(promptTab==='bible'){
   editorHtml=`<label class="studio-conception-editor-label"><span>大纲与章纲补充提示词</span><textarea id="wizBiblePrompt" rows="4" spellcheck="false">${esc(promptDraft.bible_prompt)}</textarea></label>`;
  }else{
   editorHtml=`<label class="studio-conception-editor-label"><span>立项总编人设与商业铁律（全程生效）</span><textarea id="wizSysPrompt" rows="4" spellcheck="false">${esc(promptDraft.system_prompt)}</textarea></label>`;
  }
  return `<section class="studio-v33-pro-drawer" id="studioWizProDrawer">
   <div class="studio-conception-dock-head">
    <div><h4>⚡ 专业模式：6 套商业提示词与全书硬规格</h4><p class="studio-conception-dock-sub">平时可保持收起；修改后所有阶段自动沿用。</p></div>
    <span class="studio-conception-model-pill${planner.configured?'':' is-offline'}">${planner.configured?`🤖 ${esc(planner.name||planner.model)}`:'离线预演模式'}</span>
   </div>
   <div class="studio-conception-preset-grid">${presets.map(p=>`<button type="button" class="studio-conception-preset-card" data-wiz-preset="${esc(p.id)}" aria-pressed="${selectedPresetId===p.id}">
    <div class="studio-conception-preset-top"><strong>${esc(p.name)}</strong><span>${esc(p.badge||'商业预设')}</span></div>
    <small>${esc(p.summary)}</small>
   </button>`).join('')}</div>
   <div class="studio-conception-prompt-tabs" role="tablist">
    <button type="button" role="tab" class="studio-conception-tab" data-wiz-ptab="system" aria-selected="${promptTab==='system'}">1. 总编人设</button>
    <button type="button" role="tab" class="studio-conception-tab" data-wiz-ptab="directions" aria-selected="${promptTab==='directions'}">2. 发散指令</button>
    <button type="button" role="tab" class="studio-conception-tab" data-wiz-ptab="bible" aria-selected="${promptTab==='bible'}">3. 大纲指令</button>
    <button type="button" role="tab" class="studio-conception-tab" data-wiz-ptab="preview" aria-selected="${promptTab==='preview'}">👁 提示词预览</button>
   </div>
   ${editorHtml}
   ${chips.length?`<div class="studio-conception-chips-bar"><span class="studio-conception-chips-label">🧩 技法积木：</span><div class="studio-wiz-pills">${chips.map(ch=>`<button type="button" class="studio-tpl-pill studio-conception-chip" data-wiz-craft-chip="${esc(ch.id)}" title="${esc(ch.snippet)}">＋ ${esc(ch.label)}</button>`).join('')}</div></div>`:''}
   <div class="studio-conception-dock-foot">
    <label class="studio-conception-suite-check"><input type="checkbox" id="wizAutoApplySuite" ${autoApplyMasterSuite?'checked':''}><span>开书将「📌 开书确诊立项宪章」钉选写入本书记忆中枢（单书独立防串味，绝不污染其他作品）</span></label>
    <div class="studio-conception-dock-btns">
     <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-reset-prompt>恢复默认</button>
     <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-save-prompt>💾 存为我的默认</button>
    </div>
   </div>
   ${promptSaveNotice?`<p class="studio-conception-save-note">${esc(promptSaveNotice)}</p>`:''}
   <div class="studio-v33-pro-specs">
    <div class="studio-wiz-group"><span class="studio-wiz-label">叙事人称铁律</span><div class="studio-wiz-pills">${MoyuStudioBookWizard.POVS.map(p=>`<button type="button" class="studio-tpl-pill" data-wiz-pov="${esc(p.id)}" aria-pressed="${s.pov===p.id}">${esc(p.label)}</button>`).join('')}</div></div>
    <div class="studio-wiz-group"><span class="studio-wiz-label">流派标签（已选 ${s.tropes.length}/4）</span><div class="studio-wiz-pills">${MoyuStudioBookWizard.TROPES.map(t=>`<button type="button" class="studio-tpl-pill" data-wiz-trope="${esc(t)}" aria-pressed="${s.tropes.includes(t)}">${esc(t)}</button>`).join('')}</div></div>
    <div class="studio-wiz-two-col">
     <label class="studio-wiz-field"><span>自定义细分题材</span><input id="wizCustomGenre" maxlength="40" value="${isCustomGenre?esc(s.genre):''}" placeholder="如：民国志怪 / 赛博仙侠"></label>
     <label class="studio-wiz-field"><span>预设主角姓名（留空自动起名）</span><input id="wizProtagonist" maxlength="24" value="${esc(s.protagonistName)}" placeholder="留空自动起名"></label>
    </div>
    <div class="studio-wiz-custom-scale">
     <label><span>预计总章数</span><input id="wizTotalChapters" type="number" min="3" max="5000" step="10" value="${s.totalChapters}"></label>
     <label><span>预计总卷数</span><input id="wizTotalVolumes" type="number" min="1" max="60" step="1" value="${s.totalVolumes}"></label>
     <div class="studio-wiz-wpc-box"><span>单章字数</span><div class="studio-wiz-pills">${MoyuStudioBookWizard.WORDS_PER_CHAPTER_OPTIONS.map(w=>`<button type="button" class="studio-tpl-pill" data-wiz-wpc="${w}" aria-pressed="${s.wordsPerChapter===w}">${w.toLocaleString()} 字</button>`).join('')}</div></div>
    </div>
   </div>
  </section>`;
 }

 function renderWizard(){
  const configured=authorAIModelConfigured();
  const s=currentSpec();
  const activeStepIdx=Math.max(0,STEP_KEYS.indexOf(step));
  const stepLabels=[['idea','1. 四维确诊开书'],['foundation','2. 题材专属地基'],['outline','3. 总纲与首卷'],['chapters','4. 黄金章纲 · 开写']];
  const activeChannel=getActiveChannel(s);
  const channelGenres=MoyuStudioBookWizard.getChannelGenres(activeChannel,getActiveMatrix());
  const activeGenreMeta=getActiveGenreMeta(s);
  const channelTones=MoyuStudioBookWizard.CHANNEL_TONES[activeChannel]||MoyuStudioBookWizard.CHANNEL_TONES.male;
  const stepperItemsHtml=skipMode
   ?'<li class="is-active">⏭ 极速跳过引导：直接建书进工作台</li>'
   :stepLabels.map(([k,label],idx)=>{
    const cls=idx<activeStepIdx?'is-done':idx===activeStepIdx?'is-active':'';
    const clickable=idx<=reachedStepIdx&&idx!==activeStepIdx&&!busyText;
    return `<li class="${cls}${clickable?' is-clickable':''}" ${clickable?`data-wiz-jump="${k}" role="button" tabindex="0"`:''}>${esc(label)}</li>`;
   }).join('');
  let bodyHtml='',actionsHtml='';
  const proHtml=renderProDrawerHtml(s);
  const plannerConfigured=Boolean(configured||catalogData?.planner_model?.configured);
  const isLocalModelUrl=plannerConfigured&&/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(String(aiStatus?.base_url||'').trim());
  const offlineNoticeHtml=!plannerConfigured
   ?`<div id="wizModelOfflineNotice" class="studio-wiz-notice is-offline-warn" role="alert">
    <div class="studio-wiz-notice-copy">
     <strong>⚠️ 当前未连接 AI 模型，可能导致生成效果有差异，推荐使用在线模型</strong>
     <p>未连接模型时仅使用本地内置样板拼装方向、地基与章纲，无法深度定制你的独特脑洞或自动续写长章正文。强烈推荐先连接在线大模型（如 DeepSeek、通义千问、Claude、GPT 等）以获得最佳创作效果！</p>
    </div>
    <div class="studio-wiz-notice-actions">
     <button type="button" class="primary-btn studio-wiz-connect-btn" data-wiz-open-settings>🔌 去连接在线模型</button>
    </div>
   </div>`
   :(isLocalModelUrl
    ?`<div id="wizModelOfflineNotice" class="studio-wiz-notice is-local-tip" role="status">
     <div class="studio-wiz-notice-copy">
      <strong>💡 当前连接的是本地模型，复杂长篇立项可能存在效果差异，推荐使用在线模型</strong>
      <p>如发现生成的方向、地基或章纲细节不够丰富，可随时切换在线大模型获得更稳定的长篇构思质量。</p>
     </div>
     <div class="studio-wiz-notice-actions">
      <button type="button" class="ghost-btn studio-wiz-connect-btn" data-wiz-open-settings>切换在线模型</button>
     </div>
    </div>`
    :'');

  if(skipMode){
   bodyHtml=`${offlineNoticeHtml}<section class="studio-v33-hero-card">
    <h4>⏭ 老手极速建书（跳过 AI 引导流程）</h4>
    <p class="modal-help">已有现成大纲？选好频道与题材、填个书名立刻进入纯净三栏创作台，单书立项宪章也会同步钉选入记忆中枢。</p>
    <div class="studio-wiz-two-col">
     <label class="studio-wiz-field"><span>作品书名</span><input id="wizSkipTitle" maxlength="100" value="${esc(title)}" placeholder="输入你的书名"></label>
     <div class="studio-wiz-group"><span class="studio-wiz-label">频道与题材</span>
      <div class="studio-wiz-pills">
       <button type="button" class="studio-tpl-pill" data-wiz-channel="male" aria-pressed="${activeChannel==='male'}">🔥 男频</button>
       <button type="button" class="studio-tpl-pill" data-wiz-channel="female" aria-pressed="${activeChannel==='female'}">🌸 女频</button>
       ${channelGenres.slice(0,5).map(g=>`<button type="button" class="studio-tpl-pill" data-wiz-genre="${esc(g.id)}" aria-pressed="${activeGenreMeta.id===g.id}">${esc(g.label)}</button>`).join('')}
      </div>
     </div>
    </div>
    <label class="studio-wiz-field"><span>一句话梗概（可选）</span><textarea id="wizSkipPremise" rows="3" maxlength="1500" placeholder="可留空，稍后再写…">${esc(s.hint)}</textarea></label>
    ${!authorHubActive&&!isExtend&&!isFreshProject()?`<div class="studio-wiz-target"><label><input type="radio" name="wizTarget" value="new" ${targetMode==='new'?'checked':''}> 新建一本独立新书</label><label><input type="radio" name="wizTarget" value="current" ${targetMode==='current'?'checked':''}> 应用到当前作品《${esc(state.project.title)}》</label></div>`:''}
   </section>
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=`<button type="button" class="ghost-btn" data-wiz-skip-toggle>← 返回四站引导</button>
    <button type="button" class="primary-btn" data-wiz-skip-go ${busyText?'disabled':''}>🚀 直接建书进入工作台</button>`;
  }else if(step==='idea'){
   const rawSeedPool=(Array.isArray(catalogData.seed_ideas)&&catalogData.seed_ideas.length)?catalogData.seed_ideas:FALLBACK_SEEDS;
   const channelSeeds=rawSeedPool.filter(sd=>(sd?.channel==='female'?'female':'male')===activeChannel);
   const effectiveSeedPool=channelSeeds.length?channelSeeds:FALLBACK_SEEDS.filter(sd=>sd.channel===activeChannel);
   const seedPool=[
    ...effectiveSeedPool.filter(sd=>sd.genre===activeGenreMeta.id&&(!s.platform||sd.platform===s.platform)),
    ...effectiveSeedPool.filter(sd=>sd.genre===activeGenreMeta.id&&s.platform&&sd.platform!==s.platform),
    ...effectiveSeedPool.filter(sd=>sd.genre!==activeGenreMeta.id&&(!s.platform||sd.platform===s.platform)),
    ...effectiveSeedPool.filter(sd=>sd.genre!==activeGenreMeta.id&&s.platform&&sd.platform!==s.platform)
   ];
   const visibleSeeds=[];
   for(let i=0;i<Math.min(3,seedPool.length);i++)visibleSeeds.push(seedPool[(seedOffset+i)%seedPool.length]);
   const activePlatMeta=MoyuStudioBookWizard.getPlatformMeta(s.platform);
   const platHintText=autoDetectedPlatformNote
    ||(activePlatMeta?`${activePlatMeta.icon} ${activePlatMeta.label}（只控制节奏与书名网感，绝不跨频乱塞套路）：${activePlatMeta.desc}`:'选定目标平台后，AI 会自动匹配对应书名长度、章节节奏与单章字数（留空默认起点长篇标准）。');
   const dirCardsHtml=directions.length?`<section class="studio-v33-dir-section">
    <div class="studio-wiz-sec-head"><h4>🧭 已严格按「${activeChannel==='female'?'女频':'男频'} · ${esc(activeGenreMeta.label)}${s.goldenFinger?` · ${esc(s.goldenFinger.slice(0,18))}`:''}」发散 3 套方向${directionModelUsed?` <small>（${esc(directionModelUsed)}）</small>`:''}</h4><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-regen ${busyText?'disabled':''}>↻ 换 3 个新方向</button></div>
    ${directionNotice?`<p class="studio-wiz-status">${esc(directionNotice)}</p>`:''}
    <div class="studio-v33-dir-grid">${directions.map((d,i)=>{
     const gfObj=typeof d.golden_finger==='object'&&d.golden_finger?d.golden_finger:{name:'金手指',mechanism:String(d.golden_finger||''),hard_cost:''};
     const heroObj=typeof d.protagonist==='object'&&d.protagonist?d.protagonist:{name:String(d.protagonist_name||d.protagonist||'主角')};
     const sc=Number(d.chief_editor_score||84);
     return `<article class="studio-v33-dir-card${selectedDirIdx===i?' is-selected':''}" data-wiz-pick="${i}" role="button" tabindex="0" aria-pressed="${selectedDirIdx===i}">
      <div class="studio-v33-dir-top"><span class="record-tag">${esc(d.tag||`方向 ${i+1}`)}</span><span class="studio-pitch-score ${sc>=85?'is-high':'is-mid'}">主编 ${sc} 分</span></div>
      <strong>${esc(d.suggested_title?`《${d.suggested_title}》`:(d.title||`方案 ${i+1}`))}</strong>
      <p class="studio-v33-dir-hook">${esc(d.high_concept||d.premise||'')}</p>
      <div class="studio-v33-dir-meta"><span>👤 ${esc(heroObj.name||'主角')}</span><span>⚡ ${esc((gfObj.name?`${gfObj.name}：`:'')+(gfObj.mechanism||'').slice(0,48))}</span></div>
     </article>`;
    }).join('')}</div>
   </section>`:'';
   const gfLibrary=getActiveGfLibrary(activeChannel);
   const validGfCat=(activeGfCat==='genre'||gfLibrary.some(c=>c.id===activeGfCat))?activeGfCat:'genre';
   const activeSubItems=(Array.isArray(activeGenreMeta.sub_genre_items)&&activeGenreMeta.sub_genre_items.length)
    ?activeGenreMeta.sub_genre_items
    :(activeGenreMeta.sub_genres||[]).map((name,idx)=>({name,heat_score:Math.max(86,96-idx),rec_score:Math.max(86,96-idx),composite_score:Math.max(86,96-idx),badge:'长青',is_live:false,reason:''}));
   const activeGfScoredList=validGfCat==='genre'
    ?((Array.isArray(activeGenreMeta.golden_finger_items)&&activeGenreMeta.golden_finger_items.length)
      ?[...activeGenreMeta.golden_finger_items]
      :(activeGenreMeta.golden_fingers||[]).map((name,idx)=>({name,heat_score:Math.max(86,96-idx),rec_score:Math.max(86,96-idx),composite_score:Math.max(86,96-idx),badge:'长青',is_live:false,reason:''})))
    :((gfLibrary.find(c=>c.id===validGfCat)?.scored_items)||(gfLibrary.find(c=>c.id===validGfCat)?.items||[]).map((name,idx)=>({name,heat_score:Math.max(86,96-idx),rec_score:Math.max(86,96-idx),composite_score:Math.max(86,96-idx),badge:'长青',is_live:false,reason:''})));
   if(validGfCat==='genre'&&!activeGfScoredList.some(x=>String(x.name||'').includes('无外挂')||String(x.name||'').includes('无系统'))){
    const tail=activeGfScoredList[activeGfScoredList.length-1];
    const h=Math.min(84,Number(tail?.heat_score||84));
    const r=Math.min(85,Number(tail?.rec_score||85));
    activeGfScoredList.push({name:'无外挂纯智斗',heat_score:h,rec_score:r,composite_score:Math.round((h*0.55+r*0.45)*100)/100,badge:'长青',is_live:false,reason:'零系统纯靠智商与博弈硬核破局'});
   }
   const renderScorePill=it=>{
    const h=Number(it?.heat_score||90),r=Number(it?.rec_score||90),live=Boolean(it?.is_live);
    return `<span class="studio-v46-score-pill${live?' is-live':(h>=97?' is-hot':'')}">${live?'🆕 ':''}🔥${h}·荐${r}</span>`;
   };
   const buildScoreTitle=it=>{
    const h=Number(it?.heat_score||90),r=Number(it?.rec_score||90),c=Number(it?.composite_score||Math.round((h*0.55+r*0.45)*100)/100);
    const parts=[`热度分 ${h}`,`推荐分 ${r}`,`综合 ${c}`,it?.badge?`评级：${it.badge}`:''].filter(Boolean).join(' · ');
    return it?.reason?`${parts}｜${it.reason}`:parts;
   };
   const gfSelectedParts=String(s.goldenFinger||'').split(/\s*\+\s*/).map(x=>x.trim()).filter(Boolean);
   const customSelectedTropes=s.tropes.filter(t=>!(activeGenreMeta.sub_genres||[]).includes(t));
   const activeRankPlatLabel=activePlatMeta?activePlatMeta.label:'番茄小说（默认热榜）';
   const liveRadarBannerText=trendRefreshNotice||(activeGenreMeta.trend_summary?`📡 最新风口研判${activeGenreMeta.trend_updated_at?`（${String(activeGenreMeta.trend_updated_at).slice(0,16).replace('T',' ')}）`:''}：${activeGenreMeta.trend_summary}`:'');
   const lockBarChips=[
    `<span class="studio-v46-lock-chip is-core">频道：${activeChannel==='female'?'女频言情':'男频连载'}</span>`,
    `<span class="studio-v46-lock-chip is-core">平台：${esc(activePlatMeta?activePlatMeta.label:'自动适配')}</span>`,
    `<span class="studio-v46-lock-chip is-core">题材：${esc(activeGenreMeta.label)}（🔥${activeGenreMeta.heat_score||95}·荐${activeGenreMeta.rec_score||95}）</span>`,
    s.tropes.length
     ?`<span class="studio-v46-lock-chip is-locked">🔒 流派死锁：${esc(s.tropes.join(' + '))}</span>`
     :`<span class="studio-v46-lock-chip is-open">流派：未单选（题材内 3 路发散）</span>`,
    s.goldenFinger
     ?`<span class="studio-v46-lock-chip is-locked">🔒 金手指死锁：${esc(s.goldenFinger)}</span>`
     :`<span class="studio-v46-lock-chip is-open">金手指：未单选（AI 按本题材深化）</span>`,
    s.archetype?`<span class="studio-v46-lock-chip is-locked">🔒 主角底色：${esc(s.archetype)}</span>`:''
   ].filter(Boolean).join('');
   bodyHtml=`${proHtml}
   ${offlineNoticeHtml}
   <section class="studio-v33-hero-card studio-v44-charter-desk">
    <div class="studio-v44-step-block studio-v44-step-top">
     <div class="studio-v44-chan-switch" role="group" aria-label="男频女频物理隔离切换">
      <button type="button" class="studio-v44-chan-card${activeChannel==='male'?' is-active is-male':''}" data-wiz-channel="male" aria-pressed="${activeChannel==='male'}">
       <strong>🔥 男频连载（${MoyuStudioBookWizard.getChannelGenres('male',getActiveMatrix()).length} 大类）</strong><small>诸天长生·影视穿越·历史年代·仙侠领主·高武怪谈（物理禁用心声/团宠/宅斗）</small>
      </button>
      <button type="button" class="studio-v44-chan-card${activeChannel==='female'?' is-active is-female':''}" data-wiz-channel="female" aria-pressed="${activeChannel==='female'}">
       <strong>🌸 女频言情（${MoyuStudioBookWizard.getChannelGenres('female',getActiveMatrix()).length} 大类）</strong><small>古言种田·现言职场·穿书年代·读心快穿·女强无限·星际（物理禁用种马/套话）</small>
      </button>
     </div>
     <div class="studio-v34-platform-bar">
      <div class="studio-v34-platform-row">
       <span class="studio-v33-mini-label">① 目标发书平台</span>
       <div class="studio-v34-platform-pills" role="group" aria-label="选择目标发书平台">${MoyuStudioBookWizard.PLATFORMS.map(pl=>`<button type="button" class="studio-v34-plat-pill${s.platform===pl.id?' is-active':''}" data-wiz-platform="${esc(pl.id)}" aria-pressed="${s.platform===pl.id}" title="${esc(pl.desc)}">${pl.icon} ${esc(pl.label)}</button>`).join('')}</div>
       <span id="wizPresetBadge" class="studio-v33-preset-pill" data-wiz-toggle-pro role="button" tabindex="0" title="点击展开商业提示词与人称规格">${esc(s.wordsPerChapter)}字/章 · ${esc(s.povLabel)} ▾</span>
      </div>
      <p id="wizPlatformAutoNote" class="studio-v34-plat-hint${autoDetectedPlatformNote?' is-detected':''}">${esc(platHintText)}</p>
     </div>
    </div>

    <div class="studio-v44-step-block">
     <div class="studio-v44-block-head">
      <div>
       <strong>② 锁定${activeChannel==='female'?'女频':'男频'}全品类题材与细分切口（共 ${channelGenres.length} 大类 · 已按「${esc(activeRankPlatLabel)}」🔥热度×⭐推荐降序）</strong>
       <span class="studio-v44-tagline">${esc(activeGenreMeta.label)}：${esc(activeGenreMeta.tagline)}</span>
      </div>
      <div class="studio-v46-block-tools">
       <button type="button" class="studio-tpl-pill studio-v46-refresh-btn${trendRefreshing?' is-loading':''}" data-wiz-refresh-trends ${trendRefreshing||busyText?'disabled':''} title="为当前「${esc(activeGenreMeta.label)}」实时拉取最新最热子流派与金手指，并按热度分与推荐分重新置顶排榜">${trendRefreshing?'⏳ 正在更新本类风口…':'🔄 实时更新本类最新风口'}</button>
      </div>
     </div>
     ${liveRadarBannerText?`<div class="studio-v46-trend-bar" id="wizTrendRadarBar" role="status">${esc(liveRadarBannerText)}</div>`:''}
     <div class="studio-wiz-pills studio-v44-genre-pills" role="group" aria-label="选择当前频道专属题材">${channelGenres.map(g=>`<button type="button" class="studio-tpl-pill studio-v44-genre-pill${activeGenreMeta.id===g.id?' is-active':''}" data-wiz-genre="${esc(g.id)}" data-heat-score="${g.heat_score||90}" data-rec-score="${g.rec_score||90}" data-composite-score="${g.composite_score||90}" aria-pressed="${activeGenreMeta.id===g.id}" title="${esc(`${g.tagline||''}｜${buildScoreTitle(g)}`)}"><span>${esc(g.label)}</span>${renderScorePill(g)}</button>`).join('')}</div>
     <div class="studio-v44-sub-stack">
      <div class="studio-v44-sub-row">
       <span class="studio-v33-mini-label">细分流派（越热越靠前 · 最多4项 · 已选 ${s.tropes.length}/4）</span>
       <div class="studio-wiz-pills">
        ${activeSubItems.map(it=>`<button type="button" class="studio-tpl-pill studio-v46-scored-pill${it.is_live?' is-live-item':''}" data-wiz-subgenre="${esc(it.name)}" data-heat-score="${it.heat_score}" data-rec-score="${it.rec_score}" data-composite-score="${it.composite_score}" aria-pressed="${s.tropes.includes(it.name)}" title="${esc(buildScoreTitle(it))}"><span>${esc(it.name)}</span>${renderScorePill(it)}</button>`).join('')}
        ${customSelectedTropes.map(ct=>`<button type="button" class="studio-tpl-pill studio-v45-custom-tag" data-wiz-subgenre="${esc(ct)}" aria-pressed="true" title="点击取消该自定义流派">✦ ${esc(ct)} ×</button>`).join('')}
       </div>
       <div class="studio-v45-custom-sub-bar">
        <input id="wizCustomSubgenre" maxlength="24" value="${esc(customSubgenreDraft)}" placeholder="+ 自定义细分切口（如：港综长生 / 九叔民国 / 凡人慢穿），回车添加">
        <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-add-subgenre>＋ 添加流派</button>
       </div>
      </div>
      <div class="studio-v44-sub-row">
       <span class="studio-v33-mini-label">主角与爽点底色</span>
       <div class="studio-wiz-pills">${channelTones.map(tn=>`<button type="button" class="studio-tpl-pill" data-wiz-tone="${esc(tn)}" aria-pressed="${s.archetype===tn}">${esc(tn)}</button>`).join('')}</div>
      </div>
     </div>
    </div>

    <div class="studio-v44-step-block">
     <div class="studio-v44-block-head">
      <strong>③ 选定「${esc(activeGenreMeta.label)}」核心金手指 / 跨题材外挂百宝箱（越热越靠前）</strong>
      <button type="button" class="studio-tpl-pill studio-v45-combo-btn${gfComboMode?' is-active':''}" data-wiz-gf-combo aria-pressed="${gfComboMode}" title="开启后可点选叠加 2 个外挂，例如：万界不老不死长生体 + 无主神自由穿梭时空珠">🔗 叠加双外挂${gfComboMode?'（已开启 · 可选2个）':''}</button>
     </div>
     <div class="studio-v45-gf-tabs" role="tablist" aria-label="金手指分类百宝箱">
      <button type="button" role="tab" class="studio-v45-gf-tab${validGfCat==='genre'?' is-active':''}" data-wiz-gf-cat="genre" aria-selected="${validGfCat==='genre'}">🔥 本题材精选（${(activeGenreMeta.golden_fingers||[]).length}）</button>
      ${gfLibrary.map(cat=>`<button type="button" role="tab" class="studio-v45-gf-tab${validGfCat===cat.id?' is-active':''}" data-wiz-gf-cat="${esc(cat.id)}" aria-selected="${validGfCat===cat.id}">${esc(cat.label)}</button>`).join('')}
     </div>
     <div class="studio-wiz-pills studio-v44-gf-pills" role="group" aria-label="选择核心金手指">${activeGfScoredList.map(it=>{
      const gf=it.name;
      const on=gfSelectedParts.includes(gf)||s.goldenFinger===gf;
      return `<button type="button" class="studio-tpl-pill studio-v44-gf-chip studio-v46-scored-pill${on?' is-active':''}${it.is_live?' is-live-item':''}" data-wiz-gf-chip="${esc(gf)}" data-heat-score="${it.heat_score}" data-rec-score="${it.rec_score}" data-composite-score="${it.composite_score}" aria-pressed="${on}" title="${esc(buildScoreTitle(it))}"><span>⚡ ${esc(gf)}</span>${renderScorePill(it)}</button>`;
     }).join('')}</div>
     <input id="wizGoldenFinger" class="studio-v44-gf-input" maxlength="220" value="${esc(s.goldenFinger)}" placeholder="点上方金手指快选（可切百宝箱任意跨界组合），或手写你的专属外挂（留空则由 AI 按「${esc(activeGenreMeta.label)}」为你设计 3 种正宗金手指）">
    </div>

    <div class="studio-v44-step-block studio-v44-step-seed">
     <div class="studio-v44-block-head">
      <strong>④ 补充一句脑洞或特殊要求 <small>（选填，留空也能直接按上面确诊方向生成 3 套方案）</small></strong>
      <label class="studio-v33-title-inline studio-v44-title-inline"><span>暂定书名</span><input id="wizBookTitle" maxlength="100" value="${esc(title)}" placeholder="${MoyuStudioBookWizard.isFastDopaminePlatform(s.platform)?'留空，AI按番茄公式起10-16字爆款名':'留空，由 AI 按本题材起高点击书名'}"></label>
     </div>
     <textarea id="wizHint" class="studio-v33-idea-input" rows="2" maxlength="3000" placeholder="${esc(activeGenreMeta.seed_placeholder||'补充任何特别想写的开局冲突、首副本或人物设定；留空可直接按上方确诊单发散！')}">${esc(s.hint)}</textarea>
     <div class="studio-v33-seeds-bar">
      <span class="studio-v33-seeds-label">本频道灵感参考：</span>
      ${visibleSeeds.map((sd,idx)=>`<button type="button" class="studio-v33-seed-chip" data-wiz-seed-pick="${idx}" title="${esc(sd.seed||'')}">✨ ${esc(sd.title_hint||String(sd.seed||'').slice(0,18))}</button>`).join('')}
      ${seedPool.length>3?'<button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-seed-shuffle>🎲 换一批</button>':''}
     </div>
    </div>
    <div id="wizConfirmLockBar" class="studio-v46-lock-bar" role="region" aria-label="发散锁定确认单">
     <div class="studio-v46-lock-head"><strong>🔒 散发防跑偏锁定单</strong><span>${(s.tropes.length||s.goldenFinger||s.archetype)?'已启用同核三切口死锁：全部 3 套方案严格沿你已选项展开，绝不私自换流派或换金手指！':'你选中流派或金手指后，将自动锁死全部 3 套发散方向不跑偏。'}</span></div>
     <div class="studio-v46-lock-chips">${lockBarChips}</div>
    </div>
    ${!authorHubActive&&!isExtend&&!isFreshProject()?`<div class="studio-wiz-target"><label><input type="radio" name="wizTarget" value="new" ${targetMode==='new'?'checked':''}> 新建一本独立新书（不影响当前作品）</label><label><input type="radio" name="wizTarget" value="current" ${targetMode==='current'?'checked':''}> 在当前作品《${esc(state.project.title)}》上重新立项</label></div>`:''}
   </section>
   ${dirCardsHtml}
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=directions.length
    ?`<button type="button" class="ghost-btn" data-wiz-close>取消</button><button type="button" class="ghost-btn" data-wiz-regen ${busyText?'disabled':''}>↻ 换 3 个方向</button><button type="button" class="primary-btn" data-wiz-to-foundation ${busyText?'disabled':''}>选定方向，拍板「${esc(activeGenreMeta.label)}」专属地基 →</button>`
    :`<button type="button" class="ghost-btn" data-wiz-close>取消</button><button type="button" class="ghost-btn" data-wiz-direct-foundation ${busyText?'disabled':''}>已有明确思路，直接生成专属地基 →</button><button type="button" class="primary-btn" data-wiz-gen-directions ${busyText?'disabled':''}>✨ 按确诊方向发散 3 套方案 →</button>`;
  }else if(step==='foundation'&&foundation){
   const gf=foundation.golden_finger||{name:'',mechanism:'',hard_cost:'',growth_path:''};
   const wv=foundation.worldview||{era_and_stage:'',core_rules:'',factions_and_conflict:'',narrative_iron_rules:''};
   const chars=Array.isArray(foundation.characters)?foundation.characters:[];
   const isFastPlat=MoyuStudioBookWizard.isFastDopaminePlatform(s.platform)||selectedPresetId==='fanqie-golden3-hook';
   const pillars=foundation.foundation_pillars||activeGenreMeta.foundation_pillars||{};
   const pEra=pillars.era_and_stage||{label:'① 核心舞台与开局小地图',placeholder:''};
   const pRules=pillars.core_rules||{label:'② 底层运转法则 / 力量边界',placeholder:''};
   const pFac=pillars.factions_and_conflict||{label:'③ 核心势力与利益断层',placeholder:''};
   const pIron=pillars.narrative_iron_rules||{label:'④ 本书叙事铁律',placeholder:''};
   bodyHtml=`${proHtml}
   ${offlineNoticeHtml}
   <div class="studio-v33-step-banner"><strong>🧱 第 2 站：${activeChannel==='female'?'女频':'男频'} · ${esc(activeGenreMeta.label)} 专属地基四柱${s.platformLabel?` × ${esc(s.platformLabel)}`:''}${foundationModelUsed?` · ${esc(foundationModelUsed)}`:''}</strong><span>地基栏目已按「${esc(activeGenreMeta.label)}」动态定制；金手指、四柱世界观与人物天生强绑定，锁死后再长总纲绝不跑偏、绝不串频。</span></div>
   <div class="studio-v33-top-meta">
    <label class="studio-wiz-field"><span>确定书名</span><input id="wizFoundTitle" maxlength="100" value="${esc(foundation.title||title)}"></label>
    <label class="studio-wiz-field"><span>一句话高概念钩子</span><input id="wizFoundHook" maxlength="300" value="${esc(foundation.one_line_hook||'')}"></label>
   </div>
   <div class="studio-v33-found-grid">
    <section class="studio-v33-card">
     <div class="studio-v33-card-head"><strong>${isFastPlat?'⚡ 核心金手指（趣味机制 · 零憋屈）':'⚡ 核心金手指（机制与限制）'}</strong><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-regen-part="golden_finger" ${busyText?'disabled':''}>↻ 重生金手指</button></div>
     <label class="studio-wiz-field"><span>金手指名称</span><input id="wizGfName" maxlength="60" value="${esc(gf.name||'')}"></label>
     <label class="studio-wiz-field"><span>核心机制与爽点</span><textarea id="wizGfMech" rows="2">${esc(gf.mechanism||'')}</textarea></label>
     <label class="studio-wiz-field"><span>${isFastPlat?'趣味触发条件 / 爽点阀门（零憋屈，禁折寿虐主）':'硬代价与限制（防崩盘锁）'}</span><textarea id="wizGfCost" rows="2">${esc(gf.hard_cost||'')}</textarea></label>
     <label class="studio-wiz-field"><span>成长升级路线</span><input id="wizGfGrowth" maxlength="300" value="${esc(gf.growth_path||'')}"></label>
    </section>
    <section class="studio-v33-card">
     <div class="studio-v33-card-head"><strong>🌍 ${esc(activeGenreMeta.label)} · 专属世界观四柱地基</strong><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-regen-part="worldview" ${busyText?'disabled':''}>↻ 重生世界观</button></div>
     <label class="studio-wiz-field"><span>${esc(pEra.label)}</span><textarea id="wizWvEra" rows="2" placeholder="${esc(pEra.placeholder||'')}">${esc(wv.era_and_stage||'')}</textarea></label>
     <label class="studio-wiz-field"><span>${esc(pRules.label)}</span><textarea id="wizWvRules" rows="2" placeholder="${esc(pRules.placeholder||'')}">${esc(wv.core_rules||'')}</textarea></label>
     <label class="studio-wiz-field"><span>${esc(pFac.label)}</span><textarea id="wizWvFactions" rows="2" placeholder="${esc(pFac.placeholder||'')}">${esc(wv.factions_and_conflict||'')}</textarea></label>
     <label class="studio-wiz-field"><span>${esc(pIron.label)}</span><input id="wizWvIron" maxlength="300" placeholder="${esc(pIron.placeholder||'')}" value="${esc(wv.narrative_iron_rules||'')}"></label>
    </section>
   </div>
   <section class="studio-v33-card studio-v33-chars-card">
    <div class="studio-v33-card-head"><strong>👤 核心人物组（${chars.length} 位）</strong><div class="studio-wiz-sec-tools"><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-add-char>＋ 加一位人物</button><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-regen-part="characters" ${busyText?'disabled':''}>↻ 重生人物</button></div></div>
    <div class="studio-v33-char-list">${chars.map((ch,idx)=>`<div class="studio-v33-char-row" data-found-char-idx="${idx}">
     <div class="studio-v33-char-top"><input class="studio-v33-char-role" data-char-f="role" value="${esc(ch.role||'人物')}" placeholder="定位"><input class="studio-v33-char-name" data-char-f="name" value="${esc(ch.name||'')}" placeholder="姓名"><input class="studio-v33-char-id" data-char-f="identity" value="${esc(ch.identity||'')}" placeholder="开局身份与处境">${chars.length>1?`<button type="button" class="icon-btn studio-v33-char-del" data-wiz-del-char="${idx}" title="移除该人物">×</button>`:''}</div>
     <div class="studio-v33-char-sub"><input data-char-f="desire" value="${esc(ch.desire||'')}" placeholder="核心欲望与动机"><input data-char-f="flaw" value="${esc(ch.flaw||'')}" placeholder="弱点 / 执念 / 可被反制的破绽"></div>
    </div>`).join('')}</div>
   </section>
   <div class="studio-bible-refine-bar"><input id="wizFoundRefine" maxlength="400" value="${esc(foundationRefine)}" placeholder="${isFastPlat?'还想微调地基？输入一句要求（如：触发条件改成让反派破防就能抽奖、开局再爽一点），点右侧整体微调':'还想微调地基？输入一句要求（如：强化主角前期危机感与对手博弈），点右侧整体微调'}"><button type="button" class="ghost-btn" data-wiz-regen-part="all" ${busyText?'disabled':''}>↻ 按意见微调地基</button></div>
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=`<button type="button" class="ghost-btn" data-wiz-jump="idea" ${busyText?'disabled':''}>← 回第 1 站</button><button type="button" class="primary-btn" data-wiz-to-outline ${busyText?'disabled':''}>🔒 锁定地基，生成总纲与首卷大纲 →</button>`;
  }else if(step==='outline'&&outlineData){
   const vol=outlineData.volume||{title:'第 1 卷',summary:'',climax_goal:'',beats:[]};
   const beats=Array.isArray(vol.beats)?vol.beats:[];
   const threads=Array.isArray(outlineData.plot_threads)?outlineData.plot_threads:[];
   bodyHtml=`${proHtml}
   ${offlineNoticeHtml}
   <div class="studio-v33-step-banner"><strong>🗺️ 第 3 站：总纲与首卷节奏骨架${outlineModelUsed?` · ${esc(outlineModelUsed)}`:''}</strong><span>先看清全书大方向和第 1 卷怎么收尾，不必一口气铺几百章假大空大纲。</span></div>
   <div class="studio-v33-found-grid">
    <section class="studio-v33-card">
     <div class="studio-v33-card-head"><strong>🎯 全书核心总纲</strong></div>
     <label class="studio-wiz-field"><span>全书主线梗概</span><textarea id="wizOutlineSynopsis" rows="4">${esc(outlineData.master_synopsis||'')}</textarea></label>
     <label class="studio-wiz-field"><span>核心商业爽点与期待感</span><input id="wizOutlineSelling" maxlength="400" value="${esc(outlineData.core_selling_point||'')}"></label>
     <label class="studio-wiz-field"><span>全书分卷升级路线</span><textarea id="wizOutlineRoadmap" rows="2">${esc(outlineData.volume_roadmap||'')}</textarea></label>
    </section>
    <section class="studio-v33-card">
     <div class="studio-v33-card-head"><strong>📑 首卷大纲与卷末高潮</strong></div>
     <label class="studio-wiz-field"><span>本卷名称</span><input id="wizOutlineVolTitle" maxlength="100" value="${esc(vol.title||'')}"></label>
     <label class="studio-wiz-field"><span>本卷主线推进</span><textarea id="wizOutlineVolSummary" rows="3">${esc(vol.summary||'')}</textarea></label>
     <label class="studio-wiz-field"><span>卷末大高潮与反转</span><textarea id="wizOutlineVolClimax" rows="2">${esc(vol.climax_goal||'')}</textarea></label>
    </section>
   </div>
   <section class="studio-v33-card">
    <div class="studio-v33-card-head"><strong>🥁 本卷四幕节奏节拍</strong></div>
    <div class="studio-v33-beats-grid">${beats.map((b,idx)=>`<div class="studio-v33-beat-item" data-outline-beat-idx="${idx}"><input data-beat-f="stage" value="${esc(b.stage||`阶段 ${idx+1}`)}"><textarea data-beat-f="goal" rows="2">${esc(b.goal||'')}</textarea></div>`).join('')}</div>
   </section>
   <section class="studio-v33-card">
    <div class="studio-v33-card-head"><strong>🚩 预埋长线伏笔（勾选后自动写入「情节与伏笔」）</strong></div>
    <div class="studio-v33-thread-list">${threads.map((th,idx)=>`<div class="studio-v33-thread-row" data-outline-thread-idx="${idx}"><input type="checkbox" data-wiz-thread-check="${idx}" ${checkedThreadIndices.has(idx)?'checked':''}><input class="studio-v33-thread-title" data-thread-f="title" value="${esc(th.title||'')}"><input class="studio-v33-thread-text" data-thread-f="text" value="${esc(th.text||'')}"></div>`).join('')}</div>
   </section>
   <div class="studio-bible-refine-bar"><input id="wizOutlineRefine" maxlength="400" value="${esc(outlineRefine)}" placeholder="对总纲或卷末高潮有新想法？写一句调整意见，点右侧重修"><button type="button" class="ghost-btn" data-wiz-regen-outline ${busyText?'disabled':''}>↻ 微调总纲与首卷</button></div>
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=`<button type="button" class="ghost-btn" data-wiz-jump="foundation" ${busyText?'disabled':''}>← 回第 2 站改地基</button>
    <div class="studio-v33-count-pick"><span>开局章纲：</span>${[3,5].map(n=>`<button type="button" class="studio-tpl-pill" data-wiz-count="${n}" aria-pressed="${openingCount===n}">${n} 章</button>`).join('')}</div>
    <button type="button" class="primary-btn" data-wiz-to-chapters ${busyText?'disabled':''}>🔒 锁定总纲，生成黄金前 ${openingCount} 章章纲 →</button>`;
  }else if(step==='chapters'){
   bodyHtml=`${proHtml}
   ${offlineNoticeHtml}
   <div class="studio-v33-step-banner is-ready"><strong>📖 第 4 站：黄金前 ${openingChapters.length} 章可执行章纲${chaptersModelUsed?` · ${esc(chaptersModelUsed)}`:''}</strong><span>远粗近细：先打磨好黄金开局立刻开写，后续在工作台左侧「大纲」点一下即可顺着最新正文续出下几章！</span></div>
   <div class="studio-v33-ch-list">${openingChapters.map((ch,idx)=>`<article class="studio-v33-ch-card" data-wiz-ch-idx="${idx}">
    <div class="studio-v33-ch-head"><input class="studio-v33-ch-title" data-ch-f="title" value="${esc(ch.title||`第 ${idx+1} 章`)}"><input class="studio-v33-ch-pov" data-ch-f="pov" value="${esc(ch.pov||'')}" placeholder="视角"></div>
    <label class="studio-wiz-field"><span>📌 本章核心冲突与目标</span><textarea data-ch-f="goal" rows="2">${esc(ch.goal||'')}</textarea></label>
    <div class="studio-wiz-two-col"><label class="studio-wiz-field"><span>🔥 爽点 / 压迫节拍</span><input data-ch-f="conflict_beat" value="${esc(ch.conflict_beat||'')}"></label><label class="studio-wiz-field"><span>🪝 章末断章钩子</span><input data-ch-f="hook" value="${esc(ch.hook||'')}"></label></div>
    ${Array.isArray(ch.scenes)&&ch.scenes.length?`<details class="studio-v33-scenes-drawer"><summary>🎬 查看/微调本章 ${ch.scenes.length} 个分场施工点</summary><div class="studio-v33-scenes-list">${ch.scenes.map((sc,si)=>`<div class="studio-v33-scene-row" data-wiz-sc-idx="${si}"><input data-sc-f="title" value="${esc(sc.title||`场景 ${si+1}`)}" placeholder="场景名"><input data-sc-f="location" value="${esc(sc.location||'')}" placeholder="地点"><input data-sc-f="goal" value="${esc(sc.goal||'')}" placeholder="本场推进目标"></div>`).join('')}</div></details>`:''}
   </article>`).join('')}</div>
   <div class="studio-bible-refine-bar"><input id="wizChapRefine" maxlength="400" value="${esc(chaptersRefine)}" placeholder="想把第 1 章开头写得更炸、或调整某章反转？输入一句意见点右侧重做"><button type="button" class="ghost-btn" data-wiz-regen-chapters ${busyText?'disabled':''}>↻ 重做开局章纲</button></div>
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=`<button type="button" class="ghost-btn" data-wiz-jump="outline" ${busyText?'disabled':''}>← 回第 3 站改总纲</button><button type="button" class="primary-btn" data-wiz-finalize ${busyText?'disabled':''}>🚀 锁定设定，进入工作台开写第 1 章</button>`;
  }

  ensureWizardShell();
  const sameStep=lastRenderedStep===(skipMode?'skip':step);
  const prevBodyScroll=sameStep&&shellBodyEl?shellBodyEl.scrollTop:0;
  const anchor=sameStep?pendingAnchor:null;pendingAnchor=null;
  const proBtn=wrap.querySelector('[data-wiz-toggle-pro]');if(proBtn)proBtn.setAttribute('aria-expanded',String(proPanelOpen));
  const skipBtn=wrap.querySelector('[data-wiz-skip-toggle]');if(skipBtn)skipBtn.textContent=skipMode?'← 返回四站引导':'⏭ 跳过引导';
  const headModelPill=wrap.querySelector('#wizHeadModelPill');
  if(headModelPill){
   headModelPill.classList.toggle('is-unconnected',!plannerConfigured);
   headModelPill.classList.toggle('is-connected',plannerConfigured);
   if(plannerConfigured){
    const mName=String(catalogData.planner_model?.name||catalogData.planner_model?.model||aiStatus?.model||'在线模型').trim().slice(0,22);
    headModelPill.textContent=`🟢 已连模型：${mName}`;
    headModelPill.title='点击查看或切换当前 AI 模型连接';
   }else{
    headModelPill.textContent='⚠️ 未连接模型 · 推荐在线模型';
    headModelPill.title='当前未连接 AI 模型，可能导致生成效果有差异，点击立即去连接在线模型';
   }
  }
  if(shellStepperEl)shellStepperEl.innerHTML=stepperItemsHtml;
  if(shellBodyEl)shellBodyEl.innerHTML=bodyHtml;
  if(shellActionsEl)shellActionsEl.innerHTML=actionsHtml;
  if(shellBodyEl){
   if(sameStep){
    shellBodyEl.scrollTop=prevBodyScroll;
    if(anchor&&Math.abs(prevBodyScroll-anchor.scrollAtCapture)<=2){
     const matched=Array.from(shellBodyEl.querySelectorAll(`[${anchor.attr}]`)).find(n=>(n.getAttribute(anchor.attr)??'')===anchor.val);
     if(matched){const d=matched.getBoundingClientRect().top-shellBodyEl.getBoundingClientRect().top-anchor.relTop;if(Math.abs(d)>1)shellBodyEl.scrollTop=Math.max(0,prevBodyScroll+d)}
    }
   }else shellBodyEl.scrollTop=0;
  }
  lastRenderedStep=skipMode?'skip':step;

  wrap.querySelectorAll('[data-wiz-close]').forEach(btn=>btn.onclick=closeWizard);
  wrap.querySelectorAll('[data-wiz-toggle-pro]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();proPanelOpen=!proPanelOpen;renderWizard()});
  wrap.querySelectorAll('[data-wiz-skip-toggle]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();skipMode=!skipMode;errorText='';renderWizard()});
  wrap.querySelector('[data-wiz-skip-go]')?.addEventListener('click',quickSkipAndCreate);
  wrap.querySelectorAll('[data-wiz-open-settings]').forEach(btn=>btn.onclick=()=>{const fromHub=authorHubActive;closeWizard();if(fromHub)authorOpenHubConnections();else authorOpenWorkspaceSettings()});
  wrap.querySelectorAll('[data-wiz-jump]').forEach(el=>{const go=()=>{syncCurrentStepInputs();errorText='';step=el.dataset.wizJump;renderWizard()};el.onclick=go;el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();go()}}});
  wrap.querySelectorAll('[data-wiz-preset]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();applyPresetSelection(btn.dataset.wizPreset,{forceOverwrite:true});promptSaveNotice='';renderWizard()});
  wrap.querySelectorAll('[data-wiz-ptab]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();promptTab=btn.dataset.wizPtab;renderWizard()});
  wrap.querySelector('#wizSysPrompt')?.addEventListener('input',e=>{promptDraft.system_prompt=e.target.value;promptsDirty=true});
  wrap.querySelector('#wizDirPrompt')?.addEventListener('input',e=>{promptDraft.directions_prompt=e.target.value;promptsDirty=true});
  wrap.querySelector('#wizBiblePrompt')?.addEventListener('input',e=>{promptDraft.bible_prompt=e.target.value;promptsDirty=true});
  wrap.querySelector('#wizAutoApplySuite')?.addEventListener('change',e=>{autoApplyMasterSuite=e.target.checked});
  wrap.querySelectorAll('[data-wiz-craft-chip]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();const chip=(catalogData.craft_chips||[]).find(c=>c.id===btn.dataset.wizCraftChip);if(!chip)return;
   const key=promptTab==='directions'?'directions_prompt':promptTab==='bible'?'bible_prompt':'system_prompt';
   if(promptDraft[key].includes(chip.snippet))return toast('这条技法积木已在提示词中');
   promptDraft[key]=(promptDraft[key].trim()?promptDraft[key].trim()+'\n':'')+chip.snippet;promptsDirty=true;renderWizard();toast(`已加入技法「${chip.label}」`);
  });
  wrap.querySelector('[data-wiz-reset-prompt]')?.addEventListener('click',async()=>{
   const p=getPresetById(selectedPresetId);if(p){promptDraft={system_prompt:String(p.system_prompt||''),directions_prompt:String(p.directions_prompt||''),bible_prompt:String(p.bible_prompt||'')};promptsDirty=false}
   if(backendOnline&&location.protocol!=='file:'){await authorJSON('/api/studio/conception/save-prompt',{method:'POST',body:JSON.stringify({reset:true})}).catch(()=>{});authorConceptionCatalogCache=null}
   promptSaveNotice='已恢复为当前预设默认提示词。';renderWizard();
  });
  wrap.querySelector('[data-wiz-save-prompt]')?.addEventListener('click',async()=>{
   syncCurrentStepInputs();if(!backendOnline||location.protocol==='file:')return toast('离线模式无法永久保存');
   try{await authorJSON('/api/studio/conception/save-prompt',{method:'POST',body:JSON.stringify(promptDraft)});authorConceptionCatalogCache=null;promptSaveNotice='已保存为我的默认开书提示词！';renderWizard()}
   catch(err){errorText=err.message||'保存失败';renderWizard()}
  });
  wrap.querySelectorAll('[data-wiz-platform]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const pid=btn.dataset.wizPlatform||'';
   applyPlatformSelection(spec.platform===pid?'':pid,{manual:true,refreshPreset:true});
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-channel]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const prevGenreMeta=getActiveGenreMeta(spec);
   const prevLibItems=getActiveGfLibrary(getActiveChannel(spec)).flatMap(c=>c.items||[]);
   const nextChan=btn.dataset.wizChannel==='female'?'female':'male';
   if(nextChan!==getActiveChannel(spec)){
    spec.channel=nextChan;
    const nextGenreMeta=MoyuStudioBookWizard.getGenreCharter(spec.genre,nextChan,getActiveMatrix());
    spec.genre=nextGenreMeta.id;
    spec.tropes=[];
    const curParts=String(spec.goldenFinger||'').split(/\s*\+\s*/).map(x=>x.trim()).filter(Boolean);
    const knownPrev=new Set([...(prevGenreMeta.golden_fingers||[]),...prevLibItems,'无外挂纯智斗']);
    if(!spec.goldenFinger||(curParts.length&&curParts.every(p=>knownPrev.has(p)))){
     spec.goldenFinger='';
    }
    const nextTones=MoyuStudioBookWizard.CHANNEL_TONES[nextChan]||[];
    if(spec.archetype&&!nextTones.includes(spec.archetype))spec.archetype='';
    activeGfCat='genre';
    directions=[];
    seedOffset=0;
   }
   syncPresetToSpecIfAuto();
   renderWizard();
  });
  wrap.querySelector('#wizGoldenFinger')?.addEventListener('input',e=>{
   spec.goldenFinger=e.target.value.trim().slice(0,220);
   const parts=spec.goldenFinger.split(/\s*\+\s*/).map(x=>x.trim()).filter(Boolean);
   wrap.querySelectorAll('[data-wiz-gf-chip]').forEach(b=>{
    const on=parts.includes(b.dataset.wizGfChip)||b.dataset.wizGfChip===spec.goldenFinger;
    b.classList.toggle('is-active',on);
    b.setAttribute('aria-pressed',String(on));
   });
   const lockChipsEl=wrap.querySelector('#wizConfirmLockBar .studio-v46-lock-chips');
   if(lockChipsEl){
    const gfChip=Array.from(lockChipsEl.children).find(el=>el.textContent.includes('金手指'));
    if(gfChip){
     gfChip.className=`studio-v46-lock-chip ${spec.goldenFinger?'is-locked':'is-open'}`;
     gfChip.textContent=spec.goldenFinger?`🔒 金手指死锁：${spec.goldenFinger}`:'金手指：未单选（AI 按本题材深化）';
    }
   }
  });
  wrap.querySelector('[data-wiz-refresh-trends]')?.addEventListener('click',runRefreshTrends);
  const addCustomSubgenre=()=>{
   syncCurrentStepInputs();
   const v=String(customSubgenreDraft||'').trim().slice(0,24);
   if(!v)return;
   if(!spec.tropes.includes(v)){
    spec.tropes=spec.tropes.length<4?[...spec.tropes,v]:[...spec.tropes.slice(1),v];
   }
   customSubgenreDraft='';
   renderWizard();
  };
  wrap.querySelector('[data-wiz-add-subgenre]')?.addEventListener('click',addCustomSubgenre);
  wrap.querySelector('#wizCustomSubgenre')?.addEventListener('keydown',e=>{
   if(e.key==='Enter'){e.preventDefault();addCustomSubgenre()}
  });
  wrap.querySelectorAll('[data-wiz-gf-cat]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   activeGfCat=btn.dataset.wizGfCat||'genre';
   renderWizard();
  });
  wrap.querySelector('[data-wiz-gf-combo]')?.addEventListener('click',()=>{
   syncCurrentStepInputs();
   gfComboMode=!gfComboMode;
   renderWizard();
  });
  wrap.querySelector('#wizHint')?.addEventListener('input',e=>{
   spec.hint=e.target.value;
   if(platformManuallyPicked)return;
   const detected=MoyuStudioBookWizard.detectPlatformFromText(spec.hint);
   if(detected&&detected!==spec.platform){
    applyPlatformSelection(detected,{manual:false,refreshPreset:true});
    wrap.querySelectorAll('[data-wiz-platform]').forEach(b=>{
     const on=b.dataset.wizPlatform===spec.platform;
     b.classList.toggle('is-active',on);
     b.setAttribute('aria-pressed',String(on));
    });
    const noteEl=wrap.querySelector('#wizPlatformAutoNote');
    if(noteEl){noteEl.textContent=autoDetectedPlatformNote;noteEl.classList.add('is-detected')}
    const badgeEl=wrap.querySelector('#wizPresetBadge');
    if(badgeEl){
     const curS=currentSpec();
     badgeEl.textContent=`${curS.wordsPerChapter}字/章 · ${curS.povLabel} ▾`;
    }
    const titleInput=wrap.querySelector('#wizBookTitle');
    if(titleInput&&MoyuStudioBookWizard.isFastDopaminePlatform(spec.platform)){
     titleInput.placeholder='留空，AI按番茄公式起10-16字爆款名';
    }
   }
  });
  wrap.querySelectorAll('[data-wiz-genre]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const prevMeta=getActiveGenreMeta(spec);
   const nextG=btn.dataset.wizGenre||'';
   if(nextG&&nextG!==spec.genre){
    spec.genre=nextG;
    spec.tropes=spec.tropes.filter(t=>!(prevMeta.sub_genres||[]).includes(t));
    if((prevMeta.golden_fingers||[]).includes(spec.goldenFinger))spec.goldenFinger='';
    activeGfCat='genre';
    trendRefreshNotice='';
    directions=[];
    seedOffset=0;
   }
   syncPresetToSpecIfAuto();
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-subgenre]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const v=btn.dataset.wizSubgenre;
   if(!v)return;
   spec.tropes=spec.tropes.includes(v)?spec.tropes.filter(x=>x!==v):(spec.tropes.length<4?[...spec.tropes,v]:[...spec.tropes.slice(1),v]);
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-tone]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const v=btn.dataset.wizTone||'';
   spec.archetype=spec.archetype===v?'':v;
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-gf-chip]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const v=btn.dataset.wizGfChip||'';
   if(!v)return;
   if(gfComboMode){
    const parts=String(spec.goldenFinger||'').split(/\s*\+\s*/).map(x=>x.trim()).filter(Boolean);
    if(parts.includes(v)){
     spec.goldenFinger=parts.filter(x=>x!==v).join(' + ');
    }else if(parts.length>=2){
     spec.goldenFinger=[parts[1],v].join(' + ');
    }else{
     spec.goldenFinger=[...parts,v].join(' + ');
    }
   }else{
    spec.goldenFinger=spec.goldenFinger===v?'':v;
   }
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-pov]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();spec.pov=btn.dataset.wizPov;renderWizard()});
  wrap.querySelectorAll('[data-wiz-wpc]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();wpcManuallyPicked=true;spec.wordsPerChapter=Number(btn.dataset.wizWpc)||3000;renderWizard()});
  wrap.querySelectorAll('[data-wiz-trope]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();const v=btn.dataset.wizTrope;spec.tropes=spec.tropes.includes(v)?spec.tropes.filter(x=>x!==v):(spec.tropes.length<4?[...spec.tropes,v]:spec.tropes);syncPresetToSpecIfAuto();renderWizard()});
  wrap.querySelectorAll('[name="wizTarget"]').forEach(r=>r.onchange=()=>{if(r.checked)targetMode=r.value});
  wrap.querySelector('[data-wiz-seed-shuffle]')?.addEventListener('click',()=>{syncCurrentStepInputs();seedOffset+=3;renderWizard()});
  wrap.querySelectorAll('[data-wiz-seed-pick]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const curChan=getActiveChannel(spec);
   const rawPool=(Array.isArray(catalogData.seed_ideas)&&catalogData.seed_ideas.length)?catalogData.seed_ideas:FALLBACK_SEEDS;
   const chSeeds=rawPool.filter(sd=>(sd?.channel==='female'?'female':'male')===curChan);
   const effPool=chSeeds.length?chSeeds:FALLBACK_SEEDS.filter(sd=>sd.channel===curChan);
   const curMeta=getActiveGenreMeta(spec);
   const ordered=[
    ...effPool.filter(sd=>sd.genre===curMeta.id&&(!spec.platform||sd.platform===spec.platform)),
    ...effPool.filter(sd=>sd.genre===curMeta.id&&spec.platform&&sd.platform!==spec.platform),
    ...effPool.filter(sd=>sd.genre!==curMeta.id&&(!spec.platform||sd.platform===spec.platform)),
    ...effPool.filter(sd=>sd.genre!==curMeta.id&&spec.platform&&sd.platform!==spec.platform)
   ];
   const sd=ordered[(seedOffset+Number(btn.dataset.wizSeedPick||0))%ordered.length];
   if(!sd)return;
   spec.hint=sd.seed||'';
   if(sd.genre){
    const matchedG=MoyuStudioBookWizard.getGenreCharter(sd.genre,curChan,getActiveMatrix());
    spec.genre=matchedG.id;
   }
   if(Array.isArray(sd.tropes)&&sd.tropes.length)spec.tropes=sd.tropes.slice(0,4);
   if(sd.golden_finger)spec.goldenFinger=sd.golden_finger;
   if(sd.platform&&!(curChan==='male'&&sd.platform==='jinjiang'))applyPlatformSelection(sd.platform,{manual:true,refreshPreset:true});
   else syncPresetToSpecIfAuto();
   renderWizard();
  });
  wrap.querySelector('[data-wiz-gen-directions]')?.addEventListener('click',()=>runDirections());
  wrap.querySelector('[data-wiz-regen]')?.addEventListener('click',()=>runDirections({extraAngle:'请彻底换三个全新的脑洞切入角与主角人设'}));
  wrap.querySelectorAll('[data-wiz-pick]').forEach(card=>{const pick=()=>{selectedDirIdx=Number(card.dataset.wizPick);renderWizard()};card.onclick=pick;card.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pick()}}});
  wrap.querySelector('[data-wiz-direct-foundation]')?.addEventListener('click',()=>runFoundation({focusPart:'all',useDirection:false}));
  wrap.querySelector('[data-wiz-to-foundation]')?.addEventListener('click',()=>runFoundation({focusPart:'all',useDirection:true}));
  wrap.querySelectorAll('[data-wiz-regen-part]').forEach(btn=>btn.onclick=()=>runFoundation({focusPart:btn.dataset.wizRegenPart||'all',useDirection:directions.length>0}));
  wrap.querySelector('[data-wiz-add-char]')?.addEventListener('click',()=>{syncCurrentStepInputs();if(!foundation.characters)foundation.characters=[];if(foundation.characters.length>=6)return toast('最多添加 6 位核心人物');foundation.characters.push({role:'关键角色',name:'',identity:'',desire:'',flaw:''});renderWizard()});
  wrap.querySelectorAll('[data-wiz-del-char]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();const i=Number(btn.dataset.wizDelChar);if(foundation.characters&&foundation.characters.length>1){foundation.characters.splice(i,1);renderWizard()}});
  wrap.querySelector('[data-wiz-to-outline]')?.addEventListener('click',runOutline);
  wrap.querySelectorAll('[data-wiz-thread-check]').forEach(cb=>cb.onchange=()=>{const i=Number(cb.dataset.wizThreadCheck);if(cb.checked)checkedThreadIndices.add(i);else checkedThreadIndices.delete(i)});
  wrap.querySelectorAll('[data-wiz-count]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();openingCount=Number(btn.dataset.wizCount)||3;renderWizard()});
  wrap.querySelector('[data-wiz-regen-outline]')?.addEventListener('click',runOutline);
  wrap.querySelector('[data-wiz-to-chapters]')?.addEventListener('click',()=>runOpeningChapters(openingCount));
  wrap.querySelector('[data-wiz-regen-chapters]')?.addEventListener('click',()=>runOpeningChapters(openingCount));
  wrap.querySelector('[data-wiz-finalize]')?.addEventListener('click',finalizeFourStationBook);
 }

 let offlineToastShown=false;
 const maybeNotifyOfflineModel=(catObj)=>{
  if(offlineToastShown||!alive())return;
  const connected=Boolean(authorAIModelConfigured()||catObj?.planner_model?.configured);
  if(!connected){
   offlineToastShown=true;
   toast('⚠️ 当前未连接 AI 模型，可能导致生成效果有差异，推荐使用在线模型！');
  }
 };
 document.body.append(wrap);renderWizard();
 if(aiStatus&&!authorAIModelConfigured()&&!catalogData?.planner_model?.configured){
  maybeNotifyOfflineModel(catalogData);
 }
 Promise.all([
  typeof loadAIStatus==='function'?loadAIStatus().catch(()=>null):Promise.resolve(null),
  authorFetchConceptionCatalog(true,spec.platform||'fanqie')
 ]).then(([,cat])=>{
  if(!alive())return;
  if(cat){
   catalogData=cat;catalogRev++;const p=getPresetById(selectedPresetId);
   const useSaved=!spec.platform&&cat.saved_prompts;
   if(!promptsDirty&&p)promptDraft={
    system_prompt:String((useSaved&&cat.saved_prompts.system_prompt)||p.system_prompt||''),
    directions_prompt:String((useSaved&&cat.saved_prompts.directions_prompt)||p.directions_prompt||''),
    bible_prompt:String((useSaved&&cat.saved_prompts.bible_prompt)||p.bible_prompt||'')
   };
  }
  maybeNotifyOfflineModel(cat||catalogData);
  if(step==='idea'&&!busyText&&!directions.length)renderWizard();
 }).catch(()=>{});
}

document.addEventListener('click',event=>{
 const launch=event.target?.closest?.('[data-studio-book-wizard]');
 if(!launch)return;
 event.preventDefault();
 authorOpenBookWizard({mode:launch.dataset.studioBookWizard==='extend'?'extend':'new'});
});

function authorOpenRollingOutlineModal(){
 authorRollingOutlineClose?.();
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const vols=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const savedSpec=MoyuStudioBookWizard.loadBookSpec(requestedProject);
 const savedProf=authorProjectProfile(requestedProject);
 const rollPlatformId=savedSpec?.platform||savedProf?.platform||'';
 const rollPlatMeta=MoyuStudioBookWizard.getPlatformMeta(rollPlatformId);
 const rollPresetId=savedProf?.preset_id||savedSpec?.presetId||(rollPlatMeta?.defaultPreset||'');
 let selectedVolId=vols.length?String(vols[vols.length-1].id||''):'';
 let count=3;
 let hint='';
 let generated=[];
 let modelUsed='';
 let busyText='';
 let errorText='';
 const alive=()=>wrap.isConnected;
 const onEsc=e=>{if(e.key==='Escape'&&!busyText)close()};
 const close=()=>{document.removeEventListener('keydown',onEsc);if(authorRollingOutlineClose===close)authorRollingOutlineClose=null;wrap.remove()};
 authorRollingOutlineClose=close;
 document.addEventListener('keydown',onEsc);

 function syncDom(){
  const hEl=wrap.querySelector('#studioRollHint');if(hEl)hint=hEl.value;
  const vEl=wrap.querySelector('#studioRollVol');if(vEl)selectedVolId=vEl.value;
  wrap.querySelectorAll('[data-roll-ch-idx]').forEach(card=>{
   const ch=generated[Number(card.dataset.rollChIdx)];if(!ch)return;
   for(const f of ['title','pov','goal','conflict_beat','hook']){
    const el=card.querySelector(`[data-rc-f="${f}"]`);if(el)ch[f]=el.value;
   }
  });
 }

 async function runGenerate(){
  if(busyText)return;
  syncDom();errorText='';
  busyText='正在准备顺延生成后续章纲…';renderModal();
  if(backendOnline&&typeof syncBackend==='function'){
   const savedOk=await syncBackend().catch(()=>false);
   if(!alive())return;
   if(!savedOk){busyText='';errorText='请先保存当前正文草稿后再顺延生成后续章纲';renderModal();return}
  }
  if(backendOnline&&!authorAIModelConfigured()&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive())return;
  busyText=authorAIModelConfigured()?`AI 正在读取最新正文尾段与设定，滚动顺延生成下 ${count} 章章纲…`:`正在按当前大纲与最新章节滚动生成下 ${count} 章章纲（离线预演）…`;
  renderModal();
  try{
   const res=await authorJSON('/api/studio/conception/chapters',{
    method:'POST',
    body:JSON.stringify({
     mode:'rolling',count,volume_id:selectedVolId,refinement_note:hint,
     spec:savedSpec||{
      platform:rollPlatformId,
      channel:savedProf?.channel||'',
      genre:state.project?.genre||'',
      tropes:Array.isArray(savedProf?.tags)?savedProf.tags:[]
     },
     preset_id:rollPresetId,
     force_offline:!authorAIModelConfigured()
    })
   });
   if(!alive())return;
   generated=Array.isArray(res.chapters)?res.chapters:[];
   if(res.volume_id)selectedVolId=res.volume_id;
   modelUsed=res.model_used||'';
   busyText='';renderModal();
  }catch(err){if(alive()){busyText='';errorText=err.message;renderModal()}}
 }

 async function applyGenerated(){
  if(busyText)return;
  syncDom();
  if(!generated.length)return;
  if(!backendOnline)return toast('请先连接本机服务后再写入大纲');
  errorText='';busyText='正在把新章纲追加进大纲并同步章节目录…';renderModal();
  try{
   const owner=requestedProject,branch=state.branch_id||'main';
   const headers={'X-Moyu-Project':owner,'X-Moyu-Branch':branch};
   const cur=await authorJSON('/api/blueprint',{headers});
   const baseBp=cur.blueprint||{premise:state.project?.summary||'',genre:state.project?.genre||'',audience:'',tone:'',contract:'',outline:'',volumes:[]};
   const nextVols=(Array.isArray(baseBp.volumes)?baseBp.volumes:[]).map(v=>({...v,chapters:Array.isArray(v.chapters)?[...v.chapters]:[]}));
   let targetVol=nextVols.find(v=>v.id===selectedVolId)||nextVols[nextVols.length-1];
   if(!targetVol){
    targetVol={id:`vol_roll_${Date.now().toString(36)}`,title:'第 1 卷',summary:state.project?.summary||'',chapters:[]};
    nextVols.push(targetVol);
   }
   for(const ch of generated){
    targetVol.chapters.push({
     id:ch.id||`ch_roll_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,6)}`,
     title:String(ch.title||'新章节').trim(),
     goal:[ch.goal||'',ch.conflict_beat?`【核心节拍】${ch.conflict_beat}`:''].filter(Boolean).join('\n'),
     pov:String(ch.pov||'').trim(),
     hook:String(ch.hook||'').trim(),
     scenes:(Array.isArray(ch.scenes)?ch.scenes:[]).map((sc,si)=>({
      id:sc.id||`sc_roll_${si+1}_${Math.random().toString(36).slice(2,6)}`,
      title:String(sc.title||`场景 ${si+1}`).trim(),
      goal:String(sc.goal||'').trim(),
      location:String(sc.location||'').trim(),
      pov:String(sc.pov||ch.pov||'').trim()
     }))
    });
   }
   const saved=await durableOperation('/api/blueprint','PUT',{blueprint:{...baseBp,volumes:nextVols},expected_version:cur.version});
   authorReceiveBlueprint(saved);
   const ver=saved.version??authorBlueprintVersion;
   await durableOperation('/api/blueprint/materialize','POST',{expected_version:ver});
   if(!alive())return;
   close();
   authorWorkbenchLibraryTab='outline';
   render();
   toast(`已紧承最新剧情顺延新增 ${generated.length} 章章纲并同步到章节目录！`);
  }catch(err){if(alive()){busyText='';errorText=err.message;renderModal()}}
 }

 function renderModal(){
  wrap.innerHTML=`<div class="modal studio-wiz-modal studio-roll-modal">
   <div class="studio-wiz-head">
    <div>
     <h3>✨ 滚动顺延生成后续章纲${rollPlatMeta?` <span class="studio-v34-roll-plat-badge">${rollPlatMeta.icon} ${esc(rollPlatMeta.label)}</span>`:''}</h3>
     <p class="modal-help">自动读取你最近 3 章正文尾段、已确认设定与未回收伏笔${rollPlatMeta?`，按「${esc(rollPlatMeta.label)}」节奏标准`:''}顺着最新剧情长出接下来几章的可执行章纲。</p>
    </div>
    <button type="button" class="icon-btn" data-roll-close aria-label="关闭">×</button>
   </div>
   <div class="studio-wiz-body">
    ${!authorAIModelConfigured()?`<div id="rollModelOfflineNotice" class="studio-wiz-notice is-offline-warn" role="alert">
     <div class="studio-wiz-notice-copy">
      <strong>⚠️ 当前未连接 AI 模型，可能导致章纲生成效果有差异，推荐使用在线模型</strong>
      <p>未连接模型时将按内置样板顺延生成章纲，无法深度承接正文细节与伏笔。推荐先连接在线大模型以获得最佳效果！</p>
     </div>
     <div class="studio-wiz-notice-actions">
      <button type="button" class="primary-btn studio-wiz-connect-btn" data-roll-open-settings>🔌 去连接在线模型</button>
     </div>
    </div>`:''}
    <div class="studio-roll-controls">
     <div class="studio-v33-count-pick"><span>顺延章数：</span>${[3,5].map(n=>`<button type="button" class="studio-tpl-pill" data-roll-count="${n}" aria-pressed="${count===n}">续出 ${n} 章</button>`).join('')}</div>
     ${vols.length?`<label class="studio-roll-vol-select"><span>归入分卷</span><select id="studioRollVol">${vols.map(v=>`<option value="${esc(v.id)}" ${v.id===selectedVolId?'selected':''}>${esc(v.title)}</option>`).join('')}</select></label>`:''}
    </div>
    <label class="studio-wiz-field">
     <span>接下来想怎么发展？（可选，留空由 AI 顺着当前伏笔与正文尾段自然推进）</span>
     <input id="studioRollHint" maxlength="400" value="${esc(hint)}" placeholder="例如：主角带伤潜入地下黑市打探旧案，意外撞见失踪多年的师兄…">
    </label>
    ${generated.length?`<div class="studio-v33-ch-list">${generated.map((ch,idx)=>`<article class="studio-v33-ch-card" data-roll-ch-idx="${idx}">
     <div class="studio-v33-ch-head"><input class="studio-v33-ch-title" data-rc-f="title" value="${esc(ch.title)}"><input class="studio-v33-ch-pov" data-rc-f="pov" value="${esc(ch.pov||'')}" placeholder="视角"></div>
     <label class="studio-wiz-field"><span>📌 本章核心冲突目标</span><textarea data-rc-f="goal" rows="2">${esc(ch.goal||'')}</textarea></label>
     <div class="studio-wiz-two-col"><label class="studio-wiz-field"><span>🔥 爽点 / 压迫节拍</span><input data-rc-f="conflict_beat" value="${esc(ch.conflict_beat||'')}"></label><label class="studio-wiz-field"><span>🪝 章末断章钩子</span><input data-rc-f="hook" value="${esc(ch.hook||'')}"></label></div>
    </article>`).join('')}</div>`:`<div class="studio-v33-step-banner"><span>💡 点击下方「紧承最新正文生成章纲」，生成后可逐条微调再一键写入大纲和章节目录${modelUsed?` · ${esc(modelUsed)}`:''}。</span></div>`}
    ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}
    ${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}
   </div>
   <div class="modal-actions">
    <button type="button" class="ghost-btn" data-roll-close>取消</button>
    <button type="button" class="${generated.length?'ghost-btn':'primary-btn'}" data-roll-gen ${busyText?'disabled':''}>${generated.length?'↻ 重新顺延生成':`✨ 紧承最新正文生成下 ${count} 章章纲`}</button>
    ${generated.length?`<button type="button" class="primary-btn" data-roll-apply ${busyText?'disabled':''}>✓ 写入大纲并同步章节目录（+${generated.length} 章）</button>`:''}
   </div>
  </div>`;
  wrap.querySelectorAll('[data-roll-close]').forEach(b=>b.onclick=close);
  wrap.querySelectorAll('[data-roll-open-settings]').forEach(b=>b.onclick=()=>{close();authorOpenWorkspaceSettings()});
  wrap.querySelectorAll('[data-roll-count]').forEach(b=>b.onclick=()=>{syncDom();count=Number(b.dataset.rollCount)||3;renderModal()});
  wrap.querySelector('[data-roll-gen]')?.addEventListener('click',runGenerate);
  wrap.querySelector('[data-roll-apply]')?.addEventListener('click',applyGenerated);
 }
 document.body.append(wrap);renderModal();
 if(!authorAIModelConfigured()){
  toast('⚠️ 当前未连接 AI 模型，可能导致章纲生成效果有差异，推荐使用在线模型！');
 }
}

/* ========== Studio 多智能体写作编辑部（4 角色协同接力） ========== */
const MoyuStudioMultiAgent=(()=>{
 const ROLES=[
  {id:'planner',name:'终审总编（统筹与拍板）',icon:'🏛',task:'scene',aliases:[],costLabel:'模型 · 施工图与总编裁决',desc:'拆解本章核心冲突、场景起伏与章尾强钩子，并在完稿后终审拍板签发或开具《返修施工单》。',defaultPersona:'注重冲突密度、信息差推进与章尾留钩，未过签发线绝不和稀泥，必须开出可执行的靶向返修令。'},
  {id:'lore',name:'毒舌编辑（设定与逻辑校审）',icon:'👩‍💻',task:null,aliases:[],costLabel:'确定性核查 + AI 校审',desc:'动笔前核对世界观红线，完稿后抓物理空间穿帮、设定篡改、AI 套话、人称串台与选区越界。',defaultPersona:'严守已确认设定与物理常识边界，发现假规则、穿帮或 AI 塑料套话直接红灯拦截。'},
  {id:'writer',name:'AI 作者（主笔执笔与返修）',icon:'✍️',task:'continue',aliases:[],costLabel:'模型 · 正文创作与重写',desc:'带着总编施工图与设定铁律流式执笔，接到《总编退稿返修令》后逐条靶向动刀重写直到过审。',defaultPersona:'用可观察动作和细节表现情绪，句式有节奏感，严禁私自编造设定或擅自越界扩写。'},
  {id:'critic',name:'商业主编（节奏与六维打分）',icon:'👨‍⚖️',task:'semantic_review',aliases:['check'],costLabel:'主编六维打分 + 模型深审',desc:'按主流商业小说六维标尺严格打分（及格线 80 分），揪出开篇慢热、冲突乏力与断章泄气处。',defaultPersona:'直指开篇慢热、冲突乏力、人物脸谱化与断章泄气处，每条意见给具体可改方案。'}
 ];
 const TEAM_PRESETS=[
  {id:'webnovel-fast',name:'爽文强节奏编辑部',tagline:'高密度冲突 · 强预期兑现 · 章尾强钩子',
   personas:{
    planner:'按「立目标→遇强阻→小反转→大悬念」排布场景，每章必须给出清晰爽点或悬念回报。',
    lore:'紧盯主角底牌、境界/资源数值和敌我信息差，禁止前后战力崩坏。',
    writer:'短段推进、动作利落、对话交锋带情绪落差，砍掉多余心理独白与水词。',
    critic:'重点抓注水段落、主角降智、爽点泄气和章尾钩子偏弱的问题。'
   }},
  {id:'mystery-tight',name:'悬疑烧脑推理组',tagline:'线索公平前置 · 信息差博弈 · 严查逻辑漏洞',
   personas:{
    planner:'围绕信息不对称设计试探与误导，每章埋设至少一条可复盘的细节线索。',
    lore:'严查角色知情范围、时间先后、物证去向与不在场证明冲突。',
    writer:'文风冷峻克制，把关键线索藏在动作、物品与环境细节里，不生硬点破。',
    critic:'逐句排查时间线穿帮、角色提前知道未知信息或推理跳跃。'
   }},
  {id:'literary-depth',name:'细腻质感文学组',tagline:'五感白描 · 潜台词对峙 · 人物弧光',
   personas:{
    planner:'强调场景情绪递进与人物两难选择，让每一次决定都有真实心理与现实代价。',
    lore:'守护人物性格底色、隐秘软肋与过往创伤的一贯性。',
    writer:'注重光线、声音、气味与肢体留白，让人物通过潜台词和克制反应流露情感。',
    critic:'指出说教腔、模板化形容词、情绪转折生硬或人物脸谱化处。'
   }},
  {id:'court-strategy',name:'古风权谋群像组',tagline:'多方势力牵制 · 留白交锋 · 称谓礼制严谨',
   personas:{
    planner:'兼顾明暗双线与多方势力博弈，确保对手智商在线且动机成立。',
    lore:'严盯官职礼制、人物称谓、阵营关系与前文承诺的政治筹码。',
    writer:'语言雅致凝练、收束现代网络口语，对话讲究弦外之音与气场压制。',
    critic:'重点查称谓错乱、对手强行降智、朝堂逻辑失真与现代违和词。'
   }}
 ];

 function storageKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default-project';
  return `moyu.studio.multiAgent:${pid}`;
 }
 function defaultConfig(){
  return {presetId:'webnovel-fast',personas:{},longChapter:true,criticFast:false};
 }
 function loadConfig(){
  try{
   const parsed=JSON.parse(localStorage.getItem(storageKey())||'null');
   if(!parsed||typeof parsed!=='object')return defaultConfig();
   const presetOk=TEAM_PRESETS.some(p=>p.id===parsed.presetId);
   return {
    presetId:presetOk?parsed.presetId:'webnovel-fast',
    personas:parsed.personas&&typeof parsed.personas==='object'?parsed.personas:{},
    longChapter:parsed.longChapter!==false,
    criticFast:Boolean(parsed.criticFast)
   };
  }catch{return defaultConfig()}
 }
 function saveConfig(cfg){
  try{localStorage.setItem(storageKey(),JSON.stringify(cfg))}catch{}
  return cfg;
 }
 function getPreset(presetId){
  return TEAM_PRESETS.find(p=>p.id===presetId)||TEAM_PRESETS[0];
 }
 function effectivePersona(roleId,cfg=loadConfig()){
  const custom=String(cfg?.personas?.[roleId]||'').trim();
  if(custom)return custom;
  const preset=getPreset(cfg?.presetId);
  const role=ROLES.find(r=>r.id===roleId);
  return preset?.personas?.[roleId]||role?.defaultPersona||'';
 }
 function resolveRoleModel(roleId,settings,opts={}){
  const role=ROLES.find(r=>r.id===roleId);
  if(!role||!role.task)return {label:'确定性引擎（0 费用）',dedicated:false,configured:true};
  const s=settings||{};
  const conns=Array.isArray(s.connections)?s.connections:[];
  const taskMap=s.task_connections&&typeof s.task_connections==='object'?s.task_connections:{};
  const rr=(typeof authorStudioRoleRouting==='object'&&authorStudioRoleRouting)||null;
  const rrDirect=rr?({writer:rr.writer_connection_id,planner:rr.editor_connection_id,critic:rr.chief_editor_connection_id}[roleId]||''):'';
  const preferredOrder=roleId==='critic'&&opts?.criticFast?['check','semantic_review']:[role.task,...(Array.isArray(role.aliases)?role.aliases:[])];
  let chosenId=rrDirect||'';
  if(!chosenId){for(const taskKey of preferredOrder){if(taskMap[taskKey]){chosenId=taskMap[taskKey];break}}}
  const dedicated=Boolean(chosenId);
  const lookupId=chosenId||s.default_connection_id||'';
  const conn=lookupId?conns.find(c=>c.id===lookupId):null;
  if(conn){
   const label=conn.name||conn.model||'已配置模型';
   return {label:dedicated?`${label}（专用）`:`${label}（默认）`,dedicated,configured:true};
  }
  if(s.configured||s.model){
   return {label:`${s.model||'已配置模型'}（默认）`,dedicated:false,configured:true};
  }
  return {label:'未配置模型（离线演练）',dedicated:false,configured:false};
 }
 function formatPlannerOutput(rawResult,chapterObj){
  const st=rawResult&&typeof rawResult==='object'?rawResult.structured:null;
  if(st&&typeof st==='object'&&(st.goal||st.obstacle||st.exit||st.pov)){
   const lines=[];
   if(st.pov)lines.push(`【视角】${String(st.pov).trim()}`);
   if(st.location)lines.push(`【地点】${String(st.location).trim()}${st.time?` · ${String(st.time).trim()}`:''}`);
   if(st.goal)lines.push(`【本章目标】${String(st.goal).trim()}`);
   if(st.obstacle)lines.push(`【核心阻力】${String(st.obstacle).trim()}`);
   if(st.actions)lines.push(`【关键动作】${String(st.actions).trim()}`);
   if(st.sensory)lines.push(`【氛围细节】${String(st.sensory).trim()}`);
   if(st.exit)lines.push(`【章尾钩子】${String(st.exit).trim()}`);
   return {
    memo:lines.join('\n'),
    fields:{
     pov:String(st.pov||'').trim(),
     chapter_goal:String(st.goal||'').trim(),
     scene_plan:[st.location?`地点：${st.location}`:'',st.obstacle?`阻力：${st.obstacle}`:'',st.actions?`动作：${st.actions}`:'',st.sensory?`氛围：${st.sensory}`:''].filter(Boolean).join('\n'),
     hook:String(st.exit||'').trim()
    }
   };
  }
  const text=String(typeof rawResult==='string'?rawResult:rawResult?.text||'').trim();
  const fallback=text||`【本章目标】${chapterObj?.chapter_goal||'推进主线冲突'}\n【核心阻力】对手步步紧逼，主角必须做出不可撤回的选择\n【章尾钩子】留下引出下一章的突发悬念`;
  return {memo:fallback,fields:null};
 }
 function buildLoreChecklist({chapter:ch=null,contextPack=null,consistencyReport=null,records=[],plot=null,memory=[]}){
  const lines=[];
  const recList=Array.isArray(records)?records:[];
  const ctxRecIds=new Set((contextPack?.records||[]).map(r=>r.id));
  const povText=String(ch?.pov||'').trim();
  const titleGoal=`${ch?.title||''} ${ch?.chapter_goal||''} ${ch?.scene_plan||''}`;
  const prioritized=recList.filter(r=>ctxRecIds.has(r.id)||(povText&&r.name&&povText.includes(r.name))||(r.name&&titleGoal.includes(r.name)));
  const shownRecs=(prioritized.length?prioritized:recList).slice(0,5);
  if(shownRecs.length){
   lines.push('【核心人物与设定红线】');
   shownRecs.forEach(r=>{
    const brief=String(r.description||'暂无描述').replace(/\s+/g,' ').trim().slice(0,95);
    lines.push(`- ${r.type||'设定'}「${r.name}」：${brief}`);
   });
  }
  const ks=contextPack?.budget?.knowledge_scope;
  if(ks&&Number(ks.filtered_count)>0){
   lines.push(`【知识边界提醒】当前视角有 ${ks.filtered_count} 条隐藏/未揭示状态不可提前剧透。`);
  }
  const openPlots=[
   ...((plot?.setup||[]).map(x=>typeof x==='string'?x:x?.text)),
   ...((plot?.develop||[]).map(x=>typeof x==='string'?x:x?.text))
  ].filter(Boolean).slice(0,4);
  if(openPlots.length){
   lines.push('【待推进/待回收伏笔】');
   openPlots.forEach(t=>lines.push(`- ${String(t).slice(0,80)}`));
  }
  const confirmedMem=(Array.isArray(memory)?memory:[]).filter(m=>['已确认','accepted'].includes(m?.status)&&!m?.stale).slice(0,3);
  if(confirmedMem.length){
   lines.push('【已确认前文事实】');
   confirmedMem.forEach(m=>lines.push(`- ${m.name}：${String(m.note||m.source_quote||'').slice(0,70)}`));
  }
  const risky=(consistencyReport?.findings||[]).filter(f=>['blocker','high'].includes(f?.severity)).slice(0,3);
  if(risky.length){
   lines.push('【避坑预警（一致性引擎检出）】');
   risky.forEach(f=>lines.push(`- [${f.category_label||f.category}] ${f.title}：${String(f.detail||'').slice(0,70)}`));
  }
  if(!lines.length){
   return '【设定管家核查】当前设定库与一致性报告暂无高危冲突，请保持人物语气前后统一、严格承接上章状态。';
  }
  return lines.join('\n').slice(0,1200);
 }
 function composeWriterInstruction({preset,customPersona='',plannerMemo='',loreMemo='',chapter:ch=null,extraNote=''}){
  const parts=[`【编辑部协作流派】${preset?.name||'标准长篇编辑部'}（${preset?.tagline||''}）`];
  const writerRule=String(customPersona||preset?.personas?.writer||'').trim();
  if(writerRule)parts.push(`【执笔作家要求】${writerRule}`);
  const planText=String(plannerMemo||'').trim()||[ch?.chapter_goal?`本章目标：${ch.chapter_goal}`:'',ch?.scene_plan?`场景计划：${ch.scene_plan}`:'',ch?.hook?`章尾钩子：${ch.hook}`:''].filter(Boolean).join('\n');
  if(planText)parts.push(`【总编分场施工图】\n${planText.slice(0,680)}`);
  const loreText=String(loreMemo||'').trim();
  if(loreText)parts.push(`【设定管家铁律】\n${loreText.slice(0,680)}`);
  const note=String(extraNote||'').trim();
  if(note)parts.push(`【作者补充要求】${note.slice(0,220)}`);
  const voiceDirective=typeof MoyuStudioVoiceProfile!=='undefined'?MoyuStudioVoiceProfile.buildStyleDirective():'';
  if(voiceDirective)parts.push(voiceDirective);
  return parts.join('\n\n').slice(0,1950);
 }
 function shouldFallbackCriticError(errMsg){
  const msg=String(errMsg||'').trim();
  if(!msg)return false;
  if(/取消|abort|至少\s*60\s*字|401|403|密钥|今日生成上限|未配置/.test(msg))return false;
  return /未完整生成|截断|超过大小上限|truncated|length|size|格式|结构|json|schema|验证|校验|超时|timeout|502|503|unknown/i.test(msg);
 }
 function composeCriticInstruction({preset,customPersona='',chapterTitle='当前章节',fastMode=false}){
  const focus=String(customPersona||preset?.personas?.critic||'').trim()||'逻辑、动机、节奏与设定一致性';
  if(fastMode){
   return `你现在担任【毒舌主编 · 轻量快审】（流派：${preset?.name||'标准长篇编辑部'}）。审稿侧重：${focus}\n请对《${chapterTitle}》做简明快审：直接给出 3–5 条最关键的逻辑、动机、节奏或设定问题（写清具体问题与改法）填入 findings 数组，把简短原文定位词填入 evidence 数组，待作者确认项填入 uncertainties 数组；直奔重点返回 JSON。`.slice(0,900);
  }
  return `你现在担任【毒舌主编】（流派：${preset?.name||'标准长篇编辑部'}）。审稿侧重：${focus}\n请对《${chapterTitle}》全文做严格审稿，找出逻辑、动机、节奏与设定问题。`.slice(0,900);
 }
 function formatCriticOutput(rawResult,opts={}){
  const st=rawResult&&typeof rawResult==='object'?rawResult.structured:null;
  const sevMap={contradiction:'矛盾',possible:'疑点',suggestion:'建议'};
  const catMap={causality:'因果',continuity:'连贯',foreshadowing:'伏笔',motivation:'动机',pacing:'节奏',pov:'视角',state:'状态',style:'文风',time:'时间'};
  if(st&&Array.isArray(st.findings)){
   const isFlatCheck=opts.mode==='check'||Array.isArray(st.evidence)||(st.findings.length>0&&typeof st.findings[0]==='string');
   const lines=[];
   if(isFlatCheck){
    const flatItems=st.findings.map(x=>typeof x==='string'?x.trim():String(x?.message||'').trim()).filter(Boolean);
    const prefix=opts.fallbackUsed?'【审稿结论 · 已自动切换轻量快审（适配思考模型）】':'【审稿结论 · 轻量快审】';
    if(!flatItems.length){
     lines.push(`${prefix}本轮未检出明显逻辑漏洞或人物 OOC，可直接沉淀章后记忆并归档推进下一章。`);
    }else{
     lines.push(`${prefix}共发现 ${flatItems.length} 条可优化项：`);
     flatItems.slice(0,10).forEach((msg,i)=>lines.push(`${i+1}. ${msg}`));
    }
    const evList=(Array.isArray(st.evidence)?st.evidence:[]).map(x=>String(x||'').trim()).filter(Boolean);
    if(evList.length)lines.push(`【原文线索】${evList.slice(0,4).join('；')}`);
    const uncList=(Array.isArray(st.uncertainties)?st.uncertainties:[]).map(x=>String(x||'').trim()).filter(Boolean);
    if(uncList.length)lines.push(`【待作者确认】${uncList.slice(0,3).join('；')}`);
    return {memo:lines.join('\n'),issuesCount:flatItems.length,mode:'check',hasNativeReview:false,fallbackUsed:Boolean(opts.fallbackUsed)};
   }
   if(!st.findings.length){
    lines.push('【审稿结论】本轮未检出明显逻辑漏洞或人物 OOC，可直接沉淀章后记忆并归档推进下一章。');
   }else{
    lines.push(`【审稿结论】共发现 ${st.findings.length} 条可优化项：`);
    st.findings.slice(0,10).forEach((f,i)=>{
     const tag=`[${sevMap[f.severity]||f.severity||'建议'}·${catMap[f.category]||f.category||'文本'}]`;
     lines.push(`${i+1}. ${tag} ${String(f.message||'').trim()}${f.suggestion?` → 建议：${String(f.suggestion).trim()}`:''}`);
    });
   }
   if(Array.isArray(st.uncertainties)&&st.uncertainties.length){
    lines.push(`【待作者确认】${st.uncertainties.slice(0,3).join('；')}`);
   }
   return {memo:lines.join('\n'),issuesCount:st.findings.length,mode:'semantic_review',hasNativeReview:true,fallbackUsed:false};
  }
  const text=String(typeof rawResult==='string'?rawResult:rawResult?.text||'').trim();
  return {memo:text||'【审稿结论】已完成离线审稿检查，建议通读节奏与人物动机后进入下一章。',issuesCount:0,mode:opts.mode||'offline',hasNativeReview:false,fallbackUsed:Boolean(opts.fallbackUsed)};
 }
 function composeRevisionPrompt(criticMemo,chapterTitle='当前章节'){
  return `请作为资深精修编辑，结合下面毒舌主编对《${chapterTitle}》的审稿意见，给我具体的最小改动精修方案（先说明每处改法，不要未经确认直接替换全文）：\n\n${String(criticMemo||'').slice(0,1400)}`;
 }
 function computePipelineSteps({sess=null,bodyChars=0,hasReadyDraft=false,chapter:ch=null}){
  const roles=sess?.roles||{};
  const stepState=r=>{
   if(!r)return 'pending';
   if(r.state==='running')return 'active';
   if(r.state==='done')return 'done';
   if(r.state==='error')return 'error';
   return 'pending';
  };
  const loreState=stepState(roles.lore);
  const plannerState=stepState(roles.planner);
  let writerState=stepState(roles.writer);
  if(writerState==='pending'&&bodyChars>=60&&!hasReadyDraft)writerState='done';
  if(writerState==='done'&&hasReadyDraft)writerState='active';
  const criticState=stepState(roles.critic);
  const finishState=ch?.status==='完成'?'done':bodyChars>=60&&!hasReadyDraft?'active':'pending';
  return [
   {id:'lore',num:1,label:'设定核红线',state:loreState},
   {id:'planner',num:2,label:'总编出施工图',state:plannerState},
   {id:'writer',num:3,label:hasReadyDraft?'待采纳成稿':'执笔成文',state:writerState},
   {id:'critic',num:4,label:'毒舌审稿',state:criticState},
   {id:'finish',num:5,label:ch?.status==='完成'?'本章已归档':'归档下一章',state:finishState}
  ];
 }
 return {ROLES,TEAM_PRESETS,loadConfig,saveConfig,defaultConfig,getPreset,effectivePersona,resolveRoleModel,formatPlannerOutput,buildLoreChecklist,composeWriterInstruction,shouldFallbackCriticError,composeCriticInstruction,formatCriticOutput,composeRevisionPrompt,computePipelineSteps};
})();
globalThis.MoyuStudioMultiAgent=MoyuStudioMultiAgent;

/* ========== Studio 全书节奏曲线与人物出场诊断引擎（0 费用纯本地） ========== */
const MoyuStudioStoryAnalytics=(()=>{
 const TENSION_RE=/(?:猛地|忽然|突然|骤变|冷笑|怒喝|尖叫|低吼|冲出|扑向|斩|刺|砸|炸|血|死|杀|枪|剑|刀|逼近|退路|暴露|秘密|危机|反杀|对峙|僵住|停电|黑影|陷阱|警告|逃|追|撕|碎|震|破|惊|险|暗哨|凶手|真相|倒计时|威胁|失控|打断|背叛|伏击)/g;
 function countChars(text){
  return Array.from(String(text||'').replace(/\s/g,'')).length;
 }
 function analyzeChapterMetrics(ch,index=0){
  const body=String(ch?.body||'');
  const words=countChars(body);
  const paragraphs=body.split(/\n+/).filter(line=>line.trim()).length;
  let dialogueChars=0;
  const quoteMatches=body.match(/[“「『"][^”」』"\n]{1,400}[”」』"]/g)||[];
  for(const seg of quoteMatches)dialogueChars+=countChars(seg.slice(1,-1));
  const dialoguePct=words>0?Math.min(100,Math.round(dialogueChars/words*100)):0;
  let tension=0;
  if(words>=30){
   const punctCount=(body.match(/[！？!?]/g)||[]).length;
   const lexCount=(body.match(TENSION_RE)||[]).length;
   const sentences=body.split(/[。！？!?\n]+/).map(s=>s.trim()).filter(Boolean);
   const shortRatio=sentences.length?sentences.filter(s=>countChars(s)<=16).length/sentences.length:0;
   const per300=Math.max(1,words/300);
   const punctScore=Math.min(35,(punctCount/per300)*9);
   const lexScore=Math.min(45,(lexCount/per300)*10);
   const paceScore=Math.min(20,shortRatio*28);
   tension=Math.max(10,Math.min(98,Math.round(12+punctScore+lexScore+paceScore)));
  }
  return {
   id:String(ch?.id||`ch-${index+1}`),
   index,
   number:index+1,
   title:String(ch?.title||`第 ${index+1} 章`),
   status:String(ch?.status||'草稿'),
   words,
   paragraphs,
   dialoguePct,
   tension
  };
 }
 function computeBookAnalytics(chapters=[]){
  const list=(Array.isArray(chapters)?chapters:[]).map((c,i)=>analyzeChapterMetrics(c,i));
  const written=list.filter(c=>c.words>0);
  const totalWords=list.reduce((sum,c)=>sum+c.words,0);
  const completedCount=list.filter(c=>c.status==='完成').length;
  const avgWords=written.length?Math.round(totalWords/written.length):0;
  const avgDialoguePct=written.length?Math.round(written.reduce((sum,c)=>sum+c.dialoguePct,0)/written.length):0;
  const avgTension=written.length?Math.round(written.reduce((sum,c)=>sum+c.tension,0)/written.length):0;
  return {chapters:list,totalWords,writtenCount:written.length,completedCount,avgWords,avgDialoguePct,avgTension};
 }
 function detectPacingAlerts(analytics){
  const list=Array.isArray(analytics?.chapters)?analytics.chapters:[];
  const avgWords=Number(analytics?.avgWords||0);
  const written=list.filter(c=>c.words>0);
  const alerts=[];
  if(written.length>=2&&avgWords>=500){
   const threshold=Math.min(1000,Math.round(avgWords*0.55));
   written.forEach(c=>{
    if(c.words<threshold&&alerts.length<3){
     alerts.push({
      type:'short_chapter',
      level:'warn',
      title:`第 ${c.number} 章偏短（${c.words} 字，低于章均 ${avgWords} 字）`,
      detail:`《${c.title}》篇幅明显短于全书均值，容易造成节奏断档，建议补强核心冲突细节或场景过渡。`,
      chapterId:c.id,
      chapterTitle:c.title,
      promptHint:`请帮我诊断《${c.title}》篇幅偏短（目前 ${c.words} 字，全书章均约 ${avgWords} 字）的原因，给出 2 个具体的场景扩充与冲突加码方案（先给建议，不要直接替换全文）。`
     });
    }
   });
  }
  let flatRun=[];
  const flushFlat=()=>{
   if(flatRun.length>=3){
    const first=flatRun[0],last=flatRun[flatRun.length-1];
    alerts.push({
     type:'flat_stretch',
     level:'warn',
     title:`连续 ${flatRun.length} 章节奏偏平缓（第 ${first.number}–${last.number} 章）`,
     detail:`《${first.title}》到《${last.title}》冲突张力分均低于 32，读者容易出现倦怠感，建议在中段加入意外阻力或反转钩子。`,
     chapterId:last.id,
     chapterTitle:last.title,
     promptHint:`从第 ${first.number} 章《${first.title}》到第 ${last.number} 章《${last.title}》节奏连续偏缓，请帮我给《${last.title}》设计一个不破坏既有设定的突发冲突或章尾强钩子。`
    });
   }
   flatRun=[];
  };
  list.forEach(c=>{
   if(c.words>=80&&c.tension<32)flatRun.push(c);
   else flushFlat();
  });
  flushFlat();
  written.forEach(c=>{
   if(alerts.length>=6)return;
   if(c.words>=120&&c.dialoguePct>=72){
    alerts.push({
     type:'dialogue_high',
     level:'info',
     title:`第 ${c.number} 章对话占比偏高（${c.dialoguePct}%）`,
     detail:`《${c.title}》大段集中在对白，建议穿插环境氛围、微动作与心理压迫感，避免“干聊”。`,
     chapterId:c.id,
     chapterTitle:c.title,
     promptHint:`《${c.title}》目前对话占比高达 ${c.dialoguePct}%，请指出最适合插入动作细节与环境压迫感的 2–3 处位置，给出最小改法。`
    });
   }else if(c.words>=200&&c.dialoguePct<=8){
    alerts.push({
     type:'dialogue_low',
     level:'info',
     title:`第 ${c.number} 章几乎全为叙述（对话占比 ${c.dialoguePct}%）`,
     detail:`《${c.title}》说明/叙述密度很高，如非刻意铺陈氛围，可增加角色交锋对白提升临场感。`,
     chapterId:c.id,
     chapterTitle:c.title,
     promptHint:`《${c.title}》目前对话占比仅 ${c.dialoguePct}%，显得偏叙述说明，请建议在哪一幕加入人物交锋对话来拉高临场感。`
    });
   }
  });
  return alerts.slice(0,6);
 }
 function countTermOccurrences(text,terms){
  const hay=String(text||'');
  if(!hay||!terms.length)return 0;
  let total=0;
  for(const term of terms){
   if(!term)continue;
   let pos=0;
   while(true){
    const hit=hay.indexOf(term,pos);
    if(hit<0)break;
    total+=1;
    pos=hit+term.length;
   }
  }
  return total;
 }
 function heatLevel(count){
  if(count<=0)return 0;
  if(count<=2)return 1;
  if(count<=6)return 2;
  if(count<=14)return 3;
  return 4;
 }
 function buildCharacterMatrix(chapters=[],records=[]){
  const chList=(Array.isArray(chapters)?chapters:[]).map((c,i)=>({
   id:String(c?.id||`ch-${i+1}`),
   index:i,
   number:i+1,
   title:String(c?.title||`第 ${i+1} 章`),
   body:String(c?.body||''),
   written:countChars(c?.body||'')>0
  }));
  const charRecords=(Array.isArray(records)?records:[]).filter(r=>r&&r.name&&/人物|角色/.test(String(r.type||'')));
  const rows=charRecords.map(r=>{
   const rawAliases=Array.isArray(r.aliases)?r.aliases:String(r.aliases||'').split(/[,，、;；]/);
   const terms=Array.from(new Set([String(r.name||'').trim(),...rawAliases.map(a=>String(a||'').trim())].filter(t=>t.length>=1)));
   const cells=chList.map(ch=>{
    const count=countTermOccurrences(ch.body,terms);
    return {chapterId:ch.id,chapterNumber:ch.number,chapterTitle:ch.title,count,heat:heatLevel(count)};
   });
   const totalMentions=cells.reduce((s,c)=>s+c.count,0);
   const appearedChapters=cells.filter(c=>c.count>0).length;
   let lastAppearedIndex=-1;
   cells.forEach((c,idx)=>{if(c.count>0)lastAppearedIndex=idx});
   let absentStreak=0;
   if(lastAppearedIndex>=0){
    for(let i=lastAppearedIndex+1;i<chList.length;i++){
     if(chList[i].written&&cells[i].count===0)absentStreak+=1;
    }
   }
   return {
    id:String(r.id||r.name),
    name:String(r.name),
    aliases:terms.slice(1),
    totalMentions,
    appearedChapters,
    lastAppearedIndex,
    absentStreak,
    cells
   };
  }).sort((a,b)=>b.totalMentions-a.totalMentions||b.appearedChapters-a.appearedChapters).slice(0,12);
  return {chapters:chList.map(({body,...rest})=>rest),rows};
 }
 function findMissingCharacters(matrix,minTotalMentions=2,minAbsentChapters=3){
  const rows=Array.isArray(matrix?.rows)?matrix.rows:[];
  return rows.filter(r=>r.totalMentions>=minTotalMentions&&r.absentStreak>=minAbsentChapters)
   .sort((a,b)=>b.absentStreak-a.absentStreak||b.totalMentions-a.totalMentions);
 }
 function composeMissingCharacterPrompt(row,latestChapterTitle='最新章节'){
  return `核心人物「${row.name}」（全书已出场 ${row.appearedChapters} 章、共提及 ${row.totalMentions} 次）已经连续 ${row.absentStreak} 个已写章节没有露面了。请帮我构思 2 个自然的重新切入方式，让「${row.name}」在《${latestChapterTitle}》或下一章顺理成章地回归主线（不破坏已有设定）。`;
 }
 return {analyzeChapterMetrics,computeBookAnalytics,detectPacingAlerts,buildCharacterMatrix,findMissingCharacters,composeMissingCharacterPrompt};
})();
globalThis.MoyuStudioStoryAnalytics=MoyuStudioStoryAnalytics;

function authorEnhanceStoryAnalytics(){
 if(view!=='story')return;
 const mainEl=document.querySelector('#main');
 if(!mainEl)return;
 mainEl.querySelector('#studioStoryAnalytics')?.remove();
 const analytics=MoyuStudioStoryAnalytics.computeBookAnalytics(state.chapters);
 const alerts=MoyuStudioStoryAnalytics.detectPacingAlerts(analytics);
 const matrix=MoyuStudioStoryAnalytics.buildCharacterMatrix(state.chapters,state.records);
 const missingChars=MoyuStudioStoryAnalytics.findMissingCharacters(matrix);
 const latestWritten=analytics.chapters.slice().reverse().find(c=>c.words>0)||analytics.chapters[analytics.chapters.length-1];

 const barCount=Math.max(1,analytics.chapters.length);
 const stepW=barCount>12?44:Math.max(48,Math.min(76,Math.floor(720/barCount)));
 const svgW=Math.max(480,60+barCount*stepW+24);
 const svgH=210,padTop=22,padBot=36,padLeft=42,chartH=svgH-padTop-padBot;
 const maxWords=Math.max(1000,...analytics.chapters.map(c=>c.words));
 const avgY=analytics.avgWords>0?padTop+chartH*(1-Math.min(1,analytics.avgWords/maxWords)):null;
 const barW=Math.max(18,Math.min(34,stepW-16));
 const barsSvg=analytics.chapters.map((c,i)=>{
  const x=padLeft+i*stepW+Math.round((stepW-barW)/2);
  const h=c.words>0?Math.max(6,Math.round((c.words/maxWords)*chartH)):3;
  const y=padTop+chartH-h;
  const isShort=c.words>0&&analytics.avgWords>=500&&c.words<Math.min(1000,Math.round(analytics.avgWords*0.55));
  const cls=`studio-pacing-bar${c.status==='完成'?' is-done':''}${isShort?' is-short':''}`;
  const cx=x+barW/2;
  return `<g data-analytics-chapter="${safeId(c.id)}">
   <rect class="${cls}" x="${x}" y="${y}" width="${barW}" height="${h}" rx="4"><title>第 ${c.number} 章《${esc(c.title)}》· ${c.words.toLocaleString()} 字 · 对话 ${c.dialoguePct}% · 张力 ${c.tension} · ${esc(c.status)}（点击跳转正文）</title></rect>
   <text class="studio-pacing-axis-label" x="${cx}" y="${svgH-12}" text-anchor="middle">第${c.number}章</text>
  </g>`;
 }).join('');
 const tensionPts=analytics.chapters.map((c,i)=>{
  if(c.words<30)return null;
  const cx=padLeft+i*stepW+Math.round(stepW/2);
  const cy=padTop+chartH*(1-c.tension/100);
  return {cx,cy,c};
 }).filter(Boolean);
 const polylineSvg=tensionPts.length>=2?`<polyline class="studio-pacing-line" points="${tensionPts.map(p=>`${p.cx},${Math.round(p.cy)}`).join(' ')}" />`:'';
 const dotsSvg=tensionPts.map(p=>`<circle class="studio-pacing-dot" cx="${p.cx}" cy="${Math.round(p.cy)}" r="4" data-analytics-chapter="${safeId(p.c.id)}"><title>第 ${p.c.number} 章张力指数：${p.c.tension}/100（对话占比 ${p.c.dialoguePct}%）</title></circle>`).join('');
 const avgLineSvg=avgY!==null?`<line class="studio-pacing-avg-line" x1="${padLeft-6}" y1="${Math.round(avgY)}" x2="${svgW-14}" y2="${Math.round(avgY)}" /><text class="studio-pacing-axis-label" x="${padLeft-8}" y="${Math.round(avgY)+3}" text-anchor="end">均值</text>`:'';

 const alertsHtml=alerts.length?alerts.map((a,i)=>`<article class="studio-analytics-alert" data-level="${esc(a.level)}">
  <div class="studio-analytics-alert-main"><strong>${esc(a.title)}</strong><p>${esc(a.detail)}</p></div>
  <div class="studio-analytics-alert-actions">
   <button type="button" class="ghost-btn" data-analytics-jump="${safeId(a.chapterId)}">跳转原章</button>
   <button type="button" class="ghost-btn" data-analytics-prompt="${i}">✦ 让灵感助手调节奏</button>
  </div>
 </article>`).join(''):`<article class="studio-analytics-alert" data-level="ok"><div class="studio-analytics-alert-main"><strong>节奏整体均衡</strong><p>${analytics.writtenCount>=2?'暂未发现明显过短断档章、连续平淡段或极端对话失衡。':'写出 2 章以上正文后，系统会自动识别篇幅断档、连续平淡段与对话比例失衡。'}</p></div></article>`;

 const missingHtml=missingChars.length?`<div class="studio-analytics-alerts">${missingChars.slice(0,4).map((row,i)=>`<article class="studio-analytics-alert" data-level="warn">
  <div class="studio-analytics-alert-main"><strong>⚠️ 核心人物「${esc(row.name)}」已连续 ${row.absentStreak} 章未出场</strong><p>全书共在 ${row.appearedChapters} 章提及 ${row.totalMentions} 次，上次露面停留在第 ${row.lastAppearedIndex+1} 章，注意避免写忘掉线。</p></div>
  <div class="studio-analytics-alert-actions">
   <button type="button" class="ghost-btn" data-analytics-missing-prompt="${i}">✦ 构思回归切入</button>
  </div>
 </article>`).join('')}</div>`:'';

 const matrixHtml=matrix.rows.length&&matrix.chapters.length?`<div class="studio-matrix-wrap"><table class="studio-matrix-table" aria-label="人物出场热力矩阵">
  <thead><tr><th class="studio-matrix-char">人物（提及总次）</th>${matrix.chapters.map(c=>`<th class="studio-matrix-ch" title="第 ${c.number} 章：${esc(c.title)}">第${c.number}章</th>`).join('')}</tr></thead>
  <tbody>${matrix.rows.map(row=>`<tr>
   <th class="studio-matrix-char">
    <span class="studio-matrix-char-name">${esc(row.name)}</span>
    <small>${row.totalMentions} 次</small>
    ${row.absentStreak>=3&&row.totalMentions>=2?`<span class="studio-matrix-missing-badge">掉线 ${row.absentStreak} 章</span>`:''}
   </th>
   ${row.cells.map(cell=>`<td><button type="button" class="studio-matrix-cell${cell.count>0?' is-clickable':''}" data-heat="${cell.heat}" data-matrix-chapter="${safeId(cell.chapterId)}" data-matrix-query="${esc(row.name)}" title="${esc(row.name)} 在第 ${cell.chapterNumber} 章《${esc(cell.chapterTitle)}》出现 ${cell.count} 次${cell.count>0?'（点击跳转并定位）':''}">${cell.count||'·'}</button></td>`).join('')}
  </tr>`).join('')}</tbody>
 </table></div>`:'<div class="empty">请先在「设定库」创建人物卡并写出章节正文，系统将自动生成 0 费用的人物出场热力矩阵与防写忘预警。</div>';

 const panel=document.createElement('section');
 panel.className='panel story-panel-wide studio-analytics-panel';
 panel.id='studioStoryAnalytics';
 panel.innerHTML=`<div class="panel-title">
  <div><h3>📊 全书节奏曲线与人物出场诊断仪</h3><p class="panel-subtitle">纯本机规则实时计算（0 模型费用），一眼定位过短章、平淡段、对话占比失衡与掉线人物。</p></div>
  <span>已写 ${analytics.writtenCount}/${analytics.chapters.length} 章</span>
 </div>
 <div class="studio-analytics-kpis">
  <div class="studio-analytics-kpi"><small>全书章均字数</small><strong>${analytics.avgWords.toLocaleString()}</strong><span>总计 ${analytics.totalWords.toLocaleString()} 字</span></div>
  <div class="studio-analytics-kpi"><small>平均冲突张力</small><strong>${analytics.avgTension}<small>/100</small></strong><span>结合动作冲突词与短句节奏</span></div>
  <div class="studio-analytics-kpi"><small>平均对话占比</small><strong>${analytics.avgDialoguePct}%</strong><span>网文常见舒适区间 25%–55%</span></div>
  <div class="studio-analytics-kpi"><small>掉线人物预警</small><strong>${missingChars.length}</strong><span>${missingChars.length?'有核心角色连续 ≥3 章未露面':'核心角色出场节奏健康'}</span></div>
 </div>
 <div class="studio-analytics-block">
  <div class="studio-analytics-block-head">
   <h4>章节字数与情绪张力双轨图</h4>
   <div class="studio-pacing-legend"><span><i class="is-bar"></i>字数柱（点击直达）</span><span><i class="is-line"></i>冲突张力曲线</span><span><i class="is-avg"></i>章均字数线</span></div>
  </div>
  ${analytics.chapters.length?`<div class="studio-pacing-chart-wrap"><svg class="studio-pacing-svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="全书章节字数与情绪张力曲线">${avgLineSvg}${barsSvg}${polylineSvg}${dotsSvg}</svg></div>`:'<div class="empty">还没有章节，建章后这里会展示全书节奏曲线。</div>'}
  <div class="studio-analytics-alerts">${alertsHtml}</div>
 </div>
 <div class="studio-analytics-block">
  <div class="studio-analytics-block-head">
   <h4>人物出场热力矩阵（点击格子直达原章并定位角色）</h4>
   <div class="studio-pacing-legend"><span>少 <i class="is-h0"></i><i class="is-h1"></i><i class="is-h2"></i><i class="is-h3"></i><i class="is-h4"></i> 多</span></div>
  </div>
  ${missingHtml}
  ${matrixHtml}
 </div>`;

 const anchor=mainEl.querySelector('.workflow-card')||mainEl.querySelector('.view-head');
 if(anchor)anchor.insertAdjacentElement('afterend',panel);
 else mainEl.prepend(panel);

 const jumpToChapter=(cid,query='')=>{
  if(!cid)return;
  activeChapter=cid;storage.set(cacheKey(':active'),cid);view='editor';render();
  if(query){setTimeout(()=>{if(typeof globalThis.__authorFindInEditor==='function')globalThis.__authorFindInEditor(query)},80)}
 };
 panel.querySelectorAll('[data-analytics-chapter]').forEach(el=>{
  el.style.cursor='pointer';
  el.addEventListener('click',()=>jumpToChapter(el.dataset.analyticsChapter));
 });
 panel.querySelectorAll('[data-analytics-jump]').forEach(btn=>btn.onclick=()=>jumpToChapter(btn.dataset.analyticsJump));
 panel.querySelectorAll('[data-analytics-prompt]').forEach(btn=>btn.onclick=()=>{
  const item=alerts[Number(btn.dataset.analyticsPrompt)];
  if(!item)return;
  if(globalThis.MoyuAgentChat?.fillDraft?.(item.promptHint,{replace:false}))toast('已把节奏诊断建议填入右侧灵感助手');
  else toast('灵感助手暂不可用');
 });
 panel.querySelectorAll('[data-analytics-missing-prompt]').forEach(btn=>btn.onclick=()=>{
  const row=missingChars[Number(btn.dataset.analyticsMissingPrompt)];
  if(!row)return;
  const prompt=MoyuStudioStoryAnalytics.composeMissingCharacterPrompt(row,latestWritten?.title||'最新章节');
  if(globalThis.MoyuAgentChat?.fillDraft?.(prompt,{replace:false}))toast(`已把「${row.name}」回归构思填入右侧灵感助手`);
  else toast('灵感助手暂不可用');
 });
 panel.querySelectorAll('[data-matrix-chapter]').forEach(btn=>btn.onclick=()=>{
  jumpToChapter(btn.dataset.matrixChapter,btn.dataset.matrixQuery||'');
 });
}

const authorMultiAgentSessions=new Map();
const authorMultiAgentRelayStats={chaptersDone:0,wordsWritten:0,lastBanner:''};
function authorMultiAgentSessionFor(chapterId){
 const key=`${requestedProject||'default'}:${state.branch_id||'main'}:${chapterId||'none'}`;
 if(!authorMultiAgentSessions.has(key)){
  authorMultiAgentSessions.set(key,{
   extraNote:'',
   plannerFields:null,
   roles:{
    planner:{state:'idle',memo:'',error:''},
    lore:{state:'idle',memo:'',error:''},
    writer:{state:'idle',memo:'',error:'',chars:0},
    critic:{state:'idle',memo:'',error:'',issuesCount:0}
   }
  });
 }
 return authorMultiAgentSessions.get(key);
}

async function authorMultiAgentEnqueueAndWait(task,chapterObj,instruction,{responseFormat='json',budgeted=false,alive=()=>true,onStream=null,onProgress=null}={}){
 if(!backendOnline)throw new Error('本机服务未连接，请恢复连接后再调度智能体');
 if(!await syncBackend())throw new Error('当前稿件尚未保存，请先处理保存提示');
 const fresh=chapter(chapterObj.id)||chapterObj;
 const bodyText=String(fresh.body||'');
 const chars=Array.from(bodyText);
 const isContinue=task==='continue';
 const wantStream=Boolean(isContinue&&!budgeted&&responseFormat==='text'&&typeof onStream==='function');
 const source={
  project_id:requestedProject,branch_id:state.branch_id||'main',chapter_id:fresh.id,
  source_revision_id:fresh.revision_id,source_body_hash:await sha256(bodyText),
  range:isContinue?{start:chars.length,end:chars.length,quote:''}:{start:0,end:chars.length,quote:bodyText},
  mode:isContinue?'append':'structure'
 };
 const payload={
  task,chapter_id:fresh.id,instruction:String(instruction||'').slice(0,2000),source,
  material_controls:materialControls(),retrieval_profile:retrievalProfile(),reference_selections:[],
  stream:wantStream,response_format:responseFormat
 };
 if(isContinue&&budgeted&&authorAIModelConfigured())payload.budgeted_continuation={...BUDGETED_CONTINUATION_DEFAULTS};
 const queued=await durableOperation('/api/ai/queue','POST',payload);
 const job=(queued.job||queued);
 const jobId=job?.id;
 if(!jobId)throw new Error('智能体任务未返回任务编号');
 const startedAt=Date.now();
 if(wantStream&&job.ai_run_id){
  (async()=>{
   try{
    const resp=await fetch(`/api/ai/runs/${encodeURIComponent(job.ai_run_id)}/stream`,{
     headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'}
    });
    if(!resp.ok||!resp.body)return;
    const reader=resp.body.getReader();const dec=new TextDecoder();let acc='',buf='';
    while(alive()){
     const {done,value}=await reader.read();if(done)break;
     buf+=dec.decode(value,{stream:true});
     const parts=buf.split('\n\n');buf=parts.pop()||'';
     for(const part of parts){
      const dl=part.split('\n').find(l=>l.startsWith('data:'));if(!dl)continue;
      try{const ev=JSON.parse(dl.slice(5));if(typeof ev.text==='string'){acc+=ev.text;onStream(acc)}}catch{}
     }
    }
   }catch{}
  })();
 }
 for(let attempt=0;attempt<280;attempt+=1){
  if(!alive())return null;
  const data=await authorJSON('/api/ai/queue');
  const currentJob=(data.jobs||[]).find(item=>item.id===jobId);
  if(currentJob){
   if(typeof onProgress==='function'){
    const sec=Math.max(1,Math.round((Date.now()-startedAt)/1000));
    onProgress({job:currentJob,elapsedSec:sec});
   }
   if(currentJob.status==='success')return {job:currentJob,source};
   if(['failed','canceled','unknown'].includes(currentJob.status)){
    throw new Error(currentJob.error||`智能体任务未完成（${currentJob.status}）`);
   }
  }
  await new Promise(resolve=>setTimeout(resolve,650));
 }
 throw new Error('智能体执行等待超时，可前往「生成任务」查看最新状态');
}

function authorMountMultiAgentDesk(host,{initialChapterId=null,onCloseModal=null}={}){
 if(!host)return;
 let selectedChapterId=initialChapterId||activeChapter||state.chapters[0]?.id||'';
 let settingsCache=authorSettings||null;
 let relayBusy=false;
 let disposed=false;
 const alive=()=>!disposed&&host.isConnected;

 async function loadSettingsOnce(){
  if(!backendOnline)return;
  try{
   const data=await authorJSON('/api/ai/settings');
   if(!alive())return;
   settingsCache=data.settings||data;
   renderDesk();
  }catch{}
 }

 function currentChapterObj(){
  return state.chapters.find(c=>c.id===selectedChapterId)||state.chapters[0]||null;
 }

 async function runLore(ch,sess){
  sess.roles.lore={state:'running',memo:'',error:''};renderDesk();
  try{
   let contextPack=null,consistencyReport=null;
   if(backendOnline){
    const [ctxRes,conRes]=await Promise.all([
     authorJSON(`/api/context?chapter_id=${encodeURIComponent(ch.id)}&task=continue`).catch(()=>null),
     authorJSON('/api/consistency').catch(()=>null)
    ]);
    contextPack=ctxRes;consistencyReport=conRes;
   }
   if(!alive())return false;
   const memo=MoyuStudioMultiAgent.buildLoreChecklist({
    chapter:ch,contextPack,consistencyReport,records:state.records,plot:state.plot,memory:state.memory
   });
   sess.roles.lore={state:'done',memo,error:''};renderDesk();
   return true;
  }catch(error){
   sess.roles.lore={state:'error',memo:sess.roles.lore.memo||'',error:error.message};renderDesk();
   return false;
  }
 }

 async function runPlanner(ch,sess,cfg){
  sess.roles.planner={state:'running',memo:sess.roles.planner.memo||'',error:''};renderDesk();
  try{
   const preset=MoyuStudioMultiAgent.getPreset(cfg.presetId);
   const persona=MoyuStudioMultiAgent.effectivePersona('planner',cfg);
   const loreHint=sess.roles.lore.memo?`\n参考设定管家核查：\n${sess.roles.lore.memo.slice(0,650)}`:'';
   const extra=sess.extraNote?`\n作者额外要求：${sess.extraNote.slice(0,260)}`:'';
   const instruction=`你现在担任【策划总编】（流派：${preset.name}）。职责要求：${persona}\n请为《${ch.title}》设计清晰的场景施工图（严格返回 pov、location、goal、obstacle、exit 等 JSON 字段）。${ch.chapter_goal?`\n原定本章目标：${ch.chapter_goal}`:''}${loreHint}${extra}`;
   const res=await authorMultiAgentEnqueueAndWait('scene',ch,instruction,{responseFormat:'json',alive});
   if(!res||!alive())return false;
   if(aiDraft?.job_id===res.job.id||aiDraft?.task==='scene')aiDraft=null;
   const formatted=MoyuStudioMultiAgent.formatPlannerOutput(res.job.result,ch);
   sess.plannerFields=formatted.fields;
   sess.roles.planner={state:'done',memo:formatted.memo,error:''};renderDesk();
   return true;
  }catch(error){
   sess.roles.planner={state:'error',memo:sess.roles.planner.memo||'',error:error.message};renderDesk();
   return false;
  }
 }

 async function runWriter(ch,sess,cfg){
  sess.roles.writer={state:'running',memo:sess.roles.writer.memo||'',error:'',chars:0};renderDesk();
  try{
   const preset=MoyuStudioMultiAgent.getPreset(cfg.presetId);
   const instruction=MoyuStudioMultiAgent.composeWriterInstruction({
    preset,
    customPersona:MoyuStudioMultiAgent.effectivePersona('writer',cfg),
    plannerMemo:sess.roles.planner.memo,
    loreMemo:sess.roles.lore.memo,
    chapter:ch,
    extraNote:sess.extraNote
   });
   const res=await authorMultiAgentEnqueueAndWait('continue',ch,instruction,{
    responseFormat:'text',budgeted:Boolean(cfg.longChapter),alive,
    onStream:text=>{
     sess.roles.writer.memo=text;
     sess.roles.writer.liveProgress=`实时流式写作中 · 已吐字 ${MoyuStudioTypesetter.countNetChars(text).toLocaleString()} 字`;
     const ta=host.querySelector('[data-ma-memo="writer"]');if(ta)ta.value=text;
     const lp=host.querySelector('[data-ma-writer-live]');if(lp)lp.textContent=sess.roles.writer.liveProgress;
    },
    onProgress:({job:j,elapsedSec})=>{
     const p=j.progress;
     const label=p&&Number(p.rounds_completed||p.round||0)>0
      ?`长章续写第 ${p.rounds_completed||p.round} 轮 · 已生成 ${Number(p.characters||0).toLocaleString()}/${Number(p.target_characters||3000).toLocaleString()} 字 · ${elapsedSec}s`
      :`执笔作家创作中… 已耗时 ${elapsedSec}s`;
     sess.roles.writer.liveProgress=label;
     const lp=host.querySelector('[data-ma-writer-live]');if(lp)lp.textContent=label;
    }
   });
   if(!res||!alive())return false;
   const text=String(res.job.result?.structured?.content||res.job.result?.text||'').trim();
   if(!text)throw new Error('执笔作家未返回有效正文内容');
   if(typeof jobSources!=='undefined'&&res.job.id&&res.source)jobSources.set(res.job.id,res.source);
   const received=typeof receiveCandidateJob==='function'?receiveCandidateJob(res.job):null;
   const draft=received||{
    ...(res.job.result||{}),
    task:'continue',text,originalText:text,model:res.job.model||aiStatus.model,
    ai_run_id:res.job.ai_run_id,job_id:res.job.id,source:res.job.source||res.source,
    complete:true,decision:'pending',last_seq:1,
    budgeted_continuation:res.job.budgeted_continuation||null,progress:res.job.progress||null
   };
   candidateStore.set(draft.ai_run_id,draft);persistCandidates();
   aiDraft=draft;aiRunId=draft.ai_run_id;
   if(typeof rememberCandidateView==='function')rememberCandidateView(draft);
   if(activeChapter===ch.id&&view==='editor')displayCandidate(draft);
   const chars=Array.from(text.replace(/\s/g,'')).length;
   const prevScore=typeof sess.editorialAudit?.total_score==='number'?sess.editorialAudit.total_score:null;
   const localAudit=typeof MoyuStudioEditorialAudit!=='undefined'
    ?MoyuStudioEditorialAudit.evaluateLocal(text,{task:'continue',chapter:ch,previousScore:prevScore})
    :null;
   if(localAudit){
    sess.editorialAudit=localAudit;
    draft._editorialAudit=localAudit;
    if(typeof MoyuStudioEditorialAudit!=='undefined'){
     MoyuStudioEditorialAudit.enrichFromServer(draft,{chapter:ch,previousScore:prevScore},serverAudit=>{
      if(!alive())return;
      sess.editorialAudit=serverAudit;
      draft._editorialAudit=serverAudit;
      renderDesk();
     });
    }
    const briefLines=[
     `【小编初审】${localAudit.junior_editor.summary}`,
     `【主编终审】${localAudit.total_score} 分（${localAudit.grade}级 · ${localAudit.grade_label}）— ${localAudit.chief_editor.comment}`,
     ...(localAudit.combined_checklist||[]).slice(0,4).map((it,idx)=>`${idx+1}. ${it.badge}${it.title}：${it.directive}`)
    ];
    if(!sess.roles.critic?.memo||sess.roles.critic?.autoDualAudit){
     sess.roles.critic={
      state:'done',memo:briefLines.join('\n'),error:'',
      issuesCount:(localAudit.combined_checklist||[]).filter(i=>i.default_checked).length,
      hasNativeReview:false,mode:'dual_audit',fallbackNote:'',autoDualAudit:true
     };
    }
   }
   sess.roles.writer={state:'done',memo:text,error:'',chars,aiRunId:draft.ai_run_id};renderDesk();
   toast(localAudit
    ?`执笔作家已交稿（${chars.toLocaleString()} 字）· 小编+主编双审 ${localAudit.total_score} 分（${localAudit.grade}级）`
    :`执笔作家已交稿（${chars.toLocaleString()} 字），可点下方「审阅并采纳本章正文」`);
   return true;
  }catch(error){
   sess.roles.writer={state:'error',memo:sess.roles.writer.memo||'',error:error.message,chars:0};renderDesk();
   return false;
  }
 }

 async function runCritic(ch,sess,cfg){
  const fresh=chapter(ch.id)||ch;
  const bodyChars=Array.from(String(fresh.body||'').replace(/\s/g,'')).length;
  if(bodyChars<60){
   sess.roles.critic={state:'error',memo:sess.roles.critic.memo||'',error:'请先采纳或写出至少 60 字正文，再请毒舌主编审稿。',issuesCount:0,hasNativeReview:false,fallbackNote:''};
   renderDesk();return false;
  }
  const preset=MoyuStudioMultiAgent.getPreset(cfg.presetId);
  const persona=MoyuStudioMultiAgent.effectivePersona('critic',cfg);
  const runFastCheck=async(fallbackUsed)=>{
   const fastInst=MoyuStudioMultiAgent.composeCriticInstruction({preset,customPersona:persona,chapterTitle:fresh.title,fastMode:true});
   const res=await authorMultiAgentEnqueueAndWait('check',fresh,fastInst,{responseFormat:'json',alive});
   if(!res||!alive())return false;
   if(aiDraft?.job_id===res.job.id||aiDraft?.task==='check')aiDraft=null;
   const formatted=MoyuStudioMultiAgent.formatCriticOutput(res.job.result,{mode:'check',fallbackUsed});
   sess.roles.critic={
    state:'done',
    memo:formatted.memo,
    error:'',
    issuesCount:formatted.issuesCount,
    hasNativeReview:false,
    mode:'check',
    fallbackNote:fallbackUsed?'严格审稿因思考模型截断/超限已自动切入轻量快审；建议勾选上方「⚡ 思考模型快审」下次直达。':''
   };
   renderDesk();
   toast(fallbackUsed?'已自动切换为轻量快审并完成审稿':'毒舌主编已完成轻量快审');
   return true;
  };
  sess.roles.critic={state:'running',memo:sess.roles.critic.memo||'',error:'',issuesCount:0,hasNativeReview:false,fallbackNote:''};renderDesk();
  if(cfg.criticFast){
   try{return await runFastCheck(false)}
   catch(error){
    sess.roles.critic={state:'error',memo:sess.roles.critic.memo||'',error:error.message,issuesCount:0,hasNativeReview:false,fallbackNote:''};renderDesk();
    return false;
   }
  }
  try{
   const strictInst=MoyuStudioMultiAgent.composeCriticInstruction({preset,customPersona:persona,chapterTitle:fresh.title,fastMode:false});
   const res=await authorMultiAgentEnqueueAndWait('semantic_review',fresh,strictInst,{responseFormat:'json',alive});
   if(!res||!alive())return false;
   if(aiDraft?.job_id===res.job.id||aiDraft?.task==='semantic_review')aiDraft=null;
   const formatted=MoyuStudioMultiAgent.formatCriticOutput(res.job.result,{mode:'semantic_review',fallbackUsed:false});
   sess.roles.critic={state:'done',memo:formatted.memo,error:'',issuesCount:formatted.issuesCount,hasNativeReview:formatted.hasNativeReview,mode:formatted.mode,fallbackNote:''};renderDesk();
   toast('毒舌主编已完成审稿');
   return true;
  }catch(error){
   if(alive()&&MoyuStudioMultiAgent.shouldFallbackCriticError(error.message)){
    sess.roles.critic={state:'running',memo:'严格审稿触发思考模型截断/超限，正在自动切换为「⚡ 轻量快审」重试…',error:'',issuesCount:0,hasNativeReview:false,fallbackNote:''};
    renderDesk();
    toast('严格审稿遇思考模型截断/超限，自动切入轻量快审…');
    try{return await runFastCheck(true)}
    catch(fallbackError){
     sess.roles.critic={state:'error',memo:'',error:`严格审稿失败（${error.message}），自动降级轻量快审仍未成功：${fallbackError.message}`,issuesCount:0,hasNativeReview:false,fallbackNote:''};
     renderDesk();return false;
    }
   }
   sess.roles.critic={state:'error',memo:sess.roles.critic.memo||'',error:error.message,issuesCount:0,hasNativeReview:false,fallbackNote:''};renderDesk();
   return false;
  }
 }

 async function runFullRelay(){
  const ch=currentChapterObj();if(!ch||relayBusy)return;
  const cfg=MoyuStudioMultiAgent.loadConfig();
  const sess=authorMultiAgentSessionFor(ch.id);
  relayBusy=true;renderDesk();
  try{
   await runLore(ch,sess);
   if(!alive())return;
   const planOk=await runPlanner(ch,sess,cfg);
   if(!planOk||!alive())return;
   await runWriter(ch,sess,cfg);
  }finally{
   relayBusy=false;if(alive())renderDesk();
  }
 }

 function renderDesk(){
  const cfg=MoyuStudioMultiAgent.loadConfig();
  const ch=currentChapterObj();
  const sess=authorMultiAgentSessionFor(ch?.id||'none');
  const statusLabel={idle:'待命',running:'工作中…',done:'已交稿',error:'待处理'};
  const bodyChars=Array.from(String(ch?.body||'').replace(/\s/g,'')).length;
  const hasReadyDraft=Boolean(ch&&aiDraft&&aiDraft.task==='continue'&&aiDraft.source?.chapter_id===ch.id&&aiDraft.complete&&aiDraft.decision==='pending');
  const chapterOptions=state.chapters.map((c,i)=>`<option value="${safeId(c.id)}" ${c.id===ch?.id?'selected':''}>第 ${i+1} 章 · ${esc(c.title)}（${Array.from(String(c.body||'').replace(/\s/g,'')).length}字）</option>`).join('')||'<option value="">请先创建章节</option>';
  const presetButtons=MoyuStudioMultiAgent.TEAM_PRESETS.map(p=>`<button type="button" class="studio-ma-preset-btn" data-ma-preset="${esc(p.id)}" aria-pressed="${cfg.presetId===p.id}" title="${esc(p.tagline)}">${esc(p.name)}</button>`).join('');
  const cardsHtml=MoyuStudioMultiAgent.ROLES.map(role=>{
   const rs=sess.roles[role.id]||{state:'idle',memo:'',error:''};
   const modelInfo=MoyuStudioMultiAgent.resolveRoleModel(role.id,settingsCache||aiStatus,{criticFast:cfg.criticFast});
   const personaVal=MoyuStudioMultiAgent.effectivePersona(role.id,cfg);
   let extraAction='';
   if(role.id==='planner'&&sess.plannerFields&&rs.state==='done'){
    extraAction=`<button type="button" class="ghost-btn" data-ma-sync-plan>写入本章任务卡</button>`;
   }else if(role.id==='writer'&&hasReadyDraft){
    extraAction=`<button type="button" class="primary-btn" data-ma-adopt>✓ 审阅并采纳</button>`;
   }else if(role.id==='critic'&&rs.state==='done'&&rs.memo){
    extraAction=`${rs.hasNativeReview?`<button type="button" class="ghost-btn" data-ma-open-review>📋 签收审稿意见</button>`:''}<button type="button" class="ghost-btn" data-ma-critic-to-chat>✦ 送灵感助手精修</button>`;
   }
   const criticModeToggle=role.id==='critic'?`<label class="studio-ma-fast-toggle" title="DeepSeek / GLM / Qwen / MiniMax 等强思考模型建议勾选，跳过超长逐字引证校验，直接快审出意见"><input type="checkbox" data-ma-critic-fast ${cfg.criticFast?'checked':''}><span>⚡ 思考模型快审（防深度思考截断）</span></label>`:'';
   return `<article class="studio-ma-card" data-role="${role.id}" data-state="${rs.state}">
    <div class="studio-ma-card-head">
     <div class="studio-ma-role-badge"><span>${role.icon}</span><strong>${esc(role.name)}</strong></div>
     <span class="studio-ma-status-pill">${esc(statusLabel[rs.state]||'待命')}</span>
    </div>
    <div class="studio-ma-model-tag" title="可在「模型与风格 → 按用途选择模型」为每个角色单独指定模型">${esc(modelInfo.label)}</div>
    ${role.id==='writer'&&rs.state==='running'?`<div class="studio-ma-live-progress" data-ma-writer-live>${esc(rs.liveProgress||'执笔作家准备动笔…')}</div>`:''}
    <p class="studio-ma-role-desc">${esc(role.desc)}</p>
    ${criticModeToggle}
    <div class="studio-ma-memo">
     <textarea rows="${role.id==='writer'?5:4}" data-ma-memo="${role.id}" placeholder="${role.id==='lore'?'点击下方按钮即可 0 费用自动生成本章设定铁律…':role.id==='writer'?'等待执笔作家交稿（可直接查看或作为下一棒依据）…':'交接便签会显示在这里，支持直接修改后再传给下一位专家…'}">${esc(rs.memo||'')}</textarea>
    </div>
    ${rs.fallbackNote?`<p class="studio-ma-fallback-note">${esc(rs.fallbackNote)}</p>`:''}
    ${rs.error?`<p class="form-error" role="alert">${esc(rs.error)}</p>`:''}
    <details class="studio-ma-persona"><summary>微调「${esc(role.name)}」专属要求</summary>
     <textarea rows="2" data-ma-persona="${role.id}" maxlength="400">${esc(personaVal)}</textarea>
    </details>
    <div class="studio-ma-card-foot">
     <button type="button" class="ghost-btn" data-ma-run="${role.id}" ${relayBusy||!ch?'disabled':''}>▶ 仅跑${esc(role.name)}</button>
     ${extraAction}
    </div>
   </article>`;
  }).join('');

  const steps=MoyuStudioMultiAgent.computePipelineSteps({sess,bodyChars,hasReadyDraft,chapter:ch});
  const pipelineHtml=`<div class="studio-ma-pipeline-row">
   <div class="studio-ma-pipeline" aria-label="编辑部连写进度">${steps.map(s=>`<span class="studio-ma-step" data-step-id="${s.id}" data-step-state="${s.state}"><b class="studio-ma-step-num">${s.num}</b><span>${esc(s.label)}</span></span>`).join('')}</div>
   <span class="studio-ma-streak-pill" data-ma-streak>本轮连写 ${authorMultiAgentRelayStats.chaptersDone} 章 · 累计 ${authorMultiAgentRelayStats.wordsWritten.toLocaleString()} 字</span>
  </div>`;
  const bannerHtml=authorMultiAgentRelayStats.lastBanner?`<div class="studio-ma-handoff-banner" data-ma-handoff-banner><span>${esc(authorMultiAgentRelayStats.lastBanner)}</span><button type="button" class="ghost-btn" data-ma-dismiss-banner>知道了</button></div>`:'';
  host.innerHTML=`<div class="studio-ma-header">
   <div class="studio-ma-header-left">
    <h3>🤖 多智能体写作编辑部</h3>
    <p class="modal-help">4 位分工专家依次接力：设定管家核红线（0 费用）→ 策划总编出施工图 → 执笔作家写正文 → 毒舌主编审稿精修。</p>
   </div>
   <div class="studio-ma-header-controls">
    <select class="studio-ma-chapter-select" data-ma-chapter aria-label="选择协作章节">${chapterOptions}</select>
    <button type="button" class="ghost-btn" data-ma-voice>🎨 文风与去AI味</button>
    <button type="button" class="ghost-btn" data-ma-ab-pk ${relayBusy||!ch?'disabled':''}>🎲 双版PK</button>
    <button type="button" class="ghost-btn" data-ma-batch-open ${relayBusy?'disabled':''}>📚 多章连写队列</button>
    <button type="button" class="ghost-btn" data-ma-model-settings>⚙️ 分配各角色模型</button>
   </div>
  </div>
  ${pipelineHtml}
  ${bannerHtml}
  <div class="studio-ma-preset-bar" role="group" aria-label="编辑部流派预设">${presetButtons}</div>
  <div class="studio-ma-extra-row">
   <input type="text" data-ma-extra value="${esc(sess.extraNote||'')}" maxlength="260" placeholder="可选：给本轮 4 人编辑部一句总指示（如：重点写林岚和船长在雾里的心理博弈）">
   <label class="studio-autopilot-toggle" title="执笔作家开启多轮字数预算，目标约 3,000 字"><input type="checkbox" data-ma-long ${cfg.longChapter?'checked':''}><span>执笔约3000字长章</span></label>
  </div>
  <div class="studio-ma-grid">${cardsHtml}</div>
  <div class="studio-ma-audit-host" data-ma-audit-host>${sess.editorialAudit&&typeof MoyuStudioEditorialAudit!=='undefined'?MoyuStudioEditorialAudit.renderScorecardHTML(sess.editorialAudit,{context:'multi_agent',hasDraft:hasReadyDraft,canAdopt:hasReadyDraft}):''}</div>
  <div class="studio-ma-footer-bar">
   <div class="studio-ma-footer-info">${ch?`当前章节：<strong>${esc(ch.title)}</strong>（正文 ${bodyChars.toLocaleString()} 字）· 接力前三棒消耗 2 次模型调用（未连模型时走离线演练）`:'请先建立章节或用「✨ 一键开书向导」建书'}</div>
   <div class="studio-ma-footer-actions">
    <button type="button" class="primary-btn" data-ma-relay ${relayBusy||!ch?'disabled':''}>${relayBusy?'编辑部接力写作中…':'🚀 启动 4 智能体接力写本章'}</button>
    ${hasReadyDraft?`<button type="button" class="primary-btn" data-ma-adopt>✓ 本页审阅并采纳</button>`:''}
    ${bodyChars>=60?`<button type="button" class="ghost-btn" data-ma-run="critic" ${relayBusy?'disabled':''}>🔍 毒舌主编审稿</button><button type="button" class="ghost-btn" data-ma-finish-stay ${relayBusy?'disabled':''} title="归档本章后直接把编辑部切到下一章，无需跳页继续连写">⚡ 归档并留本台连写</button><button type="button" class="ghost-btn" data-ma-finish ${relayBusy?'disabled':''}>→ 归档并去正文写下一章</button>`:''}
    ${ch&&view!=='editor'?`<button type="button" class="ghost-btn" data-ma-open-editor>📝 去正文精修</button>`:''}
   </div>
  </div>`;

  host.querySelector('[data-ma-chapter]')?.addEventListener('change',e=>{selectedChapterId=e.target.value;renderDesk()});
  host.querySelector('[data-ma-model-settings]')?.addEventListener('click',()=>{if(onCloseModal)onCloseModal();authorOpenWorkspaceSettings()});
  host.querySelectorAll('[data-ma-preset]').forEach(btn=>btn.onclick=()=>{
   const next=MoyuStudioMultiAgent.loadConfig();next.presetId=btn.dataset.maPreset;next.personas={};
   MoyuStudioMultiAgent.saveConfig(next);renderDesk();toast(`已切换编辑部流派：${MoyuStudioMultiAgent.getPreset(next.presetId).name}`);
  });
  host.querySelector('[data-ma-extra]')?.addEventListener('input',e=>{sess.extraNote=e.target.value});
  host.querySelector('[data-ma-long]')?.addEventListener('change',e=>{
   const next=MoyuStudioMultiAgent.loadConfig();next.longChapter=e.target.checked;MoyuStudioMultiAgent.saveConfig(next);
  });
  host.querySelector('[data-ma-critic-fast]')?.addEventListener('change',e=>{
   const next=MoyuStudioMultiAgent.loadConfig();next.criticFast=e.target.checked;MoyuStudioMultiAgent.saveConfig(next);
   renderDesk();toast(next.criticFast?'毒舌主编已切换为「思考模型快审」':'毒舌主编已切回「严格审稿（截断时自动降级）」');
  });
  host.querySelectorAll('[data-ma-memo]').forEach(area=>area.addEventListener('input',e=>{
   const roleId=e.target.dataset.maMemo;
   if(sess.roles[roleId])sess.roles[roleId].memo=e.target.value;
  }));
  host.querySelectorAll('[data-ma-persona]').forEach(area=>area.addEventListener('change',e=>{
   const roleId=e.target.dataset.maPersona;
   const next=MoyuStudioMultiAgent.loadConfig();next.personas={...next.personas,[roleId]:e.target.value.trim()};
   MoyuStudioMultiAgent.saveConfig(next);toast('角色专属要求已保存在本机');
  }));
  host.querySelector('[data-ma-relay]')?.addEventListener('click',runFullRelay);
  host.querySelector('[data-ma-voice]')?.addEventListener('click',()=>{if(typeof authorOpenVoiceProfileModal==='function')authorOpenVoiceProfileModal()});
  host.querySelector('[data-ma-ab-pk]')?.addEventListener('click',()=>{
   const target=currentChapterObj();if(!target)return;
   if(typeof authorOpenABCompareModal==='function')authorOpenABCompareModal({mode:'chapter',chapterObj:target,onApplied:()=>{if(alive())renderDesk()}});
  });
  host.querySelector('[data-ma-batch-open]')?.addEventListener('click',()=>{
   if(typeof authorOpenBatchRunnerModal==='function')authorOpenBatchRunnerModal({onUpdated:()=>{if(alive())renderDesk()}});
  });
  host.querySelectorAll('[data-ma-run]').forEach(btn=>btn.addEventListener('click',async()=>{
   const target=currentChapterObj();if(!target||relayBusy)return;
   const roleId=btn.dataset.maRun,latestCfg=MoyuStudioMultiAgent.loadConfig();
   relayBusy=true;renderDesk();
   try{
    if(roleId==='lore')await runLore(target,sess);
    else if(roleId==='planner')await runPlanner(target,sess,latestCfg);
    else if(roleId==='writer')await runWriter(target,sess,latestCfg);
    else if(roleId==='critic')await runCritic(target,sess,latestCfg);
   }finally{relayBusy=false;if(alive())renderDesk()}
  }));
  host.querySelector('[data-ma-sync-plan]')?.addEventListener('click',async()=>{
   const target=currentChapterObj();if(!target||!sess.plannerFields)return;
   if(sess.plannerFields.pov)target.pov=sess.plannerFields.pov;
   if(sess.plannerFields.chapter_goal)target.chapter_goal=sess.plannerFields.chapter_goal;
   if(sess.plannerFields.scene_plan)target.scene_plan=sess.plannerFields.scene_plan;
   if(sess.plannerFields.hook)target.hook=sess.plannerFields.hook;
   save();if(backendOnline)await syncBackend().catch(()=>{});
   toast('总编分场施工图已同步到本章任务卡');
  });
  host.querySelector('[data-ma-dismiss-banner]')?.addEventListener('click',()=>{authorMultiAgentRelayStats.lastBanner='';renderDesk()});
  host.querySelector('[data-ma-open-editor]')?.addEventListener('click',()=>{
   const target=currentChapterObj();if(!target)return;
   if(onCloseModal)onCloseModal();
   activeChapter=target.id;storage.set(cacheKey(':active'),target.id);
   view='editor';render();
  });
  host.querySelectorAll('[data-ma-adopt]').forEach(btn=>btn.addEventListener('click',()=>{
   const target=currentChapterObj();if(!target)return;
   const savedDraft=(sess.roles.writer?.aiRunId&&candidateStore.get(sess.roles.writer.aiRunId))||aiDraft;
   if(!savedDraft)return toast('请先运行执笔作家生成候选正文');
   activeChapter=target.id;storage.set(cacheKey(':active'),target.id);
   aiDraft=savedDraft;aiRunId=savedDraft.ai_run_id;
   if(typeof showCandidateDifference==='function'){
    showCandidateDifference(savedDraft,{
     onApplied:({chosenText})=>{
      authorMultiAgentRelayStats.wordsWritten+=Array.from(String(chosenText||'').replace(/\s/g,'')).length;
      if(alive())renderDesk();
     }
    });
    return;
   }
   if(onCloseModal)onCloseModal();
   if(view!=='editor'){view='editor';render()}
   authorRevealWorkbenchSection('workbenchCandidateSection');
   displayCandidate(savedDraft);
   document.querySelector('#aiAdopt')?.click();
  }));
  host.querySelector('[data-ma-open-review]')?.addEventListener('click',()=>{
   const target=currentChapterObj();if(!target)return;
   if(onCloseModal)onCloseModal();
   activeChapter=target.id;storage.set(cacheKey(':active'),target.id);
   if(view!=='editor'){view='editor';render()}
   actions.reviewChapter();
  });
  host.querySelector('[data-ma-critic-to-chat]')?.addEventListener('click',()=>{
   const target=currentChapterObj();
   const prompt=MoyuStudioMultiAgent.composeRevisionPrompt(sess.roles.critic.memo,target?.title||'当前章节');
   if(globalThis.MoyuAgentChat?.fillDraft?.(prompt,{replace:false}))toast('已把毒舌主编审稿意见带入右侧灵感助手');
   else toast('灵感助手暂不可用');
  });
  const maAuditHost=host.querySelector('[data-ma-audit-host]');
  if(maAuditHost&&sess.editorialAudit&&typeof MoyuStudioEditorialAudit!=='undefined'){
   MoyuStudioEditorialAudit.bindScorecardEvents(maAuditHost,sess.editorialAudit,{
    context:'multi_agent',
    onRewrite:async({notes,audit})=>{
     const target=currentChapterObj();if(!target||relayBusy)return;
     const latestCfg=MoyuStudioMultiAgent.loadConfig();
     sess.extraNote=notes.slice(0,260);
     sess.roles.critic={...(sess.roles.critic||{}),state:'done',memo:notes,autoDualAudit:true};
     sess.roles.lore={...(sess.roles.lore||{}),memo:[sess.roles.lore?.memo||'',`【上稿 ${audit.total_score} 分退稿重修指令】\n${notes}`].filter(Boolean).join('\n\n').slice(0,1200)};
     relayBusy=true;renderDesk();
     toast(`已按小编+主编审核意见打回执笔作家重修（上稿 ${audit.total_score} 分）…`);
     try{await runWriter(target,sess,latestCfg)}
     finally{relayBusy=false;if(alive())renderDesk()}
    },
    onDeepLLM:async()=>{
     const target=currentChapterObj();if(!target||relayBusy)return;
     const latestCfg=MoyuStudioMultiAgent.loadConfig();
     relayBusy=true;renderDesk();
     try{await runCritic(target,sess,latestCfg)}
     finally{relayBusy=false;if(alive())renderDesk()}
    },
    onAdopt:()=>host.querySelector('[data-ma-adopt]')?.click()
   });
  }
  const handleFinish=async stayInView=>{
   const target=currentChapterObj();if(!target)return;
   if(!stayInView&&onCloseModal)onCloseModal();
   activeChapter=target.id;storage.set(cacheKey(':active'),target.id);
   if(!stayInView&&view!=='editor'){view='editor';render()}
   const idx=state.chapters.findIndex(item=>item.id===target.id);
   const prev=idx>0?state.chapters[idx-1]:null;
   let patched=false;
   if(!String(target.chapter_goal||'').trim()){target.chapter_goal=`完成《${target.title||'本章'}》核心剧情推进`;patched=true}
   if(!String(target.scene_plan||'').trim()){target.scene_plan=sess.roles.planner.memo||target.chapter_goal;patched=true}
   if(!String(target.pov||'').trim()){target.pov=prev?.pov||state.records.find(r=>r.type==='人物')?.name||'主角';patched=true}
   if(patched){save();if(backendOnline)await syncBackend().catch(()=>{})}
   const res=await actions.finishChapter({stayInView});
   if(res?.ok&&res.nextChapter){
    authorMultiAgentRelayStats.chaptersDone+=1;
    if(stayInView){
     selectedChapterId=res.nextChapter.id;
     authorMultiAgentRelayStats.lastBanner=`✅ 《${target.title}》已归档！已自动切换至《${res.nextChapter.title}》，点击「🚀 启动 4 智能体接力写本章」即可连写下一章。`;
     if(alive())renderDesk();
    }
    return;
   }
   if(chapter(target.id)?.status!=='完成'&&sess.roles.critic?.hasNativeReview&&sess.roles.critic?.issuesCount>0){
    if(onCloseModal)onCloseModal();
    if(view!=='editor'){view='editor';render()}
    actions.reviewChapter();
    toast('毒舌主编有待签收的审稿意见，请在弹窗处理后再归档');
   }
  };
  host.querySelector('[data-ma-finish-stay]')?.addEventListener('click',()=>handleFinish(true));
  host.querySelector('[data-ma-finish]')?.addEventListener('click',()=>handleFinish(false));
 }

 renderDesk();
 loadSettingsOnce();
 return ()=>{disposed=true};
}

function authorOpenMultiAgentModal(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-ma-modal">
  <div class="studio-wiz-head"><div><h3>🤖 多智能体编辑部 · 本章接力工作台</h3><p class="modal-help">关闭本窗不会丢失正文与光标位置；4 位专家交接便签会自动保留在本章。</p></div><button type="button" class="icon-btn" data-ma-modal-close aria-label="关闭编辑部窗口">×</button></div>
  <div class="studio-ma-modal-body"><div data-ma-modal-host></div></div>
 </div>`;
 document.body.append(wrap);
 const close=()=>{dispose?.();wrap.remove()};
 const dispose=authorMountMultiAgentDesk(wrap.querySelector('[data-ma-modal-host]'),{initialChapterId:activeChapter,onCloseModal:close});
 wrap.querySelector('[data-ma-modal-close]')?.addEventListener('click',close);
}

/* ========== Studio 第一阶段核心引擎：排版/导出/敏感词/起名/朗读/回收站 ========== */
const MoyuStudioTypesetter=(()=>{
 const GOAL_PREFIX='moyu.studio.chapterGoal.';
 const PREF_KEY='moyu.studio.craftPrefs';
 const DEFAULT_PREFS={autoIndent:true,typewriterScroll:false,zenMode:false};
 function readPrefs(){
  try{const raw=JSON.parse(localStorage.getItem(PREF_KEY)||'{}');return {...DEFAULT_PREFS,...(raw&&typeof raw==='object'?raw:{})}}catch{return {...DEFAULT_PREFS}}
 }
 function savePrefs(patch){
  const next={...readPrefs(),...(patch||{})};
  try{localStorage.setItem(PREF_KEY,JSON.stringify(next))}catch{}
  return next;
 }
 function getChapterGoal(pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{const n=Number(localStorage.getItem(GOAL_PREFIX+pid));return Number.isFinite(n)&&n>=300&&n<=50000?Math.round(n):3000}catch{return 3000}
 }
 function setChapterGoal(val,pid=typeof requestedProject==='string'?requestedProject:'default'){
  const n=Math.max(300,Math.min(50000,Math.round(Number(val)||3000)));
  try{localStorage.setItem(GOAL_PREFIX+pid,String(n))}catch{}
  return n;
 }
 function fixStraightQuotes(line){
  let open=true;
  return line.replace(/"/g,()=>{const q=open?'“':'”';open=!open;return q});
 }
 function formatNovelBody(text,{indent=true,fixQuotes=true,fixEllipsisDash=true}={}){
  const normalized=String(text||'').replace(/\r\n/g,'\n').replace(/\r/g,'\n');
  const rawLines=normalized.split('\n');
  const out=[];
  let blankStreak=0;
  for(const raw of rawLines){
   let line=raw.replace(/[ \t\u00a0]+$/g,'');
   const trimmed=line.replace(/^[ \t\u00a0\u3000]+/,'');
   if(!trimmed){
    blankStreak+=1;
    if(blankStreak===1&&out.length)out.push('');
    continue;
   }
   blankStreak=0;
   const isSpecial=/^(#{1,6}\s|>|\*\*\*|---|___)/.test(trimmed);
   let next=trimmed;
   if(!isSpecial){
    if(fixEllipsisDash)next=next.replace(/\.{3,}/g,'……').replace(/(?<!-)--(?!-)/g,'——');
    if(fixQuotes&&/[\u4e00-\u9fff]/.test(next)&&(next.match(/"/g)||[]).length>=2)next=fixStraightQuotes(next);
    if(indent)next='\u3000\u3000'+next;
   }
   out.push(next);
  }
  while(out.length&&out[out.length-1]==='')out.pop();
  return out.join('\n');
 }
 function countNetChars(text){return Array.from(String(text||'').replace(/\s/g,'')).length}
 return {readPrefs,savePrefs,getChapterGoal,setChapterGoal,formatNovelBody,countNetChars};
})();
globalThis.MoyuStudioTypesetter=MoyuStudioTypesetter;

const MoyuStudioPublisher=(()=>{
 const CRC_TABLE=(()=>{
  const table=new Uint32Array(256);
  for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);table[n]=c>>>0}
  return table;
 })();
 function crc32(bytes){
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++)crc=CRC_TABLE[(crc^bytes[i])&0xff]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
 }
 function buildZipStore(entries){
  const enc=new TextEncoder();
  const files=entries.map(e=>({
   nameBytes:enc.encode(String(e.name||'file.txt')),
   data:e.data instanceof Uint8Array?e.data:enc.encode(String(e.data||''))
  }));
  const locals=[],centrals=[];
  let offset=0;
  for(const f of files){
   const crc=crc32(f.data),len=f.data.length,nlen=f.nameBytes.length;
   const lh=new Uint8Array(30+nlen);const lv=new DataView(lh.buffer);
   lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x0800,true);lv.setUint16(8,0,true);
   lv.setUint32(14,crc,true);lv.setUint32(18,len,true);lv.setUint32(22,len,true);lv.setUint16(26,nlen,true);
   lh.set(f.nameBytes,30);
   locals.push(lh,f.data);
   const ch=new Uint8Array(46+nlen);const cv=new DataView(ch.buffer);
   cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x0800,true);
   cv.setUint32(16,crc,true);cv.setUint32(20,len,true);cv.setUint32(24,len,true);cv.setUint16(28,nlen,true);
   cv.setUint32(42,offset,true);
   ch.set(f.nameBytes,46);
   centrals.push(ch);
   offset+=lh.length+len;
  }
  const centralSize=centrals.reduce((s,b)=>s+b.length,0);
  const eocd=new Uint8Array(22);const ev=new DataView(eocd.buffer);
  ev.setUint32(0,0x06054b50,true);ev.setUint16(8,files.length,true);ev.setUint16(10,files.length,true);
  ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
  const total=offset+centralSize+22;
  const out=new Uint8Array(total);
  let pos=0;
  for(const part of [...locals,...centrals,eocd]){out.set(part,pos);pos+=part.length}
  return out;
 }
 function cleanProseParagraphs(body){
  return String(body||'').replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n').map(raw=>{
   let line=raw.trim().replace(/^[\u3000\s]+/,'');
   if(!line)return '';
   if(/^(\*\*\*|---|___)$/.test(line))return '* * *';
   if(line.startsWith('>'))line=line.replace(/^>+\s*/,'');
   line=line.replace(/\*\*([^*]+)\*\*/g,'$1').replace(/^#{1,6}\s+/,'');
   return line.trim();
  }).filter(Boolean);
 }
 function toPlatformPlainText(ch,{includeTitle=false,indent=true}={}){
  const paras=cleanProseParagraphs(ch?.body||'');
  const lines=paras.map(p=>p==='* * *'?p:(indent?'\u3000\u3000'+p:p));
  const body=lines.join('\n\n');
  const netChars=paras.reduce((sum,p)=>sum+Array.from(p.replace(/\s/g,'')).length,0);
  const text=includeTitle&&ch?.title?`${String(ch.title).trim()}\n\n${body}`:body;
  return {text,netChars,paragraphCount:paras.length};
 }
 function buildFullTxt(project,chapters){
  const title=String(project?.title||'未命名作品').trim();
  const summary=String(project?.summary||'').trim();
  const blocks=[`《${title}》`];
  if(summary)blocks.push(`简介：${summary}`);
  blocks.push('='.repeat(32));
  (chapters||[]).forEach((ch,idx)=>{
   const chTitle=String(ch?.title||`第${idx+1}章`).trim();
   const formatted=toPlatformPlainText(ch,{includeTitle:false,indent:true});
   blocks.push(`${chTitle}\n\n${formatted.text||'（本章暂无正文）'}`);
  });
  return blocks.join('\n\n')+'\n';
 }
 function xmlEsc(str){
  return String(str||'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'')
   .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
 }
 function buildClientDocxBytes(project,chapters){
  const title=String(project?.title||'未命名作品').trim();
  const summary=String(project?.summary||'').trim();
  const parts=[`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>${xmlEsc(title)}</w:t></w:r></w:p>`];
  if(summary)parts.push(`<w:p><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEsc(summary)}</w:t></w:r></w:p>`);
  (chapters||[]).forEach((ch,i)=>{
   if(i>0)parts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
   parts.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEsc(ch?.title||`第${i+1}章`)}</w:t></w:r></w:p>`);
   const paras=cleanProseParagraphs(ch?.body||'');
   if(!paras.length)parts.push('<w:p><w:r><w:t>（本章暂无正文）</w:t></w:r></w:p>');
   else paras.forEach(p=>parts.push(`<w:p><w:r><w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r></w:p>`));
  });
  const docXml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+parts.join('')+'</w:body></w:document>';
  const ct='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>';
  const rels='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const drels='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
  const styles='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/><w:ind w:firstLine="480"/></w:pPr><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:spacing w:before="280" w:after="160"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>';
  return buildZipStore([
   {name:'[Content_Types].xml',data:ct},{name:'_rels/.rels',data:rels},
   {name:'word/_rels/document.xml.rels',data:drels},{name:'word/styles.xml',data:styles},
   {name:'word/document.xml',data:docXml}
  ]);
 }
 function buildClientChapterZipBytes(project,chapters){
  const safe=s=>String(s||'章').replace(/[<>:"/\\|?*\x00-\x1f]+/g,'_').slice(0,60)||'章';
  const entries=[];const toc=[`作品：${project?.title||'未命名作品'}`,`章节数：${(chapters||[]).length}`,''];
  (chapters||[]).forEach((ch,i)=>{
   const num=String(i+1).padStart(3,'0');
   const f=toPlatformPlainText(ch,{includeTitle:true,indent:true});
   entries.push({name:`${num}_${safe(ch?.title||`第${i+1}章`)}.txt`,data:f.text+'\n'});
   toc.push(`${num}. ${ch?.title||`第${i+1}章`}（${f.netChars} 字）`);
  });
  entries.unshift({name:'000_目录清单.txt',data:toc.join('\n')+'\n'});
  return buildZipStore(entries);
 }
 return {cleanProseParagraphs,toPlatformPlainText,buildFullTxt,buildClientDocxBytes,buildClientChapterZipBytes,buildZipStore};
})();
globalThis.MoyuStudioPublisher=MoyuStudioPublisher;

const MoyuStudioSensitiveCheck=(()=>{
 const KEY_PREFIX='moyu.studio.watchwords.';
 const BUILTIN_GROUPS=[
  {category:'易锁章暴恐/自残词',level:'high',words:['自杀指南','制造炸药','制作炸弹','恐怖袭击','肢解分尸','凌迟处死','血腥屠杀','活体解剖']},
  {category:'易审核擦边/低俗词',level:'high',words:['春药迷药','强奸','轮奸','嫖娼','色情网站','裸体交欢','一夜情交易']},
  {category:'违禁药物/赌博引流',level:'medium',words:['冰毒','海洛因','摇头丸','地下赌场','赌博网站','私彩平台','加微信号','扫码进群']},
  {category:'常见敏感历史/政治高危词',level:'medium',words:['颠覆政权','非法集会','邪教组织','武装政变']}
 ];
 function loadCustomWords(pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{const arr=JSON.parse(localStorage.getItem(KEY_PREFIX+pid)||'[]');return Array.isArray(arr)?arr.map(s=>String(s||'').trim()).filter(Boolean):[]}catch{return []}
 }
 function saveCustomWords(words,pid=typeof requestedProject==='string'?requestedProject:'default'){
  const clean=[...new Set((Array.isArray(words)?words:[]).map(s=>String(s||'').trim()).filter(Boolean))].slice(0,200);
  try{localStorage.setItem(KEY_PREFIX+pid,JSON.stringify(clean))}catch{}
  return clean;
 }
 function scanText(text,customWords=[]){
  const source=String(text||'');
  const groups=[...BUILTIN_GROUPS];
  const customs=(Array.isArray(customWords)?customWords:[]).map(s=>String(s||'').trim()).filter(Boolean);
  if(customs.length)groups.push({category:'作者自定义关注词',level:'custom',words:customs});
  const hits=[];
  for(const g of groups){
   for(const word of g.words){
    if(!word)continue;
    let idx=source.indexOf(word);
    while(idx>=0){
     const left=Math.max(0,idx-14),right=Math.min(source.length,idx+word.length+18);
     hits.push({
      word,category:g.category,level:g.level,index:idx,length:word.length,
      snippet:(left>0?'…':'')+source.slice(left,right).replace(/\n/g,' ')+(right<source.length?'…':'')
     });
     idx=source.indexOf(word,idx+word.length);
     if(hits.length>=200)return hits;
    }
   }
  }
  hits.sort((a,b)=>a.index-b.index);
  return hits;
 }
 return {BUILTIN_GROUPS,loadCustomWords,saveCustomWords,scanText};
})();
globalThis.MoyuStudioSensitiveCheck=MoyuStudioSensitiveCheck;

const MoyuStudioNameGen=(()=>{
 const BANKS={
  modern_male:{label:'现代/悬疑男主',recordType:'人物',surnames:['沈','林','陆','周','陈','顾','江','秦','许','程','谢','裴','季','宋'],parts:['深','砚','知','舟','远','清','晏','淮','烬','珩','野','川','序','安','辰','辞']},
  modern_female:{label:'现代/悬疑女主',recordType:'人物',surnames:['苏','温','林','许','姜','白','阮','宁','叶','乔','黎','纪','池','颜'],parts:['晚','清','汐','鸢','棠','宁','岚','瓷','微','音','雾','瑶','知','遥','舒','初']},
  ancient:{label:'古风/权谋人物',recordType:'人物',surnames:['萧','谢','裴','崔','慕容','上官','沈','燕','傅','殷','楚','顾','司马','南宫'],parts:['景','渊','昭','蘅','辞','玄','清','珏','晏','澜','沧','曜','霜','羽','宸','微']},
  sect_skill:{label:'仙侠宗门/功法',recordType:'设定',surnames:['太虚','青冥','玄微','沧溟','九霄','紫微','听雪','问剑','赤霄','归墟','长生','灵枢'],parts:['剑宗','丹阁','剑诀','心法','宝鉴','真经','书院','秘境','阵图','剑意','神通','古殿']},
  place:{label:'州郡/场景地名',recordType:'地点',surnames:['青石','雾渡','长乐','白鹿','临渊','望江','寒鸦','落梅','南岸','北城','旧港','云栖'],parts:['码头','长街','书院','茶楼','驿站','旧巷','钟楼','渡口','古镇','高塔','府邸','雪谷']},
  scifi:{label:'科幻/西幻代号',recordType:'人物',surnames:['艾尔','维克','赛拉','卡洛','莱恩','希尔','奥利','伊芙','诺亚','零号','星轨','深蓝'],parts:['·克莱因','·温特','·斯特林','·莫里斯','·凡尔纳','·星港','·观测者','·方舟','·哨兵','·灯塔']}
 };
 function generate(category='modern_male',count=12,seed=Date.now()){
  const bank=BANKS[category]||BANKS.modern_male;
  let s=(Number(seed)||1)>>>0;
  const rand=()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296};
  const out=new Set();
  let guard=0;
  while(out.size<count&&guard<count*20){
   guard+=1;
   const a=bank.surnames[Math.floor(rand()*bank.surnames.length)];
   const b=bank.parts[Math.floor(rand()*bank.parts.length)];
   if(['modern_male','modern_female','ancient'].includes(category)){
    const twoChar=rand()>0.32;
    const c=twoChar?bank.parts[Math.floor(rand()*bank.parts.length)]:'';
    if(c===b)continue;
    out.add(a+b+c);
   }else{
    out.add(a+b);
   }
  }
  return [...out];
 }
 return {BANKS,generate};
})();
globalThis.MoyuStudioNameGen=MoyuStudioNameGen;

const MoyuStudioTTS=(()=>{
 let speaking=false,paused=false,paragraphs=[],index=0,rate=1.0,onState=null;
 function supported(){return typeof window!=='undefined'&&'speechSynthesis' in window&&typeof SpeechSynthesisUtterance==='function'}
 function notify(){if(typeof onState==='function')onState({speaking,paused,index,total:paragraphs.length,rate})}
 function speakNext(){
  if(!supported()||!speaking||index>=paragraphs.length){speaking=false;paused=false;notify();return}
  const utter=new SpeechSynthesisUtterance(paragraphs[index]);
  utter.lang='zh-CN';utter.rate=rate;
  utter.onend=()=>{if(!speaking)return;index+=1;notify();speakNext()};
  utter.onerror=()=>{speaking=false;paused=false;notify()};
  notify();
  window.speechSynthesis.speak(utter);
 }
 function start(text,opts={}){
  if(!supported())return false;
  stop();
  paragraphs=MoyuStudioPublisher.cleanProseParagraphs(text);
  if(!paragraphs.length)return false;
  rate=Math.max(0.6,Math.min(2.0,Number(opts.rate)||1.0));
  onState=opts.onState||null;index=0;speaking=true;paused=false;
  speakNext();
  return true;
 }
 function togglePause(){
  if(!supported()||!speaking)return;
  if(paused){window.speechSynthesis.resume();paused=false}
  else{window.speechSynthesis.pause();paused=true}
  notify();
 }
 function stop(){
  speaking=false;paused=false;
  if(supported()){try{window.speechSynthesis.cancel()}catch{}}
  notify();
 }
 return {supported,start,togglePause,stop,state:()=>({speaking,paused,index,total:paragraphs.length,rate})};
})();
globalThis.MoyuStudioTTS=MoyuStudioTTS;

const MoyuStudioRecycleCache=(()=>{
 const KEY_PREFIX='moyu.studio.recycle.';
 function read(pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{
   const parsed=JSON.parse(localStorage.getItem(KEY_PREFIX+pid)||'{}');
   return {
    chapters:Array.isArray(parsed.chapters)?parsed.chapters:[],
    records:Array.isArray(parsed.records)?parsed.records:[]
   };
  }catch{return {chapters:[],records:[]}}
 }
 function write(data,pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{localStorage.setItem(KEY_PREFIX+pid,JSON.stringify(data))}catch{}
 }
 function rememberChapter(ch){
  if(!ch?.id)return;
  const cur=read();
  cur.chapters=[{id:ch.id,title:ch.title||'未命名章节',characters:MoyuStudioTypesetter.countNetChars(ch.body||''),deleted_at:new Date().toISOString(),reason:'作者移入回收站'},...cur.chapters.filter(x=>x.id!==ch.id)].slice(0,40);
  write(cur);
 }
 function forgetChapter(id){const cur=read();cur.chapters=cur.chapters.filter(x=>x.id!==id);write(cur)}
 function rememberRecord(rec){
  if(!rec?.id)return;
  const cur=read();
  cur.records=[{id:rec.id,type:rec.type||'设定',name:rec.name||'未命名',aliases:rec.aliases||[]},...cur.records.filter(x=>x.id!==rec.id)].slice(0,60);
  write(cur);
 }
 function forgetRecord(id){const cur=read();cur.records=cur.records.filter(x=>x.id!==id);write(cur)}
 return {read,rememberChapter,forgetChapter,rememberRecord,forgetRecord};
})();
globalThis.MoyuStudioRecycleCache=MoyuStudioRecycleCache;

let authorFocusModeActive=false;
let authorZenModeActive=false;
function authorSetFocusMode(active){
 authorFocusModeActive=view==='editor'&&!!active;
 if(!authorFocusModeActive)authorZenModeActive=false;
 authorSyncZenUi();
}
function authorSetZenMode(active){
 authorZenModeActive=view==='editor'&&!!active;
 MoyuStudioTypesetter.savePrefs({zenMode:authorZenModeActive});
 authorSyncZenUi();
}
function authorSyncZenUi(){
 const zen=view==='editor'&&authorZenModeActive;
 const focus=view==='editor'&&(authorFocusModeActive||authorZenModeActive);
 document.body.classList.toggle('workbench-focus',focus);
 document.body.classList.toggle('studio-zen-mode',zen);
 const btn=document.querySelector('[data-workbench-focus]');
 if(btn){btn.setAttribute('aria-pressed',String(focus));btn.textContent=focus?'退出专注':'专注写作'}
 const hud=document.querySelector('#studioZenHud');
 if(hud)hud.hidden=!zen;
 const tw=document.querySelector('#studioTypewriterToggle');
 if(tw)tw.checked=!!MoyuStudioTypesetter.readPrefs().typewriterScroll;
 authorSyncChapterGoalBar();
}
function authorSyncChapterGoalBar(countOverride){
 const c=chapter();
 const count=typeof countOverride==='number'?countOverride:MoyuStudioTypesetter.countNetChars(c?.body||'');
 const goal=MoyuStudioTypesetter.getChapterGoal();
 const pct=Math.min(100,Math.round(count/Math.max(1,goal)*100));
 const pill=document.querySelector('[data-studio-chapter-goal]');
 if(pill){
  pill.innerHTML=`<span>目标 ${count.toLocaleString()}/${goal.toLocaleString()} 字（${pct}%）</span><i class="studio-goal-mini"><b style="width:${pct}%"></b></i>`;
  pill.dataset.reached=pct>=100?'1':'0';
 }
 const zenCount=document.querySelector('#studioZenCount');
 if(zenCount)zenCount.textContent=`${count.toLocaleString()} / ${goal.toLocaleString()} 字（${pct}%）`;
}
function authorDownloadBytes(bytes,filename,mime){
 const blob=bytes instanceof Blob?bytes:new Blob([bytes],{type:mime||'application/octet-stream'});
 const url=URL.createObjectURL(blob);
 const link=document.createElement('a');
 link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),60000);
}
function authorBase64ToBytes(b64){
 const bin=atob(String(b64||''));const arr=new Uint8Array(bin.length);
 for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
 return arr;
}
async function authorCopyText(text){
 if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(text);return true}catch{}}
 try{
  const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';
  document.body.append(ta);ta.select();const ok=document.execCommand('copy');ta.remove();return ok;
 }catch{return false}
}
async function authorMoveChapterOrder(chapterId,delta){
 const ids=state.chapters.map(c=>c.id);
 const idx=ids.indexOf(chapterId),target=idx+Number(delta||0);
 if(idx<0||target<0||target>=ids.length)return;
 const reordered=ids.slice();const [moved]=reordered.splice(idx,1);reordered.splice(target,0,moved);
 try{
  if(backendOnline){
   if(!await syncBackend())throw new Error('请先保存当前草稿');
   const res=await authorJSON('/api/studio/chapters/reorder',{method:'POST',body:JSON.stringify({chapter_ids:reordered})});
   if(Array.isArray(res.chapters)){state.chapters=res.chapters;save();render();toast('章节顺序已调整');return}
  }
  const map=new Map(state.chapters.map(c=>[c.id,c]));
  state.chapters=reordered.map(id=>map.get(id)).filter(Boolean);
  save();render();toast('章节顺序已更新');
 }catch(error){toast(`调整章节顺序失败：${error.message}`)}
}
async function authorDeleteChapterToRecycle(chapterId){
 const target=chapter(chapterId);
 if(!target)return;
 if(state.chapters.length<=1)return toast('至少保留一章；如需清空可直接清空正文内容');
 if(!confirm(`确认将《${target.title}》移入回收站吗？\n\n移入后不会永久丢失，可随时在目录底部的「🗑 回收站」一键恢复。`))return;
 try{
  const idx=state.chapters.findIndex(c=>c.id===chapterId);
  const fallback=state.chapters[idx+1]||state.chapters[idx-1];
  MoyuStudioRecycleCache.rememberChapter(target);
  if(backendOnline){
   if(!await syncBackend())throw new Error('请先保存当前草稿');
   await durableOperation(`/api/chapters/${encodeURIComponent(chapterId)}`,'DELETE',{reason:'作者移入回收站'});
  }
  state.chapters=state.chapters.filter(c=>c.id!==chapterId);
  if(activeChapter===chapterId&&fallback){activeChapter=fallback.id;storage.set(cacheKey(':active'),activeChapter)}
  save();if(backendOnline)await hydrate().catch(()=>{});
  render();toast(`《${target.title}》已移入回收站，可随时恢复`);
 }catch(error){toast(`移入回收站失败：${error.message}`)}
}
async function authorDeleteRecordToRecycle(recordId){
 const target=state.records.find(r=>r.id===recordId);
 if(!target)return;
 if(!confirm(`确认将设定卡「${target.name}」移入回收站吗？\n\n可随时在「🗑 回收站」一键恢复。`))return;
 try{
  MoyuStudioRecycleCache.rememberRecord(target);
  if(backendOnline){
   if(!await syncBackend())throw new Error('请先保存当前草稿');
   await durableOperation(`/api/records/${encodeURIComponent(recordId)}`,'DELETE',{reason:'作者移入回收站'});
  }
  state.records=state.records.filter(r=>r.id!==recordId);
  save();if(backendOnline)await hydrate().catch(()=>{});
  render();toast(`设定卡「${target.name}」已移入回收站`);
 }catch(error){toast(`移入回收站失败：${error.message}`)}
}
async function authorOpenRecycleBinModal(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-recycle-modal" id="studioRecycleModal">
  <div class="studio-wiz-head"><div><h3>🗑 作品回收站与恢复</h3><p class="modal-help">已移入回收站的章节和设定卡均可一键无损恢复，原文与历史版本完整保留。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭回收站">×</button></div>
  <div id="studioRecycleBody"><div class="empty">正在读取回收站…</div></div>
 </div>`;
 document.body.append(wrap);
 const onModalEsc=e=>{if(e.key==='Escape')closeModal()};
 const closeModal=()=>{document.removeEventListener('keydown',onModalEsc);wrap.remove()};
 document.addEventListener('keydown',onModalEsc);
 wrap.addEventListener('click',e=>{if(e.target===wrap)closeModal()});
 wrap.querySelector('[data-close]').onclick=closeModal;
 async function loadBin(){
  const body=wrap.querySelector('#studioRecycleBody');
  let serverData={deleted_chapters:[],archived_records:[]};
  if(backendOnline){
   try{serverData=await authorJSON('/api/studio/recycle-bin')}catch{}
  }
  const local=MoyuStudioRecycleCache.read();
  const activeChIds=new Set(state.chapters.map(c=>c.id));
  const activeRecIds=new Set(state.records.map(r=>r.id));
  const chMap=new Map();
  for(const item of [...(serverData.deleted_chapters||[]),...local.chapters]){
   if(item?.id&&!activeChIds.has(item.id)&&!chMap.has(item.id))chMap.set(item.id,item);
  }
  const recMap=new Map();
  for(const item of [...(serverData.archived_records||[]),...local.records]){
   if(item?.id&&!activeRecIds.has(item.id)&&!recMap.has(item.id))recMap.set(item.id,item);
  }
  const chList=[...chMap.values()],recList=[...recMap.values()];
  body.innerHTML=`<div class="studio-recycle-grid">
   <section class="studio-recycle-sec"><h4>已删除章节（${chList.length}）</h4>${chList.length?chList.map(item=>`<article class="studio-recycle-item"><div><strong>${esc(item.title||'未命名章节')}</strong><small>${Number(item.characters||0).toLocaleString()} 字${item.deleted_at?' · '+esc(String(item.deleted_at).slice(0,16).replace('T',' ')):''}</small></div><button type="button" class="primary-btn" data-restore-chapter="${safeId(item.id)}">↩ 恢复章节</button></article>`).join(''):'<p class="workbench-empty">暂无已删除章节</p>'}</section>
   <section class="studio-recycle-sec"><h4>已归档设定卡（${recList.length}）</h4>${recList.length?recList.map(item=>`<article class="studio-recycle-item"><div><strong>${esc(item.name||'未命名')}</strong><small>${esc(item.type||'设定')}</small></div><button type="button" class="primary-btn" data-restore-record="${safeId(item.id)}">↩ 恢复设定卡</button></article>`).join(''):'<p class="workbench-empty">暂无已归档设定卡</p>'}</section>
  </div>`;
  body.querySelectorAll('[data-restore-chapter]').forEach(btn=>btn.onclick=async()=>{
   btn.disabled=true;
   try{
    const cid=btn.dataset.restoreChapter;
    if(backendOnline){
     await durableOperation(`/api/chapters/${encodeURIComponent(cid)}/restore`,'POST',{});
     MoyuStudioRecycleCache.forgetChapter(cid);
     await hydrate();
    }
    render();await loadBin();toast('章节已从回收站恢复');
   }catch(error){btn.disabled=false;toast(`恢复失败：${error.message}`)}
  });
  body.querySelectorAll('[data-restore-record]').forEach(btn=>btn.onclick=async()=>{
   btn.disabled=true;
   try{
    const rid=btn.dataset.restoreRecord;
    if(backendOnline){
     await durableOperation(`/api/records/${encodeURIComponent(rid)}/restore`,'POST',{});
     MoyuStudioRecycleCache.forgetRecord(rid);
     await hydrate();
    }
    render();await loadBin();toast('设定卡已从回收站恢复');
   }catch(error){btn.disabled=false;toast(`恢复失败：${error.message}`)}
  });
 }
 loadBin();
}
function authorOpenQuickExportModal(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const safeName=String(state.project?.title||'未命名作品').replace(/[<>:"/\\|?*\x00-\x1f]+/g,'_').slice(0,60)||'未命名作品';
 const chChecks=state.chapters.map((c,i)=>`<label class="studio-export-check"><input type="checkbox" data-export-ch="${safeId(c.id)}" checked><span>${i+1}. ${esc(c.title)} <small>(${MoyuStudioTypesetter.countNetChars(c.body)} 字)</small></span></label>`).join('');
 wrap.innerHTML=`<div class="modal studio-export-modal" id="studioQuickExportModal">
  <div class="studio-wiz-head"><div><h3>📤 快速导出书稿（免终稿门禁）</h3><p class="modal-help">适合连载期间随时导出纯享 TXT、Word 标准书稿或一章一文件的投稿压缩包，不要求先完成终稿检查。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭快速导出">×</button></div>
  <div class="studio-export-actions">
   <button type="button" class="primary-btn" data-qexp="txt">📄 导出纯享 TXT 全文</button>
   <button type="button" class="primary-btn" data-qexp="docx">📘 导出 Word (.docx)</button>
   <button type="button" class="ghost-btn" data-qexp="zip">🗂 导出分章纯享 ZIP 包</button>
  </div>
  <div class="studio-export-scope-head"><strong>导出章节范围（默认全选）</strong><div><button type="button" class="ghost-btn" data-qexp-all="1">全选</button><button type="button" class="ghost-btn" data-qexp-all="0">取消全选</button></div></div>
  <div class="studio-export-list">${chChecks||'<p class="workbench-empty">当前作品还没有章节</p>'}</div>
 </div>`;
 document.body.append(wrap);
 const onModalEsc=e=>{if(e.key==='Escape')closeModal()};
 const closeModal=()=>{document.removeEventListener('keydown',onModalEsc);wrap.remove()};
 document.addEventListener('keydown',onModalEsc);
 wrap.addEventListener('click',e=>{if(e.target===wrap)closeModal()});
 wrap.querySelector('[data-close]').onclick=closeModal;
 wrap.querySelectorAll('[data-qexp-all]').forEach(btn=>btn.onclick=()=>{
  const checked=btn.dataset.qexpAll==='1';
  wrap.querySelectorAll('[data-export-ch]').forEach(cb=>{cb.checked=checked});
 });
 wrap.querySelectorAll('[data-qexp]').forEach(btn=>btn.onclick=async()=>{
  const selectedIds=[...wrap.querySelectorAll('[data-export-ch]:checked')].map(cb=>cb.dataset.exportCh);
  const selectedChapters=state.chapters.filter(c=>selectedIds.includes(c.id));
  if(!selectedChapters.length)return toast('请至少勾选 1 个章节再导出');
  const fmt=btn.dataset.qexp;btn.disabled=true;
  try{
   if(fmt==='txt'){
    const txt=MoyuStudioPublisher.buildFullTxt(state.project,selectedChapters);
    authorDownloadBytes(new TextEncoder().encode(txt),`${safeName}.txt`,'text/plain;charset=utf-8');
    toast(`已导出纯享 TXT（共 ${selectedChapters.length} 章）`);
   }else if(fmt==='docx'){
    let downloaded=false;
    if(backendOnline){
     try{
      const res=await authorJSON('/api/studio/export/docx',{method:'POST',body:JSON.stringify({chapter_ids:selectedIds})});
      if(res?.data_base64){authorDownloadBytes(authorBase64ToBytes(res.data_base64),res.filename||`${safeName}.docx`,res.mime_type);downloaded=true}
     }catch{}
    }
    if(!downloaded){
     const bytes=MoyuStudioPublisher.buildClientDocxBytes(state.project,selectedChapters);
     authorDownloadBytes(bytes,`${safeName}.docx`,'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    }
    toast(`已导出 Word 书稿（共 ${selectedChapters.length} 章）`);
   }else if(fmt==='zip'){
    let downloaded=false;
    if(backendOnline){
     try{
      const res=await authorJSON('/api/studio/export/txt-zip',{method:'POST',body:JSON.stringify({chapter_ids:selectedIds})});
      if(res?.data_base64){authorDownloadBytes(authorBase64ToBytes(res.data_base64),res.filename||`${safeName}_分章纯享TXT.zip`,res.mime_type);downloaded=true}
     }catch{}
    }
    if(!downloaded){
     const bytes=MoyuStudioPublisher.buildClientChapterZipBytes(state.project,selectedChapters);
     authorDownloadBytes(bytes,`${safeName}_分章纯享TXT.zip`,'application/zip');
    }
    toast(`已导出分章纯享 ZIP 包（共 ${selectedChapters.length} 章）`);
   }
  }finally{btn.disabled=false}
 });
}
function authorOpenToolkitModal(defaultTab='sensitive'){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 let activeTab=defaultTab,nameCat='modern_male',nameSeed=Date.now();
 wrap.innerHTML=`<div class="modal studio-toolkit-modal" id="studioToolkitModal">
  <div class="studio-wiz-head"><div><h3>🛠 码字百宝箱（纯本机 0 费用）</h3><p class="modal-help">网文发书敏感词预检、朗读听书抓错别字、六大题材灵感起名器，全部本机即时可用。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭百宝箱">×</button></div>
  <div class="studio-filter-bar" role="tablist">
   <button type="button" class="studio-filter-chip" data-tk-tab="sensitive" aria-pressed="true">🛡 敏感词预检</button>
   <button type="button" class="studio-filter-chip" data-tk-tab="tts" aria-pressed="false">🎧 朗读听书校对</button>
   <button type="button" class="studio-filter-chip" data-tk-tab="names" aria-pressed="false">✨ 灵感起名器</button>
  </div>
  <div id="studioToolkitHost"></div>
 </div>`;
 document.body.append(wrap);
 const onKeyDown=e=>{if(e.key==='Escape')close()};
 const close=()=>{MoyuStudioTTS.stop();document.removeEventListener('keydown',onKeyDown);wrap.remove()};
 document.addEventListener('keydown',onKeyDown);
 wrap.addEventListener('click',e=>{if(e.target===wrap)close()});
 wrap.querySelector('[data-close]').onclick=close;
 function renderTab(){
  wrap.querySelectorAll('[data-tk-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tkTab===activeTab)));
  const host=wrap.querySelector('#studioToolkitHost');
  const c=chapter();
  if(activeTab==='sensitive'){
   const custom=MoyuStudioSensitiveCheck.loadCustomWords();
   const hits=MoyuStudioSensitiveCheck.scanText(c?.body||'',custom);
   host.innerHTML=`<div class="studio-tk-pane">
    <div class="studio-tk-row"><strong>当前章《${esc(c?.title||'未选章节')}》检测结果：${hits.length?`<span class="studio-tk-warn">发现 ${hits.length} 处需关注词</span>`:'<span class="studio-tk-ok">未命中常见高危敏感词 ✓</span>'}</strong></div>
    <label class="studio-tk-field">自定义关注词/禁词（用逗号或换行分隔，本机保存）<textarea id="tkCustomWords" rows="2" placeholder="例如：特定禁词、前稿旧名、不想出现的口癖">${esc(custom.join('，'))}</textarea></label>
    <div class="studio-tk-actions"><button type="button" class="primary-btn" data-tk-save-words>保存自定义词并重扫</button></div>
    <div class="studio-tk-list">${hits.length?hits.map(h=>`<article class="studio-tk-hit"><div><span class="studio-tk-tag">${esc(h.category)}</span><strong>${esc(h.word)}</strong><p>${esc(h.snippet)}</p></div><button type="button" class="ghost-btn" data-tk-jump="${h.index}" data-tk-len="${h.length}">定位原文</button></article>`).join(''):'<p class="workbench-empty">当前章节很干净，没有命中易锁章敏感词或自定义禁词。</p>'}</div>
   </div>`;
   host.querySelector('[data-tk-save-words]').onclick=()=>{
    const words=host.querySelector('#tkCustomWords').value.split(/[\n,，、;；]+/).map(s=>s.trim()).filter(Boolean);
    MoyuStudioSensitiveCheck.saveCustomWords(words);renderTab();toast('已更新自定义词并重新扫描');
   };
   host.querySelectorAll('[data-tk-jump]').forEach(btn=>btn.onclick=()=>{
    const idx=Number(btn.dataset.tkJump),len=Number(btn.dataset.tkLen);
    close();
    const ta=document.querySelector('#chapterBody');
    if(ta){ta.focus();ta.setSelectionRange(idx,idx+len);captureSelection()}
   });
  }else if(activeTab==='tts'){
   const sup=MoyuStudioTTS.supported();const st=MoyuStudioTTS.state();
   host.innerHTML=`<div class="studio-tk-pane">
    <p class="modal-help">把本章正文读出来听，最容易抓出拗口长句、重复用词和错别字。</p>
    ${sup?`<div class="studio-tk-actions">
     <label>语速 <select id="tkTtsRate">${[0.8,1.0,1.25,1.5].map(r=>`<option value="${r}" ${Math.abs(st.rate-r)<0.05?'selected':''}>${r}x</option>`).join('')}</select></label>
     <button type="button" class="primary-btn" data-tts-start>▶ 从头朗读本章</button>
     <button type="button" class="ghost-btn" data-tts-pause>${st.paused?'▶ 继续':'⏸ 暂停'}</button>
     <button type="button" class="ghost-btn" data-tts-stop>⏹ 停止</button>
    </div><p id="tkTtsStatus" class="studio-tk-status">${st.speaking?`正在朗读第 ${st.index+1} / ${st.total} 段…`:'准备就绪'}</p>`:'<p class="workbench-empty">当前浏览器内核未提供系统语音朗读接口，建议在桌面端或系统浏览器中使用。</p>'}
   </div>`;
   host.querySelector('[data-tts-start]')?.addEventListener('click',()=>{
    const rate=Number(host.querySelector('#tkTtsRate')?.value||1);
    const ok=MoyuStudioTTS.start(c?.body||'',{rate,onState:s=>{
     const el=wrap.querySelector('#tkTtsStatus');
     if(el)el.textContent=s.speaking?(s.paused?`已暂停（第 ${s.index+1}/${s.total} 段）`:`正在朗读第 ${s.index+1} / ${s.total} 段…`):'朗读已结束';
    }});
    if(!ok)toast('本章暂无可朗读的正文');
   });
   host.querySelector('[data-tts-pause]')?.addEventListener('click',()=>MoyuStudioTTS.togglePause());
   host.querySelector('[data-tts-stop]')?.addEventListener('click',()=>MoyuStudioTTS.stop());
  }else{
   const cats=Object.entries(MoyuStudioNameGen.BANKS);
   const list=MoyuStudioNameGen.generate(nameCat,12,nameSeed);
   const bank=MoyuStudioNameGen.BANKS[nameCat]||MoyuStudioNameGen.BANKS.modern_male;
   host.innerHTML=`<div class="studio-tk-pane">
    <div class="studio-filter-bar">${cats.map(([k,b])=>`<button type="button" class="studio-filter-chip" data-name-cat="${k}" aria-pressed="${nameCat===k}">${esc(b.label)}</button>`).join('')}</div>
    <div class="studio-tk-actions"><button type="button" class="primary-btn" data-name-reroll>🎲 换一批（12 个）</button><button type="button" class="ghost-btn" data-name-ask-ai>✦ 让灵感助手结合本书设定起名</button></div>
    <div class="studio-name-grid">${list.map(n=>`<div class="studio-name-chip"><strong>${esc(n)}</strong><div><button type="button" class="ghost-btn" data-name-copy="${esc(n)}">复制</button><button type="button" class="ghost-btn" data-name-save="${esc(n)}">＋入设定库</button></div></div>`).join('')}</div>
   </div>`;
   host.querySelectorAll('[data-name-cat]').forEach(btn=>btn.onclick=()=>{nameCat=btn.dataset.nameCat;nameSeed=Date.now()+Math.floor(Math.random()*9999);renderTab()});
   host.querySelector('[data-name-reroll]').onclick=()=>{nameSeed=Date.now()+Math.floor(Math.random()*99999);renderTab()};
   host.querySelector('[data-name-ask-ai]').onclick=()=>{
    const prompt=`请结合《${state.project.title||'本书'}》（题材：${state.project.genre||'未指定'}）的世界观与现有设定，为「${bank.label}」构思 10 个有记忆点、不落俗套的名字，并各自附一句角色气质说明。`;
    close();
    if(globalThis.MoyuAgentChat?.fillDraft?.(prompt,{replace:false}))toast('已把起名需求填入右侧灵感助手');
   };
   host.querySelectorAll('[data-name-copy]').forEach(btn=>btn.onclick=async()=>{
    await authorCopyText(btn.dataset.nameCopy);toast(`已复制「${btn.dataset.nameCopy}」`);
   });
   host.querySelectorAll('[data-name-save]').forEach(btn=>btn.onclick=async()=>{
    const name=btn.dataset.nameSave;btn.disabled=true;
    try{
     if(backendOnline){
      await durableOperation('/api/records','POST',{type:bank.recordType,name,description:`【来源】灵感起名器（${bank.label}）`,aliases:[]});
      await hydrate();
     }else{
      state.records.push({id:crypto.randomUUID(),type:bank.recordType,name,description:`【来源】灵感起名器（${bank.label}）`,aliases:[]});save();
     }
     toast(`已将「${name}」存为${bank.recordType}设定卡`);
    }catch(error){btn.disabled=false;toast(`入库失败：${error.message}`)}
   });
  }
 }
 wrap.querySelectorAll('[data-tk-tab]').forEach(btn=>btn.onclick=()=>{activeTab=btn.dataset.tkTab;renderTab()});
 renderTab();
}
function authorEnsureFloatingSelectionMenu(){
 let selMenu=document.querySelector('#studioSelectionMenu');
 if(!selMenu){
  selMenu=document.createElement('div');
  selMenu.id='studioSelectionMenu';
  selMenu.className='studio-selection-menu is-floating';
  selMenu.setAttribute('role','toolbar');
  selMenu.setAttribute('aria-label','划词 AI 快捷精修');
  selMenu.hidden=true;
  selMenu.innerHTML=`<div class="studio-sel-bar-row">
   <span class="studio-sel-badge" id="studioSelBadge">✂️ 已选 0 字</span>
   <button type="button" class="ghost-btn" data-sel-ai="expand">✨ 扩写</button>
   <button type="button" class="ghost-btn" data-sel-ai="condense">✂️ 精简</button>
   <button type="button" class="ghost-btn" data-sel-ai="intensify">🔥 冲突</button>
   <button type="button" class="ghost-btn" data-sel-ai="subtext">🎭 潜台词</button>
   <button type="button" class="ghost-btn" data-sel-ai="humanize">🧹 去AI味</button>
   <button type="button" class="ghost-btn" data-sel-ai="ab">🎲 PK</button>
   <button type="button" class="ghost-btn" data-sel-ai="quote">💬 对话</button>
   <span class="studio-sel-status" id="studioSelStatus"></span>
  </div>
  <div id="studioInlineSelectionPreview" class="studio-inline-sel-preview" hidden></div>`;
  selMenu.addEventListener('mousedown',e=>{
   if(e.target.closest('button'))e.preventDefault();
  });
  document.body.append(selMenu);
 }
 return selMenu;
}
function authorMeasureTextareaSelectionRect(textarea,start,end){
 let mirror=document.querySelector('#studioTextareaCaretMirror');
 if(!mirror){
  mirror=document.createElement('div');
  mirror.id='studioTextareaCaretMirror';
  mirror.setAttribute('aria-hidden','true');
  mirror.style.cssText='position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;';
  document.body.append(mirror);
 }
 const cs=getComputedStyle(textarea);
 mirror.style.boxSizing=cs.boxSizing;
 mirror.style.width=`${textarea.clientWidth}px`;
 mirror.style.padding=cs.padding;
 mirror.style.borderWidth=cs.borderWidth;
 mirror.style.fontFamily=cs.fontFamily;
 mirror.style.fontSize=cs.fontSize;
 mirror.style.fontWeight=cs.fontWeight;
 mirror.style.lineHeight=cs.lineHeight;
 mirror.style.letterSpacing=cs.letterSpacing;
 mirror.style.textIndent=cs.textIndent;
 const val=textarea.value||'';
 mirror.innerHTML=`${esc(val.slice(0,start))}<span data-sel-s>\u200b</span>${esc(val.slice(start,end))}<span data-sel-e>\u200b</span>`;
 const rect=textarea.getBoundingClientRect();
 const sSpan=mirror.querySelector('[data-sel-s]'),eSpan=mirror.querySelector('[data-sel-e]');
 const selTop=rect.top+(sSpan?sSpan.offsetTop:0)-textarea.scrollTop;
 const selBottom=rect.top+(eSpan?eSpan.offsetTop+eSpan.offsetHeight:24)-textarea.scrollTop;
 const midLeft=sSpan&&eSpan?(sSpan.offsetLeft+eSpan.offsetLeft)/2:(textarea.clientWidth/2);
 const selCenterX=rect.left+Math.min(Math.max(24,midLeft),Math.max(24,textarea.clientWidth-24));
 return {rect,selTop,selBottom,selCenterX};
}
async function authorRunSelectionAiAction(actionKey,selRange){
 const c=chapter();if(!c)return;
 const selMenu=authorEnsureFloatingSelectionMenu();
 const statusEl=selMenu.querySelector('#studioSelStatus');
 const previewBox=selMenu.querySelector('#studioInlineSelectionPreview');
 const setStatus=msg=>{if(statusEl)statusEl.textContent=msg};
 if(actionKey==='quote'){
  if(typeof authorSetRightPaneMode==='function')authorSetRightPaneMode('chat',{uncollapse:true});
  globalThis.MoyuAgentChat?.quoteSelection?.();
  selMenu.hidden=true;
  return;
 }
 if(actionKey==='ab'){
  selMenu.hidden=true;
  if(typeof authorOpenABCompareModal==='function')authorOpenABCompareModal({mode:'selection',range:selRange});
  return;
 }
 if(!backendOnline)return toast('请先连接本机服务后再使用划词 AI 精修');
 const actionLabels={expand:'✨ 扩写',condense:'✂️ 精简',intensify:'🔥 强化冲突',subtext:'🎭 潜台词',humanize:'🧹 去AI味'};
 const actionMap={
  expand:'对所选文字进行五感沉浸扩写：补充环境细节、动作微表情与节奏张力，保持人物口吻与剧情走向不变，严禁往后续写新场景。',
  condense:'对所选文字进行精简凝练：砍掉冗余废话与重复抒情，保留核心动作、潜台词与情绪冲击力，让节奏更紧绷。',
  intensify:'加强所选文字的戏剧冲突与压迫感：强化对抗、犹豫或突发细节，提升读者代入感，不擅自改变既有设定事实。',
  subtext:'把所选文字改写为克制、有潜台词的表达：少直白解释心情，多用动作、停顿、反问和细节暗示人物内心。',
  humanize:'彻底去除所选文字的“AI 味”和网文油腻套话：改写刻板比喻、机械过渡与陈词滥调，使句式有长短变化、读起来像成熟作家手笔。'
 };
 const myToken=++authorSelectionAiToken;
 const opPid=requestedProject,opBid=state.branch_id||'main';
 const sameScope=()=>myToken===authorSelectionAiToken&&requestedProject===opPid&&(state?.branch_id||'main')===opBid;
 const voiceRule=typeof MoyuStudioVoiceProfile!=='undefined'?MoyuStudioVoiceProfile.buildStyleDirective():'';
 const instruction=`${actionMap[actionKey]||actionMap.humanize}${voiceRule?'\n'+voiceRule:''}`;
 const ctrl=new AbortController();
 authorPrivateAbortControllers.add(ctrl);
 try{
  if(!await syncBackend())throw new Error('请先保存当前草稿');
  if(!sameScope())return;
  const fresh=chapter(c.id)||c;
  const bodyText=String(fresh.body||'');
  const source={
   project_id:opPid,branch_id:opBid,chapter_id:fresh.id,
   source_revision_id:fresh.revision_id,source_body_hash:await sha256(bodyText),
   range:{start:selRange.start,end:selRange.end,quote:selRange.quote},mode:'replace'
  };
  if(!sameScope())return;
  setStatus('精修中…');
  if(previewBox){
   previewBox.hidden=false;
   previewBox.dataset.forStart=String(selRange.start);
   previewBox.innerHTML=`<div class="studio-inline-sel-head"><strong>${actionLabels[actionKey]||'划词精修'} · 原位预览</strong><span data-inline-sel-meta>正在流式生成…</span></div><div class="studio-inline-sel-text" data-inline-sel-text></div>`;
  }
  const queued=await durableOperation('/api/ai/queue','POST',{
   task:'polish',chapter_id:fresh.id,instruction:instruction.slice(0,2000),source,
   material_controls:materialControls(),retrieval_profile:retrievalProfile(),reference_selections:[],
   stream:true,response_format:'text'
  });
  if(!sameScope())return;
  const job=queued.job||queued;
  if(!job?.id)throw new Error('未返回任务编号');
  const runId=job.ai_run_id;
  if(runId&&typeof authorLiveSessionRunIds!=='undefined')authorLiveSessionRunIds.add(runId);
  if(runId){
   try{
    const resp=await fetch(`/api/ai/runs/${encodeURIComponent(runId)}/stream`,{
     headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},signal:ctrl.signal
    });
    if(resp.ok&&resp.body){
     const reader=resp.body.getReader();const dec=new TextDecoder();let liveChars=0,streamText='',buf='';
     while(true){
      const {done,value}=await reader.read();if(done||!sameScope())break;
      buf+=dec.decode(value,{stream:true});
      const parts=buf.split('\n\n');buf=parts.pop()||'';
      for(const part of parts){
       const dataLine=part.split('\n').find(l=>l.startsWith('data:'));
       if(!dataLine)continue;
       try{
        const ev=JSON.parse(dataLine.slice(5));
        if(typeof ev.text==='string'){
         streamText+=ev.text;
         liveChars=Array.from(streamText.replace(/\s/g,'')).length;
         setStatus(`${liveChars}字`);
         const txtEl=previewBox?.querySelector('[data-inline-sel-text]');
         const metaEl=previewBox?.querySelector('[data-inline-sel-meta]');
         if(txtEl)txtEl.textContent=streamText;
         if(metaEl)metaEl.textContent=`已写 ${liveChars} 字…`;
        }
       }catch{}
      }
     }
    }
   }catch{}
  }
  if(!sameScope())return;
  let finishedJob=null;
  for(let i=0;i<180;i++){
   if(!sameScope()||ctrl.signal.aborted)return;
   const q=await authorJSON('/api/ai/queue?limit=30',{headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid}});
   if(!sameScope())return;
   const found=(q.jobs||[]).find(j=>j.id===job.id);
   if(found&&found.status==='success'){finishedJob=found;break}
   if(found&&['failed','canceled','unknown'].includes(found.status))throw new Error(found.error||`精修任务未完成（${found.status}）`);
   await new Promise(r=>setTimeout(r,650));
  }
  if(!sameScope())return;
  if(!finishedJob)throw new Error('等待超时，请到「生成任务」查看');
  setStatus('');
  if(typeof jobSources!=='undefined')jobSources.set(finishedJob.id,source);
  const finalText=String(finishedJob.result?.structured?.content||finishedJob.result?.text||'').trim();
  const draft=(typeof receiveCandidateJob==='function'?receiveCandidateJob(finishedJob):null)||{
   ...(finishedJob.result||{}),task:'polish',
   text:finalText,originalText:finalText,
   model:finishedJob.model||aiStatus.model,ai_run_id:finishedJob.ai_run_id,job_id:finishedJob.id,
   source:finishedJob.source||source,complete:true,decision:'pending',last_seq:1
  };
  draft._selectionOrigin=true;
  candidateStore.set(draft.ai_run_id,draft);persistCandidates();
  aiDraft=draft;aiRunId=draft.ai_run_id;
  if(typeof rememberCandidateView==='function')rememberCandidateView(draft);
  displayCandidate(draft);
  if(previewBox){
   const netOut=MoyuStudioTypesetter.countNetChars(finalText);
   previewBox.hidden=false;
   previewBox.innerHTML=`<div class="studio-inline-sel-head"><strong>${actionLabels[actionKey]||'划词精修'}完成（${netOut} 字）</strong><button type="button" class="icon-btn" data-inline-sel-close aria-label="关闭预览">×</button></div>
    <div class="studio-inline-sel-text">${esc(finalText)}</div>
    <div class="studio-inline-sel-actions">
     <button type="button" class="primary-btn" data-inline-sel-apply>✓ 原位替换选区</button>
     <button type="button" class="ghost-btn" data-inline-sel-diff>⇄ 红绿对比</button>
     <button type="button" class="ghost-btn" data-inline-sel-desk>🏛 去编辑部看审稿</button>
    </div>`;
   previewBox.querySelector('[data-inline-sel-close]')?.addEventListener('click',()=>{previewBox.hidden=true;selMenu.hidden=true});
   previewBox.querySelector('[data-inline-sel-diff]')?.addEventListener('click',()=>{
    previewBox.hidden=true;selMenu.hidden=true;
    if(typeof showCandidateDifference==='function')showCandidateDifference(draft,{onApplied:()=>toast('精修稿已替换原文')});
   });
   previewBox.querySelector('[data-inline-sel-desk]')?.addEventListener('click',()=>{
    previewBox.hidden=true;selMenu.hidden=true;
    if(typeof authorRevealWorkbenchSection==='function')authorRevealWorkbenchSection('workbenchCandidateSection');
   });
   previewBox.querySelector('[data-inline-sel-apply]')?.addEventListener('click',async e=>{
    const btn=e.currentTarget;btn.disabled=true;
    try{
     const curCh=chapter(fresh.id)||fresh;
     const curBody=String(curCh.body||'');
     const charsArr=Array.from(curBody);
     const before=charsArr.slice(0,selRange.start).join('');
     const after=charsArr.slice(selRange.end).join('');
     const candHash=await sha256(finalText);
     const appResp=await durableOperation(`/api/ai/runs/${encodeURIComponent(draft.ai_run_id)}/apply`,'POST',{
      ...source,start:selRange.start,end:selRange.end,replacement:finalText,
      candidate_hash:candHash,decision:'accepted',expected_head:state.head_revision,reason:'原位划词精修一键替换'
     });
     if(appResp?.chapter){
      curCh.body=appResp.chapter.body??(before+finalText+after);
      curCh.revision_id=appResp.chapter.revision_id||curCh.revision_id;
     }else{
      curCh.body=before+finalText+after;
     }
     draft.decision='accepted';persistCandidates();
     if(typeof hydrate==='function')await hydrate();else render();
     previewBox.hidden=true;selMenu.hidden=true;
     toast('已原位替换所选段落 ✓');
    }catch(err){
     btn.disabled=false;
     toast(`替换失败：${err.message}`);
    }
   });
  }
 }catch(error){
  if(sameScope()&&!ctrl.signal.aborted){
   setStatus('');
   if(previewBox)previewBox.hidden=true;
   toast(`划词精修失败：${error.message}`);
  }
 }finally{
  try{ctrl.abort()}catch{}
  authorPrivateAbortControllers.delete(ctrl);
 }
}
function authorBindPhase1Craft(){
 const body=document.querySelector('#chapterBody');
 authorSyncChapterGoalBar();
 authorSyncZenUi();
 document.querySelectorAll('[data-chapter-move]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorMoveChapterOrder(btn.dataset.chapterMove,Number(btn.dataset.dir));
 });
 document.querySelectorAll('[data-chapter-delete]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorDeleteChapterToRecycle(btn.dataset.chapterDelete);
 });
 document.querySelectorAll('[data-studio-recycle-bin]').forEach(btn=>btn.onclick=()=>authorOpenRecycleBinModal());
 const briefStrip=document.querySelector('#studioChapterBriefStrip');
 if(briefStrip){
  briefStrip.querySelectorAll('[data-brief-f]').forEach(el=>{
   el.addEventListener('input',()=>{
    const c=chapter();if(!c)return;
    const f=el.dataset.briefF;
    c[f]=el.value;
    const mirrorId={chapter_goal:'#chapterGoal',scene_plan:'#chapterScenePlan',hook:'#chapterHook'}[f];
    const mirrorEl=mirrorId?document.querySelector(mirrorId):null;
    if(mirrorEl&&mirrorEl.value!==el.value)mirrorEl.value=el.value;
    if(f==='chapter_goal'){
     const txtEl=briefStrip.querySelector('.studio-ch-brief-text');
     if(txtEl)txtEl.textContent=el.value.trim()||'尚未填写本章章纲';
    }
    save();
   });
  });
  briefStrip.querySelector('[data-brief-write-chapter]')?.addEventListener('click',e=>{
   e.preventDefault();e.stopPropagation();
   const c=chapter();if(!c)return;
   const parts=[];
   if(String(c.chapter_goal||'').trim())parts.push(`【本章核心目标】${String(c.chapter_goal).trim()}`);
   if(String(c.scene_plan||'').trim())parts.push(`【场景施工要点】${String(c.scene_plan).trim()}`);
   if(String(c.hook||'').trim())parts.push(`【章末断章钩子】${String(c.hook).trim()}`);
   const bodyNet=Array.from(String(c.body||'').replace(/\s/g,'')).length;
   const prefix=bodyNet<80?'请严格按照以下本章章纲从头撰写本章正文，直接切入冲突场景、人物对话鲜活、章末落到断章钩子：':'请紧承当前正文末尾，严格按以下章纲继续推进本章未完成情节并收束到断章钩子：';
   const taskEl=document.querySelector('#aiTask');
   if(taskEl){taskEl.value='continue';taskEl.dispatchEvent(new Event('change',{bubbles:true}))}
   const instEl=document.querySelector('#aiInstruction');
   if(instEl)instEl.value=parts.length?`${prefix}\n${parts.join('\n')}`:prefix;
   if(typeof authorRevealWorkbenchSection==='function')authorRevealWorkbenchSection('workbenchCandidateSection');
   if(typeof generateAI==='function')generateAI();
  });
 }
 document.querySelector('[data-studio-zen-exit]')?.addEventListener('click',()=>authorSetZenMode(false));
 document.querySelector('#studioTypewriterToggle')?.addEventListener('change',e=>{
  MoyuStudioTypesetter.savePrefs({typewriterScroll:e.target.checked});
  toast(e.target.checked?'已开启打字机居中滚动':'已关闭打字机居中滚动');
 });
 document.querySelector('[data-studio-chapter-goal]')?.addEventListener('click',()=>{
  const cur=MoyuStudioTypesetter.getChapterGoal();
  const wrap=authorForm('设置单章目标字数',`<p class="modal-help">底部字数进度条将按此目标实时显示本章写作完成度。</p>
   <div class="studio-goal-presets">${[2000,3000,4000,5000].map(n=>`<button type="button" class="ghost-btn" data-ch-goal-preset="${n}">${n.toLocaleString()} 字</button>`).join('')}</div>
   <label>自定义单章目标（字）<input id="studioChGoalInput" type="number" min="300" max="50000" step="100" value="${cur}" required></label>`,async w=>{
   const saved=MoyuStudioTypesetter.setChapterGoal(w.querySelector('#studioChGoalInput').value);
   authorSyncChapterGoalBar();toast(`单章目标字数已设为 ${saved.toLocaleString()} 字`);
  },'保存目标');
  wrap.querySelectorAll('[data-ch-goal-preset]').forEach(b=>b.onclick=()=>{wrap.querySelector('#studioChGoalInput').value=b.dataset.chGoalPreset});
 });
 document.querySelector('[data-studio-typeset]')?.addEventListener('click',()=>{
  if(!body)return;
  const formatted=MoyuStudioTypesetter.formatNovelBody(body.value);
  if(formatted===body.value)return toast('当前排版已经很整齐，无需调整');
  authorEditBody(formatted);
  toast('已完成中文小说排版（段首空两格 + 标点规范，可按 ⌘/Ctrl+Z 撤销）');
 });
 document.querySelector('[data-studio-copy-platform]')?.addEventListener('click',async()=>{
  const c=chapter();if(!c)return;
  const res=MoyuStudioPublisher.toPlatformPlainText(c,{includeTitle:false,indent:true});
  if(!res.text)return toast('当前章节还没有正文内容');
  await authorCopyText(res.text);
  toast(`已复制平台纯享投稿稿（${res.netChars.toLocaleString()} 字，${res.paragraphCount} 段，已自动段首空两格）`);
 });
 document.querySelector('[data-studio-toolkit]')?.addEventListener('click',()=>authorOpenToolkitModal('sensitive'));
 document.querySelector('[data-studio-voice-btn]')?.addEventListener('click',()=>{
  if(typeof authorOpenVoiceProfileModal==='function')authorOpenVoiceProfileModal();
 });
 if(body){
  let activeRange=null;
  let isDraggingSelection=false;
  const selMenu=authorEnsureFloatingSelectionMenu();
  const bindSelectionButtons=menuEl=>{
   if(!menuEl||menuEl.dataset.selBound==='1')return;
   menuEl.dataset.selBound='1';
   menuEl.querySelectorAll('[data-sel-ai]').forEach(btn=>{
    btn.onclick=()=>{
     const range=menuEl._activeRange;
     if(!range)return toast('请先在正文中划选至少 2 个字');
     authorRunSelectionAiAction(btn.dataset.selAi,range);
    };
   });
  };
  bindSelectionButtons(selMenu);
  const positionSelectionMenu=(start,end)=>{
   const {rect,selTop,selBottom,selCenterX}=authorMeasureTextareaSelectionRect(body,start,end);
   if(selBottom<rect.top+8||selTop>rect.bottom-8){
    selMenu.hidden=true;return;
   }
   selMenu.hidden=false;
   const mw=selMenu.offsetWidth||430,mh=selMenu.offsetHeight||38;
   const top=(selTop-rect.top<mh+16)?Math.min(window.innerHeight-mh-12,selBottom+8):Math.max(58,selTop-mh-8);
   const left=Math.max(10,Math.min(window.innerWidth-mw-10,selCenterX-mw/2));
   selMenu.style.top=`${Math.round(top)}px`;
   selMenu.style.left=`${Math.round(left)}px`;
  };
  const syncSelectionMenu=()=>{
   if(isDraggingSelection||!body.isConnected)return;
   const selBadge=selMenu.querySelector('#studioSelBadge');
   const previewBox=selMenu.querySelector('#studioInlineSelectionPreview');
   const start=body.selectionStart,end=body.selectionEnd;
   const quote=body.value.slice(start,end);
   const net=MoyuStudioTypesetter.countNetChars(quote);
   if(net>=2){
    const cpStart=Array.from(body.value.slice(0,start)).length;
    const cpEnd=cpStart+Array.from(quote).length;
    activeRange={start:cpStart,end:cpEnd,quote};
    selMenu._activeRange=activeRange;
    if(selBadge)selBadge.textContent=`✂️ ${net}字`;
    if(previewBox&&!previewBox.hidden&&previewBox.dataset.forStart!==String(cpStart))previewBox.hidden=true;
    positionSelectionMenu(start,end);
   }else{
    activeRange=null;selMenu._activeRange=null;
    if(previewBox)previewBox.hidden=true;
    selMenu.hidden=true;
   }
  };
  body.addEventListener('pointerdown',()=>{isDraggingSelection=true});
  body.addEventListener('pointerup',()=>{isDraggingSelection=false;requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('mouseup',()=>{isDraggingSelection=false;requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('keyup',e=>{if(e.key==='Escape')return;requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('scroll',()=>{if(!selMenu.hidden&&activeRange)requestAnimationFrame(syncSelectionMenu)});
  if(!document._studioSelDismissBound){
   document._studioSelDismissBound=true;
   document.addEventListener('pointerdown',e=>{
    const menu=document.querySelector('#studioSelectionMenu');
    if(menu&&!menu.hidden&&!menu.contains(e.target)&&e.target.id!=='chapterBody'){
     const pv=menu.querySelector('#studioInlineSelectionPreview');
     if(pv)pv.hidden=true;
     menu.hidden=true;
    }
   });
   document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){
     const menu=document.querySelector('#studioSelectionMenu');
     if(menu&&!menu.hidden){
      const pv=menu.querySelector('#studioInlineSelectionPreview');
      if(pv)pv.hidden=true;
      menu.hidden=true;
     }
    }
   });
  }
  body.addEventListener('keydown',event=>{
   if(event.key==='Enter'&&!event.isComposing&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey&&!event.altKey){
    if(MoyuStudioTypesetter.readPrefs().autoIndent){
     const pos=body.selectionStart;
     const lineStart=body.value.lastIndexOf('\n',pos-1)+1;
     const curLine=body.value.slice(lineStart,pos);
     if(curLine.startsWith('\u3000\u3000')){
      event.preventDefault();
      const next=body.value.slice(0,pos)+'\n\u3000\u3000'+body.value.slice(body.selectionEnd);
      authorEditBody(next);
      const nextPos=pos+3;
      body.setSelectionRange(nextPos,nextPos);
     }
    }
   }
  });
  body.addEventListener('input',()=>{
   authorSyncChapterGoalBar(MoyuStudioTypesetter.countNetChars(body.value));
   if(MoyuStudioTypesetter.readPrefs().typewriterScroll){
    const before=body.value.slice(0,body.selectionStart);
    const lines=before.split('\n').length;
    const lh=parseFloat(getComputedStyle(body).lineHeight)||32;
    const targetTop=Math.max(0,lines*lh-body.clientHeight*0.45);
    body.scrollTop=targetTop;
   }
  });
 }
}
document.querySelector('#studioQuickExportBtn')?.addEventListener('click',()=>authorOpenQuickExportModal());

/* ========== Studio 第二阶段核心引擎：文风样本仿写 / 反AI套话 / 双版PK / 额度账单 / 首屏三步引导 ========== */
const MoyuStudioVoiceProfile=(()=>{
 const KEY_PREFIX='moyu.studio.voice.';
 const DEFAULT_BANNED_CLICHES=[
  '嘴角勾起一抹','眼神微眯','空气仿佛凝固','修长的手指','眼底闪过一丝',
  '不易察觉的','深吸一口气','不由得','心中暗道','宛如雕塑',
  '莫名的情绪','低沉而富有磁性','嘴角微微上扬','瞳孔骤缩','浑身一震',
  '泛起一丝涟漪','空气中弥漫着','宛如实质','划破寂静','目光如炬',
  '仿佛要将人看穿','一丝若有若无','内心掀起惊涛骇浪','冷笑一声'
 ];
 function loadProfile(pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{
   const raw=JSON.parse(localStorage.getItem(KEY_PREFIX+pid)||'{}');
   return {
    sampleText:typeof raw.sampleText==='string'?raw.sampleText.slice(0,3000):'',
    antiAiEnabled:raw.antiAiEnabled!==false,
    customBanned:Array.isArray(raw.customBanned)?raw.customBanned.map(s=>String(s||'').trim()).filter(Boolean).slice(0,60):[],
    styleNote:typeof raw.styleNote==='string'?raw.styleNote.slice(0,300):''
   };
  }catch{return {sampleText:'',antiAiEnabled:true,customBanned:[],styleNote:''}}
 }
 function saveProfile(patch,pid=typeof requestedProject==='string'?requestedProject:'default'){
  const next={...loadProfile(pid),...(patch||{})};
  next.sampleText=String(next.sampleText||'').slice(0,3000);
  next.styleNote=String(next.styleNote||'').slice(0,300);
  next.antiAiEnabled=next.antiAiEnabled!==false;
  next.customBanned=[...new Set((Array.isArray(next.customBanned)?next.customBanned:[]).map(s=>String(s||'').trim()).filter(Boolean))].slice(0,60);
  try{localStorage.setItem(KEY_PREFIX+pid,JSON.stringify(next))}catch{}
  return next;
 }
 function analyzeStyleSample(text){
  const raw=String(text||'').trim();
  const netChars=Array.from(raw.replace(/\s/g,'')).length;
  if(!netChars)return {chars:0,avgSentenceLen:0,avgParagraphLen:0,dialogueRatio:0,shortSentenceRatio:0,tags:[]};
  const paras=raw.split(/\n+/).map(p=>p.trim()).filter(Boolean);
  const sentences=raw.split(/[。！？!?…\n]+/).map(s=>s.replace(/\s/g,'')).filter(s=>s.length>0);
  const avgSentenceLen=sentences.length?Math.round(sentences.reduce((s,x)=>s+Array.from(x).length,0)/sentences.length):netChars;
  const avgParagraphLen=paras.length?Math.round(netChars/paras.length):netChars;
  const shortCount=sentences.filter(s=>Array.from(s).length<=12).length;
  const shortSentenceRatio=sentences.length?Math.round(shortCount/sentences.length*100):0;
  let dlgChars=0;
  for(const m of raw.matchAll(/[“「『"]([^”」』"\n]+)[”」』"]/g))dlgChars+=Array.from(m[1].replace(/\s/g,'')).length;
  const dialogueRatio=Math.min(100,Math.round(dlgChars/netChars*100));
  const tags=[];
  tags.push(avgSentenceLen<=16?'短句利落快节奏':avgSentenceLen<=26?'长短句错落均衡':'绵密长句叙事');
  tags.push(dialogueRatio>=38?'强对话驱动':dialogueRatio>=18?'叙事对话均衡':'重氛围与心理描写');
  if(avgParagraphLen<=55)tags.push('网文轻段落易读');
  return {chars:netChars,avgSentenceLen,avgParagraphLen,dialogueRatio,shortSentenceRatio,tags};
 }
 function scanCliches(text,profile=loadProfile()){
  const source=String(text||'');
  const words=[...(profile?.antiAiEnabled!==false?DEFAULT_BANNED_CLICHES:[]),...(profile?.customBanned||[])];
  const unique=[...new Set(words.filter(Boolean))];
  const hits=[];
  let total=0;
  for(const phrase of unique){
   let idx=source.indexOf(phrase),count=0,firstIdx=-1;
   while(idx>=0){
    if(firstIdx<0)firstIdx=idx;
    count+=1;total+=1;
    idx=source.indexOf(phrase,idx+phrase.length);
   }
   if(count>0)hits.push({phrase,count,index:firstIdx});
  }
  hits.sort((a,b)=>b.count-a.count);
  return {total,hits};
 }
 function buildStyleDirective(profile=loadProfile()){
  const parts=[];
  if(typeof MoyuStudioBookWizard!=='undefined'&&typeof MoyuStudioBookWizard.loadBookSpec==='function'){
   const savedSpec=MoyuStudioBookWizard.loadBookSpec();
   if(savedSpec&&savedSpec.savedAt){
    const specLine=MoyuStudioBookWizard.buildSpecDirective(savedSpec);
    if(specLine)parts.push(specLine);
   }
  }
  const sample=String(profile?.sampleText||'').trim();
  if(sample){
   const stats=analyzeStyleSample(sample);
   parts.push(`【个人文风样本锚定】模仿以下样本的句式节奏（均值 ${stats.avgSentenceLen} 字/句、对话约 ${stats.dialogueRatio}%、${stats.tags.join('/')}）与叙事质感，严禁照抄原句内容：\n「${sample.slice(0,220)}」`);
  }
  if(profile?.styleNote)parts.push(`【笔法铁律】${profile.styleNote.slice(0,120)}`);
  if(profile?.antiAiEnabled){
   const banned=[...DEFAULT_BANNED_CLICHES.slice(0,12),...(profile?.customBanned||[]).slice(0,8)];
   parts.push(`【去AI味禁词】严禁使用以下套话：${banned.join('、')}；少做旁白心理总结，多用具体动作、对话留白与细节表现情绪。`);
  }
  return parts.join('\n').slice(0,780);
 }
 return {DEFAULT_BANNED_CLICHES,loadProfile,saveProfile,analyzeStyleSample,scanCliches,buildStyleDirective};
})();
globalThis.MoyuStudioVoiceProfile=MoyuStudioVoiceProfile;

function authorRenderVoiceProfileInto(host,{compact=false,onSaved=null}={}){
 if(!host)return;
 const prof=MoyuStudioVoiceProfile.loadProfile();
 const stats=MoyuStudioVoiceProfile.analyzeStyleSample(prof.sampleText);
 const curChapter=chapter();
 const scan=MoyuStudioVoiceProfile.scanCliches(curChapter?.body||'',prof);
 const innerCard=`<section class="studio-voice-card${compact?' is-compact':''}" id="studioVoiceProfileCard">
  <div class="studio-voice-head">
   <div><h3>🎨 个人文风仿写与去 AI 味规范</h3><p class="modal-help">粘贴 500–3,000 字你最满意的片段作为常驻文风样本，执笔作家、编辑部审校与靶向返修都会自动同步你的节奏并拦截禁词。</p></div>
   <span class="studio-voice-badge ${scan.total?'is-warn':'is-ok'}">${curChapter?`本章 AI 套话：${scan.total} 处`:'已就绪'}</span>
  </div>
  <label class="studio-voice-field"><span>个人代表作文风样本（已录入 ${stats.chars.toLocaleString()} / 3,000 字）</span>
   <textarea id="voiceSampleText" rows="${compact?5:4}" maxlength="3000" placeholder="粘贴一段你最满意的原文片段（建议 300–2000 字），墨屿会自动分析你的句长、对话占比与段落节奏，让 AI 写得像你自己…">${esc(prof.sampleText)}</textarea>
  </label>
  ${stats.chars?`<div class="studio-voice-metrics"><span>句均 ${stats.avgSentenceLen} 字</span><span>段均 ${stats.avgParagraphLen} 字</span><span>对话 ${stats.dialogueRatio}%</span>${stats.tags.map(t=>`<span class="studio-voice-tag">${esc(t)}</span>`).join('')}</div>`:''}
  <div class="studio-voice-row">
   <label class="studio-autopilot-toggle"><input type="checkbox" id="voiceAntiAiToggle" ${prof.antiAiEnabled?'checked':''}><span>启用内置 24 条网文去 AI 味套话黑名单</span></label>
  </div>
  <div class="settings-fields">
   <label>额外笔法要求（可选）<input id="voiceStyleNote" maxlength="300" value="${esc(prof.styleNote)}" placeholder="例如：克制冷峻、多用短句动词、严禁大段心理独白"></label>
   <label>自定义禁用词（逗号分隔）<input id="voiceCustomBanned" value="${esc(prof.customBanned.join('，'))}" placeholder="例如：微微一笑，不禁，令人震撼"></label>
  </div>
  ${scan.hits.length?`<div class="studio-voice-scan"><strong>当前章命中套话：</strong>${scan.hits.slice(0,8).map(h=>`<span>${esc(h.phrase)} ×${h.count}</span>`).join('')}</div>`:''}
  <div class="studio-voice-actions">
   <button type="button" class="primary-btn" data-voice-save>保存并同步到 AI 编辑部</button>
   ${curChapter?`<button type="button" class="ghost-btn" data-voice-scan-ch>🔍 扫描本章套话</button>`:''}
  </div>
 </section>`;
 host.innerHTML=compact
  ?innerCard
  :`<details class="studio-settings-drawer"><summary><span>🎨 进阶：个人代表作文风仿写与去 AI 味禁词库</span><small>${stats.chars?`已录 ${stats.chars} 字样本`:'未录入样本'} · ${prof.customBanned.length} 个自定禁词</small></summary>${innerCard}</details>`;
 host.querySelector('[data-voice-save]')?.addEventListener('click',async()=>{
  const customBanned=host.querySelector('#voiceCustomBanned').value.split(/[\n,，、;；]+/).map(s=>s.trim()).filter(Boolean);
  const next=MoyuStudioVoiceProfile.saveProfile({
   sampleText:host.querySelector('#voiceSampleText').value,
   antiAiEnabled:host.querySelector('#voiceAntiAiToggle').checked,
   styleNote:host.querySelector('#voiceStyleNote').value,
   customBanned
  });
  if(backendOnline&&location.protocol!=='file:'){
   try{
    await authorJSON('/api/studio/voice-profile',{
     method:'POST',
     headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'},
     body:JSON.stringify({sample_text:next.sampleText,banned_words:next.customBanned,style_preset:next.styleNote})
    });
   }catch{}
  }
  authorRenderVoiceProfileInto(host,{compact,onSaved});
  if(!compact)host.querySelector('details.studio-settings-drawer')?.setAttribute('open','');
  toast(`文风已保存并同步至 AI 编辑部（样本 ${MoyuStudioTypesetter.countNetChars(next.sampleText)} 字）`);
  if(typeof onSaved==='function')onSaved(next);
 });
 host.querySelector('[data-voice-scan-ch]')?.addEventListener('click',()=>{
  const res=MoyuStudioVoiceProfile.scanCliches(chapter()?.body||'');
  toast(res.total?`当前章共检出 ${res.total} 处 AI 高频套话（${res.hits.slice(0,3).map(h=>h.phrase).join('、')}）`:'当前章非常自然，未检出常见 AI 套话 ✓');
  authorRenderVoiceProfileInto(host,{compact,onSaved});
 });
}
function authorOpenVoiceProfileModal(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-voice-modal"><div class="studio-wiz-head"><div><h3>🎨 本书文风样本与去 AI 味规则</h3></div><button type="button" class="icon-btn" data-close aria-label="关闭文风设置">×</button></div><div data-voice-modal-host></div></div>`;
 document.body.append(wrap);
 const onModalEsc=e=>{if(e.key==='Escape')closeModal()};
 const closeModal=()=>{document.removeEventListener('keydown',onModalEsc);wrap.remove()};
 document.addEventListener('keydown',onModalEsc);
 wrap.addEventListener('click',e=>{if(e.target===wrap)closeModal()});
 wrap.querySelector('[data-close]').onclick=closeModal;
 authorRenderVoiceProfileInto(wrap.querySelector('[data-voice-modal-host]'),{compact:true});
}

async function authorMountQuotaCard(host,{withThinkingPreset=false}={}){
 if(!host)return;
 let q=null;
 if(backendOnline){try{q=await authorJSON('/api/ai/quota')}catch{}}
 const curMaxTokens=Number(authorSettings?.parameters?.max_tokens||3000);
 const curModel=String(authorSettings?.model||aiStatus?.model||'');
 const caps=MoyuStudioModelCapabilities.activeCapabilities();
 const activeProfile=typeof retrievalProfile==='function'?retrievalProfile():caps.retrievalProfile;
 const targetOut=caps.maxOutputTokens||32000;
 const ctxText=caps.known&&caps.contextWindow
  ?`${caps.contextLabel}（${caps.contextWindow.toLocaleString()}）`
  :'未自动识别';
 const loadText=activeProfile
  ?`${activeProfile.recent_window} 近章全文 + ${activeProfile.chapter_top_k} 召回`
  :'标准分层';
 const sourceNote=caps.source==='provider_api'?'接口实时读取':caps.source==='author_override'?'作者自定义容量':caps.source==='model_catalog'?'模型能力库自动匹配':'可在下方指定容量';
 const needSync=withThinkingPreset&&caps.known&&curMaxTokens<targetOut;
 host.innerHTML=`<section class="studio-quota-card is-compact-strip" id="studioQuotaCard">
  <div class="studio-quota-strip-row">
   <span class="studio-quota-pill"><strong>窗口</strong> ${esc(ctxText)}</span>
   <span class="studio-quota-pill"><strong>输出上限</strong> ${curMaxTokens.toLocaleString()}</span>
   <span class="studio-quota-pill"><strong>今日用量</strong> ${q?Number(q.used_runs||0):0} 次 · ${q?Number(q.used_tokens||q.reported_tokens_lower_bound||0).toLocaleString():'—'}</span>
   ${withThinkingPreset?`<div class="studio-quota-strip-actions"><button type="button" class="ghost-btn" data-cap-sync-max title="按模型最大能力自动拉满上下文与输出上限">🚀 拉满能力</button><button type="button" class="ghost-btn" data-cap-custom-ctx="1000000">1M</button><button type="button" class="ghost-btn" data-cap-custom-ctx="256000">256K</button></div>`:''}
  </div>
 </section>`;
 host.querySelector('[data-cap-sync-max]')?.addEventListener('click',async()=>{
  try{
   storage.set(cacheKey(':retrieval-profile'),'');
   const synced=backendOnline?await authorJSON('/api/studio/model-capabilities/sync',{method:'POST',body:JSON.stringify({force:true})}):null;
   if(synced?.settings)authorSettings=synced.settings;
   if(synced?.capabilities)MoyuStudioModelCapabilities.setServerCaps(requestedProject,synced.capabilities);
   const finalOut=Number(synced?.settings?.parameters?.max_tokens||targetOut);
   const input=document.querySelector('#modelMaxTokens');
   if(input){input.value=String(finalOut);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))}
   authorMountQuotaCard(host,{withThinkingPreset});
   toast(`已按模型最大能力拉满：上下文自动全量装载，单次输出上限 ${finalOut.toLocaleString()}`);
  }catch(error){toast(`自动拉满失败：${error.message}`)}
 });
 host.querySelectorAll('[data-cap-custom-ctx]').forEach(btn=>btn.onclick=async()=>{
  const ctxVal=Number(btn.dataset.capCustomCtx);
  const outVal=ctxVal>=500000?64000:32768;
  try{
   storage.set(cacheKey(':retrieval-profile'),'');
   const synced=backendOnline?await authorJSON('/api/studio/model-capabilities/sync',{
    method:'POST',body:JSON.stringify({force:true,custom_context_window:ctxVal,custom_max_output:outVal})
   }):null;
   if(synced?.settings)authorSettings=synced.settings;
   if(synced?.capabilities)MoyuStudioModelCapabilities.setServerCaps(requestedProject,synced.capabilities);
   const input=document.querySelector('#modelMaxTokens');
   if(input){input.value=String(outVal);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))}
   authorMountQuotaCard(host,{withThinkingPreset});
   toast(`已将该模型设为 ${MoyuStudioModelCapabilities.formatScale(ctxVal)} 上下文 · ${outVal.toLocaleString()} 最大输出，创作自动全量装载`);
  }catch(error){toast(`设置模型上下文失败：${error.message}`)}
 });
}
function authorMountSettingsEnhancements(){
 if(authorIsHubConnectionsMode())return;
 authorMountQuotaCard(document.querySelector('#studioSettingsQuotaHost'),{withThinkingPreset:true});
 authorRenderVoiceProfileInto(document.querySelector('#studioVoiceHost'));
}

function authorOpenABCompareModal({mode='chapter',range=null,chapterObj=null,onApplied=null}={}){
 const target=chapterObj||chapter();
 if(!target)return toast('请先选择章节');
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const stateAB={
  running:false,
  a:{status:'idle',text:'',draft:null,error:'',cliches:0},
  b:{status:'idle',text:'',draft:null,error:'',cliches:0}
 };
 wrap.innerHTML=`<div class="modal studio-ab-modal" id="studioABCompareModal">
  <div class="studio-wiz-head"><div><h3>🎲 双版本抽卡 PK（A 版 vs B 版）</h3><p class="modal-help">${mode==='selection'?`针对所选片段（${MoyuStudioTypesetter.countNetChars(range?.quote||'')} 字）生成两种截然不同的改写风格供你并排挑选。`:`针对《${esc(target.title)}》同时生成「强冲突快节奏」与「细腻氛围潜台词」两版草稿供你挑优采纳。`}</p></div><button type="button" class="icon-btn" data-close aria-label="关闭双版本对比">×</button></div>
  <div class="studio-ab-controls"><input id="studioABNote" type="text" placeholder="可选：补充本轮双版共同必须发生的剧情要点…" maxlength="220"><button type="button" class="primary-btn" data-ab-start>🚀 生成 A / B 两版对比</button></div>
  <div class="studio-ab-grid" id="studioABGrid"></div>
 </div>`;
 document.body.append(wrap);
 let disposed=false;
 const close=()=>{disposed=true;wrap.remove()};
 wrap.querySelector('[data-close]').onclick=close;

 function renderAB(){
  const grid=wrap.querySelector('#studioABGrid');if(!grid)return;
  const cards=[
   ['a','🔥 A 版 · 强冲突快节奏','节奏凌厉、动作密集、台词锋利、强悬念推进'],
   ['b','🌙 B 版 · 细腻氛围与潜台词','重五感沉浸、人物微表情与暗涌情绪、克制有留白']
  ];
  grid.innerHTML=cards.map(([k,title,desc])=>{
   const item=stateAB[k];
   const chars=MoyuStudioTypesetter.countNetChars(item.text);
   return `<article class="studio-ab-col" data-ab-col="${k}">
    <div class="studio-ab-col-head"><strong>${title}</strong><span class="studio-ab-stat">${item.status==='running'?'生成中…':item.status==='done'?`${chars} 字 · AI套话 ${item.cliches} 处`:item.status==='error'?'生成失败':'待生成'}</span></div>
    <p class="studio-ab-desc">${desc}</p>
    <div class="studio-ab-text" data-ab-body="${k}">${item.text?esc(item.text):'<span class="workbench-empty">点击上方「生成 A / B 两版对比」开始抽卡…</span>'}</div>
    ${item.error?`<p class="form-error">${esc(item.error)}</p>`:''}
    <div class="studio-ab-foot"><button type="button" class="primary-btn" data-ab-pick="${k}" ${!item.draft?'disabled':''}>✓ 选用 ${k.toUpperCase()} 版进入红绿采纳</button></div>
   </article>`;
  }).join('');
  grid.querySelectorAll('[data-ab-pick]').forEach(btn=>btn.onclick=()=>{
   const chosen=stateAB[btn.dataset.abPick]?.draft;
   if(!chosen)return;
   close();
   activeChapter=target.id;storage.set(cacheKey(':active'),target.id);
   aiDraft=chosen;aiRunId=chosen.ai_run_id;
   if(typeof showCandidateDifference==='function'){
    showCandidateDifference(chosen,{onApplied:info=>{if(typeof onApplied==='function')onApplied(info);toast(`已采用 ${btn.dataset.abPick.toUpperCase()} 版正文`)}});
   }else{displayCandidate(chosen);authorRevealWorkbenchSection('workbenchCandidateSection')}
  });
 }
 async function runOneVariant(key,styleInstruction){
  const item=stateAB[key];
  item.status='running';item.text='';item.error='';item.draft=null;renderAB();
  try{
   if(!backendOnline)throw new Error('请先连接本机服务');
   if(!await syncBackend())throw new Error('请先保存当前草稿');
   const fresh=chapter(target.id)||target;
   const bodyText=String(fresh.body||'');
   const chars=Array.from(bodyText);
   const isSel=mode==='selection'&&range;
   const source={
    project_id:requestedProject,branch_id:state.branch_id||'main',chapter_id:fresh.id,
    source_revision_id:fresh.revision_id,source_body_hash:await sha256(bodyText),
    range:isSel?{start:range.start,end:range.end,quote:range.quote}:{start:chars.length,end:chars.length,quote:''},
    mode:isSel?'replace':'append'
   };
   const voice=MoyuStudioVoiceProfile.buildStyleDirective();
   const note=wrap.querySelector('#studioABNote')?.value?.trim()||'';
   const instruction=`${styleInstruction}${note?'\n作者补充要点：'+note:''}${voice?'\n'+voice:''}`.slice(0,1950);
   const queued=await durableOperation('/api/ai/queue','POST',{
    task:isSel?'polish':'continue',chapter_id:fresh.id,instruction,source,
    material_controls:materialControls(),retrieval_profile:retrievalProfile(),reference_selections:[],
    stream:true,response_format:'text'
   });
   const job=queued.job||queued;
   if(!job?.id)throw new Error('未返回任务编号');
   if(job.ai_run_id){
    (async()=>{
     try{
      const resp=await fetch(`/api/ai/runs/${encodeURIComponent(job.ai_run_id)}/stream`,{
       headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'}
      });
      if(!resp.ok||!resp.body)return;
      const reader=resp.body.getReader();const dec=new TextDecoder();let acc='',buf='';
      while(!disposed){
       const {done,value}=await reader.read();if(done)break;
       buf+=dec.decode(value,{stream:true});const parts=buf.split('\n\n');buf=parts.pop()||'';
       for(const part of parts){
        const dl=part.split('\n').find(l=>l.startsWith('data:'));if(!dl)continue;
        try{const ev=JSON.parse(dl.slice(5));if(typeof ev.text==='string'){acc+=ev.text;item.text=acc;const box=wrap.querySelector(`[data-ab-body="${key}"]`);if(box)box.textContent=acc}}catch{}
       }
      }
     }catch{}
    })();
   }
   let finished=null;
   for(let i=0;i<200;i++){
    if(disposed)return;
    const q=await authorJSON('/api/ai/queue');
    const found=(q.jobs||[]).find(j=>j.id===job.id);
    if(found?.status==='success'){finished=found;break}
    if(found&&['failed','canceled','unknown'].includes(found.status))throw new Error(found.error||found.status);
    await new Promise(r=>setTimeout(r,650));
   }
   if(!finished)throw new Error('生成超时');
   const text=String(finished.result?.structured?.content||finished.result?.text||'').trim();
   if(typeof jobSources!=='undefined')jobSources.set(finished.id,source);
   const draft=(typeof receiveCandidateJob==='function'?receiveCandidateJob(finished):null)||{
    ...(finished.result||{}),task:isSel?'polish':'continue',text,originalText:text,
    model:finished.model||aiStatus.model,ai_run_id:finished.ai_run_id,job_id:finished.id,
    source:finished.source||source,complete:true,decision:'pending',last_seq:1
   };
   candidateStore.set(draft.ai_run_id,draft);persistCandidates();
   item.text=text;item.draft=draft;item.status='done';
   item.cliches=MoyuStudioVoiceProfile.scanCliches(text).total;
   renderAB();
  }catch(error){
   item.status='error';item.error=error.message;renderAB();
  }
 }
 wrap.querySelector('[data-ab-start]').onclick=async()=>{
  if(stateAB.running)return;
  stateAB.running=true;wrap.querySelector('[data-ab-start]').disabled=true;
  try{
   await runOneVariant('a','【版本A：强冲突快节奏】用紧凑短句、高密度动作与直接交锋推进剧情，每段都有局势变化，结尾留下强钩子。');
   if(!disposed)await runOneVariant('b','【版本B：细腻氛围与潜台词】放慢镜头、深挖环境五感与人物潜台词、克制隐忍地展现暗流涌动。');
  }finally{
   stateAB.running=false;
   const btn=wrap.querySelector('[data-ab-start]');if(btn)btn.disabled=false;
  }
 };
 renderAB();
}

function authorOnboardingCard(){
 const configured=authorAIModelConfigured();
 const hasRealChapters=state.chapters.some(c=>!MoyuStudioBookWizard.isDefaultPlaceholderChapter(c)&&MoyuStudioTypesetter.countNetChars(c.body)>=60);
 const hasRealTitle=state.project?.title&&state.project.title!=='未命名长篇';
 if(configured&&hasRealTitle&&hasRealChapters)return '';
 const step1Done=configured,step2Done=hasRealTitle&&state.chapters.length>=2;
 return `<section class="studio-onboarding-card" id="studioOnboardingCard">
  <div class="studio-onboarding-head">
   <div><h3>🚀 三步开启你的 AI 长篇小说创作</h3><p>按下面顺序点完，即可由 4 位 AI 编辑部专家陪你从书名一路写到完结。</p></div>
   <button type="button" class="ghost-btn" data-action="startWriting">使用经典五问开书</button>
  </div>
  <ol class="studio-onboarding-steps">
   <li class="${step1Done?'is-done':''}">
    <span class="studio-ob-num">${step1Done?'✓':'1'}</span>
    <div><strong>连接 AI 大模型</strong><small>${step1Done?`已接通 ${esc(aiStatus?.model||'默认模型')}`:'填入服务商地址与密钥（支持 OpenAI / DeepSeek / 通义 / Anthropic 原生 / 本机 Ollama）'}</small></div>
    <button type="button" class="${step1Done?'ghost-btn':'primary-btn'}" data-dashboard-jump="settings">${step1Done?'调整模型':'去配置模型'}</button>
   </li>
   <li class="${step2Done?'is-done':''}">
    <span class="studio-ob-num">${step2Done?'✓':'2'}</span>
    <div><strong>只填书名，一键生成全书大纲与人物卡</strong><small>${step2Done?`《${esc(state.project.title)}》已建好 ${state.chapters.length} 章框架`:'挑一个故事方向，自动搭好卷章大纲和核心设定'}</small></div>
    <button type="button" class="${step1Done&&!step2Done?'primary-btn':'ghost-btn'}" data-studio-book-wizard>✨ AI 开书向导</button>
   </li>
   <li>
    <span class="studio-ob-num">3</span>
    <div><strong>进入工作台 / 4 人编辑部连续写章</strong><small>支持划词润色、双版 PK、一键排版、红绿对比采纳与自动防穿帮</small></div>
    <button type="button" class="${step1Done&&step2Done?'primary-btn':'ghost-btn'}" data-dashboard-jump="assistant">打开编辑部</button>
   </li>
  </ol>
 </section>`;
}

function authorInitCollapsibleNavGroups(){
 const STORAGE_KEY='moyu.studio.navCollapsed';
 let saved={};try{saved=JSON.parse(localStorage.getItem(STORAGE_KEY)||'{}')||{}}catch{}
 const labels=[...document.querySelectorAll('.sidebar .nav-group-label')];
 labels.forEach((label,idx)=>{
  if(label.dataset.studioCollapsible)return;
  label.dataset.studioCollapsible='1';
  label.setAttribute('role','button');label.setAttribute('tabindex','0');
  const key=label.textContent.trim()||`group_${idx}`;
  const items=[];let sib=label.nextElementSibling;
  while(sib&&!sib.classList.contains('nav-group-label')){if(sib.classList.contains('nav-item'))items.push(sib);sib=sib.nextElementSibling}
  const apply=collapsed=>{
   label.classList.toggle('is-collapsed',!!collapsed);
   label.setAttribute('aria-expanded',String(!collapsed));
   items.forEach(item=>{item.hidden=!!collapsed});
  };
  apply(!!saved[key]);
  const toggle=()=>{
   const next=!label.classList.contains('is-collapsed');
   saved[key]=next;try{localStorage.setItem(STORAGE_KEY,JSON.stringify(saved))}catch{}
   apply(next);
  };
  label.addEventListener('click',toggle);
  label.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle()}});
 });
}

/* ========== Studio 第三阶段核心引擎：多章连写队列 / 旧书批量抽卡 / 分卷滚动摘要 / 全书联动改名 ========== */
const MoyuStudioBatchRunner=(()=>{
 const KEY_PREFIX='moyu.studio.batch.';
 function loadQueue(pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{
   const raw=JSON.parse(localStorage.getItem(KEY_PREFIX+pid)||'null');
   if(raw&&Array.isArray(raw.items))return raw;
  }catch{}
  return {items:[],status:'idle',updatedAt:''};
 }
 function saveQueue(queue,pid=typeof requestedProject==='string'?requestedProject:'default'){
  const next={items:Array.isArray(queue?.items)?queue.items:[],status:queue?.status||'idle',updatedAt:new Date().toISOString()};
  try{localStorage.setItem(KEY_PREFIX+pid,JSON.stringify(next))}catch{}
  return next;
 }
 function createQueue(chapters){
  const list=(Array.isArray(chapters)?chapters:[]).slice(0,5);
  return {
   status:'idle',updatedAt:new Date().toISOString(),
   items:list.map(c=>({
    chapterId:c.id,title:c.title||'未命名章节',status:'pending',
    plannerMemo:'',writerChars:0,aiRunId:'',error:''
   }))
  };
 }
 function updateItem(queue,chapterId,patch){
  return {
   ...queue,
   updatedAt:new Date().toISOString(),
   items:(queue?.items||[]).map(item=>item.chapterId===chapterId?{...item,...(patch||{})}:item)
  };
 }
 function summarize(queue){
  const items=Array.isArray(queue?.items)?queue.items:[];
  const done=items.filter(i=>i.status==='done').length;
  const failed=items.filter(i=>i.status==='error').length;
  const pending=items.filter(i=>i.status==='pending'||i.status==='running').length;
  const totalWords=items.reduce((s,i)=>s+Number(i.writerChars||0),0);
  return {total:items.length,done,failed,pending,totalWords};
 }
 return {loadQueue,saveQueue,createQueue,updateItem,summarize};
})();
globalThis.MoyuStudioBatchRunner=MoyuStudioBatchRunner;

const MoyuStudioBatchExtract=(()=>{
 const STOP_WORDS=new Set([
  '他们','她们','我们','你们','众人','有人','男人','女人','男子','女子','少女','少年','老人','老者',
  '自己','然后','忽然','突然','只是','没有','什么','已经','此刻','这时','接着','随即','对方','声音',
  '心里','心中','此时','如今','于是','然而','不过','可是','因为','所以','如果','虽然','但是','那个',
  '这个','一人','两人','几人','大家','所有人','那人','这人','来人','黑衣人','神秘人','主角','反派'
 ]);
 function extractCandidatesFromChapters(chapters,existingRecords=[]){
  const existingNames=new Set();
  for(const r of (existingRecords||[])){
   if(r?.name)existingNames.add(String(r.name).trim());
   if(Array.isArray(r?.aliases))r.aliases.forEach(a=>{if(a)existingNames.add(String(a).trim())});
  }
  const map=new Map();
  const addHit=(name,type,snippet,chapterTitle)=>{
   const clean=String(name||'').trim();
   if(!clean||clean.length<2||clean.length>14||STOP_WORDS.has(clean)||existingNames.has(clean))return;
   const key=`${type}::${clean}`;
   const cur=map.get(key)||{name:clean,type,count:0,chapters:new Set(),snippet:''};
   cur.count+=1;if(chapterTitle)cur.chapters.add(chapterTitle);
   if(!cur.snippet&&snippet)cur.snippet=snippet;
   map.set(key,cur);
  };
  const speakerRe=/(?:^|[\n。！？!?，,\s\u3000])([\u4e00-\u9fff]{2,4}?)(?:冷笑道|轻笑道|低声道|沉声道|冷声道|开口道|咬牙道|喃喃道|笑道|问道|说道|喝道|叹道|道|说|问)(?=[：:“"「])/g;
  const itemRe=/[《【]([\u4e00-\u9fffA-Za-z0-9·]{2,12})[》】]/g;
  const placeRe=/(?:来到|回到|走进|踏入|走出|离开|抵达|停在|位于)([\u4e00-\u9fff]{2,6}(?:码头|茶楼|长街|书院|钟楼|驿站|古镇|大殿|府邸|山谷|医院|酒吧|大厦|港口|客栈|宗门|旧巷|广场|学院|城|馆|阁|寺|庄))/g;
  for(const ch of (chapters||[])){
   const body=String(ch?.body||'');if(!body)continue;
   const chTitle=ch?.title||'';
   for(const m of body.matchAll(speakerRe)){
    const idx=m.index||0;
    const snip=body.slice(Math.max(0,idx-6),Math.min(body.length,idx+34)).replace(/\n/g,' ');
    addHit(m[1],'人物',snip,chTitle);
   }
   for(const m of body.matchAll(itemRe)){
    const idx=m.index||0;
    const snip=body.slice(Math.max(0,idx-8),Math.min(body.length,idx+32)).replace(/\n/g,' ');
    addHit(m[1],'物品',snip,chTitle);
   }
   for(const m of body.matchAll(placeRe)){
    const idx=m.index||0;
    const snip=body.slice(Math.max(0,idx-6),Math.min(body.length,idx+32)).replace(/\n/g,' ');
    addHit(m[1],'地点',snip,chTitle);
   }
  }
  return [...map.values()]
   .map(item=>({name:item.name,type:item.type,count:item.count,chapterCount:item.chapters.size,snippet:item.snippet}))
   .sort((a,b)=>b.count-a.count||b.chapterCount-a.chapterCount)
   .slice(0,30);
 }
 return {extractCandidatesFromChapters};
})();
globalThis.MoyuStudioBatchExtract=MoyuStudioBatchExtract;

const MoyuStudioVolumeRecap=(()=>{
 function buildVolumeDigest(volume,allChapters=[]){
  const chapters=Array.isArray(allChapters)?allChapters:[];
  const plannedTitles=new Set((volume?.chapters||[]).map(c=>String(c?.title||'').trim()).filter(Boolean));
  let matched=chapters.filter(c=>c&&(c.volume_id===volume?.id||(plannedTitles.size&&plannedTitles.has(String(c.title||'').trim()))));
  if(!matched.length&&volume?.fallbackAll)matched=chapters;
  const lines=[];
  matched.forEach((c,i)=>{
   const recap=String(c.recap||'').trim();
   const goal=String(c.chapter_goal||'').trim();
   const hook=String(c.hook||'').trim();
   const bodyExcerpt=String(c.body||'').replace(/\s+/g,' ').trim().slice(0,72);
   const core=recap||goal||(bodyExcerpt?`${bodyExcerpt}${bodyExcerpt.length>=72?'…':''}`:'尚未成稿');
   lines.push(`• ${c.title||`第${i+1}章`}：${core}${hook?`（伏笔/钩子：${hook.slice(0,40)}）`:''}`);
  });
  const totalWords=matched.reduce((s,c)=>s+MoyuStudioTypesetter.countNetChars(c.body||''),0);
  const digest=lines.length
   ?`【${volume?.title||'本卷'}前情滚动摘要 · 共 ${matched.length} 章 / ${totalWords.toLocaleString()} 字】\n${lines.join('\n')}`.slice(0,950)
   :`【${volume?.title||'本卷'}】尚未匹配到已写正文，请先「建立章节」并完成章节内容后再汇总。`;
  return {matchedCount:matched.length,totalWords,digest};
 }
 return {buildVolumeDigest};
})();
globalThis.MoyuStudioVolumeRecap=MoyuStudioVolumeRecap;

const MoyuStudioGlobalReplace=(()=>{
 function previewReplace(chapters,findText,replaceText,{includeTitles=false}={}){
  const needle=String(findText||'');
  if(!needle)return {matches:[],totalReplacements:0};
  const matches=[];let totalReplacements=0;
  for(const ch of (chapters||[])){
   const body=String(ch?.body||''),title=String(ch?.title||'');
   let count=0,pos=body.indexOf(needle);const snippets=[];
   while(pos>=0){
    count+=1;
    if(snippets.length<3){
     const l=Math.max(0,pos-14),r=Math.min(body.length,pos+needle.length+18);
     snippets.push((l>0?'…':'')+body.slice(l,r).replace(/\n/g,' ')+(r<body.length?'…':''));
    }
    pos=body.indexOf(needle,pos+needle.length);
   }
   if(includeTitles){
    let tp=title.indexOf(needle);
    while(tp>=0){count+=1;tp=title.indexOf(needle,tp+needle.length)}
   }
   if(count>0){
    totalReplacements+=count;
    matches.push({chapter_id:ch.id,title,count,snippets});
   }
  }
  return {matches,totalReplacements};
 }
 return {previewReplace};
})();
globalThis.MoyuStudioGlobalReplace=MoyuStudioGlobalReplace;

function authorOpenBatchRunnerModal({onUpdated=null}={}){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 let queue=MoyuStudioBatchRunner.loadQueue();
 let running=false,paused=false,disposed=false;
 const close=()=>{paused=true;disposed=true;wrap.remove()};
 wrap.innerHTML=`<div class="modal studio-batch-modal" id="studioBatchRunnerModal">
  <div class="studio-wiz-head"><div><h3>📚 多章批量连写队列（受控 2–5 章草稿）</h3><p class="modal-help">勾选连续 2–5 章后，4 人编辑部按章依次核对设定、出施工图并写出正文候选；随时可暂停、续跑或单步重试，每章均由你红绿审阅后落盘。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭批量连写队列">×</button></div>
  <div id="studioBatchBody"></div>
 </div>`;
 document.body.append(wrap);
 wrap.querySelector('[data-close]').onclick=close;

 const defaultSelection=()=>state.chapters.filter(c=>c.status!=='完成').slice(0,3).map(c=>c.id);
 let pickedIds=queue.items.length?queue.items.map(i=>i.chapterId).filter(id=>state.chapters.some(c=>c.id===id)):defaultSelection();
 if(!pickedIds.length&&state.chapters.length)pickedIds=state.chapters.slice(0,Math.min(3,state.chapters.length)).map(c=>c.id);

 function renderBatch(){
  if(disposed)return;
  const host=wrap.querySelector('#studioBatchBody');if(!host)return;
  const summary=MoyuStudioBatchRunner.summarize(queue);
  const picksHtml=state.chapters.map((c,i)=>`<label class="studio-export-check"><input type="checkbox" data-batch-pick="${safeId(c.id)}" ${pickedIds.includes(c.id)?'checked':''} ${running?'disabled':''}><span>第 ${i+1} 章 · ${esc(c.title)} <small>(${MoyuStudioTypesetter.countNetChars(c.body)} 字 · ${esc(c.status)})</small></span></label>`).join('');
  const queueHtml=queue.items.length?queue.items.map((item,idx)=>{
   const stMap={pending:'待排队',running:'正在创作…',done:'候选就绪 ✓',error:'执行中断'};
   const draft=item.aiRunId?candidateStore.get(item.aiRunId):null;
   return `<article class="studio-batch-row" data-batch-state="${item.status}">
    <div><strong>${idx+1}. ${esc(item.title)}</strong><small>${stMap[item.status]||item.status}${item.writerChars?` · 已产出 ${item.writerChars.toLocaleString()} 字`:''}</small>${item.error?`<p class="form-error">${esc(item.error)}</p>`:''}</div>
    <div class="studio-batch-row-actions">${draft?`<button type="button" class="primary-btn" data-batch-adopt="${safeId(item.chapterId)}" data-run-id="${safeId(item.aiRunId)}">✓ 红绿审阅采纳</button>`:''}${item.status==='error'&&!running?`<button type="button" class="ghost-btn" data-batch-retry="${safeId(item.chapterId)}">重试本章</button>`:''}</div>
   </article>`;
  }).join(''):'<p class="workbench-empty">在上方勾选 2–5 个章节，再点击「启动批量连写队列」。</p>';
  host.innerHTML=`<div class="studio-batch-picker">
   <div class="studio-export-scope-head"><strong>选择待连写章节（最多 5 章，已选 ${pickedIds.length} 章 · 预计调用约 ${pickedIds.length*2} 次）</strong>
   <div><button type="button" class="ghost-btn" data-batch-add-ch ${running?'disabled':''}>＋ 自动补建 1 章</button></div></div>
   <div class="studio-export-list">${picksHtml}</div>
  </div>
  <div class="studio-batch-controls">
   <button type="button" class="primary-btn" data-batch-start ${running||!pickedIds.length?'disabled':''}>${running?'连写队列运行中…':summary.done>0&&summary.pending>0?'▶ 继续剩余章节':'🚀 启动多章连写队列'}</button>
   ${running?`<button type="button" class="ghost-btn" data-batch-pause>⏸ 本章后暂停</button>`:''}
   <button type="button" class="ghost-btn" data-batch-reset ${running?'disabled':''}>重置队列</button>
   <span class="studio-ma-streak-pill">进度 ${summary.done}/${summary.total} 章 · 累计产出 ${summary.totalWords.toLocaleString()} 字</span>
  </div>
  <div class="studio-batch-list">${queueHtml}</div>`;

  host.querySelectorAll('[data-batch-pick]').forEach(cb=>cb.onchange=()=>{
   const id=cb.dataset.batchPick;
   if(cb.checked){
    if(pickedIds.length>=5){cb.checked=false;return toast('单轮受控批量队列最多勾选 5 章')}
    if(!pickedIds.includes(id))pickedIds.push(id);
   }else{pickedIds=pickedIds.filter(x=>x!==id)}
   queue=MoyuStudioBatchRunner.saveQueue(MoyuStudioBatchRunner.createQueue(state.chapters.filter(c=>pickedIds.includes(c.id))));
   renderBatch();
  });
  host.querySelector('[data-batch-add-ch]')?.addEventListener('click',async()=>{
   try{
    const nextNum=state.chapters.length+1;
    if(backendOnline){
     await durableOperation('/api/chapters','POST',{title:`第${nextNum}章 续写新章`,body:''});
     await hydrate();
    }else{
     state.chapters.push({id:crypto.randomUUID(),title:`第${nextNum}章 续写新章`,body:'',status:'草稿',updated:Date.now()});save();
    }
    const created=state.chapters[state.chapters.length-1];
    if(created&&pickedIds.length<5)pickedIds.push(created.id);
    queue=MoyuStudioBatchRunner.saveQueue(MoyuStudioBatchRunner.createQueue(state.chapters.filter(c=>pickedIds.includes(c.id))));
    renderBatch();toast(`已补建《${created?.title||'新章节'}》`);
   }catch(error){toast(`补建章节失败：${error.message}`)}
  });
  host.querySelector('[data-batch-reset]')?.addEventListener('click',()=>{
   queue=MoyuStudioBatchRunner.saveQueue(MoyuStudioBatchRunner.createQueue(state.chapters.filter(c=>pickedIds.includes(c.id))));
   renderBatch();toast('批量连写队列已重置');
  });
  host.querySelector('[data-batch-pause]')?.addEventListener('click',()=>{paused=true;toast('将在当前章节完成后暂停队列')});
  host.querySelectorAll('[data-batch-adopt]').forEach(btn=>btn.onclick=()=>{
   const cid=btn.dataset.batchAdopt,rid=btn.dataset.runId;
   const draft=candidateStore.get(rid);
   if(!draft)return toast('该章候选已过期，可重新生成');
   activeChapter=cid;storage.set(cacheKey(':active'),cid);
   aiDraft=draft;aiRunId=draft.ai_run_id;
   if(typeof showCandidateDifference==='function'){
    showCandidateDifference(draft,{onApplied:()=>{if(typeof onUpdated==='function')onUpdated();renderBatch();toast('本章候选已写入正文')}});
   }
  });
  host.querySelectorAll('[data-batch-retry]').forEach(btn=>btn.onclick=()=>runQueue(btn.dataset.batchRetry));
  host.querySelector('[data-batch-start]')?.addEventListener('click',()=>runQueue(null));
 }

 async function runQueue(onlyChapterId=null){
  if(running)return;
  if(!queue.items.length||!onlyChapterId&&!queue.items.some(i=>pickedIds.includes(i.chapterId))){
   queue=MoyuStudioBatchRunner.saveQueue(MoyuStudioBatchRunner.createQueue(state.chapters.filter(c=>pickedIds.includes(c.id))));
  }
  running=true;paused=false;
  const cfg=MoyuStudioMultiAgent.loadConfig();
  const preset=MoyuStudioMultiAgent.getPreset(cfg.presetId);
  let carryBridge='';
  renderBatch();
  try{
   for(const item of queue.items){
    if(disposed||paused)break;
    if(onlyChapterId&&item.chapterId!==onlyChapterId)continue;
    if(!onlyChapterId&&item.status==='done'){
     if(item.plannerMemo)carryBridge=item.plannerMemo.slice(0,220);
     continue;
    }
    const ch=chapter(item.chapterId);
    if(!ch){
     queue=MoyuStudioBatchRunner.saveQueue(MoyuStudioBatchRunner.updateItem(queue,item.chapterId,{status:'error',error:'章节不存在'}));
     renderBatch();continue;
    }
    queue=MoyuStudioBatchRunner.saveQueue(MoyuStudioBatchRunner.updateItem(queue,item.chapterId,{status:'running',error:''}));
    renderBatch();
    try{
     const loreMemo=MoyuStudioMultiAgent.buildLoreChecklist({chapter:ch,records:state.records,plot:state.plot,memory:state.memory});
     const planPrompt=`你现在担任【策划总编】（流派：${preset.name}）。请为《${ch.title}》设计清晰的场景施工图（严格返回 pov、location、goal、obstacle、exit JSON 字段）。${carryBridge?`\n紧接前一章剧情承接：${carryBridge}`:''}`;
     const planRes=await authorMultiAgentEnqueueAndWait('scene',ch,planPrompt,{responseFormat:'json',alive:()=>!disposed});
     if(!planRes||disposed)break;
     const formattedPlan=MoyuStudioMultiAgent.formatPlannerOutput(planRes.job.result,ch);
     const writerPrompt=MoyuStudioMultiAgent.composeWriterInstruction({
      preset,customPersona:MoyuStudioMultiAgent.effectivePersona('writer',cfg),
      plannerMemo:formattedPlan.memo,loreMemo,chapter:ch,extraNote:carryBridge?`衔接前章：${carryBridge.slice(0,140)}`:''
     });
     const writeRes=await authorMultiAgentEnqueueAndWait('continue',ch,writerPrompt,{responseFormat:'text',budgeted:Boolean(cfg.longChapter),alive:()=>!disposed});
     if(!writeRes||disposed)break;
     const text=String(writeRes.job.result?.structured?.content||writeRes.job.result?.text||'').trim();
     if(!text)throw new Error('执笔作家未返回正文');
     if(typeof jobSources!=='undefined'&&writeRes.job.id&&writeRes.source)jobSources.set(writeRes.job.id,writeRes.source);
     const draft=(typeof receiveCandidateJob==='function'?receiveCandidateJob(writeRes.job):null)||{
      ...(writeRes.job.result||{}),task:'continue',text,originalText:text,model:writeRes.job.model||aiStatus.model,
      ai_run_id:writeRes.job.ai_run_id,job_id:writeRes.job.id,source:writeRes.job.source||writeRes.source,
      complete:true,decision:'pending',last_seq:1
     };
     candidateStore.set(draft.ai_run_id,draft);persistCandidates();
     const chars=MoyuStudioTypesetter.countNetChars(text);
     carryBridge=formattedPlan.memo.slice(0,220);
     queue=MoyuStudioBatchRunner.saveQueue(MoyuStudioBatchRunner.updateItem(queue,item.chapterId,{
      status:'done',plannerMemo:formattedPlan.memo,writerChars:chars,aiRunId:draft.ai_run_id,error:''
     }));
     renderBatch();
    }catch(error){
     queue=MoyuStudioBatchRunner.saveQueue(MoyuStudioBatchRunner.updateItem(queue,item.chapterId,{status:'error',error:error.message}));
     renderBatch();
     if(!onlyChapterId)break;
    }
   }
  }finally{
   running=false;
   if(!disposed)renderBatch();
   if(typeof onUpdated==='function')onUpdated();
  }
 }
 renderBatch();
}

function authorOpenBatchExtractModal(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 let candidates=MoyuStudioBatchExtract.extractCandidatesFromChapters(state.chapters,state.records);
 wrap.innerHTML=`<div class="modal studio-extract-modal" id="studioBatchExtractModal">
  <div class="studio-wiz-head"><div><h3>📥 从章节批量提炼人物与设定卡</h3><p class="modal-help">导入旧书或写完多章后，可 0 费用瞬间扫出高频人物、地点与器物，或调用 AI 深度整理，勾选即可一键批量入库。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭批量提炼">×</button></div>
  <div class="studio-extract-bar">
   <label>起始章 <input id="extStart" type="number" min="1" max="${Math.max(1,state.chapters.length)}" value="1"></label>
   <label>结束章 <input id="extEnd" type="number" min="1" max="${Math.max(1,state.chapters.length)}" value="${Math.max(1,state.chapters.length)}"></label>
   <button type="button" class="primary-btn" data-ext-rule>⚡ 0 费用本机极速提炼</button>
   <button type="button" class="ghost-btn" data-ext-ai>🤖 AI 深度提炼（当前范围首章）</button>
  </div>
  <div id="studioExtractList"></div>
  <div class="modal-actions"><button type="button" class="ghost-btn" data-close-foot>关闭</button><button type="button" class="primary-btn" data-ext-commit>✓ 批量入库所选设定卡</button></div>
 </div>`;
 document.body.append(wrap);
 const close=()=>wrap.remove();
 wrap.querySelector('[data-close]').onclick=close;
 wrap.querySelector('[data-close-foot]').onclick=close;
 const scopedChapters=()=>{
  const s=Math.max(1,Number(wrap.querySelector('#extStart').value)||1);
  const e=Math.max(s,Number(wrap.querySelector('#extEnd').value)||state.chapters.length);
  return state.chapters.slice(s-1,e);
 };
 function renderList(){
  const host=wrap.querySelector('#studioExtractList');
  if(!candidates.length){
   host.innerHTML='<div class="empty">所选章节范围内暂未发现尚未入库的高频新人物/地点/物品（已有设定卡已自动去重）。</div>';
   return;
  }
  host.innerHTML=`<div class="studio-extract-grid">${candidates.map((c,i)=>`<article class="studio-extract-row">
   <input type="checkbox" data-ext-idx="${i}" checked aria-label="选中${esc(c.name)}">
   <div class="studio-extract-main">
    <div class="studio-extract-top"><input type="text" data-ext-name="${i}" value="${esc(c.name)}"><select data-ext-type="${i}">${['人物','地点','物品','势力','设定'].map(t=>`<option ${c.type===t?'selected':''}>${t}</option>`).join('')}</select><span class="studio-extract-freq">出现 ${c.count} 次</span></div>
    <input type="text" data-ext-desc="${i}" value="${esc(c.snippet?`【原文线索】${c.snippet}`:`从正文中批量提炼的${c.type}`)}" placeholder="简短描述">
   </div>
  </article>`).join('')}</div>`;
 }
 wrap.querySelector('[data-ext-rule]').onclick=()=>{
  candidates=MoyuStudioBatchExtract.extractCandidatesFromChapters(scopedChapters(),state.records);
  renderList();toast(`本机扫描完成，发现 ${candidates.length} 条未入库候选设定`);
 };
 wrap.querySelector('[data-ext-ai]').onclick=async e=>{
  const chs=scopedChapters();if(!chs.length)return toast('所选范围没有章节');
  const btn=e.currentTarget;btn.disabled=true;btn.textContent='AI 分析中…';
  try{
   const res=await authorMultiAgentEnqueueAndWait('summary',chs[0],'请从本章提取核心人物、关键物品与未解线索，简明列出。',{responseFormat:'json'});
   const st=res?.job?.result?.structured;
   const lines=[...(st?.events||[]),...(st?.state_changes||[]),...(st?.open_threads||[])];
   lines.slice(0,6).forEach((line,idx)=>{
    const text=String(line||'').trim();if(!text)return;
    candidates.unshift({name:text.slice(0,10),type:idx<3?'人物':'设定',count:1,chapterCount:1,snippet:text});
   });
   renderList();toast('AI 已补充提炼线索，可编辑名称后入库');
  }catch(error){toast(`AI 提炼未完成：${error.message}`)}
  finally{btn.disabled=false;btn.textContent='🤖 AI 深度提炼（当前范围首章）'}
 };
 wrap.querySelector('[data-ext-commit]').onclick=async e=>{
  const checked=[...wrap.querySelectorAll('[data-ext-idx]:checked')].map(cb=>Number(cb.dataset.extIdx));
  if(!checked.length)return toast('请至少勾选 1 条候选设定');
  const btn=e.currentTarget;btn.disabled=true;
  let added=0;
  try{
   for(const i of checked){
    const name=wrap.querySelector(`[data-ext-name="${i}"]`)?.value?.trim();
    const type=wrap.querySelector(`[data-ext-type="${i}"]`)?.value||'设定';
    const description=wrap.querySelector(`[data-ext-desc="${i}"]`)?.value?.trim()||'';
    if(!name)continue;
    if(backendOnline){
     await durableOperation('/api/records','POST',{type,name,description,aliases:[]});
    }else{
     state.records.push({id:crypto.randomUUID(),type,name,description,aliases:[]});
    }
    added+=1;
   }
   if(backendOnline)await hydrate();else save();
   render();close();toast(`已批量入库 ${added} 张设定卡`);
  }catch(error){btn.disabled=false;toast(`批量入库部分中断：${error.message}`)}
 };
 renderList();
}

function authorOpenVolumeRecapModal(volumeId){
 const vol=authorBlueprint?.volumes?.find(v=>v.id===volumeId);
 if(!vol)return toast('未找到该分卷');
 const digestInfo=MoyuStudioVolumeRecap.buildVolumeDigest({...vol,fallbackAll:(authorBlueprint?.volumes||[]).length===1},state.chapters);
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-recap-modal" id="studioVolumeRecapModal">
  <div class="studio-wiz-head"><div><h3>📜 分卷前情滚动摘要 · ${esc(vol.title)}</h3><p class="modal-help">已匹配本卷 ${digestInfo.matchedCount} 章（共 ${digestInfo.totalWords.toLocaleString()} 字）。写入分卷摘要后，后续百章续写将自动带上本卷前情脉络。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭分卷摘要">×</button></div>
  <textarea id="studioVolRecapText" rows="9" maxlength="3000">${esc(digestInfo.digest)}</textarea>
  <div class="modal-actions">
   <button type="button" class="ghost-btn" data-close-foot>取消</button>
   <button type="button" class="primary-btn" data-vol-recap-save>✓ 写入本卷摘要并保存规划</button>
  </div>
 </div>`;
 document.body.append(wrap);
 const close=()=>wrap.remove();
 wrap.querySelector('[data-close]').onclick=close;
 wrap.querySelector('[data-close-foot]').onclick=close;
 wrap.querySelector('[data-vol-recap-save]').onclick=async e=>{
  if(authorBlueprintLocked())return toast('规划正在生成中，暂不可保存');
  e.currentTarget.disabled=true;
  vol.summary=wrap.querySelector('#studioVolRecapText').value.trim();
  authorBlueprintDirty=true;authorCacheBlueprint();
  await authorSaveBlueprint();
  authorRenderBlueprint();
  close();toast(`已更新《${vol.title}》前情摘要`);
 };
}

function authorOpenGlobalReplaceModal({initialFind='',recordId=''}={}){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const linkedRecord=recordId?state.records.find(r=>r.id===recordId):null;
 let lastMatches=[];
 wrap.innerHTML=`<div class="modal studio-replace-modal" id="studioGlobalReplaceModal">
  <div class="studio-wiz-head"><div><h3>🔁 全书跨章安全替换与角色联动改名</h3><p class="modal-help">先预览全书各章命中位置，确认后再原子批量修改，每章都会自动保留独立历史版本，随时可回滚。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭全书替换">×</button></div>
  <div class="settings-fields">
   <label>查找词 / 旧角色名<input id="grFind" type="text" maxlength="500" value="${esc(initialFind)}" placeholder="例如：沈旧名"></label>
   <label>替换为 / 新角色名<input id="grReplace" type="text" maxlength="500" placeholder="例如：沈清晏"></label>
  </div>
  <div class="studio-gr-opts">
   <label class="studio-autopilot-toggle"><input type="checkbox" id="grIncludeTitles" checked><span>同时替换章节标题中的命中词</span></label>
   <label class="studio-autopilot-toggle"><input type="checkbox" id="grSyncRecord" ${linkedRecord?'checked':''}><span>同步更新同名设定卡主名（旧名自动保留进别名）</span></label>
  </div>
  <div class="studio-tk-actions">
   <button type="button" class="primary-btn" data-gr-preview>🔍 扫描全书预览</button>
   <button type="button" class="primary-btn" data-gr-apply disabled>✓ 确认原子替换所选章节</button>
  </div>
  <div id="studioGrResult"><p class="workbench-empty">填写查找词和替换词后，点击「扫描全书预览」核对全部命中章节。</p></div>
 </div>`;
 document.body.append(wrap);
 const close=()=>wrap.remove();
 wrap.querySelector('[data-close]').onclick=close;

 async function doPreview(){
  const findVal=wrap.querySelector('#grFind').value;
  const repVal=wrap.querySelector('#grReplace').value;
  const includeTitles=wrap.querySelector('#grIncludeTitles').checked;
  if(!findVal)return toast('请先输入查找词');
  let data=null;
  if(backendOnline){
   try{
    data=await authorJSON('/api/studio/replace-across-book',{method:'POST',body:JSON.stringify({find:findVal,replace:repVal,preview_only:true,include_titles:includeTitles})});
   }catch{}
  }
  if(!data){
   const local=MoyuStudioGlobalReplace.previewReplace(state.chapters,findVal,repVal,{includeTitles});
   data={matches:local.matches,total_replacements:local.totalReplacements};
  }
  lastMatches=data.matches||[];
  const resHost=wrap.querySelector('#studioGrResult');
  const applyBtn=wrap.querySelector('[data-gr-apply]');
  applyBtn.disabled=!lastMatches.length;
  if(!lastMatches.length){
   resHost.innerHTML='<p class="workbench-empty">全书未找到包含该词的章节。</p>';
   return;
  }
  resHost.innerHTML=`<p class="studio-gr-summary">共在 <strong>${lastMatches.length}</strong> 个章节中找到 <strong>${Number(data.total_replacements||0)}</strong> 处匹配：</p>
   <div class="studio-export-list">${lastMatches.map(m=>`<label class="studio-gr-item"><input type="checkbox" data-gr-ch="${safeId(m.chapter_id)}" checked><div><strong>${esc(m.title)}（${m.count} 处）</strong>${(m.snippets||[]).map(s=>`<small>${esc(s)}</small>`).join('')}</div></label>`).join('')}</div>`;
 }
 wrap.querySelector('[data-gr-preview]').onclick=doPreview;
 wrap.querySelector('[data-gr-apply]').onclick=async e=>{
  const findVal=wrap.querySelector('#grFind').value;
  const repVal=wrap.querySelector('#grReplace').value;
  const includeTitles=wrap.querySelector('#grIncludeTitles').checked;
  const syncRec=wrap.querySelector('#grSyncRecord').checked;
  const chIds=[...wrap.querySelectorAll('[data-gr-ch]:checked')].map(cb=>cb.dataset.grCh);
  if(!findVal||!chIds.length)return toast('请至少保留 1 个待替换章节');
  const btn=e.currentTarget;btn.disabled=true;
  try{
   let applied=false,updatedCount=0,totalRep=0;
   if(backendOnline){
    if(!await syncBackend())throw new Error('请先保存当前草稿');
    try{
     const res=await authorJSON('/api/studio/replace-across-book',{method:'POST',body:JSON.stringify({find:findVal,replace:repVal,chapter_ids:chIds,preview_only:false,include_titles:includeTitles})});
     if(res?.state){
      updatedCount=res.updated_chapters||0;totalRep=res.total_replacements||0;applied=true;
      await hydrate();
     }
    }catch{}
   }
   if(!applied){
    for(const c of state.chapters){
     if(!chIds.includes(c.id))continue;
     const nextBody=String(c.body||'').split(findVal).join(repVal);
     const nextTitle=includeTitles?String(c.title||'').split(findVal).join(repVal):c.title;
     if(nextBody!==c.body||nextTitle!==c.title){c.body=nextBody;c.title=nextTitle;c.updated=Date.now();updatedCount+=1}
    }
    save();if(backendOnline)await syncBackend().catch(()=>{});
   }
   if(syncRec&&repVal.trim()){
    const targetRec=linkedRecord||state.records.find(r=>String(r.name||'').trim()===findVal.trim());
    if(targetRec){
     const nextAliases=[...new Set([...(Array.isArray(targetRec.aliases)?targetRec.aliases:[]),findVal.trim()])].filter(a=>a!==repVal.trim());
     targetRec.name=repVal.trim();targetRec.aliases=nextAliases;
     if(backendOnline){
      await durableOperation(`/api/records/${encodeURIComponent(targetRec.id)}`,'PATCH',{type:targetRec.type,name:targetRec.name,description:targetRec.description,aliases:nextAliases});
      await hydrate();
     }else save();
    }
   }
   render();close();
   toast(`全书替换完成：已更新 ${updatedCount} 章${totalRep?`（共 ${totalRep} 处）`:''}`);
  }catch(error){btn.disabled=false;toast(`全书替换失败：${error.message}`)}
 };
 if(initialFind)doPreview();
}

function authorEnhanceSearchView(){
 const head=document.querySelector('#main .view-head');
 if(!head||head.querySelector('[data-studio-global-replace]'))return;
 let actionsHost=head.querySelector('.view-head-actions');
 if(!actionsHost){actionsHost=document.createElement('div');actionsHost.className='view-head-actions';head.append(actionsHost)}
 const btn=document.createElement('button');
 btn.type='button';btn.className='primary-btn';btn.dataset.studioGlobalReplace='1';
 btn.textContent='🔁 全书替换 / 角色改名';
 btn.onclick=()=>{
  const q=document.querySelector('#searchInput')?.value?.trim()||'';
  authorOpenGlobalReplaceModal({initialFind:q});
 };
 actionsHost.append(btn);
}

/* ========== Studio 实时创作直播舱 + 小编·主编双审打分 + 低分一键打回重修闭环 ========== */
const MoyuStudioEditorialAudit=(()=>{
 const AI_CLICHES=[
  ['瞳孔骤缩','改用倒吸凉气、指节扣死器物或下意识后撤半步等具体生理动作'],
  ['嘴角勾起一抹','直接写冷笑声、抬眼逼视或压低嗓音的反问，去掉油腻表情包'],
  ['不易察觉的弧度','用具体微动作或台词停顿代替“不易察觉的弧度”'],
  ['空气仿佛凝固','改写环境声响突然消失、烛火一顿或旁人呼吸发紧等五感压迫'],
  ['眼底闪过一丝','改为目光猛地钉在某物上、喉结滚动或话锋骤转'],
  ['修长的手指','如无剧情必要删去刻板外貌形容，聚焦手指正在做的动作'],
  ['宛如一潭死水','用冷硬眼神、沉默几秒后抛出的冷话代替陈旧比喻'],
  ['深吸一口气','用攥紧衣角、抵住桌沿或咽下血腥味等更有张力的缓冲动作'],
  ['心中五味杂陈','禁止抽象情绪总结，用矛盾动作或吞回半截话呈现内心撕扯'],
  ['百感交集','禁止抽象概括情绪，拆解为具体触感、记忆闪回或失手动作'],
  ['不知道过了多久','改为具体时间锚点（如水漏滴了三声、烟灰积到半寸）'],
  ['总而言之','小说正文严禁论文式过渡词，直接切入下一幕行动'],
  ['综上所述','小说正文严禁总结报告腔，删除并用事件结果推动'],
  ['未来的路还很长','严禁尾段鸡汤升华，章末必须停在具体危机、悬念或倒计时上'],
  ['新的征程','严禁空泛口号收尾，改为下一章必须立刻面对的难题或异变'],
  ['命运的齿轮','删除网红套话，用具体的蝴蝶效应事件替代'],
  ['令人不寒而栗','不要直接宣布“恐怖”，写寒毛竖起、冷汗滑落等体感'],
  ['不由得','减少过滤词，直接呈现人物的反应和动作'],
  ['不禁','减少过滤词，直接写出人物做了什么'],
  ['仿佛在诉说','删去虚浮拟人修辞，回到扎实具体的场景画面']
 ];
 const META_RE=/(?:<\s*(?:think|analysis|reasoning)\s*>|^\s*(?:#{1,6}\s*)?(?:思考过程|推理过程|创作思路|写作计划|分析|构思正文)\s*[:：]?)/im;
 const QUOTE_RE=/“([^”]{1,600})”|「([^」]{1,600})」|『([^』]{1,600})』|"([^"\n]{2,600})"/g;
 const WEATHER_OPEN_RE=/^(?:清晨|早晨|傍晚|夜幕|阳光|微风|细雨|天空|乌云|月亮|暮色|初春|深秋|寒冬|这一天|转眼间|时光荏苒|岁月如梭).{0,26}(?:洒在|降临|拂过|飘落|笼罩|挂在|过去|流逝)/;
 const OPEN_ACTION_RE=/[“「『？！!?]|砰|哐|咔嚓|轰|叮|滴答|血|刀|剑|枪|火|警报|撞|踹|抓|按住|推开|逼近|冷笑|厉声|死|杀|逃|抢|砸|震|裂|响/;
 const CONFLICT_TOKENS=['却','突然','猛地','骤然','冷笑','质问','逼近','拦住','反手','打断','撕破','背叛','陷阱','底牌','代价','威胁','赌','抢','杀','死','血','痛','惊','撞','砸','踹','逃','追','藏','破绽','证据','交易','筹码','拒绝','挑衅','算计','反转','失控','警报','危机','崩塌','逼问','对峙','压迫','狠','怒','冷声','喝道','扣住','抵住','刺','劈','躲','挡','轰','炸','碎'];
 const SENSORY_TOKENS=['血腥','铁锈','潮湿','冰凉','滚烫','刺眼','昏暗','苍白','猩红','漆黑','喘息','咳嗽','嘶哑','低沉','闷响','咔嚓','滴答','呼啸','颤抖','发麻','青筋','冷汗','指节','掌心','喉结','肩头','衣领','靴底','铜','铁','木','烟味','焦味','咸腥','泥水','碎玻璃','灰尘','阴影','火光','月光','寒风','攥紧','按住','扯住','推开','甩开','俯身','侧身','眯眼','皱眉','咬牙','砂','油','磨','裂','磕','烫','涩','腥','麻','颤'];
 const ABSTRACT_EMO_RE=/(?:他|她|我)(?:非常|十分|极为|感到|觉得|心里|心中)(?:愤怒|开心|难过|伤心|紧张|害怕|震惊|感动|绝望|兴奋|无奈|愧疚)/g;
 const FLAT_END_RE=/(?:告一段落|各自(?:回去|散去|休息|安睡)|洗漱睡下|进入了梦乡|充满了希望|期待着明天|一切都(?:结束|恢复了平静)|未来的路还很长|新的(?:一天|开始|征程)|带着微笑(?:离开|睡去))/;
 const HOOK_END_RE=/[？！?!…]$|(?:就在这时|忽然|突然|下一秒|门外|身后|屏幕|电话|纸条|声音|脚步声|警报|黑影|倒计时|字迹|血迹|不对|等等|是谁|完了|死了|来了|打开|亮起|响起|低声道|冷笑道)/;
 const OMNI_HOP_RE=/(?:他|男[人子])(?:心想|暗想|心中暗道|不禁想)[^。\n]{0,45}[。，；][^。\n]{0,20}(?:她|女[人子])(?:也|却)?(?:心想|暗想|心中暗道|暗暗觉得)/;
 const SPEECH_ANCHOR_RE=/(?:按住|攥紧|抬眼|侧头|冷笑|压低|敲了敲|推开|眯起|顿了顿|扫了|盯着|甩|抓|俯身|起身|退后|指尖|喉结|眉头|嗓音|步子|脚步|目光)/g;
 const PLANNING_TASKS=new Set(['scene','outline','brainstorm','summary','check']);

 const auditCache=new Map();
 const serverInFlight=new Set();
 const scoreHistory=new Map();
 const autoServerAuditedRuns=new Set();
 const editorialUiState=new Map();
 function getUiState(runId){
  const k=String(runId||'default');
  if(!editorialUiState.has(k))editorialUiState.set(k,{detailsOpen:false,checkedIds:null,authorNote:''});
  return editorialUiState.get(k);
 }

 function netLen(s){return String(s||'').replace(/\s+/g,'').length}
 function countSubstr(hay,needle){
  if(!hay||!needle)return 0;
  let c=0,pos=0;
  while((pos=hay.indexOf(needle,pos))!==-1){c++;pos+=needle.length}
  return c;
 }
 function snippetOf(text,needle){
  const pos=text.indexOf(needle);if(pos<0)return needle;
  const l=Math.max(0,pos-14),r=Math.min(text.length,pos+needle.length+18);
  return `${l>0?'…':''}${text.slice(l,r).replace(/\n/g,' ')}${r<text.length?'…':''}`;
 }
 function gradeOf(total){
  if(total>=90)return ['S','精品爆款稿'];
  if(total>=80)return ['A','及格连载稿'];
  if(total>=70)return ['B','勉强能看·需大修'];
  if(total>=60)return ['C','平庸水稿·建议打回'];
  return ['D','扑街废稿·必须退稿'];
 }
 function dimStatus(score,maxScore){
  const r=maxScore>0?score/maxScore:0;
  return r>=0.8?'pass':r>=0.65?'warn':'fail';
 }
 function extractGoalKeywords(raw){
  const stop=new Set(['本章','章节','主角','剧情','推进','完成','内容','故事','继续','展开','需要','应该','进行','一个','我们','他们','自己','因为','所以','如果','通过','以及','还是','没有','已经','开始','之后','之前','核心','目标']);
  const hits=String(raw||'').match(/[\u4e00-\u9fff]{2,6}/g)||[];
  const out=[];
  for(const w of hits){if(!stop.has(w)&&!out.includes(w)){out.push(w);if(out.length>=6)break}}
  return out;
 }
 function activeProjectProfile(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'';
  const hubItem=Array.isArray(authorProjects)?authorProjects.find(p=>p.id===pid):null;
  const localSpec=typeof MoyuStudioBookWizard!=='undefined'&&pid?MoyuStudioBookWizard.loadBookSpec(pid):null;
  return {
   pov:hubItem?.pov||localSpec?.pov||'',
   protagonist:hubItem?.protagonist||localSpec?.protagonist||'',
   genre:hubItem?.genre||state?.project?.genre||'',
   channel:hubItem?.channel||localSpec?.channel||''
  };
 }
 function activeBannedCliches(){
  try{
   if(typeof MoyuStudioVoiceProfile!=='undefined'){
    const prof=typeof MoyuStudioVoiceProfile.loadProfile==='function'
     ?MoyuStudioVoiceProfile.loadProfile()
     :MoyuStudioVoiceProfile.load?.();
    const list=Array.isArray(prof?.customBanned)?prof.customBanned:(Array.isArray(prof?.bannedCliches)?prof.bannedCliches:[]);
    if(list.length)return list.filter(Boolean);
   }
  }catch{}
  return [];
 }
 function historyKey(chapterId,task){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default';
  return `${pid}::${chapterId||'none'}::${task||'continue'}`;
 }
 function rememberRewriteBaseline(chapterId,task,audit,runId){
  if(!audit||typeof audit.total_score!=='number')return;
  const k=historyKey(chapterId,task);
  const prev=scoreHistory.get(k);
  const round=(prev?.round||0)+1;
  scoreHistory.set(k,{score:audit.total_score,grade:audit.grade,runId:runId||'',round,at:Date.now()});
 }
 function getRewriteBaseline(chapterId,task,currentRunId){
  const entry=scoreHistory.get(historyKey(chapterId,task));
  if(!entry)return null;
  if(currentRunId&&entry.runId===currentRunId)return null;
  return entry;
 }

 const roundHistory=new Map();

 function recordRound(chapterId,task,candidate,audit){
  if(!candidate||!audit||typeof audit.total_score!=='number')return [];
  const k=historyKey(chapterId,task);
  const list=roundHistory.get(k)||[];
  const runId=candidate.ai_run_id||candidate._editorialSnapshotId||`local_${Date.now()}`;
  const existingIdx=list.findIndex(item=>item.runId===runId);
  const roundNum=Number(candidate._editorialRound||audit.rewrite_round||(existingIdx>=0?list[existingIdx].round:list.length+1))||1;
  const entry={
   round:roundNum,
   runId,
   score:audit.total_score,
   grade:audit.grade,
   verdict:audit.executive_editor?.verdict||(audit.recommend_rewrite?'reject_rewrite':'approve'),
   chars:netLen(candidate.text||''),
   text:String(candidate.text||''),
   audit,
   candidate
  };
  if(existingIdx>=0)list[existingIdx]=entry;
  else list.push(entry);
  list.sort((a,b)=>a.round-b.round);
  if(list.length>6)list.splice(0,list.length-6);
  roundHistory.set(k,list);
  return list;
 }
 function getRounds(chapterId,task){
  return (roundHistory.get(historyKey(chapterId,task))||[]).slice();
 }
 function buildLocalExecutiveVerdict({totalScore,grade,passLine,jeFail,recommendRewrite,dimensions,combinedChecklist,isSelectionPolish,sourceChars}){
  const verdict=recommendRewrite?'reject_rewrite':'approve';
  const verdictLabel=recommendRewrite?'退回重修':'准予签发';
  const wordBudgetRule=isSelectionPolish&&sourceChars>0
   ?`局部选区精修纪律：原选区 ${sourceChars} 字，返修稿请紧贴约 ${Math.max(30,Math.round(sourceChars*0.78))}–${Math.max(sourceChars+70,Math.round(sourceChars*1.45))} 字，只打磨原选区句子与张力，严禁往后续写新剧情。`
   :isSelectionPolish
    ?'局部润色纪律：紧扣原选区篇幅与节拍，严禁擅自扩写成整章或私编设定。'
    :'正文章节纪律：紧扣本章目标与既有世界观设定，严禁注水或私编未确认规则。';
  const strongDims=[...dimensions].sort((a,b)=>(b.score/Math.max(1,b.max_score))-(a.score/Math.max(1,a.max_score)));
  const keepStrengths=strongDims.filter(d=>d.status==='pass'||(d.score/Math.max(1,d.max_score))>=0.75).slice(0,2)
   .map(d=>`保留「${d.label}」（${d.score}/${d.max_score}）的有效表现，重修时不要把好句子洗丢`);
  if(!keepStrengths.length)keepStrengths.push('保留已确认的人物关系与原定剧情走向，只对症下药动刀');
  const mustFixOrders=combinedChecklist.filter(i=>i.default_checked||combinedChecklist.length===1).slice(0,5).map(i=>({
   priority:i.severity==='high'?'P0':'P1',
   source_role:i.role||'编辑部',
   target_quote:i.quote||'',
   order:i.directive||i.title
  }));
  const summary=recommendRewrite
   ?(jeFail>0
    ?`总编一票否决退稿：当前 ${totalScore} 分（${grade}级），编辑检出 ${jeFail} 项红灯硬伤，绝不放行！已开具《总编返修施工单》督办重写。`
    :`总编退回重修：综合 ${totalScore} 分低于 ${passLine} 分签发线（差 ${Math.max(1,passLine-totalScore)} 分），已开具 ${mustFixOrders.length} 条必改军令。`)
   :`总编准予签发：综合 ${totalScore} 分（${grade}级），达到 ${passLine} 分签发线且无设定/边界硬伤。`;
  const orderLines=mustFixOrders.map((od,i)=>`${i+1}. [${od.priority}·${od.source_role}] ${od.order}${od.target_quote?`（定位原句：「${od.target_quote}」）`:''}`);
  const mandatePrompt=(`【总编退稿返修军令（上稿 ${totalScore}/100 · ${grade}级，签发红线 ${passLine} 分）】\n`
   +`【篇幅与边界纪律】${wordBudgetRule}\n`
   +(orderLines.length?`【必改军令（必须逐条落实，禁止敷衍微调）】\n${orderLines.join('\n')}\n`:'')
   +`【保留亮点】\n${keepStrengths.map(k=>`- ${k}`).join('\n')}\n`
   +'硬性要求：严禁私自编造原设定不存在的新规则/系统提示；严禁输出任何思考或解释，直接输出返修后的纯净小说正文。').slice(0,1850);
  return {
   name:'总编终审 · 签发与返修督办',
   verdict,verdict_label:verdictLabel,pass_score:passLine,model_used:'',
   summary,keep_strengths:keepStrengths,must_fix_orders:mustFixOrders,
   word_budget_rule:wordBudgetRule,mandate_prompt:mandatePrompt
  };
 }

 function evaluateLocal(text,ctx={}){
  const raw=String(text||'').trim();
  const normTask=String(ctx.task||'continue').toLowerCase()||'continue';
  const isPlanning=PLANNING_TASKS.has(normTask);
  const ch=ctx.chapter||chapter()||{};
  const prof=ctx.projectProfile||activeProjectProfile();
  const recs=Array.isArray(ctx.records)?ctx.records:(Array.isArray(state?.records)?state.records:[]);
  const customCliches=Array.isArray(ctx.bannedCliches)?ctx.bannedCliches:activeBannedCliches();
  const passLine=Math.max(60,Math.min(95,Number(ctx.passLine??authorStudioRoleRouting?.pass_score??80)||80));

  const paragraphs=raw.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n').map(l=>l.trim().replace(/^[\u3000]+/,'')).filter(Boolean);
  if(!paragraphs.length)paragraphs.push(raw);
  const chars=netLen(raw);
  const pLens=paragraphs.map(netLen);
  const avgPara=Math.round((pLens.reduce((a,b)=>a+b,0)/Math.max(1,pLens.length))*10)/10;
  const maxPara=Math.max(...pLens,0);
  const sourceChars=typeof ctx.sourceChars==='number'&&ctx.sourceChars>0?ctx.sourceChars:null;
  const isSelectionPolish=normTask==='polish'&&(Boolean(ctx.selectionMode)||(sourceChars!==null&&sourceChars<600)||chars<180);
  const isShortPolish=isSelectionPolish;

  const quoteMatches=[...raw.matchAll(QUOTE_RE)];
  const quoteChars=quoteMatches.reduce((acc,m)=>acc+netLen(m[0]),0);
  const dialogueRatio=Math.round((quoteChars/Math.max(1,chars))*1000)/1000;
  const narrativeText=raw.replace(QUOTE_RE,' ');

  const sentences=raw.split(/[。！？!?…\n]+/).map(s=>s.trim()).filter(s=>netLen(s)>=2);
  const sLens=sentences.length?sentences.map(netLen):[chars];
  const avgSent=sLens.reduce((a,b)=>a+b,0)/Math.max(1,sLens.length);
  const sentStd=Math.round(Math.sqrt(sLens.reduce((a,x)=>a+(x-avgSent)**2,0)/Math.max(1,sLens.length))*10)/10;

  // 一、小编初审
  const juniorChecks=[],juniorIssues=[],clicheHits=[];
  const seenCliche=new Set();
  const dict=[];
  const seenDict=new Set();
  for(const w of customCliches){
   const clean=String(w||'').trim();
   if(clean&&!seenDict.has(clean)){seenDict.add(clean);dict.push([clean,`作者黑名单禁词「${clean}」，请替换为更鲜活的具体动作或细节`])}
  }
  for(const [phrase,advice] of AI_CLICHES){
   if(!seenDict.has(phrase)){seenDict.add(phrase);dict.push([phrase,advice])}
  }
  for(const [phrase,advice] of dict){
   const cnt=countSubstr(raw,phrase);
   if(cnt>0&&!seenCliche.has(phrase)){
    seenCliche.add(phrase);
    clicheHits.push({phrase,count:cnt,quote:snippetOf(raw,phrase),advice});
   }
  }
  const metaPolluted=META_RE.test(raw);
  const abstractEmo=raw.match(ABSTRACT_EMO_RE)||[];
  const totalCliche=clicheHits.reduce((a,b)=>a+b.count,0);

  if(metaPolluted){
   juniorChecks.push({key:'deslop',label:'去AI味与套话扫描',status:'fail',summary:'检出模型思考/创作思路污染文本，必须清除！'});
   juniorIssues.push({id:'je-meta-pollution',role:'小编',category:'去AI味',severity:'high',title:'清除模型思考或规划元话语污染',detail:'稿件混入了思考标签或“创作思路/写作计划”元叙述。',quote:'',rewrite_directive:'彻底删除所有思考标记与写作计划说明，只保留纯粹小说正文。'});
  }else if(totalCliche>=2||(totalCliche>=1&&abstractEmo.length>=1)){
   const list=clicheHits.slice(0,4).map(h=>`「${h.phrase}」`).join('、');
   juniorChecks.push({key:'deslop',label:'去AI味与套话扫描',status:totalCliche>=3?'fail':'warn',summary:`命中 ${totalCliche} 处网文 AI 高频套话（${list}）`});
   juniorIssues.push({id:'je-cliche-slop',role:'小编',category:'去AI味',severity:totalCliche>=3?'high':'medium',title:`清除 ${totalCliche} 处 AI 套话与油腻惯用语`,detail:`检测到 ${list} 等陈词滥调，商业读者极易识别为 AI 腔。`,quote:clicheHits[0]?.quote||'',rewrite_directive:`严禁使用 ${list} 等 AI 套话；改用具体肢体微动作、环境声响或潜台词台词重写这些句子。`});
  }else if(totalCliche===1||abstractEmo.length>0){
   const list=clicheHits.slice(0,2).map(h=>`「${h.phrase}」`).join('、')||'抽象情绪直白贴标签';
   juniorChecks.push({key:'deslop',label:'去AI味与套话扫描',status:'warn',summary:`发现少量套话/直白情绪（${list}），建议打磨`});
   juniorIssues.push({id:'je-cliche-minor',role:'小编',category:'去AI味',severity:'low',title:`打磨残留套话（${list}）`,detail:'个别句子偏概括或套路，换成具体感官动作会更像真人老作者。',quote:clicheHits[0]?.quote||'',rewrite_directive:`替换掉 ${list}，用“展示而非告知”的动作细节表达人物状态。`});
  }else{
   juniorChecks.push({key:'deslop',label:'去AI味与套话扫描',status:'pass',summary:'未命中常见 AI 套话黑名单，语言较干净'});
  }

  const povSpec=String(ch.pov||prof.pov||'').trim();
  const povLow=povSpec.toLowerCase();
  const needFirst=(povSpec.includes('第一人称')||povLow.includes('1st'))&&!povSpec.includes('第三人称');
  const needThird=(povSpec.includes('第三人称')||povLow.includes('3rd'))&&!povSpec.includes('第一人称');
  const narrFirst=(narrativeText.match(/我(?![国们军方辈])/g)||[]).length;
  const omniHop=OMNI_HOP_RE.test(narrativeText);

  if(isPlanning){
   juniorChecks.push({key:'pov',label:'视角与定位校验',status:'pass',summary:`企划类文本，书目视角基准：${povSpec||'未锁定'}`});
  }else if(needFirst&&narrFirst===0&&chars>=40){
   juniorChecks.push({key:'pov',label:'叙事人称与视角核查',status:'fail',summary:`设定为「${povSpec}」，但叙述段完全未出现“我”（疑似串成第三人称）`});
   juniorIssues.push({id:'je-pov-first-leak',role:'小编',category:'视角越界',severity:'high',title:`人称写串：设定为「${povSpec}」，正文未用“我”叙述`,detail:'引号外叙述缺少第一人称“我”。',quote:'',rewrite_directive:`严格统一为「${povSpec}」，以“我”的所见所闻所感重写叙述段。`});
  }else if(needThird&&narrFirst>=2){
   juniorChecks.push({key:'pov',label:'叙事人称与视角核查',status:'fail',summary:`设定为「${povSpec}」，但引号外叙述混入 ${narrFirst} 处“我”`});
   juniorIssues.push({id:'je-pov-third-leak',role:'小编',category:'视角越界',severity:'high',title:`人称串台：设定为「${povSpec}」，叙述段混入第一人称“我”`,detail:`引号外叙述出现 ${narrFirst} 处“我”。`,quote:'',rewrite_directive:`将引号外所有第一人称“我”的叙述修正为「${povSpec}」，仅保留台词内的“我”。`});
  }else if(omniHop){
   juniorChecks.push({key:'pov',label:'叙事人称与视角核查',status:'warn',summary:'疑似同一场景内多人全知“读心”跳视角'});
   juniorIssues.push({id:'je-pov-headhop',role:'小编',category:'视角控制',severity:'medium',title:'避免同段“上帝读心”跳视角',detail:'建议锁定单一视角人物的感官体验。',quote:'',rewrite_directive:'锁定单一视角人物感官，其余角色内心通过微动作和台词让主角推测。'});
  }else{
   juniorChecks.push({key:'pov',label:'叙事人称与视角核查',status:'pass',summary:povSpec?`符合「${povSpec}」视角约束`:'未发现明显人称串台'});
  }

  const knownNames=[];
  if(String(prof.protagonist||'').trim())knownNames.push(String(prof.protagonist).trim());
  for(const rec of recs){
   const nm=String(rec?.name||'').trim();
   if(nm.length>=2&&!knownNames.includes(nm))knownNames.push(nm);
   for(const al of (Array.isArray(rec?.aliases)?rec.aliases:[])){
    const a=String(al||'').trim();
    if(a.length>=2&&!knownNames.includes(a))knownNames.push(a);
   }
  }
  const matchedNames=knownNames.filter(n=>raw.includes(n));
  const goalStr=[ch.chapter_goal,ch.scene_plan,ch.hook].filter(Boolean).join(' ').trim();
  const goalKws=extractGoalKeywords(goalStr);
  const matchedGoalKws=goalKws.filter(k=>raw.includes(k));
  if(!knownNames.length&&!goalKws.length){
   juniorChecks.push({key:'lore_goal',label:'设定与本章目标对齐',status:'pass',summary:'当前章节未锁定强制词锚，保持设定自由展开'});
  }else if(knownNames.length&&!matchedNames.length&&chars>=120&&!isShortPolish){
   const sample=knownNames.slice(0,3).join('、');
   juniorChecks.push({key:'lore_goal',label:'设定与本章目标对齐',status:'warn',summary:`未提及已建档人物/设定（如 ${sample}）`});
   juniorIssues.push({id:'je-lore-missing',role:'小编',category:'设定对齐',severity:'medium',title:'强化已有主角与设定卡锚点',detail:`本稿未出现核心人物/设定词（${sample}）。`,quote:'',rewrite_directive:`自然锚定核心人物或设定（如 ${sample}），确保与前文人物关系和本章目标紧密咬合。`});
  }else if(goalKws.length&&!matchedGoalKws.length&&chars>=150&&!isShortPolish){
   const sample=goalKws.slice(0,3).join('、');
   juniorChecks.push({key:'lore_goal',label:'设定与本章目标对齐',status:'warn',summary:`与本章任务卡锚点（${sample}）贴合度偏低`});
   juniorIssues.push({id:'je-goal-drift',role:'小编',category:'目标对齐',severity:'medium',title:'拉回本章核心任务目标',detail:`本章任务卡强调「${goalStr.slice(0,48)}」，当前段落关联偏弱。`,quote:'',rewrite_directive:`紧扣本章核心目标（${goalStr.slice(0,90)}），确保关键事件实质落地推进。`});
  }else{
   const hitLabel=(matchedNames.length?matchedNames:matchedGoalKws).slice(0,3).join('、');
   juniorChecks.push({key:'lore_goal',label:'设定与本章目标对齐',status:'pass',summary:hitLabel?`已自然锚定设定/目标（命中：${hitLabel}）`:'与当前设定和任务卡契合'});
  }

  const unclosedQ=countSubstr(raw,'“')!==countSubstr(raw,'”')||countSubstr(raw,'「')!==countSubstr(raw,'」');
  let repeatedStarts=0;
  for(let i=2;i<paragraphs.length;i++){
   const a=paragraphs[i-2].slice(0,2),b=paragraphs[i-1].slice(0,2),cc=paragraphs[i].slice(0,2);
   if(a.length===2&&a===b&&b===cc)repeatedStarts++;
  }
  const fmtProbs=[];
  if(maxPara>180&&!isPlanning)fmtProbs.push(`存在 ${maxPara} 字超长“砖墙段”（手机端建议单段 ≤ 140 字）`);
  if(unclosedQ)fmtProbs.push('中文引号未成对闭合');
  if(repeatedStarts>0)fmtProbs.push('连续 3 段以上段首句式雷同');
  if(fmtProbs.length){
   juniorChecks.push({key:'pacing_format',label:'手机端呼吸感与排版',status:!unclosedQ&&maxPara<=240?'warn':'fail',summary:fmtProbs.join('；')});
   juniorIssues.push({id:'je-format-wall',role:'小编',category:'阅读排版',severity:'medium',title:'优化网文分段呼吸感与标点规范',detail:fmtProbs.join('；')+'。',quote:'',rewrite_directive:'按主流手机连载习惯拆分超长段落（每段 2–4 句、对话独立成段），核对引号成对闭合，错开连续段首主语。'});
  }else{
   juniorChecks.push({key:'pacing_format',label:'手机端呼吸感与排版',status:'pass',summary:`共 ${paragraphs.length} 段，均段 ${Math.round(avgPara)} 字，节奏清晰易读`});
  }

  if(isSelectionPolish&&sourceChars){
   const maxAllowed=Math.max(sourceChars+140,Math.round(sourceChars*1.85));
   if(chars>maxAllowed){
    const lowB=Math.max(30,Math.round(sourceChars*0.78)),highB=Math.max(sourceChars+70,Math.round(sourceChars*1.45));
    juniorChecks.push({key:'scope_runaway',label:'选区边界与篇幅纪律',status:'fail',summary:`严重越界！原选区仅 ${sourceChars} 字，AI 作者擅自扩写成了 ${chars} 字并私自往后续写新剧情！`});
    juniorIssues.push({id:'je-scope-runaway',role:'编辑',category:'选区越界',severity:'high',title:`严禁越界续写！原选区 ${sourceChars} 字膨胀成了 ${chars} 字`,detail:`本次是局部划词精修（原选区 ${sourceChars} 字），AI 作者擅自往后续写到 ${chars} 字，必须砍回原选区范围。`,quote:paragraphs[paragraphs.length-1]?.slice(-46)||'',rewrite_directive:`立刻砍掉原选区之后擅自续写的所有新剧情与新设定！只针对原选区精修，字数紧贴约 ${lowB}–${highB} 字。`});
   }else{
    juniorChecks.push({key:'scope_runaway',label:'选区边界与篇幅纪律',status:'pass',summary:`严守选区边界（原 ${sourceChars} 字 → 精修 ${chars} 字）`});
   }
  }

  const jeFail=juniorChecks.filter(c=>c.status==='fail').length;
  const jeWarn=juniorChecks.filter(c=>c.status==='warn').length;
  const jeStatus=jeFail>0?'needs_fix':jeWarn>0?'warning':'passed';
  const jeSummary=jeFail>0
   ?`毒舌小编直接拦下：查出 ${jeFail} 处致命硬伤、${jeWarn} 处刺眼毛病，原样放出去评论区能把作者喷自闭！`
   :jeWarn>0
    ?`毒舌小编皱眉放行：挑出 ${jeWarn} 处毛病，姑且递给主编，做好挨批准备。`
    :'小编逐行挑刺完毕：暂未抓到 AI 套话污染或人称串台，已转交主编上强度。';

  // 二、主编六维打分
  const chiefIssues=[];
  let dimensions=[];
  if(isPlanning){
   const bullets=(raw.match(/(?:^|\n)\s*(?:[-*•\d一二三四五六七八九十]+[\.、\)）]|第[一二三四五六七八九十\d]+[章卷幕场])/g)||[]).length;
   const cHits=CONFLICT_TOKENS.reduce((a,t)=>a+countSubstr(raw,t),0);
   const hHits=(raw.match(/悬念|钩子|反转|危机|伏笔|底牌|高潮|爽点|打脸|揭秘|代价|倒计时/g)||[]).length;
   const sOpen=Math.max(4,Math.min(15,11+(chars>=80?3:0)-(WEATHER_OPEN_RE.test(paragraphs[0])?4:0)));
   const sConflict=Math.min(25,Math.max(8,10+cHits*2+hHits*2));
   const sChar=Math.min(20,Math.max(7,10+matchedNames.length*3+((raw.match(/人物|主角|反派|关系|动机|冲突/g)||[]).length>=2?4:0)));
   const sFresh=Math.max(4,Math.min(15,14-totalCliche*3-(metaPolluted?5:0)));
   const sStruct=Math.min(10,Math.max(4,5+Math.min(5,bullets+(paragraphs.length>=3?2:0))));
   const sHook=Math.min(15,Math.max(5,8+Math.min(7,hHits*2+(HOOK_END_RE.test(paragraphs[paragraphs.length-1])?2:0))));
   dimensions=[
    {key:'opening_hook',label:'卖点抓力与定位',score:sOpen,max_score:15,status:dimStatus(sOpen,15),comment:sOpen>=12?'核心看点清晰':'卖点切入略平，建议首行点出高概念冲突'},
    {key:'conflict_drive',label:'冲突密度与爽点',score:sConflict,max_score:25,status:dimStatus(sConflict,25),comment:sConflict>=20?'核心阻碍与反转排布扎实':'戏剧矛盾偏薄，需补强反派压迫与阶段爽点'},
    {key:'character_dialogue',label:'人物张力与动机',score:sChar,max_score:20,status:dimStatus(sChar,20),comment:sChar>=16?'角色锚点明确':'人物利益纠葛不够锐利，建议写明底线与反差'},
    {key:'sensory_deslop',label:'去套路与新意度',score:sFresh,max_score:15,status:dimStatus(sFresh,15),comment:sFresh>=12?'表达利落无模板腔':'存在模板套话，需换更具体场景细节'},
    {key:'rhythm_density',label:'结构清晰与节奏',score:sStruct,max_score:10,status:dimStatus(sStruct,10),comment:sStruct>=8?'层级分明，可直接照图施工':'缺少清晰分场/节点层次，建议拆成可执行节拍'},
    {key:'ending_hook',label:'章尾钩子与落点',score:sHook,max_score:15,status:dimStatus(sHook,15),comment:sHook>=12?'预留了追读悬念出口':'缺少强追读断章钩子，需补明结尾悬念落点'}
   ];
  }else{
   const firstPara=paragraphs[0];
   const tailBlock=paragraphs.length>=2?paragraphs.slice(-2).join('\n'):paragraphs[paragraphs.length-1];

   let sOpen=10;
   if(WEATHER_OPEN_RE.test(firstPara))sOpen-=5;
   if(OPEN_ACTION_RE.test(firstPara.slice(0,48)))sOpen+=4;
   if(firstPara.length<=85)sOpen+=1;else if(firstPara.length>170)sOpen-=2;
   if(AI_CLICHES.some(([p])=>firstPara.includes(p)))sOpen-=2;
   sOpen=Math.max(3,Math.min(15,sOpen));
   if(sOpen<12)chiefIssues.push({id:'ce-opening',role:'主编',category:'开篇抓力',severity:sOpen>=8?'medium':'high',title:`开篇切入偏慢（${sOpen}/15）`,detail:'主流连载黄金三行必须立刻抛动作、对话或反常细节，忌天气/铺垫式慢热开场。',quote:firstPara.slice(0,42),rewrite_directive:'删去开篇环境铺垫与慢热过渡，第一句直接用动作碰撞、反常异响或带火药味的台词切入现场。'});

   const cHits=CONFLICT_TOKENS.reduce((a,t)=>a+countSubstr(raw,t),0);
   const cDensity=cHits/Math.max(1,chars/100);
   const qMarks=countSubstr(raw,'？')+countSubstr(raw,'?')+countSubstr(raw,'！')+countSubstr(raw,'!');
   let sConflict=isShortPolish
    ?(15+Math.min(8,cHits*3)+(qMarks>=1?2:0))
    :(10+Math.min(11,Math.round(cDensity*4.2))+Math.min(4,qMarks));
   if(isShortPolish){
    if(cHits===0)sConflict=Math.min(sConflict,16);
   }else{
    if(chars<90)sConflict=Math.min(sConflict,14);
    if(cHits<=1)sConflict=Math.min(sConflict,13);
   }
   if(metaPolluted)sConflict=Math.min(sConflict,10);
   sConflict=Math.max(5,Math.min(25,sConflict));
   if(sConflict<20)chiefIssues.push({id:'ce-conflict',role:'主编',category:'冲突与爽点',severity:sConflict<16?'high':'medium',title:`冲突张力与事件推进不足（${sConflict}/25）`,detail:'中段阻碍、筹码博弈或局势反转偏弱，读者容易觉得像流水账。',quote:'',rewrite_directive:'强化核心矛盾与即时阻力：让对手步步紧逼或突发意外，写出主角破局/反制/拿筹码的具体回合与情绪兑现。'});

   const anchors=(raw.match(SPEECH_ANCHOR_RE)||[]).length;
   let sChar;
   if(isShortPolish){
    sChar=14+(quoteMatches.length?3:0)+(anchors>=1?3:0);
   }else{
    if(dialogueRatio>=0.16&&dialogueRatio<=0.62&&quoteMatches.length>=2)sChar=16;
    else if((dialogueRatio>=0.08&&dialogueRatio<0.16)||(dialogueRatio>0.62&&dialogueRatio<=0.78))sChar=13;
    else if(quoteMatches.length===1)sChar=12;
    else sChar=9;
    if(anchors>=3)sChar+=4;else if(anchors>=1)sChar+=2;
    if(dialogueRatio>0.72&&anchors<2)sChar-=3;
   }
   if(abstractEmo.length)sChar-=Math.min(4,abstractEmo.length*2);
   sChar=Math.max(5,Math.min(20,sChar));
   if(sChar<16)chiefIssues.push({id:'ce-dialogue',role:'主编',category:'人物与对话',severity:sChar>=12?'medium':'high',title:`人物活人感与潜台词对话偏弱（${sChar}/20）`,detail:'对话占比偏低或缺少动作神态穿插，人物容易显得像播音员念旁白。',quote:'',rewrite_directive:'增加带潜台词与试探锋芒的人物交锋对话（控制在篇幅 20%–50%），每句重要台词配具体动作/停顿锚点。'});

   const sensHits=SENSORY_TOKENS.reduce((a,t)=>a+countSubstr(raw,t),0);
   const sensDensity=sensHits/Math.max(1,chars/100);
   let sSensory=10+Math.min(5,Math.round(sensDensity*2.2))-totalCliche*3-abstractEmo.length*2-(metaPolluted?7:0)-(sensHits===0?3:0);
   sSensory=Math.max(2,Math.min(15,sSensory));
   if(sSensory<12)chiefIssues.push({id:'ce-sensory',role:'主编',category:'去AI味质感',severity:sSensory<9?'high':'medium',title:`AI 痕迹偏重或五感细节稀薄（${sSensory}/15）`,detail:'缺乏具象声/光/触/味画面，或混杂了模板情绪词与套话。',quote:clicheHits[0]?.quote||'',rewrite_directive:'删净所有模板套话与抽象情绪词，补足 3 处以上具体五感触觉、声响或冷硬光影细节。'});

   let sRhythm=7;
   if(isShortPolish){sRhythm=8+(sentStd>=4?2:0)}
   else{
    if(avgPara>=22&&avgPara<=105)sRhythm+=2;else if(avgPara>145)sRhythm-=3;
    if(sentStd>=5)sRhythm+=1;else if(sentStd<2.2&&sentences.length>=4)sRhythm-=2;
    if(maxPara>180)sRhythm-=2;
    if(repeatedStarts>0)sRhythm-=1;
   }
   sRhythm=Math.max(3,Math.min(10,sRhythm));
   if(sRhythm<8)chiefIssues.push({id:'ce-rhythm',role:'主编',category:'节奏与呼吸感',severity:'medium',title:`句式节奏或分段呼吸感欠佳（${sRhythm}/10）`,detail:`当前均段 ${Math.round(avgPara)} 字、最长段 ${maxPara} 字，长短句交替张力不够。`,quote:'',rewrite_directive:'调整节奏：紧张动作处切短句加快鼓点，单段控制在 35–95 字内，关键动作或台词单独成行。'});

   const flatEnd=FLAT_END_RE.test(tailBlock);
   const hookEnd=HOOK_END_RE.test(tailBlock);
   let sHook=isShortPolish
    ?(13+(hookEnd?2:0)-(flatEnd?5:0))
    :(9+(hookEnd?5:0)+(paragraphs[paragraphs.length-1].length<=68&&!flatEnd?1:0)-(flatEnd?6:0));
   sHook=Math.max(3,Math.min(15,sHook));
   if(sHook<12){
    if(isShortPolish){
     chiefIssues.push({id:'ce-ending-hook',role:'主编',category:'段尾收束',severity:flatEnd?'high':'medium',title:`选区段尾收束偏软（${sHook}/15）`,detail:'局部精修的最后一句出现总结抒情腔，削弱了衔接下文的紧绷感。',quote:paragraphs[paragraphs.length-1].slice(-46),rewrite_directive:'收紧选区最后一句的动作或对话落点，去掉总结腔，严禁借机往后续写新场景。'});
    }else{
     chiefIssues.push({id:'ce-ending-hook',role:'主编',category:'断章钩子',severity:flatEnd?'high':'medium',title:`章末收尾泄气，追读钩子不足（${sHook}/15）`,detail:flatEnd?'结尾出现总结抒情或安稳收尾，读者看完没有立刻点“下一章”的冲动。':'尾段悬念感偏弱，建议把镜头猛然切在危机迫近或关键台词上。',quote:paragraphs[paragraphs.length-1].slice(-46),rewrite_directive:'彻底改写最后两段：严禁“告一段落/充满希望/各自休息”式总结，必须把结尾卡在突发异变、危险曝光或半句惊悚台词上。'});
    }
   }

   dimensions=[
    {key:'opening_hook',label:'开篇抓力与切入',score:sOpen,max_score:15,status:dimStatus(sOpen,15),comment:sOpen>=12?'切入利落有画面感':'首段偏慢热，建议直接从冲突/异常切入'},
    {key:'conflict_drive',label:isShortPolish?'动作张力与信息密度':'冲突推进与爽点',score:sConflict,max_score:25,status:dimStatus(sConflict,25),comment:sConflict>=20?'对抗与事件推力足':'缺乏实质阻碍或博弈翻转，张力偏平'},
    {key:'character_dialogue',label:'人物鲜活与潜台词',score:sChar,max_score:20,status:dimStatus(sChar,20),comment:sChar>=16?'台词有锋芒与动作锚点':'活人感不足，需增加带潜台词的交锋对话'},
    {key:'sensory_deslop',label:'去AI味与五感质感',score:sSensory,max_score:15,status:dimStatus(sSensory,15),comment:sSensory>=12?'五感扎实，无明显AI腔':'存在AI套话或抽象情绪，需换具象画面'},
    {key:'rhythm_density',label:'节奏密度与呼吸感',score:sRhythm,max_score:10,status:dimStatus(sRhythm,10),comment:sRhythm>=8?'段长与句式起伏适配手机追读':'段落偏密或句式偏平，需增强短句节奏'},
    {key:'ending_hook',label:isShortPolish?'段尾收束与承接劲道':'章末断章钩子',score:sHook,max_score:15,status:dimStatus(sHook,15),comment:sHook>=12?(isShortPolish?'收束利落、紧扣原选区':'结尾卡点精准有追读欲'):(isShortPolish?'段尾偏松，建议收紧动作或台词':'收尾偏平/泄气，急需加强悬念卡点')}
   ];
  }

  let rawTotal=dimensions.reduce((a,d)=>a+d.score,0);
  if(metaPolluted)rawTotal=Math.min(rawTotal,52);
  else if(jeFail>0)rawTotal=Math.min(rawTotal,74);
  const totalScore=Math.max(0,Math.min(100,Math.round(rawTotal)));
  const [grade,gradeLabel]=gradeOf(totalScore);
  const lowScore=totalScore<passLine;
  const severeLowScore=totalScore<Math.max(60,passLine-10);
  const recommendRewrite=lowScore||jeFail>0;

  const combinedChecklist=[...juniorIssues,...chiefIssues].map(it=>({
   id:it.id,role:it.role,badge:`【${it.role}·${it.category}】`,severity:it.severity,
   title:it.title,detail:it.detail,quote:it.quote||'',directive:it.rewrite_directive,default_checked:true
  }));
  if(!combinedChecklist.length){
   combinedChecklist.push({
    id:'ce-polish-s-tier',role:'主编',badge:'【主编·冲刺S级】',severity:'low',
    title:'精修台词锐度与章尾悬念余韵',
    detail:'本稿已达主流商业连载精品标准，如需进一步冲刺 S 级可再削去 10% 冗余修饰词。',
    quote:'',directive:'保持现有剧情与人设不变，进一步收紧句式、放大对手施压感，让章尾最后一句更具冲击力。',default_checked:false
   });
  }

  const verdictHeadline=severeLowScore
   ?`🚨 主编拍桌退稿：才 ${totalScore} 分（${grade}级 · ${gradeLabel}），这水平发出去三章必扑！`
   :lowScore
    ?`💢 主编冷脸退修：${totalScore} 分（${grade}级 · ${gradeLabel}），离 80 分连载及格线还差 ${passLine-totalScore} 分！`
    :recommendRewrite
     ?`💢 小编红灯拦稿：虽勉强 ${totalScore} 分，但带着硬伤绝不许硬发！`
     :`✅ 主编勉强签发：${totalScore} 分（${grade}级 · ${gradeLabel}），算过关了`;
  const decisionPrompt=severeLowScore
   ?`才 ${totalScore} 分，纯属劝退读者的水稿/废稿！千万别直接采纳——立刻点「打回重修」，让 AI 照着毒舌小编和主编的红笔批注推倒改狠！`
   :lowScore
    ?`只有 ${totalScore} 分，放到网文连载区留不住追读！建议打回去让 AI 照着毒舌审核意见把节奏、冲突和套话一次性修到位。`
    :recommendRewrite
     ?'文笔虽勉强够线，但小编查出人称串台/排版硬伤，不改直接发会挨骂，建议先打回修干净。'
     :`达到商业连载及格线（${totalScore}/100），可直接比较采纳；若想冲 90+ 精品爆款线，照着下面意见再磨一轮。`;

  const sortedDims=[...dimensions].sort((a,b)=>(a.score/a.max_score)-(b.score/b.max_score));
  const strongest=sortedDims[sortedDims.length-1];
  const w1=sortedDims[0],w2=sortedDims[1];
  const chiefComment=`按商业连载毒舌标尺打 ${totalScore} 分（${grade}级）。唯一能看的是「${strongest.label}」（${strongest.score}/${strongest.max_score}）；`
   +(w1.status!=='pass'
    ?`最拉胯的是「${w1.label}」（${w1.score}/${w1.max_score}）${w2&&w2.status!=='pass'?`和「${w2.label}」（${w2.score}/${w2.max_score}），赶紧大改！`:'，赶紧补强！'}`
    :'六个维度居然没被我挑出硬伤，算是能发出去追更的成品了。');

  const baseline=ctx.previousScore!=null
   ?{score:ctx.previousScore,round:1}
   :getRewriteBaseline(ch.id,normTask,ctx.runId);
  const prevScore=baseline&&typeof baseline.score==='number'?baseline.score:null;
  const scoreDelta=prevScore!==null?totalScore-prevScore:null;

  const executiveEditor=buildLocalExecutiveVerdict({
   totalScore,grade,passLine,jeFail,recommendRewrite,dimensions,combinedChecklist,isSelectionPolish,sourceChars
  });

  return {
   source:'local',
   mode:isPlanning?'planning':'prose',
   task:normTask,
   selection_mode:Boolean(isSelectionPolish),
   source_chars:sourceChars,
   total_score:totalScore,
   grade,grade_label:gradeLabel,pass_line:passLine,
   low_score:lowScore,severe_low_score:severeLowScore,recommend_rewrite:recommendRewrite,
   verdict_headline:verdictHeadline,decision_prompt:decisionPrompt,
   previous_score:prevScore,score_delta:scoreDelta,rewrite_round:baseline?.round||0,
   metrics:{net_chars:chars,paragraphs:paragraphs.length,avg_para_len:avgPara,max_para_len:maxPara,dialogue_ratio:dialogueRatio,sentence_std:sentStd,cliche_count:totalCliche},
   junior_editor:{name:'编辑初审 · 责编校审',status:jeStatus,summary:jeSummary,checks:juniorChecks,cliche_hits:clicheHits.slice(0,12),issues:juniorIssues},
   chief_editor:{name:'主编复审 · 商业小说六维打分',score:totalScore,grade,grade_label:gradeLabel,comment:chiefComment,dimensions,issues:chiefIssues},
   executive_editor:executiveEditor,
   combined_checklist:combinedChecklist,
   compiled_rewrite_prompt:compileRewriteNotes({total_score:totalScore,grade,pass_line:passLine,executive_editor:executiveEditor,combined_checklist:combinedChecklist},null,'')
  };
 }

 function compileRewriteNotes(audit,checkedIds,authorNote=''){
  const list=Array.isArray(audit?.combined_checklist)?audit.combined_checklist:[];
  const selected=Array.isArray(checkedIds)&&checkedIds.length
   ?list.filter(item=>checkedIds.includes(item.id))
   :list.filter(item=>item.default_checked);
  const chosen=selected.length?selected:list.slice(0,4);
  const lines=chosen.slice(0,8).map((item,idx)=>`${idx+1}. ${item.badge}${item.directive}${item.quote?`（定位原句：「${item.quote}」）`:''}`);
  const extra=String(authorNote||'').trim();
  if(extra)lines.push(`${lines.length+1}. 【作者钦定意见（最高优先）】${extra}`);
  const eicRule=audit?.executive_editor?.word_budget_rule?`【总编篇幅纪律】${audit.executive_editor.word_budget_rule}\n`:'';
  const passLine=audit?.pass_line||80;
  return (`【总编退稿返修施工单（上稿得分 ${audit?.total_score??0}/100 · ${audit?.grade||'C'}级，签发红线 ${passLine} 分）】\n`
   +eicRule
   +lines.join('\n')
   +'\n硬性要求：保留原稿有效亮点与核心人物设定，严禁私自编造未登记的新规则，逐条落实编辑、主编与总编整改军令，严禁输出任何思考或解释，直接输出返修后的纯净正文。').slice(0,1850);
 }

 function candidateSelectionMeta(candidate){
  const isSel=Boolean((candidate?.task==='polish')&&(candidate?.source?.mode==='replace'||candidate?._selectionOrigin));
  const quote=String(candidate?.source?.range?.quote||'');
  const srcChars=isSel&&quote?netLen(quote):(typeof candidate?._sourceChars==='number'?candidate._sourceChars:null);
  return {selectionMode:isSel,sourceChars:srcChars&&srcChars>0?srcChars:null};
 }

 function cacheKey(candidate){
  const txt=String(candidate?.text||'');
  return `${candidate?.ai_run_id||candidate?._editorialSnapshotId||'local'}::${txt.length}::${txt.slice(-28)}`;
 }

 function evaluateForCandidate(candidate){
  if(!candidate||!String(candidate.text||'').trim())return null;
  const key=cacheKey(candidate);
  if(auditCache.has(key))return auditCache.get(key);
  const ch=chapter(candidate.source?.chapter_id)||chapter();
  const {selectionMode,sourceChars}=candidateSelectionMeta(candidate);
  const res=evaluateLocal(candidate.text,{task:candidate.task||'continue',chapter:ch,runId:candidate.ai_run_id,selectionMode,sourceChars});
  auditCache.set(key,res);
  return res;
 }

 function isServerAuditing(candidate){
  if(!candidate||!String(candidate.text||'').trim())return false;
  return serverInFlight.has(cacheKey(candidate));
 }

 function syncChapterReviewStatus(chapterReview){
  if(!chapterReview?.chapter_id||chapterReview.review_status!=='passed')return;
  const targetCh=chapter(chapterReview.chapter_id);
  if(targetCh){
   targetCh.review_status='passed';
   if(chapterReview.review)targetCh.review=chapterReview.review;
  }
  if(chapter()?.id===chapterReview.chapter_id){
   const pill=document.querySelector('.editor-footer .review-pill');
   if(pill){
    pill.textContent='审稿：已通过';
    pill.className='review-pill review-passed';
   }
  }
 }

 async function refreshFromServer(candidate,ctx={}){
  if(!backendOnline||!candidate||!String(candidate.text||'').trim())return null;
  const key=cacheKey(candidate);
  const ch=ctx.chapter||chapter(candidate.source?.chapter_id)||chapter();
  const {selectionMode,sourceChars}=candidateSelectionMeta(candidate);
  const baseline=ctx.previousScore!=null
   ?{score:ctx.previousScore,round:1}
   :getRewriteBaseline(ch?.id,candidate.task||'continue',candidate.ai_run_id);
  serverInFlight.add(key);
  try{
   const resp=await authorJSON('/api/studio/editorial-audit',{
    method:'POST',
    headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'},
    body:JSON.stringify({
     text:candidate.text,
     task:candidate.task||'continue',
     chapter_id:ch?.id||'',
     banned_cliches:activeBannedCliches(),
     previous_score:baseline?.score??null,
     source_chars:ctx.sourceChars??sourceChars,
     selection_mode:ctx.selectionMode??selectionMode,
     platform:authorProjectProfile(requestedProject).platform||'',
     preset_id:authorProjectProfile(requestedProject).preset_id||'',
     use_ai_models:true,
     force_ai_audit:ctx.forceAiAudit!==false
    })
   });
   if(resp?.chapter_review)syncChapterReviewStatus(resp.chapter_review);
   const srv=resp?.audit;
   if(!srv||typeof srv.total_score!=='number')return null;
   const cur=auditCache.get(key);
   const merged={
    ...srv,
    source:'server',
    rewrite_round:Number(candidate._editorialRound||baseline?.round||cur?.rewrite_round||1)
   };
   auditCache.set(key,merged);
   candidate._editorialAudit=merged;
   return merged;
  }finally{
   serverInFlight.delete(key);
  }
 }

 function enrichFromServer(candidate,ctx={},onUpdated=null){
  if(!backendOnline||!candidate||!String(candidate.text||'').trim())return;
  if(['accepted','rejected'].includes(candidate.decision))return;
  // 手工编辑 #aiOutput 候选正文时禁止自动触发后台 3 模型真审，彻底堵死按键扣费漏洞（可随时点手动按钮复审）
  if(typeof candidate.originalText==='string'&&candidate.originalText&&candidate.text!==candidate.originalText)return;
  const runId=String(candidate.ai_run_id||'');
  const isFreshLive=Boolean(runId&&typeof authorLiveSessionRunIds!=='undefined'&&authorLiveSessionRunIds.has(runId));
  if(!isFreshLive||autoServerAuditedRuns.has(runId))return;
  const key=cacheKey(candidate);
  const existing=auditCache.get(key);
  if(existing?.source==='server'||serverInFlight.has(key))return;
  autoServerAuditedRuns.add(runId);
  serverInFlight.add(key);
  const ch=ctx.chapter||chapter(candidate.source?.chapter_id)||chapter();
  const {selectionMode,sourceChars}=candidateSelectionMeta(candidate);
  const baseline=ctx.previousScore!=null
   ?{score:ctx.previousScore,round:1}
   :getRewriteBaseline(ch?.id,candidate.task||'continue',candidate.ai_run_id);
  let updatedAudit=null;
  authorJSON('/api/studio/editorial-audit',{
   method:'POST',
   headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'},
   body:JSON.stringify({
    text:candidate.text,
    task:candidate.task||'continue',
    chapter_id:ch?.id||'',
    banned_cliches:activeBannedCliches(),
    previous_score:baseline?.score??null,
    source_chars:ctx.sourceChars??sourceChars,
    selection_mode:ctx.selectionMode??selectionMode,
    platform:authorProjectProfile(requestedProject).platform||'',
    preset_id:authorProjectProfile(requestedProject).preset_id||'',
    use_ai_models:authorStudioRoleRouting?.ai_audit_enabled!==false
   })
  }).then(resp=>{
   if(resp?.chapter_review)syncChapterReviewStatus(resp.chapter_review);
   const srv=resp?.audit;
   if(!srv||typeof srv.total_score!=='number')return;
   const cur=auditCache.get(key);
   const llmItems=(cur?.combined_checklist||[]).filter(i=>i.from_llm);
   const merged={
    ...srv,
    source:'server',
    rewrite_round:Number(candidate._editorialRound||baseline?.round||cur?.rewrite_round||1),
    combined_checklist:[...llmItems,...(srv.combined_checklist||[])]
   };
   auditCache.set(key,merged);
   candidate._editorialAudit=merged;
   updatedAudit=merged;
  }).catch(()=>{}).finally(()=>{
   serverInFlight.delete(key);
   if(typeof onUpdated==='function')onUpdated(updatedAudit||auditCache.get(key)||null);
  });
 }

 function renderScorecardHTML(audit,opts={}){
  if(!audit)return '';
  const stateCls=audit.severe_low_score?'is-severe':audit.low_score?'is-low':'is-passed';
  const bannerCls=audit.severe_low_score?'is-severe':audit.low_score?'is-low':'is-passed';
  const deltaHtml=typeof audit.score_delta==='number'
   ?`<span class="studio-score-delta ${audit.score_delta>0?'is-up':audit.score_delta<0?'is-down':'is-flat'}">${audit.score_delta>0?`📈 上稿 ${audit.previous_score} 分 → 本稿 ${audit.total_score} 分（+${audit.score_delta} 分）`:audit.score_delta<0?`📉 上稿 ${audit.previous_score} 分 → 本稿 ${audit.total_score} 分（${audit.score_delta} 分）`:`↔ 与上稿持平（${audit.total_score} 分）`}</span>`
   :'';
  const rounds=Array.isArray(opts.rounds)?opts.rounds:[];
  const activeRunId=opts.activeRunId||'';
  let roundsBarHtml='';
  if(rounds.length>1){
   const bestRound=[...rounds].sort((a,b)=>b.score-a.score)[0];
   const regressed=bestRound&&bestRound.runId!==activeRunId&&bestRound.score>audit.total_score;
   roundsBarHtml=`<div class="studio-ed-rounds-bar" aria-label="编辑部多轮返修轨迹">
    <span class="studio-ed-rounds-label">🔄 返修轨迹</span>
    <div class="studio-ed-rounds-pills">${rounds.map(r=>`<button type="button" class="studio-ed-round-pill ${r.runId===activeRunId?'is-active':''} ${r.verdict==='approve'?'is-pass':'is-fail'}" data-editorial-switch-round="${esc(r.runId)}" title="点击查看第 ${r.round} 稿（${r.chars} 字 · ${r.score} 分）">第${r.round}稿 · ${r.score}分${r.runId===bestRound?.runId?' ★':''}</button>`).join('')}</div>
    ${regressed?`<small class="studio-ed-regress-tip">提示：第 ${bestRound.round} 稿得分更高（${bestRound.score} 分），点上方胶囊可一键切回最优稿</small>`:''}
   </div>`;
  }
  const jeChecksHtml=(audit.junior_editor?.checks||[]).map(c=>{
   const ico=c.status==='pass'?'✓':c.status==='warn'?'!':'✕';
   return `<span class="studio-je-pill" data-check-status="${esc(c.status)}" title="${esc(c.summary)}">${ico} ${esc(c.label)}</span>`;
  }).join('');
  const cliches=audit.junior_editor?.cliche_hits||[];
  const clicheHtml=cliches.length
   ?`<div class="studio-je-cliches"><span>命中套话：</span>${cliches.slice(0,6).map(h=>`<code title="${esc(h.advice)}">${esc(h.phrase)} ×${h.count}</code>`).join('')}</div>`
   :'';
  const dimsHtml=(audit.chief_editor?.dimensions||[]).map(d=>{
   const pct=Math.max(4,Math.min(100,Math.round((d.score/Math.max(1,d.max_score))*100)));
   return `<div class="studio-dim-row" data-dim-status="${esc(d.status)}">
    <div class="studio-dim-head"><span>${esc(d.label)}</span><span>${d.score}/${d.max_score}</span></div>
    <div class="studio-dim-bar"><i style="width:${pct}%"></i></div>
    <div class="studio-dim-comment">${esc(d.comment)}</div>
   </div>`;
  }).join('');
  const eic=audit.executive_editor||buildLocalExecutiveVerdict({
   totalScore:audit.total_score,grade:audit.grade,passLine:audit.pass_line||80,
   jeFail:(audit.junior_editor?.checks||[]).filter(c=>c.status==='fail').length,
   recommendRewrite:audit.recommend_rewrite,dimensions:audit.chief_editor?.dimensions||[],
   combinedChecklist:audit.combined_checklist||[],isSelectionPolish:Boolean(audit.selection_mode),sourceChars:audit.source_chars||null
  });
  const eicApprove=eic.verdict==='approve';
  const eicOrdersHtml=(eic.must_fix_orders||[]).length
   ?`<ol class="studio-eic-orders">${eic.must_fix_orders.slice(0,5).map(od=>`<li><span class="studio-eic-prio is-${esc(String(od.priority||'P1').toLowerCase())}">${esc(od.priority||'P1')}</span><div><strong>${esc(od.order)}</strong>${od.target_quote?`<small>原句定位：「${esc(od.target_quote)}」</small>`:''}</div></li>`).join('')}</ol>`
   :'';
  const eicKeepHtml=(eic.keep_strengths||[]).length
   ?`<div class="studio-eic-keep"><span>💎 保留亮点：</span>${esc(eic.keep_strengths.slice(0,2).join('；'))}</div>`
   :'';
  const eicModelTag=eic.model_used?`<span class="studio-role-model-pill is-savage-ai">🏛 ${esc(eic.model_used)}</span>`:`<span class="studio-role-model-pill">签发线 ${eic.pass_score||80} 分</span>`;
  const checklist=audit.combined_checklist||[];
  const uiKey=activeRunId||opts.snapshotId||'default';
  const uiState=getUiState(uiKey);
  if(uiState.checkedIds===null){
   uiState.checkedIds=new Set(checklist.filter(i=>i.default_checked).map(i=>i.id));
  }
  const checkedCount=checklist.filter(i=>uiState.checkedIds.has(i.id)).length;
  const checklistHtml=checklist.map(item=>`<label class="studio-editorial-check-item" data-severity="${esc(item.severity||'medium')}">
   <input type="checkbox" data-editorial-check="${esc(item.id)}" ${uiState.checkedIds.has(item.id)?'checked':''}>
   <div><span class="studio-editorial-check-badge">${esc(item.badge)}</span><strong>${esc(item.title)}</strong>${item.quote?`<small class="studio-check-quote">原句：「${esc(item.quote)}」</small>`:''}<small>${esc(item.directive)}</small></div>
  </label>`).join('');
  const prefillNote=uiState.authorNote||(opts.authorNote??(typeof authorLiveScratchNote==='string'?authorLiveScratchNote:''));
  const rewriteBtnLabel=opts.inspectionOnly
   ?'↩️ 按总编施工单重写'
   :(audit.recommend_rewrite?'↩️ 总编督办 · 打回重修':'✨ 按施工单再精修');
  const rewriteBtnCls=(audit.recommend_rewrite||opts.inspectionOnly)?'primary-btn studio-editorial-rewrite-btn is-urgent':'ghost-btn studio-editorial-rewrite-btn';
  const canLLM=typeof authorAIModelConfigured==='function'?authorAIModelConfigured():false;
  const jeModelUsed=String(audit.junior_editor?.model_used||'').trim();
  const ceModelUsed=String(audit.chief_editor?.model_used||'').trim();
  const jeBadgeHtml=opts.aiAuditing&&!jeModelUsed
   ?'<span class="studio-role-model-pill is-auditing">🤖 编辑校审中…</span>'
   :jeModelUsed
    ?`<span class="studio-role-model-pill is-savage-ai">🤖 ${esc(jeModelUsed)}</span>`
    :`<span>${audit.metrics?.net_chars||0} 字 · ${audit.metrics?.paragraphs||0} 段</span>`;
  const ceBadgeHtml=opts.aiAuditing&&!ceModelUsed
   ?'<span class="studio-role-model-pill is-auditing">🤖 主编打分中…</span>'
   :ceModelUsed
    ?`<span class="studio-role-model-pill is-savage-ai">🤖 ${esc(ceModelUsed)}</span>`
    :`<span>${audit.source==='server'?'联动全书设定':'本机初筛'}</span>`;
  const topOrdersHtml=(eic.must_fix_orders||[]).length
   ?`<ol class="studio-eic-orders">${eic.must_fix_orders.slice(0,3).map(od=>`<li><span class="studio-eic-prio is-${esc(String(od.priority||'P1').toLowerCase())}">${esc(od.priority||'P1')}</span><div><strong>${esc(od.order)}</strong>${od.target_quote?`<small>原句：「${esc(od.target_quote)}」</small>`:''}</div></li>`).join('')}</ol>`
   :'';
  return `<div class="studio-editorial-card ${stateCls}" data-editorial-scorecard data-ui-key="${esc(uiKey)}" data-score="${audit.total_score}" data-grade="${esc(audit.grade)}" data-ai-powered="${audit.ai_powered?'1':'0'}">
   ${roundsBarHtml}
   <div class="studio-editorial-top is-compact">
    <div class="studio-score-badge grade-${esc(audit.grade)}" aria-label="编辑部综合评分 ${audit.total_score} 分">
     <strong>${audit.total_score}</strong><span>${esc(audit.grade)}级</span>
    </div>
    <div class="studio-editorial-headline">
     <div class="studio-eic-head">
      <div class="studio-eic-title"><strong>🏛 总编裁决</strong><span class="studio-eic-stamp ${eicApprove?'is-approve':'is-reject'}">${eicApprove?'✅ 准予签发':'🚨 退回重修'}</span></div>
      ${eicModelTag}
     </div>
     <p class="studio-eic-summary">${esc(eic.summary||audit.chief_editor?.comment||'')}</p>
     ${deltaHtml}
    </div>
   </div>
   ${eicKeepHtml}
   ${topOrdersHtml}
   <div class="studio-editorial-actions is-compact">
    <button type="button" class="${rewriteBtnCls}" data-editorial-rewrite>${rewriteBtnLabel}</button>
    ${canLLM?`<button type="button" class="ghost-btn" data-editorial-llm-review title="立即调用编辑 + 主编 + 总编 AI 模型重新会审">🧠 AI 三级真审</button>`:''}
   </div>
   <details class="studio-ed-details" data-editorial-details ${uiState.detailsOpen?'open':''}>
    <summary><span>展开四审详情与自定批注</span><small>6维打分 · 已选 ${checkedCount}/${checklist.length} 项</small></summary>
    <div class="studio-ed-details-body">
     ${eic.word_budget_rule?`<div class="studio-eic-rule">📐 ${esc(eic.word_budget_rule)}</div>`:''}
     <div class="studio-editorial-roles">
      <div class="studio-role-box">
       <div class="studio-role-box-head"><span>👩‍💻 毒舌编辑初审</span>${jeBadgeHtml}</div>
       <p class="studio-role-summary">${esc(audit.junior_editor?.summary||'')}</p>
       <div class="studio-je-checks">${jeChecksHtml}</div>
       ${clicheHtml}
      </div>
      <div class="studio-role-box">
       <div class="studio-role-box-head"><span>👨‍⚖️ 商业主编六维（签发线 ${audit.pass_line||80}）</span>${ceBadgeHtml}</div>
       <div class="studio-editorial-dims">${dimsHtml}</div>
      </div>
     </div>
     <div class="studio-editorial-checklist" role="group" aria-label="编辑部审核整改清单">${checklistHtml}</div>
     <div class="studio-editorial-author-note">
      <label>✍️ 作者钦定修改意见（最高优先）：</label>
      <input type="text" data-editorial-author-note maxlength="400" value="${esc(prefillNote)}" placeholder="例如：保留血池对话，删掉虚假规则，把结尾写冷硬">
     </div>
    </div>
   </details>
  </div>`;
 }

 function bindScorecardEvents(host,audit,{context='editor',onRewrite,onDeepLLM,onAdopt,onSwitchRound}={}){
  if(!host||!audit)return;
  const card=host.querySelector('[data-editorial-scorecard]');
  const uiState=getUiState(card?.dataset.uiKey||'default');
  const detailsEl=host.querySelector('[data-editorial-details]');
  if(detailsEl){
   detailsEl.addEventListener('toggle',()=>{uiState.detailsOpen=detailsEl.open});
  }
  host.querySelectorAll('[data-editorial-check]').forEach(cb=>{
   cb.addEventListener('change',()=>{
    if(!uiState.checkedIds)uiState.checkedIds=new Set();
    if(cb.checked)uiState.checkedIds.add(cb.dataset.editorialCheck);
    else uiState.checkedIds.delete(cb.dataset.editorialCheck);
   });
  });
  const noteInput=host.querySelector('[data-editorial-author-note]');
  if(noteInput){
   noteInput.addEventListener('input',()=>{
    uiState.authorNote=noteInput.value;
    authorLiveScratchNote=noteInput.value;
    document.querySelectorAll('[data-editorial-author-note],[data-theater-author-note]').forEach(el=>{
     if(el!==noteInput&&el.value!==noteInput.value)el.value=noteInput.value;
    });
   });
  }
  host.querySelectorAll('[data-editorial-switch-round]').forEach(btn=>btn.addEventListener('click',()=>{
   if(typeof onSwitchRound==='function')onSwitchRound(btn.dataset.editorialSwitchRound);
  }));
  host.querySelector('[data-editorial-rewrite]')?.addEventListener('click',async e=>{
   const btn=e.currentTarget;
   const checkedIds=[...host.querySelectorAll('[data-editorial-check]:checked')].map(cb=>cb.dataset.editorialCheck);
   const authorNote=noteInput?.value||'';
   const notes=compileRewriteNotes(audit,checkedIds,authorNote);
   if(typeof onRewrite==='function'){
    btn.disabled=true;
    try{await onRewrite({checkedIds,authorNote,notes,audit,context})}
    finally{if(btn.isConnected)btn.disabled=false}
   }
  });
  host.querySelector('[data-editorial-llm-review]')?.addEventListener('click',async e=>{
   const btn=e.currentTarget;
   if(typeof onDeepLLM==='function'){
    btn.disabled=true;
    const oldTxt=btn.textContent;
    btn.textContent='🏛 编辑+主编+总编会审中…';
    try{await onDeepLLM({audit,context})}
    finally{if(btn.isConnected){btn.disabled=false;btn.textContent=oldTxt}}
   }
  });
  host.querySelector('[data-editorial-adopt]')?.addEventListener('click',()=>{
   if(typeof onAdopt==='function')onAdopt();
  });
 }

 function appendDeepLLMCritiques(candidate,critiques){
  if(!candidate||!Array.isArray(critiques)||!critiques.length)return null;
  const key=cacheKey(candidate);
  const existing=auditCache.get(key)||evaluateForCandidate(candidate);
  if(!existing)return null;
  const added=critiques.slice(0,5).map((item,idx)=>({
   id:`llm-chief-${Date.now()}-${idx}`,
   role:'大模型主编',
   badge:'【大模型主编·深审】',
   severity:'high',
   title:String(item.title||item.category||'深度审稿指出问题').slice(0,48),
   detail:String(item.description||item.message||'').slice(0,140),
   quote:'',
   directive:String(item.suggestion||item.description||item.message||item.title||'按主编意见精修本段').slice(0,180),
   default_checked:true,
   from_llm:true
  }));
  const next={
   ...existing,
   combined_checklist:[...added,...(existing.combined_checklist||[]).filter(i=>!i.from_llm)]
  };
  auditCache.set(key,next);
  candidate._editorialAudit=next;
  return next;
 }

 return {
  evaluateLocal,evaluateForCandidate,enrichFromServer,refreshFromServer,isServerAuditing,compileRewriteNotes,
  rememberRewriteBaseline,getRewriteBaseline,recordRound,getRounds,renderScorecardHTML,bindScorecardEvents,
  appendDeepLLMCritiques
 };
})();

let authorLiveScratchNote='';
let authorTheaterCollapsed=true;
let authorTheaterTimer=null;
let authorTheaterStartedAt=0;
let authorTheaterManualStream=null;
let authorCenterDraftCollapsed=false;
let authorCenterStreamScrolledKey='';
let authorCenterDraftObserver=null;
let authorCenterLastChapterId='';
const authorDismissedFailedRuns=new Set();

function authorScrollToCenterDraft({focusOutput=false}={}){
 const stage=document.querySelector('#studioCenterDraftStage');
 if(!stage||stage.hidden)return;
 if(authorCenterDraftCollapsed){
  authorCenterDraftCollapsed=false;
  const bodyWrap=stage.querySelector('#studioCenterDraftBody');
  const colBtn=stage.querySelector('[data-center-draft-collapse]');
  if(bodyWrap)bodyWrap.hidden=false;
  if(colBtn)colBtn.textContent='▾';
 }
 stage.scrollIntoView({behavior:'smooth',block:'nearest'});
 if(focusOutput){
  const outEl=document.querySelector('#aiOutput');
  if(outEl&&!outEl.readOnly)outEl.focus({preventScroll:true});
 }
}

function authorAutoSizeCenterOutput(outEl){
 if(!outEl||outEl.style.height)return;
 const chars=Array.from(String(outEl.value||'').replace(/\s/g,'')).length;
 const lines=String(outEl.value||'').split('\n').length;
 const estPx=Math.max(240,Math.min(560,Math.max(lines*32,Math.ceil(chars/28)*34)+64));
 outEl.style.minHeight=`${estPx}px`;
}

function authorSyncCenterDraftStage({
 mode='hidden',label='',model='',text=null,chars=null,metaText='',canCancel=false,candidate=null,scrollKey=''
}={}){
 const stage=document.querySelector('#studioCenterDraftStage');
 const sheet=document.querySelector('.studio-manuscript-sheet');
 const railLink=document.querySelector('#studioRailDraftLink');
 const railLinkText=document.querySelector('#studioRailDraftLinkText');
 if(!stage||view!=='editor')return;
 const visible=mode!=='hidden';
 stage.hidden=!visible;
 stage.dataset.stageState=mode;
 if(sheet){
  sheet.classList.toggle('has-ai-draft',visible);
  const bodyEl=document.querySelector('#chapterBody');
  const bodyChars=Array.from(String(bodyEl?bodyEl.value:(chapter()?.body||'')).replace(/\s/g,'')).length;
  sheet.classList.toggle('is-short-body',visible&&bodyChars<120);
 }
 if(!visible){
  if(railLink)railLink.hidden=true;
  authorCenterStreamScrolledKey='';
  authorCenterDraftCollapsed=false;
  return;
 }
 const curCid=chapter()?.id||'';
 if(curCid&&authorCenterLastChapterId&&authorCenterLastChapterId!==curCid){
  authorCenterDraftCollapsed=false;
 }
 authorCenterLastChapterId=curCid;
 const outEl=document.querySelector('#aiOutput');
 const headingEl=stage.querySelector('#studioCenterDraftHeading');
 const charsEl=stage.querySelector('#studioCenterDraftChars');
 const metaEl=stage.querySelector('#studioCenterDraftMeta');
 const bodyWrap=stage.querySelector('#studioCenterDraftBody');
 const colBtn=stage.querySelector('[data-center-draft-collapse]');
 const noteRow=stage.querySelector('#studioCenterDraftNoteRow');
 const stopBtn=stage.querySelector('[data-center-draft-stop]');
 const copyBtn=stage.querySelector('[data-center-draft-copy]');
 const clearBtn=stage.querySelector('[data-center-draft-clear]');
 const adoptBtn=stage.querySelector('[data-center-draft-adopt]');
 const dismissBtn=stage.querySelector('[data-center-draft-dismiss]');
 const nativeAdopt=document.querySelector('#aiAdopt');
 const nativeCopy=document.querySelector('#aiCopy');
 const nativeClear=document.querySelector('#aiClear');

 if(mode==='streaming'){
  authorCenterDraftCollapsed=false;
  if(outEl){
   const prevAtBottom=(outEl.scrollHeight-outEl.scrollTop-outEl.clientHeight)<56;
   outEl.readOnly=true;
   if(typeof text==='string'&&outEl.value!==text)outEl.value=text;
   outEl.classList.toggle('is-empty',!String(outEl.value||'').trim());
   authorAutoSizeCenterOutput(outEl);
   if(prevAtBottom)outEl.scrollTop=outEl.scrollHeight;
  }
  const liveChars=chars!=null?chars:Array.from(String(outEl?.value||'').replace(/\s/g,'')).length;
  if(headingEl)headingEl.textContent=`✍️ AI 正在实时执笔 · ${label||'正文生成'}`;
  if(charsEl)charsEl.textContent=`${liveChars.toLocaleString()} 字`;
  if(metaEl){metaEl.textContent=metaText||model||'流式落笔中…';metaEl.hidden=false}
  if(noteRow)noteRow.hidden=false;
  if(stopBtn)stopBtn.hidden=!canCancel;
  if(dismissBtn)dismissBtn.hidden=true;
  if(copyBtn){copyBtn.hidden=true}
  if(clearBtn){clearBtn.hidden=true}
  if(adoptBtn){adoptBtn.hidden=true}
  if(railLink)railLink.hidden=true;
  const keyNow=scrollKey||label||'streaming';
  if(authorCenterStreamScrolledKey!==keyNow){
   authorCenterStreamScrolledKey=keyNow;
   requestAnimationFrame(()=>authorScrollToCenterDraft());
  }
 }else{
  authorCenterStreamScrolledKey='';
  const liveText=outEl?outEl.value:String(text??candidate?.text??'');
  const liveChars=chars!=null?chars:Array.from(String(liveText||'').replace(/\s/g,'')).length;
  if(outEl){
   outEl.classList.toggle('is-empty',!String(liveText||'').trim());
   authorAutoSizeCenterOutput(outEl);
  }
  const taskName=AI_TASK_NAMES[candidate?.task]||label||'AI 正文';
  const isAnalysis=mode==='analysis';
  const isPartial=mode==='partial';
  const readOnlyNote=candidate?.restored_read_only?'恢复的历史稿件 · 仅供阅读':candidate?.materials_read_only?'原稿已变化 · 仅供阅读':'可直接在此修改，满意后一键并入正文';
  if(headingEl){
   headingEl.textContent=isPartial?`⚠️ 未完整结束 · 已保留 ${taskName}片段`:isAnalysis?`📋 ${taskName}结果`:`✨ AI 生成${taskName}`;
  }
  if(charsEl)charsEl.textContent=`${liveChars.toLocaleString()} 字`;
  if(metaEl){
   const badge=metaText||(isPartial?'仅供阅读与复制':isAnalysis?'分析摘要':readOnlyNote);
   metaEl.textContent=badge;
   metaEl.hidden=!badge;
  }
  if(noteRow)noteRow.hidden=true;
  if(stopBtn)stopBtn.hidden=true;
  const isReadOnlyNotice=Boolean(isPartial||candidate?.restored_read_only||candidate?.materials_read_only);
  if(copyBtn){copyBtn.hidden=false;copyBtn.disabled=nativeCopy?nativeCopy.disabled:!String(liveText||'').trim()}
  if(clearBtn){clearBtn.hidden=isReadOnlyNotice;clearBtn.disabled=nativeClear?nativeClear.disabled:false}
  if(adoptBtn){
   adoptBtn.hidden=isReadOnlyNotice;
   adoptBtn.textContent=nativeAdopt?.textContent||'比较并采纳';
   adoptBtn.disabled=nativeAdopt?nativeAdopt.disabled:true;
  }
  if(dismissBtn){dismissBtn.hidden=!isReadOnlyNotice}
  if(railLink){
   railLink.hidden=false;
   if(railLinkText)railLinkText.textContent=`📝 ${isPartial?'保留片段':isAnalysis?taskName:'AI 正文'}已在中间写作区呈现（${liveChars.toLocaleString()} 字）`;
  }
 }
 if(bodyWrap)bodyWrap.hidden=authorCenterDraftCollapsed;
 if(colBtn)colBtn.textContent=authorCenterDraftCollapsed?'▸':'▾';
}

function authorBindCenterDraftStage(){
 const stage=document.querySelector('#studioCenterDraftStage');
 if(!stage||stage.dataset.bound==='1')return;
 stage.dataset.bound='1';
 stage.querySelector('[data-center-draft-stop]')?.addEventListener('click',()=>document.querySelector('#aiClear')?.click());
 stage.querySelector('[data-center-draft-copy]')?.addEventListener('click',()=>document.querySelector('#aiCopy')?.click());
 stage.querySelector('[data-center-draft-clear]')?.addEventListener('click',()=>document.querySelector('#aiClear')?.click());
 stage.querySelector('[data-center-draft-adopt]')?.addEventListener('click',()=>document.querySelector('#aiAdopt')?.click());
 stage.querySelector('[data-center-draft-dismiss]')?.addEventListener('click',()=>{
  const runKey=String(aiDraft?.ai_run_id||aiDraft?.job_id||'');
  if(runKey)authorDismissedFailedRuns.add(runKey);
  authorSyncCenterDraftStage({mode:'hidden'});
  const th=document.querySelector('#studioLiveTheater');if(th)th.hidden=true;
 });
 stage.querySelector('[data-center-draft-collapse]')?.addEventListener('click',()=>{
  authorCenterDraftCollapsed=!authorCenterDraftCollapsed;
  const bodyWrap=stage.querySelector('#studioCenterDraftBody');
  const colBtn=stage.querySelector('[data-center-draft-collapse]');
  if(bodyWrap)bodyWrap.hidden=authorCenterDraftCollapsed;
  if(colBtn)colBtn.textContent=authorCenterDraftCollapsed?'▸':'▾';
 });
 stage.querySelector('[data-theater-author-note]')?.addEventListener('input',e=>{
  authorLiveScratchNote=e.target.value;
 });
 document.querySelector('[data-jump-center-draft]')?.addEventListener('click',()=>authorScrollToCenterDraft({focusOutput:true}));
 const syncNativeActionMirror=()=>{
  const adoptBtn=stage.querySelector('[data-center-draft-adopt]');
  const copyBtn=stage.querySelector('[data-center-draft-copy]');
  const clearBtn=stage.querySelector('[data-center-draft-clear]');
  const nAdopt=document.querySelector('#aiAdopt');
  const nCopy=document.querySelector('#aiCopy');
  const nClear=document.querySelector('#aiClear');
  if(adoptBtn&&nAdopt){adoptBtn.disabled=nAdopt.disabled;if(nAdopt.textContent)adoptBtn.textContent=nAdopt.textContent}
  if(copyBtn&&nCopy)copyBtn.disabled=nCopy.disabled;
  if(clearBtn&&nClear)clearBtn.disabled=nClear.disabled;
 };
 if(authorCenterDraftObserver){
  try{authorCenterDraftObserver.disconnect()}catch{}
  authorCenterDraftObserver=null;
 }
 if(typeof MutationObserver==='function'){
  const mo=new MutationObserver(syncNativeActionMirror);
  for(const sel of ['#aiAdopt','#aiCopy','#aiClear']){
   const n=document.querySelector(sel);
   if(n)mo.observe(n,{attributes:true,attributeFilter:['disabled'],childList:true,characterData:true,subtree:true});
  }
  authorCenterDraftObserver=mo;
 }
 const bodyEl=document.querySelector('#chapterBody');
 bodyEl?.addEventListener('input',()=>{
  const sheet=document.querySelector('.studio-manuscript-sheet');
  if(sheet&&sheet.classList.contains('has-ai-draft')){
   const bodyChars=Array.from(String(bodyEl.value||'').replace(/\s/g,'')).length;
   sheet.classList.toggle('is-short-body',bodyChars<120);
  }
 });
}

function authorStopTheaterTimer(){
 if(authorTheaterTimer){clearInterval(authorTheaterTimer);authorTheaterTimer=null}
}

function authorStartTheaterTimer(){
 authorStopTheaterTimer();
 authorTheaterStartedAt=Date.now();
 authorTheaterTimer=setInterval(()=>{
  const el=document.querySelector('[data-theater-elapsed]');
  if(!el){authorStopTheaterTimer();return}
  const sec=Math.max(0,Math.floor((Date.now()-authorTheaterStartedAt)/1000));
  el.textContent=`已耗时 ${sec}s`;
 },1000);
}

function authorBeginLiveTheaterStream({task='continue',label='',model='',selectionRange=null}={}){
 authorTheaterCollapsed=false;
 authorTheaterManualStream={task,label:label||(AI_TASK_NAMES[task]||'AI 创作'),model:model||aiStatus?.model||'创作助手',text:'',chars:0,selectionRange,active:true};
 authorStartTheaterTimer();
 authorRenderLiveTheaterStreaming({
  task,label:authorTheaterManualStream.label,model:authorTheaterManualStream.model,
  text:'',chars:0,progressText:'正在连接模型并落笔…',canCancel:false
 });
}

function authorUpdateLiveTheaterStream(text,{task='polish',chars=0}={}){
 if(!authorTheaterManualStream)authorTheaterManualStream={task,label:AI_TASK_NAMES[task]||'划词精修',model:aiStatus?.model||'创作助手',active:true};
 authorTheaterManualStream.text=text;
 authorTheaterManualStream.chars=chars||Array.from(String(text||'').replace(/\s/g,'')).length;
 authorRenderLiveTheaterStreaming({
  task:authorTheaterManualStream.task,label:authorTheaterManualStream.label,model:authorTheaterManualStream.model,
  text,chars:authorTheaterManualStream.chars,progressText:`实时流式吐字中 · 已写 ${authorTheaterManualStream.chars} 字`,canCancel:false
 });
}

function authorEndLiveTheaterStreamError(message){
 authorStopTheaterTimer();
 authorTheaterManualStream=null;
 const candSec=document.querySelector('#workbenchCandidateSection');
 if(candSec)candSec.dataset.streaming='0';
 if(typeof authorSyncRightReopenStatus==='function')authorSyncRightReopenStatus('idle');
 const outEl=document.querySelector('#aiOutput');
 if(outEl&&String(outEl.value||'').trim()){
  authorSyncCenterDraftStage({mode:'partial',label:'本次生成',text:outEl.value,metaText:message||'任务中断，已保留已生成文字'});
 }else{
  authorSyncCenterDraftStage({mode:'hidden'});
 }
 const host=document.querySelector('#studioLiveTheater');
 if(!host)return;
 host.hidden=false;
 host.dataset.theaterState='severe';
 host.innerHTML=`<div class="studio-theater-head"><div class="studio-theater-title"><span class="studio-theater-live-dot"></span><strong>生成未完成</strong></div><div class="studio-theater-head-actions"><button type="button" class="ghost-btn" data-theater-hide>收起</button></div></div><p class="form-error" role="alert" style="margin:0">${esc(message||'任务中断')}</p>`;
 host.querySelector('[data-theater-hide]')?.addEventListener('click',()=>{host.hidden=true});
}

function authorRenderLiveTheaterStreaming({task='continue',label='',model='',text='',chars=0,progressText='',canCancel=true}={}){
 const host=document.querySelector('#studioLiveTheater');
 const candSec=document.querySelector('#workbenchCandidateSection');
 if(candSec)candSec.dataset.streaming='1';
 if(typeof authorSyncRightReopenStatus==='function')authorSyncRightReopenStatus('streaming',chars);
 if(view!=='editor')return;
 const taskTitle=label||AI_TASK_NAMES[task]||'正文生成';
 const elapsed=authorTheaterStartedAt?Math.max(0,Math.floor((Date.now()-authorTheaterStartedAt)/1000)):0;
 // 正文实时吐字直接呈现在中间写作区，不再挤在右侧狭长栏
 authorSyncCenterDraftStage({
  mode:'streaming',
  label:taskTitle,
  model:model||aiStatus?.model||'创作助手',
  text,
  chars,
  metaText:progressText||`${model||aiStatus?.model||'创作助手'} · 实时流式落笔中`,
  canCancel,
  scrollKey:`stream:${task}:${taskTitle}`
 });
 if(!host)return;
 host.hidden=false;
 host.dataset.theaterState='streaming';
 if(host.dataset.theaterMode==='streaming'&&host.querySelector('[data-theater-chars]')){
  const charEl=host.querySelector('[data-theater-chars]');
  if(charEl)charEl.textContent=`${chars.toLocaleString()} 字`;
  const progEl=host.querySelector('[data-theater-progress]');
  if(progEl&&progressText)progEl.textContent=progressText;
  return;
 }
 host.dataset.theaterMode='streaming';
 host.innerHTML=`<div class="studio-theater-head">
  <div class="studio-theater-title">
   <span class="studio-theater-live-dot" aria-hidden="true"></span>
   <strong>🎬 AI 执笔进度 · ${esc(taskTitle)}</strong>
   <span class="studio-theater-meta-pill">${esc(model||aiStatus?.model||'创作助手')}</span>
   <span class="studio-theater-meta-pill" data-theater-chars>${chars.toLocaleString()} 字</span>
   <span class="studio-theater-meta-pill" data-theater-elapsed>已耗时 ${elapsed}s</span>
  </div>
  <div class="studio-theater-head-actions">
   <button type="button" class="ghost-btn" data-theater-jump-center>↙ 看中间正文</button>
   ${canCancel?'<button type="button" class="ghost-btn" data-theater-stop>⏹ 叫停</button>':''}
  </div>
 </div>
 <div class="studio-theater-stepper" aria-label="AI 编辑部四级审校进度">
  <span class="studio-theater-step" data-step-state="active"><b>1</b><span>✍️ AI作者执笔</span></span>
  <span class="studio-theater-step" data-step-state="idle"><b>2</b><span>👩‍💻 编辑校审</span></span>
  <span class="studio-theater-step" data-step-state="idle"><b>3</b><span>👨‍⚖️ 主编打分</span></span>
  <span class="studio-theater-step" data-step-state="idle"><b>4</b><span>🏛 总编裁决</span></span>
 </div>
 <div class="studio-theater-progress-bar">
  <span class="studio-theater-meta-pill" data-theater-progress>${esc(progressText||'正文已在中间写作区实时呈现，完稿后自动送交编辑、主编、总编审校…')}</span>
 </div>`;
 host.querySelector('[data-theater-stop]')?.addEventListener('click',()=>document.querySelector('#aiClear')?.click());
 host.querySelector('[data-theater-jump-center]')?.addEventListener('click',()=>authorScrollToCenterDraft());
}

const authorAutoRevisedRunIds=new Set();
const authorLiveSessionRunIds=new Set();
let authorEditorialRewriting=false;
let authorManuscriptAuditTarget=null;
let authorRoleRoutingLoadedFor='';

async function authorLoadRoleRoutingQuietly(){
 if(!backendOnline||location.protocol==='file:')return;
 const key=`${requestedProject}::${state.branch_id||'main'}`;
 if(authorStudioRoleRouting&&authorRoleRoutingLoadedFor===key){
  const sel=document.querySelector('#studioAutoReviseSelect');
  if(sel)sel.value=String(Math.max(0,Math.min(2,Number(authorStudioRoleRouting.auto_revise_rounds??1))));
  return;
 }
 try{
  const rr=await authorJSON('/api/studio/role-routing',{headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'}});
  if(rr?.role_routing){
   authorStudioRoleRouting=rr.role_routing;
   authorRoleRoutingLoadedFor=key;
   const sel=document.querySelector('#studioAutoReviseSelect');
   if(sel)sel.value=String(Math.max(0,Math.min(2,Number(authorStudioRoleRouting.auto_revise_rounds??1))));
  }
 }catch{}
}

function authorBindEditorialNewsroomBar(){
 const autoSel=document.querySelector('#studioAutoReviseSelect');
 if(autoSel){
  autoSel.value=String(Math.max(0,Math.min(2,Number(authorStudioRoleRouting?.auto_revise_rounds??1))));
  autoSel.onchange=async()=>{
   const rounds=Math.max(0,Math.min(2,Number(autoSel.value)||0));
   authorStudioRoleRouting={...(authorStudioRoleRouting||{}),auto_revise_rounds:rounds};
   if(backendOnline){
    try{
     const saved=await authorJSON('/api/studio/role-routing',{
      method:'POST',
      headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'},
      body:JSON.stringify({auto_revise_rounds:rounds})
     });
     if(saved?.role_routing)authorStudioRoleRouting=saved.role_routing;
    }catch{}
   }
   toast(rounds===0?'已关闭自动返修，审稿后将由你手动决定是否打回':`已开启编辑部自动闭环：未过签发线将自动打回重修最多 ${rounds} 轮`);
  };
 }
 document.querySelector('[data-editorial-audit-current]')?.addEventListener('click',()=>authorRunCurrentManuscriptEditorialAudit());
}

async function authorRunCurrentManuscriptEditorialAudit(){
 const ch=chapter();
 if(!ch)return toast('请先选择一个章节');
 const bodyEl=document.querySelector('#chapterBody');
 const fullBody=String(bodyEl?bodyEl.value:(ch.body||''));
 if(Array.from(fullBody.replace(/\s/g,'')).length<20)return toast('当前章节正文不足 20 字，请先写一段或让 AI 作者执笔');
 if(backendOnline&&!await syncBackend())return toast('当前稿件尚未保存，请先处理保存提示');
 const fresh=chapter(ch.id)||ch;
 const bodyText=String(fresh.body||'');
 const start=bodyEl?bodyEl.selectionStart:0,end=bodyEl?bodyEl.selectionEnd:0;
 const rawSel=bodyEl&&end>start?bodyEl.value.slice(start,end):'';
 const selChars=Array.from(rawSel.replace(/\s/g,'')).length;
 const useSel=selChars>=20&&bodyText.includes(rawSel);
 const rangeStart=useSel?Array.from(bodyText.slice(0,bodyText.indexOf(rawSel))).length:0;
 const rangeEnd=useSel?rangeStart+Array.from(rawSel).length:Array.from(bodyText).length;
 const auditText=useSel?rawSel:bodyText;
 const source={
  project_id:requestedProject,branch_id:state.branch_id||'main',chapter_id:fresh.id,
  source_revision_id:fresh.revision_id,source_body_hash:await sha256(bodyText),
  range:{start:rangeStart,end:rangeEnd,quote:auditText},mode:'replace'
 };
 const target={
  task:'polish',text:auditText,originalText:auditText,complete:true,decision:'pending',
  source,_selectionOrigin:useSel,_inspectionOnly:true,_editorialRound:1,
  _editorialSnapshotId:`inspect_${fresh.id}_${Date.now()}`,
  _sourceChars:Array.from(auditText.replace(/\s/g,'')).length,
  _pinnedOverRunId:aiDraft?.ai_run_id||'__none__',
  _pinnedChapterId:fresh.id
 };
 authorManuscriptAuditTarget=target;
 authorRevealWorkbenchSection('workbenchCandidateSection');
 const railHost=document.querySelector('#studioCandidateAuditHost');
 const theater=document.querySelector('#studioLiveTheater');
 const localAudit=MoyuStudioEditorialAudit.evaluateForCandidate(target);
 target._editorialAudit=localAudit;
 const renderInspect=auditObj=>{
  if(!railHost||!auditObj)return;
  if(theater){
   theater.hidden=false;
   theater.dataset.theaterMode='audited';
   theater.dataset.theaterState=auditObj.severe_low_score?'severe':auditObj.low_score?'low':'passed';
   const jeState=(auditObj.junior_editor?.checks||[]).some(c=>c.status==='fail')?'fail':auditObj.junior_editor?.status==='warning'?'warn':'done';
   const ceState=auditObj.severe_low_score?'fail':auditObj.low_score?'warn':'done';
   const eicApprove=auditObj.executive_editor?.verdict==='approve';
   theater.innerHTML=`<div class="studio-theater-head"><div class="studio-theater-title"><span class="studio-theater-live-dot"></span><strong>🏛 现稿审校完成（${useSel?`选中段落 ${selChars} 字`:`本章全文`}）· ${auditObj.total_score} 分（${esc(auditObj.grade)}级）</strong></div></div>
   <div class="studio-theater-stepper" aria-label="AI 编辑部四级审校进度">
    <span class="studio-theater-step" data-step-state="done"><b>✓</b><span>📝 原文送审</span></span>
    <span class="studio-theater-step" data-step-state="${jeState}"><b>2</b><span>👩‍💻 编辑校审</span></span>
    <span class="studio-theater-step" data-step-state="${ceState}"><b>3</b><span>👨‍⚖️ 主编 ${auditObj.total_score}分</span></span>
    <span class="studio-theater-step" data-step-state="${eicApprove?'done':'fail'}"><b>4</b><span>🏛 ${eicApprove?'总编签发':'总编退修'}</span></span>
   </div>`;
  }
  if(typeof authorSyncRightPaneAuditBadge==='function')authorSyncRightPaneAuditBadge(auditObj);
  railHost.innerHTML=MoyuStudioEditorialAudit.renderScorecardHTML(auditObj,{
   context:'editor',canAdopt:false,selectionOrigin:useSel,inspectionOnly:true,
   aiAuditing:MoyuStudioEditorialAudit.isServerAuditing(target)
  });
  MoyuStudioEditorialAudit.bindScorecardEvents(railHost,auditObj,{
   context:'editor',
   onRewrite:payload=>authorExecuteEditorialRewrite(target,payload),
   onDeepLLM:async()=>{
    const srv=await MoyuStudioEditorialAudit.refreshFromServer(target,{chapter:fresh,forceAiAudit:true,selectionMode:useSel,sourceChars:target._sourceChars});
    if(srv)renderInspect(srv);
   }
  });
 };
 renderInspect(localAudit);
 if(backendOnline){
  try{
   const srv=await MoyuStudioEditorialAudit.refreshFromServer(target,{chapter:fresh,forceAiAudit:authorAIModelConfigured(),selectionMode:useSel,sourceChars:target._sourceChars});
   if(srv)renderInspect(srv);
   toast(`AI 编辑部现稿审校完成：${(srv||localAudit).total_score} 分（${(srv||localAudit).executive_editor?.verdict_label||'已出分'}）`);
  }catch(error){
   toast(`现稿审校已出本机评分（AI 会审提示：${error.message}）`);
  }
 }
}

async function authorExecuteEditorialRewrite(candidate,{notes,authorNote='',audit,isAutoLoop=false,roundIndex=null}){
 if(!candidate||authorEditorialRewriting)return;
 const ch=chapter(candidate.source?.chapter_id)||chapter();
 const task=candidate.task||'continue';
 const curRound=Math.max(1,Number(candidate._editorialRound||audit?.rewrite_round||1));
 const nextRound=roundIndex||curRound+1;
 if(audit)MoyuStudioEditorialAudit.recordRound(ch?.id,task,candidate,audit);
 MoyuStudioEditorialAudit.rememberRewriteBaseline(ch?.id,task,audit,candidate.ai_run_id);
 authorLiveScratchNote='';

 if(backendOnline&&['continue','polish'].includes(task)&&ch){
  const opPid=requestedProject,opBid=state.branch_id||'main';
  const sameScope=()=>requestedProject===opPid&&(state?.branch_id||'main')===opBid;
  const ctrl=new AbortController();
  authorPrivateAbortControllers.add(ctrl);
  authorEditorialRewriting=true;
  try{
   if(!await syncBackend())throw new Error('请先保存当前稿件');
   if(!sameScope())return;
   const fresh=chapter(ch.id)||ch;
   let reqSource=candidate.source;
   const bodyText=String(fresh.body||'');
   const currentBodyHash=await sha256(bodyText);
   if(!sameScope())return;
   if(!reqSource||reqSource.chapter_id!==fresh.id||reqSource.source_revision_id!==fresh.revision_id||reqSource.source_body_hash!==currentBodyHash){
    if(task==='polish'&&candidate.source?.range?.quote){
     const q=String(candidate.source.range.quote);
     const pos=bodyText.indexOf(q);
     if(pos>=0){
      const s=Array.from(bodyText.slice(0,pos)).length,e=s+Array.from(q).length;
      reqSource={project_id:opPid,branch_id:opBid,chapter_id:fresh.id,source_revision_id:fresh.revision_id,source_body_hash:currentBodyHash,range:{start:s,end:e,quote:q},mode:'replace'};
     }
    }else if(task==='continue'){
     const endPos=Array.from(bodyText).length;
     reqSource={project_id:opPid,branch_id:opBid,chapter_id:fresh.id,source_revision_id:fresh.revision_id,source_body_hash:currentBodyHash,range:{start:endPos,end:endPos,quote:''},mode:'append'};
    }
   }
   authorTheaterCollapsed=false;
   authorRevealWorkbenchSection('workbenchCandidateSection');
   authorStartTheaterTimer();
   const loopPrefix=isAutoLoop?`🏛 总编自动退回返修（第 ${nextRound} 稿）`:`🏛 总编督办靶向返修（第 ${nextRound} 稿）`;
   authorRenderLiveTheaterStreaming({
    task,label:`${loopPrefix} · 上稿 ${audit?.total_score??0} 分`,model:candidate.model||aiStatus?.model,
    text:'',chars:0,progressText:'总编已下发《返修施工单》，AI 作者正在逐条动刀重写…',canCancel:false
   });
   const resp=await durableOperation('/api/studio/editorial-rewrite','POST',{
    chapter_id:fresh.id,
    task,
    source:reqSource,
    parent_run_id:candidate.ai_run_id||'',
    rejected_text:String(candidate.text||''),
    notes:String((isAutoLoop&&audit?.executive_editor?.mandate_prompt)?audit.executive_editor.mandate_prompt:(notes||audit?.executive_editor?.mandate_prompt||audit?.compiled_rewrite_prompt||'')).slice(0,1950),
    author_note:String(authorNote||'').slice(0,500),
    keep_strengths:Array.isArray(audit?.executive_editor?.keep_strengths)?audit.executive_editor.keep_strengths:[],
    previous_score:typeof audit?.total_score==='number'?audit.total_score:null,
    round_index:nextRound,
    platform:authorProjectProfile(opPid).platform||'',
    preset_id:authorProjectProfile(opPid).preset_id||'',
    material_controls:materialControls(),
    retrieval_profile:retrievalProfile()
   });
   if(!sameScope())return;
   const job=resp?.job;
   if(!job?.id||!job.ai_run_id)throw new Error('返修任务编号尚未确认');
   const runId=job.ai_run_id;
   authorLiveSessionRunIds.add(runId);
   try{
    const respStream=await fetch(`/api/ai/runs/${encodeURIComponent(runId)}/stream`,{
     headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},signal:ctrl.signal
    });
    if(respStream.ok&&respStream.body){
     const reader=respStream.body.getReader();const dec=new TextDecoder();let streamText='',buf='';
     while(true){
      const {done,value}=await reader.read();if(done||!sameScope())break;
      buf+=dec.decode(value,{stream:true});
      const parts=buf.split('\n\n');buf=parts.pop()||'';
      for(const part of parts){
       const dataLine=part.split('\n').find(l=>l.startsWith('data:'));
       if(!dataLine)continue;
       try{
        const ev=JSON.parse(dataLine.slice(5));
        if(typeof ev.text==='string'){
         streamText+=ev.text;
         const liveChars=Array.from(streamText.replace(/\s/g,'')).length;
         if(sameScope()){
          authorUpdateLiveTheaterStream(streamText,{task,chars:liveChars,jobId:job.id,runId});
          const outEl=document.querySelector('#aiOutput');if(outEl)outEl.value=streamText;
         }
        }
       }catch{}
      }
     }
    }
   }catch{}
   if(!sameScope())return;
   let finishedJob=null;
   for(let i=0;i<240;i++){
    if(!sameScope()||ctrl.signal.aborted)return;
    const q=await authorJSON('/api/ai/queue',{headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid}});
    if(!sameScope())return;
    const found=(q.jobs||[]).find(j=>j.id===job.id);
    if(found&&found.status==='success'){finishedJob=found;break}
    if(found&&['failed','canceled','unknown'].includes(found.status))throw new Error(found.error||`返修任务未完成（${found.status}）`);
    await new Promise(r=>setTimeout(r,650));
   }
   if(!sameScope())return;
   if(!finishedJob)throw new Error('返修等待超时，请到「任务进度」查看');
   if(typeof jobSources!=='undefined'&&reqSource)jobSources.set(finishedJob.id,reqSource);
   const draft=(typeof receiveCandidateJob==='function'?receiveCandidateJob(finishedJob):null)||{
    ...(finishedJob.result||{}),task,
    text:String(finishedJob.result?.structured?.content||finishedJob.result?.text||'').trim(),
    originalText:String(finishedJob.result?.structured?.content||finishedJob.result?.text||'').trim(),
    model:finishedJob.model||resp.model_used||aiStatus.model,
    ai_run_id:finishedJob.ai_run_id,job_id:finishedJob.id,
    source:finishedJob.source||reqSource,complete:true,decision:'pending',last_seq:1
   };
   draft._selectionOrigin=Boolean(candidate._selectionOrigin||reqSource?.mode==='replace');
   draft._editorialRound=nextRound;
   draft._editorialParentRunId=candidate.ai_run_id||'';
   authorManuscriptAuditTarget=null;
   candidateStore.set(draft.ai_run_id,draft);persistCandidates();
   aiDraft=draft;aiRunId=draft.ai_run_id;
   if(typeof rememberCandidateView==='function')rememberCandidateView(draft);
   displayCandidate(draft);
   toast(`第 ${nextRound} 稿靶向返修已交稿，AI 编辑部正在复审打分…`);
   return;
  }catch(error){
   if(sameScope()&&!ctrl.signal.aborted){
    authorEndLiveTheaterStreamError(`靶向返修未能完成：${error.message}`);
    toast(`编辑部返修失败：${error.message}`);
   }
   return;
  }finally{
   try{ctrl.abort()}catch{}
   authorPrivateAbortControllers.delete(ctrl);
   authorEditorialRewriting=false;
  }
 }

 authorTheaterCollapsed=false;
 if(typeof authorRevealWorkbenchSection==='function')authorRevealWorkbenchSection('workbenchCandidateSection');
 const taskSel=document.querySelector('#aiTask');
 if(taskSel&&[...taskSel.options].some(o=>o.value===task)){
  taskSel.value=task;
  taskSel.dispatchEvent(new Event('change',{bubbles:true}));
 }
 const prevExcerpt=String(candidate.text||'').replace(/\s+/g,' ').slice(0,220);
 const fullInstr=`${notes}\n【上稿片段参考（仅作反面纠偏，禁止照抄问题句）】${prevExcerpt}`.slice(0,1950);
 const instrEl=document.querySelector('#aiInstruction');
 const savedAuthorInstr=instrEl?instrEl.value:'';
 if(instrEl){
  instrEl.value=fullInstr;
  instrEl.dispatchEvent(new Event('input',{bubbles:true}));
 }
 toast(`已将总编施工单填入指令，正在重新生成（上稿 ${audit?.total_score??0} 分）…`);
 try{
  await generateAI();
 }finally{
  if(instrEl&&instrEl.isConnected&&instrEl.value===fullInstr){
   instrEl.value=savedAuthorInstr;
   instrEl.dispatchEvent(new Event('input',{bubbles:true}));
  }
 }
}

async function authorRunDeepLLMChiefReview(candidate){
 if(!candidate||!String(candidate.text||'').trim())return;
 if(!backendOnline||!authorAIModelConfigured())return toast('请先在「模型与风格」连接大模型，再召唤编辑+主编+总编 AI 会审');
 const ch=chapter(candidate.source?.chapter_id)||chapter();
 try{
  const updated=await MoyuStudioEditorialAudit.refreshFromServer(candidate,{chapter:ch,forceAiAudit:true});
  authorSyncLiveTheaterAndAudit(candidate);
  if(updated?.ai_powered){
   const models=[updated.junior_editor?.model_used,updated.chief_editor?.model_used,updated.executive_editor?.model_used].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' + ');
   toast(`AI 编辑部三级会审完成（${models||'已配置模型'}）：综合 ${updated.total_score} 分 · 总编${updated.executive_editor?.verdict_label||'已裁决'}！`);
  }else if(updated){
   toast(updated.ai_fallback_note?`已刷新评分（${updated.total_score} 分；模型会审提示：${updated.ai_fallback_note}）`:`已刷新 AI 编辑部评分：${updated.total_score} 分（${updated.grade}级）`);
  }else{
   toast('本次会审刷新未返回结果，请稍后重试');
  }
 }catch(error){
  authorSyncLiveTheaterAndAudit(candidate);
  toast(`AI 编辑部会审失败：${error.message}`);
 }
}

function authorSyncLiveTheaterAndAudit(candidate){
 const theater=document.querySelector('#studioLiveTheater');
 const railHost=document.querySelector('#studioCandidateAuditHost');
 const candSec=document.querySelector('#workbenchCandidateSection');
 if(view!=='editor')return;
 if(!candidate||authorIsWizardInternalBrainstorm(candidate)){
  if(!authorTheaterManualStream?.active&&!authorEditorialRewriting){
   authorStopTheaterTimer();
   if(theater&&!authorManuscriptAuditTarget)theater.hidden=true;
   if(candSec)candSec.dataset.streaming='0';
   if(typeof authorSyncRightReopenStatus==='function'&&!authorManuscriptAuditTarget)authorSyncRightReopenStatus('idle');
   authorSyncCenterDraftStage({mode:'hidden'});
  }
  if(railHost&&!authorManuscriptAuditTarget)railHost.innerHTML='';
  return;
 }
 const incomplete=typeof terminalCandidateFailure==='function'&&terminalCandidateFailure(candidate);
 const decided=['accepted','rejected'].includes(candidate.decision);

 if(!candidate.complete&&!incomplete){
  if(candidate.ai_run_id)authorLiveSessionRunIds.add(candidate.ai_run_id);
  authorManuscriptAuditTarget=null;
  authorTheaterManualStream=null;
  if(!authorTheaterTimer)authorStartTheaterTimer();
  const txt=String(candidate.text||'');
  const chars=Array.from(txt.replace(/\s/g,'')).length;
  const prog=typeof continuationProgress==='function'?continuationProgress(candidate):'';
  authorRenderLiveTheaterStreaming({
   task:candidate.task,
   label:candidate._editorialRound>1?`AI 作者返修第 ${candidate._editorialRound} 稿 · ${AI_TASK_NAMES[candidate.task]||'正文'}`:(candidate.candidate_revision?`重修中 · ${AI_TASK_NAMES[candidate.task]||'正文'}`:(AI_TASK_NAMES[candidate.task]||'正文生成')),
   model:candidate.model||aiStatus?.model,
   text:txt,chars,
   progressText:prog||(candidate.job_status==='queued'?'排队等待模型响应，马上开始流式落笔…':`AI 作者流式落笔中 · 已收到 ${chars.toLocaleString()} 字`),
   canCancel:true
  });
  if(railHost)railHost.innerHTML='';
  return;
 }

 authorStopTheaterTimer();
 authorTheaterManualStream=null;
 if(candSec)candSec.dataset.streaming='0';
 if(typeof authorSyncRightReopenStatus==='function')authorSyncRightReopenStatus('idle');

 if(incomplete){
  if(railHost)railHost.innerHTML='';
  const failKey=String(candidate.ai_run_id||candidate.job_id||'incomplete');
  const hasPartial=Boolean(String(candidate.text||'').trim());
  if(hasPartial&&!authorDismissedFailedRuns.has(failKey)){
   authorSyncCenterDraftStage({mode:'partial',candidate,label:AI_TASK_NAMES[candidate.task]||'正文'});
  }else{
   authorSyncCenterDraftStage({mode:'hidden'});
  }
  if(authorDismissedFailedRuns.has(failKey)){
   if(theater)theater.hidden=true;
   return;
  }
  const rawReason=String(candidate.error||candidate.failure_reason||candidate.stop_reason||'').trim();
  const reasonText=rawReason||'模型回复超过长度上限或连接中断';
  if(theater){
   theater.hidden=false;
   theater.dataset.theaterMode='failed';
   theater.dataset.theaterState='severe';
   theater.innerHTML=`<div class="studio-theater-head">
    <div class="studio-theater-title"><span class="studio-theater-live-dot"></span><strong>⚠️ ${hasPartial?'本次生成未完整结束（已保留部分片段）':'上次生成未完成'}：${esc(reasonText)}</strong></div>
    <div class="studio-theater-head-actions">
     ${hasPartial?'<button type="button" class="ghost-btn" data-theater-view-partial>↙ 查看中间保留片段</button>':''}
     <button type="button" class="ghost-btn" data-theater-retry>↻ 重新生成</button>
     <button type="button" class="ghost-btn" data-theater-hide>× 关闭提示</button>
    </div>
   </div>`;
   theater.querySelector('[data-theater-view-partial]')?.addEventListener('click',()=>authorScrollToCenterDraft());
   theater.querySelector('[data-theater-retry]')?.addEventListener('click',()=>{
    authorDismissedFailedRuns.add(failKey);
    theater.hidden=true;
    if(typeof generateAI==='function')generateAI();
   });
   theater.querySelector('[data-theater-hide]')?.addEventListener('click',()=>{
    authorDismissedFailedRuns.add(failKey);
    theater.hidden=true;
    authorSyncCenterDraftStage({mode:'hidden'});
    if(!hasPartial&&aiDraft===candidate){aiDraft=null}
   });
  }
  return;
 }

 if(authorManuscriptAuditTarget&&candidate.complete){
  const curCid=chapter()?.id||'';
  if(authorManuscriptAuditTarget._pinnedChapterId===curCid&&(candidate.ai_run_id||'__none__')===authorManuscriptAuditTarget._pinnedOverRunId){
   return;
  }
  authorManuscriptAuditTarget=null;
 }

 const text=String(candidate.text||'').trim();
 const isAnalysis=typeof isAnalysisCandidate==='function'&&isAnalysisCandidate(candidate);
 const outFocused=document.activeElement===document.querySelector('#aiOutput');
 if((!text&&!outFocused)||decided){
  if(theater)theater.hidden=true;
  if(railHost&&!decided)railHost.innerHTML='';
  authorSyncCenterDraftStage({mode:'hidden'});
  return;
 }
 if(!text&&outFocused){
  authorSyncCenterDraftStage({mode:'ready',candidate,chars:0});
  return;
 }
 if(isAnalysis){
  if(theater)theater.hidden=true;
  if(railHost)railHost.innerHTML='';
  authorSyncCenterDraftStage({mode:'analysis',candidate});
  return;
 }

 const audit=MoyuStudioEditorialAudit.evaluateForCandidate(candidate);
 if(!audit)return;
 candidate._editorialAudit=audit;
 const ch=chapter(candidate.source?.chapter_id)||chapter();
 const rounds=MoyuStudioEditorialAudit.recordRound(ch?.id,candidate.task||'continue',candidate,audit);
 MoyuStudioEditorialAudit.enrichFromServer(candidate,{},()=>{
  if(aiDraft&&aiDraft.ai_run_id===candidate.ai_run_id&&view==='editor'){
   authorSyncLiveTheaterAndAudit(candidate);
  }
 });
 const aiAuditingNow=MoyuStudioEditorialAudit.isServerAuditing(candidate);
 if(typeof authorSyncRightPaneAuditBadge==='function')authorSyncRightPaneAuditBadge(audit);

 const canAdoptNow=Boolean(candidate.complete&&!decided&&!candidate.truncated&&!candidate.restored_read_only&&!candidate.materials_read_only);
 const cardHtml=MoyuStudioEditorialAudit.renderScorecardHTML(audit,{
  context:'editor',
  canAdopt:canAdoptNow,
  selectionOrigin:Boolean(candidate._selectionOrigin),
  aiAuditing:aiAuditingNow,
  rounds,
  activeRunId:candidate.ai_run_id||''
 });

 const wireCard=container=>{
  MoyuStudioEditorialAudit.bindScorecardEvents(container,audit,{
   context:'editor',
   onRewrite:payload=>authorExecuteEditorialRewrite(candidate,payload),
   onDeepLLM:()=>authorRunDeepLLMChiefReview(candidate),
   onAdopt:()=>{
    if(candidate._selectionOrigin&&typeof showCandidateDifference==='function'){
     showCandidateDifference(candidate,{onApplied:()=>toast('精修稿已精准替换原文')});
     return;
    }
    authorRevealWorkbenchSection('workbenchCandidateSection');
    document.querySelector('#aiAdopt')?.click();
   },
   onSwitchRound:targetRunId=>{
    const picked=rounds.find(r=>r.runId===targetRunId)?.candidate||candidateStore.get(targetRunId);
    if(picked){
     aiDraft=picked;aiRunId=picked.ai_run_id;
     if(typeof rememberCandidateView==='function')rememberCandidateView(picked);
     displayCandidate(picked);
     toast(`已切换到第 ${picked._editorialRound||1} 稿（${picked._editorialAudit?.total_score??''} 分）`);
    }
   }
  });
 };

 if(railHost){
  const renderSig=JSON.stringify([candidate.ai_run_id||'',audit.source||'',audit.total_score,audit.grade,(audit.combined_checklist||[]).length,aiAuditingNow,canAdoptNow,rounds.length,audit.ai_powered?'1':'0',audit.executive_editor?.verdict||'']);
  const userEditingInside=railHost.contains(document.activeElement);
  if(!userEditingInside&&(railHost.dataset.renderSig!==renderSig||!railHost.querySelector('[data-editorial-scorecard]'))){
   railHost.dataset.renderSig=renderSig;
   railHost.innerHTML=cardHtml;
   wireCard(railHost);
  }
 }
 const outBox=document.querySelector('#aiOutput');
 if(outBox)outBox.classList.toggle('is-empty',!text);
 authorSyncCenterDraftStage({mode:'ready',candidate});
 if(typeof authorSyncRightReopenStatus==='function')authorSyncRightReopenStatus(decided?'idle':'audited',audit.total_score);
 if(theater){
  theater.hidden=true;
 }

 // 自动闭环运转：未过总编签发线时，由编辑部内部自动退回 AI 作者靶向重修（严格按 ai_run_id 去重防死循环）
 const maxAutoRounds=Math.max(0,Math.min(2,Number(authorStudioRoleRouting?.auto_revise_rounds??1)));
 const curRound=Math.max(1,Number(candidate._editorialRound||1));
 const waitServer=backendOnline&&(authorStudioRoleRouting?.ai_audit_enabled!==false)&&audit.source!=='server';
 const shouldAutoLoop=Boolean(
  backendOnline&&!decided&&!candidate._inspectionOnly&&!authorEditorialRewriting
  &&['continue','polish'].includes(candidate.task)
  &&!waitServer&&!aiAuditingNow
  &&maxAutoRounds>0&&curRound<=maxAutoRounds
  &&audit.recommend_rewrite
  &&candidate.ai_run_id&&authorLiveSessionRunIds.has(candidate.ai_run_id)&&!authorAutoRevisedRunIds.has(candidate.ai_run_id)
  &&!candidate.restored_read_only&&!candidate.materials_read_only
 );
 if(shouldAutoLoop){
  authorAutoRevisedRunIds.add(candidate.ai_run_id);
  const passLine=audit.pass_line||80;
  toast(`🏛 总编拦截第 ${curRound} 稿（${audit.total_score} 分未过 ${passLine} 分签发线）→ 自动打回 AI 作者重写第 ${curRound+1} 稿！`);
  setTimeout(()=>{
   if(view==='editor'&&aiDraft?.ai_run_id===candidate.ai_run_id&&!authorEditorialRewriting){
    void authorExecuteEditorialRewrite(candidate,{
     notes:audit.executive_editor?.mandate_prompt||audit.compiled_rewrite_prompt,
     audit,isAutoLoop:true,roundIndex:curRound+1
    });
   }
  },450);
 }
}

/* ========== Studio 极简顶栏菜单 + 可拖拽三栏工作台 + 统一右侧栏 + 五角色 AI 分工 ========== */
const AUTHOR_PANE_WIDTHS_KEY='moyu.studio.paneWidths';
const AUTHOR_RIGHT_COLLAPSED_KEY='moyu.workbench.rightCollapsed';
const AUTHOR_DEFAULT_PANE_WIDTHS={left:228,right:360,nav:222};
let authorRightPaneMode='chat';
let authorRightUserIntent=null;
const AUTHOR_WIDE_SUBPAGE_VIEWS=new Set(['settings','prompts','plot','world','blueprint','consistency','dashboard','story','memory']);
let authorPaneResizeGlobalsBound=false;
let authorTopbarChromeBound=false;
let authorStudioRoleRouting=null;
let authorRoleRoutingSeq=0;

function authorShowResizeHud(label){
 let hud=document.querySelector('#studioResizeHud');
 if(!hud){
  hud=document.createElement('div');
  hud.id='studioResizeHud';
  hud.className='studio-resize-hud';
  hud.setAttribute('aria-live','polite');
  document.body.append(hud);
 }
 hud.textContent=label;
 hud.hidden=false;
}
function authorHideResizeHud(){
 const hud=document.querySelector('#studioResizeHud');
 if(hud)hud.hidden=true;
}
function authorReadRightCollapsed(){
 try{return localStorage.getItem(AUTHOR_RIGHT_COLLAPSED_KEY)==='1'}catch{return false}
}
function authorShouldRightBeCollapsed(){
 if(authorIsHubMode())return false;
 if(authorRightUserIntent==='open')return false;
 if(authorRightUserIntent==='closed')return true;
 if(authorReadRightCollapsed())return true;
 const vw=window.innerWidth||document.documentElement.clientWidth||1280;
 const chatHasDraft=Boolean(document.querySelector('#agentChatInput')?.value?.trim());
 if(chatHasDraft)return false;
 if(view==='editor'&&vw<1040)return true;
 if(AUTHOR_WIDE_SUBPAGE_VIEWS.has(view)&&vw<1040)return true;
 return false;
}
function authorSyncRightReopenStatus(mode='idle',val=0){
 const reopen=document.querySelector('[data-right-pane-reopen]');
 if(!reopen)return;
 if(mode==='streaming'){
  reopen.textContent=val>0?`💡 灵感助手 · ✍️ ${val}字`:'💡 灵感助手 · ✍️ 创作中';
  reopen.classList.add('is-busy');
 }else if(mode==='audited'&&typeof val==='number'){
  reopen.textContent=`💡 灵感助手 · ${val}分待审`;
  reopen.classList.remove('is-busy');
 }else{
  reopen.textContent='💡 灵感助手';
  reopen.classList.remove('is-busy');
 }
}
function authorSetRightCollapsed(collapsed,{persist=true,userAction=false}={}){
 const flag=!!collapsed;
 if(userAction)authorRightUserIntent=flag?'closed':'open';
 if(persist){
  try{localStorage.setItem(AUTHOR_RIGHT_COLLAPSED_KEY,flag?'1':'0')}catch{}
 }
 const active=!authorIsHubMode()&&flag;
 document.body.classList.toggle('studio-right-collapsed',active);
 const btn=document.querySelector('[data-workbench-right-toggle]');
 if(btn){
  btn.setAttribute('aria-pressed',String(active));
  btn.textContent=active?'展开灵感助手':'收起灵感助手';
 }
 const reopen=document.querySelector('[data-right-pane-reopen]');
 if(reopen){
  reopen.hidden=!active||authorIsHubMode()||(view==='editor'&&(authorFocusModeActive||authorZenModeActive));
 }
}
function authorReadPaneWidths(){
 try{
  const parsed=JSON.parse(localStorage.getItem(AUTHOR_PANE_WIDTHS_KEY)||'null');
  const left=Number(parsed?.left);
  const right=Number(parsed?.right);
  const nav=Number(parsed?.nav);
  return {
   left:Number.isFinite(left)&&left>0?left:AUTHOR_DEFAULT_PANE_WIDTHS.left,
   right:Number.isFinite(right)&&right>0?right:AUTHOR_DEFAULT_PANE_WIDTHS.right,
   nav:Number.isFinite(nav)&&nav>0?nav:AUTHOR_DEFAULT_PANE_WIDTHS.nav
  };
 }catch{
  return {...AUTHOR_DEFAULT_PANE_WIDTHS};
 }
}
function authorClampPaneWidths(left,right,nav){
 const vw=Math.max(360,window.innerWidth||document.documentElement.clientWidth||1280);
 const minLeft=vw<960?136:150,maxLeft=Math.max(minLeft,Math.min(520,Math.floor(vw*0.42)));
 const minRight=vw<960?220:250,maxRight=Math.max(minRight,Math.min(720,Math.floor(vw*0.52)));
 const minNav=164,maxNav=Math.max(minNav,Math.min(360,Math.floor(vw*0.34)));
 const minCenter=vw<960?240:320;
 let l=Math.round(Math.max(minLeft,Math.min(maxLeft,Number(left)||AUTHOR_DEFAULT_PANE_WIDTHS.left)));
 let r=Math.round(Math.max(minRight,Math.min(maxRight,Number(right)||AUTHOR_DEFAULT_PANE_WIDTHS.right)));
 let n=Math.round(Math.max(minNav,Math.min(maxNav,Number(nav)||AUTHOR_DEFAULT_PANE_WIDTHS.nav)));
 if(view==='editor'){
  const leftVisible=!authorReadLibraryCollapsed()&&!authorFocusModeActive&&!authorZenModeActive;
  const rightVisible=!document.body.classList.contains('studio-right-collapsed')&&!authorFocusModeActive&&!authorZenModeActive;
  const used=(leftVisible?l:0)+(rightVisible?r:0);
  if(vw-used<minCenter){
   let excess=minCenter-(vw-used);
   if(rightVisible){
    const shrinkR=Math.min(excess,Math.max(0,r-minRight));
    r-=shrinkR;excess-=shrinkR;
   }
   if(excess>0&&leftVisible){
    const shrinkL=Math.min(excess,Math.max(0,l-minLeft));
    l-=shrinkL;
   }
  }
 }else if(!authorIsHubMode()){
  const rightVisible=!document.body.classList.contains('studio-right-collapsed');
  const used=rightVisible?r:0;
  if(vw-used<minCenter&&rightVisible){
   const excess=minCenter-(vw-used);
   r-=Math.min(excess,Math.max(0,r-minRight));
  }
 }
 return {left:l,right:r,nav:n};
}
function authorMeasureLivePaneWidths(){
 const stored=authorReadPaneWidths();
 const clamped=authorClampPaneWidths(stored.left,stored.right,stored.nav);
 const libEl=document.querySelector('.workbench-library');
 const rightEl=document.querySelector('#workbenchResults:not([hidden])')||document.querySelector('#agentChat');
 const navEl=document.querySelector('.sidebar');
 const liveLeft=libEl&&libEl.offsetParent!==null?Math.round(libEl.getBoundingClientRect().width):0;
 const liveRight=rightEl&&rightEl.offsetParent!==null?Math.round(rightEl.getBoundingClientRect().width):0;
 const liveNav=navEl&&navEl.offsetParent!==null?Math.round(navEl.getBoundingClientRect().width):0;
 return {
  left:liveLeft>=100?liveLeft:clamped.left,
  right:liveRight>=160?liveRight:clamped.right,
  nav:liveNav>=120?liveNav:clamped.nav
 };
}
function authorApplyPaneWidths(widths,persist=false){
 const stored=authorReadPaneWidths();
 const clamped=authorClampPaneWidths(widths?.left??stored.left,widths?.right??stored.right,widths?.nav??stored.nav);
 const root=document.documentElement;
 root.style.setProperty('--studio-left-pane-width',`${clamped.left}px`);
 root.style.setProperty('--studio-right-pane-width',`${clamped.right}px`);
 root.style.setProperty('--studio-nav-pane-width',`${clamped.nav}px`);
 const topbar=document.querySelector('.topbar');
 if(topbar&&topbar.offsetHeight>=48&&topbar.offsetHeight<=120){
  root.style.setProperty('--studio-topbar-height',`${topbar.offsetHeight}px`);
 }
 if(persist){
  try{localStorage.setItem(AUTHOR_PANE_WIDTHS_KEY,JSON.stringify(clamped))}catch{}
 }
 return clamped;
}
function authorSyncPaneWidthsToViewport(){
 authorApplyPaneWidths(authorReadPaneWidths(),false);
}
function authorSetRightPaneMode(mode,{uncollapse=true}={}){
 authorRightPaneMode=mode==='results'?'results':'chat';
 if(uncollapse)authorSetRightCollapsed(false,{persist:true,userAction:true});
 const isResults=view==='editor'&&authorRightPaneMode==='results';
 authorWorkbenchResultsOpen=isResults;
 const panel=document.querySelector('#workbenchResults');
 if(panel)panel.hidden=!isResults;
 document.body.classList.toggle('studio-right-results',isResults);
 document.querySelectorAll('[data-right-pane-tab]').forEach(btn=>{
  btn.setAttribute('aria-selected',String(btn.dataset.rightPaneTab===authorRightPaneMode));
 });
}
function authorSyncRightPaneAuditBadge(audit){
 document.querySelectorAll('[data-right-pane-tab="results"]').forEach(btn=>{
  const old=btn.querySelector('.studio-right-badge');
  if(old)old.remove();
  if(audit&&typeof audit.total_score==='number'){
   const badge=document.createElement('span');
   badge.className='studio-right-badge';
   badge.textContent=`${audit.total_score}分`;
   btn.append(badge);
  }
 });
}
function authorEnsureRightPaneChrome(){
 const sidebar=document.querySelector('.sidebar');
 if(sidebar&&!sidebar.querySelector('[data-pane-resizer="nav"]')){
  const navHandle=document.createElement('div');
  navHandle.className='studio-pane-resizer is-nav';
  navHandle.dataset.paneResizer='nav';
  navHandle.setAttribute('role','separator');
  navHandle.setAttribute('aria-orientation','vertical');
  navHandle.setAttribute('tabindex','0');
  navHandle.title='左右拖动调整左侧导航宽度（双击恢复默认）';
  navHandle.setAttribute('aria-label','调整左侧导航宽度');
  sidebar.append(navHandle);
 }
 const chatHost=document.querySelector('#agentChat');
 if(chatHost){
  if(!chatHost.querySelector('[data-pane-resizer="right"]')){
   const handle=document.createElement('div');
   handle.className='studio-pane-resizer is-right';
   handle.dataset.paneResizer='right';
   handle.setAttribute('role','separator');
   handle.setAttribute('aria-orientation','vertical');
   handle.setAttribute('tabindex','0');
   handle.title='左右拖动调整灵感助手宽度（双击恢复默认）';
   handle.setAttribute('aria-label','调整灵感助手宽度');
   chatHost.prepend(handle);
  }
  if(!chatHost.querySelector('[data-right-mode-bar]')){
   const bar=document.createElement('div');
   bar.className='studio-right-mode-bar';
   bar.dataset.rightModeBar='';
   bar.innerHTML=`<div class="studio-right-mode-tabs" role="tablist" aria-label="灵感助手视图">
    <button type="button" role="tab" class="studio-right-mode-tab" data-right-pane-tab="chat" aria-selected="true">💬 灵感对话</button>
    <button type="button" role="tab" class="studio-right-mode-tab" data-right-pane-tab="results" aria-selected="false">🏛 AI 编辑部</button>
   </div>
   <button type="button" class="studio-right-collapse-btn" data-right-pane-collapse title="收起灵感助手，扩大正文区" aria-label="收起灵感助手">⇥</button>`;
   const resizer=chatHost.querySelector('[data-pane-resizer="right"]');
   if(resizer)resizer.after(bar);
   else chatHost.prepend(bar);
  }
  let aiDock=chatHost.querySelector('#studioRightAiDock');
  if(!aiDock){
   aiDock=document.createElement('div');
   aiDock.id='studioRightAiDock';
   aiDock.className='studio-right-ai-dock';
   aiDock.innerHTML=`<div id="studioAutopilotBar" class="studio-autopilot-bar" aria-live="polite"></div>`;
   const modeBar=chatHost.querySelector('[data-right-mode-bar]');
   if(modeBar)modeBar.after(aiDock);
   else chatHost.prepend(aiDock);
  }
  if(view!=='editor'){
   const floatSel=document.querySelector('#studioSelectionMenu');
   if(floatSel)floatSel.hidden=true;
  }
  aiDock.hidden=view!=='editor'||!chapter();
  const headActions=chatHost.querySelector('.agent-chat-head-actions');
  if(headActions&&!headActions.querySelector('[data-right-pane-collapse]')){
   const colBtn=document.createElement('button');
   colBtn.type='button';
   colBtn.className='agent-chat-icon studio-chat-head-collapse';
   colBtn.dataset.rightPaneCollapse='';
   colBtn.title='收起灵感助手侧栏';
   colBtn.setAttribute('aria-label','收起灵感助手侧栏');
   colBtn.textContent='⇥';
   headActions.append(colBtn);
  }
 }
 const workspace=document.querySelector('.workspace');
 if(workspace&&!workspace.querySelector('[data-right-pane-reopen]')){
  const reopen=document.createElement('button');
  reopen.type='button';
  reopen.className='studio-right-reopen-pill';
  reopen.dataset.rightPaneReopen='';
  reopen.title='展开灵感助手侧栏';
  reopen.setAttribute('aria-label','展开灵感助手侧栏');
  reopen.textContent='💡 灵感助手';
  reopen.hidden=true;
  workspace.append(reopen);
 }
 if(workspace&&!workspace.querySelector('[data-left-pane-reopen]')){
  const leftReopen=document.createElement('button');
  leftReopen.type='button';
  leftReopen.className='studio-left-reopen-pill';
  leftReopen.dataset.leftPaneReopen='';
  leftReopen.title='展开章节目录栏';
  leftReopen.setAttribute('aria-label','展开章节目录栏');
  leftReopen.textContent='📑 目录';
  leftReopen.hidden=true;
  workspace.append(leftReopen);
 }
 document.querySelectorAll('[data-right-pane-tab]').forEach(btn=>{
  btn.onclick=()=>{
   if(btn.dataset.rightPaneTab==='results'){
    authorRevealWorkbenchSection(authorWorkbenchResultsSection||'workbenchCandidateSection');
   }else{
    authorSetRightPaneMode('chat',{uncollapse:true});
   }
  };
 });
 document.querySelectorAll('[data-right-pane-collapse]').forEach(btn=>{
  btn.onclick=()=>{
   authorSetRightCollapsed(true,{persist:true,userAction:true});
   authorSyncPaneWidthsToViewport();
  };
 });
 document.querySelectorAll('[data-right-pane-reopen]').forEach(btn=>{
  btn.onclick=()=>{
   authorSetRightCollapsed(false,{persist:true,userAction:true});
   authorSyncPaneWidthsToViewport();
  };
 });
 document.querySelectorAll('[data-left-pane-reopen]').forEach(btn=>{
  btn.onclick=()=>{
   try{localStorage.setItem(AUTHOR_LIBRARY_COLLAPSED_KEY,'0')}catch{}
   authorSyncLibraryCollapsed(false);
   authorSyncPaneWidthsToViewport();
  };
 });
 if(view==='editor'){
  authorSetRightPaneMode(authorWorkbenchResultsOpen?'results':'chat',{uncollapse:false});
  authorSyncLibraryCollapsed(authorReadLibraryCollapsed());
 }
 authorSetRightCollapsed(authorShouldRightBeCollapsed(),{persist:false,userAction:false});
 if(aiDraft?._editorialAudit)authorSyncRightPaneAuditBadge(aiDraft._editorialAudit);
}
function authorBindPaneResizers(){
 document.querySelectorAll('[data-pane-resizer]').forEach(handle=>{
  if(handle.dataset.resizerBound==='1')return;
  handle.dataset.resizerBound='1';
  const side=handle.dataset.paneResizer;
  handle.addEventListener('dblclick',()=>{
   if(side==='sheet-left'||side==='sheet-right'){
    const nextW=authorEditorPreferences.content_width>=1400?920:1600;
    authorEditorPreferences=authorNormalizeEditorPreferences({...authorEditorPreferences,content_width:nextW});
    authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
    authorSaveEditorPreferences();
    toast(nextW>=1400?'写作区已切换为铺满宽屏（1600px）':'写作区已切换为标准舒适宽度（920px）');
    return;
   }
   const cur=authorReadPaneWidths();
   const next=side==='left'?{...cur,left:AUTHOR_DEFAULT_PANE_WIDTHS.left}:
    side==='nav'?{...cur,nav:AUTHOR_DEFAULT_PANE_WIDTHS.nav}:
    {...cur,right:AUTHOR_DEFAULT_PANE_WIDTHS.right};
   authorApplyPaneWidths(next,true);
   toast(side==='left'?'左侧目录栏已恢复默认宽度':side==='nav'?'左侧导航栏已恢复默认宽度':'右侧灵感助手栏已恢复默认宽度');
  });
  handle.addEventListener('keydown',event=>{
   if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
   event.preventDefault();
   const step=event.shiftKey?40:20;
   const delta=event.key==='ArrowRight'?step:-step;
   if(side==='sheet-left'||side==='sheet-right'){
    const sign=side==='sheet-right'?1:-1;
    const nextW=authorEditorPreferences.content_width+delta*sign;
    authorEditorPreferences=authorNormalizeEditorPreferences({...authorEditorPreferences,content_width:nextW});
    authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
    authorSaveEditorPreferences();
    return;
   }
   const cur=authorMeasureLivePaneWidths();
   const next=side==='left'?{...cur,left:cur.left+delta}:
    side==='nav'?{...cur,nav:cur.nav+delta}:
    {...cur,right:cur.right-delta};
   authorApplyPaneWidths(next,true);
  });
  handle.addEventListener('pointerdown',event=>{
   if(event.button!==0&&event.pointerType==='mouse')return;
   event.preventDefault();
   const startX=event.clientX;
   const isSheet=side==='sheet-left'||side==='sheet-right';
   const sheetEl=isSheet?document.querySelector('[data-manuscript-sheet]'):null;
   const startSheetW=sheetEl?Math.round(sheetEl.getBoundingClientRect().width):authorEditorPreferences.content_width;
   const startWidths=authorMeasureLivePaneWidths();
   let latest=startWidths;
   let latestSheetW=startSheetW;
   let snapCollapseSide='';
   handle.classList.add('is-dragging');
   document.body.classList.add('is-resizing-panes');
   try{handle.setPointerCapture(event.pointerId)}catch{}
   const onMove=ev=>{
    const dx=ev.clientX-startX;
    if(isSheet){
     const sign=side==='sheet-right'?1:-1;
     const rawW=startSheetW+dx*2*sign;
     const [minW,maxW]=authorEditorPreferenceLimits.content_width;
     latestSheetW=Math.round(Math.max(minW,Math.min(maxW,rawW)));
     authorEditorPreferences=authorNormalizeEditorPreferences({...authorEditorPreferences,content_width:latestSheetW});
     if(dx*sign>0)authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:false});
     authorApplyEditorPreferences();
     authorShowResizeHud(`写作区宽度：${authorEditorPreferences.content_width} px`);
     return;
    }
    snapCollapseSide='';
    if(side==='left'&&startWidths.left+dx<96){
     snapCollapseSide='left';
     authorShowResizeHud('松手自动收起目录栏');
     return;
    }
    if(side==='right'&&startWidths.right-dx<165){
     snapCollapseSide='right';
     authorShowResizeHud('松手自动收起灵感助手');
     return;
    }
    const target=side==='left'
     ?{left:startWidths.left+dx,right:startWidths.right,nav:startWidths.nav}
     :side==='nav'
     ?{left:startWidths.left,right:startWidths.right,nav:startWidths.nav+dx}
     :{left:startWidths.left,right:startWidths.right-dx,nav:startWidths.nav};
    latest=authorApplyPaneWidths(target,false);
    authorShowResizeHud(side==='left'?`目录栏：${latest.left} px`:side==='nav'?`左侧导航：${latest.nav} px`:`灵感助手：${latest.right} px`);
   };
   const onEnd=ev=>{
    handle.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing-panes');
    authorHideResizeHud();
    try{handle.releasePointerCapture(ev.pointerId)}catch{}
    window.removeEventListener('pointermove',onMove);
    window.removeEventListener('pointerup',onEnd);
    window.removeEventListener('pointercancel',onEnd);
    if(isSheet){
     authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
     authorSaveEditorPreferences();
    }else if(snapCollapseSide==='left'){
     try{localStorage.setItem(AUTHOR_LIBRARY_COLLAPSED_KEY,'1')}catch{}
     authorSyncLibraryCollapsed(true);
     authorSyncPaneWidthsToViewport();
     toast('已收起目录栏，点击左边缘「📑 目录」可随时展开');
    }else if(snapCollapseSide==='right'){
     authorSetRightCollapsed(true,{persist:true,userAction:true});
     authorSyncPaneWidthsToViewport();
     toast('已收起右侧栏，点击右边缘「💡 灵感助手」可随时展开');
    }else{
     authorApplyPaneWidths(latest,true);
    }
   };
   window.addEventListener('pointermove',onMove);
   window.addEventListener('pointerup',onEnd);
   window.addEventListener('pointercancel',onEnd);
  });
 });
 if(!authorPaneResizeGlobalsBound){
  authorPaneResizeGlobalsBound=true;
  window.addEventListener('resize',()=>{
   if(!authorIsHubMode()){
    authorSetRightCollapsed(authorShouldRightBeCollapsed(),{persist:false,userAction:false});
    authorSyncPaneWidthsToViewport();
   }
  });
 }
}
function authorWrapAgentChatSwitch(){
 const chat=globalThis.MoyuAgentChat;
 if(!chat||chat.__studioPaneWrapped)return;
 chat.__studioPaneWrapped=true;
 if(typeof chat.sync==='function'){
  const origSync=chat.sync;
  chat.sync=function(...args){
   const res=origSync.apply(this,args);
   if(!authorIsHubMode()){
    authorEnsureRightPaneChrome();
    authorBindPaneResizers();
    const chatBranch=document.querySelector('#agentChatBranch');
    if(chatBranch&&/^branch_[a-f0-9-]{8,}$/i.test(chatBranch.textContent.trim())){
     chatBranch.title=`当前分支：${chatBranch.textContent.trim()}`;
     chatBranch.textContent='分支草稿';
    }
   }
   return res;
  };
 }
 if(typeof chat.fillDraft==='function'){
  const origFill=chat.fillDraft;
  chat.fillDraft=function(...args){
   if(view==='editor')authorSetRightPaneMode('chat',{uncollapse:true});
   else authorSetRightCollapsed(false);
   return origFill.apply(this,args);
  };
 }
 if(typeof chat.quoteSelection==='function'){
  const origQuote=chat.quoteSelection;
  chat.quoteSelection=function(...args){
   if(view==='editor')authorSetRightPaneMode('chat',{uncollapse:true});
   else authorSetRightCollapsed(false);
   return origQuote.apply(this,args);
  };
 }
}

function authorCloseTopbarMenus(){
 [['#topModulesBtn','#topModulesMenu'],['#topExportMenuBtn','#topExportMenu']].forEach(([btnSel,menuSel])=>{
  const btn=document.querySelector(btnSel),menu=document.querySelector(menuSel);
  if(menu)menu.hidden=true;
  if(btn)btn.setAttribute('aria-expanded','false');
 });
}
function authorSyncTopbarState(){
 const pill=document.querySelector('#topBookTitlePill');
 if(pill){
  const title=String(state?.project?.title||'未命名长篇').trim()||'未命名长篇';
  pill.textContent=`《${title}》`;
  pill.title=`当前作品：${title}`;
 }
 const writeBtn=document.querySelector('#topWriteBtn');
 if(writeBtn)writeBtn.classList.toggle('is-active',view==='editor');
 const modelBtn=document.querySelector('#topModelBtn');
 if(modelBtn)modelBtn.classList.toggle('is-active',view==='settings'&&!authorIsHubConnectionsMode());
 const moduleViews=new Set(['world','memory','blueprint','plot','story','search','assistant','consistency','prompts','inbox','tasks','backups','references','dashboard']);
 const modBtn=document.querySelector('#topModulesBtn');
 if(modBtn)modBtn.classList.toggle('is-active',moduleViews.has(view));
 document.querySelectorAll('#topModulesMenu [data-top-view]').forEach(item=>{
  item.classList.toggle('is-active',item.dataset.topView===view);
 });
 if(typeof authorRefreshTopChainBadge==='function')void authorRefreshTopChainBadge();
}
function authorInitTopbarChrome(){
 if(authorTopbarChromeBound)return;
 authorTopbarChromeBound=true;
 document.querySelector('#topChainMemoryBtn')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  if(typeof authorOpenChainMemoryModal==='function')authorOpenChainMemoryModal();
 });
 document.querySelector('#topBookTitlePill')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  authorOpenProjectProfileModal(requestedProject);
 });
 document.querySelector('#topBackHubBtn')?.addEventListener('click',async()=>{
  authorCloseTopbarMenus();
  if(!await authorCanLeaveCurrentView('library'))return;
  authorExitToProjectHub();
 });
 document.querySelector('#topWriteBtn')?.addEventListener('click',async()=>{
  authorCloseTopbarMenus();
  if(!await authorCanLeaveCurrentView('editor'))return;
  authorMarkProjectEntered(requestedProject);
  view='editor';render();
 });
 document.querySelector('#topModelBtn')?.addEventListener('click',async()=>{
  authorCloseTopbarMenus();
  if(!await authorCanLeaveCurrentView('settings'))return;
  authorOpenWorkspaceSettings();
 });
 const wireDropdown=(btnId,menuId)=>{
  const btn=document.querySelector(btnId),menu=document.querySelector(menuId);
  if(!btn||!menu)return;
  btn.addEventListener('click',event=>{
   event.stopPropagation();
   const willOpen=menu.hidden;
   authorCloseTopbarMenus();
   menu.hidden=!willOpen;
   btn.setAttribute('aria-expanded',String(willOpen));
  });
 };
 wireDropdown('#topModulesBtn','#topModulesMenu');
 wireDropdown('#topExportMenuBtn','#topExportMenu');
 document.querySelectorAll('#topModulesMenu [data-top-view]').forEach(btn=>{
  btn.addEventListener('click',async()=>{
   authorCloseTopbarMenus();
   const target=btn.dataset.topView;
   if(!await authorCanLeaveCurrentView(target))return;
   if(target==='settings'){authorOpenWorkspaceSettings();return}
   authorMarkProjectEntered(requestedProject);
   view=target;render();
  });
 });
 document.addEventListener('click',async event=>{
  const backEd=event.target?.closest?.('[data-subpage-back-editor]');
  if(backEd){
   if(!await authorCanLeaveCurrentView('editor'))return;
   authorMarkProjectEntered(requestedProject);
   view='editor';render();
   return;
  }
  const subBtn=event.target?.closest?.('[data-subpage-view]');
  if(subBtn){
   const target=subBtn.dataset.subpageView;
   if(!target||target===view)return;
   if(!await authorCanLeaveCurrentView(target))return;
   if(target==='settings'){authorOpenWorkspaceSettings();return}
   authorMarkProjectEntered(requestedProject);
   view=target;render();
   return;
  }
  const morePanelBtn=event.target?.closest?.('.studio-toolbar-more-panel button');
  if(morePanelBtn){
   const det=morePanelBtn.closest('details.studio-toolbar-more');
   if(det)setTimeout(()=>{det.open=false},0);
  }
  if(event.target?.closest?.('[data-open-chapter-digest]')){
   if(typeof authorOpenWorldLedgerDigestModal==='function')authorOpenWorldLedgerDigestModal({chapterId:chapter()?.id||''});
   return;
  }
  if(event.target?.closest?.('[data-open-chain-memory]')&&!event.target?.closest?.('#topChainMemoryBtn')){
   if(typeof authorOpenChainMemoryModal==='function')authorOpenChainMemoryModal();
   return;
  }
 });
 document.addEventListener('pointerdown',event=>{
  document.querySelectorAll('details.studio-toolbar-more[open]').forEach(det=>{
   if(!det.contains(event.target))det.open=false;
  });
 });
 document.addEventListener('click',event=>{
  if(event.target?.closest?.('[data-chat-settings],[data-chat-configure]')){
   authorMarkProjectEntered(requestedProject);
  }
 },true);
 document.querySelector('#topModulesMenu [data-top-project-profile]')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  authorOpenProjectProfileModal(requestedProject);
 });
 document.querySelector('#topExportMenu')?.addEventListener('click',event=>{
  if(event.target.closest('button'))setTimeout(authorCloseTopbarMenus,0);
 });
 document.addEventListener('pointerdown',event=>{
  if(!event.target.closest('.studio-top-dropdown'))authorCloseTopbarMenus();
 });
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape')authorCloseTopbarMenus();
 });
}

async function authorMountRoleRoutingCard(host){
 if(!host||authorIsHubConnectionsMode()||location.protocol==='file:')return;
 const seq=++authorRoleRoutingSeq;
 const owner=requestedProject,branch=state.branch_id||'main';
 const alive=()=>seq===authorRoleRoutingSeq&&host.isConnected&&view==='settings'&&!authorIsHubConnectionsMode()&&requestedProject===owner;
 host.innerHTML='<section class="studio-role-routing-card"><p class="studio-role-routing-status" role="status">正在读取编辑部与灵感助手 AI 模型分工…</p></section>';
 try{
  const headers={'X-Moyu-Project':owner,'X-Moyu-Branch':branch};
  const [rrData,agentData]=await Promise.all([
   authorJSON('/api/studio/role-routing',{headers}),
   authorJSON('/api/agent-chat/settings',{headers}).catch(()=>null)
  ]);
  if(!alive())return;
  const routing=rrData?.role_routing||{};
  authorStudioRoleRouting=routing;
  const conns=(Array.isArray(rrData?.connections)?rrData.connections:[]).filter(c=>c&&c.verified===true);
  const defaultModel=String(rrData?.default_model||authorSettings?.model||'未设置默认模型');
  const agentSettings=agentData?.settings||agentData||{};
  const agentMode=agentSettings.mode||'inherit';
  const agentSelectedVal=agentMode==='library'
   ?String(agentSettings.connection_id||'')
   :agentMode==='independent'?'__independent__':'';

  const makeOptions=(selectedVal,{allowIndependent=false}={})=>{
   const opts=[`<option value="">沿用默认写作模型（${esc(defaultModel)}）</option>`];
   if(allowIndependent&&selectedVal==='__independent__'){
    opts.push(`<option value="__independent__" selected>独立自定义连接（${esc(agentSettings.model||'见下方灵感助手详细设置')}）</option>`);
   }
   for(const c of conns){
    const label=c.name&&c.name!==c.model?`${c.name} · ${c.model}`:c.model;
    opts.push(`<option value="${esc(c.id)}" ${selectedVal===c.id?'selected':''}>${esc(label)}</option>`);
   }
   return opts.join('');
  };

  const roles=[
   {key:'writer_connection_id',id:'studioRoleWriter',title:'✍️ AI 作者（执笔与返修）',desc:'负责章节续写、划词润色与落实《总编返修施工单》，建议选文笔最强的大模型。',val:routing.writer_connection_id||'',savage:false},
   {key:'junior_editor_connection_id',id:'studioRoleJunior',title:'👩‍💻 毒舌编辑（设定/逻辑/去AI味）',desc:'专抓设定穿帮、跨章断片、AI 塑料套话与选区越界（推荐快模型）。',val:routing.junior_editor_connection_id||'',savage:true},
   {key:'chief_editor_connection_id',id:'studioRoleChief',title:'👨‍⚖️ 商业主编（节奏爽点与打分）',desc:'按黄金三章与商业连载标尺六维严苛打分（推荐强推理模型）。',val:routing.chief_editor_connection_id||'',savage:true},
   {key:'executive_editor_connection_id',id:'studioRoleExecutive',title:'🏛 终审总编（拍板与返修军令）',desc:'综合双审意见，定夺签发或强制退回并开具靶向施工单。',val:routing.executive_editor_connection_id||'',savage:true},
   {key:'editor_connection_id',id:'studioRoleEditor',title:'📋 策划编辑（大纲与商业立项）',desc:'负责分卷规划、开书内投三方案与伏笔架构拆解。',val:routing.editor_connection_id||'',savage:false}
  ];

  const aiAuditOn=routing.ai_audit_enabled!==false;
  const harshness=routing.harshness==='strict'?'strict':'savage';
  const autoRounds=Math.max(0,Math.min(2,Number(routing.auto_revise_rounds??1)));
  const passScore=Math.max(60,Math.min(95,Number(routing.pass_score??80)));
  const dedicatedCount=roles.filter(r=>Boolean(r.val)).length;
  host.innerHTML=`<details class="studio-settings-drawer"><summary><span>🏛 进阶：AI 编辑部五工位独立模型分工与签发制度</span><small>${dedicatedCount?`已自定义 ${dedicatedCount} 个席位`:'全部沿用主写作模型'} · 签发线 ${passScore} 分 · 自动返修 ${autoRounds} 轮</small></summary>
  <section class="studio-role-routing-card" id="studioRoleRoutingCard" aria-labelledby="studioRoleRoutingTitle">
   <div class="studio-role-routing-head">
    <div>
     <h3 id="studioRoleRoutingTitle">🏛 AI 编辑部 · 五工位模型分工与签发制度</h3>
     <p>支持为 AI 作者、毒舌编辑、商业主编、终审总编、策划编辑分别指定不同模型（灵感对话助手请在下方「灵感助手」卡片配置）。</p>
    </div>
    <span class="studio-role-routing-badge">已验证模型：${conns.length} 个</span>
   </div>
   ${conns.length?'':'<p class="studio-role-routing-status">提示：先在上方「模型配置」测试并保存至少 1 个模型连接，即可在此自由分工。</p>'}
   <div class="studio-role-routing-grid">
    ${roles.map(r=>`<div class="studio-role-slot ${r.savage?'is-savage':''}">
     <div class="studio-role-slot-top"><strong>${r.title}</strong><span class="studio-role-slot-tag ${r.val?'is-dedicated':''}">${r.val?'专用模型':'跟随默认'}</span></div>
     <p>${r.desc}</p>
     <select id="${r.id}" data-role-routing-select="${r.key}" aria-label="${esc(r.title)}">${makeOptions(r.val)}</select>
    </div>`).join('')}
   </div>
   <div class="studio-role-routing-controls">
    <div class="studio-role-routing-options">
     <label><input type="checkbox" id="studioRoleAiAuditToggle" ${aiAuditOn?'checked':''}><span>完稿后自动调用【编辑 + 主编 + 总编】AI 真审</span></label>
     <label><span>审稿辛辣度</span><select id="studioRoleHarshness" aria-label="审稿辛辣度">
      <option value="savage" ${harshness==='savage'?'selected':''}>🌶️ 毒舌严苛</option>
      <option value="strict" ${harshness==='strict'?'selected':''}>⚖️ 严肃专业</option>
     </select></label>
     <label><span>总编签发线</span><select id="studioRolePassScore" aria-label="总编签发及格线">
      ${[70,75,80,85,90].map(s=>`<option value="${s}" ${passScore===s?'selected':''}>${s} 分及格</option>`).join('')}
     </select></label>
     <label><span>未过线自动返修</span><select id="studioRoleAutoRevise" aria-label="未过线自动打回重修轮数">
      <option value="0" ${autoRounds===0?'selected':''}>关闭</option>
      <option value="1" ${autoRounds===1?'selected':''}>自动 1 轮（推荐）</option>
      <option value="2" ${autoRounds===2?'selected':''}>自动 2 轮</option>
     </select></label>
    </div>
    <div class="studio-role-routing-actions">
     <p id="studioRoleRoutingStatus" class="studio-role-routing-status" role="status"></p>
     <button type="button" class="primary-btn" id="studioRoleRoutingSave">💾 保存分工</button>
    </div>
   </div>
  </section></details>`;

  host.querySelectorAll('[data-role-routing-select]').forEach(sel=>{
   sel.addEventListener('change',()=>{
    const tag=sel.closest('.studio-role-slot')?.querySelector('.studio-role-slot-tag');
    if(tag){
     const dedicated=Boolean(sel.value);
     tag.classList.toggle('is-dedicated',dedicated);
     tag.textContent=dedicated?'专用模型':'跟随默认';
    }
   });
  });

  const saveBtn=host.querySelector('#studioRoleRoutingSave');
  const statusEl=host.querySelector('#studioRoleRoutingStatus');
  saveBtn?.addEventListener('click',async()=>{
   if(!alive())return;
   saveBtn.disabled=true;
   if(statusEl){statusEl.className='studio-role-routing-status';statusEl.textContent='正在保存 AI 编辑部分工与签发制度…'}
   try{
    const payload={
     writer_connection_id:host.querySelector('#studioRoleWriter')?.value||'',
     editor_connection_id:host.querySelector('#studioRoleEditor')?.value||'',
     junior_editor_connection_id:host.querySelector('#studioRoleJunior')?.value||'',
     chief_editor_connection_id:host.querySelector('#studioRoleChief')?.value||'',
     executive_editor_connection_id:host.querySelector('#studioRoleExecutive')?.value||'',
     ai_audit_enabled:Boolean(host.querySelector('#studioRoleAiAuditToggle')?.checked),
     harshness:host.querySelector('#studioRoleHarshness')?.value==='strict'?'strict':'savage',
     pass_score:Number(host.querySelector('#studioRolePassScore')?.value||80),
     auto_revise_rounds:Number(host.querySelector('#studioRoleAutoRevise')?.value??1)
    };
    const saved=await authorJSON('/api/studio/role-routing',{
     method:'POST',headers,body:JSON.stringify(payload)
    });
    if(!alive())return;
    authorStudioRoleRouting=saved.role_routing||payload;
    const inspVal=host.querySelector('#studioRoleInspiration')?.value??'';
    if(inspVal!=='__independent__'&&inspVal!==agentSelectedVal){
     const agentBody=inspVal?{mode:'library',connection_id:inspVal}:{mode:'inherit'};
     await authorJSON('/api/agent-chat/settings',{
      method:'POST',headers,body:JSON.stringify(agentBody)
     });
     window.dispatchEvent(new CustomEvent('moyu:agent-settings-changed'));
     globalThis.MoyuAgentSettings?.refresh?.(document.querySelector('#agentSettingsHost'));
    }
    if(authorSettings&&saved.task_connections){
     authorSettings.task_connections=saved.task_connections;
     document.querySelectorAll('#modelSettings [data-task-model]').forEach(sel=>{
      const tk=sel.dataset.taskModel;
      if(tk&&Object.prototype.hasOwnProperty.call(saved.task_connections,tk)){
       sel.value=saved.task_connections[tk]||'';
      }
     });
    }
    if(statusEl){
     statusEl.className='studio-role-routing-status is-ok';
     statusEl.textContent=`已保存！AI 作者、编辑、主编、总编分工已生效（签发线 ${payload.pass_score} 分，自动返修 ${payload.auto_revise_rounds} 轮）。`;
    }
    toast('已保存 AI 编辑部六工位分工与签发制度');
   }catch(error){
    if(alive()&&statusEl){
     statusEl.className='studio-role-routing-status is-err';
     statusEl.textContent=error.message||'保存失败，请检查模型连接状态';
    }
   }finally{
    if(saveBtn.isConnected)saveBtn.disabled=false;
   }
  });
 }catch(error){
  if(alive()){
   const rawMsg=String(error?.message||'连接异常');
   const friendly=/404|not found/i.test(rawMsg)
    ?'当前端口运行的是旧版后台服务，暂未包含五角色模型分工接口；请确认访问最新本地端口或重启本机服务后刷新。'
    :`团队模型分工暂未读取：${rawMsg}`;
   host.innerHTML=`<section class="studio-role-routing-card"><p class="studio-role-routing-status is-err" role="alert">${esc(friendly)}</p></section>`;
  }
 }
}

let authorLastRenderedView=null;
const authorOriginalRender=render;
render=function(){
 authorDestroyStoryGraph();
 const sameNonEditorView=authorLastRenderedView===view&&view!=='editor';
 const mainEl=document.querySelector('#main');
 const prevMainScroll=sameNonEditorView&&mainEl?mainEl.scrollTop:0;
 const prevWinScroll=sameNonEditorView?(window.scrollY||document.documentElement.scrollTop||0):0;
 authorRememberEditorPosition();
 authorSettingsDispose?.();
 const library=document.querySelector('.workbench-library');
 const libraryScroll=library?.dataset.projectId===requestedProject&&library.dataset.branchId===(state.branch_id||'main')?library.scrollTop:0;
 document.querySelectorAll('[data-author-chapter-report]').forEach(dialog=>dialog.remove());
 clearTimeout(authorAgentTimer);authorAgentSequence++;
 authorWorkbenchContextSequence++;
 if(view==='library'&&location.protocol!=='file:'){
  authorHubActive=true;
  authorHubReturnSettings=false;
  try{sessionStorage.removeItem(AUTHOR_HUB_SESSION_KEY)}catch{}
 }
 if(view!=='library'&&!(view==='settings'&&authorHubReturnSettings)){
  authorHubActive=false;
  authorHubReturnSettings=false;
 }
 const inHubConn=authorIsHubConnectionsMode();
 const inHub=authorIsHubMode();
 document.body.classList.toggle('is-project-hub',inHub);
 document.body.classList.toggle('is-hub-connections',inHubConn);
 const hubModelBtn=document.querySelector('#hubGlobalSettingsBtn');
 if(hubModelBtn){
  hubModelBtn.textContent=inHubConn?'← 返回项目大厅':'⚙️ 模型连接';
  hubModelBtn.title=inHubConn?'返回一级项目启动大厅':'配置全局大模型 API 连接';
 }
 document.body.classList.toggle('is-writing-workbench',view==='editor');
 if(view!=='editor'){authorFocusModeActive=false;authorZenModeActive=false}
 document.body.classList.toggle('workbench-focus',view==='editor'&&(authorFocusModeActive||authorZenModeActive));
 document.body.classList.toggle('studio-zen-mode',view==='editor'&&authorZenModeActive);
 document.body.classList.toggle('workbench-library-collapsed',view==='editor'&&authorReadLibraryCollapsed());
 authorOriginalRender();authorBind();
 if(view==='library'){
  authorRenderProjects();
  const hubSearch=document.querySelector('#hubProjectSearch');
  if(hubSearch){
   hubSearch.addEventListener('input',()=>{authorLibrarySearch=hubSearch.value;authorRenderProjects()});
  }
  document.querySelectorAll('[data-hub-restore-backup]').forEach(btn=>btn.onclick=()=>document.querySelector('#backupFileInput')?.click());
 }
 if(view==='settings'){
  document.querySelectorAll('[data-hub-return]').forEach(btn=>btn.onclick=()=>authorExitToProjectHub());
  document.querySelectorAll('[data-hub-open-full-settings]').forEach(btn=>btn.onclick=()=>authorOpenWorkspaceSettings());
  if(typeof authorRenderAppUpdateCard==='function')void authorRenderAppUpdateCard({refresh:true});
 }
 if(view==='dashboard')authorBindDashboardView();
 if(view==='plot')authorBindPlotKanban();
 if(view==='world')authorBindWorldView();
 if(view==='references')document.querySelector('[data-studio-batch-extract]')?.addEventListener('click',()=>authorOpenBatchExtractModal());
 if(view==='search')authorEnhanceSearchView();
 if(view==='tasks')authorMountQuotaCard(document.querySelector('#studioTasksQuotaHost'),{withThinkingPreset:false});
 if(view==='story'){authorEnhanceStoryAnalytics();authorEnhanceStoryGraph()}
 if(view==='editor'){
  authorRestoreChapterNavigation(libraryScroll);authorRestoreEditorPosition();
 }else{
  document.body.classList.remove('studio-right-results');
 }
 if(!inHub){
  authorEnsureSubpageNav();
  authorEnsureRightPaneChrome();authorBindPaneResizers();authorSyncPaneWidthsToViewport();
  if(view==='editor'&&typeof authorRefreshAutopilotBar==='function')authorRefreshAutopilotBar();
 }else{
  document.body.classList.remove('studio-right-results','studio-right-collapsed');
 }
 authorSyncTopbarState();
 authorWrapAgentChatSwitch();
 if(view==='editor')authorLoadEditorBlueprint();
 if(['library','blueprint','settings','backups','references'].includes(view))authorLoadPage();
 globalThis.MoyuAgentChat?.sync();
 if(sameNonEditorView){
  if(mainEl&&prevMainScroll>0)mainEl.scrollTop=prevMainScroll;
  if(prevWinScroll>0)window.scrollTo(0,prevWinScroll);
 }
 authorLastRenderedView=view;
};
authorInitTopbarChrome();
window.addEventListener('moyu:main-settings-changed',()=>{
 if(view==='settings'&&!authorIsHubConnectionsMode()){
  authorMountRoleRoutingCard(document.querySelector('#studioRoleRoutingHost'));
 }
});
document.querySelector('#editProjectBtn').onclick=()=>authorOpenProjectProfileModal(requestedProject);
document.querySelector('#hubImportBookBtn')?.addEventListener('click',()=>{
 actions.importBook?.();
});
document.querySelector('#hubGlobalSettingsBtn')?.addEventListener('click',()=>{
 if(authorIsHubConnectionsMode())authorExitToProjectHub();
 else authorOpenHubConnections();
});
document.querySelector('#hubRestoreBackupBtn')?.addEventListener('click',()=>{
 document.querySelector('#backupFileInput')?.click();
});
document.querySelectorAll('.nav-item').forEach(button=>button.onclick=async()=>{
 const target=button.dataset.view;
 if(!await authorCanLeaveCurrentView(target))return;
 if(target==='library'){authorExitToProjectHub();return}
 if(target==='settings'){authorOpenWorkspaceSettings();return}
 authorMarkProjectEntered(requestedProject);
 view=target;render();
});
document.querySelectorAll('.nav-item').forEach(button=>{button.title=button.textContent.trim();button.setAttribute('aria-label',button.textContent.trim())});
authorInitCollapsibleNavGroups();
if(location.protocol!=='file:'&&!authorReadEnteredProject()){
 authorHubActive=true;
 view='library';
}else{
 authorHubActive=false;
}
render();
const authorPostScriptsReady=()=>{
 authorWrapAgentChatSwitch();
 if(!authorIsHubMode()){
  authorEnsureRightPaneChrome();
  authorBindPaneResizers();
  authorSyncPaneWidthsToViewport();
 }
};
if(document.readyState==='loading')window.addEventListener('DOMContentLoaded',authorPostScriptsReady,{once:true});
setTimeout(authorPostScriptsReady,0);
scheduleQueue(0);
setTimeout(()=>{if(backendOnline&&typeof loadAIStatus==='function')loadAIStatus().then(()=>{if(view==='library')authorRenderProjects()}).catch(()=>{});if(backendOnline&&view==='dashboard')authorRefreshHubProfile(requestedProject)},350);
if(typeof MutationObserver==='function'&&document.body){
 const authorContextModalObserver=new MutationObserver(records=>{
  for(const record of records){
   for(const node of record.addedNodes){
    if(!(node instanceof Element)||node.dataset.referencePreview!=='1')continue;
    const modal=node.querySelector('.context-modal');
    if(!modal)continue;
    modal.querySelectorAll('input[data-profile]').forEach(input=>{
     const lim=typeof CONTEXT_PROFILE_LIMITS==='object'?CONTEXT_PROFILE_LIMITS[input.dataset.profile]:null;
     if(Array.isArray(lim)){input.min=String(lim[0]);input.max=String(lim[1])}
    });
    const caps=MoyuStudioModelCapabilities.activeCapabilities();
    const heading=modal.querySelector('.profile-heading');
    if(heading&&caps.known&&!heading.querySelector('.studio-cap-pill')){
     const pill=document.createElement('span');
     pill.className='studio-cap-pill';
     pill.textContent=`已按 ${caps.model||'当前模型'}（${caps.contextLabel} 上下文）自动放开上限`;
     heading.append(pill);
    }
    const resetBtn=modal.querySelector('[data-profile-reset]');
    if(resetBtn){
     resetBtn.textContent=caps.known?`恢复 ${caps.contextLabel} 最大能力配置`:'恢复默认配置';
     resetBtn.onclick=()=>{
      storage.set(cacheKey(':retrieval-profile'),'');
      const autoProfile=caps.known&&caps.retrievalProfile?caps.retrievalProfile:CONTEXT_PROFILE_DEFAULTS;
      modal.querySelectorAll('[data-profile]').forEach(input=>{
       if(autoProfile[input.dataset.profile]!==undefined)input.value=String(autoProfile[input.dataset.profile]);
      });
     };
    }
   }
  }
 });
 authorContextModalObserver.observe(document.body,{childList:true});
}
setInterval(()=>{if(!backendOnline&&!syncInFlight)reconnect()},5000);
window.addEventListener('online',()=>reconnect());
document.addEventListener('pointerdown',event=>{
 const settings=document.querySelector('.editor-reading-settings[open]');
 if(settings&&!settings.contains(event.target))settings.open=false;
});
document.addEventListener('keydown',event=>{
 const settings=document.querySelector('.editor-reading-settings[open]');
 if(event.key==='Escape'&&settings){settings.open=false;settings.querySelector('summary').focus()}
 else if(event.key==='Escape'&&authorZenModeActive&&view==='editor'){authorSetZenMode(false);toast('已退出专注写作模式')}
 if((event.metaKey||event.ctrlKey)&&!event.shiftKey&&!event.altKey&&event.key.toLowerCase()==='f'&&view==='editor'){
  if(typeof globalThis.__authorToggleStudioFind==='function'){event.preventDefault();globalThis.__authorToggleStudioFind(true)}
 }
 if((event.metaKey||event.ctrlKey)&&!event.shiftKey&&!event.altKey&&event.key.toLowerCase()==='k'&&!authorIsHubMode()){
  if(typeof authorOpenChainMemoryModal==='function'){event.preventDefault();authorOpenChainMemoryModal()}
 }
});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')authorRememberEditorPosition()});
window.addEventListener('pagehide',()=>authorRememberEditorPosition());
window.addEventListener('beforeunload',event=>{authorRememberEditorPosition();cacheDraft();authorCacheBlueprint();if(isDirty()||authorBlueprintDirty||authorBlueprintLocked()){event.preventDefault();event.returnValue=''}});

/* ========== 墨屿长篇记忆中枢 + 本章世界账本沉淀卡 ========== */
var authorChainBadgeKey='';
var authorChainBadgeSeq=0;
var authorChainGraphCache=null;

async function authorRefreshTopChainBadge(force=false){
 const btn=document.querySelector('#topChainMemoryBtn');
 const statsEl=document.querySelector('#topChainMemoryStats');
 if(!btn||!statsEl||!backendOnline||location.protocol==='file:'||authorIsHubMode())return;
 const pid=String(requestedProject||state?.project?.id||'');
 const cid=String(activeChapter||chapter()?.id||'');
 const key=`${pid}::${state?.branch_id||'main'}::${cid}`;
 if(!force&&key===authorChainBadgeKey&&authorChainGraphCache)return;
 authorChainBadgeKey=key;
 const seq=++authorChainBadgeSeq;
 try{
  const qs=cid?`?chapter_id=${encodeURIComponent(cid)}`:'';
  const data=await authorJSON('/api/studio/wiki/graph'+qs,{headers:{'X-Moyu-Project':pid,'X-Moyu-Branch':state?.branch_id||'main'}});
  if(seq!==authorChainBadgeSeq)return;
  if(data&&Array.isArray(data.nodes)){
   authorChainGraphCache=data;
   const st=data.stats||{};
   statsEl.textContent=`${Number(st.total_nodes||0)}节点·${Number(st.total_edges||0)}双链`;
   btn.title=`墨屿记忆中枢（共 ${st.total_nodes||0} 节点 · ${st.total_edges||0} 双链 · 本章激活 ${st.active_chain_count||0} 节点 · ⌘K 随时打开）`;
  }
 }catch{}
}

function authorRenderObsidianMarkdownHtml(mdText,nodeByTitle){
 const raw=String(mdText||'').replace(/\r\n/g,'\n');
 if(!raw.trim())return '<p class="studio-chain-empty">暂无笔记内容，点击上方「✏️ 编辑」即可使用 [[双链]]、#标签 与 > [!info] 提示块记录长篇记忆。</p>';
 const lines=raw.split('\n');
 const htmlParts=[];
 let inCallout=false;
 const renderInline=str=>{
  const text=String(str||'');
  const tokenRe=/\*\*([^*]+)\*\*|`([^`]+)`|!?\[\[([^\[\]\|#]+?)(?:#[^\[\]\|]+)?(?:\|([^\[\]]+))?\]\]|(^|[\s，。、；;（(])#([\u4e00-\u9fffA-Za-z0-9_/\-]{1,32})/g;
  let out='',lastIdx=0,m;
  while((m=tokenRe.exec(text))!==null){
   if(m.index>lastIdx)out+=esc(text.slice(lastIdx,m.index));
   if(m[1]!==undefined){
    out+=`<strong>${esc(m[1])}</strong>`;
   }else if(m[2]!==undefined){
    out+=`<code>${esc(m[2])}</code>`;
   }else if(m[3]!==undefined){
    const cleanTarget=String(m[3]||'').trim();
    const label=String(m[4]||cleanTarget).trim();
    const hit=nodeByTitle.get(cleanTarget.toLowerCase());
    const tip=hit?`跳转到 [[${cleanTarget}]]（${hit.type||''}）`:`点击新建双链笔记 [[${cleanTarget}]]`;
    out+=`<button type="button" class="studio-wikilink-chip${hit?' is-resolved':' is-missing'}" data-wiki-jump-title="${esc(cleanTarget)}" title="${esc(tip)}">[[${esc(label)}]]</button>`;
   }else{
    out+=`${esc(m[5]||'')}<span class="studio-wiki-tag">#${esc(m[6]||'')}</span>`;
   }
   lastIdx=tokenRe.lastIndex;
  }
  if(lastIdx<text.length)out+=esc(text.slice(lastIdx));
  return out;
 };
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  const cm=line.match(/^>\s*\[!(\w+)\]\s*(.*)$/i);
  if(cm){
   if(inCallout){htmlParts.push('</div>');inCallout=false}
   const kind=cm[1].toLowerCase();
   const title=cm[2]||kind.toUpperCase();
   htmlParts.push(`<div class="studio-wiki-callout is-${esc(kind)}"><div class="studio-wiki-callout-title">${esc(title)}</div>`);
   inCallout=true;
   continue;
  }
  if(inCallout&&line.startsWith('>')){
   htmlParts.push(`<p>${renderInline(line.replace(/^>\s?/,'').trim())}</p>`);
   continue;
  }
  if(inCallout){htmlParts.push('</div>');inCallout=false}
  if(/^###\s+/.test(line))htmlParts.push(`<h4>${renderInline(line.replace(/^###\s+/,''))}</h4>`);
  else if(/^##\s+/.test(line))htmlParts.push(`<h3>${renderInline(line.replace(/^##\s+/,''))}</h3>`);
  else if(/^#\s+/.test(line))htmlParts.push(`<h2>${renderInline(line.replace(/^#\s+/,''))}</h2>`);
  else if(/^[-*]\s+/.test(line))htmlParts.push(`<div class="studio-wiki-li">• ${renderInline(line.replace(/^[-*]\s+/,''))}</div>`);
  else if(line.trim())htmlParts.push(`<p>${renderInline(line)}</p>`);
 }
 if(inCallout)htmlParts.push('</div>');
 return htmlParts.join('');
}

const MoyuStudioObsidianGraph=(()=>{
 const STORAGE_PREFIX='moyu.studio.obsidianGraph.v37r3:';
 const DEFAULT_GROUPS=[
  {id:'g-lead',query:'role:protagonist',label:'主角核心',color:'#0ea5e9'},
  {id:'g-hostile',query:'role:hostile',label:'反派 / 强敌',color:'#ef4444'},
  {id:'g-ally',query:'role:ally',label:'搭档 / 盟友',color:'#10b981'},
  {id:'g-world',query:'type:规则|世界观|势力|地点|物品',label:'世界观与法则',color:'#8b5cf6'},
  {id:'g-plot',query:'type:伏笔',label:'伏笔线索',color:'#f59e0b'},
  {id:'g-ch',query:'type:章节',label:'章节记录',color:'#64748b'}
 ];
 const DEFAULT_CONFIG=()=>({
  preset:'global', // 'global' | 'core' | 'local' | 'online'
  localDepth:2,
  localDirection:'both', // 'both' | 'out' | 'in'
  searchQuery:'',
  settingsOpen:false,
  filters:{
   showOrphans:true,
   existingOnly:false,
   showTags:false,
   showChapters:true,
   showPlots:true,
   showMentions:true
  },
  groups:DEFAULT_GROUPS.map(g=>({...g})),
  display:{
   arrows:true,
   edgeLabels:true,
   textFade:0.72,
   nodeSize:1.0,
   linkThickness:1.0
  },
  forces:{
   centerForce:0.18,
   repelForce:860,
   linkForce:0.26,
   linkDistance:176
  }
 });

 function cfgKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default';
  const bid=state?.branch_id||'main';
  return `${STORAGE_PREFIX}${pid}:${bid}`;
 }
 function loadConfig(initialPreset){
  const base=DEFAULT_CONFIG();
  try{
   const raw=JSON.parse(localStorage.getItem(cfgKey())||'null');
   if(raw&&typeof raw==='object'){
    if(raw.filters&&typeof raw.filters==='object')Object.assign(base.filters,raw.filters);
    if(raw.display&&typeof raw.display==='object')Object.assign(base.display,raw.display);
    if(raw.forces&&typeof raw.forces==='object')Object.assign(base.forces,raw.forces);
    if(Array.isArray(raw.groups))base.groups=raw.groups.slice(0,12).map((g,i)=>({
     id:String(g.id||`g-${i}`),query:String(g.query||''),label:String(g.label||g.query||'分组'),color:String(g.color||'#8b5cf6')
    }));
    if(Number.isFinite(raw.localDepth))base.localDepth=Math.max(1,Math.min(3,Math.round(raw.localDepth)));
    if(['both','out','in'].includes(raw.localDirection))base.localDirection=raw.localDirection;
   }
  }catch{}
  if(initialPreset&&['global','core','local','online'].includes(initialPreset))base.preset=initialPreset;
  return base;
 }
 function saveConfig(cfg){
  try{
   localStorage.setItem(cfgKey(),JSON.stringify({
    localDepth:cfg.localDepth,localDirection:cfg.localDirection,
    filters:cfg.filters,groups:cfg.groups,display:cfg.display,forces:cfg.forces
   }));
  }catch{}
 }
 function loadPins(){
  try{return JSON.parse(localStorage.getItem(cfgKey()+':pins')||'{}')||{}}catch{return {}}
 }
 function savePins(pins){
  try{localStorage.setItem(cfgKey()+':pins',JSON.stringify(pins))}catch{}
 }

 function hashSeed(str){
  let h=2166136261;
  for(let i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,16777619)}
  return (h>>>0)/4294967296;
 }
 function matchQuery(node,rawQuery){
  const q=String(rawQuery||'').trim().toLowerCase();
  if(!q)return false;
  const parts=q.split(/\s+/).filter(Boolean);
  return parts.every(tok=>{
   if(tok.startsWith('type:')){
    const vals=tok.slice(5).split('|').filter(Boolean);
    return vals.some(v=>String(node.type||'').toLowerCase().includes(v));
   }
   if(tok.startsWith('role:')){
    const vals=tok.slice(5).split('|').filter(Boolean);
    const pol=String(node.role_polarity||'').toLowerCase();
    const badge=String(node.role_badge||'').toLowerCase();
    return vals.some(v=>pol===v||badge.includes(v));
   }
   if(tok.startsWith('tag:')||tok.startsWith('#')){
    const tv=tok.replace(/^tag:/,'').replace(/^#/,'');
    return (node.tags||[]).some(t=>String(t).toLowerCase().includes(tv));
   }
   if(tok.startsWith('hop:')){
    const hv=Number(tok.slice(4));
    return Number.isFinite(hv)&&Number(node.hop)===hv;
   }
   if(tok==='pinned'||tok==='常驻'||tok==='锁链')return Boolean(node.pinned);
   if(tok==='online'||tok==='在线')return Boolean(node.in_active_chain);
   if(tok==='dead'||tok==='亡故')return Boolean(node.is_dead);
   return String(node.title||'').toLowerCase().includes(tok)
    ||String(node.graph_label||'').toLowerCase().includes(tok)
    ||String(node.type||'').toLowerCase().includes(tok)
    ||String(node.role_badge||'').toLowerCase().includes(tok)
    ||(node.aliases||[]).some(a=>String(a).toLowerCase().includes(tok))
    ||(node.tags||[]).some(t=>String(t).toLowerCase().includes(tok))
    ||String(node.excerpt||'').toLowerCase().includes(tok);
  });
 }

 function resolveNodeColor(node,groups,palette){
  if(node.source_kind==='unresolved')return palette.unresolved;
  if(node.source_kind==='tag')return palette.tagNode;
  if(node.is_dead)return '#dc2626';
  for(const g of groups){
   if(g.query&&matchQuery(node,g.query))return g.color||palette.defaultNode;
  }
  const byType={'人物':'#14b8a6','伏笔':'#f59e0b','规则':'#8b5cf6','世界观':'#6366f1','势力':'#f43f5e','地点':'#3b82f6','物品':'#06b6d4','章节':'#64748b'};
  return byType[node.type]||palette.defaultNode;
 }

 function getThemePalette(){
  const theme=document.documentElement.getAttribute('data-theme')||'light';
  if(theme==='dark'){
   return {
    bg:'#11141c',grid:'rgba(148,163,184,0.08)',
    label:'#e2e8f0',labelSub:'#94a3b8',labelStroke:'rgba(17,20,28,0.88)',
    pillBg:'rgba(17,20,28,0.86)',pillBorder:'rgba(148,163,184,0.28)',pillText:'#cbd5e1',
    defaultNode:'#2dd4bf',unresolved:'#94a3b8',tagNode:'#a78bfa',
    nodeStroke:'rgba(255,255,255,0.28)',selStroke:'#ffffff',
    edges:{hostile:'#f87171',ally:'#34d399',wikilink:'#a78bfa',rule:'#818cf8',foreshadow:'#fbbf24',unresolved:'#64748b',tag:'#c084fc',chapter:'rgba(148,163,184,0.34)',mention:'rgba(148,163,184,0.26)',neutral:'rgba(148,163,184,0.48)'}
   };
  }
  if(theme==='paper'){
   return {
    bg:'#f7f1e3',grid:'rgba(120,98,68,0.09)',
    label:'#2c241b',labelSub:'#73624d',labelStroke:'rgba(247,241,227,0.92)',
    pillBg:'rgba(252,248,239,0.92)',pillBorder:'rgba(120,98,68,0.24)',pillText:'#4c3d2c',
    defaultNode:'#0f766e',unresolved:'#9a8c79',tagNode:'#7c3aed',
    nodeStroke:'rgba(255,255,255,0.9)',selStroke:'#1f1912',
    edges:{hostile:'#dc2626',ally:'#059669',wikilink:'#7c3aed',rule:'#4f46e5',foreshadow:'#d97706',unresolved:'#a8a29e',tag:'#9333ea',chapter:'rgba(120,98,68,0.28)',mention:'rgba(120,98,68,0.22)',neutral:'rgba(120,98,68,0.46)'}
   };
  }
  return {
   bg:'#f8fafc',grid:'rgba(15,23,42,0.06)',
   label:'#0f172a',labelSub:'#64748b',labelStroke:'rgba(248,250,252,0.92)',
   pillBg:'rgba(255,255,255,0.92)',pillBorder:'rgba(15,23,42,0.14)',pillText:'#334155',
   defaultNode:'#0d9488',unresolved:'#94a3b8',tagNode:'#7c3aed',
   nodeStroke:'#ffffff',selStroke:'#0f172a',
   edges:{hostile:'#ef4444',ally:'#10b981',wikilink:'#8b5cf6',rule:'#6366f1',foreshadow:'#f59e0b',unresolved:'#94a3b8',tag:'#a855f7',chapter:'rgba(100,116,139,0.28)',mention:'rgba(100,116,139,0.22)',neutral:'rgba(100,116,139,0.45)'}
  };
 }

 function bindToolbarRoving(bar){
  if(!bar||('focusGroup' in HTMLElement.prototype))return;
  const getItems=()=>[...bar.querySelectorAll('button:not([hidden]):not([disabled])')];
  const sync=()=>{
   const items=getItems();
   items.forEach((b,i)=>{b.tabIndex=i===0?0:-1});
  };
  sync();
  bar.addEventListener('focusin',({target})=>{
   const items=getItems();
   if(items.includes(target))items.forEach(b=>{b.tabIndex=b===target?0:-1});
  });
  bar.addEventListener('keydown',e=>{
   const items=getItems();if(!items.length)return;
   const idx=items.indexOf(document.activeElement);if(idx<0)return;
   let next=-1;
   if(e.key==='ArrowRight')next=(idx+1)%items.length;
   else if(e.key==='ArrowLeft')next=(idx-1+items.length)%items.length;
   else if(e.key==='Home')next=0;
   else if(e.key==='End')next=items.length-1;
   if(next>=0){e.preventDefault();items[next].focus()}
  });
 }

 function mount(container,options={}){
  let rawGraph=options.graph||{nodes:[],edges:[],stats:{}};
  const compact=Boolean(options.compact);
  const cfg=loadConfig(options.initialPreset);
  const pins=loadPins();
  const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches||false;
  let selectedId=String(options.initialSelectedId||'');
  let hoverId='';
  let zoom=1,panX=0,panY=0;
  let width=720,height=compact?520:620;
  let alpha=0;
  let rafId=0;
  let pulsePhase=0;
  let destroyed=false;
  let animState=null; // { active, cursor, orderList, timer }
  let simNodes=[],simEdges=[],simById=new Map(),adjOut=new Map(),adjIn=new Map();
  let dragState=null;
  let pointerPos={x:0,y:0};
  let relationModalOpen=false;
  let relationDraft={from:'',to:'',type:'宿敌',note:''};
  let ctxMenu=null; // { node, x, y }
  let fullscreen=false;

  container.innerHTML=`<div class="studio-obs-shell${compact?' is-compact':''}${cfg.settingsOpen?' has-drawer-open':''}">
   <div class="studio-obs-stage">
    <canvas class="studio-obs-canvas" tabindex="0" aria-label="交互式力导向关系图谱，支持滚轮缩放、拖拽节点与双击查阅笔记"></canvas>
    <div class="studio-obs-topbar">
     <div class="studio-obs-top-left" role="toolbar" focusgroup="toolbar wrap" aria-label="关系图谱视图与连线工具栏">
      <div class="studio-obs-seg" role="group" aria-label="图谱模式">
       <button type="button" class="studio-obs-chip" data-obs-preset="global" aria-pressed="${cfg.preset==='global'}">🌌 全书星图</button>
       <button type="button" class="studio-obs-chip" data-obs-preset="core" aria-pressed="${cfg.preset==='core'}">👥 人物关系网</button>
       <button type="button" class="studio-obs-chip" data-obs-preset="local" aria-pressed="${cfg.preset==='local'}">🎯 局部图谱</button>
       <button type="button" class="studio-obs-chip" data-obs-preset="online" aria-pressed="${cfg.preset==='online'}">🔥 本章在线</button>
      </div>
      <div class="studio-obs-local-bar" data-obs-local-bar hidden>
       <label>深度 <input type="range" min="1" max="3" step="1" value="${cfg.localDepth}" data-obs-local-depth><span data-obs-depth-val>${cfg.localDepth}跳</span></label>
       <select data-obs-local-dir aria-label="局部连线方向">
        <option value="both" ${cfg.localDirection==='both'?'selected':''}>双向关联</option>
        <option value="out" ${cfg.localDirection==='out'?'selected':''}>仅看指出</option>
        <option value="in" ${cfg.localDirection==='in'?'selected':''}>仅看反链</option>
       </select>
      </div>
      <span role="separator" aria-orientation="vertical" class="studio-obs-sep"></span>
      <button type="button" class="studio-obs-chip is-accent" data-obs-new-rel title="在图谱中直接连接两位人物或设定建立语义关系">🔗 连线建关系</button>
      ${options.onOpenFullModal?'<button type="button" class="studio-obs-chip" data-obs-open-full title="打开全屏记忆中枢关系图谱">⛶ 全屏星图</button>':''}
     </div>
     <div class="studio-obs-top-right">
      <button type="button" class="studio-obs-icon-btn" data-obs-animate title="按世界基石 → 人物 → 伏笔 → 章节顺序播放剧情生长动画" aria-pressed="false">▶ 回放</button>
      <button type="button" class="studio-obs-icon-btn" data-obs-toggle-settings title="打开图谱设置（过滤 / 分组配色 / 显示 / 物理作用力）" aria-pressed="${cfg.settingsOpen}">⚙ 图谱设置</button>
      ${compact?'':'<button type="button" class="studio-obs-icon-btn" data-obs-fullscreen title="切换沉浸全屏看图" aria-pressed="false">⛶</button>'}
     </div>
    </div>
    <aside class="studio-obs-drawer" data-obs-drawer ${cfg.settingsOpen?'':'hidden'} aria-label="图谱设置抽屉"></aside>
    <div class="studio-obs-bottom-left">
     <div class="studio-obs-zoom-bar" role="group" aria-label="画布缩放">
      <button type="button" data-obs-zoom="out" aria-label="缩小画布" title="缩小 (-)">－</button>
      <span data-obs-zoom-val>100%</span>
      <button type="button" data-obs-zoom="in" aria-label="放大画布" title="放大 (+)">＋</button>
      <button type="button" data-obs-fit title="居中适配全部节点 (0)">适配</button>
      <button type="button" data-obs-reheat title="重新物理舒展排布">✨ 排布</button>
     </div>
     <div class="studio-obs-legend">
      <span><i style="background:#0ea5e9"></i>主角</span>
      <span><i style="background:#ef4444"></i>敌对/反派</span>
      <span><i style="background:#10b981"></i>搭档/盟友</span>
      <span><i style="background:#8b5cf6"></i>世界/双链</span>
      <span><i style="background:#f59e0b"></i>伏笔</span>
      <span class="studio-obs-stat-pill" data-obs-live-stat>0 节点 · 0 连线</span>
     </div>
    </div>
    <div class="studio-obs-empty-guide" data-obs-empty hidden>
     <p>当前筛选条件下没有可显示的图谱节点</p>
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-obs-empty-reset>↻ 显示全部节点</button>
    </div>
    <div class="studio-obs-inspector" data-obs-inspector hidden></div>
    <div class="studio-obs-tooltip" data-obs-tooltip hidden role="status"></div>
    <div class="studio-obs-ctx-menu" data-obs-ctx hidden role="menu"></div>
    <div class="studio-obs-rel-popover" data-obs-rel-pop hidden role="dialog" aria-modal="true" aria-label="在关系图谱中连线建关系"></div>
    <div class="studio-obs-anim-banner" data-obs-anim-banner hidden></div>
   </div>
  </div>`;

  const shell=container.querySelector('.studio-obs-shell');
  const stage=container.querySelector('.studio-obs-stage');
  const canvas=container.querySelector('.studio-obs-canvas');
  const ctx=canvas.getContext('2d');
  const drawer=container.querySelector('[data-obs-drawer]');
  const inspector=container.querySelector('[data-obs-inspector]');
  const tooltip=container.querySelector('[data-obs-tooltip]');
  const ctxMenuEl=container.querySelector('[data-obs-ctx]');
  const relPop=container.querySelector('[data-obs-rel-pop]');
  const localBar=container.querySelector('[data-obs-local-bar]');
  const zoomValEl=container.querySelector('[data-obs-zoom-val]');
  const statEl=container.querySelector('[data-obs-live-stat]');
  const emptyGuideEl=container.querySelector('[data-obs-empty]');
  const animBanner=container.querySelector('[data-obs-anim-banner]');
  bindToolbarRoving(container.querySelector('.studio-obs-top-left'));
  const setDrawerOpen=open=>{
   cfg.settingsOpen=Boolean(open);
   drawer.hidden=!cfg.settingsOpen;
   shell.classList.toggle('has-drawer-open',cfg.settingsOpen);
   container.querySelector('[data-obs-toggle-settings]')?.setAttribute('aria-pressed',String(cfg.settingsOpen));
  };
  emptyGuideEl?.querySelector('[data-obs-empty-reset]')?.addEventListener('click',()=>{
   cfg.preset='global';cfg.searchQuery='';
   cfg.filters={...cfg.filters,showOrphans:true,existingOnly:false,showChapters:true,showPlots:true,showMentions:true};
   saveConfig(cfg);buildVisibleGraph({preservePos:false});if(cfg.settingsOpen)renderDrawer();
  });

  function resizeCanvas(){
   if(destroyed||!stage.isConnected)return;
   const rect=stage.getBoundingClientRect();
   width=Math.max(320,Math.round(rect.width||720));
   height=Math.max(compact?460:420,Math.round(rect.height||(compact?520:620)));
   const dpr=Math.min(window.devicePixelRatio||1,2);
   canvas.width=Math.round(width*dpr);
   canvas.height=Math.round(height*dpr);
   canvas.style.width=`${width}px`;
   canvas.style.height=`${height}px`;
   ctx.setTransform(dpr,0,0,dpr,0,0);
   renderFrame();
  }

  function screenToWorld(sx,sy){
   return {x:(sx-width/2-panX)/zoom,y:(sy-height/2-panY)/zoom};
  }
  function worldToScreen(wx,wy){
   return {x:wx*zoom+width/2+panX,y:wy*zoom+height/2+panY};
  }

  function nodeRadius(n){
   const base=n.source_kind==='tag'?6.5:(n.source_kind==='unresolved'?7.5:(n.role_polarity==='protagonist'?15:9.5));
   const degBoost=Math.min(10,Math.log2(1+(n._visDeg||n.degree||0))*2.8);
   const pinBoost=n.pinned?1.6:0;
   return (base+degBoost+pinBoost)*cfg.display.nodeSize;
  }

  function buildVisibleGraph({preservePos=true}={}){
   const oldPos=new Map();
   if(preservePos){
    simNodes.forEach(sn=>oldPos.set(sn.id,{x:sn.x,y:sn.y,vx:sn.vx,vy:sn.vy,fx:sn.fx,fy:sn.fy}));
   }
   const baseNodes=Array.isArray(rawGraph.nodes)?rawGraph.nodes:[];
   const baseEdges=Array.isArray(rawGraph.edges)?rawGraph.edges:[];
   const unNodes=!cfg.filters.existingOnly&&Array.isArray(rawGraph.unresolved_nodes)?rawGraph.unresolved_nodes:[];
   const unEdges=!cfg.filters.existingOnly&&Array.isArray(rawGraph.unresolved_edges)?rawGraph.unresolved_edges:[];
   const tgNodes=cfg.filters.showTags&&Array.isArray(rawGraph.tag_nodes)?rawGraph.tag_nodes:[];
   const tgEdges=cfg.filters.showTags&&Array.isArray(rawGraph.tag_edges)?rawGraph.tag_edges:[];

   const poolNodes=[...baseNodes,...unNodes,...tgNodes];
   const poolEdges=[...baseEdges,...unEdges,...tgEdges];
   const poolMap=new Map(poolNodes.map(n=>[n.id,n]));

   // 视图预设筛选
   let filteredNodes=poolNodes.filter(n=>{
    if(cfg.preset==='core'){
     if(n.source_kind==='chapter'||n.source_kind==='plot')return false;
    }else if(cfg.preset==='online'){
     if(!n.in_active_chain&&n.source_kind!=='tag'&&n.source_kind!=='unresolved')return false;
    }
    if(cfg.preset!=='core'){
     if(!cfg.filters.showChapters&&n.source_kind==='chapter')return false;
     if(!cfg.filters.showPlots&&n.source_kind==='plot')return false;
    }
    return true;
   });

   // 局部图谱（Local Graph）：以选中节点或主角为圆心展开 Depth 跳
   if(cfg.preset==='local'){
    let centerId=selectedId&&poolMap.has(selectedId)?selectedId:'';
    if(!centerId){
     const lead=poolNodes.find(n=>n.role_polarity==='protagonist')||poolNodes.find(n=>n.in_active_chain&&n.source_kind!=='chapter')||poolNodes[0];
     centerId=lead?.id||'';
     if(centerId)selectedId=centerId;
    }
    const keep=new Set(centerId?[centerId]:[]);
    let frontier=new Set(keep);
    for(let d=0;d<cfg.localDepth;d++){
     const next=new Set();
     poolEdges.forEach(e=>{
      if(!cfg.filters.showMentions&&e.kind==='mention')return;
      if((cfg.localDirection==='both'||cfg.localDirection==='out')&&frontier.has(e.from)&&!keep.has(e.to))next.add(e.to);
      if((cfg.localDirection==='both'||cfg.localDirection==='in')&&frontier.has(e.to)&&!keep.has(e.from))next.add(e.from);
     });
     next.forEach(id=>keep.add(id));
     frontier=next;
    }
    filteredNodes=filteredNodes.filter(n=>keep.has(n.id));
   }

   const keepIdSet=new Set(filteredNodes.map(n=>n.id));
   let filteredEdges=poolEdges.filter(e=>{
    if(!keepIdSet.has(e.from)||!keepIdSet.has(e.to))return false;
    if(!cfg.filters.showMentions&&e.kind==='mention')return false;
    return true;
   });

   // 计算当前可见连接度，并执行 Orphans 过滤
   const degMap=new Map();
   filteredEdges.forEach(e=>{
    degMap.set(e.from,(degMap.get(e.from)||0)+1);
    degMap.set(e.to,(degMap.get(e.to)||0)+1);
   });
   if(!cfg.filters.showOrphans){
    filteredNodes=filteredNodes.filter(n=>(degMap.get(n.id)||0)>0||n.id===selectedId);
    const id2=new Set(filteredNodes.map(n=>n.id));
    filteredEdges=filteredEdges.filter(e=>id2.has(e.from)&&id2.has(e.to));
   }

   // 搜索匹配标注（保留上下文或在纯过滤时高亮）
   const hasSearch=Boolean(cfg.searchQuery.trim());
   const totalN=filteredNodes.length||1;
   simNodes=filteredNodes.map((n,idx)=>{
    const prev=oldPos.get(n.id);
    const pinnedPos=pins[n.id];
    const ang=(Math.PI*2*idx)/totalN+(hashSeed(n.id)-0.5)*0.45;
    const rad=n.role_polarity==='protagonist'?12:(90+hashSeed(n.id+':r')*140);
    const initX=pinnedPos?pinnedPos.x:(prev?prev.x:Math.cos(ang)*rad);
    const initY=pinnedPos?pinnedPos.y:(prev?prev.y:Math.sin(ang)*rad);
    return {
     ...n,
     _visDeg:degMap.get(n.id)||0,
     _searchMatch:!hasSearch||matchQuery(n,cfg.searchQuery),
     x:initX,y:initY,
     vx:prev?prev.vx*0.3:0,vy:prev?prev.vy*0.3:0,
     fx:pinnedPos?pinnedPos.x:(prev&&prev.fx!=null?prev.fx:null),
     fy:pinnedPos?pinnedPos.y:(prev&&prev.fy!=null?prev.fy:null),
     _pinnedPos:Boolean(pinnedPos)
    };
   });
   simById=new Map(simNodes.map(n=>[n.id,n]));
   adjOut=new Map();adjIn=new Map();
   // 计算平行边曲线偏移，防止双向/多条边完全重叠
   const pairBuckets=new Map();
   simEdges=filteredEdges.map(e=>{
    const pk=e.from<e.to?`${e.from}::${e.to}`:`${e.to}::${e.from}`;
    const arr=pairBuckets.get(pk)||[];
    const item={...e,_src:simById.get(e.from),_dst:simById.get(e.to),_curve:0};
    arr.push(item);pairBuckets.set(pk,arr);
    if(!adjOut.has(e.from))adjOut.set(e.from,new Set());
    if(!adjIn.has(e.to))adjIn.set(e.to,new Set());
    adjOut.get(e.from).add(e.to);adjIn.get(e.to).add(e.from);
    return item;
   }).filter(e=>e._src&&e._dst);
   pairBuckets.forEach(list=>{
    if(list.length===1){list[0]._curve=14;return}
    list.forEach((it,i)=>{
     const sign=i%2===0?1:-1;
     const mag=22+Math.floor(i/2)*22;
     it._curve=sign*mag;
    });
   });

   if(selectedId&&!simById.has(selectedId))selectedId='';
   if(statEl)statEl.textContent=`${simNodes.length} 节点 · ${simEdges.length} 连线`;
   if(emptyGuideEl)emptyGuideEl.hidden=simNodes.length>0;
   if(localBar)localBar.hidden=cfg.preset!=='local';
   container.querySelectorAll('[data-obs-preset]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.obsPreset===cfg.preset)));

   // 预热 150 步物理收敛，保证打开瞬间舒展且中文标签零压字
   alpha=0.95;
   const warmTicks=preservePos&&oldPos.size?54:(reducedMotion?110:150);
   for(let t=0;t<warmTicks;t++)stepPhysics();
   if(!preservePos||!oldPos.size)fitView(false);
   renderInspector();
   startLoop();
  }

  function labelHalfWidth(n){
   const txtLen=String(n.graph_label||n.title||'').length+(n.pinned?1.6:0)+(n.is_dead?1.4:0);
   return Math.max(nodeRadius(n)+16,Math.min(108,txtLen*6.3+14));
  }

  function stepPhysics(){
   if(alpha<0.003||!simNodes.length)return;
   const {centerForce,repelForce,linkForce,linkDistance}=cfg.forces;
   const nLen=simNodes.length;
   // 1. Coulomb 排斥力 + 中文标题实宽椭圆防碰撞
   for(let i=0;i<nLen;i++){
    const a=simNodes[i];
    const ra=nodeRadius(a);
    const hwa=labelHalfWidth(a);
    for(let j=i+1;j<nLen;j++){
     const b=simNodes[j];
     let dx=b.x-a.x,dy=b.y-a.y;
     let distSq=dx*dx+dy*dy;
     if(distSq<1){dx=(hashSeed(a.id+b.id)-0.5)*2;dy=(hashSeed(b.id+a.id)-0.5)*2;distSq=dx*dx+dy*dy||1}
     const dist=Math.sqrt(distSq);
     const ux=dx/dist,uy=dy/dist;
     const rep=(repelForce*7.8)/(distSq+220);
     const fx=ux*rep*alpha,fy=uy*rep*alpha;
     if(a.fx==null){a.vx-=fx;a.vy-=fy}
     if(b.fx==null){b.vx+=fx;b.vy+=fy}
     const minX=hwa+labelHalfWidth(b)+14;
     const minY=ra+nodeRadius(b)+52;
     const ex=dx/minX,ey=dy/minY;
     const eDist=Math.hypot(ex,ey);
     if(eDist<1&&eDist>0.0001){
      const overlap=(1-eDist)*0.56;
      const px=(ex/eDist)*minX*overlap*0.26;
      const py=(ey/eDist)*minY*overlap*0.26;
      if(a.fx==null){a.vx-=px;a.vy-=py}
      if(b.fx==null){b.vx+=px;b.vy+=py}
     }
    }
   }
   // 2. Hooke 弹簧连线拉力
   for(let i=0;i<simEdges.length;i++){
    const e=simEdges[i];
    const a=e._src,b=e._dst;
    const dx=b.x-a.x,dy=b.y-a.y;
    const dist=Math.sqrt(dx*dx+dy*dy)||1;
    const targetDist=linkDistance*(e.kind==='mention'?1.25:(e.kind==='relation'||e.kind==='inferred_relation'?0.92:1.05));
    const pull=(dist-targetDist)*linkForce*0.09*Math.min(1.6,(e.weight||1)*0.55)*alpha;
    const fx=(dx/dist)*pull,fy=(dy/dist)*pull;
    if(a.fx==null){a.vx+=fx;a.vy+=fy}
    if(b.fx==null){b.vx-=fx;b.vy-=fy}
   }
   // 3. 向心力（孤立点拉近外围不飞出视野）
   for(let i=0;i<nLen;i++){
    const a=simNodes[i];
    if(a.fx!=null){a.x=a.fx;a.y=a.fy;a.vx=0;a.vy=0;continue}
    const cMul=a.role_polarity==='protagonist'?centerForce*0.18:(a._visDeg===0?centerForce*0.06:centerForce*0.09);
    a.vx-=a.x*cMul*alpha;
    a.vy-=a.y*cMul*alpha;
    a.vx*=0.82;a.vy*=0.82;
    const maxV=28;
    const v=Math.hypot(a.vx,a.vy);
    if(v>maxV){a.vx=(a.vx/v)*maxV;a.vy=(a.vy/v)*maxV}
    a.x+=a.vx;a.y+=a.vy;
   }
   if(!dragState||dragState.kind!=='node')alpha*=0.972;
  }

  function fitView(renderNow=true){
   if(!simNodes.length){zoom=1;panX=0;panY=0;if(zoomValEl)zoomValEl.textContent='100%';if(renderNow)renderFrame();return}
   let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
   simNodes.forEach(n=>{
    const r=nodeRadius(n)+62;
    if(n.x-r<minX)minX=n.x-r;if(n.x+r>maxX)maxX=n.x+r;
    if(n.y-r<minY)minY=n.y-r;if(n.y+r>maxY)maxY=n.y+r;
   });
   const spanX=Math.max(220,maxX-minX),spanY=Math.max(200,maxY-minY);
   const padX=cfg.settingsOpen?330:130,padY=150;
   const availW=Math.max(220,width-padX),availH=Math.max(200,height-padY);
   zoom=Math.max(0.42,Math.min(1.12,Math.min(availW/spanX,availH/spanY)));
   const cx=(minX+maxX)/2,cy=(minY+maxY)/2;
   panX=-cx*zoom-(cfg.settingsOpen?110:0);
   panY=-cy*zoom;
   if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;
   if(renderNow)renderFrame();
  }

  function isNeighbor(focusId,nodeId){
   if(!focusId)return true;
   if(focusId===nodeId)return true;
   return Boolean(adjOut.get(focusId)?.has(nodeId)||adjIn.get(focusId)?.has(nodeId));
  }

  function renderFrame(){
   if(destroyed||!ctx)return;
   const pal=getThemePalette();
   ctx.clearRect(0,0,width,height);
   ctx.fillStyle=pal.bg;
   ctx.fillRect(0,0,width,height);

   // 精致点阵星图背景（随缩放平移）
   const gridStep=Math.max(18,36*zoom);
   const ox=((width/2+panX)%gridStep+gridStep)%gridStep;
   const oy=((height/2+panY)%gridStep+gridStep)%gridStep;
   ctx.fillStyle=pal.grid;
   for(let gx=ox;gx<width;gx+=gridStep){
    for(let gy=oy;gy<height;gy+=gridStep){
     ctx.beginPath();ctx.arc(gx,gy,1.15,0,Math.PI*2);ctx.fill();
    }
   }

   const focusId=hoverId||selectedId;
   const animVisibleIds=animState?.active?new Set(animState.orderList.slice(0,animState.cursor)):null;
   const hasSearch=Boolean(cfg.searchQuery.trim());

   ctx.save();
   ctx.translate(width/2+panX,height/2+panY);
   ctx.scale(zoom,zoom);

   // 1. 绘制语义贝塞尔弧线 + 方向箭头 + 胶囊标签
   const labelQueue=[];
   for(let i=0;i<simEdges.length;i++){
    const e=simEdges[i];
    const a=e._src,b=e._dst;
    if(animVisibleIds&&(!animVisibleIds.has(a.id)||!animVisibleIds.has(b.id)))continue;
    const isHit=focusId&&(e.from===focusId||e.to===focusId);
    const dimmed=Boolean(focusId&&!isHit)||(hasSearch&&!a._searchMatch&&!b._searchMatch);
    const dx=b.x-a.x,dy=b.y-a.y;
    const dist=Math.hypot(dx,dy)||1;
    const ux=dx/dist,uy=dy/dist;
    const ra=nodeRadius(a)+2,rb=nodeRadius(b)+4;
    if(dist<=ra+rb)continue;
    const sx=a.x+ux*ra,sy=a.y+uy*ra;
    const ex=b.x-ux*rb,ey=b.y-uy*rb;
    const mx=(sx+ex)/2-uy*e._curve,my=(sy+ey)/2+ux*e._curve;

    const strokeCol=pal.edges[e.polarity]||pal.edges.neutral;
    const baseW=(e.kind==='relation'?2.1:(e.kind==='inferred_relation'||e.kind==='wikilink'?1.7:(e.kind==='foreshadow'?1.5:1.0)))*cfg.display.linkThickness;
    ctx.save();
    ctx.globalAlpha=dimmed?0.10:(isHit?0.96:(e.kind==='mention'?0.52:0.82));
    ctx.strokeStyle=strokeCol;
    ctx.lineWidth=(isHit?baseW*1.45:baseW)/Math.max(0.65,Math.sqrt(zoom));
    if(e.inferred)ctx.setLineDash([6/zoom,4/zoom]);
    else if(e.kind==='foreshadow'||e.polarity==='unresolved')ctx.setLineDash([3.5/zoom,3.5/zoom]);
    ctx.beginPath();
    ctx.moveTo(sx,sy);
    ctx.quadraticCurveTo(mx,my,ex,ey);
    ctx.stroke();
    ctx.setLineDash([]);

    // 方向箭头
    if(cfg.display.arrows&&(!dimmed||isHit)){
     const tAng=Math.atan2(ey-my,ex-mx);
     const aLen=(isHit?9:7)/Math.max(0.7,Math.sqrt(zoom));
     ctx.fillStyle=strokeCol;
     ctx.beginPath();
     ctx.moveTo(ex,ey);
     ctx.lineTo(ex-aLen*Math.cos(tAng-0.42),ey-aLen*Math.sin(tAng-0.42));
     ctx.lineTo(ex-aLen*Math.cos(tAng+0.42),ey-aLen*Math.sin(tAng+0.42));
     ctx.closePath();
     ctx.fill();
    }
    ctx.restore();

    // 关系标签队列（仅强语义边或悬停/选中关联边显示，绝不叠成字海）
    const isStrongEdge=e.kind==='relation'||e.kind==='inferred_relation'||e.kind==='foreshadow';
    if(cfg.display.edgeLabels&&e.label&&!dimmed&&(isHit||(isStrongEdge&&zoom>=0.62))){
     const lx=0.25*sx+0.5*mx+0.25*ex;
     const ly=0.25*sy+0.5*my+0.25*ey;
     labelQueue.push({x:lx,y:ly,text:e.inferred?`${e.label}·拟`:e.label,color:strokeCol,isHit});
    }
   }

   // 2. 绘制边关系胶囊标签（带节点标题防压盖避让）
   if(labelQueue.length){
    const fontSize=Math.max(9.5,10.5/Math.max(0.75,Math.sqrt(zoom)));
    ctx.font=`600 ${fontSize}px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textAlign='center';ctx.textBaseline='middle';
    const occupiedBoxes=simNodes.map(n=>{
     const nr=nodeRadius(n);
     return {x1:n.x-54,y1:n.y-nr-4,x2:n.x+54,y2:n.y+nr+30};
    });
    const overlapsBox=(x1,y1,x2,y2)=>occupiedBoxes.some(b=>x1<b.x2&&x2>b.x1&&y1<b.y2&&y2>b.y1);
    for(const lb of labelQueue){
     const tw=ctx.measureText(lb.text).width;
     const pw=tw+10/Math.max(0.75,Math.sqrt(zoom)),ph=fontSize+6/Math.max(0.75,Math.sqrt(zoom));
     let px=lb.x,py=lb.y;
     let placed=false;
     for(const dyOff of [0,-16,16,-28,28]){
      const candY=py+dyOff;
      if(!overlapsBox(px-pw/2,candY-ph/2,px+pw/2,candY+ph/2)){py=candY;placed=true;break}
     }
     if(!placed&&!lb.isHit)continue;
     occupiedBoxes.push({x1:px-pw/2-2,y1:py-ph/2-2,x2:px+pw/2+2,y2:py+ph/2+2});
     ctx.save();
     ctx.globalAlpha=lb.isHit?0.98:0.88;
     ctx.fillStyle=pal.pillBg;
     ctx.strokeStyle=lb.isHit?lb.color:pal.pillBorder;
     ctx.lineWidth=1/Math.max(0.75,Math.sqrt(zoom));
     const rx=px-pw/2,ry=py-ph/2,rr=ph/2;
     ctx.beginPath();
     ctx.roundRect?ctx.roundRect(rx,ry,pw,ph,rr):ctx.rect(rx,ry,pw,ph);
     ctx.fill();ctx.stroke();
     ctx.fillStyle=lb.isHit?lb.color:pal.pillText;
     ctx.fillText(lb.text,px,py+0.4);
     ctx.restore();
    }
   }

   // 3. 绘制星图节点（按层次：背景节点 → 邻居 → 选中/悬停焦点）
   const drawOrder=simNodes.slice().sort((a,b)=>{
    const sa=(a.id===hoverId?3:(a.id===selectedId?2:(isNeighbor(focusId,a.id)?1:0)));
    const sb=(b.id===hoverId?3:(b.id===selectedId?2:(isNeighbor(focusId,b.id)?1:0)));
    return sa-sb;
   });
   const latestBirthId=animState?.active&&animState.cursor>0?animState.orderList[animState.cursor-1]:'';

   for(const n of drawOrder){
    if(animVisibleIds&&!animVisibleIds.has(n.id))continue;
    const r=nodeRadius(n);
    const col=resolveNodeColor(n,cfg.groups,pal);
    const isHov=n.id===hoverId,isSel=n.id===selectedId;
    const isRel=!focusId||isNeighbor(focusId,n.id);
    const dimmed=(focusId&&!isRel)||(hasSearch&&!n._searchMatch);

    ctx.save();
    ctx.globalAlpha=dimmed?0.16:1;

    // 本章 AI 2-Hop 记忆在线星环 / 演进回放诞生光环
    if((n.in_active_chain&&!dimmed)||n.id===latestBirthId){
     const pulse=reducedMotion?0:(Math.sin(pulsePhase+hashSeed(n.id)*6)*1.6);
     ctx.beginPath();
     ctx.arc(n.x,n.y,r+5.5+pulse,0,Math.PI*2);
     ctx.fillStyle=col;
     ctx.globalAlpha=dimmed?0.04:(n.id===latestBirthId?0.34:0.15);
     ctx.fill();
     ctx.globalAlpha=dimmed?0.16:1;
    }

    // 悬停或选中聚焦光晕
    if(isHov||isSel){
     ctx.beginPath();
     ctx.arc(n.x,n.y,r+4.5,0,Math.PI*2);
     ctx.strokeStyle=col;
     ctx.globalAlpha=0.52;
     ctx.lineWidth=2.5/Math.max(0.7,Math.sqrt(zoom));
     ctx.stroke();
     ctx.globalAlpha=1;
    }

    // 主体几何（标签=菱形，未建双链=虚线圈，已亡故=血红警示外环，常规=高级圆星点）
    ctx.beginPath();
    if(n.source_kind==='tag'){
     ctx.moveTo(n.x,n.y-r);ctx.lineTo(n.x+r,n.y);ctx.lineTo(n.x,n.y+r);ctx.lineTo(n.x-r,n.y);ctx.closePath();
    }else{
     ctx.arc(n.x,n.y,r,0,Math.PI*2);
    }
    if(n.source_kind==='unresolved'){
     ctx.fillStyle=pal.bg;ctx.fill();
     ctx.setLineDash([3/zoom,2.5/zoom]);
     ctx.strokeStyle=col;ctx.lineWidth=1.8/Math.max(0.7,Math.sqrt(zoom));ctx.stroke();
     ctx.setLineDash([]);
    }else{
     ctx.fillStyle=col;ctx.fill();
     ctx.strokeStyle=(isSel||isHov)?pal.selStroke:pal.nodeStroke;
     ctx.lineWidth=((isSel||isHov)?2.4:1.5)/Math.max(0.7,Math.sqrt(zoom));
     ctx.stroke();
    }

    if(n.is_dead){
     ctx.beginPath();ctx.arc(n.x,n.y,r+3,0,Math.PI*2);
     ctx.setLineDash([3/zoom,2.5/zoom]);ctx.strokeStyle='#ef4444';ctx.lineWidth=1.8/Math.max(0.7,Math.sqrt(zoom));ctx.stroke();
     ctx.setLineDash([]);
    }
    if(n._pinnedPos){
     ctx.beginPath();ctx.arc(n.x+r*0.72,n.y-r*0.72,3/Math.max(0.7,Math.sqrt(zoom)),0,Math.PI*2);
     ctx.fillStyle='#f59e0b';ctx.fill();
    }

    // 大节点中心首字徽章（主角/核心人物一眼识别）
    if(n.type==='人物'&&r*zoom>=12&&!dimmed){
     const ch1=String(n.graph_label||n.title||'').slice(0,1);
     ctx.fillStyle='#ffffff';
     ctx.font=`700 ${Math.max(9,r*0.86)}px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif`;
     ctx.textAlign='center';ctx.textBaseline='middle';
     ctx.fillText(ch1,n.x,n.y+0.5);
    }

    // 缩放渐隐标题阈值（悬停/选中/主角常亮）
    let textAlpha=1;
    if(!isHov&&!isSel&&!(hasSearch&&n._searchMatch)&&n.role_polarity!=='protagonist'){
     const thresh=cfg.display.textFade;
     const boost=Math.min(0.35,(n._visDeg||0)*0.03);
     textAlpha=Math.max(0,Math.min(1,(zoom+boost-(thresh-0.28))/0.35));
    }
    if(dimmed)textAlpha*=0.22;
    if(textAlpha>0.04){
     const fSize=Math.max(10.5,((isHov||isSel||n.role_polarity==='protagonist')?13:11.5)/Math.max(0.72,Math.sqrt(zoom)));
     ctx.font=`${(isHov||isSel||n.role_polarity==='protagonist')?'700':'550'} ${fSize}px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif`;
     ctx.textAlign='center';ctx.textBaseline='top';
     ctx.globalAlpha=textAlpha;
     const lblText=(n.is_dead?'☠ ':'')+(n.pinned?'📌 ':'')+(n.graph_label||n.title||'');
     const ty=n.y+r+5/Math.max(0.7,Math.sqrt(zoom));
     ctx.lineWidth=3.2/Math.max(0.7,Math.sqrt(zoom));
     ctx.strokeStyle=pal.labelStroke;
     ctx.lineJoin='round';
     ctx.strokeText(lblText,n.x,ty);
     ctx.fillStyle=pal.label;
     ctx.fillText(lblText,n.x,ty);
     if(n.role_badge&&(isHov||isSel||zoom>=0.92)){
      const subSize=Math.max(9,fSize*0.82);
      ctx.font=`600 ${subSize}px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif`;
      ctx.fillStyle=col;
      ctx.strokeText(n.role_badge,n.x,ty+fSize+2/Math.max(0.7,Math.sqrt(zoom)));
      ctx.fillText(n.role_badge,n.x,ty+fSize+2/Math.max(0.7,Math.sqrt(zoom)));
     }
    }
    ctx.restore();
   }
   ctx.restore();
  }

  function startLoop(){
   if(rafId||destroyed)return;
   const tick=()=>{
    rafId=0;
    if(destroyed)return;
    const runningPhysics=alpha>=0.004||(dragState&&dragState.kind==='node');
    if(runningPhysics)stepPhysics();
    pulsePhase+=0.05;
    renderFrame();
    if(runningPhysics||animState?.active||(!reducedMotion&&simNodes.some(n=>n.in_active_chain)&&hoverId)){
     rafId=requestAnimationFrame(tick);
    }
   };
   rafId=requestAnimationFrame(tick);
  }

  function reheat(level=0.72){
   alpha=Math.max(alpha,level);
   startLoop();
  }

  function hitTest(sx,sy){
   const w=screenToWorld(sx,sy);
   const animVisibleIds=animState?.active?new Set(animState.orderList.slice(0,animState.cursor)):null;
   for(let i=simNodes.length-1;i>=0;i--){
    const n=simNodes[i];
    if(animVisibleIds&&!animVisibleIds.has(n.id))continue;
    const r=Math.max(12/zoom,nodeRadius(n)+5/zoom);
    if(Math.hypot(w.x-n.x,w.y-n.y)<=r)return n;
   }
   return null;
  }

  function updateTooltip(node,sx,sy){
   if(!node||(dragState&&dragState.moved)||ctxMenu||relationModalOpen){tooltip.hidden=true;return}
   const stPairs=Object.entries(node.states||{}).slice(0,3);
   tooltip.hidden=false;
   tooltip.innerHTML=`<div class="studio-obs-tt-head"><strong>${esc(node.title)}</strong><span class="record-tag">${esc(node.role_badge||node.type)}</span></div>
    ${stPairs.length?`<div class="studio-obs-tt-states">${stPairs.map(([k,v])=>`<span>${esc(k)}：${esc(v)}</span>`).join('')}</div>`:''}
    ${node.excerpt?`<p>${esc(node.excerpt.slice(0,90))}</p>`:''}
    <small>${node._visDeg} 条连线${node.in_active_chain?' · 本章 AI 在线':''} · 单击聚焦 · 双击读笔记 · 右键菜单</small>`;
   const tw=tooltip.offsetWidth||260;
   const th=tooltip.offsetHeight||120;
   const left=Math.max(12,Math.min(width-tw-12,sx+16));
   const top=Math.max(54,Math.min(height-th-12,sy+14));
   tooltip.style.left=`${left}px`;tooltip.style.top=`${top}px`;
  }

  function renderInspector(){
   const n=selectedId?simById.get(selectedId):null;
   if(!n){inspector.hidden=true;inspector.innerHTML='';return}
   const inferredEdges=simEdges.filter(e=>e.inferred&&(e.from===n.id||e.to===n.id));
   const stBadges=Object.entries(n.states||{}).slice(0,3).map(([k,v])=>`<span class="studio-obs-insp-st">${esc(k)}:${esc(v)}</span>`).join('');
   inspector.hidden=false;
   inspector.innerHTML=`<div class="studio-obs-insp-info">
    <span class="record-tag">${esc(n.role_badge||n.type)}</span>
    <strong>${esc(n.title)}</strong>
    ${n.is_dead?'<span class="studio-obs-insp-dead">☠ 已亡故</span>':''}
    ${stBadges}
    <small>${n._visDeg} 条关联${n.in_active_chain?' · 🔥 本章 AI 在线':''}</small>
   </div>
   <div class="studio-obs-insp-actions">
    ${n.source_kind==='chapter'?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-insp-ch="${esc(n.source_id)}">✍️ 跳到正文</button>`:''}
    <button type="button" class="primary-btn studio-chain-mini-btn" data-insp-open>${n.source_kind==='unresolved'?'＋ 建双链笔记':'📝 读/改笔记'}</button>
    <button type="button" class="ghost-btn studio-chain-mini-btn" data-insp-local>🎯 只看TA关系圈</button>
    ${n.source_kind==='entity'?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-insp-rel>🔗 从TA拉线</button>`:''}
    ${inferredEdges.length?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-insp-promote title="将自动推导的语义关系正式写入全书关系账本">✓ 转正推导关系(${inferredEdges.length})</button>`:''}
    <button type="button" class="icon-btn" data-insp-clear aria-label="取消选中">×</button>
   </div>`;
   inspector.querySelector('[data-insp-open]')?.addEventListener('click',()=>{
    if(n.source_kind==='tag'){
     const tagQ='#'+String(n.title||'').replace(/^#/,'');
     cfg.searchQuery=tagQ;
     simNodes.forEach(sn=>{sn._searchMatch=matchQuery(sn,tagQ)});
     if(cfg.settingsOpen)renderDrawer();
     renderFrame();
     toast(`已按标签 ${tagQ} 筛选高亮相关节点`);
     return;
    }
    options.onOpenNote?.(n);
   });
   inspector.querySelector('[data-insp-ch]')?.addEventListener('click',()=>options.onOpenChapter?.(n.source_id));
   inspector.querySelector('[data-insp-local]')?.addEventListener('click',()=>{cfg.preset='local';buildVisibleGraph({preservePos:true});renderDrawer()});
   inspector.querySelector('[data-insp-rel]')?.addEventListener('click',()=>openRelationPopover(n.id));
   inspector.querySelector('[data-insp-clear]')?.addEventListener('click',()=>{selectedId='';renderInspector();renderFrame()});
   inspector.querySelector('[data-insp-promote]')?.addEventListener('click',async btnEv=>{
    const btn=btnEv.currentTarget;btn.disabled=true;
    try{
     let latestG=null;
     for(const ie of inferredEdges){
      const res=await authorJSON('/api/studio/wiki/relation',{
       method:'POST',headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state?.branch_id||'main'},
       body:JSON.stringify({from_entity_id:ie.from,to_entity_id:ie.to,relation_type:ie.label,note:'由图谱自动推导关系一键转正',chapter_id:chapter()?.id||''})
      });
      if(res?.graph)latestG=res.graph;
     }
     if(latestG){rawGraph=latestG;options.onGraphUpdated?.(latestG);buildVisibleGraph({preservePos:true});toast('已将推导关系正式写入全书关系账本 ✓')}
    }catch(err){btn.disabled=false;toast(`转正失败：${err.message}`)}
   });
  }

  function closeCtxMenu(){ctxMenu=null;ctxMenuEl.hidden=true;ctxMenuEl.innerHTML=''}
  function openCtxMenu(node,sx,sy){
   ctxMenu={node,x:sx,y:sy};
   tooltip.hidden=true;
   ctxMenuEl.hidden=false;
   ctxMenuEl.innerHTML=`
    <button type="button" role="menuitem" data-ctx-act="open">${node.source_kind==='unresolved'?'＋ 创建该双链笔记':'📝 打开双链笔记'}</button>
    <button type="button" role="menuitem" data-ctx-act="local">🎯 设为局部图谱中心</button>
    ${node.source_kind==='entity'?'<button type="button" role="menuitem" data-ctx-act="rel">🔗 从此节点拉线建关系</button>':''}
    ${node.editable&&node.source_kind!=='unresolved'?`<button type="button" role="menuitem" data-ctx-act="pin-ai">${node.pinned?'🔓 取消 AI 常驻记忆':'📌 设为 AI 常驻记忆'}</button>`:''}
    <button type="button" role="menuitem" data-ctx-act="pin-pos">${node._pinnedPos?'📍 释放画布坐标锁定':'📍 锁定当前画布位置'}</button>
    ${node.source_kind==='chapter'?'<button type="button" role="menuitem" data-ctx-act="jump-ch">✍️ 跳转到本章正文</button>':''}`;
   const mw=ctxMenuEl.offsetWidth||196;
   const mh=ctxMenuEl.offsetHeight||210;
   ctxMenuEl.style.left=`${Math.max(10,Math.min(width-mw-10,sx))}px`;
   ctxMenuEl.style.top=`${Math.max(48,Math.min(height-mh-10,sy))}px`;
   ctxMenuEl.querySelectorAll('[data-ctx-act]').forEach(btn=>btn.onclick=()=>{
    const act=btn.dataset.ctxAct;closeCtxMenu();
    if(act==='open'){
     if(node.source_kind==='tag'){
      const tagQ='#'+String(node.title||'').replace(/^#/,'');
      cfg.searchQuery=tagQ;
      simNodes.forEach(sn=>{sn._searchMatch=matchQuery(sn,tagQ)});
      if(cfg.settingsOpen)renderDrawer();
      renderFrame();
      toast(`已按标签 ${tagQ} 筛选高亮相关节点`);
     }else{
      options.onOpenNote?.(node);
     }
    }
    else if(act==='local'){selectedId=node.id;cfg.preset='local';buildVisibleGraph({preservePos:true});renderDrawer()}
    else if(act==='rel')openRelationPopover(node.id);
    else if(act==='pin-ai')options.onTogglePin?.(node);
    else if(act==='pin-pos'){
     if(node._pinnedPos){delete pins[node.id];node._pinnedPos=false;node.fx=null;node.fy=null;reheat(0.35)}
     else{pins[node.id]={x:Math.round(node.x),y:Math.round(node.y)};node._pinnedPos=true;node.fx=node.x;node.fy=node.y;renderFrame()}
     savePins(pins);
    }else if(act==='jump-ch')options.onOpenChapter?.(node.source_id);
   });
  }

  function openRelationPopover(preFromId=''){
   relationModalOpen=true;closeCtxMenu();tooltip.hidden=true;
   const entities=(rawGraph.nodes||[]).filter(n=>n.source_kind==='entity');
   const fromVal=preFromId||(selectedId&&selectedId.startsWith('entity:')?selectedId:(entities[0]?.id||''));
   const toVal=entities.find(e=>e.id!==fromVal)?.id||'';
   relationDraft={from:fromVal,to:toVal,type:'宿敌',note:''};
   const presets=['宿敌','死敌','初期强敌','搭档','盟友','师徒','亲属','恋人','所属势力','持有法宝','因果牵连'];
   const optHtml=sel=>entities.map(e=>`<option value="${esc(e.id)}" ${e.id===sel?'selected':''}>${esc(e.title)}（${esc(e.type)}）</option>`).join('');
   relPop.hidden=false;
   relPop.innerHTML=`<div class="studio-obs-rel-card">
    <div class="studio-obs-rel-head"><strong>🔗 在关系图谱中连线建关系</strong><button type="button" class="icon-btn" data-rel-close aria-label="关闭">×</button></div>
    <div class="studio-obs-rel-grid">
     <label><span>起点实体</span><select id="obsRelFrom">${optHtml(fromVal)}</select></label>
     <label><span>终点实体</span><select id="obsRelTo">${optHtml(toVal)}</select></label>
    </div>
    <div class="studio-obs-rel-presets">${presets.map(p=>`<button type="button" class="studio-tpl-pill" data-rel-preset="${esc(p)}" aria-pressed="${p==='宿敌'}">${esc(p)}</button>`).join('')}</div>
    <div class="studio-obs-rel-grid">
     <label><span>关系名称</span><input id="obsRelType" maxlength="24" value="宿敌" placeholder="例如：宿敌 / 暗恋 / 师徒"></label>
     <label><span>补充备注（可选）</span><input id="obsRelNote" maxlength="140" placeholder="如：青城山旧怨"></label>
    </div>
    <div class="studio-obs-rel-foot">
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-rel-close>取消</button>
     <button type="button" class="primary-btn studio-chain-mini-btn" data-rel-submit>✓ 立即连线并入账</button>
    </div>
   </div>`;
   const closeRel=()=>{relationModalOpen=false;relPop.hidden=true;relPop.innerHTML=''};
   relPop.querySelectorAll('[data-rel-close]').forEach(b=>b.onclick=closeRel);
   relPop.querySelectorAll('[data-rel-preset]').forEach(b=>b.onclick=()=>{
    const inp=relPop.querySelector('#obsRelType');if(inp)inp.value=b.dataset.relPreset;
    relPop.querySelectorAll('[data-rel-preset]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));
   });
   relPop.querySelector('[data-rel-submit]')?.addEventListener('click',async ev=>{
    const fId=relPop.querySelector('#obsRelFrom')?.value||'';
    const tId=relPop.querySelector('#obsRelTo')?.value||'';
    const rType=String(relPop.querySelector('#obsRelType')?.value||'').trim();
    const rNote=String(relPop.querySelector('#obsRelNote')?.value||'').trim();
    if(!fId||!tId||fId===tId)return toast('请选择两个不同的实体再连线');
    if(!rType)return toast('请填写关系名称');
    const btn=ev.currentTarget;btn.disabled=true;
    try{
     const res=await authorJSON('/api/studio/wiki/relation',{
      method:'POST',headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state?.branch_id||'main'},
      body:JSON.stringify({from_entity_id:fId,to_entity_id:tId,relation_type:rType,note:rNote,chapter_id:chapter()?.id||''})
     });
     if(res?.graph){rawGraph=res.graph;options.onGraphUpdated?.(res.graph);buildVisibleGraph({preservePos:true})}
     closeRel();
     toast(`已建立语义关系「${rType}」并实时同步至图谱 ✓`);
    }catch(err){btn.disabled=false;toast(`建立关系失败：${err.message}`)}
   });
  }

  function stopAnimation(){
   if(animState?.timer)clearInterval(animState.timer);
   if(animState?.endTimer)clearTimeout(animState.endTimer);
   animState=null;
   animBanner.hidden=true;
   container.querySelector('[data-obs-animate]')?.setAttribute('aria-pressed','false');
   renderFrame();
  }
  function toggleAnimation(){
   if(animState?.active){stopAnimation();return}
   const orderList=simNodes.slice().sort((a,b)=>(a.timeline_order||0)-(b.timeline_order||0)).map(n=>n.id);
   if(!orderList.length)return;
   animState={active:true,cursor:1,orderList,timer:0,endTimer:0};
   container.querySelector('[data-obs-animate]')?.setAttribute('aria-pressed','true');
   const stepAnim=()=>{
    if(!animState?.active||destroyed)return;
    const curN=simById.get(animState.orderList[animState.cursor-1]);
    animBanner.hidden=false;
    animBanner.innerHTML=`<span>▶ 剧情生长回放（${animState.cursor}/${animState.orderList.length}）：<strong>${esc(curN?.title||'')}</strong></span><button type="button" class="ghost-btn" data-stop-anim>停止</button>`;
    animBanner.querySelector('[data-stop-anim]').onclick=stopAnimation;
    renderFrame();
    if(animState.cursor>=animState.orderList.length){
     if(animState.timer){clearInterval(animState.timer);animState.timer=0}
     animState.endTimer=setTimeout(()=>{if(animState?.active)stopAnimation()},1200);
    }else{
     animState.cursor++;
    }
   };
   stepAnim();
   if(orderList.length>1&&animState?.active){
    animState.timer=setInterval(stepAnim,Math.max(220,Math.min(520,Math.round(4200/Math.max(4,orderList.length)))));
   }
   startLoop();
  }

  function renderDrawer(){
   const st=rawGraph.stats||{};
   drawer.innerHTML=`<div class="studio-obs-drawer-head"><strong>⚙ 图谱设置</strong><button type="button" class="icon-btn" data-obs-close-drawer aria-label="收起设置">×</button></div>
   <div class="studio-obs-drawer-body">
    <details open class="studio-obs-sec">
     <summary>🔍 过滤器 · Filters</summary>
     <div class="studio-obs-sec-body">
      <input type="search" class="studio-obs-input" data-obs-search value="${esc(cfg.searchQuery)}" placeholder="搜索词 / #标签 / type:人物 / role:反派">
      <label class="studio-obs-toggle"><span>显示孤立节点（Orphans: ${st.orphan_count||0}）</span><input type="checkbox" data-obs-f="showOrphans" ${cfg.filters.showOrphans?'checked':''}></label>
      <label class="studio-obs-toggle"><span>仅已建笔记（隐藏待建虚点: ${st.unresolved_count||0}）</span><input type="checkbox" data-obs-f="existingOnly" ${cfg.filters.existingOnly?'checked':''}></label>
      <label class="studio-obs-toggle"><span>显示标签节点（Tags: ${st.tag_node_count||0}）</span><input type="checkbox" data-obs-f="showTags" ${cfg.filters.showTags?'checked':''}></label>
      <label class="studio-obs-toggle"><span>显示章节节点</span><input type="checkbox" data-obs-f="showChapters" ${cfg.filters.showChapters?'checked':''}></label>
      <label class="studio-obs-toggle"><span>显示伏笔线索</span><input type="checkbox" data-obs-f="showPlots" ${cfg.filters.showPlots?'checked':''}></label>
      <label class="studio-obs-toggle"><span>显示「提及/出场」弱连线</span><input type="checkbox" data-obs-f="showMentions" ${cfg.filters.showMentions?'checked':''}></label>
     </div>
    </details>
    <details open class="studio-obs-sec">
     <summary>🎨 分组配色 · Groups</summary>
     <div class="studio-obs-sec-body">
      <div class="studio-obs-groups">${cfg.groups.map((g,idx)=>`<div class="studio-obs-group-row">
       <input type="color" value="${esc(g.color)}" data-obs-gc="${idx}" aria-label="分组颜色">
       <input type="text" class="studio-obs-input is-sm" value="${esc(g.query)}" data-obs-gq="${idx}" placeholder="搜索规则如 role:hostile">
       <button type="button" class="icon-btn" data-obs-gdel="${idx}" aria-label="删除分组">×</button>
      </div>`).join('')}</div>
      <button type="button" class="ghost-btn studio-chain-mini-btn" data-obs-gadd style="width:100%">＋ 新建染色分组</button>
     </div>
    </details>
    <details open class="studio-obs-sec">
     <summary>👁 显示 · Display</summary>
     <div class="studio-obs-sec-body">
      <label class="studio-obs-toggle"><span>方向箭头（Arrows）</span><input type="checkbox" data-obs-d-chk="arrows" ${cfg.display.arrows?'checked':''}></label>
      <label class="studio-obs-toggle"><span>关系文字胶囊（Labels）</span><input type="checkbox" data-obs-d-chk="edgeLabels" ${cfg.display.edgeLabels?'checked':''}></label>
      <label class="studio-obs-slider"><span>文字渐隐阈值 <em>${cfg.display.textFade.toFixed(2)}</em></span><input type="range" min="0.25" max="1.55" step="0.05" value="${cfg.display.textFade}" data-obs-d-rng="textFade"></label>
      <label class="studio-obs-slider"><span>节点大小 <em>${cfg.display.nodeSize.toFixed(1)}x</em></span><input type="range" min="0.6" max="1.8" step="0.1" value="${cfg.display.nodeSize}" data-obs-d-rng="nodeSize"></label>
      <label class="studio-obs-slider"><span>连线粗细 <em>${cfg.display.linkThickness.toFixed(1)}x</em></span><input type="range" min="0.5" max="2.2" step="0.1" value="${cfg.display.linkThickness}" data-obs-d-rng="linkThickness"></label>
      <button type="button" class="primary-btn studio-chain-mini-btn" data-obs-d-anim style="width:100%">▶ 播放剧情生长延时动画</button>
     </div>
    </details>
    <details class="studio-obs-sec">
     <summary>🧲 物理作用力 · Forces</summary>
     <div class="studio-obs-sec-body">
      <label class="studio-obs-slider"><span>向心力 Center <em>${cfg.forces.centerForce.toFixed(2)}</em></span><input type="range" min="0.04" max="0.90" step="0.02" value="${cfg.forces.centerForce}" data-obs-force="centerForce"></label>
      <label class="studio-obs-slider"><span>排斥力 Repel <em>${Math.round(cfg.forces.repelForce)}</em></span><input type="range" min="140" max="1300" step="20" value="${cfg.forces.repelForce}" data-obs-force="repelForce"></label>
      <label class="studio-obs-slider"><span>连线拉力 Link <em>${cfg.forces.linkForce.toFixed(2)}</em></span><input type="range" min="0.05" max="0.90" step="0.02" value="${cfg.forces.linkForce}" data-obs-force="linkForce"></label>
      <label class="studio-obs-slider"><span>连线距离 Dist <em>${Math.round(cfg.forces.linkDistance)}</em></span><input type="range" min="65" max="240" step="5" value="${cfg.forces.linkDistance}" data-obs-force="linkDistance"></label>
      <button type="button" class="ghost-btn studio-chain-mini-btn" data-obs-reset-forces style="width:100%">↻ 恢复默认物理参数</button>
     </div>
    </details>
   </div>`;

   drawer.querySelector('[data-obs-close-drawer]').onclick=()=>setDrawerOpen(false);
   drawer.querySelector('[data-obs-search]')?.addEventListener('input',e=>{
    cfg.searchQuery=e.target.value;
    const hasQ=Boolean(cfg.searchQuery.trim());
    simNodes.forEach(n=>{n._searchMatch=!hasQ||matchQuery(n,cfg.searchQuery)});
    renderFrame();
   });
   drawer.querySelectorAll('[data-obs-f]').forEach(cb=>cb.onchange=()=>{
    cfg.filters[cb.dataset.obsF]=cb.checked;saveConfig(cfg);buildVisibleGraph({preservePos:true});
   });
   drawer.querySelectorAll('[data-obs-gc]').forEach(inp=>inp.oninput=()=>{
    const i=Number(inp.dataset.obsGc);if(cfg.groups[i]){cfg.groups[i].color=inp.value;saveConfig(cfg);renderFrame()}
   });
   drawer.querySelectorAll('[data-obs-gq]').forEach(inp=>inp.oninput=()=>{
    const i=Number(inp.dataset.obsGq);if(cfg.groups[i]){cfg.groups[i].query=inp.value;saveConfig(cfg);renderFrame()}
   });
   drawer.querySelectorAll('[data-obs-gdel]').forEach(btn=>btn.onclick=()=>{
    cfg.groups.splice(Number(btn.dataset.obsGdel),1);saveConfig(cfg);renderDrawer();renderFrame();
   });
   drawer.querySelector('[data-obs-gadd]').onclick=()=>{
    cfg.groups.push({id:`g-${Date.now()}`,query:'',label:'新分组',color:'#ec4899'});
    saveConfig(cfg);renderDrawer();
   };
   drawer.querySelectorAll('[data-obs-d-chk]').forEach(cb=>cb.onchange=()=>{
    cfg.display[cb.dataset.obsDChk]=cb.checked;saveConfig(cfg);renderFrame();
   });
   drawer.querySelectorAll('[data-obs-d-rng]').forEach(rng=>rng.oninput=()=>{
    const k=rng.dataset.obsDRng;cfg.display[k]=Number(rng.value);
    const em=rng.closest('label')?.querySelector('em');if(em)em.textContent=k==='textFade'?cfg.display[k].toFixed(2):`${cfg.display[k].toFixed(1)}x`;
    saveConfig(cfg);renderFrame();
   });
   drawer.querySelector('[data-obs-d-anim]').onclick=toggleAnimation;
   drawer.querySelectorAll('[data-obs-force]').forEach(rng=>rng.oninput=()=>{
    const k=rng.dataset.obsForce;cfg.forces[k]=Number(rng.value);
    const em=rng.closest('label')?.querySelector('em');if(em)em.textContent=(k==='repelForce'||k==='linkDistance')?String(Math.round(cfg.forces[k])):cfg.forces[k].toFixed(2);
    saveConfig(cfg);reheat(0.65);
   });
   drawer.querySelector('[data-obs-reset-forces]').onclick=()=>{
    cfg.forces=DEFAULT_CONFIG().forces;saveConfig(cfg);renderDrawer();reheat(0.85);
   };
  }

  // 顶部与左下控制事件绑定
  container.querySelectorAll('[data-obs-preset]').forEach(btn=>btn.onclick=()=>{
   cfg.preset=btn.dataset.obsPreset;
   buildVisibleGraph({preservePos:true});
   fitView(true);
  });
  container.querySelector('[data-obs-local-depth]')?.addEventListener('input',e=>{
   cfg.localDepth=Number(e.target.value);
   const span=container.querySelector('[data-obs-depth-val]');if(span)span.textContent=`${cfg.localDepth}跳`;
   saveConfig(cfg);buildVisibleGraph({preservePos:true});
  });
  container.querySelector('[data-obs-local-dir]')?.addEventListener('change',e=>{
   cfg.localDirection=e.target.value;saveConfig(cfg);buildVisibleGraph({preservePos:true});
  });
  container.querySelector('[data-obs-new-rel]')?.addEventListener('click',()=>openRelationPopover());
  container.querySelector('[data-obs-open-full]')?.addEventListener('click',()=>options.onOpenFullModal?.());
  container.querySelector('[data-obs-animate]')?.addEventListener('click',toggleAnimation);
  container.querySelector('[data-obs-toggle-settings]')?.addEventListener('click',()=>{
   setDrawerOpen(!cfg.settingsOpen);
   if(cfg.settingsOpen)renderDrawer();
  });
  container.querySelector('[data-obs-fullscreen]')?.addEventListener('click',e=>{
   fullscreen=!fullscreen;
   shell.classList.toggle('is-fullscreen',fullscreen);
   e.currentTarget.setAttribute('aria-pressed',String(fullscreen));
   setTimeout(()=>{resizeCanvas();fitView(true)},40);
  });
  container.querySelector('[data-obs-zoom="in"]').onclick=()=>{zoom=Math.min(2.6,zoom*1.2);if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;renderFrame()};
  container.querySelector('[data-obs-zoom="out"]').onclick=()=>{zoom=Math.max(0.32,zoom/1.2);if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;renderFrame()};
  container.querySelector('[data-obs-fit]').onclick=()=>fitView(true);
  container.querySelector('[data-obs-reheat]').onclick=()=>{
   simNodes.forEach(n=>{if(!n._pinnedPos){n.fx=null;n.fy=null}});
   reheat(0.95);
   setTimeout(()=>fitView(true),420);
  };

  // 画布鼠标/触摸/滚轮/右键/键盘全交互
  canvas.addEventListener('pointerdown',e=>{
   if(e.button===2)return;
   closeCtxMenu();
   const rect=canvas.getBoundingClientRect();
   const sx=e.clientX-rect.left,sy=e.clientY-rect.top;
   const hit=hitTest(sx,sy);
   canvas.setPointerCapture?.(e.pointerId);
   if(hit){
    dragState={kind:'node',node:hit,startX:e.clientX,startY:e.clientY,moved:false,wasPinned:hit._pinnedPos};
    hit.fx=hit.x;hit.fy=hit.y;
    reheat(0.5);
   }else{
    dragState={kind:'pan',startX:e.clientX,startY:e.clientY,startPanX:panX,startPanY:panY,moved:false};
   }
  });
  canvas.addEventListener('pointermove',e=>{
   const rect=canvas.getBoundingClientRect();
   const sx=e.clientX-rect.left,sy=e.clientY-rect.top;
   pointerPos={x:sx,y:sy};
   if(dragState){
    const dist=Math.hypot(e.clientX-dragState.startX,e.clientY-dragState.startY);
    if(dist>4)dragState.moved=true;
    if(dragState.kind==='node'){
     const w=screenToWorld(sx,sy);
     dragState.node.fx=w.x;dragState.node.fy=w.y;
     dragState.node.x=w.x;dragState.node.y=w.y;
     tooltip.hidden=true;
     reheat(0.45);
    }else if(dragState.kind==='pan'){
     panX=dragState.startPanX+(e.clientX-dragState.startX);
     panY=dragState.startPanY+(e.clientY-dragState.startY);
     renderFrame();
    }
    return;
   }
   const hit=hitTest(sx,sy);
   const nextHover=hit?hit.id:'';
   canvas.style.cursor=hit?'grab':'default';
   if(nextHover!==hoverId){
    hoverId=nextHover;
    renderFrame();
   }
   updateTooltip(hit,sx,sy);
  });
  const onPointerUp=e=>{
   if(!dragState)return;
   const snap=dragState;dragState=null;
   try{canvas.releasePointerCapture?.(e.pointerId)}catch{}
   if(snap.kind==='node'){
    if(snap.moved){
     if(snap.wasPinned){
      pins[snap.node.id]={x:Math.round(snap.node.x),y:Math.round(snap.node.y)};savePins(pins);
     }else{
      snap.node.fx=null;snap.node.fy=null;
     }
     reheat(0.35);
    }else{
     if(!snap.wasPinned){snap.node.fx=null;snap.node.fy=null}
     selectedId=selectedId===snap.node.id?'':snap.node.id;
     options.onSelectNode?.(selectedId?snap.node:null);
     renderInspector();
     renderFrame();
    }
   }else if(snap.kind==='pan'&&!snap.moved){
    if(selectedId){selectedId='';options.onSelectNode?.(null);renderInspector();renderFrame()}
   }
  };
  canvas.addEventListener('pointerup',onPointerUp);
  canvas.addEventListener('pointercancel',onPointerUp);
  canvas.addEventListener('pointerleave',()=>{if(!dragState){hoverId='';tooltip.hidden=true;renderFrame()}});
  canvas.addEventListener('dblclick',e=>{
   const rect=canvas.getBoundingClientRect();
   const hit=hitTest(e.clientX-rect.left,e.clientY-rect.top);
   if(!hit)return;
   if(hit.source_kind==='tag'){
    const tagQ='#'+String(hit.title||'').replace(/^#/,'');
    cfg.searchQuery=tagQ;
    simNodes.forEach(sn=>{sn._searchMatch=matchQuery(sn,tagQ)});
    if(cfg.settingsOpen)renderDrawer();
    renderFrame();
    toast(`已按标签 ${tagQ} 筛选高亮相关节点`);
    return;
   }
   options.onOpenNote?.(hit);
  });
  canvas.addEventListener('contextmenu',e=>{
   e.preventDefault();
   const rect=canvas.getBoundingClientRect();
   const sx=e.clientX-rect.left,sy=e.clientY-rect.top;
   const hit=hitTest(sx,sy);
   if(hit){selectedId=hit.id;renderInspector();renderFrame();openCtxMenu(hit,sx,sy)}
   else closeCtxMenu();
  });
  canvas.addEventListener('wheel',e=>{
   e.preventDefault();
   const rect=canvas.getBoundingClientRect();
   const sx=e.clientX-rect.left,sy=e.clientY-rect.top;
   const before=screenToWorld(sx,sy);
   const factor=e.deltaY<0?1.12:0.89;
   zoom=Math.max(0.32,Math.min(2.6,zoom*factor));
   panX=sx-width/2-before.x*zoom;
   panY=sy-height/2-before.y*zoom;
   if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;
   renderFrame();
  },{passive:false});
  canvas.addEventListener('keydown',e=>{
   if(e.key==='+'||e.key==='='){zoom=Math.min(2.6,zoom*1.15);if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;renderFrame()}
   else if(e.key==='-'){zoom=Math.max(0.32,zoom/1.15);if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;renderFrame()}
   else if(e.key==='0'){fitView(true)}
  });

  const onDocPointerDown=e=>{
   if(ctxMenu&&!ctxMenuEl.contains(e.target))closeCtxMenu();
  };
  document.addEventListener('pointerdown',onDocPointerDown);
  const ro=typeof ResizeObserver!=='undefined'?new ResizeObserver(()=>resizeCanvas()):null;
  ro?.observe(stage);
  const themeMo=new MutationObserver(()=>renderFrame());
  themeMo.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});

  const handleEscape=()=>{
   if(ctxMenu){closeCtxMenu();return true}
   if(relationModalOpen){relationModalOpen=false;relPop.hidden=true;relPop.innerHTML='';return true}
   if(cfg.settingsOpen){setDrawerOpen(false);return true}
   if(fullscreen){fullscreen=false;shell.classList.remove('is-fullscreen');container.querySelector('[data-obs-fullscreen]')?.setAttribute('aria-pressed','false');setTimeout(()=>{resizeCanvas();fitView(true)},40);return true}
   if(selectedId){selectedId='';options.onSelectNode?.(null);renderInspector();renderFrame();return true}
   return false;
  };
  shell.addEventListener('keydown',e=>{
   if(e.key==='Escape'&&handleEscape()){e.preventDefault();e.stopPropagation()}
  });

  resizeCanvas();
  renderDrawer();
  buildVisibleGraph({preservePos:false});

  return {
   handleEscape,
   updateGraph(nextG,nextSel=''){
    rawGraph=nextG||{nodes:[],edges:[],stats:{}};
    if(nextSel)selectedId=nextSel;
    buildVisibleGraph({preservePos:true});
    if(cfg.settingsOpen)renderDrawer();
   },
   destroy(){
    destroyed=true;
    stopAnimation();
    if(rafId)cancelAnimationFrame(rafId);
    document.removeEventListener('pointerdown',onDocPointerDown);
    ro?.disconnect();
    themeMo.disconnect();
   }
  };
 }
 return {mount};
})();
globalThis.MoyuStudioObsidianGraph=MoyuStudioObsidianGraph;

async function authorOpenChainMemoryModal({initialNodeId='',initialMode='graph'}={}){
 if(!backendOnline||location.protocol==='file:')return toast('请先连接本机服务后再打开记忆中枢');
 authorChainModalClose?.();
 document.querySelector('.studio-chain-backdrop')?.remove();
 const wrap=document.createElement('div');
 wrap.className='modal-backdrop studio-chain-backdrop';
 const pid=requestedProject,bid=state?.branch_id||'main';
 const headers={'X-Moyu-Project':pid,'X-Moyu-Branch':bid};
 let graph=authorChainGraphCache||{nodes:[],edges:[],stats:{}};
 let selectedId=initialNodeId||'';
 let centerMode=initialMode==='graph'?'graph':'note'; // 'note' | 'graph'
 let editMode=false;
 let filterType='all';
 let searchQ='';
 let historyStack=[];
 let loading=true;
 let saving=false;
 let draftNote=null;
 let errorMsg='';
 let activeGraphInst=null;
 let fetchSeq=0;
 const alive=()=>wrap.isConnected&&requestedProject===pid&&(state?.branch_id||'main')===bid;
 const destroyGraph=()=>{if(activeGraphInst){try{activeGraphInst.destroy()}catch{}activeGraphInst=null}};
 const close=()=>{destroyGraph();document.removeEventListener('keydown',onEsc);if(authorChainModalClose===close)authorChainModalClose=null;wrap.remove()};
 const onEsc=e=>{
  if(e.key!=='Escape'||saving)return;
  if(centerMode==='graph'&&activeGraphInst?.handleEscape?.())return;
  close();
 };
 authorChainModalClose=close;
 document.addEventListener('keydown',onEsc);

 const getNode=id=>(graph.nodes||[]).find(n=>n.id===id)||null;
 const selectNode=(id,{pushHistory=true,openEdit=false}={})=>{
  if(pushHistory&&selectedId&&selectedId!==id)historyStack.push(selectedId);
  selectedId=id;
  draftNote=null;
  editMode=openEdit;
  if(centerMode==='graph'&&openEdit)centerMode='note';
  renderChain();
 };

 async function fetchGraph(silent=false){
  const seq=++fetchSeq;
  if(!silent){loading=true;renderChain()}
  try{
   const cid=chapter()?.id||'';
   const qs=cid?`?chapter_id=${encodeURIComponent(cid)}`:'';
   const res=await authorJSON('/api/studio/wiki/graph'+qs,{headers});
   if(seq!==fetchSeq||!alive())return;
   graph=res||{nodes:[],edges:[],stats:{}};
   authorChainGraphCache=graph;
   if(!selectedId||!getNode(selectedId)){
    const firstActive=(graph.nodes||[]).find(n=>n.in_active_chain&&n.source_kind!=='chapter')||(graph.nodes||[])[0];
    selectedId=firstActive?firstActive.id:'';
   }
   loading=false;errorMsg='';
   renderChain();
   void authorRefreshTopChainBadge(true);
  }catch(err){
   if(seq!==fetchSeq||!alive())return;
   loading=false;errorMsg=err.message||'读取记忆中枢图谱失败';
   renderChain();
  }
 }

 async function toggleNodePin(node){
  if(!node||!node.editable||node.source_kind==='unresolved')return;
  try{
   const res=await authorJSON('/api/studio/wiki/note',{
    method:'POST',headers,
    body:JSON.stringify({
     note_id:node.note_id||'',
     source_entity_id:node.source_kind==='entity'?node.source_id:'',
     title:node.title,type:node.type||'笔记',aliases:node.aliases||[],
     markdown_body:node.markdown_body||'',pinned:!node.pinned
    })
   });
   if(res?.graph){graph=res.graph;authorChainGraphCache=graph}
   if(centerMode==='graph'&&activeGraphInst)activeGraphInst.updateGraph(graph,selectedId);
   else renderChain();
   void authorRefreshTopChainBadge(true);
   toast(!node.pinned?`已将 [[${node.title}]] 设为 AI 常驻记忆 📌`:`已取消 [[${node.title}]] 的常驻记忆`);
  }catch(err){toast(`操作失败：${err.message}`)}
 }

 async function saveCurrentNote(){
  if(saving)return;
  const titleEl=wrap.querySelector('#wikiEditTitle');
  const typeEl=wrap.querySelector('#wikiEditType');
  const aliasEl=wrap.querySelector('#wikiEditAliases');
  const bodyEl=wrap.querySelector('#wikiEditBody');
  const pinEl=wrap.querySelector('#wikiEditPinned');
  const titleVal=String(titleEl?.value||'').trim();
  const typeVal=typeEl?.value||'笔记';
  const aliasStr=String(aliasEl?.value||'');
  const bodyVal=String(bodyEl?.value||'');
  const pinVal=Boolean(pinEl?.checked);
  const cur=draftNote||getNode(selectedId);
  draftNote={
   ...(cur||{id:'',note_id:'',source_kind:'custom_note',outlinks:[],backlinks:[],editable:true}),
   title:titleVal,type:typeVal,
   aliases:aliasStr.split(/[,，、]+/).map(s=>s.trim()).filter(Boolean),
   markdown_body:bodyVal,pinned:pinVal
  };
  if(!titleVal){errorMsg='笔记标题不能为空';renderChain();return}
  saving=true;errorMsg='';renderChain();
  try{
   const res=await authorJSON('/api/studio/wiki/note',{
    method:'POST',headers,
    body:JSON.stringify({
     note_id:cur?.note_id||'',
     source_entity_id:cur?.source_kind==='entity'?cur.source_id:'',
     title:titleVal,
     type:typeVal,
     aliases:aliasStr,
     markdown_body:bodyVal,
     pinned:pinVal
    })
   });
   if(!alive())return;
   if(res?.graph){graph=res.graph;authorChainGraphCache=graph}
   selectedId=res?.note?.id||selectedId;
   draftNote=null;editMode=false;saving=false;
   renderChain();
   void authorRefreshTopChainBadge(true);
   toast(`已保存双链笔记 [[${titleVal}]]，长篇记忆图谱已实时同步`);
  }catch(err){
   if(!alive())return;
   saving=false;errorMsg=err.message||'保存失败';renderChain();
  }
 }

 async function exportVaultZip(){
  try{
   toast('正在打包记忆中枢库（.md 双链笔记 / .canvas 图谱 / .base 总表）…');
   const res=await authorJSON('/api/studio/wiki/export-vault',{method:'POST',headers,body:'{}'});
   if(!res?.data_base64)throw new Error('导出返回为空');
   const bin=atob(res.data_base64);
   const bytes=new Uint8Array(bin.length);
   for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
   const blob=new Blob([bytes],{type:'application/zip'});
   const url=URL.createObjectURL(blob);
   const a=document.createElement('a');a.href=url;a.download=res.filename||'墨屿记忆中枢库.zip';
   document.body.append(a);a.click();a.remove();
   setTimeout(()=>URL.revokeObjectURL(url),60000);
   toast(`已导出记忆中枢库（${res.notes||0} 篇双链笔记 · ${res.links||0} 条连线 · 含 .canvas 图谱与 .base 总表）`);
  }catch(err){toast(`导出失败：${err.message}`)}
 }

 function renderChain(){
  destroyGraph();
  const nodes=Array.isArray(graph.nodes)?graph.nodes:[];
  const st=graph.stats||{};
  const nodeByTitle=new Map();
  nodes.forEach(n=>{
   nodeByTitle.set(String(n.title||'').toLowerCase(),n);
   (n.aliases||[]).forEach(al=>nodeByTitle.set(String(al||'').toLowerCase(),n));
  });
  const q=searchQ.trim().toLowerCase();
  const filtered=nodes.filter(n=>{
   if(filterType==='online'&&!n.in_active_chain)return false;
   if(filterType==='pinned'&&!n.pinned)return false;
   if(filterType==='world'&&!['世界观','规则','势力','地点','物品'].includes(n.type))return false;
   if(['人物','伏笔','章节'].includes(filterType)&&n.type!==filterType)return false;
   if(!q)return true;
   return String(n.title||'').toLowerCase().includes(q)
    ||(n.aliases||[]).some(a=>String(a).toLowerCase().includes(q))
    ||(n.tags||[]).some(t=>String(t).toLowerCase().includes(q))
    ||String(n.markdown_body||'').toLowerCase().includes(q);
  });
  const cur=draftNote||getNode(selectedId);
  const filterTabs=[
   ['all',`全部 (${nodes.length})`],
   ['online',`🔥 本章在线 (${st.active_chain_count||0})`],
   ['pinned',`📌 常驻 (${st.pinned_count||0})`],
   ['人物','人物'],
   ['world','世界/规则'],
   ['伏笔','伏笔'],
   ['章节','章节']
  ];
  const quickInsertNodes=nodes.filter(n=>n.source_kind!=='chapter'&&n.title!==cur?.title).slice(0,12);
  const isGraphMode=centerMode==='graph';
  let centerHtml='';
  if(loading){
   centerHtml='<div class="studio-chain-loading">正在构建全书记忆中枢关系图谱…</div>';
  }else if(isGraphMode){
   centerHtml='<div id="studioObsGraphHost" class="studio-obs-host"></div>';
  }else if(cur){
   const stateEntries=Object.entries(cur.states||{});
   const propEntries=Object.entries(cur.properties||{}).filter(([k])=>!['aliases','tags','type'].includes(k));
   centerHtml=`<div class="studio-chain-center-head">
    <div class="studio-chain-breadcrumb">
     ${historyStack.length?'<button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-back>← 返回</button>':''}
     <span class="record-tag">${esc(cur.role_badge||cur.type||'笔记')}</span>
     <h3>${esc(cur.title||'新建双链笔记')}</h3>
     ${cur.in_active_chain?`<span class="studio-chain-online-badge">● 本章 AI 记忆在线（${cur.hop>=0?cur.hop:0} 跳关联）</span>`:''}
    </div>
    <div class="studio-chain-note-actions">
     ${cur.source_kind==='chapter'?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-open-chapter="${esc(cur.source_id)}">✍️ 跳到本章正文</button>`:''}
     ${cur.editable&&!editMode?'<button type="button" class="primary-btn studio-chain-mini-btn" data-wiki-edit-toggle>✏️ 编辑双链</button>':''}
     ${editMode?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-edit-cancel>取消</button><button type="button" class="primary-btn studio-chain-mini-btn" data-wiki-save ${saving?'disabled':''}>💾 保存并刷新双链</button>`:''}
    </div>
   </div>
   ${editMode?`<div class="studio-chain-editor-box">
    <div class="studio-chain-edit-row">
     <label><span>笔记标题</span><input id="wikiEditTitle" maxlength="80" value="${esc(cur.title||'')}" placeholder="例如：玄岳宗禁地规则 / 主角隐藏底牌"></label>
     <label><span>类型</span><select id="wikiEditType">${['人物','世界观','规则','势力','地点','物品','伏笔','事件','笔记'].map(t=>`<option value="${t}" ${cur.type===t?'selected':''}>${t}</option>`).join('')}</select></label>
     <label><span>别名（逗号分隔）</span><input id="wikiEditAliases" maxlength="120" value="${esc((cur.aliases||[]).join('，'))}" placeholder="如：老祖、黑衣人"></label>
    </div>
    <label class="studio-chain-pin-check"><input type="checkbox" id="wikiEditPinned" ${cur.pinned?'checked':''}><span>📌 常驻记忆（无论写到第几百章，这条核心设定/规则永远在线注入给 AI）</span></label>
    ${quickInsertNodes.length?`<div class="studio-chain-insert-bar"><span>快速插入双链：</span>${quickInsertNodes.map(n=>`<button type="button" class="studio-wikilink-chip is-resolved" data-wiki-insert="[[${esc(n.title)}]]">＋ [[${esc(n.title)}]]</button>`).join('')}</div>`:''}
    <textarea id="wikiEditBody" class="studio-chain-textarea" rows="12" placeholder="支持标准 Markdown 双链：用 [[人物或设定名]] 建立双向关联、#标签 分类、> [!warning] 写核心红线…">${esc(cur.markdown_body||'')}</textarea>
   </div>`:`<div class="studio-chain-reader">
    <div class="studio-chain-props-bar">
     ${cur.pinned?'<span class="studio-chain-prop-pill is-pin">📌 常驻记忆（AI 必读）</span>':''}
     ${(cur.aliases||[]).length?`<span class="studio-chain-prop-pill">别名：${esc(cur.aliases.join(' / '))}</span>`:''}
     ${stateEntries.map(([k,v])=>`<span class="studio-chain-prop-pill is-state">${esc(k)}：${esc(v)}</span>`).join('')}
     ${propEntries.slice(0,5).map(([k,v])=>`<span class="studio-chain-prop-pill">${esc(k)}：${esc(typeof v==='object'?JSON.stringify(v):String(v))}</span>`).join('')}
     ${(cur.tags||[]).map(t=>`<span class="studio-wiki-tag">#${esc(t)}</span>`).join('')}
    </div>
    <div class="studio-chain-md-view">${authorRenderObsidianMarkdownHtml(cur.markdown_body,nodeByTitle)}</div>
   </div>`}`;
  }else{
   centerHtml='<div class="studio-chain-empty">请从左侧选择一个节点，或点击「＋ 新建双链笔记」。</div>';
  }

  const outlinks=cur?.outlinks||[];
  const backlinks=cur?.backlinks||[];
  const rightHtml=cur?`<div class="studio-chain-side-section">
   <h4>🔗 反向链接 · Backlinks (${backlinks.length})</h4>
   ${backlinks.length?`<ul class="studio-chain-link-list">${backlinks.map(bl=>`<li><button type="button" class="studio-chain-link-item" data-wiki-select="${esc(bl.id)}">
    <div class="studio-chain-link-top"><strong>[[${esc(bl.title)}]]</strong><span class="record-tag">${esc(bl.label||bl.type)}</span></div>
    ${bl.snippet?`<small>${esc(bl.snippet)}</small>`:''}
   </button></li>`).join('')}</ul>`:'<p class="studio-chain-empty-sm">暂无其他笔记或章节链接到此节点。</p>'}
  </div>
  <div class="studio-chain-side-section">
   <h4>↗ 关联出链 · Outlinks (${outlinks.length})</h4>
   ${outlinks.length?`<div class="studio-chain-out-chips">${outlinks.map(ol=>`<button type="button" class="studio-wikilink-chip is-resolved" data-wiki-select="${esc(ol.id)}">[[${esc(ol.title)}]] <small>${esc(ol.label||'')}</small></button>`).join('')}</div>`:'<p class="studio-chain-empty-sm">在笔记里写入 [[其他节点名]] 即可建立双向链接。</p>'}
  </div>`:'<p class="studio-chain-empty-sm">选中任意节点查看它的双向链接脉络。</p>';

  wrap.innerHTML=`<div class="modal studio-chain-modal${isGraphMode?' is-graph-mode':''}" role="dialog" aria-modal="true" aria-label="记忆中枢">
   <div class="studio-chain-topbar">
    <div class="studio-chain-brand">
     <span class="studio-chain-dot"></span>
     <div>
      <h3>🕸 记忆中枢</h3>
      <p>全书 ${st.total_nodes||0} 节点 · ${st.total_edges||0} 条双链 · 语义关系 ${(st.explicit_relation_count||0)+(st.inferred_relation_count||0)} 条 · 本章 AI 在线 ${st.active_chain_count||0} 节点</p>
     </div>
    </div>
    <div class="studio-chain-top-tools">
     <div class="studio-v34-channel-seg">
      <button type="button" class="studio-v34-chan-btn${isGraphMode?' is-active':''}" data-wiki-mode="graph">🌌 关系图谱</button>
      <button type="button" class="studio-v34-chan-btn${!isGraphMode?' is-active':''}" data-wiki-mode="note">📝 双链笔记</button>
     </div>
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-digest-cur title="从当前章节正文提炼人物状态、关系与伏笔写入记忆中枢">🧠 提炼本章入库</button>
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-new>＋ 新建双链笔记</button>
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-export title="导出标准 Markdown 记忆库（含 .md 双链笔记 + .canvas 图谱 + .base 总表）">📦 导出记忆库</button>
     <button type="button" class="icon-btn" data-wiki-close aria-label="关闭记忆中枢">×</button>
    </div>
   </div>
   ${errorMsg?`<p class="form-error" style="margin:0 16px">${esc(errorMsg)}</p>`:''}
   <div class="studio-chain-layout${isGraphMode?' is-full-graph':''}">
    ${isGraphMode?'':`<aside class="studio-chain-left">
     <input id="wikiSearchInput" class="studio-chain-search" type="search" value="${esc(searchQ)}" placeholder="搜人物 / [[双链]] / #标签 / 伏笔…">
     <div class="studio-chain-filters">${filterTabs.map(([k,lb])=>`<button type="button" class="studio-tpl-pill" data-wiki-filter="${k}" aria-pressed="${filterType===k}">${esc(lb)}</button>`).join('')}</div>
     <div class="studio-chain-node-list">${filtered.map(n=>`<button type="button" class="studio-chain-node-row${n.id===selectedId&&!draftNote?' is-active':''}" data-wiki-select="${esc(n.id)}">
      <div class="studio-chain-node-row-top">
       <span class="studio-chain-node-name">${n.pinned?'📌 ':''}${esc(n.title)}</span>
       ${n.in_active_chain?'<span class="studio-chain-live-tag" title="当前章 AI 记忆在线">在线</span>':''}
      </div>
      <div class="studio-chain-node-row-meta"><span>${esc(n.role_badge||n.type)}</span><span>${n.degree||0} 链接</span></div>
     </button>`).join('')||'<p class="studio-chain-empty-sm">没有匹配的节点</p>'}</div>
    </aside>`}
    <section class="studio-chain-center${isGraphMode?' is-graph-stage':''}" aria-label="记忆中枢主工作区">${centerHtml}</section>
    ${isGraphMode?'':`<aside class="studio-chain-right">${rightHtml}</aside>`}
   </div>
  </div>`;

  const renderNodeListHtml=()=>{
   const qNow=searchQ.trim().toLowerCase();
   const list=nodes.filter(n=>{
    if(filterType==='online'&&!n.in_active_chain)return false;
    if(filterType==='pinned'&&!n.pinned)return false;
    if(filterType==='world'&&!['世界观','规则','势力','地点','物品'].includes(n.type))return false;
    if(['人物','伏笔','章节'].includes(filterType)&&n.type!==filterType)return false;
    if(!qNow)return true;
    return String(n.title||'').toLowerCase().includes(qNow)
     ||(n.aliases||[]).some(a=>String(a).toLowerCase().includes(qNow))
     ||(n.tags||[]).some(t=>String(t).toLowerCase().includes(qNow))
     ||String(n.markdown_body||'').toLowerCase().includes(qNow);
   });
   return list.map(n=>`<button type="button" class="studio-chain-node-row${n.id===selectedId&&!draftNote?' is-active':''}" data-wiki-select="${esc(n.id)}">
    <div class="studio-chain-node-row-top">
     <span class="studio-chain-node-name">${n.pinned?'📌 ':''}${esc(n.title)}</span>
     ${n.in_active_chain?'<span class="studio-chain-live-tag" title="当前章 AI 记忆在线">在线</span>':''}
    </div>
    <div class="studio-chain-node-row-meta"><span>${esc(n.role_badge||n.type)}</span><span>${n.degree||0} 链接</span></div>
   </button>`).join('')||'<p class="studio-chain-empty-sm">没有匹配的节点</p>';
  };
  const bindNodeListClicks=()=>{
   wrap.querySelectorAll('.studio-chain-node-list [data-wiki-select]').forEach(b=>b.onclick=()=>selectNode(b.dataset.wikiSelect));
  };

  wrap.querySelector('[data-wiki-close]')?.addEventListener('click',close);
  wrap.querySelectorAll('[data-wiki-mode]').forEach(b=>b.onclick=()=>{centerMode=b.dataset.wikiMode;renderChain()});
  wrap.querySelectorAll('[data-wiki-filter]').forEach(b=>b.onclick=()=>{filterType=b.dataset.wikiFilter;renderChain()});
  const searchInp=wrap.querySelector('#wikiSearchInput');
  if(searchInp){
   let composing=false;
   const refreshFilteredList=()=>{
    searchQ=searchInp.value;
    const listHost=wrap.querySelector('.studio-chain-node-list');
    if(listHost){listHost.innerHTML=renderNodeListHtml();bindNodeListClicks()}
   };
   searchInp.addEventListener('compositionstart',()=>{composing=true});
   searchInp.addEventListener('compositionend',()=>{composing=false;refreshFilteredList()});
   searchInp.addEventListener('input',()=>{if(!composing)refreshFilteredList()});
  }
  wrap.querySelectorAll('[data-wiki-select]').forEach(b=>b.onclick=()=>selectNode(b.dataset.wikiSelect));
  wrap.querySelector('[data-wiki-back]')?.addEventListener('click',()=>{const prev=historyStack.pop();if(prev)selectNode(prev,{pushHistory:false})});
  wrap.querySelector('[data-wiki-edit-toggle]')?.addEventListener('click',()=>{editMode=true;renderChain()});
  wrap.querySelector('[data-wiki-edit-cancel]')?.addEventListener('click',()=>{draftNote=null;editMode=false;renderChain()});
  wrap.querySelector('[data-wiki-save]')?.addEventListener('click',saveCurrentNote);
  wrap.querySelector('[data-wiki-export]')?.addEventListener('click',exportVaultZip);
  wrap.querySelector('[data-wiki-digest-cur]')?.addEventListener('click',()=>{close();authorOpenWorldLedgerDigestModal({chapterId:chapter()?.id||''})});
  wrap.querySelector('[data-wiki-new]')?.addEventListener('click',()=>{
   draftNote={id:'',note_id:'',source_kind:'custom_note',title:'',type:'世界观',aliases:[],tags:[],markdown_body:'## 核心设定\n\n关联节点：\n\n> [!warning] 长篇防跑偏红线\n> ',pinned:true,editable:true,outlinks:[],backlinks:[]};
   centerMode='note';editMode=true;renderChain();
  });
  wrap.querySelectorAll('[data-wiki-insert]').forEach(b=>b.onclick=()=>{
   const ta=wrap.querySelector('#wikiEditBody');if(!ta)return;
   const ins=b.dataset.wikiInsert||'';const s=ta.selectionStart??ta.value.length,e=ta.selectionEnd??ta.value.length;
   ta.value=ta.value.slice(0,s)+ins+ta.value.slice(e);ta.focus();ta.setSelectionRange(s+ins.length,s+ins.length);
  });
  wrap.querySelectorAll('[data-wiki-jump-title]').forEach(b=>b.onclick=()=>{
   const t=b.dataset.wikiJumpTitle||'';
   const hit=nodeByTitle.get(t.toLowerCase());
   if(hit){selectNode(hit.id)}
   else{
    draftNote={id:'',note_id:'',source_kind:'custom_note',title:t,type:'笔记',aliases:[],tags:[],markdown_body:`## [[${t}]] 设定与记忆\n\n`,pinned:false,editable:true,outlinks:[],backlinks:[]};
    centerMode='note';editMode=true;renderChain();
   }
  });
  wrap.querySelector('[data-wiki-open-chapter]')?.addEventListener('click',e=>{
   const cid=e.currentTarget.dataset.wikiOpenChapter;
   if(cid){activeChapter=cid;storage.set(cacheKey(':active'),cid);view='editor';close();render()}
  });

  if(isGraphMode&&!loading){
   const host=wrap.querySelector('#studioObsGraphHost');
   if(host){
    activeGraphInst=MoyuStudioObsidianGraph.mount(host,{
     graph,
     initialSelectedId:'',
     initialPreset:'global',
     compact:false,
     onSelectNode:node=>{selectedId=node?node.id:''},
     onOpenNote:node=>{
      if(node.source_kind==='unresolved'){
       draftNote={id:'',note_id:'',source_kind:'custom_note',title:node.title,type:'笔记',aliases:[],tags:[],markdown_body:`## [[${node.title}]] 设定与记忆\n\n`,pinned:false,editable:true,outlinks:[],backlinks:[]};
       centerMode='note';editMode=true;renderChain();
      }else{
       selectedId=node.id;centerMode='note';editMode=false;renderChain();
      }
     },
     onOpenChapter:cid=>{
      if(cid){activeChapter=cid;storage.set(cacheKey(':active'),cid);view='editor';close();render()}
     },
     onTogglePin:toggleNodePin,
     onGraphUpdated:nextG=>{
      graph=nextG;authorChainGraphCache=nextG;
      void authorRefreshTopChainBadge(true);
     }
    });
   }
  }
 }

 document.body.append(wrap);
 renderChain();
 void fetchGraph(false);
}

async function authorOpenWorldLedgerDigestModal({chapterId='',prefetched=null}={}){
 if(!backendOnline||location.protocol==='file:')return toast('离线模式下无法同步世界账本');
 const targetCh=chapter(chapterId)||chapter();
 if(!targetCh)return toast('请先选择要提炼记忆的章节');
 const wrap=document.createElement('div');
 wrap.className='modal-backdrop';
 const pid=requestedProject,bid=state?.branch_id||'main';
 const headers={'X-Moyu-Project':pid,'X-Moyu-Branch':bid};
 let loading=!prefetched;
 let committing=false;
 let digest=prefetched?.digest||null;
 let ledger=prefetched?.ledger_updates||{character_states:[],relationships:[],timeline_events:[],foreshadow_updates:[],new_entities:[]};
 let draftDigest={
  recap:digest?.recap||targetCh.recap||'',
  hook:digest?.hook||targetCh.hook||'',
  next_brief:digest?.next_brief||targetCh.next_brief||''
 };
 let uncheckedKeys=new Set();
 let sourceLabel=prefetched?'本机规则秒速提炼':'';
 let errorMsg='';
 const alive=()=>wrap.isConnected&&requestedProject===pid&&(state?.branch_id||'main')===bid;
 const close=()=>{document.removeEventListener('keydown',onEsc);wrap.remove()};
 const onEsc=e=>{if(e.key==='Escape'&&!committing)close()};
 document.addEventListener('keydown',onEsc);

 function snapshotUserEdits(){
  const rEl=wrap.querySelector('#wlRecap');if(rEl)draftDigest.recap=rEl.value;
  const hEl=wrap.querySelector('#wlHook');if(hEl)draftDigest.hook=hEl.value;
  const nEl=wrap.querySelector('#wlNextBrief');if(nEl)draftDigest.next_brief=nEl.value;
  const chks=wrap.querySelectorAll('[data-wl-chk]');
  if(chks.length){
   const nextUnchecked=new Set();
   chks.forEach(cb=>{if(!cb.checked)nextUnchecked.add(cb.dataset.wlChk)});
   uncheckedKeys=nextUnchecked;
  }
 }

 async function runDigest(useAi=false){
  if(loading||committing)return;
  loading=true;errorMsg='';renderDigest();
  try{
   const bodyNow=targetCh.id===chapter()?.id?(document.querySelector('#chapterBody')?.value??targetCh.body):targetCh.body;
   const res=await authorJSON('/api/studio/chapter-auto-digest',{
    method:'POST',headers,
    body:JSON.stringify({chapter_id:targetCh.id,body:bodyNow,use_ai:useAi})
   });
   if(!alive())return;
   digest=res?.digest||null;
   ledger=res?.ledger_updates||{character_states:[],relationships:[],timeline_events:[],foreshadow_updates:[],new_entities:[]};
   draftDigest={
    recap:digest?.recap||targetCh.recap||'',
    hook:digest?.hook||targetCh.hook||'',
    next_brief:digest?.next_brief||targetCh.next_brief||''
   };
   uncheckedKeys=new Set();
   sourceLabel=res?.source==='ai'?'AI 深度提炼':'规则秒速提炼';
   loading=false;renderDigest();
  }catch(err){if(alive()){loading=false;errorMsg=err.message||'提炼失败';renderDigest()}}
 }

 async function commitChecked(){
  if(loading||committing)return;
  snapshotUserEdits();
  const pickList=(key,arr)=>arr.filter((_,i)=>!uncheckedKeys.has(`${key}:${i}`));
  const payload={
   chapter_id:targetCh.id,
   digest:{
    recap:draftDigest.recap||'',
    hook:draftDigest.hook||'',
    next_brief:draftDigest.next_brief||''
   },
   character_states:pickList('cs',ledger.character_states||[]),
   relationships:pickList('rel',ledger.relationships||[]),
   timeline_events:pickList('tl',ledger.timeline_events||[]),
   foreshadow_updates:pickList('fs',ledger.foreshadow_updates||[]),
   new_entities:pickList('ne',ledger.new_entities||[])
  };
  committing=true;errorMsg='';renderDigest();
  try{
   const res=await authorJSON('/api/studio/world-ledger/commit',{method:'POST',headers,body:JSON.stringify(payload)});
   if(!alive())return;
   const c=res?.committed||{};
   if(payload.digest.recap)targetCh.recap=payload.digest.recap;
   if(payload.digest.hook)targetCh.hook=payload.digest.hook;
   if(payload.digest.next_brief)targetCh.next_brief=payload.digest.next_brief;
   save();
   close();
   void authorRefreshTopChainBadge(true);
   toast(`已写入世界账本与记忆中枢：状态 +${c.character_states||0} · 关系 +${c.relationships||0} · 伏笔 +${c.foreshadow_updates||0} · 事件 +${c.timeline_events||0}`);
  }catch(err){if(alive()){committing=false;errorMsg=err.message||'写入失败';renderDigest()}}
 }

 function renderDigest(){
  const cs=ledger.character_states||[],rel=ledger.relationships||[],tl=ledger.timeline_events||[],fs=ledger.foreshadow_updates||[],ne=ledger.new_entities||[];
  const totalItems=cs.length+rel.length+tl.length+fs.length+ne.length;
  const chkAttr=(k,i)=>uncheckedKeys.has(`${k}:${i}`)?'':'checked';
  wrap.innerHTML=`<div class="modal studio-wiz-modal studio-wl-modal" role="dialog" aria-modal="true" aria-label="本章世界账本与记忆中枢沉淀">
   <div class="studio-wiz-head">
    <div>
     <h3>🧠 本章记忆沉淀 · 《${esc(targetCh.title)}》</h3>
     <p class="modal-help">勾选确认后自动写入人物状态、关系网、时间线与伏笔账本，下一章 AI 续写顺着记忆中枢关联网络自动继承${sourceLabel?`（${esc(sourceLabel)}）`:''}。</p>
    </div>
    <button type="button" class="icon-btn" data-wl-close aria-label="关闭">×</button>
   </div>
   <div class="studio-wiz-body">
    ${loading?'<p class="studio-wiz-status">正在提炼本章人物状态、关系演变与伏笔推进…</p>':`
     <div class="studio-wl-digest-grid">
      <label class="studio-wiz-field"><span>📌 本章剧情回顾（recap）</span><textarea id="wlRecap" rows="2">${esc(draftDigest.recap)}</textarea></label>
      <div class="studio-wiz-two-col">
       <label class="studio-wiz-field"><span>🪝 章末悬念钩子</span><input id="wlHook" value="${esc(draftDigest.hook)}"></label>
       <label class="studio-wiz-field"><span>➡️ 下章必须承接</span><input id="wlNextBrief" value="${esc(draftDigest.next_brief)}"></label>
      </div>
     </div>
     <div class="studio-wl-groups">
      ${cs.length?`<section class="studio-wl-group"><h4>👤 人物状态更新（${cs.length}）</h4>${cs.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="cs:${i}" ${chkAttr('cs',i)}><span><strong>[[${esc(x.entity_name)}]]</strong> · ${esc(x.attribute)} → <b>${esc(x.value)}</b></span></label>`).join('')}</section>`:''}
      ${rel.length?`<section class="studio-wl-group"><h4>🔗 人物关系变化（${rel.length}）</h4>${rel.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="rel:${i}" ${chkAttr('rel',i)}><span>[[${esc(x.from)}]] → [[${esc(x.to)}]]（${esc(x.relation_type)}）${x.note?`：${esc(x.note)}`:''}</span></label>`).join('')}</section>`:''}
      ${fs.length?`<section class="studio-wl-group"><h4>🚩 伏笔埋设 / 推进（${fs.length}）</h4>${fs.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="fs:${i}" ${chkAttr('fs',i)}><span>[${esc(x.action)}] ${esc(x.plot_text||x.note)}</span></label>`).join('')}</section>`:''}
      ${tl.length?`<section class="studio-wl-group"><h4>⏱ 时间线关键事件（${tl.length}）</h4>${tl.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="tl:${i}" ${chkAttr('tl',i)}><span>${esc(x.event_time?`[${x.event_time}] `:'')}${esc(x.title)}：${esc(x.summary)}</span></label>`).join('')}</section>`:''}
      ${ne.length?`<section class="studio-wl-group"><h4>✨ 新出场实体建卡（${ne.length}）</h4>${ne.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="ne:${i}" ${chkAttr('ne',i)}><span>[${esc(x.kind)}] <strong>[[${esc(x.name)}]]</strong>：${esc(x.description)}</span></label>`).join('')}</section>`:''}
      ${totalItems===0?'<p class="studio-chain-empty-sm">本机规则暂未扫出结构化状态变化，可点下方「✨ 用 AI 深度提炼」精准捕捉细微剧情变动，或直接保存本章回顾。</p>':''}
     </div>
    `}
    ${errorMsg?`<p class="form-error">${esc(errorMsg)}</p>`:''}
   </div>
   <div class="modal-actions">
    <button type="button" class="ghost-btn" data-wl-close>跳过</button>
    <button type="button" class="ghost-btn" data-wl-ai ${loading||committing?'disabled':''}>✨ 用 AI 深度提炼</button>
    <button type="button" class="primary-btn" data-wl-commit ${loading||committing?'disabled':''}>✓ 写入记忆中枢与世界账本</button>
   </div>
  </div>`;
  wrap.querySelectorAll('[data-wl-close]').forEach(b=>b.onclick=close);
  wrap.querySelector('[data-wl-ai]')?.addEventListener('click',()=>runDigest(true));
  wrap.querySelector('[data-wl-commit]')?.addEventListener('click',commitChecked);
 }

 document.body.append(wrap);
 renderDigest();
 if(!prefetched)void runDigest(false);
}

/* ========== 软件版本检测与 GitHub 自动更新中心 ========== */
var MoyuStudioAppUpdater=(()=>{
 const isDesktop=location.protocol==='moyu:';
 let status=null;
 let pollTimer=0;
 let busyAction=false;
 let welcomeShown=false;

 function fmtBytes(bytes){
  const n=Number(bytes||0);
  if(!n||n<1024)return `${n} B`;
  if(n<1024*1024)return `${(n/1024).toFixed(1)} KB`;
  return `${(n/(1024*1024)).toFixed(1)} MB`;
 }

 function fmtTime(iso){
  if(!iso)return '尚未检查';
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return '刚刚';
  return d.toLocaleString('zh-CN',{hour12:false});
 }

 async function req(endpoint,method='GET',body=null){
  const opts={method,headers:{Accept:'application/json'}};
  if(body!==null){
   opts.headers['Content-Type']='application/json';
   opts.body=JSON.stringify(body);
  }
  const resp=await fetch(endpoint,opts);
  const data=await resp.json().catch(()=>({}));
  if(!resp.ok&&!data?.state)throw new Error(data?.error||`HTTP ${resp.status}`);
  return data;
 }

 function schedulePoll(){
  if(pollTimer){clearTimeout(pollTimer);pollTimer=0}
  if(!isDesktop||!status?.supported)return;
  const active=['checking','downloading','verifying','installing'].includes(status.state);
  const delay=active?650:30000;
  pollTimer=setTimeout(async()=>{
   if(!document.hidden)await fetchStatus({silent:true});
   schedulePoll();
  },delay);
 }

 async function fetchStatus({silent=true}={}){
  if(location.protocol==='file:')return null;
  try{
   const url=isDesktop?'/api/desktop/update/status':'/api/studio/app-update/status';
   status=await req(url,'GET');
   if(isDesktop&&status?.just_updated_to&&!welcomeShown){
    welcomeShown=true;
    toast(`🎉 墨屿已自动更新至 v${status.just_updated_to}，所有作品与记忆数据均已完整保留`);
    void req('/api/desktop/update/prefs','POST',{clear_just_updated:true}).catch(()=>{});
   }
   renderAll();
   schedulePoll();
   return status;
  }catch{
   if(!status){
    status={
     desktop:isDesktop,supported:true,packaged:false,can_self_update:false,
     current_version:'0.1.8',state:'error',release_url:'https://github.com/z19910928-afk/MoyuAINovelCreation/releases',
     error:'暂时无法读取当前更新状态，请点击「立即检查更新」重试。',checked_at:''
    };
   }
   renderAll();
   if(!silent)toast('暂时无法读取更新状态');
   return status;
  }
 }

 async function checkNow(){
  if(busyAction)return;
  busyAction=true;
  if(status){status={...status,state:'checking',error:''};renderAll()}
  try{
   const url=isDesktop?'/api/desktop/update/check':'/api/studio/app-update/check';
   status=await req(url,'POST',{});
   renderAll();
   schedulePoll();
   if(status.state==='up-to-date')toast(`当前已是最新版本（v${status.current_version||'0.1.8'}）`);
   else if(status.state==='available')toast(`发现墨屿新版本 ${status.latest_tag||('v'+status.latest_version)}`);
   else if(status.state==='downloaded')toast(`新版本 ${status.latest_tag} 已就绪，可点击立即更新并重启`);
   else if(status.state==='error'&&status.error)toast(status.error);
  }catch(err){
   toast(`检查更新失败：${err.message}`);
  }finally{
   busyAction=false;
   renderAll();
  }
 }

 async function startDownload(){
  if(!isDesktop||busyAction)return;
  busyAction=true;
  try{
   status=await req('/api/desktop/update/download','POST',{});
   renderAll();
   schedulePoll();
  }catch(err){toast(`下载更新失败：${err.message}`)}
  finally{busyAction=false;renderAll()}
 }

 async function cancelDownload(){
  if(!isDesktop)return;
  try{
   status=await req('/api/desktop/update/cancel','POST',{});
   renderAll();
   schedulePoll();
  }catch{}
 }

 async function installNow(){
  if(!isDesktop||busyAction)return;
  busyAction=true;
  try{
   if(typeof isDirty==='function'&&isDirty()&&typeof save==='function'){
    toast('正在保存当前文稿，随后自动更新并重启…');
    save();
    await new Promise(r=>setTimeout(r,450));
   }
   status=await req('/api/desktop/update/install','POST',{});
   renderAll();
   if(status?.state==='error'&&status?.error)toast(status.error);
  }catch(err){
   toast(`启动自动更新失败：${err.message}`);
  }finally{
   busyAction=false;
   renderAll();
  }
 }

 async function setPrefs(patch){
  if(!isDesktop)return;
  try{
   status=await req('/api/desktop/update/prefs','POST',patch);
   renderAll();
  }catch{}
 }

 async function openReleasePage(){
  if(isDesktop){
   try{await req('/api/desktop/update/open-release','POST',{});return}catch{}
  }
  const url=status?.release_url||'https://github.com/z19910928-afk/MoyuAINovelCreation/releases';
  window.open(url,'_blank','noopener,noreferrer');
 }

 function statusBadge(st){
  if(!st)return ['待检查','is-muted'];
  switch(st.state){
   case 'checking':return ['正在检查 GitHub…','is-info'];
   case 'up-to-date':return ['已是最新版本','is-ok'];
   case 'available':return [`发现新版 ${st.latest_tag||''}`,'is-accent'];
   case 'downloading':return [`后台下载中 ${st.progress||0}%`,'is-info'];
   case 'verifying':return ['正在校验 SHA-256…','is-info'];
   case 'downloaded':return [`${st.latest_tag||''} 已校验就绪`,'is-ok'];
   case 'installing':return ['正在准备替换重启…','is-accent'];
   case 'error':return ['检查/更新未完成','is-warn'];
   default:return ['自动更新已就绪','is-muted'];
  }
 }

 function renderFloat(){
  let box=document.querySelector('#studioAppUpdateFloat');
  const st=status;
  const shouldShow=Boolean(
   isDesktop&&st&&st.supported&&
   ['available','downloading','verifying','downloaded','installing'].includes(st.state)&&
   !(st.dismissed_version&&st.latest_version&&st.dismissed_version===st.latest_version&&['available','downloaded'].includes(st.state))
  );
  if(!shouldShow){
   if(box)box.remove();
   return;
  }
  if(!box){
   box=document.createElement('aside');
   box.id='studioAppUpdateFloat';
   box.className='studio-upd-float';
   box.setAttribute('role','status');
   box.setAttribute('aria-live','polite');
   document.body.append(box);
  }
  const verLabel=st.latest_tag||(`v${st.latest_version}`);
  let title='',desc='',actionsHtml='',progressHtml='';
  if(st.state==='downloaded'){
   title=`✨ 墨屿 ${verLabel} 已就绪`;
   desc='安装包已通过 SHA-256 校验，一键更新重启即可生效；你的全部小说作品和记忆数据不会受影响。';
   actionsHtml=`<button type="button" class="primary-btn" data-upd-install ${busyAction?'disabled':''}>🚀 立即更新并重启</button>
    <button type="button" class="ghost-btn" data-upd-dismiss>稍后再说</button>`;
  }else if(st.state==='downloading'||st.state==='verifying'){
   title=st.state==='verifying'?`🔐 正在核对 ${verLabel} 安全指纹…`:`⬇️ 正在后台下载 ${verLabel}（${st.progress||0}%）`;
   desc=st.total_bytes?`已下载 ${fmtBytes(st.downloaded_bytes)} / ${fmtBytes(st.total_bytes)}，完成后会提醒你重启升级。`:'正在连接 GitHub 官方发布源下载更新包…';
   progressHtml=`<div class="studio-upd-bar"><div class="studio-upd-bar-fill" style="width:${Math.max(4,Math.min(100,Number(st.progress||0)))}%"></div></div>`;
   actionsHtml=`<button type="button" class="ghost-btn" data-upd-cancel>取消下载</button>`;
  }else if(st.state==='installing'){
   title=`⚙️ 正在安全更新至 ${verLabel}…`;
   desc='正在校验新包并安全保存数据，随后自动重启进入新版本。';
  }else{
   title=`🎉 发现墨屿新版本 ${verLabel}`;
   if(st.can_self_update&&(st.install_mode==='mac-zip'||st.install_mode==='win-exe')){
    desc=`当前为 v${st.current_version}。点击下方按钮自动下载、校验并更新程序，作品数据完全独立保留。`;
    actionsHtml=`<button type="button" class="primary-btn" data-upd-download ${busyAction?'disabled':''}>⬇️ 立即下载更新</button>
     <button type="button" class="ghost-btn" data-upd-open>更新日志</button>
     <button type="button" class="ghost-btn" data-upd-dismiss>稍后再说</button>`;
   }else{
    desc=st.self_update_block_reason==='readonly-volume'
     ?'当前正从镜像盘直接运行，请先将「墨屿」拖入「应用程序」文件夹即可自动更新，或前往发布页下载。'
     :`当前为 v${st.current_version}，可前往 GitHub 官方发布页获取新版安装包。`;
    actionsHtml=`<button type="button" class="primary-btn" data-upd-open>🌐 前往发布页</button>
     <button type="button" class="ghost-btn" data-upd-dismiss>稍后再说</button>`;
   }
  }
  box.innerHTML=`<div class="studio-upd-float-head"><strong>${esc(title)}</strong>${['available','downloaded'].includes(st.state)?'<button type="button" class="icon-btn" data-upd-dismiss aria-label="暂时收起">×</button>':''}</div>
   <p class="studio-upd-float-desc">${esc(desc)}</p>
   ${progressHtml}
   ${actionsHtml?`<div class="studio-upd-float-actions">${actionsHtml}</div>`:''}`;
  box.querySelector('[data-upd-download]')?.addEventListener('click',()=>void startDownload());
  box.querySelector('[data-upd-install]')?.addEventListener('click',()=>void installNow());
  box.querySelector('[data-upd-cancel]')?.addEventListener('click',()=>void cancelDownload());
  box.querySelector('[data-upd-open]')?.addEventListener('click',()=>void openReleasePage());
  box.querySelectorAll('[data-upd-dismiss]').forEach(btn=>btn.addEventListener('click',()=>{
   if(st.latest_version)void setPrefs({dismissed_version:st.latest_version});
   box.remove();
  }));
 }

 function renderSettingsCard(){
  const host=document.querySelector('#studioAppUpdateHost');
  if(!host)return;
  const st=status;
  if(!st){
   host.innerHTML='<section class="studio-upd-card"><div class="studio-upd-card-head"><div><h3>🔄 软件版本与自动更新</h3><p>正在读取当前版本信息…</p></div></div></section>';
   return;
  }
  const [badgeText,badgeCls]=statusBadge(st);
  const canAutoSelf=Boolean(isDesktop&&st.can_self_update&&(st.install_mode==='mac-zip'||st.install_mode==='win-exe'));
  const showProgress=['downloading','verifying'].includes(st.state);
  let primaryBtn='';
  if(isDesktop&&st.state==='downloaded'){
   primaryBtn=`<button type="button" class="primary-btn" data-upd-install ${busyAction?'disabled':''}>🚀 立即更新并重启（${esc(st.latest_tag)}）</button>`;
  }else if(isDesktop&&showProgress){
   primaryBtn='<button type="button" class="ghost-btn" data-upd-cancel>⏹ 取消下载</button>';
  }else if(canAutoSelf&&st.state==='available'){
   primaryBtn=`<button type="button" class="primary-btn" data-upd-download ${busyAction?'disabled':''}>⬇️ 立即下载并校验 ${esc(st.latest_tag)}</button>`;
  }
  const modeHint=isDesktop
   ?(st.self_update_block_reason==='readonly-volume'
    ?'检测到当前正从 DMG 镜像直接运行：请先把「墨屿」拖进「应用程序」文件夹后再打开，即可开启一键自动更新。'
    :(st.packaged
     ?'已开启桌面端官方更新通道：每次打开软件自动检查 GitHub 新版本，支持后台下载、SHA-256 指纹核对与一键替换重启，作品数据库和记忆中枢独立存放不受影响。'
     :'当前为本地开发启动模式，可自动检查 GitHub 版本；正式打包安装后支持一键原地替换重启。'))
   :'当前为本机浏览器运行模式，可随时点击检查 GitHub 最新版本；安装桌面版后可开启启动自动检查、后台下载与一键重启更新。';
  host.innerHTML=`<section class="studio-upd-card" aria-labelledby="studioAppUpdateHeading">
   <div class="studio-upd-card-head">
    <div>
     <div class="studio-upd-title-row">
      <h3 id="studioAppUpdateHeading">🔄 软件版本与自动更新</h3>
      <span class="studio-upd-ver-pill">当前 v${esc(st.current_version||'0.1.8')}</span>
      <span class="studio-upd-state-pill ${badgeCls}">${esc(badgeText)}</span>
     </div>
     <p class="studio-upd-desc">${esc(modeHint)}</p>
    </div>
   </div>
   ${isDesktop&&st.supported?`<div class="studio-upd-toggles">
    <label class="studio-upd-toggle"><input type="checkbox" data-upd-pref="auto_check_enabled" ${st.auto_check_enabled?'checked':''}><span>启动软件时自动检查 GitHub 更新（每 4 小时自动复查一次）</span></label>
    <label class="studio-upd-toggle"><input type="checkbox" data-upd-pref="auto_download_enabled" ${st.auto_download_enabled?'checked':''}><span>发现新版本时自动在后台下载并做 SHA-256 校验（完成后由你确认再重启）</span></label>
   </div>`:''}
   ${showProgress?`<div class="studio-upd-progress-wrap">
    <div class="studio-upd-bar"><div class="studio-upd-bar-fill" style="width:${Math.max(4,Math.min(100,Number(st.progress||0)))}%"></div></div>
    <small>${st.state==='verifying'?'正在校验安装包 SHA-256 指纹…':`已下载 ${fmtBytes(st.downloaded_bytes)}${st.total_bytes?` / ${fmtBytes(st.total_bytes)}`:''}（${st.progress||0}%）`}</small>
   </div>`:''}
   ${st.error?`<p class="form-error" style="margin:0">${esc(st.error)}</p>`:''}
   <div class="studio-upd-card-foot">
    <div class="studio-upd-actions">
     <button type="button" class="ghost-btn" data-upd-check ${busyAction||st.state==='checking'||showProgress?'disabled':''}>🔍 立即检查更新</button>
     ${primaryBtn}
     <button type="button" class="ghost-btn" data-upd-open>🌐 查看 GitHub 发布页</button>
    </div>
    <small class="studio-upd-meta">更新源：GitHub Releases${st.latest_tag?` · 最新 ${esc(st.latest_tag)}`:''} · 上次检查：${esc(fmtTime(st.checked_at))}</small>
   </div>
  </section>`;
  host.querySelector('[data-upd-check]')?.addEventListener('click',()=>void checkNow());
  host.querySelector('[data-upd-download]')?.addEventListener('click',()=>void startDownload());
  host.querySelector('[data-upd-install]')?.addEventListener('click',()=>void installNow());
  host.querySelector('[data-upd-cancel]')?.addEventListener('click',()=>void cancelDownload());
  host.querySelector('[data-upd-open]')?.addEventListener('click',()=>void openReleasePage());
  host.querySelectorAll('[data-upd-pref]').forEach(inp=>inp.addEventListener('change',()=>{
   void setPrefs({[inp.dataset.updPref]:Boolean(inp.checked)});
  }));
 }

 function renderAll(){
  renderFloat();
  renderSettingsCard();
 }

 function init(){
  if(isDesktop){
   setTimeout(()=>void fetchStatus({silent:true}),1200);
   document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&status?.supported)void fetchStatus({silent:true});
   });
  }
 }

 return {init,fetchStatus,renderSettingsCard,checkNow};
})();
function authorRenderAppUpdateCard({refresh=false}={}){
 if(!MoyuStudioAppUpdater)return;
 if(refresh)return MoyuStudioAppUpdater.fetchStatus({silent:true});
 MoyuStudioAppUpdater.renderSettingsCard();
}
MoyuStudioAppUpdater.init();
