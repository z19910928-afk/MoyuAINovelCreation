'use strict';

// 全书替换与联动改名。

const MoyuStudioGlobalReplace=(()=>{
 function previewReplace(chapters,findText,replaceText,{includeTitles=false}={}){
  const needle=String(findText||'');
  if(!needle)return {matches:[],totalReplacements:0};
  const matches=[];let totalReplacements=0;
  for(const ch of (chapters||[])){
   const body=String(ch?.body||''),title=String(ch?.title||'');
   let count=0,pos=body.indexOf(needle);const snippets=[];
   while(pos>=0){
    count+=1;
    if(snippets.length<3){
     const l=Math.max(0,pos-14),r=Math.min(body.length,pos+needle.length+18);
     snippets.push((l>0?'…':'')+body.slice(l,r).replace(/\n/g,' ')+(r<body.length?'…':''));
    }
    pos=body.indexOf(needle,pos+needle.length);
   }
   if(includeTitles){
    let tp=title.indexOf(needle);
    while(tp>=0){count+=1;tp=title.indexOf(needle,tp+needle.length)}
   }
   if(count>0){
    totalReplacements+=count;
    matches.push({chapter_id:ch.id,title,count,snippets});
   }
  }
  return {matches,totalReplacements};
 }
 return {previewReplace};
})();

globalThis.MoyuStudioGlobalReplace=MoyuStudioGlobalReplace;

function authorApplyOfflineReplacement(preview,ids){
 const {find,replace,include_titles,record_id}=preview.options;
 const current=new Map(state.chapters.map(ch=>[ch.id,ch]));
 const card=record_id?state.records.find(r=>r.id===record_id):null;
 if(record_id&&(!card||JSON.stringify(card)!==preview.card))
  throw new Error('设定卡已变化，请重新预览');
 let aliases;
 if(card){
  const nextName=replace.trim().toLocaleLowerCase();
  const previous=card.name.trim(),oldName=previous.toLocaleLowerCase();
  aliases=(card.aliases||[]).filter(a=>a.toLocaleLowerCase()!==nextName);
  if(oldName!==nextName&&!aliases.some(a=>a.toLocaleLowerCase()===oldName))aliases.push(previous);
  aliases=normalizeAliases(aliases);
  if(!aliases)throw new Error('旧名无法保留为别名。别名最多 20 个，每个不超过 100 字');
 }
 // Prepare all changes first so an invalid last chapter leaves the draft intact.
 const delta=Array.from(replace).length-Array.from(find).length;
 const changes=ids.map(id=>{
  const before=preview.source.get(id),chapter=current.get(id);
  if(!chapter||!before||before.body!==chapter.body||before.title!==chapter.title||before.revision_id!==chapter.revision_id)
   throw new Error('所选章节已变化，请重新预览');
  const title=include_titles?chapter.title.split(find).join(replace):chapter.title;
  const parts=chapter.body.split(find);
  if(Array.from(title).length>500||Array.from(chapter.body).length+(parts.length-1)*delta>2000000)
   throw new Error('替换后标题超过 500 字或正文超过 200 万字');
  return {chapter,title,body:parts.join(replace)};
 });
 changes.forEach(({chapter,title,body})=>Object.assign(chapter,{title,body,updated:Date.now()}));
 if(card)Object.assign(card,{name:replace.trim(),aliases});
 save();
}

function authorOpenGlobalReplaceModal({initialFind='',initialReplace='',recordId='',onRenamed}={}){
 const wrap=document.createElement('div');wrap.className='modal-backdrop';
 const owner=requestedProject,branch=state.branch_id||state.project?.branch_id||'main';
 const current=()=>wrap.isConnected&&owner===requestedProject&&branch===(state.branch_id||state.project?.branch_id||'main');
 const path='/api/studio/replace-across-book';
 let preview=null,sequence=0;
 wrap.innerHTML=`<div class="modal studio-replace-modal" id="studioGlobalReplaceModal">
  <div class="studio-wiz-head"><div><h3>🔁 全书替换与角色联动改名</h3><p class="modal-help">预览后可以取消勾选部分章节。确认时，所选章节与联动设定卡将一起保存。</p></div><button type="button" class="icon-btn" data-close aria-label="关闭全书替换">×</button></div>
  <div class="settings-fields">
   <label>查找词 / 旧角色名<input id="grFind" type="text" maxlength="500" value="${esc(initialFind)}" placeholder="例如：沈旧名"></label>
   <label>替换为 / 新角色名<input id="grReplace" type="text" maxlength="500" value="${esc(initialReplace)}" placeholder="例如：沈清晏"></label>
  </div>
  <div class="studio-gr-opts">
   <label class="studio-autopilot-toggle"><input type="checkbox" id="grIncludeTitles" checked><span>同时替换章节标题中的命中词</span></label>
   <label class="studio-autopilot-toggle"><input type="checkbox" id="grSyncRecord" ${recordId?'checked':''}><span>同步更新同名设定卡主名（旧名自动保留进别名）</span></label>
  </div>
  <div class="studio-tk-actions">
   <button type="button" class="primary-btn" data-gr-preview>🔍 扫描全书预览</button>
   <button type="button" class="primary-btn" data-gr-apply disabled>✓ 确认替换所选章节</button>
  </div>
  <div id="studioGrResult" aria-live="polite"><p class="workbench-empty">填写查找词和替换词后，点击「扫描全书预览」核对命中章节。</p></div>
 </div>`;
 document.body.append(wrap);
 const close=wrap.querySelector('[data-close]'),scan=wrap.querySelector('[data-gr-preview]'),apply=wrap.querySelector('[data-gr-apply]');
 const host=wrap.querySelector('#studioGrResult');
 const fields=[...wrap.querySelectorAll('#grFind,#grReplace,#grIncludeTitles,#grSyncRecord')];
 const [findInput,replaceInput,titlesInput,linkInput]=fields;
 const fieldKey=()=>JSON.stringify([findInput.value,replaceInput.value,titlesInput.checked,linkInput.checked]);
 const invalidate=message=>{
  ++sequence;preview=null;apply.disabled=true;scan.disabled=false;host.textContent=message;
 };
 close.onclick=()=>wrap.remove();
 fields.forEach(field=>field.addEventListener('input',()=>invalidate('请重新扫描全书，核对本次替换范围。')));
 host.onchange=()=>{apply.disabled=!preview||!host.querySelector('[data-gr-ch]:checked')};
 scan.onclick=async()=>{
  invalidate('正在核对章节…');scan.disabled=true;
  const seq=sequence,key=fieldKey(),online=backendOnline;
  const valid=()=>current()&&seq===sequence&&key===fieldKey();
  try{
   const find=findInput.value,replace=replaceInput.value,include_titles=titlesInput.checked;
   if(!find)throw new Error('请先输入查找词');
   if(find===replace)throw new Error('请填写与原文不同的替换文字');
   if(online&&!await syncBackend())throw new Error('请先保存或合并当前草稿');
   if(!valid())return;
   const options={find,replace,include_titles};
   let card=null;
   if(linkInput.checked){
    if(!replace.trim())throw new Error('请填写新的设定卡名称');
    const candidates=state.records.filter(r=>(!recordId||r.id===recordId)&&r.name.trim()===find.trim());
    if(!candidates.length)throw new Error('没有找到与查找词同名的设定卡，请核对名称或取消联动');
    if(candidates.length>1)throw new Error('有多张同名卡，请从需要改名的设定卡打开联动改名');
    card=candidates[0];options.record_id=card.id;
   }
   let matches,token,source;
   if(online){
    const data=await authorJSON(path,{method:'POST',headers:{'X-Moyu-Project':owner,'X-Moyu-Branch':branch},
     body:JSON.stringify({...options,preview_only:true})});
    if(!valid())return;
    matches=data.matches;token=data.preview_token;
    if(!Array.isArray(matches)||(matches.length&&!token))throw new Error('预览不完整，请重新扫描全书');
   }else{
    matches=MoyuStudioGlobalReplace.previewReplace(state.chapters,find,replace,{includeTitles:include_titles}).matches;
    source=new Map(state.chapters.map(c=>[c.id,{title:c.title,body:c.body,revision_id:c.revision_id}]));
   }
   if(!matches.length){host.textContent='全书未找到包含该词的章节。';return}
   const counts=new Map(matches.map(m=>[m.chapter_id,m.count]));
   preview={online,options,key,counts,token,source,card:JSON.stringify(card)};
   host.innerHTML=`<p class="studio-gr-summary">${online?'':'离线预览，仅修改本页草稿。'}将「${esc(find)}」${replace?'替换为「'+esc(replace)+'」':'删除'}，共 ${matches.length} 章 ${matches.reduce((n,m)=>n+m.count,0)} 处。${card?'同时更新设定卡「'+esc(card.name)+'」。':''}</p>
    <div class="studio-export-list">${matches.map(m=>`<label class="studio-gr-item"><input type="checkbox" data-gr-ch="${safeId(m.chapter_id)}" checked><div><strong>${esc(m.title)}（${Number(m.count)} 处）</strong>${(m.snippets||[]).map(s=>`<small>${esc(s)}</small>`).join('')}</div></label>`).join('')}</div>`;
   apply.disabled=false;
  }catch(error){if(valid())invalidate(`预览失败：${error.message}`)}
  finally{if(seq===sequence)scan.disabled=false}
 };
 apply.onclick=async()=>{
  const saved=preview;
  const ids=[...host.querySelectorAll('[data-gr-ch]:checked')].map(cb=>cb.dataset.grCh);
  const valid=()=>current()&&saved&&preview===saved&&saved.key===fieldKey()&&saved.online===backendOnline;
  if(!valid()||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!saved.counts.has(id)))
   return invalidate('替换范围或连接状态有变化，请重新预览');
  const controls=[...wrap.querySelectorAll('button,input')];
  controls.forEach(el=>{el.disabled=true});
  const total=ids.reduce((n,id)=>n+saved.counts.get(id),0);
  try{
   if(saved.online){
    const res=await durableOperation(path,'POST',{...saved.options,preview_only:false,chapter_ids:ids,preview_token:saved.token},valid);
    if(!res?.state||res.updated_chapters!==ids.length||res.total_replacements!==total)
     throw new Error('保存结果需要核对，请刷新作品后检查');
   }else authorApplyOfflineReplacement(saved,ids);
   if(!current())return;
   if(saved.options.record_id&&onRenamed){
    const updated=state.records.find(r=>r.id===saved.options.record_id);
    if(updated)onRenamed(updated);
   }
   wrap.remove();render();
   toast(`${saved.online?'全书':'离线草稿'}替换完成：已更新 ${ids.length} 章（共 ${total} 处）`);
  }catch(error){
   controls.forEach(el=>{el.disabled=false});
   invalidate(`全书替换失败：${error.message}`);
   toast(host.textContent);
  }
 };
 if(initialFind&&(!recordId||initialReplace))scan.click();
}

function authorEnhanceSearchView(){
 const head=document.querySelector('#main .view-head');
 if(!head||head.querySelector('[data-studio-global-replace]'))return;
 let actionsHost=head.querySelector('.view-head-actions');
 if(!actionsHost){actionsHost=document.createElement('div');actionsHost.className='view-head-actions';head.append(actionsHost)}
 const btn=document.createElement('button');
 btn.type='button';btn.className='primary-btn';btn.dataset.studioGlobalReplace='1';
 btn.textContent='🔁 全书替换 / 角色改名';
 btn.onclick=()=>{
  const q=document.querySelector('#searchInput')?.value?.trim()||'';
  authorOpenGlobalReplaceModal({initialFind:q});
 };
 actionsHost.append(btn);
}
