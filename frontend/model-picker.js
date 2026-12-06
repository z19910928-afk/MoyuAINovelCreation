'use strict';

(() => {
 const providers = [
  {id:'openai_compatible',label:'自定义兼容服务',base_url:''},
  {id:'openai',label:'OpenAI',base_url:'https://api.openai.com/v1'},
  {id:'deepseek',label:'DeepSeek',base_url:'https://api.deepseek.com'},
  {id:'qwen',label:'通义千问（百炼）',base_url:'https://dashscope.aliyuncs.com/compatible-mode/v1'},
  {id:'siliconflow',label:'硅基流动',base_url:'https://api.siliconflow.cn/v1'},
  {id:'ollama',label:'Ollama 本机模型',base_url:'http://localhost:11434/v1'},
 ];
 const localHost = hostname => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname);
 function formatScale(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 950000) {
   const m = n / 1000000;
   return Math.abs(m - Math.round(m)) < 0.08 ? `${Math.round(m)}M` : `${m.toFixed(1)}M`;
  }
  if (n >= 1000) {
   if (n === 131072 || n === 128000) return '128K';
   if (n === 65536 || n === 64000) return '64K';
   if (n === 32768 || n === 32000) return '32K';
   if (n === 16384 || n === 16000) return '16K';
   if (n === 8192 || n === 8000) return '8K';
   return `${Math.round(n / 1000)}K`;
  }
  return String(Math.round(n));
 }
 function inferCapabilities(model) {
  const raw = String(model || '').trim().toLowerCase();
  if (!raw) return {known: false, context_window: null, max_output_tokens: null, context_label: '', output_label: '', is_thinking: false, source: 'unknown'};
  const name = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  let suffixCtx = null;
  for (const match of raw.matchAll(/(?:^|[-_:/@])(\d+(?:\.\d+)?)\s*([mk])(?:$|[-_:/@])/gi)) {
   const tokens = Math.round(Number(match[1]) * (match[2].toLowerCase() === 'm' ? 1000000 : 1000));
   if (tokens >= 8000 && tokens <= 10000000) suffixCtx = Math.max(suffixCtx || 0, tokens);
  }
  let ctx = null, out = null;
  let thinking = /reasoner|thinking|\br1\b|qwq|glm-z1|deepseek-flash/i.test(name);
  if (/deepseek-flash|deepseek-v4/.test(name)) { ctx = 1000000; out = 64000; thinking = true; }
  else if (/deepseek-reasoner|deepseek-r1/.test(name)) { ctx = 128000; out = 64000; thinking = true; }
  else if (/deepseek-chat|deepseek-v3/.test(name)) { ctx = 128000; out = 8192; }
  else if (/gemini-(?:2\.5|3|1\.5-pro|2\.0-flash|flash)/.test(name)) { ctx = 1048576; out = 65536; if (/2\.5|gemini-3|thinking/.test(name)) thinking = true; }
  else if (/gpt-5/.test(name)) { ctx = 1047576; out = 64000; thinking = true; }
  else if (/gpt-4\.1/.test(name)) { ctx = 1047576; out = 32768; }
  else if (/^o[134](?:$|[-_.])/.test(name)) { ctx = 200000; out = 100000; thinking = true; }
  else if (/gpt-4o/.test(name)) { ctx = 128000; out = 16384; }
  else if (/claude/.test(name) && /(?:1m|opus-4[-.]6|sonnet-4[-.]6)/.test(name)) { ctx = 1000000; out = 64000; thinking = true; }
  else if (/claude/.test(name) && /(?:opus-4|sonnet-4|3[-.]7|3[-.]5)/.test(name)) { ctx = 200000; out = 64000; if (!/3[-.]5/.test(name)) thinking = true; }
  else if (/qwen-long|glm-4-long|glm-long/.test(name) || (/qwen/.test(name) && /1m/.test(name))) { ctx = 1000000; out = 32768; }
  else if (/minimax|abab6\.5s/.test(name)) { ctx = 1000000; out = 64000; if (/m1|m2|reason/.test(name)) thinking = true; }
  else if (/kimi-k2|kimi-latest|moonshot-v1-auto/.test(name)) { ctx = 256000; out = 32768; }
  else if (/qwen3|qwq|qwen-max|qwen-plus|qwen-turbo|glm-4|glm-z1|doubao/.test(name)) { ctx = 131072; out = 32768; if (/qwen3|qwq|glm-z1/.test(name)) thinking = true; }
  if (suffixCtx !== null) {
   ctx = Math.max(ctx || 0, suffixCtx);
   if (out === null) out = ctx >= 500000 ? 64000 : ctx >= 120000 ? 32768 : 8192;
  }
  const known = !!(ctx || out);
  return {
   known,
   context_window: ctx,
   max_output_tokens: out ? Math.min(128000, out) : null,
   context_label: formatScale(ctx),
   output_label: formatScale(out ? Math.min(128000, out) : null),
   is_thinking: thinking,
   source: known ? 'model_catalog' : 'unknown',
  };
 }
 function service(value) {
  try {
   if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20]/.test(value)) return '';
   const address = new URL(value);
   if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password || address.search || address.hash) return '';
   let route = address.pathname.replace(/\/+$/, '');
   route = route.replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
   return address.origin + route;
  } catch { return ''; }
 }
 const sameService = (left, right) => !!service(left) && service(left) === service(right);
 function requestPath(value) {
  if (!value) return true;
  try {
   const decoded = decodeURIComponent(value);
   return value.length <= 2048 && value.startsWith('/') && !value.startsWith('//') &&
    !/[^\x21-\x7e]|[\\?#]/.test(value) && !/[\\?#\x00-\x20\x7f]/.test(decoded) &&
    !decoded.startsWith('//') && !decoded.split('/').some(part=>part==='.'||part==='..');
  } catch { return false; }
 }
 function endpoints(body) {
  const base = service(body.base_url);
  const custom = body.custom_request_path || '', models = body.models_path || '';
  if (!base || !requestPath(custom) || !requestPath(models)) return null;
  const origin = new URL(base).origin;
  return {
   request:custom ? origin + custom : base + (body.api_protocol === 'responses' ? '/responses' : body.api_protocol === 'anthropic_messages' ? '/messages' : '/chat/completions'),
   models:models ? origin + models : base + '/models',
  };
 }

 function connection(body, hasSavedKey = false) {
  let address;
  try { address = new URL(body.base_url); } catch {}
  const conflictingKey = body.clear_api_key && !!body.api_key;
  const transport = endpoints(body);
  const validAgent = typeof (body.user_agent || '') === 'string' &&
   (body.user_agent || '').length <= 256 && !/[^\x20-\x7e]/.test(body.user_agent || '');
  const valid = !!transport && validAgent && !conflictingKey;
  const hasKey = !!body.api_key || (hasSavedKey && !body.clear_api_key && !Object.hasOwn(body, 'api_key'));
  return {
   body,
   key: JSON.stringify([body.id || '', body.source_connection_id || '', body.provider || 'openai_compatible', body.base_url,
    body.clear_api_key ? {clear: true, key: body.api_key ?? null} : Object.hasOwn(body, 'api_key') ? body.api_key : null,
    body.api_protocol || 'chat_completions', body.custom_request_path || '', body.models_path || '', body.user_agent || '']),
   valid,
   ready: valid && (hasKey || localHost(address?.hostname)),
   hint: conflictingKey ? '填写新密钥与清除旧密钥只能选择一项。' :
    !body.base_url ? '填写服务地址后获取模型。' : !transport ? '请检查服务地址和兼容路径，路径应为同一服务内的完整路径。' :
    !validAgent ? '请求标识请使用 256 字以内的英文、数字或标点。' :
    '填写密钥后自动获取模型；免密服务可直接点击获取。',
  };
 }

 function mount({input, list, toggle, refresh, status, snapshot, current, request, onDispose = () => {}}) {
  let models = [], modelCapabilities = {}, query = '', active = -1, opened = false, disposed = false, disabled = false;
  let revision = 0, controller = null, debounce = null, identity = '', attempted = '';
  const capFor = model => {
   const fromApi = modelCapabilities && typeof modelCapabilities[model] === 'object' ? modelCapabilities[model] : null;
   return fromApi && fromApi.known ? fromApi : inferCapabilities(model);
  };
  const badgeFor = model => {
   const cap = capFor(model);
   if (!cap || !cap.known) return '';
   const parts = [];
   if (cap.context_label) parts.push(`${cap.context_label} 上下文`);
   if (cap.output_label) parts.push(`${cap.output_label} 输出`);
   return parts.join(' · ');
  };
  const listeners = [];
  const listen = (target, event, action) => {
   target.addEventListener(event, action);
   listeners.push(() => target.removeEventListener(event, action));
  };
  const alive = () => !disposed && input.isConnected && current();
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-haspopup', 'listbox');
  input.setAttribute('aria-controls', list.id);
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '可选模型');
  toggle.setAttribute('aria-controls', list.id);
  toggle.setAttribute('aria-haspopup', 'listbox');

  function close() {
   opened = false;
   active = -1;
   list.hidden = true;
   input.setAttribute('aria-expanded', 'false');
   input.removeAttribute('aria-activedescendant');
   toggle.setAttribute('aria-expanded', 'false');
  }
  function choices() {
   return models.filter(model => !query || model.toLocaleLowerCase().includes(query));
  }
  function render() {
   const filtered = choices();
   list.replaceChildren();
   if (active >= filtered.length) active = filtered.length - 1;
   filtered.forEach((model, index) => {
    const option = document.createElement('div');
    option.id = list.id + '-option-' + index;
    option.className = 'moyu-model-option';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(index === active));
    option.dataset.modelValue = model;
    option.textContent = model;
    const badge = badgeFor(model);
    if (badge) option.dataset.capBadge = badge;
    list.append(option);
   });
   if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'moyu-model-empty';
    empty.textContent = models.length ? '没有匹配的模型，可保留手动填写的名称。' : '暂无可选模型，可手动填写名称。';
    list.append(empty);
   }
   list.hidden = !opened;
   input.setAttribute('aria-expanded', String(opened));
   toggle.setAttribute('aria-expanded', String(opened));
   const selected = list.querySelector('[aria-selected="true"]');
   if (selected && opened) {
    input.setAttribute('aria-activedescendant', selected.id);
    selected.scrollIntoView({block: 'nearest'});
   } else input.removeAttribute('aria-activedescendant');
  }
  function open() {
   if (!alive() || disabled || input.disabled) return;
   opened = true;
   render();
  }
  function select(model) {
   input.value = model;
   query = '';
   close();
   const badge = badgeFor(model);
   if (badge) show(`已选择 ${model}（已识别 ${badge}，设为默认写作模型后自动按最大能力创作）`, 'success');
   input.dispatchEvent(new Event('input', {bubbles: true}));
   input.dispatchEvent(new Event('change', {bubbles: true}));
   close();
   input.focus();
  }
  function abort(clear = false) {
   clearTimeout(debounce);
   debounce = null;
   ++revision;
   controller?.abort();
   controller = null;
   refresh.disabled = disabled;
   input.setAttribute('aria-busy', 'false');
   if (clear) {
    models = [];
    modelCapabilities = {};
    query = '';
    close();
    list.replaceChildren();
   }
  }
  function show(message, state) {
   status.hidden = !message;
   status.textContent = message;
   status.dataset.state = state;
  }
  async function load(force = false) {
   clearTimeout(debounce);
   debounce = null;
   if (!alive() || disabled) return;
   const submitted = snapshot();
   if (!submitted.valid || (!force && !submitted.ready)) {
    show(submitted.hint, 'untested');
    return;
   }
   if (controller && identity === submitted.key) return;
   if (!force && attempted === submitted.key) return;
   abort();
   identity = submitted.key;
   attempted = submitted.key;
   const token = revision, pending = new AbortController();
   controller = pending;
   refresh.disabled = true;
   input.setAttribute('aria-busy', 'true');
   show('正在获取模型列表…', 'loading');
   const valid = () => alive() && token === revision && submitted.key === snapshot().key;
   let timedOut = false;
   const timeout = setTimeout(() => { timedOut = true; pending.abort(); }, 30000);
   try {
    const result = await request(submitted.body, pending.signal);
    if (!valid()) return;
    if (!Array.isArray(result.models)) throw new Error('服务返回的模型列表格式不正确。');
    models = [...new Set(result.models.filter(model => typeof model === 'string')
     .map(model => model.trim()).filter(model => model && model.length <= 200 && !/[\x00-\x1f\x7f]/.test(model)))].slice(0, 1000);
    modelCapabilities = result.model_capabilities && typeof result.model_capabilities === 'object' ? result.model_capabilities : {};
    query = ''; active = -1;
    render();
    const recognized = models.filter(m => capFor(m).known).length;
    show(models.length ? `已获取 ${models.length} 个模型${recognized ? `（已读取 ${recognized} 个模型上下文能力）` : ''}。` : '服务未提供可选模型，请手动填写模型名称。', 'success');
    refresh.textContent = '刷新模型';
   } catch (error) {
    if (valid()) {
     models = [];
     render();
     show(timedOut ? '获取模型列表超时，请重试。' : `获取模型列表失败：${error.message || '连接中断，请重试。'}`, 'failed');
     refresh.textContent = '重新获取';
    }
   } finally {
    clearTimeout(timeout);
    if (token === revision) {
     controller = null;
     input.setAttribute('aria-busy', 'false');
     refresh.disabled = disabled;
    }
   }
  }
  function changed({immediate = false, suppress = false, reset = false} = {}) {
   if (!alive()) return;
   const next = snapshot();
   if (reset || next.key !== identity) {
    abort(true);
    identity = next.key;
    attempted = '';
    refresh.textContent = '获取模型列表';
    show(next.hint, 'untested');
   }
   if (suppress) {
    abort();
    attempted = next.key;
    return;
   }
   if (disabled || !next.ready || attempted === next.key || controller) return;
   clearTimeout(debounce);
   if (immediate) void load();
   else debounce = setTimeout(() => { void load(); }, 600);
  }
  function setDisabled(value, {clear = false} = {}) {
   const wasDisabled = disabled, interrupted = !!controller;
   disabled = value;
   if (value) {
    abort(clear); close();
    if (clear || interrupted) attempted = '';
    if (interrupted && !clear) show('模型列表获取已暂停。', 'untested');
   }
   refresh.disabled = value || !!controller;
   toggle.disabled = value;
   if (wasDisabled && !value) changed();
  }
  function dispose() {
   if (disposed) return;
   disposed = true;
   abort(true);
   identity = '';
   attempted = '';
   observer.disconnect();
   listeners.splice(0).forEach(remove => remove());
   onDispose();
  }
  listen(input, 'input', () => { query = input.value.trim().toLocaleLowerCase(); active = -1; open(); });
  listen(input, 'focus', () => { if (models.length) open(); });
  listen(input, 'keydown', event => {
   if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    const count = choices().length;
    opened = true;
    active = count ? active < 0 ? (event.key === 'ArrowDown' ? 0 : count - 1) :
     (active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count : -1;
    render();
   } else if (event.key === 'Enter' && opened && active >= 0) {
    event.preventDefault();
    const model = choices()[active];
    if (model) select(model);
   } else if (event.key === 'Escape' && opened) {
    event.preventDefault();
    event.stopPropagation();
    close();
   } else if (event.key === 'Tab') close();
  });
  listen(toggle, 'click', () => { if (opened) close(); else { query = ''; input.focus(); open(); } });
  listen(list, 'mousedown', event => { if (event.target.closest('[role="option"]')) event.preventDefault(); });
  listen(list, 'click', event => {
   const option = event.target.closest('[role="option"]');
   if (option && list.contains(option)) select(option.dataset.modelValue);
  });
  listen(refresh, 'click', () => { void load(true); });
  listen(document, 'pointerdown', event => {
   if (!input.parentElement?.contains(event.target)) close();
  });
  if (input.parentElement) {
   listen(input.parentElement, 'focusout', event => {
    if (!input.parentElement?.contains(event.relatedTarget)) close();
   });
  }
  const observer = new MutationObserver(() => { if (!input.isConnected) dispose(); });
  observer.observe(document.body, {childList: true, subtree: true});
  close();
  return {changed, setDisabled, dispose, getCapabilities: capFor};
 }
 globalThis.MoyuModelPicker = {connection, mount, sameService, providers, endpoints, inferCapabilities, formatScale};
})();
