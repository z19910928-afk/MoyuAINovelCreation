'use strict';

const assert = require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({test,read,saved,select})=>{
  for(const mode of ['首次保存较慢','等待时继续输入','等待时切回旧章','首次写入被拒绝']){
    await test('新章获取写作依据 · '+mode,async({page,book,setHook})=>{
      await saved(page);
      const existing=new Set([book.first,book.second]);
      let committed=false, release, started;
      const writes=new Promise(done=>{started=done});
      const pending=new Promise(done=>{release=done});
      const before=[],requests=[];
      setHook(async(route,path,req)=>{
        if(path==='/api/state'&&req.method()==='PUT'&&!committed){
          started();
          await pending;
          if(mode==='首次写入被拒绝'){
            await route.fulfill({status:422,json:{error:'新章测试未保存'}});
            return true;
          }
          const response=await route.fetch();
          committed=response.ok();
          await route.fulfill({response});
          return true;
        }
        if(path==='/api/context'||path==='/api/studio/outline/chapter-quickview'){
          const id=new URL(req.url()).searchParams.get('chapter_id');
          if(id&&!existing.has(id)){
            if(!committed)before.push(path);
            requests.push(path);
          }
        }
        return false;
      });
      let id;
      try{
        await page.locator('.workbench-library [data-action="newChapter"]').click();
        id=await page.evaluate(()=>activeChapter);
        assert.ok(id&&!existing.has(id));
        await Promise.race([writes,require('node:events').once(AbortSignal.timeout(8000),'abort')
          .then(()=>{throw Error('新章未触发保存')})]);
        if(mode==='等待时继续输入')await page.locator('#chapterBody').fill('放慢书库以后仍应保留这一句。');
        if(mode==='等待时切回旧章')await select(page,book.first);
        // 模拟写入尚未到达书库，允许其他网络请求正常返回。
        await page.waitForTimeout(350);
      }finally{release()}
      if(mode==='首次写入被拒绝'){
        await page.waitForFunction(()=>!syncInFlight&&!!saveError&&isDirty());
        assert.equal((await read(book)).chapters.some(c=>c.id===id),false);
        assert.equal(await page.evaluate(()=>activeChapter),id);
        assert.deepEqual(requests,[]);
      }else{
        await saved(page);
        const row=(await read(book)).chapters.find(c=>c.id===id);
        assert.ok(row);
        if(mode==='等待时继续输入')assert.equal(row.body,'放慢书库以后仍应保留这一句。');
        if(mode==='等待时切回旧章'){
          assert.equal(await page.evaluate(()=>activeChapter),book.first);
          assert.deepEqual(requests,[]);
        }
        if(mode==='首次保存较慢'){
          await page.waitForFunction(()=>document.querySelector('#workbenchContext [data-context-state]'));
          assert.ok(requests.includes('/api/context'));
          assert.ok(requests.includes('/api/studio/outline/chapter-quickview'));
        }
      }
      assert.deepEqual(before,[],'书库确认新章前不得请求该章的写作依据');
    });
  }
  await test('刷新时旧页停止侧栏查询，取消退出或返回后恢复',async({page,book})=>{
    await saved(page);
    await page.waitForFunction(()=>document.querySelector('#workbenchContext [data-context-state]'));
    const relevant=['/api/ai/queue','/api/studio/model-capabilities','/api/studio/projects/hub'];
    const exercise=async expected=>{
      const seen=new Set();
      const observe=request=>{
        const path=new URL(request.url()).pathname;
        if(relevant.includes(path))seen.add(path);
      };
      await page.waitForFunction(()=>!queueLoading&&!authorCapSyncInFlight.size);
      page.on('request',observe);
      try{
        const counters=await page.evaluate(async()=>{
          const seq=authorWorkbenchContextSequence,summary=writingInboxSummarySequence;
          await Promise.all([refreshWritingInboxCount(),authorLoadWorkbenchContext(),refreshQueue(),
            authorAutoSyncModelCapabilities(),authorRefreshHubProfile()]);
          return [authorWorkbenchContextSequence>seq,writingInboxSummarySequence>summary];
        });
        assert.deepEqual(counters,[expected,expected]);
        assert.deepEqual([...seen].sort(),expected?relevant:[]);
      }finally{page.off('request',observe)}
    };
    const departing=()=>page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    assert.equal(await departing(),true);
    await exercise(false);
    await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    await exercise(true);
    await page.evaluate(()=>window.addEventListener('beforeunload',e=>e.preventDefault(),{once:true}));
    assert.equal(await departing(),false);
    await exercise(true);
    // 重载不能丢失已选作品，也不能从已离开的页面触发新的后台读取。
    for(let i=0;i<3;i++){
      await page.evaluate(()=>{void authorLoadWorkbenchContext();void refreshWritingInboxCount()});
      await page.reload();
      await page.waitForFunction(id=>typeof state!=='undefined'&&state.project.id===id&&
        backendOnline&&view==='editor'&&document.querySelector('#chapterBody'),book.id);
    }
  });

  const cases=[
   ['模型状态','/api/ai/status',['/api/studio/model-capabilities']],
   ['本章依据','/api/studio/model-capabilities',['/api/context','/api/studio/outline/chapter-quickview']],
   ['书架回退','/api/studio/projects/hub',['/api/projects']]
  ];
  for(const [name,entry,followUps] of cases){
   await test('取消退出后只允许新操作继续读取 · '+name,async({page,pause,setHook})=>{
    await saved(page);
    await page.waitForFunction(()=>!authorCapSyncInFlight.size&&!!document.querySelector('#workbenchContext [data-context-state]'));
    if(name==='书架回退')await page.evaluate(()=>setWorkspaceView('library'));
    const observed=[];
    let gate=pause();
    setHook((route,path)=>{
     if(followUps.includes(path))observed.push(path);
     if(path!==entry)return false;
     const overrides=name==='书架回退'?{status:503,json:{error:'书架临时不可用'}}:{};
     return gate.intercept(route,overrides);
    });
    const begin=()=>page.evaluate(name=>{
     const action=name==='模型状态'?loadAIStatus:name==='书架回退'?authorLoadPage:authorLoadWorkbenchContext;
     window.pendingBackgroundRead=action();
    },name);
    const finish=()=>page.evaluate(async()=>{
     await window.pendingBackgroundRead;
     await Promise.allSettled([...authorCapSyncInFlight.values()]);
    });
    await begin(); await gate.ready();
    const cancelled=await page.evaluate(()=>{
     window.addEventListener('beforeunload',event=>event.preventDefault(),{once:true});
     return !window.dispatchEvent(new Event('beforeunload',{cancelable:true}));
    });
    assert.equal(cancelled,true);
    gate.release();await finish();
    const stale=observed.splice(0);
    gate=pause();
    await begin();await gate.ready();
    gate.release();await finish();
    assert.deepEqual(stale,[]);
    assert.deepEqual(observed.sort(),followUps);
   });
  }
});
