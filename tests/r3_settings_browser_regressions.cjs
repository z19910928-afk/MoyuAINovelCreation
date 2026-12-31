'use strict';

const assert=require('node:assert/strict');
const {openView}=require('./_studio_ui_helper.cjs');
const roles='/api/studio/role-routing',assistant='/api/agent-chat/settings';
const showRoles=async page=>{
  await openView(page,'settings');
  await page.locator('#studioRoleRoutingSave').waitFor();
};
const loaded=page=>page.waitForFunction(()=>authorRoleRoutingLoadedFor===JSON.stringify([requestedProject,state.branch_id||'main'])&&authorStudioRoleRouting);
const finish=async (page,gate,path)=>{
  const reply=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===path);
  gate.release();
  await (await reply).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
};

require('./_workspace_cases.cjs')(async({test,seed,switchBook,api,openSibling})=>{
  const voicePath='/api/studio/voice-profile';
  const voiceSample='.studio-voice-modal #voiceSampleText',voiceSave='.studio-voice-modal [data-voice-save]';
  const openVoice=async (p,ready=true)=>{
    await p.locator('.studio-toolbar-more summary').click();
    await p.locator('[data-studio-voice-btn]').click();
    if(ready)await p.locator('.studio-voice-modal [data-style-pick]').first().waitFor();
  };
  const voiceOf=async book=>(await api(book.id,voicePath)).voice_profile;
  const saveVoice=async p=>{
    const done=p.waitForResponse(r=>r.url().endsWith(voicePath)&&r.request().method()==='POST');
    await p.locator(voiceSave).click();
    return (await done).status();
  };
  await test('原书文风窗口切书后不能保存样文或切换新书流派',async({page,book,setHook})=>{
    const other=await seed('另一本书'),posts=[];
    await api(other.id,voicePath,{sample_text:'乙书独有样文'});
    await openVoice(page);
    await page.locator(voiceSample).fill('甲书样文');
    await switchBook(page,other);
    setHook((route,path,req)=>{
      if(path===voicePath&&req.method()==='POST')posts.push(req.headers()['x-moyu-project']);
      return false;
    });
    await page.locator(voiceSave).click();
    await page.locator('.studio-voice-modal [data-style-pick]').first().click();
    assert.equal(await page.locator(voiceSample).inputValue(),'甲书样文');
    assert.match(await page.locator('.studio-voice-modal [data-voice-error]').innerText(),/切换/);
    assert.deepEqual(posts,[]);
    assert.equal((await voiceOf(other)).sample_text,'乙书独有样文');
    assert.equal((await voiceOf(book)).has_row,false);
  });
  await test('文风原档案晚到，保留已填样文及光标，旧笔法要求不丢失',async({page,book,pause,setHook})=>{
    await api(book.id,voicePath,{style_note:'既有笔法',sample_text:'旧样文'});
    const gate=pause();
    setHook((route,path,req)=>path===voicePath&&req.method()==='GET'&&gate.intercept(route));
    try{
      await openVoice(page,false);
      assert.equal((await gate.ready()).status,200);
      await page.locator(voiceSample).fill('输入的新样文');
      await page.locator(voiceSample).evaluate(el=>el.setSelectionRange(1,3));
      assert.ok(await page.locator(voiceSave).isDisabled());
    }finally{gate.release()}
    await page.locator(voiceSave+':enabled').waitFor();
    assert.deepEqual(await page.locator(voiceSample).evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,document.activeElement===el]),['输入的新样文',1,3,true]);
    assert.equal(await page.locator('.studio-voice-modal #voiceStyleNote').inputValue(),'既有笔法');
    assert.equal(await saveVoice(page),200);
    const profile=await voiceOf(book);
    assert.equal(profile.sample_text,'输入的新样文');
    assert.equal(profile.style_note,'既有笔法');
  });
  await test('文风读取失败不空写、不循环，主动重读保留输入，正常流派同步仍可用',async({page,book,setHook})=>{
    await api(book.id,voicePath,{style_note:'上次保存的要求'});
    let reads=0,writes=0;
    setHook(async(route,path,req)=>{
      if(path!==voicePath)return false;
      if(req.method()==='POST'){writes++;return false}
      if(++reads!==1)return false;
      await route.fulfill({status:503,json:{error:'暂时不可用'}});
      return true;
    });
    await openVoice(page,false);
    await page.locator('[data-voice-retry]').waitFor();
    await page.locator(voiceSample).fill('重读不丢失');
    assert.ok(await page.locator(voiceSave).isDisabled());
    assert.equal(reads,1);assert.equal(writes,0);
    await page.locator('[data-voice-retry]').click();
    const pick=page.locator('.studio-voice-modal [data-style-pick]').first();
    const preset=await pick.getAttribute('data-style-pick');
    await pick.click();
    await page.locator(voiceSave+':enabled').waitFor();
    assert.equal(await page.locator(voiceSample).inputValue(),'重读不丢失');
    assert.equal((await voiceOf(book)).preset_id,preset);
    assert.equal(await saveVoice(page),200);
    const saved=await voiceOf(book);
    assert.equal(saved.sample_text,'重读不丢失');
    assert.equal(saved.style_note,'上次保存的要求');
    assert.equal(saved.preset_id,preset);
  });
  await test('双窗修改文风档案，旧版写入被拒，原输入仍可核对',async({page,book})=>{
    const peer=await openSibling(page,book);
    await openVoice(page);
    await openVoice(peer);
    await page.locator(voiceSample).fill('甲窗保留的输入');
    await peer.locator(voiceSample).fill('乙窗已提交的样文');
    assert.equal(await saveVoice(peer),200);
    assert.equal(await saveVoice(page),409);
    assert.equal((await voiceOf(book)).sample_text,'乙窗已提交的样文');
    await page.locator('.studio-voice-modal [data-voice-retry]').waitFor();
    assert.equal(await page.locator(voiceSample).inputValue(),'甲窗保留的输入');
    await page.locator('.studio-voice-modal [data-voice-retry]').click();
    await page.locator(voiceSave+':enabled').waitFor();
    assert.equal(await page.locator(voiceSample).inputValue(),'甲窗保留的输入');
    assert.equal(await page.locator('.studio-voice-modal [data-voice-previous]').textContent(),'乙窗已提交的样文');
    await page.locator(voiceSample).fill('两版已核对');
    assert.equal(await saveVoice(page),200);
    assert.equal((await voiceOf(book)).sample_text,'两版已核对');
  });
  await test('文风保存中可继续输入，旧回执切书后不触发新书读取',async({page,book,pause,setHook})=>{
    const other=await seed('下一书'),gate=pause(),reads=[];
    await openVoice(page);
    await page.locator(voiceSample).fill('第一次文风');
    let pending=gate;
    setHook((route,path,req)=>{
      if(path!==voicePath)return false;
      if(req.method()==='POST')return pending.intercept(route);
      reads.push(req.headers()['x-moyu-project']);
      return false;
    });
    try{
      await page.locator(voiceSave).click();
      assert.equal((await gate.ready()).status,200);
      await page.locator(voiceSample).fill('新输入未提交');
    }finally{gate.release()}
    await page.locator(voiceSave+':enabled').waitFor();
    assert.equal(await page.locator(voiceSample).inputValue(),'新输入未提交');
    assert.equal((await voiceOf(book)).sample_text,'第一次文风');
    pending=pause();
    try{
      await page.locator(voiceSave).click();
      assert.equal((await pending.ready()).status,200);
      await page.locator('.studio-voice-modal [data-close]').click();
      await switchBook(page,other);
      reads.length=0;
    }finally{await finish(page,pending,voicePath)}
    assert.deepEqual(reads,[]);
    assert.equal((await voiceOf(book)).sample_text,'新输入未提交');
    assert.equal((await voiceOf(other)).has_row,false);
  });
  await test('文风档案只读到一部分时禁止提交，修改笔法也不能裁短旧样文或禁词',async({page,book,setHook})=>{
    const sample='旧稿未删'.repeat(900),words=Array.from({length:74},(_,i)=>'原禁词'+i);
    await api(book.id,voicePath,{sample_text:sample,banned_words:words,style_note:'原笔法',anti_ai_enabled:false});
    await page.evaluate(()=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if(String(key).startsWith('moyu.studio.voice.'))throw new Error('此窗口无法写入文风缓存');
        return set.call(this,key,value);
      };
    });
    let partial=true;
    setHook(async(route,path,req)=>{
      if(path!==voicePath||req.method()!=='GET'||!partial)return false;
      partial=false;
      await route.fulfill({status:200,json:{ok:true,voice_profile:{has_row:true,sample_text:'',banned_words:[]}}});
      return true;
    });
    await openVoice(page,false);
    await page.locator('[data-voice-retry]').waitFor();
    assert.ok(await page.locator(voiceSave).isDisabled());
    await page.locator('[data-voice-retry]').click();
    await page.locator(voiceSave+':enabled').waitFor();
    assert.equal(await page.locator('.studio-voice-modal #voiceStyleNote').inputValue(),'原笔法');
    await page.locator('.studio-voice-modal #voiceStyleNote').fill('改用短句');
    assert.equal(await saveVoice(page),200);
    const profile=await voiceOf(book);
    assert.equal(profile.sample_text,sample);
    assert.deepEqual(profile.banned_words,words);
    assert.equal(profile.style_note,'改用短句');
    assert.equal(profile.anti_ai_enabled,false);
  });
  // 使用临时书库的地址和独立的两本书，所有请求只发到本机。
  const statusRoute='/api/ai/status';
  const showStatus=async page=>{
    if(!await page.locator('#workbenchCandidateSection').isVisible()){
      const results=page.locator('[data-right-pane-tab="results"]:visible');
      if(await results.count())await results.first().click();
      const report=page.locator('[data-rail-section="workbenchCandidateSection"]:visible');
      if(await report.count())await report.first().click();
    }
    await page.locator('#aiBadge').waitFor({state:'visible'});
  };
  const values=page=>page.evaluate(()=>({
    badge:document.querySelector('#aiBadge').textContent,
    name:document.querySelector('#workbenchCandidateSection .studio-ed-model-pill').textContent,
    configured:authorAIModelConfigured(),model:aiStatus.model,limit:aiStatus.daily_limit??null
  }));
  const chooseModels=async(page,book)=>{
    const target=await seed('另一套模型的书');
    const local=await page.evaluate(()=>location.origin);
    await api(book.id,'/api/ai/settings',{base_url:local+'/local-only/v1',model:'样书专用模型',daily_limit:11},'PUT');
    await api(target.id,'/api/ai/settings',{base_url:'',model:'另一本书的模型',daily_limit:22},'PUT');
    await page.evaluate(()=>loadAIStatus());
    assert.ok(await page.evaluate(()=>authorAIModelConfigured()&&aiStatus.model==='样书专用模型'&&aiStatus.daily_limit===11));
    return target;
  };
  const secondStatus={badge:'未配置模型',name:'另一本书的模型',configured:false,model:'另一本书的模型',limit:22};
  await test('切书等待模型状态时，清掉原书名称、可用标记和每日限额，读完只显示目标书',async({page,book,pause,setHook})=>{
    const target=await chooseModels(page,book),gate=pause();
    setHook((route,path,req)=>path===statusRoute&&req.headers()['x-moyu-project']===target.id&&gate.intercept(route));
    const opened=switchBook(page,target);
    try{
      assert.equal((await gate.ready()).data.daily_limit,22);
      await showStatus(page);
      assert.deepEqual(await values(page),{badge:'读取中',name:'读取中',configured:false,model:'',limit:null});
    }finally{gate.release();await opened}
    assert.deepEqual(await values(page),secondStatus);
    await page.evaluate(()=>render());
    assert.deepEqual(await values(page),secondStatus);
  });
  await test('读模型返回错误或缺项时不沿用上本书，点重试后回到本书状态并保留原稿',async({page,book,setHook})=>{
    const target=await chooseModels(page,book);
    const before=(await api(target.id,'/api/state')).chapters;
    let reads=0;
    setHook(async(route,path,req)=>{
      if(path!==statusRoute||req.headers()['x-moyu-project']!==target.id)return false;
      if(++reads>2)return false;
      await route.fulfill(reads===1?{status:503,json:{error:'临时不可用'}}:{json:{model:'不完整的回复'}});
      return true;
    });
    await switchBook(page,target);await showStatus(page);
    const retry=page.locator('#aiModelRetry');
    for(const n of [1,2]){
      await retry.waitFor();
      assert.equal(reads,n);
      assert.deepEqual(await values(page),{badge:'读取失败',name:'读取失败',configured:false,model:'',limit:null});
      const response=page.waitForResponse(r=>new URL(r.url()).pathname===statusRoute);
      await retry.click();await (await response).finished();
    }
    await page.waitForFunction(()=>aiStatus.daily_limit===22);
    assert.equal(reads,3);
    assert.deepEqual(await values(page),secondStatus);
    assert.equal(await retry.isVisible(),false);
    assert.deepEqual((await api(target.id,'/api/state')).chapters,before);
  });
  await test('原书的模型查询晚于切书完成，回包不能覆盖新书、改写提示或触发新书用量同步',async({page,book,pause,setHook})=>{
    const target=await chooseModels(page,book),gate=pause();
    const subsequent=[];
    setHook((route,path,req)=>{
      if(path==='/api/studio/model-capabilities')subsequent.push(req.headers()['x-moyu-project']);
      return path===statusRoute&&req.headers()['x-moyu-project']===book.id&&gate.intercept(route);
    });
    await page.evaluate(()=>{window.originalModelQuery=loadAIStatus()});
    try{
      assert.equal((await gate.ready()).data.daily_limit,11);
      await switchBook(page,target);
      await page.evaluate(()=>Promise.allSettled([...authorCapSyncInFlight.values()]));
      assert.deepEqual(await values(page),secondStatus);
      subsequent.length=0;
    }finally{gate.release()}
    await page.evaluate(async()=>{await window.originalModelQuery;await Promise.allSettled([...authorCapSyncInFlight.values()])});
    assert.deepEqual(await values(page),secondStatus);
    assert.deepEqual(subsequent,[]);
  });

  await test('读取模型时转到设置又遇到读取失败，返回审校能重试，成功后显示当前作品',async({page,book,setHook,pause})=>{
    const target=await chooseModels(page,book);
    const gate=pause();
    setHook(async(route,path,req)=>{
      if(req.headers()['x-moyu-project']!==target.id)return false;
      if(path===statusRoute)return gate.intercept(route);
      if(path==='/api/ai/settings'){
        await route.fulfill({status:503,json:{error:'测试中断设置查询'}});
        return true;
      }
      return false;
    });
    const opening=switchBook(page,target);
    try{
      assert.equal((await gate.ready()).status,200);
      await showStatus(page);
      await page.locator('#workbenchCandidateSection [data-workbench-view="settings"]').click();
      await page.locator('#settingsHost [data-author-reload]').waitFor();
    }finally{gate.release();await opening}
    await openView(page,'editor');
    await showStatus(page);
    assert.equal((await values(page)).badge,'读取失败');
    await page.locator('#aiModelRetry').click();
    await page.waitForFunction(()=>aiStatus.daily_limit===22);
    assert.deepEqual(await values(page),secondStatus);
  });

  for(const when of ['点击前','等待时']){
    await test(when+'填写的风格、场景和生成上限在复用本机模型后仍可编辑，原稿不变',async({page,book,pause,setHook})=>{
      const source=await seed('复用连接的来源');
      const base=await page.evaluate(()=>location.origin);
      await api(source.id,'/api/ai/settings',{base_url:base+'/local-sample/v1',model:'临时来源',daily_limit:11},'PUT');
      const gate=pause();
      let sends=0;
      setHook((route,path)=>{
        if(path!=='/api/studio/model-connections/sync-to-project')return false;
        sends++;
        return gate.intercept(route);
      });
      const original=(await api(book.id,'/api/state')).chapters;
      await showRoles(page);
      const reuse=page.locator('[data-quota-reuse-shared]');
      await reuse.waitFor();
      const tone=page.locator('#modelTone');
      const entries=[['#modelTone','听风的声音'],['#modelStyleInstructions','第一段要求。\n保留第二段。'],
        ['#modelDailyLimit','7'],['#modelTemperature','0.3'],['#modelMaxTokens','2456'],
        ['[data-task-row="scene"] [data-task-parameter="temperature"]','0.27']];
      const fill=async()=>{
        await page.locator('#modelTaskSettings,#modelAdvancedParameters').evaluateAll(list=>list.forEach(item=>item.open=true));
        for(const [id,value] of entries)await page.locator(id).fill(value);
        await tone.focus();await tone.evaluate(input=>input.setSelectionRange(1,3));
      };
      if(when==='点击前')await fill();
      await reuse.click();
      try{
        const response=await gate.ready();
        assert.equal(response.status,200);
        assert.equal(response.data.synced,true);
        if(when==='等待时')await fill();
      }finally{gate.release()}
      await page.waitForFunction(()=>aiStatus.configured&&!document.querySelector('[data-quota-reuse-shared]'));
      assert.equal(sends,1);
      for(const [id,value] of entries)assert.equal(await page.locator(id).inputValue(),value);
      if(when==='等待时')assert.ok(await tone.evaluate(el=>document.activeElement===el&&el.selectionStart===1&&el.selectionEnd===3));
      assert.equal(await page.locator('#modelTaskSettings[open],#modelAdvancedParameters[open]').count(),2);
      assert.equal(await page.locator('#modelSettings [type="submit"]').isEnabled(),true);
      assert.deepEqual((await api(book.id,'/api/state')).chapters,original);
    });
  }

  for(const manual of [false,true]){
    await test((manual?'手填 3000':'沿用默认值')+'时选择高上限模型，保留本书输出设置与现场修改',async({page,book,setHook})=>{
      if(manual)await api(book.id,'/api/ai/settings',{parameters:{max_tokens:3000}},'PUT');
      const model='可用的本机模型';
      setHook(async(route,path,req)=>{
        if(path!=='/api/ai/settings'||req.method()!=='GET')return false;
        const reply=await route.fetch(),data=await reply.json();
        const settings=data.settings||data;
        // 使用服务端对本书是否允许自动填入的真实判断，只补入一条模拟已验证的本地连接。
        settings.connections=[{id:'fixture_output',model,verified:true,base_url:new URL(req.url()).origin,
          capabilities:{known:true,context_window:128000,max_output_tokens:64000}}];
        await route.fulfill({response:reply,json:data});
        return true;
      });
      await showRoles(page);
      assert.equal(await page.evaluate(()=>authorSettings.can_auto_set_max_tokens),!manual);
      const select=page.locator('#modelDefault'),limit=page.locator('#modelMaxTokens');
      await select.selectOption('fixture_output');
      assert.equal(await limit.inputValue(),manual?'3000':'64000');
      await page.locator('#modelAdvancedParameters').evaluate(el=>el.open=true);
      await limit.fill('1300');
      await select.selectOption('');
      await select.selectOption('fixture_output');
      assert.equal(await limit.inputValue(),'1300');
    });
  }

  await test('模型设置已落库后刷新，在旧页面取消状态查询时不再读取助手和用量',async({page,book})=>{
    await loaded(page);
    await showRoles(page);
    await page.locator('#modelTone').fill('刷新后回读原风格');
    await page.locator('#modelAdvancedParameters').evaluate(panel=>{panel.open=true});
    await page.locator('#modelMaxTokens').fill('2345');
    await page.evaluate(()=>{
      const original=window.fetch;
      let leaving=false;
      window.addEventListener('beforeunload',()=>{leaving=true});
      window.fetch=(input,options)=>{
        if(leaving&&(!options?.method||options.method==='GET')){
          const url=new URL(input.url||input,location.href);
          const list=JSON.parse(sessionStorage.getItem('oldPageQueries')||'[]');
          list.push(url.pathname);
          sessionStorage.setItem('oldPageQueries',JSON.stringify(list));
        }
        return original(input,options);
      };
    });
    let release;
    const gate=new Promise(resolve=>{release=resolve});
    const path='**/api/ai/status';
    await page.route(path,async route=>{
      const response=await route.fetch();
      await gate;
      await route.fulfill({response}).catch(()=>{}); // 页面刷新时旧请求已被浏览器取消。
    },{times:1});
    const pending=page.waitForRequest(path);
    try{
      await page.locator('#modelSettings [type="submit"]').click();
      await pending;
      assert.equal(await page.evaluate(()=>authorSettings.styles.tone),'刷新后回读原风格');
      // 保存已完成即应记住手动上限，不能依赖随后可能被刷新打断的模型查询。
      assert.equal(await page.evaluate(()=>{
        const id=authorSettings.default_connection_id||authorSettings.model||aiStatus?.model||'';
        return localStorage.getItem(`moyu:auto-cap-synced:${requestedProject}:${id}`);
      }),'manual');
      await page.reload();
    }finally{release()}
    await page.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline);
    assert.equal((await api(book.id,'/api/ai/settings')).settings.styles.tone,'刷新后回读原风格');
    assert.equal((await api(book.id,'/api/ai/settings')).settings.parameters.max_tokens,2345);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('oldPageQueries')||'[]')),[]);
  });
  await test('作者取消离开后可重新保存设置并通知灵感助手',async({page,book})=>{
    await loaded(page);
    await showRoles(page);
    await page.evaluate(()=>{
      const event=new Event('beforeunload',{cancelable:true});
      event.preventDefault();
      window.dispatchEvent(event);
      window.settingsNotices=0;
      window.addEventListener('moyu:main-settings-changed',()=>{window.settingsNotices++});
    });
    await page.locator('#modelTone').fill('取消退出后提交');
    await page.locator('#modelSettings [type="submit"]').click();
    await page.waitForFunction(()=>window.settingsNotices>0);
    assert.equal(await page.evaluate(()=>window.settingsNotices),1);
    assert.equal((await api(book.id,'/api/ai/settings')).settings.styles.tone,'取消退出后提交');
  });
  await test('主模型变更同步到助手时，分工卡只更新一次',async({page,setHook})=>{
    await loaded(page);
    await showRoles(page);
    let gets=0;
    setHook(async(_route,path,req)=>{
      if(path===roles&&req.method()==='GET')gets++;
      return false;
    });
    await page.evaluate(()=>{
      window.dispatchEvent(new CustomEvent('moyu:main-settings-changed',
        {detail:{projectId:requestedProject,branchId:state.branch_id||'main'}}));
    });
    await page.locator('#studioRoleRoutingHost:not([aria-busy]) #studioRoleRoutingSave').waitFor();
    assert.equal(gets,1);
  });

  await test('分工刷新期间点击助手选项不会移位或丢失，收起的分工也不自动展开',async({page,pause,setHook})=>{
    await loaded(page);
    await showRoles(page);
    const host=page.locator('#studioRoleRoutingHost');
    const drawer=host.locator('details.studio-settings-drawer');
    const mode=value=>page.locator(`[name="agentConnectionMode"][value="${value}"]`);
    await mode('independent').check();
    for(const [expanded,value] of [[true,'inherit'],[false,'independent']]){
      if(!expanded)await drawer.locator('summary').click();
      const gate=pause();
      setHook(async(route,path,req)=>path===roles&&req.method()==='GET'&&gate.intercept(route));
      const before=await host.boundingBox();
      await page.evaluate(()=>window.dispatchEvent(new CustomEvent('moyu:main-settings-changed')));
      assert.equal((await gate.ready()).status,200);
      const control=mode(value);
      assert.equal(await control.isChecked(),false);
      await control.scrollIntoViewIfNeeded();
      const rect=await control.boundingBox();
      await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
      await page.mouse.down();
      gate.release();
      await page.locator('#studioRoleRoutingHost:not([aria-busy]) #studioRoleRoutingCard').waitFor({state:'attached'});
      const after=await control.boundingBox();
      await page.mouse.up();
      assert.equal(await control.isChecked(),true);
      assert.ok(Math.abs(after.y-rect.y)<2,'助手单选框在鼠标按下和松开之间移位');
      assert.ok(Math.abs((await host.boundingBox()).height-before.height)<2,'分工区高度发生变化');
      assert.equal(await drawer.evaluate(el=>el.open),expanded);
    }
  });

  await test('旧书助手的保存回执不改变新书模型及分工卡',async({page,book,pause,setHook})=>{
    const next=await seed('模型分工另一部作品');
    await loaded(page);
    const oldSave=pause(),newRoles=pause();
    let openingNewRoles=false;
    setHook(async(route,path,req)=>{
      const pid=req.headers()['x-moyu-project'];
      if(path===roles&&pid===next.id&&req.method()==='GET'&&openingNewRoles)return newRoles.intercept(route);
      if(pid!==book.id)return false;
      // 用临时标识代替已验证的外部模型。清空选择时真实提交“继承主模型”。
      if(req.method()==='GET'&&path===assistant){
        const response=await route.fetch();
        await route.fulfill({response,json:{settings:{mode:'library',connection_id:'test-connection'}}});
        return true;
      }
      if(req.method()==='POST'&&path===assistant)return oldSave.intercept(route);
      if(req.method()==='POST'&&path===roles){
        const response=await route.fetch(),body=await response.json();
        body.settings.default_connection_id='only-first-book';
        await route.fulfill({response,json:body});
        return true;
      }
      return false;
    });
    await showRoles(page);
    await page.locator('#studioRoleInspiration').selectOption('');
    await page.locator('#studioRoleRoutingSave').click();
    assert.equal((await oldSave.ready()).status,200);
    await switchBook(page,next);
    await loaded(page);
    openingNewRoles=true;
    await openView(page,'settings');
    assert.equal((await newRoles.ready()).status,200);
    const before=await page.evaluate(()=>authorSettings?.default_connection_id);
    await finish(page,oldSave,assistant);
    assert.equal(await page.evaluate(()=>authorSettings?.default_connection_id),before);
    newRoles.release();
    await page.locator('#studioRoleRoutingSave').waitFor();
    assert.equal(await page.evaluate(()=>requestedProject),next.id);
    assert.equal((await api(book.id,assistant)).settings.mode,'inherit');
  });

  await test('自动返修轮数的旧回执不能改写另一部作品',async({page,book,pause,setHook})=>{
    const next=await seed('自动返修另一部作品');
    await api(next.id,roles,{auto_revise_rounds:2});
    await loaded(page);
    const gate=pause();
    setHook(async(route,path,req)=>path===roles&&req.method()==='POST'&&gate.intercept(route));
    await page.locator('#studioAutoReviseSelect').selectOption('0',{force:true});
    assert.equal((await gate.ready()).status,200);
    await switchBook(page,next);
    await loaded(page);
    assert.equal(await page.evaluate(()=>authorStudioRoleRouting.auto_revise_rounds),2);
    await finish(page,gate,roles);
    assert.equal(await page.evaluate(()=>authorStudioRoleRouting.auto_revise_rounds),2);
    assert.equal(await page.locator('#studioAutoReviseSelect').inputValue(),'2');
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,0);
    assert.equal((await api(next.id,roles)).role_routing.auto_revise_rounds,2);
  });

  await test('旧作品和分支的设置通知不会重建当前分工卡',async({page})=>{
    await loaded(page);
    await showRoles(page);
    await page.locator('#studioRolePassScore').selectOption('85');
    const unchanged=await page.evaluate(async()=>{
      const host=document.querySelector('#studioRolePassScore');
      for(const detail of [{projectId:'elsewhere'},{projectId:requestedProject,branchId:'old-branch'}]){
        for(const event of ['moyu:main-settings-changed','moyu:agent-settings-changed']){
          window.dispatchEvent(new CustomEvent(event,{detail}));
        }
      }
      await Promise.resolve();
      return host.isConnected&&host.value==='85';
    });
    assert.equal(unchanged,true);
  });

  await test('返修轮数写入失败会撤销显示，重新提交后才生效',async({page,book,setHook})=>{
    await loaded(page);
    const select=page.locator('#studioAutoReviseSelect');
    const before=(await api(book.id,roles)).role_routing.auto_revise_rounds;
    const after=before===2?0:2;
    let reject=true;
    setHook(async(route,path,req)=>{
      if(!reject||path!==roles||req.method()!=='POST')return false;
      reject=false;
      await route.fulfill({status:409,json:{error:'模拟服务暂时无法写入'}});
      return true;
    });
    await select.selectOption(String(after),{force:true});
    await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('返修轮数未能保存'));
    assert.equal(await select.inputValue(),String(before));
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,before);
    await select.selectOption(String(after),{force:true});
    await page.waitForFunction(n=>authorStudioRoleRouting.auto_revise_rounds===n,after);
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,after);
    assert.equal(await select.inputValue(),String(after));
  });

  await test('同书切章保留返修轮数',async({page,book,pause,setHook})=>{
    await loaded(page);
    const gate=pause();
    setHook(async(route,path,req)=>path===roles&&req.method()==='POST'&&gate.intercept(route));
    await page.locator('#studioAutoReviseSelect').selectOption('0',{force:true});
    assert.equal((await gate.ready()).status,200);
    await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').click();
    await page.waitForFunction(id=>activeChapter===id,book.second);
    await finish(page,gate,roles);
    assert.equal(await page.evaluate(()=>authorStudioRoleRouting.auto_revise_rounds),0);
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,0);
    assert.equal(await page.locator('#studioAutoReviseSelect').inputValue(),'0');
  });

  await test('同书切章提交第二次返修轮数，旧回执不应覆盖',async({page,book,pause,setHook})=>{
    await loaded(page);
    const gate=pause();
    setHook(async(route,path,req)=>path===roles&&req.method()==='POST'&&gate.intercept(route));
    await page.locator('#studioAutoReviseSelect').selectOption('0',{force:true});
    assert.equal((await gate.ready()).status,200);
    await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').click();
    await page.waitForFunction(id=>activeChapter===id,book.second);
    await page.locator('#studioAutoReviseSelect').selectOption('2',{force:true});
    await page.waitForFunction(()=>authorStudioRoleRouting.auto_revise_rounds===2);
    await finish(page,gate,roles);
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,2);
    assert.equal(await page.evaluate(()=>authorStudioRoleRouting.auto_revise_rounds),2);
    assert.equal(await page.locator('#studioAutoReviseSelect').inputValue(),'2');
  });

  await test('按住清除按钮时顶部用量返回，不误移到别的用途',async({page,book,pause,setHook})=>{
    await api(book.id,'/api/ai/settings',{task_parameters:{
      scene:{temperature:0.3,max_tokens:1120},outline:{temperature:0.4}
    }},'PUT');
    const quota=pause();
    setHook(async(route,path,req)=>path==='/api/ai/quota'&&req.method()==='GET'&&quota.intercept(route));
    await openView(page,'settings');
    await page.locator('#modelSettings').waitFor();
    await page.locator('#modelTaskSettings,#modelAdvancedParameters').evaluateAll(items=>items.forEach(i=>i.open=true));
    assert.equal((await quota.ready()).status,200);
    const button=page.locator('[data-task-clear="scene"]');
    await button.scrollIntoViewIfNeeded();
    const before=await button.boundingBox();
    await page.mouse.move(before.x+before.width/2,before.y+before.height/2);
    await page.mouse.down();
    try{
      quota.release();
      await page.locator('#studioSettingsQuotaHost #studioQuotaCard').waitFor();
      const after=await button.boundingBox();
      assert.ok(Math.abs(after.y-before.y)<2,'用量信息将正在点击的按钮移走');
    }finally{await page.mouse.up()}
    const value=task=>page.locator('[data-task-row="'+task+'"] [data-task-parameter="temperature"]').inputValue();
    assert.equal(await value('scene'),'');
    assert.equal(await value('outline'),'0.4');
  });

  const cap='/api/studio/model-capabilities';
  for(const mode of ['1M','拉满'])await test(mode+' 设置回执不改变新书的输出上限',async({page,book,pause,setHook})=>{
    const next=await seed('单独设置输出上限的新书');
    await api(book.id,'/api/ai/settings',{parameters:{max_tokens:5000}},'PUT');
    await api(next.id,'/api/ai/settings',{parameters:{max_tokens:1234}},'PUT');
    const gate=pause();
    setHook(async(route,path,req)=>path===cap+'/sync'&&req.postDataJSON()?.force&&gate.intercept(route));
    await openView(page,'settings');
    await page.locator(mode==='1M'?'[data-cap-custom-ctx="1000000"]':'[data-cap-sync-max]').click();
    const first=await gate.ready();
    assert.equal(first.status,200);
    assert.notEqual(first.data.settings.parameters.max_tokens,1234);
    await switchBook(page,next);
    await openView(page,'settings');
    const limit=page.locator('#modelMaxTokens');
    assert.equal(await limit.inputValue(),'1234');
    await finish(page,gate,cap+'/sync');
    assert.equal(await limit.inputValue(),'1234');
    assert.equal((await api(next.id,'/api/ai/settings')).settings.parameters.max_tokens,1234);
  });

  await test('旧书模型能力晚到时不会触发向新书同步',async({page,book,pause,setHook})=>{
    const next=await seed('等待读取模型能力的新书');
    const gate=pause(),writes=[];
    await page.waitForFunction(()=>authorCapSyncInFlight.size===0);
    setHook(async(route,path,req)=>{
      const pid=req.headers()['x-moyu-project'];
      if(path===cap&&pid===book.id)return gate.intercept(route,{json:{
        model_capabilities:{known:true,max_output_tokens:8192},parameters:{max_tokens:3000}
      }});
      if(path===cap+'/sync'){
        writes.push(pid);
        await route.fulfill({status:200,json:{}});
        return true;
      }
      return false;
    });
    await page.evaluate(()=>{window.heldModelRead=authorAutoSyncModelCapabilities()});
    assert.equal((await gate.ready()).status,200);
    await switchBook(page,next);
    gate.release();
    await page.evaluate(()=>window.heldModelRead);
    assert.deepEqual(writes,[]);
  });

  await test('另一本书可复用模型时，按住新增模型收到用量，原处松开能编辑新连接',async({page,pause,setHook})=>{
    await page.setViewportSize({width:1280,height:875});
    const quota=pause();
    setHook(async(route,path)=>{
      if(path==='/api/ai/quota')return quota.intercept(route);
      if(path==='/api/studio/model-connections/shared-summary'){
        await route.fulfill({json:{has_shared_models:true,default_model:'本机已有的模型名称'.repeat(5)}});
        return true;
      }
      return false;
    });
    await showRoles(page);
    assert.equal((await quota.ready()).status,200);
    const button=page.locator('#connectionAdd');
    await button.hover();
    const before=await button.boundingBox();
    await page.mouse.down();
    try{
      quota.release();
      await page.locator('#studioSettingsQuotaHost [data-quota-reuse-shared]').waitFor();
      assert.deepEqual(await button.boundingBox(),before);
    }finally{await page.mouse.up()}
    await page.locator('#connectionDialog[open]').waitFor();
    assert.equal(await page.locator('#connectionEditorHeading').textContent(),'新增模型');
  });

  for(const width of [320,390,621,699]){
    await test(width+' 像素 · 任务页能读用量，助手开合保留文字且任务列表不被推走',async({page,pause,setHook})=>{
      await page.setViewportSize({width,height:940});
      const quota=pause();
      setHook((route,path)=>path==='/api/ai/quota'&&quota.intercept(route,{json:{used_runs:12345678,used_tokens:1234567890}}));
      await openView(page,'tasks');
      assert.equal((await quota.ready()).status,200);
      const card=page.locator('#studioTasksQuotaHost');
      const top=await card.boundingBox();
      quota.release();
      await card.locator('#studioQuotaCard').waitFor();
      assert.ok(Math.abs(top.height-(await card.boundingBox()).height)<2);
      assert.match(await card.textContent(),/12345678/);
      assert.ok(await card.locator('.studio-quota-strip-row').evaluate(el=>el.clientWidth>=210&&el.scrollWidth<=el.clientWidth+1));
      assert.equal(await card.locator('[data-quota-reuse-shared]').count(),0);
      const open=page.locator('[data-right-pane-reopen]');
      const close=page.locator('#agentChat [data-right-pane-collapse]');
      await open.click();
      const input=page.locator('#agentChatInput');
      await input.fill('只留在任务页面的临时草稿');
      await close.click();
      await open.click();
      assert.equal(await input.inputValue(),'只留在任务页面的临时草稿');
      await close.click();
      assert.ok(await open.isVisible());
      await page.locator('[data-action="refreshTasks"]').click();
    });
  }

  for(const width of [320,390,700,1440])for(const mode of ['长内容','用量不可用']){
    await test(width+' 像素 · '+mode+'时设置和助手仍可操作',async({page,book,pause,setHook})=>{
      const mobile=width<700;
      const unavailable=mode==='用量不可用';
      const longName='写作模型连接号'.repeat(18);
      const quota=pause();
      const failure={status:503,json:{error:'本机用量暂时不可用'}};
      await api(book.id,'/api/ai/settings',{task_parameters:{scene:{temperature:0.3}}},'PUT');
      await page.setViewportSize({width,height:mobile?844:900});
      setHook(async(route,path)=>{
        if(path==='/api/ai/quota')return quota.intercept(route,unavailable?failure:
          {json:{used_runs:12345678,used_tokens:1234567890,reasoning_tokens:12345678}});
        if(unavailable&&path==='/api/studio/ai-activity'){
          await route.fulfill(failure);
          return true;
        }
        if(!unavailable&&path==='/api/studio/role-routing'){
          const response=await route.fetch(),body=await response.json();
          body.default_model=longName;
          body.connections=[{id:'fixture',name:longName,model:longName,verified:true}];
          await route.fulfill({response,json:body});
          return true;
        }
        return false;
      });
      await showRoles(page);
      await quota.ready();
      const card=page.locator('#studioSettingsQuotaHost');
      const before=await card.boundingBox();
      quota.release();
      await page.locator('#studioSettingsQuotaHost #studioQuotaCard').waitFor();
      const after=await card.boundingBox();
      if(unavailable)assert.match(await card.textContent(),/用量暂时不可用/);
      assert.ok(Math.abs(before.height-after.height)<2,'用量区在加载后改变高度');
      const form=page.locator('#modelSettings');
      const box=await form.boundingBox();
      assert.ok(box.x>=0&&box.x+box.width<=width+1);
      await page.locator('#modelTaskSettings').evaluate(e=>e.open=true);
      const clear=page.locator('[data-task-clear="scene"]');
      await clear.evaluate(e=>e.scrollIntoView({block:'center'}));
      await clear.click();
      assert.equal(await page.locator('[data-task-row="scene"] [data-task-parameter="temperature"]').inputValue(),'');
      if(!mobile)return;
      const reopen=page.locator('[data-right-pane-reopen]');
      const close=page.locator('#agentChat [data-right-pane-collapse]');
      await reopen.click();
      await close.waitFor();
      const chat=page.locator('#agentChatInput');
      const field=await chat.boundingBox();
      assert.ok(field.y>=0&&field.y+field.height<=844&&field.x+field.width<=width+1);
      await chat.fill('助手的未发送文字');
      await close.click();
      await reopen.click();
      assert.equal(await chat.inputValue(),'助手的未发送文字');
      await close.click();
      assert.ok(await reopen.isVisible());
    });
  }

  const updateStatus='/api/studio/app-update/status',updateCheck='/api/studio/app-update/check';
  const release=tag=>({desktop:false,supported:true,current_version:'0.1.16',state:'available',latest_tag:tag});
  const showUpdate=async page=>{
    await showRoles(page);
    const card=page.locator('#studioAppUpdateHost');
    const button=card.locator('[data-upd-check]');
    await button.waitFor();
    return {card,button};
  };

  for(const failure of ['断线','503','旧版本与错误同时返回']){
    await test('检查更新遇到'+failure+'，保留上次版本且可在原处重试',async({page,setHook})=>{
      let checks=0;
      setHook(async(route,path)=>{
        if(path===updateStatus)await route.fulfill({json:release('v0.1.17')});
        else if(path===updateCheck){
          checks++;
          if(checks>1)await route.fulfill({json:release('v0.1.18')});
          else if(failure==='断线')await route.abort('failed');
          else if(failure==='503')await route.fulfill({status:503,json:{error:'本机服务不可用'}});
          else await route.fulfill({json:{...release('v0.1.17'),error:'未能连接到发布页'}});
        }else return false;
        return true;
      });
      const {card,button}=await showUpdate(page);
      await button.click();
      await card.locator('.form-error').waitFor();
      assert.equal(checks,1);
      assert.match(await card.locator('.studio-upd-state-pill').textContent(),/未完成/);
      assert.match(await card.locator('.studio-upd-meta').textContent(),/v0\.1\.17/);
      assert.ok(await button.isEnabled());
      await button.click();
      await card.locator('.studio-upd-state-pill').filter({hasText:'v0.1.18'}).waitFor();
      assert.equal(checks,2);
      assert.equal(await card.locator('.form-error').count(),0);
    });
  }

  for(const action of ['手动检查','重新读取']){
    await test('版本状态读取迟到不能覆盖'+action+'得到的新结果',async({page,pause,setHook})=>{
      const old=pause();
      let holdNext=false,updated=false;
      setHook(async(route,path,req)=>{
        if(path!==updateStatus&&path!==updateCheck)return false;
        // 只有本机状态读取可以交给测试服务，检查版本的请求一律本地模拟。
        if(holdNext&&path===updateStatus&&req.method()==='GET'){
          holdNext=false;
          return old.intercept(route,{json:release('v0.1.16')});
        }
        await route.fulfill({json:release(updated?'v0.1.18':'v0.1.17')});
        return true;
      });
      const {card,button}=await showUpdate(page);
      const badge=card.locator('.studio-upd-state-pill');
      holdNext=true;
      try{
        await page.evaluate(()=>{window.pendingUpdateRead=MoyuStudioAppUpdater.fetchStatus()});
        await old.ready();
        updated=true;
        if(action==='手动检查')await button.click();
        else await page.evaluate(()=>MoyuStudioAppUpdater.fetchStatus());
        await badge.filter({hasText:'v0.1.18'}).waitFor();
      }finally{old.release()}
      await page.evaluate(()=>window.pendingUpdateRead);
      assert.match(await badge.textContent(),/v0\.1\.18/);
      assert.ok(await button.isEnabled());
    });
  }

  for(const [width,action] of [[1440,'按住'],[390,'移开'],[320,'读取失败'],[1440,'竖屏悬停'],[1440,'连接晚到'],[390,'连接失败']]){
    const main=action.startsWith('连接');
    const tall=action==='竖屏悬停';
    await test(width+' 像素 · 首次读取设置时'+action+'，保留助手选项位置和手写草稿',async({page,pause,setHook,book})=>{
      await loaded(page);
      await page.setViewportSize({width,height:tall?2560:844});
      const gate=pause(),failure=action.endsWith('失败');
      setHook((route,path,request)=>path===(main?'/api/ai/settings':roles)&&request.method()==='GET'&&gate.intercept(route,
        failure?{status:503,json:{error:'暂时无法读取模型信息，请先核对工作区连接后再重试。'}}:{}));
      await openView(page,'settings');
      assert.equal((await gate.ready()).status,200);
      await page.locator('[name="agentConnectionMode"][value="independent"]').check();
      await page.locator('#agentModel').fill('未保存的手写模型');
      await page.locator('#agentModel').press('Escape');
      await page.locator('.agent-settings-compatibility summary').click();
      const box=page.locator('#agentIncludeUsage');
      await box.check();
      const field=failure?page.locator('#agentUserAgent'):box;
      if(failure){
        await field.fill('AuthorNote');
        await field.evaluate(el=>el.setSelectionRange(2,6));
      }
      if(tall){
        await page.locator('#main').evaluate(el=>el.scrollTop=0);
        assert.equal(await page.locator('#main').evaluate(el=>el.scrollTop),0);
      }else await field.evaluate(el=>el.scrollIntoView({block:'center'}));
      const before=await field.boundingBox();
      const handle=await field.elementHandle();
      await page.mouse.move(before.x+before.width/2,before.y+before.height/2);
      if(!failure&&!tall)await page.mouse.down();
      try{
        gate.release();
        if(failure&&main)await page.locator('#settingsHost [data-author-reload]').waitFor();
        else await page.locator('#studioRoleRoutingHost:not([aria-busy]) '+(failure?'[role="alert"]':'#studioRoleRoutingCard')).waitFor();
        const after=await field.boundingBox();
        assert.ok(Math.abs(after.y-before.y)<2,'设置回执移走了正在操作的控件');
        assert.equal(await field.evaluate((el,original)=>el===original,handle),true);
        if(action==='移开')await page.mouse.move(5,5);
        if(tall)await page.mouse.click(before.x+before.width/2,before.y+before.height/2);
      }finally{if(!failure&&!tall)await page.mouse.up()}
      assert.equal(await box.isChecked(),failure||action==='移开');
      if(failure){
        assert.deepEqual(await field.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd]),
          [true,'AuthorNote',2,6]);
      }
      assert.equal(await page.locator('#agentModel').inputValue(),'未保存的手写模型');
      assert.equal(await page.locator('#agentConnectionSave').isDisabled(),true);
      assert.equal((await api(book.id,assistant)).settings.mode,'inherit');
    });
  }

  // 独立比较当前选项、提交时的值和书库读回结果，界面提示本身不能作为保存成功的凭据。
  const readyRoles=async page=>{
    await loaded(page);
    await showRoles(page);
    await page.locator('#studioRoleRoutingHost:not([aria-busy]) #studioRoleRoutingSave').waitFor();
    const score=page.locator('#studioRolePassScore'),save=page.locator('#studioRoleRoutingSave');
    const status=page.locator('#studioRoleRoutingStatus');
    const refresh=async (trigger=()=>save.click())=>{
      const card=await page.locator('#studioRoleRoutingCard').elementHandle();
      await trigger();
      await page.waitForFunction(old=>!old.isConnected,card);
      await page.locator('#studioRoleRoutingHost:not([aria-busy]) #studioRoleRoutingSave').waitFor();
    };
    return {score,save,status,refresh};
  };
  const storedScore=async book=>(await api(book.id,roles)).role_routing.pass_score;
  await test('助手保存时保留总编未提交的签发线，主模型刷新也不改写草稿',async({page,book})=>{
    const {score,status,refresh}=await readyRoles(page);
    await score.selectOption('85');
    await refresh(()=>page.locator('#agentConnectionSave').click());
    assert.equal(await score.inputValue(),'85');
    assert.equal(await storedScore(book),80);
    assert.match(await status.innerText(),/尚未保存/);
    await score.focus();
    await refresh(()=>page.evaluate(()=>window.dispatchEvent(new CustomEvent('moyu:main-settings-changed'))));
    assert.equal(await score.evaluate(el=>el===document.activeElement),true);
    assert.equal(await score.inputValue(),'85');
    assert.equal(await storedScore(book),80);
    assert.match(await status.innerText(),/尚未保存/);
  });

  for(const next of ['90','80']){
    await test('签发线提交 85 分后改为 '+next+' 分，迟到的确认不能替作者保存或还原',async({page,book,pause,setHook})=>{
      const {score,save,status,refresh}=await readyRoles(page);
      const posts=[],gate=pause();
      setHook((route,path,req)=>{
        if(path!==roles||req.method()!=='POST')return false;
        posts.push(req.postDataJSON());return gate.intercept(route);
      });
      await score.selectOption('85');
      await refresh(async()=>{
        try{
          await save.click();
          assert.equal((await gate.ready()).status,200);
          assert.equal(await save.isDisabled(),true);
          await score.selectOption(next);
          assert.match(await status.innerText(),/尚未保存/);
        }finally{gate.release()}
      });
      assert.deepEqual(posts,[{pass_score:85,expected_values:{pass_score:80}}]);
      assert.equal(await score.inputValue(),next);
      assert.equal(await storedScore(book),85);
      assert.match(await status.innerText(),/尚未保存/);
      assert.doesNotMatch(await status.innerText(),/已保存/);
      await refresh();
      assert.deepEqual(posts[1],{pass_score:Number(next),expected_values:{pass_score:85}});
      assert.equal(await storedScore(book),Number(next));
      assert.match(await status.innerText(),/已保存/);
    });
  }

  await test('分工保存后暂时读不到结果时保留选择，重试不会吞掉其间调整',async({page,book,setHook})=>{
    const {score,save,status,refresh}=await readyRoles(page);
    let once=true;
    setHook(async(route,path,req)=>{
      if(!once||path!==roles||req.method()!=='GET')return false;
      once=false;
      await route.fulfill({status:503,json:{error:'书库暂时不可读'}});
      return true;
    });
    await score.selectOption('85');
    await save.click();
    const retry=page.locator('[data-role-retry]');
    await retry.waitFor();
    assert.equal(await save.isDisabled(),true);
    assert.match(await status.innerText(),/回读失败/);
    assert.equal(await storedScore(book),85);
    await score.selectOption('90');
    await refresh(()=>retry.click());
    assert.equal(await score.inputValue(),'90');
    assert.match(await status.innerText(),/尚未保存/);
    assert.equal(await storedScore(book),85);
    await refresh();
    assert.equal(await storedScore(book),90);
  });

  for(const removed of [false,true]){
    await test('手选岗位连接在保存前被'+(removed?'删除':'同编号替换')+'，提示重选并保留其它修改',async({page,setHook,book})=>{
      await loaded(page);
      let changed=false;
      const posts=[];
      setHook(async(route,path,req)=>{
        if(path!==roles)return false;
        if(req.method()==='GET'){
          const response=await route.fetch(),body=await response.json();
          body.connections=removed&&changed?[]:[{id:'mock-local',verified:true,name:'虚拟连接',model:'local',revision:changed?2:1}];
          await route.fulfill({response,json:body});return true;
        }
        posts.push(req.postDataJSON());
        if(posts.length!==1)return false;
        changed=true;
        await route.fulfill({status:409,json:{error:'所选模型连接已变更或不再可用'}});
        return true;
      });
      const {score,save,status,refresh}=await readyRoles(page);
      const writer=page.locator('#studioRoleWriter');
      await score.selectOption('85');
      await writer.selectOption('mock-local');
      await refresh();
      assert.deepEqual(posts,[{writer_connection_id:'mock-local',pass_score:85,
        expected_values:{writer_connection_id:'',pass_score:80},expected_connection_revisions:{'mock-local':1}}]);
      assert.equal(await score.inputValue(),'85');
      assert.equal(await save.isDisabled(),true);
      assert.match(await status.innerText(),/重新选择/);
      assert.match(await writer.locator('option:checked').innerText(),/重新选择/);
      await writer.selectOption('');
      await refresh();
      assert.deepEqual(posts[1],{pass_score:85,expected_values:{pass_score:80}});
      assert.equal(await storedScore(book),85);
    });
  }

  await test('旧分工引用失效编号，修改分数不会写回，作者显式清空才提交空字符串',async({page,setHook,book})=>{
    await loaded(page);
    const posts=[];
    setHook(async(route,path,req)=>{
      if(path!==roles)return false;
      if(req.method()==='GET'){
        const response=await route.fetch(),body=await response.json();
        if(posts.length<2)body.role_routing.writer_connection_id='missing';
        await route.fulfill({response,json:body});return true;
      }
      posts.push(req.postDataJSON());
      if(posts.length!==2)return false;
      await route.fulfill({status:409,json:{error:'连接已移除，请核对分工'}});
      return true;
    });
    const {score,refresh}=await readyRoles(page);
    const writer=page.locator('#studioRoleWriter');
    assert.equal(await writer.inputValue(),'missing');
    await score.selectOption('85');
    await refresh();
    assert.deepEqual(posts[0],{pass_score:85,expected_values:{pass_score:80}});
    assert.equal(await storedScore(book),85);
    await writer.selectOption('');
    await refresh();
    assert.deepEqual(posts[1],{writer_connection_id:'',expected_values:{writer_connection_id:'missing'}});
    assert.equal(await writer.inputValue(),'');
  });

  await test('另一个窗口先修改签发线时拒绝旧提交，核对最新分数后允许重试',async({page,book,setHook})=>{
    const {score,status,refresh}=await readyRoles(page);
    await score.selectOption('85');
    await api(book.id,roles,{pass_score:90,auto_revise_rounds:2});
    const posts=[];
    setHook((route,path,req)=>{
      if(path===roles&&req.method()==='POST')posts.push(req.postDataJSON());
      return false;
    });
    const conflict=page.waitForResponse(r=>r.url().endsWith(roles)&&r.request().method()==='POST');
    await refresh();
    assert.equal((await conflict).status(),409);
    assert.equal(await score.inputValue(),'85');
    assert.equal(await storedScore(book),90);
    assert.equal(await page.locator('#studioRoleAutoRevise').inputValue(),'2');
    assert.match(await status.innerText(),/其他窗口/);
    await refresh();
    assert.deepEqual(posts,[{pass_score:85,expected_values:{pass_score:80}},{pass_score:85,expected_values:{pass_score:90}}]);
    const {role_routing}=await api(book.id,roles);
    assert.equal(role_routing.pass_score,85);
    assert.equal(role_routing.auto_revise_rounds,2);
    assert.match(await status.innerText(),/已保存/);
  });

  await test('提交后又有另一窗口修改，作者可单独采用书库中的签发线',async({page,book,pause,setHook})=>{
    const {score,save,status,refresh}=await readyRoles(page);
    const gate=pause();
    setHook((route,path,req)=>path===roles&&req.method()==='POST'&&gate.intercept(route));
    await score.selectOption('85');
    await refresh(async()=>{
      try{
        await save.click();
        assert.equal((await gate.ready()).status,200);
        await api(book.id,roles,{pass_score:90});
        await page.locator('#studioRoleAutoRevise').selectOption('2');
      }finally{gate.release()}
    });
    assert.equal(await score.inputValue(),'85');
    assert.equal(await storedScore(book),90);
    assert.match(await status.innerText(),/90 分及格/);
    assert.doesNotMatch(await status.innerText(),/已保存/);
    await page.locator('[data-role-accept]').click();
    assert.equal(await score.inputValue(),'90');
    assert.equal(await page.locator('#studioRoleAutoRevise').inputValue(),'2');
    assert.match(await status.innerText(),/尚未保存/);
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,1);
    await refresh();
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,2);
  });

  for(const supported of [false,true]){
    await test((supported?'新版':'旧版')+'助手分工保存前连接已变更，阻止把原选择写回，保留下方手填模型',async({page,book,setHook})=>{
      await loaded(page);
      let changed=false;
      const posts=[],agentPosts=[];
      setHook(async(route,path,req)=>{
        if(path!==roles&&path!==assistant)return false;
        if(req.method()==='GET'){
          const response=await route.fetch(),body=await response.json();
          const connections=[{id:'edition',revision:changed?3:2,model:changed?'local-b':'local-a',name:'临时',verified:true}];
          if(path===roles){
            body.connections=connections;
            body.supports_agent_preconditions=supported;
          }else{
            body.settings.connection_id='earlier-choice';
            body.settings.available_connections=connections;
          }
          await route.fulfill({response,json:body});return true;
        }
        if(path===roles){
          posts.push(req.postDataJSON());changed=true;
          return false;
        }
        agentPosts.push(req.postDataJSON());
        await route.fulfill({status:409,json:{error:'灵感助手连接有变化'}});
        return true;
      });
      const {save,status,refresh}=await readyRoles(page);
      await page.locator('[name="agentConnectionMode"][value="independent"]').check();
      await page.locator('#agentModel').fill('未提交的助手模型');
      await page.locator('#agentModel').press('Escape');
      await page.locator('#studioRoleInspiration').selectOption('edition');
      await refresh();
      assert.deepEqual(posts,[{}]);
      assert.deepEqual(agentPosts,supported?[{mode:'library',connection_id:'edition',expected_mode:'inherit',
        expected_connection_id:'',expected_connection_revision:2}]:[]);
      assert.equal(await save.isDisabled(),true);
      assert.match(await status.innerText(),/重新选择/);
      assert.equal(await page.locator('#agentModel').inputValue(),'未提交的助手模型');
      assert.equal((await api(book.id,assistant)).settings.mode,'inherit');
    });
  }

  await test('顶部返修轮数发现其它窗口的改动后取最新值，作者重选时只提交这一项',async({page,book,setHook})=>{
    await loaded(page);
    const posts=[];
    setHook((route,path,req)=>{
      if(path===roles&&req.method()==='POST')posts.push(req.postDataJSON());
      return false;
    });
    const field=page.locator('#studioAutoReviseSelect');
    await api(book.id,roles,{auto_revise_rounds:2,pass_score:90});
    await field.selectOption('0',{force:true});
    await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('书库最新轮数'));
    assert.deepEqual(posts,[]);
    assert.equal(await field.inputValue(),'2');
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,2);
    await field.selectOption('0',{force:true});
    await page.waitForFunction(()=>authorStudioRoleRouting.auto_revise_rounds===0);
    assert.deepEqual(posts,[{auto_revise_rounds:0,expected_values:{auto_revise_rounds:2}}]);
    assert.equal(await storedScore(book),90);
  });

  await test('顶部返修轮数提交途中发生冲突，拒绝写入后重读书库，并允许重试',async({page,book,setHook})=>{
    await loaded(page);
    const posts=[];
    let reads=0;
    setHook(async(route,path,req)=>{
      if(path!==roles)return false;
      if(req.method()==='GET')reads++;
      else{
        posts.push(req.postDataJSON());
        if(posts.length===1)await api(book.id,roles,{auto_revise_rounds:2});
      }
      return false;
    });
    const field=page.locator('#studioAutoReviseSelect');
    const conflict=page.waitForResponse(r=>r.url().endsWith(roles)&&r.request().method()==='POST');
    await field.selectOption('0',{force:true});
    assert.equal((await conflict).status(),409);
    await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('书库最新轮数'));
    assert.equal(reads,2);
    assert.equal(await field.inputValue(),'2');
    assert.equal(await field.isEnabled(),true);
    assert.equal(await page.evaluate(()=>authorStudioRoleRouting.auto_revise_rounds),2);
    await field.selectOption('0',{force:true});
    await page.waitForFunction(()=>authorStudioRoleRouting.auto_revise_rounds===0);
    assert.deepEqual(posts,[1,2].map(n=>({auto_revise_rounds:0,expected_values:{auto_revise_rounds:n}})));
    assert.equal((await api(book.id,roles)).role_routing.auto_revise_rounds,0);
  });

  // 模型清单来自临时页面回复，不调用任何外部模型。
  const assistantDetail=async(page,setHook,{mode='inherit',legacy=false}={})=>{
    await loaded(page);
    const state={mode,id:mode==='library'?'entry-a':'',revision:3,posts:[],legacy};
    const connections=()=>['a','b'].map(letter=>({id:'entry-'+letter,model:'local-'+letter,name:'测试'+letter,verified:true,revision:state.revision}));
    const options=()=>({mode:state.mode,connection_id:state.id,available_connections:connections()});
    setHook(async(route,path,req)=>{
      if(path===roles&&req.method()==='GET'){
        const response=await route.fetch(),body=await response.json();
        body.connections=connections();await route.fulfill({response,json:body});return true;
      }
      if(path!==assistant)return false;
      if(req.method()==='POST'){
        const sent=req.postDataJSON();
        state.posts.push(sent);
        if(state.writeGate)return state.writeGate.intercept(route);
        if(state.reject){
          state.revision++;
          await route.fulfill({status:409,json:{error:'所选连接已变化，请重选'}});return true;
        }
        state.mode=sent.mode;state.id=sent.connection_id||'';
        await route.fulfill({status:200,json:{settings:options()}});return true;
      }
      if(state.failRead){
        state.failRead=false;
        await route.fulfill({status:503,json:{error:'临时连接不可用'}});return true;
      }
      const reply={supports_agent_preconditions:!legacy,settings:options()};
      if(state.gate&&await state.gate.intercept(route,{json:reply}))return true;
      await route.fulfill({status:200,json:reply});return true;
    });
    await showRoles(page);
    await page.locator('#agentConnectionSettings').waitFor();
    state.modeField=m=>page.locator('[name="agentConnectionMode"][value="'+m+'"]');
    state.menu=page.locator('#agentLibraryConnection');
    state.submit=page.locator('#agentConnectionSave');
    state.status=page.locator('#agentProbeStatus');
    state.refresh=()=>page.evaluate(()=>MoyuAgentSettings.refresh(document.querySelector('#agentSettingsHost')));
    state.synced=async()=>{
      await page.locator('#studioRoleRoutingHost:not([aria-busy]) #studioRoleRoutingSave').waitFor();
      assert.equal(await page.locator('#studioRoleInspiration').inputValue(),state.mode==='library'?state.id:'');
    };
    return state;
  };
  await test('从分工卡更改助手，未手改的助手详情同步连接，独立草稿单独保留',async({page,setHook})=>{
    const detail=await assistantDetail(page,setHook);
    const apply=async id=>{
      await page.locator('#studioRoleInspiration').selectOption(id);
      await page.locator('#studioRoleRoutingSave').click();
      await page.locator('#studioRoleRoutingStatus').filter({hasText:'已保存'}).waitFor();
    };
    await apply('entry-a');
    assert.equal(await detail.modeField('library').isChecked(),true);
    assert.equal(await detail.menu.inputValue(),'entry-a');
    await detail.modeField('independent').check();
    const field=page.locator('#agentModel');
    await field.fill('手填草稿');await field.press('Escape');
    await apply('entry-b');
    assert.equal(detail.id,'entry-b');
    assert.equal(await detail.modeField('independent').isChecked(),true);
    assert.equal(await field.inputValue(),'手填草稿');
    assert.equal(await detail.submit.isDisabled(),true);
    assert.match(await detail.status.innerText(),/尚未保存/);
  });
  await test('助手连接列表回读期间改选库中模型，旧列表不替换刚选的模型',async({page,setHook,pause})=>{
    const detail=await assistantDetail(page,setHook,{mode:'library'});
    const gate=detail.gate=pause(),returned=detail.refresh();
    try{
      assert.equal((await gate.ready()).status,200);
      await detail.menu.selectOption('entry-b');
    }finally{gate.release()}
    await returned;
    assert.equal(await detail.menu.inputValue(),'entry-b');
    assert.equal(detail.id,'entry-a');
    await detail.synced();
    assert.match(await detail.status.innerText(),/尚未保存/);
  });
  for(const legacy of [false,true]){
    await test((legacy?'旧':'新')+'服务下助手详情明确选库中模型及恢复默认，仅支持时携带原值',async({page,setHook})=>{
      const detail=await assistantDetail(page,setHook,{legacy});
      await detail.modeField('library').check();
      await detail.menu.selectOption('entry-a');
      await detail.submit.click();
      await detail.status.filter({hasText:'总管设置已保存'}).waitFor();await detail.synced();
      assert.deepEqual(detail.posts,[{mode:'library',connection_id:'entry-a',...(legacy?{}:
        {expected_mode:'inherit',expected_connection_id:'',expected_connection_revision:3})}]);
      await detail.modeField('inherit').check();await detail.submit.click();
      await detail.status.filter({hasText:'总管设置已保存'}).waitFor();await detail.synced();
      assert.deepEqual(detail.posts[1],{mode:'inherit',...(legacy?{}:{expected_mode:'library',expected_connection_id:'entry-a'})});
    });
  }
  await test('助手详情冲突后同一编号版本已变，明确重选才可再保存',async({page,setHook})=>{
    const detail=await assistantDetail(page,setHook);
    await detail.modeField('library').check();await detail.menu.selectOption('entry-b');
    detail.reject=true;await detail.submit.click();
    await detail.status.filter({hasText:'重新选择'}).waitFor();
    assert.equal(await detail.submit.isDisabled(),true);
    assert.equal(detail.id,'');
    detail.reject=false;
    await detail.menu.selectOption('entry-b');
    await detail.submit.click();await detail.status.filter({hasText:'总管设置已保存'}).waitFor();await detail.synced();
    assert.deepEqual(detail.posts.map(m=>m.expected_connection_revision),[3,4]);
  });
  await test('助手提交后等待读回的过程中又换模型，保留未提交项并允许再次保存',async({page,setHook,pause})=>{
    const detail=await assistantDetail(page,setHook);
    await detail.modeField('library').check();await detail.menu.selectOption('entry-a');
    const gate=detail.gate=pause();
    try{
      await detail.submit.click();assert.equal((await gate.ready()).status,200);
      await detail.menu.selectOption('entry-b');
      assert.equal(await detail.submit.isDisabled(),true);
    }finally{gate.release()}
    await page.waitForFunction(()=>!document.querySelector('#agentConnectionSave').disabled);
    assert.equal(await detail.menu.inputValue(),'entry-b');
    assert.equal(detail.id,'entry-a');
    await detail.synced();
    assert.match(await detail.status.innerText(),/尚未保存/);
    assert.doesNotMatch(await detail.status.innerText(),/已保存/);
    await detail.submit.click();await detail.status.filter({hasText:'总管设置已保存'}).waitFor();await detail.synced();
    assert.equal(detail.id,'entry-b');
    assert.equal(detail.posts[1].expected_connection_id,'entry-a');
  });

  await test('助手确认迟到时若书库已另选连接，展示最新选择并撤销旧的成功提示',async({page,setHook,pause})=>{
    const detail=await assistantDetail(page,setHook);
    const gate=detail.writeGate=pause();
    try{
      await detail.submit.click();
      assert.equal((await gate.ready()).status,200);
      detail.mode='library';detail.id='entry-b';
    }finally{gate.release()}
    await detail.status.filter({hasText:'已显示最新设置'}).waitFor();
    assert.equal(await detail.menu.inputValue(),'entry-b');
    assert.equal(await detail.modeField('library').isChecked(),true);
    assert.doesNotMatch(await detail.status.innerText(),/已保存/);
    await detail.synced();
  });
  await test('助手保存后回读失败可重读，重读期间切换到独立模式保留手填模型',async({page,setHook})=>{
    const detail=await assistantDetail(page,setHook);
    detail.failRead=true;
    await detail.submit.click();
    const retry=page.locator('[data-agent-read-retry]');
    await retry.waitFor();
    assert.equal(await detail.submit.isDisabled(),true);
    await detail.modeField('independent').check();
    const model=page.locator('#agentModel');
    await model.fill('不丢的模型名');
    await model.press('Escape');
    await retry.click();
    await retry.waitFor({state:'detached'});
    assert.equal(await model.inputValue(),'不丢的模型名');
    assert.equal(await detail.modeField('independent').isChecked(),true);
    assert.match(await detail.status.innerText(),/尚未保存/);
    assert.equal(await page.locator('#agentConnectionSettings .form-error').textContent(),'');
    await detail.synced();
  });

  // 关闭前先看真实的页面拦截结果，再核对是哪一类修改触发。每项均使用独立的临时书库。
  const assertModelExit=async(page,expected)=>{
    const got=await page.evaluate(()=>{
      const event=new Event('beforeunload',{cancelable:true});
      window.dispatchEvent(event);
      const result=[event.defaultPrevented,workspaceCloseReasons().includes('model-settings')];
      // 本测试继续操作原页。未被拦下的模拟离开也要配对恢复页面。
      if(!event.defaultPrevented)window.dispatchEvent(new Event('pageshow'));
      return result;
    });
    assert.deepEqual(got,[expected,expected]);
  };
  const submitStyle=async page=>{
    const form=await page.locator('#modelSettings').elementHandle();
    await page.locator('#modelSettings [type="submit"]').click();
    await page.waitForFunction(old=>!old.isConnected,form);
  };
  await test('写作设置手动还原不提醒，未保存的要求切页可恢复，连接密钥不进草稿',async({page,book})=>{
    await readyRoles(page);
    await assertModelExit(page,false);
    const tone=page.locator('#modelTone'),text=page.locator('#modelStyleInstructions');
    const original=await tone.inputValue();
    await tone.fill('改了又还原');
    await assertModelExit(page,true);
    await tone.fill(original);
    await assertModelExit(page,false);
    await text.fill('在旧宅重逢。\n只写动作。');
    await page.locator('#connectionAdd').click();
    await page.locator('#connectionKey').fill('synthetic-unpersisted-fixture');
    await assertModelExit(page,true);
    await page.locator('[data-view="editor"]').dispatchEvent('click');
    await page.locator('#chapterBody').waitFor();
    await assertModelExit(page,true);
    await readyRoles(page);
    assert.equal(await text.inputValue(),'在旧宅重逢。\n只写动作。');
    assert.equal(await page.locator('#connectionKey').inputValue(),'');
    assert.equal(await page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage),
      JSON.stringify([...authorModelDrafts],(_,v)=>v instanceof Map?[...v]:v)].join('').includes('synthetic-unpersisted-fixture')),false);
    await submitStyle(page);
    assert.equal((await api(book.id,'/api/ai/settings')).settings.styles.instructions,'在旧宅重逢。\n只写动作。');
    await assertModelExit(page,false);
  });
  await test('写作与分工草稿切书隔离，重新读回仅恢复原书改过的字段',async({page,book})=>{
    const other=await seed('独立样书');
    const {score}=await readyRoles(page);
    await page.locator('#modelTone').fill('甲书独有风格');
    await score.selectOption('85');
    await switchBook(page,other);
    await readyRoles(page);
    assert.notEqual(await page.locator('#modelTone').inputValue(),'甲书独有风格');
    assert.equal(await score.inputValue(),'80');
    await api(book.id,'/api/ai/settings',{daily_limit:17},'PUT');
    await api(book.id,roles,{auto_revise_rounds:2});
    await switchBook(page,book);await readyRoles(page);
    assert.equal(await page.locator('#modelTone').inputValue(),'甲书独有风格');
    assert.equal(await page.locator('#modelDailyLimit').inputValue(),'17');
    assert.equal(await page.locator('#studioRoleAutoRevise').inputValue(),'2');
    assert.equal(await score.inputValue(),'85');
    assert.equal(await storedScore(book),80);
    await assertModelExit(page,true);
    await page.locator('[data-discard-style]').click();
    await assertModelExit(page,true);
    await page.locator('[data-discard-routing]').click();
    await assertModelExit(page,false);
    assert.equal(await score.inputValue(),'80');
    assert.notEqual(await page.locator('#modelTone').inputValue(),'甲书独有风格');
  });
  await test('设置保存失败保留拦截，重新保存成功解除，重绘不恢复失败前的旧值',async({page,book,setHook})=>{
    await readyRoles(page);
    let fail=true;
    setHook(async(route,path,req)=>{
      if(!fail||path!=='/api/ai/settings'||req.method()!=='PUT')return false;
      fail=false;await route.fulfill({status:503,json:{error:'临时不能保存'}});return true;
    });
    const tone=page.locator('#modelTone');
    await tone.fill('保留第一次输入');
    await page.locator('#modelSettings [type="submit"]').click();
    await page.locator('#modelSettings .form-error').filter({hasText:'临时不能保存'}).waitFor();
    await assertModelExit(page,true);
    await tone.fill('重试时的新文字');
    await submitStyle(page);
    await assertModelExit(page,false);
    assert.equal((await api(book.id,'/api/ai/settings')).settings.styles.tone,'重试时的新文字');
    assert.equal(await tone.inputValue(),'重试时的新文字');
  });
  await test('分工保存中和回读失败不放行，保留确认期间改回旧值的操作',async({page,book,pause,setHook})=>{
    const {score,save,refresh}=await readyRoles(page),gate=pause();
    let fail=true;
    setHook(async(route,path,req)=>{
      if(path!==roles)return false;
      if(req.method()==='POST')return gate.intercept(route);
      if(!fail)return false;
      fail=false;await route.fulfill({status:503,json:{error:'暂时无法核对'}});return true;
    });
    await score.selectOption('85');
    await assertModelExit(page,true);
    await score.selectOption('80');
    await assertModelExit(page,false);
    await score.selectOption('85');
    try{
      await save.click();assert.equal((await gate.ready()).status,200);
      await score.selectOption('80');
      await assertModelExit(page,true);
    }finally{gate.release()}
    const retry=page.locator('[data-role-retry]');
    await retry.waitFor();
    await assertModelExit(page,true);
    await refresh(()=>retry.click());
    assert.equal(await storedScore(book),85);
    assert.equal(await score.inputValue(),'80');
    await assertModelExit(page,true);
    await refresh();
    assert.equal(await storedScore(book),80);
    await assertModelExit(page,false);
  });
  await test('分工回执在离开设置后抵达，只解除已经确认且没有后续修改的提醒',async({page,book,pause,setHook})=>{
    const {score,save}=await readyRoles(page);
    for(const [sent,amended] of [['85',false],['90',true]]){
      const gate=pause();
      setHook((route,path,req)=>path===roles&&req.method()==='POST'&&gate.intercept(route));
      await score.selectOption(sent);await save.click();
      assert.equal((await gate.ready()).status,200);
      if(amended)await score.selectOption('80');
      await openView(page,'editor');
      await page.locator('#chapterBody').waitFor();
      await assertModelExit(page,true);
      await finish(page,gate,roles);
      assert.equal(await storedScore(book),Number(sent));
      await assertModelExit(page,amended);
      await readyRoles(page);
      assert.equal(await score.inputValue(),amended?'80':sent);
    }
  });
  await test('输出上限已确认不误报，等候时手填新上限不被回执覆盖',async({page,book,pause,setHook})=>{
    await readyRoles(page);
    const field=page.locator('#modelMaxTokens');
    await page.locator('#modelAdvancedParameters').evaluate(el=>el.open=true);
    for(const [size,edited] of [['256000',false],['1000000',true]]){
      const gate=pause();
      setHook((route,path,req)=>path==='/api/studio/model-capabilities/sync'&&req.postDataJSON()?.force&&gate.intercept(route));
      const button=await page.locator('[data-cap-custom-ctx="'+size+'"]').elementHandle();
      try{
        await button.click();assert.equal((await gate.ready()).status,200);
        if(edited)await field.fill('1234');
      }finally{gate.release()}
      await page.waitForFunction(old=>!old.isConnected,button);
      const stored=String((await api(book.id,'/api/ai/settings')).settings.parameters.max_tokens);
      assert.equal(await field.inputValue(),edited?'1234':stored);
      await assertModelExit(page,edited);
      if(edited){
        await page.locator('[data-discard-style]').click();
        assert.equal(await field.inputValue(),stored);
        await assertModelExit(page,false);
      }
    }
  });
  await test('清除隐藏的用途参数也提醒，改页后撤销不删除书库里的附加参数',async({page,book})=>{
    const task_parameters={scene:{seed:19,top_p:0.4}};
    await api(book.id,'/api/ai/settings',{default_connection_id:'',task_connections:{},task_parameters},'PUT');
    await readyRoles(page);
    await page.locator('#modelTaskSettings').evaluate(el=>el.open=true);
    await page.locator('[data-task-clear="scene"]').click();
    await assertModelExit(page,true);
    await openView(page,'editor');await readyRoles(page);
    await assertModelExit(page,true);
    await page.locator('[data-discard-style]').click();
    await assertModelExit(page,false);
    await submitStyle(page);
    assert.deepEqual((await api(book.id,'/api/ai/settings')).settings.task_parameters,task_parameters);
  });
  await test('写作设置提交后重新打开，显示书库新风格，迟到的旧回执不删除新草稿',async({page,book,setHook,pause})=>{
    await readyRoles(page);
    const gate=pause(),tone=page.locator('#modelTone');
    setHook((route,path,req)=>path==='/api/ai/settings'&&req.method()==='PUT'&&gate.intercept(route));
    try{
      await tone.fill('先提交的风格');
      await page.locator('#modelSettings [type="submit"]').click();
      assert.equal((await gate.ready()).status,200);
      await assertModelExit(page,true);
      await api(book.id,'/api/ai/settings',{styles:{tone:'另一个窗口已更新',instructions:''}},'PUT');
      await openView(page,'editor');await readyRoles(page);
      assert.equal(await tone.inputValue(),'另一个窗口已更新');
      await tone.fill('再改了一次');
    }finally{gate.release()}
    await page.waitForFunction(()=>!independentWrite);
    assert.equal(await tone.inputValue(),'再改了一次');
    await assertModelExit(page,true);
    await openView(page,'editor');await readyRoles(page);
    assert.equal(await tone.inputValue(),'再改了一次');
    await page.locator('[data-discard-style]').click();
    assert.equal(await tone.inputValue(),'另一个窗口已更新');
    await assertModelExit(page,false);
  });
  await test('大厅分工与作品设置相互隔离，返回大厅能撤销未保存选择',async({page,book})=>{
    const openHub=async()=>{
      await openView(page,'library');
      await page.locator('#hubGlobalSettingsBtn').click();
      await page.locator('#studioRoleDefault').waitFor();
    };
    const field=page.locator('#studioRolePassScore');
    await openHub();await assertModelExit(page,false);
    await field.selectOption('90');
    await assertModelExit(page,true);
    await page.locator('[data-hub-open-full-settings]').click();
    await page.locator('#modelTone').waitFor();
    await page.locator('#studioRoleRoutingHost:not([aria-busy]) #studioRoleRoutingSave').waitFor();
    assert.equal(await field.inputValue(),'80');
    assert.equal(await page.locator('[data-discard-routing]').isVisible(),false);
    await openHub();
    assert.equal(await field.inputValue(),'90');
    await page.locator('[data-discard-routing]').click();
    assert.equal(await field.inputValue(),'80');
    assert.equal(await storedScore(book),80);
    await assertModelExit(page,false);
  });
  for(const [accepted,early,amended,otherField] of [
    [false,false,false],[false,true,false],[false,true,true],[true,false,false],[true,true,false],
    [false,true,false,true],[true,true,false,true]
  ]){
    const name='写作要求已离页，'+(early?'先返回再收到':'返回前收到')+
      (accepted?'成功回执':'拒绝回执')+(amended?'，保留后续手写':otherField?'，保留另栏新文风':'，核对双窗内容');
    await test(name,async({page,book,setHook,pause})=>{
      await readyRoles(page);
      const text=page.locator('#modelStyleInstructions'),original=await text.inputValue();
      const local='本窗手写要求',remote='另一窗确认的要求',later='返回后的新要求';
      const read=async()=>(await api(book.id,'/api/ai/settings')).settings.styles.instructions;
      const gate=pause();
      let rejectWrite;
      const pending=new Promise(done=>{rejectWrite=done});
      const release=()=>{gate.release();rejectWrite()};
      const isWrite=req=>new URL(req.url()).pathname==='/api/ai/settings'&&req.method()==='PUT';
      setHook(async(route,path,req)=>{
        if(!isWrite(req))return false;
        if(accepted)return gate.intercept(route);
        // 失败分支在写入服务之前拦截，确保另窗能从原值开始编辑。
        await pending;
        await route.fulfill({status:422,json:{error:'此次要求未保存'}});
        return true;
      });
      try{
        await text.fill(local);
        const sent=page.waitForRequest(isWrite);
        await page.locator('#modelSettings [type="submit"]').click();
        assert.equal((await sent).postDataJSON().styles.instructions,local);
        if(accepted)assert.equal((await gate.ready()).status,200);
        await openView(page,'editor');await page.locator('#chapterBody').waitFor();
        await assertModelExit(page,true);
        if(!early){
          release();await page.waitForFunction(()=>!independentWrite);
          await assertModelExit(page,!accepted);
        }
        assert.equal(await read(),accepted?local:original);
        const peer=await openSibling(page,book);
        await readyRoles(peer);
        await peer.locator('#modelStyleInstructions').fill(remote);
        await submitStyle(peer);
        assert.equal(await read(),remote);
        await readyRoles(page);
        const tone=page.locator('#modelTone'),originalTone=await tone.inputValue();
        if(early){
          assert.equal(await text.inputValue(),remote);
          await assertModelExit(page,true);
          if(amended)await text.fill(later);
          if(otherField){
            await tone.fill('等待中改了另一栏');
            await openView(page,'editor');await readyRoles(page);
            assert.equal(await text.inputValue(),remote);
          }
          release();await page.waitForFunction(()=>!independentWrite);
        }
        assert.equal(await text.inputValue(),amended?later:accepted?remote:local);
        if(otherField)assert.equal(await tone.inputValue(),'等待中改了另一栏');
        await assertModelExit(page,!accepted||amended||!!otherField);
        if(!accepted&&!amended)assert.match(await page.locator('#modelSettings .form-error').textContent(),/书库设置也有改动/);
        if(!accepted||amended||otherField){
          await page.locator('[data-discard-style]').click();
          assert.equal(await text.inputValue(),remote);
          assert.equal(await tone.inputValue(),originalTone);
          await assertModelExit(page,false);
        }
        assert.equal(await read(),remote);
        if(accepted&&!early){
          // 两窗都已加载同一份设置。乙窗的整表保存不能把甲窗刚写入的要求改回去。
          for(const same of [true,false]){
            const saved=same?'甲窗已保存的要求':'甲窗第二次保存的要求';
            const edited=peer.locator(same?'#modelStyleInstructions':'#modelTone');
            await edited.fill('乙窗的未提交修改');
            await text.fill(saved);
            await submitStyle(page);
            assert.equal(await read(),saved);
            const conflict=peer.waitForResponse(r=>isWrite(r.request()));
            await peer.locator('#modelSettings [type="submit"]').click();
            assert.equal((await conflict).status(),409);
            const reload=peer.locator('[data-reload-style]');
            await reload.waitFor();
            assert.equal(await edited.inputValue(),'乙窗的未提交修改');
            await assertModelExit(peer,true);
            assert.equal(await read(),saved);
            const old=await peer.locator('#modelSettings').elementHandle();
            await reload.click();
            await peer.waitForFunction(form=>!form.isConnected,old);
            assert.equal(await edited.inputValue(),'乙窗的未提交修改');
            assert.equal(await read(),saved);
            await assertModelExit(peer,true);
            if(same){
              assert.match(await peer.locator('#modelSettings .form-error').textContent(),/书库设置也有改动/);
              const latest=peer.locator('[data-style-source]');
              assert.equal((await latest.innerText()).includes(saved),true);
              await peer.locator('#modelSettings [type="submit"]').click();
              assert.equal(await read(),saved);
              await peer.locator('[data-use-library-style]').click();
            }else{
              await submitStyle(peer);
              assert.equal((await api(book.id,'/api/ai/settings')).settings.styles.tone,'乙窗的未提交修改');
            }
            assert.equal(await peer.locator('#modelStyleInstructions').inputValue(),saved);
            assert.equal(await read(),saved);
            await assertModelExit(peer,false);
          }
        }
      }finally{release()}
    });
  }
});
