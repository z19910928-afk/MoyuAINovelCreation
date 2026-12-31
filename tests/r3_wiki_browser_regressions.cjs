'use strict';

// 顶栏双链笔记和候选记忆是两条不同的路径。用真实的临时书库核对保存和再次打开。
const assert=require('node:assert/strict');
require('./_workspace_cases.cjs')(async({api,test,seed,switchBook,openSibling})=>{
 const graphPath='/api/studio/wiki/graph',notePath='/api/studio/wiki/note';
 const records=async book=>(await api(book.id,graphPath)).nodes.filter(n=>n.source_kind==='custom_note');
 const modal='.studio-chain-backdrop';
 const open=async page=>{
  await page.locator('#topChainMemoryBtn').click();
  await page.locator('#studioObsGraphHost').waitFor();
 };
 const fresh=async(page,title='临江',body='一叶小舟')=>{
  await open(page);
  await page.locator('[data-wiki-new]').click();
  await page.locator('#wikiEditTitle').fill(title);
  await page.locator('#wikiEditBody').fill(body);
 };
 const submit=async page=>{
  const sent=page.waitForResponse(r=>new URL(r.url()).pathname===notePath);
  await page.locator('[data-wiki-save]').click();
  const response=await sent;
  assert.equal(response.status(),200);
  await page.locator('#wikiEditBody').waitFor({state:'detached'});
  return (await response.json()).note;
 };
 const edit=async(page,id)=>{
  await open(page);
  await page.locator('[data-wiki-mode="note"]').click();
  await page.locator('.studio-chain-node-list [data-wiki-select="'+id+'"]').click();
  await page.locator('[data-wiki-edit-toggle]').click();
  await page.locator('#wikiEditBody').waitFor();
 };
 const value=page=>page.locator('#wikiEditBody').inputValue();
 const dirty=page=>page.evaluate(()=>workspaceCloseReasons().includes('wiki-note'));
 const error=page=>page.locator(modal+' .form-error:visible').waitFor({timeout:4500});
 const noteBody='潮水漫过河堤🌊。\n第二段，留意 [[渡口]]。';
 await test('顶栏进入图谱，笔记手改、别名与常驻状态经过筛选和重开仍一致',async({page,book})=>{
  await fresh(page,'临江',noteBody);
  await page.locator('#wikiEditAliases').fill('渡头，堤岸、渡头');
  await page.locator('#wikiEditPinned').check();
  await page.locator('[data-wiki-filter="pinned"]').click();
  assert.equal(await value(page),noteBody);
  assert.equal(await page.locator('#wikiEditTitle').inputValue(),'临江');
  assert.ok(await page.locator('#wikiEditPinned').isChecked());
  assert.ok(await dirty(page));
  const row=await submit(page);
  assert.equal(await dirty(page),false);
  assert.deepEqual(row.aliases,['渡头','堤岸']);
  assert.ok(row.pinned);
  assert.equal(row.markdown_body,noteBody);
  await page.locator('[data-wiki-close]').click();
  await edit(page,row.id);
  assert.equal(await value(page),noteBody);
  assert.equal(await dirty(page),false);
  assert.equal((await records(book)).filter(n=>n.id===row.id).length,1);
 });
 await test('保存回复还在路上时继续写，较晚的文字保留且再次保存更新原笔记',async({page,book,pause,setHook})=>{
  await fresh(page);
  const gate=pause();
  setHook((route,path)=>path===notePath&&gate.intercept(route));
  await page.locator('[data-wiki-save]').click();
  const first=await gate.ready();
  assert.equal(first.status,200);
  await page.locator('#wikiEditBody').fill('落笔之后又添一句');
  gate.release();
  await page.waitForFunction(()=>!document.querySelector('[data-wiki-save]')?.disabled);
  assert.ok(await dirty(page));
  assert.equal(await value(page),'落笔之后又添一句');
  const saved=await submit(page);
  assert.equal(saved.id,first.data.note.id);
  assert.deepEqual((await records(book)).filter(n=>n.title==='临江').map(n=>n.markdown_body),['落笔之后又添一句']);
 });
 await test('新笔记已落库但回复缺字段，提示核对且同一内容重试不重复建档',async({page,book,setHook})=>{
  await fresh(page);
  let initial=true;
  setHook(async(route,path)=>{
   if(!initial||path!==notePath)return false;
   initial=false;
   const response=await route.fetch();
   assert.equal(response.status(),200);
   await route.fulfill({response,json:{ok:true}});
   return true;
  });
  await page.locator('[data-wiki-save]').click();
  await error(page);
  assert.equal(await value(page),'一叶小舟');
  assert.ok(await dirty(page));
  const [one]=await records(book);
  const again=await submit(page);
  assert.equal(one.id,again.id);
  assert.equal((await records(book)).filter(n=>n.title==='临江').length,1);
 });
 await test('两窗改同一篇笔记，旧窗口保留输入，不能覆盖先存的新稿',async({page,book})=>{
  await fresh(page);
  const one=await submit(page);
  await page.locator('[data-wiki-edit-toggle]').click();
  const peer=await openSibling(page,book);
  await edit(peer,one.id);
  await peer.locator('#wikiEditBody').fill('乙窗定稿');
  await submit(peer);
  await page.locator('#wikiEditBody').fill('甲窗保留的手改');
  const reply=page.waitForResponse(r=>new URL(r.url()).pathname===notePath);
  await page.locator('[data-wiki-save]').click();
  assert.equal((await reply).status(),409);
  await error(page);
  assert.equal(await value(page),'甲窗保留的手改');
  assert.ok(await dirty(page));
  assert.equal((await records(book)).find(n=>n.id===one.id).markdown_body,'乙窗定稿');
 });
 await test('取消关窗、重新新建或切换条目均可继续编辑，明确放弃后才移除提示',async({page})=>{
  await fresh(page);
  let prompts=0;
  page.on('dialog',d=>{prompts++;return d.dismiss()});
  await page.locator('[data-wiki-close]').click();
  assert.equal(await page.locator('#wikiEditBody').count(),1);
  await page.locator('[data-wiki-new]').click();
  await page.locator('.studio-chain-node-list [data-wiki-select]').first().click();
  await page.keyboard.press('Escape');
  assert.equal(prompts,4);
  assert.equal(await value(page),'一叶小舟');
  assert.ok(await dirty(page));
  page.removeAllListeners('dialog');
  page.once('dialog',d=>d.accept());
  await page.locator('[data-wiki-edit-cancel]').click();
  assert.equal(await dirty(page),false);
 });
 await test('切书后的旧笔记可复制，但两本书都不能收到未经确认的保存',async({page,book})=>{
  const other=await seed('不应写入的书');
  await fresh(page);
  await switchBook(page,other);
  assert.equal(await page.locator('#wikiEditBody').count(),1);
  assert.equal(await value(page),'一叶小舟');
  assert.ok(await page.locator('[data-wiki-save]').isDisabled());
  assert.ok(await dirty(page));
  assert.ok(!(await records(other)).some(n=>n.title==='临江'));
  assert.ok(!(await records(book)).some(n=>n.title==='临江'));
 });
 await test('原文和别名超限时不能只保存一部分，收短后保留表情及首尾换行',async({page,book})=>{
  const exact='\n'+'舟'.repeat(23997)+'🌊\n';
  await fresh(page,'长卷',exact+'尾');
  await page.locator('[data-wiki-save]').click();
  await error(page);
  assert.equal(await value(page),exact+'尾');
  await page.locator('#wikiEditBody').fill(exact);
  await page.locator('#wikiEditAliases').fill('名'.repeat(33));
  await page.locator('[data-wiki-save]').click();
  assert.equal((await records(book)).filter(n=>n.title==='长卷').length,0);
  await page.locator('#wikiEditAliases').fill('江岸');
  const note=await submit(page);
  assert.equal((await records(book)).find(n=>n.id===note.id).markdown_body,exact);
 });
 await test('图谱读取中断时可重新读取，重试后才开放笔记输入',async({page})=>{
  await page.evaluate(()=>authorRefreshTopChainBadge(true));
  await page.route('**/api/studio/wiki/graph*',route=>route.fulfill({json:{ok:true}}),{times:1});
  await page.locator('#topChainMemoryBtn').click();
  await error(page);
  assert.ok(await page.locator('[data-wiki-new]').isDisabled());
  await page.locator('[data-wiki-retry]').click();
  await page.locator('#studioObsGraphHost').waitFor();
  assert.ok(await page.locator('[data-wiki-new]').isEnabled());
 });
 await test('编辑关联笔记前说明保存范围，设定名称只读，长说明同步到原卡和当前作品',async({page,book})=>{
  const card=await api(book.id,'/api/records',{type:'人物',name:'林晴',description:'渡口的行人'});
  const p=await openSibling(page,book);
  await edit(p,'entity:'+card.id);
  assert.ok(await p.locator('#wikiEditTitle').evaluate(e=>e.readOnly));
  assert.ok(await p.locator('#wikiEditType').isDisabled());
  assert.match(await p.locator('.studio-chain-editor-box').innerText(),/全书|各版本共用/);
  const body='风过长堤。'.repeat(1001)+'山海。';
  await p.locator('#wikiEditBody').fill(body);
  await submit(p);
  const saved=(await api(book.id,'/api/state')).records.find(r=>r.id===card.id);
  assert.equal(saved.description,body);
  assert.equal(await p.evaluate(id=>state.records.find(r=>r.id===id).description,card.id),body);
  assert.equal(saved.name,'林晴');
 });
 await test('只调整常驻状态不让分支旧笔记覆盖后来更新的全书设定说明',async({page,book})=>{
  const card=await api(book.id,'/api/records',{type:'人物',name:'沈渡',description:'第一版'});
  const old=await api(book.id,notePath,{
   source_entity_id:card.id,title:'沈渡',type:'人物',markdown_body:'最初的双链笔记',pinned:false,
  });
  await api(book.id,'/api/records/'+card.id,{description:'新的设定说明'},'PATCH');
  const peer=await openSibling(page,book);
  await edit(peer,old.note.id);
  assert.equal(await value(peer),'最初的双链笔记');
  await peer.locator('#wikiEditPinned').check();
  const saved=await submit(peer);
  assert.equal(saved.pinned,true);
  assert.equal(saved.markdown_body,'最初的双链笔记');
  assert.equal((await api(book.id,'/api/state')).records.find(r=>r.id===card.id).description,'新的设定说明');
 });
 await test('回复中单条笔记和图谱内容不一致时，保留手改继续核对',async({page,setHook})=>{
  await fresh(page);
  setHook(async(route,path)=>{
   if(path!==notePath)return false;
   const response=await route.fetch(),data=await response.json();
   data.graph.nodes.find(n=>n.id===data.note.id).markdown_body='另一份内容';
   await route.fulfill({response,json:data});
   return true;
  });
  await page.locator('[data-wiki-save]').click();
  await error(page);
  assert.equal(await value(page),'一叶小舟');
  assert.ok(await dirty(page));
 });
 await test('点导出能带走已保存的双链笔记、中文正文和关系图',async({page,book})=>{
  await fresh(page,'江上重逢',noteBody);
  await submit(page);
  const completed=page.waitForEvent('download');
  await page.locator('[data-wiki-export]').click();
  const item=await completed;
  assert.match(item.suggestedFilename(),/\.zip$/i);
  const file=await item.path();
  const check=require('node:child_process').spawnSync(process.env.MOYU_TEST_PYTHON||'python3',['-c',`
import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    assert any(f.endswith('.canvas') for f in z.namelist())
    assert any(sys.argv[2] in z.read(f).decode('utf-8') for f in z.namelist() if f.endswith('.md'))
`,file,noteBody],{encoding:'utf8'});
  assert.equal(check.status,0,check.stderr);
  assert.equal((await records(book)).filter(n=>n.title==='江上重逢').length,1);
 });
 for(const width of [320,390])await test(width+' 像素宽能打开并写入双链笔记，正文和保存按钮不超出窗口',async({page,book})=>{
  await page.setViewportSize({width,height:780});
  await fresh(page,'江上重逢',noteBody);
  const body=page.locator('#wikiEditBody');
  await body.evaluate(e=>e.scrollIntoView({block:'center'}));
  const reach=await page.evaluate(()=>{
   const editor=document.querySelector('.studio-chain-center');
   const after=document.querySelector('.studio-chain-right');
   const save=document.querySelector('[data-wiki-save]');
   const box=save.getBoundingClientRect();
   const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
   return {clear:after.getBoundingClientRect().top>=editor.getBoundingClientRect().bottom-1,
    reachable:save.contains(hit)};
  });
  assert.deepEqual(reach,{clear:true,reachable:true});
  for(const id of ['#wikiEditTitle','#wikiEditBody','[data-wiki-save]','[data-wiki-close]']){
   const field=page.locator(id);
   await field.scrollIntoViewIfNeeded();
   const box=await field.boundingBox();
   assert.ok(box&&box.width>=24&&box.x>=-1&&box.x+box.width<=width+1,id+JSON.stringify(box));
  }
  const row=await submit(page);
  assert.equal((await records(book)).find(n=>n.id===row.id).markdown_body,noteBody);
 });
});
