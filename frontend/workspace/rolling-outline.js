'use strict';

// 分卷续写与滚动大纲。

let authorRollingOutlineClose=null;
let authorRollingCard=null;

// 回执丢失后仍要核对卷、顺序和实际内容，不能只凭编号认领另一窗口的章纲。
function authorRollingReceipt(data,progress){
 const {volId,blueprint,ext,version}=progress;
 const batch=bp=>bp?.volumes?.find(v=>v.id===volId)?.chapters?.slice(-ext.length);
 const expected=batch(blueprint),items=batch(data?.blueprint);
 if(!items||items.length!==ext.length||!items.every((item,i)=>{
  const plan=expected[i];
  return ['id','title','goal','pov','hook'].every(k=>item[k]===plan[k])&&
   item.scenes?.length===plan.scenes.length&&item.scenes.every((scene,j)=>
    ['id','title','goal','location','pov'].every(k=>scene[k]===plan.scenes[j][k]));
 }))return null;
 if(data.version===version+1&&items.every(item=>!item.chapter_id))return {synced:false};
 if(data.version===version+2&&items.every(item=>item.chapter_id))return {synced:true,items};
 return null;
}

// 自动归属由每章的实际章号决定。生成时返回的起始阶段仅用于展示。
function authorCheckRollingTarget(result,volumeId,stageId){
 if(volumeId&&result.volume_id&&result.volume_id!==volumeId)throw new Error('返回的分卷与选择不一致，未替换本次章纲。请重新核对分卷。');
 if(stageId&&result.active_stage?.id&&result.active_stage.id!==stageId)throw new Error('返回的阶段与选择不一致，请重新核对。');
}
async function authorRollingStagePresent(volumeId,stageId){
 const meta=await authorEnsureOutlineMetaReady({force:true});
 if(meta.scope!==authorOutlineScopeKey())return null;
 return (meta.stages_by_volume?.[volumeId]||[]).some(stage=>stage.id===stageId);
}
function authorRollingApplyLabel(progress,initial){
 if(progress.missingStage)return '改为按章号归属并同步';
 return progress.sent?'核对并继续同步':initial;
}

// 补充资料只新建。上次有可能已写入时先查回，任何后续人工修改均保留。
async function authorSaveRollingDetails(progress,headers,locked){
 const items=progress.ext.map((row,i)=>({...row,stage_id:progress.automatic?'':row.stage_id,chapter_id:progress.items[i].chapter_id}));
 const matches=(row,goal)=>row&&['volume_id','plan_id','chapter_id','stage_id','conflict_beat'].every(k=>row[k]===goal[k])&&
  MoyuSync.equal(row.featured_entities,goal.featured_entities);
 let pending=items;
 if(progress.detailsSent){
  const remote=await authorJSON('/api/studio/outline/meta',{headers});
  if(!locked())throw new Error('请回到原书核对补充资料。');
  const existing=remote?.chapter_plan_exts;
  if(!existing)throw new Error('补充资料读取失败，请重试。');
  pending=items.filter(item=>{
   const row=existing[item.plan_id];
   if(!row)return true;
   if(!matches(row,item))throw new Error('补充资料已有其他修改，未覆盖。请打开章纲核对。');
   return false;
  });
 }
 if(!pending.length)return;
 progress.detailsSent=true;
 const details=await authorJSON('/api/studio/outline/chapter-ext',{
  method:'POST',headers,body:JSON.stringify({items:pending.map(row=>({...row,expected_ext:null}))})
 });
 if(!locked())throw new Error('请回到原书核对补充资料。');
 if(details?.ok!==true||!pending.every(item=>matches(details.items?.find(row=>row.plan_id===item.plan_id),item)))
  throw new Error('章纲补充资料尚未确认。');
}

// 续排分三次落库。每次都核对最初的作品和分支，重试时只继续未完成的步骤。
async function authorSaveRollingPlans(scope,active,plans,volumeId,stageId,progress){
 const current=()=>isCurrentWorkspace(scope)&&active();
 const ready=()=>current()&&!authorBlueprintDirty&&!authorBlueprintPromise&&!authorBlueprintConflict;
 function check(){
  if(!current())throw new Error('作品或版本已切换，请回到原书核对大纲。');
  if(!ready()||authorBlueprintLocked())throw new Error('请先保存或合并当前规划，再同步章纲。');
 }
 check();
 const headers={'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch};
 const cur=await authorJSON('/api/blueprint',{headers});
 check();
 if(!Number.isInteger(cur?.version)||!Array.isArray(cur.blueprint?.volumes))throw new Error('未读到完整的大纲，请刷新后再试。');
 const volumes=MoyuSync.copy(cur.blueprint.volumes);
 const signature=JSON.stringify([volumeId,stageId,plans]);
 if(progress.sent&&progress.signature!==signature)throw new Error('上次提交后章纲已有改动，请在大纲中核对已保存的内容。');
 if(!progress.sent){
  let target=volumeId?volumes.find(v=>v.id===volumeId):volumes.at(-1);
  if(!target&&volumeId)throw new Error('原分卷已经移除，请重新选择分卷。');
  if(!target){
   target={id:'vol_roll_'+crypto.randomUUID(),title:'第 1 卷',summary:state.project?.summary||'',chapters:[]};
   volumes.push(target);
  }
  // 首次写入前再读一次，防止另一窗口已删阶段，此处却先写了大纲和章节。
  if(stageId&&!progress.automatic){
   const present=await authorRollingStagePresent(target.id,stageId);
   check();
   if(present===null)throw new Error('阶段资料暂时无法核对，未写入。请重试。');
   if(!present){
    progress.missingStage=true;
    throw new Error('所选阶段已移除，尚未写入。可改选自动按章号归属。');
   }
  }
  const ext=[];
  for(const ch of plans){
   const id=ch.id||'ch_roll_'+crypto.randomUUID();
   if(volumes.some(v=>v.chapters.some(c=>c.id===id)))throw new Error('已有同一章纲，请先核对大纲，避免重复追加。');
   target.chapters.push({
    id,title:String(ch.title||'新章节').trim(),
    goal:[ch.goal||'',ch.conflict_beat?`【核心节拍】${ch.conflict_beat}`:''].filter(Boolean).join('\n'),
    pov:String(ch.pov||'').trim(),hook:String(ch.hook||'').trim(),
    scenes:(Array.isArray(ch.scenes)?ch.scenes:[]).map(sc=>({
     id:sc.id||'sc_roll_'+crypto.randomUUID(),title:String(sc.title||'场景').trim(),goal:String(sc.goal||'').trim(),
     location:String(sc.location||'').trim(),pov:String(sc.pov||ch.pov||'').trim()
    }))
   });
   const characters=Array.isArray(ch.featured_characters)?ch.featured_characters:[];
   const featured=[...new Set(characters.map(x=>Array.from(String(x||'').trim()).slice(0,80).join('').trim()).filter(Boolean))].slice(0,24);
   ext.push({plan_id:id,volume_id:target.id,stage_id:stageId,featured_entities:featured,
    conflict_beat:Array.from(String(ch.conflict_beat||'').trim()).slice(0,1200).join('')});
  }
  Object.assign(progress,{signature,ext,volId:target.id,volumeTitle:target.title,version:cur.version,
   blueprint:{...cur.blueprint,volumes}});
 }
 const locked=()=>ready()&&authorBlueprintApply===scope;
 authorBeginBlueprintApply(scope);
 try{
  let saved=cur;
  if(!progress.sent||cur.version===progress.version){
   saved=await durableOperation('/api/blueprint','PUT',
    {blueprint:progress.blueprint,expected_version:progress.version},locked,()=>{progress.saved=true},()=>{progress.sent=true});
   if(!locked())throw new Error('操作期间规划已变化，请重新核对。');
  }
  let receipt=authorRollingReceipt(saved,progress);
  if(!receipt)throw new Error('大纲已变化或保存结果不完整，请先核对已有章节，未重复追加。');
  progress.saved=true;
  authorReceiveBlueprint(saved);
  if(!receipt.synced){
   const request={expected_version:progress.version+1,append_volume_id:progress.volId,
    append_plan_ids:progress.ext.map(item=>item.plan_id)};
   const done=await durableOperation('/api/blueprint/materialize','POST',request,locked);
   if(!locked())throw new Error('操作期间规划已变化，请重新核对。');
   receipt=authorRollingReceipt(done,progress);
   if(!receipt?.synced)throw new Error('章节目录同步结果尚未确认。');
   authorReceiveBlueprint(done);
  }
  progress.synced=true;
  progress.items=receipt.items;
  if(!locked())throw new Error('操作期间规划已变化，请重新核对。');
  await authorSaveRollingDetails(progress,headers,locked);
  await authorEnsureOutlineMetaReady({force:true});
  return current()?progress.volumeTitle:null;
 }catch(error){
  if(!current())return;
  if(progress.synced){
   // 三步之间也可能删掉阶段。只有作者明确改用自动归属后，才按原回执补齐余下资料。
   if(stageId&&!progress.automatic){
    const present=await authorRollingStagePresent(progress.volId,stageId);
    if(!current())return;
    if(present===false){
     progress.missingStage=true;
     throw new Error('章纲和目录已保存，原阶段已移除。改为按章号归属仅补齐资料，不会再次添加章节。');
    }
   }
   throw new Error(`已保存章纲和目录，补充资料未确认。${error.message}`);
  }
  if(progress.saved)throw new Error(`章纲已保存，目录尚未确认。${error.message} 请先核对再继续同步。`);
  if(!error.receiptUnknown&&cur.version===progress.version)progress.sent=false;
  throw error;
 }finally{authorEndBlueprintApply(scope)}
}

function authorRunRollingOutlineInChat({volumeId='',stageId=''}={}){
 if(!globalThis.MoyuAgentChat?.upsertActivity)return false;
 const actId='studio-rolling-outline';
 const scope=currentWorkspace(),owner=scope.owner;
 if(authorRollingCard?.busy&&isCurrentWorkspace(authorRollingCard.scope)){
  toast('正在处理这次顺延，请稍候。');
  return true;
 }
 const card={scope,busy:false};
 authorRollingCard=card;
 const vols=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const savedSpec=MoyuStudioBookWizard.loadBookSpec(owner);
 const savedProf=authorProjectProfile(owner);
 const rollPlatformId=savedSpec?.platform||savedProf?.platform||'';
 const rollPlatMeta=MoyuStudioBookWizard.getPlatformMeta(rollPlatformId);
 const rollPresetId=savedProf?.preset_id||savedSpec?.presetId||(rollPlatMeta?.defaultPreset||'');
 let selectedVolId=volumeId||(vols.length?String(vols[vols.length-1].id||''):'');
 let selectedStageId=String(stageId||'');
 let count=3;
 let hint='';
 let generated=[],progress={};
 let modelUsed='';
 let rollSource='';
 let rollCatalog=authorConceptionCatalogCache||null;
 let busyText='';
 let errorText='';
 let applying=false;
 const sameScope=()=>authorRollingCard===card&&isCurrentWorkspace(scope);
 const volTitleNow=()=>((authorBlueprint?.volumes||[]).find(v=>v.id===selectedVolId)?.title)||'当前分卷';

 function syncCardInputs(cardEl){
  if(!cardEl)return;
  const hEl=cardEl.querySelector('[data-feed-roll-hint]');if(hEl)hint=hEl.value;
  cardEl.querySelectorAll('[data-feed-roll-ch]').forEach(box=>{
   const ch=generated[Number(box.dataset.feedRollCh)];if(!ch)return;
   const t=box.querySelector('[data-frc="title"]');if(t)ch.title=t.value;
   const g=box.querySelector('[data-frc="goal"]');if(g)ch.goal=g.value;
   const hk=box.querySelector('[data-frc="hook"]');if(hk)ch.hook=hk.value;
  });
 }

 function paintCard(){
  if(!sameScope())return;
  const st=busyText||applying?'running':(errorText?'error':'done');
  const controlsHtml=`<div class="studio-feed-inline-bar">
   ${[3,5].map(n=>`<button type="button" class="studio-feed-inline-chip" data-feed-roll-count="${n}" aria-pressed="${count===n}" ${busyText||applying||progress.sent?'disabled':''}>顺延 ${n} 章</button>`).join('')}
  </div>
  <input class="studio-feed-inline-input" data-feed-roll-hint maxlength="400" value="${esc(hint)}" placeholder="可选：补充接下来的剧情走向（回车重新生成）" ${busyText||applying||progress.sent?'disabled':''}>`;
  const listHtml=generated.length?`<div class="studio-feed-inline-list">${generated.map((ch,idx)=>`<div class="studio-feed-inline-item" data-feed-roll-ch="${idx}">
   <div class="studio-feed-inline-item-head"><span>顺延第 ${idx+1} 章</span></div>
   <input class="studio-feed-inline-input" data-frc="title" value="${esc(ch.title||'')}" placeholder="章名">
   <textarea class="studio-feed-inline-textarea" data-frc="goal" rows="2" placeholder="核心冲突与推进目标">${escTextarea(ch.goal||'')}</textarea>
   <input class="studio-feed-inline-input" data-frc="hook" value="${esc(ch.hook||'')}" placeholder="章末断章钩子">
  </div>`).join('')}</div>`:'';
  const summaryText=busyText||(applying?'正在将新章纲写入大纲并同步章节目录…':(errorText||(generated.length?(rollSource==='ai'?`已紧承最新正文顺延生成 ${generated.length} 章章纲（可直接微调后一键写入「${volTitleNow()}」）：`:`已生成 ${generated.length} 章样板章纲（当前未连在线模型，可直接修改或连模重跑）：`):'准备顺延后续章纲…')));
  const actions=[];
  if(!busyText&&!applying){
   if(generated.length){
    actions.push({label:authorRollingApplyLabel(progress,`✓ 写入大纲并同步（+${generated.length} 章）`),primary:true,onClick:btn=>{void applyInChat(btn)}});
   }
   if(!progress.sent)actions.push({label:generated.length?`↻ 重新生成 ${count} 章`:`✨ 开始生成下 ${count} 章`,primary:!generated.length,onClick:()=>{void runGen()}});
  }
  globalThis.MoyuAgentChat.upsertActivity({
   id:actId,kind:'rolling',status:st,attachFinishedTrace:st==='done',
   title:`✨ 顺延后续章纲 · ${volTitleNow()}`,
   model:modelUsed,
   summary:summaryText,
   html:`${controlsHtml}${listHtml}`,
   actions,
   onMount:cardEl=>{
    for(const field of cardEl.querySelectorAll('[data-frc]'))field.readOnly=!!(applying||progress.sent);
    cardEl.querySelectorAll('[data-feed-roll-count]').forEach(b=>b.onclick=()=>{
     syncCardInputs(cardEl);count=Number(b.dataset.feedRollCount)||3;void runGen();
    });
    const hInput=cardEl.querySelector('[data-feed-roll-hint]');
    if(hInput){
     hInput.value=hint;
     hInput.addEventListener('input',()=>{hint=hInput.value});
     hInput.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();syncCardInputs(cardEl);void runGen()}});
    }
    cardEl.querySelectorAll('[data-feed-roll-ch]').forEach(box=>{
     const ch=generated[Number(box.dataset.feedRollCh)];if(!ch)return;
     for(const field of box.querySelectorAll('[data-frc]'))field.value=ch[field.dataset.frc]||'';
     box.querySelector('[data-frc="title"]')?.addEventListener('input',e=>{ch.title=e.target.value});
     box.querySelector('[data-frc="goal"]')?.addEventListener('input',e=>{ch.goal=e.target.value});
     box.querySelector('[data-frc="hook"]')?.addEventListener('input',e=>{ch.hook=e.target.value});
    });
   }
  });
 }

 async function runGen(){
  if(!sameScope()||busyText||applying||card.busy||progress.sent)return;
  card.busy=true;
  try{await generateInChat()}finally{card.busy=false}
 }
 async function generateInChat(){
  errorText='';
  busyText=`正在紧承最新正文与设定，顺延生成下 ${count} 章章纲…`;
  paintCard();
  if(backendOnline&&typeof syncBackend==='function'){
   const ok=await syncBackend().catch(()=>false);
   if(!sameScope())return;
   if(!ok){busyText='';errorText='请先保存当前正文草稿后再顺延生成章纲';paintCard();return}
  }
  if(backendOnline&&!rollCatalog){try{rollCatalog=await authorFetchConceptionCatalog(true,rollPlatformId||'fanqie')}catch{}}
  if(!sameScope())return;
  if(backendOnline&&!authorConceptionModelReady(rollCatalog)&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!sameScope())return;
  const rollReady=authorConceptionModelReady(rollCatalog);
  try{
   const res=await authorJSON('/api/studio/conception/chapters',{
    method:'POST',headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch},
    body:JSON.stringify({
     mode:'rolling',count,volume_id:selectedVolId,stage_id:selectedStageId,refinement_note:hint,
     current_chapters:null,from_chapter_index:0,
     spec:savedSpec||{platform:rollPlatformId,channel:savedProf?.channel||'',genre:state.project?.genre||'',tropes:Array.isArray(savedProf?.tags)?savedProf.tags:[]},
     preset_id:rollPresetId,force_offline:!rollReady
    })
   });
   if(!sameScope())return;
   authorCheckRollingTarget(res,selectedVolId,selectedStageId);
   generated=Array.isArray(res.chapters)?res.chapters:[];progress={};
   if(res.volume_id)selectedVolId=res.volume_id;
   modelUsed=res.model_used||'';
   rollSource=res.source||'';
   busyText='';paintCard();
  }catch(err){
   if(sameScope()){busyText='';errorText=err.message||'顺延生成失败';paintCard()}
  }
 }

 async function applyInChat(button){
  if(!sameScope()||card.busy||busyText||applying||!generated.length)return;
  if(!backendOnline)return toast('请先连接本机服务后再写入大纲');
  // 有些键盘或辅助操作触发按钮后焦点仍在输入框，需先收齐实际值，再切到只读。
  const form=button.closest('[data-studio-activity]');
  if(form&&!progress.sent)syncCardInputs(form);
  if(form?.contains(document.activeElement))document.activeElement.blur();
  if(progress.missingStage){progress.automatic=true;progress.missingStage=false}
  card.busy=true;applying=true;errorText='';paintCard();
  try{
   const title=await authorSaveRollingPlans(scope,sameScope,generated,selectedVolId,
    selectedStageId,progress);
   if(!sameScope())return;
   const addedCount=generated.length;
   generated=[];applying=false;
   globalThis.MoyuAgentChat.upsertActivity({
    id:actId,kind:'rolling',status:'done',html:'',actions:[],onMount:null,
    title:`已顺延写入 ${addedCount} 章章纲`,model:modelUsed,
    summary:`已追加到「${title}」大纲并同步建立章节目录。`
   });
   authorSelectLibraryTab('outline');
   render();
   toast(`已新增 ${addedCount} 章章纲并同步到章节目录。`);
  }catch(err){
   if(sameScope()){applying=false;errorText=err.message||'写入失败';paintCard()}
  }finally{card.busy=false}
 }

 globalThis.MoyuAgentChat.ensureVisible({forceChat:true});
 void authorEnsureOutlineMetaReady().catch(()=>{});
 void runGen();
 return true;
}

function authorOpenRollingOutlineModal({volumeId='',stageId=''}={}){
 if(authorRunRollingOutlineInChat({volumeId,stageId}))return;
 authorRollingOutlineClose?.();
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const vols=Array.isArray(authorBlueprint?.volumes)?authorBlueprint.volumes:[];
 const savedSpec=MoyuStudioBookWizard.loadBookSpec(requestedProject);
 const savedProf=authorProjectProfile(requestedProject);
 const rollPlatformId=savedSpec?.platform||savedProf?.platform||'';
 const rollPlatMeta=MoyuStudioBookWizard.getPlatformMeta(rollPlatformId);
 const rollPresetId=savedProf?.preset_id||savedSpec?.presetId||(rollPlatMeta?.defaultPreset||'');
 let selectedVolId=volumeId||(vols.length?String(vols[vols.length-1].id||''):'');
 let selectedStageId=String(stageId||'');
 let activeStageInfo=null;
 let count=3;
 let hint='';
 let generated=[],progress={};
 let modelUsed='';
 let rollSource='';
 let rollTelemetry=null;
 let rollCatalog=authorConceptionCatalogCache||null;
 let busyText='';
 let errorText='';
 const scope=currentWorkspace();
 const alive=()=>wrap.isConnected&&isCurrentWorkspace(scope);
 const onEsc=e=>{if(e.key==='Escape'&&!busyText&&!wrap.querySelector('.studio-wiz-inline-refine-pop'))close()};
 const close=()=>{document.removeEventListener('keydown',onEsc);if(authorRollingOutlineClose===close)authorRollingOutlineClose=null;wrap.remove()};
 authorRollingOutlineClose=close;
 document.addEventListener('keydown',onEsc);
 void authorEnsureOutlineMetaReady().then(refreshRollDetails);

 function syncDom(){
  const hEl=wrap.querySelector('#studioRollHint');if(hEl)hint=hEl.value;
  wrap.querySelectorAll('[data-roll-ch-idx]').forEach(card=>{
   const ch=generated[Number(card.dataset.rollChIdx)];if(!ch)return;
   for(const f of ['title','pov','goal','conflict_beat','hook']){
    const el=card.querySelector(`[data-rc-f="${f}"]`);if(el)ch[f]=el.value;
   }
  });
 }

 // 后台替换选项后，浏览器默认选中的第一项不能改写用户指定的卷或阶段。
 wrap.addEventListener('change',event=>{
  if(!alive()||busyText||progress.sent)return;
  const input=event.target;
  if(input.id==='studioRollVol'){
   if(input.value===selectedVolId)return;
   selectedVolId=input.value;selectedStageId='';
  }else if(input.id==='studioRollStage')selectedStageId=input.value;
  else return;
  activeStageInfo=null;
  const retry=progress.missingStage||progress.automatic;
  progress={};
  if(retry){syncDom();errorText='';renderModal()}
  else refreshRollDetails();
 });

 const rollRefineCtrl=authorCreateInlineRefineController({
  wrap,
  syncInputs:syncDom,
  getContext:()=>({
   title:state.project?.title||'',
   seed_idea:hint||state.project?.summary||'',
   spec:savedSpec||{platform:rollPlatformId,channel:savedProf?.channel||'',genre:state.project?.genre||'',tropes:Array.isArray(savedProf?.tags)?savedProf.tags:[]},
   preset_id:rollPresetId,
   chapters:generated
  }),
  readTarget:(btn,key,kind)=>{
   if(kind==='text'){
    const el=wrap.querySelector(btn.dataset.refineTarget||'');
    return el?{value:el.value}:null;
   }
   if(kind==='chapter'){
    const card=btn.closest('[data-roll-ch-idx]');
    const ch=generated[Number(card?.dataset.rollChIdx)];
    return ch?{object:ch}:null;
   }
   return null;
  },
  applyResult:(btn,key,kind,res)=>{
   if(kind==='text'){
    const el=wrap.querySelector(btn.dataset.refineTarget||'');
    if(!el)return [];
    el.value=String(res?.refined_text??'');
    return [el];
   }
   const obj=res?.refined_object;
   if(kind==='chapter'&&obj){
    const card=btn.closest('[data-roll-ch-idx]');
    const ch=generated[Number(card?.dataset.rollChIdx)];
    if(!card||!ch)return [];
    const touched=[];
    for(const f of ['title','pov','goal','conflict_beat','hook']){
     if(obj[f]!==undefined){ch[f]=String(obj[f]);const inp=card.querySelector(`[data-rc-f="${f}"]`);if(inp){inp.value=ch[f];touched.push(inp)}}
    }
    return touched;
   }
   return [];
  }
 });

 async function runGenerate({fromEdits=false,fromChapterIndex=0}={}){
  if(!alive()||busyText||progress.sent)return;
  syncDom();errorText='';
  busyText=fromEdits?'正在按你的手动改动重新顺延生成章纲…':'正在准备顺延生成后续章纲…';renderModal();
  if(backendOnline&&typeof syncBackend==='function'){
   const savedOk=await syncBackend().catch(()=>false);
   if(!alive())return;
   if(!savedOk){busyText='';errorText='请先保存当前正文草稿后再顺延生成后续章纲';renderModal();return}
  }
  if(backendOnline&&!authorConceptionModelReady(rollCatalog)&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive())return;
  const rollReady=authorConceptionModelReady(rollCatalog);
  busyText=rollReady
   ?(fromEdits?`AI 正在顺着你的手动改动重修后续 ${count} 章章纲…`:`AI 正在读取最新正文尾段与设定，滚动顺延生成下 ${count} 章章纲…`)
   :`正在按当前大纲与最新章节滚动生成下 ${count} 章章纲（离线预演）…`;
  renderModal();
  try{
   const res=await authorJSON('/api/studio/conception/chapters',{
    method:'POST',headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch},
    body:JSON.stringify({
     mode:'rolling',count,volume_id:selectedVolId,stage_id:selectedStageId,refinement_note:hint,
     current_chapters:(fromEdits||fromChapterIndex>0)&&generated.length?generated:null,
     from_chapter_index:fromChapterIndex,
     spec:savedSpec||{
      platform:rollPlatformId,
      channel:savedProf?.channel||'',
      genre:state.project?.genre||'',
      tropes:Array.isArray(savedProf?.tags)?savedProf.tags:[]
     },
     preset_id:rollPresetId,
     force_offline:!rollReady
    })
   });
   if(!alive())return;
   authorCheckRollingTarget(res,selectedVolId,selectedStageId);
   generated=Array.isArray(res.chapters)?res.chapters:[];progress={};
   if(res.volume_id)selectedVolId=res.volume_id;
   activeStageInfo=res.active_stage||null;
   modelUsed=res.model_used||'';
   rollSource=res.source||'';
   rollTelemetry=res.telemetry||null;
   busyText='';renderModal();
  }catch(err){if(alive()){busyText='';errorText=err.message;renderModal()}}
 }

 async function applyGenerated(){
  if(!alive()||busyText)return;
  if(!progress.sent)syncDom();
  if(!generated.length)return;
  if(!backendOnline)return toast('请先连接本机服务后再写入大纲');
  if(progress.missingStage){progress.automatic=true;progress.missingStage=false}
  errorText='';busyText='正在核对章纲并同步章节目录…';renderModal();
  try{
   await authorSaveRollingPlans(scope,alive,generated,selectedVolId,
    selectedStageId,progress);
   if(!alive())return;
   close();
   authorSelectLibraryTab('outline');
   render();
   toast(`已新增 ${generated.length} 章章纲并同步到章节目录。`);
  }catch(err){if(alive()){busyText='';errorText=err.message;renderModal()}}
 }

 // 模型或目录资料可能在作者按下按钮、组字或修改章名时才到。保留输入控件和原生点击。
 function refreshRollDetails(){
  if(!alive()||authorDeferControlRefresh(wrap,refreshRollDetails,()=>true))return;
  const rollReady=authorConceptionModelReady(rollCatalog);
  const rollShared=rollCatalog?.shared_models||authorSharedModelSummary||null;
  const canRollReuse=Boolean(!rollReady&&rollShared?.has_shared_models);
  const notice=wrap.querySelector('#rollModelOfflineNotice');
  notice.hidden=rollReady;
  const reuse=notice.querySelector('[data-roll-sync-shared]');
  reuse.hidden=!canRollReuse;
  const modelName=String(rollShared?.default_model||'在线模型');
  notice.querySelector('[data-roll-model-copy]').textContent=canRollReuse
   ?`检测到本机已有可用模型「${modelName}」，可一键直接复用！`
   :'未连接模型时将按内置样板顺延生成章纲，无法深度承接正文细节与伏笔。推荐先连接在线大模型以获得最佳效果！';
  if(!reuse.disabled)reuse.textContent=`⚡ 一键复用「${modelName.slice(0,18)}」`;

  const stages=authorOutlineMeta.stages_by_volume?.[selectedVolId]||[];
  const label=wrap.querySelector('[data-roll-stage-control]');
  label.hidden=!stages.length;
  let select=label.querySelector('select');
  if(stages.length){
   if(!select){
    select=document.createElement('select');
    select.id='studioRollStage';
    label.append(select);
   }
   const options=[['','自动按章号落位'],...stages.map(s=>[String(s.id),`${s.stage_name}（第${s.start_chapter}-${s.end_chapter}章）`])];
   if(select.length!==options.length||options.some(([value,text],i)=>select[i].value!==value||select[i].text!==text)){
    select.replaceChildren(...options.map(([value,text])=>new Option(text,value)));
   }
   select.value=stages.some(s=>s.id===selectedStageId)?selectedStageId:'';
   select.disabled=!!(busyText||progress.sent);
  }else select?.remove();
  const chosen=stages.find(s=>s.id===selectedStageId);
  const first=!selectedStageId&&generated.length?stages.find(s=>s.id===activeStageInfo?.id):null;
  const stPick=chosen||first;
  const banner=wrap.querySelector('[data-roll-stage-note]');
  banner.hidden=!stages.length;
  const snapTxt=stPick?.target_entity_snapshot?.[0]||'';
  const note=chosen?'指定阶段':first?'按各章实际章号归属，起始阶段':'按各章实际章号归属';
  banner.querySelector('span').innerHTML=stPick
   ?`🧭 ${note}：<strong>${esc(stPick.stage_name)}</strong>（第 ${esc(stPick.start_chapter)}–${esc(stPick.end_chapter)} 章${stPick.pacing_role?` · ${esc(stPick.pacing_role)}`:''}）${snapTxt?` ｜ 收束目标：${esc(snapTxt.slice(0,52))}`:''}`
   :`🧭 ${note}`;
 }
 function renderModal(){
  const rollTelSec=rollTelemetry?.latency_ms?`${(Number(rollTelemetry.latency_ms)/1000).toFixed(1)}s`:'';
  const rollTelReason=Number(rollTelemetry?.reasoning_tokens||0)>0?` · 思考 ${rollTelemetry.reasoning_tokens} tok`:'';
  const rollBadge=generated.length
   ?(rollSource==='ai'
    ?`<div class="studio-v33-step-banner"><span>🤖 由在线模型「${esc(modelUsed||rollTelemetry?.returned_model||'AI模型')}」实时顺延生成 ${generated.length} 章${rollTelSec?`（耗时 ${rollTelSec}${rollTelReason}）`:''}，可逐条微调后写入大纲。</span></div>`
    :`<div class="studio-v33-step-banner is-offline"><span>⚠️ 当前展示的是离线样板章纲（未调用在线模型），建议先连接或复用本机在线模型后再重新生成。</span></div>`)
   :'';
  wrap.innerHTML=`<div class="modal studio-wiz-modal studio-roll-modal">
   <div class="studio-wiz-head">
    <div>
     <h3>✨ 滚动顺延生成后续章纲${rollPlatMeta?` <span class="studio-v34-roll-plat-badge">${rollPlatMeta.icon} ${esc(rollPlatMeta.label)}</span>`:''}</h3>
     <p class="modal-help">自动读取你最近 3 章正文尾段、已确认设定与未回收伏笔${rollPlatMeta?`，按「${esc(rollPlatMeta.label)}」节奏标准`:''}顺着最新剧情长出接下来几章的可执行章纲。</p>
    </div>
    <button type="button" class="icon-btn" data-roll-close aria-label="关闭">×</button>
   </div>
   <div class="studio-wiz-body">
    <div id="rollModelOfflineNotice" class="studio-wiz-notice is-offline-warn" role="alert" hidden>
     <div class="studio-wiz-notice-copy">
      <strong>⚠️ 当前作品未连接 AI 模型，可能导致章纲生成效果有差异，推荐使用在线模型</strong>
      <p data-roll-model-copy></p>
     </div>
     <div class="studio-wiz-notice-actions">
      <button type="button" class="primary-btn studio-wiz-connect-btn" data-roll-sync-shared hidden></button>
      <button type="button" class="ghost-btn studio-wiz-connect-btn" data-roll-open-settings>🔌 去配置在线模型</button>
     </div>
    </div>
    ${rollBadge}
    <div class="studio-roll-controls">
     <div class="studio-v33-count-pick"><span>顺延章数：</span>${[3,5].map(n=>`<button type="button" class="studio-tpl-pill" data-roll-count="${n}" aria-pressed="${count===n}">续出 ${n} 章</button>`).join('')}</div>
     ${vols.length?`<label class="studio-roll-vol-select"><span>归入分卷</span><select id="studioRollVol">${vols.map(v=>`<option value="${esc(v.id)}" ${v.id===selectedVolId?'selected':''}>${esc(v.title)}</option>`).join('')}</select></label>`:''}
     <label class="studio-roll-vol-select" data-roll-stage-control hidden><span>对齐阶段</span></label>
    </div>
    <div class="studio-v33-step-banner" data-roll-stage-note hidden><span></span></div>
    <div class="studio-wiz-field">
     <span class="studio-wiz-field-head"><span>接下来想怎么发展？（可选，留空由 AI 顺着当前伏笔与正文尾段自然推进）</span>${authorRefineChipHtml('roll.hint','后续剧情走向想法',{stage:'rolling',target:'#studioRollHint',hideWhenEmpty:true})}</span>
     <div class="studio-bible-refine-bar">
      <input id="studioRollHint" maxlength="400" value="${esc(hint)}" placeholder="例如：主角带伤潜入地下黑市打探旧案，意外撞见失踪多年的师兄…">
      ${generated.length?`<button type="button" class="ghost-btn" data-roll-regen-edited ${busyText?'disabled':''}>🔄 按改动与意见重修</button>`:''}
     </div>
    </div>
    ${generated.length?`<div class="studio-v33-ch-list">${generated.map((ch,idx)=>`<article class="studio-v33-ch-card" data-roll-ch-idx="${idx}">
     <div class="studio-v49-ch-bar">
      <span class="studio-v49-ch-badge">顺延第 ${idx+1} 章</span>
      <div class="studio-wiz-sec-tools">
       ${authorRefineChipHtml(`roll.ch.${idx}.whole`,`顺延第 ${idx+1} 章整章`,{kind:'chapter',stage:'rolling',btnText:'✨ 微调本章'})}
       ${idx<generated.length-1?`<button type="button" class="ghost-btn studio-wiz-mini-btn" data-roll-regen-after="${idx}" ${busyText?'disabled':''}>↻ 顺延重算后续</button>`:''}
      </div>
     </div>
     <div class="studio-v33-ch-head">
      <div class="studio-wiz-field studio-v49-compact-field"><span class="studio-wiz-field-head"><span>章名</span>${authorRefineChipHtml(`roll.ch.${idx}.title`,`第 ${idx+1} 章章名`,{stage:'rolling',target:`[data-roll-ch-idx="${idx}"] [data-rc-f="title"]`})}</span><input class="studio-v33-ch-title" data-rc-f="title" value="${esc(ch.title)}"></div>
      <div class="studio-wiz-field studio-v49-compact-field"><span class="studio-wiz-field-head"><span>视角</span></span><input class="studio-v33-ch-pov" data-rc-f="pov" value="${esc(ch.pov||'')}" placeholder="视角"></div>
     </div>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>📌 本章核心冲突目标</span>${authorRefineChipHtml(`roll.ch.${idx}.goal`,`第 ${idx+1} 章核心目标`,{stage:'rolling',target:`[data-roll-ch-idx="${idx}"] [data-rc-f="goal"]`})}</span><textarea data-rc-f="goal" rows="2">${escTextarea(ch.goal||'')}</textarea></label>
     <div class="studio-wiz-two-col">
      <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>🔥 爽点 / 压迫节拍</span>${authorRefineChipHtml(`roll.ch.${idx}.beat`,`第 ${idx+1} 章爽点节拍`,{stage:'rolling',target:`[data-roll-ch-idx="${idx}"] [data-rc-f="conflict_beat"]`})}</span><input data-rc-f="conflict_beat" value="${esc(ch.conflict_beat||'')}"></label>
      <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>🪝 章末断章钩子</span>${authorRefineChipHtml(`roll.ch.${idx}.hook`,`第 ${idx+1} 章断章钩子`,{stage:'rolling',target:`[data-roll-ch-idx="${idx}"] [data-rc-f="hook"]`})}</span><input data-rc-f="hook" value="${esc(ch.hook||'')}"></label>
     </div>
    </article>`).join('')}</div>`:`<div class="studio-v33-step-banner"><span>💡 点击下方「紧承最新正文生成章纲」，生成后可逐条微调再一键写入大纲和章节目录${modelUsed?` · ${esc(modelUsed)}`:''}。</span></div>`}
    ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}
    ${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}
   </div>
   <div class="modal-actions">
    ${!generated.length?'<button type="button" class="ghost-btn" data-roll-close>取消</button>':''}
    <button type="button" class="${generated.length?'ghost-btn':'primary-btn'}" data-roll-gen ${busyText||progress.sent?'disabled':''}>${generated.length?'↻ 重新顺延生成':`✨ 紧承最新正文生成下 ${count} 章章纲`}</button>
    ${generated.length?`<button type="button" class="primary-btn" data-roll-apply ${busyText?'disabled':''}>${authorRollingApplyLabel(progress,`✓ 写入大纲并同步章节目录（+${generated.length} 章）`)}</button>`:''}
   </div>
  </div>`;
  refreshRollDetails();
  for(const el of wrap.querySelectorAll('input,textarea,select,button')){
   if((busyText||progress.sent)&&!el.matches('[data-roll-close],[data-roll-apply],[data-roll-gen]'))el.disabled=true;
  }
  wrap.querySelectorAll('[data-roll-close]').forEach(b=>b.onclick=close);
  wrap.querySelectorAll('[data-roll-open-settings]').forEach(b=>b.onclick=()=>{close();authorOpenWorkspaceSettings()});
  wrap.querySelector('[data-roll-sync-shared]')?.addEventListener('click',async e=>{
   const btn=e.currentTarget;btn.disabled=true;btn.textContent='正在复用本机模型…';
   const synced=await authorSyncSharedModelsToProject({targetProjectId:requestedProject,overwrite:false,silent:false});
   if(!alive())return;
   if(synced?.synced){try{rollCatalog=await authorFetchConceptionCatalog(true,rollPlatformId||'fanqie')}catch{}}
   if(!alive()||!btn.isConnected)return;
   btn.disabled=!!(busyText||progress.sent);refreshRollDetails();
  });
  wrap.querySelectorAll('[data-roll-count]').forEach(b=>b.onclick=()=>{syncDom();count=Number(b.dataset.rollCount)||3;renderModal()});
  wrap.querySelector('[data-roll-gen]')?.addEventListener('click',()=>runGenerate({fromEdits:false}));
  wrap.querySelector('[data-roll-regen-edited]')?.addEventListener('click',()=>runGenerate({fromEdits:true}));
  wrap.querySelector('#studioRollHint')?.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();runGenerate({fromEdits:generated.length>0})}});
  wrap.querySelectorAll('[data-roll-regen-after]').forEach(b=>b.onclick=()=>runGenerate({fromEdits:true,fromChapterIndex:Number(b.dataset.rollRegenAfter||0)+1}));
  wrap.querySelector('[data-roll-apply]')?.addEventListener('click',applyGenerated);
  rollRefineCtrl.bind();
 }
 document.body.append(wrap);renderModal();
 if(backendOnline&&location.protocol!=='file:'){
  // 章纲目录可能先确认规划模型可用。不要等另一次状态读完才收起离线提示。
  const updateModel=cat=>{
   if(!alive())return;
   if(cat)rollCatalog=cat;
   if(!busyText&&!generated.length)refreshRollDetails();
  };
  if(typeof loadAIStatus==='function')void loadAIStatus().then(()=>updateModel()).catch(()=>{});
  void authorFetchConceptionCatalog(true,rollPlatformId||'fanqie').then(updateModel).catch(()=>{});
 }
}
