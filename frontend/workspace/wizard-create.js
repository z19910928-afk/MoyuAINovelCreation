'use strict';

// 向导落库与续接。

function authorWizardProfile(cleanSpec,{
 direction,presetId,saveCharter,applySuiteId,narrativeIronRules,protagonistBottomLine
}){
 const heroFromDir=typeof direction?.protagonist==='object'?(direction.protagonist?.name||''):(direction?.protagonist_name||direction?.protagonist||'');
 const gfDir=typeof direction?.golden_finger==='object'&&direction.golden_finger?direction.golden_finger:{};
 const chId=MoyuStudioBookWizard.resolveChannelId(cleanSpec);
 const profPayload={
  platform:cleanSpec.platform||'',
  preset_id:presetId||cleanSpec.presetId||'',
  channel:chId==='female'?'女频言情':'男频连载',
  pov:cleanSpec.povLabel||'',
  target_chapters:Number(cleanSpec.totalChapters||0),
  protagonist:cleanSpec.protagonistName||heroFromDir||'',
  tags:Array.isArray(cleanSpec.tropes)?cleanSpec.tropes:[]
 };
 if(saveCharter!==false){
  profPayload.charter={
   channel:chId,
   platform:cleanSpec.platform||'fanqie',
   genre:cleanSpec.genre||state.project?.genre||'',
   tropes:Array.isArray(cleanSpec.tropes)?cleanSpec.tropes:[],
   protagonist_name:cleanSpec.protagonistName||heroFromDir||'',
   protagonist_bottom_line:String(protagonistBottomLine||'').trim().slice(0,200),
   golden_finger_name:String(gfDir.name||'').trim(),
   golden_finger:String(gfDir.mechanism||cleanSpec.goldenFinger||'').trim(),
   golden_finger_cost:String(gfDir.hard_cost||'').trim(),
   golden_finger_growth:String(gfDir.growth_path||'').trim(),
   narrative_iron_rules:String(narrativeIronRules||'').trim().slice(0,320),
   archetype:cleanSpec.archetype||'',
   pov:cleanSpec.povLabel||'',
   words_per_chapter:Number(cleanSpec.wordsPerChapter||2000),
   suite_id:applySuiteId||'',
   preset_id:presetId||cleanSpec.presetId||''
  };
 }
 return profPayload;
}

function authorWizardLocalSnapshot(owner){
 const snapshot=MoyuStudioBookWizard.bookSpecSnapshot(owner);
 // null 表示明确没有记录。读取失败时保持 undefined，不能据此初始化。
 try{snapshot.goal=MoyuStudioTypesetter.getChapterGoal(owner,true,null)}catch{}
 return snapshot;
}

// 书库已确认后才尝试本机设置。与正文手动设置共用本书的锁，在锁内再次检查作品和窗口。
async function authorSaveWizardLocalSettings(owner,spec,openingSpec,issues,check){
 const save=()=>{
  check();
  let saved;
  try{saved=MoyuStudioBookWizard.saveBookSpec(owner,spec,openingSpec)}
  catch(error){issues.add(error.message)}
  try{
   const goal=MoyuStudioTypesetter.getChapterGoal(owner,true,null);
   if(goal===null){
    if(!saved||openingSpec.goal!==null)throw new Error();
    MoyuStudioTypesetter.setChapterGoal(saved.wordsPerChapter,owner,null);
   }else if(goal!==spec.wordsPerChapter)return `沿用本书已有单章目标 ${goal.toLocaleString()} 字`;
  }catch{issues.add('本机单章目标未确认保存，请在正文下方核对')}
  return '';
 };
 try{return await authorWithWritingToolLock('chapter',owner,save)}
 catch{
  check();
  issues.add('本机开书规格和单章目标未确认保存，请核对其他窗口的设置');
  return '';
 }
}

// 旧向导会省略空栏位。仅补上书库的缺省值，已有的编号、文字、顺序都要一致。
function authorWizardPlanDefaults(plan){
 return {
  premise:'',genre:'',audience:'',tone:'',contract:'',outline:'',...plan,
  volumes:(plan.volumes||[]).map(volume=>({
   title:'',summary:'',...volume,
   chapters:(volume.chapters||[]).map(ch=>({
    title:'',goal:'',pov:'',hook:'',...ch,
    scenes:(ch.scenes||[]).map(scene=>({title:'',goal:'',location:'',pov:'',...scene}))
   }))
  }))
 };
}

// 章纲建成正文后唯一新增的规划字段是 chapter_id，必须逐章和当前书库核对。
// 已经建好的卷再次追加时服务只读回，版本可以不变。
function authorWizardBuildConfirmed(reply,plan,build){
 if(!authorHasBlueprintReply(reply)||reply.version<authorBlueprintVersion)return false;
 const expected=MoyuSync.copy(plan);
 const byPlan=new Map(state.chapters.filter(c=>c.plan_id).map(c=>[c.plan_id,c]));
 let changed=!build.append_volume_id;
 for(const volume of expected.volumes){
  if(build.append_volume_id&&volume.id!==build.append_volume_id)continue;
  for(const item of volume.chapters){
   const chapter=byPlan.get(item.id);
   if(!chapter||chapter.volume_id!==volume.id)return false;
   if(item.chapter_id!==chapter.id){
    if(item.chapter_id&&build.append_volume_id)return false;
    item.chapter_id=chapter.id;
    changed=true;
   }
  }
 }
 return reply.version===build.expected_version+(changed?1:0)&&MoyuSync.sameDraft(expected,reply.blueprint);
}

async function authorFinalizeWizardBook(input){
 const scope=currentWorkspace();
 if(authorBlueprintLocked()||authorBlueprintDirty||authorBlueprintConflict)
  throw new Error('请先完成当前规划的保存或合并，再继续建书');
 authorBeginBlueprintApply(scope);
 try{return await authorApplyWizardBook(scope,input)}
 finally{authorEndBlueprintApply(scope)}
}

async function authorApplyWizardBook(scope,{
 blueprint,direction,spec=null,workflowId=null,blueprintVersion=null,isExtend=false,
 worldCards=null,plotThreads=null,applySuiteId='',presetId='',saveCharter=true,
 narrativeIronRules='',protagonistBottomLine='',wizardImportPayload=null,attempt={},ensureActive=null,openingSpec=null
}){
 const {owner,branch}=scope;
 const issues=new Set();
 const check=()=>{
  requireWorkspace(scope);
  ensureActive?.();
  if(authorBlueprintApply!==scope||authorBlueprintDirty||authorBlueprintConflict||mergePending)
   throw new Error('稿件或规划已有新改动，已停止后续步骤，请核对已保存的内容');
 };
 const write=async(path,method,body,guard=null)=>{
  check();
  const result=await durableOperation(path,method,body,()=>{check();return !guard||guard()});
  check();return result;
 };
 check();
 const headers={'X-Moyu-Project':owner,'X-Moyu-Branch':branch};
 const cleanSpec=spec&&!isExtend?MoyuStudioBookWizard.normalizeSpec({...spec,presetId:presetId||spec.presetId||'',bookTitle:state.project?.title||''}):null;
 if(cleanSpec&&!openingSpec)openingSpec=authorWizardLocalSnapshot(owner);
 let charterSaved=false;
 if(cleanSpec){
  const profile=authorWizardProfile(cleanSpec,{direction,presetId,saveCharter,applySuiteId,narrativeIronRules,protagonistBottomLine});
  if(!attempt.profileSaved){
   const updated=await authorSaveProjectProfile(owner,profile).catch(()=>null);
   check();
   if(!updated||updated.id!==owner)throw new Error('作品档案尚未保存，请保留当前向导重试');
   attempt.profileSaved=true;
  }
  charterSaved=Boolean(profile.charter);
  if(cleanSpec.stylePresetId||cleanSpec.platform){
   const spId=String(cleanSpec.stylePresetId||'').trim();
   if(typeof MoyuStudioVoiceProfile!=='undefined'){
    MoyuStudioVoiceProfile.saveProfile({presetId:spId,platformOverride:cleanSpec.platform||'',renweiEnabled:true,autoTempEnabled:true,antiAiEnabled:true},owner);
   }
   if(backendOnline&&location.protocol!=='file:'){
    await authorJSON('/api/studio/voice-profile',{
     method:'POST',headers,
     body:JSON.stringify({
      preset_id:spId,platform_override:cleanSpec.platform||'',
      renwei_enabled:true,auto_temp_enabled:true,anti_ai_enabled:true
     })
    }).catch(()=>issues.add('文风'));
    check();
   }
  }
 }
 let latestVersion=blueprintVersion;
 let appliedBlueprint=blueprint;
 if(workflowId){
  const applied=await authorJSON(`/api/planning-workflows/${encodeURIComponent(workflowId)}/apply`,{
   method:'POST',headers,body:JSON.stringify({expected_source_version:latestVersion})
  });
  check();authorReceiveAppliedBlueprint(applied,workflowId,latestVersion);
  latestVersion=applied.version;
  appliedBlueprint=applied.blueprint;
 }else{
  const currentBp=await authorJSON('/api/blueprint',{headers});
  check();
  if(currentBp.version<authorBlueprintVersion)throw new Error('当前规划暂时无法核对，请稍后重试');
  const submitted=authorWizardPlanDefaults(blueprint);
  const baseBp=currentBp.blueprint;
  const previous=baseBp.volumes||[];
  const incoming=submitted.volumes[0];
  const savedVolume=attempt.id&&previous.find(v=>v.id===incoming?.id);
  if(savedVolume){
   // 丢失回执时只复用本次提交的卷。同一卷在别处被修改后，需要作者先核对。
   // 建章后会补上正文编号。续卷不改前卷，普通开书还要核对全书设定。
   const restored=MoyuSync.copy(isExtend?{volumes:[savedVolume]}:baseBp);
   for(const v of restored.volumes)for(const ch of v.chapters)delete ch.chapter_id;
   if(previous.at(-1)!==savedVolume||!MoyuSync.sameDraft(restored,isExtend?{volumes:[incoming]}:submitted))
    throw new Error('这卷规划已发生变化，请先在故事规划中核对，已保留现有内容');
   authorReceiveBlueprint(currentBp);
   latestVersion=currentBp.version;
   appliedBlueprint=baseBp;
  }else{
   if(attempt.baseVersion!==undefined&&attempt.baseVersion!==currentBp.version)
    throw new Error('原规划已有变化，请先核对最新内容');
   attempt.baseVersion=currentBp.version;
   const mergedBp=isExtend?{...baseBp,volumes:[...previous,...submitted.volumes]}:submitted;
   const saved=await write('/api/blueprint','PUT',{blueprint:mergedBp,expected_version:currentBp.version});
   if(!authorHasBlueprintReply(saved)||saved.version!==currentBp.version+1||
      saved.version<authorBlueprintVersion||!MoyuSync.sameDraft(mergedBp,saved.blueprint))
    throw new Error('未确认卷纲是否保存，请保留当前向导重试');
   authorReceiveBlueprint(saved);
   latestVersion=saved.version;
   appliedBlueprint=saved.blueprint;
  }
 }
 // 重试只能清理首次提交之前就存在的原始样例，不扩大范围到其他窗口新加的内容。
 if(!attempt.original){
  const first=state.chapters.length===1&&state.chapters[0];
  attempt.original={
   placeholder:first&&MoyuStudioBookWizard.isDefaultPlaceholderChapter(first)?first.id:null,
   recordIds:new Set(state.records.map(r=>r.id)),
   placeholders:new Set(state.records.filter(MoyuStudioBookWizard.isDefaultPlaceholderRecord).map(r=>r.id))
  };
 }
 const volume=blueprint?.volumes?.[0]||appliedBlueprint?.volumes?.[0];
 const build={expected_version:latestVersion};
 if(isExtend||attempt.buildStarted){
  if(!volume?.id)throw new Error('缺少分卷编号，请先核对大纲');
  build.append_volume_id=volume.id;
 }
 attempt.buildStarted=true;
 const matRes=await write('/api/blueprint/materialize','POST',build);
 if(!authorWizardBuildConfirmed(matRes,appliedBlueprint,build))
  throw new Error('未确认是否建章，已暂停写入设定。请保留当前向导重试');
 authorReceiveBlueprint(matRes);
 const firstPlan=volume?.chapters?.[0]?.id;
 const linked=()=>firstPlan&&state.chapters.find(c=>c.plan_id===firstPlan&&c.volume_id===volume.id);
 if(attempt.id&&!linked())throw new Error('没有找到新卷的首章，请核对章纲');
 const existingNames=new Set((state.records||[]).map(r=>String(r?.name||'').trim().toLocaleLowerCase()));
 const incomingCards=Array.isArray(worldCards)&&worldCards.length
  ?worldCards.filter(rec=>rec&&rec.name)
  :MoyuStudioBookWizard.extractStarterRecords(appliedBlueprint,state.records,direction,cleanSpec?{...cleanSpec,bookTitle:state.project?.title||''}:null);
 let createdRecords=0;
 const createdPeople=[];
 // 建章回执或人物卡回执丢失后，读回已落盘的同批人物，再补齐尚未保存的关联。
 for(const rec of incomingCards){
  try{
   const nameKey=String(rec.name||'').trim().toLocaleLowerCase();
   if(!nameKey)continue;
   if(existingNames.has(nameKey)){
    if(rec.type==='人物'){
     const restored=state.records.find(r=>!attempt.original.recordIds.has(r.id)&&r.type===rec.type&&
      r.name===rec.name&&r.description===rec.description);
     if(restored&&!createdPeople.some(p=>p.id===restored.id))
      createdPeople.push({id:restored.id,name:restored.name,role:rec.aliases?.[0]||'',desc:restored.description});
    }
    continue;
   }
   const data=await write('/api/records','POST',{
    type:rec.type||'其他',name:rec.name,aliases:rec.aliases||[],description:rec.description||'',
    knowledge_scope:{known_by:[],private:false,epistemic_mode:'world_truth',available_from:'',valid_start:'',valid_end:''},
    known_by:[],private:false,epistemic_mode:'world_truth',available_from:'',valid_start:'',valid_end:''
   });
   const savedRec=data?.record||data;
   if(!savedRec?.id)throw new Error('未收到设定卡编号');
   existingNames.add(nameKey);
   if(rec.type==='人物')createdPeople.push({id:savedRec.id,name:rec.name,role:rec.aliases?.[0]||'',desc:rec.description||''});
   createdRecords+=1;
  }catch(error){
   check();issues.add('设定卡');
   if(error.receiptUnknown)throw new Error('未收到设定卡保存结果，已暂停建书，请在设定库核对');
  }
 }
 // 关联写入会追加人物状态历史。回执不明时保留核对提示，不能盲目重复追加。
 if(attempt.linksUnconfirmed)issues.add('人物与伏笔关联');
 try{
  const firstChapId=linked()?.id||
   state.chapters.find(c=>!MoyuStudioBookWizard.isDefaultPlaceholderChapter(c))?.id||state.chapters[0]?.id||'';
  if(createdPeople.length&&!attempt.linksSaved&&!attempt.linksUnconfirmed){
   const heroP=createdPeople[0];
   const initStates=[];
   const initRels=[];
   for(let pi=0;pi<Math.min(4,createdPeople.length);pi++){
    const p=createdPeople[pi];
    const idLine=(p.desc.match(/【身份处境】([^\n]+)/)||[])[1]||p.role||'开局登场';
    initStates.push({entity_name:p.name,attribute:'开局身份处境',value:idLine.slice(0,80)});
    if(pi>0){
     const isAntag=/反派|对手|极品|宿敌|敌/.test(p.role+p.desc);
     initRels.push({from:heroP.name,to:p.name,relation_type:isAntag?'对立/对手':'关联/助力',note:p.role||idLine.slice(0,60)});
    }
   }
   const initFs=(Array.isArray(plotThreads)?plotThreads:[]).slice(0,6).map(th=>({
    plot_text:String(th?.text||'').trim().slice(0,180),action:'setup',note:String(th?.title||'开局预埋伏笔').trim()
   })).filter(x=>x.plot_text);
   if(initStates.length||initRels.length||initFs.length){
    const wlRes=await write('/api/studio/world-ledger/commit','POST',{
     chapter_id:firstChapId,character_states:initStates,relationships:initRels,foreshadow_updates:initFs
    });
    if(!wlRes?.ok||!wlRes.committed){
     attempt.linksUnconfirmed=true;
     issues.add('人物与伏笔关联');
    }else attempt.linksSaved=true;
   }
  }
 }catch(error){
  check();issues.add('人物与伏笔关联');
  if(error.receiptUnknown){
   attempt.linksUnconfirmed=true;
   throw new Error('未收到关联保存结果，请在故事结构中核对。重试只补齐后续步骤，不会重复写入关联。');
  }
 }
 let createdThreads=0;
 if(Array.isArray(plotThreads)&&plotThreads.length&&state.plot&&Array.isArray(state.plot.setup)&&!attempt.linksSaved&&!attempt.linksUnconfirmed){
  const existedPlotTexts=new Set(state.plot.setup.map(p=>String(p?.text||'').trim()));
  const additions=[];
  for(const th of plotThreads){
   const txt=String(th?.text||'').trim();
   if(!txt||existedPlotTexts.has(txt))continue;
   additions.push({id:crypto.randomUUID(),stage:'setup',text:txt});
   existedPlotTexts.add(txt);
   createdThreads+=1;
  }
  if(createdThreads>0){
   appendDraftPlotThreads(additions);
   if(!await syncBackend())throw new Error('开书伏笔尚未保存，请先处理保存提示');
   check();
  }
 }
 // v44：单书独立宪章已写入本书记忆中枢（不再全局改写 app_prompt_template 污染其他作品）
 // 仅处理开书前唯一且原封未动的样例，等待写入期间也要复核，不能靠开头几个字认定。
 if(!isExtend&&attempt.original.placeholder&&state.chapters.length>1){
  const dummyChapters=state.chapters.filter(c=>c.id===attempt.original.placeholder&&MoyuStudioBookWizard.isDefaultPlaceholderChapter(c));
  const dummyIdSet=new Set(dummyChapters.map(c=>c.id));
  if(dummyIdSet.has(activeChapter)){
   const nextReal=state.chapters.find(c=>!dummyIdSet.has(c.id));
   if(nextReal){selectWorkspaceChapter(nextReal.id)}
  }
  for(const dummyChapter of dummyChapters){
   if(state.chapters.length<=1)break;
   try{
    await write(`/api/chapters/${encodeURIComponent(dummyChapter.id)}`,'DELETE',{reason:'replaced by AI book wizard'},
     ()=>state.chapters.length>1&&MoyuStudioBookWizard.isDefaultPlaceholderChapter(chapter(dummyChapter.id)));
   }catch{check();issues.add('初始空白章节')}
  }
 }
 if(!isExtend&&(createdRecords>0||state.records.some(r=>!attempt.original.recordIds.has(r.id)))){
  const dummies=state.records.filter(r=>attempt.original.placeholders.has(r.id)&&MoyuStudioBookWizard.isDefaultPlaceholderRecord(r));
  for(const dummy of dummies){
   try{
    await write(`/api/records/${encodeURIComponent(dummy.id)}`,'DELETE',{reason:'replaced by AI book wizard'},
     ()=>MoyuStudioBookWizard.isDefaultPlaceholderRecord(state.records.find(r=>r.id===dummy.id)));
   }catch{check();issues.add('初始示例卡')}
  }
 }
 const targetChapter=isExtend||attempt.id
  ?linked()
  :(state.chapters.find(c=>c.status!=='完成')||state.chapters[0]);
 if((isExtend||attempt.id)&&!targetChapter)throw new Error('没有找到新卷的首章，请核对章纲');
 if(targetChapter){selectWorkspaceChapter(targetChapter.id)}
 if(wizardImportPayload&&backendOnline){
  try{
   await authorJSON('/api/studio/outline/wizard-import',{
    method:'POST',headers,
    body:JSON.stringify(wizardImportPayload)
   });
   check();
   await authorEnsureOutlineMetaReady({force:true});
  }catch{check();issues.add('分卷和章纲补充信息')}
 }
 check();
 const localNotice=cleanSpec?await authorSaveWizardLocalSettings(owner,cleanSpec,openingSpec,issues,check):'';
 check();
 authorSetCenterTarget(null);
 authorMarkProjectEntered(owner);
 setCurrentCandidate(null);invalidateStory();setWorkspaceView('editor');render();
 const parts=[`${state.chapters.length} 章`];
 if(createdRecords)parts.push(`${createdRecords} 张立体设定卡`);
 if(createdThreads)parts.push(`${createdThreads} 条长线伏笔`);
 if(charterSaved)parts.push('已钉选「📌 开书确诊立项宪章」入记忆中枢（单书防串味）');
 if(localNotice)parts.push(localNotice);
 const incomplete=[...issues];
 toast(incomplete.length?`书稿已保留，请核对未完成的内容（${incomplete.join('、')}）。已暂停自动续写`:
  `《${state.project.title}》已建好 · ${parts.join(' · ')}`,incomplete.length||localNotice?6000:1500);
 return {incomplete};
}
