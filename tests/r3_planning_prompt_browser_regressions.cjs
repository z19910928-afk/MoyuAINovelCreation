'use strict';

// 立项页和提示词工坊读取同一套书库模板。以下没有任何真实生成请求。
const assert=require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({api,seed,test,switchBook,openSibling})=>{
 const field=page=>page.locator('#bpPromptTextarea');
 const note=page=>page.locator('#studioBlueprintPromptBar .studio-bp-prompt-note');
 const toggle=page=>page.locator('[data-bp-toggle-editor]');
 const submit=page=>page.locator('[data-bp-save-prompt]');
 const tab=(page,name)=>page.locator('[data-bp-ptab="'+name+'"]').click();
 const active=page=>page.locator('[data-bp-ptab][aria-selected="true"]').getAttribute('data-bp-ptab');
 const drafts=page=>page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.includes(':planning-prompt:')).map(([,v])=>JSON.parse(v).body));
 const ready=async page=>{
  await toggle(page).waitFor();
  await page.locator('[data-blueprint-field="premise"]').waitFor();
  if(!await field(page).count())await toggle(page).click();
  await field(page).waitFor();
 };
 const open=async page=>{
  assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
  await ready(page);
 };
 const saved=async page=>{
  await page.waitForFunction(()=>!authorPromptWrite);
  assert.match(await note(page).innerText(),/已保存/);
 };
 const custom=async (book,action)=>(await api(book.id,'/api/prompt-templates')).templates.filter(t=>!t.is_builtin&&t.action===action);

 await test('O01 切标签和收起后保留各条输入，刷新仍存，未点击保存不写书库',async({page,book})=>{
  const before=await api(book.id,'/api/prompt-templates');
  await open(page);
  const values={
   'planning.stage':'尚未确认的 {{stage_label}}',
   'ai.task.outline':'\n卷宗\n<回到村里>',
   'ai.task.brainstorm':'第一站独立修改',
   'conception.system':'立项工坊的编辑要求'
  };
  for(const [key,text] of Object.entries(values)){await tab(page,key);await field(page).fill(text)}
  await toggle(page).click();
  await toggle(page).click();
  assert.equal(await field(page).inputValue(),values['conception.system']);
  await page.reload();
  await ready(page);
  for(const [key,text] of Object.entries(values)){await tab(page,key);assert.equal(await field(page).inputValue(),text)}
  assert.deepEqual(await api(book.id,'/api/prompt-templates'),before);
 });
 await test('O02 分阶段提示词校验失败保留编辑，改正后快捷键保存当前标签',async({page,book})=>{
  await open(page);
  const bad='漏掉阶段占位符的草稿';
  await field(page).fill(bad);
  await submit(page).click();
  await page.waitForFunction(()=>document.querySelector('.studio-bp-prompt-note')?.textContent.includes('stage_label'));
  assert.equal(await field(page).inputValue(),bad);
  const fixed=bad+' 现在补回 {{stage_label}}';
  await field(page).fill(fixed);
  await field(page).press('Control+s');
  await saved(page);
  assert.ok((await custom(book,'planning.stage')).some(t=>t.body===fixed));
  assert.ok(!(await drafts(page)).includes(fixed));
 });
 await test('O03 首次新建后连续保存同一动作，只更新同一个模板',async({page,book})=>{
  await open(page);await tab(page,'ai.task.outline');
  const versions=[];
  for(const text of ['卷章动作第一稿','卷章动作第二稿']){
   await field(page).fill(text);
   await submit(page).click();await saved(page);
   const rows=await custom(book,'ai.task.outline');
   assert.equal(rows.length,1);
   assert.equal(rows[0].body,text);
   versions.push(rows[0]);
  }
  assert.equal(versions[0].id,versions[1].id);
  assert.equal(versions[1].version,versions[0].version+1);
 });
 await test('O04 等待回执时可继续修改和切标签，旧回复不能覆盖后来输入',async({page,book,pause,setHook})=>{
  await open(page);await tab(page,'ai.task.outline');
  const gate=pause();
  setHook((route,path,req)=>req.method()==='PUT'&&path.startsWith('/api/prompt-templates/')&&gate.intercept(route));
  await field(page).fill('已发出的章纲版本');
  await submit(page).click();await gate.ready();
  assert.equal(await submit(page).isDisabled(),true);
  assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('planning-prompt')),true);
  await field(page).fill('尚未提交的第四版章纲');
  await tab(page,'ai.task.brainstorm');
  await field(page).fill('另一个标签稍后保存');
  gate.release();
  await page.waitForFunction(()=>!authorPromptWrite);
  assert.equal(await active(page),'ai.task.brainstorm');
  assert.equal(await field(page).inputValue(),'另一个标签稍后保存');
  await tab(page,'ai.task.outline');
  assert.equal(await field(page).inputValue(),'尚未提交的第四版章纲');
  assert.equal((await custom(book,'ai.task.outline'))[0].body,'已发出的章纲版本');
  await submit(page).click();await saved(page);
  assert.equal((await custom(book,'ai.task.outline'))[0].body,'尚未提交的第四版章纲');
 });
 await test('O05 暂存失败时退出必须提示，仍可切页返回，保存后解除提示',async({page})=>{
  await open(page);
  await page.evaluate(()=>{
   window.previousStore=storage.set;
   storage.set=(key,value)=>key.includes(':planning-prompt:')?false:window.previousStore(key,value);
  });
  await field(page).fill('保存受阻的 {{stage_label}}');
  assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('planning-prompt')),true);
  assert.match(await note(page).innerText(),/不能写入/);
  await page.locator('[data-bp-open-workshop]').click();
  await page.locator('[data-prompt-root]').waitFor();
  await open(page);
  assert.equal(await field(page).inputValue(),'保存受阻的 {{stage_label}}');
  await page.evaluate(()=>{storage.set=window.previousStore});
  await submit(page).click();await saved(page);
  assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('planning-prompt')),false);
 });
 await test('O06 同书双窗和切书不带出本窗口未提交的提示词',async({page,book})=>{
  const other=await seed('独立立项作品');
  const peer=await openSibling(page,book);
  await open(page);await open(peer);
  await field(page).fill('第一窗自用草稿');
  await field(peer).fill('第二窗自用草稿');
  await switchBook(page,other);await open(page);
  assert.ok(!(await field(page).inputValue()).includes('自用草稿'));
  await switchBook(page,book);await open(page);
  assert.equal(await field(page).inputValue(),'第一窗自用草稿');
  await peer.reload();await ready(peer);
  assert.equal(await field(peer).inputValue(),'第二窗自用草稿');
 });
 await test('O07 提示词入口和主导航同样尊重待合并的规划',async({page})=>{
  await open(page);
  await page.evaluate(()=>{
   authorBlueprintDirty=true;
   authorBlueprintConflict={base:{premise:'原稿'},remote:{premise:'外部修改'},conflicts:[{path:'premise',local:'我的草稿',remote:'外部修改'}]};
  });
  await page.locator('[data-bp-open-workshop]').click();
  await page.locator('[data-blueprint-choice]').first().waitFor({state:'attached'});
  assert.equal(await page.evaluate(()=>view),'blueprint');
 });
 await test('O08 书库模板有新版本时，取消覆盖会保留本地稿和书库新版',async({page,book})=>{
  await open(page);await tab(page,'ai.task.outline');
  const record=(await custom(book,'ai.task.outline'))[0];
  await field(page).fill('未与新版本核对的本页草稿');
  await api(book.id,'/api/prompt-templates/'+record.id,{body:'另一窗口先提交的版本'},'PUT');
  let warning='';
  page.once('dialog',dialog=>{warning=dialog.message();return dialog.dismiss()});
  await submit(page).click();
  await page.waitForFunction(()=>!authorPromptWrite);
  assert.match(warning,/其他修改/);
  assert.equal(await field(page).inputValue(),'未与新版本核对的本页草稿');
  assert.equal((await custom(book,'ai.task.outline'))[0].body,'另一窗口先提交的版本');
 });
 await test('O09 所选模板与提示词工坊按相同优先级解析，同秒创建按列表顺序',async({page})=>{
  assert.deepEqual(await page.evaluate(()=>{
   const action='ai.task.outline';
   const rows=[
    {action,id:'builtin',is_builtin:true,updated_at:'2026-12-01'},
    {action,id:'first',is_builtin:false,updated_at:'2026-11-29'},
    {action,id:'second',is_builtin:false,updated_at:'2026-11-28'}
   ];
   const first=authorActivePrompt(rows,action).id;
   rows[2].updated_at=rows[1].updated_at;
   return [first,authorActivePrompt(rows,action).id];
  }),['first','second']);
 });
 await test('O10 清单请求失败可重试，不能拿空清单当初次创建',async({page,setHook})=>{
  setHook(async(route,path)=>{
   if(path!=='/api/prompt-templates')return false;
   await route.fulfill({status:503,json:{error:'暂时无法读取模板'}});
   return true;
  });
  assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
  await page.locator('[data-bp-retry-prompt]').waitFor();
  assert.equal(await field(page).count(),0);
  setHook(null);
  await page.locator('[data-bp-retry-prompt]').click();
  await ready(page);
  assert.ok((await field(page).inputValue()).includes('{{stage_label}}'));
 });
 await test('O11 规划动作失败后，重绘仍保留错误且能再次操作',async({page,book,setHook})=>{
  const workflow=await api(book.id,'/api/planning-workflows',{initial:{premise:'不实际送往模型的测试',
   counts:{volumes:1,chapters_per_volume:1,scenes_per_chapter:1}}});
  await open(page);
  setHook(async(route,path)=>{
   if(!path.endsWith('/cancel'))return false;
   await route.fulfill({status:409,json:{error:'规划版本不一致，请重新核对'}});
   return true;
  });
  await page.locator('[data-planning-cancel]').click();
  await page.waitForFunction(()=>!authorPlanningBusy&&document.querySelector('[data-planning-error]')?.textContent.includes('版本不一致'));
  assert.equal(await page.locator('[data-planning-cancel]').isDisabled(),false);
  assert.equal((await api(book.id,'/api/planning-workflows/'+workflow.id)).status,'active');

  // 按住停止期间读回同一规划，原生松开仍应只停止这一条。移出取消不能产生请求。
  const stop=page.locator('[data-planning-cancel]');
  const canceled=[];
  setHook((route,path,req)=>{
   if(req.method()==='POST'&&path.endsWith('/cancel'))canceled.push({path,body:req.postDataJSON()});
   return false;
  });
  for(const away of [true,false]){
   await stop.scrollIntoViewIfNeeded();
   const box=await stop.boundingBox();assert.ok(box);
   await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
   await page.mouse.down();
   try{
    await page.evaluate(()=>authorLoadPlanning());
    if(away)await page.mouse.move(2,2);
   }finally{await page.mouse.up()}
   if(away){
    await page.waitForFunction(()=>!authorControlPress&&!authorPlanningBusy);
    assert.deepEqual(canceled,[]);
   }
  }
  await page.waitForFunction(()=>!authorPlanningBusy&&authorPlanning?.status==='canceled');
  assert.deepEqual(canceled,[{path:'/api/planning-workflows/'+workflow.id+'/cancel',body:{
   expected_stage:workflow.stage,expected_version:workflow.version,attempt_id:null,expected_attempt_status:null
  }}]);
  assert.equal((await api(book.id,'/api/planning-workflows/'+workflow.id)).status,'canceled');
 });

 await test('O12 提示词保存回执和规划采用重叠，采用结束后按钮恢复',async({page,pause,setHook})=>{
  await open(page);
  const gate=pause();
  setHook((route,path,req)=>req.method()==='POST'&&path==='/api/studio/conception/save-prompt'&&gate.intercept(route));
  await field(page).fill('规划采用时保存的 {{stage_label}}');
  await submit(page).click();await gate.ready();
  await page.evaluate(()=>authorBeginBlueprintApply(window.promptApply=currentWorkspace()));
  assert.equal(await field(page).isDisabled(),true);
  gate.release();
  await saved(page);
  assert.equal(await submit(page).isDisabled(),true);
  await page.evaluate(()=>authorEndBlueprintApply(window.promptApply));
  assert.equal(await submit(page).isDisabled(),false);
  assert.equal(await field(page).isDisabled(),false);
 });
 await test('O13 采用规划期间重载提示词栏，结束后本窗草稿可继续编辑',async({page})=>{
  await open(page);
  await field(page).fill('未发送的草稿文本');
  await page.evaluate(async()=>{
   authorBeginBlueprintApply(window.promptApply=currentWorkspace());
   await authorMountBlueprintPromptBar();
  });
  assert.equal(await field(page).isDisabled(),true);
  await page.evaluate(()=>authorEndBlueprintApply(window.promptApply));
  assert.equal(await field(page).inputValue(),'未发送的草稿文本');
  assert.equal(await toggle(page).isDisabled(),false);
  assert.equal(await field(page).isDisabled(),false);
  assert.equal(await submit(page).isDisabled(),false);
  assert.equal(await page.locator('#bpSuiteSelect').isDisabled(),false);
 });
 await test('O14 立项预设读取失败会提示重试，不把错误显示成出厂默认',async({page,setHook})=>{
  setHook(async(route,path)=>{
   if(path!=='/api/studio/conception/catalog')return false;
   await route.fulfill({status:503,json:{error:'暂时无法读取立项预设'}});
   return true;
  });
  assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
  const retry=page.locator('[data-bp-retry-prompt]');
  await retry.waitFor();
  assert.equal(await toggle(page).count(),0);
  setHook(null);
  await retry.click();
  await ready(page);
 });

 // 用本机临时书库模拟模型完成的规划，控制“已写入”和“读回”两个回复的先后。
 // 按钮、切书、规划保存、暂存与重读都使用实际页面。
 const planningValue=page=>page.locator('[data-blueprint-field="premise"]');
 const startAdoption=async({page,book,setHook,pause},holdPost=false,badReceipt=null)=>{
  const gate=pause(),calls=[];
  let waiting=false,signal,arrive;
  const committed=new Promise(resolve=>{arrive=resolve});
  const released=new Promise(resolve=>{signal=resolve});
  const task={id:'late_agent',mode:'plan',status:'awaiting_plan_application',query:'迟到的完整规划',
   steps:[],planning_workflow:{id:'agent_plan'},checkpoint_id:'ready',chapter_id:book.first};
  const adopted='已确认的码头与渡船';
  setHook(async(route,path,req)=>{
   if(path==='/api/writing-agent'&&req.method()==='GET'){
    await route.fulfill({json:{sessions:[task]}});return true;
   }
   if(path==='/api/planning-workflows'&&req.method()==='GET'){
    await route.fulfill({json:{workflows:[{id:'other_plan',version:1,status:'completed',stage:'scenes',stage_index:4}]}});
    return true;
   }
   if(path==='/api/writing-agent/late_agent/resume'||path==='/api/planning-workflows/other_plan/apply'){
    calls.push([path,req.headers()['x-moyu-project'],req.method(),req.postDataJSON()]);
    if(calls.length>1){await route.fulfill({status:409,json:{error:'不应重发'}});return true}
    const prev=await api(book.id,'/api/blueprint');
    const saved=await api(book.id,'/api/blueprint',{expected_version:prev.version,blueprint:{...prev.blueprint,premise:adopted}},'PUT');
    waiting=true;arrive();
    if(holdPost)await released;
    const session={...task,status:'review_ready',checkpoint_id:'finished',
     planning_workflow:{id:'agent_plan',applied:true,application:{result_version:saved.version}}};
    if(badReceipt)badReceipt(session);
    await route.fulfill({json:{session}});return true;
   }
   if(!holdPost&&waiting&&path==='/api/blueprint'&&req.method()==='GET')return gate.intercept(route);
   return false;
  });
  assert.ok(await page.evaluate(()=>authorNavigateTo('assistant')));
  const apply=page.locator('[data-agent-session="late_agent"] [data-agent-action="apply"]');
  // 监听原按钮处理结束。之后即使离开这个页面，也能等到旧回调真正结束才检查草稿。
  await apply.evaluate(button=>{
   const handler=button.onclick;
   button.onclick=function(event){return window.previousAdoption=handler.call(this,event)};
  });
  await apply.click();
  try{
   if(holdPost){
    await page.waitForFunction(()=>authorBlueprintLocked());
    await Promise.race([committed,new Promise((_,reject)=>{
     AbortSignal.timeout(12000).addEventListener('abort',()=>reject(new Error('采用尚未写入')),{once:true});
    })]);
   }else assert.equal((await gate.ready()).data.blueprint.premise,adopted);
   assert.deepEqual(calls,[['/api/writing-agent/late_agent/resume',book.id,'POST',{action:'apply',checkpoint_id:'ready'}]]);
   assert.equal(await page.evaluate(()=>authorBlueprintLocked()),true);
   return {adopted,calls,finish:async()=>{
    signal();gate.release();await page.evaluate(()=>window.previousAdoption);
   }};
  }catch(error){signal();gate.release();throw error}
 };
 const afterReturn=async(input,holdPost)=>{
  const {page,book}=input,other=await seed('另一本书的总纲');
  const earlier=await api(other.id,'/api/blueprint');
  const pending=await startAdoption(input,holdPost);
  const value='离开再回来后刚写的转折';
  try{
   await switchBook(page,other);
   await switchBook(page,book);
   await open(page);
   assert.equal(await planningValue(page).inputValue(),pending.adopted);
   await planningValue(page).fill(value);
   assert.equal(await page.evaluate(()=>authorReadBlueprintDraft()?.blueprint.premise),value);
  }finally{await pending.finish()}
  assert.equal(await planningValue(page).inputValue(),value);
  assert.equal(await page.evaluate(()=>authorBlueprint.premise),value);
  assert.equal(await page.evaluate(()=>authorSaveBlueprint()),true);
  assert.equal((await api(book.id,'/api/blueprint')).blueprint.premise,value);
  assert.deepEqual(await api(other.id,'/api/blueprint'),earlier);
  await page.reload();await ready(page);
  assert.equal(await planningValue(page).inputValue(),value);
  assert.equal(pending.calls.length,1);
 };
 await test('O15 助手采用回执迟到，切书再返回的新总纲仍能保存和重开',input=>afterReturn(input,true));
 await test('O16 助手采用后的读回迟到，切书再返回不能丢失同版本新总纲',input=>afterReturn(input,false));
 const anotherAdoption=async(input,otherAction)=>{
  const {page}=input;
  const pending=await startAdoption(input);
  try{
   assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
   await page.locator('[data-planning-apply]').waitFor();
   if(otherAction){
    await page.locator('[data-planning-apply]').click();
    await page.waitForFunction(()=>!authorPlanningBusy);
    assert.match(await page.locator('[data-planning-error]').textContent(),/正在采用/);
   }else{
    assert.ok(await page.evaluate(()=>authorNavigateTo('assistant')));
    await page.locator('[data-agent-action="apply"]').click();
    await page.waitForFunction(()=>!authorAgentBusy.has(document.querySelector('#agentSessions')));
    assert.match(await page.locator('[data-agent-action-error]').textContent(),/正在采用/);
   }
   assert.equal(pending.calls.length,1);
   assert.equal(await page.evaluate(()=>authorBlueprintLocked()),true);
  }finally{await pending.finish()}
  assert.equal(await page.evaluate(()=>authorBlueprintLocked()),false);
  assert.equal(await page.evaluate(()=>authorBlueprint.premise),pending.adopted);
 };
 await test('O17 助手重开后不能再采用一次或提前释放原操作',input=>anotherAdoption(input,false));
 await test('O18 助手采用未结束时规划页不能改用另一份，原回执仍能更新',input=>anotherAdoption(input,true));


 await test('O19 任务不符、规划编号不符或版本缺失，助手不能把未经核对的规划填入当前窗口',async input=>{
  const {page}=input;
  await open(page);
  const prior=await page.evaluate(()=>structuredClone(authorBlueprint));
  for(const change of [r=>{r.id='other'},r=>{r.planning_workflow.id='other'},
   r=>{r.restored_read_only=true},r=>{r.chapter_id='other'},r=>{r.planning_workflow.id=' '},
   r=>{r.planning_workflow.id=123},r=>{r.planning_workflow.applied=false},
   r=>{delete r.planning_workflow.application.result_version},r=>{r.planning_workflow.application.result_version++}]){
   const pending=await startAdoption(input,true,change);
   await pending.finish();
   assert.match(await page.locator('[data-agent-action-error]').textContent(),/核对/);
   assert.equal(await page.evaluate(()=>authorBlueprintLocked()),false);
   assert.deepEqual(await page.evaluate(()=>authorBlueprint),prior);
   assert.equal(pending.calls.length,1);
  }
 });

 const storedPlan=async book=>{
  const prev=await api(book.id,'/api/blueprint');
  const bp=prev.blueprint;
  bp.outline='不能意外清掉的总纲';
  bp.volumes[0].chapters[0].scenes=[{id:'scene_1',title:'码头',goal:'离开',location:'江边',pov:'渡船人'}];
  return api(book.id,'/api/blueprint',{blueprint:bp,expected_version:prev.version},'PUT');
 };
 await test('O20 规划回复正文截断、字段缺失或编号冲突时拒绝编辑，重读后保留各层内容',async({page,book,setHook})=>{
  const valid=await storedPlan(book);
  const bad=change=>{const value=structuredClone(valid);change(value);return JSON.stringify(value)};
  const broken=['{"blueprint":',bad(v=>{delete v.version}),bad(v=>{delete v.blueprint}),
   bad(v=>{delete v.blueprint.outline}),bad(v=>{delete v.blueprint.volumes}),
   bad(v=>{delete v.blueprint.volumes[0].chapters}),
   bad(v=>{delete v.blueprint.volumes[0].chapters[0].scenes}),
   bad(v=>{delete v.blueprint.volumes[0].chapters[0].scenes[0].location}),
   bad(v=>{v.blueprint.volumes[0].chapters[0].id=v.blueprint.volumes[0].id})];
  let reads=0,writes=0;
  setHook(async(route,path,req)=>{
   if(path!=='/api/blueprint')return false;
   if(req.method()!=='GET'){writes++;return false}
   if(reads===broken.length)return false;
   await route.fulfill({body:broken[reads++],contentType:'application/json',status:200});return true;
  });
  assert.ok(await page.evaluate(()=>authorNavigateTo('blueprint')));
  const again=page.locator('#blueprintHost [data-author-reload]');
  for(const index of broken.keys()){
   await again.waitFor();
   assert.equal(reads,index+1);
   assert.equal(await planningValue(page).count(),0);
   assert.match(await page.locator('#blueprintHost').textContent(),/完整/);
   const prior=await again.elementHandle();
   await again.click();await prior.waitForElementState('hidden');
  }
  await planningValue(page).waitFor();
  assert.deepEqual(await page.evaluate(()=>authorBlueprint),valid.blueprint);
  assert.equal(writes,0);
  assert.deepEqual(await api(book.id,'/api/blueprint'),valid);
 });
 await test('O21 总纲已写入但确认缺项或版本不符，核对书库后不重复写入',async({page,book,setHook})=>{
  const initial=await storedPlan(book);
  await open(page);
  let writes=0,reads=0;
  setHook(async(route,path,req)=>{
   if(path!=='/api/blueprint')return false;
   if(req.method()==='GET'){reads++;return false}
   if(req.method()!=='PUT')return false;
   const response=await route.fetch(),data=await response.json();
   if(++writes===1)delete data.blueprint.outline;
   else if(writes===2)data.version+=2;
   else data.blueprint.premise='同版本的另一份总纲';
   await route.fulfill({response,json:data});
   return true;
  });
  for(const i of [1,2,3]){
   const value='渡口第'+i+'稿';
   assert.equal(await planningValue(page).evaluate((el,text)=>{
    el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));
    return authorSaveBlueprint();
   },value),true);
   assert.equal(reads,i);
   const actual=await api(book.id,'/api/blueprint');
   assert.equal(writes,i);
   assert.equal(actual.version,initial.version+i);
   assert.deepEqual(actual.blueprint,{...initial.blueprint,premise:value});
   assert.deepEqual(await page.evaluate(()=>authorBlueprint),actual.blueprint);
   assert.equal(await page.evaluate(()=>authorBlueprintVersion),actual.version);
   assert.equal(await page.evaluate(()=>authorBlueprintDirty),false);
  }
 });
 await test('O22 工作台读取总纲失败时不显示空白编辑框，重读成功后再允许修改',async({page,book,setHook})=>{
  const valid=await storedPlan(book);
  let writes=0;
  setHook(async(route,path,req)=>{
   if(path!=='/api/blueprint')return false;
   if(req.method()!=='GET'){writes++;return false}
   await route.fulfill({status:200,json:{version:valid.version}});return true;
  });
  await page.reload();
  await page.waitForFunction(()=>backendOnline&&view==='editor'&&document.querySelector('#chapterBody'));
  await page.evaluate(()=>authorOpenCenterTarget({kind:'book_master'}));
  const retry=page.locator('[data-outline-retry]');
  await retry.waitFor();
  assert.equal(await page.locator('#studioBookMasterWorkspace').count(),0);
  assert.equal(await page.evaluate(()=>authorBlueprint),null);
  setHook(null);
  await retry.click();
  await page.locator('#studioBookMasterWorkspace').waitFor();
  assert.deepEqual(await page.evaluate(()=>authorBlueprint),valid.blueprint);
  assert.equal(writes,0);
 });


 await test('O23 从规划页采用时逐项核对工作流与保存版本，错误回复不能改写总纲',async({page,book,setHook})=>{
  const initial=await api(book.id,'/api/blueprint');
  const workflow={id:'plan_bridges',version:8,source_version:initial.version,status:'completed',stage:'scenes',stage_index:4};
  let change=null,posts=0;
  const done={...initial,version:initial.version+1,applied:true,blueprint:{...initial.blueprint,premise:'清晨的渡口'},
   workflow:{...workflow,applied:true,application:{result_version:initial.version+1}}};
  setHook(async(route,path,req)=>{
   if(path==='/api/planning-workflows'&&req.method()==='GET'){
    await route.fulfill({json:{workflows:[workflow]}});return true;
   }
   if(path==='/api/planning-workflows/plan_bridges/apply'&&req.method()==='POST'){
    posts++;
    assert.deepEqual(req.postDataJSON(),{expected_source_version:initial.version});
    const response=structuredClone(done);
    if(change)change(response);
    await route.fulfill({json:response});return true;
   }
   return false;
  });
  await open(page);
  const button=page.locator('[data-planning-apply]');
  const bad=[r=>{r.applied=false},r=>{r.workflow.id='other'},
   r=>{delete r.workflow.application},r=>{r.workflow.source_version++},r=>{r.version++},
   r=>{r.workflow.application.result_version++;r.version++}];
  for(const [index,alter] of bad.entries()){
   change=alter;
   await button.click();
   // 上一轮的提示可能仍在，先确认本次请求已结束，然后再核对处理结果。
   await page.waitForFunction(()=>!authorPlanningBusy);
   await page.locator('[data-planning-error]').filter({hasText:'核对'}).waitFor();
   assert.equal(posts,index+1);
   assert.equal(await page.evaluate(()=>authorBlueprintLocked()),false);
   assert.deepEqual(await page.evaluate(()=>authorBlueprint),initial.blueprint);
   assert.equal(await page.evaluate(()=>authorBlueprintVersion),initial.version);
  }
  change=null;
  await button.click();
  await page.waitForFunction(v=>authorBlueprintVersion===v&&!authorBlueprintLocked(),done.version);
  assert.deepEqual(await page.evaluate(()=>authorBlueprint),done.blueprint);
  assert.equal(posts,bad.length+1);
  assert.deepEqual(await api(book.id,'/api/blueprint'),initial);
 });

 await test('O24 向导收到其他规划或重复采用后的新稿，停止后续建章并保留原稿',async({page,book,setHook})=>{
  const initial=await api(book.id,'/api/blueprint');
  const stateBefore=await api(book.id,'/api/state');
  let fault='',posts=0;
  const writes=[];
  setHook(async(route,path,req)=>{
   if(path==='/api/planning-workflows/plan_wizard/apply'&&req.method()==='POST'){
    posts++;
    const version=initial.version+1;
    const workflow={id:fault==='wrong'?'other':'plan_wizard',source_version:initial.version,applied:true,
     application:{result_version:version}};
    const data={blueprint:{...initial.blueprint,premise:'不能用于建章的新稿'},applied:true,workflow,
     idempotent:fault==='repeated',version:version+(fault==='repeated'?1:0)};
    await route.fulfill({json:data});return true;
   }
   if(req.method()!=='GET'){
    writes.push(path);
    await route.fulfill({status:409,json:{error:'不应继续写入'}});return true;
   }
   return false;
  });
  await open(page);
  for(const [index,mode] of ['wrong','repeated'].entries()){
   fault=mode;
   const problem=await page.evaluate(async v=>{
    try{
     await authorFinalizeWizardBook({blueprint:authorBlueprint,blueprintVersion:v,workflowId:'plan_wizard'});
     return '';
    }catch(error){return error.message}
   },initial.version);
   assert.match(problem,/核对/);
   assert.equal(await page.evaluate(()=>authorBlueprintLocked()),false);
   assert.deepEqual(await page.evaluate(()=>authorBlueprint),initial.blueprint);
   assert.equal(posts,index+1);
   assert.deepEqual(writes,[]);
  }
  assert.deepEqual(await api(book.id,'/api/blueprint'),initial);
  assert.deepEqual((await api(book.id,'/api/state')).chapters,stateBefore.chapters);
 });

 // 手工输入的向导数据也走正式书库，省略的可选项由服务补空值。
 const pendingWizardPlan=()=>({
  attempt:{id:'key_25'},
  blueprint:{premise:'渡河，寻找来自另一本书的消息。',volumes:[
   {id:'v_wiz25',title:'河灯',chapters:[
    {id:'c_wiz25',title:'灯的影子',goal:'找到河灯',scenes:[{id:'s_wiz25',title:'码头',location:'河岸'}]},
    {id:'c_wiz26',title:'行人'}
   ]}
  ]},direction:{title:'河边'},
  worldCards:[{name:'河畔人家',type:'地点',description:'岸边的第一处渡口'}]
 });
 const tryWizardPlan=page=>page.evaluate(async()=>{
  try{await authorFinalizeWizardBook(window.pendingWizard);return ''}
  catch(error){return error.message}
 });
 await test('O25 普通建书收到其他稿件或错误版本，停止建章并保留原总纲',async({page,book,setHook})=>{
  await open(page);
  const input=pendingWizardPlan(),before=await api(book.id,'/api/state'),initial=await api(book.id,'/api/blueprint');
  let alter=null;
  const requests=[];
  setHook(async(route,path,req)=>{
   if(req.method()==='GET')return false;
   requests.push(path);
   if(req.method()==='PUT'&&path==='/api/blueprint'){
    // 这组故意只换回执，不让模拟保存落盘。
    const candidate=structuredClone(input.blueprint);
    const v=candidate.volumes[0];
    const reply={version:initial.version+1,blueprint:{...initial.blueprint,...candidate}};
    v.summary='';
    v.chapters=v.chapters.map(ch=>({goal:'',hook:'',pov:'',...ch,
     scenes:(ch.scenes||[]).map(sc=>({goal:'',pov:'',...sc}))}));
    await route.fulfill({json:alter(reply)||reply});return true;
   }
   await route.fulfill({status:409,json:{error:'不应继续写入'}});return true;
  });
  const changes=[r=>{r.version++},r=>{r.version--},r=>{r.blueprint.premise+='错稿'},
   r=>{r.blueprint.volumes[0].chapters[0].scenes[0].location='另一处'},
   r=>{r.blueprint.volumes[0].chapters.reverse()},r=>{r.blueprint.volumes[0].chapters[1].chapter_id=book.second}];
  for(const [index,change]of changes.entries()){
   alter=change;
   await page.evaluate(x=>{window.pendingWizard=x},input);
   const issue=await tryWizardPlan(page);
   assert.deepEqual(requests,Array(index+1).fill('/api/blueprint'));
   assert.match(issue,/未确认卷纲/);
   assert.equal(await page.evaluate(()=>authorBlueprintLocked()),false);
   assert.deepEqual(await page.evaluate(()=>authorBlueprint),initial.blueprint);
  }
  assert.deepEqual(await api(book.id,'/api/blueprint'),initial);
  assert.deepEqual((await api(book.id,'/api/state')).chapters,before.chapters);
 });
 await test('O26 建章回执指向另一章时暂停，重试核准原章且不再创建重复章节',async({page,book,setHook})=>{
  await open(page);
  const input=pendingWizardPlan(),before=await api(book.id,'/api/state');
  const writes=[],versions=[];
  let alter=true;
  setHook(async(route,path,req)=>{
   if(req.method()==='GET')return false;
   writes.push(path);
   if(path!=='/api/blueprint/materialize')return false;
   const response=await route.fetch();
   assert.equal(response.status(),200);
   const reply=await response.json();
   versions.push([req.postDataJSON().expected_version,reply.version]);
   if(alter)reply.blueprint.volumes[0].chapters[1].chapter_id=book.first;
   await route.fulfill({json:reply});return true;
  });
  await page.evaluate(x=>{window.pendingWizard=x},input);
  const issue=await tryWizardPlan(page);
  assert.deepEqual(writes,['/api/blueprint','/api/blueprint/materialize']);
  assert.match(issue,/未确认是否建章/);
  const interim=await api(book.id,'/api/state'),planned=await api(book.id,'/api/blueprint');
  assert.equal(interim.chapters.length,before.chapters.length+2);
  assert.deepEqual(interim.records,before.records);
  assert.notEqual(planned.blueprint.volumes[0].chapters[1].chapter_id,book.first);
  assert.notEqual(await page.evaluate(()=>authorBlueprint.volumes[0].chapters[1].chapter_id),book.first);
  alter=false;
  assert.equal(await tryWizardPlan(page),'');
  assert.deepEqual(versions,[[planned.version-1,planned.version],[planned.version,planned.version]]);
  assert.deepEqual(await api(book.id,'/api/blueprint'),planned);
  assert.deepEqual(await page.evaluate(()=>authorBlueprint),planned.blueprint);
  const after=await api(book.id,'/api/state');
  assert.deepEqual(after.chapters,interim.chapters);
  assert.equal(after.records.filter(x=>x.name==='河畔人家').length,1);
  assert.equal(writes.filter(x=>x==='/api/blueprint').length,1);
  assert.equal(writes.filter(x=>x==='/api/blueprint/materialize').length,2);
  assert.equal(await page.evaluate(()=>authorBlueprintLocked()),false);
 });

 await test('O27 普通建书保存回信丢失，另一窗口改动总纲后重试不会跳过核对',async({page,book,setHook})=>{
  await open(page);
  const before=await api(book.id,'/api/state'),writes=[];
  setHook(async(route,path,req)=>{
   if(req.method()==='GET')return false;
   writes.push(path);
   if(path==='/api/blueprint'&&req.method()==='PUT'&&writes.length===1){
    const result=await route.fetch();
    assert.ok(result.ok());
    await route.abort('failed');return true;
   }
   await route.fulfill({status:409,json:{error:'必须在写入之前暂停'}});return true;
  });
  await page.evaluate(x=>{window.pendingWizard=x},pendingWizardPlan());
  assert.ok(await tryWizardPlan(page));
  assert.deepEqual(writes,['/api/blueprint']);
  const saved=await api(book.id,'/api/blueprint');
  assert.equal(saved.blueprint.premise,pendingWizardPlan().blueprint.premise);
  const other=await api(book.id,'/api/blueprint',{expected_version:saved.version,
   blueprint:{...saved.blueprint,premise:'新窗口改为第二次远行。'}},'PUT');
  const issue=await tryWizardPlan(page);
  assert.deepEqual(writes,['/api/blueprint']);
  assert.match(issue,/规划已发生变化/);
  assert.deepEqual(await api(book.id,'/api/blueprint'),other);
  const after=await api(book.id,'/api/state');
  assert.deepEqual(after.chapters,before.chapters);
  assert.deepEqual(after.records,before.records);
  assert.equal(await page.evaluate(()=>authorBlueprintLocked()),false);
 });
 await test('O28 续卷回复改动前卷时不建新章，重读实际已存的卷再继续',async({page,book,setHook})=>{
  const initial=await api(book.id,'/api/blueprint');
  const previous=await api(book.id,'/api/blueprint',{expected_version:initial.version,
   blueprint:{premise:'续卷测试',volumes:[{id:'v_prev',title:'前卷',chapters:[{id:'p_prev',title:'前卷旧章'}]}]}},'PUT');
  const built=await api(book.id,'/api/blueprint/materialize',{expected_version:previous.version},'POST');
  await page.evaluate(()=>hydrate());
  await page.waitForFunction(()=>!pendingHydration&&backendOnline);
  await open(page);
  const writes=[],bodies=[];
  setHook(async(route,path,req)=>{
   if(req.method()==='GET')return false;
   writes.push(path);
   if(path==='/api/blueprint/materialize')bodies.push(req.postDataJSON());
   if(req.method()==='PUT'&&path==='/api/blueprint'){
    const result=await route.fetch();
    assert.ok(result.ok());
    const reply=await result.json();
    reply.blueprint.volumes[0].title='这不是前卷的名字';
    await route.fulfill({json:reply});return true;
   }
   return false;
  });
  const input={...pendingWizardPlan(),isExtend:true};
  await page.evaluate(x=>{window.pendingWizard=x},input);
  const issue=await tryWizardPlan(page);
  assert.deepEqual(writes,['/api/blueprint']);
  assert.match(issue,/未确认卷纲/);
  assert.deepEqual(await page.evaluate(()=>authorBlueprint),built.blueprint);
  const saved=await api(book.id,'/api/blueprint');
  assert.deepEqual(saved.blueprint.volumes[0],built.blueprint.volumes[0]);
  assert.equal(saved.blueprint.volumes.length,2);
  assert.equal(await tryWizardPlan(page),'');
  assert.deepEqual(bodies,[{expected_version:saved.version,append_volume_id:'v_wiz25'}]);
  const current=await api(book.id,'/api/blueprint');
  assert.equal(current.version,saved.version+1);
  assert.equal(current.blueprint.volumes.length,2);
  assert.deepEqual(current.blueprint.volumes[0],built.blueprint.volumes[0]);
  const after=await api(book.id,'/api/state');
  const old=built.state.chapters.find(c=>c.plan_id==='p_prev');
  assert.deepEqual(after.chapters.find(c=>c.id===old.id),old);
  assert.deepEqual(after.chapters.filter(c=>c.volume_id==='v_wiz25').map(c=>c.plan_id),['c_wiz25','c_wiz26']);
  assert.equal(after.records.filter(c=>c.name==='河畔人家').length,1);
 });
});
