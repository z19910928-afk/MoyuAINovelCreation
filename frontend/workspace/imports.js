'use strict';

// 旧书导入与参考库。

let authorReferences=[];

function authorReceiveReferences(data){authorReferences=data.references||[];authorRenderReferences()}

let authorReferenceDialogSeq=0;

registerWorkspaceView("references",()=>`${authorPageHead('旧书与参考库','<button type="button" class="ghost-btn" data-studio-batch-extract>📥 从当前书提炼设定卡</button><button class="primary-btn" data-action="importBook">导入 TXT / MD / EPUB</button>')}
 <div id="referenceList"><div class="empty">正在读取参考来源…</div></div>`);

registerWorkspaceAction("importManuscript",()=>document.querySelector('#fileInput').click());

registerWorkspaceAction("importBook",()=>document.querySelector('#bookFileInput').click());

document.querySelector('#bookFileInput').onchange=async event=>{
 const file=event.target.files?.[0];event.target.value='';if(!file)return;
 const scope=authorPortableScope(),workspace=currentWorkspace();
 try{
  if(file.size>32*1024*1024)throw new Error('原文件超过 32 MB，请分卷导入');
  const data_base64=bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  if(!isCurrentWorkspace(workspace))return;
  const preview=await authorJSON('/api/import/preview',{method:'POST',headers:authorPortableHeaders(scope),body:JSON.stringify({filename:file.name,data_base64})});
  if(!isCurrentWorkspace(workspace)||authorPortableScopeKey(scope)!==authorPortableScopeKey()){
   await authorCancelImport(preview,scope);
   return;
  }
  authorImportPreview(file.name,preview,scope);
 }catch(error){if(isCurrentWorkspace(workspace))toast(`旧书预览未完成：${error.message}`)}
};

function authorCancelImport(preview,scope){
 return authorJSON('/api/import/cancel',{method:'POST',keepalive:true,headers:authorPortableHeaders(scope),
  body:JSON.stringify({preview_id:preview.preview_id})});
}

function authorImportPreview(filename,preview,scope=authorPortableScope()){
 // 书库也会去掉下列分隔符。提交和核对回执使用同一名称，正文不做处理。
 const cleanTitle=value=>{
  const space=/[\s\u001c-\u001f\u0085]/;
  let left=0,right=value.length;
  while(left<right&&space.test(value[left]))left++;
  while(right>left&&space.test(value[right-1]))right--;
  return value.slice(left,right);
 };
 const revised=preview.revision_preview;
 const versions={original:preview,revised};
 const drafts=new Map();
 let choice=revised?'':'original',chapters=[];
 const owner=requestedProject,workspace=currentWorkspace();let committedResult=null,pendingRequest=null,uncertain=false;
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 wrap.innerHTML=`<div class="modal candidate-modal"><h3>分章预览</h3><p class="modal-help">${esc(filename)} · ${esc(preview.metadata?.encoding||'')}</p>
 ${revised?`<p class="modal-help check-bad">文件中的文字与导出时的原稿不同。请选择一份查看全文，确认后只导入所选版本。原文件会保留。</p>
 <label>导入版本<select id="importBookVersion">
 <option value="" disabled selected>请选择要导入的版本</option>
 <option value="revised">修订稿 · 当前文件中可见的文字（${revised.chapters.length} 章）</option>
 <option value="original">原稿 · 墨屿导出时保留的文字（${preview.chapters.length} 章）</option>
 </select></label>`:''}
 <label>名称<input id="importBookTitle" value="${esc(preview.metadata?.suggested_title||filename.replace(/\.[^.]+$/,''))}"></label>
 ${authorHubActive?'<label>导入方式<select id="importBookMode"><option value="manuscript">建立独立写作项目</option></select></label>':'<label>放到哪里<select id="importBookMode"><option value="manuscript">建立独立作品</option><option value="reference">当前作品的参考来源</option></select></label>'}
 <div data-import-info aria-live="polite"></div>
 <div class="import-chapters"></div>
 <p class="form-error" role="alert"></p><div class="modal-actions"><button class="ghost-btn" data-close>取消</button><button class="primary-btn" data-import-confirm>确认导入所见章节</button></div></div>`;
 document.body.append(wrap);
 const close=wrap.querySelector('[data-close]'),confirm=wrap.querySelector('[data-import-confirm]');
 const selector=wrap.querySelector('#importBookVersion'),titleInput=wrap.querySelector('#importBookTitle');
 const release=event=>{
  if(!event.persisted&&!committedResult&&!close.disabled)authorCancelImport(preview,scope).catch(()=>{});
 };
 window.addEventListener('pagehide',release);
 const dismiss=()=>{window.removeEventListener('pagehide',release);wrap.remove()};
 const current=()=>wrap.isConnected&&isCurrentWorkspace(workspace);
 // 书库已保存但副本暂时打不开时，允许在目标书中重试打开，不再重复提交。
 const retryingCopy=()=>committedResult?.mode==='manuscript'&&requestedProject===committedResult.project?.id;
 const matchesReference=item=>!!item?.id&&item.project_id===scope.project_id&&item.branch_id===scope.branch_id&&
  item.source_sha256===pendingRequest.source_sha256&&item.title===pendingRequest.title&&
  item.metadata?.chapter_count===pendingRequest.chapters.length;
 close.onclick=async()=>{
  close.disabled=true;confirm.disabled=true;
  try{if(!committedResult)await authorCancelImport(preview,scope)}
  catch{toast('暂时无法释放预览，连接恢复后可重试，未保存的预览会在 30 分钟后失效')}
  finally{dismiss()}
 };
 const captureTitles=()=>{for(const input of wrap.querySelectorAll('[data-import-title]'))chapters[Number(input.dataset.importTitle)].title=input.value};
 const showChapters=()=>{
  const source=versions[choice];
  wrap.querySelector('[data-import-info]').innerHTML=`<p class="modal-help">${chapters.length} 章 · ${Number(source.metadata.characters).toLocaleString()} 字符</p>`+
   source.warnings.map(item=>`<p class="modal-help check-bad">${esc(typeof item==='string'?item:item.message||JSON.stringify(item))}</p>`).join('');
  wrap.querySelector('.import-chapters').innerHTML=chapters.map((c,index)=>`<details class="analysis-item" ${index===0?'open':''}><summary>${index+1}. ${esc(c.title)} · ${Array.from(c.body||'').length.toLocaleString()} 字</summary>
  <label>标题<input data-import-title="${index}" value="${esc(c.title)}"></label><label>正文<textarea data-import-body="${index}" readonly>${escTextarea(c.body)}</textarea></label>
  <div class="analysis-actions"><button class="ghost-btn" data-import-split="${index}">在光标处拆章</button>${index<chapters.length-1?`<button class="ghost-btn" data-import-merge="${index}">与下一章合并</button>`:''}</div></details>`).join('');
  wrap.querySelectorAll('[data-import-split]').forEach(button=>button.onclick=()=>{
   if(confirm.disabled||pendingRequest||committedResult||!wrap.isConnected)return;
   captureTitles();const index=Number(button.dataset.importSplit);const input=wrap.querySelector(`[data-import-body="${index}"]`);
   // 文本框将 CRLF 显示成单个换行。把光标位置换回原文下标，保留每个原始字符。
   const raw=chapters[index].body;
   let position=input.selectionStart;
   for(let i=0;i<position;i++){
    if(raw[i]==='\r'&&raw[i+1]==='\n'){position++;i++}
   }
   if(position<=0||position>=raw.length||(/[\uD800-\uDBFF]/.test(raw[position-1])&&/[\uDC00-\uDFFF]/.test(raw[position]))){wrap.querySelector('.form-error').textContent='请先在正文中点击需要拆章的位置';return}
   const c=chapters[index];chapters.splice(index,1,{...c,body:c.body.slice(0,position)},{...c,title:c.title+'（续）',body:c.body.slice(position)});
   wrap.querySelector('.form-error').textContent='';showChapters();
  });
  wrap.querySelectorAll('[data-import-merge]').forEach(button=>button.onclick=()=>{
   if(confirm.disabled||pendingRequest||committedResult||!wrap.isConnected)return;
   captureTitles();const index=Number(button.dataset.importMerge);chapters[index].body+=chapters[index+1].body;chapters.splice(index+1,1);
   wrap.querySelector('.form-error').textContent='';showChapters();
  });
 };
 const showVersion=version=>{
  if(pendingRequest||committedResult)return;
  if(choice&&chapters.length){
   captureTitles();drafts.set(choice,{title:titleInput.value,chapters});
  }
  choice=version;
  const source=versions[choice],draft=drafts.get(choice);
  chapters=draft?.chapters||MoyuSync.copy(source.chapters);
  titleInput.value=draft?.title??source.metadata.suggested_title;
  titleInput.disabled=false;confirm.disabled=false;
  wrap.querySelector('.form-error').textContent='';
  showChapters();
 };
 if(selector){
  titleInput.disabled=true;confirm.disabled=true;
  selector.onchange=()=>showVersion(selector.value);
 }else showVersion('original');
 confirm.onclick=async()=>{
  if(!choice||confirm.disabled||!wrap.isConnected)return;
  if(!current()&&!retryingCopy()){
   confirm.disabled=true;
   wrap.querySelector('.form-error').textContent=committedResult
    ?'导入已保存，请从书架或原作品查看。'
    :uncertain?'作品或版本已切换，请先到原书的参考库和书架核对上次导入。'
    :'作品或版本已切换，未导入。请先复制需要保留的改动，再关闭预览并重新选择文件。';
   return;
  }
  const button=confirm;button.disabled=true;close.disabled=true;
  // 等待当前书稿保存、排队发送和回读期间，保持刚才确认的标题、章序及导入方式。
  const controls=[...wrap.querySelectorAll('input,textarea,select,[data-import-split],[data-import-merge]')];
  controls.forEach(control=>control.disabled=true);
  try{
   if(!committedResult&&!pendingRequest){
    captureTitles();
    const mode=wrap.querySelector('#importBookMode').value;const title=cleanTitle(wrap.querySelector('#importBookTitle').value);
    if(!title)throw new Error('请填写名称');
    if(Array.from(title).length>200)throw new Error('作品或参考书名称不能超过200字');
    for(const [index,item] of chapters.entries()){
     const chapterTitle=cleanTitle(item.title);
     if(!chapterTitle)throw new Error(`请填写第${index+1}章名称`);
     if(Array.from(chapterTitle).length>500)throw new Error(`第${index+1}章名称不能超过500字`);
    }
    pendingRequest={preview_id:preview.preview_id,source_sha256:preview.source_sha256,
     ...(revised?{source_version:choice}:{}),title,mode,
     chapters:chapters.map(item=>({title:cleanTitle(item.title),body:item.body}))};
   }
   if(!committedResult){
    const {mode,title,chapters:submitted,preview_id}=pendingRequest;
    try{
     await durableOperation('/api/import/apply','POST',pendingRequest,current,result=>{
      const project=result?.project,saved=result?.state;
      const valid=mode==='manuscript'?
       project?.id&&project.id!==scope.project_id&&project.branch_id&&project.title===title&&
       saved?.project?.id===project.id&&saved.project.title===title&&saved.branch_id===project.branch_id&&
       Array.isArray(saved.chapters)&&saved.chapters.length===submitted.length&&
       saved.chapters.every((item,i)=>item?.title===submitted[i].title&&item.body===submitted[i].body):
       matchesReference(result?.reference);
      if(!valid||result?.mode!==mode||!preview_id||result.preview_id!==preview_id){
       const error=new Error('未核对到本次导入的结果');error.receiptUnknown=true;throw error;
      }
      committedResult=result;
      if(current()&&mode==='manuscript')authorRememberProject(project);
     });
    }catch(error){
     if(!committedResult){
      if(uncertain||error.receiptUnknown){
       uncertain=true;button.textContent='核对并重试';close.textContent='关闭并核对';
       throw new Error('未能核对本次导入。可在原窗口重试，或先到书架及参考库查看。');
      }
      pendingRequest=null;
      throw error;
     }
    }
   }
   if(!current()&&!retryingCopy()){dismiss();return}
   if(committedResult.mode==='manuscript'){
    await authorOpenCommittedProject(committedResult.project,wrap,'导入作品');
    if(requestedProject!==committedResult.project.id||!wrap.isConnected){dismiss();return}
    setWorkspaceView('editor');render();
   }else{
    button.textContent='重新打开参考库';
    if(!await authorSwitchProject(owner))throw new Error('参考书已经保存，但暂时无法打开。请重新打开参考库，原作品继续保留。');
    if(!current()){dismiss();return}
    const here=currentNavigation();
    const data=await authorJSON('/api/references',{headers:authorPortableHeaders(scope)});
    if(!current()||!here()){dismiss();return}
    if(!Array.isArray(data?.references)||!data.references.some(item=>
        item?.id===committedResult.reference.id&&matchesReference(item)))
     throw new Error('参考库尚未读回本次保存的资料，请重新打开参考库核对。');
    authorReferences=data.references;setWorkspaceView('references');render();
   }
   dismiss();
   toast(committedResult.reference?.reused?'参考库已包含相同的名称和分章，沿用原条目':'所见章节已经完整导入');
  }catch(error){
   wrap.querySelector('.form-error').textContent=error.message;button.disabled=false;close.disabled=false;
   if(!committedResult&&!pendingRequest)controls.forEach(control=>control.disabled=false);
  }
 };
}

function authorRenderReferences(){
 const host=document.querySelector('#referenceList');if(!host)return;
 host.innerHTML=authorReferences.map(r=>`<article class="book-row"><div><h3>${esc(r.title)}</h3><p>${esc(r.filename||'')} · ${Number(r.metadata?.chapter_count||0)} 章 · ${Number(r.metadata?.characters||0).toLocaleString()} 字</p></div>
 <button class="ghost-btn" data-reference-open="${safeId(r.id)}">查看来源</button></article>`).join('')||'<div class="empty">还没有参考来源。</div>';
 host.querySelectorAll('[data-reference-open]').forEach(button=>button.onclick=()=>authorReferenceDialog(button.dataset.referenceOpen));
}

function authorChooseReference(){
 if(!chapter())return toast('请先选择写作章节');
 if(!backendOnline)return toast('请先恢复连接，再选择参考片段');
 return authorReferenceDialog();
}

async function authorReferenceDialog(documentId=null){
 const captured=syncReferenceScope(),token=++authorReferenceDialogSeq;
 const headers={'X-Moyu-Project':captured.scope.project_id,'X-Moyu-Branch':captured.scope.branch_id};
 document.querySelector('[data-reference-dialog]')?.remove();
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.referenceDialog='1';
 wrap.innerHTML=`<div class="modal candidate-modal reference-picker"><h3>参考来源</h3>
  <label>参考书<select id="referenceDocument" aria-label="参考书" disabled><option>正在读取…</option></select></label>
  <div class="search-box"><input id="referenceQuery" aria-label="搜索参考原句" placeholder="搜索此来源中的原句">
  <button type="button" class="primary-btn" data-reference-search disabled>搜索</button></div>
  <div id="referenceResults"><div class="empty">正在读取参考来源…</div></div>
  <p class="form-error" data-reference-error role="alert"></p><div class="modal-actions">
  ${captured.scope.chapter_id?'<button type="button" class="ghost-btn" data-reference-editor>返回写作</button>':''}
  <button type="button" class="ghost-btn" data-close>关闭</button></div></div>`;
 document.body.append(wrap);
 const current=()=>wrap.isConnected&&token===authorReferenceDialogSeq&&referenceScopeCurrent(captured);
 wrap.querySelector('[data-close]').onclick=()=>{++authorReferenceDialogSeq;wrap.remove()};
 wrap.querySelector('[data-reference-editor]')?.addEventListener('click',()=>{
  if(!current())return;++authorReferenceDialogSeq;wrap.remove();
  if(view==='editor'&&document.querySelector('#chapterBody')){renderReferenceTools();return}
  setWorkspaceView('editor');render();
  const body=document.querySelector('#chapterBody');
  if(body&&savedSelection?.chapter_id===captured.scope.chapter_id&&savedSelection.body===body.value){
   body.setSelectionRange(savedSelection.start,savedSelection.end);captureSelection();
  }
 });
 const select=wrap.querySelector('#referenceDocument'),results=wrap.querySelector('#referenceResults');
 const searchButton=wrap.querySelector('[data-reference-search]'),errorBox=wrap.querySelector('[data-reference-error]');
 let searchSeq=0;
 const displayHits=(hits,warnings=[])=>{
  results.innerHTML=warnings.map(message=>`<p class="modal-help">${esc(message)}</p>`).join('')+
   (hits.length?hits.map((hit,index)=>{
    const reason=referenceSelectionReason(hit,captured.scope),selected=referenceChoice?.selection;
    const chosen=selected?.document_id===hit.source_document_id&&selected?.section_id===hit.source_section_id&&
     selected?.section_start===hit.section_start&&selected?.section_end===hit.section_end&&selected?.source_hash===hit.source_hash;
    return `<article class="result reference-search-result"><strong>${esc(hit.title||'')}</strong>
     <p class="reference-source-quote">${esc(hit.source_quote||'')}</p><div class="reference-hit-footer">
     <small>${esc(hit.document_title||hit.filename||'参考来源')} · ${Array.from(hit.source_quote||'').length} 字</small>
     <button type="button" class="ghost-btn" data-reference-use="${index}" ${reason?'disabled':''} title="${esc(reason||'选择这段完整原句')}">
      ${chosen?'撤回本次参考':'用于本次写作'}</button></div>${reason?`<small class="reference-choice-error">${esc(reason)}</small>`:''}</article>`;
   }).join(''):'<div class="empty">此来源没有匹配原句。</div>');
  results.querySelectorAll('[data-reference-use]').forEach(button=>button.onclick=()=>{
   if(!current())return;
   try{
    const hit=hits[Number(button.dataset.referenceUse)],selected=referenceChoice?.selection;
    if(selected?.document_id===hit.source_document_id&&selected?.section_id===hit.source_section_id&&
     selected?.section_start===hit.section_start&&selected?.section_end===hit.section_end&&selected?.source_hash===hit.source_hash)
     clearReferencePassage();
    else selectReferencePassage(hit,captured);
    errorBox.textContent='';displayHits(hits,warnings);
   }catch(error){errorBox.textContent=error.message}
  });
 };
 const showDocument=async()=>{
  const id=select.value,sequence=++searchSeq;errorBox.textContent='';
  results.innerHTML='<div class="empty">正在读取参考原文…</div>';
  try{
   const data=await authorJSON(`/api/references/${encodeURIComponent(id)}`,{headers});
   if(!current()||sequence!==searchSeq||select.value!==id)return;
   const chapters=data.chapters||data.reference?.chapters||[];
   results.innerHTML=chapters.map(c=>`<details class="analysis-item"><summary>${esc(c.title)} · ${Array.from(c.body||'').length} 字</summary>
    <pre class="prompt-preview">${esc(c.body||'')}</pre></details>`).join('')||'<div class="empty">此来源暂无正文。</div>';
  }catch(error){if(current()&&sequence===searchSeq)errorBox.textContent=error.message}
 };
 const search=async()=>{
  const query=wrap.querySelector('#referenceQuery').value.trim(),id=select.value,sequence=++searchSeq;
  if(!query||!id||!current())return;
  errorBox.textContent='';results.innerHTML='<div class="empty">正在搜索原句…</div>';
  try{
   const data=await authorJSON(`/api/references/${encodeURIComponent(id)}/search?q=${encodeURIComponent(query)}`,{headers});
   if(!current()||sequence!==searchSeq||select.value!==id||wrap.querySelector('#referenceQuery').value.trim()!==query)return;
   if(!Array.isArray(data.results))throw new Error('参考搜索返回格式异常，请重试');
   displayHits(data.results,Array.isArray(data.warnings)?data.warnings:[]);
  }catch(error){if(current()&&sequence===searchSeq)errorBox.textContent=error.message}
 };
 searchButton.onclick=search;
 wrap.querySelector('#referenceQuery').addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();search()}
 });
 select.onchange=showDocument;
 try{
  const data=await authorJSON('/api/references',{headers});if(!current())return;
  const references=Array.isArray(data.references)?data.references:[];
  select.innerHTML=references.map(item=>`<option value="${safeId(item.id)}">${esc(item.title||item.filename||'参考来源')}</option>`).join('')||
   '<option value="">暂无参考来源</option>';
  select.disabled=!references.length;searchButton.disabled=!references.length;
  if(!references.length){results.innerHTML='<div class="empty">还没有参考来源。</div>';return}
  if(documentId&&references.some(item=>item.id===documentId))select.value=documentId;
  await showDocument();
 }catch(error){if(current()){results.innerHTML='<div class="empty">参考来源暂时无法读取。</div>';errorBox.textContent=error.message}}
}

let authorManuscriptSelection=0;
document.querySelector('#fileInput').onchange=async event=>{
 const file=event.target.files?.[0];event.target.value='';if(!file)return;
 const selection=++authorManuscriptSelection;
 const scope=currentWorkspace(),initialChanges=mutationSeq;
 const version=confirmedState?.version,head=confirmedState?.head_revision;
 const sameRevision=()=>confirmedState?.version===version&&confirmedState?.head_revision===head;
 try{
  if(file.size>50*1024*1024)throw new Error('稿件包超过 50 MB，请使用完整备份恢复');
  let parsed;
  try{parsed=JSON.parse(await file.text())}catch{throw new Error('无法读取稿件 JSON，请检查文件是否完整')}
  if(selection!==authorManuscriptSelection||document.querySelector('#importConfirm'))return;
  if(!isCurrentWorkspace(scope)||initialChanges!==mutationSeq)throw new Error('已切换作品或修改原稿，请重新选择文件');
  const imported=normalizeState(parsed);
  if(!imported)throw new Error('稿件包格式不正确，原作品保持原样');
  if(!imported.chapters.length)throw new Error('稿件包中没有章节，已保留原稿');
  if(imported.chapters.some(c=>!c.title.trim()))throw new Error('稿件中有章节未填写标题，请先核对再导入');
  authorManuscriptPreview(imported,scope,initialChanges,sameRevision);
 }catch(error){if(selection===authorManuscriptSelection&&isCurrentWorkspace(scope))toast(error.message)}
};

function authorManuscriptPreview(imported,scope,initialChanges,sameRevision){
 // 两台电脑的默认书可能有相同的书号和版本号，还要核对至少一个章节编号。
 const originalChapters=new Set(state.chapters.map(c=>c.id));
 const same=!!scope.owner&&scope.owner===imported.project.id&&scope.branch===(imported.branch_id||imported.project.branch_id)&&
  imported.chapters.some(c=>originalChapters.has(c.id));
 const name=imported.project.title;
 const suggested=name===state.project.title&&Array.from(name).length<=196?name+'（导入）':name;
 const chapterIds=new Set(imported.chapters.map(c=>c.id));
 const missing=imported.memory.filter(m=>m.source_chapter_id&&!chapterIds.has(m.source_chapter_id)).length;
 const description=`<p class="modal-help">《${esc(name)}》 · ${imported.chapters.length} 章 ·
  ${imported.chapters.reduce((n,c)=>n+Array.from(c.body).length,0).toLocaleString()} 字 · ${imported.records.length} 张设定卡 · ${imported.memory.length} 条记忆</p>
  <p class="modal-help">稿件包不含完整卷纲、历史、任务和回收站。需要这些资料时请使用完整备份。</p>
  ${missing?`<p class="modal-help check-bad">${missing} 条记忆缺少来源章节。建立副本时保留引文和说明，去掉失效的章节链接。已确认的记忆需要有效引文才能导入。</p>`:''}
  <label>导入方式<select id="manuscriptMode">
   <option value="copy">建立独立作品，保留原书</option>
   ${same?'<option value="replace">先备份，再替换当前作品稿件</option>':''}
  </select></label>
  <div data-copy-fields><label>新作品名称<input id="manuscriptTitle" required value="${esc(suggested)}"></label></div>
  <p class="modal-help check-bad" data-replace-warning hidden>将替换本版本的章节、伏笔和记忆，并更新整本书共用的设定卡和作品信息，其他版本也会受到影响。请先另存本机草稿。</p>
  <label class="confirmation-check"><input type="checkbox" id="importConfirm" required><span data-consent></span></label>`;
 let created=null,request=null,receiptUnknown=false;
 const wrap=authorForm('导入稿件预览',description,async()=>{
  if(!confirm.checked)throw new Error('请先确认导入方式');
  // 首次打开副本失败后，表单可能已跟随切书。重试只读回该副本，不再检查旧书或重发导入。
  if(created)return authorOpenCommittedProject(created,wrap,'导入作品');
  if(!current())throw new Error('原稿已经变化，请重新打开导入预览');
  if(mode.value==='replace'&&same&&!request){
   if(!sameRevision())throw new Error('原稿已经变化，请重新打开导入预览');
   return authorReplaceManuscript(imported,wrap,current,sameRevision);
  }
  if(!request){
   const title=titleInput.value.trim();
   if(!title||Array.from(title).length>200)throw new Error('新作品名称需填写 1 至 200 个字');
   request={creation_key:crypto.randomUUID(),title,manuscript:imported};
   if(new Blob([JSON.stringify(request)]).size>48*1024*1024){
    request=null;
    throw new Error('稿件数据过大，请从完整备份恢复');
   }
  }
  authorLockCommittedForm(wrap);
  try{
   await durableOperation('/api/import/manuscript','POST',request,current,data=>{
    if(data?.creation_key!==request.creation_key||!data.project?.id||data.project.id===scope.owner||!data.project.branch_id||
       data.state?.project?.id!==data.project.id||data.state?.branch_id!==data.project.branch_id){
     const failure=new Error('未收到新作品编号');failure.receiptUnknown=true;throw failure;
    }
    created=authorRememberProject(data.project);
   },()=>{wrap.querySelector('[data-close]').textContent='关闭，稍后从书架查看'});
  }catch(error){
   if(!created){
    // 一旦可能已保存，后续请求暂时失败也不能换编号，否则同一稿会建两本。
    if(receiptUnknown||error.receiptUnknown){
     receiptUnknown=true;
     submit.textContent='核对并重试';
     throw new Error('未确认是否导入成功。可在此重试同一次导入，或回到书架核对。');
    }
    request=null;
    wrap.querySelector('[data-close]').textContent='取消';
    mode.disabled=false;titleInput.disabled=false;confirm.disabled=false;
    submit.textContent='建立独立作品';
    throw error;
   }
  }
  if(!wrap.isConnected||!isCurrentWorkspace(scope)){
   if(view==='library')void bookNavigation.loadPage();
   toast('副本已保存，可从书架打开');
   return;
  }
  await authorOpenCommittedProject(created,wrap,'导入作品');
  if(requestedProject===created.id)toast('稿件已导入独立作品，原作品继续保留');
 },'建立独立作品');
 const mode=wrap.querySelector('#manuscriptMode'),confirm=wrap.querySelector('#importConfirm');
 const submit=wrap.querySelector('[type="submit"]'),titleInput=wrap.querySelector('#manuscriptTitle');
 const current=()=>wrap.isConnected&&isCurrentWorkspace(scope)&&initialChanges===mutationSeq;
 mode.onchange=()=>{
  const replace=same&&mode.value==='replace';
  wrap.querySelector('[data-copy-fields]').hidden=replace;
  titleInput.disabled=replace;
  wrap.querySelector('[data-replace-warning]').hidden=!replace;
  wrap.querySelector('[data-consent]').textContent=replace?'确认替换当前作品的稿件和共用设定':'确认建立独立作品';
  confirm.checked=false;
  submit.textContent=replace?'备份后替换':'建立独立作品';
 };
 mode.onchange();
}

async function authorReplaceManuscript(imported,wrap,current,sameRevision){
 const close=wrap.querySelector('[data-close]'),submit=wrap.querySelector('[type="submit"]');
 const mode=wrap.querySelector('#manuscriptMode'),confirm=wrap.querySelector('#importConfirm');
 mode.disabled=true;confirm.disabled=true;
 let sent=false;
 try{
  const unchanged=()=>current()&&sameRevision();
  if(!await syncBackend()||!unchanged())throw new Error('原稿尚未保存或已经变化，请重新核对');
  const payload={...imported,version:confirmedState.version,expected_head:confirmedState.head_revision??null,full_state:true};
  delete payload.shared_body_ids;
  // 将稍后才返回的固定长度备份编号也计入提交上限。
  payload.replacement_backup_id='backup_'+'0'.repeat(32);
  if(new Blob([JSON.stringify(payload)]).size>48*1024*1024)throw new Error('稿件数据过大，请从完整备份恢复');
  const scope=authorPortableScope();
  const backup=await durableOperation('/api/backups','POST',{},unchanged);
  if(!authorVerifiedBackup(backup,scope))
   throw new Error('未核对到当前作品的完整备份，已停止替换');
  if(!unchanged())throw new Error('备份期间原稿已变化，请重新打开导入预览');
  payload.replacement_backup_id=backup.id;
  await durableOperation('/api/state','PUT',payload,unchanged,saved=>{
   if(saved?.replacement_backup_id!==backup.id||saved.project?.id!==scope.project_id||
      saved.branch_id!==scope.branch_id||!Number.isSafeInteger(saved.version)||saved.version<payload.version||
      !Array.isArray(saved.chapters)||saved.chapters.length!==payload.chapters.length||
      saved.chapters.some((c,i)=>!c||c.id!==payload.chapters[i].id||c.title!==payload.chapters[i].title||
       c.body!==payload.chapters[i].body||c.status!==payload.chapters[i].status))
    throw new Error('未能核对本次替换结果。');
  },()=>{
   sent=true;close.disabled=true;
  });
  if(!current())return;
  openWorkspaceChapter(state.chapters[0]?.id);render();toast('已先备份原稿，再导入新稿件');
 }catch(error){
  if(sent){
   authorLockCommittedForm(wrap);submit.hidden=true;close.textContent='关闭并核对';
   throw new Error('请关闭窗口并重新打开作品核对保存结果及原稿备份。'+error.message);
  }
  throw error;
 }finally{
  close.disabled=false;
  if(!sent){mode.disabled=false;confirm.disabled=false}
 }
}
