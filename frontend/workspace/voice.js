'use strict';

// 文风与样本。

/* ========== Studio 第二阶段核心引擎：文风样本仿写 / 反AI套话 / 双版PK / 额度账单 / 首屏三步引导 ========== */
const MoyuStudioVoiceProfile=(()=>{
 const KEY_PREFIX='moyu.studio.voice.';
 const DEFAULT_BANNED_CLICHES=[
  '嘴角勾起一抹','眼神微眯','空气仿佛凝固','修长的手指','眼底闪过一丝',
  '不易察觉的','心中暗道','宛如雕塑',
  '莫名的情绪','低沉而富有磁性','嘴角微微上扬','瞳孔骤缩','浑身一震',
  '泛起一丝涟漪','空气中弥漫着','宛如实质','划破寂静','目光如炬',
  '仿佛要将人看穿','一丝若有若无','内心掀起惊涛骇浪','冷笑一声',
  '淡淡地说','缓缓开口','声音不大却','令人毛骨悚然','恐怖如斯'
 ];
 const DEEPSEEK_TICS=['没说话','没有说话','半晌','缓缓','淡淡','微微','顿了顿','静了','没动'];
 const catalogCache=new Map();
 function loadProfile(pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{
   const raw=JSON.parse(localStorage.getItem(KEY_PREFIX+pid)||'{}');
   return {
    sampleText:typeof raw.sampleText==='string'?raw.sampleText.slice(0,3000):'',
    antiAiEnabled:raw.antiAiEnabled!==false,
    renweiEnabled:raw.renweiEnabled!==false,
    autoTempEnabled:raw.autoTempEnabled!==false,
    presetId:typeof raw.presetId==='string'?raw.presetId.slice(0,80):'',
    platformOverride:typeof raw.platformOverride==='string'?raw.platformOverride.slice(0,40):'',
    customBanned:Array.isArray(raw.customBanned)?raw.customBanned.map(s=>String(s||'').trim()).filter(Boolean).slice(0,60):[],
    styleNote:typeof raw.styleNote==='string'?raw.styleNote.slice(0,300):''
   };
  }catch{return {sampleText:'',antiAiEnabled:true,renweiEnabled:true,autoTempEnabled:true,presetId:'',platformOverride:'',customBanned:[],styleNote:''}}
 }
 function saveProfile(patch,pid=typeof requestedProject==='string'?requestedProject:'default',{requireStorage=false}={}){
  const next={...loadProfile(pid),...(patch||{})};
  next.sampleText=String(next.sampleText||'').slice(0,3000);
  next.styleNote=String(next.styleNote||'').slice(0,300);
  next.presetId=String(next.presetId||'').slice(0,80);
  next.platformOverride=String(next.platformOverride||'').slice(0,40);
  next.antiAiEnabled=next.antiAiEnabled!==false;
  next.renweiEnabled=next.renweiEnabled!==false;
  next.autoTempEnabled=next.autoTempEnabled!==false;
  next.customBanned=[...new Set((Array.isArray(next.customBanned)?next.customBanned:[]).map(s=>String(s||'').trim()).filter(Boolean))].slice(0,60);
  // 已有书库回执时，本机缓存可以失败。仅本机保存时必须确认写入，再清空作者输入。
  try{
   const key=KEY_PREFIX+pid,raw=JSON.stringify(next);
   localStorage.setItem(key,raw);
   if(requireStorage&&localStorage.getItem(key)!==raw)throw new Error('文风缓存未写入');
  }catch{
   if(requireStorage)throw new Error('本机未能保留文风，请先复制样文，恢复存储后再保存。');
  }
  return next;
 }
 // 只有确实读到档案，才允许按这份底稿修改。缺少字段的回应不能当作一份空档案。
 function acceptServerState(pid,res){
  const vp=res?.voice_profile;
  if(!res?.ok||!Array.isArray(vp?.banned_words)||
   !['has_row','renwei_enabled','auto_temp_enabled','anti_ai_enabled'].every(k=>typeof vp[k]==='boolean')||
   !['sample_text','style_preset','preset_id','platform_override','style_note','updated_at'].every(k=>typeof vp[k]==='string'))return null;
  // 浏览器可能不允许写入本机存储。页面直接使用已读档案，不依赖写入后又能从本机取回。
  const profile=vp.has_row?saveProfile({
   sampleText:vp.sample_text,customBanned:vp.banned_words,presetId:vp.preset_id||'',platformOverride:vp.platform_override||'',
   antiAiEnabled:vp.anti_ai_enabled!==false,renweiEnabled:vp.renwei_enabled!==false,
   autoTempEnabled:vp.auto_temp_enabled!==false,styleNote:vp.style_note||''
  },pid):loadProfile(pid);
  const data={...res,profile};
  catalogCache.set(pid,data);
  return data;
 }
 async function fetchServerState(pid=typeof requestedProject==='string'?requestedProject:'default',{force=false}={}){
  if(!backendOnline||location.protocol==='file:')return catalogCache.get(pid)||null;
  if(!force&&catalogCache.has(pid))return catalogCache.get(pid);
  const scope=currentWorkspace();
  if(scope.owner!==pid)return null;
  try{
   const res=await authorJSON('/api/studio/voice-profile',{headers:{'X-Moyu-Project':pid,'X-Moyu-Branch':scope.branch}});
   if(isCurrentWorkspace(scope))return acceptServerState(pid,res);
  }catch{}
  return null;
 }
 function getCachedCatalog(pid=typeof requestedProject==='string'?requestedProject:'default'){
  return catalogCache.get(pid)||null;
 }
 function analyzeStyleSample(text){
  const raw=String(text||'').trim();
  const netChars=Array.from(raw.replace(/\s/g,'')).length;
  if(!netChars)return {chars:0,avgSentenceLen:0,avgParagraphLen:0,dialogueRatio:0,shortSentenceRatio:0,tags:[]};
  const paras=raw.split(/\n+/).map(p=>p.trim()).filter(Boolean);
  const sentences=raw.split(/[。！？!?…\n]+/).map(s=>s.replace(/\s/g,'')).filter(s=>s.length>0);
  const avgSentenceLen=sentences.length?Math.round(sentences.reduce((s,x)=>s+Array.from(x).length,0)/sentences.length):netChars;
  const avgParagraphLen=paras.length?Math.round(netChars/paras.length):netChars;
  const shortCount=sentences.filter(s=>Array.from(s).length<=12).length;
  const shortSentenceRatio=sentences.length?Math.round(shortCount/sentences.length*100):0;
  let dlgChars=0;
  for(const m of raw.matchAll(/[“「『"]([^”」』"\n]+)[”」』"]/g))dlgChars+=Array.from(m[1].replace(/\s/g,'')).length;
  const dialogueRatio=Math.min(100,Math.round(dlgChars/netChars*100));
  const tags=[];
  tags.push(avgSentenceLen<=16?'短句利落快节奏':avgSentenceLen<=26?'长短句错落均衡':'绵密长句叙事');
  tags.push(dialogueRatio>=38?'强对话驱动':dialogueRatio>=18?'叙事对话均衡':'重氛围与心理描写');
  if(avgParagraphLen<=55)tags.push('网文轻段落易读');
  return {chars:netChars,avgSentenceLen,avgParagraphLen,dialogueRatio,shortSentenceRatio,tags};
 }
 function scanCliches(text,profile=loadProfile()){
  const source=String(text||'');
  const words=[...(profile?.antiAiEnabled!==false?DEFAULT_BANNED_CLICHES:[]),...(profile?.customBanned||[])];
  const unique=[...new Set(words.filter(Boolean))];
  const hits=[];
  let total=0;
  for(const phrase of unique){
   let idx=source.indexOf(phrase),count=0,firstIdx=-1;
   while(idx>=0){
    if(firstIdx<0)firstIdx=idx;
    count+=1;total+=1;
    idx=source.indexOf(phrase,idx+phrase.length);
   }
   if(count>0)hits.push({phrase,count,index:firstIdx});
  }
  hits.sort((a,b)=>b.count-a.count);
  const paras=source.split(/\r?\n+/).map(p=>p.trim()).filter(Boolean);
  const netChars=Array.from(source.replace(/\s/g,'')).length;
  const pLens=paras.map(p=>Array.from(p.replace(/\s/g,'')).length);
  const avgParaLen=pLens.length?Math.round(pLens.reduce((a,b)=>a+b,0)/pLens.length*10)/10:0;
  const short15=pLens.filter(l=>l<=15).length;
  const telegraphRatio=pLens.length?Math.round(short15*100/pLens.length):0;
  let streak=0,shortStreakMax=0;
  for(const l of pLens){if(l<=18){streak+=1;if(streak>shortStreakMax)shortStreakMax=streak}else streak=0}
  const negParallelCount=(source.match(/不是[^，。！？\n]{1,16}[，,]而是|不是[^，。！？\n]{1,14}[，,]是|不[^，。！？\n]{1,6}[，,]不[^，。！？\n]{1,6}[，。]/g)||[]).length;
  const playByPlayCount=(source.match(/第[一二三四五六七八九十][掌招剑拳式步次]/g)||[]).length;
  const dashCount=(source.match(/——/g)||[]).length;
  const ticHits=[];
  for(const w of DEEPSEEK_TICS){
   const cnt=(source.split(w).length-1);
   if(cnt>=2)ticHits.push({phrase:w,count:cnt});
  }
  ticHits.sort((a,b)=>b.count-a.count);
  let penalty=0;
  const issues=[];
  if(pLens.length>=5&&(telegraphRatio>=38||shortStreakMax>=6)){
   penalty+=telegraphRatio>=48?22:14;
   issues.push(`碎段拍电报偏重：${telegraphRatio}% 段落≤15字（最长连续 ${shortStreakMax} 段碎句），建议合并连贯动作段至 45–90 字`);
  }
  if(negParallelCount>=2){penalty+=Math.min(18,negParallelCount*5);issues.push(`否定排比（不是…是…/不…不…）聚集 ${negParallelCount} 处`)}
  if(playByPlayCount>=3){penalty+=Math.min(16,playByPlayCount*4);issues.push(`「第一掌/第二招」报幕体 ${playByPlayCount} 处`)}
  if(total>0){penalty+=Math.min(24,total*4);issues.push(`AI 套话命中 ${total} 处（${hits.slice(0,3).map(h=>`${h.phrase}×${h.count}`).join('、')}）`)}
  if(dashCount>=5&&dashCount*400>netChars){penalty+=8;issues.push(`破折号偏密（${dashCount} 处）`)}
  const ticExcess=ticHits.reduce((s,h)=>s+Math.max(0,h.count-2),0);
  if(ticExcess>=4){penalty+=Math.min(12,ticExcess*2);issues.push(`模型惯性词复读（${ticHits.slice(0,3).map(h=>`${h.phrase}×${h.count}`).join('、')}）`)}
  const score=netChars?Math.max(15,100-penalty):100;
  return {total,hits,score,netChars,paraCount:pLens.length,avgParaLen,telegraphRatio,shortStreakMax,negParallelCount,playByPlayCount,dashCount,ticHits,issues};
 }
 function buildStyleDirective(profile=loadProfile(),{task=''}={}){
  const parts=[];
  if(typeof MoyuStudioBookWizard!=='undefined'&&typeof MoyuStudioBookWizard.loadBookSpec==='function'){
   const savedSpec=MoyuStudioBookWizard.loadBookSpec();
   if(savedSpec&&savedSpec.savedAt){
    const specLine=MoyuStudioBookWizard.buildSpecDirective(savedSpec);
    if(specLine)parts.push(specLine);
   }
  }
  const cached=getCachedCatalog();
  const presets=cached?.catalog?.presets||[];
  const chosenId=profile?.presetId||cached?.effective_preset_id||'';
  const preset=presets.find(p=>p.id===chosenId);
  if(preset){
   parts.push(`【专属流派 · ${preset.name}（${preset.master_vibe}）】${preset.rhythm_rule}`);
  }
  if(profile?.renweiEnabled!==false){
   const polishSuffix=task==='polish'?'，局部润色克制少动留手迹':'';
   parts.push(`【网文人味儿护栏】视角贴肉身感官、长短段交替呼吸、严禁连续碎短句拍电报、严禁「不是X而是Y」否定排比与「第一掌/第二掌」报幕体${polishSuffix}。`);
  }
  const sample=String(profile?.sampleText||'').trim();
  if(sample){
   const stats=analyzeStyleSample(sample);
   parts.push(`【个人文风样本锚定】模仿以下样本的句式节奏（均值 ${stats.avgSentenceLen} 字/句、对话约 ${stats.dialogueRatio}%、${stats.tags.join('/')}）与叙事质感，严禁照抄原句内容：\n「${sample.slice(0,220)}」`);
  }
  if(profile?.styleNote)parts.push(`【笔法铁律】${profile.styleNote.slice(0,120)}`);
  if(profile?.antiAiEnabled){
   const banned=[...DEFAULT_BANNED_CLICHES.slice(0,12),...(profile?.customBanned||[]).slice(0,8)];
   parts.push(`【去AI味禁词】严禁使用以下套话：${banned.join('、')}；少做旁白心理总结，多用具体动作、对话留白与细节表现情绪。`);
  }
  return parts.join('\n').slice(0,920);
 }
 return {DEFAULT_BANNED_CLICHES,loadProfile,saveProfile,fetchServerState,acceptServerState,getCachedCatalog,analyzeStyleSample,scanCliches,buildStyleDirective};
})();

globalThis.MoyuStudioVoiceProfile=MoyuStudioVoiceProfile;

function authorRenderVoiceProfileInto(host,{compact=false,onSaved=null,filterPlatform=null,
 session={scope:currentWorkspace(),changes:new Map()}}={}){
 if(!host||!isCurrentWorkspace(session.scope))return;
 const {scope,changes}=session,pidCur=scope.owner;
 const online=()=>backendOnline&&location.protocol!=='file:';
 const cached=session.data;
 const prof=cached?.profile??MoyuStudioVoiceProfile.loadProfile(pidCur);
 const stats=MoyuStudioVoiceProfile.analyzeStyleSample(prof.sampleText);
 const curChapter=chapter();
 const scan=MoyuStudioVoiceProfile.scanCliches(curChapter?.body||'',prof);
 const catalog=cached?.catalog||null;
 const platforms=catalog?.platforms||[
  {id:'fanqie',label:'番茄小说',icon:'🍅'},{id:'qidian',label:'起点中文网',icon:'📘'},
  {id:'jinjiang',label:'晋江文学城',icon:'🌸'},{id:'qimao',label:'七猫免费',icon:'🐱'},
  {id:'feilu',label:'飞卢脑洞',icon:'⚡'},{id:'general',label:'通用/实体',icon:'✒️'}
 ];
 const allPresets=Array.isArray(catalog?.presets)?catalog.presets:[];
 const recPresetId=catalog?.recommended_preset_id||cached?.effective_preset_id||'';
 const activePresetId=prof.presetId||recPresetId;
 const activePreset=allPresets.find(p=>p.id===activePresetId)||null;
 const activePlatformFilter=filterPlatform!==null?filterPlatform:(prof.platformOverride||'all');
 const visiblePresets=activePlatformFilter==='all'
  ?allPresets
  :allPresets.filter(p=>(Array.isArray(p.platforms)&&p.platforms.includes(activePlatformFilter))||p.platform===activePlatformFilter||p.id==='custom_sample_only');
 const sortedPresets=[...visiblePresets].sort((a,b)=>{
  const aScore=(a.id===activePresetId?2:0)+(a.id===recPresetId?1:0);
  const bScore=(b.id===activePresetId?2:0)+(b.id===recPresetId?1:0);
  return bScore-aScore;
 });
 const bookPlatLabel=(platforms.find(p=>p.id===(cached?.book_platform||''))||{}).label||'自动识别';
 const scoreCls=scan.score>=82?'is-ok':(scan.score>=65?'is-warn':'is-danger');
 const presetGridHtml=allPresets.length?`
  <div class="studio-style-picker">
   <div class="studio-style-picker-head">
    <span>① 按网站与题材挑专属流派（当前书：${esc(bookPlatLabel)}${cached?.book_genre?` · ${esc(cached.book_genre)}`:''}）</span>
    <button type="button" class="ghost-btn studio-style-auto-btn${!prof.presetId?' is-active':''}" data-style-pick="">✨ 自动随书适配</button>
   </div>
   <div class="studio-style-plat-tabs" role="tablist" aria-label="按平台筛选流派">
    <button type="button" class="studio-style-plat-tab${activePlatformFilter==='all'?' is-active':''}" data-style-plat="all">全部流派</button>
    ${platforms.map(pl=>`<button type="button" class="studio-style-plat-tab${activePlatformFilter===pl.id?' is-active':''}" data-style-plat="${esc(pl.id)}">${esc(pl.icon||'')} ${esc(pl.label)}</button>`).join('')}
   </div>
   <div class="studio-style-grid">
    ${sortedPresets.map(p=>{
     const isSel=p.id===activePresetId;
     const isRec=p.id===recPresetId;
     return `<button type="button" class="studio-style-option${isSel?' is-selected':''}" data-style-pick="${esc(p.id)}">
      <div class="studio-style-option-top">
       <strong>${esc(p.name)}</strong>
       <span>${isRec?'⭐ 本书最配':esc(p.badge||'')}</span>
      </div>
      <div class="studio-style-option-vibe">${esc(p.master_vibe||'')}</div>
      <p>${esc(p.summary||'')}</p>
      <small>推荐写正文温度 ${esc(p.recommended_temperature||1.2)} · ${isSel?(prof.presetId?'✓ 已锁定':'✓ 自动生效中'):'点击切换'}</small>
     </button>`;
    }).join('')}
   </div>
   ${activePreset?`<details class="studio-style-preview">
    <summary>👀 查看当前生效流派「${esc(activePreset.name)}」的笔法规则与人味儿示范样片</summary>
    <div class="studio-style-preview-body">
     <p><strong>节奏呼吸：</strong>${esc(activePreset.rhythm_rule||'')}</p>
     <ul>${(activePreset.craft_rules||[]).map(r=>`<li>${esc(r)}</li>`).join('')}</ul>
     ${activePreset.mini_sample?`<blockquote>${esc(activePreset.mini_sample).replace(/\n/g,'<br>')}</blockquote>`:''}
    </div>
   </details>`:''}
  </div>`:'<p class="modal-help">正在加载网站 × 题材流派文风库…</p>';
 const innerCard=`<section class="studio-voice-card${compact?' is-compact':''}" id="studioVoiceProfileCard">
  <div class="studio-voice-head">
   <div><h3>🎨 专属流派文风与网文人味儿引擎</h3><p class="modal-help">按「目标网站 × 题材流派 × 个人样稿」定制执笔笔法，内置去拍电报、去否定排比、改稿克制留手迹与分场景智能温度，续写、润色与 AI 助手自动同步生效。</p></div>
   <span class="studio-voice-badge ${scoreCls}">${curChapter?`本章人味儿：${scan.score} 分`:'引擎已就绪'}</span>
  </div>
  ${presetGridHtml}
  <div class="studio-voice-toggles">
   <label class="studio-autopilot-toggle"><input type="checkbox" id="voiceRenweiToggle" ${prof.renweiEnabled?'checked':''}><span>启用「网文人味儿去 AI 味双层引擎」（戒拍电报碎句、否定排比、报幕体，改稿少动留手迹）</span></label>
   <label class="studio-autopilot-toggle"><input type="checkbox" id="voiceAutoTempToggle" ${prof.autoTempEnabled?'checked':''}><span>写正文自动启用流派推荐发散温度（约 ${esc(activePreset?.recommended_temperature||1.22)}，打破 0.65 低温呆板；大纲与审稿维持低温稳定）</span></label>
   <label class="studio-autopilot-toggle"><input type="checkbox" id="voiceAntiAiToggle" ${prof.antiAiEnabled?'checked':''}><span>启用内置 27 条网文高频 AI 套话黑名单</span></label>
  </div>
  <label class="studio-voice-field"><span>个人代表作文风样稿（最高优先级 · 可选 · 已录入 ${stats.chars.toLocaleString()} / 3,000 字）</span>
   <textarea id="voiceSampleText" rows="${compact?4:3}" maxlength="3000" placeholder="粘贴一段你最满意的原文片段（300–2000 字），填入后将优先模仿你的个人句式与烟火气，覆盖流派默认示范样片…">${escTextarea(prof.sampleText)}</textarea>
  </label>
  ${stats.chars?`<div class="studio-voice-metrics"><span>句均 ${stats.avgSentenceLen} 字</span><span>段均 ${stats.avgParagraphLen} 字</span><span>对话 ${stats.dialogueRatio}%</span>${stats.tags.map(t=>`<span class="studio-voice-tag">${esc(t)}</span>`).join('')}</div>`:''}
  <div class="settings-fields">
   <label>额外笔法要求（可选）<input id="voiceStyleNote" maxlength="300" value="${esc(prof.styleNote)}" placeholder="例如：多用市井白描、主角话少手狠、绝不写系统词"></label>
   <label>自定义禁用词（逗号分隔）<input id="voiceCustomBanned" value="${esc(prof.customBanned.join('，'))}" placeholder="例如：微微一笑，没说话，半晌，淡淡地说"></label>
  </div>
  ${curChapter&&scan.netChars?`<div class="studio-voice-health ${scoreCls}">
   <div class="studio-voice-health-metrics">
    <strong>📊 本章人味儿体检（${scan.score} 分）</strong>
    <span>均段长 ${scan.avgParaLen} 字</span>
    <span>≤15字碎段 ${scan.telegraphRatio}%</span>
    <span>否定排比 ${scan.negParallelCount} 处</span>
    <span>报幕体 ${scan.playByPlayCount} 处</span>
    <span>AI 套话 ${scan.total} 处</span>
   </div>
   ${scan.issues.length?`<ul class="studio-voice-issues">${scan.issues.map(it=>`<li>${esc(it)}</li>`).join('')}</ul>`:'<p class="studio-voice-ok-note">✓ 当前章节奏与用词自然，未检出明显 AI 味聚集。</p>'}
  </div>`:''}
  ${changes.size&&cached?.voice_profile?.sample_text?`<details><summary>核对书库中已保存的样文</summary><pre class="prompt-preview" data-voice-previous>${esc(cached.voice_profile.sample_text)}</pre></details>`:''}
  <p class="form-error" data-voice-error role="alert"></p>
  <div class="studio-voice-actions">
   <button type="button" class="ghost-btn" data-voice-retry hidden>重新读取并核对</button>
   <button type="button" class="primary-btn" data-voice-save>✓ 保存并同步到续写与 AI 助手</button>
   ${curChapter?`<button type="button" class="ghost-btn" data-voice-scan-ch>🔍 重新体检本章人味儿</button>`:''}
  </div>
 </section>`;
 host.innerHTML=compact
  ?innerCard
  :`<details class="studio-settings-drawer" open><summary><span>🎨 专属流派文风与网文人味儿引擎</span><small>${activePreset?esc(activePreset.name):'自动适配'} · ${prof.renweiEnabled?'人味儿已开':'人味儿已关'} · ${prof.autoTempEnabled?`写正文温度 ${activePreset?.recommended_temperature||1.22}`:'手动温度'}</small></summary>${innerCard}</details>`;
 const card=host.querySelector('#studioVoiceProfileCard');
 const error=card.querySelector('[data-voice-error]'),retry=card.querySelector('[data-voice-retry]');
 const submit=card.querySelector('[data-voice-save]');
 const here=()=>{
  if(!card.isConnected)return false;
  if(isCurrentWorkspace(scope))return true;
  error.textContent='作品或版本已切换，请回到原作品重新打开文风设置。';
  return false;
 };
 const lock=()=>{
  card.querySelectorAll('button').forEach(btn=>{btn.disabled=true});
 };
 // 在读取、切换流派和提交期间都能继续输入。只恢复作者实际碰过的字段。
 card.querySelectorAll('input,textarea').forEach(field=>{
  const key=field.type==='checkbox'?'checked':'value';
  if(changes.has(field.id))field[key]=changes.get(field.id);
  field.addEventListener('input',()=>changes.set(field.id,field[key]));
 });
 const redraw=(filter=filterPlatform)=>{
  if(!here())return;
  const focus=card.contains(document.activeElement)?document.activeElement:null;
  const start=focus?.selectionStart,end=focus?.selectionEnd;
  authorRenderVoiceProfileInto(host,{compact,onSaved,filterPlatform:filter,session});
  if(focus?.id){
   const field=host.querySelector(`#${focus.id}`);
   field?.focus({preventScroll:true});
   if(start!=null)field?.setSelectionRange(start,end);
  }
 };
 const requireRead=message=>{
  lock();error.textContent=message;
  retry.hidden=false;retry.disabled=false;
 };
 const read=async()=>{
  if(!here())return;
  if(!online())return requireRead('请恢复书库连接后再读取文风档案。');
  lock();error.textContent='';retry.hidden=true;
  const res=await MoyuStudioVoiceProfile.fetchServerState(pidCur,{force:true});
  if(!here())return;
  if(!res)return requireRead('文风档案未能读取，输入已保留，请重新读取后核对。');
  session.data=res;
  redraw();
 };
 retry.onclick=read;
 if(online()&&!cached){void read();return}
 const save=async preset=>{
  if(!here()||submit.disabled)return;
  if(online()&&!cached)return requireRead('请先读取本书文风档案，再核对保存。');
  const submitted=new Map(changes);
  const selection={presetId:preset??prof.presetId,platformOverride:activePlatformFilter!=='all'?activePlatformFilter:''};
  const next=preset!==null?selection:{
   ...selection,sampleText:card.querySelector('#voiceSampleText').value,
   antiAiEnabled:card.querySelector('#voiceAntiAiToggle').checked,
   renweiEnabled:card.querySelector('#voiceRenweiToggle').checked,
   autoTempEnabled:card.querySelector('#voiceAutoTempToggle').checked,
   styleNote:card.querySelector('#voiceStyleNote').value,
   customBanned:card.querySelector('#voiceCustomBanned').value.split(/[\n,，、;；]+/).map(s=>s.trim()).filter(Boolean)
  };
  const sync=online();
  if(sync){card.dataset.voiceWriting='';lock()}
  try{
   if(sync){
    const payload={expected_profile:cached.voice_profile,preset_id:next.presetId,platform_override:next.platformOverride};
    if(preset===null){
     Object.assign(payload,{style_preset:next.presetId||next.styleNote,style_note:next.styleNote,
      anti_ai_enabled:next.antiAiEnabled,renwei_enabled:next.renweiEnabled,auto_temp_enabled:next.autoTempEnabled});
     // 旧档案的样文或禁词可能超过当前输入框的上限。未改动的字段由书库保留原值。
     if(!cached.voice_profile.has_row||submitted.has('voiceSampleText'))payload.sample_text=next.sampleText;
     if(!cached.voice_profile.has_row||submitted.has('voiceCustomBanned'))payload.banned_words=next.customBanned;
    }
    const result=await authorJSON('/api/studio/voice-profile',{method:'POST',
     headers:{'X-Moyu-Project':pidCur,'X-Moyu-Branch':scope.branch},body:JSON.stringify(payload)});
    if(!here())return;
    const saved=result?.ok&&result.voice_profile?.has_row&&MoyuStudioVoiceProfile.acceptServerState(pidCur,{...cached,...result});
    if(!saved)throw new Error('未收到文风保存确认');
    session.data=saved;
   }else{MoyuStudioVoiceProfile.saveProfile(next,pidCur,{requireStorage:true});session.data=null}
   if(preset===null)for(const [id,value] of submitted)if(changes.get(id)===value)changes.delete(id);
   redraw(activePlatformFilter);
   const label=preset===null?'文风':'流派';
   toast(`${label}${sync?'已保存并同步':'已保存在本机'}${changes.size?'，手写修改已保留，请核对后保存':''}`);
   if(preset===null&&typeof onSaved==='function')onSaved(next);
  }catch(err){
   if(!here())return;
   if(sync)requireRead(`${err.message}。已保留当前输入，请核对后再提交。`);
   else error.textContent=err.message;
  }finally{delete card.dataset.voiceWriting}
 };
 card.querySelectorAll('[data-style-plat]').forEach(btn=>btn.onclick=()=>redraw(btn.dataset.stylePlat||'all'));
 card.querySelectorAll('[data-style-pick]').forEach(btn=>btn.onclick=()=>save(btn.dataset.stylePick||''));
 submit.onclick=()=>save(null);
 card.querySelector('[data-voice-scan-ch]')?.addEventListener('click',()=>{
  if(!here())return;
  const res=MoyuStudioVoiceProfile.scanCliches(chapter()?.body||'',MoyuStudioVoiceProfile.loadProfile(pidCur));
  toast(res.issues.length?`本章人味儿 ${res.score} 分：${res.issues[0]}`:`本章人味儿 ${res.score} 分，节奏与用词很自然 ✓`);
  redraw(activePlatformFilter);
 });
}

function authorOpenVoiceProfileModal(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-voice-modal"><div class="studio-wiz-head"><div><h3>🎨 本书文风样本与去 AI 味规则</h3></div><button type="button" class="icon-btn" data-close aria-label="关闭文风设置">×</button></div><div data-voice-modal-host></div></div>`;
 document.body.append(wrap);
 const onModalEsc=e=>{if(e.key==='Escape')closeModal()};
 const closeModal=()=>{document.removeEventListener('keydown',onModalEsc);wrap.remove()};
 document.addEventListener('keydown',onModalEsc);
 wrap.addEventListener('click',e=>{if(e.target===wrap)closeModal()});
 wrap.querySelector('[data-close]').onclick=closeModal;
 authorRenderVoiceProfileInto(wrap.querySelector('[data-voice-modal-host]'),{compact:true});
}
