'use strict';

// 选区改写与专注模式。

let authorSelectionAiToken=0;

function authorCloseSelectionTools(){
 ++authorSelectionAiToken;
 const selMenuEl=document.querySelector('#studioSelectionMenu');
 if(selMenuEl)selMenuEl.remove();
 document.querySelector('#studioTextareaCaretMirror')?.remove();
 document._studioSelActiveSync=null;
}

// 浮窗挂在页面根部。销毁旧正文时一并清理，避免它挡住书架，或把上一章的原句和指令带过来。
function authorCheckSelectionContext(){
 const menu=document.querySelector('#studioSelectionMenu');
 if(menu&&(view!=='editor'||!menu._matchesEditor?.()))authorCloseSelectionTools();
}

function authorEnsureFloatingSelectionMenu(){
 let selMenu=document.querySelector('#studioSelectionMenu');
 if(!selMenu){
  selMenu=document.createElement('div');
  selMenu.id='studioSelectionMenu';
  selMenu.className='studio-selection-menu is-floating';
  selMenu.setAttribute('role','toolbar');
  selMenu.setAttribute('aria-label','划词 AI 局部改写');
  selMenu.hidden=true;
  selMenu.innerHTML=`<div class="studio-sel-head-row">
   <span class="studio-sel-badge" id="studioSelBadge">✂️ 已选 0 字</span>
   <span class="studio-sel-quote" id="studioSelQuote"></span>
   <span class="studio-sel-status" id="studioSelStatus"></span>
   <button type="button" class="icon-btn studio-sel-close" data-sel-close title="关闭（Esc）" aria-label="关闭划词改写">×</button>
  </div>
  <div class="studio-sel-custom-row">
   <input type="text" id="studioSelCustomInput" class="studio-sel-custom-input" maxlength="600" placeholder="告诉 AI 怎么改这句话/这段…（回车立即局部改写，不动全文）" aria-label="对选中文字的自定义修改要求">
   <button type="button" class="primary-btn studio-sel-custom-btn" data-sel-custom-go>✨ 局部改写</button>
  </div>
  <div class="studio-sel-bar-row">
   <button type="button" class="ghost-btn" data-sel-ai="expand">✨ 扩写</button>
   <button type="button" class="ghost-btn" data-sel-ai="condense">✂️ 精简</button>
   <button type="button" class="ghost-btn" data-sel-ai="intensify">🔥 强冲突</button>
   <button type="button" class="ghost-btn" data-sel-ai="subtext">🎭 潜台词</button>
   <button type="button" class="ghost-btn" data-sel-ai="humanize">🧹 去AI味</button>
   <button type="button" class="ghost-btn" data-sel-ai="ab">🎲 双版PK</button>
   <button type="button" class="ghost-btn" data-sel-ai="quote">💬 送入对话</button>
  </div>
  <div id="studioInlineSelectionPreview" class="studio-inline-sel-preview" hidden></div>`;
  selMenu.addEventListener('mousedown',e=>{
   if(e.target.closest('button')&&!e.target.closest('input,textarea'))e.preventDefault();
  });
  document.body.append(selMenu);
 }
 return selMenu;
}

function authorMeasureTextareaSelectionRect(textarea,start,end){
 let mirror=document.querySelector('#studioTextareaCaretMirror');
 if(!mirror){
  mirror=document.createElement('div');
  mirror.id='studioTextareaCaretMirror';
  mirror.setAttribute('aria-hidden','true');
  mirror.style.cssText='position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;';
  document.body.append(mirror);
 }
 const cs=getComputedStyle(textarea);
 mirror.style.boxSizing=cs.boxSizing;
 mirror.style.width=`${textarea.clientWidth}px`;
 mirror.style.padding=cs.padding;
 mirror.style.borderWidth=cs.borderWidth;
 mirror.style.fontFamily=cs.fontFamily;
 mirror.style.fontSize=cs.fontSize;
 mirror.style.fontWeight=cs.fontWeight;
 mirror.style.lineHeight=cs.lineHeight;
 mirror.style.letterSpacing=cs.letterSpacing;
 mirror.style.textIndent=cs.textIndent;
 const val=textarea.value||'';
 mirror.innerHTML=`${esc(val.slice(0,start))}<span data-sel-s>\u200b</span>${esc(val.slice(start,end))}<span data-sel-e>\u200b</span>`;
 const rect=textarea.getBoundingClientRect();
 const sSpan=mirror.querySelector('[data-sel-s]'),eSpan=mirror.querySelector('[data-sel-e]');
 const selTop=rect.top+(sSpan?sSpan.offsetTop:0)-textarea.scrollTop;
 const selBottom=rect.top+(eSpan?eSpan.offsetTop+eSpan.offsetHeight:24)-textarea.scrollTop;
 const midLeft=sSpan&&eSpan?(sSpan.offsetLeft+eSpan.offsetLeft)/2:(textarea.clientWidth/2);
 const selCenterX=rect.left+Math.min(Math.max(24,midLeft),Math.max(24,textarea.clientWidth-24));
 return {rect,selTop,selBottom,selCenterX};
}

async function authorRunSelectionAiAction(actionKey,selRange,customDirective=''){
 const c=chapter();if(!c)return;
 const selMenu=authorEnsureFloatingSelectionMenu();
 const statusEl=selMenu.querySelector('#studioSelStatus');
 const previewBox=selMenu.querySelector('#studioInlineSelectionPreview');
 const customInput=selMenu.querySelector('#studioSelCustomInput');
 const setStatus=msg=>{if(statusEl)statusEl.textContent=msg};
 if(actionKey==='quote'){
  if(typeof authorSetRightPaneMode==='function')authorSetRightPaneMode('chat',{uncollapse:true});
  globalThis.MoyuAgentChat?.quoteSelection?.();
  selMenu.hidden=true;
  return;
 }
 if(actionKey==='ab'){
  selMenu.hidden=true;
  if(typeof authorOpenABCompareModal==='function')authorOpenABCompareModal({mode:'selection',range:selRange});
  return;
 }
 const cleanCustom=String(customDirective||'').trim();
 if(actionKey==='custom'&&!cleanCustom){
  toast('请先输入想怎么改这句话或这段文字');
  customInput?.focus();
  return;
 }
 if(!backendOnline)return toast('请先连接本机服务后再使用划词 AI 局部改写');
 const actionLabels={custom:'✏️ 局部改写',expand:'✨ 扩写',condense:'✂️ 精简',intensify:'🔥 强化冲突',subtext:'🎭 潜台词',humanize:'🧹 去AI味'};
 const actionMap={
  expand:'对所选文字进行五感沉浸扩写：补充环境细节、动作微表情与节奏张力，保持人物口吻与剧情走向不变，严禁往后续写新场景。',
  condense:'对所选文字进行精简凝练：砍掉冗余废话与重复抒情，保留核心动作、潜台词与情绪冲击力，让节奏更紧绷。',
  intensify:'加强所选文字的戏剧冲突与压迫感：强化对抗、犹豫或突发细节，提升读者代入感，不擅自改变既有设定事实。',
  subtext:'把所选文字改写为克制、有潜台词的表达：少直白解释心情，多用动作、停顿、反问和细节暗示人物内心。',
  humanize:'彻底去除所选文字的“AI 味”和网文油腻套话：改写刻板比喻、机械过渡与陈词滥调，使句式有长短变化、读起来像成熟作家手笔。'
 };
 const myToken=++authorSelectionAiToken;
 const opPid=requestedProject,opBid=state.branch_id||'main',opCid=c.id;
 let submittedJobId='',stopRequested=false,cancelSent=false;
 const stopRewrite=async()=>{
  if(!submittedJobId||cancelSent)return;
  cancelSent=true;
  try{
   const response=await fetch('/api/ai/jobs/'+encodeURIComponent(submittedJobId)+'/cancel',{
    method:'POST',headers:{'Content-Type':'application/json','X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},body:'{}'
   });
   if(!response.ok)throw new Error('未确认');
   scheduleQueue(0);
   toast('停止请求已送达，任务结果以生成记录为准');
  }catch{toast('未能确认停止，请到「生成任务」核对，避免重复提交')}
 };
 const sameScope=()=>myToken===authorSelectionAiToken&&requestedProject===opPid&&(state?.branch_id||'main')===opBid&&view==='editor'&&activeChapter===opCid;
 const voiceRule=(!backendOnline&&typeof MoyuStudioVoiceProfile!=='undefined')?MoyuStudioVoiceProfile.buildStyleDirective(undefined,{task:'polish'}):'';
 const ctrl=new AbortController();
 authorTrackPrivateStream(ctrl);
 try{
  if(!await syncBackend())throw new Error('请先保存当前草稿');
  if(!sameScope())return;
  const fresh=chapter(c.id)||c;
  const bodyText=String(fresh.body||'');
  const bodyChars=Array.from(bodyText);
  if(!Number.isInteger(selRange?.start)||!Number.isInteger(selRange?.end)||selRange.start<0||
     selRange.end>bodyChars.length||selRange.end<=selRange.start||
     bodyChars.slice(selRange.start,selRange.end).join('')!==selRange.quote){
   throw new Error('选区已变化，请重新选中要改写的文字');
  }
  const beforeCtx=bodyChars.slice(Math.max(0,selRange.start-85),selRange.start).join('').trim();
  const afterCtx=bodyChars.slice(selRange.end,Math.min(bodyChars.length,selRange.end+85)).join('').trim();
  const scopeGuard='【仅改写当前选中的这句话/这段文字，严禁重写整章或重复前后文；只直接输出可直接原位替换的改写正文，不加解释、标题或额外引号】';
  const coreTask=actionKey==='custom'
   ?`请严格按作者要求改写当前选中的片段：\n${cleanCustom}`
   :(actionMap[actionKey]||actionMap.humanize);
  const ctxBridge=(beforeCtx||afterCtx)
   ?`\n【前后衔接参考（仅供保持衔接流畅，绝对不要在输出中重复）】\n上文紧接：${beforeCtx||'（段首）'}\n下文紧接：${afterCtx||'（段尾）'}`
   :'';
  const instruction=`${scopeGuard}\n${coreTask}${ctxBridge}${voiceRule?'\n'+voiceRule:''}`;
  const source={
   project_id:opPid,branch_id:opBid,chapter_id:fresh.id,
   source_revision_id:fresh.revision_id,source_body_hash:await sha256(bodyText),
   range:{start:selRange.start,end:selRange.end,quote:selRange.quote},mode:'replace'
  };
  if(!sameScope())return;
  setStatus('局部改写中…');
  if(previewBox){
   previewBox.hidden=false;
   previewBox.dataset.forStart=String(selRange.start);
   previewBox.innerHTML=`<div class="studio-inline-sel-head"><strong>${actionLabels[actionKey]||'局部改写'} · 仅替换选中片段</strong><div class="studio-inline-sel-head-ops"><span data-inline-sel-meta>正在流式生成…</span><button type="button" class="ghost-btn studio-inline-sel-stop" data-inline-sel-stop>⏹ 停止</button></div></div><div class="studio-inline-sel-text" data-inline-sel-text></div>`;
   previewBox.querySelector('[data-inline-sel-stop]')?.addEventListener('click',()=>{
    if(stopRequested||!sameScope())return;
    stopRequested=true;
    ++authorSelectionAiToken;
    try{ctrl.abort()}catch{}
    setStatus('');
    previewBox.hidden=true;
    toast('正在停止局部改写…');
    void stopRewrite();
   });
  }
  const lightRetrieval={...(retrievalProfile()||{}),chapter_top_k:4,recent_window:1,record_top_k:16,memory_top_k:16};
  const queued=await durableOperation('/api/ai/queue','POST',{
   task:'polish',chapter_id:fresh.id,instruction:instruction.slice(0,2000),source,
   material_controls:materialControls(),retrieval_profile:lightRetrieval,reference_selections:[],
   stream:true,response_format:'text'
  },sameScope);
  const job=queued.job||queued;
  submittedJobId=job?.id||'';
  if(stopRequested){await stopRewrite();return}
  if(!sameScope())return;
  if(!job?.id)throw new Error('未返回任务编号');
  const runId=job.ai_run_id;
  authorRegisterLiveRun(runId);
  reservePrivateStream(job.id,ctrl);
  let finishedJob=null;
  try{
  if(runId){
   try{
    const resp=await fetch(`/api/ai/runs/${encodeURIComponent(runId)}/stream`,{
     headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},signal:ctrl.signal
    });
    if(resp.ok&&resp.body){
     const reader=resp.body.getReader();const dec=new TextDecoder();let liveChars=0,streamText='',buf='',lastSelAt=0,dirtySel=false;
     const flushSel=()=>{
      if(!dirtySel)return;
      dirtySel=false;
      liveChars=Array.from(streamText.replace(/\s/g,'')).length;
      setStatus(`${liveChars}字`);
      const txtEl=previewBox?.querySelector('[data-inline-sel-text]');
      const metaEl=previewBox?.querySelector('[data-inline-sel-meta]');
      if(txtEl)txtEl.textContent=streamText;
      if(metaEl)metaEl.textContent=`已写 ${liveChars} 字…`;
     };
     let doneEv=false;
     try{
      while(sameScope()&&!doneEv){
       const {done,value}=await reader.read();
       if(done)break;
       if(!sameScope())break;
       buf+=dec.decode(value,{stream:true});
       const parts=buf.split(/\r?\n\r?\n/);buf=parts.pop()||'';
       for(const part of parts){
        const parsed=authorParsePrivateSSEBlock(part);
        if(parsed.done){doneEv=true;break}
        if(parsed.text){streamText+=parsed.text;dirtySel=true}
       }
       if(dirtySel&&sameScope()&&Date.now()-lastSelAt>=150){lastSelAt=Date.now();flushSel()}
      }
      if(!doneEv&&sameScope()){
       buf+=dec.decode();
       if(buf.trim()){
        for(const part of buf.split(/\r?\n\r?\n/)){
         const parsed=authorParsePrivateSSEBlock(part);
         if(parsed.done){doneEv=true;break}
         if(parsed.text){streamText+=parsed.text;dirtySel=true}
        }
       }
      }
      if(sameScope())flushSel();
     }finally{
      reader.cancel().catch(()=>{});
     }
    }
   }catch{}
  }
  if(!sameScope())return;
  for(let i=0;i<180;i++){
   if(!sameScope()||ctrl.signal.aborted)return;
   const found=await authorJSON(`/api/ai/jobs/${encodeURIComponent(job.id)}`,{headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid}});
   if(!sameScope())return;
   if(found&&found.status==='success'){finishedJob=found;break}
   if(found&&['failed','canceled','unknown','interrupted'].includes(found.status)){
    if(found.result?.mode==='offline')throw new Error('当前尚未连接在线 AI 模型，请先到「模型与风格」连接模型后再使用划词局部改写');
    throw new Error(found.error||`局部改写未完成（${found.status}）`);
   }
   await new Promise(r=>{setTimeout(r,650)});
  }
  }finally{
   releasePrivateStream(job.id,ctrl);
  }
  if(!sameScope())return;
  if(!finishedJob)throw new Error('等待超时，请到「生成任务」查看');
  setStatus('');
  rememberJobSource(finishedJob.id,source);
  const finalText=String(finishedJob.result?.structured?.content??finishedJob.result?.text??'');
  const draft=(typeof receiveCandidateJob==='function'?receiveCandidateJob(finishedJob):null)||{
   ...(finishedJob.result||{}),task:'polish',
   text:finalText,originalText:finalText,
   model:finishedJob.model||aiStatus.model,ai_run_id:finishedJob.ai_run_id,job_id:finishedJob.id,
   source:finishedJob.source||source,complete:true,decision:'pending',last_seq:1
  };
  draft._selectionOrigin=true;
  storeWritingCandidate(draft);
  if(!setCurrentCandidate(draft))return;
  if(typeof rememberCandidateView==='function')rememberCandidateView(draft);
  displayCandidate(draft);
  if(previewBox){
   const netOut=MoyuStudioTypesetter.countNetChars(finalText);
   const isOfflineDraft=draft.mode==='offline'||finishedJob.result?.safe_to_apply===false;
   const origPreview=selRange.quote.length>90?`${selRange.quote.slice(0,90)}…`:selRange.quote;
   previewBox.hidden=false;
   previewBox.innerHTML=`<div class="studio-inline-sel-head"><strong>${actionLabels[actionKey]||'局部改写'}完成（${netOut} 字 · 仅改选区）</strong><button type="button" class="icon-btn" data-inline-sel-close aria-label="关闭预览">×</button></div>
    <div class="studio-inline-sel-orig"><span>原句：</span>${esc(origPreview)}</div>
    <div class="studio-inline-sel-text">${esc(finalText)}</div>
    ${isOfflineDraft?'<p class="studio-inline-sel-offline">当前尚未连接在线 AI 模型，以上为本机建议；连接模型后即可一键原位替换所选句段。</p>':''}
    <div class="studio-inline-sel-actions">
     <button type="button" class="primary-btn" data-inline-sel-apply ${isOfflineDraft?'disabled':''}>✓ 只替换选中内容</button>
     <button type="button" class="ghost-btn" data-inline-sel-retry>↻ 再改一次</button>
     <button type="button" class="ghost-btn" data-inline-sel-diff>⇄ 红绿对比</button>
    </div>`;
   previewBox.querySelector('[data-inline-sel-close]')?.addEventListener('click',()=>{previewBox.hidden=true;selMenu.hidden=true});
   previewBox.querySelector('[data-inline-sel-retry]')?.addEventListener('click',()=>{
    const latestCustom=String(selMenu.querySelector('#studioSelCustomInput')?.value||'').trim();
    if(actionKey==='custom'||latestCustom){
     authorRunSelectionAiAction('custom',selRange,latestCustom||cleanCustom);
    }else{
     authorRunSelectionAiAction(actionKey,selRange,'');
    }
   });
   previewBox.querySelector('[data-inline-sel-diff]')?.addEventListener('click',()=>{
    previewBox.hidden=true;selMenu.hidden=true;
    if(typeof showCandidateDifference==='function')showCandidateDifference(draft,{onApplied:()=>toast('局部改写已替换原句')});
   });
   let selectionReceipt=null;
   previewBox.querySelector('[data-inline-sel-apply]')?.addEventListener('click',async e=>{
    if(!sameScope()){previewBox.hidden=true;selMenu.hidden=true;return toast('已切换章节或作品，原位替换已取消')}
    const release=beginCandidateAdoption();if(!release)return;
    const btn=e.currentTarget;btn.disabled=true;
    let snapshot;
    try{
     snapshot=selectionReceipt||snapshotCandidate(draft);
     if(snapshot.text!==finalText||snapshot.source.mode!=='replace'||snapshot.source.range.start!==selRange.start||
        snapshot.source.range.end!==selRange.end||snapshot.source.range.quote!==selRange.quote){
      throw new Error('预览或选区已变化，请重新比较候选内容');
     }
     const nextStart=MoyuSync.editorOffset(snapshot.body,selRange.start);
     const applied=await commitReviewedCandidate(snapshot,finalText);
     if(!sameScope())return;
     render();
     previewBox.hidden=true;selMenu.hidden=true;
     if(customInput)customInput.value='';
     if(applied.idempotent&&!applied.chapter)return toast('上次替换后正文又有改动，已保留最新版本。');
     const liveBody=document.querySelector('#chapterBody');
     if(liveBody){
      const nextEnd=nextStart+MoyuSync.editorText(finalText).length;
      liveBody.focus();
      try{liveBody.setSelectionRange(nextStart,nextEnd)}catch{}
     }
     if(applied.retainedEdit){
      if(aiDraft?.ai_run_id===snapshot.runId)authorRevealWorkbenchSection('workbenchCandidateSection');
      toast('已替换选中片段。另一页的手改候选已单独保留，请复制核对。');
     }else toast('已只替换选中片段，其余正文未动 ✓');
    }catch(err){
     selectionReceipt=snapshot?.pendingReceipt?snapshot:null;
     if(btn.isConnected){
      btn.disabled=false;
      btn.textContent=selectionReceipt?'核对采纳结果':'✓ 只替换选中内容';
      previewBox.querySelectorAll('[data-inline-sel-diff],[data-inline-sel-retry]').forEach(control=>control.disabled=!!selectionReceipt);
     }
     toast(selectionReceipt?'保存结果待核对。请点“核对采纳结果”，不会重复写入。':`替换失败：${err.message}`);
    }finally{release()}
   });
  }
 }catch(error){
  if(stopRequested&&!cancelSent)toast('已停止本次操作，如有已提交的任务请在「生成任务」中核对');
  if(sameScope()&&!ctrl.signal.aborted){
   setStatus('');
   if(previewBox)previewBox.hidden=true;
   toast(`局部改写失败：${error.message}`);
  }
 }finally{
  try{ctrl.abort()}catch{}
  authorReleasePrivateStream(ctrl);
 }
}

function authorBindPhase1Craft(){
 const body=document.querySelector('#chapterBody');
 authorSyncChapterGoalBar();
 authorSyncZenUi();
 document.querySelectorAll('[data-chapter-move]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorMoveChapterOrder(btn.dataset.chapterMove,Number(btn.dataset.dir));
 });
 document.querySelectorAll('[data-chapter-delete]').forEach(btn=>btn.onclick=e=>{
  e.stopPropagation();authorDeleteChapterToRecycle(btn.dataset.chapterDelete);
 });
 document.querySelectorAll('[data-studio-recycle-bin]').forEach(btn=>btn.onclick=()=>authorOpenRecycleBinModal());
 const briefStrip=document.querySelector('#studioChapterBriefStrip');
 if(briefStrip){
  briefStrip.querySelectorAll('[data-brief-f]').forEach(el=>{
   el.addEventListener('input',()=>{
    const c=chapter();if(!c)return;
    const f=el.dataset.briefF;
    c[f]=el.value;
    const mirrorId={chapter_goal:'#chapterGoal',scene_plan:'#chapterScenePlan',hook:'#chapterHook'}[f];
    const mirrorEl=mirrorId?document.querySelector(mirrorId):null;
    if(mirrorEl&&mirrorEl.value!==el.value)mirrorEl.value=el.value;
    if(f==='chapter_goal'){
     const txtEl=briefStrip.querySelector('.studio-ch-brief-text');
     if(txtEl)txtEl.textContent=el.value.trim()||'尚未填写本章章纲';
    }
    save();
   });
  });
  briefStrip.querySelector('[data-brief-write-chapter]')?.addEventListener('click',e=>{
   e.preventDefault();e.stopPropagation();
   const c=chapter();if(!c)return;
   const parts=[];
   if(String(c.chapter_goal||'').trim())parts.push(`【本章核心目标】${String(c.chapter_goal).trim()}`);
   if(String(c.scene_plan||'').trim())parts.push(`【场景施工要点】${String(c.scene_plan).trim()}`);
   if(String(c.hook||'').trim())parts.push(`【章末断章钩子】${String(c.hook).trim()}`);
   const bodyNet=chapterNetCharacters(c);
   const prefix=bodyNet<80?'请严格按照以下本章章纲从头撰写本章正文，直接切入冲突场景、人物对话鲜活、章末落到断章钩子：':'请紧承当前正文末尾，严格按以下章纲继续推进本章未完成情节并收束到断章钩子：';
   const taskEl=document.querySelector('#aiTask');
   if(taskEl){taskEl.value='continue';taskEl.dispatchEvent(new Event('change',{bubbles:true}))}
   const instEl=document.querySelector('#aiInstruction');
   if(instEl)instEl.value=parts.length?`${prefix}\n${parts.join('\n')}`:prefix;
   if(!authorInExplicitResultsMode())globalThis.MoyuAgentChat?.ensureVisible?.();
   if(typeof generateAI==='function')generateAI();
  });
 }
 document.querySelector('[data-studio-zen-exit]')?.addEventListener('click',()=>authorSetZenMode(false));
 document.querySelector('#studioTypewriterToggle')?.addEventListener('change',e=>{
  if(!e.target.isConnected)return;
  try{MoyuStudioTypesetter.savePrefs({typewriterScroll:e.target.checked},true)}
  catch(error){e.target.checked=!!MoyuStudioTypesetter.readPrefs().typewriterScroll;return toast(error.message)}
  toast(e.target.checked?'已开启打字机居中滚动':'已关闭打字机居中滚动');
 });
 document.querySelector('[data-studio-chapter-goal]')?.addEventListener('click',event=>{
  if(!event.currentTarget.isConnected)return;
  const owner=requestedProject;
  let cur;
  try{cur=MoyuStudioTypesetter.getChapterGoal(owner,true)}catch(error){return toast(error.message)}
  const wrap=authorForm('设置单章目标字数',`<p class="modal-help">底部字数进度条将按此目标实时显示本章写作完成度。</p>
   <div class="studio-goal-presets">${[2000,3000,4000,5000].map(n=>`<button type="button" class="ghost-btn" data-ch-goal-preset="${n}">${n.toLocaleString()} 字</button>`).join('')}</div>
   <label>自定义单章目标（字）<input id="studioChGoalInput" type="number" min="300" max="50000" step="1" value="${cur}" required></label>`,async w=>{
   const val=Number(w.querySelector('#studioChGoalInput').value);
   if(!Number.isInteger(val)||val<300||val>50000)throw new Error('请输入 300 到 50,000 之间的整数字数。');
   const scope=currentWorkspace();
   const saved=await authorSaveWritingTool('chapter',w.querySelector('#studioChGoalInput'),
    ()=>MoyuStudioTypesetter.setChapterGoal(val,owner,cur));
   if(!w.isConnected||!isCurrentWorkspace(scope))return;
   authorSyncChapterGoalBar();toast(`单章目标字数已设为 ${saved.toLocaleString()} 字`);
  },'保存目标');
  wrap.querySelectorAll('[data-ch-goal-preset]').forEach(b=>b.onclick=()=>{wrap.querySelector('#studioChGoalInput').value=b.dataset.chGoalPreset});
 });
 document.querySelector('[data-studio-typeset]')?.addEventListener('click',()=>{
  if(!body)return;
  const formatted=MoyuStudioTypesetter.formatNovelBody(body.value);
  if(formatted===body.value)return toast('当前排版已经很整齐，无需调整');
  authorEditBody(formatted);
  toast('已完成中文小说排版（段首空两格 + 标点规范，可按 ⌘/Ctrl+Z 撤销）');
 });
 document.querySelector('[data-studio-copy-platform]')?.addEventListener('click',async()=>{
  const c=chapter();if(!c)return;
  const res=MoyuStudioPublisher.toPlatformPlainText(c,{includeTitle:false,indent:true});
  if(!res.text)return toast('当前章节还没有正文内容');
  await authorCopyText(res.text);
  toast(`已复制平台纯享投稿稿（${res.netChars.toLocaleString()} 字，${res.paragraphCount} 段，已自动段首空两格）`);
 });
 document.querySelector('[data-studio-toolkit]')?.addEventListener('click',()=>authorOpenToolkitModal('sensitive'));
 document.querySelector('[data-studio-voice-btn]')?.addEventListener('click',()=>{
  if(typeof authorOpenVoiceProfileModal==='function')authorOpenVoiceProfileModal();
 });
 if(body){
  let activeRange=null;
  let isDraggingSelection=false;
  const selMenu=authorEnsureFloatingSelectionMenu();
  const project=requestedProject,branch=state.branch_id||'main',id=activeChapter;
  selMenu._matchesEditor=()=>requestedProject===project&&(state.branch_id||'main')===branch&&activeChapter===id;
  const dockPill=document.querySelector('#studioDockSelectionPill');
  const syncDockSelectionPill=(range,net)=>{
   if(!dockPill)return;
   const instrEl=document.querySelector('#aiInstruction');
   if(range&&net>=2){
    const flatQuote=String(range.quote||'').replace(/\s+/g,' ').trim();
    const shortQ=flatQuote.length>22?`${flatQuote.slice(0,22)}…`:flatQuote;
    dockPill.hidden=false;
    dockPill.innerHTML=`<span class="studio-dock-sel-copy">✂️ 已选正文 <strong>${net}</strong> 字<em>“${esc(shortQ)}”</em>（只改选区，不动全文）</span>
     <div class="studio-dock-sel-actions">
      <button type="button" class="primary-btn studio-dock-sel-btn" data-dock-sel-inline>✏️ 原位改这段</button>
      <button type="button" class="ghost-btn studio-dock-sel-btn" data-dock-sel-polish>🎯 底部仅润色选区</button>
     </div>`;
    dockPill.querySelector('[data-dock-sel-inline]')?.addEventListener('click',()=>{
     if(!selMenu._activeRange)return toast('请先在正文中划选要改的句子或段落');
     if(typeof positionSelectionMenu==='function')positionSelectionMenu(body.selectionStart,body.selectionEnd);
     else selMenu.hidden=false;
     const inp=selMenu.querySelector('#studioSelCustomInput');
     if(inp){inp.focus();inp.select()}
    });
    dockPill.querySelector('[data-dock-sel-polish]')?.addEventListener('click',()=>{
     const taskEl=document.querySelector('#aiTask');
     if(taskEl){taskEl.value='polish';taskEl.dispatchEvent(new Event('change',{bubbles:true}))}
     if(instrEl){
      instrEl.placeholder=`输入修改要求，将只替换已选中的 ${net} 字（不动全文）`;
      instrEl.focus();
     }
     selMenu.hidden=true;
    });
   }else{
    dockPill.hidden=true;
    dockPill.innerHTML='';
    if(instrEl&&instrEl.placeholder.includes('将只替换已选中的')){
     instrEl.placeholder='给 AI 作者下达创作或修改指令';
    }
   }
  };
  const bindSelectionButtons=menuEl=>{
   if(!menuEl||menuEl.dataset.selBound==='1')return;
   menuEl.dataset.selBound='1';
   const runCustomFromInput=()=>{
    const range=menuEl._activeRange;
    if(!range)return toast('请先在正文中划选至少 2 个字');
    const inp=menuEl.querySelector('#studioSelCustomInput');
    authorRunSelectionAiAction('custom',range,inp?.value||'');
   };
   menuEl.querySelector('[data-sel-custom-go]')?.addEventListener('click',runCustomFromInput);
   menuEl.querySelector('#studioSelCustomInput')?.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&!e.shiftKey){
     e.preventDefault();
     runCustomFromInput();
    }
   });
   menuEl.querySelector('[data-sel-close]')?.addEventListener('click',()=>{
    const pv=menuEl.querySelector('#studioInlineSelectionPreview');
    if(pv)pv.hidden=true;
    menuEl.hidden=true;
   });
   menuEl.querySelectorAll('[data-sel-ai]').forEach(btn=>{
    btn.onclick=()=>{
     const range=menuEl._activeRange;
     if(!range)return toast('请先在正文中划选至少 2 个字');
     authorRunSelectionAiAction(btn.dataset.selAi,range);
    };
   });
  };
  bindSelectionButtons(selMenu);
  const positionSelectionMenu=(start,end)=>{
   const {rect,selTop,selBottom,selCenterX}=authorMeasureTextareaSelectionRect(body,start,end);
   if(selBottom<rect.top+8||selTop>rect.bottom-8){
    selMenu.hidden=true;return;
   }
   selMenu.hidden=false;
   const mw=selMenu.offsetWidth||480,mh=selMenu.offsetHeight||98;
   const vpMid=window.innerHeight*0.5;
   let minTop=58;
   document.querySelectorAll('.topbar, #studioCenterDraftHead.is-top-sticky:not([hidden])').forEach(el=>{
    const r=el.getBoundingClientRect?.();
    if(r&&r.height>0&&r.bottom>0&&r.bottom<vpMid){
     minTop=Math.max(minTop,Math.ceil(r.bottom)+6);
    }
   });
   const aboveTop=selTop-mh-8;
   const belowTop=selBottom+8;
   let top=aboveTop;
   if(aboveTop<minTop){
    top=(belowTop+mh<=window.innerHeight-10)?belowTop:Math.max(minTop,Math.min(window.innerHeight-mh-12,aboveTop));
   }
   const minLeft=Math.max(10,Math.min(window.innerWidth-mw-10,Math.floor(rect.left)));
   const maxLeft=Math.max(minLeft,Math.min(window.innerWidth-mw-10,Math.ceil(rect.right)-mw));
   const left=Math.max(minLeft,Math.min(maxLeft,selCenterX-mw/2));
   selMenu.style.top=`${Math.round(top)}px`;
   selMenu.style.left=`${Math.round(left)}px`;
  };
  // 编辑框把旧稿的 CRLF 显示成一个换行。先还原原稿位置，再按字符数给书库定位。
  const selectedSourceRange=(start,end)=>{
   const raw=chapter(id)?.body;
   if(typeof raw!=='string'||MoyuSync.editorText(raw)!==body.value)return null;
   const left=MoyuSync.sourceOffset(raw,start),right=MoyuSync.sourceOffset(raw,end);
   const quote=raw.slice(left,right),cpStart=MoyuSync.codepointOffset(raw,left);
   return {start:cpStart,end:cpStart+Array.from(quote).length,quote};
  };
  const syncSelectionMenu=()=>{
   if(isDraggingSelection||!body.isConnected||!selMenu.isConnected||!selMenu._matchesEditor()||view!=='editor')return;
   if(selMenu.contains(document.activeElement))return;
   const selBadge=selMenu.querySelector('#studioSelBadge');
   const selQuote=selMenu.querySelector('#studioSelQuote');
   const previewBox=selMenu.querySelector('#studioInlineSelectionPreview');
   const start=body.selectionStart,end=body.selectionEnd;
   const quote=body.value.slice(start,end);
   const net=MoyuStudioTypesetter.countNetChars(quote);
   activeRange=net>=2?selectedSourceRange(start,end):null;
   if(activeRange){
    selMenu._activeRange=activeRange;
    if(selBadge)selBadge.textContent=`✂️ 已选 ${net} 字`;
    if(selQuote){
     const flat=quote.replace(/\s+/g,' ').trim();
     selQuote.textContent=flat.length>18?`“${flat.slice(0,18)}…”`:`“${flat}”`;
     selQuote.title=flat.slice(0,180);
    }
    if(previewBox&&!previewBox.hidden&&previewBox.dataset.forStart!==String(activeRange.start))previewBox.hidden=true;
    syncDockSelectionPill(activeRange,net);
    positionSelectionMenu(start,end);
   }else{
    activeRange=null;selMenu._activeRange=null;
    if(previewBox)previewBox.hidden=true;
    selMenu.hidden=true;
    syncDockSelectionPill(null,0);
   }
  };
  body._syncDockSelectionPill=()=>{
   const selBadge=selMenu.querySelector('#studioSelBadge');
   const selQuote=selMenu.querySelector('#studioSelQuote');
   const previewBox=selMenu.querySelector('#studioInlineSelectionPreview');
   const start=body.selectionStart,end=body.selectionEnd;
   const quote=body.value.slice(start,end);
   const net=MoyuStudioTypesetter.countNetChars(quote);
   activeRange=net>=2?selectedSourceRange(start,end):null;
   if(activeRange){
    selMenu._activeRange=activeRange;
    if(selBadge)selBadge.textContent=`✂️ 已选 ${net} 字`;
    if(selQuote){
     const flat=quote.replace(/\s+/g,' ').trim();
     selQuote.textContent=flat.length>18?`“${flat.slice(0,18)}…”`:`“${flat}”`;
     selQuote.title=flat.slice(0,180);
    }
    if(previewBox&&!previewBox.hidden&&previewBox.dataset.forStart!==String(activeRange.start))previewBox.hidden=true;
    syncDockSelectionPill(activeRange,net);
   }else{
    activeRange=null;selMenu._activeRange=null;
    if(previewBox)previewBox.hidden=true;
    selMenu.hidden=true;
    syncDockSelectionPill(null,0);
   }
  };
  body.addEventListener('pointerdown',()=>{isDraggingSelection=true});
  body.addEventListener('pointerup',()=>{isDraggingSelection=false;requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('mouseup',()=>{isDraggingSelection=false;requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('select',()=>{if(!isDraggingSelection)requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('keyup',e=>{if(e.key==='Escape')return;requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('input',()=>{if(!selMenu.hidden||activeRange)requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('scroll',()=>{if(!selMenu.hidden&&activeRange&&!selMenu.contains(document.activeElement))requestAnimationFrame(syncSelectionMenu)});
  body.addEventListener('keydown',e=>{
   if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='k'){
    if(e.defaultPrevented||e.isComposing||e.keyCode===229||authorHasEditorDialog())return;
    const start=body.selectionStart,end=body.selectionEnd;
    if(end>start&&MoyuStudioTypesetter.countNetChars(body.value.slice(start,end))>=2){
     e.preventDefault();
     e.stopPropagation();
     isDraggingSelection=false;
     syncSelectionMenu();
     const inp=selMenu.querySelector('#studioSelCustomInput');
     if(inp){inp.focus();inp.select()}
    }
   }
  });
  document._studioSelActiveSync=()=>{
   if(isDraggingSelection){
    isDraggingSelection=false;
    requestAnimationFrame(syncSelectionMenu);
   }
  };
  if(!document._studioSelDismissBound){
   document._studioSelDismissBound=true;
   document.addEventListener('pointerup',()=>{document._studioSelActiveSync?.()});
   document.addEventListener('mouseup',()=>{document._studioSelActiveSync?.()});
   document.addEventListener('pointerdown',e=>{
    const menu=document.querySelector('#studioSelectionMenu');
    if(menu&&!menu.hidden&&!menu.contains(e.target)&&e.target.id!=='chapterBody'&&!e.target.closest?.('#studioDockSelectionPill')){
     const pv=menu.querySelector('#studioInlineSelectionPreview');
     if(pv)pv.hidden=true;
     menu.hidden=true;
    }
   });
   document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){
     const menu=document.querySelector('#studioSelectionMenu');
     if(menu&&!menu.hidden){
      const pv=menu.querySelector('#studioInlineSelectionPreview');
      if(pv)pv.hidden=true;
      menu.hidden=true;
     }
    }
   });
  }
  body.addEventListener('keydown',event=>{
   if(event.key==='Enter'&&!event.isComposing&&event.keyCode!==229&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey&&!event.altKey){
    if(MoyuStudioTypesetter.readPrefs().autoIndent){
     const pos=body.selectionStart;
     const lineStart=body.value.lastIndexOf('\n',pos-1)+1;
     const curLine=body.value.slice(lineStart,pos);
     if(curLine.startsWith('\u3000\u3000')){
      event.preventDefault();
      const next=body.value.slice(0,pos)+'\n\u3000\u3000'+body.value.slice(body.selectionEnd);
      authorEditBody(next);
      const nextPos=pos+3;
      body.setSelectionRange(nextPos,nextPos);
     }
    }
   }
  });
  body.addEventListener('input',()=>{
   if(MoyuStudioTypesetter.readPrefs().typewriterScroll){
    const before=body.value.slice(0,body.selectionStart);
    const lines=before.split('\n').length;
    const lh=parseFloat(getComputedStyle(body).lineHeight)||32;
    const targetTop=Math.max(0,lines*lh-body.clientHeight*0.45);
    body.scrollTop=targetTop;
   }
  });
 }
}
