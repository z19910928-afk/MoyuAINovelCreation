'use strict';
// 核对工作台保存与归档。除合成审稿记录外均经临时书库的真实接口读写。
// 浏览器不接通外网，不启动真实桌面应用。desktop/runtime.cjs 与服务端 DesktopHandler 单独联测。
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process'), {once}=require('node:events'),{createInterface}=require('node:readline');
const src=path.resolve(__dirname,'..');
const {chromium}=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright');
const runtime=require(path.join(src,'desktop/runtime.cjs'));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'moyu-audit-12-'));
const env={PATH:process.env.PATH,HOME:temp,MOYU_DB:path.join(temp,'t.db'),MOYU_CREDENTIALS_DIR:path.join(temp,'creds'),
 MOYU_BACKUP_DIR:path.join(temp,'backups'),MOYU_HOST:'127.0.0.1',MOYU_AUTO_BACKUP:'0',PYTHONDONTWRITEBYTECODE:'1'};
const server=spawn(process.env.MOYU_TEST_PYTHON||'python3',['-B','-u','-c',`
import json,sys,threading
from backend import server as s, moyu_studio_ext as ext, moyu_workspace as ws, moyu_analysis as analysis
from desktop.service_entry import make_handler, DesktopHTTPServer
ext.install(s)
s.init_db()
with s.connect() as c:
    s.ensure_seed(c)
    project=s.new_project(c,{'title':'合成接口案例'})['state']
    pid,bid,cid=project['project']['id'],project['branch_id'],project['chapters'][0]['id']
    with ws.use_scope(*ws.resolve_scope(c,pid,bid)):
        quote='远处的铜钟响了三声。'
        body=quote+'顾言撑开青伞，沿着空巷走去。石阶尽头的城门已经落锁，他把手中的木匣藏进桥洞，独自绕到城东。细密的雨丝打在荷叶上，河岸的柳树轻轻摇晃。'
        assert s.update_chapter(c,cid,dict(body=body,title='合成章节',status='草稿',chapter_goal='过桥',scene_plan='找路',pov='第三人称',recap='过桥',hook='石阶',next_brief='问路'))
        context,ch=s.ai_context(c,cid,task='semantic_review')
        report=analysis.save_review(c,dict(project_id=pid,branch_id=bid,sent_context=context),ch,None,dict(findings=[
          dict(category='continuity',severity='possible',message='合成待处理问题',suggestion='请确认钟声次数',evidence=[dict(source_chapter_id=cid,source_quote=quote)])],uncertainties=[]))
        assert report['findings']
        # 在出具合成审稿后再改动正文，明确构造依据过期的稿件。
        assert s.update_chapter(c,cid,dict(body=body+'桥边的灯熄灭了。'))
web=s.ThreadingHTTPServer(('127.0.0.1',0),s.Handler)
s.PORT=web.server_port
desk=DesktopHTTPServer(('127.0.0.1',0),make_handler(s,sys.stdin.readline().strip().encode('ascii')))
threading.Thread(target=desk.serve_forever,daemon=True).start()
print(json.dumps(dict(port=s.PORT,desktop=desk.server_port,pid=pid,bid=bid,cid=cid)),flush=True)
web.serve_forever()
`],{cwd:src,env,stdio:['pipe','pipe','pipe']});
const token=runtime.newToken();
server.stdin.end(token+'\n');
let stderr='',browser;
server.stderr.on('data',b=>{stderr=(stderr+b).slice(-2400)});
(async()=>{
 const [line]=await Promise.race([once(createInterface({input:server.stdout}),'line'),once(server,'exit').then(()=>{throw Error(stderr)})]);
 const {port,desktop,pid,bid,cid}=JSON.parse(line),base='http://127.0.0.1:'+port;
 const headers={'X-Moyu-Project':pid,'X-Moyu-Branch':bid,'Content-Type':'application/json'};
 const call=async(route,method='GET',payload)=>{
  const r=await fetch(base+route,{method,headers,body:JSON.stringify(payload)}),data=await r.json();
  assert.ok(r.ok,JSON.stringify({route,status:r.status,error:data.error}));
  return {status:r.status,data};
 };
 const getStale=async()=>Boolean((await call('/api/story-reviews?chapter_id='+cid)).data.reviews[0].stale);
 assert.equal(await getStale(),true);
 const rec=(await call('/api/records','POST',{name:'顾言',type:'人物',aliases:['阿言'],description:'撑伞人'})).data;
 console.log('合成审稿后改动正文，归档前审稿过期',await getStale());
 const route='/api/records/'+rec.id;
 const readRec=async()=> (await call('/api/state')).data.records.find(x=>x.id===rec.id);
 const readFields=r=>({name:r.name,type:r.type,aliases:r.aliases,description:r.description});
 const prev=readFields(await readRec()),next={name:'顾行',type:'人物',aliases:['小行','阿行'],description:'渡河人'};
 browser=await chromium.launch({headless:true,env:{...env,TMPDIR:temp}});
 const page=await browser.newPage({viewport:{width:1520,height:960},locale:'zh-CN'});
 page.setDefaultTimeout(7500);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
 await page.goto(base);
 await page.locator('[data-project-open="'+pid+'"]').click();
 await page.waitForFunction(p=>backendOnline&&requestedProject===p&&view==='editor'&&!!document.querySelector('#chapterBody'),pid);
 await page.locator('#workbenchCharactersTab').click();
 const open=()=>page.locator('#workbenchCharacters [data-record="'+rec.id+'"]').click();
 const back=()=>page.locator('#studioRecordWorkspace [data-center-back-chapter]').click();
 await open();
 await page.locator('#studioRecordNameInput').fill(next.name);
 await page.locator('#studioRecordAliasesInput').fill(next.aliases.join('、'));
 await page.locator('#studioRecordDescInput').fill(next.description);
 const save=async(click,expected)=>{
  const [r]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===route),click()]);
  const req=r.request(),meta=req.headers();
  assert.equal(meta['x-moyu-project'],pid);assert.equal(meta['x-moyu-branch'],bid);
  const sent=req.postDataJSON();assert.deepEqual(sent,{...next,expected_record:expected});
  await page.waitForFunction(()=>/保存设定失败|已保存设定/.test(document.querySelector('#toast').textContent));
  const toast=await page.locator('#toast').textContent();
  const persisted=readFields(await readRec());
  console.log('角色卡',JSON.stringify({entry:click.name,sent,method:req.method(),status:r.status(),error:(await r.json()).error,toast,persisted}));
  assert.equal(req.method(),'PATCH');assert.equal(r.status(),200);assert.deepEqual(persisted,next);
  assert.match(toast,/已保存设定/);
 };
 await save(function button(){return page.locator('#studioRecordSaveBtn').click()},prev);
 // 第二次编辑须以上一次确认的值为准，不能复用打开时的旧值。
 const firstSaved=readFields(await readRec());
 next.description='渡河人，守着旧船。';
 await page.locator('#studioRecordDescInput').fill(next.description);
 await save(function shortcut(){return page.locator('#studioRecordDescInput').press('Control+s')},firstSaved);
 await back();await open();
 const reopened=await page.locator('#studioRecordNameInput').inputValue();assert.equal(reopened,next.name);
 console.log('保存后重新打开角色卡，名称',reopened);
 await back();
 const [commit]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname==='/api/chapters/'+cid+'/commit'),
  page.locator('[data-action="finishChapter"]').click()]);
 const result=await commit.json();
 await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('归档未完成'));
 const message=await page.locator('#toast').textContent();
 const state=(await call('/api/state')).data;
 const original=(await call('/api/chapters/'+cid+'/commits')).data;
 const block=result.review.blocking[0];
 console.log('归档',JSON.stringify({method:commit.request().method(),stage:result.stage,http:commit.status(),status:result.status,
  code:block.code,detail:block.message,topError:Object.hasOwn(result,'error'),toast:message,chapters:state.chapters.length,
  chapterStatus:state.chapters[0].status,history:original.commits?.map(x=>[x.stage,x.status])}));
 assert.equal(commit.status(),409);assert.equal(result.status,'blocked');assert.equal(block.code,'semantic_review_stale');
 assert.equal(result.error,block.message);assert.ok(message.includes(block.message));assert.equal(state.chapters.length,1);
 assert.equal(original.commits[0].status,'blocked');
 const deskCall=async(method,payload,endpoint=route)=>{
  const target=runtime.proxyURL(runtime.APP_ORIGIN+endpoint,desktop);
  const h=runtime.proxyHeaders(headers,desktop,token);
  const r=await fetch(target,{method,headers:h,body:JSON.stringify(payload)});
  return {status:r.status,data:await r.json()};
 };
 const health=await deskCall('GET',undefined,'/api/desktop/health');
 assert.equal(health.data.ok,true);
 const fail=await deskCall('PUT',next);assert.equal(fail.status,404);assert.deepEqual(readFields(await readRec()),next);
 const control=await deskCall('PATCH',next);assert.equal(control.status,200);
 const after=readFields(await readRec());assert.deepEqual(after,next);
 console.log('桌面转发函数与独立 DesktopHandler 联测',JSON.stringify({health:health.status,PUT:fail.status,PATCH:control.status,after}));
 console.log('页面脚本异常',JSON.stringify(errors));assert.deepEqual(errors,[]);
 const cases=['角色卡按钮保存','角色卡快捷键保存','重开核对角色卡','审稿过期拦截归档','桌面转发写入方法'];
 console.log(JSON.stringify({passed:true,cases:cases.map(name=>({name,passed:true}))}));
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
 if(browser)await browser.close();server.kill();if(server.exitCode===null&&server.signalCode===null)await once(server,'exit');
 fs.rmSync(temp,{recursive:true,force:true});
});
