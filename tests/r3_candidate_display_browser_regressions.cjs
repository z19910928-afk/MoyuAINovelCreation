'use strict';
// 在隔离书库中注入已完成任务，既不生成正文也不访问真实模型。
const assert=require('node:assert/strict');
const install=async(page,asChild=false)=>page.evaluate(async asChild=>{
 const source=candidateSource('continue',chapter());
 source.source_body_hash=await sha256(chapter().body);
 const text='灯光穿过桥洞。';
 const job={id:'example-job',ai_run_id:'example-run',task:'continue',source,status:'success',
  result:{text,safe_to_apply:true,mode:'provider',completion_state:'complete',finish_reason:'stop',
   output_validation:{eligible:true,protocol_complete:true,characters:Array.from(text).length,issues:[],
    contract:{minimum_characters:null,maximum_characters:null,counting:'characters',source:'test'}}}};
 if(asChild)job.candidate_revision={parent_run_id:'original-run'};
 const draft=receiveCandidateJob(job);
 rememberCandidateView(draft);displayCandidate(draft);
 await updateCandidateRevisionControls();
 return source;
},asChild);

require('./_workspace_cases.cjs')(async({test,latch,untilReady,select,seed,switchBook,read,saved})=>{
 // 在作者落笔前送达的是本机模拟的已完成审稿。页面、编辑器、鼠标与撤销都是实际操作。
 const deliver=async(page,task)=>{
  await page.evaluate(task=>{
   const source=candidateSource(task,chapter());
   const result=task==='chapter_analysis'?{summary:'石桥上又传来脚步。'}:{uncertainties:['核对脚印的方向']};
   const draft=receiveCandidateJob({id:task,ai_run_id:task+'-run',task,source,status:'success',result:{text:JSON.stringify(result)}});
   displayCandidate(draft);
  },task);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 };
 for(const timing of ['鼠标指向正文','鼠标按下','键盘编辑','正文未聚焦']){
  await test(timing+'时收到后台分析，光标、插字和撤销仍对应原文',async({page,book})=>{
   const body=page.locator('#chapterBody'),stage=page.locator('#studioCenterDraftStage');
   // 直接使用书库中的原文。避免浏览器把填入整篇测试稿和随后插入一个字合成一次撤销。
   const text=await body.inputValue();
   await body.focus();
   await body.evaluate(el=>el.setSelectionRange(2,2));
   await page.waitForFunction(()=>!queueLoading&&!syncInFlight&&!isDirty());
   const at=async()=>body.evaluate(el=>{
    const r=el.getBoundingClientRect(),style=getComputedStyle(el);
    return {x:r.x+parseFloat(style.paddingLeft)+36,y:r.y+parseFloat(style.paddingTop)+parseFloat(style.lineHeight)/2};
   });
   const point=await at();
   // 先在同一坐标真实落笔定位，避免依赖字宽或具体字体。
   await page.mouse.click(point.x,point.y);
   const expected=await body.evaluate(el=>el.selectionStart);
   assert.ok(expected>0&&expected<text.length);
   if(timing==='键盘编辑')await page.mouse.move(2,2);
   else if(timing==='正文未聚焦')await body.evaluate(el=>el.blur());
   else if(timing==='鼠标按下')await page.mouse.down();
   const task=timing==='鼠标指向正文'||timing==='正文未聚焦'?'semantic_review':'chapter_analysis';
   try{
    await deliver(page,task);
    assert.equal(await page.evaluate(()=>aiDraft.task),task);
    assert.deepEqual(await at(),point);
   }finally{
    if(timing==='鼠标按下')await page.mouse.up();
   }
   if(timing==='鼠标指向正文'||timing==='正文未聚焦')await page.mouse.click(point.x,point.y);
   await page.keyboard.insertText('甲');
   assert.equal(await body.inputValue(),text.slice(0,expected)+'甲'+text.slice(expected));
   assert.equal(await body.evaluate(()=>document.execCommand('undo')),true);
   assert.equal(await body.inputValue(),text);
   assert.equal(await stage.isVisible(),false);
   await page.mouse.move(2,2);
   await page.keyboard.press('Tab');
   await stage.waitFor({state:'visible',timeout:4000});
   assert.equal(await stage.getAttribute('data-stage-state'),'analysis');
   assert.equal(await body.inputValue(),text);
   await saved(page);
   assert.equal((await read(book)).chapters[0].body,text);
  });
 }
 await test('标题转入正文时不移动稿纸，离开后展开最新一份审稿',async({page})=>{
  const title=page.locator('#chapterTitle'),body=page.locator('#chapterBody');
  const stage=page.locator('#studioCenterDraftStage');
  await title.focus();
  const before=await title.boundingBox();
  await deliver(page,'chapter_analysis');
  assert.deepEqual(await title.boundingBox(),before);
  assert.equal(await stage.isVisible(),false);
  await body.focus();
  await deliver(page,'semantic_review');
  assert.equal(await stage.isVisible(),false);
  await page.mouse.move(2,2);
  await body.blur();
  await stage.waitFor({state:'visible',timeout:4000});
  assert.match(await page.locator('#aiOutput').inputValue(),/核对脚印/);
  assert.match(await page.locator('#studioCenterDraftHeading').innerText(),/故事审稿/);
 });
 await test('编辑时先后收到两份分析，切章后离开旧编辑框不会让结果串章',async({page,book})=>{
  const body=page.locator('#chapterBody');
  await body.focus();
  await deliver(page,'chapter_analysis');
  await deliver(page,'semantic_review');
  assert.equal(await page.locator('#studioCenterDraftStage').isVisible(),false);
  const original=await body.elementHandle();
  await select(page,book.second);
  await original.evaluate(el=>el.dispatchEvent(new Event('blur')));
  assert.equal(await page.evaluate(()=>activeChapter),book.second);
  assert.equal(await page.locator('#studioCenterDraftStage').isVisible(),false);
  assert.doesNotMatch(await page.locator('#aiOutput').inputValue(),/核对脚印/);
 });

 await test('码字菜单收起前切章或切书，旧分析不会恢复到新稿',async({page,book})=>{
  const next=await seed('切换后的作品');
  for(const sameBook of [true,false]){
   await page.locator('details.studio-toolbar-more > summary').click();
   const menu=await page.locator('details.studio-toolbar-more[open]').elementHandle();
   const before=await page.evaluate(()=>{
    const source=candidateSource('chapter_analysis',chapter());
    const text=JSON.stringify({summary:'只属于这一章的分析'});
    const draft=receiveCandidateJob({id:'analysis-'+activeChapter,ai_run_id:'run-'+activeChapter,
     task:'chapter_analysis',source,status:'success',result:{text}});
    displayCandidate(draft);
    return {text:document.querySelector('#aiOutput').value,hidden:document.querySelector('#studioCenterDraftStage').hidden};
   });
   assert.match(before.text,/只属于这一章的分析/);
   assert.equal(before.hidden,true);
   if(sameBook){
    await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').press('Enter');
    await page.waitForFunction(id=>activeChapter===id,book.second);
   }else await switchBook(page,next);
   await menu.evaluate(el=>{
    if(el.isConnected)throw Error('旧菜单仍在使用');
    el.open=false;
    el.dispatchEvent(new Event('toggle'));
   });
   assert.equal(await page.locator('#studioCenterDraftStage').isVisible(),false);
   assert.doesNotMatch(await page.locator('#aiOutput').inputValue(),/只属于这一章的分析/);
  }
 });

 for(const kind of ['按住','移开取消','键盘','流式增长']){
  await test('后台续写不能挪走文末工具或改变点击意图 · '+kind,async({page})=>{
   const menu=page.locator('details.studio-toolbar-more');
   const summary=menu.locator('summary');
   const stream=async text=>page.evaluate(text=>{
    const source=candidateSource('continue',chapter());
    const draft=receiveCandidateJob({id:'pending',ai_run_id:'pending-run',task:'continue',source,status:'running'});
    draft.text=text;
    displayCandidate(draft);
   },text);
   if(kind==='流式增长'){
    await stream('雨夜。');
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
   }
   await summary.scrollIntoViewIfNeeded();
   const box=await summary.boundingBox();
   if(kind==='键盘'){
    await summary.focus();
    await page.keyboard.down('Space');
   }else{
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();
   }
   if(kind==='流式增长')await stream('落雨的夜里。'.repeat(200));
   else await install(page);
   const after=await summary.boundingBox();
   if(kind==='移开取消')await page.mouse.move(12,100);
   if(kind==='键盘')await page.keyboard.up('Space');
   else await page.mouse.up();
   assert.ok(Math.abs(after.y-box.y)<2);
   if(kind!=='移开取消'){
    await page.locator('details.studio-toolbar-more[open]').waitFor();
    await page.mouse.click(12,100);
   }
   await page.waitForFunction(mode=>document.querySelector('#studioCenterDraftStage')?.dataset.stageState===mode,
    kind==='流式增长'?'streaming':'ready');
   assert.equal(await menu.evaluate(el=>el.open),false);
   assert.equal(await page.locator('#aiOutput').inputValue(),kind==='流式增长'?'落雨的夜里。'.repeat(200):'灯光穿过桥洞。');
  });
 }

 await test('同一候选重绘不打断整理点击，原稿改变后仍禁止整理',async({page})=>{
  await install(page);
  const values=await page.evaluate(async()=>{
   const button=document.querySelector('#aiRevise');
   const initial=button.disabled;
   displayCandidate(aiDraft);
   const repeated=button.disabled;
   const saved=chapter().body;
   chapter().body+='新增文字';
   await updateCandidateRevisionControls();
   const changed=button.disabled;
   chapter().body=saved;
   await updateCandidateRevisionControls();
   return [initial,repeated,changed,button.disabled];
  });
  assert.deepEqual(values,[false,false,true,false]);
 });
 await test('读取原候选时切章，迟到回执不在新章弹出原文',async({page,book,setHook})=>{
  const source=await install(page,true);
  const ready=latch(),release=latch();
  setHook(async(route,path)=>{
   if(path!=='/api/ai/runs/original-run')return false;
   ready.signal();
   await release.promise;
   await route.fulfill({json:{job:{id:'original-job',ai_run_id:'original-run',task:'continue',status:'success',source,
    result:{text:'第一章原候选。',mode:'offline',safe_to_apply:true}}}});
   return true;
  });
  await page.evaluate(()=>{window.loadingOriginal=showOriginalCandidate()});
  try{
   await untilReady(ready);
   await select(page,book.second);
   await page.waitForFunction(id=>activeChapter===id,book.second);
  }finally{release.signal()}
  await page.evaluate(()=>window.loadingOriginal);
  assert.equal(await page.locator('[data-original-candidate]').count(),0);
  await select(page,book.first);
  await page.waitForFunction(id=>activeChapter===id,book.first);
  await page.evaluate(async()=>{displayCandidate(candidateStore.get('example-run'));await showOriginalCandidate()});
  assert.equal(await page.locator('[data-original-text]').innerText(),'第一章原候选。');
 });

 await test('第九条已采纳任务有旧片段，打开时读回完整只读副本',async({page,setHook})=>{
  const source=await page.evaluate(async()=>{
   const source=candidateSource('continue',chapter());source.source_body_hash=await sha256(chapter().body);
   const draft=receiveCandidateJob({id:'example-job',ai_run_id:'example-run',task:'continue',source,status:'running'});
   draft.text='灯光';draft.last_seq=1;persistCandidates({immediate:true});
   return source;
  });
  const full={id:'example-job',ai_run_id:'example-run',chapter_id:source.chapter_id,task:'continue',source,status:'success',
   author_decision:'accepted',result:{text:'灯光穿过桥洞。',mode:'offline',safe_to_apply:true}};
  const newest=Array.from({length:8},(_,i)=>({...full,id:'another'+i,ai_run_id:'another-run'+i}));
  const compact={...full,result:{compact_omitted:true,chars:full.result.text.length}};
  let received=0;
  setHook(async(route,path)=>{
   if(path==='/api/ai/queue'){await route.fulfill({json:{jobs:[...newest,compact]}});return true}
   if(path==='/api/ai/jobs/example-job'){received++;await route.fulfill({json:full});return true}
   return false;
  });
  const before=await page.evaluate(async()=>{
   view='tasks';render();clearTimeout(queueTimer);await refreshQueue();clearTimeout(queueTimer);
   return chapter().body;
  });
  await page.locator('[data-task-open="example-run"]').click();
  await page.waitForFunction(()=>view==='editor'&&aiDraft?.ai_run_id==='example-run');
  const actual=await page.evaluate(()=>({body:chapter().body,text:aiDraft.text,complete:aiDraft.complete,
    decision:aiDraft.decision,readOnly:candidateReadOnly(aiDraft),output:document.querySelector('#aiOutput').value}));
  assert.deepEqual(actual,{body:before,text:full.result.text,complete:true,decision:'accepted',readOnly:true,output:full.result.text});
  assert.equal(received,1);
  assert.ok(await page.locator('#aiOutput').isVisible(),'完整的历史记录必须能实际看见');
 });

 for(const typing of [false,true])await test(typing?'生成回执不能把一句手改分到两份候选':
  '生成回执迟到，保留作者刚从任务页打开的同章旧稿',async({page,setHook})=>{
  const sent=latch(),release=latch();
  let fresh,old;
  setHook(async(route,path,req)=>{
   if(path!=='/api/ai/queue')return false;
   if(req.method()==='POST'){
    const {source,task}=req.postDataJSON();
    const pending={id:'newJob',ai_run_id:'newRun',task,chapter_id:source.chapter_id,source,status:'queued'};
    fresh={...pending,status:'success',result:{text:'新桥。',mode:'offline',safe_to_apply:true}};
    old={...fresh,ai_run_id:'oldRun',id:'oldJob',result:{...fresh.result,text:'老桥。'}};
    sent.signal();
    await release.promise;
    await route.fulfill({json:{job:pending}});
   }else await route.fulfill({json:{jobs:fresh?[fresh,old]:[]}});
   return true;
  });
  if(typing)await page.evaluate(async()=>{
   const source=candidateSource('continue',chapter());source.source_body_hash=await sha256(chapter().body);
   const draft=receiveCandidateJob({id:'oldJob',ai_run_id:'oldRun',task:'continue',source,status:'success',
    result:{text:'老桥。',mode:'offline',safe_to_apply:true}});
   rememberCandidateView(draft);displayCandidate(draft);authorRevealWorkbenchSection('workbenchCandidateSection');
  });
  const before=await page.evaluate(()=>{
   document.querySelector('#aiTask').value='continue';
   window.submitted=submitWritingJob();
   return chapter().body;
  });
  try{
   await untilReady(sent);
   if(typing){
    await page.evaluate(()=>scheduleQueue(0));
    await page.waitForFunction(()=>aiDraft?.ai_run_id==='oldRun'&&candidateStore.get('newRun')?.complete);
    await page.locator('#aiOutput').fill('老桥。作者新加');
   }else{
    await page.evaluate(()=>{setWorkspaceView('tasks');render();scheduleQueue(0)});
    await page.locator('[data-task-open="oldRun"]').click();
    await page.waitForFunction(()=>view==='editor'&&aiDraft?.ai_run_id==='oldRun');
   }
  }finally{release.signal()}
  await page.evaluate(async()=>{await window.submitted;await refreshQueue()});
  if(typing)await page.keyboard.insertText('的字。');
  const result=await page.evaluate(()=>({
   retained:loadCandidates().get('oldRun')?.text,
   selected:aiDraft?.ai_run_id,output:document.querySelector('#aiOutput').value,
   saved:loadCandidates().get('newRun')?.text,body:chapter().body
  }));
  const expected=typing?'老桥。作者新加的字。':'老桥。';
  assert.deepEqual(result,{selected:'oldRun',output:expected,retained:expected,saved:'新桥。',body:before});
 });

 const {openView,openWorkbenchSection}=require('./_studio_ui_helper.cjs');
 // 仅核对文本框存值无法发现被遮住的记录。按实际使用顺序进入任务、重开、刷新和切章。
 const taskRecord=async(page,book,setHook,option)=>{
  const {width,decision,tab,short=false,action='',long=false}=option;
  const failed=decision==='failed',pending=decision==='pending',history=!failed&&!pending;
  const text=(long?'长稿回看。\n'.repeat(115):'')+'新雨打在窗上。';
  await page.setViewportSize({width,height:width<700?820:880});
  const source=await page.evaluate(async short=>{
   const s=candidateSource('continue',chapter());s.source_body_hash=await sha256(chapter().body);
   if(short){
    const draft=receiveCandidateJob({id:'task-archive',ai_run_id:'task-run',task:'continue',source:s,status:'running'});
    draft.text='新雨';draft.last_seq=1;persistCandidates({immediate:true});
   }
   return s;
  },short);
  const before=(await read(book)).chapters[0].body;
  const full={id:'task-archive',chapter_id:source.chapter_id,ai_run_id:'task-run',source,task:'continue',
   status:failed?'failed':'success',author_decision:history?decision:null,result:{text,mode:'offline',safe_to_apply:!failed}};
  if(failed){full.error='模拟中断';full.result.completion_state='interrupted'}
  const jobs=short?[...Array.from({length:8},(_,i)=>({...full,id:'newer'+i,ai_run_id:'recent'+i})),
   {...full,result:{compact_omitted:true,chars:text.length}}]:[full];
  const writes=[];
  let reads=0;
  setHook(async(route,path,req)=>{
   if(path==='/api/ai/queue'){await route.fulfill({json:{jobs}});return true}
   if(path==='/api/ai/jobs/task-archive'){reads++;await route.fulfill({json:full});return true}
   if(req.method()==='POST'&&path.startsWith('/api/ai/')){
    writes.push(path);await route.fulfill({status:409,json:{error:'本机复核，不发送生成请求'}});return true;
   }
   return false;
  });
  if(tab)await openWorkbenchSection(page,tab);
  const out=page.locator('#aiOutput'),bar=page.locator('#studioCenterDraftHead');
  const enter=async()=>{
   await openView(page,'tasks');
   const button=page.locator('[data-task-open="task-run"]');
   await button.waitFor({state:'visible'});
   assert.equal(await button.innerText(),history?'查看记录':failed?'查看片段':'查看候选');
   await button.scrollIntoViewIfNeeded();
   assert.ok(await button.evaluate(el=>{
    const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    return hit===el||el.contains(hit);
   }),'任务入口被遮住');
   if(decision==='edited'){await button.focus();await button.press('Enter')}else await button.click();
   await page.waitForFunction(()=>view==='editor'&&aiDraft?.ai_run_id==='task-run');
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
   assert.equal(await out.inputValue(),text);
   assert.equal(await out.evaluate(el=>el.readOnly),!pending);
   assert.ok(await out.isVisible(),'任务已取回，但候选文字不可见');
   assert.ok(await out.evaluate(el=>{
    const b=el.getBoundingClientRect(),x=b.x+12;
    const start=Math.max(0,b.top),end=Math.min(b.bottom,innerHeight);
    return end>start&&[.2,.5,.8].some(p=>document.elementFromPoint(x,start+(end-start)*p)===el);
   }),'候选未滚入视口或被面板遮住');
   if(long)assert.ok(await out.evaluate(el=>el.getBoundingClientRect().top>=
    document.querySelector('#studioCenterDraftHead').getBoundingClientRect().bottom),'第一行被工具条遮挡');
   if(width>=1100){
    assert.ok(await page.locator('#workbenchCandidateSection').isVisible(),'右栏仍停在原先的依据或任务页签');
    assert.equal(await page.locator('[data-rail-section="workbenchCandidateSection"]').getAttribute('aria-selected'),'true');
   }
   if(history||failed){
    assert.ok(await bar.locator('[data-center-draft-copy]').isEnabled());
    assert.ok(await bar.locator('[data-center-draft-dismiss]').isVisible());
    assert.ok(!await bar.locator('[data-center-draft-adopt]').isVisible());
    assert.ok(!await bar.locator('[data-center-draft-clear]').isVisible());
    assert.ok(await page.locator('#aiAdopt').isDisabled());
    assert.ok(await page.locator('#aiClear').isDisabled());
   }
   if(history){
    assert.match(await bar.innerText(),decision==='rejected'?/已拒绝/:/已采纳/);
    assert.match(await bar.innerText(),/只读|仅供阅读/);
    assert.doesNotMatch(await bar.innerText(),/可直接修改/);
   }
  };
  await enter();
  assert.equal(reads,short?1:0);
  if(action){
   const dismiss=action==='dismiss';
   await bar.locator(dismiss?'[data-center-draft-dismiss]':'[data-center-draft-collapse]').click();
   await page.evaluate(async()=>{clearTimeout(queueTimer);await refreshQueue();clearTimeout(queueTimer)});
   assert.equal(await out.isVisible(),false,'后台刷新不应自动重开');
   await enter();
  }
  if(history){
   await page.evaluate(async()=>{clearTimeout(queueTimer);await refreshQueue();clearTimeout(queueTimer)});
   assert.ok(await out.isVisible(),'任务刷新后主动打开的历史稿应当继续可读');
   assert.equal(await out.inputValue(),text);
   if(width<700&&tab){
    await page.locator('[data-right-pane-reopen]').click();
    await page.locator('#agentChat').waitFor({state:'visible'});
    await page.locator('#agentChat [data-right-pane-collapse]:visible').first().click();
    assert.ok(await out.isVisible());
    assert.equal(await out.inputValue(),text);
   }
   await bar.locator('[data-center-draft-dismiss]').click();
   assert.equal(await out.isVisible(),false);
   await select(page,book.second);
   await page.waitForFunction(id=>activeChapter===id,book.second);
   assert.doesNotMatch(await out.inputValue(),/新雨打在窗上/);
   if(width<700)assert.equal(await page.locator('#agentChat').isVisible(),false,'切章时助手再次挡住正文');
   await select(page,book.first);
   await page.waitForFunction(id=>activeChapter===id,book.first);
   assert.equal(await out.isVisible(),false,'切回时不得自动展开已经关闭的记录');
  }
  assert.deepEqual(writes,[]);
  assert.equal((await read(book)).chapters[0].body,before);
 };
 for(const [name,option] of [
  ['已采纳的第九条旧任务，补取完整只读稿并可关闭重开',{width:1440,decision:'accepted',tab:'workbenchContextSection',short:true,action:'dismiss'}],
  ['已拒绝的长稿，任务记录页签不遮挡历史全文',{width:1100,decision:'rejected',tab:'workbenchAgentSection',long:true}],
  ['键盘回看修改后采纳的记录，不显示再次采纳',{width:1099,decision:'edited'}],
  ['手机从本章依据进入任务，助手不挡住旧记录',{width:390,decision:'accepted',tab:'workbenchContextSection'}],
  ['手机查看已拒绝的早期任务，读回全文且只读',{width:390,decision:'rejected',short:true}],
  ['待采纳候选从本章依据返回，审校栏随主动打开切换',{width:1440,decision:'pending',tab:'workbenchContextSection'}],
  ['窄屏任务记录跳到待采纳候选，文字不被助手遮住',{width:700,decision:'pending',tab:'workbenchAgentSection'}],
  ['关闭失败片段后主动重开，仅本人点击时展开',{width:1440,decision:'failed',action:'dismiss'}],
  ['手机收起候选后再进生成任务，主动重开时展开文字',{width:390,decision:'pending',action:'fold'}],
  ['收起保留片段后重开，恢复只读文字',{width:1440,decision:'failed',action:'fold'}]
 ])await test('任务回看 · '+name,({page,book,setHook})=>taskRecord(page,book,setHook,option));

 await test('目录拖动条贴着分栏边界，键盘和拖动都不遮住正文',async({page})=>{
  const handle=page.locator('[data-pane-resizer="left"]');
  const check=async()=>{
   const layout=await handle.evaluate(el=>{
    const box=el.getBoundingClientRect(),list=document.querySelector('.workbench-library').getBoundingClientRect();
    return {handle:box.left+box.width/2,edge:list.right,width:list.width};
   });
   assert.ok(Math.abs(layout.handle-layout.edge)<=1,'目录拖动条偏离边界 '+JSON.stringify(layout));
   return layout.width;
  };
  for(const width of [700,959,960,1040,1100,1180,1181,1360,1361,1440]){
   await page.setViewportSize({width,height:880});
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
   await check();
  }
  const initial=await check();
  await handle.focus();await handle.press('ArrowLeft');
  assert.ok(await check()<initial,'键盘操作没有缩小目录');
  const b=await handle.boundingBox();
  await page.mouse.move(b.x+b.width/2,b.y+100);
  await page.mouse.down();
  try{await page.mouse.move(b.x+b.width/2+40,b.y+100,{steps:4})}
  finally{await page.mouse.up()}
  assert.ok(await check()>initial,'向右拖动没有扩大目录');
 });
 // 组合事件由测试送出，普通按键、候选持久化和再次打开都走工作台。
 const beginCandidateWord=async(page,replace=false)=>{
  await install(page);
  await page.evaluate(()=>{authorRevealWorkbenchSection('workbenchCandidateSection');taskQueue.persist({immediate:true})});
  const field=page.locator('#aiOutput');
  await field.focus();
  await field.evaluate((el,replace)=>{
   el.setSelectionRange(2,replace?4:2);
   el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:replace?'穿过':''}));
   el.setRangeText('qiu',el.selectionStart,el.selectionEnd,'end');
   el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'qiu',inputType:'insertCompositionText',isComposing:true}));
  },replace);
  return field;
 };
 const candidateCopies=page=>page.evaluate(()=>[aiDraft.text,loadCandidates().get(aiDraft.ai_run_id)?.text,
  windowCandidateCopy(candidateEditKey(aiDraft))?.text??null,workspaceCloseReasons().includes('candidate')]);
 await test('候选组字时后台补画不丢字，选字后继续输入只保留确认稿',async({page,book})=>{
  const field=await beginCandidateWord(page);
  const first='灯光穿过桥洞。';
  const old=await field.elementHandle();
  await page.evaluate(()=>{flushPendingCandidates();render()});
  assert.ok(await old.evaluate(el=>el.isConnected&&el===document.activeElement));
  assert.deepEqual(await candidateCopies(page),[first,first,null,true]);
  await field.evaluate(el=>{
   el.setRangeText('秋',2,5,'end');
   el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'秋',inputType:'insertCompositionText',isComposing:true}));
   el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'秋'}));
  });
  await page.waitForFunction(el=>!el.isConnected,old);
  assert.ok(await field.evaluate(el=>el===document.activeElement&&el.selectionStart===3&&el.selectionEnd===3));
  await page.keyboard.press('c');
  const chosen='灯光秋c穿过桥洞。';
  assert.equal(await field.inputValue(),chosen);
  assert.deepEqual(await candidateCopies(page),[chosen,chosen,chosen,false]);
  await page.reload();
  await page.waitForFunction(()=>backendOnline&&view==='editor'&&aiDraft?.complete);
  assert.equal(await field.inputValue(),chosen);
  assert.equal((await read(book)).chapters[0].body,await page.evaluate(()=>chapter().body));
 });
 await test('候选取消选字恢复原选区，之后真正按退格可以删除',async({page})=>{
  const field=await beginCandidateWord(page,true);
  await field.evaluate(el=>{
   el.setRangeText('',2,5,'end');
   el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',isComposing:true}));
   el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:''}));
  });
  const first='灯光穿过桥洞。';
  assert.deepEqual(await candidateCopies(page),[first,first,null,false]);
  assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),[first,2,4]);
  for(const late of [false,true]){
   const saved=await field.evaluate((el,late)=>{
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'穿过'}));
    el.setRangeText('qiu',2,4,'end');
    el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'qiu',inputType:'insertCompositionText',isComposing:true}));
    const cancel=()=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:''}));
    if(late)cancel();
    const saved=loadCandidates().get(aiDraft.ai_run_id)?.text;
    el.setRangeText('',2,5,'end');
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:late?'insertCompositionText':'deleteCompositionText',isComposing:!late}));
    if(!late)cancel();
    return saved;
   },late);
   assert.equal(saved,first);
   await page.waitForFunction(()=>!composingCandidate(aiDraft));
   assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),[first,2,4]);
   assert.deepEqual(await candidateCopies(page),[first,first,null,false]);
  }
  await page.keyboard.press('Backspace');
  const deleted='灯光桥洞。';
  assert.deepEqual(await candidateCopies(page),[deleted,deleted,deleted,false]);
 });
 await test('候选结束通知早于最后的输入，临时拼音不写入恢复副本，未确认前不能采纳',async({page})=>{
  const field=await beginCandidateWord(page,true);
  await page.evaluate(()=>adoptAI());
  assert.equal(await page.locator('[data-candidate-review]').count(),0);
  const during=await field.evaluate(el=>{
   el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'秋'}));
   const saved=loadCandidates().get(aiDraft.ai_run_id)?.text;
   el.setRangeText('秋',2,5,'end');
   el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'秋',inputType:'insertText'}));
   return saved;
  });
  assert.equal(during,'灯光穿过桥洞。');
  await page.waitForFunction(()=>!composingCandidate(aiDraft));
  const chosen='灯光秋桥洞。';
  assert.deepEqual(await candidateCopies(page),[chosen,chosen,chosen,false]);
 });
 await test('重建候选框后，旧框的迟到输入不能覆盖刚写的手改',async({page})=>{
  await install(page);
  const field=page.locator('#aiOutput'),old=await field.elementHandle();
  await page.evaluate(()=>render());
  assert.ok(await old.evaluate(el=>!el.isConnected));
  const text='作者最终确认的河灯。';
  await field.fill(text);
  await old.evaluate(el=>{
   el.value='旧框不应写入';
   el.dispatchEvent(new Event('input',{bubbles:true}));
   el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'旧'}));
  });
  assert.equal(await field.inputValue(),text);
  assert.deepEqual(await candidateCopies(page),[text,text,text,false]);
 });

 // 查看指定任务时，章后记忆和审稿都不能借用列表排在第一的另一份结果。
 for(const task of ['chapter_analysis','semantic_review']){
  const analysis=task==='chapter_analysis',label=analysis?'章后记忆':'故事审稿';
  const key=analysis?'analysis':'story_review',routePath=analysis?'/api/chapter-analysis':'/api/story-reviews';
  const reply=rows=>analysis?{analyses:rows}:{reviews:rows};
  async function fixture(page){
   const current=await page.evaluate(async task=>{
    const source=candidateSource(task,chapter());source.source_body_hash=await sha256(chapter().body);return source;
   },task);
   function make(id,metal,stale){
    const text='林岚把'+metal+'罗盘交给守灯人。';
    const source=stale?{...current,source_revision_id:'earlier',source_body_hash:'old',range:{start:0,end:text.length,quote:text}}:current;
    const report={id,run_id:id+'-run',chapter_id:source.chapter_id,source_revision_id:source.source_revision_id,chapter_hash:source.source_body_hash,stale,
     ...(analysis?{summary:{text},candidates:[{name:'交出罗盘',source_quote:text}]}:
      {findings:[{title:'罗盘',message:text,evidence:[{source_quote:text}],repair_targets:stale?[]:[{evidence_index:0}]}]})};
    const job={id,source,task,status:'success',ai_run_id:report.run_id,chapter_id:source.chapter_id,result:{text,[key]:report}};
    return {report,job,text};
   }
   return {old:make('old','红铜',true),latest:make('latest','白玉',false)};
  }
  async function enter(page){
   await page.evaluate(async()=>{setWorkspaceView('tasks');render();clearTimeout(queueTimer);await refreshQueue();clearTimeout(queueTimer)});
   await page.locator('[data-task-open="old-run"]').click();
  }
  async function check(page,item){
   const modal=page.locator('[data-author-chapter-report="'+(analysis?'analysis':'review')+'"]');
   await modal.waitFor();
   assert.equal(await modal.getAttribute(analysis?'data-analysis-id':'data-review-id'),item.report.id);
   assert.equal(await modal.locator('h3').innerText(),analysis?'章后记忆确认':'本章审稿');
   assert.match(await modal.locator('.modal-help').first().innerText(),/第一章 石桥/);
   assert.equal(await modal.locator('blockquote').innerText(),item.text);
   assert.equal(await modal.locator(analysis?'[data-confirm-analysis]':'[data-review-repair]').isDisabled(),item.report.stale);
   await modal.locator('[data-close]').click();
  }
  for(const compact of [false,true]){
   await test(label+' · '+(compact?'补取已拒绝旧任务':'任务列表和右侧候选')+'只打开所选原报告',async({page,book,setHook})=>{
    const before=await read(book),{old,latest}=await fixture(page);
    let details=0;
    const full={...old.job,author_decision:compact?'rejected':'pending'};
    const jobs=[latest.job,compact?{...full,result:{compact_omitted:true}}:full];
    setHook(async(route,path)=>{
     if(path==='/api/ai/queue')await route.fulfill({json:{jobs}});
     else if(path==='/api/ai/jobs/old'){details++;await route.fulfill({json:full})}
     else if(path===routePath)await route.fulfill({json:reply([latest.report,old.report])});
     else return false;
     return true;
    });
    await enter(page);await check(page,old);
    assert.equal(details,compact?1:0);
    assert.equal(await page.evaluate(()=>aiDraft.ai_run_id),old.report.run_id);
    if(!compact){await page.locator('#aiAdopt').click();await check(page,old)}
    // 单独进入本章时，继续使用后端给出的首条。
    await page.evaluate(k=>actions[k](),analysis?'chapterAnalysis':'reviewChapter');
    await check(page,latest);
    const after=await read(book);assert.deepEqual(after.chapters,before.chapters);assert.equal(after.version,before.version);
   });
  }
  await test(label+' · 原报告已移除时只读原任务，缺少编号时也不误认另一份报告',async({page,book,setHook})=>{
   const before=await read(book),{old,latest}=await fixture(page);
   setHook(async(route,path)=>{
    if(path==='/api/ai/queue')await route.fulfill({json:{jobs:[latest.job,old.job]}});
    else if(path===routePath)await route.fulfill({json:reply([latest.report])});
    else return false;
    return true;
   });
   await enter(page);
   const modal=page.locator('[data-author-chapter-report="snapshot"]');
   for(let i=0;i<2;i++){
    if(i)await page.evaluate(k=>actions[k]({taskResult:{...aiDraft,analysis:null,story_review:null}}),analysis?'chapterAnalysis':'reviewChapter');
    await modal.waitFor();
    assert.equal(await modal.locator('textarea[readonly]').inputValue(),old.text);
    assert.match(await modal.innerText(),/仅供阅读/);
    assert.equal(await modal.locator('button').count(),1);
    await modal.locator('[data-close]').click();
   }
   assert.equal((await read(book)).version,before.version);
  });
 }

 // 工作间应找回这次严格审稿，不能把卡片上的签收按钮连到本章第一份报告。
 async function deskReview({page,book,setHook},mode){
  await page.locator('#chapterBody').fill('白玉罗盘留在北岸，红铜罗盘随船离开。'.repeat(6));
  assert.ok(await page.evaluate(()=>syncBackend()));await saved(page);
  const before=await read(book),sent=[],requests=[];
  const waiting=latch(),release=latch(),responded=latch();
  let job,rows;
  setHook(async(route,path,req)=>{
   if(path==='/api/ai/queue'&&req.method()==='POST'){
    const {source,task}=req.postDataJSON();
    sent.push(task);
    const report=(id,message)=>({id,run_id:id+'-run',project_id:book.id,branch_id:source.branch_id,
     chapter_id:source.chapter_id,source_revision_id:source.source_revision_id,chapter_hash:source.source_body_hash,
     findings:[{id:id+'-issue',title:message,message,evidence:[{source_quote:message}],repair_targets:[{evidence_index:0}]}]});
    const old=report('desk-old','红铜罗盘'),other=report('desk-other','白玉罗盘');
    const result={text:'红铜罗盘的原审稿',structured:{findings:old.findings},story_review:old};
    job={id:'desk-critic',task,source,status:'success',ai_run_id:old.run_id,chapter_id:source.chapter_id,result};
    rows=[other,old];
    if(mode==='共用编号')job.ai_run_id='rerun-old';
    if(mode==='报告已移除')rows=[other];
    if(mode==='只读任务')job.restored_read_only=true;
    if(mode==='编号全缺'){delete result.story_review;delete job.ai_run_id}
    if(mode==='仅有运行号')delete result.story_review;
    if(mode==='原稿已变')rows[1]={...old,stale:true};
    if(mode==='报告来源不符')rows[1]={...old,source_revision_id:'unknown'};
    await route.fulfill({json:{job}});return true;
   }
   if(path==='/api/ai/jobs/desk-critic'){await route.fulfill({json:job});return true}
   if(path==='/api/story-reviews'){
    requests.push(new URL(req.url()).searchParams.get('chapter_id'));
    if(mode==='切章'){waiting.signal();await release.promise}
    if(mode==='读取失败')await route.fulfill({status:503,json:{error:'暂时无法读取报告'}});
    else await route.fulfill({json:{reviews:rows}});
    responded.signal();return true;
   }
   return false;
  });
  await page.locator('#topModulesBtn').click();
  await page.locator('#topModulesMenu [data-top-view="assistant"]').click();
  const desk=page.locator('#studioMultiAgentDesk');
  await desk.locator('.studio-ma-card [data-ma-run="critic"]').click();
  const open=desk.locator('[data-ma-open-review]');
  await open.waitFor();
  assert.match(await desk.locator('[data-ma-memo="critic"]').inputValue(),/红铜罗盘/);
  await open.click();
  assert.deepEqual(sent,['semantic_review']);
  if(mode==='切章'){
   try{await untilReady(waiting);await select(page,book.second)}
   finally{release.signal()}
   await untilReady(responded);
   await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
   assert.equal(await page.evaluate(()=>activeChapter),book.second);
   assert.equal(await page.locator('[data-author-chapter-report]').count(),0);
  }else if(mode==='读取失败'){
   await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('审稿读取失败'));
   assert.equal(await page.locator('[data-author-chapter-report]').count(),0);
  }else{
   const modal=page.locator('[data-author-chapter-report]');
   await modal.waitFor();
   if(['报告已移除','只读任务','编号全缺','报告来源不符'].includes(mode)){
    assert.equal(await modal.getAttribute('data-author-chapter-report'),'snapshot');
    assert.equal(await modal.locator('textarea[readonly]').inputValue(),'红铜罗盘的原审稿');
    assert.equal(await modal.locator('button').count(),1);
   }else{
    assert.equal(await modal.getAttribute('data-review-id'),'desk-old');
    assert.equal(await modal.locator('blockquote').innerText(),'红铜罗盘');
    assert.equal(await modal.locator('[data-review-repair]').isDisabled(),mode==='原稿已变');
   }
  }
  assert.deepEqual(requests,[book.first]);
  const after=await read(book);
  assert.equal(after.version,before.version);assert.deepEqual(after.chapters,before.chapters);
 }
 for(const mode of ['共用编号','仅有运行号','原稿已变','只读任务','报告已移除','报告来源不符','编号全缺','读取失败','切章']){
  await test('工作间签收审稿 · '+mode,ctx=>deskReview(ctx,mode));
 }

 // 同一本书可能需要先处理几份审稿。工作间里的旧意见和列表顺序都不能替代归档回执。
 async function deskFinishReview({page,book,setHook},mode){
  const other=mode==='切书'?await seed('同名章节的另一本书'):null;
  await page.locator('#chapterBody').fill('守桥人把罗盘交给了渡船上的乘客。'.repeat(6));
  assert.ok(await page.evaluate(()=>{
   Object.assign(chapter(),{chapter_goal:'过河',scene_plan:'等船',pov:'守桥人',recap:'交出罗盘',next_brief:'过河'});
   save();return syncBackend();
  }));
  await saved(page);
  const before=await read(book);
  const source=await page.evaluate(()=>({project_id:requestedProject,branch_id:state.branch_id||'main',chapter_id:activeChapter,
   source_revision_id:chapter().revision_id}));
  const report=(id,message)=>({...source,id,findings:[{id:id+'-issue',title:message,message}]});
  const reports=[report('other','没有拦截归档的另一份'),report('b','白玉罗盘'),report('a','红铜罗盘')];
  const issue=id=>({chapter_id:book.first,review_id:id,issue_ids:[id+'-issue'],code:'semantic_review_pending'});
  const issues=mode==='多份'?[issue('a'),issue('b'),issue('b')]:[issue('a')];
  if(mode==='缺少报告编号')delete issues[0].review_id;
  if(mode==='报告已删除')reports.pop();
  const switchBeforeReply=['切书','切章','改正文'].includes(mode),release=latch(),ready=latch(),submitted=latch();
  const stages=[];let reads=0;
  setHook(async(route,path,req)=>{
   if(path==='/api/chapters/'+book.first+'/commit'&&req.method()==='POST'){
    const {stage}=req.postDataJSON();stages.push(stage);
    const review=mode==='无关失败'?{blocking:[{message:'请核对章节资料'}]}:{semantic_review_gate:issues};
    await route.fulfill({status:409,json:{stage,chapter_id:book.first,revision_id:source.source_revision_id,
     status:'blocked',review,error:'归档检查未通过'}});
    submitted.signal();return true;
   }
   if(path==='/api/story-reviews'){
    reads++;ready.signal();
    if(switchBeforeReply)await release.promise;
    await route.fulfill({json:{reviews:reports}});return true;
   }
   return false;
  });
  if(mode!=='单份')await page.evaluate(()=>{
   authorMultiAgentSessionFor(activeChapter).roles.critic={state:'done',memo:'工作间另一份旧意见',hasNativeReview:true,issuesCount:1};
  });
  await page.locator('#topModulesBtn').click();
  await page.locator('#topModulesMenu [data-top-view="assistant"]').click();
  await page.locator('#studioMultiAgentDesk '+(switchBeforeReply?'[data-ma-finish]':'[data-ma-finish-stay]')).click();
  try{
   await untilReady(submitted);
   if(switchBeforeReply){
    await untilReady(ready);
    if(mode==='切书')await switchBook(page,other);
    if(mode==='切章')await select(page,book.second);
    if(mode==='改正文')await page.locator('#chapterBody').fill('作者正在改动的另一稿。');
   }
  }finally{release.signal()}
  await page.waitForFunction(()=>!authorFinishing&&!independentWrite);
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  assert.deepEqual(stages,['prewrite']);
  assert.equal(reads,mode==='无关失败'?0:1);
  const modal=page.locator('[data-author-chapter-report]');
  const choices=page.locator('[data-blocked-review]');
  if(mode==='多份'){
   assert.equal(await choices.count(),2);
   assert.equal(await modal.count(),0);
   await choices.filter({hasText:'白玉罗盘'}).click();
  }
  if(['单份','多份'].includes(mode)){
   assert.equal(await modal.getAttribute('data-review-id'),mode==='单份'?'a':'b');
   assert.equal(await page.evaluate(()=>view),'assistant');
  }else{
   assert.equal(await modal.count(),0);
   assert.equal(await choices.count(),0);
  }
  if(mode==='切书')assert.equal(await page.evaluate(()=>requestedProject),other.id);
  if(mode==='切章')assert.equal(await page.evaluate(()=>activeChapter),book.second);
  if(mode==='改正文')assert.equal(await page.locator('#chapterBody').inputValue(),'作者正在改动的另一稿。');
  else assert.deepEqual((await read(book)).chapters,before.chapters);
 }
 for(const mode of ['单份','多份','缺少报告编号','报告已删除','无关失败','改正文','切章','切书']){
  await test('工作间归档指向待处理审稿 · '+mode,ctx=>deskFinishReview(ctx,mode));
 }

});
