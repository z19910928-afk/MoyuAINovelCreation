'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const test=require('node:test');
const root=path.resolve(__dirname,'..');
const source=fs.readFileSync(path.join(root,'frontend/workspace/imports.js'),'utf8');
const start=source.indexOf('function authorImportPreview('),end=source.indexOf('function authorRenderReferences(');
assert.ok(start>0&&end>start);
function harness(mode){
 const nodes=new Map(),submitted=[],messages=[],opened=[];let savedReference=null;
 const node=key=>{
  if(key==='#importBookVersion')return null;
  if(!nodes.has(key))nodes.set(key,{value:'',disabled:false,textContent:'',innerHTML:'',dataset:{}});
  return nodes.get(key);
 };
 const chapter=node('chapter');chapter.dataset={importTitle:0};
 const wrap={isConnected:true,querySelector:key=>key==='chapter'?chapter:node(key),
  querySelectorAll:key=>key==='[data-import-title]'?[chapter]:key.startsWith('input,')?[node('#importBookTitle'),node('#importBookMode'),chapter]:[],
  remove(){this.isConnected=false}};
 const scope={project_id:'book1',branch_id:'main'};
 const headers={'X-Moyu-Project':'book1','X-Moyu-Branch':'main'};
 const ctx=vm.createContext({requestedProject:'book1',currentWorkspace:()=>({}),isCurrentWorkspace:()=>true,
  currentNavigation:()=>()=>true,authorHubActive:false,window:{addEventListener(){},removeEventListener(){}},
  document:{createElement:()=>wrap,body:{append(){}}},esc:String,escTextarea:String,MoyuSync:{copy:structuredClone},
  authorRememberProject(){},authorOpenCommittedProject:async project=>opened.push(project.id),authorSwitchProject:async()=>true,
  authorReferences:[],authorJSON:async()=>({references:savedReference?[savedReference]:[]}),authorPortableHeaders:()=>headers,
  setWorkspaceView(){},render(){},toast:text=>messages.push(text),
  durableOperation:async(route,method,payload,guard,commit)=>{
   assert.equal(route,'/api/import/apply');assert.equal(method,'POST');assert.ok(guard());
   submitted.push(structuredClone(payload));
   const result=mode==='manuscript'
    ?{mode,preview_id:payload.preview_id,project:{id:'book2',branch_id:'main',title:payload.title},
      state:{project:{id:'book2',title:payload.title},branch_id:'main',chapters:payload.chapters.map(item=>({...item}))}}
    :{mode,preview_id:payload.preview_id,reference:{id:'ref',project_id:scope.project_id,branch_id:scope.branch_id,
      source_sha256:payload.source_sha256,title:payload.title,metadata:{chapter_count:payload.chapters.length}}};
   if(result.reference)savedReference=result.reference;
   commit(result);
  }});
 vm.runInContext(source.slice(start,end),ctx);
 return {ctx,wrap,node,submitted,messages,opened,chapter,scope};
}
function preview(body,chapterTitle,suggested='旧书名'){
 return {preview_id:'import_1',source_sha256:'sha1',metadata:{encoding:'utf-8',characters:body.length,suggested_title:suggested},
  warnings:[],chapters:[{id:'c1',title:chapterTitle,body,status:'草稿'}]};
}
test('仅标题清理特殊首尾空白，实际正文含首尾空白原样提交',async()=>{
 const body=' \u0085\u001c正文开头\r\n正文结尾\u001f \u0085 ';
 const h=harness('manuscript');
 h.ctx.authorImportPreview('空白.txt',preview(body,'\u0085\u001c旧章\u001f\u0085 '),h.scope);
 h.node('#importBookMode').value='manuscript';
 h.node('#importBookTitle').value='\u0085\u001c新 书\u001f\u0085 ';
 h.chapter.value=' \u0085新 章\u001f ';
 await h.node('[data-import-confirm]').onclick();
 assert.equal(h.wrap.isConnected,false);
 assert.equal(h.submitted.length,1);
 assert.equal(h.submitted[0].title,'新 书');
 assert.equal(h.submitted[0].chapters[0].title,'新 章');
 assert.equal(h.submitted[0].chapters[0].body,body);
 assert.equal(h.node('.form-error').textContent,'');
});
test('500字标题在清理后通过边界校验，501字仍拒绝',async()=>{
 const body=' 正文 ';
 const raw500=' \u0085'+'字'.repeat(500)+'\u001f ';
 const ok=harness('manuscript');
 ok.ctx.authorImportPreview('边界.txt',preview(body,'甲章'),ok.scope);
 ok.node('#importBookMode').value='manuscript';
 ok.node('#importBookTitle').value='\u0085'+'书'.repeat(200)+' ';
 ok.chapter.value=raw500;
 await ok.node('[data-import-confirm]').onclick();
 assert.equal(ok.wrap.isConnected,false);
 assert.equal(ok.submitted.length,1);
 assert.equal(ok.submitted[0].title,'书'.repeat(200));
 assert.equal(ok.submitted[0].chapters[0].title,'字'.repeat(500));
 assert.equal(ok.submitted[0].chapters[0].body,body);
 const bad=harness('manuscript');
 bad.ctx.authorImportPreview('越界.txt',preview(body,'甲章'),bad.scope);
 bad.node('#importBookMode').value='manuscript';
 bad.node('#importBookTitle').value='越界书';
 bad.chapter.value=' \u0085'+'字'.repeat(501)+' ';
 await bad.node('[data-import-confirm]').onclick();
 assert.equal(bad.wrap.isConnected,true);
 assert.equal(bad.submitted.length,0);
 assert.match(bad.node('.form-error').textContent,/不能超过500字/);
});
test('参考书标题清理后回执与回读核对使用同一名称',async()=>{
 const body='\u0085 参考正文 \u001f';
 const h=harness('reference');
 h.ctx.authorImportPreview('参考.txt',preview(body,'旧章'),h.scope);
 h.node('#importBookMode').value='reference';
 h.node('#importBookTitle').value='\u0085\u001c参考书\u001f ';
 h.chapter.value=' \u0085资料章\u0085 ';
 await h.node('[data-import-confirm]').onclick();
 assert.equal(h.wrap.isConnected,false);
 assert.equal(h.submitted.length,1);
 assert.equal(h.submitted[0].title,'参考书');
 assert.equal(h.submitted[0].chapters[0].title,'资料章');
 assert.equal(h.submitted[0].chapters[0].body,body);
 assert.deepEqual(h.messages,['所见章节已经完整导入']);
});
