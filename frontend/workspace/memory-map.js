'use strict';

// 记忆关系图。

function authorRenderObsidianMarkdownHtml(mdText,nodeByTitle){
 const raw=String(mdText||'').replace(/\r\n/g,'\n');
 if(!raw.trim())return '<p class="studio-chain-empty">暂无笔记内容，点击上方「✏️ 编辑」即可使用 [[双链]]、#标签 与 > [!info] 提示块记录长篇记忆。</p>';
 const lines=raw.split('\n');
 const htmlParts=[];
 let inCallout=false;
 const renderInline=str=>{
  const text=String(str||'');
  const tokenRe=/\*\*([^*]+)\*\*|`([^`]+)`|!?\[\[([^\[\]\|#]+?)(?:#[^\[\]\|]+)?(?:\|([^\[\]]+))?\]\]|(^|[\s，。、；;（(])#([\u4e00-\u9fffA-Za-z0-9_/\-]{1,32})/g;
  let out='',lastIdx=0,m;
  while((m=tokenRe.exec(text))!==null){
   if(m.index>lastIdx)out+=esc(text.slice(lastIdx,m.index));
   if(m[1]!==undefined){
    out+=`<strong>${esc(m[1])}</strong>`;
   }else if(m[2]!==undefined){
    out+=`<code>${esc(m[2])}</code>`;
   }else if(m[3]!==undefined){
    const cleanTarget=String(m[3]||'').trim();
    const label=String(m[4]||cleanTarget).trim();
    const hit=nodeByTitle.get(cleanTarget.toLowerCase());
    const tip=hit?`跳转到 [[${cleanTarget}]]（${hit.type||''}）`:`点击新建双链笔记 [[${cleanTarget}]]`;
    out+=`<button type="button" class="studio-wikilink-chip${hit?' is-resolved':' is-missing'}" data-wiki-jump-title="${esc(cleanTarget)}" title="${esc(tip)}">[[${esc(label)}]]</button>`;
   }else{
    out+=`${esc(m[5]||'')}<span class="studio-wiki-tag">#${esc(m[6]||'')}</span>`;
   }
   lastIdx=tokenRe.lastIndex;
  }
  if(lastIdx<text.length)out+=esc(text.slice(lastIdx));
  return out;
 };
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  const cm=line.match(/^>\s*\[!(\w+)\]\s*(.*)$/i);
  if(cm){
   if(inCallout){htmlParts.push('</div>');inCallout=false}
   const kind=cm[1].toLowerCase();
   const title=cm[2]||kind.toUpperCase();
   htmlParts.push(`<div class="studio-wiki-callout is-${esc(kind)}"><div class="studio-wiki-callout-title">${esc(title)}</div>`);
   inCallout=true;
   continue;
  }
  if(inCallout&&line.startsWith('>')){
   htmlParts.push(`<p>${renderInline(line.replace(/^>\s?/,'').trim())}</p>`);
   continue;
  }
  if(inCallout){htmlParts.push('</div>');inCallout=false}
  if(/^###\s+/.test(line))htmlParts.push(`<h4>${renderInline(line.replace(/^###\s+/,''))}</h4>`);
  else if(/^##\s+/.test(line))htmlParts.push(`<h3>${renderInline(line.replace(/^##\s+/,''))}</h3>`);
  else if(/^#\s+/.test(line))htmlParts.push(`<h2>${renderInline(line.replace(/^#\s+/,''))}</h2>`);
  else if(/^[-*]\s+/.test(line))htmlParts.push(`<div class="studio-wiki-li">• ${renderInline(line.replace(/^[-*]\s+/,''))}</div>`);
  else if(line.trim())htmlParts.push(`<p>${renderInline(line)}</p>`);
 }
 if(inCallout)htmlParts.push('</div>');
 return htmlParts.join('');
}

const MoyuStudioObsidianGraph=(()=>{
 const STORAGE_PREFIX='moyu.studio.obsidianGraph.v37r4:';
 const DEFAULT_GROUPS=[
  {id:'g-lead',query:'role:protagonist',label:'主角核心',color:'#0ea5e9'},
  {id:'g-hostile',query:'role:hostile',label:'反派 / 强敌',color:'#ef4444'},
  {id:'g-ally',query:'role:ally',label:'搭档 / 盟友',color:'#10b981'},
  {id:'g-item',query:'type:物品|道具|法宝|器物|武器|装备|功法|秘籍|丹药|宝物|信物',label:'物品与器物',color:'#d97706'},
  {id:'g-event',query:'type:事件|时间线',label:'关键事件',color:'#3b82f6'},
  {id:'g-world',query:'type:规则|世界观|势力|地点',label:'世界观与法则',color:'#8b5cf6'},
  {id:'g-plot',query:'type:伏笔',label:'伏笔线索',color:'#f59e0b'},
  {id:'g-ch',query:'type:章节',label:'章节记录',color:'#64748b'}
 ];
 const ITEM_TYPES=new Set(['物品','道具','法宝','器物','武器','装备','功法','秘籍','丹药','宝物','信物']);
 const EVENT_TYPES=new Set(['事件','时间线']);
 const isCharacterNode=n=>Boolean(n&&n.source_kind==='entity'&&String(n.type||'').trim()==='人物');
 const isItemNode=n=>Boolean(n&&n.source_kind==='entity'&&ITEM_TYPES.has(String(n.type||'').trim()));
 const isEventNode=n=>Boolean(n&&(n.source_kind==='event'||(n.source_kind==='entity'&&EVENT_TYPES.has(String(n.type||'').trim()))));
 const DEFAULT_CONFIG=()=>({
  preset:'core', // 'core' | 'items' | 'events' | 'global' | 'local' | 'online'
  localDepth:2,
  localDirection:'both', // 'both' | 'out' | 'in'
  searchQuery:'',
  settingsOpen:false,
  filters:{
   showOrphans:true,
   existingOnly:false,
   showTags:false,
   showChapters:true,
   showPlots:true,
   showMentions:true
  },
  groups:DEFAULT_GROUPS.map(g=>({...g})),
  display:{
   arrows:true,
   edgeLabels:true,
   textFade:0.72,
   nodeSize:1.0,
   linkThickness:1.0
  },
  forces:{
   centerForce:0.18,
   repelForce:860,
   linkForce:0.26,
   linkDistance:176
  }
 });

 function cfgKey(){
  const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default';
  const bid=state?.branch_id||'main';
  return `${STORAGE_PREFIX}${pid}:${bid}`;
 }
 function loadConfig(initialPreset){
  const base=DEFAULT_CONFIG();
  try{
   const raw=JSON.parse(localStorage.getItem(cfgKey())||'null');
   if(raw&&typeof raw==='object'){
    if(raw.filters&&typeof raw.filters==='object')Object.assign(base.filters,raw.filters);
    if(raw.display&&typeof raw.display==='object')Object.assign(base.display,raw.display);
    if(raw.forces&&typeof raw.forces==='object')Object.assign(base.forces,raw.forces);
    if(Array.isArray(raw.groups))base.groups=raw.groups.slice(0,12).map((g,i)=>({
     id:String(g.id||`g-${i}`),query:String(g.query||''),label:String(g.label||g.query||'分组'),color:String(g.color||'#8b5cf6')
    }));
    if(Number.isFinite(raw.localDepth))base.localDepth=Math.max(1,Math.min(3,Math.round(raw.localDepth)));
    if(['both','out','in'].includes(raw.localDirection))base.localDirection=raw.localDirection;
   }
  }catch{}
  if(initialPreset&&['core','items','events','global','local','online'].includes(initialPreset))base.preset=initialPreset;
  return base;
 }
 function saveConfig(cfg){
  try{
   localStorage.setItem(cfgKey(),JSON.stringify({
    localDepth:cfg.localDepth,localDirection:cfg.localDirection,
    filters:cfg.filters,groups:cfg.groups,display:cfg.display,forces:cfg.forces
   }));
  }catch{}
 }
 function loadPins(){
  try{return JSON.parse(localStorage.getItem(cfgKey()+':pins')||'{}')||{}}catch{return {}}
 }
 function savePins(pins){
  try{localStorage.setItem(cfgKey()+':pins',JSON.stringify(pins))}catch{}
 }

 function hashSeed(str){
  let h=2166136261;
  for(let i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,16777619)}
  return (h>>>0)/4294967296;
 }
 function matchQuery(node,rawQuery){
  const q=String(rawQuery||'').trim().toLowerCase();
  if(!q)return false;
  const parts=q.split(/\s+/).filter(Boolean);
  return parts.every(tok=>{
   if(tok.startsWith('type:')){
    const vals=tok.slice(5).split('|').filter(Boolean);
    return vals.some(v=>String(node.type||'').toLowerCase().includes(v));
   }
   if(tok.startsWith('role:')){
    const vals=tok.slice(5).split('|').filter(Boolean);
    const pol=String(node.role_polarity||'').toLowerCase();
    const badge=String(node.role_badge||'').toLowerCase();
    return vals.some(v=>pol===v||badge.includes(v));
   }
   if(tok.startsWith('tag:')||tok.startsWith('#')){
    const tv=tok.replace(/^tag:/,'').replace(/^#/,'');
    return (node.tags||[]).some(t=>String(t).toLowerCase().includes(tv));
   }
   if(tok.startsWith('hop:')){
    const hv=Number(tok.slice(4));
    return Number.isFinite(hv)&&Number(node.hop)===hv;
   }
   if(tok==='pinned'||tok==='常驻'||tok==='锁链')return Boolean(node.pinned);
   if(tok==='online'||tok==='在线')return Boolean(node.in_active_chain);
   if(tok==='dead'||tok==='亡故')return Boolean(node.is_dead);
   return String(node.title||'').toLowerCase().includes(tok)
    ||String(node.graph_label||'').toLowerCase().includes(tok)
    ||String(node.type||'').toLowerCase().includes(tok)
    ||String(node.role_badge||'').toLowerCase().includes(tok)
    ||(node.aliases||[]).some(a=>String(a).toLowerCase().includes(tok))
    ||(node.tags||[]).some(t=>String(t).toLowerCase().includes(tok))
    ||String(node.excerpt||'').toLowerCase().includes(tok);
  });
 }

 function resolveNodeColor(node,groups,palette){
  if(node.source_kind==='unresolved')return palette.unresolved;
  if(node.source_kind==='tag')return palette.tagNode;
  if(node.is_dead)return '#dc2626';
  for(const g of groups){
   if(g.query&&matchQuery(node,g.query))return g.color||palette.defaultNode;
  }
  const byType={'人物':'#64748b','伏笔':'#f59e0b','规则':'#8b5cf6','世界观':'#6366f1','势力':'#f43f5e','地点':'#3b82f6','物品':'#d97706','章节':'#64748b'};
  return byType[node.type]||palette.defaultNode;
 }

 function getThemePalette(){
  const theme=document.documentElement.getAttribute('data-theme')||'light';
  if(theme==='dark'){
   return {
    bg:'#11141c',grid:'rgba(148,163,184,0.08)',
    label:'#e2e8f0',labelSub:'#94a3b8',labelStroke:'rgba(17,20,28,0.88)',
    pillBg:'rgba(17,20,28,0.86)',pillBorder:'rgba(148,163,184,0.28)',pillText:'#cbd5e1',
    defaultNode:'#2dd4bf',unresolved:'#94a3b8',tagNode:'#a78bfa',
    nodeStroke:'rgba(255,255,255,0.28)',selStroke:'#ffffff',
    edges:{hostile:'#f87171',ally:'#34d399',wikilink:'#a78bfa',rule:'#818cf8',foreshadow:'#fbbf24',unresolved:'#64748b',tag:'#c084fc',chapter:'rgba(148,163,184,0.34)',mention:'rgba(148,163,184,0.26)',neutral:'rgba(148,163,184,0.48)'}
   };
  }
  if(theme==='paper'){
   return {
    bg:'#f7f1e3',grid:'rgba(120,98,68,0.09)',
    label:'#2c241b',labelSub:'#73624d',labelStroke:'rgba(247,241,227,0.92)',
    pillBg:'rgba(252,248,239,0.92)',pillBorder:'rgba(120,98,68,0.24)',pillText:'#4c3d2c',
    defaultNode:'#0f766e',unresolved:'#9a8c79',tagNode:'#7c3aed',
    nodeStroke:'rgba(255,255,255,0.9)',selStroke:'#1f1912',
    edges:{hostile:'#dc2626',ally:'#059669',wikilink:'#7c3aed',rule:'#4f46e5',foreshadow:'#d97706',unresolved:'#a8a29e',tag:'#9333ea',chapter:'rgba(120,98,68,0.28)',mention:'rgba(120,98,68,0.22)',neutral:'rgba(120,98,68,0.46)'}
   };
  }
  return {
   bg:'#f8fafc',grid:'rgba(15,23,42,0.06)',
   label:'#0f172a',labelSub:'#64748b',labelStroke:'rgba(248,250,252,0.92)',
   pillBg:'rgba(255,255,255,0.92)',pillBorder:'rgba(15,23,42,0.14)',pillText:'#334155',
   defaultNode:'#0d9488',unresolved:'#94a3b8',tagNode:'#7c3aed',
   nodeStroke:'#ffffff',selStroke:'#0f172a',
   edges:{hostile:'#ef4444',ally:'#10b981',wikilink:'#8b5cf6',rule:'#6366f1',foreshadow:'#f59e0b',unresolved:'#94a3b8',tag:'#a855f7',chapter:'rgba(100,116,139,0.28)',mention:'rgba(100,116,139,0.22)',neutral:'rgba(100,116,139,0.45)'}
  };
 }

 function bindToolbarRoving(bar){
  if(!bar||('focusGroup' in HTMLElement.prototype))return;
  const getItems=()=>[...bar.querySelectorAll('button:not([hidden]):not([disabled])')];
  const sync=()=>{
   const items=getItems();
   items.forEach((b,i)=>{b.tabIndex=i===0?0:-1});
  };
  sync();
  bar.addEventListener('focusin',({target})=>{
   const items=getItems();
   if(items.includes(target))items.forEach(b=>{b.tabIndex=b===target?0:-1});
  });
  bar.addEventListener('keydown',e=>{
   const items=getItems();if(!items.length)return;
   const idx=items.indexOf(document.activeElement);if(idx<0)return;
   let next=-1;
   if(e.key==='ArrowRight')next=(idx+1)%items.length;
   else if(e.key==='ArrowLeft')next=(idx-1+items.length)%items.length;
   else if(e.key==='Home')next=0;
   else if(e.key==='End')next=items.length-1;
   if(next>=0){e.preventDefault();items[next].focus()}
  });
 }

 function mount(container,options={}){
  let rawGraph=options.graph||{nodes:[],edges:[],stats:{}};
  const compact=Boolean(options.compact);
  const cfg=loadConfig(options.initialPreset);
  const pins=loadPins();
  const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches||false;
  let selectedId=String(options.initialSelectedId||'');
  let hoverId='';
  let zoom=1,panX=0,panY=0;
  let width=720,height=compact?520:620;
  let alpha=0;
  let rafId=0;
  let pulsePhase=0;
  let destroyed=false;
  let animState=null; // { active, cursor, orderList, timer }
  let simNodes=[],simEdges=[],simById=new Map(),adjOut=new Map(),adjIn=new Map();
  let dragState=null;
  let pointerPos={x:0,y:0};
  let relationModalOpen=false;
  let relationDraft={from:'',to:'',type:'宿敌',note:''};
  let ctxMenu=null; // { node, x, y }
  let fullscreen=false;

  container.innerHTML=`<div class="studio-obs-shell${compact?' is-compact':''}${cfg.settingsOpen?' has-drawer-open':''}">
   <div class="studio-obs-stage">
    <canvas class="studio-obs-canvas" tabindex="0" aria-label="交互式力导向关系图谱，支持滚轮缩放、拖拽节点与双击查阅笔记"></canvas>
    <div class="studio-obs-topbar">
     <div class="studio-obs-top-left" role="toolbar" focusgroup="toolbar wrap" aria-label="关系图谱视图与连线工具栏">
      <div class="studio-obs-seg" role="group" aria-label="图谱模式">
       <button type="button" class="studio-obs-chip" data-obs-preset="core" aria-pressed="${cfg.preset==='core'}">👥 人物关系网</button>
       <button type="button" class="studio-obs-chip" data-obs-preset="items" aria-pressed="${cfg.preset==='items'}">🗡 物品关系网</button>
       <button type="button" class="studio-obs-chip" data-obs-preset="events" aria-pressed="${cfg.preset==='events'}">⚡ 事件关系网</button>
       <button type="button" class="studio-obs-chip" data-obs-preset="global" aria-pressed="${cfg.preset==='global'}">🌌 全书星图</button>
       <button type="button" class="studio-obs-chip" data-obs-preset="local" aria-pressed="${cfg.preset==='local'}">🎯 局部图谱</button>
       <button type="button" class="studio-obs-chip" data-obs-preset="online" aria-pressed="${cfg.preset==='online'}">🔥 本章在线</button>
      </div>
      <div class="studio-obs-local-bar" data-obs-local-bar hidden>
       <label>深度 <input type="range" min="1" max="3" step="1" value="${cfg.localDepth}" data-obs-local-depth><span data-obs-depth-val>${cfg.localDepth}跳</span></label>
       <select data-obs-local-dir aria-label="局部连线方向">
        <option value="both" ${cfg.localDirection==='both'?'selected':''}>双向关联</option>
        <option value="out" ${cfg.localDirection==='out'?'selected':''}>仅看指出</option>
        <option value="in" ${cfg.localDirection==='in'?'selected':''}>仅看反链</option>
       </select>
      </div>
      <span role="separator" aria-orientation="vertical" class="studio-obs-sep"></span>
      <button type="button" class="studio-obs-chip is-accent" data-obs-new-rel title="在图谱中直接连接两位人物或设定建立语义关系">🔗 连线建关系</button>
      ${options.onOpenFullModal?'<button type="button" class="studio-obs-chip" data-obs-open-full title="打开全屏记忆中枢关系图谱">⛶ 全屏星图</button>':''}
     </div>
     <div class="studio-obs-top-right">
      <button type="button" class="studio-obs-icon-btn" data-obs-animate title="按世界基石 → 人物 → 伏笔 → 章节顺序播放剧情生长动画" aria-pressed="false">▶ 回放</button>
      <button type="button" class="studio-obs-icon-btn" data-obs-toggle-settings title="打开图谱设置（过滤 / 分组配色 / 显示 / 物理作用力）" aria-pressed="${cfg.settingsOpen}">⚙ 图谱设置</button>
      ${compact?'':'<button type="button" class="studio-obs-icon-btn" data-obs-fullscreen title="切换沉浸全屏看图" aria-pressed="false">⛶</button>'}
     </div>
    </div>
    <aside class="studio-obs-drawer" data-obs-drawer ${cfg.settingsOpen?'':'hidden'} aria-label="图谱设置抽屉"></aside>
    <div class="studio-obs-bottom-left">
     <div class="studio-obs-zoom-bar" role="group" aria-label="画布缩放">
      <button type="button" data-obs-zoom="out" aria-label="缩小画布" title="缩小 (-)">－</button>
      <span data-obs-zoom-val>100%</span>
      <button type="button" data-obs-zoom="in" aria-label="放大画布" title="放大 (+)">＋</button>
      <button type="button" data-obs-fit title="居中适配全部节点 (0)">适配</button>
      <button type="button" data-obs-reheat title="重新物理舒展排布">✨ 排布</button>
     </div>
     <div class="studio-obs-legend" data-obs-legend>
      <span class="studio-obs-stat-pill" data-obs-live-stat>0 节点 · 0 连线</span>
     </div>
    </div>
    <div class="studio-obs-empty-guide" data-obs-empty hidden>
     <p>当前筛选条件下没有可显示的图谱节点</p>
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-obs-empty-reset>↻ 显示全部节点</button>
    </div>
    <div class="studio-obs-inspector" data-obs-inspector hidden></div>
    <div class="studio-obs-tooltip" data-obs-tooltip hidden role="status"></div>
    <div class="studio-obs-ctx-menu" data-obs-ctx hidden role="menu"></div>
    <div class="studio-obs-rel-popover" data-obs-rel-pop hidden role="dialog" aria-modal="true" aria-label="在关系图谱中连线建关系"></div>
    <div class="studio-obs-anim-banner" data-obs-anim-banner hidden></div>
   </div>
  </div>`;

  const shell=container.querySelector('.studio-obs-shell');
  const stage=container.querySelector('.studio-obs-stage');
  const canvas=container.querySelector('.studio-obs-canvas');
  const ctx=canvas.getContext('2d');
  const drawer=container.querySelector('[data-obs-drawer]');
  const inspector=container.querySelector('[data-obs-inspector]');
  const tooltip=container.querySelector('[data-obs-tooltip]');
  const ctxMenuEl=container.querySelector('[data-obs-ctx]');
  const relPop=container.querySelector('[data-obs-rel-pop]');
  const localBar=container.querySelector('[data-obs-local-bar]');
  const zoomValEl=container.querySelector('[data-obs-zoom-val]');
  const legendEl=container.querySelector('[data-obs-legend]');
  let statEl=container.querySelector('[data-obs-live-stat]');
  function syncLegend(){
   if(!legendEl)return;
   const items=cfg.preset==='core'
    ?[['#0ea5e9','主角'],['#ef4444','敌对/反派'],['#10b981','搭档/盟友'],['#64748b','其他人物']]
    :cfg.preset==='items'
     ?[['#d97706','物品 / 器物 / 功法']]
     :cfg.preset==='events'
      ?[['#3b82f6','关键事件']]
      :[['#0ea5e9','主角'],['#ef4444','反派'],['#10b981','盟友'],['#d97706','物品'],['#3b82f6','事件'],['#8b5cf6','世界/规则'],['#f59e0b','伏笔']];
   legendEl.innerHTML=`${items.map(([c,t])=>`<span><i style="background:${c}"></i>${t}</span>`).join('')}<span class="studio-obs-stat-pill" data-obs-live-stat>${simNodes.length} 节点 · ${simEdges.length} 连线</span>`;
   statEl=legendEl.querySelector('[data-obs-live-stat]');
  }
  const emptyGuideEl=container.querySelector('[data-obs-empty]');
  const animBanner=container.querySelector('[data-obs-anim-banner]');
  bindToolbarRoving(container.querySelector('.studio-obs-top-left'));
  const setDrawerOpen=open=>{
   cfg.settingsOpen=Boolean(open);
   drawer.hidden=!cfg.settingsOpen;
   shell.classList.toggle('has-drawer-open',cfg.settingsOpen);
   container.querySelector('[data-obs-toggle-settings]')?.setAttribute('aria-pressed',String(cfg.settingsOpen));
  };
  emptyGuideEl?.querySelector('[data-obs-empty-reset]')?.addEventListener('click',()=>{
   cfg.preset='global';cfg.searchQuery='';
   cfg.filters={...cfg.filters,showOrphans:true,existingOnly:false,showChapters:true,showPlots:true,showMentions:true};
   saveConfig(cfg);buildVisibleGraph({preservePos:false});if(cfg.settingsOpen)renderDrawer();
  });

  function resizeCanvas(){
   if(destroyed||!stage.isConnected)return;
   const rect=stage.getBoundingClientRect();
   width=Math.max(320,Math.round(rect.width||720));
   height=Math.max(compact?460:420,Math.round(rect.height||(compact?520:620)));
   const dpr=Math.min(window.devicePixelRatio||1,2);
   canvas.width=Math.round(width*dpr);
   canvas.height=Math.round(height*dpr);
   canvas.style.width=`${width}px`;
   canvas.style.height=`${height}px`;
   ctx.setTransform(dpr,0,0,dpr,0,0);
   renderFrame();
  }

  function screenToWorld(sx,sy){
   return {x:(sx-width/2-panX)/zoom,y:(sy-height/2-panY)/zoom};
  }
  function worldToScreen(wx,wy){
   return {x:wx*zoom+width/2+panX,y:wy*zoom+height/2+panY};
  }

  function nodeRadius(n){
   const base=n.source_kind==='tag'?6.5:(n.source_kind==='unresolved'?7.5:(n.role_polarity==='protagonist'?15:9.5));
   const degBoost=Math.min(10,Math.log2(1+(n._visDeg||n.degree||0))*2.8);
   const pinBoost=n.pinned?1.6:0;
   return (base+degBoost+pinBoost)*cfg.display.nodeSize;
  }

  function buildVisibleGraph({preservePos=true}={}){
   const oldPos=new Map();
   if(preservePos){
    simNodes.forEach(sn=>oldPos.set(sn.id,{x:sn.x,y:sn.y,vx:sn.vx,vy:sn.vy,fx:sn.fx,fy:sn.fy}));
   }
   const baseNodes=Array.isArray(rawGraph.nodes)?rawGraph.nodes:[];
   const baseEdges=Array.isArray(rawGraph.edges)?rawGraph.edges:[];
   const unNodes=!cfg.filters.existingOnly&&Array.isArray(rawGraph.unresolved_nodes)?rawGraph.unresolved_nodes:[];
   const unEdges=!cfg.filters.existingOnly&&Array.isArray(rawGraph.unresolved_edges)?rawGraph.unresolved_edges:[];
   const tgNodes=cfg.filters.showTags&&Array.isArray(rawGraph.tag_nodes)?rawGraph.tag_nodes:[];
   const tgEdges=cfg.filters.showTags&&Array.isArray(rawGraph.tag_edges)?rawGraph.tag_edges:[];

   const poolNodes=[...baseNodes,...unNodes,...tgNodes];
   const poolEdges=[...baseEdges,...unEdges,...tgEdges];
   const poolMap=new Map(poolNodes.map(n=>[n.id,n]));

   // 视图预设筛选：人物 / 物品 / 事件严格分网，互不混杂
   let filteredNodes=poolNodes.filter(n=>{
    if(cfg.preset==='core')return isCharacterNode(n);
    if(cfg.preset==='items')return isItemNode(n);
    if(cfg.preset==='events')return isEventNode(n);
    if(cfg.preset==='online'){
     if(!n.in_active_chain&&n.source_kind!=='tag'&&n.source_kind!=='unresolved')return false;
    }
    if(!cfg.filters.showChapters&&n.source_kind==='chapter')return false;
    if(!cfg.filters.showPlots&&n.source_kind==='plot')return false;
    return true;
   });

   // 局部图谱（Local Graph）：以选中节点或主角为圆心展开 Depth 跳
   if(cfg.preset==='local'){
    let centerId=selectedId&&poolMap.has(selectedId)?selectedId:'';
    if(!centerId){
     const lead=poolNodes.find(n=>n.role_polarity==='protagonist')||poolNodes.find(n=>n.in_active_chain&&n.source_kind!=='chapter')||poolNodes[0];
     centerId=lead?.id||'';
     if(centerId)selectedId=centerId;
    }
    const keep=new Set(centerId?[centerId]:[]);
    let frontier=new Set(keep);
    for(let d=0;d<cfg.localDepth;d++){
     const next=new Set();
     poolEdges.forEach(e=>{
      if(!cfg.filters.showMentions&&e.kind==='mention')return;
      if((cfg.localDirection==='both'||cfg.localDirection==='out')&&frontier.has(e.from)&&!keep.has(e.to))next.add(e.to);
      if((cfg.localDirection==='both'||cfg.localDirection==='in')&&frontier.has(e.to)&&!keep.has(e.from))next.add(e.from);
     });
     next.forEach(id=>keep.add(id));
     frontier=next;
    }
    filteredNodes=filteredNodes.filter(n=>keep.has(n.id));
   }

   const keepIdSet=new Set(filteredNodes.map(n=>n.id));
   let filteredEdges=poolEdges.filter(e=>{
    if(!keepIdSet.has(e.from)||!keepIdSet.has(e.to))return false;
    if(!cfg.filters.showMentions&&e.kind==='mention')return false;
    return true;
   });

   // 计算当前可见连接度，并执行 Orphans 过滤
   const degMap=new Map();
   filteredEdges.forEach(e=>{
    degMap.set(e.from,(degMap.get(e.from)||0)+1);
    degMap.set(e.to,(degMap.get(e.to)||0)+1);
   });
   if(!cfg.filters.showOrphans){
    filteredNodes=filteredNodes.filter(n=>(degMap.get(n.id)||0)>0||n.id===selectedId);
    const id2=new Set(filteredNodes.map(n=>n.id));
    filteredEdges=filteredEdges.filter(e=>id2.has(e.from)&&id2.has(e.to));
   }

   // 搜索匹配标注（保留上下文或在纯过滤时高亮）
   const hasSearch=Boolean(cfg.searchQuery.trim());
   const totalN=filteredNodes.length||1;
   simNodes=filteredNodes.map((n,idx)=>{
    const prev=oldPos.get(n.id);
    const pinnedPos=pins[n.id];
    const ang=(Math.PI*2*idx)/totalN+(hashSeed(n.id)-0.5)*0.45;
    const rad=n.role_polarity==='protagonist'?14:(135+hashSeed(n.id+':r')*195);
    const initX=pinnedPos?pinnedPos.x:(prev?prev.x:Math.cos(ang)*rad);
    const initY=pinnedPos?pinnedPos.y:(prev?prev.y:Math.sin(ang)*rad);
    return {
     ...n,
     _visDeg:degMap.get(n.id)||0,
     _searchMatch:!hasSearch||matchQuery(n,cfg.searchQuery),
     x:initX,y:initY,
     vx:prev?prev.vx*0.3:0,vy:prev?prev.vy*0.3:0,
     fx:pinnedPos?pinnedPos.x:(prev&&prev.fx!=null?prev.fx:null),
     fy:pinnedPos?pinnedPos.y:(prev&&prev.fy!=null?prev.fy:null),
     _pinnedPos:Boolean(pinnedPos)
    };
   });
   simById=new Map(simNodes.map(n=>[n.id,n]));
   adjOut=new Map();adjIn=new Map();
   // 计算平行边曲线偏移，防止双向/多条边完全重叠
   const pairBuckets=new Map();
   simEdges=filteredEdges.map(e=>{
    const pk=e.from<e.to?`${e.from}::${e.to}`:`${e.to}::${e.from}`;
    const arr=pairBuckets.get(pk)||[];
    const item={...e,_src:simById.get(e.from),_dst:simById.get(e.to),_curve:0};
    arr.push(item);pairBuckets.set(pk,arr);
    if(!adjOut.has(e.from))adjOut.set(e.from,new Set());
    if(!adjIn.has(e.to))adjIn.set(e.to,new Set());
    adjOut.get(e.from).add(e.to);adjIn.get(e.to).add(e.from);
    return item;
   }).filter(e=>e._src&&e._dst);
   pairBuckets.forEach(list=>{
    if(list.length===1){list[0]._curve=14;return}
    list.forEach((it,i)=>{
     const sign=i%2===0?1:-1;
     const mag=22+Math.floor(i/2)*22;
     it._curve=sign*mag;
    });
   });

   if(selectedId&&!simById.has(selectedId))selectedId='';
   syncLegend();
   if(emptyGuideEl){
    emptyGuideEl.hidden=simNodes.length>0;
    const p=emptyGuideEl.querySelector('p');
    if(p){
     p.textContent=cfg.preset==='core'
      ?'当前还没有人物节点，请在左侧「角色」标签新建人物'
      :cfg.preset==='items'
       ?'当前还没有物品节点，请在左侧「综合设定 → 物品·功法·其他」新建物品'
       :cfg.preset==='events'
        ?'当前还没有事件节点，点击上方「🧠 提炼本章入库」即可自动沉淀事件关系网'
        :'当前筛选条件下没有可显示的图谱节点';
    }
   }
   if(localBar)localBar.hidden=cfg.preset!=='local';
   container.querySelectorAll('[data-obs-preset]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.obsPreset===cfg.preset)));

   // 预热 150 步物理收敛，保证打开瞬间舒展且中文标签零压字
   alpha=0.95;
   const warmTicks=preservePos&&oldPos.size?54:(reducedMotion?110:150);
   for(let t=0;t<warmTicks;t++)stepPhysics();
   if(!preservePos||!oldPos.size)fitView(false);
   renderInspector();
   startLoop();
  }

  function labelHalfWidth(n){
   const txtLen=String(n.graph_label||n.title||'').length+(n.pinned?1.6:0)+(n.is_dead?1.4:0);
   return Math.max(nodeRadius(n)+16,Math.min(108,txtLen*6.3+14));
  }

  function stepPhysics(){
   if(alpha<0.003||!simNodes.length)return;
   const {centerForce,repelForce,linkForce,linkDistance}=cfg.forces;
   const nLen=simNodes.length;
   // 1. Coulomb 排斥力 + 中文标题实宽椭圆防碰撞
   for(let i=0;i<nLen;i++){
    const a=simNodes[i];
    const ra=nodeRadius(a);
    const hwa=labelHalfWidth(a);
    for(let j=i+1;j<nLen;j++){
     const b=simNodes[j];
     let dx=b.x-a.x,dy=b.y-a.y;
     let distSq=dx*dx+dy*dy;
     if(distSq<1){dx=(hashSeed(a.id+b.id)-0.5)*2;dy=(hashSeed(b.id+a.id)-0.5)*2;distSq=dx*dx+dy*dy||1}
     const dist=Math.sqrt(distSq);
     const ux=dx/dist,uy=dy/dist;
     const rep=(repelForce*10.8)/(distSq+200);
     const fx=ux*rep*alpha,fy=uy*rep*alpha;
     if(a.fx==null){a.vx-=fx;a.vy-=fy}
     if(b.fx==null){b.vx+=fx;b.vy+=fy}
     const minX=hwa+labelHalfWidth(b)+22;
     const minY=ra+nodeRadius(b)+62;
     const ex=dx/minX,ey=dy/minY;
     const eDist=Math.hypot(ex,ey);
     if(eDist<1&&eDist>0.0001){
      const overlap=(1-eDist)*0.56;
      const px=(ex/eDist)*minX*overlap*0.26;
      const py=(ey/eDist)*minY*overlap*0.26;
      if(a.fx==null){a.vx-=px;a.vy-=py}
      if(b.fx==null){b.vx+=px;b.vy+=py}
     }
    }
   }
   // 2. Hooke 弹簧连线拉力
   for(let i=0;i<simEdges.length;i++){
    const e=simEdges[i];
    const a=e._src,b=e._dst;
    const dx=b.x-a.x,dy=b.y-a.y;
    const dist=Math.sqrt(dx*dx+dy*dy)||1;
    const targetDist=linkDistance*(e.kind==='mention'?1.25:(e.kind==='relation'||e.kind==='inferred_relation'?0.92:1.05));
    const pull=(dist-targetDist)*linkForce*0.09*Math.min(1.6,(e.weight||1)*0.55)*alpha;
    const fx=(dx/dist)*pull,fy=(dy/dist)*pull;
    if(a.fx==null){a.vx+=fx;a.vy+=fy}
    if(b.fx==null){b.vx-=fx;b.vy-=fy}
   }
   // 3. 向心力（孤立点拉近外围不飞出视野）
   for(let i=0;i<nLen;i++){
    const a=simNodes[i];
    if(a.fx!=null){a.x=a.fx;a.y=a.fy;a.vx=0;a.vy=0;continue}
    const cMul=a.role_polarity==='protagonist'?centerForce*0.14:(a._visDeg===0?centerForce*0.045:centerForce*0.068);
    a.vx-=a.x*cMul*alpha;
    a.vy-=a.y*cMul*alpha;
    a.vx*=0.82;a.vy*=0.82;
    const maxV=28;
    const v=Math.hypot(a.vx,a.vy);
    if(v>maxV){a.vx=(a.vx/v)*maxV;a.vy=(a.vy/v)*maxV}
    a.x+=a.vx;a.y+=a.vy;
   }
   if(!dragState||dragState.kind!=='node')alpha*=0.972;
  }

  function fitView(renderNow=true){
   if(!simNodes.length){zoom=1;panX=0;panY=0;if(zoomValEl)zoomValEl.textContent='100%';if(renderNow)renderFrame();return}
   let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
   simNodes.forEach(n=>{
    const r=nodeRadius(n)+62;
    if(n.x-r<minX)minX=n.x-r;if(n.x+r>maxX)maxX=n.x+r;
    if(n.y-r<minY)minY=n.y-r;if(n.y+r>maxY)maxY=n.y+r;
   });
   const spanX=Math.max(200,maxX-minX),spanY=Math.max(180,maxY-minY);
   const padX=cfg.settingsOpen?310:96,padY=112;
   const availW=Math.max(220,width-padX),availH=Math.max(200,height-padY);
   zoom=Math.max(0.45,Math.min(1.42,Math.min(availW/spanX,availH/spanY)));
   const cx=(minX+maxX)/2,cy=(minY+maxY)/2;
   panX=-cx*zoom-(cfg.settingsOpen?110:0);
   panY=-cy*zoom;
   if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;
   if(renderNow)renderFrame();
  }

  function isNeighbor(focusId,nodeId){
   if(!focusId)return true;
   if(focusId===nodeId)return true;
   return Boolean(adjOut.get(focusId)?.has(nodeId)||adjIn.get(focusId)?.has(nodeId));
  }

  function renderFrame(){
   return authorDrawMemoryFrame({
  viewport:{zoom,panX,panY,width,height,ctx},
  view:{cfg,reducedMotion,selectedId,hoverId,pulsePhase,destroyed,animState},
  model:{simNodes,simEdges},
  helpers:{hashSeed,resolveNodeColor,getThemePalette,nodeRadius,isNeighbor}
  });
  }

  function startLoop(){
   if(rafId||destroyed)return;
   const tick=()=>{
    rafId=0;
    if(destroyed)return;
    const runningPhysics=alpha>=0.004||(dragState&&dragState.kind==='node');
    if(runningPhysics)stepPhysics();
    pulsePhase+=0.05;
    renderFrame();
    if(runningPhysics||animState?.active||(!reducedMotion&&simNodes.some(n=>n.in_active_chain)&&hoverId)){
     rafId=requestAnimationFrame(tick);
    }
   };
   rafId=requestAnimationFrame(tick);
  }

  function reheat(level=0.72){
   alpha=Math.max(alpha,level);
   startLoop();
  }

  function hitTest(sx,sy){
   const w=screenToWorld(sx,sy);
   const animVisibleIds=animState?.active?new Set(animState.orderList.slice(0,animState.cursor)):null;
   for(let i=simNodes.length-1;i>=0;i--){
    const n=simNodes[i];
    if(animVisibleIds&&!animVisibleIds.has(n.id))continue;
    const r=Math.max(12/zoom,nodeRadius(n)+5/zoom);
    if(Math.hypot(w.x-n.x,w.y-n.y)<=r)return n;
   }
   return null;
  }

  function updateTooltip(node,sx,sy){
   if(!node||(dragState&&dragState.moved)||ctxMenu||relationModalOpen){tooltip.hidden=true;return}
   const stPairs=Object.entries(node.states||{}).slice(0,3);
   tooltip.hidden=false;
   tooltip.innerHTML=`<div class="studio-obs-tt-head"><strong>${esc(node.title)}</strong><span class="record-tag">${esc(node.role_badge||node.type)}</span></div>
    ${stPairs.length?`<div class="studio-obs-tt-states">${stPairs.map(([k,v])=>`<span>${esc(k)}：${esc(v)}</span>`).join('')}</div>`:''}
    ${node.excerpt?`<p>${esc(node.excerpt.slice(0,90))}</p>`:''}
    <small>${node._visDeg} 条连线${node.in_active_chain?' · 本章关联候选':''} · 单击聚焦 · 双击读笔记 · 右键菜单</small>`;
   const tw=tooltip.offsetWidth||260;
   const th=tooltip.offsetHeight||120;
   const left=Math.max(12,Math.min(width-tw-12,sx+16));
   const top=Math.max(54,Math.min(height-th-12,sy+14));
   tooltip.style.left=`${left}px`;tooltip.style.top=`${top}px`;
  }

  function renderInspector(){
   const n=selectedId?simById.get(selectedId):null;
   if(!n){inspector.hidden=true;inspector.innerHTML='';return}
   const inferredEdges=simEdges.filter(e=>e.inferred&&(e.from===n.id||e.to===n.id));
   const stBadges=Object.entries(n.states||{}).slice(0,3).map(([k,v])=>`<span class="studio-obs-insp-st">${esc(k)}:${esc(v)}</span>`).join('');
   inspector.hidden=false;
   inspector.innerHTML=`<div class="studio-obs-insp-info">
    <span class="record-tag">${esc(n.role_badge||n.type)}</span>
    <strong>${esc(n.title)}</strong>
    ${n.is_dead?'<span class="studio-obs-insp-dead">☠ 已亡故</span>':''}
    ${stBadges}
    <small>${n._visDeg} 条关联${n.in_active_chain?' · 🔥 本章关联候选':''}</small>
   </div>
   <div class="studio-obs-insp-actions">
    ${n.source_kind==='chapter'?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-insp-ch="${esc(n.source_id)}">✍️ 跳到正文</button>`:''}
    <button type="button" class="primary-btn studio-chain-mini-btn" data-insp-open>${n.source_kind==='unresolved'?'＋ 建双链笔记':'📝 读/改笔记'}</button>
    <button type="button" class="ghost-btn studio-chain-mini-btn" data-insp-local>🎯 只看TA关系圈</button>
    ${n.source_kind==='entity'?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-insp-rel>🔗 从TA拉线</button>`:''}
    ${inferredEdges.length?`<button type="button" class="ghost-btn studio-chain-mini-btn" data-insp-promote title="将自动推导的语义关系正式写入全书关系账本">✓ 转正推导关系(${inferredEdges.length})</button>`:''}
    <button type="button" class="icon-btn" data-insp-clear aria-label="取消选中">×</button>
   </div>`;
   inspector.querySelector('[data-insp-open]')?.addEventListener('click',()=>{
    if(n.source_kind==='tag'){
     const tagQ='#'+String(n.title||'').replace(/^#/,'');
     cfg.searchQuery=tagQ;
     simNodes.forEach(sn=>{sn._searchMatch=matchQuery(sn,tagQ)});
     if(cfg.settingsOpen)renderDrawer();
     renderFrame();
     toast(`已按标签 ${tagQ} 筛选高亮相关节点`);
     return;
    }
    options.onOpenNote?.(n);
   });
   inspector.querySelector('[data-insp-ch]')?.addEventListener('click',()=>options.onOpenChapter?.(n.source_id));
   inspector.querySelector('[data-insp-local]')?.addEventListener('click',()=>{cfg.preset='local';buildVisibleGraph({preservePos:true});renderDrawer()});
   inspector.querySelector('[data-insp-rel]')?.addEventListener('click',()=>openRelationPopover(n.id));
   inspector.querySelector('[data-insp-clear]')?.addEventListener('click',()=>{selectedId='';renderInspector();renderFrame()});
   inspector.querySelector('[data-insp-promote]')?.addEventListener('click',async btnEv=>{
    const opPid=requestedProject,opBid=state?.branch_id||'main';
    const btn=btnEv.currentTarget;btn.disabled=true;
    try{
     let latestG=null;
     for(const ie of inferredEdges){
      if(destroyed||requestedProject!==opPid)return;
      const res=await authorJSON('/api/studio/wiki/relation',{
       method:'POST',headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},
       body:JSON.stringify({from_entity_id:ie.from,to_entity_id:ie.to,relation_type:ie.label,note:'由图谱自动推导关系一键转正',chapter_id:chapter()?.id||''})
      });
      if(res?.graph)latestG=res.graph;
     }
     if(destroyed||requestedProject!==opPid)return;
     if(latestG){rawGraph=latestG;options.onGraphUpdated?.(latestG);buildVisibleGraph({preservePos:true});toast('已将推导关系正式写入全书关系账本 ✓')}
    }catch(err){if(!destroyed&&btn.isConnected)btn.disabled=false;toast(`转正失败：${err.message}`)}
   });
  }

  function closeCtxMenu(){ctxMenu=null;ctxMenuEl.hidden=true;ctxMenuEl.innerHTML=''}
  function openCtxMenu(node,sx,sy){
   ctxMenu={node,x:sx,y:sy};
   tooltip.hidden=true;
   ctxMenuEl.hidden=false;
   ctxMenuEl.innerHTML=`
    <button type="button" role="menuitem" data-ctx-act="open">${node.source_kind==='unresolved'?'＋ 创建该双链笔记':'📝 打开双链笔记'}</button>
    <button type="button" role="menuitem" data-ctx-act="local">🎯 设为局部图谱中心</button>
    ${node.source_kind==='entity'?'<button type="button" role="menuitem" data-ctx-act="rel">🔗 从此节点拉线建关系</button>':''}
    ${node.editable&&node.source_kind!=='unresolved'?`<button type="button" role="menuitem" data-ctx-act="pin-ai">${node.pinned?'🔓 取消 AI 常驻记忆':'📌 设为 AI 常驻记忆'}</button>`:''}
    <button type="button" role="menuitem" data-ctx-act="pin-pos">${node._pinnedPos?'📍 释放画布坐标锁定':'📍 锁定当前画布位置'}</button>
    ${node.source_kind==='chapter'?'<button type="button" role="menuitem" data-ctx-act="jump-ch">✍️ 跳转到本章正文</button>':''}`;
   const mw=ctxMenuEl.offsetWidth||196;
   const mh=ctxMenuEl.offsetHeight||210;
   ctxMenuEl.style.left=`${Math.max(10,Math.min(width-mw-10,sx))}px`;
   ctxMenuEl.style.top=`${Math.max(48,Math.min(height-mh-10,sy))}px`;
   ctxMenuEl.querySelectorAll('[data-ctx-act]').forEach(btn=>btn.onclick=()=>{
    const act=btn.dataset.ctxAct;closeCtxMenu();
    if(act==='open'){
     if(node.source_kind==='tag'){
      const tagQ='#'+String(node.title||'').replace(/^#/,'');
      cfg.searchQuery=tagQ;
      simNodes.forEach(sn=>{sn._searchMatch=matchQuery(sn,tagQ)});
      if(cfg.settingsOpen)renderDrawer();
      renderFrame();
      toast(`已按标签 ${tagQ} 筛选高亮相关节点`);
     }else{
      options.onOpenNote?.(node);
     }
    }
    else if(act==='local'){selectedId=node.id;cfg.preset='local';buildVisibleGraph({preservePos:true});renderDrawer()}
    else if(act==='rel')openRelationPopover(node.id);
    else if(act==='pin-ai')options.onTogglePin?.(node);
    else if(act==='pin-pos'){
     if(node._pinnedPos){delete pins[node.id];node._pinnedPos=false;node.fx=null;node.fy=null;reheat(0.35)}
     else{pins[node.id]={x:Math.round(node.x),y:Math.round(node.y)};node._pinnedPos=true;node.fx=node.x;node.fy=node.y;renderFrame()}
     savePins(pins);
    }else if(act==='jump-ch')options.onOpenChapter?.(node.source_id);
   });
  }

  function openRelationPopover(preFromId=''){
   relationModalOpen=true;closeCtxMenu();tooltip.hidden=true;
   const allEntities=(rawGraph.nodes||[]).filter(n=>n.source_kind==='entity');
   const scoped=cfg.preset==='core'
    ?allEntities.filter(isCharacterNode)
    :(cfg.preset==='items'?allEntities.filter(isItemNode):allEntities);
   const entities=scoped.length>=2?scoped:allEntities;
   const fromVal=(preFromId&&entities.some(e=>e.id===preFromId))?preFromId:(selectedId&&entities.some(e=>e.id===selectedId)?selectedId:(entities[0]?.id||''));
   const toVal=entities.find(e=>e.id!==fromVal)?.id||'';
   const presets=cfg.preset==='items'
    ?['克制','配套','合成','升级','仿制','线索关联','同源']
    :cfg.preset==='core'
     ?['宿敌','死敌','初期强敌','搭档','盟友','师徒','上下级','亲属','恋人','怀疑试探']
     :['宿敌','死敌','初期强敌','搭档','盟友','师徒','亲属','恋人','所属势力','持有法宝','因果牵连'];
   const defType=presets[0];
   relationDraft={from:fromVal,to:toVal,type:defType,note:''};
   const optHtml=sel=>entities.map(e=>`<option value="${esc(e.id)}" ${e.id===sel?'selected':''}>${esc(e.title)}（${esc(e.type)}）</option>`).join('');
   const relTitle=cfg.preset==='core'?'🔗 建立人物关系':(cfg.preset==='items'?'🔗 建立物品关联':'🔗 在关系图谱中连线建关系');
   relPop.hidden=false;
   relPop.innerHTML=`<div class="studio-obs-rel-card">
    <div class="studio-obs-rel-head"><strong>${relTitle}</strong><button type="button" class="icon-btn" data-rel-close aria-label="关闭">×</button></div>
    <div class="studio-obs-rel-grid">
     <label><span>起点</span><select id="obsRelFrom">${optHtml(fromVal)}</select></label>
     <label><span>终点</span><select id="obsRelTo">${optHtml(toVal)}</select></label>
    </div>
    <div class="studio-obs-rel-presets">${presets.map(p=>`<button type="button" class="studio-tpl-pill" data-rel-preset="${esc(p)}" aria-pressed="${p===defType}">${esc(p)}</button>`).join('')}</div>
    <div class="studio-obs-rel-grid">
     <label><span>关系名称</span><input id="obsRelType" maxlength="24" value="${esc(defType)}" placeholder="例如：${esc(presets.slice(0,3).join(' / '))}"></label>
     <label><span>补充备注（可选）</span><input id="obsRelNote" maxlength="140" placeholder="可选：补充渊源或因果说明"></label>
    </div>
    <div class="studio-obs-rel-foot">
     <button type="button" class="ghost-btn studio-chain-mini-btn" data-rel-close>取消</button>
     <button type="button" class="primary-btn studio-chain-mini-btn" data-rel-submit>✓ 立即连线并入账</button>
    </div>
   </div>`;
   const closeRel=()=>{relationModalOpen=false;relPop.hidden=true;relPop.innerHTML=''};
   relPop.querySelectorAll('[data-rel-close]').forEach(b=>b.onclick=closeRel);
   relPop.querySelectorAll('[data-rel-preset]').forEach(b=>b.onclick=()=>{
    const inp=relPop.querySelector('#obsRelType');if(inp)inp.value=b.dataset.relPreset;
    relPop.querySelectorAll('[data-rel-preset]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));
   });
   relPop.querySelector('[data-rel-submit]')?.addEventListener('click',async ev=>{
    const opPid=requestedProject,opBid=state?.branch_id||'main';
    const fId=relPop.querySelector('#obsRelFrom')?.value||'';
    const tId=relPop.querySelector('#obsRelTo')?.value||'';
    const rType=String(relPop.querySelector('#obsRelType')?.value||'').trim();
    const rNote=String(relPop.querySelector('#obsRelNote')?.value||'').trim();
    if(!fId||!tId||fId===tId)return toast('请选择两个不同的实体再连线');
    if(!rType)return toast('请填写关系名称');
    const btn=ev.currentTarget;btn.disabled=true;
    try{
     const res=await authorJSON('/api/studio/wiki/relation',{
      method:'POST',headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid},
      body:JSON.stringify({from_entity_id:fId,to_entity_id:tId,relation_type:rType,note:rNote,chapter_id:chapter()?.id||''})
     });
     if(destroyed||requestedProject!==opPid)return;
     if(res?.graph){rawGraph=res.graph;options.onGraphUpdated?.(res.graph);buildVisibleGraph({preservePos:true})}
     closeRel();
     toast(`已建立语义关系「${rType}」并实时同步至图谱 ✓`);
    }catch(err){if(!destroyed&&btn.isConnected)btn.disabled=false;toast(`建立关系失败：${err.message}`)}
   });
  }

  function stopAnimation(){
   if(animState?.timer)clearInterval(animState.timer);
   if(animState?.endTimer)clearTimeout(animState.endTimer);
   animState=null;
   animBanner.hidden=true;
   container.querySelector('[data-obs-animate]')?.setAttribute('aria-pressed','false');
   renderFrame();
  }
  function toggleAnimation(){
   if(animState?.active){stopAnimation();return}
   const orderList=simNodes.slice().sort((a,b)=>(a.timeline_order||0)-(b.timeline_order||0)).map(n=>n.id);
   if(!orderList.length)return;
   animState={active:true,cursor:1,orderList,timer:0,endTimer:0};
   container.querySelector('[data-obs-animate]')?.setAttribute('aria-pressed','true');
   const playback=animState;
   animBanner.innerHTML='<span></span><button type="button" class="ghost-btn" data-stop-anim>停止</button>';
   animBanner.querySelector('[data-stop-anim]').onclick=stopAnimation;
   const caption=animBanner.querySelector('span');
   const stepAnim=()=>{
    // 标题长短会推移停止按钮。按住时暂停这一帧，取消后只恢复同一次回放。
    if(animState!==playback||destroyed||authorDeferControlRefresh(animBanner,stepAnim,()=>true))return;
    const curN=simById.get(animState.orderList[animState.cursor-1]);
    animBanner.hidden=false;
    caption.innerHTML=`▶ 剧情生长回放（${animState.cursor}/${animState.orderList.length}）：<strong>${esc(curN?.title||'')}</strong>`;
    renderFrame();
    if(animState.cursor>=animState.orderList.length){
     if(animState.timer){clearInterval(animState.timer);animState.timer=0}
     animState.endTimer=setTimeout(()=>{if(animState?.active)stopAnimation()},1200);
    }else{
     animState.cursor++;
    }
   };
   stepAnim();
   if(orderList.length>1&&animState?.active){
    animState.timer=setInterval(stepAnim,Math.max(220,Math.min(520,Math.round(4200/Math.max(4,orderList.length)))));
   }
   startLoop();
  }

  function renderDrawer(){
   const st=rawGraph.stats||{};
   drawer.innerHTML=`<div class="studio-obs-drawer-head"><strong>⚙ 图谱设置</strong><button type="button" class="icon-btn" data-obs-close-drawer aria-label="收起设置">×</button></div>
   <div class="studio-obs-drawer-body">
    <details open class="studio-obs-sec">
     <summary>🔍 过滤器 · Filters</summary>
     <div class="studio-obs-sec-body">
      <input type="search" class="studio-obs-input" data-obs-search value="${esc(cfg.searchQuery)}" placeholder="搜索词 / #标签 / type:人物 / role:反派">
      <label class="studio-obs-toggle"><span>显示孤立节点（Orphans: ${st.orphan_count||0}）</span><input type="checkbox" data-obs-f="showOrphans" ${cfg.filters.showOrphans?'checked':''}></label>
      <label class="studio-obs-toggle"><span>仅已建笔记（隐藏待建虚点: ${st.unresolved_count||0}）</span><input type="checkbox" data-obs-f="existingOnly" ${cfg.filters.existingOnly?'checked':''}></label>
      <label class="studio-obs-toggle"><span>显示标签节点（Tags: ${st.tag_node_count||0}）</span><input type="checkbox" data-obs-f="showTags" ${cfg.filters.showTags?'checked':''}></label>
      <label class="studio-obs-toggle"><span>显示章节节点</span><input type="checkbox" data-obs-f="showChapters" ${cfg.filters.showChapters?'checked':''}></label>
      <label class="studio-obs-toggle"><span>显示伏笔线索</span><input type="checkbox" data-obs-f="showPlots" ${cfg.filters.showPlots?'checked':''}></label>
      <label class="studio-obs-toggle"><span>显示「提及/出场」弱连线</span><input type="checkbox" data-obs-f="showMentions" ${cfg.filters.showMentions?'checked':''}></label>
     </div>
    </details>
    <details open class="studio-obs-sec">
     <summary>🎨 分组配色 · Groups</summary>
     <div class="studio-obs-sec-body">
      <div class="studio-obs-groups">${cfg.groups.map((g,idx)=>`<div class="studio-obs-group-row">
       <input type="color" value="${esc(g.color)}" data-obs-gc="${idx}" aria-label="分组颜色">
       <input type="text" class="studio-obs-input is-sm" value="${esc(g.query)}" data-obs-gq="${idx}" placeholder="搜索规则如 role:hostile">
       <button type="button" class="icon-btn" data-obs-gdel="${idx}" aria-label="删除分组">×</button>
      </div>`).join('')}</div>
      <button type="button" class="ghost-btn studio-chain-mini-btn" data-obs-gadd style="width:100%">＋ 新建染色分组</button>
     </div>
    </details>
    <details open class="studio-obs-sec">
     <summary>👁 显示 · Display</summary>
     <div class="studio-obs-sec-body">
      <label class="studio-obs-toggle"><span>方向箭头（Arrows）</span><input type="checkbox" data-obs-d-chk="arrows" ${cfg.display.arrows?'checked':''}></label>
      <label class="studio-obs-toggle"><span>关系文字胶囊（Labels）</span><input type="checkbox" data-obs-d-chk="edgeLabels" ${cfg.display.edgeLabels?'checked':''}></label>
      <label class="studio-obs-slider"><span>文字渐隐阈值 <em>${cfg.display.textFade.toFixed(2)}</em></span><input type="range" min="0.25" max="1.55" step="0.05" value="${cfg.display.textFade}" data-obs-d-rng="textFade"></label>
      <label class="studio-obs-slider"><span>节点大小 <em>${cfg.display.nodeSize.toFixed(1)}x</em></span><input type="range" min="0.6" max="1.8" step="0.1" value="${cfg.display.nodeSize}" data-obs-d-rng="nodeSize"></label>
      <label class="studio-obs-slider"><span>连线粗细 <em>${cfg.display.linkThickness.toFixed(1)}x</em></span><input type="range" min="0.5" max="2.2" step="0.1" value="${cfg.display.linkThickness}" data-obs-d-rng="linkThickness"></label>
      <button type="button" class="primary-btn studio-chain-mini-btn" data-obs-d-anim style="width:100%">▶ 播放剧情生长延时动画</button>
     </div>
    </details>
    <details class="studio-obs-sec">
     <summary>🧲 物理作用力 · Forces</summary>
     <div class="studio-obs-sec-body">
      <label class="studio-obs-slider"><span>向心力 Center <em>${cfg.forces.centerForce.toFixed(2)}</em></span><input type="range" min="0.04" max="0.90" step="0.02" value="${cfg.forces.centerForce}" data-obs-force="centerForce"></label>
      <label class="studio-obs-slider"><span>排斥力 Repel <em>${Math.round(cfg.forces.repelForce)}</em></span><input type="range" min="140" max="1300" step="20" value="${cfg.forces.repelForce}" data-obs-force="repelForce"></label>
      <label class="studio-obs-slider"><span>连线拉力 Link <em>${cfg.forces.linkForce.toFixed(2)}</em></span><input type="range" min="0.05" max="0.90" step="0.02" value="${cfg.forces.linkForce}" data-obs-force="linkForce"></label>
      <label class="studio-obs-slider"><span>连线距离 Dist <em>${Math.round(cfg.forces.linkDistance)}</em></span><input type="range" min="65" max="240" step="5" value="${cfg.forces.linkDistance}" data-obs-force="linkDistance"></label>
      <button type="button" class="ghost-btn studio-chain-mini-btn" data-obs-reset-forces style="width:100%">↻ 恢复默认物理参数</button>
     </div>
    </details>
   </div>`;

   drawer.querySelector('[data-obs-close-drawer]').onclick=()=>setDrawerOpen(false);
   drawer.querySelector('[data-obs-search]')?.addEventListener('input',e=>{
    cfg.searchQuery=e.target.value;
    const hasQ=Boolean(cfg.searchQuery.trim());
    simNodes.forEach(n=>{n._searchMatch=!hasQ||matchQuery(n,cfg.searchQuery)});
    renderFrame();
   });
   drawer.querySelectorAll('[data-obs-f]').forEach(cb=>cb.onchange=()=>{
    cfg.filters[cb.dataset.obsF]=cb.checked;saveConfig(cfg);buildVisibleGraph({preservePos:true});
   });
   drawer.querySelectorAll('[data-obs-gc]').forEach(inp=>inp.oninput=()=>{
    const i=Number(inp.dataset.obsGc);if(cfg.groups[i]){cfg.groups[i].color=inp.value;saveConfig(cfg);renderFrame()}
   });
   drawer.querySelectorAll('[data-obs-gq]').forEach(inp=>inp.oninput=()=>{
    const i=Number(inp.dataset.obsGq);if(cfg.groups[i]){cfg.groups[i].query=inp.value;saveConfig(cfg);renderFrame()}
   });
   drawer.querySelectorAll('[data-obs-gdel]').forEach(btn=>btn.onclick=()=>{
    cfg.groups.splice(Number(btn.dataset.obsGdel),1);saveConfig(cfg);renderDrawer();renderFrame();
   });
   drawer.querySelector('[data-obs-gadd]').onclick=()=>{
    cfg.groups.push({id:`g-${Date.now()}`,query:'',label:'新分组',color:'#ec4899'});
    saveConfig(cfg);renderDrawer();
   };
   drawer.querySelectorAll('[data-obs-d-chk]').forEach(cb=>cb.onchange=()=>{
    cfg.display[cb.dataset.obsDChk]=cb.checked;saveConfig(cfg);renderFrame();
   });
   drawer.querySelectorAll('[data-obs-d-rng]').forEach(rng=>rng.oninput=()=>{
    const k=rng.dataset.obsDRng;cfg.display[k]=Number(rng.value);
    const em=rng.closest('label')?.querySelector('em');if(em)em.textContent=k==='textFade'?cfg.display[k].toFixed(2):`${cfg.display[k].toFixed(1)}x`;
    saveConfig(cfg);renderFrame();
   });
   drawer.querySelector('[data-obs-d-anim]').onclick=toggleAnimation;
   drawer.querySelectorAll('[data-obs-force]').forEach(rng=>rng.oninput=()=>{
    const k=rng.dataset.obsForce;cfg.forces[k]=Number(rng.value);
    const em=rng.closest('label')?.querySelector('em');if(em)em.textContent=(k==='repelForce'||k==='linkDistance')?String(Math.round(cfg.forces[k])):cfg.forces[k].toFixed(2);
    saveConfig(cfg);reheat(0.65);
   });
   drawer.querySelector('[data-obs-reset-forces]').onclick=()=>{
    cfg.forces=DEFAULT_CONFIG().forces;saveConfig(cfg);renderDrawer();reheat(0.85);
   };
  }

  // 顶部与左下控制事件绑定
  container.querySelectorAll('[data-obs-preset]').forEach(btn=>btn.onclick=()=>{
   cfg.preset=btn.dataset.obsPreset;
   buildVisibleGraph({preservePos:true});
   fitView(true);
  });
  container.querySelector('[data-obs-local-depth]')?.addEventListener('input',e=>{
   cfg.localDepth=Number(e.target.value);
   const span=container.querySelector('[data-obs-depth-val]');if(span)span.textContent=`${cfg.localDepth}跳`;
   saveConfig(cfg);buildVisibleGraph({preservePos:true});
  });
  container.querySelector('[data-obs-local-dir]')?.addEventListener('change',e=>{
   cfg.localDirection=e.target.value;saveConfig(cfg);buildVisibleGraph({preservePos:true});
  });
  container.querySelector('[data-obs-new-rel]')?.addEventListener('click',()=>openRelationPopover());
  container.querySelector('[data-obs-open-full]')?.addEventListener('click',()=>options.onOpenFullModal?.());
  container.querySelector('[data-obs-animate]')?.addEventListener('click',toggleAnimation);
  container.querySelector('[data-obs-toggle-settings]')?.addEventListener('click',()=>{
   setDrawerOpen(!cfg.settingsOpen);
   if(cfg.settingsOpen)renderDrawer();
  });
  container.querySelector('[data-obs-fullscreen]')?.addEventListener('click',e=>{
   fullscreen=!fullscreen;
   shell.classList.toggle('is-fullscreen',fullscreen);
   e.currentTarget.setAttribute('aria-pressed',String(fullscreen));
   setTimeout(()=>{resizeCanvas();fitView(true)},40);
  });
  container.querySelector('[data-obs-zoom="in"]').onclick=()=>{zoom=Math.min(2.6,zoom*1.2);if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;renderFrame()};
  container.querySelector('[data-obs-zoom="out"]').onclick=()=>{zoom=Math.max(0.32,zoom/1.2);if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;renderFrame()};
  container.querySelector('[data-obs-fit]').onclick=()=>fitView(true);
  container.querySelector('[data-obs-reheat]').onclick=()=>{
   simNodes.forEach(n=>{if(!n._pinnedPos){n.fx=null;n.fy=null}});
   reheat(0.95);
   setTimeout(()=>fitView(true),420);
  };

  // 画布鼠标/触摸/滚轮/右键/键盘全交互
  canvas.addEventListener('pointerdown',e=>{
   if(e.button===2)return;
   closeCtxMenu();
   const rect=canvas.getBoundingClientRect();
   const sx=e.clientX-rect.left,sy=e.clientY-rect.top;
   const hit=hitTest(sx,sy);
   canvas.setPointerCapture?.(e.pointerId);
   if(hit){
    dragState={kind:'node',node:hit,startX:e.clientX,startY:e.clientY,moved:false,wasPinned:hit._pinnedPos};
    hit.fx=hit.x;hit.fy=hit.y;
    reheat(0.5);
   }else{
    dragState={kind:'pan',startX:e.clientX,startY:e.clientY,startPanX:panX,startPanY:panY,moved:false};
   }
  });
  canvas.addEventListener('pointermove',e=>{
   const rect=canvas.getBoundingClientRect();
   const sx=e.clientX-rect.left,sy=e.clientY-rect.top;
   pointerPos={x:sx,y:sy};
   if(dragState){
    const dist=Math.hypot(e.clientX-dragState.startX,e.clientY-dragState.startY);
    if(dist>4)dragState.moved=true;
    if(dragState.kind==='node'){
     const w=screenToWorld(sx,sy);
     dragState.node.fx=w.x;dragState.node.fy=w.y;
     dragState.node.x=w.x;dragState.node.y=w.y;
     tooltip.hidden=true;
     reheat(0.45);
    }else if(dragState.kind==='pan'){
     panX=dragState.startPanX+(e.clientX-dragState.startX);
     panY=dragState.startPanY+(e.clientY-dragState.startY);
     renderFrame();
    }
    return;
   }
   const hit=hitTest(sx,sy);
   const nextHover=hit?hit.id:'';
   canvas.style.cursor=hit?'grab':'default';
   if(nextHover!==hoverId){
    hoverId=nextHover;
    renderFrame();
   }
   updateTooltip(hit,sx,sy);
  });
  const onPointerUp=e=>{
   if(!dragState)return;
   const snap=dragState;dragState=null;
   try{canvas.releasePointerCapture?.(e.pointerId)}catch{}
   if(snap.kind==='node'){
    if(snap.moved){
     if(snap.wasPinned){
      pins[snap.node.id]={x:Math.round(snap.node.x),y:Math.round(snap.node.y)};savePins(pins);
     }else{
      snap.node.fx=null;snap.node.fy=null;
     }
     reheat(0.35);
    }else{
     if(!snap.wasPinned){snap.node.fx=null;snap.node.fy=null}
     selectedId=selectedId===snap.node.id?'':snap.node.id;
     options.onSelectNode?.(selectedId?snap.node:null);
     renderInspector();
     renderFrame();
    }
   }else if(snap.kind==='pan'&&!snap.moved){
    if(selectedId){selectedId='';options.onSelectNode?.(null);renderInspector();renderFrame()}
   }
  };
  canvas.addEventListener('pointerup',onPointerUp);
  canvas.addEventListener('pointercancel',onPointerUp);
  canvas.addEventListener('pointerleave',()=>{if(!dragState){hoverId='';tooltip.hidden=true;renderFrame()}});
  canvas.addEventListener('dblclick',e=>{
   const rect=canvas.getBoundingClientRect();
   const hit=hitTest(e.clientX-rect.left,e.clientY-rect.top);
   if(!hit)return;
   if(hit.source_kind==='tag'){
    const tagQ='#'+String(hit.title||'').replace(/^#/,'');
    cfg.searchQuery=tagQ;
    simNodes.forEach(sn=>{sn._searchMatch=matchQuery(sn,tagQ)});
    if(cfg.settingsOpen)renderDrawer();
    renderFrame();
    toast(`已按标签 ${tagQ} 筛选高亮相关节点`);
    return;
   }
   options.onOpenNote?.(hit);
  });
  canvas.addEventListener('contextmenu',e=>{
   e.preventDefault();
   const rect=canvas.getBoundingClientRect();
   const sx=e.clientX-rect.left,sy=e.clientY-rect.top;
   const hit=hitTest(sx,sy);
   if(hit){selectedId=hit.id;renderInspector();renderFrame();openCtxMenu(hit,sx,sy)}
   else closeCtxMenu();
  });
  canvas.addEventListener('wheel',e=>{
   e.preventDefault();
   const rect=canvas.getBoundingClientRect();
   const sx=e.clientX-rect.left,sy=e.clientY-rect.top;
   const before=screenToWorld(sx,sy);
   const factor=e.deltaY<0?1.12:0.89;
   zoom=Math.max(0.32,Math.min(2.6,zoom*factor));
   panX=sx-width/2-before.x*zoom;
   panY=sy-height/2-before.y*zoom;
   if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;
   renderFrame();
  },{passive:false});
  canvas.addEventListener('keydown',e=>{
   if(e.key==='+'||e.key==='='){zoom=Math.min(2.6,zoom*1.15);if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;renderFrame()}
   else if(e.key==='-'){zoom=Math.max(0.32,zoom/1.15);if(zoomValEl)zoomValEl.textContent=`${Math.round(zoom*100)}%`;renderFrame()}
   else if(e.key==='0'){fitView(true)}
  });

  const onDocPointerDown=e=>{
   if(ctxMenu&&!ctxMenuEl.contains(e.target))closeCtxMenu();
  };
  document.addEventListener('pointerdown',onDocPointerDown);
  const ro=typeof ResizeObserver!=='undefined'?new ResizeObserver(()=>resizeCanvas()):null;
  ro?.observe(stage);
  const themeMo=new MutationObserver(()=>renderFrame());
  themeMo.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});

  const handleEscape=()=>{
   if(ctxMenu){closeCtxMenu();return true}
   if(relationModalOpen){relationModalOpen=false;relPop.hidden=true;relPop.innerHTML='';return true}
   if(cfg.settingsOpen){setDrawerOpen(false);return true}
   if(fullscreen){fullscreen=false;shell.classList.remove('is-fullscreen');container.querySelector('[data-obs-fullscreen]')?.setAttribute('aria-pressed','false');setTimeout(()=>{resizeCanvas();fitView(true)},40);return true}
   if(selectedId){selectedId='';options.onSelectNode?.(null);renderInspector();renderFrame();return true}
   return false;
  };
  shell.addEventListener('keydown',e=>{
   if(e.key==='Escape'&&handleEscape()){e.preventDefault();e.stopPropagation()}
  });

  resizeCanvas();
  renderDrawer();
  buildVisibleGraph({preservePos:false});

  return {
   handleEscape,
   updateGraph(nextG,nextSel=''){
    rawGraph=nextG||{nodes:[],edges:[],stats:{}};
    if(nextSel)selectedId=nextSel;
    buildVisibleGraph({preservePos:true});
    if(cfg.settingsOpen)renderDrawer();
   },
   destroy(){
    destroyed=true;
    stopAnimation();
    if(rafId)cancelAnimationFrame(rafId);
    document.removeEventListener('pointerdown',onDocPointerDown);
    ro?.disconnect();
    themeMo.disconnect();
   }
  };
 }
 return {mount};
})();

globalThis.MoyuStudioObsidianGraph=MoyuStudioObsidianGraph;
