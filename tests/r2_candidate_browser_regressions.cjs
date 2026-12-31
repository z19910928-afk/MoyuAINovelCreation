'use strict';
// Use a fresh book per scenario, a real local queue and a loopback-only
// streaming provider. Verify the selected result and saved text independently.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname,'..');
const http = require('node:http');
const {openView,openWorkbenchSection} = require(path.join(root,'tests/_studio_ui_helper.cjs'));

function latch() {
  let signal;
  const promise = new Promise(done => {signal = done});
  return {signal, promise};
}
function untilReady(gate) {
  return Promise.race([gate.promise, once(AbortSignal.timeout(12000), 'abort')
    .then(() => {throw Error('请求未到达指定的响应关口')})]);
}
function hold() {
  const ready = latch(), resume = latch();
  let taken = false;
  return {
    ready: () => untilReady(ready),
    release: () => resume.signal(),
    async intercept(route) {
      if (taken) return false;
      taken = true;
      const response = await route.fetch();
      ready.signal({status:response.status()});
      await resume.promise;
      await route.fulfill({response});
      return true;
    },
  };
}
async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-r2-candidates-'));
  const env = {PATH:process.env.PATH, HOME:tmp, TMPDIR:tmp, PYTHONDONTWRITEBYTECODE:'1',
    MOYU_DB:path.join(tmp,'workspace.sqlite3'), MOYU_CREDENTIALS_DIR:path.join(tmp,'creds'),
    MOYU_BACKUP_DIR:path.join(tmp,'backups'), MOYU_HOST:'127.0.0.1'};
  let text='灰瓦压着一个旧梦。',calls=0;
  const server=http.createServer((req,res)=>{
   let s='';req.on('data',x=>s+=x);
   req.on('end',()=>{
    if(req.method==='GET'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:'j-local'}]}));return}
    const input=JSON.parse(s),out=text; calls++;
    if(input.stream){
     res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
     const part=(content,last)=>`data: ${JSON.stringify({choices:[{delta:{content},finish_reason:last?'stop':null}],...(last?{usage:{prompt_tokens:120,completion_tokens:35,total_tokens:155}}:{})})}\n\n`;
     res.write(part(out.slice(0,3),false));
     setTimeout(()=>res.end(part(out.slice(3),true)+'data: [DONE]\n\n'),120);
    }else{
     res.writeHead(200,{'Content-Type':'application/json'});
     res.end(JSON.stringify({model:'j-local',choices:[{message:{content:out},finish_reason:'stop'}],usage:{prompt_tokens:120,completion_tokens:35,total_tokens:155}}));
    }
   });
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  Object.assign(env,{MOYU_AI_BASE_URL:`http://127.0.0.1:${server.address().port}/v1`,MOYU_AI_MODEL:'j-local',MOYU_AI_DAILY_QUOTA:'100',MOYU_AI_API_KEY:'',MOYU_SECRET_KEY:''});

  const app = spawn(process.env.MOYU_TEST_PYTHON || 'python3', ['-B','-u','-c',`
from backend import server as service, moyu_studio_ext
moyu_studio_ext.install(service)
service.init_db()
httpd = service.ThreadingHTTPServer(("127.0.0.1",0),service.Handler)
service.PORT = httpd.server_address[1]
print(service.PORT,flush=True)
httpd.serve_forever()
`], {cwd:root,env,stdio:['ignore','pipe','pipe']});
  let log = '', browser;
  const results = [];
  app.stderr.on('data', buf => {log=(log+buf).slice(-1100)});
  try {
    const [port] = await Promise.race([once(createInterface({input:app.stdout}),'line'),
      once(app,'exit').then(() => {throw Error(log)})]);
    const base = 'http://127.0.0.1:'+Number(port);
    const api = async (pid, route, payload, method = payload ? 'POST':'GET') => {
      const res = await fetch(base+route, {method, headers:{'Content-Type':'application/json',
        ...(pid?{'X-Moyu-Project':pid}:{})}, body:JSON.stringify(payload)});
      if (!res.ok) throw Error(route+' '+res.status+' '+await res.text());
      return res.json();
    };
    const seed = async title => {
      const id = (await api(null,'/api/projects',{title,genre:'合成测试'})).project.id;
      const s = await api(id,'/api/state');
      Object.assign(s.chapters[0], {title:'第一章 石桥',body:title+'的原稿。'});
      const first = s.chapters[0].id, second = 'next_'+id;
      s.chapters.push({id:second,title:'第二章 秋雨',body:title+'另一章。',status:'草稿'});
      await api(id,'/api/state',s,'PUT');
      return {id,first,second,branch:s.branch_id};
    };
    const read = book => api(book.id,'/api/state');
    browser = await chromium.launch({headless:true,env});
    const test = async (name, fn) => {
      const errors=[];
      const context = await browser.newContext({viewport:{width:1440,height:950},locale:'zh-CN'});
      const page=await context.newPage();page.setDefaultTimeout(14000);
      context.on('weberror', e=>errors.push(e.error().stack||String(e.error())));
      let hook;
      const gates = [];
      const pause = () => {const g=hold(); gates.push(g); return g};
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin!==base) return route.abort();
        if (hook && await hook(route,url.pathname,req)) return;
        return route.continue();
      });
      const book = await seed('样书'+results.length);
      try {
        await page.goto(base);
        await page.waitForFunction(()=>typeof backendOnline!=='undefined' && backendOnline);
        await page.locator('[data-project-open="'+book.id+'"]').click();
        // 切书后会立即读取任务。检查空闲和取消下一次轮询必须在同一轮执行。
        await page.waitForFunction(id=>{
          if(requestedProject!==id || !backendOnline || view!=='editor' ||
             !document.querySelector('#chapterBody') || authorProjectSwitchActive || queueLoading)return false;
          clearTimeout(queueTimer);
          return true;
        },book.id);
        await fn({page,book,pause,setHook:h=>{hook=h}});
        assert.deepEqual(errors,[]);
        results.push({name,passed:true});
        console.log('通过',name);
      } catch(err) {
        results.push({name,passed:false,error:err.message});
        console.error(name,err.stack);
      } finally {
        for (const g of gates) g.release();
        await context.close();
      }
    };
    const switchBook = async (page,book) => assert.equal(await page.evaluate(({id,branch})=>{
      authorRememberProject({id,branch_id:branch});
      return authorSwitchProject(id);
    },book),true);
    const select = async(page,id)=>{
      await page.locator('#workbenchChapters [data-chapter="'+id+'"]').click();
      await page.waitForFunction(id=>activeChapter===id,id);
    };
    async function active(page){
      return page.evaluate(()=>({
        rid:aiDraft?.ai_run_id,original:aiDraft?.originalText,text:aiDraft?.text,
        stored:loadCandidates().get(aiDraft?.ai_run_id)?.text,
        chapter:activeChapter,out:document.querySelector('#aiOutput')?.value,
      }));
    }
    const refresh=async page=>{
     await page.waitForFunction(()=>!queueLoading);await page.evaluate(async()=>{clearTimeout(queueTimer);await refreshQueue();clearTimeout(queueTimer)});
    };
    const session=async(book,output,cid=book.first)=>{
      text=output;
      const created=(await api(book.id,'/api/writing-agent',{request_id:crypto.randomUUID(),chapter_id:cid,query:'接着写一小段。',mode:'continue'})).session;
      await api(book.id,`/api/writing-agent/${created.id}/resume`,{action:'authorize',checkpoint_id:created.checkpoint_id});
      for(let i=0;i<140;i++){
        const row=(await api(book.id,'/api/writing-agent?session_id='+encodeURIComponent(created.id))).sessions.find(x=>x.id===created.id);
        if(row?.status==='awaiting_adoption'){
          assert.equal(row.current_job.result.text,output);
          return {sid:row.id,job:row.current_job,cid};
        }
        if(!['awaiting_authorization','awaiting_job'].includes(row?.status))throw Error(JSON.stringify(row).slice(0,380));
        await new Promise(resolve=>setTimeout(resolve,80));
      }
      throw Error('模型超时');
    };
    const manual=async(page,output)=>{
      text=output;
      await openWorkbenchSection(page,'workbenchCandidateSection');
      await page.locator('#aiTask').selectOption('continue');await page.locator('#aiGenerate').click();
      await page.waitForFunction(output=>aiDraft?.complete&&aiDraft.text===output,output,{timeout:15000});
      await refresh(page);
      return active(page);
    };
    const taskOpen=(page,row)=>page.evaluate(({sid,cid})=>authorOpenAgentSession(sid,cid,()=>true,'workbenchCandidateSection'),row);
    const chatPair=async(page,book)=>{
      text=JSON.stringify({reply:'让我把石桥附近写清。',actions:[{kind:'continue',label:'续写石桥',instruction:'保留石桥和河灯。'}]});
      await page.locator('#agentChatInput').fill('请建议续写石桥边的事情。');
      await page.locator('#agentChatSend').click();
      await page.locator('#agentChatSend[data-stopping="false"]').waitFor();
      const card=page.locator('[data-chat-action]').last();
      await card.locator('[data-chat-confirm]').click();
      const line='石桥河灯飘向远处。';text=line;
      await card.locator('[data-chat-start]:not([disabled])').click();
      await card.locator('[data-chat-task-status="awaiting_adoption"]').waitFor({timeout:12000});
      const row=(await api(book.id,'/api/writing-agent')).sessions[0];
      assert.equal(row.current_job.result.text,line);
      const other=await manual(page,'这份是普通续写。');
      await page.locator('#aiOutput').fill('另一份作者手改的续写。');
      await page.locator('#workbenchResults [data-right-pane-tab="chat"]').click();
      return {row,other,card,line};
    };
    const secondWindow=async(page,book)=>{
      const q=await page.context().newPage();q.setDefaultTimeout(12000);
      await q.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
      await q.goto(page.url());
      await q.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline);
      if(await q.evaluate(()=>view!=='editor'))await switchBook(q,book);
      return q;
    };
    await test('01 打开写作任务指定的候选，任务刷新后仍显示这一份',async({page,book})=>{
      const one=await session(book,'雾气扎进河边的芦苇。');
      const two=await manual(page,'过桥的人戴了一顶白帽。');
      assert.notEqual(one.job.ai_run_id,two.rid);
      assert.ok(await taskOpen(page,one));const before=await active(page);
      assert.equal(before.rid,one.job.ai_run_id);assert.equal(before.out,one.job.result.text);
      await refresh(page);const after=await active(page);
      assert.equal(after.rid,one.job.ai_run_id);
      assert.equal(after.out,one.job.result.text);
    });
    await test('02 打开第二章写作任务时切章再返回，过期请求不应抢走第一章',async({page,book,setHook,pause})=>{
      const row=await session(book,'第二章的帆影。',book.second);
      const gate=pause();setHook((route,url,req)=>url==='/api/writing-agent'&&req.url().includes(row.sid)&&gate.intercept(route));
      await page.evaluate(({sid,cid})=>{window.j=authorOpenAgentSession(sid,cid,()=>true,'workbenchCandidateSection')},row);
      assert.equal((await gate.ready()).status,200);
      await select(page,book.second);await select(page,book.first);
      gate.release();await page.evaluate(()=>window.j);
      const current=await active(page);
      assert.equal(current.chapter,book.first);assert.notEqual(current.text,row.job.result.text);
    });
    await test('03 进入对比后自动切换作品，旧书候选不能盖在新书上或写入新书',async({page,book})=>{
      const other=await seed('另一本书');
      const initial=(await read(book)).chapters[0].body;
      await manual(page,'第一章出现的河灯。');
      await page.locator('#aiAdopt').click();
      const modal=page.locator('[data-candidate-review]');await modal.waitFor();
      await switchBook(page,other);
      const old=await modal.count();
      if(old)await modal.locator('[data-apply]').click({timeout:5000});
      await page.waitForFunction(()=>!adopting&&!independentWrite&&!syncInFlight);
      assert.equal((await read(other)).chapters[0].body,'另一本书的原稿。');
      assert.equal((await read(book)).chapters[0].body,initial);
      assert.equal(old,0);
    });
    await test('04 对话卡片查看任务，刷新后仍显示所选内容并保留同章另一份手改稿',async({page,book})=>{
      const {row,other,card,line}=await chatPair(page,book);
      await card.locator('[data-chat-open-result]').click();
      await page.locator('#workbenchCandidateSection:visible').waitFor();
      const before=await active(page);
      assert.equal(before.rid,row.current_job.ai_run_id);
      await refresh(page);const after=await active(page);
      assert.equal(await page.evaluate(id=>loadCandidates().get(id)?.text,other.rid),'另一份作者手改的续写。');
      assert.equal(after.out,line);assert.equal(after.rid,row.current_job.ai_run_id);
    });
    await test('05 写作任务区主动点击查看当前结果，刷新后保持选择',async({page,book})=>{
      const one=await session(book,'任务区第一份。');
      const later=await manual(page,'普通续写第二份。');
      await openWorkbenchSection(page,'workbenchAgentSection');
      await page.locator(`[data-agent-session="${one.sid}"] [data-agent-open]`).click();
      const before=await active(page);assert.equal(before.rid,one.job.ai_run_id);
      await refresh(page);const after=await active(page);
      assert.equal(after.rid,one.job.ai_run_id);
      assert.equal(await page.evaluate(id=>candidateStore.has(id),later.rid),true);
    });
    await test('06 同窗手改经切章、任务重放和切书回到原书均保留，其他章不串入',async({page,book})=>{
      const other=await seed('切回候选');
      const raw=await manual(page,'沧海原始候选。');
      const edited='沧海上的虹桥，夜深风也停。';
      await page.locator('#aiOutput').fill(edited);
      await select(page,book.second);await refresh(page);
      assert.equal((await active(page)).out,'');
      await switchBook(page,other);await refresh(page);
      assert.equal((await active(page)).out,'');
      await switchBook(page,book);await select(page,book.first);await refresh(page);
      const after=await active(page);
      assert.equal(after.rid,raw.rid);assert.equal(after.out,edited);assert.equal(after.original,raw.text);
      await page.reload();await page.waitForFunction(id=>requestedProject===id&&backendOnline&&view==='editor',book.id);
      await refresh(page);assert.equal((await active(page)).out,edited);
      assert.equal((await read(book)).chapters[0].body.includes(edited),false);
    });
    await test('07 两个窗口同时手改同一份候选，刷新后保留两份内容并提示冲突',async({page,book})=>{
      const raw=await manual(page,'日暮时分。');
      const q=await secondWindow(page,book);
      try{
        await refresh(q);await openWorkbenchSection(q,'workbenchCandidateSection');
        assert.equal((await active(q)).rid,raw.rid);
        await page.locator('#aiOutput').fill('甲页写下日暮与青苔。');
        await q.locator('#aiOutput').fill('乙页写下来客与夕阳。');
        await refresh(q);await refresh(page);
        const aa=await active(page),bb=await active(q);
        assert.equal(aa.text,'甲页写下日暮与青苔。');assert.equal(bb.out,'乙页写下来客与夕阳。');
        assert.equal(bb.stored,aa.text);
        assert.equal(await q.locator('#aiAdopt').isDisabled(),true);
        assert.match(await q.locator('#aiStatus').textContent(),/另一页/);
      }finally{await q.close()}
    });
    await test('08 经全书待办切章后再回来，旧比较窗口不能直接写入正文',async({page,book})=>{
      await manual(page,'不应自动回到旧比较。');
      const old=(await read(book)).chapters[0].body;
      await page.locator('#aiAdopt').click();
      const modal=page.locator('[data-candidate-review]');await modal.waitFor();
      await page.evaluate(({first,second})=>{writingInboxOpenChapter(second);writingInboxOpenChapter(first)},book);
      if(await modal.count())await modal.locator('[data-apply]').click({timeout:5000});
      await page.waitForFunction(()=>!adopting&&!independentWrite&&!syncInFlight);
      const current=(await read(book)).chapters[0].body;
      assert.equal(current,old);
    });

    await test('09 两个窗口各自审阅同章不同候选，后台刷新不应切换另一窗的手改稿',async({page,book})=>{
      const first=await session(book,'甲人物徐徐走过桥面。');
      const second=await manual(page,'乙人物静听湖畔青蛙。');
      const edited='乙人物独自静听，湖畔青蛙鸣。';
      await page.locator('#aiOutput').fill(edited);
      const q=await secondWindow(page,book);
      try{
        await openView(q,'tasks');await refresh(q);
        await q.locator(`#taskList [data-task-open="${first.job.ai_run_id}"]`).click();
        assert.equal((await active(q)).rid,first.job.ai_run_id);
        await refresh(q);await refresh(page);
        const a=await active(page),b=await active(q);
        assert.equal(await page.evaluate(id=>loadCandidates().get(id)?.text,second.rid),edited);
        assert.equal(a.out,edited);assert.equal(a.rid,second.rid);
        assert.equal(b.out,first.job.result.text);assert.equal(b.rid,first.job.ai_run_id);
        await select(q,book.second);await manual(q,'另一章的手稿。');
        await select(q,book.first);await refresh(q);
        assert.equal((await active(q)).rid,first.job.ai_run_id);
        await q.reload();await q.waitForFunction(id=>requestedProject===id&&backendOnline&&view==='editor',book.id);
        await refresh(q);
        assert.equal((await active(q)).rid,first.job.ai_run_id);
        await refresh(page);assert.equal((await active(page)).out,edited);
      }finally{await q.close()}
    });
    await test('10 对话卡片读取未完成时切章再返回，不重开先前的任务',async({page,book,pause,setHook})=>{
      const {row,other,card}=await chatPair(page,book);
      const gate=pause();
      setHook((route,url,req)=>{
        if(url!=='/api/writing-agent'||!req.url().includes(row.id))return false;
        return gate.intercept(route);
      });
      await card.locator('[data-chat-open-result]').click();
      assert.equal((await gate.ready()).status,200);
      await select(page,book.second);await select(page,book.first);
      const before=await active(page);assert.equal(before.rid,other.rid);
      gate.release();
      await card.locator('[data-chat-open-result]:not([disabled])').waitFor({state:'attached'});
      const after=await active(page);
      assert.equal(after.rid,other.rid);assert.equal(after.out,'另一份作者手改的续写。');
    });
    const failCandidateWrites = async page => page.evaluate(()=>{
      const write=Storage.prototype.setItem;
      window.allowCandidateWrites=()=>{Storage.prototype.setItem=write};
      Storage.prototype.setItem=function(key,value){
        if(this===localStorage&&key.endsWith(':candidates'))
          throw new DOMException('候选暂时无法写入','QuotaExceededError');
        return write.call(this,key,value);
      };
    });
    const saveFeedback=async(page,keys)=>{
      await page.evaluate(()=>{document.querySelector('#toast').textContent=''});
      await page.keyboard.press(keys);
      await page.waitForFunction(()=>document.querySelector('#toast').textContent!=='');
      return page.locator('#toast').textContent();
    };
    await test('11 候选缓存写满，保存正文不误报手改候选已经保存',async({page,book})=>{
      const other=await seed('另一部书');
      await manual(page,'海水退去，众人还在。');
      await failCandidateWrites(page);
      const edited='手改稿还在岸上。';
      await page.locator('#aiOutput').fill(edited);
      assert.match(await saveFeedback(page,'Meta+s'),/正文已保存.*候选.*未保存/);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'aiOutput');
      await select(page,book.second);await refresh(page);
      await select(page,book.first);await refresh(page);
      const messages=[];
      page.on('dialog',async dialog=>{messages.push(dialog.message());await dialog.dismiss()});
      assert.equal(await page.evaluate(id=>authorSwitchProject(id),other.id),false);
      assert.ok(messages.some(s=>s.includes('候选')));
      const before=await active(page);
      assert.equal(before.out,edited);assert.notEqual(before.stored,edited);
      assert.match(await page.locator('#aiStatus').textContent(),/尚未保存/);
      assert.equal(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
    });
    await test('12 候选写入恢复后按保存，重试并读回手改稿，清除未保存提示',async({page})=>{
      await manual(page,'潮水带走了旧船。');
      await failCandidateWrites(page);
      const edited='潮水带走了第二艘船。';
      await page.locator('#aiOutput').fill(edited);
      assert.notEqual((await active(page)).stored,edited);
      await page.evaluate(()=>window.allowCandidateWrites());
      assert.match(await saveFeedback(page,'Control+s'),/已保存/);
      assert.equal((await active(page)).stored,edited);
      assert.doesNotMatch(await page.locator('#aiStatus').textContent(),/尚未保存/);
      assert.equal(await page.evaluate(()=>hasUnstoredCandidateEdits()),false);
      await page.reload();
      await page.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline&&view==='editor');
      await refresh(page);
      assert.equal((await active(page)).out,edited);
    });
    const auditTail='夜里有人提灯，众人屏息退去。花叶一动，纸上字画忽然暗了下来，风声倾落。'.repeat(5);
    const skipRemoteScore=async(route,url)=>{
      if(url!=='/api/studio/editorial-audit')return false;
      await route.fulfill({status:200,json:{}});return true;
    };
    const scoreInfo=page=>page.evaluate(()=>{
      const fresh=MoyuStudioEditorialAudit.evaluateLocal(aiDraft.text,{task:aiDraft.task,chapter:chapter(),runId:aiDraft.ai_run_id});
      const card=document.querySelector('#studioCandidateAuditHost [data-editorial-scorecard]');
      return {score:aiDraft._editorialAudit?.total_score,expected:fresh.total_score,rendered:Number(card?.dataset.score),
        displayed:card?.textContent||'',checks:fresh.combined_checklist.length};
    });
    await test('13 等长手改候选开头，审稿得分和批注按新稿重算',async({page,setHook})=>{
      setHook(skipRemoteScore);
      await manual(page,'青山两岸灯'+auditTail);
      const before=await scoreInfo(page);
      await page.locator('#aiOutput').fill('命运的齿轮'+auditTail);
      await refresh(page);
      const after=await scoreInfo(page);
      assert.notEqual(before.expected,after.expected);
      assert.equal(after.score,after.expected);assert.equal(after.rendered,after.expected);
      assert.match(after.displayed,/命运的齿轮/);
    });
    await test('14 新旧候选分数和问题数一致，展示的原句仍需更新',async({page,setHook})=>{
      setHook(skipRemoteScore);
      await manual(page,'甲地命运的齿轮'+auditTail);
      const before=await scoreInfo(page);assert.match(before.displayed,/甲地命运的齿轮/);
      await page.locator('#aiOutput').fill('乙地命运的齿轮'+auditTail);
      const after=await scoreInfo(page);
      assert.equal(before.expected,after.expected);assert.equal(before.checks,after.checks);
      assert.match(after.displayed,/乙地命运的齿轮/);assert.doesNotMatch(after.displayed,/甲地命运的齿轮/);
    });
    // 只拦截评分回复。手动释放前可先改稿或切书，测试不接触任何外部模型。
    function delayedScore(setHook){
      const started=latch(),resume=latch();
      setHook(async(route,url,req)=>{
        if(url!=='/api/studio/editorial-audit')return false;
        const {chapter_id}=req.postDataJSON();
        started.signal();
        await resume.promise;
        await route.fulfill({status:200,json:{ok:true,audit:{total_score:96,grade:'S',combined_checklist:[]},
          chapter_review:{chapter_id,review_status:'passed',review:{score:96,status:'passed'}}}});
        return true;
      });
      return {ready:()=>untilReady(started),release:resume.signal};
    }
    await test('15 候选复审返回前改稿，旧分数不能写回手改稿',async({page,setHook})=>{
      setHook(skipRemoteScore);await manual(page,'青山两岸灯'+auditTail);
      await page.waitForFunction(()=>!MoyuStudioEditorialAudit.isServerAuditing(aiDraft));
      const gate=delayedScore(setHook);
      try{
        await page.evaluate(()=>{window.reviewing=MoyuStudioEditorialAudit.refreshFromServer(aiDraft)});
        await gate.ready();await page.locator('#aiOutput').fill('命运的齿轮'+auditTail);
        gate.release();await page.evaluate(()=>window.reviewing);
        const after=await scoreInfo(page);
        assert.equal(after.score,after.expected);assert.notEqual(after.score,96);
        assert.match(after.displayed,/命运的齿轮/);
      }finally{gate.release()}
    });
    await test('16 现稿审校后切书，旧分数不写回或提示在另一本书上',async({page,setHook})=>{
      const other=await seed('不同作品');
      await page.locator('#chapterBody').fill(auditTail);assert.ok(await page.evaluate(()=>syncBackend()));
      const gate=delayedScore(setHook);
      try{
        await page.evaluate(()=>{window.inspection=authorRunCurrentManuscriptEditorialAudit()});
        await gate.ready();await page.evaluate(()=>{window.previousInspection=authorManuscriptAuditTarget});
        await switchBook(page,other);
        gate.release();await page.evaluate(()=>window.inspection);
        const status=await page.evaluate(()=>[state.project.id,chapter().body,window.previousInspection._editorialAudit.source,
          document.querySelector('#toast').textContent]);
        assert.equal(status[0],other.id);assert.equal(status[1],'不同作品的原稿。');
        assert.equal(status[2],'local');assert.doesNotMatch(status[3],/审校完成/);
      }finally{gate.release()}
    });
    await test('17 现稿审校期间编辑正文，旧通过状态失效，重新审校可正常显示',async({page,setHook})=>{
      const body=page.locator('#chapterBody');
      await body.fill(auditTail);assert.ok(await page.evaluate(()=>syncBackend()));
      const gate=delayedScore(setHook);
      try{
        await page.evaluate(()=>{window.inspection=authorRunCurrentManuscriptEditorialAudit()});
        await gate.ready();await body.fill('手写补充。'+auditTail);assert.ok(await page.evaluate(()=>syncBackend()));
        gate.release();await page.evaluate(()=>window.inspection);
        assert.notEqual(await page.evaluate(()=>chapter().review_status),'passed');
        // 改任务卡不会生成新正文版本。先让原稿保存完毕，再放行早一版评分。
        const next=delayedScore(setHook);
        const revision=await page.evaluate(()=>chapter().revision_id);
        try{
          await page.evaluate(()=>{window.inspection=authorRunCurrentManuscriptEditorialAudit()});
          await next.ready();
          if(!await page.locator('details.chapter-plan').evaluate(el=>el.open)){
            await page.locator('details.chapter-plan > summary').click();
          }
          await page.locator('#chapterGoal').fill('找到退潮前的旧船票');
          assert.ok(await page.evaluate(()=>syncBackend()));
          next.release();await page.evaluate(()=>window.inspection);
          const info=await page.evaluate(()=>[chapter().revision_id,chapter().chapter_goal,chapter().review_status,
            authorManuscriptAuditTarget._editorialAudit.source,
            MoyuStudioEditorialAudit.isServerAuditing(authorManuscriptAuditTarget)]);
          assert.deepEqual(info,[revision,'找到退潮前的旧船票','unreviewed','local',false]);
        }finally{next.release()}
        await page.evaluate(()=>authorRunCurrentManuscriptEditorialAudit());
        const latest=await page.evaluate(()=>[chapter().review_status,authorManuscriptAuditTarget._editorialAudit.total_score]);
        assert.deepEqual(latest,['passed',96]);assert.equal(await body.inputValue(),'手写补充。'+auditTail);
      }finally{gate.release()}
    });
    console.log(JSON.stringify({passed:results.length===17&&results.every(x=>x.passed),cases:results,local_model_requests:calls}));
    if(results.length!==17||results.some(x=>!x.passed))process.exitCode=1;
  } finally {
    if(browser)await browser.close();
    if(app.exitCode===null){const stopped=once(app,'exit');app.kill();await stopped}
    await new Promise(done=>server.close(done));
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1});
