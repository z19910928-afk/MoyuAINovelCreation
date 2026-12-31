'use strict';

const assert=require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({api,test,prepareTwin,chatReady,latch,untilReady,seed,switchBook,waitEditor,addBranch,branchOpen})=>{
  const plan=async page=>{
    await chatReady(page);
    assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
    await page.waitForSelector('[data-blueprint-field]');
  };
  const stage=(page,text)=>page.evaluate(value=>{
    authorSetBlueprintField('premise',value);
    authorStageBlueprint();
  },text);
  const save=page=>page.evaluate(()=>authorSaveBlueprint());
  const remote=async book=>(await api(book.id,'/api/blueprint')).blueprint.premise;
  const conflict=async(page,book)=>{
    const peer=await prepareTwin(page,book);
    await plan(page);
    await stage(page,'本机未合并规划');
    await stage(peer,'另一处规划');
    assert.ok(await save(peer));
    assert.equal(await save(page),false);
    assert.ok(await page.evaluate(()=>!!authorBlueprintConflict));
  };
  const history=async({page,book,setHook},proposed=false,view='world',metadata=null)=>{
    const session={id:'test_session',title:'最近建议',project_id:book.id,branch_id:book.branch,created_at:Date.now(),updated_at:Date.now()};
    const action={id:'test_action',kind:'open',view,label:'打开世界设定',chapter_id:book.second,status:proposed?'proposed':'confirmed',result:{view}};
    const message={id:'test_message',role:'assistant',content:'查看世界设定',actions:[action],created_at:Date.now()};
    const sent=latch(),release=latch();
    setHook(async(route,path,req)=>{
      const reply=async json=>{await route.fulfill({json});return true};
      if(path==='/api/agent-chat/sessions'&&req.method()==='GET')return reply({sessions:[session]});
      if(path==='/api/agent-chat/sessions/test_session')return reply({session,messages:[message]});
      if(metadata&&path==='/api/studio/partner/proposals'){
        return metadata.intercept(route,{status:200,json:{ok:true,proposals:[],transactions:[],turn_meta:{test_message:{model:'本次模型'}}}});
      }
      if(path==='/api/agent-chat/actions/test_action/confirm'){
        sent.signal();
        await untilReady(release);
        return reply({action:{...action,status:'confirmed'}});
      }
      return false;
    });
    await page.locator('[data-chat-history]').click();
    await page.locator('[data-chat-session="test_session"]').click();
    await page.locator(proposed?'[data-chat-confirm]':'[data-chat-open-result]').waitFor();
    return {sent,release};
  };
  await test('S01 助手历史结果遇到规划冲突不能悄悄切页或切章',async ctx=>{
    const {page,book}=ctx;
    await conflict(page,book);
    await history(ctx);
    await page.locator('[data-chat-open-result]').click();
    await page.waitForFunction(()=>view!=='blueprint'||document.querySelector('[data-blueprint-choice]'));
    assert.deepEqual(await page.evaluate(()=>[view,activeChapter,!!authorBlueprintConflict,authorReadBlueprintDraft()?.blueprint.premise]),
      ['blueprint',book.first,true,'本机未合并规划']);
    assert.equal(await remote(book),'另一处规划');
  });
  await test('S02 助手设置只在规划能暂存时允许离开',async({page,book})=>{
    await conflict(page,book);
    await page.evaluate(()=>{
      const write=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,...args){
        if(key===authorBlueprintDraftKey())throw new Error('本机存储满');
        return write.call(this,key,...args);
      };
    });
    await stage(page,'本机存储满时又改了一行');
    await page.locator('[data-chat-more]').click();
    await page.locator('[data-chat-settings]').click();
    assert.deepEqual(await page.evaluate(()=>[view,authorBlueprint.premise,!!authorBlueprintConflict]),
      ['blueprint','本机存储满时又改了一行',true]);
    assert.equal(await remote(book),'另一处规划');
  });
  await test('S03 助手连接模型前保存当前规划',async({page,book})=>{
    await plan(page);
    await stage(page,'切页时已保存');
    await page.locator('[data-chat-configure]').click();
    await page.waitForFunction(()=>view==='settings');
    assert.equal(await remote(book),'切页时已保存');
  });
  await test('S04 助手确认结果迟到时不带回旧页面和旧章节',async ctx=>{
    const {page,book}=ctx;
    await chatReady(page);
    const metadata=ctx.pause();
    const {sent,release}=await history(ctx,true,'world',metadata);
    // 作者按下确认后，恰好收到这轮对话的模型信息。先让浏览器处理完回执再松开。
    await metadata.ready();
    await page.locator('[data-chat-confirm]').hover();
    await page.mouse.down();
    const ready=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/studio/partner/proposals');
    metadata.release();
    await (await ready).finished();
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    await page.mouse.up();
    try{
      await untilReady(sent);
      await page.locator('.partner-msg-meta-hover').filter({hasText:'本次模型'}).waitFor({state:'attached'});
      assert.ok(await page.evaluate(()=>authorNavigateTo('dashboard')));
    }finally{release.signal()}
    await page.locator('[data-chat-open-result]:enabled').waitFor({state:'attached'});
    assert.deepEqual(await page.evaluate(()=>[view,activeChapter]),['dashboard',book.first]);
  });
  await test('S05 无冲突时助手历史结果能正常定位章节和页面',async ctx=>{
    const {page,book}=ctx;
    await plan(page);
    await stage(page,'查看设定前保存');
    await history(ctx);
    await page.locator('[data-chat-open-result]').click();
    await page.waitForFunction(()=>view==='world');
    assert.equal(await page.evaluate(()=>activeChapter),book.second);
    assert.equal(await remote(book),'查看设定前保存');
  });

  await test('S06 冲突稿可暂存时允许先配置模型，返回仍需核对规划',async({page,book})=>{
    await conflict(page,book);
    await page.locator('[data-chat-configure]').click();
    await page.waitForFunction(()=>view==='settings');
    await plan(page);
    assert.deepEqual(await page.evaluate(()=>[!!authorBlueprintConflict,authorReadBlueprintDraft()?.blueprint.premise]),
      [true,'本机未合并规划']);
    assert.equal(await remote(book),'另一处规划');
  });
  await test('S07 助手打开章正文必须离开旧的卷纲详情',async ctx=>{
    const {page,book}=ctx;
    await chatReady(page);
    await page.evaluate(()=>authorOpenCenterTarget({kind:'volume',id:'vol_book'}));
    assert.equal(await page.evaluate(()=>authorCenterTarget?.kind),'volume');
    await history(ctx,false,'editor');
    await page.locator('[data-chat-open-result]').click();
    await page.waitForFunction(id=>activeChapter===id,book.second);
    assert.deepEqual(await page.evaluate(()=>[view,authorCenterTarget,!!document.querySelector('#chapterBody')]),['editor',null,true]);
  });
  await test('S08 旧作品迟到的助手确认不能把新作品带离当前章',async ctx=>{
    const {page}=ctx;
    const other=await seed('另一册样书');
    await chatReady(page);
    const {sent,release}=await history(ctx,true);
    const response=page.waitForResponse(r=>r.url().endsWith('/actions/test_action/confirm'));
    await page.locator('[data-chat-confirm]').click();
    try{await untilReady(sent);await switchBook(page,other)}finally{release.signal()}
    await response;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.deepEqual(await page.evaluate(()=>[requestedProject,state.project.id,view,activeChapter]),[other.id,other.id,'editor',other.first]);
  });
  const prefs='/api/studio/partner/prefs';
  const readPrefs=async book=>(await api(book.id,prefs)).prefs;
  const mode=(page,key)=>page.locator('[data-partner-exec-mode="'+key+'"]');
  const selected=page=>page.locator('[data-partner-exec-mode][aria-pressed=true]:enabled').getAttribute('data-partner-exec-mode');
  const openFromShelf=async(page,book)=>{
    await page.locator('#topBackHubBtn').click();
    await page.locator('[data-project-open="'+book.id+'"]').click();
    await waitEditor(page);
    assert.equal(await page.evaluate(()=>requestedProject),book.id);
  };
  const receipt=(page,book)=>page.waitForResponse(r=>new URL(r.url()).pathname===prefs&&
    r.request().method()==='POST'&&r.request().headers()['x-moyu-project']===book.id);
  const write=async(page,book,act,status=200)=>{
    const [response]=await Promise.all([receipt(page,book),act()]);
    assert.equal(response.status(),status);
    await page.locator('[data-partner-exec-mode]:enabled').first().waitFor();
    return response.request().postDataJSON();
  };
  for(const lateRequest of [false,true]){
    await test(lateRequest?'S10 甲乙往返后甲书已改问，最早的执行请求不能重新开启自动写入':
      'S09 甲书已保存执行但回执迟到，乙书保持问',async({page,book,pause,setHook})=>{
      const other=await seed('助手设置乙');
      const gate=pause(),sent=latch(),resume=latch();
      let taken=false;
      setHook(async(route,path,req)=>{
        if(taken||path!==prefs||req.method()!=='POST'||req.headers()['x-moyu-project']!==book.id)return false;
        taken=true;
        if(!lateRequest)return gate.intercept(route);
        sent.signal(req.postDataJSON().execution_mode);
        await resume.promise;
        return false;
      });
      try{
        assert.equal(await selected(page),'propose');
        await mode(page,'agent').click();
        if(lateRequest)assert.equal(await untilReady(sent),'agent');
        else assert.equal((await gate.ready()).data.prefs.execution_mode,'agent');
        assert.ok(await mode(page,'agent').isDisabled());
        await openFromShelf(page,other);
        await write(page,other,()=>mode(page,'consult').click());
        if(lateRequest){
          await openFromShelf(page,book);
          assert.equal(await selected(page),'propose');
          await write(page,book,()=>mode(page,'consult').click());
          assert.equal((await readPrefs(book)).execution_mode,'consult');
        }
        const pending=receipt(page,book);
        gate.release();resume.signal();
        const response=await pending;
        await response.finished();
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
        assert.equal(await selected(page),'consult');
        assert.equal((await readPrefs(other)).execution_mode,'consult');
        assert.equal((await readPrefs(book)).execution_mode,lateRequest?'consult':'agent');
        assert.equal(response.status(),lateRequest?409:200);
        await page.reload();await waitEditor(page);
        assert.equal(await selected(page),'consult');
      }finally{gate.release();resume.signal()}
    });
  }
  await test('S11 等待首次读取或保存时保持只读，模型、思考与模式连续修改各自拿到新版本',async({page,pause,setHook})=>{
    const book=await seed('新助手设置');
    const saved=pause(),model='mock-prefs';
    const initial=pause();
    setHook((route,path,req)=>path===prefs&&req.headers()['x-moyu-project']===book.id&&initial.intercept(route));
    const checkLocked=async()=>{
      assert.equal(await mode(page,'consult').getAttribute('aria-pressed'),'true');
      for(const query of ['#agentChatModelSelect','#agentChatThinkingToggle','#agentChatSend','[data-partner-exec-mode="agent"]'])
        assert.ok(await page.locator(query).isDisabled());
    };
    await openFromShelf(page,book);
    assert.equal((await initial.ready()).data.prefs.execution_mode,'propose');
    await checkLocked();
    initial.release();
    assert.equal(await selected(page),'propose');
    setHook(async(route,path,req)=>{
      if(path!==prefs||req.headers()['x-moyu-project']!==book.id)return false;
      if(req.method()==='POST')return saved.intercept(route);
      // 只补下拉菜单的合成模型选项，偏好读写均经本机服务。
      const response=await route.fetch();
      const data=await response.json();
      await route.fulfill({response,json:{...data,models:[{id:model,label:'合成模型',model:'列表首项模型'}]}});
      return true;
    });
    await page.evaluate(()=>MoyuAgentChat.refresh());
    const picker=page.locator('#agentChatModelSelect');
    assert.equal(await picker.inputValue(),'');
    assert.equal(await picker.locator('option:checked').textContent(),'自动或离线');
    assert.equal(await picker.locator('option').nth(1).textContent(),'合成模型');
    const hint=await picker.getAttribute('title');
    assert.match(hint,/未指定模型.*写作总管.*编辑分工.*自动选择.*离线/);
    assert.equal(await picker.getAttribute('aria-description'),hint);
    const pending=receipt(page,book);
    await page.locator('#agentChatModelSelect').selectOption(model);
    assert.equal((await saved.ready()).data.prefs.model_connection_id,model);
    await checkLocked();
    saved.release();
    assert.equal((await pending).request().postDataJSON().expected_updated_at,'');
    const chosen=await readPrefs(book);
    assert.equal(chosen.model_connection_id,model);
    const thinking=await write(page,book,()=>page.locator('#agentChatThinkingToggle').click());
    assert.equal(thinking.expected_updated_at,chosen.updated_at);
    const changed=await readPrefs(book);
    assert.equal(changed.thinking_enabled,false);
    assert.notEqual(changed.updated_at,chosen.updated_at);
    const ask=await write(page,book,()=>mode(page,'consult').click());
    assert.equal(ask.expected_updated_at,changed.updated_at);
    const final=await readPrefs(book);
    assert.equal(final.execution_mode,'consult');
    assert.equal(final.thinking_enabled,false);
    assert.equal(final.model_connection_id,model);
    assert.equal(await picker.getAttribute('title'),'快捷切换 AI 助手模型');
    assert.equal(await picker.getAttribute('aria-description'),'快捷切换 AI 助手模型');
    assert.notEqual(final.updated_at,changed.updated_at);
  });
  await test('S12 旧客户端先改设置，当前页拒绝冲突并可再选；重发已保存的请求不重复改版本',async({page,book})=>{
    assert.equal(await selected(page),'propose');
    const saved=(await api(book.id,prefs,{execution_mode:'agent'})).prefs;
    await write(page,book,()=>page.locator('#agentChatThinkingToggle').click(),409);
    await page.locator('#toast').filter({hasText:'未覆盖较新的设置'}).waitFor();
    assert.equal(await selected(page),'consult');
    assert.deepEqual(await readPrefs(book),saved);
    const retry=await write(page,book,()=>mode(page,'consult').click());
    assert.equal(retry.expected_updated_at,saved.updated_at);
    const updated=await readPrefs(book);
    assert.equal(updated.execution_mode,'consult');
    assert.deepEqual((await api(book.id,prefs,retry)).prefs,updated);
    assert.deepEqual(await readPrefs(book),updated);
  });

  // 在真实输入框选择 @ 资料，既查可见标签，也查下一次预览实际带上的原文。
  const mention=async(page,query)=>{
    await chatReady(page);
    await page.locator('#agentChatInput').fill('@'+query);
    await page.locator('.studio-mention-popover:visible [data-mention-idx]').filter({hasText:query}).first().click();
    await page.locator('#agentChatMentions [data-mention-key]').filter({hasText:query}).waitFor();
  };
  const checkMention=async(page,title='',body='')=>{
    await chatReady(page);
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/studio/partner/context-preview'&&r.request().method()==='POST'),
      page.locator('[data-chat-ctx-chip]').click()
    ]);
    assert.equal(response.status(),200);
    await page.keyboard.press('Escape');
    const refs=response.request().postDataJSON().mention_refs;
    const expected=title?[title]:[];
    assert.deepEqual(refs.map(x=>x.name),expected,'预览不能混入其他会话的资料，也不能漏掉本草稿的引用');
    if(title)assert.ok(refs[0].snippet.includes(body),'同名章节必须来自当前作品');
    assert.deepEqual(await page.locator('#agentChatMentions [data-mention-key] span').allTextContents(),expected);
    assert.equal((await page.locator('#agentChatInput').inputValue()).trim(),title?'@'+title:'');
  };
  const mentionHistory=async(page,book)=>{
    const {session}=await api(book.id,'/api/agent-chat/sessions',{request_id:'mention_'+require('node:crypto').randomUUID()});
    const title='秋雨与石桥';
    await api(book.id,'/api/studio/partner/sessions/'+session.id+'/rename',{title});
    return async()=>{
      await page.locator('[data-chat-history]').click();
      await page.locator('[data-chat-session="'+session.id+'"]').click();
      await page.waitForFunction(t=>document.querySelector('#agentChatTitle')?.textContent===t,title);
    };
  };
  await test('S13 新对话的提及不带入另一条历史，切回来能继续使用',async({page,book})=>{
    await mention(page,'石桥');
    const enter=await mentionHistory(page,book);
    await enter();
    await checkMention(page);
    await page.locator('[data-chat-new]').click();
    await checkMention(page,'第一章 石桥','的原稿。');
  });
  await test('S14 历史对话的提及不带入新对话，两份不同的草稿分别读回',async({page,book})=>{
    await chatReady(page);
    const enter=await mentionHistory(page,book);
    await enter();
    await mention(page,'秋雨');
    await page.locator('[data-chat-new]').click();
    await checkMention(page);
    await mention(page,'石桥');
    await enter();
    await checkMention(page,'第二章 秋雨','另一章。');
    await page.locator('[data-chat-new]').click();
    await checkMention(page,'第一章 石桥','的原稿。');
  });
  await test('S15 两本书提及同名章节，来回切换仍只带本书原文',async({page,book})=>{
    const other=await seed('另一本书');
    await mention(page,'石桥');
    await switchBook(page,other);
    await checkMention(page);
    await mention(page,'石桥');
    await switchBook(page,book);
    await checkMention(page,'第一章 石桥','样书');
    await switchBook(page,other);
    await checkMention(page,'第一章 石桥','另一本书');
  });
  await test('S16 主线和分支分别恢复对应的提及，预览不串用',async({page,book})=>{
    await mention(page,'秋雨');
    const branch=addBranch(book,'S16');
    await branchOpen(page,book.id,branch);
    await checkMention(page);
    await mention(page,'分支作品首章');
    await branchOpen(page,book.id,book.branch);
    await checkMention(page,'第二章 秋雨','另一章。');
    await branchOpen(page,book.id,branch);
    await checkMention(page,'分支作品首章','分支的初稿');
  });
  await test('S17 刷新后提及和草稿一同恢复，移除资料再刷新不会复活',async({page})=>{
    await mention(page,'石桥');
    await page.reload();
    await waitEditor(page);
    await checkMention(page,'第一章 石桥','的原稿。');
    await page.locator('#agentChatMentions [data-remove-mention]').click();
    await page.reload();
    await waitEditor(page);
    await chatReady(page);
    assert.equal(await page.locator('#agentChatMentions [data-mention-key]').count(),0);
    assert.equal((await page.locator('#agentChatInput').inputValue()).trim(),'@第一章 石桥');
  });
});
