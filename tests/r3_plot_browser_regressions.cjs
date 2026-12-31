'use strict';

// 以隔离样书实测伏笔看板、全文搜索和故事结构之间的来源、阶段及冲突保护。
// 每章原句前都含超出单个 UTF-16 码元的字符，同时检查正文选区。
const assert=require('node:assert/strict');
const {openView}=require('./_studio_ui_helper.cjs');
const linkPath='/api/story/foreshadow-links';
const plotText='锦囊钥匙',q1='铜鸟栖息在樟树枝头。',q2='石下藏了一把黑伞。',q3='青灯不灭。';
const firstPrefix='序章🎋',secondPrefix='晚春🌸',thirdPrefix='荷塘🪷';
require('./_workspace_cases.cjs')(async({api,read,test,saved,openSibling})=>{
 async function setup(page,book,n=1){
   const original=await read(book);
   original.chapters[0].body=firstPrefix+q1;
   original.chapters[1].body=secondPrefix+q2;
   original.chapters.push({id:'end_'+book.id,title:'第三章 荷塘',body:thirdPrefix+q3,status:'草稿'});
   await api(book.id,'/api/state',original,'PUT');
   const item=await api(book.id,'/api/plot',{text:plotText});
   const other=await api(book.id,'/api/plot',{text:'另一张无关卡'});
   const plans=[{chapter_id:book.first,kind:'plant',source_quote:q1,note:'锦囊埋设'},
     {chapter_id:book.second,kind:'develop',source_quote:q2,note:'锦囊推进'},
     {chapter_id:original.chapters[2].id,kind:'payoff',source_quote:q3,note:'锦囊回收'}];
   const links=[];
   for(const p of (n===0?[{kind:'plant',note:'暂未绑定'}]:plans.slice(0,n)))links.push(await api(book.id,linkPath,{plot_id:item.id,...p}));
   await api(book.id,linkPath,{plot_id:other.id,...plans[1],note:'另一张卡独立来源'});
   const p=await openSibling(page,book);
   const current=()=>api(book.id,linkPath).then(d=>d.foreshadowing.filter(l=>l.plot_id===item.id));
   const cards=()=>read(book).then(s=>Object.values(s.plot).flat());
   const open=async(p,which=item)=>{
     if(await p.evaluate(()=>view!=='plot'))await openView(p,'plot');
     await p.locator('[data-plot-move="'+which.id+'"]').click();await p.locator('#plotSourceQuote').waitFor();
   };
   return {item,other,links,p,current,cards,open};
 }
 const submit=async(p)=>{
   await p.locator('.author-form [type=submit]').click();
   await p.waitForFunction(()=>!document.querySelector('.author-form')||document.querySelector('.author-form .form-error')?.textContent);
   return {open:!!await p.locator('.author-form').count(),error:(await p.locator('.author-form .form-error').allTextContents()).join('')};
 };
 const search=async(p,q)=>{
   await openView(p,'search');
   await p.locator('#searchInput').fill(q);
   const response=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/search');
   await p.locator('[data-action=search]').click();
   const r=await response;
   await p.waitForFunction(()=>!document.querySelector('#searchResults')?.textContent.includes('输入关键词'));
   const cards=await p.locator('[data-search-result-type=foreshadow]').evaluateAll(a=>a.map(e=>({text:e.innerText,buttons:e.querySelectorAll('button').length})));
   return {status:r.status(),cards};
 };
 await test('BX01 同卡三阶段分别定位原文',async({page,book})=>{
   const {p,links,other,open}=await setup(page,book,3),found=[];
   for(const link of links){
     await open(p);
     const count=await p.locator('[data-plot-source]').count();
     await p.locator('[data-plot-source="'+link.id+'"]').click();
     await p.locator('#chapterBody').waitFor();
     const pos=await p.locator('#chapterBody').evaluate(e=>({chapter:activeChapter,selected:e.value.slice(e.selectionStart,e.selectionEnd)}));
     found.push({count,rightChapter:pos.chapter===link.chapter_id,rightQuote:pos.selected===link.source_quote});
   }
   await open(p,other);
   const isolated=await p.locator('[data-plot-source]').count()===1;
   assert.ok(isolated&&found.every(v=>v.count===3&&v.rightChapter&&v.rightQuote));
 });
 await test('BX02 同卡三阶段全文检索',async({page,book})=>{
   const {p}=await setup(page,book,3);
   const result=await search(p,plotText);
   assert.equal(result.status,200);assert.equal(result.cards.length,3);
   for(const [note,title] of [['锦囊埋设','石桥'],['锦囊推进','秋雨'],['锦囊回收','荷塘']]){
     assert.equal(result.cards.filter(c=>c.text.includes(note)&&c.text.includes(title)).length,1);
   }
 });
 await test('BX03 归档后搜索、看板与故事链接同步隐藏',async({page,book})=>{
   const {p,current,item,cards,other}=await setup(page,book);
   await openView(p,'plot');
   p.once('dialog',d=>d.accept());
   await p.locator('[data-plot-archive="'+item.id+'"]').click();
   await p.locator('[data-plot-archive="'+item.id+'"]').waitFor({state:'detached'});
   await saved(p);
   const links=(await current()).length,remaining=await cards(),otherVisible=remaining.some(x=>x.id===other.id);
   const result=await search(p,plotText);
   assert.equal(links,0);assert.ok(otherVisible);assert.equal(result.status,200);assert.equal(result.cards.length,0);
 });
 await test('BX04 未绑定链接仅改备注不自动绑定章节',async({page,book})=>{
   const {p,current,links}=await setup(page,book,0);
   await openView(p,'story');
   await p.locator('[data-action=editForeshadow][data-story-id="'+links[0].id+'"]').click();
   const initial=await p.locator('#storyForeshadowChapter').inputValue();
   await p.locator('#storyForeshadowNote').fill('保留为纯计划');
   await p.locator('.story-modal [data-ok]').click();
   await p.locator('.story-modal').waitFor({state:'detached'});
   const [after]=await current();
   assert.equal(initial,'');assert.equal(after.chapter_id,null);assert.equal(after.note,'保留为纯计划');
 });
 await test('BX05 另一窗口改备注后从看板提交旧备注',async({page,book})=>{
   const {p,current,links,open}=await setup(page,book);
   await open(p);
   await p.locator('#plotEvidenceLink').selectOption(links[0].id);
   await p.locator('#plotSourceNote').fill('旧窗口备注');
   const peer=await openSibling(page,book);
   await openView(peer,'story');
   await peer.locator('[data-action=editForeshadow][data-story-id="'+links[0].id+'"]').click();
   await peer.locator('#storyForeshadowNote').fill('另一窗口先保存的备注');
   await peer.locator('.story-modal [data-ok]').click();
   await peer.locator('.story-modal').waitFor({state:'detached'});
   assert.equal((await current())[0].note,'另一窗口先保存的备注');
   const result=await submit(p),items=await current();
   assert.equal(items.length,1);assert.equal(items[0].note,'另一窗口先保存的备注');assert.ok(result.open&&result.error);
   assert.equal(await p.locator('#plotSourceNote').inputValue(),'旧窗口备注');
 });
 await test('BX06 另一窗口改卡片后从看板提交来源',async({page,book})=>{
   const {p,current,item,links,open,cards}=await setup(page,book);
   await open(p);await p.locator('#plotEvidenceLink').selectOption(links[0].id);
   await p.locator('#plotSourceNote').fill('旧窗口备注');
   const peer=await openSibling(page,book);
   await openView(peer,'plot');
   await peer.locator('[data-plot-edit="'+item.id+'"]').click();
   await peer.locator('#plotText').fill('另一窗口更新后的卡片');
   assert.ok(!(await submit(peer)).open);
   assert.equal((await cards()).find(x=>x.id===item.id).text,'另一窗口更新后的卡片');
   const result=await submit(p),after=(await cards()).find(x=>x.id===item.id),ls=await current();
   assert.ok(result.open&&result.error);assert.equal(await p.locator('#plotSourceNote').inputValue(),'旧窗口备注');
   assert.equal(after.text,'另一窗口更新后的卡片');assert.equal(ls[0].note,links[0].note);
 });
 await test('BX07 由一条已有来源切到另一章节阶段保持原句与备注一致',async({page,book})=>{
   const {p,links,open}=await setup(page,book,3);
   await open(p);
   await p.locator('#plotEvidenceLink').selectOption(links[0].id);
   await p.locator('#plotStage').selectOption('develop');
   await p.locator('#plotSourceChapter').selectOption(book.second);
   const quote=await p.locator('#plotSourceQuote').inputValue(),remark=await p.locator('#plotSourceNote').inputValue(),id=await p.locator('#plotEvidenceLink').inputValue();
   const result=await submit(p);
   assert.ok(id===links[1].id&&quote===q2&&remark===links[1].note);assert.equal(result.open,false);
 });
 const direct=(p,id)=>p.locator('[data-search-link="'+id+'"]');
 await test('BX08 从全文搜索逐条查看三阶段来源，定位包含表情的章节与原句',async({page,book})=>{
   const {p,links}=await setup(page,book,3),results=[];
   for(const link of links){
     assert.equal((await search(p,plotText)).cards.length,3);
     await direct(p,link.id).click();
     await p.locator('#chapterBody').waitFor();
     const pos=await p.locator('#chapterBody').evaluate(e=>({chapter:activeChapter,selected:e.value.slice(e.selectionStart,e.selectionEnd)}));
     results.push({rightChapter:pos.chapter===link.chapter_id,rightQuote:pos.selected===link.source_quote});
   }
   assert.ok(results.every(v=>v.rightChapter&&v.rightQuote));
 });
 await test('BX09 未绑章节不跳转，已绑章节无引文只打开对应章',async({page,book})=>{
   const {p,links,item}=await setup(page,book,0);
   const bound=await api(book.id,linkPath,{plot_id:item.id,kind:'plant',chapter_id:book.second,note:'无引文'});
   const result=await search(p,plotText);
   const unbound=await direct(p,links[0].id).count();
   await direct(p,bound.id).click();
   await p.locator('#chapterBody').waitFor();
   const rightChapter=await p.evaluate(()=>activeChapter)===book.second;
   assert.equal(unbound,0);assert.ok(rightChapter);assert.equal(result.cards.length,2);
 });
 await test('BX10 搜索结果显示后另一窗口归档卡片，旧按钮不得再打开原章节',async({page,book})=>{
   const {p,links,item}=await setup(page,book);
   await search(p,plotText);
   await api(book.id,'/api/plot/'+item.id,{reason:'归档'},'DELETE');
   await direct(p,links[0].id).click();
   await p.locator('#toast').filter({hasText:'伏笔来源已变化'}).waitFor();
   const stayed=await p.evaluate(()=>view==='search');
   assert.ok(stayed);
 });
 await test('BX11 无引文来源章被删除，旧搜索不跳转也不带回旧标题',async({page,book})=>{
   const {p,item}=await setup(page,book,0);
   const bound=await api(book.id,linkPath,{plot_id:item.id,kind:'plant',chapter_id:book.second,note:'无引文'});
   await search(p,plotText);
   await api(book.id,'/api/chapters/'+book.second,{reason:'移除'},'DELETE');
   await direct(p,bound.id).click();
   await p.locator('#toast').filter({hasText:'伏笔来源已变化'}).waitFor();
   const stayed=await p.evaluate(()=>view==='search');
   await openView(p,'plot');
   const result=await search(p,plotText);
   assert.ok(stayed&&result.cards.length===2&&result.cards.every(c=>!c.text.includes('秋雨')&&c.buttons===0));
 });
 const dirty=p=>p.evaluate(()=>pendingWorkspaceEdits().includes('editor-forms'));
 await test('BX12 取消切换保留手填原句和说明，明确确认后才替换，关闭提醒只标记未保存项',async({page,book})=>{
   const {p,links,open}=await setup(page,book,3);
   await open(p);
   const initial=await dirty(p);
   const select=p.locator('#plotEvidenceLink'),quote=p.locator('#plotSourceQuote'),remark=p.locator('#plotSourceNote');
   await quote.fill('手写的原句');
   await remark.fill('手写的说明');
   const changed=await dirty(p);
   const dialogs=[];
   p.once('dialog',d=>{dialogs.push(d.type());return d.dismiss()});
   await select.selectOption(links[1].id);
   const retained=await quote.inputValue()==='手写的原句'&&await remark.inputValue()==='手写的说明'&&await select.inputValue()===links[0].id;
   p.once('dialog',d=>{dialogs.push(d.type());return d.accept()});
   await select.selectOption(links[1].id);
   const chosen=await quote.inputValue()===q2&&await remark.inputValue()===links[1].note&&await select.inputValue()===links[1].id;
   await p.locator('.author-form [data-close]').click();
   const closed=await dirty(p);
   assert.ok(!initial&&changed&&retained&&chosen&&!closed);assert.deepEqual(dialogs,['confirm','confirm']);
 });
 await test('BX13 卡片旧内容不能覆盖或归档另一窗口已保存的新版',async({page,book})=>{
   const {p,item,cards}=await setup(page,book);
   await openView(p,'plot');
   await p.locator('[data-plot-edit="'+item.id+'"]').click();
   const initial=await dirty(p);
   await p.locator('#plotText').fill('旧窗口编辑');
   const changed=await dirty(p);
   const path='/api/plot/'+item.id;
   await api(book.id,path,{text:'另一窗口的新标题'},'PATCH');
   const result=await submit(p);
   const inputKept=await p.locator('#plotText').inputValue()==='旧窗口编辑';
   await p.locator('.author-form [data-close]').click();
   const card=p.locator('[data-plot-card-id="'+item.id+'"]');
   const refreshed=(await card.innerText()).includes('另一窗口的新标题');
   await api(book.id,path,{text:'第三次更改'},'PATCH');
   p.once('dialog',d=>d.accept());
   const reply=p.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='DELETE');
   await p.locator('[data-plot-archive="'+item.id+'"]').click();
   const code=(await reply).status();
   const preserved=(await cards()).some(x=>x.id===item.id&&x.text==='第三次更改');
   assert.ok(result.open&&result.error&&!initial&&changed&&inputKept&&refreshed&&code===409&&preserved);
 });
});
