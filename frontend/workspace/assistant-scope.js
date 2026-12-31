'use strict';

// 当前助手面板、会话与待办焦点。

function authorAgentDraftKey(){return cacheKey(`:writing-agent:${state.branch_id||'main'}${view==='editor'?':'+activeChapter:''}`)}

function authorAgentScope(){return {owner:requestedProject,branch:state.branch_id||'main'}}

let writingInboxFocusedAgent=null;
function writingInboxScope(){
 return {project:requestedProject||state.project?.id||'default-project',
  branch:state.branch_id||state.project?.branch_id||'main'};
}
function writingInboxAgentQuery(scope){
 if(view!=='assistant'||!writingInboxFocusedAgent)return '';
 const focus=writingInboxFocusedAgent,current=writingInboxScope();
 if(focus.project!==current.project||focus.branch!==current.branch||scope.owner!==requestedProject||scope.branch!==current.branch)return '';
 return '?session_id='+encodeURIComponent(focus.id);
}
function focusInboxAgent(row){writingInboxFocusedAgent=row}

function authorAgentCurrent(scope,host){return scope.owner===requestedProject&&scope.branch===(state.branch_id||'main')&&['assistant','editor'].includes(view)&&document.querySelector('#agentSessions')===host}

function authorAgentEditorScopeCurrent(scope){
 return !!scope&&view==='editor'&&scope.owner===requestedProject&&scope.branch===(state.branch_id||'main')&&scope.chapter_id===activeChapter;
}

// 右栏装好以后只发布一次。页面只调用助手提供的操作，不替换聊天窗口的方法。
function attachWritingAssistant(api){
 if(globalThis.MoyuAgentChat)throw new Error('助手面板已经装入');
 globalThis.MoyuAgentChat=Object.freeze(api);
}
