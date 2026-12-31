'use strict';

// 多章连写与资料抽取。

/* ========== Studio 第三阶段核心引擎：多章连写队列 / 旧书批量抽卡 / 分卷滚动摘要 / 全书联动改名 ========== */
const MoyuStudioBatchRunner=(()=>{
 const KEY_PREFIX='moyu.studio.batch.';
 function scopeKey(pid=typeof requestedProject==='string'?requestedProject:'default'){
  const branch=typeof state==='undefined'?'main':state.branch_id||'main';
  return branch==='main'?KEY_PREFIX+pid:KEY_PREFIX+'branch.'+JSON.stringify([pid,branch]);
 }
 function loadQueue(pid,storageKey=scopeKey(pid)){
  try{
   const text=localStorage.getItem(storageKey);
   // 只有键不存在才是首次使用。读取失败、记录损坏时不猜测上次是否已派发。
   if(text===null)return {items:[],status:'idle',updatedAt:''};
   const raw=JSON.parse(text);
   if(Array.isArray(raw?.items)&&raw.items.every(i=>typeof i?.chapterId==='string'&&i.chapterId.trim()&&
      ['pending','running','done','error'].includes(i.status))&&
      new Set(raw.items.map(i=>i.chapterId)).size===raw.items.length)return raw;
  }catch{}
  return {items:[],status:'unavailable',readError:true};
 }
 function saveQueue(queue,pid,storageKey=scopeKey(pid)){
  if(queue?.readError||loadQueue(pid,storageKey).readError)throw new Error('无法读取本机连写进度，已停止保存和派发。请先到「生成任务」核对');
  const next={items:Array.isArray(queue?.items)?queue.items:[],status:queue?.status||'idle',updatedAt:new Date().toISOString()};
  try{localStorage.setItem(storageKey,JSON.stringify(next))}
  catch{throw new Error('无法保存连写进度，已停止派发任务。请检查本机存储空间')}
  return next;
 }
 function createQueue(chapters){
  const list=(Array.isArray(chapters)?chapters:[]).slice(0,5);
  return {
   status:'idle',updatedAt:new Date().toISOString(),
   items:list.map(c=>({
    chapterId:c.id,title:c.title||'未命名章节',status:'pending',
    plannerMemo:'',writerChars:0,aiRunId:'',error:''
   }))
  };
 }
 function updateItem(queue,chapterId,patch){
  return {
   ...queue,
   updatedAt:new Date().toISOString(),
   items:(queue?.items||[]).map(item=>item.chapterId===chapterId?{...item,...(patch||{})}:item)
  };
 }
 function summarize(queue){
  const items=Array.isArray(queue?.items)?queue.items:[];
  const done=items.filter(i=>i.status==='done').length;
  const failed=items.filter(i=>i.status==='error').length;
  const pending=items.filter(i=>i.status==='pending'||i.status==='running').length;
  const totalWords=items.reduce((s,i)=>s+Number(i.writerChars||0),0);
  return {total:items.length,done,failed,pending,totalWords};
 }
 return {loadQueue,saveQueue,createQueue,updateItem,summarize,scopeKey};
})();

globalThis.MoyuStudioBatchRunner=MoyuStudioBatchRunner;

const MoyuStudioBatchExtract=(()=>{
 const STOP_WORDS=new Set([
  '他们','她们','我们','你们','众人','有人','男人','女人','男子','女子','少女','少年','老人','老者',
  '自己','然后','忽然','突然','只是','没有','什么','已经','此刻','这时','接着','随即','对方','声音',
  '心里','心中','此时','如今','于是','然而','不过','可是','因为','所以','如果','虽然','但是','那个',
  '这个','一人','两人','几人','大家','所有人','那人','这人','来人','黑衣人','神秘人','主角','反派'
 ]);
 function extractCandidatesFromChapters(chapters,existingRecords=[]){
  const existingNames=new Set();
  for(const r of (existingRecords||[])){
   if(r?.name)existingNames.add(String(r.name).trim());
   if(Array.isArray(r?.aliases))r.aliases.forEach(a=>{if(a)existingNames.add(String(a).trim())});
  }
  const map=new Map();
  const addHit=(name,type,snippet,chapterTitle)=>{
   const clean=String(name||'').trim();
   if(!clean||clean.length<2||clean.length>14||STOP_WORDS.has(clean)||existingNames.has(clean))return;
   const key=`${type}::${clean}`;
   const cur=map.get(key)||{name:clean,type,count:0,chapters:new Set(),snippet:''};
   cur.count+=1;if(chapterTitle)cur.chapters.add(chapterTitle);
   if(!cur.snippet&&snippet)cur.snippet=snippet;
   map.set(key,cur);
  };
  const speakerRe=/(?:^|[\n。！？!?，,\s\u3000])([\u4e00-\u9fff]{2,4}?)(?:冷笑道|轻笑道|低声道|沉声道|冷声道|开口道|咬牙道|喃喃道|笑道|问道|说道|喝道|叹道|道|说|问)(?=[：:“"「])/g;
  const itemRe=/[《【]([\u4e00-\u9fffA-Za-z0-9·]{2,12})[》】]/g;
  const placeRe=/(?:来到|回到|走进|踏入|走出|离开|抵达|停在|位于)([\u4e00-\u9fff]{2,6}(?:码头|茶楼|长街|书院|钟楼|驿站|古镇|大殿|府邸|山谷|医院|酒吧|大厦|港口|客栈|宗门|旧巷|广场|学院|城|馆|阁|寺|庄))/g;
  for(const ch of (chapters||[])){
   const body=String(ch?.body||'');if(!body)continue;
   const chTitle=ch?.title||'';
   for(const m of body.matchAll(speakerRe)){
    const idx=m.index||0;
    const snip=body.slice(Math.max(0,idx-6),Math.min(body.length,idx+34)).replace(/\n/g,' ');
    addHit(m[1],'人物',snip,chTitle);
   }
   for(const m of body.matchAll(itemRe)){
    const idx=m.index||0;
    const snip=body.slice(Math.max(0,idx-8),Math.min(body.length,idx+32)).replace(/\n/g,' ');
    addHit(m[1],'物品',snip,chTitle);
   }
   for(const m of body.matchAll(placeRe)){
    const idx=m.index||0;
    const snip=body.slice(Math.max(0,idx-6),Math.min(body.length,idx+32)).replace(/\n/g,' ');
    addHit(m[1],'地点',snip,chTitle);
   }
  }
  return [...map.values()]
   .map(item=>({name:item.name,type:item.type,count:item.count,chapterCount:item.chapters.size,snippet:item.snippet}))
   .sort((a,b)=>b.count-a.count||b.chapterCount-a.chapterCount)
   .slice(0,30);
 }
 return {extractCandidatesFromChapters};
})();

globalThis.MoyuStudioBatchExtract=MoyuStudioBatchExtract;

const MoyuStudioVolumeRecap=(()=>{
 function buildVolumeDigest(volume,allChapters=[],resolve=c=>c.volume_id){
  const chapters=Array.isArray(allChapters)?allChapters:[];
  // 已归卷正文以实际所属卷为准。未归卷正文只接受明确的章纲关联，不能按章名猜测。
  const plans=Array.isArray(volume?.chapters)?volume.chapters:[];
  const linked=new Set(plans.map(p=>p?.chapter_id).filter(Boolean));
  const ids=new Set(plans.filter(p=>!p?.chapter_id).map(p=>p?.id).filter(Boolean));
  let matched=chapters.filter(c=>{
   if(!c)return false;
   const owner=resolve(c);
   if(owner)return owner===volume?.id;
   if(c.volume_title)return false;
   return linked.has(c.id)||ids.has(c.plan_id);
  });
  if(!matched.length&&volume?.fallbackAll&&chapters.every(c=>c&&!c.volume_id&&!c.volume_title&&!c.plan_id))matched=chapters;
  const lines=[];
  matched.forEach((c,i)=>{
   const recap=String(c.recap||'').trim();
   const goal=String(c.chapter_goal||'').trim();
   const hook=String(c.hook||'').trim();
   const bodyExcerpt=String(c.body||'').replace(/\s+/g,' ').trim().slice(0,72);
   const core=recap||goal||(bodyExcerpt?`${bodyExcerpt}${bodyExcerpt.length>=72?'…':''}`:'尚未成稿');
   lines.push(`• ${c.title||`第${i+1}章`}：${core}${hook?`（伏笔/钩子：${hook.slice(0,40)}）`:''}`);
  });
  const totalWords=matched.reduce((s,c)=>s+MoyuStudioTypesetter.countNetChars(c.body||''),0);
  const digest=lines.length
   ?`【${volume?.title||'本卷'}前情滚动摘要 · 共 ${matched.length} 章 / ${totalWords.toLocaleString()} 字】\n${lines.join('\n')}`.slice(0,950)
   :`【${volume?.title||'本卷'}】尚未匹配到已写正文，请先「建立章节」并完成章节内容后再汇总。`;
  return {matchedCount:matched.length,totalWords,digest};
 }
 return {buildVolumeDigest};
})();

globalThis.MoyuStudioVolumeRecap=MoyuStudioVolumeRecap;

function authorOpenBatchRunnerModal({onUpdated=null}={}){
 const scope=currentWorkspace();
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const key=MoyuStudioBatchRunner.scopeKey();
 const load=()=>MoyuStudioBatchRunner.loadQueue(undefined,key);
 const saveProgress=q=>MoyuStudioBatchRunner.saveQueue(q,undefined,key);
 const alive=()=>!disposed&&wrap.isConnected&&isCurrentWorkspace(scope)&&key===MoyuStudioBatchRunner.scopeKey();
 const unfinished=q=>q.items.some(i=>i.jobId||i.submitting||i.status==='running');
 let queue=load();
 let running=false,paused=false,disposed=false,releaseOnClose;
 const closed=new Promise(resolve=>{releaseOnClose=resolve});
 const close=()=>{paused=true;disposed=true;releaseOnClose();wrap.remove()};
 wrap.innerHTML=`<div class="modal studio-batch-modal" id="studioBatchRunnerModal">
  <div class="studio-wiz-head"><div><h3>📚 多章批量连写队列（受控 2–5 章草稿）</h3><p class="modal-help">勾选连续 2–5 章后，4 人编辑部按章依次核对设定、出施工图并写出正文候选；随时可暂停、续跑或单步重试，每章均由你红绿审阅后落盘。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭批量连写队列">×</button></div>
  <div id="studioBatchBody"></div>
 </div>`;
 document.body.append(wrap);
 wrap.querySelector('[data-close]').onclick=close;

 const defaultSelection=()=>state.chapters.filter(c=>c.status!=='完成').slice(0,3).map(c=>c.id);
 // 保存过的空列表表示作者已经全部取消，只有首次打开才推荐章节。
 const hasSavedPicks=q=>q.items.length>0||Boolean(q.updatedAt);
 let pickedIds=hasSavedPicks(queue)?queue.items.map(i=>i.chapterId).filter(id=>state.chapters.some(c=>c.id===id)):defaultSelection();
 if(!hasSavedPicks(queue)&&!pickedIds.length&&state.chapters.length)pickedIds=state.chapters.slice(0,Math.min(3,state.chapters.length)).map(c=>c.id);

 // 只限制新队列。已派发、已完成部分章节或等待重试的旧任务保留原顺序和进度。
 function selectionProblem(){
  if(queue.items.some(i=>i.status!=='pending'||i.jobId||i.submitting||i.phase||i.aiRunId||i.plannerMemo||i.writerChars))return '';
  const chosen=new Set(pickedIds);
  if(chosen.size<2)return '新连写请至少选择 2 章，可继续勾选相邻章节。';
  if(chosen.size>5||chosen.size!==pickedIds.length)return '每次连写请选择 2–5 个不同的章节。';
  // 与上方工作台列表一致，跨卷也按实际章节顺序判断。在锁内启动前重新读取。
  const ordered=state.chapters.filter(c=>chosen.has(c.id));
  if(ordered.length!==chosen.size||queue.items.length&&queue.items.some((item,i)=>ordered[i]?.id!==item.chapterId)){
   return '章节或顺序已变化，请核对并重新勾选。';
  }
  const start=state.chapters.indexOf(ordered[0]);
  return ordered.every((c,i)=>state.chapters[start+i]===c)?'':'请选择连续的 2–5 章，可补选中间章节或取消两端章节。';
 }

 function stopOnReadError(saved){
  if(!saved.readError)return false;
  queue=saved;renderBatch();return true;
 }
 function cannotAddChapter(){
  const saved=load();
  return stopOnReadError(saved)||unfinished(saved);
 }

 function renderBatch(){
  if(disposed)return;
  const host=wrap.querySelector('#studioBatchBody');if(!host)return;
  if(queue.readError){
   host.innerHTML=`<p class="form-error" role="alert" data-batch-unavailable>无法读取本机连写进度，已暂停保存和派发。请先到「生成任务」核对上次是否已提交，以免重复扣费。</p>
    <button type="button" class="ghost-btn" data-batch-reload>重新读取进度</button>`;
   host.querySelector('[data-batch-reload]').onclick=()=>{
    if(!alive()||running)return;
    close();authorOpenBatchRunnerModal({onUpdated});
   };
   return;
  }
  const summary=MoyuStudioBatchRunner.summarize(queue);
  const locked=running||unfinished(queue);
  const problem=selectionProblem();
  const picksHtml=state.chapters.map((c,i)=>`<label class="studio-export-check"><input type="checkbox" data-batch-pick="${safeId(c.id)}" ${pickedIds.includes(c.id)?'checked':''} ${locked?'disabled':''}><span>第 ${i+1} 章 · ${esc(c.title)} <small>(${MoyuStudioTypesetter.countNetChars(c.body)} 字 · ${esc(c.status)})</small></span></label>`).join('');
  const queueHtml=queue.items.length?queue.items.map((item,idx)=>{
   const stMap={pending:'待排队',running:'正在创作…',done:'候选就绪 ✓',error:'执行中断'};
   const draft=item.aiRunId?candidateStore.get(item.aiRunId):null;
   return `<article class="studio-batch-row" data-batch-state="${item.status}">
    <div><strong>${idx+1}. ${esc(item.title)}</strong><small>${stMap[item.status]||item.status}${item.writerChars?` · 已产出 ${item.writerChars.toLocaleString()} 字`:''}</small>${item.error?`<p class="form-error">${esc(item.error)}</p>`:''}</div>
    <div class="studio-batch-row-actions">${draft?`<button type="button" class="primary-btn" data-batch-adopt="${safeId(item.chapterId)}" data-run-id="${safeId(item.aiRunId)}">✓ 红绿审阅采纳</button>`:''}${item.status==='error'&&!running?`<button type="button" class="ghost-btn" data-batch-retry="${safeId(item.chapterId)}">重试本章</button>`:''}</div>
   </article>`;
  }).join(''):'<p class="workbench-empty">在上方勾选 2–5 个章节，再点击「启动批量连写队列」。</p>';
  const modelReady=authorAIModelConfigured();
  host.innerHTML=`${!modelReady?`<div class="studio-wiz-notice is-offline-warn" role="alert"><div class="studio-wiz-notice-copy"><strong>⚠️ 当前作品未连接在线 AI 模型，已暂停多章批量连写</strong><p>批量连写需要真实在线模型依次规划并执笔正文，为避免产出多章离线样板，请先到「模型与风格」连接模型或复用本机已连模型。</p></div><div class="studio-wiz-notice-actions"><button type="button" class="primary-btn" data-batch-open-settings>🔌 去配置模型</button></div></div>`:''}
  <div class="studio-batch-picker">
   <div class="studio-export-scope-head"><strong>选择待连写章节（最多 5 章，已选 ${pickedIds.length} 章 · 预计调用约 ${pickedIds.length*2} 次）</strong>
   <div><button type="button" class="ghost-btn" data-batch-add-ch ${locked?'disabled':''}>＋ 自动补建 1 章</button></div></div>
   <div class="studio-export-list">${picksHtml}</div>
  </div>
  ${problem?`<p class="form-error" role="status" data-batch-selection-hint>${esc(problem)}</p>`:''}
  <div class="studio-batch-controls">
   <button type="button" class="primary-btn" data-batch-start ${running||!pickedIds.length||!modelReady||problem?'disabled':''}>${running?'连写队列运行中…':!modelReady?'⚠️ 请先连接模型后再启动':unfinished(queue)?'▶ 恢复原任务':summary.done>0&&summary.pending>0?'▶ 继续剩余章节':'🚀 启动多章连写队列'}</button>
   ${running?`<button type="button" class="ghost-btn" data-batch-pause>⏸ 本章后暂停</button>`:''}
   <button type="button" class="ghost-btn" data-batch-reset ${running?'disabled':''}>重置队列</button>
   <span class="studio-ma-streak-pill">进度 ${summary.done}/${summary.total} 章 · 累计产出 ${summary.totalWords.toLocaleString()} 字</span>
  </div>
  <div class="studio-batch-list">${queueHtml}</div>`;
  host.querySelector('[data-batch-open-settings]')?.addEventListener('click',()=>{close();authorOpenWorkspaceSettings()});

  host.querySelectorAll('[data-batch-pick]').forEach(cb=>cb.onchange=()=>withLock(()=>{
   const saved=load();if(stopOnReadError(saved))return;
   if(unfinished(saved)){queue=saved;renderBatch();return toast('有未结束的连写任务，请先恢复或重置队列')}
   const id=cb.dataset.batchPick;
   if(cb.checked){
    if(pickedIds.length>=5){cb.checked=false;return toast('单轮受控批量队列最多勾选 5 章')}
    if(!pickedIds.includes(id))pickedIds.push(id);
   }else{pickedIds=pickedIds.filter(x=>x!==id)}
   queue=saveProgress(MoyuStudioBatchRunner.createQueue(state.chapters.filter(c=>pickedIds.includes(c.id))));
   renderBatch();
  }));
  host.querySelector('[data-batch-add-ch]')?.addEventListener('click',async event=>{
   const button=event.currentTarget;
   if(!alive()||button.disabled||cannotAddChapter())return;
   button.disabled=true;
   try{
    const row={title:`第${state.chapters.length+1}章 续写新章`,body:''};
    let created;
    if(backendOnline){
     const added=await durableOperation('/api/chapters','POST',row,alive);
     if(!alive())return;
     created=chapter(added.id);
    }else{
     created={...row,id:crypto.randomUUID(),status:'草稿',updated:Date.now()};
     appendDraftChapter(created);
    }
    if(!alive()||cannotAddChapter())return;
    if(!created)throw new Error('未读到新章节，请刷新后核对');
    if(created&&pickedIds.length<5)pickedIds.push(created.id);
    queue=saveProgress(MoyuStudioBatchRunner.createQueue(state.chapters.filter(c=>pickedIds.includes(c.id))));
    renderBatch();toast(`已补建《${created?.title||'新章节'}》`);
   }catch(error){if(alive())toast(`补建章节失败：${error.message}`)}
   finally{if(button.isConnected)button.disabled=false}
  });
  host.querySelector('[data-batch-reset]')?.addEventListener('click',async()=>{
   await withLock(()=>{
    const saved=load();if(stopOnReadError(saved))return;
    if(unfinished(saved)&&!confirm('重置不会取消已经提交的任务。重新开始可能再次产生模型费用，请先到「生成任务」核对。确认重置？'))return;
    queue=saveProgress(MoyuStudioBatchRunner.createQueue(state.chapters.filter(c=>pickedIds.includes(c.id))));
    renderBatch();toast('批量连写队列已重置');
   });
  });
  host.querySelector('[data-batch-pause]')?.addEventListener('click',()=>{paused=true;toast('将在当前章节完成后暂停队列')});
  host.querySelectorAll('[data-batch-adopt]').forEach(btn=>btn.onclick=()=>{
   const cid=btn.dataset.batchAdopt,rid=btn.dataset.runId;
   const draft=candidateStore.get(rid);
   if(!draft)return toast('该章候选已过期，可重新生成');
   selectWorkspaceChapter(cid);
   if(!setCurrentCandidate(draft))return;
   if(typeof showCandidateDifference==='function'){
    showCandidateDifference(draft,{onApplied:()=>{if(typeof onUpdated==='function')onUpdated();renderBatch();toast('本章候选已写入正文')}});
   }
  });
  host.querySelectorAll('[data-batch-retry]').forEach(btn=>btn.onclick=()=>runQueue(btn.dataset.batchRetry));
  host.querySelector('[data-batch-start]')?.addEventListener('click',()=>runQueue(null));
 }

 async function withLock(action){
  if(running||!alive())return;
  try{
   if(!navigator.locks?.request)return await action();
   await navigator.locks.request(key,{ifAvailable:true},async lock=>{
    if(!lock){queue=load();renderBatch();return toast('另一窗口正在处理连写队列，请稍后恢复原任务')}
    if(alive())await action();
   });
  }catch(err){toast(err.message)}
 }
 function runQueue(onlyChapterId=null){
  return withLock(()=>runLocked(onlyChapterId));
 }
 async function runLocked(onlyChapterId){
  queue=load();if(stopOnReadError(queue))return;
  if(hasSavedPicks(queue)){
   const savedIds=queue.items.map(i=>i.chapterId);
   if(savedIds.some(id=>!pickedIds.includes(id))||savedIds.length!==pickedIds.length){
    pickedIds=savedIds.filter(id=>chapter(id));renderBatch();
    return toast('队列已有变化，请核对当前章节后再启动，章节已删除时请重置队列');
   }
  }
  const problem=selectionProblem();
  if(problem){renderBatch();return toast(problem)}
  if(!authorAIModelConfigured()){
   toast('当前作品尚未连接在线模型，已拦截离线批量连写；请先连接模型后再启动');
   return;
  }
  // 读取角色设置也可能失败。此时不要创建或更新连写记录，更不能按默认要求派单。
  let cfg;
  try{cfg=MoyuStudioMultiAgent.loadConfig()}catch(e){return toast(e.message)}
  if(!queue.items.length||!onlyChapterId&&!queue.items.some(i=>pickedIds.includes(i.chapterId))){
   queue=saveProgress(MoyuStudioBatchRunner.createQueue(state.chapters.filter(c=>pickedIds.includes(c.id))));
  }
  running=true;paused=false;
  const preset=MoyuStudioMultiAgent.getPreset(cfg.presetId);
  let carryBridge='';
  renderBatch();
  try{
   for(const item of queue.items){
    if(!alive()||paused)break;
    if(onlyChapterId&&item.chapterId!==onlyChapterId)continue;
    if(item.status==='done'){
     if(item.plannerMemo)carryBridge=item.plannerMemo.slice(0,220);
     continue;
    }
    const ch=chapter(item.chapterId);
    if(!ch){
     queue=saveProgress(MoyuStudioBatchRunner.updateItem(queue,item.chapterId,{status:'error',error:'章节不存在'}));
     renderBatch();continue;
    }
    const update=patch=>{
     queue=saveProgress(MoyuStudioBatchRunner.updateItem(queue,item.chapterId,patch));
    };
    if(item.submitting||item.status==='running'&&!item.jobId&&!item.phase){
     update({submitting:true,status:'error',error:'上次提交结果未知。请先到「生成任务」核对，再决定是否重置队列。'});
     renderBatch();break;
    }
    // 在发出请求前持久标记。若进程中断、响应丢失，不猜测服务端是否接单。
    const stage=phase=>({
     alive,resumeJobId:item.phase===phase?item.jobId:null,
     beforeSubmit:()=>update({phase,submitting:true,jobId:''}),
     onQueued:jobId=>update({phase,submitting:false,jobId})
    });
    update({status:'running',phase:item.phase||'scene',error:''});
    renderBatch();
    try{
     const loreMemo=MoyuStudioMultiAgent.buildLoreChecklist({chapter:ch,records:state.records,plot:state.plot,memory:state.memory});
     const planPrompt=`你现在担任【策划总编】（流派：${preset.name}）。职责要求：${MoyuStudioMultiAgent.effectivePersona('planner',cfg)}。请为《${ch.title}》设计清晰的场景施工图（严格返回 pov、location、goal、obstacle、exit JSON 字段）。${carryBridge?`\n紧接前一章剧情承接：${carryBridge}`:''}`;
     let formattedPlan={memo:item.plannerMemo};
     if(item.phase!=='continue'){
      const planRes=await authorMultiAgentEnqueueAndWait('scene',ch,planPrompt,{responseFormat:'json',...stage('scene')});
      if(!planRes||!alive())break;
      formattedPlan=MoyuStudioMultiAgent.formatPlannerOutput(planRes.job.result,ch);
      update({phase:'continue',jobId:'',plannerMemo:formattedPlan.memo,planRevision:planRes.source.source_revision_id});
     }else if(item.planRevision&&item.planRevision!==ch.revision_id){
      throw new Error('规划后原稿已变化，请先到「生成任务」核对，再决定是否重置队列');
     }
     const writerPrompt=MoyuStudioMultiAgent.composeWriterInstruction({
      preset,customPersona:MoyuStudioMultiAgent.effectivePersona('writer',cfg),
      loreReminder:cfg.personas?.lore?.trim(),plannerMemo:formattedPlan.memo,loreMemo,chapter:ch,extraNote:carryBridge?`衔接前章：${carryBridge.slice(0,140)}`:''
     });
     const writeRes=await authorMultiAgentEnqueueAndWait('continue',ch,writerPrompt,{responseFormat:'text',budgeted:Boolean(cfg.longChapter),...stage('continue')});
     if(!writeRes||!alive())break;
     const text=String(writeRes.job.result?.structured?.content||writeRes.job.result?.text||'').trim();
     if(!text)throw new Error('执笔作家未返回正文');
     if(writeRes.job.id&&writeRes.source)rememberJobSource(writeRes.job.id,writeRes.source);
     const draft=(typeof receiveCandidateJob==='function'?receiveCandidateJob(writeRes.job):null)||{
      ...(writeRes.job.result||{}),task:'continue',text,originalText:text,model:writeRes.job.model||aiStatus.model,
      ai_run_id:writeRes.job.ai_run_id,job_id:writeRes.job.id,source:writeRes.job.source||writeRes.source,
      complete:true,decision:'pending',last_seq:1
     };
     storeWritingCandidate(draft);
     const chars=MoyuStudioTypesetter.countNetChars(text);
     carryBridge=formattedPlan.memo.slice(0,220);
     queue=saveProgress(MoyuStudioBatchRunner.updateItem(queue,item.chapterId,{
      status:'done',jobId:'',phase:'',submitting:false,plannerMemo:formattedPlan.memo,writerChars:chars,aiRunId:draft.ai_run_id,error:''
     }));
    }catch(error){
     queue=saveProgress(MoyuStudioBatchRunner.updateItem(queue,item.chapterId,{status:'error',error:error.message}));
     if(!onlyChapterId)break;
    }finally{
     // 完成结果先落盘。按住暂停期间不换按钮、不派下一章，原生点击与取消仍由浏览器判断。
     // 关闭或换书会主动释放队列锁。若另一轮按下已开始，再核对新的操作。
     while(alive()){
      const release=authorWaitForControlRelease('[data-batch-pause]');
      if(!release)break;
      await Promise.race([release,closed]);
     }
     if(alive())renderBatch();
    }
   }
  }finally{
   running=false;
   if(!disposed)renderBatch();
   if(typeof onUpdated==='function')onUpdated();
  }
 }
 renderBatch();
}

registerWorkspaceAction("writeBatch", authorOpenBatchRunnerModal);

function authorOpenBatchExtractModal(){
 const scope=currentWorkspace();
 const opPid=requestedProject,opBid=state.branch_id||'main';
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const sameScope=()=>wrap.isConnected&&isCurrentWorkspace(scope);
 let candidates=MoyuStudioBatchExtract.extractCandidatesFromChapters(state.chapters,state.records);
 wrap.innerHTML=`<div class="modal studio-extract-modal" id="studioBatchExtractModal">
  <div class="studio-wiz-head"><div><h3>📥 从章节批量提炼人物与设定卡</h3><p class="modal-help">导入旧书或写完多章后，可 0 费用瞬间扫出高频人物、地点与器物，或调用 AI 深度整理，勾选即可一键批量入库。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭批量提炼">×</button></div>
  <div class="studio-extract-bar">
   <label>起始章 <input id="extStart" type="number" min="1" max="${Math.max(1,state.chapters.length)}" value="1"></label>
   <label>结束章 <input id="extEnd" type="number" min="1" max="${Math.max(1,state.chapters.length)}" value="${Math.max(1,state.chapters.length)}"></label>
   <button type="button" class="primary-btn" data-ext-rule>⚡ 0 费用本机极速提炼</button>
   <button type="button" class="ghost-btn" data-ext-ai>🤖 AI 深度提炼（最多 5 章）</button>
  </div>
  <div id="studioExtractList"></div>
  <div class="modal-actions"><button type="button" class="ghost-btn" data-close-foot>关闭</button><button type="button" class="primary-btn" data-ext-commit>✓ 批量入库所选设定卡</button></div>
 </div>`;
 document.body.append(wrap);
 const close=()=>wrap.remove();
 wrap.querySelector('[data-close]').onclick=close;
 wrap.querySelector('[data-close-foot]').onclick=close;
 const scopedChapters=()=>{
  const s=Math.max(1,Number(wrap.querySelector('#extStart').value)||1);
  const e=Math.max(s,Number(wrap.querySelector('#extEnd').value)||state.chapters.length);
  return state.chapters.slice(s-1,e);
 };
 function renderList(){
  const host=wrap.querySelector('#studioExtractList');
  if(!candidates.length){
   host.innerHTML='<div class="empty">所选章节范围内暂未发现尚未入库的高频新人物/地点/物品（已有设定卡已自动去重）。</div>';
   return;
  }
  host.innerHTML=`<div class="studio-extract-grid">${candidates.map((c,i)=>`<article class="studio-extract-row">
   <input type="checkbox" data-ext-idx="${i}" checked aria-label="选中${esc(c.name)}">
   <div class="studio-extract-main">
    <div class="studio-extract-top"><input type="text" data-ext-name="${i}" value="${esc(c.name)}"><select data-ext-type="${i}">${['人物','地点','物品','势力','规则','设定'].map(t=>`<option ${c.type===t?'selected':''}>${t}</option>`).join('')}</select><span class="studio-extract-freq">${c.source==='ai'?'🤖 AI 提炼':`出现 ${c.count} 次`}</span></div>
    <input type="text" data-ext-desc="${i}" value="${esc(c.description||(c.snippet?`【原文线索】${c.snippet}`:`从正文中批量提炼的${c.type}`))}" placeholder="简短描述">
   </div>
  </article>`).join('')}</div>`;
 }
 wrap.querySelector('[data-ext-rule]').onclick=()=>{
  candidates=MoyuStudioBatchExtract.extractCandidatesFromChapters(scopedChapters(),state.records);
  renderList();toast(`本机扫描完成，发现 ${candidates.length} 条未入库候选设定`);
 };
 wrap.querySelector('[data-ext-ai]').onclick=async e=>{
  const chs=scopedChapters();if(!chs.length)return toast('所选范围没有章节');
  if(!backendOnline)return toast('请先连接本机服务后再使用 AI 深度提炼');
  if(!authorAIModelConfigured())return toast('当前作品尚未连接在线模型，请先在「模型与风格」连接或复用本机已连模型');
  const picked=chs.slice(0,5);
  const btn=e.currentTarget;btn.disabled=true;btn.textContent=`AI 正在深读 ${picked.length} 章…`;
  try{
   const res=await authorJSON('/api/studio/batch-extract-cards',{
    method:'POST',
    headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},
    body:JSON.stringify({chapter_ids:picked.map(c=>c.id)})
   });
   if(!sameScope())return;
   const aiCards=Array.isArray(res?.cards)?res.cards:[];
   const existingLow=new Set(candidates.map(x=>String(x.name||'').trim().toLowerCase()));
   let addedCnt=0;
   for(const card of aiCards){
    const nm=String(card.name||'').trim();
    if(!nm||existingLow.has(nm.toLowerCase()))continue;
    existingLow.add(nm.toLowerCase());
    candidates.unshift({
     name:nm,
     type:card.type||'设定',
     aliases:Array.isArray(card.aliases)?card.aliases:[],
     description:String(card.description||'').trim(),
     count:1,
     chapterCount:res.chapters_analyzed||picked.length,
     source:'ai'
    });
    addedCnt+=1;
   }
   renderList();
   const sec=res?.telemetry?.latency_ms?` · ${(Number(res.telemetry.latency_ms)/1000).toFixed(1)}s`:'';
   toast(`🤖 ${res?.model_used||'在线模型'} 已分析 ${res?.chapters_analyzed||picked.length} 章，提炼出 ${addedCnt} 张新设定卡${sec}`);
  }catch(error){toast(`AI 提炼未完成：${error.message}`)}
  finally{btn.disabled=false;btn.textContent='🤖 AI 深度提炼（最多 5 章）'}
 };
 wrap.querySelector('[data-ext-commit]').onclick=async e=>{
  const checked=[...wrap.querySelectorAll('[data-ext-idx]:checked')].map(cb=>Number(cb.dataset.extIdx));
  if(!checked.length)return toast('请至少勾选 1 条候选设定');
  const btn=e.currentTarget;btn.disabled=true;
  let added=0;
  try{
   for(const i of checked){
    if(!sameScope())throw new Error('已切换作品，批量入库已中止');
    const name=wrap.querySelector(`[data-ext-name="${i}"]`)?.value?.trim();
    const type=wrap.querySelector(`[data-ext-type="${i}"]`)?.value||'设定';
    const description=wrap.querySelector(`[data-ext-desc="${i}"]`)?.value?.trim()||'';
    const aliases=Array.isArray(candidates[i]?.aliases)?candidates[i].aliases:[];
    if(!name)continue;
    if(backendOnline){
     await durableOperation('/api/records','POST',{type,name,description,aliases});
    }else{
     appendDraftRecords([{id:crypto.randomUUID(),type,name,description,aliases}]);
    }
    added+=1;
   }
   if(!sameScope())return;
   render();close();toast(`已批量入库 ${added} 张设定卡`);
  }catch(error){if(btn.isConnected)btn.disabled=false;toast(`批量入库部分中断：${error.message}`)}
 };
 renderList();
}

registerWorkspaceAction("extractBatch", authorOpenBatchExtractModal);

async function authorOpenVolumeRecapModal(volumeId){
 const scope=currentWorkspace(),here=currentNavigation();
 const headers={'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch};
 let expectedGuide;
 // 以打开时读到的卷纲为准。已打开的窗口不能在提交时重新取得新版并覆盖另一窗口的修改。
 if(backendOnline){
  try{
   const meta=await authorJSON('/api/studio/outline/meta',{headers});
   if(!here())return;
   if(!meta.volume_guides)throw new Error('缺少分卷信息');
   expectedGuide=meta.volume_guides[volumeId]??null;
  }catch(error){if(here())toast(`读取分卷摘要失败：${error.message}`);return}
 }

 const vol=authorBlueprint?.volumes?.find(v=>v.id===volumeId);
 if(!vol)return toast('未找到该分卷');
 const digestInfo=MoyuStudioVolumeRecap.buildVolumeDigest({...vol,fallbackAll:authorBlueprint.volumes.length===1},state.chapters,authorVolumeIndex().resolve);
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-recap-modal" id="studioVolumeRecapModal">
  <div class="studio-wiz-head"><div><h3>📜 分卷前情滚动摘要 · ${esc(vol.title)}</h3><p class="modal-help">已匹配本卷 ${digestInfo.matchedCount} 章（共 ${digestInfo.totalWords.toLocaleString()} 字）。写入分卷摘要后，后续百章续写将自动带上本卷前情脉络。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭分卷摘要">×</button></div>
  ${expectedGuide?.rolling_recap_text?`<details><summary>查看已保存的摘要</summary><pre class="prompt-preview">${esc(expectedGuide.rolling_recap_text)}</pre></details>`:''}
  <textarea id="studioVolRecapText" rows="9" maxlength="3000">${escTextarea(digestInfo.digest)}</textarea>
  <p class="form-error" role="alert"></p>
  <div class="modal-actions">
   <button type="button" class="ghost-btn" data-close-foot>取消</button>
   <button type="button" class="primary-btn" data-vol-recap-save>✓ 写入本卷摘要并保存规划</button>
  </div>
 </div>`;
 document.body.append(wrap);
 const close=()=>wrap.remove();
 wrap.querySelector('[data-close]').onclick=close;
 wrap.querySelector('[data-close-foot]').onclick=close;
 const button=wrap.querySelector('[data-vol-recap-save]');
 const input=wrap.querySelector('#studioVolRecapText');
 const message=wrap.querySelector('.form-error');
 button.onclick=async()=>{
  if(!wrap.isConnected||button.disabled)return;
  if(!isCurrentWorkspace(scope))return message.textContent='作品或版本已切换，请回到原作品重新打开分卷核对。';
  if(!backendOnline||expectedGuide===undefined)return message.textContent='尚未读到本卷资料，请保留摘要，恢复连接后重新打开。';
  if(authorBlueprintLocked()||!authorBlueprint?.volumes?.some(v=>v.id===volumeId))
   return message.textContent='当前分卷已变化，请重新打开核对。';
  const recapText=input.value.trim();
  button.disabled=true;message.textContent='';
  try{
   const res=await authorJSON('/api/studio/outline/volume-guide',{
    method:'POST',headers,body:JSON.stringify({volume_id:volumeId,rolling_recap_text:recapText,expected_guide:expectedGuide})
   });
   if(!isCurrentWorkspace(scope))return;
   if(!wrap.isConnected){authorExpireOutline();return}
   if(res.volume_guide?.volume_id!==volumeId||res.volume_guide.rolling_recap_text!==recapText)
    throw new Error('未能确认本卷摘要，请重新打开核对');
   expectedGuide=res.volume_guide;
   input.defaultValue=recapText;
   authorAcceptVolumeGuide(volumeId,expectedGuide);
   if(input.value.trim()!==recapText)return toast('已保存上次提交的摘要，后续输入已保留，请再次保存');
   if(view==='editor'&&authorCenterTarget?.kind==='volume')render();
   else authorRenderBlueprint();
   close();toast(`已保存《${vol.title}》前情摘要`);
  }catch(err){if(wrap.isConnected&&isCurrentWorkspace(scope))message.textContent=`保存前情摘要失败：${err.message}`}
  finally{button.disabled=false}
 };
}

registerWorkspaceAction("volumeRecap", authorOpenVolumeRecapModal);
