'use strict';

// 按作品和章节保留的撤销历史。

const editorUndo=new Map();

const editorRedo=new Map();

function authorEditorHistoryKey(c=chapter()){
 return JSON.stringify([requestedProject,state.branch_id||state.project?.branch_id||'main',c?.id]);
}

function authorUpdateUndoControls(){
 const c=chapter(),key=authorEditorHistoryKey(c);
 for(const [selector,history] of [['[data-editor-undo]',editorUndo],['[data-editor-redo]',editorRedo]]){
  const button=document.querySelector(selector);if(button)button.disabled=!c||!(history.get(key)?.length);
 }
}

function authorPruneEditorHistory(keepProjectId=''){
 for(const map of [editorUndo,editorRedo]){
  for(const key of [...map.keys()]){
   if(keepProjectId){
    try{const parsed=JSON.parse(key);if(Array.isArray(parsed)&&parsed[0]!==keepProjectId)map.delete(key)}catch{}
   }
  }
  while(map.size>12){
   const oldest=map.keys().next().value;
   if(oldest===undefined)break;
   map.delete(oldest);
  }
 }
}

function authorRememberUndo(c,nextBody){
 if(c.body===nextBody)return;
 const key=authorEditorHistoryKey(c),stack=editorUndo.get(key)||[];
 stack.push({before:c.body,after:nextBody});if(stack.length>40)stack.shift();
 editorUndo.delete(key);editorUndo.set(key,stack);editorRedo.set(key,[]);
 authorPruneEditorHistory(requestedProject);
 authorUpdateUndoControls();
}

function authorTakeHistoryChange(c,reverse){
 const key=authorEditorHistoryKey(c),from=(reverse?editorRedo:editorUndo).get(key)||[];if(!from.length)return;
 const change=from.at(-1),result=MoyuSync.mergeText(change.after,change.before,c.body);
 if(result.conflict)return toast(`${reverse?'重做':'撤销'}位置已被另一窗口修改，当前正文已保留，请手动整理这一处`);
 const to=(reverse?editorUndo:editorRedo).get(key)||[];
 to.push({before:c.body,after:result.value});if(to.length>80)to.shift();
 from.pop();(reverse?editorUndo:editorRedo).set(key,to);
 return result.value;
}
