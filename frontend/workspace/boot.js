'use strict';

// 首次加载保护和失败重试。

// 分文件加载时，页面的第一批按钮会比实际写作命令先出现。
const workspaceStartup=(()=>{
 const shell=document.querySelector('.app-shell');
 const panel=document.querySelector('#studioStartup');
 let failed=false,resolveReady,deadline;
 const ready=new Promise(resolve=>{resolveReady=resolve});
 function fail(){
  if(!panel.isConnected)return;
  failed=true;
  clearTimeout(deadline);
  resolveReady(false);
  panel.setAttribute('role','alert');
  panel.querySelector('strong').textContent='写作台未能完整载入';
  panel.querySelector('span').textContent='请重新加载。若仍无法打开，请检查应用文件是否完整。';
  panel.querySelector('a').hidden=false;
 }
 function loadingError(event){
  if(event.target?.tagName==='SCRIPT'||event instanceof ErrorEvent)fail();
 }
 function blockShortcut(event){
  if(event.repeat||event.isComposing)return;
  if(event.ctrlKey||event.metaKey){
   if(event.key.toLowerCase()==='s')event.preventDefault();
   event.stopImmediatePropagation();
  }
 }
 function finish(){
  if(failed)return;
  clearTimeout(deadline);
  window.removeEventListener('error',loadingError,true);
  window.removeEventListener('keydown',blockShortcut,true);
  panel.remove();
  resolveReady(true);
  shell.removeAttribute('inert');
  shell.removeAttribute('aria-busy');
 }
 // 即使文件存在但为空，桌面启动也必须有明确信号，避免隐藏窗口永远等待。
 window.addEventListener('DOMContentLoaded',()=>{
  if(!failed&&panel.isConnected)deadline=setTimeout(fail,15000);
 },{once:true});
 window.addEventListener('error',loadingError,true);
 window.addEventListener('keydown',blockShortcut,true);
 return {ready,fail,finish,canStart:()=>!failed};
})();
