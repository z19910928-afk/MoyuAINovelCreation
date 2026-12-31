'use strict';
// 直接运行 node tests/partner_proposal_markup_fixtures.cjs。只调用提案显示函数。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'agent-chat.js'), 'utf8');
const start = source.indexOf('function inPartnerBatch(');
const end = source.indexOf('function waitForDisplayedTurn(', start);
assert.ok(start >= 0 && end > start, '找不到提案显示函数');
const renderers = new vm.Script(source.slice(start, end), {filename:'agent-chat.js'});

function render(cards, {expanded = false, readOnly = false} = {}) {
  const before = structuredClone(cards);
  const context = {
    expandedBatchGroups:new Set(expanded ? ['turn'] : []), expandedProposalDiffs:new Set(),
    session:{restored_read_only:readOnly}, partnerTransactions:[], backendOnline:true,
    actionOperation:null, sendOperation:null, running:()=>false, icon:()=>'',
    esc:value=>String(value ?? '').replaceAll('"', '&quot;')
  };
  renderers.runInNewContext(context);
  const html = context.proposalsGroupMarkup('turn', cards);
  assert.deepEqual(cards, before, '显示提案不得改写已有记录');
  return html;
}

const edit = {id:'one', old_text:'海岸', new_text:'海边'};
const second = {id:'two', old_text:'离岸', new_text:'入港'};
function card(id, edits = [edit]) {
  return {id, kind:'prose_edits', status:'pending', session_id:'session', payload:{chapter_id:'chapter', edits}};
}
function actions(html, name) {
  return [...html.matchAll(new RegExp('data-partner-prop-' + name + '="([^"]+)"', 'g'))].map(m=>m[1]);
}
function batch(html) {
  const matches = [...html.matchAll(/data-partner-batch-apply='([^']+)'/g)];
  return matches.map(m=>JSON.parse(m[1].replaceAll('&quot;', '"')));
}

for (const [label, damaged] of [
  ['空条目', null],
  ['缺少编号', {old_text:'远山', new_text:'青山'}],
  ['编号为数组', {...second, id:['two']}]
]) {
  const bad = card('bad', [edit, damaged]);
  test(label + '的旧卡允许放弃，不能审阅或写入，只读副本不能放弃', ()=>{
    const single = render([bad]);
    assert.match(single, /改稿条目不完整/);
    assert.deepEqual(actions(single, 'apply'), []);
    assert.deepEqual(actions(single, 'review'), []);
    assert.deepEqual(actions(single, 'dismiss'), ['bad']);
    assert.doesNotMatch(single, /data-partner-prop-dismiss="bad"[^>]*disabled/);
    assert.match(render([bad], {readOnly:true}), /data-partner-prop-dismiss="bad"[^>]*disabled/);
    const dismissed = render([{...bad, status:'dismissed'}]);
    assert.match(dismissed, /已放弃/);
    assert.doesNotMatch(dismissed, /data-partner-prop-/);
  });
  for (const expanded of [false, true]) {
    test(label + (expanded ? '展开' : '折叠') + '时不影响其余卡及批量顺序', ()=>{
      const cards = [card('left'), bad, card('delete', [{...edit, new_text:''}]), card('right')];
      const html = render(cards, {expanded});
      const good = ['left', 'delete', 'right'];
      assert.match(html, /改稿条目不完整/);
      assert.deepEqual(actions(html, 'apply'), good);
      assert.deepEqual(actions(html, 'review'), expanded ? good : []);
      assert.deepEqual(actions(html, 'dismiss'), cards.map(c=>c.id));
      assert.deepEqual(batch(html), [good]);
      assert.deepEqual(batch(render(cards.slice(0, 3))), [['left', 'delete']]);
      assert.deepEqual(batch(render(cards.slice(0, 2))), []);
    });
  }
}

test('明确删除和只采纳第二项的回执保留原意，撤销后不再提供撤销入口', ()=>{
  const deletion = render([card('delete', [{...edit, new_text:''}])]);
  assert.deepEqual(actions(deletion, 'apply'), ['delete']);
  assert.deepEqual(actions(deletion, 'review'), ['delete']);
  const applied = {...card('saved', [edit, second]), status:'applied', tx_id:'tx',
    result:{tx_id:'tx', chapter_id:'chapter', applied_count:1, total_count:1, results:[{id:'two', applied:true}]}};
  const done = render([applied]);
  assert.match(done, /已写入 1\/2 处/);
  assert.match(done, /入港/);
  assert.doesNotMatch(done, /海边|海岸/);
  assert.deepEqual(actions(done, 'rollback'), ['saved']);
  const undone = render([{...applied, status:'rolled_back'}]);
  assert.match(undone, /已撤销 1\/2 处/);
  assert.doesNotMatch(undone, /data-partner-prop-/);
  for (const status of ['applied', 'rolled_back']) {
    const brokenHistory = {...applied, status, payload:{...applied.payload, edits:[null, second]}};
    const html = render([brokenHistory]);
    assert.match(html, /请核对正文/);
    assert.doesNotMatch(html, /data-partner-prop-|改稿条目不完整/);
  }
});
