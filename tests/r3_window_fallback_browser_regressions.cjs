'use strict';
const assert=require('node:assert/strict');
require('./_workspace_cases.cjs')(async({test,openSibling,saved,read,chat,chatReady,refreshPosition})=>{
  const noLocks=async page=>{
    await page.context().addInitScript(()=>Object.defineProperty(navigator,'locks',{value:undefined}));
    await refreshPosition(page);
    await saved(page);
  };
  const offline=async(page,text)=>{
    await page.route('**/api/state',route=>route.request().method()==='PUT'?route.abort('failed'):route.fallback());
    await page.locator('#chapterBody').fill(text);
    await page.waitForFunction(value=>!backendOnline&&!syncInFlight&&isDirty()&&!draftTimer&&
      JSON.parse(localStorage.getItem(draftCache.key)||'null')?.chapters[0].body===value,text);
  };
  await test('T01 无窗口锁时新窗口不可代为提交现有窗口离线正文',async({page,book})=>{
    await noLocks(page);
    const before=await read(book);
    await offline(page,'甲的独有离线稿');
    const peer=await openSibling(page,book);
    await saved(peer);
    assert.equal(await peer.locator('#chapterBody').inputValue(),before.chapters[0].body);
    assert.equal((await read(book)).version,before.version);
  });
  await test('T02 无窗口锁时关闭后重新打开可读本机规划和聊天',async({page,book})=>{
    await noLocks(page);
    const peer=await openSibling(page,book);
    await chatReady(peer);
    await chat(peer).fill('乙的未发消息');
    await peer.waitForFunction(()=>!!authorBlueprint);
    await peer.evaluate(()=>{authorSetBlueprintField('premise','乙的独有草稿');authorStageBlueprint()});
    await peer.close();
    const resumed=await openSibling(page,book);
    await chatReady(resumed);
    await resumed.waitForFunction(()=>!!authorBlueprint);
    assert.equal(await chat(resumed).inputValue(),'乙的未发消息');
    assert.equal(await resumed.evaluate(()=>authorBlueprint.premise),'乙的独有草稿');
  });
  await test('T03 复制窗口资料且浏览器报告刷新时不可读取原窗口聊天',async({page,book})=>{
    await noLocks(page);
    await chatReady(page);
    await chat(page).fill('只发给甲窗的草稿');
    const copied=await page.evaluate(()=>sessionStorage.getItem(KEY+':draft-window'));
    await page.context().addInitScript(id=>{
      sessionStorage.setItem('mo-yu-novel-v1:draft-window',id);
      const original=performance.getEntriesByType.bind(performance);
      performance.getEntriesByType=type=>type==='navigation'?[{type:'reload'}]:original(type);
    },copied);
    const peer=await openSibling(page,book);
    await chatReady(peer);
    assert.equal(await chat(peer).inputValue(),'');
  });
  await test('T04 草稿目录无法写入时保留未发消息并在恢复后补存',async({page,book})=>{
    await chatReady(page);
    await page.evaluate(()=>{
      const original=Storage.prototype.setItem;
      localStorage.removeItem(KEY+':draft-windows');
      window.allowIndex=()=>{Storage.prototype.setItem=original};
      Storage.prototype.setItem=function(k,v){
        if(k===KEY+':draft-windows')throw new DOMException('测试容量不足','QuotaExceededError');
        return original.call(this,k,v);
      };
    });
    await chat(page).fill('刚才写入失败');
    assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('chat')),true);
    assert.equal(await page.evaluate(()=>{window.allowIndex();windowDrafts.flush();return windowDrafts.hasPending()}),false);
    await refreshPosition(page);await chatReady(page);
    assert.equal(await chat(page).inputValue(),'刚才写入失败');
  });
  await test('T05 读取锁服务被拒绝时仍可编辑，新窗口不会代交离线稿',async({page,book})=>{
    await page.addInitScript(()=>Object.defineProperty(navigator,'locks',{get(){throw new DOMException('锁不可用','SecurityError')}}));
    await refreshPosition(page);await saved(page);
    const before=await read(book);
    await chatReady(page);
    await chat(page).fill('锁服务被拒绝时的消息');
    await offline(page,'锁服务被拒绝时的正文');
    const peer=await openSibling(page,book); // 新窗具备窗口锁
    await saved(peer);await chatReady(peer);
    assert.equal(await peer.locator('#chapterBody').inputValue(),before.chapters[0].body);
    assert.equal(await chat(peer).inputValue(),'');
    assert.equal((await read(book)).version,before.version);
  });
  await test('T06 无窗口锁且禁止本机写入时保留消息并标记关窗风险',async({page})=>{
    await noLocks(page);
    await chatReady(page);
    await page.evaluate(()=>{
      const original=Storage.prototype.setItem;
      window.allowStorage=()=>{Storage.prototype.setItem=original};
      Storage.prototype.setItem=function(k,v){
        if(this===localStorage)throw new DOMException('只读','SecurityError');
        return original.call(this,k,v);
      };
    });
    await chat(page).fill('不能写入时的草稿');
    assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('chat')),true);
    assert.equal(await chat(page).inputValue(),'不能写入时的草稿');
    await page.evaluate(()=>{window.allowStorage();windowDrafts.flush()});
    await refreshPosition(page);await chatReady(page);
    assert.equal(await chat(page).inputValue(),'不能写入时的草稿');
  });
  await test('T07 缓存写入失败后撤销文字，恢复后不得补写已撤销的草稿',async({page})=>{
    await chatReady(page);
    await chat(page).fill('原先消息');
    await page.evaluate(()=>{
      const original=Storage.prototype.setItem;
      window.allowStorage=()=>{Storage.prototype.setItem=original};
      Storage.prototype.setItem=function(k,v){
        if(k.includes(':agent-chat-draft:'))throw new DOMException('临时故障','QuotaExceededError');
        return original.call(this,k,v);
      };
    });
    await chat(page).fill('此消息应已撤销');
    assert.equal(await page.evaluate(()=>windowDrafts.hasPending()),true);
    await chat(page).fill('原先消息');
    await page.evaluate(()=>{window.allowStorage();windowDrafts.flush()});
    await refreshPosition(page);await chatReady(page);
    assert.equal(await chat(page).inputValue(),'原先消息');
  });
  await test('T08 无窗口锁且关窗时无法落下交还标记，另一窗口可转交明确的关闭通知',async({page,book})=>{
    await noLocks(page);
    const peer=await openSibling(page,book);
    await chatReady(peer);
    await chat(peer).fill('乙的待发文字');
    await peer.waitForFunction(()=>!!authorBlueprint);
    const old=await peer.evaluate(()=>{
      authorSetBlueprintField('premise','乙的待存规划');authorStageBlueprint();
      const slot=sessionStorage.getItem(KEY+':draft-window'),writer=windowDrafts.writer;
      const original=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if(key===KEY+':draft-window:fallback:'+slot&&value==='closed')throw new DOMException('只读','SecurityError');
        return original.call(this,key,value);
      };
      return {slot,writer};
    });
    await peer.close();
    const resumed=await openSibling(page,book);
    await chatReady(resumed);
    await resumed.waitForFunction(()=>!!authorBlueprint);
    assert.equal(await chat(resumed).inputValue(),'乙的待发文字');
    assert.equal(await resumed.evaluate(()=>authorBlueprint.premise),'乙的待存规划');
    // 再播放一次旧通知，不能让新窗口接手正在编辑的同一位置。
    await page.evaluate(old=>{
      const channel=new BroadcastChannel(KEY+':draft-window:fallback:release');
      channel.postMessage(old);channel.close();
    },old);
    const third=await openSibling(page,book);
    await chatReady(third);
    assert.equal(await chat(third).inputValue(),'');
    assert.equal(await resumed.evaluate(()=>sessionStorage.getItem(KEY+':draft-window')),old.slot);
    assert.notEqual(await third.evaluate(()=>sessionStorage.getItem(KEY+':draft-window')),old.slot);
  });
  await test('T09 无窗口锁且页面进入后退缓存或作者取消关闭，原窗口仍独占草稿',async({page,book})=>{
    await noLocks(page);
    await chatReady(page);
    await chat(page).fill('取消关闭后只留在甲');
    const watcher=await openSibling(page,book);
    await page.waitForFunction(()=>!!authorBlueprint);
    const blocked=await page.evaluate(()=>{
      authorSetBlueprintField('premise','甲的规划');authorStageBlueprint();
      const cancelled=!window.dispatchEvent(new Event('beforeunload',{cancelable:true}));
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      return cancelled;
    });
    assert.equal(blocked,true);
    const peer=await openSibling(watcher,book);
    await chatReady(peer);
    assert.equal(await chat(peer).inputValue(),'');
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    assert.equal(await chat(page).inputValue(),'取消关闭后只留在甲');
  });
  for(const fallback of [false,true]){
    const label=fallback?'T11 无窗口锁':'T10 有窗口锁';
    await test(label+'时最近窗口缺了一项，原页关闭前不能接管，关闭后可以找回',async({page,book})=>{
      if(fallback)await noLocks(page);
      const peer=await openSibling(page,book);
      await chatReady(peer);
      await chat(peer).fill('目录漏记的草稿');
      const slot=await peer.evaluate(()=>sessionStorage.getItem(KEY+':draft-window'));
      // 重放两个窗口同时更新最近目录，保留草稿内容与真实锁状态。
      await page.evaluate(()=>storage.set(KEY+':draft-windows',JSON.stringify([sessionStorage.getItem(KEY+':draft-window')])));
      const third=await openSibling(page,book);
      await chatReady(third);
      assert.notEqual(await third.evaluate(()=>sessionStorage.getItem(KEY+':draft-window')),slot);
      assert.equal(await chat(third).inputValue(),'');
      await peer.close();
      const resumed=await openSibling(page,book);
      await chatReady(resumed);
      assert.equal(await resumed.evaluate(()=>sessionStorage.getItem(KEY+':draft-window')),slot);
      assert.equal(await chat(resumed).inputValue(),'目录漏记的草稿');
    });
  }
});
