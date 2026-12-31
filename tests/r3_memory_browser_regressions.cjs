'use strict';

// 真实本地服务、两扇窗口和合成书。按看到的上下文选原句，不让旧记忆指向同名的另一张卡。
const assert=require('node:assert/strict');
const {openView}=require('./_studio_ui_helper.cjs');
require('./_workspace_cases.cjs')(async({api,read,test,saved,openSibling})=>{
 const initial='她收起旧钥匙。';
 const repeated='雨点落在伞面。';
 const body='第一处🪷\r\n'+initial+repeated+'\r\n\r\n又过了一年，荷塘边🌿\r\n'+repeated+'他终于来了。\r\n哈哈哈';
 async function prepare(page,book,{rename=false}={}){
  const data=await read(book);
  data.chapters[0].body=body;
  await api(book.id,'/api/state',data,'PUT');
  const card=await api(book.id,'/api/records',{type:'人物',name:'林晴'});
  const memory=await api(book.id,'/api/memory',{type:'人物',name:'林晴',status:'candidate',
   source_chapter_id:book.first,source_quote:initial});
  if(rename)await api(book.id,'/api/records/'+card.id,{name:'林晴雪'},'PATCH');
  const p=await openSibling(page,book);
  await openView(p,'memory');await saved(p);
  const entry=()=>read(book).then(s=>s.memory.find(m=>m.id===memory.id));
  const path='/api/memory/'+memory.id;
  const button=key=>p.locator('[data-memory'+key+'="'+memory.id+'"]');
  async function edit(quote){
   await button('-reanchor').click();
   const dialog=p.locator('dialog[data-text-request]');
   await dialog.locator('[data-text-input]').fill(quote);
   return {dialog,options:dialog.locator('input[name=memory-match]'),
    confirm:dialog.locator('[data-text-submit]')};
  }
  async function send(button,method='POST',status=200){
   const response=p.waitForResponse(r=>r.request().method()===method&&
    new URL(r.url()).pathname===path+(method==='POST'?'/reanchor':''));
   await button.click();
   assert.equal((await response).status(),status);
   await saved(p);
  }
  return {p,button,edit,send,entry,card,path};
 }

 for(const width of [1440,390,320]){
  await test(width+' 像素下，中文表情和旧换行之后选择第二处原句，再打开原稿仍选对',async({page,book})=>{
   const {p,button,edit,send,entry}=await prepare(page,book);
   await p.setViewportSize({width,height:width>400?1000:700});
   const {dialog,options,confirm}=await edit(repeated);
   assert.equal(await options.count(),2);
   assert.ok(await confirm.isDisabled());
   assert.ok(await dialog.evaluate(d=>d.getBoundingClientRect().left>=0&&d.getBoundingClientRect().right<=innerWidth&&
    d.scrollWidth<=d.clientWidth+1&&[...d.querySelectorAll('label')].every(l=>l.scrollWidth<=l.clientWidth+1)));
   await options.nth(1).check();
   await send(confirm);
   const m=await entry(),start=Array.from(body.slice(0,body.lastIndexOf(repeated))).length;
   assert.equal(m.source_start,start);assert.equal(m.source_end,start+Array.from(repeated).length);
   assert.equal(m.source_quote,repeated);assert.equal(m.stale,false);
   await button('-source').click();
   const offset=body.replace(/\r\n/g,'\n').lastIndexOf(repeated);
   assert.deepEqual(await p.locator('#chapterBody').evaluate(el=>
    [el.selectionStart,el.value.slice(el.selectionStart,el.selectionEnd)]),[offset,repeated]);
   assert.deepEqual(await p.evaluate(()=>[savedSelection.body,savedSelection.start]),[body,body.lastIndexOf(repeated)]);
   assert.equal((await read(book)).chapters[0].body,body);
  });
 }

 await test('连续重叠的原句逐一列出，第二处的位置和字数正确',async({page,book})=>{
  const {edit,send,entry}=await prepare(page,book);
  const {options,confirm}=await edit('哈哈');
  assert.equal(await options.count(),2);assert.ok(await confirm.isDisabled());
  await options.nth(1).check();await send(confirm);
  const m=await entry();
  assert.equal(m.source_start,Array.from(body).length-2);
  assert.equal(m.source_end,Array.from(body).length);
 });

 await test('跨行原句按原稿换行写入，修改后再确认仍能回到这段话',async({page,book})=>{
  const {button,edit,send,entry,p}=await prepare(page,book);
  const quote='荷塘边🌿\r\n'+repeated;
  const {confirm}=await edit(quote.replace('\r\n','\n'));
  await send(confirm);
  const m=await entry();
  assert.equal(m.source_quote,quote);assert.equal(m.status,'candidate');
  await send(button(''),'PATCH');
  assert.equal((await entry()).status,'已确认');
  await button('-source').click();
  assert.equal(await p.locator('#chapterBody').evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),
   quote.replace('\r\n','\n'));
 });

 await test('设定卡改名后确认原记忆，仍按原有身份关联',async({page,book})=>{
  const {button,entry,send,card}=await prepare(page,book,{rename:true});
  const before=await entry();
  assert.equal(before.entity_id,card.id);
  assert.equal((await read(book)).records.find(r=>r.id===card.id).name,'林晴雪');
  assert.equal(before.name,'林晴');
  await send(button(''),'PATCH');
  const after=await entry();
  assert.equal(after.status,'已确认');assert.equal(after.entity_id,card.id);
 });


 // 浏览器只显示一个换行，原稿可同时含 Windows 换行和旧式单回车。
 const passage='石桥下河水正涨。她从桥柱背后找到一个旧铜铃，拿在手心。';
 const crossing='第一声🌿\r\n'+passage;
 const oldPrefix='旧稿🪷\r\n'+crossing+'\r过了一年。\r\n';
 const oldBody=oldPrefix+crossing+'\r\n尾声。';
 const visible=text=>text.replace(/\r\n?/g,'\n');
 async function oldEditor(page,book,plot=false){
  const data=await read(book);data.chapters[0].body=oldBody;
  await api(book.id,'/api/state',data,'PUT');
  const card=plot?await api(book.id,'/api/plot',{text:'铜铃'}):null;
  const p=await openSibling(page,book),input=p.locator('#chapterBody');
  assert.equal(await input.inputValue(),visible(oldBody));
  const select=async quote=>{
   const end=visible(oldPrefix+crossing).length,start=end-visible(quote).length;
   await input.evaluate((el,[low,high])=>{
    el.focus();el.setSelectionRange(low,high,'backward');captureSelection();
   },[start,end]);
   return [start,end];
  };
  return {p,input,select,card};
 }

 await test('旧换行的原句遇到正文未变的保存回执，选区和输入法状态不应重置',async({page,book})=>{
  const {p,input,select}=await oldEditor(page,book);
  const bounds=await select(crossing);
  const states=await input.evaluate(async el=>{
   receiveState(await readServerState());
   const first=[el.selectionStart,el.selectionEnd];
   el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
   receiveState(await readServerState());
   const deferred=editorInputBindings.get(el).deferred;
   el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
   await new Promise(r=>setTimeout(r,30));
   return [first,deferred,[el.selectionStart,el.selectionEnd],chapter().body,savedSelection.body];
  });
  assert.deepEqual(states,[bounds,false,bounds,oldBody,oldBody]);
  await saved(p);
  assert.equal((await read(book)).chapters[0].body,oldBody);
 });

 await test('旧稿组字期间收到相同正文，提交文字不误报冲突也不丢字',async({page,book})=>{
  const {p,input,select}=await oldEditor(page,book);
  await select(crossing);
  await input.evaluate(async el=>{
   el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
   receiveState(await readServerState());
   el.setRangeText('两声铃响',el.selectionStart,el.selectionEnd,'end');
   el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,data:'两声铃响'}));
   el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'两声铃响'}));
   await new Promise(r=>setTimeout(r,30));
  });
  assert.equal(await p.evaluate(()=>!!mergePending),false);
  await saved(p);
  const expected=visible(oldPrefix)+'两声铃响\n尾声。';
  assert.equal(await input.inputValue(),expected);
  assert.equal(visible((await read(book)).chapters[0].body),expected);
 });

 for(const quote of [passage,crossing]){
  await test('旧稿中的'+(quote===passage?'单行':'跨行')+'选段审校能精确回指第二处原句',async({page,book})=>{
   const {p,select}=await oldEditor(page,book);
   await select(quote);
   const result=await p.evaluate(async()=>{
    await authorRunCurrentManuscriptEditorialAudit();
    const target=authorManuscriptAuditTarget;
    return [target._selectionOrigin,target.source.range];
   });
   const end=Array.from(oldPrefix+crossing).length;
   assert.deepEqual(result,[true,{start:end-Array.from(quote).length,end,quote}]);
   assert.equal((await read(book)).chapters[0].body,oldBody);
  });
 }

 await test('伏笔来源选中跨行重复句，用第二处的原始换行与字符位置保存',async({page,book})=>{
  const {p,select,card}=await oldEditor(page,book,true);
  await select(crossing);
  await openView(p,'plot');
  await p.locator('[data-plot-move="'+card.id+'"]').click();
  assert.equal(await p.locator('#plotSourceQuote').inputValue(),visible(crossing));
  await p.locator('.author-form [type=submit]').click();
  await p.waitForFunction(()=>!document.querySelector('.author-form')||document.querySelector('.author-form .form-error')?.textContent);
  assert.equal(await p.locator('.author-form').count(),0);
  await saved(p);
  const result=await api(book.id,'/api/story/foreshadow-links');
  const link=result.foreshadowing.find(x=>x.plot_id===card.id);
  const start=Array.from(oldPrefix).length;
  assert.deepEqual([link.source_quote,link.source_start,link.source_end],[crossing,start,start+Array.from(crossing).length]);
  assert.equal((await read(book)).chapters[0].body,oldBody);
 });



 await test('改稿后已过期的原句恰好在旧位置重复，不误跳到新段落',async({page,book})=>{
  const {p,button,entry}=await prepare(page,book);
  await api(book.id,'/api/chapters/'+book.first,{body:body+initial},'PATCH');
  const old=await entry();
  assert.ok(old.stale);assert.equal(old.source_quote,initial);
  await p.evaluate(async()=>{receiveState(await readServerState());render()});
  await button('-source').click();
  assert.equal(await p.evaluate(()=>view),'memory');
  assert.match(await p.locator('#toast').textContent(),/重新定位/);
 });
 await test('成功回执迟到期间别人重新审查同一条记忆，界面不再宣称保留旧结果',async({page,book,pause})=>{
  const {p,button,path,entry}=await prepare(page,book);
  const gate=pause();await p.route('**'+path,route=>gate.intercept(route));
  try{
   await button('').click();
   const earlier=await gate.ready();assert.equal(earlier.status,200);assert.equal(earlier.data.status,'已确认');
   await api(book.id,path,{status:'rejected',reason:'后一次人工复核'},'PATCH');
   assert.equal((await entry()).status,'已拒绝');
  }finally{gate.release()}
  await p.evaluate(()=>operationChain);await saved(p);
  assert.match(await button('').locator('xpath=ancestor::article').textContent(),/已拒绝/);
  assert.match(await p.locator('#toast').textContent(),/核对/);
 });
 await test('没有有效回执的确认操作不会提示记忆已确认',async({page,book})=>{
  const {p,button,path,entry}=await prepare(page,book);
  await p.route('**'+path,route=>route.fulfill({status:200,json:{}}));
  await button('').click();
  await p.evaluate(()=>operationChain);await saved(p);
  assert.equal((await entry()).status,'candidate');
  assert.match(await p.locator('#toast').textContent(),/核对/);
 });
 await test('提交记忆期间不会弹出会被旧回执清掉的第二个输入框',async({page,book,pause})=>{
  const {p,button,path}=await prepare(page,book);
  const gate=pause();await p.route('**'+path,route=>gate.intercept(route));
  try{
   await button('').click();
   assert.equal((await gate.ready()).status,200);
   assert.ok(await button('-reject').isDisabled());
  }finally{gate.release()}
  await p.evaluate(()=>operationChain);await saved(p);
  assert.ok(await button('-reject').isEnabled());
 });
 await test('拒绝理由按字符检查服务上限，保留完整表情和结尾',async({page,book})=>{
  const {p,button,path,send}=await prepare(page,book);
  await button('-reject').click();
  const dialog=p.locator('dialog[data-text-request]'),input=dialog.locator('[data-text-input]');
  const message='雨'.repeat(999)+'🌈'+'荷'.repeat(998)+'好。';
  await input.fill(message+'超');
  const confirm=dialog.locator('[data-text-submit]');
  assert.ok(await confirm.isDisabled());assert.equal(await input.inputValue(),message+'超');
  await input.fill(message);
  const request=p.waitForRequest(req=>req.method()==='PATCH'&&new URL(req.url()).pathname===path);
  await send(confirm,'PATCH');assert.equal((await request).postDataJSON().reason,message);
 });
 await test('摘录超出两千个原稿字符时不丢输入，缩短后可正常定位',async({page,book})=>{
  const {p,edit,send,entry}=await prepare(page,book);
  const valid='雨'.repeat(998)+'🌈\r\n'+'荷'.repeat(998)+'。',long=valid+'尾';
  await api(book.id,'/api/chapters/'+book.first,{body:body+long},'PATCH');
  await p.evaluate(async()=>{receiveState(await readServerState());render()});
  const {dialog,confirm}=await edit(long.replace('\r\n','\n'));
  const input=dialog.locator('[data-text-input]');
  assert.ok(await confirm.isDisabled());
  assert.equal(await input.inputValue(),long.replace('\r\n','\n'));
  await input.fill(valid.replace('\r\n','\n'));await send(confirm);
  assert.equal((await entry()).source_quote,valid);
 });



 const taggedName='许棠',taggedCard={type:'人物',name:taggedName};
 async function tagged(page,book,earlyCard=false){
  const add=()=>api(book.id,'/api/records',taggedCard);
  const first=earlyCard?await add():null;
  const input=page.locator('#chapterBody');
  await input.fill('山谷里有雨。\n【人物】'+taggedName+'，药铺的学徒。');
  await openView(page,'memory');await saved(page);
  const state=await read(book),m=state.memory.find(item=>item.key==='人物:'+taggedName);
  assert.ok(m?.source_span_id&&m.status==='candidate'&&!m.stale);
  assert.equal(m.entity_id,first?.id||null);
  const archive=id=>api(book.id,'/api/records/'+id,{reason:'归档旧设定'},'DELETE');
  if(first)await archive(first.id);
  const card=await add();
  const p=await openSibling(page,book);
  await openView(p,'memory');await saved(p);
  const button=p.locator('[data-memory="'+m.id+'"]');
  await button.waitFor();
  const memory=()=>read(book).then(data=>data.memory.find(x=>x.id===m.id));
  const path='/api/memory/'+m.id;
  return {card,first,add,archive,p,button,memory,path};
 }
 await test('先捕获章节标记、后创建唯一同类同名卡，手动确认才能补上关联',async({page,book})=>{
  const {card,p,button,memory,path}=await tagged(page,book);
  assert.equal((await memory()).entity_id,null);
  assert.equal(await button.textContent(),'关联同名卡并确认');
  const prior=await read(book);
  const expected=await memory();
  const valid={status:'accepted',bind_tag_entity_id:card.id,expected_memory:expected,
   expected_revision_id:expected.current_revision_id};
  for(const change of [{expected_memory:undefined},{expected_revision_id:undefined},
    {bind_tag_entity_id:'another_card'},{source_quote:expected.source_quote},{key:'另一个人物'}]){
   const status=await p.evaluate(async({path,data})=>(await fetch(path,{method:'PATCH',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})).status,{path,data:{...valid,...change}});
   assert.equal(status,409);
   assert.equal((await read(book)).version,prior.version);
  }
  await button.click();await p.evaluate(()=>operationChain);await saved(p);
  const savedRow=await memory();
  assert.equal(savedRow.status,'已确认');
  assert.equal(savedRow.entity_id,card.id);
  assert.ok(savedRow.assertion_id&&!savedRow.stale);
  await p.reload();await saved(p);
  assert.equal((await memory()).entity_id,card.id);
 });

 for(const scenario of ['新添同名卡','归档后又建同名卡','原卡已归档','原卡改了类型']){
  await test('章节标记补关联遇到'+scenario+'，不能换成另一个人',async({page,book})=>{
   const {card,p,button,memory,path}=await tagged(page,book,scenario==='原卡已归档');
   // 第一窗口先调整设定卡。第二窗口保留打开时的候选和看到的卡片。
   if(scenario!=='原卡已归档')await page.evaluate(async({id,scenario,record})=>{
    const write=async(url,method,payload)=>{
     const r=await fetch(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
     if(!r.ok)throw new Error(String(r.status));
    };
    if(scenario==='归档后又建同名卡')await write('/api/records/'+id,'DELETE',{reason:'旧卡不用'});
    if(scenario==='原卡改了类型')await write('/api/records/'+id,'PATCH',{type:'地点'});
    else await write('/api/records','POST',record);
   },{id:card.id,scenario,record:taggedCard});
   const before=await read(book);
   const response=p.waitForResponse(r=>r.request().method()==='PATCH'&&new URL(r.url()).pathname===path);
   await button.click();assert.equal((await response).status(),409);
   await p.evaluate(()=>operationChain);await saved(p);
   const after=await memory();
   assert.equal(after.status,'candidate');assert.equal(after.entity_id,null);
   assert.equal((await read(book)).version,before.version);
  });
 }
 await test('标记已对应两张同类同名卡时，界面不提交确认',async({page,book})=>{
  const {p,add,button,memory,path}=await tagged(page,book);
  await add();await p.evaluate(async()=>{receiveState(await readServerState());render()});
  let calls=0;
  p.on('request',r=>{if(r.method()==='PATCH'&&new URL(r.url()).pathname===path)calls++});
  await button.click();await p.evaluate(()=>operationChain);
  assert.equal(calls,0);
  assert.match(await p.locator('#toast').textContent(),/多张/);
  assert.equal((await memory()).entity_id,null);
 });


 for(const change of ['章节','记忆']){
  await test('另一窗口先改了'+change+'，旧原句选择不会覆盖新记录',async({page,book})=>{
   const {p,edit,send,entry,path}=await prepare(page,book);
   const {options,confirm}=await edit(repeated);await options.nth(1).check();
   if(change==='章节')await api(book.id,'/api/chapters/'+book.first,{body:body+'又下起了雨。'},'PATCH');
   else await api(book.id,path,{status:'rejected',reason:'已有校对意见'},'PATCH');
   const updated=await read(book);
   await send(confirm,'POST',409);
   const old=updated.memory.find(m=>path.endsWith('/'+m.id));
   assert.deepEqual(await entry(),old);
   assert.equal((await read(book)).version,updated.version);
   assert.deepEqual(await p.evaluate(id=>state.memory.find(m=>m.id===id),old.id),old);
  });
 }
});
