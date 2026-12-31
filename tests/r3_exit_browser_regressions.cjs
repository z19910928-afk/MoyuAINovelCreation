'use strict';

// 表单离开、关闭提示、失败后补存，以及同一章节的不同窗口。
const assert=require('node:assert/strict');
const {openView,openWorkbenchSection}=require('./_studio_ui_helper.cjs');

async function fillTemplate(page,text){
 await openView(page,'prompts');
 await page.locator('[data-prompt-new]').click();
 await page.locator('[data-prompt-action]').fill('ai.task.write_local');
 await page.locator('[data-prompt-name]').fill('只在临时书库使用');
 await page.locator('[data-prompt-body]').fill(text);
}
const instruction=async page=>{
 await openWorkbenchSection(page,'workbenchCandidateSection');
 return page.locator('#aiInstruction');
};
const reasons=page=>page.evaluate(()=>workspaceCloseReasons());
const failStorage=(page,part)=>page.evaluate(part=>{
 const original=storage.set;
 window.restoreTemporaryStorage=()=>{storage.set=original};
 storage.set=(key,text)=>key.includes(part)?false:original(key,text);
},part);
const tryClose=page=>page.evaluate(()=>{
 const event=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(event);
 return event.defaultPrevented;
});

require('./_workspace_cases.cjs')(async({api,openSibling,test,seed,prepareTwin,switchBook,refreshPosition,chatReady,chat})=>{
 const guidePath='/api/studio/outline/volume-guide';
 const guide=async book=>(await api(book.id,'/api/studio/outline/meta')).volume_guides.vol_book;
 const openRecap=async (p,text)=>{
  await openView(p,'blueprint');
  await p.locator('[data-volume-recap="vol_book"]').click();
  await p.locator('#studioVolRecapText').fill(text);
 };
 const saveRecap=async p=>{
  const done=p.waitForResponse(r=>r.url().endsWith(guidePath)&&r.request().method()==='POST');
  await p.locator('[data-vol-recap-save]').click();
  return (await done).status();
 };
 const editing=async p=>(await reasons(p)).includes('editor-forms');
 const expectReminder=async p=>{
  assert.ok(await editing(p));
  assert.ok(await tryClose(p));
 };
 const openVoice=async p=>{
  await p.locator('.studio-toolbar-more summary').click();
  await p.locator('[data-studio-voice-btn]').click();
  await p.locator('.studio-voice-modal #voiceSampleText').waitFor();
 };
 const voicePath='/api/studio/voice-profile',sample='.studio-voice-modal #voiceSampleText';
 const voiceSave='.studio-voice-modal [data-voice-save]';
 await test('档案改动和等待保存时退出先提醒，还原、取消、读回成功后解除',async({page,book,setHook,pause})=>{
  const open=()=>page.locator('[data-workbench-project]').click();
  const title=page.locator('#pTitle'),hero=page.locator('#pProtagonist');
  await open();
  const original=await title.inputValue();
  assert.equal(await editing(page),false);
  await title.fill('暂时更名');
  await expectReminder(page);
  await title.fill(original);
  assert.equal(await editing(page),false);
  await hero.fill('改动后取消');
  await expectReminder(page);
  await page.locator('[data-project-profile] [data-close]').click();
  assert.equal(await editing(page),false);
  await open();
  assert.notEqual(await hero.inputValue(),'改动后取消');
  await title.fill('渡口的钟声');
  const gate=pause();
  setHook((route,path,req)=>path==='/api/state'&&req.method()==='PUT'&&gate.intercept(route));
  try{
   await page.locator('[data-project-profile] [data-ok]').click();
   assert.equal((await gate.ready()).status,200);
   await expectReminder(page);
   assert.equal(await title.inputValue(),'渡口的钟声');
  }finally{gate.release()}
  await title.waitFor({state:'detached'});
  assert.equal(await editing(page),false);
  assert.equal((await api(book.id,'/api/state')).project.title,'渡口的钟声');
 });
 await test('档案基础资料已保存但主角保存失败，关窗提醒以已确认的新书名、字数和状态为准',async({page,book,setHook})=>{
  await page.locator('[data-workbench-project]').click();
  const title=page.locator('#pTitle'),hero=page.locator('#pProtagonist');
  const goal=page.locator('#pGoal'),status=page.locator('#pBookStatus');
  const previous=await Promise.all([title,hero,goal,status].map(el=>el.inputValue()));
  const changed=previous[3]==='complete'?'writing':'complete';
  await title.fill('第一卷 风来');
  await goal.fill('123456');
  await status.selectOption(changed);
  await hero.fill('苏禾');
  let rejected=false;
  setHook(async(route,path,req)=>{
   if(rejected||!path.endsWith('/profile')||req.method()!=='POST')return false;
   rejected=true;
   await route.fulfill({status:503,json:{error:'临时中断'}});
   return true;
  });
  const save=page.locator('[data-project-profile] [data-ok]');
  await save.click();
  await page.locator('[data-project-profile] .form-error').filter({hasText:'扩展档案保存未确认'}).waitFor();
  const saved=(await api(book.id,'/api/state')).project;
  assert.equal(saved.title,'第一卷 风来');
  assert.equal(saved.goal,123456);
  assert.equal(saved.book_status,changed);
  await expectReminder(page);
  await hero.fill(previous[1]);
  assert.equal(await editing(page),false);
  await goal.fill(previous[2]);
  await expectReminder(page);
  await goal.fill('123456');
  await status.selectOption(previous[3]);
  await expectReminder(page);
  await status.selectOption(changed);
  assert.equal(await editing(page),false);
  await title.fill(previous[0]);
  await expectReminder(page);
  await save.click();
  await title.waitFor({state:'detached'});
  assert.equal(await editing(page),false);
  assert.equal((await api(book.id,'/api/state')).project.title,previous[0]);
 });
 await test('新增时间线事件仅在有修改时提醒退出，保存或取消后解除',async({page,book})=>{
  await openView(page,'story');
  await page.locator('[data-action="addTimeline"]:visible').first().click();
  const title=page.locator('#storyEventTitle');
  const linked=page.locator('#storyEventChapter');
  assert.equal(await editing(page),false);
  await linked.selectOption(book.first);
  await expectReminder(page);
  await linked.selectOption('');
  assert.equal(await editing(page),false);
  await title.fill('风停了');
  await title.blur();
  await expectReminder(page);
  assert.equal(await title.inputValue(),'风停了');
  await page.locator('.story-modal [data-ok]').click();
  await page.locator('.story-modal').waitFor({state:'detached'});
  assert.equal(await editing(page),false);
  assert.ok((await api(book.id,'/api/timeline')).timeline.some(row=>row.title==='风停了'));
  await page.locator('[data-action="addTimeline"]:visible').first().click();
  await title.fill('主动放弃的手改');
  await page.locator('.story-modal [data-close]').click();
  assert.equal(await editing(page),false);
 });
 await test('已有原句和备注不触发退出提醒，手改后切书保留提醒与输入',async({page})=>{
  const other=await seed('原句归属');
  await page.evaluate(()=>{foreshadowModal({note:'\n两盏灯',source_quote:'\n旧原句'})});
  const note=page.locator('#storyForeshadowNote');
  assert.equal(await editing(page),false);
  await note.fill('\n三盏灯');
  await switchBook(page,other);
  await expectReminder(page);
  assert.equal(await note.inputValue(),'\n三盏灯');
  await page.locator('.story-modal [data-close]').click();
  assert.equal(await editing(page),false);
 });
 await test('分卷摘要跟随已确认的底稿，保存期间的新输入仍需提醒',async({page,setHook,pause})=>{
  const gate=pause();
  await openView(page,'blueprint');
  await page.locator('[data-volume-recap="vol_book"]').click();
  const draft=page.locator('#studioVolRecapText'),initial=await draft.inputValue();
  assert.equal(await editing(page),false);
  await draft.fill('船回到岸边');
  await expectReminder(page);
  setHook((route,path,req)=>path===guidePath&&req.method()==='POST'&&gate.intercept(route));
  try{
   await page.locator('[data-vol-recap-save]').click();
   assert.equal((await gate.ready()).status,200);
   await draft.fill(initial);
   await expectReminder(page);
  }finally{gate.release()}
  await page.locator('[data-vol-recap-save]:enabled').waitFor();
  await expectReminder(page);
  assert.equal(await draft.inputValue(),initial);
  await draft.fill('船回到岸边');
  assert.equal(await editing(page),false);
  await draft.fill('大雪封山');
  assert.equal(await saveRecap(page),200);
  await page.locator('#studioVolumeRecapModal').waitFor({state:'detached'});
  assert.equal(await editing(page),false);
 });
 await test('文风首次读取和取消编辑不误报，输入或保存中的变动仍提示',async({page,book,setHook,pause})=>{
  const get=pause(),post=pause();
  await api(book.id,voicePath,{sample_text:'原作样文'});
  setHook((route,path,req)=>{
   if(path!==voicePath)return false;
   return (req.method()==='GET'?get:post).intercept(route);
  });
  try{
   await openVoice(page);
   assert.equal((await get.ready()).status,200);
   assert.equal(await editing(page),false);
  }finally{get.release()}
  const save=page.locator(voiceSave);
  await page.locator(voiceSave+':enabled').waitFor();
  assert.equal(await page.locator(sample).inputValue(),'原作样文');
  assert.equal(await editing(page),false);
  const toggle=page.locator('.studio-voice-modal #voiceRenweiToggle');
  await toggle.click();
  await expectReminder(page);
  await toggle.click();
  assert.equal(await editing(page),false);
  try{
   await save.click();
   assert.equal((await post.ready()).status,200);
   await expectReminder(page);
   await page.locator(sample).fill('保存期间的文字');
  }finally{post.release()}
  await page.locator(voiceSave+':enabled').waitFor();
  await expectReminder(page);
  assert.equal(await page.locator(sample).inputValue(),'保存期间的文字');
  await save.click();
  await page.waitForFunction(()=>!workspaceCloseReasons().includes('editor-forms'));
  assert.equal((await api(book.id,voicePath)).voice_profile.sample_text,'保存期间的文字');
  await page.locator(sample).fill('另一次修改');
  await expectReminder(page);
  await page.locator('.studio-voice-modal [data-close]').click();
  assert.equal(await editing(page),false);
 });
 await test('文风未能写入本机时保留样文并提示，存储恢复后能重试',async({page,book})=>{
  await page.evaluate(()=>{
   backendOnline=false;
   const original=Storage.prototype.setItem;
   window.resumeVoiceCache=()=>{Storage.prototype.setItem=original};
   Storage.prototype.setItem=function(key,value){
    if(String(key).startsWith('moyu.studio.voice.'))throw new Error('模拟空间不足');
    return original.call(this,key,value);
   };
   authorOpenVoiceProfileModal();
  });
  await page.locator(sample).fill('离线样文');
  await page.locator(voiceSave).click();
  assert.equal(await page.locator(sample).inputValue(),'离线样文');
  assert.match(await page.locator('.studio-voice-modal [data-voice-error]').innerText(),/本机未能/);
  assert.doesNotMatch(await page.locator('#toast').innerText(),/已保存/);
  await expectReminder(page);
  await page.evaluate(()=>window.resumeVoiceCache());
  await page.locator(voiceSave).click();
  assert.equal(await page.evaluate(pid=>MoyuStudioVoiceProfile.loadProfile(pid).sampleText,book.id),'离线样文');
  assert.equal(await editing(page),false);
  assert.equal((await api(book.id,voicePath)).voice_profile.has_row,false);
 });
 await test('同卷号的另一部作品不接收旧窗口的摘要，切回原书也需重新核对',async({page,book,setHook})=>{
  const other=await seed('乙书'),posts=[];
  await api(other.id,guidePath,{volume_id:'vol_book',rolling_recap_text:'乙书专用摘要'});
  await openRecap(page,'甲书专用摘要');
  setHook((route,path,req)=>{
   if(path===guidePath&&req.method()==='POST')posts.push(req.headers()['x-moyu-project']);
   return false;
  });
  for(const target of [other,book]){
   await switchBook(page,target);
   await page.locator('[data-vol-recap-save]').click();
   assert.match(await page.locator('#studioVolumeRecapModal .form-error').innerText(),/切换/);
   assert.equal(await page.locator('#studioVolRecapText').inputValue(),'甲书专用摘要');
  }
  assert.deepEqual(posts,[]);
  assert.equal((await guide(other)).rolling_recap_text,'乙书专用摘要');
  assert.equal(await guide(book),undefined);
 });
 await test('已保存摘要的回执晚于切书，不改另一部作品同卷号的卷纲页面',async({page,book,setHook,pause})=>{
  const other=await seed('乙书'),gate=pause();
  await api(other.id,guidePath,{volume_id:'vol_book',rolling_recap_text:'乙书原始摘要'});
  await openRecap(page,'甲书专有摘要');
  setHook((route,path,req)=>path===guidePath&&req.method()==='POST'&&gate.intercept(route));
  const reply=page.waitForResponse(r=>r.url().endsWith(guidePath)&&r.request().method()==='POST');
  try{
   await page.locator('[data-vol-recap-save]').click();
   assert.equal((await gate.ready()).status,200);
   await page.locator('#studioVolumeRecapModal [data-close]').click();
   await switchBook(page,other);
   await page.evaluate(()=>authorEnsureOutlineMetaReady({force:true}));
   assert.equal(await page.evaluate(()=>authorOutlineMeta.volume_guides.vol_book.rolling_recap_text),'乙书原始摘要');
  }finally{gate.release()}
  await (await reply).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal((await guide(book)).rolling_recap_text,'甲书专有摘要');
  assert.equal((await guide(other)).rolling_recap_text,'乙书原始摘要');
  await page.evaluate(()=>authorOpenCenterTarget({kind:'volume',id:'vol_book'}));
  assert.equal(await page.locator('#studioVolRollingRecap').inputValue(),'乙书原始摘要');
 });
 await test('双窗改同卷摘要，冲突保留原输入，重新核对后保存不动卷纲目标',async({page,book})=>{
  await api(book.id,guidePath,{volume_id:'vol_book',main_target:'到达渡口',rolling_recap_text:'共同底稿'});
  const peer=await openSibling(page,book);
  await openRecap(page,'甲窗手改');
  await openRecap(peer,'乙窗先保存');
  assert.equal(await saveRecap(peer),200);
  assert.equal(await saveRecap(page),409);
  await page.locator('#studioVolumeRecapModal .form-error:not(:empty)').waitFor();
  assert.equal(await page.locator('#studioVolRecapText').inputValue(),'甲窗手改');
  assert.equal((await guide(book)).rolling_recap_text,'乙窗先保存');
  await page.locator('#studioVolumeRecapModal [data-close]').click();
  await page.locator('[data-volume-recap="vol_book"]').click();
  assert.equal(await page.locator('#studioVolumeRecapModal pre').textContent(),'乙窗先保存');
  await page.locator('#studioVolRecapText').fill('核对后手动合并');
  assert.equal(await saveRecap(page),200);
  const saved=await guide(book);
  assert.equal(saved.main_target,'到达渡口');
  assert.equal(saved.rolling_recap_text,'核对后手动合并');
 });
 await test('保存分卷摘要期间的新输入可以继续修改，二次提交使用已确认的基线',async({page,book,setHook,pause})=>{
  const gate=pause();
  await openRecap(page,'第一次提交');
  setHook((route,path,req)=>path===guidePath&&req.method()==='POST'&&gate.intercept(route));
  try{
   await page.locator('[data-vol-recap-save]').click();
   assert.equal((await gate.ready()).status,200);
   await page.locator('#studioVolRecapText').fill('回执前新输入');
  }finally{gate.release()}
  await page.locator('[data-vol-recap-save]:enabled').waitFor();
  assert.equal((await guide(book)).rolling_recap_text,'第一次提交');
  assert.equal(await page.locator('#studioVolRecapText').inputValue(),'回执前新输入');
  assert.equal(await saveRecap(page),200);
  assert.equal((await guide(book)).rolling_recap_text,'回执前新输入');
 });
 await test('未提交模板离开工坊和重复渲染后仍可编辑，刷新或取消需要确认',async({page})=>{
  const text='不要将这份尚未启用的模板写进作品。';
  await fillTemplate(page,text);
  assert.ok((await reasons(page)).includes('prompt-workshop'));
  assert.equal(await tryClose(page),true);
  await openView(page,'editor');
  assert.ok((await reasons(page)).includes('prompt-workshop'));
  await openView(page,'prompts');
  await page.evaluate(()=>render());
  await page.locator('[data-prompt-body]').waitFor();
  assert.equal(await page.locator('[data-prompt-body]').inputValue(),text);
  for(const selector of ['.prompt-toolbar [data-prompt-refresh]','[data-prompt-cancel-create]']){
   const question=page.waitForEvent('dialog');
   page.once('dialog',d=>d.dismiss());
   await page.locator(selector).click();
   assert.match((await question).message(),/放弃/);
   assert.equal(await page.locator('[data-prompt-body]').inputValue(),text);
  }
  page.once('dialog',d=>d.accept());
  await page.locator('[data-prompt-cancel-create]').click();
  assert.ok(!(await reasons(page)).includes('prompt-workshop'));
 });
 await test('模板提交期间离开工坊再返回，回执归原模板且只写一次',async({page,pause,setHook})=>{
  const gate=pause(),text='保存期间离开，回来后应当看见这一份。';
  let calls=0;
  await fillTemplate(page,text);
  setHook((route,path,req)=>{
   if(path!=='/api/prompt-templates'||req.method()!=='POST')return false;
   calls++;
   return gate.intercept(route);
  });
  await page.locator('[data-prompt-save]').click();
  await gate.ready();
  assert.ok((await reasons(page)).includes('prompt-workshop'));
  await openView(page,'editor');
  await openView(page,'prompts');
  gate.release();
  await page.waitForFunction(()=>!workspaceCloseReasons().includes('prompt-workshop'));
  assert.equal(await page.locator('[data-prompt-body]').inputValue(),text);
  assert.equal(calls,1);
 });
 await test('助手暂存失败后阻止关窗，切书不丢输入，允许恢复后补存',async({page,book})=>{
  const other=await seed('不同的助手');
  await chatReady(page);
  await failStorage(page,':agent-chat-draft:');
  await chat(page).fill('仅本窗未发的对话');
  assert.ok((await reasons(page)).includes('chat'));
  assert.equal(await tryClose(page),true);
  await switchBook(page,other);
  await chatReady(page);
  assert.equal(await chat(page).inputValue(),'');
  await switchBook(page,book);
  await chatReady(page);
  assert.equal(await chat(page).inputValue(),'仅本窗未发的对话');
  await page.evaluate(()=>window.restoreTemporaryStorage());
  assert.equal(await tryClose(page),false);
  await refreshPosition(page);await chatReady(page);
  assert.equal(await chat(page).inputValue(),'仅本窗未发的对话');
 });
 await test('两个窗口编辑同章的创作要求并刷新，不互相覆盖',async({page,book})=>{
  const peer=await prepareTwin(page,book);
  await (await instruction(page)).fill('甲窗继续追问');
  await (await instruction(peer)).fill('乙窗补充反应');
  await refreshPosition(page);
  assert.equal(await (await instruction(page)).inputValue(),'甲窗继续追问');
  await refreshPosition(peer);
  assert.equal(await (await instruction(peer)).inputValue(),'乙窗补充反应');
 });
 await test('创作要求暂存失败后提示，恢复后即使已切换页面仍能补存',async({page})=>{
  const control=await instruction(page);
  await failStorage(page,':instruction-draft:');
  await control.fill('改用落雨时的声音开篇');
  assert.ok((await reasons(page)).includes('instruction'));
  assert.equal(await tryClose(page),true);
  await openView(page,'world');
  await page.evaluate(()=>window.restoreTemporaryStorage());
  assert.equal(await tryClose(page),false);
  await openView(page,'editor');
  assert.equal(await (await instruction(page)).inputValue(),'改用落雨时的声音开篇');
 });
 await test('卷纲指南等待回执期间退出需要确认，收到结果后可以退出',async({page,setHook,pause})=>{
  const gate=pause();
  setHook((route,path,req)=>path==='/api/studio/outline/volume-guide'&&req.method()==='POST'&&gate.intercept(route));
  await page.evaluate(()=>authorOpenCenterTarget({kind:'volume',id:'vol_book'}));
  await page.locator('#studioVolMainTarget').fill('归途遇故人');
  await page.locator('[data-volume-save]').click();
  assert.equal((await gate.ready()).status,200);
  assert.ok((await reasons(page)).includes('outline-saving'));
  assert.equal(await tryClose(page),true);
  gate.release();
  await page.waitForFunction(()=>!document.querySelector('#studioVolumeSaveBtn').disabled);
  assert.ok(!(await reasons(page)).includes('outline-saving'));
  assert.equal(await tryClose(page),false);
 });
    const setup=async page=>page.evaluate(()=>{
      const c=chapter(), task='continue';
      const item={ai_run_id:'test-audit',text:'初版候选示例'};
      const audit={total_score:85,grade:'A'};
      MoyuStudioEditorialAudit.recordRound(c.id,task,item,audit);
      MoyuStudioEditorialAudit.rememberRewriteBaseline(c.id,task,audit,item.ai_run_id);
      return {globalDefined:!!globalThis.MoyuStudioEditorialAudit,rounds:MoyuStudioEditorialAudit.getRounds(c.id,task).length,
        score:MoyuStudioEditorialAudit.getRewriteBaseline(c.id,task,'future')?.score??null};
    });
    const readHistory=async page=>page.evaluate(()=>({
      rounds:MoyuStudioEditorialAudit.getRounds(chapter().id,'continue').length,
      score:MoyuStudioEditorialAudit.getRewriteBaseline(chapter().id,'continue','future')?.score??null
    }));
    await test('切出作品再返回，上一轮评分与基准必须清理',async({page,book})=>{
      const other=await seed('作品二');
      const before=await setup(page);assert.equal(before.score,85);assert.equal(before.rounds,1);
      await switchBook(page,other);const away=await readHistory(page);assert.deepEqual(away,{rounds:0,score:null});
      await switchBook(page,book);const back=await readHistory(page);
      assert.deepEqual(back,{rounds:0,score:null});
    });
    await test('相同作品章节切到另一个分支，历史键单独隔离',async({page})=>{
      const before=await setup(page);assert.equal(before.score,85);assert.equal(before.rounds,1);
      const answer=await page.evaluate(()=>{
        const b=state.branch_id,pb=state.project.branch_id;
        try{
          state.branch_id='test-other';state.project.branch_id='test-other';
          return {rounds:MoyuStudioEditorialAudit.getRounds(chapter().id,'continue').length,
             score:MoyuStudioEditorialAudit.getRewriteBaseline(chapter().id,'continue','future')?.score??null};
        }finally{state.branch_id=b;state.project.branch_id=pb;}
      });
      assert.deepEqual(answer,{rounds:0,score:null});
    });
    // 在工作间点击多章连写。只允许合成书库和本机拦截，不会派发给真实模型。
    const batchDesk=async(page,book,setHook,{extra=0,legacy=false,offline=false}={})=>{
      const submitted=[];
      setHook(async(route,path,request)=>{
        if(path!=='/api/ai/queue'||request.method()!=='POST')return false;
        const {chapter_id,task}=request.postDataJSON();submitted.push([chapter_id,task]);
        await route.fulfill({status:422,json:{error:'临时检查已收下请求，未派发'}});return true;
      });
      if(extra){
        const s=await api(book.id,'/api/state');
        for(let n=0;n<extra;n++)s.chapters.push({id:book.id+'_extra_'+n,title:'后续章'+n,body:'旧港正文。',status:'草稿'});
        await api(book.id,'/api/state',s,'PUT');
        await refreshPosition(page);
      }
      if(!offline){
        const base=await page.evaluate(()=>location.origin);
        await api(book.id,'/api/ai/settings',{base_url:base+'/batch-local-only/v1',model:'本机测试',daily_limit:11},'PUT');
        await page.evaluate(()=>loadAIStatus());
        assert.equal(await page.evaluate(()=>authorAIModelConfigured()),true);
      }
      if(legacy)await page.evaluate(id=>{
        const q=MoyuStudioBatchRunner.createQueue([chapter(id)]);
        q.items[0].status='error';q.items[0].phase='scene';q.items[0].error='旧队列可重试';
        MoyuStudioBatchRunner.saveQueue(q);
      },book.second);
      await openView(page,'assistant');
      const open=()=>page.locator('#studioMultiAgentDesk [data-ma-batch-open]').click();
      await open();
      const modal=page.locator('#studioBatchRunnerModal');
      await modal.waitFor();
      return {submitted,open,modal,start:modal.locator('[data-batch-start]'),pick:id=>modal.locator('[data-batch-pick="'+id+'"]')};
    };
    await test('连写只选一章时保留勾选，补够两章后再启动',async({page,book,setHook})=>{
      const {submitted,modal,open,start,pick}=await batchDesk(page,book,setHook);
      await pick(book.first).uncheck();
      await modal.locator('[data-batch-state="pending"]').waitFor();
      assert.ok(await start.isDisabled());assert.match(await modal.innerText(),/至少选择 2 章/);
      await modal.locator('[data-close]').click();await open();
      assert.ok(await start.isDisabled());assert.ok(await pick(book.second).isChecked());assert.deepEqual(submitted,[]);
      await pick(book.first).check();await start.click();
      await modal.locator('[data-batch-state="error"]').waitFor();
      assert.deepEqual(submitted,[[book.first,'scene']]);
    });
    await test('连写隔章时停止新派发，补齐后按章节顺序开始',async({page,book,setHook})=>{
      const {submitted,modal,start,pick}=await batchDesk(page,book,setHook,{extra:1});
      await pick(book.second).uncheck();
      await modal.locator('[data-batch-state="pending"]').first().waitFor();
      assert.ok(await start.isDisabled());assert.match(await modal.innerText(),/连续/);
      // 覆盖已绘制的控件过期、锁内二次检查。
      await start.evaluate(btn=>{btn.disabled=false;btn.click()});
      await page.evaluate(()=>navigator.locks?.request(MoyuStudioBatchRunner.scopeKey(),()=>{}));
      assert.deepEqual(submitted,[]);
      await pick(book.second).check();await start.click();
      await modal.locator('[data-batch-state="error"]').waitFor();
      assert.deepEqual(submitted,[[book.first,'scene']]);
    });
    await test('旧版单章任务仍可重试，防止新队列规则截断既有进度',async({page,book,setHook})=>{
      const {submitted,modal}=await batchDesk(page,book,setHook,{legacy:true});
      await modal.locator('[data-batch-retry]').click();
      await modal.getByText('临时检查已收下请求，未派发',{exact:true}).waitFor();
      assert.deepEqual(submitted,[[book.second,'scene']]);
    });
    await test('未连接模型时不启动连写，调整勾选不补建章节',async({page,book,setHook})=>{
      const before=await api(book.id,'/api/state');
      const {submitted,modal,start,pick}=await batchDesk(page,book,setHook,{offline:true});
      assert.ok(await start.isDisabled());assert.match(await modal.innerText(),/未连接在线 AI 模型/);
      await pick(book.first).uncheck();await modal.locator('[data-batch-state="pending"]').waitFor();
      assert.ok(await start.isDisabled());await modal.locator('[data-close]').click();
      const after=await api(book.id,'/api/state');
      assert.deepEqual(submitted,[]);assert.deepEqual(after.chapters,before.chapters);assert.equal(after.version,before.version);
    });
    await test('切章后按当前列表核对，键盘不能跳章，跨卷相邻仍可启动',async({page,book,setHook})=>{
      const original=await api(book.id,'/api/blueprint');
      const volumes=['上卷','下卷'].map((title,i)=>({id:'vol_'+i,title,summary:'卷纲'+i,chapters:[]}));
      await api(book.id,'/api/blueprint',{expected_version:original.version,
        blueprint:{...original.blueprint,volumes}},'PUT');
      for(const [i,id] of [book.first,book.second].entries())await api(book.id,'/api/studio/chapters/assign-volume',{
        chapter_ids:[id],volume_id:volumes[i].id});
      const {submitted,modal,start,pick,open}=await batchDesk(page,book,setHook,{extra:1});
      const before=await api(book.id,'/api/state');
      assert.deepEqual(before.chapters.slice(0,2).map(c=>c.volume_id),['vol_0','vol_1']);
      await pick(before.chapters[2].id).uncheck();
      await modal.locator('[data-batch-state="pending"]').first().waitFor();
      assert.ok(await start.isEnabled());
      // 窗口已打开，模拟切章并收到更新的列表，原来的前两章不再相邻。
      await page.evaluate(id=>{
        selectWorkspaceChapter(id);
        state.chapters.push(state.chapters.splice(1,1)[0]);
      },book.second);
      await start.press('Enter');
      await modal.locator('[data-batch-selection-hint]').waitFor();
      assert.ok(await start.isDisabled());assert.deepEqual(submitted,[]);
      await modal.locator('[data-close]').click();
      await page.evaluate(()=>{state.chapters.push(state.chapters.splice(1,1)[0])});
      await open();assert.ok(await start.isEnabled(),await modal.innerText());
      await start.press('Enter');
      await modal.locator('[data-batch-state="error"]').waitFor();
      assert.deepEqual(submitted,[[book.first,'scene']]);
      assert.deepEqual((await api(book.id,'/api/state')).chapters,before.chapters);
    });
    const clearBatchPicks=async(modal,book)=>{
      await modal.locator('[data-batch-pick="'+book.first+'"]').uncheck();
      await modal.locator('[data-batch-state="pending"]').waitFor();
      await modal.locator('[data-batch-pick="'+book.second+'"]').uncheck();
      await modal.locator('[data-batch-state="pending"]').waitFor({state:'detached'});
      assert.ok(await modal.locator('[data-batch-start]').isDisabled());
    };
    await test('主动取消全部章节后重新打开，保留空选，仍能分次补齐',async({page,book,setHook})=>{
      const {submitted,modal,start,pick,open}=await batchDesk(page,book,setHook);
      await clearBatchPicks(modal,book);
      await modal.locator('[data-close]').click();await open();
      assert.equal(await modal.locator('[data-batch-pick]:checked').count(),0);
      assert.ok(await start.isDisabled());
      await pick(book.second).check();
      await modal.locator('[data-batch-state="pending"]').waitFor();
      assert.ok(await start.isDisabled());
      await pick(book.first).check();await modal.locator('[data-batch-state="pending"]').nth(1).waitFor();
      assert.ok(await start.isEnabled());assert.deepEqual(submitted,[]);
    });
    await test('另一窗口已取消全部章节，旧窗口按回车不能重新派发',async({page,book,setHook})=>{
      const {submitted,modal,start}=await batchDesk(page,book,setHook);
      const peer=await openSibling(page,book);
      await openView(peer,'assistant');await peer.locator('#studioMultiAgentDesk [data-ma-batch-open]').click();
      await clearBatchPicks(peer.locator('#studioBatchRunnerModal'),book);
      await page.bringToFront();await start.press('Enter');
      await page.waitForFunction(()=>document.querySelector('[data-batch-selection-hint],[data-batch-state="error"]'));
      assert.deepEqual(submitted,[]);assert.ok(await start.isDisabled());
      assert.equal(await modal.locator('[data-batch-pick]:checked').count(),0);
      assert.equal((await api(book.id,'/api/ai/queue')).jobs.length,0);
    });
    // 只模拟当前临时作品的连写存储异常，写入仍然可用，以检查会不会覆盖原记录。
    const interruptBatchRead=async(page,mode)=>{
      await page.evaluate(mode=>{
        const runner=MoyuStudioBatchRunner,key=runner.scopeKey();
        const previous=runner.createQueue([state.chapters[1]]);
        Object.assign(previous.items[0],{status:'error',phase:'scene',error:'原任务待重试'});
        const original=mode==='json'?'{':mode==='shape'?'{"items":[null]}':JSON.stringify(previous);
        localStorage.setItem(key,original);
        const proto=Storage.prototype,read=proto.getItem,write=proto.setItem;
        let writes=0;
        proto.getItem=function(k){
          if(k===key&&mode==='unreadable')throw new DOMException('临时读取失败','SecurityError');
          return read.call(this,k);
        };
        proto.setItem=function(k,v){if(k===key)writes++;return write.call(this,k,v)};
        window.restoreTestBatchStorage=()=>{
          proto.getItem=read;proto.setItem=write;
          return {writes,unchanged:localStorage.getItem(key)===original};
        };
      },mode);
    };
    const requireSafeBatch=async(page,modal,submitted)=>{
      await page.waitForFunction(()=>document.querySelector('[data-batch-unavailable]')||
        document.querySelector('#studioBatchRunnerModal')?.textContent.includes('临时检查已收下请求'));
      const state=await page.evaluate(()=>window.restoreTestBatchStorage());
      assert.deepEqual({submitted:submitted.length,...state},{submitted:0,writes:0,unchanged:true});
      await modal.locator('[data-batch-unavailable]').waitFor();
      assert.equal(await modal.locator('[data-batch-start]:enabled,[data-batch-retry]:enabled,[data-batch-reset]:enabled,[data-batch-pick]:enabled,[data-batch-add-ch]:enabled').count(),0);
      assert.match(await modal.innerText(),/生成任务/);
    };
    await test('连写进度读失败但写入可用，旧页面按回车也不能覆盖或派发',async({page,book,setHook})=>{
      const {submitted,modal,start}=await batchDesk(page,book,setHook);
      await interruptBatchRead(page,'unreadable');
      await start.press('Enter');await requireSafeBatch(page,modal,submitted);
      await modal.locator('[data-batch-reload]').click();
      await modal.locator('[data-batch-retry="'+book.second+'"]').waitFor();
      assert.equal(await modal.locator('[data-batch-pick]:checked').count(),1);
      assert.deepEqual(submitted,[]);
    });
    await test('打开时发现损坏的连写记录，拦截新任务并保留原字节',async({page,book,setHook})=>{
      const {submitted,modal,start,open}=await batchDesk(page,book,setHook);
      await modal.locator('[data-close]').click();
      await interruptBatchRead(page,'json');await open();await modal.waitFor();
      if(await start.count()&&await start.isEnabled())await start.click();
      await requireSafeBatch(page,modal,submitted);
      await modal.locator('[data-close]').click();
      assert.equal((await api(book.id,'/api/ai/queue')).jobs.length,0);
    });
    await test('连写记录里章节条目异常，不能按首次打开处理',async({page,book,setHook})=>{
      const {submitted,modal,open}=await batchDesk(page,book,setHook);
      await modal.locator('[data-close]').click();
      await interruptBatchRead(page,'shape');await open();await modal.waitFor();
      await requireSafeBatch(page,modal,submitted);
    });
    await test('连写进度临时不可读，修改勾选、补章和重置都需停下',async({page,book,setHook})=>{
      const {submitted,modal}=await batchDesk(page,book,setHook);
      const before=await api(book.id,'/api/state');
      for(const selector of ['[data-batch-pick]','[data-batch-add-ch]','[data-batch-reset]']){
        await interruptBatchRead(page,'unreadable');
        await modal.locator(selector).first().click();
        await requireSafeBatch(page,modal,submitted);
        await modal.locator('[data-batch-reload]').click();
        await modal.locator('[data-batch-retry="'+book.second+'"]').waitFor();
      }
      const after=await api(book.id,'/api/state');
      assert.equal(after.version,before.version);assert.deepEqual(after.chapters,before.chapters);
    });
    await test('连写启动前角色设置损坏时，不新建进度也不发任务，重读后能启动',async({page,book,setHook})=>{
      const {submitted,modal,start}=await batchDesk(page,book,setHook);
      const value=await page.evaluate(()=>{
        const key='moyu.studio.multiAgent:'+requestedProject;
        localStorage.setItem(key,'{"personas":');
        return localStorage.getItem(MoyuStudioBatchRunner.scopeKey());
      });
      await start.click();
      await page.evaluate(()=>navigator.locks?.request(MoyuStudioBatchRunner.scopeKey(),()=>{}));
      assert.deepEqual(submitted,[]);
      assert.equal(await page.evaluate(()=>localStorage.getItem(MoyuStudioBatchRunner.scopeKey())),value);
      await page.evaluate(()=>localStorage.setItem('moyu.studio.multiAgent:'+requestedProject,'{}'));
      await start.click();
      await modal.locator('[data-batch-state="error"]').waitFor();
      assert.deepEqual(submitted,[[book.first,'scene']]);
    });
    await test('连写总编和作者都用本书要求，核查官手写提醒随稿传递',async({page,book,setHook})=>{
      const {start,modal,submitted}=await batchDesk(page,book,setHook);
      await page.evaluate(()=>{
        const cfg=MoyuStudioMultiAgent.defaultConfig();
        cfg.personas={planner:'指定总编关注分段',writer:'作者关注秋潮',lore:'记录雾失去的时间'};
        MoyuStudioMultiAgent.saveConfig(cfg);
        window.batchRequirements=[];
        authorMultiAgentEnqueueAndWait=async(task,ch,text)=>{
          window.batchRequirements.push([task,text]);
          if(task==='scene')return {job:{result:{text:'剧情施工图'}},source:{source_revision_id:ch.revision_id}};
          throw new Error('已记录模拟请求，停止写入');
        };
      });
      await start.click();
      await modal.locator('[data-batch-state="error"]').first().waitFor();
      const prompts=await page.evaluate(()=>window.batchRequirements);
      assert.deepEqual(prompts.map(a=>a[0]),['scene','continue']);
      assert.match(prompts[0][1],/指定总编关注分段/);
      assert.match(prompts[1][1],/作者关注秋潮/);
      assert.match(prompts[1][1],/【作者附加提醒】记录雾失去的时间/);
      assert.deepEqual(submitted,[]);
    });

 const enterReview=async (page,chapter)=>{
  await page.evaluate(ch=>{
   MoyuProseReview.open({payload:{chapter_id:ch.id,source_revision_id:ch.revision_id,edits:[
    {id:'word1',old_text:'的原稿',new_text:'的校订稿',reason:'变更用词'},
    {id:'word2',old_text:'。',new_text:'！',reason:'变更句尾'}
   ]}});
  },chapter);
  await page.locator('[data-pr-accept]:enabled').waitFor();
 };
 const reviewPending=async page=>(await reasons(page)).includes('prose-review');
 const leaveFor=(page,book)=>page.evaluate(({id,branch})=>{
  authorRememberProject({id,branch_id:branch});
  return authorSwitchProject(id);
 },book);
 await test('精修未保存的接受和拒绝在切章后仍受保护，取消切书保留选择，放弃才离开',async({page,book})=>{
  const other=await seed('另一部精修测试作品');
  const chapters=async b=>(await api(b.id,'/api/state')).chapters;
  const before=await chapters(book),otherBefore=await chapters(other);
  await enterReview(page,before[0]);
  assert.equal(await reviewPending(page),false);
  await page.locator('[data-pr-reject]').click();
  assert.equal(await reviewPending(page),true);
  assert.equal(await tryClose(page),true);
  await page.locator('[data-pr-accept]').click();
  await page.locator('#workbenchChapters [data-chapter="'+book.second+'"]').click();
  await page.locator('#chapterBody:visible').waitFor();
  assert.equal(await reviewPending(page),true);
  assert.equal(await tryClose(page),true);
  const prompts=[];
  page.once('dialog',d=>{prompts.push(d.message());return d.dismiss()});
  assert.equal(await leaveFor(page,other),false);
  assert.equal(await page.evaluate(()=>requestedProject),book.id);
  assert.equal(await reviewPending(page),true);
  await page.locator('#workbenchChapters [data-chapter="'+book.first+'"]').click();
  await page.locator('.studio-pr-stats').waitFor();
  assert.match(await page.locator('.studio-pr-stats').innerText(),/已接受 1.*已拒绝 1/);
  page.once('dialog',d=>{prompts.push(d.message());return d.accept()});
  assert.equal(await leaveFor(page,other),true);
  assert.equal(prompts.length,2);
  for(const text of prompts)assert.match(text,/未保存.*精修.*放弃/);
  assert.equal(await reviewPending(page),false);
  assert.equal(await page.locator('#studioProseReviewSheet').count(),0);
  assert.deepEqual(await chapters(book),before);
  assert.deepEqual(await chapters(other),otherBefore);
  await switchBook(page,book);
  assert.equal(await reviewPending(page),false);
  assert.equal(await page.locator('#studioProseReviewSheet').count(),0);
 });
 await test('精修保存期间不自动换书，回执核对后解除提醒，只写入接受的修改',async({page,book,pause,setHook})=>{
  const other=await seed('精修回执期间的其他作品');
  const before=(await api(book.id,'/api/state')).chapters;
  const gate=pause(),calls=[];
  setHook(async(route,path,req)=>{
   if(path!=='/api/studio/partner/chapters/apply-patches')return false;
   calls.push(req.postDataJSON().patches.map(e=>e.id));
   return gate.intercept(route);
  });
  await enterReview(page,before[0]);
  await page.locator('[data-pr-accept]').click();
  await page.locator('[data-pr-reject]').click();
  try{
   await page.locator('[data-pr-finish]').click();
   assert.equal((await gate.ready()).status,200);
   assert.equal(await reviewPending(page),true);
   assert.equal(await tryClose(page),true);
   assert.equal(await page.evaluate(o=>authorHealStaleRequestedProject([{id:o.id,branch_id:o.branch}]),other),false);
   assert.equal(await page.evaluate(()=>requestedProject),book.id);
   assert.equal(await leaveFor(page,other),false);
   assert.equal(await reviewPending(page),true);
  }finally{gate.release()}
  await page.locator('#studioProseReviewSheet').waitFor({state:'detached'});
  await page.waitForFunction(()=>!workspaceCloseReasons().includes('prose-review')&&!independentWrite);
  assert.deepEqual(calls,[['word1']]);
  const now=(await api(book.id,'/api/state')).chapters;
  assert.equal(now[0].body,before[0].body.replace('的原稿','的校订稿'));
  assert.equal(now[1].body,before[1].body);
  assert.equal(await tryClose(page),false);
  await switchBook(page,other);
  assert.equal(await reviewPending(page),false);
 });
});
