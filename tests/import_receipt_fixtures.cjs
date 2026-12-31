'use strict';
// 仅调用页面脚本的函数。没有网络、界面或浏览器。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const root = process.argv[2] || path.resolve(__dirname, '..');
const book = {id:'book1',title:'原稿'};
const chapter = {id:'c1',title:'第一章',body:'新内容',status:'草稿'};
const input = {project:book,branch_id:'main',chapters:[chapter],memory:[],records:[]};
const complete = {id:'backup_'+'a'.repeat(32),verified:true,source_integrity:['ok'],project_id:book.id,
  branch_id:'main',size_bytes:2034,sha256:'d'.repeat(64),scope:'complete_project'};
function setup(){
  const writes=[], messages=[], fields=new Map();
  const element=key=>{
    if(key==='#importBookVersion')return null;
    if(!fields.has(key))fields.set(key,{disabled:false,value:'',textContent:''});
    return fields.get(key);
  };
  const wrap={isConnected:true,querySelector:element,querySelectorAll:()=>[],remove(){this.isConnected=false}};
  const scope={owner:book.id,branch:'main'};
  const ctx=vm.createContext({Blob,KEY:'test',document:{querySelector:element,createElement:()=>wrap,body:{append(){}}},
    window:{addEventListener(){},removeEventListener(){}},registerWorkspaceAction(){},registerWorkspaceView(){},
    state:input,requestedProject:book.id,confirmedState:{version:7,head_revision:'r1'},syncBackend:async()=>true,
    openWorkspaceChapter(){},render(){},toast:text=>messages.push(text),isCurrentWorkspace:()=>true,
    currentWorkspace:()=>scope,currentNavigation:()=>()=>true,mutationSeq:1,esc:x=>x,escTextarea:x=>x,
    authorHubActive:false,MoyuSync:{copy:structuredClone},authorLockCommittedForm(){},
    authorRememberProject:p=>p,authorOpenCommittedProject:async p=>messages.push(p.id),authorSwitchProject:async()=>true,
    authorJSON:async()=>({references:[]}),setWorkspaceView(){},crypto:{randomUUID:()=> 'operation-01'},
    authorForm:(name,desc,submit)=>{ctx.submit=submit;return wrap}
  });
  for(const script of ['backup','imports']){
    vm.runInContext(fs.readFileSync(path.join(root,'frontend/workspace/'+script+'.js'),'utf8'),ctx);
  }
  ctx.durableOperation=async(route,method,body,guard,commit,send)=>{
    assert.ok(guard());
    writes.push({route,body:structuredClone(body)});
    send?.();
    const result=route==='/api/backups'?ctx.receipt:ctx.result;
    commit?.(result);
    return result;
  };
  ctx.receipt=complete;
  ctx.result={...input,version:8,replacement_backup_id:complete.id};
  return {ctx,wrap,writes,messages,element,scope,replace:()=>ctx.authorReplaceManuscript(input,wrap,()=>true,()=>true)};
}
test('同一作品的残缺备份回执和假阳性不能放行替换',async()=>{
  for(const changed of [{id:'x'},{source_integrity:['error']},{sha256:''},{verified:'false'},{size_bytes:0},{scope:'partial'}]){
    const h=setup();
    h.ctx.receipt={...complete,...changed};
    await assert.rejects(h.replace(),/停止替换/);
    assert.equal(h.writes.length,1);
  }
});
test('替换回执丢失或不是本次稿件时不报成功',async()=>{
  for(const value of [{},null,{replacement_backup_id:'other'},{chapters:[{...chapter,body:'原内容'}]}]){
    const h=setup();
    h.ctx.result=value?.chapters||value?.replacement_backup_id?{...h.ctx.result,...value}:value;
    await assert.rejects(h.replace(),/核对/);
    assert.equal(h.messages.length,0);
    assert.equal(h.writes.length,2);
  }
});
test('正常替换先备份，再带本次编号覆盖正文',async()=>{
  const h=setup();
  await h.replace();
  assert.deepEqual(h.writes.map(x=>x.route),['/api/backups','/api/state']);
  assert.equal(h.writes[1].body.replacement_backup_id,complete.id);
  assert.match(h.messages[0],/已先备份/);
});
test('稿件副本不能认领另一张确认单，重试沿用原编号',async()=>{
  const h=setup();
  h.ctx.authorManuscriptPreview(input,h.scope,1,()=>true);
  h.element('#importConfirm').checked=true;
  h.element('#manuscriptTitle').value='副本';
  h.ctx.result={project:{id:'book2',branch_id:'b2'},state:{project:{id:'book2'},branch_id:'b2'},creation_key:'other'};
  await assert.rejects(h.ctx.submit(),/重试/);
  assert.equal(h.messages.length,0);
  h.ctx.result.creation_key='operation-01';
  await h.ctx.submit();
  assert.deepEqual(h.messages,['book2']);
  assert.deepEqual(h.writes[0],h.writes[1]);
});
test('旧书参考导入遇到空回复、错用途、错预览号或错书不能报成功',async()=>{
  for(const bad of [{},{mode:'manuscript'},{preview_id:'wrong'},{reference:{project_id:'other'}}]){
    const h=setup();
    const preview={preview_id:'import_1',source_sha256:'sha1',metadata:{suggested_title:'书'},warnings:[],chapters:[chapter]};
    h.ctx.authorImportPreview('书.txt',preview);
    h.element('#importBookMode').value='reference';
    const valid={preview_id:preview.preview_id,mode:'reference',reference:{id:'ref',project_id:book.id,
      branch_id:'main',source_sha256:preview.source_sha256,title:'书',metadata:{chapter_count:1}}};
    h.ctx.result=Object.keys(bad).length?{...valid,...bad}:bad;
    const button=h.element('[data-import-confirm]');
    await button.onclick();
    assert.equal(h.messages.length,0);
    assert.match(h.element('.form-error').textContent,/核对/);
    h.ctx.result=valid;
    h.ctx.authorJSON=async()=>({references:[valid.reference]});
    await button.onclick();
    assert.deepEqual(h.writes[0],h.writes[1]);
    assert.deepEqual(h.messages,['所见章节已经完整导入']);
  }
});

test('预览编号相同但作品名、章名或正文不一致时只允许重试原请求',async()=>{
  for(const bad of ['book','title','body','missing','branch']){
    const h=setup();
    const fields=['#importBookTitle','#importBookMode','[data-import-merge]'].map(h.element);
    h.wrap.querySelectorAll=key=>key.includes('input,')?fields:[];
    const preview={preview_id:'import_2',source_sha256:'sha2',metadata:{suggested_title:'旧稿'},warnings:[],chapters:[chapter]};
    h.ctx.authorImportPreview('书.txt',preview);
    h.element('#importBookMode').value='manuscript';
    const project={id:'book2',title:'旧稿',branch_id:'b2'};
    const good={preview_id:preview.preview_id,mode:'manuscript',project,state:{project,branch_id:'b2',chapters:[chapter]}};
    const changed=structuredClone(good);
    if(bad==='book')changed.project.title='旧的导入';
    if(bad==='title')changed.state.chapters[0].title='错误章名';
    if(bad==='body')changed.state.chapters[0].body='旧正文';
    if(bad==='missing')changed.state.chapters=[];
    if(bad==='branch')changed.state.branch_id='别的版本';
    h.ctx.result=changed;
    const button=h.element('[data-import-confirm]');
    await button.onclick();
    assert.deepEqual(h.messages,[],bad);
    assert.match(h.element('.form-error').textContent,/核对/);
    assert.ok(fields.every(control=>control.disabled));
    h.ctx.result=good;
    await button.onclick();
    assert.equal(h.writes.length,2);
    assert.deepEqual(h.writes[1],h.writes[0]);
    assert.deepEqual(h.messages,['book2']);
  }
});

test('参考书不能认领相同原文件的另一书名，回读也必须核对保存结果',async()=>{
  const h=setup();
  const preview={preview_id:'import_3',source_sha256:'sha3',metadata:{suggested_title:'资料一'},warnings:[],chapters:[chapter]};
  h.ctx.authorImportPreview('书.txt',preview);
  h.element('#importBookMode').value='reference';
  const reference={id:'ref',project_id:book.id,branch_id:'main',source_sha256:preview.source_sha256,
    title:'资料一',metadata:{chapter_count:1}};
  h.ctx.result={preview_id:preview.preview_id,mode:'reference',reference:{...reference,title:'资料二'}};
  const button=h.element('[data-import-confirm]');
  h.ctx.authorJSON=async()=>({references:[reference]});
  await button.onclick();
  assert.deepEqual(h.messages,[]);
  assert.match(h.element('.form-error').textContent,/核对/);
  h.ctx.result.reference=reference;
  h.ctx.authorJSON=async()=>({references:[{...reference,title:'别的名字'}]});
  await button.onclick();
  assert.deepEqual(h.messages,[]);
  assert.match(h.element('.form-error').textContent,/核对/);
  h.ctx.authorJSON=async()=>({references:[reference]});
  await button.onclick();
  assert.equal(h.writes.length,2);
  assert.deepEqual(h.writes[1],h.writes[0]);
  assert.deepEqual(h.messages,['所见章节已经完整导入']);
});
