'use strict';

// 候选双稿比较。

function authorOpenABCompareModal({mode='chapter',range=null,chapterObj=null,onApplied=null}={}){
 const target=chapterObj||chapter();
 if(!target)return toast('请先选择章节');
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const stateAB={
  running:false,
  a:{status:'idle',text:'',draft:null,error:'',cliches:0},
  b:{status:'idle',text:'',draft:null,error:'',cliches:0}
 };
 wrap.innerHTML=`<div class="modal studio-ab-modal" id="studioABCompareModal">
  <div class="studio-wiz-head"><div><h3>🎲 双版本抽卡 PK（A 版 vs B 版）</h3><p class="modal-help">${mode==='selection'?`针对所选片段（${MoyuStudioTypesetter.countNetChars(range?.quote||'')} 字）生成两种截然不同的改写风格供你并排挑选。`:`针对《${esc(target.title)}》同时生成「强冲突快节奏」与「细腻氛围潜台词」两版草稿供你挑优采纳。`}</p></div><button type="button" class="icon-btn" data-close aria-label="关闭双版本对比">×</button></div>
  <div class="studio-ab-controls"><input id="studioABNote" type="text" placeholder="可选：补充本轮双版共同必须发生的剧情要点…" maxlength="220"><button type="button" class="primary-btn" data-ab-start>🚀 生成 A / B 两版对比</button></div>
  <div class="studio-ab-grid" id="studioABGrid"></div>
 </div>`;
 document.body.append(wrap);
 let disposed=false;
 const opPid=requestedProject,opBid=state.branch_id||'main';
 const abControllers=new Set();
 const workspace=currentWorkspace();
 const abAlive=()=>!disposed&&wrap.isConnected&&isCurrentWorkspace(workspace)&&activeChapter===target.id;
 const close=()=>{
  disposed=true;
  for(const c of abControllers){try{c.abort()}catch{}authorReleasePrivateStream(c)}
  abControllers.clear();
  wrap.remove();
 };
 wrap.querySelector('[data-close]').onclick=close;

 const grid=wrap.querySelector('#studioABGrid');
 // 另一稿的流式文字会改变弹窗高度，完成或失败时还会重建两列。保留正在操作的有效版本。
 const deferAB=refresh=>authorDeferControlRefresh(grid,refresh,button=>!!stateAB[button.dataset.abPick]?.draft);
 function renderAB(){
  if(disposed||deferAB(renderAB))return;
  const cards=[
   ['a','🔥 A 版 · 强冲突快节奏','节奏凌厉、动作密集、台词锋利、强悬念推进'],
   ['b','🌙 B 版 · 细腻氛围与潜台词','重五感沉浸、人物微表情与暗涌情绪、克制有留白']
  ];
  grid.innerHTML=cards.map(([k,title,desc])=>{
   const item=stateAB[k];
   const chars=MoyuStudioTypesetter.countNetChars(item.text);
   return `<article class="studio-ab-col" data-ab-col="${k}">
    <div class="studio-ab-col-head"><strong>${title}</strong><span class="studio-ab-stat">${item.status==='running'?'生成中…':item.status==='done'?`${chars} 字 · AI套话 ${item.cliches} 处`:item.status==='error'?'生成失败':'待生成'}</span></div>
    <p class="studio-ab-desc">${desc}</p>
    <div class="studio-ab-text" data-ab-body="${k}">${item.text?esc(item.text):'<span class="workbench-empty">点击上方「生成 A / B 两版对比」开始抽卡…</span>'}</div>
    ${item.error?`<p class="form-error">${esc(item.error)}</p>`:''}
    <div class="studio-ab-foot"><button type="button" class="primary-btn" data-ab-pick="${k}" ${!item.draft?'disabled':''}>✓ 选用 ${k.toUpperCase()} 版进入红绿采纳</button></div>
   </article>`;
  }).join('');
  grid.querySelectorAll('[data-ab-pick]').forEach(btn=>btn.onclick=()=>{
   const chosen=stateAB[btn.dataset.abPick]?.draft;
   if(!chosen)return;
   close();
   selectWorkspaceChapter(target.id);
   if(!setCurrentCandidate(chosen))return;
   if(typeof showCandidateDifference==='function'){
    showCandidateDifference(chosen,{onApplied:info=>{if(typeof onApplied==='function')onApplied(info);toast(`已采用 ${btn.dataset.abPick.toUpperCase()} 版正文`)}});
   }else{displayCandidate(chosen);authorRevealWorkbenchSection('workbenchCandidateSection')}
  });
 }
 async function runOneVariant(key,styleInstruction){
  const item=stateAB[key];
  item.status='running';item.text='';item.error='';item.draft=null;renderAB();
  try{
   if(!backendOnline)throw new Error('请先连接本机服务');
   if(!await syncBackend())throw new Error('请先保存当前草稿');
   if(!abAlive())return;
   const fresh=chapter(target.id);
   if(!fresh||fresh.body!==target.body)throw new Error('正文已变化，请重新打开双版本比较');
   const bodyText=String(fresh.body||'');
   const chars=Array.from(bodyText);
   const isSel=mode==='selection'&&range;
   const source={
    project_id:requestedProject,branch_id:state.branch_id||'main',chapter_id:fresh.id,
    source_revision_id:fresh.revision_id,source_body_hash:await sha256(bodyText),
    range:isSel?{start:range.start,end:range.end,quote:range.quote}:{start:chars.length,end:chars.length,quote:''},
    mode:isSel?'replace':'append'
   };
   const voice=(!backendOnline&&typeof MoyuStudioVoiceProfile!=='undefined')?MoyuStudioVoiceProfile.buildStyleDirective(undefined,{task:isSel?'polish':'continue'}):'';
   const note=wrap.querySelector('#studioABNote')?.value?.trim()||'';
   const instruction=`${styleInstruction}${note?'\n作者补充要点：'+note:''}${voice?'\n'+voice:''}`.slice(0,1950);
   const queued=await durableOperation('/api/ai/queue','POST',{
    task:isSel?'polish':'continue',chapter_id:fresh.id,instruction,source,
    material_controls:materialControls(),retrieval_profile:retrievalProfile(),reference_selections:[],
    stream:true,response_format:'text'
   },()=>abAlive()&&chapter(target.id)?.body===bodyText&&chapter(target.id)?.revision_id===source.source_revision_id);
   if(!abAlive())return;
   const job=queued.job||queued;
   if(!job?.id)throw new Error('未返回任务编号');
   const abCtrl=new AbortController();
   abControllers.add(abCtrl);authorTrackPrivateStream(abCtrl);
   reservePrivateStream(job.id,abCtrl);
   try{
    if(job.ai_run_id){
     (async()=>{
      try{
       const resp=await fetch(`/api/ai/runs/${encodeURIComponent(job.ai_run_id)}/stream`,{
        headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},signal:abCtrl.signal
       });
       if(!resp.ok||!resp.body)return;
       const reader=resp.body.getReader();const dec=new TextDecoder();let acc='',buf='',lastAbAt=0,dirtyAb=false,doneEv=false;
       const flushAb=()=>{
        if(!dirtyAb||!abAlive()||abCtrl.signal.aborted||deferAB(flushAb))return;
        dirtyAb=false;
        item.text=acc;
        const box=wrap.querySelector(`[data-ab-body="${key}"]`);
        if(box)box.textContent=acc;
       };
       try{
        while(abAlive()&&!doneEv){
         const {done,value}=await reader.read();if(done)break;
         if(!abAlive())break;
         buf+=dec.decode(value,{stream:true});const parts=buf.split(/\r?\n\r?\n/);buf=parts.pop()||'';
         for(const part of parts){
          const parsed=authorParsePrivateSSEBlock(part);
          if(parsed.done){doneEv=true;break}
          if(parsed.text){acc+=parsed.text;dirtyAb=true}
         }
         if(dirtyAb&&Date.now()-lastAbAt>=150){lastAbAt=Date.now();flushAb()}
        }
        if(!doneEv&&abAlive()){
         buf+=dec.decode();
         if(buf.trim()){
          for(const part of buf.split(/\r?\n\r?\n/)){
           const parsed=authorParsePrivateSSEBlock(part);
           if(parsed.done){doneEv=true;break}
           if(parsed.text){acc+=parsed.text;dirtyAb=true}
          }
         }
        }
        flushAb();
       }finally{
        reader.cancel().catch(()=>{});
       }
      }catch{}
     })();
    }
    let finished=null;
    for(let i=0;i<200;i++){
     if(!abAlive()||abCtrl.signal.aborted)return;
     const found=await authorJSON(`/api/ai/jobs/${encodeURIComponent(job.id)}`,{headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid}});
     if(found?.status==='success'){finished=found;break}
     if(found&&['failed','canceled','unknown'].includes(found.status))throw new Error(found.error||found.status);
     await new Promise(r=>{setTimeout(r,650)});
    }
    if(!abAlive())return;
    if(!finished)throw new Error('生成超时');
    const text=String(finished.result?.structured?.content||finished.result?.text||'').trim();
    rememberJobSource(finished.id,source);
    const draft=(typeof receiveCandidateJob==='function'?receiveCandidateJob(finished):null)||{
     ...(finished.result||{}),task:isSel?'polish':'continue',text,originalText:text,
     model:finished.model||aiStatus.model,ai_run_id:finished.ai_run_id,job_id:finished.id,
     source:finished.source||source,complete:true,decision:'pending',last_seq:1
    };
    storeWritingCandidate(draft);
    item.text=text;item.draft=draft;item.status='done';
    item.cliches=MoyuStudioVoiceProfile.scanCliches(text).total;
    renderAB();
   }finally{
    releasePrivateStream(job.id,abCtrl);
    try{abCtrl.abort()}catch{}
    abControllers.delete(abCtrl);authorReleasePrivateStream(abCtrl);
   }
  }catch(error){
   item.status='error';item.error=error.message;renderAB();
  }
 }
 wrap.querySelector('[data-ab-start]').onclick=async()=>{
  if(stateAB.running)return;
  stateAB.running=true;wrap.querySelector('[data-ab-start]').disabled=true;
  try{
   await runOneVariant('a','【版本A：强冲突外化推进】用高密度动作与正面交锋直接推进局势（保持长短句错落呼吸，不写成碎短句拍电报），每段有明确变化，结尾留下强钩子。');
   if(abAlive())await runOneVariant('b','【版本B：细腻氛围与潜台词】放慢镜头、深挖环境五感与人物潜台词、克制隐忍地展现暗流涌动，用动作和停顿代替心理总结。');
  }finally{
   stateAB.running=false;
   const btn=wrap.querySelector('[data-ab-start]');if(btn)btn.disabled=false;
  }
 };
 renderAB();
}
