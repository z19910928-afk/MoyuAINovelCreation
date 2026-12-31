'use strict';

// 人物关系画布。

let authorStoryGraphInst=null;

let authorStoryGraphSeq=0;

function authorDestroyStoryGraph(){
 ++authorStoryGraphSeq;
 if(authorStoryGraphInst){try{authorStoryGraphInst.destroy()}catch{}authorStoryGraphInst=null}
}

/* ========== Studio 可拖拽缩放交互式人物关系画布 ========== */
const MoyuStudioGraph=(()=>{
 function computeCircleLayout(nodes,width=820,height=440){
  const list=Array.isArray(nodes)?nodes:[];
  const map=new Map();
  if(!list.length)return map;
  if(list.length===1){map.set(list[0].id,{x:Math.round(width/2),y:Math.round(height/2)});return map}
  const cx=width/2,cy=height/2;
  const rx=Math.max(150,Math.min(width*0.36,120+list.length*24));
  const ry=Math.max(115,Math.min(height*0.35,90+list.length*16));
  list.forEach((node,i)=>{
   const angle=(-Math.PI/2)+(2*Math.PI*i)/list.length;
   map.set(node.id,{x:Math.round(cx+rx*Math.cos(angle)),y:Math.round(cy+ry*Math.sin(angle))});
  });
  return map;
 }
 function computeEdgePath(from,to,curveOffset=0){
  const dx=to.x-from.x,dy=to.y-from.y,dist=Math.hypot(dx,dy)||1;
  const ux=dx/dist,uy=dy/dist;
  const edgeT=(hw,hh)=>Math.min(hw/Math.max(1e-6,Math.abs(ux)),hh/Math.max(1e-6,Math.abs(uy)));
  const tStart=Math.min(edgeT(71,27),dist*0.42);
  const tEnd=Math.min(edgeT(76,31),dist*0.44);
  const startX=from.x+ux*tStart,startY=from.y+uy*tStart;
  const endX=to.x-ux*tEnd,endY=to.y-uy*tEnd;
  const mx=(startX+endX)/2-uy*curveOffset,my=(startY+endY)/2+ux*curveOffset;
  return {d:`M ${startX.toFixed(1)} ${startY.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}`,labelX:mx,labelY:my-7};
 }
 return {computeCircleLayout,computeEdgePath};
})();

globalThis.MoyuStudioGraph=MoyuStudioGraph;

async function authorEnhanceStoryGraph(){
 let wrap=document.querySelector('.story-graph-wrap');
 if(!wrap){
  const graphPanel=[...document.querySelectorAll('.story-panel-wide')].find(sec=>sec.querySelector('h3')?.textContent?.trim()==='关系图谱');
  if(graphPanel){
   const emptyBox=graphPanel.querySelector('.empty');
   wrap=document.createElement('div');
   wrap.className='story-graph-wrap';
   if(emptyBox)emptyBox.replaceWith(wrap);else graphPanel.append(wrap);
  }
 }
 if(!wrap)return;
 const relationships=Array.isArray(storyMap?.relationships)?storyMap.relationships:[];
 if(typeof MoyuStudioObsidianGraph!=='undefined'&&backendOnline&&location.protocol!=='file:'){
  authorDestroyStoryGraph();
  if(wrap._obsidianGraphDestroy){try{wrap._obsidianGraphDestroy()}catch{}wrap._obsidianGraphDestroy=null}
  const mySeq=authorStoryGraphSeq,myPid=requestedProject,myBid=state?.branch_id||'main';
  wrap.classList.add('studio-graph-interactive','studio-obs-embed-wrap');
  wrap.innerHTML='<div class="studio-obs-loading">正在加载全书物理关系图谱…</div>';
  try{
   const cid=chapter()?.id||'';
   const qs=cid?`?chapter_id=${encodeURIComponent(cid)}`:'';
   const graphData=await authorJSON('/api/studio/wiki/graph'+qs,{headers:{'X-Moyu-Project':myPid,'X-Moyu-Branch':myBid}});
   if(mySeq!==authorStoryGraphSeq||!wrap.isConnected||requestedProject!==myPid||(state?.branch_id||'main')!==myBid)return;
   authorAcceptChainGraph(graphData);
   const inst=MoyuStudioObsidianGraph.mount(wrap,{
    graph:graphData,
    initialPreset:'core',
    compact:true,
    onOpenNote:node=>{
     if(typeof authorOpenChainMemoryModal==='function')authorOpenChainMemoryModal({initialNodeId:node.id,initialMode:'note'});
    },
    onOpenChapter:cidJump=>{
     if(cidJump){openWorkspaceChapter(cidJump);render()}
    },
    onGraphUpdated:nextG=>{
     authorAcceptChainGraph(nextG);
     void authorRefreshTopChainBadge(true);
     if(typeof actions?.refreshStory==='function')void actions.refreshStory(true);
    },
    onOpenFullModal:()=>authorOpenChainMemoryModal({initialMode:'graph'})
   });
   authorStoryGraphInst=inst;
   wrap._obsidianGraphDestroy=()=>{if(authorStoryGraphInst===inst)authorStoryGraphInst=null;inst?.destroy?.()};
   return;
  }catch{}
 }
 if(!relationships.length)return;
 const nodes=[];const seen=new Set();const degree=new Map();
 relationships.forEach(rel=>{
  const fId=String(rel.from_entity_id||rel.from_name||''),tId=String(rel.to_entity_id||rel.to_name||'');
  if(fId)degree.set(fId,(degree.get(fId)||0)+1);
  if(tId)degree.set(tId,(degree.get(tId)||0)+1);
  [[rel.from_entity_id,rel.from_name,rel.from_kind],[rel.to_entity_id,rel.to_name,rel.to_kind]].forEach(([id,name,kind])=>{
   const key=String(id||name||'');if(!key||seen.has(key))return;seen.add(key);
   nodes.push({id:key,name:name||'未命名设定',kind:kind||'设定',recordId:state.records?.some(r=>r.id===key)?key:null});
  });
 });
 if(!nodes.length)return;
 const W=840,H=460;
 const layoutKey=`moyu.studio.graphLayout:${requestedProject||'default'}:${state.branch_id||'main'}`;
 const positions=MoyuStudioGraph.computeCircleLayout(nodes,W,H);
 try{
  const saved=JSON.parse(localStorage.getItem(layoutKey)||'null');
  if(saved&&typeof saved==='object'){
   nodes.forEach(n=>{
    const p=saved[n.id];
    if(p&&Number.isFinite(p.x)&&Number.isFinite(p.y))positions.set(n.id,{x:p.x,y:p.y});
   });
  }
 }catch{}
 function persistLayout(){
  const obj={};positions.forEach((v,k)=>{obj[k]={x:Math.round(v.x),y:Math.round(v.y)}});
  try{localStorage.setItem(layoutKey,JSON.stringify(obj))}catch{}
 }
 let zoom=1,panX=0,panY=0,selectedNodeId=null;
 const kindTone=kind=>{
  if(/人物|角色/.test(kind))return 'character';
  if(/势力|组织|宗门/.test(kind))return 'faction';
  if(/地点|场景/.test(kind))return 'place';
  return 'item';
 };
 wrap.classList.add('studio-graph-interactive');
 wrap.innerHTML=`<div class="studio-graph-toolbar" role="toolbar" aria-label="关系画布控制">
  <div class="studio-graph-tools-left">
   <button type="button" class="ghost-btn" data-graph-zoom="in" title="放大">＋</button>
   <span class="studio-graph-zoom-label" data-graph-zoom-label>100%</span>
   <button type="button" class="ghost-btn" data-graph-zoom="out" title="缩小">－</button>
   <button type="button" class="ghost-btn" data-graph-fit title="居中适配">适配画布</button>
   <button type="button" class="ghost-btn" data-graph-reset title="重新环形排布">自动排布</button>
  </div>
  <span class="studio-graph-hint">拖拽卡片自由排布 · 拖拽空白平移 · 双击卡片编辑设定</span>
 </div>
 <div class="studio-graph-stage"><svg class="story-graph studio-graph-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="可拖拽人物关系图谱">
  <defs><marker id="story-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z"></path></marker></defs>
  <g class="studio-graph-viewport" data-graph-viewport><g data-graph-edges></g><g data-graph-nodes></g></g>
 </svg></div>
 <div class="studio-graph-inspector" data-graph-inspector hidden></div>
 <p class="story-graph-note">画布位置自动保存在本机；连线文字为已保存的关系类型，支持拖拽节点、缩放画布与点击高亮关联。</p>`;

 const svg=wrap.querySelector('svg.story-graph');
 const viewport=wrap.querySelector('[data-graph-viewport]');
 const edgesGroup=wrap.querySelector('[data-graph-edges]');
 const nodesGroup=wrap.querySelector('[data-graph-nodes]');
 const zoomLabel=wrap.querySelector('[data-graph-zoom-label]');
 const inspector=wrap.querySelector('[data-graph-inspector]');

 function applyTransform(){
  viewport.setAttribute('transform',`translate(${panX.toFixed(1)},${panY.toFixed(1)}) scale(${zoom.toFixed(3)})`);
  zoomLabel.textContent=`${Math.round(zoom*100)}%`;
 }
 function incidentIds(nodeId){
  const set=new Set([nodeId]);
  relationships.forEach(rel=>{
   const f=String(rel.from_entity_id||rel.from_name||''),t=String(rel.to_entity_id||rel.to_name||'');
   if(f===nodeId)set.add(t);
   if(t===nodeId)set.add(f);
  });
  return set;
 }
 function renderInspector(){
  if(!selectedNodeId){inspector.hidden=true;inspector.innerHTML='';return}
  const node=nodes.find(n=>n.id===selectedNodeId);if(!node){inspector.hidden=true;return}
  const rels=relationships.filter(r=>String(r.from_entity_id||r.from_name||'')===node.id||String(r.to_entity_id||r.to_name||'')===node.id);
  const relSummary=rels.slice(0,4).map(r=>`${esc(r.from_name)} —${esc(r.relation_type||'相关')}→ ${esc(r.to_name)}`).join(' · ');
  inspector.hidden=false;
  inspector.innerHTML=`<div class="studio-graph-inspector-info"><strong>${esc(node.name)}</strong><span class="record-tag">${esc(node.kind)}</span><small>${relSummary||'暂无连线'}</small></div>
  <div class="studio-graph-inspector-actions">${node.recordId?`<button type="button" class="ghost-btn" data-graph-edit-record="${safeId(node.recordId)}">编辑设定卡</button><button type="button" class="ghost-btn" data-graph-knowledge="${safeId(node.recordId)}">关联与原文</button>`:''}<button type="button" class="ghost-btn" data-graph-clear>取消选中</button></div>`;
  inspector.querySelector('[data-graph-edit-record]')?.addEventListener('click',()=>editRecord(node.recordId));
  inspector.querySelector('[data-graph-knowledge]')?.addEventListener('click',()=>{if(typeof showRecordKnowledge==='function')showRecordKnowledge(node.recordId)});
  inspector.querySelector('[data-graph-clear]')?.addEventListener('click',()=>{selectedNodeId=null;draw();renderInspector()});
 }
 function draw(){
  const pairCount=new Map();
  const focusSet=selectedNodeId?incidentIds(selectedNodeId):null;
  edgesGroup.innerHTML=relationships.map(rel=>{
   const fId=String(rel.from_entity_id||rel.from_name||''),tId=String(rel.to_entity_id||rel.to_name||'');
   const from=positions.get(fId),to=positions.get(tId);if(!from||!to)return '';
   const pairKey=[fId,tId].sort().join('::');
   const seq=(pairCount.get(pairKey)||0);pairCount.set(pairKey,seq+1);
   const offset=seq===0?0:(seq%2===1?34:-34)*Math.ceil(seq/2);
   const geom=MoyuStudioGraph.computeEdgePath(from,to,offset);
   const active=!focusSet||(fId===selectedNodeId||tId===selectedNodeId);
   const label=String(rel.relation_type||'相关').slice(0,16);
   return `<g class="story-edge studio-graph-edge${active?'':' is-dimmed'}"><path d="${geom.d}" marker-end="url(#story-arrow)"></path><text x="${geom.labelX.toFixed(1)}" y="${geom.labelY.toFixed(1)}" text-anchor="middle">${esc(label)}</text></g>`;
  }).join('');
  nodesGroup.innerHTML=nodes.map(node=>{
   const p=positions.get(node.id);
   const active=!focusSet||focusSet.has(node.id);
   const isSel=selectedNodeId===node.id;
   const tone=kindTone(node.kind);
   return `<g class="story-node studio-graph-node studio-graph-node--${tone}${isSel?' is-selected':''}${active?'':' is-dimmed'}" data-graph-node="${esc(node.id)}" transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)})" tabindex="0">
    <title>${esc(node.name)} · ${esc(node.kind)}（${degree.get(node.id)||0} 条关系，可拖拽，双击编辑）</title>
    <rect x="-70" y="-26" width="140" height="52" rx="11"></rect>
    <rect class="studio-node-accent" x="-70" y="-26" width="5" height="52" rx="3"></rect>
    <text class="studio-node-name" x="2" y="-3" text-anchor="middle">${esc(String(node.name).slice(0,12))}</text>
    <text class="story-node-kind studio-node-kind" x="2" y="15" text-anchor="middle">${esc(String(node.kind).slice(0,8))} · ${degree.get(node.id)||0}连线</text>
   </g>`;
  }).join('');
  applyTransform();
 }

 function toSvgCoords(clientX,clientY){
  const rect=svg.getBoundingClientRect();
  const sx=(clientX-rect.left)*(W/Math.max(1,rect.width));
  const sy=(clientY-rect.top)*(H/Math.max(1,rect.height));
  return {sx,sy,wx:(sx-panX)/zoom,wy:(sy-panY)/zoom};
 }

 let dragState=null;
 svg.addEventListener('pointerdown',event=>{
  const nodeEl=event.target.closest?.('[data-graph-node]');
  const pt=toSvgCoords(event.clientX,event.clientY);
  if(nodeEl){
   const id=nodeEl.dataset.graphNode;
   const pos=positions.get(id);
   if(!pos)return;
   dragState={kind:'node',id,offsetX:pos.x-pt.wx,offsetY:pos.y-pt.wy,startX:event.clientX,startY:event.clientY,moved:false};
   svg.setPointerCapture?.(event.pointerId);
   event.preventDefault();
  }else{
   dragState={kind:'pan',startPanX:panX,startPanY:panY,startSx:pt.sx,startSy:pt.sy,moved:false};
   svg.setPointerCapture?.(event.pointerId);
  }
 });
 svg.addEventListener('pointermove',event=>{
  if(!dragState)return;
  const pt=toSvgCoords(event.clientX,event.clientY);
  if(dragState.kind==='node'){
   if(Math.hypot(event.clientX-dragState.startX,event.clientY-dragState.startY)>3)dragState.moved=true;
   positions.set(dragState.id,{x:pt.wx+dragState.offsetX,y:pt.wy+dragState.offsetY});
   draw();
  }else if(dragState.kind==='pan'){
   const dx=pt.sx-dragState.startSx,dy=pt.sy-dragState.startSy;
   if(Math.hypot(dx,dy)>3)dragState.moved=true;
   panX=dragState.startPanX+dx;panY=dragState.startPanY+dy;
   applyTransform();
  }
 });
 const finishDrag=event=>{
  if(!dragState)return;
  const stateSnap=dragState;dragState=null;
  try{svg.releasePointerCapture?.(event.pointerId)}catch{}
  if(stateSnap.kind==='node'){
   if(stateSnap.moved){persistLayout()}
   else{selectedNodeId=selectedNodeId===stateSnap.id?null:stateSnap.id;draw();renderInspector()}
  }else if(stateSnap.kind==='pan'&&!stateSnap.moved&&selectedNodeId){
   selectedNodeId=null;draw();renderInspector();
  }
 };
 svg.addEventListener('pointerup',finishDrag);
 svg.addEventListener('pointercancel',finishDrag);
 svg.addEventListener('dblclick',event=>{
  const nodeEl=event.target.closest?.('[data-graph-node]');
  if(!nodeEl)return;
  const node=nodes.find(n=>n.id===nodeEl.dataset.graphNode);
  if(node?.recordId)editRecord(node.recordId);
 });
 svg.addEventListener('wheel',event=>{
  if(!event.ctrlKey&&!event.metaKey)return;
  event.preventDefault();
  zoom=Math.max(0.55,Math.min(1.85,zoom*(event.deltaY<0?1.12:0.89)));
  applyTransform();
 },{passive:false});

 wrap.querySelector('[data-graph-zoom="in"]').onclick=()=>{zoom=Math.min(1.85,zoom+0.15);applyTransform()};
 wrap.querySelector('[data-graph-zoom="out"]').onclick=()=>{zoom=Math.max(0.55,zoom-0.15);applyTransform()};
 wrap.querySelector('[data-graph-fit]').onclick=()=>{zoom=1;panX=0;panY=0;applyTransform()};
 wrap.querySelector('[data-graph-reset]').onclick=()=>{
  const fresh=MoyuStudioGraph.computeCircleLayout(nodes,W,H);
  fresh.forEach((v,k)=>positions.set(k,v));
  zoom=1;panX=0;panY=0;persistLayout();draw();toast('已重置为环形布局');
 };
 draw();
}
