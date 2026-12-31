'use strict';

// 单书备份与恢复。

let authorBackups=[];

function authorReceiveBackups(data){authorBackups=data.backups||[];authorRenderBackups()}

let authorPortableSeq=0;

let authorPortableDialog=null;

let authorPortableObservedScope=null;

const authorPortablePendingKey=KEY+':portable-restore-pending';

const authorPortableUnconfirmedKey=KEY+':portable-restore-unconfirmed';

// 每次校验独占一个键，确认时以同一次写入将临时编号换成待确认回执。
// 仍读取老版本的一份回执和临时编号列表，办完对应事项后再按编号清理。
const authorPortableRecordPrefix=KEY+':portable-restore-entry:';

const authorPortableUnconfirmedMemory=new Map();

const authorPortableCanceling=new Map();

let authorPortableReleasePromise=null;

registerWorkspaceView("backups",()=>`${authorPageHead('备份中心')}
 <section class="studio-backup-split" aria-label="备份与迁移方式">
  <article class="studio-backup-mode-card is-primary">
   <div class="studio-backup-mode-head"><strong>📦 完整作品备份（ZIP 压缩包）</strong><span class="studio-backup-tag">推荐 · 已保存的作品</span></div>
   <p>包含全部正文、历史版本、人物与世界观设定、记忆证据、人物关系网、时间线、任务及审校记录，可恢复为独立作品。未采纳的本机手改、未发消息、离线草稿和离线回收副本请另存。</p>
   <p>压缩包未加密，可能包含导入原件、参考资料、对话和模型任务，请私下保管。</p>
   <div class="studio-backup-mode-actions"><button class="primary-btn" data-action="createBackup">＋ 创建完整备份</button><button class="ghost-btn" data-action="importBackup">从电脑恢复 ZIP</button></div>
  </article>
  <article class="studio-backup-mode-card">
   <div class="studio-backup-mode-head"><strong>📄 轻量稿件包（JSON 文本）</strong><span class="studio-backup-tag">稿件副本</span></div>
   <p>包含当前章节、基础设定、伏笔和记忆。默认导入为独立作品。需要保留卷纲、历史、任务或回收站时，请使用完整备份。</p>
   <div class="studio-backup-mode-actions"><button class="ghost-btn" data-action="exportManuscript">导出稿件 JSON</button><button class="ghost-btn" data-action="importManuscript">导入稿件 JSON</button></div>
  </article>
 </section>
 <div id="portableRestorePending"></div>
 <section class="studio-backup-history-sec"><h3>本机备份历史</h3><div id="backupList"><div class="empty">正在读取备份…</div></div></section>`);

function authorRenderBackups(){
 const host=document.querySelector('#backupList');if(!host)return;
 const issues={
  missing:'文件缺失。请从电脑选择原 ZIP，或为当前作品新建完整备份。',
  changed:'文件大小与记录不符，请选择原来的完整备份 ZIP。',
  unavailable:'文件暂时不可读，请检查文件位置和读取权限。'
 };
 host.innerHTML=authorBackups.map(b=>{
  const reason=issues[b.file_status]||(b.verified===false?'文件未通过校验，请选择另一份完整备份。':'');
  const disabled=reason?' disabled':'';
  return `<article class="backup-row"><div><strong>${esc(b.name||b.id)}</strong><p>${esc(b.created_at||'')} · ${Number(b.size_bytes||b.bytes||0).toLocaleString()} 字节</p>
   <small>${esc(reason||'创建时已校验')} · ${esc(b.project_title||state.project.title)}</small></div>
   <div class="backup-actions"><button class="ghost-btn" data-backup-download="${safeId(b.id)}"${disabled}>下载</button>
   <button class="ghost-btn" data-backup-restore="${safeId(b.id)}"${disabled}>恢复预览</button></div></article>`;
 }).join('')||'<div class="studio-backup-empty-card"><span class="studio-backup-empty-icon" aria-hidden="true">🛡️</span><strong>还没有创建完整作品备份</strong><p>建议在重要改稿、开新卷或切换设备前创建完整备份，并将 ZIP 下载后另存一份。</p><button type="button" class="primary-btn" data-backup-empty-create>＋ 立即创建首份完整备份</button></div>';
 const owner=authorPortableScopeKey();
 const current=button=>button.isConnected&&owner===authorPortableScopeKey();
 host.querySelector('[data-backup-empty-create]')?.addEventListener('click',()=>actions.createBackup?.());
 host.querySelectorAll('[data-backup-download]').forEach(button=>button.onclick=async()=>{
  if(button.disabled||!current(button))return;
  const id=button.dataset.backupDownload;
  button.disabled=true;
  try{
   const response=await fetch(`/api/backups/${encodeURIComponent(id)}/download`);
   if(!response.ok){
    const data=await response.json().catch(()=>({}));
    throw new Error(data.error||'备份下载失败，请重试');
   }
   const blob=await response.blob();
   if(current(button))authorDownloadBlob(`${id}.zip`,blob);
  }catch(error){
   if(current(button)){toast(error.message);await bookNavigation.loadPage()}
  }finally{if(current(button))button.disabled=false}
 });
 host.querySelectorAll('[data-backup-restore]').forEach(button=>button.onclick=()=>{
  if(!button.disabled&&current(button))authorRestoreBackup(button.dataset.backupRestore);
 });
}

function authorVerifiedBackup(receipt,scope){
 const integrity=receipt?.source_integrity;
 return receipt?.verified===true&&receipt.scope==='complete_project'&&
  receipt.project_id===scope.project_id&&receipt.branch_id===scope.branch_id&&
  typeof receipt.id==='string'&&/^backup_[0-9a-f]{32}$/.test(receipt.id)&&
  typeof receipt.sha256==='string'&&/^[0-9a-f]{64}$/.test(receipt.sha256)&&
  Number.isSafeInteger(receipt.size_bytes)&&receipt.size_bytes>0&&
  (integrity==='ok'||(Array.isArray(integrity)&&integrity.length===1&&integrity[0]==='ok'));
}

registerWorkspaceAction("createBackup",async()=>{
 const current=currentNavigation(),readable=authorReadStillCurrent();
 const scope=authorPortableScope();
 const incomplete=new Error('未收到当前作品的完整备份确认，请核对备份列表。');
 let verified=false;
 try{
  await durableOperation('/api/backups','POST',{},null,receipt=>{
   if(!authorVerifiedBackup(receipt,scope))throw incomplete;
   verified=true;
  }).catch(error=>{
   // 即使回执损坏，服务端也可能已提交。只刷新原页面的列表，不自动再次创建。
   if(error!==incomplete)throw error;
  });
  if(!current()||!readable())return;
  await bookNavigation.loadPage();
  if(current()&&readable())toast(verified?'完整备份已经创建并校验':incomplete.message);
 }catch(error){
  if(current()&&readable())toast(verified?'完整备份已创建并校验，请刷新列表核对。':
   `请刷新备份列表核对结果：${error.message}`);
 }
});

function authorRestoreBackup(id){
 const b=authorBackups.find(b=>b.id===id);
 const scope=currentWorkspace(),request={confirm:true,restore_key:crypto.randomUUID()};
 let restoredProject=null;
 authorForm('从备份恢复作品',`<p class="modal-help">将用 ${esc(b?.created_at||'所选时间')} 的完整备份建立一份独立作品。当前作品和历史继续保留。</p>
 <label class="confirmation-check"><input id="restoreConfirm" type="checkbox" required>我确认建立恢复副本</label>`,async w=>{
  if(!w.querySelector('#restoreConfirm').checked)throw new Error('请先确认恢复');
  if(!restoredProject){
   const current=()=>w.isConnected&&isCurrentWorkspace(scope);
   try{
    await durableOperation(`/api/backups/${encodeURIComponent(id)}/restore`,'POST',request,current,result=>{
     const project=result?.project;
     if(result?.restore_key!==request.restore_key||!project?.id||project.id===scope.owner||!project.branch_id||
        result.project_id!==project.id||result.branch_id!==project.branch_id||
        result.state?.project?.id!==project.id||result.state?.branch_id!==project.branch_id){
      const error=new Error('未核对到恢复副本');error.receiptUnknown=true;throw error;
     }
     restoredProject=authorRememberProject(project);
    });
   }catch(error){
    if(!restoredProject){
     if(error.receiptUnknown){
      authorLockCommittedForm(w);
      w.querySelector('[type="submit"]').textContent='核对并重试';
      w.querySelector('[data-close]').textContent='关闭，稍后从书架查看';
      throw new Error('尚未确认是否已建立副本。可在本窗口核对并重试，关闭窗口后请先查看书架。');
     }
     throw error;
    }
   }
   if(!current())return;
  }
  if(!await bookNavigation.switchTo(restoredProject.id)){
   authorLockCommittedForm(w);authorBindOpenRetry(w,restoredProject);
   w.querySelector('[type="submit"]').textContent='重新打开副本';
   throw new Error('恢复副本已建立，但暂时无法打开。请重新打开这份副本，原作品继续保留。');
  }
  toast('恢复副本已打开，原作品继续保留');
 },'建立恢复副本');
}


function authorPortableScope(){
 return {project_id:requestedProject||state.project?.id||'default-project',
  branch_id:state.branch_id||state.project?.branch_id||'main'};
}

function authorPortableScopeKey(scope=authorPortableScope()){
 return JSON.stringify([scope.project_id,scope.branch_id]);
}

function authorPortableHeaders(scope){
 return {'X-Moyu-Project':scope.project_id,'X-Moyu-Branch':scope.branch_id};
}

function authorPortableStored(key){
 try{return JSON.parse(storage.get(key)||'null')}catch{return null}
}

function authorPortableRecords(){
 const records=new Map();
 const legacy=authorPortableStored(authorPortableUnconfirmedKey);
 for(const entry of [...(Array.isArray(legacy)?legacy:[]),...authorPortableUnconfirmedMemory.values()]){
  if(entry?.preview_id)records.set(entry.preview_id,entry);
 }
 const saved=authorPortableStored(authorPortablePendingKey);
 if(saved?.request?.preview_id)records.set(saved.request.preview_id,{pending:saved});
 try{
  for(let index=0;index<localStorage.length;index++){
   const key=localStorage.key(index);
   if(!key?.startsWith(authorPortableRecordPrefix))continue;
   const token=key.slice(authorPortableRecordPrefix.length),entry=authorPortableStored(key);
   if((entry?.pending?.request?.preview_id||entry?.preview_id)===token)records.set(token,entry);
  }
 }catch{}
 return records;
}

function authorPortableUnconfirmed(){
 return [...authorPortableRecords().values()].filter(entry=>!entry.pending&&
  typeof entry.preview_id==='string'&&/^restore_preview_[a-f0-9]{32}$/.test(entry.preview_id)&&
  typeof entry.scope?.project_id==='string'&&typeof entry.scope?.branch_id==='string'&&
  !windowDrafts.liveWriter(entry.writer));
}

function authorWritePortableUnconfirmed(entry){
 if(!windowDrafts.markWriter()||!storage.set(authorPortableRecordPrefix+entry.preview_id,JSON.stringify(entry)))
  throw new Error('浏览器暂时无法保留备份校验身份，请稍后重试，ZIP 仍保留在电脑上。');
}

function authorRememberPortableUnconfirmed(preview,scope){
 const entry={preview_id:preview.preview_id,scope:{...scope},expires_at:preview.expires_at||null,writer:windowDrafts.writer};
 const previous=authorPortableRecords().get(entry.preview_id);
 if(previous?.pending||windowDrafts.liveWriter(previous?.writer))return;
 authorPortableUnconfirmedMemory.set(entry.preview_id,entry);
 authorWritePortableUnconfirmed(entry);
 authorPortableUnconfirmedMemory.delete(entry.preview_id);
}

function authorForgetPortableUnconfirmed(token){
 authorPortableUnconfirmedMemory.delete(token);
 const legacy=authorPortableStored(authorPortableUnconfirmedKey);
 if(Array.isArray(legacy)&&legacy.some(row=>row?.preview_id===token)&&
    !storage.set(authorPortableUnconfirmedKey,JSON.stringify(legacy.filter(row=>row?.preview_id!==token))))
  throw new Error('无法清除旧预览编号，请稍后重试。');
 const key=authorPortableRecordPrefix+token;
 if(authorPortableStored(key)?.preview_id===token){
  storage.remove(key);
  if(authorPortableStored(key)?.preview_id===token)throw new Error('暂时无法清除备份预览编号，请稍后重试。');
 }
}

function authorCancelPortable(preview,scope){
 if(!preview?.preview_id)return Promise.resolve();
 const token=preview.preview_id;
 if(authorPortableCanceling.has(token))return authorPortableCanceling.get(token);
 const entry=authorPortableRecords().get(token);
 if(windowDrafts.liveWriter(entry?.writer))return Promise.reject(new Error('请到正在使用这份备份的窗口关闭预览。'));
 try{authorRememberPortableUnconfirmed(preview,scope)}catch{}
 const cancel=authorJSON('/api/backups/import/cancel',{method:'POST',headers:authorPortableHeaders(scope),
  body:JSON.stringify({preview_id:token})}).then(()=>{
   authorForgetPortableUnconfirmed(token);authorRenderPortablePending();
  }).finally(()=>authorPortableCanceling.delete(token));
 authorPortableCanceling.set(token,cancel);return cancel;
}

function authorAbandonedPortablePreviews(){
 const active=authorPortableDialog?.preview?.preview_id;
 return authorPortableUnconfirmed().filter(entry=>entry.preview_id!==active);
}

function authorReleasePortablePreviews(){
 if(authorPortableReleasePromise)return authorPortableReleasePromise;
 const release=(async()=>{
  while(true){
   const entries=authorAbandonedPortablePreviews();if(!entries.length)return;
   for(const entry of entries){
    if(!authorBackgroundReadsAllowed())return;
    if(!authorPortableRecords().get(entry.preview_id)?.pending)await authorCancelPortable(entry,entry.scope);
   }
  }
 })();
 authorPortableReleasePromise=release.finally(()=>{authorPortableReleasePromise=null});
 return authorPortableReleasePromise;
}

function authorInvalidatePortablePreview(){
 ++authorPortableSeq;
 const dialog=authorPortableDialog;authorPortableDialog=null;
 if(dialog){
  if(!dialog.request)authorCancelPortable(dialog.preview,dialog.scope).catch(()=>authorRenderPortablePending());
  dialog.wrap.remove();
 }
}

function authorSyncPortableScope(){
 const key=authorPortableScopeKey();
 if(authorPortableObservedScope!==key){
  authorPortableObservedScope=key;authorInvalidatePortablePreview();
 }
}

function authorPortablePending(){
 let orphan=null;
 for(const {writer,slot,pending} of authorPortableRecords().values()){
  if(windowDrafts.liveWriter(writer)||!pending?.scope||!pending.request?.preview_id||
    !pending.request.archive_sha256||typeof pending.request.title!=='string')continue;
  if(writer===windowDrafts.writer||slot===windowDrafts.member(authorPortablePendingKey))return pending;
  if(!orphan)orphan=pending;
 }
 return orphan;
}

function authorSavePortablePending(dialog){
 const token=dialog.request.preview_id,key=authorPortableRecordPrefix+token;
 const previous=authorPortableStored(key);
 if(windowDrafts.liveWriter(previous?.writer))throw new Error('请回到正在恢复这份备份的窗口确认结果。');
 const pending={scope:dialog.receiptScope||dialog.scope,request:dialog.request,filename:dialog.filename,project:dialog.project||null};
 const entry={writer:windowDrafts.writer,slot:windowDrafts.member(authorPortablePendingKey),pending};
 if(!windowDrafts.markWriter()||!storage.set(key,JSON.stringify(entry)))
  throw new Error('浏览器暂时无法保存恢复身份，请稍后重试，文件仍保留在电脑上。');
 if(authorPortableStored(authorPortablePendingKey)?.request?.preview_id===token)storage.remove(authorPortablePendingKey);
}

function authorForgetPortablePending(token){
 if(authorPortableStored(authorPortablePendingKey)?.request?.preview_id===token)storage.remove(authorPortablePendingKey);
 const key=authorPortableRecordPrefix+token;
 const entry=authorPortableStored(key);
 if(entry?.pending?.request?.preview_id===token&&!windowDrafts.liveWriter(entry.writer)){
  authorForgetPortableUnconfirmed(token);
  storage.remove(key);
 }
}

async function authorRefreshPortableRecovery(){
 const host=document.querySelector('#portableRestorePending');
 if(!host||!authorBackgroundReadsAllowed())return;
 // 另一窗口可能已意外退出。先向浏览器核实它是否仍有锁，不能按时间猜测。
 if([...authorPortableRecords().values()].some(entry=>windowDrafts.liveWriter(entry.writer))){
  await windowDrafts.clearAbandonedWriters();
  if(!host.isConnected||view!=='backups'||!authorBackgroundReadsAllowed())return;
 }
 authorRenderPortablePending();
 if(!authorPortableDialog&&!authorPortablePending()&&authorAbandonedPortablePreviews().length){
  try{await authorReleasePortablePreviews()}catch{} // 保留编号，操作区继续提供手动重试。
  if(host.isConnected)authorRenderPortablePending();
 }
}

// 校验本次选择的编号，防止两扇窗口恢复同一 ZIP 时打开对方的副本。
function authorPortableReceipt(scope,request,result,{retired=false,removed=false}={}){
 const valid=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
 const invalid=()=>new Error('未核对到本次恢复的副本，已保留记录，请再确认保存结果。');
 if(!result?.preview_id||result.preview_id!==request.preview_id)
  throw new Error('未收到本次恢复的确认编号，已保留记录。请核对书架并确认服务已更新。');
 if(removed){
  if(!valid(result.project_id)||result.project_id===scope.project_id||result.project||result.state)throw invalid();
  return null;
 }
 const project=result.project;
 if(!valid(project?.id)||project.id===scope.project_id||!valid(project.branch_id))throw invalid();
 // 原书移除后，服务只返回书架上的副本资料，不再读取正文。
 if(retired){
  if(result.state!==undefined||result.project_id!==undefined)throw invalid();
 }else if(result.archive_sha256!==request.archive_sha256||result.project_id!==project.id||
    result.branch_id!==project.branch_id||result.state?.project?.id!==project.id||
    result.state.branch_id!==project.branch_id)throw invalid();
 return project;
}

async function authorPortableStatus(scope,request,project){
 const status=await authorJSON('/api/backups/import/status',{method:'POST',
  headers:authorPortableHeaders(scope),body:JSON.stringify(request)});
 if(typeof status?.saved!=='boolean'||
    (status.retired_scope!==undefined&&typeof status.retired_scope!=='boolean')||
    (!status.saved&&(typeof status.preview_available!=='boolean'||status.result!==undefined)))
  throw new Error('未取得完整的恢复结果，已保留记录，请稍后再试。');
 const removed=status.saved&&status.result?.removed===true;
 const saved=status.saved?authorPortableReceipt(scope,request,status.result,{retired:status.retired_scope,removed}):null;
 const savedId=removed?status.result.project_id:saved?.id;
 if(project?.id&&(savedId!==project.id||(saved&&project.branch_id&&project.branch_id!==saved.branch_id)))
  throw new Error('上次建立的副本与当前回执不一致，请核对书架，已保留原记录。');
 const blocked=removed?'上次已建立的副本已被移除。':
  status.retired_scope&&!status.saved?'原作品已移除，未查到已建立的副本。':'';
 return {project:saved,blocked:blocked&&blocked+' 重新选择时会再次核对上次结果。'};
}

// 作品可能在恢复成功后、回执送达前被移除。先按旧编号核对，不在当前书中重放。
async function authorResumePortable(pending){
 const same=authorPortableScopeKey(pending.scope)===authorPortableScopeKey();
 if(!pending.project&&same&&!state.empty_workspace)return authorPortablePreview(pending.filename,null,pending);
 const current=currentNavigation(),sequence=authorPortableSeq;
 const alive=()=>current()&&sequence===authorPortableSeq;
 try{
  const {project,blocked}=await authorPortableStatus(pending.scope,pending.request,pending.project);
  if(!alive())return;
  if(blocked)return authorPortablePreview(pending.filename,null,pending,blocked);
  if(project)return authorPortablePreview(pending.filename,null,{...pending,project:pending.project||project});
  if(!same){
   if(!await bookNavigation.switchTo(pending.scope.project_id))return;
   if(authorPortableScopeKey(pending.scope)!==authorPortableScopeKey())return toast('请回到原作品的相同版本确认恢复');
  }
  authorPortablePreview(pending.filename,null,pending);
 }catch(error){if(alive())toast('上次恢复结果仍待核对，已保留记录。'+error.message)}
}

function authorRenderPortablePending(){
 const host=document.querySelector('#portableRestorePending');if(!host)return;
 const pending=authorPortablePending();
 if(!pending){
  if(!authorAbandonedPortablePreviews().length){host.innerHTML='';return}
  host.innerHTML='<section class="portable-recovery"><strong>上次校验的备份预览仍保留</strong><p>释放旧预览后，可以重新选择完整备份。原作品继续保留。</p><p class="form-error" role="alert"></p><button type="button" class="ghost-btn" data-portable-release>释放旧预览</button></section>';
  const button=host.querySelector('[data-portable-release]');
  button.onclick=async()=>{
   button.disabled=true;
   try{await authorReleasePortablePreviews();authorRenderPortablePending()}
   catch(error){
    if(button.isConnected){host.querySelector('.form-error').textContent=error.message;button.disabled=false}
   }
  };
  return;
 }
 host.innerHTML=`<section class="portable-recovery"><strong>${pending.project?'恢复副本已建立':'上次恢复的保存结果尚待确认'}</strong>
  <p>${esc(pending.request.title)}</p><button type="button" class="ghost-btn" data-portable-resume>
  ${pending.project?'重新打开副本':'确认上次恢复结果'}</button></section>`;
 host.querySelector('[data-portable-resume]').onclick=()=>authorResumePortable(pending);
}

registerWorkspaceAction("importBackup",async()=>{
 const pending=authorPortablePending();
 if(pending)return authorResumePortable(pending);
 authorInvalidatePortablePreview();
 try{
  await authorReleasePortablePreviews();
  if(!windowDrafts.markWriter())throw new Error('浏览器暂时无法保留备份校验身份，请稍后重试。');
  document.querySelector('#backupFileInput').click();
 }catch(error){authorRenderPortablePending();toast(`旧预览尚未释放：${error.message}`)}
});

document.querySelector('#backupFileInput').onchange=async event=>{
 const file=event.target.files?.[0];event.target.value='';if(!file)return;
 const pending=authorPortablePending();
 if(pending)return authorResumePortable(pending);
 authorSyncPortableScope();authorInvalidatePortablePreview();
 const sequence=authorPortableSeq,scope=authorPortableScope();
 const current=()=>sequence===authorPortableSeq&&authorPortableScopeKey(scope)===authorPortableScopeKey();
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.portablePreview='1';
 wrap.innerHTML='<div class="modal portable-restore-modal"><h3>校验完整备份</h3><p class="modal-help portable-filename"></p><p role="status">正在读取并校验 ZIP…</p><p class="form-error" role="alert"></p><div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button></div></div>';
 wrap.querySelector('.portable-filename').textContent=file.name;document.body.append(wrap);
 authorPortableDialog={wrap,scope,filename:file.name};
 wrap.querySelector('[data-close]').onclick=authorInvalidatePortablePreview;
 const samePage=authorReadStillCurrent();
 let preview,requestPreview;
 try{
  if(!backendOnline)throw new Error('请先恢复连接，再校验完整备份');
  if(file.size>32*1024*1024)throw new Error('完整备份 ZIP 超过支持大小，最多 32 MiB');
  await authorReleasePortablePreviews();if(!current())return;
  if(!windowDrafts.markWriter())throw new Error('浏览器暂时无法保留备份校验身份，请稍后重试。');
  const data_base64=bytesToBase64(new Uint8Array(await file.arrayBuffer()));if(!current())return;
  requestPreview={preview_id:'restore_preview_'+crypto.randomUUID().replace(/-/g,''),
   expires_at:new Date(Date.now()+30*60*1000).toISOString()};
  authorRememberPortableUnconfirmed(requestPreview,scope);
  authorPortableDialog.preview=requestPreview;
  preview=await authorJSON('/api/backups/import/preview',{method:'POST',headers:authorPortableHeaders(scope),
   body:JSON.stringify({filename:file.name,data_base64,preview_id:requestPreview.preview_id})});
  if(preview?.preview_id!==requestPreview.preview_id||
     typeof preview.archive_sha256!=='string'||!/^[a-f0-9]{64}$/.test(preview.archive_sha256))
   throw new Error('未收到当前 ZIP 的完整预览，请重新选择。');
  authorRememberPortableUnconfirmed(preview,scope);
  if(!current()||!wrap.isConnected){await authorCancelPortable(preview,scope);return}
  authorPortableDialog.preview=preview;wrap.remove();authorPortableDialog=null;
  authorPortablePreview(file.name,preview);
 }catch(error){
  // 刷新时旧页的校验请求可能先于 pagehide 中断。编号已在上传前记录，交给新页释放。
  if(!authorBackgroundReadsAllowed())return;
  // 有退出确认时两种选择都可能标成已拦截。旧请求不抢发清理，留下的页面仍可点关闭。
  if(samePage()&&(requestPreview||preview))authorCancelPortable(requestPreview||preview,scope).catch(()=>authorRenderPortablePending());
  if(current()&&wrap.isConnected){
   wrap.querySelector('[role="status"]').textContent='完整备份尚未恢复';
   wrap.querySelector('.form-error').textContent=error.message;
  }
 }
};

function authorPortablePreview(filename,preview,pending=null,blocked=''){
 authorSyncPortableScope();authorInvalidatePortablePreview();
 const sequence=authorPortableSeq,receiptScope=pending?.scope||authorPortableScope();
 const scope=pending?.project||blocked?authorPortableScope():receiptScope;
 if(authorPortableScopeKey(scope)!==authorPortableScopeKey()){
  toast('请回到发起恢复的作品和版本，在备份中心确认结果');authorRenderPortablePending();return;
 }
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.dataset.portablePreview='1';
 const dialog={wrap,scope,receiptScope,preview,filename,request:pending?.request||null,project:pending?.project||null};
 if(pending){
  if(!authorPortableRecords().get(pending.request.preview_id)?.pending){authorRenderPortablePending();return}
  try{authorSavePortablePending(dialog)}catch(error){toast(error.message);authorRenderPortablePending();return}
 }
 authorPortableDialog=dialog;
 const current=()=>authorPortableDialog===dialog&&wrap.isConnected&&sequence===authorPortableSeq&&
  authorPortableScopeKey(scope)===authorPortableScopeKey();
 const counts=preview?.counts||{},labels={branches:'分支',chapters:'章节',revisions:'正文版本',
  reference_documents:'参考书',jobs:'历史任务',planning_workflows:'创作规划'};
 const defaults=preview?.compatibility?.absent_known_additive_tables||[];
 const upgraded=preview?.compatibility?.defaults_applied||[];
 wrap.innerHTML=`<form class="modal portable-restore-modal"><h3>从完整备份恢复作品</h3>
  <p class="modal-help portable-filename">${esc(filename||'完整备份 ZIP')}</p>
  ${preview?`<dl class="portable-summary"><dt>原作品</dt><dd>${esc(preview.source?.title||'')}</dd>
   <dt>备份时间</dt><dd>${esc(preview.source?.created_at||'')}</dd></dl>
   <dl class="portable-counts">${Object.entries(labels).map(([key,label])=>`<div><dt>${label}</dt><dd>${Number(counts[key]||0).toLocaleString()}</dd></div>`).join('')}</dl>
   ${defaults.length?'<p class="modal-help">这份旧备份缺少后来新增的空资料表，恢复时会建立空表。</p>':''}
   ${upgraded.length?'<p class="modal-help">这份旧备份缺少部分新版设置。恢复时会采用默认值，请在副本中核对作品档案、文风和写作搭档偏好。</p>':''}`:
   `<p class="modal-help">${esc(blocked||'继续确认上次保存的结果，同一次确认只会建立一份副本。')}</p>`}
  <label>恢复后的作品名<input id="portableRestoreTitle" maxlength="400" value="${esc(pending?.request.title||preview?.restore_title||'')}" ${pending?'readonly':''} required></label>
  <p class="modal-help">正文、历史和资料会恢复为独立作品。旧任务和规划只供阅读；密钥需要重新配置。</p>
  <label class="confirmation-check"><input id="portableRestoreConfirm" type="checkbox" ${pending?'checked disabled':''}>我确认建立独立作品</label>
  <p class="form-error" role="alert"></p><div class="modal-actions"><button type="button" class="ghost-btn" data-close>关闭</button>
  <button type="button" class="ghost-btn" data-reselect ${dialog.project&&!blocked?'hidden':''}>重新选择 ZIP</button>
  <button type="submit" class="primary-btn" ${blocked?'hidden disabled':''}>${dialog.project?'重新打开副本':pending?'确认保存结果':'建立独立作品'}</button></div></form>`;
 document.body.append(wrap);
 wrap.querySelector('[data-close]').onclick=()=>{
  authorInvalidatePortablePreview();authorRenderPortablePending();
 };
 wrap.querySelector('[data-reselect]').onclick=async()=>{
  const reselect=wrap.querySelector('[data-reselect]');reselect.disabled=true;
  try{
   const token=dialog.request?.preview_id||preview?.preview_id;
   if(token)await authorCancelPortable({preview_id:token},receiptScope);
   if(dialog.request){
    const status=await authorPortableStatus(receiptScope,dialog.request,dialog.project);
    if(!current())return;
    if(status.blocked&&!blocked)return authorPortablePreview(filename,null,
     {scope:receiptScope,request:dialog.request,project:dialog.project},status.blocked);
    if(status.project){
     dialog.project=authorRememberProject(status.project);authorSavePortablePending(dialog);
     authorPortablePreview(filename,null,{scope:receiptScope,request:dialog.request,project:dialog.project});
     return;
    }
   }
   if(!current())return;
   authorForgetPortablePending(token);
   authorInvalidatePortablePreview();authorRenderPortablePending();document.querySelector('#backupFileInput').click();
  }catch(error){if(current())wrap.querySelector('.form-error').textContent=error.message}
  finally{if(current())reselect.disabled=false}
 };
 const form=wrap.querySelector('form'),button=form.querySelector('[type="submit"]');
 form.onsubmit=async event=>{
  event.preventDefault();if(blocked||button.disabled||!current())return;
  const errorBox=wrap.querySelector('.form-error');errorBox.textContent='';
  button.disabled=true;
  const committed=result=>{
   const project=authorPortableReceipt(receiptScope,dialog.request,result);
   dialog.project=authorRememberProject(project);authorSavePortablePending(dialog);
  };
  try{
   if(!dialog.request){
    const title=wrap.querySelector('#portableRestoreTitle').value.trim();
    if(!title||Array.from(title).length>200)throw new Error('作品名需要 1 到 200 字');
    if(!wrap.querySelector('#portableRestoreConfirm').checked)throw new Error('请先确认建立独立作品');
    dialog.request={preview_id:preview.preview_id,archive_sha256:preview.archive_sha256,title,confirm:true};
    try{authorSavePortablePending(dialog)}catch(error){dialog.request=null;throw error}
    try{authorForgetPortableUnconfirmed(preview.preview_id)}catch{}
    wrap.querySelector('#portableRestoreTitle').readOnly=true;
    wrap.querySelector('#portableRestoreConfirm').disabled=true;
    button.textContent='正在建立副本…';
    try{await durableOperation('/api/backups/import/apply','POST',dialog.request,current,committed)}
    catch(error){if(!dialog.project)throw error}
   }else if(!dialog.project){
    button.textContent='正在确认保存结果…';
    try{
     await durableOperation('/api/backups/import/apply','POST',dialog.request,current,committed);
    }catch(error){
     if(!dialog.project){
      if(!current())return;
      const status=await authorPortableStatus(receiptScope,dialog.request,null);
      if(!current())return;
      if(status.blocked)return authorPortablePreview(filename,null,{scope:receiptScope,request:dialog.request},status.blocked);
      if(!status.project)throw error;
      dialog.project=authorRememberProject(status.project);authorSavePortablePending(dialog);
     }
    }
   }else{
    const status=await authorPortableStatus(receiptScope,dialog.request,dialog.project);
    if(!current())return;
    if(status.blocked)return authorPortablePreview(filename,null,
     {scope:receiptScope,request:dialog.request,project:dialog.project},status.blocked);
   }
   if(!current())return;
   authorRememberProject(dialog.project);
   prepareRestoredBranch(dialog.project);
   button.textContent='正在打开副本…';
   if(!await bookNavigation.switchTo(dialog.project.id)){
    authorPortablePreview(filename,null,{scope:receiptScope,request:dialog.request,project:dialog.project});
    const retry=authorPortableDialog;
    if(retry)retry.wrap.querySelector('.form-error').textContent='副本已经建立，暂时无法打开；请重新打开副本';
    return;
   }
   authorForgetPortablePending(dialog.request.preview_id);wrap.remove();toast('完整备份已恢复为独立作品');
  }catch(error){
   if(current()){
    errorBox.textContent=error.message;
    button.textContent=dialog.project?'重新打开副本':dialog.request?'确认保存结果':'建立独立作品';
   }
  }finally{if(current())button.disabled=false}
 };
}
