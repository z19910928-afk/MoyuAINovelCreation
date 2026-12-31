'use strict';

const assert=require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({test,seed,api,switchBook,chatReady})=>{
  const list='/api/agent-chat/sessions';
  const panel=page=>page.locator('.agent-chat-history');
  const open=page=>page.locator('[data-chat-history]').click();
  const row=(page,session)=>page.locator('[data-chat-session="'+session.id+'"]');
  const create=async(book,title)=>{
    const result=await api(book.id,list,{request_id:'history_'+require('node:crypto').randomUUID()});
    const renamed=await api(book.id,'/api/studio/partner/sessions/'+result.session.id+'/rename',{title});
    assert.equal(renamed.session.title,title);
    return renamed.session;
  };
  const titleIs=(page,title)=>page.waitForFunction(text=>document.querySelector('#agentChatTitle')?.textContent===text,title);
  // 让浏览器读完本次响应再检查界面，避免把网络传输结束误当作界面已经采用。
  async function release(page,gate,path=list){
    const ready=page.waitForResponse(r=>new URL(r.url()).pathname===path);
    gate.release();
    await (await ready).finished();
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  }
  async function enter(ctx){
    const {page,pause,setHook}=ctx;
    await chatReady(page);
    const book=await seed('历史切换');
    const first=await create(book,'早先讨论');
    const initial=pause(),opened=pause(),pending=[initial,opened];
    setHook(async(route,path,request)=>{
      if(path===list&&request.method()==='GET'&&request.headers()['x-moyu-project']===book.id&&pending.length){
        return pending.shift().intercept(route);
      }
      return false;
    });
    await switchBook(page,book);
    assert.deepEqual((await initial.ready()).data.sessions.map(s=>s.id),[first.id]);
    const latest=await create(book,'最新讨论与建议');
    await open(page);
    assert.deepEqual((await opened.ready()).data.sessions.map(s=>s.id),[latest.id,first.id]);
    return {book,first,latest,initial,opened};
  }

  for(const order of ['先收到切书结果','先收到打开历史结果']){
    await test('W 切书时打开历史，'+order+'，自动恢复不收起列表且以新名单为准',async ctx=>{
      const {page}=ctx;
      const {first,latest,initial,opened}=await enter(ctx);
      for(const gate of order==='先收到切书结果'?[initial,opened]:[opened,initial])await release(page,gate);
      assert.ok(await panel(page).isVisible(),'自动恢复不应收起历史');
      assert.equal(await row(page,latest).count(),1,'新会话不应被旧名单覆盖');
      await titleIs(page,latest.title);
      assert.equal(await row(page,latest).getAttribute('aria-current'),'true');
      await row(page,first).click();
      await titleIs(page,first.title);
      assert.ok(await panel(page).isHidden(),'主动选择后应收起历史');
    });
  }
  await test('W 主动关闭历史后，加载完成不重开面板',async ctx=>{
    const {page}=ctx;
    const {initial,opened,latest}=await enter(ctx);
    await page.locator('[data-chat-history-close]').click();
    await release(page,opened);
    await release(page,initial);
    assert.ok(await panel(page).isHidden());
    await titleIs(page,latest.title);
  });
  await test('W 手动选择对话后，较晚到达的自动恢复详情不能换回原会话',async ctx=>{
    const {page,setHook,pause}=ctx;
    const {initial,opened,first,latest}=await enter(ctx);
    const detail=pause(),url=list+'/'+latest.id;
    setHook((route,path)=>path===url&&detail.intercept(route));
    await release(page,opened);
    await release(page,initial);
    await detail.ready();
    await row(page,first).click();
    await titleIs(page,first.title);
    await page.locator('#agentChatInput').fill('这一条只属于先前对话');
    await release(page,detail,url);
    assert.ok(await panel(page).isHidden());
    assert.equal(await page.locator('#agentChatTitle').textContent(),first.title);
    assert.equal(await page.locator('#agentChatInput').inputValue(),'这一条只属于先前对话');
  });
  await test('W 切回原书后，别的书晚来的两次名单不能覆盖当前历史',async ctx=>{
    const {page,book}=ctx;
    const current=await create(book,'当前作品');
    const {initial,opened,latest}=await enter(ctx);
    await switchBook(page,book);
    await titleIs(page,current.title);
    await open(page);
    await row(page,current).waitFor();
    await release(page,opened);
    await release(page,initial);
    assert.ok(await row(page,current).isVisible());
    assert.equal(await row(page,latest).count(),0);
    assert.equal(await page.locator('#agentChatTitle').textContent(),current.title);
  });
  for(const action of ['改名','删除','按住再松开']){
    await test('W 等待名单刷新时'+action+'，旧名单不能替换已经操作的条目',async({page,pause,setHook})=>{
      const book=await seed('已保存列表');
      const first=await create(book,'第一组讨论');
      const latest=await create(book,'第二组讨论');
      await switchBook(page,book);
      await titleIs(page,latest.title);
      const stale=pause();
      setHook((route,path)=>path===list&&stale.intercept(route));
      await open(page);
      await stale.ready();
      if(action==='按住再松开'){
        const target=row(page,first);
        await target.hover();
        await page.mouse.down();
        await release(page,stale);
        await page.mouse.up();
        assert.ok(await panel(page).isHidden(),'点击中的条目被重复名单替换');
        await titleIs(page,first.title);
        // 别处又建了一场讨论。原坐标会变成另一条，必须按原会话切换且只切一次。
        const added=await create(book,'后来加入的讨论');
        const changed=pause(),requests=[];
        setHook((route,path)=>{
          if(path.startsWith(list+'/'))requests.push(path);
          return path===list&&changed.intercept(route);
        });
        await open(page);
        assert.equal((await changed.ready()).data.sessions[0].id,added.id);
        await row(page,latest).hover();
        await page.mouse.down();
        await release(page,changed);
        await page.mouse.up();
        assert.ok(await panel(page).isHidden(),'名单顺序变化后丢失会话选择');
        await titleIs(page,latest.title);
        assert.deepEqual(requests,[list+'/'+latest.id]);
        return;
      }
      const rename=action==='改名';
      const updated='改名后的讨论';
      page.once('dialog',dialog=>dialog.accept(rename?updated:undefined));
      await page.locator('['+(rename?'data-chat-rename':'data-chat-delete-sess')+'="'+first.id+'"]').click();
      if(rename)await row(page,first).getByText(updated).waitFor();
      else await row(page,first).waitFor({state:'detached'});
      await release(page,stale);
      if(rename)assert.ok(await row(page,first).getByText(updated).isVisible(),'改名结果被过期名单替换');
      else assert.equal(await row(page,first).count(),0,'已删除项重新出现在历史中');
      const real=(await api(book.id,list)).sessions.find(row=>row.id===first.id);
      assert.equal(real?.title,rename?updated:undefined);
      if(rename)return;
      // 在按住删除到松手之间插入同名会话。只核对请求目标，拦下这次删除。
      await page.locator('[data-chat-history-close]').click();
      const added=await create(book,latest.title);
      const changed=pause(),deletes=[];
      setHook(async(route,path,req)=>{
        if(req.method()==='DELETE'){
          deletes.push(path);
          await route.fulfill({status:409,json:{error:'保留样本'}});
          return true;
        }
        return path===list&&changed.intercept(route);
      });
      await open(page);
      const rows=(await changed.ready()).data.sessions;
      assert.deepEqual(rows.map(row=>[row.id,row.title]),[[added.id,latest.title],[latest.id,latest.title]]);
      await row(page,latest).hover();
      const target=page.locator('[data-chat-delete-sess="'+latest.id+'"]');
      await target.hover();
      const prompts=[];
      page.on('dialog',async d=>{prompts.push(d.message());await d.accept()});
      const ctx=page.context();
      const touch=ctx.browser().browserType().name()==='chromium'?await ctx.newCDPSession(page):null;
      if(touch){
        const {x,y,width,height}=await target.boundingBox();
        await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
        await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x+width/2,y:y+height/2}]});
      }else await page.mouse.down();
      await release(page,changed);
      const done=page.waitForResponse(r=>r.request().method()==='DELETE');
      if(touch)await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      else await page.mouse.up();
      await done;
      assert.deepEqual(deletes,['/api/studio/partner/sessions/'+latest.id]);
      assert.equal(prompts.length,1);
      assert.ok(prompts[0].includes(latest.title));
    });
  }
  async function offlineTurn(page,book){
    await chatReady(page);
    const mode=page.locator('[data-partner-exec-mode="consult"]');
    const saved=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/studio/partner/prefs'&&r.request().method()==='POST');
    await mode.click();
    assert.equal((await saved).status(),200);
    await page.waitForFunction(()=>document.querySelector('[data-partner-exec-mode="consult"][aria-pressed="true"]:not(:disabled)'));
    await page.locator('#agentChatInput').fill('只讨论这段石桥的描写，不修改原稿。');
    await page.locator('#agentChatSend').click();
    const reply=page.locator('.agent-chat-message[data-role="assistant"]');
    await reply.locator('[data-chat-del-turn]').waitFor({state:'attached',timeout:6500});
    const sessions=(await api(book.id,list)).sessions;
    assert.equal(sessions.length,1);
    const savedMessages=(await api(book.id,list+'/'+sessions[0].id)).messages;
    assert.equal(savedMessages.length,2);
    return sessions[0];
  }
  async function clickDelete(page,button,accept){
    let shown='';
    page.once('dialog',async dialog=>{
      shown=dialog.message();
      await (accept?dialog.accept():dialog.dismiss());
    });
    await button.click({timeout:4500});
    assert.match(shown,/撤销/);
    assert.match(shown,/任务/);
  }
  for(const whole of [false,true]){
    await test('W 删除'+(whole?'一场讨论':'一轮问答')+'前可取消，删除后完整备份仍能恢复且不复活旧消息',async({page,book,setHook})=>{
      const session=await offlineTurn(page,book);
      const original=await api(book.id,'/api/state');
      const deletes=[];
      setHook((route,path,req)=>{if(req.method()==='DELETE')deletes.push(path);return false});
      if(whole)await open(page);
      const message=page.locator('.agent-chat-message[data-role="assistant"]');
      const btn=whole?page.locator('[data-chat-delete-sess="'+session.id+'"]'):message.locator('[data-chat-del-turn]');
      if(!whole)await message.hover();
      await clickDelete(page,btn,false);
      assert.equal((await api(book.id,list+'/'+session.id)).messages.length,2);
      assert.deepEqual(deletes,[]);
      const done=page.waitForResponse(r=>r.request().method()==='DELETE');
      await clickDelete(page,btn,true);
      assert.equal((await done).status(),200);
      await message.waitFor({state:'detached'});
      assert.equal(deletes.length,1);
      const backup=await api(book.id,'/api/backups',{});
      assert.equal(backup.verified,true);
      const copy=(await api(book.id,'/api/backups/'+backup.id+'/restore',{confirm:true})).project;
      assert.notEqual(copy.id,book.id);
      for(const id of [book.id,copy.id]){
        const sessions=(await api(id,list)).sessions;
        assert.equal(sessions.length,whole?0:1);
        if(!whole)assert.deepEqual((await api(id,list+'/'+sessions[0].id)).messages,[]);
        assert.deepEqual((await api(id,'/api/state')).chapters.map(c=>c.body),original.chapters.map(c=>c.body));
      }
    });
  }
  await test('W 删除消息回执到达前切书，新书对话和未发送的文字保持不变',async({page,book,pause,setHook})=>{
    const other=await seed('不应改变的对话');
    const next=await create(other,'下一本书的聊天');
    const session=await offlineTurn(page,book);
    const gate=pause();
    setHook((route,path,req)=>req.method()==='DELETE'&&gate.intercept(route));
    const message=page.locator('.agent-chat-message[data-role="assistant"]');
    await message.hover();
    await clickDelete(page,message.locator('[data-chat-del-turn]'),true);
    assert.equal((await gate.ready()).status,200);
    await switchBook(page,other);
    await titleIs(page,next.title);
    await page.locator('#agentChatInput').fill('新书的未发草稿');
    const settled=page.waitForResponse(r=>r.request().method()==='DELETE');
    gate.release();
    await (await settled).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await page.locator('#agentChatInput').inputValue(),'新书的未发草稿');
    assert.equal(await page.locator('#agentChatTitle').textContent(),next.title);
    assert.equal((await api(book.id,list+'/'+session.id)).messages.length,0);
  });
  await test('W 另一页已删除的会话不能静默重建，发送失败后保留刚输入的整段文字',async({page,book})=>{
    const session=await offlineTurn(page,book);
    const removed=await api(book.id,'/api/studio/partner/sessions/'+session.id,undefined,'DELETE');
    assert.equal(removed.deleted,session.id);
    const draft='  不能把这段未发送的文字丢掉。\n保留最后一行。  ';
    await page.locator('#agentChatInput').fill(draft);
    await page.locator('#agentChatSend').click();
    await page.waitForFunction(()=>document.querySelector('#agentChatNotice').textContent.includes('已不存在'),null,{timeout:5000});
    assert.equal(await page.locator('#agentChatInput').inputValue(),draft);
    assert.deepEqual((await api(book.id,list)).sessions,[]);
  });
  await test('W 有未发草稿的对话在当前页和切到另一对话后都不会误删',async({page,book,setHook})=>{
    const session=await offlineTurn(page,book);
    const prompt='这是给后面的场景保留的要求。';
    await page.locator('#agentChatInput').fill(prompt);
    const requests=[];
    setHook((route,path,req)=>{if(req.method()==='DELETE')requests.push(path);return false});
    let confirmations=0;
    page.on('dialog',async d=>{confirmations++;await d.dismiss()});
    for(const active of [true,false]){
      if(!active)await page.locator('[data-chat-new]').click();
      await open(page);
      await page.locator('[data-chat-delete-sess="'+session.id+'"]').click();
      assert.equal(confirmations,0,'有未发草稿时应先提示处理草稿');
      assert.deepEqual(requests,[]);
      if(active)await page.locator('[data-chat-history-close]').click();
      else await row(page,session).click();
      await page.waitForFunction(text=>document.querySelector('#agentChatInput')?.value===text,prompt);
      assert.equal((await api(book.id,list+'/'+session.id)).messages.length,2);
    }
  });

  const stream='/api/studio/partner/stream-turn';
  async function retryCase({page,book,setHook},kind){
    const session=await offlineTurn(page,book);
    const readMessages=async()=>(await api(book.id,list+'/'+session.id)).messages;
    const input=page.locator('#agentChatInput');
    const answer=page.locator('.agent-chat-message[data-role="assistant"]').last();
    if(kind.startsWith('long')){
      // 本机搭档服务允许 8000 字，历史内容可能超过当前输入框能填入的长度。
      const content='原'.repeat((await input.evaluate(el=>el.maxLength))+1);
      const response=await page.request.post(new URL(stream,page.url()).href,{
        headers:{'X-Moyu-Project':book.id,'X-Moyu-Branch':book.branch},
        data:{session_id:session.id,content,force_offline:true,chapter_id:book.first,execution_mode:'consult'}
      });
      assert.ok(response.ok());
      await page.evaluate(()=>MoyuAgentChat.refresh());
      await page.waitForFunction(()=>document.querySelectorAll('[data-chat-regen]').length===2);
      assert.equal((await readMessages()).at(-2).content,content);
    }
    const before=await readMessages(),posts=[];
    setHook((route,path,req)=>{
      if(req.method()==='POST'&&(path===stream||path.endsWith('/messages')))posts.push(req.postDataJSON());
      return false;
    });
    const draft=kind==='draft'||kind==='long-draft'?'  这段私下的手记不要发出。\n还要继续编辑。  ':'';
    if(draft)await input.fill(draft);
    const selected=kind==='reference'||kind==='selection';
    if(selected){
      await page.locator('#chapterBody').evaluate(el=>{
        el.focus();el.setSelectionRange(0,3);el.dispatchEvent(new Event('select'));
      });
      await page.locator('#agentChatLiveSelChip').waitFor();
      if(kind==='reference'){
        await page.locator('[data-chat-quote]').click();
        await page.locator('[data-chat-reference]').waitFor();
        await page.locator('#chapterBody').evaluate(el=>{
          el.setSelectionRange(0,0);el.dispatchEvent(new Event('select'));
        });
      }
    }
    await answer.hover();
    await answer.locator('[data-chat-regen]').click();
    if(kind==='plain'){
      await page.waitForFunction(()=>document.querySelectorAll('[data-chat-regen]').length===2);
      assert.equal(posts.length,1);
      assert.equal(posts[0].content,before[0].content);
      assert.equal(posts[0].session_id,session.id);
      assert.deepEqual(posts[0].references,[]);
      const after=await readMessages();
      assert.equal(after.length,4);
      assert.equal(after[2].content,before[0].content);
      assert.equal(await input.inputValue(),'');
      return;
    }
    await page.waitForFunction(()=>!MoyuAgentChat.isBusy());
    assert.deepEqual(posts,[]);
    assert.equal(await input.inputValue(),draft);
    assert.ok((await page.locator('#agentChatNotice').textContent()).trim());
    assert.deepEqual(await readMessages(),before);
    if(kind==='selection')assert.ok(await page.locator('#agentChatLiveSelChip').isVisible());
    if(kind==='reference')assert.equal(await page.locator('[data-chat-reference]').count(),1);
    if(draft){
      await page.locator('[data-chat-new]').click();
      await open(page);
      await row(page,session).click();
      assert.equal(await input.inputValue(),draft);
    }
  }
  await test('W 重试历史问答时保留未发草稿，重新打开仍可继续编辑',ctx=>retryCase(ctx,'draft'));
  await test('W 重试不能把当前选中的正文自动带入旧问答',ctx=>retryCase(ctx,'selection'));
  await test('W 重试不能带走下一次要用的正文引用',ctx=>retryCase(ctx,'reference'));
  await test('W 历史提问超过输入框上限，重试不发送也不截断',ctx=>retryCase(ctx,'long'));
  await test('W 历史提问填入失败，不误发正在写的私下手记',ctx=>retryCase(ctx,'long-draft'));
  await test('W 没有草稿或选区时可以在原对话中正常重试一次',ctx=>retryCase(ctx,'plain'));
  await test('W 旧问答重试正等待保存时选中正文，晚来的选区不要被一起发送',async({page,book,pause,setHook})=>{
    const session=await offlineTurn(page,book);
    const original=(await api(book.id,list+'/'+session.id)).messages[0].content;
    const gate=pause(),posts=[];
    setHook((route,path,req)=>{
      if(req.method()==='PUT'&&path==='/api/state')return gate.intercept(route);
      if(req.method()==='POST'&&(path==='/api/studio/partner/stream-turn'||path.endsWith('/messages')))posts.push(req.postDataJSON());
      return false;
    });
    const body=page.locator('#chapterBody');
    await body.fill('桥洞里的纸条已经被打湿，字迹正在消失。');
    const answer=page.locator('.agent-chat-message[data-role="assistant"]').last();
    await answer.hover();
    await answer.locator('[data-chat-regen]').click();
    assert.equal((await gate.ready()).status,200);
    assert.equal(await page.evaluate(()=>MoyuAgentChat.isBusy()),true);
    await body.evaluate(el=>{
      el.focus();el.setSelectionRange(0,6);el.dispatchEvent(new Event('select'));
    });
    await page.locator('#agentChatLiveSelChip').waitFor();
    gate.release();
    await page.waitForFunction(()=>!MoyuAgentChat.isBusy());
    assert.equal(posts.length,1);
    assert.equal(posts[0].content,original);
    assert.deepEqual(posts[0].references,[]);
    assert.equal((await api(book.id,list+'/'+session.id)).messages.length,4);
  });
});
