'use strict';
// Delay a response only after the real service has committed it. Check the
// editor, the acknowledged revision and a separate read from the service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const planPath = '/api/studio/outline/chapter-plan/materialize';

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
    async intercept(route, overrides = {}) {
      if (taken) return false;
      taken = true;
      const response = await route.fetch();
      ready.signal({status:response.status(), data:await response.json()});
      await resume.promise;
      await route.fulfill({response,...overrides});
      return true;
    },
  };
}
async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-navigation-'));
  const env = {PATH:process.env.PATH, HOME:tmp, TMPDIR:tmp, PYTHONDONTWRITEBYTECODE:'1',
    MOYU_DB:path.join(tmp,'work.sqlite3'), MOYU_CREDENTIALS_DIR:path.join(tmp,'creds'),
    MOYU_BACKUP_DIR:path.join(tmp,'backups'), MOYU_HOST:'127.0.0.1'};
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
  const errors = [], results = [];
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
      const bp = await api(id,'/api/blueprint');
      await api(id,'/api/blueprint',{expected_version:bp.version,blueprint:{
        ...bp.blueprint, volumes:[{id:'vol_book',title:'第一卷',chapters:[
          {id:'plan_end',title:'第三章 一起回家',goal:'回家'}]}]
      }}, 'PUT');
      return {id,first,second,branch:s.branch_id};
    };
    const read = book => api(book.id,'/api/state');
    browser = await chromium.launch({headless:true,env});
    const test = async (name, fn) => {
      const context = await browser.newContext({viewport:{width:1440,height:950},locale:'zh-CN'});
      const page = await context.newPage();
      page.setDefaultTimeout(14000);
      page.on('pageerror', e=>errors.push(e.message));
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
    const saved = page => page.waitForFunction(()=>!syncInFlight && !independentWrite &&
      !mergePending && !isDirty() && !saveError && backendOnline);
    const startPlan = async ({page,pause,setHook}) => {
      const gate = pause();
      setHook((route,location) => location===planPath && gate.intercept(route));
      await page.evaluate(()=>{window.planDone=authorMaterializeOnePlanAndOpen('vol_book','plan_end')});
      const response = await gate.ready();
      assert.equal(response.status,200);
      assert.ok(response.data.chapter.id);
      return {id:response.data.chapter.id, async finish(){
        gate.release();
        await page.evaluate(()=>window.planDone);
      }};
    };
    const switchBook = async (page,book) => assert.equal(await page.evaluate(({id,branch})=>{
      authorRememberProject({id,branch_id:branch});
      return authorSwitchProject(id);
    },book),true);
    const select = (page,id) => page.locator('#workbenchChapters [data-chapter="'+id+'"]').click();
    for(const variant of ['正文','书名','章序']){
      await test(`另一窗口改${variant}但检查项目不变，不把旧理由用到新稿`,async({page,book})=>{
        await page.evaluate(async()=>{
          const gate=await verifiedFinalGate();
          localStorage.setItem(finalOverrideKey(),JSON.stringify({
            reason:'作者已核对过这一版的正文',issues:gate.issues,exportCheck:gate.exportCheck}));
        });
        const changed=await read(book);
        if(variant==='正文')changed.chapters[0].body+='另一窗口改稿';
        if(variant==='书名')changed.project.title+='重命名';
        if(variant==='章序')changed.chapters.reverse();
        await api(book.id,'/api/state',changed,'PUT');
        const result=await page.evaluate(async()=>{
          try{return (await verifiedFinalGate()).allowed?'allowed':'blocked'}
          catch(error){return error.message}
        });
        assert.match(result,/稿件已变化|重新检查/);
      });
    }
    await test('旧版未标记稿次的覆盖理由需重新确认',async({page})=>{
      const allowed=await page.evaluate(async()=>{
        const gate=await verifiedFinalGate();
        localStorage.setItem(finalOverrideKey(),JSON.stringify({reason:'上个版本的旧授权说明',issues:gate.issues}));
        return (await verifiedFinalGate()).allowed;
      });
      assert.equal(allowed,false);
    });
    for(const limited of ['bytes','chapters']){
      await test(`超出回读上限仍可下载且明确提示分卷（${limited}）`,async({page,setHook})=>{
        setHook(async(route,location)=>{
          if(location!=='/api/export/manifest')return false;
          const response=await route.fetch(),json=await response.json();
          json.import_limits={...json.import_limits,[limited]:1};
          await route.fulfill({response,json});return true;
        });
        const hasWarning=await page.evaluate(async()=>{
          const gate=await verifiedFinalGate();
          localStorage.setItem(finalOverrideKey(),JSON.stringify({
            reason:'审阅完整的测试稿件并确认',issues:gate.issues,exportCheck:gate.exportCheck}));
          await markdownExport();
          return !!document.querySelector('[role="alertdialog"][aria-label="导入限制"]');
        });
        assert.ok(hasWarning);
        await page.getByRole('button',{name:'知道了',exact:true}).click();
        assert.equal(await page.locator('[role="alertdialog"][aria-label="导入限制"]').count(),0);
      });
    }
    for(const format of ['epub','markdown']){
      await test(`${format} 导出已生成再切书，不把原稿下载到新书名下`,async({page,setHook})=>{
        const next=await seed('切换后的书'+format);
        const ready=latch(),resume=latch();
        const downloads=[];
        page.on('download',d=>downloads.push(d.suggestedFilename()));
        setHook(async(route,location)=>{
          if(location!=='/api/export/'+format)return false;
          const response=await route.fetch();
          ready.signal(response.status());
          await resume.promise;
          await route.fulfill({response});return true;
        });
        await page.evaluate(async fmt=>{
          const gate=await verifiedFinalGate();
          localStorage.setItem(finalOverrideKey(),JSON.stringify({reason:'作者确认这份独立的审阅稿',issues:gate.issues,exportCheck:gate.exportCheck}));
          window.exportDone=fmt==='epub'?epubExport():markdownExport();
        },format);
        try{
          assert.equal(await untilReady(ready),200);
          await switchBook(page,next);
        }finally{resume.signal()}
        await page.evaluate(()=>window.exportDone);
        await page.waitForTimeout(120);
        assert.deepEqual(downloads,[]);
        assert.equal(await page.evaluate(()=>requestedProject),next.id);
      });
    }
    await test('单章建章等待时，保留继续手写的正文并读回书库',async ctx=>{
      const {page,book}=ctx, plan=await startPlan(ctx);
      const nextText='书稿新写的一行，石桥上有鸟。';
      await page.locator('#chapterBody').fill(nextText);
      await plan.finish();
      const visible=await page.evaluate(id=>chapter(id)?.body,book.first);
      assert.equal(visible,nextText);
      await saved(page);
      const stored=await read(book);
      assert.equal(stored.chapters.find(c=>c.id===book.first).body,nextText);
      assert.equal(stored.chapters.find(c=>c.id===plan.id).body,'');
      assert.equal(await page.evaluate(()=>confirmedState.head_revision),stored.head_revision);
    });
    await test('建章响应晚到时，停留在作者后选的章节',async ctx=>{
      const {page,book}=ctx, plan=await startPlan(ctx);
      await select(page, book.second);
      await plan.finish();
      assert.equal(await page.evaluate(()=>activeChapter),book.second);
      assert.equal(await page.locator('#chapterBody').inputValue(),(await read(book)).chapters[1].body);
      assert.equal(await page.evaluate(id=>!!chapter(id),plan.id),true);
    });
    await test('等待建章时切章再返回，旧回复不抢走光标',async ctx=>{
      const {page,book}=ctx,plan=await startPlan(ctx);
      await select(page,book.second);
      await select(page,book.first);
      await page.locator('#chapterBody').focus();
      await plan.finish();
      assert.equal(await page.evaluate(()=>activeChapter),book.first);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'chapterBody');
    });
    await test('普通建章并再次打开，只产生一份新正文',async ctx=>{
      const {page,book}=ctx, plan=await startPlan(ctx);
      await plan.finish();
      assert.equal(await page.evaluate(()=>activeChapter),plan.id);
      await page.evaluate(()=>authorMaterializeOnePlanAndOpen('vol_book','plan_end'));
      await saved(page);
      const stored=await read(book);
      assert.equal(stored.chapters.length,3);
      assert.equal(await page.evaluate(()=>confirmedState.head_revision),stored.head_revision);
      assert.equal(await page.evaluate(()=>activeChapter),plan.id);
    });
    await test('自动回到其他书后，建章回复不替换本书的正文列表',async ctx=>{
      const {page}=ctx, other=await seed('返回目标'),plan=await startPlan(ctx);
      assert.equal(await page.evaluate(async ({id,branch})=>{
        authorActivateProjectScope(id,branch); render(); return hydrate();
      },other),true);
      await plan.finish();
      assert.equal(await page.evaluate(()=>requestedProject),other.id);
      assert.deepEqual(await page.evaluate(()=>state.chapters.map(c=>c.id)),[other.first,other.second]);
      assert.equal(await page.locator('#chapterBody').inputValue(),'返回目标的原稿。');
    });
    await test('从全书待办切章，记住章节并清除前一章的选区',async({page,book})=>{
      await page.evaluate(id=>{
        const body=document.querySelector('#chapterBody');
        body.setSelectionRange(0,3); captureSelection();
        writingInboxOpenChapter(id);
      },book.second);
      assert.equal(await page.evaluate(()=>savedSelection?.chapter_id===activeChapter||!savedSelection),true);
      await page.reload();
      await page.waitForFunction(id=>requestedProject===id && backendOnline && view==='editor',book.id);
      assert.equal(await page.evaluate(()=>activeChapter),book.second);
    });
    await test('离开后重开旧书，回到离开前最后选中的章节',async({page,book})=>{
      const other=await seed('临时离开');
      await select(page,book.second);
      await switchBook(page,other);
      await switchBook(page,book);
      assert.equal(await page.evaluate(()=>activeChapter),book.second);
    });
    await test('旧书慢任务不占用新书刷新，也不显示旧错误',async({page,book,pause,setHook})=>{
      const other=await seed('新书任务');
      const gate=pause();
      const newPoll=latch();
      setHook((route,location,req)=>{
        if (location!=='/api/ai/queue') return false;
        if (req.headers()['x-moyu-project']===book.id)
          return gate.intercept(route,{status:503,json:{error:'旧书任务不可用'}});
        if (req.headers()['x-moyu-project']===other.id) newPoll.signal(true);
        return false;
      });
      await page.evaluate(()=>{window.firstPoll=refreshQueue()});
      await gate.ready();
      await switchBook(page,other);
      await page.evaluate(async ()=>{
        view='tasks'; render(); clearTimeout(queueTimer); await refreshQueue();
      });
      const calledBeforeOldResponse=await Promise.race([newPoll.promise,once(AbortSignal.timeout(3000),'abort').then(()=>false)]);
      gate.release();
      await page.evaluate(()=>window.firstPoll);
      const contents=await page.locator('#taskList').innerText();
      assert.ok(calledBeforeOldResponse,'新书刷新被旧书占用，显示为 '+contents);
      assert.doesNotMatch(contents,/旧书任务不可用/);
    });
    await test('档案保存目标字数 0，编辑器和书架都不显示虚构进度',async({page,book})=>{
      await page.locator('#topBookTitlePill').click();
      await page.locator('#pGoal').fill('0');
      await page.locator('.modal [data-ok]').click();
      await saved(page);
      assert.equal((await read(book)).project.goal,0);
      await page.locator('#topBookTitlePill').click();
      assert.equal(await page.locator('#pGoal').inputValue(),'0');
      await page.locator('#pGenre').fill('山水');
      await page.locator('.modal [data-ok]').click();
      await saved(page);
      assert.equal((await read(book)).project.goal,0);
      assert.match(await page.locator('.studio-tree-progress-row').first().textContent(),/未设目标/);
      await page.locator('#topBackHubBtn').click();
      const card=page.locator('[data-project-card="'+book.id+'"]');
      await page.waitForFunction(id=>authorProjects.find(p=>p.id===id)?.goal===0,book.id);
      assert.match(await card.locator('.studio-hub-words-inline').textContent(),/未设目标/);
      assert.equal(await card.locator('[role="progressbar"]').count(),0);
    });
    await test('错误目标字数不得覆盖原档案，合法数字可保存',async({page,book})=>{
      await page.locator('#topBookTitlePill').click();
      for (const input of ['-1','2.7','1000000001','']) {
        await page.locator('#pGoal').fill(input);
        await page.locator('.modal [data-ok]').click();
        assert.equal(await page.locator('#pGoal').count(),1,'应该保留输入框 '+input);
      }
      await page.locator('#pGoal').fill('123456');
      await page.locator('.modal [data-ok]').click();
      await saved(page);
      assert.equal((await read(book)).project.goal,123456);
    });
    await test('未关闭的旧档案不可改写新书',async({page,book})=>{
      const other=await seed('未改名的新书');
      await page.locator('#topBookTitlePill').click();
      await page.locator('#pTitle').fill('只属于第一本书的改名');
      await switchBook(page,other);
      if (await page.locator('#pTitle').count()) await page.locator('.modal [data-ok]').click();
      assert.equal(await page.evaluate(()=>state.project.title),'未改名的新书');
      await saved(page);
      assert.equal((await read(other)).project.title,'未改名的新书');
      assert.notEqual((await read(book)).project.title,'只属于第一本书的改名');
    });
    await test('从分卷详情跳到全书待办指定章节，正文立即可编辑',async({page,book})=>{
      await page.evaluate(async id=>{
        await authorEnsureBlueprintReady();
        await authorOpenCenterTarget({kind:'volume',id:'vol_book'},{ensureOutline:false});
        if(authorCenterTarget?.kind!=='volume')throw Error('目录没有正确打开');
        writingInboxOpenChapter(id);
      },book.second);
      assert.equal(await page.evaluate(()=>authorCenterTarget?.kind||''),'');
      assert.equal(await page.evaluate(()=>activeChapter),book.second);
      await page.locator('#chapterBody').fill('待办中写下的一句。');
      await saved(page);
      const stored=await read(book);
      assert.equal(stored.chapters[1].body,'待办中写下的一句。');
      assert.notEqual(stored.chapters[0].body,stored.chapters[1].body);
    });
    const acceptNext = page => page.once('dialog',dialog=>dialog.accept());
    await test('移入回收站的回复晚到，冲突窗口保留期间的新稿',async({page,book,pause,setHook})=>{
      const gate=pause();
      setHook((route,location,req)=>req.method()==='DELETE'&&location==='/api/chapters/'+book.first&&gate.intercept(route));
      acceptNext(page);
      await page.evaluate(()=>{window.recycleDone=authorDeleteChapterToRecycle(activeChapter)});
      assert.equal((await gate.ready()).status,200);
      const line='我在移入回收站的那一刻改了结尾。';
      await page.locator('#chapterBody').fill(line);
      gate.release();
      await page.evaluate(()=>window.recycleDone);
      assert.equal(await page.evaluate(id=>chapter(id)?.body,book.first),line);
      assert.match(await page.locator('[data-merge-dialog] textarea').first().inputValue(),/那一刻改了结尾/);
      await page.locator('[data-merge-dialog] [data-merge]').click();
      await saved(page);
      assert.equal((await read(book)).chapters.find(c=>c.id===book.first)?.body,line);
    });
    await test('另一窗口刚保存新稿，旧页面不可直接移走这一章',async({page,book})=>{
      const other=await read(book);
      other.chapters[0].body='来自另一窗口的新内容。';
      await api(book.id,'/api/state',other,'PUT');
      acceptNext(page);
      await page.evaluate(()=>authorDeleteChapterToRecycle(activeChapter));
      const stored=await read(book);
      assert.equal(stored.chapters.find(c=>c.id===book.first)?.body,'来自另一窗口的新内容。');
      assert.equal(stored.chapters.length,2);
    });
    await test('移入和恢复在线章节会读回原稿与原有版本',async({page,book})=>{
      const old=(await read(book)).chapters[0];
      acceptNext(page);
      const remove=page.locator('#workbenchChapters [data-chapter-delete="'+book.first+'"]');
      await remove.hover();
      await remove.click();
      await page.waitForFunction(id=>activeChapter===id,book.second);
      await saved(page);
      assert.equal(await page.evaluate(()=>activeChapter),book.second);
      assert.equal((await read(book)).chapters.length,1);
      await page.evaluate(()=>authorOpenRecycleBinModal());
      await page.locator('[data-restore-chapter="'+book.first+'"]').click();
      await page.waitForFunction(id=>!!chapter(id),book.first);
      await saved(page);
      const restored=(await read(book)).chapters.find(c=>c.id===book.first);
      assert.equal(restored?.body,old.body);
      assert.equal(restored?.revision_id,old.revision_id);
    });
    const offline=page=>page.evaluate(()=>{backendOnline=false;clearTimeout(syncTimer);clearTimeout(queueTimer)});
    await test('离线移入并恢复未同步的正文，重新连接后仍能读回',async({page,book})=>{
      await offline(page);
      const line='没有网时写的文字，未到书库。';
      await page.locator('#chapterBody').fill(line);
      acceptNext(page);
      await page.evaluate(()=>authorDeleteChapterToRecycle(activeChapter));
      assert.equal(await page.evaluate(id=>!!chapter(id),book.first),false);
      await page.evaluate(()=>authorOpenRecycleBinModal());
      await page.locator('[data-restore-chapter="'+book.first+'"]').click();
      assert.equal(await page.evaluate(id=>chapter(id)?.body,book.first),line);
      await page.evaluate(()=>reconnect());await saved(page);
      const stored=await read(book);
      assert.equal(stored.chapters[0].body,line);
      assert.equal(stored.chapters[1].id,book.second);
    });
    await test('离线新增的设定卡可以从回收站恢复全部内容',async({page,book})=>{
      await offline(page);
      const card={id:'local_card',type:'人物',name:'云朵',aliases:['白云'],description:'随着风而来。'};
      await page.evaluate(c=>{state.records.push(c);save()},card);
      acceptNext(page);
      await page.evaluate(id=>authorDeleteRecordToRecycle(id),card.id);
      assert.equal(await page.evaluate(id=>state.records.some(r=>r.id===id),card.id),false);
      await page.evaluate(()=>authorOpenRecycleBinModal());
      await page.locator('[data-restore-record="'+card.id+'"]').click();
      assert.deepEqual(await page.evaluate(id=>state.records.find(r=>r.id===id),card.id),card);
      await page.evaluate(()=>reconnect());await saved(page);
      const stored=(await read(book)).records.find(c=>c.id===card.id);
      assert.equal(stored.description,card.description);
      assert.deepEqual(stored.aliases,card.aliases);
    });
    await test('离线缓存写不进去时不移除原文',async({page,book})=>{
      await offline(page);
      await page.evaluate(()=>{
        const put=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          if(k.startsWith('moyu.studio.recycle.')) throw new DOMException('容量不足','QuotaExceededError');
          return put.call(this,k,v);
        };
      });
      const original=await page.locator('#chapterBody').inputValue();
      acceptNext(page);
      await page.evaluate(()=>authorDeleteChapterToRecycle(activeChapter));
      assert.equal(await page.evaluate(id=>chapter(id)?.body,book.first),original);
      assert.equal(await page.evaluate(()=>activeChapter),book.first);
    });
    const createRecord = async (page,book) => {
      const id='rec_'+book.id;
      await page.evaluate(id=>{
        state.records.push({id,name:'云岫',description:'初遇桥畔。',type:'人物',aliases:[]});
        save();
      },id);
      await saved(page);
      return id;
    };
    await test('只改了设定卡简介，另一窗口也不能用旧稿移除它',async({page,book})=>{
      const id=await createRecord(page,book);
      const other=await read(book);
      other.records.find(r=>r.id===id).description='新稿中她在湖边。';
      await api(book.id,'/api/state',other,'PUT');
      acceptNext(page);
      await page.evaluate(id=>authorDeleteRecordToRecycle(id),id);
      const stored=await read(book);
      assert.equal(stored.records.find(r=>r.id===id)?.description,'新稿中她在湖边。');
      assert.ok(stored.version>other.version,'仅修改简介也必须改变书稿版本');
    });
    await test('移除及恢复设定卡，连接正常时保留全部内容',async({page,book})=>{
      const id=await createRecord(page,book);
      const original=(await read(book)).records.find(r=>r.id===id);
      acceptNext(page);
      await page.evaluate(id=>authorDeleteRecordToRecycle(id),id);
      assert.ok(!(await read(book)).records.some(r=>r.id===id));
      await page.evaluate(()=>authorOpenRecycleBinModal());
      await page.locator('[data-restore-record="'+id+'"]').click();
      await page.waitForFunction(id=>state.records.some(r=>r.id===id),id);
      await saved(page);
      assert.deepEqual((await read(book)).records.find(r=>r.id===id),original);
    });
    await test('离线移除后回到书库并重开，仍可恢复没交给书库的最新稿',async({page,book})=>{
      await offline(page);
      const line='又一次写到暴雨，稿子只在本机。';
      await page.locator('#chapterBody').fill(line);
      acceptNext(page);
      await page.evaluate(()=>authorDeleteChapterToRecycle(activeChapter));
      await page.evaluate(()=>reconnect());
      await saved(page);
      assert.equal((await read(book)).chapters.length,1);
      await page.reload();
      await page.waitForFunction(id=>requestedProject===id && backendOnline && view==='editor',book.id);
      await page.evaluate(()=>authorOpenRecycleBinModal());
      await page.locator('[data-restore-chapter="'+book.first+'"]').click();
      await page.waitForFunction(id=>!!chapter(id),book.first);
      await saved(page);
      const stored=await read(book);
      assert.equal(stored.chapters[0].id,book.first);
      assert.equal(stored.chapters[0].body,line);
    });
    const disconnect=async(page,msg)=>{
      await page.route('**/api/state',r=>r.abort('failed'));
      await page.locator('#chapterBody').fill(msg);
      await page.waitForFunction(()=>!backendOnline&&!syncInFlight&&isDirty());
    };
    const drop=async(page,id,kind='chapters')=>{
      page.once('dialog',dialog=>dialog.accept());
      await page.evaluate(({id,kind})=>kind==='chapters'?authorDeleteChapterToRecycle(id):authorDeleteRecordToRecycle(id),{id,kind});
      await page.waitForFunction(({id,kind})=>!state[kind].some(i=>i.id===id),{id,kind});
    };
    const resolveRemote=async page=>{
      await page.unroute('**/api/state');
      await page.evaluate(()=>reconnect());
      const dlg=page.locator('[data-merge-dialog]');
      await dlg.waitFor();
      for(const select of await dlg.locator('[data-merge-choice]').all())await select.selectOption('remote');
      await dlg.locator('[data-merge]').click();await saved(page);
    };
    const reloadEditor=async(page,book)=>{
      await page.reload();
      await page.waitForFunction(id=>requestedProject===id && backendOnline && view==='editor' &&
        !!document.querySelector('#chapterBody') && !authorProjectSwitchActive && !queueLoading,book.id);
      await saved(page);
    };
    const offlineLine='离线改到一半的稿子。',savedLine='书库更新后的最新章稿。';
    const recycleConflict=async (page,book)=>{
      await disconnect(page,offlineLine);
      await drop(page,book.first);
      const other=await read(book);
      other.chapters[0].body=savedLine;await api(book.id,'/api/state',other,'PUT');
      await resolveRemote(page);
      assert.equal((await read(book)).chapters.find(c=>c.id===book.first)?.body,savedLine);
      await reloadEditor(page,book);
    };
    const openRecycle=async page=>{
      await page.evaluate(()=>authorOpenRecycleBinModal());
      await page.locator('#studioRecycleBody .studio-recycle-grid').waitFor();
    };
    await test('同章冲突选择书库稿后，离线副本可单独另存为新章',async({page,book})=>{
      await recycleConflict(page,book);
      const original=(await read(book)).chapters.find(c=>c.id===book.first);
      await page.setViewportSize({width:390,height:844});
      await openRecycle(page);
      assert.match(await page.locator('#studioRecycleBody').innerText(),/离线副本/);
      await page.locator('[data-copy-chapter="'+book.first+'"]').click();
      await saved(page);await reloadEditor(page,book);
      const stored=(await read(book)).chapters,copy=stored.find(c=>c.body===offlineLine);
      assert.equal(stored.length,3);
      assert.equal(stored.find(c=>c.id===book.first)?.body,savedLine);
      assert.equal(stored.find(c=>c.id===book.first)?.revision_id,original.revision_id);
      assert.ok(copy&&copy.id!==book.first&&copy.revision_id!==original.revision_id);
      assert.equal(await page.evaluate(()=>offlineRecycleEntries().chapters.size),0);
    });
    await test('同章离线副本和书库记录并存，恢复书库记录不会拿错稿',async({page,book})=>{
      await recycleConflict(page,book);
      await drop(page,book.first);await saved(page);
      await openRecycle(page);
      await page.locator('[data-restore-chapter="'+book.first+'"]').click();
      await page.waitForFunction(id=>!!chapter(id),book.first);
      await saved(page);
      assert.equal((await read(book)).chapters.find(c=>c.id===book.first)?.body,savedLine);
      await reloadEditor(page,book);await openRecycle(page);
      assert.equal(await page.locator('[data-copy-chapter="'+book.first+'"]').count(),1);
      assert.equal(await page.evaluate(id=>offlineRecycleEntries().chapters.get(id)?.item.body,book.first),offlineLine);
    });
    await test('同号设定卡分别恢复和另存，重开后两份描述和别名都在',async({page,book})=>{
      const card={id:'local_'+book.id,name:'阿川',description:'初始',aliases:['江川'],type:'人物'};
      await page.evaluate(c=>{state.records.push(c);save()},card);await saved(page);
      await disconnect(page,offlineLine);
      await page.evaluate(id=>{state.records.find(r=>r.id===id).description='离线设定';save()},card.id);
      await drop(page,card.id,'records');
      const other=await read(book);
      other.records.find(r=>r.id===card.id).description='书库新设定';await api(book.id,'/api/state',other,'PUT');
      await resolveRemote(page);
      await reloadEditor(page,book);
      await drop(page,card.id,'records');await saved(page);
      await openRecycle(page);
      await page.locator('[data-restore-record="'+card.id+'"]').click();
      await page.waitForFunction(id=>state.records.some(r=>r.id===id),card.id);
      await saved(page);
      assert.equal((await read(book)).records.find(c=>c.id===card.id)?.description,'书库新设定');
      await reloadEditor(page,book);await openRecycle(page);
      assert.equal(await page.locator('[data-copy-record="'+card.id+'"]').count(),1);
      await page.locator('[data-copy-record="'+card.id+'"]').click();
      await saved(page);await reloadEditor(page,book);
      const records=(await read(book)).records,copy=records.find(r=>r.description==='离线设定');
      assert.ok(copy&&copy.id!==card.id);
      assert.deepEqual(copy.aliases,card.aliases);
      assert.equal(records.find(c=>c.id===card.id)?.description,'书库新设定');
    });
    await test('另存离线稿时容量不足，原件和副本都保留，重试只产生一份新章',async({page,book})=>{
      await recycleConflict(page,book);
      await openRecycle(page);
      const copy=page.locator('[data-copy-chapter="'+book.first+'"]');
      assert.equal(await copy.count(),1);
      await page.evaluate(()=>{
        const put=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          if(k===draftCache.key)throw new DOMException('容量不足','QuotaExceededError');
          return put.call(this,k,v);
        };
        window.restoreQuota=()=>{Storage.prototype.setItem=put};
      });
      await copy.click();
      assert.deepEqual(await page.evaluate(id=>[state.chapters.length,chapter(id)?.body,
        offlineRecycleEntries().chapters.get(id)?.item.body],book.first),[2,savedLine,offlineLine]);
      await page.evaluate(()=>window.restoreQuota());
      await copy.click();
      await saved(page);
      const stored=(await read(book)).chapters;
      assert.equal(stored.length,3);
      assert.equal(stored.filter(row=>row.body===offlineLine).length,1);
    });
    await test('离线移除后重连，仍可单独恢复书库原文并把离线稿另存',async({page,book})=>{
      const first=(await read(book)).chapters[0];
      await disconnect(page,offlineLine);
      await drop(page,book.first);
      await page.unroute('**/api/state');
      await page.evaluate(()=>reconnect());await saved(page);
      await reloadEditor(page,book);
      await openRecycle(page);
      const original=page.locator('[data-restore-saved-chapter="'+book.first+'"]');
      assert.equal(await original.count(),1);
      await original.click();await page.waitForFunction(id=>!!chapter(id),book.first);
      await saved(page);
      await page.locator('[data-copy-chapter="'+book.first+'"]').click();
      await saved(page);
      const stored=(await read(book)).chapters;
      assert.equal(stored.length,3);
      assert.equal(stored.find(c=>c.id===first.id)?.body,first.body);
      assert.equal(stored.filter(c=>c.body===offlineLine).length,1);
    });

    await test('另一个窗口改了第二章，第一章恢复后仍保留原章序',async({page,book})=>{
      await disconnect(page,offlineLine);
      await drop(page,book.first);
      await page.unroute('**/api/state');await page.evaluate(()=>reconnect());await saved(page);
      await openRecycle(page);
      const other=await read(book);
      assert.equal(other.chapters.length,1);
      other.chapters[0].body=savedLine;await api(book.id,'/api/state',other,'PUT');
      await page.locator('[data-restore-chapter="'+book.first+'"]').click();
      await saved(page);const stored=(await read(book)).chapters;
      assert.equal(stored.find(c=>c.id===book.first)?.body,offlineLine);
      assert.equal(stored.find(c=>c.id===book.second)?.body,savedLine);
      assert.deepEqual(stored.map(c=>c.body),[offlineLine,savedLine]);
    });
    for(const [choice,label] of [['local','本页'],['remote','书库']]){
      await test('两个窗口同时调序，重开选择'+label+'章序，保留双方修改的正文',async({page,book})=>{
        const third={id:'end_'+book.id,title:'第三章 听风',body:'终章。',status:'草稿'};
        await page.evaluate(c=>{state.chapters.push(c);save()},third);await saved(page);
        await disconnect(page,offlineLine);
        const ours=[book.second,book.first,third.id],theirs=[book.first,third.id,book.second];
        await page.evaluate(ids=>{state.chapters=ids.map(id=>chapter(id));save()},ours);
        const other=await read(book);
        other.chapters.find(c=>c.id===book.second).body=savedLine;
        other.chapters=theirs.map(id=>other.chapters.find(c=>c.id===id));
        await api(book.id,'/api/state',other,'PUT');
        await page.unroute('**/api/state');await page.evaluate(()=>reconnect());
        const dlg=page.locator('[data-merge-dialog]');
        assert.equal(await dlg.count(),1);
        await page.reload();await dlg.waitFor();
        assert.match(await dlg.locator('strong').first().innerText(),/章节顺序/);
        assert.match(await dlg.locator('textarea[readonly]').first().inputValue(),/秋雨[\s\S]+石桥[\s\S]+听风/);
        assert.match(await dlg.locator('textarea[readonly]').last().inputValue(),/石桥[\s\S]+听风[\s\S]+秋雨/);
        await dlg.locator('[data-merge-choice]').selectOption(choice);
        await dlg.locator('[data-merge]').click();await saved(page);
        const rows=(await read(book)).chapters;
        assert.deepEqual(rows.map(c=>c.id),choice==='local'?ours:theirs);
        assert.equal(rows.find(c=>c.id===book.first).body,offlineLine);
        assert.equal(rows.find(c=>c.id===book.second).body,savedLine);
      });
    }
    await test('回收站加载时切书，旧书条目不能留在新书上',async({page,pause,setHook})=>{
      const other=await seed('没有旧记录的书');
      acceptNext(page);
      await page.evaluate(()=>authorDeleteChapterToRecycle(activeChapter));
      const gate=pause();
      setHook((route,location)=>location==='/api/studio/recycle-bin'&&gate.intercept(route));
      await page.evaluate(()=>authorOpenRecycleBinModal());
      assert.equal((await gate.ready()).status,200);
      await switchBook(page,other);
      gate.release();
      assert.equal(await page.locator('#studioRecycleModal').count(),0);
      assert.equal((await read(other)).chapters.length,2);
    });
    await test('强制刷新两次大纲，后发先到的新版不被旧大纲顶替',async({page,book,pause,setHook})=>{
      await page.waitForFunction(()=>!authorOutlineMetaPromise&&authorOutlineMeta.scope===authorOutlineScopeKey());
      const gate=pause(),guidePath='/api/studio/outline/volume-guide';
      await api(book.id,guidePath,{volume_id:'vol_book',main_target:'旧卷'});
      setHook((route,location)=>location==='/api/studio/outline/meta'&&gate.intercept(route));
      await page.evaluate(()=>{window.olderMeta=authorEnsureOutlineMetaReady({force:true})});
      const older=await gate.ready();
      assert.equal(older.status,200);
      assert.equal(older.data.volume_guides.vol_book.main_target,'旧卷');
      await api(book.id,guidePath,{volume_id:'vol_book',main_target:'新卷'});
      await page.evaluate(()=>authorEnsureOutlineMetaReady({force:true}));
      const target=()=>page.evaluate(()=>authorOutlineMeta.volume_guides.vol_book.main_target);
      assert.equal(await target(),'新卷');
      gate.release();
      await page.evaluate(()=>window.olderMeta);
      assert.equal(await target(),'新卷');
    });
    await test('两次读取规划进度，慢回复不得把新进度退回上一步',async({page,pause,setHook})=>{
      const gate=pause();
      let n=0;
      setHook((route,location)=>{
        if(location!=='/api/planning-workflows')return false;
        const data={workflows:[{id:'same',stage:++n===1?'volumes':'chapters'}]};
        if(n===1)return gate.intercept(route,{json:data});
        return route.fulfill({json:data}).then(()=>true);
      });
      await page.evaluate(()=>{
        view='blueprint';authorPlanningSelected='same';window.olderPlan=authorLoadPlanning();
      });
      await gate.ready();
      await page.evaluate(()=>authorLoadPlanning());
      gate.release();
      await page.evaluate(()=>window.olderPlan);
      assert.equal(await page.evaluate(()=>authorPlanning.stage),'chapters');
    });
    const wizardInput = {
      blueprint:{premise:'只有这一本书有的河灯。',volumes:[{id:'vol_summer',title:'第一卷 夏',
        chapters:[{id:'plan_wizard',title:'第三章 河灯',goal:'送灯',pov:'守灯人',hook:'归来',
          scenes:[{id:'scene_light',title:'秋水',location:'桥边',pov:'守灯人',goal:'把灯放在河面'}]}]}]},
      direction:{title:'七月河灯'}, worldCards:[{name:'江宁',type:'人物',description:'她来送灯。'}],
    };
    await test('开书助手读取旧书大纲时切换，新书不能被建章或写入人物',async({page,pause,setHook})=>{
      const target=await seed('新书不应被覆盖'),gate=pause(),before=await read(target);
      const original=await api(target.id,'/api/blueprint');
      await page.waitForFunction(()=>!authorEditorBlueprintRequest);
      setHook((route,location,req)=>location==='/api/blueprint'&&req.method()==='GET'&&
        req.headers()['x-moyu-project']!==target.id&&gate.intercept(route));
      await page.evaluate(input=>{
        window.wizDone=authorFinalizeWizardBook(input).then(()=>true,()=>false);
      },wizardInput);
      assert.equal((await gate.ready()).status,200);
      await switchBook(page,target);
      gate.release();
      await page.evaluate(()=>window.wizDone);
      assert.equal(await page.evaluate(()=>requestedProject),target.id);
      const after=await read(target);
      assert.equal((await api(target.id,'/api/blueprint')).version,original.version);
      assert.deepEqual(after.chapters,before.chapters);
      assert.deepEqual(after.records,before.records);
    });
    await test('保留开头提示后继续创作的正文，开书助手不能将整章当成样例清理',async({page,book})=>{
      const line='把故事写在这里。\n\n这几行是我昨晚写下的正文，风追着灯影。';
      await page.evaluate(line=>{
        Object.assign(chapter(),{title:'第一章 还没有开始的故事',body:line});save();render();
      },line);
      await saved(page);
      await page.evaluate(input=>authorFinalizeWizardBook(input),wizardInput);
      await saved(page);
      const after=await read(book);
      assert.equal(after.chapters.find(ch=>ch.id===book.first)?.body,line);
      assert.ok(after.chapters.some(ch=>ch.title==='第三章 河灯'));
      assert.equal(after.records.filter(r=>r.name==='江宁').length,1);
    });
    await test('只有章纲还没写正文的第一章也不能被开书助手清理',async({page,book})=>{
      await page.evaluate(()=>{
        Object.assign(chapter(),{title:'第一章',body:'',chapter_goal:'这是作者亲自拟的章纲'});save();render();
      });
      await saved(page);
      await page.evaluate(input=>authorFinalizeWizardBook(input),wizardInput);
      await saved(page);
      const after=await read(book);
      assert.equal(after.chapters.find(ch=>ch.id===book.first)?.chapter_goal,'这是作者亲自拟的章纲');
      assert.ok(after.chapters.some(ch=>ch.title==='第三章 河灯'));
    });
    await test('伏笔弹窗保留旧书输入，确认时不可以写到新书',async({page,book})=>{
      const other=await seed('新书无伏笔');
      await page.evaluate(()=>authorQuickPlotModal());
      await page.locator('#quickPlotText').fill('旧书的桥头有一把暗锁。');
      await switchBook(page,other);
      await page.evaluate(async()=>{
        const form=document.querySelector('#quickPlotText')?.closest('form');
        if(form)await form.onsubmit({preventDefault(){}});
      });
      assert.equal((await read(other)).plot.setup.length,0);
      assert.equal((await read(book)).plot.setup.length,0);
    });
    await test('起名器在切书后不能再把原来的人名存进新书',async({page})=>{
      const other=await seed('新书不增加人物'),prior=(await read(other)).records;
      await page.evaluate(()=>authorOpenToolkitModal('names'));
      await page.locator('[data-name-save]').first().waitFor();
      await switchBook(page,other);
      await page.evaluate(async()=>{await document.querySelector('[data-name-save]')?.onclick()});
      assert.deepEqual((await read(other)).records,prior);
    });
    await test('上本书的批量连写窗口不能在另一本书自动补章',async({page})=>{
      const other=await seed('无关书稿');
      await page.evaluate(()=>authorOpenBatchRunnerModal());
      await page.locator('[data-batch-add-ch]').waitFor();
      await switchBook(page,other);
      await page.evaluate(async()=>{
        document.querySelector('[data-batch-add-ch]')?.click();
        await operationChain;
      });
      assert.equal((await read(other)).chapters.length,2);
    });
    await test('离线添加伏笔只保存一份，重连后可以回读',async({page,book})=>{
      await offline(page);
      await page.evaluate(()=>authorQuickPlotModal());
      await page.locator('#quickPlotText').fill('手中的钥匙少了半边。');
      await page.evaluate(async()=>{
        const form=document.querySelector('#quickPlotText').closest('form');
        await form.onsubmit({preventDefault(){}});
        if(form.isConnected)await form.onsubmit({preventDefault(){}});
      });
      assert.equal(await page.evaluate(()=>state.plot.setup.length),1);
      await page.evaluate(()=>reconnect());
      await saved(page);
      assert.deepEqual((await read(book)).plot.setup.map(row=>row.text),['手中的钥匙少了半边。']);
    });

    const openOutline = async (page,kind) => {
      await page.evaluate(kind=>authorOpenCenterTarget(kind==='volume'?{kind,id:'vol_book'}:
        {kind,volumeId:'vol_book',planId:'plan_end'}),kind);
      await page.locator(kind==='volume'?'#studioVolumeWorkspace':'#studioChapterPlanWorkspace').waitFor();
    };
    // Stubs cover the two long model replies only. The editor, navigation and
    // blueprint storage use the actual local service with an empty model setup.
    const pauseGuide = async (page,setHook) => {
      const sent=latch(),resume=latch(),done=latch();
      setHook(async(route,location)=>{
        if(location!=='/api/studio/outline/volume-guide/generate')return false;
        sent.signal();await resume.promise;
        await route.fulfill({json:{source:'local',volume_guide:{main_target:'旧书的山路'}}});
        done.signal();return true;
      });
      await page.locator('[data-volume-ai-guide]').click();
      await untilReady(sent);
      return async()=>{
        resume.signal();await untilReady(done);
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
      };
    };
    await test('卷纲慢回复与新书同名分卷隔离',async({page,setHook})=>{
      const other=await seed('同号分卷');
      await openOutline(page,'volume');
      const resume=await pauseGuide(page,setHook);
      try{await switchBook(page,other);await openOutline(page,'volume')}
      finally{await resume()}
      assert.notEqual(await page.locator('#studioVolMainTarget').inputValue(),'旧书的山路');
      assert.notEqual(await page.evaluate(()=>authorOutlineMeta.volume_guides.vol_book?.main_target),'旧书的山路');
    });
    await test('卷纲生成等待中继续输入，慢回复不能清空手写卷纲',async({page,setHook})=>{
      await openOutline(page,'volume');
      const resume=await pauseGuide(page,setHook);
      try{await page.locator('#studioVolMainTarget').fill('这是作者刚写的内容。')}
      finally{await resume()}
      assert.equal(await page.locator('#studioVolMainTarget').inputValue(),'这是作者刚写的内容。');
    });
    await test('阶段保存失败，禁止继续审稿和发出额外请求',async({page,setHook})=>{
      await openOutline(page,'volume');
      await page.evaluate(()=>{
        authorOutlineMeta.stages_by_volume.vol_book=[{id:'fixture_stage',volume_id:'vol_book',
          stage_name:'找钥匙',start_chapter:1,end_chapter:3}];
        return authorOpenCenterTarget({kind:'stage',volumeId:'vol_book',stageId:'fixture_stage'},{ensureOutline:false});
      });
      await page.locator('#studioStageOverview').fill('闸门很高，铁锈没过手背。');
      let saves=0,audits=0;
      setHook(async(route,location)=>{
        if(location==='/api/studio/outline/stages/save'){
          saves++;await route.fulfill({status:409,json:{error:'阶段已变化'}});return true;
        }
        if(location==='/api/studio/outline/stage/audit'){
          audits++;await route.fulfill({status:409,json:{error:'测试中应当不发送'}});return true;
        }
        return false;
      });
      await page.locator('[data-stage-audit]').click();
      await page.waitForFunction(()=>document.querySelector('[data-stage-audit]')?.disabled===false);
      assert.equal(saves,1);assert.equal(audits,0);
      assert.equal(await page.locator('#studioStageOverview').inputValue(),'闸门很高，铁锈没过手背。');
    });
    await test('章纲添加场景后立即重开，书库里有新场景',async({page,book})=>{
      await openOutline(page,'chapter_plan');
      await page.locator('[data-plan-add-scene]').click();
      await page.locator('.studio-scene-edit-card').first().waitFor();
      await page.waitForFunction(()=>!authorBlueprintPromise&&!authorBlueprintDirty&&!independentWrite);
      const bp=await api(book.id,'/api/blueprint');
      assert.equal(bp.blueprint.volumes[0].chapters[0].scenes.length,1);
      await page.reload();
      await page.waitForFunction(id=>requestedProject===id&&backendOnline&&view==='editor',book.id);
      await openOutline(page,'chapter_plan');
      assert.equal(await page.locator('.studio-scene-edit-card').count(),1);
    });
    await test('章纲移除场景后重开，保留相邻场景和唯一编号',async({page,book})=>{
      const {blueprint,version}=await api(book.id,'/api/blueprint');
      const scenes=[{id:'rain',title:'一场雨',goal:'赶路',location:'城郊',pov:'路人'},
        {id:'return',title:'归来',goal:'重逢',location:'老宅',pov:'主人'}];
      blueprint.volumes[0].chapters[0].scenes=scenes;
      await api(book.id,'/api/blueprint',{blueprint,expected_version:version},'PUT');
      await page.evaluate(()=>authorEnsureBlueprintReady({force:true}));
      await openOutline(page,'chapter_plan');
      await page.locator('[data-scene-remove="0"]').click();
      await page.waitForFunction(()=>document.querySelectorAll('.studio-scene-edit-card').length===1&&
        !authorBlueprintPromise&&!authorBlueprintDirty&&!independentWrite);
      const bp=await api(book.id,'/api/blueprint');
      assert.deepEqual(bp.blueprint.volumes[0].chapters[0].scenes.map(s=>s.id),['return']);
      assert.equal(bp.blueprint.volumes[0].chapters[0].scenes[0].pov,'主人');
    });
    await test('错误作品或版本的任务不能进入当前书的候选缓存',async({page,book})=>{
      const samples=await page.evaluate(()=>{
        const source=candidateSource('continue',chapter());
        return [{...source,project_id:'another'},{...source,branch_id:'other_version'}].map((s,i)=>{
          const ai_run_id='scope_probe_'+i;
          const result=receiveCandidateJob({source:s,id:'job_'+i,ai_run_id,task:'continue',
            status:'success',result:{text:'错误作品内容',safe_to_apply:true}});
          persistCandidates({immediate:true});
          return {accepted:!!result,cached:candidateStore.has(ai_run_id),stored:loadCandidates().has(ai_run_id)};
        });
      });
      assert.deepEqual(samples,Array(2).fill({accepted:false,cached:false,stored:false}));
      assert.equal((await read(book)).chapters.length,2);
    });
    await test('同一候选编号收到错章的回复，保留作者修改和原稿定位',async({page,book})=>{
      const result=await page.evaluate(({first,second})=>{
        const id='conflict_run',job={task:'continue',status:'success',id:'job_c',ai_run_id:id,
          source:candidateSource('continue',chapter(first)),result:{text:'最初的候选',safe_to_apply:true}};
        const firstDraft=receiveCandidateJob(job);
        firstDraft.author_edited=true;firstDraft.text='作者已经手工修改。';
        persistCandidates({immediate:true});
        const accepted=receiveCandidateJob({...job,source:candidateSource('continue',chapter(second)),
          result:{text:'另一个章节',safe_to_apply:true}});
        const kept=candidateStore.get(id);
        return {accepted:!!accepted,chapter:kept.source.chapter_id,text:kept.text};
      },book);
      assert.deepEqual(result,{accepted:false,chapter:book.first,text:'作者已经手工修改。'});
    });
    await test('手工修改已完成的候选，延迟的进行中状态不能重新打开旧任务',async({page,book})=>{
      const result=await page.evaluate(()=>{
        const id='ordered_run',job={task:'continue',status:'success',id:'job_done',ai_run_id:id,
          source:candidateSource('continue',chapter()),result:{text:'最初的候选',safe_to_apply:true}};
        const first=receiveCandidateJob(job);
        first.author_edited=true;first.text='作者把候选改好了。';
        persistCandidates({immediate:true});
        receiveCandidateJob({...job,status:'running',result:null});
        const row=candidateStore.get(id);
        return {done:row.complete,status:row.job_status,text:row.text,chapter:row.source.chapter_id};
      });
      assert.deepEqual(result,{done:true,status:'success',text:'作者把候选改好了。',chapter:book.first});
    });
    await test('双版本比较在切书时关闭，避免从旧窗口继续生成',async({page})=>{
      const other=await seed('不需要比较的书');
      await page.evaluate(()=>authorOpenABCompareModal());
      await page.locator('#studioABCompareModal').waitFor();
      await switchBook(page,other);
      assert.equal(await page.locator('#studioABCompareModal').count(),0);
    });
    await test('编辑计数保持光标、目录折叠与原始正文，支持空格及增补区汉字',async({page,book})=>{
      const before=await read(book);
      const text='登楼　\t𠮷🌊\n\n暮色。 \u00a0\ufeff';
      const net=s=>Array.from(s.replace(/\s/g,'')).length;
      const input=page.locator('#chapterBody');
      const id=await page.evaluate(()=>activeChapter);
      const remaining=before.chapters.filter(c=>c.id!==id).reduce((n,c)=>n+net(c.body),0);
      const original=before.chapters.find(c=>c.id===id).body;
      await page.evaluate(()=>{
        const row=document.querySelector('#workbenchChapters [data-tree-toggle="ch:master"]');
        if(row.getAttribute('aria-expanded')==='true')row.click();
      });
      await input.fill(text);
      async function matches(body) {
        const total=net(body)+remaining;
        const current=await page.evaluate(id=>({
          count:document.querySelector('#liveCount').textContent,
          row:document.querySelector('#workbenchChapters .studio-tree-progress-row span').textContent,
          tooltip:document.querySelector('#workbenchChapters [data-chapter="'+id+'"]').title,
          collapsed:document.querySelector('#workbenchChapters [data-tree-toggle="ch:master"]').getAttribute('aria-expanded')
        }),id);
        assert.equal(current.count,net(body)+' 字');
        assert.equal(parseInt(current.row,10),total);
        assert.ok(current.tooltip.includes('（'+net(body)+' 字'));
        assert.equal(current.collapsed,'false');
        assert.equal(await input.inputValue(),body);
      }
      assert.equal(await input.evaluate(el=>document.activeElement===el&&el.selectionStart===el.value.length),true);
      await matches(text);
      await input.press('Control+z');await matches(original);
      await input.press('Control+Shift+z');await matches(text);
      await saved(page);
      assert.equal((await read(book)).chapters.find(c=>c.id===id).body,text);
      const hub=(await api(null,'/api/studio/projects/hub')).projects.find(p=>p.id===book.id);
      assert.equal(hub.characters,net(text)+remaining);
    });
    await test('窄窗口从收起助手的编辑器返回大厅，隐藏浮钮，回书后能再展开',async({page,book})=>{
      await page.setViewportSize({width:390,height:844});
      await page.evaluate(()=>authorSetRightCollapsed(true,{persist:true,userAction:true}));
      const handle=page.locator('[data-right-pane-reopen]');
      assert.ok(await handle.isVisible());
      await page.locator('#topBackHubBtn').click();
      await page.locator('[data-project-card="'+book.id+'"]').waitFor();
      assert.ok(await handle.isHidden());
      await page.locator('[data-project-open="'+book.id+'"]').click();
      await page.locator('#chapterBody').waitFor();
      await handle.waitFor();await handle.click();
      assert.ok(await handle.isHidden());
    });
    await test('导出只去掉与章名完全相同的开头标题，正文复制及后文同名段落原样保留',async({page})=>{
      const result=await page.evaluate(()=>{
        const pub=MoyuStudioPublisher;
        const chapter={title:'第一章 石桥',body:'\ufeff第一章 石桥\r\n星落。\n第一章 石桥'};
        const copies=pub.toPlatformPlainText(chapter,{includeTitle:false}).text;
        const full=pub.buildFullTxt({title:'夜渡'},[chapter]);
        const sample=(title,body)=>pub.toPlatformPlainText({title,body},{includeTitle:true}).text.split(/\n+/).map(s=>s.trim());
        return {copies,full,plain:sample('雨','雨\n停了。'),quote:sample('第一章','> 第一章\n停了。'),
          other:sample('第一章','第一章 风起\n停了。'),heading:sample('无名','## 无名 ##\n终了。')};
      });
      assert.equal(result.copies.split('第一章 石桥').length,3);
      assert.equal(result.full.split('第一章 石桥').length,3);
      assert.deepEqual(result.plain,['雨','雨','停了。']);
      assert.deepEqual(result.quote,['第一章','第一章','停了。']);
      assert.deepEqual(result.other,['第一章','第一章 风起','停了。']);
      assert.deepEqual(result.heading,['无名','终了。']);
    });
    await test('已有两章正文和一份独立待建章纲，连建两份章纲分别为第四、第五章',async({page,book})=>{
      for(const index of [4,5]){
        await page.evaluate(async()=>{
          await authorOpenCenterTarget({kind:'volume',id:'vol_book'});
          await authorCreateAndOpenChapterPlan('vol_book');
        });
        const text='第 '+index+' 章';
        assert.equal(await page.locator('#studioPlanTitleInput').inputValue(),text);
        assert.ok((await page.locator('#studioChapterPlanWorkspace .studio-volume-meta strong').textContent()).includes(text));
      }
      const bp=(await api(book.id,'/api/blueprint')).blueprint;
      assert.deepEqual(bp.volumes[0].chapters.map(c=>c.title),['第三章 一起回家','第 4 章','第 5 章']);
      assert.equal((await read(book)).chapters.length,2);
    });
    await test('同名的未关联章纲不向已有正文章回写目标或视角',async({page,book})=>{
      const before=(await read(book)).chapters[0];
      await page.evaluate(()=>authorOpenCenterTarget({kind:'chapter_plan',volumeId:'vol_book',planId:'plan_end'}));
      await page.locator('#studioPlanTitleInput').fill(before.title);
      await page.locator('#studioPlanGoal').fill('这只属于同名的另一章。');
      const persisted=page.waitForResponse(r=>r.url().endsWith('/api/studio/outline/chapter-ext')&&r.request().method()==='POST');
      await page.locator('[data-plan-save]').click();
      assert.equal((await persisted).status(),200);
      await saved(page);
      const now=(await read(book)).chapters[0];
      assert.equal(now.chapter_goal,before.chapter_goal);
      assert.equal(now.body,before.body);
      assert.ok(await page.locator('[data-plan-materialize-open]').isVisible());
    });
    await test('新章纲保存回复迟到不把作者从后选的正文带走',async({page,book,pause,setHook})=>{
      await page.evaluate(()=>authorOpenCenterTarget({kind:'volume',id:'vol_book'}));
      const gate=pause();
      setHook((route,location)=>location==='/api/blueprint'&&route.request().method()==='PUT'&&gate.intercept(route));
      await page.evaluate(()=>{window.planWrite=authorCreateAndOpenChapterPlan('vol_book')});
      assert.equal((await gate.ready()).status,200);
      await page.locator('#workbenchChaptersTab').click();await select(page,book.second);
      gate.release();
      await page.evaluate(()=>window.planWrite);
      assert.equal(await page.evaluate(()=>activeChapter),book.second);
      assert.ok(await page.locator('#chapterBody').isVisible());
      assert.equal((await api(book.id,'/api/blueprint')).blueprint.volumes[0].chapters.length,2);
    });

    await test('改章名和完成状态时目录跟着更新，正文不被替换',async({page,book})=>{
      const initial=await read(book);
      const title='第一章 <远航> 与星光';
      await page.locator('#chapterTitle').fill(title);
      const row=page.locator('#workbenchChapters [data-chapter="'+book.first+'"]');
      assert.equal(await row.locator('.studio-ch-title').textContent(),title);
      for(const [status,completed] of [['进行中',0],['完成',1],['草稿',0]]){
        await page.locator('#chapterStatus').selectOption({label:status});
        assert.ok((await row.getAttribute('title')).includes(status));
        assert.ok((await page.locator('#workbenchChapters .studio-tree-master-meta').textContent()).includes(completed+'/2 已完稿'));
      }
      await saved(page);
      const current=(await read(book)).chapters[0];
      assert.equal(current.title,title);
      assert.equal(current.body,initial.chapters[0].body);
      assert.equal(current.status,'草稿');
    });
    await test('其他窗口修改第二章，第一章保留光标与正在编辑的文字，目录同步新稿',async({page,book})=>{
      const server=await read(book);
      server.chapters[1].title='桥上的夜雨';
      server.chapters[1].body='远处飘来　几朵云 🌦️。';
      const remote=await api(book.id,'/api/state',server,'PUT');
      const body=page.locator('#chapterBody');
      await body.fill('此刻的第一章。');
      await body.evaluate(el=>el.setSelectionRange(2,3));
      await page.evaluate(data=>receiveState(data),remote);
      const row=page.locator('#workbenchChapters [data-chapter="'+book.second+'"]');
      assert.ok((await row.textContent()).includes('桥上的夜雨'));
      assert.ok((await row.getAttribute('title')).includes(Array.from(server.chapters[1].body.replace(/\s/g,'')).length+' 字'));
      assert.deepEqual(await body.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el===document.activeElement]),['此刻的第一章。',2,3,true]);
      await page.evaluate(()=>syncBackend());
      await saved(page);
      const result=await read(book);
      assert.deepEqual(result.chapters.map(c=>c.body),['此刻的第一章。',server.chapters[1].body]);
    });
    const prepareNewBook=async(page,title,rule)=>{
      await page.locator('#topBackHubBtn').click();
      await page.locator('[data-action="createProject"]').click();
      await page.locator('#newBookTitle').fill(title);
      await page.locator('#newBookProtagonist').fill('度衡');
      await page.locator('.studio-conception-inline-prompt summary').click();
      await page.locator('#newBookCustomSystemPrompt').fill(rule);
      await page.evaluate(()=>{
        const form=document.querySelector('#newBookTitle').closest('form');
        const submit=form.onsubmit;
        form.onsubmit=e=>{window.newBookSubmit=submit.call(form,e)};
      });
      return async()=>{await page.locator('.author-form [type="submit"]').click()};
    };
    await test('开书后继承模型回复迟到，规则只写进刚创建的书，不能写进后来切换的作品',async({page,book,pause,setHook})=>{
      const gate=pause(),rule='第一场夜戏只属于新建的灯塔。';
      const submit=await prepareNewBook(page,'晚归的灯塔',rule);
      setHook((route,loc,req)=>loc==='/api/studio/model-connections/sync-to-project'&&
        req.method()==='POST'&&!!req.postDataJSON().target_project_id&&gate.intercept(route));
      await submit();await gate.ready();
      const owner=await page.evaluate(()=>requestedProject);
      assert.notEqual(owner,book.id);
      if(await page.locator('.author-form [data-close]').isVisible())await page.locator('.author-form [data-close]').click();
      await switchBook(page,book);
      gate.release();await page.evaluate(()=>window.newBookSubmit);await saved(page);
      const matching=row=>row.type==='规则'&&row.description===rule;
      const here=(await read(book)).records.filter(matching).length;
      const there=(await api(owner,'/api/state')).records.filter(matching).length;
      assert.deepEqual({here,there},{here:0,there:1});
      assert.equal(await page.evaluate(()=>requestedProject),book.id);
      const hub=(await api(null,'/api/studio/projects/hub')).projects;
      assert.equal(hub.find(p=>p.id===owner).protagonist,'度衡');
    });
    await test('创建回执丢失，原表重试只建一本书和一张规则卡',async({page,setHook})=>{
      const title='收到两次的信',rule='只允许一个寄信人。';
      const submit=await prepareNewBook(page,title,rule);
      let first=true;
      setHook(async(route,location,req)=>{
        if(!first||location!=='/api/projects'||req.method()!=='POST')return false;
        first=false;
        const reply=await route.fetch();assert.equal(reply.status(),201);
        await route.abort('failed');return true;
      });
      await submit();await page.evaluate(()=>window.newBookSubmit);
      assert.ok((await page.locator('.author-form .form-error').textContent()).trim());
      assert.equal(await page.locator('#newBookCustomSystemPrompt').inputValue(),rule);
      await submit();await page.evaluate(()=>window.newBookSubmit);
      const books=(await api(null,'/api/projects')).projects.filter(b=>b.title===title);
      assert.equal(books.length,1);
      const target=await read(books[0]);
      assert.equal(target.records.filter(c=>c.description===rule).length,1);
      assert.equal(await page.evaluate(()=>requestedProject),books[0].id);
    });
    await test('新书档案提交失败时保留表单和原书，改正后只生成一次',async({page,book,setHook})=>{
      const title='重填的档案',rule='海港里没有钟。';
      const submit=await prepareNewBook(page,title,rule);
      let fail=true;
      setHook(async(route,loc,req)=>{
        if(req.method()!=='POST'||!fail)return false;
        if((loc==='/api/projects'&&req.postDataJSON().initial_profile)||/^\/api\/studio\/projects\/[^/]+\/profile$/.test(loc)){
          fail=false;
          await route.fulfill({status:400,json:{error:'测试档案字段不合法'}});return true;
        }
        return false;
      });
      await submit();await page.evaluate(()=>window.newBookSubmit);
      assert.equal(await page.evaluate(()=>requestedProject),book.id);
      const books=async()=>(await api(null,'/api/projects')).projects.filter(b=>b.title===title);
      assert.equal((await books()).length,0);
      assert.match(await page.locator('.author-form .form-error').textContent(),/档案/);
      assert.equal(await page.locator('#newBookCustomSystemPrompt').inputValue(),rule);
      await page.locator('#newBookProtagonist').fill('改名的度衡');
      await submit();await page.evaluate(()=>window.newBookSubmit);
      const stored=await books();
      assert.equal(stored.length,1);
      assert.equal((await read(stored[0])).records.filter(c=>c.description===rule).length,1);
      assert.equal((await api(null,'/api/studio/projects/hub')).projects.find(p=>p.id===stored[0].id).protagonist,'改名的度衡');
    });
    const openQuickBook=async(page,title)=>{
      await page.locator('#topBackHubBtn').click();
      await page.locator('[data-action="createProject"]').click();
      await page.locator('[data-switch-to-ai-wizard]').click();
      await page.locator('[data-wiz-skip-toggle]').click();
      await page.locator('#wizSkipTitle').fill(title);
      await page.locator('#wizSkipPremise').fill('一封错寄的信。');
    };
    await test('跳过引导极速建书时丢失回执，保留输入且重试只产生一本',async({page,book,setHook})=>{
      const title='第二封回信';
      const before=await read(book);
      await openQuickBook(page,title);
      let blocked=false;
      setHook(async (route,location,req)=>{
        if(blocked||location!=='/api/projects'||req.method()!=='POST')return false;
        blocked=true;
        const res=await route.fetch();assert.equal(res.status(),201);
        await route.abort('failed');return true;
      });
      await page.locator('[data-wiz-skip-go]').click();
      await page.locator('.studio-wiz-modal .form-error').waitFor();
      assert.equal(await page.locator('#wizSkipTitle').inputValue(),title);
      assert.equal(await page.locator('#wizSkipPremise').inputValue(),'一封错寄的信。');
      await page.locator('[data-wiz-skip-go]').click();
      await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
      const matches=(await api(null,'/api/projects')).projects.filter(p=>p.title===title);
      assert.equal(matches.length,1);
      assert.equal(await page.evaluate(()=>requestedProject),matches[0].id);
      assert.equal((await read(matches[0])).project.summary,'一封错寄的信。');
      assert.deepEqual((await read(book)).chapters,before.chapters);
    });
    await test('快速建书后第一次打开失败，原窗口再次点击只打开已建作品',async({page,setHook})=>{
      const title='山谷里有风';
      await openQuickBook(page,title);
      let fails=true,pid='';
      setHook(async(route,loc,req)=>{
        if(loc==='/api/projects'&&req.method()==='POST'){
          const reply=await route.fetch();pid=(await reply.json()).project.id;
          await route.fulfill({response:reply});return true;
        }
        if(fails&&pid&&loc==='/api/state'&&req.headers()['x-moyu-project']===pid&&req.method()==='GET'){
          await route.fulfill({status:503,json:{error:'打开失败'}});return true;
        }
        return false;
      });
      await page.locator('[data-wiz-skip-go]').click();
      await page.locator('.studio-wiz-modal .form-error').waitFor();
      fails=false;
      await page.locator('[data-wiz-skip-go]').click();
      await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
      const all=(await api(null,'/api/projects')).projects;
      assert.equal(all.filter(p=>p.title===title).length,1);
      assert.equal(await page.evaluate(()=>requestedProject),pid);
      assert.equal((await api(pid,'/api/state')).project.summary,'一封错寄的信。');
    });
    assert.deepEqual(errors,[]);
    // 共享浏览器存储与同一个本机服务。两扇窗口的作品、章节和写入目标都必须独立。
    const waitEditor = p => p.waitForFunction(()=>typeof backendOnline!=='undefined' && backendOnline &&
      view==='editor' && !authorProjectSwitchActive && !queueLoading && !!document.querySelector('#chapterBody'));
    const openSibling = async (page,target) => {
      const peer=await page.context().newPage();
      peer.setDefaultTimeout(14000);
      peer.on('pageerror',err=>errors.push(err.message));
      await peer.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
      await peer.goto(base);
      await peer.locator('[data-project-open="'+target.id+'"]').click();
      await waitEditor(peer);
      assert.equal(await peer.evaluate(()=>state.project.id),target.id);
      return peer;
    };
    const editorPosition = p => p.evaluate(()=>({
      requested:requestedProject, project:state.project.id, chapter:activeChapter,
      body:document.querySelector('#chapterBody').value
    }));
    const refreshPosition = async p => {
      const requests=[];
      const record=req=>{
        if(new URL(req.url()).pathname==='/api/state'&&req.method()==='GET')
          requests.push(req.headers()['x-moyu-project']);
      };
      p.on('request',record);
      try{await p.reload();await waitEditor(p)}finally{p.off('request',record)}
      const position=await editorPosition(p);
      assert.ok(requests.length && requests.every(id=>id===position.project),'读取作品与显示作品不一致');
      return position;
    };
    await test('同书两窗各选一章，刷新后各自保留章节和原文',async({page,book})=>{
      const peer=await openSibling(page,book);
      try{
        await select(page,book.second);
        await select(peer,book.second);await select(peer,book.first);
        const a=await editorPosition(page), b=await editorPosition(peer);
        assert.equal(a.chapter,book.second);assert.equal(b.chapter,book.first);
        assert.deepEqual(await refreshPosition(page),a);
        assert.deepEqual(await refreshPosition(peer),b);
      }finally{await peer.close()}
    });
    await test('两窗打开不同书，刷新后只在原书原章继续写入',async({page,book})=>{
      const other=await seed('隔壁的另一部书');
      const a=await editorPosition(page);
      const peer=await openSibling(page,other);
      try{
        await select(peer,other.second);
        const b=await editorPosition(peer);
        assert.equal(a.project,book.id);assert.equal(b.project,other.id);
        assert.deepEqual(await refreshPosition(page),a);
        assert.deepEqual(await refreshPosition(peer),b);
        const text=a.body+'甲窗口刷新后新增。';
        await page.locator('#chapterBody').fill(text);
        await saved(page);
        assert.equal((await read(book)).chapters[0].body,text);
        assert.equal((await read(other)).chapters[1].body,b.body);
        assert.deepEqual(await editorPosition(peer),b);
      }finally{await peer.close()}
    });
    await test('自动打开的第一章还未点过，另一窗口换章不影响刷新',async({page,book})=>{
      const original=await editorPosition(page);
      const peer=await openSibling(page,book);
      try{
        assert.equal(original.chapter,book.first);
        await select(peer,book.second);
        assert.deepEqual(await refreshPosition(page),original);
      }finally{await peer.close()}
    });
    await test('新窗口沿用最近章节，已有窗口继续记住各自选章',async({page,book})=>{
      await select(page,book.second);
      const original=await editorPosition(page),peer=await openSibling(page,book);
      try{
        assert.equal(original.chapter,book.second);
        assert.deepEqual(await editorPosition(peer),original);
        await select(page,book.first);
        assert.deepEqual(await refreshPosition(peer),original);
        assert.equal((await refreshPosition(page)).chapter,book.first);
      }finally{await peer.close()}
    });
    await test('没有正文缓存时刷新，等待书库返回再恢复本窗口章节',async({page,book})=>{
      await select(page,book.second);
      const original=await editorPosition(page),peer=await openSibling(page,book);
      try{
        await select(peer,book.first);
        await page.addInitScript(id=>{
          const get=Storage.prototype.getItem,root='mo-yu-novel-v1:'+id;
          Storage.prototype.getItem=function(k){
            if(this===localStorage&&(k===root||k===root+':base'))return null;
            return get.call(this,k);
          };
        },book.id);
        assert.deepEqual(await refreshPosition(page),original);
      }finally{await peer.close()}
    });
    console.log(JSON.stringify({passed:results.every(x=>x.passed),cases:results}));
    if(results.some(x=>!x.passed))process.exitCode=1;
  } finally {
    if(browser)await browser.close();
    if(app.exitCode===null){const stopped=once(app,'exit');app.kill();await stopped}
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1});
