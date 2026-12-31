'use strict';

// 通用表单、下载与文本工具。

// 排队只保证两个窗口不会同时写入。轮到下一个窗口时，它看到的设置仍可能是旧值。
// 网页版在独立的读写事务中预约下一次写入，写完设置再公布编号。同一站点只留
// 一条最近的随机编号和时间，不复制书名、正文或设置。桌面程序只有一个编辑窗口。
let authorSettingsJournal;
function authorOpenSettingsJournal(){
 if(!authorSettingsJournal){
  const ready=new Promise((resolve,reject)=>{
   const request=globalThis.indexedDB.open('moyu.studio.settings',1);
   request.onupgradeneeded=()=>request.result.createObjectStore('receipt');
   request.onerror=request.onblocked=()=>reject(new Error('暂时无法核对窗口间的设置。请关闭多余窗口后重试。'));
   request.onsuccess=()=>{
    const db=request.result;
    if(ready!==authorSettingsJournal){db.close();return}
    const reset=()=>{if(ready===authorSettingsJournal)authorSettingsJournal=null};
    db.onclose=reset;
    db.onversionchange=()=>{db.close();reset()};
    resolve(db);
   };
  });
  authorSettingsJournal=ready;
  ready.catch(()=>{if(ready===authorSettingsJournal)authorSettingsJournal=null});
 }
 return authorSettingsJournal;
}

async function authorCommitSettings(save){
 if(!['http:','https:'].includes(globalThis.location?.protocol)||!globalThis.indexedDB?.open)return save();
 const db=await authorOpenSettingsJournal(),key='moyu.studio.settingsReceipt';
 const message='另一窗口的设置暂未同步，请核对后再试。';
 for(const delay of [0,4,8,16,32,64,128,256]){
  if(delay)await new Promise(resolve=>{setTimeout(resolve,delay)});
  const ticket=await new Promise((resolve,reject)=>{
   const tx=db.transaction('receipt','readwrite'),store=tx.objectStore('receipt');
   const request=store.get('last');
   let ticket=null;
   tx.onabort=()=>reject(new Error('本机暂时无法核对设置，请重新读取后再试。'));
   tx.oncomplete=()=>resolve(ticket);
   request.onsuccess=()=>{
    try{
     const last=request.result,previous=localStorage.getItem(key),now=Date.now();
     // 清空缓存或进程意外结束时，未交接的编号不能永久锁住设置。
     if(last&&last.id!==previous&&Math.abs(now-last.at)<10000)return;
     if(!previous){
      // 先确认本机能放下同样长度的标记。标记本身没有用户内容。
      const initial=crypto.randomUUID();
      localStorage.setItem(key,initial);
      if(localStorage.getItem(key)!==initial)throw new Error(message);
     }
     ticket={id:crypto.randomUUID(),at:now};
     store.put(ticket,'last');
    }catch{tx.abort()}
   };
  });
  if(!ticket)continue;
  // 事务完成前不改设置。页面若在等待中被挂起，不能带着过期编号继续写。
  if(Math.abs(Date.now()-ticket.at)>=10000)throw new Error(message);
  try{return save()}
  finally{
   // 设置有自己的读回确认。末尾标记失败不能据此重做一次新增或统计。
   let published=false;
   try{
    localStorage.setItem(key,ticket.id);
    published=localStorage.getItem(key)===ticket.id;
   }catch{/* 本窗已按各自的保存结果处理 */}
   if(!published&&typeof toast==='function')toast('窗口间的设置尚未同步，请暂时只在本窗口编辑。',4500);
  }
 }
 throw new Error(message);
}


// 目标设置遇到另一窗口写入时提示重试。连续输入的角色要求要按书排队，轮到时再合并。
async function authorWithLocalSettingsLock(key,save,wait=false){
 const locks=globalThis.navigator?.locks;
 if(!locks?.request)return authorCommitSettings(save);
 return locks.request(key,wait?{}:{ifAvailable:true},async lock=>{
  if(!lock)throw new Error('另一窗口正在保存，请核对设置后再试。');
  // 不沿用点击事件所在任务的存储快照。锁内再进入一次事件循环后读取并核对。
  await new Promise(resolve=>{setTimeout(resolve,0)});
  const result=await authorCommitSettings(save);
  // 先让浏览器提交本轮存储变更，再把写入权交给别的窗口。
  await new Promise(resolve=>{setTimeout(resolve,0)});
  return result;
 });
}

function authorOutlineScopeKey(){return `${requestedProject||''}:${state.branch_id||'main'}`}

function authorTreeSvgIcon(kind){
 const paths={
  volume:'<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H12v10H5.5A1.5 1.5 0 0 1 4 12.5v-7Z"/><path d="M4 12.5A1.5 1.5 0 0 1 5.5 11H12"/>',
  folder:'<path d="M2.5 5a1.2 1.2 0 0 1 1.2-1.2h2.7l1.2 1.3h4.7a1.2 1.2 0 0 1 1.2 1.2v5a1.2 1.2 0 0 1-1.2 1.2H3.7a1.2 1.2 0 0 1-1.2-1.2V5Z"/>',
  outline:'<rect x="3" y="2.5" width="10" height="11" rx="1.4"/><path d="M5.5 6h5M5.5 8.5h5M5.5 11h3"/>',
  stage:'<circle cx="4.5" cy="4.5" r="1.5"/><circle cx="11.5" cy="11.5" r="1.5"/><path d="M6 4.5h3.5a2 2 0 0 1 0 4H6.5a2 2 0 0 0 0 4H10"/>',
  master:'<path d="M8 2.5 13 5.2v5.6L8 13.5 3 10.8V5.2L8 2.5Z"/><path d="M3 5.2 8 8l5-2.8M8 8v5.5"/>',
  doc:'<path d="M4 2.5h5.2L12.5 5.8v7.7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"/><path d="M9 2.5v3.5h3.5"/>',
  trash:'<path d="M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.7 9h6.6l.7-9M6.5 7v4M9.5 7v4"/>',
  check:'<path d="m3.5 8.5 3 3 6-6.5"/>',
  scenes:'<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M6.5 6.5v6.5"/>',
  shield:'<path d="M8 2.2 13 4.2v3.7c0 3-2.1 5.1-5 6-2.9-.9-5-3-5-6V4.2L8 2.2Z"/><path d="m5.8 8 1.6 1.6 3-3.1"/>'
 };
 return `<svg class="studio-tree-svg" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[kind]||paths.doc}</svg>`;
}

function authorRenderAuditMarkdown(raw){
 const src=String(raw||'').replace(/\r\n?/g,'\n').trim();
 if(!src)return '';
 const inline=txt=>esc(txt).replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>').replace(/`([^`]+)`/g,'<code>$1</code>');
 const lines=src.split('\n');
 const out=[];
 let inList=false;
 const closeList=()=>{if(inList){out.push('</ul>');inList=false}};
 for(const rawLine of lines){
  const line=rawLine.trim();
  if(!line){closeList();continue}
  const hMatch=line.match(/^#{1,4}\s+(.+)$/);
  if(hMatch){closeList();out.push(`<h5 class="studio-audit-md-h">${inline(hMatch[1])}</h5>`);continue}
  const liMatch=line.match(/^(?:[-*•]|\d+[.、])\s+(.+)$/);
  if(liMatch){
   if(!inList){out.push('<ul class="studio-audit-md-list">');inList=true}
   out.push(`<li>${inline(liMatch[1])}</li>`);
   continue;
  }
  closeList();
  out.push(`<p class="studio-audit-md-p">${inline(line)}</p>`);
 }
 closeList();
 return out.join('');
}

function authorParsePrivateSSEBlock(part){
 let evName='';const dataLines=[];
 for(const l of String(part||'').split(/\r?\n/)){
  if(l.startsWith('event:'))evName=l.slice(6).trim();
  else if(l.startsWith('data:'))dataLines.push(l.slice(5).trimStart());
 }
 if(evName==='done'||evName==='reconnect')return {done:true,evName,text:''};
 if(!dataLines.length)return {done:false,evName,text:''};
 try{
  const ev=JSON.parse(dataLines.join('\n'));
  if((evName==='delta'||(!evName&&Number.isInteger(ev.seq)))&&typeof ev.text==='string')return {done:false,evName,text:ev.text};
 }catch{}
 return {done:false,evName,text:''};
}

const AUTHOR_SUBNAV_GROUPS=[
 [
  ['world','📚 设定库'],['memory','🧠 记忆中枢'],['blueprint','🧭 故事规划'],
  ['plot','🚩 情节与伏笔'],['story','🕸 故事结构'],['search','🔎 全文搜索']
 ],
 [
  ['assistant','🤖 四角色接力'],['consistency','🛡 一致性'],['prompts','⚡ 提示词工坊'],
  ['inbox','📥 全书待办'],['tasks','⏳ 生成任务'],['backups','💾 备份中心'],
  ['references','📖 旧书参考'],['dashboard','📊 项目概览'],['settings','⚙️ 模型与风格']
 ]
];

function authorBuildSubpageNavHtml(){
 if(view==='library'||view==='editor'||authorIsHubConnectionsMode())return '';
 const group=AUTHOR_SUBNAV_GROUPS.find(g=>g.some(([k])=>k===view))||AUTHOR_SUBNAV_GROUPS[1];
 return `<nav class="studio-subpage-nav" aria-label="模块快捷切换">
  <button type="button" class="studio-subnav-back" data-subpage-back-editor>← 返回创作台</button>
  <div class="studio-subnav-pills">${group.map(([k,label])=>`<button type="button" class="studio-subnav-pill${k===view?' is-active':''}" data-subpage-view="${k}" aria-current="${k===view?'page':'false'}">${label}</button>`).join('')}</div>
 </nav>`;
}

function authorEnsureSubpageNav(){
 if(view==='library'||view==='editor'||authorIsHubConnectionsMode())return;
 const mainEl=document.querySelector('#main');
 if(!mainEl||mainEl.querySelector('.studio-subpage-nav'))return;
 const html=authorBuildSubpageNavHtml();
 if(html)mainEl.insertAdjacentHTML('afterbegin',html);
}

function authorPageHead(title,actions=''){
 return `${authorBuildSubpageNavHtml()}<div class="view-head"><div><h2>${title}</h2></div><div class="view-head-actions">${actions}</div></div>`;
}

function authorParseBranchLinesText(raw){
 return String(raw||'').split(/\n+/).map(line=>line.trim()).filter(Boolean).map((line,idx)=>{
  const m=line.split(/[：:]/);
  return m.length>=2?{name:m[0].trim(),overview:m.slice(1).join('：').trim()}:{name:`支线 ${idx+1}`,overview:line};
 });
}

function authorParseLinesArray(raw){
 return String(raw||'').split(/\n+/).map(s=>s.trim()).filter(Boolean);
}

// 这些输入在点保存之前不属于正文草稿。只比较仍打开的表单，按加载或回执确认的值判断。
// 文风卡片在读回后重绘，作者在等待时输入的文字保留在 value，已读档案在 defaultValue。
function authorFormHasEdits(form){
 for(const field of form.querySelectorAll('input,textarea,select')){
  if(field.tagName==='SELECT'){
   const options=[...field.options];
   const first=!field.multiple&&!options.some(o=>o.defaultSelected);
   if(options.some((o,i)=>o.selected!==(first?i===0:o.defaultSelected)))return true;
  }else if(field.type==='checkbox'){
   if(field.checked!==field.defaultChecked)return true;
  }else{
   const original=field.type==='text'?field.defaultValue.replace(/[\r\n]/g,''):field.defaultValue;
   if(field.value!==original)return true;
  }
 }
 return false;
}

registerWorkspaceExitCheck('editor-forms',()=>{
 const text=document.querySelector('[data-text-request][open] [data-text-input]');
 if(text&&text.value!==text.defaultValue)return true;
 if(document.querySelector('[data-voice-writing],.studio-recap-modal [data-vol-recap-save]:disabled,:is([data-project-profile],[data-plot-form],[data-manual-book],[data-writing-form]) [type="submit"]:disabled'))return true;
 const forms=document.querySelectorAll('.story-modal,.studio-recap-modal,.studio-voice-card,[data-project-profile],[data-plot-form],[data-manual-book],[data-writing-form]');
 for(const form of forms){
  if(authorFormHasEdits(form))return true;
 }
 return false;
});

const authorFormScopes=new WeakMap();

// 创建或恢复已提交，第一次打开副本可能因服务断开失败。重试仅对已知副本重新绑定，
// 原表单内容保持锁定，不能重发创建请求。
function authorBindOpenRetry(wrap,project){
 if(requestedProject===project?.id&&authorFormScopes.has(wrap))
  authorFormScopes.set(wrap,currentWorkspace());
}

function authorLockCommittedForm(wrap){
 wrap.querySelectorAll('input,textarea,select,[data-import-split],[data-import-merge]').forEach(control=>control.disabled=true);
}

function authorForm(title,body,submit,label='保存'){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';wrap.innerHTML=`<form class="modal author-form"><h3>${esc(title)}</h3>${body}
 <p class="form-error" role="alert"></p><div class="modal-actions"><button class="ghost-btn" type="button" data-close>取消</button><button class="primary-btn" type="submit">${label}</button></div></form>`;
 // 分卷、章纲、交接、设定等弹窗只有点保存后才纳入作品草稿。
 if(wrap.querySelector('textarea:not([readonly])'))wrap.dataset.writingForm='';
 authorFormScopes.set(wrap,currentWorkspace());
 document.body.append(wrap);wrap.querySelector('[data-close]').onclick=()=>wrap.remove();
 wrap.querySelector('form').onsubmit=async event=>{
  event.preventDefault();const button=wrap.querySelector('[type="submit"]');
  if(!wrap.isConnected||button.disabled)return;
  button.disabled=true;
  try{requireWorkspace(authorFormScopes.get(wrap));await submit(wrap);wrap.remove()}catch(error){wrap.querySelector('.form-error').textContent=error.message;button.disabled=false}
 };
 return wrap;
}

function authorDownloadBlob(name,blob){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}

function bytesToBase64(bytes){
 let output='';for(let start=0;start<bytes.length;start+=32768)output+=String.fromCharCode(...bytes.subarray(start,start+32768));
 return btoa(output);
}

/* ========== Studio 伏笔三栏拖拽看板与大纲拖拽排布 ========== */
const MoyuStudioReorder=(()=>{
 const STAGES=['setup','develop','payoff'];
 function reorderList(items,fromIndex,toIndex){
  const list=Array.isArray(items)?items.slice():[];
  if(!list.length)return list;
  const from=Number(fromIndex),to=Math.max(0,Math.min(list.length-1,Number(toIndex)));
  if(!Number.isInteger(from)||from<0||from>=list.length||!Number.isInteger(to)||from===to)return list;
  const [moved]=list.splice(from,1);
  list.splice(to,0,moved);
  return list;
 }
 function moveChapter(volumes,fromVolId,fromIndex,toVolId,toIndex){
  const next=(Array.isArray(volumes)?volumes:[]).map(v=>({...v,chapters:Array.isArray(v.chapters)?v.chapters.slice():[]}));
  const src=next.find(v=>String(v.id)===String(fromVolId));
  const dst=next.find(v=>String(v.id)===String(toVolId));
  const from=Number(fromIndex);
  if(!src||!dst||!Number.isInteger(from)||from<0||from>=src.chapters.length)return next;
  const [moved]=src.chapters.splice(from,1);
  if(toIndex===null||toIndex===undefined||!Number.isInteger(Number(toIndex))){
   dst.chapters.push(moved);
  }else{
   const clamped=Math.max(0,Math.min(dst.chapters.length,Number(toIndex)));
   dst.chapters.splice(clamped,0,moved);
  }
  return next;
 }
 function stepStage(stage,delta){
  const idx=STAGES.indexOf(stage);
  if(idx<0)return null;
  const nextIdx=idx+Number(delta||0);
  return nextIdx>=0&&nextIdx<STAGES.length?STAGES[nextIdx]:null;
 }
 return {STAGES,reorderList,moveChapter,stepStage};
})();

globalThis.MoyuStudioReorder=MoyuStudioReorder;

function authorDownloadBytes(bytes,filename,mime){
 const blob=bytes instanceof Blob?bytes:new Blob([bytes],{type:mime||'application/octet-stream'});
 const url=URL.createObjectURL(blob);
 const link=document.createElement('a');
 link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),60000);
}

function authorBase64ToBytes(b64){
 const bin=atob(String(b64||''));const arr=new Uint8Array(bin.length);
 for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
 return arr;
}

async function authorCopyText(text){
 if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(text);return true}catch{}}
 try{
  const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';
  document.body.append(ta);ta.select();const ok=document.execCommand('copy');ta.remove();return ok;
 }catch{return false}
}

function authorHasEditorDialog(){
 return Boolean(document.querySelector('.modal-backdrop:not([hidden]),dialog[open],[role="dialog"]:not([hidden])'));
}
