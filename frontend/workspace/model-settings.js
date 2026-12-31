'use strict';

// 模型连接。

let authorSettingsSeq=0;

function authorInvalidateSettings(){
 authorAcceptSettings(null);authorSharedModelSummary=null;++authorSettingsSeq;
 authorStudioRoleRouting=null;authorRoleRoutingLoadedFor='';
 ++authorRoleRoutingSeq;
}

let authorSettingsDispose=null;
// 复用连接只更新发起操作的设置表。页面被替换后，表单和回调都可释放。
const authorSettingsReuse=new WeakMap();
const authorRoleSettingsReceivers=new WeakMap();
const authorStyleReceivers=new WeakMap();
const authorSettingsLimits=new WeakMap();

// 只在本窗口保留写作表单的改动和分工选项。不能保存连接弹窗、密钥、回执或旧页面对象。
const authorModelDrafts=new Map();
registerWorkspaceExitCheck('model-settings',()=>authorModelDrafts.size>0);
function authorModelDraftKey(section,owner,branch,hub){
 return JSON.stringify([section,owner,branch,hub]);
}
// 书架已确认删除此书。只清理它在各分支的设置稿，其他作品仍须提醒。
windowDrafts.onForget(pid=>{
 for(const key of authorModelDrafts.keys()){
  const [,owner]=JSON.parse(key);
  if(owner===pid)authorModelDrafts.delete(key);
 }
});
function authorConnectionSignature(item){
 return item?.verified===true?JSON.stringify([item.revision,item.provider,item.model,item.name]):'';
}

function authorQuotaLoadingStrip(withThinkingPreset=true){
 return `<section class="studio-quota-card is-compact-strip" role="status" aria-busy="true">
    <div class="studio-quota-strip-row"><span class="studio-quota-pill">正在读取模型用量…</span>
    </div>
    ${withThinkingPreset?'<div class="studio-quota-controls"><div class="studio-quota-strip-actions"><button type="button" class="ghost-btn" disabled>读取模型上限…</button></div></div>':''}
    <details class="studio-ai-activity-drawer" inert><summary>正在读取近期调用记录…</summary></details>
   </section>`;
}

function authorHubSettingsLabel(){
 const title=String(state?.project?.title||'').trim()||'当前作品';
 return `⚙️ 进入《${title}》配置文风与细项 →`;
}

registerWorkspaceView("settings",()=>{
 if(authorIsHubConnectionsMode()){
  const hasProjects=authorHubFallbackProjects().length>0;
  return `<div class="studio-hub-return-banner" data-hub-settings-banner><div><strong>全局模型连接与分工管理</strong><small>在此新增、测试并保存大模型连接，并直接为默认模型、正文主笔、大纲策划、编辑/主编/总编与灵感助手分配不同模型；新建作品会自动继承${hasProjects?'，保存后将同步到全部作品（保留各书专属文风）':''}。</small></div><div class="studio-hub-banner-actions">${hasProjects?`<button type="button" class="ghost-btn" data-hub-sync-all-models>🌐 同步模型与分工到全部作品</button><button type="button" class="ghost-btn" data-hub-open-full-settings>${esc(authorHubSettingsLabel())}</button>`:''}<button type="button" class="primary-btn" data-hub-return>← 返回项目启动大厅</button></div></div><div id="settingsHost"><div class="empty">正在读取模型连接…</div></div><div id="studioRoleRoutingHost"></div><div id="studioAppUpdateHost"></div>`;
 }
 return `${authorPageHead('模型与风格')}<div class="studio-settings-stack"><div id="studioSettingsQuotaHost">${backendOnline&&location.protocol!=='file:'?authorQuotaLoadingStrip():''}</div>
 <div id="settingsHost">
  <div class="settings-form-loading" role="status" aria-busy="true">
   <h3>模型配置</h3><p>正在读取设置…</p>
   <div aria-hidden="true"><i></i><i></i><i></i><i></i></div>
  </div>
 </div><div id="studioRoleRoutingHost"></div><section id="agentSettingsHost" class="agent-settings-section"></section><div id="studioVoiceHost"></div><div id="studioAppUpdateHost"></div></div>`;
});

function authorProbeIdentityStatus(probe){
 if(!probe)return '';
 if(['exact','mismatch','unreported'].includes(probe.identity_status))return probe.identity_status;
 if(probe.model_identity_match===true)return 'exact';
 if(probe.returned_model&&probe.model_identity_match===false)return 'mismatch';
 return probe.success===true&&!probe.returned_model?'unreported':'';
}

function authorProbeDescription(probe,model=''){
 if(!probe)return '';
 const requested=probe.requested_model||probe.model||model;
 const identity=requested?` · 请求 ${requested}${probe.returned_model?` · 回传 ${probe.returned_model}`:''}`:'';
 const time=probe.checked_at?` · ${probe.checked_at}`:'';
 if(probe.configuration_stale)return `本次检测已失效：检测期间设置发生变化，不能验证当前设置${identity}${time}`;
 if(authorProbeIdentityStatus(probe)==='mismatch')
  return `连接检测未通过：请求模型与服务回传名称不一致${identity}${time}。按服务回传名称重新选择并测试，或向服务商确认别名。`;
 if(probe.success&&authorProbeIdentityStatus(probe)==='unreported')
  return `连接可用，服务未回传模型名称，仅验证可调用${identity}${time}`;
 return probe.success?`最近默认模型实测成功（连接回复符合要求）${identity}${time}`:
  `最近连接检测未通过：${probe.error||'模型未返回符合要求的回复'}${identity}${time}`;
}

function authorBeginSettingsOperation(){
 invalidateModelStatus();
 return ++authorSettingsSeq;
}

// 主连接或分工回执会改变上方内容的高度。只在用户已经滚到下方、正在悬停或编辑下方表单时保持其位置。
function authorKeepSettingsPosition(){
 const anchor=document.querySelector('#agentSettingsHost');
 if(!anchor)return;
 const main=anchor.closest('#main');
 const top=anchor.getBoundingClientRect().top;
 const above=Math.max(0,main?.getBoundingClientRect().top||0);
 if(top>above&&!anchor.parentElement.querySelector(':is(#agentSettingsHost,#studioVoiceHost,#studioAppUpdateHost):is(:hover,:active,:focus-within)'))return;
 return ()=>{
  // 先让浏览器完成布局。只补偿实际剩余的位移，不改变焦点或代为触发点击。
  const delta=anchor.getBoundingClientRect().top-top;
  const scroller=main&&main.scrollHeight>main.clientHeight?main:document.scrollingElement;
  if(delta&&scroller)scroller.scrollTop=Math.round(scroller.scrollTop+delta);
 };
}

// 首读、重读、写入回执和复用都能替换当前表单。缺栏时不能用默认值覆盖书库。
function authorHasWritingSettings(settings,{allowLegacy=false,allowSeparateLibrary=false,prior}={}){
 const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
 if(!record(settings)||![settings.styles,settings.parameters,settings.task_parameters,settings.task_connections].every(record))return false;
 // 同一张表单已经启用连接版本检查时，缺失能力声明的回执不能让它退回旧格式。
 const guarded=settings.supports_writing_connection_revisions;
 if((prior?.supports_writing_connection_revisions===true||guarded!==undefined)&&guarded!==true)return false;
 const legacy=allowLegacy&&guarded===undefined&&settings.writing_revision===undefined;
 if(!legacy&&(typeof settings.writing_revision!=='string'||!/^[a-f0-9]{64}$/.test(settings.writing_revision)))return false;
 if(typeof settings.styles.tone!=='string'||typeof settings.styles.instructions!=='string'||
  typeof settings.default_connection_id!=='string'||!Number.isInteger(settings.daily_limit)||
  !Number.isInteger(settings.parameters.max_tokens))return false;
 if(!Object.values(settings.task_parameters).every(record)||
  !Object.values(settings.task_connections).every(id=>typeof id==='string'))return false;
 if(legacy&&allowSeparateLibrary&&settings.connections===undefined)return true;
 return Array.isArray(settings.connections)&&settings.connections.every(
  item=>record(item)&&typeof item.id==='string'&&item.id.length>0);
}

function authorRenderSettings(){
 const host=document.querySelector('#settingsHost');if(!host||!authorSettings)return;
 const restorePosition=authorKeepSettingsPosition();
 authorSettingsDispose?.();
 const s=authorSettings,owner=requestedProject,branch=state.branch_id||'main';
 let parameters=s.parameters||{},taskParameters=s.task_parameters||{};
 const styles=s.styles||{},taskConnections=s.task_connections||{};
 // 只对照本表单读到的版本。上限或默认连接的单项回执不能替其它栏确认新值。
 let writingBase=s;
 const acceptPartialBase=(next,includesDefault=false)=>{
  if(!authorHasWritingSettings(next,{prior:writingBase}))return;
  const untouched=source=>{
   const params={...source.parameters};delete params.max_tokens;
   return [source.styles,params,source.task_parameters,source.daily_limit,source.task_connections,
    includesDefault?null:source.default_connection_id];
  };
  if(MoyuSync.equal(untouched(writingBase),untouched(next)))writingBase=next;
 };
 const tasks=Object.entries(AI_TASK_NAMES),clearedTasks=new Set();
 let connections=Array.isArray(s.connections)?s.connections:[],legacy=!s.connection_workflow?
  (s.legacy||(s.base_url&&s.model?{base_url:s.base_url,model:s.model,api_key_configured:s.api_key_configured,
   api_protocol:s.api_protocol,output_token_parameter:s.output_token_parameter,include_usage:s.include_usage}:null)):null;
 let editingId=legacy?'legacy':'',sourceConnectionId='',editingKeyConfigured=!!legacy?.api_key_configured,editingBaseUrl=legacy?.base_url||'';
 let receipt=null,busy=false,disposed=false,deletionDialog=null,returnedModelCandidate='';
 let modelPicker=null;
 const frozenControls=new Map();
 const reasoningOptions=[['','服务默认'],['none','关闭（通用）'],['minimal','最少'],['low','较少'],['medium','适中'],
  ['high','较多'],['xhigh','充分'],['deepseek_disabled','关闭（DeepSeek）'],['deepseek_enabled','开启（DeepSeek）']];
 const reasoningValue=value=>value.thinking?.type?'deepseek_'+value.thinking.type:value.reasoning_effort||'';
 const reasoningSelect=(value,emptyLabel)=>reasoningOptions.map(([key,label])=>
  `<option value="${key}" ${reasoningValue(value)===key?'selected':''}>${key?label:emptyLabel}</option>`).join('');
 const aliases={chapter_analysis:'summary',semantic_review:'check'},aliasLabels={summary:'回顾',check:'检查'};
 const connectionIdentity=item=>authorProbeIdentityStatus(item.last_probe||item);
 const identityWarning='连接可用，服务未回传模型名称，仅验证可调用';
 const connLabel=item=>{
  const nm=String(item?.name||'').trim();
  const md=String(item?.model||'').trim();
  return nm&&md&&nm!==md?`${nm} · ${md}`:(md||nm||'原模型连接');
 };
 const connectionOptions=(selected='',empty='沿用默认模型')=>{
  const verified=connections.filter(item=>item.verified===true);
  const unavailable=selected&&!verified.some(item=>item.id===selected);
  const previous=unavailable&&connections.find(item=>item.id===selected);
  return `<option value="">${esc(empty)}</option>`+
   (unavailable?`<option value="${esc(selected)}" selected disabled>${esc(connLabel(previous))} · 连接失效，请重新测试或重新选择</option>`:'')+
   verified.map(item=>`<option value="${esc(item.id)}" ${selected===item.id?'selected':''}>${esc(connLabel(item))}${connectionIdentity(item)==='unreported'?' · 模型名称未回传':''}</option>`).join('');
 };
 host.innerHTML=`<section class="settings-connection-section" aria-labelledby="modelConnectionHeading">
 <div class="settings-section-heading"><h3 id="modelConnectionHeading">${authorIsHubConnectionsMode()?'模型连接':'模型配置'}</h3><div class="settings-library-tools"><span id="modelConnectionCount"></span>
 <button type="button" class="primary-btn" id="connectionAdd">新增模型</button></div></div>
 <p class="settings-legacy-note" ${legacy?'':'hidden'}>现有连接继续保留，完成测试登记后可选择用途。<button type="button" class="ghost-btn" id="connectionRegisterLegacy">登记现有模型</button></p>
 <div id="modelConnectionList" class="settings-connection-list"></div>
 <dialog id="connectionDialog" class="settings-connection-dialog" aria-labelledby="connectionEditorHeading">
 <form id="modelConnectionForm" class="settings-connection-form" autocomplete="off">
 <div class="settings-connection-form-heading"><h4 id="connectionEditorHeading">新增模型</h4>
 <button type="button" class="ghost-btn" id="connectionReset">清空重填</button></div>
 <div class="settings-fields">
 <label class="field-wide">服务商<select id="connectionProvider">${MoyuModelPicker.providers.map(item=>`<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('')}</select></label>
 <label>服务地址<input id="connectionBaseUrl" type="url" required value="${esc(legacy?.base_url||'')}" placeholder="https://example.com/v1"></label>
 <label>访问密钥<input id="connectionKey" type="password" autocomplete="new-password" value="" placeholder="${legacy?.api_key_configured?'已保存密钥，留空继续使用':'本机免密模型可留空'}"></label>
 <label>接入方式<select id="connectionApiProtocol"><option value="chat_completions" ${legacy?.api_protocol==='chat_completions'||!legacy?.api_protocol?'selected':''}>通用兼容（Chat）</option>
 <option value="responses" ${legacy?.api_protocol==='responses'?'selected':''}>Responses</option>
 <option value="anthropic_messages" ${legacy?.api_protocol==='anthropic_messages'?'selected':''}>Anthropic 原生（Messages）</option></select></label>
 <div class="field-wide studio-anthropic-hint"><button type="button" class="ghost-btn" id="connectionAnthropicQuick">✨ 一键填入 Anthropic (Claude) 原生地址与协议</button><small>适合直连 Claude 官方接口或原生 /v1/messages 网关</small></div>
 <label>显示名称（可选）<input id="connectionName" maxlength="100" value="" placeholder="留空时使用模型名称"></label>
 <div class="moyu-model-field"><label for="connectionModel">模型名称</label><div class="moyu-model-row"><div class="moyu-model-combobox">
 <input id="connectionModel" maxlength="200" required value="${esc(legacy?.model||'')}" placeholder="搜索、选择或手动填写模型名称" autocomplete="off" spellcheck="false" aria-describedby="connectionModelListStatus">
 <button type="button" class="ghost-btn" id="connectionModelToggle" aria-label="显示模型列表">选择模型</button>
 <div id="connectionModelList" class="moyu-model-options" hidden></div></div>
 <button type="button" class="ghost-btn" id="connectionFetchModels">获取模型列表</button></div>
 <p id="connectionModelListStatus" class="moyu-model-status" role="status" hidden></p></div></div>
 <details class="settings-transport"><summary>兼容设置</summary><div class="settings-fields">
 <label>自定义请求路径<input id="connectionRequestPath" maxlength="2048" placeholder="留空使用标准路径，例如 /v1/chat/completions"></label>
 <label>模型清单路径<input id="connectionModelsPath" maxlength="2048" placeholder="留空使用标准路径，例如 /custom/models"></label>
 <label class="field-wide">请求标识<input id="connectionUserAgent" maxlength="256" placeholder="留空使用 Moyu/1"></label></div>
 <div class="settings-compatibility"><div class="settings-fields">
 <label>输出长度参数<select id="connectionOutputTokenParameter"><option value="max_tokens" ${legacy?.output_token_parameter!=='max_completion_tokens'?'selected':''}>常规（max_tokens）</option>
 <option value="max_completion_tokens" ${legacy?.output_token_parameter==='max_completion_tokens'?'selected':''}>兼容（max_completion_tokens）</option></select></label>
 <label class="settings-checkbox"><input id="connectionIncludeUsage" type="checkbox" ${legacy?((legacy.include_usage===true)?'checked':''):'checked'}>请求流式用量统计</label></div></div></details>
 <dl class="settings-endpoints"><div><dt>模型请求</dt><dd id="connectionRequestEndpoint">填写服务地址后显示</dd></div>
 <div><dt>模型清单</dt><dd id="connectionModelsEndpoint">填写服务地址后显示</dd></div></dl>
 <p id="connectionSourceStatus" class="settings-source-status" role="status" hidden></p>
 <p id="connectionProbeStatus" class="settings-connection-status" role="status">${legacy?'现有配置尚未登记；测试并保存后可分配用途。':'尚未测试连接。'}</p>
 <button class="ghost-btn settings-returned-model-action" type="button" id="connectionUseReturnedModel" aria-describedby="connectionProbeStatus" hidden>使用回传名称</button>
 <p class="form-error" role="alert"></p><div class="settings-actions">
 <button class="ghost-btn" type="button" id="connectionCancel">取消</button>
 <button class="ghost-btn" type="button" id="connectionProbe">测试连接（调用模型）</button>
 <button class="ghost-btn" type="submit" id="connectionSave" disabled>仅保存</button>
 <button class="primary-btn" type="submit" id="connectionSaveDefault" disabled>保存并用于写作</button></div></form></dialog></section>
 <form id="modelSettings" class="settings-form"><div class="settings-section-heading"><h3>写作与风格</h3></div>
 <p id="modelRoutingEmpty" class="settings-routing-empty"></p><div class="settings-fields">
 <label>默认模型<select id="modelDefault">${connectionOptions(s.default_connection_id,'暂不设置默认模型')}</select></label>
 <label>创作风格<input id="modelTone" value="${esc(styles.tone||'')}" placeholder="例如：冷峻克制、多潜台词、强画面感、少说教"></label>
 <label class="field-wide">写作要求<textarea id="modelStyleInstructions" placeholder="例如：严禁 AI 总结句与空泛抒情，多用动作与对话推动冲突，每章结尾保留悬念钩子…">${escTextarea(styles.instructions||'')}</textarea></label>
 </div><details class="settings-more-parameters" id="modelAdvancedParameters"><summary>更多写作参数</summary><div class="settings-fields">
 <label>变化程度<input id="modelTemperature" type="number" min="0" max="2" step="any" value="${parameters.temperature??''}" placeholder="按用途默认"></label>
 <label>每次输出上限<input id="modelMaxTokens" type="number" min="1" max="128000" step="1" value="${parameters.max_tokens??3000}"></label>
 <label>模型思考程度<select id="modelReasoning">${reasoningSelect(parameters,'服务默认')}</select></label>
 <label>每日生成上限<input id="modelDailyLimit" type="number" min="0" max="100000" value="${s.daily_limit??50}"></label></div></details>
 <p id="modelProtocolWarning" class="settings-protocol-warning" role="status" hidden></p>
 <details class="settings-task-section" id="modelTaskSettings"><summary id="modelTaskHeading">高级：按 9 类细分任务单独微调参数（日常直接用下方「编辑部角色分工」即可）</summary>
 <div class="settings-task-table" role="table" aria-label="用途模型与参数"><div class="settings-task-header" role="row">
 <span role="columnheader">用途</span><span role="columnheader">模型</span><span role="columnheader">变化程度</span>
 <span role="columnheader">输出上限</span><span role="columnheader">思考程度</span><span role="columnheader" aria-label="清除用途参数"></span></div>
 ${tasks.map(([key,label])=>{
  const override=taskParameters[key]||{};
  return `<div class="settings-task-row" data-task-row="${key}" role="row"><strong role="rowheader">${label}</strong>
  <div role="cell" data-column-label="模型"><select data-task-model="${key}" aria-label="${label}模型">${connectionOptions(taskConnections[key])}</select></div>
  <div role="cell" data-column-label="变化程度"><input data-task-parameter="temperature" type="number" min="0" max="2" step="any" aria-label="${label}变化程度" value="${esc(override.temperature??'')}" placeholder="沿用全局"></div>
  <div role="cell" data-column-label="输出上限"><input data-task-parameter="max_tokens" type="number" min="1" max="128000" step="1" aria-label="${label}输出上限" value="${esc(override.max_tokens??'')}" placeholder="沿用全局"></div>
  <div role="cell" data-column-label="思考程度"><select data-task-parameter="reasoning" aria-label="${label}思考程度">${reasoningSelect(override,'沿用全局')}</select></div>
  <div role="cell"><button type="button" class="icon-btn settings-task-clear" data-task-clear="${key}" title="清除${label}用途参数" aria-label="清除${label}用途参数"><span aria-hidden="true">↺</span></button></div></div>`;
 }).join('')}</div></details>
 <p id="modelProbeStatus" class="modal-help"></p>
 <p class="form-error" role="alert"></p>
 <p class="settings-source-status" role="alert" data-style-reselect hidden>先前选中的模型连接已变化。请重新选择标记的默认模型或用途，也可清空选择或撤销修改。</p>
 <p class="settings-source-status" role="status" data-style-reloaded hidden>已重读书库设置，请核对保留的修改后再保存。</p>
 <p class="settings-source-status" role="status" data-style-readback hidden>设置已保存，正在读取作品。可继续填写，稍后再保存新修改。</p>
 <section data-style-review hidden aria-label="核对同栏设置">
 <p class="modal-help">上方保留了本窗输入。请核对下方的书库值，选择后仍需点击“保存设置”。</p>
 <div data-style-source class="ai-contract-preview" tabindex="0"></div>
 <div class="settings-actions"><button type="button" class="ghost-btn" data-use-library-style>采用书库值</button>
 <button type="button" class="ghost-btn" data-use-local-style>保留本窗值</button></div></section>
 <div class="settings-actions">
 <button class="ghost-btn" type="button" data-reload-style hidden>重读并保留修改</button>
 <button class="ghost-btn" type="button" data-discard-style hidden>撤销未保存的写作设置</button>
 <button class="primary-btn" type="submit">保存设置</button></div></form>`;
 const form=host.querySelector('#modelSettings'),connectionForm=host.querySelector('#modelConnectionForm');
 // 只跟踪写作设置中的改动，连接密钥位于另一个表单。
 const changed=new Set();
 const inHub=authorIsHubConnectionsMode();
 const styleKey=authorModelDraftKey('style',owner,branch,inHub);
 const discardStyle=form.querySelector('[data-discard-style]');
 const fields=new Map([...form.querySelectorAll('input,textarea,select')].map(field=>[
  field.id||field.closest('[data-task-row]').dataset.taskRow+':'+(field.dataset.taskParameter||'model'),field
 ]));
 const baseline=new Map([...fields.values()].map(field=>[field,field.value]));
 const reloadStyle=form.querySelector('[data-reload-style]');
 const review=form.querySelector('[data-style-review]');
 const overlaps=new Map();
 const renderReview=()=>{
  review.hidden=!overlaps.size;
  if(overlaps.size)reloadStyle.hidden=false;
  const rows=[];
  for(const field of overlaps.keys()){
   const title=field.getAttribute('aria-label')||field.closest('label')?.firstChild?.textContent||'设置';
   const value=baseline.get(field);
   const label=field.options&&Array.from(field.options).find(option=>option.value===value)?.textContent;
   rows.push(title+'（书库）\n'+(label||value||'空白'));
  }
  const text=rows.join('\n\n'),source=review.querySelector('[data-style-source]');
  if(source.textContent!==text){source.textContent=text;source.scrollTop=0}
 };
 // 只有看过同栏的书库值并明确选择后，才允许下一次保存。
 for(const button of review.querySelectorAll('button'))authorGuardButtonAction(button,()=>{
  const revision=writingBase.writing_revision,shown=review.querySelector('[data-style-source]').textContent;
  return ()=>form.isConnected&&revision===writingBase.writing_revision&&
   shown===review.querySelector('[data-style-source]').textContent;
 });
 const resolveReview=useBook=>{
  if(busy||disposed||!form.isConnected||!overlaps.size)return;
  if(useBook)for(const field of overlaps.keys()){
   field.value=baseline.get(field);changed.delete(field);
  }
  overlaps.clear();renderReview();form.querySelector('.form-error').textContent='';
  updateTaskHints();updateRoutingStatus();rememberStyle();
 };
 review.querySelector('[data-use-library-style]').onclick=()=>resolveReview(true);
 review.querySelector('[data-use-local-style]').onclick=()=>resolveReview(false);

 // 回填分工或连接列表时，不能把未保存的选择改记成同编号的新模型。
 const staleChoices=new Map();
 const holdChoice=(field,edit)=>{
  staleChoices.set(field,edit);changed.add(field);overlaps.delete(field);
  form.querySelector('[data-style-reselect]').hidden=false;
 };
 const releaseChoice=field=>{
  if(!staleChoices.delete(field))return;
  field.querySelector('[data-reselect-choice]')?.remove();
  form.querySelector('[data-style-reselect]').hidden=!staleChoices.size;
 };
 const linkSignature=(field,value)=>field.matches('#modelDefault,[data-task-model]')&&value?
  authorConnectionSignature(connections.find(item=>item.id===value)):'';
 // 与书库的值比较。仅仅点过字段、改回原值、打开高级选项都不算改动。
 function rememberStyle(discard=false){
  if(inHub||disposed||!form.isConnected)return;
  const edits=new Map();
  for(const [name,field] of fields){
   if(staleChoices.has(field)){edits.set(name,staleChoices.get(field));continue}
   const value=field.value,base=baseline.get(field);
   if(value!==base||field.validity.badInput){
    // 切页或再次重读也要记住尚未核对的旧值，不能把显示过的书库值当作已经接受。
    edits.set(name,{value,base:overlaps.get(field)??base,link:linkSignature(field,value)});
   }else if(overlaps.delete(field))renderReview();
  }
  // 清除用途还会清除表格不展示的附加参数。
  const clears=[...clearedTasks].filter(task=>Object.keys(taskParameters[task]||{}).some(
   key=>!['temperature','max_tokens','thinking','reasoning_effort'].includes(key)));
  discardStyle.hidden=!edits.size&&!clears.length;
  const clearBases=new Map(clears.map(task=>[task,taskParameters[task]]));
  const next={edits,clears,clearBases},prior=authorModelDrafts.get(styleKey);
  const pending=prior?.sending?prior:prior?.waiting;
  // 另一个字段被修改时，不能顺带放弃本栏等待中的原稿。只保留未再次编辑的栏。
  if(!discard&&pending){
   const held=new Map();
   for(const [name,edit] of pending.edits){
    const field=fields.get(name);
    if(field&&!changed.has(field)&&field.value!==edit.value)held.set(name,edit);
   }
   if(held.size)next.waiting={sending:pending.sending,edits:held};
  }
  if(discardStyle.hidden&&!next.waiting)authorModelDrafts.delete(styleKey);
  else authorModelDrafts.set(styleKey,next);
 }
 for(const type of ['input','change'])form.addEventListener(type,event=>{
  // WebKit 可能在禁用后才发出失焦的 change。不能用这次旧通知替换待确认的保存。
  if(event.target.disabled)return;
  if(!event.target.selectedOptions?.[0]?.hasAttribute('data-reselect-choice'))releaseChoice(event.target);
  changed.add(event.target);rememberStyle();
 });
 form.addEventListener('invalid',event=>{
  const details=event.target.closest('details');if(details)details.open=true;
 },true);
 const connectionDialog=host.querySelector('#connectionDialog');
 const connectionKey=connectionForm.querySelector('#connectionKey'),connectionStatus=connectionForm.querySelector('#connectionProbeStatus');
 const connectionSave=connectionForm.querySelector('#connectionSave');
 const connectionSaveDefault=connectionForm.querySelector('#connectionSaveDefault');
 const returnedModelButton=connectionForm.querySelector('#connectionUseReturnedModel');
 const fetchModelsButton=connectionForm.querySelector('#connectionFetchModels');
 const current=sequence=>!disposed&&owner===requestedProject&&branch===(state.branch_id||'main')&&
  sequence===authorSettingsSeq&&view==='settings'&&form.isConnected&&connectionForm.isConnected;
 authorSettingsDispose=()=>{
  disposed=true;receipt=null;connectionKey.value='';clearReturnedModel();modelPicker?.dispose();deletionDialog?.remove();
  if(connectionDialog.open)connectionDialog.close();
  authorSettingsDispose=null;
 };
 const draft=()=>{
  const value=id=>connectionForm.querySelector('#'+id).value.trim();
  return {id:editingId,source_connection_id:sourceConnectionId,provider:value('connectionProvider'),
   base_url:value('connectionBaseUrl'),model:value('connectionModel'),api_key:value('connectionKey'),
   api_protocol:value('connectionApiProtocol'),
   custom_request_path:value('connectionRequestPath'),models_path:value('connectionModelsPath'),user_agent:value('connectionUserAgent'),
   output_token_parameter:value('connectionOutputTokenParameter'),include_usage:connectionForm.querySelector('#connectionIncludeUsage').checked};
 };
 const discoverySnapshot=()=>{
  const submitted=draft(),body={base_url:submitted.base_url,api_protocol:submitted.api_protocol,
   provider:submitted.provider,custom_request_path:submitted.custom_request_path,models_path:submitted.models_path,user_agent:submitted.user_agent};
  const reusable=editingKeyConfigured&&MoyuModelPicker.sameService(submitted.base_url,editingBaseUrl);
  if(submitted.id)body.id=submitted.id;
  if(submitted.source_connection_id)body.source_connection_id=submitted.source_connection_id;
  if(submitted.api_key||!reusable)body.api_key=submitted.api_key;
  const result=MoyuModelPicker.connection(body,reusable);
  return editingKeyConfigured&&!reusable&&!submitted.api_key?
   {...result,ready:false,hint:'服务地址已变更，请重新填写该服务的密钥。'}:result;
 };
 modelPicker=MoyuModelPicker.mount({
  input:connectionForm.querySelector('#connectionModel'),list:connectionForm.querySelector('#connectionModelList'),
  toggle:connectionForm.querySelector('#connectionModelToggle'),refresh:fetchModelsButton,
  status:connectionForm.querySelector('#connectionModelListStatus'),snapshot:discoverySnapshot,
  current:()=>connectionDialog.open&&current(authorSettingsSeq),
  request:async(body,signal)=>{
   const response=await fetch('/api/ai/connections/models',{method:'POST',headers:{
    'Content-Type':'application/json','X-Moyu-Project':owner,'X-Moyu-Branch':branch},body:JSON.stringify(body),signal});
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(result.error||`服务暂时没有返回模型列表（${response.status}）`);
   return result;
  },
 });
 const updateConnectionProtocol=()=>{
  const proto=connectionForm.querySelector('#connectionApiProtocol').value;
  connectionForm.querySelector('.settings-compatibility').hidden=proto==='responses'||proto==='anthropic_messages';
  const endpoints=MoyuModelPicker.endpoints(draft());
  connectionForm.querySelector('#connectionRequestEndpoint').textContent=endpoints?.request||'请填写有效的服务地址与路径';
  connectionForm.querySelector('#connectionModelsEndpoint').textContent=endpoints?.models||'请填写有效的服务地址与路径';
 };
 const sameReceipt=()=>!!receipt&&receipt.tuple===JSON.stringify(draft());
 const updateSaveButton=()=>{
  connectionSave.disabled=busy||!sameReceipt();connectionSaveDefault.disabled=connectionSave.disabled;
 };
 const clearReturnedModel=()=>{returnedModelCandidate='';returnedModelButton.hidden=true};
 const invalidateProbe=event=>{
  if(['connectionBaseUrl','connectionKey','connectionApiProtocol','connectionRequestPath','connectionModelsPath','connectionUserAgent'].includes(event?.target?.id)){
   updateConnectionProtocol();modelPicker.changed();
  }
  clearReturnedModel();receipt=null;updateSaveButton();connectionForm.querySelector('.form-error').textContent='';
  connectionStatus.textContent='连接信息已修改，需要重新测试。';
  connectionStatus.dataset.state='untested';delete connectionStatus.dataset.identity;
 };
 const updateRoutingStatus=()=>{
  const active=connections.find(item=>item.id===authorSettings.default_connection_id&&item.verified===true);
  form.querySelector('#modelProbeStatus').textContent=active?`已保存的默认模型：${connLabel(active)}（${connectionIdentity(active)==='unreported'?identityWarning:'已通过连接测试'}）`:
   authorSettings.default_connection_id?'已保存的默认模型连接失效，请重新测试或重新选择。':
   legacy?'现有配置继续生效，完成登记后可分配用途。':'尚未分配默认模型。';
 };
 const renderLibrary=()=>{
  host.querySelector('.settings-legacy-note').hidden=!legacy;
  host.querySelector('#modelConnectionCount').textContent=`${connections.filter(item=>item.verified===true).length} 个可用模型`;
  host.querySelector('#modelConnectionList').innerHTML=connections.length?connections.map(item=>{
   const uses=tasks.filter(([key])=>authorSettings.task_connections?.[key]===item.id).map(([,label])=>label);
   if(authorSettings.default_connection_id===item.id)uses.unshift('默认');
   const unreported=item.verified===true&&connectionIdentity(item)==='unreported';
   const provider=MoyuModelPicker.providers.find(provider=>provider.id===(item.provider||'openai_compatible'))?.label||'自定义兼容服务';
   const itemCaps=typeof MoyuStudioModelCapabilities!=='undefined'?MoyuStudioModelCapabilities.resolve(item.model,item.base_url,item.capabilities):null;
   const capPill=itemCaps?.known?`<span class="studio-cap-pill">${esc(itemCaps.contextLabel?`${itemCaps.contextLabel} 上下文`:'')}${itemCaps.contextLabel&&itemCaps.outputLabel?' · ':''}${esc(itemCaps.outputLabel?`${itemCaps.outputLabel} 最大输出`:'')}</span>`:'';
   return `<article class="settings-connection-row" data-model-connection="${esc(item.id)}"><div class="settings-connection-info">
   <strong>${esc(item.name||item.model)}<span class="settings-connection-state" data-verified="${item.verified===true}" data-identity="${unreported?'unreported':''}">${item.verified===true?(unreported?'连接可用，名称未核实':'已测试并保存'):'待重新验证'}</span>${capPill}</strong>
   <span>${esc(item.model)} · ${esc(provider)} · ${item.api_protocol==='responses'?'Responses':item.api_protocol==='anthropic_messages'?'Anthropic 原生':'Chat'}</span><small>${esc(item.base_url)}</small>${unreported?`<small class="settings-connection-identity-warning">${identityWarning}</small>`:''}${uses.length?`<small>已用于：${esc(uses.join('、'))}</small>`:''}</div>
   <div class="settings-connection-actions"><button type="button" class="ghost-btn" data-connection-edit="${esc(item.id)}" ${busy?'disabled':''}>编辑</button>
   <button type="button" class="ghost-btn" data-connection-copy="${esc(item.id)}" ${busy?'disabled':''}>添加同服务模型</button>
   <button type="button" class="ghost-btn" data-connection-delete="${esc(item.id)}" ${busy?'disabled':''}>删除</button></div></article>`;
  }).join(''):'<p class="settings-library-empty">还没有模型。新增连接，测试通过后即可开始写作。</p>';
  host.querySelectorAll('[data-connection-edit]').forEach(button=>button.onclick=()=>{
   if(busy)return;
   const item=connections.find(row=>row.id===button.dataset.connectionEdit);if(!item)return;
   openConnection(item.id,item);
  });
  host.querySelectorAll('[data-connection-copy]').forEach(button=>button.onclick=()=>{
   if(busy)return;
   const item=connections.find(row=>row.id===button.dataset.connectionCopy);if(!item)return;
   openConnection('',item,{source:item.id});
  });
  host.querySelectorAll('[data-connection-delete]').forEach(button=>button.onclick=()=>{
   if(busy||disposed)return;
   const item=connections.find(row=>row.id===button.dataset.connectionDelete);if(!item)return;
   deletionDialog=authorForm('删除模型连接',`<p class="modal-help">删除“${esc(item.name||item.model)}”的连接记录，作品内容继续保留。正在使用的连接不能删除。</p>
    <label class="confirmation-check"><input type="checkbox" required>确认删除这条模型连接</label>`,async()=>{
    const sequence=authorBeginSettingsOperation();
    if(!current(sequence))throw new Error('设置页面已更新，请重新打开设置');
    receipt=null;setBusy(true);
    try{
     const result=await durableOperation('/api/ai/connections/'+encodeURIComponent(item.id),'DELETE',{},()=>current(sequence));
     if(!current(sequence))return;
     updateLibrary(result.settings,connections.filter(row=>row.id!==item.id));
     if(editingId===item.id)fillConnection('',{});
     window.dispatchEvent(new CustomEvent('moyu:main-settings-changed',{detail:{projectId:owner,branchId:branch}}));
     toast('模型连接已删除');
    }finally{setBusy(false)}
   },'删除连接');
  });
 };
 const refreshConnectionOptions=()=>{
  const verified=connections.some(item=>item.verified===true);
  for(const select of form.querySelectorAll('#modelDefault,[data-task-model]')){
   const pending=staleChoices.has(select);
   const selected=pending?baseline.get(select):select.value;
   select.innerHTML=connectionOptions(selected,select.id==='modelDefault'?'暂不设置默认模型':'沿用默认模型');
   if(pending){
    const option=document.createElement('option');
    option.disabled=true;option.dataset.reselectChoice='';option.textContent='连接已变化，请重新选择';
    select.append(option);option.selected=true;
   }
   select.disabled=busy||(!verified&&!selected&&!pending);
  }
  const empty=form.querySelector('#modelRoutingEmpty');empty.hidden=verified;
  empty.textContent=legacy?'现有模型尚未登记。先测试并保存连接，再选择默认模型。':
   connections.length?'现有模型连接均待重新验证，请重新测试或调整已有用途分配。':'模型库为空，暂无可分配的模型。';
  updateTaskHints();updateRoutingStatus();
 };
 const updateLibrary=(settings,fallback=connections,retestedId)=>{
  if(!authorHasWritingSettings(settings,{allowLegacy:!writingBase.writing_revision,prior:writingBase}))settings=null;
  if(settings)authorAcceptSettings(settings);
  connections=Array.isArray(settings?.connections)?settings.connections:fallback;
  const edits=authorModelDrafts.get(styleKey)?.edits;
  if(edits)for(const [name,edit] of edits){
   const field=fields.get(name);
   if(!edit.link||field?.value!==edit.value||edit.value===retestedId)continue;
   if(edit.link!==linkSignature(field,edit.value))holdChoice(field,edit);
  }
  if(settings)legacy=!settings.connection_workflow?(settings.legacy||(settings.base_url&&settings.model?
   {base_url:settings.base_url,model:settings.model,api_key_configured:settings.api_key_configured,
    api_protocol:settings.api_protocol,output_token_parameter:settings.output_token_parameter,include_usage:settings.include_usage}:null)):null;
  renderLibrary();refreshConnectionOptions();
  if(retestedId&&edits)rememberStyle();
 };
 const fillConnection=(id,item,{discover=true,source=''}={})=>{
  clearReturnedModel();editingId=id;sourceConnectionId=source;editingKeyConfigured=!!item.api_key_configured;editingBaseUrl=item.base_url||'';receipt=null;connectionKey.value='';
  connectionForm.querySelector('#connectionProvider').value=item.provider||'openai_compatible';
  connectionForm.querySelector('#connectionName').value=source?'':item.name||'';
  connectionForm.querySelector('#connectionBaseUrl').value=item.base_url||'';
  connectionForm.querySelector('#connectionModel').value=source?'':item.model||'';
  connectionForm.querySelector('#connectionApiProtocol').value=['responses','anthropic_messages'].includes(item.api_protocol)?item.api_protocol:'chat_completions';
  connectionForm.querySelector('#connectionRequestPath').value=item.custom_request_path||'';
  connectionForm.querySelector('#connectionModelsPath').value=item.models_path||'';
  connectionForm.querySelector('#connectionUserAgent').value=item.user_agent||'';
  connectionForm.querySelector('.settings-transport').open=!!(item.custom_request_path||item.models_path||item.user_agent);
  connectionForm.querySelector('#connectionOutputTokenParameter').value=
   item.output_token_parameter==='max_completion_tokens'?'max_completion_tokens':'max_tokens';
  connectionForm.querySelector('#connectionIncludeUsage').checked=(!id&&!source&&item.include_usage===undefined)?true:(item.include_usage===true);
  connectionKey.placeholder=editingKeyConfigured?'已保存密钥，留空继续使用':'本机免密模型可留空';
  connectionForm.querySelector('#connectionEditorHeading').textContent=source?'添加同服务模型':id==='legacy'?'登记现有模型':id?'编辑模型连接':'新增模型';
  const sourceStatus=connectionForm.querySelector('#connectionSourceStatus');
  sourceStatus.hidden=!source;
  sourceStatus.textContent=source?'沿用这条连接保存在本机的密钥，请选择另一个模型并重新测试。':'';
  connectionForm.querySelector('.form-error').textContent='';
  connectionStatus.textContent=id?'编辑后需要重新测试并保存。':'尚未测试连接。';
  connectionStatus.dataset.state='untested';delete connectionStatus.dataset.identity;updateSaveButton();
  updateConnectionProtocol();modelPicker.changed({suppress:!discover,reset:true});
 };
 const openConnection=(id,item,options={})=>{
  fillConnection(id,item,options);
  if(!connectionDialog.open)connectionDialog.showModal();
  modelPicker.setDisabled(false);modelPicker.changed();
  connectionForm.querySelector(options.source?'#connectionModel':'#connectionProvider').focus();
 };
 const closeConnection=()=>{
  if(busy)return;
  modelPicker.setDisabled(true,{clear:true});
  if(connectionDialog.open)connectionDialog.close();
  fillConnection('',{},{discover:false});
 };
 const setBusy=value=>{
  modelPicker.setDisabled(value);
  busy=value;host.setAttribute('aria-busy',String(value));
  if(value){
   for(const control of host.querySelectorAll('input,textarea,select,button')){
    if(!frozenControls.has(control))frozenControls.set(control,control.disabled);
    control.disabled=true;
   }
  }else{
   for(const [control,disabled] of frozenControls)control.disabled=disabled;
   frozenControls.clear();
   if(!disposed){renderLibrary();refreshConnectionOptions();updateSaveButton();modelPicker.setDisabled(!connectionDialog.open)}
  }
 };
 const setNumber=(target,name,value)=>{
  if(value.trim()==='')delete target[name];else target[name]=Number(value);
 };
 const setReasoning=(target,value)=>{
  delete target.thinking;delete target.reasoning_effort;
  if(value.startsWith('deepseek_'))target.thinking={type:value.slice('deepseek_'.length)};
  else if(value)target.reasoning_effort=value;
 };
 const rowParameters=row=>{
  const task=row.dataset.taskRow,next=clearedTasks.has(task)?{}:{...taskParameters[task]};
  for(const name of ['temperature','max_tokens'])setNumber(next,name,row.querySelector(`[data-task-parameter="${name}"]`).value);
  setReasoning(next,row.querySelector('[data-task-parameter="reasoning"]').value);return next;
 };
 const updateProtocolHints=()=>{
  const defaultId=form.querySelector('#modelDefault').value;
  const protocol=id=>(connections.find(item=>item.id===id)||(id?'':legacy))?.api_protocol||'chat_completions';
  const defaultResponses=protocol(defaultId)==='responses',warnings=[];
  const globalThinking=form.querySelector('#modelReasoning');
  const globalLength=form.querySelector('#modelMaxTokens');
  const markThinking=(control,responses,label,value=control.value)=>{
   for(const option of control.options)if(option.value.startsWith('deepseek_'))
    option.hidden=responses&&option.value!==control.value;
   const invalid=responses&&value.startsWith('deepseek_');
   control.setCustomValidity(invalid?'Responses 不支持 DeepSeek 专用思考设置，请选择通用思考程度。':'');
   if(invalid)warnings.push(`${label}仍使用 DeepSeek 专用思考设置，请调整后保存。`);
  };
  const markLength=(control,responses,label,effective=control.value)=>{
   control.min=responses?'16':'1';
   const invalid=responses&&effective!==''&&Number(effective)<16;
   control.setCustomValidity(invalid?'Responses 的有效输出上限至少为 16；请调整该用途或它沿用的设置。':'');
   if(invalid)warnings.push(`${label}的 Responses ${control.value?'':'沿用'}输出上限至少为 16。`);
  };
  markThinking(globalThinking,defaultResponses,'默认模型');
  markLength(globalLength,defaultResponses,'默认模型');
  for(const row of form.querySelectorAll('[data-task-row]')){
   const task=row.dataset.taskRow,alias=aliases[task];
   const assigned=row.querySelector('[data-task-model]').value;
   const inheritedId=alias?form.querySelector(`[data-task-model="${alias}"]`)?.value:'';
   const responses=protocol(assigned||inheritedId||defaultId)==='responses';
   const control=row.querySelector('[data-task-parameter="reasoning"]');
   const inheritsAlias=alias&&!Object.keys(rowParameters(row)).length;
   const aliasThinking=inheritsAlias?form.querySelector(`[data-task-row="${alias}"] [data-task-parameter="reasoning"]`)?.value:'';
   const aliasLength=inheritsAlias?form.querySelector(`[data-task-row="${alias}"] [data-task-parameter="max_tokens"]`)?.value:'';
   markThinking(control,responses,AI_TASK_NAMES[task],control.value||aliasThinking||globalThinking.value);
   const length=row.querySelector('[data-task-parameter="max_tokens"]');
   markLength(length,responses,AI_TASK_NAMES[task],length.value||aliasLength||globalLength.value);
  }
  const warning=form.querySelector('#modelProtocolWarning');
  warning.hidden=!warnings.length;warning.textContent=warnings.join(' ');
 };
 const updateTaskHints=()=>{
  const rows=[...form.querySelectorAll('[data-task-row]')];
  const overrides=Object.fromEntries(rows.map(row=>[row.dataset.taskRow,rowParameters(row)]));
  for(const row of rows){
   const task=row.dataset.taskRow,alias=aliases[task];
   const inherited=alias&&!Object.keys(overrides[task]).length&&Object.keys(overrides[alias]).length;
   const hint=inherited?'沿用'+aliasLabels[alias]:'沿用全局';
   const title=alias?`未单设时沿用${AI_TASK_NAMES[alias]}用途；单设后空项沿用全局`:'留空沿用全局设置';
   row.querySelectorAll('[data-task-parameter]').forEach(control=>{
    control.title=title;
    if(control.tagName==='SELECT')control.options[0].textContent=hint;else control.placeholder=hint;
   });
   if(alias)row.querySelector('[data-task-model]').options[0].textContent=
    form.querySelector(`[data-task-model="${alias}"]`).value?'沿用'+aliasLabels[alias]+'模型':'沿用默认模型';
  }
  updateProtocolHints();
 };
 form.querySelectorAll('[data-task-clear]').forEach(button=>button.onclick=()=>{
  const row=button.closest('[data-task-row]');clearedTasks.add(button.dataset.taskClear);
  row.querySelectorAll('[data-task-parameter]').forEach(control=>control.value='');
  updateTaskHints();rememberStyle();
 });
 form.querySelectorAll('[data-task-parameter],[data-task-model],#modelDefault,#modelReasoning,#modelMaxTokens').forEach(control=>{
  control.addEventListener('input',updateTaskHints);control.addEventListener('change',updateTaskHints);
 });
 form.querySelector('#modelDefault')?.addEventListener('change',()=>{
  const picked=connections.find(item=>item.id===form.querySelector('#modelDefault').value);
  if(!picked||typeof MoyuStudioModelCapabilities==='undefined')return;
  const caps=MoyuStudioModelCapabilities.resolve(picked.model,picked.base_url,picked.capabilities);
  const maxInput=form.querySelector('#modelMaxTokens');
  if(caps.known&&caps.maxOutputTokens&&maxInput&&!changed.has(maxInput)&&
    Number(maxInput.value)===3000&&authorSettings?.can_auto_set_max_tokens===true){
   maxInput.value=String(caps.maxOutputTokens);
   updateTaskHints();
   toast(`已根据 ${picked.model} 最大能力（${caps.contextLabel||'长'}上下文）自动填入 ${caps.maxOutputTokens.toLocaleString()} 输出上限`);
  }
 });
 // 复用时保留已修改、手动清空和正在输入的字段。
 const fillUntouched=(field,value)=>{
  const next=String(value??'').replace(/\r\n?/g,'\n');
  const old=baseline.get(field);
  baseline.set(field,next);
  if(field.selectedOptions?.[0]?.hasAttribute('data-reselect-choice'))return;
  if(!changed.has(field)&&document.activeElement!==field)field.value=next;
  else if(old!==next&&field.value!==next&&!overlaps.has(field))overlaps.set(field,old);
 };
 const receiveSharedSettings=settings=>{
  if(!authorHasWritingSettings(settings,{allowLegacy:!writingBase.writing_revision,prior:writingBase})){
   form.querySelector('.form-error').textContent='未取得完整的写作设置，已保留当前表单。请重新读取并核对。';
   reloadStyle.hidden=false;
   return false;
  }
  writingBase=settings;
  for(const task of clearedTasks){
   if(MoyuSync.equal(taskParameters[task],settings.task_parameters?.[task]))continue;
   clearedTasks.delete(task);
   form.querySelector('.form-error').textContent='用途参数已变化，已保留书库附加参数。要清除请再次选择。';
  }
  parameters=settings.parameters||{};
  taskParameters=settings.task_parameters||{};
  updateLibrary(settings);
  const values={
   modelDefault:settings.default_connection_id,modelTone:settings.styles?.tone,
   modelStyleInstructions:settings.styles?.instructions,modelTemperature:parameters.temperature,
   modelMaxTokens:parameters.max_tokens??3000,modelReasoning:reasoningValue(parameters),
   modelDailyLimit:settings.daily_limit??50
  };
  for(const [id,value] of Object.entries(values))fillUntouched(form.querySelector('#'+id),value);
  for(const row of form.querySelectorAll('[data-task-row]')){
   const task=row.dataset.taskRow;
   fillUntouched(row.querySelector('[data-task-model]'),settings.task_connections?.[task]);
   if(clearedTasks.has(task))continue;
   const next=taskParameters[task]||{};
   for(const field of row.querySelectorAll('[data-task-parameter]')){
    const name=field.dataset.taskParameter;
    fillUntouched(field,name==='reasoning'?reasoningValue(next):next[name]);
   }
  }
  updateTaskHints();rememberStyle();renderReview();
  return true;
 };
 const priorStyle=authorModelDrafts.get(styleKey);
 const markStyleSaved=()=>{
  changed.clear();clearedTasks.clear();overlaps.clear();renderReview();discardStyle.hidden=true;
  for(const field of fields.values())baseline.set(field,field.value);
 };
 // 等待回执时先显示书库的新值，原稿随本次提交保留。失败才重放，成功不覆盖新值。
 const restoreStyle=draft=>{
  for(const task of draft.clears){
   if(MoyuSync.equal(draft.clearBases?.get(task),taskParameters[task]))clearedTasks.add(task);
   else form.querySelector('.form-error').textContent='用途参数已变化，已保留书库附加参数。要清除请再次选择。';
  }
  for(const [name,{value,base,link}] of draft.edits){
   const field=fields.get(name);
   if(!field||(draft.sending&&field.value!==base))continue;
   if(link&&link!==linkSignature(field,value)){
    holdChoice(field,{value,base,link});continue;
   }
   if(field.value===value)continue;
   if(field.value!==base){
    overlaps.set(field,base);
    form.querySelector('.form-error').textContent='书库设置也有改动。请核对同一栏的两份内容。';
   }
   field.value=value;changed.add(field);
  }
  if(!draft.sending)rememberStyle();
  renderReview();
 };
 if(priorStyle){
  const pending=priorStyle.sending||priorStyle.waiting?.sending;
  restoreStyle(priorStyle);
  if(pending)authorStyleReceivers.set(form,(ticket,saved,draft)=>{
   if(disposed||!form.isConnected||ticket!==pending)return;
   if(saved)markStyleSaved();
   else {restoreStyle(draft);updateTaskHints();updateRoutingStatus()}
  });
 }
 discardStyle.onclick=()=>{
  if(busy||disposed||!form.isConnected)return;
  for(const field of staleChoices.keys())releaseChoice(field);
  for(const [field,value] of baseline)field.value=value;
  changed.clear();clearedTasks.clear();overlaps.clear();renderReview();form.querySelector('.form-error').textContent='';
  updateTaskHints();updateRoutingStatus();rememberStyle(true);
 };
 // 点击上限时记录当前输入。回执只更新发起操作的表单，不能覆盖等候时新填的数值。
 const limit=fields.get('modelMaxTokens');
 authorSettingsLimits.set(limit,()=>{
  const before=limit.value;
  return (value,settings)=>{
   if(disposed||!limit.isConnected)return;
   acceptPartialBase(settings);
   baseline.set(limit,String(value));
   if(limit.value===before){limit.value=String(value);changed.add(limit);updateTaskHints()}
   rememberStyle();
  };
 });
 // 分工确认后复用当前表单，正在编辑的设置与连接弹窗保持原样。
 authorRoleSettingsReceivers.set(form,settings=>{
  if(busy||disposed||!form.isConnected||connectionDialog.open)return;
  const keep=authorKeepSettingsPosition();
  receiveSharedSettings(settings);
  keep?.();
 });
 authorSettingsReuse.set(form,async()=>{
  if(busy||disposed||!form.isConnected||connectionDialog.open||authorSettings?.configured||
    aiStatus.readState||authorAIModelConfigured())return false;
  // 复用期间允许继续编辑风格和参数，暂缓同一份设置的其他写入。
  const sequence=authorBeginSettingsOperation();
  const actions=host.querySelectorAll('.settings-connection-section button:not(:disabled),#modelSettings [type="submit"]:not(:disabled)');
  busy=true;
  for(const action of actions)action.disabled=true;
  try{
   const res=await authorSyncSharedModelsToProject({targetProjectId:owner,overwrite:false,silent:false});
   if(!current(sequence)||!res?.synced||!res.settings)return false;
   if(!receiveSharedSettings(res.settings))return false;
   if(changed.size||clearedTasks.size)toast('已复用模型。保留了本页修改，确认后请保存设置。');
   return true;
  }finally{
   busy=false;
   for(const action of actions)action.disabled=false;
   if(current(sequence)){renderLibrary();refreshConnectionOptions()}
  }
 });
 const payload=()=>{
  const value=id=>form.querySelector('#'+id).value;
  const nextConnections={};form.querySelectorAll('[data-task-model]').forEach(select=>{
   if(select.value)nextConnections[select.dataset.taskModel]=select.value;
  });
  const nextTaskParameters={...taskParameters};
  form.querySelectorAll('[data-task-row]').forEach(row=>{
   const task=row.dataset.taskRow,next=rowParameters(row);
   if(Object.keys(next).length)nextTaskParameters[task]=next;else delete nextTaskParameters[task];
  });
  const result={default_connection_id:value('modelDefault'),task_connections:nextConnections,
   expected_writing_revision:writingBase.writing_revision,
   styles:{tone:value('modelTone'),instructions:value('modelStyleInstructions')},
   parameters:{...parameters},task_parameters:nextTaskParameters,daily_limit:Number(value('modelDailyLimit'))};
  // 连接可沿用编号换成另一模型。仅比较本表单选中的连接，未选中的变动不拦截保存。
  if(writingBase.supports_writing_connection_revisions===true&&writingBase.writing_revision){
   const ids=new Set([result.default_connection_id,...Object.values(nextConnections)].filter(Boolean));
   result.expected_connection_revisions=Object.fromEntries(Array.from(ids,id=>{
    const revision=connections.find(item=>item?.id===id)?.revision;
    if(!Number.isSafeInteger(revision)||revision<0)throw new Error('所选模型连接缺少版本，请重新读取后核对。');
    return [id,revision];
   }));
  }
  setNumber(result.parameters,'temperature',value('modelTemperature'));
  setNumber(result.parameters,'max_tokens',value('modelMaxTokens'));
  setReasoning(result.parameters,value('modelReasoning'));return result;
 };
 const settingsTimedOut=error=>error.name==='TimeoutError'||error.name==='AbortError';
 const saveSettings=async sequence=>{
  const stillHere=authorReadStillCurrent();
  if(!current(sequence))
   throw new Error('设置页面已更新，请重新打开设置');
  const submitted=authorModelDrafts.get(styleKey);
  const ticket=Symbol();
  if(submitted)submitted.sending=ticket;
  const settleStyle=saved=>{
   const latest=authorModelDrafts.get(styleKey);
   if(latest===submitted){
    if(saved){
     authorModelDrafts.delete(styleKey);
     if(current(sequence))markStyleSaved();
    }else if(submitted)delete submitted.sending;
   }else if(latest?.waiting?.sending===ticket){
    // 原稿仍在等待，但另栏已有新输入。仅合并本次未保存的字段。
    if(!saved)for(const [name,edit] of latest.waiting.edits)latest.edits.set(name,edit);
    delete latest.waiting;
    if(saved){
     if(!latest.edits.size&&!latest.clears.length)authorModelDrafts.delete(styleKey);
     return;
    }
   }else return;
   if(submitted)authorStyleReceivers.get(document.querySelector('#modelSettings'))?.(ticket,saved,latest);
  };
  // 服务已确认设置时立即更新底稿。后续状态查询失败或被打断都不应恢复旧草稿。
  const readback=form.querySelector('[data-style-readback]');
  let confirmed=false,editTimer,readError;
  const acceptStyle=reply=>{
   const accepted=reply.settings||reply;
   const complete=authorHasWritingSettings(accepted,{prior:writingBase});
   if(!complete&&(writingBase.writing_revision||!authorHasWritingSettings(accepted,{allowLegacy:true,prior:writingBase})))
    throw new Error('未收到完整的写作设置，请重新读取核对。');
   confirmed=true;settleStyle(true);
   if(!current(sequence))return;
   authorAcceptSettings(accepted);
   const modelKey=accepted.default_connection_id||accepted.model||aiStatus?.model||'';
   try{localStorage.setItem('moyu:auto-cap-synced:'+owner+':'+modelKey,'manual')}catch{}
   if(!complete)return;
   writingBase=accepted;parameters=accepted.parameters;taskParameters=accepted.task_parameters;
   // 保留保存及连接操作的锁。拿到版本后，作品回读较慢时只恢复原本可编辑的输入框。
   editTimer=setTimeout(()=>{
    if(!current(sequence)||!authorBackgroundReadsAllowed())return;
    readback.hidden=false;
    for(const field of fields.values()){
     if(field.matches('input,textarea')&&frozenControls.get(field)===false)field.disabled=false;
    }
   },600);
  };
  try{
   await durableOperation('/api/ai/settings','PUT',payload(),()=>current(sequence),acceptStyle);
  }catch(error){
   if(!confirmed){settleStyle(false);throw error}
   readError=new Error(settingsTimedOut(error)?'上次设置已保存，读取作品超时。请稍后重试。':
    '上次设置已保存，但作品读取失败。'+error.message);
  }finally{
   clearTimeout(editTimer);readback.hidden=true;
  }
  if(!current(sequence)||!stillHere()){
   if(readError)throw readError;
   return false;
  }
  void loadAIStatus().catch(()=>{
   if(stillHere()&&sequence===authorSettingsSeq&&owner===requestedProject)toast('设置已保存，模型状态暂时无法读取');
  });
  window.dispatchEvent(new CustomEvent('moyu:main-settings-changed',
   {detail:{projectId:owner,branchId:state.branch_id||'main'}}));
  if(readError)throw readError;
  return true;
 };
 reloadStyle.onclick=async()=>{
  if(busy||disposed||!form.isConnected||connectionDialog.open)return;
  const stillHere=authorReadStillCurrent();
  const sequence=authorBeginSettingsOperation();setBusy(true);
  try{
   const signal=AbortSignal.timeout(30000);
   const data=await authorJSON('/api/ai/settings',{signal});
   // 读取响应正文中途超时，通用读取函数也可能只返回空对象。
   if(signal.aborted)throw signal.reason;
   if(!current(sequence)||!stillHere())return;
   const fresh=data?.settings;
   if(!authorHasWritingSettings(fresh,{allowLegacy:!writingBase.writing_revision,prior:writingBase}))throw new Error('未取得完整的写作设置，请重试。');
   // 当前窗口的手改仍在 authorModelDrafts，重读后只重放这些栏，绝不自动提交。
   authorAcceptSettings(fresh);authorRenderSettings();
   const note=host.querySelector('[data-style-reloaded]');
   if(note&&!host.querySelector('[data-style-review]:not([hidden]),#modelSettings .form-error:not(:empty)'))note.hidden=false;
  }catch(error){if(current(sequence))form.querySelector('.form-error').textContent=
   settingsTimedOut(error)?'重读设置超时，已保留本窗修改。请重试。':error.message}
  finally{setBusy(false)}
 };
 form.onsubmit=async e=>{
  e.preventDefault();if(busy)return;
  if(staleChoices.size){
   const field=staleChoices.keys().next().value,details=field.closest('details');
   if(details)details.open=true;
   field.focus();return;
  }
  if(overlaps.size){
   form.querySelector('.form-error').textContent='请先选择这些栏要保留的内容。';
   review.querySelector('[data-style-source]').focus();return;
  }
  form.querySelector('[data-style-reloaded]').hidden=true;
  const pending=authorModelDrafts.get(styleKey);
  if(pending?.sending||pending?.waiting){
   toast('正等待上一次保存结果，请稍候。');return;
  }
  if(legacy&&!connections.some(item=>item.verified===true&&item.id===form.querySelector('#modelDefault').value)){
   form.querySelector('.form-error').textContent='请先测试并保存现有模型，再选择默认模型；当前使用的配置仍然保留。';return;
  }
  const sequence=authorBeginSettingsOperation();receipt=null;setBusy(true);
  form.querySelector('.form-error').textContent='';
  try{
   const refresh=await saveSettings(sequence);
   if(refresh){
    // 不重建后来输入或正在选字的表单，避免打断输入法和移动光标。
    const editing=form.contains(document.activeElement)&&document.activeElement.matches('input,textarea');
    const draft=authorModelDrafts.has(styleKey);
    toast(draft?'上次设置已保存，新的修改尚未保存':'模型与风格设置已经保存');
    if(!editing&&!draft)authorRenderSettings();
   }
  }
  catch(error){if(current(sequence)){
   rememberStyle();form.querySelector('.form-error').textContent=error.message;
   reloadStyle.hidden=false;
  }}
  finally{setBusy(false)}
 };
 host.querySelector('#connectionAdd').onclick=()=>{if(!busy)openConnection('',{})};
 host.querySelector('#connectionRegisterLegacy')?.addEventListener('click',()=>{if(!busy&&legacy)openConnection('legacy',legacy)});
 connectionForm.querySelector('#connectionCancel').onclick=closeConnection;
 connectionDialog.addEventListener('cancel',event=>{event.preventDefault();closeConnection()});
 connectionForm.querySelector('#connectionReset').onclick=()=>{if(!busy)fillConnection('',{})};
 connectionForm.querySelector('#connectionAnthropicQuick')?.addEventListener('click',()=>{
  connectionForm.querySelector('#connectionProvider').value='openai_compatible';
  connectionForm.querySelector('#connectionBaseUrl').value='https://api.anthropic.com/v1';
  connectionForm.querySelector('#connectionApiProtocol').value='anthropic_messages';
  if(!connectionForm.querySelector('#connectionModel').value.trim())connectionForm.querySelector('#connectionModel').value='claude-sonnet-4-5';
  invalidateProbe();updateConnectionProtocol();modelPicker.changed({reset:true});
  toast('已切换为 Anthropic 原生协议，请填写密钥并测试连接');
 });
 connectionForm.querySelector('#connectionProvider').addEventListener('change',()=>{
  const provider=MoyuModelPicker.providers.find(item=>item.id===connectionForm.querySelector('#connectionProvider').value);
  if(!provider)return;
  connectionKey.value='';editingKeyConfigured=false;editingBaseUrl='';sourceConnectionId='';
  connectionKey.placeholder='本机免密模型可留空';
  connectionForm.querySelector('#connectionSourceStatus').hidden=true;
  connectionForm.querySelector('#connectionBaseUrl').value=provider.base_url;
  connectionForm.querySelector('#connectionModel').value='';
  for(const id of ['connectionRequestPath','connectionModelsPath','connectionUserAgent'])connectionForm.querySelector('#'+id).value='';
  connectionForm.querySelector('#connectionApiProtocol').value='chat_completions';
  invalidateProbe();updateConnectionProtocol();modelPicker.changed({reset:true});
 });
 connectionForm.querySelectorAll('#connectionBaseUrl,#connectionModel,#connectionKey,#connectionApiProtocol,#connectionOutputTokenParameter,#connectionIncludeUsage,#connectionRequestPath,#connectionModelsPath,#connectionUserAgent').forEach(input=>{
  input.addEventListener('input',invalidateProbe);input.addEventListener('change',invalidateProbe);
 });
 connectionForm.querySelectorAll('#connectionBaseUrl,#connectionKey,#connectionApiProtocol,#connectionRequestPath,#connectionModelsPath,#connectionUserAgent').forEach(input=>{
  input.addEventListener('blur',()=>modelPicker.changed({immediate:true}));
 });
 connectionForm.querySelector('#connectionName').addEventListener('input',updateSaveButton);
 returnedModelButton.onclick=()=>{
  if(busy||disposed||!current(authorSettingsSeq)||!returnedModelCandidate)return;
  const model=returnedModelCandidate;
  connectionForm.querySelector('#connectionModel').value=model;
  invalidateProbe();
  connectionStatus.textContent=`已填入服务回传名称 ${model}，请点击“测试连接”重新验证。`;
  connectionForm.querySelector('#connectionModel').focus();
 };
 connectionForm.querySelector('#connectionProbe').onclick=async()=>{
  if(busy||!connectionForm.reportValidity())return;
  const submitted=draft(),tuple=JSON.stringify(submitted);
  const sequence=authorBeginSettingsOperation();clearReturnedModel();receipt=null;setBusy(true);
  connectionForm.querySelector('.form-error').textContent='';connectionStatus.textContent='正在测试模型真实响应…';
  connectionStatus.dataset.state='testing';delete connectionStatus.dataset.identity;
  try{
   if(!submitted.model)throw new Error('请填写模型名称');
   const snapshot=discoverySnapshot();if(!snapshot.valid)throw new Error(snapshot.hint);
   if(editingKeyConfigured&&!submitted.api_key&&!MoyuModelPicker.sameService(submitted.base_url,editingBaseUrl))
    throw new Error('服务地址已变更，请重新填写该服务的密钥后测试。');
   if(!['http:','https:'].includes(new URL(submitted.base_url).protocol))throw new Error('服务地址需要以 http:// 或 https:// 开头');
   const body={name:connectionForm.querySelector('#connectionName').value.trim(),base_url:submitted.base_url,model:submitted.model,
    provider:submitted.provider,api_protocol:submitted.api_protocol,
    custom_request_path:submitted.custom_request_path,models_path:submitted.models_path,user_agent:submitted.user_agent,
    output_token_parameter:submitted.output_token_parameter,include_usage:submitted.include_usage};
   if(submitted.id)body.id=submitted.id;if(submitted.api_key||!editingKeyConfigured)body.api_key=submitted.api_key;
   if(submitted.source_connection_id)body.source_connection_id=submitted.source_connection_id;
   const result=await durableOperation('/api/ai/connections/probe','POST',body,()=>current(sequence));
   if(!current(sequence)||tuple!==JSON.stringify(draft()))return;
   if(result.probe?.success===true&&typeof result.verification_token==='string'&&result.verification_token){
    receipt={token:result.verification_token,tuple,probe:result.probe};
    const identity=authorProbeIdentityStatus(result.probe);
    connectionStatus.textContent=identity==='unreported'?`${identityWarning}；保存后可分配用途。`:'连接测试成功，保存后可分配用途。';
    connectionStatus.dataset.state='success';connectionStatus.dataset.identity=identity;
   }else{
    connectionStatus.textContent=authorProbeDescription(result.probe,submitted.model)||'连接测试未通过，请检查地址、模型名称和密钥。';
    connectionStatus.dataset.state='failed';
    const returned=result.probe?.returned_model;
    if(authorProbeIdentityStatus(result.probe)==='mismatch'&&typeof returned==='string'&&returned.trim()&&
     returned.length<=200&&!/[\x00-\x1f\x7f]/.test(returned)){
     returnedModelCandidate=returned.trim();returnedModelButton.hidden=false;
    }
   }
  }catch(error){if(current(sequence)){connectionStatus.textContent=`连接测试未完成：${error.message}`;connectionStatus.dataset.state='failed'}}
  finally{setBusy(false)}
 };
 connectionForm.onsubmit=async event=>{
  event.preventDefault();if(busy||!connectionForm.reportValidity())return;
  if(!sameReceipt()){
   receipt=null;updateSaveButton();connectionForm.querySelector('.form-error').textContent='请先成功测试当前连接，再保存模型。';return;
  }
  const approved=receipt,name=connectionForm.querySelector('#connectionName').value.trim();
  const useAsDefault=event.submitter===connectionSaveDefault;
  const sequence=authorBeginSettingsOperation();setBusy(true);connectionForm.querySelector('.form-error').textContent='';
  try{
   const result=await durableOperation('/api/ai/connections','POST',{verification_token:approved.token,name,use_as_default:useAsDefault},()=>current(sequence));
   if(!current(sequence))return;
   receipt=null;connectionKey.value='';
   const updated=result.connection;
   updateLibrary(result.settings,updated?[...connections.filter(item=>item.id!==updated.id),updated]:connections,updated?.id);
   if(useAsDefault&&updated){
    acceptPartialBase(result.settings,true);
    const modelDefault=form.querySelector('#modelDefault');
    releaseChoice(modelDefault);modelDefault.value=updated.id;baseline.set(modelDefault,modelDefault.value);
    const savedMax=result.settings?.parameters?.max_tokens;
    const maxInput=form.querySelector('#modelMaxTokens');
    if(savedMax&&maxInput){
     baseline.set(maxInput,String(savedMax));
     if(!changed.has(maxInput))maxInput.value=String(savedMax);
    }
    updateTaskHints();updateRoutingStatus();rememberStyle();
    if(typeof authorMountSettingsEnhancements==='function')authorMountSettingsEnhancements();
   }
   if(updated)fillConnection(updated.id,updated,{discover:false});
   const identity=authorProbeIdentityStatus(updated?.last_probe||approved.probe);
   connectionStatus.textContent=identity==='unreported'?`模型已保存；${identityWarning}。`:'模型已测试并保存，可在下方选择用途。';
   connectionStatus.dataset.state='saved';connectionStatus.dataset.identity=identity;
   if(connectionDialog.open)connectionDialog.close();
   modelPicker.setDisabled(true,{clear:true});
   await loadAIStatus();if(!current(sequence))return;
   window.dispatchEvent(new CustomEvent('moyu:main-settings-changed',{detail:{projectId:owner,branchId:branch}}));
   toast(useAsDefault?'模型已保存，已设为默认写作模型':'模型已保存到模型库');
  }catch(error){if(current(sequence)){
   receipt=null;connectionForm.querySelector('.form-error').textContent=`模型未保存：${error.message}；请重新测试后重试。`;
   connectionStatus.textContent='保存未完成，请重新测试当前连接。';connectionStatus.dataset.state='failed';
  }}
  finally{setBusy(false)}
 };
 renderLibrary();refreshConnectionOptions();updateSaveButton();updateConnectionProtocol();modelPicker.setDisabled(true);
 if(typeof authorMountSettingsEnhancements==='function')authorMountSettingsEnhancements();
 restorePosition?.();
}

const authorCapSyncInFlight=new Map();

async function authorAutoSyncModelCapabilities({force=false}={}){
 if(!backendOnline||!authorBackgroundReadsAllowed()||typeof authorJSON!=='function')return null;
 const scope=currentWorkspace();
 const owner=scope.owner||state.project?.id||'default-project';
 const key=JSON.stringify([owner,scope.branch,scope.generation,force]);
 if(authorCapSyncInFlight.has(key))return authorCapSyncInFlight.get(key);
 const task=(async()=>{
  try{
   const info=await authorJSON('/api/studio/model-capabilities');
   if(!info||!isCurrentWorkspace(scope))return null;
   const caps=info.model_capabilities||{};
   MoyuStudioModelCapabilities.setServerCaps(owner,caps);
   const curMax=Number(info.parameters?.max_tokens??3000);
   const modelKey=String(authorSettings?.default_connection_id||authorSettings?.model||aiStatus?.model||'');
   const syncMarker=`moyu:auto-cap-synced:${owner}:${modelKey}`;
   let alreadySynced=false;
   try{alreadySynced=Boolean(localStorage.getItem(syncMarker))}catch{}
   if(caps.known&&caps.max_output_tokens&&(force||(!alreadySynced&&curMax===3000&&
      aiStatus?.can_auto_set_max_tokens!==false))){
    const synced=await authorJSON('/api/studio/model-capabilities/sync',{
     method:'POST',body:JSON.stringify({force})
    });
    if(!isCurrentWorkspace(scope))return null;
    if(synced?.capabilities)MoyuStudioModelCapabilities.setServerCaps(owner,synced.capabilities);
    if(authorHasWritingSettings(synced?.settings,{allowLegacy:!authorSettings?.writing_revision,prior:authorSettings})){
     authorAcceptSettings(synced.settings);
     if(view==='settings'&&typeof authorMountSettingsEnhancements==='function')authorMountSettingsEnhancements();
    }
    if(synced?.upgraded_max_tokens){
     try{localStorage.setItem(syncMarker,'auto')}catch{}
     const c=MoyuStudioModelCapabilities.resolve(authorSettings?.model||aiStatus?.model||'',authorSettings?.base_url||'',synced.capabilities);
     toast(`🚀 已读取模型 ${c.model||'当前模型'} 能力（${c.contextLabel||'长'}上下文 / ${c.outputLabel||synced.upgraded_max_tokens} 最大输出），已自动按最大能力放开创作配额`);
    }
    return synced;
   }
   return info;
  }catch{return null}
  finally{authorCapSyncInFlight.delete(key)}
 })();
 authorCapSyncInFlight.set(key,task);
 return task;
}

let authorSharedModelSummary=null;

async function authorFetchSharedModelSummary(){
 if(!backendOnline||location.protocol==='file:')return null;
 const scope=currentWorkspace();
 try{
  const res=await authorJSON('/api/studio/model-connections/shared-summary');
  if(!isCurrentWorkspace(scope))return null;
  authorSharedModelSummary=res||null;
  return authorSharedModelSummary;
 }catch{return null}
}

async function authorSyncSharedModelsToProject({targetProjectId='',sourceProjectId='',overwrite=false,syncAll=false,silent=true}={}){
 if(!backendOnline||location.protocol==='file:')return null;
 const scope=currentWorkspace();
 try{
  const body={
   overwrite:Boolean(overwrite),
   sync_all:Boolean(syncAll),
   sync_role_routing:true,
   sync_agent_chat:true
  };
  if(targetProjectId)body.target_project_id=targetProjectId;
  if(sourceProjectId)body.source_project_id=sourceProjectId;
  const res=await authorJSON('/api/studio/model-connections/sync-to-project',{
   method:'POST',
   body:JSON.stringify(body)
  });
  if(!isCurrentWorkspace(scope))return res;
  if(res?.summary)authorSharedModelSummary=res.summary;
  if(authorHasWritingSettings(res?.settings,{allowLegacy:!authorSettings?.writing_revision,prior:authorSettings})&&
    (!targetProjectId||targetProjectId===requestedProject||syncAll)){
   authorAcceptSettings(res.settings);
  }
  authorInvalidateCatalog();
  if(typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
  if(!isCurrentWorkspace(scope))return res;
  if(!silent){
   const n=Array.isArray(res?.synced_projects)?res.synced_projects.length:0;
   if(n>0){
    toast(syncAll
     ?`已将本机已连模型「${res.default_model||'在线模型'}」同步到全部 ${n} 部作品！`
     :`已一键复用本机模型「${res.default_model||'在线模型'}」（共 ${res.verified_count||1} 个已验证连接）！`);
   }else{
    toast(res?.notice||'所有作品均已配置可用模型，无需重复同步');
   }
  }
  return res;
 }catch(err){
  if(!silent)toast(`模型同步失败：${err.message||'请稍后重试'}`);
  return null;
 }
}

async function loadAIStatus(){
  // 重连不会再重建编辑中的设置页。单独更正书名，补齐离线时无法读取的调用明细。
  if(view==='settings'&&backendOnline){
   const link=document.querySelector('[data-hub-open-full-settings]');
   if(link)link.textContent=authorHubSettingsLabel();
   const quota=document.querySelector('#studioSettingsQuotaHost');
   if(quota?.querySelector('#studioQuotaCard')&&!quota.querySelector('.studio-ai-activity-drawer')){
    void authorMountQuotaCard(quota,{withThinkingPreset:true});
   }
  }
  const stillCurrent=authorReadStillCurrent();
  const result=await readModelStatus();
  if(result===undefined||!stillCurrent())return result;
  authorRefreshAutopilotBar();
  if(result&&backendOnline)void authorAutoSyncModelCapabilities({force:false});
  return result;
}

async function authorMountQuotaCard(host,{withThinkingPreset=false}={}){
 if(!host?.isConnected)return;
 const scope=currentWorkspace();
 const current=()=>host.isConnected&&isCurrentWorkspace(scope);
 let q=null,act=null,shared=null;
 if(backendOnline){
  // 设置页和任务页都先按用量卡片的结构占位，避免回执推走正在点击的按钮。
  if(!host.firstElementChild){
   host.innerHTML=authorQuotaLoadingStrip(withThinkingPreset);
  }
  const [qRes,actRes,shRes]=await Promise.all([
   authorJSON('/api/ai/quota').catch(()=>null),
   authorJSON('/api/studio/ai-activity?limit=20').catch(()=>null),
   withThinkingPreset&&!aiStatus.readState&&!authorAIModelConfigured()&&!authorSettings?.configured?
    authorFetchSharedModelSummary().catch(()=>null):Promise.resolve(null)
  ]);
  if(!current())return;
  q=qRes;act=actRes;shared=shRes;
 }
 const curMaxTokens=Number(authorSettings?.parameters?.max_tokens||3000);
 const caps=MoyuStudioModelCapabilities.activeCapabilities();
 const targetOut=caps.maxOutputTokens||32000;
 const ctxText=caps.known&&caps.contextWindow
  ?`${caps.contextLabel}（${caps.contextWindow.toLocaleString()}）`
  :'未自动识别';
 const todayRuns=Number(q?.used_runs??act?.today?.runs??0);
 const reservedRuns=Number(q?.reserved_runs||0);
 const reportedTok=Number(q?.used_tokens??act?.today?.reported_tokens??0);
 const counts=q?.usage_counts??act?.today?.usage_counts??{};
 const uncertain=Number(counts.inconsistent||0)+Number(counts.partial||0)+Math.max(0,Number(counts.unknown||0)-reservedRuns);
 const estTok=Number(act?.today?.estimated_tokens||q?.estimated_tokens||0);
 const reasonTok=Number(act?.today?.reasoning_tokens||0);
 const tokDisplay=backendOnline&&!act&&!q?'用量暂时不可用':uncertain>0
  ?`${reportedTok>0?`已确认 ${reportedTok.toLocaleString()} tok，`:''}${uncertain} 次用量待核对`
  :reportedTok>0
   ?`${reportedTok.toLocaleString()} tok${reasonTok>0?`（含思考 ${reasonTok.toLocaleString()}）`:''}`
   :(estTok>0&&!counts.reported?`约 ${estTok.toLocaleString()} tok（估算）`:'0 tok');
 const items=Array.isArray(act?.items)?act.items:[];
 const fmtActTime=iso=>{
  if(!iso)return '';
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return String(iso).slice(11,19);
  return `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
 };
 const activityRowsHtml=items.length?items.slice(0,15).map(it=>{
  const ok=it.status==='success';
  const statusText=({queued:'等待发送',running:'处理中',canceled:'已取消',unknown:'结果待核对'})[it.status]||(ok?'✓ 成功':'✕ 失败');
  const sec=it.latency_ms?`${(Number(it.latency_ms)/1000).toFixed(1)}s`:'—';
  const tokStr=it.usage_state==='inconsistent'?'用量冲突，待核对'
   :it.usage_state==='partial'?'用量待核对'
   :it.total_tokens>0
    ?`${it.prompt_tokens+it.completion_tokens===it.total_tokens?`${it.prompt_tokens}+${it.completion_tokens}`:it.total_tokens}${it.reasoning_tokens>0?`(思${it.reasoning_tokens})`:''} tok`
    :(it.estimated_tokens>0&&it.usage_state!=='reported'?`约 ${it.estimated_tokens} tok`:'—');
  const mLabel=it.returned_model||it.model||(it.mode==='offline'?'离线占位':'未知模型');
  return `<div class="studio-ai-act-row ${ok?'is-ok':'is-err'}">
   <span class="studio-ai-act-time">${esc(fmtActTime(it.started_at))}</span>
   <span class="studio-ai-act-task">${esc(it.task_label||it.task||'AI调用')}</span>
   <span class="studio-ai-act-model" title="${esc(mLabel)}">${it.mode==='provider'?'🤖':'⚠️'} ${esc(String(mLabel).slice(0,26))}</span>
   <span class="studio-ai-act-meta">${esc(sec)} · ${esc(tokStr)}</span>
   <span class="studio-ai-act-status">${esc(statusText)}</span>
   ${it.error?`<small class="studio-ai-act-err">${esc(it.error)}</small>`:''}
  </div>`;
 }).join(''):'<p class="studio-chain-empty-sm">本书今日尚未产生在线模型调用记录；完成任一立项、续写、微调或审稿后，此处将实时显示真实模型、耗时与 Token 明细。</p>';
 const canReuseInSettings=Boolean(withThinkingPreset&&!aiStatus.readState&&!authorAIModelConfigured()&&
  !authorSettings?.configured&&shared?.has_shared_models);
 // 窄窗口或较长的用量提示会换行。只补偿浏览器未自动维持的滚动位置。
 const main=host.closest('#main');
 const scroller=main?.scrollTop>0?main:document.scrollingElement;
 const anchor=scroller?.scrollTop>0&&host.nextElementSibling;
 const before=anchor&&anchor.getBoundingClientRect().top;
 host.innerHTML=`<section class="studio-quota-card is-compact-strip" id="studioQuotaCard">
  <div class="studio-quota-strip-row">
   <span class="studio-quota-pill"><strong>窗口</strong> ${esc(ctxText)}</span>
   <span class="studio-quota-pill"><strong>输出上限</strong> ${curMaxTokens.toLocaleString()}</span>
   <span class="studio-quota-pill"><strong>今日调用</strong> ${backendOnline&&!act&&!q?'':`${Math.max(0,todayRuns-reservedRuns)} 次${reservedRuns>0?`，另预留 ${reservedRuns} 次`:''} · `}${esc(tokDisplay)}</span>
  </div>
  ${withThinkingPreset?`<div class="studio-quota-controls">
   ${canReuseInSettings?`<button type="button" class="primary-btn" data-quota-reuse-shared title="复用本机模型「${esc(shared.default_model||'已连模型')}」">复用<span class="studio-quota-extra">本机</span>模型<span class="studio-quota-model-name">「${esc(String(shared.default_model||'已连模型').slice(0,18))}」</span></button>`:''}
   <div class="studio-quota-strip-actions"><button type="button" class="ghost-btn" data-cap-sync-max title="按模型最大能力自动拉满上下文与输出上限">🚀 拉满能力</button><button type="button" class="ghost-btn${caps.contextWindow>=900000?' is-active':''}" aria-pressed="${caps.contextWindow>=900000}" data-cap-custom-ctx="1000000">1M</button><button type="button" class="ghost-btn${caps.contextWindow>=220000&&caps.contextWindow<900000?' is-active':''}" aria-pressed="${caps.contextWindow>=220000&&caps.contextWindow<900000}" data-cap-custom-ctx="256000">256K</button></div>
  </div>`:''}
  ${backendOnline?`<details class="studio-ai-activity-drawer"><summary>📊 <span class="studio-quota-extra">查看近期 AI </span>调用<span class="studio-quota-extra">明细</span>（${items.length} 条${act?.today?.error_runs?` · 失败 ${esc(act.today.error_runs)} 次`:''}）</summary><div class="studio-ai-activity-list">${activityRowsHtml}</div></details>`:''}
 </section>`;
 if(anchor)scroller.scrollTop+=anchor.getBoundingClientRect().top-before;
 host.querySelector('[data-quota-reuse-shared]')?.addEventListener('click',async e=>{
  const btn=e.currentTarget;
  const form=document.querySelector('#modelSettings');
  const reuse=form&&authorSettingsReuse.get(form);
  if(!reuse)return;
  const previous=Array.from(btn.childNodes);
  btn.disabled=true;btn.textContent='正在复用…';
  try{
   if(await reuse()&&current()&&form.isConnected)await authorMountQuotaCard(host,{withThinkingPreset});
  }finally{
   if(btn.isConnected){btn.disabled=false;btn.replaceChildren(...previous)}
  }
 });
 host.querySelector('[data-cap-sync-max]')?.addEventListener('click',async()=>{
  try{
   if(document.querySelector('#settingsHost[aria-busy="true"] #modelSettings'))return toast('请稍候，设置操作尚未结束');
   const receiveLimit=authorSettingsLimits.get(document.querySelector('#modelMaxTokens'))?.();
   storage.set(cacheKey(':retrieval-profile'),'');
   const synced=backendOnline?await authorJSON('/api/studio/model-capabilities/sync',{method:'POST',body:JSON.stringify({force:true})}):null;
   if(!current())return;
   if(backendOnline&&!authorHasWritingSettings(synced?.settings,{allowLegacy:!authorSettings?.writing_revision,prior:authorSettings}))
    throw new Error('未取得完整的输出上限，请重新读取设置核对。');
   if(synced?.settings)authorAcceptSettings(synced.settings);
   if(synced?.capabilities)MoyuStudioModelCapabilities.setServerCaps(requestedProject,synced.capabilities);
   const finalOut=Number(synced?.settings?.parameters?.max_tokens||targetOut);
   if(synced?.settings)receiveLimit?.(synced.settings.parameters?.max_tokens||finalOut,synced.settings);
   authorMountQuotaCard(host,{withThinkingPreset});
   toast(`已按模型最大能力拉满：上下文自动全量装载，单次输出上限 ${finalOut.toLocaleString()}`);
  }catch(error){if(current())toast(`自动拉满失败：${error.message}`)}
 });
 host.querySelectorAll('[data-cap-custom-ctx]').forEach(btn=>btn.onclick=async()=>{
  const ctxVal=Number(btn.dataset.capCustomCtx);
  const outVal=ctxVal>=500000?64000:32768;
  try{
   if(document.querySelector('#settingsHost[aria-busy="true"] #modelSettings'))return toast('请稍候，设置操作尚未结束');
   const receiveLimit=authorSettingsLimits.get(document.querySelector('#modelMaxTokens'))?.();
   storage.set(cacheKey(':retrieval-profile'),'');
   const synced=backendOnline?await authorJSON('/api/studio/model-capabilities/sync',{
    method:'POST',body:JSON.stringify({force:true,custom_context_window:ctxVal,custom_max_output:outVal})
   }):null;
   if(!current())return;
   if(backendOnline&&!authorHasWritingSettings(synced?.settings,{allowLegacy:!authorSettings?.writing_revision,prior:authorSettings}))
    throw new Error('未取得完整的输出上限，请重新读取设置核对。');
   if(synced?.settings)authorAcceptSettings(synced.settings);
   if(synced?.capabilities)MoyuStudioModelCapabilities.setServerCaps(requestedProject,synced.capabilities);
   if(synced?.settings)receiveLimit?.(synced.settings.parameters?.max_tokens||outVal,synced.settings);
   authorMountQuotaCard(host,{withThinkingPreset});
   toast(`已将该模型设为 ${MoyuStudioModelCapabilities.formatScale(ctxVal)} 上下文 · ${outVal.toLocaleString()} 最大输出，创作自动全量装载`);
  }catch(error){if(current())toast(`设置模型上下文失败：${error.message}`)}
 });
}

function authorMountSettingsEnhancements(){
 if(authorIsHubConnectionsMode())return;
 authorMountQuotaCard(document.querySelector('#studioSettingsQuotaHost'),{withThinkingPreset:true});
 authorRenderVoiceProfileInto(document.querySelector('#studioVoiceHost'));
}

let authorRoleRoutingLoadedFor='';

async function authorLoadRoleRoutingQuietly(){
 if(!backendOnline||location.protocol==='file:')return;
 const workspace=currentWorkspace();
 const key=JSON.stringify([workspace.owner,workspace.branch]);
 const previous=authorStudioRoleRouting;
 if(authorStudioRoleRouting&&authorRoleRoutingLoadedFor===key){
  const sel=document.querySelector('#studioAutoReviseSelect');
  if(sel)sel.value=String(Math.max(0,Math.min(2,Number(authorStudioRoleRouting.auto_revise_rounds??1))));
  return;
 }
 try{
  const rr=await authorJSON('/api/studio/role-routing',{headers:{'X-Moyu-Project':requestedProject,'X-Moyu-Branch':state.branch_id||'main'}});
  if(isCurrentWorkspace(workspace)&&previous===authorStudioRoleRouting&&rr?.role_routing){
   authorStudioRoleRouting=rr.role_routing;
   authorRoleRoutingLoadedFor=key;
   const sel=document.querySelector('#studioAutoReviseSelect');
   if(sel)sel.value=String(Math.max(0,Math.min(2,Number(authorStudioRoleRouting.auto_revise_rounds??1))));
  }
 }catch{}
}

let authorStudioRoleRouting=null;

function authorSetRoleRouting(data){
 const {owner,branch}=currentWorkspace();
 authorStudioRoleRouting=data;
 authorRoleRoutingLoadedFor=JSON.stringify([owner,branch]);
}
function authorSetRewriteRounds(rounds){authorStudioRoleRouting={...(authorStudioRoleRouting||{}),auto_revise_rounds:rounds}}

let authorRoleRoutingSeq=0;
const authorRoleEditors=new WeakMap();

async function authorMountRoleRoutingCard(host,opts={}){
 if(!host?.isConnected||view!=='settings'||location.protocol==='file:')return;
 const prior=authorRoleEditors.get(host);
 const mounted=prior&&isCurrentWorkspace(prior.workspace)?prior:null;
 // 保存完成后统一重读最新分工。此时的连接变更通知不能打断正在提交的操作。
 if(mounted?.saving){mounted.external=true;return}
 const seq=++authorRoleRoutingSeq;
 const workspace=currentWorkspace(),{owner,branch}=workspace;
 const inHubConn=authorIsHubConnectionsMode();
 const routingKey=authorModelDraftKey('routing',owner,branch,inHubConn);
 const stored=authorModelDrafts.get(routingKey);
 const previous=mounted||(stored&&{...stored,read:()=>stored.values});
 const alive=()=>seq===authorRoleRoutingSeq&&host.isConnected&&view==='settings'&&isCurrentWorkspace(workspace);
 function showRoleContent(html){
  const restore=authorKeepSettingsPosition();
  host.innerHTML=html;
  restore?.();
 }
 // 主模型和助手保存后会重读分工。保留原卡片占位，避免下方助手表单在点击途中跳动。
 const card=host.querySelector('#studioRoleRoutingCard');
 host.setAttribute('aria-busy','true');
 if(card&&previous)card.querySelector('#studioRoleRoutingSave').disabled=true;
 else showRoleContent('<section class="studio-role-routing-card"><p class="studio-role-routing-status" role="status">正在读取默认模型、正文 / 大纲 / 编辑部与灵感助手分工…</p></section>');
 try{
  const headers={};
  if(owner)headers['X-Moyu-Project']=owner;
  if(branch)headers['X-Moyu-Branch']=branch;
  const [rrData,agentData]=await Promise.all([
   authorJSON('/api/studio/role-routing',{headers}),
   authorJSON('/api/agent-chat/settings',{headers})
  ]);
  if(!alive())return;
  if(!rrData?.role_routing||!Array.isArray(rrData.connections)||!agentData?.settings?.mode){
   throw new Error('未读到完整的分工和助手设置，请重新读取。');
  }
  const routing=rrData.role_routing;
  authorSetRoleRouting(routing);
  const allConns=Array.isArray(rrData?.connections)?rrData.connections:[];
  const conns=allConns.filter(c=>c&&c.verified===true);
  const defaultConnId=String(rrData?.default_connection_id??authorSettings?.default_connection_id??'');
  const defaultModel=String(rrData?.default_model||authorSettings?.model||'未设置默认模型');
  const agentSettings=agentData?.settings||agentData||{};
  const agentMode=agentSettings.mode||'inherit';
  const agentSelectedVal=agentMode==='library'
   ?String(agentSettings.connection_id||'')
   :agentMode==='independent'?'__independent__':'';

  const makeOptions=(selectedVal,{allowIndependent=false}={})=>{
   const optsHtml=[`<option value="">沿用默认写作模型（${esc(defaultModel)}）</option>`];
   if(allowIndependent&&selectedVal==='__independent__'){
    optsHtml.push(`<option value="__independent__" selected>独立自定义连接（${esc(agentSettings.model||'见工作区内灵感助手详细设置')}）</option>`);
   }else if(selectedVal&&!conns.some(c=>c.id===selectedVal)){
    const stale=allConns.find(c=>c&&c.id===selectedVal);
    const staleLabel=stale?(stale.name&&stale.name!==stale.model?`${stale.name} · ${stale.model}`:stale.model):selectedVal;
    optsHtml.push(`<option value="${esc(selectedVal)}" selected disabled>⚠️ ${esc(staleLabel)}（待重新验证）</option>`);
   }
   for(const c of conns){
    const label=c.name&&c.name!==c.model?`${c.name} · ${c.model}`:c.model;
    optsHtml.push(`<option value="${esc(c.id)}" ${selectedVal===c.id?'selected':''}>${esc(label)}</option>`);
   }
   return optsHtml.join('');
  };

  const roles=[
   {key:'writer_connection_id',id:'studioRoleWriter',title:'✍️ 正文主笔（AI 作者 · 执笔与返修）',desc:'负责章节续写、划词润色与落实《总编返修施工单》，建议选文笔最强的大模型。',val:routing.writer_connection_id||'',savage:false},
   {key:'editor_connection_id',id:'studioRoleEditor',title:'📋 大纲策划（策划编辑 · 立项与分卷大纲）',desc:'负责开书内投三方案、全书总纲、分卷规划与伏笔架构拆解。',val:routing.editor_connection_id||'',savage:false},
   {key:'junior_editor_connection_id',id:'studioRoleJunior',title:'👩‍💻 毒舌编辑（设定/逻辑/去AI味）',desc:'专抓设定穿帮、跨章断片、AI 塑料套话与选区越界（推荐快模型）。',val:routing.junior_editor_connection_id||'',savage:true},
   {key:'chief_editor_connection_id',id:'studioRoleChief',title:'👨‍⚖️ 商业主编（节奏爽点与打分）',desc:'按黄金三章与商业连载标尺六维严苛打分（推荐强推理模型）。',val:routing.chief_editor_connection_id||'',savage:true},
   {key:'executive_editor_connection_id',id:'studioRoleExecutive',title:'🏛 终审总编（拍板与返修军令）',desc:'综合双审意见，定夺签发或强制退回并开具靶向施工单。',val:routing.executive_editor_connection_id||'',savage:true},
   {key:'agent_chat',id:'studioRoleInspiration',title:'💬 灵感助手（右侧创作对话搭档）',desc:'负责右侧对话栏头脑风暴、剧情推演与修改建议（独立于正文的对话助手）。',val:agentSelectedVal,savage:false,allowIndependent:true}
  ];

  const aiAuditOn=routing.ai_audit_enabled!==false;
  const harshness=routing.harshness==='savage'?'savage':'strict';
  const autoRounds=Math.max(0,Math.min(2,Number(routing.auto_revise_rounds??1)));
  const passScore=Math.max(60,Math.min(95,Number(routing.pass_score??80)));
  const dedicatedCount=roles.filter(r=>Boolean(r.val)).length;
  const defaultBarHtml=inHubConn?`<div class="studio-role-default-bar">
   <div class="studio-role-default-copy">
    <strong>⭐ 默认主模型（未单独指定岗位的任务自动使用）</strong>
    <small>先在上方新增并测试保存所需模型，即可在此统一设定默认主模型与各岗位专用模型。</small>
   </div>
   <select id="studioRoleDefault" aria-label="默认主模型">
    <option value="">暂不设置默认模型</option>
    ${defaultConnId&&!conns.some(c=>c.id===defaultConnId)?(()=>{
     const staleDef=allConns.find(c=>c&&c.id===defaultConnId);
     const stLabel=staleDef?(staleDef.name&&staleDef.name!==staleDef.model?`${staleDef.name} · ${staleDef.model}`:staleDef.model):defaultConnId;
     return `<option value="${esc(defaultConnId)}" selected disabled>⚠️ ${esc(stLabel)}（待重新验证）</option>`;
    })():''}
    ${conns.map(c=>{
     const label=c.name&&c.name!==c.model?`${c.name} · ${c.model}`:c.model;
     return `<option value="${esc(c.id)}" ${defaultConnId===c.id?'selected':''}>${esc(label)}</option>`;
    }).join('')}
   </select>
  </div>`:'';
  const savedNotice=String(opts?.savedNotice||'').trim();
  const cardHtml=`<section class="studio-role-routing-card" id="studioRoleRoutingCard" aria-labelledby="studioRoleRoutingTitle">
   <div class="studio-role-routing-head">
    <div>
     <h3 id="studioRoleRoutingTitle">🏛 模型分工 · 正文 / 大纲 / 编辑 / 灵感助手</h3>
     <p>支持为默认模型、正文主笔、大纲策划、毒舌编辑、商业主编、终审总编与灵感助手分别指定不同模型；新建或立项作品会自动继承。</p>
    </div>
    <span class="studio-role-routing-badge">已验证模型：${conns.length} 个</span>
   </div>
   ${conns.length?'':'<p class="studio-role-routing-status">提示：先在上方测试并保存至少 1 个模型连接，即可在此自由分工。</p>'}
   ${defaultBarHtml}
   <div class="studio-role-routing-grid">
    ${roles.map(r=>`<div class="studio-role-slot ${r.savage?'is-savage':''}">
     <div class="studio-role-slot-top"><strong>${r.title}</strong><span class="studio-role-slot-tag ${r.val?'is-dedicated':''}">${r.val==='__independent__'?'独立连接':(r.val?'专用模型':'跟随默认')}</span></div>
     <p>${r.desc}</p>
     <select id="${r.id}" data-role-routing-select="${r.key}" aria-label="${esc(r.title)}">${makeOptions(r.val,{allowIndependent:Boolean(r.allowIndependent)})}</select>
    </div>`).join('')}
   </div>
   <div class="studio-role-routing-controls">
    <div class="studio-role-routing-options">
     <label><input type="checkbox" id="studioRoleAiAuditToggle" ${aiAuditOn?'checked':''}><span>完稿后自动调用【编辑 + 主编 + 总编】AI 真审</span></label>
     <label><span>审稿辛辣度</span><select id="studioRoleHarshness" aria-label="审稿辛辣度">
      <option value="strict" ${harshness==='strict'?'selected':''}>⚖️ 严肃专业（推荐）</option>
      <option value="savage" ${harshness==='savage'?'selected':''}>🌶️ 毒舌严苛</option>
     </select></label>
     <label><span>总编签发线</span><select id="studioRolePassScore" aria-label="总编签发及格线">
      ${[...new Set([70,75,80,85,90,passScore])].sort((a,b)=>a-b).map(s=>`<option value="${s}" ${passScore===s?'selected':''}>${s} 分及格</option>`).join('')}
     </select></label>
     <label><span>未过线自动返修</span><select id="studioRoleAutoRevise" aria-label="未过线自动打回重修轮数">
      <option value="0" ${autoRounds===0?'selected':''}>关闭</option>
      <option value="1" ${autoRounds===1?'selected':''}>自动 1 轮（推荐）</option>
      <option value="2" ${autoRounds===2?'selected':''}>自动 2 轮</option>
     </select></label>
    </div>
    <div class="studio-role-routing-actions">
     <p id="studioRoleRoutingStatus" class="studio-role-routing-status ${savedNotice?'is-ok':''}" role="status">${esc(savedNotice)}</p>
     <button type="button" class="ghost-btn" data-discard-routing hidden>撤销未保存的分工</button>
     <button type="button" class="primary-btn" id="studioRoleRoutingSave">💾 保存模型分工</button>
    </div>
   </div>
  </section>`;
  const expanded=host.querySelector('details.studio-settings-drawer')?.open!==false;
  const previousFocus=mounted?.keyOf(document.activeElement);
  showRoleContent(inHubConn
   ?cardHtml
   :`<details class="studio-settings-drawer" ${expanded?'open':''}><summary><span>🏛 模型分工：正文 / 大纲 / 编辑 / 灵感助手与签发制度</span><small>${dedicatedCount?`已自定义 ${dedicatedCount} 个席位`:'全部沿用主写作模型'} · 签发线 ${passScore} 分 · 自动返修 ${autoRounds} 轮</small></summary>${cardHtml}</details>`);

  const section=host.querySelector('#studioRoleRoutingCard');
  const saveBtn=section.querySelector('#studioRoleRoutingSave');
  const statusEl=section.querySelector('#studioRoleRoutingStatus');
  const keys={studioRoleDefault:'default_connection_id',studioRoleAiAuditToggle:'ai_audit_enabled',
   studioRoleHarshness:'harshness',studioRolePassScore:'pass_score',studioRoleAutoRevise:'auto_revise_rounds'};
  const controls=new Map([...section.querySelectorAll('select,input')].map(el=>[el.dataset.roleRoutingSelect||keys[el.id],el]));
  const read=()=>Object.fromEntries([...controls].map(([key,el])=>[key,el.type==='checkbox'?el.checked:
   key==='harshness'?(el.value==='savage'?'savage':'strict'):key==='pass_score'||key==='auto_revise_rounds'?Number(el.value):el.value]));
  const baseline=read();
  const changed=(values,base=baseline)=>Object.fromEntries(Object.entries(values).filter(([key,value])=>value!==base[key]));
  const connections=new Map(conns.map(c=>[c.id,authorConnectionSignature(c)]));
  const editor={workspace,read,baseline,connections,saving:false,external:false};
  authorRoleEditors.set(host,editor);

  // 本次读取只更新未改动的字段。提交期间又编辑的内容必须与点保存时的快照比较。
  const original=previous?.submission;
  const local=previous?.read();
  const drafts=previous?changed(local,original?.values||previous.baseline):{};
  // 旧连接即使沿用原编号也可能已改为其它模型。未经确认，既不恢复该连接，也不代为清空。
  let mismatch=false;
  for(const [key,value] of Object.entries(original?.sent||{})){
   if(baseline[key]!==value||(value&&isLink(key)&&previous.connections.get(value)!==connections.get(value))){
    mismatch=true;drafts[key]=local[key];
   }
  }
  const stale='__moyu_reselect__';
  function isLink(key){return key.endsWith('_connection_id')||key==='agent_chat'}
  for(const [key,value] of Object.entries(drafts)){
   const field=controls.get(key);if(!field)continue;
   if(isLink(key)&&value&&(!connections.has(value)||connections.get(value)!==previous.connections.get(value))){
    const option=new Option('原连接已变化，请重新选择',stale);
    option.disabled=true;field.add(option);field.value=stale;
   }else if(field.type==='checkbox')field.checked=value;
   else{
    if(key==='pass_score'&&![...field.options].some(o=>o.value===String(value)))field.add(new Option(value+' 分及格',String(value)));
    field.value=String(value);
   }
  }
  const conflicts=Object.keys(drafts).filter(key=>controls.has(key)&&
   previous.baseline[key]!==baseline[key]&&original?.sent[key]!==baseline[key]);
  const invalid=()=>[...controls.values()].some(el=>el.value===stale);
  const discardRouting=section.querySelector('[data-discard-routing]');
  function rememberRouting(){
   // 读回尚未结束时，旧卡片仍接受输入。保留提交快照以辨别保存途中改回原值的操作。
   if(!section.isConnected||authorRoleEditors.get(host)!==editor)return;
   const values=read(),sub=editor.submission;
   const edited=Object.keys(changed(values)).length>0;
   discardRouting.hidden=Boolean(sub)||!edited;
   if(!edited&&(!sub||!Object.keys(sub.sent).length))authorModelDrafts.delete(routingKey);
   else authorModelDrafts.set(routingKey,{baseline,values,connections,
    submission:sub?{sent:sub.sent,values:sub.values}:null});
  }
  discardRouting.onclick=()=>{
   if(!alive()||editor.submission)return;
   for(const [key,field] of controls){
    if(field.type==='checkbox')field.checked=baseline[key];else field.value=String(baseline[key]);
    updateTag(field);
   }
   updateNotice();
  };
  function updateNotice(message='',tone=''){
   rememberRouting();
   const keep=authorKeepSettingsPosition();
   const edits=changed(read());
   const pending=Object.keys(edits).length>0;
   const disputed=conflicts.filter(key=>Object.hasOwn(edits,key));
   if(invalid()){
    message='有连接已变更或不再可用，尚未保存。请重新选择标记的岗位，或改为沿用默认模型。';
    tone='is-err';
   }else if(editor.saving){
    message=Object.keys(changed(read(),editor.saving)).length?'正在提交先前选择。后续修改尚未保存。':'正在保存模型分工…';
   }else if(pending){
    message=(tone==='is-err'?message+' ':'')+'分工修改尚未保存，请核对后点击“保存模型分工”。';
    tone=tone==='is-err'?tone:'';
   }
   statusEl.textContent=message;statusEl.className='studio-role-routing-status'+(tone?' '+tone:'');
   if(disputed.length&&!editor.saving&&!invalid()){
    const summaries=disputed.map(key=>{
     const el=controls.get(key);
     const label=el.getAttribute('aria-label')||'完稿后自动审稿';
     const old=el.type==='checkbox'?(baseline[key]?'开启':'关闭'):[...el.options].find(o=>o.value===String(baseline[key]))?.text;
     return label+'为“'+old+'”';
    });
    statusEl.append(' 书库中'+summaries.join('，')+'。');
    const accept=document.createElement('button');
    accept.type='button';accept.className='ghost-btn';accept.textContent='采用这些书库值';accept.dataset.roleAccept='';
    accept.addEventListener('click',()=>{
     if(!alive())return;
     for(const key of disputed){
      const el=controls.get(key);
      if(el.type==='checkbox')el.checked=baseline[key];else el.value=String(baseline[key]);
      updateTag(el);
     }
     controls.get(disputed[0]).focus({preventScroll:true});updateNotice();
    });
    statusEl.append(accept);
   }
   saveBtn.disabled=Boolean(editor.saving)||invalid();
   keep?.();
  }
  function updateTag(field){
   const tag=field.closest('.studio-role-slot')?.querySelector('.studio-role-slot-tag');
   if(!tag)return;
   const val=field.value;
   tag.classList.toggle('is-dedicated',Boolean(val));
   tag.textContent=val===stale?'待重选':val==='__independent__'?'独立连接':val?'专用模型':'跟随默认';
  }
  for(const field of controls.values()){
   updateTag(field);field.addEventListener('change',()=>{
    if(alive()){updateTag(field);updateNotice()}else rememberRouting();
   });
  }
  if(original?.settings&&!previous.external&&!mismatch&&authorSettings===original.settingsBefore){
   authorRoleSettingsReceivers.get(document.querySelector('#modelSettings'))?.(original.settings);
  }
  if(opts.warning)updateNotice(opts.warning,'is-err');
  else if(mismatch)updateNotice('书库中分工与提交内容不同，请核对。','is-err');
  else updateNotice(savedNotice,savedNotice?'is-ok':'');
  if(previousFocus&&controls.has(previousFocus))controls.get(previousFocus).focus({preventScroll:true});
  editor.keyOf=target=>[...controls].find(([,el])=>el===target)?.[0];
  saveBtn.addEventListener('click',async()=>{
   if(!alive()||editor.saving||invalid())return;
   const values=read(),sent=changed(values),payload={...sent};
   delete payload.agent_chat;
   const revisions={};
   for(const [key,id] of Object.entries(payload)){
    if(!id||!isLink(key))continue;
    const revision=conns.find(c=>c.id===id)?.revision;
    if(Number.isInteger(revision))revisions[id]=revision;
   }
   if(Object.keys(payload).length)payload.expected_values=Object.fromEntries(Object.keys(payload).map(k=>[k,baseline[k]]));
   if(Object.keys(revisions).length)payload.expected_connection_revisions=revisions;
   editor.submission={sent,values,settingsBefore:authorSettings};
   editor.saving=values;updateNotice();
   let notice;
   const accepted={};
   try{
    const saved=await authorJSON('/api/studio/role-routing',{method:'POST',headers,body:JSON.stringify(payload)});
    Object.assign(accepted,saved.role_routing,{default_connection_id:saved.default_connection_id});
    if(!alive())return;
    if(saved.settings&&Object.keys(sent).some(key=>key.endsWith('_connection_id'))){
     editor.submission.settings={...saved.settings,task_connections:saved.task_connections||saved.settings.task_connections};
    }
    if(Object.hasOwn(sent,'agent_chat')){
     const id=sent.agent_chat,selection=conns.find(c=>c.id===id);
     const agentBody=id?{mode:'library',connection_id:id}:{mode:'inherit'};
     const oldId=agentMode==='library'?agentSelectedVal:'';
     if(rrData.supports_agent_preconditions===true){
      agentBody.expected_mode=agentMode;
      agentBody.expected_connection_id=oldId;
      if(id)agentBody.expected_connection_revision=selection?.revision;
     }else{
      // 旧服务不支持在写入时比较原值。先读取并核对可用模型，避免直接重提失效的选择。
      const latest=(await authorJSON('/api/agent-chat/settings',{headers})).settings;
      if(!alive())return;
      const model=latest?.available_connections?.find(c=>c.id===id&&c.verified===true);
      if(latest?.mode!==agentMode||(agentMode==='library'&&latest.connection_id!==oldId)||
       (id&&(!model||model.model!==selection?.model||model.name!==selection?.name)))editor.external=true;
     }
     if(editor.external)throw new Error('灵感助手连接有变化，请核对后再保存。');
     const agent=await authorJSON('/api/agent-chat/settings',{method:'POST',headers,body:JSON.stringify(agentBody)});
     if(agent.settings?.mode===agentBody.mode)accepted.agent_chat=agent.settings.connection_id||'';
     if(!alive())return;
     authorRoleRoutingRefreshingFromAgent=true;
     try{window.dispatchEvent(new CustomEvent('moyu:agent-settings-changed'))}
     finally{authorRoleRoutingRefreshingFromAgent=false}
     globalThis.MoyuAgentSettings?.refresh?.(document.querySelector('#agentSettingsHost'));
    }
    if(typeof loadAIStatus==='function'){try{await loadAIStatus()}catch{}}
    if(!alive())return;
    let syncedAllNotice=false;
    if(inHubConn){
     if(authorHubFallbackProjects().length>0){
      const syncRes=await authorSyncSharedModelsToProject({
       sourceProjectId:owner,syncAll:true,overwrite:true,silent:true
      });
      if(!alive())return;
      syncedAllNotice=Boolean(syncRes?.synced_projects?.length);
     }
    }
    const finalMsg=inHubConn
     ?(syncedAllNotice
      ?'已保存并同步默认模型、正文 / 大纲 / 编辑部与灵感助手分工到全部作品（保留各书文风）！'
      :authorHubFallbackProjects().length>0
       ?'已保存默认模型、正文 / 大纲 / 编辑部与灵感助手分工！'
       :'已保存全局模型分工（默认 / 正文 / 大纲 / 编辑部 / 灵感助手），后续新建或立项作品将自动继承！')
     :'已保存模型分工。';
    notice={savedNotice:finalMsg};
   }catch(error){
    notice={warning:'未能完整确认本次提交。'+(error.message||'请核对当前选择并重试。')};
   }finally{
    editor.saving=false;
    // 离开原页后没有卡片可以回读。只有原请求所有改动均已确认且未再编辑，才撤销提醒。
    const pending=authorModelDrafts.get(routingKey);
    if(!alive()&&pending?.submission?.values===values&&!Object.keys(changed(pending.values,values)).length&&
     Object.entries(sent).every(([key,value])=>accepted[key]===value))authorModelDrafts.delete(routingKey);
   }
   if(alive())await authorMountRoleRoutingCard(host,notice);
  });
 }catch(error){
  if(alive()){
   const rawMsg=String(error?.message||'连接异常');
   const friendly=/404|not found/i.test(rawMsg)
    ?'当前端口运行的是旧版后台服务，暂未包含编辑部角色模型分工接口；请确认访问最新本地端口或重启本机服务后刷新。'
    :`团队模型分工暂未读取：${rawMsg}`;
   if(card&&previous){
    const keep=authorKeepSettingsPosition();
    const status=card.querySelector('#studioRoleRoutingStatus');
    status.className='studio-role-routing-status is-err';
    status.textContent='分工回读失败，当前选择已保留。重新读取并核对结果后方可保存。';
    const retry=document.createElement('button');
    retry.type='button';retry.className='ghost-btn';retry.textContent='重新读取分工';retry.dataset.roleRetry='';
    status.append(retry);keep?.();
   }else showRoleContent(`<section class="studio-role-routing-card"><p class="studio-role-routing-status is-err" role="alert">${esc(friendly)}</p><button class="ghost-btn" type="button" data-role-retry>重新读取分工</button></section>`);
   host.querySelector('[data-role-retry]').addEventListener('click',event=>{
    if(!alive())return;
    event.currentTarget.disabled=true;void authorMountRoleRoutingCard(host,opts);
   });
  }
 }finally{
  if(alive())host.removeAttribute('aria-busy');
 }
}

let authorRoleRoutingRefreshingFromAgent=false;

// 主模型变更会同步通知助手。同一轮通知只刷新一次，也不要将上一部作品的通知带入当前窗口。
let authorPendingRoleHost=null;
function authorRefreshRoleSettings(event){
 const workspace=currentWorkspace(),detail=event.detail||{};
 if((detail.projectId&&detail.projectId!==workspace.owner)||(detail.branchId&&detail.branchId!==workspace.branch))return;
 if(event.type==='moyu:main-settings-changed'&&authorIsHubConnectionsMode()){
  void authorSyncSharedModelsToProject({syncAll:true,overwrite:true,silent:true});
 }
 const host=document.querySelector('#studioRoleRoutingHost');
 if(authorRoleRoutingRefreshingFromAgent||view!=='settings'||!host||authorPendingRoleHost===host)return;
 authorPendingRoleHost=host;
 queueMicrotask(()=>{
  if(authorPendingRoleHost!==host)return;
  authorPendingRoleHost=null;
  if(isCurrentWorkspace(workspace))void authorMountRoleRoutingCard(host);
 });
}
window.addEventListener('moyu:agent-settings-changed',authorRefreshRoleSettings);
window.addEventListener('moyu:main-settings-changed',authorRefreshRoleSettings);
