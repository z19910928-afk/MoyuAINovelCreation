'use strict';
const assert=require('node:assert/strict');
const {openView}=require('./_studio_ui_helper.cjs');
require('./_workspace_cases.cjs')(async ({test,base,errors,serve,waitEditor,seed,latch,untilReady,api,read,addBranch,branchOpen})=>{
 for(const [name,url] of [['首次模型状态','/api/ai/status'],['书架列表','/api/studio/projects/hub'],['作品详情','/api/state']]){
  await test('按下进入项目后才收到'+name+'，单次点击仍可打开',async({page,book,pause})=>{
   const peer=await page.context().newPage();
   peer.on('pageerror',e=>errors.push(e.message));
   peer.setDefaultTimeout(14000);
   await peer.route('**/*',serve);
   const gate=pause();
   const hook=()=>peer.route(base+url+'*',async r=>{
    if(!await gate.intercept(r))await r.fallback();
   });
   if(name==='首次模型状态')await hook();
   await peer.goto(base);
   await peer.waitForFunction(()=>backendOnline&&authorHubLoadedFromServer);
   if(name!=='首次模型状态'){
    await hook();
    await peer.evaluate(label=>{
     window.exercised=label==='书架列表'?authorRefreshHubProfile():hydrate();
    },name);
   }
   assert.equal((await gate.ready()).status,200);
   const button=peer.locator('[data-project-open="'+book.id+'"]');
   await button.hover();
   await button.evaluate(node=>{
    window.clicked=0;
    node.addEventListener('click',()=>window.clicked++);
   });
   await peer.mouse.down();
   try{
    const delivered=peer.waitForResponse(r=>new URL(r.url()).pathname===url);
    gate.release();
    await (await delivered).finished();
    await peer.evaluate(async()=>{
     await window.exercised;
     await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    });
   }finally{await peer.mouse.up()}
   assert.equal(await peer.evaluate(()=>window.clicked),1);
   await waitEditor(peer);
   assert.equal(await peer.evaluate(()=>state.project.id),book.id);
  });
 }
 await test('书架重新读取详情后保留搜索焦点，新增作品仍按条件显示',async({page,book})=>{
  await page.evaluate(()=>authorExitToProjectHub());
  const input=page.locator('#hubProjectSearch');
  await input.fill('查找新作品');
  await input.evaluate(node=>node.setSelectionRange(2,4));
  assert.ok(await page.evaluate(()=>hydrate()));
  const selection=await input.evaluate(node=>[document.activeElement===node,node.value,node.selectionStart,node.selectionEnd]);
  assert.deepEqual(selection,[true,'查找新作品',2,4]);
  const added=await seed('查找新作品');
  await page.evaluate(()=>authorRefreshHubProfile());
  await page.locator('[data-project-open="'+added.id+'"]').waitFor();
  assert.equal(await page.locator('[data-project-open="'+book.id+'"]').count(),0);
  await input.fill('');
  const button=page.locator('[data-project-open="'+book.id+'"]');
  await button.focus();
  await page.evaluate(()=>authorRefreshHubProfile());
  assert.ok(await button.evaluate(node=>document.activeElement===node));
  await page.keyboard.press('Enter');
  await waitEditor(page);
  assert.equal(await page.evaluate(()=>state.project.id),book.id);
 });
 // 本机回显只有上次写的作品，第一次完整书架可能在按键期间替换整张卡片。
 for(const action of ['鼠标单击','空格确认','移开取消']){
  await test('书架从本机回显变成完整列表时，'+action+'仍按原意执行',async({page,book})=>{
   const peer=await page.context().newPage();
   peer.on('pageerror',e=>errors.push(e.message));
   peer.setDefaultTimeout(14000);
   await peer.route('**/*',serve);
   const blocked=latch(),release=latch();
   await peer.route(base+'/api/studio/projects/hub*',async route=>{
    const response=await route.fetch();
    blocked.signal(response.status());
    await release.promise;
    await route.fulfill({response});
   });
   try{
    await peer.goto(base);
    assert.equal(await untilReady(blocked),200);
    await peer.waitForFunction(()=>backendOnline);
    const button=peer.locator('[data-project-open="'+book.id+'"]');
    await button.hover();
    await button.evaluate(node=>{
     window.clickCount=0;
     node.addEventListener('click',()=>window.clickCount++);
    });
    assert.equal(await peer.locator('[data-project-open]').count(),1);
    if(action==='空格确认'){await button.focus();await peer.keyboard.down('Space')}
    else await peer.mouse.down();
    try{
     release.signal();
     await peer.waitForFunction(()=>authorHubLoadedFromServer&&authorProjects.length>1);
     await peer.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
     if(action==='移开取消')await peer.mouse.move(1,1);
    }finally{
     if(action==='空格确认')await peer.keyboard.up('Space');
     else await peer.mouse.up();
    }
    if(action==='移开取消'){
     await peer.waitForFunction(()=>document.querySelectorAll('[data-project-open]').length===authorProjects.length);
     assert.equal(await peer.evaluate(()=>view),'library');
     assert.equal(await peer.evaluate(()=>window.clickCount),0);
    }else{
     assert.equal(await peer.evaluate(()=>window.clickCount),1);
     await waitEditor(peer);
     assert.equal(await peer.evaluate(()=>state.project.id),book.id);
    }
   }finally{
    release.signal();
    // 进入作品后还会再读一次书架，关闭测试窗口前等本例的请求全部结束。
    await peer.unrouteAll({behavior:'wait'});
   }
  });
 }
 await test('书架迟到且刚才的作品已移除，立项构思可去设置再回来，建新书不覆盖回退作品',async({page,book,setHook,pause})=>{
  const ideas='桥下有人捞起一盏不会熄灭的灯。',title='渡灯录';
  const open=()=>page.locator('[data-studio-book-wizard]:visible').first().click();
  const hint=page.locator('#wizHint'),field=page.locator('#wizBookTitle');
  const guard=()=>page.evaluate(()=>workspaceCloseReasons().includes('book-wizard'));
  const other=await seed('独立保留的手稿');
  const before=await read(other);
  // 在本测试独立书库中模拟另一个窗口移除了当前样书。实际书架结果只暂停交付。
  await api(book.id,'/api/studio/projects/'+book.id,{confirm_delete:true,force_delete:true},'DELETE');
  const gate=pause();
  let creations=0;
  setHook((route,path,req)=>{
   if(path==='/api/projects'&&req.method()==='POST')creations++;
   return path==='/api/studio/projects/hub'?gate.intercept(route):false;
  });
  await page.locator('#topBackHubBtn').click();
  const {status,data}=await gate.ready();
  assert.equal(status,200);assert.ok(!data.projects.some(p=>p.id===book.id));
  const fallback=data.projects.find(p=>!p.archived)||data.projects[0];
  const fallbackBefore=await read(fallback);
  await open();
  await hint.fill(ideas);await field.fill(title);
  assert.equal(await guard(),true);
  gate.release();
  await page.waitForFunction(id=>requestedProject===id&&state.project.id===id&&backendOnline,fallback.id);
  await page.waitForFunction(()=>typeof pendingHydration==='undefined'||!pendingHydration);
  assert.equal(await hint.isVisible(),true);
  assert.equal(await hint.inputValue(),ideas);assert.equal(await field.inputValue(),title);
  assert.equal(await guard(),true);
  await page.locator('#wizHeadModelPill').click();
  await page.locator('[data-hub-return]:visible').first().waitFor();
  assert.equal(await guard(),true);
  await page.locator('[data-hub-return]:visible').first().click();
  await open();
  assert.equal(await hint.inputValue(),ideas);assert.equal(await field.inputValue(),title);
  assert.equal(await page.locator('input[name="wizTarget"]').count(),0);
  await page.locator('[data-wiz-skip-toggle]:visible').first().click();
  assert.equal(await page.locator('#wizSkipTitle').inputValue(),title);
  assert.equal(await page.locator('#wizSkipPremise').inputValue(),ideas);
  await page.locator('[data-wiz-skip-go]').click();
  await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
  await waitEditor(page);
  const id=await page.evaluate(()=>requestedProject);
  assert.ok(!data.projects.some(p=>p.id===id)&&id!==book.id);
  const created=await read({id});
  assert.equal(creations,1);assert.equal(created.project.title,title);assert.equal(created.project.summary,ideas);
  assert.equal(await guard(),false);
  assert.deepEqual(await read(other),before);assert.deepEqual(await read(fallback),fallbackBefore);
 });

 for(const removedBeforeSubmit of [false,true]){
  await test(removedBeforeSubmit?'原作品先移除导致快速建书被拒，保留输入供核对再建':'已建书时收到原书移除的列表，等回执后打开同一次新作',async({page,book,pause,setHook})=>{
   const other=await seed('保留原稿'),before=await read(other);
   const remove=()=>api(book.id,'/api/studio/projects/'+book.id,{confirm_delete:true,force_delete:true},'DELETE');
   if(removedBeforeSubmit)await remove();
   // 书架请求先到，等快速建书请求有真实结果后才让服务返回书架，最后交付建书结果。
   const pending=latch(),allow=latch(),create=pause();
   let held=false,submitted=0;
   setHook(async(route,path,req)=>{
    if(path==='/api/projects'&&req.method()==='POST'){submitted++;return create.intercept(route)}
    if(path!=='/api/studio/projects/hub'||held)return false;
    held=true;pending.signal();await allow.promise;
    return false;
   });
   const title=removedBeforeSubmit?'第二道门':'第一道门';
   const idea='星海中有一道无人开启的门。';
   let result;
   try{
    await page.locator('#topBackHubBtn').click();
    await untilReady(pending);
    await page.locator('[data-studio-book-wizard]:visible').first().click();
    await page.locator('[data-wiz-skip-toggle]:visible').first().click();
    await page.locator('#wizSkipTitle').fill(title);
    await page.locator('#wizSkipPremise').fill(idea);
    await page.locator('[data-wiz-skip-go]').click();
    result=await create.ready();
    if(removedBeforeSubmit)assert.equal(result.status,404);
    else{assert.ok([200,201].includes(result.status));await remove()}
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/studio/projects/hub');
    allow.signal();
    const list=await (await response).json();
    assert.ok(!list.projects.some(p=>p.id===book.id));
    await page.waitForFunction(id=>authorHubLoadedFromServer&&!authorProjects.some(p=>p.id===id),book.id);
    assert.equal(await page.locator('.studio-wiz-modal').isVisible(),true);
    assert.equal(await page.evaluate(()=>requestedProject),book.id);
    assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')));
   }finally{allow.signal();create.release()}
   if(removedBeforeSubmit){
    await page.waitForFunction(id=>requestedProject!==id&&backendOnline&&state.project.id===requestedProject&&!pendingHydration,book.id);
    await page.getByText('原作品已从书架移除',{exact:false}).first().waitFor();
    assert.equal(await page.locator('#wizSkipTitle').inputValue(),title);
    assert.equal(await page.locator('#wizSkipPremise').inputValue(),idea);
    assert.equal(submitted,1);
    await page.locator('[data-wiz-skip-go]').click();
   }
   await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
   await waitEditor(page);
   const opened=await page.evaluate(()=>requestedProject),state=await read({id:opened});
   if(!removedBeforeSubmit)assert.equal(opened,result.data.project.id);
   assert.equal(submitted,removedBeforeSubmit?2:1);
   assert.equal(state.project.title,title);assert.equal(state.project.summary,idea);
   assert.equal((await api(null,'/api/studio/projects/hub')).projects.filter(p=>p.title===title).length,1);
   assert.deepEqual(await read(other),before);
   assert.ok(!await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')));
  });
 }

 // 恢复/切书的后台刷新和书架页共用列表。两种顺序都要以较晚请求的新书为准。
 for(const fromShelf of [false,true]){
  await test((fromShelf?'书架页先读':'作品详情先读')+'，旧请求先返回不会挡住较晚请求中的新书',async({page,pause,setHook})=>{
   await page.evaluate(()=>authorRefreshHubProfile());
   if(fromShelf)await page.evaluate(async()=>{authorExitToProjectHub();await authorLoadPage()});
   const old=pause(),fresh=pause();
   let calls=0;
   setHook((route,path)=>path==='/api/studio/projects/hub'?
    [old,fresh][calls++]?.intercept(route):false);
   await page.evaluate(first=>{window.oldRead=first?authorLoadPage():authorRefreshHubProfile()},fromShelf);
   const before=await old.ready();
   const other=await seed('两次读取中间新建的作品'+fromShelf);
   assert.ok(!before.data.projects.some(p=>p.id===other.id));
   if(fromShelf)await page.evaluate(()=>{window.newRead=authorRefreshHubProfile()});
   else await page.locator('#topBackHubBtn').click();
   const after=await fresh.ready();
   assert.ok(after.data.projects.some(p=>p.id===other.id));
   old.release();
   await page.evaluate(()=>window.oldRead);
   fresh.release();
   if(fromShelf)await page.evaluate(()=>window.newRead);
   await page.locator('[data-project-open="'+other.id+'"]').waitFor();
   assert.equal(await page.evaluate(id=>authorProjects.filter(p=>p.id===id).length,other.id),1);
   assert.equal(calls,2);
  });
 }

 await test('书架资料缺失时先用备用列表，两次读取都异常仍保留当前作品并允许重试',async({page,book,setHook})=>{
  await page.evaluate(()=>authorRefreshHubProfile());
  let blockFallback=false,fallbackCalls=0;
  setHook(async(route,path)=>{
   if(path==='/api/studio/projects/hub'){
    await route.fulfill({json:{summary:{total_projects:0}}});return true;
   }
   if(path==='/api/projects'){
    fallbackCalls++;
    if(blockFallback){await route.fulfill({json:{projects:[{}]}});return true}
   }
   return false;
  });
  const backup=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/projects');
  await page.locator('#topBackHubBtn').click();
  assert.equal((await backup).status(),200);
  await page.evaluate(()=>authorLoadPage());
  assert.ok(fallbackCalls>0);
  assert.ok(await page.evaluate(id=>authorProjects.some(p=>p.id===id)&&requestedProject===id,book.id));
  blockFallback=true;
  await page.evaluate(()=>authorLoadPage());
  assert.ok(await page.evaluate(id=>requestedProject===id&&state.project.id===id&&authorProjects.some(p=>p.id===id),book.id));
  const retry=page.locator('#projectList [data-author-reload]');
  await retry.waitFor();
  setHook(null);
  await retry.click();
  await page.locator('[data-project-open="'+book.id+'"]').waitFor();
 });

 await test('书架回到空列表后，新作仍能明确关闭，重新打开不复用已放弃的构思',async({page,pause,setHook})=>{
  // 让进入作品时的后台读取先完成，只暂停本次返回书架的请求。
  await page.evaluate(()=>authorRefreshHubProfile());
  const gate=pause();
  setHook((route,path)=>path==='/api/studio/projects/hub'?gate.intercept(route,{json:{projects:[]}}):false);
  await page.locator('#topBackHubBtn').click();
  await gate.ready();
  const start=page.locator('[data-studio-book-wizard]:visible').first();
  await start.click();
  const title=page.locator('#wizBookTitle'),hint=page.locator('#wizHint');
  await title.fill('临时书名');await hint.fill('本次先记在纸上。');
  gate.release();
  await page.waitForFunction(()=>!requestedProject&&state.empty_workspace&&view==='library');
  assert.equal(await title.inputValue(),'临时书名');
  assert.equal(await hint.inputValue(),'本次先记在纸上。');
  assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')));
  await page.locator('[data-wiz-close]:visible').first().click();
  assert.ok(!await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')));
  await start.click();
  assert.equal(await title.inputValue(),'');assert.equal(await hint.inputValue(),'');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.studio-wiz-modal').count(),0);
 });

 await test('书架指定的作品变动，未绑定向导同步连接提示且保留书名和创意',async({page,book,pause,setHook})=>{
  const next=await seed('模型提示的后备作品'),before=await read(next);
  const pending=latch(),resume=latch();
  const list=await api(null,'/api/studio/projects/hub');
  const gate=pause();
  setHook(async(route,path,req)=>{
   if(path==='/api/studio/projects/hub')return gate.intercept(route,{json:{...list,projects:list.projects.filter(x=>x.id===next.id)}});
   if(path!=='/api/studio/conception/catalog')return false;
   const response=await route.fetch(),data=await response.json();
   const label=req.headers()['x-moyu-project']===book.id?'旧书样例连接':'后备书样例连接';
   if(label==='后备书样例连接'){pending.signal();await resume.promise}
   await route.fulfill({response,json:{...data,planner_model:{configured:true,name:label,model:label}}});
   return true;
  });
  await page.locator('#topBackHubBtn').click();
  await gate.ready();
  await page.locator('[data-studio-book-wizard]:visible').first().click();
  const head=page.locator('#wizHeadModelPill');
  await page.waitForFunction(()=>document.querySelector('#wizHeadModelPill')?.textContent.includes('旧书样例连接'));
  for(const attr of ['aria-label','title'])assert.match(await head.getAttribute(attr),/旧书样例连接/);
  await page.locator('#wizBookTitle').fill('潮歌');
  await page.locator('#wizHint').fill('凌晨四点，人鱼终于被找到了。');
  gate.release();
  try{
   await untilReady(pending);
   assert.match(await head.textContent(),/正在核对模型连接/);
   for(const attr of ['aria-label','title'])assert.equal(await head.getAttribute(attr),null);
  }finally{resume.signal()}
  await page.waitForFunction(id=>requestedProject===id&&!pendingHydration,next.id);
  await page.waitForFunction(()=>document.querySelector('#wizHeadModelPill')?.textContent.includes('后备书样例连接'));
  assert.ok(!(await head.textContent()).includes('旧书样例连接'));
  for(const attr of ['aria-label','title'])assert.match(await head.getAttribute(attr),/后备书样例连接/);
  assert.equal(await page.locator('#wizBookTitle').inputValue(),'潮歌');
  assert.equal(await page.locator('#wizHint').inputValue(),'凌晨四点，人鱼终于被找到了。');
  await page.locator('[data-wiz-close]:visible').first().click();
  assert.deepEqual(await read(next),before);
 });

 await test('书架向导已去设置时，另一窗口移除默认书，回来能保留内容且与项目内向导分开',async({page,book})=>{
  const other=await seed('小雨'),saved=await read(other);
  await openView(page,'library');
  const openShelf=()=>page.locator('[data-studio-book-wizard]:visible').first().click();
  const hint=page.locator('#wizHint'),title=page.locator('#wizBookTitle');
  await openShelf();await title.fill('第一盏灯');await hint.fill('桥下等烟雨');
  await page.locator('#wizHeadModelPill').click();
  await page.locator('[data-hub-return]:visible').first().waitFor();
  await api(book.id,'/api/studio/projects/'+book.id,{confirm_delete:true,force_delete:true},'DELETE');
  await page.locator('[data-hub-return]:visible').first().click();
  await page.waitForFunction(id=>requestedProject!==id&&backendOnline&&!pendingHydration,book.id);
  await page.locator('[data-project-open="'+other.id+'"]').click();
  await waitEditor(page);
  await openView(page,'dashboard');
  await page.locator('.studio-dashboard-head [data-studio-book-wizard]').click();
  assert.equal(await hint.inputValue(),'');assert.notEqual(await title.inputValue(),'第一盏灯');
  await title.fill('第二盏灯');await hint.fill('船上等春风');
  await page.locator('#wizHeadModelPill').click();
  await page.waitForFunction(()=>view==='settings');
  await openView(page,'library');
  await openShelf();
  assert.equal(await title.inputValue(),'第一盏灯');assert.equal(await hint.inputValue(),'桥下等烟雨');
  await page.locator('[data-wiz-close]:visible').first().click();
  await page.locator('[data-project-open="'+other.id+'"]').click();await waitEditor(page);
  await openView(page,'dashboard');await page.locator('.studio-dashboard-head [data-studio-book-wizard]').click();
  assert.equal(await title.inputValue(),'第二盏灯');assert.equal(await hint.inputValue(),'船上等春风');
  await page.locator('[data-wiz-close]:visible').first().click();
  assert.ok(!await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')));
  assert.deepEqual(await read(other),saved);
 });
 await test('重开管理页后自动刷新列表，若原作品移除，检查项目内向导保护',async({page,book,setHook})=>{
  const other=await seed('只读确认'),second=await read(other);
  await openView(page,'dashboard');
  await page.locator('.studio-dashboard-head [data-studio-book-wizard]').waitFor();
  const allow=latch(),started=latch();
  let handled=false;
  setHook(async(route,path)=>{
   if(path!=='/api/studio/projects/hub'||handled)return false;
   handled=true;started.signal();await allow.promise;return false;
  });
  const hint=page.locator('#wizHint'),title=page.locator('#wizBookTitle');
  try{
   await page.reload();await untilReady(started);
   await page.locator('.studio-dashboard-head [data-studio-book-wizard]').click();
   await title.fill('属于原书');await hint.fill('不能写进别的作品');
   await api(book.id,'/api/studio/projects/'+book.id,{confirm_delete:true,force_delete:true},'DELETE');
   const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/studio/projects/hub');
   allow.signal(); const list=await (await response).json();
   assert.ok(!list.projects.some(p=>p.id===book.id));
   await page.waitForFunction(id=>authorHubLoadedFromServer&&!authorProjects.some(p=>p.id===id),book.id);
   assert.equal(await page.evaluate(()=>requestedProject),book.id);
   assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('book-wizard')));
   await page.locator('.studio-wiz-modal [role="alert"]').filter({hasText:'请先复制'}).waitFor();
   assert.ok(await title.evaluate(el=>el.readOnly&&!el.disabled));
   assert.ok(await hint.evaluate(el=>el.readOnly&&!el.disabled));
   assert.equal(await page.locator('#wizHeadModelPill').isDisabled(),true);
   assert.equal(await hint.isVisible(),true);
   assert.equal(await title.inputValue(),'属于原书');assert.equal(await hint.inputValue(),'不能写进别的作品');
   await page.locator('[data-wiz-close]:visible').first().click();
   await page.waitForFunction(id=>requestedProject!==id&&backendOnline&&!pendingHydration,book.id);
   assert.deepEqual(await read(other),second);
  }finally{allow.signal()}
 });

 const onShelf=async page=>page.evaluate(async()=>{
  await authorRefreshHubProfile();
  authorExitToProjectHub();await authorLoadPage();
 });
 const openOnShelf=(page,id)=>page.locator('[data-project-open="'+id+'"]');
 for(const background of ['读取失败','旧作品']){
  await test('书架读取遇到后台'+background+'，仍能看到另一窗口新建的作品',async({page,pause,setHook})=>{
   await onShelf(page);
   const newBook=await seed('一扇窗里的新作'+background);
   const held=pause();
   let first=true;
   setHook(async(route,path)=>{
    if(path!=='/api/studio/projects/hub')return false;
    if(first){first=false;return held.intercept(route)}
    await route.fulfill({status:503,json:{error:'本次读取失败'}});return true;
   });
   await page.evaluate(()=>{window.capturedList=authorLoadPage()});
   assert.ok((await held.ready()).data.projects.some(p=>p.id===newBook.id));
   await page.evaluate(kind=>authorRefreshHubProfile(kind==='旧作品'?'non_current_book':requestedProject),background);
   held.release();await page.evaluate(()=>window.capturedList);
   assert.ok(await openOnShelf(page,newBook.id).isVisible());
  });
 }
 await test('书架和后台请求重叠且备用列表也失败，允许重新连接',async({page,pause,setHook,book})=>{
  await onShelf(page);
  const held=pause();
  let first=true;
  setHook(async(route,path)=>{
   if(!['/api/studio/projects/hub','/api/projects'].includes(path))return false;
   if(first){first=false;return held.intercept(route)}
   await route.fulfill({status:503,json:{error:'读取失败'}});return true;
  });
  await page.evaluate(()=>{window.capturedList=authorLoadPage()});
  await held.ready();
  await page.evaluate(()=>authorRefreshHubProfile());
  held.release();await page.evaluate(()=>window.capturedList);
  const retry=page.locator('#projectList [data-author-reload]');
  assert.ok(await retry.isVisible());
  setHook(null);await retry.click();
  await openOnShelf(page,book.id).waitFor();
 });
 await test('已记入书架的回执在较早的列表返回时仍有可见入口',async({page,pause,setHook})=>{
  await onShelf(page);
  const held=pause();
  setHook((route,path)=>path==='/api/studio/projects/hub'&&held.intercept(route));
  await page.evaluate(()=>{window.capturedList=authorLoadPage()});
  await held.ready();
  const copy=await seed('另一窗口创建的新副本');
  await page.evaluate(({id,branch})=>{authorRememberProject({id,branch_id:branch})},copy);
  held.release();await page.evaluate(()=>window.capturedList);
  assert.ok(await openOnShelf(page,copy.id).isVisible());
 });
 await test('删除的回执缺损或作品编号不符时保留本机稿和书架，允许重新读取核对',async({page,setHook,book})=>{
  await onShelf(page);
  page.on('dialog',d=>d.accept());
  const before=await read(book);
  await page.evaluate(id=>localStorage.setItem(KEY+':'+id+':proof','离线草稿标记'),book.id);
  let count=0;
  for(const body of ['{',JSON.stringify({deleted:'other',remaining_count:0,next_project_id:'',next_branch_id:''}),
   JSON.stringify({deleted:book.id,remaining_count:1,next_project_id:'',next_branch_id:''})]){
   setHook(async(route,path,req)=>{
    if(path!=='/api/studio/projects/'+book.id||req.method()!=='DELETE')return false;
    count++;
    await route.fulfill({status:200,contentType:'application/json',body});return true;
   });
   await page.evaluate(id=>document.querySelector('[data-project-purge="'+id+'"]').onclick(),book.id);
   assert.equal(await page.evaluate(id=>localStorage.getItem(KEY+':'+id+':proof'),book.id),'离线草稿标记');
   assert.equal(await page.evaluate(()=>requestedProject),book.id);
   assert.ok(await openOnShelf(page,book.id).isVisible());
   assert.match(await page.locator('#toast').textContent(),/核对/);
  }
  assert.equal(count,3);assert.deepEqual(await read(book),before);
 });
 await test('取消已提交的复制后回执迟到，可在原书架看到副本且不会自动进入',async({page,pause,setHook,book})=>{
  await onShelf(page);
  const delayed=pause();
  setHook((route,path,req)=>path==='/api/projects/'+book.id+'/duplicate'&&req.method()==='POST'&&delayed.intercept(route));
  await page.locator('[data-project-copy="'+book.id+'"]').click();
  const form=page.locator('form:has(#copyTitle)');
  await form.locator('[type=submit]').click();
  const receipt=await delayed.ready();
  assert.equal(receipt.status,201);
  const copy=receipt.data.project.id;
  await form.locator('[data-close]').click();
  delayed.release();
  await page.evaluate(()=>operationChain);
  await page.waitForFunction(id=>view!=='library'||!!document.querySelector('[data-project-open="'+id+'"]'),copy);
  assert.equal(await page.evaluate(()=>requestedProject),book.id);
  assert.equal(await page.evaluate(()=>view),'library');
  assert.ok(await openOnShelf(page,copy).isVisible());
 });

 // 删除作品时只撤销该书各分支的设置稿。下面每项都用新建的临时作品。
 const editSettings=async(page,text)=>{
  await openView(page,'settings');
  await page.locator('#studioRoleRoutingHost:not([aria-busy]) #studioRoleRoutingSave').waitFor();
  if(text){
   await page.locator('#modelStyleInstructions').fill(text);
   await page.locator('#studioRolePassScore').selectOption('85');
  }
 };
 const draftCount=(page,id)=>page.evaluate(owner=>
  [...authorModelDrafts.keys()].filter(k=>JSON.parse(k)[1]===owner).length,id);
 const pendingSettings=page=>page.evaluate(()=>workspaceCloseReasons().includes('model-settings'));
 const removeOnShelf=async(page,id)=>{
  await page.locator('[data-project-purge="'+id+'"]').waitFor();
  let notice;
  page.once('dialog',dialog=>{notice=dialog.message();return dialog.accept()});
  await page.evaluate(id=>document.querySelector('[data-project-purge="'+id+'"]').onclick(),id);
  assert.ok(notice?.includes('删除后无法从书架恢复。书库中的历史记录和已有备份仍会保留。'));
 };
 await test('删除同名作品之一，清除其主线与分支的设置草稿，保留另一书',async({page,book})=>{
  const title=(await read(book)).project.title,other=await seed(title);
  assert.notEqual(other.id,book.id);
  assert.equal((await read(other)).project.title,title);
  const branch=addBranch(book,'ModelDelete');
  await editSettings(page,'甲书主线');
  await openView(page,'editor');await waitEditor(page);
  await branchOpen(page,book.id,branch);await editSettings(page,'甲书分支');
  assert.equal(await draftCount(page,book.id),4);
  await onShelf(page);await openOnShelf(page,other.id).click();await waitEditor(page);
  await editSettings(page,'乙书要求');
  await onShelf(page);await removeOnShelf(page,book.id);
  assert.equal((await api(null,'/api/studio/projects/hub')).projects.some(p=>p.id===book.id),false);
  assert.equal(await draftCount(page,book.id),0);
  assert.equal(await draftCount(page,other.id),2);
  assert.equal(await pendingSettings(page),true);
  await openOnShelf(page,other.id).click();await waitEditor(page);await editSettings(page);
  assert.equal(await page.locator('#modelStyleInstructions').inputValue(),'乙书要求');
  assert.equal(await page.locator('#studioRolePassScore').inputValue(),'85');
  await page.locator('[data-discard-style]').click();
  await page.locator('[data-discard-routing]').click();
  assert.equal(await pendingSettings(page),false);
 });
 await test('删除回复为空、被拒或不属于原书，保留设置，成功删除后才解除退出提醒',async({page,book,setHook})=>{
  await editSettings(page,'留到真正删除');
  await onShelf(page);
  const url='/api/studio/projects/'+book.id;
  let attempts=0;
  for(const reply of [{status:200,body:''},{status:503,json:{error:'未能删除'}},
    {status:200,json:{deleted:'wrong-id',remaining_count:0,next_project_id:'',next_branch_id:''}}]){
   setHook(async(route,path,req)=>{
    if(path!==url||req.method()!=='DELETE')return false;
    attempts++;await route.fulfill(reply);return true;
   });
   await removeOnShelf(page,book.id);
   assert.equal(await draftCount(page,book.id),2);
   assert.equal(await pendingSettings(page),true);
  }
  assert.equal(attempts,3);
  await openOnShelf(page,book.id).click();await waitEditor(page);await editSettings(page);
  assert.equal(await page.locator('#modelStyleInstructions').inputValue(),'留到真正删除');
  assert.equal(await page.locator('#studioRolePassScore').inputValue(),'85');
  setHook(null);await onShelf(page);await removeOnShelf(page,book.id);
  assert.equal((await api(null,'/api/studio/projects/hub')).projects.some(p=>p.id===book.id),false);
  assert.equal(await draftCount(page,book.id),0);
  assert.equal(await pendingSettings(page),false);
 });
 await test('删除回执抵达前已进入另一书修改设置，只清理删除目标',async({page,book,pause,setHook})=>{
  const other=await seed('等待回执时的新作品');
  await editSettings(page,'原要求');await onShelf(page);
  const gate=pause();
  setHook((route,path,req)=>path==='/api/studio/projects/'+book.id&&req.method()==='DELETE'&&gate.intercept(route));
  const removing=removeOnShelf(page,book.id);
  try{
   assert.equal((await gate.ready()).data.deleted,book.id);
   await openOnShelf(page,other.id).click();await waitEditor(page);
   await editSettings(page,'新要求');
   assert.equal(await draftCount(page,book.id),2);
  }finally{gate.release();await removing}
  assert.equal(await page.evaluate(()=>requestedProject),other.id);
  assert.equal(await page.locator('#modelStyleInstructions').inputValue(),'新要求');
  assert.equal(await draftCount(page,other.id),2);
  assert.equal(await draftCount(page,book.id),0);
 });
 await test('删除等待中又进入目标作品编辑，删除回执不能抹掉新输入',async({page,book,setHook})=>{
  await editSettings(page,'原要求');await onShelf(page);
  const sent=latch(),resume=latch();
  setHook(async(route,path,req)=>{
   if(path!=='/api/studio/projects/'+book.id||req.method()!=='DELETE')return false;
   sent.signal();await resume.promise;return false;
  });
  const removing=removeOnShelf(page,book.id);
  try{
   await untilReady(sent);
   await openOnShelf(page,book.id).click();await waitEditor(page);await editSettings(page,'新输入需另存');
  }finally{resume.signal();await removing}
  assert.equal((await api(null,'/api/studio/projects/hub')).projects.some(p=>p.id===book.id),false);
  assert.equal(await page.locator('#modelStyleInstructions').inputValue(),'新输入需另存');
  assert.equal(await pendingSettings(page),true);
  assert.equal(await draftCount(page,book.id),2);
 });
 for(const style of [true,false]){
  await test((style?'写作设置保存成功':'分工保存确认被打断')+'，迟到的回复不复活已删书的退出提醒',async({page,book,setHook,pause})=>{
   await editSettings(page,'删除前未确认的写作设置');
   const gate=pause(),url=style?'/api/ai/settings':'/api/studio/role-routing';
   setHook((route,path,req)=>path===url&&req.method()===(style?'PUT':'POST')&&
    gate.intercept(route,style?{}:{status:503,body:'{}'}));
   const host=await page.locator('#studioRoleRoutingHost').elementHandle();
   const received=page.waitForResponse(r=>new URL(r.url()).pathname===url&&r.request().method()===(style?'PUT':'POST'));
   await page.locator(style?'#modelSettings [type="submit"]':'#studioRoleRoutingSave').click();
   try{
    assert.equal((await gate.ready()).status,200);
    assert.equal(await draftCount(page,book.id),2);
    await onShelf(page);
    await removeOnShelf(page,book.id);
    assert.equal((await api(null,'/api/studio/projects/hub')).projects.some(p=>p.id===book.id),false);
   }finally{gate.release()}
   const response=await received;
   assert.equal(response.status(),style?200:503);await response.finished();
   await page.waitForFunction(old=>!independentWrite&&!authorRoleEditors.get(old)?.saving,host);
   assert.equal(await draftCount(page,book.id),0);
   assert.equal(await pendingSettings(page),false);
  });
 }
 // 放在最后。只处理本次独立临时书库里的合成项目，保证收到真实的最后一书回执。
 await test('删除最后一书后回执迟到，不能清空此时已打开的新书',async({page,book,pause,setHook})=>{
  const all=await api(null,'/api/studio/projects/hub');
  for(const other of all.projects){
   if(other.id!==book.id)await api(book.id,'/api/studio/projects/'+other.id,{confirm_delete:true,force_delete:true},'DELETE');
  }
  await onShelf(page);
  page.on('dialog',d=>d.accept());
  const delayed=pause();
  setHook((route,path,req)=>path==='/api/studio/projects/'+book.id&&req.method()==='DELETE'&&delayed.intercept(route));
  await page.evaluate(id=>{window.delayedPurge=document.querySelector('[data-project-purge="'+id+'"]').onclick()},book.id);
  const receipt=await delayed.ready();
  assert.equal(receipt.status,200);assert.equal(receipt.data.deleted,book.id);assert.equal(receipt.data.remaining_count,0);
  const other=await seed('新到书架的另一部作品');
  await page.evaluate(()=>authorLoadPage());
  await page.waitForFunction(id=>requestedProject===id&&backendOnline&&!pendingHydration,other.id);
  await openOnShelf(page,other.id).click();await waitEditor(page);
  const text=await page.locator('#chapterBody').inputValue();
  assert.ok(text.includes('新到书架的另一部作品'));
  delayed.release();await page.evaluate(()=>window.delayedPurge);
  assert.equal(await page.evaluate(()=>requestedProject),other.id);
  assert.equal(await page.evaluate(()=>view),'editor');
  assert.equal(await page.locator('#chapterBody').inputValue(),text);
  assert.equal((await read(other)).chapters[0].body,text);
 });

});
