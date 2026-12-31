'use strict';

// 章节证据定位与跳转。

function authorJumpToEvidence(item,wrap){
 const chapterId=item?.source_chapter_id||item?.chapter_id||item?.source?.chapter_id||item?.source_span?.document_node_id;
 const quote=String(item?.source_quote||item?.quote||item?.source?.quote||item?.source_span?.quote||'');
 const c=chapterId&&chapter(chapterId);if(!c)return toast('来源章节已不存在');
 if(item?.stale||item?.source_revision_id&&item.source_revision_id!==c.revision_id)
  return toast('原稿已经变化，请先重新定位证据');
 let start=item?.source_start??item?.start??item?.source?.start??item?.source_span?.start_codepoint;
 let end=item?.source_end??item?.end??item?.source?.end??item?.source_span?.end_codepoint;
 if(start!=null&&end!=null){
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>Array.from(c.body).length)return toast('原句位置无效，请重新定位证据');
  const current=Array.from(c.body).slice(start,end).join('');
  if(quote&&current!==quote)return toast('原句位置已经变化，请先重新定位证据');
 }else{
  const position=quote?c.body.indexOf(quote):-1;
  if(position<0)return toast('原句已变化，不能定位当前稿');
  if(c.body.indexOf(quote,position+1)>=0)return toast('原句重复，需要重新确认具体范围');
  start=MoyuSync.codepointOffset(c.body,position);end=start+Array.from(quote).length;
 }
 wrap?.remove();openWorkspaceChapter(chapterId);render();
 const input=document.querySelector('#chapterBody');input.focus();
 input.setSelectionRange(MoyuSync.editorOffset(c.body,start),MoyuSync.editorOffset(c.body,end));
 input.scrollTop=Math.max(0,Math.floor(start/40)*26-100);captureSelection();input.scrollIntoView({block:'center'});authorRememberEditorPosition(input);
}

// 用作者看到的上下文区分同一句话。选择结果始终取自原稿，位置按服务端使用的字符数计算。
function authorQuotePicker(dialog,input,body){
 const submit=dialog.querySelector('[data-text-submit]');
 const panel=document.createElement('div');
 panel.className='memory-matches';
 input.after(panel);
 const text=MoyuSync.editorText(body);
 const pageSize=5;
 let quote='',positions=[],selected=-1,tooLong=false;
 function page(first){
  panel.replaceChildren();
  const hint=document.createElement('p');
  hint.setAttribute('role','status');
  panel.append(hint);
  submit.disabled=selected<0;
  const shorter='原文摘录不能超过 2000 个字符，含原稿换行，请缩短后再确认。';
  if(tooLong){hint.textContent=shorter;return}
  if(!positions.length){
   hint.textContent=quote?'在这一章找不到这段文字，请核对标点和换行。':'请填写当前章节中的原文。';
   return;
  }
  function choose(i){
   selected=i;
   hint.textContent=positions.length===1?'找到一处，请核对上下文。':
    `共找到 ${positions.length} 处，请选择要引用的原句。`;
   // 显示相同的两段引文，原稿里的换行可能占用不同字符数。
   if(i>=0&&body.length!==text.length){
    const rawStart=MoyuSync.sourceOffset(body,positions[i]);
    const rawEnd=MoyuSync.sourceOffset(body,positions[i]+quote.length);
    if(Array.from(body.slice(rawStart,rawEnd)).length>2000){selected=-1;hint.textContent=shorter}
   }
   submit.disabled=selected<0;
  }
  choose(selected);
  // 只为可见的几处生成预览。保留相互重叠的匹配，如“哈哈哈”中的两处“哈哈”。
  const end=Math.min(first+pageSize,positions.length);
  for(let i=first;i<end;i++){
   const index=positions[i],after=index+quote.length;
   const label=document.createElement('label'),radio=document.createElement('input');
   radio.type='radio';radio.name='memory-match';radio.checked=selected===i;
   radio.onchange=()=>choose(i);
   const preview=document.createElement('span'),mark=document.createElement('mark');
   const chars=Array.from(quote);
   mark.textContent=chars.length>50?chars.slice(0,24).join('')+'…'+chars.slice(-24).join(''):quote;
   const left=Array.from(text.slice(Math.max(0,index-48),index)).slice(-24).join('');
   const right=Array.from(text.slice(after,after+48)).slice(0,24).join('');
   preview.append(`第 ${i+1} 处　`,left,mark,right);
   label.append(radio,preview);panel.append(label);
  }
  function navigate(title,offset){
   const button=document.createElement('button');
   button.type='button';button.className='ghost-btn';button.textContent=title;
   button.onclick=()=>{selected=-1;page(offset);panel.querySelector('input')?.focus()};
   panel.append(button);
  }
  if(first>0)navigate('上一组',first-pageSize);
  if(end<positions.length)navigate('下一组',end);
 }
 function refresh(){
  // 保留引文内部和两端的空格。只粘贴空白内容不作为证据。
  quote=input.value;positions=[];
  tooLong=quote.length>4000||Array.from(quote).length>2000;
  if(!tooLong&&quote.trim()){
   for(let at=text.indexOf(quote);at!==-1;at=text.indexOf(quote,at+1))positions.push(at);
  }
  selected=positions.length===1?0:-1;
  page(0);
 }
 input.addEventListener('input',refresh);refresh();
 return ()=>{
  if(input.value!==quote){refresh();return}
  if(selected<0)return;
  const index=positions[selected];
  // 文本框会把旧稿中的 CRLF 或 CR 显示为一个换行，反查原始边界再取原文。
  const start=MoyuSync.sourceOffset(body,index),end=MoyuSync.sourceOffset(body,index+quote.length);
  return {source_quote:body.slice(start,end),source_start:MoyuSync.codepointOffset(body,start),
   source_end:MoyuSync.codepointOffset(body,end)};
 };
}
