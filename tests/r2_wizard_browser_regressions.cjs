'use strict';
// 在独立书库中启动本地服务，浏览器只可访问该服务，向导只能调用离线生成。
// 网络中断均在真实提交后模拟，断言从独立请求读回作品、档案、规划和正文。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');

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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-wizard-'));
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
      const page = await browser.newPage({viewport:{width:1440,height:950},locale:'zh-CN'});
      page.setDefaultTimeout(14000);
      page.on('pageerror', e=>errors.push(e.message));
      let hook;
      const errors=[];
      const gates = [];
      const pause = () => {const g=hold(); gates.push(g); return g};
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        try {
          if(url.origin!==base)throw Error('浏览器请求不应离开本地测试服务');
          if(req.method()==='POST'&&url.pathname.startsWith('/api/studio/conception/')){
            assert.equal(req.postDataJSON().force_offline,true);
          }
          if(hook&&await hook(route,url.pathname,req))return;
          return route.continue();
        } catch (error) {
          errors.push(error.message);
          return route.abort().catch(()=>{});
        }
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
        results.push({name,passed:false,error:[...errors,err.message].join('\n')});
        console.error(name,err.stack);
      } finally {
        for (const g of gates) g.release();
        await page.close();
      }
    };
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
    const openQuickBook=async(page,title)=>{
      await page.locator('#topBackHubBtn').click();
      await page.locator('[data-action="createProject"]').click();
      await page.locator('[data-switch-to-ai-wizard]').click();
      await page.locator('[data-wiz-skip-toggle]').click();
      await page.locator('#wizSkipTitle').fill(title);
      await page.locator('#wizSkipPremise').fill('一封错寄的信。');
    };
    const lookup=async title=>(await api(null,'/api/projects')).projects.filter(p=>p.title===title);
    const manualGuard=page=>page.evaluate(()=>({
      protected:workspaceCloseReasons().includes('editor-forms'),
      blocked:shouldBlockWorkspaceClose(),
    }));
    const withDecision=async (page,selector,proceed=false)=>{
      const answers=[];
      const answer=dialog=>{
        answers.push({type:dialog.type(),text:dialog.message()});
        return proceed?dialog.accept():dialog.dismiss();
      };
      page.on('dialog',answer);
      try{await page.locator(selector).click()}
      finally{page.off('dialog',answer)}
      assert.equal(answers.length,1);
      assert.equal(answers[0].type,'confirm');
      return answers[0].text;
    };
    await test('手工建书空表和恢复默认值不拦离开，单改数字、选择或类型也能识别',async({page})=>{
      await page.locator('#topBackHubBtn').click();
      await page.locator('[data-action="createProject"]').click();
      assert.equal((await manualGuard(page)).protected,false);
      for(const [id,value] of [['#newBookGoal','71000'],['#newBookGenre','科幻'],['#newBookSummary','雨打青瓦。']]){
        const input=page.locator(id),before=await input.inputValue();
        await input.fill(value);
        assert.deepEqual(await manualGuard(page),{protected:true,blocked:true},id);
        await input.fill(before);
        assert.equal((await manualGuard(page)).protected,false,id);
      }
      for(const id of ['#newBookChannel','#newBookPov','#newBookCoverTheme','#newBookPromptSuite']){
        const input=page.locator(id),before=await input.inputValue();
        await input.selectOption({index:1});
        assert.equal((await manualGuard(page)).protected,true,id);
        await input.selectOption({value:before});
        assert.equal((await manualGuard(page)).protected,false,id);
      }
      await page.locator('.author-form [data-close]').click();
      await page.locator('#newBookTitle').waitFor({state:'detached'});
    });
    await test('从手工建书切换向导或点取消，决定继续填写时保留故事核心和隐藏的规则',async({page,book})=>{
      const name='潮位的来信',rule='每封信必须写明潮位。',summary='在潮水上涨之前\n给明天写一封信。';
      const before=await read(book);
      await prepareNewBook(page,name,rule);
      await page.locator('#newBookSummary').fill(summary);
      await page.locator('.studio-conception-inline-prompt summary').click();
      for(const button of ['[data-switch-to-ai-wizard]','.author-form [data-close]']){
        assert.match(await withDecision(page,button),/放弃/);
        assert.equal(await page.locator('#newBookSummary').inputValue(),summary);
        assert.equal(await page.locator('#newBookCustomSystemPrompt').inputValue(),rule);
        assert.equal(await page.locator('#newBookTitle').inputValue(),name);
        assert.equal(await page.locator('[data-wiz-skip-toggle]').count(),0);
        assert.deepEqual(await manualGuard(page),{protected:true,blocked:true});
      }
      assert.match(await withDecision(page,'[data-switch-to-ai-wizard]',true),/工坊/);
      await page.locator('[data-wiz-skip-toggle]').first().waitFor();
      assert.equal(await page.locator('#newBookTitle').count(),0);
      assert.equal((await manualGuard(page)).protected,false);
      assert.equal((await lookup(name)).length,0);
      assert.deepEqual((await read(book)).chapters,before.chapters);
    });
    await test('手动立项仅编辑折叠规则也保护，撤销关闭后仍可提交一次并重读',async({page})=>{
      const name='今夜灯塔无人',rule='只在涨潮时点灯。';
      const submit=await prepareNewBook(page,name,rule);
      await page.locator('#newBookTitle').fill('');
      await page.locator('#newBookProtagonist').fill('');
      await page.locator('.studio-conception-inline-prompt summary').click();
      assert.deepEqual(await manualGuard(page),{protected:true,blocked:true});
      const closeStopped=await page.evaluate(()=>{
        const event=new Event('beforeunload',{cancelable:true});
        window.dispatchEvent(event);
        return event.defaultPrevented;
      });
      assert.ok(closeStopped);
      await page.locator('#newBookTitle').fill(name);
      assert.match(await withDecision(page,'.author-form [data-close]'),/放弃/);
      await submit();await page.evaluate(()=>window.newBookSubmit);
      const matches=await lookup(name);
      assert.equal(matches.length,1);
      assert.equal((await read(matches[0])).records.filter(x=>x.description===rule).length,1);
      assert.equal((await manualGuard(page)).protected,false);
    });
    await test('手动建书等待回执时提醒先核对，返回填写页面等到成功不会产生第二本',async({page,pause,setHook})=>{
      const name='只等一次回信',rule='第九封回信不署名',gate=pause();
      const submit=await prepareNewBook(page,name,rule);
      setHook((r,loc,q)=>loc==='/api/projects'&&q.method()==='POST'&&gate.intercept(r));
      await submit();await gate.ready();
      assert.deepEqual(await manualGuard(page),{protected:true,blocked:true});
      assert.match(await withDecision(page,'.author-form [data-close]'),/书架核对/);
      assert.equal(await page.locator('#newBookCustomSystemPrompt').inputValue(),rule);
      gate.release();
      await page.evaluate(()=>window.newBookSubmit);
      assert.equal((await lookup(name)).length,1);
      assert.equal((await manualGuard(page)).protected,false);
    });

    await test('手工建书连续提交三次，服务仅接收一次，保留完整规则',async({page,pause,setHook})=>{
      const name='沙洲回廊',rule='无人能写下这座城的名字';
      const submit=await prepareNewBook(page,name,rule);
      let calls=0;
      const gate=pause();
      setHook((route,loc,req)=>loc==='/api/projects'&&req.method()==='POST'&&++calls&&gate.intercept(route));
      await submit();await gate.ready();
      await page.evaluate(()=>{const f=document.querySelector('#newBookTitle').closest('form');f.requestSubmit();f.requestSubmit()});
      gate.release();
      await page.locator('.author-form').waitFor({state:'hidden'});
      const matches=await lookup(name);assert.equal(matches.length,1);
      assert.equal((await read(matches[0])).records.filter(x=>x.description===rule).length,1);
      assert.equal(calls,1);
    });
    await test('在手工表单取消和引导返回后关闭，不会产生空书',async({page,book,setHook})=>{
      let calls=0;
      const name='别处的河',rule='不许让章鱼开口';
      const before=await read(book);
      await prepareNewBook(page,name,rule);
      setHook((route,loc,req)=>{if(loc==='/api/projects'&&req.method()==='POST')calls++;return false});
      page.once('dialog',dialog=>dialog.accept());
      await page.locator('.author-form [data-close]').click();
      await page.locator('[data-action="createProject"]').click();
      await page.locator('[data-switch-to-ai-wizard]').click();
      await page.locator('[data-wiz-skip-toggle]').click();
      await page.locator('#wizSkipTitle').fill(name);await page.locator('#wizSkipPremise').fill(rule);
      await page.locator('[data-wiz-skip-toggle]').last().click();
      await page.locator('[data-wiz-skip-toggle]').first().click();
      assert.equal(await page.locator('#wizSkipTitle').inputValue(),name);
      assert.equal(await page.locator('#wizSkipPremise').inputValue(),rule);
      await page.locator('[data-wiz-close]').first().click();
      assert.equal(calls,0);assert.equal((await lookup(name)).length,0);
      assert.deepEqual((await read(book)).chapters,before.chapters);
    });
    await test('手工建书在收到回执前关闭，迟到回执不能切书，已建档案不得遗失',async({page,book,pause,setHook})=>{
      const name='城内只有雨',rule='城外只有风',gate=pause();
      const before=await read(book);
      const submit=await prepareNewBook(page,name,rule);
      setHook((r,loc,q)=>loc==='/api/projects'&&q.method()==='POST'&&gate.intercept(r));
      await submit();await gate.ready();
      page.once('dialog',dialog=>dialog.accept());
      await page.locator('.author-form [data-close]').click();
      gate.release();
      await page.evaluate(()=>window.newBookSubmit);
      assert.equal(await page.evaluate(()=>requestedProject),book.id);
      const matches=await lookup(name);assert.equal(matches.length,1);
      assert.equal((await read(matches[0])).records.filter(x=>x.description===rule).length,1);
      assert.deepEqual((await read(book)).chapters,before.chapters);
    });
    await test('跳过向导，断网后原内容重试，连续点击不能产生重复',async({page,book,setHook})=>{
      const name='从深海寄来';
      const before=await read(book);
      await openQuickBook(page,name);const keys=[];
      setHook(async(r,loc,q)=>{
        if(loc!=='/api/projects'||q.method()!=='POST')return false;
        keys.push(q.postDataJSON().creation_key);
        if(keys.length>1)return false;
        await r.abort('internetdisconnected');return true;
      });
      await page.locator('[data-wiz-skip-go]').click();
      await page.locator('.studio-wiz-modal .form-error').waitFor();
      assert.equal((await lookup(name)).length,0);
      await page.evaluate(()=>{for(let i=0;i<3;i++)document.querySelector('[data-wiz-skip-go]').click()});
      await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
      assert.equal(keys.length,2);assert.equal(keys[0],keys[1]);
      const matches=await lookup(name);assert.equal(matches.length,1);
      assert.equal(await page.evaluate(()=>requestedProject),matches[0].id);
      assert.deepEqual((await read(book)).chapters,before.chapters);
    });
    // 四站流程使用真实离线样稿。只拦截指定响应，写入内容均由本地服务独立读回。
    async function fourStations(page,name,extend){
      if(extend){
        await page.evaluate(()=>authorOpenBookWizard({mode:'extend'}));
      }else{
        await page.locator('#topBackHubBtn').click();
        await page.locator('[data-action="createProject"]').click();
        await page.locator('[data-switch-to-ai-wizard]').click();
      }
      await page.locator('#wizHint').fill('摆渡人拿到一封来自未来的信件，信上写着陌生人的名字。');
      await page.locator('[data-wiz-direct-foundation]').click();
      await page.locator('#wizFoundTitle').fill(name);
      await page.locator('[data-found-char-idx="0"] [data-char-f="name"]').fill('叶归');
      await page.locator('[data-wiz-to-outline]').click();
      await page.locator('[data-wiz-to-chapters]').click();
      await page.locator('[data-wiz-finalize]').waitFor();
    }
    async function submitPlan(page){
      await page.locator('[data-wiz-finalize]').click();
      await page.waitForFunction(()=>!document.querySelector('.studio-wiz-modal')||
        document.querySelector('.studio-wiz-modal .form-error')?.textContent.trim());
      return (await page.locator('.studio-wiz-modal .form-error').allTextContents()).join('');
    }
    const stages=[
      ['新书同时保存档案、主角、三章规划和每章分场','normal'],
      ['新书档案被拒绝时不留空书，改正后重试一次','profile'],
      ['新书创建回执丢失后重试不重复开书','create'],
      ['新书保存卷纲后断线，再次提交只写入一卷','plan'],
      ['新书建章后断线，重试不遗留多余的样例章','chapters'],
      ['卷纲回执不完整时不继续建章，重试后生成三章','emptyPlan'],
      ['建章回执不完整时不继续写卡，重试后补齐','emptyBuild'],
      ['重试前作者改过示例设定卡，保留修改的卡片','editedCard'],
      ['新书第一张设定卡回执丢失，重试保留一套设定','card'],
      ['新书主角卡回执丢失，重试补齐人物关联','hero'],
      ['人物关联回执丢失后重试不追加重复历史','links'],
      ['另一窗口在样例章写入正文，重试保留作者的新内容','edited'],
      ['另一窗口修改了卷纲，重试停止且保留新内容','conflict'],
      ['续卷保留原作品目标、档案、手写章序和未建章计划','normal',true],
      ['续卷建章回执丢失后重试不重复追加、不打乱原稿','chapters',true],
      ['续卷首张卡回执丢失后重试跳过已建章，补齐后续设定','card',true],
    ];
    for(const [label,stage,extend=false] of stages){
      await test(label,async({page,book,setHook})=>{
        const name='石河渡口'+stage;
        const originalHero='迟月';
        if(extend){
          await api(book.id,'/api/studio/projects/'+book.id+'/profile',{protagonist:originalHero});
        }
        const before=await read(book),oldBp=(await api(book.id,'/api/blueprint')).blueprint;
        let interrupted=false,committed='',steps=0;
        const createPayloads=[],worlds=[];
        setHook(async(r,loc,req)=>{
          if(req.method()==='GET')return false;
          const payload=req.postDataJSON();
          if(loc.startsWith('/api/studio/conception/')){
            steps++;
          }
          if(loc==='/api/studio/world-ledger/commit')worlds.push(payload);
          if(loc==='/api/projects')createPayloads.push(payload);
          if(interrupted||stage==='normal')return false;
          if(stage==='profile'&&((loc==='/api/projects'&&payload.initial_profile)||
              /^\/api\/studio\/projects\/[^/]+\/profile$/.test(loc))){
            interrupted=true;
            await r.fulfill({status:400,json:{error:'请核对档案'}});return true;
          }
          if((stage==='emptyPlan'&&loc==='/api/blueprint'&&req.method()==='PUT')||
              (stage==='emptyBuild'&&loc==='/api/blueprint/materialize')){
            interrupted=true;
            await r.fulfill({status:200,json:{}});return true;
          }
          const lose=(stage==='create'&&loc==='/api/projects')||
            (stage==='plan'&&loc==='/api/blueprint'&&req.method()==='PUT')||
            (['chapters','edited','conflict'].includes(stage)&&loc==='/api/blueprint/materialize')||
            (['card','editedCard'].includes(stage)&&loc==='/api/records')||
            (stage==='hero'&&loc==='/api/records'&&payload.name==='叶归')||
            (stage==='links'&&loc==='/api/studio/world-ledger/commit');
          if(!lose)return false;
          interrupted=true;
          const response=await r.fetch();
          assert.ok(response.ok(),loc+' '+response.status());
          committed=loc;
          await r.abort('failed');return true;
        });
        await fourStations(page,name,extend);
        const failure=await submitPlan(page);
        assert.equal(steps,3);
        if(stage!=='normal'){
          assert.ok(interrupted,'未到指定模拟故障步骤');
          assert.ok(failure,'故障未显示在仍可重试的向导中');
          if(stage==='profile'){
            assert.equal((await lookup(name)).length,0);
            assert.equal(await page.evaluate(()=>requestedProject),book.id);
          }else if(stage==='emptyPlan'||stage==='emptyBuild'){
            const [target]=await lookup(name);
            const state=await read(target);
            assert.equal(state.chapters.length,1);
            assert.equal(state.records.length,2);
            assert.ok(state.records.every(r=>['新人物','新地点'].includes(r.name)));
          }else assert.ok(committed);
          if(stage==='editedCard'){
            const [target]=await lookup(name);
            const place=(await read(target)).records.find(r=>r.name==='新地点');
            await api(target.id,'/api/records/'+place.id,{description:'渡口永远没有桥。'},'PATCH');
          }
          if(stage==='edited'||stage==='conflict'){
            const [target]=await lookup(name);
            const bp=await api(target.id,'/api/blueprint');
            if(stage==='conflict'){
              bp.blueprint.volumes[0].title='作者从另一窗口改好的卷名';
              await api(target.id,'/api/blueprint',{blueprint:bp.blueprint,expected_version:bp.version},'PUT');
              assert.ok(await submitPlan(page));
              const changed=await api(target.id,'/api/blueprint');
              assert.equal(changed.blueprint.volumes[0].title,'作者从另一窗口改好的卷名');
              assert.equal(changed.version,bp.version+1);
              return;
            }
            const remote=await read(target);
            remote.chapters.find(c=>!c.plan_id).body='这是作者刚刚补写的第一章。';
            await api(target.id,'/api/state',remote,'PUT');
          }
          assert.equal(await submitPlan(page),'');
        }else assert.equal(failure,'');
        const matches=extend?[book]:await lookup(name);
        assert.equal(matches.length,1);
        const id=matches[0].id;
        const result=await read(matches[0]);
        const bp=(await api(id,'/api/blueprint')).blueprint;
        const profile=(await api(null,'/api/studio/projects/hub')).projects.find(x=>x.id===id);
        assert.equal(await page.evaluate(()=>requestedProject),id);
        assert.equal(result.records.filter(r=>r.name==='叶归').length,1);
        assert.equal(profile.protagonist,extend?originalHero:'叶归');
        if(extend){
          assert.equal(createPayloads.length,0);
          assert.deepEqual(result.project,before.project);
          assert.deepEqual(bp.volumes.slice(0,-1),oldBp.volumes);
          assert.deepEqual(result.chapters.slice(0,before.chapters.length),before.chapters);
          assert.equal(result.chapters.length,before.chapters.length+3);
        }else{
          assert.equal(createPayloads.length,['profile','create'].includes(stage)?2:1);
          if(stage==='normal'||stage==='profile'){
            assert.equal(createPayloads.at(-1).initial_profile?.protagonist,'叶归');
            assert.ok(createPayloads.at(-1).initial_profile?.charter);
          }
          if(stage==='create')assert.equal(createPayloads[0].creation_key,createPayloads[1].creation_key);
          assert.deepEqual((await read(book)).chapters,before.chapters);
          assert.ok(!result.records.some(r=>r.name==='新人物'));
          if(stage==='editedCard')assert.equal(result.records.find(r=>r.name==='新地点')?.description,'渡口永远没有桥。');
          else assert.ok(!result.records.some(r=>r.name==='新地点'));
          if(stage==='edited'){
            assert.equal(result.chapters.length,4);
            assert.equal(result.chapters.find(c=>!c.plan_id).body,'这是作者刚刚补写的第一章。');
          }else assert.equal(result.chapters.length,3);
        }
        assert.equal(bp.volumes.length,extend?2:1);
        const volume=bp.volumes.at(-1);
        assert.equal(volume.chapters.length,3);
        for(const plan of volume.chapters){
          const written=result.chapters.filter(c=>c.plan_id===plan.id);
          assert.equal(written.length,1);
          assert.equal(written[0].id,plan.chapter_id);
          assert.equal(written[0].volume_id,volume.id);
          assert.ok(plan.scenes.length);
          assert.deepEqual(written[0].scenes,plan.scenes);
        }
        assert.equal(worlds.length,1);
        assert.equal(worlds[0].chapter_id,volume.chapters[0].chapter_id);
        assert.ok(worlds[0].character_states.some(s=>s.entity_name==='叶归'));
        if(extend)assert.equal(await page.evaluate(()=>activeChapter),volume.chapters[0].chapter_id);
      });
    }

    // 四站续卷的章节已经创建，补充资料只允许落在本卷。用真实服务处理变更后的请求。
    for(const [name,fault] of [
      ['W01 开书向导续卷按前卷末章排阶段，章节补充资料只写入本卷',''],
      ['W02 续卷补充资料的目标卷失效，提示核对并保留已建章节','volume'],
      ['W03 续卷补充资料误带前卷章纲，整批停下且前卷原文不变','plan'],
    ]){
      await test(name,async({page,book,setHook})=>{
        const outline='/api/studio/outline/';
        await api(book.id,outline+'stages/save',{volume_id:'vol_book',stages:[
          {id:'bridge_'+book.id,stage_index:1,stage_name:'过桥',start_chapter:1,end_chapter:7}
        ]});
        await api(book.id,outline+'chapter-ext',{plan_id:'plan_end',volume_id:'vol_book',
          stage_id:'bridge_'+book.id,conflict_beat:'旧卷风浪，必须保留。'});
        const orig=await api(book.id,outline+'meta'),before=await read(book);
        const replies=[];
        setHook(async(route,loc,req)=>{
          if(loc!==outline+'wizard-import'||req.method()!=='POST')return false;
          const value=req.postDataJSON();
          assert.equal(value.chapter_exts.length,3);
          if(fault==='volume')value.volume_id='vol_vanished';
          if(fault==='plan')value.chapter_exts[2].plan_id='plan_end';
          const response=await route.fetch({postData:value});
          replies.push(response.status());
          await route.fulfill({response});return true;
        });
        await fourStations(page,'续卷潮声',true);
        assert.equal(await submitPlan(page),'');
        const now=await api(book.id,outline+'meta');
        const {blueprint}=await api(book.id,'/api/blueprint');
        const state=await read(book);
        assert.equal(blueprint.volumes.length,2);
        assert.equal(state.chapters.length,before.chapters.length+3);
        assert.deepEqual(state.chapters.slice(0,before.chapters.length),before.chapters);
        assert.deepEqual(now.stages_by_volume.vol_book,orig.stages_by_volume.vol_book);
        assert.deepEqual(now.chapter_plan_exts.plan_end,orig.chapter_plan_exts.plan_end);
        if(fault){
          assert.deepEqual(replies,[fault==='volume'?404:400],'不匹配的分卷或章纲须拒绝整次补充');
          assert.deepEqual(now,orig);
          const notice=page.locator('#toast');
          assert.match(await notice.textContent(),/分卷和章纲补充信息.*已暂停自动续写/);
          assert.ok(await notice.isVisible());
        }else{
          assert.deepEqual(replies,[200]);
          const v=blueprint.volumes[1],stages=now.stages_by_volume[v.id];
          assert.equal(stages[0].start_chapter,8);
          assert.ok(now.volume_guides[v.id]);
          for(const plan of v.chapters){
            const ext=now.chapter_plan_exts[plan.id];
            assert.equal(ext.volume_id,v.id);
            assert.ok(stages.some(s=>s.id===ext.stage_id));
          }
        }
      });
    }

    console.log(JSON.stringify({passed:results.every(x=>x.passed),cases:results}));
    if(results.some(x=>!x.passed))process.exitCode=1;
  } finally {
    if(browser)await browser.close();
    if(app.exitCode===null){const stopped=once(app,'exit');app.kill();await stopped}
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1});
