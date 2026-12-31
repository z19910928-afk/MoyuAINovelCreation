'use strict';

// 中栏规划交互。

// 扩展数据的旧版服务会裁短长文本。提交前按同样的字符和条数上限拦截，保留完整手稿。
function authorOutlineInputIssue(host,removeIndex=null){
 const limits={
  studioPlanGoal:[5000],studioPlanHook:[5000],studioPlanPov:[500],
  studioStageNameInput:[160],studioStagePacingRole:[120],studioStageThinking:[4000],studioStageOverview:[6000],studioStageSnapshot:[240,20],
  studioPlanBeat:[1200],studioPlanMetrics:[600],studioPlanEntities:[80,24],
  studioVolMainTarget:[4000],studioVolClimaxGoal:[2000],studioVolEntitySnapshot:[240,20],studioVolRollingRecap:[6000],
  studioVolCommonSense:[140,8],studioVolTaboos:[140,8],studioVolCoreConflict:[600],studioVolEmotionalRhythm:[600],
  studioVolRules:[260,10],studioVolStyleBans:[240,8]
 };
 const sceneLimits={title:[500],location:[500],goal:[5000]};
 for(const el of host.querySelectorAll('input[id],textarea[id],[data-sc-f]')){
  if(removeIndex!==null&&el.closest('[data-scene-idx]')?.dataset.sceneIdx===String(removeIndex))continue;
  const limit=limits[el.id]||sceneLimits[el.dataset.scF];
  if(!limit)continue;
  const [size,count]=limit;
  const label=el.closest('label')?.querySelector('span')?.textContent||'当前输入';
  const rows=count?el.value.split(el.id==='studioPlanEntities'?/[、,，\n]+/:/\n+/).map(x=>x.trim()).filter(Boolean):[el.value.trim()];
  if(count&&rows.length>count)return `${label}最多 ${count} 条，请精简后保存`;
  if(rows.some(text=>Array.from(text).length>size))return `${label}${count?'每条':''}最多 ${size} 字，请精简后保存`;
 }
 const lines=authorParseBranchLinesText(host.querySelector('#studioVolBranchLines')?.value);
 if(lines.length>8)return '支线剧情最多 8 条，请精简后保存';
 if(lines.some(row=>Array.from(row.name).length>120||Array.from(row.overview).length>1200))
  return '每条支线的名称最多 120 字，概述最多 1200 字';
 return '';
}


async function authorMaterializeOnePlanAndOpen(volumeId,planId){
 if(!backendOnline)return toast('请先连接本机服务后再同步建章');
 const scope=currentWorkspace(),stillHere=currentNavigation(),target=authorCenterTarget;
 const edits=mutationSeq;
 const canOpen=()=>stillHere()&&target===authorCenterTarget&&edits===mutationSeq;
 try{
  if(authorBlueprintLocked()||authorBlueprintConflict)return toast('请先完成当前规划的保存或合并');
  if((authorBlueprintDirty||authorBlueprintPromise)&&!await authorSaveBlueprint())return;
  if(!canOpen())return;
  const baseline=authorBlueprintBase;
  // 建章返回的章节列表只是处理时的快照。按写入前的稿件合并书库最新版本，
  // 这样请求期间的手写修改会继续保持待保存状态，也会取得正确的版本号。
  const res=await durableOperation('/api/studio/outline/chapter-plan/materialize','POST',
   {volume_id:volumeId,plan_id:planId},canOpen);
  if(!isCurrentWorkspace(scope))return;
  if(res.blueprint&&(!Number.isInteger(res.blueprint_version)||res.blueprint_version>=authorBlueprintVersion)){
   const draft=authorBlueprintDirty?{blueprint:authorBlueprint,base:baseline}:null;
   authorReceiveBlueprint({blueprint:res.blueprint,version:res.blueprint_version??authorBlueprintVersion},draft);
  }
  if(!canOpen()||mergePending)return;
  if(!openWorkspaceChapter(res.chapter?.id))return toast('已提交建章，请刷新目录核对结果');
  render();
  toast(res.already_exists?'已打开对应正文章节':`已按章纲建章《${res.chapter?.title||''}》并进入正文写作`);
 }catch(err){if(stillHere())toast(`建章失败：${err.message}`)}
}

// 详情输入可以暂存，已送到书库但尚未收到结果的修改仍需询问作者。
let authorOutlineWrites=0;
registerWorkspaceExitCheck('outline-saving',()=>authorOutlineWrites>0);

function authorBindVolumeWorkspace(){
 const workspace=currentWorkspace(),navigation=currentNavigation(),target=authorCenterTarget;
 const here=()=>navigation()&&authorCenterTarget===target;
 // 表单里的未编辑字段也会随整条卷纲、章纲提交。收到新版后先重绘并恢复作者手改的字段。
 let formVersion=authorBlueprintVersion;
 const currentForm=host=>{
  if(!here()||!host.isConnected)return false;
  if(formVersion===authorBlueprintVersion)return true;
  if(authorBlueprintConflict)toast('规划有不同修改，请先合并后再保存');
  else{
   render();
   toast('另一处已更新规划，请核对本页草稿后再保存');
  }
  return false;
 };
 // 大纲、阶段和章纲会触发多次请求。后续写入必须仍属于最初的作品和这一版表单。
 const outlineRequest=async(path,options)=>{
  requireWorkspace(workspace);
  if(!here())throw new Error('已经离开原来的规划，请重新核对');
  let data;
  ++authorOutlineWrites;
  try{
   data=await authorJSON(path,{...options,headers:{
    'X-Moyu-Project':workspace.owner,'X-Moyu-Branch':workspace.branch
   }});
  }catch(error){
   if(isCurrentWorkspace(workspace)){authorExpireOutlineRequest();authorExpireOutline()}
   throw error;
  }finally{--authorOutlineWrites}
  requireWorkspace(workspace);
  // 使写入前已经发出的旧目录读取失效。
  authorExpireOutlineRequest();
  if(!here()){
   authorExpireOutline();
   throw new Error('原页面已关闭，请重新打开查看最新规划');
  }
  return data;
 };
 // 子编辑器接管保存键，输入法未确认和长按重复时也不能落到正文保存。
 const bindSaveKey=(host,save)=>host.addEventListener('keydown',event=>{
  if(event.defaultPrevented||!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='s')return;
  event.preventDefault();
  if(!event.repeat&&!event.isComposing&&event.keyCode!==229)void save();
 });
 const backFn=()=>{authorSetCenterTarget(null);render()};
 const loading=document.querySelector('[data-outline-loading]');
 if(loading){
  loading.querySelector('[data-outline-return]').onclick=()=>{if(here()&&loading.isConnected)backFn()};
  const retry=loading.querySelector('[data-outline-retry]');
  if(retry)retry.onclick=()=>{
   if(!here()||!loading.isConnected)return;
   if(!backendOnline)return toast('本机服务尚未连接，请稍后重试');
   void authorOpenCenterTarget(target);
  };
  return;
 }
 const bookHost=document.querySelector('#studioBookMasterWorkspace');
 if(bookHost){
  const scope=authorOutlineScopeKey();
  const active=()=>here()&&bookHost.isConnected&&scope===authorOutlineScopeKey()&&state.project.book_status!=='complete';
  const fields={studioMasterGenre:'genre',studioMasterTone:'tone',studioMasterPremise:'premise',
   studioMasterOutline:'outline',studioMasterContract:'contract'};
  bookHost.addEventListener('input',event=>{
   if(!active()||!authorBlueprint||!Object.hasOwn(fields,event.target.id))return;
   authorSetBlueprintField(fields[event.target.id],event.target.value);
   authorStageBlueprint();
  });
  bookHost.querySelector('[data-center-back-chapter]')?.addEventListener('click',backFn);
  bookHost.querySelector('[data-master-open-wizard]')?.addEventListener('click',()=>{
   const hasVol=Array.isArray(authorBlueprint?.volumes)&&authorBlueprint.volumes.length>0;
   authorOpenBookWizard({mode:hasVol?'extend':'new'});
  });
  const saveMaster=async()=>{
   if(!active())return;
   if(!await authorEnsureBlueprintReady()||!active())return;
   for(const [id,field] of Object.entries(fields)){
    const input=bookHost.querySelector('#'+id);
    if(input)authorSetBlueprintField(field,input.value.trim());
   }
   authorStageBlueprint();
   if(!await authorSaveBlueprint())return toast('保存全书总纲失败，请重试');
   if(!active())return;
   authorRefreshWorkbenchLibrary({keepScroll:true});
   toast('全书核心总纲已保存');
  };
  bookHost.querySelector('[data-master-save]')?.addEventListener('click',saveMaster);
  bindSaveKey(bookHost,saveMaster);
  return;
 }
 const stageHost=document.querySelector('#studioStageWorkspace');
 if(stageHost){
  const sid=stageHost.dataset.stageId,vid=stageHost.dataset.volumeId;
  stageHost.querySelector('[data-center-back-chapter]')?.addEventListener('click',backFn);
  stageHost.querySelector('[data-center-back-volume]')?.addEventListener('click',()=>authorOpenVolumeInCenter(vid));
  stageHost.querySelectorAll('[data-center-open-plan]').forEach(btn=>btn.onclick=()=>authorOpenCenterTarget({kind:'chapter_plan',volumeId:btn.dataset.centerVol||vid,planId:btn.dataset.centerOpenPlan},{ensureOutline:false}));
  stageHost.querySelector('[data-center-new-plan]')?.addEventListener('click',e=>void authorCreateAndOpenChapterPlan(e.currentTarget.dataset.centerNewPlan,e.currentTarget.dataset.defaultStage||''));
  stageHost.querySelector('[data-stage-roll-chapters]')?.addEventListener('click',async()=>{
   await authorEnsureBlueprintReady();if(!here())return;authorOpenRollingOutlineModal({volumeId:vid,stageId:sid});
  });
  const detail=authorDetailDrafts.bind(stageHost,'stage',vid,sid);
  let expectedStages=MoyuSync.copy(authorOutlineMeta.stages_by_volume?.[vid]||[]);
  let stageRevision=0,stageSaving=false;
  stageHost.addEventListener('input',()=>{stageRevision++});
  const saveStage=async({forAudit=false}={})=>{
   if(!here()||!stageHost.isConnected||stageSaving||state.project.book_status==='complete'||!backendOnline)return false;
   const revision=stageRevision;
   const stages=expectedStages.map(s=>({...s}));
   const cur=stages.find(s=>s.id===sid);
   if(!cur)return;
   cur.stage_name=stageHost.querySelector('#studioStageNameInput')?.value.trim()||cur.stage_name;
   cur.start_chapter=Math.max(1,Number(stageHost.querySelector('#studioStageStartCh')?.value)||cur.start_chapter);
   cur.end_chapter=Math.max(cur.start_chapter,Number(stageHost.querySelector('#studioStageEndCh')?.value)||cur.end_chapter);
   cur.pacing_role=stageHost.querySelector('#studioStagePacingRole')?.value.trim()||'';
   cur.analysis_thinking=stageHost.querySelector('#studioStageThinking')?.value.trim()||'';
   cur.overview=stageHost.querySelector('#studioStageOverview')?.value.trim()||'';
   cur.target_entity_snapshot=authorParseLinesArray(stageHost.querySelector('#studioStageSnapshot')?.value||'');
   const issue=authorOutlineInputIssue(stageHost);if(issue){toast(issue);return false}
   if(!detail.begin())return false;
   stageSaving=true;
   try{
    const res=await outlineRequest('/api/studio/outline/stages/save',{
     method:'POST',
     body:JSON.stringify({volume_id:vid,stages:[cur],replace_all:false,expected_stages:expectedStages})
    });
    if(!Array.isArray(res.stages)||!res.stages.some(st=>st.id===sid))throw new Error('未收到已保存的阶段');
    expectedStages=MoyuSync.copy(res.stages);
    authorAcceptStages(vid,res.stages);
    detail.finish(true);
    if(!stageHost.isConnected||revision!==stageRevision){
     toast('阶段有新的输入，请再次保存后再审稿');return false;
    }
    authorRefreshWorkbenchLibrary({keepScroll:true});
    if(!forAudit){render();toast('阶段故事线已保存')}
    return true;
   }catch(err){
    if(here())toast(`保存阶段失败：${err.message}`);
    return false;
   }finally{detail.finish(false);stageSaving=false}
  };
  stageHost.querySelector('[data-stage-save]')?.addEventListener('click',saveStage);
  bindSaveKey(stageHost,saveStage);
  stageHost.querySelector('[data-stage-audit]')?.addEventListener('click',async e=>{
   const btn=e.currentTarget;btn.disabled=true;btn.textContent='审稿中…';
   const curSt=(authorOutlineMeta.stages_by_volume?.[vid]||[]).find(s=>s.id===sid)||{};
   const stName=stageHost.querySelector('#studioStageNameInput')?.value.trim()||curSt.stage_name||'当前阶段';
   const stStart=Math.max(1,Number(stageHost.querySelector('#studioStageStartCh')?.value)||curSt.start_chapter||1);
   const stEnd=Math.max(stStart,Number(stageHost.querySelector('#studioStageEndCh')?.value)||curSt.end_chapter||stStart);
   const actId='studio-stage-audit';
   globalThis.MoyuAgentChat?.ensureVisible?.({forceChat:true});
   globalThis.MoyuAgentChat?.upsertActivity?.({
    id:actId,kind:'stage_audit',status:'running',
    title:`🔍 阶段结构审稿 · ${stName}`,
    summary:`正在核查第 ${stStart}–${stEnd} 章的节奏配速、防写穿边界与阶段末状态快照…`
   });
   try{
    if(!await saveStage({forAudit:true}))throw new Error('阶段尚未保存，本次没有发送审稿请求');
    const revision=stageRevision;
    const res=await outlineRequest('/api/studio/outline/stage/audit',{
     method:'POST',
     body:JSON.stringify({stage_id:sid})
    });
    await authorEnsureOutlineMetaReady({force:true});
    if(!here()||!stageHost.isConnected)return;
    if(revision!==stageRevision)return toast('审稿针对先前保存的版本，已保留后续输入，请重新核对');
    render();
    document.querySelector('.studio-stage-audit-box')?.scrollIntoView({block:'start',behavior:'instant'});
    const gateTxt=res?.stage?.review_gate==='pass'?'✅ 审稿通过（可直接展开章纲）':(res?.stage?.review_gate==='block'?'🚫 建议先修结构再展开':'⚠️ 建议微调后再展开');
    globalThis.MoyuAgentChat?.upsertActivity?.({
     id:actId,kind:'stage_audit',status:'done',attachFinishedTrace:true,
     title:`🔍 阶段结构审稿 · ${stName}`,
     model:res?.model_used||'',
     summary:`${gateTxt}。详细意见已同步显示在中间阶段审稿区。`,
     actions:[{label:'↙ 查看审稿详情',onClick:()=>document.querySelector('.studio-stage-audit-box')?.scrollIntoView({block:'start',behavior:'smooth'})}]
    });
    toast(res.source==='ai'?'AI 已完成本阶段结构审稿':'已完成本机阶段结构初检');
   }catch(err){
    if(!here())return;
    globalThis.MoyuAgentChat?.upsertActivity?.({
     id:actId,kind:'stage_audit',status:'error',
     title:`🔍 阶段结构审稿失败`,summary:err.message||'审稿未完成'
    });
    toast(`阶段审稿失败：${err.message}`);
   }
   finally{if(btn.isConnected){btn.disabled=false;btn.textContent='阶段结构审稿'}}
  });
  stageHost.querySelector('[data-stage-delete]')?.addEventListener('click',async()=>{
   if(!confirm('确认删除这个阶段故事线？（不会删除已生成的正文章节）'))return;
   try{
    await outlineRequest('/api/studio/outline/stages/delete',{method:'POST',body:JSON.stringify({
     stage_id:sid,expected_stage:expectedStages.find(stage=>stage.id===sid)??null
    })});
    await authorEnsureOutlineMetaReady({force:true});
    if(!here())return;
    detail.clear();
    await authorOpenVolumeInCenter(vid);
    toast('已删除该阶段');
   }catch(err){if(here())toast(`删除阶段失败：${err.message}`)}
  });
  return;
 }
 const planHost=document.querySelector('#studioChapterPlanWorkspace');
 if(planHost){
  const vid=planHost.dataset.volumeId,pidPlan=planHost.dataset.planId;
  planHost.querySelector('[data-center-back-chapter]')?.addEventListener('click',backFn);
  planHost.querySelector('[data-center-back-volume]')?.addEventListener('click',()=>authorOpenVolumeInCenter(vid));
  const planTitleInput=planHost.querySelector('#studioPlanTitleInput');
  const planNumBadge=planHost.querySelector('#studioPlanChNum');
  if(planTitleInput&&planNumBadge){
   planTitleInput.addEventListener('input',()=>{planNumBadge.hidden=authorHasChapterNumPrefix(planTitleInput.value)});
  }
  planHost.querySelectorAll('[data-volume-jump-chapter]').forEach(btn=>btn.onclick=()=>{
   const cid=btn.dataset.volumeJumpChapter;
   openWorkspaceChapter(cid);render();
  });
  const detail=authorDetailDrafts.bind(planHost,'plan',vid,pidPlan);
  if(planTitleInput&&planNumBadge)planNumBadge.hidden=authorHasChapterNumPrefix(planTitleInput.value);
  let expectedExt=MoyuSync.copy(authorOutlineMeta.chapter_plan_exts?.[pidPlan]??null);
  let planSaving=false,planRevision=0;
  planHost.addEventListener('input',()=>{planRevision++});
  const readScenesFromDom=pc=>{
   const byId=new Map((pc.scenes||[]).map(scene=>[scene.id,scene]));
   return [...planHost.querySelectorAll('.studio-scene-edit-card')].map((card,i)=>{
    const prior=byId.get(card.dataset.sceneId);
    return {
     ...prior,id:card.dataset.sceneId||`sc_${crypto.randomUUID().slice(0,10)}`,
     title:card.querySelector('[data-sc-f="title"]')?.value.trim()||`场景 ${i+1}`,
     location:card.querySelector('[data-sc-f="location"]')?.value.trim()||'',
     goal:card.querySelector('[data-sc-f="goal"]')?.value.trim()||'',
     // 分场有独立视角。只有新建场景才从本章继承。
     pov:prior?.pov??pc.pov??''
    };
   });
  };
  const savePlan=async({silent=false,addScene=false,removeIndex=null}={})=>{
   if(!here()||planSaving||!planHost.isConnected||state.project.book_status==='complete')return false;
   const issue=authorOutlineInputIssue(planHost,removeIndex);if(issue){toast(issue);return false}
   if(!detail.begin())return false;
   planSaving=true;
   const revision=planRevision;
   try{
   await authorEnsureBlueprintReady();
   if(!currentForm(planHost))return false;
   const vol=(authorBlueprint?.volumes||[]).find(v=>v.id===vid);
   if(planRevision!==revision){toast('章纲有新的输入，请再次保存');return false}
   const previous=(vol?.chapters||[]).find(c=>c.id===pidPlan);
   if(!vol||!previous)return false;
   const pc={...previous};
   pc.title=planHost.querySelector('#studioPlanTitleInput')?.value.trim()||pc.title;
   pc.pov=planHost.querySelector('#studioPlanPov')?.value.trim()||'';
   pc.goal=planHost.querySelector('#studioPlanGoal')?.value.trim()||'';
   pc.hook=planHost.querySelector('#studioPlanHook')?.value.trim()||'';
   const scenes=readScenesFromDom(pc);
   if(addScene)scenes.push({id:'sc_'+crypto.randomUUID().slice(0,10),title:`场景 ${scenes.length+1}`,location:'',goal:'',pov:pc.pov||''});
   if(removeIndex!==null){
    if(!Number.isInteger(removeIndex)||!scenes[removeIndex])throw new Error('分场已变化，请重新打开章纲');
    scenes.splice(removeIndex,1);
   }
   if(scenes.length>200)throw new Error('每章最多 200 个分场，请先精简再保存');
   pc.scenes=scenes;
   const before=authorFindLinkedChapterForPlan(pc);
   const previousFields=before?{chapter_goal:before.chapter_goal,pov:before.pov,hook:before.hook}:null;
   const ext={
    plan_id:pidPlan,volume_id:vid,
    stage_id:planHost.querySelector('#studioPlanStageSelect')?.value||'',
    featured_entities:String(planHost.querySelector('#studioPlanEntities')?.value||'').split(/[、,，\n]+/).map(x=>x.trim()).filter(Boolean),
    conflict_beat:planHost.querySelector('#studioPlanBeat')?.value.trim()||'',
    target_metrics:planHost.querySelector('#studioPlanMetrics')?.value.trim()||''
   };
   if(!await authorApplyChapterPlan(vid,previous,pc)){
    if(!currentForm(planHost))return false;
    throw new Error('章纲保存失败，已保留输入');
   }
   formVersion=authorBlueprintVersion;
   if(!here()||!planHost.isConnected)return false;
   const linked=authorFindLinkedChapterForPlan(pc);
   if(linked&&previousFields&&linked.id===before.id)updateLinkedChapterPlan(linked.id,pc,previousFields);
   if(!backendOnline)throw new Error('章纲已提交，扩展资料未保存。请恢复连接后再次保存');
   const receipt=await outlineRequest('/api/studio/outline/chapter-ext',{
    method:'POST',body:JSON.stringify({...ext,chapter_id:linked?.id||'',expected_ext:expectedExt})
   });
   const savedExt=receipt?.items?.find(item=>item.plan_id===pidPlan);
   if(!savedExt)throw new Error('未能确认章纲扩展已保存');
   expectedExt=MoyuSync.copy(savedExt);
   authorAcceptChapterExt(pidPlan,savedExt);
   await authorEnsureOutlineMetaReady({force:true});
   if(!here()||!planHost.isConnected)return false;
   authorRefreshWorkbenchLibrary({keepScroll:true});
   detail.finish(true);
   if(planRevision!==revision){toast('已保留后续输入，请再次保存章纲');return false}
   if(!silent)toast('章纲与分场已保存');
   return true;
   }finally{detail.finish(false);planSaving=false}
  };
  planHost.querySelector('[data-plan-save]')?.addEventListener('click',()=>void savePlan().catch(e=>{if(here()&&planHost.isConnected)toast(e.message)}));
  bindSaveKey(planHost,()=>savePlan().catch(err=>{if(here()&&planHost.isConnected)toast(err.message)}));
  planHost.querySelector('[data-plan-materialize-open]')?.addEventListener('click',async()=>{
   try{if(await savePlan({silent:true})&&here())await authorMaterializeOnePlanAndOpen(vid,pidPlan)}catch(err){if(here())toast(err.message)}
  });
  const changeScenes=async change=>{
   try{if(await savePlan({silent:true,...change})&&here())render()}
   catch(err){if(here())toast(err.message)}
  };
  planHost.querySelector('[data-plan-add-scene]')?.addEventListener('click',()=>changeScenes({addScene:true}));
  planHost.querySelectorAll('[data-scene-remove]').forEach(btn=>{
   btn.onclick=()=>changeScenes({removeIndex:Number(btn.dataset.sceneRemove)});
  });
  planHost.querySelector('[data-plan-delete]')?.addEventListener('click',async()=>{
   if(!confirm('确认删除这条章纲？（不会删除已生成的正文章节）'))return;
   await authorEnsureBlueprintReady();
   if(!currentForm(planHost))return;
   const vol=(authorBlueprint?.volumes||[]).find(v=>v.id===vid);
   const previous=vol?.chapters?.find(c=>c.id===pidPlan);
   if(previous){
    try{if(!await authorApplyChapterPlan(vid,previous,null)||!here())return}
    catch(e){if(here())toast(e.message);return}
    detail.clear();
    await authorOpenVolumeInCenter(vid);
    toast('已删除该条章纲');
   }
  });
  return;
 }
 const recHost=document.querySelector('#studioRecordWorkspace');
 if(recHost){
  const rid=recHost.dataset.recordId;
  const detail=authorDetailDrafts.bind(recHost,'record',rid);
  recHost.querySelector('[data-center-back-chapter]')?.addEventListener('click',()=>{
   if(savingRecord)return toast('正在保存，请稍候');
   if(detail.dirty()&&!confirm('放弃这张设定卡的未保存修改？'))return;
   if(detail.dirty())detail.clear();
   backFn();
  });
  const knowHost=recHost.querySelector('[data-inline-know-body]');
  const knowState={tab:'outgoing',userPickedTab:false,offsets:{outgoing:0,incoming:0,sources:0},seq:0,data:null};
  const mountInlineKnowledge=async()=>{
   if(!knowHost||!recHost.isConnected)return;
   if(!backendOnline||!safeId(rid)){
    knowHost.innerHTML='<p class="studio-volume-empty">连接本机服务后自动展示关联关系与原文依据。</p>';
    return;
   }
   const seq=++knowState.seq;
   const owner=requestedProject,branch=state.branch_id||'main',chId=activeChapter||'';
   knowHost.innerHTML='<p class="studio-volume-empty" role="status">正在读取关联与原文…</p>';
   try{
    const qs=new URLSearchParams({limit:'25',offset:String(knowState.offsets[knowState.tab]||0)});
    if(chId)qs.set('chapter_id',chId);
    const data=await authorJSON(`/api/records/${encodeURIComponent(rid)}/knowledge?${qs}`,{
     headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch}
    });
    if(seq!==knowState.seq||!recHost.isConnected||owner!==requestedProject)return;
    knowState.data=data;
    if(!knowState.userPickedTab&&Number(data?.summary?.[knowState.tab]||0)===0){
     const firstNonEmpty=['outgoing','incoming','sources'].find(k=>Number(data?.summary?.[k]||0)>0);
     if(firstNonEmpty)knowState.tab=firstNonEmpty;
    }
    const labels={outgoing:'关联了谁',incoming:'谁关联了它',sources:'原文来源'};
    const rows=Array.isArray(data?.[knowState.tab])?data[knowState.tab]:[];
    const pageInfo=data?.pagination?.[knowState.tab]||{};
    const avail=data?.availability||{};
    const availMsgs=[...new Set([...(avail.reason_messages||[]),...(avail.warning_messages||[])])];
    const rowHtml=rows.map((row,idx)=>{
     const rel=row.other_record;
     const evEntries=row.evidence?.entries?.length?row.evidence.entries:(row.evidence?[row.evidence]:[]);
     const evHtml=evEntries.filter(e=>e&&(e.source_quote||e.source_chapter_title)).map((entry,ei)=>{
      const canJump=entry?.status==='valid'&&safeId(entry.source_chapter_id)&&safeId(entry.source_revision_id)&&typeof entry.source_quote==='string'&&entry.source_quote.length>0&&Number.isInteger(entry.source_start)&&Number.isInteger(entry.source_end)&&entry.source_end>entry.source_start;
      return `<div class="studio-inline-know-ev"><small>${esc(entry.source_chapter_title||'作者资料')} · ${esc(entry.status_label||row.evidence?.status_label||'')}</small>${entry.source_quote?`<blockquote>${esc(entry.source_quote)}</blockquote>`:''}${canJump?`<button type="button" class="ghost-btn" data-inline-know-jump="${idx}:${ei}">定位原句</button>`:''}</div>`;
     }).join('');
     return `<article class="studio-inline-know-row">
      <div class="studio-inline-know-row-head">${rel?`<button type="button" class="studio-inline-link" data-inline-know-open="${safeId(rel.id)}" ${rel.status==='missing'?'disabled':''}>${esc(rel.type||'设定')} · ${esc(rel.name)}</button><span>${esc(row.relation_type||'相关')}</span>`:`<strong>${esc(row.kind_label||'来源')} · ${esc(row.name||'未命名')}</strong>`}</div>
      ${row.note?`<p>${esc(row.note)}</p>`:''}
      <small>${esc(row.status_label||(row.epistemic_mode==='author_plan'?'作者计划':'关系资料'))}${row.availability?.status_label?` · ${esc(row.availability.status_label)}`:''}</small>
      ${evHtml}
     </article>`;
    }).join('')||'<p class="studio-volume-empty">此项还没有记录。</p>';
    knowHost.innerHTML=`
     <div class="studio-inline-know-avail ${avail.allowed?'':'is-restricted'}"><strong>${esc(avail.status_label||'范围已核对')}</strong>${availMsgs.map(m=>`<span>${esc(m)}</span>`).join('')}</div>
     <div class="studio-inline-know-tabs" role="tablist">${Object.entries(labels).map(([k,lbl])=>`<button type="button" role="tab" class="studio-inline-know-tab" data-inline-know-tab="${k}" aria-selected="${knowState.tab===k}">${lbl} <em>${Number(data?.summary?.[k]||0)}</em></button>`).join('')}</div>
     <div class="studio-inline-know-list">${rowHtml}</div>
     ${Number(pageInfo.total||0)>25?`<div class="studio-inline-know-pager"><span>${knowState.offsets[knowState.tab]+1}–${knowState.offsets[knowState.tab]+rows.length} / ${Number(pageInfo.total)}</span><button type="button" class="ghost-btn" data-inline-know-prev ${knowState.offsets[knowState.tab]?'':'disabled'}>上一页</button><button type="button" class="ghost-btn" data-inline-know-next ${pageInfo.has_more?'':'disabled'}>下一页</button></div>`:''}`;
    knowHost.querySelectorAll('[data-inline-know-tab]').forEach(b=>b.onclick=()=>{knowState.userPickedTab=true;knowState.tab=b.dataset.inlineKnowTab;void mountInlineKnowledge()});
    knowHost.querySelectorAll('[data-inline-know-open]').forEach(b=>b.onclick=()=>void authorOpenCenterTarget({kind:'record',recordId:b.dataset.inlineKnowOpen},{ensureOutline:false}));
    knowHost.querySelector('[data-inline-know-prev]')?.addEventListener('click',()=>{knowState.offsets[knowState.tab]=Math.max(0,knowState.offsets[knowState.tab]-25);void mountInlineKnowledge()});
    knowHost.querySelector('[data-inline-know-next]')?.addEventListener('click',()=>{knowState.offsets[knowState.tab]+=25;void mountInlineKnowledge()});
    knowHost.querySelectorAll('[data-inline-know-jump]').forEach(b=>b.onclick=()=>{
     const [ri,ei]=String(b.dataset.inlineKnowJump||'').split(':').map(Number);
     const row=rows[ri];
     const entries=row?.evidence?.entries?.length?row.evidence.entries:(row?.evidence?[row.evidence]:[]);
     const entry=entries[ei];
     if(entry&&typeof authorJumpToEvidence==='function'){authorSetCenterTarget(null);authorJumpToEvidence(entry)}
    });
   }catch(err){
    if(seq===knowState.seq&&recHost.isConnected){
     knowHost.innerHTML=`<p class="form-error">关联读取失败：${esc(err.message||'请稍后重试')}</p>`;
    }
   }
  };
  recHost.querySelector('[data-inline-know-refresh]')?.addEventListener('click',()=>void mountInlineKnowledge());
  void mountInlineKnowledge();
  const recordSaveButton=recHost.querySelector('[data-record-save]');
  let expectedRecord=recordEditSnapshot(state.records.find(item=>item.id===rid));
  let savingRecord=false;
  const saveRec=async()=>{
   if(savingRecord||!recHost.isConnected||state.project.book_status==='complete')return;
   const rec=state.records.find(r=>r.id===rid);
   if(!rec)return;
   const name=recHost.querySelector('#studioRecordNameInput')?.value.trim()||'';
   const type=recHost.querySelector('#studioRecordTypeInput')?.value||'其他';
   const aliases=String(recHost.querySelector('#studioRecordAliasesInput')?.value||'').split(/[、,，\n]+/).map(s=>s.trim()).filter(Boolean);
   const description=recHost.querySelector('#studioRecordDescInput')?.value||'';
   if(!name)return toast('请填写设定名称');
   if(aliases.length>20)return toast('别名最多 20 个，请合并重复的别名');
   if(!detail.begin())return;
   savingRecord=true;
   if(recordSaveButton)recordSaveButton.disabled=true;
   try{
    if(backendOnline){
     const saved=await durableOperation(`/api/records/${encodeURIComponent(rid)}`,'PATCH',
      {name,type,aliases,description,expected_record:expectedRecord},
      ()=>recHost.isConnected&&state.records.some(item=>item.id===rid));
     if(saved?.id!==rid)throw new Error('未能确认设定卡已保存');
     expectedRecord=recordEditSnapshot(saved);
    }else{
     updateOfflineRecord(rid,{name,type,aliases,description});
     expectedRecord=recordEditSnapshot({name,type,aliases,description});
    }
    if(!recHost.isConnected)return;
    detail.finish(true);
    authorRefreshWorkbenchKnowledge();
    if(detail.dirty())return toast('设定卡有新的输入，请再次保存');
    toast(backendOnline?`已保存设定卡「${name}」`:saveError||'设定卡已暂存，恢复连接后同步');
   }catch(err){if(here())toast(`保存设定失败：${err.message}`)}
   finally{detail.finish(false);savingRecord=false;if(recordSaveButton)recordSaveButton.disabled=false}
  };
  recordSaveButton?.addEventListener('click',saveRec);
  bindSaveKey(recHost,saveRec);
  return;
 }
 const host=document.querySelector('#studioVolumeWorkspace');
 if(!host)return;
 host.querySelector('[data-volume-back-chapter]')?.addEventListener('click',backFn);
 host.querySelectorAll('[data-volume-jump-chapter]').forEach(btn=>{
  btn.onclick=()=>{
   const cid=btn.dataset.volumeJumpChapter;
   openWorkspaceChapter(cid);
   render();
  };
 });
 host.querySelectorAll('[data-center-open-stage]').forEach(card=>{
  card.onclick=()=>authorOpenCenterTarget({kind:'stage',volumeId:card.dataset.centerVol||host.dataset.volumeId,stageId:card.dataset.centerOpenStage},{ensureOutline:false});
 });
 host.querySelectorAll('[data-center-open-plan]').forEach(btn=>{
  btn.onclick=()=>authorOpenCenterTarget({kind:'chapter_plan',volumeId:btn.dataset.centerVol||host.dataset.volumeId,planId:btn.dataset.centerOpenPlan},{ensureOutline:false});
 });
 host.querySelectorAll('[data-center-new-plan]').forEach(btn=>{
  btn.onclick=()=>void authorCreateAndOpenChapterPlan(btn.dataset.centerNewPlan||host.dataset.volumeId);
 });
 host.querySelectorAll('[data-plan-materialize-one]').forEach(btn=>{
  btn.onclick=()=>void authorMaterializeOnePlanAndOpen(btn.dataset.centerVol||host.dataset.volumeId,btn.dataset.planMaterializeOne);
 });
 host.querySelector('[data-volume-new-chapter]')?.addEventListener('click',e=>{
  void authorCreateChapterInVolume(e.currentTarget.dataset.volumeNewChapter);
 });
 host.querySelector('[data-volume-roll-chapters]')?.addEventListener('click',async()=>{
  await authorEnsureBlueprintReady();if(!here())return;authorOpenRollingOutlineModal({volumeId:host.dataset.volumeId});
 });
 host.querySelector('[data-volume-add-next]')?.addEventListener('click',async()=>{
  await authorEnsureBlueprintReady();if(!here())return;authorVolumeForm();
 });
 host.querySelector('[data-volume-ai-guide]')?.addEventListener('click',async e=>{
  const btn=e.currentTarget,vid=btn.dataset.volumeAiGuide;
  if(saveBtn?.classList.contains('is-dirty')||saveBtn?.disabled)return toast('请先保存手写卷纲');
  const revision=volumeRevision;
  if(!backendOnline)return toast('请先连接本机服务');
  btn.disabled=true;btn.textContent='✨ 正在生成…';
  const volObj=(authorBlueprint?.volumes||[]).find(v=>v.id===vid);
  const actId='studio-volume-guide';
  globalThis.MoyuAgentChat?.ensureVisible?.({forceChat:true});
  globalThis.MoyuAgentChat?.upsertActivity?.({
   id:actId,kind:'guide',status:'running',
   title:`✨ AI 补全卷纲与指南 · ${volObj?.title||'当前分卷'}`,
   summary:'正在推演本卷主线目标、卷末高潮、支线与防穿帮单卷写作指南…'
  });
  try{
   const res=await outlineRequest('/api/studio/outline/volume-guide/generate',{
    method:'POST',
    body:JSON.stringify({volume_id:vid})
   });
   if(!host.isConnected||revision!==volumeRevision){
    authorExpireOutline();
    globalThis.MoyuAgentChat?.upsertActivity?.({id:actId,kind:'guide',status:'done',
     title:'卷纲生成完成',summary:'已保留你的后续输入，请保存手写稿后再核对生成结果。'});
    return toast('已保留后续输入，请先保存手写稿');
   }
   if(res.volume_guide)authorAcceptVolumeGuide(vid,res.volume_guide);
   if(Array.isArray(res.stages))authorAcceptStages(vid,res.stages);
   render();
   const g=res.volume_guide||{};
   const guideChars=String(g.compiled_guide_text||'').length;
   globalThis.MoyuAgentChat?.upsertActivity?.({
    id:actId,kind:'guide',status:'done',attachFinishedTrace:true,
    title:`✨ 卷纲与指南已补全 · ${volObj?.title||'当前分卷'}`,
    model:res?.model_used||'',
    summary:g.main_target?`主线目标：${String(g.main_target).slice(0,110)}（写作指南 ${guideChars} 字已自动写入中间卷纲区）`:`已补全本卷结构化卷纲与单卷写作指南（${guideChars} 字）。`
   });
   toast(res.source==='ai'?'AI 已补全本卷结构化卷纲与单卷写作指南':'已按当前卷纲生成离线结构化模板（连接模型后可进一步优化）');
  }catch(err){
   if(!here())return;
   globalThis.MoyuAgentChat?.upsertActivity?.({
    id:actId,kind:'guide',status:'error',title:'✨ 补全卷纲指南失败',summary:err.message||'生成未完成'
   });
   toast(`生成卷纲指南失败：${err.message}`);
  }
  finally{if(btn.isConnected){btn.disabled=false;btn.textContent='✨ AI 补全卷纲与指南'}}
 });
 // 以作者本次打开时看到的阶段和关联为准，避免把另一窗口刚保存的内容一起替换。
 const visibleStages=authorOutlineMeta.stages_by_volume?.[host.dataset.volumeId]||[];
 const visibleStageIds=new Set(visibleStages.map(stage=>stage.id));
 const stageLinks=Object.fromEntries(Object.entries(authorOutlineMeta.chapter_plan_exts)
  .filter(([,ext])=>visibleStageIds.has(ext?.stage_id)).map(([id,ext])=>[id,ext.stage_id]));
 host.querySelector('[data-volume-ai-stages]')?.addEventListener('click',async e=>{
  const btn=e.currentTarget,vid=btn.dataset.volumeAiStages;
  if(!here()||!host.isConnected||btn.disabled)return;
  if(!backendOnline)return toast('请先连接本机服务');
  if(saveBtn?.classList.contains('is-dirty')||saveBtn?.disabled)return toast('请先保存手写卷纲');
  if(authorOutlineMeta.scope!==authorOutlineScopeKey()||authorOutlineMetaPromise){
   await authorOpenCenterTarget(target);
   if(here())toast('请先核对重新读取的阶段，再拆解');
   return;
  }
  const links=Object.keys(stageLinks).length;
  if(visibleStages.length&&!confirm(`重新拆解会替换本卷现有的 ${visibleStages.length} 个阶段，包括手写内容和审稿意见。${links?'将解除 '+links+' 条章纲的阶段关联。':''}章纲和章节正文会保留。确定继续吗？`))return;
  if(saveBtn)saveBtn.disabled=true;
  btn.disabled=true;btn.textContent='✨ 正在拆解…';
  const volObj=(authorBlueprint?.volumes||[]).find(v=>v.id===vid);
  const actId='studio-volume-stages';
  globalThis.MoyuAgentChat?.ensureVisible?.({forceChat:true});
  globalThis.MoyuAgentChat?.upsertActivity?.({
   id:actId,kind:'stages',status:'running',
   title:`✨ AI 拆解阶段故事线 · ${volObj?.title||'当前分卷'}`,
   summary:'正在按防写穿节奏法拆解本卷连续阶段、配速定位与阶段末状态快照…'
  });
  try{
   const res=await outlineRequest('/api/studio/outline/stages/generate',{
    method:'POST',
    body:JSON.stringify({volume_id:vid,stage_count:4,chapters_per_stage:10,
     expected_stages:visibleStages,expected_stage_links:stageLinks,expected_guide:expectedGuide})
   });
   const list=Array.isArray(res.stages)?res.stages:[];
   if(!list.length)throw new Error('没有生成阶段，已保留现有目录');
   // 后端还会更新指南、解除旧阶段关联。重读完整目录，并通过详情草稿恢复等待期间的输入。
   authorExpireOutline();
   await authorOpenCenterTarget(target);
   if(!here())return;
   globalThis.MoyuAgentChat?.upsertActivity?.({
    id:actId,kind:'stages',status:'done',attachFinishedTrace:true,
    title:`✨ 已拆解 ${list.length||4} 个阶段故事线`,
    model:res?.model_used||'',
    summary:'点击下方任意阶段即可直接在中间区编辑与审稿：',
    html:list.length?`<div class="studio-feed-inline-list">${list.map(st=>`<button type="button" class="studio-feed-stage-pill" data-feed-open-stage="${esc(st.id)}"><span>${esc(st.stage_name)}</span><small>第 ${st.start_chapter}–${st.end_chapter} 章</small></button>`).join('')}</div>`:'',
    onMount:cardEl=>{
     cardEl.querySelectorAll('[data-feed-open-stage]').forEach(b=>b.onclick=()=>void authorOpenCenterTarget({kind:'stage',volumeId:vid,stageId:b.dataset.feedOpenStage},{ensureOutline:false}));
    }
   });
   toast(res.source==='ai'?`AI 已将本卷拆为 ${list.length||4} 个防崩阶段故事线`:`已为本卷建立 ${list.length||4} 个阶段故事线框架`);
  }catch(err){
   if(!here())return;
   globalThis.MoyuAgentChat?.upsertActivity?.({
    id:actId,kind:'stages',status:'error',title:'✨ 拆解阶段失败',summary:err.message||'拆解未完成'
   });
   toast(`拆解阶段失败：${err.message}`);
  }
  finally{
   if(saveBtn?.isConnected)saveBtn.disabled=false;
   if(btn.isConnected){btn.disabled=false;btn.textContent='✨ AI 拆解阶段'}
  }
 });
 host.querySelector('[data-volume-add-stage]')?.addEventListener('click',async e=>{
  const button=e.currentTarget,vid=button.dataset.volumeAddStage;
  if(button.disabled||!currentForm(host))return;
  if(!backendOnline)return toast('请先连接本机服务');
  const existing=authorOutlineMeta.stages_by_volume?.[vid]||[];
  const known=new Set(existing.map(st=>st.id));
  button.disabled=true;
  try{
   // 卷首和阶段编号由书库在写入时计算，不复用本页打开时的前卷末章。
   const res=await outlineRequest('/api/studio/outline/stages/save',{
    method:'POST',
    body:JSON.stringify({volume_id:vid,stages:[],append_default:true,
     expected_stages:existing,expected_blueprint_version:formVersion})
   });
   const list=Array.isArray(res?.stages)?res.stages:[];
   const added=list.filter(st=>st?.id&&!known.has(st.id));
   const intact=list.every(st=>st?.volume_id===vid)&&existing.every((st,i)=>st.id===list[i]?.id);
   if(!res?.ok||!intact||added.length!==1||list.length!==existing.length+1||list.at(-1)!==added[0]){
    authorExpireOutline();
    throw new Error('未确认新增结果，请重新打开本卷核对');
   }
   authorAcceptStages(vid,list);
   if(here()&&host.isConnected)
    await authorOpenCenterTarget({kind:'stage',volumeId:vid,stageId:added[0].id},{ensureOutline:false});
  }catch(err){
   if(here())toast(err instanceof TypeError?'未收到书库回复，请重新打开本卷核对是否已经新增':`新增阶段失败：${err.message}`);
  }
  finally{if(button.isConnected)button.disabled=false}
 });
 host.querySelector('[data-volume-refresh-recap]')?.addEventListener('click',e=>{
  const vid=e.currentTarget.dataset.volumeRefreshRecap;
  const vol=authorBlueprint?.volumes?.find(v=>v.id===vid);
  if(!vol)return;
  const digestInfo=MoyuStudioVolumeRecap.buildVolumeDigest({...vol,fallbackAll:authorBlueprint.volumes.length===1},state.chapters,authorVolumeIndex().resolve);
  const el=host.querySelector('#studioVolRollingRecap');
  if(el){el.value=digestInfo.digest;el.dispatchEvent(new Event('input'))}
  toast('已汇总本卷已写章节前情（点击「✓ 保存卷纲」即可独立保存，不覆盖上方原卷纲）');
 });
 host.querySelector('[data-volume-adopt-all]')?.addEventListener('click',async e=>{
  const targetId=e.currentTarget.dataset.volumeAdoptAll;
  const ungroupedIds=state.chapters.filter(c=>!c.volume_id&&!c.volume_title).map(c=>c.id);
  if(ungroupedIds.length)await authorAssignChaptersToVolume(ungroupedIds,targetId,{autoSort:true});
 });
 host.querySelector('[data-volume-adopt-all-selected]')?.addEventListener('click',async()=>{
  const targetId=host.querySelector('#studioUngroupedTargetVol')?.value||'';
  const ungroupedIds=state.chapters.filter(c=>!c.volume_id&&!c.volume_title).map(c=>c.id);
  if(targetId&&ungroupedIds.length){
   authorSetCenterTarget({kind:'volume',id:targetId});
   await authorAssignChaptersToVolume(ungroupedIds,targetId,{autoSort:true});
  }
 });
 host.querySelectorAll('[data-volume-assign-one]').forEach(btn=>{
  btn.onclick=async()=>{
   const targetId=host.querySelector('#studioUngroupedTargetVol')?.value||'';
   if(targetId)await authorAssignChaptersToVolume([btn.dataset.volumeAssignOne],targetId,{autoSort:true});
  };
 });
 host.querySelector('[data-volume-create-and-adopt]')?.addEventListener('click',async()=>{
  if(!here()||!host.isConnected)return;
  try{if(!await authorEnsureBlueprintReady())return}catch(error){if(here())toast(error.message);return}
  if(!here()||!host.isConnected||document.querySelector('#newVolAdoptTitle'))return;
  const ungroupedIds=state.chapters.filter(c=>!c.volume_id&&!c.volume_title).map(c=>c.id);
  if(!ungroupedIds.length)return toast('请刷新目录核对章节归属');
  // 整个表单共享一个卷编号。保存后归卷失败，重试只补未完成的步骤。
  const id='vol_'+crypto.randomUUID(),nextTitle=`第 ${(authorBlueprint.volumes?.length||0)+1} 卷`;
  const volume=bp=>bp?.volumes?.find(v=>v.id===id)||null;
  let previous=null;
  authorForm('新建分卷并归入未归卷章节',`<label>分卷名称<input id="newVolAdoptTitle" value="${esc(nextTitle)}" maxlength="500" required></label><label>本卷卷纲（可先简写，稍后随时补充）<textarea id="newVolAdoptSummary" rows="4" maxlength="20000" placeholder="本卷的核心主线、冲突与高潮…"></textarea></label>`,async w=>{
   const titleInput=w.querySelector('#newVolAdoptTitle'),summaryInput=w.querySelector('#newVolAdoptSummary');
   const title=titleInput.value.trim(),summary=summaryInput.value;
   const current=()=>here()&&w.isConnected&&state.project.book_status!=='complete'&&backendOnline;
   const verify=()=>{
    requireWorkspace(workspace);
    if(!current())throw new Error('请恢复连接并回到原作品核对分卷');
    if(titleInput.value.trim()!==title||summaryInput.value!==summary)throw new Error('已保留后续输入，请再次提交');
   };
   verify();
   if(!title)throw new Error('请填写分卷名称');
   if(!MoyuSync.equal(volume(authorBlueprint),previous)||authorBlueprintConflict)
    throw new Error('分卷已变化，请保留输入后重新核对');
   const matches=vol=>vol?.title===title&&vol.summary===summary;
   if(!matches(previous)||!matches(volume(authorBlueprintBase))){
    const ok=await authorUpsertVolume(id,title,summary);
    requireWorkspace(workspace);
    const now=volume(authorBlueprint);
    if(matches(now))previous=MoyuSync.copy(now);
    if(!ok||!matches(now)||!matches(volume(authorBlueprintBase)))
     throw new Error('新分卷未能确认保存，输入已保留，请核对后重试');
    verify();
   }
   const done=await authorAssignChaptersToVolume(ungroupedIds,id,{autoSort:true,silent:true,guard:current,fromUngrouped:true});
   verify();
   if(!done)throw new Error('新分卷已保存，章节归属未能确认，请核对后重试');
   authorSetCenterTarget({kind:'volume',id});
   render();
  },'创建并归卷');
 });
 host.querySelectorAll('[data-volume-move-ch]').forEach(sel=>{
  let previous=sel.value;
  sel.onchange=async()=>{
   const cid=sel.dataset.volumeMoveCh;
   if(!here()||!sel.isConnected||sel.disabled||!cid||!sel.value){sel.value=previous;return}
   sel.disabled=true;
   try{
    if(await authorAssignChaptersToVolume([cid],sel.value,{autoSort:true}))previous=sel.value;
    else sel.value=previous;
   }finally{sel.disabled=false}
  };
 });
 host.querySelectorAll('[data-outline-edit-ch]').forEach(btn=>{
  btn.onclick=()=>void authorOpenCenterTarget({kind:'chapter_plan',volumeId:btn.dataset.outlineVol,planId:btn.dataset.outlineEditCh});
 });
 host.querySelectorAll('[data-action]').forEach(btn=>btn.onclick=()=>actions[btn.dataset.action]?.(btn));
 if(host.hasAttribute('data-volume-unresolved'))return;
 const volId=host.dataset.volumeId;
 const titleEl=host.querySelector('#studioVolumeTitleInput');
 const summaryEl=host.querySelector('#studioVolumeSummaryInput');
 const saveBtn=host.querySelector('#studioVolumeSaveBtn');
 const saveStateEl=host.querySelector('#studioVolumeSaveState');
 let volumeRevision=0;
 const markDirty=()=>{
  volumeRevision++;
  if(saveStateEl)saveStateEl.textContent='有未保存修改（点保存或 ⌘S）';
  if(saveBtn)saveBtn.classList.add('is-dirty');
 };
 host.querySelectorAll('input,textarea').forEach(el=>el.addEventListener('input',markDirty));
 let expectedGuide=MoyuSync.copy(authorOutlineMeta.volume_guides?.[volId]??null);
 const detail=authorDetailDrafts.bind(host,'volume',volId);
 if(detail.dirty())markDirty();
 const saveVolumeEdits=async()=>{
  if(!volId||!here()||!host.isConnected||saveBtn?.disabled||state.project.book_status==='complete')return;
  const revision=volumeRevision;
  const nextTitle=String(titleEl?.value||'').trim();
  const nextSummary=String(summaryEl?.value||'');
  if(!nextTitle)return toast('请填写分卷标题');
  const issue=authorOutlineInputIssue(host);if(issue)return toast(issue);
  if(!detail.begin())return;
  if(saveBtn)saveBtn.disabled=true;
  if(saveStateEl)saveStateEl.textContent='正在保存卷纲…';
  try{
   const guidePayload={
    volume_id:volId,
    main_target:host.querySelector('#studioVolMainTarget')?.value.trim()||'',
    climax_goal:host.querySelector('#studioVolClimaxGoal')?.value.trim()||'',
    branch_lines:authorParseBranchLinesText(host.querySelector('#studioVolBranchLines')?.value||''),
    target_entity_snapshot:authorParseLinesArray(host.querySelector('#studioVolEntitySnapshot')?.value||''),
    core_conflict:host.querySelector('#studioVolCoreConflict')?.value.trim()||'',
    emotional_rhythm:host.querySelector('#studioVolEmotionalRhythm')?.value.trim()||'',
    common_sense:authorParseLinesArray(host.querySelector('#studioVolCommonSense')?.value||''),
    cognitive_taboos:authorParseLinesArray(host.querySelector('#studioVolTaboos')?.value||''),
    volume_rules:authorParseLinesArray(host.querySelector('#studioVolRules')?.value||''),
    negative_style_bans:authorParseLinesArray(host.querySelector('#studioVolStyleBans')?.value||''),
    rolling_recap_text:host.querySelector('#studioVolRollingRecap')?.value.trim()||''
   };
   await authorEnsureBlueprintReady();
   if(!currentForm(host))return;
   if(authorBlueprintLocked()||authorBlueprintPromise||authorBlueprintConflict)throw new Error('请先完成当前规划的保存或合并');
   const ok=await authorUpsertVolume(volId,nextTitle,nextSummary);
   if(!here()||!host.isConnected)return;
   if(!ok){
    if(!currentForm(host))return;
    throw new Error('保存卷纲失败，请稍后重试');
   }
   formVersion=authorBlueprintVersion;
   // 卷名已经落库，其他输入可能仍在编辑。只更新选项文字，不重建整张表单。
   const catalog=authorVolumeIndex();
   for(const option of host.querySelectorAll('[data-volume-move-ch] option')){
    const label=catalog.label(option.value);
    if(label&&option.textContent!==label)option.textContent=label;
   }
   if(!backendOnline)throw new Error('卷纲已提交，写作指南未保存。请恢复连接后再次保存');
   const gRes=await outlineRequest('/api/studio/outline/volume-guide',{
    method:'POST',
    body:JSON.stringify({...guidePayload,expected_guide:expectedGuide})
   });
   if(gRes?.volume_guide?.volume_id!==volId)throw new Error('未能确认卷纲指南已保存');
   expectedGuide=MoyuSync.copy(gRes.volume_guide);
   authorAcceptVolumeGuide(volId,gRes.volume_guide);
   if(Array.isArray(gRes.stages))authorAcceptStages(volId,gRes.stages);
   if(!here()||!host.isConnected)return;
   // 卷目标或高潮改变后，原通过标志失效。只更新标签，保留保存期间新输入的文字。
   const stale=new Set((authorOutlineMeta.stages_by_volume[volId]||[]).filter(st=>st.review_gate==='stale').map(st=>st.id));
   for(const card of host.querySelectorAll('.studio-stage-card[data-center-open-stage]')){
    const gate=card.querySelector('.studio-stage-gate');
    if(gate&&stale.has(card.dataset.centerOpenStage)){
     gate.className='studio-stage-gate is-warn';
     gate.textContent='审稿依据已修改，需复审';
    }
   }
   updateDraftVolumeTitle(volId,nextTitle);
   detail.finish(true);
   if(revision!==volumeRevision){markDirty();return toast('已保留后续输入，请再次保存卷纲')}
   if(saveStateEl)saveStateEl.textContent='✓ 卷纲与写作指南已保存';
   if(saveBtn)saveBtn.classList.remove('is-dirty');
   authorRefreshWorkbenchLibrary({keepScroll:true});
   toast('分卷卷纲、快照与写作指南已保存');
  }catch(error){
   if(!here())return;
   if(saveStateEl)saveStateEl.textContent='保存未完成，请重试';
   toast(`保存卷纲失败：${error.message}`);
  }finally{
   detail.finish(false);
   if(saveBtn)saveBtn.disabled=false;
  }
 };
 saveBtn?.addEventListener('click',saveVolumeEdits);
 bindSaveKey(host,saveVolumeEdits);
}
