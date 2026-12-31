'use strict';

// 中栏详情的暂存、提交、取消和冲突处理。全部样书、分支和浏览器资料均为本次临时创建。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn, execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');

const root = path.resolve(__dirname, '..');
const python = process.env.MOYU_TEST_PYTHON || 'python3';
const engine = process.env.MOYU_BROWSER_ENGINE || 'chromium';
const options = {viewport:{width:1440,height:950}, locale:'zh-CN', serviceWorkers:'block'};
const results = [];

function latch() {
  let signal;
  const promise = new Promise(resolve => {signal=resolve});
  return {signal,promise};
}

// 真实请求完成后再扣住回执，在这段时间内模拟继续输入或离开页面。
function hold() {
  const ready=latch(), resume=latch();
  let taken=false;
  return {
    ready: () => Promise.race([
      ready.promise,
      once(AbortSignal.timeout(15000),'abort').then(()=>{throw Error('请求未到达指定的响应关口')}),
    ]),
    release: () => resume.signal(),
    async intercept(route) {
      if(taken)return false;
      taken=true;
      const response=await route.fetch({maxRedirects:0,timeout:15000});
      ready.signal({status:response.status()});
      await resume.promise;
      await route.fulfill({response});
      return true;
    },
  };
}

async function refuseBlueprint(route,pathname,request) {
  if(pathname!=='/api/blueprint'||request.method()!=='PUT')return false;
  await route.fulfill({status:503,json:{error:'临时故障'}});
  return true;
}

async function run() {
  assert.ok(['chromium','firefox','webkit'].includes(engine),'不支持的测试浏览器');
  const browserType = require(process.env.MOYU_PLAYWRIGHT_MODULE || 'playwright')[engine];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'moyu-detail-'));
  const env = {
    PATH:process.env.PATH,HOME:tmp,USERPROFILE:tmp,TMPDIR:tmp,TMP:tmp,TEMP:tmp,
    PYTHONDONTWRITEBYTECODE:'1',PYTHONUTF8:'1',MOYU_HOST:'127.0.0.1',
    MOYU_DB:path.join(tmp,'work.sqlite3'),MOYU_CREDENTIALS_DIR:path.join(tmp,'creds'),
    MOYU_BACKUP_DIR:path.join(tmp,'backups'),
  };
  let app,browser,log='';
  try {
    app=spawn(python,['-B','-u','-c',`
from backend import server as service, moyu_studio_ext
moyu_studio_ext.install(service)
service.init_db()
httpd = service.ThreadingHTTPServer(("127.0.0.1", 0), service.Handler)
service.PORT = httpd.server_address[1]
print(service.PORT, flush=True)
httpd.serve_forever()
`],{cwd:root,env,stdio:['ignore','pipe','pipe']});
    app.stderr.on('data',buf=>{log=(log+buf).slice(-1800)});
    const [port]=await Promise.race([
      once(createInterface({input:app.stdout}),'line'),
      once(app,'exit').then(()=>{throw Error('本机测试服务启动失败 '+log)}),
      once(AbortSignal.timeout(30000),'abort').then(()=>{throw Error('等待本机服务超时 '+log)}),
    ]);
    assert.match(port,/^[0-9]+$/);
    const base='http://127.0.0.1:'+Number(port);
    const api=async(pid,route,payload,method=payload?'POST':'GET',branch)=>{
      const url=new URL(route,base);
      assert.equal(url.origin,base);
      const headers={'Content-Type':'application/json'};
      if(pid)headers['X-Moyu-Project']=pid;
      if(branch)headers['X-Moyu-Branch']=branch;
      const res=await fetch(url,{method,headers,body:JSON.stringify(payload),
        redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!res.ok)throw Error(route+' '+res.status+' '+await res.text());
      return res.json();
    };
    const read=book=>api(book.id,'/api/state');
    const seed=async title=>{
      const id=(await api(null,'/api/projects',{title,genre:'合成测试'})).project.id;
      const state=await api(id,'/api/state');
      Object.assign(state.chapters[0],{title:'第一章 石桥',body:title+'的原稿。'});
      state.chapters.push({id:'next_'+id,title:'第二章 秋雨',body:title+'另一章。',status:'草稿'});
      await api(id,'/api/state',state,'PUT');
      const bp=await api(id,'/api/blueprint');
      const volume={id:'vol_book',title:'第一卷',chapters:[{id:'plan_end',title:'第三章 一起回家',goal:'回家'}]};
      await api(id,'/api/blueprint',{expected_version:bp.version,blueprint:{...bp.blueprint,volumes:[volume]}},'PUT');
      return {id,branch:state.branch_id};
    };

    browser=await browserType.launch({headless:true,env});
    const restrict=async(context,errors,intercept)=>{
      context.setDefaultTimeout(15000);
      context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
      await context.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin!==base)return route.abort();
        if(intercept&&await intercept(route,url.pathname,req))return;
        return route.continue();
      });
    };
    const waitEditor=p=>p.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline&&
      view==='editor'&&!authorProjectSwitchActive&&!queueLoading&&!!document.querySelector('#chapterBody'));
    const enter=async(p,book)=>{
      await p.goto(base);
      await p.waitForLoadState('networkidle');
      await p.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline);
      if(!await p.evaluate(id=>view==='editor'&&requestedProject===id,book.id)){
        await p.waitForFunction(()=>authorHubLoadedFromServer&&!document.querySelector('.app-shell')?.inert);
        await p.locator('[data-project-open="'+book.id+'"]').click();
      }
      await waitEditor(p);
      assert.equal(await p.evaluate(()=>state.project.id),book.id);
      await p.evaluate(()=>clearTimeout(queueTimer));
    };
    const test=async(name,fn)=>{
      const context=await browser.newContext(options);
      const errors=[],gates=[];
      let hook;
      const pause=()=>{const gate=hold();gates.push(gate);return gate};
      try {
        await restrict(context,errors,(...args)=>hook?.(...args));
        const page=await context.newPage();
        const book=await seed('样书'+results.length);
        await enter(page,book);
        await fn({page,book,errors,pause,setHook:h=>{hook=h}});
        assert.deepEqual(errors,[]);
        results.push({name,passed:true});
        console.log('通过',name);
      } catch(err) {
        results.push({name,passed:false,error:err.message});
        console.error(name,err.stack);
      } finally {
        for(const gate of gates)gate.release();
        await context.close();
      }
    };
    const saved=p=>p.waitForFunction(()=>!syncInFlight&&!independentWrite&&!mergePending&&
      !isDirty()&&!saveError&&backendOnline);
    const prepareTwin=async(page,book)=>{
      const peer=await page.context().newPage();
      await enter(peer,book);
      await Promise.all([page,peer].map(p=>p.waitForFunction(()=>!!authorBlueprint)));
      return peer;
    };
    const refreshPosition=async p=>{
      // 先等本次页面的侧栏读取结束，避免刷新本身中断资料请求。
      await p.waitForFunction(()=>!document.querySelector('#workbenchContext')||
        !!document.querySelector('#workbenchContext [data-context-state],#workbenchContext .form-error'));
      const expected=await p.evaluate(()=>state.project.id);
      const requests=[];
      const record=req=>{
        if(new URL(req.url()).pathname==='/api/state'&&req.method()==='GET')
          requests.push(req.headers()['x-moyu-project']);
      };
      p.on('request',record);
      try{await p.reload();await waitEditor(p)}finally{p.off('request',record)}
      assert.equal(await p.evaluate(()=>state.project.id),expected);
      assert.ok(requests.length&&requests.every(id=>id===expected),'读取作品与显示作品不一致');
    };

    const planTarget={kind:'chapter_plan',volumeId:'vol_book',planId:'plan_end'};
    const volTarget={kind:'volume',id:'vol_book'};
    const openTarget=(p,target)=>p.evaluate(target=>authorOpenCenterTarget(target),target);
    const addBranch=(book,label)=>{
      const branch='branch_'+label;
      execFileSync(python,['-B','-c',`
import sys
from backend import server as service
project, branch=sys.argv[1:3]
with service.connect() as db:
    actor=service.workspace.resolve_scope(db,project)[2]
    db.execute("INSERT INTO branch VALUES(?,?,?,?,?,?,?)",(branch,project,None,None,None,"active","{}"))
    with service.workspace.use_scope(project,branch,actor):
        service.create_chapter(db,{"title":"分支作品首章","body":"分支的初稿"})
`,book.id,branch],{env,cwd:root,timeout:30000,stdio:'pipe'});
      return branch;
    };
    const branchOpen=async(p,id,branch)=>{
      const ok=await p.evaluate(async({id,branch})=>{
        authorActivateProjectScope(id,branch);
        render();
        return hydrate();
      },{id,branch});
      assert.ok(ok);
      await waitEditor(p);
      assert.equal(await p.evaluate(()=>state.branch_id),branch);
    };
    const bpOf=book=>api(book.id,'/api/blueprint');
    const planOf=async book=>(await bpOf(book)).blueprint.volumes[0].chapters[0];
    const metaOf=book=>api(book.id,'/api/studio/outline/meta');
    const back=page=>page.locator('[data-center-back-chapter],[data-volume-back-chapter]').first().click();
    const detailRows=page=>page.evaluate(()=>Object.entries(localStorage)
      .filter(([k])=>k.includes(':details:')).map(([k,v])=>JSON.parse(v)));
    const savedForm=page=>page.waitForFunction(()=>!document.querySelector('[data-detail-draft]:not([hidden])')&&!independentWrite&&!authorBlueprintPromise);
    const stage=async(page,book)=>{
      const st={id:'stg_'+book.id,stage_index:1,stage_name:'雨夜',start_chapter:1,end_chapter:3};
      const {stages}=await api(book.id,'/api/studio/outline/stages/save',{volume_id:'vol_book',stages:[st],replace_all:false});
      await page.evaluate(()=>authorEnsureOutlineMetaReady({force:true}));
      return {kind:'stage',volumeId:'vol_book',stageId:stages[0].id};
    };
    const record=async(page,book)=>{
      const data=await read(book);
      const rec={id:'card_'+book.id,type:'人物',name:'孤岭',description:'人物说明',aliases:[]};
      data.records.push(rec);
      await api(book.id,'/api/state',data,'PUT');
      assert.equal(await page.evaluate(()=>hydrate()),true);
      return {kind:'record',recordId:rec.id};
    };
    const updateBp=async(book,change)=>{
      const b=await bpOf(book);change(b.blueprint);
      return api(book.id,'/api/blueprint',{expected_version:b.version,blueprint:b.blueprint},'PUT');
    };
    const ensureFresh=async page=>{
      await page.evaluate(async()=>{await Promise.all([authorEnsureBlueprintReady({force:true}),authorEnsureOutlineMetaReady({force:true})])});
    };
    const reopen=async(page,target)=>{
      await back(page);
      await openTarget(page,target);
    };

    // 普通编辑、晚到回执与窗口隔离。
    await test('K01 章纲仅暂存，刷新后恢复，确认保存才入库并清除草稿',async({page,book})=>{
      const value='刷新后原样恢复的文字\n含空行与🌙';
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill(value);
      await page.locator('#studioPlanBeat').fill('次要节拍');
      assert.equal((await planOf(book)).goal,'回家');
      assert.equal((await metaOf(book)).chapter_plan_exts.plan_end,undefined);
      assert.equal((await detailRows(page)).length,1);
      await refreshPosition(page);
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),value);
      await page.locator('[data-plan-save]').click();
      await savedForm(page);
      assert.equal((await planOf(book)).goal,value);
      assert.equal((await metaOf(book)).chapter_plan_exts.plan_end.conflict_beat,'次要节拍');
      assert.equal((await detailRows(page)).length,0);
    });
    await test('K02 失联或服务提交失败不清草稿，可以重试',async({page,book,setHook})=>{
      const text='断开后的文字';
      await openTarget(page,planTarget);
      await page.locator('#studioPlanBeat').fill(text);
      setHook(async(route,path)=>{
        if(path==='/api/studio/outline/chapter-ext'){
          await route.fulfill({status:503,json:{error:'章纲扩展暂时不可用'}});return true;
        }
      });
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('章纲扩展暂时不可用'));
      await reopen(page,planTarget);
      assert.equal(await page.locator('#studioPlanBeat').inputValue(),text);
      assert.ok((await detailRows(page)).length);
      setHook(null);
      await page.locator('[data-plan-save]').click();
      await savedForm(page);
      assert.equal((await metaOf(book)).chapter_plan_exts.plan_end.conflict_beat,text);
      assert.equal((await detailRows(page)).length,0);
    });
    await test('K03 分卷与指南在同一次快照提交，请求中再输入保留到下一稿',async({page,book,setHook,pause})=>{
      const gate=pause();
      setHook((route,path,req)=>path==='/api/blueprint'&&req.method()==='PUT'&&gate.intercept(route));
      await openTarget(page,volTarget);
      await page.locator('#studioVolumeSummaryInput').fill('第一次卷纲');
      await page.locator('#studioVolMainTarget').fill('第一目标');
      await page.locator('[data-volume-save]').click();
      assert.equal((await gate.ready()).status,200);
      await page.locator('#studioVolumeSummaryInput').fill('第二次卷纲');
      await page.locator('#studioVolMainTarget').fill('后续目标');
      const done=page.waitForResponse(r=>r.url().endsWith('/api/studio/outline/volume-guide'));
      gate.release();await done;
      await page.waitForFunction(()=>!document.querySelector('#studioVolumeSaveBtn').disabled);
      assert.equal((await bpOf(book)).blueprint.volumes[0].summary,'第一次卷纲');
      assert.equal((await metaOf(book)).volume_guides.vol_book.main_target,'第一目标');
      await reopen(page,volTarget);
      assert.equal(await page.locator('#studioVolumeSummaryInput').inputValue(),'第二次卷纲');
      assert.equal(await page.locator('#studioVolMainTarget').inputValue(),'后续目标');
      await page.locator('[data-volume-save]').click();
      await savedForm(page);
      assert.equal((await metaOf(book)).volume_guides.vol_book.main_target,'后续目标');
      assert.equal((await detailRows(page)).length,0);
    });
    await test('K04 章纲和扩展写入使用同一快照，作者改回原值也保留',async({page,book,setHook,pause})=>{
      const gate=pause();
      setHook((route,path,req)=>path==='/api/blueprint'&&req.method()==='PUT'&&gate.intercept(route));
      await openTarget(page,planTarget);
      await page.locator('#studioPlanBeat').fill('第一次');
      await page.locator('#studioPlanGoal').fill('先改');
      await page.locator('[data-plan-save]').click();
      assert.equal((await gate.ready()).status,200);
      await page.locator('#studioPlanGoal').fill('回家');
      await page.locator('#studioPlanBeat').fill('后来改');
      gate.release();
      await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('后续输入'));
      assert.equal((await planOf(book)).goal,'先改');
      assert.equal((await metaOf(book)).chapter_plan_exts.plan_end.conflict_beat,'第一次');
      await reopen(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'回家');
      assert.equal(await page.locator('#studioPlanBeat').inputValue(),'后来改');
    });
    await test('K05 设定卡显式取消可撤销，确认后只放弃本卡',async({page,book})=>{
      const target=await record(page,book);
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('勿误删');
      await openTarget(page,target);
      await page.locator('#studioRecordDescInput').fill('本卡独享');
      page.once('dialog',d=>d.dismiss());
      await back(page);
      assert.equal(await page.locator('#studioRecordDescInput').inputValue(),'本卡独享');
      page.once('dialog',d=>d.accept());
      await back(page);
      await openTarget(page,target);
      assert.equal(await page.locator('#studioRecordDescInput').inputValue(),'人物说明');
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'勿误删');
    });
    await test('K06 双窗口同一条章纲分别输入并刷新，各自恢复',async({page,book})=>{
      const peer=await prepareTwin(page,book);
      await Promise.all([openTarget(page,planTarget),openTarget(peer,planTarget)]);
      await page.locator('#studioPlanGoal').fill('甲页独立');
      await peer.locator('#studioPlanGoal').fill('乙页独立');
      await refreshPosition(page); await refreshPosition(peer);
      await Promise.all([openTarget(page,planTarget),openTarget(peer,planTarget)]);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'甲页独立');
      assert.equal(await peer.locator('#studioPlanGoal').inputValue(),'乙页独立');
      assert.equal((await planOf(book)).goal,'回家');
    });
    await test('K07 另一处修改同一字段不自动混入，作者核对后可重新编辑',async({page,book})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('仅在本机');
      await back(page);
      await updateBp(book,bp=>bp.volumes[0].chapters[0].goal='另一窗口先入库');
      await refreshPosition(page);
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'另一窗口先入库');
      assert.ok((await page.locator('[data-detail-draft]').innerText()).includes('仅在本机'));
      await page.locator('[data-plan-save]').click();
      assert.equal((await planOf(book)).goal,'另一窗口先入库');
      await page.locator('[data-detail-resolve]').click();
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'仅在本机');
      assert.equal((await planOf(book)).goal,'另一窗口先入库');
      await page.locator('#studioPlanGoal').fill('核对后的合并稿');
      await page.locator('[data-plan-save]').click();
      await savedForm(page);
      assert.equal((await planOf(book)).goal,'核对后的合并稿');
    });
    await test('K08 另一处修改不同字段随最新书库显示',async({page,book})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('本地目标');
      await back(page);
      await updateBp(book,bp=>bp.volumes[0].chapters[0].hook='书库新钩子');
      await refreshPosition(page);
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'本地目标');
      assert.equal(await page.locator('#studioPlanHook').inputValue(),'书库新钩子');
    });
    await test('K09 阶段提交后修改，旧回执不清新稿',async({page,book,setHook,pause})=>{
      const target=await stage(page,book),gate=pause();
      setHook((route,path)=>path==='/api/studio/outline/stages/save'&&gate.intercept(route));
      await openTarget(page,target);
      await page.locator('#studioStageThinking').fill('先发阶段');
      await page.locator('[data-stage-save]').click();
      assert.equal((await gate.ready()).status,200);
      await page.locator('#studioStageThinking').fill('后改阶段');
      gate.release();
      await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('新的输入'));
      assert.equal((await metaOf(book)).stages_by_volume.vol_book[0].analysis_thinking,'先发阶段');
      await reopen(page,target);
      assert.equal(await page.locator('#studioStageThinking').inputValue(),'后改阶段');
      await page.locator('[data-stage-save]').click();
      await savedForm(page);
      assert.equal((await metaOf(book)).stages_by_volume.vol_book[0].analysis_thinking,'后改阶段');
    });
    await test('K10 设定卡提交后离页，再次打开后的草稿不被旧回执清除',async({page,book,setHook,pause})=>{
      const target=await record(page,book),gate=pause();
      setHook((route,path,req)=>path==='/api/records/'+target.recordId&&req.method()==='PATCH'&&gate.intercept(route));
      await openTarget(page,target);
      await page.locator('#studioRecordDescInput').fill('第一稿');
      await page.locator('[data-record-save]').click();
      assert.equal((await gate.ready()).status,200);
      await page.locator('#studioRecordDescInput').fill('暂时修改');
      await openTarget(page,planTarget);
      await openTarget(page,target);
      await page.locator('#studioRecordDescInput').fill('第二稿');
      gate.release();await saved(page);
      assert.equal((await read(book)).records.find(r=>r.id===target.recordId).description,'第一稿');
      assert.equal(await page.locator('#studioRecordDescInput').inputValue(),'第二稿');
      assert.ok(JSON.stringify(await detailRows(page)).includes('第二稿'));
    });

    // 存储不可用、分支、分场与重启恢复。
    await test('K11 存储失败保留内存并阻止静默退出，恢复保存后解除',async({page,book})=>{
      await openTarget(page,planTarget);
      await page.evaluate(()=>{
        const old=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value){if(String(key).includes(':details:'))throw new Error('测试写入失败');return old.call(this,key,value)};
      });
      await page.locator('#studioPlanGoal').fill('没有落盘的原稿');
      assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('detail-draft')));
      await reopen(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'没有落盘的原稿');
      await page.locator('[data-plan-save]').click();
      await savedForm(page);
      assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('detail-draft')),false);
      assert.equal((await planOf(book)).goal,'没有落盘的原稿');
    });
    await test('K12 同一作品两个真实分支建立同编号章纲互不串用',async({page,book})=>{
      const branch=addBranch(book,'K12');
      const branchApi=body=>api(book.id,'/api/blueprint',body,body?'PUT':'GET',branch);
      const bp=await branchApi();
      await branchApi({expected_version:bp.version,blueprint:{...bp.blueprint,volumes:[{id:'vol_book',title:'第一卷',chapters:[{id:'plan_end',title:'归处',goal:'分支目标'}]}]}});
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('正本草稿');
      await branchOpen(page,book.id,branch);
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'分支目标');
      await page.locator('#studioPlanGoal').fill('另一分支草稿');
      await branchOpen(page,book.id,book.branch);
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'正本草稿');
    });
    await test('K13 未通过分场校验不修改共享规划',async({page,book})=>{
      await updateBp(book,bp=>{bp.volumes[0].chapters[0].scenes=[{id:'scene1',title:'晨',goal:'起床'}]});
      await ensureFresh(page);await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('校验失败不得泄漏');
      const remove=page.locator('[data-scene-remove]').first();
      await remove.evaluate(el=>el.dataset.sceneRemove='99');
      await remove.click();
      await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('分场已变化'));
      assert.equal(await page.evaluate(()=>authorBlueprint.volumes[0].chapters[0].goal),'回家');
      assert.equal(await page.evaluate(()=>authorBlueprintDirty),false);
      assert.equal((await planOf(book)).goal,'回家');
    });
    await test('K14 取消删除保留草稿，确认删除再清除',async({page,book})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('将被删除');
      const del=page.locator('[data-plan-delete]');
      assert.equal(await del.count(),1);
      page.once('dialog',d=>d.dismiss());
      await del.click();assert.equal((await detailRows(page)).length,1);
      page.once('dialog',d=>d.accept());await del.click();
      await page.waitForFunction(()=>!!document.querySelector('#studioVolumeWorkspace'));
      assert.equal((await bpOf(book)).blueprint.volumes[0].chapters.length,0);
      assert.equal((await detailRows(page)).length,0);
    });
    await test('K15 分场重新排序仍按原分场身份恢复',async({page,book})=>{
      await updateBp(book,bp=>{bp.volumes[0].chapters[0].scenes=[{id:'scene1',title:'晨',goal:'起床'},{id:'scene2',title:'夜',goal:'休息'}]});
      await ensureFresh(page);await openTarget(page,planTarget);
      const first=page.locator('[data-scene-id="scene1"] [data-sc-f="goal"]'),second=page.locator('[data-scene-id="scene2"] [data-sc-f="goal"]');
      await second.fill('夜间修改');
      await updateBp(book,bp=>bp.volumes[0].chapters[0].scenes.reverse());
      await refreshPosition(page);await openTarget(page,planTarget);
      assert.equal(await first.inputValue(),'起床');assert.equal(await second.inputValue(),'夜间修改');
    });
    await test('K16 关闭整个浏览器后重开同一隔离资料目录，卷纲和折叠指南均恢复',async({book,errors})=>{
      const profile=path.join(tmp,'profile');
      async function open(fn){
        const isolated=await browserType.launchPersistentContext(profile,{...options,headless:true,env,timeout:30000});
        try{
          await restrict(isolated,errors);
          const p=await isolated.newPage();
          await enter(p,book);
          await openTarget(p,volTarget);
          await fn(p);
        }finally{await isolated.close()}
      }
      await open(async p=>{
        await p.locator('#studioVolumeSummaryInput').fill('重启后的卷纲');
        if(!await p.locator('#studioVolCoreConflict').isVisible())await p.locator('details.studio-vol-guide-box>summary').click();
        await p.locator('#studioVolCoreConflict').fill('重启后的冲突');
      });
      await open(async p=>{
        assert.equal(await p.locator('#studioVolumeSummaryInput').inputValue(),'重启后的卷纲');
        assert.equal(await p.locator('#studioVolCoreConflict').inputValue(),'重启后的冲突');
        assert.ok(await p.locator('#studioVolCoreConflict').isVisible());
      });
    });

    // 上限、版本冲突、提交期间改回原值。
    await test('K17 指南超出字符上限时拦截整次提交，修正后可保存满额表情符号',async({page,book,setHook})=>{
      await openTarget(page,volTarget);
      const long='🌙'.repeat(600);
      const conflict=page.locator('#studioVolCoreConflict');
      if(!await conflict.isVisible())await page.locator('details.studio-vol-guide-box>summary').click();
      await conflict.fill(long+'末');
      await page.locator('#studioVolumeSummaryInput').fill('不能先送出');
      const writes=[];
      setHook((route,path,req)=>{if(req.method()==='PUT'||req.method()==='POST')writes.push(path)});
      await page.locator('[data-volume-save]').click();
      await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('最多 600 字'));
      assert.equal(writes.some(p=>p==='/api/blueprint'||p==='/api/studio/outline/volume-guide'),false);
      await reopen(page,volTarget);
      assert.equal(await conflict.inputValue(),long+'末');
      await conflict.fill(long);
      await page.locator('[data-volume-save]').click();
      await savedForm(page);
      assert.equal((await metaOf(book)).volume_guides.vol_book.core_conflict,long);
      assert.deepEqual(await detailRows(page),[]);
    });
    await test('K18 章纲扩展超长或条目过多均拒绝写入，完整原文留在本机',async({page,book})=>{
      await openTarget(page,planTarget);
      const beat='节'.repeat(1201);
      const entities=Array.from({length:25},(_,i)=>'角色'+i).join('、');
      await page.locator('#studioPlanGoal').fill('整体待确认');
      await page.locator('#studioPlanBeat').fill(beat);
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('最多 1200 字'));
      await page.locator('#studioPlanBeat').fill('');
      await page.locator('#studioPlanEntities').fill(entities);
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('最多 24 条'));
      await reopen(page,planTarget);
      assert.equal(await page.locator('#studioPlanEntities').inputValue(),entities);
      assert.equal((await planOf(book)).goal,'回家');
      assert.equal(await page.evaluate(()=>authorBlueprint.volumes[0].chapters[0].goal),'回家');
    });
    await test('K19 书库版本冲突没有被草稿拦截，保留两版且不提交后续扩展',async({page,book})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('先保存本机稿');
      await page.locator('#studioPlanBeat').fill('稍后再提交');
      await updateBp(book,bp=>bp.volumes[0].chapters[0].goal='对方已写入');
      const receipt=page.waitForResponse(r=>r.url().endsWith('/api/blueprint')&&r.request().method()==='PUT');
      await page.locator('[data-plan-save]').click();
      assert.equal((await receipt).status(),409);
      await page.waitForFunction(()=>!!authorBlueprintConflict&&!authorBlueprintPromise);
      assert.equal((await planOf(book)).goal,'对方已写入');
      assert.ok(JSON.stringify(await detailRows(page)).includes('先保存本机稿'));
      assert.equal((await metaOf(book)).chapter_plan_exts.plan_end,undefined);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'先保存本机稿');
    });
    await test('K20 同书同卷不同章纲独立，放弃本页只清本条',async({page,book})=>{
      await updateBp(book,bp=>bp.volumes[0].chapters.push({id:'other',title:'另一章',goal:'赶路'}));
      await ensureFresh(page);
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('第一条');
      await openTarget(page,{...planTarget,planId:'other'});
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'赶路');
      await page.locator('#studioPlanGoal').fill('第二条');
      assert.equal((await detailRows(page)).length,2);
      page.once('dialog',d=>d.accept());
      await page.locator('[data-detail-discard]').click();
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'赶路');
      assert.equal((await detailRows(page)).length,1);
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'第一条');
    });
    await test('K21 提交后改回原值，回执未到前离开并二次打开，保留最后输入',async({page,book,setHook,pause})=>{
      const gate=pause();
      setHook((route,path,req)=>path==='/api/blueprint'&&req.method()==='PUT'&&gate.intercept(route));
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('甲点击提交');
      await page.locator('[data-plan-save]').click();
      assert.equal((await gate.ready()).status,200);
      await page.locator('#studioPlanGoal').fill('回家');
      await openTarget(page,volTarget);
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'回家');
      gate.release();
      await page.waitForFunction(()=>!authorBlueprintPromise&&!independentWrite);
      await refreshPosition(page);await openTarget(page,planTarget);
      assert.equal((await planOf(book)).goal,'甲点击提交');
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'回家');
    });
    await test('K22 未通过分场字数限制不污染全局规划',async({page,book})=>{
      await updateBp(book,bp=>{bp.volumes[0].chapters[0].scenes=[{id:'scene1',title:'晨',goal:'起床'}]});
      await ensureFresh(page);await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('分场超长不得写入');
      await page.locator('[data-scene-id="scene1"] [data-sc-f="location"]').fill('村'.repeat(501));
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>!authorBlueprintPromise&&!independentWrite);
      assert.equal((await planOf(book)).goal,'回家');
      assert.equal(await page.evaluate(()=>authorBlueprint.volumes[0].chapters[0].goal),'回家');
      assert.equal(await page.evaluate(()=>authorBlueprintDirty),false);
    });
    await test('K23 阶段提交改回原文，回执未到前重开不丢最新输入',async({page,book,setHook,pause})=>{
      const target=await stage(page,book),gate=pause();
      setHook((route,path)=>path==='/api/studio/outline/stages/save'&&gate.intercept(route));
      await openTarget(page,target);
      await page.locator('#studioStageThinking').fill('第一笔');
      await page.locator('[data-stage-save]').click();
      assert.equal((await gate.ready()).status,200);
      await page.locator('#studioStageThinking').fill('');
      await openTarget(page,volTarget);
      await openTarget(page,target);
      assert.equal(await page.locator('#studioStageThinking').inputValue(),'');
      const done=page.waitForResponse(r=>r.url().endsWith('/api/studio/outline/stages/save'));
      gate.release();await done;
      await refreshPosition(page);await openTarget(page,target);
      assert.equal((await metaOf(book)).stages_by_volume.vol_book[0].analysis_thinking,'第一笔');
      assert.equal(await page.locator('#studioStageThinking').inputValue(),'');
    });
    await test('K24 章纲新增不会提交原页未点保存的内容，返回原页可继续编辑',async({page,book})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('原页本地');
      await page.evaluate(()=>authorCreateAndOpenChapterPlan('vol_book'));
      await page.waitForFunction(()=>document.querySelector('#studioChapterPlanWorkspace')?.dataset.planId?.startsWith('plan_')&&document.querySelector('#studioChapterPlanWorkspace').dataset.planId!=='plan_end');
      const plans=(await bpOf(book)).blueprint.volumes[0].chapters;
      assert.equal(plans.length,2);
      assert.equal(plans[0].goal,'回家');
      assert.equal(plans[1].goal,'');
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'原页本地');
    });

    // 写入失败后能继续编辑，不会被别的保存操作一并写入书库。
    await test('K25 设定卡保存失败保留内容，确认重试后写入并清除',async({page,book,setHook})=>{
      const target=await record(page,book);
      await openTarget(page,target);
      await page.locator('#studioRecordDescInput').fill('断电前的说明');
      setHook(async(route,path,req)=>{
        if(path==='/api/records/'+target.recordId&&req.method()==='PATCH'){
          await route.fulfill({status:503,json:{error:'测试服务不可用'}});return true;
        }
      });
      await page.locator('[data-record-save]').click();
      await page.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('测试服务不可用'));
      assert.equal((await read(book)).records.find(r=>r.id===target.recordId).description,'人物说明');
      await openTarget(page,volTarget);await openTarget(page,target);
      assert.equal(await page.locator('#studioRecordDescInput').inputValue(),'断电前的说明');
      setHook(null);await page.locator('[data-record-save]').click();await savedForm(page);
      assert.equal((await read(book)).records.find(r=>r.id===target.recordId).description,'断电前的说明');
      assert.deepEqual(await detailRows(page),[]);
    });
    await test('K26 章纲提交被拒绝后仍留有可见草稿，不把内存原稿误判为书库已保存',async({page,book,setHook})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('需要重试的目标');
      setHook(refuseBlueprint);
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>!authorBlueprintPromise && document.querySelector('#toast').textContent.includes('章纲保存失败'));
      await reopen(page,planTarget);
      assert.equal((await planOf(book)).goal,'回家');
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'需要重试的目标');
      assert.equal(await page.evaluate(()=>authorBlueprintDirty),false);
      assert.equal((await detailRows(page)).length,1);
      assert.equal(await page.locator('[data-detail-draft]').isVisible(),true);
      setHook(null);
      await page.locator('[data-plan-save]').click();await savedForm(page);
      assert.equal((await planOf(book)).goal,'需要重试的目标');
      assert.deepEqual(await detailRows(page),[]);
    });
    await test('K27 章纲提交被拒绝时点放弃，恢复已保存内容，共享规划不再携带失败的修改',async({page,book,setHook})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('拒绝后撤销');
      setHook(refuseBlueprint);
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>!authorBlueprintPromise && document.querySelector('#toast').textContent.includes('章纲保存失败'));
      page.once('dialog',d=>d.accept());
      await page.locator('[data-detail-discard]').click();
      assert.equal((await planOf(book)).goal,'回家');
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'回家');
      assert.equal(await page.evaluate(()=>authorBlueprint.volumes[0].chapters[0].goal),'回家');
      assert.equal(await page.evaluate(()=>authorBlueprintDirty),false);
    });
    await test('K28 章纲保存失败后另存卷纲，无关点击不得捎带先前失败的本地编辑',async({page,book,setHook})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('不能被卷纲捎带');
      setHook(refuseBlueprint);
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>!authorBlueprintPromise && document.querySelector('#toast').textContent.includes('章纲保存失败'));
      setHook(null);await openTarget(page,volTarget);
      await page.locator('#studioVolumeSummaryInput').fill('另存的卷纲');
      await page.locator('[data-volume-save]').click();await savedForm(page);
      assert.equal((await bpOf(book)).blueprint.volumes[0].summary,'另存的卷纲');
      assert.equal((await planOf(book)).goal,'回家');
      await openTarget(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'不能被卷纲捎带');
    });
    await test('K29 删除被拒绝后原章纲可继续读写，未保存草稿仍在',async({page,book,setHook})=>{
      await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('未提交的目标');
      setHook(refuseBlueprint);
      page.once('dialog',d=>d.accept());
      await page.locator('[data-plan-delete]').click();
      await page.waitForFunction(()=>!authorBlueprintPromise&&document.querySelector('#toast').textContent.includes('规划未保存'));
      assert.equal((await planOf(book)).goal,'回家');
      assert.equal((await detailRows(page)).length,1);
      assert.equal(await page.evaluate(()=>authorBlueprint.volumes[0].chapters.length),1);
      await reopen(page,planTarget);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'未提交的目标');
    });
    await test('K30 保存失败后书库版本冲突仍可见，双方内容均保留可恢复',async({page,book})=>{
      await openTarget(page,planTarget);await page.locator('#studioPlanGoal').fill('人工保留');
      await updateBp(book,bp=>bp.volumes[0].chapters[0].goal='书库先改');
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>!!authorBlueprintConflict&&!authorBlueprintPromise);
      await refreshPosition(page); await openTarget(page,planTarget);
      assert.equal((await planOf(book)).goal,'书库先改');
      assert.equal(await page.evaluate(()=>!!authorBlueprintConflict),true);
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'人工保留');
    });
    await test('K31 规划写入被拒绝时保留提交前原有的总纲草稿',async({page,book,setHook})=>{
      await openTarget(page,planTarget);
      await page.evaluate(()=>{authorSetBlueprintField('tone','原有的总纲');authorStageBlueprint()});
      await page.locator('#studioPlanGoal').fill('拒绝的细纲');
      setHook(refuseBlueprint);
      await page.locator('[data-plan-save]').click();
      await page.waitForFunction(()=>!authorBlueprintPromise && document.querySelector('#toast').textContent.includes('章纲保存失败'));
      assert.equal(await page.evaluate(()=>authorBlueprint.tone),'原有的总纲');
      assert.equal(await page.evaluate(()=>authorReadBlueprintDraft().blueprint.tone),'原有的总纲');
      assert.equal(await page.evaluate(()=>authorBlueprintDirty),true);
      assert.equal(await page.evaluate(()=>authorBlueprint.volumes[0].chapters[0].goal),'回家');
      assert.equal((await detailRows(page)).length,1);
      assert.equal((await planOf(book)).goal,'回家');
    });
    await test('K32 卷纲保存失败后章纲成功入库，卷纲保持为本地草稿',async({page,book,setHook})=>{
      await openTarget(page,volTarget);
      await page.locator('#studioVolumeSummaryInput').fill('仅在本地的卷纲');
      setHook(refuseBlueprint);
      await page.locator('[data-volume-save]').click();
      await page.waitForFunction(()=>!authorBlueprintPromise && document.querySelector('#toast').textContent.includes('保存卷纲失败'));
      setHook(null); await openTarget(page,planTarget);
      await page.locator('#studioPlanGoal').fill('另存的章纲');
      await page.locator('[data-plan-save]').click();
      await savedForm(page);
      assert.equal((await planOf(book)).goal,'另存的章纲');
      assert.equal((await bpOf(book)).blueprint.volumes[0].summary,'');
      await openTarget(page,volTarget);
      assert.equal(await page.locator('#studioVolumeSummaryInput').inputValue(),'仅在本地的卷纲');
    });
    await test('K33 新增章纲失败可重试，只会新增一次',async({page,book,setHook})=>{
      await openTarget(page,planTarget);
      setHook(refuseBlueprint);
      await page.evaluate(()=>authorCreateAndOpenChapterPlan('vol_book'));
      assert.equal(await page.evaluate(()=>authorBlueprint.volumes[0].chapters.length),1);
      assert.equal((await bpOf(book)).blueprint.volumes[0].chapters.length,1);
      setHook(null);await page.evaluate(()=>authorCreateAndOpenChapterPlan('vol_book'));
      assert.equal((await bpOf(book)).blueprint.volumes[0].chapters.length,2);
    });

    // 让真实书库拒绝一次过期版本的规划，等界面重绘、作者继续修改后再交回失败结果。
    for(const [name,target,field,extra,saveButton] of [
      ['K34 卷纲写入待确认时重绘，失败后仍能找回卷名和后填的指南',volTarget,
        '#studioVolumeTitleInput','#studioVolMainTarget','[data-volume-save]'],
      ['K35 章纲写入待确认时重绘，失败后仍能找回目标和后填的节拍',planTarget,
        '#studioPlanGoal','#studioPlanBeat','[data-plan-save]']
    ])await test(name,async({page,book,setHook,pause})=>{
      const volume=target===volTarget;
      const submitted=volume?'第二次落潮':'将旧信交给船夫';
      const later=volume?'借船渡过险滩':'船夫认出了笔迹';
      const stored=bp=>volume?bp.volumes[0].title:bp.volumes[0].chapters[0].goal;
      const extension=meta=>volume?meta.volume_guides.vol_book?.main_target:
        meta.chapter_plan_exts.plan_end?.conflict_beat;
      await openTarget(page,target);
      const before=await bpOf(book);
      const gate=pause();
      let sent;
      setHook((route,path,req)=>{
        if(path!=='/api/blueprint'||req.method()!=='PUT')return false;
        sent=req.postDataJSON();
        const postData=JSON.stringify({...sent,expected_version:before.version-1});
        return gate.intercept({
          fetch:opts=>route.fetch({...opts,postData}),
          fulfill:opts=>route.fulfill(opts)
        });
      });
      await page.locator(field).fill(submitted);
      await page.locator(saveButton).click();
      assert.equal((await gate.ready()).status,409);
      assert.equal(sent.expected_version,before.version);
      assert.equal(stored(sent.blueprint),submitted);
      await page.evaluate(()=>render());
      assert.equal(await page.locator(field).inputValue(),submitted);
      await page.locator(extra).fill(later);
      gate.release();
      await page.waitForFunction(()=>!independentWrite&&!authorBlueprintPromise&&!authorBlueprintDirty);
      setHook(null);
      const rejected=await bpOf(book);
      assert.equal(rejected.version,before.version);
      assert.equal(stored(rejected.blueprint),stored(before.blueprint));
      assert.equal(extension(await metaOf(book)),undefined);
      await reopen(page,target);
      assert.equal(await page.locator(field).inputValue(),submitted);
      assert.equal(await page.locator(extra).inputValue(),later);
      assert.equal(await page.locator('[data-detail-draft]').isVisible(),true);
      await page.locator(saveButton).click();
      await savedForm(page);
      const retried=await bpOf(book);
      assert.equal(retried.version,before.version+1);
      assert.equal(stored(retried.blueprint),submitted);
      assert.equal(extension(await metaOf(book)),later);
      assert.deepEqual(await detailRows(page),[]);
    });

    // 一窗只改标题，另一窗改内容。过期窗口直接点第二次保存，不得把另一窗的标题改回来。
    for(const [name,target,peerInput,field,extra,button] of [
      ['K36 双窗分卷改不同字段，过期表单直接重试不覆盖另一窗的新卷名',volTarget,
        '#volumeTitle','#studioVolumeSummaryInput','#studioVolMainTarget','[data-volume-save]'],
      ['K37 双窗章纲改不同字段，过期表单直接重试不覆盖另一窗的新标题',planTarget,
        '#planChapterTitle','#studioPlanGoal','#studioPlanBeat','[data-plan-save]']
    ])await test(name,async({page,book})=>{
      const peer=await prepareTwin(page,book),volume=target===volTarget;
      const readItem=async()=>volume?(await bpOf(book)).blueprint.volumes[0]:await planOf(book);
      const peerTitle='另一窗口已经保存的新标题',localText='本页未保存的内容',extension='本页另填的资料';
      const initial=await readItem();
      await openTarget(page,target);
      await page.locator(field).fill(localText);
      await page.locator(extra).fill(extension);
      await peer.evaluate(volume=>{
        const item=authorBlueprint.volumes[0];
        if(volume)authorVolumeForm(item);
        else authorPlannedChapterForm(item.id,item.chapters[0].id);
      },volume);
      const form=peer.locator('.author-form').filter({has:peer.locator(peerInput)});
      await form.locator(peerInput).fill(peerTitle);
      await form.locator('button[type=submit]').click();
      await form.waitFor({state:'detached'});
      assert.equal((await readItem()).title,peerTitle);
      const receipt=page.waitForResponse(r=>r.url().endsWith('/api/blueprint')&&r.request().method()==='PUT');
      await page.locator(button).click();
      assert.equal((await receipt).status(),409);
      await page.waitForFunction(()=>!authorBlueprintPromise&&!independentWrite);
      assert.equal(await page.evaluate(()=>!!authorBlueprintConflict),false);
      assert.equal((await readItem()).title,peerTitle);
      assert.equal((await readItem())[volume?'summary':'goal'],initial[volume?'summary':'goal']);
      assert.equal(await page.locator(volume?'#studioVolumeTitleInput':'#studioPlanTitleInput').inputValue(),peerTitle);
      assert.equal(await page.evaluate(()=>authorBlueprintDirty),false);
      assert.ok(JSON.stringify(await detailRows(page)).includes(localText));
      assert.equal(await page.locator(field).inputValue(),localText);
      assert.equal(await page.locator(extra).inputValue(),extension);
      await page.locator(button).click();
      await savedForm(page);
      const item=await readItem(),meta=await metaOf(book);
      assert.equal(item.title,peerTitle);
      assert.equal(item[volume?'summary':'goal'],localText);
      assert.equal(volume?meta.volume_guides.vol_book.main_target:meta.chapter_plan_exts.plan_end.conflict_beat,extension);
      assert.deepEqual(await detailRows(page),[]);
    });

    await test('K38 另一窗改标题，放弃被拒的章纲后别处保存不捎带未确认的目标',async({page,book})=>{
      await openTarget(page,planTarget);
      const before=await planOf(book);
      await page.locator('#studioPlanGoal').fill('此处只想试写');
      await updateBp(book,bp=>bp.volumes[0].chapters[0].title='另一窗口先保存');
      const reply=page.waitForResponse(r=>r.url().endsWith('/api/blueprint')&&r.request().method()==='PUT');
      await page.locator('[data-plan-save]').click();
      assert.equal((await reply).status(),409);
      await page.waitForFunction(()=>!authorBlueprintPromise&&!independentWrite);
      assert.equal(await page.locator('#studioPlanTitleInput').inputValue(),'另一窗口先保存');
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),'此处只想试写');
      assert.equal(await page.evaluate(()=>authorBlueprintDirty),false);
      page.once('dialog',d=>d.accept());
      await page.locator('[data-detail-discard]').click();
      assert.equal(await page.locator('#studioPlanGoal').inputValue(),before.goal);
      assert.deepEqual(await detailRows(page),[]);
      assert.equal(await page.evaluate(()=>{
        authorSetBlueprintField('tone','清淡隽永');
        authorStageBlueprint();
        return authorSaveBlueprint();
      }),true);
      const bp=(await bpOf(book)).blueprint;
      assert.equal(bp.tone,'清淡隽永');
      assert.equal(bp.volumes[0].chapters[0].goal,before.goal);
      assert.equal(bp.volumes[0].chapters[0].title,'另一窗口先保存');
    });
    await test('K39 规划在后台已更新而卷纲表单未换，先显示新卷名再允许保存',async({page,book})=>{
      await openTarget(page,volTarget);
      await page.locator('#studioVolumeSummaryInput').fill('江边一盏灯。');
      await page.locator('#studioVolMainTarget').fill('找到摆渡人');
      await updateBp(book,bp=>bp.volumes[0].title='另一扇窗口的渡口');
      const latest=await bpOf(book);
      await page.evaluate(()=>authorEnsureBlueprintReady({force:true}));
      assert.equal(await page.locator('#studioVolumeTitleInput').inputValue(),'第一卷');
      const writes=[];
      page.on('request',r=>{if(r.method()==='PUT'&&r.url().endsWith('/api/blueprint'))writes.push(r.url())});
      await page.locator('[data-volume-save]').click();
      await page.waitForFunction(()=>!authorBlueprintPromise&&!independentWrite);
      assert.equal(await page.locator('#studioVolumeTitleInput').inputValue(),'另一扇窗口的渡口');
      assert.deepEqual(writes,[]);
      assert.equal((await bpOf(book)).version,latest.version);
      assert.equal((await metaOf(book)).volume_guides.vol_book,undefined);
      assert.equal(await page.locator('#studioVolumeSummaryInput').inputValue(),'江边一盏灯。');
      assert.equal(await page.locator('#studioVolMainTarget').inputValue(),'找到摆渡人');
      await page.locator('[data-volume-save]').click();
      await savedForm(page);
      assert.equal(writes.length,1);
      const after=(await bpOf(book)).blueprint.volumes[0];
      assert.equal(after.title,'另一扇窗口的渡口');
      assert.equal(after.summary,'江边一盏灯。');
      assert.equal((await metaOf(book)).volume_guides.vol_book.main_target,'找到摆渡人');
    });

    await test('K40 自动归属按工作台实际章号，手选的阶段仍优先',async({page,book})=>{
      const {stages}=await api(book.id,'/api/studio/outline/stages/save',{volume_id:'vol_book',stages:[
        {stage_index:1,stage_name:'渡口',start_chapter:1,end_chapter:2},
        {stage_index:2,stage_name:'回家',start_chapter:3,end_chapter:5}
      ]});
      const check=async(index,exists)=>{
        await openTarget(page,{kind:'stage',volumeId:'vol_book',stageId:stages[index].id});
        assert.equal(await page.locator('#studioStageWorkspace').count(),1);
        assert.equal(await page.locator('#studioStageWorkspace [data-center-open-plan="plan_end"]').count(),Number(exists));
      };
      await page.evaluate(()=>authorEnsureOutlineMetaReady({force:true}));
      await openTarget(page,planTarget);
      assert.match(await page.locator('#studioChapterPlanWorkspace .studio-volume-meta').innerText(),/第 3 章/);
      await check(1,true);
      await check(0,false);
      await openTarget(page,planTarget);
      await page.locator('#studioPlanStageSelect').selectOption(stages[0].id);
      await page.locator('[data-plan-save]').click();
      await savedForm(page);
      await check(0,true);
      await check(1,false);
    });
    await test('K41 新选的阶段已被另一窗删除，禁止写入旧编号，核对后可保留手填节拍',async({page,book})=>{
      const {stageId}=await stage(page,book);
      await openTarget(page,planTarget);
      await page.locator('#studioPlanStageSelect').selectOption(stageId);
      await page.locator('#studioPlanBeat').fill('听见小船靠岸的声音');
      await api(book.id,'/api/studio/outline/stages/delete',{stage_id:stageId});
      const reply=page.waitForResponse(r=>r.url().endsWith('/api/studio/outline/chapter-ext'));
      await page.locator('[data-plan-save]').click();
      assert.equal((await reply).status(),409);
      await page.waitForFunction(()=>!authorOutlineWrites&&!authorBlueprintPromise&&!independentWrite);
      assert.equal((await metaOf(book)).chapter_plan_exts.plan_end,undefined);
      await reopen(page,planTarget);
      assert.equal(await page.locator('#studioPlanBeat').inputValue(),'听见小船靠岸的声音');
      assert.equal(await page.locator('#studioPlanStageSelect').isDisabled(),true);
      assert.match(await page.locator('[data-detail-draft]').innerText(),/阶段.*重新选择/);
      await page.locator('[data-detail-resolve]').click();
      assert.equal(await page.locator('#studioPlanStageSelect').inputValue(),'');
      assert.equal(await page.locator('#studioPlanStageSelect').isDisabled(),false);
      assert.equal(await page.locator('#studioPlanBeat').inputValue(),'听见小船靠岸的声音');
      await page.locator('[data-plan-save]').click();
      await savedForm(page);
      const ext=(await metaOf(book)).chapter_plan_exts.plan_end;
      assert.equal(ext.stage_id,'');
      assert.equal(ext.conflict_beat,'听见小船靠岸的声音');
      assert.deepEqual(await detailRows(page),[]);
    });

    // 另一处已写入同一条详情时，使用真实的冲突响应检查重新打开、人工核对和确认保存。
    const stale=async(page,path,button)=>{
      const response=page.waitForResponse(r=>r.url().endsWith(path)&&['POST','PATCH'].includes(r.request().method()));
      await page.locator(button).click();
      assert.equal((await response).status(),409);
      await page.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('其他修改')||document.querySelector('#toast')?.textContent.includes('已变化'));
      assert.equal((await detailRows(page)).length,1);
    };
    const resolve=async(page,target,sel)=>{
      await openTarget(page,target);
      assert.equal(await page.locator(sel).inputValue(),'服务端已改');
      assert.ok((await page.locator('[data-detail-draft]').innerText()).includes('窗口的修改'));
      await page.locator('[data-detail-resolve]').click();
      assert.equal(await page.locator(sel).inputValue(),'窗口的修改');
    };
    await test('S01 卷纲指南真实冲突后重新打开可核对两版',async({page,book})=>{
      const path='/api/studio/outline/volume-guide';
      await openTarget(page,volTarget);
      await page.locator('#studioVolMainTarget').fill('窗口的修改');
      await api(book.id,path,{volume_id:'vol_book',main_target:'服务端已改'});
      await stale(page,path,'[data-volume-save]');
      assert.equal((await metaOf(book)).volume_guides.vol_book.main_target,'服务端已改');
      await back(page);await resolve(page,volTarget,'#studioVolMainTarget');
      await page.locator('[data-volume-save]').click();await savedForm(page);
      assert.equal((await metaOf(book)).volume_guides.vol_book.main_target,'窗口的修改');
    });
    await test('S02 章纲扩展真实冲突后重新打开可核对两版',async({page,book})=>{
      const path='/api/studio/outline/chapter-ext';
      await openTarget(page,planTarget);
      await page.locator('#studioPlanBeat').fill('窗口的修改');
      await api(book.id,path,{volume_id:'vol_book',plan_id:'plan_end',conflict_beat:'服务端已改'});
      await stale(page,path,'[data-plan-save]');
      assert.equal((await metaOf(book)).chapter_plan_exts.plan_end.conflict_beat,'服务端已改');
      await back(page);await resolve(page,planTarget,'#studioPlanBeat');
      await page.locator('[data-plan-save]').click();await savedForm(page);
      assert.equal((await metaOf(book)).chapter_plan_exts.plan_end.conflict_beat,'窗口的修改');
    });
    await test('S03 阶段真实冲突后重新打开可核对两版',async({page,book})=>{
      const path='/api/studio/outline/stages/save';
      const target=await stage(page,book);
      await openTarget(page,target);
      await page.locator('#studioStageThinking').fill('窗口的修改');
      const item=(await metaOf(book)).stages_by_volume.vol_book[0];
      await api(book.id,path,{volume_id:'vol_book',stages:[{...item,analysis_thinking:'服务端已改'}],replace_all:false});
      await stale(page,path,'[data-stage-save]');
      assert.equal((await metaOf(book)).stages_by_volume.vol_book[0].analysis_thinking,'服务端已改');
      await back(page);await resolve(page,target,'#studioStageThinking');
      await page.locator('[data-stage-save]').click();await savedForm(page);
      assert.equal((await metaOf(book)).stages_by_volume.vol_book[0].analysis_thinking,'窗口的修改');
    });
    await test('S04 设定卡真实冲突后重新打开可核对两版',async({page,book})=>{
      const target=await record(page,book);
      const path='/api/records/'+target.recordId;
      await openTarget(page,target);
      await page.locator('#studioRecordDescInput').fill('窗口的修改');
      await api(book.id,path,{description:'服务端已改'},'PATCH');
      await stale(page,path,'[data-record-save]');
      assert.equal((await read(book)).records.find(r=>r.id===target.recordId).description,'服务端已改');
      await openTarget(page,volTarget);await resolve(page,target,'#studioRecordDescInput');
      await page.locator('[data-record-save]').click();await savedForm(page);
      assert.equal((await read(book)).records.find(r=>r.id===target.recordId).description,'窗口的修改');
    });
    await test('S05 阶段删除冲突时未提交的草稿保留',async({page,book})=>{
      const path='/api/studio/outline/stages/save';
      const target=await stage(page,book);
      await openTarget(page,target);
      await page.locator('#studioStageThinking').fill('窗口的修改');
      const item=(await metaOf(book)).stages_by_volume.vol_book[0];
      await api(book.id,path,{volume_id:'vol_book',stages:[{...item,analysis_thinking:'服务端已改'}],replace_all:false});
      page.once('dialog',d=>d.accept());
      await stale(page,'/api/studio/outline/stages/delete','[data-stage-delete]');
      assert.equal((await metaOf(book)).stages_by_volume.vol_book[0].analysis_thinking,'服务端已改');
      await back(page);await resolve(page,target,'#studioStageThinking');
    });

    // 让第一步真正入库，在浏览器收到回执前断开连接。刷新后由作者主动补存第二步。
    const interruptDetailSave=async({page,book,pause,setHook},spec)=>{
      const first='第一步已写入书库',second='只暂存在本窗口的补充内容🌙';
      const gate=pause(),posts=[];
      setHook((route,path,req)=>{
        if(path===spec.path&&req.method()==='POST')posts.push(req.headers()['x-moyu-project']);
        return path==='/api/blueprint'&&req.method()==='PUT'&&gate.intercept(route);
      });
      await openTarget(page,spec.target);
      await page.locator(spec.main).fill(first);
      await page.locator(spec.extra).fill(second);
      assert.equal(await spec.readExtra(book),undefined);
      try{
        await page.locator(spec.button).click();
        assert.equal((await gate.ready()).status,200);
        assert.equal(await spec.readMain(book),first);
        await page.evaluate(()=>{
          // 同一轮事件里前一条提示可能立刻被后一条替换，逐条记录新增文字。
          window.detailSaveMessages=[];
          const observer=new MutationObserver(changes=>{
            for(const change of changes)for(const node of change.addedNodes)
              window.detailSaveMessages.push(node.textContent.trim());
          });
          for(const el of document.querySelectorAll('#toast,#studioVolumeSaveState'))
            observer.observe(el,{childList:true,subtree:true});
          backendOnline=false;
        });
      }finally{gate.release()}
      await page.waitForFunction(()=>!authorBlueprintPromise&&!independentWrite&&
        document.querySelector('[data-detail-discard]')?.disabled===false);
      const messages=await page.evaluate(()=>window.detailSaveMessages.join('\n'));
      assert.doesNotMatch(messages,/规划已经保存|章纲与分场已保存|卷纲.*与写作指南已保存/);
      assert.match(messages,/未保存|未完成|失败|已保留|离线|断开|重试/);
      assert.deepEqual(posts,[]);
      assert.equal(await spec.readExtra(book),undefined);
      assert.equal((await detailRows(page)).length,1);
      await refreshPosition(page);
      await openTarget(page,spec.target);
      assert.equal(await page.locator(spec.main).inputValue(),first);
      assert.equal(await page.locator(spec.extra).inputValue(),second);
      assert.deepEqual(posts,[]);
      assert.equal(await spec.readExtra(book),undefined);
      await page.locator(spec.button).click();
      await savedForm(page);
      assert.deepEqual(posts,[book.id]);
      assert.equal(await spec.readMain(book),first);
      assert.equal(await spec.readExtra(book),second);
      assert.equal((await detailRows(page)).length,0);
    };
    await test('S06 卷纲已提交时断线，指南不误报成功，刷新后可补存',args=>interruptDetailSave(args,{
      target:volTarget,button:'[data-volume-save]',path:'/api/studio/outline/volume-guide',
      main:'#studioVolumeSummaryInput',extra:'#studioVolMainTarget',
      readMain:async book=>(await bpOf(book)).blueprint.volumes[0].summary,
      readExtra:async book=>(await metaOf(book)).volume_guides.vol_book?.main_target,
    }));
    await test('S07 章纲已提交时断线，扩展不误报成功，刷新后可补存',args=>interruptDetailSave(args,{
      target:planTarget,button:'[data-plan-save]',path:'/api/studio/outline/chapter-ext',
      main:'#studioPlanGoal',extra:'#studioPlanBeat',
      readMain:async book=>(await planOf(book)).goal,
      readExtra:async book=>(await metaOf(book)).chapter_plan_exts.plan_end?.conflict_beat,
    }));
  } finally {
    try {
      if(browser)await browser.close();
    } finally {
      try {
        if(app?.pid&&app.exitCode===null&&app.signalCode===null){
          const stopped=once(app,'exit');
          app.kill();
          const timer=setTimeout(()=>app.kill('SIGKILL'),5000);
          try{await stopped}finally{clearTimeout(timer)}
        }
      } finally {
        fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
      }
    }
  }
}

run().catch(err=>{
  console.error(err.stack);
  results.push({name:'详情编辑测试环境',passed:false,error:err.message});
}).finally(()=>{
  const passed=results.length===48&&results.every(item=>item.passed);
  console.log(JSON.stringify({passed,cases:results}));
  if(!passed)process.exitCode=1;
});
