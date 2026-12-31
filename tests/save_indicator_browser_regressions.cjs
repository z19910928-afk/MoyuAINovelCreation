'use strict';

// 临时书库下实际中断一次存稿，再让同一章产生冲突。测试只读写本机合成数据。
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const {enterDefaultProject} = require('./_studio_ui_helper.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-save-indicator-'));
const env = {
  PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, MOYU_HOST: '127.0.0.1', MOYU_PORT: '0',
  MOYU_DB: path.join(tmp, 'book.sqlite3'), MOYU_CREDENTIALS_DIR: path.join(tmp, 'creds'),
  MOYU_BACKUP_DIR: path.join(tmp, 'backups'), MOYU_AI_BASE_URL: 'http://127.0.0.1:1/v1',
};
const backend = spawn(process.env.MOYU_TEST_PYTHON || 'python3', ['-B', '-u', '-c', `
from backend import server as service, moyu_studio_ext
moyu_studio_ext.install(service)
service.init_db()
server = service.ThreadingHTTPServer(("127.0.0.1", 0), service.Handler)
service.PORT = server.server_address[1]
print(service.PORT, flush=True)
server.serve_forever()
`], {cwd: path.resolve(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe']});
let browser, log = '';
backend.stderr.on('data', chunk => {log = (log + chunk).slice(-2000)});

const sizes = [[320, 568], [390, 844], [768, 1024], [769, 600], [820, 600],
  [844, 390], [900, 600], [981, 650], [1024, 680], [1440, 900]];

async function inspectBar(page, status) {
  await page.locator('#saveState[data-status="' + status + '"]').waitFor();
  const samples = [];
  for (const [width, height] of sizes) {
    await page.setViewportSize({width, height});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const sample = await page.evaluate(() => {
      const bar = document.querySelector('.topbar'), state = document.querySelector('#saveState');
      const blocked = [...bar.querySelectorAll('button')].filter(el => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return false;
        return r.left < -1 || r.right > innerWidth + 1 || r.bottom > bar.getBoundingClientRect().bottom + 1 ||
          !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }).map(el => el.id || el.textContent.trim());
      return {width: innerWidth, status: state.dataset.status, text: state.textContent, blocked,
        clipped: state.scrollWidth > state.clientWidth + 1 || state.scrollHeight > state.clientHeight + 1,
        statusWidth: state.clientWidth, barHeight: bar.offsetHeight};
    });
    assert.equal(sample.status, status);
    assert.match(sample.text, {saved: /已保存到本机/, conflict: /有冲突/, error: /连接中断/}[status]);
    assert.ok(!sample.clipped && sample.statusWidth > 0 && !sample.blocked.length, JSON.stringify(sample));
    samples.push(sample);
  }
  return {name: '保存状态 ' + status, passed: true, samples};
}

async function main() {
  const [port] = await Promise.race([once(createInterface({input: backend.stdout}), 'line'),
    once(backend, 'exit').then(() => {throw new Error(log || '本机服务启动失败')})]);
  const base = 'http://127.0.0.1:' + Number(port);
  async function book(data) {
    const res = await fetch(base + '/api/state', {method: data ? 'PUT' : 'GET',
      headers: {'X-Moyu-Project': 'default-project', 'Content-Type': 'application/json'},
      body: JSON.stringify(data)});
    const row = await res.json();
    assert.ok(res.ok, JSON.stringify(row));
    return row;
  }
  const seed = await book();
  seed.project.title = '海岬灯塔与潮汐调查笔记'.repeat(3);
  seed.chapters[0].body = '海面起雾。';
  await book(seed);
  browser = await chromium.launch({headless: true, env, executablePath: process.env.MOYU_CHROME_PATH || undefined});
  const page = await browser.newPage({viewport: {width: 820, height: 600}, locale: 'zh-CN'});
  page.setDefaultTimeout(8500);
  const errors = [], cases = [];
  page.on('pageerror', err => errors.push(err.message));
  let offline = false;
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort();
    if (offline && req.method() === 'PUT' && url.pathname === '/api/state') return route.abort('connectionfailed');
    return route.continue();
  });
  await page.goto(base);
  await page.locator('#projectList [data-project-open]').first().waitFor();
  await enterDefaultProject(page);
  const body = page.locator('#chapterBody');
  await body.waitFor();
  cases.push(await inspectBar(page, 'saved'));

  for (const [width, height] of [[320, 568], [844, 390]]) {
    await page.setViewportSize({width, height});
    await page.locator('#topModulesBtn').click();
    await page.locator('[data-top-project-profile]').click({trial: true});
    await page.keyboard.press('Escape');
    if (width === 320) {
      await page.locator('[data-right-pane-reopen]').click();
      await page.locator('#agentChat [data-right-pane-collapse]').click();
      await body.click();
    }
  }
  cases.push({name: '窄屏关闭助手与横屏打开菜单末项', passed: true});
  offline = true;
  await body.fill('雾散了，灯塔亮了。');
  cases.push(await inspectBar(page, 'error'));
  assert.equal((await book()).chapters[0].body, '海面起雾。');
  offline = false;
  await page.setViewportSize({width: 820, height: 600});
  await page.locator('#saveState').click();
  await page.locator('#saveState[data-status="saved"]').waitFor();
  const remote = await book();
  assert.equal(remote.chapters[0].body, '雾散了，灯塔亮了。');
  cases.push({name: '点击断连提示，恢复存稿并读回', passed: true});

  remote.chapters[0].body = '另一页写下的文字。';
  await book(remote);
  await body.fill('本页写下的文字。');
  const dialog = page.locator('[data-merge-dialog]');
  await dialog.locator('[data-close]').click();
  cases.push(await inspectBar(page, 'conflict'));
  await page.setViewportSize({width: 390, height: 844});
  await page.locator('#saveState').click();
  await dialog.locator('[data-merge]').click();
  await page.locator('#saveState[data-status="saved"]').waitFor();
  assert.equal((await book()).chapters[0].body, '本页写下的文字。');
  cases.push({name: '冲突提示可重新打开，合并后读回正文', passed: true});
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({passed: true, cases}));
}

main().catch(error => {console.error(error); process.exitCode = 1}).finally(async () => {
  if (browser) await browser.close();
  if (backend.exitCode === null && backend.signalCode === null) {
    const closed = once(backend, 'exit');
    backend.kill('SIGTERM');
    await closed;
  }
  fs.rmSync(tmp, {recursive: true, force: true});
});
