'use strict';
// 仅执行应用内的保存、切书、重连与冲突处理。书库、窗口和计时器均为独立的内存替身。
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');

const read = name => fs.readFileSync(path.join(__dirname,'../frontend',name),'utf8');
const source = read('app.js');
function part(start,end){
  const i=source.indexOf(start),j=source.indexOf(end,i+1);
  assert.ok(i>=0 && j>i,'未找到应用代码段 '+start+' … '+end);
  return source.slice(i,j);
}
const listener=read('author-workspace.js').split('\n').find(line=>line.includes("window.addEventListener('online'"));
assert.match(listener,/reconnect/);
const application = new vm.Script([
  part('const API_BASE=', 'const deskNoteCompositions='),
  part('function setWorkspaceView(', 'function requireWorkspace('),
  part('function openDraftCache(', 'function showDesktopRecovery('),
  part('async function readServerState(', 'function refreshProjectHeader('),
  part('async function hydrate(){', 'function commitChapterLedger('),
  part('function readCachedDraft(', 'function save(){'),
  part('function esc(s=', 'function localSearchResults('),
  part('function chapter(id=activeChapter)', '// 先按注册的逆序'),
  listener,
  '({replaceWorkspaceData,selectWorkspaceChapter,setWorkspaceView,hydrate,syncBackend,chapter,showMergeConflict,get error(){return saveError},get pending(){return mergePending}})'
].join('\n'));

const local='甲窗正文', remote='乙窗正文', manual='手动改出的第三稿';
// 只解析旧整理稿区的实际标记。找不到区域时不得伪造一个可用的控件。
function parsePrevious(html,field,elements){
  const selector='[data-merge-previous]',button='[data-merge-previous-discard]';
  const section=html.match(/<section\b[^>]*\bdata-merge-previous(?=[\s=>])[^>]*>([\s\S]*?)<\/section>/u);
  if(!section)return;
  const decode=text=>text.replace(/^\n/u,'').replace(/&(amp|lt|gt|quot|#39);/gu,
    (_,k)=>({amp:'&',lt:'<',gt:'>',quot:'"', '#39':"'"}[k]));
  const area=field();
  area.labels=Array.from(section[1].matchAll(/<span data-merge-previous-label[^>]*>([^<]*)<\/span>/gu),m=>decode(m[1]));
  area.texts=Array.from(section[1].matchAll(/<textarea\b([^>]*\bdata-merge-previous-text\b[^>]*)>([^<]*)<\/textarea>/gu),m=>{
    const input=field(/\bai-hidden\b/u.test(m[1]));
    input.value=decode(m[2]);input.readOnly=/\sreadonly\b/u.test(m[1]);
    input.hidden=/\shidden\b/u.test(m[1]);input.disabled=/\sdisabled\b/u.test(m[1]);
    input.select=()=>{input.focus();input.selectionStart=0;input.selectionEnd=input.value.length};
    return input;
  });
  const tag=section[1].match(/<button\b[^>]*\bdata-merge-previous-discard\b[^>]*>/u)?.[0];
  assert.match(tag,/data-merge-previous-discard/u);
  const discard=field(/\bai-hidden\b/u.test(tag));
  discard.textContent=section[1].match(/<button[^>]*\bdata-merge-previous-discard\b[^>]*>([^<]*)/u)[1];
  discard.disabled=/\sdisabled\b/u.test(tag);discard.hidden=/\shidden\b/u.test(tag);
  const confirmTag=section[1].match(/<div\b[^>]*\bdata-merge-previous-confirm\b[^>]*>/u)?.[0];
  assert.match(confirmTag,/data-merge-previous-confirm/u);
  const confirm=field();
  confirm.hidden=/\shidden\b/u.test(confirmTag);
  const confirmHtml=section[1].slice(section[1].indexOf(confirmTag));
  confirm.textContent=decode(confirmHtml.match(/<p\b[^>]*>([\s\S]*?)<\/p>/u)?.[1]??'');
  const cancelTag=confirmHtml.match(/<button\b[^>]*\bdata-merge-previous-cancel\b[^>]*>/u)?.[0];
  const yesTag=confirmHtml.match(/<button\b[^>]*\bdata-merge-previous-confirm-yes\b[^>]*>/u)?.[0];
  assert.match(cancelTag,/data-merge-previous-cancel/u);
  assert.match(yesTag,/data-merge-previous-confirm-yes/u);
  const cancel=field();
  cancel.hidden=/\shidden\b/u.test(cancelTag);cancel.disabled=/\sdisabled\b/u.test(cancelTag);
  cancel.textContent=confirmHtml.match(/<button[^>]*\bdata-merge-previous-cancel\b[^>]*>([^<]*)/u)[1];
  cancel.blocked=()=>confirm.hidden;
  const confirmYes=field();
  confirmYes.hidden=/\shidden\b/u.test(yesTag);confirmYes.disabled=/\sdisabled\b/u.test(yesTag);
  confirmYes.textContent=confirmHtml.match(/<button[^>]*\bdata-merge-previous-confirm-yes\b[^>]*>([^<]*)/u)[1];
  confirmYes.blocked=()=>confirm.hidden;
  area.confirm=confirm;area.cancel=cancel;area.confirmYes=confirmYes;
  area.remove=()=>{for(const key of [...elements.keys()])if(key.startsWith('[data-merge-previous'))elements.delete(key)};
  elements.set(selector,area);elements.set(button,discard);
  elements.set('[data-merge-previous-confirm]',confirm);
  elements.set('[data-merge-previous-cancel]',cancel);
  elements.set('[data-merge-previous-confirm-yes]',confirmYes);
}
function dialog(document){
  const listeners={},elements=new Map();
  function field(hidden=false){
    const classes=new Set(hidden?['ai-hidden']:[]);
    return {hidden:false,disabled:false,value:'',textContent:'',
      classList:{toggle:(k,on)=>on?classes.add(k):classes.delete(k),remove:k=>classes.delete(k)},
      get visible(){return !this.hidden&&!classes.has('ai-hidden')&&!(this.blocked&&this.blocked())},
      focus(){assert.ok(this.visible&&!this.disabled);document.activeElement=this},
      setAttribute(k){elements.set('['+k+']',this)},removeAttribute(k){elements.delete('['+k+']')},
      click(){assert.ok(this.visible&&!this.disabled);return this.onclick()}
    };
  }
  const later=field(),discard=field(true);
  elements.set('[data-close]',later);elements.set('[data-merge-discard]',discard);
  return {later,discard,dataset:{},open:false,setAttribute(){},
    set innerHTML(html){
      parsePrevious(html,field,elements);
      const tag=html.match(/<button[^>]*\bdata-merge-discard\b[^>]*>/u)?.[0];
      assert.match(tag,/\bai-hidden\b/);
      discard.textContent=html.match(/<button[^>]*\bdata-merge-discard\b[^>]*>([^<]*)/u)[1];
      discard.hidden=/\bhidden(?:\s|>)/u.test(tag);
      discard.disabled=/\bdisabled(?:\s|>)/u.test(tag);
      const matches=[...html.matchAll(/<textarea data-merge-text[^>]*>([^<]*)<\/textarea>/gu)];
      assert.equal(matches.length,1);
      const select=field(),input=field(true);
      select.value='local';input.defaultValue=input.value=matches[0][1];
      this.row={select,input,querySelector:s=>s==='select'?select:input};
    },
    querySelectorAll(s){assert.equal(s,'[data-conflict-index]');return [this.row]},
    querySelector(s){
      if(s.startsWith('[data-merge-previous'))return elements.get(s)??null;
      if(!elements.has(s))elements.set(s,field());return elements.get(s);
    },
    choose(value){this.row.select.value=value;this.row.select.onchange()},
    edit(text){this.choose('manual');assert.ok(this.row.input.visible);this.row.input.value=text},
    addEventListener(k,f){listeners[k]=f},
    escape(repeat=false){listeners.keydown({key:'Escape',repeat,preventDefault(){},stopPropagation(){}})},
    cancel(){listeners.cancel({preventDefault(){},stopPropagation(){}})},
    showModal(){this.open=true},close(){this.open=false},
    remove(){assert.equal(document.box,this);document.box=null;document.activeElement=null}
  };
}

function fixture(){
  const noop=()=>{},events={},memory=new Map(),puts=[],reads=[],downloads=[];
  let server;
  const document={box:null,activeElement:null,body:{append(box){assert.equal(document.box,null);document.box=box}},
    createElement(tag){assert.equal(tag,'dialog');return dialog(document)},
    querySelector:s=>s==='[data-merge-dialog]'?document.box:null,querySelectorAll:()=>[]};
  const env={MoyuSync:require('../frontend/editor-sync.js'),document,location:{protocol:'http:'},Headers,AbortController,
    crypto:{randomUUID},window:{addEventListener:(n,f)=>events[n]=f},setTimeout:()=>1,clearTimeout:noop,
    KEY:'draft',views:{editor:true,dashboard:true},windowDrafts:{writer:'page',hasPending:()=>false,markWriter:()=>true,liveWriter:()=>false},
    readWindowValue:noop,sessionStorage:{getItem:noop,setItem:noop,removeItem:noop},
    localStorage:{get length(){return memory.size},key:i=>[...memory.keys()][i]},
    storage:{get:k=>memory.get(k),set:(k,v)=>{memory.set(k,v);return true},remove:k=>memory.delete(k)},
    loadCandidates:()=>new Map(),releaseDecidedCandidateCopies:noop,editorCompositionBlocksNavigation:()=>false,
    setModelStatus:noop,saveIndicator:noop,syncReferenceScope:noop,updateCandidateRevisionControls:noop,
    refreshChapterReviewPill:noop,toast:noop,renderAfterStateRead:noop,bookNavigation:{refreshModels:noop},
    downloadText:(name,text,type)=>downloads.push([name,text,type]),exportFilename:ext=>'draft.'+ext,
    taskQueue:{reset:noop,scheduled:()=>true,schedule:noop},
    async fetch(url,{method='GET',headers,body}){
      assert.equal(url,'/api/state');
      const id=headers.get('X-Moyu-Project'),branch=headers.get('X-Moyu-Branch');
      if(method==='PUT'){
        const sent=JSON.parse(body);
        puts.push([id,branch,sent.chapters[0].body]);
        if(sent.version===3)return {ok:false,status:409,json:async()=>({error:'版本冲突'})};
        assert.equal(sent.version,server.version);
        server={...server,version:server.version+1,head_revision:'h5',chapters:sent.chapters};
        server.chapters[0].revision_id='r5';
      }else reads.push([id,branch,server.version]);
      return {ok:true,status:200,json:async()=>structuredClone(server)};
    }
  };
  const app=application.runInNewContext(env);
  // 每次都真实切换作用域、读取第三版、提交本地修改，再从 409 读回第四版冲突。
  async function conflict(id='book',branch='main'){
    server={version:3,head_revision:'h3',branch_id:branch,project:{id,title:'书',goal:50000},
      records:[],plot:{setup:[],develop:[],payoff:[]},memory:[],
      chapters:['a','b'].map(key=>({id:key,title:'标题'+key,body:'原稿'+key,status:'草稿',updated:1,revision_id:'r'+key}))};
    app.replaceWorkspaceData(id,branch,null);
    assert.equal(await app.hydrate(),true,app.error);
    Object.assign(app.chapter('a'),{updated:3,body:local});
    Object.assign(server.chapters[0],{updated:2,body:remote,revision_id:'r4'});
    Object.assign(server,{version:4,head_revision:'h4'});
    assert.equal(await app.syncBackend(),false);
    assert.equal(app.error,'');assert.ok(document.box.open);
    assert.deepEqual(reads.slice(-2),[[id,branch,3],[id,branch,4]]);
    assert.deepEqual(puts.at(-1),[id,branch,local]);
    assert.ok(document.box.discard.hidden&&document.box.discard.disabled);
    assert.equal(document.box.row.input.defaultValue,local);
  }
  return {app,document,conflict,puts,reads,downloads,get server(){return server},get box(){return document.box},
    postpone(text=manual,hidden=false,escape=false){
      this.box.edit(text);
      if(hidden)this.box.choose('remote');
      if(escape)this.box.escape();else this.box.later.click();
      assert.equal(this.box,null);
      assert.ok(![...memory.values()].some(v=>v.includes(manual)),'手写稿不得写入跨页缓存');
    },
    async online(){
      const before=reads.length;await events.online();
      assert.equal(reads.length,before+1);assert.equal(app.error,'');assert.ok(this.box.open);
    }
  };
}

for(const [label,text,hidden,escape] of [
  ['暂缓',manual,false,false],['按 Esc',manual,false,true],
  ['隐藏手写框再暂缓',manual,true,false],['清空手写框再按 Esc','',false,true]
]){
  test(label+'，同页同稿重连后保留整理内容，确认只提交一次',async()=>{
    const page=fixture();await page.conflict();page.postpone(text,hidden,escape);
    await page.online();
    const {box,app,puts}=page;
    assert.equal(box.row.input.value,text);assert.equal(box.row.input.visible,!hidden);
    assert.equal(box.row.select.value,hidden?'local':'manual');
    assert.equal(puts.length,1);
    box.choose('manual');await box.querySelector('[data-merge]').click();
    assert.deepEqual(puts,[['book','main',local],['book','main',text]]);
    assert.equal(page.server.chapters[0].body,text);assert.equal(page.server.chapters[1].body,'原稿b');
    assert.equal(app.pending,null);assert.equal(app.error,'');assert.equal(page.box,null);
  });
}

for(const [label,change] of [
  ['仅书库版本改变',p=>p.server.version++],
  ['仅书库正文改变',p=>p.server.chapters[0].body='乙窗新正文'],
  ['仅本页正文改变',p=>p.app.chapter('a').body='甲窗新正文']
]){
  test(label+'，暂缓手写稿不带入新冲突',async()=>{
    const page=fixture();await page.conflict();page.postpone();change(page);await page.online();
    assert.equal(page.box.row.input.value,page.app.chapter('a').body);
    assert.equal(page.box.row.select.value,'local');assert.equal(page.puts.length,1);
  });
}

for(const [label,id,branch] of [['切到另一书','other','main'],['切到同书另一分支','book','alternate']]){
  test(label+'，相同章号、正文和版本不复用旧手写',async()=>{
    const page=fixture();await page.conflict();page.postpone();await page.conflict(id,branch);
    assert.equal(page.box.row.input.value,local);assert.equal(page.box.row.select.value,'local');
    assert.equal(page.puts.length,2);assert.equal(page.app.pending.remote.version,4);
    assert.equal(page.app.pending.remote.chapters[0].body,remote);
  });
}

test('两窗口同一冲突各自暂缓，重连时手写稿互不影响',async()=>{
  const a=fixture(),b=fixture();await a.conflict();await b.conflict();
  a.postpone();b.postpone('另一窗口整理稿');await b.online();await a.online();
  assert.equal(a.box.row.input.value,manual);assert.equal(b.box.row.input.value,'另一窗口整理稿');
});

test('冲突已过期时拒绝保存，Esc 不放弃，可以继续整理，再主动放弃后不回填',async()=>{
  const page=fixture();await page.conflict();page.postpone();page.app.showMergeConflict();
  const {app,box,document}=page;
  assert.equal(box.row.input.value,manual);box.choose('remote');
  app.chapter('a').body='甲窗后续输入';
  await box.querySelector('[data-merge]').click();box.escape();
  assert.equal(page.box,box);assert.ok(box.open);assert.equal(page.puts.length,1);
  assert.equal(app.chapter('a').body,'甲窗后续输入');
  assert.match(box.querySelector('[data-merge-notice]').textContent,/请先复制/);
  assert.equal(box.querySelector('[data-close]'),box.discard);
  assert.ok(box.discard.visible&&!box.discard.disabled);
  box.later.click();assert.equal(document.activeElement,box.row.input);assert.equal(box.row.input.value,manual);
  box.discard.click();assert.equal(page.box,null);
  // 恢复相同原文再开同一冲突，确保放弃真正清除了整理稿，而非只被新旧稿差异遮住。
  app.chapter('a').body=local;app.showMergeConflict();
  assert.equal(page.box.row.input.value,local);assert.equal(page.box.row.select.value,'local');
  assert.equal(page.puts.length,1);
});

test('冲突窗口未关闭，完全相同的重读不阻止确认手写稿',async()=>{
  const page=fixture();await page.conflict();
  const original=page.box;original.edit(manual);await page.online();
  assert.equal(page.box,original);assert.equal(page.puts.length,1);
  await original.querySelector('[data-merge]').click();
  assert.equal(page.box,null);assert.equal(page.puts.length,2);
  assert.equal(page.server.chapters[0].body,manual);
});

test('冲突窗口未关闭，版本改变后旧选择不能提交，继续整理可取回输入',async()=>{
  const page=fixture();await page.conflict();
  const original=page.box;original.edit(manual);page.server.version++;await page.online();
  await original.querySelector('[data-merge]').click();original.escape();
  assert.equal(page.box,original);assert.equal(page.puts.length,1);
  assert.match(original.querySelector('[data-merge-notice]').textContent,/请先复制/);
  original.later.click();assert.equal(page.document.activeElement,original.row.input);
  assert.equal(original.row.input.value,manual);
  original.discard.click();page.app.showMergeConflict();
  assert.equal(page.box.row.input.value,local);assert.equal(page.app.pending.remote.version,5);
  assert.equal(page.puts.length,1);
});

function previous(box){
  const area=box.querySelector('[data-merge-previous]');
  if(!area)return [];
  assert.ok(area.texts.length,'只读区必须有可选中文字');
  return area.texts.map(input=>{
    assert.ok(input.readOnly&&input.visible&&!input.disabled);
    input.select();
    return input.value.slice(input.selectionStart,input.selectionEnd);
  });
}
for(const [label,change] of [
  ['仅版本变化',p=>p.server.version++],
  ['远端改正文',p=>{p.server.version++;p.server.chapters[0].body='远端后写的正文'}],
  ['本页继续写',p=>p.app.chapter('a').body='本页后写的正文']
]){
  test(label+'，旧手写只读可选，再暂缓重开也不覆盖新稿',async()=>{
    const page=fixture();await page.conflict();
    const old=page.box;
    page.postpone(manual,true,true);change(page);
    const latest=page.app.chapter('a').body;
    await page.online();
    assert.deepEqual(previous(page.box),[manual]);
    assert.equal(page.box.row.select.value,'local');assert.equal(page.box.row.input.value,latest);
    assert.equal(page.app.chapter('a').body,latest);assert.equal(page.puts.length,1);
    page.box.later.click();await page.online();
    assert.deepEqual(previous(page.box),[manual]);
    await old.querySelector('[data-merge]').onclick();
    assert.equal(page.puts.length,1);assert.equal(page.app.chapter('a').body,latest);
    page.box.edit('重新确认的新整理稿');await page.box.querySelector('[data-merge]').click();
    assert.equal(page.puts.length,2);assert.equal(page.server.chapters[0].body,'重新确认的新整理稿');
    assert.equal(page.server.chapters[1].body,'原稿b');
  });
}

test('同一基线的手写保留在编辑框，变化后旧稿可单独放弃，不删除当前手写',async()=>{
  const p=fixture();await p.conflict();p.postpone();await p.online();
  assert.equal(p.box.row.input.value,manual);assert.deepEqual(previous(p.box),[]);
  p.box.escape();p.server.version++;await p.online();
  assert.deepEqual(previous(p.box),[manual]);
  p.box.edit('现稿手写');p.box.querySelector('[data-merge-previous-discard]').click();
  assert.deepEqual(previous(p.box),[manual]);assert.equal(p.box.row.input.value,'现稿手写');
  assert.equal(p.box.querySelector('[data-merge-previous-confirm]').hidden,false);
  p.box.querySelector('[data-merge-previous-confirm-yes]').click();
  assert.deepEqual(previous(p.box),[]);assert.equal(p.box.row.input.value,'现稿手写');
  p.box.escape();await p.online();
  assert.equal(p.box.row.input.value,'现稿手写');assert.deepEqual(previous(p.box),[]);
  assert.equal(p.puts.length,1);
});

for(const [name,id,branch] of [['不同书','other','main'],['不同分支','book','alternate']]){
  test(name+'同章同版本不会显示上个作用域的只读整理稿',async()=>{
    const p=fixture();await p.conflict();p.postpone();
    p.server.chapters[0].body='同版变化';await p.online();assert.deepEqual(previous(p.box),[manual]);
    p.box.escape();await p.conflict(id,branch);
    assert.deepEqual(previous(p.box),[]);assert.equal(p.box.row.input.value,local);
    assert.equal(p.app.pending.remote.version,4);assert.equal(p.puts.length,2);
  });
}

test('过期窗口不能提交，放弃本轮输入不能删掉新窗口的旧稿',async()=>{
  const p=fixture();await p.conflict();p.postpone();
  p.server.version++;await p.online();const stale=p.box;
  assert.deepEqual(previous(stale),[manual]);stale.edit('本轮整理稿');
  p.server.version++;await p.online();await stale.querySelector('[data-merge]').click();
  assert.equal(p.puts.length,1);assert.equal(p.box,stale);
  stale.later.click();assert.equal(stale.row.input.value,'本轮整理稿');
  stale.discard.click();p.app.showMergeConflict();
  assert.deepEqual(previous(p.box),[manual]);assert.equal(p.box.row.input.value,local);
  p.box.querySelector('[data-merge-previous-discard]').click();
  assert.deepEqual(previous(p.box),[manual]);
  p.box.querySelector('[data-merge-previous-confirm-yes]').click();
  p.box.escape();await p.online();assert.deepEqual(previous(p.box),[]);
  assert.equal(p.puts.length,1);
});

test('连续两次变化分别找回带换行的原文与空稿，重复重读不复制出第三份',async()=>{
  const p=fixture(),text='\n旧稿 <甲> & "乙"\n第二行';await p.conflict();
  p.postpone(text);p.server.version++;await p.online();
  assert.deepEqual(previous(p.box),[text]);
  p.postpone('');p.server.version++;await p.online();
  p.box.escape();await p.online();
  assert.deepEqual(previous(p.box),[text,'']);
  const {labels}=p.box.querySelector('[data-merge-previous]');
  assert.equal(labels.length,2);assert.match(labels[0],/第 1 章.*正文/u);assert.match(labels[1],/清空/u);
  assert.equal(p.puts.length,1);
});

test('书库与本地相同，转为整书核对时旧整理稿仍可取回且不会自动写入',async()=>{
  const p=fixture();await p.conflict();p.postpone();
  p.server.version++;p.server.chapters[0].body=local;await p.online();
  assert.equal(p.app.pending.base,null);assert.deepEqual(previous(p.box),[manual]);
  assert.equal(p.box.row.select.value,'local');assert.equal(p.box.row.input.value,'');
  assert.equal(p.app.chapter('a').body,local);assert.equal(p.puts.length,1);
});

test('同页切章保留第一章手写，重读新版本后仍归第一章且不改第二章',async()=>{
  const p=fixture();await p.conflict();p.postpone();
  assert.ok(p.app.selectWorkspaceChapter('b'));assert.equal(p.app.chapter().id,'b');
  await p.online();assert.equal(p.box.row.input.value,manual);
  p.box.escape();p.server.version++;await p.online();
  assert.deepEqual(previous(p.box),[manual]);
  assert.match(p.box.querySelector('[data-merge-previous]').labels[0],/第 1 章.*正文/u);
  assert.equal(p.app.chapter().body,'原稿b');assert.equal(p.puts.length,1);
});

test('同页切视图再回正文，异稿重读不丢旧整理稿，也不回填',async()=>{
  const p=fixture();await p.conflict();assert.ok(p.app.setWorkspaceView('editor'));p.postpone();
  assert.ok(p.app.setWorkspaceView('dashboard'));assert.ok(p.app.setWorkspaceView('editor'));
  p.server.version++;await p.online();assert.deepEqual(previous(p.box),[manual]);
  assert.equal(p.box.row.input.value,local);assert.equal(p.puts.length,1);
});

test('仍是原冲突但本地改写，放弃本次只清当次整理，单列旧稿须另行放弃',async()=>{
  const p=fixture();await p.conflict();p.postpone();
  p.server.version++;await p.online();
  const active=p.app.pending,box=p.box;assert.deepEqual(previous(box),[manual]);
  box.edit('本轮输入');p.app.chapter('a').body='未重新读取的本地改动';
  await box.querySelector('[data-merge]').click();box.escape();
  assert.equal(p.app.pending,active);assert.equal(p.box,box);assert.equal(p.puts.length,1);
  assert.ok(box.discard.visible&&!box.discard.disabled);box.discard.click();assert.equal(p.box,null);
  p.app.showMergeConflict();
  assert.equal(p.app.pending,active);assert.deepEqual(previous(p.box),[manual]);
  assert.equal(p.box.row.input.value,'未重新读取的本地改动');assert.equal(p.box.row.select.value,'local');
  assert.equal(p.app.chapter('a').body,'未重新读取的本地改动');assert.equal(p.puts.length,1);
  assert.match(box.discard.textContent,/放弃本次整理稿/u);
  const all=p.box.querySelector('[data-merge-previous-discard]');
  assert.match(all.textContent,/放弃全部旧整理稿/u);all.click();
  assert.deepEqual(previous(p.box),[manual]);
  assert.equal(p.box.querySelector('[data-merge-previous-confirm]').hidden,false);
  p.box.querySelector('[data-merge-previous-confirm-yes]').click();
  assert.deepEqual(previous(p.box),[]);p.box.escape();
  p.app.chapter('a').body=local;p.app.showMergeConflict();
  assert.equal(p.box.row.input.value,local);assert.equal(p.box.row.select.value,'local');
  assert.deepEqual(previous(p.box),[]);assert.equal(p.puts.length,1);
});

test('放弃全部旧整理稿须二次确认，取消及 Esc 回到原对话框且不丢活跃稿与旧稿',async()=>{
  const p=fixture();await p.conflict();p.postpone(manual);p.server.version++;await p.online();
  assert.deepEqual(previous(p.box),[manual]);
  const box=p.box,old=box.querySelector('[data-merge-previous-discard]');
  const confirm=box.querySelector('[data-merge-previous-confirm]');
  const cancel=box.querySelector('[data-merge-previous-cancel]');
  const yes=box.querySelector('[data-merge-previous-confirm-yes]');
  box.edit('活跃整理稿');
  assert.equal(confirm.hidden,true);assert.equal(cancel.visible,false);assert.equal(yes.visible,false);
  old.click();
  assert.equal(confirm.hidden,false);assert.equal(old.visible,false);
  assert.match(confirm.textContent,/无法恢复/u);assert.match(confirm.textContent,/不会改动正文/u);
  assert.equal(cancel.textContent,'取消');assert.equal(yes.textContent,'确认放弃旧整理稿');
  assert.equal(p.document.activeElement,cancel);
  assert.deepEqual(previous(box),[manual]);assert.equal(box.row.input.value,'活跃整理稿');
  assert.equal(box.row.select.value,'manual');assert.equal(p.puts.length,1);assert.equal(p.downloads.length,0);
  box.escape(true);
  assert.equal(p.box,box);assert.equal(confirm.hidden,false);assert.deepEqual(previous(box),[manual]);
  box.escape();
  assert.equal(p.box,box);assert.ok(box.open);assert.equal(confirm.hidden,true);assert.equal(old.visible,true);
  assert.equal(p.document.activeElement,old);
  assert.deepEqual(previous(box),[manual]);assert.equal(box.row.input.value,'活跃整理稿');
  old.click();cancel.click();
  assert.equal(p.box,box);assert.equal(confirm.hidden,true);assert.equal(old.visible,true);
  assert.equal(p.document.activeElement,old);assert.deepEqual(previous(box),[manual]);
  assert.equal(box.row.input.value,'活跃整理稿');
  old.click();box.cancel();
  assert.equal(p.box,box);assert.equal(confirm.hidden,true);assert.equal(old.visible,true);
  assert.deepEqual(previous(box),[manual]);assert.equal(box.row.input.value,'活跃整理稿');
  box.escape();assert.equal(p.box,null);
  p.app.showMergeConflict();
  assert.deepEqual(previous(p.box),[manual]);
  assert.equal(p.box.row.input.value,'活跃整理稿');assert.equal(p.box.row.select.value,'manual');
  assert.equal(p.puts.length,1);assert.equal(p.downloads.length,0);
});

test('明确二次确认后才移除旧稿，活跃整理稿保留且不自动提交或导出',async()=>{
  const p=fixture();await p.conflict();p.postpone(manual);p.server.version++;await p.online();
  const box=p.box;box.edit('活跃整理稿');
  box.querySelector('[data-merge-previous-discard]').click();
  assert.equal(p.document.activeElement,box.querySelector('[data-merge-previous-cancel]'));
  assert.deepEqual(previous(box),[manual]);assert.equal(p.puts.length,1);assert.equal(p.downloads.length,0);
  box.querySelector('[data-merge-previous-confirm-yes]').click();
  assert.deepEqual(previous(box),[]);assert.equal(box.row.input.value,'活跃整理稿');
  assert.equal(p.document.activeElement,box.querySelector('#mergeHeading'));
  assert.equal(p.puts.length,1);assert.equal(p.downloads.length,0);
  box.escape();assert.equal(p.box,null);
  p.app.showMergeConflict();
  assert.deepEqual(previous(p.box),[]);assert.equal(p.box.row.input.value,'活跃整理稿');
  p.box.choose('manual');await p.box.querySelector('[data-merge]').click();
  assert.deepEqual(p.puts,[['book','main',local],['book','main','活跃整理稿']]);
  assert.equal(p.server.chapters[0].body,'活跃整理稿');
  assert.equal(p.downloads.length,0);
});

test('确认旧稿时版本已变不会删掉新一轮旧稿',async()=>{
  const p=fixture();await p.conflict();p.postpone(manual);p.server.version++;await p.online();
  const stale=p.box,old=stale.querySelector('[data-merge-previous-discard]');
  const confirm=stale.querySelector('[data-merge-previous-confirm]');
  old.click();assert.equal(confirm.hidden,false);
  p.server.version++;await p.online();
  const latest=p.app.pending;assert.equal(latest.remote.version,6);
  stale.querySelector('[data-merge-previous-confirm-yes]').click();
  assert.equal(p.box,stale);assert.ok(stale.open);assert.equal(confirm.hidden,true);assert.equal(old.visible,true);
  assert.deepEqual(previous(stale),[manual]);assert.equal(p.puts.length,1);assert.equal(p.downloads.length,0);
  stale.escape();assert.equal(p.box,null);
  p.app.showMergeConflict();
  assert.equal(p.box.open,true);assert.deepEqual(previous(p.box),[manual]);
  assert.equal(p.box.row.input.value,local);assert.equal(p.app.pending,latest);
  assert.equal(p.puts.length,1);assert.equal(p.downloads.length,0);
  p.box.querySelector('[data-merge-previous-discard]').click();
  p.box.querySelector('[data-merge-previous-confirm-yes]').click();
  assert.deepEqual(previous(p.box),[]);assert.equal(p.puts.length,1);
});

for(const [name,id,branch] of [['切换作品','other','main'],['切换分支','book','alternate']]){
  test('确认旧稿时'+name+'不会错删当前页旧稿',async()=>{
    const p=fixture();await p.conflict();p.postpone(manual);p.server.version++;await p.online();
    const stale=p.box,old=stale.querySelector('[data-merge-previous-discard]');
    const confirm=stale.querySelector('[data-merge-previous-confirm]');
    old.click();assert.equal(confirm.hidden,false);
    await p.conflict(id,branch);
    const next=p.app.pending;assert.equal(next.remote.version,4);
    stale.querySelector('[data-merge-previous-confirm-yes]').click();
    assert.equal(p.box,stale);assert.ok(stale.open);assert.equal(confirm.hidden,true);assert.equal(old.visible,true);
    assert.deepEqual(previous(stale),[manual]);
    assert.equal(p.app.pending,next);assert.equal(p.puts.length,2);assert.equal(p.downloads.length,0);
    stale.escape();assert.equal(p.box,null);
    p.app.showMergeConflict();
    assert.equal(p.box.open,true);assert.deepEqual(previous(p.box),[]);
    assert.equal(p.box.row.input.value,local);assert.equal(p.app.pending,next);
    assert.equal(p.puts.length,2);
  });
}

test('旧整理稿为纯换行、开头换行及纯空串时只读回看准确且不自动提交或导出',async()=>{
  const p=fixture();await p.conflict();
  const texts=['\n','\n开头换行',''];
  for(const text of texts){p.postpone(text);p.server.version++;await p.online();}
  const area=p.box.querySelector('[data-merge-previous]');
  assert.deepEqual(previous(p.box),texts);
  assert.deepEqual(area.texts.map(input=>input.value),texts);
  assert.equal(area.texts[0].value,'\n');assert.equal(area.texts[1].value,'\n开头换行');assert.equal(area.texts[2].value,'');
  assert.match(area.labels[0],/第 1 章.*正文/u);assert.doesNotMatch(area.labels[0],/清空/u);
  assert.match(area.labels[1],/第 1 章.*正文/u);assert.doesNotMatch(area.labels[1],/清空/u);
  assert.match(area.labels[2],/第 1 章.*正文/u);assert.match(area.labels[2],/清空/u);
  assert.equal(p.box.row.select.value,'local');assert.equal(p.box.row.input.value,local);
  assert.equal(p.puts.length,1);assert.equal(p.downloads.length,0);
  assert.equal(p.server.chapters[0].body,remote);
  p.box.querySelector('[data-backup]').click();
  assert.equal(p.downloads.length,1);assert.equal(p.puts.length,1);
  assert.equal(p.downloads[0][2],'application/json');
  const exported=JSON.parse(p.downloads[0][1]);
  assert.equal(exported.chapters[0].body,local);
  assert.ok(!p.downloads[0][1].includes('开头换行'));
  assert.deepEqual(previous(p.box),texts);
  p.box.escape();await p.online();
  assert.deepEqual(previous(p.box),texts);
  assert.equal(p.puts.length,1);assert.equal(p.downloads.length,1);
});
