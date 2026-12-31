'use strict';
// 真页面与本机服务，临时书库。只用指定的两次合成工具响应，禁止外部请求。
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{createInterface}=require('node:readline');
const {chromium}=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'moyu-partner-undo-'));
const env={PATH:process.env.PATH,HOME:temp,TMPDIR:temp,MOYU_DB:path.join(temp,'test.db'),
 MOYU_CREDENTIALS_DIR:path.join(temp,'credentials'),MOYU_BACKUP_DIR:path.join(temp,'backups'),
 LANGSMITH_TRACING:'false',PYTHONDONTWRITEBYTECODE:'1'};
const app=spawn(process.env.MOYU_TEST_PYTHON||'python3',['-B','-u','-c',`
from backend import server, moyu_studio_ext as ext, moyu_studio_partner as p, moyu_provider
ext.install(server)
server.init_db()
with ext._db_session(server) as db:
    server.ensure_seed(db)
    a=server.chapter_rows(db)[0]["id"]
    server.update_chapter(db,a,{"title":"渡口","body":"甲原稿。"})
    b=server.create_chapter(db,{"title":"山路","body":"乙原稿。"})
def local_reply(config, messages, **kw):
    if messages[-1]["role"]=="tool":
        if any("单章长回复写入。" in str(m.get("content")) for m in messages):
            return {"text":"已生成提案。试读前请对照新稿。" * 220}
        return {"text":"已生成提案。"}
    if "甲章逐条" in messages[-1]["content"]:
        return {"tool_calls":[
            {"id":"0","name":"edit_chapter_prose","arguments":{"chapter_id":a,"edits":[
                {"old_text":"甲","new_text":"青","reason":"接受第一项"},
                {"old_text":"稿","new_text":"文","reason":"拒绝第二项"}]}},
            {"id":"1","name":"manage_chapter","arguments":{"action":"append_prose","chapter_id":b,"body":"新段落。"}}]}
    ids=[a,b] if "整批" in messages[-1]["content"] else [a]
    return {"tool_calls":[{"id":str(i),"name":"manage_chapter","arguments":{
        "action":"append_prose","chapter_id":cid,"body":"新段落。"}} for i,cid in enumerate(ids)]}
p._resolve_partner_runtime_config=lambda *args,**kw: ({"base_url":"http://127.0.0.1:9/v1","model":"fixture"}, "fixture")
ext._is_synthetic_test_config=lambda *args,**kw: False
moyu_provider.call_chat_completion=local_reply
http=server.ThreadingHTTPServer(("127.0.0.1",0),server.Handler)
server.PORT=http.server_port
print(server.PORT,flush=True)
http.serve_forever()
`],{cwd:path.resolve(__dirname,'..'),env});
let stderr='',browser;
app.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-1600)});
(async()=>{
 const [port]=await Promise.race([once(createInterface({input:app.stdout}),'line'),once(app,'exit').then(()=>{throw Error(stderr)})]);
 const base='http://127.0.0.1:'+Number(port);
 const bodies=async()=>{
  const state=await (await fetch(base+'/api/state')).json();
  return ['渡口','山路'].map(title=>state.chapters.find(ch=>ch.title===title).body);
 };
 const initial=['甲原稿。','乙原稿。'];
 const appended=initial.map(value=>value+'\n\n新段落。');
 assert.deepEqual(await bodies(),initial);
 browser=await chromium.launch({headless:true,env,executablePath:process.env.MOYU_CHROME_PATH||undefined});
 const page=await browser.newPage({viewport:{width:1490,height:960},locale:'zh-CN'});
 page.setDefaultTimeout(9000);
 const errors=[],rollbacks=[],cases=[];
 page.on('pageerror',err=>errors.push(err.message));
 page.on('request',req=>{
  if(req.method()==='POST'&&req.url().endsWith('/rollback'))rollbacks.push(new URL(req.url()).pathname);
 });
 // 只暂停真实书库已读完的一次提案列表，按需要控制它回到页面的时刻。
 const isList=req=>req.method()==='GET'&&new URL(req.url()).pathname==='/api/studio/partner/proposals';
 let nextList=null,afterApply=false;
 await page.route('**/*',route=>{
  const req=route.request();
  if(new URL(req.url()).origin!==base)return route.abort();
  if(req.method()==='POST'&&req.url().endsWith('/proposals/batch-apply'))afterApply=true;
  if(nextList&&afterApply&&isList(req)){
   const pause=nextList;nextList=null;
   return pause(route);
  }
  return route.continue();
 });
 const holdList=()=>{
  const ready=Promise.withResolvers(),release=Promise.withResolvers();
  nextList=async route=>{
   let response;
   try{response=await route.fetch()}catch(err){ready.reject(err);return route.abort()}
   ready.resolve({request:route.request(),response});
   await release.promise;
   await route.fulfill({response});
  };
  return {
   read:async()=>{
    const {response}=await Promise.race([ready.promise,once(AbortSignal.timeout(9000),'abort')
     .then(()=>{throw Error('未收到待核对的提案列表')})]);
    assert.equal(response.status(),200);
    return response.json();
   },
   resume:async()=>{
    const {request}=await ready.promise;
    const received=page.waitForResponse(r=>r.request()===request);
    release.resolve();
    await (await received).finished();
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
   }
  };
 };
 const act=async(selector,suffix)=>{
  const [response]=await Promise.all([
   page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(suffix)),
   page.locator(selector).click()
  ]);
  assert.equal(response.status(),200,await response.text());
  return response;
 };
 const send=async text=>{
  await page.locator('#agentChatInput').fill(text);
  await act('#agentChatSend','/partner/stream-turn');
  await page.waitForFunction(()=>!globalThis.MoyuAgentChat.isBusy());
 };
 await page.goto(base);
 await page.locator('[data-project-open="default-project"]').click();
 await page.waitForFunction(()=>backendOnline&&view==='editor'&&!!document.querySelector('#chapterBody'));
 await act('[data-partner-exec-mode="propose"]','/partner/prefs');
 await send('处理单章。');
 await act('[data-partner-prop-apply]','/apply');
 assert.deepEqual(await bodies(),[appended[0],initial[1]]);
 await act('[data-partner-prop-rollback]','/rollback');
 assert.match(rollbacks[0],/\/proposals\/[^/]+\/rollback$/);
 assert.deepEqual(await bodies(),initial);
 cases.push('单项确认和撤销只改目标章');
 await send('整批处理两章。');
 const fullList=holdList();
 const batch=await (await act('[data-partner-batch-apply]','/proposals/batch-apply')).json();
 assert.equal(batch.applied_count,2);
 assert.deepEqual(await bodies(),appended);
 const selector='[data-partner-tx-rollback="'+batch.tx_id+'"]';
 await page.locator(selector+':enabled').waitFor();
 assert.equal(await page.locator('[data-partner-prop-rollback]').count(),0);
 assert.equal(await page.locator(selector).innerText(),'撤销整批');
 cases.push('整批共用一个撤销入口');
 const dialogs=[];
 page.once('dialog',async d=>{dialogs.push(d.message());await d.dismiss()});
 const held=page.locator(selector);
 const fromList=data=>data.transactions.find(tx=>tx.id===batch.tx_id);
 const complete=fromList(await fullList.read());
 assert.equal(complete.status,'committed');
 assert.deepEqual(complete.ops.map(op=>op.title),batch.proposals.map(p=>p.title));
 await held.hover();
 const opened=page.waitForEvent('dialog');
 await page.mouse.down();
 try{await fullList.resume()}finally{await page.mouse.up()}
 await opened;
 assert.equal(dialogs.length,1);
 assert.match(dialogs[0],/2 项改动/);
 assert.match(dialogs[0],/渡口/);assert.match(dialogs[0],/山路/);
 assert.deepEqual(await bodies(),appended);
 assert.equal(rollbacks.length,1);
 cases.push('取消整批撤销保留两章且未发送撤销请求');
 const oldList=holdList();
 await page.evaluate(()=>globalThis.MoyuAgentChat.refresh());
 assert.equal(fromList(await oldList.read()).status,'committed');
 const updated=page.waitForResponse(r=>isList(r.request()));
 page.once('dialog',async d=>{dialogs.push(d.message());await d.accept()});
 const rb=await act(selector,'/tx/'+batch.tx_id+'/rollback');
 assert.equal(dialogs[1],dialogs[0]);
 assert.equal(rb.request().postDataJSON().expected_op_count,2);
 assert.equal((await rb.json()).rolled_back_ops,2);
 assert.equal(fromList(await (await updated).json()).status,'rolled_back');
 await page.locator(selector).waitFor({state:'detached'});
 await oldList.resume();
 assert.equal(await page.locator(selector).count(),0);
 assert.match(await page.locator('[data-partner-tx="'+batch.tx_id+'"]').innerText(),/已撤销/);
 assert.deepEqual(await bodies(),initial);
 assert.equal(rollbacks.length,2);
 await page.waitForFunction(()=>!globalThis.MoyuAgentChat.isBusy());

 // 每次由提案的真实采纳、撤销触发刷新。核对再次读取的卷纲、面板和正文。
 const reopen=async()=>{
  // 旧页仍可能有提案请求。只等这次刷新后才发出、并已完整结束的列表。
  const lists=new Set();
  let navigated=false;
  const onNavigation=frame=>{if(frame===page.mainFrame())navigated=true};
  const onRequest=req=>{if(navigated&&isList(req))lists.add(req)};
  page.on('framenavigated',onNavigation);
  page.on('request',onRequest);
  try{
   const [completed]=await Promise.all([
    page.waitForEvent('requestfinished',req=>lists.has(req)),
    page.reload()
   ]);
   const listing=await completed.response();
   assert.equal(listing.status(),200);
  }finally{
   page.off('request',onRequest);
   page.off('framenavigated',onNavigation);
  }

  await page.waitForFunction(()=>backendOnline&&view==='editor'&&!!document.querySelector('#chapterBody')&&
   !document.querySelector('#agentChatInput')?.disabled&&document.querySelector('#agentChatSaveState')?.textContent);
  await page.locator('[data-chat-new]').click();
  await act('[data-partner-exec-mode="propose"]','/partner/prefs');
  await page.locator('[data-partner-exec-mode="propose"][aria-pressed="true"]:enabled').waitFor();
 };
 const setVolumes=async volumes=>{
  const bp=await (await fetch(base+'/api/blueprint')).json();
  const result=await fetch(base+'/api/blueprint',{method:'PUT',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({expected_version:bp.version,blueprint:{...bp.blueprint,volumes}})});
  assert.equal(result.status,200);
 };
 const openGroup=async(id,outline=false)=>{
  await page.locator('[data-library-tab="'+(outline?'outline':'chapters')+'"]').click();
  const host=outline?'#workbenchOutline':'#workbenchChapters';
  await page.locator(host+' [data-volume-open="'+id+'"] '+(outline?'.studio-tree-branch-title':'h3')).click();
  await page.locator('#studioVolumeWorkspace').waitFor();
  assert.equal(await page.evaluate(()=>MoyuStudioCenter.getTarget()?.id),id);
 };
 const checkFocus=async(action,expected)=>{
  const [hub]=await Promise.all([
   page.waitForResponse(r=>new URL(r.url()).pathname==='/api/studio/projects/hub'),
   act('[data-partner-prop-'+action+']:enabled','/'+action)
  ]);
  assert.equal(hub.status(),200);await hub.finished();
  assert.deepEqual(await bodies(),action==='apply'?[appended[0],initial[1]]:initial);
  const target=await page.evaluate(()=>MoyuStudioCenter.getTarget());
  if(expected){
   assert.deepEqual(target,{kind:'volume',id:expected});
   assert.ok(await page.locator('#studioVolumeWorkspace').isVisible());
   assert.equal(await page.locator('[data-volume-open="'+expected+'"].is-volume-active:visible').count(),1);
  }else{
   assert.equal(target,null);
   assert.ok(await page.locator('#chapterBody').isVisible());
   assert.equal(await page.locator('#studioVolumeWorkspace').count(),0);
  }
 };
 const volume={id:'vol_keep',title:'第一卷',summary:'保留卷纲',chapters:[]};
 await setVolumes([volume]);
 await reopen();
 await send('核对独立卷纲。');
 await openGroup(volume.id,true);
 await checkFocus('apply',volume.id);
 assert.equal(await page.locator('#studioVolumeSummaryInput').inputValue(),volume.summary);
 cases.push('采纳正文提案后，仍停留在尚未建章的卷纲');
 await setVolumes([]);
 await checkFocus('rollback',null);
 cases.push('另一处移除当前卷后，撤销提案安全回到正文');

 // 旧稿可能只带卷名。只改本页读回的章节归属，提案、正文与撤销走本机服务。
 let grouping='mixed';
 await page.route(base+'/api/state*',async route=>{
  if(route.request().method()!=='GET')return route.fallback();
  const response=await route.fetch(),data=await response.json();
  for(const ch of data.chapters){
   ch.volume_id='';
   ch.volume_title=grouping==='all'||(grouping==='mixed'&&ch.title==='渡口')?'旧卷':'';
  }
  await route.fulfill({response,json:data});
 });
 await reopen();
 await send('核对分组。');
 await openGroup('__ungrouped__');
 await checkFocus('apply','__ungrouped__');
 const members=page.locator('#studioVolumeWorkspace [data-volume-jump-chapter]');
 assert.equal(await members.count(),1);
 assert.match(await members.first().innerText(),/山路/);
 cases.push('未归卷整理页在提案生效后保留，只显示未归卷的章节');
 await openGroup('title:旧卷');
 await checkFocus('rollback','title:旧卷');
 assert.equal(await members.count(),1);
 assert.match(await members.first().innerText(),/渡口/);
 cases.push('按卷名分组的旧稿在撤销后仍定位原卷，不混入其他章节');
 await send('再次核对分组。');
 await openGroup('title:旧卷');
 grouping='none';
 await checkFocus('apply',null);
 await openGroup('__ungrouped__');
 grouping='all';
 await checkFocus('rollback',null);
 cases.push('原卷名或未归卷分组已经消失时回到正文');


 // 采纳后的作品和目录各有一次回读。分别扣住已成功的读取，验证作者新输入的内容不会消失。
 await page.unroute(base+'/api/state*');
 const {openView}=require('./_studio_ui_helper.cjs'),dfCases=[];
 for(const [path,label]of [['/api/state','作品'],['/api/studio/outline/meta','目录']]){
  for(const settings of [false,true]){
   await reopen();
   await send('单章采纳后核对'+label+'回读。');
   await page.waitForFunction(()=>!authorEditorBlueprintRequest&&!authorOutlineMetaPromise);
   const held=Promise.withResolvers(),release=Promise.withResolvers();
   const intercept=async route=>{
    const response=await route.fetch();
    held.resolve(response.status());
    await release.promise;
    await route.fulfill({response});
   };
   const read=url=>url.origin===base&&url.pathname===path;
   await page.route(read,intercept,{times:1});
   const field=page.locator(settings?'#modelStyleInstructions':'#workbenchFilter');
   const value=settings?'先写风声再落笔。':'渡口';
   let original;
   try{
    await act('[data-partner-prop-apply]','/apply');
    await Promise.race([held.promise,once(AbortSignal.timeout(9000),'abort')
     .then(()=>{throw Error('没有收到采纳后的'+label+'回读')})]).then(status=>assert.equal(status,200));
    if(settings){
     await openView(page,'settings');
     await page.locator('#studioRoleRoutingSave').waitFor();
    }
    await field.fill(value);
    original=await field.elementHandle();
    await field.evaluate(el=>el.setSelectionRange(0,2));
   }finally{release.resolve()}
   await page.locator('[data-partner-prop-rollback]:enabled').first().waitFor({state:'attached'});
   assert.equal(await original.evaluate(el=>el===document.activeElement),true);
   assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),[value,0,2]);
   assert.deepEqual(await bodies(),[appended[0],initial[1]]);
   if(settings){await field.clear();await openView(page,'editor')}
   else{
    assert.equal(await page.locator('#workbenchChapters [data-chapter]:visible').count(),1);
    await field.clear();
   }
   await checkFocus('rollback',null);
   dfCases.push('采纳后'+label+'回读迟到，仍保留'+(settings?'新页面设置输入和光标':'本页筛选框、选区和筛选结果'));
  }
 }


 // 真实提案先显示，放慢随后读取的会话。对话回读期间始终按住本轮原按钮。
 const singleCases=[];
 for(const mode of ['mouse','keyboard','failed','stale','later']){
  const keys=mode==='keyboard',later=mode==='later';
  await reopen();
  // 再次读回前模拟连接可用。下一次真实回读仍为未连接，提示不能在按住按钮时把它推走。
  const banner=page.locator('#agentChat .agent-chat-connection');
  if(mode==='mouse'){
   const list=base+'/api/agent-chat/sessions';
   await page.route(list,async route=>{
    const response=await route.fetch(),data=await response.json();
    await route.fulfill({response,json:{...data,settings:{...data.settings,configured:true}}});
   },{times:1});
   const [updated]=await Promise.all([page.waitForResponse(list),page.evaluate(()=>globalThis.MoyuAgentChat.refresh())]);
   assert.equal((await updated.json()).settings.configured,true);
   await banner.waitFor({state:'hidden'});
  }
  // 模拟流中缺少提案，等真实列表返回后补入。作者未滚动，长回复仍应从开头阅读。
  if(later)await page.route(base+'/api/studio/partner/stream-turn',async route=>{
   const response=await route.fetch();
   const text=(await response.text()).replace(/\r\n/g,'\n');
   const slices=text.split('\n\n').filter(block=>!block.startsWith('event: proposal\n'));
   const body=slices.map(block=>{
    if(!block.startsWith('event: done\n'))return block;
    const data=JSON.parse(block.split('\ndata: ')[1]);
    return 'event: done\ndata: '+JSON.stringify({...data,proposals:[]});
   }).join('\n\n');
   await route.fulfill({response,body});
  },{times:1});
  const arrival=Promise.withResolvers(),release=Promise.withResolvers();
  const isSession=url=>url.origin===base&&/^\/api\/agent-chat\/sessions\/[^/]+$/.test(url.pathname);
  await page.route(isSession,async route=>{
   const response=await route.fetch();
   arrival.resolve({response,request:route.request()});
   await release.promise;
   if(mode==='failed'||later)return route.fulfill({status:503,json:{error:'本次会话暂时不可读'}});
   if(mode==='stale')return route.fulfill({response,json:{...await response.json(),messages:[]}});
   await route.fulfill({response});
  },{times:1});
  try{
   const proposals=holdList();
   const [stream]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/partner/stream-turn')),
    send(keys?'单章键盘写入。':'单章长回复写入。')
   ]);
   const {response,request}=await Promise.race([arrival.promise,once(AbortSignal.timeout(9000),'abort')
    .then(()=>{throw Error('未读取本轮会话')})]);
   const stored=await response.json(),done=JSON.parse((await stream.text()).match(/event: done\r?\ndata: ([^\n]+)/)[1]);
   assert.equal(done.status,'success');
   assert.equal(stored.session.id,done.session_id);
   assert.equal(stored.messages.at(-1).id,done.turn_id+'_assistant');
   assert.deepEqual(done.turn_record,{job_id:stored.active_run.id,created_at:stored.messages.at(-1).created_at});
   const [proposal]=(await proposals.read()).proposals;
   assert.equal(proposal.turn_id,done.turn_id);
   assert.equal(proposal.status,'pending');
   const button=page.locator('[data-partner-prop-apply="'+proposal.id+'"]:enabled');
   const feed=page.locator('#agentChatFeed');
   const finishRead=async()=>{
    const received=page.waitForResponse(r=>r.request()===request);
    await proposals.resume();
    release.resolve();
    const refreshed=await received;
    assert.equal(refreshed.status(),mode==='failed'||later?503:200);
    await refreshed.finished();
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))));
   };
   if(later){
    assert.equal(await button.count(),0);
    const position=await feed.evaluate(el=>el.scrollTop);
    assert.ok(await feed.evaluate(el=>el.scrollHeight-el.scrollTop>2*el.clientHeight));
    await finishRead();
    await button.waitFor();
    assert.equal(await feed.evaluate(el=>el.scrollTop),position);
    assert.deepEqual(await bodies(),initial);
    continue;
   }
   const sent=[],track=req=>{
    if(req.method()==='POST'&&req.url().endsWith('/apply'))sent.push(new URL(req.url()).pathname);
   };
   page.on('request',track);
   if(keys){await button.focus();await page.keyboard.down('Space')}
   else{await button.hover();await page.mouse.down()}
   try{
    const original=await button.elementHandle();
    const position=await feed.evaluate(el=>el.scrollTop);
    if(!keys)assert.ok(position>await feed.evaluate(el=>el.clientHeight));
    const point=await original.boundingBox();
    if(mode==='mouse')assert.equal(await banner.isVisible(),false);
    await finishRead();
    assert.equal(await original.evaluate(el=>el.isConnected&&!el.disabled),true,mode+' 按住的提案按钮被替换');
    assert.equal(await feed.evaluate(el=>el.scrollTop),position);
    if(mode==='mouse')assert.equal(await banner.isVisible(),false);
    assert.equal((await original.boundingBox()).y,point.y,mode+' 按住提案时位置发生变化');
    assert.deepEqual(sent,[]);
   }finally{
    if(keys)await page.keyboard.up('Space');else await page.mouse.up();
   }
   await page.locator('[data-partner-prop-rollback="'+proposal.id+'"]:enabled').waitFor();
   if(mode==='mouse')await banner.waitFor();
   page.off('request',track);
   assert.deepEqual(sent,['/api/studio/partner/proposals/'+proposal.id+'/apply']);
   assert.deepEqual(await bodies(),[appended[0],initial[1]]);
   await checkFocus('rollback',null);
   if(mode==='mouse'||keys)singleCases.push(keys?'按空格确认单章时会话读回，松开后只写目标章一次':'长回复滚到单章提案，按住鼠标读回会话，按钮不跳且只写一次');
  }finally{release.resolve()}
 }


 await reopen();
 // 拒绝过的修改不能从同一提案的其他入口重新写入，切到别章再回来也一样。
 await send('甲章逐条，同时给乙章追加。');
 const reviewButton=page.locator('[data-partner-prop-review]:enabled');
 const reviewId=await reviewButton.getAttribute('data-partner-prop-review');
 const chapterButton=title=>page.locator('#workbenchChapters [data-chapter]').filter({hasText:title});
 const writes=[];
 page.on('request',req=>{
  if(req.method()==='POST'&&/\/partner\/(?:proposals\/|chapters\/apply-patches)/.test(req.url()))
   writes.push(new URL(req.url()).pathname.split('/').at(-1));
 });
 const actionFor=kind=>'[data-partner-prop-'+kind+'="'+reviewId+'"]';
 const checkBlocked=async selector=>{
  await page.locator(selector+':enabled').click();
  assert.match(await page.locator('#toast').innerText(),/完成或放弃本次精修/);
  assert.deepEqual(await bodies(),initial);
  assert.deepEqual(writes,[]);
 };
 await reviewButton.click();
 await page.locator('[data-pr-accept]').click();
 await page.locator('[data-pr-reject]').click();
 await checkBlocked(actionFor('apply'));
 await checkBlocked(actionFor('dismiss'));
 await chapterButton('山路').click();
 assert.equal(await page.locator('#chapterBody').inputValue(),initial[1]);
 await checkBlocked('[data-partner-batch-apply]');
 await chapterButton('渡口').click();
 assert.match(await page.locator('.studio-pr-stats').innerText(),/已接受 1 · 已拒绝 1/);
 assert.equal(await page.locator('.studio-prose-review-text').innerText(),'青原稿。');
 const partial=await act('[data-pr-finish]','/apply-patches');
 assert.equal(partial.request().postDataJSON().patches.length,1);
 assert.deepEqual(await bodies(),['青原稿。',initial[1]]);
 assert.deepEqual(writes,['apply-patches']);
 await act(actionFor('rollback')+':enabled','/rollback');
 assert.deepEqual(await bodies(),initial);
 assert.deepEqual(writes,['apply-patches','rollback']);
 assert.deepEqual(errors,[]);
 // 真实书库、真实服务。仅在指定位置截断回复、延迟或模拟返回异常。
 const receiptCases=[];
 const checkReviewReceipt=async(mode)=>{
  await reopen();
  await send('甲章逐条，同时给乙章追加。');
  const review=page.locator('[data-partner-prop-review]:enabled');
  const id=await review.getAttribute('data-partner-prop-review');
  const action=kind=>'[data-partner-prop-'+kind+'="'+id+'"]';
  await review.click();
  await page.locator('[data-pr-accept]').click();
  await page.locator('[data-pr-reject]').click();
  const stats=page.locator('.studio-pr-stats');
  assert.match(await stats.innerText(),/已接受 1 · 已拒绝 1/);
  const path='**/api/studio/partner/chapters/apply-patches';
  const readpath='**/api/state';
  let interrupted=false,sent=0,written=0,reads=0;
  const post=async route=>{
   const req=route.request();
   assert.equal(req.method(),'POST');
   assert.equal(req.postDataJSON().patches.length,1);
   sent++;
   if(sent>1)return route.abort();
   if(mode==='denied')return route.fulfill({status:409,json:{error:'这份提案已变更，请重新核对'}});
   if(mode==='missing')return route.fulfill({status:200,contentType:'application/json',body:'{"ok":tr'});
   const reply=await route.fetch();
   const payload=await reply.json();
   assert.equal(reply.status(),200);
   assert.equal(payload.applied_count,1);assert.equal(payload.chapter.body,'青原稿。');
   written++;
   if(mode==='broken')return route.fulfill({response:reply,contentType:'application/json',body:'{"ok":tr'});
   if(mode==='wrong')return route.fulfill({response:reply,json:{...payload,chapter_id:'not-this-chapter'}});
   if(mode==='offline')return route.abort();
   assert.equal(mode,'read');
   interrupted=true;
   return route.fulfill({response:reply});
  };
  const get=async route=>{
   if(!interrupted)return route.continue();
   reads++;
   return route.fulfill({status:503,json:{error:'本次读取未完成'}});
  };
  await page.route(path,post);await page.route(readpath,get);
  try{
   await page.locator('[data-pr-finish]').click();
   await page.waitForFunction(()=>!MoyuProseReview.isSaving());
   const committed=!['missing','denied'].includes(mode);
   const after=committed?['青原稿。',initial[1]]:initial;
   assert.equal(sent,1);assert.equal(written,Number(committed));
   if(mode==='read')assert.ok(reads>=1);
   assert.deepEqual(await bodies(),after);
   const ui=await page.evaluate(()=>({
    active:MoyuProseReview.isActive(),pending:MoyuProseReview.hasPending(),
    receipt:document.querySelector('[data-pr-receipt]')?.dataset.prReceipt,
    notice:document.querySelector('#toast')?.textContent,
    shown:chapter()?.body,
   }));
   // 观察点
   assert.equal(ui.active,true);assert.equal(ui.pending,mode!=='read');
   assert.doesNotMatch(ui.notice,/undefined|写入正文并保存/);
   if(mode==='denied'){
    assert.match(ui.notice,/这份提案已变更/);
    assert.match(await stats.innerText(),/已接受 1 · 已拒绝 1/);
    assert.equal(await page.locator('[data-pr-check]').count(),0);
   }else{
    assert.equal(ui.receipt,mode==='read'?'saved':'unknown');
    assert.doesNotMatch(ui.notice,/写入改稿失败/);
    assert.equal(await page.locator('[data-pr-finish]').count(),0);
    assert.equal(await page.locator('[data-pr-old-draft]').inputValue(),'青原稿。');
    assert.equal(await page.locator('[data-pr-old-draft]').evaluate(el=>el.readOnly),true);
    interrupted=false;
    await page.locator('[data-pr-check]').click();
    if(committed){
     await page.waitForFunction(()=>!MoyuProseReview.isActive());
     assert.equal(await page.locator('#chapterBody').inputValue(),'青原稿。');
    }else{
     await page.locator('[data-pr-finish]:enabled').waitFor();
     assert.match(await stats.innerText(),/已接受 1 · 已拒绝 1/);
    }
   }
   assert.deepEqual(await bodies(),after);
   assert.equal(sent,1);
   if(committed){
    await act(action('rollback')+':enabled','/rollback');
    assert.deepEqual(await bodies(),initial);
   }else{
    page.once('dialog',d=>d.accept());
    await page.locator('[data-pr-cancel]').click();
    await page.waitForFunction(()=>!MoyuProseReview.isActive());
    assert.deepEqual(await bodies(),initial);
   }
   assert.equal(sent,1);
   assert.deepEqual(errors,[]);
  }finally{
   interrupted=false;
   await page.unroute(path,post);
   await page.unroute(readpath,get);
  }
 };
 for(const [mode,label] of [
  ['missing','精修确认截断且未写入，重读原章后保留接受和拒绝的选择'],
  ['read','精修已写入但读取中断，只核对不重投，撤销后两章还原'],
  ['broken','精修写入后收到截断回复，核对实际正文后再撤销'],
  ['wrong','精修确认指向别章时保留对照稿，重新读取不重复保存'],
  ['offline','精修写入后回复断线，保留选择并允许只读核对'],
  ['denied','精修被明确拒绝时保留选择，不显示保存成功'],
 ]){
  await checkReviewReceipt(mode);
  receiptCases.push(label);
 }
 // 甲章精修已写入，页面还没收到结果。作者切到设置并开始输入连接名称。
 {
  await reopen();
  await send('甲章逐条，核对保存后切去设置。');
  const button=page.locator('[data-partner-prop-review]:enabled');
  const id=await button.getAttribute('data-partner-prop-review');
  const rollback='[data-partner-prop-rollback="'+id+'"]:enabled';
  await button.click();
  await page.locator('[data-pr-accept]').click();
  await page.locator('[data-pr-reject]').click();
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  const target=url=>url.origin===base&&url.pathname==='/api/studio/partner/chapters/apply-patches';
  const offset=writes.length;
  let settingsReads=0;
  const track=req=>{
   if(req.method()==='GET'&&new URL(req.url()).pathname==='/api/ai/settings')settingsReads++;
  };
  page.on('request',track);
  await page.route(target,async route=>{
   let response;
   try{response=await route.fetch()}catch(error){held.reject(error);return route.abort()}
   held.resolve(response.status());
   await release.promise;
   await route.fulfill({response});
  },{times:1});
  const field=page.locator('#connectionName'),name='风雪渡口的新连接';
  let typing;
  try{
   await page.locator('[data-pr-finish]').click();
   assert.equal(await Promise.race([held.promise,once(AbortSignal.timeout(9000),'abort')
    .then(()=>{throw Error('未收到精修写入结果')})]),200);
   assert.deepEqual(await bodies(),['青原稿。',initial[1]]);
   await openView(page,'settings');
   await page.locator('#connectionAdd').click();
   await field.fill(name);
   await field.evaluate(el=>el.setSelectionRange(1,5));
   typing=await field.elementHandle();
   assert.equal(settingsReads,1);
  }finally{release.resolve()}
  await page.waitForFunction(()=>!MoyuProseReview.isSaving()&&!independentWrite);
  await page.locator(rollback).waitFor({state:'attached'});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  page.off('request',track);
  assert.deepEqual(await typing.evaluate(el=>[el.isConnected,el===document.activeElement,el.value,
   el.selectionStart,el.selectionEnd,el.closest('dialog')?.open]),[true,true,name,1,5,true]);
  assert.equal(settingsReads,1);
  assert.deepEqual(writes.slice(offset),['apply-patches']);
  await page.locator('#connectionCancel').click();
  await openView(page,'editor');
  await act(rollback,'/rollback');
  assert.deepEqual(writes.slice(offset),['apply-patches','rollback']);
  assert.deepEqual(await bodies(),initial);
  assert.deepEqual(errors,[]);
 }
 // 单卡和整批共用真实写入与回读。分别模拟回复截断、错卡、计数不符和错事务。
 const partnerReceiptCases=[];
 const checkPartnerReceipt=async mode=>{
  await reopen();
  const grouped=mode==='batch'||mode==='undo';
  await send(grouped?'整批处理两章。':'处理单章。');
  const first=page.locator('[data-partner-prop-apply]:enabled').first();
  const id=await first.getAttribute('data-partner-prop-apply');
  const card=kind=>'[data-partner-prop-'+kind+'="'+id+'"]';
  const txBack=tx=>'[data-partner-tx-rollback="'+tx+'"]';
  let txId='',calls=0,committed=0;
  const batchButton='[data-partner-batch-apply]';
  const undoBatch=async tx=>{
   page.once('dialog',d=>d.accept());
   await act(txBack(tx)+':enabled','/tx/'+tx+'/rollback');
  };
  if(mode==='rollback'){
   await act(card('apply'),'/apply');
   await page.locator(card('rollback')+':enabled').waitFor();
   assert.deepEqual(await bodies(),[appended[0],initial[1]]);
  }
  if(mode==='undo'){
   const applied=await (await act(batchButton,'/proposals/batch-apply')).json();
   txId=applied.tx_id;
   await page.locator(txBack(txId)+':enabled').waitFor();
   assert.deepEqual(await bodies(),appended);
  }
  const endpoint=base+'/api/studio/partner/'+(mode==='batch'?'proposals/batch-apply':
   mode==='undo'?'tx/'+txId+'/rollback':'proposals/'+id+'/'+mode);
  const selector=mode==='batch'?batchButton:mode==='undo'?txBack(txId):card(mode);
  const intercept=async route=>{
   assert.equal(route.request().method(),'POST');
   if(++calls>1)return route.abort();
   const cut={status:200,contentType:'application/json',body:'{"ok":tr'};
   if(mode==='apply')return route.fulfill(cut);
   if(mode==='dismiss')return route.fulfill({json:{ok:true,proposal:{id:'different',status:'dismissed'}}});
   if(mode==='undo')return route.fulfill({json:{ok:true,tx_id:'different',rolled_back_ops:2}});
   const response=await route.fetch(),data=await response.json();
   assert.equal(response.status(),200);assert.equal(data.ok,true);
   committed++;
   if(mode==='rollback'){
    assert.equal(data.rolled_back_ops,1);
    return route.fulfill(cut);
   }
   assert.equal(data.applied_count,2);txId=data.tx_id;
   return route.fulfill({response,json:{...data,applied_count:1}});
  };
  await page.evaluate(()=>{
   const el=document.querySelector('#toast');
   window.__changeNotices=[];
   new MutationObserver(()=>window.__changeNotices.push(el.textContent)).observe(el,{subtree:true,childList:true,characterData:true});
  });
  await page.route(endpoint,intercept);
  try{
   if(mode==='undo')page.once('dialog',d=>d.accept());
   const [reply]=await Promise.all([page.waitForResponse(r=>r.url()===endpoint&&r.request().method()==='POST'),
    page.locator(selector+':enabled').click()]);
   assert.equal(reply.status(),200);
   await page.waitForFunction(()=>document.querySelector('#agentChatNotice')?.textContent.includes('未收到完整的操作确认'));
   if(grouped){
    await page.locator(txBack(txId)+':enabled').waitFor();
    assert.deepEqual(await bodies(),appended);
   }else{
    if(mode==='rollback')await page.locator('[data-partner-proposal="'+id+'"].is-rolled').waitFor();
    else await page.locator(card('apply')+':enabled').waitFor();
    assert.deepEqual(await bodies(),initial);
   }
   const notices=await page.evaluate(()=>window.__changeNotices);
   assert.ok(notices.every(s=>!/已确认写入|已放弃该修改提案|已批量确认写入|已撤销|undefined/.test(s)),JSON.stringify(notices));
   assert.equal(calls,1);assert.equal(committed,Number(mode==='rollback'||mode==='batch'));
  }finally{await page.unroute(endpoint,intercept)}
  if(grouped)await undoBatch(txId);
  assert.deepEqual(await bodies(),initial);assert.deepEqual(errors,[]);
 };
 for(const [mode,name] of [
  ['apply','单卡确认回复截断时不宣告写入，保留待确认卡'],
  ['dismiss','放弃回复指向别卡时不丢失原提案'],
  ['rollback','单卡撤销已生效而回执截断，重读原稿与撤销状态'],
  ['batch','两章已写入而回执计数不符，核对真实记录后整批撤销'],
  ['undo','整批撤销回复指向别次写入，保留原撤销入口'],
 ]){
  await checkPartnerReceipt(mode);
  partnerReceiptCases.push(name);
 }
 // 只延迟已到达书库的操作。等待期间仍可编辑对话草稿，不能把同一本书的回读丢给新对话。
 const checkChatChange=async grouped=>{
  await reopen();
  await send(grouped?'整批处理两章。':'处理单章。');
  const id=await page.locator('[data-partner-prop-apply]:enabled').first().getAttribute('data-partner-prop-apply');
  const changed=grouped?appended:[appended[0],initial[1]];
  let tx='';
  for(const undo of [false,true]){
   const kind=undo?'rollback':'apply';
   const url=base+'/api/studio/partner/'+(grouped?(undo?'tx/'+tx+'/rollback':'proposals/batch-apply'):'proposals/'+id+'/'+kind);
   const button=grouped?(undo?'[data-partner-tx-rollback="'+tx+'"]':'[data-partner-batch-apply]'):'[data-partner-prop-'+kind+'="'+id+'"]';
   const received=Promise.withResolvers(),release=Promise.withResolvers();
   let calls=0;
   const delay=async route=>{
    try{
     calls++;
     const response=await route.fetch();
     assert.equal(response.status(),200);
     received.resolve(await response.json());
     await release.promise;
     return grouped?route.fulfill({status:200,contentType:'application/json',body:'{"ok":tr'}):route.fulfill({response});
    }catch(error){received.reject(error);return route.abort()}
   };
   await page.route(url,delay);
   try{
    if(grouped&&undo)page.once('dialog',d=>d.accept());
    await page.locator(button+':enabled').click();
    const reply=await Promise.race([received.promise,once(AbortSignal.timeout(9000),'abort').then(()=>{throw Error('未收到提案回执')})]);
    assert.equal(reply.ok,true);
    if(!undo)tx=reply.tx_id;
    else assert.equal(reply.tx_id,tx);
    assert.deepEqual(await bodies(),undo?initial:changed);
    const input=page.locator('#agentChatInput');
    await input.fill('等待回执时续写');
    await page.locator('[data-chat-history]').click();
    await page.locator('[data-chat-session][aria-current="true"]').waitFor();
    const another=page.locator('[data-chat-session][aria-current="false"]').first();
    assert.ok(await another.isDisabled());
    for(const sel of ['[data-chat-new]','[data-chat-history-new]'])assert.ok(await page.locator(sel).isDisabled());
    // 已经按下的旧按钮也要经过操作入口的检查。
    await another.dispatchEvent('click');
    await page.locator('[data-chat-new]').dispatchEvent('click');
    assert.equal(await input.inputValue(),'等待回执时续写');
    await page.locator('[data-chat-history-close]').click();
    const list=page.waitForResponse(r=>isList(r.request()));
    release.resolve();
    const restored=await (await list).json();
    assert.equal(restored.proposals.find(p=>p.id===id).status,undo?'rolled_back':'applied');
    await page.locator('[data-chat-new]:enabled').waitFor();
    if(grouped)assert.match(await page.locator('#agentChatNotice').innerText(),/未收到完整的操作确认/);
    assert.deepEqual(await page.evaluate(()=>['渡口','山路'].map(t=>state.chapters.find(c=>c.title===t).body)),undo?initial:changed);
    assert.equal(await input.inputValue(),'等待回执时续写');
    await input.fill('');
    assert.equal(calls,1);
   }finally{release.resolve();await page.unroute(url,delay)}
  }
  await page.locator('[data-chat-history]').click();
  await page.locator('[data-chat-history-new]:enabled').click();
  assert.equal(await page.locator('#agentChatTitle').innerText(),'新对话');
  await page.locator('[data-chat-history]').click();
  const [list]=await Promise.all([page.waitForResponse(r=>isList(r.request())),page.locator('[data-chat-session]:enabled').first().click()]);
  assert.equal(list.status(),200);
  assert.deepEqual(await bodies(),initial);
  assert.deepEqual(errors,[]);
 };
 await checkChatChange(false);
 await checkChatChange(true);
 // 另一窗口先只采纳一处，当前窗口仍持有原来的两处卡片。真实书库负责判断已处理与已撤销。
 await reopen();
 const [reviewList]=await Promise.all([page.waitForResponse(r=>isList(r.request())),send('甲章逐条，同时给乙章追加。')]);
 const oldCard=(await reviewList.json()).proposals.find(p=>p.kind==='prose_edits');
 const {edits,chapter_id,source_revision_id,source_body_hash}=oldCard.payload;
 const partnerPost=async(path,body={})=>{
  const response=await fetch(base+'/api/studio/partner/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal(response.status,200,await response.clone().text());
  return response.json();
 };
 const changedBody='青原稿。';
 const firstWrite=await partnerPost('chapters/apply-patches',{chapter_id,proposal_id:oldCard.id,patches:edits.slice(0,1),
  source_revision_id,source_body_hash,reviewed_body_hash:require('node:crypto').createHash('sha256').update(changedBody).digest('hex')});
 assert.equal(firstWrite.applied_count,1);
 const oldAction=kind=>'[data-partner-prop-'+kind+'="'+oldCard.id+'"]:enabled';
 const activeCard=page.locator('[data-partner-proposal="'+oldCard.id+'"]');
 // 显示撤销按钮时，列表可能仍在读取。让当前页先收到部分采纳状态，另一窗口才撤销。
 const partialList=holdList();
 const repeat=await (await act(oldAction('apply'),'/apply')).json();
 assert.equal(repeat.already_applied,true);
 assert.equal(repeat.proposal.tx_id,firstWrite.tx_id);
 const partialRow=(await partialList.read()).proposals.find(p=>p.id===oldCard.id);
 assert.equal(partialRow.status,'applied');
 assert.equal(partialRow.tx_id,firstWrite.tx_id);
 assert.equal(partialRow.result.applied_count,1);
 await partialList.resume();
 await page.locator(oldAction('rollback')).waitFor();
 assert.match(await page.locator('#toast').innerText(),/此前已处理.*已写入 1\/2 处.*未重复写入/);
 assert.match(await activeCard.innerText(),/已写入 1\/2 处/);
 assert.deepEqual(await activeCard.locator('.partner-diff-after').allTextContents(),['青']);
 assert.deepEqual(await bodies(),[changedBody,initial[1]]);
 const removed=await partnerPost('proposals/'+oldCard.id+'/rollback');
 assert.equal(removed.tx_id,firstWrite.tx_id);
 const repeatedUndo=await (await act(oldAction('rollback'),'/rollback')).json();
 assert.equal(repeatedUndo.already_rolled_back,true);
 await activeCard.locator('.partner-prop-status.is-rolled').waitFor();
 assert.match(await page.locator('#toast').innerText(),/此前已撤销/);
 assert.deepEqual(await bodies(),initial);
 // 只篡改已写入后的回复，读回仍使用原始书库。单卡缺明细、整批两次指向同一处都不能报成功。
 for(const grouped of [false,true]){
  await reopen();
  const [pending]=await Promise.all([page.waitForResponse(r=>isList(r.request())),send('甲章逐条，同时给乙章追加。')]);
  const id=await page.locator('[data-partner-prop-review]:enabled').getAttribute('data-partner-prop-review');
  const edit=(await pending.json()).proposals.find(p=>p.id===id);
  assert.equal(edit.kind,'prose_edits');
  assert.equal(edit.status,'pending');
  assert.equal(edit.payload.edits.length,2);
  const endpoint=base+'/api/studio/partner/proposals/'+(grouped?'batch-apply':id+'/apply');
  let calls=0,tx='';
  const alter=async route=>{
   calls++;
   const response=await route.fetch(),reply=await response.json();
   tx=reply.tx_id;
   const result=(grouped?reply.proposals.find(p=>p.id===id):reply.proposal).result;
   if(grouped)result.results[1]=result.results[0];
   else delete result.results;
   return route.fulfill({response,json:reply});
  };
  await page.route(endpoint,alter);
  try{
   const button=grouped?'[data-partner-batch-apply]':'[data-partner-prop-apply="'+id+'"]';
   // 助手结束时也会读一次待确认列表。只接收本次操作已由书库执行后发回的同一会话列表。
   const [list]=await Promise.all([page.waitForResponse(r=>!!tx&&isList(r.request())&&
    new URL(r.url()).searchParams.get('session_id')===edit.session_id),act(button+':enabled',endpoint)]);
   const row=(await list.json()).proposals.find(p=>p.id===id);
   assert.equal(row.result.applied_count,2);
   assert.equal(row.tx_id,tx);
   assert.equal(calls,1);
   assert.match(await page.locator('#agentChatNotice').innerText(),/未收到完整的操作确认/);
   assert.doesNotMatch(await page.locator('#toast').textContent(),/已确认写入|已批量确认写入/);
   assert.deepEqual(await bodies(),['青原文。',grouped?appended[1]:initial[1]]);
   const back=grouped?'[data-partner-tx-rollback="'+tx+'"]':'[data-partner-prop-rollback="'+id+'"]';
   if(grouped)page.once('dialog',d=>d.accept());
   await act(back+':enabled','/rollback');
   assert.deepEqual(await bodies(),initial);
   assert.deepEqual(errors,[]);
  }finally{await page.unroute(endpoint,alter)}
 }
 await page.close();
 cases.push('确认整批后按显示的数量撤销两项');
 cases.push('按下撤销时整批记录补齐，仍弹一次核对窗');
 cases.push('旧提案列表晚于撤销返回，已撤销的整批不重新变成可操作');
 cases.push(...dfCases);
 cases.push(...singleCases);
 cases.push('逐条精修保留拒绝项，切章后本卡和整批不能抢先写入');
 cases.push(...receiptCases);
 cases.push('精修回执晚到不清空新设置，撤销后两章原稿都保留');
 cases.push(...partnerReceiptCases);
 cases.push('单卡写入和撤销等确认后再切换同书对话');
 cases.push('整批写入和撤销回执中断时先读回再开放对话切换');
 cases.push('旧卡重试只显示实际采纳的精修，也识别已经撤销');
 cases.push('精修回执缺失或重复时单卡和整批只提示核对');
 console.log(JSON.stringify({passed:true,cases}));
})().catch(e=>{console.error(e,stderr);process.exitCode=1}).finally(async()=>{
 if(browser)await browser.close();
 if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,'exit')}
 fs.rmSync(temp,{recursive:true,force:true});
});
