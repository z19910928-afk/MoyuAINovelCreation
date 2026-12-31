'use strict';
// Isolated browser, temporary HOME and DB. No remote provider or external resources.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{createInterface}=require('node:readline');
const {chromium}=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
const {openView,clickExportAction}=require(path.join(root,'tests/_studio_ui_helper.cjs'));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'moyu-book-edit-'));
const env={PATH:process.env.PATH,HOME:temp,MOYU_DB:path.join(temp,'test.db'),MOYU_CREDENTIALS_DIR:path.join(temp,'keys'),
 MOYU_BACKUP_DIR:path.join(temp,'backups'),MOYU_AUTO_BACKUP:'0',PYTHONDONTWRITEBYTECODE:'1'};
const app=spawn(process.env.MOYU_TEST_PYTHON||'python3',['-B','-u','-c',`
from backend import server, moyu_studio_ext
moyu_studio_ext.install(server)
server.init_db()
http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
server.PORT = http.server_port
print(server.PORT, flush=True)
http.serve_forever()
`],{cwd:root,env});
let stderr='',browser;
app.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2500)});
(async()=>{
 const [line]=await Promise.race([once(createInterface({input:app.stdout}),'line'),once(app,'exit').then(()=>{throw Error(stderr)})]);
 const base='http://127.0.0.1:'+Number(line);
 const call=async(route,method='GET',payload)=>{
  const response=await fetch(base+'/api/'+route,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const data=await response.json();
  assert.ok(response.ok,route+' '+response.status+' '+data.error);
  return data;
 };
 const original=await call('state'),cid=original.chapters[0].id;
 original.chapters[0].title='云起';original.chapters[0].body='云起南山。';
 original.chapters.push({id:'second',title:'第二章',body:'云散天明。',status:'草稿'});
 await call('state','PUT',{...original,expected_head:original.head_revision});
 const card=await call('records','POST',{name:'云',type:'人物',description:'合成的角色',aliases:Array.from({length:20},(_,i)=>'旧名'+i)});
 const cardRoute='records/'+card.id,editPath='/api/studio/replace-across-book';
 browser=await chromium.launch({headless:true,env:{...env,TMPDIR:temp},executablePath:process.env.MOYU_CHROME_PATH||undefined});
 const page=await browser.newPage({viewport:{width:1480,height:940},locale:'zh-CN',acceptDownloads:true});
 const downloads=[],edits=[],patches=[],errors=[];
 page.setDefaultTimeout(9000);
 page.on('pageerror',e=>errors.push(e.message));
 page.on('download',d=>downloads.push(d.suggestedFilename()));
 page.on('request',req=>{
  const name=new URL(req.url()).pathname;
  if(name===editPath)edits.push(req.postDataJSON());
  if(name==='/api/'+cardRoute&&req.method()==='PATCH')patches.push(req.postDataJSON());
 });
 await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
 const click=selector=>page.locator(selector).click();
 const open=async()=>{
  await page.goto(base);
  await page.waitForFunction(()=>backendOnline&&state.chapters.length>=1);
  await openView(page,'world');
  await click('.studio-world-card [data-record="'+card.id+'"]');
  await page.locator('#recordName').waitFor();
 };
 const start=async()=>{
  await openView(page,'search');await click('[data-studio-global-replace]');
  await page.locator('#grFind').fill('云');await page.locator('#grReplace').fill('雪');
 };
 const scan=async()=>{
  await click('[data-gr-preview]');
  await page.waitForFunction(()=>!!document.querySelector('[data-gr-apply]:enabled'));
 };
 const close=()=>click('#studioGlobalReplaceModal [data-close]');
 const edit=()=>click('[data-gr-apply]');
 const outcome=async(sel,route)=>{
  const [r]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===route),click(sel)]);
  return r.status();
 };
 const quick=()=>clickExportAction(page,'#studioQuickExportBtn');
 const zip='[data-qexp="zip"]',docx='[data-qexp="docx"]',txt='[data-qexp="txt"]';
 await open();
 const linked='[data-record-global-rename="'+card.id+'"]';
 const waitText=(selector,text)=>page.waitForFunction(([s,t])=>document.querySelector(s)?.textContent.includes(t),[selector,text]);
 const waitDisabled=()=>page.waitForFunction(()=>document.querySelector('[data-gr-apply]')?.disabled);
 await page.locator('#recordName').fill('雪');
 await click(linked);
 await page.locator('[data-gr-apply]:enabled').waitFor();
 assert.equal(await page.locator('#grFind').inputValue(),'云');
 assert.equal(await page.locator('#grReplace').inputValue(),'雪');
 const before=await call('state');
 await edit();await waitText('#studioGrResult','20');
 assert.deepEqual(await call('state'),before);
 assert.equal(await page.locator('#recordAliases').inputValue(),card.aliases.join('、'));
 assert.deepEqual(patches,[]);
 console.log('角色卡直接进入联动改名。20 个别名时界面明确拒绝，原文和卡片均未写入');
 await close();await click('.author-form [data-close]');

 await start();
 let release,started;
 const gate=new Promise(resolve=>{release=resolve}),pending=new Promise(resolve=>{started=resolve});
 await page.route('**'+editPath,async route=>{
  const response=await route.fetch();started();await gate;await route.fulfill({response});
 },{times:1});
 await click('[data-gr-preview]');await pending;
 await page.locator('#grReplace').fill('风');
 release();
 await waitText('#studioGrResult','重新扫描');
 await waitDisabled();
 await scan();
 for(const [selector,editField] of [
  ['#grFind',el=>el.fill('山')],['#grFind',el=>el.fill('云')],
  ['#grReplace',el=>el.fill('雪')],['#grIncludeTitles',el=>el.uncheck()],['#grSyncRecord',el=>el.check()]
 ]){
  await editField(page.locator(selector));await waitDisabled();
  assert.equal(await page.locator('[data-gr-ch]').count(),0);
  await scan();
 }
 assert.equal(edits.at(-1).record_id,card.id);
 await call('chapters/'+cid,'PATCH',{body:'云起南山。新写的云。'});
 const changed=await call('state');
 assert.equal(await outcome('[data-gr-apply]',editPath),409);
 await waitText('#studioGrResult','重新预览');await waitDisabled();
 assert.deepEqual(await call('state'),changed);
 console.log('延迟到达的预览不会恢复按钮。改词、标题或联动选项需重扫。另一窗口新增正文后确认返回 409');
 await close();
 await call(cardRoute,'PATCH',{aliases:['小云']});
 await open();
 await click(linked);await page.locator('#grReplace').fill('雪');await scan();
 await page.locator('[data-gr-ch="second"]').uncheck();
 await edit();
 await page.locator('#studioGlobalReplaceModal').waitFor({state:'hidden'});
 assert.equal(await page.locator('#recordName').inputValue(),'雪');
 assert.equal(await page.locator('#recordAliases').inputValue(),'小云、云');
 await click('.author-form [data-close]');
 const updated=await call('state');
 assert.equal(updated.chapters[0].body,'雪起南山。新写的雪。');
 assert.equal(updated.chapters[0].title,'雪起');
 assert.equal(updated.chapters[1].body,'云散天明。');
 assert.equal(updated.records.find(r=>r.id===card.id).name,'雪');
 assert.deepEqual(patches,[]);
 assert.deepEqual(edits.at(-1).chapter_ids,[cid]);
 assert.ok(edits.at(-1).preview_token);
 console.log('勾选一章后只改一章的标题与正文，卡片同时保存，旧表单同步显示新名和别名，未另发改卡请求');

 await quick();
 for(const selector of [txt,docx,zip]){
  const [download]=await Promise.all([page.waitForEvent('download'),click(selector)]);
  assert.equal(await download.failure(),null);
 }
 assert.equal(downloads.length,3);
 await page.route('**/api/studio/export/txt-zip',route=>route.fulfill({status:200,
  json:{chapter_count:1,chapter_ids:[cid],data_base64:'YQ=='}}),{times:1});
 await click(zip);await waitText('#studioQuickExportModal .form-error','不一致');
 await call('chapters/second','DELETE',{reason:'合成另一窗口删除'});
 await click(txt);await waitText('#studioQuickExportModal .form-error','章节已失效');
 for(const [selector,route] of [[docx,'docx'],[zip,'txt-zip']]){
  assert.equal(await outcome(selector,'/api/studio/export/'+route),409);
  await waitText('#studioQuickExportModal .form-error','章节已失效');
  assert.match(await page.locator('#toast').textContent(),/导出失败/);
 }
 assert.equal(downloads.length,3);
 console.log('正常纯 TXT、Word 和分章 ZIP 各下载一次。模拟成功但少章、真实删章时均提示失败，没有额外下载');
 await click('#studioQuickExportModal [data-close]');

 await start();
 await page.setViewportSize({width:390,height:844});
 await page.evaluate(()=>{backendOnline=false});
 await scan();
 await waitText('#studioGrResult','离线预览');
 assert.ok(await page.locator('#studioGlobalReplaceModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 await page.evaluate(()=>{state.chapters.find(ch=>ch.id==='second').body+='又写一朵云。'});
 await edit();await waitText('#studioGrResult','重新预览');
 assert.equal(await page.evaluate(()=>state.chapters.find(ch=>ch.id==='second').body),'云散天明。又写一朵云。');
 await scan();await edit();
 await page.locator('#studioGlobalReplaceModal').waitFor({state:'hidden'});
 assert.equal(await page.evaluate(()=>state.chapters.find(ch=>ch.id==='second').body),'雪散天明。又写一朵雪。');
 assert.equal((await call('state')).chapters.length,1);
 console.log('窄屏 390 像素预览无横向溢出。离线时先核对本页原文，过期拒绝，重新预览后仅改本页草稿');
 assert.deepEqual(errors,[]);
 const cases=['别名上限保护','过期预览拒绝','单章改名联动角色卡','导出完整性','窄屏离线预览与改写'];
 console.log(JSON.stringify({passed:true,cases:cases.map(name=>({name,passed:true}))}));
})().catch(error=>{console.error(error);process.exitCode=1}).finally(async()=>{
 if(browser)await browser.close();
 if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,'exit')}
 fs.rmSync(temp,{recursive:true,force:true});
});
