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
  if (process.platform === 'win32') {
    const appData = path.join(home, 'AppData', 'Roaming');
    const localAppData = path.join(home, 'AppData', 'Local');
    fs.mkdirSync(appData, {recursive:true});
    fs.mkdirSync(localAppData, {recursive:true});
    env.APPDATA = appData;
    env.LOCALAPPDATA = localAppData;
  }
  return {tmp,data,env};
}

async function until(check, label, timeout=15000) {
  const deadline=Date.now()+timeout;
  while (Date.now()<deadline) {
    const remaining=Math.max(1, deadline-Date.now());
    if (await bounded(Promise.resolve().then(check), remaining, label)) return;
    await pause(50);
  }
  throw Error('Timed out: '+label);
}

function bounded(promise, timeout, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out: '+label+' after '+timeout+'ms')), timeout);
    })
  ]).finally(() => clearTimeout(timer));
}

function boundedEval(app, fn, arg, label, timeout=15000) {
  return bounded(Promise.resolve().then(() => app.evaluate(fn, arg)), timeout, label);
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
  const deadline=Date.now()+100000;
  const phase=async(name,fn)=>{
    if(process.platform!=='win32')return fn();
    const start=Date.now();
    process.stderr.write(`[desktop-lifecycle][win32] ${name} start\n`);
    try{return await fn();}
    finally{process.stderr.write(`[desktop-lifecycle][win32] ${name} ${Date.now()-start}ms\n`);}
  };
  const remaining=(limit,label)=>{
    const left=deadline-Date.now();
    if(left<1)throw new Error('Timed out: '+label+' after 100000ms');
    return Math.min(limit,left);
  };
  let app;
  let child;
  let identity;
  let primaryError=null;
  let callbackActive=true;
  const callbackGuard=setTimeout(()=>{callbackActive=false;},Math.max(1,deadline-Date.now()));
  const checkActive=()=>{if(!callbackActive||Date.now()>=deadline)throw new Error('withEditor callback completed');};
  const errors=[];
  try {
    await bounded((async()=>{
      app=await phase('start.launch',()=>electron.launch({executablePath,args:[root,'--smoke-test'],cwd:tmp,env,timeout:remaining(60000,'start.launch')}));
      checkActive();
      child=app.process();
      const page=await phase('start.first_window',()=>bounded(app.firstWindow({timeout:60000}),remaining(60000,'start.first_window'),'start.first_window'));
      checkActive();
      page.setDefaultTimeout(30000);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',d=>{if(d.type()!=='beforeunload')d.dismiss().catch(()=>{});});
      const identityValue=await phase('start.identity',()=>boundedEval(app,({app,BrowserWindow,dialog},output)=>{
        const fs=process.getBuiltinModule('node:fs');
        const wc=BrowserWindow.getAllWindows()[0].webContents;
        app.__decisions=[];app.__downloads=[];
        const downloadsDiag={platform:process.platform,originalDir:'unchecked',set:'unchecked'};
        if(process.platform==='win32'){
          let originalDownloads;
          let gotOriginal=false;
          try{
            originalDownloads=app.getPath('downloads');
            gotOriginal=true;
          }catch(e){
            downloadsDiag.originalDir='getpath-error';
          }
          if(gotOriginal){
            try{
              downloadsDiag.originalDir=fs.statSync(originalDownloads).isDirectory()?'directory-exists':'exists-not-directory';
            }catch(e){
              downloadsDiag.originalDir=(e&&e.code==='ENOENT')?'not-exist':'stat-error';
            }
          }
          try{
            const target=output.downloads;
            if(!fs.statSync(target).isDirectory())throw new Error('target-not-directory');
            fs.accessSync(target,fs.constants.W_OK);
            app.setPath('downloads',target);
            const actual=app.getPath('downloads');
            if(!fs.statSync(actual).isDirectory())throw new Error('actual-not-directory');
            if(fs.realpathSync(actual)!==fs.realpathSync(target))throw new Error('path-mismatch');
            downloadsDiag.set='downloads-set-ok';
          }catch(e){
            downloadsDiag.set='downloads-set-failed';
          }
        }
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
        return {pid:app.__moyuSmokeBackend?.pid,dir:app.getPath('userData'),session:wc.session.getStoragePath(),downloadsDiag};
      },{json:path.join(tmp,'recovery.json'),txt:path.join(tmp,'recovery.txt'),downloads:tmp},'start.identity',remaining(15000,'start.identity')));
      if(process.platform==='win32'){
        const downloadsDiag=identityValue&&identityValue.downloadsDiag;
        const originalDir=downloadsDiag&&downloadsDiag.originalDir?downloadsDiag.originalDir:'diagnostic-missing';
        const setState=downloadsDiag&&downloadsDiag.set?downloadsDiag.set:'diagnostic-missing';
        console.error(`[start.identity][win32] downloads-original=${originalDir} downloads-set=${setState}`);
        if(setState!=='downloads-set-ok')throw new Error('start.identity downloads-path setup assertion failed');
      }
      checkActive();
      assert.equal(fs.realpathSync(identityValue.dir),fs.realpathSync(data));
      assert(fs.realpathSync(identityValue.session).startsWith(fs.realpathSync(data)+path.sep));
      assert(Number.isInteger(identityValue.pid)&&identityValue.pid>1);
      const pid=identityValue.pid;
      identity=Object.defineProperty({...identityValue},'pid',{get(){
        if(!callbackActive||Date.now()>=deadline)throw new Error('withEditor callback completed');
        return pid;
      }});
      checkActive();
      await phase('editor.wait_ready',()=>page.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline&&!!globalThis.MoyuAgentChat));
      checkActive();
      await phase('editor.open_view',()=>openView(page,'editor'));
      checkActive();
      const editor=page.locator('#chapterBody');
      checkActive();
      if(!callbackActive)throw new Error('withEditor aborted');
      await bounded(run({app,child,page,editor,identity,phase,checkActive}),Math.max(1,deadline-Date.now()),'withEditor.run');
      assert.deepEqual(errors,[]);
    })(),Math.max(1,deadline-Date.now()),'withEditor');
  } catch (error) {
    primaryError=error;
    if(process.platform==='win32')process.stderr.write('[desktop-lifecycle][primary]\n');
    throw error;
  } finally {
    clearTimeout(callbackGuard);
    callbackActive=false;
    if(app&&(!child||(child.exitCode===null&&child.signalCode===null))){
      const cleanupErrors=[];
      const cleanupDeadline=Math.min(deadline+20000,Date.now()+20000);
      const cleanupLimit=limit=>Math.max(1,Math.min(limit,cleanupDeadline-Date.now()));
      await phase('cleanup.accept_exit',async()=>{
        await boundedEval(app,({app})=>{app.__acceptExit=true;},undefined,'cleanup.accept_exit',cleanupLimit(5000))
          .catch(error=>cleanupErrors.push(error));
      });
      await phase('cleanup.app_close',async()=>{
        await bounded(app.close(),cleanupLimit(15000),'cleanup.app_close')
          .catch(error=>cleanupErrors.push(error));
      });
      if(cleanupErrors.length){
        if(primaryError){
          primaryError.cleanupErrors=cleanupErrors;
          for(let i=0;i<cleanupErrors.length;i++)
            if(process.platform==='win32')process.stderr.write('[desktop-lifecycle][cleanup]\n');
        } else {
          if(cleanupErrors.length===1)throw cleanupErrors[0];
          throw new AggregateError(cleanupErrors);
        }
      }
    }
  }
}

async function cacheSecondProject(page, phase, checkActive) {
  return phase('switch.cache_second_project', async()=>{
    checkActive();
    const {first, project}=await page.evaluate(async()=>{
      const first=requestedProject;
      const response=await fetch('/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({title:'第二部临时作品'})});
      const {project}=await response.json();
      return {first, project};
    });
    checkActive();
    await page.evaluate((project)=>authorRememberProject(project), project);
    checkActive();
    if(!await page.evaluate((id)=>authorSwitchProject(id), project.id))throw Error('Project setup failed');
    checkActive();
    if(!await page.evaluate((id)=>authorSwitchProject(id), first))throw Error('Project setup failed');
    checkActive();
    return {first,other:project.id};
  });
}

test('closing a window with an unfinished book idea keeps the draft when the author cancels', async t => {
  const profile=setup(t);
  await withEditor(profile,async({app,page,child,phase,checkActive})=>{
    checkActive();
    await page.locator('#topBackHubBtn').click();
    checkActive();
    await page.locator('[data-studio-book-wizard]:visible').first().click();
    const hint=page.locator('#wizHint');
    const idea='海岛只有一座灯塔。最后一班船抵达时，塔里的钟响了。';
    checkActive();
    await hint.fill(idea);
    checkActive();
    assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')),true);
    checkActive();
    await phase('close.book_draft_cancel',async()=>{
      checkActive();
      await boundedEval(app,({app,BrowserWindow})=>{
        app.__acceptExit=false;
        setImmediate(()=>BrowserWindow.getAllWindows()[0].close());
      },undefined,'close.book_draft_cancel');
      checkActive();
      await until(()=>(checkActive(),boundedEval(app,({app})=>app.__decisions.length===1,undefined,'close.book_draft_cancel.decision')),'book draft close warning');
      checkActive();
      assert.match(await boundedEval(app,({app})=>app.__decisions[0],undefined,'close.book_draft_cancel.text'),/立项构思.*未发消息.*候选修改/);
    });
    checkActive();
    assert.equal(await hint.inputValue(),idea);
    checkActive();
    await page.locator('[data-wiz-close]:visible').first().click();
    checkActive();
    assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')),false);
    checkActive();
    await phase('close.book_draft_final',async()=>{
      checkActive();
      await boundedEval(app,({BrowserWindow})=>{
        setImmediate(()=>BrowserWindow.getAllWindows()[0].close());
      },undefined,'close.book_draft_final',10000)
        .catch(err=>{if(!/closed/i.test(err.message))throw err;});
      checkActive();
      await until(()=>child.exitCode!==null||child.signalCode!==null,'normal quit after explicitly discarding idea');
      checkActive();
      assert.equal(child.exitCode,0);
    });
  });
  assert(fs.existsSync(path.join(profile.data,'moyu.sqlite3')));
  for (const session of [profile.data,path.join(profile.data,'Partitions','moyu')]) {
    assert.equal(fs.existsSync(path.join(session,'declarative_performance_observer.db')),false);
  }
});

test('failed draft writes block switching books but still allow offline export and explicit exit', async t => {
  const profile=setup(t);
  const {tmp}=profile;
  await withEditor(profile,async({app,child,page,editor,identity,phase,checkActive})=>{
    checkActive();
    const {first,other}=await cacheSecondProject(page,phase,checkActive);
    const saved='合成测试的已保存段落。';
    const fresh=saved+'\n\n　　新增未同步文字  **草稿**\n结尾  ';
    checkActive();
    await editor.fill(saved);
    checkActive();
    await phase('sync.initial_idle',()=>page.waitForFunction(()=>confirmedState&&backendOnline&&!syncInFlight&&!isDirty()));
    checkActive();
    assert.equal(await page.evaluate(async()=>(await(await fetch('/api/state')).json()).chapters[0].body),saved);
    // Keep a real edit uncommitted, then simulate a write failure in this test
    // window only. The application must still support manual file recovery.
    checkActive();
    await page.evaluate(()=>{
      backendOnline=false;clearTimeout(syncTimer);
      const original=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if(this===localStorage)throw new DOMException('Simulated storage failure','QuotaExceededError');
        return original.call(this,key,value);
      };
    });
    checkActive();
    await editor.fill(fresh);
    checkActive();
    assert(await page.evaluate(()=>isDirty()&&!cacheDraft()));
    const close=accept=>boundedEval(app,({app,BrowserWindow},approve)=>{
      app.__acceptExit=approve;
      setImmediate(()=>BrowserWindow.getAllWindows()[0].close());
    },accept,accept?'close.accept':'close.cancel',10000);
    checkActive();
    await phase('close.normal_confirm',async()=>{
      checkActive();
      await close(false);
      checkActive();
      await until(()=>(checkActive(),boundedEval(app,({app})=>app.__decisions.length===1,undefined,'close.normal_confirm.decision')),'normal close warning');
    });
    checkActive();
    assert.equal(await editor.inputValue(),fresh);

    const box=page.locator('#desktopRecovery');
    // The verified temporary child is the only service signalled by this test.
    checkActive();
    await phase('offline.backend_stop',async()=>{
      checkActive();
      process.kill(identity.pid,'SIGTERM');
      checkActive();
      await box.waitFor();
    });
    checkActive();
    assert(await page.evaluate(()=>{
      document.querySelector('#desktopRecovery').close();
      document.querySelector('#saveState').click();
      return document.querySelectorAll('#desktopRecovery[open]').length===1;
    }));
    checkActive();
    assert.match(await box.locator('[role="alert"]').innerText(),/未能写入/);
    checkActive();
    assert.equal(await page.evaluate(()=>backendOnline),false);
    checkActive();
    assert.equal(await page.evaluate(async()=>(await fetch('/api/state')).status),503);
    checkActive();
    assert.equal(await editor.inputValue(),fresh);
    checkActive();
    await phase('offline.text.download',async()=>{
      checkActive();
      await box.locator('[data-save="txt"]').click();
      checkActive();
      await until(()=>(checkActive(),boundedEval(app,({app})=>app.__downloads.length===1,undefined,'offline.text.download.decision')),'offline text export');
      checkActive();
      assert(fs.readFileSync(path.join(tmp,'recovery.txt'),'utf8').includes(fresh));
    });
    checkActive();
    await box.locator('[data-stay]').click();
    checkActive();
    await phase('offline.snapshot.download',async()=>{
      checkActive();
      await page.locator('#saveState').click();
      checkActive();
      await box.locator('[data-save="json"]').click();
      checkActive();
      await until(()=>(checkActive(),boundedEval(app,({app})=>app.__downloads.length===2,undefined,'offline.snapshot.download.decision')),'offline snapshot export');
      checkActive();
      assert.deepEqual(await boundedEval(app,({app})=>app.__downloads,undefined,'offline.snapshot.download.status'),['completed','completed']);
      checkActive();
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'recovery.json'),'utf8')).chapters[0].body,fresh);
    });
    checkActive();
    await box.locator('[data-stay]').click();
    checkActive();
    assert.equal(await phase('switch.offline_failed',()=>page.evaluate(id=>authorSwitchProject(id),other)),false);
    checkActive();
    assert.equal(await page.evaluate(()=>requestedProject),first);
    checkActive();
    await box.locator('[data-stay]').click();
    checkActive();
    assert.equal(await editor.inputValue(),fresh);
    checkActive();
    await phase('close.offline_confirm',async()=>{
      checkActive();
      await close(false);
      checkActive();
      await until(()=>(checkActive(),boundedEval(app,({app})=>app.__decisions.length===2,undefined,'close.offline_confirm.decision')),'offline close warning');
      checkActive();
      assert.match(await boundedEval(app,({app})=>app.__decisions[1],undefined,'close.offline_confirm.text'),/离线另存/);
      checkActive();
      assert.equal(await editor.inputValue(),fresh);
      checkActive();
      await close(true).catch(error=>{if(!/closed/i.test(error.message))throw error;});
      checkActive();
      await until(()=>child.exitCode!==null||child.signalCode!==null,'explicit exit');
      checkActive();
      assert.equal(child.exitCode,0);
    });
  });
});

test('a writable offline draft survives a real restart and normal quit stops the service', async t => {
  const profile=setup(t);
  const fresh='缓存可写时，重启仍能找回这段临时正文。';
  await withEditor(profile,async({app,page,editor,identity,phase,checkActive})=>{
    checkActive();
    const {first,other}=await cacheSecondProject(page,phase,checkActive);
    checkActive();
    process.kill(identity.pid,'SIGTERM');
    checkActive();
    await page.locator('#desktopRecovery [data-stay]').click();
    checkActive();
    await editor.fill(fresh);
    checkActive();
    await phase('sync.cache_draft',()=>page.waitForFunction(text=>isDirty()&&JSON.parse(localStorage.getItem(cacheKey())||'{}').chapters?.[0]?.body===text,fresh));
    checkActive();
    await phase('sync.manual_save',()=>page.keyboard.press(process.platform==='darwin'?'Meta+s':'Control+s'));
    checkActive();
    await page.locator('#desktopRecovery [data-stay]').click();
    for (const target of [other,first]) {
      checkActive();
      await phase('switch.restart_project',()=>page.evaluate(id=>authorSwitchProject(id),target));
      checkActive();
      assert.equal(await page.evaluate(()=>requestedProject),target);
      checkActive();
      assert.equal(await page.evaluate(()=>state.project.id),target);
    }
    checkActive();
    assert.equal(await editor.inputValue(),fresh);
    checkActive();
    await boundedEval(app,({app})=>{app.__acceptExit=true;},undefined,'restart.accept_exit');
  });
  let pid;
  await withEditor(profile,async({page,editor,identity,phase,checkActive})=>{
    checkActive();
    pid=identity.pid;
    checkActive();
    await phase('sync.restart_idle',()=>page.waitForFunction(text=>backendOnline&&confirmedState&&!syncInFlight&&!isDirty()&&chapter().body===text,fresh));
    checkActive();
    assert.equal(await editor.inputValue(),fresh);
    checkActive();
    assert.equal(await page.evaluate(async()=>(await(await fetch('/api/state')).json()).chapters[0].body),fresh);
    checkActive();
    assert.equal(await page.locator('#desktopRecovery').count(),0);
  });
  await until(()=>{
    try {process.kill(pid,0);return false;} catch(error){if(error.code==='ESRCH')return true;throw error;}
  },'normal quit must also stop the service');
});

test('cancel quit while a draft is pending, then retry once and reopen the saved text', async t => {
  const profile = setup(t);
  const fresh = '作者保留的未写入草稿，确认写入后退出。';
  await withEditor(profile, async ({app,child,page,editor,identity,phase,checkActive}) => {
    // Hold the actual scheduled save. The editor captures fetch at startup,
    // so replacing window.fetch here would only make this a race.
    checkActive();
    await editor.evaluate((element,text) => {
      element.value = text;
      element.dispatchEvent(new Event('input', {bubbles:true}));
      clearTimeout(syncTimer);
    }, fresh);
    checkActive();
    assert.ok(await page.evaluate(() => workspaceCloseReasons().includes('manuscript')));
    checkActive();
    await boundedEval(app, ({app,BrowserWindow}) => {
      app.__closes = 0;
      BrowserWindow.getAllWindows()[0].on('close', () => { app.__closes++; });
      setImmediate(() => app.quit());
    }, undefined, 'quit.cancel.request', 10000);
    checkActive();
    await until(() => (checkActive(),boundedEval(app, ({app}) => app.__decisions.length === 1, undefined, 'quit.cancel.decision')), 'quit cancelled');
    checkActive();
    assert.equal(await boundedEval(app, ({app}) => app.__closes, undefined, 'quit.cancel.close_count'), 1);
    assert.equal(child.exitCode, null);
    checkActive();
    assert.equal(await editor.inputValue(), fresh);
    checkActive();
    assert.equal(await phase('sync.retry',()=>page.evaluate(() => syncBackend())), true);
    checkActive();
    await phase('sync.unblocked',()=>page.waitForFunction(() => !shouldBlockWorkspaceClose()));
    checkActive();
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/state')).json()).chapters[0].body), fresh);
    checkActive();
    await boundedEval(app, ({app}) => { setImmediate(() => app.quit()); }, undefined, 'quit.retry.request', 10000);
    checkActive();
    await until(() => child.exitCode !== null || child.signalCode !== null, 'retry quit');
    checkActive();
    assert.equal(child.exitCode, 0);
    checkActive();
    assert.throws(() => process.kill(identity.pid, 0), {code:'ESRCH'});
  });
  await withEditor(profile, async ({editor,checkActive}) => {
    checkActive();
    assert.equal(await editor.inputValue(), fresh);
  });
});
