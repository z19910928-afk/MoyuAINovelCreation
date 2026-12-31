'use strict';

// 主题与顶栏。

const AUTHOR_THEME_KEY='moyu.ui.theme';

const AUTHOR_THEMES=[
 {id:'light',label:'浅白',color:'#f5f7f9',icon:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>'},
 {id:'paper',label:'宣纸',color:'#f3ede3',icon:'<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>'},
 {id:'dark',label:'暗夜',color:'#0e1318',icon:'<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'}
];

function authorReadTheme(){
 try{
  const saved=localStorage.getItem(AUTHOR_THEME_KEY);
  return AUTHOR_THEMES.some(item=>item.id===saved)?saved:'light';
 }catch{return 'light'}
}

function authorApplyTheme(themeId){
 const entry=AUTHOR_THEMES.find(item=>item.id===themeId)||AUTHOR_THEMES[0];
 if(entry.id==='light')delete document.documentElement.dataset.theme;
 else document.documentElement.dataset.theme=entry.id;
 const meta=document.querySelector('meta[name="theme-color"]');
 if(meta)meta.setAttribute('content',entry.color);
 const button=document.querySelector('#themeToggleBtn');
 if(button){
  button.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${entry.icon}</svg><span class="theme-switcher-label">${entry.label}</span>`;
  button.dataset.theme=entry.id;
 }
}

authorApplyTheme(authorReadTheme());

document.querySelector('#themeToggleBtn')?.addEventListener('click',event=>{
 // 保存失败或另一窗口刚切过主题时，仍按本窗口当前显示的主题轮换。
 const current=event.currentTarget.dataset.theme;
 const index=AUTHOR_THEMES.findIndex(item=>item.id===current);
 const next=AUTHOR_THEMES[(index+1)%AUTHOR_THEMES.length].id;
 try{localStorage.setItem(AUTHOR_THEME_KEY,next)}catch{}
 authorApplyTheme(next);
});

function authorInitCollapsibleNavGroups(){
 const STORAGE_KEY='moyu.studio.navCollapsed';
 let saved={};try{saved=JSON.parse(localStorage.getItem(STORAGE_KEY)||'{}')||{}}catch{}
 const labels=[...document.querySelectorAll('.sidebar .nav-group-label')];
 labels.forEach((label,idx)=>{
  if(label.dataset.studioCollapsible)return;
  label.dataset.studioCollapsible='1';
  label.setAttribute('role','button');label.setAttribute('tabindex','0');
  const key=label.textContent.trim()||`group_${idx}`;
  const items=[];let sib=label.nextElementSibling;
  while(sib&&!sib.classList.contains('nav-group-label')){if(sib.classList.contains('nav-item'))items.push(sib);sib=sib.nextElementSibling}
  const apply=collapsed=>{
   label.classList.toggle('is-collapsed',!!collapsed);
   label.setAttribute('aria-expanded',String(!collapsed));
   items.forEach(item=>{item.hidden=!!collapsed});
  };
  apply(!!saved[key]);
  const toggle=()=>{
   const next=!label.classList.contains('is-collapsed');
   saved[key]=next;try{localStorage.setItem(STORAGE_KEY,JSON.stringify(saved))}catch{}
   apply(next);
  };
  label.addEventListener('click',toggle);
  label.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle()}});
 });
}

let authorTopbarChromeBound=false;

function authorSyncTopbarState(){
 const pill=document.querySelector('#topBookTitlePill');
 if(pill){
  const title=String(state?.project?.title||'未命名长篇').trim()||'未命名长篇';
  pill.textContent=`《${title}》`;
  pill.title=`当前作品：${title}`;
 }
 const writeBtn=document.querySelector('#topWriteBtn');
 if(writeBtn)writeBtn.classList.toggle('is-active',view==='editor');
 const modelBtn=document.querySelector('#topModelBtn');
 if(modelBtn)modelBtn.classList.toggle('is-active',view==='settings'&&!authorIsHubConnectionsMode());
 const moduleViews=new Set(['world','memory','blueprint','plot','story','search','assistant','consistency','prompts','inbox','tasks','backups','references','dashboard']);
 const modBtn=document.querySelector('#topModulesBtn');
 if(modBtn)modBtn.classList.toggle('is-active',moduleViews.has(view));
 document.querySelectorAll('#topModulesMenu [data-top-view]').forEach(item=>{
  item.classList.toggle('is-active',item.dataset.topView===view);
 });
 if(typeof authorRefreshTopChainBadge==='function')void authorRefreshTopChainBadge();
}

function authorInitTopbarChrome(){
 if(authorTopbarChromeBound)return;
 authorTopbarChromeBound=true;
 document.querySelector('#topChainMemoryBtn')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  if(typeof authorOpenChainMemoryModal==='function')authorOpenChainMemoryModal();
 });
 document.querySelector('#topBookTitlePill')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  authorOpenProjectProfileModal(requestedProject);
 });
 document.querySelector('#topBackHubBtn')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  void authorNavigateTo('library');
 });
 document.querySelector('#topWriteBtn')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  void authorNavigateTo('editor');
 });
 document.querySelector('#topModelBtn')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  void authorNavigateTo('settings');
 });
 const wireDropdown=(btnId,menuId)=>{
  const btn=document.querySelector(btnId),menu=document.querySelector(menuId);
  if(!btn||!menu)return;
  btn.addEventListener('click',event=>{
   event.stopPropagation();
   const willOpen=menu.hidden;
   authorCloseTopbarMenus();
   menu.hidden=!willOpen;
   btn.setAttribute('aria-expanded',String(willOpen));
  });
 };
 wireDropdown('#topModulesBtn','#topModulesMenu');
 wireDropdown('#topExportMenuBtn','#topExportMenu');
 document.querySelectorAll('#topModulesMenu [data-top-view]').forEach(btn=>{
  btn.addEventListener('click',()=>{
   authorCloseTopbarMenus();
   const target=btn.dataset.topView;
   void authorNavigateTo(target);
  });
 });
 document.addEventListener('click',async event=>{
  const backEd=event.target?.closest?.('[data-subpage-back-editor]');
  if(backEd){
   void authorNavigateTo('editor');
   return;
  }
  const subBtn=event.target?.closest?.('[data-subpage-view]');
  if(subBtn){
   const target=subBtn.dataset.subpageView;
   if(!target||target===view)return;
   void authorNavigateTo(target);
   return;
  }
  const morePanelBtn=event.target?.closest?.('.studio-toolbar-more-panel button');
  if(morePanelBtn){
   const det=morePanelBtn.closest('details.studio-toolbar-more');
   if(det)setTimeout(()=>{det.open=false},0);
  }
  if(event.target?.closest?.('[data-open-chapter-digest]')){
   if(typeof authorOpenWorldLedgerDigestModal==='function')authorOpenWorldLedgerDigestModal({chapterId:chapter()?.id||''});
   return;
  }
  if(event.target?.closest?.('[data-open-chain-memory]')&&!event.target?.closest?.('#topChainMemoryBtn')){
   if(typeof authorOpenChainMemoryModal==='function')authorOpenChainMemoryModal();
   return;
  }
 });
 document.addEventListener('pointerdown',event=>{
  document.querySelectorAll('details.studio-toolbar-more[open]').forEach(det=>{
   if(!det.contains(event.target))det.open=false;
  });
 });
 document.addEventListener('click',event=>{
  if(event.target?.closest?.('[data-chat-settings],[data-chat-configure]')){
   authorMarkProjectEntered(requestedProject);
  }
 },true);
 document.querySelector('#topModulesMenu [data-top-project-profile]')?.addEventListener('click',()=>{
  authorCloseTopbarMenus();
  authorOpenProjectProfileModal(requestedProject);
 });
 document.querySelector('#topExportMenu')?.addEventListener('click',event=>{
  if(event.target.closest('button'))setTimeout(authorCloseTopbarMenus,0);
 });
 document.addEventListener('pointerdown',event=>{
  if(!event.target.closest('.studio-top-dropdown'))authorCloseTopbarMenus();
 });
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape')authorCloseTopbarMenus();
 });
}
