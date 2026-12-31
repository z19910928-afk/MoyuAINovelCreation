'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const test=require('node:test');
const root=path.resolve(__dirname,'..');
const source=fs.readFileSync(path.join(root,'frontend/app.js'),'utf8');
const cut=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i+1);assert.ok(i>=0&&j>i,`缺少片段 ${a}`);return source.slice(i,j)};
const oneLine=a=>{const i=source.indexOf(a);assert.ok(i>=0,`缺少片段 ${a}`);return source.slice(i,source.indexOf('\n',i))};
const code=[
 oneLine('function safeId('),oneLine('function cacheKey('),oneLine('function normalizeState('),
 cut('function chapterLengthError(', 'function normalizeManuscript('),
 cut('function normalizeManuscript(', 'const draftWriter='),
 cut('function encodeDraftBase(', 'function isDirty('),
 cut('function isDirty(', 'function showDesktopRecovery(')
].join('\n');
const project=id=>({id,title:'合成'+id,summary:'',genre:'',goal:50000,book_status:'writing'});
const book=(id,version=1,branch='main')=>({project:project(id),version,head_revision:'h'+version,branch_id:branch,
 chapters:[{id:'c1',title:'第一章',body:id+'正文1',status:'草稿',updated:1,revision_id:'r1'},
  {id:'c2',title:'第二章',body:id+'正文2',status:'草稿',updated:1,revision_id:'r2'}],records:[],memory:[],plot:{setup:[],develop:[],payoff:[]}});
function harness(initial){
 const data=new Map(),localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};
 const storage={get:k=>data.get(k)??null,set:(k,v)=>{data.set(k,String(v));return true},remove:k=>{data.delete(k);return true}};
 const ctx=vm.createContext({KEY:'mo-yu-novel-v1',storage,sessionStorage:localStorage,requestedProject:'A',
  state:initial.state,confirmedState:initial.confirmedState??initial.state,draftCache:initial.draftCache??null,
  mergePending:null,draftTimer:null,draftHasContent:true,saveError:'',backendOnline:true,draftWriter:'this-window',
  windowDrafts:{markWriter:()=>true},location:{protocol:'http:'},nativeFetch:null,structuredClone,
  crypto:{randomUUID:()=> 'draft-id'},setTimeout,clearTimeout,saveIndicator(){},
  MoyuSync:{sameDraft:(a,b)=>JSON.stringify(a)===JSON.stringify(b),copy:structuredClone,
   normalizeAliases:v=>v==null?[]:Array.isArray(v)?v.map(String):null}});
 vm.runInContext(code,ctx);
 return {run:s=>vm.runInContext(s,ctx),storage,set:(k,v)=>data.set(k,v),get:k=>data.get(k)};
}
const rootKey='mo-yu-novel-v1:A';
const cache=v=>({root:rootKey,key:rootKey,dirty:false,owner:'this-window',pending:false,sentFields:null,version:v});
function assertKeptVersionTwo(label){
 const local=book('A',1),saved=book('A',2);
 saved.chapters[1].body='第二章已确认的新稿';
 const h=harness({state:local,draftCache:cache(1)});
 h.set(rootKey,JSON.stringify(saved));
 assert.equal(h.run('cacheDraft()'),true,label);
 assert.equal(JSON.parse(h.storage.get(rootKey)).version,2,label);
 assert.equal(JSON.parse(h.storage.get(rootKey)).chapters[1].body,'第二章已确认的新稿',label);
}
test('旧窗口切书不让同书同分支已确认稿从版本2退到1',()=>assertKeptVersionTwo('切书'));
test('晚到回读不让已确认明稿从版本2退到1',()=>assertKeptVersionTwo('晚到回读'));
test('未保存本地编辑不被已确认高版本阻断',()=>{
 const saved=book('A',2),local=book('A',1),confirmed=structuredClone(local);
 local.chapters[0].body='尚未保存的本地修改';
 const h=harness({state:local,confirmedState:confirmed,draftCache:cache(1)});
 h.set(rootKey,JSON.stringify(saved));
 assert.equal(h.run('cacheDraft()'),true);
 const written=JSON.parse(h.storage.get(rootKey));
 assert.equal(written.version,1);assert.equal(written.chapters[0].body,'尚未保存的本地修改');
 assert.equal(h.storage.get(rootKey+':dirty'),'1');
});
test('其他窗口未保存稿不被干净旧窗口覆盖',()=>{
 const saved=book('A',2),local=book('A',1),secondary=rootKey+':draft:other';
 saved.chapters[0].body='窗口乙未保存稿';
 const h=harness({state:local,draftCache:{...cache(1),key:secondary}});
 h.set(rootKey,JSON.stringify(saved));h.set(rootKey+':dirty','1');
 assert.equal(h.run('cacheDraft()'),true);
 assert.equal(h.storage.get(rootKey+':dirty'),'1');
 assert.equal(JSON.parse(h.storage.get(rootKey)).chapters[0].body,'窗口乙未保存稿');
});
test('本地更高但无效、异书或同书异分支均不误拦',()=>{
 const local=book('A',1);
 const invalid=[{...book('A',4),chapters:null},{...book('A',4),version:'4'},
  book('B',4),book('A',4,'other')];
 for(const bad of invalid){
  const h=harness({state:local,draftCache:cache(1)});
  h.set(rootKey,JSON.stringify(bad));
  assert.equal(h.run('cacheDraft()'),true);
  assert.equal(JSON.parse(h.storage.get(rootKey)).version,1);
  assert.equal(JSON.parse(h.storage.get(rootKey)).project.id,'A');
  assert.equal(JSON.parse(h.storage.get(rootKey)).branch_id,'main');
 }
});
test('恢复后重新读取与同等版本内容更新不误判',()=>{
 const saved=book('A',2),local=book('A',1);
 const h=harness({state:local,draftCache:cache(1)});
 h.set(rootKey,JSON.stringify(saved));
 assert.equal(h.run('cacheDraft()'),true);
 assert.equal(JSON.parse(h.storage.get(rootKey)).version,2);
 const reread=book('A',2);reread.chapters[0].body='恢复后读回的新内容';
 h.run('state=JSON.parse(JSON.stringify('+JSON.stringify(reread)+'));confirmedState=structuredClone(state)');
 assert.equal(h.run('cacheDraft()'),true);
 const written=JSON.parse(h.storage.get(rootKey));
 assert.equal(written.version,2);assert.equal(written.chapters[0].body,'恢复后读回的新内容');
});
