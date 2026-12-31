'use strict';

// 伏笔看板。

registerWorkspaceView("plot",()=>{
 const stages=[['setup','埋下线索'],['develop','推进中'],['payoff','已回收']];
 const total=stages.reduce((n,[s])=>n+(Array.isArray(state.plot?.[s])?state.plot[s].length:0),0);
 const openCount=(state.plot?.setup?.length||0)+(state.plot?.develop?.length||0);
 return `${authorPageHead('情节与伏笔','<button class="primary-btn" data-action="newPlot">＋ 伏笔</button>')}
 <div class="studio-plot-toolbar">
  <input id="studioPlotFilter" class="studio-plot-filter" type="search" placeholder="筛选伏笔关键词…" aria-label="筛选伏笔关键词">
  <span class="studio-plot-stats">共 ${total} 条伏笔 · 待回收 ${openCount} 条 · 支持拖拽换栏或一键推进</span>
 </div>
 <div class="plot-board studio-plot-board">${stages.map(([stage,label],stageIdx)=>{
  const list=Array.isArray(state.plot?.[stage])?state.plot[stage]:[];
  return `<section class="plot-col studio-plot-col" data-plot-col="${stage}">
   <header class="studio-plot-col-head"><h4>${label}</h4><span class="studio-plot-count">${list.length}</span></header>
   <div class="studio-plot-dropzone" data-plot-dropzone="${stage}">${list.map((raw,index)=>{
   const x=typeof raw==='string'?{text:raw,id:'',stage}:raw;
   const prevStage=stageIdx>0?stages[stageIdx-1][0]:'';
   const nextStage=stageIdx<stages.length-1?stages[stageIdx+1][0]:'';
   return `<article class="plot-item studio-plot-card" draggable="true" data-plot-card-id="${esc(x.id||'')}" data-plot-card-stage="${stage}" data-plot-card-index="${index}">
    <div class="studio-plot-card-top">
     <span class="studio-drag-grip" title="按住拖拽到其他栏" aria-hidden="true">⋮⋮</span>
     <div class="studio-plot-step-btns">
      ${prevStage?`<button type="button" class="ghost-btn studio-step-btn" data-plot-step="${prevStage}" data-plot-stage="${stage}" data-plot-index="${index}" title="退回「${stages[stageIdx-1][1]}」">←</button>`:''}
      ${nextStage?`<button type="button" class="ghost-btn studio-step-btn" data-plot-step="${nextStage}" data-plot-stage="${stage}" data-plot-index="${index}" title="推进到「${stages[stageIdx+1][1]}」">→</button>`:''}
     </div>
    </div>
    <strong>${esc(x.text)}</strong>${x.stale?'<p class="check-bad">来源已变，需要复核</p>':''}
    <div class="plot-actions">
     <button type="button" class="ghost-btn" data-plot-edit="${safeId(x.id)}" data-plot-stage="${stage}" data-plot-index="${index}">编辑</button>
     <button type="button" class="ghost-btn" data-plot-move="${safeId(x.id)}" data-plot-stage="${stage}" data-plot-index="${index}">状态与原句</button>
     <button type="button" class="ghost-btn studio-plot-ai-btn" data-plot-chat="${stage}" data-plot-index="${index}" title="把这条伏笔带入右侧灵感助手讨论推进或回收方案">✦ 构思</button>
     <button type="button" class="ghost-btn studio-plot-archive-btn" data-plot-archive="${safeId(x.id)}" data-plot-stage="${stage}" data-plot-index="${index}" title="标记完结并归档此伏笔">归档</button>
    </div></article>`;
  }).join('')||`<div class="empty studio-plot-empty">${stage==='setup'?'暂无待埋设伏笔，点右上角「＋ 伏笔」新建':stage==='develop'?'暂无推进中伏笔，可从左侧拖入或点卡片 → 推进':'暂无已回收伏笔，伏笔收束后拖入此栏即可归档'}</div>`}</div></section>`;
 }).join('')}</div>`;
});

registerWorkspaceAction("newPlot",()=>authorPlotForm());

function authorPlotForm(item,stage='setup',index){
 const wrap=authorForm(item?'编辑伏笔':'新增伏笔',`<label>伏笔内容<textarea id="plotText" maxlength="10000" required>${escTextarea(item?.text||'')}</textarea></label>`,async w=>{
  const text=w.querySelector('#plotText').value.trim();if(!text)throw new Error('请填写伏笔内容');
  const field=w.querySelector('#plotText'),close=w.querySelector('[data-close]');
  field.readOnly=true;close.disabled=true;
  try{
   const notice=await savePlotDraft(item,stage,index,stage,text);
   render();toast(notice||'伏笔已经保存');
  }finally{field.readOnly=false;close.disabled=false}
 });
 wrap.dataset.plotForm='';
}

async function authorPlotLifecycle(item){
 if(!item?.id){await syncBackend();render();return toast('伏笔身份已经保存，请再打开状态')}
 const scope=currentWorkspace(),current=currentNavigation();
 const expectedPlot={id:item.id,stage:item.stage,text:item.text};
 let links=[];
 try{
  const result=await authorJSON('/api/story/foreshadow-links',{
   headers:{'X-Moyu-Project':scope.owner,'X-Moyu-Branch':scope.branch}
  });
  if(!current())return;
  links=(result.links||result.foreshadowing||result||[]).filter?.(row=>row.plot_id===item.id)||[];
 }catch(error){if(current())toast(`伏笔来源读取失败：${error.message}`);return}
 let confirmedStage='',unconfirmed=false;
 const kindLabels={plant:'埋下',develop:'推进',payoff:'回收'};
 const wrap=authorForm('伏笔状态与原句',`<p class="modal-help">${esc(item.text)}</p>
 ${links.map(link=>`<p class="plot-evidence">${kindLabels[link.kind]} · ${esc(link.chapter_title||'')} · ${link.stale?'原句需复核':'已保存'} <button type="button" class="ghost-btn" data-plot-source="${safeId(link.id)}" ${!link.source_quote||link.stale||!link.chapter_id||link.source_chapter_id!==link.chapter_id?'disabled':''}>原句</button></p>`).join('')}
 <label>来源记录<select id="plotEvidenceLink"><option value="">新增来源记录</option>
 ${links.map(link=>`<option value="${safeId(link.id)}">${kindLabels[link.kind]} · ${esc(link.chapter_title||'未绑定章节')} · ${link.stale?'原句需复核':'已保存'}</option>`).join('')}</select></label>
 <label>阶段<select id="plotStage">${[['setup','埋下'],['develop','推进'],['payoff','回收']].map(([value,label])=>`<option value="${value}" ${item.stage===value?'selected':''}>${label}</option>`).join('')}</select></label>
 <label>发生章节<select id="plotSourceChapter">${storyChapterOptions(activeChapter)}</select></label>
 <label>正文原句<textarea id="plotSourceQuote" required>${escTextarea(savedSelection?.chapter_id===activeChapter?savedSelection.body.slice(savedSelection.start,savedSelection.end):'')}</textarea></label>
 <label>说明<textarea id="plotSourceNote"></textarea></label>`,async w=>{
  const valid=()=>current()&&w.isConnected;
  if(!valid())throw new Error('已离开原作品或页面，请重新打开伏笔');
  if(unconfirmed)throw new Error('来源保存结果未确认，请关闭后重新核对');
  if(!confirmedStage){
   const stage=w.querySelector('#plotStage').value,id=w.querySelector('#plotSourceChapter').value;
   const quote=w.querySelector('#plotSourceQuote').value,note=w.querySelector('#plotSourceNote').value;
   const linkId=w.querySelector('#plotEvidenceLink').value;
   const original=links.find(row=>row.id===linkId);
   if(linkId&&!original)throw new Error('来源记录已变化，请重新核对');
   if(!id||!quote.trim())throw new Error('请选发生章节，并填写正文中的原句');
   const data=await foreshadowSourcePayload({plot_id:item.id,chapter_id:id,
    expected_plot:expectedPlot,expected_story:original,
    kind:{setup:'plant',develop:'develop',payoff:'payoff'}[stage],note},quote);
   const unchanged=()=>valid()&&stage===w.querySelector('#plotStage').value&&id===w.querySelector('#plotSourceChapter').value&&
    quote===w.querySelector('#plotSourceQuote').value&&note===w.querySelector('#plotSourceNote').value&&
    linkId===w.querySelector('#plotEvidenceLink').value;
   if(!unchanged())throw new Error('原句、表单或作品已变化，请重新核对');
   try{
    await durableOperation(linkId?`/api/story/foreshadow-links/${encodeURIComponent(linkId)}`:'/api/story/foreshadow-links',
     linkId?'PATCH':'POST',data,unchanged,()=>{
      // 第一笔已确认。第二笔失败时只补存阶段，避免再次新增同一来源。
      confirmedStage=stage;
      authorLockCommittedForm(w);
      w.querySelector('[type="submit"]').textContent='重试保存阶段';
     },()=>lockSource(true));
   }catch(error){
    if(!confirmedStage)lockSource(false);
    else close.disabled=false;
    if(!confirmedStage&&error.receiptUnknown&&!linkId){
     // 新增来源的回执不明，继续重试可能写入相同记录。
     unconfirmed=true;
     w.querySelector('[type="submit"]').hidden=true;
     w.querySelector('[data-close]').textContent='关闭并核对';
     throw new Error('来源保存结果未确认，请复制需要保留的文字，关闭后重新打开核对来源记录。');
    }
    throw error;
   }
  }
  close.disabled=true;
  try{
   await durableOperation(`/api/plot/${encodeURIComponent(item.id)}`,'PATCH',{stage:confirmedStage,expected_plot:expectedPlot},valid);
  }catch(error){throw new Error(`来源已保存，阶段未确认。${error.message}`)}
  finally{close.disabled=false}
  if(!valid())return;
  invalidateStory();render();toast('伏笔阶段和来源已经保存');
 },'确认阶段与原句');
 wrap.dataset.plotForm='';
 const selection=wrap.querySelector('#plotEvidenceLink'),stage=wrap.querySelector('#plotStage');
 const chapterInput=wrap.querySelector('#plotSourceChapter'),quote=wrap.querySelector('#plotSourceQuote');
 const note=wrap.querySelector('#plotSourceNote'),close=wrap.querySelector('[data-close]');
 const lockSource=locked=>{
  for(const field of [selection,stage,chapterInput,quote,note,close])field.disabled=locked;
  for(const button of wrap.querySelectorAll('[data-plot-source]'))button.inert=locked;
 };
 const hasEdits=()=>quote.value!==quote.defaultValue||note.value!==note.defaultValue;
 wrap.querySelectorAll('[data-plot-source]').forEach(button=>button.onclick=()=>{
  if(!current()||!wrap.isConnected)return;
  if(hasEdits()&&!confirm('查看原句会关闭当前窗口，放弃未保存的原句和说明吗？'))return;
  authorJumpToEvidence(links.find(link=>link.id===button.dataset.plotSource),wrap);
 });
 // 章节和阶段联动时，代填的原句与说明始终来自同一条记录。
 // 手输内容可以带到新的来源。覆盖它之前须由作者明确确认，取消则原样还原。
 const picked=quote.value;
 let previous={link:'',stage:stage.value,chapter:chapterInput.value};
 const choose=(link,explicit=false)=>{
  const id=link?.id||'',changing=id!==previous.link;
  if(explicit&&!changing)return;
  if(changing&&hasEdits()&&(link||explicit)&&!confirm('切换来源会放弃刚填写的原句和说明，继续切换吗？')){
   selection.value=previous.link;stage.value=previous.stage;chapterInput.value=previous.chapter;
   return;
  }
  selection.value=id;
  if(link&&explicit){
   stage.value={plant:'setup',develop:'develop',payoff:'payoff'}[link.kind];
   chapterInput.value=link.chapter_id||'';
  }
  if(changing||!link){
   const newQuote=chapterInput.value===activeChapter?picked:'';
   if(link||explicit||quote.value===quote.defaultValue){
    quote.defaultValue=link?link.source_quote||'':newQuote;
    quote.value=quote.defaultValue;
   }
   if(link||explicit||note.value===note.defaultValue){
    note.defaultValue=link?.note||'';
    note.value=note.defaultValue;
   }
  }
  previous={link:id,stage:stage.value,chapter:chapterInput.value};
 };
 const chooseExisting=()=>{
  const kind={setup:'plant',develop:'develop',payoff:'payoff'}[stage.value];
  const matches=links.filter(link=>link.kind===kind&&link.chapter_id===chapterInput.value);
  const stale=matches.filter(link=>link.stale);
  choose(matches.length===1?matches[0]:stale.length===1?stale[0]:null);
 };
 stage.onchange=chapterInput.onchange=chooseExisting;
 selection.onchange=()=>choose(links.find(row=>row.id===selection.value),true);
 chooseExisting();
 for(const option of selection.options)option.defaultSelected=option.selected;
}

let authorPlotBusy=false;

function authorResetPlotState(){
 authorPlotBusy=false;
}

const authorPlotStageLabels={setup:'埋下线索',develop:'推进中',payoff:'已回收'};

async function authorMovePlotStage(fromStage,fromIndex,toStage){
 if(authorPlotBusy||!fromStage||!toStage||fromStage===toStage)return;
 const list=state.plot?.[fromStage];
 if(!Array.isArray(list)||fromIndex<0||fromIndex>=list.length)return;
 const raw=list[fromIndex];
 const item=typeof raw==='string'?{id:'',text:raw,stage:fromStage}:raw;
 if(!item?.text)return;
 const scope=currentWorkspace();
 authorPlotBusy=scope;
 try{
  const notice=await savePlotDraft(item,fromStage,fromIndex,toStage,item.text);
  render();
  toast(notice||`已移至「${authorPlotStageLabels[toStage]||toStage}」`);
 }catch(error){
  if(isCurrentWorkspace(scope))toast(`伏笔移动未完成：${error.message}`);
 }finally{
  if(authorPlotBusy===scope)authorPlotBusy=false;
 }
}

async function authorArchivePlotItem(stage,index){
 if(authorPlotBusy)return;
 const list=state.plot?.[stage];
 if(!Array.isArray(list)||index<0||index>=list.length)return;
 const raw=list[index];
 const item=typeof raw==='string'?{id:'',text:raw,stage}:raw;
 if(!confirm(`确认归档这条伏笔吗？\n\n${String(item.text||'').slice(0,120)}\n\n归档后将从看板隐藏，正文与历史记录保留。`))return;
 const scope=currentWorkspace();authorPlotBusy=scope;
 try{
  if(item.id&&backendOnline){
   await durableOperation(`/api/plot/${encodeURIComponent(item.id)}`,'DELETE',{
    reason:'author archived from plot kanban',expected_plot:{id:item.id,stage,text:item.text}});
   if(!isCurrentWorkspace(scope))return;
   invalidateStory();
  }else{
   list.splice(index,1);
   save();
   if(backendOnline)await syncBackend();
  }
  if(!isCurrentWorkspace(scope))return;
  render();
  toast('伏笔已归档');
 }catch(error){
  if(isCurrentWorkspace(scope))toast(`伏笔归档失败：${error.message}`);
 }finally{
  if(authorPlotBusy===scope)authorPlotBusy=false;
 }
}

function authorBindPlotKanban(){
 const filter=document.querySelector('#studioPlotFilter');
 if(filter){
  filter.oninput=()=>{
   const q=filter.value.trim().toLocaleLowerCase();
   document.querySelectorAll('.studio-plot-card').forEach(card=>{
    card.hidden=!!q&&!card.textContent.toLocaleLowerCase().includes(q);
   });
  };
  if(filter.value)filter.oninput();
 }
 document.querySelectorAll('[data-plot-step]').forEach(btn=>btn.onclick=()=>{
  authorMovePlotStage(btn.dataset.plotStage,Number(btn.dataset.plotIndex),btn.dataset.plotStep);
 });
 document.querySelectorAll('[data-plot-archive]').forEach(btn=>btn.onclick=()=>{
  authorArchivePlotItem(btn.dataset.plotStage,Number(btn.dataset.plotIndex));
 });
 document.querySelectorAll('[data-plot-chat]').forEach(btn=>btn.onclick=()=>{
  const stage=btn.dataset.plotChat,index=Number(btn.dataset.plotIndex);
  const raw=state.plot?.[stage]?.[index];
  const text=typeof raw==='string'?raw:raw?.text;
  if(!text)return;
  const label=authorPlotStageLabels[stage]||stage;
  const prompt=`请结合当前作品资料与前文进度，帮我围绕这条处于「${label}」阶段的伏笔给出 2 个具体的推进或回收构思（先讨论思路与反转代价，不要直接改写正文）：\n【伏笔】${text}`;
  if(globalThis.MoyuAgentChat?.fillDraft?.(prompt,{replace:false}))toast('已将伏笔带入右侧灵感助手');
  else toast('灵感助手暂不可用');
 });
 let dragging=null;
 document.querySelectorAll('.studio-plot-card').forEach(card=>{
  card.addEventListener('dragstart',event=>{
   dragging={stage:card.dataset.plotCardStage,index:Number(card.dataset.plotCardIndex)};
   card.classList.add('is-dragging');
   try{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',JSON.stringify(dragging))}catch{}
  });
  card.addEventListener('dragend',()=>{
   card.classList.remove('is-dragging');
   document.querySelectorAll('.studio-plot-col.is-drop-target').forEach(col=>col.classList.remove('is-drop-target'));
   dragging=null;
  });
 });
 document.querySelectorAll('[data-plot-col]').forEach(col=>{
  const targetStage=col.dataset.plotCol;
  col.addEventListener('dragover',event=>{
   if(!dragging||dragging.stage===targetStage)return;
   event.preventDefault();
   try{event.dataTransfer.dropEffect='move'}catch{}
   col.classList.add('is-drop-target');
  });
  col.addEventListener('dragleave',event=>{
   if(!col.contains(event.relatedTarget))col.classList.remove('is-drop-target');
  });
  col.addEventListener('drop',event=>{
   event.preventDefault();
   col.classList.remove('is-drop-target');
   let payload=dragging;
   if(!payload){try{payload=JSON.parse(event.dataTransfer.getData('text/plain')||'null')}catch{}}
   if(!payload||payload.stage===targetStage)return;
   authorMovePlotStage(payload.stage,Number(payload.index),targetStage);
  });
 });
}
