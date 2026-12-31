'use strict';

// 人物与设定。

function authorCharacterStateForm(item){
 const x=item||{};const scope=x.knowledge_scope||{};
 authorForm(item?'编辑人物状态':'新增人物状态',`<label>人物<select id="stateEntity">${storyEntityOptions(x.entity_id)}</select></label>
 <label>变化项目<input id="stateAttribute" value="${esc(x.attribute||'')}" placeholder="例如：位置、伤势、持有物"></label>
 <label>当前状态<textarea id="stateValue">${escTextarea(typeof x.value==='string'?x.value:JSON.stringify(x.value||''))}</textarea></label>
 <div class="plan-grid"><label>从第几章开始有效<input id="stateStart" type="number" min="1" value="${chapterNumberFromScope(x.valid_start)||Math.max(1,state.chapters.findIndex(c=>c.id===activeChapter)+1)}"></label>
 <label>到第几章结束（可空）<input id="stateEnd" type="number" min="1" value="${chapterNumberFromScope(x.valid_end)||''}"></label>
 <label>资料性质<select id="stateMode">${[['world_truth','已发生事实'],['character_belief','人物认知'],['narrator','叙述者已知'],['inference','推测'],['author_plan','作者计划']].map(([value,label])=>`<option value="${value}" ${scope.epistemic_mode===value?'selected':''}>${label}</option>`).join('')}</select></label>
 <label>哪些人物知道<select id="stateKnown" multiple size="3">${storyEntityMultiOptions(scope.known_by||[])}</select></label></div>`,async w=>{
  const value=id=>w.querySelector('#'+id).value;const known=[...w.querySelector('#stateKnown').selectedOptions].map(option=>option.value);
  if(!value('stateAttribute').trim()||!value('stateValue').trim())throw new Error('请填写变化项目和当前状态');
  if(value('stateMode')==='character_belief'&&!known.length)throw new Error('人物认知需要选出知情人物');
  const start=Number(value('stateStart')),end=value('stateEnd')?Number(value('stateEnd')):null;
  if(end!==null&&end<start)throw new Error('结束章节不能早于开始章节');
  await durableOperation(item?`/api/character-states/${encodeURIComponent(item.id)}`:'/api/character-states',item?'PATCH':'POST',{
   entity_id:value('stateEntity'),attribute:value('stateAttribute').trim(),value_json:JSON.stringify(value('stateValue')),
   valid_start:String(start),valid_end:end===null?null:String(end),
   knowledge_scope_json:{branches:[state.branch_id||'main'],available_from:String(start),epistemic_mode:value('stateMode'),known_by:known}});
  invalidateStory();await actions.refreshStory(true);toast('人物状态与知情范围已保存');
 });
}

/* ========== Studio 自定义题材设定卡模板引擎 ========== */
const MoyuStudioCardTemplates=(()=>{
 const BUILTIN=[
  {id:'char-general',name:'人物·通用卡',type:'人物',builtin:true,fields:[
   {key:'身份阵营',placeholder:'例如：夜航船舵手 / 城防暗桩'},
   {key:'性格特征',placeholder:'外冷内热、极重承诺'},
   {key:'核心欲望',placeholder:'此刻最想得到或守住什么'},
   {key:'弱点与秘密',placeholder:'一旦暴露就会陷入危机的软肋'},
   {key:'外貌与习惯',placeholder:'标志性穿着、口癖或小动作'}
  ]},
  {id:'char-xuanhuan',name:'玄幻·修士卡',type:'人物',builtin:true,fields:[
   {key:'当前境界',placeholder:'例如：金丹初期 / 化神巅峰'},
   {key:'所属宗门',placeholder:'青云剑宗内门'},
   {key:'主修功法',placeholder:'太虚剑诀（第三重）'},
   {key:'本命法宝',placeholder:'青冥古剑（残缺）'},
   {key:'隐藏机缘',placeholder:'尚未暴露的底牌或血脉'}
  ]},
  {id:'char-mystery',name:'悬疑·嫌疑人',type:'人物',builtin:true,fields:[
   {key:'表面身份',placeholder:'古董修复师 / 受害者合伙人'},
   {key:'作案动机',placeholder:'利益冲突、旧怨或灭口需求'},
   {key:'不在场证明',placeholder:'案发当晚声称在哪里、谁能作证'},
   {key:'关键破绽',placeholder:'证词或物证上的矛盾点'},
   {key:'知情秘密',placeholder:'只有他知道的隐情'}
  ]},
  {id:'char-romance',name:'言情·情感卡',type:'人物',builtin:true,fields:[
   {key:'人设反差',placeholder:'表面克制禁欲，私下极度护短'},
   {key:'心动触发点',placeholder:'什么瞬间会动摇心防'},
   {key:'情感顾虑',placeholder:'原生家庭、身份悬殊或旧伤'},
   {key:'相处雷区',placeholder:'绝不能触碰的底线'},
   {key:'关系节点',placeholder:'初遇→试探→破防→双向奔赴'}
  ]},
  {id:'place-world',name:'地点·场景卡',type:'地点',builtin:true,fields:[
   {key:'地理位置',placeholder:'雾港第七码头北侧'},
   {key:'视觉与氛围',placeholder:'常年浓雾、铁锈味、煤油灯影'},
   {key:'核心规则',placeholder:'入夜宵禁、无通行令不得靠岸'},
   {key:'控制势力',placeholder:'港务司与盐帮共治'},
   {key:'关键出入口',placeholder:'潮落时露出的旧排水暗道'}
  ]},
  {id:'item-clue',name:'物品·法宝/线索',type:'物品',builtin:true,fields:[
   {key:'品阶分类',placeholder:'关键物证 / 地阶法宝 / 密信'},
   {key:'外形细节',placeholder:'铜钥匙齿间卡着未干红泥'},
   {key:'核心能力',placeholder:'开启旧库房或触发隐藏机关'},
   {key:'使用代价',placeholder:'每次动用损耗灵力或留下痕迹'},
   {key:'当前归属',placeholder:'第一章起由主角贴身保管'}
  ]}
 ];
 function storageKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default-project';
  return `moyu.studio.cardTemplates:${pid}`;
 }
 function loadCustom(){
  try{
   const raw=localStorage.getItem(storageKey());
   if(raw===null)return [];
   const list=JSON.parse(raw),ids=new Set(BUILTIN.map(row=>row.id));
   if(!Array.isArray(list))throw new Error();
   for(const row of list){
    if(!row||typeof row.id!=='string'||!row.id||ids.has(row.id)||row.builtin||
       typeof row.name!=='string'||!row.name||!Array.isArray(row.fields)||
       row.fields.some(f=>!f||typeof f.key!=='string'||!f.key))throw new Error();
    ids.add(row.id);
   }
   return list;
  }catch{throw Object.assign(new Error('暂时读不到自定义卡片模板，已保留原记录，请重新读取。'),{readFailed:true})}
 }
 function saveCustom(list,attempt){
  const key=storageKey(),raw=JSON.stringify(list);
  try{localStorage.setItem(key,raw)}
  catch{throw new Error('本机未能保存卡片模板，请检查可用空间后重试。')}
  let confirmed=false;
  try{confirmed=localStorage.getItem(key)===raw}catch{}
  if(!confirmed)throw Object.assign(new Error('本机尚未确认卡片模板的改动，请先重新读取并核对。'),{attempt});
 }
 function listAll(){return [...BUILTIN,...loadCustom()]}
 function addCustom({name,type,fields}){
  const cleanName=String(name||'').trim().slice(0,32);
  const cleanType=String(type||'其他').trim().slice(0,24)||'其他';
  const cleanFields=(Array.isArray(fields)?fields:[])
   .map(f=>typeof f==='string'?{key:f.trim().slice(0,24),placeholder:''}:{key:String(f?.key||'').trim().slice(0,24),placeholder:String(f?.placeholder||'').trim().slice(0,60)})
   .filter(f=>f.key);
  if(!cleanName||!cleanFields.length)return null;
  const custom=loadCustom();
  const entry={id:'custom-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,6),name:cleanName,type:cleanType,builtin:false,fields:cleanFields.slice(0,12)};
  custom.push(entry);saveCustom(custom,entry);return entry;
 }
 function removeCustom(id){
  const list=loadCustom(),target=list.find(item=>item.id===id);
  if(!target)return list;
  const next=list.filter(item=>item!==target);saveCustom(next,target);return next;
 }
 function parseDescription(raw,keepSpacing=false){
  const text=String(raw||'').replace(/\r\n?/g,'\n');
  const lines=text.split('\n');
  const fields=[];const rest=[];
  let inHeader=true;
  for(let i=0;i<lines.length;i+=1){
   const line=lines[i];
   if(inHeader){
    const match=line.match(/^【([^】\n]{1,28})】\s*(.*)$/);
    if(match){fields.push({key:match[1].trim(),value:match[2].trim()});continue}
    if(!line.trim()&&fields.length)continue;
    if(line.trim()==='---'&&fields.length){inHeader=false;continue}
    inHeader=false;
   }
   rest.push(line);
  }
  const freeText=rest.join('\n');
  return {fields,freeText:keepSpacing?freeText:freeText.trim()};
 }
 function serializeDescription(fields,freeText,keepSpacing=false){
  const lines=(fields||[])
   .map(item=>({key:String(item?.key||'').trim(),value:String(item?.value||'').trim()}))
   .filter(item=>item.key&&item.value)
   .map(item=>`【${item.key}】${item.value}`);
  const free=keepSpacing?String(freeText||''):String(freeText||'').trim();
  if(!lines.length)return free;
  if(!free)return lines.join('\n');
  return `${lines.join('\n')}\n---\n${free}`;
 }
 return {BUILTIN,listAll,loadCustom,addCustom,removeCustom,parseDescription,serializeDescription};
})();

globalThis.MoyuStudioCardTemplates=MoyuStudioCardTemplates;

let authorWorldFilterType='全部';

let authorWorldSearchQuery='';

function authorResetWorldFilter(){authorWorldFilterType='全部';authorWorldSearchQuery=''}

registerWorkspaceView("world",function(){
 const allRecords=Array.isArray(state.records)?state.records:[];
 const types=['全部',...new Set(allRecords.map(r=>r.type||'其他'))];
 if(!types.includes(authorWorldFilterType))authorWorldFilterType='全部';
 const q=String(authorWorldSearchQuery||'').trim().toLowerCase();
 const filtered=allRecords.filter(r=>{
  if(authorWorldFilterType!=='全部'&&(r.type||'其他')!==authorWorldFilterType)return false;
  if(!q)return true;
  const hay=[r.name,r.type,r.description,...(Array.isArray(r.aliases)?r.aliases:[])].join(' ').toLowerCase();
  return hay.includes(q);
 });
 const chips=types.map(t=>`<button type="button" class="studio-filter-chip" data-world-type="${esc(t)}" aria-pressed="${authorWorldFilterType===t}">${esc(t)}<small>${t==='全部'?allRecords.length:allRecords.filter(r=>(r.type||'其他')===t).length}</small></button>`).join('');
 const cards=filtered.map(r=>{
  const parsed=MoyuStudioCardTemplates.parseDescription(r.description);
  const fieldsHtml=parsed.fields.length?`<dl class="studio-card-fields">${parsed.fields.slice(0,4).map(f=>`<div><dt>${esc(f.key)}</dt><dd>${esc(f.value)}</dd></div>`).join('')}</dl>`:'';
  const bodyHtml=parsed.freeText?`<p class="studio-world-card-desc">${esc(parsed.freeText)}</p>`:(!parsed.fields.length?'<p class="workbench-empty" style="margin:0">暂无描述</p>':'');
  return `<article class="record-card studio-world-card"><div class="studio-world-card-head"><span class="record-tag">${esc(r.type)}</span><small class="record-scope">${esc(recordScopeLabel(r))}</small></div><h4>${esc(r.name)}</h4>${Array.isArray(r.aliases)&&r.aliases.length?`<small class="record-aliases">别名：${esc(r.aliases.join('、'))}</small>`:''}${fieldsHtml}${bodyHtml}<div class="knowledge-card-actions"><button class="ghost-btn" data-record="${safeId(r.id)}">编辑</button><button class="ghost-btn" data-record-knowledge="${safeId(r.id)}">关联与原文</button><button class="ghost-btn studio-world-del-btn" data-record-delete="${safeId(r.id)}" title="移入回收站">移入回收站</button></div></article>`;
 }).join('');
 return `<div class="view-head"><div><h2>设定库</h2><p>按题材模板结构化管理人物、功法、线索与地点，每条设定自动同步进 AI 上下文。</p></div><div class="view-head-actions"><button type="button" class="ghost-btn" data-studio-batch-extract>📥 从章节提炼设定</button><button type="button" class="ghost-btn" data-studio-recycle-bin>🗑 回收站</button><button type="button" class="ghost-btn" data-studio-templates>🧩 卡片模板</button><button class="primary-btn" data-action="newRecord">＋ 新建设定</button></div></div>${allRecords.length?`<div class="studio-world-toolbar"><div class="studio-filter-bar" role="group" aria-label="按类型筛选设定">${chips}</div><input id="studioWorldSearch" class="studio-world-search" type="search" value="${esc(authorWorldSearchQuery)}" placeholder="搜索人物、别名、势力或设定关键词…" aria-label="搜索设定卡片"></div>`:''}<div class="record-grid studio-world-grid">${cards||(q?'<div class="empty">没有匹配的设定卡片，换个关键词试试。</div>':'<div class="empty">还没有设定卡片。点右上角“＋ 新建设定”并挑选一个题材模板开始吧。</div>')}</div>`;
});

// 卡片模板和快捷指令共用弹窗保护。列表刷新不能替换表单，写入前重新读取本书的当前版本。
registerWorkspaceExitCheck('template-draft',()=>!!document.querySelector('[data-template-dirty],[data-template-busy]'));

function authorTemplateDialog(wrap,store,label,renderList,create){
 const current=currentNavigation();
 const form=wrap.querySelector('form'),submit=form.querySelector('[type="submit"]');
 const fields=Array.from(form.querySelectorAll('input,textarea,select'));
 const values=()=>JSON.stringify(fields.map(el=>el.value));
 const empty=values();
 const notice=document.createElement('p'),retry=document.createElement('button');
 notice.className='form-error';notice.setAttribute('role','status');notice.hidden=true;
 retry.type='button';retry.className='ghost-btn';retry.textContent='重新读取';retry.hidden=true;
 form.before(notice,retry);
 let busy=false,unconfirmed=null;
 const dirty=()=>values()!==empty;
 function mark(){form.toggleAttribute('data-template-dirty',dirty())}
 function warn(message,block=false){
  notice.textContent=message;notice.hidden=false;toast(message,3200);
  if(block){retry.hidden=false;submit.disabled=true}
 }
 function valid(){
  if(!wrap.isConnected)return false;
  if(current())return true;
  warn('已切换作品或页面。请先复制需要的文字，再关闭并重新打开。',true);
  return false;
 }
 function refresh(){
  if(!valid()||busy)return;
  let list;
  try{list=store.loadCustom()}
  catch{
   renderList([]);
   warn('暂时无法读取本书的自定义'+label+'，只显示内置内容。旧记录已保护，请重新读取。',true);
   return;
  }
  notice.hidden=true;retry.hidden=true;submit.disabled=false;
  if(unconfirmed){
   const {item,removing,draft}=unconfirmed;
   const stored=list.find(row=>row.id===item.id);
   const matched=removing?!stored:JSON.stringify(stored)===JSON.stringify(item);
   if(matched&&!removing&&values()===draft)form.reset();
   if(matched)toast('已核对本机记录，'+label+(removing?'已删除':'已保存'));
   else warn('未确认上一次操作，请核对列表后再试。');
   unconfirmed=null;mark();
  }
  renderList(list);
 }
 function unchanged(item){
  if(item.builtin)return true;
  let latest;
  try{latest=store.loadCustom().find(row=>row.id===item.id)}
  catch{warn('无法核对自定义'+label+'，请重新读取。',true);return false}
  if(JSON.stringify(latest)===JSON.stringify(item))return true;
  warn('这条'+label+'已变化或被移除，请重新读取后核对。',true);
  return false;
 }
 async function write(item,control){
  if(!valid()||busy||!wrap.contains(control)||!retry.hidden)return;
  if(item&&!confirm('确认删除自定义'+label+'“'+(item.name||item.title)+'”吗？'))return;
  const draft=values();
  const commit=()=>{
   if(!valid()||!wrap.contains(control))return false;
   if(draft!==values()){warn('填写内容有变化，请重新确认。');return false}
   try{
    if(item){
     if(!unchanged(item))return false;
     store.removeCustom(item.id);
    }else{
     const saved=create();
     if(!saved)return false;
     form.reset();mark();
    }
   }catch(error){
    if(error.attempt)unconfirmed={item:item||error.attempt,removing:!!item,draft};
    warn(error.message||'本机写入失败，请重试。',!!error.attempt||!!error.readFailed);
    return false;
   }
   toast('自定义'+label+(item?'已删除':'已保存到本机'));
   return true;
  };
  busy=true;form.setAttribute('data-template-busy','');
  let changed=false;
  try{
   const key='moyu:template:'+label+':'+requestedProject;
   changed=await authorWithLocalSettingsLock(key,commit);
  }catch(error){warn(error?.message||'本机暂时无法处理这次操作，请重试。')}
  finally{busy=false;form.removeAttribute('data-template-busy')}
  if(changed)refresh();
 }
 function canClose(){
  return !busy&&(!dirty()||confirm('还有未保存的'+label+'，确认放弃填写的内容吗？'));
 }
 form.addEventListener('input',mark);
 form.addEventListener('change',mark);
 form.onsubmit=e=>{e.preventDefault();void write(null,submit)};
 wrap.querySelector('[data-close]').onclick=()=>{if(canClose())wrap.remove()};
 retry.onclick=refresh;
 document.body.append(wrap);
 return {refresh,remove:write,apply(item,button,action){
  if(!valid()||!wrap.contains(button)||!canClose()||!unchanged(item))return;
  if(action(item.prompt,item)!==false)wrap.remove();
 }};
}

function authorOpenTemplateManager(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal studio-tpl-modal"><h3>题材设定卡模板</h3><p class="modal-help">自定义模板按书保存在本机。新建设定时选择模板，填写的字段会写入描述。</p>
  <div class="studio-tpl-list" style="overflow-wrap:anywhere"></div>
  <form class="studio-tpl-create" data-tpl-form><h4>＋ 新建自定义模板</h4>
   <div class="settings-fields"><label>模板名称<input id="tplName" maxlength="32" placeholder="例如：科幻·机甲卡 / 权谋·朝堂官职" required></label><label>对应设定类型<input id="tplType" maxlength="24" placeholder="例如：物品 / 势力 / 人物" value="设定"></label></div>
   <label>字段清单（每行一个字段名，最多 12 个，每个不超过 24 字）<textarea id="tplFields" rows="4" placeholder="型号代号&#10;核心能源&#10;武装配置&#10;驾驶限制" required></textarea></label>
   <div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button><button type="submit" class="primary-btn">保存新模板</button></div>
  </form></div>`;
 const store=MoyuStudioCardTemplates;
 const ui=authorTemplateDialog(wrap,store,'卡片模板',renderList,create);
 function renderList(custom){
  const all=[...store.BUILTIN,...custom];
  const listHtml=all.map(t=>`<article class="studio-tpl-item"><div><strong>${esc(t.name)}</strong><span class="record-tag">${esc(t.type)}</span>${t.builtin?'<small class="studio-tpl-badge">内置</small>':'<small class="studio-tpl-badge studio-tpl-badge--custom">自定义</small>'}<p>${esc(t.fields.map(f=>f.key).join(' · '))}</p></div>${t.builtin?'':`<button type="button" class="ghost-btn danger-btn" data-tpl-delete="${esc(t.id)}">删除</button>`}</article>`).join('');
  wrap.querySelector('.studio-tpl-list').innerHTML=listHtml;
  wrap.querySelectorAll('[data-tpl-delete]').forEach(btn=>btn.onclick=()=>{
   const item=custom.find(row=>row.id===btn.dataset.tplDelete);
   if(item)void ui.remove(item,btn);
  });
 }
 function create(){
  const name=wrap.querySelector('#tplName').value.trim();
  const type=wrap.querySelector('#tplType').value.trim()||'设定';
  const lines=wrap.querySelector('#tplFields').value.split(/[\n,，、]/).map(s=>s.trim()).filter(Boolean);
  if(!name||!lines.length)throw new Error('请填写模板名称和至少 1 个字段');
  if(lines.length>12||lines.some(key=>key.length>24))throw new Error('最多填写 12 个字段，每个字段名不超过 24 字。');
  if(new Set(lines).size!==lines.length||lines.some(key=>key.includes('】')))
   throw new Error('字段名不能重复，也不能包含右方头括号“】”。');
  return store.addCustom({name,type,fields:lines});
 }
 ui.refresh();
}

function authorBindWorldView(){
 document.querySelectorAll('[data-world-type]').forEach(btn=>btn.onclick=()=>{
  authorWorldFilterType=btn.dataset.worldType;render();
 });
 const searchInp=document.querySelector('#studioWorldSearch');
 if(searchInp){
  searchInp.oninput=()=>{
   authorWorldSearchQuery=searchInp.value;
   const pos=searchInp.selectionStart;
   render();
   const next=document.querySelector('#studioWorldSearch');
   if(next){next.focus();if(typeof pos==='number')try{next.setSelectionRange(pos,pos)}catch{}}
  };
 }
 document.querySelector('[data-studio-templates]')?.addEventListener('click',authorOpenTemplateManager);
 document.querySelector('[data-studio-recycle-bin]')?.addEventListener('click',()=>authorOpenRecycleBinModal());
 document.querySelector('[data-studio-batch-extract]')?.addEventListener('click',()=>{actions.extractBatch()});
 document.querySelectorAll('[data-record-delete]').forEach(btn=>btn.onclick=()=>authorDeleteRecordToRecycle(btn.dataset.recordDelete));
}

function editRecord(id){
 openRecordForm(id);
 const forms=document.querySelectorAll('.author-form');
 const form=forms[forms.length-1];
 const descEl=form?.querySelector('#recordDesc');
 const typeEl=form?.querySelector('#recordType');
 if(!form||!descEl||!typeEl||form.querySelector('.studio-template-section'))return;
 let templates;
 try{templates=MoyuStudioCardTemplates.listAll()}
 catch{
  templates=MoyuStudioCardTemplates.BUILTIN;
  toast('暂时读不到自定义卡片模板。仍可编辑已有设定，恢复后请重新打开。',3200);
 }
 const parsed=MoyuStudioCardTemplates.parseDescription(descEl.value,true);
 const initialType=typeEl.value;
 let typedType=false;
 typeEl.addEventListener('input',()=>{typedType=true});
 let activeTpl=null;
 if(parsed.fields.length){
  const existingKeys=new Set(parsed.fields.map(f=>f.key));
  activeTpl=templates.find(t=>t.fields.some(f=>existingKeys.has(f.key)))||null;
 }
 const section=document.createElement('div');
 section.className='studio-template-section';
 const descLabel=descEl.previousElementSibling;
 if(descLabel&&descLabel.tagName==='LABEL')descLabel.before(section);
 else descEl.before(section);
 const fieldValues=new Map(parsed.fields.map(f=>[f.key,f.value]));
 let freeNotes=parsed.freeText;
 let duplicate=fieldValues.size!==parsed.fields.length;

 function syncToDesc(){
  if(duplicate)return;
  const ordered=[];
  const seen=new Set();
  if(activeTpl){
   activeTpl.fields.forEach(f=>{if(seen.has(f.key))return;seen.add(f.key);const val=fieldValues.get(f.key)||'';if(val.trim())ordered.push({key:f.key,value:val.trim()})});
  }
  fieldValues.forEach((val,key)=>{if(!seen.has(key)&&val.trim())ordered.push({key,value:val.trim()})});
  descEl.value=MoyuStudioCardTemplates.serializeDescription(ordered,freeNotes,true);
 }
 function renderTemplateSection(){
  if(duplicate){
   section.textContent='描述中有同名字段，为避免覆盖，请先在描述里区分字段名称。';
   return;
  }
  const pills=templates.map(t=>`<button type="button" class="studio-tpl-pill" data-pick-tpl="${esc(t.id)}" aria-pressed="${activeTpl?.id===t.id}">${esc(t.name)}</button>`).join('');
  const fieldsToShow=activeTpl?activeTpl.fields.slice():[];
  fieldValues.forEach((val,key)=>{if(val&&!fieldsToShow.some(f=>f.key===key))fieldsToShow.push({key,placeholder:''})});
  const fieldsHtml=fieldsToShow.length?`<div class="studio-tpl-fields-grid">${fieldsToShow.map(f=>`<label><span>${esc(f.key)}</span><input type="text" data-tpl-field="${esc(f.key)}" value="${esc(fieldValues.get(f.key)||'')}" placeholder="${esc(f.placeholder||'填写'+f.key)}"></label>`).join('')}</div>`:'';
  section.innerHTML=`<div class="studio-tpl-bar"><span class="studio-tpl-title">题材结构模板（可选）</span><div class="studio-tpl-pills">${pills}</div></div>${fieldsHtml}`;
  section.querySelectorAll('[data-pick-tpl]').forEach(btn=>btn.onclick=()=>{
   const chosen=templates.find(t=>t.id===btn.dataset.pickTpl)||null;
   activeTpl=activeTpl?.id===chosen?.id?null:chosen;
   if(!id&&!typedType)typeEl.value=activeTpl?.type||initialType;
   renderTemplateSection();
  });
  section.querySelectorAll('[data-tpl-field]').forEach(input=>{
   input.oninput=()=>{
    if(!section.contains(input))return;
    fieldValues.set(input.dataset.tplField,input.value);
    syncToDesc();
   };
  });
 }
 descEl.addEventListener('input',()=>{
  const re=MoyuStudioCardTemplates.parseDescription(descEl.value,true);
  // 描述可以直接修改，结构化输入必须使用作者刚刚输入的值。
  fieldValues.clear();
  for(const field of re.fields)fieldValues.set(field.key,field.value);
  freeNotes=re.freeText;duplicate=fieldValues.size!==re.fields.length;
  renderTemplateSection();
 });
 renderTemplateSection();
 const nameInput=form.querySelector('#recordName');
 if(id&&nameInput&&nameInput.value.trim()&&!form.querySelector('[data-record-global-rename]')){
  const renameBtn=document.createElement('button');
  renameBtn.type='button';renameBtn.className='ghost-btn studio-rename-link-btn';
  renameBtn.dataset.recordGlobalRename=id;
  renameBtn.textContent='🔁 联动修改全书正文中的该名称';
  const aliasesInput=form.querySelector('#recordAliases');
  renameBtn.onclick=()=>{
   const record=state.records.find(r=>r.id===id);
   if(!record)return toast('设定卡已失效，请刷新后重试');
   if(aliasesInput.value!==(record.aliases||[]).join('、'))return toast('请先保存别名修改，再联动改名');
   const proposed=nameInput.value.trim();
   authorOpenGlobalReplaceModal({initialFind:record.name.trim(),initialReplace:proposed===record.name?'':proposed,
    recordId:id,onRenamed:updated=>{
     nameInput.value=updated.name;aliasesInput.value=updated.aliases.join('、');
     nameInput.defaultValue=nameInput.value;aliasesInput.defaultValue=aliasesInput.value;
    }});
  };
  nameInput.after(renameBtn);
 }
};
