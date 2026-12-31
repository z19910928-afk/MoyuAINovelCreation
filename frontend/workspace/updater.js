'use strict';

// 版本更新。

/* ========== 软件版本检测与 GitHub 自动更新中心 ========== */
var MoyuStudioAppUpdater=(()=>{
 const isDesktop=location.protocol==='moyu:';
 let status=null;
 let pollTimer=0;
 let busyAction='';
 let downloadRequest=0;
 const preferenceRequests=new Map();
 let statusRead=0;
 let welcomeShown=false;

 function fmtBytes(bytes){
  const n=Number(bytes||0);
  if(!n||n<1024)return `${n} B`;
  if(n<1024*1024)return `${(n/1024).toFixed(1)} KB`;
  return `${(n/(1024*1024)).toFixed(1)} MB`;
 }

 function fmtTime(iso){
  if(!iso)return '尚未检查';
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return '刚刚';
  return d.toLocaleString('zh-CN',{hour12:false});
 }

 async function req(endpoint,method='GET',body=null){
  const opts={method,headers:{Accept:'application/json'}};
  if(body!==null){
   opts.headers['Content-Type']='application/json';
   opts.body=JSON.stringify(body);
  }
  const resp=await fetch(endpoint,opts);
  const data=await resp.json().catch(()=>({}));
  if(!resp.ok&&!data?.state)throw new Error(data?.error||`HTTP ${resp.status}`);
  return data;
 }

 function schedulePoll(){
  if(pollTimer){clearTimeout(pollTimer);pollTimer=0}
  if(!isDesktop||!status?.supported)return;
  const active=['checking','downloading','verifying','installing'].includes(status.state);
  const delay=active?650:30000;
  pollTimer=setTimeout(async()=>{
   if(!document.hidden)await fetchStatus({silent:true});
   schedulePoll();
  },delay);
 }

 function checkedStatus(data){
  if(!data||typeof data.state!=='string'||!data.state)throw new Error('未读到完整的版本信息，请重试。');
  // 旧版服务可能在本次查询失败时仍把上次缓存标作最新。
  if(!isDesktop&&data.error&&['available','up-to-date'].includes(data.state)){
   return {...data,state:'error'};
  }
  return data;
 }

 // 操作前和回执前发出的旧读取都不能覆盖新状态。下载、安装期间仍允许刷新进度。
 async function submitStatus(endpoint,body={}){
  ++statusRead;
  try{return checkedStatus(await req(endpoint,'POST',body))}
  finally{++statusRead}
 }

 async function fetchStatus({silent=true}={}){
  if(location.protocol==='file:')return null;
  // 正在主动检查时切回设置，先画出当前状态，不让轮询抢走本次检查的结果。
  if(busyAction==='check'){renderAll();return status}
  const read=++statusRead;
  try{
   const url=isDesktop?'/api/desktop/update/status':'/api/studio/app-update/status';
   const data=await req(url,'GET');
   if(read!==statusRead)return status;
   status=checkedStatus(data);
   if(isDesktop&&status?.just_updated_to&&!welcomeShown){
    welcomeShown=true;
    toast(`🎉 墨屿已自动更新至 v${status.just_updated_to}，所有作品与记忆数据均已完整保留`);
    void req('/api/desktop/update/prefs','POST',{clear_just_updated:true}).catch(()=>{});
   }
   renderAll();
   schedulePoll();
   return status;
  }catch{
   if(read!==statusRead)return status;
   if(!status){
    status={
     desktop:isDesktop,supported:true,packaged:false,can_self_update:false,
     current_version:'0.1.16',state:'error',release_url:'https://github.com/z19910928-afk/MoyuAINovelCreation/releases',
     error:'暂时无法读取当前更新状态，请点击「立即检查更新」重试。',checked_at:''
    };
   }
   renderAll();
   if(!silent)toast('暂时无法读取更新状态');
   return status;
  }
 }

 async function checkNow(){
  if(busyAction||status?.local_preview)return;
  busyAction='check';
  if(status){status={...status,state:'checking',error:''};renderAll()}
  try{
   const url=isDesktop?'/api/desktop/update/check':'/api/studio/app-update/check';
   status=await submitStatus(url);
   renderAll();
   schedulePoll();
   if(status.state==='up-to-date')toast(`当前已是最新版本（v${status.current_version||'0.1.16'}）`);
   else if(status.state==='available')toast(`发现墨屿新版本 ${status.latest_tag||('v'+status.latest_version)}`);
   else if(status.state==='downloaded')toast(`新版本 ${status.latest_tag} 已就绪，可点击立即更新并重启`);
   else if(status.state==='error'&&status.error)toast(status.error);
  }catch{
   const error='暂时无法检查更新，请确认本机服务和网络连接后重试。';
   status={...status,state:'error',error};
   toast(error);
  }finally{
   busyAction='';
   renderAll();
  }
 }

 async function changeDownload(cancel){
  if(!isDesktop||status?.local_preview||(busyAction&&!(cancel&&busyAction==='download')))return;
  const current=++downloadRequest;
  busyAction=cancel?'cancel':'download';
  try{
   const next=await submitStatus(cancel?'/api/desktop/update/cancel':'/api/desktop/update/download');
   if(current!==downloadRequest)return;
   status=next;
   schedulePoll();
  }catch(err){
   if(current===downloadRequest)toast((cancel?'取消下载失败：':'下载更新失败：')+err.message);
  }finally{
   if(current===downloadRequest){busyAction='';renderAll()}
  }
 }

 async function installNow(){
  if(!isDesktop||busyAction||status?.local_preview)return;
  busyAction='install';
  ++statusRead;
  try{
   if(typeof isDirty==='function'&&isDirty()&&typeof save==='function'){
    toast('正在保存当前文稿，随后自动更新并重启…');
    save();
    await new Promise(r=>{setTimeout(r,450)});
   }
   status=await submitStatus('/api/desktop/update/install');
   renderAll();
   if(status?.state==='error'&&status?.error)toast(status.error);
  }catch(err){
   toast(`启动自动更新失败：${err.message}`);
  }finally{
   busyAction='';
   renderAll();
  }
 }

 async function setPrefs(key,value){
  if(!isDesktop||status?.local_preview)return;
  const patch={[key]:value};
  preferenceRequests.set(key,patch);
  try{
   const data=await submitStatus('/api/desktop/update/prefs',patch);
   // 迟到的偏好回执只确认这一项，不能改回旧版本或覆盖下载进度。
   if(preferenceRequests.get(key)===patch&&status&&Object.hasOwn(data,key)){
    status={...status,[key]:data[key]};
   }
  }catch{
   if(preferenceRequests.get(key)===patch)toast('更新选项未保存，请重试。');
  }finally{
   if(preferenceRequests.get(key)===patch){preferenceRequests.delete(key);renderAll()}
  }
 }

 async function openReleasePage(){
  if(isDesktop){
   try{await req('/api/desktop/update/open-release','POST',{});return}catch{}
  }
  const fallback='https://github.com/z19910928-afk/MoyuAINovelCreation/releases';
  let url=fallback;
  if(status?.release_url){
   try{
    const parsed=new URL(String(status.release_url));
    if(parsed.protocol==='https:'&&parsed.hostname==='github.com')url=parsed.href;
   }catch{}
  }
  window.open(url,'_blank','noopener,noreferrer');
 }

 function statusBadge(st){
  if(!st)return ['待检查','is-muted'];
  switch(st.state){
   case 'checking':return ['正在检查 GitHub…','is-info'];
   case 'up-to-date':return ['已是最新版本','is-ok'];
   case 'available':return [`发现新版 ${st.latest_tag||''}`,'is-accent'];
   case 'downloading':return [`后台下载中 ${st.progress||0}%`,'is-info'];
   case 'verifying':return ['正在校验 SHA-256…','is-info'];
   case 'downloaded':return [`${st.latest_tag||''} 已校验就绪`,'is-ok'];
   case 'installing':return ['正在准备替换重启…','is-accent'];
   case 'error':return ['检查/更新未完成','is-warn'];
   default:return ['自动更新已就绪','is-muted'];
  }
 }

 function renderFloat(){
  let box=document.querySelector('#studioAppUpdateFloat');
  const st=status;
  const shouldShow=Boolean(
   isDesktop&&st&&st.supported&&
   ['available','downloading','verifying','downloaded','installing'].includes(st.state)&&
   !(st.dismissed_version&&st.latest_version&&st.dismissed_version===st.latest_version&&['available','downloaded'].includes(st.state))
  );
  if(!shouldShow){
   if(box)box.remove();
   return;
  }
  if(!box){
   box=document.createElement('aside');
   box.id='studioAppUpdateFloat';
   box.className='studio-upd-float';
   box.setAttribute('role','status');
   box.setAttribute('aria-live','polite');
   document.body.append(box);
  }
  const verLabel=st.latest_tag||(`v${st.latest_version}`);
  let title='',desc='',actionsHtml='',progressHtml='';
  if(st.state==='downloaded'){
   title=`✨ 墨屿 ${verLabel} 已就绪`;
   desc='安装包已通过 SHA-256 校验，一键更新重启即可生效；你的全部小说作品和记忆数据不会受影响。';
   actionsHtml=`<button type="button" class="primary-btn" data-upd-install ${busyAction?'disabled':''}>🚀 立即更新并重启</button>
    <button type="button" class="ghost-btn" data-upd-dismiss>稍后再说</button>`;
  }else if(st.state==='downloading'||st.state==='verifying'){
   title=st.state==='verifying'?`🔐 正在核对 ${verLabel} 安全指纹…`:`⬇️ 正在后台下载 ${verLabel}（${st.progress||0}%）`;
   desc=st.total_bytes?`已下载 ${fmtBytes(st.downloaded_bytes)} / ${fmtBytes(st.total_bytes)}，完成后会提醒你重启升级。`:'正在连接 GitHub 官方发布源下载更新包…';
   progressHtml=`<div class="studio-upd-bar"><div class="studio-upd-bar-fill" style="width:${Math.max(4,Math.min(100,Number(st.progress||0)))}%"></div></div>`;
   actionsHtml=`<button type="button" class="ghost-btn" data-upd-cancel>取消下载</button>`;
  }else if(st.state==='installing'){
   title=`⚙️ 正在安全更新至 ${verLabel}…`;
   desc='正在校验新包并安全保存数据，随后自动重启进入新版本。';
  }else{
   title=`🎉 发现墨屿新版本 ${verLabel}`;
   if(st.can_self_update&&(st.install_mode==='mac-zip'||st.install_mode==='win-exe')){
    desc=`当前为 v${st.current_version}。点击下方按钮自动下载、校验并更新程序，作品数据完全独立保留。`;
    actionsHtml=`<button type="button" class="primary-btn" data-upd-download ${busyAction?'disabled':''}>⬇️ 立即下载更新</button>
     <button type="button" class="ghost-btn" data-upd-open>更新日志</button>
     <button type="button" class="ghost-btn" data-upd-dismiss>稍后再说</button>`;
   }else{
    desc=st.self_update_block_reason==='readonly-volume'
     ?'当前正从镜像盘直接运行，请先将「墨屿」拖入「应用程序」文件夹即可自动更新，或前往发布页下载。'
     :`当前为 v${st.current_version}，可前往 GitHub 官方发布页获取新版安装包。`;
    actionsHtml=`<button type="button" class="primary-btn" data-upd-open>🌐 前往发布页</button>
     <button type="button" class="ghost-btn" data-upd-dismiss>稍后再说</button>`;
   }
  }
  box.innerHTML=`<div class="studio-upd-float-head"><strong>${esc(title)}</strong>${['available','downloaded'].includes(st.state)?'<button type="button" class="icon-btn" data-upd-dismiss aria-label="暂时收起">×</button>':''}</div>
   <p class="studio-upd-float-desc">${esc(desc)}</p>
   ${progressHtml}
   ${actionsHtml?`<div class="studio-upd-float-actions">${actionsHtml}</div>`:''}`;
  box.querySelector('[data-upd-download]')?.addEventListener('click',()=>void changeDownload(false));
  box.querySelector('[data-upd-install]')?.addEventListener('click',()=>void installNow());
  box.querySelector('[data-upd-cancel]')?.addEventListener('click',()=>void changeDownload(true));
  box.querySelector('[data-upd-open]')?.addEventListener('click',()=>void openReleasePage());
  box.querySelectorAll('[data-upd-dismiss]').forEach(btn=>btn.addEventListener('click',()=>{
   if(st.latest_version)void setPrefs('dismissed_version',st.latest_version);
   box.remove();
  }));
 }

 function renderSettingsCard(){
  const host=document.querySelector('#studioAppUpdateHost');
  if(!host)return;
  const st=status;
  if(!st){
   host.innerHTML='<section class="studio-upd-card"><div class="studio-upd-card-head"><div><h3>🔄 软件版本与自动更新</h3><p>正在读取当前版本信息…</p></div></div></section>';
   return;
  }
  if(st.local_preview){
   host.innerHTML=`<section class="studio-upd-card"><div class="studio-upd-card-head"><div><h3>墨屿 · 本机改进体验版</h3><p>基于 v${esc(st.current_version)}，使用独立书库。此版本不检查或安装正式版更新。</p></div></div></section>`;
   return;
  }
  const [badgeText,badgeCls]=statusBadge(st);
  const canAutoSelf=Boolean(isDesktop&&st.can_self_update&&(st.install_mode==='mac-zip'||st.install_mode==='win-exe'));
  const showProgress=['downloading','verifying'].includes(st.state);
  let primaryBtn='';
  if(isDesktop&&st.state==='downloaded'){
   primaryBtn=`<button type="button" class="primary-btn" data-upd-install ${busyAction?'disabled':''}>🚀 立即更新并重启（${esc(st.latest_tag)}）</button>`;
  }else if(isDesktop&&showProgress){
   primaryBtn='<button type="button" class="ghost-btn" data-upd-cancel>⏹ 取消下载</button>';
  }else if(canAutoSelf&&(st.state==='available'||(st.state==='error'&&st.latest_tag))){
   const dlLabel=st.state==='error'?`🔄 重试下载 ${st.latest_tag}`:`⬇️ 立即下载并校验 ${st.latest_tag}`;
   primaryBtn=`<button type="button" class="primary-btn" data-upd-download ${busyAction?'disabled':''}>${esc(dlLabel)}</button>`;
  }
  const modeHint=isDesktop
   ?(st.self_update_block_reason==='readonly-volume'
    ?'检测到当前正从 DMG 镜像直接运行：请先把「墨屿」拖进「应用程序」文件夹后再打开，即可开启一键自动更新。'
    :(st.packaged
     ?'已开启桌面端官方更新通道：每次打开软件自动检查 GitHub 新版本，支持后台下载、SHA-256 指纹核对与一键替换重启，作品数据库和记忆中枢独立存放不受影响。'
     :'当前为本地开发启动模式，可自动检查 GitHub 版本；正式打包安装后支持一键原地替换重启。'))
   :'当前为本机浏览器运行模式，可随时点击检查 GitHub 最新版本；安装桌面版后可开启启动自动检查、后台下载与一键重启更新。';
  host.innerHTML=`<section class="studio-upd-card" aria-labelledby="studioAppUpdateHeading">
   <div class="studio-upd-card-head">
    <div>
     <div class="studio-upd-title-row">
      <h3 id="studioAppUpdateHeading">🔄 软件版本与自动更新</h3>
      <span class="studio-upd-ver-pill">当前 v${esc(st.current_version||'0.1.16')}</span>
      <span class="studio-upd-state-pill ${badgeCls}">${esc(badgeText)}</span>
     </div>
     <p class="studio-upd-desc">${esc(modeHint)}</p>
    </div>
   </div>
   ${isDesktop&&st.supported?`<div class="studio-upd-toggles">
    <label class="studio-upd-toggle"><input type="checkbox" data-upd-pref="auto_check_enabled" ${st.auto_check_enabled?'checked':''}><span>启动软件时自动检查 GitHub 更新（每 4 小时自动复查一次）</span></label>
    <label class="studio-upd-toggle"><input type="checkbox" data-upd-pref="auto_download_enabled" ${st.auto_download_enabled?'checked':''}><span>发现新版本时自动在后台下载并做 SHA-256 校验（完成后由你确认再重启）</span></label>
   </div>`:''}
   ${showProgress?`<div class="studio-upd-progress-wrap">
    <div class="studio-upd-bar"><div class="studio-upd-bar-fill" style="width:${Math.max(4,Math.min(100,Number(st.progress||0)))}%"></div></div>
    <small>${st.state==='verifying'?'正在校验安装包 SHA-256 指纹…':`已下载 ${fmtBytes(st.downloaded_bytes)}${st.total_bytes?` / ${fmtBytes(st.total_bytes)}`:''}（${st.progress||0}%）`}</small>
   </div>`:''}
   ${st.error?`<p class="form-error" style="margin:0">${esc(st.error)}</p>`:''}
   <div class="studio-upd-card-foot">
    <div class="studio-upd-actions">
     <button type="button" class="ghost-btn" data-upd-check ${busyAction||st.state==='checking'||showProgress?'disabled':''}>🔍 立即检查更新</button>
     ${primaryBtn}
     <button type="button" class="ghost-btn" data-upd-open>🌐 查看 GitHub 发布页</button>
    </div>
    <small class="studio-upd-meta">更新源：GitHub Releases${st.latest_tag?` · 最新 ${esc(st.latest_tag)}`:''} · 上次检查：${esc(fmtTime(st.checked_at))}</small>
   </div>
  </section>`;
  host.querySelector('[data-upd-check]')?.addEventListener('click',()=>void checkNow());
  host.querySelector('[data-upd-download]')?.addEventListener('click',()=>void changeDownload(false));
  host.querySelector('[data-upd-install]')?.addEventListener('click',()=>void installNow());
  host.querySelector('[data-upd-cancel]')?.addEventListener('click',()=>void changeDownload(true));
  host.querySelector('[data-upd-open]')?.addEventListener('click',()=>void openReleasePage());
  host.querySelectorAll('[data-upd-pref]').forEach(inp=>inp.addEventListener('change',()=>{
   void setPrefs(inp.dataset.updPref,Boolean(inp.checked));
  }));
 }

 function renderAll(){
  renderFloat();
  renderSettingsCard();
 }

 function init(){
  if(isDesktop){
   setTimeout(()=>void fetchStatus({silent:true}),1200);
   document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&status?.supported)void fetchStatus({silent:true});
   });
  }
 }

 return {init,fetchStatus,renderSettingsCard,checkNow};
})();

function authorRenderAppUpdateCard({refresh=false}={}){
 if(!MoyuStudioAppUpdater)return;
 if(refresh)return MoyuStudioAppUpdater.fetchStatus({silent:true});
 MoyuStudioAppUpdater.renderSettingsCard();
}
