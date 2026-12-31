'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {setTimeout: startTimer, clearTimeout: clearTimer} = require('node:timers');
const {setTimeout: pause} = require('node:timers/promises');
const {_electron: electron} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const executablePath = require('electron');
const {openView} = require('./_studio_ui_helper.cjs');
const root = path.resolve(__dirname, '..');
const taskkillPath = path.win32.join(
  process.env.SystemRoot || process.env.SYSTEMROOT || process.env.WINDIR || 'C:\\Windows',
  'System32',
  'taskkill.exe'
);

async function until(check, name) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await pause(30);
  }
  throw Error('Timed out: ' + name);
}

async function closeWindows(instance) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = startTimer(() => reject(Error('Timed out closing Electron')), 15000);
  });
  try {
    await Promise.race([instance.close(), timeout]);
  } finally {
    clearTimer(timer);
  }
}

async function killWindowsTree(child) {
  const closed = new Promise(resolve => child.once('close', resolve));
  if (!Number.isInteger(child.pid) || child.pid <= 1 || child.exitCode !== null || child.signalCode !== null) {
    throw Error('Electron process is not alive before abrupt shutdown');
  }
  const deadline = Date.now() + 15000;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = startTimer(
      () => reject(Error('Timed out waiting for Electron process tree to close')),
      Math.max(0, deadline - Date.now())
    );
  });
  const taskkill = new Promise((resolve, reject) => {
    execFile(taskkillPath, ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      timeout: Math.max(1, deadline - Date.now())
    }, error => {
      if (error) reject(error);
      else resolve();
    });
  });
  try {
    await Promise.race([
      Promise.all([taskkill, closed]),
      timeout
    ]);
  } finally {
    clearTimer(timer);
  }
  if (child.exitCode === null && child.signalCode === null) {
    throw Error('abrupt test shutdown');
  }
}

test('offline drafts reach disk through the editor session and survive an abrupt main-process exit', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'moyu-desktop-smoke-'));
  const home = path.join(tmp,'home'), data = path.join(tmp,'data');
  fs.mkdirSync(home);
  fs.mkdirSync(data);
  t.after(() => fs.rmSync(tmp,{recursive:true, force:true, maxRetries:10, retryDelay:100}));
  const python = path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const env = {HOME:home, USERPROFILE:home, PATH:process.env.PATH, PYTHONDONTWRITEBYTECODE:'1',
    MOYU_DESKTOP_TEST_DATA_DIR:data,
    MOYU_DESKTOP_PYTHON:process.env.MOYU_TEST_PYTHON || (fs.existsSync(python)?python:'python')};
  for (const name of ['TMPDIR','TEMP','TMP','SYSTEMROOT','SystemRoot','WINDIR','LANG','DISPLAY','XAUTHORITY']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  async function withEditor(run) {
    const instance = await electron.launch({executablePath,args:[root,'--smoke-test'],cwd:tmp,env,timeout:60000});
    const child = instance.process();
    let firstError;
    try {
      const page = await instance.firstWindow({timeout:60000});
      page.setDefaultTimeout(20000);
      const identity = await instance.evaluate(({app,dialog,BrowserWindow})=>{
        dialog.showMessageBoxSync = () => 1;
        const local = BrowserWindow.getAllWindows()[0].webContents.session;
        return {pid:app.__moyuSmokeBackend?.pid, dir:app.getPath('userData'), session:local.getStoragePath()};
      });
      assert.equal(fs.realpathSync(identity.dir),fs.realpathSync(data));
      assert(fs.realpathSync(identity.session).startsWith(fs.realpathSync(data)+path.sep));
      assert(Number.isInteger(identity.pid) && identity.pid>1);
      await page.waitForFunction(()=>typeof backendOnline!=='undefined' && backendOnline && confirmedState && !syncInFlight && !isDirty());
      await openView(page,'editor');
      await run({instance,child,page,identity});
    } catch (error) {
      firstError = error;
      throw error;
    } finally {
      if (child.exitCode===null && child.signalCode===null) {
        try {
          if (process.platform === 'win32') {
            await closeWindows(instance);
          } else {
            await instance.close().catch(()=>child.kill());
          }
        } catch (cleanupError) {
          if (firstError) {
            firstError.cleanupError = cleanupError;
          } else {
            throw cleanupError;
          }
        }
      }
    }
  }
  const last = '离线缓存的最后一段临时文字。';
  await withEditor(async ({instance,child,page,identity})=>{
    await instance.evaluate(({app,BrowserWindow})=>{
      const local = BrowserWindow.getAllWindows()[0].webContents.session;
      const flush = local.flushStorageData.bind(local);
      app.__flushTimes = [];
      local.flushStorageData = () => {flush();app.__flushTimes.push(performance.now());};
    });
    const counts = () => instance.evaluate(({app})=>app.__flushTimes);
    const invalid = await page.evaluate(async ()=>{
      const route = '/api/desktop/draft-flush', headers = {'X-Moyu-Draft':'1'};
      return Promise.all([
        nativeFetch(route), nativeFetch(route,{method:'POST'}),
        nativeFetch(route+'?target=other',{method:'POST',headers}),
        nativeFetch(route,{method:'POST',headers,body:'unexpected'})
      ].map(async item=>(await item).status));
    });
    assert.deepEqual(invalid,[405,403,403,403]);
    assert.deepEqual(await counts(),[]);
    // Only signal the temporary service owned by this hidden test instance.
    process.kill(identity.pid,'SIGTERM');
    await page.locator('#desktopRecovery [data-stay]').click();
    const editor = page.locator('#chapterBody');
    await editor.fill('离线缓存的开头。');
    await until(async ()=>(await counts()).length>0,'first offline notification');
    await editor.fill(last);
    await page.evaluate(()=>{
      for (let i=0;i<12;i++) if (!cacheDraft()) throw Error('Failed to cache temporary draft');
    });
    await until(async ()=>(await counts()).length>=2,'trailing offline notification');
    const calls = await counts();
    assert(calls.length<12);
    assert(calls[1]-calls[0]>=700);
    assert(await page.evaluate(text=>isDirty() && localStorage.getItem(cacheKey())?.includes(text),last));
    // flushStorageData has no completion callback. Leave the browser's
    // storage worker a short interval, then bypass the normal quit path.
    await pause(150);
    if (process.platform === 'win32') {
      await killWindowsTree(child);
    } else {
      child.kill('SIGKILL');
      await until(()=>child.signalCode!==null || child.exitCode!==null,'abrupt test shutdown');
    }
  });
  await withEditor(async ({page})=>{
    assert.equal(await page.locator('#chapterBody').inputValue(),last);
    assert.equal(await page.evaluate(async ()=>(await (await fetch('/api/state')).json()).chapters[0].body),last);
  });
});
