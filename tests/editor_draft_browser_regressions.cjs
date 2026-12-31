'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: pause} = require('node:timers/promises');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const {openView} = require('./_studio_ui_helper.cjs');

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-drafts-'));
const errors = [];
let app, browser, base;

async function start() {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  base = 'http://127.0.0.1:' + port;
  app = spawn(process.env.MOYU_TEST_PYTHON || 'python3', ['server.py'], {
    cwd: root, stdio: ['ignore', 'ignore', 'pipe'],
    env: {PATH: process.env.PATH, HOME: tmp, PYTHONDONTWRITEBYTECODE: '1',
      MOYU_PORT: String(port), MOYU_HOST: '127.0.0.1', MOYU_DB: path.join(tmp, 'test.sqlite3'),
      MOYU_CREDENTIALS_DIR: path.join(tmp, 'creds'), MOYU_BACKUP_DIR: path.join(tmp, 'backups'),
      MOYU_AI_BASE_URL: 'http://127.0.0.1:1/v1', MOYU_AI_API_KEY: ''},
  });
  let log = '';
  app.stderr.on('data', data => {log = (log + data).slice(-2000)});
  for (let i = 0; i < 150 && app.exitCode === null; i++) {
    if (await fetch(base + '/api/health').then(r => r.ok).catch(() => false)) return;
    await pause(100);
  }
  throw new Error('Local service failed to start. ' + log);
}

async function api(data) {
  const response = await fetch(base + '/api/state', {method: data ? 'PUT' : 'GET',
    headers: {'Content-Type': 'application/json', 'X-Moyu-Project': 'default-project'},
    body: data ? JSON.stringify(data) : undefined});
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}

async function saved(p) {
  await p.waitForFunction(() => backendOnline && confirmedState && !isDirty() && !independentWrite &&
    !syncInFlight && !saveError && !mergePending);
}

async function editor(context, onDialog = dialog => dialog.accept()) {
  const p = await context.newPage();
  p.on('dialog', onDialog);
  p.on('pageerror', error => errors.push(error.message));
  p.setDefaultTimeout(12000);
  await p.goto(base);
  await saved(p);
  await openView(p, 'editor');
  await p.locator('#chapterBody').waitFor();
  return p;
}

// 同一个作者打开两个标签。让轮询暂停在确认前，复现另一页已保存而本页尚未刷新的窗口。
async function twoCandidateTabs(p, context, runId) {
  const q = await editor(context);
  const job = await p.evaluate(async id => {
    const source = candidateSource('continue', chapter());
    source.source_body_hash = await sha256(chapter().body);
    return {task: 'continue', status: 'success', id: 'job-' + id, ai_run_id: id, source,
      result: {text: '！最初的候选。', safe_to_apply: true, mode: 'offline'}};
  }, runId);
  for (const tab of [p, q]) {
    // 刚打开的页面可能已经发出请求。等它返回并取消下轮刷新，避免旧页在断言前同步了新稿。
    await tab.waitForFunction(() => {
      if (queueLoading) return false;
      clearTimeout(queueTimer);
      return true;
    });
    await tab.evaluate(job => {
      const candidate = receiveCandidateJob(job);
      rememberCandidateView(candidate);
      displayCandidate(candidate);
      persistCandidates({immediate: true});
    }, job);
  }
  const edit = text => p.evaluate(value => {
    const field = document.querySelector('#aiOutput');
    field.value = value;
    field.dispatchEvent(new Event('input', {bubbles: true}));
  }, text);
  const cached = () => q.evaluate(id => loadCandidates().get(id), runId);
  return {q, edit, cached};
}

const cases = {
  async '重开正文和手动合并保留首行空行、缩进与特殊字符'(p) {
    const local = '\n\n　　首段 <引文> & "对白" \'原文\' </textarea>\n第二行  \n';
    const remote = '\n　　已保存稿 &amp; 第三句。';
    const body = p.locator('#chapterBody');
    assert.deepEqual(await p.evaluate(() => [null, undefined, ''].map(value => escTextarea(value))), ['', '', '']);
    const original = await body.inputValue();
    await body.fill(local);
    await saved(p);
    assert.equal((await api()).chapters[0].body, local);
    await p.reload();
    await saved(p);
    await openView(p, 'editor');
    assert.equal(await body.inputValue(), local);
    await body.focus();
    await body.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
    await p.keyboard.insertText('末行');
    await saved(p);
    assert.equal((await api()).chapters[0].body, local + '末行');

    const other = await api();
    other.chapters[0].body = remote;
    await api(other);
    await body.fill(local + '另一个末行');
    const dialog = p.locator('[data-merge-dialog]');
    await dialog.waitFor();
    const values = await dialog.locator('textarea[readonly]').evaluateAll(els => els.map(el => el.value));
    assert.deepEqual(values, [local + '另一个末行', remote]);
    await dialog.locator('[data-merge-choice]').selectOption('manual');
    assert.equal(await dialog.locator('[data-merge-text]').inputValue(), local + '另一个末行');
    await dialog.locator('[data-merge]').click();
    await saved(p);
    assert.equal(await body.inputValue(), local + '另一个末行');
    assert.equal((await api()).chapters[0].body, local + '另一个末行');
    await body.fill(original);
    await saved(p);
  },

  async '按光标拆分旧书时区分原文换行和显示换行'(p) {
    const left = '\r\n　　前文🌙\r\n再写一行\r\n';
    const right = '后一章\r\n</textarea> & "下文"';
    const shown = s => s.replace(/\r\n/g, '\n');
    await p.locator('#bookFileInput').setInputFiles({
      name: '换行测试.txt', mimeType: 'text/plain', buffer: Buffer.from(left + right),
    });
    const body = p.locator('[data-import-body="0"]');
    assert.equal(await body.inputValue(), shown(left + right));
    await body.evaluate((el, pos) => el.setSelectionRange(pos, pos), shown(left).length);
    await p.locator('[data-import-split="0"]').click();
    assert.deepEqual(await p.locator('[data-import-body]').evaluateAll(els => els.map(el => el.value)),
      [shown(left), shown(right)]);
    await p.locator('[data-import-merge="0"]').click();
    assert.equal(await body.inputValue(), shown(left + right));
    await body.evaluate((el, pos) => el.setSelectionRange(pos, pos), shown(left).length);
    await p.locator('[data-import-split="0"]').click();
    await p.locator('#importBookMode').selectOption('reference');
    const imported = p.waitForResponse(response => response.url() === base + '/api/import/apply');
    await p.locator('[data-import-confirm]').click();
    const result = await imported;
    assert.ok(result.ok());
    assert.deepEqual(result.request().postDataJSON().chapters.map(c => c.body), [left, right]);
    await body.waitFor({state: 'detached'});
  },

  async '调序响应迟到时保留新输入的正文和标题'(p) {
    const id = await p.evaluate(() => activeChapter);
    let release, started;
    const gate = new Promise(resolve => {release = resolve});
    const ready = new Promise(resolve => {started = resolve});
    await p.route('**/api/studio/chapters/reorder', async route => {
      const response = await route.fetch();
      started();
      await gate;
      await route.fulfill({response});
    });
    try {
      const down = p.locator('[data-chapter-move="' + id + '"][data-dir="1"]').first();
      await down.hover();
      await down.click();
      await Promise.race([ready, pause(4000, false, {ref: false}).then(() => assert.fail('Missing reorder request'))]);
      await p.locator('#chapterBody').fill('原稿和刚刚打出的新句子');
      await p.locator('#chapterTitle').fill('调序期间的新标题');
    } finally { release() }
    await p.waitForFunction(id => state.chapters[1].id === id, id);
    await saved(p);
    const chapter = (await api()).chapters[1];
    assert.equal(chapter.id, id);
    assert.equal(chapter.body, '原稿和刚刚打出的新句子');
    assert.equal(chapter.title, '调序期间的新标题');
    assert.equal(await p.locator('#chapterBody').inputValue(), chapter.body);
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem(cacheKey())).chapters[1].body), chapter.body);
  },

  async '标题冲突立即确认或暂缓两次后再确认，正文只合并一次'(p) {
    for (const reloads of [0, 2]) {
      const id = await p.evaluate(() => activeChapter);
      const tag = String(reloads);
      await p.locator('#chapterTitle').fill('原题' + tag);
      await p.locator('#chapterBody').fill('甲乙' + tag);
      await saved(p);
      const server = await api();
      const other = server.chapters.find(c => c.id === id);
      other.title = '他题' + tag;
      other.body += '服';
      await api(server);
      await p.evaluate(tag => {
        for (const [selector, value] of [['#chapterTitle','我题' + tag], ['#chapterBody','甲本乙' + tag]]) {
          const input = document.querySelector(selector);
          input.value = value;
          input.dispatchEvent(new Event('input', {bubbles:true}));
        }
      }, tag);
      const dialog = p.locator('[data-merge-dialog]');
      for (let i = 0; i <= reloads; i++) {
        await dialog.waitFor();
        assert.equal(await p.evaluate(id => chapter(id).body, id), '甲本乙' + tag + '服');
        assert.equal((await api()).chapters.find(c => c.id === id).body, '甲乙' + tag + '服');
        if (i < reloads) {
          await dialog.locator('[data-close]').click();
          await p.reload();
        }
      }
      await dialog.locator('[data-merge]').click();
      await saved(p);
      const final = (await api()).chapters.find(c => c.id === id);
      assert.equal(final.title, '我题' + tag);
      assert.equal(final.body, '甲本乙' + tag + '服');
    }
  },

  async '暂缓冲突后刷新不得写回，作者仍能选定已保存稿'(p) {
    const other = await browser.newContext();
    try {
      const q = await editor(other);
      await q.locator('#chapterBody').fill('乙作者已确认稿');
      await saved(q);
      const snapshot = await api();
      await p.locator('#chapterBody').fill('甲作者待解决冲突稿');
      await p.locator('[data-merge-dialog] [data-close]').click();
      let writes = 0;
      p.on('request', req => {if (req.method() === 'PUT' && req.url() === base + '/api/state') writes++});
      await p.reload();
      const dialog = p.locator('[data-merge-dialog]');
      await dialog.waitFor();
      assert.equal(writes, 0);
      assert.equal((await api()).version, snapshot.version);
      const text = await dialog.locator('textarea[readonly]').evaluateAll(els => els.map(el => el.value));
      assert.ok(text.includes('甲作者待解决冲突稿') && text.includes('乙作者已确认稿'));
      for (const select of await dialog.locator('[data-merge-choice]').all()) await select.selectOption('remote');
      await dialog.locator('[data-merge]').click();
      await saved(p);
      assert.equal((await api()).chapters[0].body, '乙作者已确认稿');
      assert.equal(await p.evaluate(() => storage.get(cacheKey(':conflict'))), null);
    } finally { await other.close() }
  },

  async '关闭未修改的标签后离线稿仍可重连保存'(p, context) {
    const q = await editor(context);
    await offlineWrite(p, '离线新句子');
    const before = await draft(p);
    assert.equal(before.body, '离线新句子');
    assert.equal(before.dirty, '1');
    await Promise.all([q.waitForEvent('close'), q.close({runBeforeUnload: true})]);
    assert.deepEqual(await draft(p), before);
    await reconnectEditor(p);
    assert.equal((await api()).chapters[0].body, '离线新句子');
    assert.equal((await draft(p)).dirty, null);
  },

  async '两个离线标签分开保存，重连冲突由作者确认'(p, context) {
    const q = await editor(context);
    await offlineWrite(p, '甲在离线时修改');
    await offlineWrite(q, '乙在离线时修改');
    assert.equal((await draft(p)).body, '甲在离线时修改');
    assert.equal((await draft(q)).body, '乙在离线时修改');
    await reconnectEditor(p);
    assert.equal((await api()).chapters[0].body, '甲在离线时修改');
    await q.unroute('**/api/state');
    await q.reload();
    const dialog = q.locator('[data-merge-dialog]');
    await dialog.waitFor();
    assert.equal(await q.evaluate(() => chapter().body), '乙在离线时修改');
    assert.equal((await api()).chapters[0].body, '甲在离线时修改');
    await dialog.locator('[data-merge]').click();
    await saved(q);
    assert.equal((await api()).chapters[0].body, '乙在离线时修改');
    assert.equal(await q.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith(cacheKey(':draft:'))).length), 0);
  },

  async '断开作品服务后刷新，未修改章节从本地稿还原并保留服务端新改动'(p) {
    await offlineWrite(p, '网络中断之前写下的第一章');
    const remote = await api();
    const original = remote.chapters[1].body;
    remote.chapters[1].body = '另一窗口写入的第二章';
    await api(remote);
    await p.reload();
    await p.waitForFunction(() => !backendOnline && !!saveError && !!confirmedState);
    const local = await p.evaluate(() => ({
      current: state.chapters[0].body,
      restored: confirmedState.chapters[1].body,
      base: JSON.parse(storage.get(draftCache.key + ':base')).chapters[1].body,
    }));
    assert.equal(local.current, '网络中断之前写下的第一章');
    assert.equal(local.restored, original);
    assert.equal(local.base, undefined);
    await reconnectEditor(p);
    assert.deepEqual((await api()).chapters.map(c => c.body), ['网络中断之前写下的第一章', '另一窗口写入的第二章']);
  },
  async '另一页队列刷新、关闭和过期手改不覆盖已保存候选'(p, context) {
    let question='';
    const q = await editor(context,dialog=>{question=dialog.message();return dialog.dismiss()});
    const job = await p.evaluate(() => ({
      task:'continue', status:'success', id:'cache-job', ai_run_id:'cache-run',
      source:candidateSource('continue',chapter()),
      result:{text:'最初返回的候选。', safe_to_apply:true, mode:'offline'},
    }));
    await context.route('**/api/ai/queue?*',route=>route.fulfill({json:{jobs:[job]}}));
    for (const tab of [p,q]) {
      await tab.evaluate(job=>{
        clearTimeout(queueTimer);
        const candidate=receiveCandidateJob(job);
        rememberCandidateView(candidate);displayCandidate(candidate);
        persistCandidates({immediate:true});
      },job);
    }
    const edit=async (tab,value)=>tab.evaluate(text=>{
      const field=document.querySelector('#aiOutput');
      field.value=text;field.dispatchEvent(new Event('input',{bubbles:true}));
    },value);
    const stored=tab=>tab.evaluate(()=>loadCandidates().get('cache-run')?.text);
    // 把乙页的任务请求留在途中。第二次刷新仍应读到本机已经保存的手改。
    await q.waitForFunction(()=>!queueLoading);
    let release;
    const hold=new Promise(resolve=>{release=resolve});
    const route='**/api/ai/queue?*';
    const blocked=async req=>{await hold;await req.fulfill({json:{jobs:[]}})};
    await q.route(route,blocked);
    await Promise.all([q.waitForRequest(route),q.evaluate(()=>{clearTimeout(queueTimer);void refreshQueue()})]);
    const stale=await q.evaluate(()=>storage.get(cacheKey(':candidates')));
    await edit(p,'甲页已手改。');
    assert.equal(await stored(p),'甲页已手改。');
    try {
      await q.waitForFunction(text=>loadCandidates().get(aiDraft.ai_run_id)?.text===text,'甲页已手改。');
      // 正在等任务列表时重复刷新，读取结果可能比两页间的存储通知更早。
      const replay=await q.evaluate(async stale=>{
        const key=cacheKey(':candidates'),read=storage.get,field=document.querySelector('#aiOutput');
        storage.get=name=>name===key?stale:read(name);
        try{await refreshQueue()}finally{storage.get=read}
        const before=field.value;
        dispatchEvent(new StorageEvent('storage',{key,storageArea:localStorage,newValue:read(key)}));
        return [before,field.value];
      },stale);
      assert.deepEqual(replay,['最初返回的候选。','甲页已手改。']);
      await q.evaluate(()=>refreshQueue());
      assert.equal(await stored(q),'甲页已手改。');
      assert.equal(await q.locator('#aiOutput').inputValue(),'甲页已手改。');
      // 乙页正在选字时不能被甲页的下一次手改替换。取消选字后，再刷新可以正常接写。
      await q.evaluate(()=>{
        const field=document.querySelector('#aiOutput');
        field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        field.value='shou gai';
      });
      await edit(p,'甲页在乙页选字期间又改了。');
      await q.waitForFunction(text=>loadCandidates().get(aiDraft.ai_run_id)?.text===text,'甲页在乙页选字期间又改了。');
      await q.evaluate(async()=>{await refreshQueue();persistCandidates({immediate:true});displayCandidate(aiDraft)});
      assert.equal(await q.locator('#aiOutput').inputValue(),'shou gai');
      assert.equal(await stored(q),'甲页在乙页选字期间又改了。');
      await q.evaluate(async()=>{
        const field=document.querySelector('#aiOutput');
        field.value=aiDraft.text;field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
        await refreshQueue();
      });
      assert.equal(await q.locator('#aiOutput').inputValue(),'甲页在乙页选字期间又改了。');
      await edit(p,'甲页已手改。');
      await q.waitForFunction(text=>loadCandidates().get(aiDraft.ai_run_id)?.text===text,'甲页已手改。');
    } finally { release(); }
    await q.waitForFunction(()=>!queueLoading);
    await q.unroute(route,blocked);
    await q.evaluate(()=>refreshQueue());
    assert.equal(await q.locator('#aiOutput').inputValue(),'甲页已手改。');
    await edit(p,'甲页继续修改。');
    await edit(q,'乙页另有修改。');
    assert.equal(await stored(q),'甲页继续修改。');
    assert.equal(await q.locator('#aiOutput').inputValue(),'乙页另有修改。');
    assert.match(await q.locator('#aiStatus').textContent(),/另一页/);
    assert.equal(await q.locator('#aiAdopt').isDisabled(),true);
    assert.equal(await q.locator('#aiClear').isDisabled(),true);
    assert.equal(await q.evaluate(()=>!dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
    await q.evaluate(()=>dispatchEvent(new StorageEvent('storage',{key:cacheKey(':candidates'),storageArea:localStorage})));
    assert.equal(await q.locator('#aiOutput').inputValue(),'乙页另有修改。');
    assert.equal(await stored(q),'甲页继续修改。');
    assert.equal(await q.evaluate(()=>authorPerformProjectSwitch('other-book')),false);
    assert.match(question,/候选修改尚未保存/);
    assert.equal(await q.locator('#aiOutput').inputValue(),'乙页另有修改。');
    await q.evaluate(()=>{candidateStore.clear();persistCandidates({immediate:true})});
    await q.close();
    await p.reload();await saved(p);
    assert.equal(await stored(p),'甲页继续修改。');
  },
  async '两页从同一稿同时手改，刷新后可核对两份、取消或明确改用另一页'(p,context) {
    const {q,edit,cached}=await twoCandidateTabs(p,context,'overlapping-input');
    const left='甲页手改。\n\n　　<初稿> & "保留"';
    const right='乙页手改。';
    const stale=await q.evaluate(()=>storage.get(cacheKey(':candidates')));
    await edit(left);
    await q.waitForFunction(text=>loadCandidates().get(aiDraft.ai_run_id)?.text===text,left);
    // 两页同时输入时，各自只读到原稿。仅固定乙页这一次的旧读，两次保存都写入浏览器。
    await q.evaluate(({stale,right})=>{
      const key=cacheKey(':candidates'),read=storage.get,field=document.querySelector('#aiOutput');
      storage.get=name=>name===key?stale:read(name);
      try {field.value=right;field.dispatchEvent(new Event('input',{bubbles:true}));}
      finally {storage.get=read}
    },{stale,right});
    await p.waitForFunction(text=>loadCandidates().get(aiDraft.ai_run_id)?.text===text,right);
    await p.evaluate(()=>refreshQueue());
    const same=async()=>{
      assert.equal(await p.locator('#aiOutput').inputValue(),left);
      assert.equal(await q.locator('#aiOutput').inputValue(),right);
      assert.equal((await cached()).text,right);
      assert.equal(await p.locator('#aiAdopt').isDisabled(),true);
      assert.equal(await p.locator('#aiClear').isDisabled(),true);
      assert.equal(await p.evaluate(()=>workspaceCloseReasons().includes('candidate')),true);
    };
    await same();
    await p.reload();await saved(p);await openView(p,'editor');
    await same();
    const button=p.locator('[data-candidate-conflict]'),box=p.locator('[data-candidate-conflict-dialog]');
    await button.click();
    assert.deepEqual(await box.locator('textarea[readonly]').evaluateAll(rows=>rows.map(node=>node.value)),[left,right]);
    assert.equal(await box.locator('[data-cancel]').evaluate(node=>node===document.activeElement),true);
    const [download]=await Promise.all([p.waitForEvent('download'),box.locator('[data-export-both]').click()]);
    const copy=path.join(tmp,'window-edits.txt');
    await download.saveAs(copy);
    assert.equal(fs.readFileSync(copy,'utf8'),`【本页修改】\n${left}\n\n【另一页已保存的候选】\n${right}`);
    await same();
    await p.keyboard.press('Escape');
    await box.waitFor({state:'detached'});
    assert.equal(await button.evaluate(node=>node===document.activeElement),true);
    await same();
    await button.click();
    await box.locator('[data-cancel]').click();
    await same();
    await button.click();
    const revised=right+'另一页再次修改。';
    await q.locator('#aiOutput').fill(revised);
    await p.waitForFunction(text=>loadCandidates().get(aiDraft.ai_run_id)?.text===text,revised);
    await box.locator('[data-use-shared]').click();
    assert.match(await box.locator('[role="alert"]').textContent(),/变化/);
    assert.equal(await p.locator('#aiOutput').inputValue(),left);
    await box.locator('[data-cancel]').click();
    await button.click();
    await box.locator('[data-use-shared]').click();
    assert.equal(await p.locator('#aiOutput').inputValue(),revised);
    assert.equal((await cached()).text,revised);
    assert.equal(await p.evaluate(()=>hasUnstoredCandidateEdits()),false);
    await edit(revised+'甲页接写。');
    await q.evaluate(()=>refreshQueue());
    assert.equal(await q.locator('#aiOutput').inputValue(),revised+'甲页接写。');
    assert.equal(await q.evaluate(()=>hasUnstoredCandidateEdits()),false);
    await q.close();
  },
  async '本页候选副本写入失败要提醒并保留退出保护，恢复后再补存'(p,context){
    const {q,edit,cached}=await twoCandidateTabs(p,context,'window-archive-full');
    const text='需要保留的另一个结尾。';
    await p.evaluate(()=>{
      const set=storage.set;
      storage.set=(key,value)=>!key.includes(':candidate-edit:')&&set(key,value);
      window.enableDraftWrite=()=>{storage.set=set};
    });
    await edit(text);
    assert.equal(await p.evaluate(()=>workspaceCloseReasons().includes('candidate')),true);
    assert.equal(await p.locator('#aiOutput').inputValue(),text);
    assert.match(await p.locator('#aiStatus').textContent(),/尚未保存/);
    assert.equal((await cached()).text,'！最初的候选。');
    await p.evaluate(()=>{window.enableDraftWrite();persistCandidates({immediate:true})});
    assert.equal(await p.evaluate(()=>hasUnstoredCandidateEdits()),false);
    await q.waitForFunction(text=>loadCandidates().get(aiDraft.ai_run_id)?.text===text,text);
    assert.equal((await cached()).text,text);
    await q.close();
  },
  async '旧回执不能覆盖新手改，换了任务要重新核对'(p,context){
    const {q,edit,cached}=await twoCandidateTabs(p,context,'old-ack');
    const base='两页都读到第一稿。', own='第三稿。', shared='乙页从第一稿接写。';
    await edit(base);
    await q.waitForFunction(t=>loadCandidates().get(aiDraft.ai_run_id)?.text===t,base);
    await q.evaluate(()=>refreshQueue());
    assert.equal(await q.locator('#aiOutput').inputValue(),base);
    const stale=await q.evaluate(()=>storage.get(cacheKey(':candidates')));
    await edit('第二稿。');
    await edit(own);
    await q.evaluate(({stale,shared})=>{
      const key=cacheKey(':candidates'),read=storage.get;
      storage.get=k=>k===key?stale:read(k);
      try{editCandidateText({target:{value:shared}})}finally{storage.get=read}
    },{stale,shared});
    await p.waitForFunction(()=>candidateEditConflicts.has(aiDraft));
    assert.equal(await p.locator('#aiOutput').inputValue(),own);
    assert.equal((await cached()).text,shared);
    await p.evaluate(()=>persistCandidates({immediate:true}));
    await p.locator('[data-candidate-conflict]').click();
    const box=p.locator('[data-candidate-conflict-dialog]');
    await p.evaluate(()=>{
      window.oldConflict=aiDraft;
      const d=receiveCandidateJob({task:'continue', status:'success', id:'different',ai_run_id:'different',
        source:candidateSource('continue',chapter()),result:{text:'另一项候选。',safe_to_apply:true,mode:'offline'}});
      rememberCandidateView(d);displayCandidate(d);
    });
    await box.locator('[data-use-shared]').click();
    assert.match(await box.locator('[role="alert"]').textContent(),/变化/);
    await box.locator('[data-cancel]').click();
    assert.equal(await p.locator('#aiOutput').inputValue(),'另一项候选。');
    assert.equal((await cached()).text,shared);
    await p.evaluate(()=>{rememberCandidateView(window.oldConflict);displayCandidate(window.oldConflict)});
    assert.equal(await p.locator('#aiOutput').inputValue(),own);
    await p.reload();await saved(p);await openView(p,'editor');
    assert.equal(await p.locator('#aiOutput').inputValue(),own);
    assert.equal(await p.evaluate(()=>candidateEditConflicts.has(aiDraft)),true);
    await q.close();
  },
  async '同一候选连续编辑只留一个窗口副本，采纳、拒绝或清理作品均释放对应记录'(p,context){
    const count=()=>p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith(cacheKey(':candidate-edit:'))).length);
    for(const decision of ['accepted','rejected','removed']){
      const {q,edit}=await twoCandidateTabs(p,context,'decide-'+decision);
      await edit('首次修改。');
      await edit('第二句。');
      await edit('第三句。');
      assert.equal(await count(),1);
      await q.waitForFunction(()=>loadCandidates().get(aiDraft.ai_run_id)?.text==='第三句。');
      await q.evaluate(()=>refreshQueue());
      assert.equal(await q.locator('#aiOutput').inputValue(),'第三句。');
      await q.close();
      if(decision==='removed'){
        await p.evaluate(()=>authorClearProjectLocalDraft(requestedProject));
      }else{
        await p.evaluate(decision=>finishCandidateDecision(aiDraft,decision,aiDraft.text),decision);
        assert.equal(await p.evaluate(()=>loadCandidates().get(aiDraft.ai_run_id)?.text),'第三句。');
        assert.equal(await p.evaluate(()=>loadCandidates().get(aiDraft.ai_run_id)?.decision),decision);
      }
      assert.equal(await count(),0);
    }
  },
  async '旧候选无修改编号仍可接写，切换分支不串用副本'(p,context){
    const {q,edit}=await twoCandidateTabs(p,context,'old-key');
    await p.evaluate(()=>{
      const key=cacheKey(':candidates'),old=JSON.parse(storage.get(key));
      old[0].text='旧版已经手改。';old[0].author_edited=true;
      delete old[0].author_edit_receipts;
      storage.set(key,JSON.stringify(old));
    });
    await p.evaluate(()=>refreshQueue());
    assert.equal(await p.locator('#aiOutput').inputValue(),'旧版已经手改。');
    await edit('现在又改动了。');
    await q.waitForFunction(()=>loadCandidates().get(aiDraft.ai_run_id)?.text==='现在又改动了。');
    await q.evaluate(()=>refreshQueue());
    assert.equal(await q.locator('#aiOutput').inputValue(),'现在又改动了。');
    assert.equal(await p.evaluate(()=>{
      const other={...aiDraft,source:{...aiDraft.source,branch_id:'different'}};
      return windowDrafts.read(candidateEditKey(other));
    }),null);
    assert.equal(await p.evaluate(()=>hasUnstoredCandidateEdits()),false);
    await q.close();
  },

  async '关窗取消后候选输入框与共享手改一致，继续输入不丢另一页文字'(p, context) {
    const {q,edit,cached}=await twoCandidateTabs(p,context,'cancel-close-edit');
    const shared='甲页刚写的候选。';
    await edit(shared);
    const stopped=await q.evaluate(()=>{
      const original=state.project.summary;
      state.project.summary+='本页尚未保存的简介。';
      try { return !dispatchEvent(new Event('beforeunload',{cancelable:true})); }
      finally { state.project.summary=original;cacheDraft(); }
    });
    assert.equal(stopped,true);
    assert.equal(await q.locator('#aiOutput').inputValue(),shared);
    await q.evaluate(()=>{
      const field=document.querySelector('#aiOutput');
      field.value+='乙页接着写。';
      field.dispatchEvent(new Event('input',{bubbles:true}));
    });
    assert.equal((await cached()).text,shared+'乙页接着写。');
    await saved(q);
    await q.close();
  },
  async '关窗时还读到旧副本，取消退出后接到另一页的手改不回写旧稿'(p, context) {
    const {q,edit,cached}=await twoCandidateTabs(p,context,'late-close-edit');
    const stale=await q.evaluate(()=>storage.get(cacheKey(':candidates')));
    const shared='甲页刚写的新句。';
    await edit(shared);
    await q.waitForFunction(text=>loadCandidates().get(aiDraft.ai_run_id)?.text===text,shared);
    const result=await q.evaluate(stale=>{
      // 固定两页几乎同时操作的时序。限制乙页这一次读取，真实写入不拦截。
      const key=cacheKey(':candidates'),read=storage.get,summary=state.project.summary;
      storage.get=name=>name===key?stale:read(name);
      aiDraft.material_issue='本页还留着旧任务说明。';
      state.project.summary+='本页尚未保存的简介。';
      let stopped;
      try { stopped=!dispatchEvent(new Event('beforeunload',{cancelable:true})); }
      finally { storage.get=read;state.project.summary=summary;cacheDraft(); }
      const retained=loadCandidates().get(aiDraft.ai_run_id)?.text;
      dispatchEvent(new StorageEvent('storage',{key,storageArea:localStorage,newValue:read(key)}));
      return {stopped,retained,visible:document.querySelector('#aiOutput').value};
    },stale);
    assert.deepEqual(result,{stopped:true,retained:shared,visible:shared});
    await q.evaluate(()=>{
      const field=document.querySelector('#aiOutput');
      field.value+='乙页接着写。';
      field.dispatchEvent(new Event('input',{bubbles:true}));
    });
    assert.equal((await cached()).text,shared+'乙页接着写。');
    await saved(q);
    await q.close();
  },
  async '两页同时改稿与切书，旧书架的自动回退和手动切书都不写回旧候选'(p,context){
    const {q,edit}=await twoCandidateTabs(p,context,'switch-readonly');
    const target=await q.evaluate(async()=>{
      const response=await fetch('/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({title:'第二部临时作品'})});
      if(!response.ok)throw Error('创建切书样本失败');
      const {project}=await response.json();
      authorRememberProject(project);
      return project.id;
    });
    const stale=await q.evaluate(()=>storage.get(cacheKey(':candidates')));
    const text='另一窗口刚写好的新结尾。';
    await edit(text);
    await q.waitForFunction(text=>loadCandidates().get('switch-readonly')?.text===text,text);
    const result=await q.evaluate(async({stale,target})=>{
      const key=cacheKey(':candidates'),read=storage.get,set=storage.set;
      let writes=0;
      // 只固定乙页仍看见旧快照的条件，不拦截写回。
      storage.get=name=>name===key?stale:read(name);
      storage.set=(name,value)=>{if(name===key)writes++;return set(name,value)};
      try{
        aiDraft.material_issue='旧页的说明';
        const kept=authorPreserveShelfDraft(),initialWrites=writes;
        const switched=await authorSwitchProject(target);
        const previous=JSON.parse(read(key)).find(c=>c.ai_run_id==='switch-readonly');
        return {kept,initialWrites,switched,writes,text:previous?.text,opened:state.project.id};
      }finally{storage.get=read;storage.set=set}
    },{stale,target});
    assert.deepEqual(result,{kept:true,initialWrites:0,switched:true,writes:0,text,opened:target});
    await saved(q);await q.close();
  },
  async '离线关窗只补存新候选、延迟任务和失败手改，空闲页离开不写旧列表'(p) {
    await p.waitForFunction(()=>{if(queueLoading)return false;clearTimeout(queueTimer);return true});
    const result=await p.evaluate(()=>{
      const key=cacheKey(':candidates'),set=storage.set,online=backendOnline;
      const close=()=>!dispatchEvent(new Event('beforeunload',{cancelable:true}));
      const job={task:'continue',id:'aw-first',ai_run_id:'aw-first',source:candidateSource('continue',chapter()),
        status:'success',result:{text:'刚收到的候选。',safe_to_apply:true,mode:'offline'}};
      let writes=0,fail=false;
      storage.set=(name,value)=>{
        if(name===key){writes++;if(fail)return false}
        return set(name,value);
      };
      backendOnline=false;
      try {
        close();
        const idle=writes;
        const first=receiveCandidateJob(job);
        close();
        const created=loadCandidates().get(job.ai_run_id)?.text;
        receiveCandidateJob({...job,id:'aw-next',ai_run_id:'aw-next',status:'running',result:null});
        persistCandidates({throttled:true});
        const deferred=!!authorPersistTimer;
        close();
        const queued=loadCandidates().get('aw-next')?.job_status;
        rememberCandidateView(first);displayCandidate(first);
        fail=true;
        const field=document.querySelector('#aiOutput');
        field.value='保留离线手改。';
        field.dispatchEvent(new Event('input',{bubbles:true}));
        const blocked=close();
        fail=false;
        close();
        const recovered=loadCandidates().get(job.ai_run_id)?.text;
        first.material_issue='上次刷新时的任务状态。';
        const before=writes;
        close();
        dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
        return {idle,created,deferred,queued,blocked,recovered,repeated:writes-before};
      } finally {storage.set=set;backendOnline=online}
    });
    assert.deepEqual(result,{idle:0,created:'刚收到的候选。',deferred:true,queued:'running',
      blocked:true,recovered:'保留离线手改。',repeated:0});
  },
  async '另一页在预览后或存盘中手改候选，旧页不能采纳或拒绝'(p, context) {
    const {q,edit,cached} = await twoCandidateTabs(p, context, 'shared-preview');
    const before = await api();
    let posts = 0;
    for (const pattern of ['**/api/ai/runs/*/apply', '**/api/ai/decision']) {
      await q.route(pattern, route => {posts++;return route.fulfill({status: 409, json: {error: '不能发出这个请求'}})});
    }
    await q.evaluate(() => showCandidateDifference(aiDraft));
    await q.locator('[data-candidate-review]').waitFor();
    await edit('另一页比稿时，作者刚改过。');
    await q.locator('[data-apply]').click();
    await q.locator('[data-result-note][data-issue="true"]').waitFor();
    await q.keyboard.press('Escape');
    assert.equal(await q.locator('#aiOutput').inputValue(), '！最初的候选。');
    await q.evaluate(() => clearAI());
    assert.match(await q.evaluate(() => {
      try {snapshotCandidate(aiDraft);return ''} catch (e) {return e.message}
    }), /另一页/);
    assert.equal(posts,0);
    assert.equal((await cached()).text,'另一页比稿时，作者刚改过。');
    // 先同步两页。让第二次修改恰好插在保存稿件与发送拒绝之间。
    let savedDraft = false;
    await q.route('**/api/state',async route => {
      if (route.request().method() === 'PUT') {
        savedDraft = true;
        await edit('等待存盘时新写的第二句。');
      }
      return route.continue();
    });
    await q.evaluate(async () => {
      persistCandidates({immediate:true});
      state.project.summary += '补充设定。';
      save();clearTimeout(syncTimer);
      await clearAI();
    });
    assert.equal(savedDraft,true);
    assert.equal(posts,0);
    assert.equal((await cached()).text,'等待存盘时新写的第二句。');
    assert.equal((await cached()).decision,'pending');
    assert.deepEqual((await api()).chapters.map(c=>c.body),before.chapters.map(c=>c.body));
  },
  async '采纳或拒绝已发出，另一页晚到的手改仍可在刷新后复制'(p, context) {
    for (const decision of ['accepted', 'rejected']) {
      const id = 'in-flight-' + decision;
      const {q,edit,cached} = await twoCandidateTabs(p, context, id);
      const newer = '临时加上的尾句。' + decision;
      let posts = 0;
      await q.route(decision === 'accepted' ? '**/api/ai/runs/*/apply' : '**/api/ai/decision', async route => {
        posts++;
        await edit(newer);
        if(decision==='rejected')return route.fulfill({status:201,json:{
          id:'aidec_test',ai_run_id:id,decision,author_decision:decision,reason:'作者拒绝候选',
        }});
        const state = await api(),input=route.request().postDataJSON();
        const chapter=state.chapters.find(c=>c.id===input.chapter_id);
        chapter.body+=input.replacement;
        state.head_revision=chapter.revision_id='rev_'+id;
        state.version++;
        await route.fulfill({json:{applied:true,idempotent:false,state,chapter}});
      });
      await q.evaluate(async decision=>{
        if(decision==='accepted')await commitReviewedCandidate(snapshotCandidate(aiDraft),aiDraft.text);
        else await clearAI();
      },decision);
      assert.equal(posts,1);
      const retained = await cached();
      assert.equal(retained.decision,decision);
      assert.equal(retained.text,newer);
      assert.equal(retained.retained_edit,true);
      await p.evaluate(()=>persistCandidates({immediate:true}));
      await q.evaluate(()=>{candidateStore.clear();persistCandidates({immediate:true})});
      await q.reload();await saved(q);await openView(q,'editor');
      const review=await q.evaluate(id=>{
        const latest=candidateStore.get(id);
        displayCandidate(latest);
        const field=document.querySelector('#aiOutput');
        return [field.value,field.readOnly,document.querySelector('#aiStatus').textContent];
      },id);
      assert.equal(review[0],newer);
      assert.equal(review[1],true);
      assert.match(review[2],/保留的手改候选/);
      await q.close();
    }
  },
  async '采纳请求未到书库，核对结果不自动重发写入'(p, context) {
    const {q,cached} = await twoCandidateTabs(p, context, 'missing-receipt');
    const before = (await api()).chapters.map(c => c.body);
    let writes = 0, reads = 0;
    await q.route('**/api/ai/runs/*/apply',route=>{writes++;return route.abort('failed')});
    await q.route('**/api/ai/runs/*/apply-receipt',route=>{
      reads++;
      return reads===1 ? route.abort('failed') : route.fulfill({json:{applied:false}});
    });
    await q.evaluate(()=>showCandidateDifference(aiDraft));
    const action=q.locator('[data-candidate-review] [data-apply]');
    await action.click();
    await q.getByRole('button',{name:'核对采纳结果'}).waitFor();
    await action.click();
    await q.getByText(/书库暂时没有返回核对结果/).first().waitFor();
    assert.equal(await action.textContent(),'核对采纳结果');
    await action.click();
    await q.getByText(/尚未查到这次采纳记录/).first().waitFor();
    assert.equal(await action.textContent(),'确认采纳');
    assert.ok(await action.isEnabled());
    assert.deepEqual([writes,reads],[1,2]);
    assert.equal((await cached()).decision,'pending');
    assert.deepEqual((await api()).chapters.map(c=>c.body),before);
  },
  async '候选精简缓存保留其他章节手改的旧稿，失败时告知作者'(p) {
    const result = await p.evaluate(() => {
      candidateStore.clear();
      for (let i = 0; i < 15; ++i) {
        const id = 'cache' + i;
        candidateStore.set(id, {
          task: 'polish', ai_run_id: id, complete: true, decision: 'pending', job_status: 'success',
          source: {chapter_id: i ? activeChapter : 'other', project_id: requestedProject, branch_id: state.branch_id || 'main'},
          text: i ? '例'.repeat(47000) : '保留我的修改', originalText: '例'.repeat(47000),
        });
      }
      const saved = persistCandidates({immediate: true});
      const cached = loadCandidates();
      const set = storage.set;
      let failed, failureText;
      try {
        storage.set = (key, value) => key.endsWith(':candidates') ? false : set(key, value);
        aiDraft = candidateStore.get('cache14');
        editCandidateText({target:{value:'仍存在窗口内的修改'}});
        failed = candidateCacheFailures.has(aiDraft);
        failureText = document.querySelector('#aiStatus')?.textContent;
      } finally { storage.set = set }
      return {saved, kept:cached.get('cache0')?.text, last:[...cached.keys()].at(-1), failed, failureText};
    });
    assert.equal(result.saved,true);
    assert.equal(result.kept,'保留我的修改');
    assert.equal(result.last,'cache14');
    assert.equal(result.failed,true);
    assert.match(result.failureText,/尚未保存/);
  },
  async '开书向导的两处模型设置入口都能保留构思，恢复默认失败保留输入'(p) {
    await p.evaluate(()=>authorExitToProjectHub());
    const open=()=>p.locator('[data-studio-book-wizard]:visible').first().click();
    await open();
    const fields=['#wizBookTitle','#wizHint','#wizGoldenFinger'];
    const values=['渡口','渡口每晚消失一人','可听见旧船的声音'];
    for (const [i,v] of values.entries()) await p.locator(fields[i]).fill(v);
    for(const sel of ['.studio-wiz-connect-btn','#wizHeadModelPill']){
      await p.locator(sel+':visible').first().click();
      await p.locator('[data-hub-return]:visible').first().click();
      await open();
      assert.deepEqual(await Promise.all(fields.map(f=>p.locator(f).inputValue())),values);
    }
    if(!await p.locator('#wizSysPrompt').isVisible())await p.locator('[data-wiz-toggle-pro]:visible').first().click();
    await p.locator('[data-wiz-ptab="system"]').click();
    const custom='只写一艘小船，保留原文句式。';
    await p.locator('#wizSysPrompt').fill(custom);
    const savePath='**/api/studio/conception/save-prompt';
    const ok=p.waitForResponse(r=>r.url().endsWith('/conception/save-prompt')&&r.status()===200);
    await p.locator('[data-wiz-save-prompt]').click();await ok;
    await p.route(savePath,r=>r.fulfill({status:503,json:{error:'模拟保存失败'}}));
    await p.locator('[data-wiz-reset-prompt]').click();
    await p.getByText(/恢复默认提示词失败/).first().waitFor();
    assert.equal(await p.locator('#wizSysPrompt').inputValue(),custom);
    await p.unroute(savePath);
    await p.locator('[data-wiz-reset-prompt]').click();
    await p.waitForFunction(old=>document.querySelector('#wizSysPrompt')?.value!==old,custom);
    assert.ok((await p.locator('#wizSysPrompt').inputValue()).length>0);
  },
  async '手动保存收到同书旧正文时保留本页草稿，重连后写回'(p) {
    const before=await api(),text='本地手动保存。🌙\n两行都要留下。';
    let writes=0;
    await p.route('**/api/state',route=>{
      if(route.request().method()!=='PUT')return route.abort('failed');
      writes++;
      return route.fulfill({json:before});
    });
    await p.locator('#chapterBody').fill(text);
    await p.keyboard.press('Control+s');
    await p.waitForFunction(()=>!backendOnline&&!syncInFlight&&isDirty());
    assert.match(await p.locator('#toast').textContent(),/保留当前草稿/);
    assert.equal(writes,1);
    assert.deepEqual(await draft(p),{dirty:'1',body:text});
    assert.equal(await p.locator('#chapterBody').inputValue(),text);
    assert.deepEqual((await api()).chapters,before.chapters);
    await reconnectEditor(p);
    assert.equal((await api()).chapters[0].body,text);
    assert.equal((await draft(p)).dirty,null);
  },
  async '自动保存已入库但回执丢失目录，重连只核对一次'(p) {
    const before=await api(),text='自动保存写入的这一句只出现一次。';
    let writes=0;
    await p.route('**/api/state',async route=>{
      if(route.request().method()!=='PUT')return route.abort('failed');
      writes++;
      const response=await route.fetch(),saved=await response.json();
      assert.equal(response.status(),200);
      await route.fulfill({response,json:{...saved,chapters:[]}});
    });
    await p.locator('#chapterBody').fill(text);
    await p.waitForFunction(()=>!backendOnline&&!syncInFlight&&isDirty());
    assert.equal(writes,1);
    assert.deepEqual(await draft(p),{dirty:'1',body:text});
    assert.equal(await p.locator('#chapterBody').inputValue(),text);
    const committed=await api();
    assert.equal(committed.chapters[0].body,text);
    assert.equal(committed.chapters.length,before.chapters.length);
    await p.unroute('**/api/state');
    await p.route('**/api/state',route=>{
      if(route.request().method()==='PUT')writes++;
      return route.continue();
    });
    await p.evaluate(()=>reconnect());
    await saved(p);
    assert.equal(writes,1);
    assert.equal((await api()).version,committed.version);
    assert.equal((await draft(p)).dirty,null);
  },
  async '采纳收到旧稿或残缺回执时保留比较窗口，核对不重发写入'(p,context) {
    const {q,cached}=await twoCandidateTabs(p,context,'stale-body');
    const state=await api(),wrong={applied:true,idempotent:false,state,chapter:state.chapters[0]};
    let writes=0,reads=0;
    await q.route('**/api/ai/runs/*/apply',route=>{writes++;return route.fulfill({json:wrong})});
    await q.route('**/api/ai/runs/*/apply-receipt',route=>{
      reads++;
      return route.fulfill({json:reads===1?{...wrong,idempotent:true}:{applied:false}});
    });
    await q.evaluate(()=>showCandidateDifference(aiDraft));
    const action=q.locator('[data-candidate-review] [data-apply]');
    await action.click();
    await q.getByRole('button',{name:'核对采纳结果'}).waitFor();
    await action.click();
    await q.getByText(/采纳记录与当前作品无法核对/).first().waitFor();
    assert.equal(await action.textContent(),'核对采纳结果');
    await action.click();
    await q.getByText(/尚未查到这次采纳记录/).first().waitFor();
    assert.equal(await action.textContent(),'确认采纳');
    assert.equal((await cached()).decision,'pending');
    assert.deepEqual([writes,reads],[1,2]);
    assert.equal(await q.evaluate(()=>chapter().body),state.chapters[0].body);
    assert.deepEqual((await api()).chapters,state.chapters);
  },
  async '拒绝候选的回执残缺或对应另一任务时保留原候选'(p,context) {
    const {q,cached}=await twoCandidateTabs(p,context,'reject-mismatch');
    const before=await api();
    let writes=0;
    await q.route('**/api/ai/decision',route=>{
      writes++;
      return writes===1?route.fulfill({status:201,contentType:'application/json',body:'{'}):
        route.fulfill({status:201,json:{id:'aidec_other',ai_run_id:'other',decision:'rejected',author_decision:'rejected'}});
    });
    for(let i=0;i<2;i++){
      await q.evaluate(()=>clearAI());
      assert.match(await q.locator('#toast').textContent(),/拒绝未确认/);
      assert.equal(await q.evaluate(()=>aiDraft?.decision),'pending');
      assert.equal((await cached()).decision,'pending');
    }
    assert.equal(writes,2);
    assert.deepEqual((await api()).chapters,before.chapters);
  },
  async '采纳返回空的服务错误时支持只读核对，不重复写入'(p,context) {
    const {q,cached}=await twoCandidateTabs(p,context,'null-status');
    const before=await api();
    let writes=0,reads=0;
    await q.route('**/api/ai/runs/*/apply',route=>{
      writes++;
      return route.fulfill({status:500,contentType:'application/json',body:'null'});
    });
    await q.route('**/api/ai/runs/*/apply-receipt',route=>{reads++;return route.fulfill({json:{applied:false}})});
    await q.evaluate(()=>showCandidateDifference(aiDraft));
    await q.locator('[data-candidate-review] [data-apply]').click();
    await q.getByRole('button',{name:'核对采纳结果'}).click();
    await q.getByText(/尚未查到这次采纳记录/).first().waitFor();
    assert.deepEqual([writes,reads],[1,1]);
    assert.equal((await cached()).decision,'pending');
    assert.deepEqual((await api()).chapters,before.chapters);
  },
  async '只新增设定卡时拒收版本较高的旧卡清单，重连保留可见范围'(p) {
    const held=await staleReferenceSave(p,()=>{
      appendDraftRecords([{id:'audit_card',type:'人物',name:'渡口人',aliases:['小渡'],description:'暂住南岸',
        private:true,knowledge_scope:{private:true,known_by:[]},known_by:[]}]);
      return syncBackend();
    });
    assert.equal(held.records.find(r=>r.id==='audit_card').description,'暂住南岸');
    await reconnectEditor(p);
    const savedCard=(await api()).records.find(r=>r.id==='audit_card');
    assert.equal(savedCard.description,'暂住南岸');
    assert.deepEqual(savedCard.knowledge_scope,{private:true,known_by:[]});
  },
  async '只采集章节标记时拒收缺少记忆的旧回执，重连后保留原句'(p) {
    await p.locator('#chapterBody').fill('【人物】渡口人。');
    await saved(p);
    const held=await staleReferenceSave(p,()=>{
      if(!captureMemories())throw new Error('缺少待采集的章节标记');
      save();
      return syncBackend();
    });
    const item=held.memory.find(m=>m.key==='人物:渡口人');
    assert.equal(item.source_quote,'【人物】渡口人');
    await reconnectEditor(p);
    const savedItem=(await api()).memory.find(m=>m.id===item.id);
    assert.equal(savedItem.source_quote,item.source_quote);
    assert.equal(savedItem.status,'candidate');
  },
  async '只新增伏笔时旧回执不得清掉改动，重连后旧式文字也能补号'(p) {
    const held=await staleReferenceSave(p,()=>{
      appendDraftPlotThreads([{id:'audit_thread',stage:'setup',text:'钥匙丢了'},'  旧式文字伏笔  ']);
      return syncBackend();
    });
    assert.equal(held.plot.setup.find(t=>t.id==='audit_thread').text,'钥匙丢了');
    await reconnectEditor(p);
    const rows=(await api()).plot.setup;
    assert.ok(rows.find(row=>row.text==='旧式文字伏笔')?.id);
    assert.equal(rows.find(row=>row.id==='audit_thread').text,'钥匙丢了');
  },
  async '首次采纳结构候选应确认新版本和场景或回顾内容，旧回执只供核对'(p) {
    const before=await api();
    const target=before.chapters[0];
    let writes=0;
    await p.route('**/api/ai/runs/*/apply',route=>{
      writes++;
      const version=route.request().url().includes('/structure-outline/')?before.version:before.version+1;
      return route.fulfill({json:{applied:true,idempotent:false,state:{...before,version}}});
    });
    for(const task of ['scene','summary','outline']){
      const result=await p.evaluate(async task=>{
        const source=candidateSource(task,chapter());
        source.source_body_hash=await sha256(chapter().body);
        const structured=task==='scene'?{pov:'顾海',location:'北街',goal:'找人',obstacle:'门锁',exit:'桥上'}:
          task==='summary'?{events:['灯灭了'],state_changes:[],open_threads:['谁在屋里']}:
          {goal:'渡河',conflict:'涨潮',turn:'船来了',scenes:['北街'],foreshadowing:[]};
        const run='structure-'+task;
        const draft=receiveCandidateJob({task,id:'job-'+run,status:'success',ai_run_id:run,source,
          result:{structured,response_format:'json',safe_to_apply:true,mode:'offline'}});
        const snap=snapshotCandidate(draft);
        let warning='';
        try{await commitReviewedCandidate(snap,draft.text)}catch(error){warning=error.message}
        return {warning,decision:draft.decision,recheck:!!snap.pendingReceipt,scene:chapter().scene_plan,recap:chapter().recap};
      },task);
      assert.match(result.warning,/未收到保存回执/);
      assert.equal(result.decision,'pending');
      assert.equal(result.recheck,true);
      assert.equal(result.scene,target.scene_plan);
      assert.equal(result.recap,target.recap);
    }
    assert.equal(writes,3);
    assert.deepEqual(await api(),before);
  },
  async '离线拒绝只清当前候选，无法保存拒绝记录时提示重开可能再次显示'(p) {
    const before=await api();
    let requests=0;
    await p.route('**/api/ai/decision',route=>{requests++;return route.abort('failed')});
    await p.waitForFunction(()=>{if(queueLoading)return false;clearTimeout(queueTimer);return true});
    const result=await p.evaluate(async()=>{
      const key=cacheKey(':candidates'),set=storage.set,online=backendOnline;
      const add=id=>{
        const draft=receiveCandidateJob({task:'continue',id:'job-'+id,ai_run_id:id,source:candidateSource('continue',chapter()),
          status:'success',result:{text:'候选'+id,safe_to_apply:true,mode:'offline'}});
        rememberCandidateView(draft);displayCandidate(draft);
        persistCandidates({immediate:true});
      };
      const show=()=>document.querySelector('#toast').textContent;
      const read=id=>loadCandidates().get(id);
      backendOnline=false;
      try{
        add('neighbor');
        editCandidateText({target:{value:'另一份手改'}});
        add('ordinary');
        await clearAI();
        const ordinary=[show(),read('ordinary').decision];
        add('blocked');
        storage.set=(name,value)=>name!==key&&set(name,value);
        await clearAI();
        const blocked=[show(),read('blocked').decision,candidateStore.get('blocked').decision];
        storage.set=set;
        flushPendingCandidates();
        return {ordinary,blocked,recovered:read('blocked').decision,other:[read('neighbor').decision,read('neighbor').text]};
      }finally{storage.set=set;backendOnline=online}
    });
    assert.equal(requests,0);
    assert.deepEqual(result.ordinary,['候选已拒绝，原稿保持原样','rejected']);
    assert.match(result.blocked[0],/重新打开时可能再次显示/);
    assert.deepEqual(result.blocked.slice(1),['pending','rejected']);
    assert.equal(result.recovered,'rejected');
    assert.deepEqual(result.other,['pending','另一份手改']);
    assert.deepEqual(await api(),before);
  },
  async '空白、跨行和过长的记忆标记不阻断正文，临界长度的扩展汉字按原位置保留'(p) {
    const old=await api();
    const maxName='𠀀'.repeat(496)+'屿';
    const long='渡'.repeat(498),huge='潮'.repeat(520);
    const quote='【人物】'+maxName;
    const text='🌿【人物】'+long+'。\n【剧情】'+huge+'。\n【物品】    。【伏笔】\n不要跨行。'+
      '【地点】'+' '.repeat(1996)+'岛。'+quote+'。\n[人物]舟人🌾。';
    await p.locator('#chapterBody').fill(text);
    await openView(p,'memory');
    await saved(p);
    await openView(p,'editor');
    const end=text+'继续写完。';
    await p.locator('#chapterBody').fill(end);
    await saved(p);
    const now=await api();
    assert.equal(now.chapters[0].body,end);
    const found=now.memory.filter(m=>!old.memory.some(t=>t.id===m.id));
    assert.equal(found.length,2);
    for(const [name,part]of [[maxName,quote],['舟人🌾','[人物]舟人🌾']]){
      const row=found.find(m=>m.key==='人物:'+name);
      const start=Array.from(text.slice(0,text.indexOf(part))).length;
      assert.ok(row);
      assert.deepEqual([row.name,row.source_quote,+row.source_start,+row.source_end],
        [name,part,start,start+Array.from(part).length]);
    }
    await p.reload();
    await saved(p);
    await openView(p,'editor');
    assert.equal(await p.locator('#chapterBody').inputValue(),end);
    assert.equal((await api()).memory.length,now.memory.length);
  },
  async '旧离线稿中的超限自动标记不影响找回正文、手动笔记和另一章'(p) {
    const before=await api();
    const name='桥'.repeat(520);
    const keep='【地点】'+name+'。旧版离线新句。';
    await offlineWrite(p,keep);
    const ids=await p.evaluate(name=>{
      cacheDraft();
      const key=draftCache.key,ch=state.chapters[0];
      const item={id:crypto.randomUUID(),key:'地点:'+name,type:'地点',name,source:ch.title,source_chapter_id:ch.id,
        source_quote:'【地点】'+name,source_start:0,source_end:4+name.length,status:'待确认',
        confidence:'候选',note:'由章节标记自动捕获，确认后才进入正式记忆。'};
      const hand={id:crypto.randomUUID(),key:'地点:旧渡口',type:'地点',name:'旧渡口',source:ch.title,
        status:'待确认',note:'手写备忘不能丢'};
      state.memory.push(item,hand);
      cacheDraft();
      const raw=JSON.parse(storage.get(key));
      if(normalizeState(raw)||!raw.memory.some(m=>m.id===hand.id))throw new Error('未还原旧稿的超长标记');
      return [item.id,hand.id];
    },name);
    await p.reload();
    await p.waitForFunction(()=>!backendOnline&&!!saveError&&!!confirmedState);
    assert.equal(await p.evaluate(()=>state.chapters[0].body),keep);
    assert.equal(await p.evaluate(id=>state.memory.find(m=>m.id===id)?.note,ids[1]),'手写备忘不能丢');
    await reconnectEditor(p);
    const after=await api();
    assert.equal(after.chapters[0].body,keep);
    assert.equal(after.chapters[1].body,before.chapters[1].body);
    assert.ok(!after.memory.some(m=>m.id===ids[0]));
    assert.equal(after.memory.find(m=>m.id===ids[1])?.note,'手写备忘不能丢');
    for(const old of before.memory)assert.ok(after.memory.some(m=>m.id===old.id));
  },
};

async function staleReferenceSave(p,change) {
  const before=await api();
  let writes=0;
  await p.route('**/api/state',route=>{
    if(route.request().method()!=='PUT')return route.abort('failed');
    writes++;
    return route.fulfill({json:{...before,version:before.version+1}});
  });
  assert.equal(await p.evaluate(change),false);
  assert.equal(writes,1);
  assert.equal((await draft(p)).dirty,'1');
  assert.equal(await p.evaluate(()=>!backendOnline&&isDirty()),true);
  assert.deepEqual(await api(),before);
  return p.evaluate(()=>JSON.parse(storage.get(draftCache.key)));
}

async function offlineWrite(p, text) {
  await p.route('**/api/state', route => route.abort('failed'));
  await p.locator('#chapterBody').fill(text);
  await p.waitForFunction(() => !backendOnline && !syncInFlight && isDirty());
}

async function draft(p) {
  return p.evaluate(() => ({
    dirty: storage.get(draftCache.key + ':dirty'),
    body: JSON.parse(storage.get(draftCache.key)).chapters.find(c => c.id === activeChapter).body,
  }));
}

async function reconnectEditor(p) {
  await p.unroute('**/api/state');
  await p.evaluate(() => reconnect());
  await saved(p);
}

async function main() {
  await start();
  const initial = await api();
  initial.chapters[0].body = '原稿';
  initial.chapters.push({id: 'moyu_editor_draft_2', title: '第二章', body: '第二章初稿', status: '草稿'});
  await api(initial);
  browser = await chromium.launch({headless: true});
  const completed = [];
  for (const [name, run] of Object.entries(cases)) {
    const context = await browser.newContext({viewport: {width: 1440, height: 960}});
    try {
      await run(await editor(context), context);
      assert.deepEqual(errors, []);
      completed.push({name, passed: true});
      console.log('通过', name);
    } finally { await context.close() }
  }
  assert.ok(completed.length > 0);
  console.log(JSON.stringify({passed: true, cases: completed}));
}

main().catch(error => {console.error(error); process.exitCode = 1}).finally(async () => {
  if (browser) await browser.close();
  if (app && app.exitCode === null) {
    const closed = once(app, 'exit');
    app.kill('SIGTERM');
    await closed;
  }
  fs.rmSync(tmp, {force: true, recursive: true});
});
