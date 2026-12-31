'use strict';

// 引用与快捷指令。

/* ========== Studio @ 快捷上下文引用引擎（写作总管 & 续写指令共用） ========== */
const MoyuStudioMention=(()=>{
 function collectItems(query=''){
  const q=String(query||'').trim().toLowerCase(),items=[];
  const records=Array.isArray(state.records)?state.records:[];
  records.filter(r=>r&&!r.archived&&r.name).forEach(r=>{
   const badge=r.type||'设定';
   items.push({key:'record:'+r.id,id:r.id,kind:'record',badge,title:r.name,
    subtitle:(r.description||'').replace(/\s+/g,' ').slice(0,60)||'作品设定卡',
    snippet:`[${badge}·${r.name}] ${(r.description||'').replace(/\s+/g,' ').slice(0,180)}`});
  });
  const plotEntries=[];
  if(Array.isArray(state.plot)){
   state.plot.forEach((p,idx)=>plotEntries.push({item:p,stageLabel:p?.stage||'伏笔',fallbackId:`arr-${idx}`}));
  }else if(state.plot&&typeof state.plot==='object'){
   for(const [stageKey,stageLabel] of [['setup','埋下线索'],['develop','推进中'],['payoff','已回收']]){
    const bucket=Array.isArray(state.plot[stageKey])?state.plot[stageKey]:[];
    bucket.forEach((p,idx)=>plotEntries.push({item:p,stageLabel,fallbackId:`${stageKey}-${idx}`}));
   }
  }
  plotEntries.forEach(({item,stageLabel,fallbackId})=>{
   if(!item||(typeof item==='object'&&item.archived))return;
   const text=typeof item==='string'?item.trim():String(item.text||item.title||'').trim();
   if(!text)return;
   const id=typeof item==='object'&&item.id?item.id:fallbackId;
   const shortTitle=text.length>26?text.slice(0,26)+'…':text;
   items.push({key:'plot:'+id,kind:'plot',badge:'伏笔',title:shortTitle,
    subtitle:`${stageLabel} · ${text.replace(/\s+/g,' ').slice(0,52)}`,
    snippet:`[伏笔(${stageLabel})] ${text.replace(/\s+/g,' ').slice(0,180)}`});
  });
  const chapters=Array.isArray(state.chapters)?state.chapters:[];
  chapters.filter(ch=>ch&&ch.title).forEach(ch=>{
   const len=Array.from((ch.body||'').replace(/\s/g,'')).length;
   const excerpt=(ch.body||'').replace(/\s+/g,' ').slice(0,120);
   items.push({key:'chapter:'+ch.id,id:ch.id,kind:'chapter',badge:'章节',title:ch.title,
    subtitle:`${len} 字${ch.status?' · '+ch.status:''}`,
    snippet:`[章节·${ch.title}（${len}字）] ${excerpt||'暂无正文'}`});
  });
  const bpVols=(typeof authorBlueprint!=='undefined'&&Array.isArray(authorBlueprint?.volumes))?authorBlueprint.volumes:[];
  bpVols.filter(v=>v&&v.id&&v.title).forEach(v=>{
   items.push({key:'volume:'+v.id,id:v.id,kind:'volume',badge:'分卷',title:v.title,
    subtitle:(v.summary||'').replace(/\s+/g,' ').slice(0,56)||'分卷卷纲',
    snippet:`[分卷·${v.title}] ${(v.summary||'').replace(/\s+/g,' ').slice(0,180)}`});
  });
  if(!q)return items.slice(0,12);
  return items.filter(item=>item.title.toLowerCase().includes(q)||item.badge.toLowerCase().includes(q)||item.subtitle.toLowerCase().includes(q)).slice(0,12);
 }
 function attach({input,chipHost=null,triggerButton=null,onChange=null}={}){
  if(!input)return null;
  let mentions=[],open=false,activeIdx=0,candidates=[],triggerStart=-1;
  const popover=document.createElement('div');
  popover.className='studio-mention-popover';popover.setAttribute('role','listbox');popover.setAttribute('aria-label','引用作品资料');popover.hidden=true;
  document.body.append(popover);
  function positionPopover(){
   const rect=input.getBoundingClientRect();
   const popHeight=Math.min(248,popover.scrollHeight||200);
   const spaceAbove=rect.top;
   const top=spaceAbove>popHeight+12?rect.top-popHeight-6:Math.min(window.innerHeight-popHeight-8,rect.bottom+6);
   const left=Math.max(12,Math.min(rect.left,window.innerWidth-332));
   popover.style.top=`${Math.max(8,Math.round(top))}px`;
   popover.style.left=`${Math.round(left)}px`;
  }
  function close(){open=false;popover.hidden=true;triggerStart=-1;candidates=[]}
  function renderChips(){
   if(!chipHost)return;
   chipHost.innerHTML=mentions.map((item,i)=>`<span class="studio-mention-chip" data-mention-key="${esc(item.key)}"><small>${esc(item.badge)}</small><span>${esc(item.title)}</span><button type="button" data-remove-mention="${i}" aria-label="移除引用 ${esc(item.title)}">×</button></span>`).join('');
   chipHost.querySelectorAll('[data-remove-mention]').forEach(btn=>btn.onclick=()=>{
    mentions.splice(Number(btn.dataset.removeMention),1);renderChips();onChange?.(mentions);
   });
  }
  function choose(item){
   if(!item)return;
   const pos=input.selectionStart??input.value.length;
   const start=triggerStart>=0?triggerStart:pos;
   const insert=`@${item.title} `;
   input.value=input.value.slice(0,start)+insert+input.value.slice(pos);
   const caret=start+insert.length;
   input.focus();input.setSelectionRange(caret,caret);
   if(chipHost&&!mentions.some(m=>m.key===item.key)&&mentions.length<6){
    mentions.push(item);renderChips();
   }
   close();
   input.dispatchEvent(new Event('input',{bubbles:true}));
   onChange?.(mentions);
  }
  function renderPopover(){
   if(!candidates.length){
    popover.innerHTML='<div class="studio-mention-empty">没有匹配的人物、设定、伏笔或章节</div>';
   }else{
    if(activeIdx>=candidates.length)activeIdx=0;
    popover.innerHTML=candidates.map((item,idx)=>`<button type="button" class="studio-mention-option" role="option" data-mention-idx="${idx}" aria-selected="${idx===activeIdx}"><span class="studio-mention-badge">${esc(item.badge)}</span><span class="studio-mention-meta"><strong>${esc(item.title)}</strong><small>${esc(item.subtitle)}</small></span></button>`).join('');
    popover.querySelectorAll('[data-mention-idx]').forEach(btn=>{
     btn.onmousedown=e=>{e.preventDefault();choose(candidates[Number(btn.dataset.mentionIdx)])};
    });
   }
   popover.hidden=false;open=true;positionPopover();
  }
  function detectTrigger(){
   const pos=input.selectionStart??input.value.length;
   const before=input.value.slice(0,pos);
   const match=before.match(/(?:^|[\s，。！？、；：(\[（【])@([^\s@]{0,24})$/);
   if(!match){close();return}
   triggerStart=pos-match[1].length-1;
   candidates=collectItems(match[1]);
   activeIdx=0;
   renderPopover();
  }
  input.addEventListener('input',detectTrigger);
  input.addEventListener('keydown',event=>{
   if(!open)return;
   if(event.key==='ArrowDown'){event.preventDefault();if(candidates.length){activeIdx=(activeIdx+1)%candidates.length;renderPopover()}}
   else if(event.key==='ArrowUp'){event.preventDefault();if(candidates.length){activeIdx=(activeIdx-1+candidates.length)%candidates.length;renderPopover()}}
   else if((event.key==='Enter'||event.key==='Tab')&&!event.metaKey&&!event.ctrlKey&&!event.isComposing&&event.keyCode!==229&&candidates.length){
    event.preventDefault();event.stopPropagation();choose(candidates[activeIdx]);
   }else if(event.key==='Escape'){event.preventDefault();close()}
  });
  triggerButton?.addEventListener('click',()=>{
   if(input.disabled)return;
   const pos=input.selectionStart??input.value.length;
   const needSpace=pos>0&&!/\s/.test(input.value[pos-1]);
   const addition=(needSpace?' ':'')+'@';
   input.value=input.value.slice(0,pos)+addition+input.value.slice(pos);
   const next=pos+addition.length;
   input.focus();input.setSelectionRange(next,next);
   detectTrigger();
  });
  const onOutside=event=>{if(open&&!popover.contains(event.target)&&event.target!==input&&event.target!==triggerButton)close()};
  document.addEventListener('pointerdown',onOutside);
  return {
   getMentions:()=>mentions.slice(),
   // 每条对话只恢复自己的资料。旧草稿没有提及字段，不能沿用上一条对话的引用。
   restoreMentions(items){
    close();
    mentions=Array.isArray(items)?items.filter(item=>item&&['record','plot','chapter','volume'].includes(item.kind)&&
     ['key','title','badge','snippet'].every(key=>typeof item[key]==='string')&&
     item.key.startsWith(item.kind+':')&&(item.id==null||typeof item.id==='string')).slice(0,6):[];
    renderChips();
   },
   clear:()=>{mentions=[];renderChips();close()},
   formatContextBlock:()=>mentions.length?'【提及的作品资料】\n'+mentions.map(item=>'- '+item.snippet).join('\n'):'',
   destroy:()=>{close();popover.remove();document.removeEventListener('pointerdown',onOutside)}
  };
 }
 return {collectItems,attach};
})();

globalThis.MoyuStudioMention=MoyuStudioMention;

let authorInstructionMentionController=null;

function authorBindInstructionMentions(){
 authorInstructionMentionController?.destroy();
 authorInstructionMentionController=null;
 const instruction=document.querySelector('#aiInstruction');
 if(instruction)authorInstructionMentionController=MoyuStudioMention.attach({input:instruction});
}

/* ========== Studio 多题材 AI 快捷写作指令模板库 ========== */
const MoyuStudioPromptPresets=(()=>{
 const CATEGORIES=['节奏与爽点','人物与对话','画面与描写','悬疑与伏笔'];
 const BUILTIN=[
  {id:'pace-slow',category:'节奏与爽点',title:'慢镜头加压',builtin:true,prompt:'把这一段关键冲突放慢节奏，拆解成呼吸、眼神、停顿与细微动作，拉满压迫感，不要直接替主角总结情绪。'},
  {id:'pace-hook',category:'节奏与爽点',title:'章尾强钩子',builtin:true,prompt:'在结尾制造一个突发变数、未说出口的真相或不得不立刻应对的新危机，给读者留下强烈追读欲，保持与已确认设定一致。'},
  {id:'pace-tight',category:'节奏与爽点',title:'删水词提节奏',builtin:true,prompt:'压缩重复解释和抒情空话，只保留推动剧情的动作、对白和明确因果，让句子短促有力、节奏紧凑。'},
  {id:'char-subtext',category:'人物与对话',title:'潜台词对峙',builtin:true,prompt:'让对话双方各怀心思，不要直接摊牌，通过试探、避重就轻、反问与小动作暗中交锋，体现人物立场差异。'},
  {id:'char-contrast',category:'人物与对话',title:'强化人设反差',builtin:true,prompt:'结合已确认的人物设定，用一个具体的临场选择展现角色外表克制与内心执念的反差，避免脸谱化。'},
  {id:'char-antagonist',category:'人物与对话',title:'反派智商在线',builtin:true,prompt:'让对手基于合理利益与掌握的有限信息做出有威胁的反制，避免强行降智，让主角的破局显得更有含金量。'},
  {id:'scene-senses',category:'画面与描写',title:'五感沉浸扩写',builtin:true,prompt:'围绕当前场景补充光线、气味、温度、环境声响与触感细节，克制用词、不堆砌华丽辞藻，让读者身临其境。'},
  {id:'scene-action',category:'画面与描写',title:'打斗动作细化',builtin:true,prompt:'按「起手—试探—变招—破局—代价」写清双方距离、受力反馈与消耗，画面空间清晰，不写成抽象对波。'},
  {id:'scene-classic',category:'画面与描写',title:'雅致克制润色',builtin:true,prompt:'收束现代口语和套话，增强句式节律与画面留白，不改动原有情节走向和人物关系。'},
  {id:'plot-plant',category:'悬疑与伏笔',title:'自然埋设伏笔',builtin:true,scope:'both',prompt:'把后续关键线索自然藏在日常物件、环境异样或随口一句闲话里，当下合理、回头细思极恐，不要生硬点破。'},
  {id:'plot-payoff',category:'悬疑与伏笔',title:'伏笔回收构思',builtin:true,scope:'chat',prompt:'请先结合已确认的旧线索，给我 2 种不同力度的伏笔回收方案，说明各自的反转效果与人物代价，暂不直接改写正文。'},
  {id:'plot-logic',category:'悬疑与伏笔',title:'逻辑漏洞自查',builtin:true,scope:'chat',prompt:'请逐段核对人物知情范围、时间跨度、伤势状态和物品去向，列出可能穿帮的地方并给最小改动建议，暂不直接改写正文。'}
 ];
 function storageKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default-project';
  return `moyu.studio.promptPresets:${pid}`;
 }
 function loadCustom(){
  try{
   const raw=localStorage.getItem(storageKey());
   if(raw===null)return [];
   const list=JSON.parse(raw),ids=new Set(BUILTIN.map(row=>row.id));
   if(!Array.isArray(list))throw new Error();
   for(const row of list){
    if(!row||typeof row.id!=='string'||!row.id||ids.has(row.id)||row.builtin||
       typeof row.title!=='string'||!row.title||typeof row.prompt!=='string'||!row.prompt)throw new Error();
    ids.add(row.id);
   }
   return list;
  }catch{throw Object.assign(new Error('暂时读不到自定义指令，已保留原记录，请重新读取。'),{readFailed:true})}
 }
 function saveCustom(list,attempt){
  const key=storageKey(),raw=JSON.stringify(list);
  try{localStorage.setItem(key,raw)}
  catch{throw new Error('本机未能保存指令，请检查可用空间后重试。')}
  let confirmed=false;
  try{confirmed=localStorage.getItem(key)===raw}catch{}
  if(!confirmed)throw Object.assign(new Error('本机尚未确认指令的改动，请先重新读取并核对。'),{attempt});
 }
 function listAll(){return [...loadCustom(),...BUILTIN]}
 function addCustom({title,category,prompt}){
  const cleanTitle=String(title||'').trim().slice(0,24);
  const cleanCat=String(category||'自定义').trim().slice(0,16)||'自定义';
  const cleanPrompt=String(prompt||'').trim().slice(0,1000);
  if(!cleanTitle||!cleanPrompt)return null;
  const custom=loadCustom();
  const entry={id:'preset-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,6),title:cleanTitle,category:cleanCat,prompt:cleanPrompt,builtin:false};
  if(custom.length>=40)throw new Error('已收藏 40 条指令，请先移除不用的指令再添加。');
  custom.unshift(entry);saveCustom(custom,entry);return entry;
 }
 function removeCustom(id){
  const list=loadCustom(),target=list.find(item=>item.id===id);
  if(!target)return list;
  const next=list.filter(item=>item!==target);saveCustom(next,target);return next;
 }
 function filter(category='全部',query='',scope='all',items=listAll()){
  const q=String(query||'').trim().toLocaleLowerCase();
  return items.filter(item=>{
   if(scope==='prose'&&item.scope==='chat')return false;
   if(category==='自定义'&&item.builtin)return false;
   if(category&&category!=='全部'&&category!=='自定义'&&item.category!==category)return false;
   if(q&&!(`${item.title} ${item.category} ${item.prompt}`).toLocaleLowerCase().includes(q))return false;
   return true;
  });
 }
 return {CATEGORIES,BUILTIN,listAll,loadCustom,addCustom,removeCustom,filter};
})();

function authorOpenPromptPresetModal(onApply,{targetLabel='输入框',scope='all'}={}){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 let selectedCategory='全部';
 wrap.innerHTML=`<div class="modal studio-preset-modal"><h3>⚡ 快捷写作指令库</h3>
   <p class="modal-help">每本书可在本机收藏 40 条指令。点选后会把指令填入${esc(targetLabel)}，你可以继续补充修改，不会自动消耗模型额度。</p>
   <div class="studio-filter-bar studio-preset-cats" role="group" aria-label="按题材手法筛选指令"></div>
   <div class="studio-preset-list" style="overflow-wrap:anywhere"></div>
   <form class="studio-tpl-create" data-preset-form><h4>＋ 收藏我的常用指令</h4>
    <div class="settings-fields"><label>指令短名称<input id="presetTitle" maxlength="24" placeholder="例如：悬疑·冷峻收尾" required></label>
    <label>分类<select id="presetCategory"><option value="自定义">自定义</option>${MoyuStudioPromptPresets.CATEGORIES.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></label></div>
    <label>具体要求<textarea id="presetPrompt" rows="2" maxlength="1000" placeholder="写下你常让 AI 执行的具体风格、节奏或审稿要求…" required></textarea></label>
    <div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button><button type="submit" class="primary-btn">收藏这条指令</button></div>
   </form></div>`;
 const store=MoyuStudioPromptPresets;
 const ui=authorTemplateDialog(wrap,store,'指令',renderList,create);
 function renderList(custom){
  const cats=['全部',...store.CATEGORIES,'自定义'];
  const items=store.filter(selectedCategory,'',scope,[...custom,...store.BUILTIN]);
  const catHtml=cats.map(cat=>`<button type="button" class="studio-filter-chip" data-preset-cat="${esc(cat)}" aria-pressed="${selectedCategory===cat}">${esc(cat)}</button>`).join('');
  const cardsHtml=items.map(item=>`<article class="studio-preset-card">
   <div class="studio-preset-card-head"><div><strong>${esc(item.title)}</strong>${item.category==='自定义'?'':`<span class="record-tag">${esc(item.category)}</span>`}${item.builtin?'':'<small class="studio-tpl-badge studio-tpl-badge--custom">自定义</small>'}</div>
   <div class="studio-preset-card-actions"><button type="button" class="primary-btn studio-preset-use" data-preset-apply="${esc(item.id)}">填入${esc(targetLabel)}</button>${item.builtin?'':`<button type="button" class="ghost-btn danger-btn" data-preset-del="${esc(item.id)}">删除</button>`}</div></div>
   <p>${esc(item.prompt)}</p></article>`).join('')||'<div class="empty">这一分类下还没有自定义指令，可以在下方新建收藏。</div>';
  wrap.querySelector('.studio-preset-cats').innerHTML=catHtml;
  wrap.querySelector('.studio-preset-list').innerHTML=cardsHtml;
  wrap.querySelectorAll('[data-preset-cat]').forEach(btn=>btn.onclick=()=>{
   selectedCategory=btn.dataset.presetCat;ui.refresh();
  });
  wrap.querySelectorAll('[data-preset-apply]').forEach(btn=>btn.onclick=()=>{
   const item=items.find(row=>row.id===btn.dataset.presetApply);
   if(item&&typeof onApply==='function')ui.apply(item,btn,onApply);
  });
  wrap.querySelectorAll('[data-preset-del]').forEach(btn=>btn.onclick=()=>{
   const item=custom.find(row=>row.id===btn.dataset.presetDel);
   if(item)void ui.remove(item,btn);
  });
 }
 function create(){
  const created=store.addCustom({
   title:wrap.querySelector('#presetTitle').value,
   category:wrap.querySelector('#presetCategory').value,
   prompt:wrap.querySelector('#presetPrompt').value
  });
  if(!created)throw new Error('请填写指令名称与具体要求');
  selectedCategory='全部';
  return created;
 }
 ui.refresh();
}

MoyuStudioPromptPresets.openModal=authorOpenPromptPresetModal;

globalThis.MoyuStudioPromptPresets=MoyuStudioPromptPresets;

function authorBindEditorPresets(){
 const host=document.querySelector('#studioEditorPresets');
 const input=document.querySelector('#aiInstruction');
 if(!host||!input)return;
 const applyToInput=(promptText,item)=>{
  // 同章重绘后旧的输入节点已脱离页面。填入当前输入框，手写要求在确认前保留。
  const input=document.querySelector('#aiInstruction');
  if(!input||input.disabled||input.readOnly){toast('补充要求暂时无法填写，请重新打开。');return false}
  const value=promptText.replace(/\r?\n/g,' ');
  if(input.value&&input.value!==value&&!confirm('确认用所选指令替换当前补充要求吗？'))return false;
  input.value=value;
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.focus();
  toast(item?`已填入指令「${item.title}」`:'已填入快捷指令');
 };
 host.innerHTML=`<button type="button" class="studio-preset-chip studio-preset-more" data-editor-preset-all>⚡ 指令库</button>`;
 host.querySelector('[data-editor-preset-all]')?.addEventListener('click',()=>{
  if(!host.isConnected)return;
  authorOpenPromptPresetModal(applyToInput,{targetLabel:'补充要求',scope:'prose'});
 });
}
