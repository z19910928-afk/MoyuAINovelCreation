'use strict';

// 标题、自然章号与待建章号。

function authorParseChineseNumber(raw){
 const s=String(raw||'').trim().normalize('NFKC');
 if(!s)return null;
 const digits={'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
 // 逐位书写的“一〇〇”须按十进制读，不能套用“一百”的单位算法。
 if(/^[0-9零〇一二两三四五六七八九]+$/.test(s)){
  const value=Number(Array.from(s,ch=>digits[ch]??ch).join(''));
  return Number.isSafeInteger(value)?value:null;
 }
 const units={'十':10,'百':100,'千':1000,'万':10000};
 let total=0,section=0,num=0,seen=false;
 for(const ch of s){
  if(ch in digits){num=digits[ch];seen=true}
  else if(ch in units){
   const u=units[ch];seen=true;
   if(u===10000){section=(section+num)||1;total+=section*10000;section=0;num=0}
   else{section+=(num||(u===10?1:0))*u;num=0}
  }else return null;
 }
 return seen?total+section+num:null;
}

function authorExtractChapterOrderNum(title){
 const m=String(title||'').match(/第\s*([0-9０-９零〇一二两三四五六七八九十百千万]+)\s*[章回节话卷]/);
 return m?authorParseChineseNumber(m[1]):null;
}

function authorHasChapterNumPrefix(title){
 const s=String(title||'').trim();
 return /^(?:第\s*[0-9０-９零〇一二两三四五六七八九十百千万]+\s*[章回节话幕集]|序章|楔子|引子|尾声|终章|番外|后记)/.test(s);
}

function authorResolvePlanChapterNumber(pc,fallbackNum=0){
 const linked=typeof authorFindLinkedChapterForPlan==='function'?authorFindLinkedChapterForPlan(pc):null;
 if(linked&&Array.isArray(state?.chapters)){
  const idx=state.chapters.findIndex(c=>c.id===linked.id);
  if(idx>=0)return idx+1;
 }
 const explicit=Number(pc?.chapter_number||pc?.number||0);
 if(Number.isSafeInteger(explicit)&&explicit>0)return explicit;
 const named=authorHasChapterNumPrefix(pc?.title)?authorExtractChapterOrderNum(pc?.title):null;
 if(Number.isSafeInteger(named)&&named>0)return named;
 const idMatch=String(pc?.id||'').match(/^ch_v\d+_(\d+)_/i);
 if(idMatch&&Number(idMatch[1])>0)return Number(idMatch[1]);
 const n=Number(fallbackNum||0);
 return Number.isFinite(n)&&n>0?n:0;
}

function authorPlanOrder(volumes){
 // 已落正文的章纲占用原章序号。待建章纲跨卷排在现有正文之后。
 const plans=(volumes||[]).flatMap(v=>v.chapters||[]);
 const used=new Set(state.chapters.map(c=>authorExtractChapterOrderNum(c.title)));
 const numbers=new Map();
 let next=state.chapters.length+1;
 for(const pc of plans){
  const number=authorResolvePlanChapterNumber(pc);
  if(number>0){numbers.set(pc.id,number);used.add(number)}
 }
 for(const pc of plans){
  if(authorFindLinkedChapterForPlan(pc))continue;
  if(!numbers.has(pc.id)){
   while(used.has(next))next++;
   numbers.set(pc.id,next);used.add(next);
  }
  next++;
 }
 while(used.has(next))next++;
 return {numbers,next};
}

function authorDisplayChapterTitle(rawTitle,num=0){
 const t=String(rawTitle||'').trim();
 const n=Number(num||0);
 if(!t)return n>0?`第 ${n} 章`:'未命名章节';
 if(n>0&&!authorHasChapterNumPrefix(t))return `第 ${n} 章 ${t}`;
 return t;
}

function authorChapterTitleHtml(rawTitle,num=0){
 const t=String(rawTitle||'').trim();
 const n=Number(num||0);
 if(!t)return `<span class="studio-ch-num">第 ${n||1} 章</span>`;
 if(n>0&&!authorHasChapterNumPrefix(t)){
  return `<span class="studio-ch-num">第 ${n} 章 </span><span class="studio-ch-name">${esc(t)}</span>`;
 }
 return esc(t);
}

function authorFindLinkedChapterForPlan(pc){
 if(!pc)return null;
 if(pc.chapter_id){
  const byId=state.chapters.find(c=>c.id===pc.chapter_id);
  if(byId)return byId;
 }
 // 同名不代表对应同一章，保存章纲会同时写入关联正文的目标、视角和钩子。
 return pc.id?state.chapters.find(c=>c.plan_id===pc.id)||null:null;
}
