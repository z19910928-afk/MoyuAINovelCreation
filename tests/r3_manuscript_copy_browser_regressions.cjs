'use strict';

// 临时的真实书库、应用页面和文件。仅在明确指定的一步延迟或截断服务回复。
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {clickExportAction,openView}=require('./_studio_ui_helper.cjs');
require('./_workspace_cases.cjs')(async ({api,read,seed,test,saved,switchBook,refreshPosition})=>{
  const route='/api/import/manuscript';
  const modal=p=>p.locator('.author-form').filter({has:p.locator('#manuscriptMode')});
  const submit=p=>modal(p).locator('button[type=submit]');
  const errors=p=>modal(p).locator('.form-error');
  const bookIds=async()=>new Set((await api(null,'/api/projects')).projects.map(x=>x.id));
  const upload=async (p,state)=>{
    const file=Buffer.isBuffer(state)?state:Buffer.from(JSON.stringify(state));
    await p.locator('#fileInput').setInputFiles({name:'稿件.json',mimeType:'application/json',buffer:file});
    await p.locator('#importConfirm').waitFor({timeout:4500});
    assert.equal(await p.locator('#manuscriptMode').inputValue(),'copy');
    assert.equal(await p.locator('#importConfirm').isChecked(),false);
  };
  const confirm=async p=>{
    await p.locator('#importConfirm').check();
    await submit(p).click();
  };
  const replace=async p=>{
    await p.locator('#importConfirm').check();
    await p.locator('#manuscriptMode').selectOption('replace');
    assert.equal(await p.locator('#importConfirm').isChecked(),false);
    assert.equal(await p.locator('#manuscriptTitle').isVisible(),false);
    await p.locator('[data-replace-warning]').waitFor();
    await confirm(p);
  };
  const openCopy=async (p,id)=>{
    await p.waitForFunction(id=>!authorProjectSwitchActive&&backendOnline&&view==='editor'&&
      state.project.id===id&&requestedProject===id&&!document.querySelector('#importConfirm'),id);
    await saved(p);
  };
  const changed=async book=>{
    const state=await read(book);
    state.chapters[0].body='\n\n　　旧版的第一行。\n第二行有 <tag> & 雨。';
    return state;
  };

  await test('J01 从页面下载稿件，切到另一本书导入，打开独立副本再刷新',async({page,book})=>{
    const origin=await changed(book);
    await page.locator('#chapterBody').fill(origin.chapters[0].body);await saved(page);
    const source=await read(book);
    const [download]=await Promise.all([page.waitForEvent('download'),clickExportAction(page,'#exportBtn')]);
    const file=fs.readFileSync(await download.path());
    assert.equal(JSON.parse(file).chapters[0].body,origin.chapters[0].body);
    const target=await seed('另一部作品'),before=await read(target);
    await switchBook(page,target);await saved(page);
    await openView(page,'backups');
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.locator('[data-action="importManuscript"]').click()]);
    await chooser.setFiles({name:'原书.json',mimeType:'application/json',buffer:file});
    await modal(page).waitFor();
    assert.equal(await page.locator('#manuscriptMode option').count(),1);
    await page.locator('#manuscriptTitle').fill('独立新稿');
    const received=page.waitForResponse(r=>new URL(r.url()).pathname===route);
    await confirm(page);
    const response=await received;assert.equal(response.status(),201);
    const copy=(await response.json()).project;
    assert.equal(copy.title,'独立新稿');
    assert.ok(![book.id,target.id].includes(copy.id));
    await openCopy(page,copy.id);
    const info=await refreshPosition(page);
    assert.equal(info.body,origin.chapters[0].body);
    const stored=await read(copy);
    assert.deepEqual(stored.chapters.map(c=>c.body),source.chapters.map(c=>c.body));
    assert.notEqual(stored.chapters[0].id,source.chapters[0].id);
    assert.equal((await api(copy.id,'/api/backups',{})).verified,true);
    assert.deepEqual(await read(book),source);
    assert.deepEqual(await read(target),before);
  });

  await test('J02 同书明确选择替换时先创建可恢复的备份，重开检查两份正文',async({page,book,setHook})=>{
    const old=await read(book),incoming=await changed(book),writes=[];
    setHook(async(_r,path,req)=>{
      if(path==='/api/backups'&&req.method()==='POST'||path==='/api/state'&&req.method()==='PUT')writes.push(path);
      return false;
    });
    await upload(page,incoming);
    const copy=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/backups'&&r.request().method()==='POST');
    await replace(page);
    const backup=await (await copy).json();
    await modal(page).waitFor({state:'detached',timeout:5000});
    assert.equal(backup.verified,true);
    assert.deepEqual(writes,['/api/backups','/api/state']);
    assert.equal((await refreshPosition(page)).body,incoming.chapters[0].body);
    const restored=await api(book.id,'/api/backups/'+backup.id+'/restore',{confirm:true});
    assert.deepEqual((await read(restored.project)).chapters.map(c=>c.body),old.chapters.map(c=>c.body));
    assert.equal((await read(book)).chapters[0].body,incoming.chapters[0].body);
  });

  await test('J03 建副本时服务已写入但回执丢失，同一预览重试只建一本',async({page,book,setHook})=>{
    const old=await read(book),ids=await bookIds(),keys=[];
    let created;
    setHook(async(r,path,req)=>{
      if(path!==route)return false;
      keys.push(req.postDataJSON().creation_key);
      if(keys.length===2){
        await r.fulfill({status:400,json:{error:'本次核对未成功'}});return true;
      }
      if(keys.length!==1)return false;
      const response=await r.fetch();
      created=(await response.json()).project;
      await r.abort('failed');return true;
    });
    await upload(page,old);await confirm(page);
    await errors(page).filter({hasText:'重试'}).waitFor();
    assert.ok(created?.id);
    assert.ok(await page.locator('#manuscriptMode').isDisabled());
    const second=page.waitForResponse(r=>new URL(r.url()).pathname===route&&r.status()===400);
    await submit(page).click();await second;
    await page.waitForFunction(()=>document.querySelector('#importConfirm').form.querySelector('[type=submit]')?.disabled===false);
    assert.ok(await page.locator('#manuscriptMode').isDisabled());
    await submit(page).click();await openCopy(page,created.id);
    assert.equal(keys.length,3);assert.equal(new Set(keys).size,1);
    ids.add(created.id);assert.deepEqual(await bookIds(),ids);
    assert.deepEqual(await read(book),old);
  });

  for(const scenario of ['cancel','change']){
    await test(scenario==='cancel'?'J04 等待备份时取消预览，不再发出替换':'J05 备份后另一页已经改稿，停止替换并保留新正文',async({page,book,pause,setHook})=>{
      const gate=pause(),original=await read(book);
      let writes=0;
      setHook(async(r,path,req)=>{
        if(path==='/api/state'&&req.method()==='PUT')writes++;
        if(path==='/api/backups'&&req.method()==='POST')return gate.intercept(r);
        return false;
      });
      await upload(page,await changed(book));await replace(page);
      assert.equal((await gate.ready()).status,201);
      if(scenario==='cancel'){
        await modal(page).locator('[data-close]').click();
      }else{
        original.chapters[0].body='另一页已写入的新版本';
        await api(book.id,'/api/state',original,'PUT');
      }
      gate.release();
      await page.evaluate(()=>operationChain);
      if(scenario==='change')await errors(page).filter({hasText:'变化'}).waitFor({timeout:4000});
      assert.equal(writes,0);
      assert.equal((await read(book)).chapters[0].body,original.chapters[0].body);
    });
  }

  await test('J06 两台机器的默认书号可能相同，没有共同章节时仅提供独立导入',async({page,book})=>{
    const incoming=await read(book);
    for(const c of incoming.chapters)c.id='alternative_'+c.id;
    const original=await read(book);
    await upload(page,incoming);
    assert.equal(await page.locator('#manuscriptMode option').count(),1);
    await modal(page).locator('[data-close]').click();
    assert.deepEqual(await read(book),original);
  });

  await test('J07 重复章节编号被拒绝，原书、书架与所有已保存章节保持原状',async({page,book})=>{
    const before=await bookIds(),original=await read(book),invalid=await changed(book);
    invalid.chapters[1].id=invalid.chapters[0].id;
    await upload(page,invalid);await confirm(page);
    await errors(page).filter({hasText:'重复'}).waitFor({timeout:4000});
    assert.equal(await submit(page).isEnabled(),true);
    assert.deepEqual(await bookIds(),before);
    assert.deepEqual(await read(book),original);
  });

  await test('J08 损坏的备份回执不能放行替换，正文仍能继续编辑',async({page,book,setHook})=>{
    const old=await read(book);
    let writes=0;
    setHook(async(r,path,req)=>{
      if(path==='/api/state'&&req.method()==='PUT')writes++;
      if(path!=='/api/backups'||req.method()!=='POST')return false;
      const res=await r.fetch();
      await r.fulfill({response:res,json:{verified:true,id:'unrelated',project_id:'other',branch_id:book.branch}});
      return true;
    });
    await upload(page,await changed(book));await replace(page);
    await errors(page).filter({hasText:'停止替换'}).waitFor({timeout:4000});
    await modal(page).locator('[data-close]').click();
    assert.equal(writes,0);
    assert.deepEqual(await read(book),old);
    await page.locator('#chapterBody').fill('返回后继续编辑');await saved(page);
    assert.equal((await read(book)).chapters[0].body,'返回后继续编辑');
  });

  await test('J09 副本已建但首次打开失败，重试真正打开新稿且不重复写入',async({page,book,setHook})=>{
    const incoming=await changed(book),old=await read(book);
    let blocked=true,posts=0,failedReads=0,okReads=0;
    setHook(async(r,path,req)=>{
      if(path===route)posts++;
      if(path==='/api/state'&&req.method()==='GET'&&req.headers()['x-moyu-project']!==book.id){
        if(blocked){
          failedReads++;
          await r.fulfill({status:503,json:{error:'暂时读不到已创建的副本'}});return true;
        }
        okReads++;
      }
      return false;
    });
    await upload(page,incoming);await confirm(page);
    await errors(page).filter({hasText:'重新打开'}).waitFor({timeout:5500});
    const id=await page.evaluate(()=>requestedProject);
    assert.notEqual(id,book.id);assert.ok(failedReads>0);
    blocked=false;
    await submit(page).click();
    await modal(page).waitFor({state:'detached',timeout:5000});
    assert.ok(okReads>0,'再次提交需要重新读取已创建的作品');
    assert.equal(posts,1);
    assert.equal(await page.locator('#chapterBody').inputValue(),incoming.chapters[0].body);
    assert.equal(await page.evaluate(()=>backendOnline&&state.project.id),id);
    assert.deepEqual(await read(book),old);
  });

  await test('J10 等待文件读取时切换作品，旧文件不得进入新书的预览',async({page,book})=>{
    const other=await seed('文件等待时打开的书'),original=await read(book),next=await read(other);
    await page.evaluate(text=>{
      let release;
      const pending=new Promise(resolve=>{release=()=>resolve(text)});
      const fileInput=document.querySelector('#fileInput');
      window.finishReadingFile=async()=>{
        release();
        await window.readingFile;
      };
      window.readingFile=fileInput.onchange({target:{files:[{size:text.length,text:()=>pending}]}});
    },JSON.stringify(original));
    await switchBook(page,other);
    await page.evaluate(()=>window.finishReadingFile());
    assert.equal(await page.locator('#importConfirm').count(),0);
    assert.deepEqual(await read(book),original);
    assert.deepEqual(await read(other),next);
  });

  await test('J11 预览打开后另一页已保存且本页同步到新版本，旧预览不得替换',async({page,book,setHook})=>{
    const incoming=await changed(book),other=await read(book);
    let writes=0,backups=0;
    setHook(async(_r,path,req)=>{
      if(path==='/api/state'&&req.method()==='PUT')writes++;
      if(path==='/api/backups'&&req.method()==='POST')backups++;
      return false;
    });
    await upload(page,incoming);
    other.chapters[0].body='另一窗口在预览期间写下的话';
    await api(book.id,'/api/state',other,'PUT');
    assert.ok(await page.evaluate(()=>hydrate()));
    assert.equal(await page.evaluate(()=>state.chapters[0].body),other.chapters[0].body);
    await replace(page);
    await page.evaluate(()=>operationChain);
    assert.equal(writes,0);assert.equal(backups,0);
    await errors(page).filter({hasText:'变化'}).waitFor({timeout:3000});
    assert.equal((await read(book)).chapters[0].body,other.chapters[0].body);
  });

  await test('J12 连续选择两份文件只显示最后一份，窄屏长标题和操作区可见',async({page,book})=>{
    const first=await read(book),second=await changed(book);
    second.project.title='V'.repeat(200);
    await page.setViewportSize({width:320,height:610});
    await page.evaluate(async([slow,latest])=>{
      let unlock;
      const pending=new Promise(resolve=>{unlock=resolve});
      const change=text=>document.querySelector('#fileInput').onchange({target:{
        files:[{size:text.length,text:async()=>{if(text===slow)await pending;return text}}]}});
      const earlier=change(slow);
      await change(latest);
      unlock();await earlier;
    },[JSON.stringify(first),JSON.stringify(second)]);
    assert.equal(await modal(page).count(),1);
    assert.equal(await page.locator('#manuscriptTitle').inputValue(),second.project.title);
    assert.ok(await modal(page).evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    await modal(page).locator('[data-close]').click();
    assert.equal(await modal(page).count(),0);
    assert.deepEqual(await read(book),first);
  });

  await test('J13 请求发出后关闭预览不再宣称取消，已建立的稿件能从书架读回',async({page,book,pause,setHook})=>{
    const gate=pause(),before=await bookIds(),old=await read(book),incoming=await changed(book);
    setHook((r,path)=>path===route?gate.intercept(r):false);
    await upload(page,incoming);await confirm(page);
    const {data,status}=await gate.ready();
    assert.equal(status,201);
    const close=modal(page).locator('[data-close]');
    assert.match(await close.textContent(),/书架/);
    await close.click();gate.release();
    await page.evaluate(()=>operationChain);
    assert.equal(await page.evaluate(()=>state.project.id),book.id);
    before.add(data.project.id);
    assert.deepEqual(await bookIds(),before);
    assert.deepEqual(await read(book),old);
    assert.equal((await read(data.project)).chapters[0].body,incoming.chapters[0].body);
  });
});
