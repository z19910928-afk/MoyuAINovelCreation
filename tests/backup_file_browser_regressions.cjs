'use strict';
// Isolated browser, temporary HOME and DB. No remote provider or external resources.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{createInterface}=require('node:readline');
const {chromium}=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
const {openView}=require(path.join(root,'tests/_studio_ui_helper.cjs'));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'moyu-history-'));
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

 const call=async(route,status=200,data)=>{
  const result=await fetch(base+'/api/'+route,{method:data?'POST':'GET',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  assert.equal(result.status,status,route);
  return result;
 };
 const backup=await (await call('backups',201,{})).json();
 const state=()=>call('state').then(r=>r.json());
 const before=await state();
 const file=path.join(temp,'backups',backup.id+'.zip');
 const valid=fs.readFileSync(file);
 const old=path.join(temp,'elsewhere.zip');
 const status=async()=>{
  const data=await (await call('backups')).json();
  const entry=data.backups.find(b=>b.id===backup.id);
  assert.ok(entry,'backup record must be retained');
  return entry.file_status;
 };
 const checkRejected=async code=>{
  for(const [operation,body] of [['download',undefined],['restore',{confirm:true}]]){
   const {error}=await (await call('backups/'+backup.id+'/'+operation,code,body)).json();
   assert.match(error,/备份|文件/);assert.ok(!error.includes(temp));
  }
  assert.deepEqual(await state(),before);
 };
 browser=await chromium.launch({headless:true,env:{...env,TMPDIR:temp}});
 const page=await browser.newPage({viewport:{width:1280,height:870},acceptDownloads:true});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
 const screen=async()=>{
  await page.goto(base);
  await page.waitForFunction(()=>backendOnline&&confirmedState);
  await openView(page,'backups');
  await page.locator('[data-backup-download]').waitFor();
 };
 const download=page.locator('[data-backup-download]'),restore=page.locator('[data-backup-restore]');
 await screen();
 assert.equal(await status(),'present');
 assert.equal(await download.isEnabled(),true);
 fs.renameSync(file,old);
 await download.click();
 await page.locator('#backupList').getByText(/文件缺失/).waitFor();
 assert.equal(await status(),'missing');
 assert.ok(await download.isDisabled()&&await restore.isDisabled());
 await checkRejected(404);
 fs.writeFileSync(file,valid.subarray(0,13));
 assert.equal(await status(),'changed');
 await screen();
 assert.ok(await download.isDisabled()&&await restore.isDisabled());
 await checkRejected(409);
 fs.writeFileSync(file,Buffer.alloc(valid.length));
 assert.equal(await status(),'present');
 await checkRejected(409);
 fs.copyFileSync(old,file);
 await screen();
 assert.equal(await download.isEnabled(),true);
 assert.equal(await restore.isEnabled(),true);
 const [item]=await Promise.all([page.waitForEvent('download'),download.click()]);
 assert.deepEqual(fs.readFileSync(await item.path()),valid);
 const restored=await (await call('backups/'+backup.id+'/restore',201,{confirm:true})).json();
 assert.notEqual(restored.project.id,before.project.id);
 assert.deepEqual(restored.state.chapters.map(c=>c.body),before.chapters.map(c=>c.body));
 assert.deepEqual(errors,[]);
 const cases=['列表载入后移走文件，重新读取历史并禁用误操作','移走或截短的 ZIP 不能下载或恢复，原稿不变',
  '文件大小相同也必须通过内容校验','原 ZIP 放回后可下载同一文件并恢复独立作品'];
 console.log(JSON.stringify({passed:true,cases:cases.map(name=>({name,passed:true}))}));
})().catch(error=>{console.error(error);process.exitCode=1}).finally(async()=>{
 if(browser)await browser.close();
 if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,'exit')}
 fs.rmSync(temp,{recursive:true,force:true});
});
