'use strict';
// 本机合成作品。仅控制页面请求时序、模拟设置服务失败。助手只允许走本机离线处理。
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {spawn}=require('node:child_process'), {once}=require('node:events');
const {createInterface}=require('node:readline');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const {chromium}=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright');
const gates=()=>{let release;const wait=new Promise(done=>release=done);return {release,wait}};
const prefs='/api/studio/partner/prefs',stream='/api/studio/partner/stream-turn';
const toPath=req=>new URL(req.url()).pathname;
const projectHeader=req=>req.headers()['x-moyu-project'];
const isPost=(req,route)=>toPath(req)===route&&req.method()==='POST';
const verify=async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'moyu-workspace-scope-'));
 const env={HOME:tmp,TMPDIR:tmp,PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1',
  MOYU_DB:path.join(tmp,'test.sqlite3'),MOYU_CREDENTIALS_DIR:path.join(tmp,'creds'),
  MOYU_BACKUP_DIR:path.join(tmp,'backups'),MOYU_HOST:'127.0.0.1'};
 const app=spawn(process.env.MOYU_TEST_PYTHON||'python3',['-B','-u','-c',`
from backend import server as service, moyu_studio_ext
moyu_studio_ext.install(service)
service.init_db()
httpd=service.ThreadingHTTPServer(("127.0.0.1",0),service.Handler)
service.PORT=httpd.server_address[1]
print(service.PORT,flush=True)
httpd.serve_forever()
`],{cwd:root,env,stdio:['ignore','pipe','pipe']});
 let errors='',browser;
 app.stderr.on('data',buf=>{errors=(errors+buf).slice(-1000)});
 try{
  const [port]=await Promise.race([once(createInterface({input:app.stdout}),'line'),once(app,'exit').then(()=>{throw Error(errors)})]);
  const base='http://127.0.0.1:'+Number(port);
  const api=async(pid,route,payload,method=payload?'POST':'GET')=>{
   const h={'Content-Type':'application/json',...(pid?{'X-Moyu-Project':pid}:{})};
   const res=await fetch(base+route,{method,headers:h,body:JSON.stringify(payload)});
   if(!res.ok)throw Error(route+' '+res.status+' '+await res.text());
   return res.json();
  };
  const create=async(title)=> (await api(null,'/api/projects',{title,genre:'合成测试'})).project.id;
  const A=await create('甲书'),B=await create('乙书');
  const actor=async(pid,name,description)=>(await api(pid,'/api/records',{type:'人物',name,description})).id;
  const from=await actor(A,'甲甲','甲角色原设定'),to=await actor(A,'甲乙','甲配角原设定');
  const note='仅甲书有的银杏树之约';
  await api(A,'/api/story/relationships',{from_entity_id:from,to_entity_id:to,relation_type:'相约',note});
  const s=await api(B,'/api/state');
  Object.assign(s.chapters[0],{title:'第一章 初见',body:'渡口初见，春风拂面。'});
  const c1=s.chapters[0].id,c2='chapter_B_2';
  s.chapters.push({id:c2,title:'第二章 重逢',body:'故人重逢，雪落无声。',status:'草稿'});
  await api(B,'/api/state',s,'PUT');
  const desc='乙书旧设定',newDesc='乙书人物未保存的新设定';
  const bCard=await actor(B,'乙书角色',desc);
  await api(A,prefs,{execution_mode:'agent'});await api(B,prefs,{execution_mode:'consult'});
  const pageErrors=[];
  browser=await chromium.launch({headless:true,env});
  const newPage=async intervene=>{
   const page=await browser.newPage({viewport:{width:1540,height:990},locale:'zh-CN'});
   page.setDefaultTimeout(15000);
   // 等页面确实消费受控响应再断言，避免用固定延迟猜测绘制时序。
   await page.addInitScript(()=>{
    const parse=Response.prototype.json;
    globalThis.consumed=[];
    Response.prototype.json=async function(...args){
     const result=await parse.apply(this,args);
     const tag=this.headers.get('X-Test-Held');
     if(tag)globalThis.consumed.push(tag);
     return result;
    };
   });
   page.on('pageerror',e=>pageErrors.push(e.message));
   await page.route('**/*',async route=>{
    const req=route.request();
    if(new URL(req.url()).origin!==base)return route.abort();
    if(isPost(req,stream))return route.continue({postData:JSON.stringify({...req.postDataJSON(),force_offline:true})});
    if(intervene&&await intervene(req,route))return;
    return route.continue();
   });
   await page.goto(base);
   await page.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline);
   return page;
  };
  const open=async(p,pid)=>{
   await p.locator('[data-project-open="'+pid+'"]').click();
   await p.waitForFunction(id=>requestedProject===id&&backendOnline&&view==='editor'&&!!document.querySelector('#chapterBody'),pid);
  };
  const toStory=async p=>{
   await p.locator('#topModulesBtn').click();
   await p.locator('#topModulesMenu [data-top-view="story"]').click();
   await p.waitForFunction(()=>view==='story');
  };
  const waitMode=(p,mode)=>p.locator('[data-partner-exec-mode="'+mode+'"][aria-pressed="true"]:enabled').waitFor();
  const getMode=p=>p.locator('[data-partner-exec-mode][aria-pressed=true]').getAttribute('data-partner-exec-mode');
  const chooseConsult=async p=>{
   const [r]=await Promise.all([p.waitForResponse(res=>isPost(res.request(),prefs)),p.locator('[data-partner-exec-mode="consult"]').click()]);
   assert.equal((await r.json()).prefs.execution_mode,'consult');
   await waitMode(p,'consult');
  };
  const chatResult=async responsePromise=>{
   const res=await responsePromise, request=res.request(),outbound=request.postDataJSON();
   const chunks=(await res.text()).split(/\r?\n\r?\n/).filter(Boolean);
   const evt=tag=>JSON.parse(chunks.find(line=>line.startsWith('event: '+tag+'\n')).split('data: ')[1]);
   const meta=evt('meta'),done=evt('done');
   assert.equal(done.source,'offline');assert.equal(projectHeader(request),B);
   return {content:outbound.content,chapter:outbound.chapter_id===c1?'第一章':outbound.chapter_id===c2?'第二章':'其他',
    focus:outbound.focus.label,mode:outbound.execution_mode,serverFocus:meta.focus_label,serverMode:meta.execution_mode,source:done.source};
  };
  const hold=(label)=>{
   const gate=gates(),loaded=gates();
   return {
    async ready(){
     const timeout=AbortSignal.timeout(15000);
     await Promise.race([loaded.wait,once(timeout,'abort').then(()=>{throw new Error('等待测试响应超时 '+label)})]);
    },
    async respond(route,failed=false){
     const response=failed?null:await route.fetch();
     loaded.release();
     await gate.wait;
     const headers={...(response?.headers()||{}),'X-Test-Held':encodeURIComponent(label)};
     await route.fulfill(failed?{status:503,json:{error:'模拟设置服务不可用'},headers}:{response,headers});
     return true;
    },
    async release(page){
     gate.release();
     await page.waitForFunction(tag=>globalThis.consumed.includes(tag),encodeURIComponent(label));
    }
   };
  };
  const card=async page=>{
   await page.locator('#workbenchCharactersTab').click();
   await page.locator('#workbenchCharacters [data-record="'+bCard+'"]').click();
   return page.locator('#studioRecordDescInput');
  };
  const submit=async(page,text)=>{
   if(text)await page.locator('#agentChatInput').fill(text);
   const pending=page.waitForResponse(res=>isPost(res.request(),stream));
   await page.locator('#agentChatSend').click();
   return chatResult(pending);
  };

  // 甲书的结构查询或本书的知识范围查询在离开原页面后才完成。
  for(const phase of ['跨作品人物关系','同作品知识范围']){
   const cross=phase==='跨作品人物关系',delayed=hold(phase),owner=cross?A:B;
   const isTarget=req=>projectHeader(req)===owner&&(cross?toPath(req)==='/api/story-map':
    toPath(req)==='/api/context'&&!new URL(req.url()).searchParams.has('task'));
   let armed=false,seen=false,bReads=0;
   const page=await newPage(async(req,r)=>{
    if(toPath(req)==='/api/story-map'&&projectHeader(req)===B)bReads++;
    if(armed&&!seen&&isTarget(req)){seen=true;return delayed.respond(r)}
    return false;
   });
   await open(page,owner);
   armed=true;
   const pending=page.waitForRequest(isTarget);
   await toStory(page);await pending;
   if(cross){await page.locator('#topBackHubBtn').click();await open(page,B)}
   else await page.locator('#topWriteBtn').click();
   const field=await card(page),value=newDesc+phase;
   await field.fill(value);
   await delayed.release(page);
   assert.equal(await field.inputValue(),value);
   assert.ok(await field.evaluate(el=>document.activeElement===el));
   const readCard=async()=>(await api(B,'/api/state')).records.find(r=>r.id===bCard).description;
   assert.notEqual(await readCard(),value);
   await page.locator('#studioRecordSaveBtn').click();
   await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('已保存设定'));
   assert.equal(await readCard(),value);
   const prior=bReads;
   await toStory(page);
   await page.waitForFunction(()=>storyLoaded&&storyLoadedChapter===activeChapter);
   assert.ok(bReads>prior);
   assert.ok(!(await page.locator('#main').innerText()).includes(note));
   assert.equal((await api(B,'/api/story-map')).relationships.length,0);
   console.log(phase,'输入与焦点保留，保存后书库回读一致，乙书关系来自乙书。');
   await page.close();
  }

  // 首次读取和手动刷新的返回顺序颠倒，旧结果不得盖掉更新后的关系。
  {
   const delayed=hold('旧关系');let used=false;
   const page=await newPage(async(req,r)=>{
    if(!used&&toPath(req)==='/api/story-map'&&projectHeader(req)===A){
     used=true;return delayed.respond(r);
    }
    return false;
   });
   await open(page,A);await toStory(page);await delayed.ready();
   const extra='刷新前新增的关系';
   await api(A,'/api/story/relationships',{from_entity_id:to,to_entity_id:from,relation_type:'回赠',note:extra});
   await page.locator('#main [data-action="refreshStory"]').click();
   await page.getByText(extra,{exact:false}).first().waitFor();
   await delayed.release(page);
   assert.ok((await page.locator('#main').innerText()).includes(extra));
   console.log('同页连续刷新，迟到的旧关系未覆盖新记录。');
   await page.close();
  }

  // 甲书的「执行」切换到「改」失败，乙书「问」已保存。旧错误不能提权。
  {
   const delayed=hold('甲书模式');
   const page=await newPage(async(req,r)=>isPost(req,prefs)&&projectHeader(req)===A?delayed.respond(r,true):false);
   await open(page,A);await waitMode(page,'agent');
   const pending=page.waitForRequest(req=>isPost(req,prefs)&&projectHeader(req)===A);
   await page.locator('[data-partner-exec-mode="propose"]').click();await pending;
   await page.locator('#topBackHubBtn').click();await open(page,B);await waitMode(page,'consult');
   await chooseConsult(page);
   await delayed.release(page);
   assert.equal(await getMode(page),'consult');
   assert.equal((await api(B,prefs)).prefs.execution_mode,'consult');
   const chat=await submit(page,'请核对当前章节。');
   assert.equal(chat.mode,'consult');assert.equal(chat.serverMode,'consult');
   console.log('跨作品设置失败，乙书保持只读。',JSON.stringify(chat));
   await page.close();
  }

  // 新作品偏好读取失败时先阻塞发送，再回到可见的只读咨询。键盘也不能绕过。
  {
   const delayed=hold('乙书读取失败');let count=0,armed=false;
   const page=await newPage(async(req,r)=>armed&&toPath(req)===prefs&&req.method()==='GET'&&projectHeader(req)===B?delayed.respond(r,true):false);
   page.on('request',req=>{if(isPost(req,stream)||toPath(req).endsWith('/messages')&&req.method()==='POST')count++});
   await open(page,A);await waitMode(page,'agent');
   armed=true;
   const pending=page.waitForRequest(req=>toPath(req)===prefs&&projectHeader(req)===B);
   await page.locator('#topBackHubBtn').click();await open(page,B);await pending;
   assert.equal(await getMode(page),'consult');
   const draft='助手读取设置未完成。';
   await page.locator('#agentChatInput').fill(draft);
   assert.ok(await page.locator('#agentChatSend').isDisabled());
   await page.locator('#agentChatInput').press('Control+Enter');
   assert.match(await page.locator('#agentChatNotice').textContent(),/未发送/);
   assert.equal(count,0);
   await delayed.release(page);await waitMode(page,'consult');
   assert.equal(await page.locator('#agentChatInput').inputValue(),draft);
   assert.match(await page.locator('#toast').textContent(),/只读咨询/);
   const chat=await submit(page);
   assert.equal(chat.mode,'consult');assert.equal(chat.serverMode,'consult');assert.equal(count,1);
   console.log('慢查询期间按键未发送，设置读取失败后只读发送。',JSON.stringify(chat));
   await page.close();
  }
  {
   const delayed=hold('降级失败');
   const page=await newPage(async(req,r)=>isPost(req,prefs)&&projectHeader(req)===A&&req.postDataJSON().execution_mode?delayed.respond(r,true):false);
   await open(page,A);await waitMode(page,'agent');
   const pending=page.waitForRequest(req=>isPost(req,prefs)&&projectHeader(req)===A);
   await page.locator('[data-partner-exec-mode="consult"]').click();await pending;
   await delayed.release(page);await waitMode(page,'consult');
   assert.equal((await api(A,prefs)).prefs.execution_mode,'agent');
   await page.locator('#agentChatThinkingToggle').click();
   await waitMode(page,'consult');
   await page.evaluate(()=>MoyuAgentChat.refresh());
   assert.equal(await getMode(page),'consult');
   console.log('退出执行模式保存失败，本次保持只读，其他设置成功或后台重读均不重开执行。');
   await page.close();
  }

  // 模拟前端分支身份，不向虚拟分支写入。离开再回来时作品和分支编号相同。
  {
   const delayed=hold('往返分支旧偏好'),synthetic='workspace-scope-test-branch';
   let used=false,unexpectedWrites=0,branchReads=0;
   const page=await newPage(async(req,r)=>{
    if(req.headers()['x-moyu-branch']===synthetic){
     if(req.method()!=='GET'){++unexpectedWrites;await r.abort();return true}
     if(toPath(req)===prefs){
      ++branchReads;
      await r.fulfill({json:{prefs:{execution_mode:'consult'},models:[]}});return true;
     }
     if(toPath(req)==='/api/agent-chat/sessions'){await r.fulfill({json:{sessions:[]}});return true}
    }
    if(!used&&toPath(req)===prefs&&projectHeader(req)===A&&req.method()==='GET'){
     used=true;return delayed.respond(r);
    }
    return false;
   });
   await open(page,A);await delayed.ready();
   const original=await page.evaluate(()=>state.branch_id);
   const changeBranch=bid=>page.evaluate(branch=>{
    state.branch_id=branch;state.project.branch_id=branch;
    confirmedState=MoyuSync.copy(state);render();
   },bid);
   await changeBranch(synthetic);await waitMode(page,'consult');
   assert.ok(branchReads>0);
   await api(A,prefs,{execution_mode:'consult'});
   await changeBranch(original);await waitMode(page,'consult');
   await delayed.release(page);
   assert.equal(await getMode(page),'consult');assert.equal(unexpectedWrites,0);
   console.log('合成分支往返，同作品同分支的旧执行模式未覆盖新设置，虚拟分支写入为零。');
   await page.close();
  }

  for(const transition of ['换章','换章后返回','切换到角色卡']){
   const delayed=hold(transition);let count=0;
   const page=await newPage(async(req,r)=>toPath(req)==='/api/state'&&req.method()==='PUT'&&projectHeader(req)===B?delayed.respond(r):false);
   page.on('request',req=>{if(isPost(req,stream)||toPath(req).endsWith('/messages')&&req.method()==='POST')count++});
   await open(page,B);await waitMode(page,'consult');await chooseConsult(page);
   const pending=page.waitForRequest(req=>toPath(req)==='/api/state'&&req.method()==='PUT'&&projectHeader(req)===B);
   await page.locator('#chapterBody').fill('渡口初见，春风拂面。第一章新增的句子。'+transition);
   await pending;
   const draft='请点评当前章的最后一句。'+transition;
   await page.locator('#agentChatInput').fill(draft);
   await page.locator('#agentChatSend').click();
   assert.ok(await page.evaluate(()=>syncInFlight&&MoyuAgentChat.isBusy()));
   if(transition==='切换到角色卡')await card(page);
   else{
    await page.locator('#workbenchChaptersTab').click();
    await page.locator('#workbenchChapters [data-chapter="'+c2+'"]').click();
    if(transition==='换章后返回')await page.locator('#workbenchChapters [data-chapter="'+c1+'"]').click();
   }
   await delayed.release(page);
   await page.waitForFunction(()=>!MoyuAgentChat.isBusy()&&document.querySelector('#agentChatNotice').textContent.includes('未发送'));
   assert.equal(count,0);
   assert.equal(await page.locator('#agentChatInput').inputValue(),draft);
   if(transition==='换章'){
    const chat=await submit(page);
    assert.equal(chat.chapter,'第二章');assert.match(chat.serverFocus,/重逢/);assert.equal(count,1);
   }
   console.log(transition,'等待保存时没有误发，保留问题及提示。'+(count?'重新点击仅发往第二章一次。':''));
   await page.close();
  }
  console.log('未捕获的页面异常',JSON.stringify(pageErrors));assert.deepEqual(pageErrors,[]);
  const cases=['跨作品人物关系','同作品知识范围','同页连续刷新','跨作品设置失败后只读',
    '慢查询不误发','退出执行模式保存失败','分支往返不覆盖新设置',
    '保存中换章','保存中换章后返回','保存中切换到角色卡'];
  console.log(JSON.stringify({passed:true,cases:cases.map(name=>({name,passed:true}))}));
 }finally{
  if(browser)await browser.close();
  if(app.exitCode===null){const stopped=once(app,'exit');app.kill();await stopped}
  fs.rmSync(tmp,{force:true,recursive:true});
 }
};
verify().catch(err=>{console.error(err);process.exitCode=1});
