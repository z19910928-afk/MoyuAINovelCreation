'use strict';

// 正文编辑工具。

function authorEditBody(value,{history=true}={}){
 const c=chapter();if(!c)return;
 // 选中原字后键入同一个字也会触发输入事件。文本框折叠了旧稿换行，不能据此另存一版。
 // 撤销与重做直接使用历史中的原始字符串，仍要按原样恢复。
 if(c.body===value||history&&value.length<=c.body.length&&MoyuSync.editorText(c.body)===value){
  captureSelection();return;
 }
 const prevCount=chapterNetCharacters(c);
 if(history)authorRememberUndo(c,value);
 c.body=value;c.updated=Date.now();invalidateChapterReview(c);
 const nextCount=chapterNetCharacters(c);
 // 撤销删除和重做新增都可能令字数上升，但没有产生新写的内容。
 if(history&&nextCount>prevCount&&typeof MoyuStudioWritingLog!=='undefined')MoyuStudioWritingLog.recordDelta(nextCount-prevCount);
 const body=document.querySelector('#chapterBody');
 if(body){
  setEditorInputValue(body,value);
  const sheet=document.querySelector('.studio-manuscript-sheet');
  if(sheet&&sheet.classList.contains('has-ai-draft')){
   authorAutoGrowTextarea(body,String(value||'').trim()?40:36);
  }
 }
 save();refreshEditorCounts(c);
 captureSelection();updateCandidateRevisionControls();
 authorWorkbenchContextStale();
 if(typeof authorRefreshAutopilotBar==='function')authorRefreshAutopilotBar();
}

function authorUndo(reverse=false){
 const c=chapter();if(!c)return;
 if(mergePending)return toast('请先处理两窗口的改稿冲突，再撤销或重做');
 if(editorInputBindings.get(document.querySelector('#chapterBody'))?.composing)return toast('请先完成当前输入，再撤销或重做');
 const value=authorTakeHistoryChange(c,reverse);
 if(typeof value!=='string')return;
 authorEditBody(value,{history:false});authorUpdateUndoControls();
 document.querySelector('#chapterBody')?.focus();
}

function authorFormat(kind){
 const input=document.querySelector('#chapterBody');if(!input)return;
 const start=input.selectionStart,end=input.selectionEnd,text=input.value.slice(start,end);
 const replacement=kind==='bold'?`**${text||'文字'}**`:kind==='quote'?(text||'引用').split('\n').map(line=>`> ${line}`).join('\n'):'\n\n***\n\n';
 const next=input.value.slice(0,start)+replacement+input.value.slice(end);
 authorEditBody(next);input.focus();input.setSelectionRange(start,start+replacement.length);captureSelection();
}

/* ========== Studio 文内查找替换、段落速跳与实时创作统计 ========== */
const authorSessionBaselines=new Map();

function authorUpdateReadingMeta(){
 const bodyEl=document.querySelector('#chapterBody'),metaEl=document.querySelector('#studioReadingMeta'),c=chapter();
 if(!bodyEl||!metaEl||!c)return;
 const text=bodyEl.value||'';
 const chars=Array.from(text.replace(/\s/g,'')).length;
 const paragraphs=text.split(/\n+/).filter(line=>line.trim()).length;
 const minutes=chars?Math.max(1,Math.ceil(chars/450)):0;
 const key=`${requestedProject}:${state.branch_id||'main'}:${c.id}`;
 if(!authorSessionBaselines.has(key))authorSessionBaselines.set(key,chars);
 const delta=chars-authorSessionBaselines.get(key);
 const deltaBadge=delta!==0?`<span class="studio-session-delta">本次 ${delta>0?'+':''}${delta} 字</span>`:'';
 metaEl.innerHTML=`<span>${paragraphs} 段</span><span>·</span><span>约 ${minutes} 分钟读完</span>${deltaBadge}`;
}

function authorScrollTextareaToIndex(textarea,index){
 if(!textarea)return;
 const total=Math.max(1,(textarea.value||'').length);
 const ratio=Math.max(0,Math.min(1,index/total));
 textarea.scrollTop=Math.max(0,Math.round(ratio*(textarea.scrollHeight-textarea.clientHeight)));
}

// 查找、段纲与当前输入框一同失效。切章后旧工具不能选中新稿。
const authorEditorTools=new WeakMap();

function authorCurrentEditorTools(){
 return authorEditorTools.get(document.querySelector('#chapterBody'));
}

document.addEventListener('moyu:editor-counts',event=>{
 if(view==='editor'&&event.detail.id===activeChapter)authorCurrentEditorTools()?.refresh();
});

function authorBindStudioEditorTools(){
 const bodyEl=document.querySelector('#chapterBody');
 if(!bodyEl)return;
 authorUpdateReadingMeta();

 const findBtn=document.querySelector('[data-studio-find]');
 const findBar=document.querySelector('#studioFindBar');
 const findInput=document.querySelector('#studioFindQuery');
 const replaceInput=document.querySelector('#studioReplaceValue');
 const countEl=document.querySelector('#studioFindCount');
 let matches=[],activeIndex=-1;
 function showMatch(selectCurrent=false){
  if(countEl)countEl.textContent=matches.length?`${activeIndex+1} / ${matches.length}`:'0 处';
  if(selectCurrent&&matches.length){
   const {start,end}=matches[activeIndex];
   bodyEl.focus();bodyEl.setSelectionRange(start,end);authorScrollTextareaToIndex(bodyEl,start);
  }
 }
 function recomputeMatches(selectCurrent=false){
  const q=findInput?.value||'';
  matches=[];
  if(q){
   const text=bodyEl.value,hay=text.toLowerCase(),needle=q.toLowerCase();
   // İ 等字符转小写会变长。仅在长度改变时建立原文位置表，禁止替换半个字符。
   const offsets=hay.length===text.length?null:[0];
   if(offsets){
    let lower=0,original=0;
    for(const char of text){
     lower+=char.toLowerCase().length;
     original+=char.length;
     offsets[lower]=original;
    }
   }
   let pos=0;
   while((pos=hay.indexOf(needle,pos))!==-1){
    const end=pos+needle.length;
    if(offsets&&(offsets[pos]===undefined||offsets[end]===undefined)){pos++;continue}
    matches.push({start:offsets?offsets[pos]:pos,end:offsets?offsets[end]:end});
    pos=end;
   }
  }
  if(!matches.length)activeIndex=-1;
  else if(activeIndex<0||activeIndex>=matches.length)activeIndex=0;
  showMatch(selectCurrent);
 }
 function moveMatch(direction){
  if(!matches.length)return;
  activeIndex=(activeIndex+direction+matches.length)%matches.length;
  showMatch(true);
 }
 function toggleFindBar(open){
  if(!findBar||!findBtn)return;
  const next=typeof open==='boolean'?open:findBar.hidden;
  findBar.hidden=!next;findBtn.setAttribute('aria-pressed',String(next));
  if(next){
   const sel=(bodyEl.value||'').slice(bodyEl.selectionStart||0,bodyEl.selectionEnd||0).trim();
   if(sel&&sel.length<=60&&!sel.includes('\n')&&findInput&&!findInput.value)findInput.value=sel;
   recomputeMatches(false);
   findInput?.focus();findInput?.select();
  }
 }
 findBtn?.addEventListener('click',()=>toggleFindBar());
 findBar?.querySelector('[data-find-close]')?.addEventListener('click',()=>{toggleFindBar(false);bodyEl.focus()});
 findInput?.addEventListener('input',()=>{activeIndex=0;recomputeMatches(false)});
 findBar?.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
  if(event.key==='Escape'){
   event.preventDefault();toggleFindBar(false);bodyEl.focus();
  }else if(event.key==='Enter'&&event.target===findInput){
   event.preventDefault();
   const item=matches[activeIndex];
   const selected=item&&item.start===bodyEl.selectionStart&&item.end===bodyEl.selectionEnd;
   moveMatch(event.shiftKey?-1:selected?1:0);
  }
 });
 findBar?.querySelector('[data-find-prev]')?.addEventListener('click',()=>moveMatch(-1));
 findBar?.querySelector('[data-find-next]')?.addEventListener('click',()=>moveMatch(1));
 findBar?.querySelector('[data-replace-one]')?.addEventListener('click',()=>{
  const q=findInput?.value||'',rep=replaceInput?.value??'';
  if(!q)return;
  recomputeMatches(false);
  if(!matches.length)return toast('当前正文没有找到匹配文字');
  const {start,end}=matches[activeIndex];
  // 查找时忽略大小写，替换时必须比较这一处实际命中的原文。
  const text=bodyEl.value;
  if(text.slice(start,end)===rep)return toast('该处文字没有变化，未替换');
  bodyEl.value=text.slice(0,start)+rep+text.slice(end);
  bodyEl.dispatchEvent(new Event('input',{bubbles:true}));
  bodyEl.focus();bodyEl.setSelectionRange(start,start+rep.length);
  toast('已替换 1 处，支持撤销');
 });
 findBar?.querySelector('[data-replace-all]')?.addEventListener('click',()=>{
  const q=findInput?.value||'',rep=replaceInput?.value??'';
  if(!q)return;
  recomputeMatches(false);
  if(!matches.length)return toast('当前正文没有找到匹配文字');
  const text=bodyEl.value;
  let out='',cursor=0,count=0;
  for(const {start,end} of matches){
   if(text.slice(start,end)===rep)continue;
   out+=text.slice(cursor,start)+rep;cursor=end;count++;
  }
  if(!count)return toast('正文没有变化，未替换');
  out+=text.slice(cursor);
  bodyEl.value=out;
  bodyEl.dispatchEvent(new Event('input',{bubbles:true}));
  toast(`已全部替换 ${count} 处，支持撤销`);
 });

 const outlineBtn=document.querySelector('[data-studio-outline]');
 const outlineBar=document.querySelector('#studioOutlineBar');
 const outlineList=document.querySelector('#studioOutlineList');
 function renderOutline(){
  if(!outlineList)return;
  const text=bodyEl.value||'',items=[];
  let offset=0,paraNum=0;
  for(const line of text.split('\n')){
   const trimmed=line.trim();
   if(trimmed){
    paraNum+=1;
    const isScene=/^(\*\*\*|---|===|#{1,3}\s)/.test(trimmed);
    if(isScene||items.length<40){
     items.push({offset,label:isScene?'场景':`P${paraNum}`,preview:trimmed.slice(0,44)+(trimmed.length>44?'…':'')});
    }
   }
   offset+=line.length+1;
  }
  outlineList.innerHTML=items.length?items.map(item=>`<button type="button" class="studio-outline-item" data-jump="${item.offset}"><small>${esc(item.label)}</small><span>${esc(item.preview)}</span></button>`).join(''):'<p class="workbench-empty" style="margin:4px 0">当前正文为空，写下第一段后即可快速定位。</p>';
  outlineList.querySelectorAll('[data-jump]').forEach(btn=>btn.onclick=()=>{
   const pos=Number(btn.dataset.jump)||0;
   bodyEl.focus();bodyEl.setSelectionRange(pos,pos);authorScrollTextareaToIndex(bodyEl,pos);
  });
 }
 outlineBtn?.addEventListener('click',()=>{
  if(!outlineBar)return;
  const next=outlineBar.hidden;
  outlineBar.hidden=!next;outlineBtn.setAttribute('aria-pressed',String(next));
  if(next)renderOutline();
 });
 outlineBar?.querySelector('[data-outline-close]')?.addEventListener('click',()=>{
  if(!outlineBar||!outlineBtn)return;
  outlineBar.hidden=true;outlineBtn.setAttribute('aria-pressed','false');
 });
 let lastText=bodyEl.value;
 authorEditorTools.set(bodyEl,{
  open(query=''){
   toggleFindBar(true);
   if(query&&findInput){activeIndex=0;findInput.value=query;recomputeMatches(true)}
  },
  refresh(){
   if(lastText===bodyEl.value)return;
   lastText=bodyEl.value;
   authorUpdateReadingMeta();
   if(findBar&&!findBar.hidden)recomputeMatches();
   if(outlineBar&&!outlineBar.hidden)renderOutline();
  }
 });
}
