'use strict';
const assert=require('node:assert/strict');
require('./_workspace_cases.cjs')(async({test,seed,saved,read})=>{
 // 放行实际的近况请求，控制旧串流回调的到达顺序。
 const streams=page=>page.evaluate(()=>{
  traceHub.closeStream();
  window.sources=[];
  window.EventSource=class extends EventTarget{
   constructor(url){super();this.url=url;this.closed=false;sources.push(this)}
   close(){this.closed=true}
   send(type,data){this.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(data)}))}
  };
 });
 await test('读到回复头后切书又切回，旧进度快照不能覆盖新记录',async({page,book})=>{
  const next=await seed('另一部作品');
  await streams(page);
  await page.evaluate(book=>{
   const read=Response.prototype.json;
   Response.prototype.json=async function(){
    const result=await read.call(this);
    if(!this.url.includes('/api/studio/ai-trace/recent'))return result;
    Response.prototype.json=read;
    await new Promise(resolve=>{window.releaseTrace=resolve});
    return {traces:[{id:'old',status:'complete'}]};
   };
   window.pendingTrace=traceHub.connect(book.id,book.branch);
  },book);
  await page.waitForFunction(()=>typeof window.releaseTrace==='function');
  const status=await page.evaluate(async({book,next})=>{
   await traceHub.connect(next.id,next.branch);
   await traceHub.connect(book.id,book.branch);
   const active=sources.at(-1);
   active.send('snapshot',{traces:[{id:'latest',status:'complete'}]});
   releaseTrace();await pendingTrace;
   return {closed:active.closed,ids:traceHub.getTraces().map(t=>t.id),count:sources.length};
  },{book,next});
  assert.deepEqual(status,{closed:false,ids:['latest'],count:2});
  // 规划页的记录会不断更新。按住时进度变化，移开不展开，原处松开只展开一次。
  assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
  await page.waitForSelector('[data-blueprint-field]');
  const progress=seq=>page.evaluate(seq=>{
   sources.at(-1).send('snapshot',{traces:[{id:'latest',channel:'studio',status:'running',title:'规划',seq,thinking_chars:seq}]});
  },seq);
  await progress(1);
  const toggle=page.locator('#agentChatLiveTrace [data-trace-toggle-dock]');
  for(const seq of [2,3]){
   await toggle.hover();
   await page.mouse.down();
   await progress(seq);
   if(seq===2)await page.mouse.move(80,85);
   await page.mouse.up();
   await toggle.filter({hasText:'思考 '+seq+' 字'}).waitFor();
   assert.equal(await toggle.getAttribute('aria-expanded'),String(seq===3));
  }
 });
 await test('旧连接的清空、增量、断线及重连消息不能改变新书',async({page,book})=>{
  const next=await seed('另一部作品');
  await streams(page);
  const observed=await page.evaluate(async({book,next})=>{
   await traceHub.connect(book.id,book.branch);
   const old=sources.at(-1);
   await traceHub.connect(next.id,next.branch);
   const active=sources.at(-1),ids=()=>traceHub.getTraces().map(t=>t.id);
   active.send('snapshot',{traces:[{id:'latest',status:'complete'}]});
   old.send('snapshot',{traces:[{id:'old',status:'complete'}]});
   const snapshot=ids();
   old.send('trace',{id:'old-item',status:'complete'});const afterTrace=ids();
   old.send('cleared',{});const cleared=ids();
   old.send('reconnect',{});old.onerror();
   active.send('trace',{id:'valid',status:'complete'});
   return {oldClosed:old.closed,currentClosed:active.closed,snapshot,afterTrace,cleared,final:ids()};
  },{book,next});
  assert.deepEqual(observed,{oldClosed:true,currentClosed:false,snapshot:['latest'],afterTrace:['latest'],
    cleared:['latest'],final:['valid','latest']});
 });
 await test('切书前已经排队的重连不能关闭新书的连接',async({page,book})=>{
  const next=await seed('另一部作品');
  await streams(page);
  const observed=await page.evaluate(async({book,next})=>{
   await traceHub.connect(book.id,book.branch);
   let retry;
   const timer=window.setTimeout;
   window.setTimeout=(fn,ms,...args)=>{
    if(ms===800){retry=fn;return -1}
    return timer(fn,ms,...args);
   };
   try{sources.at(-1).send('reconnect',{})}finally{window.setTimeout=timer}
   await traceHub.connect(next.id,next.branch);
   const active=sources.at(-1);
   retry();
   return {count:sources.length,closed:active.closed};
  },{book,next});
  assert.deepEqual(observed,{count:2,closed:false});
 });
 for(const cancelled of [false,true]){
  await test('获取进度时离开页面，'+(cancelled?'取消退出后能自行恢复':'返回页面后只恢复一次'),async({page,book,pause,setHook})=>{
   await saved(page);
   const pending=pause();
   setHook((route,path)=>path==='/api/studio/ai-trace/recent'&&pending.intercept(route));
   await page.evaluate(book=>{
    traceHub.closeStream();
    window.sources=[];
    window.EventSource=class extends EventSource{
     constructor(...args){super(...args);sources.push(this)}
    };
    window.pendingTrace=traceHub.connect(book.id,book.branch);
   },book);
   await pending.ready();
   assert.equal(await page.evaluate(cancelled=>{
    if(cancelled)addEventListener('beforeunload',e=>e.preventDefault(),{once:true});
    const blocked=!dispatchEvent(new Event('beforeunload',{cancelable:true}));
    if(!cancelled)dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    return blocked;
   },cancelled),cancelled);
   pending.release();
   assert.equal(await page.evaluate(async()=>{await pendingTrace;return sources.length}),0);
   if(!cancelled)await page.evaluate(()=>{
    dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    traceHub.onVisible();
   });
   await page.waitForFunction(()=>sources.some(item=>item.readyState===EventSource.OPEN));
   assert.equal(await page.evaluate(()=>sources.length),1);
  });
 }
 await test('进度记录暂时不可读，延后恢复实时订阅且不重复开连接',async({page,book,setHook})=>{
  await saved(page);
  await page.evaluate(()=>{
   traceHub.closeStream();
   window.sources=[];
   window.EventSource=class extends EventSource{
    constructor(...args){super(...args);sources.push(this)}
   };
  });
  for(const [index,status] of [503,200].entries()){
   setHook(async(route,path)=>{
    if(path!=='/api/studio/ai-trace/recent')return false;
    await route.fulfill({status,contentType:'application/json',body:status===503?'{}':'{"traces":['});
    return true;
   });
   const immediate=await page.evaluate(async book=>{
    traceHub.closeStream();
    await traceHub.connect(book.id,book.branch);
    return sources.length;
   },book);
   assert.equal(immediate,index);
   await page.waitForFunction(count=>sources.length===count&&sources.at(-1).readyState===EventSource.OPEN,index+1);
   assert.equal(await page.evaluate(()=>sources.filter(source=>source.readyState!==EventSource.CLOSED).length),1);
  }
 });
 await test('上一条归档提示到期，不能提前收起后来出现的记忆提醒',async({page})=>{
  const result=await page.evaluate(()=>{
   const status=document.querySelector('#toast');
   const timers=new Map(),originalSet=window.setTimeout,originalClear=window.clearTimeout;
   let seq=0;
   // 在同一轮事件中只控制两条提示的计时，避免靠电脑的快慢判断。
   try{
    window.setTimeout=(callback,delay)=>{const key=--seq;timers.set(key,{callback,delay});return key};
    window.clearTimeout=key=>{if(!timers.delete(key))originalClear(key)};
    toast('本章已归档，已切到下一章');
    const previous=seq;
    toast('记忆同步未确认，请到助手核对。',4000);
    const latest=timers.get(seq);
    timers.get(previous)?.callback();
    const visible=status.classList.contains('show')&&status.textContent==='记忆同步未确认，请到助手核对。';
    latest.callback();
    return {visible,duration:latest.delay,hidden:!status.classList.contains('show')};
   }finally{window.setTimeout=originalSet;window.clearTimeout=originalClear}
  });
  assert.deepEqual(result,{visible:true,duration:4000,hidden:true});
 });
 // 浏览器会在下一轮事件里真正发起订阅。让它恰好落在离页标记的前面。
 const prepareDeparture=async (page,book)=>{
  // 部分内核按注册次序调用离页监听。确保本次连接在应用收到通知之前就绪。
  await page.addInitScript(()=>{
   window.addEventListener('beforeunload',()=>{
    if(!window.departureSources)return;
    traceHub.onVisible();
    sessionStorage.setItem('trace-start',String(departureSources[0]?.readyState));
   },{once:true});
  });
  await page.reload();
  await page.waitForFunction(id=>backendOnline&&requestedProject===id&&document.querySelector('#chapterBody'),book.id);
  await saved(page);
  await page.locator('#chapterBody').click();
  await page.evaluate(async book=>{
   traceHub.closeStream();
   await traceHub.connect(book.id,book.branch);
   traceHub.closeStream();
   window.departureSources=[];
   window.EventSource=class extends EventSource{
    constructor(...args){super(...args);departureSources.push(this)}
   };
   window.addEventListener('beforeunload',()=>{
    sessionStorage.setItem('trace-end',String(departureSources[0]?.readyState));
   },{once:true});
  },book);
 };
 const assertInterrupted=async page=>{
  assert.deepEqual(await page.evaluate(()=>['trace-start','trace-end'].map(key=>sessionStorage.getItem(key))),['0','2']);
 };
 await test('普通刷新时停止刚排队的进度连接',async({page,book})=>{
  await prepareDeparture(page,book);
  await page.reload();
  await page.waitForFunction(id=>backendOnline&&requestedProject===id&&document.querySelector('#chapterBody'),book.id);
  await assertInterrupted(page);
 });
 await test('撤销离开时进度只恢复一条，同页可继续写作、保存和读取待办',async({page,book})=>{
  await prepareDeparture(page,book);
  const notice=page.waitForEvent('dialog');
  await page.evaluate(()=>{
   window.addEventListener('beforeunload',event=>{event.preventDefault();event.returnValue=''}, {once:true});
   setTimeout(()=>location.reload(),0);
  });
  const dialog=await notice;
  assert.equal(dialog.type(),'beforeunload');
  await dialog.dismiss();
  await assertInterrupted(page);
  await page.locator('#chapterBody').click();
  await page.waitForFunction(()=>departureSources.some(item=>item.readyState===EventSource.OPEN));
  const text='留下来后继续写，桥下的灯又亮了。';
  await page.locator('#chapterBody').fill(text);
  await saved(page);
  assert.equal((await read(book)).chapters[0].body,text);
  const response=page.waitForResponse(r=>r.url().endsWith('/api/writing-inbox?limit=1'));
  await page.evaluate(()=>scheduleWritingInboxCount());
  assert.equal((await response).status(),200);
  assert.deepEqual(await page.evaluate(()=>departureSources.map(source=>source.readyState)),[2,1]);
 });
 // 一种情况正在等近况正文，另一种已经排队重连，两者都还没有可用的连接。
 for(const mode of ['读取近况','排队重连']){
  for(const stay of [false,true]){
   await test(mode+(stay?'时撤销离开，继续操作只恢复一次':'时确认离开，旧页停止重连和待办计时，新页恢复显示'),async({page,book,setHook})=>{
    await saved(page);
    await page.locator('#chapterBody').click();
    await page.evaluate(({book,mode})=>{
     traceHub.closeStream();
     window.departureSources=[];
     window.EventSource=class extends EventSource{
      constructor(...args){super(...args);departureSources.push(this)}
     };
     if(mode==='读取近况'){
      const read=Response.prototype.json;
      Response.prototype.json=async function(){
       const data=await read.call(this);
       if(this.url.includes('/api/studio/ai-trace/recent')){
        Response.prototype.json=read;
        await new Promise(done=>{window.finishRecent=done});
       }
       return data;
      };
     }
     traceHub.connect(book.id,book.branch).then(()=>{window.recentDone=true});
    },{book,mode});
    await page.waitForFunction(mode=>mode==='读取近况'?!!window.finishRecent:
     departureSources[0]?.readyState===EventSource.OPEN,mode);
    let held=0;
    setHook(async(route,path,request)=>{
     if(request.isNavigationRequest()){
      // 让原本的待办、重连和重试计时器都有机会到期。放行所有同源请求。
      held++;
      await new Promise(resolve=>setTimeout(resolve,1950));
     }
     return false;
    });
    const notice=page.waitForEvent('dialog');
    await page.evaluate(mode=>{
     if(mode==='排队重连')departureSources[0].dispatchEvent(new MessageEvent('reconnect'));
     window.addEventListener('beforeunload',event=>{
      event.preventDefault();event.returnValue='';
      const started=writingInboxSummarySequence;
      window.addEventListener('pagehide',()=>{
       sessionStorage.setItem('old-reads',JSON.stringify([
        writingInboxSummarySequence-started,departureSources.length,!!window.recentDone
       ]));
      },{once:true});
      if(window.finishRecent)setTimeout(finishRecent,0);
     },{once:true});
     scheduleWritingInboxCount();
    },mode);
    const loaded=stay?null:page.reload();
    if(stay)await page.evaluate(()=>{setTimeout(()=>location.reload(),0)});
    const dialog=await notice;
    assert.equal(dialog.type(),'beforeunload');
    const prior=mode==='排队重连'?1:0;
    if(stay){
     await dialog.dismiss();
     await page.locator('#chapterBody').click();
     await page.waitForFunction(()=>window.recentDone&&departureSources.at(-1)?.readyState===EventSource.OPEN);
     assert.equal(held,0);
     assert.deepEqual(await page.evaluate(()=>departureSources.map(item=>item.readyState)),prior?[2,1]:[1]);
    }else{
     await dialog.accept();
     await loaded;
     setHook(null);
     assert.equal(held,1);
     await page.waitForFunction(id=>backendOnline&&requestedProject===id&&writingInboxSummarySequence>0&&
      /^全书待办 · \d+ 项$/.test(document.querySelector('#writingInboxBtn')?.title),book.id);
     assert.deepEqual(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('old-reads'))),[0,prior,true]);
    }
   });
  }
 }
});
