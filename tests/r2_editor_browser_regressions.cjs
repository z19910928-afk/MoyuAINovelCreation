'use strict';
// 通过真实键盘、鼠标、窗口尺寸与书库读回，检查编辑器跨组件联动。
// 运行 node tests/r2_editor_browser_regressions.cjs，仅使用临时数据。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {chromium} = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-ui-'));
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
      s.records.push({id:'rec_'+id,type:'人物',name:'简若岑',description:'写作者',aliases:[]});
      s.chapters.push({id:second,title:'第二章 秋雨',body:title+'另一章。',status:'草稿'});
      await api(id,'/api/state',s,'PUT');
      return {id,first,second};
    };
    const read = book => api(book.id,'/api/state');
    browser = await chromium.launch({headless:true,env});
    const test = async (name, fn) => {
      const errors=[];
      const page = await browser.newPage({viewport:{width:1440,height:950},locale:'zh-CN'});
      page.setDefaultTimeout(14000);
      page.on('pageerror', e=>errors.push(e.message));
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin!==base) return route.abort();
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
        await fn({page,book});
        assert.deepEqual(errors,[]);
        results.push({name,passed:true});
        console.log('通过',name);
      } catch(err) {
        results.push({name,passed:false,error:err.message});
        console.error(name,err.message.slice(0,200));
      } finally {
        await page.close();
      }
    };
    const saved = page => page.waitForFunction(()=>!syncInFlight && !independentWrite &&
      !mergePending && !isDirty() && !saveError && backendOnline);
    const check = (id,name,fn)=>test(id+' '+name,fn);
    const body=p=>p.locator('#chapterBody');
    const query=p=>p.locator('#studioFindQuery');
    const replacement=p=>p.locator('#studioReplaceValue');
    const showFind=async(p,q,rep)=>{
      await body(p).press('Meta+f');await query(p).fill(q);
      if(rep!==undefined)await replacement(p).fill(rep);
    };
    const active=p=>p.evaluate(()=>document.activeElement.id||document.activeElement.tagName);
    const textAtCursor=p=>body(p).evaluate(el=>[el.selectionStart,el.value.slice(el.selectionStart,el.selectionEnd)]);
    const fromDb=async b=>(await read(b)).chapters[0].body;
    const savedBody=async({page,book},expected)=>{
      await saved(page);
      const v=await body(page).inputValue(),db=await fromDb(book);
      assert.deepEqual([v,db],[expected,expected]);
    };
    const press=async(p,key)=>p.keyboard.press(key);
    const narrow=async p=>{await p.setViewportSize({width:390,height:844});await p.waitForTimeout(160)};
    const delay=async p=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
    const profile=async p=>{
      await p.locator('#topBookTitlePill').click();
      await p.locator('#pSummary').fill('档案的输入内容');
    };
    await check('N01','外文人名变小写后变长，替换一处仍只动目标字',async ctx=>{
      const p=ctx.page;await body(p).fill('İpek的河岸。河水。');
      await showFind(p,'河','江');await p.locator('[data-replace-one]').click();
      await savedBody(ctx,'İpek的江岸。河水。');
    });
    await check('N02','混合外文与表情，全章替换不伤相邻文字',async ctx=>{
      const p=ctx.page;await body(p).fill('İpek的河岸。🌲河水。');
      await showFind(p,'河','江');await p.locator('[data-replace-all]').click();
      await savedBody(ctx,'İpek的江岸。🌲江水。');
    });
    await check('N03','档案输入时按查找，焦点留在档案内',async ctx=>{
      const p=ctx.page;await profile(p);
      await press(p,'Meta+f');await p.keyboard.insertText('继续编辑');
      assert.deepEqual([await active(p),await p.locator('#pSummary').inputValue(),await query(p).isVisible()],['pSummary','档案的输入内容继续编辑',false]);
    });
    await check('N04','档案输入时按记忆库快捷键，禁止另起第二层窗口',async({page:p})=>{
      await profile(p);await press(p,'Meta+k');await delay(p);
      assert.deepEqual([await p.locator('.modal-backdrop').count(),await active(p)],[1,'pSummary']);
    });
    await check('N05','中文输入法确认候选时，查找框不跳进正文',async({page:p})=>{
      await body(p).fill('第一条河，第二条河');await showFind(p,'河');
      await query(p).evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,keyCode:229,bubbles:true,cancelable:true})));
      assert.equal(await active(p),'studioFindQuery');
    });
    await check('N06','替换框按退出键关闭查找条并回正文',async({page:p})=>{
      await showFind(p,'石桥','木桥');await press(p,'Escape');await delay(p);
      assert.deepEqual([await query(p).isVisible(),await active(p)],[false,'chapterBody']);
    });
    await check('N07','查找条开启后新增命中，数量随正文变化刷新',async({page:p})=>{
      await body(p).fill('河水');await showFind(p,'河');await body(p).fill('河水与河岸');await delay(p);
      assert.match(await p.locator('#studioFindCount').textContent(),/\/\s*2/);
    });
    await check('N08','正文撤销后段落导航跟随原文恢复',async({page:p})=>{
      await body(p).fill('石桥\n桥下有河');await p.locator('[data-studio-outline]').click();
      await body(p).fill('山坡\n坡上有花');await body(p).press('Meta+z');await delay(p);
      assert.equal(await body(p).inputValue(),'石桥\n桥下有河');
      assert.match(await p.locator('#studioOutlineList').textContent(),/桥下有河/);
    });
    await check('N09','大小写与特殊字符按字面替换，可撤销重做并回读',async ctx=>{
      const p=ctx.page, q='A.$[x](*)\\{?}🌿',rep='$&-$$-$1-🌷\\';
      const original=q+'｜'+q.toLowerCase()+'｜Ax?';
      await body(p).fill(original);await showFind(p,q,rep);
      await p.locator('[data-replace-all]').click();await savedBody(ctx,rep+'｜'+rep+'｜Ax?');
      await body(p).press('Meta+z');await savedBody(ctx,original);
      await body(p).press('Meta+Shift+z');await savedBody(ctx,rep+'｜'+rep+'｜Ax?');
    });
    await check('N10','查找后按回车定位首处，再用上一处环绕',async({page:p})=>{
      await body(p).fill('🌲一条河，另一条河。');await showFind(p,'河');
      await press(p,'Enter');assert.deepEqual(await textAtCursor(p),[4,'河']);
      await p.locator('[data-find-prev]').click();assert.deepEqual(await textAtCursor(p),[9,'河']);
    });
    await check('N11','外文人名后按回车定位，选中的文字与查找词一致',async({page:p})=>{
      await body(p).fill('İpek的河岸，沿江而下。');await showFind(p,'河');
      await press(p,'Enter');assert.deepEqual(await textAtCursor(p),[5,'河']);
    });
    await check('N12','窄窗口查找替换可正常点击且重开仍有新稿',async ctx=>{
      const p=ctx.page;await narrow(p);await body(p).fill('桥下的河岸。');await showFind(p,'河','江');
      await p.locator('[data-replace-all]').click();await savedBody(ctx,'桥下的江岸。');
      await p.locator('[data-find-close]').click();assert.equal(await active(p),'chapterBody');
      await p.reload();await body(p).waitFor();assert.equal(await body(p).inputValue(),'桥下的江岸。');
    });
    const reading=async(p,w)=>{
      if(w)await narrow(p);
      await body(p).fill('本章正在码字。');await saved(p);
      await body(p).evaluate(el=>el.setSelectionRange(1,3));
      const button=p.locator('.editor-reading-settings > summary');
      await button.click();const panel=p.locator('.editor-reading-panel');await panel.waitFor();await delay(p);
      const r=await panel.boundingBox(),viewport=p.viewportSize();
      assert.ok(r.x>=0&&r.y>=0&&r.x+r.width<=viewport.width+1&&r.y+r.height<=viewport.height+1,JSON.stringify({r,viewport}));
      await panel.locator('[data-editor-width-preset="1060"]').click();
      assert.equal(await p.locator('#editorContentWidth').inputValue(),'1060');
      await press(p,'Escape');assert.equal(await panel.isVisible(),false);
      assert.deepEqual(await textAtCursor(p),[1,'章正']);
      await p.reload();await body(p).waitFor();
      assert.equal(await p.locator('#editorContentWidth').inputValue(),'1060');
    };
    await check('N13','桌面修改阅读宽度，退出设置保留选区和宽度',async({page})=>reading(page,false));
    await check('N14','窄屏修改阅读宽度，退出设置保留选区和宽度',async({page})=>reading(page,true));
    const matrix=async(p,book,change)=>{
      await body(p).fill('简若岑沿街而行。');await saved(p);
      await p.locator('#topModulesBtn').click();
      await p.locator('#topModulesMenu [data-top-view="story"]').click();
      await p.locator('[data-matrix-query="简若岑"][data-matrix-chapter="'+book.first+'"]').waitFor();
      await p.evaluate(({first,second,change})=>{
        const match=document.querySelector('[data-matrix-query="简若岑"][data-matrix-chapter="'+first+'"]');
        if(!match)throw Error('缺少人物诊断定位按钮');
        match.click();
        if(change){
          document.querySelector('#workbenchChapters [data-chapter="'+second+'"]').click();
          if(activeChapter!==second)throw Error('切换章节未生效');
          document.querySelector('#chapterBody').focus();
        }
      },{...book,change});
      // 旧版会在 80 毫秒后另起定位操作，不能在旧操作触发前提前通过。
      await p.waitForTimeout(210);
    };
    await check('N15','人物诊断定位正常打开对应章节并选中人名',async({page:p,book})=>{
      await matrix(p,book,false);assert.equal(await query(p).inputValue(),'简若岑');assert.deepEqual(await textAtCursor(p),[0,'简若岑']);
    });
    await check('N16','人物诊断后立即切章，旧定位不再抢走焦点',async({page:p,book})=>{
      await matrix(p,book,true);assert.deepEqual([await query(p).isVisible(),await active(p)],[false,'chapterBody']);
    });
    await check('N17','关闭查找后切章再撤销，不串到前一章',async ctx=>{
      const p=ctx.page;await body(p).fill('河岸');await showFind(p,'河','江');
      await p.locator('[data-replace-all]').click();await savedBody(ctx,'江岸');
      await p.locator('#workbenchChapters [data-chapter="'+ctx.book.second+'"]').click();
      const second=await body(p).inputValue();await body(p).press('Control+z');
      assert.equal(await body(p).inputValue(),second);assert.equal(await query(p).isVisible(),false);
      await p.locator('#workbenchChapters [data-chapter="'+ctx.book.first+'"]').click();
      await body(p).press('Control+z');await savedBody(ctx,'河岸');
    });
    await check('N18','调目录宽度再进入与退出专注写作，不改变选区或书稿',async ctx=>{
      const p=ctx.page;await body(p).fill('河畔秋色。');await body(p).evaluate(el=>el.setSelectionRange(0,2));
      const handle=p.locator('[data-pane-resizer="left"]').first();
      const before=await p.evaluate(()=>authorReadPaneWidths().left);
      await handle.press('ArrowRight');await delay(p);
      const after=await p.evaluate(()=>authorReadPaneWidths().left);assert.ok(after>before,'目录宽度未增加');
      const focus=p.locator('[data-workbench-focus]').first();
      await focus.click();assert.equal(await focus.getAttribute('aria-pressed'),'true');
      await focus.click();assert.equal(await focus.getAttribute('aria-pressed'),'false');
      assert.deepEqual(await textAtCursor(p),[0,'河畔']);await savedBody(ctx,'河畔秋色。');
    });
    await check('N19','超长查找词与外文人名一起出现，大小写和位置仍正确',async ctx=>{
      const p=ctx.page, long='a桥'.repeat(18000);
      await body(p).fill('İpek：'+long.toUpperCase()+'，夜。');
      await showFind(p,long,'好久');await p.locator('[data-replace-all]').click();
      await saved(p);
      const fromScreen=await body(p).inputValue(),fromService=await fromDb(ctx.book);
      assert.deepEqual([fromScreen.length,fromService.length],['İpek：好久，夜。'.length,'İpek：好久，夜。'.length]);
      assert.deepEqual([fromScreen,fromService],['İpek：好久，夜。','İpek：好久，夜。']);
    });
    await check('N20','灵感助手独立输入时，正文查找不抢焦',async({page:p})=>{
      const chat=p.locator('#agentChatInput');
      if(!await chat.isVisible())await p.locator('[data-right-pane-reopen]').click();
      await chat.fill('临时想法');await press(p,'Control+f');await p.keyboard.insertText('继续');
      assert.deepEqual([await active(p),await chat.inputValue(),await query(p).isVisible()],['agentChatInput','临时想法继续',false]);
    });
    await check('N21','系统填写窗口内的快捷键不再打开正文查找或记忆库',async({page:p})=>{
      await body(p).focus();
      await p.evaluate(()=>{void requestText('临时书名')});
      const field=p.locator('[data-text-input]');await field.fill('三月');
      await press(p,'Control+f');await press(p,'Meta+k');await delay(p);
      assert.deepEqual([await query(p).isVisible(),await p.locator('.modal-backdrop').count(),await field.inputValue()],[false,0,'三月']);
      await p.locator('[data-text-cancel]').click();assert.equal(await active(p),'chapterBody');
    });
    await check('N22','中文组字在正文提交后，段纲和查找同时跟随而且不抢焦点',async ctx=>{
      const p=ctx.page;
      await body(p).fill('山间');await p.locator('[data-studio-outline]').click();await showFind(p,'林岚');
      await body(p).evaluate(el=>{el.focus();el.setSelectionRange(el.value.length,el.value.length)});
      const cdp=await p.context().newCDPSession(p);
      await cdp.send('Input.imeSetComposition',{text:'linlan',selectionStart:6,selectionEnd:6});
      await cdp.send('Input.insertText',{text:'林岚'});
      await cdp.detach();await savedBody(ctx,'山间林岚');
      assert.match(await p.locator('#studioFindCount').textContent(),/1\s*\/\s*1/);
      assert.match(await p.locator('#studioOutlineList').textContent(),/山间林岚/);
      assert.equal(await active(p),'chapterBody');
    });
    await check('N23','选中正文后快捷键仍打开局部改写输入，不触发额外弹窗',async({page:p})=>{
      await body(p).fill('山间林岚。');
      await body(p).evaluate(el=>{el.focus();el.setSelectionRange(0,2)});
      await press(p,'Meta+k');await delay(p);
      assert.deepEqual([await active(p),await p.locator('.modal-backdrop').count()],['studioSelCustomInput',0]);
      assert.equal(await body(p).inputValue(),'山间林岚。');
    });
    await check('N24','本章查找打开时替换成空串，目录计数、撤销与重做同步',async ctx=>{
      const p=ctx.page;
      await body(p).fill('🍂石桥石桥');await showFind(p,'石桥','');
      await p.locator('[data-replace-all]').click();await savedBody(ctx,'🍂');
      assert.equal(await p.locator('#liveCount').textContent(),'1 字');
      assert.equal(await p.locator('#studioFindCount').textContent(),'0 处');
      await body(p).press('Control+z');await savedBody(ctx,'🍂石桥石桥');
      assert.match(await p.locator('#studioFindCount').textContent(),/\/\s*2/);
      await body(p).press('Control+Shift+z');await savedBody(ctx,'🍂');
      assert.equal(await p.locator('#studioFindCount').textContent(),'0 处');
    });
    await check('N25','大小写折叠变成长短不同的片段，整段匹配并只改完整文字',async ctx=>{
      const p=ctx.page;
      await body(p).fill('i\u0307河，İ岸，i船。');await showFind(p,'İ','青');
      await p.locator('[data-replace-all]').click();await savedBody(ctx,'青河，青岸，i船。');
      await body(p).press('Meta+z');await savedBody(ctx,'i\u0307河，İ岸，i船。');
    });
    await check('N26','不能命中外文人名的小写展开片段，普通英文字母仍可替换',async ctx=>{
      const p=ctx.page;
      await body(p).fill('İpek找到了i盒子。');await showFind(p,'i','旧');
      await p.locator('[data-replace-all]').click();await savedBody(ctx,'İpek找到了旧盒子。');
    });

    await check('N27','在原生输入弹窗按保存，不把尚未确认的文字报成已保存',async({page:p})=>{
      const before=await body(p).inputValue();
      await p.evaluate(()=>{void requestText('临时书名')});
      const field=p.locator('[data-text-input]');
      await field.fill('还没确认的名字');
      for(const keys of ['Meta+s','Control+s']){
        await p.evaluate(()=>{document.querySelector('#toast').textContent=''});
        await press(p,keys);
        await p.waitForFunction(()=>!!document.querySelector('#toast').textContent);
        assert.match(await p.locator('#toast').textContent(),/请先处理当前对话框/);
        assert.equal(await field.inputValue(),'还没确认的名字');
        assert.equal(await field.evaluate(node=>node===document.activeElement),true);
        assert.equal(await body(p).inputValue(),before);
      }
      await p.locator('[data-text-cancel]').click();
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
