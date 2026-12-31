'use strict';
// Isolated real Chromium. No external requests, real user data or model.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright');
const source=require('./_frontend_sources.cjs').workspaceSource();
const app=fs.readFileSync(path.join(__dirname,'../frontend/app.js'),'utf8');
const queue=fs.readFileSync(path.join(__dirname,'../frontend/ai-queue.js'),'utf8');
function block(start,end,code=source){
 const a=code.indexOf(start),b=code.indexOf(end,a);
 assert.ok(a>=0&&b>a,start);
 return code.slice(a,b);
}
const requests=fs.readFileSync(path.join(__dirname,'../frontend/workspace/requests.js'),'utf8');
const fixture=`
 let requestedProject='book',state={chapters:[
  {id:'a',title:'甲',body:'🌙陈明说：“我会等你。”\\n李青说：“我会等你。”',status:'草稿',revision_id:'rev1'},
  {id:'b',title:'乙',body:'',status:'草稿',revision_id:'rev2'}
 ]},candidateStore=new Map(),activeChapter='a',view='editor';
 let navigationGeneration=0,aiDraft=null,aiRunId=null,savedSelection=null;
 const taskQueue={persist(){}},editorSurface={showManuscript(){}},views={editor:true},storage={set:()=>true},cacheKey=key=>key,syncReferenceScope=()=>{};
 const safeId=String,esc=String,chapter=(id=activeChapter)=>state.chapters.find(c=>c.id===id);
 const authorAIModelConfigured=()=>true,MoyuStudioTypesetter={countNetChars:s=>s.length};
 const MoyuStudioMultiAgent={loadConfig:()=>({}),getPreset:()=>({name:'临时'}),buildLoreChecklist:()=>'',
  formatPlannerOutput:()=>({memo:'过桥'}),composeWriterInstruction:()=>'继续',effectivePersona:()=>''};
 const backendOnline=true,syncBackend=async()=>true,sha256=async text=>'hash:'+text,materialControls=()=>({}),
  retrievalProfile=()=>({}),authorPrivateAbortControllers=new Set(),workspaceGeneration=0,
  persistCandidates=()=>{},render=()=>{},authorSetCenterTarget=()=>{};
 let submitted=[],saved=[],messages=[],ready=new Set(),dropResponse=false;
 const toast=m=>messages.push(m);
 async function durableOperation(url,method,body,guard,onCommitted){
  if(guard&&!guard())throw new Error('stale');
  if(url.endsWith('/apply-patches')){
   const ch=chapter(body.chapter_id);
   let revised=ch.body;
   for(const p of body.patches){
    const before=p.context_before||'',after=p.context_after||'';
    revised=revised.replace(before+p.old_text+after,before+p.new_text+after);
   }
   if(body.reviewed_body_hash!==await sha256(revised))throw new Error('送出的精修稿不匹配');
   saved.push(body);ch.body=revised;ch.revision_id='saved'+saved.length;
   const receipt={ok:true,chapter_id:ch.id,chapter:{...ch},tx_id:'tx'+saved.length,
    applied_count:body.patches.length,total_count:body.patches.length,
    results:body.patches.map((p,index)=>({index,id:p.id??'',applied:true,tier:1}))};
   onCommitted?.(receipt);return receipt;
  }
  const job={id:'j'+submitted.length,chapter_id:body.chapter_id,task:body.task,source:body.source,model:'stub',
   ai_run_id:'r'+submitted.length,result:{text:'已过桥'}};
  submitted.push(job);
  if(dropResponse)throw new Error('模拟响应丢失');
  onCommitted?.(job);
  return job;
 }
 async function authorJSON(url){
  const job=submitted.find(j=>url.endsWith('/'+j.id));
  return {...job,status:ready.has(job.id)?'success':'running'};
 }
`+block('function currentWorkspace()', 'function invalidateStory()',app)
 +block('let authorControlPress=null;', 'const renderHooks=[];',app)
 +block('function candidateScopeCurrent(', 'function candidateRevisionKey(',app)
 +block('function candidateIdentityMatches(', 'function forgetWritingCandidate(',app)
 +block('const streamReaders=', 'let authorPersistTimer=',queue)
 +block('function authorAbortGlobalRunStream(', 'function authorCompactCandidateStore(',queue)
 +block('const MoyuProseReview=', 'globalThis.MoyuProseReview=MoyuProseReview;')
 +requests.slice(requests.indexOf('function authorTrackPrivateStream('))
 +block('async function authorMultiAgentEnqueueAndWait(', 'function authorMountMultiAgentDesk(')
 +block('const MoyuStudioBatchRunner=', 'const MoyuStudioBatchExtract=')
 +block('function authorOpenBatchRunnerModal(', 'registerWorkspaceAction("writeBatch"');
(async()=>{
 const b=await chromium.launch({headless:true,executablePath:process.env.MOYU_CHROME_PATH||undefined});
 try{
  const p=await b.newPage();
  p.setDefaultTimeout(5000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e));
  await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<section class="workbench-manuscript"><section class="studio-manuscript-sheet"><textarea id="chapterBody"></textarea></section></section>'}));
  await p.goto('http://localhost:43210/');
  await p.addScriptTag({content:fixture});
  const click=selector=>p.locator(selector).click();
  const sample=await p.evaluate(()=>({...chapter('a')}));
  const resetSample=()=>p.evaluate(row=>Object.assign(chapter('a'),row),sample);
  await p.evaluate(()=>{
   const edit={old_text:'我会等你',new_text:'十年我也等',context_before:'李雨说：“'};
   MoyuProseReview.open({payload:{chapter_id:'a',edits:[edit]}});
  });
  assert.equal(await p.evaluate(()=>MoyuProseReview.isActive()),false);
  await p.evaluate(()=>MoyuProseReview.open({payload:{chapter_id:'a',edits:[
   {old_text:'我会等你',new_text:'十年我也等',context_before:'陈明说：“'},
   {old_text:'李青',new_text:'林安'}
  ]}}));
  await click('[data-pr-accept-all]');
  await click('[data-pr-finish]');
  assert.equal(await p.evaluate(()=>saved[0].reviewed_body_hash),'hash:🌙陈明说：“十年我也等。”\n林安说：“我会等你。”');
  await p.waitForFunction(()=>!MoyuProseReview.isActive());
  assert.equal(await p.evaluate(()=>chapter().body),'🌙陈明说：“十年我也等。”\n林安说：“我会等你。”');
  await resetSample();
  // 保留真实切章、精修、重挂载和切书清理代码。这里只重建最小正文区域，样书留在内存。
  const remount=block('if(globalThis.MoyuProseReview?.isActive?.())','if(typeof authorRefreshAutopilotBar');
  const clearReview=block('MoyuProseReview.close();','authorCloseSelectionTools();');
  await p.addScriptTag({content:`
   globalThis.MoyuProseReview=MoyuProseReview;
   const composingEditorBinding=()=>null,composingCandidateBinding=()=>null;
   state.chapters[1].body='乙章静海，没有甲章的精修';
   function redrawChapter(){
    const area=document.querySelector('.workbench-manuscript');
    area.classList.remove('is-prose-reviewing');
    area.innerHTML='<section class="studio-manuscript-sheet"><textarea id="chapterBody"></textarea></section>';
    area.querySelector('textarea').value=chapter().body;
    ${remount}
   }
   function showChapter(id){
    if(!openWorkspaceChapter(id))throw new Error('没有切到指定章节');
    redrawChapter();
   }
   function changeBook(owner){
    ${clearReview}
    requestedProject=owner;
    redrawChapter();
   }
   function openReview(){
    MoyuProseReview.open({id:'review-A',payload:{chapter_id:'a',source_revision_id:'rev1',
     edits:[{id:'line-a',old_text:'李青',new_text:'林安'}]}});
   }
  `});
  const afterFrame=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const changeChapter=async id=>{await p.evaluate(id=>showChapter(id),id);await afterFrame()};
  const assertReading=async id=>{
   assert.equal(await p.evaluate(()=>activeChapter),id);
   assert.equal(await p.evaluate(()=>MoyuProseReview.isActive()),false);
   assert.equal(await p.locator('#studioProseReviewBar,#studioProseReviewSheet').count(),0);
   assert.equal(await p.locator('#chapterBody').isVisible(),true);
   assert.equal(await p.locator('#chapterBody').inputValue(),await p.evaluate(()=>chapter().body));
  };
  const oldSaves=await p.evaluate(()=>saved.length);
  await p.evaluate(()=>{openReview();showChapter('b')});
  await afterFrame();
  await assertReading('b');
  await changeChapter('a');
  await p.locator('[data-pr-accept]').waitFor();
  await changeChapter('b');
  await assertReading('b');
  await changeChapter('a');
  await click('[data-pr-accept]');
  await changeChapter('b');
  await assertReading('b');
  await changeChapter('a');
  assert.match(await p.locator('#studioProseReviewSheet').textContent(),/林安/);
  p.once('dialog',dialog=>dialog.accept());
  await click('[data-pr-cancel]');
  await changeChapter('b');await changeChapter('a');
  await assertReading('a');
  assert.equal(await p.evaluate(()=>saved.length),oldSaves);
  await p.evaluate(()=>openReview());
  await click('[data-pr-accept]');
  await changeChapter('b');await changeChapter('a');
  await click('[data-pr-finish]');
  await p.waitForFunction(n=>saved.length===n+1&&!MoyuProseReview.isActive(),oldSaves);
  const done=await p.evaluate(()=>saved.at(-1));
  assert.equal(done.chapter_id,'a');
  assert.equal(done.source_revision_id,'rev1');
  assert.equal(done.patches[0].new_text,'林安');
  assert.equal(await p.evaluate(()=>chapter().body),sample.body.replace('李青','林安'));
  await resetSample();
  await changeChapter('b');await changeChapter('a');
  await assertReading('a');
  await p.evaluate(()=>openReview());
  await click('[data-pr-accept]');
  await p.evaluate(()=>changeBook('other'));await afterFrame();
  await assertReading('a');
  await p.evaluate(()=>changeBook('book'));await afterFrame();
  await assertReading('a');
  assert.equal(await p.evaluate(()=>saved.length),oldSaves+1);
  // 已经做出的接受和拒绝都属于本轮审阅。另开一份前由作者决定是否放弃。
  const original=await p.evaluate(()=>({...chapter('a')}));
  const second=()=>p.evaluate(()=>MoyuProseReview.open({id:'review-B',payload:{chapter_id:'b',source_revision_id:'rev2',
   edits:[{old_text:'静海',new_text:'风浪'}]}}));
  const replaceReview=async accept=>{
   const prompts=[];
   p.once('dialog',dialog=>{
    prompts.push(dialog.message());
    return accept?dialog.accept():dialog.dismiss();
   });
   await second();await afterFrame();
   assert.equal(prompts.length,1);assert.match(prompts[0],/放弃/);
  };
  await p.evaluate(()=>openReview());
  await click('[data-pr-accept]');
  await p.evaluate(()=>openReview());await afterFrame();
  assert.match(await p.locator('#studioProseReviewSheet').textContent(),/林安/);
  await changeChapter('b');await replaceReview(false);
  await assertReading('b');
  await changeChapter('a');
  assert.equal(await p.locator('[data-pr-cancel]').count(),1);
  await changeChapter('b');await replaceReview(true);
  assert.match(await p.locator('#studioProseReviewSheet').textContent(),/风浪/);
  await click('[data-pr-finish]');
  await changeChapter('a');await assertReading('a');
  await p.evaluate(()=>openReview());
  await click('[data-pr-reject]');
  await changeChapter('b');await replaceReview(false);
  await changeChapter('a');
  assert.match(await p.locator('.studio-pr-stats').textContent(),/已拒绝 1/);
  await click('[data-pr-finish]');
  assert.equal(await p.evaluate(()=>saved.length),oldSaves+1);

  // 只改版本号、只改正文、两项都改，旧精修都只能作参考。这里不访问系统剪贴板。
  for(const update of [{revision_id:'rev3'},{body:'另一窗口刚写的新正文'},{revision_id:'rev4',body:'另一版正文'}]){
   await p.evaluate(()=>openReview());await click('[data-pr-accept]');
   await changeChapter('b');
   await p.evaluate(update=>Object.assign(chapter('a'),update),update);
   await changeChapter('a');
   await p.locator('[data-pr-stale]').waitFor();
   assert.equal(await p.locator('#chapterBody').isVisible(),true);
   assert.equal(await p.locator('#chapterBody').inputValue(),update.body??original.body);
   assert.equal(await p.locator('[data-pr-old-draft]').isVisible(),false);
   assert.equal(await p.locator('[data-pr-finish],[data-pr-accept],[data-pr-accept-all]').count(),0);
   await click('#studioProseReviewBar summary');
   assert.equal(await p.locator('[data-pr-old-draft]').evaluate(el=>el.readOnly),true);
   assert.match(await p.locator('[data-pr-old-draft]').inputValue(),/林安/);
   p.once('dialog',dialog=>dialog.accept());
   await click('[data-pr-cancel]');await assertReading('a');
   assert.equal(await p.evaluate(()=>saved.length),oldSaves+1);
   await p.evaluate(original=>{Object.assign(chapter('a'),original);redrawChapter()},original);
  }
  await changeChapter('b');
  await p.evaluate(()=>{
   aiDraft={label:'乙章候选'};
   const box=document.querySelector('#chapterBody');
   box.focus();deskNoteCompositions.set(box,{active:true});
   try{openReview()}finally{deskNoteCompositions.delete(box)}
  });
  await afterFrame();
  await assertReading('b');
  assert.equal(await p.evaluate(()=>aiDraft?.label),'乙章候选');
  await p.evaluate(()=>{aiDraft=null;showChapter('a')});
  await afterFrame();await assertReading('a');
  const open=async()=>{
   await p.evaluate(()=>authorOpenBatchRunnerModal());
   await click('[data-batch-start]');
  };
  const close=async()=>{
   await click('[data-close]');
   await p.evaluate(()=>navigator.locks.request(MoyuStudioBatchRunner.scopeKey(),()=>{}));
  };
  await open();
  await p.waitForFunction(()=>submitted.length===1);
  await close();
  await p.evaluate(()=>ready.add('j0'));
  await open();
  await p.waitForFunction(()=>submitted.length===2);
  await close();
  await p.evaluate(()=>ready.add('j1'));
  await open();
  await p.waitForFunction(()=>submitted.length===3);
  assert.deepEqual(await p.evaluate(()=>submitted.map(j=>j.chapter_id+':'+j.task)),['a:scene','a:continue','b:scene']);
  await close();
  await p.evaluate(()=>{requestedProject='new';dropResponse=true});
  await open();
  await p.waitForFunction(()=>submitted.length===4);
  await close();
  await open();
  await p.waitForFunction(()=>document.body.textContent.includes('提交结果未知'));
  assert.equal(await p.evaluate(()=>submitted.length),4);
  // 首章的完成回执恰好落在按下和松开之间。先记住产物，松开前不能再派单。
  await close();
  await p.evaluate(()=>{requestedProject='pause-test';dropResponse=false;ready.add('j4')});
  await open();
  await p.waitForFunction(()=>submitted.length===6);
  const pause=p.locator('[data-batch-pause]');
  await pause.hover();
  await p.mouse.down();
  try{
   await p.evaluate(()=>ready.add('j5'));
   await p.waitForFunction(()=>MoyuStudioBatchRunner.loadQueue().items[0]?.status==='done');
   assert.deepEqual(await p.evaluate(()=>MoyuStudioBatchRunner.loadQueue().items.map(i=>i.status)),['done','pending']);
  }finally{await p.mouse.up()}
  await p.evaluate(()=>navigator.locks.request(MoyuStudioBatchRunner.scopeKey(),()=>{}));
  assert.deepEqual(await p.evaluate(()=>submitted.slice(4).map(j=>j.chapter_id+':'+j.task)),['a:scene','a:continue']);
  await click('[data-batch-start]');
  await p.waitForFunction(()=>submitted.length===7);
  assert.deepEqual(await p.evaluate(()=>submitted.slice(6).map(j=>j.chapter_id+':'+j.task)),['b:scene']);
  await close();
  // 触摸的点击可比抬起晚一个任务，其他触点的取消也不应提前交出控件。
  const held=await p.evaluate(async()=>{
   const button=document.createElement('button');button.dataset.batchPause='';
   document.body.append(button);
   const fire=(name,id)=>button.dispatchEvent(new PointerEvent(name,{pointerId:id,pointerType:'touch',isPrimary:true,bubbles:true}));
   fire('pointerdown',7);
   const release=authorWaitForControlRelease('[data-batch-pause]');
   let ended=false;release.then(()=>{ended=true});
   fire('pointercancel',8);fire('pointerup',7);
   await new Promise(resolve=>setTimeout(resolve,0));
   const pending=!ended;
   button.remove();await release;return pending;
  });
  assert.equal(held,true);
  assert.deepEqual(errors,[]);
  const cases=['歧义拦截','多处位移','规划恢复','执笔恢复','响应丢失不重投','精修首帧和待定期间切章不遮住新章正文','切回原章保留已选，放弃后不写入且不再重现','精修只保存到原章，完成或切书后不再重现','另开精修前确认，取消保留原章选择','原稿版本或正文变化时旧精修只读，当前正文仍可见','输入法未结束时保留当前章节和候选'];
  console.log(JSON.stringify({passed:true,cases:cases.map(name=>({name,passed:true}))}));
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
