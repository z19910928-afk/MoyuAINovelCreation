'use strict';

// 在按下与抬起之间放回真实书库结果，验证按钮在两次事件之间不会被页面重画吞掉。
const assert = require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({test,saved,api,refreshPosition,switchBook,seed})=>{
 const settled = p=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
 // 使用真实书库的旧快照。保存一旦确认，后来才返回的旧稿不能夺走下一次按键。
 async function delayedEditorRead({page,book,pause,setHook},reloadAll){
  await saved(page);
  await page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&!authorOutlineMetaPromise);
  const gate=pause();
  setHook((route,path,req)=>path==='/api/state'&&req.method()==='GET'&&
   req.headers()['x-moyu-project']===book.id&&gate.intercept(route));
  const task=await page.evaluateHandle(all=>({done:all?MoyuStudioCenter.reloadAll():reconnect()}),reloadAll);
  assert.equal((await gate.ready()).status,200);
  return async()=>{gate.release();await task.evaluate(t=>t.done);await settled(page)};
 }
 await test('自动保存后才收到旧稿，正文继续接收下一次按键，重开保留完整文字',async ctx=>{
  const {page,book}=ctx,field=page.locator('#chapterBody');
  const initial=await field.inputValue();
  const finish=await delayedEditorRead(ctx,false);
  await field.focus();
  await field.evaluate(el=>el.setSelectionRange(2,2));
  await page.keyboard.press('a');
  await saved(page);
  const accepted=await api(book.id,'/api/state');
  assert.equal(accepted.chapters.find(c=>c.id===book.first).body,initial.slice(0,2)+'a'+initial.slice(2));
  await finish();
  assert.equal(await page.evaluate(()=>confirmedState.version),accepted.version);
  assert.deepEqual(await field.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,3,3]);
  await page.keyboard.press('b');
  await saved(page);
  const body=initial.slice(0,2)+'ab'+initial.slice(2);
  assert.equal(await field.inputValue(),body);
  assert.deepEqual(await refreshPosition(page),{requested:book.id,project:book.id,chapter:book.first,body});
 });
 for(const key of ['body','title']){
  await test('助手回读时'+(key==='body'?'正文':'章名')+'正在组字，选字后可继续输入且没有残留拼音',async ctx=>{
   const {page,book}=ctx;
   const field=page.locator(key==='body'?'#chapterBody':'#chapterTitle');
   const initial=await field.inputValue();
   const finish=await delayedEditorRead(ctx,true);
   await field.focus();
   await field.evaluate(el=>el.setSelectionRange(2,2));
   const node=await field.elementHandle();
   // Chromium 用浏览器自身的组合输入。其它内核用组合事件复核控件生命周期。
   const chromium=page.context().browser().browserType().name()==='chromium';
   const session=chromium?await page.context().newCDPSession(page):null;
   if(session)await session.send('Input.imeSetComposition',{text:'qiu',selectionStart:3,selectionEnd:3});
   else{
    await field.dispatchEvent('compositionstart',{data:'qiu'});
    // Firefox 的 insertText 会自行提前产生 compositionend。按键输入保留尚未提交的组合状态。
    await page.keyboard.type('qiu');
   }
   const composing=()=>node.evaluate(el=>el.isConnected&&el===document.activeElement&&editorInputBindings.get(el)?.composing);
   assert.equal(await composing(),true);
   await finish();
   assert.equal(await composing(),true);
   assert.equal(await field.inputValue(),initial.slice(0,2)+'qiu'+initial.slice(2));
   if(session)await session.send('Input.insertText',{text:'秋'});
   else{
    await field.evaluate(el=>el.setSelectionRange(2,5));
    await page.keyboard.insertText('秋');
    await field.dispatchEvent('compositionend',{data:'秋'});
   }
   await settled(page);
   assert.deepEqual(await field.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,3,3]);
   await page.keyboard.press('b');
   await saved(page);
   const expected=initial.slice(0,2)+'秋b'+initial.slice(2);
   assert.equal(await field.inputValue(),expected);
   const remote=await api(book.id,'/api/state');
   assert.equal(remote.chapters.find(c=>c.id===book.first)[key],expected);
  });
 }
 async function activate(page, button, method, whileHeld) {
  await button.scrollIntoViewIfNeeded();
  if (method==='空格') {
   await button.focus();
   await page.keyboard.down('Space');
  } else {
   await button.hover();
   await page.mouse.down();
  }
  try {
   await whileHeld();
   await settled(page);
   if (method==='移开取消') await page.mouse.move(1,1);
  } finally {
   if (method==='空格') await page.keyboard.up('Space');
   else await page.mouse.up();
  }
  await settled(page);
 }
 for (const method of ['单击','空格','移开取消']) {
  await test('目录刷新恰好落在按下后，选章仍遵循'+method, async({page,book,setHook})=>{
   await saved(page);
   // 等首次大纲补齐「归卷」入口。下面在按下后主动重读目录。
   await page.waitForFunction(()=>!!authorBlueprint);
   const target=page.locator('#workbenchChapters [data-chapter="'+book.second+'"]');
   await target.waitFor();
   await activate(page,target,method,async()=>{
    assert.equal(await page.evaluate(()=>authorRefreshWorkbenchLibrary()),true);
   });
   assert.equal(await page.evaluate(()=>activeChapter),method==='移开取消'?book.first:book.second);
   if (method==='移开取消') {
    await target.click();
    assert.equal(await page.evaluate(()=>activeChapter),book.second);
   }
   // 结尾的待办总数仍可能在读取。先等模拟处理结束，再关闭浏览器的请求环境。
   const inboxRequests=[];
   const track=handle=>setHook((route,path,request)=>{
    const pending=handle(route,path,request);
    if(path==='/api/writing-inbox')inboxRequests.push(pending);
    return pending;
   });
   try{
    await checkRelatedPresses(page,book,method,track);
   }finally{
    setHook(null);
    await Promise.all(inboxRequests);
   }
  });
 }
 async function checkRelatedPresses(page,book,method,setHook){
  const cancel=method==='移开取消';
  const before=(await api(book.id,'/api/state')).chapters;
  // 标题变化不应吞掉“停止”。取消后同一次回放还要继续。
  for(const title of ['石桥','桥下的河水绕过城门','渡口','河东旧城']){
   await api(book.id,'/api/studio/wiki/note',{title,type:'规则',markdown_body:'合成资料。',pinned:true});
  }
  await page.locator('#topChainMemoryBtn').click();
  const graph=page.locator('#studioObsGraphHost');
  await graph.locator('[data-obs-preset="global"]').click();
  const play=graph.locator('[data-obs-animate]'),banner=graph.locator('[data-obs-anim-banner]');
  await play.click();
  let frame;
  await activate(page,graph.locator('[data-stop-anim]'),method,async()=>{
   frame=await banner.innerText();
   await page.waitForFunction(old=>!!authorControlPress?.refresh||
    document.querySelector('#studioObsGraphHost [data-obs-anim-banner]').innerText!==old,frame);
  });
  assert.equal(await play.getAttribute('aria-pressed'),String(cancel));
  if(cancel)await page.waitForFunction(old=>document.querySelector('#studioObsGraphHost [data-obs-anim-banner]').innerText!==old,frame);
  await page.locator('[data-wiki-close]').click();

  // 调用每 30 秒执行的原函数。同一位置已换待办，只能查按下的那条。
  const inbox=Array.from({length:26},(_,i)=>({id:'queue:q'+i,ref_id:'q'+i,kind:'queue',title:'待办'+i,action:'open_job'}));
  const opened=[],jobs=[];
  let release;
  const second=new Promise(done=>{release=done});
  setHook(async(route,path,req)=>{
   if(path==='/api/writing-inbox'){
    const offset=Number(new URL(req.url()).searchParams.get('offset'));
    const response=await route.fetch(),data=await response.json();
    await route.fulfill({response,json:{...data,total_all:26,total:26,counts:{agent:0,analysis:0,review:0,queue:26},
     has_more:offset===0,items:inbox.slice(offset,offset+25)}});
   }else if(path.startsWith('/api/ai/jobs/q')){
    const id=path.split('/').pop();
    opened.push(id);
    await route.fulfill({json:{id,status:'failed',task:'continue',error:'待核对'+id}});
   }else if(path==='/api/ai/queue'&&req.method()==='POST'){
    const {task,source,chapter_id}=req.postDataJSON(),id='example'+jobs.length;
    jobs.push({id,ai_run_id:id+'-run',task,source,chapter_id});
    await route.fulfill({json:{job:{id,status:'queued'}}});
   }else if(path.startsWith('/api/ai/jobs/example')){
    const job=jobs.find(it=>path==='/api/ai/jobs/'+it.id);
    if(job===jobs[1])await second;
    await route.fulfill({json:{...job,status:'success',result:{text:job===jobs[0]?'先完成的甲稿。':'稍后到达的乙稿。',mode:'offline',safe_to_apply:true}}});
   }else return false;
   return true;
  });
  await page.locator('#writingInboxBtn').click();
  await activate(page,page.locator('[data-inbox-next]'),method,()=>page.evaluate(()=>pollWritingInbox()));
  assert.equal(await page.evaluate(()=>writingInboxOffset),cancel?0:25);
  if(!cancel)await page.locator('[data-inbox-prev]').click();
  const first=page.locator('[data-inbox-row="queue:q0"] [data-inbox-open]');
  await first.waitFor();
  inbox.reverse();
  await activate(page,first,method,()=>page.evaluate(()=>pollWritingInbox()));
  if(cancel)await page.locator('[data-inbox-row="queue:q25"]').waitFor();
  else await page.locator('[data-inbox-job-dialog] [data-close]').click();
  assert.deepEqual(opened,cancel?[]:['q0']);

  // 两份候选都来自本地模拟。选用 A 仅进入比较，不能越过确认直接写入正文。
  await page.locator('#topModulesBtn').click();
  await page.locator('#topModulesMenu [data-top-view="assistant"]').click();
  await page.locator('#studioMultiAgentDesk [data-ma-ab-pk]').click();
  await page.locator('[data-ab-start]').click();
  try{
   await page.locator('[data-ab-col="b"] .studio-ab-stat').filter({hasText:'生成中'}).waitFor();
   await activate(page,page.locator('[data-ab-pick="a"]'),method,async()=>{
    release();
    await page.waitForFunction(()=>!document.querySelector('[data-ab-start]').disabled);
   });
  }finally{release()}
  assert.equal(jobs.length,2);
  assert.deepEqual(await page.locator('[data-merged-preview]').allTextContents(),cancel?[]:['先完成的甲稿。']);
  if(cancel)assert.equal(await page.locator('[data-ab-body="b"]').innerText(),'稍后到达的乙稿。');
  assert.deepEqual((await api(book.id,'/api/state')).chapters,before);
 }
 await test('打开书时大纲在按下章节后补齐，松开仍打开选中的章节',async({page,book,pause,setHook})=>{
  const gate=pause();
  setHook((route,path,req)=>path==='/api/blueprint'&&req.method()==='GET'&&gate.intercept(route));
  await refreshPosition(page);
  assert.equal((await gate.ready()).status,200);
  const target=page.locator('#workbenchChapters [data-chapter="'+book.second+'"]');
  const original=await target.elementHandle();
  await activate(page,target,'单击',async()=>{
   gate.release();
   await page.waitForFunction(()=>!!authorBlueprint);
   assert.equal(await original.evaluate(node=>node.isConnected),true);
  });
  assert.equal(await page.evaluate(()=>activeChapter),book.second);
  await page.locator('#workbenchChapters [data-volume-adopt-ungrouped]').waitFor();
 });
 async function setup({page,pause,setHook}) {
  await saved(page);
  await page.locator('#topBackHubBtn').click();
  const gate=pause();
  await page.evaluate(()=>{window.previousCatalog=authorConceptionCatalogCache;});
  setHook((route,path)=>{
   if(path==='/api/studio/conception/catalog')return gate.intercept(route);
   return false;
  });
  await page.locator('[data-studio-book-wizard]:visible').first().click();
  const result=await gate.ready();
  assert.equal(result.status,200);
  const hint=page.locator('#wizHint');
  await hint.fill('摆渡人隔着一条河，收到一封来自未来的信。');
  return async()=>{
   gate.release();
   await page.waitForFunction(()=>authorConceptionCatalogCache!==window.previousCatalog);
   await settled(page);
  };
 }
 for(const method of ['单击','空格','移开取消']) {
  await test('题材库在按下开书按钮后返回，仍遵循'+method,async ctx=>{
   const {page}=ctx,release=await setup(ctx);
   let count=0;
   page.on('request',req=>{if(req.url().endsWith('/conception/foundation'))count++});
   const target=page.locator('[data-wiz-direct-foundation]');
   await activate(page,target,method,release);
   if(method==='移开取消'){
    assert.equal(count,0);
    assert.match(await page.locator('#wizHint').inputValue(),/未来的信/);
    await target.click();
   }
   await page.locator('#wizFoundTitle').waitFor({timeout:6000});
   assert.equal(count,1);
  });
 }
 await test('题材库返回时保留正在组合的拼音，选字后不丢内容', async ctx=>{
  const release=await setup(ctx);
  const hint=ctx.page.locator('#wizHint');
  await hint.evaluate(input=>{
   input.focus();
   window.composingInput=input;
   input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'xin'}));
  });
  await release();
  assert.equal(await hint.evaluate(input=>input===window.composingInput),true);
  await hint.evaluate(input=>{
   input.value+='信';
   input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'信'}));
   input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await settled(ctx.page);
  assert.match(await hint.inputValue(),/未来的信。信$/);
 });
 await test('展开提示词后题材库才回到页面，显示已保存的书库默认值',async ctx=>{
  const {page,book}=ctx;
  const prompt='书库中原有的开书提示词';
  await api(book.id,'/api/studio/conception/save-prompt',{system_prompt:prompt});
  await page.evaluate(()=>authorInvalidateCatalog());
  const release=await setup(ctx);
  if(!await page.locator('#wizSysPrompt').isVisible())await page.locator('[data-wiz-toggle-pro]:visible').first().click();
  await page.locator('[data-wiz-ptab="system"]').click();
  await release();
  assert.equal(await page.locator('#wizSysPrompt').inputValue(),prompt);
  assert.match(await page.locator('#wizHint').inputValue(),/未来的信/);
 });
 await test('先切换发书平台后收到旧题材库，页面和缓存仍保留最后选择的平台',async({page,pause,setHook})=>{
  await saved(page);
  await page.locator('#topBackHubBtn').click();
  const gate=pause();
  const path='/api/studio/conception/catalog';
  setHook((route,p)=>p===path&&gate.intercept(route));
  await page.locator('[data-studio-book-wizard]:visible').first().click();
  assert.equal((await gate.ready()).status,200);
  const target=page.locator('[data-wiz-platform="jinjiang"]');
  const first=page.waitForResponse(r=>r.url().includes(path+'?platform=fanqie'));
  await target.click();
  await page.waitForFunction(()=>authorConceptionCatalogPlatform==='jinjiang');
  gate.release();
  await (await first).finished();
  await settled(page);
  assert.equal(await target.getAttribute('aria-pressed'),'true');
  assert.equal(await page.evaluate(()=>authorConceptionCatalogPlatform),'jinjiang');
 });
 await test('提示词保存后，旧的题材库请求不能重新写入已失效的缓存',async({page,book,pause,setHook})=>{
  const gate=pause();
  const path='/api/studio/conception/';
  setHook((route,p)=>p===path+'catalog'&&gate.intercept(route));
  const request=page.evaluate(()=>authorFetchConceptionCatalog(true,'fanqie'));
  assert.equal((await gate.ready()).status,200);
  await api(book.id,path+'save-prompt',{system_prompt:'修改后的书库设置'});
  await page.evaluate(()=>authorInvalidateCatalog());
  gate.release();
  await request;
  assert.equal(await page.evaluate(()=>authorConceptionCatalogCache===null),true);
  const next=await page.evaluate(()=>authorFetchConceptionCatalog(false,'fanqie'));
  assert.equal(next.saved_prompts.system_prompt,'修改后的书库设置');
 });
 const {openWorkbenchSection}=require('./_studio_ui_helper.cjs');
 const newTask=async book=>(await api(book.id,'/api/writing-agent',{
  request_id:require('node:crypto').randomUUID(),chapter_id:book.first,query:'核对人物对话的语气。',mode:'polish',
 })).session;
 async function taskPanel({page,book,setHook}) {
  await saved(page);
  const row=await newTask(book);
  assert.equal(row.status,'awaiting_authorization',row.error||row.status);
  const requests=[];
  setHook(async(route,path,req)=>{
   if(!path.endsWith('/resume'))return false;
   requests.push({path,...req.postDataJSON()});
   await route.fulfill({status:409,json:{error:'本次测试未授权模型调用'}});
   return true;
  });
  await page.evaluate(()=>authorLoadAgent());
  await openWorkbenchSection(page,'workbenchAgentSection');
  await page.evaluate(()=>authorLoadAgent());
  const section=page.locator('[data-agent-session="'+row.id+'"]');
  return {row,requests,section,button:section.locator('[data-agent-action="authorize"]')};
 }
 for(const method of ['单击','空格','移开取消']) {
  await test('任务列表在按下启动后刷新，仍遵循'+method,async ctx=>{
   const {page}=ctx,{row,button,requests,section}=await taskPanel(ctx);
   const detail=section.locator('details.agent-context-evidence');
   if(await detail.count())await detail.locator('summary').click();
   const original=await button.elementHandle();
   await activate(page,button,method,async()=>{
    await page.evaluate(()=>authorLoadAgent());
    if(method==='空格')assert.equal(await original.evaluate(el=>document.activeElement===el),true);
   });
   if(method==='移开取消'){
    assert.equal(requests.length,0);
    await button.click();
   }
   const expected=[{path:'/api/writing-agent/'+row.id+'/resume',action:'authorize',checkpoint_id:row.checkpoint_id}];
   await section.getByText('本次测试未授权模型调用').waitFor({timeout:3000});
   assert.deepEqual(requests,expected);
   await page.evaluate(()=>authorLoadAgent());
   assert.equal(await original.evaluate(el=>el.isConnected),true);
   assert.equal(await section.getByText('本次测试未授权模型调用').isVisible(),true);
   if(await detail.count())assert.equal(await detail.evaluate(el=>el.open),true);
   // 生成任务与写作任务使用不同的列表。按住一行时，另一行更新进度不得换掉当前按钮。
   const posts=[];
   let characters=12;
   ctx.setHook(async(route,path,req)=>{
    if(path==='/api/ai/queue'&&req.method()==='GET'){
     await route.fulfill({json:{jobs:[
      {id:'retryA',ai_run_id:'runA',chapter_id:ctx.book.first,task:'continue',status:'canceled',result:{billing_state:'not_dispatched'}},
      {id:'jobB',ai_run_id:'runB',chapter_id:ctx.book.second,task:'continue',status:'running',progress:{characters,target_characters:400}}
     ]}});
    }else if(path.endsWith('/retry')&&req.method()==='POST'){
     posts.push([path,req.postDataJSON()]);
     await route.fulfill({status:409,json:{error:'本机测试，不重新生成'}});
    }else return false;
    return true;
   });
   await require('./_studio_ui_helper.cjs').openView(page,'tasks');
   const retry=page.locator('[data-task-retry="retryA"]');
   await retry.waitFor();
   await page.waitForFunction(()=>!queueLoading);
   const node=await retry.elementHandle();
   await activate(page,retry,method,async()=>{
    characters=148;
    await page.evaluate(()=>refreshQueue());
    await page.waitForFunction(()=>queueJobs.some(j=>j.id==='jobB'&&j.progress.characters===148));
    assert.equal(await node.evaluate(el=>el.isConnected),true);
   });
   await page.waitForFunction(()=>!retriesInFlight.size&&!independentWrite);
   assert.deepEqual(posts,method==='移开取消'?[]:[['/api/ai/jobs/retryA/retry',{mode:'original'}]]);
   assert.match(await page.locator('#taskList [data-task-progress]').innerText(),/148/);
  });
 }
 await test('按住启动时另一页已停掉该任务，松开绝不启动旁边的任务',async ctx=>{
  const {page,book}=ctx,{row,button,requests,section}=await taskPanel(ctx);
  const next=await newTask(book);
  await activate(page,button,'单击',async()=>{
   const stopped=await api(book.id,'/api/writing-agent/'+row.id+'/resume',{action:'cancel',checkpoint_id:row.checkpoint_id});
   assert.equal(stopped.session.status,'canceled');
   await page.evaluate(()=>authorLoadAgent());
  });
  assert.equal(await section.getAttribute('data-agent-status'),'canceled');
  assert.equal(await page.locator('[data-agent-session="'+next.id+'"]').getAttribute('data-agent-status'),'awaiting_authorization');
  assert.equal(requests.length,0);
 });
 await test('只更新另一个任务时，启动发往按下的原任务和原检查点',async ctx=>{
  const {page,book}=ctx,{row,section,button,requests}=await taskPanel(ctx);
  const original=await button.elementHandle();
  await activate(page,button,'单击',async()=>{
   const next=await newTask(book);
   assert.notEqual(row.id,next.id);
   await page.evaluate(()=>authorLoadAgent());
  });
  await section.getByText('本次测试未授权模型调用').waitFor({timeout:3000});
  assert.deepEqual(requests,[{path:'/api/writing-agent/'+row.id+'/resume',action:'authorize',checkpoint_id:row.checkpoint_id}]);
  assert.equal(await original.evaluate(el=>el.isConnected),true);
  assert.equal(await page.locator('[data-agent-session]').count(),2);
 });
 await test('文字未变但任务检查点已变，松开不补发授权，下次点击使用新检查点',async ctx=>{
  const {page}=ctx,{row,button,section,requests}=await taskPanel(ctx);
  const original=await button.elementHandle();
  await activate(page,button,'单击',()=>page.evaluate(()=>{
   const host=document.querySelector('#agentSessions');
   authorAgentRows=authorAgentRows.map(row=>({...row,checkpoint_id:'changed'}));
   authorRenderAgent(authorAgentScope(),host);
  }));
  assert.equal(requests.length,0);
  assert.equal(await original.evaluate(el=>el.isConnected),false);
  await button.click();
  await section.getByText('本次测试未授权模型调用').waitFor({timeout:3000});
  assert.deepEqual(requests,[{path:'/api/writing-agent/'+row.id+'/resume',action:'authorize',checkpoint_id:'changed'}]);
 });
 await test('旧的任务读取迟到后，下一次读取仍能取消上一次自动刷新',async ctx=>{
  const {page,pause,setHook}=ctx;
  await taskPanel(ctx);
  const gate=pause();
  setHook((route,path,req)=>path==='/api/writing-agent'&&req.method()==='GET'&&gate.intercept(route));
  const old=page.evaluate(()=>authorLoadAgent());
  assert.equal((await gate.ready()).status,200);
  await page.evaluate(()=>authorLoadAgent());
  const timer=await page.evaluate(()=>authorAgentTimer);
  assert.ok(timer);
  gate.release();
  await old;
  assert.equal(await page.evaluate(()=>authorAgentTimer),timer);
  await page.evaluate(()=>authorLoadAgent());
  assert.notEqual(await page.evaluate(()=>authorAgentTimer),timer);
 });
 await test('目录读取时保留搜索框、正在输入的字、选区和焦点，刷新后能正常筛选',async({page,book})=>{
  await saved(page);
  const filter=page.locator('#workbenchFilter');
  await filter.fill('石桥');
  const initial=await filter.elementHandle();
  await filter.evaluate(input=>{
   input.setSelectionRange(1,2);
   input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'qiao'}));
   authorRefreshWorkbenchLibrary();
  });
  assert.equal(await initial.evaluate(el=>el===document.activeElement),true);
  assert.deepEqual(await filter.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),['石桥',1,2]);
  await filter.evaluate(input=>input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'桥'})));
  await filter.fill('秋雨');
  assert.equal(await page.locator('#workbenchChapters [data-chapter="'+book.first+'"]').isVisible(),false);
  assert.equal(await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').isVisible(),true);
  await filter.clear();
  const collapse=page.locator('[data-library-collapse-toggle]');
  const button=await collapse.elementHandle();
  await page.evaluate(()=>{authorRefreshWorkbenchLibrary();authorRefreshWorkbenchLibrary()});
  assert.equal(await button.evaluate(el=>el.isConnected),true);
  await collapse.click();
  const visible=page.locator('#workbenchChapters [data-tree-branch]:not(.is-collapsed)');
  assert.equal(await visible.count(),0);
  await collapse.click();
  assert.ok(await visible.count()>0);
 });
 await test('旧书停止任务的回复还没回来，新书可读取和处理自己的任务',async ctx=>{
  const {page,book,pause,setHook}=ctx,{row,section}=await taskPanel(ctx);
  const other=await seed('独立阅读旧书确认');
  const next=await newTask(other);
  const gate=pause();
  const ids=[];
  setHook((route,path,req)=>{
   if(!path.endsWith('/resume'))return false;
   ids.push([req.headers()['x-moyu-project'],path,req.postDataJSON().action]);
   return path.endsWith('/'+row.id+'/resume')&&gate.intercept(route);
  });
  await section.locator('[data-agent-action="cancel"]').click();
  assert.equal((await gate.ready()).data.session.status,'canceled');
  await switchBook(page,other);
  await openWorkbenchSection(page,'workbenchAgentSection');
  const current=page.locator('[data-agent-session="'+next.id+'"]');
  try{
   await current.locator('[data-agent-action="cancel"]').click({timeout:5000});
   await page.locator('[data-agent-session="'+next.id+'"][data-agent-status="canceled"]').waitFor({timeout:5000});
  }finally{gate.release()}
  await settled(page);
  assert.deepEqual(ids,[[book.id,'/api/writing-agent/'+row.id+'/resume','cancel'],
   [other.id,'/api/writing-agent/'+next.id+'/resume','cancel']]);
  assert.equal(await section.count(),0);
  assert.equal(await current.getAttribute('data-agent-status'),'canceled');
  for(const owner of [book,other]){
   const result=await api(owner.id,'/api/writing-agent');
   assert.equal(result.sessions.length,1);
   assert.equal(result.sessions[0].status,'canceled');
   assert.equal(result.sessions[0].calls_used,0);
  }
 });

 // 这两种刷新是创作台公开方法。直接调用以扣住指定读取，与真实点选采纳的检查分开。
 const {openView}=require('./_studio_ui_helper.cjs');
 const stableDirectory=page=>page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&
  !authorOutlineMetaPromise&&authorOutlineMeta.scope===authorOutlineScopeKey());
 async function heldRead({page,book,pause,setHook},outline){
  await stableDirectory(page);
  const gate=pause(),path=outline?'/api/studio/outline/meta':'/api/state';
  setHook((route,p,req)=>p===path&&req.method()==='GET'&&req.headers()['x-moyu-project']===book.id&&gate.intercept(route));
  const result=await page.evaluateHandle(onlyOutline=>({
   done:onlyOutline?MoyuStudioCenter.reloadOutline():MoyuStudioCenter.reloadAll()
  }),outline);
  assert.equal((await gate.ready()).status,200);
  return async()=>{gate.release();await result.evaluate(r=>r.done)};
 }
 const visibleChapters=page=>page.locator('#workbenchChapters [data-chapter]:visible').evaluateAll(nodes=>nodes.map(n=>n.dataset.chapter));
 for(const target of ['切到另一部书','转到设置','留在本章']){
  await test('公开刷新目录时'+target+'，迟到的回复保留输入框和选区',async ctx=>{
   const {page,book}=ctx;
   const current=target==='切到另一部书'?await seed('另一本'):book;
   const finish=await heldRead(ctx,true);
   if(current!==book){await switchBook(page,current);await stableDirectory(page)}
   const settings=target==='转到设置';
   if(settings){await openView(page,'settings');await page.locator('#studioRoleRoutingSave').waitFor()}
   const field=page.locator(settings?'#modelStyleInstructions':'#workbenchFilter');
   await field.fill('秋雨');
   const node=await field.elementHandle();
   await field.evaluate(el=>el.setSelectionRange(0,1));
   await finish();
   assert.equal(await node.evaluate(el=>el===document.activeElement),true);
   assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),['秋雨',0,1]);
   assert.equal(await page.evaluate(()=>state.project.id),current.id);
   if(!settings)assert.deepEqual(await visibleChapters(page),[current.second]);
  });
 }
 await test('公开刷新作品保留目录拼音和空白，切换页签仍按当前文字筛选',async({page,book})=>{
  await stableDirectory(page);
  const field=page.locator('#workbenchFilter');
  await field.fill('  ');
  await field.blur();
  const node=await field.elementHandle();
  await page.evaluate(()=>MoyuStudioCenter.reloadAll());
  assert.equal(await field.inputValue(),'  ');
  assert.equal(await node.evaluate(el=>el.isConnected&&el!==document.activeElement),true);
  assert.deepEqual(await visibleChapters(page),[book.first,book.second]);
  await field.focus();
  await field.dispatchEvent('compositionstart',{data:'yu'});
  await page.keyboard.insertText('yu');
  const before=await field.inputValue();
  await page.evaluate(()=>MoyuStudioCenter.reloadAll());
  assert.equal(await node.evaluate(el=>el===document.activeElement),true);
  assert.equal(await field.inputValue(),before);
  await field.dispatchEvent('compositionend',{data:'雨'});
  await field.fill('回家');
  await page.locator('[data-library-tab="outline"]').click();
  await page.evaluate(()=>MoyuStudioCenter.reloadAll());
  assert.equal(await page.locator('#workbenchOutline [data-outline-chapter-target]:visible').count(),1);
  await page.locator('[data-library-tab="characters"]').click();
  await page.evaluate(()=>MoyuStudioCenter.reloadAll());
  assert.equal(await page.locator('[data-library-tab="characters"]').getAttribute('aria-selected'),'true');
  assert.equal(await field.inputValue(),'回家');
  await page.locator('[data-library-tab="chapters"]').click();
  await field.fill('秋雨');
  assert.deepEqual(await visibleChapters(page),[book.second]);
  await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').click();
  assert.equal(await page.evaluate(()=>activeChapter),book.second);
  assert.equal(await field.inputValue(),'');

  // 长目录筛选后手动向下翻页，后台读取不能让列表又跳回选中章。
  const remote=await api(book.id,'/api/state');
  for(let i=0;i<80;i++)remote.chapters.push({...remote.chapters[1],id:'extra_'+i,title:'第'+(i+3)+'章 暮雨'});
  await api(book.id,'/api/state',remote,'PUT');
  await page.evaluate(()=>MoyuStudioCenter.reloadAll());
  await field.fill('章');
  const list=page.locator('.workbench-library');
  const top=await list.evaluate(el=>{el.scrollTop=el.scrollHeight-100;return el.scrollTop});
  assert.ok(top>250);
  await page.evaluate(()=>MoyuStudioCenter.reloadAll());
  assert.equal(await list.evaluate(el=>el.scrollTop),top);
 });
 await test('保留目录筛选时发现当前章已删除，正文与目录都转到剩下的章节',async({page,book})=>{
  await stableDirectory(page);
  await api(book.id,'/api/chapters/'+book.first,{reason:'移除'},'DELETE');
  const remote=await api(book.id,'/api/state');
  await page.locator('#workbenchFilter').fill('秋雨');
  await page.evaluate(()=>MoyuStudioCenter.reloadAll());
  assert.equal(await page.evaluate(()=>activeChapter),book.second);
  assert.equal(await page.locator('#chapterBody').inputValue(),remote.chapters[0].body);
  assert.equal(await page.locator('#workbenchChapters [data-chapter]').count(),1);
  assert.deepEqual(await visibleChapters(page),[book.second]);
 });
 await test('刷新作品的旧回复晚于手写正文，新稿保存在原章且重开仍在',async ctx=>{
  const {page,book}=ctx;
  const finish=await heldRead(ctx,false);
  const body='山雨滴在石桥上。';
  await page.locator('#chapterBody').fill(body);
  await finish();
  await saved(page);
  const remote=await api(book.id,'/api/state');
  assert.equal(remote.chapters.find(c=>c.id===book.first).body,body);
  assert.deepEqual(await refreshPosition(page),{requested:book.id,project:book.id,chapter:book.first,body});
 });



 for(const [view,label,selector] of [
  ['search','全文搜索','#searchInput'],['plot','情节与伏笔','#studioPlotFilter'],
  ['world','设定库','#studioWorldSearch'],['prompts','提示词工坊','[data-prompt-filter]']
 ]){
  await test('作品回读迟到，'+label+'保留正在输入的文字、焦点与选区',async ctx=>{
   const {page,book}=ctx;
   const add=view==='world'?name=>api(book.id,'/api/records',{type:'人物',name}):
    view==='plot'?text=>api(book.id,'/api/plot',{text}):null;
   if(add){
    await add('孤岭');
    await page.evaluate(()=>MoyuStudioCenter.reloadAll());
    await add('石桥');
   }
   const finish=await heldRead(ctx,false);
   let searches=0;
   page.on('request',r=>{if(new URL(r.url()).pathname==='/api/search')searches++});
   await openView(page,view);
   const field=page.locator(selector);
   await field.fill('石桥');
   const node=await field.elementHandle();
   await field.evaluate(el=>el.setSelectionRange(0,1));
   const cards=page.locator(view==='plot'?'.studio-plot-card:visible':'.studio-world-card:visible');
   if(add)assert.equal(await cards.count(),0);
   await finish();
   assert.equal(await node.evaluate(el=>el===document.activeElement),true);
   assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),['石桥',0,1]);
   assert.equal(searches,0);
   if(add){
    assert.equal(await cards.count(),1);
    assert.match(await cards.first().textContent(),/石桥/);
   }
  });
 }
 for(const mode of ['重查成功','重查失败','改词未提交']){
  await test('已查原稿后收到新稿，'+mode+'时只允许定位有效原句',async({page,book,pause,setHook})=>{
   await openView(page,'search');
   const gate=pause();
   let searches=0,first;
   setHook(async(route,path,req)=>{
    if(path!=='/api/search')return false;
    if(++searches===1){first=req;return gate.intercept(route)}
    if(mode!=='重查失败')return false;
    await route.fulfill({status:503,json:{error:'暂时不可用'}});
    return true;
   });
   const field=page.locator('#searchInput');
   await field.fill('另一章');
   await field.press('Enter');
   assert.equal((await gate.ready()).status,200);
   const remote=await api(book.id,'/api/state');
   remote.chapters[0].body='移到另一章的句子。';
   remote.chapters[1].body='此处不再提到原句。';
   await api(book.id,'/api/state',remote,'PUT');
   if(mode==='改词未提交')await field.fill('未提交');
   const node=await field.elementHandle();
   await page.evaluate(()=>MoyuStudioCenter.reloadAll());
   const card=page.locator('[data-search-result-id="'+book.first+'"]');
   if(mode!=='改词未提交')await card.waitFor();
   const late=page.waitForResponse(r=>r.request()===first);
   gate.release();
   await (await late).finished();
   await settled(page);
   assert.equal(await node.evaluate(el=>el===document.activeElement),true);
   assert.equal(await page.locator('[data-search-result-id="'+book.second+'"]').count(),0);
   assert.equal(searches,mode==='改词未提交'?1:2);
   if(mode==='改词未提交'){
    assert.equal(await field.inputValue(),'未提交');
    assert.equal(await card.count(),0);
   }else if(mode==='重查失败'){
    assert.match(await card.textContent(),/另一章/);
    assert.equal(await card.locator('[data-search-jump]').count(),0);
   }else{
    await card.locator('[data-search-jump]').click();
    await page.locator('#chapterBody').waitFor();
    assert.equal(await page.evaluate(()=>activeChapter),book.first);
    assert.equal(await page.locator('#chapterBody').inputValue(),remote.chapters[0].body);
   }
  });
 }
 // 组字期间检查每一笔写入、窗口草稿和应用撤销记录，避免只看最终一版漏掉临时拼音。
 async function holdEditorWord(page,field,end=2){
  await field.focus();
  await field.evaluate((el,n)=>el.setSelectionRange(2,n),end);
  const session=page.context().browser().browserType().name()==='chromium'?await page.context().newCDPSession(page):null;
  if(session)await session.send('Input.imeSetComposition',{text:'qiu',selectionStart:3,selectionEnd:3});
  else{
   await field.dispatchEvent('compositionstart',{data:''});
   await page.keyboard.type('qiu');
  }
  await settled(page);
  return async value=>{
   if(session){
    if(value)await session.send('Input.insertText',{text:value});
    else await session.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
    await session.detach();
   }else{
    await field.evaluate(el=>el.setSelectionRange(2,5));
    if(value)await page.keyboard.insertText(value);
    else await field.evaluate(el=>{
     el.setRangeText('',2,5,'start');
     el.dispatchEvent(new InputEvent('input',{data:'',inputType:'insertCompositionText',isComposing:true,bubbles:true}));
    });
    await field.evaluate((el,data)=>el.dispatchEvent(new CompositionEvent('compositionend',{data,bubbles:true})),value);
   }
   await settled(page);
  };
 }
 for(const key of ['body','title']){
  await test((key==='body'?'正文':'章名')+'选字前不写临时拼音，取消不留版本，确认后只保留选好的文字',async({page,book,setHook})=>{
   const field=page.locator(key==='body'?'#chapterBody':'#chapterTitle');
   await saved(page);
   await page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&!authorOutlineMetaPromise&&!pendingHydration);
   const initial=await field.inputValue(),word=initial.slice(0,2)+'秋'+initial.slice(2);
   const read=()=>api(book.id,'/api/state');
   const before=await read(),puts=[];
   const undo=()=>page.evaluate(()=>JSON.stringify(editorUndo.get(authorEditorHistoryKey())||[]));
   const history=await undo();
   setHook((route,path,request)=>{
    if(path==='/api/state'&&request.method()==='PUT')puts.push(request.postData());
    return false;
   });
   const pauseWord=async()=>{
    const finish=await holdEditorWord(page,field);
    await page.evaluate(()=>MoyuStudioCenter.reloadAll());
    await page.waitForTimeout(260);
    const status=await page.evaluate(fieldName=>{
     const local=JSON.parse(storage.get(draftCache.key));
     return {current:chapter()[fieldName],draft:local.chapters.find(c=>c.id===activeChapter)[fieldName],
      closing:workspaceCloseReasons().includes('manuscript'),active:!!composingEditorBinding()};
    },key);
    assert.equal(await field.inputValue(),initial.slice(0,2)+'qiu'+initial.slice(2));
    assert.deepEqual(status,{current:initial,draft:initial,closing:true,active:true});
    assert.equal((await read()).version,before.version);
    assert.equal(await undo(),history);
    assert.deepEqual(puts,[]);
    return finish;
   };
   const cancel=await pauseWord();await cancel('');
   await saved(page);await page.waitForTimeout(240);
   assert.equal(await field.inputValue(),initial);
   assert.equal((await read()).version,before.version);
   assert.deepEqual(puts,[]);
   assert.equal(await undo(),history);
   assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),false);
   const confirm=await pauseWord();await confirm('秋');
   await saved(page);
   assert.equal(await field.inputValue(),word);
   const accepted=await read();
   assert.equal(accepted.chapters.find(c=>c.id===book.first)[key],word);
   assert.equal(accepted.version,before.version+1);
   assert.equal(puts.length,1);
   if(key==='body'){
    await page.locator('[data-editor-undo]').click();await saved(page);
    assert.equal((await read()).chapters.find(c=>c.id===book.first).body,initial);
    await page.locator('[data-editor-redo]').click();await saved(page);
    assert.equal((await read()).chapters.find(c=>c.id===book.first).body,word);
   }
   assert.equal((await undo()).includes('qiu'),false);
   assert.equal(puts.some(raw=>raw.includes(initial.slice(0,2)+'qiu'+initial.slice(2))),false);
   assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),false);
  });
 }
 await test('另一窗口在组字时删除本章，确认后才显示冲突，保留所选汉字',async({page,book})=>{
  await saved(page);
  const field=page.locator('#chapterBody'),before=await field.inputValue();
  const finish=await holdEditorWord(page,field);
  await api(book.id,'/api/chapters/'+book.first,{reason:'移除'},'DELETE');
  await page.evaluate(()=>MoyuStudioCenter.reloadAll());
  const dialog=page.locator('[data-merge-dialog]');
  assert.equal(await dialog.count(),0);
  assert.equal(await page.evaluate(()=>!!composingEditorBinding()&&activeChapter),book.first);
  await finish('秋');
  await dialog.waitFor();
  const actual=before.slice(0,2)+'秋'+before.slice(2);
  const both=await dialog.locator('.conflict-columns textarea').evaluateAll(nodes=>nodes.map(n=>n.value));
  assert.ok(both.some(text=>text.startsWith('{')&&JSON.parse(text).body===actual)&&both.every(t=>!t.includes('qiu')));
  await dialog.locator('[data-merge]').click();await saved(page);
  assert.equal((await api(book.id,'/api/state')).chapters.find(c=>c.id===book.first).body,actual);
  assert.equal(await field.inputValue(),actual);
 });
 for(const key of ['body','title']){
  await test((key==='body'?'正文':'章名')+'选中原字再取消应还原，确认替换和退格删除应保存',async({page,book,setHook})=>{
   await saved(page);
   await page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&!authorOutlineMetaPromise&&!pendingHydration);
   const field=page.locator(key==='body'?'#chapterBody':'#chapterTitle');
   const read=()=>api(book.id,'/api/state'),initial=await field.inputValue();
   const before=await read(),puts=[];
   setHook((route,path,request)=>{
    if(path==='/api/state'&&request.method()==='PUT')puts.push(request.postData());
    return false;
   });
   const cancel=await holdEditorWord(page,field,3);
   await cancel('');await saved(page);await page.waitForTimeout(240);
   assert.equal(await field.inputValue(),initial);
   assert.equal((await read()).version,before.version);
   assert.deepEqual(puts,[]);
   // 先收到空的结束通知，最后一条输入才清空拼音，仍应还原原选区。
   await field.evaluate(el=>{
    el.setSelectionRange(2,3);
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:el.value.slice(2,3)}));
    el.setRangeText('qiu',2,3,'end');
    el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'qiu',inputType:'insertCompositionText',isComposing:true}));
    el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:''}));
    el.setRangeText('',2,5,'end');
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText'}));
   });
   await page.waitForFunction(()=>!composingEditorBinding());
   await saved(page);
   assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),[initial,2,3]);
   assert.equal((await read()).version,before.version);
   assert.deepEqual(puts,[]);
   const confirm=await holdEditorWord(page,field,3);
   await confirm('秋');await saved(page);
   const replaced=initial.slice(0,2)+'秋'+initial.slice(3);
   assert.equal(await field.inputValue(),replaced);
   assert.equal((await read()).chapters.find(c=>c.id===book.first)[key],replaced);
   await field.evaluate(el=>el.setSelectionRange(2,3));
   await page.keyboard.press('Backspace');await saved(page);
   const deleted=initial.slice(0,2)+initial.slice(3);
   assert.equal(await field.inputValue(),deleted);
   const actual=await read();
   assert.equal(actual.chapters.find(c=>c.id===book.first)[key],deleted);
   assert.equal(actual.version,before.version+2);
   assert.equal(puts.length,2);
  });
 }
 // 用页面自身的切换入口触发后台跳转。组字还未确认时，不能替换原输入框或留下切书标记。
 for(const action of ['刷新界面','切到设定','切章','回书架','切书','书架回退','书架为空']){
  await test('选字中遇到'+action+'，保留输入框和原位置，确认后还能继续操作',async({page,book})=>{
   await saved(page);
   await page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&!authorOutlineMetaPromise);
   const other=['切书','书架回退'].includes(action)?await seed('另一部合成稿'):null;
   const before=await api(book.id,'/api/state');
   const title=action==='切到设定'||action==='回书架';
   const selector=title?'#chapterTitle':'#chapterBody';
   const input=page.locator(selector);
   await input.focus();
   const original=await input.inputValue();
   const during=await page.evaluate(async({action,book,other,selector})=>{
    const el=document.querySelector(selector),start=el.value;
    el.setSelectionRange(start.length,start.length);
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    el.value=start+'qiu';
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,data:'qiu',inputType:'insertCompositionText'}));
    if(action==='刷新界面')render();
    if(action==='切到设定')await authorNavigateTo('world');
    if(action==='切章')openWorkspaceChapter(book.second);
    if(action==='回书架')authorExitToProjectHub();
    if(action==='切书')await authorSwitchProject(other.id);
    if(action==='书架回退')authorHealStaleRequestedProject([{id:other.id,branch_id:other.branch}]);
    if(action==='书架为空')authorHealStaleRequestedProject([]);
    return [el.isConnected,document.activeElement===el,view,activeChapter,requestedProject,authorIsHubMode(),
     el.value,workspaceCloseReasons().includes('manuscript')];
   },{action,book,other,selector});
   assert.deepEqual(during,[true,true,'editor',book.first,book.id,false,original+'qiu',true]);
   assert.equal((await api(book.id,'/api/state')).version,before.version);
   await input.evaluate((el,value)=>{
    el.value=value+'秋';
    el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'秋'}));
   },original);
   await settled(page);
   await saved(page);
   const after=await api(book.id,'/api/state');
   assert.equal(after.chapters.find(c=>c.id===book.first)[title?'title':'body'],original+'秋');
   assert.deepEqual(after.chapters.find(c=>c.id===book.second),before.chapters.find(c=>c.id===book.second));
   assert.equal(await input.inputValue(),original+'秋');
   assert.deepEqual(await input.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]),
    [true,original.length+1,original.length+1]);
   await page.keyboard.press('c');
   await saved(page);
   const typed=await api(book.id,'/api/state');
   assert.equal(typed.chapters.find(c=>c.id===book.first)[title?'title':'body'],original+'秋c');
   if(other)await switchBook(page,other);
   else if(action==='切到设定')assert.equal(await page.evaluate(()=>authorNavigateTo('world')),true);
   else if(action==='回书架'){
    await page.evaluate(()=>authorExitToProjectHub());
    await page.waitForFunction(()=>authorIsHubMode());
   }else{
    await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').click();
    assert.equal(await page.evaluate(()=>activeChapter),book.second);
   }
  });
 }
 await test('创作台按下到松开之间记忆统计返回，仍能一次进入编辑页',async({page,pause,setHook})=>{
  const gate=pause();
  assert.equal(await page.evaluate(()=>authorNavigateTo('world')),true);
  setHook((route,path)=>path==='/api/studio/wiki/graph'&&gate.intercept(route));
  await page.reload();
  assert.equal((await gate.ready()).status,200);
  await page.waitForFunction(()=>backendOnline&&view==='world');
  const button=page.locator('#topWriteBtn');
  await button.waitFor({state:'visible',timeout:5000});
  assert.equal(await page.locator('#topChainMemoryStats').textContent(),'在线');
  const before=await button.boundingBox();
  await page.mouse.move(before.x+before.width/2,before.y+before.height/2);
  await page.mouse.down();
  gate.release();
  await page.waitForFunction(()=>document.querySelector('#topChainMemoryStats')?.textContent.includes('节点'),null,{timeout:5000});
  const after=await button.boundingBox();
  await page.mouse.up();
  assert.deepEqual(after,before);
  await page.locator('#chapterBody').waitFor({state:'visible',timeout:5000});
  assert.equal(await page.evaluate(()=>view),'editor');
 });
 await test('窄屏设定卡片不越过内容区，右侧操作可见',async({page})=>{
  assert.equal(await page.evaluate(()=>authorNavigateTo('world')),true);
  const card=page.locator('.studio-world-card:visible').first();
  await card.waitFor({state:'visible',timeout:5000});
  for(const width of [320,344,360,390]){
   await page.setViewportSize({width,height:920});
   const right=card.locator('.studio-world-del-btn');
   await right.scrollIntoViewIfNeeded();
   const measured=await card.evaluate(el=>{
    const wrap=el.parentElement.getBoundingClientRect(),btn=el.querySelector('.studio-world-del-btn');
    const r=el.getBoundingClientRect(),b=btn.getBoundingClientRect();
    return {fits:r.left>=wrap.left&&r.right<=wrap.right&&document.documentElement.scrollWidth<=innerWidth,
     accessible:b.left>=0&&b.right<=innerWidth&&btn.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))};
   });
   assert.deepEqual(measured,{fits:true,accessible:true},String(width));
  }
 });
 await test('窄屏设定库的助手入口避开工具，展开就能输入和收起',async({page})=>{
  assert.equal(await page.evaluate(()=>authorNavigateTo('world')),true);
  for(const [width,height] of [[390,844],[320,640],[699,360]]){
   await page.setViewportSize({width,height});
   const reopen=page.locator('[data-right-pane-reopen]');
   await reopen.waitFor({state:'visible',timeout:5000});
   const covered=await reopen.evaluate(el=>{
    const r=el.getBoundingClientRect();
    return [...document.querySelectorAll('.view-head-actions button')].some(btn=>{
     const b=btn.getBoundingClientRect();
     return b.right>r.left&&b.left<r.right&&b.top<r.bottom&&b.bottom>r.top;
    });
   });
   assert.equal(covered,false);
   await reopen.click({timeout:5000});
   const close=page.locator('#agentChat [data-right-pane-collapse]');
   await close.waitFor({state:'visible',timeout:5000});
   for(const control of [close,page.locator('#agentChatInput')]){
    assert.equal(await control.evaluate(el=>{
     const r=el.getBoundingClientRect();
     return r.top>=0&&r.bottom<=innerHeight&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    }),true);
   }
   await close.click({timeout:5000});
   await reopen.waitFor({state:'visible',timeout:5000});
  }
 });
 await test('空待办在按下和松开之间返回，仍能进入创作台并打开真实空状态',async({page,setHook})=>{
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>authorNavigateTo('world')),true);
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  setHook(async(route,path)=>{
   if(path!=='/api/writing-inbox')return false;
   const response=await route.fetch(),data=await response.json();
   await gate;
   await route.fulfill({response,json:{...data,total_all:0,total:0,items:[],counts:{agent:0,queue:0,analysis:0,review:0}}});
   return true;
  });
  const write=page.locator('#topWriteBtn'),inbox=page.locator('#writingInboxBtn');
  let before;
  try{
   await page.reload();
   await page.waitForFunction(()=>backendOnline&&view==='world'&&document.querySelector('#topChainMemoryStats')?.textContent.includes('节点'),null,{timeout:5000});
   assert.equal(await inbox.locator('small').textContent(),'…');
   before=await write.boundingBox();
   await page.mouse.move(before.x+before.width/2,before.y+before.height/2);
   await page.mouse.down();
  }finally{release()}
  await page.waitForFunction(()=>document.querySelector('#writingInboxBtn small')?.textContent==='0',null,{timeout:5000});
  const after=await write.boundingBox();
  await page.mouse.up();
  assert.deepEqual(after,before);
  await page.locator('#chapterBody').waitFor({state:'visible',timeout:5000});
  await inbox.click({timeout:5000});
  await page.locator('#writingInboxItems .empty').filter({hasText:'目前没有等待作者处理的事项'}).waitFor({state:'visible',timeout:5000});
  assert.equal(await page.locator('#writingInboxTotal').textContent(),'共 0 项');
  assert.equal(await page.locator('[data-inbox-row]').count(),0);
 });
 await test('待办增减和读取异常不移动顶栏，按钮提示保留完整数量',async({page})=>{
  assert.equal(await page.evaluate(()=>authorNavigateTo('world')),true);
  await page.waitForFunction(()=>document.querySelector('#topChainMemoryStats')?.textContent.includes('节点'),null,{timeout:5000});
  for(const width of [320,390,769,1440]){
   await page.setViewportSize({width,height:900});
   const stages=await page.evaluate(()=>[0,1,99,100,123456,null,0].map(value=>{
    showWritingInboxCount(value,value===null);
    const btn=document.querySelector('#writingInboxBtn'),label=btn.querySelector('small');
    const controls=[...document.querySelectorAll('.topbar button')].filter(el=>el.offsetWidth&&!el.closest('.studio-top-menu'));
    const positions=controls.map(el=>{
     const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
     return [el.id,r.x,r.y,r.width,r.height,el.contains(hit)];
    });
    return {positions,visible:!!btn.offsetWidth,count:label.textContent,title:btn.title,fits:label.scrollWidth<=label.clientWidth};
   }));
   assert.deepEqual(stages.map(s=>s.count),['0','1','99','99+','99+','…','0']);
   assert.equal(stages[4].title,'全书待办 · 123456 项');
   assert.equal(stages[5].title,'全书待办暂未读到');
   for(const s of stages){
    assert.ok(s.visible&&s.fits&&s.positions.every(row=>row[5]));
    assert.deepEqual(s.positions,stages[0].positions,String(width));
   }
  }
 });
 // 用鼠标真按按钮，覆盖组字在 click 之前因失焦被浏览器提前确认的情况。
 for(const [key,label,selector]of [['body','正文','#chapterBody'],['title','章名','#chapterTitle'],['candidate','候选','#aiOutput']]){
  await test(label+'未选字时点击切章、资料菜单和书架仍保留焦点，确认后可以切换',async({page,book})=>{
   await saved(page);
   await page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&!authorOutlineMetaPromise&&!pendingHydration);
   const candidate=key==='candidate';
   if(candidate)await page.evaluate(async()=>{
    const source=candidateSource('continue',chapter());
    source.source_body_hash=await sha256(chapter().body);
    const draft=receiveCandidateJob({id:'press-job',ai_run_id:'press-run',task:'continue',source,status:'success',
     result:{text:'灯光穿过桥洞。',mode:'offline',safe_to_apply:true}});
    rememberCandidateView(draft);displayCandidate(draft);
    authorRevealWorkbenchSection('workbenchCandidateSection');taskQueue.persist({immediate:true});
   });
   const field=page.locator(selector),initial=await field.inputValue();
   const second=page.locator('#workbenchChapters [data-chapter="'+book.second+'"]');
   const stored=async()=>candidate?await page.evaluate(()=>loadCandidates().get('press-run')?.text):
    (await api(book.id,'/api/state')).chapters.find(c=>c.id===book.first)[key];
   const finish=await holdEditorWord(page,field);
   const preview=initial.slice(0,2)+'qiu'+initial.slice(2);
   const targets=[second,page.locator('#topModulesBtn'),page.locator('#topBackHubBtn')];
   if(candidate)targets.push(page.locator('#aiAdopt'));
   for(const button of targets){
    await button.click();await settled(page);
    assert.deepEqual(await field.evaluate(el=>[document.activeElement===el,el.value,view,activeChapter,requestedProject]),
     [true,preview,'editor',book.first,book.id]);
    assert.equal(await page.locator('#topModulesMenu').isVisible(),false);
    assert.equal(await page.locator('[data-candidate-review]').count(),0);
    assert.equal(await stored(),initial);
   }
   // 主动确认与拼音完全相同的字母也属于有效输入。
   const word=key==='title'?'qiu':'秋',expected=initial.slice(0,2)+word+initial.slice(2);
   await finish(word);await saved(page);
   assert.equal(await stored(),expected);
   await second.click();
   assert.equal(await page.evaluate(()=>activeChapter),book.second);
   await page.locator('#workbenchChapters [data-chapter="'+book.first+'"]').click();
   if(candidate)await page.evaluate(()=>authorRevealWorkbenchSection('workbenchCandidateSection'));
   assert.equal(await field.inputValue(),expected);
  });
 }
 for(const [key,label,selector] of [['body','正文','#chapterBody'],['title','章名','#chapterTitle']]){
  await test(label+'选字时进入目录、档案或记忆不提前写拼音，建章和跳转也不能抢先改变当前目标',async({page,book})=>{
   await saved(page);
   await page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&!authorOutlineMetaPromise&&!pendingHydration);
   const field=page.locator(selector),initial=await field.inputValue(),before=await api(book.id,'/api/state');
   const preview=initial.slice(0,2)+'qiu'+initial.slice(2);
   const finish=await holdEditorWord(page,field);
   const check=async()=>{
    await settled(page);
    assert.deepEqual(await field.evaluate(el=>[document.activeElement===el,el.value,activeChapter,state.chapters.length,
     !!authorCenterTarget,authorWorkbenchLibraryTab,!!composingEditorBinding()]),[true,preview,book.first,2,false,'chapters',true]);
    const current=await api(book.id,'/api/state');
    assert.equal(current.version,before.version);
    assert.equal(current.chapters[0][key],initial);
   };
   for(const button of ['#workbenchOutlineTab','#topBookTitlePill','#topChainMemoryBtn',
    '.workbench-library [data-action="newChapter"]','#writingInboxBtn']){
    await page.locator(button).click();
    await check();
   }
   await page.evaluate(()=>authorCreateChapterInVolume());
   await check();
   await page.evaluate(()=>authorOpenCenterTarget({kind:'volume',id:'vol_book'}));
   await check();
   await finish('秋');await saved(page);
   const actual=await api(book.id,'/api/state');
   assert.equal(actual.chapters[0][key],initial.slice(0,2)+'秋'+initial.slice(2));
   assert.equal(actual.chapters.length,2);
   await page.locator('#workbenchOutlineTab').click();
   await page.locator('#workbenchOutline').waitFor({state:'visible'});
   await page.locator('.workbench-library [data-action="newChapter"]').click();
   await page.waitForFunction(()=>state.chapters.length===3&&activeChapter===state.chapters[2].id);
   await saved(page);
   assert.equal((await api(book.id,'/api/state')).chapters.length,3);
  });
 }
});
