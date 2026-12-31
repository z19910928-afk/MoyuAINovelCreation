'use strict';
// 整理候选可能产生用量。只在本机拦截模型接口，逐次收集请求并控制读回时机。
const assert=require('node:assert/strict');
const {openWorkbenchSection}=require('./_studio_ui_helper.cjs');
const setup=async page=>page.evaluate(async()=>{
 const source=candidateSource('continue',chapter());
 source.source_body_hash=await sha256(chapter().body);
 const text='桥下有一盏灯。';
 const job={id:'sourceJob',ai_run_id:'sourceRun',task:'continue',source,status:'success',
  result:{text,safe_to_apply:true,mode:'provider',completion_state:'complete',finish_reason:'stop',
   output_validation:{eligible:true,protocol_complete:true,characters:Array.from(text).length,issues:[],
    contract:{minimum_characters:null,maximum_characters:null,counting:'characters',source:'test'}}}};
 const parent=receiveCandidateJob(job);
 rememberCandidateView(parent);displayCandidate(parent);
 await updateCandidateRevisionControls();
 return {job,body:chapter().body,child:{...job,id:'childJob',ai_run_id:'childRun',
  candidate_revision:{parent_run_id:job.ai_run_id},result:{...job.result,text:'桥灯初明。'}}};
});
const dialog='[data-revise-dialog]';
const cancel=dialog+' [data-close]';
const confirm=dialog+' [data-revise-submit]';
const runPath='/api/ai/runs/sourceRun';
const submit=async page=>{
 await page.locator(confirm).click();
 await page.waitForFunction(()=>revisionInFlight.size>0);
};
const settled=page=>page.waitForFunction(()=>revisionInFlight.size===0&&revisionOpening.size===0&&!independentWrite);
require('./_workspace_cases.cjs')(async({test,latch,untilReady,select,seed,switchBook,read,saved,chatReady,api,refreshPosition})=>{
 await test('核对阶段点取消，不发送整理请求，保留修改要求供下次确认',async({page,setHook})=>{
  const {job,body,child}=await setup(page);
  const waiting=latch(),resume=latch(),sent=[];
  setHook(async(route,path,req)=>{
   if(path===runPath){
    waiting.signal();
    await resume.promise;
    await route.fulfill({json:{job}});
   }else if(path===runPath+'/revise'){
    sent.push(req.postDataJSON());
    await route.fulfill({json:{job:child}});
   }else return false;
   return true;
  });
  await page.evaluate(()=>reviseAI());
  await page.locator('#candidateRevisionNotes').fill('\n请保留桥灯 <旧桥> & 渔火');
  try{
   await submit(page);
   await untilReady(waiting);
   await page.locator(cancel).click();
  }finally{resume.signal()}
  await settled(page);
  assert.equal(sent.length,0);
  assert.deepEqual(await page.evaluate(()=>[chapter().body,aiDraft.ai_run_id,aiDraft.revision_request.status]),
   [body,'sourceRun','prepared']);
  await page.evaluate(()=>reviseAI());
  assert.equal(await page.locator('#candidateRevisionNotes').inputValue(),'\n请保留桥灯 <旧桥> & 渔火');
  await page.locator(confirm).click();
  await settled(page);
  assert.equal(sent.length,1);
  assert.equal(sent[0].notes,'\n请保留桥灯 <旧桥> & 渔火');
  assert.deepEqual(await page.evaluate(()=>[chapter().body,aiDraft.ai_run_id]),[body,'childRun']);
 });

 await test('整理已排队但尚未发出时取消，后续保存完成也不会发送',async({page,setHook})=>{
  const {job,body,child}=await setup(page);
  let posts=0;
  setHook(async(route,path)=>{
   if(path===runPath)await route.fulfill({json:{job}});
   else if(path===runPath+'/revise'){++posts;await route.fulfill({json:{job:child}})}
   else return false;
   return true;
  });
  await page.evaluate(async()=>{
   await reviseAI();
   operationChain=window.previousWrite=new Promise(resolve=>{window.releaseWrite=resolve});
  });
  try{
   await submit(page);
   await page.waitForFunction(()=>operationChain!==window.previousWrite);
   await page.locator(cancel).click();
  }finally{await page.evaluate(()=>window.releaseWrite())}
  await settled(page);
  assert.equal(posts,0);
  assert.deepEqual(await page.evaluate(()=>[chapter().body,aiDraft.revision_request.status]),[body,'prepared']);
 });

 await test('等待上次整理记录时切章，不在新章显示旧结果',async({page,book,setHook})=>{
  const {job,child}=await setup(page);
  const wait=latch(),release=latch();
  setHook(async(route,path)=>{
   if(path!==runPath)return false;
   wait.signal();await release.promise;
   await route.fulfill({json:{job,candidate_revision_child:child}});
   return true;
  });
  await page.evaluate(()=>{
   aiDraft.revision_request={status:'awaiting_result'};
   window.opening=reviseAI();
  });
  try{
   await untilReady(wait);
   await select(page,book.second);
   await page.waitForFunction(id=>activeChapter===id,book.second);
  }finally{release.signal()}
  await page.evaluate(()=>window.opening);
  assert.deepEqual(await page.evaluate(()=>[activeChapter,aiDraft?.ai_run_id||'',candidateStore.has('childRun')]),[book.second,'',true]);
  await select(page,book.first);
  await page.waitForFunction(id=>activeChapter===id,book.first);
  assert.equal(await page.evaluate(()=>aiDraft?.ai_run_id),'sourceRun');
 });

 await test('已经发送后关闭并换候选，回执保存到原任务，不能改选当前稿件或重复发送',async({page,setHook})=>{
  const {job,child,body}=await setup(page);
  const wait=latch(),release=latch(),requests=[];
  setHook(async(route,path,req)=>{
   if(path===runPath)await route.fulfill({json:{job}});
   else if(path===runPath+'/revise'){
    requests.push(req.postDataJSON());
    wait.signal();await release.promise;
    await route.fulfill({json:{job:child}});
   }else return false;
   return true;
  });
  await page.evaluate(()=>reviseAI());
  let closeLabel,notice;
  try{
   await submit(page);
   await untilReady(wait);
   closeLabel=await page.locator(cancel).innerText();
   notice=await page.locator(dialog).innerText();
   await page.locator(cancel).click();
   await page.evaluate(job=>{
    const other=receiveCandidateJob({...job,id:'anotherJob',ai_run_id:'anotherRun'});
    rememberCandidateView(other);displayCandidate(other);
   },job);
  }finally{release.signal()}
  await settled(page);
  assert.deepEqual(await page.evaluate(()=>[chapter().body,aiDraft.ai_run_id,candidateRevisionChild(candidateStore.get('sourceRun'))?.ai_run_id]),
   [body,'anotherRun','childRun']);
  assert.equal(closeLabel,'关闭');
  assert.match(notice,/已发送/);
  await page.evaluate(async()=>{
   const parent=candidateStore.get('sourceRun');
   rememberCandidateView(parent);displayCandidate(parent);
   await reviseAI();
  });
  assert.equal(requests.length,1);
  assert.equal(await page.evaluate(()=>aiDraft.ai_run_id),'childRun');
 });

 await test('未收到回执，手动核对期间关闭后不重开弹窗，下次核对沿用原编号',async({page,setHook})=>{
  const {job,body,child}=await setup(page);
  const wait=latch(),release=latch(),requests=[];
  let second=false;
  setHook(async(route,path,req)=>{
   if(path===runPath){
    if(requests.length&&!second){second=true;wait.signal();await release.promise}
    await route.fulfill({json:{job}});
   }else if(path===runPath+'/revise'){
    requests.push(req.postDataJSON());
    if(requests.length===1)await route.fulfill({status:503,json:{error:'未收到回执'}});
    else await route.fulfill({json:{job:child}});
   }else return false;
   return true;
  });
  await page.evaluate(()=>reviseAI());
  await page.locator(confirm).click();
  await page.waitForFunction(()=>document.querySelector('[data-revise-submit]')?.textContent==='核对并恢复整理任务'&&!revisionInFlight.size);
  await page.locator(dialog+' form').evaluate(form=>{
   const handle=form.onsubmit;
   form.onsubmit=event=>{window.manualCheck=handle.call(form,event)};
  });
  try{
   await page.locator(confirm).click();
   await untilReady(wait);
   await page.locator(cancel).click();
  }finally{release.signal()}
  await page.evaluate(()=>window.manualCheck);
  assert.equal(await page.locator(dialog).count(),0);
  assert.equal(requests.length,1);
  assert.equal(await page.evaluate(()=>aiDraft.revision_request.status),'awaiting_result');
  await page.evaluate(()=>reviseAI());
  assert.match(await page.locator(confirm).innerText(),/重发同一请求/);
  await page.locator(confirm).click();
  await settled(page);
  assert.equal(requests.length,2);
  assert.deepEqual(requests[0],requests[1]);
  assert.deepEqual(await page.evaluate(()=>[chapter().body,aiDraft.ai_run_id]),[body,'childRun']);
 });

 // 审校返修与普通写作是不同请求。保留真实页面、评审和保存，只在提交生成时拦截。
 const rewritePath='/api/studio/editorial-rewrite',queuePath='/api/ai/queue';
 const rewrite='#studioCandidateAuditHost [data-editorial-rewrite]';
 const note='#studioCandidateAuditHost [data-editorial-author-note]';
 const comment='保留脚印，调整钟声出现的位置。';
 const capture=(setHook,respond)=>{
  const posts=[];
  setHook(async(route,path,req)=>{
   if(req.method()!=='POST'||(![rewritePath,queuePath].includes(path)&&!path.endsWith('/retry')))return false;
   posts.push({path,payload:req.postDataJSON()});
   await respond(route,posts.length);
   return true;
  });
  return posts;
 };
 const inspect=async page=>{
  const passage='老桥下的石阶露出水面。昨夜留下的脚印突然在桥边消失，远处传来钟声。';
  const prefix='🌉'+passage,body=prefix+passage+'他停下脚步。';
  if(await page.locator('#chapterBody').inputValue()!==body)await page.locator('#chapterBody').fill(body);
  await saved(page);
  await chatReady(page);
  await openWorkbenchSection(page,'workbenchCandidateSection');
  await page.locator('#chapterBody').evaluate((el,[start,end])=>{
   el.focus();el.setSelectionRange(start,end);
  },[prefix.length,prefix.length+passage.length]);
  await page.locator('[data-editorial-audit-current]:visible').first().click();
  await page.waitForFunction(()=>authorManuscriptAuditTarget?._editorialAudit?.source==='server');
  if(!await page.locator(note).isVisible())await page.locator('#studioCandidateAuditHost [data-editorial-details] > summary').click();
  await page.locator(note).fill(comment);
  return {body,passage,start:Array.from(prefix).length};
 };
 const failedCard=async page=>{
  await page.waitForFunction(()=>!authorEditorialRewriting);
  const chat=page.locator('[data-right-pane-tab="chat"]:visible').first();
  if(await chat.count())await chat.click();
  const toggle=page.locator('[data-activity-strip-toggle]');
  await toggle.waitFor();
  if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
  const card=page.locator('[data-studio-activity="studio-prose-live"]:visible');
  await card.waitFor();
  assert.equal(await card.getByText(/重新生成/).count(),0);
  return card;
 };
 await test('打回重修被拒绝只回本章审校，手动再送仍返修原选区和原批注',async({page,book,setHook})=>{
  const posts=capture(setHook,route=>route.fulfill({status:400,json:{error:'模拟拒绝返修'}}));
  const {body,passage,start}=await inspect(page);
  await page.locator(rewrite).click();
  const card=await failedCard(page);
  assert.equal(posts.length,1);
  const first=posts[0].payload;
  assert.equal(posts[0].path,rewritePath);
  assert.equal(first.task,'polish');
  assert.equal(first.source.mode,'replace');
  assert.equal(first.source.chapter_id,book.first);
  assert.deepEqual(first.source.range,{start,end:start+Array.from(passage).length,quote:passage});
  assert.equal(first.rejected_text,passage);
  assert.ok(first.notes);assert.equal(first.author_note,comment);
  await card.getByRole('button',{name:'返回本章审校'}).click();
  await page.locator(rewrite).waitFor();
  assert.equal(await page.locator(note).inputValue(),comment);
  assert.equal(posts.length,1);
  await page.locator(rewrite).click();
  await page.waitForFunction(()=>!authorEditorialRewriting);
  assert.equal(posts.length,2);assert.deepEqual(posts[1],posts[0]);
  assert.equal((await read(book)).chapters[0].body,body);
  assert.equal(await page.locator('#chapterBody').inputValue(),body);
 });
 await test('返修响应丢失后刷新再送仍提示重复计费，取消不另发请求',async({page,book,setHook})=>{
  const posts=capture(setHook,route=>route.fulfill({status:503,json:{error:'未收到执行结果'}}));
  const {body}=await inspect(page);
  await page.locator(rewrite).click();
  await page.waitForFunction(()=>!authorEditorialRewriting);
  assert.equal(await page.evaluate(()=>authorReadChapterNote()),comment);
  await refreshPosition(page);
  await inspect(page);
  let warning='';
  page.once('dialog',async dialog=>{warning=dialog.message();await dialog.dismiss()});
  await page.locator(rewrite).click();
  assert.match(warning,/重复计费/);
  assert.equal(await page.locator(note).inputValue(),comment);
  assert.deepEqual(posts.map(r=>r.path),[rewritePath]);
  assert.equal((await read(book)).chapters[0].body,body);
 });
 for(const change of ['改稿','切章','切书']){
  await test('返修尚未发出时'+change+'，原操作失效且不生成',async({page,book,setHook})=>{
   const posts=capture(setHook,route=>route.fulfill({status:400,json:{error:'不能提交旧稿'}}));
   const {body}=await inspect(page);
   const other=change==='切书'?await seed('切换后的作品'):null;
   await page.evaluate(()=>{operationChain=window.previousWrite=new Promise(resolve=>{window.releaseWrite=resolve})});
   try{
    await page.locator(rewrite).click();
    await page.waitForFunction(()=>authorEditorialRewriting&&operationChain!==window.previousWrite);
    if(change==='改稿')await page.locator('#chapterBody').fill('新稿。'+body);
    if(change==='切章')await select(page,book.second);
    if(other)await switchBook(page,other);
   }finally{await page.evaluate(()=>window.releaseWrite())}
   await page.evaluate(()=>operationChain);
   await page.waitForFunction(()=>!authorEditorialRewriting);
   await saved(page);
   assert.deepEqual(posts,[]);
   assert.equal((await read(book)).chapters[0].body,change==='改稿'?'新稿。'+body:body);
   assert.equal(await page.evaluate(()=>activeChapter),other?.first||(change==='切章'?book.second:book.first));
  });
 }

 await test('普通续写仍以追加模式提交，返修没有替换正常写作入口',async({page,book,setHook})=>{
  const posts=capture(setHook,route=>route.fulfill({status:400,json:{error:'本机拦截正常续写'}}));
  await page.locator('#aiTask').selectOption('continue');
  await page.locator('#aiGenerate').click();
  await page.waitForFunction(()=>!aiBusy);
  assert.equal(posts.length,1);
  assert.equal(posts[0].path,queuePath);
  assert.equal(posts[0].payload.task,'continue');
  assert.equal(posts[0].payload.source.mode,'append');
  assert.equal(posts[0].payload.source.chapter_id,book.first);
 });
 for(const status of ['unknown','canceled']){
  await test(status==='unknown'?'结果不明的任务回显只供核对，不提供重发':'已取消且未发出的任务可在核对后按原编号重试',async({page,book,setHook})=>{
   const job=await page.evaluate(async status=>{
    const source=candidateSource('polish',chapter());
    source.source_body_hash=await sha256(chapter().body);
    return {task:'polish',chapter_id:chapter().id,source,status,id:'returnedJob',ai_run_id:'returnedRun',
     result:{text:'保留片段',billing_state:status==='unknown'?'unknown':'not_dispatched'}};
   },status);
   const posts=[];
   setHook(async(route,path,req)=>{
    if(req.method()==='GET'&&path===queuePath){
     await route.fulfill({json:{jobs:[job]}});
    }else if(req.method()==='POST'&&([rewritePath,queuePath].includes(path)||path.endsWith('/retry'))){
     posts.push({path,payload:req.postDataJSON()});
     await route.fulfill({json:{id:'newJob',ai_run_id:'newRun',status:'queued'}});
    }else return false;
    return true;
   });
   await page.evaluate(async job=>{
    const draft=receiveCandidateJob(job);
    rememberCandidateView(draft);displayCandidate(draft);
    await refreshQueue();
   },job);
   if(status==='unknown'){
    const card=await failedCard(page);
    await card.getByRole('button',{name:'核对生成任务'}).click();
   }else{
    await openWorkbenchSection(page,'workbenchCandidateSection');
    assert.equal(await page.locator('[data-theater-retry]').count(),0);
    await page.locator('[data-theater-tasks]').click();
   }
   await page.locator('[data-task-open="returnedRun"]').waitFor();
   assert.deepEqual(posts,[]);
   const retry=page.locator('[data-task-retry="returnedJob"]');
   if(status==='unknown'){
    assert.equal(await retry.count(),0);
   }else{
    await retry.click();
    await page.waitForFunction(()=>!retriesInFlight.size&&!independentWrite);
    assert.deepEqual(posts,[{path:'/api/ai/jobs/returnedJob/retry',payload:{mode:'original'}}]);
   }
   assert.equal((await read(book)).chapters[0].body,job.source.range.quote);
  });
 }

 await test('本机服务已保存返修但页面没有收到回执，仅核对已保存任务',async({page,book,setHook})=>{
  const {body}=await inspect(page);
  const posts=[];
  let job;
  setHook(async(route,path,req)=>{
   if(req.method()!=='POST'||(![rewritePath,queuePath].includes(path)&&!path.endsWith('/retry')))return false;
   posts.push(path);
   if(path===rewritePath&&posts.length===1){
    const response=await route.fetch();
    const data=await response.json();
    if(response.status()===202)job=data.job;
   }
   await route.abort('failed');
   return true;
  });
  await page.locator(rewrite).click();
  const card=await failedCard(page);
  assert.ok(job?.id&&job?.ai_run_id);
  await card.getByRole('button',{name:'核对生成任务'}).click();
  await page.locator('#taskList').waitFor();
  await page.waitForFunction(id=>queueJobs.some(job=>job.id===id),job.id);
  assert.deepEqual(posts,[rewritePath]);
  const jobs=await api(book.id,'/api/ai/queue');
  assert.deepEqual(jobs.jobs.filter(j=>j.task==='polish').map(j=>j.id),[job.id]);
  assert.equal((await read(book)).chapters[0].body,body);
 });

 await test('候选退回被拒时保留原候选，迟到的自动返修也不补发',async({page,book,setHook})=>{
  const posts=capture(setHook,route=>route.fulfill({status:400,json:{error:'模拟拒绝返修'}}));
  const {job,body}=await setup(page);
  await chatReady(page);
  await openWorkbenchSection(page,'workbenchCandidateSection');
  await page.locator(rewrite).click();
  const card=await failedCard(page);
  assert.equal(posts.length,1);
  assert.equal(posts[0].payload.parent_run_id,job.ai_run_id);
  assert.equal(posts[0].payload.rejected_text,job.result.text);
  await card.getByRole('button',{name:'返回本章审校'}).click();
  await page.locator(rewrite).waitFor();
  assert.equal(await page.locator('#aiOutput').inputValue(),job.result.text);
  await page.evaluate(()=>authorExecuteEditorialRewrite(aiDraft,{isAutoLoop:true,notes:'先前排定的自动返修'}));
  assert.equal(posts.length,1);
  assert.equal((await read(book)).chapters[0].body,body);
 });
 await test('返修等待提交时手改候选，旧请求失效，新候选文字保留',async({page,setHook})=>{
  const posts=capture(setHook,route=>route.fulfill({status:400,json:{error:'不能提交旧稿'}}));
  await setup(page);
  await openWorkbenchSection(page,'workbenchCandidateSection');
  await page.evaluate(()=>{operationChain=window.previousWrite=new Promise(resolve=>{window.releaseWrite=resolve})});
  const revised='把桥下的灯改成渔火。';
  try{
   await page.locator(rewrite).click();
   await page.waitForFunction(()=>authorEditorialRewriting&&operationChain!==window.previousWrite);
   await page.locator('#aiOutput').fill(revised);
  }finally{await page.evaluate(()=>window.releaseWrite())}
  await page.waitForFunction(()=>!authorEditorialRewriting);
  assert.deepEqual(posts,[]);
  assert.equal(await page.locator('#aiOutput').inputValue(),revised);
 });

});
