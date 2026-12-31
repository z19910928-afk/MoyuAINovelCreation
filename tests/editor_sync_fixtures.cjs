'use strict';

const assert=require('node:assert/strict');
const {merge,mergeText,codepointOffset,utf16Offset,editorOffset,sourceOffset,sameDraft,compactState,matchesDraftReferences,normalizeAliases}=require('../frontend/editor-sync.js');

const original={
 version:6,head_revision:'rev_6',
 project:{id:'book_a',title:'潮汐',summary:'原简介',goal:50000},
 chapters:[{id:'a',body:'林岚😀把钥匙藏进靴子。\n她关上门。',updated:1,revision_id:'rev_a'}],
 records:[{id:'hero',name:'林岚',description:'守灯人'}],
 memory:[{id:'m',status:'candidate',note:'钥匙在靴子里'}]
};
const copy=value=>JSON.parse(JSON.stringify(value));
const cases=[];
function test(name,run){run();cases.push(name)}

test('完章记忆回执和同时续写都使旧审稿失效，保留输入且不误报冲突',()=>{
 const before=copy(original);
 before.chapters[0].review_status='passed';
 const edited=copy(before),receipt=copy(before);
 edited.chapters[0].body+='继续写下的正文。';
 edited.chapters[0].review_status='stale';
 receipt.chapters[0].review_status='unreviewed';
 receipt.chapters[0].recap='入夜后她出门了。';
 for(const [left,right] of [[edited,receipt],[receipt,edited]]){
  const r=merge(before,left,right);
  assert.deepEqual(r.conflicts,[]);
  assert.equal(r.value.chapters[0].body,edited.chapters[0].body);
  assert.equal(r.value.chapters[0].recap,receipt.chapters[0].recap);
  assert.equal(r.value.chapters[0].review_status,'unreviewed');
 }
 receipt.chapters[0].body='另一窗口改写了整章。';
 edited.chapters[0].body='作者改写了整章。';
 assert.deepEqual(merge(before,edited,receipt).conflicts.map(c=>c.path),['chapters/a/body']);
 receipt.chapters[0].review_status='needs_revision';
 assert.ok(merge(before,edited,receipt).conflicts.some(c=>c.path==='chapters/a/review_status'));

 // 真实基础审稿还有一份带状态的报告。收到旧审稿被清空的回执时，文字和审稿应分开核对。
 const reviewed=copy(before);
 Object.assign(reviewed.chapters[0],{
  review:{chapter_id:'a',status:'passed',score:100,source_hash:'old',fingerprint:'checked'},
  review_valid:true,reviewed_at:'2026-12-20T12:00:00Z'
 });
 const typing=copy(reviewed),cleared=copy(reviewed);
 typing.chapters[0].body+='删去回收原句，继续写。';
 typing.chapters[0].review_status='stale';
 typing.chapters[0].review.status='stale';
 typing.chapters[0].reviewed_at=null;
 Object.assign(cleared.chapters[0],{
  review_status:'unreviewed',review:{},review_valid:false,reviewed_at:null,recap:'新的提要'
 });
 for(const [left,right] of [[typing,cleared],[cleared,typing]]){
  const result=merge(reviewed,left,right);
  assert.deepEqual(result.conflicts,[]);
  const saved=result.value.chapters[0];
  assert.equal(saved.body,typing.chapters[0].body);
  assert.equal(saved.recap,'新的提要');
  assert.equal(saved.review_status,'unreviewed');
  assert.deepEqual(saved.review,{});
  assert.equal(saved.reviewed_at,null);
  assert.equal(saved.review_valid,false);
  const retry=merge(reviewed,left,right,{},new Map([['a',new Map([['body','另一版正文']])]]));
  // 仅书库一侧改了正文时，保留对作者撤回已发送文字的核对。书库没改则保留本地输入。
  assert.equal(retry.conflicts.some(c=>c.path==='chapters/a/body'),left===cleared);
  assert.equal(retry.value.chapters[0].body,left.chapters[0].body);
 }
 const stored=copy(cleared);
 stored.chapters[0].body=typing.chapters[0].body;
 assert.deepEqual(merge(reviewed,typing,stored).conflicts,[]);
 stored.chapters[0].body='第二个窗口的冲突版本';
 const both=copy(typing);
 both.chapters[0].body='作者正在改的另一个版本';
 const conflict=merge(reviewed,both,stored);
 assert.deepEqual(conflict.conflicts.map(c=>c.path),['chapters/a/body']);
 assert.equal(conflict.value.chapters[0].body,both.chapters[0].body);
 assert.equal(conflict.conflicts[0].remote,stored.chapters[0].body);
 assert.deepEqual(conflict.value.chapters[0].review,{});
 const decided=merge(conflict.conflictBase,conflict.value,stored,{'chapters/a/body':stored.chapters[0].body});
 assert.deepEqual(decided.conflicts,[]);
 assert.equal(decided.value.chapters[0].body,stored.chapters[0].body);
 const other=copy(cleared);
 Object.assign(other.chapters[0],{
  review_status:'needs_revision',review:{status:'needs_revision',score:50},review_valid:true
 });
 assert.ok(merge(reviewed,typing,other).conflicts.some(c=>c.path==='chapters/a/review/status'));
 const different=copy(typing);
 different.chapters[0].review.score=65;
 assert.ok(merge(reviewed,different,cleared).conflicts.some(c=>c.path==='chapters/a/review/score'));
 const unrelated=copy(reviewed);
 unrelated.project.review=copy(reviewed.chapters[0].review);
 const left=copy(unrelated),right=copy(unrelated);
 left.project.review.status='stale';right.project.review={};
 assert.ok(merge(unrelated,left,right).conflicts.some(c=>c.path==='project/review/status'));
 assert.equal(reviewed.chapters[0].review.status,'passed');
 assert.equal(typing.chapters[0].review.status,'stale');
 assert.deepEqual(cleared.chapters[0].review,{});
 const note=copy(typing);
 note.chapters[0].review.note='本地备注';
 assert.equal(merge(reviewed,note,cleared).value.chapters[0].review.note,'本地备注');
});

test('保存回应推进版本，同时保留发送以后输入的新文字',()=>{
 const sent=copy(original);
 const current=copy(sent);current.chapters[0].body+='\n等保存时继续写。';
 const reply=copy(sent);reply.version=7;reply.head_revision='rev_7';reply.chapters[0].revision_id='rev_saved';
 const result=merge(sent,current,reply);
 assert.equal(result.conflicts.length,0);
 assert.equal(result.value.version,7);
 assert.equal(result.value.head_revision,'rev_7');
 assert.equal(result.value.chapters[0].revision_id,'rev_saved');
 assert.match(result.value.chapters[0].body,/等保存时继续写/);
});
test('独立记忆决定不阻止继续写正文',()=>{
 const local=copy(original);local.chapters[0].body+='\n她提起灯。';
 const remote=copy(original);remote.version=8;remote.memory[0].status='rejected';
 const result=merge(original,local,remote);
 assert.equal(result.conflicts.length,0);
 assert.equal(result.value.memory[0].status,'rejected');
 assert.match(result.value.chapters[0].body,/她提起灯/);
});
test('两窗口修改不同章节与新建章节可同时保留',()=>{
 const local=copy(original);local.chapters.push({id:'b',body:'本页第二章。'});
 const remote=copy(original);remote.chapters[0].body='另一窗口第一章。';remote.version=9;
 const result=merge(original,local,remote);
 assert.equal(result.conflicts.length,0);
 assert.equal(result.value.chapters.length,2);
 assert.equal(result.value.chapters[0].body,'另一窗口第一章。');
 assert.equal(result.value.chapters[1].body,'本页第二章。');
});
test('一边插入前文或调整章序，另一边改正文，顺序和修改都保留',()=>{
 const base={chapters:[{id:'b',body:'乙'},{id:'c',body:'丙'}]};
 const reordered={chapters:[{id:'a',body:'甲'},base.chapters[1],base.chapters[0]]};
 const edited=copy(base);edited.chapters[0].body='乙改';
 for(const [local,remote] of [[reordered,edited],[edited,reordered]]){
  const result=merge(base,local,remote);
  assert.equal(result.conflicts.length,0);
  assert.deepEqual(result.value.chapters.map(ch=>ch.body),['甲','丙','乙改']);
 }
});
test('两边调序不同，重新打开仍能单选章序，两个窗口新增的章节和正文都保留',()=>{
 const base={chapters:[{id:'a',body:'甲'},{id:'b',body:'乙'},{id:'c',body:'丙'}]};
 const local={chapters:[base.chapters[1],{id:'a',body:'甲改'},{id:'x',body:'本页新章'},base.chapters[2]]};
 const remote={chapters:[base.chapters[0],base.chapters[2],{id:'y',body:'书库新章'},{id:'b',body:'乙改'}]};
 const first=merge(base,local,remote);
 assert.deepEqual(first.conflicts.map(row=>row.kind),['chapter-order']);
 const next=merge(copy(first.conflictBase),copy(first.value),remote);
 assert.equal(next.conflicts.length,1);
 const row=next.conflicts[0];
 for(const [choice,expected] of [[row.local,['b','a','x','c','y']],[row.remote,['a','x','c','y','b']]]){
  const final=merge(next.conflictBase,next.value,remote,{[row.path]:choice});
  assert.equal(final.conflicts.length,0);
  assert.deepEqual(final.value.chapters.map(ch=>ch.id),expected);
  assert.equal(final.value.chapters.find(ch=>ch.id==='a').body,'甲改');
  assert.equal(final.value.chapters.find(ch=>ch.id==='b').body,'乙改');
 }
});
test('中文及emoji非重叠改稿正确合并',()=>{
 const base='甲😀乙丙丁。';
 assert.deepEqual(mergeText(base,'新甲😀乙丙丁。','甲😀乙丙丁。新尾'),{value:'新甲😀乙丙丁。新尾'});
 assert.equal(codepointOffset('甲😀乙',3),2);
 assert.equal(utf16Offset('甲😀乙',2),3);
 const originalLines='甲😀\r\n乙\r\n𠀀丙';
 assert.equal(editorOffset(originalLines,7),6);
 assert.equal(sourceOffset(originalLines,6),8);
 assert.equal(sourceOffset(originalLines,8),10);
 assert.equal(codepointOffset(originalLines,sourceOffset(originalLines,8)),8);
 assert.equal(editorOffset('甲😀乙',2),3);
 assert.equal(sourceOffset('甲😀乙',3),3);
});
test('同起点插入与删除或替换在双方向都保留冲突',()=>{
 const base='甲😀乙丙。',inserted='甲新😀乙丙。';
 for(const other of ['甲乙丙。','甲替乙丙。']){
  for(const [local,remote] of [[inserted,other],[other,inserted]]){
   assert.deepEqual(mergeText(base,local,remote),{conflict:true});
   const result=merge({body:base},{body:local},{body:remote});
   assert.equal(result.value.body,local);
   assert.deepEqual(result.conflicts,[{path:'body',base,local,remote}]);
  }
 }
});
test('删除结束边界的插入在双方向均保留全部改稿',()=>{
 const base='甲😀乙丙。',deleted='甲乙丙。',inserted='甲😀新乙丙。';
 assert.deepEqual(mergeText(base,deleted,inserted),{value:'甲新乙丙。'});
 assert.deepEqual(mergeText(base,inserted,deleted),{value:'甲新乙丙。'});
});
test('逆向三方合并只撤销本页修改并保留另一窗口新增段落',()=>{
 const before='😀章首。\n中间保持。\n本页旧末尾。';
 const after=before.replace('本页旧末尾。','本页新末尾。');
 const remote='另一页新增段落。\n'+after;
 assert.deepEqual(mergeText(after,before,remote),{value:'另一页新增段落。\n'+before});
});
test('撤销后重做保留期间收到的另一窗口改稿',()=>{
 const before='林岚😀站在门前。\n守灯人在楼下。',after='**林岚😀**站在门前。\n守灯人在楼下。';
 const current=after+'\n另一页新增钟声。';
 const undone=mergeText(after,before,current).value;
 const withNewRemote=undone.replace('守灯人在楼下。','守灯人留在楼上。');
 assert.deepEqual(mergeText(undone,current,withNewRemote),{
  value:after.replace('守灯人在楼下。','守灯人留在楼上。')+'\n另一页新增钟声。'
 });
});
test('撤销和重做位置被远端修改时拒绝合并',()=>{
 const before='林岚把钥匙留在左靴。',after='林岚把钥匙留在帽子。';
 assert.deepEqual(mergeText(after,before,'林岚把钥匙留在门外。'),{conflict:true});
 assert.deepEqual(mergeText(before,after,'林岚把钥匙留在门外。'),{conflict:true});
});
test('撤销删除或重做插入遇到同起点远端修改时拒绝合并',()=>{
 const before='甲😀乙丙。',deleted='甲乙丙。',inserted='甲新😀乙丙。';
 assert.deepEqual(mergeText(deleted,before,'甲新乙丙。'),{conflict:true});
 assert.deepEqual(mergeText(before,inserted,deleted),{conflict:true});
 assert.deepEqual(mergeText(inserted,before,'甲新乙丙。'),{value:deleted});
});
test('同一句不同修改留下冲突，两份正文均可读',()=>{
 const local=copy(original);local.chapters[0].body='林岚改成藏在帽子里。';
 const remote=copy(original);remote.chapters[0].body='林岚改成藏在门外。';
 const result=merge(original,local,remote);
 assert.equal(result.conflicts.length,1);
 assert.equal(result.conflicts[0].path,'chapters/a/body');
 assert.match(result.conflicts[0].local,/帽子/);
 assert.match(result.conflicts[0].remote,/门外/);
 const chosen=merge(original,local,remote,{'chapters/a/body':'作者整理：藏在帽子里，门外是诱饵。'});
 assert.equal(chosen.conflicts.length,0);
 assert.match(chosen.value.chapters[0].body,/诱饵/);
});
test('标题冲突时已经合并的正文不因确认或多次重开而重复',()=>{
 const base={chapters:[{id:'a',title:'原题',body:'甲乙'}]};
 const local={chapters:[{id:'a',title:'我题',body:'甲本乙'}]};
 const remote={chapters:[{id:'a',title:'他题',body:'甲乙服'}]};
 const originalRemote=copy(remote);
 let pending=merge(base,local,remote);
 for(let i=0;i<4;i++){
  assert.deepEqual(pending.conflicts.map(c=>c.path),['chapters/a/title']);
  assert.equal(pending.value.chapters[0].body,'甲本乙服');
  for(const title of ['我题','他题','另拟标题']){
   const final=merge(pending.conflictBase,pending.value,remote,{'chapters/a/title':title});
   assert.equal(final.conflicts.length,0);
   assert.deepEqual(final.value.chapters[0],{id:'a',title,body:'甲本乙服'});
  }
  pending=merge(copy(pending.conflictBase),copy(pending.value),remote);
 }
 const later=copy(remote);
 later.chapters[0].body+='再';
 const more=merge(pending.conflictBase,pending.value,later);
 assert.equal(more.value.chapters[0].body,'甲本乙服再');
 assert.deepEqual(remote,originalRemote);
});
test('待决的删除和同号新建在重开时仍能分别选择',()=>{
 const base={chapters:[{id:'a',body:'甲'},{id:'b',body:'乙'}]};
 const local={chapters:[{id:'a',body:'修改甲'},{id:'c',body:'新稿'}]};
 const remote={chapters:[{id:'b',body:'修改乙'},{id:'c',body:'另一稿'}]};
 const first=merge(base,local,remote);
 const next=merge(first.conflictBase,first.value,remote);
 assert.deepEqual(next.conflicts.map(c=>c.path).sort(),['chapters/a','chapters/b','chapters/c']);
 const final=merge(next.conflictBase,next.value,remote,{
  'chapters/a':local.chapters[0],'chapters/b':remote.chapters[0],'chapters/c':local.chapters[1],
 });
 assert.equal(final.conflicts.length,0);
 assert.deepEqual(final.value.chapters.map(x=>x.body).sort(),['修改甲','修改乙','新稿'].sort());
});
test('删除与另一窗口编辑不能静默丢失编辑',()=>{
 const local=copy(original);local.chapters=[];
 const remote=copy(original);remote.chapters[0].body+='新增文字。';
 const result=merge(original,local,remote);
 assert.equal(result.conflicts.length,1);
 assert.equal(result.conflicts[0].path,'chapters/a');
 assert.match(result.conflicts[0].remote.body,/新增文字/);
});
test('草稿比较可识别嵌套变化，忽略对象字段保存顺序',()=>{
 const draft=copy(original);
 assert.ok(sameDraft(draft,original));
 assert.ok(sameDraft({a:1,b:2},{b:2,a:1}));
 assert.ok(!sameDraft({foo:null},{}));
 draft.chapters[0].body+='灯';
 assert.ok(!sameDraft(original,draft));
 assert.ok(!sameDraft([],{}));
});
test('长篇只复用已确认版本的未改变正文，保留章节目录和其他字段',()=>{
 const base=copy(original);
 base.chapters[0].body='甲'.repeat(100000);
 base.chapters.push({id:'b',revision_id:'rev_b',body:'原文'});
 const sent=copy(base);
 sent.chapters.reverse();sent.chapters[0].body='修订';sent.chapters[1].title='改了章名';
 const compact=compactState(sent,base);
 assert.deepEqual(compact.shared_body_ids,['a']);
 assert.deepEqual(compact.chapters.map(c=>c.id),['b','a']);
 assert.equal(compact.chapters[0].body,'修订');
 assert.equal(compact.chapters[1].title,'改了章名');
 assert.equal(Object.hasOwn(compact.chapters[1],'body'),false);
 assert.equal(sent.chapters[1].body.length,100000);
 for(const changed of [{branch_id:'other'},{project:{id:'other'}},{head_revision:null},{version:null}]){
  assert.equal(compactState(sent,{...base,...changed}),sent);
 }
 sent.chapters[1].revision_id='other';
 assert.equal(compactState(sent,base),sent);
});
test('重连读回已经存好的正文，仅精度不同不再请求写入，新加的字仍待保存',()=>{
 for(const stamp of [1000,2000]){
  const before=copy(original);
  before.chapters[0].updated=1000;
  const local=copy(before);
  local.chapters[0].body='保存时断线。';local.chapters[0].updated=1822;
  const remote=copy(local);
  remote.version++;
  remote.chapters[0].updated=stamp;remote.chapters[0].revision_id='accepted';
  const result=merge(before,local,remote);
  assert.deepEqual(result.conflicts,[]);
  assert.deepEqual(result.value,remote);
  local.chapters[0].body+='继续补写。';
  const renewed=merge(remote,local,remote);
  assert.equal(renewed.value.chapters[0].body,local.chapters[0].body);
  assert.equal(sameDraft(renewed.value,remote),false);
  local.chapters[0].body=remote.chapters[0].body;
  local.chapters[0].title='另改的标题';
  const renamed=merge(before,local,remote);
  assert.equal(renamed.value.chapters[0].title,'另改的标题');
  assert.equal(sameDraft(renamed.value,remote),false);
 }
});
test('核对设定卡的作者输入和可见范围，允许旧稿缺字段与返回顺序变化',()=>{
 const sent={records:[
  {id:'r',type:'人物',name:'青石',description:'石匠',aliases:['阿石','Kai','KAI','ß','ss'],
   private:true,knowledge_scope:{known_by:['a'],private:true},valid_start:'',valid_end:''},
  {id:'s',type:'',name:'',description:''},
 ],memory:[],plot:{setup:[],develop:[],payoff:[]}};
 const remote=copy(sent);
 remote.records[0].aliases=['阿石','Kai','ß'];
 remote.records[0].knowledge_scope={private:true,known_by:['a']};
 Object.assign(remote.records[1],{name:'未命名',type:'其他',aliases:[],known_by:['a']});
 remote.records.reverse();
 assert.equal(matchesDraftReferences(sent,remote),true);
 for(const edit of [{aliases:['阿石']},{description:'旧卡'},{private:false},{knowledge_scope:{known_by:[]}}]){
  const wrong=copy(remote);
  Object.assign(wrong.records[1],edit);
  assert.equal(matchesDraftReferences(sent,wrong),false);
 }
 assert.equal(matchesDraftReferences(sent,{...remote,records:[]}),false);
});

test('记忆核对容许来源重定位、过期和拒绝历史，不能漏掉本次确认',()=>{
 const sent={records:[],memory:[
  {id:'m',type:'人物',name:'阿玲',status:'已确认',source_start:0,note:'新内容'},
  {id:'n',type:'人物',name:'阿月',status:'待确认'},
 ],plot:{setup:[],develop:[],payoff:[]}};
 const remote=copy(sent);
 remote.memory[0].source_start=5;
 remote.memory[1].status='candidate';
 remote.memory.push({id:'old',status:'已拒绝'});
 assert.equal(matchesDraftReferences(sent,remote),true);
 remote.memory[0].status='stale';
 assert.equal(matchesDraftReferences(sent,remote),true);
 remote.memory[0].status='candidate';
 assert.equal(matchesDraftReferences(sent,remote),false);
 remote.memory[0].status='已确认';
 remote.memory[0].note='旧内容';
 assert.equal(matchesDraftReferences(sent,remote),false);
 remote.memory=remote.memory.slice(1);
 assert.equal(matchesDraftReferences(sent,remote),false);
});

test('旧伏笔补号后按阶段、文字和数量核对，同文卡片保持各自编号',()=>{
 const sent={records:[],memory:[],plot:{setup:['  旧卡  ',' ',{id:'a',text:'同文'},{id:'b',text:'同文'}],develop:[],payoff:[]}};
 const remote=copy(sent);
 remote.plot.setup=[{id:'b',text:'同文'},{id:'new',text:'旧卡'},{id:'a',text:'同文'}];
 assert.equal(matchesDraftReferences(sent,remote),true);
 remote.plot.setup[0].id='other';
 assert.equal(matchesDraftReferences(sent,remote),false);
 remote.plot.setup[0].id='b';
 remote.plot.develop.push(remote.plot.setup.pop());
 assert.equal(matchesDraftReferences(sent,remote),false);
 remote.plot.setup.push(remote.plot.develop.pop());
 remote.plot.setup.splice(1,1);
 assert.equal(matchesDraftReferences(sent,remote),false);
});

test('核对别名时区分 ı 和 i，接受书库对 ẞ、ß、希腊语词尾和特殊空白的去重',()=>{
 const sent={records:[{id:'r',type:'人物',name:'甲',description:'',
  aliases:['ı','i','ẞ','SS','ß','Σ','σ','ς','ΟΣ','οσ','\u0085老丁\u001d','老丁']}],
  memory:[],plot:{setup:['\u001c旧卡\u0085','\ufeff新卡'],develop:[],payoff:[]}};
 const remote=copy(sent);
 remote.records[0].aliases=['ı','i','ẞ','Σ','ΟΣ','老丁'];
 remote.plot.setup=[{id:'a',text:'旧卡'},{id:'b',text:'\ufeff新卡'}];
 assert.deepEqual(normalizeAliases(sent.records[0].aliases),remote.records[0].aliases);
 assert.deepEqual(normalizeAliases(['I','ı','i','İ','i\u0307']),['I','ı','İ']);
 assert.deepEqual(normalizeAliases(['🌙'.repeat(100)]),['🌙'.repeat(100)]);
 assert.equal(normalizeAliases(['🌙'.repeat(101)]),null);
 assert.equal(normalizeAliases(Array(21).fill('名')),null);
 assert.equal(normalizeAliases([null]),null);
 assert.equal(matchesDraftReferences(sent,remote),true);
 remote.records[0].aliases.splice(1,1);
 assert.equal(matchesDraftReferences(sent,remote),false);
});

console.log(JSON.stringify({passed:true,cases},null,2));
