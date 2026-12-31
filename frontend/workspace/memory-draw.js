'use strict';

// 记忆关系图的绘制。

function authorDrawMemoryFrame({
  viewport:{zoom,panX,panY,width,height,ctx},
  view:{cfg,reducedMotion,selectedId,hoverId,pulsePhase,destroyed,animState},
  model:{simNodes,simEdges},
  helpers:{hashSeed,resolveNodeColor,getThemePalette,nodeRadius,isNeighbor}
}){
   if(destroyed||!ctx)return;
   const pal=getThemePalette();
   ctx.clearRect(0,0,width,height);
   ctx.fillStyle=pal.bg;
   ctx.fillRect(0,0,width,height);

   // 精致点阵星图背景（随缩放平移）
   const gridStep=Math.max(18,36*zoom);
   const ox=((width/2+panX)%gridStep+gridStep)%gridStep;
   const oy=((height/2+panY)%gridStep+gridStep)%gridStep;
   ctx.fillStyle=pal.grid;
   for(let gx=ox;gx<width;gx+=gridStep){
    for(let gy=oy;gy<height;gy+=gridStep){
     ctx.beginPath();ctx.arc(gx,gy,1.15,0,Math.PI*2);ctx.fill();
    }
   }

   const focusId=hoverId||selectedId;
   const animVisibleIds=animState?.active?new Set(animState.orderList.slice(0,animState.cursor)):null;
   const hasSearch=Boolean(cfg.searchQuery.trim());

   ctx.save();
   ctx.translate(width/2+panX,height/2+panY);
   ctx.scale(zoom,zoom);

   // 1. 绘制语义贝塞尔弧线 + 方向箭头 + 胶囊标签
   const labelQueue=[];
   for(let i=0;i<simEdges.length;i++){
    const e=simEdges[i];
    const a=e._src,b=e._dst;
    if(animVisibleIds&&(!animVisibleIds.has(a.id)||!animVisibleIds.has(b.id)))continue;
    const isHit=focusId&&(e.from===focusId||e.to===focusId);
    const dimmed=Boolean(focusId&&!isHit)||(hasSearch&&!a._searchMatch&&!b._searchMatch);
    const dx=b.x-a.x,dy=b.y-a.y;
    const dist=Math.hypot(dx,dy)||1;
    const ux=dx/dist,uy=dy/dist;
    const ra=nodeRadius(a)+2,rb=nodeRadius(b)+4;
    if(dist<=ra+rb)continue;
    const sx=a.x+ux*ra,sy=a.y+uy*ra;
    const ex=b.x-ux*rb,ey=b.y-uy*rb;
    const mx=(sx+ex)/2-uy*e._curve,my=(sy+ey)/2+ux*e._curve;

    const strokeCol=pal.edges[e.polarity]||pal.edges.neutral;
    const baseW=(e.kind==='relation'?2.1:(e.kind==='inferred_relation'||e.kind==='wikilink'?1.7:(e.kind==='foreshadow'?1.5:1.0)))*cfg.display.linkThickness;
    ctx.save();
    ctx.globalAlpha=dimmed?0.10:(isHit?0.96:(e.kind==='mention'?0.52:0.82));
    ctx.strokeStyle=strokeCol;
    ctx.lineWidth=(isHit?baseW*1.45:baseW)/Math.max(0.65,Math.sqrt(zoom));
    if(e.inferred)ctx.setLineDash([6/zoom,4/zoom]);
    else if(e.kind==='foreshadow'||e.polarity==='unresolved')ctx.setLineDash([3.5/zoom,3.5/zoom]);
    ctx.beginPath();
    ctx.moveTo(sx,sy);
    ctx.quadraticCurveTo(mx,my,ex,ey);
    ctx.stroke();
    ctx.setLineDash([]);

    // 方向箭头
    if(cfg.display.arrows&&(!dimmed||isHit)){
     const tAng=Math.atan2(ey-my,ex-mx);
     const aLen=(isHit?9:7)/Math.max(0.7,Math.sqrt(zoom));
     ctx.fillStyle=strokeCol;
     ctx.beginPath();
     ctx.moveTo(ex,ey);
     ctx.lineTo(ex-aLen*Math.cos(tAng-0.42),ey-aLen*Math.sin(tAng-0.42));
     ctx.lineTo(ex-aLen*Math.cos(tAng+0.42),ey-aLen*Math.sin(tAng+0.42));
     ctx.closePath();
     ctx.fill();
    }
    ctx.restore();

    // 关系标签队列（仅强语义边或悬停/选中关联边显示，绝不叠成字海）
    const isStrongEdge=e.kind==='relation'||e.kind==='inferred_relation'||e.kind==='foreshadow';
    if(cfg.display.edgeLabels&&e.label&&!dimmed&&(isHit||(isStrongEdge&&zoom>=0.62))){
     const lx=0.25*sx+0.5*mx+0.25*ex;
     const ly=0.25*sy+0.5*my+0.25*ey;
     labelQueue.push({x:lx,y:ly,text:e.inferred?`${e.label}·拟`:e.label,color:strokeCol,isHit});
    }
   }

   // 2. 绘制边关系胶囊标签（带节点标题防压盖避让）
   if(labelQueue.length){
    const fontSize=Math.max(9.5,10.5/Math.max(0.75,Math.sqrt(zoom)));
    ctx.font=`600 ${fontSize}px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textAlign='center';ctx.textBaseline='middle';
    const occupiedBoxes=simNodes.map(n=>{
     const nr=nodeRadius(n);
     return {x1:n.x-54,y1:n.y-nr-4,x2:n.x+54,y2:n.y+nr+30};
    });
    const overlapsBox=(x1,y1,x2,y2)=>occupiedBoxes.some(b=>x1<b.x2&&x2>b.x1&&y1<b.y2&&y2>b.y1);
    for(const lb of labelQueue){
     const tw=ctx.measureText(lb.text).width;
     const pw=tw+10/Math.max(0.75,Math.sqrt(zoom)),ph=fontSize+6/Math.max(0.75,Math.sqrt(zoom));
     let px=lb.x,py=lb.y;
     let placed=false;
     for(const dyOff of [0,-16,16,-28,28]){
      const candY=py+dyOff;
      if(!overlapsBox(px-pw/2,candY-ph/2,px+pw/2,candY+ph/2)){py=candY;placed=true;break}
     }
     if(!placed&&!lb.isHit)continue;
     occupiedBoxes.push({x1:px-pw/2-2,y1:py-ph/2-2,x2:px+pw/2+2,y2:py+ph/2+2});
     ctx.save();
     ctx.globalAlpha=lb.isHit?0.98:0.88;
     ctx.fillStyle=pal.pillBg;
     ctx.strokeStyle=lb.isHit?lb.color:pal.pillBorder;
     ctx.lineWidth=1/Math.max(0.75,Math.sqrt(zoom));
     const rx=px-pw/2,ry=py-ph/2,rr=ph/2;
     ctx.beginPath();
     ctx.roundRect?ctx.roundRect(rx,ry,pw,ph,rr):ctx.rect(rx,ry,pw,ph);
     ctx.fill();ctx.stroke();
     ctx.fillStyle=lb.isHit?lb.color:pal.pillText;
     ctx.fillText(lb.text,px,py+0.4);
     ctx.restore();
    }
   }

   // 3. 绘制星图节点（按层次：背景节点 → 邻居 → 选中/悬停焦点）
   const drawOrder=simNodes.slice().sort((a,b)=>{
    const sa=(a.id===hoverId?3:(a.id===selectedId?2:(isNeighbor(focusId,a.id)?1:0)));
    const sb=(b.id===hoverId?3:(b.id===selectedId?2:(isNeighbor(focusId,b.id)?1:0)));
    return sa-sb;
   });
   const latestBirthId=animState?.active&&animState.cursor>0?animState.orderList[animState.cursor-1]:'';

   for(const n of drawOrder){
    if(animVisibleIds&&!animVisibleIds.has(n.id))continue;
    const r=nodeRadius(n);
    const col=resolveNodeColor(n,cfg.groups,pal);
    const isHov=n.id===hoverId,isSel=n.id===selectedId;
    const isRel=!focusId||isNeighbor(focusId,n.id);
    const dimmed=(focusId&&!isRel)||(hasSearch&&!n._searchMatch);

    ctx.save();
    ctx.globalAlpha=dimmed?0.16:1;

    // 本章 AI 2-Hop 记忆在线星环 / 演进回放诞生光环
    if((n.in_active_chain&&!dimmed)||n.id===latestBirthId){
     const pulse=reducedMotion?0:(Math.sin(pulsePhase+hashSeed(n.id)*6)*1.6);
     ctx.beginPath();
     ctx.arc(n.x,n.y,r+5.5+pulse,0,Math.PI*2);
     ctx.fillStyle=col;
     ctx.globalAlpha=dimmed?0.04:(n.id===latestBirthId?0.34:0.15);
     ctx.fill();
     ctx.globalAlpha=dimmed?0.16:1;
    }

    // 悬停或选中聚焦光晕
    if(isHov||isSel){
     ctx.beginPath();
     ctx.arc(n.x,n.y,r+4.5,0,Math.PI*2);
     ctx.strokeStyle=col;
     ctx.globalAlpha=0.52;
     ctx.lineWidth=2.5/Math.max(0.7,Math.sqrt(zoom));
     ctx.stroke();
     ctx.globalAlpha=1;
    }

    // 主体几何（标签=菱形，未建双链=虚线圈，已亡故=血红警示外环，常规=高级圆星点）
    ctx.beginPath();
    if(n.source_kind==='tag'){
     ctx.moveTo(n.x,n.y-r);ctx.lineTo(n.x+r,n.y);ctx.lineTo(n.x,n.y+r);ctx.lineTo(n.x-r,n.y);ctx.closePath();
    }else{
     ctx.arc(n.x,n.y,r,0,Math.PI*2);
    }
    if(n.source_kind==='unresolved'){
     ctx.fillStyle=pal.bg;ctx.fill();
     ctx.setLineDash([3/zoom,2.5/zoom]);
     ctx.strokeStyle=col;ctx.lineWidth=1.8/Math.max(0.7,Math.sqrt(zoom));ctx.stroke();
     ctx.setLineDash([]);
    }else{
     ctx.fillStyle=col;ctx.fill();
     ctx.strokeStyle=(isSel||isHov)?pal.selStroke:pal.nodeStroke;
     ctx.lineWidth=((isSel||isHov)?2.4:1.5)/Math.max(0.7,Math.sqrt(zoom));
     ctx.stroke();
    }

    if(n.is_dead){
     ctx.beginPath();ctx.arc(n.x,n.y,r+3,0,Math.PI*2);
     ctx.setLineDash([3/zoom,2.5/zoom]);ctx.strokeStyle='#ef4444';ctx.lineWidth=1.8/Math.max(0.7,Math.sqrt(zoom));ctx.stroke();
     ctx.setLineDash([]);
    }
    if(n._pinnedPos){
     ctx.beginPath();ctx.arc(n.x+r*0.72,n.y-r*0.72,3/Math.max(0.7,Math.sqrt(zoom)),0,Math.PI*2);
     ctx.fillStyle='#f59e0b';ctx.fill();
    }

    // 大节点中心首字徽章（主角/核心人物一眼识别）
    if(n.type==='人物'&&r*zoom>=12&&!dimmed){
     const ch1=String(n.graph_label||n.title||'').slice(0,1);
     ctx.fillStyle='#ffffff';
     ctx.font=`700 ${Math.max(9,r*0.86)}px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif`;
     ctx.textAlign='center';ctx.textBaseline='middle';
     ctx.fillText(ch1,n.x,n.y+0.5);
    }

    // 缩放渐隐标题阈值（悬停/选中/主角常亮）
    let textAlpha=1;
    if(!isHov&&!isSel&&!(hasSearch&&n._searchMatch)&&n.role_polarity!=='protagonist'){
     const thresh=cfg.display.textFade;
     const boost=Math.min(0.35,(n._visDeg||0)*0.03);
     textAlpha=Math.max(0,Math.min(1,(zoom+boost-(thresh-0.28))/0.35));
    }
    if(dimmed)textAlpha*=0.22;
    if(textAlpha>0.04){
     const fSize=Math.max(10.5,((isHov||isSel||n.role_polarity==='protagonist')?13:11.5)/Math.max(0.72,Math.sqrt(zoom)));
     ctx.font=`${(isHov||isSel||n.role_polarity==='protagonist')?'700':'550'} ${fSize}px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif`;
     ctx.textAlign='center';ctx.textBaseline='top';
     ctx.globalAlpha=textAlpha;
     const lblText=(n.is_dead?'☠ ':'')+(n.pinned?'📌 ':'')+(n.graph_label||n.title||'');
     const ty=n.y+r+5/Math.max(0.7,Math.sqrt(zoom));
     ctx.lineWidth=3.2/Math.max(0.7,Math.sqrt(zoom));
     ctx.strokeStyle=pal.labelStroke;
     ctx.lineJoin='round';
     ctx.strokeText(lblText,n.x,ty);
     ctx.fillStyle=pal.label;
     ctx.fillText(lblText,n.x,ty);
     if(n.role_badge&&(isHov||isSel||zoom>=0.92)){
      const subSize=Math.max(9,fSize*0.82);
      ctx.font=`600 ${subSize}px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif`;
      ctx.fillStyle=col;
      ctx.strokeText(n.role_badge,n.x,ty+fSize+2/Math.max(0.7,Math.sqrt(zoom)));
      ctx.fillText(n.role_badge,n.x,ty+fSize+2/Math.max(0.7,Math.sqrt(zoom)));
     }
    }
    ctx.restore();
   }
   ctx.restore();
}
