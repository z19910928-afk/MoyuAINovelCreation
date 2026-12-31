'use strict';

// 专注与禅模式。

let authorFocusModeActive=false;

let authorZenModeActive=false;

function authorClearFocusMode(){
 authorFocusModeActive=false;authorZenModeActive=false
}

function authorSetFocusMode(active){
 authorFocusModeActive=view==='editor'&&!!active;
 if(!authorFocusModeActive)authorZenModeActive=false;
 authorSyncZenUi();
}

function authorSetZenMode(active){
 authorZenModeActive=view==='editor'&&!!active;
 MoyuStudioTypesetter.savePrefs({zenMode:authorZenModeActive});
 authorSyncZenUi();
}

function authorSyncZenUi(){
 const zen=view==='editor'&&authorZenModeActive;
 const focus=view==='editor'&&(authorFocusModeActive||authorZenModeActive);
 document.body.classList.toggle('workbench-focus',focus);
 document.body.classList.toggle('studio-zen-mode',zen);
 const btn=document.querySelector('[data-workbench-focus]');
 if(btn){btn.setAttribute('aria-pressed',String(focus));btn.textContent=focus?'退出专注':'专注写作'}
 const hud=document.querySelector('#studioZenHud');
 if(hud)hud.hidden=!zen;
 const tw=document.querySelector('#studioTypewriterToggle');
 if(tw)tw.checked=!!MoyuStudioTypesetter.readPrefs().typewriterScroll;
 authorSyncChapterGoalBar();
}

function authorSyncChapterGoalBar(countOverride){
 const c=chapter();
 const count=typeof countOverride==='number'?countOverride:MoyuStudioTypesetter.countNetChars(c?.body||'');
 const goal=MoyuStudioTypesetter.getChapterGoal();
 const pct=Math.min(100,Math.round(count/Math.max(1,goal)*100));
 const pill=document.querySelector('[data-studio-chapter-goal]');
 if(pill){
  pill.innerHTML=`<span>/ ${goal.toLocaleString()} 字 · ${pct}%</span><i class="studio-goal-mini"><b style="width:${pct}%"></b></i>`;
  pill.dataset.reached=pct>=100?'1':'0';
 }
 const zenCount=document.querySelector('#studioZenCount');
 if(zenCount)zenCount.textContent=`${count.toLocaleString()} / ${goal.toLocaleString()} 字（${pct}%）`;
}
