'use strict';

// 覆盖多窗口离线稿接续，以及历史版本、导入、伏笔与项目档案的保存和作品隔离。
const {openView}=require('./_studio_ui_helper.cjs');
const assert = require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({
  test, seed, read, saved, switchBook, refreshPosition, openSibling, api, waitEditor, addBranch, branchOpen,
})=>{
  const localText = '甲窗仅存本机的临时新稿，不能由乙窗提交。';
  const secondText = '乙窗自己的离线修改。';
  async function disconnect(page,text){
    await saved(page);
    await page.route('**/api/state', route => route.request().method()==='PUT' ?
      route.abort('failed') : route.fallback());
    await page.locator('#chapterBody').fill(text);
    await page.waitForFunction(value=>!backendOnline&&!syncInFlight&&isDirty()&&!draftTimer&&
      JSON.parse(localStorage.getItem(draftCache.key)||'null')?.chapters[0].body===value,text);
  }
  const snapshot = page => page.evaluate(()=>({
    key:draftCache.key,
    owner:localStorage.getItem(draftCache.key+':writer'),
    cached:JSON.parse(localStorage.getItem(draftCache.key)||'null')?.chapters[0].body,
    base:JSON.parse(localStorage.getItem(draftCache.key+':base')||'null')?.chapters[0].body,
    dirty:localStorage.getItem(draftCache.key+':dirty')
  }));
  await test('P01 甲断线改稿后新开乙窗，乙窗不显示或提交甲的正文',async({page,book})=>{
    const before=await read(book);
    await disconnect(page,localText);
    const held=await snapshot(page);
    const peer=await openSibling(page,book);
    await saved(peer);
    assert.equal(await peer.locator('#chapterBody').inputValue(),before.chapters[0].body);
    assert.equal((await refreshPosition(peer)).body,before.chapters[0].body);
    await saved(peer);
    assert.deepEqual(await snapshot(page),held);
    assert.equal((await read(book)).chapters[0].body,before.chapters[0].body);
    assert.equal((await read(book)).version,before.version);
  });
  await test('P02 两扇先后断线的窗口分别重载，第三窗仍然只读已确认正文',async({page,book})=>{
    const before=await read(book);
    await disconnect(page,localText);
    const peer=await openSibling(page,book);
    await disconnect(peer,secondText);
    assert.notEqual((await snapshot(page)).key,(await snapshot(peer)).key);
    for (const [target,value] of [[peer,secondText],[page,localText]]) {
      await target.reload();
      await target.waitForFunction(text=>typeof draftCache!=='undefined'&&draftCache?.dirty&&
        !backendOnline&&!syncInFlight&&isDirty()&&chapter()?.body===text&&!!saveError,value);
      assert.equal(await target.locator('#chapterBody').inputValue(),value);
      assert.equal((await snapshot(target)).cached,value);
    }
    const third=await openSibling(page,book);
    await saved(third);
    assert.equal(await third.locator('#chapterBody').inputValue(),before.chapters[0].body);
    assert.equal((await read(book)).version,before.version);
  });
  await test('P03 甲窗结束后新开窗口仍能找回离线稿并提交一次',async({page,book})=>{
    const peer=await openSibling(page,book);
    await disconnect(peer,localText);
    await peer.close();
    const resumed=await openSibling(page,book);
    await saved(resumed);
    assert.equal(await resumed.locator('#chapterBody').inputValue(),localText);
    assert.equal((await read(book)).chapters[0].body,localText);
  });
  await test('P04 原窗关闭，另一窗口从别的作品返回可以接管离线稿',async({page,book})=>{
    const peer=await openSibling(page,book);
    const other=await seed('接续书');
    await switchBook(page,other);
    await disconnect(peer,localText);
    await peer.close();
    await switchBook(page,book);
    await saved(page);
    assert.equal(await page.locator('#chapterBody').inputValue(),localText);
    assert.equal((await read(book)).chapters[0].body,localText);
  });

  // 历史和参考书可能在回复到达或作者点击确认之前就离开了来源作品。
  const history=async page=>{
    await page.locator('.studio-toolbar-more > summary').click();
    await page.locator('[data-action="revisionHistory"]:visible').first().click();
  };
  const openBook=async(page,book)=>{
    await page.locator('#topBackHubBtn').click();
    await page.locator('[data-project-open="'+book.id+'"]').click();
    await waitEditor(page);
    assert.equal(await page.evaluate(()=>requestedProject),book.id);
  };
  const releaseRead=async(page,gate,path)=>{
    const receipt=page.waitForResponse(r=>new URL(r.url()).pathname===path);
    gate.release();
    await (await receipt).finished();
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  };
  await test('P05 历史读取期间从书架换书，旧版正文不在新书弹出',async({page,book,setHook,pause})=>{
    const other=await seed('新打开的作品'),before=await read(other),gate=pause();
    const path='/api/chapters/'+book.first+'/revisions';
    const writes=[];
    setHook((route,p)=>{
      if(p===path)return gate.intercept(route);
      if(p.endsWith('/restore-revision'))writes.push(p);
      return false;
    });
    await history(page);
    assert.ok((await gate.ready()).data.revisions.length);
    await openBook(page,other);
    await releaseRead(page,gate,path);
    assert.equal(await page.locator('.revision-list').count(),0);
    assert.deepEqual(writes,[]);
    assert.deepEqual(await read(other),before);
  });
  await test('P06 原章正常预览并恢复旧稿，保留新稿的修改历史',async({page,book})=>{
    const before=await read(book),old=before.chapters[0].body,next='后来补上的桥下水声。';
    await page.locator('#chapterBody').fill(next);
    await saved(page);
    const path='/api/chapters/'+book.first+'/revisions?include_body=1&diff=1';
    const item=(await api(book.id,path)).revisions.find(x=>x.body===old);
    assert.ok(item);
    await history(page);
    await page.locator('[data-author-restore="'+item.id+'"]').click();
    const form=page.locator('.author-form').filter({has:page.locator('.prompt-preview')});
    assert.equal(await form.locator('.prompt-preview').textContent(),old);
    const [reply]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/restore-revision')),
      form.locator('[type=submit]').click()
    ]);
    assert.equal(reply.status(),200);
    assert.equal(reply.request().headers()['x-moyu-project'],book.id);
    await form.waitFor({state:'detached'});
    assert.equal(await page.locator('#chapterBody').inputValue(),old);
    assert.equal((await read(book)).chapters[0].body,old);
    assert.ok((await api(book.id,path)).revisions.some(x=>x.body===next));
  });
  await test('P07 历史列表已打开时切换版本，旧历史不能发起恢复',async({page,book,setHook})=>{
    const branch=addBranch(book,'P07'),writes=[];
    setHook((route,p)=>{
      if(p.endsWith('/restore-revision'))writes.push(p);
      return false;
    });
    await history(page);
    const restore=page.locator('[data-author-restore]').first();
    await restore.waitFor();
    await branchOpen(page,book.id,branch);
    if(await restore.isVisible())await restore.click();
    assert.equal(await page.locator('.author-form .prompt-preview').count(),0);
    assert.deepEqual(writes,[]);
    assert.equal(await page.locator('#chapterBody').inputValue(),'分支的初稿');
  });
  const uploadBook=p=>p.locator('#bookFileInput').setInputFiles({
    name:'参考书样稿.txt',mimeType:'text/plain',
    buffer:Buffer.from('第一章 石桥\n桥上的钟声渐渐远去，在夜色中只能看见一丝灯火。\n第二章 秋雨\n新的雨珠从窗棂慢慢落下。')
  });
  const refs=async book=>(await api(book.id,'/api/references')).references;
  await test('P08 参考书预览确认前换书，不向新书提交旧预览',async({page,book,setHook})=>{
    const other=await seed('参考库隔离'),writes=[];
    const beforeA=await refs(book),beforeB=await refs(other);
    setHook((route,p,req)=>{
      if(p==='/api/import/apply')writes.push(req.headers()['x-moyu-project']);
      return false;
    });
    await uploadBook(page);
    await page.locator('#importBookMode').selectOption('reference');
    await page.locator('#importBookTitle').fill('保留的参考书标题');
    await switchBook(page,other);
    const button=page.locator('[data-import-confirm]');
    await button.click();
    const modal=page.locator('.candidate-modal').filter({has:button});
    await modal.locator('.form-error').filter({hasText:'作品或版本已切换'}).waitFor();
    assert.ok(await button.isDisabled());
    assert.equal(await page.locator('#importBookTitle').inputValue(),'保留的参考书标题');
    const [cancel]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/import/cancel')),
      modal.locator('[data-close]').click()
    ]);
    assert.ok(cancel.ok());
    assert.equal(cancel.request().headers()['x-moyu-project'],book.id);
    await button.waitFor({state:'detached'});
    assert.deepEqual(writes,[]);
    assert.deepEqual(await refs(book),beforeA);
    assert.deepEqual(await refs(other),beforeB);
  });
  await test('P09 导入预览尚未返回，离开原书再回来也不接收旧预览',async({page,book,pause,setHook})=>{
    const other=await seed('中途打开的作品'),gate=pause(),path='/api/import/preview';
    setHook((route,p)=>p===path&&gate.intercept(route));
    await uploadBook(page);
    assert.ok((await gate.ready()).data.preview_id);
    await openBook(page,other);
    await openBook(page,book);
    await releaseRead(page,gate,path);
    assert.equal(await page.locator('[data-import-confirm]').count(),0);
  });
  await test('P10 参考书已保存，旧参考库读取迟到不能把新书切走',async({page,book,setHook,pause})=>{
    const other=await seed('新稿件'),gate=pause(),writes=[],path='/api/references';
    const beforeA=await refs(book),beforeB=await refs(other);
    setHook((route,p,req)=>{
      if(p==='/api/import/apply')writes.push(req.headers()['x-moyu-project']);
      if(p===path&&writes.length)return gate.intercept(route);
      return false;
    });
    await uploadBook(page);
    await page.locator('#importBookMode').selectOption('reference');
    await page.locator('[data-import-confirm]').click();
    assert.equal((await gate.ready()).status,200);
    await switchBook(page,other);
    await releaseRead(page,gate,path);
    assert.deepEqual(await page.evaluate(()=>[requestedProject,view]),[other.id,'editor']);
    assert.equal(await page.locator('[data-import-confirm]').count(),0);
    assert.deepEqual(writes,[book.id]);
    assert.equal((await refs(book)).length,beforeA.length+1);
    assert.deepEqual(await refs(other),beforeB);
  });

  const plotQuote='一柄铜钥匙放在旧桥西侧的台阶上。';
  const preparePlot=async(page,book)=>{
    await page.locator('#chapterBody').fill(plotQuote);
    await saved(page);
    await openView(page,'plot');
    await page.locator('[data-action="newPlot"]').click();
    await page.locator('#plotText').fill('铜钥匙关联旧屋的门。');
    await page.locator('.author-form [type=submit]').click();
    await page.locator('.author-form').waitFor({state:'detached'});
    await saved(page);
    return (await read(book)).plot.setup[0].id;
  };
  const openSource=async(page,book,plotId)=>{
    await page.locator('[data-plot-move="'+plotId+'"]').click();
    await page.locator('#plotSourceQuote').fill(plotQuote);
    await page.locator('#plotSourceChapter').selectOption(book.first);
  };
  const linkPath='/api/story/foreshadow-links';
  await test('P11 伏笔来源读取期间离开原书再回来，不接收旧表单',async({page,book,setHook,pause})=>{
    const other=await seed('伏笔往返书'),plotId=await preparePlot(page,book),gate=pause();
    setHook((route,path,req)=>path===linkPath&&req.method()==='GET'&&gate.intercept(route));
    await page.locator('[data-plot-move="'+plotId+'"]').click();
    assert.equal((await gate.ready()).status,200);
    await openBook(page,other);
    await openBook(page,book);
    await releaseRead(page,gate,linkPath);
    assert.equal(await page.locator('#plotSourceQuote').count(),0);
  });
  await test('P12 核对伏笔原句时取消并切书，不向新书提交原句或阶段',async({page,book,setHook})=>{
    const other=await seed('不应接收旧伏笔'),before=await read(other);
    const plotId=await preparePlot(page,book),writes=[];
    await openSource(page,book,plotId);
    setHook((route,path,req)=>{
      if(req.method()!=='GET'&&(path===linkPath||path.startsWith('/api/plot/')))writes.push(path);
      return false;
    });
    // 只延迟这次真实的正文核对结果，不改动输入和计算结果。
    await page.evaluate(quote=>{
      const original=crypto.subtle.digest.bind(crypto.subtle);
      const gate=new Promise(release=>{window.resumeQuoteCheck=release});
      crypto.subtle.digest=async(algorithm,bytes)=>{
        const result=await original(algorithm,bytes);
        if(new TextDecoder().decode(bytes)===quote){
          crypto.subtle.digest=original;
          window.quoteCheckReady=true;
          await gate;
        }
        return result;
      };
    },plotQuote);
    await page.locator('.author-form [type=submit]').click();
    await page.waitForFunction(()=>window.quoteCheckReady===true);
    await page.locator('.author-form [data-close]').click();
    await openBook(page,other);
    await page.evaluate(async()=>{
      window.resumeQuoteCheck();
      await new Promise(done=>requestAnimationFrame(()=>done()));
      await operationChain;
    });
    assert.deepEqual(writes,[]);
    assert.deepEqual(await read(other),before);
    assert.deepEqual((await api(other.id,linkPath)).foreshadowing,[]);
  });
  await test('P13 伏笔来源已保存但阶段写入失败，只补存阶段且不重复新增来源',async({page,book,setHook})=>{
    const plotId=await preparePlot(page,book),writes=[];
    await openSource(page,book,plotId);
    await page.locator('#plotStage').selectOption('develop');
    setHook(async(route,path,req)=>{
      if(req.method()==='GET')return false;
      if(path===linkPath)writes.push('来源');
      if(path==='/api/plot/'+plotId){
        writes.push('阶段');
        if(writes.length===2){
          await route.fulfill({status:503,json:{error:'暂时未保存阶段'}});
          return true;
        }
      }
      return false;
    });
    const submit=page.locator('.author-form [type=submit]');
    const links=async()=>(await api(book.id,linkPath)).foreshadowing.filter(item=>item.plot_id===plotId);
    await submit.click();
    await page.locator('.author-form .form-error').filter({hasText:'暂时未保存阶段'}).waitFor();
    assert.equal((await links()).length,1);
    assert.ok(await page.locator('#plotSourceQuote').isDisabled());
    await submit.click();
    await submit.waitFor({state:'detached'});
    assert.deepEqual(writes,['来源','阶段','阶段']);
    const result=await links();
    assert.equal(result.length,1);
    assert.equal(result[0].chapter_id,book.first);
    assert.equal(result[0].source_quote,plotQuote);
    assert.ok((await read(book)).plot.develop.some(item=>item.id===plotId));
  });
  await test('P14 伏笔来源已保存但回执丢失，核对后不重复新增',async({page,book,setHook})=>{
    const plotId=await preparePlot(page,book),writes=[];
    await openSource(page,book,plotId);
    setHook(async(route,path,req)=>{
      if(req.method()!=='GET'&&path.startsWith(linkPath)){
        writes.push(req.method());
        if(writes.length===1){
          await route.fetch();
          await route.abort('failed');
          return true;
        }
      }
      return false;
    });
    const submit=page.locator('.author-form [type=submit]');
    await submit.click();
    await page.locator('.author-form .form-error').filter({hasText:'来源保存结果未确认'}).waitFor();
    assert.equal(await submit.isVisible(),false);
    assert.equal(await page.locator('#plotSourceQuote').inputValue(),plotQuote);
    await page.locator('.author-form [data-close]').click();
    const links=async()=>(await api(book.id,linkPath)).foreshadowing.filter(item=>item.plot_id===plotId);
    const stored=await links();
    assert.equal(stored.length,1);
    await page.locator('[data-plot-move="'+plotId+'"]').click();
    assert.equal(await page.locator('#plotEvidenceLink').inputValue(),stored[0].id);
    await submit.click();
    await submit.waitFor({state:'detached'});
    assert.deepEqual(writes,['POST','PATCH']);
    assert.equal((await links()).length,1);
  });

  // 书名随稿件保存，扩展档案单独写入。只有两处都确认才能关闭。
  const profilePath=book=>'/api/studio/projects/'+book.id+'/profile';
  const profileOf=async book=>(await api(null,'/api/studio/projects/hub')).projects.find(x=>x.id===book.id);
  const profileForm=async page=>{
    await page.locator('#topBookTitlePill').click();
    const form=page.locator('.modal').filter({has:page.locator('#pTitle')});
    return {form,ok:form.locator('[data-ok]'),error:form.locator('.form-error')};
  };
  await test('P15 预估章数越界不先改书名，改正后档案可正常保存',async({page,book,setHook})=>{
    const {form,ok}=await profileForm(page),before=await read(book);
    const writes=[];
    setHook((route,p,req)=>{
      if(p===profilePath(book)||p==='/api/state'&&req.method()==='PUT')writes.push(p);
      return false;
    });
    await page.locator('#pTitle').fill('渡口的钟声');
    await page.locator('#pProtagonist').fill('潮生');
    const chapters=page.locator('#pTargetChapters');
    for(const value of ['100001','-1','3.5']){
      await chapters.fill(value);
      await ok.click();
      assert.ok(await chapters.isVisible());
      assert.equal(await chapters.evaluate(input=>input.validity.valid),false);
    }
    assert.deepEqual(writes,[]);
    assert.deepEqual(await read(book),before);
    await chapters.fill('100000');
    await ok.click();await form.waitFor({state:'detached'});
    assert.deepEqual(writes,['/api/state',profilePath(book)]);
    const stored=await profileOf(book);
    assert.deepEqual([stored.title,stored.protagonist,stored.target_chapters],['渡口的钟声','潮生',100000]);
  });
  await test('P16 主角保存失败或回执不全，保留档案输入，重试不重复提交已存的书名',async({page,book,setHook})=>{
    const {form,ok,error}=await profileForm(page),writes=[];
    let attempt=0;
    setHook(async(route,p,req)=>{
      if(p==='/api/state'&&req.method()==='PUT')writes.push(p);
      if(p!==profilePath(book))return false;
      writes.push(p);attempt++;
      if(attempt===1){await route.fulfill({status:503,json:{error:'书库繁忙'}});return true}
      if(attempt===2){await route.fulfill({json:{ok:true,project:{id:book.id}}});return true}
      return false;
    });
    await page.locator('#pTitle').fill('潮汐长廊');
    await page.locator('#pProtagonist').fill('夜航');
    await ok.click();await error.filter({hasText:'书库繁忙'}).waitFor();
    assert.match(await error.textContent(),/书名等基础资料已保存。主角等扩展档案保存未确认/);
    assert.equal((await read(book)).project.title,'潮汐长廊');
    assert.notEqual((await profileOf(book)).protagonist,'夜航');
    await ok.click();await error.filter({hasText:'未收到对应作品'}).waitFor();
    assert.equal(await page.locator('#pProtagonist').inputValue(),'夜航');
    await ok.click();await form.waitFor({state:'detached'});
    assert.equal((await profileOf(book)).protagonist,'夜航');
    assert.deepEqual(writes,['/api/state',...Array(3).fill(profilePath(book))]);
  });
  await test('P17 书名保存断线时告知待同步，扩展档案留在原窗，重连后补存',async({page,book,setHook})=>{
    const {form,ok,error}=await profileForm(page);
    let offline=true,extra=0;
    setHook(async(route,p,req)=>{
      if(p===profilePath(book))extra++;
      if(offline&&p==='/api/state'){await route.abort('failed');return true}
      return false;
    });
    await page.locator('#pTitle').fill('中断时的旧灯');
    await page.locator('#pProtagonist').fill('宁舟');
    await ok.click();await error.filter({hasText:'档案尚未提交'}).waitFor();
    assert.match(await error.textContent(),/待同步/);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem(draftCache.key)).project.title),'中断时的旧灯');
    assert.equal(await page.locator('#pProtagonist').inputValue(),'宁舟');
    assert.notEqual((await read(book)).project.title,'中断时的旧灯');
    assert.equal(extra,0);
    offline=false;
    await page.evaluate(()=>reconnect());
    await saved(page);
    await ok.click();await form.waitFor({state:'detached'});
    assert.equal((await read(book)).project.title,'中断时的旧灯');
    assert.equal((await profileOf(book)).protagonist,'宁舟');
    assert.equal(extra,1);
  });
  await test('P18 档案已提交但回执迟到，切书后旧表单不能改写新书',async({page,book,setHook,pause})=>{
    const other=await seed('另一部书的档案'),before=await profileOf(other);
    const {form,ok,error}=await profileForm(page),gate=pause(),writes=[];
    setHook((route,p)=>{
      if(!p.endsWith('/profile'))return false;
      writes.push(p);return gate.intercept(route);
    });
    await page.locator('#pProtagonist').fill('渡船人');
    await ok.click();
    assert.equal((await gate.ready()).data.project.protagonist,'渡船人');
    assert.ok(await ok.isDisabled());
    await switchBook(page,other);
    await releaseRead(page,gate,profilePath(book));
    await error.filter({hasText:'作品或版本已切换'}).waitFor();
    assert.equal(await page.locator('#pProtagonist').inputValue(),'渡船人');
    await ok.click();
    await form.locator('[data-close]').click();
    assert.deepEqual(writes,[profilePath(book)]);
    assert.equal((await profileOf(book)).protagonist,'渡船人');
    assert.equal((await profileOf(other)).protagonist,before.protagonist);
    assert.equal((await read(other)).project.title,before.title);
  });
  await test('P19 书架编辑非当前作品，仅更新目标档案',async({page,book})=>{
    const other=await seed('书架目标档案'),before=await read(book);
    await page.locator('#topBackHubBtn').click();
    await page.locator('[data-project-hub-edit="'+other.id+'"]').click();
    await page.locator('#pTitle').fill('山谷的第二个春日');
    await page.locator('#pProtagonist').fill('阿雪');
    await page.locator('.author-form [type=submit]').click();
    await page.locator('#pTitle').waitFor({state:'detached'});
    const target=await profileOf(other);
    assert.deepEqual([target.title,target.protagonist],['山谷的第二个春日','阿雪']);
    assert.deepEqual(await read(book),before);
  });
  await test('P20 两窗分别改主角与预估章数，后保存的窗口不覆盖另一处的改动',async({page,book})=>{
    const first=await profileForm(page),peer=await openSibling(page,book);
    const second=await profileForm(peer);
    await page.locator('#pProtagonist').fill('浦桥');
    await peer.locator('#pTargetChapters').fill('72');
    await first.ok.click();await first.form.waitFor({state:'detached'});
    await second.ok.click();await second.form.waitFor({state:'detached'});
    const after=await profileOf(book);
    assert.deepEqual([after.protagonist,after.target_chapters],['浦桥',72]);
  });
  await test('P21 快速建书保存预设主角，明确清空档案时不再带回向导原值',async({page})=>{
    await page.locator('#topBackHubBtn').click();
    await page.locator('[data-action="createProject"]').click();
    await page.locator('[data-switch-to-ai-wizard]').click();
    if(!await page.locator('#wizProtagonist').isVisible())
      await page.locator('.studio-wiz-head [data-wiz-toggle-pro]').click();
    await page.locator('#wizProtagonist').fill('雁鸣');
    await page.locator('[data-wiz-skip-toggle]').click();
    await page.locator('#wizSkipTitle').fill('无定数的春天');
    await page.locator('[data-wiz-skip-go]').click();
    await page.locator('.studio-wiz-modal').waitFor({state:'hidden'});
    await waitEditor(page);
    const created={id:await page.evaluate(()=>requestedProject)};
    const first=await profileOf(created);
    assert.equal(first.protagonist,'雁鸣');
    assert.ok(first.target_chapters>0&&first.channel);
    const {form,ok}=await profileForm(page);
    await page.locator('#pProtagonist').fill('');
    await page.locator('#pTargetChapters').fill('0');
    await page.locator('#pChannel').selectOption('');
    await page.locator('#pPov').selectOption('');
    await ok.click();await form.waitFor({state:'detached'});
    const after=await profileOf(created);
    assert.deepEqual([after.protagonist,after.target_chapters,after.channel,after.pov],['',0,'','']);
    await profileForm(page);
    const fields=['#pProtagonist','#pTargetChapters','#pChannel','#pPov'];
    assert.deepEqual(await Promise.all(fields.map(id=>page.locator(id).inputValue())),['','0','','']);
    assert.match(await form.locator('details').textContent(),/雁鸣/);
  });

  // 本机模板只在各自作品下生效。故障只注入这两类临时键，正文仍由真实本机书库读写。
  const templateKinds=[
    {label:'卡片模板',prefix:'cardTemplates',form:'[data-tpl-form]',name:'#tplName',value:'#tplFields',
      modal:'.studio-tpl-modal',open:'[data-studio-templates]',remove:'[data-tpl-delete]',sample:'港口\n航线'},
    {label:'快捷指令',prefix:'promptPresets',form:'[data-preset-form]',name:'#presetTitle',value:'#presetPrompt',
      modal:'.studio-preset-modal',open:'[data-editor-preset-all]',remove:'[data-preset-del]',sample:'展现海浪与汽笛'}
  ];
  const openTemplates=async(page,kind)=>{
    if(kind.prefix==='cardTemplates')await openView(page,'world');
    await page.locator(kind.open).click();
    await page.locator(kind.form).waitFor();
  };
  const fillTemplateDraft=async(page,kind,title='船队')=>{
    await page.locator(kind.name).fill(title);await page.locator(kind.value).fill(kind.sample);
  };
  const installTemplateFault=async(page,kind,mode)=>{
    await page.evaluate(({prefix,mode})=>{
      const key='moyu.studio.'+prefix+':'+requestedProject;
      const get=Storage.prototype.getItem,set=Storage.prototype.setItem;
      window.templateFault={key,mode,writes:0,read:()=>get.call(localStorage,key)};
      Storage.prototype.getItem=function(k){
        if(this===localStorage&&k===key&&templateFault.mode==='read')throw new Error('临时读取失败');
        return get.call(this,k);
      };
      Storage.prototype.setItem=function(k,v){
        if(this!==localStorage||k!==key)return set.call(this,k,v);
        templateFault.writes++;
        if(templateFault.mode==='quota')throw new Error('临时写入失败');
        if(templateFault.mode==='lost')return;
        set.call(this,k,v);
        if(templateFault.mode==='ack')templateFault.mode='read';
      };
    },{prefix:kind.prefix,mode});
  };
  const setFault=(page,mode)=>page.evaluate(mode=>{templateFault.mode=mode},mode);
  const readTemplates=page=>page.evaluate(()=>JSON.parse(templateFault.read()||'[]'));
  const templateSaved=async(page,kind)=>{
    await page.locator(kind.form+' [type="submit"]').click();
    await page.waitForFunction(sel=>!document.querySelector(sel)?.hasAttribute('data-template-busy'),kind.form);
  };
  const retryTemplates=(page,kind)=>page.locator(kind.modal).getByRole('button',{name:'重新读取',exact:true});
  for(const kind of templateKinds){
    await test(kind.label+'写入失败保留表单，重试成功后才能删除',async({page,book})=>{
      const before=await read(book);
      await installTemplateFault(page,kind,'quota');await openTemplates(page,kind);
      await fillTemplateDraft(page,kind);await templateSaved(page,kind);
      assert.equal(await page.locator(kind.name).inputValue(),'船队');
      assert.equal(await page.locator(kind.value).inputValue(),kind.sample);
      assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('template-draft')),true);
      assert.deepEqual(await readTemplates(page),[]);
      await setFault(page,'ok');await templateSaved(page,kind);
      const first=await readTemplates(page);
      assert.equal(first.length,1);
      assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('template-draft')),false);
      await fillTemplateDraft(page,kind,'准备中的新内容');
      page.on('dialog',d=>d.accept());
      for(const action of ['lost','ok']){
        await setFault(page,action);await page.locator(kind.remove).click();
        await page.waitForFunction(sel=>!document.querySelector(sel)?.hasAttribute('data-template-busy'),kind.form);
        if(action==='lost'){
          assert.deepEqual(await readTemplates(page),first);
          await retryTemplates(page,kind).click();
        }
        assert.equal(await page.locator(kind.name).inputValue(),'准备中的新内容');
        assert.equal(await page.locator(kind.value).inputValue(),kind.sample);
      }
      assert.deepEqual(await readTemplates(page),[]);
      assert.deepEqual((await read(book)).chapters,before.chapters);
    });
    await test(kind.label+'读取异常或已有条目损坏，原内容不被空列表覆盖',async({page})=>{
      await installTemplateFault(page,kind,'ok');await openTemplates(page,kind);
      await fillTemplateDraft(page,kind);await templateSaved(page,kind);
      const old=await page.evaluate(()=>templateFault.read());
      await fillTemplateDraft(page,kind,'新增');await setFault(page,'read');
      await templateSaved(page,kind);
      assert.equal(await page.evaluate(()=>templateFault.read()),old);
      assert.equal(await page.locator(kind.name).inputValue(),'新增');
      await setFault(page,'ok');
      for(const raw of ['[',JSON.stringify([...JSON.parse(old),null])]){
        await page.evaluate(raw=>localStorage.setItem(templateFault.key,raw),raw);
        await retryTemplates(page,kind).click();
        assert.equal(await page.locator(kind.form+' [type="submit"]').isDisabled(),true);
        assert.equal(await page.evaluate(()=>templateFault.read()),raw);
      }
      await page.evaluate(old=>localStorage.setItem(templateFault.key,old),old);
      await retryTemplates(page,kind).click();await templateSaved(page,kind);
      assert.equal((await readTemplates(page)).length,2);
    });
    await test(kind.label+'写后核对失败先重读，避免重试生成两条',async({page})=>{
      await installTemplateFault(page,kind,'ack');await openTemplates(page,kind);
      await fillTemplateDraft(page,kind);await templateSaved(page,kind);
      assert.equal(await page.locator(kind.value).inputValue(),kind.sample);
      assert.equal(await page.locator(kind.form+' [type="submit"]').isDisabled(),true);
      await setFault(page,'ok');await retryTemplates(page,kind).click();
      assert.equal(await page.locator(kind.value).inputValue(),'');
      assert.deepEqual(await page.evaluate(()=>[templateFault.writes,JSON.parse(templateFault.read()).length]),[1,1]);
    });
    await test(kind.label+'切书前保留的旧表单不能写入新作品',async({page,book})=>{
      const other=await seed('模板乙书');
      await openTemplates(page,kind);await fillTemplateDraft(page,kind);
      await page.evaluate(sel=>{window.oldTemplateForm=document.querySelector(sel)},kind.form);
      await switchBook(page,other);
      await page.evaluate(()=>oldTemplateForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
      await page.waitForFunction(()=>!oldTemplateForm.hasAttribute('data-template-busy'));
      const raw=await page.evaluate(([p,a,b])=>[a,b].map(id=>localStorage.getItem('moyu.studio.'+p+':'+id)),[kind.prefix,book.id,other.id]);
      assert.deepEqual(raw,[null,null]);
    });
  }
  await test('指令库筛选不清空草稿，达到40条不自动淘汰作者收藏',async({page})=>{
    const kind=templateKinds[1];
    await installTemplateFault(page,kind,'ok');
    const original=await page.evaluate(()=>{
      const rows=Array.from({length:40},(_,i)=>({id:'preset-'+i,title:'原指令'+i,category:'自定义',prompt:'内文'+i,builtin:false}));
      localStorage.setItem(templateFault.key,JSON.stringify(rows));return rows;
    });
    await openTemplates(page,kind);await fillTemplateDraft(page,kind);
    await page.locator('[data-preset-cat="自定义"]').click();
    assert.equal(await page.locator(kind.value).inputValue(),kind.sample);
    await templateSaved(page,kind);
    assert.deepEqual(await readTemplates(page),original);
    assert.equal(await page.locator(kind.value).inputValue(),kind.sample);
  });
  await test('同章重绘后指令填入当前控件，取消替换保留作者手写要求',async({page})=>{
    const kind=templateKinds[1],input=page.locator('#aiInstruction');
    await input.fill('保留手写');await openTemplates(page,kind);
    await page.evaluate(()=>{window.priorInstruction=document.querySelector('#aiInstruction');render()});
    assert.equal(await page.evaluate(()=>priorInstruction.isConnected),false);
    const use=page.locator('[data-preset-apply="pace-hook"]');
    page.once('dialog',d=>d.dismiss());await use.click();
    assert.equal(await input.inputValue(),'保留手写');
    assert.equal(await use.isVisible(),true);
    page.once('dialog',d=>d.accept());await use.click();
    assert.equal(await input.inputValue(),await page.evaluate(()=>MoyuStudioPromptPresets.BUILTIN.find(p=>p.id==='pace-hook').prompt));
    assert.equal(await page.evaluate(()=>priorInstruction.value),'保留手写');
  });
  await test('两个窗口共用指令时，旧页面不能删除或套用已改内容',async({page,book})=>{
    const kind=templateKinds[1];
    await installTemplateFault(page,kind,'ok');await openTemplates(page,kind);
    await fillTemplateDraft(page,kind);await templateSaved(page,kind);
    const [item]=await readTemplates(page);
    const peer=await openSibling(page,book);
    const next={...item,prompt:'乙窗刚更新'};
    await peer.evaluate(([id,row])=>localStorage.setItem('moyu.studio.promptPresets:'+id,JSON.stringify([row])),[book.id,next]);
    await page.locator('[data-preset-apply="'+item.id+'"]').click();
    assert.equal(await page.locator('#aiInstruction').inputValue(),'');
    assert.equal(await retryTemplates(page,kind).isVisible(),true);
    page.once('dialog',d=>d.accept());await page.locator(kind.remove).click();
    assert.deepEqual(await readTemplates(page),[next]);
  });
  await test('手改设定描述后修改结构字段不恢复旧值，同名字段暂停自动合并',async({page,book})=>{
    const kind=templateKinds[0];
    await openTemplates(page,kind);await fillTemplateDraft(page,kind);await templateSaved(page,kind);
    await page.locator(kind.modal+' [data-close]').click();
    await page.locator('[data-action="newRecord"]').click();await page.locator('#recordName').fill('红船');
    const first=page.locator('[data-pick-tpl]').first();
    await first.click();
    await page.locator('[data-pick-tpl]').filter({hasText:'船队'}).click();
    assert.equal(await page.locator('#recordType').inputValue(),'设定');
    await page.locator('#recordType').fill('自定类型');await first.click();
    await page.locator('[data-pick-tpl]').filter({hasText:'船队'}).click();
    assert.equal(await page.locator('#recordType').inputValue(),'自定类型');
    await page.locator('[data-tpl-field="港口"]').fill('旧港');
    const description=page.locator('#recordDesc');
    await description.fill('【港口】旧港\n【港口】新港\n---\n　　船上有猫\n');
    assert.equal(await page.locator('[data-tpl-field]').count(),0);
    await description.fill('【港口】新港\n---\n　　船上有猫\n');
    await page.locator('[data-tpl-field="航线"]').fill('南行');
    const result='【港口】新港\n【航线】南行\n---\n　　船上有猫\n';
    assert.equal(await description.inputValue(),result);
    await page.locator('.author-form [type="submit"]').click();
    await page.locator('.author-form').waitFor({state:'detached'});
    assert.equal((await read(book)).records.find(row=>row.name==='红船').description,result);
  });
  await test('助手沿用本书的指令收藏，插入后保留原问题且不发送',async({page})=>{
    const kind=templateKinds[1];
    await openTemplates(page,kind);await fillTemplateDraft(page,kind);await templateSaved(page,kind);
    await page.locator(kind.modal+' [data-close]').click();
    const input=page.locator('#agentChatInput');
    await input.fill('手写问题');
    await page.locator('[data-chat-presets]').click();
    await page.locator('[data-preset-cat="自定义"]').click();
    await page.locator('[data-preset-apply]').click();
    assert.equal(await input.inputValue(),'手写问题\n\n'+kind.sample);
  });
  await test('模板字段重复或过长不截断，缩短后保留全部有效字段',async({page})=>{
    const kind=templateKinds[0];
    await installTemplateFault(page,kind,'ok');await openTemplates(page,kind);
    await page.locator(kind.name).fill('引航员');
    for(const text of ['姓名\n姓名','海'.repeat(25),'错】误',Array.from({length:13},(_,i)=>'项'+i).join('\n')]){
      await page.locator(kind.value).fill(text);await templateSaved(page,kind);
      assert.deepEqual(await readTemplates(page),[]);
      assert.equal(await page.locator(kind.value).inputValue(),text);
    }
    await page.locator(kind.value).fill('姓名\n年龄');await templateSaved(page,kind);
    assert.deepEqual((await readTemplates(page))[0].fields.map(f=>f.key),['姓名','年龄']);
  });

  await test('长英文收藏在桌面和窄窗口换行，保存和删除按钮都留在视野内',async({page})=>{
    const measurements=[];
    for(const kind of [...templateKinds].reverse()){
      await openTemplates(page,kind);
      const form=page.locator(kind.form);
      await page.locator(kind.name).fill('H'.repeat(kind.prefix==='cardTemplates'?32:24));
      await page.locator(kind.value).fill('W'.repeat(kind.prefix==='cardTemplates'?24:350));
      await templateSaved(page,kind);await page.locator(kind.remove).waitFor();
      for(const width of [1440,390,320]){
        await page.setViewportSize({width,height:width>600?950:760});
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
        measurements.push(await form.evaluate(form=>{
          const modal=form.parentNode,list=modal.querySelector('.studio-preset-list,.studio-tpl-list');
          const del=list.querySelector('[data-tpl-delete],[data-preset-del]'),save=form.querySelector('[type=submit]');
          const inside=el=>{const box=el.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth};
          return {width:innerWidth,lib:modal.className,overflow:modal.scrollWidth-modal.clientWidth,
            list:list.scrollWidth-list.clientWidth,del:inside(del),save:inside(save)};
        }));
      }
      await page.setViewportSize({width:1440,height:950});
      await form.locator('[data-close]').click();
    }
    assert.ok(measurements.every(o=>o.overflow<=1&&o.list<=1&&o.del&&o.save),JSON.stringify(measurements));
  });

  // 先实际提交，再截断回执。用户在等待或断线时撤销、切章，不能让旧回执抹掉新稿。
  for(const [name,mode] of [
    ['P22 回执正常时切到下一章，恢复的正文仍写回第一章','正常'],
    ['P23 提交前已断线，改回原稿无需作者核对','未提交'],
    ['P24 书库已收到删节稿，回执丢失后再撤销，重连时保留完整原文','断线后'],
    ['P25 书库已收到删节稿，等待回执时恢复原文并立即重开','重开'],
    ['P26 等待回执时改回原文，另一窗口改第二章，两章分别保留','异章'],
    ['P27 第三份正文只核对相关一章，重开后选本地不覆盖另一章','同章'],
    ['P28 保存前开始读取的旧回执迟到，不能掩盖书库已收到的删节稿','旧读'],
    ['P29 仅缓存本次送出章号和后改标记，重开可选书库稿','标记'],
  ]){
    await test(name,async({page,book,setHook,pause})=>{
      await saved(page);
      const before=await read(book),first=before.chapters[0].body,second=before.chapters[1].body;
      const brief=first.slice(0,2),peer=first+'同章另一份。',other=second+'第二章的批注。';
      const stage=Promise.withResolvers(),release=Promise.withResolvers(),older=pause();
      let writes=0,reads=0,disconnected=false;
      setHook(async(route,path,req)=>{
        if(path!=='/api/state')return false;
        if(req.method()==='GET'&&disconnected){
          await route.abort('failed');return true;
        }
        if(req.method()==='GET'&&mode==='旧读'&&++reads===1)return older.intercept(route);
        if(req.method()!=='PUT'||++writes!==1)return false;
        try{
          const posted=req.postDataJSON();
          assert.equal(posted.chapters[0].body,brief);
          const response=mode==='未提交'?null:await route.fetch();
          if(response)assert.ok(response.ok());
          stage.resolve();
          await release.promise;
          if(mode==='正常')await route.fulfill({response});
          else await route.abort('failed').catch(()=>{});
        }catch(error){stage.reject(error);throw error}
        return true;
      });
      if(mode==='旧读'){
        await page.evaluate(()=>{window.precedingRead=hydrate()});
        assert.equal((await older.ready()).status,200);
      }
      const editor=page.locator('#chapterBody');
      const stopped=()=>page.waitForFunction(()=>!syncInFlight&&!backendOnline);
      try{
        await editor.fill(brief);
        await Promise.race([stage.promise,require('node:events').once(AbortSignal.timeout(12000),'abort')
          .then(()=>{throw new Error('未等到本次正文保存')})]);
        assert.equal((await read(book)).chapters[0].body,mode==='未提交'?first:brief);
        if(mode==='断线后'){
          disconnected=true;
          release.resolve();await stopped();
          await page.locator('[data-editor-undo]').first().click();
        }else await editor.fill(first);
        assert.equal(await editor.inputValue(),first);
        await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').click();
        assert.equal(await editor.inputValue(),second);
        if(mode==='异章'||mode==='同章'){
          const next=await read(book);
          if(mode==='同章')next.chapters[0].body=peer;
          next.chapters[1].body=other;
          await api(book.id,'/api/state',next,'PUT');
        }
        if(mode==='重开'){await page.reload();await waitEditor(page)}
      }finally{release.resolve()}
      if(mode!=='正常'&&mode!=='重开'){
        await stopped();
        const guard=await page.evaluate(()=>{
          const closing=new Event('beforeunload',{cancelable:true});
          window.dispatchEvent(closing);
          return {prevented:closing.defaultPrevented,body:JSON.parse(localStorage.getItem(draftCache.key)).chapters[0].body};
        });
        assert.deepEqual(guard,{prevented:true,body:first});
        if(mode==='旧读'){
          older.release();
          await page.evaluate(()=>window.precedingRead);
        }else if(mode==='标记'){
          const mark=await page.evaluate(()=>JSON.parse(localStorage.getItem(draftCache.key+':base'))._draftSentBodies);
          assert.deepEqual(mark,[[book.first,true]]);
          await page.reload();await waitEditor(page);
        }else{
          disconnected=false;
          await page.evaluate(()=>reconnect());
          if(!await page.evaluate(()=>backendOnline))await page.evaluate(()=>reconnect());
        }
      }
      if(mode!=='正常'&&mode!=='未提交'){
        assert.equal(writes,1);
        assert.equal((await read(book)).chapters[0].body,mode==='同章'?peer:brief);
        const box=page.locator('[data-merge-dialog]');
        const verify=async()=>{
          assert.equal(await page.evaluate(()=>!!mergePending),true);
          await box.waitFor();
          assert.deepEqual(await page.evaluate(()=>mergePending.conflicts.map(c=>c.path)),['chapters/'+book.first+'/body']);
          assert.deepEqual(await box.locator('textarea[readonly]').evaluateAll(a=>a.map(n=>n.value)),[first,mode==='同章'?peer:brief]);
          assert.ok(await page.evaluate(()=>shouldBlockWorkspaceClose()));
          assert.equal(await box.locator('[data-merge-choice]').inputValue(),'local');
        };
        await verify();
        if(mode==='同章'){await page.reload();await waitEditor(page);await verify()}
        else if(mode==='标记')await box.locator('[data-merge-choice]').selectOption('remote');
        await box.locator('[data-merge]').click();
      }
      await saved(page);
      const expected=[mode==='标记'?brief:first,mode==='同章'||mode==='异章'?other:second];
      assert.deepEqual((await read(book)).chapters.map(c=>c.body),expected);
      assert.deepEqual(await page.evaluate(()=>state.chapters.map(c=>c.body)),expected);
      assert.equal(await page.evaluate(()=>!!localStorage.getItem(draftCache.key+':conflict')),false);
      if(mode!=='正常'&&mode!=='未提交')assert.equal(writes,mode==='标记'?1:2);
      assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),false);
    });
  }

  // 另一窗先写入与本窗送出稿相同的文字。服务已明确拒绝本次写入，不能把对方的稿视作本窗回执。
  for(const [name,mode] of [
    ['P30 同章同稿被书库拒绝，等待中撤销不能无提示覆盖另一窗','撤销'],
    ['P31 已收到拒绝但新稿读取中断，随后撤销重开仍核对同章','断开'],
    ['P32 书库拒绝后未继续改动，两个窗口各写首尾仍能合并','首尾'],
    ['P33 同稿提交遭拒且回复头也未收到，撤销后仍需本人核对','无头'],
  ]){
    await test(name,async({page,book,setHook,pause})=>{
      await saved(page);
      const peer=await openSibling(page,book);
      await saved(peer);
      const before=await read(book),first=before.chapters[0].body,second=before.chapters[1].body;
      const brief=first.slice(0,2),front='新段。',end='尾句。';
      const remote=mode==='首尾'?front+first:brief;
      await peer.locator('#chapterBody').fill(remote);
      await saved(peer);
      assert.equal((await read(book)).chapters[0].body,remote);
      assert.equal(await page.locator('#chapterBody').inputValue(),first);
      let disconnected=false,writes=0;
      const rejected=Promise.withResolvers();
      const gate=pause();
      setHook(async(route,path,req)=>{
        if(path!=='/api/state')return false;
        if(req.method()==='PUT'&&++writes===1){
          if(mode!=='无头')return gate.intercept(route);
          const response=await route.fetch();
          disconnected=true;rejected.resolve(response.status());
          await route.abort('failed');return true;
        }
        if(req.method()==='GET'&&disconnected){await route.abort('failed');return true}
        return false;
      });
      try{
        await page.locator('#chapterBody').fill(mode==='首尾'?first+end:brief);
        if(mode==='无头'){
          await page.waitForFunction(()=>!syncInFlight&&!backendOnline&&!!saveError);
          assert.equal(await rejected.promise,409);
        }else assert.equal((await gate.ready()).status,409);
        if(mode==='断开'){
          disconnected=true;
          gate.release();
          await page.waitForFunction(()=>!syncInFlight&&!backendOnline&&!!saveError);
        }
        if(mode!=='首尾'){
          await page.locator('[data-editor-undo]').first().click();
          assert.equal(await page.locator('#chapterBody').inputValue(),first);
          await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').click();
          assert.equal(await page.locator('#chapterBody').inputValue(),second);
        }
      }finally{gate.release()}
      if(mode==='首尾'){
        await saved(page);
        assert.deepEqual((await read(book)).chapters.map(c=>c.body),[front+first+end,second]);
        assert.equal(writes,2);
        return;
      }
      if(mode==='断开'||mode==='无头'){
        disconnected=false;
        await page.reload();await waitEditor(page);
      }
      await page.waitForFunction(()=>!syncInFlight&&backendOnline);
      assert.equal((await read(book)).chapters[0].body,brief);
      assert.equal(writes,1);
      assert.deepEqual(await page.evaluate(()=>mergePending?.conflicts.map(c=>c.path)),['chapters/'+book.first+'/body']);
      const box=page.locator('[data-merge-dialog]');
      assert.deepEqual(await box.locator('textarea[readonly]').evaluateAll(a=>a.map(n=>n.value)),[first,brief]);
      assert.equal(await box.locator('[data-merge-choice]').inputValue(),'local');
      await box.locator('[data-merge-choice]').selectOption('remote');
      await box.locator('[data-merge]').click();
      await saved(page);
      assert.deepEqual((await read(book)).chapters.map(c=>c.body),[brief,second]);
      assert.equal(writes,1);
    });
  }

  // 本章查找不区分大小写，但是否应写入、计数和撤销取决于实际命中的原文。
  {
    const showReplace=async(page,query,replacement)=>{
      await page.locator('#chapterBody').press('Meta+f');
      await page.locator('#studioFindQuery').fill(query);
      await page.locator('#studioReplaceValue').fill(replacement);
    };
    const observe=page=>page.evaluate(()=>({
      body:document.querySelector('#chapterBody').value,
      chapter:chapter(),changes:mutationSeq,reasons:workspaceCloseReasons(),
      undo:editorUndo.get(authorEditorHistoryKey())||[],redo:editorRedo.get(authorEditorHistoryKey())||[]
    }));
    const reviewed=async(page,book,excerpt)=>{
      await page.locator('#chapterBody').fill(excerpt+
        '守卫弯身查看门上的刻痕。门内的脚步声逐渐远去，他终于下定决心，回头看了一眼墙外的树林，'+
        '转身把信封交给了林岚。她在晨光里拆开封口，背面只写着一个陌生的地名。');
      await saved(page);
      await page.locator('#chapterStatus').selectOption('完成');
      await saved(page);
      await page.locator('[data-action="reviewChapter"]').click();
      await page.locator('[data-base-review]').click();
      await page.locator('.modal h3').filter({hasText:'本章审查'}).waitFor();
      await page.locator('.modal [data-close]').click();
      await saved(page);
      const before=await read(book);
      assert.equal(before.chapters[0].review_status,'passed');
      return before;
    };
    for(const [name,mode,excerpt,find,replace] of [
      ['ET01 中文原词替换一处，不生成修改、不撤销上一次真改稿','one','铜钥匙放在窗边。','铜钥匙','铜钥匙'],
      ['ET02 字面符号全部同词替换不触碰原文、审稿和历史','all','纸背写着 $&[x].* ，信里也有 $&[x].* 。','$&[x].*','$&[x].*'],
      ['ET03 折叠大小写后仍比较真实命中，前方变长的 İ 不干扰判断','one','İpek 记着 MOYU。','moyu','MOYU']
    ]){
      await test(name,async({page,book,setHook})=>{
        const original=await reviewed(page,book,excerpt);
        await showReplace(page,find,replace);
        const before=await observe(page);
        assert.equal(before.chapter.review_status,'passed');
        assert.deepEqual(before.reasons,[]);
        assert.ok(before.undo.length>0);
        const writes=[];
        setHook(async(_route,path,req)=>{
          if(path==='/api/state'&&req.method()==='PUT')writes.push(path);
          return false;
        });
        await page.locator('#chapterBody').evaluate(input=>{
          input.addEventListener('input',()=>{input.dataset.etChanged='1'},{once:true,capture:true});
        });
        await page.locator('[data-replace-'+mode+']').click();
        const hint=await page.locator('#toast').textContent();
        assert.match(hint,/没有变化.*未替换/);
        assert.doesNotMatch(hint,/支持撤销|已全部替换|已替换/);
        assert.equal(await page.locator('#chapterBody').getAttribute('data-et-changed'),null);
        assert.deepEqual(await observe(page),before);
        await saved(page);
        assert.deepEqual(await read(book),original);
        assert.deepEqual(writes,[]);
      });
    }
    for(const [name,mode,source,find,replace,expected,count] of [
      ['ET04 混合大小写全部替换只统计两处真实改变','all','moyu MOYU Moyu moyu','moyu','moyu','moyu moyu moyu moyu',2],
      ['ET05 查找词与替换词相同，实际命中大小写不同仍要替换','one','İpek 和 MOYU，随后是 moyu。','moyu','moyu','İpek 和 moyu，随后是 moyu。',1],
      ['ET06 替换词为空仍能删除两处目标，并支持撤销','all','江岸的江水。','江','','岸的水。',2]
    ]){
      await test(name,async({page,book})=>{
        await page.locator('#chapterBody').fill(source);
        await saved(page);
        await showReplace(page,find,replace);
        await page.locator('[data-replace-'+mode+']').click();
        assert.equal(await page.locator('#toast').textContent(),
          (mode==='all'?'已全部替换 ':'已替换 ')+count+' 处，支持撤销');
        await saved(page);
        assert.equal((await read(book)).chapters[0].body,expected);
        assert.equal(await page.locator('#chapterBody').inputValue(),expected);
        await page.locator('[data-editor-undo]').click();
        await saved(page);
        assert.equal((await read(book)).chapters[0].body,source);
        assert.equal(await page.locator('#chapterBody').inputValue(),source);
      });
    }
    await test('ET07 全书同词扫描在线、离线均拦截，联动改名和书库保持不变',async({page,book,setHook})=>{
      const original=await reviewed(page,book,'石桥旁有一把铜钥匙。');
      await openView(page,'search');
      await page.locator('[data-studio-global-replace]').click();
      const calls=[];
      setHook(async(_route,path,req)=>{
        if(path==='/api/studio/replace-across-book'||(path==='/api/state'&&req.method()==='PUT'))calls.push(path);
        return false;
      });
      await page.locator('#grFind').fill('石桥');
      await page.locator('#grReplace').fill('石桥');
      await page.locator('#grSyncRecord').check();
      await page.locator('[data-gr-preview]').click();
      assert.match(await page.locator('#studioGrResult').textContent(),/与原文不同/);
      assert.ok(await page.locator('[data-gr-apply]').isDisabled());
      // 同一个同步事件内临时模拟断网，恢复连接后仍不得发起写入。
      const offline=await page.evaluate(()=>{
        const before=backendOnline;
        try{
          backendOnline=false;
          document.querySelector('[data-gr-preview]').click();
          return {message:document.querySelector('#studioGrResult').textContent,
            blocked:document.querySelector('[data-gr-apply]').disabled};
        }finally{backendOnline=before}
      });
      assert.match(offline.message,/与原文不同/);
      assert.equal(offline.blocked,true);
      await page.locator('#studioGlobalReplaceModal [data-close]').click();
      await saved(page);
      assert.deepEqual(calls,[]);
      await assert.rejects(api(book.id,'/api/studio/replace-across-book',
        {find:'石桥',replace:'石桥',include_titles:true,preview_only:false}),/400/);
      assert.deepEqual(await read(book),original);
      assert.deepEqual(await page.evaluate(()=>workspaceCloseReasons()),[]);
    });
    await test('ET08 Windows 换行旧稿全部替换成原词，重开保留原换行、版本和审稿',async({page,book,setHook})=>{
      await saved(page);
      const row=await read(book);
      const body='“你拿到了铜钥匙吗？”守卫弯身查看门上的刻痕，门内的脚步声逐渐远去。\r\n'+
        '林岚在晨光里拆开信封，拿出铜钥匙递给守卫。钥匙上刻着一个陌生的地名，和来信上的落款相同。';
      Object.assign(row.chapters[0],{status:'完成',body});
      await api(book.id,'/api/state',row,'PUT');
      await page.reload();await waitEditor(page);await saved(page);
      await page.locator('[data-action="reviewChapter"]').click();
      await page.locator('[data-base-review]').click();
      await page.locator('.modal h3').filter({hasText:'本章审查'}).waitFor();
      await page.locator('.modal [data-close]').click();
      await saved(page);
      const original=await read(book);
      assert.equal(original.chapters[0].body,body);
      assert.equal(original.chapters[0].review_status,'passed');
      await showReplace(page,'铜钥匙','铜钥匙');
      const before=await observe(page);
      assert.equal(before.body,body.replace(/\r\n/g,'\n'));
      assert.equal(before.chapter.body,body);
      let writes=0;
      setHook(async(_route,path,req)=>{
        if(path==='/api/state'&&req.method()==='PUT')writes++;
        return false;
      });
      await page.locator('[data-replace-all]').click();
      await saved(page);
      assert.deepEqual(await observe(page),before);
      assert.deepEqual(await read(book),original);
      assert.equal(writes,0);
      await page.reload();await waitEditor(page);await saved(page);
      assert.equal(await page.evaluate(()=>chapter().body),body);
      assert.equal(await page.evaluate(()=>chapter().review_status),'passed');
      assert.deepEqual(await page.evaluate(()=>workspaceCloseReasons()),[]);
      assert.deepEqual(await read(book),original);
    });
  }

  // 连续修改多栏时由页面在同一轮输入中分发事件，避免慢机器在两次操作中间先触发自动保存。
  // 单独修改标题时仍走浏览器的输入操作。这里只改真实表单，不直接改应用状态。
  const planInputs={chapter_goal:'chapterGoal',pov:'chapterPov',scene_plan:'chapterScenePlan',
    foreshadowing_op:'chapterForeshadowing',recap:'chapterRecap',next_brief:'chapterNextBrief',hook:'chapterHook'};
  const inputs={title:'chapterTitle',body:'chapterBody',status:'chapterStatus',...planInputs};
  const plans=Object.keys(planInputs),allFields=Object.keys(inputs),textFields=allFields.filter(k=>k!=='status');
  const valuesFor=(keys,get)=>Object.fromEntries(keys.map(key=>[key,get(key)]));
  const fieldsOf=chapter=>valuesFor(allFields,key=>chapter[key]??'');
  const editTogether=async(page,values)=>{
    if(Object.keys(values).length===1&&'status' in values)return page.locator('#chapterStatus').selectOption(values.status);
    if(Object.keys(values).length===1&&'title' in values)return page.locator('#chapterTitle').fill(values.title);
    await page.evaluate(({values,inputs})=>{
      for(const [key,value] of Object.entries(values)){
        const field=document.getElementById(inputs[key]);
        const panel=field.closest('details');
        if(panel)panel.open=true;
        field.value=value;
        field.dispatchEvent(new Event(key==='status'?'change':'input',{bubbles:true}));
      }
    },{values,inputs});
  };
  for(const [name,keys,options] of [
    ['P34 仅标题发送后改回，回复丢失仍能核对原题',['title'],{}],
    ['P35 标题与正文同时改回并切章，可分别保留原题与已存正文',['title','body'],{switch:true,remote:['body']}],
    ['P36 七项计划同时改回空值，切章重开仍逐项核对',plans,{switch:true,reload:true}],
    ['P37 已有计划只撤销三栏，另四栏保留送出值，逐栏选择',plans,
      {seedPlans:true,undo:['chapter_goal','scene_plan','next_brief'],remote:['scene_plan']}],
    ['P38 九栏同批改回，成功回复后不弹合并且服务存回原稿',textFields,{switch:true,success:true}],
    ['P39 九栏未送达服务，重开不误报分歧',textFields,{notSent:true,reload:true}],
    ['P40 本窗撤销标题，另窗改同章计划和下一章正文，仅核对标题',['title'],{switch:true,peer:true}],
    ['P41 章节状态改回后断线重开，保留本窗，不能把任意文字填入状态',['status'],{reload:true}],
    ['P42 标题、正文、细纲和状态一起改回，可按章选择书库状态与标题并保留本页正文',allFields,
      {switch:true,remote:['status','title']}],
    ['P43 章节状态保存已确认，等待时改回仍能写回书库',['status'],{success:true}]
  ]){
    await test(name,async({page,book,setHook})=>{
      await saved(page);
      if(options.seedPlans){
        await editTogether(page,valuesFor(plans,key=>'上轮计划 '+key));
        await saved(page);
      }
      const initial=(await read(book)).chapters.map(fieldsOf);
      if(options.seedPlans)for(const key of plans)assert.equal(initial[0][key],'上轮计划 '+key);
      const undo=options.undo||keys,sent=valuesFor(keys,key=>'临时稿 '+key);
      if(keys.includes('status'))sent.status=initial[0].status==='进行中'?'草稿':'进行中';
      const restored=valuesFor(undo,key=>initial[0][key]);
      const local={...initial[0],...sent,...restored};
      const stored=[options.notSent?initial[0]:{...initial[0],...sent},{...initial[1]}];
      const stage=Promise.withResolvers(),release=Promise.withResolvers();
      let disconnected=false,writes=0;
      setHook(async(route,path,req)=>{
        if(path!=='/api/state')return false;
        if(req.method()==='GET'&&disconnected){await route.abort('failed');return true}
        if(req.method()!=='PUT'||++writes!==1)return false;
        try{
          const response=options.notSent?null:await route.fetch();
          if(response)assert.ok(response.ok());
          stage.resolve();
          await release.promise;
          if(options.success)await route.fulfill({response});
          else await route.abort('failed');
        }catch(error){stage.reject(error);throw error}
        return true;
      });
      try{
        await editTogether(page,sent);
        await Promise.race([stage.promise,require('node:events').once(AbortSignal.timeout(12000),'abort')
          .then(()=>{throw Error('未等到章节字段写入')})]);
        assert.deepEqual((await read(book)).chapters.map(fieldsOf),stored);
        await editTogether(page,restored);
        assert.deepEqual(fieldsOf(await page.evaluate(()=>chapter())),local);
        if(options.switch){
          await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').click();
          assert.equal(await page.locator('#chapterTitle').inputValue(),initial[1].title);
        }
        if(options.peer){
          const peer=await read(book);
          peer.chapters[0].chapter_goal=stored[0].chapter_goal='另窗已写入的目标';
          peer.chapters[1].body=stored[1].body='另窗在下一章续写的内容';
          local.chapter_goal=stored[0].chapter_goal;
          await api(book.id,'/api/state',peer,'PUT');
        }
        disconnected=!options.success;
      }finally{release.resolve()}
      if(!options.success){
        await page.waitForFunction(()=>!syncInFlight&&!backendOnline);
        const guard=await page.evaluate(()=>{
          const event=new Event('beforeunload',{cancelable:true});
          window.dispatchEvent(event);
          return {blocked:event.defaultPrevented,first:JSON.parse(localStorage.getItem(draftCache.key)).chapters[0]};
        });
        assert.equal(guard.blocked,true);
        assert.deepEqual(fieldsOf(guard.first),{...initial[0],...sent,...restored});
        disconnected=false;
        if(options.reload){await page.reload();await waitEditor(page)}
        else{
          await page.evaluate(()=>reconnect());
          if(!await page.evaluate(()=>backendOnline))await page.evaluate(()=>reconnect());
        }
      }
      if(!options.success&&!options.notSent){
        assert.equal(writes,1);
        assert.deepEqual((await read(book)).chapters.map(fieldsOf),stored);
        const expected=undo.map(key=>'chapters/'+book.first+'/'+key).sort();
        const paths=await page.evaluate(()=>mergePending?.conflicts.map(item=>item.path)||[]);
        assert.deepEqual([...paths].sort(),expected);
        const box=page.locator('[data-merge-dialog]');
        await box.waitFor();
        assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),true);
        for(const [index,path] of paths.entries()){
          const key=path.split('/').at(-1);
          const row=box.locator('[data-conflict-index="'+index+'"]');
          assert.deepEqual(await row.locator('textarea[readonly]').evaluateAll(els=>els.map(el=>el.value)),
            [initial[0][key],sent[key]]);
          const choice=row.locator('[data-merge-choice]');
          assert.equal(await choice.inputValue(),'local');
          if(key==='status'){
            assert.match(await row.locator('strong').textContent(),/章节状态$/);
            assert.deepEqual(await choice.locator('option').evaluateAll(items=>items.map(item=>item.value)),['local','remote']);
          }
          if(options.remote?.includes(key)){
            await choice.selectOption('remote');
            local[key]=sent[key];
          }
        }
        await box.locator('[data-merge]').click();
      }
      await saved(page);
      const expected=[local,stored[1]];
      assert.deepEqual((await read(book)).chapters.map(fieldsOf),expected);
      assert.deepEqual((await page.evaluate(()=>state.chapters)).map(fieldsOf),expected);
      assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),false);
      if(await page.evaluate(()=>activeChapter)!==book.first)
        await page.locator('#workbenchChapters [data-chapter="'+book.first+'"]').click();
      const visible=await page.evaluate(ids=>Object.fromEntries(Object.entries(ids).map(([key,id])=>
        [key,document.getElementById(id).value])),inputs);
      assert.deepEqual(visible,local);
    });
  }

  // 同字重新输入可能产生可信的 input 事件。旧书中的换行与文本框显示不一定相同。
  {
    const checkedBook=async(page,book,breaks)=>{
      await saved(page);
      const row=await read(book);
      const old=row.chapters.find(c=>c.id===book.first);
      Object.assign(old,{status:'完成',title:'第一章 a渡口',scene_plan:'a启程'+breaks+'寻找渡口',
        body:'　　a铜铃响过二遍，远处停着一艘小船。林岚站在渡口，望着灯火逐渐消失，才想起昨天的约定。'+breaks+
          '　　没有留下姓名的老人递给她旧船票，票上写着钟楼的地址。她沿河走了半个时辰，终于在石桥下面找到了那只生锈的铜铃。'});
      await api(book.id,'/api/state',row,'PUT');
      await page.reload();await waitEditor(page);await saved(page);
      await page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&!authorOutlineMetaPromise&&!pendingHydration);
      assert.equal(await page.evaluate(()=>chapter().body),old.body);
      await page.locator('[data-action="reviewChapter"]').click();
      await page.locator('[data-base-review]').click();
      await page.locator('.modal h3').filter({hasText:'本章审查'}).waitFor();
      assert.match(await page.locator('.modal').innerText(),/满足基础归档条件/);
      await page.locator('.modal [data-close]').click();
      await saved(page);
      const checked=await read(book),first=checked.chapters.find(c=>c.id===book.first);
      assert.equal(first.review_status,'passed');
      assert.equal(first.body,old.body);
      assert.equal(first.scene_plan,old.scene_plan);
      assert.equal(await page.evaluate(()=>chapter().review_status),'passed');
      return {checked,first};
    };
    for(const [label,action,breaks] of [
      ['P44 正文选中同字重新键入，不弹未存提醒且已通过的审稿不变','同字','\n'],
      ['P45 Windows 换行旧稿键入同字，重开保留原始换行和审稿','同字','\r\n'],
      ['P46 旧式单回车稿键入同字，不改整章换行','同字','\r'],
      ['P47 章节标题键入同字无需另存','章名','\r\n'],
      ['P48 场景计划键入同字保留双字符换行和审稿','计划','\r\n'],
      ['P49 已排版的稿件重复点排版，书库原换行不变','排版','\r\n'],
      ['P50 拼音替换选区后取消，不留下版本和过期标记','取消','\r\n'],
      ['P51 选字确认与原文相同，不更改正文换行或审稿','确认','\r\n'],
      ['P52 真的改了正文仍须重新审稿，保存后撤销还原原稿','修改','\r\n']
    ]){
      await test(label,async({page,book,setHook})=>{
        const {checked,first}=await checkedBook(page,book,breaks);
        const id=action==='章名'?'chapterTitle':action==='计划'?'chapterScenePlan':'chapterBody';
        if(action==='计划')await page.locator('.chapter-plan summary').click();
        const field=page.locator('#'+id),writes=[];
        const initial=await field.inputValue(),at=initial.indexOf('a');
        assert.notEqual(at,-1);
        const history=()=>page.evaluate(()=>JSON.stringify(editorUndo.get(authorEditorHistoryKey())||[]));
        const prior=await history();
        setHook((route,path,req)=>{
          if(path==='/api/state'&&req.method()==='PUT')writes.push(req.postDataJSON());
          return false;
        });
        await field.focus();
        await field.evaluate((el,pos)=>{
          el.setSelectionRange(pos,pos+1);
          window.editorSameTextEvents=[];
          el.addEventListener('input',event=>window.editorSameTextEvents.push({
            trusted:event.isTrusted,review:chapter().review_status,dirty:isDirty(),closing:workspaceCloseReasons()
          }));
        },at);
        if(action==='排版'){
          const typeset=page.locator('[data-studio-typeset]');
          await typeset.click();await typeset.click();
        }else if(action==='取消'||action==='确认'){
          const engine=page.context().browser().browserType().name();
          if(engine==='chromium'){
            const session=await page.context().newCDPSession(page);
            try{
              await session.send('Input.imeSetComposition',{text:'an',selectionStart:2,selectionEnd:2});
              if(action==='取消')await session.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
              else await session.send('Input.insertText',{text:'a'});
            }finally{await session.detach()}
          }else{
            await field.dispatchEvent('compositionstart',{data:''});
            await page.keyboard.type('an');
            await field.evaluate((el,{at,cancel})=>{
              const data=cancel?'':'a';
              el.setRangeText(data,at,at+2,'end');
              el.dispatchEvent(new InputEvent('input',{data,inputType:'insertCompositionText',isComposing:true,bubbles:true}));
              el.dispatchEvent(new CompositionEvent('compositionend',{data,bubbles:true}));
            },{at,cancel:action==='取消'});
          }
          await page.waitForFunction(()=>!composingEditorBinding());
        }else await page.keyboard.press(action==='修改'?'b':'a');
        await saved(page);
        const result=await read(book),after=result.chapters.find(c=>c.id===book.first);
        const events=await page.evaluate(()=>window.editorSameTextEvents);
        const undo=await history();
        if(action==='修改'){
          assert.notEqual(after.revision_id,first.revision_id);
          assert.equal(after.review_status,'unreviewed');
          assert.equal(after.body,initial.replace('a','b'));
          await page.locator('[data-editor-undo]').click();
          await saved(page);
          const restored=(await read(book)).chapters.find(c=>c.id===book.first);
          assert.equal(restored.body,first.body);
          assert.equal(restored.review_status,'unreviewed');
          return;
        }
        assert.equal(await field.inputValue(),initial);
        assert.deepEqual(events.filter(r=>r.dirty||r.closing.length||r.review!=='passed'),[]);
        assert.equal(writes.length,0);
        assert.equal(undo,prior);
        assert.equal(result.version,checked.version);
        assert.equal(after.body,first.body);
        assert.equal(after.scene_plan,first.scene_plan);
        assert.equal(after.revision_id,first.revision_id);
        assert.equal(after.review_status,'passed');
        assert.deepEqual(after.review,first.review);
        assert.equal(after.reviewed_at,first.reviewed_at);
        assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),false);
        await page.reload();await waitEditor(page);await saved(page);
        assert.equal(await page.evaluate(()=>chapter().body),first.body);
        assert.equal(await page.evaluate(()=>chapter().review_status),'passed');
      });
    }
  }

  await test('P53 两窗正文冲突只在对话框内接收按键，暂缓后保留输入和选区',async({page,book,setHook})=>{
    const peer=await openSibling(page,book),field=page.locator('#chapterBody');
    const local='甲窗先写下桥上的冷雨。',remote='乙窗独立写下码头的雾。',manual='雨落上桥面，雾从码头升起。';
    const dialog=page.locator('[data-merge-dialog]'),choice=dialog.locator('[data-merge-choice]');
    const edited=dialog.locator('[data-merge-text]'),apply=dialog.locator('[data-merge]'),later=dialog.locator('[data-close]');
    const selected=el=>el.evaluate(node=>document.activeElement===node);
    const writes=[],release=Promise.withResolvers();
    await saved(page);await saved(peer);
    const start=await read(book);
    setHook(async(route,path,req)=>{
      if(path==='/api/state'&&req.method()==='PUT'){
        writes.push(req.postDataJSON().chapters.find(c=>c.id===book.first).body);
        if(writes.length===1)await release.promise;
      }
      return false;
    });
    const cursor=()=>field.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]);
    try{
      await page.bringToFront();
      const sent=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/state'&&r.method()==='PUT');
      await field.fill(local);await sent;
      await peer.locator('#chapterBody').fill(remote);await saved(peer);
      await page.bringToFront();await field.focus();
      await field.evaluate(el=>el.setSelectionRange(2,5));
      assert.deepEqual(await cursor(),[true,2,5]);
    }finally{release.resolve()}
    await dialog.waitFor();
    assert.equal(await selected(dialog.locator('h3')),true);
    await page.keyboard.insertText('不应进入正文');
    await page.keyboard.press('Enter');await page.keyboard.press('Enter');
    assert.equal(await field.inputValue(),local);
    assert.equal(await page.evaluate(()=>chapter().body),local);
    assert.deepEqual(writes,[local]);
    await page.keyboard.press('Shift+Tab');assert.ok(await selected(apply));
    await page.keyboard.press('Tab');assert.ok(await selected(dialog.locator('textarea[readonly]').first()));
    await page.keyboard.press('Tab');await page.keyboard.press('Tab');assert.ok(await selected(choice));
    await page.keyboard.press('Tab');assert.ok(await selected(dialog.locator('[data-backup]')));
    await page.keyboard.press('Shift+Tab');assert.ok(await selected(choice));
    await choice.selectOption('manual');await choice.focus();
    await page.keyboard.press('Tab');assert.ok(await selected(edited));
    await edited.fill(manual);
    // 模拟仍然由选字过程处理的按键，不依赖系统输入法。
    await edited.dispatchEvent('compositionstart',{data:''});
    await edited.dispatchEvent('keydown',{key:'Escape',isComposing:true});
    await edited.dispatchEvent('keydown',{key:'Enter',isComposing:true});
    assert.ok(await selected(edited));
    await edited.dispatchEvent('compositionend',{data:''});
    await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
    assert.deepEqual(await cursor(),[true,2,5]);assert.equal(await field.inputValue(),local);
    assert.equal((await read(book)).chapters[0].body,remote);
    await page.locator('#saveState').click();await dialog.waitFor();
    assert.equal(await choice.inputValue(),'manual');assert.equal(await edited.inputValue(),manual);
    await later.click();await dialog.waitFor({state:'detached'});
    assert.deepEqual(writes,[local]);assert.equal(await field.inputValue(),local);
    await page.locator('#saveState').click();await dialog.waitFor();
    assert.equal(await edited.inputValue(),manual);
    await apply.focus();await page.keyboard.press('Enter');await dialog.waitFor({state:'detached'});await saved(page);
    const end=await read(book);
    assert.deepEqual(writes,[local,manual]);assert.equal(end.chapters[0].body,manual);
    assert.equal(end.version,start.version+2);assert.deepEqual(end.chapters[1],start.chapters[1]);
    // 冲突框开启期间模拟到达较晚的正文事件，未变的对照不能替作者决定丢弃手动稿。
    await peer.reload();await waitEditor(peer);await saved(peer);
    const latest='乙窗再改了渡口的雾。',continued='甲窗接着写河面。',received=continued+'后来的一句。';
    await peer.locator('#chapterBody').fill(latest);await saved(peer);
    await page.bringToFront();await field.fill(continued);await dialog.waitFor();
    await choice.selectOption('manual');await edited.fill(manual);
    await field.evaluate((el,text)=>{
      el.value=text;el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));
    },received);
    const abandon=dialog.getByRole('button',{name:'放弃整理稿并暂缓'});
    assert.ok(await abandon.isHidden());
    await page.keyboard.press('Escape');await abandon.waitFor();
    assert.match(await dialog.locator('[data-merge-notice]').innerText(),/请先复制/);
    await page.keyboard.press('Escape');await page.keyboard.press('Enter');
    await dialog.getByRole('button',{name:'继续整理'}).click();
    assert.ok(await selected(edited));assert.equal(await edited.inputValue(),manual);
    assert.equal((await read(book)).chapters[0].body,latest);
    await abandon.click();await dialog.waitFor({state:'detached'});
    assert.equal(await field.inputValue(),received);
    await page.locator('#saveState').click();await dialog.waitFor();
    assert.equal(await choice.inputValue(),'local');assert.equal(await edited.inputValue(),received);
    assert.deepEqual(writes,[local,manual,continued]);
    assert.equal((await read(book)).chapters[0].body,latest);
  });
});
