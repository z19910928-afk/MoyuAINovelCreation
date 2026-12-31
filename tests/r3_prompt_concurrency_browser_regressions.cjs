'use strict';

// 本机服务和独立样书。暂停甲窗已经准备提交的请求，让乙窗先写入。
const assert=require('node:assert/strict');
const {openView}=require('./_studio_ui_helper.cjs');
require('./_workspace_cases.cjs')(async({test,api,latch,untilReady,openSibling,seed})=>{
 const promptURL='/api/prompt-templates';
 const field=page=>page.locator('#bpPromptTextarea');
 const commit=page=>page.locator('[data-bp-save-prompt]');
 const open=async(page,key)=>{
  assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
  await page.locator('[data-bp-toggle-editor]').click();
  await page.locator('[data-bp-ptab="'+key+'"]').click();
  await field(page).waitFor();
 };
 const all=async(book,action)=>(await api(book.id,promptURL)).templates.filter(t=>t.action===action&&!t.is_builtin);
 for(const [name,action,method] of [
  ['R01 首次新建','ai.task.outline','POST'],
  ['R02 修改已生效模板','ai.task.outline','PUT'],
  ['R03 写入分阶段指令','planning.stage','POST']
 ]){
  await test(name+'，甲窗后提交时保留自己的文字和乙窗先保存的内容',async({page,book,setHook})=>{
   const peer=await openSibling(page,book);
   await Promise.all([open(page,action),open(peer,action)]);
   const sent=latch(),resume=latch();
   const target=action==='planning.stage'?'/api/studio/conception/save-prompt':promptURL;
   setHook(async(route,path,req)=>{
    if(req.method()!==method||!path.startsWith(target))return false;
    sent.signal(req.headers()['x-moyu-prompt-revision']);
    await resume.promise;
    return false;
   });
   const mine=name+'甲 {{stage_label}}',theirs=name+'乙 {{stage_label}}';
   await field(page).fill(mine);
   await field(peer).fill(theirs);
   const refused=page.waitForResponse(r=>r.status()===409&&r.url().includes(target));
   try{
    await commit(page).click();
    assert.ok(await untilReady(sent));
    await commit(peer).click();
    await peer.locator('.studio-bp-prompt-note').filter({hasText:'已保存并生效'}).waitFor();
   }finally{resume.signal()}
   await refused;
   await page.locator('.studio-bp-prompt-note').filter({hasText:'书库提示词已有其他修改'}).waitFor();
   assert.equal(await field(page).inputValue(),mine);
   assert.deepEqual((await all(book,action)).map(t=>t.body),[theirs]);
   await page.reload();
   await field(page).waitFor();
   assert.equal(await field(page).inputValue(),mine);
  });
 }
 await test('R04 工坊保存冲突后不清空正文，仍提醒有未交付编辑',async({page,book})=>{
  const [row]=await all(book,'ai.task.outline');
  await openView(page,'prompts');
  await page.locator('[data-prompt-id="'+row.id+'"]').click();
  await page.locator('[data-prompt-body]').fill('甲窗未交付的中文');
  await api(book.id,promptURL+'/'+row.id,{body:'工坊乙窗的修改'},'PUT');
  await page.locator('[data-prompt-save]').click();
  await page.locator('.prompt-state[role=alert]').filter({hasText:'提示词已有其他修改'}).waitFor();
  assert.equal(await page.locator('[data-prompt-body]').inputValue(),'甲窗未交付的中文');
  assert.equal((await all(book,row.action))[0].body,'工坊乙窗的修改');
  assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('prompt-workshop')));
 });
 await test('R05 导入包覆盖前有新内容，保留导入文本并阻止清空',async({page,book})=>{
  const [row]=await all(book,'ai.task.outline');
  await openView(page,'prompts');
  await page.locator('[data-prompt-import]').click();
  const pack=JSON.stringify([{action:row.action,name:'资料',body:'导入正文'}]);
  await page.locator('[data-import-json]').fill(pack);
  await page.locator('[data-import-replace]').check();
  await api(book.id,promptURL+'/'+row.id,{body:'不能被覆盖的文字'},'PUT');
  await page.locator('[data-import-confirm]').click();
  await page.locator('.prompt-state[role=alert]').filter({hasText:'提示词已有其他修改'}).waitFor({state:'attached'});
  assert.equal(await page.locator('[data-import-json]').inputValue(),pack);
  assert.equal(await page.locator('[data-import-confirm]').isEnabled(),true);
  assert.equal((await all(book,row.action))[0].body,'不能被覆盖的文字');
 });
 const openWizard=async page=>{
  await page.evaluate(()=>authorExitToProjectHub());
  await page.locator('[data-studio-book-wizard]:visible').first().click();
  await page.waitForFunction(()=>!!authorConceptionCatalogCache?.prompt_revision);
  if(!await page.locator('#wizSysPrompt').isVisible())await page.locator('[data-wiz-toggle-pro]:visible').first().click();
  await page.locator('[data-wiz-ptab="system"]').click();
  await page.locator('#wizSysPrompt').waitFor();
 };
 await test('R06 向导与其他窗口同时改默认提示词，拒绝旧写并保留向导输入',async({page,book})=>{
  await openWizard(page);
  await page.locator('#wizSysPrompt').fill('向导输入');
  await api(book.id,'/api/studio/conception/save-prompt',{system_prompt:'其他窗口'});
  await page.locator('[data-wiz-save-prompt]').click();
  await page.getByText(/书库提示词已有其他修改/).first().waitFor();
  assert.equal(await page.locator('#wizSysPrompt').inputValue(),'向导输入');
  assert.equal((await api(book.id,'/api/studio/conception/catalog')).saved_prompts.system_prompt,'其他窗口');
 });
 await test('R07 向导保存回执迟到，保留等待期间继续输入的文字',async({page,book,pause,setHook})=>{
  await openWizard(page);
  const gate=pause();
  setHook((route,path)=>path==='/api/studio/conception/save-prompt'&&gate.intercept(route));
  await page.locator('#wizSysPrompt').fill('向导本次提交');
  await page.locator('[data-wiz-save-prompt]').click();
  assert.equal((await gate.ready()).status,200);
  await page.locator('#wizSysPrompt').fill('新输入');
  gate.release();
  await page.getByText(/后来输入的内容还需再次保存/).first().waitFor();
  assert.equal(await page.locator('#wizSysPrompt').inputValue(),'新输入');
  assert.equal((await api(book.id,'/api/studio/conception/catalog')).saved_prompts.system_prompt,'向导本次提交');
 });
 const path='/api/studio/conception/';
 await test('R08 向导在读取书库前按保存，待核对完成再写入',async({page,book,setHook,pause})=>{
  await api(book.id,path+'save-prompt',{system_prompt:'此前已保存的书库设置'});
  await page.evaluate(()=>{authorInvalidateCatalog();authorExitToProjectHub()});
  const gate=pause();
  setHook((route,p)=>p===path+'catalog'&&gate.intercept(route));
  await page.locator('[data-studio-book-wizard]:visible').first().click();
  assert.equal((await gate.ready()).status,200);
  if(!await page.locator('#wizSysPrompt').isVisible())await page.locator('[data-wiz-toggle-pro]:visible').first().click();
  await page.locator('[data-wiz-ptab="system"]').click();
  await page.locator('#wizSysPrompt').fill('目录仍在路上');
  const notices=[];
  page.on('dialog',async dialog=>{
    notices.push(dialog.message());
    if(notices.length===1)await dialog.dismiss();
    else await dialog.accept();
  });
  const save=page.locator('[data-wiz-save-prompt]');
  await save.click();
  const reminder=page.waitForEvent('dialog');
  gate.release();
  await reminder;
  assert.match(notices[0],/替换已保存的设置/);
  assert.equal(await page.locator('#wizSysPrompt').inputValue(),'目录仍在路上');
  assert.equal((await api(book.id,path+'catalog')).saved_prompts.system_prompt,'此前已保存的书库设置');
  const ok=page.waitForResponse(r=>r.url().endsWith(path+'save-prompt')&&r.status()===200);
  await save.click();
  await ok;
  assert.equal(notices.length,2);
  assert.equal((await api(book.id,path+'catalog')).saved_prompts.system_prompt,'目录仍在路上');
 });
 const begin=async(page)=>{
  assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
  await page.locator('[data-bp-toggle-editor]').waitFor();
  const snapshot=page.waitForResponse(r=>r.url().endsWith('/api/prompt-templates'));
  await page.locator('[data-action="beginPlanning"]').click();
  await snapshot;
  await page.locator('#planningPremise').fill('一笔订单');
  await page.locator('#planningStageCustomPrompt').evaluate(el=>el.closest('details').open=true);
  await page.locator('#planningStageCustomPrompt').fill('替换分阶段模板 {{stage_label}}');
 };
 await test('R09 分阶段规划打开后其他窗口先写入，拒绝旧窗口写入',async({page,book})=>{
  await begin(page);
  await api(book.id,path+'save-prompt',{planning_stage_prompt:'另一窗口 {{stage_label}}'});
  await page.locator('.author-form [type="submit"]').click();
  await page.locator('.author-form .form-error').filter({hasText:'提示词已有其他修改'}).waitFor();
  assert.equal(await page.locator('#planningStageCustomPrompt').inputValue(),'替换分阶段模板 {{stage_label}}');
  assert.equal((await api(book.id,path+'catalog')).saved_prompts.planning_stage_prompt,'另一窗口 {{stage_label}}');
 });
 await test('R10 分阶段规划先采用套装再替换模板，两个回执接续',async({page,book})=>{
  await begin(page);
  const suite=(await page.locator('#planningSuiteSelect').selectOption({index:1}))[0];
  const applied=page.waitForResponse(r=>r.url().endsWith('/prompt-workshop/apply-suite')&&r.status()===200);
  await page.locator('.author-form [type="submit"]').click();
  await page.locator('[data-planning-start]').waitFor();
  const out=await api(book.id,path+'catalog');
  assert.equal((await (await applied).json()).active_suite_id,suite);
  assert.equal(out.active_suite_id,null);
  assert.equal(out.saved_prompts.planning_stage_prompt,'替换分阶段模板 {{stage_label}}');
 });
 // 真实文件与本机服务，仅控制读取结束的顺序。甲比乙晚，不能靠等待固定毫秒数复现。
 const pack=label=>JSON.stringify([{action:'ai.task.continue',name:label,body:label+'的续写提示词'}]);
 const importPanel=async page=>{
  await openView(page,'prompts');
  await page.locator('[data-prompt-import]').click();
  const file=page.locator('[data-import-file]'),text=page.locator('[data-import-json]');
  const submit=page.locator('[data-prompt-modal] [data-import-confirm]');
  await page.evaluate(()=>{
   const original=File.prototype.text;
   File.prototype.text=async function(){
    const value=await original.call(this);
    if(this.name==='slow.json')await new Promise(resolve=>window.finishPromptFile=resolve);
    if(this.name==='bad.json')throw new Error('模拟文件读取失败');
    return value;
   };
  });
  const choose=async(name,label)=>{
   await file.setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(pack(label))});
   if(name==='slow.json')await page.waitForFunction(()=>typeof window.finishPromptFile==='function');
   if(name==='fast.json')await page.waitForFunction(value=>document.querySelector('[data-import-json]').value===value,pack(label));
  };
  const release=()=>page.evaluate(async()=>{
   window.finishPromptFile();
   await new Promise(resolve=>requestAnimationFrame(()=>resolve()));
  });
  return {file,text,submit,choose,release};
 };
 for(const [key,manual] of [['R11 换选文件',false],['R12 改成手填',true]]){
  await test(key+'后旧文件才读完，覆盖导入只用最新内容',async({page,book})=>{
   const other=await seed('同书库的另一本书');
   const {file,text,submit,choose,release}=await importPanel(page);
   await choose('slow.json','过时');
   if(manual)await text.fill(pack(key));
   else await choose('fast.json',key);
   await page.locator('[data-import-replace]').check();
   await release();
   assert.equal(await text.inputValue(),pack(key));
   assert.equal(await file.evaluate(el=>el.files[0]?.name||''),manual?'':'fast.json');
   assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('prompt-workshop')));
   await submit.click();
   await submit.waitFor({state:'detached'});
   for(const target of [book,other])assert.deepEqual((await all(target,'ai.task.continue')).map(t=>t.body),[key+'的续写提示词']);
   assert.ok(!await page.evaluate(()=>workspaceCloseReasons().includes('prompt-workshop')));
  });
 }
 await test('R13 正在读取及读取失败时不允许导入旧文字，仍能手填恢复',async({page,book})=>{
  const {text,submit,choose,release}=await importPanel(page);
  await text.fill(pack('先前的输入'));
  await choose('slow.json','过时');
  assert.ok(await submit.isDisabled());
  await choose('bad.json','损坏的文件');
  await page.locator('[data-import-status]').filter({hasText:'读取失败'}).waitFor();
  await release();
  assert.ok(await submit.isDisabled());
  assert.equal(await text.inputValue(),pack('先前的输入'));
  await text.fill(pack('恢复'));
  await submit.click();
  await submit.waitFor({state:'detached'});
  assert.equal((await all(book,'ai.task.continue')).filter(t=>t.body==='恢复的续写提示词').length,1);
 });
});
