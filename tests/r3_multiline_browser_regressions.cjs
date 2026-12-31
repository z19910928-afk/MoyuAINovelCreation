'use strict';

const assert=require('node:assert/strict');
const source='\n\n　雪夜🌨️ & “引号” <石桥>\n</textarea><i data-sample-end>原句</i>\n  ';

const {openView}=require('./_studio_ui_helper.cjs');
require('./_workspace_cases.cjs')(async({test,seed,api,waitEditor,switchBook,openSibling})=>{
 await test('从章内选取伏笔原句时保留开头空行、特殊字符和原文位置',async({page})=>{
  const result=await page.evaluate(async text=>{
   const current=chapter(), prefix='第一幕🎭';
   current.body=prefix+text+'桥下。';
   const input=document.querySelector('#chapterBody');
   input.value=current.body;
   input.setSelectionRange(prefix.length,prefix.length+text.length);
   savedSelection={chapter_id:current.id,start:input.selectionStart,end:input.selectionEnd,body:input.value};
   const wrap=foreshadowModal();
   const quote=wrap.querySelector('#storyForeshadowQuote').value;
   const payload=await foreshadowSourcePayload({chapter_id:current.id,kind:'plant'},quote);
   const result={value:quote,quote:payload.source_quote,start:payload.source_start,end:payload.source_end,
    tags:wrap.querySelectorAll('[data-sample-end]').length};
   wrap.querySelector('[data-close]').click();
   await authorPlotLifecycle({id:'sampleCard',text:'石桥',stage:'setup'});
   return {...result,second:document.querySelector('#plotSourceQuote').value};
  },source);
  assert.deepEqual(result,{value:source,quote:source,second:source,start:4,end:4+Array.from(source).length,tags:0});
 });
 await test('人物关系、时间线和伏笔输入框显示原值，换行与标签文本不会改变表单',async({page})=>{
  const values=['', '\n', '\n首行。', '\r第一段\r第二段', '\r\n  雨声。\r\n\r\n',source,'　普通开头  \n'];
  for(const value of values){
   const result=await page.evaluate(text=>{
    const seen=[];
    for(const [fn,item,id] of [[relationshipModal,{note:text},'storyRelationNote'],
     [timelineModal,{summary:text},'storyEventSummary'],[foreshadowModal,{note:text},'storyForeshadowNote']]){
     fn(item);
     const field=document.getElementById(id);
     seen.push(field.value);
     const wrap=field.closest('.modal-backdrop');
     if(wrap.querySelector('[data-sample-end]'))throw new Error('示例文字不应被当作标签');
     wrap.querySelector('[data-close]').click();
    }
    return seen;
   },value);
   assert.deepEqual(result,Array(3).fill(value.replace(/\r\n?/g,'\n')));
  }
 });

 const events=async book=>(await api(book.id,'/api/timeline')).timeline;
 const openTimeline=async page=>{
  await openView(page,'story');
  await page.locator('[data-action="addTimeline"]:visible').first().click();
  await page.locator('#storyEventTitle').fill('雨夜的渡船');
  await page.locator('#storyEventSummary').fill('旧码头停航。');
  assert.equal(await page.locator('#storyEventChapter').inputValue(),'');
 };
 const submit=async page=>page.locator('.story-modal [data-ok]').evaluate(button=>button.onclick());
 const unchanged=async (page,book,other,writes,field,expected)=>{
  assert.deepEqual(writes,[]);
  assert.equal(await page.locator(field).inputValue(),expected);
  assert.match(await page.locator('.story-modal .form-error').innerText(),/作品或版本已切换/);
  assert.equal(await page.locator('.story-modal [data-ok]').isDisabled(),true);
  await page.locator('.story-modal [data-close]').click();
  for(const item of [book,other])assert.ok(!(await events(item)).some(e=>e.title==='雨夜的渡船'));
 };
 const listen=setHook=>{
  const writes=[];
  setHook((route,path,req)=>{
   if(path.startsWith('/api/story/')&&req.method()!=='GET')writes.push([path,req.headers()['x-moyu-project']]);
   return false;
  });
  return writes;
 };
 await test('时间线不绑定章节也能保存，再打开编辑仍在原书',async({page,book,setHook})=>{
  const writes=listen(setHook);
  await openTimeline(page);
  await page.locator('.story-modal [data-ok]').click();
  await page.locator('.story-modal').waitFor({state:'detached'});
  const row=(await events(book)).find(e=>e.title==='雨夜的渡船');
  assert.equal(row?.summary,'旧码头停航。');
  await page.evaluate(e=>{timelineModal(e)},row);
  await page.locator('#storyEventSummary').fill('明早开航。');
  await submit(page);
  assert.equal((await events(book)).find(e=>e.id===row.id)?.summary,'明早开航。');
  assert.deepEqual(writes,[['/api/story/timeline',book.id],['/api/story/timeline/'+row.id,book.id]]);
 });
 await test('用键盘切到另一本书，原来的时间线表单不能提交，文字可复制',async({page,book,setHook})=>{
  const other=await seed('第二本样书');
  const writes=listen(setHook);
  await openTimeline(page);
  const pressAt=async selector=>{
   await page.locator(selector).focus();
   await page.keyboard.press('Enter');
  };
  await pressAt('#topBackHubBtn');
  await pressAt('[data-project-open="'+other.id+'"]');
  await waitEditor(page);
  assert.equal(await page.evaluate(()=>requestedProject),other.id);
  await submit(page);
  await unchanged(page,book,other,writes,'#storyEventSummary','旧码头停航。');
 });
 await test('人物关系表单离开后又回到同一本书，仍须重开核对',async({page,book,setHook})=>{
  const other=await seed('原作以外');
  const writes=listen(setHook);
  await page.evaluate(()=>{
   const wrap=relationshipModal();
   wrap.querySelector('#storyFrom').add(new Option('人物一','speaker1',true,true));
   wrap.querySelector('#storyTo').add(new Option('人物二','speaker2',true,true));
  });
  await page.locator('#storyRelationNote').fill('师友');
  await switchBook(page,other);
  await switchBook(page,book);
  await submit(page);
  await unchanged(page,book,other,writes,'#storyRelationNote','师友');
 });
 await test('伏笔正文原句核对中切书，核对完成后不得向新作品提交',async({page,book,setHook})=>{
  const other=await seed('伏笔测试另一本');
  const writes=listen(setHook);
  await page.evaluate(()=>{
   const wrap=foreshadowModal();
   const plot=wrap.querySelector('#storyPlot');
   plot.add(new Option('测试伏笔','samplePlot',true,true));
   wrap.querySelector('#storyForeshadowQuote').value=chapter().body;
   wrap.querySelector('#storyForeshadowNote').value='打开旧箱子';
   const hash=sha256;
   let entered;
   window.storyWaiting=new Promise(done=>{entered=done});
   sha256=async text=>{
    sha256=hash;
    entered();
    await new Promise(done=>{window.continueHash=done});
    return hash(text);
   };
   window.savingStory=wrap.querySelector('[data-ok]').onclick();
   return window.storyWaiting;
  });
  await switchBook(page,other);
  await page.evaluate(()=>{window.continueHash();return window.savingStory});
  await unchanged(page,book,other,writes,'#storyForeshadowNote','打开旧箱子');
 });

 // 两个窗口同时打开同一记录，各自只改一个字段。先保存的内容应保留，
 // 旧窗口随后提交或删除均需重新核对。刷新后仍能正常编辑和删除。
 for(const [kind,label,path,group,field,own,other] of [
  ['Timeline','时间线','timeline','timeline','title','#storyEventTitle','#storyEventSummary'],
  ['Relationship','人物关系','relationships','relationships','relation_type','#storyRelation','#storyRelationNote'],
  ['Foreshadow','伏笔链接','foreshadow-links','foreshadowing','note','#storyForeshadowNote','#storyForeshadowQuote']
 ])await test(label+'双窗修改与删除均核对原值，刷新后允许正常操作',async({page,book})=>{
  const base='/api/story/'+path;
  let row,changed='乙窗已存内容';
  if(kind==='Relationship'){
   const first=await api(book.id,'/api/records',{type:'人物',name:'渡船人'});
   const second=await api(book.id,'/api/records',{type:'人物',name:'守灯人'});
   row=await api(book.id,base,{from_entity_id:first.id,to_entity_id:second.id,relation_type:'朋友',note:'早年相识'});
   await page.reload();await waitEditor(page);
  }else if(kind==='Foreshadow'){
   await openView(page,'plot');
   await page.locator('[data-action="newPlot"]').click();
   await page.locator('#plotText').fill('水下的钥匙');
   await page.locator('.author-form [type=submit]').click();
   await page.locator('.author-form').waitFor({state:'detached'});
   const state=await api(book.id,'/api/state');
   row=await api(book.id,base,{plot_id:state.plot.setup[0].id,chapter_id:book.first,kind:'plant',note:'初次提及'});
   // 乙窗只改原句，不动备注或阶段，校验范围必须包括原句证据。
   changed=state.chapters[0].body;
  }else row=await api(book.id,base,{title:'原始标题',summary:'共同摘要'});
  const peer=await openSibling(page,book);
  const latest=async()=>(await api(book.id,base))[group].find(x=>x.id===row.id);
  const action=(p,verb)=>p.locator('[data-action="'+verb+kind+'"][data-story-id="'+row.id+'"]').first();
  const send=async(p,method)=>{
   const reply=p.waitForResponse(r=>r.url().endsWith(base+'/'+row.id)&&r.request().method()===method);
   if(method==='DELETE'){
    p.once('dialog',d=>d.accept());
    await action(p,'delete').click();
   }else await p.locator('.story-modal [data-ok]').click();
   return (await reply).status();
  };
  for(const p of [page,peer]){
   await openView(p,'story');
   await action(p,'edit').click();
  }
  await page.locator(own).fill('甲窗保留的修改');
  await peer.locator(other).fill(changed);
  assert.equal(await send(peer,'PATCH'),200);
  const after=await latest();
  assert.equal(kind==='Timeline'?after.summary:kind==='Foreshadow'?after.source_quote:after.note,changed);
  assert.equal(await send(page,'PATCH'),409);
  await page.locator('.story-modal .form-error:not(:empty)').waitFor();
  assert.equal(await page.locator(own).inputValue(),'甲窗保留的修改');
  assert.deepEqual(await latest(),after);
  await page.locator('.story-modal [data-close]').click();
  assert.equal(await send(page,'DELETE'),409);
  assert.deepEqual(await latest(),after);
  await page.evaluate(()=>actions.refreshStory(true));
  await action(page,'edit').click();
  assert.equal(await page.locator(other).inputValue(),changed);
  await page.locator(own).fill('核对后的修改');
  assert.equal(await send(page,'PATCH'),200);
  assert.equal((await latest())[field],'核对后的修改');
  await page.locator('.story-modal').waitFor({state:'detached'});
  await page.evaluate(()=>actions.refreshStory(true));
  assert.equal(await send(page,'DELETE'),200);
  assert.equal(await latest(),undefined);
 });

 for(const [action,label] of [['click','按住鼠标后松开'],['move','移开后松开'],['space','按住空格再松开']]){
  await test('故事结构刷新不吞掉新增事件的操作 · '+label,async({page,pause,setHook})=>{
   await openView(page,'story');
   await page.waitForFunction(()=>storyLoaded&&view==='story');
   const hold=pause();
   setHook((route,path)=>path==='/api/story-map'&&hold.intercept(route));
   await page.evaluate(()=>{window.waitingForMap=actions.refreshStory(true)});
   assert.equal((await hold.ready()).status,200);
   const button=page.locator('[data-action="addTimeline"]:visible').first();
   await button.scrollIntoViewIfNeeded();
   await button.evaluate(el=>{window.pressedStory=el});
   const keyboard=action==='space';
   if(keyboard){await button.focus();await page.keyboard.down('Space')}
   else{await button.hover();await page.mouse.down()}
   try{
    hold.release();
    await page.evaluate(async()=>{
     await window.waitingForMap;
     await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    });
    assert.equal(await page.evaluate(()=>window.pressedStory.isConnected),true,'按住的按钮被刷新替换');
    if(action==='move')await page.mouse.move(2,2);
   }finally{
    if(keyboard)await page.keyboard.up('Space');
    else await page.mouse.up();
   }
   await page.waitForFunction(()=>!window.pressedStory.isConnected);
   const dialog=page.locator('.story-modal');
   assert.equal(await dialog.count(),action==='move'?0:1);
   if(action!=='move'){
    await page.locator('#storyEventTitle').fill('原来的操作生效');
    await dialog.locator('[data-close]').click();
   }
  });
 }
});
