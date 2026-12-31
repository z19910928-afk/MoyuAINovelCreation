'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.resolve(__dirname, '..', 'frontend', 'author-workspace.js');
const fullSource = require('./_frontend_sources.cjs').workspaceSource();
const queueSource = fs.readFileSync(path.join(path.dirname(sourcePath), 'ai-queue.js'), 'utf8');
const diffSource = fs.readFileSync(path.join(path.dirname(sourcePath), 'candidate-review.js'), 'utf8');
const startMarker = 'const MoyuStudioDiff=(()=>{';
const endMarker = 'globalThis.MoyuStudioDiff=MoyuStudioDiff;';
const startIdx = diffSource.indexOf(startMarker);
const endIdx = diffSource.indexOf(endMarker);
assert.ok(startIdx >= 0 && endIdx > startIdx, 'MoyuStudioDiff block missing in frontend/candidate-review.js');

const snippet = diffSource.slice(startIdx, endIdx + endMarker.length);
const sandbox = {globalThis: {}};
vm.runInNewContext(snippet, sandbox);
const diff = sandbox.globalThis.MoyuStudioDiff;
assert.ok(diff && typeof diff.buildHunks === 'function' && typeof diff.compose === 'function');

// 1. Round-trip lossless segmentation
const sample = '雨夜里，林岚推开了木门。门轴发出刺耳的摩擦声。\n\n守卫举起灯笼，照见她鞋尖的红泥！';
assert.equal(diff.splitSegments(sample).join(''), sample);

// A leading ellipsis or paragraph of punctuation must never be dropped.
let seed = 1227;
const pick = max => {seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;return seed % max};
const alphabet = Array.from("……。！？；!?;\n\r\t　，甲乙🙂👂”");
const randomText = () => Array.from({length:pick(128)},()=>alphabet[pick(alphabet.length)]).join('');
for (const value of ['……他没有回答。', '！是谁？\n……别出声。', '月光亮了。\n\n……推门？', '？？？', '！\n有风。',
 '…\r\n。\n🙂谁？\r\n','', '人。'.repeat(150000), ...Array.from({length:500},randomText)]) {
  assert.equal(diff.splitSegments(value).join(''), value);
  assert.equal(diff.splitSegments(value,true).join(''), value);
  const prior=randomText();
  const edits=diff.buildHunks(prior,value);
  assert.equal(diff.compose(edits),value);
  for(const h of edits)h.choice='reject';
  assert.equal(diff.compose(edits),prior);
}

// Independent choices must stay in their own paragraph even when the same
// leading punctuation reappears in a different paragraph of the other draft.
for (const newline of ['\n', '\r\n']) {
  const marks = ['……', '！', '？', '；', '!', '?', '…', '。'];
  const composeDraft = mask => Array.from({length: 7}, (_, i) => {
    const accept = (mask >> i) & 1;
    return '第' + i + '处原样保留。' + newline + newline + marks[i + accept] +
      (accept ? '新句' : '旧句') + i + '🌙。' + newline;
  }).join('');
  const segments = diff.buildHunks(composeDraft(0), composeDraft(127));
  const proposed = segments.filter(h => h.type === 'change');
  assert.equal(proposed.length, 7);
  for (let mask = 0; mask < 128; mask++) {
    proposed.forEach((h, i) => {h.choice = (mask >> i) & 1 ? 'accept' : 'reject'});
    assert.equal(diff.compose(segments), composeDraft(mask));
  }
}

// 2. Identical text produces no change hunks
const eqHunks = diff.buildHunks(sample, sample);
assert.equal(eqHunks.filter(h => h.type === 'change').length, 0);
assert.equal(diff.compose(eqHunks), sample);

// 3. Multi-hunk cherry-pick accept/reject
const before = '第一句保持不变。\n\n林岚推开了沉重的木门。屋里一片漆黑。\n\n第三段也保持不变。\n\n守卫冷冷地看着她。';
const after = '第一句保持不变。\n\n林岚轻轻推开了吱呀作响的木门。屋里一片漆黑。\n\n第三段也保持不变。\n\n守卫缓缓抬起手里的铜灯，盯着她脚边的红泥。';
const hunks = diff.buildHunks(before, after);
const changes = hunks.filter(h => h.type === 'change');
assert.equal(changes.length, 2, 'Expected 2 independent change hunks');

// Accept all => equals after
assert.equal(diff.compose(hunks), after);

// Reject all => equals before
changes.forEach(h => {h.choice = 'reject';});
assert.equal(diff.compose(hunks), before);

// Cherry-pick: accept hunk 1, reject hunk 2
changes[0].choice = 'accept';
changes[1].choice = 'reject';
assert.equal(
  diff.compose(hunks),
  '第一句保持不变。\n\n林岚轻轻推开了吱呀作响的木门。屋里一片漆黑。\n\n第三段也保持不变。\n\n守卫冷冷地看着她。',
);

// 4. Pure append (empty before)
const appendHunks = diff.buildHunks('', '新续写的段落一。\n\n新续写的段落二。');
assert.equal(appendHunks.filter(h => h.type === 'change').length, 1);
assert.equal(diff.compose(appendHunks), '新续写的段落一。\n\n新续写的段落二。');
appendHunks[0].choice = 'reject';
assert.equal(diff.compose(appendHunks), '');

// 5. Mention collectItems handles object-shaped state.plot ({setup, develop, payoff})
const mStart = fullSource.indexOf('const MoyuStudioMention=(()=>{');
const mEnd = fullSource.indexOf('globalThis.MoyuStudioMention=MoyuStudioMention;');
assert.ok(mStart >= 0 && mEnd > mStart, 'MoyuStudioMention block missing');
const mSnippet = fullSource.slice(mStart, mEnd + 'globalThis.MoyuStudioMention=MoyuStudioMention;'.length);
const mSandbox = {
  globalThis: {},
  state: {
    records: [{id: 'r1', type: '人物', name: '林岚', description: '夜航船舵手'}],
    plot: {
      setup: ['铜钥匙齿间的红泥'],
      develop: [{id: 'p2', text: '旧码头密道入口'}],
      payoff: [{id: 'p3', text: '守卫身份揭晓', archived: true}],
    },
    chapters: [{id: 'c1', title: '第一章 雨夜敲门', body: '雨点砸在木门上。', status: '草稿'}],
  },
};
vm.runInNewContext(mSnippet, mSandbox);
const mention = mSandbox.globalThis.MoyuStudioMention;
const allItems = mention.collectItems('');
assert.equal(allItems.length, 4, 'Should collect 1 record + 2 active plot items + 1 chapter');
assert.equal(mention.collectItems('红泥').length, 1);
assert.equal(mention.collectItems('林岚')[0].badge, '人物');
assert.equal(mention.collectItems('雨夜')[0].badge, '章节');

// 6. Card templates: parse/serialize round-trip & custom template CRUD
const tStart = fullSource.indexOf('const MoyuStudioCardTemplates=(()=>{');
const tEnd = fullSource.indexOf('globalThis.MoyuStudioCardTemplates=MoyuStudioCardTemplates;');
assert.ok(tStart >= 0 && tEnd > tStart, 'MoyuStudioCardTemplates block missing');
const tSnippet = fullSource.slice(tStart, tEnd + 'globalThis.MoyuStudioCardTemplates=MoyuStudioCardTemplates;'.length);
const memStorage = new Map();
const tSandbox = {
  globalThis: {},
  requestedProject: 'proj-test',
  state: {project: {id: 'proj-test'}},
  localStorage: {
    getItem: k => (memStorage.has(k) ? memStorage.get(k) : null),
    setItem: (k, v) => memStorage.set(k, String(v)),
    removeItem: k => memStorage.delete(k),
  },
};
vm.runInNewContext(tSnippet, tSandbox);
const tpl = tSandbox.globalThis.MoyuStudioCardTemplates;
assert.ok(Array.isArray(tpl.BUILTIN) && tpl.BUILTIN.length >= 6, 'Expected >= 6 built-in card templates');
const serialized = tpl.serializeDescription(
  [{key: '当前境界', value: '金丹初期'}, {key: '主修功法', value: '太虚剑诀'}, {key: '空字段', value: '   '}],
  '幼年曾流落雾港。',
);
assert.equal(serialized, '【当前境界】金丹初期\n【主修功法】太虚剑诀\n---\n幼年曾流落雾港。');
const parsed = tpl.parseDescription(serialized);
assert.deepEqual(JSON.parse(JSON.stringify(parsed.fields)), [
  {key: '当前境界', value: '金丹初期'},
  {key: '主修功法', value: '太虚剑诀'},
]);
assert.equal(parsed.freeText, '幼年曾流落雾港。');
const plainParsed = tpl.parseDescription('普通自由文本描述，没有结构化字段。');
assert.equal(plainParsed.fields.length, 0);
assert.equal(plainParsed.freeText, '普通自由文本描述，没有结构化字段。');
assert.equal(tpl.serializeDescription([], '仅自由文本'), '仅自由文本');
assert.equal(tpl.serializeDescription([{key: '身份', value: '掌门'}], ''), '【身份】掌门');
const added = tpl.addCustom({name: '科幻·机甲卡', type: '物品', fields: ['型号', '能源']});
assert.ok(added && added.id.startsWith('custom-') && added.fields.length === 2);
assert.equal(tpl.listAll().length, tpl.BUILTIN.length + 1);
tpl.removeCustom(added.id);
assert.equal(tpl.listAll().length, tpl.BUILTIN.length);

// 7. Interactive relationship graph geometry helpers
const gStart = fullSource.indexOf('const MoyuStudioGraph=(()=>{');
const gEnd = fullSource.indexOf('globalThis.MoyuStudioGraph=MoyuStudioGraph;');
assert.ok(gStart >= 0 && gEnd > gStart, 'MoyuStudioGraph block missing');
const gSnippet = fullSource.slice(gStart, gEnd + 'globalThis.MoyuStudioGraph=MoyuStudioGraph;'.length);
const gSandbox = {globalThis: {}};
vm.runInNewContext(gSnippet, gSandbox);
const graph = gSandbox.globalThis.MoyuStudioGraph;
assert.equal(graph.computeCircleLayout([]).size, 0);
const single = graph.computeCircleLayout([{id: 'n1'}], 800, 400);
assert.deepEqual(JSON.parse(JSON.stringify(single.get('n1'))), {x: 400, y: 200});
const multi = graph.computeCircleLayout([{id: 'a'}, {id: 'b'}, {id: 'c'}, {id: 'd'}], 840, 460);
assert.equal(multi.size, 4);
for (const pos of multi.values()) {
  assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y));
}
const edge = graph.computeEdgePath({x: 150, y: 200}, {x: 520, y: 260}, 34);
assert.match(edge.d, /^M -?\d+\.\d+ -?\d+\.\d+ Q -?\d+\.\d+ -?\d+\.\d+ -?\d+\.\d+ -?\d+\.\d+$/);
assert.ok(Number.isFinite(edge.labelX) && Number.isFinite(edge.labelY));
// Close nodes should still yield finite non-NaN path without exploding
const closeEdge = graph.computeEdgePath({x: 200, y: 200}, {x: 220, y: 205}, 0);
assert.match(closeEdge.d, /^M -?\d+\.\d+ -?\d+\.\d+ Q -?\d+\.\d+ -?\d+\.\d+ -?\d+\.\d+ -?\d+\.\d+$/);

// 8. Consistency finding -> Writing Supervisor repair prompt & chapter resolution
const cPath = path.resolve(__dirname, '..', 'frontend', 'consistency-panel.js');
const cSource = fs.readFileSync(cPath, 'utf8');
const cSandbox = {
  globalThis: {},
  views: {},
  state: {
    chapters: [
      {id: 'ch-1', ordinal: 1, title: '雨夜敲门'},
      {id: 'ch-2', ordinal: 2, title: '码头暗潮'},
    ],
  },
  esc: s => String(s ?? ''),
  toast: () => {},
  render: () => {},
  document: {
    readyState: 'complete',
    querySelector: () => null,
    addEventListener: () => {},
  },
};
const mainScript=fs.readFileSync(path.resolve(__dirname,'..','frontend','app.js'),'utf8');
const registration=mainScript.slice(mainScript.indexOf('function registerWorkspaceView('),mainScript.indexOf('const views={'));
assert.ok(registration.includes('function registerWorkspaceAction('));
cSandbox.actions={};
vm.runInNewContext(registration,cSandbox);
vm.runInNewContext(cSource,cSandbox);
assert.equal(typeof cSandbox.views.consistency,'function');
assert.throws(()=>cSandbox.registerWorkspaceView('consistency',()=>{}),/页面入口重复/);
assert.throws(()=>cSandbox.registerWorkspaceAction('empty',null),/操作入口重复/);
const cActions = cSandbox.globalThis.MoyuConsistencyActions;
assert.ok(cActions && typeof cActions.buildRepairPrompt === 'function' && typeof cActions.findingChapterId === 'function');
assert.equal(cActions.findingChapterId({evidence: {chapter_id: 'ch-2'}}), 'ch-2');
assert.equal(cActions.findingChapterId({evidence: {chapter_ids: ['bad id!', 'ch-1']}}), 'ch-1');
assert.equal(cActions.findingChapterId({evidence: {}}), '');
const prompt = cActions.buildRepairPrompt({
  severity: 'high',
  category: 'fact',
  title: '林岚左臂伤势前后不一致',
  detail: '第1章写右臂受伤，第2章写成左臂缠绷带。',
  suggestion: '统一为左臂或补充二次受伤经过。',
  evidence: {
    chapter_ids: ['ch-1', 'ch-2'],
    entity_id: '林岚',
    attribute: null,
    objects: [{value: '青云城'}, {value: '西域荒漠'}],
  },
});
assert.ok(prompt.includes('事实矛盾 · 高危'));
assert.ok(prompt.includes('林岚左臂伤势前后不一致'));
assert.ok(prompt.includes('第1章《雨夜敲门》'));
assert.ok(prompt.includes('第2章《码头暗潮》'));
assert.ok(prompt.includes('冲突取值：青云城、西域荒漠'));
assert.ok(!prompt.includes('[object Object]'));
assert.ok(!prompt.includes('属性：null'));
assert.ok(prompt.includes('引擎建议：统一为左臂或补充二次受伤经过。'));
// Missing/empty fields should never throw
const minimalPrompt = cActions.buildRepairPrompt({});
assert.ok(minimalPrompt.includes('未命名问题'));

// 9. Writing goal & 12-week heatmap metrics
const wStart = fullSource.indexOf('const MoyuStudioWritingLog=(()=>{');
const wEnd = fullSource.indexOf('globalThis.MoyuStudioWritingLog=MoyuStudioWritingLog;');
assert.ok(wStart >= 0 && wEnd > wStart, 'MoyuStudioWritingLog block missing');
const wSnippet = fullSource.slice(wStart, wEnd + 'globalThis.MoyuStudioWritingLog=MoyuStudioWritingLog;'.length);
const wStorage = new Map();
const wSandbox = {
  globalThis: {},
  requestedProject: 'proj-heat',
  state: {project: {id: 'proj-heat'}},
  localStorage: {
    getItem: k => (wStorage.has(k) ? wStorage.get(k) : null),
    setItem: (k, v) => wStorage.set(k, String(v)),
  },
};
vm.runInNewContext(wSnippet, wSandbox);
const wLog = wSandbox.globalThis.MoyuStudioWritingLog;
const fixedNow = new Date(2026, 10, 30, 10, 0, 0);
assert.equal(wLog.dateKey(fixedNow), '2026-11-30');
assert.equal(wLog.setDailyGoal(3000), 3000);
wLog.recordDelta(1500, fixedNow);
wLog.recordDelta(600, new Date(2026, 10, 29, 9, 0, 0));
wLog.recordDelta(-50, fixedNow); // negative delta ignored
const stored = wLog.readData();
assert.equal(stored.days['2026-11-30'], 1500);
const metrics = wLog.computeMetrics(
  stored.days,
  stored.dailyGoal,
  [{updated: new Date(2026, 10, 28, 12, 0, 0).getTime(), body: '第一章历史正文十个字左右'}],
  fixedNow,
);
assert.equal(metrics.todayWords, 1500);
assert.equal(metrics.dailyGoal, 3000);
assert.equal(metrics.pct, 50);
assert.equal(metrics.streak, 3, 'Today + yesterday + historical chapter day = 3 day streak');
assert.equal(metrics.cells.length, 84, '12 weeks x 7 days');
assert.equal(metrics.cells[83].isToday, true);
assert.equal(metrics.cells[83].level, 2);

// 10. Plot stage stepping & blueprint volume/chapter drag reordering
const rStart = fullSource.indexOf('const MoyuStudioReorder=(()=>{');
const rEnd = fullSource.indexOf('globalThis.MoyuStudioReorder=MoyuStudioReorder;');
assert.ok(rStart >= 0 && rEnd > rStart, 'MoyuStudioReorder block missing');
const rSnippet = fullSource.slice(rStart, rEnd + 'globalThis.MoyuStudioReorder=MoyuStudioReorder;'.length);
const rSandbox = {globalThis: {}};
vm.runInNewContext(rSnippet, rSandbox);
const reorder = rSandbox.globalThis.MoyuStudioReorder;
assert.deepEqual(JSON.parse(JSON.stringify(reorder.reorderList(['v1', 'v2', 'v3'], 0, 2))), ['v2', 'v3', 'v1']);
assert.equal(reorder.stepStage('setup', 1), 'develop');
assert.equal(reorder.stepStage('setup', -1), null);
assert.equal(reorder.stepStage('payoff', 1), null);
const movedCross = reorder.moveChapter(
  [
    {id: 'vol-1', chapters: [{id: 'c1'}, {id: 'c2'}]},
    {id: 'vol-2', chapters: [{id: 'c3'}]},
  ],
  'vol-1',
  0,
  'vol-2',
  1,
);
assert.deepEqual(JSON.parse(JSON.stringify(movedCross)), [
  {id: 'vol-1', chapters: [{id: 'c2'}]},
  {id: 'vol-2', chapters: [{id: 'c3'}, {id: 'c1'}]},
]);

// 11. Genre AI prompt presets & custom favorite CRUD
const pStart = fullSource.indexOf('const MoyuStudioPromptPresets=(()=>{');
const pEnd = fullSource.indexOf('return {CATEGORIES,BUILTIN,listAll,loadCustom,addCustom,removeCustom,filter};\n})();');
assert.ok(pStart >= 0 && pEnd > pStart, 'MoyuStudioPromptPresets block missing');
const pSnippet = fullSource.slice(pStart, pEnd + 'return {CATEGORIES,BUILTIN,listAll,loadCustom,addCustom,removeCustom,filter};\n})();'.length) + '\nglobalThis.MoyuStudioPromptPresets=MoyuStudioPromptPresets;';
const pStorage = new Map();
const pSandbox = {
  globalThis: {},
  requestedProject: 'proj-presets',
  state: {project: {id: 'proj-presets'}},
  localStorage: {
    getItem: k => (pStorage.has(k) ? pStorage.get(k) : null),
    setItem: (k, v) => pStorage.set(k, String(v)),
  },
};
vm.runInNewContext(pSnippet, pSandbox);
const presets = pSandbox.globalThis.MoyuStudioPromptPresets;
assert.equal(presets.BUILTIN.length, 12);
assert.ok(presets.filter('悬疑与伏笔').length >= 3);
const savedPreset = presets.addCustom({title: '冷峻收尾', category: '自定义', prompt: '最后一句留白收束，不要说教。'});
assert.ok(savedPreset && savedPreset.id.startsWith('preset-'));
assert.equal(presets.filter('自定义').length, 1);
assert.equal(presets.listAll()[0].id, savedPreset.id);
presets.removeCustom(savedPreset.id);
assert.equal(presets.filter('自定义').length, 0);

// 12. Book wizard: direction generation & multi-format parser
const bStart = fullSource.indexOf('const MoyuStudioBookWizard=(()=>{');
const bEnd = fullSource.indexOf('globalThis.MoyuStudioBookWizard=MoyuStudioBookWizard;');
assert.ok(bStart >= 0 && bEnd > bStart, 'MoyuStudioBookWizard block missing');
const bSnippet = fullSource.slice(bStart, bEnd + 'globalThis.MoyuStudioBookWizard=MoyuStudioBookWizard;'.length);
const bSandbox = {globalThis: {}};
vm.runInNewContext(bSnippet, bSandbox);
const wizard = bSandbox.globalThis.MoyuStudioBookWizard;
assert.equal(wizard.SCALES.length, 4);
const offDirs = wizard.buildOfflineDirections('雾海诡船', '悬疑推理', '夜航船');
assert.equal(offDirs.length, 3);
assert.ok(offDirs.every(d => d.title && d.premise.includes('夜航船') && d.protagonist && d.location));
const parsedJsonDirs = wizard.parseDirections(
  {
    structured: {
      directions: [
        {
          name: '幽灵航线：主角林岚在第七码头追查失踪名单',
          cost: '暴露底牌并被船东追杀',
          surprise: '多出的第七名乘客竟是失踪多年的兄长',
          foreshadowing: '铜钥匙齿间的未干红泥',
        },
        {
          name: '沉船遗嘱：调查官沈砚重登旧灯塔查案',
          cost: '失去原本的靠山与信任',
          surprise: '遗嘱签名与林岚字迹一模一样',
        },
      ],
    },
  },
  '雾海诡船',
  '悬疑推理',
);
assert.equal(parsedJsonDirs.length, 3, 'Should pad to 3 selectable cards');
assert.equal(parsedJsonDirs[0].title, '幽灵航线');
assert.equal(parsedJsonDirs[0].protagonist, '林岚');
assert.equal(parsedJsonDirs[0].location, '第七码头');
assert.ok(parsedJsonDirs[0].premise.includes('核心代价：暴露底牌'));
assert.equal(parsedJsonDirs[1].protagonist, '沈砚');
const parsedTextDirs = wizard.parseDirections(
  {text: '1. 血月归航\n主角发现船舱里有第七名不在名单上的乘客。\n2. 沉船遗嘱\n一份写着主角名字的旧航海日志浮出海面。'},
  '雾海诡船',
  '悬疑推理',
);
assert.equal(parsedTextDirs.length, 3);
assert.ok(parsedTextDirs[0].premise.includes('第七名不在名单上'));

// 13. Book wizard: offline blueprint & starter character/location record extraction
const offBp = wizard.buildOfflineBlueprint({
  title: '雾海诡船',
  genre: '悬疑推理',
  direction: offDirs[0],
  counts: {volumes: 1, chapters_per_volume: 10, scenes_per_chapter: 2},
});
assert.equal(offBp.volumes.length, 1);
assert.equal(offBp.volumes[0].chapters.length, 10);
assert.equal(offBp.volumes[0].chapters[0].scenes.length, 2);
const extracted = wizard.extractStarterRecords(
  {
    volumes: [
      {
        chapters: [
          {
            title: '第 1 章 启航',
            goal: '查清失踪名单',
            pov: '第一人称',
            scenes: [
              {title: '登船', goal: '核对船票', pov: '林岚（舵手）', location: '雾港第七码头'},
              {title: '起雾', goal: '发现红泥', pov: '沈砚', location: '雾港第七码头'},
            ],
          },
        ],
      },
    ],
  },
  [{name: '沈砚'}],
  {protagonist: '林岚', location: '旧灯塔', premise: '追查沉船真相'},
);
const extractedNames = extracted.map(r => `${r.type}:${r.name}`);
assert.ok(extractedNames.includes('人物:林岚'));
assert.ok(!extractedNames.includes('人物:沈砚'), 'Existing record should not be duplicated');
assert.ok(!extractedNames.includes('人物:第一人称'), 'Generic POV should be ignored');
assert.ok(extractedNames.includes('地点:旧灯塔'));
assert.ok(extractedNames.includes('地点:雾港第七码头'));
assert.ok(extracted[0].description.includes('【身份阵营】'));

// 14. Book wizard: safe default placeholder detection (never touches author text)
assert.equal(
  wizard.isDefaultPlaceholderChapter({id: 'c1', title: '第一章 还没有开始的故事', body: '把故事写在这里。\n\n提示：先写一个你最想看到的场景，不必一次写好。'}),
  true,
);
assert.equal(
  wizard.isDefaultPlaceholderChapter({id: 'c1', title: '第一章 还没有开始的故事', body: '林岚自己写下的真正第一段正文。'}),
  false,
);
assert.equal(
  wizard.isDefaultPlaceholderRecord({id: 'r1', name: '新人物', description: '记录人物的欲望、秘密和变化。'}),
  true,
);
assert.equal(
  wizard.isDefaultPlaceholderRecord({id: 'r1', name: '新人物', description: '作者改写过的设定。'}),
  false,
);

// 15. Editor Autopilot single-button state machine across full book lifecycle
const chBlank = {id: 'c1', title: '第 1 章', body: '', status: '草稿', chapter_goal: '引出红泥铜钥匙'};
const chWritten = {id: 'c1', title: '第 1 章', body: '雨点砸在木门上。'.repeat(12), status: '草稿', chapter_goal: '引出红泥铜钥匙'};
const chDone = {id: 'c1', title: '第 1 章', body: '正文'.repeat(40), status: '完成'};
const ch2 = {id: 'c2', title: '第 2 章', body: '', status: '草稿'};
assert.equal(wizard.computeChapterStep({configured: false, chapter: chBlank, chapters: [chBlank, ch2]}).primaryAction, 'openSettings');
assert.equal(wizard.computeChapterStep({configured: true, chapter: chBlank, chapters: [chBlank, ch2]}).primaryAction, 'generateChapter');
assert.equal(wizard.computeChapterStep({configured: true, busy: true, chapter: chBlank, chapters: [chBlank, ch2]}).primaryDisabled, true);
assert.equal(
  wizard.computeChapterStep({
    configured: true,
    draft: {task: 'brainstorm', complete: false, decision: 'pending', text: '{"directions":[]}'},
    chapter: chBlank,
    chapters: [chBlank, ch2],
  }).primaryAction,
  'generateChapter',
  'Non-prose brainstorm draft must never lock autopilot bar',
);
assert.equal(
  wizard.computeChapterStep({
    configured: true,
    draft: {task: 'continue', failed: true, complete: false, decision: 'pending'},
    chapter: chBlank,
    chapters: [chBlank, ch2],
  }).primaryAction,
  'generateChapter',
  'Failed draft must never lock autopilot bar',
);
assert.equal(
  wizard.computeChapterStep({configured: true, draft: {complete: true, decision: 'pending', text: '新生成的正文'}, chapter: chBlank, chapters: [chBlank, ch2]}).primaryAction,
  'adopt',
);
assert.equal(
  wizard.computeChapterStep({configured: true, chapter: chWritten, chapters: [chWritten, ch2], pendingMemoryCount: 2}).primaryAction,
  'openMemory',
);
const finishMid = wizard.computeChapterStep({configured: true, chapter: chWritten, chapters: [chWritten, ch2], pendingMemoryCount: 0});
assert.equal(finishMid.primaryAction, 'finishChapter');
assert.ok(finishMid.primaryLabel.includes('下一章'));
const finishLast = wizard.computeChapterStep({configured: true, chapter: chWritten, chapters: [chWritten], pendingMemoryCount: 0});
assert.equal(finishLast.primaryAction, 'finishChapter');
assert.ok(finishLast.primaryLabel.includes('终稿'));
assert.equal(
  wizard.computeChapterStep({configured: true, chapter: chDone, chapters: [chDone]}).primaryAction,
  'finalCheck',
);

// 16. Multi-Agent editorial room: 4 roles, 4 team presets, config persistence & effectivePersona override/fallback
const maStart = fullSource.indexOf('const MoyuStudioMultiAgent=(()=>{');
const maEnd = fullSource.indexOf('globalThis.MoyuStudioMultiAgent=MoyuStudioMultiAgent;');
assert.ok(maStart >= 0 && maEnd > maStart, 'MoyuStudioMultiAgent block missing');
const maSnippet = fullSource.slice(maStart, maEnd + 'globalThis.MoyuStudioMultiAgent=MoyuStudioMultiAgent;'.length);
const maStorage = new Map();
const maSandbox = {
  globalThis: {},
  requestedProject: 'proj-ma',
  state: {project: {id: 'proj-ma'}},
  localStorage: {
    getItem: k => (maStorage.has(k) ? maStorage.get(k) : null),
    setItem: (k, v) => maStorage.set(k, String(v)),
    removeItem: k => maStorage.delete(k),
  },
};
vm.runInNewContext(maSnippet, maSandbox);
const ma = maSandbox.globalThis.MoyuStudioMultiAgent;
assert.ok(ma && Array.isArray(ma.ROLES) && Array.isArray(ma.TEAM_PRESETS));
assert.equal(ma.ROLES.length, 4);
assert.deepEqual(Array.from(ma.ROLES, r => r.id), ['planner', 'lore', 'writer', 'critic']);
assert.equal(ma.TEAM_PRESETS.length, 4);
assert.deepEqual(Array.from(ma.TEAM_PRESETS, p => p.id), ['webnovel-fast', 'mystery-tight', 'literary-depth', 'court-strategy']);
const defaultMaCfg = ma.loadConfig();
assert.equal(defaultMaCfg.presetId, 'webnovel-fast');
assert.equal(defaultMaCfg.longChapter, true);
assert.equal(ma.effectivePersona('planner', defaultMaCfg), ma.getPreset('webnovel-fast').personas.planner);
ma.saveConfig({
  presetId: 'mystery-tight',
  personas: {writer: '全篇冷峻白描，禁写大段心理独白。', critic: '   '},
  longChapter: false,
});
assert.ok(maStorage.has('moyu.studio.multiAgent:proj-ma'));
const reloadedMaCfg = ma.loadConfig();
assert.equal(reloadedMaCfg.presetId, 'mystery-tight');
assert.equal(reloadedMaCfg.longChapter, false);
assert.equal(ma.effectivePersona('writer', reloadedMaCfg), '全篇冷峻白描，禁写大段心理独白。');
assert.equal(ma.effectivePersona('planner', reloadedMaCfg), ma.getPreset('mystery-tight').personas.planner);
assert.equal(ma.effectivePersona('critic', reloadedMaCfg), ma.getPreset('mystery-tight').personas.critic);
maStorage.set('moyu.studio.multiAgent:proj-ma', JSON.stringify({presetId: 'unknown-preset', personas: {}, longChapter: true}));
assert.equal(ma.loadConfig().presetId, 'webnovel-fast');

// 17. Multi-Agent model routing: lore 0-cost, dedicated scene, critic check alias, default fallback, offline mode
const maSettings = {
  default_connection_id: 'conn-default',
  connections: [
    {id: 'conn-default', name: '主力写作模型', model: 'deepseek-v3'},
    {id: 'conn-plan', name: '推理策划模型', model: 'deepseek-r1'},
    {id: 'conn-check', name: '审校专用模型', model: 'claude-sonnet'},
  ],
  task_connections: {
    scene: 'conn-plan',
    check: 'conn-check',
  },
};
const loreModel = ma.resolveRoleModel('lore', maSettings);
assert.equal(loreModel.configured, true);
assert.equal(loreModel.dedicated, false);
assert.ok(loreModel.label.includes('确定性') && loreModel.label.includes('0 费用'));
const plannerModel = ma.resolveRoleModel('planner', maSettings);
assert.equal(plannerModel.configured, true);
assert.equal(plannerModel.dedicated, true);
assert.equal(plannerModel.label, '推理策划模型（专用）');
const criticModel = ma.resolveRoleModel('critic', maSettings);
assert.equal(criticModel.configured, true);
assert.equal(criticModel.dedicated, true);
assert.equal(criticModel.label, '审校专用模型（专用）');
const writerModel = ma.resolveRoleModel('writer', maSettings);
assert.equal(writerModel.configured, true);
assert.equal(writerModel.dedicated, false);
assert.equal(writerModel.label, '主力写作模型（默认）');
const offlineModel = ma.resolveRoleModel('writer', {});
assert.equal(offlineModel.configured, false);
assert.equal(offlineModel.dedicated, false);
assert.ok(offlineModel.label.includes('离线演练'));

// 18. Multi-Agent planner output formatter: structured TASK_SCHEMAS["scene"] & plain-text fallback
const structuredPlan = ma.formatPlannerOutput(
  {
    structured: {
      pov: '林岚',
      location: '第七码头甲板',
      time: '子夜大雾',
      goal: '偷换货舱乘客名单',
      obstacle: '大副持灯巡逻且锁眼已生锈',
      actions: '借缆绳阴影潜行，以红泥铜钥匙试探开锁',
      sensory: '咸腥海风与甲板滴水回声',
      exit: '名单末页竟签着失踪兄长的名字',
    },
  },
  {chapter_goal: '原定目标'},
);
assert.ok(structuredPlan.memo.includes('【视角】林岚'));
assert.ok(structuredPlan.memo.includes('【地点】第七码头甲板 · 子夜大雾'));
assert.ok(structuredPlan.memo.includes('【本章目标】偷换货舱乘客名单'));
assert.ok(structuredPlan.memo.includes('【核心阻力】大副持灯巡逻且锁眼已生锈'));
assert.ok(structuredPlan.memo.includes('【关键动作】借缆绳阴影潜行，以红泥铜钥匙试探开锁'));
assert.ok(structuredPlan.memo.includes('【氛围细节】咸腥海风与甲板滴水回声'));
assert.ok(structuredPlan.memo.includes('【章尾钩子】名单末页竟签着失踪兄长的名字'));
assert.deepEqual(JSON.parse(JSON.stringify(structuredPlan.fields)), {
  pov: '林岚',
  chapter_goal: '偷换货舱乘客名单',
  scene_plan: '地点：第七码头甲板\n阻力：大副持灯巡逻且锁眼已生锈\n动作：借缆绳阴影潜行，以红泥铜钥匙试探开锁\n氛围：咸腥海风与甲板滴水回声',
  hook: '名单末页竟签着失踪兄长的名字',
});
const plainPlan = ma.formatPlannerOutput({text: '一、雾中登船试探\n二、舱底发现旧日志'}, {chapter_goal: '备用目标'});
assert.equal(plainPlan.memo, '一、雾中登船试探\n二、舱底发现旧日志');
assert.equal(plainPlan.fields, null);
const emptyPlan = ma.formatPlannerOutput({}, {chapter_goal: '拿回密信'});
assert.ok(emptyPlan.memo.includes('【本章目标】拿回密信'));
assert.equal(emptyPlan.fields, null);

// 19. Multi-Agent lore checklist (<= 1200) & writer instruction composition (<= 1950)
const loreChecklist = ma.buildLoreChecklist({
  chapter: {id: 'c1', title: '第 1 章 雾港登船', pov: '林岚', chapter_goal: '核对第七码头船票'},
  contextPack: {
    records: [{id: 'r1'}],
    budget: {knowledge_scope: {filtered_count: 3}},
  },
  records: [
    {id: 'r1', type: '人物', name: '林岚', description: '夜航船舵手，右腕有旧疤，行事谨慎。'},
    {id: 'r2', type: '地点', name: '第七码头', description: '废弃旧码头，子夜常起浓雾。'},
  ],
  plot: {
    setup: ['铜钥匙齿间的未干红泥'],
    develop: [{text: '大副隐瞒第七名乘客真实去向'}],
    payoff: [{text: '已回收旧线索不应出现'}],
  },
  memory: [
    {name: '林岚', status: '已确认', stale: false, note: '已在酒馆藏好备用船票'},
    {name: '大副', status: '待确认', stale: false, note: '未确认记忆应忽略'},
    {name: '船长', status: 'accepted', stale: true, note: '过期记忆应忽略'},
  ],
  consistencyReport: {
    findings: [
      {severity: 'blocker', category: 'fact', category_label: '事实矛盾', title: '林岚右腕伤势位置冲突', detail: '前文写右腕旧疤，不可写成左腕。'},
      {severity: 'high', category: 'time', category_label: '时间线', title: '潮汐涨落时刻前后倒置', detail: '亥时涨潮，不可写成退潮露礁。'},
      {severity: 'low', category: 'style', category_label: '文风', title: '低危提示应过滤', detail: '不应进入高危避坑预警。'},
    ],
  },
});
assert.ok(loreChecklist.length <= 1200, 'Lore checklist must stay <= 1200 chars');
assert.ok(loreChecklist.includes('人物「林岚」') && loreChecklist.includes('地点「第七码头」'));
assert.ok(loreChecklist.includes('3 条隐藏/未揭示状态'));
assert.ok(loreChecklist.includes('铜钥匙齿间的未干红泥') && loreChecklist.includes('大副隐瞒第七名乘客真实去向'));
assert.ok(!loreChecklist.includes('已回收旧线索不应出现'));
assert.ok(loreChecklist.includes('林岚：已在酒馆藏好备用船票'));
assert.ok(!loreChecklist.includes('未确认记忆应忽略') && !loreChecklist.includes('过期记忆应忽略'));
assert.ok(loreChecklist.includes('林岚右腕伤势位置冲突') && loreChecklist.includes('潮汐涨落时刻前后倒置'));
assert.ok(!loreChecklist.includes('低危提示应过滤'));
const hugeLore = ma.buildLoreChecklist({
  records: Array.from({length: 6}, (_, i) => ({id: `r${i}`, type: '人物', name: `角色${i}`, description: '详'.repeat(300)})),
  plot: {setup: Array.from({length: 5}, (_, i) => `伏笔${i}${'线'.repeat(200)}`)},
  memory: Array.from({length: 4}, (_, i) => ({name: `记${i}`, status: '已确认', stale: false, note: '事'.repeat(200)})),
  consistencyReport: {findings: Array.from({length: 4}, (_, i) => ({severity: 'high', category: 'fact', title: `冲突${i}`, detail: '描'.repeat(200)}))},
});
assert.ok(hugeLore.length <= 1200, 'Oversized lore checklist must truncate <= 1200 chars');

const writerInst = ma.composeWriterInstruction({
  preset: ma.getPreset('mystery-tight'),
  customPersona: '动作利落，不直接揭穿凶手。',
  plannerMemo: structuredPlan.memo,
  loreMemo: loreChecklist,
  chapter: {chapter_goal: '备用目标'},
  extraNote: '强化甲板上的雾气与脚步声压迫感',
});
assert.ok(writerInst.length <= 1950, 'Writer instruction must stay <= 1950 chars');
assert.ok(writerInst.includes('悬疑烧脑推理组'));
assert.ok(writerInst.includes('【总编分场施工图】') && writerInst.includes('偷换货舱乘客名单'));
assert.ok(writerInst.includes('【设定管家铁律】') && writerInst.includes('3 条隐藏/未揭示状态'));
assert.ok(writerInst.includes('【作者补充要求】强化甲板上的雾气与脚步声压迫感'));
const longWriterInst = ma.composeWriterInstruction({
  preset: ma.getPreset('webnovel-fast'),
  customPersona: '规'.repeat(400),
  plannerMemo: '场'.repeat(1200),
  loreMemo: '铁'.repeat(1200),
  extraNote: '补'.repeat(500),
});
assert.ok(longWriterInst.length <= 1950, 'Long writer instruction must strictly truncate <= 1950 chars');

// 20. Multi-Agent critic formatter (STORY_REVIEW_SCHEMA) & revision prompt composer
const criticRes = ma.formatCriticOutput({
  structured: {
    findings: [
      {severity: 'contradiction', category: 'time', message: '前半段写子夜大雾，结尾却写烈日灼眼。', suggestion: '统一改为雾灯冷光照射甲板。'},
      {severity: 'possible', category: 'motivation', message: '大副放行林岚的动机交代偏薄。', suggestion: '补一句两人早年交易暗语。'},
      {severity: 'suggestion', category: 'pacing', message: '中段回忆偏长拖慢了试探节奏。'},
    ],
    uncertainties: ['红泥铜钥匙是否已交由船长保管？'],
  },
});
assert.equal(criticRes.issuesCount, 3);
assert.equal(criticRes.hasNativeReview, true);
assert.equal(criticRes.mode, 'semantic_review');
assert.ok(criticRes.memo.includes('共发现 3 条可优化项'));
assert.ok(criticRes.memo.includes('[矛盾·时间]'));
assert.ok(criticRes.memo.includes('[疑点·动机]'));
assert.ok(criticRes.memo.includes('[建议·节奏]'));
assert.ok(criticRes.memo.includes('→ 建议：统一改为雾灯冷光照射甲板。'));
assert.ok(criticRes.memo.includes('【待作者确认】红泥铜钥匙是否已交由船长保管？'));
const cleanCritic = ma.formatCriticOutput({structured: {findings: [], uncertainties: []}});
assert.equal(cleanCritic.issuesCount, 0);
assert.equal(cleanCritic.hasNativeReview, true);
assert.ok(cleanCritic.memo.includes('未检出明显逻辑漏洞'));
const revPrompt = ma.composeRevisionPrompt(criticRes.memo, '第三章 雾海暗潮');
assert.ok(revPrompt.includes('《第三章 雾海暗潮》'));
assert.ok(revPrompt.includes('[矛盾·时间]') && revPrompt.includes('最小改动精修方案'));

// 21. Multi-Agent thinking-model critic fallback classifier & instruction builder
assert.equal(ma.shouldFallbackCriticError('候选未完整生成，保留已有片段供查看，不能直接采纳。'), true);
assert.equal(ma.shouldFallbackCriticError('模型回复超过大小上限，连接已停止。'), true);
assert.equal(ma.shouldFallbackCriticError('JSON schema validation failed'), true);
assert.equal(ma.shouldFallbackCriticError('请先采纳或写出至少 60 字正文，再请毒舌主编审稿。'), false);
assert.equal(ma.shouldFallbackCriticError('已取消生成'), false);
assert.equal(ma.shouldFallbackCriticError('401 无效密钥'), false);
// 严格审稿只有在失败和计费都已确认时，才能按原有规则改用轻量快审。
{
  const result={completion_state:'failed',billing_state:'usage_reported'};
  const job={task:'semantic_review',status:'failed',execution_status:'failed',error:'模型结构截断',result};
  assert.equal(ma.canFallbackCriticJob(job),true);
  assert.equal(ma.canFallbackCriticJob({...job,result:{...result,billing_state:'not_dispatched'}}),true);
  assert.equal(ma.canFallbackCriticJob(null),false);
  for(const change of [{status:'canceled'},{execution_status:'unknown'},{cancel_requested:true},{error:'返回结构超时'},
    {materials_read_only:true},{restored_read_only:true},{result:null},{result:{...result,error_code:'timeout'}},
    {result:{...result,billing_state:'unknown'}},{result:{...result,completion_state:'unknown'}}]){
    assert.equal(ma.canFallbackCriticJob({...job,...change}),false);
  }
}
const fastInst = ma.composeCriticInstruction({preset: ma.getPreset('mystery-tight'), chapterTitle: '第1章 雨夜登船', fastMode: true});
assert.ok(fastInst.includes('轻量快审') && fastInst.includes('findings') && fastInst.length <= 900);
const strictInst = ma.composeCriticInstruction({preset: ma.getPreset('mystery-tight'), chapterTitle: '第1章 雨夜登船', fastMode: false});
assert.ok(strictInst.includes('严格审稿') && !strictInst.includes('轻量快审'));

// 22. Multi-Agent fast critic (`check` flat string schema) formatter & criticFast config + routing
const flatCritic = ma.formatCriticOutput({
  structured: {
    findings: ['林岚右腕旧伤在中段提灯时未体现受力限制，建议改为左手持物。', '周伯现身时机略早，压缩了暗哨对峙张力。'],
    evidence: ['她反手推开锈铁门', '远处马灯晃过集装箱'],
    uncertainties: ['暗哨是否认识周伯？'],
  },
}, {mode: 'check', fallbackUsed: true});
assert.equal(flatCritic.issuesCount, 2);
assert.equal(flatCritic.mode, 'check');
assert.equal(flatCritic.hasNativeReview, false);
assert.equal(flatCritic.fallbackUsed, true);
assert.ok(flatCritic.memo.includes('已自动切换轻量快审（适配思考模型）'));
assert.ok(flatCritic.memo.includes('1. 林岚右腕旧伤在中段提灯时未体现受力限制'));
assert.ok(flatCritic.memo.includes('【原文线索】她反手推开锈铁门；远处马灯晃过集装箱'));
assert.ok(flatCritic.memo.includes('【待作者确认】暗哨是否认识周伯？'));

const fastCfgSaved = ma.saveConfig({...ma.defaultConfig(), criticFast: true});
assert.equal(ma.loadConfig().criticFast, true);
const criticFastModel = ma.resolveRoleModel('critic', {
  default_connection_id: 'c-default',
  connections: [
    {id: 'c-default', name: '默认模型', model: 'm-default'},
    {id: 'c-sem', name: '严格审稿模型', model: 'm-sem'},
    {id: 'c-chk', name: '轻量快审模型', model: 'm-chk'},
  ],
  task_connections: {semantic_review: 'c-sem', check: 'c-chk'},
}, {criticFast: true});
assert.equal(criticFastModel.label, '轻量快审模型（专用）');
const criticStrictModel = ma.resolveRoleModel('critic', {
  default_connection_id: 'c-default',
  connections: [
    {id: 'c-default', name: '默认模型', model: 'm-default'},
    {id: 'c-sem', name: '严格审稿模型', model: 'm-sem'},
    {id: 'c-chk', name: '轻量快审模型', model: 'm-chk'},
  ],
  task_connections: {semantic_review: 'c-sem', check: 'c-chk'},
}, {criticFast: false});
assert.equal(criticStrictModel.label, '严格审稿模型（专用）');
ma.saveConfig({...fastCfgSaved, criticFast: false});

// 23. Story Analytics: chapter metrics (words, paragraphs, Chinese/English dialogue %, tension) & book aggregates
const saStart = fullSource.indexOf('const MoyuStudioStoryAnalytics=(()=>{');
const saEnd = fullSource.indexOf('globalThis.MoyuStudioStoryAnalytics=MoyuStudioStoryAnalytics;');
assert.ok(saStart >= 0 && saEnd > saStart, 'MoyuStudioStoryAnalytics block missing');
const saSnippet = fullSource.slice(saStart, saEnd + 'globalThis.MoyuStudioStoryAnalytics=MoyuStudioStoryAnalytics;'.length);
const saSandbox = {globalThis: {}};
vm.runInNewContext(saSnippet, saSandbox);
const sa = saSandbox.globalThis.MoyuStudioStoryAnalytics;
assert.ok(sa && typeof sa.analyzeChapterMetrics === 'function');

const chDialogue = {
  id: 'sa-1',
  title: '第 1 章 码头对白',
  status: '完成',
  body: '林岚问：“今晚第七码头真的会停电吗？”\n\n大副笑答：「船票名单早就改了！」"别回头看。"',
};
const chAction = {
  id: 'sa-2',
  title: '第 2 章 暗哨反杀',
  status: '完成',
  body: '暗哨忽然暴露！黑影猛地冲出！\n\n刀光骤变！林岚反杀逼近，陷阱炸碎，血溅甲板，危机失控！\n\n警报响彻港口？退路已断！',
};
const chCalm = {
  id: 'sa-3',
  title: '第 3 章 晨港日常',
  status: '草稿',
  body: '清晨的海风吹过安静的木质长廊，远处的渔船缓缓靠岸，岸边商铺陆续支起帆布摊位整理昨日留下的货箱。\n\n茶馆老板擦拭着柜台上的青花茶壶，炉火慢慢烧开一壶淡水，街巷里的行人沿着石板路走向集市采购日用杂物。',
};
const chEmpty = {id: 'sa-4', title: '第 4 章 待写空白', status: '草稿', body: '   \n\n  '};

const mDialogue = sa.analyzeChapterMetrics(chDialogue, 0);
const mAction = sa.analyzeChapterMetrics(chAction, 1);
const mCalm = sa.analyzeChapterMetrics(chCalm, 2);
const mEmpty = sa.analyzeChapterMetrics(chEmpty, 3);

assert.equal(mDialogue.words, 42);
assert.equal(mDialogue.paragraphs, 2);
assert.equal(mDialogue.dialoguePct, 64);
assert.equal(mAction.paragraphs, 3);
assert.equal(mAction.dialoguePct, 0);
assert.equal(mCalm.paragraphs, 2);
assert.equal(mCalm.dialoguePct, 0);
assert.ok(mDialogue.dialoguePct > 60 && mCalm.dialoguePct === 0, 'High dialogue chapter must exceed pure narration chapter');
assert.ok(mAction.tension > mCalm.tension + 40, `Expected high tension (${mAction.tension}) >> calm tension (${mCalm.tension})`);
assert.equal(mEmpty.words, 0);
assert.equal(mEmpty.paragraphs, 0);
assert.equal(mEmpty.dialoguePct, 0);
assert.equal(mEmpty.tension, 0);

const bookStats = sa.computeBookAnalytics([chDialogue, chAction, chCalm, chEmpty]);
assert.equal(bookStats.chapters.length, 4);
assert.equal(bookStats.writtenCount, 3);
assert.equal(bookStats.completedCount, 2);
assert.equal(bookStats.totalWords, mDialogue.words + mAction.words + mCalm.words);
assert.equal(bookStats.avgWords, Math.round((mDialogue.words + mAction.words + mCalm.words) / 3));
assert.equal(bookStats.avgDialoguePct, Math.round((mDialogue.dialoguePct + mAction.dialoguePct + mCalm.dialoguePct) / 3));
assert.equal(bookStats.avgTension, Math.round((mDialogue.tension + mAction.tension + mCalm.tension) / 3));

// 24. Story Analytics: detectPacingAlerts (all 4 alert types + balanced empty result)
const flatLine = '清晨海风轻轻吹过安静的木质栈道，远处的商船缓缓停靠在港口边上，码头工人有条不紊地清点今日运抵的木箱与账册。';
const flatTalkLine = '林岚望着平静的港湾慢慢说道：“今天的货物清单已经全部核对完毕，下午我们按原计划去账房交接单据。”';
const alertBook = sa.computeBookAnalytics([
  {
    id: 'p1',
    title: '第 1 章 急促交锋',
    status: '完成',
    body: '“立刻撤离！暗哨已经暴露，前面有陷阱！”\n“退路被封，我们直接冲出去反杀！”\n'.repeat(4),
  },
  {
    id: 'p2',
    title: '第 2 章 漫长铺陈',
    status: '完成',
    body: flatLine.repeat(16),
  },
  {
    id: 'p3',
    title: '第 3 章 平静航行',
    status: '完成',
    body: (flatLine + flatTalkLine).repeat(9),
  },
  {
    id: 'p4',
    title: '第 4 章 港湾日常',
    status: '草稿',
    body: (flatLine + flatTalkLine).repeat(9),
  },
]);
const pacingAlerts = sa.detectPacingAlerts(alertBook);
const alertTypes = Array.from(pacingAlerts, a => a.type);
assert.ok(alertTypes.includes('short_chapter'), 'Should detect short_chapter');
assert.ok(alertTypes.includes('flat_stretch'), 'Should detect flat_stretch');
assert.ok(alertTypes.includes('dialogue_high'), 'Should detect dialogue_high');
assert.ok(alertTypes.includes('dialogue_low'), 'Should detect dialogue_low');
assert.equal(pacingAlerts.length, 4);
const alertByType = Object.fromEntries(Array.from(pacingAlerts, a => [a.type, a]));
assert.equal(alertByType.short_chapter.chapterId, 'p1');
assert.equal(alertByType.flat_stretch.chapterId, 'p4');
assert.equal(alertByType.dialogue_high.chapterId, 'p1');
assert.equal(alertByType.dialogue_low.chapterId, 'p2');
for (const a of pacingAlerts) {
  assert.ok(typeof a.chapterId === 'string' && a.chapterId.length > 0, `Alert ${a.type} missing chapterId`);
  assert.ok(typeof a.promptHint === 'string' && a.promptHint.trim().length > 0, `Alert ${a.type} missing promptHint`);
}

const balancedCalm = (flatLine + flatTalkLine).repeat(7);
const balancedTense = (flatLine + '林岚猛地拔出短刀逼近黑影，低吼道：“暗哨已经暴露，前面全是陷阱，大家立刻跟我冲出港口反杀突围！”').repeat(7);
const balancedAnalytics = sa.computeBookAnalytics([
  {id: 'b1', title: '第 1 章 铺垫', body: balancedCalm},
  {id: 'b2', title: '第 2 章 冲突', body: balancedTense},
  {id: 'b3', title: '第 3 章 过渡', body: balancedCalm},
  {id: 'b4', title: '第 4 章 高潮', body: balancedTense},
]);
assert.deepEqual(Array.from(sa.detectPacingAlerts(balancedAnalytics)), []);

// 25. Story Analytics: buildCharacterMatrix (filter non-characters, aliases, heat 0..4, desc sort, max 12, written-only absentStreak)
const matrixRecords = [
  {id: 'loc-1', type: '地点', name: '第七码头'},
  {id: 'item-1', type: '物品', name: '红泥钥匙'},
  {id: 'char-lin', type: '人物', name: '林岚', aliases: ['小岚', '阿岚']},
  {id: 'char-zhou', type: '角色', name: '周船长', aliases: '老周，老船长;船长伯'},
  {id: 'char-edge', type: '人物', name: '白鹭'},
  ...Array.from({length: 11}, (_, i) => ({id: `char-extra-${i + 1}`, type: '人物', name: `配角${i + 1}号`})),
];
const matrixChapters = [
  {
    id: 'mc1',
    title: '第 1 章',
    body: [
      '第七码头'.repeat(20),
      '红泥钥匙'.repeat(15),
      '林岚'.repeat(10),
      '小岚'.repeat(3),
      '阿岚'.repeat(2),
      '周船长老周',
      '白鹭'.repeat(6),
      ...Array.from({length: 11}, (_, i) => `配角${i + 1}号`.repeat(11 - i)),
    ].join(' '),
  },
  {
    id: 'mc2',
    title: '第 2 章',
    body: ['林岚'.repeat(7), '老船长'.repeat(3), '白鹭'.repeat(14)].join(' '),
  },
  {id: 'mc3', title: '第 3 章（空白占位）', body: '   \n  '},
  {id: 'mc4', title: '第 4 章', body: '白鹭走进长廊，配角1号在远处观望。'},
  {id: 'mc5', title: '第 5 章', body: '夜色沉沉，配角1号留在甲板值守。'},
  {id: 'mc6', title: '第 6 章（空白占位）', body: ''},
];
const charMatrix = sa.buildCharacterMatrix(matrixChapters, matrixRecords);
assert.equal(charMatrix.rows.length, 12, 'Character matrix must cap at 12 rows');
assert.ok(!charMatrix.rows.some(r => r.name === '第七码头' || r.name === '红泥钥匙'), 'Non-character records must be filtered out');
for (let i = 1; i < charMatrix.rows.length; i++) {
  assert.ok(
    charMatrix.rows[i - 1].totalMentions >= charMatrix.rows[i].totalMentions,
    'Character rows must be sorted by totalMentions descending',
  );
}
const linRow = charMatrix.rows.find(r => r.id === 'char-lin');
const zhouRow = charMatrix.rows.find(r => r.id === 'char-zhou');
const edgeRow = charMatrix.rows.find(r => r.id === 'char-edge');
assert.ok(linRow && zhouRow && edgeRow);
assert.deepEqual(Array.from(linRow.aliases), ['小岚', '阿岚']);
assert.equal(linRow.totalMentions, 22);
assert.equal(linRow.appearedChapters, 2);
assert.equal(linRow.cells[0].count, 15);
assert.equal(linRow.cells[0].heat, 4);
assert.equal(linRow.cells[1].count, 7);
assert.equal(linRow.cells[1].heat, 3);
assert.equal(linRow.cells[2].count, 0);
assert.equal(linRow.cells[2].heat, 0);
assert.equal(linRow.lastAppearedIndex, 1);
assert.equal(linRow.absentStreak, 2, 'Empty chapters (mc3, mc6) must not count toward absentStreak');

assert.deepEqual(Array.from(zhouRow.aliases), ['老周', '老船长', '船长伯']);
assert.equal(zhouRow.totalMentions, 5);
assert.equal(zhouRow.cells[0].count, 2);
assert.equal(zhouRow.cells[0].heat, 1);
assert.equal(zhouRow.cells[1].count, 3);
assert.equal(zhouRow.cells[1].heat, 2);
assert.equal(zhouRow.lastAppearedIndex, 1);
assert.equal(zhouRow.absentStreak, 2);

assert.equal(edgeRow.cells[0].count, 6);
assert.equal(edgeRow.cells[0].heat, 2);
assert.equal(edgeRow.cells[1].count, 14);
assert.equal(edgeRow.cells[1].heat, 3);
assert.equal(edgeRow.cells[3].count, 1);
assert.equal(edgeRow.cells[3].heat, 1);
assert.equal(edgeRow.lastAppearedIndex, 3);
assert.equal(edgeRow.absentStreak, 1);

const unseenMatrix = sa.buildCharacterMatrix(
  [{id: 'u1', title: '第 1 章', body: '海面起雾。'}],
  [{id: 'unseen', type: '人物', name: '隐者'}],
);
assert.equal(unseenMatrix.rows[0].lastAppearedIndex, -1);
assert.equal(unseenMatrix.rows[0].absentStreak, 0);

// 26. Story Analytics: findMissingCharacters & composeMissingCharacterPrompt
const missingMatrix = sa.buildCharacterMatrix(
  [
    {id: 'f1', title: '第 1 章 起航', body: '沈青出现三次：沈青、沈青。陈大副在旁。路人甲路过。主角林岚登船。刚离场者挥手。'},
    {id: 'f2', title: '第 2 章 夜雾', body: '陈大副递来罗盘，刚离场者记下航向。'},
    {id: 'f3', title: '第 3 章 暗礁', body: '主角林岚掌舵，刚离场者观察海图。'},
    {id: 'f4', title: '第 4 章 孤岛', body: '船队靠岸补给淡水。'},
    {id: 'f5', title: '第 5 章 暗潮再起', body: '主角林岚发现旧账本的缺页。'},
    {id: 'f6', title: '第 6 章 空白草稿', body: '  '},
  ],
  [
    {id: 'c-shen', type: '人物', name: '沈青'},
    {id: 'c-chen', type: '人物', name: '陈大副'},
    {id: 'c-passer', type: '人物', name: '路人甲'},
    {id: 'c-never', type: '人物', name: '未登场者'},
    {id: 'c-hero', type: '人物', name: '主角林岚'},
    {id: 'c-recent', type: '人物', name: '刚离场者'},
  ],
);
const missingList = sa.findMissingCharacters(missingMatrix);
assert.deepEqual(Array.from(missingList, r => r.name), ['沈青', '陈大副']);
assert.equal(missingList[0].totalMentions, 3);
assert.equal(missingList[0].absentStreak, 4);
assert.equal(missingList[1].totalMentions, 2);
assert.equal(missingList[1].absentStreak, 3);
const missingPrompt = sa.composeMissingCharacterPrompt(missingList[0], '第 5 章 暗潮再起');
assert.ok(missingPrompt.includes('沈青'));
assert.ok(missingPrompt.includes('连续 4 个已写章节'));
assert.ok(missingPrompt.includes('第 5 章 暗潮再起'));

// 27. Multi-Agent computePipelineSteps: 5-step relay track across all workflow states
const stepStates = steps => Array.from(steps, s => s.state);

const stepsIdle = ma.computePipelineSteps({
  sess: {roles: {lore: {state: 'idle'}, planner: {state: 'idle'}, writer: {state: 'idle'}, critic: {state: 'idle'}}},
  bodyChars: 0,
  hasReadyDraft: false,
  chapter: {status: '草稿'},
});
assert.equal(stepsIdle.length, 5);
assert.deepEqual(Array.from(stepsIdle, s => s.id), ['lore', 'planner', 'writer', 'critic', 'finish']);
assert.deepEqual(Array.from(stepsIdle, s => s.num), [1, 2, 3, 4, 5]);
assert.deepEqual(stepStates(stepsIdle), ['pending', 'pending', 'pending', 'pending', 'pending']);
assert.equal(stepsIdle[2].label, '执笔成文');
assert.equal(stepsIdle[4].label, '归档下一章');

const stepsWriterRunning = ma.computePipelineSteps({
  sess: {roles: {lore: {state: 'done'}, planner: {state: 'done'}, writer: {state: 'running'}, critic: {state: 'idle'}}},
  bodyChars: 0,
  hasReadyDraft: false,
  chapter: {status: '草稿'},
});
assert.deepEqual(stepStates(stepsWriterRunning), ['done', 'done', 'active', 'pending', 'pending']);

const stepsReadyDraft = ma.computePipelineSteps({
  sess: {roles: {lore: {state: 'done'}, planner: {state: 'done'}, writer: {state: 'done'}, critic: {state: 'idle'}}},
  bodyChars: 120,
  hasReadyDraft: true,
  chapter: {status: '草稿'},
});
assert.deepEqual(stepStates(stepsReadyDraft), ['done', 'done', 'active', 'pending', 'pending']);
assert.equal(stepsReadyDraft[2].label, '待采纳成稿');

const stepsAdopted = ma.computePipelineSteps({
  sess: {roles: {lore: {state: 'done'}, planner: {state: 'done'}, writer: {state: 'done'}, critic: {state: 'idle'}}},
  bodyChars: 1600,
  hasReadyDraft: false,
  chapter: {status: '草稿'},
});
assert.deepEqual(stepStates(stepsAdopted), ['done', 'done', 'done', 'pending', 'active']);
assert.equal(stepsAdopted[2].label, '执笔成文');
assert.equal(stepsAdopted[4].label, '归档下一章');

const stepsExistingBody = ma.computePipelineSteps({
  sess: {roles: {lore: {state: 'idle'}, planner: {state: 'idle'}, writer: {state: 'idle'}, critic: {state: 'idle'}}},
  bodyChars: 600,
  hasReadyDraft: false,
  chapter: {status: '草稿'},
});
assert.deepEqual(stepStates(stepsExistingBody), ['pending', 'pending', 'done', 'pending', 'active']);

const stepsArchived = ma.computePipelineSteps({
  sess: {roles: {lore: {state: 'done'}, planner: {state: 'done'}, writer: {state: 'done'}, critic: {state: 'done'}}},
  bodyChars: 1600,
  hasReadyDraft: false,
  chapter: {status: '完成'},
});
assert.deepEqual(stepStates(stepsArchived), ['done', 'done', 'done', 'done', 'done']);
// 手动标完成不保证归档快照已写入。阶段指示器只报告已知的章节状态。
assert.equal(stepsArchived[4].label, '本章已标完成');
assert.equal(stepsExistingBody[4].label, '归档下一章');

const stepsError = ma.computePipelineSteps({
  sess: {roles: {lore: {state: 'done'}, planner: {state: 'error'}, writer: {state: 'error'}, critic: {state: 'error'}}},
  bodyChars: 0,
  hasReadyDraft: false,
  chapter: {status: '草稿'},
});
assert.deepEqual(stepStates(stepsError), ['done', 'error', 'error', 'error', 'pending']);

// 28. Complete exports check for MoyuStudioStoryAnalytics & MoyuStudioMultiAgent.computePipelineSteps
for (const fnName of [
  'analyzeChapterMetrics',
  'computeBookAnalytics',
  'detectPacingAlerts',
  'buildCharacterMatrix',
  'findMissingCharacters',
  'composeMissingCharacterPrompt',
]) {
  assert.equal(typeof saSandbox.globalThis.MoyuStudioStoryAnalytics[fnName], 'function', `Missing export MoyuStudioStoryAnalytics.${fnName}`);
}
assert.equal(typeof maSandbox.globalThis.MoyuStudioMultiAgent.computePipelineSteps, 'function', 'Missing export MoyuStudioMultiAgent.computePipelineSteps');

// 辅助加载器：抽取 author-workspace.js 中独立 IIFE 引擎
function loadEngine(name, extraGlobals = {}) {
  const start = fullSource.indexOf(`const ${name}=(()=>{`);
  const endTag = `globalThis.${name}=${name};`;
  const end = fullSource.indexOf(endTag);
  assert.ok(start >= 0 && end > start, `${name} block missing in frontend/candidate-review.js`);
  const store = new Map();
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  const sb = {
    globalThis: {},
    localStorage,
    requestedProject: 'unit-proj-1',
    TextEncoder,
    Uint8Array,
    Uint32Array,
    DataView,
    ...extraGlobals,
  };
  vm.runInNewContext(fullSource.slice(start, end + endTag.length), sb);
  return {api: sb.globalThis[name], sandbox: sb};
}

// 29. MoyuStudioTypesetter：一键中文小说排版（段首两格缩进、空行清理、弯引号、省略号与分隔线跳过）
const {api: typesetter} = loadEngine('MoyuStudioTypesetter');
const messyBody = '  林深推开门，低声说"你终于来了..."   \n\n\n\n> 引用段落不缩进\n***\n\t窗外风雨--大作。  \n\n';
const formattedBody = typesetter.formatNovelBody(messyBody);
assert.equal(
  formattedBody,
  '\u3000\u3000林深推开门，低声说“你终于来了……”\n\n> 引用段落不缩进\n***\n\u3000\u3000窗外风雨——大作。',
);

// 30. MoyuStudioTypesetter：单章目标字数边界钳制与读写持久化
assert.equal(typesetter.getChapterGoal('p-goal'), 3000);
assert.equal(typesetter.setChapterGoal(4500, 'p-goal'), 4500);
assert.equal(typesetter.getChapterGoal('p-goal'), 4500);
assert.equal(typesetter.setChapterGoal(50, 'p-goal'), 300);
assert.equal(typesetter.setChapterGoal(999999, 'p-goal'), 50000);

// 31. MoyuStudioPublisher：网文平台纯享投稿正文（去 Markdown 标记、段首全角两格缩进、净字数）
const {api: publisher} = loadEngine('MoyuStudioPublisher');
const platformRes = publisher.toPlatformPlainText({
  title: '第一章 雨夜来客',
  body: '# 标题\n\n**林深**推开铁门。\n\n> 雨水砸在铁皮上。\n\n***\n\n无人应答。',
}, {includeTitle: true, indent: true});
assert.ok(platformRes.text.startsWith('第一章 雨夜来客\n\n\u3000\u3000标题'));
assert.ok(!platformRes.text.includes('**'));
assert.ok(platformRes.text.includes('\u3000\u3000林深推开铁门。'));
assert.ok(platformRes.text.includes('* * *'));
assert.equal(platformRes.paragraphCount, 5);
assert.ok(platformRes.netChars > 10);

// 32. MoyuStudioPublisher：纯前端 TXT / DOCX / 分章 ZIP 生成（校验合法 ZIP 头 PK\x03\x04）
const fullTxt = publisher.buildFullTxt({title: '雾港迷案', summary: '雨夜悬疑长篇'}, [
  {title: '第一章 雾港', body: '钟声响起。'},
  {title: '第二章 暗巷', body: '脚步声逼近。'},
]);
assert.ok(fullTxt.includes('《雾港迷案》') && fullTxt.includes('\u3000\u3000钟声响起。'));
const docxBytes = publisher.buildClientDocxBytes({title: '雾港迷案', summary: '简介'}, [{title: '第一章', body: '雾气弥漫。'}]);
assert.equal(docxBytes[0], 0x50);
assert.equal(docxBytes[1], 0x4b);
assert.equal(docxBytes[2], 0x03);
assert.equal(docxBytes[3], 0x04);
assert.ok(Buffer.from(docxBytes).toString('utf8').includes('word/document.xml'));
const zipBytes = publisher.buildClientChapterZipBytes({title: '雾港迷案'}, [{title: '第一章 雾港', body: '雾气弥漫。'}]);
assert.equal(zipBytes[0], 0x50);
assert.equal(zipBytes[1], 0x4b);
assert.ok(Buffer.from(zipBytes).toString('utf8').includes('000_目录清单.txt'));

// 33. MoyuStudioSensitiveCheck：内置敏感词与作者自定义关注词双层检出与位置准确
const {api: sensitive} = loadEngine('MoyuStudioSensitiveCheck');
const customSaved = sensitive.saveCustomWords(['旧禁词', '旧禁词', '口癖词'], 'p-sens');
assert.deepEqual(Array.from(customSaved), ['旧禁词', '口癖词']);
const sensHits = sensitive.scanText('正文正常内容，这里出现加微信号和旧禁词两处。', customSaved);
assert.equal(sensHits.length, 2);
assert.equal(sensHits[0].word, '加微信号');
assert.equal(sensHits[1].word, '旧禁词');
assert.equal(sensHits[1].level, 'custom');

// 34. MoyuStudioNameGen：六大题材确定性起名器（去重、数量准确、同种子可复现）
const {api: nameGen} = loadEngine('MoyuStudioNameGen');
assert.equal(Object.keys(nameGen.BANKS).length, 6);
const namesA = nameGen.generate('modern_male', 12, 20261130);
const namesB = nameGen.generate('modern_male', 12, 20261130);
assert.equal(namesA.length, 12);
assert.deepEqual(Array.from(namesA), Array.from(namesB));
const sectNames = nameGen.generate('sect_skill', 8, 99);
assert.equal(sectNames.length, 8);
assert.equal(new Set(sectNames).size, 8);

// 35. MoyuStudioRecycleCache：回收站本地缓存增删
const {api: recycleCache} = loadEngine('MoyuStudioRecycleCache', {MoyuStudioTypesetter: typesetter});
recycleCache.rememberChapter({id: 'ch-del-1', title: '废稿章', body: '正文内容'});
recycleCache.rememberRecord({id: 'rec-del-1', type: '人物', name: '旧角色'});
assert.equal(recycleCache.read().chapters.length, 1);
assert.equal(recycleCache.read().records.length, 1);
recycleCache.forgetChapter('ch-del-1');
recycleCache.forgetRecord('rec-del-1');
assert.equal(recycleCache.read().chapters.length, 0);
assert.equal(recycleCache.read().records.length, 0);

// 36. MoyuStudioVoiceProfile：代表作样本句长/段长/对话占比分析
const {api: voice} = loadEngine('MoyuStudioVoiceProfile');
const sampleStats = voice.analyzeStyleSample('“别回头。”林深压低声音。\n\n铁门缓缓合拢。“钥匙在谁手里？”他问。');
assert.ok(sampleStats.chars > 20);
assert.ok(sampleStats.avgSentenceLen > 0 && sampleStats.avgSentenceLen <= 20);
assert.ok(sampleStats.dialogueRatio >= 30);
assert.ok(sampleStats.tags.length >= 2);

// 37. MoyuStudioVoiceProfile：24 条去 AI 味套话黑名单扫描与自定义禁用词
const savedVoice = voice.saveProfile({
  sampleText: '雨砸在青石上，他没回头，只把火柴划亮。',
  antiAiEnabled: true,
  customBanned: ['微微一笑'],
  styleNote: '克制冷峻，少用心理总结',
});
const clicheRes = voice.scanCliches('他嘴角勾起一抹弧度，眼神微眯，空气仿佛凝固，最后微微一笑。', savedVoice);
assert.equal(clicheRes.total, 4);
assert.ok(clicheRes.hits.some(h => h.phrase === '嘴角勾起一抹'));
assert.ok(clicheRes.hits.some(h => h.phrase === '微微一笑'));

// 38. MoyuStudioVoiceProfile：文风锚定指令自动生成与长度上限校验
const directive = voice.buildStyleDirective(savedVoice);
assert.ok(directive.includes('【个人文风样本锚定】'));
assert.ok(directive.includes('【去AI味禁词】'));
assert.ok(directive.includes('【笔法铁律】'));
assert.ok(directive.length <= 650);

// 39. MoyuStudioBatchRunner：多章连写队列创建、单章状态流转与进度汇总
const {api: batchRunner} = loadEngine('MoyuStudioBatchRunner');
let q = batchRunner.createQueue([
  {id: 'b1', title: '第1章'},
  {id: 'b2', title: '第2章'},
  {id: 'b3', title: '第3章'},
]);
assert.equal(q.items.length, 3);
q = batchRunner.updateItem(q, 'b1', {status: 'done', writerChars: 2800, aiRunId: 'run-1'});
q = batchRunner.updateItem(q, 'b2', {status: 'error', error: '超时'});
const qSum = batchRunner.summarize(q);
assert.equal(qSum.total, 3);
assert.equal(qSum.done, 1);
assert.equal(qSum.failed, 1);
assert.equal(qSum.pending, 1);
assert.equal(qSum.totalWords, 2800);

// 40. MoyuStudioBatchExtract：从章节正文自动提炼人物/地点/物品并排除停用词与已入库设定
const {api: batchExtract} = loadEngine('MoyuStudioBatchExtract');
const batchExtracted = batchExtract.extractCandidatesFromChapters([
  {
    title: '第一章 雾港',
    body: '沈清晏低声道：“东西在《海图残卷》里。”\n他们走进青石码头，周船长问道：“今晚开船吗？”\n沈清晏冷笑道：“当然。”\n林岚说道：“我早就入库了。”',
  },
], [{name: '林岚', aliases: []}]);
assert.ok(batchExtracted.some(x => x.name === '沈清晏' && x.type === '人物' && x.count === 2));
assert.ok(batchExtracted.some(x => x.name === '周船长' && x.type === '人物'));
assert.ok(batchExtracted.some(x => x.name === '海图残卷' && x.type === '物品'));
assert.ok(batchExtracted.some(x => x.name === '青石码头' && x.type === '地点'));
assert.ok(!batchExtracted.some(x => x.name === '林岚'), 'Already existing record must be deduplicated');
assert.ok(!batchExtracted.some(x => x.name === '他们'), 'Stopword pronouns must be excluded');

// 41. MoyuStudioVolumeRecap：分卷前情滚动摘要汇总
const {api: volRecap} = loadEngine('MoyuStudioVolumeRecap', {MoyuStudioTypesetter: typesetter});
const digestRes = volRecap.buildVolumeDigest(
  {id: 'vol-1', title: '第一卷 雾港暗潮', chapters: [{title: '第1章 起航'}]},
  [
    {id: 'c1', volume_id: 'vol-1', title: '第1章 起航', recap: '林深登上旧货轮并拿到红泥钥匙。', hook: '船舱底传来敲击声', body: '夜雨倾盆。'},
    {id: 'c2', volume_id: 'vol-2', title: '第2章 他卷', recap: '另一卷内容', body: '不该混入第一卷'},
  ],
);
assert.equal(digestRes.matchedCount, 1);
assert.ok(digestRes.digest.includes('第一卷 雾港暗潮'));
assert.ok(digestRes.digest.includes('林深登上旧货轮并拿到红泥钥匙'));
assert.ok(!digestRes.digest.includes('另一卷内容'));

const volRecapScope = {id: 'v1', fallbackAll: true, chapters: [
  {id: 'plan-a', title: '同名', chapter_id: 'linked'}, {id: 'plan-b', title: '同名'},
]};
const linkedDigest = volRecap.buildVolumeDigest(volRecapScope, [
  {id:'elsewhere', volume_id:'v2', title:'同名', plan_id:'plan-b', body:'他卷正文'},
  {id:'unknown', title:'同名', body:'无指向'},
  {id:'linked', title:'改名后', body:'明确绑定'},
  {id:'stale', plan_id:'plan-a', body:'旧关联'},
  {id:'planned', plan_id:'plan-b', body:'待归卷'},
]);
assert.equal(linkedDigest.matchedCount, 2);
assert.match(linkedDigest.digest,/明确绑定/);
assert.match(linkedDigest.digest,/待归卷/);
assert.doesNotMatch(linkedDigest.digest,/他卷正文|无指向|旧关联/);
for (const chapter of [{volume_id:'v2'}, {volume_title:'待核对'}, {plan_id:'other-plan'}]) {
  assert.equal(volRecap.buildVolumeDigest(volRecapScope, [chapter]).matchedCount, 0);
}
assert.equal(volRecap.buildVolumeDigest({id:'v1',fallbackAll:true}, [{id:'legacy',body:'旧稿'}]).matchedCount,1);

// 42. MoyuStudioGlobalReplace：全书跨章查找替换预览与标题计数
const {api: globalReplace} = loadEngine('MoyuStudioGlobalReplace');
const repPreview = globalReplace.previewReplace([
  {id: 'r1', title: '第一章 遇见沈旧名', body: '沈旧名看着怀表，沈旧名沉默了。'},
  {id: 'r2', title: '第二章 雾夜', body: '没有命中。'},
  {id: 'r3', title: '第三章 重逢', body: '远处的沈旧名挥了挥手。'},
], '沈旧名', '沈清晏', {includeTitles: true});
assert.equal(repPreview.matches.length, 2);
assert.equal(repPreview.totalReplacements, 4);
assert.equal(repPreview.matches[0].count, 3);
assert.equal(repPreview.matches[1].count, 1);

// 43. MoyuStudioBookWizard 专业立项字典与规范化：频道/12大题材/无限流与系统流/5种第一第三人称/全书预计章节计算
assert.equal(wizard.CHANNELS.length, 5);
assert.equal(wizard.GENRES.length, 12);
assert.ok(wizard.TROPES.includes('无限流') && wizard.TROPES.includes('系统流') && wizard.TROPES.includes('规则怪谈'));
assert.equal(wizard.POVS.length, 5);
assert.ok(wizard.POVS.some(p => p.id === 'first_person') && wizard.POVS.some(p => p.id === 'third_limited'));
assert.equal(wizard.TOTAL_SCALES.length, 5);
const normSpec = wizard.normalizeSpec({
  channel: 'suspense',
  genre: '诸天无限',
  tropes: ['无限流', '系统流', '规则怪谈', '苟道长生', '幕后黑手'],
  goldenFinger: '每通关一个规则副本可掠夺一条隐藏词条',
  pov: 'first_person',
  totalChapters: 360,
  totalVolumes: 6,
  wordsPerChapter: 3000,
  protagonistName: '林烬',
  archetype: '高智商布局',
  romance: '无CP搞事业',
  pacing: '黄金三章快爽强钩子',
  hint: '开局误入午夜末班地铁',
});
assert.equal(normSpec.tropes.length, 4, 'Tropes must cap at 4 unique tags');
assert.equal(normSpec.totalWords, 1080000);
assert.equal(normSpec.povLabel, '第一人称主视角');
assert.ok(wizard.formatBookScaleSummary(normSpec).includes('360 章'));
assert.ok(wizard.formatBookScaleSummary(normSpec).includes('108 万字'));
assert.equal(wizard.formatPovLabel('林烬', 'first_person'), '林烬（第一人称「我」）');
assert.ok(wizard.suggestTitles('诸天无限', ['无限流', '系统流']).length >= 4);

// 44. MoyuStudioBookWizard：立项参数完整注入方向构思、四步规划契约与离线骨架
const dirPrompt = wizard.buildDirectionPrompt('无限回廊', normSpec);
assert.ok(dirPrompt.includes('无限流') && dirPrompt.includes('系统流'));
assert.ok(dirPrompt.includes('第一人称主视角'));
assert.ok(dirPrompt.includes('360 章') && dirPrompt.includes('林烬'));
const planInit = wizard.buildPlanningInitial('无限回廊', '主角林烬被拉入规则副本', normSpec, {volumes: 1, chapters_per_volume: 10, scenes_per_chapter: 2});
assert.ok(planInit.contract.includes('第一人称主视角') && planInit.contract.includes('无限流 + 系统流'));
assert.ok(planInit.contract.includes('360 章') && planInit.contract.includes('先精细展开开局前 10 章细纲'));
const specOffDirs = wizard.buildOfflineDirections('无限回廊', normSpec.genre, normSpec.hint, normSpec);
assert.ok(specOffDirs[0].premise.includes('无限流') && specOffDirs[0].premise.includes('第一人称主视角'));
assert.equal(specOffDirs[0].protagonist, '林烬');
const specOffBp = wizard.buildOfflineBlueprint({
  title: '无限回廊',
  genre: normSpec.genre,
  direction: specOffDirs[0],
  counts: {volumes: 1, chapters_per_volume: 3, scenes_per_chapter: 2},
  spec: normSpec,
});
assert.equal(specOffBp.volumes[0].chapters.length, 3);
assert.equal(specOffBp.volumes[0].chapters[0].pov, '林烬（第一人称「我」）');

// 45. MoyuStudioBookWizard：自动生成立项规则卡且绝不把“我/你”误抽为人物卡
const specCards = wizard.extractStarterRecords(
  {
    premise: '主角林烬闯关求生',
    volumes: [{
      chapters: [{
        title: '第 1 章 末班车',
        goal: '活着下车',
        pov: '我（第一人称）',
        scenes: [{title: '进站', goal: '读守则', pov: '林烬（第一人称「我」）', location: '零号中转站'}],
      }],
    }],
  },
  [],
  specOffDirs[0],
  {...normSpec, bookTitle: '无限回廊'},
);
assert.ok(specCards.some(r => r.type === '人物' && r.name === '林烬'));
assert.ok(!specCards.some(r => r.name === '我' || r.name === '第一人称'), 'Pronouns must never become character cards');
assert.ok(specCards.some(r => r.type === '规则' && r.name.includes('立项档案') && r.description.includes('第一人称主视角')));

// 46. MoyuStudioVoiceProfile.buildStyleDirective 自动联动当前作品已保存的开书立项叙事铁律
const memStore = new Map();
const linkedLs = {
  getItem: k => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => memStore.set(k, String(v)),
};
const wizLinked = loadEngine('MoyuStudioBookWizard', {localStorage: linkedLs, requestedProject: 'proj-pov-1'});
wizLinked.api.saveBookSpec('proj-pov-1', normSpec);
const voiceLinked = loadEngine('MoyuStudioVoiceProfile', {
  localStorage: linkedLs,
  requestedProject: 'proj-pov-1',
  MoyuStudioBookWizard: wizLinked.api,
});
const combinedDirective = voiceLinked.api.buildStyleDirective({sampleText: '', styleNote: '短句收尾', antiAiEnabled: true, customBanned: []});
assert.ok(combinedDirective.includes('【叙事人称铁律】') && combinedDirective.includes('第一人称'), 'Saved POV must inject into writer directive');
assert.ok(combinedDirective.includes('无限流') && combinedDirective.includes('系统流'), 'Saved tropes must inject into writer directive');
assert.ok(combinedDirective.length <= 780);

// 47. MoyuStudioBookWizard.resolveWizardMaxTokens：首轮 32768 / 扩容 64000 / 兼容降级 8192 与 4096
assert.equal(wizard.resolveWizardMaxTokens(0), 32768);
assert.equal(wizard.resolveWizardMaxTokens(0, 12000), 32768);
assert.equal(wizard.resolveWizardMaxTokens(0, 48000), 48000);
assert.equal(wizard.resolveWizardMaxTokens(1), 64000);
assert.equal(wizard.resolveWizardMaxTokens(-1), 8192);
assert.equal(wizard.resolveWizardMaxTokens(-2), 4096);

// 48. MoyuStudioBookWizard.buildDirectionPrompt & buildPlanningInitial：彻底解除人为字数枷锁，不压缩模型发挥
const stdDirPrompt = wizard.buildDirectionPrompt('笑傲京华', normSpec);
assert.ok(stdDirPrompt.startsWith('【开书立项构思】'));
assert.ok(!stdDirPrompt.includes('950 字以内') && !stdDirPrompt.includes('60～100 字'), 'Must not impose artificial word-count caps');
assert.ok(stdDirPrompt.includes('无需刻意压缩字数'));
const compactDirPrompt = wizard.buildDirectionPrompt('笑傲京华', normSpec, {compact: true});
assert.ok(!compactDirPrompt.includes('总字数≤600字') && compactDirPrompt.includes('凝练清晰'));
const planInitUncapped = wizard.buildPlanningInitial('笑傲京华', '测试前提', normSpec, {volumes: 1, chapters_per_volume: 10});
assert.ok(!planInitUncapped.contract.includes('55 字内') && !planInitUncapped.contract.includes('45 字内'), 'Planning contract must not cap chapter/scene word counts');

// 49. MoyuStudioBookWizard.salvageTruncatedDirections：还原用户真实 deepseek-flash 半截 JSON，100% 无损抢救已完整方向
const realTruncatedJson = '{"directions":[{"name":"方向一·债簿长生：李长生在\\"笑傲京华\\"的华山外门当柴房杂役，靠面板加点续命","cost":"每次加点必须挑选替死者，算错一次反噬落到身边活人。","surprise":"第三章结尾，陈七的墓碑上刻的却是李长生自己的名字。","foreshadowing":"面板落款笔迹竟是主角自己的字。"},{"name":"方向二·万死模拟：李长生靠死法模拟器把死亡当成免费排练，用上万次预演堆出一条';
const salvaged = wizard.salvageTruncatedDirections(realTruncatedJson, '笑傲京华', '玄幻修仙', '', normSpec);
assert.equal(salvaged.recoveredCount, 1, 'Should cleanly recover the 1 completed direction object before truncation');
assert.equal(salvaged.directions.length, 3, 'Should pad to 3 selectable cards');
assert.equal(salvaged.directions[0].title, '方向一·债簿长生');
assert.ok(salvaged.directions[0].premise.includes('面板加点续命'));
assert.ok(salvaged.directions[0].conflict.includes('替死者'));
assert.ok(salvaged.directions[0].hook.includes('陈七的墓碑'));
assert.equal(salvaged.directions[1].tag, '补充备选方案');

// 50. MoyuStudioModelCapabilities：1M 模型自动识别（deepseek-flash / 私有 1M 后缀）与未知桩模型隔离
const capStart = fullSource.indexOf('const MoyuStudioModelCapabilities=(()=>{');
const capEndMarker = 'globalThis.MoyuStudioModelCapabilities=MoyuStudioModelCapabilities;';
const capEnd = fullSource.indexOf(capEndMarker);
assert.ok(capStart >= 0 && capEnd > capStart, 'MoyuStudioModelCapabilities block missing');
const capSandbox = {globalThis: {}, authorSettings: null, requestedProject: 'default-project', aiStatus: null};
vm.runInNewContext(fullSource.slice(capStart, capEnd + capEndMarker.length), capSandbox);
const capsApi = capSandbox.globalThis.MoyuStudioModelCapabilities;
assert.ok(capsApi, 'MoyuStudioModelCapabilities must be exported');
const dsFlash = capsApi.resolve('deepseek-flash', 'https://api.deepseek.com');
assert.equal(dsFlash.known, true);
assert.equal(dsFlash.contextWindow, 1000000);
assert.equal(dsFlash.maxOutputTokens, 64000);
assert.equal(dsFlash.contextLabel, '1M');
assert.equal(dsFlash.retrievalProfile.max_tokens, 2400000);
assert.equal(dsFlash.retrievalProfile.recent_window, 60);
assert.equal(dsFlash.retrievalProfile.chapter_top_k, 180);

const custom1M = capsApi.resolve('my-gateway-1m');
assert.equal(custom1M.known, true);
assert.equal(custom1M.contextWindow, 1000000);

const unknownFixture = capsApi.resolve('fixture-unknown-model');
assert.equal(unknownFixture.known, false);
assert.equal(unknownFixture.retrievalProfile.max_tokens, 24000);

// 51. MoyuStudioBookWizard.resolveWizardMaxTokens：接入 1M/64K 模型时首轮直接放开 64000，不压抑思考
assert.equal(wizard.resolveWizardMaxTokens(0, 3000, dsFlash), 64000);
assert.equal(wizard.resolveWizardMaxTokens(0, 0, {maxOutputTokens: 100000}), 100000);

// 52. 毒舌主编轻量快审不再强压「60 字以内」
const fastCriticPrompt = ma.composeCriticInstruction({preset: null, chapterTitle: '第1章', fastMode: true});
assert.ok(!fastCriticPrompt.includes('60 字以内'), 'Fast critic must not impose 60-char artificial cap');

// 53. MoyuStudioBookWizard.recommendConceptionPreset：按频道/题材/流派精准推荐商业立项预设
assert.equal(wizard.recommendConceptionPreset({channel: 'suspense', genre: '诸天无限', tropes: ['规则怪谈']}), 'mystery-rule-closedloop');
assert.equal(wizard.recommendConceptionPreset({channel: 'female', genre: '古言宫斗', tropes: []}), 'jinjiang-tension-cast');
assert.equal(wizard.recommendConceptionPreset({channel: 'male', genre: '历史架空', tropes: ['硬核智斗权谋']}), 'historical-grit-strategy');
assert.equal(wizard.recommendConceptionPreset({channel: 'male', genre: '都市异能', tropes: ['系统流']}), 'fanqie-golden3-hook');
assert.equal(wizard.recommendConceptionPreset({channel: 'male', genre: '玄幻修仙', tropes: []}), 'qidian-platinum-pitch');

// 54. MoyuStudioBookWizard.composeConceptionPreview：完整拼装 System + User 立项提示词预览（含空书名自动拟名提示）
const previewBlankTitle = wizard.composeConceptionPreview({
  title: '',
  seedIdea: '末班地铁驶入零号环线，广告牌变成致命守则',
  spec: normSpec,
  systemPrompt: '你是商业总编',
  stagePrompt: '请构思三套商业内投方案',
});
assert.equal(previewBlankTitle.system, '你是商业总编');
assert.ok(previewBlankTitle.user.includes('由 AI 拟定 3 个高点击商业书名'));
assert.ok(previewBlankTitle.user.includes('末班地铁驶入零号环线'));
assert.ok(previewBlankTitle.user.includes('第一人称主视角'));

// 55. v34 多平台词典与一句话自动识别（番茄/起点/晋江/七猫/飞卢）+ 3000 字点子零截断 + 番茄默认 2000 字短章
assert.equal(wizard.PLATFORMS.length, 5);
assert.equal(wizard.detectPlatformFromText('我想写一本去番茄发书的都市高武爽文'), 'fanqie');
assert.equal(wizard.detectPlatformFromText('准备去晋江发古言权谋双强'), 'jinjiang');
assert.equal(wizard.detectPlatformFromText('去起点发一本慢热修仙长篇'), 'qidian');
const longHintText = '去番茄发书的都市高武：' + '测试长点子'.repeat(240);
const fanqieAutoSpec = wizard.normalizeSpec({genre: '都市异能', hint: longHintText});
assert.equal(fanqieAutoSpec.platform, 'fanqie');
assert.equal(fanqieAutoSpec.wordsPerChapter, 2000, 'Fanqie must default to 2000 words/chapter');
assert.ok(fanqieAutoSpec.hint.length > 1000, 'Hint must not truncate silently at 400 chars');
assert.equal(wizard.recommendConceptionPreset({genre: '玄幻修仙', hint: '打算去番茄发书'}), 'fanqie-golden3-hook');
assert.equal(wizard.recommendConceptionPreset({platform: 'fanqie', genre: '玄幻修仙'}), 'fanqie-golden3-hook');

// 56. v34 番茄爆款长书名生成与禁用 AI 烂大街人名清扫
const fanqieTitles = wizard.suggestTitles('都市异能', ['面板加点'], 'fanqie');
assert.ok(fanqieTitles.length >= 4 && fanqieTitles[0].length >= 10, 'Fanqie suggested titles must follow 10-16 char formula');
const offFanqieDirs = wizard.buildOfflineDirections('', '都市异能', '去番茄发书的高武爽文', fanqieAutoSpec);
const offFanqieBlob = JSON.stringify(offFanqieDirs);
assert.ok(!/林尘|陆沉|陈默|林岚|雾港|青云/.test(offFanqieBlob), 'Offline directions must not use banned AI cliche names');

// 57. v45 28大题材矩阵(男16+女12)、每类10+流派与金手指、诸天长生慢穿首位与跨题材金手指百宝箱
assert.equal(wizard.GENRE_MATRIX.length, 28);
assert.equal(wizard.getChannelGenres('male').length, 16);
assert.equal(wizard.getChannelGenres('female').length, 12);
assert.equal(wizard.GOLDEN_FINGER_LIBRARY.male.length, 4);
assert.equal(wizard.GOLDEN_FINGER_LIBRARY.female.length, 4);
const zhutianMeta = wizard.getGenreCharter('诸天无限', 'male');
assert.equal(zhutianMeta.sub_genres[0], '影视诸天长生慢穿');
assert.ok(zhutianMeta.golden_fingers.includes('万界不老不死长生体') && zhutianMeta.golden_fingers.includes('无主神自由穿梭时空珠'));
assert.ok(wizard.GENRE_MATRIX.every(g => g.sub_genres.length >= 10 && g.golden_fingers.length >= 10));
assert.equal(wizard.getGenreCharter('历史穿越', 'male').id, '历史权谋');
assert.equal(wizard.getGenreCharter('无限穿越', 'male').id, '诸天无限');

// 58. v46 平台自适应双评分排序引擎（越热越靠前，越推荐越靠前，保留实时风口置顶）
assert.equal(typeof wizard.rankCatalogForPlatform, 'function');
const fqRanked = wizard.rankCatalogForPlatform(wizard.GENRE_MATRIX, wizard.GOLDEN_FINGER_LIBRARY, 'fanqie');
const qdRanked = wizard.rankCatalogForPlatform(wizard.GENRE_MATRIX, wizard.GOLDEN_FINGER_LIBRARY, 'qidian');
const flRanked = wizard.rankCatalogForPlatform(wizard.GENRE_MATRIX, wizard.GOLDEN_FINGER_LIBRARY, 'feilu');
const assertDesc = (arr, name) => {
  for (let i = 1; i < arr.length; i++) {
    assert.ok(arr[i - 1].composite_score >= arr[i].composite_score, `${name} 必须严格按综合分降序 (${arr[i - 1].composite_score} < ${arr[i].composite_score})`);
  }
};
const fqMale = fqRanked.genre_matrix.filter(g => g.channel === 'male');
const fqFemale = fqRanked.genre_matrix.filter(g => g.channel === 'female');
const qdMale = qdRanked.genre_matrix.filter(g => g.channel === 'male');
const flMale = flRanked.genre_matrix.filter(g => g.channel === 'male');
assertDesc(fqMale, '番茄男频题材');
assertDesc(fqFemale, '番茄女频题材');
assertDesc(qdMale, '起点男频题材');
assertDesc(flMale, '飞卢男频题材');
assert.notDeepEqual(fqMale.slice(0, 3).map(g => g.id), qdMale.slice(0, 3).map(g => g.id), '切换番茄与起点必须实时重排热门题材榜');
assert.ok(flMale.slice(0, 3).some(g => g.id === '影视同人'), '飞卢男频榜前三应含影视同人');
const fqZt = fqMale.find(g => g.id === '诸天无限');
assertDesc(fqZt.sub_genre_items, '诸天无限子流派');
assertDesc(fqZt.golden_finger_items, '诸天无限金手指');
assertDesc(fqRanked.golden_finger_library.male[0].scored_items, '男频百宝箱');

// 59. v97 第四刀全链路前后端协同：本地审稿同步、默认严肃严审、防剧透徽章、大盘护栏、工坊宪章条与静态缓存升级
const edStart = fullSource.indexOf('const MoyuStudioEditorialAudit=(()=>{');
const edEnd = fullSource.indexOf('})();', edStart);
assert.ok(edStart >= 0 && edEnd > edStart, 'MoyuStudioEditorialAudit block missing');
const edSnippet = fullSource.slice(edStart, edEnd + 5) + '\nMoyuStudioEditorialAudit;';
const edSandbox = {
  globalThis: {},
  state: {project: {id: 'proj-v97', genre: '都市日常'}, records: [{name: '陈砚'}, {name: '周海'}]},
  chapter: () => ({id: 'ch-1', pov: '第三人称限知', chapter_goal: '早餐铺稳住口碑'}),
  requestedProject: 'proj-v97',
  authorProjects: [],
  authorStudioRoleRouting: {pass_score: 80},
};
const edAudit = vm.runInNewContext(edSnippet, edSandbox);
assert.ok(edAudit && typeof edAudit.evaluateLocal === 'function');

// 59.1 移除“深吸一口气/不由得/不禁”过滤词误杀 + 第三人称引号外“你我/敌我/自我/本我/超我/物我/我国/我们/我方”白名单与“我本/我超/我物”拦截 + 中文多段续引引号不误报
const cleanProse = [
  '陈砚深吸一口气，推开早餐铺木门，不由得想起昨夜铁锅余温，心中不禁一动。',
  '账房先生向来只讲你我之分与敌我界限，从未深究过本我、超我、物我之辨，只觉咱们我国、我们、我方早晚要分出高下。',
  '“先把灶火生起来！”周海忽然按住柜台，“可这账本你打算怎么交差？',
  '“别忘了明早五点还要赶集市第一锅汤。”',
].join('\n');
const cleanRes = edAudit.evaluateLocal(cleanProse, {task: 'continue'});
const jeDeslop = (cleanRes.junior_editor?.checks || []).find(c => c.key === 'deslop');
const jePov = (cleanRes.junior_editor?.checks || []).find(c => c.key === 'pov');
const jeFmt = (cleanRes.junior_editor?.checks || []).find(c => c.key === 'pacing_format');
assert.equal(jeDeslop?.status, 'pass', 'Removed filler clichés must not fail deslop');
assert.equal(jePov?.status, 'pass', '第三人称引号外固定复合词（本我/超我/物我/我国/我们/我方）不应判作人称串台');
assert.equal(jeFmt?.status, 'pass', '中文连续多段同一人续引对话不应误报引号未闭合');

const leakNarration = '那夜我本不想进门，可我超乎寻常地听见了门响，于是我物归原主后转身离去。周海站在街对面望着灯影。';
const leakRes = edAudit.evaluateLocal(leakNarration, {task: 'continue'});
const leakPov = (leakRes.junior_editor?.checks || []).find(c => c.key === 'pov');
assert.equal(leakPov?.status, 'fail', '第三人称叙述段混入 我本/我超/我物 必须精确判为串台失败');

const vpStart = fullSource.indexOf('const MoyuStudioVoiceProfile=(()=>{');
const vpEnd = fullSource.indexOf('})();', vpStart);
assert.ok(vpStart >= 0 && vpEnd > vpStart);
const vpObj = vm.runInNewContext(fullSource.slice(vpStart, vpEnd + 5) + '\nMoyuStudioVoiceProfile;', {storage: {get: () => '', set: () => {}}, authorJSON: async () => ({})});
assert.equal(vpObj.DEFAULT_BANNED_CLICHES.length, 27);
const scanRes = vpObj.scanCliches('陈砚深吸一口气，不由得停步。');
assert.equal(scanRes.total, 0);
assert.equal(scanRes.hits.length, 0);

// 59.2 仅狂刷感叹号不叠加 4 分冲突套分；仅软套话（非客观硬伤）不触发 74 分机械封顶
const exBase = '陈砚稳步走入后厨。案板上放着铜勺与面粉。炉火正旺，铁锅渐渐发出轻微响声，掌柜站在一旁核对今日早点流水账目。';
const exOnce = edAudit.evaluateLocal(exBase + '！', {task: 'continue'});
const exSpam = edAudit.evaluateLocal(exBase + '！！！！！！！！', {task: 'continue'});
const cdOnce = (exOnce.chief_editor?.dimensions || []).find(d => d.key === 'conflict_drive');
const cdSpam = (exSpam.chief_editor?.dimensions || []).find(d => d.key === 'conflict_drive');
assert.ok(cdOnce && cdSpam && cdSpam.score === cdOnce.score, '狂刷感叹号不应额外加冲突分');
assert.ok(fullSource.includes("OBJECTIVE_FAIL_KEYS=new Set(['pov','scope_runaway'"));

// 59.3 角色路由默认严格模式 + 回退预设清零旧企划黑话 + 大盘护栏与 aria-current="step"
assert.ok(fullSource.includes("routing.harshness==='savage'?'savage':'strict'"));
assert.ok(fullSource.includes("value==='savage'?'savage':'strict'"));
const fbStart = fullSource.indexOf('const AUTHOR_FALLBACK_CONCEPTION_PRESETS=[');
const fbEnd = fullSource.indexOf('];', fbStart);
assert.ok(fbStart >= 0 && fbEnd > fbStart);
const fbSlice = fullSource.slice(fbStart, fbEnd + 2);
const fbPresets = vm.runInNewContext(fbSlice + '\nAUTHOR_FALLBACK_CONCEPTION_PRESETS;');
assert.equal(fbPresets.length, 6);
for (const p of fbPresets) {
  const uiTxt = `${p.name || ''}\n${p.summary || ''}\n${p.directions_prompt || ''}\n${p.bible_prompt || ''}`;
  for (const oldJargon of ['回声测试', '底层公理', '断层线', '严禁《XX录/簿/手札/档案》', '4-10章首秀→3万字一测']) {
    assert.ok(!uiTxt.includes(oldJargon), `Fallback preset ${p.id} leaked old jargon: ${oldJargon}`);
  }
  for (const legacyBan of ['底层公理', '严禁《XX录/簿/手札/档案》', '4-10章首秀→3万字一测']) {
    assert.ok(!String(p.system_prompt || '').includes(legacyBan), `Fallback preset ${p.id} system_prompt leaked: ${legacyBan}`);
  }
}
assert.ok(fullSource.includes('id="wizScaleGuardPill"'));
assert.ok(fullSource.includes('aria-current="step"'));

// 59.4 助手防剧透徽章 + IME 防误发 + 提示词工坊单书宪章条 + index.html 版本全升 v97
const chatSrc = fs.readFileSync(path.resolve(__dirname, '..', 'frontend', 'agent-chat.js'), 'utf8');
assert.ok(chatSrc.includes('id="partnerAntiSpoilerBadge"'));
assert.ok(chatSrc.includes('anti_spoiler_active'));
assert.ok(chatSrc.includes('keyCode!==229'));
assert.ok(!chatSrc.includes('if((lastFocusChapterId&&curCid!==lastFocusChapterId)'), 'moyu:center-focus-changed 不得漏清首次切章');
assert.ok(chatSrc.includes('lastFocusChapterId=curCid'), 'sync 与监听均应更新 lastFocusChapterId');
const pwSrc = fs.readFileSync(path.resolve(__dirname, '..', 'frontend', 'prompt-workshop.js'), 'utf8');
assert.ok(pwSrc.includes('prompt-workshop-charter-strip'));
assert.ok(pwSrc.includes('开书确诊立项宪章'));
const epCssSrc = fs.readFileSync(path.resolve(__dirname, '..', 'frontend', 'editor-preferences.css'), 'utf8');
assert.ok(epCssSrc.includes('body:not(.is-project-hub) .topbar [hidden]{'), '恢复 topbar [hidden] 隐藏优先级');
assert.ok(epCssSrc.includes('body.is-project-hub .topbar,') && epCssSrc.includes('body:not(.is-project-hub) .topbar .studio-top-book-pill'), '768px 以下移动端顶栏高权重折行规则齐全');
assert.ok(fullSource.includes('force_delete:true'), '支持直接强制删除任意写作项目');
assert.ok(fullSource.includes('authorHubLoadedFromServer') && fullSource.includes('authorResetToEmptyShelf'), '清空书架后应清理本地指针并杜绝幽灵卡片');
assert.ok(fullSource.includes('<button type="button" class="ghost-btn danger-btn" data-project-purge='), '已有写作项目均应直接显示删除按钮');
const idxSrc = fs.readFileSync(path.resolve(__dirname, '..', 'frontend', 'index.html'), 'utf8');
assert.equal(require('./_frontend_sources.cjs').version, '20261227-studio-v103r3', '所有脚本和样式须统一更新缓存标记');
assert.equal((idxSrc.match(/\?v=20261226-studio-v102/g) || []).length, 0, 'index.html 不应残留 v102');

// Case 60: v99 模型连接页内嵌默认/正文/大纲/编辑/灵感助手模型分工与一级隔离护栏
const hubSettingsMatch = fullSource.match(/registerWorkspaceView\("settings",\(\)=>\{[\s\S]*?if\(authorIsHubConnectionsMode\(\)\)\{[\s\S]*?return\s+`([\s\S]*?)`;/);
assert.ok(hubSettingsMatch, '应定位到 authorIsHubConnectionsMode 分支模板');
const hubSettingsTpl = hubSettingsMatch[1];
assert.ok(hubSettingsTpl.includes('id="studioRoleRoutingHost"'), '大厅模型连接页必须嵌入 #studioRoleRoutingHost');
assert.ok(!hubSettingsTpl.includes('id="studioVoiceHost"'), '大厅模型连接页不得露出 #studioVoiceHost');
assert.ok(!hubSettingsTpl.includes('id="agentSettingsHost"'), '大厅模型连接页不得露出 #agentSettingsHost');
assert.ok(fullSource.includes('id="studioRoleDefault"'), '分工卡片在大厅模式下应支持直接设定 #studioRoleDefault 默认主模型');
assert.ok(fullSource.includes("id:'studioRoleInspiration'") || fullSource.includes('id="studioRoleInspiration"'), '分工卡片应包含 #studioRoleInspiration 灵感助手分工');
assert.ok(!epCssSrc.includes('body.is-hub-connections #studioRoleRoutingHost,\nbody.is-hub-connections #studioVoiceHost'), 'editor-preferences.css 不应隐藏 body.is-hub-connections #studioRoleRoutingHost');
assert.ok(epCssSrc.includes('body.is-hub-connections #studioRoleRoutingHost{'), 'editor-preferences.css 应为大厅模型连接页角色分工卡片留出顶部间距');

// Case 61: v100 正文流式内存泄漏治理与 SSE 释放静态守门
assert.ok(!chatSrc.includes('function upsertActivity(entry){') || !chatSrc.slice(chatSrc.indexOf('function upsertActivity(entry){'), chatSrc.indexOf('function resolveActivityTrace(')).includes('renderMessages(true)'), 'upsertActivity/removeActivity/clearActivities 不得全量重建聊天流');
assert.ok(chatSrc.includes('renderActivityStripFromState'), '应提供独立的活动条局部更新函数 renderActivityStripFromState');
assert.ok(fullSource.includes('thinking_text_unchanged'), '前端 traceHub 应支持复用未变化的思考正文快照');
assert.ok(fullSource.includes('growOnly=false') && fullSource.includes('authorAutoGrowManuscriptPair({streaming=false}={})'), '正文流式增高应支持只增不缩免清零重排');
assert.ok(queueSource.includes('authorActivePrivateStreamJobs.has(job.id)')&&fullSource.includes('reservePrivateStream('), '返修与局部改写私有流应去重，避免队列轮询重复开流');
assert.ok(epCssSrc.includes('scrollbar-gutter:stable'), '正文滚动容器应固定 scrollbar-gutter 防止 Windows 经典滚动条抖动');
assert.ok(!epCssSrc.includes('studioInlineHairlinePulse') && !epCssSrc.includes('studioChainPulse'), '应移除高频或全天候边框/阴影重绘动画');
assert.ok(!epCssSrc.slice(epCssSrc.indexOf('#studioCenterDraftHead.studio-center-draft-head.is-top-sticky{'), epCssSrc.indexOf('#studioCenterDraftHead.studio-center-draft-head.is-top-sticky[hidden]')).includes('backdrop-filter'), '吸顶候选操作条不应叠加 backdrop-filter 导致动态文本框上方离屏模糊纹理重分配');
const desktopMainSrc = fs.readFileSync(path.resolve(__dirname, '..', 'desktop', 'main.cjs'), 'utf8');
assert.ok(desktopMainSrc.includes('reader.cancel()') && desktopMainSrc.includes('abortUpstream()'), 'desktop/main.cjs moyu:// SSE 代理必须实现 ReadableStream.cancel() 释放上游连接');

// Case 62: v101 复审整改静态守门（伏笔跨栏去重、直出进度条、compact 队列、stdout 排空、顶栏去模糊、大厅覆盖同步）
assert.ok(fullSource.includes('authorCommitDigest(payload,digestSource)') && mainScript.includes('reconcileDigestReceipt(before,remote,body,data)') &&
  mainScript.includes('receiveState(remote,before)'), '世界账本通过统一状态合并回读，不手动覆盖作者的新内容');
assert.ok(queueSource.includes('compact=1') && queueSource.includes('compact_omitted'), '前端 refreshQueue 应请求精简队列并跳过已淘汰旧任务回灌');
assert.ok(queueSource.includes('authorAbortGlobalRunStream(jobId);')&&fullSource.includes('reservePrivateStream('), '私有流启动前必须中止抢跑的全局 streamReader');
assert.ok(fullSource.includes('authorDisposeCenterObservers'), '切视图与切项目时必须断开中心区 Observer 防止脱离 DOM 泄漏');
assert.ok(fullSource.includes("authorSyncSharedModelsToProject({syncAll:true,overwrite:true,silent:true})"), '大厅模型连接页变更时应以 overwrite:true 同步到全部作品');
assert.ok(fullSource.includes('moyu:agent-settings-changed'), '角色分工卡片应监听 moyu:agent-settings-changed 保持反向同步');
assert.ok(chatSrc.includes('lastChatTraceSig'), 'traceHub.subscribe 应按 chat 通道签名过滤 studio 推送');
assert.ok(chatSrc.includes('else if(linked.output_chars>0)'), '活动条就地更新必须覆盖直出/关思考模式进度刷新');
assert.ok(fullSource.includes('if(tickTimer){clearInterval(tickTimer);tickTimer=null}'), 'traceHub.closeStream 应清理 tickTimer');
const baseTopbarMatch = epCssSrc.match(/^\.topbar\{[^}]*\}/m);
const firstStudioTopbarStart = epCssSrc.indexOf('body:not(.is-project-hub) .topbar{');
const firstStudioTopbarEnd = epCssSrc.indexOf('.topbar .brand-cluster{', firstStudioTopbarStart);
const finalStudioTopbarEnd = epCssSrc.indexOf('body:not(.is-project-hub) .topbar .brand-cluster{');
const finalStudioTopbarStart = epCssSrc.lastIndexOf('body:not(.is-project-hub) .topbar{', finalStudioTopbarEnd);
const finalStudioTopbarBlock = epCssSrc.slice(finalStudioTopbarStart, finalStudioTopbarEnd);
assert.ok(baseTopbarMatch && !baseTopbarMatch[0].includes('backdrop-filter:blur'), '基础主顶栏不应叠加 backdrop-filter:blur');
assert.ok(firstStudioTopbarStart !== -1 && firstStudioTopbarEnd > firstStudioTopbarStart && !epCssSrc.slice(firstStudioTopbarStart, firstStudioTopbarEnd).includes('backdrop-filter:blur'), '工作区主顶栏前段不应叠加 backdrop-filter:blur');
assert.ok(finalStudioTopbarStart !== -1 && finalStudioTopbarBlock.includes('backdrop-filter:none !important') && !finalStudioTopbarBlock.includes('blur('), '主顶栏最终覆盖段必须显式声明 backdrop-filter:none !important 且不含 blur(');
assert.ok(desktopMainSrc.includes("backend.stdout.on('data', () => {})"), 'desktop/main.cjs 应排空 backend.stdout 防止 Windows 管道写阻塞');
assert.ok(desktopMainSrc.includes('releaseReader()') && desktopMainSrc.includes('cleanupSignal()'), 'desktop/main.cjs 应释放 reader 锁并解绑 request.signal 监听');

console.log('studio full fixtures: ok (62 cases)');
