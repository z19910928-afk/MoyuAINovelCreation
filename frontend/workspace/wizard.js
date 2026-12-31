'use strict';

// 长篇开书向导。

let authorBookWizardClose=null;
let creatingFromShelf=null;

// 建书请求先拿到作品编号，才能决定该打开哪本书。失败时再按新列表恢复。
function authorDeferWizardRecovery(){
 if(!creatingFromShelf)return authorBookWizardClose?.('before-shelf-refresh')===true;
 creatingFromShelf.refreshShelf=true;
 return true;
}

// 书架的新作未绑定任何作品。项目内的构思始终按作品和分支隔离，均只留在本窗口。
const pausedBookWizards=new Map();
const wizardExitChecks=new Set();
registerWorkspaceExitCheck('book-wizard',()=>{
 for(const hasDraft of wizardExitChecks)if(hasDraft())return true;
 return false;
});

function authorOpenBookWizard({mode='new'}={}){
 // 键盘连按或重复派发立项动作时，保留当前窗口和未提交构思。
 if(document.querySelector('.studio-v33-wiz'))return;
 authorBookWizardClose?.();
 const independent=mode==='new'&&authorIsHubMode();
 const projectKey=()=>JSON.stringify([mode,'book',requestedProject,state.branch_id||'main']);
 let draftKey=independent?'new-from-shelf':projectKey();
 const resume=pausedBookWizards.get(draftKey);
 if(resume){pausedBookWizards.delete(draftKey);resume();return}
 const isExtend=mode==='extend';
 let targetMode=isExtend?'current':((!authorHubActive&&requestedProject&&authorProjects.some(p=>p.id===requestedProject)&&isFreshProject())?'current':'new');
 const inheritExisting=isExtend||targetMode==='current';
 const currentTitle=inheritExisting&&state.project?.title&&state.project.title!=='未命名长篇'?state.project.title:'';
 // 切换到新建的作品后，绝不能把来源书的规格当成这本书的旧值。
 const initialSpec=!authorHubActive&&requestedProject?authorWizardLocalSnapshot(requestedProject):null;
 const openingSpec=()=>initialSpec?.projectId===requestedProject?initialSpec:{projectId:requestedProject,raw:null,goal:null};
 const savedSpec=inheritExisting?initialSpec?.spec:null;
 const savedProfile=inheritExisting?authorProjectProfile(requestedProject):null;
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 let step='idea'; // 'idea' | 'foundation' | 'outline' | 'chapters'
 let reachedStepIdx=0;
 let skipMode=false;
 let proPanelOpen=false;
 let openingCount=3;
 let title=currentTitle;
 const rawSavedPlat=savedSpec?.platform||savedProfile?.platform||'';
 const initChanHint=savedSpec?.channel||savedProfile?.channel||'';
 const initPlatform=rawSavedPlat||(String(initChanHint).includes('晋江')?'jinjiang':'fanqie');
 const initPlatMeta=MoyuStudioBookWizard.getPlatformMeta(initPlatform);
 const initChanRaw=savedSpec?.channel||savedProfile?.channel||(initPlatform==='jinjiang'?'female':'male');
 const initChannel=MoyuStudioBookWizard.resolveChannelId({channel:initChanRaw,genre:savedSpec?.genre||(inheritExisting?state.project?.genre:'')});
 const initGenreObj=MoyuStudioBookWizard.getGenreCharter(savedSpec?.genre||(inheritExisting?state.project?.genre:'')||(initChannel==='female'?'古言宅斗':'诸天无限'),initChannel);
 let spec=MoyuStudioBookWizard.normalizeSpec({
  ...(savedSpec||{}),
  platform:initPlatform,
  channel:initChannel,
  genre:initGenreObj.id,
  stylePresetId:savedSpec?.stylePresetId||'',
  totalScaleId:savedSpec?.totalScaleId||'standard_long',
  totalChapters:savedSpec?.totalChapters||300,
  totalVolumes:savedSpec?.totalVolumes||6,
  wordsPerChapter:savedSpec?.wordsPerChapter||(initPlatMeta?initPlatMeta.defaultWpc:2000),
  scaleId:savedSpec?.scaleId||'standard',
  archetype:savedSpec?.archetype||'',
  romance:savedSpec?.romance||'',
  pacing:savedSpec?.pacing||'',
  hint:isExtend?(state.project?.summary||savedSpec?.hint||''):(savedSpec?.hint||'')
 });
 spec.stylePresetId=String(savedSpec?.stylePresetId||'').trim();
 let catalogScope=currentWorkspace();
 let catalogData=authorConceptionCatalogCache||{
  presets:AUTHOR_FALLBACK_CONCEPTION_PRESETS,
  genre_matrix:MoyuStudioBookWizard.GENRE_MATRIX,
  golden_finger_library:MoyuStudioBookWizard.GOLDEN_FINGER_LIBRARY,
  craft_chips:[],seed_ideas:[],saved_prompts:{},active_suite_id:null,
  planner_model:{configured:authorAIModelConfigured(),model:aiStatus?.model||'',name:aiStatus?.model||'',dedicated:false}
 };
 let platformManuallyPicked=Boolean(rawSavedPlat);
 let wpcManuallyPicked=Boolean(savedSpec?.wordsPerChapter);
 let autoDetectedPlatformNote='';
 let selectedPresetId=(savedProfile?.preset_id&&AUTHOR_FALLBACK_CONCEPTION_PRESETS.some(p=>p.id===savedProfile.preset_id))
  ?savedProfile.preset_id
  :MoyuStudioBookWizard.recommendConceptionPreset(spec);
 let presetManuallyPicked=Boolean(savedProfile?.preset_id);
 let promptTab='system';
 let promptsDirty=false;
 let promptSaveNotice='';
 let promptRevision=catalogData.prompt_revision;
 let pendingPromptCatalog=null;
 let savingPrompt=false;
 const saveWizardPrompts=async data=>{
  const body=JSON.stringify(data),sequence=mountSequence;
  if(!promptRevision){
   // 先于目录加载开始输入时，不用尚未看过的内容当作本窗编辑前的版本。
   const initial=await pendingPromptCatalog;
   if(!alive()||sequence!==mountSequence)return false;
   if(!initial?.prompt_revision)throw new Error('未读取到提示词版本，请先保留输入并重新加载。');
   const saved=initial.saved_prompts||{};
   if((saved.system_prompt||saved.directions_prompt||saved.bible_prompt)&&
      !confirm('开始编辑前尚未读完书库的默认提示词。仍要替换已保存的设置吗？取消可保留当前输入。'))return false;
   promptRevision=initial.prompt_revision;
  }
  const result=await authorJSON('/api/studio/conception/save-prompt',{
   method:'POST',headers:{'X-Moyu-Prompt-Revision':promptRevision},body
  });
  authorInvalidateCatalog();
  if(!alive()||sequence!==mountSequence)return false;
  promptRevision=result.prompt_revision;
  return true;
 };
 let autoApplyMasterSuite=true;
 const getPresetById=id=>(catalogData.presets||AUTHOR_FALLBACK_CONCEPTION_PRESETS).find(p=>p.id===id)||(catalogData.presets||AUTHOR_FALLBACK_CONCEPTION_PRESETS)[0];
 const initPreset=getPresetById(selectedPresetId);
 let hasSavedCustomPrompts=Boolean(
  catalogData.saved_prompts?.system_prompt
  ||catalogData.saved_prompts?.directions_prompt
  ||catalogData.saved_prompts?.bible_prompt
 );
 let promptDraft={
  system_prompt:String(catalogData.saved_prompts?.system_prompt||initPreset.system_prompt||''),
  directions_prompt:String(catalogData.saved_prompts?.directions_prompt||initPreset.directions_prompt||''),
  bible_prompt:String(catalogData.saved_prompts?.bible_prompt||initPreset.bible_prompt||'')
 };
 let seedOffset=0;
 let directions=[];
 let selectedDirIdx=0;
 let directionModelUsed='';
 let directionSource='';
 let directionTelemetry=null;
 let directionNotice='';
 let directionRefine='';
 let dirInputsDirty=false;
 let dirSpecSnapshot=null;
 let showAllGenres=false;
 let showAllSubAndGf=false;
 let showStylePicker=false;
 let dirEditDrawerOpen=false;
 const captureSpecSnap=(sp=spec)=>({
  platform:String(sp.platform||''),
  channel:String(getActiveChannel(sp)||''),
  genre:String(sp.genre||''),
  tropesKey:Array.isArray(sp.tropes)?sp.tropes.join('|'):'',
  goldenFinger:String(sp.goldenFinger||'').trim(),
  archetype:String(sp.archetype||'').trim()
 });
 const isSameGoldenFingerFamily=(oldGf,newGf)=>{
  const a=String(oldGf||'').trim(),b=String(newGf||'').trim();
  if(!a||!b)return false;
  if(a===b||a.includes(b)||b.includes(a))return true;
  const stop=new Set(['系统','外挂','能力','天赋','神级','无限','最强','超级','主角','机制']);
  const cjkA=(a.match(/[\u4e00-\u9fff]/g)||[]).join('');
  const cjkB=(b.match(/[\u4e00-\u9fff]/g)||[]).join('');
  if(cjkA.length<2||cjkB.length<2)return false;
  for(let i=0;i<cjkA.length-1;i++){
   const bg=cjkA.slice(i,i+2);
   if(!stop.has(bg)&&cjkB.includes(bg))return true;
  }
  return false;
 };
 const getAnchorConflicts=(sp=spec)=>{
  if(!dirSpecSnapshot||!directions.length)return [];
  const cur=captureSpecSnap(sp);
  const diff=[];
  if(cur.goldenFinger&&dirSpecSnapshot.goldenFinger&&cur.goldenFinger!==dirSpecSnapshot.goldenFinger&&!isSameGoldenFingerFamily(dirSpecSnapshot.goldenFinger,cur.goldenFinger)){
   diff.push(`金手指已换为「${cur.goldenFinger.slice(0,36)}」`);
  }
  if(cur.tropesKey!==dirSpecSnapshot.tropesKey&&cur.tropesKey)diff.push(`子流派已改为「${cur.tropesKey.replace(/\|/g,' + ')}」`);
  if(cur.platform!==dirSpecSnapshot.platform&&cur.platform)diff.push('目标平台已切换');
  if(cur.archetype!==dirSpecSnapshot.archetype&&cur.archetype)diff.push(`主角底色已改为「${cur.archetype}」`);
  return diff;
 };
 const recommendLocalStyleId=(sp=spec)=>{
  const list=Array.isArray(catalogData?.style_presets)?catalogData.style_presets:[];
  if(!list.length)return '';
  const p=String(sp.platform||'fanqie');
  const g=String(sp.genre||'');
  const ch=getActiveChannel(sp);
  const has=id=>list.some(x=>x.id===id);
  if((p==='jinjiang'||ch==='female')&&has('jinjiang_subtext')&&/言情|古言|现言|穿书|读心|快穿|宅斗|甜宠/.test(g))return 'jinjiang_subtext';
  if(/悬疑|规则|怪谈|克苏鲁|诡道|诡异/.test(g)){
   if(p==='qidian'&&has('qidian_guimi_world'))return 'qidian_guimi_world';
   if(has('fanqie_minsu_thriller'))return 'fanqie_minsu_thriller';
  }
  if(/轻小说|二次元|游戏/.test(g)&&has('fanqie_naodong_fun'))return 'fanqie_naodong_fun';
  if(/武侠|江湖|历史|权谋|年代/.test(g)&&has('qidian_yan_huo_jianghu'))return 'qidian_yan_huo_jianghu';
  if(/系统|脑洞|神豪|都市/.test(g)&&p!=='qidian'&&has('fanqie_naodong_fun'))return 'fanqie_naodong_fun';
  if(/高武|末世|玄幻|修仙|诸天/.test(g)&&p==='qidian'&&has('qidian_rexue_combat'))return 'qidian_rexue_combat';
  if(p==='fanqie'&&has('fanqie_shuang_real'))return 'fanqie_shuang_real';
  const platHit=list.find(x=>x.platform===p||(Array.isArray(x.platforms)&&x.platforms.includes(p)));
  return platHit?.id||list[0]?.id||'';
 };
 const getActiveStylePreset=(sp=spec)=>{
  const list=Array.isArray(catalogData?.style_presets)?catalogData.style_presets:[];
  const wanted=String(sp.stylePresetId||'').trim()||recommendLocalStyleId(sp);
  return list.find(x=>x.id===wanted)||list[0]||null;
 };
 const markDirDirty=()=>{
  if(!directions.length)return;
  dirInputsDirty=true;
  wrap.querySelectorAll('.studio-wiz-regen-edited-btn').forEach(b=>b.classList.add('is-dirty'));
 };
 let foundation=null;
 let foundationModelUsed='';
 let foundationSource='';
 let foundationTelemetry=null;
 let foundationRefine='';
 let outlineData=null;
 let outlineModelUsed='';
 let outlineSource='';
 let outlineTelemetry=null;
 let outlineRefine='';
 let checkedThreadIndices=new Set();
 let openingChapters=[];
 let chaptersModelUsed='';
 let chaptersSource='';
 let chaptersTelemetry=null;
 let chaptersRefine='';
 const fmtStageSourceTag=(source,modelUsed,tel)=>{
  if(source==='offline')return '⚠️ 离线本地样板（未调用在线模型）';
  if(!modelUsed&&!tel?.model)return '';
  const m=String(modelUsed||tel?.returned_model||tel?.model||'在线模型');
  const sec=tel?.latency_ms?` · ${(Number(tel.latency_ms)/1000).toFixed(1)}s`:'';
  const rTok=Number(tel?.reasoning_tokens||0)>0?` · 思考 ${tel.reasoning_tokens} tok`:'';
  return `🤖 ${m}${sec}${rTok}`;
 };
 let busyText='';
 let errorText='';
 let busyTickTimer=null;
 let removedScope=null;
 const alive=()=>wrap.isConnected&&!removedScope;
 // 向导中的手稿只留在本窗口。重绘或去模型设置时继续保护，浏览空白向导时不提示。
 let edited=false;
 const markEdited=()=>{edited=true};
 wrap.addEventListener('input',markEdited,true);
 wrap.addEventListener('change',markEdited,true);
 const hasDraft=()=>Boolean(edited||busyText||savingPrompt||promptsDirty||
  directions.length||foundation||outlineData||openingChapters.length||pendingCreation);
 let lastRenderedStep=null;
 let pendingAnchor=null;
 let shellMounted=false;
 let shellStepperEl=null;
 let shellBodyEl=null;
 let shellActionsEl=null;
 const STEP_KEYS=['idea','foundation','outline','chapters'];
 let activeGfCat='genre';
 let gfComboMode=false;
 let customSubgenreDraft='';
 let trendRefreshing=false;
 let trendRefreshNotice='';
 let catalogRev=0;
 let rankedCacheKey='';
 let rankedCacheVal=null;
 const getRankedCatalog=(platOverride)=>{
  const platKey=String(platOverride||spec.platform||'fanqie').trim().toLowerCase()||'fanqie';
  const key=`${catalogRev}::${platKey}`;
  if(rankedCacheKey!==key||!rankedCacheVal){
   const rawMatrix=(Array.isArray(catalogData.genre_matrix)&&catalogData.genre_matrix.length)?catalogData.genre_matrix:MoyuStudioBookWizard.GENRE_MATRIX;
   const rawLib=(catalogData.golden_finger_library&&typeof catalogData.golden_finger_library==='object')?catalogData.golden_finger_library:MoyuStudioBookWizard.GOLDEN_FINGER_LIBRARY;
   rankedCacheVal=MoyuStudioBookWizard.rankCatalogForPlatform(rawMatrix,rawLib,platKey);
   rankedCacheKey=key;
  }
  return rankedCacheVal;
 };
 const getActiveMatrix=()=>getRankedCatalog().genre_matrix;
 const getActiveGfLibrary=(ch)=>{
  const c=ch==='female'?'female':'male';
  const lib=getRankedCatalog().golden_finger_library;
  return (lib&&Array.isArray(lib[c])&&lib[c].length)?lib[c]:(MoyuStudioBookWizard.GOLDEN_FINGER_LIBRARY[c]||[]);
 };
 const getActiveChannel=(sp=spec)=>MoyuStudioBookWizard.resolveChannelId(sp);
 const getActiveGenreMeta=(sp=spec)=>MoyuStudioBookWizard.getGenreCharter(sp.genre,getActiveChannel(sp),getActiveMatrix());
 const FALLBACK_SEEDS=[
  {platform:'fanqie',genre:'诸天无限',channel:'male',tropes:['影视诸天长生慢穿','武侠仙侠万界证道'],title_hint:'诸天：从影视世界不死长生开始熬死万界',golden_finger:'万界不老不死长生体 + 无主神自由穿梭时空珠',seed:'男频番茄诸天长生慢穿文：没有主神空间、没有抹杀任务！主角身怀不老不死长生体与青铜时空珠，从港综民国九叔世界起步，一路慢穿武侠与仙侠诸天，熬死一代代绝世枭雄与仙帝！'},
  {platform:'fanqie',genre:'年代重生',channel:'male',tropes:['东北深山赶山打猎','重回过去弥补妻女遗憾'],title_hint:'重返1978：从长白山赶山打猎开始宠妻致富',golden_finger:'四十年时代风口先知记忆 + 深山猎物与珍宝追踪视野',seed:'男频番茄年代重生爽文：重返1978年大雪封山的东北林场，痛改前非背起老猎枪进山猎熊挖参，踩准改开风口让妻女过上红火日子！'},
  {platform:'qidian',genre:'影视同人',channel:'male',tropes:['港综警匪枭雄风云','影视大杂烩融合世界'],title_hint:'港综：从卧底开始，熬成香江地下教父',golden_finger:'全知原著剧情先知记忆 + 影视人物天赋模板提取',seed:'起点男频港综影视穿越：穿越进八十年代各大港片融合的香江大世界，靠先知信息差破局重案、布局实业地产改写所有原著意难平。'},
  {platform:'fanqie',genre:'都市异能',channel:'male',tropes:['高武词条觉醒武考','全民转职深渊副本'],title_hint:'高武：让你觉醒废品，你反手掏出核武？',golden_finger:'万物词条+99无限强化',seed:'去番茄发书的男频都市高武爽文：全校觉醒仪式上主角抽到最废的F级铁锈天赋被当众退学羞辱，转头激活万物词条+99强化，随手给生锈菜刀点满词条一刀劈开测力碑！'},
  {platform:'fanqie',genre:'规则怪谈',channel:'male',tropes:['国运怪谈全球直播','无限诡异公寓守则'],title_hint:'规则怪谈：我的选项有点叛逆',golden_finger:'红字污染规则勘误眼',seed:'去番茄发书的男频规则怪谈文：全球直播降临诡异副本，主角眼前能直接看穿被污染篡改的红字假规则，专挑规则漏洞反向拿捏诡异考官！'},
  {platform:'qidian',genre:'玄幻修仙',channel:'male',tropes:['凡人苟道长生','熟练度肝帝破限'],title_hint:'长生修仙：我靠熟练度肝成道祖',golden_finger:'熟练度无限破限面板',seed:'起点男频慢热扎实修仙文：底层杂役弟子觉醒熟练度破限面板，把最基础的吐纳术与伐木刀法肝出神通词条，在宗门倾轧与寿元大限之间稳步登顶。'},
  {platform:'fanqie',genre:'读心团宠',channel:'female',tropes:['全家偷听豪门吃瓜','奶团福宝带全家改命'],title_hint:'全家偷听我心声，炮灰真千金成了团宠',golden_finger:'全家偷听吃瓜吐槽心声',seed:'去番茄发书的女频读心团宠爽文：女主穿成炮灰真千金本想拿钱躺平吃瓜，却不知全家全能听见她心里疯狂剧透假千金与渣男真面目，结果全员觉醒宠她上天！'},
  {platform:'fanqie',genre:'古言宅斗',channel:'female',tropes:['重生换亲虐渣逆袭','清醒主母掌家算账'],title_hint:'重生换亲嫁纨绔，我把侯府掌成京城首富',golden_finger:'前世十年先知避坑记忆',seed:'女频古言重生爽文：开局识破白莲庶妹与伪善世子的换亲算计，女主干脆顺水推舟，靠前世十年记忆与铁腕账本稳住财权并和冷面权臣联手掀翻政敌。'},
  {platform:'jinjiang',genre:'现言豪门',channel:'female',tropes:['清醒独美搞事业','京圈双强极限拉扯'],title_hint:'离婚分走百亿后，我的顶级马甲全掉了',golden_finger:'顶级行业神隐大佬马甲库',seed:'晋江女频清醒独美文：面对偏心豪门与白月光戏码，女主利落签字分走资产回归顶级行业首席身份，与京圈冷面掌权人在商战并购中势均力敌、极限推拉。'}
 ];
 const WIZ_ANCHOR_ATTRS=['data-wiz-platform','data-wiz-channel','data-wiz-preset','data-wiz-ptab','data-wiz-craft-chip','data-wiz-genre','data-wiz-refresh-trends','data-wiz-subgenre','data-wiz-add-subgenre','data-wiz-tone','data-wiz-gf-cat','data-wiz-gf-combo','data-wiz-gf-chip','data-wiz-trope','data-wiz-pov','data-wiz-wpc','data-wiz-seed-pick','data-wiz-pick','data-wiz-count','data-wiz-style-pick','data-wiz-more-genres','data-wiz-more-tags','data-wiz-toggle-styles'];
 const WIZ_ANCHOR_SELECTOR=WIZ_ANCHOR_ATTRS.map(a=>`[${a}]`).join(',');
 function captureWizAnchor(target){
  if(!shellBodyEl||!target?.closest)return;
  const el=target.closest(WIZ_ANCHOR_SELECTOR);
  if(!el||!shellBodyEl.contains(el))return;
  const attr=WIZ_ANCHOR_ATTRS.find(a=>el.hasAttribute(a));
  if(!attr)return;
  const val=el.getAttribute(attr)??'';
  pendingAnchor={attr,val,relTop:el.getBoundingClientRect().top-shellBodyEl.getBoundingClientRect().top,scrollAtCapture:shellBodyEl.scrollTop};
 }
 const stopBusyTicker=()=>{if(busyTickTimer){clearInterval(busyTickTimer);busyTickTimer=null}};
 const startBusyTicker=baseLabel=>{
  stopBusyTicker();
  const started=Date.now();
  busyText=baseLabel;
  busyTickTimer=setInterval(()=>{
   if(!alive()){stopBusyTicker();return}
   const sec=Math.max(1,Math.round((Date.now()-started)/1000));
   const nextText=`${baseLabel}（已思考 ${sec} 秒，请稍候…）`;
   busyText=nextText;
   const statusNode=wrap.querySelector('.studio-wiz-status');
   if(statusNode)statusNode.textContent=nextText;
  },1000);
 };
 let invoker=null;
 const dismissWizard=()=>{
  closeWizard();
  if(invoker?.isConnected)invoker.focus({preventScroll:true});
 };
 const onWizardKey=e=>{
  if(!['Escape','Tab'].includes(e.key)||e.defaultPrevented||e.isComposing||e.keyCode===229||
     (composingInput&&e.target===composingInput))return;
  if(document.querySelector('dialog[open]')||[...document.querySelectorAll('.modal-backdrop:not([hidden])')].at(-1)!==wrap)return;
  if(e.key==='Escape'){
   if(e.repeat||busyText||wrap.querySelector('.studio-wiz-inline-refine-pop'))return;
   e.preventDefault();dismissWizard();return;
  }
  const items=[...wrap.querySelectorAll('button,input,select,textarea,a[href],summary,[tabindex]')]
   .filter(el=>el.tabIndex>=0&&!el.disabled&&!el.closest('[inert]')&&el.getClientRects().length);
  const active=document.activeElement;
  if(!wrap.contains(active)||active===wrap.querySelector('.studio-v33-wiz')||
     active===(e.shiftKey?items[0]:items.at(-1))){
   e.preventDefault();(e.shiftKey?items.at(-1):items[0])?.focus();
  }
 };
 let wizTraceUnsub=null;
 const closeWizard=reason=>{
  if(reason==='before-shelf-refresh'){
   if((independent&&targetMode==='new')||!hasDraft())return false;
   if(removedScope)return true;
   // 项目内向导可能已经带有原书的标题、规划和作者手改。不能交给后备作品。
   removedScope=currentWorkspace();
   stopBusyTicker();
   for(const el of wrap.querySelectorAll('button:not([data-wiz-close]),select,input,textarea')){
    if(el.matches('textarea,input[type=text],input:not([type]),input[type=number]')){
     el.disabled=false;el.readOnly=true;
    }else el.disabled=true;
   }
   for(const el of wrap.querySelectorAll('[role=button]'))el.inert=true;
   const notice=document.createElement('strong');
   notice.setAttribute('role','alert');
   notice.textContent='原作品或版本已不在书架。请先复制需要保留的构思，再关闭向导。内容不会写入其他作品。';
   shellActionsEl.replaceChildren(notice);
   return true;
  }
  // 迟到的书架列表会修正后台选中的作品。未绑定的新书不随这个选择一起关闭。
  if(reason==='shelf-refresh'&&independent&&targetMode==='new'){
   const sequence=mountSequence,request=++platformRequest;
   catalogData={...catalogData,planner_model:null,shared_models:null};
   const pill=wrap.querySelector('#wizHeadModelPill');
   if(pill){
    pill.classList.remove('is-connected','is-unconnected');
    pill.removeAttribute('title');
    pill.removeAttribute('aria-label');
    pill.textContent='正在核对模型连接…';
   }
   for(const btn of wrap.querySelectorAll('[data-wiz-sync-shared-models]'))btn.disabled=true;
   // 等本轮切换同步换完书稿、发起新读取。若此后暂离向导、切换平台或再次换书，交给新一轮。
   queueMicrotask(async()=>{
    const scope=currentWorkspace(),loading=pendingHydration;
    if(loading&&isCurrentWorkspace(loading.scope))await loading.promise.catch(()=>false);
    if(!alive()||!isCurrentWorkspace(scope)||sequence!==mountSequence||request!==platformRequest)return;
    loadWizardCatalog(sequence,true);
   });
   return;
  }
  stopBusyTicker();
  if(wizTraceUnsub){try{wizTraceUnsub()}catch{}wizTraceUnsub=null}
  document.removeEventListener('keydown',onWizardKey);
  if(authorBookWizardClose===closeWizard)authorBookWizardClose=null;
  // 只有暂离去设置时才保留检查。明确关闭或建书完成后只移除本次向导的检查。
  if(pausedBookWizards.get(draftKey)!==mountWizard)wizardExitChecks.delete(hasDraft);
  wrap.remove();
  if(removedScope&&isCurrentWorkspace(removedScope))
   void bookNavigation.refreshProfile(removedScope.owner,{recover:true,missingBranch:true});
 };
 let mountSequence=0;
 let platformRequest=0;
 let composingInput=null;
 let deferredCatalogRender=null;
 wrap.addEventListener('compositionstart',event=>{composingInput=event.target},true);
 wrap.addEventListener('compositionend',event=>{
  if(event.target!==composingInput)return;
  composingInput=null;
  // 某些输入法的最终 input 晚于 compositionend。
  const refresh=deferredCatalogRender;
  deferredCatalogRender=null;
  if(refresh)setTimeout(refresh,0);
 },true);
 function refreshAfterCatalog(sequence,request,platform,initial=false){
  if(!alive()||sequence!==mountSequence||request!==platformRequest||(spec.platform||'fanqie')!==platform)return;
  if(step!=='idea'||busyText||trendRefreshing||(initial&&directions.length))return;
  const refresh=()=>refreshAfterCatalog(sequence,request,platform,initial);
  if(composingInput&&wrap.contains(composingInput)){deferredCatalogRender=refresh;return}
  if(authorDeferControlRefresh(wrap,refresh,()=>true))return;
  const active=wrap.contains(document.activeElement)?document.activeElement:null;
  const cursor=active?.selectionStart,end=active?.selectionEnd,direction=active?.selectionDirection;
  // 尚未编辑的提示词可能仍是离线占位值，不能反写覆盖刚读到的默认值。
  syncCurrentStepInputs({includePrompts:promptsDirty});
  renderWizard();
  if(active?.id&&typeof cursor==='number'){
   const input=wrap.querySelector('#'+CSS.escape(active.id));
   input?.focus({preventScroll:true});input?.setSelectionRange(cursor,end,direction);
  }
 }
 const currentSpec=()=>{
  const n=MoyuStudioBookWizard.normalizeSpec({...spec,bookTitle:title});
  n.stylePresetId=String(spec.stylePresetId||'').trim();
  return n;
 };

 function syncPresetToSpecIfAuto({forcePreset=false}={}){
  if((presetManuallyPicked||promptsDirty)&&!forcePreset)return;
  const recommended=MoyuStudioBookWizard.recommendConceptionPreset(spec);
  if(recommended!==selectedPresetId||forcePreset){
   selectedPresetId=recommended;
   const p=getPresetById(recommended);
   if(p&&!promptsDirty){
    promptDraft={system_prompt:String(p.system_prompt||''),directions_prompt:String(p.directions_prompt||''),bible_prompt:String(p.bible_prompt||'')};
   }
  }
 }
 function applyPlatformSelection(platformId,{manual=true,refreshPreset=true}={}){
  const platMeta=MoyuStudioBookWizard.getPlatformMeta(platformId);
  const nextId=platMeta?platMeta.id:'';
  spec.platform=nextId;
  spec.platformLabel=platMeta?platMeta.label:'';
  if(manual){
   platformManuallyPicked=Boolean(nextId);
   autoDetectedPlatformNote='';
  }else if(platMeta){
   autoDetectedPlatformNote=`✨ 已从你的点子自动识别目标平台：${platMeta.icon} ${platMeta.label}（已同步爆款起名与 ${platMeta.defaultWpc} 字短章规格）`;
  }
  if(platMeta){
   if(!wpcManuallyPicked)spec.wordsPerChapter=platMeta.defaultWpc;
   if(platMeta.id==='jinjiang'&&getActiveChannel(spec)!=='female'){
    spec.channel='female';
    const nextG=MoyuStudioBookWizard.getGenreCharter(spec.genre,'female',getActiveMatrix());
    spec.genre=nextG.id;
    spec.tropes=[];
    seedOffset=0;
   }
   if(refreshPreset){
    presetManuallyPicked=false;
    if(!promptsDirty){
     selectedPresetId=platMeta.defaultPreset||MoyuStudioBookWizard.recommendConceptionPreset(spec);
     const p=getPresetById(selectedPresetId);
     if(p)promptDraft={system_prompt:String(p.system_prompt||''),directions_prompt:String(p.directions_prompt||''),bible_prompt:String(p.bible_prompt||'')};
    }
   }
  }else if(refreshPreset){
   presetManuallyPicked=false;
   syncPresetToSpecIfAuto({forcePreset:true});
  }
  const syncPlat=nextId||'fanqie',sequence=mountSequence,request=++platformRequest;
  if(backendOnline&&location.protocol!=='file:'){
   pendingPromptCatalog=authorFetchConceptionCatalog(true,syncPlat);
   pendingPromptCatalog.then(cat=>{
    if(!alive()||!cat||sequence!==mountSequence||request!==platformRequest)return;
    if((spec.platform||'fanqie')!==syncPlat)return;
    catalogData=cat;catalogRev++;
    refreshAfterCatalog(sequence,request,syncPlat);
   }).catch(()=>{});
  }
 }
 async function runRefreshTrends(){
  if(trendRefreshing||busyText)return;
  syncCurrentStepInputs();
  const chId=getActiveChannel(spec);
  const gMeta=getActiveGenreMeta(spec);
  const platKey=spec.platform||'fanqie';
  trendRefreshing=true;
  errorText='';
  trendRefreshNotice=`正在雷达扫描【${(MoyuStudioBookWizard.getPlatformMeta(platKey)?.label)||'全网'} · ${gMeta.label}】最新最热流派与金手指…`;
  renderWizard();
  try{
   if(!backendOnline||location.protocol==='file:'){
    trendRefreshing=false;
    trendRefreshNotice=`离线状态下已按「${(MoyuStudioBookWizard.getPlatformMeta(platKey)?.label)||'番茄小说'}」热度×推荐分完成本地重排。`;
    renderWizard();
    return;
   }
   if(!authorConceptionModelReady(catalogData)&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
   if(!alive())return;
   const res=await authorJSON('/api/studio/conception/refresh-trends',{
    method:'POST',
    body:JSON.stringify({
     channel:chId,
     platform:platKey,
     genre:gMeta.id,
     force_offline:!authorConceptionModelReady(catalogData)
    })
   });
   if(!alive())return;
   if(Array.isArray(res.genre_matrix)&&res.genre_matrix.length){
    catalogData={
     ...catalogData,
     genre_matrix:res.genre_matrix,
     golden_finger_library:res.golden_finger_library||catalogData.golden_finger_library,
     trend_radar_meta:res.trend_radar_meta||catalogData.trend_radar_meta
    };
    authorCacheConceptionCatalog(catalogData,platKey);
    catalogRev++;
   }
   trendRefreshing=false;
   const addedSubs=(res.added_sub_genres||[]).length;
   const addedGfs=(res.added_golden_fingers||[]).length;
   trendRefreshNotice=res.notice||`已更新【${gMeta.label}】${addedSubs} 个新风口流派 + ${addedGfs} 个新金手指并按高分自动置顶！`;
   toast(`🔥 已实时更新「${gMeta.label}」最新风口（+${addedSubs} 流派 / +${addedGfs} 金手指）`);
   renderWizard();
  }catch(err){
   if(!alive())return;
   trendRefreshing=false;
   trendRefreshNotice='';
   errorText=`更新最新风口失败：${err.message||'请稍后重试'}`;
   renderWizard();
  }
 }
 function applyPresetSelection(presetId,{forceOverwrite=true}={}){
  const p=getPresetById(presetId);if(!p)return;
  selectedPresetId=p.id;presetManuallyPicked=true;
  if(forceOverwrite){
   promptDraft={system_prompt:String(p.system_prompt||''),directions_prompt:String(p.directions_prompt||''),bible_prompt:String(p.bible_prompt||'')};
   promptsDirty=false;
  }
 }
 function syncCurrentStepInputs({includePrompts=true}={}){
  const hintEl=wrap.querySelector('#wizHint');if(hintEl)spec.hint=hintEl.value;
  const gfEl=wrap.querySelector('#wizGoldenFinger');if(gfEl)spec.goldenFinger=gfEl.value.trim().slice(0,1200);
  const csEl=wrap.querySelector('#wizCustomSubgenre');if(csEl)customSubgenreDraft=csEl.value;
  const titleEl=wrap.querySelector('#wizBookTitle');if(titleEl)title=titleEl.value;
  const skipTitleEl=wrap.querySelector('#wizSkipTitle');if(skipTitleEl)title=skipTitleEl.value;
  const skipPremiseEl=wrap.querySelector('#wizSkipPremise');if(skipPremiseEl)spec.hint=skipPremiseEl.value;
  const customGenreEl=wrap.querySelector('#wizCustomGenre');if(customGenreEl&&customGenreEl.value.trim())spec.genre=customGenreEl.value.trim().slice(0,40);
  const chEl=wrap.querySelector('#wizTotalChapters');if(chEl&&Number(chEl.value)>=3)spec.totalChapters=Math.max(3,Math.min(5000,Math.round(Number(chEl.value))));
  const volEl=wrap.querySelector('#wizTotalVolumes');if(volEl&&Number(volEl.value)>=1)spec.totalVolumes=Math.max(1,Math.min(60,Math.round(Number(volEl.value))));
  const heroEl=wrap.querySelector('#wizProtagonist');if(heroEl)spec.protagonistName=heroEl.value;
  if(includePrompts){
   const sysEl=wrap.querySelector('#wizSysPrompt');if(sysEl)promptDraft.system_prompt=sysEl.value;
   const dirEl=wrap.querySelector('#wizDirPrompt');if(dirEl)promptDraft.directions_prompt=dirEl.value;
   const bibleEl=wrap.querySelector('#wizBiblePrompt');if(bibleEl)promptDraft.bible_prompt=bibleEl.value;
  }
  const dRefEl=wrap.querySelector('#wizDirRefine');if(dRefEl)directionRefine=dRefEl.value;
  if(directions.length&&directions[selectedDirIdx]){
   const curD=directions[selectedDirIdx];
   const dst=wrap.querySelector('#wizEditDirSugTitle');if(dst)curD.suggested_title=dst.value.trim();
   const dt=wrap.querySelector('#wizEditDirTitle');if(dt)curD.title=dt.value.trim();
   const dh=wrap.querySelector('#wizEditDirHook');if(dh)curD.high_concept=dh.value;
   const dp=wrap.querySelector('#wizEditDirPremise');if(dp)curD.premise=dp.value;
   const dhn=wrap.querySelector('#wizEditDirHeroName');
   const dhi=wrap.querySelector('#wizEditDirHeroId');
   if(dhn||dhi){
    if(typeof curD.protagonist!=='object'||!curD.protagonist)curD.protagonist={name:String(curD.protagonist_name||''),identity:''};
    if(dhn){curD.protagonist.name=dhn.value.trim();curD.protagonist_name=dhn.value.trim()}
    if(dhi)curD.protagonist.identity=dhi.value;
   }
   const dgn=wrap.querySelector('#wizEditDirGfName');
   const dgm=wrap.querySelector('#wizEditDirGfMech');
   if(dgn||dgm){
    if(typeof curD.golden_finger!=='object'||!curD.golden_finger)curD.golden_finger={name:'',mechanism:''};
    if(dgn)curD.golden_finger.name=dgn.value.trim();
    if(dgm)curD.golden_finger.mechanism=dgm.value;
   }
  }
  if(foundation){
   const ft=wrap.querySelector('#wizFoundTitle');if(ft){foundation.title=ft.value;title=ft.value}
   const fh=wrap.querySelector('#wizFoundHook');if(fh)foundation.one_line_hook=fh.value;
   const gfn=wrap.querySelector('#wizGfName');if(gfn)foundation.golden_finger.name=gfn.value;
   const gfm=wrap.querySelector('#wizGfMech');if(gfm)foundation.golden_finger.mechanism=gfm.value;
   const gfc=wrap.querySelector('#wizGfCost');if(gfc)foundation.golden_finger.hard_cost=gfc.value;
   const gfg=wrap.querySelector('#wizGfGrowth');if(gfg)foundation.golden_finger.growth_path=gfg.value;
   const wve=wrap.querySelector('#wizWvEra');if(wve)foundation.worldview.era_and_stage=wve.value;
   const wvr=wrap.querySelector('#wizWvRules');if(wvr)foundation.worldview.core_rules=wvr.value;
   const wvf=wrap.querySelector('#wizWvFactions');if(wvf)foundation.worldview.factions_and_conflict=wvf.value;
   const wvi=wrap.querySelector('#wizWvIron');if(wvi)foundation.worldview.narrative_iron_rules=wvi.value;
   wrap.querySelectorAll('[data-found-char-idx]').forEach(row=>{
    const chObj=foundation.characters?.[Number(row.dataset.foundCharIdx)];if(!chObj)return;
    for(const f of ['role','name','identity','personality','desire','flaw']){const el=row.querySelector(`[data-char-f="${f}"]`);if(el)chObj[f]=el.value}
   });
   const fr=wrap.querySelector('#wizFoundRefine');if(fr)foundationRefine=fr.value;
  }
  if(outlineData){
   const os=wrap.querySelector('#wizOutlineSynopsis');if(os)outlineData.master_synopsis=os.value;
   const op=wrap.querySelector('#wizOutlineSelling');if(op)outlineData.core_selling_point=op.value;
   const orm=wrap.querySelector('#wizOutlineRoadmap');if(orm)outlineData.volume_roadmap=orm.value;
   const ovt=wrap.querySelector('#wizOutlineVolTitle');if(ovt)outlineData.volume.title=ovt.value;
   const ovs=wrap.querySelector('#wizOutlineVolSummary');if(ovs)outlineData.volume.summary=ovs.value;
   const ovc=wrap.querySelector('#wizOutlineVolClimax');if(ovc)outlineData.volume.climax_goal=ovc.value;
   const ovb=wrap.querySelector('#wizOutlineBranchLines');if(ovb)outlineData.volume.branch_lines=ovb.value;
   const ovr=wrap.querySelector('#wizOutlineVolRules');if(ovr)outlineData.volume.volume_rules=ovr.value;
   const ovn=wrap.querySelector('#wizOutlineNegBans');if(ovn)outlineData.volume.negative_style_bans=ovn.value;
   const ovsn=wrap.querySelector('#wizOutlineEndSnap');if(ovsn)outlineData.volume.target_entity_snapshot=ovsn.value;
   wrap.querySelectorAll('[data-outline-beat-idx]').forEach(el=>{
    const b=outlineData.volume?.beats?.[Number(el.dataset.outlineBeatIdx)];if(!b)return;
    const st=el.querySelector('[data-beat-f="stage"]');if(st)b.stage=st.value;
    const gl=el.querySelector('[data-beat-f="goal"]');if(gl)b.goal=gl.value;
   });
   wrap.querySelectorAll('[data-outline-thread-idx]').forEach(el=>{
    const th=outlineData.plot_threads?.[Number(el.dataset.outlineThreadIdx)];if(!th)return;
    const tt=el.querySelector('[data-thread-f="title"]');if(tt)th.title=tt.value;
    const tx=el.querySelector('[data-thread-f="text"]');if(tx)th.text=tx.value;
   });
   const orf=wrap.querySelector('#wizOutlineRefine');if(orf)outlineRefine=orf.value;
  }
  if(openingChapters.length){
   wrap.querySelectorAll('[data-wiz-ch-idx]').forEach(card=>{
    const ch=openingChapters[Number(card.dataset.wizChIdx)];if(!ch)return;
    for(const f of ['title','pov','goal','conflict_beat','hook']){const el=card.querySelector(`[data-ch-f="${f}"]`);if(el)ch[f]=el.value}
    card.querySelectorAll('[data-wiz-sc-idx]').forEach(scRow=>{
     const sc=ch.scenes?.[Number(scRow.dataset.wizScIdx)];if(!sc)return;
     for(const f of ['title','location','goal']){const el=scRow.querySelector(`[data-sc-f="${f}"]`);if(el)sc[f]=el.value}
    });
   });
   const cr=wrap.querySelector('#wizChapRefine');if(cr)chaptersRefine=cr.value;
  }
 }

 // 一次开书窗口只绑定一批新卷、章纲和场景 ID。网络重试沿用原编号。
 const wizardAttempt={id:crypto.randomUUID()};
 let pendingCreation=null;
 async function ensureTargetProjectReady(bookTitle,premise,activeSpec,initialProfile){
  if(!backendOnline&&!pendingCreation?.project)throw new Error('本机服务未连接，请恢复连接后再开书');
  if(pendingCreation&&targetMode!=='new')throw new Error('前次开书待核对，请继续打开新作品或先返回书架核对');
  let scope=currentWorkspace();
  const ensureActive=()=>{requireWorkspace(scope);if(!alive())throw new Error('开书窗口已关闭，已停止后续操作')};
  ensureActive();
  const finalTitle=String(bookTitle||'').trim()||'未命名长篇';
  const goalWords=activeSpec.totalWords;
  if(targetMode==='new'&&!isExtend){
   const payload={title:finalTitle,summary:premise,genre:activeSpec.genre,goal:goalWords,initial_profile:initialProfile};
   const signature=JSON.stringify(payload);
   if(pendingCreation&&pendingCreation.signature!==signature)
    throw new Error('前次开书内容与当前输入不同，请先从书架核对已建作品');
   if(!pendingCreation)pendingCreation={signature,key:crypto.randomUUID(),project:null};
   const attempt=pendingCreation;
   if(!attempt.project){
    if(independent)creatingFromShelf=attempt;
    try{
     await durableOperation('/api/projects','POST',{...payload,creation_key:attempt.key},alive,data=>{
      if(!data.project?.id&&!data.state?.project?.id){
       const error=new Error('未收到作品编号');error.receiptUnknown=true;throw error;
      }
      attempt.project=authorRememberProject(data.project||data.state.project);
     });
    }catch(error){
     if(!attempt.project){
      if(error.receiptUnknown)throw new Error('未确认开书结果，请以原内容重试同一次创建或返回书架核对');
      if(pendingCreation===attempt)pendingCreation=null;
      if(independent&&/project not found/i.test(error.message)){
       attempt.refreshShelf=true;
       throw new Error('原作品已从书架移除。构思已保留，请核对书架更新后再建书。');
      }
      throw error;
     }
    }finally{
     if(creatingFromShelf===attempt)creatingFromShelf=null;
     if(attempt.refreshShelf&&(!attempt.project||!alive())&&isCurrentWorkspace(scope))
      void bookNavigation.refreshProfile(scope.owner,{recover:true});
    }
   }
   ensureActive();
   const created=attempt.project;
   if(!created)throw new Error('新作品创建失败');
   // 切到新作品时暂挂向导关闭回调，避免 authorPerformProjectSwitch 提前卸载向导导致总纲/章纲/立项宪章未落盘！
   const prevClose=authorBookWizardClose;
   if(prevClose===closeWizard)authorBookWizardClose=null;
   let switched=false;
   try{
    switched=await bookNavigation.switchTo(created.id);
   }finally{
    if(alive()&&!authorBookWizardClose)authorBookWizardClose=prevClose;
   }
   if(!switched)throw new Error('新作品已创建，暂时无法打开。可以再次点击打开这本书，或从项目大厅进入。');
   scope=currentWorkspace();
   if(scope.owner!==created.id)throw new Error('目标作品已更改，请核对书架');
   ensureActive();
   await authorSyncSharedModelsToProject({targetProjectId:created.id,overwrite:false,silent:true});
   ensureActive();
   targetMode='current';pendingCreation=null;draftKey=projectKey();
  }else if(!isExtend){
   applyProjectFields({title:finalTitle,genre:activeSpec.genre,summary:premise,goal:goalWords,book_status:'writing'});
   save();
   if(!await syncBackend())throw new Error('当前作品保存未完成，请先处理保存提示');
  }
  ensureActive();
  if(isExtend)return ensureActive;
  title=finalTitle;
  return ensureActive;
 }

 const getCustomPromptsPayload=()=>(promptsDirty||hasSavedCustomPrompts)
  ?{system_prompt:promptDraft.system_prompt,directions_prompt:promptDraft.directions_prompt,bible_prompt:promptDraft.bible_prompt}
  :{};
 const buildSyncedSpec=()=>{
  const base=currentSpec();
  const picked=directions[selectedDirIdx]||directions[0]||null;
  if(picked){
   const dp=typeof picked.protagonist==='object'&&picked.protagonist?picked.protagonist:{};
   if(!base.protagonistName&&dp.name)base.protagonistName=String(dp.name).trim();
   const dgf=typeof picked.golden_finger==='object'&&picked.golden_finger?picked.golden_finger:{};
   if(!base.goldenFinger&&(dgf.mechanism||dgf.name))base.goldenFinger=String(dgf.mechanism||dgf.name).trim().slice(0,1200);
  }
  if(foundation){
   const hero=foundation.characters?.[0];
   if(hero?.name)base.protagonistName=String(hero.name).trim();
   if(foundation.golden_finger?.mechanism||foundation.golden_finger?.name){
    const gfn=String(foundation.golden_finger.name||'').trim();
    const gfm=String(foundation.golden_finger.mechanism||'').trim();
    base.goldenFinger=(gfn&&gfm&&!gfm.includes(gfn)?`${gfn}：${gfm}`:(gfm||gfn)).slice(0,1200);
   }
  }
  return base;
 };

 async function runDirections({extraAngle='',regenerateMode='fresh',useBaseDirection=false,keyboard=false}={}){
  if(busyText)return;
  syncCurrentStepInputs();
  const activeSpec=currentSpec();
  const seedText=[activeSpec.hint,extraAngle].filter(Boolean).join('\n');
  const isPolishOne=regenerateMode==='polish_current'&&directions.length>0;
  const startScroll=shellBodyEl.scrollTop;
  let pickedBase=(useBaseDirection||regenerateMode==='from_edits'||isPolishOne)?(directions[selectedDirIdx]||directions[0]||null):null;
  // 防缝合硬校验：仅当彻底切换了不同外挂或流派时才剥离旧挂；深化同一外挂时完整保留当前剧情！
  if(pickedBase&&dirSpecSnapshot){
   const gfChanged=Boolean(activeSpec.goldenFinger&&dirSpecSnapshot.goldenFinger&&activeSpec.goldenFinger.trim()!==dirSpecSnapshot.goldenFinger&&!isSameGoldenFingerFamily(dirSpecSnapshot.goldenFinger,activeSpec.goldenFinger));
   const tropesChanged=Boolean((activeSpec.tropes||[]).join('|')!==dirSpecSnapshot.tropesKey);
   if(gfChanged||tropesChanged){
    pickedBase={...pickedBase};
    if(gfChanged)delete pickedBase.golden_finger;
    if(tropesChanged)delete pickedBase.tag;
   }
  }
  const effRefine=(regenerateMode==='from_edits'||isPolishOne)?directionRefine.trim():'';
  errorText='';
  startBusyTicker(isPolishOne?'正在按最新改动原位精修当前方案（保留原剧情）…':regenerateMode==='from_edits'?'正在按你的最新设定重构 3 套商业方向…':'正在准备构思 3 套高张力切入方向…');
  renderWizard();
  if(backendOnline&&!authorConceptionModelReady(catalogData)&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive()){stopBusyTicker();return}
  const dirReady=authorConceptionModelReady(catalogData);
  startBusyTicker(dirReady
   ?(isPolishOne?'主编正在融合你的新设定原位精修当前方案（1 套更快）':regenerateMode==='from_edits'?'金牌主编正在按你的最新设定重构 3 套方案':'金牌主编正在构思 3 套差异化立项方案与黄金三章')
   :(isPolishOne?'正在精修当前方案（离线预演）':regenerateMode==='from_edits'?'正在按你的手动改动重新生成 3 套方向（离线预演）':'正在生成 3 个切入方向（离线预演）'));
  renderWizard();
  try{
   const res=(!backendOnline||location.protocol==='file:')
    ?{directions:MoyuStudioBookWizard.buildOfflineDirections(title||'未命名长篇',activeSpec.genre,seedText,activeSpec),source:'offline',model_used:'',notice:''}
    :await authorJSON('/api/studio/conception/directions',{
     method:'POST',body:JSON.stringify({
      title:title.trim(),seed_idea:seedText,spec:activeSpec,preset_id:selectedPresetId,
      custom_prompts:getCustomPromptsPayload(),
      regenerate_mode:regenerateMode,
      base_direction:pickedBase,
      refinement_note:effRefine,
      force_offline:!dirReady
     })
    });
   stopBusyTicker();if(!alive())return;
   const incoming=Array.isArray(res.directions)?res.directions:[];
   if(isPolishOne&&incoming.length&&directions.length){
    const nextDirs=[...directions];
    nextDirs[selectedDirIdx]={...incoming[0],id:directions[selectedDirIdx]?.id||incoming[0].id};
    directions=nextDirs;
   }else{
    directions=incoming;
    selectedDirIdx=0;
   }
   directionModelUsed=res.model_used||'';directionSource=res.source||'';directionTelemetry=res.telemetry||null;directionNotice=res.notice||'';
   dirSpecSnapshot=captureSpecSnap(activeSpec);
   dirInputsDirty=false;
   // 作者等待时若已滚动，保留阅读位置。否则在结果可点前完成定位。
   const showResults=Math.abs(shellBodyEl.scrollTop-startScroll)<=1;
   busyText='';renderWizard();
   const section=shellBodyEl.querySelector('.studio-v33-dir-section');
   if(showResults&&section){
    shellBodyEl.scrollTop+=section.getBoundingClientRect().top-shellBodyEl.getBoundingClientRect().top;
    if(keyboard&&document.activeElement===document.body){
     const picked=section.querySelector('[data-wiz-pick].is-selected');
     picked?.focus({preventScroll:true});
     picked?.scrollIntoView({behavior:'instant',block:'nearest'});
    }
   }
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 async function runFoundation({focusPart='all',useDirection=true,regenerateFromEdits=false}={}){
  if(busyText)return;
  syncCurrentStepInputs();
  const activeSpec=buildSyncedSpec();
  let pickedDir=useDirection?(directions[selectedDirIdx]||directions[0]||{}):{};
  if(useDirection&&pickedDir&&dirSpecSnapshot){
   const gfChanged=Boolean(activeSpec.goldenFinger&&dirSpecSnapshot.goldenFinger&&activeSpec.goldenFinger.trim()!==dirSpecSnapshot.goldenFinger&&!isSameGoldenFingerFamily(dirSpecSnapshot.goldenFinger,activeSpec.goldenFinger));
   const tropesChanged=Boolean((activeSpec.tropes||[]).join('|')!==dirSpecSnapshot.tropesKey);
   if(gfChanged||tropesChanged){
    pickedDir={...pickedDir};
    if(gfChanged)delete pickedDir.golden_finger;
    if(tropesChanged)delete pickedDir.tag;
   }
  }
  const finalTitle=(title.trim()||String(foundation?.title||pickedDir.suggested_title||'')).trim();
  errorText='';
  const partLabel={all:'核心地基（金手指 + 世界观 + 核心人物）',golden_finger:'金手指与触发规则',worldview:'世界观与底层铁律',characters:'核心人物组'}[focusPart]||'核心地基';
  startBusyTicker(regenerateFromEdits?`正在按你的手动改动联动重算${partLabel}…`:`正在准备打磨${partLabel}…`);
  renderWizard();
  if(backendOnline&&!authorConceptionModelReady(catalogData)&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive()){stopBusyTicker();return}
  const foundReady=authorConceptionModelReady(catalogData);
  startBusyTicker(foundReady
   ?(regenerateFromEdits?`AI 正在顺着你的手动改动联动重算${partLabel}`:`AI 正在为你打磨${partLabel}`)
   :`正在生成${partLabel}（离线预演）`);
  renderWizard();
  try{
   const res=await authorJSON('/api/studio/conception/foundation',{
    method:'POST',body:JSON.stringify({
     title:finalTitle,seed_idea:activeSpec.hint||'',spec:activeSpec,direction:pickedDir,
     preset_id:selectedPresetId,custom_prompts:getCustomPromptsPayload(),
     refinement_note:foundationRefine,focus_part:focusPart,
     current_foundation:foundation,regenerate_from_edits:regenerateFromEdits,
     force_offline:!foundReady
    })
   });
   stopBusyTicker();if(!alive())return;
   foundation=res.foundation;if(foundation?.title)title=foundation.title;
   if(foundation?.characters?.[0]?.name)spec.protagonistName=String(foundation.characters[0].name).trim();
   if(foundation?.golden_finger?.mechanism)spec.goldenFinger=String(foundation.golden_finger.mechanism).trim().slice(0,1200);
   foundationModelUsed=res.model_used||'';foundationSource=res.source||'';foundationTelemetry=res.telemetry||null;busyText='';
   step='foundation';reachedStepIdx=Math.max(reachedStepIdx,1);
   renderWizard();
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 async function runOutline({focusPart='all',fromEdits=false}={}){
  if(busyText)return;
  syncCurrentStepInputs();
  if(!foundation){errorText='请先完成第 2 站核心地基';renderWizard();return}
  const activeSpec=buildSyncedSpec();
  const pickedDir=directions[selectedDirIdx]||directions[0]||{};
  const partLabel={all:'全书总纲与首卷大纲',master:'全书核心总纲',volume:'首卷大纲与卷末高潮',beats:'本卷四幕节奏节拍',plot_threads:'预埋长线伏笔'}[focusPart]||'全书总纲与首卷大纲';
  errorText='';
  startBusyTicker(fromEdits?`正在按你的手动改动重新生成${partLabel}…`:`正在准备搭建${partLabel}…`);
  renderWizard();
  if(backendOnline&&!authorConceptionModelReady(catalogData)&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive()){stopBusyTicker();return}
  const outlineReady=authorConceptionModelReady(catalogData);
  startBusyTicker(outlineReady
   ?(fromEdits?`AI 正在严格顺着你的手动改动重修${partLabel}`:`AI 正在按你锁定的地基，搭建${partLabel}`)
   :`正在生成${partLabel}（离线预演）`);
  renderWizard();
  try{
   const currentBp=isExtend?await authorJSON('/api/blueprint').catch(()=>({blueprint:{volumes:[]}})):{blueprint:{volumes:[]}};
   const volOffset=isExtend?(currentBp.blueprint?.volumes?.length||0):0;
   const res=await authorJSON('/api/studio/conception/outline',{
    method:'POST',body:JSON.stringify({
     title:foundation.title||title,seed_idea:activeSpec.hint||'',spec:activeSpec,foundation,direction:pickedDir,
     current_outline:outlineData,focus_part:focusPart,
     preset_id:selectedPresetId,custom_prompts:getCustomPromptsPayload(),
     refinement_note:outlineRefine,volume_offset:volOffset,force_offline:!outlineReady
    })
   });
   stopBusyTicker();if(!alive())return;
   if(!outlineData||focusPart==='all'||focusPart==='plot_threads'){
    checkedThreadIndices=new Set((res.outline?.plot_threads||[]).map((_,i)=>i));
   }else{
    // 单独重算总纲、卷纲或节拍时保留伏笔草稿，含未填完的行和作者取消的勾选。
    res.outline.plot_threads=outlineData.plot_threads;
   }
   outlineData=res.outline;outlineModelUsed=res.model_used||'';outlineSource=res.source||'';outlineTelemetry=res.telemetry||null;
   busyText='';step='outline';reachedStepIdx=Math.max(reachedStepIdx,2);
   renderWizard();
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 async function runOpeningChapters(targetCount=openingCount,{fromEdits=false,fromChapterIndex=0,onlySingleChapter=false}={}){
  if(busyText)return;
  syncCurrentStepInputs();
  if(!foundation||!outlineData){errorText='请先锁定总纲与首卷大纲';renderWizard();return}
  openingCount=Math.max(1,Math.min(8,Number(targetCount)||3));
  const activeSpec=buildSyncedSpec();
  const pickedDir=directions[selectedDirIdx]||directions[0]||{};
  const passCurrent=(fromEdits||fromChapterIndex>0||onlySingleChapter)&&openingChapters.length?openingChapters:null;
  errorText='';
  const busyDesc=onlySingleChapter
   ?`第 ${fromChapterIndex+1} 章章纲`
   :(fromChapterIndex>0?`第 ${fromChapterIndex+1}–${Math.max(openingCount,openingChapters.length)} 章后续章纲`:`黄金前 ${openingCount} 章章纲`);
  startBusyTicker(fromEdits||fromChapterIndex>0?`正在按你的手动改动重新生成${busyDesc}…`:`正在准备生成${busyDesc}…`);
  renderWizard();
  if(backendOnline&&!authorConceptionModelReady(catalogData)&&typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!alive()){stopBusyTicker();return}
  const chapReady=authorConceptionModelReady(catalogData);
  startBusyTicker(chapReady
   ?(fromEdits||fromChapterIndex>0?`AI 正在紧承你的手动改动重修${busyDesc}`:`AI 正在按锁定地基与总纲，精写${busyDesc}`)
   :`正在生成${busyDesc}（离线预演）`);
  renderWizard();
  try{
   const startOrd=isExtend?(state.chapters.length+1):1;
   const res=await authorJSON('/api/studio/conception/chapters',{
    method:'POST',body:JSON.stringify({
     mode:'opening',title:foundation.title||title,seed_idea:activeSpec.hint||'',spec:activeSpec,
     direction:pickedDir,foundation,outline:outlineData,
     current_chapters:passCurrent,from_chapter_index:fromChapterIndex,only_single_chapter:onlySingleChapter,
     count:openingCount,start_ordinal:startOrd,refinement_note:chaptersRefine,
     preset_id:selectedPresetId,custom_prompts:getCustomPromptsPayload(),
     force_offline:!chapReady
    })
   });
   stopBusyTicker();if(!alive())return;
   openingChapters=Array.isArray(res.chapters)?res.chapters:[];
   chaptersModelUsed=res.model_used||'';chaptersSource=res.source||'';chaptersTelemetry=res.telemetry||null;busyText='';
   step='chapters';reachedStepIdx=Math.max(reachedStepIdx,3);
   renderWizard();
  }catch(err){stopBusyTicker();if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 const wizardRefineCtrl=authorCreateInlineRefineController({
  wrap,
  syncInputs:syncCurrentStepInputs,
  getContext:()=>({
   title:foundation?.title||title||'',
   seed_idea:spec.hint||'',
   spec:buildSyncedSpec(),
   preset_id:selectedPresetId,
   custom_prompts:getCustomPromptsPayload(),
   direction:directions[selectedDirIdx]||directions[0]||null,
   foundation,
   outline:outlineData,
   chapters:openingChapters,
   catalogData
  }),
  readTarget:(btn,key,kind)=>{
   if(kind==='text'){
    const sel=btn.dataset.refineTarget||'';
    const el=sel?wrap.querySelector(sel):null;
    if(!el)return null;
    let owner=wrap;
    if(key.startsWith('dir.'))owner=directions[selectedDirIdx];
    else if(key.startsWith('found.'))owner=foundation;
    else if(key.startsWith('outline.'))owner=outlineData;
    else if(key.startsWith('prompt.'))owner=promptDraft;
    else if(key.startsWith('ch.'))owner=openingChapters[Number(btn.closest('[data-wiz-ch-idx]')?.dataset.wizChIdx)];
    return {value:el.value,owner};
   }
   if(kind==='character'){
    const row=btn.closest('[data-found-char-idx]');
    const idx=Number(row?.dataset.foundCharIdx);
    const ch=foundation?.characters?.[idx];
    return ch?{object:ch}:null;
   }
   if(kind==='beat'){
    const row=btn.closest('[data-outline-beat-idx]');
    const idx=Number(row?.dataset.outlineBeatIdx);
    const b=outlineData?.volume?.beats?.[idx];
    return b?{object:b}:null;
   }
   if(kind==='thread'){
    const row=btn.closest('[data-outline-thread-idx]');
    const idx=Number(row?.dataset.outlineThreadIdx);
    const th=outlineData?.plot_threads?.[idx];
    return th?{object:th}:null;
   }
   if(kind==='scene'){
    const scRow=btn.closest('[data-wiz-sc-idx]');
    const chCard=btn.closest('[data-wiz-ch-idx]');
    const sc=openingChapters?.[Number(chCard?.dataset.wizChIdx)]?.scenes?.[Number(scRow?.dataset.wizScIdx)];
    return sc?{object:sc}:null;
   }
   if(kind==='chapter'){
    const chCard=btn.closest('[data-wiz-ch-idx]');
    const ch=openingChapters?.[Number(chCard?.dataset.wizChIdx)];
    return ch?{object:ch}:null;
   }
   if(kind==='direction'){
    const curD=directions[selectedDirIdx]||directions[0];
    return curD?{object:curD}:null;
   }
   return null;
  },
  applyResult:(btn,key,kind,res)=>{
   if(kind==='text'){
    const sel=btn.dataset.refineTarget||'';
    const el=sel?wrap.querySelector(sel):null;
    if(!el)return [];
    el.value=String(res?.refined_text??'');
    el.dispatchEvent(new Event('input',{bubbles:true}));
    if(key.startsWith('prompt.'))promptsDirty=true;
    return [el];
   }
   const obj=res?.refined_object;
   if(!obj||typeof obj!=='object')return [];
   if(kind==='character'){
    const row=btn.closest('[data-found-char-idx]');
    const idx=Number(row?.dataset.foundCharIdx);
    const ch=foundation?.characters?.[idx];
    if(!row||!ch)return [];
    const touched=[];
    for(const f of ['role','name','identity','personality','desire','flaw']){
     if(obj[f]!==undefined){ch[f]=String(obj[f]);const inp=row.querySelector(`[data-char-f="${f}"]`);if(inp){inp.value=ch[f];touched.push(inp)}}
    }
    return touched;
   }
   if(kind==='beat'){
    const row=btn.closest('[data-outline-beat-idx]');
    const idx=Number(row?.dataset.outlineBeatIdx);
    const b=outlineData?.volume?.beats?.[idx];
    if(!row||!b)return [];
    const touched=[];
    for(const f of ['stage','goal']){
     if(obj[f]!==undefined){b[f]=String(obj[f]);const inp=row.querySelector(`[data-beat-f="${f}"]`);if(inp){inp.value=b[f];touched.push(inp)}}
    }
    return touched;
   }
   if(kind==='thread'){
    const row=btn.closest('[data-outline-thread-idx]');
    const idx=Number(row?.dataset.outlineThreadIdx);
    const th=outlineData?.plot_threads?.[idx];
    if(!row||!th)return [];
    const touched=[];
    for(const f of ['title','text']){
     if(obj[f]!==undefined){th[f]=String(obj[f]);const inp=row.querySelector(`[data-thread-f="${f}"]`);if(inp){inp.value=th[f];touched.push(inp)}}
    }
    return touched;
   }
   if(kind==='scene'){
    const scRow=btn.closest('[data-wiz-sc-idx]');
    const chCard=btn.closest('[data-wiz-ch-idx]');
    const sc=openingChapters?.[Number(chCard?.dataset.wizChIdx)]?.scenes?.[Number(scRow?.dataset.wizScIdx)];
    if(!scRow||!sc)return [];
    const touched=[];
    for(const f of ['title','location','goal']){
     if(obj[f]!==undefined){sc[f]=String(obj[f]);const inp=scRow.querySelector(`[data-sc-f="${f}"]`);if(inp){inp.value=sc[f];touched.push(inp)}}
    }
    return touched;
   }
   if(kind==='chapter'){
    const chCard=btn.closest('[data-wiz-ch-idx]');
    const ch=openingChapters?.[Number(chCard?.dataset.wizChIdx)];
    if(!chCard||!ch)return [];
    const touched=[];
    for(const f of ['title','pov','goal','conflict_beat','hook']){
     if(obj[f]!==undefined){ch[f]=String(obj[f]);const inp=chCard.querySelector(`[data-ch-f="${f}"]`);if(inp){inp.value=ch[f];touched.push(inp)}}
    }
    if(Array.isArray(obj.scenes)&&obj.scenes.length&&Array.isArray(ch.scenes)){
     chCard.querySelectorAll('[data-wiz-sc-idx]').forEach((scRow,si)=>{
      const ns=obj.scenes[si];const os=ch.scenes[si];if(!ns||!os)return;
      for(const f of ['title','location','goal']){
       if(ns[f]!==undefined){os[f]=String(ns[f]);const inp=scRow.querySelector(`[data-sc-f="${f}"]`);if(inp){inp.value=os[f];touched.push(inp)}}
      }
     });
    }
    return touched;
   }
   if(kind==='direction'){
    const curD=directions[selectedDirIdx];
    if(!curD)return [];
    Object.assign(curD,obj);
    renderWizard();
    return [];
   }
   return [];
  }
 });

 async function finalizeFourStationBook({autoStartFirstChapter=false}={}){
  if(busyText)return;
  syncCurrentStepInputs();
  if(!foundation||!outlineData||!openingChapters.length){errorText='章纲数据不完整，请先生成开局章纲';renderWizard();return}
  const activeSpec=buildSyncedSpec();
  const finalTitle=String(foundation.title||title||'未命名长篇').trim()||'未命名长篇';
  const heroObj=foundation.characters?.[0]||{};
  if(heroObj.name)activeSpec.protagonistName=heroObj.name;
  if(foundation.golden_finger?.mechanism)activeSpec.goldenFinger=foundation.golden_finger.mechanism;
  const volId=`vol_v33_${wizardAttempt.id}`;
  const beatsTxt=(outlineData.volume?.beats||[]).map(b=>`${b.stage}：${b.goal}`).join('\n');
  const volSummary=[outlineData.volume?.summary||'',outlineData.volume?.climax_goal?`【卷末高潮】${outlineData.volume.climax_goal}`:'',beatsTxt?`【节奏节拍】\n${beatsTxt}`:''].filter(Boolean).join('\n');
  const fastCostPlat=MoyuStudioBookWizard.isFastDopaminePlatform(activeSpec.platform)||selectedPresetId==='fanqie-golden3-hook';
  const blueprint={
   premise:String(outlineData.master_synopsis||foundation.one_line_hook||activeSpec.hint||'').trim(),
   genre:activeSpec.genre,audience:activeSpec.channelLabel||'长篇读者',tone:activeSpec.pacing||'强冲突快节奏',
   contract:[
    `【叙事铁律】${foundation.worldview.narrative_iron_rules}`,
    `【全书立项总览】《${finalTitle}》｜${MoyuStudioBookWizard.buildSpecSummaryLine(activeSpec)}`,
    `【金手指与${fastCostPlat?'触发规则':'硬代价'}】${foundation.golden_finger.name}：${foundation.golden_finger.mechanism}｜${fastCostPlat?'触发阀门':'硬代价'}：${foundation.golden_finger.hard_cost}`
   ].join('\n'),
   outline:[
    `【一句话高概念】${foundation.one_line_hook}`,
    `【全书总纲】${outlineData.master_synopsis}`,
    `【核心爽点】${outlineData.core_selling_point}`,
    `【分卷路线】${outlineData.volume_roadmap}`
   ].join('\n'),
   volumes:[{
    id:volId,title:String(outlineData.volume?.title||'第 1 卷 破局起势').trim(),summary:volSummary,
    chapters:openingChapters.map((ch,idx)=>({
     id:`ch_v33_${idx+1}_${wizardAttempt.id}`,
     title:String(ch.title||`第 ${idx+1} 章`).trim(),
     goal:[ch.goal||'',ch.conflict_beat?`【核心节拍】${ch.conflict_beat}`:''].filter(Boolean).join('\n'),
     pov:String(ch.pov||`${heroObj.name||'主角'}（${activeSpec.povLabel}）`).trim(),
     hook:String(ch.hook||'').trim(),
     scenes:(Array.isArray(ch.scenes)?ch.scenes:[]).map((sc,si)=>({
      id:`sc_v33_${idx+1}_${si+1}_${wizardAttempt.id}`,
      title:String(sc.title||`场景 ${si+1}`).trim(),location:String(sc.location||'').trim(),
      pov:String(sc.pov||ch.pov||activeSpec.povLabel).trim(),goal:String(sc.goal||'').trim()
     }))
    }))
   }]
  };
  const worldCards=[];
  if(!isExtend)worldCards.push(MoyuStudioBookWizard.buildSpecRecord(finalTitle,activeSpec,blueprint.premise));
  if(foundation.golden_finger?.name){
   worldCards.push({
    type:'规则',name:foundation.golden_finger.name,aliases:['核心金手指','外挂'],
    description:`【核心机制】${foundation.golden_finger.mechanism}\n【${fastCostPlat?'趣味触发条件与爽点阀门':'硬代价与限制'}】${foundation.golden_finger.hard_cost}\n【升级路线】${foundation.golden_finger.growth_path}`
   });
  }
  const activeGenreMeta=getActiveGenreMeta(activeSpec);
  const fp=foundation.foundation_pillars||activeGenreMeta.foundation_pillars||{};
  const pEra=fp.era_and_stage?.label||'核心舞台';
  const pRules=fp.core_rules?.label||'底层法则';
  const pFac=fp.factions_and_conflict?.label||'势力与核心矛盾';
  const pIron=fp.narrative_iron_rules?.label||'叙事铁律';
  worldCards.push({
   type:'世界观',name:`《${finalTitle}》${activeGenreMeta.label}世界观地基`,aliases:['世界观总纲','开书立项',activeGenreMeta.label],
   description:`【${pEra}】${foundation.worldview.era_and_stage}\n【${pRules}】${foundation.worldview.core_rules}\n【${pFac}】${foundation.worldview.factions_and_conflict}\n【${pIron}】${foundation.worldview.narrative_iron_rules}`
  });
  for(const ch of (foundation.characters||[])){
   if(!ch?.name?.trim())continue;
   worldCards.push({
    type:'人物',name:ch.name.trim(),aliases:ch.role?[ch.role]:[],
    description:[
     `【定位】${ch.role||'核心人物'}`,
     `【身份处境】${ch.identity||''}`,
     ch.personality?`【性格底线与口吻】${ch.personality}`:'',
     `【核心欲望】${ch.desire||''}`,
     `【性格弱点】${ch.flaw||''}`
    ].filter(Boolean).join('\n')
   });
  }
  const plotThreads=(outlineData.plot_threads||[]).filter((_,idx)=>checkedThreadIndices.has(idx));
  const heroBottomLine=[heroObj.personality,heroObj.flaw].filter(Boolean).join('；');
  errorText='';startBusyTicker(autoStartFirstChapter?'正在建书、写入全部设定与专属文风，并马上开工写第 1 章':'正在建书、写入核心设定卡、立项宪章、完整卷纲与黄金开局章纲');renderWizard();
  try{
   const preset=getPresetById(selectedPresetId);
   const wizardImportPayload=backendOnline?{
    volume_id:volId,
    words_per_chapter:Number(activeSpec.wordsPerChapter||2000),
    volume_guide:{
     main_target:String(outlineData.volume?.summary||'').trim().slice(0,1200),
     climax_goal:String(outlineData.volume?.climax_goal||'').trim(),
     core_conflict:String(outlineData.core_selling_point||'').trim().slice(0,500),
     branch_lines:String(outlineData.volume?.branch_lines||'').trim().slice(0,1000),
     volume_rules:String(outlineData.volume?.volume_rules||'').trim().slice(0,1000),
     negative_style_bans:String(outlineData.volume?.negative_style_bans||'').trim().slice(0,800),
     target_entity_snapshot:String(outlineData.volume?.target_entity_snapshot||'').trim().slice(0,1000)
    },
    beats:Array.isArray(outlineData.volume?.beats)?outlineData.volume.beats:[],
    chapter_exts:blueprint.volumes[0].chapters.map((pc,idx)=>({
     plan_id:pc.id,
     featured_entities:Array.isArray(openingChapters[idx]?.featured_characters)?openingChapters[idx].featured_characters:[],
     conflict_beat:String(openingChapters[idx]?.conflict_beat||'').trim()
    }))
   }:null;
   const input={
    blueprint,direction:{title:finalTitle,premise:blueprint.premise,protagonist:heroObj,golden_finger:foundation.golden_finger},
    spec:activeSpec,isExtend,worldCards,plotThreads,
    applySuiteId:autoApplyMasterSuite?(preset?.linked_suite_id||''):'',
    presetId:selectedPresetId,saveCharter:autoApplyMasterSuite,
    narrativeIronRules:String(foundation.worldview?.narrative_iron_rules||'').trim(),
    protagonistBottomLine:heroBottomLine,wizardImportPayload
   };
   const profile=isExtend?undefined:authorWizardProfile(MoyuStudioBookWizard.normalizeSpec(activeSpec),input);
   const signature=JSON.stringify([blueprint,profile,worldCards,plotThreads,wizardImportPayload]);
   if(!wizardAttempt.scope){
    const creating=targetMode==='new'&&!isExtend;
    const ensureTarget=await ensureTargetProjectReady(finalTitle,blueprint.premise,activeSpec,profile);
    ensureTarget();
    wizardAttempt.scope=currentWorkspace();
    wizardAttempt.profileSaved=creating;
    wizardAttempt.signature=signature;
   }
   const ensureActive=()=>{
    requireWorkspace(wizardAttempt.scope);
    if(!alive())throw new Error('开书窗口已关闭，已停止后续操作');
    if(targetMode!=='current'||wizardAttempt.signature!==signature)
     throw new Error('这次立项已有部分保存，请以原内容重试或先在书架核对');
   };
   ensureActive();
   const result=await authorFinalizeWizardBook({...input,attempt:wizardAttempt,ensureActive,openingSpec:openingSpec()});
   ensureActive();
   const targetAfterCreate=currentNavigation();
   const targetChAfterCreate=chapter();
   stopBusyTicker();closeWizard();
   if(!result.incomplete.length&&autoStartFirstChapter&&authorAIModelConfigured()&&targetChAfterCreate){
    if(typeof syncTimer!=='undefined')clearTimeout(syncTimer);
    if(!backendOnline||!await syncBackend())return;
    requestAnimationFrame(()=>{
     setTimeout(()=>{
      if(!targetAfterCreate()||view!=='editor')return;
      authorSetCenterTarget(null);
      const chTarget=chapter();
      if(!chTarget||chTarget.id!==targetChAfterCreate.id)return;
      const taskSel=document.querySelector('#aiTask');
      if(taskSel){taskSel.value='continue';taskSel.dispatchEvent(new Event('change',{bubbles:true}))}
      const budgetEl=document.querySelector('#aiBudgetContinuation');
      if(budgetEl){
       const wantLong=Number(activeSpec.wordsPerChapter||2000)>=3500;
       if(budgetEl.checked!==wantLong){budgetEl.checked=wantLong;budgetEl.dispatchEvent(new Event('change',{bubbles:true}))}
      }
      const instrEl=document.querySelector('#aiInstruction');
      if(instrEl){
       const scLines=(Array.isArray(chTarget.scenes)?chTarget.scenes:[]).map((sc,i)=>`${i+1}.${sc.title}${sc.location?`（${sc.location}）`:''}：${sc.goal}`).join('；');
       const goalTxt=String(chTarget.chapter_goal||'').trim();
       const hookTxt=String(chTarget.hook||'').trim();
       const chTag=isExtend?`《${chTarget.title||'本卷首章'}》`:'第 1 章';
       instrEl.value=[
        `请按已锁定的本书专属流派文风与${chTag}施工图直接写出黄金开篇正文，第一句直接入戏起场，拒绝慢热铺垫和设定说明书。`,
        goalTxt?`【本章目标】${goalTxt.slice(0,260)}`:'',
        scLines?`【分场推进】${scLines.slice(0,320)}`:'',
        hookTxt?`【章尾钩子】${hookTxt.slice(0,160)}`:''
       ].filter(Boolean).join('\n').slice(0,1200);
       instrEl.dispatchEvent(new Event('input',{bubbles:true}));
      }
      if(typeof generateAI==='function'){
       toast(`已建书《${finalTitle}》，正按专属流派文风为你开工撰写${isExtend?'本卷首章':'第 1 章'}…`);
       generateAI();
      }
     },120);
    });
   }
  }catch(err){
   stopBusyTicker();
   if(alive()){
    busyText='';
    errorText=err.receiptUnknown?'未收到保存回执。请保持原内容重试，将核对已建作品和章节。':err.message;
    renderWizard();
   }
  }
 }

 async function quickSkipAndCreate(){
  if(busyText)return;
  if(wizardAttempt.scope)return toast('已有部分开书内容保存，请返回四站引导重试或在书架核对');
  syncCurrentStepInputs();
  const finalTitle=(wrap.querySelector('#wizSkipTitle')?.value||title||'').trim()||'未命名长篇';
  const finalPremise=(wrap.querySelector('#wizSkipPremise')?.value||spec.hint||'').trim();
  const activeSpec=currentSpec();
  const chId=getActiveChannel(activeSpec);
  errorText='';busyText='正在快速建书并进入工作台…';renderWizard();
  try{
   const creating=targetMode==='new'&&!isExtend;
   const preset=getPresetById(selectedPresetId);
   const profile={
    platform:activeSpec.platform||'fanqie',
    preset_id:selectedPresetId||'',
    channel:chId==='female'?'女频言情':'男频连载',
    pov:activeSpec.povLabel||'',
    target_chapters:Number(activeSpec.totalChapters||0),
    ...(creating&&activeSpec.protagonistName?{protagonist:activeSpec.protagonistName}:{}),
    tags:Array.isArray(activeSpec.tropes)?activeSpec.tropes:[],
    charter:autoApplyMasterSuite?{
     channel:chId,
     platform:activeSpec.platform||'fanqie',
     genre:activeSpec.genre||'',
     tropes:Array.isArray(activeSpec.tropes)?activeSpec.tropes:[],
     golden_finger:activeSpec.goldenFinger||'',
     archetype:activeSpec.archetype||'',
     pov:activeSpec.povLabel||'',
     words_per_chapter:Number(activeSpec.wordsPerChapter||2000),
     suite_id:preset?.linked_suite_id||'',
     preset_id:selectedPresetId||''
    }:undefined
   };
   const ensureActive=await ensureTargetProjectReady(finalTitle,finalPremise,activeSpec,creating?profile:undefined);
   ensureActive();
   if(!creating&&!await authorSaveProjectProfile(requestedProject,profile))throw new Error('作品已保存，档案尚未写入。请保留本页重试');
   ensureActive();
   let voiceSaved=true;
   if(activeSpec.stylePresetId||activeSpec.platform){
    const spId=String(activeSpec.stylePresetId||'').trim();
    if(typeof MoyuStudioVoiceProfile!=='undefined'){
     MoyuStudioVoiceProfile.saveProfile({presetId:spId,platformOverride:activeSpec.platform||'',renweiEnabled:true,autoTempEnabled:true,antiAiEnabled:true},requestedProject);
    }
    if(backendOnline&&location.protocol!=='file:'){
     await authorJSON('/api/studio/voice-profile',{
      method:'POST',headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'},
      body:JSON.stringify({preset_id:spId,platform_override:activeSpec.platform||'',renwei_enabled:true,auto_temp_enabled:true,anti_ai_enabled:true})
     }).catch(()=>{voiceSaved=false});
    }
   }
   ensureActive();
   const notices=new Set();
   if(!voiceSaved)notices.add('文风设置未确认，请在文风库核对');
   const localNotice=isExtend?'':await authorSaveWizardLocalSettings(requestedProject,{...activeSpec,bookTitle:finalTitle},openingSpec(),notices,ensureActive);
   ensureActive();
   if(localNotice)notices.add(localNotice);
   authorSetCenterTarget(null);
   authorMarkProjectEntered(requestedProject);closeWizard();
   setWorkspaceView('editor');render();
   toast(notices.size?`已建书《${finalTitle}》，${[...notices].join('。')}`:`已快速建书《${finalTitle}》`,notices.size?6000:1500);
  }catch(err){if(alive()){busyText='';errorText=err.message;renderWizard()}}
 }

 function ensureWizardShell(){
  if(shellMounted&&shellBodyEl?.isConnected)return;
  wrap.innerHTML=`<div class="modal studio-wiz-modal studio-wiz-modal-wide studio-v33-wiz" role="dialog" aria-modal="true" tabindex="-1" aria-label="${isExtend?'续规划下一卷':'故事立项开书工坊'}">
   <div class="studio-wiz-head">
    <div>
     <h3>${isExtend?'✨ AI 续规划下一卷':'🎯 AI 故事立项开书工坊'}</h3>
     <p class="modal-help">先确诊男/女频、平台、题材与金手指 → 拍板题材专属地基 → 锁定总纲首卷 → 黄金章纲直接开写</p>
    </div>
    <div class="studio-v33-head-tools">
     <button type="button" id="wizHeadModelPill" class="studio-wiz-head-model-pill" data-wiz-open-settings></button>
     <button type="button" class="ghost-btn studio-wiz-head-btn" data-wiz-toggle-pro aria-expanded="false" title="展开 6 套商业提示词模板、技法积木与全书人称/体量参数">⚡ 商业提示词与规格</button>
     ${!isExtend?'<button type="button" class="ghost-btn studio-wiz-head-btn" data-wiz-skip-toggle title="老手快捷通道：跳过四站引导，直接建书进工作台">⏭ 跳过引导</button>':''}
     <button type="button" class="icon-btn" data-wiz-close aria-label="关闭向导">×</button>
    </div>
   </div>
   <ol class="studio-wiz-stepper is-4step"></ol>
   <div class="studio-wiz-trace-slot" hidden></div>
   <div class="studio-wiz-body"></div>
   <div class="modal-actions"></div>
  </div>`;
  shellStepperEl=wrap.querySelector('.studio-wiz-stepper');
  const shellTraceEl=wrap.querySelector('.studio-wiz-trace-slot');
  shellBodyEl=wrap.querySelector('.studio-wiz-body');
  shellActionsEl=wrap.querySelector('.modal-actions');
  if(shellTraceEl&&globalThis.MoyuStudioAITrace&&!wizTraceUnsub){
   const wizOpenedMs=Date.now()-2000;
   const paintWizTrace=list=>{
    if(!shellTraceEl.isConnected)return;
    const picked=(Array.isArray(list)?list:[]).find(item=>item.channel==='studio'&&(item.status==='running'||Date.parse(item.started_at||'')>=wizOpenedMs));
    if(!picked){shellTraceEl.hidden=true;shellTraceEl.innerHTML='';return}
    shellTraceEl.hidden=false;
    const prevScrolls=new Map();
    shellTraceEl.querySelectorAll('[data-trace-scroll]').forEach(el=>{
     prevScrolls.set(el.dataset.traceScroll,{top:el.scrollTop,atBottom:el.scrollHeight-el.scrollTop-el.clientHeight<24});
    });
    shellTraceEl.innerHTML=globalThis.MoyuStudioAITrace.renderTraceCard(picked,{compact:true});
    globalThis.MoyuStudioAITrace.bindThoughtToggles(shellTraceEl);
    if(picked.status==='running'){
     shellTraceEl.querySelectorAll('details').forEach(d=>{if(!d.dataset.userClosed)d.open=true});
    }
    shellTraceEl.querySelectorAll('[data-trace-scroll]').forEach(el=>{
     const prev=prevScrolls.get(el.dataset.traceScroll);
     if(prev&&!prev.atBottom)el.scrollTop=prev.top;
     else el.scrollTop=el.scrollHeight;
    });
   };
   wizTraceUnsub=globalThis.MoyuStudioAITrace.subscribe(paintWizTrace);
   paintWizTrace(globalThis.MoyuStudioAITrace.getTraces());
  }
  shellBodyEl.addEventListener('click',e=>captureWizAnchor(e.target),true);
  shellBodyEl.addEventListener('change',e=>captureWizAnchor(e.target),true);
  shellMounted=true;
 }

 function formatWizScaleGuardText(sp){
  const chs=Math.max(3,Math.min(5000,Math.round(Number(sp?.totalChapters)||300)));
  const vols=Math.max(1,Math.min(60,Math.round(Number(sp?.totalVolumes)||5)));
  const wpc=Math.max(500,Math.min(20000,Math.round(Number(sp?.wordsPerChapter)||2000)));
  const totalWan=((chs*wpc)/10000).toFixed(1).replace(/\.0$/,'');
  const perVolCh=Math.max(1,Math.round(chs/vols));
  const perVolWan=((perVolCh*wpc)/10000).toFixed(1).replace(/\.0$/,'');
  if(vols>1){
   return `📊 宏观大盘护栏：全书 ${vols} 卷 · ${chs} 章 · 约 ${totalWan} 万字（均卷 ${perVolCh} 章 / 约 ${perVolWan} 万字），防 10 万字验证期提前收尾`;
  }
  return `📊 本卷大盘规格：${chs} 章 · 约 ${totalWan} 万字（单章约 ${wpc.toLocaleString()} 字）`;
 }
 function renderProDrawerHtml(s){
  if(!proPanelOpen)return '';
  const presets=catalogData.presets||AUTHOR_FALLBACK_CONCEPTION_PRESETS;
  const activePreset=getPresetById(selectedPresetId);
  const chips=Array.isArray(catalogData.craft_chips)?catalogData.craft_chips:[];
  const planner=catalogData.planner_model||{};
  const isCustomGenre=!MoyuStudioBookWizard.GENRES.includes(s.genre);
  let editorHtml='';
  if(promptTab==='preview'){
   const preview=MoyuStudioBookWizard.composeConceptionPreview({
    title,seedIdea:s.hint,spec:s,systemPrompt:promptDraft.system_prompt,
    stagePrompt:promptDraft.directions_prompt,stageLabel:'一句话发散构思'
   });
   editorHtml=`<div class="studio-conception-preview-box">
    <div class="studio-conception-preview-part"><strong>System（总编人设）</strong><pre>${esc(preview.system)}</pre></div>
    <div class="studio-conception-preview-part"><strong>User（当前点子与规格）</strong><pre>${esc(preview.user)}</pre></div>
   </div>`;
  }else if(promptTab==='directions'){
   editorHtml=`<label class="studio-conception-editor-label"><span class="studio-wiz-field-head"><span>方向发散提示词</span>${authorRefineChipHtml('prompt.directions','方向发散提示词',{stage:'prompt',target:'#wizDirPrompt'})}</span><textarea id="wizDirPrompt" rows="4" spellcheck="false">${escTextarea(promptDraft.directions_prompt)}</textarea></label>`;
  }else if(promptTab==='bible'){
   editorHtml=`<label class="studio-conception-editor-label"><span class="studio-wiz-field-head"><span>大纲与章纲补充提示词</span>${authorRefineChipHtml('prompt.bible','大纲与章纲补充提示词',{stage:'prompt',target:'#wizBiblePrompt'})}</span><textarea id="wizBiblePrompt" rows="4" spellcheck="false">${escTextarea(promptDraft.bible_prompt)}</textarea></label>`;
  }else{
   editorHtml=`<label class="studio-conception-editor-label"><span class="studio-wiz-field-head"><span>立项总编人设与商业铁律（全程生效）</span>${authorRefineChipHtml('prompt.system','立项总编人设提示词',{stage:'prompt',target:'#wizSysPrompt'})}</span><textarea id="wizSysPrompt" rows="4" spellcheck="false">${escTextarea(promptDraft.system_prompt)}</textarea></label>`;
  }
  return `<section class="studio-v33-pro-drawer" id="studioWizProDrawer">
   <div class="studio-conception-dock-head">
    <div><h4>⚡ 专业模式：6 套商业提示词与全书硬规格</h4><p class="studio-conception-dock-sub">${hasSavedCustomPrompts?'✓ 已自动载入你「存为我的默认」的立项提示词，所有立项与滚动章纲阶段均会自动生效。':'平时可保持收起；修改后所有阶段自动沿用，点「存为我的默认」可跨新书长期保留。'}</p></div>
    <span class="studio-conception-model-pill${planner.configured?'':' is-offline'}">${planner.configured?`🤖 ${esc(planner.name||planner.model)}`:'离线预演模式'}</span>
   </div>
   <div class="studio-conception-preset-grid">${presets.map(p=>`<button type="button" class="studio-conception-preset-card" data-wiz-preset="${esc(p.id)}" aria-pressed="${selectedPresetId===p.id}">
    <div class="studio-conception-preset-top"><strong>${esc(p.name)}</strong><span>${esc(p.badge||'商业预设')}</span></div>
    <small>${esc(p.summary)}</small>
   </button>`).join('')}</div>
   <div class="studio-conception-prompt-tabs" role="tablist">
    <button type="button" role="tab" class="studio-conception-tab" data-wiz-ptab="system" aria-selected="${promptTab==='system'}">1. 总编人设</button>
    <button type="button" role="tab" class="studio-conception-tab" data-wiz-ptab="directions" aria-selected="${promptTab==='directions'}">2. 发散指令</button>
    <button type="button" role="tab" class="studio-conception-tab" data-wiz-ptab="bible" aria-selected="${promptTab==='bible'}">3. 大纲指令</button>
    <button type="button" role="tab" class="studio-conception-tab" data-wiz-ptab="preview" aria-selected="${promptTab==='preview'}">👁 提示词预览</button>
   </div>
   ${editorHtml}
   ${chips.length?`<div class="studio-conception-chips-bar"><span class="studio-conception-chips-label">🧩 技法积木：</span><div class="studio-wiz-pills">${chips.map(ch=>`<button type="button" class="studio-tpl-pill studio-conception-chip" data-wiz-craft-chip="${esc(ch.id)}" title="${esc(ch.snippet)}">＋ ${esc(ch.label)}</button>`).join('')}</div></div>`:''}
   <div class="studio-conception-dock-foot">
    <label class="studio-conception-suite-check"><input type="checkbox" id="wizAutoApplySuite" ${autoApplyMasterSuite?'checked':''}><span>开书将「📌 开书确诊立项宪章」钉选写入本书记忆中枢（单书独立防串味，绝不污染其他作品）</span></label>
    <div class="studio-conception-dock-btns">
     <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-reset-prompt>恢复默认</button>
     <button type="button" class="ghost-btn studio-wiz-mini-btn" data-wiz-save-prompt>💾 存为我的默认</button>
    </div>
   </div>
   ${promptSaveNotice?`<p class="studio-conception-save-note">${esc(promptSaveNotice)}</p>`:''}
   <div class="studio-v33-pro-specs">
    <div class="studio-wiz-group"><span class="studio-wiz-label">叙事人称铁律</span><div class="studio-wiz-pills">${MoyuStudioBookWizard.POVS.map(p=>`<button type="button" class="studio-tpl-pill" data-wiz-pov="${esc(p.id)}" aria-pressed="${s.pov===p.id}">${esc(p.label)}</button>`).join('')}</div></div>
    <div class="studio-wiz-group"><span class="studio-wiz-label">流派标签（已选 ${s.tropes.length}/4）</span><div class="studio-wiz-pills">${MoyuStudioBookWizard.TROPES.map(t=>`<button type="button" class="studio-tpl-pill" data-wiz-trope="${esc(t)}" aria-pressed="${s.tropes.includes(t)}">${esc(t)}</button>`).join('')}</div></div>
    <div class="studio-wiz-two-col">
     <label class="studio-wiz-field"><span>自定义细分题材</span><input id="wizCustomGenre" maxlength="40" value="${isCustomGenre?esc(s.genre):''}" placeholder="如：民国志怪 / 赛博仙侠"></label>
     <label class="studio-wiz-field"><span>预设主角姓名（留空自动起名）</span><input id="wizProtagonist" maxlength="24" value="${esc(s.protagonistName)}" placeholder="留空自动起名"></label>
    </div>
    <div class="studio-wiz-custom-scale">
     <label><span>预计总章数</span><input id="wizTotalChapters" type="number" min="3" max="5000" step="10" value="${s.totalChapters}"></label>
     <label><span>预计总卷数</span><input id="wizTotalVolumes" type="number" min="1" max="60" step="1" value="${s.totalVolumes}"></label>
     <div class="studio-wiz-wpc-box"><span>单章字数</span><div class="studio-wiz-pills">${MoyuStudioBookWizard.WORDS_PER_CHAPTER_OPTIONS.map(w=>`<button type="button" class="studio-tpl-pill" data-wiz-wpc="${w}" aria-pressed="${s.wordsPerChapter===w}">${w.toLocaleString()} 字</button>`).join('')}</div></div>
    </div>
    <div id="wizScaleGuardPill" class="studio-wiz-scale-guard" role="status" aria-live="polite">${esc(formatWizScaleGuardText(s))}</div>
   </div>
  </section>`;
 }

 function updateModelPill(plannerConfigured){
  const headModelPill=wrap.querySelector('#wizHeadModelPill');
  if(headModelPill){
   headModelPill.classList.toggle('is-unconnected',!plannerConfigured);
   headModelPill.classList.toggle('is-connected',plannerConfigured);
   if(plannerConfigured){
    const name=String(catalogData.planner_model?.name||catalogData.planner_model?.model||aiStatus?.model||'').trim()||'在线模型';
    // 可见名称受按钮宽度限制，悬停和读屏保留完整的模型名称。
    const label=`已连模型：${name}`;
    headModelPill.textContent=`🟢 已连模型：${Array.from(name).slice(0,22).join('')}`;
    headModelPill.title=`${label}。点击查看或切换当前 AI 模型连接`;
    headModelPill.setAttribute('aria-label',label);
   }else{
    headModelPill.removeAttribute('aria-label');
    headModelPill.textContent='⚠️ 未连接模型 · 推荐在线模型';
    headModelPill.title='当前未连接 AI 模型，可能导致生成效果有差异，点击立即去连接在线模型';
   }
  }
 }

 function renderWizard(){
  if(removedScope)return;
  const {stepperItemsHtml,bodyHtml,actionsHtml,plannerConfigured}=authorWizardStepMarkup({
  flow:{isExtend,targetMode,step,reachedStepIdx,skipMode,openingCount,title,busyText,errorText,STEP_KEYS},
  catalog:{catalogData,autoDetectedPlatformNote,selectedPresetId,seedOffset,trendRefreshing,trendRefreshNotice,FALLBACK_SEEDS},
  idea:{directions,selectedDirIdx,directionModelUsed,directionSource,directionTelemetry,directionNotice,directionRefine,dirInputsDirty},
  options:{showAllGenres,showAllSubAndGf,showStylePicker,dirEditDrawerOpen,activeGfCat,gfComboMode,customSubgenreDraft},
  foundation:{foundation,foundationModelUsed,foundationSource,foundationTelemetry,foundationRefine},
  outline:{outlineData,outlineModelUsed,outlineSource,outlineTelemetry,outlineRefine,checkedThreadIndices},
  chapters:{openingChapters,chaptersModelUsed,chaptersSource,chaptersTelemetry,chaptersRefine},
  presenters:{getAnchorConflicts,recommendLocalStyleId,getActiveStylePreset,fmtStageSourceTag,getActiveMatrix,getActiveGfLibrary,getActiveChannel,getActiveGenreMeta,currentSpec,renderProDrawerHtml},
  services:{authorHubActive,MoyuStudioBookWizard,authorSharedModelSummary,authorAIModelConfigured,authorRefineChipHtml}
  });

  ensureWizardShell();
  const sameStep=lastRenderedStep===(skipMode?'skip':step);
  const prevBodyScroll=sameStep&&shellBodyEl?shellBodyEl.scrollTop:0;
  const anchor=sameStep?pendingAnchor:null;pendingAnchor=null;
  const proBtn=wrap.querySelector('[data-wiz-toggle-pro]');if(proBtn)proBtn.setAttribute('aria-expanded',String(proPanelOpen));
  const skipBtn=wrap.querySelector('[data-wiz-skip-toggle]');
  const skipLabel=skipMode?'← 返回四站引导':'⏭ 跳过引导';
  // WebKit 可能因按下瞬间替换了文字节点而取消原生点击。
  if(skipBtn&&skipBtn.textContent!==skipLabel)skipBtn.textContent=skipLabel;
  updateModelPill(plannerConfigured);
  if(shellStepperEl)shellStepperEl.innerHTML=stepperItemsHtml;
  if(shellBodyEl)shellBodyEl.innerHTML=bodyHtml;
  if(shellActionsEl)shellActionsEl.innerHTML=actionsHtml;
  // 整步重算会替换输入区，禁止在旧界面继续修改，保留关闭操作和状态提示。
  wrap.querySelectorAll('.studio-wiz-head button:not([data-wiz-close])').forEach(btn=>btn.disabled=!!busyText);
  if(busyText){
   shellBodyEl.querySelectorAll('input,textarea,select,button').forEach(el=>el.disabled=true);
   shellBodyEl.querySelectorAll('[role="button"]').forEach(el=>el.inert=true);
   shellActionsEl.querySelectorAll('button').forEach(el=>el.disabled=true);
  }
  if(shellBodyEl){
   if(sameStep){
    shellBodyEl.scrollTop=prevBodyScroll;
    if(anchor&&Math.abs(prevBodyScroll-anchor.scrollAtCapture)<=2){
     const matched=Array.from(shellBodyEl.querySelectorAll(`[${anchor.attr}]`)).find(n=>(n.getAttribute(anchor.attr)??'')===anchor.val);
     if(matched){const d=matched.getBoundingClientRect().top-shellBodyEl.getBoundingClientRect().top-anchor.relTop;if(Math.abs(d)>1)shellBodyEl.scrollTop=Math.max(0,prevBodyScroll+d)}
    }
   }else shellBodyEl.scrollTop=0;
  }
  lastRenderedStep=skipMode?'skip':step;

  wrap.querySelectorAll('[data-wiz-close]').forEach(btn=>btn.onclick=dismissWizard);
  wrap.querySelectorAll('[data-wiz-toggle-pro]').forEach(btn=>{btn.onclick=()=>{syncCurrentStepInputs();proPanelOpen=!proPanelOpen;renderWizard()};if(btn.tagName!=='BUTTON')btn.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();btn.click()}}});
  wrap.querySelectorAll('[data-wiz-skip-toggle]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();skipMode=!skipMode;errorText='';renderWizard()});
  wrap.querySelector('[data-wiz-skip-go]')?.addEventListener('click',quickSkipAndCreate);
  wrap.querySelectorAll('[data-wiz-open-settings]').forEach(btn=>btn.onclick=()=>{
   if(busyText)return toast('请等这一步生成完成，再打开模型设置');
   syncCurrentStepInputs();
   const fromHub=authorHubActive;
   pausedBookWizards.set(draftKey,mountWizard);
   closeWizard();
   if(fromHub)authorOpenHubConnections();else authorOpenWorkspaceSettings();
   toast('构思仅保留在本窗口。重新打开立项向导可继续，退出前请先立项或复制留存。');
  });
  wrap.querySelectorAll('[data-wiz-sync-shared-models]').forEach(btn=>btn.onclick=async()=>{
   btn.disabled=true;btn.textContent='正在复用本机模型…';
   const synced=await authorSyncSharedModelsToProject({targetProjectId:requestedProject,overwrite:false,silent:false});
   if(!alive())return;
   if(synced?.synced){
    try{
     const freshCat=await authorFetchConceptionCatalog(true,spec.platform||'fanqie');
     if(alive()&&freshCat){catalogData=freshCat;catalogRev++}
    }catch{}
   }
   if(alive())renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-jump]').forEach(el=>{const go=()=>{syncCurrentStepInputs();errorText='';step=el.dataset.wizJump;renderWizard()};el.onclick=go;el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();go()}}});
  wrap.querySelectorAll('[data-wiz-preset]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();applyPresetSelection(btn.dataset.wizPreset,{forceOverwrite:true});promptSaveNotice='';renderWizard()});
  wrap.querySelectorAll('[data-wiz-ptab]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();promptTab=btn.dataset.wizPtab;renderWizard()});
  wrap.querySelector('#wizSysPrompt')?.addEventListener('input',e=>{promptDraft.system_prompt=e.target.value;promptsDirty=true});
  wrap.querySelector('#wizDirPrompt')?.addEventListener('input',e=>{promptDraft.directions_prompt=e.target.value;promptsDirty=true});
  wrap.querySelector('#wizBiblePrompt')?.addEventListener('input',e=>{promptDraft.bible_prompt=e.target.value;promptsDirty=true});
  wrap.querySelector('#wizAutoApplySuite')?.addEventListener('change',e=>{autoApplyMasterSuite=e.target.checked});
  wrap.querySelectorAll('[data-wiz-craft-chip]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();const chip=(catalogData.craft_chips||[]).find(c=>c.id===btn.dataset.wizCraftChip);if(!chip)return;
   const key=promptTab==='directions'?'directions_prompt':promptTab==='bible'?'bible_prompt':'system_prompt';
   if(promptDraft[key].includes(chip.snippet))return toast('这条技法积木已在提示词中');
   promptDraft[key]=(promptDraft[key].trim()?promptDraft[key].trim()+'\n':'')+chip.snippet;promptsDirty=true;renderWizard();toast(`已加入技法「${chip.label}」`);
  });
  wrap.querySelector('[data-wiz-reset-prompt]')?.addEventListener('click',async event=>{
   syncCurrentStepInputs();
   if(!backendOnline||location.protocol==='file:')return toast('本机服务未连接，提示词尚未恢复');
   if(savingPrompt)return;
   savingPrompt=true;
   const button=event.currentTarget,selected=selectedPresetId,prior=JSON.stringify(promptDraft);
   button.disabled=true;
   try{
    if(!await saveWizardPrompts({reset:true}))return;
    syncCurrentStepInputs();
    if(selected!==selectedPresetId||prior!==JSON.stringify(promptDraft)){
     toast('已恢复默认设置。新输入的内容仍保留在编辑框内，尚未保存。');return;
    }
    const p=getPresetById(selected);
    promptDraft={system_prompt:String(p.system_prompt||''),directions_prompt:String(p.directions_prompt||''),bible_prompt:String(p.bible_prompt||'')};
    promptsDirty=false;hasSavedCustomPrompts=false;errorText='';
    promptSaveNotice='已恢复为当前预设默认提示词。';renderWizard();
   }catch(error){
    if(!alive())return;
    syncCurrentStepInputs();promptSaveNotice='';
    errorText='恢复默认提示词失败，已保留当前输入。'+(error.message||'请稍后重试。');renderWizard();
   }finally{button.disabled=false;savingPrompt=false}
  });
  wrap.querySelector('[data-wiz-save-prompt]')?.addEventListener('click',async event=>{
   syncCurrentStepInputs();if(!backendOnline||location.protocol==='file:')return toast('离线模式无法永久保存');
   if(savingPrompt)return;
   const button=event.currentTarget,prior=JSON.stringify(promptDraft);
   button.disabled=true;savingPrompt=true;
   try{
    if(!await saveWizardPrompts(promptDraft))return;
    syncCurrentStepInputs();hasSavedCustomPrompts=true;promptsDirty=true;errorText='';
    promptSaveNotice=JSON.stringify(promptDraft)===prior
     ?'已保存为我的默认开书提示词（后续新书与滚动章纲均自动生效）！':'已保存先前的提示词，后来输入的内容还需再次保存。';
    renderWizard();
   }catch(err){
    if(!alive())return;
    syncCurrentStepInputs();promptSaveNotice='';errorText=err.message||'保存失败';renderWizard();
   }finally{button.disabled=false;savingPrompt=false}
  });
  wrap.querySelectorAll('[data-wiz-platform]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const pid=btn.dataset.wizPlatform||'';
   applyPlatformSelection(spec.platform===pid?'':pid,{manual:true,refreshPreset:true});
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-channel]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const prevGenreMeta=getActiveGenreMeta(spec);
   const prevLibItems=getActiveGfLibrary(getActiveChannel(spec)).flatMap(c=>c.items||[]);
   const nextChan=btn.dataset.wizChannel==='female'?'female':'male';
   if(nextChan!==getActiveChannel(spec)){
    spec.channel=nextChan;
    const nextGenreMeta=MoyuStudioBookWizard.getGenreCharter(spec.genre,nextChan,getActiveMatrix());
    spec.genre=nextGenreMeta.id;
    spec.tropes=[];
    const curParts=String(spec.goldenFinger||'').split(/\s*\+\s*/).map(x=>x.trim()).filter(Boolean);
    const knownPrev=new Set([...(prevGenreMeta.golden_fingers||[]),...prevLibItems,'无外挂纯智斗']);
    if(!spec.goldenFinger||(curParts.length&&curParts.every(p=>knownPrev.has(p)))){
     spec.goldenFinger='';
    }
    const nextTones=MoyuStudioBookWizard.CHANNEL_TONES[nextChan]||[];
    if(spec.archetype&&!nextTones.includes(spec.archetype))spec.archetype='';
    activeGfCat='genre';
    directions=[];
    dirSpecSnapshot=null;
    seedOffset=0;
   }
   syncPresetToSpecIfAuto();
   renderWizard();
  });
  wrap.querySelector('#wizGoldenFinger')?.addEventListener('input',e=>{
   spec.goldenFinger=e.target.value.trim().slice(0,1200);
   markDirDirty();
   const parts=spec.goldenFinger.split(/\s*\+\s*/).map(x=>x.trim()).filter(Boolean);
   wrap.querySelectorAll('[data-wiz-gf-chip]').forEach(b=>{
    const on=parts.includes(b.dataset.wizGfChip)||b.dataset.wizGfChip===spec.goldenFinger;
    b.classList.toggle('is-active',on);
    b.setAttribute('aria-pressed',String(on));
   });
   const lockChipsEl=wrap.querySelector('#wizConfirmLockBar .studio-v46-lock-chips');
   if(lockChipsEl){
    const gfChip=Array.from(lockChipsEl.children).find(el=>el.textContent.includes('金手指'));
    if(gfChip){
     gfChip.className=`studio-v46-lock-chip ${spec.goldenFinger?'is-locked':'is-open'}`;
     gfChip.textContent=spec.goldenFinger?`🔒 金手指死锁：${spec.goldenFinger.slice(0,48)}${spec.goldenFinger.length>48?'…':''}`:'金手指：未单选（AI 按本题材深化）';
    }
   }
   const diffs=getAnchorConflicts();
   const existingBanner=wrap.querySelector('.studio-v92-conflict-banner');
   if(diffs.length&&directions.length){
    const msg=`⚠️ 上方核心设定已变更（${diffs.join(' · ')}），下方旧方向卡片仍为变更前生成；建议点「按上方新设定重构 3 套」，或直接点下一步时系统也会自动按新金手指覆盖。`;
    if(existingBanner){existingBanner.textContent=msg}
    else{
     const dirWrap=wrap.querySelector('.studio-v33-dir-grid');
     if(dirWrap){const bn=document.createElement('div');bn.className='studio-v92-conflict-banner';bn.textContent=msg;dirWrap.parentNode?.insertBefore(bn,dirWrap)}
    }
   }else if(existingBanner){existingBanner.remove()}
  });
  wrap.querySelector('#wizBookTitle')?.addEventListener('input',()=>{markDirDirty()});
  wrap.querySelector('#wizDirRefine')?.addEventListener('input',()=>{markDirDirty()});
  wrap.querySelector('#wizDirRefine')?.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();runDirections({keyboard:true,regenerateMode:getAnchorConflicts().length?'from_edits':'polish_current',useBaseDirection:true})}});
  wrap.querySelector('#wizFoundRefine')?.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();runFoundation({focusPart:'all',useDirection:directions.length>0,regenerateFromEdits:true})}});
  wrap.querySelector('#wizOutlineRefine')?.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();runOutline({focusPart:'all',fromEdits:true})}});
  wrap.querySelector('#wizChapRefine')?.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();runOpeningChapters(openingCount,{fromEdits:true})}});
  wrap.querySelector('[data-wiz-refresh-trends]')?.addEventListener('click',runRefreshTrends);
  const addCustomSubgenre=()=>{
   syncCurrentStepInputs();
   const v=String(customSubgenreDraft||'').trim().slice(0,24);
   if(!v)return;
   if(!spec.tropes.includes(v)){
    spec.tropes=spec.tropes.length<4?[...spec.tropes,v]:[...spec.tropes.slice(1),v];
    if(directions.length)dirInputsDirty=true;
   }
   customSubgenreDraft='';
   renderWizard();
  };
  wrap.querySelector('[data-wiz-add-subgenre]')?.addEventListener('click',addCustomSubgenre);
  wrap.querySelector('#wizCustomSubgenre')?.addEventListener('keydown',e=>{
   if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();addCustomSubgenre()}
  });
  wrap.querySelectorAll('[data-wiz-gf-cat]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   activeGfCat=btn.dataset.wizGfCat||'genre';
   renderWizard();
  });
  wrap.querySelector('[data-wiz-gf-combo]')?.addEventListener('click',()=>{
   syncCurrentStepInputs();
   gfComboMode=!gfComboMode;
   renderWizard();
  });
  wrap.querySelector('#wizHint')?.addEventListener('input',e=>{
   spec.hint=e.target.value;
   markDirDirty();
   if(platformManuallyPicked)return;
   const detected=MoyuStudioBookWizard.detectPlatformFromText(spec.hint);
   if(detected&&detected!==spec.platform){
    applyPlatformSelection(detected,{manual:false,refreshPreset:true});
    wrap.querySelectorAll('[data-wiz-platform]').forEach(b=>{
     const on=b.dataset.wizPlatform===spec.platform;
     b.classList.toggle('is-active',on);
     b.setAttribute('aria-pressed',String(on));
    });
    const noteEl=wrap.querySelector('#wizPlatformAutoNote');
    if(noteEl){noteEl.textContent=autoDetectedPlatformNote;noteEl.classList.add('is-detected')}
    const badgeEl=wrap.querySelector('#wizPresetBadge');
    if(badgeEl){
     const curS=currentSpec();
     badgeEl.textContent=`${curS.wordsPerChapter}字/章 · ${curS.povLabel} ▾`;
    }
    const titleInput=wrap.querySelector('#wizBookTitle');
    if(titleInput&&MoyuStudioBookWizard.isFastDopaminePlatform(spec.platform)){
     titleInput.placeholder='留空，AI按番茄公式起10-16字爆款名';
    }
   }
  });
  wrap.querySelectorAll('[data-wiz-genre]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const prevMeta=getActiveGenreMeta(spec);
   const nextG=btn.dataset.wizGenre||'';
   if(nextG&&nextG!==spec.genre){
    spec.genre=nextG;
    spec.tropes=spec.tropes.filter(t=>!(prevMeta.sub_genres||[]).includes(t));
    if((prevMeta.golden_fingers||[]).includes(spec.goldenFinger))spec.goldenFinger='';
    activeGfCat='genre';
    trendRefreshNotice='';
    directions=[];
    dirSpecSnapshot=null;
    seedOffset=0;
   }
   syncPresetToSpecIfAuto();
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-subgenre]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const v=btn.dataset.wizSubgenre;
   if(!v)return;
   spec.tropes=spec.tropes.includes(v)?spec.tropes.filter(x=>x!==v):(spec.tropes.length<4?[...spec.tropes,v]:[...spec.tropes.slice(1),v]);
   if(directions.length)dirInputsDirty=true;
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-tone]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const v=btn.dataset.wizTone||'';
   spec.archetype=spec.archetype===v?'':v;
   if(directions.length)dirInputsDirty=true;
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-gf-chip]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const v=btn.dataset.wizGfChip||'';
   if(!v)return;
   if(gfComboMode){
    const parts=String(spec.goldenFinger||'').split(/\s*\+\s*/).map(x=>x.trim()).filter(Boolean);
    if(parts.includes(v)){
     spec.goldenFinger=parts.filter(x=>x!==v).join(' + ');
    }else if(parts.length>=2){
     spec.goldenFinger=[parts[1],v].join(' + ');
    }else{
     spec.goldenFinger=[...parts,v].join(' + ');
    }
   }else{
    spec.goldenFinger=spec.goldenFinger===v?'':v;
   }
   if(directions.length)dirInputsDirty=true;
   renderWizard();
  });
  wrap.querySelectorAll('[data-wiz-pov]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();spec.pov=btn.dataset.wizPov;renderWizard()});
  wrap.querySelectorAll('[data-wiz-wpc]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();wpcManuallyPicked=true;spec.wordsPerChapter=Number(btn.dataset.wizWpc)||3000;renderWizard()});
  const liveUpdateScaleGuard=()=>{
   syncCurrentStepInputs();
   const pill=wrap.querySelector('#wizScaleGuardPill');
   if(pill)pill.textContent=formatWizScaleGuardText(spec);
  };
  wrap.querySelector('#wizTotalChapters')?.addEventListener('input',liveUpdateScaleGuard);
  wrap.querySelector('#wizTotalVolumes')?.addEventListener('input',liveUpdateScaleGuard);
  wrap.querySelectorAll('[data-wiz-trope]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();const v=btn.dataset.wizTrope;spec.tropes=spec.tropes.includes(v)?spec.tropes.filter(x=>x!==v):(spec.tropes.length<4?[...spec.tropes,v]:spec.tropes);syncPresetToSpecIfAuto();renderWizard()});
  wrap.querySelectorAll('[name="wizTarget"]').forEach(r=>r.onchange=()=>{if(r.checked)targetMode=r.value});
  wrap.querySelector('[data-wiz-seed-shuffle]')?.addEventListener('click',()=>{syncCurrentStepInputs();seedOffset+=3;renderWizard()});
  wrap.querySelectorAll('[data-wiz-seed-pick]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   const curChan=getActiveChannel(spec);
   const rawPool=(Array.isArray(catalogData.seed_ideas)&&catalogData.seed_ideas.length)?catalogData.seed_ideas:FALLBACK_SEEDS;
   const chSeeds=rawPool.filter(sd=>(sd?.channel==='female'?'female':'male')===curChan);
   const effPool=chSeeds.length?chSeeds:FALLBACK_SEEDS.filter(sd=>sd.channel===curChan);
   const curMeta=getActiveGenreMeta(spec);
   const ordered=[
    ...effPool.filter(sd=>sd.genre===curMeta.id&&(!spec.platform||sd.platform===spec.platform)),
    ...effPool.filter(sd=>sd.genre===curMeta.id&&spec.platform&&sd.platform!==spec.platform),
    ...effPool.filter(sd=>sd.genre!==curMeta.id&&(!spec.platform||sd.platform===spec.platform)),
    ...effPool.filter(sd=>sd.genre!==curMeta.id&&spec.platform&&sd.platform!==spec.platform)
   ];
   const sd=ordered[(seedOffset+Number(btn.dataset.wizSeedPick||0))%ordered.length];
   if(!sd)return;
   markEdited();
   spec.hint=sd.seed||'';
   if(sd.genre){
    const matchedG=MoyuStudioBookWizard.getGenreCharter(sd.genre,curChan,getActiveMatrix());
    spec.genre=matchedG.id;
   }
   if(Array.isArray(sd.tropes)&&sd.tropes.length)spec.tropes=sd.tropes.slice(0,4);
   if(sd.golden_finger)spec.goldenFinger=sd.golden_finger;
   if(sd.platform&&!(curChan==='male'&&sd.platform==='jinjiang'))applyPlatformSelection(sd.platform,{manual:true,refreshPreset:true});
   else syncPresetToSpecIfAuto();
   renderWizard();
  });
  wrap.querySelector('[data-wiz-gen-directions]')?.addEventListener('click',e=>runDirections({keyboard:e.detail===0,regenerateMode:'fresh'}));
  wrap.querySelectorAll('[data-wiz-regen]').forEach(btn=>btn.onclick=e=>runDirections({keyboard:e.detail===0,extraAngle:'请彻底换三个全新的脑洞切入角与主角人设',regenerateMode:'fresh'}));
  wrap.querySelectorAll('[data-wiz-regen-edited]').forEach(btn=>btn.onclick=e=>runDirections({keyboard:e.detail===0,regenerateMode:'from_edits',useBaseDirection:true}));
  wrap.querySelectorAll('[data-wiz-polish-current]').forEach(btn=>btn.onclick=e=>runDirections({keyboard:e.detail===0,regenerateMode:'polish_current',useBaseDirection:true}));
  wrap.querySelectorAll('[data-wiz-pick]').forEach(card=>{
   const pick=()=>{syncCurrentStepInputs();selectedDirIdx=Number(card.dataset.wizPick);renderWizard()};
   card.onclick=pick;
   card.onkeydown=e=>{
    if((e.key!=='Enter'&&e.key!==' ')||e.isComposing||e.keyCode===229)return;
    e.preventDefault();captureWizAnchor(card);pick();
    shellBodyEl.querySelector('[data-wiz-pick].is-selected')?.focus({preventScroll:true});
   };
  });
  const liveSyncDirCard=e=>{
   syncCurrentStepInputs();
   markDirDirty();
   const selCard=wrap.querySelector(`.studio-v33-dir-card[data-wiz-pick="${selectedDirIdx}"]`);
   const d=directions[selectedDirIdx];
   if(!d)return;
   const tid=e?.target?.id||'';
   if(tid==='wizEditDirHeroName'){
    const nv=String(d.protagonist?.name||'').trim();
    if(nv){spec.protagonistName=nv;const hi=wrap.querySelector('#wizProtagonist');if(hi)hi.value=nv}
   }
   if(tid==='wizEditDirGfName'||tid==='wizEditDirGfMech'){
    const gfn=String(d.golden_finger?.name||'').trim();
    const gfm=String(d.golden_finger?.mechanism||'').trim();
    const merged=(gfn&&gfm&&!gfm.includes(gfn)?`${gfn}：${gfm}`:(gfm||gfn)).slice(0,1200);
    if(merged){
     spec.goldenFinger=merged;
     if(dirSpecSnapshot)dirSpecSnapshot={...dirSpecSnapshot,goldenFinger:merged};
     const gfi=wrap.querySelector('#wizGoldenFinger');if(gfi)gfi.value=merged;
    }
   }
   if(!selCard)return;
   const titleEl=selCard.querySelector('strong');
   if(titleEl)titleEl.textContent=d.suggested_title?`《${d.suggested_title}》`:(d.title||`方案 ${selectedDirIdx+1}`);
   const hookEl=selCard.querySelector('.studio-v33-dir-hook');
   if(hookEl)hookEl.textContent=d.high_concept||d.premise||'';
   const metaSpans=selCard.querySelectorAll('.studio-v33-dir-meta span');
   if(metaSpans[0])metaSpans[0].textContent=`👤 ${d.protagonist?.name||d.protagonist_name||'主角'}`;
   if(metaSpans[1])metaSpans[1].textContent=`⚡ ${(d.golden_finger?.name?`${d.golden_finger.name}：`:'')+String(d.golden_finger?.mechanism||'').slice(0,48)}`;
  };
  ['#wizEditDirSugTitle','#wizEditDirTitle','#wizEditDirHook','#wizEditDirPremise','#wizEditDirHeroName','#wizEditDirHeroId','#wizEditDirGfName','#wizEditDirGfMech'].forEach(sel=>{
   wrap.querySelector(sel)?.addEventListener('input',liveSyncDirCard);
  });
  wrap.querySelector('[data-wiz-direct-foundation]')?.addEventListener('click',()=>runFoundation({focusPart:'all',useDirection:false}));
  wrap.querySelector('[data-wiz-to-foundation]')?.addEventListener('click',()=>runFoundation({focusPart:'all',useDirection:true}));
  wrap.querySelectorAll('[data-wiz-regen-part]').forEach(btn=>btn.onclick=()=>runFoundation({focusPart:btn.dataset.wizRegenPart||'all',useDirection:directions.length>0,regenerateFromEdits:false}));
  wrap.querySelectorAll('[data-wiz-sync-part]').forEach(btn=>btn.onclick=()=>runFoundation({focusPart:btn.dataset.wizSyncPart||'all',useDirection:directions.length>0,regenerateFromEdits:true}));
  wrap.querySelector('[data-wiz-more-genres]')?.addEventListener('click',()=>{syncCurrentStepInputs();showAllGenres=!showAllGenres;renderWizard()});
  wrap.querySelector('[data-wiz-more-tags]')?.addEventListener('click',()=>{syncCurrentStepInputs();showAllSubAndGf=!showAllSubAndGf;renderWizard()});
  wrap.querySelector('[data-wiz-toggle-styles]')?.addEventListener('click',()=>{syncCurrentStepInputs();showStylePicker=!showStylePicker;renderWizard()});
  wrap.querySelectorAll('[data-wiz-style-pick]').forEach(btn=>btn.onclick=()=>{
   syncCurrentStepInputs();
   spec.stylePresetId=String(btn.dataset.wizStylePick||'').trim();
   if(directions.length)dirInputsDirty=true;
   renderWizard();
  });
  wrap.querySelector('[data-wiz-edit-drawer]')?.addEventListener('click',()=>{dirEditDrawerOpen=!dirEditDrawerOpen});
  wrap.querySelector('[data-wiz-add-char]')?.addEventListener('click',()=>{syncCurrentStepInputs();if(!foundation.characters)foundation.characters=[];if(foundation.characters.length>=6)return toast('最多添加 6 位核心人物');foundation.characters.push({role:'关键角色',name:'',identity:'',personality:'',desire:'',flaw:''});renderWizard()});
  wrap.querySelectorAll('[data-wiz-del-char]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();const i=Number(btn.dataset.wizDelChar);if(foundation.characters&&foundation.characters.length>1){foundation.characters.splice(i,1);renderWizard()}});
  wrap.querySelector('[data-wiz-to-outline]')?.addEventListener('click',()=>runOutline({focusPart:'all',fromEdits:false}));
  wrap.querySelectorAll('[data-wiz-outline-part]').forEach(btn=>btn.onclick=()=>runOutline({focusPart:btn.dataset.wizOutlinePart||'all',fromEdits:true}));
  wrap.querySelector('[data-wiz-add-thread]')?.addEventListener('click',()=>{syncCurrentStepInputs();if(!outlineData.plot_threads)outlineData.plot_threads=[];if(outlineData.plot_threads.length>=6)return toast('最多预埋 6 条长线伏笔');const idx=outlineData.plot_threads.length;outlineData.plot_threads.push({title:`长线伏笔 ${idx+1}`,text:''});checkedThreadIndices.add(idx);renderWizard()});
  wrap.querySelectorAll('[data-wiz-del-thread]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();const i=Number(btn.dataset.wizDelThread);if(outlineData?.plot_threads&&outlineData.plot_threads.length>1){outlineData.plot_threads.splice(i,1);const nextChecked=new Set();checkedThreadIndices.forEach(idx=>{if(idx<i)nextChecked.add(idx);else if(idx>i)nextChecked.add(idx-1)});checkedThreadIndices=nextChecked;renderWizard()}});
  wrap.querySelectorAll('[data-wiz-thread-check]').forEach(cb=>cb.onchange=()=>{const i=Number(cb.dataset.wizThreadCheck);if(cb.checked)checkedThreadIndices.add(i);else checkedThreadIndices.delete(i)});
  wrap.querySelectorAll('[data-wiz-count]').forEach(btn=>btn.onclick=()=>{syncCurrentStepInputs();openingCount=Number(btn.dataset.wizCount)||3;renderWizard()});
  wrap.querySelector('[data-wiz-regen-outline]')?.addEventListener('click',()=>runOutline({focusPart:'all',fromEdits:true}));
  wrap.querySelector('[data-wiz-to-chapters]')?.addEventListener('click',()=>runOpeningChapters(openingCount,{fromEdits:false}));
  wrap.querySelector('[data-wiz-regen-chapters]')?.addEventListener('click',()=>runOpeningChapters(openingCount,{fromEdits:true}));
  wrap.querySelectorAll('[data-wiz-regen-ch-after]').forEach(btn=>btn.onclick=()=>{const i=Number(btn.dataset.wizRegenChAfter||0);runOpeningChapters(Math.max(openingCount,openingChapters.length),{fromEdits:true,fromChapterIndex:i+1})});
  wrap.querySelector('[data-wiz-finalize]')?.addEventListener('click',()=>finalizeFourStationBook({autoStartFirstChapter:false}));
  wrap.querySelector('[data-wiz-finalize-and-write]')?.addEventListener('click',()=>finalizeFourStationBook({autoStartFirstChapter:true}));
  wizardRefineCtrl.bind();
 }

 function mountWizard(){
  const sequence=++mountSequence;
  authorBookWizardClose=closeWizard;
  wizardExitChecks.add(hasDraft);
  document.addEventListener('keydown',onWizardKey);
  // 在模型设置页暂离期间书架也可能校正默认作品。旧连接信息不能转给新书。
  const changedBook=!isCurrentWorkspace(catalogScope);
  if(changedBook)catalogData={...catalogData,planner_model:null,shared_models:null};
  invoker=document.activeElement;
  document.body.append(wrap);renderWizard();
  wrap.querySelector('.studio-v33-wiz').focus({preventScroll:true});
  loadWizardCatalog(sequence,changedBook);
 }
 function loadWizardCatalog(sequence,changedBook=false){
  catalogScope=currentWorkspace();
  const platform=spec.platform||'fanqie',request=++platformRequest;
  pendingPromptCatalog=authorFetchConceptionCatalog(true,platform);
  Promise.all([
  typeof loadAIStatus==='function'?loadAIStatus().catch(()=>null):Promise.resolve(null),
  pendingPromptCatalog
 ]).then(([,cat])=>{
  if(!alive()||sequence!==mountSequence||request!==platformRequest)return;
  if(cat){
   catalogData=cat;catalogRev++;const p=getPresetById(selectedPresetId);
   const savedP=cat.saved_prompts||{};
   if(!savingPrompt&&!promptsDirty)promptRevision=cat.prompt_revision;
   hasSavedCustomPrompts=Boolean(savedP.system_prompt||savedP.directions_prompt||savedP.bible_prompt);
   if(!savingPrompt&&!promptsDirty&&p)promptDraft={
    system_prompt:String(savedP.system_prompt||p.system_prompt||''),
    directions_prompt:String(savedP.directions_prompt||p.directions_prompt||''),
    bible_prompt:String(savedP.bible_prompt||p.bible_prompt||'')
   };
  }
  if(changedBook)updateModelPill(authorConceptionModelReady(catalogData));
  refreshAfterCatalog(sequence,request,platform,!changedBook);
 }).catch(()=>{});
 }
 mountWizard();
}

registerWorkspaceAction("openWizard", authorOpenBookWizard);
