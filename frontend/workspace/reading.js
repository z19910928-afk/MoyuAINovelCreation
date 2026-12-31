'use strict';

// 阅读偏好与位置。

const authorEditorPreferenceKey=KEY+':editor-preferences:v1';

const authorEditorPositionKey=KEY+':editor-positions:v1';

const authorEditorPreferenceDefaults={font_size:16,line_height:2.05,content_width:780};

const authorEditorPreferenceLimits={font_size:[14,24,1],line_height:[1.5,2.6,.05],content_width:[480,1800,20]};

let authorEditorPreferences=authorReadEditorPreferences();

// 先读本窗口的光标和选区。其他窗口仍能更新共享的最近位置，供下次新开时恢复。
const authorEditorPositions=authorReadEditorPositions(readWindowValue(authorEditorPositionKey));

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

function authorReadEditorPositions(windowCopy=null){
 const positions=new Map();
 try{
  const rows=JSON.parse(windowCopy??storage.get(authorEditorPositionKey)??'[]');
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
 if(typeof authorPositionReadingPanel==='function')authorPositionReadingPanel();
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
 try{sessionStorage.setItem(authorEditorPositionKey,JSON.stringify([...authorEditorPositions]))}
 catch{
  // 容量不足时不要让旧快照在下次刷新覆盖最新的共享位置。
  try{sessionStorage.removeItem(authorEditorPositionKey)}catch{}
  authorEditorStorageStatus('无法单独保留此窗口的阅读位置，刷新时将使用本机最近的位置');
 }
 const shared=authorReadEditorPositions();
 shared.delete(identity);
 shared.set(identity,authorEditorPositions.get(identity));
 while(shared.size>1000)shared.delete(shared.keys().next().value);
 if(!storage.set(authorEditorPositionKey,JSON.stringify([...shared])))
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
 // 先恢复选区再聚焦。反过来会让浏览器把已滚出视口的选区强行滚回。
 input.setSelectionRange(Math.min(input.value.length,position.start),Math.min(input.value.length,position.end),position.direction);
 if(position.focused)input.focus({preventScroll:true});
 input._syncDockSelectionPill?.();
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
  <button type="button" data-editor-width-preset="660">紧凑</button>
  <button type="button" data-editor-width-preset="780">适中</button>
  <button type="button" data-editor-width-preset="1060">宽屏</button>
  <button type="button" data-editor-width-preset="1560">铺满</button>
 </div>
 <p data-editor-preferences-status role="status" ${authorEditorStorageMessage?'':'hidden'}>${esc(authorEditorStorageMessage)}</p></div></details>`;
}

function authorPositionReadingPanel(){
 const details=document.querySelector('.editor-reading-settings');
 if(!details)return;
 const panel=details.querySelector('.editor-reading-panel');
 const summary=details.querySelector(':scope > summary');
 if(!panel||!summary)return;
 if(!details.open){
  panel.style.position='';panel.style.top='';panel.style.left='';panel.style.right='';panel.style.bottom='';panel.style.zIndex='';
  return;
 }
 const sr=summary.getBoundingClientRect();
 const pw=panel.offsetWidth||272;
 const ph=panel.offsetHeight||265;
 const left=Math.max(12,Math.min(window.innerWidth-pw-12,sr.right-pw));
 const topbarEl=document.querySelector('.topbar');
 const minTop=topbarEl?Math.max(12,Math.ceil(topbarEl.getBoundingClientRect().bottom)+6):12;
 const aboveTop=sr.top-ph-7;
 const belowTop=sr.bottom+7;
 let top;
 if(aboveTop>=minTop){
  top=Math.min(window.innerHeight-ph-12,aboveTop);
 }else if(belowTop+ph<=window.innerHeight-12){
  top=belowTop;
 }else{
  top=Math.max(minTop,Math.min(window.innerHeight-ph-12,aboveTop));
  if(window.innerHeight-ph-12<minTop)top=Math.max(12,Math.min(window.innerHeight-ph-12,belowTop));
 }
 panel.style.position='fixed';
 panel.style.top=`${Math.round(top)}px`;
 panel.style.left=`${Math.round(left)}px`;
 panel.style.right='auto';
 panel.style.bottom='auto';
 panel.style.zIndex='120';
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
 if(scroll){
  if(panel.querySelector('.studio-manuscript-sheet.has-ai-draft')&&typeof authorAutoGrowManuscriptPair==='function'){
   authorAutoGrowManuscriptPair();
   panel.scrollTop=scroll.panel;
  }else{
   input.scrollTop=scroll.top;input.scrollLeft=scroll.left;panel.scrollTop=scroll.panel;
  }
 }
 authorPositionReadingPanel();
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

function authorSaveEditorPreferences(field){
 if(field&&Object.hasOwn(authorEditorPreferenceLimits,field)){
  authorEditorPreferences=authorNormalizeEditorPreferences({...authorReadEditorPreferences(),[field]:authorEditorPreferences[field]});
 }
 authorApplyEditorPreferences();
 authorEditorStorageStatus(storage.set(authorEditorPreferenceKey,JSON.stringify(authorEditorPreferences))?'':'浏览器未能记住阅读设置，当前窗口已应用');
 authorRememberEditorPosition();
}

function authorPreviewSheetWidth(width){
 authorEditorPreferences=authorNormalizeEditorPreferences({...authorEditorPreferences,content_width:width});
}

function authorBindEditorPreferences(input){
 authorApplyEditorPreferences();
 document.querySelectorAll('[data-editor-preference]').forEach(control=>control.addEventListener('input',()=>{
  authorEditorPreferences=authorNormalizeEditorPreferences({...authorEditorPreferences,[control.dataset.editorPreference]:control.value});
  if(control.dataset.editorPreference==='content_width')authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
  authorSaveEditorPreferences(control.dataset.editorPreference);
 }));
 document.querySelectorAll('[data-editor-width-preset]').forEach(btn=>btn.addEventListener('click',()=>{
  const nextW=Number(btn.dataset.editorWidthPreset)||1160;
  authorEditorPreferences=authorNormalizeEditorPreferences({...authorEditorPreferences,content_width:nextW});
  authorAutoMakeRoomForSheet(authorEditorPreferences.content_width,{persist:true});
  authorSaveEditorPreferences('content_width');
 }));
 document.querySelector('[data-editor-preferences-reset]')?.addEventListener('click',()=>{
  authorEditorPreferences={...authorEditorPreferenceDefaults};authorSaveEditorPreferences();
 });
 document.querySelector('.editor-reading-settings')?.addEventListener('toggle',()=>authorPositionReadingPanel());
 if(!globalThis.__authorReadingPanelResizeBound){
  globalThis.__authorReadingPanelResizeBound=true;
  window.addEventListener('resize',()=>authorPositionReadingPanel());
 }
 const mainScrollHost=document.querySelector('.workspace > .main');
 if(mainScrollHost&&mainScrollHost.dataset.readingPanelScrollBound!=='1'){
  mainScrollHost.dataset.readingPanelScrollBound='1';
  mainScrollHost.addEventListener('scroll',()=>authorPositionReadingPanel());
 }
 if(!input)return;
 for(const name of ['select','keyup','mouseup','input','scroll'])input.addEventListener(name,()=>authorScheduleEditorPosition(input));
 input.addEventListener('blur',()=>authorScheduleEditorPosition(input));
 input.closest('.workbench-manuscript')?.addEventListener('scroll',()=>{authorScheduleEditorPosition(input);authorPositionReadingPanel()});
}
