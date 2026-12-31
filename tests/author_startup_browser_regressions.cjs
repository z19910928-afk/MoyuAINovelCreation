'use strict';
// 验证页面启动、选区操作、助手断流与总纲输入。本机临时书库，模型结果完全模拟，浏览器只允许访问本次服务。
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const assert = require('node:assert/strict');
const source = path.resolve(__dirname, '..');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'moyu-audit-11-'));
const env = {PATH:process.env.PATH, HOME:tmp, PYTHONDONTWRITEBYTECODE:'1',
  MOYU_DB:path.join(tmp,'test.sqlite3'), MOYU_CREDENTIALS_DIR:path.join(tmp,'creds'),
  MOYU_BACKUP_DIR:path.join(tmp,'backups'), MOYU_HOST:'127.0.0.1'};
const backend = spawn(process.env.MOYU_TEST_PYTHON || 'python3',['-B','-u','-c',`
from backend import server as service, moyu_studio_ext
moyu_studio_ext.install(service)
service.init_db()
server=service.ThreadingHTTPServer(("127.0.0.1",0), service.Handler)
service.PORT=server.server_address[1]
print(service.PORT, flush=True)
server.serve_forever()
`], {cwd:source,env,stdio:['ignore','pipe','pipe']});
let browser;
let errors = '';
backend.stderr.on('data',buf=>{errors=(errors+buf).slice(-1200)});
const body = '雨后山路很滑。张三走向石桥。';
const reply = '雨后的山路湿滑。';
const fixture = (event,data)=>'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n';
const release = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function main(){
  const [port] = await Promise.race([once(createInterface({input:backend.stdout}),'line'),
    once(backend,'exit').then(()=>{throw Error(errors)})]);
  const base='http://127.0.0.1:'+Number(port);
  const api=async (route,method='GET',data,project)=>{
    const r = await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(project?{'X-Moyu-Project':project}:{})},body:JSON.stringify(data)});
    if(!r.ok)throw Error(route+' '+r.status+' '+await r.text());
    return r.json();
  };
  const project=(await api('/api/projects','POST',{title:'合成样本十一',genre:'测试'})).project.id;
  const initial=await api('/api/state','GET',undefined,project);
  const cid=initial.chapters[0].id;
  await api('/api/chapters/'+cid,'PATCH',{body,title:'合成章节',status:'草稿',expected_head:initial.head_revision},project);
  browser=await chromium.launch({headless:true,env:{...env,TMPDIR:tmp}});
  // A new window can receive a second book selection from the shelf while
  // its first state request is still in flight. Only the current book wins.
  const shelf=await browser.newPage();
  shelf.setDefaultTimeout(9000);
  await shelf.addInitScript(()=>localStorage.setItem('mo-yu-novel-v1:current-project','removed-book'));
  let releaseFirst,releaseCurrent;
  const firstGate=new Promise(resolve=>{releaseFirst=resolve});
  const currentGate=new Promise(resolve=>{releaseCurrent=resolve});
  const bookOf=req=>req.headers()['x-moyu-project'];
  await shelf.route('**/api/state',async route=>{
    if(bookOf(route.request())==='removed-book'){
      await firstGate;
      return route.fulfill({status:404,json:{error:'project not found'}});
    }
    await currentGate;
    return route.continue();
  });
  const firstDone=shelf.waitForResponse(r=>r.url().endsWith('/api/state')&&bookOf(r.request())==='removed-book');
  const currentStarted=shelf.waitForRequest(r=>r.url().endsWith('/api/state')&&bookOf(r)!=='removed-book');
  await shelf.goto(base);
  const selected=bookOf(await currentStarted);
  releaseFirst();
  await (await firstDone).finished();
  await shelf.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const polling=shelf.waitForRequest(r=>new URL(r.url()).pathname==='/api/ai/queue'&&r.method()==='GET');
  releaseCurrent();
  assert.ok(selected&&selected!=='removed-book');
  assert.equal(bookOf(await polling),selected);
  assert.equal(await shelf.evaluate(()=>state.project.id),selected);
  await shelf.close();
  const page=await browser.newPage({viewport:{width:1520,height:960},locale:'zh-CN'});
  page.setDefaultTimeout(8000);
  const counts={queue:0,poll:0,apply:0,chat:0,chatReconcile:0,proposalReads:0};
  let holdMeta=false,releaseMeta,releaseWrite,holdWrite=false;
  const metaGate=new Promise(resolve=>{releaseMeta=resolve});
  const writeGate=new Promise(resolve=>{releaseWrite=resolve});
  const pageErrors=[];
  page.on('pageerror',err=>pageErrors.push(err.message));
  let sourceRange=null, chatMode='error',lastJob;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base)return route.abort();
    const p=url.pathname;
    const json=(obj,status=200)=>route.fulfill({status,json:obj});
    const stream=text=>route.fulfill({status:200,contentType:'text/event-stream; charset=utf-8',body:text});
    if(p==='/api/studio/outline/meta'&&holdMeta)await metaGate;
    if(p==='/api/blueprint'&&req.method()==='PUT'&&holdWrite){
      await writeGate;
      return json({error:'模拟保存失败'},503);
    }
    if(p==='/api/ai/queue'&&req.method()==='POST'){
      counts.queue++;
      const payload=req.postDataJSON();sourceRange=payload.source.range;
      lastJob={id:'testjob11',chapter_id:cid,project_id:project,branch_id:'main',ai_run_id:'run11',task:payload.task,status:'queued',source:payload.source};
      return json(lastJob,202);
    }
    if(p==='/api/ai/runs/run11/stream')return stream(fixture('token',{delta:reply})+fixture('done',{}));
    if(p==='/api/ai/jobs/testjob11'){
      counts.poll++;
      return json({...lastJob,status:'success',result:{mode:'online',safe_to_apply:true,text:reply}});
    }
    if(p.endsWith('/apply')){counts.apply++;return json({error:'测试不允许采纳'},409)}
    if(p==='/api/studio/partner/prefs')return json({prefs:{execution_mode:'propose',model_connection_id:'mock11'},models:[{id:'mock11',name:'模拟模型',model:'test'}],has_named_connections:true});
    if(p==='/api/studio/partner/stream-turn'){
      counts.chat++;
      if(chatMode==='stop'){await release(1800);return stream(fixture('done',{reply:'延时回复'})).catch(()=>{})}
      if(chatMode==='badRequest')return json({error:'模拟连接失败'},503);
      return stream(fixture('session',{session:{id:'session11',title:'合成对话'}})+
        fixture('meta',{turn_id:'turn11'})+fixture('token',{delta:'这是已收到的片段。'})+
        fixture('error',{error:'模拟上游中断',turn_id:'turn11'}));
    }
    if(p==='/api/agent-chat/sessions/session11'||p==='/api/studio/partner/proposals'&&url.searchParams.get('session_id')==='session11'){
      counts.chatReconcile++;
      if(p==='/api/agent-chat/sessions/session11')return json({messages:[]});
      counts.proposalReads++;
      return json({ok:true,proposals:[],transactions:[],turn_meta:{}});
    }
    return route.continue();
  });
  await page.goto(base);
  await page.locator('[data-project-open="'+project+'"]').click();
  await page.waitForFunction(pid=>backendOnline&&requestedProject===pid&&view==='editor'&&!!document.querySelector('#chapterBody'),project);
  await page.locator('#chapterBody').focus();
  await page.locator('#chapterBody').evaluate(el=>el.setSelectionRange(0,7));
  await page.locator('[data-sel-ai="expand"]').click();
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('局部改写失败')||!!document.querySelector('[data-inline-sel-apply]'));
  const sel=await page.evaluate(()=>({toast:document.querySelector('#toast').textContent,previewHidden:document.querySelector('#studioInlineSelectionPreview').hidden,applyButton:Boolean(document.querySelector('[data-inline-sel-apply]'))}));
  console.log('划词扩写',JSON.stringify({sourceRange,queue:counts.queue,pollSuccess:counts.poll,apply:counts.apply,...sel}));
  assert.doesNotMatch(sel.toast,/not defined|局部改写失败/);
  assert.equal(counts.queue,1);assert.equal(counts.poll,1);assert.equal(sel.applyButton,true);
  assert.equal((await api('/api/state','GET',undefined,project)).chapters[0].body,body);
  await page.keyboard.press('Escape');
  for (const mode of ['error','badRequest','stop']){
    chatMode=mode;
    await page.locator('#agentChatInput').fill('测试消息'+mode);
    await page.locator('#agentChatSend').click();
    if(mode==='stop'){
      await page.locator('#agentChatSend[data-stopping="true"]').click();
    }
    await page.waitForFunction(()=>document.querySelector('#agentChatSend').dataset.stopping==='false'&&document.querySelector('#agentChatNotice').textContent);
    const chat=await page.evaluate(()=>({notice:document.querySelector('#agentChatNotice').textContent,partialVisible:document.querySelector('#agentChatFeed').innerText.includes('这是已收到的片段。'),button:document.querySelector('#agentChatSend').title}));
    console.log('助手',mode,JSON.stringify({...chat,reconcileRequests:counts.chatReconcile}));
    assert.doesNotMatch(chat.notice,/not defined|ReferenceError/);
    if(mode==='error'){assert.equal(chat.partialVisible,true);assert.match(chat.notice,/中断/)}
    if(mode==='badRequest')assert.match(chat.notice,/失败/);
    if(mode==='stop')assert.match(chat.notice,/停止/);
  }
  assert.ok(counts.chatReconcile>=1);
  assert.ok(counts.proposalReads>=1,'中断后应重新读取提案');
  assert.ok(counts.chatReconcile>counts.proposalReads,'中断后应重新读取消息');
  await page.locator('#topModulesBtn').click();
  await page.locator('#topModulesMenu [data-top-view="inbox"]').click();
  await page.locator('[data-inbox-refresh]').waitFor({state:'visible'});
  const readView=()=>page.evaluate(()=>({view,saved:sessionStorage.getItem('moyu.studio.lastView'),hasInbox:Object.hasOwn(views,'inbox'),inboxButton:Boolean(document.querySelector('[data-inbox-refresh]'))}));
  const before=await readView();
  await page.reload();
  await page.waitForFunction(()=>backendOnline&&document.readyState==='complete');
  const after=await readView();
  console.log('全书待办刷新',JSON.stringify({before,after}));
  assert.equal(before.saved,'inbox');assert.equal(after.view,'inbox');assert.equal(after.saved,'inbox');assert.equal(after.inboxButton,true);
  await page.locator('#topModulesBtn').click();
  await page.locator('#topModulesMenu [data-top-view="consistency"]').click();
  await page.waitForFunction(()=>view==='consistency');
  await page.reload();
  await page.waitForFunction(()=>backendOnline&&document.readyState==='complete');
  console.log('一致性检查刷新对照',JSON.stringify(await readView()));
  assert.equal((await readView()).view,'consistency');
  holdMeta=true;
  const metaStart=page.waitForRequest(r=>r.url().includes('/api/studio/outline/meta'));
  await page.locator('#topWriteBtn').click();
  await metaStart;
  await page.waitForFunction(()=>Boolean(authorBlueprint)&&view==='editor');
  await page.locator('#workbenchOutlineTab').click();
  await page.locator('[data-outline-edit-master]').click();
  const master=page.locator('#studioMasterOutline');
  const initialOutline=await master.inputValue();
  await master.fill('新总纲尚未点击保存');
  const readMaster=()=>page.evaluate(()=>({field:document.querySelector('#studioMasterOutline')?.value,
    dirty:authorBlueprintDirty,memory:authorBlueprint?.outline??'',cached:!!localStorage.getItem(authorBlueprintDraftKey())}));
  const writing=await readMaster();
  holdMeta=false;releaseMeta();
  await page.waitForFunction(()=>!authorOutlineMetaPromise);
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const kept=await readMaster();
  console.log('全书总纲打开后延迟返回目录资料',JSON.stringify({writing,kept}));
  assert.equal(writing.field,'新总纲尚未点击保存');
  assert.equal(kept.field,writing.field);
  assert.equal(kept.memory,writing.field);assert.equal(kept.dirty,true);assert.equal(kept.cached,true);
  holdWrite=true;
  const writeStart=page.waitForRequest(r=>r.url().endsWith('/api/blueprint')&&r.method()==='PUT');
  await master.fill('总纲快捷键测试稿');
  const priorSeq=await page.evaluate(()=>mutationSeq);
  await master.press('Control+s');
  const req=await writeStart;
  const pending=await page.evaluate(seq=>({toast:document.querySelector('#toast').textContent,mutationIncrement:mutationSeq-seq,
    blueprintPending:!!authorBlueprintPromise,dirty:authorBlueprintDirty}),priorSeq);
  holdWrite=false;releaseWrite();
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('保存全书总纲失败'));
  const failure=await page.locator('#toast').textContent();
  const stored=(await api('/api/blueprint','GET',undefined,project)).blueprint?.outline??'';
  console.log('总纲 Ctrl+S',JSON.stringify({attempt:req.postDataJSON().blueprint.outline,pending,failure,stored,cacheAfterFailure:(await readMaster()).cached}));
  assert.doesNotMatch(pending.toast,/已保存/);assert.equal(pending.mutationIncrement,0);assert.equal(pending.blueprintPending,true);
  assert.equal(stored,initialOutline);
  assert.equal((await readMaster()).cached,true);
  await page.locator('[data-master-save]').click();
  await page.waitForFunction(()=>!authorBlueprintDirty&&!authorBlueprintPromise);
  assert.equal((await api('/api/blueprint','GET',undefined,project)).blueprint.outline,'总纲快捷键测试稿');
  console.log('浏览器未捕获异常',JSON.stringify(pageErrors));
  assert.deepEqual(pageErrors,[]);
  const cases=['首次书架读取过期时仍自动获取当前书的任务','划词扩写预览','助手断流','助手连接失败','停止助手','全书待办刷新',
    '一致性检查刷新','迟到的目录资料保留总纲草稿','总纲快捷键失败后重试'];
  console.log(JSON.stringify({passed:true,cases:cases.map(name=>({name,passed:true}))}));
}
main().catch(err=>{console.error(err);process.exitCode=1}).finally(async()=>{
  if(browser)await browser.close();
  if(backend.exitCode===null){const ended=once(backend,'exit');backend.kill();await ended}
  fs.rmSync(tmp,{force:true,recursive:true});
});
