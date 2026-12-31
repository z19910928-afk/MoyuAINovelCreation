'use strict';

// 同书双窗、作品切换、编辑位置与页面状态不会互相覆盖。
const assert=require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({
  api, seed, read, test, latch, untilReady, switchBook, select, waitEditor, openSibling, refreshPosition,
  chat, chatReady, prepareTwin, addBranch, branchOpen
})=>{
    await test('E1 双窗同书，乙窗返回书架切书不覆盖甲窗聊天草稿',async({page,book})=>{
      const other=await seed('另一书');
      const peer=await prepareTwin(page,book);
      await chat(page).fill('甲窗未发消息');
      await peer.evaluate(()=>authorExitToProjectHub());
      await peer.locator('[data-project-open="'+other.id+'"]').click();
      await waitEditor(peer);
      await refreshPosition(page);await chatReady(page);
      assert.equal(await chat(page).inputValue(),'甲窗未发消息');
    });
    await test('E2 同书同章两窗各输入后刷新，聊天草稿独立',async({page,book})=>{
      const peer=await prepareTwin(page,book);
      await chat(page).fill('甲的独立消息');
      await chat(peer).fill('乙的独立消息');
      await refreshPosition(page);await chatReady(page);
      assert.equal(await chat(page).inputValue(),'甲的独立消息');
      await refreshPosition(peer);await chatReady(peer);
      assert.equal(await chat(peer).inputValue(),'乙的独立消息');
    });
    const unsavedPlan = async(page,setHook,text)=>{
      setHook(async(route,path,req)=>{
        if(path==='/api/blueprint'&&req.method()==='PUT'){
          await route.fulfill({status:503,json:{error:'模拟规划保存中断'}});return true;
        }
      });
      await page.evaluate(()=>{setWorkspaceView('blueprint');render()});
      await page.locator('[data-blueprint-field="premise"]').fill(text);
      assert.equal(await page.evaluate(()=>authorSaveBlueprint()),false);
      assert.equal(await page.evaluate(()=>authorBlueprintDirty),true);
      assert.ok(await page.evaluate(text=>JSON.stringify([localStorage,sessionStorage]).includes(text),text));
    };
    await test('E3 甲窗规划保存失败，乙窗刷新不清除甲窗唯一的离线副本',async({page,book,setHook})=>{
      const peer=await prepareTwin(page,book);
      const text='甲窗仅本地规划甲乙';
      await unsavedPlan(page,setHook,text);
      await refreshPosition(peer);
      assert.equal(await page.evaluate(text=>JSON.stringify([localStorage,sessionStorage]).includes(text),text),true);
    });
    await test('E4 甲窗规划保存失败，乙窗刷新看不到甲窗未提交规划',async({page,book,setHook})=>{
      const peer=await prepareTwin(page,book);
      const text='仅甲拟稿而已';
      await unsavedPlan(page,setHook,text);
      await refreshPosition(peer);
      await peer.waitForFunction(()=>!!authorBlueprint);
      assert.notEqual(await peer.evaluate(()=>authorBlueprint.premise),text);
    });
    await test('E5 同书两窗分别改字号与行距后刷新，两个设置都应保留',async({page,book})=>{
      const peer=await prepareTwin(page,book);
      const change=(p,key,value)=>p.locator('[data-editor-preference="'+key+'"]').evaluate((input,v)=>{input.value=v;input.dispatchEvent(new Event('input',{bubbles:true}))},value);
      await change(page,'font_size','22');
      await change(peer,'line_height','2.3');
      await refreshPosition(page);
      assert.deepEqual(await page.evaluate(()=>[authorEditorPreferences.font_size,authorEditorPreferences.line_height]),[22,2.3]);
    });
    await test('E6 两窗各自保存章节选区，其他窗口的更新不能清空第一窗旧章位置',async({page,book})=>{
      const peer=await prepareTwin(page,book);
      const pos=(p,a,b)=>p.locator('#chapterBody').evaluate((el,[i,j])=>{el.focus();el.setSelectionRange(i,j,'backward');el.dispatchEvent(new Event('select',{bubbles:true}));},[a,b]);
      await select(peer,book.second);
      await pos(page,1,5);
      await select(page,book.second);
      await pos(peer,2,4);
      await peer.evaluate(()=>authorExitToProjectHub());
      await refreshPosition(page);
      await select(page,book.first);
      assert.deepEqual(await page.locator('#chapterBody').evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]),[1,5,'backward']);
    });

    await test('E7 甲窗先暂离本书，乙窗随后切走，甲窗返回保留本窗口聊天草稿',async({page,book})=>{
      const other=await seed('回望');
      const peer=await prepareTwin(page,book);
      await chat(page).fill('甲的聊天草稿还没发送');
      await switchBook(page,other);
      await switchBook(peer,other);
      await switchBook(page,book);await chatReady(page);
      assert.equal(await chat(page).inputValue(),'甲的聊天草稿还没发送');
    });
    await test('E8 甲乙分别选取章节文字并离书，刷新后再回书不丢原先选区',async({page,book})=>{
      const other=await seed('窗外');
      const peer=await prepareTwin(page,book);
      const pos=(p,a,b)=>p.locator('#chapterBody').evaluate((el,[i,j])=>{el.focus();el.setSelectionRange(i,j,'backward');el.dispatchEvent(new Event('select',{bubbles:true}));},[a,b]);
      await select(page,book.second);
      await pos(page,1,5);
      await switchBook(page,other);
      await pos(peer,2,4);
      await switchBook(peer,other);
      await refreshPosition(page);
      await switchBook(page,book);
      assert.equal(await page.evaluate(()=>activeChapter),book.second);
      assert.deepEqual(await page.locator('#chapterBody').evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]),[1,5,'backward']);
    });
    const simulateLive=async p=>{
      // 建立真实的进行中状态。单独绘制空任务会被队列的正常刷新收起。
      await p.evaluate(()=>{
        authorBeginLiveTheaterStream({task:'continue'});
        authorUpdateLiveTheaterStream('模拟流式正文',{task:'continue',chars:6});
      });
      const note=p.locator('[data-theater-author-note]');
      await note.waitFor({state:'visible',timeout:2500});
      return note;
    };
    await test('E9 写作中记录的意见不应被带到另一部书的实时输入框',async({page})=>{
      const other=await seed('新书');
      const note=await simulateLive(page);
      await note.fill('上一书的私有意见');
      await switchBook(page,other);
      const next=await simulateLive(page);
      assert.equal(await next.inputValue(),'');
    });
    await test('E10 写作中记录的意见不应被带到另一章的实时输入框',async({page,book})=>{
      const note=await simulateLive(page);
      await note.fill('上一章的私有意见');
      await select(page,book.second);
      const next=await simulateLive(page);
      assert.equal(await next.inputValue(),'');
    });
    await test('E11 甲窗保存中断，乙窗新开同书改动时不会将甲窗未提交规划一起入库',async({page,book,setHook})=>{
      const text='甲窗未保存的新人物不可透出';
      await unsavedPlan(page,setHook,text);
      const peer=await openSibling(page,book);
      await peer.evaluate(()=>{setWorkspaceView('blueprint');render()});
      await peer.locator('[data-blueprint-field="tone"]').fill('纯乙窗风格');
      assert.equal(await peer.evaluate(()=>authorSaveBlueprint()),true);
      const {blueprint}=await api(book.id,'/api/blueprint');
      assert.equal(blueprint.tone,'纯乙窗风格');
      assert.notEqual(blueprint.premise,text);
    });


    await test('E12 删除合成样书后，切换到接续作品时不得回写该书聊天草稿',async({page,book})=>{
      await seed('接续');
      await chatReady(page);
      const payload='这是已确认移除的合成书的未发送聊天';
      await chat(page).fill(payload);
      await page.evaluate(()=>authorExitToProjectHub());
      await page.locator('[data-project-purge="'+book.id+'"]').waitFor();
      page.on('dialog',d=>d.accept());
      const purged=page.waitForResponse(r=>r.url().endsWith('/api/studio/projects/'+book.id)&&r.request().method()==='DELETE');
      await page.locator('[data-project-purge="'+book.id+'"]').click();
      assert.ok((await purged).ok());
      await page.waitForFunction(id=>requestedProject!==id&&backendOnline&&view==='library'&&!document.querySelector('[data-project-open="'+id+'"]'),book.id);
      assert.deepEqual(await page.evaluate(payload=>[...Object.entries(localStorage),...Object.entries(sessionStorage)].filter(([k,v])=>v.includes(payload)).map(([k])=>k),payload),[]);
    });
    await test('E13 设定库的搜索内容与筛选不会带到另一部书',async({page,book})=>{
      const other=await seed('不同设定');
      const data=await read(other);
      data.records.push({id:'card_'+other.id,type:'角色',name:'孤岭',description:'测试角色',aliases:[]});
      await api(other.id,'/api/state',data,'PUT');
      const expectedCards=(await read(other)).records;
      const openWorld=p=>p.evaluate(()=>{setWorkspaceView('world');render()});
      await openWorld(page);
      await page.locator('#studioWorldSearch').fill('前书独有角色');
      await switchBook(page,other);
      await openWorld(page);
      assert.deepEqual(await page.evaluate(()=>[document.querySelector('#studioWorldSearch').value,document.querySelectorAll('.studio-world-card').length]),['',expectedCards.length]);
      assert.ok((await page.locator('.studio-world-card').allTextContents()).some(text=>text.includes('孤岭')));
    });
    const planTarget={kind:'chapter_plan',volumeId:'vol_book',planId:'plan_end'};
    const volTarget={kind:'volume',id:'vol_book'};
    const openTarget=(p,target)=>p.evaluate(target=>authorOpenCenterTarget(target),target);
    for(const [id,title,target,selector] of [
       [14,'章纲',planTarget,'#studioPlanGoal'],
       [15,'分卷',volTarget,'#studioVolumeSummaryInput'],
       [16,'分卷写作指南',volTarget,'#studioVolCoreConflict'],
       [17,'全书规划',{kind:'book_master'},'#studioMasterPremise']
    ])await test('E'+id+' '+title+'编辑中返回章节再打开，应保留未保存修改',async({page,book})=>{
      await openTarget(page,target);
      const text='待保存的'+title+'分支修改';
      if(id===16&&!await page.locator(selector).isVisible())await page.locator('details.studio-vol-guide-box>summary').click();
      await page.locator(selector).fill(text);
      page.on('dialog',d=>d.dismiss());
      await page.locator('[data-center-back-chapter],[data-volume-back-chapter]').first().click();
      if(await page.locator('#chapterBody').count())await openTarget(page,target);
      assert.equal(await page.locator(selector).inputValue(),text);
    });
    await test('E18 同书切到独立分支，原有聊天和选区不带入，刷新仍在本分支',async({page,book})=>{
      const branch=addBranch(book,'18');
      await chatReady(page);
      await chat(page).fill('主分支的聊天');
      await page.locator('#chapterBody').evaluate(el=>{el.focus();el.setSelectionRange(1,4);el.dispatchEvent(new Event('select',{bubbles:true}))});
      await branchOpen(page,book.id,branch);
      await chatReady(page);
      assert.equal(await chat(page).inputValue(),'');
      assert.equal(await page.locator('#chapterBody').inputValue(),'分支的初稿');
      assert.equal(await page.locator('#chapterBody').evaluate(el=>el.selectionEnd-el.selectionStart),0);
      await chat(page).fill('副分支的聊天');
      assert.equal((await refreshPosition(page)).body,'分支的初稿');
      await chatReady(page);
      assert.equal(await chat(page).inputValue(),'副分支的聊天');
      await branchOpen(page,book.id,book.branch);
      await chatReady(page);
      assert.equal(await chat(page).inputValue(),'主分支的聊天');
    });
    await test('E19 当前分支的边写意见不得流入同书另一分支',async({page,book})=>{
      const branch=addBranch(book,'19');
      const note=await simulateLive(page);
      await note.fill('主分支的意见');
      await branchOpen(page,book.id,branch);
      const next=await simulateLive(page);
      assert.equal(await next.inputValue(),'');
    });


    await test('E20 阶段编辑中返回章节再打开应保留未保存修改',async({page,book})=>{
      const st={id:'stg_20',stage_index:1,stage_name:'阶段一',start_chapter:1,end_chapter:3};
      await api(book.id,'/api/studio/outline/stages/save',{volume_id:'vol_book',stages:[st],replace_all:false});
      await page.evaluate(()=>authorEnsureOutlineMetaReady({force:true}));
      const target={kind:'stage',volumeId:'vol_book',stageId:st.id};
      await openTarget(page,target);
      const text='待保存阶段思路';
      await page.locator('#studioStageThinking').fill(text);
      page.on('dialog',d=>d.dismiss());
      await page.locator('[data-center-back-chapter]').first().click();
      if(await page.locator('#chapterBody').count())await openTarget(page,target);
      assert.equal(await page.locator('#studioStageThinking').inputValue(),text);
    });
    await test('E21 设定卡编辑过程中切换到另一本书再回来，不隐式丢弃未提交修改',async({page,book})=>{
      const other=await seed('下一本');
      const data=await read(book);
      const rec={id:'card_'+book.id,type:'角色',name:'孤岭',description:'测试角色',aliases:[]};
      data.records.push(rec);
      await api(book.id,'/api/state',data,'PUT');
      assert.equal(await page.evaluate(()=>hydrate()),true);
      const target={kind:'record',recordId:rec.id};
      await openTarget(page,target);
      const text='待保存卡片的独立修改';
      await page.locator('#studioRecordDescInput').fill(text);
      page.on('dialog',d=>d.dismiss());
      const changed=await page.evaluate(({id,branch})=>{authorRememberProject({id,branch_id:branch});return authorSwitchProject(id)},other);
      if(changed){
        await switchBook(page,book);
        await openTarget(page,target);
      }
      assert.equal(await page.locator('#studioRecordDescInput').inputValue(),text);
    });
    await test('E22 甲窗编辑章纲后切到另一本书再回来，草稿保留且乙书无法看到',async({page,book})=>{
      const other=await seed('乙书相同章纲编号');
      await openTarget(page,planTarget);
      const text='甲书的独立章纲';
      await page.locator('#studioPlanGoal').fill(text);
      page.on('dialog',d=>d.dismiss());
      const changed=await page.evaluate(({id,branch})=>{authorRememberProject({id,branch_id:branch});return authorSwitchProject(id)},other);
      if(changed){
        await openTarget(page,planTarget);
        assert.notEqual(await page.locator('#studioPlanGoal').inputValue(),text);
        await switchBook(page,book);
        await openTarget(page,planTarget);
      }
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),text);
    });
    await test('E23 本地存储无法缓存规划时，自动切书不得丢弃现有规划',async({page,book})=>{
      const other=await seed('合成接替书');
      await openTarget(page,{kind:'book_master'});
      await page.evaluate(()=>{
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(String(k).includes('blueprint'))throw Error('测试存储空间不足'); return set.call(this,k,v)};
      });
      const text='存储不足仍应保护输入的核心梗概';
      await page.locator('#studioMasterPremise').fill(text);
      assert.ok(await page.evaluate(()=>authorBlueprintDirty));
      await page.evaluate(({id,branch})=>authorHealStaleRequestedProject([{id,branch_id:branch}]),other);
      assert.equal(await page.evaluate(()=>requestedProject),book.id);
      assert.equal(await page.locator('#studioMasterPremise').inputValue(),text);
    });
    await test('E24 旧章节的返修流晚到，不能出现在新章正文区',async({page,book,setHook})=>{
      const first=latch(),resume=latch();
      const job={id:'jobE24',ai_run_id:'runE24'};
      setHook(async(route,location,req)=>{
        if(location==='/api/studio/editorial-rewrite'){
          await route.fulfill({json:{job}});return true;
        }
        if(location==='/api/ai/runs/runE24/stream'){
          first.signal(); await resume.promise;
          await route.fulfill({contentType:'text/event-stream',body:'event: delta\ndata: {"text":"只属于第一章的返修"}\n\nevent: done\ndata: {}\n\n'});return true;
        }
        if(location==='/api/ai/jobs/jobE24'){
          await route.fulfill({json:{...job,status:'success',task:'continue',result:{text:'只属于第一章的返修'}}});return true;
        }
      });
      await page.evaluate(()=>{
        const c=chapter();
        window.testRewrite=authorExecuteEditorialRewrite({task:'continue',text:'初稿',ai_run_id:'runE24parent',source:candidateSource('continue',c)},{notes:'合成测试'});
      });
      try{
        await untilReady(first);
        await select(page,book.second);
        assert.equal(await page.evaluate(()=>activeChapter),book.second);
      }finally{resume.signal()}
      await page.evaluate(()=>window.testRewrite);
      assert.equal(await page.locator('#aiOutput').inputValue(),'');
      assert.equal(await page.locator('#studioCenterDraftStage').isVisible(),false);
    });


    await test('E25 已有对话标题切到空白书后重置为新对话',async({page,book})=>{
      const other=await seed('未建立会话的乙书');
      const title='甲书内独有的会话标题';
      const data=await api(book.id,'/api/agent-chat/sessions',{request_id:'req_E25'});
      await api(book.id,'/api/studio/partner/sessions/'+data.session.id+'/rename',{title});
      await refreshPosition(page);
      await page.waitForFunction(t=>document.querySelector('#agentChatTitle').textContent===t,title,{timeout:4000});
      const emptyList=page.waitForResponse(r=>r.url().endsWith('/api/agent-chat/sessions')&&r.request().headers()['x-moyu-project']===other.id);
      await switchBook(page,other);
      assert.deepEqual((await (await emptyList).json()).sessions,[]);
      await chatReady(page);
      assert.equal(await page.locator('#agentChatTitle').innerText(),'新对话');
    });
    await test('E26 甲窗已经离开的旧章选区，乙窗一并离开后新开同书仍能恢复',async({page,book})=>{
      const other=await seed('另一书籍');
      const peer=await prepareTwin(page,book);
      await select(page,book.second);
      await page.locator('#chapterBody').evaluate(el=>{el.focus();el.setSelectionRange(1,5,'backward');el.dispatchEvent(new Event('select',{bubbles:true}));});
      await switchBook(page,other);
      await peer.locator('#chapterBody').evaluate(el=>{el.focus();el.setSelectionRange(0,3,'forward');el.dispatchEvent(new Event('select',{bubbles:true}));});
      await switchBook(peer,other);
      const fresh=await openSibling(page,book);
      await select(fresh,book.second);
      assert.deepEqual(await fresh.locator('#chapterBody').evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]),[1,5,'backward']);
    });
    await test('E27 切分支后手动返修流的旧响应不会改写当前分支',async({page,book,setHook})=>{
      const branch=addBranch(book,'27');
      const first=latch(),resume=latch();
      const job={id:'jobE27',ai_run_id:'runE27'};
      setHook(async(route,location,req)=>{
        if(location==='/api/studio/editorial-rewrite'){
          await route.fulfill({json:{job}});return true;
        }
        if(location==='/api/ai/runs/runE27/stream'){
          first.signal(); await resume.promise;
          await route.fulfill({contentType:'text/event-stream',body:'event: delta\ndata: {"text":"只属于主分支的返修"}\n\nevent: done\ndata: {}\n\n'}).catch(()=>{});return true;
        }
        if(location==='/api/ai/jobs/jobE27'){
          await route.fulfill({json:{...job,status:'success',task:'continue',result:{text:'只属于主分支的返修'}}});return true;
        }
      });
      await page.evaluate(()=>{
        const c=chapter();
        window.testRewrite=authorExecuteEditorialRewrite({task:'continue',text:'合成初稿',ai_run_id:'runE27parent',source:candidateSource('continue',c)},{notes:'合成测试'});
      });
      try{
        await untilReady(first);
        await branchOpen(page,book.id,branch);
      }finally{resume.signal()}
      await page.evaluate(()=>window.testRewrite);
      assert.equal(await page.locator('#aiOutput').inputValue(),'');
      assert.equal(await page.locator('#studioCenterDraftStage').isVisible(),false);
    });
    await test('E28 两窗同一本书的不同分支各编辑规划时，不清除彼此分支的副本',async({page,book,setHook})=>{
      const branch=addBranch(book,'28');
      const peer=await prepareTwin(page,book);
      await branchOpen(peer,book.id,branch);
      const text='主分支独立草稿暂未同步';
      await unsavedPlan(page,setHook,text);
      await refreshPosition(peer);
      await peer.waitForFunction(()=>!!authorBlueprint);
      assert.notEqual(await peer.evaluate(()=>authorBlueprint.premise),text);
      assert.ok(await page.evaluate(text=>JSON.stringify([localStorage,sessionStorage]).includes(text),text));
    });
    await test('E29 两窗先后选择同一章不同段落，逐窗刷新后各自读回自己的段落',async({page,book})=>{
      const peer=await prepareTwin(page,book);
      const mark=async(p,start,end,direction)=>{
        await p.locator('#chapterBody').evaluate((el,args)=>{
          el.focus({preventScroll:true});
          el.setSelectionRange(...args);
          el.dispatchEvent(new Event('select',{bubbles:true}));
        },[start,end,direction]);
        await select(p,book.second);
        await p.waitForFunction(id=>activeChapter===id,book.second);
      };
      const readBack=async p=>{
        await refreshPosition(p);
        await select(p,book.first);
        await p.waitForFunction(id=>activeChapter===id,book.first);
        return p.locator('#chapterBody').evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]);
      };
      await mark(page,1,5,'backward');
      await mark(peer,2,4,'forward');
      assert.deepEqual(await readBack(page),[1,5,'backward']);
      assert.deepEqual(await readBack(peer),[2,4,'forward']);
    });
    // 这些设置保存在本机。每项都用独立临时书库，故障只作用于本次试验指定的键。
    const {openView:openToolView}=require('./_studio_ui_helper.cjs');
    const toolKeys={
      chapter:'moyu.studio.chapterGoal.',
      daily:'moyu.studio.writingLog:',
      words:'moyu.studio.watchwords.'
    };
    const rawTool=(p,key)=>p.evaluate(k=>localStorage.getItem(k),key);
    const toolField={chapter:'#studioChGoalInput',daily:'#studioDailyGoalInput',words:'#tkCustomWords'};
    const toolValue=(key,value)=>key==='words'?value.join('，'):String(value);
    const toolActual=(key,value)=>key==='words'?JSON.parse(value):key==='chapter'?Number(value):JSON.parse(value)?.dailyGoal;
    const toolInput=(p,key)=>p.locator(toolField[key]);
    const showTool=async(p,key)=>{
      if(key==='chapter')await p.locator('[data-studio-chapter-goal]').click();
      if(key==='daily'){
        if(!await p.locator('[data-studio-goal-btn]').isVisible())await openToolView(p,'dashboard');
        await p.locator('[data-studio-goal-btn]').click();
      }
      if(key==='words'){
        const open=p.locator('[data-studio-toolkit]');
        if(!await open.isVisible())await p.locator('.studio-toolbar-more summary').click();
        await open.click();
      }
      return toolInput(p,key);
    };
    const submitTool=async(p,key)=>{
      const selector=key==='words'?'[data-tk-save-words]':'form.author-form [type=submit]';
      await p.locator(selector).click();
      await p.waitForFunction(s=>!document.querySelector(s)?.disabled,selector);
    };
    const toolError=async(p,key)=>{
      const text=p.locator(key==='words'?'#studioToolkitModal [role=alert]':'form.author-form [role=alert]');
      return await text.count()?text.first().textContent():'';
    };
    const simulateStorage=(p,key,mode)=>p.evaluate(({key,mode})=>{
      if(!window.ekMode){
        const {getItem:get,setItem:set}=Storage.prototype;
        Storage.prototype.getItem=function(k){
          if(k===key&&window.ekMode==='read')throw new Error('模拟暂时不可读');
          return get.call(this,k);
        };
        Storage.prototype.setItem=function(k,v){
          if(k===key&&window.ekMode==='fail')throw new DOMException('模拟容量不足','QuotaExceededError');
          if(k===key&&window.ekMode==='miss')return;
          return set.call(this,k,v);
        };
      }
      window.ekMode=mode;
    },{key,mode});
    for(const [kind,title,old,next,peerValue] of [
      ['chapter','单章目标',3000,4200,5300],
      ['daily','今日目标',2000,3400,5200],
      ['words','自定义词',[],['石桥','秋雨'],['落花']]
    ]){
      await test(title+'写入受阻和写后回读不符不报成功，重试后刷新确认',async({page,book})=>{
        const key=toolKeys[kind]+book.id;
        const original=await rawTool(page,key);
        const field=await showTool(page,kind);
        await field.fill(toolValue(kind,next));
        for(const mode of ['fail','miss']){
          await simulateStorage(page,key,mode);
          await submitTool(page,kind);
          assert.equal(await field.count(),1);
          assert.equal(await field.inputValue(),toolValue(kind,next));
          assert.match(await toolError(page,kind),/未能确认保存/);
          assert.equal(await rawTool(page,key),original);
          assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('writing-tools')));
        }
        await simulateStorage(page,key,'ok');
        await submitTool(page,kind);
        assert.deepEqual(toolActual(kind,await rawTool(page,key)),next);
        assert.ok(!await page.evaluate(()=>workspaceCloseReasons().includes('writing-tools')));
        if(kind==='words')await page.locator('#studioToolkitModal [data-close]').click();
        if(kind==='daily')await openToolView(page,'editor');
        await refreshPosition(page);
        assert.equal(await (await showTool(page,kind)).inputValue(),toolValue(kind,next));
      });
      await test(title+'同书两窗提交不同值时保留先保存的值和后窗输入',async({page,book})=>{
        const key=toolKeys[kind]+book.id;
        const peer=await openSibling(page,book);
        const field=await showTool(page,kind);
        await field.fill(toolValue(kind,next));
        const other=await showTool(peer,kind);
        await other.fill(toolValue(kind,peerValue));await submitTool(peer,kind);
        await page.waitForFunction(k=>localStorage.getItem(k)!==null,key);
        assert.deepEqual(toolActual(kind,await rawTool(page,key)),peerValue);
        await submitTool(page,kind);
        assert.deepEqual(toolActual(kind,await rawTool(page,key)),peerValue);
        assert.equal(await field.inputValue(),toolValue(kind,next));
        assert.match(await toolError(page,kind),/窗口/);
        if(kind==='words'){
          page.once('dialog',d=>d.accept());
          await page.locator('[data-tk-reload]').click();
        }else{
          await page.locator('form.author-form [data-close]').click();
          await showTool(page,kind);
        }
        assert.equal(await field.inputValue(),toolValue(kind,peerValue));
        // 与此同时按保存，即使旧值相同也只能有一窗持有本项的写入权限。
        if(await peer.evaluate(()=>!!navigator.locks?.request)){
          const lock='moyu.studio.writingTool:'+kind+':'+book.id;
          await peer.evaluate(lock=>new Promise((ready,reject)=>{
            navigator.locks.request(lock,()=>new Promise(release=>{
              window.ekRelease=release;ready();
            })).catch(reject);
          }),lock);
          try{
            await field.fill(toolValue(kind,next));await submitTool(page,kind);
            assert.deepEqual(toolActual(kind,await rawTool(page,key)),peerValue);
            assert.equal(await field.inputValue(),toolValue(kind,next));
            assert.match(await toolError(page,kind),/另一窗口正在保存/);
          }finally{await peer.evaluate(()=>window.ekRelease())}
        }
      });
      await test(title+'读不到原记录时禁止保存，恢复读取后目标和历史不丢失',async({page,book})=>{
        const key=toolKeys[kind]+book.id;
        const start=kind==='daily'?'{"dailyGoal":2000,"days":{"2026-01-01":137}}':JSON.stringify(old);
        await page.evaluate(([k,v])=>localStorage.setItem(k,v),[key,start]);
        const field=await showTool(page,kind);
        await field.fill(toolValue(kind,next));
        await simulateStorage(page,key,'read');await submitTool(page,kind);
        await simulateStorage(page,key,'ok');
        assert.equal(await rawTool(page,key),start);
        assert.match(await toolError(page,kind),/读不到/);
        assert.equal(await field.inputValue(),toolValue(kind,next));
        await submitTool(page,kind);
        const saved=await rawTool(page,key);
        assert.deepEqual(toolActual(kind,saved),next);
        if(kind==='daily')assert.equal(JSON.parse(saved).days['2026-01-01'],137);
      });
      await test(title+'旧窗口在切书后迟到的提交不能修改新书',async({page,book})=>{
        const other=await seed('另一部作品');
        const field=await showTool(page,kind);await field.fill(toolValue(kind,next));
        await page.evaluate(kind=>{
          window.lateToolButton=document.querySelector(kind==='words'?'[data-tk-save-words]':'form.author-form [type=submit]');
        },kind);
        const a=await rawTool(page,toolKeys[kind]+book.id);
        const b=await rawTool(page,toolKeys[kind]+other.id);
        await switchBook(page,other);
        await page.evaluate(()=>window.lateToolButton.click());
        assert.equal(await rawTool(page,toolKeys[kind]+other.id),b);
        assert.equal(await rawTool(page,toolKeys[kind]+book.id),a);
      });
    }
    await test('关注词切换工具保留手改，超额拒绝截断并能去重后重扫',async({page,book})=>{
      const input=await showTool(page,'words');
      const many=Array.from({length:201},(_,i)=>'词'+i).join('，');
      await input.fill(many);
      await page.locator('[data-tk-tab=names]').click();
      await page.locator('[data-tk-tab=sensitive]').click();
      assert.equal(await input.inputValue(),many);
      await submitTool(page,'words');
      assert.equal(await rawTool(page,toolKeys.words+book.id),null);
      assert.match(await toolError(page,'words'),/200/);
      assert.equal(await input.inputValue(),many);
      await input.fill('原稿，原稿\n秋雨');await submitTool(page,'words');
      assert.equal(await input.inputValue(),'原稿，秋雨');
      assert.equal(await page.locator('.studio-tk-hit').count(),1);
      await input.fill('');await submitTool(page,'words');
      assert.equal(await rawTool(page,toolKeys.words+book.id),'[]');
    });
    await test('关注词记录损坏时保留原文，重读恢复后才可编辑',async({page,book})=>{
      const key=toolKeys.words+book.id;
      await page.evaluate(k=>localStorage.setItem(k,'["原词"'),key);
      const field=await showTool(page,'words');
      assert.equal(await field.count(),0);
      assert.match(await toolError(page,'words'),/读不到/);
      assert.equal(await rawTool(page,key),'["原词"');
      await page.evaluate(k=>localStorage.setItem(k,'["原词"]'),key);
      await page.locator('[data-tk-reload]').click();
      assert.equal(await field.inputValue(),'原词');
    });
    const todayCount=p=>p.evaluate(()=>{
      const data=MoyuStudioWritingLog.readData();
      return data.days[MoyuStudioWritingLog.dateKey()]||0;
    });
    const applyToolHistory=(p,key)=>p.locator('[data-editor-'+key+']').first().click();
    await test('手打新增字数只统计一次，重做新增和撤销删除不能重复计数',async({page,book})=>{
      const body=page.locator('#chapterBody'),old=await body.inputValue();
      const start=await todayCount(page);
      await body.focus();await body.evaluate(el=>el.setSelectionRange(el.value.length,el.value.length));
      await page.keyboard.insertText('雨后秋山');
      assert.equal(await todayCount(page),start+4);
      await applyToolHistory(page,'undo');
      assert.equal(await body.inputValue(),old);
      await applyToolHistory(page,'redo');
      assert.equal(await body.inputValue(),old+'雨后秋山');
      const redo=await todayCount(page);
      await body.fill(old);
      await applyToolHistory(page,'undo');
      assert.equal(await body.inputValue(),old+'雨后秋山');
      assert.deepEqual([redo,await todayCount(page)],[start+4,start+4]);
      assert.equal(await page.evaluate(()=>syncBackend()),true);
      assert.equal((await read(book)).chapters[0].body,old+'雨后秋山');
      await refreshPosition(page);assert.equal(await todayCount(page),start+4);
    });
    await test('拼音组字不计入日目标，只统计最终确认的两个字',async({page})=>{
      const start=await todayCount(page);
      const field=page.locator('#chapterBody');
      const before=await field.inputValue();
      await field.evaluate(el=>{
        el.focus();const end=el.value.length;el.setSelectionRange(end,end);
        el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        el.setRangeText('qiuyu',end,end,'end');
        el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'qiuyu',isComposing:true}));
      });
      assert.equal(await todayCount(page),start);
      await field.evaluate(el=>{
        const end=el.value.length;el.setRangeText('秋雨',end-5,end,'end');
        el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'秋雨'}));
        el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'秋雨'}));
      });
      assert.equal(await field.inputValue(),before+'秋雨');
      assert.equal(await todayCount(page),start+2);
    });
    await test('自动统计读写受阻不破坏日目标和历史记录，不打断正文保存',async({page,book})=>{
      const key=toolKeys.daily+book.id;
      const raw='{"dailyGoal":4100,"days":{"2026-01-01":1234}}';
      await page.evaluate(([k,v])=>localStorage.setItem(k,v),[key,raw]);
      const body=page.locator('#chapterBody');
      let text=await body.inputValue();
      for(const mode of ['read','fail','miss']){
        text+='春秋';
        await simulateStorage(page,key,mode);
        await body.fill(text);
        assert.equal(await page.evaluate(()=>syncBackend()),true);
        await page.waitForFunction(()=>!MoyuStudioWritingLog.hasPendingHistory());
        await simulateStorage(page,key,'ok');
        assert.equal((await read(book)).chapters[0].body,text);
        assert.equal(await rawTool(page,key),raw);
      }
      await openToolView(page,'dashboard');
      assert.match(await page.locator('.studio-rhythm-panel').innerText(),/部分字数未能记录/);
    });
    await test('非整百的单章和日目标保存并显示实际数值，重开后不回退',async({page,book})=>{
      for(const [kind,target]of [['chapter',4217],['daily',3421]]){
        const input=await showTool(page,kind);
        await input.fill(String(target));await submitTool(page,kind);
        assert.equal(await input.count(),0);
        assert.equal(toolActual(kind,await rawTool(page,toolKeys[kind]+book.id)),target);
        const indicator=page.locator(kind==='chapter'?'[data-studio-chapter-goal]':'.studio-goal-numbers');
        assert.ok((await indicator.innerText()).replace(/,/g,'').includes(String(target)));
        assert.equal(await (await showTool(page,kind)).inputValue(),String(target));
        await page.locator('form.author-form [data-close]').click();
      }
    });
    await test('旧章的写作热力图按日合并，多章合计不覆盖已有的日记录',async({page})=>{
      const samples=await page.evaluate(()=>{
        const now=new Date(2025,1,15,12),updated=new Date(2025,1,14,16).getTime();
        const chapters=[{body:'雨后秋山',updated},{body:'落日孤舟',updated}];
        return [{},{'2025-02-14':15}].map(days=>MoyuStudioWritingLog.computeMetrics(days,3000,chapters,now).weekWords);
      });
      assert.deepEqual(samples,[8,15]);
    });
    await test('日目标编辑时另窗新增字数，保存日目标仍保留新字数和原稿',async({page,book})=>{
      const peer=await openSibling(page,book);
      const field=await showTool(page,'daily');
      await field.fill('6300');
      const body=peer.locator('#chapterBody'),old=await body.inputValue();
      const count=await todayCount(peer);
      await body.fill(old+'桥头柳');
      assert.equal(await peer.evaluate(()=>syncBackend()),true);
      await submitTool(page,'daily');
      assert.equal(toolActual('daily',await rawTool(peer,toolKeys.daily+book.id)),6300);
      assert.equal(await todayCount(peer),count+3);
      assert.equal((await read(book)).chapters[0].body,old+'桥头柳');
    });
    const waitHistory=p=>p.waitForFunction(()=>!MoyuStudioWritingLog.hasPendingHistory());
    const holdDaily=async(p,id)=>{
      await p.evaluate(id=>new Promise((held,reject)=>{
        navigator.locks.request('moyu.studio.writingTool:daily:'+id,()=>new Promise(release=>{
          window.epReleaseDaily=release;held();
        })).catch(reject);
      }),id);
      return ()=>p.evaluate(()=>window.epReleaseDaily());
    };
    await test('同书日目标锁阻塞时手打立即可见，切书仍按原书累加且未完成前提醒退出',async({page,book})=>{
      assert.equal(await page.evaluate(()=>!!navigator.locks?.request),true);
      const other=await seed('字数独立的另一本书'),peer=await openSibling(page,book);
      const key=toolKeys.daily+book.id,next=toolKeys.daily+other.id;
      const old=await rawTool(page,key),originalOther=await rawTool(page,next);
      const body=page.locator('#chapterBody'),text=await body.inputValue(),count=await todayCount(page);
      const release=await holdDaily(peer,book.id);
      try{
        await body.fill(text+'山河');await body.fill(text+'山河春秋');
        assert.equal(await body.inputValue(),text+'山河春秋');
        assert.equal(await todayCount(page),count+4);
        assert.equal(await rawTool(page,key),old);
        assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('writing-log')));
        assert.equal(await page.evaluate(()=>syncBackend()),true);
        assert.equal((await read(book)).chapters[0].body,text+'山河春秋');
        await switchBook(page,other);
        assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('writing-log')));
        assert.equal(await rawTool(page,next),originalOther);
        // 由当前持锁窗口写入不同的目标，再放行原窗口的统计。
        assert.equal(await peer.evaluate(()=>MoyuStudioWritingLog.setDailyGoal(6173)),6173);
      }finally{await release()}
      await waitHistory(page);
      assert.equal(await rawTool(page,next),originalOther);
      assert.equal(toolActual('daily',await rawTool(page,key)),6173);
      assert.equal(await todayCount(peer),count+4);
      assert.ok(!await page.evaluate(()=>workspaceCloseReasons().includes('writing-log')));
    });
    await test('两窗排队累加同日字数，按输入日期处理跨日，保持原目标',async({page,book})=>{
      assert.equal(await page.evaluate(()=>!!navigator.locks?.request),true);
      const peer=await openSibling(page,book),key=toolKeys.daily+book.id;
      const start={dailyGoal:4811,days:{'2025-10-01':31,'2025-10-02':7}};
      await page.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,start]);
      const release=await holdDaily(peer,book.id);
      try{
        for(const [p,n]of [[page,4],[peer,6]])await p.evaluate(n=>{
          MoyuStudioWritingLog.recordDelta(n,new Date(2025,9,1,23,59,59));
          MoyuStudioWritingLog.recordDelta(n+1,new Date(2025,9,2,0,0,1));
        },n);
        assert.deepEqual(JSON.parse(await rawTool(page,key)),start);
      }finally{await release()}
      await Promise.all([waitHistory(page),waitHistory(peer)]);
      assert.deepEqual(JSON.parse(await rawTool(page,key)),{dailyGoal:4811,days:{'2025-10-01':41,'2025-10-02':19}});
    });
    await test('两种协调方式都不可用时单窗自动统计立即可读并保留原目标',async({page,book})=>{
      const key=toolKeys.daily+book.id;
      const raw=await page.evaluate(key=>{
        Object.defineProperty(window,'indexedDB',{value:undefined,configurable:true});
        Object.defineProperty(navigator,'locks',{value:undefined,configurable:true});
        localStorage.setItem(key,JSON.stringify({dailyGoal:4321,days:{'2025-10-01':8}}));
        MoyuStudioWritingLog.recordDelta(4,new Date(2025,9,1,12));
        return [MoyuStudioWritingLog.hasPendingHistory(),JSON.parse(localStorage.getItem(key))];
      },key);
      assert.deepEqual(raw,[false,{dailyGoal:4321,days:{'2025-10-01':12}}]);
    });
    await test('两窗无网页写入锁时，网页数据库仍按顺序累计字数并保留目标',async({page,book})=>{
      const peer=await openSibling(page,book),key=toolKeys.daily+book.id;
      const date='2025-10-02';
      await page.evaluate(k=>localStorage.setItem(k,JSON.stringify({dailyGoal:4327,days:{}})),key);
      await peer.waitForFunction(k=>!!localStorage.getItem(k),key);
      await Promise.all([page,peer].map((p,i)=>p.evaluate(i=>{
        Object.defineProperty(navigator,'locks',{value:undefined,configurable:true});
        if(!window.indexedDB?.open)throw new Error('未提供本机数据库');
        MoyuStudioWritingLog.recordDelta(i+5,new Date(2025,9,2,12));
        return MoyuStudioWritingLog.readData();
      },i)));
      await Promise.all([waitHistory(page),waitHistory(peer)]);
      await Promise.all([page,peer].map(p=>p.waitForFunction(({key,date})=>
        JSON.parse(localStorage.getItem(key)).days[date]===11,{key,date})));
      assert.deepEqual(JSON.parse(await rawTool(page,key)),{dailyGoal:4327,days:{[date]:11}});
    });
    await test('下一窗暂未看见设置回执时不能先写旧值，读到后只能提交一次',async({page})=>{
      const result=await page.evaluate(async()=>{
        const key='moyu.studio.settingsReceipt',name='moyu.test.counter';
        await authorWithLocalSettingsLock(name,()=>localStorage.setItem(name,'1'));
        const before=localStorage.getItem(key);
        const get=Storage.prototype.getItem;
        let attempts=0,writes=0;
        Storage.prototype.getItem=function(k){
          if(k===key&&++attempts<=2)return 'stale';
          return get.call(this,k);
        };
        try{
          const saved=await authorWithLocalSettingsLock(name,()=>{
            ++writes;
            const at=attempts;
            localStorage.setItem(name,String(Number(localStorage.getItem(name))+1));
            return at;
          });
          return [saved>=3,writes,localStorage.getItem(name),localStorage.getItem(key)!==before];
        }finally{Storage.prototype.getItem=get}
      });
      assert.deepEqual(result,[true,1,'2',true]);
    });
    await test('协调写入中断时提交前应报错，已提交后不能重复新增',async({page})=>{
      const counts=await page.evaluate(async()=>{
        const key='moyu.studio.settingsReceipt',name='moyu.test.counter';
        const set=Storage.prototype.setItem,put=IDBObjectStore.prototype.put;
        let writes=0,aborted=false,blocked=false;
        const save=()=>authorWithLocalSettingsLock(name,()=>++writes);
        try{
          IDBObjectStore.prototype.put=function(v,k){
            if(this.name==='receipt')throw new Error('模拟数据库写入失败');
            return put.apply(this,arguments);
          };
          try{await save()}catch{aborted=true}
          finally{IDBObjectStore.prototype.put=put}
          const first=writes;
          // 先确认能正常发布一个编号，随后只阻断末尾的进度标记。
          const once=await save();
          Storage.prototype.setItem=function(k,v){
            if(k===key)throw new Error('模拟末尾通知失败');
            return set.call(this,k,v);
          };
          const next=await save();
          Storage.prototype.setItem=set;
          try{await save()}catch{blocked=true}
          return [aborted,first,once,next,blocked,writes];
        }finally{IDBObjectStore.prototype.put=put;Storage.prototype.setItem=set}
      });
      assert.deepEqual(counts,[true,0,1,2,true,2]);
    });
});
