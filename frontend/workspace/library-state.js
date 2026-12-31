'use strict';

// 目录面板与选择状态。

let authorWorkbenchLibraryTab='chapters';

function authorSelectLibraryTab(tab){authorWorkbenchLibraryTab=tab}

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
