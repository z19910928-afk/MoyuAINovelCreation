'use strict';
// 只执行真实书架脚本中的表单提交逻辑。没有页面、网络、浏览器或存储。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const code = fs.readFileSync(require('node:path').join(__dirname,'../frontend/workspace/shelf.js'), 'utf8');
function fixture({conflict=false}={}) {
 const project = {id:'target', title:'旧稿', genre:'科幻', goal:0, summary:'旧简介', book_status:'writing'};
 const values = {pTitle:project.title, pGenre:project.genre, pSummary:project.summary, pGoal:project.goal,
  pBookStatus:project.book_status, pChannel:'',pPov:'',pTargetChapters:0,pProtagonist:'',pCoverTheme:'ink'};
 const fields = Object.fromEntries(Object.entries(values).map(([key,value])=>['#'+key,{value:String(value), valueAsNumber:value}]));
 const form = {dataset:{}};
 const message = {};
 const wrap = {isConnected:true, querySelector:key=>key==='form'?form:key==='.form-error'?message:fields[key],
  querySelectorAll:()=>Object.values(fields)};
 const calls=[];
 const noop=()=>{};
 const owner = {owner:'current', branch:'main'};
 let submit;
 const context = {
  authorIsHubMode:noop, authorIsHubConnectionsMode:noop, authorExitToProjectHub:noop, authorOpenHubConnections:noop,
  authorProjectProfile:()=>({}),authorSaveProjectProfile:noop,authorRefreshHubProfile:noop,
  registerWorkspaceView:noop,registerWorkspaceAction:noop,authorBindGenreChips:noop,
  requestedProject:owner.owner, state:{project:{id:owner.owner}}, authorProjects:[project], authorProjectProfiles:new Map(),
  AUTHOR_CHANNEL_OPTIONS:[],AUTHOR_POV_OPTIONS:[],AUTHOR_COVER_THEMES:[],authorGenreChipsHtml:()=>'',esc:String,escTextarea:String,
  currentWorkspace:()=>owner,isCurrentWorkspace:()=>true,requireWorkspace:noop,
  authorForm:(_title,_body,action)=>{submit=action;return wrap},authorRememberProject:noop,toast:noop,view:'editor',
  backendOnline:true,authorJSON:async(path,opts)=>{
   const data=JSON.parse(opts.body);calls.push([path,data]);const {expected_core,...changes}=data;
   if(conflict)throw Error('基础资料已有其他修改');
   return {ok:true,project:{...project,...changes}};
  }
 };
 vm.runInNewContext(code,context);
 context.authorOpenProjectProfileModal('target');
 return {fields,project,calls,submit:()=>submit(wrap)};
}
test('非当前作品只核对改过的基础字段，保留零目标及打开时的原值',async()=>{
 const f=fixture();
 f.project.title='另一窗口晚到的更新';
 f.fields['#pTitle'].value='本次改名';
 f.fields['#pGoal'].valueAsNumber=500;
 f.fields['#pProtagonist'].value='主角甲';
 await f.submit();
 assert.deepEqual(f.calls,[['/api/studio/projects/target/profile',
  {title:'本次改名',goal:500,protagonist:'主角甲',expected_core:{title:'旧稿',goal:0}}]]);
});
test('仅改扩展档案时保持已有请求格式',async()=>{
 const f=fixture();
 f.fields['#pProtagonist'].value='主角乙';
 await f.submit();
 assert.deepEqual(f.calls,[['/api/studio/projects/target/profile',{protagonist:'主角乙'}]]);
});
test('收到档案冲突时保留输入并重新开放表单',async()=>{
 const f=fixture({conflict:true});
 f.fields['#pSummary'].value='应保留的简介';
 await assert.rejects(f.submit(),/基础资料已有其他修改/);
 assert.equal(f.fields['#pSummary'].value,'应保留的简介');
 assert.equal(f.fields['#pSummary'].disabled,false);
 assert.deepEqual(f.calls,[['/api/studio/projects/target/profile',
  {summary:'应保留的简介',expected_core:{summary:'旧简介'}}]]);
});
