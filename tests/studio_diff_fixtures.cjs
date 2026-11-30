'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.resolve(__dirname, '..', 'frontend', 'author-workspace.js');
const fullSource = fs.readFileSync(sourcePath, 'utf8');
const startMarker = 'const MoyuStudioDiff=(()=>{';
const endMarker = 'globalThis.MoyuStudioDiff=MoyuStudioDiff;';
const startIdx = fullSource.indexOf(startMarker);
const endIdx = fullSource.indexOf(endMarker);
assert.ok(startIdx >= 0 && endIdx > startIdx, 'MoyuStudioDiff block missing in frontend/author-workspace.js');

const snippet = fullSource.slice(startIdx, endIdx + endMarker.length);
const sandbox = {globalThis: {}};
vm.runInNewContext(snippet, sandbox);
const diff = sandbox.globalThis.MoyuStudioDiff;
assert.ok(diff && typeof diff.buildHunks === 'function' && typeof diff.compose === 'function');

// 1. Round-trip lossless segmentation
const sample = '雨夜里，林岚推开了木门。门轴发出刺耳的摩擦声。\n\n守卫举起灯笼，照见她鞋尖的红泥！';
assert.equal(diff.splitSegments(sample).join(''), sample);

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
vm.runInNewContext(cSource, cSandbox);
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

console.log('studio full fixtures: ok (15 cases)');
