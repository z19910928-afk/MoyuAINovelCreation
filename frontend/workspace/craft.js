'use strict';

// 写作工具箱及回收站。

const MoyuStudioSensitiveCheck=(()=>{
 const KEY_PREFIX='moyu.studio.watchwords.';
 const BUILTIN_GROUPS=[
  {category:'易锁章暴恐/自残词',level:'high',words:['自杀指南','制造炸药','制作炸弹','恐怖袭击','肢解分尸','凌迟处死','血腥屠杀','活体解剖']},
  {category:'易审核擦边/低俗词',level:'high',words:['春药迷药','强奸','轮奸','嫖娼','色情网站','裸体交欢','一夜情交易']},
  {category:'违禁药物/赌博引流',level:'medium',words:['冰毒','海洛因','摇头丸','地下赌场','赌博网站','私彩平台','加微信号','扫码进群']},
  {category:'常见敏感历史/政治高危词',level:'medium',words:['颠覆政权','非法集会','邪教组织','武装政变']}
 ];
 function loadCustomWords(pid=typeof requestedProject==='string'?requestedProject:'default',checked=false){
  try{
   const raw=localStorage.getItem(KEY_PREFIX+pid);
   const words=raw===null?[]:JSON.parse(raw);
   if(!Array.isArray(words)||words.some(w=>typeof w!=='string'))throw new Error();
   return words.map(w=>w.trim()).filter(Boolean);
  }catch{
   if(checked)throw new Error('暂时读不到本书自定义词，已保留原记录。请稍后重新读取。');
   return [];
  }
 }
 function saveCustomWords(words,pid=typeof requestedProject==='string'?requestedProject:'default',expected){
  const clean=[...new Set((Array.isArray(words)?words:[]).map(s=>String(s||'').trim()).filter(Boolean))];
  if(clean.length>200)throw new Error('最多保存 200 个不同的自定义词。请减少后重试。');
  const latest=loadCustomWords(pid,true);
  const key=KEY_PREFIX+pid,value=JSON.stringify(clean),stored=JSON.stringify(latest);
  if(expected!==undefined&&stored!==JSON.stringify(expected)&&stored!==value)
   throw new Error('其他窗口已修改自定义词。请复制保留当前输入，再重新读取核对。');
  try{
   localStorage.setItem(key,value);
   if(localStorage.getItem(key)!==value)throw new Error();
  }catch{throw new Error('未能确认保存自定义词。请检查本机存储后重试。')}
  return clean;
 }
 function scanText(text,customWords=[]){
  const source=String(text||'');
  const groups=[...BUILTIN_GROUPS];
  const customs=(Array.isArray(customWords)?customWords:[]).map(s=>String(s||'').trim()).filter(Boolean);
  if(customs.length)groups.push({category:'作者自定义关注词',level:'custom',words:customs});
  const hits=[];
  for(const g of groups){
   for(const word of g.words){
    if(!word)continue;
    let idx=source.indexOf(word);
    while(idx>=0){
     const left=Math.max(0,idx-14),right=Math.min(source.length,idx+word.length+18);
     hits.push({
      word,category:g.category,level:g.level,index:idx,length:word.length,
      snippet:(left>0?'…':'')+source.slice(left,right).replace(/\n/g,' ')+(right<source.length?'…':'')
     });
     idx=source.indexOf(word,idx+word.length);
     if(hits.length>=200)return hits;
    }
   }
  }
  hits.sort((a,b)=>a.index-b.index);
  return hits;
 }
 return {BUILTIN_GROUPS,loadCustomWords,saveCustomWords,scanText};
})();

globalThis.MoyuStudioSensitiveCheck=MoyuStudioSensitiveCheck;

const MoyuStudioNameGen=(()=>{
 const BANKS={
  modern_male:{label:'现代/悬疑男主',recordType:'人物',surnames:['沈','林','陆','周','陈','顾','江','秦','许','程','谢','裴','季','宋'],parts:['深','砚','知','舟','远','清','晏','淮','烬','珩','野','川','序','安','辰','辞']},
  modern_female:{label:'现代/悬疑女主',recordType:'人物',surnames:['苏','温','林','许','姜','白','阮','宁','叶','乔','黎','纪','池','颜'],parts:['晚','清','汐','鸢','棠','宁','岚','瓷','微','音','雾','瑶','知','遥','舒','初']},
  ancient:{label:'古风/权谋人物',recordType:'人物',surnames:['萧','谢','裴','崔','慕容','上官','沈','燕','傅','殷','楚','顾','司马','南宫'],parts:['景','渊','昭','蘅','辞','玄','清','珏','晏','澜','沧','曜','霜','羽','宸','微']},
  sect_skill:{label:'仙侠宗门/功法',recordType:'设定',surnames:['太虚','青冥','玄微','沧溟','九霄','紫微','听雪','问剑','赤霄','归墟','长生','灵枢'],parts:['剑宗','丹阁','剑诀','心法','宝鉴','真经','书院','秘境','阵图','剑意','神通','古殿']},
  place:{label:'州郡/场景地名',recordType:'地点',surnames:['青石','雾渡','长乐','白鹿','临渊','望江','寒鸦','落梅','南岸','北城','旧港','云栖'],parts:['码头','长街','书院','茶楼','驿站','旧巷','钟楼','渡口','古镇','高塔','府邸','雪谷']},
  scifi:{label:'科幻/西幻代号',recordType:'人物',surnames:['艾尔','维克','赛拉','卡洛','莱恩','希尔','奥利','伊芙','诺亚','零号','星轨','深蓝'],parts:['·克莱因','·温特','·斯特林','·莫里斯','·凡尔纳','·星港','·观测者','·方舟','·哨兵','·灯塔']}
 };
 function generate(category='modern_male',count=12,seed=Date.now()){
  const bank=BANKS[category]||BANKS.modern_male;
  let s=(Number(seed)||1)>>>0;
  const rand=()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296};
  const out=new Set();
  let guard=0;
  while(out.size<count&&guard<count*20){
   guard+=1;
   const a=bank.surnames[Math.floor(rand()*bank.surnames.length)];
   const b=bank.parts[Math.floor(rand()*bank.parts.length)];
   if(['modern_male','modern_female','ancient'].includes(category)){
    const twoChar=rand()>0.32;
    const c=twoChar?bank.parts[Math.floor(rand()*bank.parts.length)]:'';
    if(c===b)continue;
    out.add(a+b+c);
   }else{
    out.add(a+b);
   }
  }
  return [...out];
 }
 return {BANKS,generate};
})();

globalThis.MoyuStudioNameGen=MoyuStudioNameGen;

const MoyuStudioTTS=(()=>{
 let speaking=false,paused=false,paragraphs=[],index=0,rate=1.0,onState=null;
 function supported(){return typeof window!=='undefined'&&'speechSynthesis' in window&&typeof SpeechSynthesisUtterance==='function'}
 function notify(){if(typeof onState==='function')onState({speaking,paused,index,total:paragraphs.length,rate})}
 function speakNext(){
  if(!supported()||!speaking||index>=paragraphs.length){speaking=false;paused=false;notify();return}
  const utter=new SpeechSynthesisUtterance(paragraphs[index]);
  utter.lang='zh-CN';utter.rate=rate;
  utter.onend=()=>{if(!speaking)return;index+=1;notify();speakNext()};
  utter.onerror=()=>{speaking=false;paused=false;notify()};
  notify();
  window.speechSynthesis.speak(utter);
 }
 function start(text,opts={}){
  if(!supported())return false;
  stop();
  paragraphs=MoyuStudioPublisher.cleanProseParagraphs(text);
  if(!paragraphs.length)return false;
  rate=Math.max(0.6,Math.min(2.0,Number(opts.rate)||1.0));
  onState=opts.onState||null;index=0;speaking=true;paused=false;
  speakNext();
  return true;
 }
 function togglePause(){
  if(!supported()||!speaking)return;
  if(paused){window.speechSynthesis.resume();paused=false}
  else{window.speechSynthesis.pause();paused=true}
  notify();
 }
 function stop(){
  speaking=false;paused=false;
  if(supported()){try{window.speechSynthesis.cancel()}catch{}}
  notify();
 }
 return {supported,start,togglePause,stop,state:()=>({speaking,paused,index,total:paragraphs.length,rate})};
})();

globalThis.MoyuStudioTTS=MoyuStudioTTS;

const MoyuStudioRecycleCache=(()=>{
 const KEY_PREFIX='moyu.studio.recycle.';
 function read(pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{
   const parsed=JSON.parse(localStorage.getItem(KEY_PREFIX+pid)||'{}');
   return {
    chapters:Array.isArray(parsed.chapters)?parsed.chapters:[],
    records:Array.isArray(parsed.records)?parsed.records:[]
   };
  }catch{return {chapters:[],records:[]}}
 }
 function write(data,pid=typeof requestedProject==='string'?requestedProject:'default'){
  try{localStorage.setItem(KEY_PREFIX+pid,JSON.stringify(data))}catch{}
 }
 function rememberChapter(ch){
  if(!ch?.id)return;
  const cur=read();
  cur.chapters=[{id:ch.id,branch:typeof currentWorkspace==='function'?currentWorkspace().branch:'main',title:ch.title||'未命名章节',characters:MoyuStudioTypesetter.countNetChars(ch.body||''),deleted_at:new Date().toISOString(),reason:'作者移入回收站'},...cur.chapters.filter(x=>x.id!==ch.id)].slice(0,40);
  write(cur);
 }
 function forgetChapter(id){const cur=read();cur.chapters=cur.chapters.filter(x=>x.id!==id);write(cur)}
 function rememberRecord(rec){
  if(!rec?.id)return;
  const cur=read();
  cur.records=[{id:rec.id,type:rec.type||'设定',name:rec.name||'未命名',aliases:rec.aliases||[]},...cur.records.filter(x=>x.id!==rec.id)].slice(0,60);
  write(cur);
 }
 function forgetRecord(id){const cur=read();cur.records=cur.records.filter(x=>x.id!==id);write(cur)}
 return {read,rememberChapter,forgetChapter,rememberRecord,forgetRecord};
})();

globalThis.MoyuStudioRecycleCache=MoyuStudioRecycleCache;

async function authorMoveChapterOrder(chapterId,delta){
 const ids=state.chapters.map(c=>c.id);
 const idx=ids.indexOf(chapterId),target=idx+Number(delta||0);
 if(idx<0||target<0||target>=ids.length)return;
 const reordered=ids.slice();const [moved]=reordered.splice(idx,1);reordered.splice(target,0,moved);
 try{
  if(backendOnline){
   // Merge against the snapshot taken before reordering. A delayed chapters
   // response must never replace the text typed while the request was in flight.
   await durableOperation('/api/studio/chapters/reorder','POST',{chapter_ids:reordered});
   render();toast('章节顺序已调整');return;
  }
  reorderDraftChapters(reordered);
  render();toast('章节顺序已更新');
 }catch(error){toast(`调整章节顺序失败：${error.message}`)}
}

async function authorDeleteChapterToRecycle(chapterId){
 const target=chapter(chapterId);
 if(!target)return;
 if(state.chapters.length<=1)return toast('至少保留一章；如需清空可直接清空正文内容');
 if(!confirm(`确认将《${target.title}》移入回收站吗？\n\n可在目录底部的「🗑 回收站」恢复。`))return;
 const scope=currentWorkspace(),before=mutationSeq;
 try{
  const idx=state.chapters.findIndex(c=>c.id===chapterId);
  const fallback=state.chapters[idx+1]||state.chapters[idx-1];
  if(backendOnline){
   const valid=()=>before===mutationSeq&&!!chapter(chapterId)&&state.chapters.length>1;
   await durableOperation(`/api/chapters/${encodeURIComponent(chapterId)}`,'DELETE',{reason:'作者移入回收站'},valid);
   if(!isCurrentWorkspace(scope))return;
   // receiveState 已合并服务回应。若作者在等待时又改了这章，不能再从本地列表过滤。
   if(mergePending){showMergeConflict();return}
   if(chapter(chapterId))return toast('章节仍在书稿中，请先核对书库版本');
   MoyuStudioRecycleCache.rememberChapter(target);
  }else recycleOffline('chapters',target);
  if(activeChapter===chapterId&&fallback)selectWorkspaceChapter(fallback.id);
  render();toast(`《${target.title}》已移入回收站，可随时恢复`);
 }catch(error){if(isCurrentWorkspace(scope))toast(`移入回收站失败：${error.message}`)}
}

async function authorDeleteRecordToRecycle(recordId){
 const target=state.records.find(r=>r.id===recordId);
 if(!target)return;
 if(!confirm(`确认将设定卡「${target.name}」移入回收站吗？\n\n可在「🗑 回收站」恢复。`))return;
 const scope=currentWorkspace(),before=mutationSeq;
 try{
  if(backendOnline){
   const valid=()=>before===mutationSeq&&state.records.some(r=>r.id===recordId);
   await durableOperation(`/api/records/${encodeURIComponent(recordId)}`,'DELETE',{reason:'作者移入回收站'},valid);
   if(!isCurrentWorkspace(scope))return;
   if(mergePending){showMergeConflict();return}
   if(state.records.some(r=>r.id===recordId))return toast('设定卡仍在书稿中，请先核对书库版本');
   MoyuStudioRecycleCache.rememberRecord(target);
  }else recycleOffline('records',target);
  render();toast(`设定卡「${target.name}」已移入回收站`);
 }catch(error){if(isCurrentWorkspace(scope))toast(`移入回收站失败：${error.message}`)}
}

async function authorOpenRecycleBinModal(){
 document.querySelector('#studioRecycleModal [data-close]')?.click();
 const scope=currentWorkspace();
 let loadSequence=0;
 const current=()=>wrap.isConnected&&isCurrentWorkspace(scope);
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-recycle-modal" id="studioRecycleModal">
  <div class="studio-wiz-head"><div><h3>🗑 作品回收站与恢复</h3><p class="modal-help">离线移除的稿件只保存在本机当前浏览器，请在清理本机数据前恢复并备份。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭回收站">×</button></div>
  <div id="studioRecycleBody"><div class="empty">正在读取回收站…</div></div>
 </div>`;
 document.body.append(wrap);
 const onModalEsc=e=>{if(e.key==='Escape')closeModal()};
 const closeModal=()=>{document.removeEventListener('keydown',onModalEsc);wrap.remove()};
 document.addEventListener('keydown',onModalEsc);
 wrap.addEventListener('click',e=>{if(e.target===wrap)closeModal()});
 wrap.querySelector('[data-close]').onclick=closeModal;
 async function loadBin(){
  if(!current())return;
  const token=++loadSequence;
  const body=wrap.querySelector('#studioRecycleBody');
  let serverData=null;
  if(backendOnline){
   try{serverData=await authorJSON('/api/studio/recycle-bin')}catch{ /* 仍可恢复离线副本。 */ }
  }
  if(!current()||token!==loadSequence)return;
  const offline=offlineRecycleEntries(),local=MoyuStudioRecycleCache.read();
  const chapters=serverData?.deleted_chapters??local.chapters.filter(item=>(item?.branch||'main')===scope.branch);
  const records=serverData?.archived_records??local.records;
  // 一个编号可以有两份不同的稿件。每个按钮绑定自己的来源，不用编号反查另一份。
  function entries(kind,remote){
   const active=new Set(state[kind].map(item=>item.id));
   const saved=new Map(remote.filter(item=>safeId(item?.id)&&!active.has(item.id)).map(item=>[item.id,item]));
   const rows=[];
   // 整书同步离线移除时，书库会把最后确认过的旧章也放进回收站。
   const synced=id=>kind==='chapters'&&offline[kind].has(id)&&saved.get(id)?.reason==='omitted by full state sync';
   for(const [id,entry] of offline[kind]){
    const asCopy=active.has(id)||(saved.has(id)&&!synced(id));
    rows.push({kind,entry,item:entry.item,action:asCopy?'copy':'restore'});
   }
   for(const [id,item] of saved){
    rows.push({kind,item,action:synced(id)?'restore-saved':'restore'});
   }
   return rows;
  }
  const notice=serverData?'':'<p role="status">暂时无法读取书库，当前仅显示本机记录。连接恢复后请重新打开回收站。</p>';
  const buttons=[];
  function rowHtml(row){
   const {kind,item,entry,action}=row,isChapter=kind==='chapters';
   const name=isChapter?item.title||'未命名章节':item.name||'未命名';
   const source=entry?'本机离线副本':'书库记录';
   const details=isChapter?(entry?MoyuStudioTypesetter.countNetChars(item.body||''):Number(item.characters||0)).toLocaleString()+' 字':item.type||'设定';
   const when=entry?.deleted_at||item.deleted_at;
   const label=action==='copy'?(isChapter?'另存为新章':'另存为新卡'):(isChapter?'↩ 恢复章节':'↩ 恢复设定卡');
   const attr='data-'+action+'-'+(isChapter?'chapter':'record');
   const index=buttons.length;buttons.push(row);
   return `<article class="studio-recycle-item"><div><strong>${esc(name)}</strong><small>${source} · ${esc(details)}${when?' · '+esc(String(when).slice(0,16).replace('T',' ')):''}</small></div>
    <button type="button" class="primary-btn" data-bin-row="${index}" ${attr}="${safeId(item.id)}">${label}</button></article>`;
  }
  const chList=entries('chapters',chapters),recList=entries('records',records);
  body.innerHTML=`${notice}<div class="studio-recycle-grid">
   <section class="studio-recycle-sec"><h4>已删除章节（${chList.length}）</h4>${chList.length?chList.map(rowHtml).join(''):'<p class="workbench-empty">暂无已删除章节</p>'}</section>
   <section class="studio-recycle-sec"><h4>已归档设定卡（${recList.length}）</h4>${recList.length?recList.map(rowHtml).join(''):'<p class="workbench-empty">暂无已归档设定卡</p>'}</section>
  </div>`;
  body.querySelectorAll('[data-bin-row]').forEach(btn=>btn.onclick=async()=>{
   if(!current()||token!==loadSequence||btn.disabled)return;
   const {kind,item,entry,action}=buttons[Number(btn.dataset.binRow)];
   const isChapter=kind==='chapters',asCopy=action==='copy';
   let id=item.id;
   btn.disabled=true;
   try{
    if(entry)id=restoreOfflineItem(entry,{asCopy});
    else{
     if(!backendOnline)throw new Error('这条记录保存在书库，请在连接恢复后重试');
     await durableOperation(`/api/${kind}/${encodeURIComponent(id)}/restore`,'POST',{},current);
    }
    if(!isCurrentWorkspace(scope))return;
    if(mergePending){showMergeConflict();return}
    if(!state[kind].some(row=>row.id===id))throw new Error('暂未读到恢复后的内容，请刷新核对');
    if(isChapter)MoyuStudioRecycleCache.forgetChapter(id);
    else MoyuStudioRecycleCache.forgetRecord(id);
    render();
    const message=asCopy?(isChapter?'已将离线副本另存为新章':'已将离线副本另存为新卡'):(isChapter?'章节':'设定卡')+'已从回收站恢复';
    if(current()){await loadBin();if(current())toast(message)}
   }catch(error){if(btn.isConnected&&current()){btn.disabled=false;toast(`恢复失败：${error.message}`)}}
  });
 }
 loadBin();
}

registerWorkspaceExitCheck('writing-tools',()=>{
 if(document.querySelector('#studioToolkitModal[data-words-dirty]'))return true;
 for(const field of document.querySelectorAll('#studioChGoalInput,#studioDailyGoalInput')){
  if(field.value!==field.defaultValue)return true;
 }
 return false;
});

function authorOpenToolkitModal(defaultTab='sensitive'){
 const scope=currentWorkspace();
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 let activeTab=defaultTab,nameCat='modern_male',nameSeed=Date.now();
 wrap.innerHTML=`<div class="modal studio-toolkit-modal" id="studioToolkitModal">
  <div class="studio-wiz-head"><div><h3>🛠 码字百宝箱（纯本机 0 费用）</h3><p class="modal-help">网文发书敏感词预检、朗读听书抓错别字、六大题材灵感起名器，全部本机即时可用。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭百宝箱">×</button></div>
  <div class="studio-filter-bar" role="tablist">
   <button type="button" class="studio-filter-chip" data-tk-tab="sensitive" aria-pressed="true">🛡 敏感词预检</button>
   <button type="button" class="studio-filter-chip" data-tk-tab="tts" aria-pressed="false">🎧 朗读听书校对</button>
   <button type="button" class="studio-filter-chip" data-tk-tab="names" aria-pressed="false">✨ 灵感起名器</button>
  </div>
  <div id="studioToolkitHost"></div>
 </div>`;
 document.body.append(wrap);
 const panel=wrap.querySelector('#studioToolkitModal');
 let wordsBefore=null,wordsDraft='';
 function current(){
  if(!wrap.isConnected)return false;
  if(isCurrentWorkspace(scope))return true;
  toast('作品或分支已切换，请重新打开百宝箱。');
  return false;
 }
 const canDiscard=()=>!panel.hasAttribute('data-words-dirty')||confirm('自定义词尚未保存，确定放弃本次改动吗？');
 const onKeyDown=e=>{if(e.key==='Escape'&&!e.isComposing)close()};
 const close=()=>{
  if(!canDiscard())return false;
  MoyuStudioTTS.stop();document.removeEventListener('keydown',onKeyDown);wrap.remove();
  return true;
 };
 document.addEventListener('keydown',onKeyDown);
 wrap.addEventListener('click',e=>{if(e.target===wrap)close()});
 wrap.querySelector('[data-close]').onclick=close;
 function renderTab(){
  if(!current())return;
  wrap.querySelectorAll('[data-tk-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tkTab===activeTab)));
  const host=wrap.querySelector('#studioToolkitHost');
  const c=chapter();
  if(activeTab==='sensitive'){
   if(wordsBefore===null){
    try{
     wordsBefore=MoyuStudioSensitiveCheck.loadCustomWords(scope.owner,true);
     wordsDraft=wordsBefore.join('，');
    }catch(error){
     host.innerHTML=`<p class="form-error" role="alert">${esc(error.message)}</p>
      <button type="button" class="ghost-btn" data-tk-reload>重新读取自定义词</button>`;
     host.querySelector('[data-tk-reload]').onclick=renderTab;
     return;
    }
   }
   const custom=wordsBefore,scanned=c?.body;
   const hits=MoyuStudioSensitiveCheck.scanText(c?.body||'',custom);
   host.innerHTML=`<div class="studio-tk-pane">
    <div class="studio-tk-row"><strong>当前章《${esc(c?.title||'未选章节')}》检测结果：${hits.length?`<span class="studio-tk-warn">发现 ${hits.length} 处需关注词</span>`:'<span class="studio-tk-ok">未命中常见高危敏感词 ✓</span>'}</strong></div>
    <label class="studio-tk-field">自定义关注词/禁词（逗号或换行分隔，本书在本机最多 200 个）<textarea id="tkCustomWords" rows="2" placeholder="例如：特定禁词、前稿旧名、不想出现的口癖">${escTextarea(wordsDraft)}</textarea></label>
    <div class="studio-tk-actions"><button type="button" class="primary-btn" data-tk-save-words>保存自定义词并重扫</button>
     <button type="button" class="ghost-btn" data-tk-reload>重新读取</button></div>
    <p class="form-error" role="alert" data-tk-error></p>
    <div class="studio-tk-list">${hits.length?hits.map(h=>`<article class="studio-tk-hit"><div><span class="studio-tk-tag">${esc(h.category)}</span><strong>${esc(h.word)}</strong><p>${esc(h.snippet)}</p></div><button type="button" class="ghost-btn" data-tk-jump="${h.index}" data-tk-len="${h.length}">定位原文</button></article>`).join(''):'<p class="workbench-empty">当前章节很干净，没有命中易锁章敏感词或自定义禁词。</p>'}</div>
   </div>`;
   const field=host.querySelector('#tkCustomWords'),errorText=host.querySelector('[data-tk-error]');
   const remember=()=>{
    if(!field.isConnected)return;
    wordsDraft=field.value;
    panel.toggleAttribute('data-words-dirty',wordsDraft!==wordsBefore.join('，'));
   };
   field.oninput=remember;
   host.querySelector('[data-tk-reload]').onclick=()=>{
    if(!field.isConnected||!current()||!canDiscard())return;
    try{wordsBefore=MoyuStudioSensitiveCheck.loadCustomWords(scope.owner,true)}
    catch(error){errorText.textContent=error.message;return}
    wordsDraft=wordsBefore.join('，');panel.removeAttribute('data-words-dirty');renderTab();
   };
   host.querySelector('[data-tk-save-words]').onclick=async event=>{
    const button=event.currentTarget;
    if(button.disabled||!field.isConnected||!current())return;
    remember();button.disabled=true;
    const words=wordsDraft.split(/[\n,，、;；]+/);
    try{
     await authorSaveWritingTool('words',field,()=>{
      wordsBefore=MoyuStudioSensitiveCheck.saveCustomWords(words,scope.owner,wordsBefore);
      wordsDraft=wordsBefore.join('，');panel.removeAttribute('data-words-dirty');
      renderTab();toast('已更新自定义词并重新扫描');
     });
    }catch(error){errorText.textContent=error.message}
    finally{button.disabled=false}
   };
   host.querySelectorAll('[data-tk-jump]').forEach(btn=>btn.onclick=()=>{
    const idx=Number(btn.dataset.tkJump),len=Number(btn.dataset.tkLen);
    if(!btn.isConnected||!current())return;
    if(chapter()?.id!==c?.id||chapter()?.body!==scanned)return toast('章节或正文已变化，请重新扫描。');
    if(!close())return;
    const ta=document.querySelector('#chapterBody');
    if(ta){ta.focus();ta.setSelectionRange(idx,idx+len);captureSelection()}
   });
  }else if(activeTab==='tts'){
   const sup=MoyuStudioTTS.supported();const st=MoyuStudioTTS.state();
   host.innerHTML=`<div class="studio-tk-pane">
    <p class="modal-help">把本章正文读出来听，最容易抓出拗口长句、重复用词和错别字。</p>
    ${sup?`<div class="studio-tk-actions">
     <label>语速 <select id="tkTtsRate">${[0.8,1.0,1.25,1.5].map(r=>`<option value="${r}" ${Math.abs(st.rate-r)<0.05?'selected':''}>${r}x</option>`).join('')}</select></label>
     <button type="button" class="primary-btn" data-tts-start>▶ 从头朗读本章</button>
     <button type="button" class="ghost-btn" data-tts-pause>${st.paused?'▶ 继续':'⏸ 暂停'}</button>
     <button type="button" class="ghost-btn" data-tts-stop>⏹ 停止</button>
    </div><p id="tkTtsStatus" class="studio-tk-status">${st.speaking?`正在朗读第 ${st.index+1} / ${st.total} 段…`:'准备就绪'}</p>`:'<p class="workbench-empty">当前浏览器内核未提供系统语音朗读接口，建议在桌面端或系统浏览器中使用。</p>'}
   </div>`;
   host.querySelector('[data-tts-start]')?.addEventListener('click',()=>{
    const rate=Number(host.querySelector('#tkTtsRate')?.value||1);
    const ok=MoyuStudioTTS.start(c?.body||'',{rate,onState:s=>{
     const el=wrap.querySelector('#tkTtsStatus');
     if(el)el.textContent=s.speaking?(s.paused?`已暂停（第 ${s.index+1}/${s.total} 段）`:`正在朗读第 ${s.index+1} / ${s.total} 段…`):'朗读已结束';
    }});
    if(!ok)toast('本章暂无可朗读的正文');
   });
   host.querySelector('[data-tts-pause]')?.addEventListener('click',()=>MoyuStudioTTS.togglePause());
   host.querySelector('[data-tts-stop]')?.addEventListener('click',()=>MoyuStudioTTS.stop());
  }else{
   const cats=Object.entries(MoyuStudioNameGen.BANKS);
   const list=MoyuStudioNameGen.generate(nameCat,12,nameSeed);
   const bank=MoyuStudioNameGen.BANKS[nameCat]||MoyuStudioNameGen.BANKS.modern_male;
   host.innerHTML=`<div class="studio-tk-pane">
    <div class="studio-filter-bar">${cats.map(([k,b])=>`<button type="button" class="studio-filter-chip" data-name-cat="${k}" aria-pressed="${nameCat===k}">${esc(b.label)}</button>`).join('')}</div>
    <div class="studio-tk-actions"><button type="button" class="primary-btn" data-name-reroll>🎲 换一批（12 个）</button><button type="button" class="ghost-btn" data-name-ask-ai>✦ 让灵感助手结合本书设定起名</button></div>
    <div class="studio-name-grid">${list.map(n=>`<div class="studio-name-chip"><strong>${esc(n)}</strong><div><button type="button" class="ghost-btn" data-name-copy="${esc(n)}">复制</button><button type="button" class="ghost-btn" data-name-save="${esc(n)}">＋入设定库</button></div></div>`).join('')}</div>
   </div>`;
   host.querySelectorAll('[data-name-cat]').forEach(btn=>btn.onclick=()=>{nameCat=btn.dataset.nameCat;nameSeed=Date.now()+Math.floor(Math.random()*9999);renderTab()});
   host.querySelector('[data-name-reroll]').onclick=()=>{nameSeed=Date.now()+Math.floor(Math.random()*99999);renderTab()};
   host.querySelector('[data-name-ask-ai]').onclick=()=>{
    const prompt=`请结合《${state.project.title||'本书'}》（题材：${state.project.genre||'未指定'}）的世界观与现有设定，为「${bank.label}」构思 10 个有记忆点、不落俗套的名字，并各自附一句角色气质说明。`;
    if(!current()||!close())return;
    if(globalThis.MoyuAgentChat?.fillDraft?.(prompt,{replace:false}))toast('已把起名需求填入右侧灵感助手');
   };
   host.querySelectorAll('[data-name-copy]').forEach(btn=>btn.onclick=async()=>{
    await authorCopyText(btn.dataset.nameCopy);toast(`已复制「${btn.dataset.nameCopy}」`);
   });
   host.querySelectorAll('[data-name-save]').forEach(btn=>btn.onclick=async()=>{
    if(!wrap.isConnected||!isCurrentWorkspace(scope)||btn.disabled)return;
    const name=btn.dataset.nameSave;btn.disabled=true;
    try{
     if(backendOnline){
      await durableOperation('/api/records','POST',{type:bank.recordType,name,description:`【来源】灵感起名器（${bank.label}）`,aliases:[]});
      if(!isCurrentWorkspace(scope))return;
     }else{
      appendDraftRecords([{id:crypto.randomUUID(),type:bank.recordType,name,description:`【来源】灵感起名器（${bank.label}）`,aliases:[]}]);
     }
     toast(`已将「${name}」存为${bank.recordType}设定卡`);
    }catch(error){btn.disabled=false;toast(`入库失败：${error.message}`)}
   });
  }
 }
 wrap.querySelectorAll('[data-tk-tab]').forEach(btn=>btn.onclick=()=>{activeTab=btn.dataset.tkTab;renderTab()});
 renderTab();
}
