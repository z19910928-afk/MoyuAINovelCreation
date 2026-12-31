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
const engine=process.env.MOYU_BROWSER_ENGINE||'chromium';
const playwright = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright');
const root=path.resolve(__dirname,'..');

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
  const env = {PATH:process.env.PATH, HOME:tmp, USERPROFILE:tmp, TMPDIR:tmp, TMP:tmp, TEMP:tmp, PYTHONDONTWRITEBYTECODE:'1',
    MOYU_DB:path.join(tmp,'work.sqlite3'), MOYU_CREDENTIALS_DIR:path.join(tmp,'creds'),
    MOYU_BACKUP_DIR:path.join(tmp,'backups'), MOYU_HOST:'127.0.0.1'};
  for(const key of ['LANG','SystemRoot','SYSTEMROOT','WINDIR','DISPLAY','XAUTHORITY'])if(process.env[key])env[key]=process.env[key];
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
    browser = await playwright[engine].launch({headless:true,env});
    const test = async (name, fn) => {
      const errors=[];
      const page = await browser.newPage({viewport:{width:1440,height:950},locale:'zh-CN',serviceWorkers:'block'});
      page.setDefaultTimeout(6000);
      page.on('pageerror', e=>errors.push(e.message));
      let hook;
      const ops=[];
      const requests=[];

      const click=selector=>page.locator(selector).first().click();
      const fill=(selector,value)=>page.locator(selector).first().fill(value);
      const readField=selector=>page.locator(selector).first().inputValue();
      const ready=async selector=>page.locator(selector).first().waitFor({state:'visible'});
      const settled=async () => {await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))};
      const call=async(selector,kind)=>{
        const pending=page.waitForResponse(resp=>resp.url().endsWith('/conception/'+kind)&&resp.request().method()==='POST',{timeout:5000}).catch(()=>null);
        await click(selector);
        const response=await pending;
        assert.ok(response,kind+' 未发送');
        assert.ok(response.ok(),kind+' 请求失败 '+response.status());
        await response.finished();
        await page.locator('.studio-wiz-modal .studio-wiz-status').waitFor({state:'hidden'});
        await settled();
        const err=page.locator('.studio-wiz-modal .form-error:visible');
        if(await err.count())throw Error(await err.first().textContent());
        return response.request().postDataJSON();
      };
      const open=async(extend=false,fromSettings=false)=>{
        let btn;
        if(extend){
          await page.waitForFunction(()=>typeof authorBlueprint!=='undefined'&&(authorBlueprint?.volumes||[]).length);
          await click('[data-library-tab="outline"]');
          btn='[data-outline-open-wizard]:visible';
        }else{
          if(!fromSettings)await click('#topBackHubBtn');
          btn='[data-studio-book-wizard]:visible';
        }
        const catalog=page.waitForResponse(resp=>resp.url().includes('/conception/catalog'),{timeout:4500}).catch(()=>null);
        await click(btn);await ready('#wizHint');
        const response=await catalog;
        assert.ok(response,'未能加载题材库');
        await response.finished();
        await settled();
      };
      const foundation=async(extend=false)=>{
        await open(extend);
        await fill('#wizHint','被拒绝入城的摆渡人，在无人送达的信里读到了自己的名字。');
        await call('[data-wiz-direct-foundation]','foundation');
        await ready('#wizFoundTitle');
      };
      const outline=async(extend=false)=>{
        await foundation(extend);
        await call('[data-wiz-to-outline]','outline');
        await ready('#wizOutlineVolTitle');
      };
      const refine=async(key,value,wait=true)=>{
        await click('[data-wiz-inline-refine="'+key+'"]');
        await fill('.studio-wiz-inline-refine-input',value);
        if(wait)return call('.studio-wiz-inline-refine-go','refine-field');
        await click('.studio-wiz-inline-refine-go');
      };
      const undo=async(key)=>{
        const btn=page.locator('[data-wiz-inline-undo="'+key+'"]');
        if(await btn.isVisible())await btn.click();
      };
      const check=async(selector,expected)=>assert.equal(await readField(selector),expected,selector+' 不应改变');
      const receipt=(key,value)=>ops.push({key,value});

      const gates = [];
      const pause = () => {const g=hold(); gates.push(g); return g};
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        try {
          if(url.origin!==base)throw Error('浏览器请求不应离开本地测试服务');
          if(req.method()==='POST'&&url.pathname.startsWith('/api/studio/conception/')){
            if(!url.pathname.endsWith('/save-prompt'))assert.equal(req.postDataJSON().force_offline,true);
            requests.push(url.pathname.split('/').pop());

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
        await page.waitForFunction(()=>typeof backendOnline!=='undefined' && backendOnline && authorHubLoadedFromServer);
        await settled();
        await page.locator('[data-project-open="'+book.id+'"]').click();
        await page.waitForFunction(id=>requestedProject===id && backendOnline && view==='editor' &&
          !!document.querySelector('#chapterBody') && !authorProjectSwitchActive && !queueLoading,book.id);
        await fn({page,book,pause,setHook:h=>{hook=h},open,foundation,outline,refine,undo,call,check,click,fill,readField,ready,settled,receipt});
        assert.deepEqual(errors,[]);
        results.push({name,passed:true,requests,ops});
        console.log('通过',name);
      } catch(err) {
        results.push({name,passed:false,requests,ops,error:[...errors,err.message].join('\n')});
        console.error(name,err.stack);
      } finally {
        for (const g of gates) g.release();
        await page.close();
      }
    };


    const wizardGuard = async (page, expected, label) => {
      const result = await page.evaluate(() => {
        const reasons=workspaceCloseReasons();
        const event=new Event('beforeunload',{cancelable:true});
        window.dispatchEvent(event);
        return {wizard:reasons.includes('book-wizard'),blocked:event.defaultPrevented,reasons};
      });
      assert.equal(result.wizard,expected,label+' 的立项退出检查不正确');
      assert.equal(result.blocked,expected,label+' 的退出拦截不正确，当前状态 '+result.reasons.join(', '));
    };
    await test('G1 书架向导在设置往返后保留第 2 站及人物手稿',async({page,foundation,open,fill,click,check,receipt})=>{
      await foundation();
      const hero='[data-found-char-idx="0"] [data-char-f="name"]';
      await fill('#wizFoundTitle','摆渡钟声');
      await fill(hero,'江小树');
      await click('#wizHeadModelPill');
      await click('[data-hub-return]:visible');
      // 重开在第 2 站，不再经过第 1 站。
      await click('[data-studio-book-wizard]:visible');
      await check('#wizFoundTitle','摆渡钟声');await check(hero,'江小树');
      assert.equal(await page.locator('.studio-wiz-modal').count(),1);
      await click('[data-wiz-close]:visible');
      await open(false,true);await check('#wizBookTitle','');await check('#wizHint','');
      receipt('explicitCloseDroppedPausedDraft',true);
    });
    await test('G2 临界长度与特殊字符，切换频道和显示区再回到初始内容',async({page,open,fill,click,check,receipt})=>{
      await open();
      const title='桥'.repeat(98)+'🛶', hint='渡'.repeat(2988)+' <“引号”> 🚤 和', ability='潮'.repeat(1198)+'🌊';
      for(const [selector,v] of [['#wizBookTitle',title],['#wizHint',hint],['#wizGoldenFinger',ability]]){
        const limit=Number(await page.locator(selector).getAttribute('maxlength'));
        assert.ok(v.length<=limit,selector+' 超过展示输入长度 '+v.length+'/'+limit);
        await fill(selector,v);await check(selector,v);
      }
      await click('[data-wiz-channel="female"]');
      await click('[data-wiz-more-genres]');
      await click('[data-wiz-toggle-styles]');
      await click('[data-wiz-skip-toggle]');
      await check('#wizSkipTitle',title);await check('#wizSkipPremise',hint);
      await click('[data-wiz-skip-toggle]');
      await check('#wizHint',hint);await check('#wizGoldenFinger',ability);
      receipt('lengths',[title.length,hint.length,ability.length]);
    });
    await test('G3 微调成功后撤回恢复精确原文，其他输入不受影响',async({open,fill,refine,readField,undo,check})=>{
      await open();
      const old='守夜人的名单上写有一座城、一口井。', title='桥西';
      await fill('#wizBookTitle',title);await fill('#wizHint',old);
      await refine('idea.hint','让这座城无人居住');
      assert.notEqual(await readField('#wizHint'),old);
      await undo('idea.hint');
      await check('#wizHint',old);await check('#wizBookTitle',title);
    });
    await test('G4 微调迟到时，保留作者已手改的新构思',async({page,open,fill,refine,pause,setHook,check,readField,settled,receipt})=>{
      await open();
      const gate=pause();
      const old='一艘船到达无人城。', latest='作者新输入。船已沉，城内有人。';
      await fill('#wizHint',old);
      setHook((route,loc,req)=>loc.endsWith('/conception/refine-field')&&req.method()==='POST'&&gate.intercept(route));
      await refine('idea.hint','改为白天靠岸',false);
      const response=await gate.ready();assert.equal(response.status,200);
      const field=page.locator('#wizHint');
      const editable=await field.isEditable();
      if(editable)await fill('#wizHint',latest);
      const done=page.waitForResponse(resp=>resp.url().endsWith('/conception/refine-field'));
      gate.release();await (await done).finished();await settled();
      receipt('editableDuringRequest',editable);
      receipt('actual',await readField('#wizHint'));
      if(editable)await check('#wizHint',latest);
    });
    await test('G5 更换方向卡后撤回，不得把第一张卡原文复制到第二张',async({page,open,call,fill,refine,check,click,undo,readField,receipt})=>{
      await open();await fill('#wizHint','她是无名的摆渡人。');
      await call('[data-wiz-gen-directions]','directions');
      assert.equal(await page.locator('[data-wiz-pick]').count(),3);
      await click('[data-wiz-edit-drawer]');
      await fill('#wizEditDirSugTitle','东岸第一方案');
      await refine('dir.suggested_title','增加悬疑');
      await click('[data-wiz-pick="1"]');
      if(!await page.locator('#wizEditDirSugTitle').isVisible())await click('[data-wiz-edit-drawer]');
      await fill('#wizEditDirSugTitle','西岸第二方案');
      await undo('dir.suggested_title');
      receipt('secondTitle',await readField('#wizEditDirSugTitle'));
      await check('#wizEditDirSugTitle','西岸第二方案');
    });
    await test('G6 微调后删除人物，撤回不能把已删主角覆盖到下一位',async({page,foundation,fill,click,refine,undo,check,readField,receipt})=>{
      await foundation();
      const name=i=>'[data-found-char-idx="'+i+'"] [data-char-f="name"]';
      if(await page.locator('[data-found-char-idx]').count()<2)await click('[data-wiz-add-char]');
      await fill(name(0),'东岸');await fill(name(1),'西岸');
      await refine('found.char.0','加入强迫症');
      await click('[data-wiz-del-char="0"]');
      await check(name(0),'西岸');
      await undo('found.char.0');
      receipt('newFirstCharacter',await readField(name(0)));
      await check(name(0),'西岸');
    });
    await test('G7 单独重算节奏时保留未选中的伏笔，不应提交被拒的内容',async({page,outline,call,fill,click,check,receipt})=>{
      await outline();
      const field='[data-outline-thread-idx="0"] [data-thread-f="title"]';
      const selected=page.locator('[data-wiz-thread-check="0"]');
      await fill(field,'读者不可见的旧伏笔');await selected.uncheck();
      await call('[data-wiz-outline-part="beats"]','outline');
      await check(field,'读者不可见的旧伏笔');
      receipt('uncheckedAfterBeats',!(await selected.isChecked()));
      assert.equal(await selected.isChecked(),false);
    });


    await test('G8 原书大纲入口，续卷重算后保存五章并保留两章手稿与历史卷',async({page,book,outline,call,fill,click,check,receipt})=>{
      const before=await read(book),bp0=await api(book.id,'/api/blueprint');
      await outline(true);
      assert.match(await page.locator('.studio-wiz-head h3').textContent(),/续规划/);
      await click('[data-wiz-count="5"]');
      const req=await call('[data-wiz-to-chapters]','chapters');
      assert.equal(req.count,5);assert.equal(req.start_ordinal,before.chapters.length+1);
      const field=i=>'[data-wiz-ch-idx="'+i+'"] [data-ch-f="title"]';
      const a='旧日风铃',b='渡口晨光';
      await fill(field(0),a);await fill(field(1),b);
      const next=await call('[data-wiz-regen-ch-after="1"]','chapters');
      assert.equal(next.from_chapter_index,2);assert.equal(next.current_chapters[0].title,a);assert.equal(next.current_chapters[1].title,b);
      await check(field(0),a);await check(field(1),b);
      await click('[data-wiz-finalize]');
      await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
      const after=await read(book),bp1=await api(book.id,'/api/blueprint');
      assert.equal(after.chapters.length,before.chapters.length+5);
      assert.deepEqual(after.chapters.slice(0,before.chapters.length),before.chapters);
      assert.deepEqual(bp1.blueprint.volumes.slice(0,-1),bp0.blueprint.volumes);
      assert.deepEqual(bp1.blueprint.volumes.at(-1).chapters.slice(0,2).map(c=>c.title),[a,b]);
      receipt('chapterCount',[before.chapters.length,after.chapters.length]);
    });
    await test('G9 第四站调整 8 章分场后，切换设置、往返总纲保留编辑',async({page,outline,call,fill,click,check,receipt})=>{
      await outline();await click('[data-wiz-count="8"]');await call('[data-wiz-to-chapters]','chapters');
      assert.equal(await page.locator('[data-wiz-ch-idx]').count(),8);
      const field='[data-wiz-ch-idx="7"] [data-wiz-sc-idx="0"] [data-sc-f="goal"]';
      const text='第八章由主角主动渡江，前往从未抵达的旧港。';
      await click('[data-wiz-ch-idx="7"] summary');
      await fill(field,text);await click('#wizHeadModelPill');await click('[data-hub-return]:visible');
      await click('[data-studio-book-wizard]:visible');await check(field,text);
      await click('li[data-wiz-jump="outline"]');
      await click('li[data-wiz-jump="chapters"]');
      await check(field,text);receipt('chapterEightScene',await page.locator(field).inputValue());
    });
    await test('G10 撤回微调时，保护微调之后作者另写的新内容',async({page,open,fill,refine,check,click,readField,receipt})=>{
      await open();await fill('#wizHint','渔民无声地醒来。');await refine('idea.hint','加入一根火柴');
      const finalText='作者改成另一种故事。';
      await fill('#wizHint',finalText);
      await click('[data-wiz-inline-refine="idea.hint"]');
      if(await page.locator('.studio-wiz-inline-refine-undo').isVisible())await click('.studio-wiz-inline-refine-undo');
      receipt('afterUserEdit',await readField('#wizHint'));await check('#wizHint',finalText);
    });
    await test('G11 提交局部微调后切换方向卡，迟到结果不得写入另一张卡',async({page,open,call,fill,refine,click,check,readField,receipt,pause,setHook,settled})=>{
      await open();await fill('#wizHint','她是无名的摆渡人。');
      // 记录方向卡第一次出现时的位置，避免等动画结束后才核对。
      await page.evaluate(()=>{
        const body=document.querySelector('.studio-wiz-body');
        const observer=new MutationObserver(()=>{
          const section=body.querySelector('.studio-v33-dir-section');
          if(!section)return;
          observer.disconnect();
          const offset=section.getBoundingClientRect().top-body.getBoundingClientRect().top;
          window.wizDirectionOffset=Math.min(offset,body.scrollHeight-body.clientHeight-body.scrollTop);
        });
        observer.observe(body,{childList:true});
      });
      await call('[data-wiz-gen-directions]','directions');await click('[data-wiz-edit-drawer]');
      await fill('#wizEditDirSugTitle','第一套方案');
      const gate=pause();
      setHook((r,loc,q)=>loc.endsWith('/conception/refine-field')&&q.method()==='POST'&&gate.intercept(r));
      await refine('dir.suggested_title','加两个字',false);
      assert.equal((await gate.ready()).status,200);
      await click('[data-wiz-pick="1"]');
      if(!await page.locator('#wizEditDirSugTitle').isVisible())await click('[data-wiz-edit-drawer]');
      const target=await readField('#wizEditDirSugTitle');
      const done=page.waitForResponse(resp=>resp.url().endsWith('/conception/refine-field'));
      gate.release();await (await done).finished();await settled();
      receipt('directionTitles',[target,await readField('#wizEditDirSugTitle')]);
      await check('#wizEditDirSugTitle',target);
      assert.ok(await page.evaluate(()=>Math.abs(window.wizDirectionOffset)<=1),'方向卡显示时应已就位');
      const card=page.locator('[data-wiz-pick="2"]');
      await card.press('Space');
      assert.equal(await card.getAttribute('aria-pressed'),'true');
      assert.equal(await card.evaluate(el=>el===document.activeElement),true,'按键选卡后焦点仍留在选中卡片');
    });
    await test('G12 请求方向生成时，等待期间的书名手改不能被旧响应覆盖',async({page,open,click,fill,readField,check,receipt,pause,setHook,settled})=>{
      await open();await fill('#wizBookTitle','一页风。');
      const gate=pause();
      setHook((r,loc,q)=>loc.endsWith('/conception/directions')&&q.method()==='POST'&&gate.intercept(r));
      await click('[data-wiz-gen-directions]');assert.equal((await gate.ready()).status,200);
      const target='一页风翻过了东岸的桥和西岸的井。';
      const editable=await page.locator('#wizBookTitle').isEditable();
      if(editable)await fill('#wizBookTitle',target);
      const done=page.waitForResponse(resp=>resp.url().endsWith('/conception/directions'));
      gate.release();await (await done).finished();await settled();
      receipt('editableDuringRequest',editable);receipt('actual',await readField('#wizBookTitle'));
      if(editable)await check('#wizBookTitle',target);
    });
    await test('G13 变更金手指后按设定重修，其他人物、世界观手稿不可被重置',async({page,foundation,call,fill,click,check,receipt})=>{
      await foundation();
      const hero='[data-found-char-idx="0"] [data-char-f="name"]';
      await fill(hero,'许舟');await fill('#wizWvIron','当岛上有风时，所有人都必须保持安静。');
      const req=await call('[data-wiz-regen-part="golden_finger"]','foundation');
      assert.equal(req.focus_part,'golden_finger');
      await check(hero,'许舟');await check('#wizWvIron','当岛上有风时，所有人都必须保持安静。');
      receipt('hero',await page.locator(hero).inputValue());
    });


    await test('G14 两张方向卡即便当前文字相同，也不能共享一次撤回',async({page,open,call,fill,click,refine,undo,readField,check,receipt})=>{
      await open();await fill('#wizHint','船如泊在一页枯叶上。');
      await call('[data-wiz-gen-directions]','directions');await click('[data-wiz-edit-drawer]');
      await fill('#wizEditDirSugTitle','南港');
      await refine('dir.suggested_title','加入北港');
      const edited=await readField('#wizEditDirSugTitle');assert.notEqual(edited,'南港');
      await click('[data-wiz-pick="1"]');
      if(!await page.locator('#wizEditDirSugTitle').isVisible())await click('[data-wiz-edit-drawer]');
      await fill('#wizEditDirSugTitle',edited);
      await undo('dir.suggested_title');
      receipt('sameTextDifferentTarget',await readField('#wizEditDirSugTitle'));
      await check('#wizEditDirSugTitle',edited);
      await click('[data-wiz-pick="0"]');
      await undo('dir.suggested_title');await check('#wizEditDirSugTitle','南港');
    });
    await test('G15 展开设置重绘后，可用弹框撤回同一次微调',async({open,fill,click,refine,readField,check})=>{
      await open();await fill('#wizHint','风从河面吹来。');await refine('idea.hint','加入隐喻');
      assert.notEqual(await readField('#wizHint'),'风从河面吹来。');
      await click('.studio-wiz-head [data-wiz-toggle-pro]');await click('.studio-wiz-head [data-wiz-toggle-pro]');
      await click('[data-wiz-inline-refine="idea.hint"]');
      await click('.studio-wiz-inline-refine-undo');await check('#wizHint','风从河面吹来。');
    });
    await test('G16 中文输入法选字时按回车不会立刻提交微调',async({page,open,fill,click,receipt})=>{
      await open();await fill('#wizHint','风停了。');await click('[data-wiz-inline-refine="idea.hint"]');
      await fill('.studio-wiz-inline-refine-input','北风');
      const submitted=await page.locator('.studio-wiz-inline-refine-input').evaluate(el=>{
        el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));
        return el.disabled||el.closest('.studio-wiz-inline-refine-pop').querySelector('.studio-wiz-inline-refine-go').disabled;
      });
      receipt('compositionSubmitted',submitted);
      assert.equal(submitted,false);
    });
    await test('G17 重算总纲不应丢失只填了一半的自定义伏笔',async({page,outline,call,click,fill,check,receipt})=>{
      await outline();
      const prev=await page.locator('[data-outline-thread-idx]').count();
      assert.ok(prev<6);
      await click('[data-wiz-add-thread]');
      const field='[data-outline-thread-idx="'+prev+'"] [data-thread-f="title"]';
      await fill(field,'尚未填完整的第九座岛');
      await call('[data-wiz-outline-part="master"]','outline');
      receipt('threadCount',[prev,await page.locator('[data-outline-thread-idx]').count()]);
      assert.equal(await page.locator('[data-outline-thread-idx]').count(),prev+1);
      await check(field,'尚未填完整的第九座岛');
    });
    await test('G18 经局部重算后建新书，确认拒绝的伏笔未写入服务器',async({page,book,outline,call,click,fill,receipt})=>{
      await outline();
      const old=await read(book),rejected='拒绝写入，海岛的背后没有潮汐。',allowed='允许写入，河里有一封未拆的信。';
      await fill('[data-outline-thread-idx="0"] [data-thread-f="text"]',rejected);
      await fill('[data-outline-thread-idx="1"] [data-thread-f="text"]',allowed);
      await page.locator('[data-wiz-thread-check="0"]').uncheck();
      await call('[data-wiz-outline-part="volume"]','outline');
      await call('[data-wiz-to-chapters]','chapters');
      await click('[data-wiz-finalize]');
      await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
      await wizardGuard(page,false,'四站立项完成');
      const id=await page.evaluate(()=>requestedProject);
      assert.notEqual(id,book.id);
      const result=await read({id});
      assert.deepEqual((await read(book)).chapters,old.chapters);
      const stored=JSON.stringify(result.plot);
      const visible=[stored.includes(rejected),stored.includes(allowed)];
      receipt('storedRejectedAndAccepted',visible);assert.deepEqual(visible,[false,true]);
    });


    await test('G19 已有项目从管理页面打开向导，独立新建与应用当前目标切换互不干扰',async({page,book,click,fill,check,receipt})=>{
      const before=await read(book);
      const sidebar=page.locator('[data-view="dashboard"]:visible');
      if(await sidebar.count())await sidebar.first().click();
      else{await click('#topModulesBtn');await click('[data-top-view="dashboard"]:visible')}
      await click('.studio-dashboard-head [data-studio-book-wizard]');
      assert.equal(await page.locator('input[name="wizTarget"]').count(),2);
      const target=sel=>page.locator('input[name="wizTarget"][value="'+sel+'"]');
      await target('new').check();await fill('#wizBookTitle','独立作品标题');
      await click('[data-wiz-skip-toggle]');
      assert.equal(await target('new').isChecked(),true);await check('#wizSkipTitle','独立作品标题');
      await target('current').check();
      await click('[data-wiz-skip-toggle]');assert.equal(await target('current').isChecked(),true);
      await click('[data-wiz-close]');assert.deepEqual(await read(book),before);
      receipt('currentProject',await page.evaluate(()=>requestedProject===state.project.id));
    });


    await test('G20 空白向导可退出，输入构思后拦截关窗，明确关闭向导后放行',async({page,open,click,fill,check})=>{
      await open();
      await wizardGuard(page,false,'未改动的向导');
      await fill('#wizHint','海上远远传来一曲无人听过的旧歌。');
      await wizardGuard(page,true,'正在撰写构思');
      await check('#wizHint','海上远远传来一曲无人听过的旧歌。');
      await click('[data-wiz-close]:visible');
      await wizardGuard(page,false,'明确放弃构思');
      await open(false,true);
      await check('#wizHint','');
      await wizardGuard(page,false,'重开新向导');
    });
    await test('G21 设定人物后暂停，在模型设置页仍拦截关窗，恢复后仍可明确放弃',async({page,foundation,click,fill,check})=>{
      await foundation();
      await fill('#wizFoundTitle','日暮渡船');
      await click('#wizHeadModelPill');
      await page.locator('[data-hub-return]:visible').first().waitFor();
      await wizardGuard(page,true,'切换到模型设置');
      await click('[data-hub-return]:visible');
      await wizardGuard(page,true,'暂存尚未恢复');
      await click('[data-studio-book-wizard]:visible');
      await check('#wizFoundTitle','日暮渡船');
      await wizardGuard(page,true,'恢复尚未完成的向导');
      await click('[data-wiz-close]:visible');
      await wizardGuard(page,false,'关闭已经恢复的向导');
    });
    await test('G22 快速建书等待回执时保护手稿，确认写入后可正常退出',async({page,book,open,click,fill,setHook,pause})=>{
      await open();
      await click('[data-wiz-skip-toggle]');
      await fill('#wizSkipTitle','江流已过十二桥');
      await fill('#wizSkipPremise','送信人从暴雨中走出。');
      const gate=pause();
      setHook((route,loc,request)=>loc==='/api/projects'&&request.method()==='POST'&&gate.intercept(route));
      await click('[data-wiz-skip-go]');
      const response=await gate.ready();
      assert.ok([200,201].includes(response.status));
      await wizardGuard(page,true,'等待工作台收到建书回执');
      gate.release();
      await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
      const id=await page.evaluate(()=>requestedProject);
      assert.notEqual(id,book.id);
      const result=await read({id});
      assert.equal(result.project.title,'江流已过十二桥');
      assert.equal(result.project.summary,'送信人从暴雨中走出。');
      await wizardGuard(page,false,'快速建书完成');
    });

    await test('G23 空白向导短暂进入模型设置不拦截退出，选用故事灵感后才提醒',async({page,open,click,readField})=>{
      await open();
      await click('#wizHeadModelPill');
      await page.locator('[data-hub-return]:visible').first().waitFor();
      await wizardGuard(page,false,'没有输入的暂停向导');
      await click('[data-hub-return]:visible');
      await click('[data-studio-book-wizard]:visible');
      await click('[data-wiz-seed-pick]:visible');
      assert.ok((await readField('#wizHint')).trim());
      await wizardGuard(page,true,'已选用故事灵感');
      await click('[data-wiz-close]:visible');
      await wizardGuard(page,false,'已放弃故事灵感');
    });

    await test('G24 模型名称迟到不推走跳过引导，窄屏横放仍能滚动并切回当前作品',async({page,book,click,fill,check,pause,setHook,settled,receipt})=>{
      const before=await read(book);
      const sidebar=page.locator('[data-view="dashboard"]:visible');
      if(await sidebar.count())await sidebar.first().click();
      else{await click('#topModulesBtn');await click('[data-top-view="dashboard"]:visible')}
      const sizes=[[390,844],[720,844],[667,375],[844,390],[1440,950],[568,320],[320,568]];
      const sample=async([width,height],quick=false)=>{
        await page.setViewportSize({width,height});await settled();
        const measured=await page.evaluate(()=>{
          const modal=document.querySelector('.studio-wiz-modal');
          const head=modal.querySelector('.studio-wiz-head');
          const toggle=head.querySelector('[data-wiz-skip-toggle]');
          const box=toggle.getBoundingClientRect();
          const body=modal.querySelector('.studio-wiz-body'),top=body.scrollTop;
          body.scrollTop=body.scrollHeight;const max=body.scrollTop;body.scrollTop=top;
          const actions=[...modal.querySelectorAll('.modal-actions button')];
          const hit=button=>{
            const r=button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
          };
          return {
            x:box.left+box.width/2,y:box.top+box.height/2,height:body.clientHeight,max,
            overflow:Math.max(head.scrollWidth-head.clientWidth,modal.scrollWidth-modal.clientWidth),
            visible:actions.length>0&&[...head.querySelectorAll('button'),...actions].every(hit)
          };
        });
        const info=width+'×'+height+' '+JSON.stringify(measured);
        assert.ok(measured.height>=44&&measured.overflow<=1&&measured.visible,info);
        if(!quick)assert.ok(measured.max>0,info);
        return measured;
      };
      // 每次先把鼠标放在按钮上，再送达题材库中的模型信息，沿用原坐标点击。
      for(const [name,index] of [['沿海山河码头超长测试专属离线模型一路顺风扬帆起航',1],['甲',0],['',3]]){
        await page.setViewportSize({width:1440,height:950});
        const gate=pause(),payload={};
        setHook((route,loc)=>loc==='/api/studio/conception/catalog'&&gate.intercept(route,payload));
        await click('.studio-dashboard-head [data-studio-book-wizard]');
        const res=await gate.ready();assert.equal(res.status,200);
        payload.json={...res.data,planner_model:{...res.data.planner_model,configured:!!name,name}};
        const target=value=>page.locator('input[name="wizTarget"][value="'+value+'"]');
        await target('new').check();await fill('#wizBookTitle','独立作品标题');
        const positions=[];
        for(const size of sizes)positions.push(await sample(size));
        const aim=await sample(sizes[index]);
        await page.mouse.move(aim.x,aim.y);gate.release();
        await page.waitForFunction(label=>document.querySelector('#wizHeadModelPill')?.textContent.includes(label),name?name.slice(0,12):'未连接模型');
        await settled();
        const pill=page.locator('#wizHeadModelPill');
        if(name){
          assert.equal(await pill.getAttribute('aria-label'),'已连模型：'+name);
          assert.ok((await pill.getAttribute('title')).includes(name));
        }else{
          assert.equal(await pill.getAttribute('aria-label'),null);
          assert.match(await pill.getAttribute('title'),/未连接/);
        }
        await page.mouse.down();await page.mouse.up();
        await check('#wizSkipTitle','独立作品标题');assert.equal(await target('new').isChecked(),true);
        for(const size of sizes)await sample(size,true);
        await sample(sizes[3],true);await target('current').check();
        await click('.studio-wiz-head [data-wiz-skip-toggle]');
        await check('#wizBookTitle','独立作品标题');assert.equal(await target('current').isChecked(),true);
        for(const [i,size] of sizes.entries()){
          const restored=await sample(size);
          assert.ok(Math.abs(restored.x-positions[i].x)<1&&Math.abs(restored.y-positions[i].y)<1,
            size.join('×')+' 模型状态改变后按钮移位');
        }
        if(name.length>22){
          await page.setViewportSize({width:320,height:568});
          await click('.studio-wiz-head [data-wiz-toggle-pro]');
          await click('[data-wiz-ptab="preview"]');
          await settled();
          const model=page.locator('.studio-v33-pro-drawer .studio-conception-model-pill');
          assert.ok((await model.textContent()).includes(name));
          assert.ok(await model.evaluate(el=>{
            const body=el.closest('.studio-wiz-body');
            return body.scrollWidth<=body.clientWidth+1&&
              el.getBoundingClientRect().right<=body.getBoundingClientRect().right+1;
          }),'专业模式的长模型名不能撑出表单');
        }
        await click('[data-wiz-close]');
      }
      assert.deepEqual(await read(book),before);
      receipt('checkedSizes',sizes);
    });

    await test('G25 按下瞬间题材资料到达，跳过、设置、空格和移开取消只执行预期动作',async({page,book,click,fill,check,receipt})=>{
      const before=await read(book);
      const skip='.studio-wiz-head [data-wiz-skip-toggle]';
      const settings='.studio-wiz-connect-btn';
      const actions=[['cancel',skip],['click',skip],['click','#wizHeadModelPill'],['click',settings],['space',settings]];
      const actual=[];
      for(const [action,selector] of actions){
        if(!await page.locator('.studio-dashboard-head').count()){
          const sidebar=page.locator('[data-view="dashboard"]:visible');
          if(await sidebar.count())await sidebar.first().click();
          else{await click('#topModulesBtn');await click('[data-top-view="dashboard"]:visible')}
        }
        // 真实回复解析完后暂存。浏览器在窗口层收到原生按下事件时放行，不能合成点击。
        await page.evaluate(({action,selector})=>{
          let release;const hold=new Promise(resolve=>{release=resolve});
          const state=window.wizardPressTest={ready:false,released:false,clicks:0};
          const original=Response.prototype.json;
          Response.prototype.json=async function(...args){
            const data=await original.apply(this,args);
            if(!state.ready&&new URL(this.url,location.href).pathname==='/api/studio/conception/catalog'){
              Response.prototype.json=original;
              state.ready=true;await hold;state.released=true;
            }
            return data;
          };
          const type=action==='space'?'keydown':'pointerdown';
          function resume(e){
            const button=e.target.closest?.(selector);
            if(!button)return;
            window.removeEventListener(type,resume,true);
            button.addEventListener('click',()=>{state.clicks++});
            release();
          }
          window.addEventListener(type,resume,true);
        },{action,selector});
        await click('.studio-dashboard-head [data-studio-book-wizard]');
        await page.waitForFunction(()=>window.wizardPressTest.ready);
        await fill('#wizBookTitle','晚到的题材与保留的书名');
        const control=page.locator(selector);
        if(action==='cancel'){
          await control.hover();await page.mouse.down();
          await page.mouse.move(13,13);await page.mouse.up();
          await page.waitForFunction(()=>!authorControlPress);
          await check('#wizBookTitle','晚到的题材与保留的书名');
          assert.equal(await page.locator('#wizSkipTitle').count(),0);
        }else{
          if(action==='space')await control.press('Space');else await control.click();
          if(selector===skip)await check('#wizSkipTitle','晚到的题材与保留的书名');
          else await page.waitForFunction(()=>view==='settings'&&!document.querySelector('.studio-wiz-modal'));
        }
        const state=await page.evaluate(()=>window.wizardPressTest);
        assert.deepEqual(state,{ready:true,released:true,clicks:action==='cancel'?0:1});
        actual.push(state.clicks);
        if(selector===skip)await click('[data-wiz-close]');
      }
      assert.deepEqual(await read(book),before);receipt('nativeClicks',actual);
    });

    // 开书规格供本机创作使用，正文进度条另有本书独立的单章目标。
    const wizardWords=async({page,click,settled},count)=>{
      const pro='.studio-wiz-head [data-wiz-toggle-pro]';
      const choice='[data-wiz-wpc="'+count+'"]';
      if(!await page.locator(choice).isVisible())await click(pro);
      await click(choice);
      assert.equal(await page.locator(choice).getAttribute('aria-pressed'),'true');
      await click(pro);await settled();
    };
    const openGoalWizard=async(ctx,{current=false,count=4000}={})=>{
      const {page,open,click,fill,settled}=ctx;
      if(current){
        const overview=page.locator('[data-view="dashboard"]:visible');
        if(await overview.count())await overview.first().click();
        else{await click('#topModulesBtn');await click('[data-top-view="dashboard"]:visible')}
        await open(false,true);
      }else await open();
      await wizardWords(ctx,count);
      await click('.studio-wiz-head [data-wiz-skip-toggle]');
      if(current)await page.locator('input[name="wizTarget"][value="current"]').check();
      await fill('#wizSkipTitle','雾中书局'+count);
      await fill('#wizSkipPremise','在落水的书里藏一封信。');
    };
    const goalData=(page,who)=>page.evaluate(pid=>{
      const owner=pid||requestedProject;
      const get=key=>localStorage.getItem('moyu.studio.'+key);
      return {owner,goal:get('chapterGoal.'+owner),spec:get('bookspec.'+owner),global:get('craftPrefs')};
    },who);
    const goalBar=async(page,value)=>{
      const text=await page.locator('[data-studio-chapter-goal]').textContent();
      assert.ok(text.replace(/[,\s]/g,'').includes('/'+String(value)+'字'),text);
    };
    const goalDone=async(ctx,submit=true)=>{
      const {page,click,settled}=ctx;
      if(submit)await click('[data-wiz-skip-go]');
      await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
      await page.waitForFunction(()=>view==='editor'&&!!document.querySelector('#chapterBody'));
      await settled();
      return page.locator('#toast').textContent();
    };
    const countLocalWrites=async(page,fault)=>page.evaluate(mode=>{
      const get=Storage.prototype.getItem,set=Storage.prototype.setItem;
      const relevant=k=>/^moyu\.studio\.(?:chapterGoal|bookspec)\./.test(k);
      window.wizardLocalWrites=[];
      window.wizardGoalFault=mode;
      Storage.prototype.getItem=function(key){
        if(relevant(key)&&window.wizardGoalFault==='read')throw new Error('暂时无法读取本机规格');
        return get.call(this,key);
      };
      Storage.prototype.setItem=function(key,value){
        if(relevant(key)){
          window.wizardLocalWrites.push(key.split('.')[2]);
          if(window.wizardGoalFault==='throw')throw new DOMException('空间不足','QuotaExceededError');
          if(window.wizardGoalFault==='silent')return;
        }
        set.call(this,key,value);
      };
    },fault);
    await test('G26 快速新建书按向导所选字数初始化正文目标，重开不改原书和全局偏好',async ctx=>{
      const {page,book,receipt}=ctx;
      await page.evaluate(()=>MoyuStudioTypesetter.setChapterGoal(4500,requestedProject));
      const original=await goalData(page);
      await openGoalWizard(ctx);await countLocalWrites(page);
      await goalDone(ctx);
      const first=await goalData(page),writes=await page.evaluate(()=>wizardLocalWrites);
      receipt('goal',[first.goal,JSON.parse(first.spec).wordsPerChapter,writes]);
      assert.notEqual(first.owner,book.id);
      assert.equal(first.goal,'4000');assert.equal(JSON.parse(first.spec).wordsPerChapter,4000);
      assert.deepEqual(writes,['bookspec','chapterGoal']);
      assert.deepEqual(await goalData(page,book.id),original);
      await goalBar(page,4000);
      assert.equal((await read({id:first.owner})).project.title,'雾中书局4000');
      await page.reload();
      await page.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline&&
        (!!document.querySelector('#chapterBody')||!!document.querySelector('[data-project-open]')));
      const entry=page.locator('[data-project-open="'+first.owner+'"]');
      if(await entry.isVisible())await entry.click();
      await page.waitForFunction(id=>requestedProject===id&&view==='editor'&&!authorProjectSwitchActive,first.owner);
      await goalBar(page,4000);
      assert.deepEqual(await goalData(page),first);
    });
    await test('G27 四站新建书只写一次本机规格和单章目标，书稿与正文栏均可核对',async ctx=>{
      const {page,book,open,call,fill,click,ready,receipt}=ctx;
      const original=await read(book);
      await open();await wizardWords(ctx,5000);
      await fill('#wizHint','渡口的影子留在了另一条船。');
      await call('[data-wiz-direct-foundation]','foundation');await ready('#wizFoundTitle');
      await call('[data-wiz-to-outline]','outline');await ready('#wizOutlineVolTitle');
      await call('[data-wiz-to-chapters]','chapters');
      await countLocalWrites(page);await click('[data-wiz-finalize]');
      await goalDone(ctx,false);
      const local=await goalData(page),writes=await page.evaluate(()=>wizardLocalWrites);
      receipt('goal',[local.goal,JSON.parse(local.spec).wordsPerChapter,writes]);
      assert.notEqual(local.owner,book.id);assert.equal(local.goal,'5000');
      assert.equal(JSON.parse(local.spec).wordsPerChapter,5000);
      assert.deepEqual(writes,['bookspec','chapterGoal']);
      await goalBar(page,5000);
      assert.ok((await read({id:local.owner})).chapters.length>=3);
      assert.deepEqual((await read(book)).chapters,original.chapters);
    });
    await test('G28 续规划新卷不修改手动目标和原有开书规格',async ctx=>{
      const {page,book,outline,call,click}=ctx;
      await page.evaluate(()=>{
        MoyuStudioBookWizard.saveBookSpec(requestedProject,{wordsPerChapter:2000,genre:'玄幻修仙'});
        MoyuStudioTypesetter.setChapterGoal(4600,requestedProject);
      });
      const original=await goalData(page),before=await read(book);
      await countLocalWrites(page);await outline(true);
      await call('[data-wiz-to-chapters]','chapters');
      await click('[data-wiz-finalize]');await goalDone(ctx,false);
      assert.deepEqual(await goalData(page),original);
      assert.deepEqual(await page.evaluate(()=>wizardLocalWrites),[]);
      assert.ok((await read(book)).chapters.length>before.chapters.length);
      await goalBar(page,4600);
    });
    await test('G29 已明确设为三千字的当前书重新立项，保留目标并说明',async ctx=>{
      const {page,book}=ctx;
      await page.evaluate(()=>MoyuStudioTypesetter.setChapterGoal(3000,requestedProject));
      await openGoalWizard(ctx,{current:true});await countLocalWrites(page);
      const tip=await goalDone(ctx),local=await goalData(page);
      assert.equal(local.owner,book.id);assert.equal(local.goal,'3000');
      assert.equal(JSON.parse(local.spec).wordsPerChapter,4000);
      assert.deepEqual(await page.evaluate(()=>wizardLocalWrites),['bookspec']);
      assert.match(tip,/沿用本书已有单章目标/);await goalBar(page,3000);
    });
    await test('G30 等待当前项目的档案回信时改目标，旧向导不能覆盖刚改的数字',async ctx=>{
      const {page,book,click,setHook,pause}=ctx;
      await openGoalWizard(ctx,{current:true});
      const wait=pause();
      setHook((route,loc,req)=>loc==='/api/studio/projects/'+book.id+'/profile'&&req.method()==='POST'&&wait.intercept(route));
      await click('[data-wiz-skip-go]');const res=await wait.ready();assert.equal(res.status,200);
      await page.evaluate(()=>MoyuStudioTypesetter.setChapterGoal(5200,requestedProject));
      wait.release();
      const tip=await goalDone(ctx,false),local=await goalData(page);
      assert.equal(local.owner,book.id);assert.equal(local.goal,'5200');
      assert.match(tip,/沿用本书已有单章目标/);await goalBar(page,5200);
    });
    await test('G31 等待档案回信时另一次修改了本机规格，保留新值并提示',async ctx=>{
      const {page,book,click,setHook,pause}=ctx;
      await openGoalWizard(ctx,{current:true});
      const wait=pause();
      setHook((route,loc,req)=>loc==='/api/studio/projects/'+book.id+'/profile'&&req.method()==='POST'&&wait.intercept(route));
      await click('[data-wiz-skip-go]');await wait.ready();
      await page.evaluate(()=>MoyuStudioBookWizard.saveBookSpec(requestedProject,{wordsPerChapter:5000,hint:'另一个窗口'}));
      const previous=await goalData(page);wait.release();
      const tip=await goalDone(ctx,false);
      assert.deepEqual(await goalData(page),previous);
      assert.match(tip,/本机开书规格已有变化/);
      assert.equal((await read(book)).project.title,'雾中书局4000');
    });
    for(const [id,mode]of [['G32','throw'],['G33','silent']]){
      await test(id+' '+(mode==='throw'?'本机写入报错':'写入无效后回读不符')+'时书库只建一次，区分已建书和未保存设置',async ctx=>{
        const {page,book,setHook,receipt}=ctx;
        await openGoalWizard(ctx);await countLocalWrites(page,mode);
        let created=0;
        setHook((route,loc,req)=>{if(loc==='/api/projects'&&req.method()==='POST')created++;return false});
        const tip=await goalDone(ctx),local=await goalData(page);
        receipt('notice',[tip,created]);
        assert.equal(created,1);assert.notEqual(local.owner,book.id);
        assert.equal((await read({id:local.owner})).project.title,'雾中书局4000');
        assert.equal(local.spec,null);assert.equal(local.goal,null);
        assert.match(tip,/已建书/);assert.match(tip,/本机开书规格未确认保存/);
        assert.match(tip,/单章目标未确认保存/);
        await wizardGuard(page,false,'本地信息无法保存，已确认书库建书');
      });
    }
    for(const [id,mode]of [['G34','read'],['G35','corrupt']]){
      await test(id+' '+(mode==='read'?'本机读取失败':'本机记录异常')+'时不能用默认值覆盖既有设置',async ctx=>{
        const {page,book}=ctx;
        await page.evaluate(mode=>{
          localStorage.setItem('moyu.studio.bookspec.'+requestedProject,mode==='read'?'{"wordsPerChapter":5000}':'{"word');
          localStorage.setItem('moyu.studio.chapterGoal.'+requestedProject,mode==='read'?'4800':'异常');
        },mode);
        const previous=await goalData(page);
        await countLocalWrites(page,mode);await openGoalWizard(ctx,{current:true});
        const tip=await goalDone(ctx);
        await page.evaluate(()=>{window.wizardGoalFault=''});
        assert.deepEqual(await goalData(page),previous);
        assert.deepEqual(await page.evaluate(()=>wizardLocalWrites),[]);
        assert.match(tip,/本机开书规格未能读取/);assert.match(tip,/单章目标未确认保存/);
        assert.equal((await read(book)).project.title,'雾中书局4000');
      });
    }
    await test('G36 点击取消以及档案已提交但回信迟到时关闭，均不改本机规格和单章目标',async ctx=>{
      const {page,book,click,setHook,pause,settled}=ctx;
      const original=await goalData(page);
      await openGoalWizard(ctx,{current:true});await click('[data-wiz-close]');
      assert.deepEqual(await goalData(page),original);
      await openGoalWizard(ctx,{current:true});await countLocalWrites(page);
      const wait=pause();
      setHook((route,loc,req)=>loc==='/api/studio/projects/'+book.id+'/profile'&&req.method()==='POST'&&wait.intercept(route));
      await click('[data-wiz-skip-go]');await wait.ready();
      await click('[data-wiz-close]');await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
      const response=page.waitForResponse(r=>r.url().endsWith('/'+book.id+'/profile')&&r.request().method()==='POST');
      wait.release();await (await response).finished();await settled();
      assert.deepEqual(await goalData(page),original);
      assert.deepEqual(await page.evaluate(()=>wizardLocalWrites),[]);
    });
    await test('G37 本书另有保存操作进行中，向导让出本机设置并说明书库结果',async ctx=>{
      const {page,book}=ctx;
      await openGoalWizard(ctx,{current:true});await countLocalWrites(page);
      const original=await goalData(page);
      // 占住和正文手动设置相同的浏览器锁，稳定重现两个窗口同时确认的情形。
      await page.evaluate(()=>new Promise((resolve,reject)=>{
        navigator.locks.request('moyu.studio.writingTool:chapter:'+requestedProject,()=>
          new Promise(release=>{window.releaseGoal=release;resolve()})).catch(reject);
      }));
      try{
        const tip=await goalDone(ctx);
        assert.deepEqual(await goalData(page),original);
        assert.deepEqual(await page.evaluate(()=>wizardLocalWrites),[]);
        assert.equal((await read(book)).project.title,'雾中书局4000');
        assert.match(tip,/已建书/);assert.match(tip,/核对其他窗口/);
      }finally{await page.evaluate(()=>releaseGoal())}
    });

    console.log(JSON.stringify({engine,passed:results.every(x=>x.passed),cases:results}));
    if(results.some(x=>!x.passed))process.exitCode=1;
  } finally {
    if(browser)await browser.close();
    if(app.exitCode===null&&app.signalCode===null){const stopped=once(app,'exit');app.kill();await stopped}
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1});
