'use strict';

// 记忆中枢与详情。

let authorChainModalClose=null;
registerWorkspaceExitCheck('wiki-note',()=>!!document.querySelector('.studio-chain-backdrop[data-note-pending]'));

// 先写“【人物】姓名”后建卡的旧候选只能由作者手动确认，已有身份不能改绑。
function authorUnlinkedTag(m){
 if(m.entity_id||m.stale||m.status!=='candidate'||!m.name||m.key!==m.type+':'+m.name)return false;
 const tag=/^(?:【|\[)(人物|物品|地点|伏笔|剧情)(?:】|\])\s*([^\n，。]+)$/.exec(m.source_quote||'');
 return tag&&tag[1]===m.type&&tag[2].trim()===m.name;
}

registerWorkspaceView("memory",()=>`${authorPageHead('记忆中枢','<button class="primary-btn" data-action="chapterAnalysis">提取当前章记忆</button>')}
 <div class="record-grid memory-grid">${state.memory.map(m=>`<article class="record-card memory-card">
 <span class="record-tag">${esc(m.type)} · ${esc(memoryStatusLabel(m.status,m.stale))}</span><h4>${esc(m.name)}</h4>
 <p>${esc(m.note||'')}</p><blockquote class="memory-source-quote">${esc(m.source_quote||'无可定位原句')}</blockquote>
 <small>${esc(m.source||chapter(m.source_chapter_id)?.title||'来源章节')} · ${esc(memorySpanText(m))}</small>
 <div class="memory-actions"><button class="ghost-btn" data-memory-evidence="${safeId(m.id)}">证据详情</button>
 <button class="ghost-btn" data-memory-source="${safeId(m.id)}">定位原句</button><button class="ghost-btn" data-memory-reanchor="${safeId(m.id)}">重新定位</button>
 <button class="ghost-btn" data-memory="${safeId(m.id)}" ${['已确认','accepted'].includes(m.status)&&!m.stale?'disabled':''}>${authorUnlinkedTag(m)?'关联同名卡并确认':'确认'}</button>
 <button class="ghost-btn" data-memory-reject="${safeId(m.id)}">拒绝</button><button class="ghost-btn" data-memory-review="${safeId(m.id)}">重新审查</button></div>
 </article>`).join('')||'<div class="empty">还没有待确认记忆。</div>'}</div>`);

// 进入弹窗、排队和服务写入时都要确认这条记忆仍属于眼前这份稿。
function authorMemoryEdit(id){
 const memory=state.memory.find(m=>m.id===id);
 if(!backendOnline||!memory){toast('请恢复连接并重新打开记忆');return}
 const scope=memoryEvidenceScope(),original=MoyuSync.copy(memory);
 const source=chapter(original.source_chapter_id),revision=source?.revision_id,body=source?.body;
 const current=()=>memoryEvidenceCurrent(scope)&&MoyuSync.equal(state.memory.find(m=>m.id===id),original)&&
  chapter(original.source_chapter_id)?.revision_id===revision&&chapter(original.source_chapter_id)?.body===body;
 const expected={expected_memory:original};
 if(revision)expected.expected_revision_id=revision;
 async function save(method,change,notice){
  if(!current())return;
  const path=`${API_BASE}/memory/${encodeURIComponent(id)}`+(method==='POST'?'/reanchor':'');
  // 记忆列表会在回执后重绘，先阻止同一列表打开第二个会被重绘关闭的输入框。
  const buttons=document.querySelectorAll('.memory-grid .memory-actions button:enabled');
  buttons.forEach(button=>button.disabled=true);
  try{
   const receipt=await durableOperation(path,method,{...change,...expected},current);
   if(!memoryEvidenceCurrent(scope))return;
   const latest=state.memory.find(m=>m.id===id);
   const status=change.status==='accepted'?'已确认':change.status==='rejected'?'已拒绝':'candidate';
   const matches=receipt?.id===id&&latest?.status===status&&receipt.status===status&&
    latest.source_span_id===receipt.source_span_id&&
    (!change.bind_tag_entity_id||latest.entity_id===change.bind_tag_entity_id)&&
    (method!=='POST'||!latest.stale&&Object.keys(change).every(key=>latest[key]===change[key]));
   render();
   toast(matches?notice:'记忆回执与当前记录不一致，已重新读取，请核对后再操作。');
  }catch(error){
   if(!memoryEvidenceCurrent(scope))return;
   if(error.memoryChanged)render();
   toast(`记忆未能更新：${error.message}`);
  }finally{buttons.forEach(button=>{if(button.isConnected)button.disabled=false})}
 }
 return {original,source,current,save};
}

async function reanchorMemory(id){
 const edit=authorMemoryEdit(id);
 if(!edit)return;
 const {original,source,current,save}=edit;
 if(!source?.revision_id||!source.body)return toast('来源章节已移除或没有正文，请先核对原稿');
 const range=await requestText(`请填写《${source.title||'来源章节'}》当前版本中的一段原文。`,
  original.source_quote||'',{title:'重新定位原文',current,
   prepare:(dialog,input)=>authorQuotePicker(dialog,input,source.body)});
 if(!range||!current())return;
 await save('POST',{source_chapter_id:source.id,...range},'已定位原句，请核对后确认记忆');
}

async function decideMemory(id,status){
 const edit=authorMemoryEdit(id);
 if(!edit)return;
 const {original,source,current,save}=edit;
 const change={status,reason:''};
 if(status==='accepted'){
  if(!original.source_quote?.trim()||!source?.revision_id||original.stale)
   return toast('请先点“重新定位”，核对当前稿的原句');
  if(authorUnlinkedTag(original)){
   const cards=state.records.filter(r=>r.type===original.type&&r.name===original.name);
   if(cards.length!==1)return toast(cards.length?'有多张同类同名设定卡，请先区分后再确认':'请先创建一张同类同名设定卡');
   change.bind_tag_entity_id=cards[0].id;
  }else if(!original.entity_id||!state.records.some(r=>r.id===original.entity_id&&r.type===original.type))
   return toast('请先核对这条记忆关联的设定卡');
 }else if(status==='rejected'){
  const value=await requestText('可选：为什么拒绝这条记忆？','',{title:'拒绝记忆',current,
   prepare(dialog,input){
    const submit=dialog.querySelector('[data-text-submit]'),hint=document.createElement('p');
    hint.className='form-error';hint.setAttribute('role','status');input.after(hint);
    function validate(){
     const tooLong=input.value.length>4000||Array.from(input.value).length>2000;
     submit.disabled=tooLong;
     hint.textContent=tooLong?'理由不能超过 2000 个字符，请缩短后再确认。':'';
     if(!tooLong)return input.value;
    }
    input.addEventListener('input',validate);return validate;
   }});
  if(value===null||!current())return;
  change.reason=value;
 }
 await save('PATCH',change,status==='accepted'?'记忆已确认':status==='rejected'?'记忆已拒绝':'记忆已标记为待确认');
}

function authorBindMemoryActions(){
 const grid=document.querySelector('.memory-grid');
 if(!grid)return;
 grid.onclick=event=>{
  const button=event.target.closest('button');
  if(!button||button.disabled)return;
  const d=button.dataset;
  if(d.memorySource)authorJumpToEvidence(state.memory.find(m=>m.id===d.memorySource));
  else if(d.memoryEvidence)void showMemoryEvidence(d.memoryEvidence);
  else if(d.memoryReanchor)void reanchorMemory(d.memoryReanchor);
  else if(d.memoryReject)void decideMemory(d.memoryReject,'rejected');
  else if(d.memoryReview)void decideMemory(d.memoryReview,'candidate');
  else if(d.memory)void decideMemory(d.memory,'accepted');
 };
}

/* ========== 墨屿长篇记忆中枢 + 本章世界账本沉淀卡 ========== */
var authorChainBadgeKey='';

var authorChainBadgeSeq=0;

var authorChainGraphCache=null;

function authorResetMemoryGraph(){
 authorChainGraphCache=null;authorChainBadgeKey='';++authorChainBadgeSeq;
}

function authorAcceptChainGraph(graph){authorChainGraphCache=graph}

async function authorRefreshTopChainBadge(force=false){
 const btn=document.querySelector('#topChainMemoryBtn');
 const statsEl=document.querySelector('#topChainMemoryStats');
 if(!btn||!statsEl||!backendOnline||location.protocol==='file:'||authorIsHubMode())return;
 const pid=String(requestedProject||state?.project?.id||'');
 const cid=String(activeChapter||chapter()?.id||'');
 const key=`${pid}::${state?.branch_id||'main'}::${cid}`;
 if(!force&&key===authorChainBadgeKey&&authorChainGraphCache)return;
 authorChainBadgeKey=key;
 const seq=++authorChainBadgeSeq;
 try{
  const qs=cid?`?chapter_id=${encodeURIComponent(cid)}`:'';
  const data=await authorJSON('/api/studio/wiki/graph'+qs,{headers:{'X-Moyu-Project':pid,'X-Moyu-Branch':state?.branch_id||'main'}});
  if(seq!==authorChainBadgeSeq)return;
  if(data&&Array.isArray(data.nodes)){
   authorChainGraphCache=data;
   const st=data.stats||{};
   statsEl.textContent=`${Number(st.total_nodes||0)}节点·${Number(st.total_edges||0)}双链`;
   btn.title=`墨屿记忆中枢（共 ${st.total_nodes||0} 节点 · ${st.total_edges||0} 双链 · 本章激活 ${st.active_chain_count||0} 节点 · ⌘K 随时打开）`;
  }
 }catch{}
}

async function authorOpenChainMemoryModal({initialNodeId='',initialMode='graph'}={}){
 if(!backendOnline||location.protocol==='file:')return toast('请先连接本机服务后再打开记忆中枢');
 if(authorChainModalClose&&!authorChainModalClose())return;
 document.querySelector('.studio-chain-backdrop')?.remove();
 const wrap=document.createElement('div');
 wrap.className='modal-backdrop studio-chain-backdrop';
 const scope=currentWorkspace(),{owner:pid,branch:bid}=scope;
 const headers={'X-Moyu-Project':pid,'X-Moyu-Branch':bid};
 // 等本书本版本读回后再开放编辑，避免在新窗口沿用上一次的笔记。
 let graph={nodes:[],edges:[],stats:{}};
 let selectedId=initialNodeId||'';
 let centerMode=initialMode==='graph'?'graph':'note'; // 'note' | 'graph'
 let editMode=false;
 let filterType='all';
 let searchQ='';
 let historyStack=[];
 let loading=true;
 let saving=false;
 let draftNote=null;
 let errorMsg='';
 let activeGraphInst=null;
 let fetchSeq=0,retired=false,loadFailed=false;
 let initialFields='',clientNoteId='';
 const alive=()=>!retired&&wrap.isConnected&&isCurrentWorkspace(scope);
 const destroyGraph=()=>{if(activeGraphInst){try{activeGraphInst.destroy()}catch{}activeGraphInst=null}};
 const fields=()=>({
  title:wrap.querySelector('#wikiEditTitle').value,
  type:wrap.querySelector('#wikiEditType').value,
  aliases:wrap.querySelector('#wikiEditAliases').value,
  markdown_body:wrap.querySelector('#wikiEditBody').value,
  pinned:wrap.querySelector('#wikiEditPinned').checked
 });
 const dirty=()=>editMode&&!!initialFields&&JSON.stringify(fields())!==initialFields;
 const track=()=>wrap.toggleAttribute('data-note-pending',saving||dirty());
 const notice=message=>{
  errorMsg=message;
  const box=wrap.querySelector('[data-wiki-status]');
  if(box){box.hidden=!message;box.textContent=message}
 };
 const canLeave=()=>{
  if(saving){toast('正在保存笔记，请稍后再试');return false}
  return !dirty()||confirm('这篇双链笔记有未保存的修改。确定放弃这些修改吗？');
 };
 const close=()=>{
  if(!canLeave())return false;
  destroyGraph();
  document.removeEventListener('keydown',onEsc);
  if(authorChainModalClose===closeForScope)authorChainModalClose=null;
  wrap.remove();return true;
 };
 // 切书时关闭干净的窗口。有输入时保留只读副本供复制，切回原书也不能提交旧表单。
 const closeForScope=(mode)=>{
  if(mode!=='scope'||(!dirty()&&!saving))return close();
  retired=true;saving=false;
  destroyGraph();
  for(const field of wrap.querySelectorAll('input,textarea,button,select')){
   if(field.matches('[data-wiki-close]'))continue;
   if(field.matches('textarea,input:not([type="checkbox"])'))field.readOnly=true;
   else field.disabled=true;
  }
  notice('作品或版本已切换。请复制未保存的文字，再回原作品重新打开并核对。');
  track();return false;
 };
 wrap.addEventListener('input',track);
 wrap.addEventListener('change',track);
 const onEsc=e=>{
  if(e.key!=='Escape'||saving)return;
  if(centerMode==='graph'&&activeGraphInst?.handleEscape?.())return;
  close();
 };
 authorChainModalClose=closeForScope;
 document.addEventListener('keydown',onEsc);

 const getNode=id=>(graph.nodes||[]).find(n=>n.id===id)||null;
 const selectNode=(id,{pushHistory=true,openEdit=false}={})=>{
  if(!alive()||!canLeave())return false;
  if(pushHistory&&selectedId&&selectedId!==id)historyStack.push(selectedId);
  if(!pushHistory)historyStack.pop();
  errorMsg='';
  selectedId=id;
  draftNote=null;
  editMode=openEdit;
  if(centerMode==='graph'&&openEdit)centerMode='note';
  renderChain();return true;
 };

 async function fetchGraph(silent=false){
  const seq=++fetchSeq;
  if(!silent){loading=true;renderChain()}
  try{
   const cid=chapter()?.id||'';
   const qs=cid?`?chapter_id=${encodeURIComponent(cid)}`:'';
   const res=await authorJSON('/api/studio/wiki/graph'+qs,{headers});
   if(seq!==fetchSeq||!alive())return;
   if(!Array.isArray(res?.nodes)||!Array.isArray(res.edges))throw new Error('未能读到完整图谱，请重试。');
   graph=res;loadFailed=false;
   authorChainGraphCache=graph;
   if(!selectedId||!getNode(selectedId)){
    const firstActive=(graph.nodes||[]).find(n=>n.in_active_chain&&n.source_kind!=='chapter')||(graph.nodes||[])[0];
    selectedId=firstActive?firstActive.id:'';
   }
   loading=false;errorMsg='';
   renderChain();
   void authorRefreshTopChainBadge(true);
  }catch(err){
   if(seq!==fetchSeq||!alive())return;
   loading=false;loadFailed=true;errorMsg=err.message||'读取记忆中枢图谱失败';
   renderChain();
  }
 }

 // 只有来源、笔记、当前图谱和提交内容都能核对，才结束编辑。
 function checkedReceipt(res,node,payload){
  const note=res?.note;
  const id=node?.id||`note:${payload.client_note_id}`;
  const matches=Array.isArray(res?.graph?.nodes)?res.graph.nodes.filter(n=>n?.id===id):[];
  const keys=['note_revision','note_id','source_kind','source_id','title','type','aliases','pinned','markdown_body'];
  const consistent=matches.length===1&&note?.id===id&&keys.every(key=>MoyuSync.equal(matches[0][key],note[key]));
  const expected=payload.note_id||payload.client_note_id;
  const identity=payload.source_entity_id?
   note?.source_kind==='entity'&&note.source_id===payload.source_entity_id:note?.source_kind==='custom_note';
  const content=payload.pin_only||note?.markdown_body===payload.markdown_body&&(
   payload.source_entity_id||note?.title===payload.title&&note.type===payload.type&&MoyuSync.equal(note.aliases,payload.aliases));
  if(res?.ok!==true||!consistent||!identity||!content||!note?.note_revision||!note.note_id||
     (expected&&note.note_id!==expected)||note.pinned!==payload.pinned||!Array.isArray(res.graph.edges)){
   throw new Error('未能核对笔记的保存结果，请先检查已保存内容再重试。');
  }
  return note;
 }
 function noteIdentity(node){
  if(!node?.note_revision)throw new Error('此笔记缺少版本记录，请重新打开。');
  return {note_id:node.note_id||'',source_entity_id:node.source_kind==='entity'?node.source_id:'',
   expected_note_revision:node.note_revision};
 }
 async function writeNote(node,payload){
  const path='/api/studio/wiki/note';
  const res=payload.source_entity_id&&!payload.pin_only?
   await durableOperation(path,'POST',payload,alive):
   await authorJSON(path,{method:'POST',headers,body:JSON.stringify(payload)});
  if(!alive())return;
  const note=checkedReceipt(res,node,payload);
  graph=res.graph;authorChainGraphCache=graph;
  void authorRefreshTopChainBadge(true);
  return note;
 }
 async function toggleNodePin(node){
  if(!alive()||saving||!node?.editable||node.source_kind==='unresolved')return;
  saving=true;track();
  try{
   const note=await writeNote(node,{...noteIdentity(node),pin_only:true,pinned:!node.pinned});
   if(!note)return;
   if(activeGraphInst&&!pinMemoryNotice(graph?.stats?.pin_capacity,true)&&!wrap.querySelector('[data-wiki-pin-notice]'))activeGraphInst.updateGraph(graph,selectedId);
   else renderChain();
   toast(note.pinned?`已将 [[${node.title}]] 设为 AI 常驻记忆 📌`:`已取消 [[${node.title}]] 的常驻记忆`);
  }catch(err){if(alive())notice(`操作失败：${err.message}`)}
  finally{saving=false;if(alive())track()}
 }

 function notePayload(cur,values){
  const linked=cur.source_kind==='entity',limit=linked?20000:24000;
  // 只改常驻标记时，旧笔记正文可能与全书设定卡不同，不能顺带覆盖说明。
  const original=JSON.parse(initialFields);
  if(cur.id&&Object.keys(original).every(key=>key==='pinned'||original[key]===values[key]))
   return {...noteIdentity(cur),pin_only:true,pinned:values.pinned};
  if(Array.from(values.markdown_body).length>limit)
   throw new Error(`正文不能超过 ${limit} 个字符，请缩短后保存。`);
  const identity=cur.id?noteIdentity(cur):{client_note_id:clientNoteId};
  const body={...identity,markdown_body:values.markdown_body,pinned:values.pinned};
  if(linked)return body;
  const title=values.title.trim();
  if(!title||Array.from(title).length>80)throw new Error('笔记标题需填写 1 到 80 个字符。');
  const aliases=[...new Set(values.aliases.split(/[,，、]+/).map(s=>s.trim()).filter(Boolean))];
  if(aliases.length>12||aliases.some(a=>Array.from(a).length>32))
   throw new Error('别名最多 12 个，每个不能超过 32 个字符。');
  return {...body,title,type:values.type,aliases};
 }
 async function saveCurrentNote(){
  if(!alive()||saving||!editMode)return;
  const cur=draftNote||getNode(selectedId);
  const sent=fields(),button=wrap.querySelector('[data-wiki-save]');
  try{
   const payload=notePayload(cur,sent);
   saving=true;button.disabled=true;track();notice('');
   const note=await writeNote(cur,payload);
   if(!note)return;
   selectedId=note.id;draftNote=null;
   initialFields=JSON.stringify(sent);
   if(dirty()){
    notice('已保存上次提交。后续输入仍保留在这里，请再保存一次。');
    return;
   }
   editMode=false;renderChain();
   toast(`已保存双链笔记 [[${note.title}]]`);
  }catch(err){if(alive())notice(err.message||'保存失败，请核对内容后重试')}
  finally{
   saving=false;
   if(alive()){button.disabled=false;track()}
  }
 }

 async function exportVaultZip(){
  if(!alive()||saving||dirty())return toast('请先保存双链笔记再导出。');
  try{
   toast('正在打包记忆中枢库（.md 双链笔记 / .canvas 图谱 / .base 总表）…');
   const res=await authorJSON('/api/studio/wiki/export-vault',{method:'POST',headers,body:'{}'});
   if(!alive())return;
   if(!res?.data_base64)throw new Error('导出返回为空');
   const bin=atob(res.data_base64);
   const bytes=new Uint8Array(bin.length);
   for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
   const blob=new Blob([bytes],{type:'application/zip'});
   const url=URL.createObjectURL(blob);
   const a=document.createElement('a');a.href=url;a.download=res.filename||'墨屿记忆中枢库.zip';
   document.body.append(a);a.click();a.remove();
   setTimeout(()=>URL.revokeObjectURL(url),60000);
   toast(`已导出记忆中枢库（${res.notes||0} 篇双链笔记 · ${res.links||0} 条连线 · 含 .canvas 图谱与 .base 总表）`);
  }catch(err){if(alive())toast(`导出失败：${err.message}`)}
 }

 function renderChain(){
  destroyGraph();
  const nodes=Array.isArray(graph.nodes)?graph.nodes:[];
  const st=graph.stats||{};
  const nodeByTitle=new Map();
  nodes.forEach(n=>{
   nodeByTitle.set(String(n.title||'').toLowerCase(),n);
   (n.aliases||[]).forEach(al=>nodeByTitle.set(String(al||'').toLowerCase(),n));
  });
  const cur=draftNote||getNode(selectedId);
  const filterTabs=[
   ['all',`全部 (${nodes.length})`],
   ['online',`🔥 本章关联 (${st.active_chain_count||0})`],
   ['pinned',`📌 常驻 (${st.pinned_count||0})`],
   ['人物','人物'],
   ['world','世界/规则'],
   ['伏笔','伏笔'],
   ['章节','章节']
  ];
  const pinNotice=pinMemoryNotice(st.pin_capacity,true);
  const quickInsertNodes=nodes.filter(n=>n.source_kind!=='chapter'&&n.title!==cur?.title).slice(0,12);
  const isGraphMode=centerMode==='graph';
  const linked=cur?.source_kind==='entity';
  let centerHtml='';
  if(loading){
   centerHtml='<div class="studio-chain-loading">正在构建全书记忆中枢关系图谱…</div>';
  }else if(loadFailed){
   centerHtml='<button type="button" class="ghost-btn" data-wiki-retry>重新读取图谱</button>';
  }else if(isGraphMode){
   centerHtml='<div id="studioObsGraphHost" class="studio-obs-host"></div>';
  }else if(cur){
   const stateEntries=Object.entries(cur.states||{});
   const propEntries=Object.entries(cur.properties||{}).filter(([k])=>!['aliases','tags','type'].includes(k));
   centerHtml=`<div class="studio-chain-center-head">
    <div class="studio-chain-breadcrumb">
     ${historyStack.length?'<button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-back>← 返回</button>':''}
     <span class="record-tag">${esc(cur.role_badge||cur.type||'笔记')}</span>
     <h3>${esc(cur.title||'新建双链笔记')}</h3>
     ${cur.in_active_chain?`<span class="studio-chain-online-badge">● 本章记忆候选（${cur.hop>=0?cur.hop:0} 跳关联）</span>`:''}
    </div>
    <div class="studio-chain-note-actions">
     ${cur.source_kind==='chapter'?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-open-chapter="${esc(cur.source_id)}">✍️ 跳到本章正文</button>`:''}
     ${cur.editable&&!editMode?'<button type="button" class="primary-btn studio-chain-mini-btn" data-wiki-edit-toggle>✏️ 编辑双链</button>':''}
     ${editMode?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-edit-cancel>取消</button><button type="button" class="primary-btn studio-chain-mini-btn" data-wiki-save ${saving?'disabled':''}>💾 保存并刷新双链</button>`:''}
    </div>
   </div>
   ${editMode?`<div class="studio-chain-editor-box">
    ${linked?'<p class="modal-help">修改并保存正文会同时更新这本书各版本共用的设定说明，最多 20,000 字。名称、类型和别名请在设定卡中修改。</p>':''}
    <div class="studio-chain-edit-row">
     <label><span>笔记标题</span><input id="wikiEditTitle" ${linked?'readonly':''} value="${esc(cur.title||'')}" placeholder="例如：玄岳宗禁地规则 / 主角隐藏底牌"></label>
     <label><span>类型</span><select id="wikiEditType" ${linked?'disabled':''}>${(linked?[cur.type]:['人物','世界观','规则','势力','地点','物品','伏笔','事件','章节','笔记']).map(t=>`<option value="${esc(t)}" ${cur.type===t?'selected':''}>${esc(t)}</option>`).join('')}</select></label>
     <label><span>别名（逗号分隔）</span><input id="wikiEditAliases" ${linked?'readonly':''} value="${esc((cur.aliases||[]).join('，'))}" placeholder="如：老祖、黑衣人"></label>
    </div>
    <label class="studio-chain-pin-check"><input type="checkbox" id="wikiEditPinned" ${cur.pinned?'checked':''}><span>📌 常驻记忆（优先带入最多 ${st.pin_capacity?.limit||24} 条，每条正文取前 ${st.pin_capacity?.chars||220} 字。章节范围与模型容量可能进一步限制，实际内容以提示词预览为准。）</span></label>
    ${quickInsertNodes.length?`<div class="studio-chain-insert-bar"><span>快速插入双链：</span>${quickInsertNodes.map(n=>`<button type="button" class="studio-wikilink-chip is-resolved" data-wiki-insert="[[${esc(n.title)}]]">＋ [[${esc(n.title)}]]</button>`).join('')}</div>`:''}
    <textarea id="wikiEditBody" class="studio-chain-textarea" rows="12" placeholder="支持标准 Markdown 双链：用 [[人物或设定名]] 建立双向关联、#标签 分类、> [!warning] 写核心红线…">${escTextarea(cur.markdown_body||'')}</textarea>
   </div>`:`<div class="studio-chain-reader">
    <div class="studio-chain-props-bar">
     ${cur.pinned?'<span class="studio-chain-prop-pill is-pin">📌 常驻记忆（优先带入）</span>':''}
     ${(cur.aliases||[]).length?`<span class="studio-chain-prop-pill">别名：${esc(cur.aliases.join(' / '))}</span>`:''}
     ${stateEntries.map(([k,v])=>`<span class="studio-chain-prop-pill is-state">${esc(k)}：${esc(v)}</span>`).join('')}
     ${propEntries.slice(0,5).map(([k,v])=>`<span class="studio-chain-prop-pill">${esc(k)}：${esc(typeof v==='object'?JSON.stringify(v):String(v))}</span>`).join('')}
     ${(cur.tags||[]).map(t=>`<span class="studio-wiki-tag">#${esc(t)}</span>`).join('')}
    </div>
    <div class="studio-chain-md-view">${authorRenderObsidianMarkdownHtml(cur.markdown_body,nodeByTitle)}</div>
   </div>`}`;
  }else{
   centerHtml='<div class="studio-chain-empty">请从左侧选择一个节点，或点击「＋ 新建双链笔记」。</div>';
  }

  const outlinks=cur?.outlinks||[];
  const backlinks=cur?.backlinks||[];
  const rightHtml=cur?`<div class="studio-chain-side-section">
   <h4>🔗 反向链接 · Backlinks (${backlinks.length})</h4>
   ${backlinks.length?`<ul class="studio-chain-link-list">${backlinks.map(bl=>`<li><button type="button" class="studio-chain-link-item" data-wiki-select="${esc(bl.id)}">
    <div class="studio-chain-link-top"><strong>[[${esc(bl.title)}]]</strong><span class="record-tag">${esc(bl.label||bl.type)}</span></div>
    ${bl.snippet?`<small>${esc(bl.snippet)}</small>`:''}
   </button></li>`).join('')}</ul>`:'<p class="studio-chain-empty-sm">暂无其他笔记或章节链接到此节点。</p>'}
  </div>
  <div class="studio-chain-side-section">
   <h4>↗ 关联出链 · Outlinks (${outlinks.length})</h4>
   ${outlinks.length?`<div class="studio-chain-out-chips">${outlinks.map(ol=>`<button type="button" class="studio-wikilink-chip is-resolved" data-wiki-select="${esc(ol.id)}">[[${esc(ol.title)}]] <small>${esc(ol.label||'')}</small></button>`).join('')}</div>`:'<p class="studio-chain-empty-sm">在笔记里写入 [[其他节点名]] 即可建立双向链接。</p>'}
  </div>`:'<p class="studio-chain-empty-sm">选中任意节点查看它的双向链接脉络。</p>';

  wrap.innerHTML=`<div class="modal studio-chain-modal${isGraphMode?' is-graph-mode':''}" role="dialog" aria-modal="true" aria-label="记忆中枢">
   <div class="studio-chain-topbar">
    <div class="studio-chain-brand">
     <button type="button" class="icon-btn studio-chain-close-left" data-wiki-close title="关闭记忆中枢" aria-label="关闭记忆中枢">×</button>
     <span class="studio-chain-dot"></span>
     <div>
      <h3>🕸 记忆中枢</h3>
      <p>全书 ${st.total_nodes||0} 节点 · ${st.total_edges||0} 条双链 · 语义关系 ${(st.explicit_relation_count||0)+(st.inferred_relation_count||0)} 条 · 本章关联候选 ${st.active_chain_count||0} 节点</p>
     </div>
    </div>
    <div class="studio-chain-top-tools">
     <div class="studio-v34-channel-seg">
      <button type="button" class="studio-v34-chan-btn${isGraphMode?' is-active':''}" data-wiki-mode="graph">🌌 关系图谱</button>
      <button type="button" class="studio-v34-chan-btn${!isGraphMode?' is-active':''}" data-wiki-mode="note">📝 双链笔记</button>
     </div>
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-digest-cur title="从当前章节正文提炼人物状态、关系与伏笔写入记忆中枢">🧠 提炼本章入库</button>
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-new>＋ 新建双链笔记</button>
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-wiki-export title="导出标准 Markdown 记忆库（含 .md 双链笔记 + .canvas 图谱 + .base 总表）">📦 导出记忆库</button>
    </div>
   </div>
   <p class="form-error" data-wiki-status role="alert" style="margin:0 16px" ${errorMsg?'':'hidden'}>${esc(errorMsg)}</p>
   ${pinNotice?`<p class="modal-help" role="status" data-wiki-pin-notice style="margin:4px 16px;overflow-wrap:anywhere;max-height:4.8em;overflow:auto">📌 ${esc(pinNotice)}。常驻区最多 ${st.pin_capacity.limit} 条，实际带入请看提示词预览。</p>`:''}
   <div class="studio-chain-layout${isGraphMode?' is-full-graph':editMode?' is-editing':''}">
    ${isGraphMode?'':`<aside class="studio-chain-left">
     <input id="wikiSearchInput" class="studio-chain-search" type="search" value="${esc(searchQ)}" placeholder="搜人物 / [[双链]] / #标签 / 伏笔…">
     <div class="studio-chain-filters">${filterTabs.map(([k,lb])=>`<button type="button" class="studio-tpl-pill" data-wiki-filter="${k}" aria-pressed="${filterType===k}">${esc(lb)}</button>`).join('')}</div>
     <div class="studio-chain-node-list">${renderNodeListHtml()}</div>
    </aside>`}
    <section class="studio-chain-center${isGraphMode?' is-graph-stage':''}" aria-label="记忆中枢主工作区">${centerHtml}</section>
    ${isGraphMode?'':`<aside class="studio-chain-right">${rightHtml}</aside>`}
   </div>
  </div>`;

  // 筛选和查找只绘制节点列表，不替换当前笔记、输入法选区与保存按钮。
  function renderNodeListHtml(){
   const qNow=searchQ.trim().toLowerCase();
   const list=nodes.filter(n=>{
    if(filterType==='online'&&!n.in_active_chain)return false;
    if(filterType==='pinned'&&!n.pinned)return false;
    if(filterType==='world'&&!['世界观','规则','势力','地点','物品'].includes(n.type))return false;
    if(['人物','伏笔','章节'].includes(filterType)&&n.type!==filterType)return false;
    if(!qNow)return true;
    return String(n.title||'').toLowerCase().includes(qNow)
     ||(n.aliases||[]).some(a=>String(a).toLowerCase().includes(qNow))
     ||(n.tags||[]).some(t=>String(t).toLowerCase().includes(qNow))
     ||String(n.markdown_body||'').toLowerCase().includes(qNow);
   });
   return list.map(n=>`<button type="button" class="studio-chain-node-row${n.id===selectedId&&!draftNote?' is-active':''}" data-wiki-select="${esc(n.id)}">
    <div class="studio-chain-node-row-top">
     <span class="studio-chain-node-name">${n.pinned?'📌 ':''}${esc(n.title)}</span>
     ${n.in_active_chain?'<span class="studio-chain-live-tag" title="当前章的关联候选，实际采用请看提示词预览">关联</span>':''}
    </div>
    <div class="studio-chain-node-row-meta"><span>${esc(n.role_badge||n.type)}</span><span>${n.degree||0} 链接</span></div>
   </button>`).join('')||'<p class="studio-chain-empty-sm">没有匹配的节点</p>';
  }
  if(editMode){
   initialFields=JSON.stringify(fields());
   clientNoteId=cur.id?'':'wn_'+crypto.randomUUID().replaceAll('-','');
  }else{initialFields='';clientNoteId=''}
  track();
  if(loading||loadFailed){
   wrap.querySelectorAll('button:not([data-wiki-close],[data-wiki-retry])').forEach(b=>b.disabled=true);
   wrap.querySelector('[data-wiki-retry]')?.addEventListener('click',()=>void fetchGraph());
  }

  wrap.querySelector('[data-wiki-close]')?.addEventListener('click',close);
  wrap.querySelectorAll('[data-wiki-mode]').forEach(b=>b.onclick=()=>{
   if(b.dataset.wikiMode===centerMode||!canLeave())return;
   centerMode=b.dataset.wikiMode;editMode=false;draftNote=null;errorMsg='';renderChain();
  });
  const searchInp=wrap.querySelector('#wikiSearchInput');
  if(searchInp){
   let composing=false;
   const refreshFilteredList=()=>{
    searchQ=searchInp.value;
    const listHost=wrap.querySelector('.studio-chain-node-list');
    if(listHost){
     listHost.innerHTML=renderNodeListHtml();
     listHost.querySelectorAll('[data-wiki-select]').forEach(b=>b.onclick=()=>selectNode(b.dataset.wikiSelect));
    }
   };
   const filters=wrap.querySelectorAll('[data-wiki-filter]');
   filters.forEach(button=>button.onclick=()=>{
    filterType=button.dataset.wikiFilter;
    filters.forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
    refreshFilteredList();
   });
   searchInp.addEventListener('compositionstart',()=>{composing=true});
   searchInp.addEventListener('compositionend',()=>{composing=false;refreshFilteredList()});
   searchInp.addEventListener('input',()=>{if(!composing)refreshFilteredList()});
  }
  wrap.querySelectorAll('[data-wiki-select]').forEach(b=>b.onclick=()=>selectNode(b.dataset.wikiSelect));
  wrap.querySelector('[data-wiki-back]')?.addEventListener('click',()=>{const prev=historyStack.at(-1);if(prev)selectNode(prev,{pushHistory:false})});
  wrap.querySelector('[data-wiki-edit-toggle]')?.addEventListener('click',()=>{editMode=true;errorMsg='';renderChain()});
  wrap.querySelector('[data-wiki-edit-cancel]')?.addEventListener('click',()=>{if(canLeave()){draftNote=null;editMode=false;errorMsg='';renderChain()}});
  wrap.querySelector('[data-wiki-save]')?.addEventListener('click',saveCurrentNote);
  wrap.querySelector('[data-wiki-export]')?.addEventListener('click',exportVaultZip);
  wrap.querySelector('[data-wiki-digest-cur]')?.addEventListener('click',()=>{if(close())authorOpenWorldLedgerDigestModal({chapterId:chapter()?.id||''})});
  wrap.querySelector('[data-wiki-new]')?.addEventListener('click',()=>{
   if(!alive()||!canLeave())return;
   errorMsg='';
   draftNote={id:'',note_id:'',source_kind:'custom_note',title:'',type:'世界观',aliases:[],tags:[],markdown_body:'## 核心设定\n\n关联节点：\n\n> [!warning] 长篇防跑偏红线\n> ',pinned:true,editable:true,outlinks:[],backlinks:[]};
   centerMode='note';editMode=true;renderChain();
  });
  wrap.querySelectorAll('[data-wiki-insert]').forEach(b=>b.onclick=()=>{
   const ta=wrap.querySelector('#wikiEditBody');if(!ta)return;
   const ins=b.dataset.wikiInsert||'';const s=ta.selectionStart??ta.value.length,e=ta.selectionEnd??ta.value.length;
   ta.value=ta.value.slice(0,s)+ins+ta.value.slice(e);ta.focus();ta.setSelectionRange(s+ins.length,s+ins.length);track();
  });
  wrap.querySelectorAll('[data-wiki-jump-title]').forEach(b=>b.onclick=()=>{
   const t=b.dataset.wikiJumpTitle||'';
   const hit=nodeByTitle.get(t.toLowerCase());
   if(hit){selectNode(hit.id)}
   else{
    if(!canLeave())return;
    errorMsg='';
    draftNote={id:'',note_id:'',source_kind:'custom_note',title:t,type:'笔记',aliases:[],tags:[],markdown_body:`## [[${t}]] 设定与记忆\n\n`,pinned:false,editable:true,outlinks:[],backlinks:[]};
    centerMode='note';editMode=true;renderChain();
   }
  });
  wrap.querySelector('[data-wiki-open-chapter]')?.addEventListener('click',e=>{
   const cid=e.currentTarget.dataset.wikiOpenChapter;
   if(cid&&alive()&&close()){openWorkspaceChapter(cid);render()}
  });

  if(isGraphMode&&!loading&&!loadFailed){
   const host=wrap.querySelector('#studioObsGraphHost');
   if(host){
    activeGraphInst=MoyuStudioObsidianGraph.mount(host,{
     graph,
     initialSelectedId:'',
     initialPreset:'core',
     compact:false,
     onSelectNode:node=>{selectedId=node?node.id:''},
     onOpenNote:node=>{
      if(!alive()||saving)return;
      if(node.source_kind==='unresolved'){
       draftNote={id:'',note_id:'',source_kind:'custom_note',title:node.title,type:'笔记',aliases:[],tags:[],markdown_body:`## [[${node.title}]] 设定与记忆\n\n`,pinned:false,editable:true,outlinks:[],backlinks:[]};
       centerMode='note';editMode=true;renderChain();
      }else{
       selectedId=node.id;centerMode='note';editMode=false;renderChain();
      }
     },
     onOpenChapter:cid=>{
      if(cid&&alive()&&close()){openWorkspaceChapter(cid);render()}
     },
     onTogglePin:toggleNodePin,
     onGraphUpdated:nextG=>{
      if(!alive()||!activeGraphInst)return;
      graph=nextG;authorChainGraphCache=nextG;
      void authorRefreshTopChainBadge(true);
     }
    });
   }
  }
 }

 document.body.append(wrap);
 void fetchGraph();
}

// 手动写入和完章后的自动写入共用稿件保存队列。回执只影响本次确认的字段。
function authorDigestSource(ch){
 return {id:ch.id,body:ch.body,recap:ch.recap||'',hook:ch.hook||'',next_brief:ch.next_brief||''};
}
// 不把空响应当作“提炼完成且没有新内容”。回执应属于请求中的章节。
async function authorRequestChapterDigest(headers,chapterId,body,useAi,{signal}={}){
 const controller=signal?null:new AbortController();
 const timer=controller?setTimeout(()=>controller.abort(),useAi?130000:10000):null;
 try{
  const data=await authorJSON('/api/studio/chapter-auto-digest',{
   method:'POST',headers,signal:signal||controller.signal,
   body:JSON.stringify({chapter_id:chapterId,body,use_ai:useAi})
  });
  if(data?.ok!==true||data.chapter_id!==chapterId||!data.digest||typeof data.digest!=='object'||Array.isArray(data.digest)||
     !['character_states','relationships','timeline_events','foreshadow_updates','new_entities'].every(key=>Array.isArray(data.ledger_updates?.[key]))){
   throw new Error('没有收到本章完整的提炼结果，请重新核对。');
  }
  return data;
 }finally{if(controller)clearTimeout(timer)}
}

// 提交后只报告服务实际确认的内容。提炼到候选条目不代表写入了新记录。
function authorDigestReceipt(response){
 const counts=response?.committed;
 const labels={entities:'新卡',character_states:'状态',relationships:'关系',foreshadow_updates:'伏笔',timeline_events:'事件'};
 if(response?.ok!==true||typeof counts?.digest_saved!=='boolean'||
    !Object.keys(labels).every(key=>Number.isSafeInteger(counts[key])&&counts[key]>=0)){
  throw new Error('记忆同步未确认，请先核对记忆中枢，避免重复写入。');
 }
 const changes=Object.keys(labels).filter(key=>counts[key]>0).map(key=>`${labels[key]} +${counts[key]}`);
 return {changes,savedDigest:counts.digest_saved};
}

function authorManualDigestResult({changes,savedDigest}){
 if(changes.length)return {title:'记忆已写入',summary:`已写入记忆中枢，${changes.join(' · ')}`};
 if(savedDigest)return {title:'交接摘要已保存',summary:'已保存本章交接摘要，记忆中枢没有新增条目。'};
 return {title:'核对完成',summary:'没有新增记忆或需要保存的交接摘要。'};
}

async function authorCommitDigest(payload,source){
 const workspace=currentWorkspace();
 const current=()=>isCurrentWorkspace(workspace)&&chapter(source.id)&&MoyuSync.equal(authorDigestSource(chapter(source.id)),source);
 if(!current())throw new Error('本章正文或交接摘要已修改，请重新提炼并核对。');
 const expected={};
 for(const [key,label,limit] of [['recap','章节回顾',360],['hook','悬念',220],['next_brief','下章承接',300]]){
  const value=String(payload.digest?.[key]||'').trim();
  if(Array.from(value).length>limit)throw new Error(`${label}最多 ${limit} 字，输入内容已保留，请精简后再写入。`);
  if(value)expected[key]=source[key];
 }
 const response=await commitChapterLedger(payload,expected,current);
 if(isCurrentWorkspace(workspace)&&view==='editor')editorSurface.refreshLibrary({keepScroll:true});
 return authorDigestReceipt(response);
}

async function authorAutoCommitChapterMemoryOnFinish({owner,branch,chapterId,chapterTitle='',chapterBody='',prefetched=null}={}){
 if(!backendOnline||location.protocol==='file:'||!chapterId)return;
 const headers={'X-Moyu-Project':owner,'X-Moyu-Branch':branch};
 const workspace=currentWorkspace();
 const sameScope=()=>isCurrentWorkspace(workspace)&&requestedProject===owner&&(state?.branch_id||'main')===branch;
 if(!sameScope())return;
 const actId=`studio-auto-digest-${chapterId}`;
 const reviewAction={label:'补提炼 / 核对',onClick:()=>{
  if(!sameScope()||!chapter(chapterId))return toast('作品或章节已变化，请回原章核对记忆。');
  void authorOpenWorldLedgerDigestModal({chapterId,localFirst:true});
 }};
 const countItems=l=>(l?.character_states?.length||0)+(l?.relationships?.length||0)+(l?.timeline_events?.length||0)+(l?.foreshadow_updates?.length||0)+(l?.new_entities?.length||0);
 try{
  let digest=prefetched?.digest||null;
  let ledger=prefetched?.ledger_updates||null;
  let modelUsed='';
  if(!ledger){
   globalThis.MoyuAgentChat?.upsertActivity?.({
    id:actId,kind:'digest',status:'running',actions:[],model:'',
    title:`🧠 自动提炼记忆 · ${chapterTitle||'已完稿章节'}`,
    summary:'完章后正在后台自动提炼人物状态、关系演变与伏笔推进…'
   });
   // 后台自动提炼和补提炼默认使用本机规则，作者可在核对时另选在线模型。
   const dResp=await authorRequestChapterDigest(headers,chapterId,chapterBody,false);
   if(!sameScope())return;
   digest=dResp?.digest||null;
   ledger=dResp?.ledger_updates||null;
   modelUsed=dResp?.model_used||'';
  }
  const cleanLedger={
   character_states:Array.isArray(ledger?.character_states)?ledger.character_states:[],
   relationships:Array.isArray(ledger?.relationships)?ledger.relationships:[],
   timeline_events:Array.isArray(ledger?.timeline_events)?ledger.timeline_events:[],
   foreshadow_updates:Array.isArray(ledger?.foreshadow_updates)?ledger.foreshadow_updates:[],
   new_entities:Array.isArray(ledger?.new_entities)?ledger.new_entities:[]
  };
  const chNow=chapter(chapterId);
  const missingDigest={};
  if(digest){
   if(!String(chNow?.recap||'').trim()&&digest.recap)missingDigest.recap=digest.recap;
   if(!String(chNow?.hook||'').trim()&&digest.hook)missingDigest.hook=digest.hook;
   if(!String(chNow?.next_brief||'').trim()&&digest.next_brief)missingDigest.next_brief=digest.next_brief;
  }
  const hasMissingDigest=Object.keys(missingDigest).length>0;
  const totalFound=countItems(cleanLedger);
  if(!totalFound&&!hasMissingDigest){
   globalThis.MoyuAgentChat?.removeActivity?.(actId);
   return;
  }
  if(!chNow||chNow.body!==chapterBody)throw new Error('正文已修改，请重新核对本章记忆');
  const commitRes=await authorCommitDigest({
   chapter_id:chapterId,digest:hasMissingDigest?missingDigest:undefined,...cleanLedger
  },authorDigestSource(chNow));
  if(!sameScope())return;
  const {changes,savedDigest}=commitRes;
  if(!changes.length&&!savedDigest){
   globalThis.MoyuAgentChat?.removeActivity?.(actId);
   return;
  }
  if(typeof authorRefreshTopChainBadge==='function')void authorRefreshTopChainBadge(true);
  const summary=changes.length?`已自动写入记忆中枢，${changes.join(' · ')}`:'已自动补齐本章交接摘要';
  const title=changes.length?'完章记忆已自动入库':'交接摘要已补齐';
  globalThis.MoyuAgentChat?.upsertActivity?.({
   id:actId,kind:'digest',status:'done',model:modelUsed,
   title:`${title} · ${chapterTitle||'已完稿章节'}`,summary,actions:[reviewAction]
  });
  toast(`《${chapterTitle||'本章'}》${summary}`);
 }catch{
  if(!sameScope())return;
  const title=`记忆同步未确认 · ${chapterTitle||'已完稿章节'}`;
  globalThis.MoyuAgentChat?.upsertActivity?.({
   id:actId,kind:'digest',status:'error',title,model:'',
   summary:'本章已归档。请先核对记忆中枢，避免重复写入。补提炼默认使用本机规则。',
   actions:[reviewAction]
  });
  toast(`《${chapterTitle||'本章'}》已归档，记忆同步未确认，请到助手核对。`,4000);
 }
}

async function authorRunWorldLedgerDigestInChat({chapterId='',prefetched=null,localFirst=false}={}){
 if(!globalThis.MoyuAgentChat?.upsertActivity)return false;
 if(!backendOnline||location.protocol==='file:'){toast('离线模式下无法同步世界账本');return true}
 const targetCh=chapterId?chapter(chapterId):chapter();
 if(!targetCh){toast('请先选择要提炼记忆的章节');return true}
 const actId='studio-world-digest';
 const digestSource=authorDigestSource(targetCh),workspace=currentWorkspace();
 const pid=requestedProject,bid=state?.branch_id||'main';
 const headers={'X-Moyu-Project':pid,'X-Moyu-Branch':bid};
 let loading=false,loadingUseAi=false,committing=false,errorMsg='',digestDegradedNote='';
 let digest=prefetched?.digest||null;
 let ledger=prefetched?.ledger_updates||{character_states:[],relationships:[],timeline_events:[],foreshadow_updates:[],new_entities:[]};
 let draftDigest={recap:digest?.recap||targetCh.recap||'',hook:digest?.hook||targetCh.hook||'',next_brief:digest?.next_brief||targetCh.next_brief||''};
 let uncheckedKeys=new Set();
 let sourceLabel=prefetched?'本机规则提炼':'';
 let modelUsed='';
 const sameScope=()=>isCurrentWorkspace(workspace);

 function paintDigest(){
  if(!sameScope())return;
  const cs=ledger.character_states||[],rel=ledger.relationships||[],tl=ledger.timeline_events||[],fs=ledger.foreshadow_updates||[],ne=ledger.new_entities||[];
  const totalItems=cs.length+rel.length+tl.length+fs.length+ne.length;
  const chkAttr=(k,i)=>uncheckedKeys.has(`${k}:${i}`)?'':'checked';
  const status=loading||committing?'running':(errorMsg?'error':'done');
  const summary=loading
   ?(loadingUseAi?'正在调用 AI 深度提炼本章人物状态、关系演变与伏笔推进…':'正在提炼本章剧情回顾与人物状态变化…')
   :(committing?'正在写入记忆中枢与世界账本…':(errorMsg||(sourceLabel?`${sourceLabel}（共识别 ${totalItems} 条结构化变化，勾选后一键入库）`:`共识别 ${totalItems} 条结构化变化`)));
  const bodyHtml=loading?'':`
   ${digestDegradedNote?`<p class="studio-feed-ai-summary">${esc(digestDegradedNote)}</p>`:''}
   <textarea class="studio-feed-inline-textarea" data-fd-recap rows="2" placeholder="本章剧情回顾">${escTextarea(draftDigest.recap)}</textarea>
   <input class="studio-feed-inline-input" data-fd-hook value="${esc(draftDigest.hook)}" placeholder="章末悬念钩子">
   <input class="studio-feed-inline-input" data-fd-next value="${esc(draftDigest.next_brief)}" placeholder="下章必须承接">
   ${totalItems?`<div class="studio-feed-inline-list">
    ${cs.map((x,i)=>`<label class="studio-feed-check-item"><input type="checkbox" data-fd-chk="cs:${i}" ${chkAttr('cs',i)}><span>👤 <b>${esc(x.entity_name)}</b> · ${esc(x.attribute)} → ${esc(x.value)}</span></label>`).join('')}
    ${rel.map((x,i)=>`<label class="studio-feed-check-item"><input type="checkbox" data-fd-chk="rel:${i}" ${chkAttr('rel',i)}><span>🔗 ${esc(x.from)} → ${esc(x.to)}（${esc(x.relation_type)}）</span></label>`).join('')}
    ${fs.map((x,i)=>`<label class="studio-feed-check-item"><input type="checkbox" data-fd-chk="fs:${i}" ${chkAttr('fs',i)}><span>🚩 [${esc(x.action)}] ${esc(x.plot_text||x.note)}</span></label>`).join('')}
    ${tl.map((x,i)=>`<label class="studio-feed-check-item"><input type="checkbox" data-fd-chk="tl:${i}" ${chkAttr('tl',i)}><span>⏱ ${esc(x.title)}：${esc(x.summary)}</span></label>`).join('')}
    ${ne.map((x,i)=>`<label class="studio-feed-check-item"><input type="checkbox" data-fd-chk="ne:${i}" ${chkAttr('ne',i)}><span>✨ [${esc(x.kind)}] <b>${esc(x.name)}</b>：${esc(x.description)}</span></label>`).join('')}
   </div>`:''}`;
  const actions=loading||committing?[]:[
   {label:'✓ 写入记忆中枢',primary:true,onClick:()=>{void commitDigest()}},
   {label:'✨ AI 深度提炼',onClick:()=>{void runDigest(true)}}
  ];
  globalThis.MoyuAgentChat.upsertActivity({
   id:actId,kind:'digest',status,attachFinishedTrace:!loading&&loadingUseAi,autoExpand:true,
   title:`🧠 提炼记忆 · ${targetCh.title||'当前章节'}`,
   model:modelUsed,summary,html:bodyHtml,actions,
   onMount:cardEl=>{
    if(loading||committing)cardEl.querySelectorAll('input,textarea').forEach(el=>el.disabled=true);
    // 其它任务重绘卡片时，沿用作者已输入的值和逐项选择。
    for(const [key,selector] of [['recap','[data-fd-recap]'],['hook','[data-fd-hook]'],['next_brief','[data-fd-next]']]){
     const field=cardEl.querySelector(selector);
     if(field)field.value=draftDigest[key]||'';
    }
    for(const box of cardEl.querySelectorAll('[data-fd-chk]'))box.checked=!uncheckedKeys.has(box.dataset.fdChk);
    cardEl.querySelector('[data-fd-recap]')?.addEventListener('input',e=>{draftDigest.recap=e.target.value});
    cardEl.querySelector('[data-fd-hook]')?.addEventListener('input',e=>{draftDigest.hook=e.target.value});
    cardEl.querySelector('[data-fd-next]')?.addEventListener('input',e=>{draftDigest.next_brief=e.target.value});
    cardEl.querySelectorAll('[data-fd-chk]').forEach(cb=>cb.addEventListener('change',()=>{
     if(cb.checked)uncheckedKeys.delete(cb.dataset.fdChk);else uncheckedKeys.add(cb.dataset.fdChk);
    }));
   }
  });
 }

 async function runDigest(useAi=false){
  if(loading||committing)return;
  const bodyNow=targetCh.id===chapter()?.id?(document.querySelector('#chapterBody')?.value??targetCh.body):targetCh.body;
  const bodyChars=Array.from(String(bodyNow||'').replace(/\s/g,'')).length;
  const effectiveUseAi=Boolean(useAi&&bodyChars>=40);
  loading=true;loadingUseAi=effectiveUseAi;errorMsg='';digestDegradedNote='';
  paintDigest();
  try{
   if(typeof isDirty==='function'&&isDirty()&&typeof syncBackend==='function'){try{await syncBackend()}catch{}}
   if(!sameScope())return;
   const res=await authorRequestChapterDigest(headers,targetCh.id,bodyNow,effectiveUseAi);
   if(!sameScope())return;
   digest=res?.digest||null;
   ledger=res?.ledger_updates||{character_states:[],relationships:[],timeline_events:[],foreshadow_updates:[],new_entities:[]};
   draftDigest={recap:digest?.recap||draftDigest.recap||targetCh.recap||'',hook:digest?.hook||draftDigest.hook||targetCh.hook||'',next_brief:digest?.next_brief||draftDigest.next_brief||targetCh.next_brief||''};
   uncheckedKeys=new Set();
   modelUsed=res?.model_used||'';
   sourceLabel=res?.source==='ai'?`AI 深度提炼`:'本机规则秒速提炼';
   if(bodyChars<40)digestDegradedNote=`当前章节正文仅 ${bodyChars} 字（满 40 字后才能提炼人物与剧情变化），也可手动填写回顾。`;
   else if(effectiveUseAi&&(res?.degraded||res?.ai_error))digestDegradedNote=`⚠️ AI 提炼回退规则提炼（${res.ai_error||'可点下方重试'}）`;
   loading=false;paintDigest();
  }catch(err){
   if(sameScope()){loading=false;errorMsg=err.message||'提炼失败';paintDigest()}
  }
 }

 async function commitDigest(){
  if(loading||committing)return;
  const pickList=(key,arr)=>arr.filter((_,i)=>!uncheckedKeys.has(`${key}:${i}`));
  const payload={
   chapter_id:targetCh.id,
   digest:{recap:draftDigest.recap||'',hook:draftDigest.hook||'',next_brief:draftDigest.next_brief||''},
   character_states:pickList('cs',ledger.character_states||[]),
   relationships:pickList('rel',ledger.relationships||[]),
   timeline_events:pickList('tl',ledger.timeline_events||[]),
   foreshadow_updates:pickList('fs',ledger.foreshadow_updates||[]),
   new_entities:pickList('ne',ledger.new_entities||[])
  };
  committing=true;errorMsg='';paintDigest();
  try{
   const res=await authorCommitDigest(payload,digestSource);
   if(!sameScope())return;
   const {title,summary}=authorManualDigestResult(res);
   committing=false;
   void authorRefreshTopChainBadge(true);
   globalThis.MoyuAgentChat.upsertActivity({
    id:actId,kind:'digest',status:'done',html:'',actions:[],onMount:null,
    title:`${title} · ${targetCh.title||'当前章节'}`,summary
   });
   toast(summary);
  }catch(err){if(sameScope()){committing=false;errorMsg=err.message||'写入失败';paintDigest()}}
 }

 globalThis.MoyuAgentChat.ensureVisible({forceChat:true});
 if(prefetched)paintDigest();
 else void runDigest(!localFirst&&authorAIModelConfigured());
 return true;
}

async function authorOpenWorldLedgerDigestModal({chapterId='',prefetched=null,localFirst=false}={}){
 if(await authorRunWorldLedgerDigestInChat({chapterId,prefetched,localFirst}))return;
 if(!backendOnline||location.protocol==='file:')return toast('离线模式下无法同步世界账本');
 const targetCh=chapterId?chapter(chapterId):chapter();
 if(!targetCh)return toast('请先选择要提炼记忆的章节');
 const wrap=document.createElement('div');
 wrap.className='modal-backdrop';
 const digestSource=authorDigestSource(targetCh),workspace=currentWorkspace();
 const pid=requestedProject,bid=state?.branch_id||'main';
 const headers={'X-Moyu-Project':pid,'X-Moyu-Branch':bid};
 let loading=false;
 let loadingUseAi=false;
 let loadingElapsed=0;
 let loadingTimer=0;
 let activeAbort=null;
 let committing=false;
 let digest=prefetched?.digest||null;
 let ledger=prefetched?.ledger_updates||{character_states:[],relationships:[],timeline_events:[],foreshadow_updates:[],new_entities:[]};
 let draftDigest={
  recap:digest?.recap||targetCh.recap||'',
  hook:digest?.hook||targetCh.hook||'',
  next_brief:digest?.next_brief||targetCh.next_brief||''
 };
 let uncheckedKeys=new Set();
 let sourceLabel=prefetched?'本机规则秒速提炼':'';
 let errorMsg='';
 const alive=()=>wrap.isConnected&&isCurrentWorkspace(workspace);
 const stopLoadingTimer=()=>{if(loadingTimer){clearInterval(loadingTimer);loadingTimer=0}};
 const close=()=>{
  stopLoadingTimer();
  if(activeAbort){try{activeAbort.abort()}catch{}activeAbort=null}
  document.removeEventListener('keydown',onEsc);
  wrap.remove();
 };
 const onEsc=e=>{if(e.key==='Escape'&&!committing)close()};
 document.addEventListener('keydown',onEsc);

 function snapshotUserEdits(){
  const rEl=wrap.querySelector('#wlRecap');if(rEl)draftDigest.recap=rEl.value;
  const hEl=wrap.querySelector('#wlHook');if(hEl)draftDigest.hook=hEl.value;
  const nEl=wrap.querySelector('#wlNextBrief');if(nEl)draftDigest.next_brief=nEl.value;
  const chks=wrap.querySelectorAll('[data-wl-chk]');
  if(chks.length){
   const nextUnchecked=new Set();
   chks.forEach(cb=>{if(!cb.checked)nextUnchecked.add(cb.dataset.wlChk)});
   uncheckedKeys=nextUnchecked;
  }
 }

 let digestDegradedNote='';
 async function runDigest(useAi=false){
  if(loading||committing)return;
  snapshotUserEdits();
  const bodyNow=targetCh.id===chapter()?.id?(document.querySelector('#chapterBody')?.value??targetCh.body):targetCh.body;
  const bodyChars=Array.from(String(bodyNow||'').replace(/\s/g,'')).length;
  const hasUnadoptedDraft=targetCh.id===chapter()?.id&&Boolean(String(document.querySelector('#aiOutput')?.value||'').trim());
  const effectiveUseAi=Boolean(useAi&&bodyChars>=40);
  loading=true;loadingUseAi=effectiveUseAi;loadingElapsed=0;errorMsg='';digestDegradedNote='';
  renderDigest();
  stopLoadingTimer();
  loadingTimer=setInterval(()=>{
   loadingElapsed+=1;
   const el=wrap.querySelector('#wlLoadingElapsed');
   if(el)el.textContent=`已耗时 ${loadingElapsed}s`;
  },1000);
  const controller=typeof AbortController==='function'?new AbortController():null;
  activeAbort=controller;
  const timeoutId=controller?setTimeout(()=>{try{controller.abort()}catch{}},130000):0;
  try{
   if(typeof isDirty==='function'&&isDirty()&&typeof syncBackend==='function'){
    try{await syncBackend()}catch{}
   }
   if(!alive())return;
   const res=await authorRequestChapterDigest(headers,targetCh.id,bodyNow,effectiveUseAi,{signal:controller?.signal});
   if(!alive())return;
   digest=res?.digest||null;
   ledger=res?.ledger_updates||{character_states:[],relationships:[],timeline_events:[],foreshadow_updates:[],new_entities:[]};
   draftDigest={
    recap:digest?.recap||draftDigest.recap||targetCh.recap||'',
    hook:digest?.hook||draftDigest.hook||targetCh.hook||'',
    next_brief:digest?.next_brief||draftDigest.next_brief||targetCh.next_brief||''
   };
   uncheckedKeys=new Set();
   const sec=res?.telemetry?.latency_ms?` · ${(Number(res.telemetry.latency_ms)/1000).toFixed(1)}s`:'';
   sourceLabel=res?.source==='ai'
    ?`🤖 ${res.model_used||'在线模型'} 深度提炼${sec}`
    :'规则秒速提炼（0 费用）';
   if(bodyChars<40){
    digestDegradedNote=`当前章节正文仅 ${bodyChars} 字（满 40 字后才能提炼剧情与人物变化）。${hasUnadoptedDraft?'如果你刚让 AI 生成了正文，请先点下方「比较并采纳」并入正文后再提炼；':''}你也可以直接在下方手动填写本章回顾与悬念钩子。`;
   }else if(effectiveUseAi&&(res?.degraded||res?.ai_error)){
    digestDegradedNote=`⚠️ AI 深度提炼未完成（${res.ai_error||'模型暂未返回可解析结果'}），当前已回退本机规则提炼，可点下方按钮重试。`;
   }
   loading=false;renderDigest();
  }catch(err){
   if(alive()){
    loading=false;
    errorMsg=err?.name==='AbortError'?'提炼等待超时，请稍后重试或点击「跳过」先继续写作':(err?.message||'提炼失败');
    renderDigest();
   }
  }finally{
   if(timeoutId)clearTimeout(timeoutId);
   stopLoadingTimer();
   if(activeAbort===controller)activeAbort=null;
  }
 }

 async function commitChecked(){
  if(loading||committing)return;
  snapshotUserEdits();
  const pickList=(key,arr)=>arr.filter((_,i)=>!uncheckedKeys.has(`${key}:${i}`));
  const payload={
   chapter_id:targetCh.id,
   digest:{
    recap:draftDigest.recap||'',
    hook:draftDigest.hook||'',
    next_brief:draftDigest.next_brief||''
   },
   character_states:pickList('cs',ledger.character_states||[]),
   relationships:pickList('rel',ledger.relationships||[]),
   timeline_events:pickList('tl',ledger.timeline_events||[]),
   foreshadow_updates:pickList('fs',ledger.foreshadow_updates||[]),
   new_entities:pickList('ne',ledger.new_entities||[])
  };
  committing=true;errorMsg='';renderDigest();
  try{
   const res=await authorCommitDigest(payload,digestSource);
   if(!alive())return;
   close();
   void authorRefreshTopChainBadge(true);
   toast(authorManualDigestResult(res).summary);
  }catch(err){if(alive()){committing=false;errorMsg=err.message||'写入失败';renderDigest()}}
 }

 function renderDigest(){
  const cs=ledger.character_states||[],rel=ledger.relationships||[],tl=ledger.timeline_events||[],fs=ledger.foreshadow_updates||[],ne=ledger.new_entities||[];
  const totalItems=cs.length+rel.length+tl.length+fs.length+ne.length;
  const chkAttr=(k,i)=>uncheckedKeys.has(`${k}:${i}`)?'':'checked';
  wrap.innerHTML=`<div class="modal studio-wiz-modal studio-wl-modal" role="dialog" aria-modal="true" aria-label="本章世界账本与记忆中枢沉淀">
   <div class="studio-wiz-head">
    <div>
     <h3>🧠 本章记忆沉淀 · 《${esc(targetCh.title)}》</h3>
     <p class="modal-help">勾选确认后自动写入人物状态、关系网、时间线与伏笔账本，下一章 AI 续写顺着记忆中枢关联网络自动继承${sourceLabel?`（${esc(sourceLabel)}）`:''}。</p>
    </div>
    <button type="button" class="icon-btn" data-wl-close aria-label="关闭">×</button>
   </div>
   <div class="studio-wiz-body">
    ${digestDegradedNote?`<div class="studio-ed-fallback-alert" role="alert">${esc(digestDegradedNote)}</div>`:''}
    ${loading?`<p class="studio-wiz-status">${loadingUseAi?'正在调用 AI 深度提炼本章人物状态、关系演变与伏笔推进（可在右侧「灵感对话」实时查看思考过程）…':'正在提炼本章人物状态、关系演变与伏笔推进…'} <span id="wlLoadingElapsed">已耗时 ${loadingElapsed}s</span></p>`:`
     <div class="studio-wl-digest-grid">
      <label class="studio-wiz-field"><span>📌 本章剧情回顾（recap）</span><textarea id="wlRecap" rows="2">${escTextarea(draftDigest.recap)}</textarea></label>
      <div class="studio-wiz-two-col">
       <label class="studio-wiz-field"><span>🪝 章末悬念钩子</span><input id="wlHook" value="${esc(draftDigest.hook)}"></label>
       <label class="studio-wiz-field"><span>➡️ 下章必须承接</span><input id="wlNextBrief" value="${esc(draftDigest.next_brief)}"></label>
      </div>
     </div>
     <div class="studio-wl-groups">
      ${cs.length?`<section class="studio-wl-group"><h4>👤 人物状态更新（${cs.length}）</h4>${cs.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="cs:${i}" ${chkAttr('cs',i)}><span><strong>[[${esc(x.entity_name)}]]</strong> · ${esc(x.attribute)} → <b>${esc(x.value)}</b></span></label>`).join('')}</section>`:''}
      ${rel.length?`<section class="studio-wl-group"><h4>🔗 人物关系变化（${rel.length}）</h4>${rel.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="rel:${i}" ${chkAttr('rel',i)}><span>[[${esc(x.from)}]] → [[${esc(x.to)}]]（${esc(x.relation_type)}）${x.note?`：${esc(x.note)}`:''}</span></label>`).join('')}</section>`:''}
      ${fs.length?`<section class="studio-wl-group"><h4>🚩 伏笔埋设 / 推进（${fs.length}）</h4>${fs.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="fs:${i}" ${chkAttr('fs',i)}><span>[${esc(x.action)}] ${esc(x.plot_text||x.note)}</span></label>`).join('')}</section>`:''}
      ${tl.length?`<section class="studio-wl-group"><h4>⏱ 时间线关键事件（${tl.length}）</h4>${tl.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="tl:${i}" ${chkAttr('tl',i)}><span>${esc(x.event_time?`[${x.event_time}] `:'')}${esc(x.title)}：${esc(x.summary)}</span></label>`).join('')}</section>`:''}
      ${ne.length?`<section class="studio-wl-group"><h4>✨ 新出场实体建卡（${ne.length}）</h4>${ne.map((x,i)=>`<label class="studio-wl-item"><input type="checkbox" data-wl-chk="ne:${i}" ${chkAttr('ne',i)}><span>[${esc(x.kind)}] <strong>[[${esc(x.name)}]]</strong>：${esc(x.description)}</span></label>`).join('')}</section>`:''}
      ${totalItems===0?'<p class="studio-chain-empty-sm">本机规则暂未扫出结构化状态变化，可点下方「✨ 用 AI 深度提炼」精准捕捉细微剧情变动，或直接保存本章回顾。</p>':''}
     </div>
    `}
    ${errorMsg?`<p class="form-error">${esc(errorMsg)}</p>`:''}
   </div>
   <div class="modal-actions">
    <button type="button" class="ghost-btn" data-wl-close>跳过</button>
    <button type="button" class="ghost-btn" data-wl-ai ${loading||committing?'disabled':''}>✨ 用 AI 深度提炼</button>
    <button type="button" class="primary-btn" data-wl-commit ${loading||committing?'disabled':''}>✓ 写入记忆中枢与世界账本</button>
   </div>
  </div>`;
  if(loading||committing)wrap.querySelectorAll('input,textarea').forEach(el=>el.disabled=true);
  wrap.querySelectorAll('[data-wl-close]').forEach(b=>{b.disabled=committing;b.onclick=close});
  wrap.querySelector('[data-wl-ai]')?.addEventListener('click',()=>runDigest(true));
  wrap.querySelector('[data-wl-commit]')?.addEventListener('click',commitChecked);
 }

 document.body.append(wrap);
 if(prefetched){
  renderDigest();
 }else{
  void runDigest(!localFirst&&authorAIModelConfigured());
 }
}
