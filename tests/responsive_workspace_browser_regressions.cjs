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
const {enterDefaultProject} = require('./_studio_ui_helper.cjs');

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-layout-'));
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

// A visible element can still be clipped by a parent or covered by a sticky toolbar.
async function reachable(p, selector) {
  const target = p.locator(selector);
  await target.click({trial: true});
  const rect = await target.evaluate(el => {
    const {x, y, width, height, right, bottom} = el.getBoundingClientRect();
    const at = fraction => el.contains(document.elementFromPoint(x + width * fraction, y + height / 2));
    return {x, right, bottom, width, hit: at(0.12) && at(0.5) && at(0.88),
      inside: x >= -1 && right <= innerWidth + 1 && y >= -1 && bottom <= innerHeight + 1};
  });
  assert.ok(rect.inside && rect.hit, selector + ' ' + JSON.stringify(rect));
}

async function verifyLayout(p, viewport) {
  const {width} = viewport;
  const info = await p.evaluate(() => {
    const rect = sel => document.querySelector(sel).getBoundingClientRect();
    const library = rect('.workbench-library'), body = rect('#chapterBody');
    const overflow = ['html', '.desktop-workbench', '.workbench-library', '.workbench-manuscript']
      .filter(sel => {
        const node = document.querySelector(sel);
        return node.scrollWidth > node.clientWidth + 1;
      });
    return {overflow, editorWidth: Math.round(body.width),
      stacked: library.bottom <= body.top, assistant: rect('#agentChat').width > 0};
  });
  assert.deepEqual(info.overflow, []);
  assert.equal(info.stacked, width < 700);
  assert.equal(info.assistant, width >= 1040);
  assert.ok(info.editorWidth >= (width < 700 ? width - 48 : 460), JSON.stringify(info));
  if (process.env.MOYU_LAYOUT_SCREENSHOTS) {
    await p.screenshot({path: path.join(process.env.MOYU_LAYOUT_SCREENSHOTS, 'workspace-' + width + '.png')});
  }
  for (const [btn, menu] of [['#topModulesBtn', '#topModulesMenu'], ['#topExportMenuBtn', '#topExportMenu']]) {
    await p.locator(btn).click();
    await reachable(p, menu + ' button:first-of-type >> nth=0');
    await reachable(p, menu + ' button:last-of-type >> nth=-1');
    await p.keyboard.press('Escape');
    await p.locator(menu).waitFor({state: 'hidden'});
  }
  await reachable(p, '.workbench-library [data-action="newChapter"]');
  await p.locator('#workbenchCharactersTab').click();
  await p.locator('#workbenchChaptersTab').click();
  // On a one-line title, the center used to be covered by invisible ordering buttons.
  await p.locator('.chapter-select.active').click();
  await reachable(p, '#workbenchFilter');
  await p.locator('#workbenchFilter').fill('潮声');
  const second = '.chapter-select[data-chapter="layout_ch2"]';
  await reachable(p, second);
  await p.locator(second).click();
  await p.waitForFunction(() => activeChapter === 'layout_ch2');
  await reachable(p, '#chapterTitle');
  await reachable(p, '#aiGenerate');
  const text = '潮声穿过堤岸。' + width;
  await p.locator('#chapterBody').fill(text);
  await saved(p);
  assert.equal((await api()).chapters.find(c => c.id === 'layout_ch2').body, text);
  await p.locator('.studio-toolbar-more > summary').click();
  await reachable(p, '.studio-toolbar-more-panel button:last-child');
  await p.locator('.studio-toolbar-more > summary').click();
  if (!info.assistant) await p.locator('[data-right-pane-reopen]').click();
  await reachable(p, '#agentChatInput');
  if (width >= 700) assert.ok((await p.locator('#chapterBody').boundingBox()).width > 330);
  await p.locator('#agentChat [data-right-pane-tab="results"]').click();
  await reachable(p, '#workbenchResults [data-workbench-results-close]');
  await p.locator('#workbenchResults [data-right-pane-collapse]').click();
  await p.locator('#workbenchResults').waitFor({state: 'hidden'});
  await p.locator('#chapterBody').click();
  assert.equal(await p.locator('#chapterBody').inputValue(), text);
  await p.locator('#topBackHubBtn').click();
  await p.locator('#projectList [data-project-open]').first().waitFor();
  assert.deepEqual(errors, []);
  return {name: '工作台布局 ' + width + '×' + viewport.height, viewport, ...info, passed: true};
}

async function main() {
  await start();
  const initial = await api();
  initial.chapters[0].body = '早潮沿着石阶涌上来。';
  initial.chapters.push({id: 'layout_ch2', title: '第二章 潮声' + '回荡在无人灯塔'.repeat(8),
    body: '灯塔下，钟响了三声。', status: '草稿'});
  await api(initial);
  browser = await chromium.launch({headless: true, executablePath: process.env.MOYU_CHROME_PATH || undefined});
  const cases = [];
  for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1100, 760]]) {
    const viewport = {width, height};
    const context = await browser.newContext({viewport, isMobile: width < 700, hasTouch: width < 1040});
    try {
      const p = await context.newPage();
      p.on('pageerror', error => errors.push(error.message));
      p.setDefaultTimeout(10000);
      await p.goto(base);
      await saved(p);
      await enterDefaultProject(p);
      await p.locator('#chapterBody').waitFor();
      cases.push(await verifyLayout(p, viewport));
    } finally {
      await context.close();
    }
  }
  assert.equal(cases.length, 4);
  console.log(JSON.stringify({passed: true, cases}));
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
