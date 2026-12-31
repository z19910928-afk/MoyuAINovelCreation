'use strict';

// Check the real local file transport. In Firefox the automation network
// listener can omit file: responses, so observe load events on the elements.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {files}=require('./_frontend_sources.cjs');
const {openView}=require('./_studio_ui_helper.cjs');
const engine=process.env.MOYU_BROWSER_ENGINE||'chromium';
const browserType=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright')[engine];
const start=pathToFileURL(path.resolve(__dirname,'../frontend/index.html')).href;
const assets=files.filter(file=>file!=='frontend/index.html').map(file=>file.slice('frontend/'.length)).sort();
const cases=[];

async function exercise(browser,noStorage){
 const name=noStorage?'无法暂存时告知作者并仍可下载原稿':'本地文件启动、另存和刷新恢复';
 const context=await browser.newContext({acceptDownloads:true,serviceWorkers:'block'});
 try{
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
  await page.route('**/*',route=>{
   if(new URL(route.request().url()).protocol==='file:')return route.continue();
   errors.push('不应发出网络请求');
   return route.abort();
  });
  await page.addInitScript(unavailable=>{
   window.assetLoads=[];
   window.serviceCalls=[];
   document.addEventListener('load',event=>{
    const el=event.target;
    if(el.tagName==='SCRIPT')window.assetLoads.push(el.getAttribute('src').split('?')[0]);
    if(el.tagName==='LINK'&&el.rel==='stylesheet')window.assetLoads.push(el.getAttribute('href').split('?')[0]);
   },true);
   const call=window.fetch.bind(window);
   window.fetch=(input,options)=>{
    if(String(input).startsWith('/api/'))window.serviceCalls.push(String(input).split('?')[0]);
    return call(input,options);
   };
   if(unavailable){
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
     if(this===localStorage&&String(key).startsWith('mo-yu-novel-v1:default-project'))
      throw new DOMException('临时存储写入失败','QuotaExceededError');
     return set.call(this,key,value);
    };
   }
  },noStorage);
  await page.goto(start);
  assert.equal(await page.evaluate(()=>workspaceStartup.ready),true);
  assert.deepEqual(await page.evaluate(()=>assetLoads.sort()),assets);
  await openView(page,'settings');
  const settings=page.locator('#settingsHost .settings-unavailable');
  await settings.waitFor();
  assert.match(await settings.textContent(),/请在墨屿软件中配置模型/);
  assert.equal(await page.locator('#connectionKey').count(),0);
  await openView(page,'editor');
  const marker='  海风很轻。\n\n“纸上有字。” 🌱\n最后一段。  ';
  await page.locator('#chapterBody').fill(marker);
  await page.waitForFunction(()=>!draftTimer);
  const button=page.locator('#saveState');
  if(noStorage){
   await page.locator('#saveState[data-status=error]').waitFor();
   assert.match(await button.textContent(),/暂存失败/);
  }else{
   assert.match(await button.textContent(),/网页草稿/);
   assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem(draftCache.key)).chapters[0].body),marker);
  }
  await button.click();
  await page.locator('#desktopRecovery[open]').waitFor();
  assert.equal(await page.locator('#desktopRecoveryTitle').textContent(),'另存网页草稿');
  if(noStorage)assert.match(await page.locator('#desktopRecovery .form-error').textContent(),/未能写入/);
  for(const type of ['txt','json']){
   const capture=page.waitForEvent('download');
   await page.locator('#desktopRecovery [data-save="'+type+'"]').click();
   const file=await capture;
   assert.equal(await file.failure(),null);
   const actual=fs.readFileSync(await file.path(),'utf8');
   if(type==='txt')assert.ok(actual.endsWith(marker));
   else assert.equal(JSON.parse(actual).chapters[0].body,marker);
  }
  await page.locator('#desktopRecovery [data-stay]').click();
  assert.deepEqual(await page.evaluate(()=>serviceCalls),[]);
  if(!noStorage){
   await page.reload();
   assert.equal(await page.evaluate(()=>workspaceStartup.ready),true);
   await openView(page,'editor');
   assert.equal(await page.locator('#chapterBody').inputValue(),marker);
   assert.deepEqual(await page.evaluate(()=>serviceCalls),[]);
  }
  assert.deepEqual(errors,[]);
  cases.push({name,passed:true});
 }catch(error){
  console.error(name,error.stack);
  cases.push({name,passed:false,error:error.message});
 }finally{await context.close()}
}

(async()=>{
 const browser=await browserType.launch({headless:true});
 try{await exercise(browser,false);await exercise(browser,true)}
 finally{await browser.close()}
 const passed=cases.every(item=>item.passed);
 console.log(JSON.stringify({engine,passed,cases}));
 if(!passed)process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1});
