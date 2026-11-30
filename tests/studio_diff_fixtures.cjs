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

console.log('studio diff & mention fixtures: ok (5 cases)');
