'use strict';

// 作品档案。

const AUTHOR_GENRE_PRESETS=['诸天无限','影视同人','历史权谋','年代重生','玄幻修仙','仙侠洪荒','奇幻领主','都市异能','都市神豪','都市日常','系统脑洞','诡道克系','规则怪谈','科幻末世','游戏轻小说','军事谍战','古言宅斗','古言种田','现言豪门','青春职场','穿书自救','年代致富','读心团宠','快穿攻略','女强修仙','无限规则','悬疑救赎','星际幻想'];

const AUTHOR_CHANNEL_OPTIONS=['','男频连载','女频言情','悬疑脑洞','轻小说二次元','严肃/出版长篇'];

const AUTHOR_POV_OPTIONS=['','第三人称限知','第一人称主视角','第三人称多视角群像','第三人称全知视角','第二人称实验视角'];

const AUTHOR_COVER_THEMES=[['ink','青墨（默认）'],['amber','琥珀暖金'],['jade','青瓷松翠'],['crimson','朱砂暗红'],['violet','星夜玄紫'],['slate','冷灰纪实']];

function authorProjectProfile(pid=requestedProject){
 const key=String(pid||requestedProject||state?.project?.id||'default-project');
 const cached=authorProjectProfiles.get(key)||authorProjects.find(p=>p.id===key)||{};
 let spec=null;
 try{if(typeof MoyuStudioBookWizard!=='undefined')spec=MoyuStudioBookWizard.loadBookSpec(key)}catch{}
 // 已保存档案允许清空频道、人称、主角，并以 0 表示未设章数。
 const hasProfile=Boolean(cached.profile_updated_at);
 const field=(key,initial)=>hasProfile?(cached[key]??initial):(cached[key]||initial);
 const originalHero=String(spec?.protagonistName||'').trim();
 return {
  platform:String(cached.platform||spec?.platform||'').trim(),
  preset_id:String(cached.preset_id||spec?.presetId||'').trim(),
  channel:String(field('channel',spec?.channelLabel)||'').trim(),
  pov:String(field('pov',spec?.povLabel)||'').trim(),
  target_chapters:Number(field('target_chapters',spec?.totalChapters))||0,
  protagonist:String(field('protagonist',originalHero)||'').trim(),
  // 旧版快速建书可能只在本机向导里保留了主角名，独立供作者核对。
  wizard_protagonist:hasProfile&&!cached.protagonist?originalHero:'',
  tags:Array.isArray(cached.tags)&&cached.tags.length?cached.tags:(Array.isArray(spec?.tropes)?spec.tropes:[]),
  cover_theme:String(cached.cover_theme||'ink').trim()||'ink',
  charter:cached.charter&&typeof cached.charter==='object'?cached.charter:null,
  words_per_chapter:Number(cached.charter?.words_per_chapter||spec?.wordsPerChapter||3000)||3000,
  completed_chapters:Number(cached.completed_chapters??(key===requestedProject?state.chapters.filter(c=>c.status==='完成').length:0))||0,
  record_count:Number(cached.record_count??(key===requestedProject?state.records.length:0))||0,
  pending_memory_count:Number(cached.pending_memory_count??(key===requestedProject?state.memory.filter(m=>['待确认','candidate'].includes(m.status)).length:0))||0
 };
}

async function authorSaveProjectProfile(pid,patch){
 const id=String(pid||requestedProject||state?.project?.id||'');
 if(!id||!backendOnline)return null;
 const res=await authorJSON(`/api/studio/projects/${encodeURIComponent(id)}/profile`,{method:'POST',body:JSON.stringify(patch||{})});
 if(res?.project?.id){
  authorCacheProfile(res.project.id,res.project);
  authorRememberProject(res.project);
 }
 return res?.project||null;
}

function authorGenreChipsHtml(current=''){
 return `<div class="studio-genre-chips" role="group" aria-label="快捷选择题材流派">${AUTHOR_GENRE_PRESETS.map(g=>`<button type="button" class="studio-genre-chip${current===g?' is-active':''}" data-genre-pick="${esc(g)}" aria-pressed="${current===g}">${esc(g)}</button>`).join('')}</div>`;
}

function authorBindGenreChips(wrap,inputSelector){
 const input=wrap.querySelector(inputSelector);
 if(!input)return;
 const sync=()=>{
  const cur=input.value.trim();
  wrap.querySelectorAll('[data-genre-pick]').forEach(btn=>{
   const active=btn.dataset.genrePick===cur;
   btn.classList.toggle('is-active',active);
   btn.setAttribute('aria-pressed',String(active));
  });
 };
 wrap.querySelectorAll('[data-genre-pick]').forEach(btn=>btn.onclick=()=>{
  input.value=btn.dataset.genrePick;sync();
 });
 input.addEventListener('input',sync);
}

const AUTHOR_MANUAL_SUITE_OPTIONS=[
 ['flagship-deslop-serial','墨屿旗舰 · 深度去 AI 味长篇大师套（推荐）'],
 ['qidian-xuanhuan-power','起点白金 · 玄幻修仙 / 升级脑洞长篇套'],
 ['fanqie-fast-hook','番茄爆款 · 强钩子快节奏都市 / 系统爽文套'],
 ['mystery-rule-horror','诡秘悬疑 · 规则怪谈 / 智斗推理套'],
 ['jinjiang-emotional-subtext','晋江细腻 · 情感拉扯 / 群像古言现言套'],
 ['literary-historical-grit','冷峻文学 · 历史权谋 / 硬核现实主义套'],
 ['light-novel-vivid','轻小说 / 二次元 · 鲜活人设与高燃分镜套'],
 ['','保持极简出厂提示词（稍后自行在提示词工坊配置）']
];

function authorRecommendSuiteForGenre(genre=''){
 const g=String(genre||'');
 if(/悬疑|推理|诡异|怪谈|克苏鲁/.test(g))return 'mystery-rule-horror';
 if(/言情|古言|现言|宫斗|种田/.test(g))return 'jinjiang-emotional-subtext';
 if(/历史|权谋|现实|严肃/.test(g))return 'literary-historical-grit';
 if(/都市|系统|无限|重生/.test(g))return 'fanqie-fast-hook';
 if(/轻小说|二次元/.test(g))return 'light-novel-vivid';
 if(/玄幻|修仙|奇幻|科幻|游戏/.test(g))return 'qidian-xuanhuan-power';
 return 'flagship-deslop-serial';
}
