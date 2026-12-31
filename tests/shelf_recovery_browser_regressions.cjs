'use strict';
// 书架回退只允许读写目标作品的草稿。独立临时书库和浏览器，拒绝外网。
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const assert = require('node:assert/strict');
const source = path.resolve(__dirname, '..');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'moyu-shelf-recovery-'));
const env = {PATH:process.env.PATH, HOME:tmp, PYTHONDONTWRITEBYTECODE:'1',
  MOYU_DB:path.join(tmp,'test.sqlite3'), MOYU_CREDENTIALS_DIR:path.join(tmp,'creds'),
  MOYU_BACKUP_DIR:path.join(tmp,'backups'), MOYU_HOST:'127.0.0.1'};
const backend = spawn(process.env.MOYU_TEST_PYTHON || 'python3',['-B','-u','-c',`
from backend import server as service, moyu_studio_ext
moyu_studio_ext.install(service)
service.init_db()
server=service.ThreadingHTTPServer(("127.0.0.1",0), service.Handler)
service.PORT=server.server_address[1]
print(service.PORT, flush=True)
server.serve_forever()
`], {cwd:source,env,stdio:['ignore','pipe','pipe']});
let browser;
let errors = '';
backend.stderr.on('data',buf=>{errors=(errors+buf).slice(-1200)});
async function main(){
  const [port] = await Promise.race([once(createInterface({input:backend.stdout}),'line'),
    once(backend,'exit').then(()=>{throw Error(errors)})]);
  const base='http://127.0.0.1:'+Number(port);
  const api=async (route,method='GET',data,project)=>{
    const r = await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(project?{'X-Moyu-Project':project}:{})},body:JSON.stringify(data)});
    if(!r.ok)throw Error(route+' '+r.status+' '+await r.text());
    return r.json();
  };
  const key='mo-yu-novel-v1', B='default-project', cases=[], failures=[];
  const book=id=>api('/api/state','GET',undefined,id);
  const create=async title=>(await api('/api/projects','POST',{title})).project.id;
  const purge=id=>api('/api/studio/projects/'+id,'DELETE',{confirm_delete:true,force_delete:true},id);
  const write=async(id,body)=>{
    const current=await book(id);
    await api('/api/chapters/'+current.chapters[0].id,'PATCH',{
      title:'合成章节',body,status:'草稿',expected_head:current.head_revision
    },id);
    return book(id);
  };
  browser=await chromium.launch({headless:true,env:{...env,TMPDIR:tmp}});
  async function tab(context){
    const page=await context.newPage();
    page.setDefaultTimeout(8500);
    page.on('pageerror',err=>failures.push(err.message));
    const puts=[];
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base)return route.abort();
      if(url.pathname==='/api/state'&&req.method()==='PUT'){
        const payload=req.postDataJSON();
        puts.push({project:req.headers()['x-moyu-project'],owner:payload.project.id,bodies:payload.chapters.map(c=>c.body)});
      }
      return route.continue();
    });
    return {page,puts};
  }
  const context=()=>browser.newContext({viewport:{width:1440,height:920},locale:'zh-CN'});
  const passed=name=>{assert.deepEqual(failures,[]);cases.push({name,passed:true})};
  const saved=(p,id)=>p.waitForFunction(id=>requestedProject===id&&state.project.id===id&&
    confirmedState?.project.id===id&&backendOnline&&!syncInFlight&&!saveError&&!isDirty()&&!mergePending,id);
  const cached=(p,id)=>p.evaluate(({key,id})=>{
    const k=key+':'+id;
    return {dirty:localStorage.getItem(k+':dirty'),bodies:JSON.parse(localStorage.getItem(k))?.chapters.map(c=>c.body)};
  },{key,id});
  const seedDraft=async(page,selected,rows,entered=false)=>{
    await page.addInitScript(({key,selected,rows,entered})=>{
      if(sessionStorage.getItem('seeded'))return;
      sessionStorage.setItem('seeded','1');
      if(selected)localStorage.setItem(key+':current-project',selected);
      if(entered)sessionStorage.setItem('moyu.studio.enteredProject',selected);
      for(const {snapshot,body,conflict} of rows){
        const k=key+':'+snapshot.project.id;
        localStorage.setItem(k+':base',JSON.stringify(snapshot));
        snapshot.chapters[0].body=body;
        localStorage.setItem(k,JSON.stringify(snapshot));
        localStorage.setItem(k+':dirty','1');
        if(conflict)localStorage.setItem(k+':conflict','1');
      }
    },{key,selected,rows,entered});
  };
  const A=await create('合成甲书');
  const b=await write(B,'乙书原稿'), a=await write(A,'甲书原稿');
  {
    const ctx=await context();
    const {page}=await tab(ctx);
    await page.goto(base);
    await page.locator('[data-project-open="'+A+'"]').click();
    await saved(page,A);
    assert.equal(await page.locator('#chapterBody').inputValue(),'甲书原稿');
    passed('正常启动并进入甲书');
    const stopped=await page.evaluate(B=>{
      const row={ai_run_id:'local-edit',task:'polish',complete:true,text:'尚未保存的手改',originalText:'原候选'};
      candidateStore.set(row.ai_run_id,row);candidateEdits.set(row,{before:row.originalText});
      const set=storage.set;
      try{
        storage.set=(key,value)=>!key.endsWith(':candidates')&&set(key,value);
        const switched=authorHealStaleRequestedProject([{id:B,branch_id:'main'}]);
        return [switched,requestedProject,candidateStore.get(row.ai_run_id)?.text,document.querySelector('#toast').textContent];
      }finally{storage.set=set;candidateStore.delete(row.ai_run_id)}
    },B);
    assert.deepEqual(stopped.slice(0,3),[false,A,'尚未保存的手改']);
    assert.match(stopped[3],/复制留存/);
    passed('候选修改未能保存时暂停自动切换，保留窗口内的修改');
    await page.route('**/api/state',route=>route.abort('failed'));
    await page.locator('[data-action="newChapter"]').first().click();
    await page.waitForFunction(()=>state.chapters.length===2);
    await page.locator('#chapterBody').fill('甲书新增离线章节');
    await page.waitForFunction(()=>!backendOnline&&!syncInFlight&&isDirty()&&!draftTimer);
    const source=await cached(page,A);
    assert.deepEqual(source,{dirty:'1',bodies:['甲书原稿','甲书新增离线章节']});
    await page.close();
    assert.equal((await purge(A)).next_project_id,B);
    const reopened=await tab(ctx);
    await reopened.page.goto(base);
    await saved(reopened.page,B);
    assert.deepEqual(reopened.puts,[]);
    assert.deepEqual(await cached(reopened.page,A),source);
    assert.deepEqual((await book(B)).chapters.map(c=>c.body),['乙书原稿']);
    passed('甲书失效时保留真实离线新增章节，乙书没有收到写入');
    await ctx.close();
  }
  {
    const ctx=await context(), {page,puts}=await tab(ctx);
    await seedDraft(page,A,[{snapshot:a,body:'甲书待处理',conflict:true},{snapshot:b,body:'乙书待同步'}]);
    let offline=true;
    await page.route('**/api/state',route=>offline&&route.request().headers()['x-moyu-project']===B?
      route.abort('failed'):route.fallback());
    await page.goto(base);
    await page.waitForFunction(id=>requestedProject===id&&!backendOnline&&saveError,B);
    assert.equal(await page.evaluate(()=>state.chapters[0].body),'乙书待同步');
    assert.deepEqual(puts,[]);
    offline=false;
    await page.evaluate(()=>reconnect());
    await saved(page,B);
    assert.deepEqual(puts,[{project:B,owner:B,bodies:['乙书待同步']}]);
    assert.deepEqual(await cached(page,A),{dirty:'1',bodies:['甲书待处理']});
    assert.equal(await page.evaluate(k=>localStorage.getItem(k+':conflict'),key+':'+A),'1');
    assert.equal((await book(B)).chapters[0].body,'乙书待同步');
    passed('两书都有离线稿时，回退断线重连只同步乙书，保留甲书冲突');
    await ctx.close();
  }
  {
    const ctx=await context(),{page,puts}=await tab(ctx);
    await seedDraft(page,A,[{snapshot:a,body:'甲书编辑页离线稿'}],true);
    await page.goto(base);
    await saved(page,B);
    assert.equal(await page.evaluate(()=>view),'library');
    assert.deepEqual(puts,[]);
    assert.equal((await cached(page,A)).bodies[0],'甲书编辑页离线稿');
    passed('刷新已失效的编辑页后返回书架');
    await ctx.close();
  }
  {
    const ctx=await context(),{page,puts}=await tab(ctx);
    const current=await book(B);
    const other={...current,branch_id:'alternate-orphan'};
    await seedDraft(page,A,[{snapshot:a,body:'甲书孤稿'},{snapshot:other,body:'乙书另一个版本'}]);
    await page.addInitScript(({key,B,current})=>{
      if(sessionStorage.getItem('secondary'))return;
      sessionStorage.setItem('secondary','1');
      const slot=key+':'+B+':draft:main-shelf';
      localStorage.setItem(slot+':base',JSON.stringify(current));
      current.chapters[0].body='乙书主版本独立稿';
      localStorage.setItem(slot,JSON.stringify(current));
      localStorage.setItem(slot+':dirty','1');
    },{key,B,current});
    await page.goto(base);
    await saved(page,B);
    await page.evaluate(()=>reconnect());
    await saved(page,B);
    await page.reload();
    await saved(page,B);
    assert.deepEqual(puts,[{project:B,owner:B,bodies:['乙书主版本独立稿']}]);
    assert.deepEqual(await cached(page,B),{dirty:'1',bodies:['乙书另一个版本']});
    assert.equal((await book(B)).chapters[0].body,'乙书主版本独立稿');
    passed('同书多版本共存时恢复主版本独立副本，重连也不覆盖另一份');
    await ctx.close();
  }
  const C=await create('合成接续作品'), c=await write(C,'接续书原稿');
  {
    const ctx=await context(),{page,puts}=await tab(ctx);
    await seedDraft(page,B,[{snapshot:c,body:'接续书离线稿'}]);
    await page.goto(base);
    await saved(page,B);
    page.on('dialog',dialog=>dialog.accept());
    await page.locator('[data-project-purge="'+B+'"]').click();
    await saved(page,C);
    assert.deepEqual(puts,[{project:C,owner:C,bodies:['接续书离线稿']}]);
    assert.equal((await book(C)).chapters[0].body,'接续书离线稿');
    assert.equal((await cached(page,B)).bodies,undefined);
    passed('明确删除当前作品后恢复接续作品自己的待同步稿');
    await ctx.close();
  }
  {
    const ctx=await context(),{page,puts}=await tab(ctx);
    await seedDraft(page,'',[{snapshot:b,body:'默认作品孤稿'},{snapshot:await book(C),body:'接续书第二稿'}]);
    let release;
    const gate=new Promise(resolve=>{release=resolve});
    await page.route('**/api/studio/projects/hub',async route=>{await gate;return route.continue()});
    await page.goto(base);
    try{await saved(page,C)}finally{release()}
    assert.deepEqual(puts,[{project:C,owner:C,bodies:['接续书第二稿']}]);
    assert.equal((await cached(page,B)).bodies[0],'默认作品孤稿');
    assert.equal((await book(C)).chapters[0].body,'接续书第二稿');
    passed('上次书名为空且默认作品已删除时，先返回的作品请求不会错认草稿');
    await page.locator('[data-project-purge="'+C+'"]').waitFor();
    page.on('dialog',dialog=>dialog.accept());
    await page.locator('[data-project-purge="'+C+'"]').click();
    const empty=()=>page.waitForFunction(()=>view==='library'&&state.empty_workspace&&!requestedProject&&
      !draftHasContent&&backendOnline&&!isDirty()&&!mergePending&&authorHubLoadedFromServer&&!authorProjects.length);
    await empty();
    await page.reload();
    await empty();
    await page.evaluate(()=>reconnect());
    await empty();
    assert.equal(puts.length,1);
    assert.deepEqual(await cached(page,B),{dirty:'1',bodies:['默认作品孤稿']});
    assert.equal((await api('/api/projects')).projects.length,0);
    passed('删除最后一书、刷新和重新连接保持空书架，默认作品孤稿仍在');
    await ctx.close();
  }
  console.log(JSON.stringify({passed:true,cases}));
}
main().catch(err=>{console.error(err);process.exitCode=1}).finally(async()=>{
  if(browser)await browser.close();
  if(backend.exitCode===null){const ended=once(backend,'exit');backend.kill();await ended}
  fs.rmSync(tmp,{force:true,recursive:true});
});
