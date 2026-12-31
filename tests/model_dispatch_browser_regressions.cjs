'use strict';

// The application and provider both listen exclusively on this test's loopback ports.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: pause} = require('node:timers/promises');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const {openView} = require('./_studio_ui_helper.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-dispatch-'));
const errors = [];
let app, browser, base, requests = 0;

const model = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
  let raw = '';
  for await (const buf of req) raw += buf;
  const payload = JSON.parse(raw);
  requests++;
  const usage = {prompt_tokens: 11, completion_tokens: 23, total_tokens: requests <= 2 ? 34 : 3};
  const content = (requests === 1 ? '甲' : '乙').repeat(250);
  const chunk = {model: payload.model, choices: [{index: 0, delta: {content}, finish_reason: 'stop'}]};
  res.writeHead(200, {'Content-Type': 'text/event-stream'});
  res.end('data: ' + JSON.stringify(chunk) + '\n\ndata: ' + JSON.stringify({choices: [], usage}) + '\n\ndata: [DONE]\n\n');
});

async function start() {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const portProbe = http.createServer();
  portProbe.listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  base = 'http://127.0.0.1:' + port;
  app = spawn(process.env.MOYU_TEST_PYTHON || 'python3', ['-B', 'server.py'], {
    cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'ignore', 'pipe'],
    env: {PATH: process.env.PATH, HOME: tmp, MOYU_HOST: '127.0.0.1', MOYU_PORT: String(port),
      MOYU_DB: path.join(tmp, 'test.db'), MOYU_CREDENTIALS_DIR: path.join(tmp, 'private'),
      MOYU_BACKUP_DIR: path.join(tmp, 'backups'), MOYU_AI_DAILY_QUOTA: '4',
      MOYU_AI_BASE_URL: 'http://127.0.0.1:' + model.address().port, MOYU_AI_MODEL: 'writer-fixture'},
  });
  let log = '';
  app.stderr.on('data', data => {log = (log + data).slice(-1000)});
  for (let n = 0; n < 150 && app.exitCode === null; n++) {
    if (await fetch(base + '/api/health').then(r => r.ok).catch(() => false)) return;
    await pause(100);
  }
  throw new Error(log);
}

async function api(route, data) {
  const r = await fetch(base + route, {method: data ? 'POST' : 'GET',
    headers: {'Content-Type': 'application/json', 'X-Moyu-Project': 'default-project'},
    body: data ? JSON.stringify(data) : undefined});
  const value = await r.json();
  assert.ok(r.ok, JSON.stringify(value.error));
  return value;
}

async function main() {
  await start();
  await api('/api/ai', {task: 'continue', budgeted_continuation: {target_characters: 500}});
  await api('/api/ai', {task: 'continue'});
  await api('/api/ai/queue', {task: 'continue', manual: true});
  const q = await api('/api/ai/quota');
  assert.deepEqual([requests, q.used_runs, q.reserved_runs, q.used_tokens, q.reported_tokens_lower_bound],
                   [3, 4, 1, 68, 102]);
  browser = await chromium.launch({headless: true, executablePath: process.env.MOYU_CHROME_PATH || undefined});
  const cases = [];
  for (const [width, height] of [[1280, 850], [390, 844]]) {
    const page = await browser.newPage({viewport: {width, height}, isMobile: width < 700, hasTouch: width < 700});
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.waitForFunction(() => backendOnline && confirmedState);
    await openView(page, 'tasks');
    const card = page.locator('#studioTasksQuotaHost #studioQuotaCard');
    const summary = card.locator('.studio-quota-pill').filter({hasText: '今日调用'});
    await summary.waitFor();
    const label = await summary.innerText();
    assert.match(label, /3 次，另预留 1 次.*已确认 68 tok，1 次用量待核对/s);
    assert.doesNotMatch(label, /102 tok/);
    await card.locator('summary').click();
    const detail = await card.locator('.studio-ai-activity-list').innerText();
    assert.match(detail, /用量冲突，待核对/);
    assert.match(detail, /等待发送/);
    assert.doesNotMatch(detail, /✕ 失败/);
    assert.equal(await summary.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1), true);
    assert.deepEqual(errors, []);
    cases.push({name: '用量展示 ' + width + '×' + height, width, label, requests, passed: true});
    await page.close();
  }
  assert.equal(requests, 3);
  assert.equal(cases.length, 2);
  console.log(JSON.stringify({passed: true, cases}));
}

main().catch(error => {console.error(error); process.exitCode = 1}).finally(async () => {
  if (browser) await browser.close();
  if (app && app.exitCode === null) {
    const closed = once(app, 'exit');
    app.kill('SIGTERM');
    await closed;
  }
  await new Promise(resolve => model.close(resolve));
  fs.rmSync(tmp, {recursive: true, force: true});
});
