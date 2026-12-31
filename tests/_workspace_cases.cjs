'use strict';

const {seedBranch} = require('./_workspace_branch.cjs');
// Delay a response only after the real service has committed it. Check the
// editor, the acknowledged revision and a separate read from the service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const engine=process.env.MOYU_BROWSER_ENGINE||'chromium';
const browserType=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright')[engine];
const root = path.resolve(__dirname,'..');


function latch() {
  let signal;
  const promise = new Promise(done => {signal = done});
  return {signal, promise};
}
function untilReady(gate) {
  return Promise.race([gate.promise, once(AbortSignal.timeout(12000), 'abort')
    .then(() => {throw Error('请求未到达指定的响应关口')})]);
}
function hold() {
  const ready = latch(), resume = latch();
  let taken = false;
  return {
    ready: () => untilReady(ready),
    release: () => resume.signal(),
    async intercept(route, overrides = {}) {
      if (taken) return false;
      taken = true;
      const response = await route.fetch();
      ready.signal({status:response.status(), data:await response.json()});
      await resume.promise;
      await route.fulfill({response,...overrides});
      return true;
    },
  };
}
async function run(scenarios,{longChapters=false}={}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-workspace-'));
  const env = {PATH:process.env.PATH, HOME:tmp, USERPROFILE:tmp, TMPDIR:tmp, TMP:tmp, TEMP:tmp, PYTHONDONTWRITEBYTECODE:'1',
    MOYU_DB:path.join(tmp,'work.sqlite3'), MOYU_CREDENTIALS_DIR:path.join(tmp,'creds'),
    MOYU_BACKUP_DIR:path.join(tmp,'backups'), MOYU_HOST:'127.0.0.1'};
  for(const key of ['LANG','SystemRoot','SYSTEMROOT','WINDIR','DISPLAY','XAUTHORITY'])if(process.env[key])env[key]=process.env[key];
  const app = spawn(process.env.MOYU_TEST_PYTHON || 'python3', ['-B','-u','-c',`
from backend import server as service, moyu_studio_ext
moyu_studio_ext.install(service)
service.init_db()
httpd = service.ThreadingHTTPServer(("127.0.0.1",0),service.Handler)
service.PORT = httpd.server_address[1]
print(service.PORT,flush=True)
httpd.serve_forever()
`], {cwd:root,env,stdio:['ignore','pipe','pipe']});
  let log = '', browser;
  const results = [];
  app.stderr.on('data', buf => {log=(log+buf).slice(-1100)});
  try {
    const [port] = await Promise.race([once(createInterface({input:app.stdout}),'line'),
      once(app,'exit').then(() => {throw Error(log)})]);
    const base = 'http://127.0.0.1:'+Number(port);
    const api = async (pid, route, payload, method = payload ? 'POST':'GET') => {
      const res = await fetch(base+route, {method, headers:{'Content-Type':'application/json',
        ...(pid?{'X-Moyu-Project':pid}:{})}, body:JSON.stringify(payload)});
      if (!res.ok) throw Error(route+' '+res.status+' '+await res.text());
      return res.json();
    };
    const seed = async title => {
      const id = (await api(null,'/api/projects',{title,genre:'合成测试'})).project.id;
      const s = await api(id,'/api/state');
      Object.assign(s.chapters[0], {title:'第一章 石桥',body:(title+'的原稿。').repeat(longChapters?55:1)});
      const first = s.chapters[0].id, second = 'next_'+id;
      s.chapters.push({id:second,title:'第二章 秋雨',body:(title+'另一章。').repeat(longChapters?55:1),status:'草稿'});
      await api(id,'/api/state',s,'PUT');
      const bp = await api(id,'/api/blueprint');
      await api(id,'/api/blueprint',{expected_version:bp.version,blueprint:{
        ...bp.blueprint, volumes:[{id:'vol_book',title:'第一卷',chapters:[
          {id:'plan_end',title:'第三章 一起回家',goal:'回家'}]}]
      }}, 'PUT');
      return {id,first,second,branch:s.branch_id};
    };
    const read = book => api(book.id,'/api/state');
    browser = await browserType.launch({headless:true,env});
    const errors=[];
    const serve=route=>new URL(route.request().url()).origin===base?route.continue():route.abort();
    const test = async (name, fn) => {
      errors.length=0;
      const context = await browser.newContext({viewport:{width:1440,height:950},locale:'zh-CN',serviceWorkers:'block'});
      const page = await context.newPage();
      page.setDefaultTimeout(14000);
      page.on('pageerror', e=>errors.push(e.message));
      let hook;
      const gates = [];
      const pause = () => {const g=hold(); gates.push(g); return g};
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin!==base) return route.abort();
        if (hook && await hook(route,url.pathname,req)) return;
        return route.continue();
      });
      const book = await seed('样书'+results.length);
      try {
        await page.goto(base);
        await page.waitForFunction(()=>typeof backendOnline!=='undefined' && backendOnline);
        await page.locator('[data-project-open="'+book.id+'"]').click();
        // 切书后会立即读取任务。检查空闲和取消下一次轮询必须在同一轮执行。
        await page.waitForFunction(id=>{
          if(requestedProject!==id || !backendOnline || view!=='editor' ||
             !document.querySelector('#chapterBody') || authorProjectSwitchActive || queueLoading)return false;
          clearTimeout(queueTimer);
          return true;
        },book.id);
        await fn({page,book,pause,setHook:h=>{hook=h}});
        assert.deepEqual(errors,[]);
        results.push({name,passed:true});
        console.log('通过',name);
      } catch(err) {
        results.push({name,passed:false,error:err.message});
        console.error(name,err.stack);
      } finally {
        for (const g of gates) g.release();
        await context.close();
      }
    };
    const saved = page => page.waitForFunction(()=>!syncInFlight && !independentWrite &&
      !mergePending && !isDirty() && !saveError && backendOnline);
    const switchBook = async (page,book) => assert.equal(await page.evaluate(({id,branch})=>{
      authorRememberProject({id,branch_id:branch});
      return authorSwitchProject(id);
    },book),true);
    const select = (page,id) => page.locator('#workbenchChapters [data-chapter="'+id+'"]').click();
    // 共享浏览器存储与同一个本机服务。两扇窗口的作品、章节和写入目标都必须独立。
    const waitEditor = async p=>{
      try {
        await p.waitForFunction(()=>typeof backendOnline!=='undefined' && backendOnline &&
          view==='editor' && !authorProjectSwitchActive && !queueLoading && !!document.querySelector('#chapterBody'));
      } catch(error) {
        // 保留原超时和原失败结论，只记录诊断所需状态，不记录作品名、书号或文字。
        const flags=await p.evaluate(()=>typeof backendOnline==='undefined'?{loaded:false}:({
          online:backendOnline,editor:view==='editor',changingBook:!!authorProjectSwitchActive,
          loadingQueue:!!queueLoading,hasBody:!!document.querySelector('#chapterBody'),hidden:document.hidden,
        })).catch(()=>({unavailable:true}));
        error.message+='。编辑器现场 '+JSON.stringify(flags);
        throw error;
      }
    };
    const openSibling = async (page,target) => {
      const peer=await page.context().newPage();
      peer.setDefaultTimeout(14000);
      peer.on('pageerror',err=>errors.push(err.message));
      await peer.route('**/*',serve);
      await peer.goto(base);
      await peer.locator('[data-project-open="'+target.id+'"]').click();
      await waitEditor(peer);
      assert.equal(await peer.evaluate(()=>state.project.id),target.id);
      return peer;
    };
    const editorPosition = p => p.evaluate(()=>({
      requested:requestedProject, project:state.project.id, chapter:activeChapter,
      body:document.querySelector('#chapterBody').value
    }));
    const refreshPosition = async p => {
      const requests=[];
      const record=req=>{
        if(new URL(req.url()).pathname==='/api/state'&&req.method()==='GET')
          requests.push(req.headers()['x-moyu-project']);
      };
      p.on('request',record);
      try{await p.reload();await waitEditor(p)}finally{p.off('request',record)}
      const position=await editorPosition(p);
      assert.ok(requests.length && requests.every(id=>id===position.project),'读取作品与显示作品不一致');
      return position;
    };
    const chat = p=>p.locator('#agentChatInput');
    const chatReady = async p=>p.waitForFunction(()=>document.querySelector('#agentChatInput')&&!document.querySelector('#agentChatInput').disabled&&document.querySelector('#agentChatSaveState')?.textContent);
    const prepareTwin = async(page,book)=>{
      const peer=await openSibling(page,book);
      await Promise.all([page,peer].map(async p=>{
        await p.waitForFunction(()=>!!authorBlueprint);
        await chatReady(p);
      }));
      return peer;
    };
    const addBranch=(book,label)=>{
      const branch='branch_E'+label;
      seedBranch(env.MOYU_DB, book.id, branch);
      return branch;
    };
    const branchOpen=async(p,id,branch)=>{
      const ok=await p.evaluate(async({id,branch})=>{
        authorActivateProjectScope(id,branch);
        render();
        return hydrate();
      },{id,branch});
      assert.ok(ok);
      await waitEditor(p);
      assert.equal(await p.evaluate(()=>state.branch_id),branch);
    };
    await scenarios({api,seed,read,test,latch,untilReady,saved,switchBook,select,waitEditor,openSibling,editorPosition,
      refreshPosition,chat,chatReady,prepareTwin,addBranch,branchOpen,browserType,env,serve,base,tmp,errors});
    assert.ok(results.length>0);
    console.log(JSON.stringify({engine,passed:results.every(x=>x.passed),cases:results}));
    if(results.some(x=>!x.passed))process.exitCode=1;
  } finally {
    if(browser)await browser.close();
    if(app.exitCode===null&&app.signalCode===null){const stopped=once(app,'exit');app.kill();await stopped}
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
}
module.exports=(scenarios,options)=>run(scenarios,options).catch(error=>{console.error(error);process.exitCode=1});
