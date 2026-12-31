'use strict';

// Exercise the actual task-list event binding without starting a browser or a model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../frontend/app.js'), 'utf8');
const start = source.indexOf('function taskStatus(');
const end = source.indexOf('function captureMemories(', start);
assert.ok(start > 0 && end > start);
// renderTaskList reuses a row only while it still belongs to this workspace.
// Exercise the same workspace and pointer guards as the running application.
function section(from, to) {
  const left = source.indexOf(from);
  const right = source.indexOf(to, left);
  assert.ok(left >= 0 && right > left, from);
  return source.slice(left, right);
}
const workspace = section('let workspaceGeneration=', 'function currentNavigation(');
const deferRefresh = section('function authorDeferControlRefresh(', 'const renderHooks=');
const original = {id: 'job1', ai_run_id: 'run1', status: 'canceled', task: 'continue',
  result: {billing_state: 'not_dispatched'}};

function page() {
  const pending = [], notices = [], refreshes = [];
  const list = {
    querySelector(selector) {
      assert.equal(selector, ':scope > [data-queue-error]');
      return null;
    },
    set innerHTML(html) {
      this.firstChild = {};
      this.buttons = [...html.matchAll(/data-task-retry="([^"]+)"([^>]*)>/g)]
        .map(([, id, attributes]) => ({dataset: {taskRetry: id}, disabled: attributes.includes('disabled')}));
    },
    querySelectorAll(selector) {return selector === '[data-task-retry]' ? this.buttons : []},
  };
  const context = vm.createContext({
    requestedProject: 'book-a', state: {branch_id: 'main'}, view: 'tasks', API_BASE: '/api',
    taskQueue: {jobs: () => [original], schedule: delay => refreshes.push(delay)}, candidateStore: new Map(), document: {querySelector: () => list},
    isWritingCandidate: () => true, chapter: () => null, esc: String, safeId: String,
    toast: message => notices.push(message),
    durableOperation(url, method, body, guard, committed) {
      return new Promise((resolve, reject) => {
        pending.push({url, method, body, committed, resolve, reject});
      });
    },
  });
  vm.runInContext(workspace, context);
  vm.runInContext('let authorControlPress = null;\n' + deferRefresh, context);
  vm.runInContext(source.slice(start, end), context);
  context.renderTaskList();
  return {context, pending, notices, refreshes, buttons: () => list.buttons};
}

const tests = {
  async '同一任务连点和列表重绘都只提交一次'() {
    const p = page();
    const first = p.buttons()[0];
    const sending = first.onclick();
    assert.equal(first.disabled, true);
    await first.onclick();
    p.context.renderTaskList();
    const redrawn = p.buttons()[0];
    assert.equal(redrawn.disabled, true);
    p.context.renderTaskList();
    assert.equal(p.buttons()[0], redrawn);
    await redrawn.onclick();
    assert.equal(p.pending.length, 1);
    const [request] = p.pending;
    assert.equal(request.url, '/api/ai/jobs/job1/retry');
    assert.equal(request.method, 'POST');
    assert.equal(request.body.mode, 'original');
    request.resolve({id: 'child', status: 'queued'});
    await sending;
    assert.deepEqual(p.refreshes, [0]);
    assert.deepEqual(p.notices, ['重试已进入任务列表']);
  },
  async '收到保存回执后刷新失败仍提示核对已保存的任务'() {
    const p = page();
    const sending = p.buttons()[0].onclick();
    p.pending[0].committed({id: 'child'});
    p.pending[0].reject(new Error('读取失败'));
    await sending;
    assert.match(p.notices[0], /已有重试记录/);
    assert.equal(p.buttons()[0].disabled, false);
    const retry = p.buttons()[0].onclick();
    p.pending[1].resolve({id: 'child', idempotent: true, status: 'running'});
    await retry;
    assert.match(p.notices[1], /生成中.*未重复发送/);
  },
  async '切书或切换版本后不显示上一份稿的重试提示'() {
    for (const change of [p => {p.context.requestedProject = 'book-b'},
        p => {p.context.state.branch_id = 'other'}]) {
      const p = page();
      const a = p.buttons()[0].onclick();
      change(p);
      p.context.renderTaskList();
      const b = p.buttons()[0].onclick();
      assert.equal(p.pending.length, 2);
      p.pending[0].reject(new Error('上一份稿'));
      await a;
      assert.equal(p.notices.length, 0);
      assert.equal(p.refreshes.length, 0);
      p.pending[1].reject(new Error('当前请求未确认'));
      await b;
      assert.match(p.notices[0], /当前请求未确认/);
      assert.equal(p.buttons()[0].disabled, false);
    }
  },
  async '只允许从最新失败条目继续重试且费用不明时隐藏入口'() {
    const p = page();
    const child = {...original, id: 'job2', ai_run_id: 'run2', retry_of: original.ai_run_id};
    p.context.taskQueue.jobs = () => [child, original];
    p.context.renderTaskList();
    assert.deepEqual(p.buttons().map(b => b.dataset.taskRetry), ['job2']);
    child.result = {billing_state: 'unknown'};
    p.context.renderTaskList();
    assert.equal(p.buttons().length, 0);
  },
};

(async () => {
  const cases = [];
  for (const [name, run] of Object.entries(tests)) {
    await run();
    cases.push({name, passed: true});
  }
  console.log(JSON.stringify({passed: true, cases}));
})().catch(error => {console.error(error); process.exitCode = 1});
