'use strict';

// 详情只暂存作者改过的字段。恢复不触发输入事件，不写书库，不覆盖其他页面后来保存的值。
const authorDetailDrafts=(()=>{
 const unpersisted=new Map(),submissions=new Map();
 function forget(project){
  for(const [key,item] of unpersisted)if(item.owner===project)unpersisted.delete(key);
 }
 function bind(host,kind,...ids){
  const workspace=currentWorkspace();
  const key=cacheKey(':details:'+JSON.stringify([workspace.branch,kind,...ids]));
  const fields=new Map(),base=new Map(),outstanding=new Map();
  let pending=null,conflicts=[];
  const staged=kind==='volume'||kind==='plan';
  const inFlight=()=>{
   const item=submissions.get(key);
   return item&&isCurrentWorkspace(item.workspace)?item:null;
  };
  const previous=staged&&inFlight();
  for(const el of host.querySelectorAll('input[id],textarea[id],select[id],[data-sc-f]')){
   if(el.disabled||el.readOnly||el.id==='studioUngroupedTargetVol')continue;
   const scene=el.closest('[data-scene-id]');
   const name=scene?JSON.stringify(['scene',scene.dataset.sceneId||'row-'+scene.dataset.sceneIdx,el.dataset.scF]):el.id;
   fields.set(name,el);
   // 保存期间页面重绘时，界面可能已经展示提交值。没有回执前，
   // 不能据此把它当成书库的原值，否则下一次输入就会清掉前一稿。
   if(previous&&previous.base.has(name)&&previous.sent.get(name)===el.value&&
      previous.base.get(name)!==el.value){
    base.set(name,previous.base.get(name));
    outstanding.set(name,el.value);
   }else base.set(name,el.value);
  }
  const active=()=>host.isConnected&&isCurrentWorkspace(workspace);
  function clear(){
   unpersisted.delete(key);
   windowDrafts.discard(key);
  }
  const panel=document.createElement('div');
  panel.className='studio-volume-save-state';
  panel.setAttribute('role','status');
  panel.dataset.detailDraft=kind;
  panel.hidden=true;
  host.querySelector('.studio-volume-sheet')?.prepend(panel);
  const label=document.createElement('span');
  const discard=document.createElement('button');
  discard.type='button';discard.className='ghost-btn';
  discard.dataset.detailDiscard='';
  discard.textContent='放弃草稿';
  discard.onclick=()=>{
   if(!active()||pending||inFlight()||!confirm('放弃此页尚未提交的草稿，恢复已保存的内容？'))return;
   clear();render();
  };
  panel.append(label,discard);
  function store(){
   if(!active()||conflicts.length)return;
   const changes=[];
   for(const [name,el] of fields){
    const before=base.get(name),sent=pending?.get(name)??outstanding.get(name);
    if(el.value!==before||sent!==undefined&&el.value!==sent)changes.push([name,before,el.value,sent]);
   }
   panel.hidden=!changes.length;
   if(!changes.length){clear();return}
   const raw=JSON.stringify(changes);
   const saved=windowDrafts.write(key,raw);
   if(saved)unpersisted.delete(key);
   else unpersisted.set(key,{owner:workspace.owner,raw});
   label.textContent=saved?'已暂存在本窗口，点击保存后写入书库。':'暂时无法写入本机，请先保存或复制内容，再关闭窗口。';
  }
  function restore(){
   if(!fields.size)return;
   const raw=unpersisted.get(key)?.raw??windowDrafts.read(key);
   if(!raw)return;
   let rows;
   try{rows=JSON.parse(raw)}catch{return}
   if(!Array.isArray(rows))return;
   for(const row of rows){
    if(!Array.isArray(row)||row.length<3||!row.slice(0,3).every(value=>typeof value==='string'))continue;
    const [name,before,text,sent]=row,el=fields.get(name);
    // 保存途中改回原值时，旧页面显示的原值并不证明这一稿已入库。
    if(typeof sent==='string'&&sent!==text&&el?.value===before)outstanding.set(name,sent);
    if(el?.value===text)continue;
    const usable=el&&(el.tagName!=='SELECT'||[...el.options].some(option=>option.value===text));
    if(!usable&&el?.id==='studioPlanStageSelect'){
     conflicts.push({el,text,missingStage:true});
     continue;
    }
    if(!usable||el.value!==before&&el.value!==sent){conflicts.push({el:usable?el:null,text});continue}
    el.value=text;
    const section=el.closest('details');
    if(section)section.open=true;
   }
   if(!conflicts.length){store();return}
   // 先保留新版，不自动套用旧文本。只有作者核对并选择后才恢复编辑。
   panel.hidden=false;
   label.textContent='此页有其他修改。请先核对本窗口草稿和已保存内容。';
   const sheet=host.querySelector('.studio-volume-sheet');
   for(const el of fields.values())el.disabled=true;
   for(const {el,text,missingStage} of conflicts){
    const pre=document.createElement('pre');
    pre.className='prompt-preview';
    const name=el?.getAttribute('aria-label')||el?.closest('label')?.querySelector('span')?.textContent||'原字段';
    pre.textContent=missingStage?'草稿中选择的阶段已不存在。可保留其他输入，并按当前目录重新选择阶段。':`${name}\n书库内容\n${el?.value??'该字段或选项已变化'}\n本机草稿\n${text}`;
    panel.append(pre);
   }
   if(conflicts.every(item=>item.el)){
    const choose=document.createElement('button');
    choose.type='button';choose.className='ghost-btn';choose.dataset.detailResolve='';
    const missing=conflicts.find(item=>item.missingStage);
    choose.textContent=missing?'带回其他草稿，重新选择阶段':'将草稿带回编辑框';
    choose.onclick=()=>{
     if(!active())return;
     for(const item of conflicts)if(!item.missingStage)item.el.value=item.text;
     for(const el of fields.values())el.disabled=false;
     conflicts=[];panel.replaceChildren(label,discard);store();
     missing?.el.focus();
     sheet?.querySelector('input,textarea')?.dispatchEvent(new Event('input',{bubbles:true}));
    };
    panel.append(choose);
   }
  }
  function begin(){
   if(!active()||pending)return false;
   if(inFlight()){toast('正在保存此页，请稍候');return false}
   if(conflicts.length){panel.scrollIntoView({block:'nearest'});toast('请先核对本页草稿');return false}
   pending=new Map([...fields].map(([name,el])=>[name,el.value]));
   if(staged){
    submissions.set(key,{workspace,base,sent:pending});
    store();
   }
   discard.disabled=true;
   return true;
  }
  function finish(ok){
   if(!pending)return;
   if(submissions.get(key)?.sent===pending)submissions.delete(key);
   if(ok)outstanding.clear();
   for(const [name,value] of pending){
    if(ok)base.set(name,value);
    else if(fields.get(name).value!==value)outstanding.set(name,value);
   }
   pending=null;
   discard.disabled=false;
   if(active())store();
  }
  restore();
  for(const el of fields.values())el.addEventListener('input',store);
  return {begin,finish,clear,dirty:()=>!panel.hidden};
 }
 return {bind,forget,unsaved:()=>unpersisted.size>0};
})();
