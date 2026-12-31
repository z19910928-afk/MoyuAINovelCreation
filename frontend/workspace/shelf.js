'use strict';

// 书架与进入状态。

let authorLibrarySearch='';

function authorFilterShelf(value){authorLibrarySearch=value;authorRenderProjects()}

const MoyuStudioProjectHub={
 isHubMode:authorIsHubMode,
 isHubConnectionsMode:authorIsHubConnectionsMode,
 enterProject:id=>authorSwitchProject(id),
 exitToHub:authorExitToProjectHub,
 openConnections:authorOpenHubConnections,
 profileOf:authorProjectProfile,
 saveProfile:authorSaveProjectProfile,
 refreshHub:authorRefreshHubProfile
};

globalThis.MoyuStudioProjectHub=MoyuStudioProjectHub;

registerWorkspaceView("library",()=>`<div class="studio-hub-shell" data-studio-project-hub>
 <section class="studio-hub-section studio-hub-create-section" aria-label="开始新创作">
  <div class="studio-hub-section-head"><h3>开始新创作</h3></div>
  <div class="studio-hub-create-grid">
   <article class="studio-hub-create-card is-featured">
    <span class="studio-hub-create-icon" aria-hidden="true">🎯</span>
    <div class="studio-hub-create-copy">
     <h4>AI 故事立项与开书工坊</h4>
     <p>内置 6 套商业内投提示词（全程可改），一句话生成主编评分方案、立体设定集与开局细纲</p>
    </div>
    <button type="button" class="primary-btn studio-wizard-launch studio-hub-create-btn" data-studio-book-wizard>✨ 启动故事立项</button>
   </article>
   <article class="studio-hub-create-card">
    <span class="studio-hub-create-icon" aria-hidden="true">📝</span>
    <div class="studio-hub-create-copy">
     <h4>手动新建写作项目</h4>
     <p>自主设定书名、频道流派、叙事视角、主角与目标字数，创建后进入项目管理</p>
    </div>
    <button type="button" class="ghost-btn studio-hub-create-btn" data-action="createProject">＋ 新建项目</button>
   </article>
  </div>
 </section>

 <section class="studio-hub-section studio-hub-shelf-section" aria-label="选择已有写作项目">
  <div class="studio-hub-toolbar">
   <div class="studio-hub-toolbar-left">
    <h3>已有写作项目</h3>
    <span class="studio-hub-count-badge" id="studioHubTotalCount">${authorHubLoadedFromServer?authorProjects.length:Math.max(authorProjects.length,state?.project?.id?1:0)}</span>
   </div>
   <div class="studio-hub-shelf-controls">
    <div id="studioLibraryFilter" class="studio-filter-bar studio-hub-segmented" role="group" aria-label="按作品状态筛选"></div>
    <input type="search" id="hubProjectSearch" class="studio-hub-search" value="${esc(authorLibrarySearch)}" placeholder="搜索书名、流派、主角…" aria-label="搜索写作项目" />
   </div>
  </div>
  <div id="projectList" class="book-list studio-hub-grid"><div class="empty">正在读取写作项目…</div></div>
 </section>
</div>`);

let authorLibraryFilter='all';

function authorFormatHubDate(iso){
 if(!iso)return '';
 const dt=new Date(iso);
 if(Number.isNaN(dt.getTime()))return '';
 return dt.toLocaleDateString('zh-CN');
}

// 不重复替换内容相同的区域。请求出错时列表会被错误提示替换，恢复后仍须重建。
const authorShelfContent=new WeakMap();
function authorFillShelf(host,html){
 const previous=authorShelfContent.get(host);
 if(previous?.html===html&&previous.first===host.firstChild)return false;
 host.innerHTML=html;
 authorShelfContent.set(host,{html,first:host.firstChild});
 return true;
}

function authorRenderProjects(){
 const host=document.querySelector('#projectList');if(!host)return;
 const source=authorHubFallbackProjects();
 if(authorDeferControlRefresh(document,authorRenderProjects,button=>{
  if(!button.closest('#projectList,#studioLibraryFilter'))return false;
  const id=button.closest('[data-project-card]')?.dataset.projectCard;
  return !id||source.some(p=>p.id===id);
 }))return;
 const filterBar=document.querySelector('#studioLibraryFilter');
 const countBadge=document.querySelector('#studioHubTotalCount');
 const activeCount=source.filter(p=>!p.archived&&p.book_status!=='complete').length;
 const completeCount=source.filter(p=>!p.archived&&p.book_status==='complete').length;
 const archivedCount=source.filter(p=>p.archived).length;
 if(countBadge)countBadge.textContent=String(source.length);
 if(filterBar){
  const chips=[['all','全部',source.length],['active','连载中',activeCount],['complete','已完稿',completeCount],['archived','已归档',archivedCount]].map(([k,label,cnt])=>
   `<button type="button" class="studio-filter-chip" data-library-filter="${k}" aria-pressed="${authorLibraryFilter===k}">${label}<small>${cnt}</small></button>`
  ).join('');
  if(authorFillShelf(filterBar,chips)){
   filterBar.querySelectorAll('[data-library-filter]').forEach(btn=>btn.onclick=()=>{authorLibraryFilter=btn.dataset.libraryFilter;authorRenderProjects()});
  }
 }
 const query=String(authorLibrarySearch||'').trim().toLowerCase();
 const openedMap=authorReadLastOpenedMap();
 const list=source.filter(p=>{
  if(authorLibraryFilter==='active'&&(p.archived||p.book_status==='complete'))return false;
  if(authorLibraryFilter==='complete'&&(p.archived||p.book_status!=='complete'))return false;
  if(authorLibraryFilter==='archived'&&!p.archived)return false;
  if(!query)return true;
  const prof=authorProjectProfile(p.id);
  const hay=[p.title,p.genre,p.summary,prof.channel,prof.pov,prof.protagonist,...(prof.tags||[])].join(' ').toLowerCase();
  return hay.includes(query);
 }).slice().sort((a,b)=>{
  const archDiff=Number(!!a.archived)-Number(!!b.archived);
  if(archDiff)return archDiff;
  return Number(openedMap[b.id]||0)-Number(openedMap[a.id]||0);
 });
 host.classList.toggle('is-sparse-grid',list.length>0&&list.length<=2);
 const cards=list.map(p=>{
  const prof=authorProjectProfile(p.id);
  const chars=Number(p.characters||0);
  const goal=Number(p.goal??50000);
  const pct=goal>0?Math.min(100,Math.round(chars/goal*100)):0;
  const chapCount=Number(p.chapter_count||0);
  const recCount=Number(p.record_count??prof.record_count??0);
  const isRecent=p.id===requestedProject;
  const updatedText=authorFormatHubDate(p.updated_at);
  const coverTheme=prof.cover_theme||'ink';
  const statusBadges=[
   isRecent?'<span class="studio-hub-pill is-recent">上次创作</span>':'',
   p.archived?'<span class="studio-hub-pill is-archived">已归档</span>':(p.book_status==='complete'?'<span class="studio-hub-pill is-complete">已完稿</span>':'<span class="studio-hub-pill">连载中</span>')
  ].filter(Boolean).join('');
  const specBadges=[
   prof.channel?`<span class="studio-hub-pill is-channel">${esc(prof.channel)}</span>`:'',
   p.genre?`<span class="studio-hub-pill">${esc(p.genre)}</span>`:'',
   prof.pov?`<span class="studio-hub-pill is-pov">${esc(prof.pov)}</span>`:'',
   prof.protagonist?`<span class="studio-hub-pill">主角 · ${esc(prof.protagonist)}</span>`:''
  ].filter(Boolean).join('');
  const metaParts=[
   `${chapCount}${prof.target_chapters?`/${prof.target_chapters}`:''} 章`,
   recCount?`${recCount} 设定卡`:'',
   updatedText?`更新 ${updatedText}`:''
  ].filter(Boolean).join(' · ');
  const summaryText=String(p.summary||'').trim()||'暂未填写故事核心简介，可点下方「档案」改名与补充设定。';
  return `<article class="book-row studio-hub-card ${isRecent?'current-book':''}${p.archived?' is-archived-book':''}" data-cover="${esc(coverTheme)}" data-project-card="${safeId(p.id)}">
   <div class="studio-hub-card-body">
    <div class="studio-hub-card-top">
     <div class="studio-hub-card-heading">
      <span class="studio-hub-cover-dot" data-cover="${esc(coverTheme)}" aria-hidden="true"></span>
      <h3 class="studio-hub-card-title" title="${esc(p.title)}">${esc(p.title)}</h3>
     </div>
     <div class="studio-hub-badges">${statusBadges}</div>
    </div>
    ${specBadges?`<div class="studio-hub-spec-pills">${specBadges}</div>`:''}
    <p class="studio-hub-card-summary">${esc(summaryText)}</p>
    <div class="studio-hub-progress${pct>=100?' is-complete':''}">
     <div class="studio-hub-progress-head">
      <span class="studio-hub-meta-inline">${metaParts}</span>
      <strong class="studio-hub-words-inline">${chars.toLocaleString()}${goal>0?` / ${goal.toLocaleString()} 字 · ${pct}%`:' 字 · 未设目标'}</strong>
     </div>
     ${goal>0?`<div class="studio-hub-progress-bar" role="progressbar" aria-label="全书目标进度" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>`:''}
    </div>
    <div class="book-actions">
     <button type="button" class="primary-btn" data-project-open="${safeId(p.id)}">${isRecent?'继续进入 →':'进入项目 →'}</button>
     <div class="studio-hub-card-subactions">
      <button type="button" class="ghost-btn" data-project-hub-edit="${safeId(p.id)}">档案</button>
      <button type="button" class="ghost-btn" data-project-copy="${safeId(p.id)}">复制</button>
      <button type="button" class="ghost-btn" data-project-archive="${safeId(p.id)}" data-archived="${p.archived?'1':'0'}">${p.archived?'恢复':'归档'}</button>
      <button type="button" class="ghost-btn danger-btn" data-project-purge="${safeId(p.id)}" title="从书架删除此作品，保留已保存的模型连接">删除</button>
     </div>
    </div>
   </div>
  </article>`;
 }).join('')||(source.length===0?'<div class="empty">当前还没有写作项目，点击上方「✨ 启动故事立项」或「＋ 新建项目」即可开始创作。</div>':'<div class="empty">当前筛选或搜索条件下还没有匹配的写作项目。</div>');
 if(!authorFillShelf(host,cards))return;
 host.querySelectorAll('[data-project-open]').forEach(button=>button.onclick=()=>authorSwitchProject(button.dataset.projectOpen));
 host.querySelectorAll('[data-project-hub-edit]').forEach(button=>button.onclick=()=>authorOpenProjectProfileModal(button.dataset.projectHubEdit));
 host.querySelectorAll('[data-project-copy]').forEach(button=>button.onclick=()=>authorDuplicateProject(button.dataset.projectCopy));
 host.querySelectorAll('[data-project-archive]').forEach(button=>button.onclick=()=>authorArchiveProject(button.dataset.projectArchive,button.dataset.archived==='1'));
 host.querySelectorAll('[data-project-purge]').forEach(button=>button.onclick=()=>authorPurgeArchivedProject(button.dataset.projectPurge));
}

async function authorPurgeArchivedProject(id){
 const target=authorProjects.find(p=>p.id===id)||authorHubFallbackProjects().find(p=>p.id===id);
 if(!target)return;
 const source=authorProjects.length?authorProjects:authorHubFallbackProjects();
 const isLast=source.length<=1;
 const isCurrent=id===requestedProject||id===state?.project?.id;
 const tips=['会保留已保存的模型连接。只测试、未保存的连接和本书输入草稿不会转存。'];
 if(isCurrent)tips.push('这是当前或上次正在创作的项目，删除后将自动关闭其正文草稿；');
 if(isLast)tips.push('这是书架上最后一部作品，删除后书架将清空（已配置的大模型连接与 API 密钥会自动为您保留）；');
 const warnText=`确认从书架删除《${target.title||'未命名长篇'}》吗？\n\n${tips.join('\n')}${tips.length?'\n\n':''}删除后无法从书架恢复。书库中的历史记录和已有备份仍会保留。`;
 if(!confirm(warnText))return;
 const current=currentNavigation();
 try{
  const res=await authorJSON(`/api/studio/projects/${encodeURIComponent(id)}`,{
   method:'DELETE',
   body:JSON.stringify({confirm_delete:true,force_delete:true})
  });
  // 先核对本次删除对象和服务确认的接续作品，再清理该书的本机缓存。
  const nextId=res?.next_project_id,nextBranch=res?.next_branch_id,remaining=res?.remaining_count;
  if(res?.deleted!==id||!Number.isSafeInteger(remaining)||remaining<0||
     (remaining===0?nextId!==''||nextBranch!=='':!nextId||!nextBranch||nextId===id||
       safeId(nextId)!==nextId||safeId(nextBranch)!==nextBranch)){
   if(current()&&view==='library')await bookNavigation.loadPage();
   toast('没有收到完整的删除结果，已保留本机草稿。请核对书架。');return;
  }
  // 删除时看到的空书架可能已过时。不能替后来打开的作品重新选书或丢弃编辑。
  if(current()||requestedProject!==id)authorClearProjectLocalDraft(id);
  authorForgetShelfProject(id);
  if(!current()){
   if(view==='library')await bookNavigation.loadPage();
   else if(requestedProject===id)toast('这部作品刚刚被删除，请先另存当前内容，再返回书架。');
   return;
  }
  if(remaining===0&&!authorProjects.length&&requestedProject===id){
   authorResetToEmptyShelf({discardDraft:true});
   toast(`已从书架删除《${target.title||'作品'}》，已保留本机大模型配置`);
   return;
  }
  if(id===requestedProject||id===state?.project?.id){
   try{
    if(remaining>0){
     authorActivateProjectScope(nextId,nextBranch);
     const scope=currentWorkspace();
     const loaded=await hydrate();
     if(!isCurrentWorkspace(scope))return;
     if(loaded)void bookNavigation.refreshModels();
    }
   }catch(error){toast('删除已完成，读取后续作品失败。请回书架核对。'+error.message);return}
  }
  if(view==='library')await bookNavigation.loadPage();
  toast(`已从书架删除《${target.title||'作品'}》`);
 }catch(error){toast(`删除失败：${error.message}`)}
}

registerWorkspaceAction("createProject",()=>{
 let createdProject=null,submitted=null;
 const creationKey=crypto.randomUUID();
 const wrap=authorForm('新建写作项目',`
  <div class="studio-create-wizard-banner">
   <div><strong>想用商业立项提示词让 AI 帮你生成三向内投方案、人物设定卡与开局细纲？</strong><small>内置 6 套起点/番茄/悬疑/晋江立项提示词，全程可见可改。</small></div>
   <button type="button" class="ghost-btn" data-switch-to-ai-wizard>🎯 切换至 AI 故事立项工坊 →</button>
  </div>
  <label>作品名<input id="newBookTitle" placeholder="例如：大明验骨录 / 末班地铁改字人" required></label>
  <div class="studio-project-form-grid">
   <label>所属频道<select id="newBookChannel">${AUTHOR_CHANNEL_OPTIONS.map(c=>`<option value="${esc(c)}">${esc(c||'不限频道')}</option>`).join('')}</select></label>
   <label>叙事人称视角<select id="newBookPov">${AUTHOR_POV_OPTIONS.map(p=>`<option value="${esc(p)}">${esc(p||'暂不限定')}</option>`).join('')}</select></label>
   <label>题材流派<input id="newBookGenre" maxlength="100" placeholder="如：无限流 / 系统流 / 悬疑推理"></label>
   <label>核心主角<input id="newBookProtagonist" maxlength="80" placeholder="例如：秦长庚 / 周明远"></label>
   <label>预估总章数<input id="newBookChapters" type="number" value="200" min="0" max="100000"></label>
   <label>目标总字数<input id="newBookGoal" type="number" value="50000" min="0" max="1000000000"></label>
   <label>封面色系<select id="newBookCoverTheme">${AUTHOR_COVER_THEMES.map(([k,l])=>`<option value="${k}">${l}</option>`).join('')}</select></label>
   <label>开书绑定提示词大师套装<select id="newBookPromptSuite">${AUTHOR_MANUAL_SUITE_OPTIONS.map(([id,label])=>`<option value="${esc(id)}">${esc(label)}</option>`).join('')}</select></label>
  </div>
  ${authorGenreChipsHtml('')}
  <label>一句话故事核心<textarea id="newBookSummary" maxlength="50000" placeholder="一句话概括主角、核心矛盾与最大看点…"></textarea></label>
  <details class="studio-conception-inline-prompt">
   <summary>⚡ 附加本书专属系统立项提示词 / 写作红线（可选，自动保存为立项规则卡）</summary>
   <textarea id="newBookCustomSystemPrompt" rows="3" maxlength="8000" placeholder="例如：全书严禁主角圣母心；每章结尾必留悬念钩子；禁止出现现代网络热梗……"></textarea>
  </details>`,async w=>{
  const source=currentWorkspace();
  if(!submitted){
   const text=id=>w.querySelector('#'+id).value.trim();
   const title=text('newBookTitle');if(!title)throw new Error('请给新作品起个名字');
   if(Array.from(title).length>200)throw new Error('作品名不能超过200字');
   const suite=text('newBookPromptSuite'),channel=text('newBookChannel'),genre=text('newBookGenre'),pov=text('newBookPov');
   const channelId=/女频/.test(channel)||MoyuStudioBookWizard.getGenreCharter(genre,'').channel==='female'?'female':'male';
   const platform=suite==='fanqie-fast-hook'?'fanqie':(suite==='jinjiang-emotional-subtext'||suite==='jinjiang-tension-cast')?'jinjiang':'qidian';
   submitted={creation_key:creationKey,title,genre,summary:w.querySelector('#newBookSummary').value,
    goal:Number(text('newBookGoal')),initial_rule:text('newBookCustomSystemPrompt'),
    initial_profile:{platform,channel:channel||(channelId==='female'?'女频言情':'男频连载'),pov,
     target_chapters:Number(text('newBookChapters')),protagonist:text('newBookProtagonist'),
     cover_theme:text('newBookCoverTheme')||'ink',charter:{channel:channelId,platform,genre,pov,suite_id:suite}}};
  }
  if(!createdProject){
   const inputs=[...w.querySelectorAll('textarea,input,select,[data-switch-to-ai-wizard],[data-genre-pick]')].filter(el=>!el.disabled);
   inputs.forEach(el=>el.disabled=true);
   try{
    await durableOperation('/api/projects','POST',submitted,()=>w.isConnected,data=>{
     if(!data.project?.id&&!data.state?.project?.id){
      const error=new Error('未收到作品编号');error.receiptUnknown=true;throw error;
     }
     createdProject=authorRememberProject(data.project||data.state.project);
     // 作品已写入，打开或同步设置失败也无需再次建书。
     delete w.querySelector('form').dataset.manualBook;
    });
   }catch(error){
    if(!createdProject){
     if(error.receiptUnknown){
      w.querySelector('[type="submit"]').textContent='核对并重试';
      throw new Error('未确认是否创建成功。可在这里重试同一次提交，或返回书架核对。');
     }
     submitted=null;
     inputs.forEach(el=>el.disabled=false);
     throw error;
    }
   }
  }
  if(!w.isConnected||!isCurrentWorkspace(source)){
   if(view==='library')void bookNavigation.loadPage();
   return;
  }
  await authorOpenCommittedProject(createdProject,w,'新作品');
  if(!backendOnline||requestedProject!==createdProject.id||!w.isConnected)return;
  const scope=currentWorkspace();
  const inherited=await authorSyncSharedModelsToProject({targetProjectId:createdProject.id,overwrite:false,silent:true});
  if(!w.isConnected||!isCurrentWorkspace(scope))return;
  const saved=submitted.initial_rule?'新作品、档案和专属规则已保存':'新作品和档案已保存';
  toast(inherited?.synced?`${saved}，已继承本机模型「${inherited.default_model||'在线模型'}」`:
   inherited?saved:`${saved}。未确认模型连接，可稍后在设置里核对`);
 },'创建并进入项目');
 const form=wrap.querySelector('form');
 form.dataset.manualBook='';
 const canLeave=switching=>{
  if(createdProject)return true;
  if(submitted)return confirm('作品可能已经建好。离开后请先到书架核对，避免重复创建。确定离开吗？');
  if(!authorFormHasEdits(form))return true;
  return confirm(switching?'立项工坊不会带入这里的内容。放弃已填写的资料并切换吗？':'放弃尚未保存的新书资料吗？');
 };
 wrap.querySelector('[data-close]').onclick=()=>{if(canLeave(false))wrap.remove()};
 authorBindGenreChips(wrap,'#newBookGenre');
 wrap.querySelectorAll('[data-genre-pick]').forEach(btn=>btn.addEventListener('click',()=>{
  const sel=wrap.querySelector('#newBookPromptSuite');
  if(sel)sel.value=authorRecommendSuiteForGenre(btn.dataset.genrePick||'');
 }));
 wrap.querySelector('[data-switch-to-ai-wizard]')?.addEventListener('click',()=>{
  if(!canLeave(true))return;
  wrap.remove();
  authorOpenBookWizard({mode:'new'});
 });
 return wrap;
});

function authorOpenProjectProfileModal(targetId=requestedProject){
 const pid=String(targetId||requestedProject||state?.project?.id||'default-project');
 const isCurrent=pid===requestedProject||pid===state?.project?.id;
 const baseItem=isCurrent?state.project:(authorProjects.find(p=>p.id===pid)||authorProjectProfiles.get(pid)||{id:pid,title:'未命名长篇',summary:'',genre:'',goal:50000,book_status:'writing'});
 const prof=authorProjectProfile(pid);
 const bodyHtml=`
  <label>作品名<input id="pTitle" value="${esc(baseItem.title||'')}" maxlength="200" required></label>
  <div class="studio-project-form-grid">
   <label>所属频道<select id="pChannel">${AUTHOR_CHANNEL_OPTIONS.map(c=>`<option value="${esc(c)}" ${prof.channel===c?'selected':''}>${esc(c||'不限频道')}</option>`).join('')}</select></label>
   <label>叙事人称视角<select id="pPov">${AUTHOR_POV_OPTIONS.map(p=>`<option value="${esc(p)}" ${prof.pov===p?'selected':''}>${esc(p||'暂不限定')}</option>`).join('')}</select></label>
   <label>题材流派<input id="pGenre" value="${esc(baseItem.genre||'')}" maxlength="100" placeholder="如：无限流 / 系统流 / 悬疑"></label>
   <label>核心主角<input id="pProtagonist" value="${esc(prof.protagonist||'')}" maxlength="80" placeholder="例如：林岚"></label>
   ${prof.wizard_protagonist?`<details><summary>查看向导里的主角名</summary><p>向导曾填写「${esc(prof.wizard_protagonist)}」，当前档案主角为空。如需恢复，请重新填写。</p></details>`:''}
   <label>预估总章数<input id="pTargetChapters" type="number" min="0" max="100000" value="${Number(prof.target_chapters||0)}"></label>
   <label>目标总字数（0 表示不设目标）<input id="pGoal" type="number" min="0" max="1000000000" required value="${Number(baseItem.goal??50000)}"></label>
   <label>连载状态<select id="pBookStatus"><option value="writing" ${(baseItem.book_status||'writing')!=='complete'?'selected':''}>连载中</option><option value="complete" ${baseItem.book_status==='complete'?'selected':''}>已完稿</option></select></label>
   <label>封面色系<select id="pCoverTheme">${AUTHOR_COVER_THEMES.map(([k,l])=>`<option value="${k}" ${(prof.cover_theme||'ink')===k?'selected':''}>${l}</option>`).join('')}</select></label>
  </div>
  ${authorGenreChipsHtml(baseItem.genre||'')}
  <label>一句话简介<textarea id="pSummary" maxlength="50000">${escTextarea(baseItem.summary||'')}</textarea></label>`;
 const scope=currentWorkspace();
 const pendingFields=new Set();
 const expectedCore={...baseItem};
 const readFields=w=>{
  const value=id=>w.querySelector('#'+id).value;
  return {
   core:{title:value('pTitle').trim(),summary:value('pSummary'),genre:value('pGenre').trim(),
    goal:w.querySelector('#pGoal').valueAsNumber,book_status:value('pBookStatus')},
   extra:{channel:value('pChannel'),pov:value('pPov'),target_chapters:Number(value('pTargetChapters')),
    protagonist:value('pProtagonist').trim(),cover_theme:value('pCoverTheme')}
  };
 };
 const wrap=authorForm(isCurrent?'项目档案与创作规格管理':'编辑项目档案',bodyHtml,async w=>{
  const {core,extra}=readFields(w);
  if(!core.title)throw new Error('作品名不能为空');
  if(Array.from(core.title).length>200)throw new Error('作品名不能超过200字');
  if(!Number.isSafeInteger(extra.target_chapters)||extra.target_chapters<0||extra.target_chapters>100000)
   throw new Error('预估总章数须为 0 至 100000 的整数');
  const changes=(item,base)=>Object.fromEntries(Object.entries(item).filter(([key,v])=>v!==base[key]||pendingFields.has(key)));
  const coreChanges=changes(core,original.core);
  const patch=changes(extra,original.extra);
  const controls=w.querySelectorAll('input,textarea,select,[data-genre-pick]');
  const message=w.querySelector('.form-error');
  const matches=(row,fields)=>Object.entries(fields).every(([key,value])=>row?.[key]===value);
  controls.forEach(field=>field.disabled=true);
  try{
   if(isCurrent){
    // 书名等基础资料随稿件做版本校验。主角等扩展资料不能靠离线稿恢复。
    if(!matches(state.project,coreChanges)){
     if(Object.keys(coreChanges).some(key=>state.project[key]!==expectedCore[key]&&state.project[key]!==coreChanges[key]))
      throw new Error('基础资料已有其他修改，请保留输入并重新打开档案核对。');
     for(const key of Object.keys(coreChanges))pendingFields.add(key);
     Object.assign(expectedCore,coreChanges);
     applyProjectFields({...state.project,...coreChanges});
     save();
    }
    message.textContent='正在保存书名等基础资料…';
    const saved=backendOnline&&await syncBackend();
    if(!w.isConnected)return;
    requireWorkspace(scope);
    if(!saved||!matches(state.project,coreChanges)){
     const held=isDirty()&&cacheDraft();
     const basic=held?'稿件已暂存，书名等基础资料待同步。':'书名等基础资料尚未确认。';
     const more=Object.keys(patch).length?'主角等扩展档案尚未提交。':'';
     throw new Error(basic+more+'请保留本窗口，恢复连接或处理稿件冲突后重试。');
    }
    if(Object.keys(coreChanges).length){
     // 书名等基础资料已确认，扩展部分仍可能失败。后续关窗要按新底稿核对。
     // 只更新表单的默认值，保留原有待重试字段及当前输入。
     for(const id of ['pTitle','pGenre','pGoal','pSummary']){
      const field=w.querySelector('#'+id);
      field.defaultValue=field.value;
     }
     const status=w.querySelector('#pBookStatus'),selected=status.selectedIndex;
     for(const option of status.options)option.defaultSelected=option.index===selected;
     authorRememberProject({id:pid,...coreChanges});
     render();
    }
   }else Object.assign(patch,coreChanges);
   if(Object.keys(patch).length){
    const prefix=isCurrent?'书名等基础资料已保存。':'';
    const part=isCurrent?'主角等扩展档案':'作品档案';
    message.textContent=prefix+`正在保存${part}…`;
    for(const key of Object.keys(patch))pendingFields.add(key);
    try{
     if(!backendOnline)throw new Error('请先恢复连接');
     // 书架上未打开的作品没有当前稿件版本，只核对本次改动的基础资料。
     const payload={...patch};
     if(!isCurrent&&Object.keys(coreChanges).length){
      payload.expected_core=Object.fromEntries(Object.keys(coreChanges).map(key=>[key,expectedCore[key]??original.core[key]]));
     }
     const result=await authorJSON(`/api/studio/projects/${encodeURIComponent(pid)}/profile`,{
      method:'POST',body:JSON.stringify(payload)
     });
     if(!w.isConnected)return;
     requireWorkspace(scope);
     if(result?.ok!==true||result.project?.id!==pid||!matches(result.project,patch))
      throw new Error('未收到对应作品及修改内容的确认');
     authorRememberProject(result.project);
    }catch(error){
     requireWorkspace(scope);
     throw new Error(prefix+`${part}保存未确认，请保留输入并重试。${error.message}`);
    }
    if(view==='library')await bookNavigation.loadPage();
    else if(view==='dashboard')render();
   }
   if(w.isConnected&&isCurrentWorkspace(scope))toast(`《${core.title}》项目档案已保存`);
  }finally{controls.forEach(field=>field.disabled=false)}
 },isCurrent?'保存':'保存档案');
 wrap.querySelector('form').dataset.projectProfile='';
 const original=readFields(wrap);
 if(isCurrent)wrap.querySelector('[type="submit"]').setAttribute('data-ok','');
 authorBindGenreChips(wrap,'#pGenre');
 return wrap;
}

registerWorkspaceAction("editProfile", authorOpenProjectProfileModal);

async function authorDuplicateProject(id){
 const p=authorProjects.find(p=>p.id===id)
  ||(typeof authorHubFallbackProjects==='function'?authorHubFallbackProjects().find(x=>x.id===id):null)
  ||(state?.project?.id===id?state.project:null);
 const title=Array.from(p?.title||'作品').slice(0,195).join('')+' · 副本';
 let copiedProject=null;
 authorForm('复制作品',`<label>新作品名<input id="copyTitle" value="${esc(title)}"></label>`,async w=>{
  const current=currentNavigation();
  if(!copiedProject){
   const title=w.querySelector('#copyTitle').value.trim();if(!title)throw new Error('请给副本起个名字');
   if(Array.from(title).length>200)throw new Error('作品名不能超过200字');
   try{
    await durableOperation(`/api/projects/${encodeURIComponent(id)}/duplicate`,'POST',{title},()=>current()&&w.isConnected,data=>{
     copiedProject=authorRememberProject(data.project||data.state?.project);
    });
   }catch(error){if(!copiedProject)throw error}
  }
  if(!current()||!w.isConnected){
   if(view==='library')await bookNavigation.loadPage();
   return;
  }
  await authorOpenCommittedProject(copiedProject,w,'作品副本');toast('作品副本已打开');
 });
}

async function authorArchiveProject(id,archived){
 const current=currentNavigation(),readable=authorReadStillCurrent();
 try{
  if(!await syncBackend())throw new Error('当前作品需要先保存或合并');
  const receipt=await authorJSON(`/api/projects/${encodeURIComponent(id)}`,{method:'PATCH',body:JSON.stringify({archived:!archived})});
  const confirmed=receipt?.id===id&&(receipt.archived===!archived||receipt.archived===Number(!archived));
  if(!current()||!readable())return;
  await bookNavigation.loadPage();
  if(current()&&readable())toast(!confirmed?'未收到完整的书架确认，请核对这部作品的归档状态。':
   archived?'作品已恢复到书架':'作品已归档，可以随时恢复');
 }catch(error){
  if(current()&&readable())toast(error instanceof TypeError?'未收到书架确认，请核对归档状态。':error.message);
 }
}
