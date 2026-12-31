'use strict';

const assert = require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({api,test,prepareTwin,seed,switchBook})=>{
  const stage = (page,text)=>page.evaluate(value=>{
    authorSetBlueprintField('premise',value);
    authorStageBlueprint();
  },text);
  const save = page=>page.evaluate(()=>authorSaveBlueprint());
  const remote = async book=>(await api(book.id,'/api/blueprint')).blueprint.premise;
  const prepareConflict = async(page,book)=>{
    const peer=await prepareTwin(page,book);
    await stage(page,'甲的本机规划');
    await stage(peer,'乙先保存');
    assert.equal(await save(peer),true);
    assert.equal(await save(page),false);
    assert.equal(await page.evaluate(()=>!!authorBlueprintConflict),true);
    return peer;
  };
  await test('P05 双窗规划冲突经工作台整体刷新仍需明确选择',async({page,book})=>{
    await prepareConflict(page,book);
    await page.evaluate(()=>window.MoyuStudioCenter.reloadAll());
    assert.equal(await page.evaluate(()=>!!authorBlueprintConflict),true);
    assert.equal(await save(page),false);
    assert.equal(await remote(book),'乙先保存');
    assert.equal(await page.evaluate(()=>authorReadBlueprintDraft().blueprint.premise),'甲的本机规划');
    await page.evaluate(()=>authorMergeBlueprint());
    await page.locator('[data-blueprint-choice]').first().selectOption('local');
    const form=page.locator('.author-form').filter({has:page.locator('[data-blueprint-choice]')});
    await form.locator('button[type=submit]').click();
    await form.waitFor({state:'detached'});
    assert.equal(await remote(book),'甲的本机规划');
  });
  await test('P06 工作台第一次没有读到规划，重试时保留当前窗口的离线稿',async({page,book})=>{
    const peer=await prepareTwin(page,book);
    await stage(page,'甲离线期间修改');
    await stage(peer,'乙先保存');
    assert.equal(await save(peer),true);
    await page.evaluate(async()=>{
      // 仅复位内存，让主动刷新走首次加载的路径，模拟首次请求失败后重试。
      authorResetBlueprintState();
      await authorEnsureBlueprintReady({force:true});
    });
    assert.equal(await page.evaluate(()=>!!authorBlueprintConflict),true);
    assert.equal(await page.evaluate(()=>authorReadBlueprintDraft().blueprint.premise),'甲离线期间修改');
    assert.equal(await remote(book),'乙先保存');
  });
  await test('P07 旧合并对话框不能用已过期选择覆盖后续规划',async({page,book})=>{
    const peer=await prepareConflict(page,book);
    await page.evaluate(()=>authorMergeBlueprint());
    await stage(peer,'乙再次保存');
    assert.equal(await save(peer),true);
    await page.evaluate(()=>authorEnsureBlueprintReady({force:true}));
    const form=page.locator('.author-form').filter({has:page.locator('[data-blueprint-choice]')});
    await form.locator('button[type=submit]').click();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('.author-form .form-error')).some(item=>item.textContent.includes('重新核对')));
    assert.equal(await remote(book),'乙再次保存');
    assert.equal(await page.evaluate(()=>!!authorBlueprintConflict),true);
    assert.equal(await page.evaluate(()=>authorReadBlueprintDraft().blueprint.premise),'甲的本机规划');
  });

  // 老式卷、章、场景弹窗仍有入口。提交失败后在原窗重试不能生成第二个标识。
  for(const [kind,titleId] of [['卷','volumeTitle'],['章纲','planChapterTitle'],['场景','planSceneTitle']]){
    const rows=bp=>kind==='卷'?bp.volumes:kind==='章纲'?bp.volumes[0].chapters:bp.volumes[0].chapters[0].scenes||[];
    const openForm=async(page,edit)=>{
      await page.evaluate(async({kind,edit})=>{
        await authorEnsureBlueprintReady({force:true});
        const volume=authorBlueprint.volumes[0],chapter=volume.chapters[0];
        if(kind==='卷')authorVolumeForm(edit?volume:undefined);
        else if(kind==='章纲')authorPlannedChapterForm(volume.id,edit?chapter.id:undefined);
        else authorSceneForm(volume.id,chapter.id,edit?chapter.scenes[0].id:undefined);
      },{kind,edit});
      const form=page.locator('.author-form').filter({has:page.locator('#'+titleId)});
      await form.locator('#'+titleId).fill('本机'+kind);
      return form;
    };
    await test('新增'+kind+'第一次保存失败后重试只写一条',async({page,book,setHook})=>{
      const count=rows((await api(book.id,'/api/blueprint')).blueprint).length;
      const form=await openForm(page,false),ids=[];
      setHook(async(route,path,req)=>{
        if(path!=='/api/blueprint'||req.method()!=='PUT')return false;
        ids.push(rows(req.postDataJSON().blueprint).at(-1).id);
        if(ids.length!==1)return false;
        await route.fulfill({status:503,json:{error:'测试中断'}});return true;
      });
      await form.locator('button[type=submit]').click();
      await form.locator('.form-error').filter({hasText:'规划未保存'}).waitFor();
      await form.locator('button[type=submit]').click();
      await form.waitFor({state:'detached'});
      const saved=rows((await api(book.id,'/api/blueprint')).blueprint);
      assert.equal(saved.length,count+1);
      assert.equal(saved.at(-1).title,'本机'+kind);
      assert.ok(ids[0]);
      assert.deepEqual(ids,[ids[0],ids[0]]);
    });
    for(const mode of ['已改','已删']){
      await test(kind+'在别处'+mode+'，刷新后旧窗口拒绝提交且保留输入',async({page,book,setHook})=>{
        const put=bp=>api(book.id,'/api/blueprint',{expected_version:bp.version,blueprint:bp.blueprint},'PUT');
        if(kind==='场景'){
          const data=await api(book.id,'/api/blueprint');
          data.blueprint.volumes[0].chapters[0].scenes=[{id:'s1',title:'雨夜'}];
          await put(data);
        }
        const form=await openForm(page,true);
        const other=await api(book.id,'/api/blueprint');
        if(mode==='已改')rows(other.blueprint)[0].title='另一处修改';
        else rows(other.blueprint).splice(0,1);
        await put(other);
        const original=await api(book.id,'/api/blueprint');
        await page.evaluate(()=>authorEnsureBlueprintReady({force:true}));
        let writes=0;
        setHook((route,path,req)=>{
          if(path==='/api/blueprint'&&req.method()==='PUT')writes++;
          return false;
        });
        await form.locator('button[type=submit]').click();
        await form.locator('.form-error').filter({hasText:'已变化'}).waitFor();
        assert.equal(await form.locator('#'+titleId).inputValue(),'本机'+kind);
        assert.equal(writes,0);
        assert.deepEqual((await api(book.id,'/api/blueprint')).blueprint,original.blueprint);
      });
    }
  }

  // 模型只返回预先准备的章纲，切书、规划读取、保存及章节目录均走本机服务。
  const startRolling=async(page,setHook)=>{
    setHook(async(route,pathname)=>{
      if(pathname!=='/api/studio/conception/chapters')return false;
      await route.fulfill({json:{ok:true,volume_id:'vol_book',source:'rules',
        chapters:[{id:'roll_ch',title:'临时章纲',goal:'寻人',hook:'旧桥'}]}});
      return true;
    });
    await page.evaluate(()=>authorRunRollingOutlineInChat({volumeId:'vol_book'}));
    const toggle=page.locator('[data-activity-strip-toggle]');
    await toggle.waitFor();
    if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
    const title=page.locator('[data-frc="title"]');
    await title.waitFor();
    return page.locator('[data-activity-act="studio-rolling-outline:0"]');
  };
  await test('续排章纲时收到另一张任务卡，章名、目标、钩子和方向不能复原成旧稿',async({page,setHook})=>{
    await startRolling(page,setHook);
    const fields=['[data-feed-roll-hint]','[data-frc="title"]','[data-frc="goal"]','[data-frc="hook"]'];
    const input=['留一点悬念','第九章 灯塔','顺着脚印找人','有人叩门'];
    for(const [index,sel]of fields.entries())await page.locator(sel).fill(input[index]);
    await page.evaluate(()=>{
      MoyuAgentChat.upsertActivity({id:'digest-extra',status:'done',title:'另一章归档结果'});
      document.activeElement.blur();
    });
    await page.locator('[data-studio-activity="digest-extra"]').waitFor();
    assert.deepEqual(await Promise.all(fields.map(sel=>page.locator(sel).inputValue())),input);
  });
  await test('助手收到其他进度后，记忆卡手改的三个字段和取消勾选保持不变',async({page})=>{
    await page.evaluate(()=>authorRunWorldLedgerDigestInChat({chapterId:activeChapter,prefetched:{
      digest:{recap:'旧回顾',hook:'旧悬念',next_brief:'旧承接'},
      ledger_updates:{timeline_events:[{title:'回忆',note:'留作参考'}]}}}));
    const fields=['[data-fd-recap]','[data-fd-hook]','[data-fd-next]'];
    const input=['回顾手改','悬念手改','承接手改'];
    await page.locator('[data-fd-chk]').uncheck();
    for(const [index,sel]of fields.entries())await page.locator(sel).fill(input[index]);
    await page.evaluate(()=>{
      document.activeElement.blur();
      MoyuAgentChat.upsertActivity({id:'other-progress',status:'done',title:'另一项已完成'});
    });
    await page.locator('[data-studio-activity="other-progress"]').waitFor();
    assert.deepEqual(await Promise.all(fields.map(sel=>page.locator(sel).inputValue())),input);
    assert.equal(await page.locator('[data-fd-chk]').isChecked(),false);
  });
  await test('续排章纲点击写入后先切书，旧规划返回时不能写入另一本书',async({page,book,pause,setHook})=>{
    const other=await seed('换书后必须不变');
    const original=await api(other.id,'/api/blueprint');
    const initial=await api(book.id,'/api/blueprint');
    const write=await startRolling(page,setHook);
    const writes=[],pending=pause();
    setHook((route,pathname,req)=>{
      if(pathname==='/api/blueprint'&&req.method()==='GET'&&req.headers()['x-moyu-project']===book.id)return pending.intercept(route);
      if(['/api/blueprint','/api/blueprint/materialize','/api/studio/outline/chapter-ext'].includes(pathname)&&req.method()!=='GET'){
        writes.push([pathname,req.headers()['x-moyu-project']]);
      }
    });
    await page.evaluate(()=>{
      const ask=authorJSON;
      let resolve;
      window.rollingReadFinished=new Promise(done=>{resolve=done});
      authorJSON=async(...args)=>{
        if(args[0]!=='/api/blueprint')return ask(...args);
        authorJSON=ask;
        try{return await ask(...args)}finally{setTimeout(resolve,0)}
      };
    });
    await write.click();
    const reply=await pending.ready();
    assert.equal(reply.status,200);
    assert.equal(await page.evaluate(({id,branch})=>{
      authorRememberProject({id,branch_id:branch});return authorSwitchProject(id);
    },other),true);
    pending.release();
    await page.evaluate(async()=>{await window.rollingReadFinished;await operationChain});
    assert.deepEqual(writes,[]);
    assert.deepEqual((await api(other.id,'/api/blueprint')).blueprint,original.blueprint);
    assert.deepEqual((await api(book.id,'/api/blueprint')).blueprint,initial.blueprint);
    assert.equal(await page.evaluate(()=>requestedProject),other.id);
  });


  const planPath='/api/blueprint',syncPath=planPath+'/materialize',extPath='/api/studio/outline/chapter-ext';
  for(const [failure,label] of [
    ['', '一次完整写入'],
    ['plan','规划已经存好但回复丢失'],
    ['sync','首次建目录被拒'],
    ['synced','目录已经建好但回复丢失'],
    ['ext','首次写入补充资料失败'],
    ['extended','补充资料已保存但回复丢失']
  ])await test('顺延写入 · '+label+'，核对手改、章节顺序和是否重复',async({page,book,setHook})=>{
    const before=(await api(book.id,'/api/state')).chapters;
    const bp=await api(book.id,planPath);
    const write=await startRolling(page,setHook);
    const card=page.locator('[data-studio-activity="studio-rolling-outline"]');
    const title='第四章 桥边来信';
    await card.locator('[data-frc="title"]').fill(title);
    await card.locator('[data-frc="goal"]').fill('拆信');
    const writes=[],targets=[];
    let failed=false;
    setHook(async(route,pathname,req)=>{
      if(req.method()==='GET'||![planPath,syncPath,extPath].includes(pathname))return false;
      writes.push(pathname);
      targets.push([req.headers()['x-moyu-project'],req.headers()['x-moyu-branch']]);
      if(failed||!failure)return false;
      if((failure==='sync'&&pathname===syncPath)||(failure==='ext'&&pathname===extPath)){
        failed=true;
        await route.fulfill({status:503,json:{error:'请重试'}});
        return true;
      }
      if(({plan:planPath,synced:syncPath,extended:extPath})[failure]===pathname){
        failed=true;
        const saved=await route.fetch();
        await route.fulfill({status:503,json:{error:'未获得回执'}});
        assert.equal(saved.ok(),true);
        return true;
      }
      return false;
    });
    await write.click();
    if(failure){
      await write.filter({hasText:'核对并继续同步'}).waitFor();
      assert.equal(failed,true);
      assert.equal(await card.locator('[data-frc="title"]').inputValue(),title);
      await write.click();
    }
    await card.getByText('已顺延写入 1 章章纲',{exact:true}).waitFor();
    assert.equal(await write.count(),0);
    assert.equal(await card.locator('[data-frc]').count(),0);
    const remote=await api(book.id,planPath);
    assert.equal(remote.version,bp.version+2);
    const plans=remote.blueprint.volumes[0].chapters;
    assert.deepEqual(plans.map(ch=>ch.id),['plan_end','roll_ch']);
    assert.ok(!plans[0].chapter_id);
    assert.equal(plans[1].title,title);
    assert.equal(plans[1].goal,'拆信');
    const chapters=(await api(book.id,'/api/state')).chapters;
    assert.deepEqual(chapters.slice(0,2).map(ch=>[ch.id,ch.body]),before.map(ch=>[ch.id,ch.body]));
    assert.deepEqual(chapters.slice(2).map(ch=>ch.title),[title]);
    assert.equal(chapters[2].id,plans[1].chapter_id);
    const meta=await api(book.id,'/api/studio/outline/meta');
    assert.equal(meta.chapter_plan_exts.roll_ch.volume_id,'vol_book');
    assert.ok(targets.every(([pid,bid])=>pid===book.id&&bid===book.branch));
    assert.deepEqual(writes,[planPath,syncPath,...(failure==='sync'?[syncPath]:[]),extPath,...(failure==='ext'?[extPath]:[])]);
  });

  await test('补充资料已入库但回复丢失，重试不能覆盖其他窗口的修改',async({page,book,setHook})=>{
    const write=await startRolling(page,setHook);
    const extWrites=[];
    setHook(async(route,path,req)=>{
      if(path!==extPath||req.method()!=='POST')return false;
      extWrites.push(req.postDataJSON().items[0]);
      if(extWrites.length>1)return false;
      const saved=await route.fetch();
      assert.ok(saved.ok());
      await route.fulfill({status:503,json:{error:'没有收到结果'}});
      return true;
    });
    await write.click();
    await write.filter({hasText:'核对并继续同步'}).waitFor();
    const before=(await api(book.id,'/api/studio/outline/meta')).chapter_plan_exts.roll_ch;
    assert.ok(before?.chapter_id);
    await api(book.id,extPath,{...before,conflict_beat:'另一窗口的手改',expected_ext:before});
    await write.click();
    await page.locator('.studio-feed-ai-summary').filter({hasText:'补充资料已有其他修改'}).waitFor();
    assert.equal(extWrites.length,1);
    assert.equal((await api(book.id,'/api/studio/outline/meta')).chapter_plan_exts.roll_ch.conflict_beat,'另一窗口的手改');
    assert.equal((await api(book.id,'/api/state')).chapters.length,3);
  });
  await test('同一编号、同一版本但章名不同的外部保存，不能当成自己的章纲继续建章',async({page,book,setHook})=>{
    const write=await startRolling(page,setHook);
    const paths=[];
    setHook(async(route,path,req)=>{
      if(req.method()==='GET'||![planPath,syncPath,extPath].includes(path))return false;
      paths.push(path);
      if(path!==planPath||paths.length>1)return false;
      const body=req.postDataJSON();
      body.blueprint.volumes[0].chapters.at(-1).title='另一作者的章纲';
      await api(book.id,path,body,'PUT');
      await route.fulfill({status:503,json:{error:'连接中断'}});
      return true;
    });
    await write.click();
    await write.filter({hasText:'核对并继续同步'}).waitFor();
    await write.click();
    await page.locator('.studio-feed-ai-summary').filter({hasText:'未重复追加'}).waitFor();
    assert.deepEqual(paths,[planPath]);
    assert.equal((await api(book.id,planPath)).blueprint.volumes[0].chapters.at(-1).title,'另一作者的章纲');
    assert.equal((await api(book.id,'/api/state')).chapters.length,2);
  });
  await test('连点两次写入，等待响应时只发一次，手改不会被后续刷新清掉',async({page,book,pause,setHook})=>{
    const write=await startRolling(page,setHook);
    const pending=pause(),paths=[];
    setHook((route,path,req)=>{
      if(req.method()==='GET'||![planPath,syncPath,extPath].includes(path))return false;
      paths.push(path);
      if(path===planPath)return pending.intercept(route);
      return false;
    });
    await page.locator('[data-frc="title"]').fill('手改章名');
    await write.evaluate(b=>{b.click();b.click()});
    assert.equal((await pending.ready()).status,200);
    await page.waitForFunction(()=>document.querySelector('[data-frc="title"]')?.readOnly);
    assert.equal(await page.locator('[data-frc="title"]').inputValue(),'手改章名');
    pending.release();
    await page.getByText('已顺延写入 1 章章纲',{exact:true}).first().waitFor();
    assert.deepEqual(paths,[planPath,syncPath,extPath]);
    assert.equal((await api(book.id,'/api/state')).chapters.at(-1).title,'手改章名');
  });
  await test('使用独立顺延窗口也只追加这一批，包含分场和参与人物',async({page,book,setHook})=>{
    setHook(async(route,path)=>{
      if(path!=='/api/studio/conception/chapters')return false;
      await route.fulfill({json:{ok:true,volume_id:'vol_book',source:'rules',chapters:[
        {id:'roll_window',title:'桥下',goal:'找人',featured_characters:['小路',' 水手 ','小路'],
         scenes:[{id:'scene_roll',title:'灯火',location:'桥下',goal:'找到丢失的灯'}]}
      ]}});
      return true;
    });
    await page.evaluate(()=>{
      const original=authorRunRollingOutlineInChat;
      authorRunRollingOutlineInChat=()=>false;
      try{authorOpenRollingOutlineModal({volumeId:'vol_book'})}finally{authorRunRollingOutlineInChat=original}
    });
    await page.locator('[data-roll-gen]').click();
    await page.locator('[data-rc-f="title"]').fill('桥下的灯');
    await page.locator('[data-roll-apply]').click();
    await page.locator('.studio-roll-modal').waitFor({state:'detached'});
    const chapters=(await api(book.id,'/api/state')).chapters;
    assert.equal(chapters.length,3);
    assert.equal(chapters.at(-1).title,'桥下的灯');
    assert.equal(chapters.at(-1).scenes[0].goal,'找到丢失的灯');
    const meta=(await api(book.id,'/api/studio/outline/meta')).chapter_plan_exts.roll_window;
    assert.deepEqual(meta.featured_entities,['小路','水手']);
    assert.equal(meta.chapter_id,chapters.at(-1).id);
  });

  // 两章先分别绑定到真实卷，再只按界面的卷头、章节和中栏核对归属。
  const prepareVolumes=async(page,book,titles,bindings)=>{
    const state=await api(book.id,'/api/state');
    const original=await api(book.id,'/api/blueprint');
    const volumes=titles.map((title,i)=>({id:'vol_'+i,title,summary:'卷纲'+i,chapters:[]}));
    await api(book.id,'/api/blueprint',{expected_version:original.version,
      blueprint:{...original.blueprint,volumes}},'PUT');
    for(const [i,index] of bindings.entries()){
      await api(book.id,'/api/studio/chapters/assign-volume',{
        chapter_ids:[state.chapters[i].id],volume_id:volumes[index].id});
    }
    assert.deepEqual((await api(book.id,'/api/blueprint')).blueprint.volumes,volumes);
    const stored=(await api(book.id,'/api/state')).chapters;
    assert.deepEqual(stored.map(c=>c.body),state.chapters.map(c=>c.body));
    assert.deepEqual(stored.map(c=>c.volume_id),stored.map((_,i)=>volumes[bindings[i]]?.id||''));
    await reloadGroups(page);
    return stored;
  };
  const reloadGroups=async page=>{
    await page.reload();
    await page.waitForFunction(()=>backendOnline&&view==='editor'&&authorBlueprint&&!!document.querySelector('#chapterBody'));
    await page.locator('[data-library-tab="chapters"]').click();
  };
  const volumeRows=page=>page.locator('#authorChapterTree .chapter-group').evaluateAll(rows=>rows.map(row=>[
    row.querySelector('[data-volume-open]').dataset.volumeOpen,
    Array.from(row.querySelectorAll('[data-chapter]'),b=>b.dataset.chapter)
  ]));
  const openVolume=async(page,id)=>{
    await page.locator('#authorChapterTree [data-volume-open="'+id+'"] h3').click();
    await page.locator('#studioVolumeWorkspace').waitFor();
    return page.locator('#studioVolumeWorkspace [data-volume-jump-chapter]').evaluateAll(items=>items.map(b=>b.dataset.volumeJumpChapter));
  };
  // 创建分卷和归入章节分两步完成，同一次操作的重试只补缺失的部分。
  const assignmentPath='/api/studio/chapters/assign-volume';
  const startAdoption=async(page,twice=false)=>{
    await page.evaluate(()=>authorOpenVolumeInCenter('__ungrouped__'));
    const add=page.locator('[data-volume-create-and-adopt]');
    if(twice)await add.evaluate(button=>{button.click();button.click()});
    else await add.click();
    const form=page.locator('.author-form').filter({has:page.locator('#newVolAdoptTitle')});
    await form.locator('#newVolAdoptTitle').fill('山河');
    await form.locator('#newVolAdoptSummary').fill('一盏灯');
    return {form,submit:form.locator('button[type=submit]'),error:form.locator('.form-error')};
  };
  const verifyAdoption=async(book,summary='一盏灯')=>{
    const saved=(await api(book.id,'/api/blueprint')).blueprint.volumes;
    assert.equal(saved.length,2);
    assert.equal(saved[1].title,'山河');
    assert.equal(saved[1].summary,summary);
    const chapters=(await api(book.id,'/api/state')).chapters;
    assert.deepEqual(chapters.map(c=>c.volume_id),[saved[1].id,saved[1].id]);
    assert.deepEqual(chapters.map(c=>c.id),[book.first,book.second]);
    return saved[1].id;
  };
  for(const step of ['规划未写入','规划回执丢失','归卷未写入','归卷回执丢失']){
    await test('新卷重试 · '+step+'仍只有一个新卷，原文保持不变',async({page,book,setHook})=>{
      const initial=await api(book.id,'/api/state');
      const {form,submit,error}=await startAdoption(page);
      const plans=[],assignments=[];
      const plan=step.startsWith('规划'),lost=step.endsWith('丢失');
      setHook(async(route,path,req)=>{
        const put=path==='/api/blueprint'&&req.method()==='PUT';
        if(put)plans.push(req.postDataJSON().blueprint.volumes.at(-1).id);
        else if(path===assignmentPath)assignments.push(req.postDataJSON().volume_id);
        else return false;
        if(put!==plan||(plan?plans:assignments).length!==1)return false;
        if(lost)await route.fetch();
        await route.fulfill({status:503,json:{error:'测试中断'}});return true;
      });
      await submit.click();
      await error.filter({hasText:/保留|重试/}).waitFor();
      assert.equal(await form.locator('#newVolAdoptSummary').inputValue(),'一盏灯');
      assert.equal(await page.evaluate(()=>authorBlueprint.volumes.length),plan&&!lost?1:2);
      const before=(await api(book.id,'/api/state')).version;
      await submit.click();
      await form.waitFor({state:'detached'});
      const id=await verifyAdoption(book);
      assert.deepEqual(plans,plan&&!lost?[id,id]:[id]);
      assert.deepEqual(assignments,plan?[id]:[id,id]);
      const current=await api(book.id,'/api/state');
      assert.deepEqual(current.chapters.map(c=>c.body),initial.chapters.map(c=>c.body));
      if(!plan&&lost)assert.equal(current.version,before);
    });
  }
  await test('新卷操作连续点击只建一个表单，提交途中修改卷纲时保留后续输入',async({page,book,pause,setHook})=>{
    const {form,submit,error}=await startAdoption(page,true);
    const pending=pause(),plans=[],assignments=[];
    setHook((route,path,req)=>{
      if(path===assignmentPath)assignments.push(req.postDataJSON().volume_id);
      if(path!=='/api/blueprint'||req.method()!=='PUT')return false;
      plans.push(req.postDataJSON().blueprint.volumes.at(-1).id);
      return pending.intercept(route);
    });
    await submit.evaluate(button=>{button.click();button.click()});
    await pending.ready();
    await form.locator('#newVolAdoptSummary').fill('后来添字');
    pending.release();
    await error.filter({hasText:'后续输入'}).waitFor();
    assert.equal(assignments.length,0);
    assert.equal(await form.locator('#newVolAdoptSummary').inputValue(),'后来添字');
    await submit.click();await form.waitFor({state:'detached'});
    const id=await verifyAdoption(book,'后来添字');
    assert.deepEqual(plans,[id,id]);
    assert.deepEqual(assignments,[id]);
  });
  await test('新卷等待保存时关闭表单，不继续归入章节',async({page,book,pause,setHook})=>{
    const {form,submit}=await startAdoption(page);
    const pending=pause(),written=[];
    setHook((route,path,req)=>{
      if(path===assignmentPath)written.push(req.postDataJSON().volume_id);
      return path==='/api/blueprint'&&req.method()==='PUT'?pending.intercept(route):false;
    });
    await submit.click();
    await pending.ready();
    await form.locator('[data-close]').click();
    pending.release();
    await page.waitForFunction(()=>!authorBlueprintPromise&&!independentWrite);
    assert.deepEqual(written,[]);
    assert.deepEqual((await api(book.id,'/api/state')).chapters.map(c=>c.volume_id),['','']);
    assert.equal((await api(book.id,'/api/blueprint')).blueprint.volumes.length,2);
  });
  await test('新卷归入失败后切书重试，原书与新书均不发生误写',async({page,book,setHook})=>{
    const second=await seed('目标书');
    const {form,submit,error}=await startAdoption(page);
    let attempts=0;
    setHook(async(route,path,req)=>{
      if(path!==assignmentPath)return false;
      attempts++;
      await route.fulfill({status:503,json:{error:'归入中断'}});return true;
    });
    await submit.click();
    await error.filter({hasText:'重试'}).waitFor();
    await switchBook(page,second);
    await submit.click();
    await error.filter({hasText:'已切换'}).waitFor();
    assert.equal(await form.locator('#newVolAdoptSummary').inputValue(),'一盏灯');
    assert.equal(attempts,1);
    for(const [target,count] of [[book,2],[second,1]]){
      assert.equal((await api(target.id,'/api/blueprint')).blueprint.volumes.length,count);
      assert.deepEqual((await api(target.id,'/api/state')).chapters.map(c=>c.volume_id),['','']);
    }
  });
  await test('调卷时目标卷已在另一窗口移除，保留原归属并允许旧章节转入有效卷',async({page,book})=>{
    const [one,two]=await prepareVolumes(page,book,['山河','山河'],[0,1]);
    const bp=await api(book.id,'/api/blueprint');
    bp.blueprint.volumes.pop();
    await api(book.id,'/api/blueprint',{expected_version:bp.version,blueprint:bp.blueprint},'PUT');
    if(!await page.locator('.chapter-plan').evaluate(el=>el.open))await page.locator('.chapter-plan > summary').click();
    const sel=page.locator('#chapterVolumeSelect');
    await sel.selectOption('vol_1');
    await page.waitForFunction(()=>{const s=document.querySelector('#chapterVolumeSelect');return s&&!s.disabled&&s.value==='vol_0'});
    assert.deepEqual((await api(book.id,'/api/state')).chapters.map(c=>c.volume_id),['vol_0','vol_1']);
    await reloadGroups(page);
    await openVolume(page,'vol_1');
    await page.locator('[data-volume-move-ch="'+two.id+'"]').selectOption('vol_0');
    await page.waitForFunction(id=>chapter(id)?.volume_id==='vol_0',two.id);
    assert.deepEqual((await api(book.id,'/api/state')).chapters.map(c=>[c.id,c.volume_id,c.body]),
      [[one.id,'vol_0',one.body],[two.id,'vol_0',two.body]]);
  });
  await test('整批归入时另一窗口先移走一章，保留双方当前归属',async({page,book,setHook})=>{
    const {submit,error}=await startAdoption(page);
    let first=true;
    setHook(async(route,path)=>{
      if(path===assignmentPath&&first){
        first=false;
        await api(book.id,assignmentPath,{chapter_ids:[book.second],volume_id:'vol_book'});
      }
      return false;
    });
    await submit.click();
    await error.filter({hasText:'重试'}).waitFor();
    assert.equal(first,false);
    assert.deepEqual((await api(book.id,'/api/state')).chapters.map(c=>c.volume_id),['','vol_book']);
  });
  await test('同名卷新增正文章节和取消归卷均按编号，重开后核对',async({page,book})=>{
    await prepareVolumes(page,book,['山河','山河'],[0,1]);
    await openVolume(page,'vol_1');
    await page.locator('[data-volume-new-chapter]').click();
    await page.waitForFunction(()=>state.chapters.length===3&&chapter()?.volume_id==='vol_1'&&!independentWrite&&!syncInFlight&&!isDirty());
    const added=(await api(book.id,'/api/state')).chapters[2];
    assert.equal(added.volume_id,'vol_1');
    await reloadGroups(page);
    await page.locator('#authorChapterTree [data-chapter="'+added.id+'"]').click();
    assert.equal(await page.locator('#chapterVolumeSelect').inputValue(),'vol_1');
    if(!await page.locator('.chapter-plan').evaluate(el=>el.open))await page.locator('.chapter-plan > summary').click();
    await page.locator('#chapterVolumeSelect').selectOption('');
    await page.waitForFunction(id=>chapter(id)?.volume_id==='',added.id);
    assert.equal((await api(book.id,'/api/state')).chapters[2].volume_id,'');
  });
  for(const initial of ['', 'vol_1', 'vol_0']){
    const status=!initial?'尚未归卷':initial==='vol_1'?'已在目标卷':'已被移到另一卷';
    await test('完章建章 · '+status+'时核对原归属、正文与提示',async({page,book,setHook})=>{
      const state=await api(book.id,'/api/state');
      Object.assign(state.chapters[1],{body:'雨夜已过，山谷间的细流汇聚成湖。'.repeat(12),chapter_goal:'前往山谷',
        scene_plan:'山谷',pov:'第三人称',recap:'入谷',next_brief:'走向湖面'});
      await api(book.id,'/api/state',state,'PUT');
      const [first,second]=await prepareVolumes(page,book,['山河','山河'],[0,1]);
      await page.locator('#authorChapterTree [data-chapter="'+second.id+'"]').click();
      const seen=[];
      setHook(async(route,path,req)=>{
        if(path!==assignmentPath)return false;
        const data=req.postDataJSON();
        const [id]=data.chapter_ids;
        const created=(await api(book.id,'/api/state')).chapters.find(c=>c.id===id);
        seen.push([created.volume_id,data.expected_volume_ids?.[id],data.volume_id]);
        if(initial)await api(book.id,assignmentPath,{chapter_ids:[id],volume_id:initial});
        return false;
      });
      const result=await page.evaluate(async()=>{
        const finish=await actions.finishChapter({skipLedgerModal:true});
        return {ok:finish?.ok,notice:document.querySelector('#toast')?.textContent};
      });
      assert.equal(result.ok,true,JSON.stringify(result));
      assert.deepEqual(seen,[['','','vol_1']]);
      const latest=(await api(book.id,'/api/state')).chapters;
      assert.equal(latest.length,3);
      assert.deepEqual(latest.map(c=>c.body),[first.body,second.body,'']);
      assert.deepEqual(latest.map(c=>c.volume_id),['vol_0','vol_1',initial||'vol_1']);
      if(initial==='vol_0')assert.match(result.notice,/核对下一章的所属分卷/);
      else assert.doesNotMatch(result.notice,/核对下一章的所属分卷/);
    });
  }
  await test('两卷同名时正文和调卷菜单显示卷序，不把相同标题当作同一个选项',async({page,book})=>{
    const [one]=await prepareVolumes(page,book,['山河','山河','渡口'],[1,0]);
    const labels=['第 1 卷 · 山河','第 2 卷 · 山河','渡口'];
    const select=page.locator('#chapterVolumeSelect');
    assert.deepEqual((await select.locator('option').allTextContents()).slice(1),labels);
    assert.equal(await select.inputValue(),'vol_1');
    await openVolume(page,'vol_1');
    const move=page.locator('[data-volume-move-ch="'+one.id+'"]');
    assert.deepEqual(await move.locator('option').allTextContents(),labels);
    assert.equal(await move.inputValue(),'vol_1');
    await page.route('**/api/studio/chapters/assign-volume*',route=>route.fulfill({
      status:409,json:{error:'本次调整未保存'},
    }),{times:1});
    await move.selectOption('vol_0');
    await page.waitForFunction(id=>{
      const field=document.querySelector('[data-volume-move-ch="'+id+'"]');
      return field&&!field.disabled&&field.value==='vol_1';
    },one.id);
    assert.equal((await api(book.id,'/api/state')).chapters.find(c=>c.id===one.id).volume_id,'vol_1');
    await move.selectOption('vol_0');
    await page.waitForFunction(id=>chapter(id)?.volume_id==='vol_0',one.id);
    assert.equal((await api(book.id,'/api/state')).chapters.find(c=>c.id===one.id).volume_id,'vol_0');
  });

  await test('卷纲关联和实稿章名相撞时，本卷前情不会掺入其他卷的内容',async({page,book})=>{
    const [one,two]=await prepareVolumes(page,book,['山河','渡口'],[0,1]);
    const bp=await api(book.id,'/api/blueprint');
    bp.blueprint.volumes[0].chapters=[{id:'plan_twin',title:two.title,goal:'尚未开写'}];
    await api(book.id,'/api/blueprint',{expected_version:bp.version,blueprint:bp.blueprint},'PUT');
    await reloadGroups(page);
    await openVolume(page,'vol_0');
    await page.locator('.studio-vol-recap-box summary').click();
    await page.locator('[data-volume-refresh-recap]').click();
    const digest=await page.locator('#studioVolRollingRecap').inputValue();
    assert.ok(digest.includes(one.title));
    assert.ok(!digest.includes(two.title)&&!digest.includes(two.body),digest);
    await page.evaluate(()=>authorOpenVolumeRecapModal('vol_0'));
    assert.equal(await page.locator('#studioVolRecapText').inputValue(),digest);
  });

  await test('仅有卷名的旧章节遇到两个同名卷，需要指定卷，不能直接写入其中一个',async({page,book})=>{
    const [one]=await prepareVolumes(page,book,['山河','山河'],[1,0]);
    // 模拟历史格式仅保存卷名。作者未选目标卷时不能自动猜编号。
    await page.evaluate(id=>{
      const c=chapter(id);c.volume_id='';c.volume_title='山河';confirmedState=MoyuSync.copy(state);render();
    },one.id);
    assert.equal(await page.evaluate(()=>authorResolveTargetVolumeForNewChapter()),'');
    assert.equal(await page.locator('#chapterVolumeSelect').inputValue(),'');
    assert.equal(await page.locator('[data-open-current-volume]').count(),0);
    await openVolume(page,'title:山河');
    assert.equal(await page.locator('[data-volume-save]').count(),0);
    assert.equal(await page.locator('#studioVolumeTitleInput').count(),0);
    assert.deepEqual(await page.locator('[data-volume-move-ch] option').allTextContents(),
      ['请选择分卷','第 1 卷 · 山河','第 2 卷 · 山河']);
  });

  await test('同名卷按规划顺序分别列出，空卷也能打开，各卷只显示自己的章节',async({page,book})=>{
    const [one,two]=await prepareVolumes(page,book,['山河','山河','山河'],[1,0]);
    assert.deepEqual(await volumeRows(page),[['vol_0',[two.id]],['vol_1',[one.id]],['vol_2',[]]]);
    for(const [id,expected]of [['vol_0',[two.id]],['vol_1',[one.id]],['vol_2',[]]]){
      assert.deepEqual(await openVolume(page,id),expected);
      assert.equal(await page.locator('#studioVolumeSummaryInput').inputValue(),'卷纲'+id.at(-1));
    }
  });
  await test('卷名为“章节”时与未归卷目录相互独立，卷数与章数不混用',async({page,book})=>{
    const [one,two]=await prepareVolumes(page,book,['章节'],[0]);
    assert.deepEqual(await volumeRows(page),[['vol_0',[one.id]],['__ungrouped__',[two.id]]]);
    assert.match(await page.locator('#workbenchChapters .studio-tree-master-meta').innerText(),/1 卷 · \d+\/2 已完稿/);
    assert.deepEqual(await openVolume(page,'vol_0'),[one.id]);
    assert.deepEqual(await openVolume(page,'__ungrouped__'),[two.id]);
  });
  await test('从卷纲把旧卷改成同名，原卷和另一卷的章节在保存和重新打开后不互相挤占',async({page,book})=>{
    const [one,two]=await prepareVolumes(page,book,['山河','旧卷'],[0,1]);
    assert.deepEqual(await openVolume(page,'vol_1'),[two.id]);
    await page.locator('#studioVolumeTitleInput').fill('山河');
    await page.locator('[data-volume-save]').click();
    await page.waitForFunction(()=>document.querySelector('#studioVolumeSaveState')?.textContent.includes('已保存'));
    const expected=[['vol_0',[one.id]],['vol_1',[two.id]]];
    assert.deepEqual((await api(book.id,'/api/blueprint')).blueprint.volumes.map(v=>v.title),['山河','山河']);
    assert.deepEqual(await volumeRows(page),expected);
    const sameTitleOptions=['第 1 卷 · 山河','第 2 卷 · 山河'];
    assert.deepEqual(await page.locator('[data-volume-move-ch="'+two.id+'"] option').allTextContents(),sameTitleOptions);
    await reloadGroups(page);
    assert.deepEqual(await volumeRows(page),expected);
    assert.deepEqual((await page.locator('#chapterVolumeSelect option').allTextContents()).slice(1),sameTitleOptions);
    assert.equal(await page.locator('#chapterVolumeSelect').inputValue(),'vol_0');
    assert.deepEqual(await openVolume(page,'vol_1'),[two.id]);
    assert.deepEqual((await api(book.id,'/api/state')).chapters.map(c=>[c.volume_id,c.body]),[['vol_0',one.body],['vol_1',two.body]]);
  });
  // 控制目录资料的回执顺序，确保尚未读取的指南不会以空表单挂载。
  const metaPath='/api/studio/outline/meta';
  const startLoadingVolume=async(page,pause,setHook)=>{
    await page.waitForFunction(()=>authorBlueprint&&authorOutlineMeta.scope===authorOutlineScopeKey());
    const gate=pause();
    setHook((route,path,req)=>path===metaPath&&req.method()==='GET'&&gate.intercept(route));
    await page.evaluate(()=>{
      authorExpireOutline();
      void authorOpenVolumeInCenter('vol_book');
    });
    assert.equal((await gate.ready()).status,200);
    return gate;
  };
  await test('卷纲载入期间重画界面不提前挂载表单，卷名和指南各写一次',async({page,book,pause,setHook})=>{
    const gate=await startLoadingVolume(page,pause,setHook);
    await page.evaluate(()=>render());
    assert.equal(await page.locator('#studioVolumeWorkspace').count(),0);
    assert.equal(await page.locator('[data-outline-loading][aria-busy=true]').count(),1);
    const writes=[];
    setHook((route,path,req)=>{
      if(req.method()==='PUT'&&path==='/api/blueprint'||
         req.method()==='POST'&&path==='/api/studio/outline/volume-guide')writes.push(path);
      return false;
    });
    gate.release();
    await page.locator('#studioVolumeTitleInput').fill('一封旧信');
    await page.locator('#studioVolMainTarget').fill('找到旧信的主人');
    const form=await page.locator('#studioVolumeWorkspace').elementHandle();
    await page.locator('[data-volume-save]').click();
    await page.waitForFunction(()=>document.querySelector('#studioVolumeSaveState')?.textContent.includes('已保存'));
    assert.equal(await form.evaluate(el=>el.isConnected),true);
    assert.deepEqual(writes,['/api/blueprint','/api/studio/outline/volume-guide']);
    assert.equal((await api(book.id,'/api/blueprint')).blueprint.volumes[0].title,'一封旧信');
    assert.equal((await api(book.id,metaPath)).volume_guides.vol_book.main_target,'找到旧信的主人');
    await reloadGroups(page);
    await page.evaluate(()=>authorOpenVolumeInCenter('vol_book'));
    assert.equal(await page.locator('#studioVolMainTarget').inputValue(),'找到旧信的主人');
  });
  await test('等待卷纲时返回章节，迟到的目录不能重建后打开的总纲表单',async({page,pause,setHook})=>{
    const gate=await startLoadingVolume(page,pause,setHook);
    assert.equal(await page.locator('[data-outline-return]').count(),1);
    await page.locator('[data-outline-return]').click();
    await page.locator('#chapterBody').waitFor();
    await page.evaluate(()=>authorOpenCenterTarget({kind:'book_master'}));
    await page.locator('#studioMasterPremise').fill('不能因目录回复而丢失的设定');
    const field=await page.locator('#studioMasterPremise').elementHandle();
    gate.release();
    await page.waitForFunction(()=>!authorOutlineMetaPromise&&authorOutlineMeta.scope===authorOutlineScopeKey());
    await page.evaluate(()=>new Promise(done=>{requestAnimationFrame(()=>done())}));
    assert.equal(await field.evaluate(el=>el.isConnected),true);
    assert.equal(await page.locator('#studioMasterPremise').inputValue(),'不能因目录回复而丢失的设定');
    assert.equal(await page.locator('#studioVolumeWorkspace').count(),0);
  });
  for(const failure of ['缺字段','服务返回错误']){
    await test('章纲资料'+failure+'时不展示空扩展，重新读取后仍是原内容',async({page,book,setHook})=>{
      await page.waitForFunction(()=>authorBlueprint&&authorOutlineMeta.scope===authorOutlineScopeKey());
      await api(book.id,'/api/studio/outline/chapter-ext',{
        volume_id:'vol_book',plan_id:'plan_end',conflict_beat:'先查旧信再过桥',expected_ext:null
      });
      let blocked=true;
      setHook(async(route,path,req)=>{
        if(!blocked||path!==metaPath||req.method()!=='GET')return false;
        await route.fulfill(failure==='缺字段'?{status:200,json:{volume_guides:{}}}:{status:503,json:{error:'临时故障'}});
        return true;
      });
      await page.evaluate(async()=>{
        authorExpireOutline();
        await authorOpenCenterTarget({kind:'chapter_plan',volumeId:'vol_book',planId:'plan_end'},{ensureOutline:false});
      });
      assert.equal(await page.locator('#studioPlanBeat').count(),0);
      assert.equal(await page.locator('[data-outline-retry]').count(),1);
      await page.waitForFunction(()=>!authorOutlineMetaPromise);
      blocked=false;
      await page.locator('[data-outline-retry]').click();
      await page.locator('#studioPlanBeat').waitFor();
      assert.equal(await page.locator('#studioPlanBeat').inputValue(),'先查旧信再过桥');
      assert.equal(await page.locator('[data-outline-loading]').count(),0);
    });
  }

  const stagePath='/api/studio/outline/stages/generate',guidePath='/api/studio/outline/volume-guide';
  const openStagedVolume=async(page,book)=>{
    const item={id:'st_hand',stage_name:'石桥',overview:'手写故事从旧码头开始。'.repeat(6),
      analysis_thinking:'留下误读信件的疑点',target_entity_snapshot:['灯塔亮起'],review_markdown:'原审稿意见',review_gate:'pass'};
    const {stages}=await api(book.id,'/api/studio/outline/stages/save',{volume_id:'vol_book',stages:[item]});
    await api(book.id,extPath,{plan_id:'plan_end',volume_id:'vol_book',stage_id:stages[0].id,conflict_beat:'手填节拍'});
    await api(book.id,guidePath,{volume_id:'vol_book',main_target:'手填目标',stage_count_hint:2});
    assert.equal(stages[0].review_gate,'');
    const audited=await api(book.id,'/api/studio/outline/stage/audit',{stage_id:stages[0].id,force_offline:true});
    assert.equal(audited.stage.review_gate,'pass');
    await page.evaluate(async()=>{
      await authorEnsureOutlineMetaReady({force:true});
      await authorOpenVolumeInCenter('vol_book');
    });
    return api(book.id,metaPath);
  };
  await test('已有手写阶段时先提示替换范围，取消不发请求且关联保持原样',async({page,book,setHook})=>{
    const before=await openStagedVolume(page,book);
    let question='',calls=0;
    setHook(async(route,path)=>{
      if(path!==stagePath)return false;
      calls++;
      await route.fulfill({status:503,json:{error:'不应请求阶段拆解'}});
      return true;
    });
    page.once('dialog',dialog=>{question=dialog.message();return dialog.dismiss()});
    await page.locator('[data-volume-ai-stages]').click();
    await page.waitForFunction(()=>!document.querySelector('[data-volume-ai-stages]').disabled);
    assert.match(question,/手写内容/);
    assert.match(question,/审稿意见/);
    assert.match(question,/解除 1 条章纲/);
    assert.equal(calls,0);
    assert.deepEqual(await api(book.id,metaPath),before);
    const badge=page.locator('.studio-stage-card .studio-stage-gate');
    assert.match(await badge.innerText(),/审稿通过/);
    await page.locator('#studioVolMainTarget').fill('另寻过河的路');
    const saved=page.waitForResponse(r=>r.url().endsWith(guidePath));
    await page.locator('[data-volume-save]').click();
    assert.equal((await saved).status(),200);
    await page.waitForFunction(()=>document.querySelector('.studio-stage-card .studio-stage-gate')?.textContent.includes('需复审'));
    assert.equal(await page.locator('#studioVolMainTarget').inputValue(),'另寻过河的路');
    const fresh=(await api(book.id,metaPath)).stages_by_volume.vol_book[0];
    assert.equal(fresh.review_gate,'stale');
    assert.equal(fresh.review_markdown,before.stages_by_volume.vol_book[0].review_markdown);
  });
  await test('另一处先增加了阶段，旧窗口直接拆解不得覆盖',async({page,book,setHook})=>{
    await page.evaluate(()=>authorOpenVolumeInCenter('vol_book'));
    const remote=await api(book.id,'/api/studio/outline/stages/save',{
      volume_id:'vol_book',stages:[{id:'st_peer',stage_name:'另一窗刚写的阶段'}]
    });
    let body;
    setHook(async(route,path,req)=>{
      if(path!==stagePath)return false;
      body=req.postDataJSON();
      await route.continue({postData:JSON.stringify({...body,force_offline:true})});
      return true;
    });
    const response=page.waitForResponse(r=>r.url().endsWith(stagePath));
    await page.locator('[data-volume-ai-stages]').click();
    assert.equal((await response).status(),409);
    assert.deepEqual(body.expected_stages,[]);
    assert.deepEqual((await api(book.id,metaPath)).stages_by_volume.vol_book,remote.stages);
  });
  await test('确认拆解后重读阶段、章纲关联和指南，保留等待期间的输入并能直接保存',async({page,book,pause,setHook})=>{
    const before=await openStagedVolume(page,book),gate=pause();
    const original=(await api(book.id,'/api/state')).chapters;
    let body;
    setHook(async(route,path,req)=>{
      if(path!==stagePath)return false;
      body=req.postDataJSON();
      // 只走真实的本机模板。补写阶段数，模拟生成分支在返回前同时更新了写作指南。
      return gate.intercept({
        fetch:async()=>{
          const result=await route.fetch({postData:JSON.stringify({...body,force_offline:true})});
          if(result.ok())await api(book.id,guidePath,{volume_id:'vol_book',stage_count_hint:4});
          return result;
        },
        fulfill:opts=>route.fulfill(opts)
      });
    });
    page.once('dialog',dialog=>dialog.accept());
    await page.locator('[data-volume-ai-stages]').click();
    const reply=await gate.ready();
    assert.equal(reply.status,200);
    assert.deepEqual(body.expected_stages,before.stages_by_volume.vol_book);
    assert.ok(before.stages_by_volume.vol_book[0].id);
    assert.deepEqual(body.expected_stage_links,{plan_end:before.stages_by_volume.vol_book[0].id});
    assert.deepEqual(body.expected_guide,before.volume_guides.vol_book);
    await page.locator('#studioVolumeSummaryInput').fill('等待期间的新卷纲');
    gate.release();
    await page.waitForFunction(()=>!authorOutlineMetaPromise&&authorOutlineMeta.scope===authorOutlineScopeKey()&&
      authorOutlineMeta.volume_guides.vol_book?.stage_count_hint===4&&
      authorOutlineMeta.chapter_plan_exts.plan_end?.stage_id===''&&
      document.querySelectorAll('.studio-stage-card').length===4);
    assert.equal(await page.locator('#studioVolMainTarget').inputValue(),'手填目标');
    assert.equal(await page.locator('#studioVolumeSummaryInput').inputValue(),'等待期间的新卷纲');
    const response=page.waitForResponse(r=>r.url().endsWith(guidePath));
    await page.locator('[data-volume-save]').click();
    assert.equal((await response).status(),200);
    await page.waitForFunction(()=>document.querySelector('#studioVolumeSaveState')?.textContent.includes('已保存'));
    assert.equal((await api(book.id,planPath)).blueprint.volumes[0].summary,'等待期间的新卷纲');
    const fresh=await api(book.id,metaPath);
    assert.equal(fresh.chapter_plan_exts.plan_end.stage_id,'');
    assert.equal(fresh.chapter_plan_exts.plan_end.conflict_beat,'手填节拍');
    assert.deepEqual(fresh.stages_by_volume.vol_book,reply.data.stages);
    assert.equal(fresh.volume_guides.vol_book.main_target,'手填目标');
    assert.equal(fresh.volume_guides.vol_book.stage_count_hint,4);
    assert.deepEqual((await api(book.id,'/api/state')).chapters.map(c=>c.body),original.map(c=>c.body));
  });
  // 保留真实本机读取，只改变回复抵达时机。独立顺延窗口与聊天卡片有各自的操作控件。
  for(const [source,action] of [
    ['题材','点击生成'],['模型','空格生成'],['题材','移开取消'],['目录','确认写入'],['题材','编辑走向'],['目录','编辑章名']
  ])await test('顺延独立窗口等待'+source+'时'+action+'，只处理原操作',async({page,book,pause,setHook})=>{
    await page.waitForFunction(()=>authorBlueprint&&!authorEditorBlueprintRequest&&!authorOutlineMetaPromise);
    const endpoint={'题材':'/api/studio/conception/catalog','目录':'/api/studio/outline/meta','模型':'/api/ai/status'}[source];
    const pending=pause();
    let requests=0;
    setHook(async(route,path)=>{
      if(path===endpoint)return pending.intercept(route);
      if(path!=='/api/studio/conception/chapters')return false;
      ++requests;
      await route.fulfill({json:{ok:true,volume_id:'vol_book',source:'rules',chapters:[
        {id:'roll_late',title:'桥下',goal:'找人'}
      ]}});
      return true;
    });
    await page.evaluate(source=>{
      if(source==='目录')authorExpireOutline();
      const original=[authorRunRollingOutlineInChat,authorEnsureOutlineMetaReady,authorFetchConceptionCatalog,loadAIStatus];
      window.rollDone=[];
      const track=(key,fn)=>(...args)=>fn(...args).finally(()=>{window.rollDone.push(key)});
      authorRunRollingOutlineInChat=()=>false;
      authorEnsureOutlineMetaReady=track('目录',original[1]);
      authorFetchConceptionCatalog=track('题材',original[2]);
      loadAIStatus=track('模型',original[3]);
      try{authorOpenRollingOutlineModal({volumeId:'vol_book'})}
      finally{[authorRunRollingOutlineInChat,authorEnsureOutlineMetaReady,authorFetchConceptionCatalog,loadAIStatus]=original}
    },source);
    assert.equal((await pending.ready()).status,200);
    await page.waitForFunction(key=>window.rollDone.length===2&&!window.rollDone.includes(key),source);
    const gen=page.locator('[data-roll-gen]'),title=page.locator('[data-rc-f="title"]');
    const edit=action.startsWith('编辑'),apply=action==='确认写入',cancel=action==='移开取消',space=action==='空格生成';
    if(apply||action==='编辑章名'){await gen.click();await title.waitFor()}
    const target=edit?(action==='编辑走向'?page.locator('#studioRollHint'):title):apply?page.locator('[data-roll-apply]'):gen;
    await target.evaluate(el=>{
      window.rollControl=el;window.rollClicks=0;
      el.addEventListener('click',event=>{if(event.isTrusted)++window.rollClicks});
    });
    if(edit){
      await target.fill('笔记');
      await target.evaluate(el=>el.setSelectionRange(1,1));
    }else if(space){await gen.focus();await page.keyboard.down('Space')}
    else{await target.hover();await page.mouse.down()}
    pending.release();
    await page.waitForFunction(()=>window.rollDone.length===3);
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    assert.equal(await target.evaluate(el=>window.rollControl===el),true);
    if(edit){
      assert.equal(await target.evaluate(el=>document.activeElement===el),true);
      await page.keyboard.insertText('内');
      assert.equal(await target.inputValue(),'笔内记');
    }else if(space)await page.keyboard.up('Space');
    else{if(cancel)await page.mouse.move(1,1);await page.mouse.up()}
    if(apply)await page.locator('.studio-roll-modal').waitFor({state:'detached'});
    else if(!cancel&&!edit)await title.waitFor();
    assert.equal(await page.evaluate(()=>window.rollClicks),edit||cancel?0:1);
    assert.equal(requests,cancel||action==='编辑走向'?0:1);
    const final=(await api(book.id,'/api/state')).chapters;
    assert.equal(final.length,apply?3:2);
    if(apply)assert.equal(final.at(-1).title,'桥下');
  });
  // 顺延时先区分自动与明确指定。两扇窗口之间只延迟或拦截指定请求，实际卷、阶段、目录和资料写入书库。
  const rollWithStages=async(ctx,{chat=false,selected=false,move=false,drop=false,wrong=false}={})=>{
    const {page,book,setHook}=ctx;
    const before=await prepareVolumes(page,book,['雾港','归航'],[0,1]);
    const setStages=async(id,rows)=>(await api(book.id,'/api/studio/outline/stages/save',{
      volume_id:id,stages:rows.map(([key,title,start,end])=>({id:key,stage_name:title,start_chapter:start,end_chapter:end}))
    })).stages;
    const [other]=await setStages('vol_0',[['st_old','港口',1,1]]);
    const [start,end]=await setStages('vol_1',[['st_first','下船',2,3],['st_last','重逢',4,9]]);
    await page.evaluate(()=>authorEnsureOutlineMetaReady({force:true}));
    let removed=false;
    const remove=async()=>{
      await api(book.id,'/api/studio/outline/stages/delete',{stage_id:start.id});removed=true;
    };
    const writes=[],requests=[];
    const plans=[{id:'ch_roll_1',title:'到站',goal:'望见站牌'},{id:'ch_roll_2',title:'进门',goal:'推开门'}];
    setHook(async(route,path,req)=>{
      if(path==='/api/studio/conception/chapters'){
        const payload=req.postDataJSON();requests.push([payload.volume_id,payload.stage_id,payload.refinement_note]);
        await route.fulfill({json:{ok:true,source:'rules',volume_id:wrong?'vol_0':'vol_1',active_stage:start,chapters:plans}});
        return true;
      }
      if([planPath,syncPath,extPath].includes(path)&&req.method()!=='GET'){
        writes.push(path);
        if(path===extPath&&drop&&!removed)await remove();
      }
      return false;
    });
    const options=move?{volumeId:'vol_0',stageId:other.id}:{volumeId:'vol_1',stageId:selected?start.id:''};
    if(chat){
      await page.evaluate(o=>authorRunRollingOutlineInChat(o),options);
      const toggle=page.locator('[data-activity-strip-toggle]');
      await toggle.waitFor();
      if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
    }else{
      await page.evaluate(o=>{
        const original=authorRunRollingOutlineInChat;
        authorRunRollingOutlineInChat=()=>false;
        try{authorOpenRollingOutlineModal(o)}finally{authorRunRollingOutlineInChat=original}
      },options);
      if(move){
        const stagePick=page.locator('#studioRollStage');
        await page.locator('#studioRollHint').fill('手写方向保留');
        assert.equal(await stagePick.inputValue(),other.id);
        await page.locator('#studioRollVol').selectOption('vol_1');
        assert.equal(await stagePick.inputValue(),'');
        assert.deepEqual(await stagePick.locator('option').evaluateAll(list=>list.map(i=>i.value)),['',start.id,end.id]);
        await stagePick.selectOption(start.id);
        assert.equal(await page.locator('#studioRollHint').inputValue(),'手写方向保留');
      }
      await page.locator('[data-roll-gen]').click();
    }
    const write=page.locator(chat?'[data-activity-act="studio-rolling-outline:0"]':'[data-roll-apply]');
    const title=page.locator(chat?'[data-frc="title"]':'[data-rc-f="title"]').first();
    if(!wrong){
      await title.waitFor();
      assert.deepEqual(requests,[['vol_1',selected||move?start.id:'',move?'手写方向保留':'']]);
      await title.fill('手改到站');
    }
    return {before,start,end,requests,writes,write,title,remove};
  };
  const confirmRolled=async(ctx,probe,stageId)=>{
    const {page,book}=ctx;
    await page.waitForFunction(()=>!document.querySelector('[data-roll-apply],[data-frc="title"]'));
    const rows=(await api(book.id,'/api/state')).chapters;
    assert.equal(rows.length,4);
    assert.deepEqual(rows.slice(0,2).map(c=>[c.id,c.body]),probe.before.map(c=>[c.id,c.body]));
    assert.deepEqual(rows.slice(2).map(c=>[c.volume_id,c.title]),[['vol_1','手改到站'],['vol_1','进门']]);
    const ext=(await api(book.id,metaPath)).chapter_plan_exts;
    for(const [idx,id]of ['ch_roll_1','ch_roll_2'].entries()){
      assert.equal(ext[id].chapter_id,rows[idx+2].id);
      assert.equal(ext[id].volume_id,'vol_1');
      assert.equal(ext[id].stage_id,stageId);
    }
    assert.equal(probe.requests.length,1);
  };
  for(const chat of [false,true]){
    for(const selected of [false,true]){
      await test((chat?'助手':'窗口')+'顺延两章，'+(selected?'手选阶段只用所选编号':'自动归属不把首章阶段套给下一章'),async ctx=>{
        const probe=await rollWithStages(ctx,{chat,selected});
        await probe.write.click();
        await confirmRolled(ctx,probe,selected?probe.start.id:'');
        assert.deepEqual(probe.writes,[planPath,syncPath,extPath]);
      });
    }
  }
  await test('顺延窗口从前卷改到后卷，不带旧编号，保留手写方向和新选择',async ctx=>{
    const probe=await rollWithStages(ctx,{move:true});
    await probe.write.click();
    await confirmRolled(ctx,probe,probe.start.id);
    assert.deepEqual(probe.writes,[planPath,syncPath,extPath]);
  });
  for(const chat of [false,true]){
    for(const drop of [false,true]){
      await test((chat?'助手':'窗口')+'顺延时另一窗在'+(drop?'目录写入后':'提交前')+'删除阶段，明确改为自动后只补缺项',async ctx=>{
        const probe=await rollWithStages(ctx,{chat,selected:true,drop});
        if(!drop)await probe.remove();
        await probe.write.click();
        await probe.write.filter({hasText:/改为按章号归属并同步|核对并继续同步/}).waitFor();
        assert.deepEqual(probe.writes,drop?[planPath,syncPath,extPath]:[]);
        assert.match(await probe.write.textContent(),/改为按章号归属并同步/);
        assert.equal(await probe.title.inputValue(),'手改到站');
        assert.equal((await api(ctx.book.id,'/api/state')).chapters.length,drop?4:2);
        await probe.write.click();
        await confirmRolled(ctx,probe,'');
        assert.deepEqual(probe.writes,drop?[planPath,syncPath,extPath,extPath]:[planPath,syncPath,extPath]);
      });
    }
  }
  await test('顺延生成回复带回不同分卷，拒收预览且不改书库',async ctx=>{
    const probe=await rollWithStages(ctx,{wrong:true});
    const modal=ctx.page.locator('.studio-roll-modal');
    await modal.getByText(/返回的分卷与选择不一致/).or(probe.title).first().waitFor();
    assert.ok((await modal.textContent()).includes('返回的分卷与选择不一致'));
    assert.equal(await ctx.page.locator('#studioRollVol').inputValue(),'vol_1');
    assert.equal(await probe.write.count(),0);
    assert.deepEqual(probe.writes,[]);
    assert.deepEqual((await api(ctx.book.id,'/api/state')).chapters,probe.before);
  });
  await test('前卷顺延从实际插入的第 2 章开始，保留前后两章和后卷手稿',async ctx=>{
    const {page,book,setHook}=ctx;
    const before=await prepareVolumes(page,book,['渡口','城门'],[0,1]);
    const {stages}=await api(book.id,'/api/studio/outline/stages/save',{volume_id:'vol_0',stages:[
      {id:'st_here',stage_name:'渡船',start_chapter:1,end_chapter:2},
      {id:'st_there',stage_name:'上岸',start_chapter:3,end_chapter:5}
    ]});
    await page.evaluate(()=>authorEnsureOutlineMetaReady({force:true}));
    const previews=[];
    setHook(async(route,path,req)=>{
      if(path!=='/api/studio/conception/chapters')return false;
      if(!req.postDataJSON()?.force_offline){
        await route.abort();return true;
      }
      const response=await route.fetch();
      previews.push(await response.json());
      await route.fulfill({response});
      return true;
    });
    await page.evaluate(()=>authorRunRollingOutlineInChat({volumeId:'vol_0'}));
    const toggle=page.locator('[data-activity-strip-toggle]');
    await toggle.waitFor();
    if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
    const titles=page.locator('[data-frc="title"]');
    await titles.first().waitFor();
    assert.equal(previews.length,1);
    assert.equal(previews[0].source,'offline');
    assert.equal(previews[0].volume_id,'vol_0');
    assert.equal(previews[0].start_ordinal,2);
    assert.equal(previews[0].active_stage.id,stages[0].id);
    assert.equal(await titles.count(),3);
    await titles.first().fill('风过渡口');
    await page.locator('[data-activity-act="studio-rolling-outline:0"]').click();
    await page.getByText('已顺延写入 3 章章纲',{exact:true}).first().waitFor();
    const after=(await api(book.id,'/api/state')).chapters;
    assert.equal(after.length,5);
    assert.deepEqual([after[0],after.at(-1)].map(x=>[x.id,x.body]),before.map(x=>[x.id,x.body]));
    assert.equal(after[1].title,'风过渡口');
    const meta=await api(book.id,metaPath);
    for(const [i,plan] of previews[0].chapters.entries()){
      const item=meta.chapter_plan_exts[plan.id];
      assert.equal(item.chapter_id,after[i+1].id);
      assert.equal(item.volume_id,'vol_0');
      assert.equal(item.stage_id,'');
    }
    await reloadGroups(page);
    const saved=(await api(book.id,'/api/state')).chapters;
    assert.deepEqual(saved.map(x=>[x.id,x.title,x.body]),after.map(x=>[x.id,x.title,x.body]));
  });

  // 手动新增阶段和自动拆解共用全书章号。用另一条请求模拟作者在另一窗口先改了前卷。
  const addStagePath='/api/studio/outline/stages/save';
  const stageRows=async(book,id='vol_1')=>(await api(book.id,metaPath)).stages_by_volume[id]||[];
  const setPhase=async(book,id,index,from,to)=>{
    const row={id:'prior_'+book.id+'_'+id+'_'+index,stage_index:index,stage_name:'旧阶段 '+index,
      start_chapter:from,end_chapter:to};
    return (await api(book.id,addStagePath,{volume_id:id,stages:[row]})).stages;
  };
  const phaseButton=page=>page.locator('[data-volume-add-stage="vol_1"]');
  const addOne=async(page,book,start,index)=>{
    const before=await stageRows(book);
    const received=page.waitForResponse(r=>r.url().endsWith(addStagePath));
    await phaseButton(page).click();
    const result=await received;
    assert.equal(result.status(),200);
    await page.locator('#studioStageStartCh').waitFor({state:'attached'});
    const list=await stageRows(book),last=list.at(-1);
    assert.deepEqual(list.slice(0,-1),before);
    assert.deepEqual([last.stage_index,last.stage_name,last.start_chapter,last.end_chapter],
      [index,'阶段 '+index,start,start+9]);
    assert.equal(await page.locator('#studioStageStartCh').inputValue(),String(start));
    assert.equal(await page.locator('#studioStageEndCh').inputValue(),String(start+9));
    assert.equal(await page.evaluate(()=>authorCenterTarget.stageId),last.id);
    return list;
  };
  await test('V01 手动新增阶段用前卷最新末章，同名分卷不串写',async({page,book})=>{
    const initial=await prepareVolumes(page,book,['山海','山海'],[0,1]);
    await setPhase(book,'vol_0',1,1,7);
    await reloadGroups(page);await openVolume(page,'vol_1');
    const latest=await setPhase(book,'vol_0',1,1,12);
    const saved=await addOne(page,book,13,1);
    await reloadGroups(page);
    assert.deepEqual(await stageRows(book,'vol_0'),latest);
    assert.deepEqual(await stageRows(book),saved);
    assert.deepEqual((await api(book.id,'/api/state')).chapters,initial);
  });
  await test('V02 手动新增阶段取最大末章和最大序号，保留断号和原有阶段',async({page,book})=>{
    await prepareVolumes(page,book,['前','后'],[0,1]);
    await setPhase(book,'vol_1',2,19,29);
    await setPhase(book,'vol_1',5,8,14);
    await reloadGroups(page);await openVolume(page,'vol_1');
    await addOne(page,book,30,6);
  });
  await test('V03 手动新增阶段为没有章纲的前卷留位置，首阶段继续占十章',async({page,book})=>{
    await prepareVolumes(page,book,['空卷','后卷'],[1,1]);
    await openVolume(page,'vol_1');
    await addOne(page,book,2,1);
  });
  await test('V04 手动新增阶段在本卷已变化时停下，重新进入后按新位置续接',async({page,book})=>{
    await prepareVolumes(page,book,['前','后'],[0,1]);
    await openVolume(page,'vol_1');
    const other=await setPhase(book,'vol_1',4,6,9);
    const blocked=page.waitForResponse(r=>r.url().endsWith(addStagePath));
    await phaseButton(page).click();
    assert.equal((await blocked).status(),409);
    await page.waitForFunction(()=>!authorOutlineWrites);
    assert.equal(await phaseButton(page).isEnabled(),true);
    assert.deepEqual(await stageRows(book),other);
    await reloadGroups(page);await openVolume(page,'vol_1');
    await addOne(page,book,10,5);
  });
  await test('V05 手动新增阶段前卷目录被调换，旧页不能沿用错误位置',async({page,book})=>{
    await prepareVolumes(page,book,['甲','乙'],[0,1]);
    await openVolume(page,'vol_1');
    const entry=await api(book.id,planPath);
    entry.blueprint.volumes.reverse();
    await api(book.id,planPath,{expected_version:entry.version,blueprint:entry.blueprint},'PUT');
    const blocked=page.waitForResponse(r=>r.url().endsWith(addStagePath));
    await phaseButton(page).click();
    assert.equal((await blocked).status(),409);
    assert.deepEqual(await stageRows(book),[]);
    await reloadGroups(page);await openVolume(page,'vol_1');
    await addOne(page,book,1,1);
  });
  await test('V06 手动新增阶段慢回信不重提，离页后不自动跳转',async({page,book,setHook,pause})=>{
    await prepareVolumes(page,book,['前','后'],[0,1]);
    await openVolume(page,'vol_1');
    const gate=pause();let count=0;
    setHook((route,path)=>path===addStagePath&&++count&&gate.intercept(route));
    try{
      await phaseButton(page).click();assert.equal((await gate.ready()).status,200);
      assert.equal(await phaseButton(page).isDisabled(),true);
      await phaseButton(page).evaluate(el=>el.click());
      assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),true);
      await page.locator('#studioVolumeWorkspace [data-volume-back-chapter]').first().click();
      await page.locator('#chapterBody').waitFor();
    }finally{gate.release()}
    await page.waitForFunction(()=>!authorOutlineWrites);
    assert.equal(count,1);assert.equal((await stageRows(book)).length,1);
    assert.equal(await page.locator('#chapterBody').isVisible(),true);
  });
  await test('V07 手动新增阶段拒绝空目标、缺少原值和混用整卷替换，已有数据不变',async({book})=>{
    const initial=await setPhase(book,'vol_book',1,1,6);
    const {version}=await api(book.id,planPath);
    const payload={volume_id:'vol_book',append_default:true,expected_stages:initial,
      expected_blueprint_version:version,stages:[]};
    for(const patch of [{expected_stages:undefined},{replace_all:true},{stages:[initial[0]]},{append_default:'yes'}])
      await assert.rejects(api(book.id,addStagePath,{...payload,...patch}),/save 400 /);
    for(const patch of [{expected_blueprint_version:undefined},{volume_id:'已移走',expected_stages:[]}])
      await assert.rejects(api(book.id,addStagePath,{...payload,...patch}),/save 409 /);
    assert.deepEqual(await stageRows(book,'vol_book'),initial);
    assert.deepEqual(await stageRows(book,'已移走'),[]);
  });
  await test('V08 手动新增阶段由前卷章纲数决定起点，保留作者尚未提交的卷纲',async({page,book})=>{
    await prepareVolumes(page,book,['前','后'],[0,1]);
    const entry=await api(book.id,planPath);
    entry.blueprint.volumes[0].chapters=Array.from({length:8},(_,i)=>({id:'plan_'+i,title:'章'+i,goal:'出海'}));
    await api(book.id,planPath,{expected_version:entry.version,blueprint:entry.blueprint},'PUT');
    await setPhase(book,'vol_0',1,1,6);
    await reloadGroups(page);await openVolume(page,'vol_1');
    const note='还没保存的风暴';
    await page.locator('#studioVolMainTarget').fill(note);
    await addOne(page,book,9,1);
    await page.evaluate(()=>authorOpenVolumeInCenter('vol_1'));
    assert.equal(await page.locator('#studioVolMainTarget').inputValue(),note);
  });


  await test('V09 阶段序号有断号，界面显示本卷内实际位置',async({book,page})=>{
    await prepareVolumes(page,book,['序','正卷'],[0,1]);
    await setPhase(book,'vol_1',4,8,11);
    await setPhase(book,'vol_1',9,12,18);
    await reloadGroups(page);await openVolume(page,'vol_1');
    const saved=await addOne(page,book,19,10);
    assert.deepEqual(saved.map(s=>s.stage_index),[4,9,10]);
    assert.match(await page.locator('#studioStageWorkspace .studio-volume-meta').textContent(),/第 3\/3 阶段 · 第 19–28 章/);
    assert.equal((await stageRows(book))[0].stage_name,'旧阶段 4');
  });
  for(const [tag,drop] of [['V10 回复中断',true],['V11 回信带错分卷',false]]){
    await test(tag+'，不跳到错误阶段，再次点击不重复新增',async({page,book,setHook})=>{
      await prepareVolumes(page,book,['前','后'],[0,1]);
      const saved=await setPhase(book,'vol_1',1,3,6);
      await reloadGroups(page);await openVolume(page,'vol_1');
      let attempts=0;
      setHook(async(route,path)=>{
        if(path!==addStagePath||++attempts!==1)return false;
        const real=await route.fetch();
        assert.equal(real.status(),200);
        if(drop)await route.abort('failed');
        else{
          const v=await real.json();v.stages[0].volume_id='vol_0';
          await route.fulfill({response:real,json:v});
        }
        return true;
      });
      const after=page.waitForFunction(()=>!authorOutlineMeta.scope&&!authorOutlineWrites);
      await phaseButton(page).click();await after;
      await page.waitForFunction(()=>!authorOutlineWrites&&!document.querySelector('[data-volume-add-stage]')?.disabled);
      assert.equal(await page.locator('#studioVolumeWorkspace').isVisible(),true);
      const written=await stageRows(book);
      assert.deepEqual(written.slice(0,1),saved);
      assert.equal(written.length,2);
      assert.deepEqual(await stageRows(book,'vol_0'),[]);
      const blocked=page.waitForResponse(r=>r.url().endsWith(addStagePath));
      await phaseButton(page).click();
      assert.equal((await blocked).status(),409);
      assert.deepEqual(await stageRows(book),written);
      await reloadGroups(page);await openVolume(page,'vol_1');
      assert.equal(await page.locator('[data-center-open-stage="'+written[1].id+'"]').count()>0,true);
    });
  }
  await test('V12 同时为同一卷新增两个阶段，书库只接受一份过期前的请求',async({book})=>{
    const {version}=await api(book.id,planPath);
    const payload={volume_id:'vol_book',expected_blueprint_version:version,stages:[],append_default:true,expected_stages:[]};
    const results=await Promise.allSettled([api(book.id,addStagePath,payload),api(book.id,addStagePath,payload)]);
    const rejected=results.filter(r=>r.status==='rejected');
    assert.equal(rejected.length,1);assert.match(String(rejected[0].reason),/save 409 /);
    const accepted=results.find(r=>r.status==='fulfilled').value.stages;
    assert.equal(accepted.length,1);assert.deepEqual([accepted[0].stage_index,accepted[0].start_chapter,accepted[0].end_chapter],[1,1,10]);
    assert.deepEqual(await stageRows(book,'vol_book'),accepted);
  });

  await test('V13 窄屏新阶段的保存键和名称可见，超长卷名不挡底部操作',async({page,book})=>{
    const title='归航'+'长夜尽头'.repeat(120);
    const original=await prepareVolumes(page,book,['渡口',title],[0,1]);
    await page.setViewportSize({width:320,height:640});
    await reloadGroups(page);await openVolume(page,'vol_1');
    await addOne(page,book,2,1);
    const hit=loc=>loc.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    });
    const save=page.locator('#studioStageSaveBtn'),name=page.locator('#studioStageNameInput');
    assert.equal(await hit(save),true);assert.equal(await hit(name),true);
    await name.fill('渡船上的信');await save.click();
    await page.locator('#toast.show').filter({hasText:'阶段故事线已保存'}).waitFor();
    const written=await stageRows(book);
    assert.equal(written[0].stage_name,'渡船上的信');
    await page.setViewportSize({width:568,height:320});
    const last=page.locator('#studioStageWorkspace [data-stage-delete]');
    await last.scrollIntoViewIfNeeded();
    assert.equal(await hit(last),true);
    let message='';
    page.once('dialog',async dialog=>{message=dialog.message();await dialog.dismiss()});
    await last.click();
    assert.match(message,/确认删除这个阶段故事线/);
    assert.deepEqual(await stageRows(book),written);
    assert.deepEqual((await api(book.id,'/api/state')).chapters,original);
  });
  await test('历史阶段标了通过但章号有空档或重叠时，两处只读提示复审，原意见保留',async({page,book,setHook})=>{
    const snapshot=await openStagedVolume(page,book);
    const original=snapshot.stages_by_volume.vol_book[0],visits=[];
    // 模拟上一版存下的通过意见。新版正常审稿入口已拒绝这类不连续的通过结论。
    let rows;
    setHook(async(route,path,req)=>{
      if(path!==metaPath||req.method()!=='GET')return false;
      visits.push(rows[1].start_chapter);
      await route.fulfill({json:{...snapshot,stages_by_volume:{...snapshot.stages_by_volume,vol_book:rows}}});
      return true;
    });
    for(const [start,label] of [[5,'章号有空档，需复审'],[3,'章号重叠，需复审'],[4,'审稿通过']]){
      rows=[{...original,start_chapter:1,end_chapter:3,review_markdown:'保留首段旧审稿'},
        {...original,id:'st_early',stage_name:'渡口',stage_index:2,start_chapter:start,end_chapter:6,review_markdown:'保留后段旧审稿'}];
      await page.evaluate(async()=>{
        await authorEnsureOutlineMetaReady({force:true});
        await authorOpenVolumeInCenter('vol_book');
      });
      const cards=page.locator('#studioVolumeWorkspace .studio-stage-card');
      assert.deepEqual(await cards.locator('.studio-stage-gate').allTextContents(),[label,label]);
      await cards.last().click();
      const detail=page.locator('#studioStageWorkspace');
      await detail.waitFor();
      assert.deepEqual(await detail.locator('.studio-stage-gate').allTextContents(),[label,label]);
      assert.equal(await detail.locator('.studio-stage-gate.is-pass').count(),start===4?2:0);
      assert.match(await detail.locator('.studio-stage-audit-md').textContent(),/保留后段旧审稿/);
      assert.equal((await detail.locator('.studio-stage-audit-head h4').textContent()).includes('上次'),start!==4);
      assert.deepEqual(await page.evaluate(()=>authorOutlineMeta.stages_by_volume.vol_book),rows);
    }
    assert.deepEqual(visits,[5,3,4]);
    assert.deepEqual((await api(book.id,metaPath)).stages_by_volume.vol_book,[original]);
  });
});
