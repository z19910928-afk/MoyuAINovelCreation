'use strict';

// 导出与排版。

registerWorkspaceAction("exportManuscript",()=>{downloadText(exportFilename('json'),JSON.stringify(state,null,2),'application/json;charset=utf-8');toast('稿件 JSON 已导出，不包含完整历史与任务')});

async function markdownExport(){
 try{
  if(!backendOnline)throw new Error('连接恢复后才能核验当前终稿；现在可以先导出稿件 JSON');
  const gate=await verifiedFinalGate();
  if(!gate.allowed){await showFinalizationCheck();return}
  await downloadFinalPublication('markdown',gate);
  toast('已导出经过当前稿核验的 Markdown');
 }catch(error){toast(error.message)}
};

document.querySelector('#markdownExportBtn').onclick=()=>markdownExport();

document.querySelector('#epubExportBtn').onclick=async()=>{if(await syncBackend())epubExport();else toast('当前稿件需要先保存或合并')};

document.querySelector('#exportBtn').onclick=actions.exportManuscript;

/* ========== Studio 第一阶段核心引擎：排版/导出/敏感词/起名/朗读/回收站 ========== */
const MoyuStudioTypesetter=(()=>{
 const GOAL_PREFIX='moyu.studio.chapterGoal.';
 const PREF_KEY='moyu.studio.craftPrefs';
 const DEFAULT_PREFS={autoIndent:true,typewriterScroll:false,zenMode:false};
 function readPrefs(checked=false){
  try{
   const raw=localStorage.getItem(PREF_KEY);
   const prefs=raw===null?{}:JSON.parse(raw);
   if(!prefs||typeof prefs!=='object'||Array.isArray(prefs))throw new Error();
   return {...DEFAULT_PREFS,...prefs};
  }catch{
   if(checked)throw new Error('暂时读不到本机排版设置，请稍后重试。');
   return {...DEFAULT_PREFS};
  }
 }
 function savePrefs(patch,checked=false){
  try{
   const next={...readPrefs(true),...patch},value=JSON.stringify(next);
   localStorage.setItem(PREF_KEY,value);
   if(localStorage.getItem(PREF_KEY)!==value)throw new Error();
   return next;
  }catch{
   if(checked)throw new Error('未能确认保存本机排版设置，请稍后重试。');
   return readPrefs();
  }
 }
 function getChapterGoal(pid=typeof requestedProject==='string'?requestedProject:'default',checked=false,missing=3000){
  try{
   const raw=localStorage.getItem(GOAL_PREFIX+pid);
   if(raw===null)return missing;
   const n=Number(raw);
   if(!Number.isFinite(n)||n<300||n>50000)throw new Error();
   return Math.round(n);
  }catch{
   if(checked)throw new Error('暂时读不到本书单章目标，已保留原记录。请稍后重试。');
   return 3000;
  }
 }
 function setChapterGoal(val,pid=typeof requestedProject==='string'?requestedProject:'default',expected){
  const n=Math.max(300,Math.min(50000,Math.round(Number(val)||3000)));
  const current=getChapterGoal(pid,true,expected===null?null:3000);
  if(expected===null&&current!==null)throw new Error('本书已有单章目标，保留原有设置。');
  if(expected!==undefined&&current!==expected&&current!==n)
   throw new Error('另一个窗口已修改单章目标。请取消后重新打开核对。');
  const key=GOAL_PREFIX+pid;
  try{
   localStorage.setItem(key,String(n));
   if(localStorage.getItem(key)!==String(n))throw new Error();
  }catch{throw new Error('未能确认保存单章目标。请检查本机存储后重试。')}
  return n;
 }
 function fixStraightQuotes(line){
  let open=true;
  return line.replace(/"/g,()=>{const q=open?'“':'”';open=!open;return q});
 }
 function formatNovelBody(text,{indent=true,fixQuotes=true,fixEllipsisDash=true}={}){
  const normalized=String(text||'').replace(/\r\n/g,'\n').replace(/\r/g,'\n');
  const rawLines=normalized.split('\n');
  const out=[];
  let blankStreak=0;
  for(const raw of rawLines){
   let line=raw.replace(/[ \t\u00a0]+$/g,'');
   const trimmed=line.replace(/^[ \t\u00a0\u3000]+/,'');
   if(!trimmed){
    blankStreak+=1;
    if(blankStreak===1&&out.length)out.push('');
    continue;
   }
   blankStreak=0;
   const isSpecial=/^(#{1,6}\s|>|\*\*\*|---|___)/.test(trimmed);
   let next=trimmed;
   if(!isSpecial){
    if(fixEllipsisDash)next=next.replace(/\.{3,}/g,'……').replace(/(?<!-)--(?!-)/g,'——');
    if(fixQuotes&&/[\u4e00-\u9fff]/.test(next)&&(next.match(/"/g)||[]).length>=2)next=fixStraightQuotes(next);
    if(indent)next='\u3000\u3000'+next;
   }
   out.push(next);
  }
  while(out.length&&out[out.length-1]==='')out.pop();
  return out.join('\n');
 }
 function countNetChars(text){return Array.from(String(text||'').replace(/\s/g,'')).length}
 return {readPrefs,savePrefs,getChapterGoal,setChapterGoal,formatNovelBody,countNetChars};
})();

globalThis.MoyuStudioTypesetter=MoyuStudioTypesetter;

// 除了核对表单打开时的旧值，还要防止两个窗口同时读到旧值、都声称保存成功。
// 这里核对手动提交的表单。正文的自动统计也会按原书排队，但不阻塞输入。
function authorSaveWritingTool(kind,field,commit){
 const scope=currentWorkspace(),text=field.value;
 const save=()=>{
  if(!field.isConnected||!isCurrentWorkspace(scope))throw new Error('作品已切换，请重新打开设置。');
  if(field.value!==text)throw new Error('输入内容有变化，请重新保存。');
  const result=commit();
  field.readOnly=true;
  return result;
 };
 return authorWithWritingToolLock(kind,scope.owner,save);
}

function authorWithWritingToolLock(kind,owner,save,wait=false){
 return authorWithLocalSettingsLock(`moyu.studio.writingTool:${kind}:${owner}`,save,wait);
}

const MoyuStudioPublisher=(()=>{
 const CRC_TABLE=(()=>{
  const table=new Uint32Array(256);
  for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);table[n]=c>>>0}
  return table;
 })();
 function crc32(bytes){
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++)crc=CRC_TABLE[(crc^bytes[i])&0xff]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
 }
 function buildZipStore(entries){
  const enc=new TextEncoder();
  const files=entries.map(e=>({
   nameBytes:enc.encode(String(e.name||'file.txt')),
   data:e.data instanceof Uint8Array?e.data:enc.encode(String(e.data||''))
  }));
  const locals=[],centrals=[];
  let offset=0;
  for(const f of files){
   const crc=crc32(f.data),len=f.data.length,nlen=f.nameBytes.length;
   const lh=new Uint8Array(30+nlen);const lv=new DataView(lh.buffer);
   lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x0800,true);lv.setUint16(8,0,true);
   lv.setUint32(14,crc,true);lv.setUint32(18,len,true);lv.setUint32(22,len,true);lv.setUint16(26,nlen,true);
   lh.set(f.nameBytes,30);
   locals.push(lh,f.data);
   const ch=new Uint8Array(46+nlen);const cv=new DataView(ch.buffer);
   cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x0800,true);
   cv.setUint32(16,crc,true);cv.setUint32(20,len,true);cv.setUint32(24,len,true);cv.setUint16(28,nlen,true);
   cv.setUint32(42,offset,true);
   ch.set(f.nameBytes,46);
   centrals.push(ch);
   offset+=lh.length+len;
  }
  const centralSize=centrals.reduce((s,b)=>s+b.length,0);
  const eocd=new Uint8Array(22);const ev=new DataView(eocd.buffer);
  ev.setUint32(0,0x06054b50,true);ev.setUint16(8,files.length,true);ev.setUint16(10,files.length,true);
  ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
  const total=offset+centralSize+22;
  const out=new Uint8Array(total);
  let pos=0;
  for(const part of [...locals,...centrals,eocd]){out.set(part,pos);pos+=part.length}
  return out;
 }
 function cleanProseParagraphs(body){
  return String(body||'').replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n').map(raw=>{
   let line=raw.trim().replace(/^[\u3000\s]+/,'');
   if(!line)return '';
   if(/^(\*\*\*|---|___)$/.test(line))return '* * *';
   if(line.startsWith('>'))line=line.replace(/^>+\s*/,'');
   line=line.replace(/\*\*([^*]+)\*\*/g,'$1').replace(/^#{1,6}\s+/,'');
   return line.trim();
  }).filter(Boolean);
 }
 // 与 moyu_publication.display_body 一致。只在另印章名时处理原文中的同名标题。
 function displayBody(ch){
  const body=String(ch?.body||''),title=String(ch?.title||'').trim();
  if(!body||!title)return body;
  const match=body.match(/^\s*([^\r\n]*)(?:\r\n?|\n|$)/);
  if(!match)return body;
  let line=match[1].trim();
  if(/^#{1,6}[ \t]+/.test(line))line=line.replace(/^#{1,6}[ \t]+|[ \t]+#+$/g,'').trim();
  else if(!/^(?:第[ \t]*[0-9０-９零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟]+[ \t]*[章节回卷部](?:[ \t:：、.．].*|[^。！？!?]{0,100})?|(?:序章|楔子|序言|前言|引子|尾声|后记|终章|番外)(?:[ \t:：、].*)?|chapter[ \t]+[0-9]+(?:[ \t:：.-].*)?)$/iu.test(line))return body;
  return line===title?body.slice(match[0].length):body;
 }
 function toPlatformPlainText(ch,{includeTitle=false,indent=true,headingOutside=false}={}){
  const paras=cleanProseParagraphs(includeTitle||headingOutside?displayBody(ch):ch?.body||'');
  const lines=paras.map(p=>p==='* * *'?p:(indent?'\u3000\u3000'+p:p));
  const body=lines.join('\n\n');
  const netChars=paras.reduce((sum,p)=>sum+Array.from(p.replace(/\s/g,'')).length,0);
  const text=includeTitle&&ch?.title?`${String(ch.title).trim()}\n\n${body}`:body;
  return {text,netChars,paragraphCount:paras.length};
 }
 function buildFullTxt(project,chapters){
  const title=String(project?.title||'未命名作品').trim();
  const summary=String(project?.summary||'').trim();
  const blocks=[`《${title}》`];
  if(summary)blocks.push(`简介：${summary}`);
  blocks.push('='.repeat(32));
  (chapters||[]).forEach((ch,idx)=>{
   const chTitle=String(ch?.title||`第${idx+1}章`).trim();
   const formatted=toPlatformPlainText({...ch,title:chTitle},{headingOutside:true,indent:true});
   blocks.push(`${chTitle}\n\n${formatted.text||'（本章暂无正文）'}`);
  });
  return blocks.join('\n\n')+'\n';
 }
 function xmlEsc(str){
  return String(str||'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,'')
   .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
 }
 function buildClientDocxBytes(project,chapters){
  const title=String(project?.title||'未命名作品').trim();
  const summary=String(project?.summary||'').trim();
  const parts=[`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>${xmlEsc(title)}</w:t></w:r></w:p>`];
  if(summary)parts.push(`<w:p><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEsc(summary)}</w:t></w:r></w:p>`);
  (chapters||[]).forEach((ch,i)=>{
   if(i>0)parts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
   parts.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEsc(ch?.title||`第${i+1}章`)}</w:t></w:r></w:p>`);
   const paras=cleanProseParagraphs(displayBody({...ch,title:ch?.title||`第${i+1}章`}));
   if(!paras.length)parts.push('<w:p><w:r><w:t>（本章暂无正文）</w:t></w:r></w:p>');
   else paras.forEach(p=>parts.push(`<w:p><w:r><w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r></w:p>`));
  });
  const docXml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+parts.join('')+'</w:body></w:document>';
  const ct='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>';
  const rels='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const drels='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
  const styles='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/><w:ind w:firstLine="480"/></w:pPr><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:spacing w:before="280" w:after="160"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>';
  return buildZipStore([
   {name:'[Content_Types].xml',data:ct},{name:'_rels/.rels',data:rels},
   {name:'word/_rels/document.xml.rels',data:drels},{name:'word/styles.xml',data:styles},
   {name:'word/document.xml',data:docXml}
  ]);
 }
 function buildClientChapterZipBytes(project,chapters){
  const safe=s=>String(s||'章').replace(/[<>:"/\\|?*\x00-\x1f]+/g,'_').slice(0,60)||'章';
  const entries=[];const toc=[`作品：${project?.title||'未命名作品'}`,`章节数：${(chapters||[]).length}`,''];
  (chapters||[]).forEach((ch,i)=>{
   const num=String(i+1).padStart(3,'0');
   const f=toPlatformPlainText({...ch,title:ch?.title||`第${i+1}章`},{includeTitle:true,indent:true});
   entries.push({name:`${num}_${safe(ch?.title||`第${i+1}章`)}.txt`,data:f.text+'\n'});
   toc.push(`${num}. ${ch?.title||`第${i+1}章`}（${f.netChars} 字）`);
  });
  entries.unshift({name:'000_目录清单.txt',data:toc.join('\n')+'\n'});
  return buildZipStore(entries);
 }
 return {cleanProseParagraphs,toPlatformPlainText,buildFullTxt,buildClientDocxBytes,buildClientChapterZipBytes,buildZipStore};
})();

globalThis.MoyuStudioPublisher=MoyuStudioPublisher;

function authorOpenQuickExportModal(){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const scope=currentWorkspace(),{owner,branch}=scope;
 const current=()=>wrap.isConnected&&isCurrentWorkspace(scope);
 // 弹窗列出的是打开当时的章节。记下字符串，避免后续修改同一对象时一起变化。
 const shown=new Map(state.chapters.map(({id,title,body})=>[id,{title,body}]));
 const bookTitle=state.project.title,summary=state.project.summary;
 const safeName=String(state.project?.title||'未命名作品').replace(/[<>:"/\\|?*\x00-\x1f]+/g,'_').slice(0,60)||'未命名作品';
 const chChecks=state.chapters.map((c,i)=>`<label class="studio-export-check"><input type="checkbox" data-export-ch="${safeId(c.id)}" checked><span>${i+1}. ${esc(c.title)} <small>(${MoyuStudioTypesetter.countNetChars(c.body)} 字)</small></span></label>`).join('');
 wrap.innerHTML=`<div class="modal studio-export-modal" id="studioQuickExportModal">
  <div class="studio-wiz-head"><div><h3>📤 快速导出书稿（免终稿门禁）</h3><p class="modal-help">适合连载期间随时导出纯享 TXT、Word 标准书稿或一章一文件的投稿压缩包，不要求先完成终稿检查。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭快速导出">×</button></div>
  <div class="studio-export-actions">
   <button type="button" class="primary-btn" data-qexp="txt">📄 导出纯享 TXT 全文</button>
   <button type="button" class="primary-btn" data-qexp="docx">📘 导出 Word (.docx)</button>
   <button type="button" class="ghost-btn" data-qexp="zip">🗂 导出分章纯享 ZIP 包</button>
  </div>
  <div class="studio-export-scope-head"><strong>导出章节范围（默认全选）</strong><div><button type="button" class="ghost-btn" data-qexp-all="1">全选</button><button type="button" class="ghost-btn" data-qexp-all="0">取消全选</button></div></div>
  <p class="form-error" role="alert"></p>
  <div class="studio-export-list">${chChecks||'<p class="workbench-empty">当前作品还没有章节</p>'}</div>
 </div>`;
 document.body.append(wrap);
 const onModalEsc=e=>{if(e.key==='Escape')closeModal()};
 const closeModal=()=>{document.removeEventListener('keydown',onModalEsc);wrap.remove()};
 document.addEventListener('keydown',onModalEsc);
 wrap.addEventListener('click',e=>{if(e.target===wrap)closeModal()});
 wrap.querySelector('[data-close]').onclick=closeModal;
 wrap.querySelectorAll('[data-qexp-all]').forEach(btn=>btn.onclick=()=>{
  const checked=btn.dataset.qexpAll==='1';
  wrap.querySelectorAll('[data-export-ch]').forEach(cb=>{cb.checked=checked});
 });
 wrap.querySelectorAll('[data-qexp]').forEach(btn=>btn.onclick=async()=>{
  const selectedIds=[...wrap.querySelectorAll('[data-export-ch]:checked')].map(cb=>cb.dataset.exportCh);
  const wanted=new Set(selectedIds),selectedChapters=state.chapters.filter(c=>wanted.has(c.id));
  const fmt=btn.dataset.qexp,online=backendOnline,errorHost=wrap.querySelector('.form-error');
  const changed='书名、简介或所选章节内容已变化，请刷新作品后重新选择';
  const requireShown=source=>{
   const rows=source.chapters.filter(c=>wanted.has(c.id));
   if(rows.length!==selectedIds.length||rows.some((ch,i)=>ch.id!==selectedIds[i]))
    throw new Error('所选章节已失效或顺序有变化，请刷新作品后重新选择');
   if(source.project.title!==bookTitle||(fmt!=='zip'&&source.project.summary!==summary)||
      rows.some(ch=>shown.get(ch.id)?.title!==ch.title||shown.get(ch.id)?.body!==ch.body))
    throw new Error(changed);
   return rows;
  };
  errorHost.textContent='';btn.disabled=true;
  try{
   if(!selectedIds.length)throw new Error('请至少勾选 1 个章节再导出');
   if(!current()||selectedIds.length!==selectedChapters.length||wanted.size!==selectedIds.length)
    throw new Error('所选章节已变化，请重新打开导出窗口');
   if(online&&!await syncBackend())throw new Error('请先保存或合并当前草稿');
   if(!current())return;
   requireShown(state);
   if(fmt==='txt'){
    const source=online?await readServerState(owner,branch):state;
    if(!current())return;
    requireShown(state);
    const chapters=requireShown(source);
    const txt=MoyuStudioPublisher.buildFullTxt(source.project,chapters);
    authorDownloadBytes(new TextEncoder().encode(txt),`${safeName}.txt`,'text/plain;charset=utf-8');
   }else if(online){
    const revisions=requireShown(confirmedState).map(ch=>ch.revision_id);
    const res=await authorJSON('/api/studio/export/'+(fmt==='docx'?'docx':'txt-zip'),{
     method:'POST',headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch},body:JSON.stringify({chapter_ids:selectedIds})});
    if(!current())return;
    if(!res?.data_base64||res.chapter_count!==wanted.size||!Array.isArray(res.chapter_ids)||
     res.chapter_ids.length!==wanted.size||res.chapter_ids.some((id,i)=>id!==selectedIds[i]))
     throw new Error('导出结果与勾选章节不一致，请刷新作品后重新选择');
    requireShown(state);
    if(res.source?.title!==bookTitle||(fmt==='docx'&&res.source?.summary!==summary)||
       !Array.isArray(res.source?.revisions)||res.source.revisions.length!==revisions.length||
       revisions.some((rid,i)=>!rid||rid!==res.source.revisions[i]))throw new Error(changed);
    authorDownloadBytes(authorBase64ToBytes(res.data_base64),res.filename,res.mime_type);
   }else if(fmt==='docx'){
    authorDownloadBytes(MoyuStudioPublisher.buildClientDocxBytes(state.project,selectedChapters),
     `${safeName}.docx`,'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
   }else{
    authorDownloadBytes(MoyuStudioPublisher.buildClientChapterZipBytes(state.project,selectedChapters),
     `${safeName}_分章纯享TXT.zip`,'application/zip');
   }
   const label={txt:'纯享 TXT',docx:'Word 书稿',zip:'分章纯享 ZIP 包'}[fmt];
   toast(`已导出${online?'':'离线草稿 '}${label}（共 ${selectedIds.length} 章）`);
  }catch(error){
   if(wrap.isConnected){errorHost.textContent=`导出失败：${error.message}`;toast(errorHost.textContent)}
  }finally{btn.disabled=false}
 });
}
