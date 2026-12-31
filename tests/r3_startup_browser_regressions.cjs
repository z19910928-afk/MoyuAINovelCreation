'use strict';

const assert=require('node:assert/strict');
const path=require('node:path');
const {files}=require('./_frontend_sources.cjs');
const browserType=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright')[process.env.MOYU_BROWSER_ENGINE||'chromium'];
const base='http://127.0.0.1:41028';
const assetNames=files.map(file=>file.slice('frontend/'.length));
const allowedViews='assistant backups blueprint consistency dashboard editor inbox library memory plot prompts references search settings story tasks world'.split(' ');
const commands=[
 'addForeshadow','addRelationship','addTimeline','addVolume','beginPlanning','chapterAnalysis','contextPreview',
 'continueWriting','createBackup','createProject','deleteForeshadow','deleteRelationship','deleteTimeline',
 'editForeshadow','editProfile','editRelationship','editTimeline','exportManuscript','extractBatch','finalCheck',
 'finishChapter','importBackup','importBook','importManuscript','materializePlan','newChapter','newPlot','newRecord',
 'openMultiAgent','openPlanning','openWizard','prepareChapterHandoff','refreshMemory','refreshStory','refreshTasks',
 'reviewChapter','revisionHistory','saveBlueprint','search','startWriting','volumeRecap','writeBatch'
].sort();
const cases=[];
async function check(browser,name,verify){
 const errors=[],seen=new Set();
 const context=await browser.newContext({viewport:{width:1440,height:960},serviceWorkers:'block'});
 const release=Promise.withResolvers();
 const config={delay:false,missing:null,empty:false};
 try{
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base){errors.push('访问外部地址');return route.abort()}
   if(url.pathname.startsWith('/api/'))return route.fulfill({status:503,json:{error:'本机接口离线模拟'}});
   const file=url.pathname.slice(1)||'index.html';
   if(!assetNames.includes(file)){errors.push(file);return route.abort()}
   if(file===config.missing)return route.fulfill({status:404,body:''});
   if(file==='author-workspace.js'){
    if(config.delay)await release.promise;
    if(config.empty)return route.fulfill({status:200,contentType:'text/javascript',body:''});
   }
   seen.add(file);
   return route.fulfill({path:path.resolve(__dirname,'..','frontend',file)});
  });
  await context.addInitScript(()=>{
   const key='mo-yu-novel-v1:sim:candidates';
   sessionStorage.setItem('moyu.studio.enteredProject','sim');
   if(localStorage.getItem(key)!==null)return;
   localStorage.setItem('mo-yu-novel-v1:current-project','sim');
   localStorage.setItem('moyu.studio.wizruns','["wizard-task"]');
   localStorage.setItem(key,JSON.stringify([
    {ai_run_id:'story',task:'continue',complete:true,text:'保留手改',originalText:'原稿',author_edited:true},
    {ai_run_id:'wizard-task',task:'brainstorm',complete:true,text:'内部立项'},
    {ai_run_id:'wizard-word',task:'brainstorm',complete:true,instruction:'【开书立项构思】',text:'内部立项'},
    {ai_run_id:'user-brainstorm',task:'brainstorm',complete:true,text:'作者自选素材'},
    {ai_run_id:'chat',task:'assistant_chat',text:'普通对话'}
   ]));
  });
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>{if(!config.missing&&!config.empty)errors.push(error.message)});
  const ready=async()=>{
   await page.waitForFunction(()=>!document.querySelector('#studioStartup')&&!document.querySelector('.app-shell').inert);
   assert.equal(await page.evaluate(()=>workspaceStartup.ready),true);
   assert.ok(await page.evaluate(()=>!!globalThis.MoyuAgentChat));
   assert.deepEqual([...seen].sort(),[...assetNames].sort());
  };
  await verify({page,config,release,ready});
  assert.deepEqual(errors,[]);
  cases.push({name,passed:true});
 }catch(error){
  cases.push({name,passed:false,error:error.message});
  console.error(name,error);
 }finally{
  release.resolve();
  await context.close();
 }
}
async function run(){
 const browser=await browserType.launch({headless:true});
 try{
  await check(browser,'启动和刷新保留手改候选，全部视图与命令注册一次',async({page,ready})=>{
   for(const first of [true,false]){
    if(first)await page.goto(base);else await page.reload();
    await ready();
    const found=await page.evaluate(()=>({
     entries:Array.from(candidateStore,([k,v])=>[k,v.text]).sort(),
     registeredViews:Object.keys(views).filter(key=>typeof views[key]==='function').sort(),
     registeredActions:Object.keys(actions).filter(key=>typeof actions[key]==='function').sort(),
     savedEdit:JSON.parse(localStorage.getItem('mo-yu-novel-v1:sim:candidates')).find(row=>row.ai_run_id==='story')?.text
    }));
    assert.deepEqual(found.entries,[['story','保留手改'],['user-brainstorm','作者自选素材']]);
    assert.equal(found.savedEdit,'保留手改');
    assert.deepEqual(found.registeredViews,allowedViews);
    assert.deepEqual(found.registeredActions,commands);
   }
  });
  await check(browser,'入口加载慢时不能提前保存或切页，载入后解除锁定',async({page,config,release,ready})=>{
   config.delay=true;
   const navigation=page.goto(base);
   await page.waitForFunction(()=>document.querySelector('#importBtn')?.onclick);
   const blocked=await page.evaluate(()=>{
    const event=new KeyboardEvent('keydown',{key:'s',ctrlKey:true,cancelable:true,bubbles:true});
    document.dispatchEvent(event);
    return event.defaultPrevented&&document.querySelector('.app-shell').inert;
   });
   assert.equal(blocked,true);
   await page.keyboard.press('Control+s');
   release.resolve();
   await navigation;
   await ready();
  });
  for(const file of ['workspace/boot.js','workspace/layout.js','author-workspace.js','空入口']){
   await check(browser,file+' 异常有提示，恢复文件后可以重试',async({page,config,ready})=>{
    if(file==='空入口'){
     await page.clock.install();
     config.empty=true;
    }else config.missing=file;
    await page.goto(base);
    if(config.empty)await page.clock.fastForward(16000);
    await page.locator('#studioStartup[role="alert"]').waitFor();
    assert.equal(await page.locator('.app-shell').getAttribute('aria-busy'),'true');
    const retry=page.locator('#studioStartup a');
    assert.ok(await retry.isVisible());
    config.missing=null;
    config.empty=false;
    await retry.click();
    await ready();
   });
  }
  for(const selector of ['.nav-item[data-view="dashboard"]','.nav-item[data-view="inbox"]','#writingInboxBtn']){
   await check(browser,selector+' 不能绕过规划冲突提示',async({page,ready})=>{
    await page.goto(base);
    await ready();
    await page.evaluate(selector=>{
     view='blueprint';
     authorBlueprintDirty=true;
     authorBlueprint={premise:'本地草稿',volumes:[]};
     authorBlueprintConflict={base:{premise:'基线'},remote:{premise:'另一处'},conflicts:[{path:'premise',local:'本地草稿',remote:'另一处'}]};
     document.querySelector(selector).click();
    },selector);
    await page.locator('[data-blueprint-choice]').first().waitFor({state:'attached'});
    assert.deepEqual(await page.evaluate(()=>[view,JSON.parse(localStorage.getItem(authorBlueprintDraftKey()))?.blueprint?.premise]),['blueprint','本地草稿']);
   });
  }
 }finally{await browser.close()}
 const passed=cases.every(item=>item.passed);
 console.log(JSON.stringify({passed,cases}));
 if(!passed)process.exitCode=1;
}
run().catch(error=>{console.error(error);process.exitCode=1});
