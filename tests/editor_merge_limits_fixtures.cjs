'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const Sync = require(path.join(root, 'frontend/editor-sync.js'));
const source = fs.readFileSync(path.join(root, 'frontend/app.js'), 'utf8');
const chars = value => Array.from(value).length;

function take(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from + 1);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

const appCode = new vm.Script([
  take('const CHAPTER_PLAN_FIELDS=', 'let requestedProject='),
  take('function normalizeAliases(', 'const draftWriter='),
  take('function cacheKey(', 'const starter='),
  take('function openDraftCache(', 'function showDesktopRecovery('),
  take('function receiveState(', '// 定时重连、恢复联网'),
  take('function chapterTagFits(', 'function save(){'),
  take('function esc(s=', 'function safeId('),
  take('function safeId(', 'function localSearchResults('),
  take('const mergeManualDrafts=new WeakMap();', '// 账本回执返回的是服务已接受的值'),
].join('\n'));

function dialogDocument() {
  let box = null;
  const control = () => ({
    value: '', defaultValue: '', disabled: false, hidden: false, textContent: '', tabIndex: 0,
    focus() {}, setAttribute() {}, removeAttribute() {}, matches() { return false; },
    closest() { return null; }, getClientRects() { return []; },
    classList: {toggle() {}, remove() {}},
  });
  const createDialog = () => {
    const handlers = {}, buttons = {}, notice = control(), heading = control();
    const wrap = {
      dataset: {}, open: false, isConnected: true,
      setAttribute() {}, addEventListener(type, fn) { handlers[type] = fn; },
      fire(type, event = {}) { handlers[type]?.({preventDefault() {}, stopPropagation() {}, ...event}); },
      showModal() { this.open = true; }, close() { this.open = false; },
      remove() { this.isConnected = false; box = null; },
      querySelector(selector) {
        if (selector === '[data-merge-notice]') return notice;
        if (selector === '#mergeHeading') return heading;
        const key = {'[data-merge]': 'merge', '[data-close]': 'close', '[data-backup]': 'backup',
          '[data-merge-discard]': 'discard'}[selector];
        return key ? buttons[key] ??= control() : null;
      },
      querySelectorAll(selector) { return selector === '[data-conflict-index]' ? this.rows : []; },
    };
    Object.defineProperty(wrap, 'innerHTML', {set(html) {
      const count = [...html.matchAll(/data-conflict-index="(\d+)"/g)].length;
      wrap.rows = Array.from({length: count}, () => {
        const input = control(), choice = control();
        choice.value = 'local'; choice.onchange = () => {};
        return {input, choice, querySelector: selector => selector === 'select' ? choice : input};
      });
    }});
    return wrap;
  };
  return {
    activeElement: null,
    createElement(tag) { assert.equal(tag, 'dialog'); return createDialog(); },
    body: {append(wrap) { box = wrap; wrap.isConnected = true; }},
    querySelector(selector) { return selector === '[data-merge-dialog]' ? box : null; },
    querySelectorAll() { return []; },
  };
}

function app(mem = new Map(), dialog = false) {
  let sequence = 0;
  const session = new Map();
  const storage = {
    get: key => mem.get(key) ?? null,
    set: (key, value) => {mem.set(key, String(value)); return true;},
    remove: key => mem.delete(key),
  };
  const sessionStorage = {
    getItem: key => session.get(key) ?? null,
    setItem: (key, value) => session.set(key, String(value)),
    removeItem: key => session.delete(key),
  };
  const document = dialog ? dialogDocument() : {
    activeElement: null, querySelector: () => null, querySelectorAll: () => [],
    createElement() { throw Error('不应打开对话框'); }, body: {append() {}},
  };
  const sandbox = {
    MoyuSync: Sync, KEY: 'demo', DIRTY_KEY: 'dirty', CURRENT_PROJECT_KEY: 'current',
    requestedProject: 'demo', draftWriter: 'writer', state: null, confirmedState: null,
    draftCache: null, draftTimer: null, draftHasContent: false, mergePending: null,
    saveError: '', backendOnline: true, syncInFlight: false, independentWrite: false,
    syncPromise: null, syncTimer: null, storage, sessionStorage,
    localStorage: {length: 0, key: () => null},
    starter: {project: {id: 'demo', title: '占位', summary: '', genre: '', goal: 50000, book_status: 'writing'}, chapters: []},
    windowDrafts: {markWriter: () => true, liveWriter: () => false},
    crypto: {randomUUID: () => `id-${++sequence}`}, readWindowValue: () => null,
    currentWorkspace: () => ({owner: 'demo', branch: 'main'}), isCurrentWorkspace: () => true,
    currentNavigation: () => () => true, composingEditorBinding: () => dialog ? null : true,
    chapter: () => sandbox.state?.chapters?.[0] ?? null,
    syncReferenceScope() {}, refreshChapterReviewPill() {}, refreshEditorCounts() {},
    setEditorInputValue() {}, saveIndicator() {}, updateCandidateRevisionControls() {},
    renderAfterStateRead() {}, toast() {}, downloadText() {}, exportFilename: () => 'draft.json',
    setTimeout: () => 0, clearTimeout() {}, AbortController, document, saved: 0,
    syncBackend: async () => {sandbox.saved++; return true;},
  };
  vm.createContext(sandbox);
  appCode.runInContext(sandbox);
  return sandbox;
}

function book() {
  return {
    project: {id: 'demo', title: '示例', summary: '', genre: '', goal: 50000, book_status: 'writing'},
    branch_id: 'main', version: 3, head_revision: 'h3',
    chapters: ['c1', 'c2'].map((id, index) => ({id, title: `第${index + 1}章`, body: '原始正文', status: '草稿', updated: 1})),
    records: [{id: 'r', type: '人物', name: '角色', description: ''}],
    memory: [], plot: {setup: [], develop: [], payoff: []},
  };
}

const holder = (value, field) => field === 'summary' ? value.project : value.records[0];
const limits = [['summary', 50000, 'project/summary'], ['description', 20000, 'records/r/description']];

test('自动合并守住两处限额，表情边界合法且正文不受限', () => {
  for (const [field, limit, target] of limits) {
    const base = book();
    holder(base, field)[field] = '中'.repeat(limit - 2);
    const left = Sync.copy(base), right = Sync.copy(base);
    holder(left, field)[field] = '😀' + holder(base, field)[field];
    holder(right, field)[field] = holder(base, field)[field] + '😀';
    for (const [local, remote] of [[left, right], [right, left]]) {
      const merged = Sync.merge(base, local, remote);
      assert.equal(merged.conflicts.length, 0);
      assert.equal(chars(holder(merged.value, field)[field]), limit);
      assert.equal(holder(merged.value, field)[field], '😀' + holder(base, field)[field] + '😀');
    }
    const near = book();
    holder(near, field)[field] = '中'.repeat(limit - 1);
    const a = Sync.copy(near), b = Sync.copy(near);
    holder(a, field)[field] = '😀' + holder(near, field)[field];
    holder(b, field)[field] = holder(near, field)[field] + '😀';
    for (const [local, remote] of [[a, b], [b, a]]) {
      const merged = Sync.merge(near, local, remote);
      assert.deepEqual(merged.conflicts.map(item => item.path), [target]);
      assert.equal(holder(merged.value, field)[field], holder(local, field)[field]);
    }
  }
  const base = book();
  base.chapters[0].body = '甲'.repeat(50000);
  const left = Sync.copy(base), right = Sync.copy(base);
  left.chapters[0].body = '前' + left.chapters[0].body;
  right.chapters[0].body += '后';
  const merged = Sync.merge(base, left, right);
  assert.equal(merged.conflicts.length, 0);
  assert.equal(chars(merged.value.chapters[0].body), 50002);
});

test('自动合并超限转为冲突，重开后仍保住相邻章节待存句', () => {
  for (const [field, limit, target] of limits) {
    const base = book(), local = Sync.copy(base), remote = Sync.copy(base);
    holder(base, field)[field] = '中'.repeat(limit - 1);
    holder(local, field)[field] = '前' + holder(base, field)[field];
    holder(remote, field)[field] = holder(base, field)[field] + '后';
    const extra = '第二章离线新增的一句。';
    local.chapters[1].body += extra;
    remote.version = 4;
    remote.head_revision = 'h4';
    const mem = new Map(), first = app(mem);
    first.state = first.normalizeState(local);
    first.confirmedState = first.normalizeState(base);
    first.draftHasContent = true;
    first.draftCache = first.openDraftCache('main');
    assert.ok(first.cacheDraft());
    const key = first.draftCache.key;
    const result = first.receiveState(first.normalizeState(remote), first.confirmedState);
    assert.deepEqual(result.conflicts.map(item => item.path), [target]);
    assert.equal(chars(holder(first.state, field)[field]), limit);
    assert.equal(first.state.chapters[1].body.endsWith(extra), true);
    assert.equal(JSON.parse(mem.get(key)).chapters[1].body.endsWith(extra), true);
    assert.equal(mem.get(key + ':dirty'), '1');
    const reopened = app(mem);
    reopened.state = reopened.load('main');
    reopened.confirmedState = reopened.loadConfirmed();
    assert.equal(reopened.state.chapters[1]?.body.endsWith(extra) ?? false, true);
    assert.equal(holder(reopened.state, field)[field], holder(local, field)[field]);
  }
});

function manual(mem, {noBase = false, body = '原始正文'} = {}) {
  const sandbox = app(mem, true), base = book(), local = Sync.copy(base), remote = Sync.copy(base);
  local.project.title = '本机题';
  local.chapters[1].body = body;
  remote.project.title = '远端题';
  remote.version = 4;
  sandbox.state = sandbox.normalizeState(local);
  sandbox.confirmedState = sandbox.normalizeState(base);
  sandbox.draftHasContent = true;
  sandbox.draftCache = sandbox.openDraftCache('main');
  assert.ok(sandbox.cacheDraft());
  const key = sandbox.draftCache.key, saved = mem.get(key);
  if (noBase) sandbox.state.project.title = '甲'.repeat(200) + '😀';
  const conflict = noBase
    ? {path: '作品草稿', local: sandbox.state, remote: sandbox.normalizeState(remote)}
    : {path: 'project/title', base: base.project.title, local: sandbox.state.project.title, remote: remote.project.title};
  sandbox.mergePending = {base: noBase ? null : sandbox.normalizeState(base), remote: sandbox.normalizeState(remote), conflicts: [conflict]};
  sandbox.showMergeConflict();
  return {sandbox, mem, key, saved, box: sandbox.document.querySelector('[data-merge-dialog]')};
}

test('手动整理接受 200 字表情作品名，不拦截合法长篇正文', async () => {
  const body = '甲'.repeat(60000), {sandbox, mem, key, box} = manual(new Map(), {body});
  const row = box.rows[0];
  row.choice.value = 'manual';
  row.input.value = '😀'.repeat(200);
  await box.querySelector('[data-merge]').onclick();
  assert.equal(box.open, false);
  assert.equal(chars(sandbox.state.project.title), 200);
  assert.equal(sandbox.state.chapters[1].body, body);
  assert.equal(JSON.parse(mem.get(key)).chapters[1].body, body);
  assert.equal(sandbox.saved, 1);
});

test('手动整理超限时保持原稿、缓存与对话框不变', async () => {
  const extra = '第二章待存新句。', {sandbox, mem, key, saved, box} = manual(new Map(), {body: '原始正文' + extra});
  const before = Sync.copy(sandbox.state);
  const row = box.rows[0];
  row.choice.value = 'manual';
  row.input.value = '甲'.repeat(200) + '😀';
  await box.querySelector('[data-merge]').onclick();
  assert.equal(box.open, true);
  assert.ok(Sync.sameDraft(sandbox.state, before));
  assert.ok(mem.get(key) === saved);
  assert.equal(sandbox.saved, 0);
  assert.ok(box.querySelector('[data-merge-notice]').textContent.length > 0);
});

test('无共同基线的整稿确认也拦截超限，不覆盖原缓存', async () => {
  const {sandbox, mem, key, saved, box} = manual(new Map(), {noBase: true});
  const before = Sync.copy(sandbox.state);
  await box.querySelector('[data-merge]').onclick();
  assert.equal(box.open, true);
  assert.ok(Sync.sameDraft(sandbox.state, before));
  assert.ok(mem.get(key) === saved);
  assert.equal(sandbox.saved, 0);
});
const planLimits = {
  chapter_goal: 5000,
  scene_plan: 20000,
  pov: 500,
  foreshadowing_op: 10000,
  hook: 5000,
  recap: 20000,
  next_brief: 20000,
};

function manualChapter(mem, field, {base = '原', local = '本', remote = '远', neighbor = '邻章待存新句。'} = {}) {
  const sandbox = app(mem, true), before = book(), left = Sync.copy(before), right = Sync.copy(before);
  before.chapters[0][field] = base;
  left.chapters[0][field] = local;
  right.chapters[0][field] = remote;
  left.chapters[1].body += neighbor;
  right.version = 4;
  right.head_revision = 'h4';
  sandbox.state = sandbox.normalizeState(left);
  sandbox.confirmedState = sandbox.normalizeState(before);
  sandbox.draftHasContent = true;
  sandbox.draftCache = sandbox.openDraftCache('main');
  assert.ok(sandbox.cacheDraft());
  const result = sandbox.receiveState(sandbox.normalizeState(right), sandbox.confirmedState);
  assert.deepEqual(result.conflicts.map(item => item.path), [`chapters/c1/${field}`]);
  sandbox.showMergeConflict();
  const box = sandbox.document.querySelector('[data-merge-dialog]');
  assert.equal(box.rows.length, 1);
  const key = sandbox.draftCache.key;
  return {sandbox, mem, key, saved: mem.get(key), box};
}

function manualPlanAll(mem) {
  const sandbox = app(mem, true), base = book(), local = Sync.copy(base), remote = Sync.copy(base);
  for (const field of Object.keys(planLimits)) {
    base.chapters[0][field] = '原';
    local.chapters[0][field] = '本';
    remote.chapters[0][field] = '远';
  }
  local.chapters[1].body += '邻章待存新句。';
  remote.version = 4;
  remote.head_revision = 'h4';
  sandbox.state = sandbox.normalizeState(local);
  sandbox.confirmedState = sandbox.normalizeState(base);
  sandbox.draftHasContent = true;
  sandbox.draftCache = sandbox.openDraftCache('main');
  assert.ok(sandbox.cacheDraft());
  const result = sandbox.receiveState(sandbox.normalizeState(remote), sandbox.confirmedState);
  assert.deepEqual(result.conflicts.map(item => item.path.split('/')[2]).sort(), Object.keys(planLimits).sort());
  sandbox.showMergeConflict();
  const box = sandbox.document.querySelector('[data-merge-dialog]');
  assert.equal(box.rows.length, 7);
  const rows = new Map(box.rows.map((row, index) => [
    sandbox.mergePending.conflicts[index].path.split('/')[2], row,
  ]));
  const key = sandbox.draftCache.key;
  return {sandbox, mem, key, saved: mem.get(key), box, rows};
}

test('自动合并三栏计划字段双向守住 20000 字准确上限', () => {
  for (const field of ['scene_plan', 'recap', 'next_brief']) {
    const limit = 20000, base = book();
    base.chapters[0][field] = '中'.repeat(limit - 2);
    const left = Sync.copy(base), right = Sync.copy(base);
    left.chapters[0][field] = '😀' + base.chapters[0][field];
    right.chapters[0][field] = base.chapters[0][field] + '😀';
    for (const [local, remote] of [[left, right], [right, left]]) {
      const merged = Sync.merge(base, local, remote);
      assert.equal(merged.conflicts.length, 0);
      assert.equal(chars(merged.value.chapters[0][field]), limit);
      assert.equal(merged.value.chapters[0][field], '😀' + base.chapters[0][field] + '😀');
    }
    const near = book();
    near.chapters[0][field] = '中'.repeat(limit - 1);
    const a = Sync.copy(near), b = Sync.copy(near);
    a.chapters[0][field] = '甲' + near.chapters[0][field];
    b.chapters[0][field] = near.chapters[0][field] + '乙';
    for (const [local, remote] of [[a, b], [b, a]]) {
      assert.equal(chars(local.chapters[0][field]), limit);
      assert.equal(chars(remote.chapters[0][field]), limit);
      const merged = Sync.merge(near, local, remote);
      assert.deepEqual(merged.conflicts.map(item => item.path), [`chapters/c1/${field}`]);
      assert.equal(merged.value.chapters[0][field], local.chapters[0][field]);
      assert.equal(merged.conflicts[0].base, near.chapters[0][field]);
      assert.equal(merged.conflicts[0].local, local.chapters[0][field]);
      assert.equal(merged.conflicts[0].remote, remote.chapters[0][field]);
    }
  }
});

test('自动合并计划字段超限转冲突时保住双方与相邻章节', () => {
  for (const field of ['scene_plan', 'recap', 'next_brief']) {
    const base = book(), local = Sync.copy(base), remote = Sync.copy(base);
    const limit = 20000, extra = '第二章离线新增的一句。';
    base.chapters[0][field] = '中'.repeat(limit - 1);
    local.chapters[0][field] = '前' + base.chapters[0][field];
    remote.chapters[0][field] = base.chapters[0][field] + '后';
    local.chapters[1].body += extra;
    remote.version = 4;
    remote.head_revision = 'h4';
    const mem = new Map(), first = app(mem);
    first.state = first.normalizeState(local);
    first.confirmedState = first.normalizeState(base);
    first.draftHasContent = true;
    first.draftCache = first.openDraftCache('main');
    assert.ok(first.cacheDraft());
    const key = first.draftCache.key;
    const result = first.receiveState(first.normalizeState(remote), first.confirmedState);
    assert.deepEqual(result.conflicts.map(item => item.path), [`chapters/c1/${field}`]);
    assert.equal(result.conflicts[0].local, local.chapters[0][field]);
    assert.equal(result.conflicts[0].remote, remote.chapters[0][field]);
    assert.equal(first.state.chapters[0][field], local.chapters[0][field]);
    assert.equal(first.state.chapters[1].body.endsWith(extra), true);
    assert.equal(JSON.parse(mem.get(key)).chapters[1].body.endsWith(extra), true);
    assert.equal(mem.get(key + ':dirty'), '1');
    const reopened = app(mem);
    reopened.state = reopened.load('main');
    reopened.confirmedState = reopened.loadConfirmed();
    assert.equal(reopened.state.chapters[1]?.body.endsWith(extra) ?? false, true);
    assert.equal(reopened.state.chapters[0][field], local.chapters[0][field]);
  }
});

test('手动合并七个计划字段逐栏守限，超 1 字保留输入并可缩短重试', async () => {
  const {sandbox, mem, key, saved, box, rows} = manualPlanAll(new Map());
  const before = Sync.copy(sandbox.state);
  for (const [field, limit] of Object.entries(planLimits)) {
    const row = rows.get(field), tooLong = '😀'.repeat(limit + 1);
    row.choice.value = 'manual';
    row.input.value = tooLong;
    await box.querySelector('[data-merge]').onclick();
    assert.equal(box.open, true);
    assert.ok(Sync.sameDraft(sandbox.state, before));
    assert.ok(mem.get(key) === saved);
    assert.equal(sandbox.saved, 0);
    assert.equal(row.input.value, tooLong);
    const notice = box.querySelector('[data-merge-notice]').textContent;
    assert.match(notice, new RegExp(`第 1 章.*${field}.*${limit}`));
    assert.match(notice, /输入仍在窗口内/);
    row.input.value = '😀'.repeat(limit);
  }
  await box.querySelector('[data-merge]').onclick();
  assert.equal(box.open, false);
  for (const [field, limit] of Object.entries(planLimits)) {
    assert.equal(chars(sandbox.state.chapters[0][field]), limit);
    assert.equal(sandbox.state.chapters[0][field], '😀'.repeat(limit));
  }
  assert.equal(sandbox.state.chapters[1].body.endsWith('邻章待存新句。'), true);
  assert.equal(JSON.parse(mem.get(key)).chapters[1].body.endsWith('邻章待存新句。'), true);
  assert.equal(sandbox.saved, 1);
});

test('手动合并章名与正文超限先提示并保留输入，缩短后可保存且离线恢复不减弱', async () => {
  for (const [field, limit, pattern] of [
    ['title', 500, /第 1 章标题超过 500 字/],
    ['body', 2000000, /第 1 章正文超过 200 万字/],
  ]) {
    const {sandbox, mem, key, saved, box} = manualChapter(new Map(), field);
    const before = Sync.copy(sandbox.state);
    const row = box.rows[0];
    const tooLong = field === 'title' ? '😀'.repeat(limit + 1) : '文'.repeat(limit + 1);
    row.choice.value = 'manual';
    row.input.value = tooLong;
    await box.querySelector('[data-merge]').onclick();
    assert.equal(box.open, true);
    assert.ok(Sync.sameDraft(sandbox.state, before));
    assert.ok(mem.get(key) === saved);
    assert.equal(sandbox.saved, 0);
    assert.equal(row.input.value, tooLong);
    assert.match(box.querySelector('[data-merge-notice]').textContent, pattern);
    const over = Sync.copy(sandbox.state);
    over.chapters[0][field] = tooLong;
    assert.ok(sandbox.normalizeManuscript(over, true));
    assert.equal(sandbox.normalizeState(over), null);
    const exact = field === 'title' ? '😀'.repeat(limit) : '文'.repeat(limit);
    row.input.value = exact;
    await box.querySelector('[data-merge]').onclick();
    assert.equal(box.open, false);
    assert.equal(sandbox.state.chapters[0][field], exact);
    assert.equal(sandbox.state.chapters[1].body.endsWith('邻章待存新句。'), true);
    assert.equal(JSON.parse(mem.get(key)).chapters[1].body.endsWith('邻章待存新句。'), true);
    assert.equal(sandbox.saved, 1);
  }
});

test('无共同基线时整稿确认也拦截计划字段超限，保留输入并可改用合法远端', async () => {
  const mem = new Map(), sandbox = app(mem, true), base = book(), local = Sync.copy(base), remote = Sync.copy(base);
  local.chapters[0].scene_plan = '本机计划';
  local.chapters[1].body += '邻章待存。';
  remote.chapters[0].scene_plan = '远端计划';
  remote.chapters[1].body = local.chapters[1].body;
  remote.version = 4;
  remote.head_revision = 'h4';
  sandbox.state = sandbox.normalizeState(local);
  sandbox.confirmedState = sandbox.normalizeState(base);
  sandbox.draftHasContent = true;
  sandbox.draftCache = sandbox.openDraftCache('main');
  assert.ok(sandbox.cacheDraft());
  sandbox.state.chapters[0].scene_plan = '文'.repeat(20001);
  const key = sandbox.draftCache.key, saved = mem.get(key);
  const remoteState = sandbox.normalizeState(remote);
  sandbox.mergePending = {base: null, remote: remoteState, conflicts: [{path: '作品草稿', local: sandbox.state, remote: remoteState}]};
  sandbox.showMergeConflict();
  const box = sandbox.document.querySelector('[data-merge-dialog]');
  const before = Sync.copy(sandbox.state);
  await box.querySelector('[data-merge]').onclick();
  assert.equal(box.open, true);
  assert.ok(Sync.sameDraft(sandbox.state, before));
  assert.ok(mem.get(key) === saved);
  assert.equal(sandbox.saved, 0);
  assert.match(box.querySelector('[data-merge-notice]').textContent, /第 1 章.*scene_plan.*20000/);
  box.rows[0].choice.value = 'remote';
  await box.querySelector('[data-merge]').onclick();
  assert.equal(box.open, false);
  assert.equal(sandbox.state.chapters[0].scene_plan, '远端计划');
  assert.equal(sandbox.state.chapters[1].body.endsWith('邻章待存。'), true);
  assert.equal(sandbox.saved, 1);
});
