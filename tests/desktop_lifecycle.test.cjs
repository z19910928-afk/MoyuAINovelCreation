'use strict';

// A hidden, development-only Electron instance. No clipboard, real library,
// model provider or signed-in desktop session is needed.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {setTimeout: pause} = require('node:timers/promises');
const {_electron: electron} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const executablePath = require('electron');
const {openView} = require('./_studio_ui_helper.cjs');
const root = path.resolve(__dirname, '..');

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-desktop-smoke-'));
  const data = path.join(tmp, 'data'), home = path.join(tmp, 'home');
  fs.mkdirSync(home); fs.mkdirSync(data);
  t.after(() => fs.rmSync(tmp, {recursive:true, force:true, maxRetries:10, retryDelay:100}));
  const venv = path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const env = {HOME:home, USERPROFILE:home, PATH:process.env.PATH, PYTHONDONTWRITEBYTECODE:'1',
    MOYU_DESKTOP_TEST_DATA_DIR:data, MOYU_DB:path.join(data, 'moyu.sqlite3'),
    MOYU_CREDENTIALS_DIR:path.join(data,'credentials'), MOYU_BACKUP_DIR:path.join(data,'auto-backups'),
    MOYU_DESKTOP_PYTHON:process.env.MOYU_TEST_PYTHON || (fs.existsSync(venv) ? venv : 'python')};
  for (const name of ['TMPDIR','TEMP','TMP','SYSTEMROOT','SystemRoot','WINDIR','LANG','DISPLAY','XAUTHORITY']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return {tmp,data,env};
}

async function until(check, label, timeout=15000) {
  const deadline=Date.now()+timeout;
  while (Date.now()<deadline) {
    if (await check()) return;
    await pause(50);
  }
  throw Error('Timed out: '+label);
}

async function startupFailure(t, badHome) {
  const {tmp,data,env}=setup(t);
  const fixture=path.join(tmp,'fixture');
  fs.mkdirSync(path.join(fixture,'desktop'),{recursive:true});
  for (const file of ['package.json','desktop/main.cjs','desktop/runtime.cjs','desktop/updater.cjs']) {
    fs.copyFileSync(path.join(root,file),path.join(fixture,file));
  }
  fs.writeFileSync(path.join(fixture,'desktop/service_entry.py'),`
from http.server import BaseHTTPRequestHandler, HTTPServer
import os, json, sys
from pathlib import Path

class Once(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/':
            self.send_error(503)
            Path('home-error.txt').write_text('served')
            return
        assert self.path == '/api/desktop/health'
        payload = b'{"ok":true}'
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length',str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
        Path('health-only.txt').write_text('served')

with HTTPServer(('127.0.0.1',0),Once) as httpd:
    httpd.timeout=10
    print(json.dumps(dict(type='moyu-ready',port=httpd.server_port,pid=os.getpid())),flush=True)
    httpd.handle_request()
    if ${badHome?'True':'False'}:
        httpd.handle_request()
        sys.stdin.buffer.read()
`);
  const child=spawn(executablePath,[fixture,'--smoke-test'],{cwd:tmp,env,stdio:['ignore','ignore','pipe']});
  let stderr='';
  child.stderr.on('data',chunk=>{stderr+=chunk.toString()});
  try {
    await until(()=>child.exitCode!==null||child.signalCode!==null,'startup failure',60000);
    assert.equal(fs.readFileSync(path.join(data,'health-only.txt'),'utf8'),'served');
    if (badHome) assert.equal(fs.readFileSync(path.join(data,'home-error.txt'),'utf8'),'served');
    assert.match(stderr,/MOYU_DESKTOP_STARTUP_FAILED/);
    assert.equal(child.exitCode,1);
  } finally {
    if(child.exitCode===null&&child.signalCode===null)child.kill();
  }
}

test('service exit just after health is a startup failure',t=>startupFailure(t,false));
test('a live service returning an error page cannot masquerade as a ready editor',t=>startupFailure(t,true));

async function withEditor({tmp,data,env},run) {
  const app=await electron.launch({executablePath,args:[root,'--smoke-test'],cwd:tmp,env,timeout:60000});
  const child=app.process();
  const errors=[];
  try {
    const page=await app.firstWindow({timeout:60000});
    page.setDefaultTimeout(30000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>{if(d.type()!=='beforeunload')d.dismiss().catch(()=>{});});
    const identity=await app.evaluate(({app,BrowserWindow,dialog},output)=>{
      const wc=BrowserWindow.getAllWindows()[0].webContents;
      app.__decisions=[];app.__downloads=[];
      dialog.showMessageBoxSync=(_win,options)=>{
        app.__decisions.push(options.detail);
        return app.__acceptExit?1:0;
      };
      wc.session.on('will-download',(_event,item,contents)=>{
        if(contents!==wc)return;
        const file=item.getFilename().endsWith('.json')?output.json:output.txt;
        item.setSavePath(file);
        item.once('done',(_done,status)=>app.__downloads.push(status));
      });
      return {pid:app.__moyuSmokeBackend?.pid,dir:app.getPath('userData'),session:wc.session.getStoragePath()};
    },{json:path.join(tmp,'recovery.json'),txt:path.join(tmp,'recovery.txt')});
    assert.equal(fs.realpathSync(identity.dir),fs.realpathSync(data));
    assert(fs.realpathSync(identity.session).startsWith(fs.realpathSync(data)+path.sep));
    assert(Number.isInteger(identity.pid)&&identity.pid>1);
    await page.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline&&!!globalThis.MoyuAgentChat);
    await openView(page,'editor');
    const editor=page.locator('#chapterBody');
    await run({app,child,page,editor,identity});
    assert.deepEqual(errors,[]);
  } finally {
    if(child.exitCode===null&&child.signalCode===null){
      await app.evaluate(({app})=>{app.__acceptExit=true;}).catch(()=>{});
      await app.close().catch(()=>{child.kill()});
    }
  }
}

async function cacheSecondProject(page) {
  return page.evaluate(async()=>{
    const first=requestedProject;
    const response=await fetch('/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({title:'第二部临时作品'})});
    const {project}=await response.json();
    authorRememberProject(project);
    if(!await authorSwitchProject(project.id)||!await authorSwitchProject(first))throw Error('Project setup failed');
    return {first,other:project.id};
  });
}

test('closing a window with an unfinished book idea keeps the draft when the author cancels', async t => {
  const profile=setup(t);
  await withEditor(profile,async({app,page,child})=>{
    await page.locator('#topBackHubBtn').click();
    await page.locator('[data-studio-book-wizard]:visible').first().click();
    const hint=page.locator('#wizHint');
    const idea='海岛只有一座灯塔。最后一班船抵达时，塔里的钟响了。';
    await hint.fill(idea);
    assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')),true);
    await app.evaluate(({app,BrowserWindow})=>{
      app.__acceptExit=false;
      BrowserWindow.getAllWindows()[0].close();
    });
    await until(()=>app.evaluate(({app})=>app.__decisions.length===1),'book draft close warning');
    assert.match(await app.evaluate(({app})=>app.__decisions[0]),/立项构思.*未发消息.*候选修改/);
    assert.equal(await hint.inputValue(),idea);
    await page.locator('[data-wiz-close]:visible').first().click();
    assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')),false);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close())
      .catch(err=>{if(!/closed/i.test(err.message))throw err;});
    await until(()=>child.exitCode!==null||child.signalCode!==null,'normal quit after explicitly discarding idea');
    assert.equal(child.exitCode,0);
  });
  assert(fs.existsSync(path.join(profile.data,'moyu.sqlite3')));
  for (const session of [profile.data,path.join(profile.data,'Partitions','moyu')]) {
    assert.equal(fs.existsSync(path.join(session,'declarative_performance_observer.db')),false);
  }
});

test('failed draft writes block switching books but still allow offline export and explicit exit', async t => {
  const profile=setup(t);
  const {tmp}=profile;
  await withEditor(profile,async({app,child,page,editor,identity})=>{
    const {first,other}=await cacheSecondProject(page);
    const saved='合成测试的已保存段落。';
    const fresh=saved+'\n\n　　新增未同步文字  **草稿**\n结尾  ';
    await editor.fill(saved);
    await page.waitForFunction(()=>confirmedState&&backendOnline&&!syncInFlight&&!isDirty());
    assert.equal(await page.evaluate(async()=>(await(await fetch('/api/state')).json()).chapters[0].body),saved);
    // Keep a real edit uncommitted, then simulate a write failure in this test
    // window only. The application must still support manual file recovery.
    await page.evaluate(()=>{
      backendOnline=false;clearTimeout(syncTimer);
      const original=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if(this===localStorage)throw new DOMException('Simulated storage failure','QuotaExceededError');
        return original.call(this,key,value);
      };
    });
    await editor.fill(fresh);
    assert(await page.evaluate(()=>isDirty()&&!cacheDraft()));
    const close=accept=>app.evaluate(({app,BrowserWindow},approve)=>{
      app.__acceptExit=approve;
      BrowserWindow.getAllWindows()[0].close();
    },accept);
    await close(false);
    await until(()=>app.evaluate(({app})=>app.__decisions.length===1),'normal close warning');
    assert.equal(await editor.inputValue(),fresh);

    // The verified temporary child is the only service signalled by this test.
    process.kill(identity.pid,'SIGTERM');
    const box=page.locator('#desktopRecovery');
    await box.waitFor();
    assert(await page.evaluate(()=>{
      document.querySelector('#desktopRecovery').close();
      document.querySelector('#saveState').click();
      return document.querySelectorAll('#desktopRecovery[open]').length===1;
    }));
    assert.match(await box.locator('[role="alert"]').innerText(),/未能写入/);
    assert.equal(await page.evaluate(()=>backendOnline),false);
    assert.equal(await page.evaluate(async()=>(await fetch('/api/state')).status),503);
    assert.equal(await editor.inputValue(),fresh);
    await box.locator('[data-save="txt"]').click();
    await until(()=>app.evaluate(({app})=>app.__downloads.length===1),'offline text export');
    assert(fs.readFileSync(path.join(tmp,'recovery.txt'),'utf8').includes(fresh));
    await box.locator('[data-stay]').click();
    await page.locator('#saveState').click();
    await box.locator('[data-save="json"]').click();
    await until(()=>app.evaluate(({app})=>app.__downloads.length===2),'offline snapshot export');
    assert.deepEqual(await app.evaluate(({app})=>app.__downloads),['completed','completed']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'recovery.json'),'utf8')).chapters[0].body,fresh);
    await box.locator('[data-stay]').click();
    assert.equal(await page.evaluate(id=>authorSwitchProject(id),other),false);
    assert.equal(await page.evaluate(()=>requestedProject),first);
    await box.locator('[data-stay]').click();
    assert.equal(await editor.inputValue(),fresh);
    await close(false);
    await until(()=>app.evaluate(({app})=>app.__decisions.length===2),'offline close warning');
    assert.match(await app.evaluate(({app})=>app.__decisions[1]),/离线另存/);
    assert.equal(await editor.inputValue(),fresh);
    await close(true).catch(error=>{if(!/closed/i.test(error.message))throw error;});
    await until(()=>child.exitCode!==null||child.signalCode!==null,'explicit exit');
    assert.equal(child.exitCode,0);
  });
});

test('a writable offline draft survives a real restart and normal quit stops the service', async t => {
  const profile=setup(t);
  const fresh='缓存可写时，重启仍能找回这段临时正文。';
  await withEditor(profile,async({app,page,editor,identity})=>{
    const {first,other}=await cacheSecondProject(page);
    process.kill(identity.pid,'SIGTERM');
    await page.locator('#desktopRecovery [data-stay]').click();
    await editor.fill(fresh);
    await page.waitForFunction(text=>isDirty()&&JSON.parse(localStorage.getItem(cacheKey())||'{}').chapters?.[0]?.body===text,fresh);
    await page.keyboard.press(process.platform==='darwin'?'Meta+s':'Control+s');
    await page.locator('#desktopRecovery [data-stay]').click();
    for (const target of [other,first]) {
      await page.evaluate(id=>authorSwitchProject(id),target);
      assert.equal(await page.evaluate(()=>requestedProject),target);
      assert.equal(await page.evaluate(()=>state.project.id),target);
    }
    assert.equal(await editor.inputValue(),fresh);
    await app.evaluate(({app})=>{app.__acceptExit=true;});
  });
  let pid;
  await withEditor(profile,async({page,editor,identity})=>{
    pid=identity.pid;
    await page.waitForFunction(text=>backendOnline&&confirmedState&&!syncInFlight&&!isDirty()&&chapter().body===text,fresh);
    assert.equal(await editor.inputValue(),fresh);
    assert.equal(await page.evaluate(async()=>(await(await fetch('/api/state')).json()).chapters[0].body),fresh);
    assert.equal(await page.locator('#desktopRecovery').count(),0);
  });
  await until(()=>{
    try {process.kill(pid,0);return false;} catch(error){if(error.code==='ESRCH')return true;throw error;}
  },'normal quit must also stop the service');
});

test('cancel quit while a draft is pending, then retry once and reopen the saved text', async t => {
  const profile = setup(t);
  const fresh = '作者保留的未写入草稿，确认写入后退出。';
  await withEditor(profile, async ({app,child,page,editor,identity}) => {
    // Hold the actual scheduled save. The editor captures fetch at startup,
    // so replacing window.fetch here would only make this a race.
    await editor.evaluate((element,text) => {
      element.value = text;
      element.dispatchEvent(new Event('input', {bubbles:true}));
      clearTimeout(syncTimer);
    }, fresh);
    assert.ok(await page.evaluate(() => workspaceCloseReasons().includes('manuscript')));
    await app.evaluate(({app,BrowserWindow}) => {
      app.__closes = 0;
      BrowserWindow.getAllWindows()[0].on('close', () => { app.__closes++; });
      app.quit();
    });
    await until(() => app.evaluate(({app}) => app.__decisions.length === 1), 'quit cancelled');
    assert.equal(await app.evaluate(({app}) => app.__closes), 1);
    assert.equal(child.exitCode, null);
    assert.equal(await editor.inputValue(), fresh);
    assert.equal(await page.evaluate(() => syncBackend()), true);
    await page.waitForFunction(() => !shouldBlockWorkspaceClose());
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/state')).json()).chapters[0].body), fresh);
    await app.evaluate(({app}) => { setImmediate(() => app.quit()); });
    await until(() => child.exitCode !== null || child.signalCode !== null, 'retry quit');
    assert.equal(child.exitCode, 0);
    assert.throws(() => process.kill(identity.pid, 0), {code:'ESRCH'});
  });
  await withEditor(profile, async ({editor}) => {
    assert.equal(await editor.inputValue(), fresh);
  });
});
