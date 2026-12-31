'use strict';

// 左右栏偏好、宽度与空间分配。

/* ========== Studio 极简顶栏菜单 + 可拖拽三栏工作台 + 统一右侧栏 + 五角色 AI 分工 ========== */
const AUTHOR_PANE_WIDTHS_KEY='moyu.studio.paneWidths';

const AUTHOR_RIGHT_COLLAPSED_KEY='moyu.workbench.rightCollapsed';

const AUTHOR_DEFAULT_PANE_WIDTHS={left:220,right:348,nav:220};

let authorRightPaneMode='chat';

let authorRightUserIntent=null;

// 窄屏的助手会覆盖任务入口。切到任务后让出位置。作者重新打开侧栏时恢复正常选择，不改写长期偏好。
let authorTaskPaneChoice=null;
function authorPreferTaskText(){
 const scope=currentWorkspace();
 authorTaskPaneChoice={here:()=>view==='editor'&&isCurrentWorkspace(scope),closed:true};
}
function authorRememberRightIntent(collapsed){
 authorRightUserIntent=collapsed?'closed':'open';
 authorTaskPaneChoice={here:currentNavigation(),closed:collapsed};
}
function authorSelectRightMode(mode){authorRightPaneMode=mode==='results'?'results':'chat'}

const AUTHOR_WIDE_SUBPAGE_VIEWS=new Set(['settings','tasks','prompts','plot','world','blueprint','consistency','dashboard','story','memory']);

function authorShowResizeHud(label){
 let hud=document.querySelector('#studioResizeHud');
 if(!hud){
  hud=document.createElement('div');
  hud.id='studioResizeHud';
  hud.className='studio-resize-hud';
  hud.setAttribute('aria-live','polite');
  document.body.append(hud);
 }
 hud.textContent=label;
 hud.hidden=false;
}

function authorHideResizeHud(){
 const hud=document.querySelector('#studioResizeHud');
 if(hud)hud.hidden=true;
}

function authorReadRightCollapsedPref(){
 try{return localStorage.getItem(AUTHOR_RIGHT_COLLAPSED_KEY)}catch{return null}
}

function authorReadRightCollapsed(){
 return authorReadRightCollapsedPref()==='1';
}

function authorShouldRightBeCollapsed(){
 if(authorIsHubMode())return false;
 if(window.innerWidth<1100){
  if(authorTaskPaneChoice?.here())return authorTaskPaneChoice.closed;
  if(view==='tasks'&&window.innerWidth<1040)return true;
 }
 if(authorRightUserIntent==='open')return false;
 if(authorRightUserIntent==='closed')return true;
 const pref=authorReadRightCollapsedPref();
 if(pref==='1')return true;
 if(pref==='0')return false;
 if(globalThis.MoyuAgentChat?.isBusy?.())return false;
 const vw=window.innerWidth||document.documentElement.clientWidth||1280;
 const chatHasDraft=Boolean(document.querySelector('#agentChatInput')?.value?.trim());
 if(chatHasDraft)return false;
 if(view==='editor'&&vw<1040)return true;
 if(AUTHOR_WIDE_SUBPAGE_VIEWS.has(view)&&vw<1040)return true;
 return false;
}

function authorReadPaneWidths(){
 try{
  const parsed=JSON.parse(localStorage.getItem(AUTHOR_PANE_WIDTHS_KEY)||'null');
  const left=Number(parsed?.left);
  const right=Number(parsed?.right);
  const nav=Number(parsed?.nav);
  return {
   left:Number.isFinite(left)&&left>0?left:AUTHOR_DEFAULT_PANE_WIDTHS.left,
   right:Number.isFinite(right)&&right>0?right:AUTHOR_DEFAULT_PANE_WIDTHS.right,
   nav:Number.isFinite(nav)&&nav>0?nav:AUTHOR_DEFAULT_PANE_WIDTHS.nav
  };
 }catch{
  return {...AUTHOR_DEFAULT_PANE_WIDTHS};
 }
}

function authorClampPaneWidths(left,right,nav){
 const vw=Math.max(360,window.innerWidth||document.documentElement.clientWidth||1280);
 const minLeft=vw<960?136:150,maxLeft=Math.max(minLeft,Math.min(520,Math.floor(vw*0.42)));
 const minRight=vw<960?220:250,maxRight=Math.max(minRight,Math.min(720,Math.floor(vw*0.52)));
 const minNav=164,maxNav=Math.max(minNav,Math.min(360,Math.floor(vw*0.34)));
 const minCenter=vw<960?240:320;
 let l=Math.round(Math.max(minLeft,Math.min(maxLeft,Number(left)||AUTHOR_DEFAULT_PANE_WIDTHS.left)));
 let r=Math.round(Math.max(minRight,Math.min(maxRight,Number(right)||AUTHOR_DEFAULT_PANE_WIDTHS.right)));
 let n=Math.round(Math.max(minNav,Math.min(maxNav,Number(nav)||AUTHOR_DEFAULT_PANE_WIDTHS.nav)));
 if(view==='editor'){
  const leftVisible=!authorReadLibraryCollapsed()&&!authorFocusModeActive&&!authorZenModeActive;
  const rightVisible=!document.body.classList.contains('studio-right-collapsed')&&!authorFocusModeActive&&!authorZenModeActive;
  const used=(leftVisible?l:0)+(rightVisible?r:0);
  if(vw-used<minCenter){
   let excess=minCenter-(vw-used);
   if(rightVisible){
    const shrinkR=Math.min(excess,Math.max(0,r-minRight));
    r-=shrinkR;excess-=shrinkR;
   }
   if(excess>0&&leftVisible){
    const shrinkL=Math.min(excess,Math.max(0,l-minLeft));
    l-=shrinkL;
   }
  }
 }else if(!authorIsHubMode()){
  const rightVisible=!document.body.classList.contains('studio-right-collapsed');
  const used=rightVisible?r:0;
  if(vw-used<minCenter&&rightVisible){
   const excess=minCenter-(vw-used);
   r-=Math.min(excess,Math.max(0,r-minRight));
  }
 }
 return {left:l,right:r,nav:n};
}

function authorMeasureLivePaneWidths(){
 const stored=authorReadPaneWidths();
 const clamped=authorClampPaneWidths(stored.left,stored.right,stored.nav);
 const libEl=document.querySelector('.workbench-library');
 const rightEl=document.querySelector('#workbenchResults:not([hidden])')||document.querySelector('#agentChat');
 const navEl=document.querySelector('.sidebar');
 const liveLeft=libEl&&libEl.offsetParent!==null?Math.round(libEl.getBoundingClientRect().width):0;
 const liveRight=rightEl&&rightEl.offsetParent!==null?Math.round(rightEl.getBoundingClientRect().width):0;
 const liveNav=navEl&&navEl.offsetParent!==null?Math.round(navEl.getBoundingClientRect().width):0;
 return {
  left:liveLeft>=100?liveLeft:clamped.left,
  right:liveRight>=160?liveRight:clamped.right,
  nav:liveNav>=120?liveNav:clamped.nav
 };
}

function authorApplyPaneWidths(widths,persist=false){
 const stored=authorReadPaneWidths();
 const clamped=authorClampPaneWidths(widths?.left??stored.left,widths?.right??stored.right,widths?.nav??stored.nav);
 const root=document.documentElement;
 root.style.setProperty('--studio-left-pane-width',`${clamped.left}px`);
 root.style.setProperty('--studio-right-pane-width',`${clamped.right}px`);
 root.style.setProperty('--studio-nav-pane-width',`${clamped.nav}px`);
 const topbar=document.querySelector('.topbar');
 if(topbar&&topbar.offsetHeight>=48&&topbar.offsetHeight<=120){
  root.style.setProperty('--studio-topbar-height',`${topbar.offsetHeight}px`);
 }
 if(persist){
  try{localStorage.setItem(AUTHOR_PANE_WIDTHS_KEY,JSON.stringify(clamped))}catch{}
 }
 return clamped;
}

function authorSyncPaneWidthsToViewport(){
 authorApplyPaneWidths(authorReadPaneWidths(),false);
}
