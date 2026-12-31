'use strict';
// 真实草稿缓存、重开、合并和回执核对逻辑。窗口、存储和书库全在内存里模拟。
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(process.argv[2] || path.join(__dirname,'..'));
const source = name => fs.readFileSync(path.join(root,'frontend',name),'utf8');
const entry = source('author-workspace.js');
const closeSource = entry.slice(entry.indexOf('function workspaceCloseReasons()'),entry.indexOf('MoyuStudioAppUpdater.init()'));

function inMemoryStorage() {
  const items = new Map();
  return {
    get length(){return items.size;}, key:i=>[...items.keys()][i]??null,
    getItem:key=>items.get(key)??null, setItem:(key,value)=>items.set(key,String(value)),
    removeItem:key=>items.delete(key),
  };
}

function fixture(){
  const local = inMemoryStorage();
  const writes = [];
  const original = {id:'c1',title:'第一章',body:'已保存稿',status:'草稿',revision_id:'r1',updated:1};
  let server = {project:{id:'p1',title:'测试作品',goal:100},version:1,branch_id:'main',head_revision:'h1',
    chapters:[original,{...original,id:'c2',title:'第二章'}],memory:[],records:[],plot:{setup:[],develop:[],payoff:[]}};
  local.setItem('mo-yu-novel-v1:current-project','p1');
  async function fetch(route,options){
    if(route==='/api/desktop/draft-flush')return {status:202};
    assert.equal(route,'/api/state');
    if(options.method==='PUT'){
      const data=JSON.parse(options.body);
      writes.push(data);
      server={...server,chapters:data.chapters.map((c,i)=>({...c,revision_id:'r2-'+i})),version:2,head_revision:'h2'};
    }
    return {ok:true,status:200,json:async()=>structuredClone(server)};
  }
  async function open(){
    const events={};
    const window={
      addEventListener(name,handler){(events[name]??=[]).push(handler);},
      emit(name,event){for(const handler of events[name]||[])handler(event);},
    };
    const context=vm.createContext({localStorage:local,sessionStorage:inMemoryStorage(),navigator:{},
      crypto,Headers,AbortController,window,location:{protocol:'moyu:'},fetch,
      setTimeout:()=>1,clearTimeout(){},document:{querySelectorAll:()=>[],addEventListener(){},
        querySelector:q=>['#importBtn','#finalCheckBtn'].includes(q)?{}:null},
      authorRememberEditorPosition(){},authorCacheBlueprint(){},authorBlueprintDirty:false,
      authorBlueprintLocked:()=>false,authorDetailDrafts:{unsaved:()=>false},adopting:false,
      watchCandidateAfterClosePrompt(){}});
    const run=code=>vm.runInContext(code,context);
    for(const file of ['editor-sync.js','workspace/window-drafts.js','app.js'])run(source(file));
    run(closeSource);
    await run('windowDrafts.ready');
    run('renderAfterStateRead=()=>{};taskQueue={scheduled:()=>true,schedule(){}};restoreInitialManuscript()');
    return {run,close(){
      const event={preventDefault(){this.blocked=true;}};
      window.emit('beforeunload',event);
      assert.equal(event.blocked,true,'未提交的正文仍须提示');
      window.emit('pagehide',{persisted:false});
    }};
  }
  return {open,writes,local};
}

for(const field of ['title','body']){
  test('关窗时超长'+(field==='title'?'章名':'正文')+'不丢其他章，修正后才写入书库',async()=>{
    const f=fixture();
    const first=await f.open();
    assert.equal(await first.run('hydrate()'),true);
    const valid=(field==='title'?'𠀀'.repeat(500):'文'.repeat(1999999)+'𠀀');
    const tooLong=valid+'末';
    const other='另一章的未保存正文';
    first.run('(field,text,other)=>{backendOnline=false;state.chapters[1].body=other;state.chapters[0][field]=text;save()}')(field,tooLong,other);
    assert.equal(first.run('normalizeState(state)'),null,'书库读取和稿件导入仍须拒绝超限内容');
    first.close();
    const cached=JSON.parse(f.local.getItem('mo-yu-novel-v1:p1'));
    assert.ok(cached.chapters[0][field]===tooLong);
    assert.equal(cached.chapters[1].body,other);
    const next=await f.open();
    const restored=next.run('state.chapters[0].'+field);
    const actual=next.run('state.chapters[1]?.body');
    const hydrated=await next.run('hydrate()');
    const after=JSON.parse(f.local.getItem('mo-yu-novel-v1:p1'));
    assert.deepEqual([restored===tooLong,actual===other,after.chapters[1]?.body===other],
      [true,true,true],'重开时超长字段、其他章节及重连后的缓存都应保留');
    assert.equal(hydrated,true);
    assert.equal(next.run('isDirty()&&shouldBlockWorkspaceClose()'),true);
    assert.equal(f.writes.length,0);
    assert.match(next.run('saveError'),field==='title'?/第 1 章标题超过 500 字.*缩短/:/第 1 章正文超过 200 万字.*缩短/);
    next.run('state.chapters[0].'+field+'=state.chapters[0].'+field+'.slice(0,-1);save()');
    assert.equal(await next.run('syncBackend()'),true);
    assert.equal(f.writes.length,1);
    assert.ok(f.writes[0].chapters[0][field]===valid);
    assert.equal(f.writes[0].chapters[1].body,other);
    assert.equal(next.run('isDirty()||shouldBlockWorkspaceClose()'),false);
    assert.equal(f.local.getItem('mo-yu-novel-v1:p1:dirty'),null);
  });
}

test('活跃窗口独占草稿，未标记和结构损坏的缓存仍拒读',async()=>{
  const f=fixture();
  const first=await f.open();
  assert.equal(await first.run('hydrate()'),true);
  first.run('backendOnline=false;state.chapters[0].title="章".repeat(501);state.chapters[1].body="仅窗口一";save()');
  assert.equal(first.run('cacheDraft()'),true);
  const other=await f.open();
  assert.notEqual(other.run('state.chapters[1]?.body'),'仅窗口一');
  assert.equal(await other.run('hydrate()'),true);
  assert.equal(other.run('state.chapters[1].body'),'已保存稿');
  assert.equal(f.writes.length,0);
  assert.equal(JSON.parse(f.local.getItem('mo-yu-novel-v1:p1')).chapters[1].body,'仅窗口一');
  assert.equal(first.run('readCachedDraft(JSON.stringify({...state,chapters:[{...chapter(),body:7}]}))'),null);
  assert.equal(first.run('readCachedDraft(JSON.stringify({...state,chapters:[{...chapter(),id:"?"}]}))'),null);
  assert.equal(first.run('draftCache.dirty=false;readCachedDraft(JSON.stringify(state))'),null);
});

test('重开超长章名稿时仍能核对前一次提交后又改过的正文',async()=>{
  const f=fixture();
  const first=await f.open();
  assert.equal(await first.run('hydrate()'),true);
  first.run('draftCache.sentFields=new Map([["c2",new Map([["body","已发出的中间稿"]])]])');
  first.run('backendOnline=false;state.chapters[0].title="章".repeat(501);state.chapters[1].body="已撤销重写";save()');
  first.close();
  const next=await f.open();
  assert.equal(next.run('draftCache.sentFields?.get("c2")?.get("body")'),null);
  assert.equal(next.run('confirmedState.chapters[1].body'),'已保存稿');
  assert.equal(next.run('state.chapters[1].body'),'已撤销重写');
  assert.equal(f.writes.length,0);
});
