'use strict';

// 开书向导各步骤的界面。

function authorWizardStepMarkup({
  flow:{isExtend,targetMode,step,reachedStepIdx,skipMode,openingCount,title,busyText,errorText,STEP_KEYS},
  catalog:{catalogData,autoDetectedPlatformNote,selectedPresetId,seedOffset,trendRefreshing,trendRefreshNotice,FALLBACK_SEEDS},
  idea:{directions,selectedDirIdx,directionModelUsed,directionSource,directionTelemetry,directionNotice,directionRefine,dirInputsDirty},
  options:{showAllGenres,showAllSubAndGf,showStylePicker,dirEditDrawerOpen,activeGfCat,gfComboMode,customSubgenreDraft},
  foundation:{foundation,foundationModelUsed,foundationSource,foundationTelemetry,foundationRefine},
  outline:{outlineData,outlineModelUsed,outlineSource,outlineTelemetry,outlineRefine,checkedThreadIndices},
  chapters:{openingChapters,chaptersModelUsed,chaptersSource,chaptersTelemetry,chaptersRefine},
  presenters:{getAnchorConflicts,recommendLocalStyleId,getActiveStylePreset,fmtStageSourceTag,getActiveMatrix,getActiveGfLibrary,getActiveChannel,getActiveGenreMeta,currentSpec,renderProDrawerHtml},
  services:{authorHubActive,MoyuStudioBookWizard,authorSharedModelSummary,authorAIModelConfigured,authorRefineChipHtml}
}){
  const configured=authorAIModelConfigured();
  const s=currentSpec();
  const activeStepIdx=Math.max(0,STEP_KEYS.indexOf(step));
  const stepLabels=[['idea','1. 四维确诊开书'],['foundation','2. 题材专属地基'],['outline','3. 总纲与首卷'],['chapters','4. 黄金章纲 · 开写']];
  const activeChannel=getActiveChannel(s);
  const channelGenres=MoyuStudioBookWizard.getChannelGenres(activeChannel,getActiveMatrix());
  const activeGenreMeta=getActiveGenreMeta(s);
  const channelTones=MoyuStudioBookWizard.CHANNEL_TONES[activeChannel]||MoyuStudioBookWizard.CHANNEL_TONES.male;
  const stepperItemsHtml=skipMode
   ?'<li class="is-active" aria-current="step">⏭ 极速跳过引导：直接建书进工作台</li>'
   :stepLabels.map(([k,label],idx)=>{
    const cls=idx<activeStepIdx?'is-done':idx===activeStepIdx?'is-active':'';
    const curAttr=idx===activeStepIdx?' aria-current="step"':'';
    const clickable=idx<=reachedStepIdx&&idx!==activeStepIdx&&!busyText;
    return `<li class="${cls}${clickable?' is-clickable':''}"${curAttr} ${clickable?`data-wiz-jump="${k}" role="button" tabindex="0"`:''}>${esc(label)}</li>`;
   }).join('');
  let bodyHtml='',actionsHtml='';
  const proHtml=renderProDrawerHtml(s);
  const plannerConfigured=Boolean(configured||catalogData?.planner_model?.configured);
  const isLocalModelUrl=plannerConfigured&&/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(String(aiStatus?.base_url||'').trim());
  const sharedModels=catalogData?.shared_models||authorSharedModelSummary||null;
  const canReuseShared=Boolean(!plannerConfigured&&sharedModels?.has_shared_models);
  const offlineNoticeHtml=!plannerConfigured
   ?`<div id="wizModelOfflineNotice" class="studio-wiz-notice is-offline-warn" role="alert">
    <div class="studio-wiz-notice-copy">
     <strong>⚠️ 当前作品尚未连接 AI 模型，可能导致生成效果有差异，推荐使用在线模型</strong>
     <p>${canReuseShared
      ?`检测到你本机其他作品已配置好在线模型「${esc(sharedModels.default_model||sharedModels.default_connection_name||'已验证模型')}」（来自《${esc(sharedModels.source_project_title||'已有作品')}》），点右侧按钮即可一键复用，无需重填 API 密钥！`
      :'未连接模型时仅使用本地内置样板拼装方向、地基与章纲，无法深度定制你的独特脑洞或自动续写长章正文。强烈推荐先连接在线大模型（如 DeepSeek、通义千问、Claude、GPT 等）以获得最佳创作效果！'}</p>
    </div>
    <div class="studio-wiz-notice-actions">
     ${canReuseShared?`<button type="button" class="primary-btn studio-wiz-connect-btn" data-wiz-sync-shared-models>⚡ 一键复用「${esc(String(sharedModels.default_model||'本机已连模型').slice(0,22))}」</button>`:''}
     <button type="button" class="ghost-btn studio-wiz-connect-btn" data-wiz-open-settings>🔌 去配置在线模型</button>
    </div>
   </div>`
   :(isLocalModelUrl
    ?`<div id="wizModelOfflineNotice" class="studio-wiz-notice is-local-tip" role="status">
     <div class="studio-wiz-notice-copy">
      <strong>💡 当前连接的是本地模型，复杂长篇立项可能存在效果差异，推荐使用在线模型</strong>
      <p>如发现生成的方向、地基或章纲细节不够丰富，可随时切换在线大模型获得更稳定的长篇构思质量。</p>
     </div>
     <div class="studio-wiz-notice-actions">
      <button type="button" class="ghost-btn studio-wiz-connect-btn" data-wiz-open-settings>切换在线模型</button>
     </div>
    </div>`
    :'');

  if(skipMode){
   bodyHtml=`${offlineNoticeHtml}<section class="studio-v33-hero-card">
    <h4>⏭ 老手极速建书（跳过 AI 引导流程）</h4>
    <p class="modal-help">已有现成大纲？选好频道与题材、填个书名立刻进入纯净三栏创作台，单书立项宪章也会同步钉选入记忆中枢。</p>
    <div class="studio-wiz-two-col">
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>作品书名</span>${authorRefineChipHtml('skip.title','作品书名',{stage:'skip',target:'#wizSkipTitle',hideWhenEmpty:true})}</span><input id="wizSkipTitle" maxlength="100" value="${esc(title)}" placeholder="输入你的书名"></label>
     <div class="studio-wiz-group"><span class="studio-wiz-label">频道与题材</span>
      <div class="studio-wiz-pills">
       <button type="button" class="studio-tpl-pill" data-wiz-channel="male" aria-pressed="${activeChannel==='male'}">🔥 男频</button>
       <button type="button" class="studio-tpl-pill" data-wiz-channel="female" aria-pressed="${activeChannel==='female'}">🌸 女频</button>
       ${channelGenres.slice(0,5).map(g=>`<button type="button" class="studio-tpl-pill" data-wiz-genre="${esc(g.id)}" aria-pressed="${activeGenreMeta.id===g.id}">${esc(g.label)}</button>`).join('')}
      </div>
     </div>
    </div>
    <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>一句话梗概（可选）</span>${authorRefineChipHtml('skip.premise','一句话梗概',{stage:'skip',target:'#wizSkipPremise',hideWhenEmpty:true})}</span><textarea id="wizSkipPremise" rows="3" maxlength="1500" placeholder="可留空，稍后再写…">${escTextarea(s.hint)}</textarea></label>
    ${!authorHubActive&&!isExtend&&!isFreshProject()?`<div class="studio-wiz-target"><label><input type="radio" name="wizTarget" value="new" ${targetMode==='new'?'checked':''}> 新建一本独立新书</label><label><input type="radio" name="wizTarget" value="current" ${targetMode==='current'?'checked':''}> 应用到当前作品《${esc(state.project.title)}》</label></div>`:''}
   </section>
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=`<button type="button" class="ghost-btn" data-wiz-skip-toggle>← 返回四站引导</button>
    <button type="button" class="primary-btn" data-wiz-skip-go ${busyText?'disabled':''}>🚀 直接建书进入工作台</button>`;
  }else if(step==='idea'){
   const rawSeedPool=(Array.isArray(catalogData.seed_ideas)&&catalogData.seed_ideas.length)?catalogData.seed_ideas:FALLBACK_SEEDS;
   const channelSeeds=rawSeedPool.filter(sd=>(sd?.channel==='female'?'female':'male')===activeChannel);
   const effectiveSeedPool=channelSeeds.length?channelSeeds:FALLBACK_SEEDS.filter(sd=>sd.channel===activeChannel);
   const seedPool=[
    ...effectiveSeedPool.filter(sd=>sd.genre===activeGenreMeta.id&&(!s.platform||sd.platform===s.platform)),
    ...effectiveSeedPool.filter(sd=>sd.genre===activeGenreMeta.id&&s.platform&&sd.platform!==s.platform),
    ...effectiveSeedPool.filter(sd=>sd.genre!==activeGenreMeta.id&&(!s.platform||sd.platform===s.platform)),
    ...effectiveSeedPool.filter(sd=>sd.genre!==activeGenreMeta.id&&s.platform&&sd.platform!==s.platform)
   ];
   const visibleSeeds=[];
   for(let i=0;i<Math.min(3,seedPool.length);i++)visibleSeeds.push(seedPool[(seedOffset+i)%seedPool.length]);
   const activePlatMeta=MoyuStudioBookWizard.getPlatformMeta(s.platform);
   const platHintText=autoDetectedPlatformNote
    ||(activePlatMeta?`${activePlatMeta.icon} ${activePlatMeta.label}（只控制节奏与书名网感，绝不跨频乱塞套路）：${activePlatMeta.desc}`:'选定目标平台后，AI 会自动匹配对应书名长度、章节节奏与单章字数（留空默认起点长篇标准）。');
   const curPickedDir=directions[selectedDirIdx]||directions[0]||null;
   const curPickedHero=curPickedDir&&(typeof curPickedDir.protagonist==='object'&&curPickedDir.protagonist?curPickedDir.protagonist:{name:String(curPickedDir.protagonist_name||curPickedDir.protagonist||''),identity:''});
   const curPickedAntag=curPickedDir&&(typeof curPickedDir.antagonist==='object'&&curPickedDir.antagonist?curPickedDir.antagonist:{name:String(curPickedDir.antagonist||''),identity:'',conflict_drive:''});
   const curPickedGf=curPickedDir&&(typeof curPickedDir.golden_finger==='object'&&curPickedDir.golden_finger?curPickedDir.golden_finger:{name:'',mechanism:String(curPickedDir.golden_finger||'')});
   const curG3=Array.isArray(curPickedDir?.golden_three_chapters)?curPickedDir.golden_three_chapters.filter(Boolean):[];
   const anchorConflicts=getAnchorConflicts(s);
   const regenEditedLabel=anchorConflicts.length?'🔄 按上方新设定重构 3 套（不混旧挂）':'✨ 按改动精修当前方案（快）';
   const dirCardsHtml=directions.length?`<section class="studio-v33-dir-section">
    <div class="studio-wiz-sec-head">
     <h4>🧭 已严格按「${activeChannel==='female'?'女频':'男频'} · ${esc(activeGenreMeta.label)}${s.goldenFinger?` · ${esc(s.goldenFinger.slice(0,18))}`:''}」构思 3 套立项方案${fmtStageSourceTag(directionSource,directionModelUsed,directionTelemetry)?` <small>（${esc(fmtStageSourceTag(directionSource,directionModelUsed,directionTelemetry))}）</small>`:''}</h4>
     <div class="studio-wiz-sec-tools">
      <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-regen ${busyText?'disabled':''} title="保持大类锁定，彻底换 3 个全新的开局切口">↻ 换 3 个新方向</button>
      <button type="button" class="ghost-btn studio-wiz-mini-btn studio-wiz-regen-edited-btn${(dirInputsDirty||anchorConflicts.length)?' is-dirty':''}" ${anchorConflicts.length?'data-wiz-regen-edited':'data-wiz-polish-current'} ${busyText?'disabled':''} title="${anchorConflicts.length?'彻底按新设定重构 3 套方案':'保留当前方案主线桥段，仅将新改动与微调意见融入升级（1 套快 3 倍）'}">${regenEditedLabel}</button>
     </div>
    </div>
    ${anchorConflicts.length?`<div class="studio-v92-conflict-banner" role="status"><span>⚠️ 检测到你刚修改了上方核心设定（${esc(anchorConflicts.join('、'))}）：点「${regenEditedLabel}」会直接抛弃旧方案里的过期外挂/流派重造，绝不把新旧设定混成四不像。</span><button type="button" class="primary-btn studio-wiz-mini-btn" data-wiz-regen-edited ${busyText?'disabled':''}>立即按新设定重构</button></div>`:''}
    ${directionNotice?`<p class="studio-wiz-status">${esc(directionNotice)}</p>`:''}
    <div class="studio-v33-dir-grid">${directions.map((d,i)=>{
     const gfObj=typeof d.golden_finger==='object'&&d.golden_finger?d.golden_finger:{name:'金手指',mechanism:String(d.golden_finger||''),hard_cost:''};
     const heroObj=typeof d.protagonist==='object'&&d.protagonist?d.protagonist:{name:String(d.protagonist_name||d.protagonist||'主角')};
     const foeObj=typeof d.antagonist==='object'&&d.antagonist?d.antagonist:{name:''};
     const sc=Number(d.chief_editor_score||84);
     return `<article class="studio-v33-dir-card${selectedDirIdx===i?' is-selected':''}" data-wiz-pick="${i}" role="button" tabindex="0" aria-pressed="${selectedDirIdx===i}">
      <div class="studio-v33-dir-top"><span class="record-tag">${esc(d.tag||`方向 ${i+1}`)}</span><span class="studio-pitch-score ${sc>=85?'is-high':'is-mid'}">主编 ${sc} 分</span></div>
      <strong>${esc(d.suggested_title?`《${d.suggested_title}》`:(d.title||`方案 ${i+1}`))}</strong>
      <p class="studio-v33-dir-hook">${esc(d.high_concept||d.premise||'')}</p>
      <div class="studio-v33-dir-meta"><span>👤 ${esc(heroObj.name||'主角')}${foeObj.name?` vs ${esc(foeObj.name)}`:''}</span><span>⚡ ${esc((gfObj.name?`${gfObj.name}：`:'')+(gfObj.mechanism||'').slice(0,52))}</span></div>
     </article>`;
    }).join('')}</div>
    ${curPickedDir?`<div class="studio-v92-pitch-brief">
     <div class="studio-v92-brief-head">
      <div>
       <span class="studio-v92-brief-badge">📋 金牌主编立项评估单 · 方向 ${selectedDirIdx+1} 全貌</span>
       <h5>${esc(curPickedDir.suggested_title?`《${curPickedDir.suggested_title}》`:(curPickedDir.title||`方向 ${selectedDirIdx+1}`))}</h5>
      </div>
      <div class="studio-wiz-sec-tools">
       ${authorRefineChipHtml('dir.whole',`方向 ${selectedDirIdx+1} 整套方案`,{kind:'direction',stage:'directions',btnText:'✨ 一句话微调本方案'})}
      </div>
     </div>
     ${curPickedDir.chief_editor_verdict?`<div class="studio-v92-verdict"><strong>🎯 主编实话点评（${Number(curPickedDir.chief_editor_score||85)} 分）：</strong><span>${esc(curPickedDir.chief_editor_verdict)}</span></div>`:''}
     ${curPickedDir.core_selling_point?`<div class="studio-v92-selling"><strong>🔥 核心追读卖点：</strong>${esc(curPickedDir.core_selling_point)}</div>`:''}
     ${curPickedDir.premise?`<div class="studio-v92-premise"><strong>📖 故事主线：</strong>${esc(curPickedDir.premise)}</div>`:''}
     <div class="studio-v92-brief-grid">
      <div class="studio-v92-brief-box">
       <strong>👤 开局主角：${esc(curPickedHero?.name||'主角')}</strong>
       <p>${esc([curPickedHero?.identity,curPickedHero?.personality?`性格：${curPickedHero.personality}`:'',curPickedHero?.desire?`目标：${curPickedHero.desire}`:'',curPickedHero?.flaw?`软肋/执念：${curPickedHero.flaw}`:''].filter(Boolean).join('｜'))}</p>
      </div>
      <div class="studio-v92-brief-box">
       <strong>⚔️ 初期强敌：${esc(curPickedAntag?.name||'首卷核心对手')}</strong>
       <p>${esc([curPickedAntag?.identity,curPickedAntag?.conflict_drive?`冲突动机：${curPickedAntag.conflict_drive}`:''].filter(Boolean).join('｜')||'在进入第 2 站地基时进一步展开细节')}</p>
      </div>
      <div class="studio-v92-brief-box">
       <strong>⚡ 金手指玩法：${esc(curPickedGf?.name||'核心外挂')}</strong>
       <p>${esc([curPickedGf?.mechanism,curPickedGf?.upgrade_path?`升级：${curPickedGf.upgrade_path}`:'',curPickedGf?.hard_cost?`规则阀门：${curPickedGf.hard_cost}`:''].filter(Boolean).join('｜'))}</p>
      </div>
      <div class="studio-v92-brief-box">
       <strong>🗺️ 开篇舞台与规矩${curPickedDir.location?`（${esc(curPickedDir.location)}）`:''}</strong>
       <p>${esc([curPickedDir.world_rule,curPickedDir.conflict?`全书矛盾：${curPickedDir.conflict}`:''].filter(Boolean).join('｜'))}</p>
      </div>
     </div>
     ${curG3.length?`<div class="studio-v92-g3-wrap">
      <div class="studio-v92-g3-head"><strong>🚀 黄金三章逐章打法（拿来就能直接开写）</strong>${curPickedDir.hook?`<span class="studio-v92-hook-pill">🪝 第1章断章钩子：${esc(curPickedDir.hook)}</span>`:''}</div>
      <div class="studio-v92-g3-grid">${curG3.slice(0,3).map((item,gi)=>`<div class="studio-v92-g3-card"><span>第 ${gi+1} 章</span><p>${esc(String(item).replace(/^第\s*[123一二三]\s*章[：:\s]*/,''))}</p></div>`).join('')}</div>
     </div>`:(curPickedDir.hook?`<div class="studio-v92-selling"><strong>🪝 第 1 章断章硬钩子：</strong>${esc(curPickedDir.hook)}</div>`:'')}
     ${curPickedDir.foreshadowing?`<div class="studio-v92-foreshadow"><strong>🕸️ 中后期长线大伏笔：</strong>${esc(curPickedDir.foreshadowing)}</div>`:''}
     <details class="studio-v92-edit-drawer" ${dirEditDrawerOpen?'open':''}>
      <summary data-wiz-edit-drawer>✏️ 手动修改当前方案的书名、梗概、主角或金手指</summary>
      <div class="studio-v49-dir-editor">
       <div class="studio-wiz-two-col">
        <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>拟定书名</span>${authorRefineChipHtml('dir.suggested_title','拟定书名',{stage:'directions',target:'#wizEditDirSugTitle'})}</span><input id="wizEditDirSugTitle" maxlength="60" value="${esc(curPickedDir.suggested_title||'')}"></label>
        <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>切入角短标题</span>${authorRefineChipHtml('dir.title','切入角短标题',{stage:'directions',target:'#wizEditDirTitle'})}</span><input id="wizEditDirTitle" maxlength="48" value="${esc(curPickedDir.title||'')}"></label>
       </div>
       <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>一句话卖点钩子</span>${authorRefineChipHtml('dir.high_concept','一句话卖点钩子',{stage:'directions',target:'#wizEditDirHook'})}</span><input id="wizEditDirHook" maxlength="260" value="${esc(curPickedDir.high_concept||'')}"></label>
       <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>故事主线梗概</span>${authorRefineChipHtml('dir.premise','故事主线梗概',{stage:'directions',target:'#wizEditDirPremise'})}</span><textarea id="wizEditDirPremise" rows="4">${escTextarea(curPickedDir.premise||'')}</textarea></label>
       <div class="studio-wiz-two-col">
        <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>主角姓名</span>${authorRefineChipHtml('dir.hero_name','主角姓名',{stage:'directions',target:'#wizEditDirHeroName'})}</span><input id="wizEditDirHeroName" maxlength="24" value="${esc(curPickedHero?.name||'')}"></label>
        <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>主角身份与处境</span>${authorRefineChipHtml('dir.hero_id','主角身份与处境',{stage:'directions',target:'#wizEditDirHeroId'})}</span><input id="wizEditDirHeroId" maxlength="120" value="${esc(curPickedHero?.identity||'')}"></label>
       </div>
       <div class="studio-wiz-two-col">
        <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>金手指名称</span>${authorRefineChipHtml('dir.gf_name','金手指名称',{stage:'directions',target:'#wizEditDirGfName'})}</span><input id="wizEditDirGfName" maxlength="60" value="${esc(curPickedGf?.name||'')}"></label>
        <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>金手指核心玩法</span>${authorRefineChipHtml('dir.gf_mech','金手指核心玩法',{stage:'directions',target:'#wizEditDirGfMech'})}</span><input id="wizEditDirGfMech" maxlength="300" value="${esc(curPickedGf?.mechanism||'')}"></label>
       </div>
      </div>
     </details>
     <div class="studio-bible-refine-bar"><input id="wizDirRefine" maxlength="400" value="${esc(directionRefine)}" placeholder="对当前方案哪里不满意？写一句具体意见（如：保留密室反杀、反派更有城府），回车立即精修本方案"><button type="button" class="ghost-btn studio-wiz-regen-edited-btn${(dirInputsDirty||anchorConflicts.length)?' is-dirty':''}" ${anchorConflicts.length?'data-wiz-regen-edited':'data-wiz-polish-current'} ${busyText?'disabled':''}>${regenEditedLabel}</button></div>
    </div>`:''}
   </section>`:'';
   const gfLibrary=getActiveGfLibrary(activeChannel);
   const validGfCat=(activeGfCat==='genre'||gfLibrary.some(c=>c.id===activeGfCat))?activeGfCat:'genre';
   const activeSubItems=(Array.isArray(activeGenreMeta.sub_genre_items)&&activeGenreMeta.sub_genre_items.length)
    ?activeGenreMeta.sub_genre_items
    :(activeGenreMeta.sub_genres||[]).map((name,idx)=>({name,heat_score:Math.max(86,96-idx),rec_score:Math.max(86,96-idx),composite_score:Math.max(86,96-idx),badge:'长青',is_live:false,reason:''}));
   const activeGfScoredList=validGfCat==='genre'
    ?((Array.isArray(activeGenreMeta.golden_finger_items)&&activeGenreMeta.golden_finger_items.length)
      ?[...activeGenreMeta.golden_finger_items]
      :(activeGenreMeta.golden_fingers||[]).map((name,idx)=>({name,heat_score:Math.max(86,96-idx),rec_score:Math.max(86,96-idx),composite_score:Math.max(86,96-idx),badge:'长青',is_live:false,reason:''})))
    :((gfLibrary.find(c=>c.id===validGfCat)?.scored_items)||(gfLibrary.find(c=>c.id===validGfCat)?.items||[]).map((name,idx)=>({name,heat_score:Math.max(86,96-idx),rec_score:Math.max(86,96-idx),composite_score:Math.max(86,96-idx),badge:'长青',is_live:false,reason:''})));
   if(validGfCat==='genre'&&!activeGfScoredList.some(x=>String(x.name||'').includes('无外挂')||String(x.name||'').includes('无系统'))){
    const tail=activeGfScoredList[activeGfScoredList.length-1];
    const h=Math.min(84,Number(tail?.heat_score||84));
    const r=Math.min(85,Number(tail?.rec_score||85));
    activeGfScoredList.push({name:'无外挂纯智斗',heat_score:h,rec_score:r,composite_score:Math.round((h*0.55+r*0.45)*100)/100,badge:'长青',is_live:false,reason:'零系统纯靠智商与博弈硬核破局'});
   }
   const renderScorePill=it=>{
    const h=Number(it?.heat_score||90),live=Boolean(it?.is_live);
    return live?`<span class="studio-v46-score-pill is-live">🆕 ${h}</span>`:'';
   };
   const buildScoreTitle=it=>{
    const h=Number(it?.heat_score||90),r=Number(it?.rec_score||90),c=Number(it?.composite_score||Math.round((h*0.55+r*0.45)*100)/100);
    const parts=[`热度分 ${h}`,`推荐分 ${r}`,`综合 ${c}`,it?.badge?`评级：${it.badge}`:''].filter(Boolean).join(' · ');
    return it?.reason?`${parts}｜${it.reason}`:parts;
   };
   const gfSelectedParts=String(s.goldenFinger||'').split(/\s*\+\s*/).map(x=>x.trim()).filter(Boolean);
   const customSelectedTropes=s.tropes.filter(t=>!(activeGenreMeta.sub_genres||[]).includes(t));
   const activeRankPlatLabel=activePlatMeta?activePlatMeta.label:'番茄小说（默认热榜）';
   const liveRadarBannerText=trendRefreshNotice||(activeGenreMeta.trend_summary?`📡 最新风口研判${activeGenreMeta.trend_updated_at?`（${String(activeGenreMeta.trend_updated_at).slice(0,16).replace('T',' ')}）`:''}：${activeGenreMeta.trend_summary}`:'');
   const visibleGenres=showAllGenres?channelGenres:channelGenres.filter((g,idx)=>idx<6||g.id===activeGenreMeta.id);
   const visibleSubItems=showAllSubAndGf?activeSubItems:activeSubItems.filter((it,idx)=>idx<6||s.tropes.includes(it.name));
   const visibleGfItems=showAllSubAndGf?activeGfScoredList:activeGfScoredList.filter((it,idx)=>idx<6||gfSelectedParts.includes(it.name)||s.goldenFinger===it.name);
   const allStylePresets=Array.isArray(catalogData?.style_presets)?catalogData.style_presets:[];
   const activeStyleObj=getActiveStylePreset(s);
   const recStyleId=recommendLocalStyleId(s);
   const lockBarChips=[
    `<span class="studio-v46-lock-chip is-core">${activeChannel==='female'?'女频':'男频'} · ${esc(activePlatMeta?activePlatMeta.label:'自动适配')} · ${esc(activeGenreMeta.label)}</span>`,
    activeStyleObj?`<span class="studio-v46-lock-chip is-core">🎨 文风：${esc(activeStyleObj.name)}${!s.stylePresetId?'（自动最配）':''}</span>`:'',
    s.tropes.length?`<span class="studio-v46-lock-chip is-locked">🔒 流派：${esc(s.tropes.join(' + '))}</span>`:'',
    s.goldenFinger?`<span class="studio-v46-lock-chip is-locked">🔒 金手指：${esc(s.goldenFinger)}</span>`:'',
    s.archetype?`<span class="studio-v46-lock-chip is-locked">🔒 底色：${esc(s.archetype)}</span>`:''
   ].filter(Boolean).join('');
   bodyHtml=`${proHtml}
   ${offlineNoticeHtml}
   <section class="studio-v33-hero-card studio-v44-charter-desk studio-v92-desk">
    <div class="studio-v44-step-block studio-v44-step-top">
     <div class="studio-v44-chan-switch" role="group" aria-label="男频女频物理隔离切换">
      <button type="button" class="studio-v44-chan-card${activeChannel==='male'?' is-active is-male':''}" data-wiz-channel="male" aria-pressed="${activeChannel==='male'}">
       <strong>🔥 男频连载（${MoyuStudioBookWizard.getChannelGenres('male',getActiveMatrix()).length} 大类）</strong><small>诸天长生·影视穿越·历史年代·仙侠领主·系统脑洞·怪谈</small>
      </button>
      <button type="button" class="studio-v44-chan-card${activeChannel==='female'?' is-active is-female':''}" data-wiz-channel="female" aria-pressed="${activeChannel==='female'}">
       <strong>🌸 女频言情（${MoyuStudioBookWizard.getChannelGenres('female',getActiveMatrix()).length} 大类）</strong><small>古言种田·现言职场·穿书年代·读心快穿·女强无限·星际</small>
      </button>
     </div>
     <div class="studio-v34-platform-bar">
      <div class="studio-v34-platform-row">
       <span class="studio-v33-mini-label">① 发书平台与核心题材</span>
       <div class="studio-v34-platform-pills" role="group" aria-label="选择目标发书平台">${MoyuStudioBookWizard.PLATFORMS.map(pl=>`<button type="button" class="studio-v34-plat-pill${s.platform===pl.id?' is-active':''}" data-wiz-platform="${esc(pl.id)}" aria-pressed="${s.platform===pl.id}" title="${esc(pl.desc)}">${pl.icon} ${esc(pl.label)}</button>`).join('')}</div>
       <span id="wizPresetBadge" class="studio-v33-preset-pill" data-wiz-toggle-pro role="button" tabindex="0" title="点击展开商业提示词与人称规格">${esc(s.wordsPerChapter)}字/章 · ${esc(s.povLabel)} ▾</span>
      </div>
      <p id="wizPlatformAutoNote" class="studio-v34-plat-hint${autoDetectedPlatformNote?' is-detected':''}">${esc(platHintText)}</p>
     </div>
     <div class="studio-v44-block-head">
      <div>
       <strong>题材大类（${esc(activeGenreMeta.label)}：${esc(activeGenreMeta.tagline)}）</strong>
      </div>
      <div class="studio-v46-block-tools">
       ${channelGenres.length>6?`<button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-more-genres>${showAllGenres?'收起部分题材 ▴':`展开全部 ${channelGenres.length} 类 ▾`}</button>`:''}
       <button type="button" class="studio-tpl-pill studio-v46-refresh-btn${trendRefreshing?' is-loading':''}" data-wiz-refresh-trends ${trendRefreshing||busyText?'disabled':''} title="拉取本类最新热门风口">${trendRefreshing?'⏳ 更新风口中…':'🔄 更新风口'}</button>
      </div>
     </div>
     ${liveRadarBannerText?`<div class="studio-v46-trend-bar" id="wizTrendRadarBar" role="status">${esc(liveRadarBannerText)}</div>`:''}
     <div class="studio-wiz-pills studio-v44-genre-pills" role="group" aria-label="选择当前频道专属题材">${visibleGenres.map(g=>`<button type="button" class="studio-tpl-pill studio-v44-genre-pill${activeGenreMeta.id===g.id?' is-active':''}" data-wiz-genre="${esc(g.id)}" data-heat-score="${g.heat_score||90}" data-rec-score="${g.rec_score||90}" data-composite-score="${g.composite_score||90}" aria-pressed="${activeGenreMeta.id===g.id}" title="${esc(`${g.tagline||''}｜${buildScoreTitle(g)}`)}"><span>${esc(g.label)}</span>${renderScorePill(g)}</button>`).join('')}</div>
     ${allStylePresets.length?`<div class="studio-v92-style-bar">
      <div class="studio-v92-style-head">
       <div>
        <strong>🎨 本书专属流派文风（立项与写正文全程同频）</strong>
        <small>${activeStyleObj?`${esc(activeStyleObj.name)} · ${esc(activeStyleObj.master_vibe)} — ${esc(activeStyleObj.summary)}`:'自动匹配最适合当前平台与题材的大神笔法'}</small>
       </div>
       <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-toggle-styles>${showStylePicker?'收起文风库 ▴':'切换专属文风 ▾'}</button>
      </div>
      ${showStylePicker?`<div class="studio-v92-style-pills" role="group" aria-label="选择专属流派文风">
       <button type="button" class="studio-tpl-pill${!s.stylePresetId?' is-active':''}" data-wiz-style-pick="">✨ 自动随书最配</button>
       ${allStylePresets.map(st=>`<button type="button" class="studio-tpl-pill${(s.stylePresetId===st.id||(!s.stylePresetId&&st.id===recStyleId))?' is-active':''}" data-wiz-style-pick="${esc(st.id)}" title="${esc(`${st.master_vibe}｜${st.rhythm_rule}`)}">${st.id===recStyleId?'⭐ ':''}${esc(st.name)}</button>`).join('')}
      </div>`:''}
     </div>`:''}
    </div>

    <div class="studio-v44-step-block studio-v44-step-seed studio-v92-seed-hero">
     <div class="studio-v44-block-head">
      <strong>② 先说你想写什么故事 / 核心脑洞 <small>（写得越具体，主编出的方案越有活人味；留空也可按所选题材发散）</small></strong>
      <div class="studio-wiz-sec-tools">
       <label class="studio-v33-title-inline studio-v44-title-inline"><span>暂定书名</span><input id="wizBookTitle" maxlength="100" value="${esc(title)}" placeholder="${MoyuStudioBookWizard.isFastDopaminePlatform(s.platform)?'留空，AI按番茄公式起爆款长名':'留空，由 AI 按本题材起高点击书名'}">${authorRefineChipHtml('idea.title','暂定书名',{stage:'directions',target:'#wizBookTitle',hideWhenEmpty:true})}</label>
      </div>
     </div>
     <div class="studio-wiz-field studio-v49-compact-field">
      <span class="studio-wiz-field-head"><span>你的故事想法、核心矛盾或想写的开篇场景</span>${authorRefineChipHtml('idea.hint','核心脑洞与特殊要求',{stage:'directions',target:'#wizHint',hideWhenEmpty:true})}</span>
      <textarea id="wizHint" class="studio-v33-idea-input" rows="3" maxlength="3000" placeholder="${esc(activeGenreMeta.seed_placeholder||'例如：主角是华山派后厨烧火四十年的无名杂役，靠不老不死和慢熬内力，在笑傲江湖里一步步熬走三代反派……')}">${escTextarea(s.hint)}</textarea>
     </div>
     <div class="studio-v33-seeds-bar">
      <span class="studio-v33-seeds-label">灵感参考：</span>
      ${visibleSeeds.map((sd,idx)=>`<button type="button" class="studio-v33-seed-chip" data-wiz-seed-pick="${idx}" title="${esc(sd.seed||'')}">✨ ${esc(sd.title_hint||String(sd.seed||'').slice(0,18))}</button>`).join('')}
      ${seedPool.length>3?'<button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-seed-shuffle>🎲 换一批</button>':''}
     </div>
    </div>

    <div class="studio-v44-step-block">
     <div class="studio-v44-block-head">
      <strong>③ 精选细分流派、主角底色与核心金手指 <small>（按需点选锁死，不选则由主编自由发挥）</small></strong>
      <div class="studio-v46-block-tools">
       <button type="button" class="studio-tpl-pill studio-v45-combo-btn${gfComboMode?' is-active':''}" data-wiz-gf-combo aria-pressed="${gfComboMode}" title="开启后可叠加 2 个外挂">🔗 双外挂${gfComboMode?'已开':''}</button>
       <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-more-tags>${showAllSubAndGf?'收起全量标签 ▴':'展开全量与外挂百宝箱 ▾'}</button>
      </div>
     </div>
     <div class="studio-v44-sub-stack">
      <div class="studio-v44-sub-row">
       <span class="studio-v33-mini-label">细分流派（已选 ${s.tropes.length}/4）</span>
       <div class="studio-wiz-pills">
        ${visibleSubItems.map(it=>`<button type="button" class="studio-tpl-pill studio-v46-scored-pill${it.is_live?' is-live-item':''}" data-wiz-subgenre="${esc(it.name)}" data-heat-score="${it.heat_score}" data-rec-score="${it.rec_score}" data-composite-score="${it.composite_score}" aria-pressed="${s.tropes.includes(it.name)}" title="${esc(buildScoreTitle(it))}"><span>${esc(it.name)}</span>${renderScorePill(it)}</button>`).join('')}
        ${customSelectedTropes.map(ct=>`<button type="button" class="studio-tpl-pill studio-v45-custom-tag" data-wiz-subgenre="${esc(ct)}" aria-pressed="true" title="点击取消">✦ ${esc(ct)} ×</button>`).join('')}
       </div>
       ${showAllSubAndGf?`<div class="studio-v45-custom-sub-bar">
        <input id="wizCustomSubgenre" maxlength="24" value="${esc(customSubgenreDraft)}" placeholder="+ 自定义细分切口（如：港综长生 / 九叔民国 / 凡人慢穿），回车添加">
        <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-add-subgenre>＋ 添加流派</button>
       </div>`:''}
      </div>
      <div class="studio-v44-sub-row">
       <span class="studio-v33-mini-label">主角与爽点底色</span>
       <div class="studio-wiz-pills">${channelTones.map(tn=>`<button type="button" class="studio-tpl-pill" data-wiz-tone="${esc(tn)}" aria-pressed="${s.archetype===tn}">${esc(tn)}</button>`).join('')}</div>
      </div>
      <div class="studio-v44-sub-row">
       <span class="studio-v33-mini-label">核心金手指（点击即切换，不与旧挂混杂）</span>
       ${showAllSubAndGf?`<div class="studio-v45-gf-tabs" role="tablist" aria-label="金手指分类百宝箱">
        <button type="button" role="tab" class="studio-v45-gf-tab${validGfCat==='genre'?' is-active':''}" data-wiz-gf-cat="genre" aria-selected="${validGfCat==='genre'}">🔥 本题材精选（${(activeGenreMeta.golden_fingers||[]).length}）</button>
        ${gfLibrary.map(cat=>`<button type="button" role="tab" class="studio-v45-gf-tab${validGfCat===cat.id?' is-active':''}" data-wiz-gf-cat="${esc(cat.id)}" aria-selected="${validGfCat===cat.id}">${esc(cat.label)}</button>`).join('')}
       </div>`:''}
       <div class="studio-wiz-pills studio-v44-gf-pills" role="group" aria-label="选择核心金手指">${visibleGfItems.map(it=>{
        const gf=it.name;
        const on=gfSelectedParts.includes(gf)||s.goldenFinger===gf;
        return `<button type="button" class="studio-tpl-pill studio-v44-gf-chip studio-v46-scored-pill${on?' is-active':''}${it.is_live?' is-live-item':''}" data-wiz-gf-chip="${esc(gf)}" data-heat-score="${it.heat_score}" data-rec-score="${it.rec_score}" data-composite-score="${it.composite_score}" aria-pressed="${on}" title="${esc(buildScoreTitle(it))}"><span>⚡ ${esc(gf)}</span>${renderScorePill(it)}</button>`;
       }).join('')}</div>
       <div class="studio-wiz-field studio-v49-compact-field">
        <span class="studio-wiz-field-head"><span>手写或叠加专属外挂</span>${authorRefineChipHtml('idea.golden_finger','核心金手指设定',{stage:'directions',target:'#wizGoldenFinger',hideWhenEmpty:true})}</span>
        <textarea id="wizGoldenFinger" class="studio-v44-gf-input studio-v94-gf-textarea" rows="${(s.goldenFinger||'').length>60||(s.goldenFinger||'').includes('\n')?4:2}" maxlength="1200" placeholder="点上方快选或手写专属外挂（支持多行详解，最高 1200 字；留空则由主编为你量身设计 3 种正宗玩法）">${escTextarea(s.goldenFinger)}</textarea>
       </div>
      </div>
     </div>
    </div>

    <div id="wizConfirmLockBar" class="studio-v46-lock-bar" role="region" aria-label="发散锁定确认单">
     <div class="studio-v46-lock-head"><strong>🔒 当前立项锚点</strong><span>${(s.tropes.length||s.goldenFinger||s.archetype)?'已锁死上述标签，全部 3 套方案严格围绕它们展开绝不跑偏。':'当前为自由发散状态，主编会在本题材内给你 3 个风格迥异的高张力切口。'}</span></div>
     <div class="studio-v46-lock-chips">${lockBarChips}</div>
    </div>
    ${!authorHubActive&&!isExtend&&!isFreshProject()?`<div class="studio-wiz-target"><label><input type="radio" name="wizTarget" value="new" ${targetMode==='new'?'checked':''}> 新建一本独立新书（不影响当前作品）</label><label><input type="radio" name="wizTarget" value="current" ${targetMode==='current'?'checked':''}> 在当前作品《${esc(state.project.title)}》上重新立项</label></div>`:''}
   </section>
   ${dirCardsHtml}
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=directions.length
    ?`<button type="button" class="primary-btn" data-wiz-to-foundation ${busyText?'disabled':''}>选定方向 ${selectedDirIdx+1}，拍板「${esc(activeGenreMeta.label)}」专属地基 →</button>`
    :`<button type="button" class="ghost-btn" data-wiz-direct-foundation ${busyText?'disabled':''}>跳过选方向，直接生成专属地基 →</button><button type="button" class="primary-btn" data-wiz-gen-directions ${busyText?'disabled':''}>✨ 按确诊方向发散 3 套方案 →</button>`;
  }else if(step==='foundation'&&foundation){
   const gf=foundation.golden_finger||{name:'',mechanism:'',hard_cost:'',growth_path:''};
   const wv=foundation.worldview||{era_and_stage:'',core_rules:'',factions_and_conflict:'',narrative_iron_rules:''};
   const chars=Array.isArray(foundation.characters)?foundation.characters:[];
   const isFastPlat=MoyuStudioBookWizard.isFastDopaminePlatform(s.platform)||selectedPresetId==='fanqie-golden3-hook';
   const pillars=foundation.foundation_pillars||activeGenreMeta.foundation_pillars||{};
   const pEra=pillars.era_and_stage||{label:'① 核心舞台与开局小地图',placeholder:''};
   const pRules=pillars.core_rules||{label:'② 底层运转法则 / 力量边界',placeholder:''};
   const pFac=pillars.factions_and_conflict||{label:'③ 核心势力与核心矛盾',placeholder:''};
   const pIron=pillars.narrative_iron_rules||{label:'④ 本书叙事铁律',placeholder:''};
   bodyHtml=`${proHtml}
   ${offlineNoticeHtml}
   <div class="studio-v33-step-banner"><strong>🧱 第 2 站：${activeChannel==='female'?'女频':'男频'} · ${esc(activeGenreMeta.label)} 专属地基四柱${s.platformLabel?` × ${esc(s.platformLabel)}`:''}${fmtStageSourceTag(foundationSource,foundationModelUsed,foundationTelemetry)?` · ${esc(fmtStageSourceTag(foundationSource,foundationModelUsed,foundationTelemetry))}`:''}</strong><span>每个输入框右上角都可点「✨ 微调」单独精修；手动改动后，在底部点一次「🔄 按改动与意见重修地基」即可联动对齐全地基。</span></div>
   <div class="studio-v33-top-meta">
    <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>确定书名</span>${authorRefineChipHtml('found.title','确定书名',{stage:'foundation',target:'#wizFoundTitle'})}</span><input id="wizFoundTitle" maxlength="100" value="${esc(foundation.title||title)}"></label>
    <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>一句话高概念钩子</span>${authorRefineChipHtml('found.hook','一句话高概念钩子',{stage:'foundation',target:'#wizFoundHook'})}</span><input id="wizFoundHook" maxlength="300" value="${esc(foundation.one_line_hook||'')}"></label>
   </div>
   <div class="studio-v33-found-grid">
    <section class="studio-v33-card">
     <div class="studio-v33-card-head"><strong>${isFastPlat?'⚡ 核心金手指（趣味机制 · 零憋屈）':'⚡ 核心金手指（机制与限制）'}</strong><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-regen-part="golden_finger" ${busyText?'disabled':''}>↻ 换一套金手指</button></div>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>金手指名称</span>${authorRefineChipHtml('found.gf.name','金手指名称',{stage:'foundation',target:'#wizGfName'})}</span><input id="wizGfName" maxlength="60" value="${esc(gf.name||'')}"></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>核心机制与爽点</span>${authorRefineChipHtml('found.gf.mechanism','核心机制与爽点',{stage:'foundation',target:'#wizGfMech'})}</span><textarea id="wizGfMech" rows="2">${escTextarea(gf.mechanism||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>${isFastPlat?'趣味触发条件 / 爽点阀门（零憋屈，禁折寿虐主）':'硬代价与限制（防崩盘锁）'}</span>${authorRefineChipHtml('found.gf.hard_cost','触发条件与规则阀门',{stage:'foundation',target:'#wizGfCost'})}</span><textarea id="wizGfCost" rows="2">${escTextarea(gf.hard_cost||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>成长升级路线</span>${authorRefineChipHtml('found.gf.growth_path','成长升级路线',{stage:'foundation',target:'#wizGfGrowth'})}</span><input id="wizGfGrowth" maxlength="300" value="${esc(gf.growth_path||'')}"></label>
    </section>
    <section class="studio-v33-card">
     <div class="studio-v33-card-head"><strong>🌍 ${esc(activeGenreMeta.label)} · 专属世界观四柱地基</strong><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-sync-part="worldview" ${busyText?'disabled':''} title="按你当前的金手指与书名重算世界观四柱">↻ 按金手指重算世界观</button></div>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>${esc(pEra.label)}</span>${authorRefineChipHtml('found.wv.era_and_stage',pEra.label,{stage:'foundation',target:'#wizWvEra'})}</span><textarea id="wizWvEra" rows="2" placeholder="${esc(pEra.placeholder||'')}">${escTextarea(wv.era_and_stage||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>${esc(pRules.label)}</span>${authorRefineChipHtml('found.wv.core_rules',pRules.label,{stage:'foundation',target:'#wizWvRules'})}</span><textarea id="wizWvRules" rows="2" placeholder="${esc(pRules.placeholder||'')}">${escTextarea(wv.core_rules||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>${esc(pFac.label)}</span>${authorRefineChipHtml('found.wv.factions_and_conflict',pFac.label,{stage:'foundation',target:'#wizWvFactions'})}</span><textarea id="wizWvFactions" rows="2" placeholder="${esc(pFac.placeholder||'')}">${escTextarea(wv.factions_and_conflict||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>${esc(pIron.label)}</span>${authorRefineChipHtml('found.wv.narrative_iron_rules',pIron.label,{stage:'foundation',target:'#wizWvIron'})}</span><input id="wizWvIron" maxlength="300" placeholder="${esc(pIron.placeholder||'')}" value="${esc(wv.narrative_iron_rules||'')}"></label>
    </section>
   </div>
   <section class="studio-v33-card studio-v33-chars-card">
    <div class="studio-v33-card-head"><strong>👤 核心人物组（${chars.length} 位）</strong><div class="studio-wiz-sec-tools"><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-add-char>＋ 加人物</button><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-sync-part="characters" ${busyText?'disabled':''} title="按你当前的金手指与世界观重算核心人物组">↻ 按设定重算人物</button></div></div>
    <div class="studio-v33-char-list">${chars.map((ch,idx)=>`<div class="studio-v33-char-row" data-found-char-idx="${idx}">
     <div class="studio-v33-char-top"><input class="studio-v33-char-role" data-char-f="role" value="${esc(ch.role||'人物')}" placeholder="定位"><input class="studio-v33-char-name" data-char-f="name" value="${esc(ch.name||'')}" placeholder="姓名"><input class="studio-v33-char-id" data-char-f="identity" value="${esc(ch.identity||'')}" placeholder="开局身份与处境">${authorRefineChipHtml(`found.char.${idx}`,`人物「${ch.name||ch.role||`第${idx+1}位`}」`,{kind:'character',stage:'foundation',btnText:'✨ 微调'})}${chars.length>1?`<button type="button" class="icon-btn studio-v33-char-del" data-wiz-del-char="${idx}" title="移除该人物">×</button>`:''}</div>
     <div class="studio-v33-char-sub"><input data-char-f="personality" value="${esc(ch.personality||'')}" placeholder="性格底线、做派与说话口吻"><input data-char-f="desire" value="${esc(ch.desire||'')}" placeholder="核心欲望与动机"><input data-char-f="flaw" value="${esc(ch.flaw||'')}" placeholder="弱点 / 执念 / 可被反制的破绽"></div>
    </div>`).join('')}</div>
   </section>
   <div class="studio-bible-refine-bar"><input id="wizFoundRefine" maxlength="400" value="${esc(foundationRefine)}" placeholder="想整体调整地基？写一句要求（留空则直接按上方手改联动对齐全地基），回车生效"><button type="button" class="ghost-btn" data-wiz-sync-part="all" ${busyText?'disabled':''}>🔄 按改动与意见重修地基</button></div>
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=`<button type="button" class="ghost-btn" data-wiz-jump="idea" ${busyText?'disabled':''}>← 回第 1 站</button><button type="button" class="primary-btn" data-wiz-to-outline ${busyText?'disabled':''}>🔒 锁定地基，生成总纲与首卷大纲 →</button>`;
  }else if(step==='outline'&&outlineData){
   const vol=outlineData.volume||{title:'第 1 卷',summary:'',climax_goal:'',beats:[]};
   const beats=Array.isArray(vol.beats)?vol.beats:[];
   const threads=Array.isArray(outlineData.plot_threads)?outlineData.plot_threads:[];
   bodyHtml=`${proHtml}
   ${offlineNoticeHtml}
   <div class="studio-v33-step-banner"><strong>🗺️ 第 3 站：总纲与首卷节奏骨架${fmtStageSourceTag(outlineSource,outlineModelUsed,outlineTelemetry)?` · ${esc(fmtStageSourceTag(outlineSource,outlineModelUsed,outlineTelemetry))}`:''}</strong><span>每项右上角均可点「✨ 微调」精准改写；手改总纲或首卷后，点各卡「↻ 重算」或底部「🔄 按改动与意见重修总纲」绝不覆盖你保留的设定。</span></div>
   <div class="studio-v33-found-grid">
    <section class="studio-v33-card">
     <div class="studio-v33-card-head"><strong>🎯 全书核心总纲</strong><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-outline-part="master" ${busyText?'disabled':''}>↻ 重算总纲</button></div>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>全书主线梗概</span>${authorRefineChipHtml('outline.master_synopsis','全书主线梗概',{stage:'outline',target:'#wizOutlineSynopsis'})}</span><textarea id="wizOutlineSynopsis" rows="5">${escTextarea(outlineData.master_synopsis||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>核心商业爽点与期待感</span>${authorRefineChipHtml('outline.core_selling_point','核心商业爽点',{stage:'outline',target:'#wizOutlineSelling'})}</span><input id="wizOutlineSelling" maxlength="400" value="${esc(outlineData.core_selling_point||'')}"></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>全书分卷升级路线（含各卷世界/字数/战力梯队）</span>${authorRefineChipHtml('outline.volume_roadmap','全书分卷升级路线',{stage:'outline',target:'#wizOutlineRoadmap'})}</span><textarea id="wizOutlineRoadmap" rows="5">${escTextarea(outlineData.volume_roadmap||'')}</textarea></label>
    </section>
    <section class="studio-v33-card">
     <div class="studio-v33-card-head"><strong>📑 首卷大纲与卷末高潮</strong><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-outline-part="volume" ${busyText?'disabled':''}>↻ 重算首卷</button></div>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>本卷名称</span>${authorRefineChipHtml('outline.vol.title','本卷名称',{stage:'outline',target:'#wizOutlineVolTitle'})}</span><input id="wizOutlineVolTitle" maxlength="100" value="${esc(vol.title||'')}"></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>本卷主线推进</span>${authorRefineChipHtml('outline.vol.summary','本卷主线推进',{stage:'outline',target:'#wizOutlineVolSummary'})}</span><textarea id="wizOutlineVolSummary" rows="3">${escTextarea(vol.summary||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>卷末大高潮与反转</span>${authorRefineChipHtml('outline.vol.climax_goal','卷末大高潮与反转',{stage:'outline',target:'#wizOutlineVolClimax'})}</span><textarea id="wizOutlineVolClimax" rows="2">${escTextarea(vol.climax_goal||'')}</textarea></label>
    </section>
   </div>
   <section class="studio-v33-card">
    <div class="studio-v33-card-head"><strong>🧭 首卷完整施工指南（建书时一次性写满卷纲全部 7 字段）</strong><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-outline-part="volume" ${busyText?'disabled':''}>↻ 重算首卷指南</button></div>
    <div class="studio-wiz-two-col">
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>支线与配角暗线</span></span><textarea id="wizOutlineBranchLines" rows="2" placeholder="本卷 2–3 条支线暗线与配角成长线">${escTextarea(vol.branch_lines||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>本卷写作指南与节奏配比</span></span><textarea id="wizOutlineVolRules" rows="2" placeholder="金手指表现方式、视角纪律与每章节奏要求">${escTextarea(vol.volume_rules||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>本卷风格禁区与战力红线</span></span><textarea id="wizOutlineNegBans" rows="2" placeholder="绝不能写崩、提前透支或违背的底线">${escTextarea(vol.negative_style_bans||'')}</textarea></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>卷末人物状态快照</span></span><textarea id="wizOutlineEndSnap" rows="2" placeholder="卷末主角实力、核心筹码、伤势与关系落点">${escTextarea(vol.target_entity_snapshot||'')}</textarea></label>
    </div>
   </section>
   <section class="studio-v33-card">
    <div class="studio-v33-card-head"><strong>🥁 本卷四幕节奏节拍</strong><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-outline-part="beats" ${busyText?'disabled':''}>↻ 重算四幕节拍</button></div>
    <div class="studio-v33-beats-grid">${beats.map((b,idx)=>`<div class="studio-v33-beat-item" data-outline-beat-idx="${idx}"><div class="studio-wiz-field-head"><input data-beat-f="stage" value="${esc(b.stage||`阶段 ${idx+1}`)}">${authorRefineChipHtml(`outline.beat.${idx}`,`第 ${idx+1} 幕节拍`,{kind:'beat',stage:'outline'})}</div><textarea data-beat-f="goal" rows="2">${escTextarea(b.goal||'')}</textarea></div>`).join('')}</div>
   </section>
   <section class="studio-v33-card">
    <div class="studio-v33-card-head"><strong>🚩 预埋长线伏笔（勾选后自动写入「情节与伏笔」）</strong><div class="studio-wiz-sec-tools"><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-add-thread>＋ 新增伏笔</button><button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-outline-part="plot_threads" ${busyText?'disabled':''}>↻ 重算伏笔</button></div></div>
    <div class="studio-v33-thread-list">${threads.map((th,idx)=>`<div class="studio-v33-thread-row" data-outline-thread-idx="${idx}"><input type="checkbox" data-wiz-thread-check="${idx}" ${checkedThreadIndices.has(idx)?'checked':''}><input class="studio-v33-thread-title" data-thread-f="title" value="${esc(th.title||'')}"><input class="studio-v33-thread-text" data-thread-f="text" value="${esc(th.text||'')}">${authorRefineChipHtml(`outline.thread.${idx}`,`伏笔「${th.title||idx+1}」`,{kind:'thread',stage:'outline'})}${threads.length>1?`<button type="button" class="icon-btn studio-v33-thread-del" data-wiz-del-thread="${idx}" title="移除该伏笔">×</button>`:''}</div>`).join('')}</div>
   </section>
   <div class="studio-bible-refine-bar"><input id="wizOutlineRefine" maxlength="400" value="${esc(outlineRefine)}" placeholder="对总纲或卷末高潮有新想法？写一句调整意见（留空按上方手改联动重修），回车生效"><button type="button" class="ghost-btn" data-wiz-regen-outline ${busyText?'disabled':''}>🔄 按改动与意见重修总纲</button></div>
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   actionsHtml=`<button type="button" class="ghost-btn" data-wiz-jump="foundation" ${busyText?'disabled':''}>← 回第 2 站改地基</button>
    <div class="studio-v33-count-pick"><span>开局章纲：</span>${[3,5,8].map(n=>`<button type="button" class="studio-tpl-pill" data-wiz-count="${n}" aria-pressed="${openingCount===n}">${n} 章</button>`).join('')}</div>
    <button type="button" class="primary-btn" data-wiz-to-chapters ${busyText?'disabled':''}>🔒 锁定总纲，生成黄金前 ${openingCount} 章章纲 →</button>`;
  }else if(step==='chapters'){
   bodyHtml=`${proHtml}
   ${offlineNoticeHtml}
   <div class="studio-v33-step-banner is-ready"><strong>📖 第 4 站：黄金前 ${openingChapters.length} 章可执行章纲${fmtStageSourceTag(chaptersSource,chaptersModelUsed,chaptersTelemetry)?` · ${esc(fmtStageSourceTag(chaptersSource,chaptersModelUsed,chaptersTelemetry))}`:''}</strong><span>每章及每个字段右上角均可点「✨ 微调」；手改某章剧情或断章钩子后，点「↻ 顺延重算后续章」即可无缝承接。</span></div>
   <div class="studio-v33-ch-list">${openingChapters.map((ch,idx)=>`<article class="studio-v33-ch-card" data-wiz-ch-idx="${idx}">
    <div class="studio-v49-ch-bar">
     <span class="studio-v49-ch-badge">第 ${idx+1} 章施工卡</span>
     <div class="studio-wiz-sec-tools">
      ${authorRefineChipHtml(`ch.${idx}.whole`,`第 ${idx+1} 章整章章纲`,{kind:'chapter',stage:'chapters',btnText:'✨ 微调本章'})}
      ${idx<openingChapters.length-1?`<button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-regen-ch-after="${idx}" ${busyText?'disabled':''} title="保留前 ${idx+1} 章手改内容不动，严格承接本章最新钩子重算第 ${idx+2} 章及后续">↻ 顺延重算后续章</button>`:''}
     </div>
    </div>
    <div class="studio-v33-ch-head">
     <div class="studio-wiz-field studio-v49-compact-field"><span class="studio-wiz-field-head"><span>章名</span>${authorRefineChipHtml(`ch.${idx}.title`,`第 ${idx+1} 章章名`,{stage:'chapters',target:`[data-wiz-ch-idx="${idx}"] [data-ch-f="title"]`})}</span><input class="studio-v33-ch-title" data-ch-f="title" value="${esc(ch.title||`第 ${idx+1} 章`)}"></div>
     <div class="studio-wiz-field studio-v49-compact-field"><span class="studio-wiz-field-head"><span>视角</span></span><input class="studio-v33-ch-pov" data-ch-f="pov" value="${esc(ch.pov||'')}" placeholder="视角"></div>
    </div>
    <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>📌 本章核心冲突与目标</span>${authorRefineChipHtml(`ch.${idx}.goal`,`第 ${idx+1} 章核心目标`,{stage:'chapters',target:`[data-wiz-ch-idx="${idx}"] [data-ch-f="goal"]`})}</span><textarea data-ch-f="goal" rows="2">${escTextarea(ch.goal||'')}</textarea></label>
    <div class="studio-wiz-two-col">
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>🔥 爽点 / 压迫节拍</span>${authorRefineChipHtml(`ch.${idx}.beat`,`第 ${idx+1} 章爽点节拍`,{stage:'chapters',target:`[data-wiz-ch-idx="${idx}"] [data-ch-f="conflict_beat"]`})}</span><input data-ch-f="conflict_beat" value="${esc(ch.conflict_beat||'')}"></label>
     <label class="studio-wiz-field"><span class="studio-wiz-field-head"><span>🪝 章末断章钩子</span>${authorRefineChipHtml(`ch.${idx}.hook`,`第 ${idx+1} 章断章钩子`,{stage:'chapters',target:`[data-wiz-ch-idx="${idx}"] [data-ch-f="hook"]`})}</span><input data-ch-f="hook" value="${esc(ch.hook||'')}"></label>
    </div>
    ${Array.isArray(ch.scenes)&&ch.scenes.length?`<details class="studio-v33-scenes-drawer"><summary>🎬 查看/微调本章 ${ch.scenes.length} 个分场施工点</summary><div class="studio-v33-scenes-list">${ch.scenes.map((sc,si)=>`<div class="studio-v33-scene-row" data-wiz-sc-idx="${si}"><input data-sc-f="title" value="${esc(sc.title||`场景 ${si+1}`)}" placeholder="场景名"><input data-sc-f="location" value="${esc(sc.location||'')}" placeholder="地点"><input data-sc-f="goal" value="${esc(sc.goal||'')}" placeholder="本场推进目标">${authorRefineChipHtml(`ch.${idx}.sc.${si}`,`第 ${idx+1} 章场景 ${si+1}`,{kind:'scene',stage:'chapters'})}</div>`).join('')}</div></details>`:''}
   </article>`).join('')}</div>
   <div class="studio-bible-refine-bar"><input id="wizChapRefine" maxlength="400" value="${esc(chaptersRefine)}" placeholder="想把第 1 章开头写得更炸、或调整某章反转？写一句意见（留空按上方手改重修），回车生效"><button type="button" class="ghost-btn" data-wiz-regen-chapters ${busyText?'disabled':''}>🔄 按改动与意见重修章纲</button></div>
   ${busyText?`<p class="studio-wiz-status" role="status">${esc(busyText)}</p>`:''}${errorText?`<p class="form-error" role="alert">${esc(errorText)}</p>`:''}`;
   const canAutoStartWrite=plannerConfigured&&authorAIModelConfigured();
   actionsHtml=canAutoStartWrite
    ?`<button type="button" class="ghost-btn" data-wiz-jump="outline" ${busyText?'disabled':''}>← 回第 3 站改总纲</button><button type="button" class="ghost-btn" data-wiz-finalize ${busyText?'disabled':''}>仅建书进工作台</button><button type="button" class="primary-btn" data-wiz-finalize-and-write ${busyText?'disabled':''}>🚀 锁定建书并立即开工写${isExtend?'本卷首章':'第 1 章'}</button>`
    :`<button type="button" class="ghost-btn" data-wiz-jump="outline" ${busyText?'disabled':''}>← 回第 3 站改总纲</button><button type="button" class="primary-btn" data-wiz-finalize ${busyText?'disabled':''}>🚀 锁定设定，进入工作台开写${isExtend?'本卷首章':'第 1 章'}</button>`;
  }
  return {stepperItemsHtml,bodyHtml,actionsHtml,plannerConfigured};
}
