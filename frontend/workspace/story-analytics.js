'use strict';

// 叙事分析。

/* ========== Studio 全书节奏曲线与人物出场诊断引擎（0 费用纯本地） ========== */
const MoyuStudioStoryAnalytics=(()=>{
 const TENSION_RE=/(?:猛地|忽然|突然|骤变|冷笑|怒喝|尖叫|低吼|冲出|扑向|斩|刺|砸|炸|血|死|杀|枪|剑|刀|逼近|退路|暴露|秘密|危机|反杀|对峙|僵住|停电|黑影|陷阱|警告|逃|追|撕|碎|震|破|惊|险|暗哨|凶手|真相|倒计时|威胁|失控|打断|背叛|伏击)/g;
 function countChars(text){
  return Array.from(String(text||'').replace(/\s/g,'')).length;
 }
 function analyzeChapterMetrics(ch,index=0){
  const body=String(ch?.body||'');
  const words=countChars(body);
  const paragraphs=body.split(/\n+/).filter(line=>line.trim()).length;
  let dialogueChars=0;
  const quoteMatches=body.match(/[“「『"][^”」』"\n]{1,400}[”」』"]/g)||[];
  for(const seg of quoteMatches)dialogueChars+=countChars(seg.slice(1,-1));
  const dialoguePct=words>0?Math.min(100,Math.round(dialogueChars/words*100)):0;
  let tension=0;
  if(words>=30){
   const punctCount=(body.match(/[！？!?]/g)||[]).length;
   const lexCount=(body.match(TENSION_RE)||[]).length;
   const sentences=body.split(/[。！？!?\n]+/).map(s=>s.trim()).filter(Boolean);
   const shortRatio=sentences.length?sentences.filter(s=>countChars(s)<=16).length/sentences.length:0;
   const per300=Math.max(1,words/300);
   const punctScore=Math.min(35,(punctCount/per300)*9);
   const lexScore=Math.min(45,(lexCount/per300)*10);
   const paceScore=Math.min(20,shortRatio*28);
   tension=Math.max(10,Math.min(98,Math.round(12+punctScore+lexScore+paceScore)));
  }
  return {
   id:String(ch?.id||`ch-${index+1}`),
   index,
   number:index+1,
   title:String(ch?.title||`第 ${index+1} 章`),
   status:String(ch?.status||'草稿'),
   words,
   paragraphs,
   dialoguePct,
   tension
  };
 }
 function computeBookAnalytics(chapters=[]){
  const list=(Array.isArray(chapters)?chapters:[]).map((c,i)=>analyzeChapterMetrics(c,i));
  const written=list.filter(c=>c.words>0);
  const totalWords=list.reduce((sum,c)=>sum+c.words,0);
  const completedCount=list.filter(c=>c.status==='完成').length;
  const avgWords=written.length?Math.round(totalWords/written.length):0;
  const avgDialoguePct=written.length?Math.round(written.reduce((sum,c)=>sum+c.dialoguePct,0)/written.length):0;
  const avgTension=written.length?Math.round(written.reduce((sum,c)=>sum+c.tension,0)/written.length):0;
  return {chapters:list,totalWords,writtenCount:written.length,completedCount,avgWords,avgDialoguePct,avgTension};
 }
 function detectPacingAlerts(analytics){
  const list=Array.isArray(analytics?.chapters)?analytics.chapters:[];
  const avgWords=Number(analytics?.avgWords||0);
  const written=list.filter(c=>c.words>0);
  const alerts=[];
  if(written.length>=2&&avgWords>=500){
   const threshold=Math.min(1000,Math.round(avgWords*0.55));
   written.forEach(c=>{
    if(c.words<threshold&&alerts.length<3){
     alerts.push({
      type:'short_chapter',
      level:'warn',
      title:`第 ${c.number} 章偏短（${c.words} 字，低于章均 ${avgWords} 字）`,
      detail:`《${c.title}》篇幅明显短于全书均值，容易造成节奏断档，建议补强核心冲突细节或场景过渡。`,
      chapterId:c.id,
      chapterTitle:c.title,
      promptHint:`请帮我诊断《${c.title}》篇幅偏短（目前 ${c.words} 字，全书章均约 ${avgWords} 字）的原因，给出 2 个具体的场景扩充与冲突加码方案（先给建议，不要直接替换全文）。`
     });
    }
   });
  }
  let flatRun=[];
  const flushFlat=()=>{
   if(flatRun.length>=3){
    const first=flatRun[0],last=flatRun[flatRun.length-1];
    alerts.push({
     type:'flat_stretch',
     level:'warn',
     title:`连续 ${flatRun.length} 章节奏偏平缓（第 ${first.number}–${last.number} 章）`,
     detail:`《${first.title}》到《${last.title}》冲突张力分均低于 32，读者容易出现倦怠感，建议在中段加入意外阻力或反转钩子。`,
     chapterId:last.id,
     chapterTitle:last.title,
     promptHint:`从第 ${first.number} 章《${first.title}》到第 ${last.number} 章《${last.title}》节奏连续偏缓，请帮我给《${last.title}》设计一个不破坏既有设定的突发冲突或章尾强钩子。`
    });
   }
   flatRun=[];
  };
  list.forEach(c=>{
   if(c.words>=80&&c.tension<32)flatRun.push(c);
   else flushFlat();
  });
  flushFlat();
  written.forEach(c=>{
   if(alerts.length>=6)return;
   if(c.words>=120&&c.dialoguePct>=72){
    alerts.push({
     type:'dialogue_high',
     level:'info',
     title:`第 ${c.number} 章对话占比偏高（${c.dialoguePct}%）`,
     detail:`《${c.title}》大段集中在对白，建议穿插环境氛围、微动作与心理压迫感，避免“干聊”。`,
     chapterId:c.id,
     chapterTitle:c.title,
     promptHint:`《${c.title}》目前对话占比高达 ${c.dialoguePct}%，请指出最适合插入动作细节与环境压迫感的 2–3 处位置，给出最小改法。`
    });
   }else if(c.words>=200&&c.dialoguePct<=8){
    alerts.push({
     type:'dialogue_low',
     level:'info',
     title:`第 ${c.number} 章几乎全为叙述（对话占比 ${c.dialoguePct}%）`,
     detail:`《${c.title}》说明/叙述密度很高，如非刻意铺陈氛围，可增加角色交锋对白提升临场感。`,
     chapterId:c.id,
     chapterTitle:c.title,
     promptHint:`《${c.title}》目前对话占比仅 ${c.dialoguePct}%，显得偏叙述说明，请建议在哪一幕加入人物交锋对话来拉高临场感。`
    });
   }
  });
  return alerts.slice(0,6);
 }
 function countTermOccurrences(text,terms){
  const hay=String(text||'');
  if(!hay||!terms.length)return 0;
  let total=0;
  for(const term of terms){
   if(!term)continue;
   let pos=0;
   while(true){
    const hit=hay.indexOf(term,pos);
    if(hit<0)break;
    total+=1;
    pos=hit+term.length;
   }
  }
  return total;
 }
 function heatLevel(count){
  if(count<=0)return 0;
  if(count<=2)return 1;
  if(count<=6)return 2;
  if(count<=14)return 3;
  return 4;
 }
 function buildCharacterMatrix(chapters=[],records=[]){
  const chList=(Array.isArray(chapters)?chapters:[]).map((c,i)=>({
   id:String(c?.id||`ch-${i+1}`),
   index:i,
   number:i+1,
   title:String(c?.title||`第 ${i+1} 章`),
   body:String(c?.body||''),
   written:countChars(c?.body||'')>0
  }));
  const charRecords=(Array.isArray(records)?records:[]).filter(r=>r&&r.name&&/人物|角色/.test(String(r.type||'')));
  const rows=charRecords.map(r=>{
   const rawAliases=Array.isArray(r.aliases)?r.aliases:String(r.aliases||'').split(/[,，、;；]/);
   const terms=Array.from(new Set([String(r.name||'').trim(),...rawAliases.map(a=>String(a||'').trim())].filter(t=>t.length>=1)));
   const cells=chList.map(ch=>{
    const count=countTermOccurrences(ch.body,terms);
    return {chapterId:ch.id,chapterNumber:ch.number,chapterTitle:ch.title,count,heat:heatLevel(count)};
   });
   const totalMentions=cells.reduce((s,c)=>s+c.count,0);
   const appearedChapters=cells.filter(c=>c.count>0).length;
   let lastAppearedIndex=-1;
   cells.forEach((c,idx)=>{if(c.count>0)lastAppearedIndex=idx});
   let absentStreak=0;
   if(lastAppearedIndex>=0){
    for(let i=lastAppearedIndex+1;i<chList.length;i++){
     if(chList[i].written&&cells[i].count===0)absentStreak+=1;
    }
   }
   return {
    id:String(r.id||r.name),
    name:String(r.name),
    aliases:terms.slice(1),
    totalMentions,
    appearedChapters,
    lastAppearedIndex,
    absentStreak,
    cells
   };
  }).sort((a,b)=>b.totalMentions-a.totalMentions||b.appearedChapters-a.appearedChapters).slice(0,12);
  return {chapters:chList.map(({body,...rest})=>rest),rows};
 }
 function findMissingCharacters(matrix,minTotalMentions=2,minAbsentChapters=3){
  const rows=Array.isArray(matrix?.rows)?matrix.rows:[];
  return rows.filter(r=>r.totalMentions>=minTotalMentions&&r.absentStreak>=minAbsentChapters)
   .sort((a,b)=>b.absentStreak-a.absentStreak||b.totalMentions-a.totalMentions);
 }
 function composeMissingCharacterPrompt(row,latestChapterTitle='最新章节'){
  return `核心人物「${row.name}」（全书已出场 ${row.appearedChapters} 章、共提及 ${row.totalMentions} 次）已经连续 ${row.absentStreak} 个已写章节没有露面了。请帮我构思 2 个自然的重新切入方式，让「${row.name}」在《${latestChapterTitle}》或下一章顺理成章地回归主线（不破坏已有设定）。`;
 }
 return {analyzeChapterMetrics,computeBookAnalytics,detectPacingAlerts,buildCharacterMatrix,findMissingCharacters,composeMissingCharacterPrompt};
})();

globalThis.MoyuStudioStoryAnalytics=MoyuStudioStoryAnalytics;

function authorEnhanceStoryAnalytics(){
 if(view!=='story')return;
 const mainEl=document.querySelector('#main');
 if(!mainEl)return;
 mainEl.querySelector('#studioStoryAnalytics')?.remove();
 const analytics=MoyuStudioStoryAnalytics.computeBookAnalytics(state.chapters);
 const alerts=MoyuStudioStoryAnalytics.detectPacingAlerts(analytics);
 const matrix=MoyuStudioStoryAnalytics.buildCharacterMatrix(state.chapters,state.records);
 const missingChars=MoyuStudioStoryAnalytics.findMissingCharacters(matrix);
 const latestWritten=analytics.chapters.slice().reverse().find(c=>c.words>0)||analytics.chapters[analytics.chapters.length-1];

 const barCount=Math.max(1,analytics.chapters.length);
 const stepW=barCount>12?44:Math.max(48,Math.min(76,Math.floor(720/barCount)));
 const svgW=Math.max(480,60+barCount*stepW+24);
 const svgH=210,padTop=22,padBot=36,padLeft=42,chartH=svgH-padTop-padBot;
 const maxWords=Math.max(1000,...analytics.chapters.map(c=>c.words));
 const avgY=analytics.avgWords>0?padTop+chartH*(1-Math.min(1,analytics.avgWords/maxWords)):null;
 const barW=Math.max(18,Math.min(34,stepW-16));
 const barsSvg=analytics.chapters.map((c,i)=>{
  const x=padLeft+i*stepW+Math.round((stepW-barW)/2);
  const h=c.words>0?Math.max(6,Math.round((c.words/maxWords)*chartH)):3;
  const y=padTop+chartH-h;
  const isShort=c.words>0&&analytics.avgWords>=500&&c.words<Math.min(1000,Math.round(analytics.avgWords*0.55));
  const cls=`studio-pacing-bar${c.status==='完成'?' is-done':''}${isShort?' is-short':''}`;
  const cx=x+barW/2;
  return `<g data-analytics-chapter="${safeId(c.id)}">
   <rect class="${cls}" x="${x}" y="${y}" width="${barW}" height="${h}" rx="4"><title>第 ${c.number} 章《${esc(c.title)}》· ${c.words.toLocaleString()} 字 · 对话 ${c.dialoguePct}% · 张力 ${c.tension} · ${esc(c.status)}（点击跳转正文）</title></rect>
   <text class="studio-pacing-axis-label" x="${cx}" y="${svgH-12}" text-anchor="middle">第${c.number}章</text>
  </g>`;
 }).join('');
 const tensionPts=analytics.chapters.map((c,i)=>{
  if(c.words<30)return null;
  const cx=padLeft+i*stepW+Math.round(stepW/2);
  const cy=padTop+chartH*(1-c.tension/100);
  return {cx,cy,c};
 }).filter(Boolean);
 const polylineSvg=tensionPts.length>=2?`<polyline class="studio-pacing-line" points="${tensionPts.map(p=>`${p.cx},${Math.round(p.cy)}`).join(' ')}" />`:'';
 const dotsSvg=tensionPts.map(p=>`<circle class="studio-pacing-dot" cx="${p.cx}" cy="${Math.round(p.cy)}" r="4" data-analytics-chapter="${safeId(p.c.id)}"><title>第 ${p.c.number} 章张力指数：${p.c.tension}/100（对话占比 ${p.c.dialoguePct}%）</title></circle>`).join('');
 const avgLineSvg=avgY!==null?`<line class="studio-pacing-avg-line" x1="${padLeft-6}" y1="${Math.round(avgY)}" x2="${svgW-14}" y2="${Math.round(avgY)}" /><text class="studio-pacing-axis-label" x="${padLeft-8}" y="${Math.round(avgY)+3}" text-anchor="end">均值</text>`:'';

 const alertsHtml=alerts.length?alerts.map((a,i)=>`<article class="studio-analytics-alert" data-level="${esc(a.level)}">
  <div class="studio-analytics-alert-main"><strong>${esc(a.title)}</strong><p>${esc(a.detail)}</p></div>
  <div class="studio-analytics-alert-actions">
   <button type="button" class="ghost-btn" data-analytics-jump="${safeId(a.chapterId)}">跳转原章</button>
   <button type="button" class="ghost-btn" data-analytics-prompt="${i}">✦ 让灵感助手调节奏</button>
  </div>
 </article>`).join(''):`<article class="studio-analytics-alert" data-level="ok"><div class="studio-analytics-alert-main"><strong>节奏整体均衡</strong><p>${analytics.writtenCount>=2?'暂未发现明显过短断档章、连续平淡段或极端对话失衡。':'写出 2 章以上正文后，系统会自动识别篇幅断档、连续平淡段与对话比例失衡。'}</p></div></article>`;

 const missingHtml=missingChars.length?`<div class="studio-analytics-alerts">${missingChars.slice(0,4).map((row,i)=>`<article class="studio-analytics-alert" data-level="warn">
  <div class="studio-analytics-alert-main"><strong>⚠️ 核心人物「${esc(row.name)}」已连续 ${row.absentStreak} 章未出场</strong><p>全书共在 ${row.appearedChapters} 章提及 ${row.totalMentions} 次，上次露面停留在第 ${row.lastAppearedIndex+1} 章，注意避免写忘掉线。</p></div>
  <div class="studio-analytics-alert-actions">
   <button type="button" class="ghost-btn" data-analytics-missing-prompt="${i}">✦ 构思回归切入</button>
  </div>
 </article>`).join('')}</div>`:'';

 const matrixHtml=matrix.rows.length&&matrix.chapters.length?`<div class="studio-matrix-wrap"><table class="studio-matrix-table" aria-label="人物出场热力矩阵">
  <thead><tr><th class="studio-matrix-char">人物（提及总次）</th>${matrix.chapters.map(c=>`<th class="studio-matrix-ch" title="第 ${c.number} 章：${esc(c.title)}">第${c.number}章</th>`).join('')}</tr></thead>
  <tbody>${matrix.rows.map(row=>`<tr>
   <th class="studio-matrix-char">
    <span class="studio-matrix-char-name">${esc(row.name)}</span>
    <small>${row.totalMentions} 次</small>
    ${row.absentStreak>=3&&row.totalMentions>=2?`<span class="studio-matrix-missing-badge">掉线 ${row.absentStreak} 章</span>`:''}
   </th>
   ${row.cells.map(cell=>`<td><button type="button" class="studio-matrix-cell${cell.count>0?' is-clickable':''}" data-heat="${cell.heat}" data-matrix-chapter="${safeId(cell.chapterId)}" data-matrix-query="${esc(row.name)}" title="${esc(row.name)} 在第 ${cell.chapterNumber} 章《${esc(cell.chapterTitle)}》出现 ${cell.count} 次${cell.count>0?'（点击跳转并定位）':''}">${cell.count||'·'}</button></td>`).join('')}
  </tr>`).join('')}</tbody>
 </table></div>`:'<div class="empty">请先在「设定库」创建人物卡并写出章节正文，系统将自动生成 0 费用的人物出场热力矩阵与防写忘预警。</div>';

 const panel=document.createElement('section');
 panel.className='panel story-panel-wide studio-analytics-panel';
 panel.id='studioStoryAnalytics';
 panel.innerHTML=`<div class="panel-title">
  <div><h3>📊 全书节奏曲线与人物出场诊断仪</h3><p class="panel-subtitle">纯本机规则实时计算（0 模型费用），一眼定位过短章、平淡段、对话占比失衡与掉线人物。</p></div>
  <span>已写 ${analytics.writtenCount}/${analytics.chapters.length} 章</span>
 </div>
 <div class="studio-analytics-kpis">
  <div class="studio-analytics-kpi"><small>全书章均字数</small><strong>${analytics.avgWords.toLocaleString()}</strong><span>总计 ${analytics.totalWords.toLocaleString()} 字</span></div>
  <div class="studio-analytics-kpi"><small>平均冲突张力</small><strong>${analytics.avgTension}<small>/100</small></strong><span>结合动作冲突词与短句节奏</span></div>
  <div class="studio-analytics-kpi"><small>平均对话占比</small><strong>${analytics.avgDialoguePct}%</strong><span>网文常见舒适区间 25%–55%</span></div>
  <div class="studio-analytics-kpi"><small>掉线人物预警</small><strong>${missingChars.length}</strong><span>${missingChars.length?'有核心角色连续 ≥3 章未露面':'核心角色出场节奏健康'}</span></div>
 </div>
 <div class="studio-analytics-block">
  <div class="studio-analytics-block-head">
   <h4>章节字数与情绪张力双轨图</h4>
   <div class="studio-pacing-legend"><span><i class="is-bar"></i>字数柱（点击直达）</span><span><i class="is-line"></i>冲突张力曲线</span><span><i class="is-avg"></i>章均字数线</span></div>
  </div>
  ${analytics.chapters.length?`<div class="studio-pacing-chart-wrap"><svg class="studio-pacing-svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="全书章节字数与情绪张力曲线">${avgLineSvg}${barsSvg}${polylineSvg}${dotsSvg}</svg></div>`:'<div class="empty">还没有章节，建章后这里会展示全书节奏曲线。</div>'}
  <div class="studio-analytics-alerts">${alertsHtml}</div>
 </div>
 <div class="studio-analytics-block">
  <div class="studio-analytics-block-head">
   <h4>人物出场热力矩阵（点击格子直达原章并定位角色）</h4>
   <div class="studio-pacing-legend"><span>少 <i class="is-h0"></i><i class="is-h1"></i><i class="is-h2"></i><i class="is-h3"></i><i class="is-h4"></i> 多</span></div>
  </div>
  ${missingHtml}
  ${matrixHtml}
 </div>`;

 const anchor=mainEl.querySelector('.workflow-card')||mainEl.querySelector('.view-head');
 if(anchor)anchor.insertAdjacentElement('afterend',panel);
 else mainEl.prepend(panel);

 const jumpToChapter=(cid,query='')=>{
  if(!openWorkspaceChapter(cid))return;
  render();
  if(query)authorCurrentEditorTools()?.open(query);
 };
 panel.querySelectorAll('[data-analytics-chapter]').forEach(el=>{
  el.style.cursor='pointer';
  el.addEventListener('click',()=>jumpToChapter(el.dataset.analyticsChapter));
 });
 panel.querySelectorAll('[data-analytics-jump]').forEach(btn=>btn.onclick=()=>jumpToChapter(btn.dataset.analyticsJump));
 panel.querySelectorAll('[data-analytics-prompt]').forEach(btn=>btn.onclick=()=>{
  const item=alerts[Number(btn.dataset.analyticsPrompt)];
  if(!item)return;
  if(globalThis.MoyuAgentChat?.fillDraft?.(item.promptHint,{replace:false}))toast('已把节奏诊断建议填入右侧灵感助手');
  else toast('灵感助手暂不可用');
 });
 panel.querySelectorAll('[data-analytics-missing-prompt]').forEach(btn=>btn.onclick=()=>{
  const row=missingChars[Number(btn.dataset.analyticsMissingPrompt)];
  if(!row)return;
  const prompt=MoyuStudioStoryAnalytics.composeMissingCharacterPrompt(row,latestWritten?.title||'最新章节');
  if(globalThis.MoyuAgentChat?.fillDraft?.(prompt,{replace:false}))toast(`已把「${row.name}」回归构思填入右侧灵感助手`);
  else toast('灵感助手暂不可用');
 });
 panel.querySelectorAll('[data-matrix-chapter]').forEach(btn=>btn.onclick=()=>{
  jumpToChapter(btn.dataset.matrixChapter,btn.dataset.matrixQuery||'');
 });
}
