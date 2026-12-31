'use strict';

const assert=require('node:assert/strict');
const {openView}=require('./_studio_ui_helper.cjs');
require('./_workspace_cases.cjs')(async({test,api,seed,read,addBranch,waitEditor,switchBook,saved,openSibling,refreshPosition})=>{
 for(const loss of ['中断','不完整']){
  await test('本机历史恢复已写入但回复'+loss+'，另一窗口独立恢复后重试仍打开第一份副本',async({page,book,setHook})=>{
   const ids=async()=>new Set((await api(null,'/api/projects')).projects.map(p=>p.id));
   const original=await read(book),initial=await ids(),backup=await api(book.id,'/api/backups',{});
   const peer=await openSibling(page,book);
   const endpoint='/api/backups/'+backup.id+'/restore';
   const agree=async p=>{
    await openView(p,'backups');
    await p.locator('[data-backup-restore="'+backup.id+'"]').click();
    const confirm=p.locator('#restoreConfirm');
    await confirm.check();
    return confirm.locator('xpath=ancestor::form').locator('[type="submit"]');
   };
   const first=await agree(page),second=await agree(peer),replies=[];
   setHook(async(route,path,request)=>{
    if(path!==endpoint||request.method()!=='POST')return false;
    // 真实本机服务已经提交。只让第一扇窗口的首次确认收不到完整回复。
    const response=await route.fetch();
    replies.push({status:response.status(),result:await response.json()});
    if(replies.length>1)await route.fulfill({response});
    else if(loss==='中断')await route.abort('failed');
    else await route.fulfill({status:201,contentType:'application/json',body:'{"project":'});
    return true;
   });
   await first.click();
   await page.waitForFunction(()=>{
    const form=document.querySelector('#restoreConfirm')?.form;
    return form?.querySelector('.form-error')?.textContent&&!form.querySelector('[type="submit"]').disabled;
   });
   assert.equal(replies.length,1);
   assert.equal(replies[0].status,201);
   const restored=replies[0].result.project;
   assert.ok(restored?.id&&!initial.has(restored.id));
   initial.add(restored.id);
   assert.deepEqual(await ids(),initial);
   const [peerResult]=await Promise.all([
    peer.waitForResponse(res=>new URL(res.url()).pathname===endpoint&&res.request().method()==='POST'),
    second.click()
   ]);
   assert.equal(peerResult.status(),201);
   const other=(await peerResult.json()).project;
   assert.ok(other?.id&&!initial.has(other.id));
   initial.add(other.id);
   await waitEditor(peer);
   assert.equal(await peer.evaluate(()=>requestedProject),other.id);
   const revised=original.chapters[0].body+'另一扇窗口只改自己的副本。';
   await peer.locator('#chapterBody').fill(revised);
   await saved(peer);
   assert.equal((await read(other)).chapters[0].body,revised);
   await first.click();
   await waitEditor(page);
   assert.deepEqual(await ids(),initial,'同一恢复确认重试新增了第三份副本');
   assert.equal(replies.length,2);
   assert.equal(replies[1].result.project?.id,restored.id);
   assert.equal(await page.evaluate(()=>requestedProject),restored.id);
   assert.equal(await page.locator('#chapterBody').inputValue(),original.chapters[0].body);
   assert.deepEqual((await read(restored)).chapters.map(c=>c.body),original.chapters.map(c=>c.body));
   assert.deepEqual((await read(book)).chapters,original.chapters);
   assert.equal((await read(other)).chapters[0].body,revised);
   const reopened=await refreshPosition(page);
   assert.equal(reopened.project,restored.id);
   assert.equal(reopened.body,original.chapters[0].body);
   assert.equal(await peer.evaluate(()=>requestedProject),other.id);
   assert.equal(await peer.locator('#chapterBody').inputValue(),revised);
  });
 }

 const stateRead=(path,req)=>path==='/api/state'&&req.method()==='GET';

 await test('恢复副本时先前读取的书架才返回，仍从正确分支打开且保留原作',async({page,book,pause,setHook})=>{
  const before=await read(book),backup=await api(book.id,'/api/backups',{});
  const shelf=pause(),readBack=pause();
  await openView(page,'backups');
  const restore=page.locator('[data-backup-restore="'+backup.id+'"]');
  await restore.waitFor();
  const missing=[];
  page.on('response',res=>{if(res.status()===404)missing.push(new URL(res.url()).pathname)});
  setHook((route,path,req)=>{
   if(path==='/api/studio/projects/hub')return shelf.intercept(route);
   return stateRead(path,req)&&req.headers()['x-moyu-project']===book.id&&readBack.intercept(route);
  });
  let restored;
  try{
   await page.evaluate(()=>{window.earlierShelf=authorRefreshHubProfile()});
   assert.equal((await shelf.ready()).status,200);
   await restore.click();
   const confirm=page.locator('#restoreConfirm');
   await confirm.check();
   const [response]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/api/backups/'+backup.id+'/restore')),
    confirm.locator('xpath=ancestor::form').locator('[type="submit"]').click()
   ]);
   assert.equal(response.status(),201);
   restored=await response.json();
   assert.notEqual(restored.project_id,book.id);
   assert.equal((await readBack.ready()).status,200);
   shelf.release();
   await page.evaluate(()=>window.earlierShelf);
   assert.equal(await page.evaluate(id=>authorProjects.find(p=>p.id===id)?.branch_id,restored.project_id),restored.branch_id);
  }finally{shelf.release();readBack.release()}
  await waitEditor(page);
  assert.deepEqual(await page.evaluate(()=>[requestedProject,state.project.id,state.branch_id,chapter().body]),
   [restored.project_id,restored.project_id,restored.branch_id,before.chapters[0].body]);
  assert.deepEqual((await read(book)).chapters,before.chapters);
  assert.deepEqual(missing,[]);
 });

 for(const source of ['书架列表','备用作品列表','找不到作品后的补查']){
  await test(source+'迟到，不能抹掉已确认的恢复副本',async({page,book,pause,setHook})=>{
   const backup=await api(book.id,'/api/backups',{}),gate=pause();
   if(source==='找不到作品后的补查'){
    await openView(page,'backups');
    await page.locator('[data-backup-restore="'+backup.id+'"]').waitFor();
   }else{
    await openView(page,'library');
    await page.locator('[data-project-open="'+book.id+'"]').waitFor();
   }
   const hub='/api/studio/projects/hub';
   let fallback=false;
   setHook(async(route,path,req)=>{
    if(req.method()!=='GET')return false;
    if(source==='备用作品列表'&&path===hub){
     await route.fulfill({status:503,json:{error:'暂时无法读取书架'}});fallback=true;return true;
    }
    if(source==='找不到作品后的补查'&&path==='/api/backups'){
     await route.fulfill({status:404,json:{error:'project not found'}});fallback=true;return true;
    }
    return path===(source==='备用作品列表'?'/api/projects':hub)&&gate.intercept(route);
   });
   let copy;
   try{
    await page.evaluate(()=>{window.pendingShelfRead=authorLoadPage()});
    const earlier=await gate.ready();
    assert.equal(earlier.status,200);
    assert.equal(fallback,source!=='书架列表');
    copy=await api(book.id,'/api/backups/'+backup.id+'/restore',{confirm:true});
    assert.ok(copy.branch_id&&copy.project_id!==book.id);
    assert.ok(!earlier.data.projects.some(p=>p.id===copy.project_id));
    await page.evaluate(project=>authorRememberProject(project),copy.project);
   }finally{gate.release()}
   await page.evaluate(()=>window.pendingShelfRead);
   setHook(null);
   assert.equal(await page.evaluate(id=>authorProjects.find(p=>p.id===id)?.branch_id,copy.project_id),copy.branch_id);
   assert.equal(await page.evaluate(id=>authorSwitchProject(id),copy.project_id),true);
   await waitEditor(page);
   assert.deepEqual(await page.evaluate(()=>[state.project.id,state.branch_id]),[copy.project_id,copy.branch_id]);
  });
 }

 for(const useBranch of [true,false]){
  await test(useBranch?'分支读取经过自动重连，仍只读取一次并保留主稿':'新书加载中恢复网络并连点状态按钮，仍读回一次并返回成功',async({page,book,pause,setHook})=>{
   const target=useBranch?{id:book.id,branch:addBranch(book,'read')}:await seed('慢速打开的新作品');
   const before=await read(book),gate=pause();
   let calls=0;
   setHook(async(route,path,req)=>{
    if(!stateRead(path,req))return false;
    calls++;return gate.intercept(route);
   });
   await page.evaluate(({target,useBranch})=>{
    if(useBranch){
     authorActivateProjectScope(target.id,target.branch);
     render();window.opened=hydrate();
    }else{
     authorRememberProject({id:target.id,branch_id:target.branch});
     window.opened=authorSwitchProject(target.id);
    }
   },{target,useBranch});
   let response;
   try{
    response=await gate.ready();
    assert.equal(response.status,200);
    // 真实的断线轮询每五秒执行一次，覆盖它的一整个周期。
    if(useBranch)await page.waitForTimeout(5200);
    else await page.evaluate(()=>{
     window.dispatchEvent(new Event('online'));
     document.querySelector('#saveState').click();
     document.querySelector('#saveState').click();
    });
   }finally{gate.release()}
   assert.equal(await page.evaluate(()=>window.opened),true);
   await waitEditor(page);
   assert.equal(calls,1);
   const actual=await page.evaluate(()=>({id:state.project.id,branch:state.branch_id,body:chapter().body,error:saveError}));
   assert.deepEqual(actual,{id:target.id,branch:target.branch,body:response.data.chapters[0].body,error:''});
   assert.deepEqual((await read(book)).chapters,before.chapters);
  });
 }

 for(const timedOut of [false,true]){
  await test(timedOut?'首次读取一直不返回，超时后重连能再次取回作品':'首次读取服务报错，恢复网络后重新读取当前稿',async({page,book,setHook})=>{
   const before=await read(book);
   let calls=0;
   setHook(async(route,path,req)=>{
    if(!stateRead(path,req))return false;
    if(++calls!==1)return false;
    if(timedOut){
     // 尽量缩短本用例，不改变产品代码中的期限和重连逻辑。
     await new Promise(done=>setTimeout(done,650));
     await route.abort().catch(()=>{});
    }else await route.fulfill({status:503,json:{error:'本机服务临时中断'}});
    return true;
   });
   const observed=await page.evaluate(async timedOut=>{
    const schedule=window.setTimeout;
    if(timedOut)window.setTimeout=(fn,ms,...args)=>schedule(fn,ms===30000?240:ms,...args);
    try{
     const ok=await hydrate();
     return {ok,error:saveError,body:chapter().body};
    }finally{if(timedOut)window.setTimeout=schedule}
   },timedOut);
   assert.equal(observed.ok,false);
   assert.match(observed.error,timedOut?/超时/:/本机服务临时中断/);
   assert.equal(observed.body,before.chapters[0].body);
   await page.evaluate(()=>window.dispatchEvent(new Event('online')));
   await saved(page);
   assert.equal(calls,2);
   assert.deepEqual((await read(book)).chapters,before.chapters);
  });
 }

 await test('状态响应头已到但正文中断，保留原稿并允许再次重连',async({page,book})=>{
  const before=await read(book);
  const result=await page.evaluate(async()=>{
   const schedule=window.setTimeout,parse=Response.prototype.json;
   let expire;
   // 让本次读取收到响应头，在读取正文的阶段触发计时器。
   window.setTimeout=(fn,ms,...args)=>{
    if(ms===30000)expire=fn;
    return schedule(fn,ms,...args);
   };
   Response.prototype.json=async function(...args){
    if(new URL(this.url).pathname==='/api/state'){
     expire();
     throw new DOMException('读取中断','AbortError');
    }
    return parse.apply(this,args);
   };
   try{
    const ok=await hydrate();
    return {ok,error:saveError,body:chapter().body};
   }finally{window.setTimeout=schedule;Response.prototype.json=parse}
  });
  assert.equal(result.ok,false);
  assert.match(result.error,/超时/);
  assert.equal(result.body,before.chapters[0].body);
  await page.evaluate(()=>reconnect());
  await saved(page);
  assert.deepEqual((await read(book)).chapters,before.chapters);
 });

 for(const switchAway of [true,false]){
  await test(switchAway?'切书之前的未完成读取不占用新作品的重连，也不覆盖它':'主动读回新稿，旧的慢读取不能覆盖后保存的正文',async({page,book,pause,setHook})=>{
   const target=switchAway?await seed('新书的正文'):book;
   const gate=pause();
   setHook((route,path,req)=>stateRead(path,req)&&req.headers()['x-moyu-project']===book.id&&gate.intercept(route));
   let expected;
   try{
    await page.evaluate(()=>{window.earlier=hydrate()});
    assert.equal((await gate.ready()).status,200);
    if(switchAway){
     await switchBook(page,target);
     expected=(await read(target)).chapters[0].body;
     await page.evaluate(()=>reconnect());
    }else{
     const updated=await read(target);
     expected=updated.chapters[0].body+'后来保存的句子。';
     updated.chapters[0].body=expected;
     await api(target.id,'/api/state',updated,'PUT');
     assert.equal(await page.evaluate(()=>hydrate()),true);
    }
   }finally{gate.release()}
   assert.equal(await page.evaluate(()=>window.earlier),false);
   await saved(page);
   assert.deepEqual(await page.evaluate(()=>[state.project.id,chapter().body]),[target.id,expected]);
   assert.equal((await read(target)).chapters[0].body,expected);
  });
 }

 // 只取得当前这次队列读取的计时回调，测试时由下面两个场景精确决定触发顺序。
 const beginQueueRead=page=>page.evaluate(()=>{
  clearTimeout(queueTimer);
  const schedule=window.setTimeout;
  window.setTimeout=(fn,ms,...args)=>{
   if(ms===10000)window.expireQueue=fn;
   return schedule(fn,ms,...args);
  };
  try{
   window.firstQueueRead=refreshQueue();
   window.firstQueueSignal=queueRequest.signal;
   return typeof window.expireQueue;
  }finally{window.setTimeout=schedule}
 });

 await test('任务列表回复迟到，保留可见任务并允许再次刷新，不会重发生成',async({page,book,pause,setHook})=>{
  const before=await read(book),first=pause(),second=pause();
  const methods=[];
  setHook((route,path,req)=>{
   if(path!=='/api/ai/queue')return false;
   methods.push(req.method());
   return methods.length===1?first.intercept(route,{status:503,json:{error:'过期的任务回复'}}):second.intercept(route);
  });
  await page.evaluate(()=>{
   restoreQueueJobs([{id:'older',ai_run_id:'prior',task:'polish',chapter_id:activeChapter,status:'success'}]);
   setWorkspaceView('tasks');render();clearTimeout(queueTimer);
   window.savedButton=document.querySelector('[data-task-open="prior"]');
  });
  try{
   assert.equal(await beginQueueRead(page),'function');
   assert.equal((await first.ready()).status,200);
   await page.evaluate(()=>refreshQueue());
   assert.deepEqual(methods,['GET']);
   const result=await page.evaluate(async()=>{
    window.expireQueue();
    await window.firstQueueRead;
    return [window.firstQueueSignal.aborted,queueLoading,!!queueTimer,window.savedButton?.isConnected];
   });
   assert.deepEqual(result,[true,false,true,true]);
   const alert=page.locator('#taskList [role="alert"]');
   assert.match(await alert.innerText(),/任务列表读取超时/);
   await page.locator('[data-action="refreshTasks"]').click();
   assert.equal((await second.ready()).status,200);
   first.release();
   await page.evaluate(()=>refreshQueue());
   assert.equal(await page.evaluate(()=>queueLoading&&!queueRequest.signal.aborted),true);
   assert.match(await alert.innerText(),/任务列表读取超时/);
  }finally{first.release();second.release()}
  await page.waitForFunction(()=>!queueLoading);
  assert.equal(await page.locator('#taskList [role="alert"]').count(),0);
  assert.doesNotMatch(await page.locator('#taskList').innerText(),/过期的任务回复/);
  assert.deepEqual(methods,['GET','GET']);
  assert.deepEqual((await read(book)).chapters,before.chapters);
 });

 await test('切书后旧队列的正文与到期回调晚到，不会打断新作品读取',async({page,book,pause,setHook})=>{
  const other=await seed('队列切书测试'),gate=pause();
  const reads=[];
  setHook((route,path,req)=>{
   if(path!=='/api/ai/queue')return false;
   const id=req.headers()['x-moyu-project'];
   reads.push([id,req.method()]);
   return id===other.id&&gate.intercept(route);
  });
  await page.evaluate(()=>{
   const parse=Response.prototype.json;
   Response.prototype.json=async function(...args){
    if(new URL(this.url).pathname!=='/api/ai/queue')return parse.apply(this,args);
    Response.prototype.json=parse;
    const payload=await parse.apply(this,args);
    await new Promise(resolve=>{window.releaseQueueBody=resolve});
    return payload;
   };
  });
  try{
   assert.equal(await beginQueueRead(page),'function');
   await page.waitForFunction(()=>!!window.releaseQueueBody);
   await switchBook(page,other);
   assert.equal((await gate.ready()).status,200);
   const result=await page.evaluate(async()=>{
    const second=queueRequest,aborted=window.firstQueueSignal.aborted;
    window.expireQueue();window.releaseQueueBody();
    await window.firstQueueRead;
    return [aborted,queueLoading,queueRequest===second,second.signal.aborted,requestedProject];
   });
   assert.deepEqual(result,[true,true,true,false,other.id]);
  }finally{gate.release()}
  await waitEditor(page);
  assert.deepEqual(reads,[[book.id,'GET'],[other.id,'GET']]);
  assert.equal(await page.locator('#chapterBody').inputValue(),(await read(other)).chapters[0].body);
 });

 await test('重连读到新稿时更新书名和状态，设置页的手改与光标保留',async({page,book,pause,setHook})=>{
  const before=await read(book),style=await api(book.id,'/api/ai/settings');
  const remote=await read(book);remote.project.title+='·已改名';
  await api(book.id,'/api/state',remote,'PUT');
  const gate=pause(),input=page.locator('#modelStyleInstructions');
  setHook((route,path,req)=>stateRead(path,req)&&gate.intercept(route));
  try{
   await page.evaluate(()=>window.dispatchEvent(new Event('online')));
   assert.equal((await gate.ready()).status,200);
   await openView(page,'settings');
   await page.locator('#studioRoleRoutingSave').waitFor();
   await input.fill('先保留当前设置');
   await input.evaluate(el=>{window.heldInput=el;el.setSelectionRange(1,3)});
  }finally{gate.release()}
  await page.waitForFunction(title=>!pendingHydration&&backendOnline&&state.project.title===title,remote.project.title);
  assert.equal(await page.locator('#projectTitle').textContent(),remote.project.title);
  assert.equal(await page.locator('#saveState').getAttribute('data-status'),'saved');
  assert.deepEqual(await input.evaluate(el=>[el.value,el===window.heldInput,document.activeElement===el,
   el.selectionStart,el.selectionEnd]),['先保留当前设置',true,true,1,3]);
  const after=await api(book.id,'/api/ai/settings');
  assert.deepEqual((after.settings||after).styles,(style.settings||style).styles);
  assert.deepEqual((await read(book)).chapters,before.chapters);
  // 主连接仍在读取，助手表单已经可编辑。作品读回和重复打开同一页都须保留表单。
  await openView(page,'editor');
  const mainRead=pause(),stateGate=pause();
  let writes=0;
  setHook((route,path,req)=>{
   if(path==='/api/agent-chat/settings'&&req.method()!=='GET')writes++;
   if(path==='/api/ai/settings'&&req.method()==='GET')return mainRead.intercept(route);
   return stateRead(path,req)&&stateGate.intercept(route);
  });
  try{
   await page.evaluate(()=>window.dispatchEvent(new Event('online')));
   assert.equal((await stateGate.ready()).status,200);
   await openView(page,'settings');
   assert.equal((await mainRead.ready()).status,200);
   await page.locator('[name="agentConnectionMode"][value="independent"]').check();
   const field=page.locator('#agentModel');
   const pending='助手设置先到，保留的自填型号';
   await field.fill(pending);
   await field.press('Escape');
   await field.evaluate(el=>{window.earlyAssistant=el;el.focus();el.setSelectionRange(2,5)});
   assert.equal(await page.locator('#modelSettings').count(),0);
   stateGate.release();
   await page.waitForFunction(()=>!pendingHydration&&backendOnline);
   assert.deepEqual(await field.evaluate(el=>[el.value,el===window.earlyAssistant,el===document.activeElement,
    el.selectionStart,el.selectionEnd]),[pending,true,true,2,5]);
   mainRead.release();
   await page.locator('#modelSettings').waitFor();
   await openView(page,'settings');
   await page.locator('#agentConnectionSettings').waitFor();
   assert.deepEqual(await field.evaluate(el=>[el.value,el===window.earlyAssistant]),[pending,true]);
   assert.equal(writes,0);
   assert.deepEqual((await read(book)).chapters,before.chapters);
  }finally{stateGate.release();mainRead.release()}
 });

 await test('首次设置正文截断或缺栏时不展示空表，重试取回另一窗新要求',async({page,book,setHook})=>{
  const endpoint='/api/ai/settings';
  await api(book.id,endpoint,{styles:{tone:'原文风',instructions:'首读前的要求'},daily_limit:37},'PUT');
  const intact=(await api(book.id,endpoint)).settings;
  assert.equal(intact.supports_writing_connection_revisions,true);
  const partial={...intact};delete partial.styles;
  const failures=['{"settings":','{}',JSON.stringify({settings:partial}),
   JSON.stringify({settings:{...intact,writing_revision:'不完整'}}),
   JSON.stringify({settings:{...intact,writing_revision:undefined}}),
   JSON.stringify({settings:{...intact,supports_writing_connection_revisions:'是'}}),
   JSON.stringify({settings:{...intact,writing_revision:[intact.writing_revision]}}),
   JSON.stringify({settings:{...intact,styles:{tone:'缺少写作要求'}}}),
   JSON.stringify({settings:{...intact,styles:{instructions:'缺少文风'}}}),
   JSON.stringify({settings:{...intact,parameters:{temperature:0.4}}}),
   JSON.stringify({settings:{...intact,task_parameters:{scene:'缺少参数'}}}),
   JSON.stringify({settings:{...intact,task_connections:{scene:12}}}),
   JSON.stringify({settings:{...intact,connections:[null]}})];
  let reads=0,writes=0;
  setHook(async(route,path,req)=>{
   if(path!==endpoint)return false;
   if(req.method()==='PUT'){writes++;return false}
   if(req.method()!=='GET'||++reads>failures.length)return false;
   await route.fulfill({status:200,contentType:'application/json',body:failures[reads-1]});
   return true;
  });
  await openView(page,'settings');
  const retry=page.locator('#settingsHost [data-author-reload]');
  for(let i=1;i<=failures.length;i++){
   await retry.waitFor();
   assert.equal(reads,i);
   assert.equal(await page.locator('#modelSettings').count(),0);
   assert.equal(writes,0);
   assert.equal((await api(book.id,endpoint)).settings.styles.instructions,'首读前的要求');
   if(i===failures.length)await api(book.id,endpoint,{styles:{tone:'原文风',instructions:'另一窗更新后的要求'}},'PUT');
   const old=await retry.elementHandle();
   await retry.click();
   await page.waitForFunction(el=>!el.isConnected,old);
  }
  assert.equal(await page.locator('#modelStyleInstructions').inputValue(),'另一窗更新后的要求');
  assert.equal(await page.locator('#modelDailyLimit').inputValue(),'37');
  assert.equal(reads,failures.length+1);
  assert.equal(writes,0);
  assert.equal((await api(book.id,endpoint)).settings.styles.instructions,'另一窗更新后的要求');
 });

 await test('复用得到的设置缺栏时保留写作要求和额度，重读确认后才更换表单',async({page,book,setHook})=>{
  const endpoint='/api/ai/settings';
  await api(book.id,endpoint,{styles:{tone:'保留风格',instructions:'已写入书库的要求'},
   parameters:{max_tokens:9900},daily_limit:39},'PUT');
  let writes=0,partial=false;
  setHook(async(route,path,req)=>{
   if(path!==endpoint)return false;
   if(req.method()==='PUT')writes++;
   if(!partial||req.method()!=='GET')return false;
   const reply=await route.fetch(),json=await reply.json();
   delete json.settings.styles.instructions;
   await route.fulfill({response:reply,json});return true;
  });
  await openView(page,'settings');
  const text=page.locator('#modelStyleInstructions'),form=page.locator('#modelSettings');
  const reload=form.locator('[data-reload-style]');
  await text.fill('本窗修改的写作要求');
  const inputs=()=>form.evaluate(el=>['modelTone','modelStyleInstructions','modelMaxTokens','modelDailyLimit']
   .map(id=>el.querySelector('#'+id).value));
  const expected=['保留风格','本窗修改的写作要求','9900','39'];
  assert.deepEqual(await inputs(),expected);
  // 进入分工保存成功后的实际回填入口，模拟连接信息完整但写作要求缺失。
  await form.evaluate(el=>{
   const partialReply=structuredClone(authorSettings);
   delete partialReply.styles.instructions;
   partialReply.parameters.max_tokens=3000;
   authorRoleSettingsReceivers.get(el)(partialReply);
  });
  await reload.waitFor();
  assert.deepEqual(await inputs(),expected);
  partial=true;
  await reload.click();
  await page.waitForFunction(()=>document.querySelector('#modelSettings .form-error')?.textContent.includes('请重试'));
  assert.deepEqual(await inputs(),expected);
  partial=false;
  const original=await text.elementHandle();
  await reload.click();
  await page.waitForFunction(el=>!el.isConnected,original);
  assert.deepEqual(await inputs(),expected);
  assert.equal(writes,0);
  assert.equal((await api(book.id,endpoint)).settings.styles.instructions,'已写入书库的要求');
 });


 await test('设置初次读取失败时重新联网能取回表单',async({page,book,setHook})=>{
  const before=await read(book);
  let reads=0;
  setHook(async(route,path)=>{
   if(path!=='/api/ai/settings'||++reads!==1)return false;
   await route.fulfill({status:503,json:{error:'稍后读取模型设置'}});
   return true;
  });
  await openView(page,'settings');
  await page.locator('#settingsHost [data-author-reload]').waitFor();
  assert.equal(await page.locator('#modelSettings').count(),0);
  await page.locator('[name="agentConnectionMode"][value="independent"]').check();
  const field=page.locator('#agentModel');
  await field.fill('重连前输入的助手名称');
  await field.press('Escape');
  await field.evaluate(el=>{window.heldAgentModel=el;el.focus();el.setSelectionRange(1,3)});
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.locator('#modelStyleInstructions').waitFor();
  assert.deepEqual(await field.evaluate(el=>[el===window.heldAgentModel,el.value,
   el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,'重连前输入的助手名称',true,1,3]);
  assert.equal(reads,2);
  assert.deepEqual((await read(book)).chapters,before.chapters);
 });


 await test('同章两份稿件冲突和确认使用书库稿后都保留未保存的写作要求',async({page,book})=>{
  const before=await read(book),peer=await openSibling(page,book);
  const input=page.locator('#modelStyleInstructions');
  await page.route('**/api/state',route=>route.abort('failed'));
  await page.locator('#chapterBody').fill('主窗口离线改的稿子');
  await page.waitForFunction(()=>!backendOnline&&!syncInFlight&&isDirty());
  await openView(page,'settings');
  await page.locator('#studioRoleRoutingSave').waitFor();
  await input.fill('保留这段手稿要求');
  await peer.locator('#chapterBody').fill('另一个窗口的新稿');
  await saved(peer);
  await page.unroute('**/api/state');
  await page.locator('#saveState').click();
  const dialog=page.locator('[data-merge-dialog]');
  await dialog.waitFor();
  assert.equal(await page.locator('#saveState').getAttribute('data-status'),'conflict');
  assert.equal(await input.inputValue(),'保留这段手稿要求');
  assert.equal((await read(book)).chapters[0].body,'另一个窗口的新稿');
  await dialog.locator('[data-merge-choice]').first().selectOption('remote');
  await dialog.locator('[data-merge]').click();
  await saved(page);
  assert.equal(await input.inputValue(),'保留这段手稿要求');
  const after=await read(book);
  assert.equal(after.chapters[0].body,'另一个窗口的新稿');
  assert.deepEqual(after.chapters[1],before.chapters[1]);
 });


 await test('先断线后开设置，重连后原输入不变且用量恢复明细',async({page,book})=>{
  const before=await read(book);
  await page.route('**/api/state',route=>route.abort('failed'));
  await page.locator('#saveState').click();
  await page.waitForFunction(()=>!backendOnline&&!pendingHydration&&!!saveError);
  await openView(page,'settings');
  await page.locator('#studioRoleRoutingSave').waitFor();
  const input=page.locator('#modelStyleInstructions');
  await input.fill('离线写入的要求');
  const drawer=page.locator('#studioQuotaCard .studio-ai-activity-drawer');
  await page.locator('#studioQuotaCard').waitFor();
  assert.equal(await drawer.count(),0);
  await page.unroute('**/api/state');
  await page.locator('#saveState').click();
  await page.waitForFunction(()=>backendOnline&&!pendingHydration);
  await drawer.waitFor({state:'attached'});
  assert.equal(await page.locator('#saveState').getAttribute('data-status'),'saved');
  assert.equal(await input.inputValue(),'离线写入的要求');
  assert.deepEqual((await read(book)).chapters,before.chapters);
 });
 await test('书架设置的跳转按钮同步最新书名',async({page,book})=>{
  const remote=await read(book);
  await openView(page,'library');
  await page.locator('#hubGlobalSettingsBtn').click();
  await page.locator('#connectionAdd').waitFor();
  const button=page.locator('[data-hub-open-full-settings]');
  await button.waitFor();
  assert.ok((await button.textContent()).includes(remote.project.title));
  remote.project.title+='·改名后';
  await api(book.id,'/api/state',remote,'PUT');
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.waitForFunction(title=>!pendingHydration&&backendOnline&&state.project.title===title,remote.project.title);
  assert.equal(await page.locator('#projectTitle').textContent(),remote.project.title);
  await page.waitForFunction(title=>document.querySelector('[data-hub-open-full-settings]')?.textContent.includes(title),remote.project.title);
  assert.deepEqual((await read(book)).chapters,remote.chapters);
 });


 await test('书架改用另一部作品后，迟到的模型状态不清掉刚填的连接名称',async({page,book,pause,setHook})=>{
  const before=await read(book),other=await seed('新默认作品'),target=await read(other);
  await openView(page,'library');
  await page.locator('#hubGlobalSettingsBtn').click();
  await page.locator('#connectionAdd').waitFor();
  await page.evaluate(()=>{window.previousForm=document.querySelector('#modelSettings')});
  const gate=pause();
  let status=0,settings=0;
  setHook((route,path)=>{
   if(path==='/api/ai/settings')settings++;
   if(path==='/api/ai/status'&&++status===1)return gate.intercept(route);
   return false;
  });
  const input=page.locator('#connectionName');
  let reply;
  try{
   // 模拟旧作品已不在书架，新作品的重连状态比设置表单慢。
   await page.evaluate(({id,branch})=>authorHealStaleRequestedProject([{id,branch_id:branch}]),other);
   assert.equal((await gate.ready()).status,200);
   await page.waitForFunction(id=>requestedProject===id&&backendOnline&&!pendingHydration&&view==='settings'&&
    !!document.querySelector('#modelSettings')&&!window.previousForm.isConnected,other.id);
   await page.locator('#connectionAdd').click();
   await input.fill('新连接临时名称');
   await input.evaluate(el=>{window.heldInput=el});
   reply=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/ai/status');
  }finally{gate.release()}
  await (await reply).finished();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  assert.equal(settings,1);
  assert.deepEqual(await input.evaluate(el=>[el.value,el===window.heldInput]),['新连接临时名称',true]);
  assert.equal(await page.evaluate(()=>state.project.id),other.id);
  assert.deepEqual((await read(book)).chapters,before.chapters);
  assert.deepEqual((await read(other)).chapters,target.chapters);
 });

 // 本机书库已提交第一稿。保存回执还在途中，另一窗口基于第一稿继续写，新稿却先返回。
 for(const kind of ['另一章','同章正文','改名和另一章']){
  await test('先收到新稿再收到旧的保存确认，保留'+kind+'且不误报冲突',async({page,book,pause,setHook})=>{
   await saved(page);
   const gate=pause(),body=page.locator('#chapterBody'),draft='第一份确认还在路上。',late='已接着写了新一段。';
   let writes=0;
   setHook((route,path,req)=>{
    if(path!=='/api/state'||req.method()!=='PUT')return false;
    ++writes;
    return gate.intercept(route);
   });
   await body.fill(draft);
   const sent=await gate.ready();
   assert.equal(sent.status,200);
   const remote=await read(book);
   assert.equal(remote.chapters[0].body,draft);
   if(kind==='同章正文')remote.chapters[0].body=late;
   else remote.chapters[1].body=late;
   if(kind==='改名和另一章')remote.chapters[0].title='来自另一窗口的改名';
   await api(book.id,'/api/state',remote,'PUT');
   const latest=await read(book);
   assert.ok(latest.version>sent.data.version);
   // 确保新版已真正传到浏览器并解析完成，再放行原先的保存回执。
   const task=await page.evaluateHandle(()=>{
    const parse=Response.prototype.json;
    Response.prototype.json=async function(...args){
     const value=await parse.apply(this,args);
     if(new URL(this.url).pathname==='/api/state'){
      Response.prototype.json=parse;
      requestAnimationFrame(()=>{window.readVersion=value.version});
     }
     return value;
    };
    return {done:MoyuStudioCenter.reloadAll()};
   });
   try{await page.waitForFunction(v=>window.readVersion===v,latest.version)}
   finally{gate.release()}
   await task.evaluate(t=>t.done);
   await page.waitForFunction(()=>!syncInFlight);
   const observed=await page.evaluate(()=>[confirmedState.version,state.version,!!mergePending,isDirty(),
    state.chapters.map(c=>[c.title,c.body])]);
   assert.deepEqual(observed,[latest.version,latest.version,false,false,latest.chapters.map(c=>[c.title,c.body])]);
   assert.equal(writes,1);
   assert.equal(await page.locator('[data-merge-dialog]').count(),0);
   assert.equal(await body.inputValue(),latest.chapters[0].body);
   await body.focus();
   await body.evaluate(el=>el.setSelectionRange(el.value.length,el.value.length));
   await page.keyboard.insertText('继续写作。');
   await saved(page);
   const after=await read(book);
   assert.equal(after.chapters[0].body,latest.chapters[0].body+'继续写作。');
   assert.equal(after.chapters[1].body,latest.chapters[1].body);
   assert.equal(after.chapters[0].title,latest.chapters[0].title);
   await page.reload();
   await waitEditor(page);
   assert.equal(await body.inputValue(),after.chapters[0].body);
  });
 }
 for(const phase of ['确认未到','读取确认内容','冲突后读回']){
  await test('保存已经交给书库，在'+phase+'时超时，能重连并核对手稿',async({page,book,pause,setHook})=>{
   const before=await read(book),gate=pause(),draft='等回执时的手稿也要在。',other='另一扇窗的第二章。';
   await saved(page);
   if(phase==='冲突后读回'){
    before.chapters[1].body=other;
    await api(book.id,'/api/state',before,'PUT');
   }
   const held=phase==='冲突后读回'?'GET':'PUT';
   let writes=0;
   setHook((route,path,req)=>{
    if(path!=='/api/state')return false;
    if(req.method()==='PUT')++writes;
    return phase!=='读取确认内容'&&req.method()===held&&gate.intercept(route);
   });
   // 只提前触发本次保存的 30 秒计时器，不改变服务提交、重连或冲突合并代码。
   await page.evaluate(bodyPhase=>{
    const schedule=window.setTimeout;
    window.setTimeout=(fn,ms,...args)=>{
     if(ms===30000){
      window.finishReceipt=fn;
      window.setTimeout=schedule;
     }
     return schedule(fn,ms,...args);
    };
    if(bodyPhase){
     const parse=Response.prototype.json;
     Response.prototype.json=async function(...args){
      if(new URL(this.url).pathname==='/api/state'){
       Response.prototype.json=parse;
       window.finishReceipt?.();
       throw new DOMException('保存回复中断','AbortError');
      }
      return parse.apply(this,args);
     };
    }
   },phase==='读取确认内容');
   const body=page.locator('#chapterBody');
   await body.fill(draft);
   try{
    if(phase!=='读取确认内容'){
     assert.equal((await gate.ready()).status,200);
     assert.equal(await page.evaluate(()=>typeof window.finishReceipt),'function');
     await page.evaluate(()=>window.finishReceipt());
    }
    await page.waitForFunction(()=>!syncInFlight&&!!saveError);
    assert.match(await page.locator('#saveState').textContent(),/超时/);
    assert.equal(await body.inputValue(),draft);
   }finally{gate.release()}
   await page.locator('#saveState').click();
   await saved(page);
   const actual=await read(book);
   assert.equal(actual.chapters[0].body,draft);
   assert.equal(actual.chapters[1].body,before.chapters[1].body);
   assert.equal(writes,phase==='冲突后读回'?2:1);
   assert.equal(await body.inputValue(),draft);
   await page.reload();
   await waitEditor(page);
   assert.equal(await body.inputValue(),draft);
  });
 }
 // 自动转到另一部书，两个窗口依次释放旧书和新书的回执。旧书只能继续参与退出保护。
 for(const plan of [true,false]){
  await test('旧书的'+(plan?'建章':'正文保存')+'回执晚到，新书独立写入，关窗提醒保留到最后一个任务完成',async({page,book,pause,setHook})=>{
   const other=await seed('交接后的新书'),first=pause(),second=pause();
   const description='旧书正在保存的原稿。',nextText='新书的独立正文。';
   const pathForWrite=plan?'/api/studio/outline/chapter-plan/materialize':'/api/state';
   const initialize=async()=>page.waitForFunction(()=>authorBlueprint&&!!document.querySelector('#chapterBody')&&!authorEditorBlueprintRequest);
   await initialize();
   const entries=[];
   setHook((route,path,request)=>{
    if(pathForWrite!==path||request.method()!==(plan?'POST':'PUT'))return false;
    const id=request.headers()['x-moyu-project'];
    entries.push(id);
    return (id===book.id?first:second).intercept(route);
   });
   const begin=async text=>page.evaluateHandle(({plan,text})=>{
    if(plan)return {done:authorMaterializeOnePlanAndOpen('vol_book','plan_end')};
    const field=document.querySelector('#chapterBody');
    field.value=text;field.dispatchEvent(new Event('input',{bubbles:true}));
    return {done:syncBackend()};
   },{plan,text});
   try{
    const original=await begin(description);
    assert.equal((await first.ready()).status,200);
    const flags=await page.evaluate(({id,branch})=>{
     authorActivateProjectScope(id,branch);render();
     return [!!syncInFlight,!!independentWrite,workspaceCloseReasons().includes('saving')];
    },other);
    assert.deepEqual(flags,[false,false,true]);
    assert.equal(await page.evaluate(()=>hydrate()),true);
    await initialize();
    assert.equal(await page.locator('#chapterBody').inputValue(),'交接后的新书的原稿。');
    assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),true);
    const replacement=await begin(nextText);
    assert.equal((await second.ready()).status,200);
    first.release();await original.evaluate(job=>job.done);
    assert.deepEqual(await page.evaluate(()=>[requestedProject,!!syncInFlight,!!independentWrite,shouldBlockWorkspaceClose()]),[other.id,!plan,plan,true]);
    second.release();await replacement.evaluate(job=>job.done);
    await saved(page);
    assert.equal(await page.evaluate(()=>workspaceCloseReasons().some(x=>x==='saving'||x==='independent-write')),false);
    assert.deepEqual(entries,[book.id,other.id]);
    const [a,b]=await Promise.all([read(book),read(other)]);
    if(plan){
     assert.equal(a.chapters.length,3);
     assert.equal(b.chapters.length,3);
     assert.notEqual(a.chapters.at(-1).id,b.chapters.at(-1).id);
     assert.equal(await page.evaluate(()=>activeChapter),b.chapters.at(-1).id);
    }else{
     assert.equal(a.chapters[0].body,description);
     assert.equal(b.chapters[0].body,nextText);
     assert.equal(await page.locator('#chapterBody').inputValue(),nextText);
    }
   }finally{first.release();second.release()}
  });
 }

 // 写操作已被书库接受，等回复时打开设置并开始新增连接。过期操作不得重新装入新页面。
 const leaveDuringWrite=async({page,book,pause,setHook},backup)=>{
  const target=backup?book:await seed('待归档的书');
  const gate=pause();
  let counts=0;
  setHook((route,path,req)=>{
   if(path==='/api/ai/settings'&&req.method()==='GET')counts++;
   return backup?path==='/api/backups'&&req.method()==='POST'&&gate.intercept(route):
    path==='/api/projects/'+target.id&&req.method()==='PATCH'&&gate.intercept(route);
  });
  const field=page.locator('#connectionName'),name='刚填写，尚未保存';
  try{
   await openView(page,backup?'backups':'library');
   if(backup){
    await page.evaluate(()=>{
     const create=actions.createBackup;
     actions.createBackup=(...args)=>(window.delayedWrite=create(...args));
    });
    await page.locator('[data-action="createBackup"]').click();
   }else{
    const archive=page.locator('[data-project-archive="'+target.id+'"]');
    await archive.evaluate(el=>{
     const click=el.onclick;
     el.onclick=function(event){return window.delayedWrite=click.call(this,event)};
    });
    await archive.click();
   }
   const result=await gate.ready();
   assert.ok([200,201].includes(result.status));
   if(backup)await openView(page,'settings');
   else await page.locator('#hubGlobalSettingsBtn').click();
   await page.locator('#connectionAdd').click();
   await field.fill(name);
   await field.evaluate(el=>{window.typing=el});
   assert.equal(counts,1);
  }finally{gate.release()}
  await page.evaluate(()=>window.delayedWrite);
  assert.equal(counts,1);
  assert.deepEqual(await field.evaluate(el=>[el===window.typing,el.value,el.closest('dialog').open]),[true,name,true]);
  if(backup)assert.equal((await api(book.id,'/api/backups')).backups.length,1);
  else assert.ok((await api(null,'/api/projects')).projects.find(p=>p.id===target.id)?.archived);
  // 另外开一扇窗口核对保存结果。空回复与不相干回复不落库，截断发生在真实提交之后。
  const peer=await openSibling(page,book);
  try{
   await openView(peer,backup?'backups':'library');
   await peer.locator(backup?'[data-backup-download]':'[data-project-archive="'+target.id+'"]').first().waitFor();
   const existing=backup?(await api(book.id,'/api/backups')).backups[0]:null;
   let writes=0;
   const endpoint=backup?'/api/backups':'/api/projects/'+target.id;
   const method=backup?'POST':'PATCH';
   await peer.route('**'+endpoint,async route=>{
    if(route.request().method()!==method)return route.fallback();
    writes++;
    if(writes<=3){
     const other=backup?{...existing,project_id:'another-book'}:{id:book.id,archived:0};
     const opposite=backup?{...existing,verified:false}:{id:target.id,archived:1};
     return route.fulfill({status:backup?201:200,contentType:'application/json',
      body:writes===1?'null':JSON.stringify(writes===2?other:opposite)});
    }
    if(writes===4){
     const committed=await route.fetch();
     return route.fulfill({status:committed.status(),contentType:'application/json',body:'{"id":'});
    }
    return route.fallback();
   });
   for(let n=1;n<=5;n++){
    const message=await peer.evaluate(async({backup,id,archived})=>{
     const notice=document.querySelector('#toast');
     notice.textContent='';
     if(backup)await actions.createBackup();
     else await authorArchiveProject(id,archived);
     return notice.textContent;
    },{backup,id:target.id,archived:n!==5});
    assert.equal(writes,n);
    if(n<5){
     assert.match(message,/核对/);
     assert.doesNotMatch(message,/已经创建并校验|作品已归档|作品已恢复|Cannot read/);
    }else assert.equal(message,backup?'完整备份已经创建并校验':'作品已归档，可以随时恢复');
    if(backup){
     const list=(await api(book.id,'/api/backups')).backups;
     assert.equal(list.length,1+Math.max(0,n-3));
     assert.equal(new Set(list.map(row=>row.id)).size,list.length);
    }else{
     const row=(await api(null,'/api/projects')).projects.find(p=>p.id===target.id);
     assert.equal(row.archived,Number(n!==4));
    }
   }
   if(backup){
    // 两次选择同一 ZIP。另一份完整回执、损坏正文、错误的只读回查都不可冒充本次副本。
    const archive=await peer.evaluate(async id=>{
     const response=await fetch('/api/backups/'+id+'/download');
     if(!response.ok)throw new Error('未能读取测试备份');
     return bytesToBase64(new Uint8Array(await response.arrayBuffer()));
    },existing.id);
    const root='/api/backups/import/',title='同一份备份恢复两次',filename='临时完整备份.zip';
    const count=async()=>(await api(null,'/api/projects')).projects.length;
    const before=await count();
    const preview=await api(book.id,root+'preview',{filename,data_base64:archive});
    const earlier=await api(book.id,root+'apply',{preview_id:preview.preview_id,archive_sha256:preview.archive_sha256,title,confirm:true});
    assert.equal(earlier.preview_id,preview.preview_id);
    const replies=[],requests=[],lookups=[];
    await peer.route('**'+root+'apply',async route=>{
     requests.push(route.request().postDataJSON());
     const response=await route.fetch();
     replies.push(await response.json());
     if(replies.length===1)return route.fulfill({json:earlier,status:201});
     if(replies.length===2)return route.fulfill({body:'null',status:200,contentType:'application/json'});
     return route.fulfill({response});
    });
    await peer.route('**'+root+'status',async route=>{
     const response=await route.fetch(),row=await response.json();
     lookups.push(row);
     return route.fulfill({json:{...row,result:{...row.result,preview_id:earlier.preview_id}}});
    });
    await peer.locator('#backupFileInput').setInputFiles({name:filename,mimeType:'application/zip',buffer:Buffer.from(archive,'base64')});
    await peer.locator('#portableRestoreTitle').fill(title);
    await peer.locator('#portableRestoreConfirm').check();
    const submit=peer.locator('[data-portable-preview] [type="submit"]');
    for(let n=1;n<=2;n++){
     await submit.click();
     await peer.waitForFunction(()=>document.querySelector('[data-portable-preview] [type="submit"]:enabled')?.textContent==='确认保存结果');
     const pending=await peer.evaluate(()=>authorPortablePending());
     assert.deepEqual(pending.request,requests[0]);
     assert.equal(pending.project,null);
     assert.equal(await peer.evaluate(()=>state.project.id),book.id);
     assert.equal(replies.length,n);
     assert.equal(await count(),before+2);
     const warning=await peer.locator('[data-portable-preview] .form-error').textContent();
     assert.match(warning,/已保留记录/);
     assert.doesNotMatch(warning,/Cannot read|undefined/);
    }
    assert.equal(lookups.length,1);
    assert.equal(lookups[0].result.preview_id,requests[0].preview_id);
    assert.equal(lookups[0].result.project.id,replies[0].project.id);
    assert.notEqual(requests[0].preview_id,earlier.preview_id);
    assert.notEqual(replies[0].project.id,earlier.project.id);
    await submit.click();
    await peer.waitForFunction(id=>state.project.id===id&&!authorPortablePending()&&!document.querySelector('[data-portable-preview]'),replies[0].project.id);
    assert.deepEqual(replies.map(r=>r.idempotent),[false,true,true]);
    assert.ok(replies.every(row=>row.project_id===replies[0].project_id&&row.preview_id===requests[0].preview_id));
    assert.deepEqual(requests,[requests[0],requests[0],requests[0]]);
    assert.equal(await count(),before+2);
   }
  }finally{await peer.close()}
 };
 await test('归档回复到达时已在设置新增连接，不能重载刚填的名称',input=>leaveDuringWrite(input,false));
 await test('完整备份回复到达时已在设置新增连接，不能重载刚填的名称',input=>leaveDuringWrite(input,true));


 await test('退出后返回同一页，之前的请求不能再触发后续读取，新请求可以继续',async({page})=>{
  assert.deepEqual(await page.evaluate(()=>{
   const initial=authorReadStillCurrent();
   window.dispatchEvent(new Event('pageshow'));
   const first=initial();
   window.dispatchEvent(new Event('pagehide'));
   const hidden=initial();
   window.dispatchEvent(new Event('pageshow'));
   const current=authorReadStillCurrent();
   return [first,hidden,initial(),current()];
  }),[true,false,false,true]);
 });

 await test('重连保留任务按钮和读取失败提示，新列表到达后更新操作并移除旧任务',async({page,book,pause,setHook})=>{
  const first=pause(),second=pause(),methods=[];
  const row={id:'known',ai_run_id:'prior',task:'polish',chapter_id:book.first,status:'success'};
  const fresh={...row,author_decision:'accepted'};
  setHook((route,path,req)=>{
   if(path!=='/api/ai/queue')return false;
   methods.push(req.method());
   return methods.length===1?first.intercept(route,{status:503,json:{error:'任务列表暂时不可用'}}):
    second.intercept(route,{json:{jobs:[fresh]}});
  });
  const reconnect=async()=>{
   const [response]=await Promise.all([
    page.waitForResponse(r=>stateRead(new URL(r.url()).pathname,r.request())),
    page.locator('#saveState').click()
   ]);
   assert.equal(response.status(),200);
   await page.waitForFunction(()=>!pendingHydration&&backendOnline);
  };
  const button=page.locator('[data-task-open="prior"]'),alert=page.locator('#taskList [role="alert"]');
  await page.evaluate(rows=>restoreQueueJobs(rows),[row,{...row,id:'removed',ai_run_id:'removed'}]);
  try{
   await openView(page,'tasks');
   assert.equal((await first.ready()).status,200);
   assert.equal(await button.innerText(),'查看候选');
   await button.evaluate(el=>{window.savedButton=el});
   await reconnect();
   await page.waitForFunction(()=>queueLoading&&!queueTimer);
   assert.equal(await button.evaluate(el=>el===window.savedButton),true);
   first.release();
   assert.equal(await alert.innerText(),'任务列表暂时不可用');
   const remote=await read(book);
   remote.project.title+='·改名';
   remote.chapters.push({id:'added',title:'第三章 雨后',body:'石桥露出水面。',status:'草稿'});
   await api(book.id,'/api/state',remote,'PUT');
   await reconnect();
   assert.equal((await second.ready()).status,200);
   assert.equal(await page.locator('#projectTitle').textContent(),remote.project.title);
   assert.match(await page.locator('#projectMeta').textContent(),/^3 章/);
   assert.equal(await button.evaluate(el=>el===window.savedButton),true);
   assert.equal(await alert.innerText(),'任务列表暂时不可用');
  }finally{first.release();second.release()}
  await page.waitForFunction(()=>!queueLoading);
  assert.equal(await alert.count(),0);
  assert.equal(await button.innerText(),'查看记录');
  assert.equal(await page.locator('[data-task-open="removed"]').count(),0);
  assert.deepEqual(methods,['GET','GET']);
 });

});
