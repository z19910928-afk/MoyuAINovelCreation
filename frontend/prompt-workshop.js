'use strict';
/* 墨屿提示词工坊面板（原生脚本，无构建，无框架）。
 *
 * 依赖 app.js 暴露的全局：views / esc / toast（以及可选 chapter / state / retrievalProfile / materialControls）。
 * 数据面：
 *   GET    /api/prompt-templates                      列表
 *   POST   /api/prompt-templates                      新建自定义模板
 *   PUT    /api/prompt-templates/{id}                 改名称/正文（仅自定义）
 *   DELETE /api/prompt-templates/{id}                 删除（仅自定义）
 *   POST   /api/prompt-templates/{id}/reset           恢复出厂正文
 *   GET    /api/studio/prompt-workshop/catalog        8 套墨屿大师套装 + 12 枚技法积木 + 变量契约
 *   POST   /api/studio/prompt-workshop/apply-suite    一键启用整套或单项大师模板
 *   POST   /api/studio/prompt-workshop/restore-all    一键清除全部自定义覆盖恢复出厂
 *   GET    /api/studio/prompt-workshop/export         导出自定义提示词 JSON 包
 *   POST   /api/studio/prompt-workshop/import         导入自定义提示词 JSON 包
 *
 * 兼容契约：
 * - 左侧列表保持 .prompt-row / .prompt-group-head / .prompt-badge--builtin|custom|override|effective
 *   的原始语义，空库时正好 22 条内置模板、0 覆盖徽章。
 * - 顶部大师套装舱使用独立类名（.prompt-pack-card / .prompt-pack-active-tag），不污染列表计数与徽章统计。
 */
(function () {
  const GROUP_ORDER = ['ai.task', 'ai.common', 'chat', 'planning', 'revision', 'probe', 'other'];
  const GROUP_LABELS = {
    'ai.task': 'AI 任务指令',
    'ai.common': 'AI 通用片段',
    chat: '写作总管对话',
    planning: '创作规划',
    revision: '候选整理',
    probe: '连接测试',
    other: '其他'
  };
  const CREATIVE_DIAG_ACTIONS = new Set([
    'ai.system', 'ai.task.continue', 'ai.task.polish', 'ai.task.outline',
    'ai.task.scene', 'ai.task.brainstorm', 'ai.task.semantic_review', 'planning.stage'
  ]);
  const PREVIEWABLE_TASKS = new Set([
    'continue', 'polish', 'outline', 'scene', 'summary', 'check',
    'brainstorm', 'chapter_analysis', 'semantic_review'
  ]);

  const OFFLINE_TEXT = '无法连接本机服务，提示词工坊暂时不可用。请先启动墨屿本地服务，再点击「刷新」；离线时仍可继续写作，本面板不会改动任何稿件。';
  const BUILTIN_HINT = '内置模板受保护，请另存为自定义模板或重置。';
  const INACTIVE_HINT = '同动作已有生效版本，本条不会生效';

  let templates = [];
  let promptRevision = null;
  let catalog = { active_suite_id: null, suites: [], snippets: [], action_specs: {} };
  let packsExpanded = true;
  let showAllSnippets = false;
  let selectedId = null;
  let creating = false;
  let loading = false;
  let busy = false;
  let errorText = '';
  let actionError = '';
  let filterText = '';
  let draftName = '';
  let draftBody = '';
  let draftAction = '';
  let requestSequence = 0;
  let mutateToken = 0;
  let mountedRoot = null;
  let observer = null;

  /* ---------- 数据读取与分析 ---------- */

  function groupOf(action) {
    const value = String(action || '');
    if (value.indexOf('ai.task.') === 0) return 'ai.task';
    if (value.indexOf('ai.') === 0) return 'ai.common';
    if (value.indexOf('chat.') === 0) return 'chat';
    if (value.indexOf('planning.') === 0) return 'planning';
    if (value.indexOf('revision.') === 0) return 'revision';
    if (value.indexOf('probe.') === 0) return 'probe';
    return 'other';
  }

  function isTemplate(value) {
    return Boolean(value) && typeof value === 'object' &&
      typeof value.id === 'string' && value.id !== '' &&
      typeof value.action === 'string' &&
      typeof value.name === 'string' &&
      typeof value.body === 'string';
  }

  function compareTemplates(left, right) {
    const g1 = GROUP_ORDER.indexOf(groupOf(left.action));
    const g2 = GROUP_ORDER.indexOf(groupOf(right.action));
    if (g1 !== g2) return g1 - g2;
    if (left.action !== right.action) return left.action < right.action ? -1 : 1;
    if (Boolean(left.is_builtin) !== Boolean(right.is_builtin)) return left.is_builtin ? -1 : 1;
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  }

  function current() {
    return templates.find(item => item.id === selectedId) || null;
  }

  function builtinFor(action) {
    return templates.find(item => item.is_builtin && item.action === action) || null;
  }

  function customsFor(action) {
    return templates.filter(item => !item.is_builtin && item.action === action);
  }

  function rowOrder(template) {
    return typeof template._order === 'number' ? template._order : 0;
  }

  function recencyCompare(left, right) {
    // 书库使用统一的 UTC 时间文本。Date.parse 会丢掉毫秒以下的差别。
    const t1 = String(left.updated_at || '');
    const t2 = String(right.updated_at || '');
    if (t1 !== t2) return t1 > t2 ? 1 : -1;
    return rowOrder(left) - rowOrder(right);
  }

  function effectiveCustomFor(action) {
    let winner = null;
    customsFor(action).forEach(item => {
      if (!winner || recencyCompare(item, winner) > 0) winner = item;
    });
    return winner;
  }

  function isEffective(template) {
    if (!template || template.is_builtin) return false;
    const info = effectiveInfo(template);
    return Boolean(info) && info.active;
  }

  function effectiveInfo(template) {
    if (!template) return null;
    const action = template.action;
    const customs = customsFor(action);
    const winner = effectiveCustomFor(action);
    if (!builtinFor(action)) {
      return { active: false, orphan: true, winner: winner, customs: customs };
    }
    if (template.is_builtin) {
      return { active: customs.length === 0, orphan: false, winner: winner, customs: customs };
    }
    return {
      active: Boolean(winner) && winner.id === template.id,
      orphan: false,
      winner: winner,
      customs: customs
    };
  }

  function overriddenActions() {
    const set = new Set();
    templates.forEach(item => {
      if (item.is_builtin) return;
      if (!templates.some(other => other.is_builtin && other.action === item.action)) return;
      set.add(item.action);
    });
    return set;
  }

  function formatTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    try {
      return date.toLocaleString('zh-CN', { hour12: false });
    } catch (error) {
      return String(value);
    }
  }

  function actionSpec(action) {
    const specs = catalog && catalog.action_specs ? catalog.action_specs : {};
    return specs[String(action || '').trim()] || null;
  }

  function checkPlaceholders(action, body) {
    const spec = actionSpec(action);
    const matches = Array.from(String(body || '').matchAll(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g))
      .map(m => m[1]);
    const found = [...new Set(matches)];
    if (!spec) return { known: false, found, allowed: [], required: [], unknown: [], missing: [] };
    const allowed = Array.isArray(spec.allowed_vars) ? spec.allowed_vars : [];
    const required = Array.isArray(spec.required_vars) ? spec.required_vars : [];
    return {
      known: true,
      found,
      allowed,
      required,
      unknown: found.filter(v => !allowed.includes(v)),
      missing: required.filter(v => !found.includes(v))
    };
  }

  function evaluateCraftQuality(action, body) {
    const text = String(body || '');
    const chars = Array.from(text.replace(/\s+/g, '')).length;
    const checks = [
      { key: 'role', label: '人设/边界', pass: /作家|主编|编辑|POV|视角|知情|认知|正典|事实/.test(text) },
      { key: 'structure', label: '冲突/节拍', pass: /冲突|阻力|代价|节拍|转折|推进|闭环|分场|目标/.test(text) },
      { key: 'deslop', label: '去AI味', pass: /AI|套话|总结|电报|副词|潜台词|滤镜|瞳孔|仿佛|嘴角|动作节拍|白描/.test(text) },
      { key: 'hook', label: '钩子/张力', pass: /钩子|悬念|反转|卡点|异变|伏笔|回声|证据/.test(text) },
      { key: 'depth', label: '细则充分度', pass: chars >= 120 }
    ];
    const score = checks.filter(c => c.pass).length;
    const level = score >= 5 ? '大师级' : score >= 3 ? '进阶可用' : '偏单薄（建议升级大师版）';
    return { chars, checks, score, total: checks.length, level };
  }

  function flagshipSuite() {
    const suites = Array.isArray(catalog.suites) ? catalog.suites : [];
    return suites.find(s => s.id === 'flagship-deslop-serial') || suites[0] || null;
  }

  function activeSuite() {
    const suites = Array.isArray(catalog.suites) ? catalog.suites : [];
    return suites.find(s => s.id === catalog.active_suite_id) || null;
  }

  /* ---------- 草稿状态 ---------- */

  function isDirty() {
    if (creating) {
      return draftAction.trim() !== '' || draftName.trim() !== '' || draftBody.trim() !== '';
    }
    const template = current();
    if (!template || template.is_builtin) return false;
    return draftName !== String(template.name) || draftBody !== String(template.body);
  }

  registerWorkspaceExitCheck('prompt-workshop', () => isDirty() || busy ||
    !!document.querySelector('[data-prompt-modal] [data-import-json]')?.value.trim());

  function mayDiscardDraft() {
    return !isDirty() || confirm('模板有未保存的修改，继续会放弃本次编辑。是否继续？');
  }

  function syncDraft() {
    const template = current();
    draftName = template ? String(template.name) : '';
    draftBody = template ? String(template.body) : '';
    if (!creating) draftAction = '';
  }

  function pickDefault() {
    const activeContinue = effectiveCustomFor('ai.task.continue');
    const preferred = activeContinue ||
      templates.find(item => item.is_builtin && item.action === 'ai.task.continue') ||
      templates.find(item => item.is_builtin) || templates[0];
    selectedId = preferred ? preferred.id : null;
  }

  /* ---------- 片段渲染 ---------- */

  function loadingHtml(text) {
    return '<div class="prompt-loading" role="status"><span class="prompt-spinner" aria-hidden="true"></span>' +
      esc(text) + '</div>';
  }

  function errorHtml(compact) {
    return '<div class="prompt-state prompt-state--error" role="alert">' +
      '<strong>暂时读不到提示词模板</strong><p>' + esc(errorText) + '</p>' +
      '<button type="button" class="ghost-btn" data-prompt-refresh>重新加载</button>' +
      (compact ? '' : '<p class="prompt-meta">模板保存在本机 SQLite 里，服务恢复后修改仍然在。</p>') +
      '</div>';
  }

  function effectiveStateHtml(template) {
    const info = effectiveInfo(template);
    if (!info) return '';
    const others = info.customs.length - (info.active && !template.is_builtin ? 1 : 0);
    let text = '';
    let state = info.active ? 'yes' : 'no';
    if (info.orphan) {
      state = 'none';
      text = '该动作没有内置模板：本条自定义不覆盖任何内置版本，只有流程主动调用这个动作时才会用到它。';
    } else if (template.is_builtin) {
      text = info.active
        ? '当前动作没有自定义模板，内置模板正在生效。'
        : '当前动作由自定义模板「' + info.winner.name + '」生效，内置模板不参与渲染。';
    } else if (info.active) {
      text = '本条自定义模板正在生效，渲染时使用它。' +
        (others > 0 ? '同动作其余 ' + others + ' 条自定义不会生效。' : '');
    } else {
      text = '同动作已有生效版本「' + info.winner.name + '」，本条不会生效；保存后本条会成为生效版本。';
    }
    return '<p class="prompt-effective' + (info.active ? ' prompt-effective--active' : '') +
      '" data-prompt-effective-state data-prompt-effective="' + state + '">' +
      esc(text) + '</p>';
  }

  function badgeHtml(template) {
    if (template.is_builtin) {
      let html = '<span class="prompt-badge prompt-badge--builtin">内置</span>';
      if (overriddenActions().has(template.action)) {
        html += '<span class="prompt-badge prompt-badge--override" title="同动作的自定义模板会覆盖它">被覆盖</span>';
      }
      return html;
    }
    let html = '<span class="prompt-badge prompt-badge--custom">自定义</span>';
    if (isEffective(template)) {
      html += '<span class="prompt-badge prompt-badge--effective" data-prompt-effective-badge' +
        ' title="渲染时使用这一条">生效中</span>';
    }
    return html;
  }

  function rowHtml(template) {
    const active = !creating && template.id === selectedId;
    const customs = customsFor(template.action);
    const shadowed = !template.is_builtin && !isEffective(template) && customs.length > 1;
    const shadowNote = builtinFor(template.action)
      ? INACTIVE_HINT
      : '同动作共 ' + customs.length + ' 条自定义模板，渲染时只有最新保存的一条会被调用';
    return '<button type="button" class="prompt-row' + (active ? ' is-active' : '') +
      '" data-prompt-id="' + esc(template.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
      '<span class="prompt-row-main"><span class="prompt-row-name">' + esc(template.name) + '</span>' +
      '<code class="prompt-row-action">' + esc(template.action) + '</code>' +
      (shadowed ? '<span class="prompt-row-note" data-prompt-inactive>' + esc(shadowNote) + '</span>' : '') +
      '</span>' +
      '<span class="prompt-row-side">' + badgeHtml(template) + '</span></button>';
  }

  function filteredTemplates() {
    const needle = filterText.trim().toLowerCase();
    if (!needle) return templates;
    return templates.filter(item =>
      (item.name + ' ' + item.action).toLowerCase().indexOf(needle) !== -1);
  }

  function listHtml() {
    if (!templates.length) {
      if (loading) return loadingHtml('正在读取提示词模板…');
      if (errorText) return errorHtml(true);
      return '<div class="prompt-state"><strong>还没有任何提示词模板</strong>' +
        '<p>启动后端服务后，墨屿会自动写入内置模板；也可以点「新建模板」自己加一条。</p></div>';
    }
    const items = filteredTemplates();
    if (!items.length) {
      return '<div class="prompt-state"><strong>没有匹配的模板</strong>' +
        '<p>换个关键词，或清空筛选后重试。</p></div>';
    }
    const groups = new Map();
    items.forEach(item => {
      const key = groupOf(item.action);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    return GROUP_ORDER.filter(key => groups.has(key)).map(key => {
      const rows = groups.get(key);
      return '<div class="prompt-group"><div class="prompt-group-head"><span>' +
        esc(GROUP_LABELS[key]) + '</span><small>' + rows.length + '</small></div>' +
        rows.map(rowHtml).join('') + '</div>';
    }).join('');
  }

  function packsShelfHtml() {
    const suites = Array.isArray(catalog.suites) ? catalog.suites : [];
    if (!suites.length) return '';
    const active = activeSuite();
    const customCount = templates.filter(t => !t.is_builtin).length;
    const statusText = active
      ? '当前已激活全链路大师套装：' + active.name + '（随时可一键切换其他流派或微调任意单条）'
      : customCount > 0
        ? '当前正在使用你自定义的 ' + customCount + ' 条提示词覆盖（也可以随时一键切换为下方任一大师创作套装）'
        : '纯净出厂默认模板生效中：全书红线由单书「📌 开书确诊立项宪章」独立注入绝不跨书串味（也可随时一键启用下方大师套装）。';
    const builtinSlotCount = templates.filter(t => t.is_builtin).length;
    return '<section class="prompt-packs-shelf" data-prompt-packs-shelf>' +
      '<div class="prompt-packs-head">' +
        '<div class="prompt-packs-title">' +
          '<strong>🏆 墨屿 · 大师创作提示词套装库（' + suites.length + ' 套）</strong>' +
          '<p class="prompt-packs-status">' + esc(statusText) + '</p>' +
        '</div>' +
        '<div class="prompt-packs-tools">' +
          '<button type="button" class="ghost-btn" data-prompt-export' + (customCount ? '' : ' disabled title="先启用套装或新建自定义模板后再导出"') + '>📦 导出包</button>' +
          '<button type="button" class="ghost-btn" data-prompt-import>📥 导入包</button>' +
          (customCount ? '<span class="prompt-packs-divider" aria-hidden="true"></span><button type="button" class="ghost-btn prompt-restore-danger-btn" data-prompt-restore-all>↺ 全部恢复出厂</button>' : '') +
          '<button type="button" class="ghost-btn" data-prompt-toggle-packs>' + (packsExpanded ? '收起套装库 ▴' : '展开 8 套大师套装 ▾') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="prompt-workshop-charter-strip" role="status"><span class="prompt-charter-dot" aria-hidden="true"></span><span>单书立项宪章独立隔离生效 · 覆盖 <strong>' + builtinSlotCount + '</strong> 个标准提示词槽位（自定义 <strong>' + customCount + '</strong> 条）</span></div>' +
      (packsExpanded ? '<div class="prompt-packs-grid">' + suites.map(suite => {
        const isCurrent = catalog.active_suite_id === suite.id;
        return '<article class="prompt-pack-card' + (isCurrent ? ' is-applied' : '') + '" data-pack-id="' + esc(suite.id) + '">' +
          '<div class="prompt-pack-top">' +
            '<span class="prompt-pack-badge">' + esc(suite.badge) + '</span>' +
            (isCurrent ? '<span class="prompt-pack-active-tag">✓ 正在生效</span>' : '<span class="prompt-pack-count">覆盖 ' + suite.action_count + ' 个环节</span>') +
          '</div>' +
          '<h4 class="prompt-pack-name">' + esc(suite.name) + '</h4>' +
          '<p class="prompt-pack-channel">' + esc(suite.channel) + '</p>' +
          '<p class="prompt-pack-summary">' + esc(suite.summary) + '</p>' +
          '<div class="prompt-pack-tags">' + (suite.tags || []).map(tag => '<span class="prompt-pack-tag">' + esc(tag) + '</span>').join('') + '</div>' +
          '<p class="prompt-pack-source">核心技法：' + esc((suite.sources || []).join(' · ')) + '</p>' +
          '<div class="prompt-pack-actions">' +
            '<button type="button" class="ghost-btn" data-pack-preview="' + esc(suite.id) + '">👁️ 预览全套</button>' +
            '<button type="button" class="ghost-btn ' + (isCurrent ? 'is-reapply' : 'prompt-pack-apply-btn') + '" data-pack-apply="' + esc(suite.id) + '"' + (busy ? ' disabled' : '') + '>' + (isCurrent ? '重新应用' : '启用此套装') + '</button>' +
          '</div>' +
        '</article>';
      }).join('') + '</div>' : '') +
    '</section>';
  }

  function actionGuideHtml(action, body, editable) {
    const spec = actionSpec(action);
    const check = checkPlaceholders(action, body);
    const usage = spec ? spec.usage : '自定义动作：只有对应工作流显式按此动作名调用时才会触发。';
    const chips = spec && Array.isArray(spec.allowed_vars) && spec.allowed_vars.length
      ? '<div class="prompt-var-chips"><span>可用占位符' + (editable ? '（点击插入）' : '') + '：</span>' +
        spec.allowed_vars.map(v => '<button type="button" class="prompt-var-chip" data-insert-var="{{' + esc(v) + '}}"' + (editable ? '' : ' disabled') + '>{{' + esc(v) + '}}</button>').join('') +
        '</div>'
      : '<div class="prompt-var-chips"><span>占位符说明：本动作无需手写 {{变量}}，小说上下文与手稿会由系统自动注入。</span></div>';
    let warnHtml = '';
    if (check.known && (check.unknown.length || check.missing.length)) {
      const msgs = [];
      if (check.unknown.length) {
        msgs.push('发现本动作不支持的占位符：' + check.unknown.map(v => '{{' + v + '}}').join('、') + '（正式调用 AI 时可能触发缺少变量报错，建议删除）。');
      }
      if (check.missing.length) {
        msgs.push('缺少必填占位符：' + check.missing.map(v => '{{' + v + '}}').join('、') + '（请点击上方胶囊补回，否则渲染会失败）。');
      }
      warnHtml = '<p class="prompt-var-warn" data-prompt-var-warn>⚠️ ' + esc(msgs.join(' ')) + '</p>';
    }
    return '<div class="prompt-action-guide">' +
      '<p class="prompt-action-usage"><strong>调用时机：</strong>' + esc(usage) + '</p>' +
      chips + warnHtml + '</div>';
  }

  function qualityBarHtml(action, body) {
    if (!CREATIVE_DIAG_ACTIONS.has(String(action || ''))) return '';
    const diag = evaluateCraftQuality(action, body);
    return '<div class="prompt-quality-bar" data-prompt-quality-bar>' +
      '<div class="prompt-quality-head"><strong>写作指令深度诊断：' + diag.score + ' / ' + diag.total + ' · ' + esc(diag.level) + '</strong><span>' + diag.chars + ' 字</span></div>' +
      '<div class="prompt-quality-pills">' + diag.checks.map(c =>
        '<span class="prompt-quality-pill' + (c.pass ? ' is-pass' : '') + '">' + (c.pass ? '✓ ' : '○ ') + esc(c.label) + '</span>'
      ).join('') + '</div></div>';
  }

  function snippetsBarHtml(action, editable) {
    if (!editable) return '';
    const all = Array.isArray(catalog.snippets) ? catalog.snippets : [];
    if (!all.length) return '';
    const relevant = all.filter(item => Array.isArray(item.actions) && item.actions.includes(action));
    const shown = showAllSnippets || !relevant.length ? all : relevant;
    return '<div class="prompt-snippets-box" data-prompt-snippets>' +
      '<div class="prompt-snippets-head">' +
        '<strong>🧩 墨屿写作技法积木（点击一键追加到正文）</strong>' +
        (relevant.length && relevant.length < all.length
          ? '<button type="button" class="ghost-btn prompt-mini-btn" data-prompt-toggle-snippets>' + (showAllSnippets ? '仅看当前动作推荐（' + relevant.length + '）' : '展开全部 12 枚积木') + '</button>'
          : '') +
      '</div>' +
      '<div class="prompt-snippets-grid">' + shown.map(item =>
        '<button type="button" class="prompt-snippet-chip" data-insert-snippet="' + esc(item.id) + '" title="' + esc(item.summary + '（技法：' + item.source + '）') + '">' +
        '<span>＋ ' + esc(item.title) + '</span><small>' + esc(item.category) + '</small></button>'
      ).join('') + '</div></div>';
  }

  function fieldHtml(id, label, inputHtml, hint, hintAttr) {
    return '<div class="prompt-field"><label for="' + id + '">' + esc(label) + '</label>' +
      inputHtml +
      (hint ? '<p class="prompt-hint"' + (hintAttr || '') + '>' + esc(hint) + '</p>' : '') +
      '</div>';
  }

  function createActionHint(rawAction) {
    const action = String(rawAction || '').trim();
    const parts = [];
    const existing = action ? builtinFor(action) : null;
    if (existing) {
      parts.push('该动作已有内置模板「' + existing.name + '」：保存后你的版本会覆盖它，内置正文保持不变。');
    }
    const winner = action ? effectiveCustomFor(action) : null;
    if (winner) {
      parts.push('该动作已有 ' + customsFor(action).length + ' 条自定义模板，当前生效的是「' +
        winner.name + '」；保存后本条会成为新的生效版本。');
    }
    return parts.length ? parts.join('')
      : '动作名是程序调用模板时用的键，例如 ai.task.continue；填错的动作不会被任何流程使用。';
  }

  function createFormHtml() {
    const action = draftAction.trim();
    return '<div class="prompt-editor-inner">' +
      '<div class="prompt-editor-head"><div><h3>新建自定义模板</h3>' +
      '<p class="prompt-subtitle">保存后会立刻参与提示词渲染。</p></div>' +
      '<span class="prompt-badge prompt-badge--custom">未保存</span></div>' +
      fieldHtml('promptAction', '动作',
        '<input id="promptAction" data-prompt-action value="' + esc(draftAction) +
        '" placeholder="例如 ai.task.continue" autocomplete="off" spellcheck="false">',
        createActionHint(action), ' data-prompt-action-hint') +
      actionGuideHtml(action, draftBody, true) +
      fieldHtml('promptName', '名称',
        '<input id="promptName" data-prompt-name value="' + esc(draftName) +
        '" maxlength="120" placeholder="给作者看的名字" autocomplete="off">') +
      snippetsBarHtml(action, true) +
      fieldHtml('promptBody', '正文',
        '<textarea id="promptBody" data-prompt-body rows="16" spellcheck="false" ' +
        'placeholder="在这里写提示词正文；可点击上方「写作技法积木」一键拼装专业创作规则">' +
        escTextarea(draftBody) + '</textarea>') +
      (actionError ? '<div class="prompt-state prompt-state--error" role="alert"><strong>' +
        esc(actionError) + '</strong></div>' : '') +
      '<div class="prompt-editor-foot"><span class="prompt-dirty" data-prompt-dirty aria-live="polite"></span>' +
      '<div class="prompt-actions">' +
      '<button type="button" class="ghost-btn" data-prompt-cancel-create>取消</button>' +
      '<button type="button" class="primary-btn" data-prompt-save>创建模板</button>' +
      '</div></div></div>';
  }

  function editorHtml() {
    if (creating) return createFormHtml();
    const template = current();
    if (!template) {
      return '<div class="prompt-state"><strong>从左侧选择一个模板</strong>' +
        '<p>内置模板可以直接查看与复制；也可以在上方一键启用墨屿大师创作套装，立刻大幅提升写作质量。</p></div>';
    }
    const builtin = Boolean(template.is_builtin);
    const action = String(template.action);
    const canReset = builtin || Boolean(builtinFor(action));
    const coveredBy = builtin ? customsFor(action) : [];
    const coverageWinner = builtin ? effectiveCustomFor(action) : null;
    const flagship = flagshipSuite();
    const canUpgradeSingle = Boolean(flagship && flagship.templates && flagship.templates[action]);
    const previewTask = action.indexOf('ai.task.') === 0 ? action.slice(8) : (action === 'ai.system' ? 'continue' : '');
    const canLivePreview = PREVIEWABLE_TASKS.has(previewTask);
    const protection = builtin
      ? '<div class="prompt-protect" data-prompt-protect><p>内置模板只读：正文与名称不能直接修改、也不能删除。' +
        (coveredBy.length
          ? '当前已被自定义模板「' + esc(coverageWinner ? coverageWinner.name : coveredBy[0].name) +
            '」覆盖' +
            (coveredBy.length > 1
              ? '（同动作共 ' + coveredBy.length + ' 条自定义，只有最新保存的那条生效）'
              : '') + '，渲染时用它。'
          : '需要改动请「另存为自定义」，或直接一键升级为墨屿大师版。') + '</p>' +
        (canUpgradeSingle ? '<button type="button" class="primary-btn prompt-mini-btn" data-prompt-upgrade-single="' + esc(action) + '">✨ 用大师版升级本项</button>' : '') +
        '</div>'
      : '';
    return '<div class="prompt-editor-inner">' +
      '<div class="prompt-editor-head"><div><h3>' + esc(template.name) + '</h3>' +
      '<p class="prompt-subtitle"><code>' + esc(action) + '</code>' +
      (template.updated_at ? ' · 更新于 ' + esc(formatTime(template.updated_at)) : '') +
      ' · v' + esc(String(template.version == null ? 1 : template.version)) + '</p>' +
      effectiveStateHtml(template) + '</div>' +
      badgeHtml(template) + '</div>' + protection +
      actionGuideHtml(action, draftBody, !builtin) +
      qualityBarHtml(action, draftBody) +
      fieldHtml('promptName', '名称',
        '<input id="promptName" data-prompt-name value="' + esc(draftName) + '" maxlength="120"' +
        (builtin ? ' readonly' : '') + ' autocomplete="off">') +
      snippetsBarHtml(action, !builtin) +
      fieldHtml('promptBody', '正文',
        '<textarea id="promptBody" data-prompt-body rows="18" spellcheck="false"' +
        (builtin ? ' readonly' : '') + '>' + escTextarea(draftBody) + '</textarea>',
        builtin ? '只读：可点「用大师版升级本项」或「另存为自定义」后自由精修。' : '修改并点击「保存」后立即在所有写作、润色、大纲与编辑部任务中生效。') +
      (actionError ? '<div class="prompt-state prompt-state--error" role="alert"><strong>' +
        esc(actionError) + '</strong></div>' : '') +
      '<div class="prompt-editor-foot"><span class="prompt-dirty" data-prompt-dirty aria-live="polite"></span>' +
      '<div class="prompt-actions">' +
      (!builtin && builtinFor(action) ? '<button type="button" class="ghost-btn" data-prompt-compare>🔍 对比出厂原文</button>' : '') +
      (canLivePreview ? '<button type="button" class="ghost-btn" data-prompt-live-preview="' + esc(previewTask) + '">🧪 结合当前章实测预览</button>' : '') +
      '<button type="button" class="primary-btn" data-prompt-save' +
      (builtin ? ' disabled title="内置模板不可直接修改，请另存为自定义"' : '') + '>保存</button>' +
      (builtin ? '<button type="button" class="ghost-btn" data-prompt-clone>另存为自定义</button>' : '') +
      '<button type="button" class="ghost-btn" data-prompt-reset' +
      (canReset ? '' : ' disabled title="该动作没有内置模板，无法重置"') + '>重置为默认</button>' +
      '<button type="button" class="ghost-btn danger-btn" data-prompt-delete' +
      (builtin ? ' disabled title="内置模板不可删除"' : '') + '>删除</button>' +
      '</div></div></div>';
  }

  function toolbarHtml() {
    const builtinCount = templates.filter(item => item.is_builtin).length;
    const customCount = templates.length - builtinCount;
    const overrides = overriddenActions().size;
    const parts = [templates.length + ' 个模板', builtinCount + ' 内置', customCount + ' 自定义'];
    if (overrides) parts.push(overrides + ' 个动作被自定义覆盖');
    return '<div class="prompt-toolbar">' +
      '<input class="prompt-search" data-prompt-filter value="' + esc(filterText) +
      '" placeholder="按名称或动作筛选…" aria-label="筛选提示词模板" autocomplete="off">' +
      '<span class="prompt-count" data-prompt-count>' + esc(parts.join(' · ')) + '</span>' +
      '<div class="prompt-toolbar-actions">' +
      '<button type="button" class="ghost-btn" data-prompt-refresh>↻ 刷新</button>' +
      '<button type="button" class="primary-btn" data-prompt-new>＋ 新建模板</button>' +
      '</div></div>';
  }

  function renderPanel() {
    const root = mountedRoot;
    if (!root || !root.isConnected) return;
    root.dataset.promptState = busy ? 'busy' : (loading && !templates.length ? 'loading' : (errorText ? 'error' : 'ready'));
    root.setAttribute('aria-busy', busy || (loading && !templates.length) ? 'true' : 'false');
    root.innerHTML = packsShelfHtml() + toolbarHtml() +
      '<div class="prompt-layout">' +
      '<aside class="prompt-list" aria-label="模板列表">' + listHtml() + '</aside>' +
      '<section class="prompt-editor" aria-label="模板编辑">' + editorHtml() + '</section>' +
      '</div>';
    updateControls();
  }

  /* 只改按钮、脏标记与实时诊断，不重建 DOM，避免打断输入。 */
  function updateControls() {
    const root = mountedRoot;
    if (!root) return;
    // 请求期间仍显示未保存提示，读回书库内容后再清除。
    const dirty = isDirty();
    const dirtyNode = root.querySelector('[data-prompt-dirty]');
    if (dirtyNode) dirtyNode.textContent = dirty ? '有未保存的修改' : '';
    if (busy || loading) {
      root.querySelectorAll('input, textarea, button, select').forEach(control => { control.disabled = true; });
      return;
    }
    const save = root.querySelector('[data-prompt-save]');
    if (save) {
      if (creating) {
        save.disabled = busy || !draftAction.trim() || !draftName.trim() || !draftBody.trim();
      } else {
        const template = current();
        save.disabled = busy || !template || template.is_builtin || !dirty;
      }
    }
    const refresh = root.querySelector('[data-prompt-refresh]');
    if (refresh) refresh.disabled = busy;
    const activeAction = creating ? draftAction.trim() : (current() ? current().action : '');
    const qBar = root.querySelector('[data-prompt-quality-bar]');
    if (qBar && CREATIVE_DIAG_ACTIONS.has(activeAction)) {
      const tmp = document.createElement('div');
      tmp.innerHTML = qualityBarHtml(activeAction, draftBody);
      if (tmp.firstElementChild) qBar.replaceWith(tmp.firstElementChild);
    }
  }

  /* ---------- 请求与弹窗 ---------- */

  function friendlyError(error) {
    const message = String((error && error.message) || error || '').trim();
    const offline = typeof backendOnline !== 'undefined' && backendOnline === false;
    if (!message) return offline ? OFFLINE_TEXT : '提示词模板操作失败，请稍后重试。';
    if (/failed to fetch|networkerror|load failed|fetch failed|network request failed/i.test(message)) {
      return OFFLINE_TEXT;
    }
    return message;
  }

  function statusMessage(status, payload) {
    const detail = String((payload && payload.error) || '').trim();
    if (status === 409) return detail || BUILTIN_HINT;
    if (status === 404) return detail || '模板不存在，可能已被删除，请刷新列表。';
    if (status === 403) return '请求被拒绝：请刷新页面后重试。';
    if (status === 400) return detail || '提交的内容不合法，请检查动作、名称与正文。';
    return detail || ('模板接口返回 ' + status);
  }

  async function request(method, path, body) {
    const options = { method: method, headers: { Accept: 'application/json' } };
    if (method !== 'GET' && path !== '/api/ai/prompt-preview') {
      if (!promptRevision) throw new Error('未读取到提示词版本，请保留输入并刷新工坊。');
      options.headers['X-Moyu-Prompt-Revision'] = promptRevision;
    }
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch(path, options);
    const payload = await response.json().catch(() => null);
    return { response: response, payload: payload };
  }

  async function load(options) {
    const settings = options || {};
    if (settings.manual && (busy || loading || !mayDiscardDraft())) return;
    const token = ++requestSequence;
    loading = true;
    errorText = '';
    actionError = '';
    renderPanel();
    try {
      const [tplRes, catRes] = await Promise.all([
        request('GET', '/api/prompt-templates'),
        request('GET', '/api/studio/prompt-workshop/catalog').catch(() => null)
      ]);
      if (token !== requestSequence) return;
      if (!tplRes.response.ok) throw new Error(statusMessage(tplRes.response.status, tplRes.payload));
      const items = tplRes.payload && Array.isArray(tplRes.payload.templates)
        ? tplRes.payload.templates.filter(isTemplate) : null;
      if (!items) throw new Error('模板接口没有返回列表');
      if (catRes && catRes.response && catRes.response.ok && catRes.payload && Array.isArray(catRes.payload.suites)) {
        catalog = catRes.payload;
      }
      promptRevision = tplRes.payload.prompt_revision;
      templates = items.map((item, index) => Object.assign({}, item, { _order: index }))
        .sort(compareTemplates);
      loading = false;
      if (selectedId && !templates.some(item => item.id === selectedId)) selectedId = null;
      if (!selectedId && !creating) pickDefault();
      syncDraft();
      renderPanel();
      if (settings.manual) toast('提示词模板与大师套装已刷新');
    } catch (error) {
      if (token !== requestSequence) return;
      loading = false;
      errorText = friendlyError(error);
      renderPanel();
    }
  }

  async function mutate(work, successText) {
    if (busy || loading) return false;
    const token = ++mutateToken;
    busy = true;
    actionError = '';
    renderPanel();
    try {
      const done = await work();
      if (token !== mutateToken) return false;
      busy = false;
      if (done && successText) toast(successText);
      renderPanel();
      return done;
    } catch (error) {
      if (token !== mutateToken) return false;
      busy = false;
      actionError = friendlyError(error);
      renderPanel();
      return false;
    }
  }

  async function applySuite(suiteId, onlyAction) {
    if (!mayDiscardDraft()) return false;
    const suite = (catalog.suites || []).find(s => s.id === suiteId);
    const label = suite ? suite.name : suiteId;
    return mutate(async () => {
      const payload = onlyAction ? { suite_id: suiteId, only_action: onlyAction } : { suite_id: suiteId };
      const result = await request('POST', '/api/studio/prompt-workshop/apply-suite', payload);
      if (!result.response.ok) {
        actionError = statusMessage(result.response.status, result.payload);
        return false;
      }
      creating = false;
      if (result.payload && Array.isArray(result.payload.applied_ids) && result.payload.applied_ids.length) {
        const preferredId = onlyAction
          ? result.payload.applied_ids[0]
          : (result.payload.applied_ids.find(id => id.indexOf('continue') !== -1) || result.payload.applied_ids[0]);
        selectedId = preferredId;
      }
      await load();
      return true;
    }, onlyAction ? '已用大师版升级该动作并立即生效' : '已一键启用「' + label + '」，所有写作与润色任务立即生效！');
  }

  async function restoreAllToBuiltin() {
    if (!confirm('确认清除全部自定义提示词覆盖，恢复 22 项出厂默认正文？')) return false;
    return mutate(async () => {
      const result = await request('POST', '/api/studio/prompt-workshop/restore-all', {});
      if (!result.response.ok) {
        actionError = statusMessage(result.response.status, result.payload);
        return false;
      }
      selectedId = null;
      creating = false;
      await load();
      return true;
    }, '已全部恢复出厂默认模板');
  }

  async function exportPromptPack() {
    try {
      const result = await request('GET', '/api/studio/prompt-workshop/export');
      if (!result.response.ok) throw new Error(statusMessage(result.response.status, result.payload));
      const data = result.payload || {};
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '墨屿提示词包_' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast('已导出 ' + (data.templates ? data.templates.length : 0) + ' 条自定义提示词');
    } catch (error) {
      toast('导出失败：' + friendlyError(error));
    }
  }

  function openModal(title, bodyHtml, actionsHtml) {
    document.querySelectorAll('[data-prompt-modal]').forEach(el => el.remove());
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.dataset.promptModal = '1';
    wrap.innerHTML = '<div class="modal prompt-modal">' +
      '<div class="prompt-modal-head"><h3>' + esc(title) + '</h3>' +
      '<button type="button" class="icon-btn" data-prompt-modal-close aria-label="关闭弹窗">×</button></div>' +
      '<div class="prompt-modal-body">' + bodyHtml + '</div>' +
      '<div class="modal-actions">' + (actionsHtml || '') +
      '<button type="button" class="ghost-btn" data-prompt-modal-close>关闭</button></div></div>';
    document.body.appendChild(wrap);
    wrap.querySelectorAll('[data-prompt-modal-close]').forEach(btn => { btn.onclick = () => wrap.remove(); });
    wrap.addEventListener('click', ev => { if (ev.target === wrap && !wrap.querySelector('[data-import-confirm]:disabled')) wrap.remove(); });
    return wrap;
  }

  function openSuitePreview(suiteId) {
    const suite = (catalog.suites || []).find(s => s.id === suiteId);
    if (!suite) return;
    const entries = Object.entries(suite.templates || {});
    const bodyHtml = '<p class="modal-help">' + esc(suite.summary) + '（方法论来源：' + esc((suite.sources || []).join(' · ')) + '）</p>' +
      '<div class="prompt-preview-list">' + entries.map(([act, text]) => {
        const b = builtinFor(act);
        const title = b ? b.name : act;
        return '<details class="prompt-preview-item" open><summary><strong>' + esc(title) + '</strong><code>' + esc(act) + '</code><span>' + Array.from(text.replace(/\s+/g, '')).length + ' 字</span></summary><pre>' + esc(text) + '</pre></details>';
      }).join('') + '</div>';
    const wrap = openModal('预览套装：' + suite.name, bodyHtml,
      '<button type="button" class="primary-btn" data-modal-apply-suite="' + esc(suite.id) + '">⚡ 一键启用整套</button>');
    wrap.querySelector('[data-modal-apply-suite]').onclick = () => {
      wrap.remove();
      void applySuite(suite.id);
    };
  }

  function openCompareModal() {
    const tpl = current();
    if (!tpl || tpl.is_builtin) return;
    const base = builtinFor(tpl.action);
    if (!base) return;
    const bDiag = evaluateCraftQuality(tpl.action, base.body);
    const cDiag = evaluateCraftQuality(tpl.action, draftBody);
    const bodyHtml = '<div class="prompt-compare-grid">' +
      '<div class="prompt-compare-col"><h4>出厂内置模板（' + bDiag.chars + ' 字 · ' + bDiag.score + '/5）</h4><pre>' + esc(base.body) + '</pre></div>' +
      '<div class="prompt-compare-col is-enhanced"><h4>当前编辑版本（' + cDiag.chars + ' 字 · ' + cDiag.score + '/5）</h4><pre>' + esc(draftBody) + '</pre></div>' +
      '</div>';
    openModal('对比出厂默认：' + tpl.action, bodyHtml);
  }

  async function openLivePromptPreview(task) {
    const ch = typeof chapter === 'function' ? chapter() : (typeof state !== 'undefined' && state.chapters && state.chapters[0]) || null;
    if (!ch) return toast('请先创建或打开一个章节后再预览完整提示词');
    const wrap = openModal('结合当前章实测预览完整 Prompt（' + task + '）', loadingHtml('正在按当前生效模板与真实章节组装完整 Prompt…'));
    try {
      const payload = {
        task: task,
        chapter_id: ch.id,
        instruction: '按当前设定自然推进剧情并保持高可读性。',
        material_controls: typeof materialControls === 'function' ? materialControls() : {},
        retrieval_profile: typeof retrievalProfile === 'function' ? retrievalProfile() : {}
      };
      const result = await request('POST', '/api/ai/prompt-preview', payload);
      if (!wrap.isConnected) return;
      if (!result.response.ok) throw new Error(statusMessage(result.response.status, result.payload));
      const data = result.payload || {};
      const sys = String(data.system || '');
      const usr = String(data.user || '');
      wrap.querySelector('.prompt-modal-body').innerHTML =
        '<p class="modal-help">基于章节《' + esc(ch.title || '当前章') + '》实测拼装 · 系统提示词 <strong>' + sys.length + '</strong> 字符 · 完整输入约 <strong>' + Number(data.estimated_tokens || 0).toLocaleString() + '</strong> tokens（不会消耗模型费用）</p>' +
        '<div class="prompt-preview-list">' +
          '<details class="prompt-preview-item" open><summary><strong>System 系统提示词（发给大模型的写作大脑）</strong><span>' + sys.length + ' 字符</span></summary><pre>' + esc(sys) + '</pre></details>' +
          '<details class="prompt-preview-item"><summary><strong>User 上下文与手稿载荷（已含全量上下文）</strong><span>' + usr.length + ' 字符</span></summary><pre>' + esc(usr.slice(0, 12000) + (usr.length > 12000 ? '\n…（后略，共 ' + usr.length + ' 字符）' : '')) + '</pre></details>' +
        '</div>';
    } catch (error) {
      if (wrap.isConnected) {
        wrap.querySelector('.prompt-modal-body').innerHTML = '<div class="prompt-state prompt-state--error"><strong>实测预览失败</strong><p>' + esc(friendlyError(error)) + '</p></div>';
      }
    }
  }

  function openImportModal() {
    const bodyHtml = '<p class="modal-help">选择墨屿提示词 <code>.json</code> 文件或粘贴内容。导入会修改整个书库的共享提示词。</p>' +
      '<div class="prompt-import-box">' +
        '<input type="file" accept=".json,application/json" data-import-file>' +
        '<span class="modal-help" role="status" data-import-status></span>' +
        '<textarea rows="10" data-import-json placeholder=\'{"templates":[{"action":"ai.task.continue","name":"我的续写","body":"..."}]}\'></textarea>' +
        '<label class="prompt-import-check"><input type="checkbox" data-import-replace> 导入前清空现有自定义模板（保留内置出厂模板）</label>' +
      '</div>';
    const wrap = openModal('导入提示词包（JSON）', bodyHtml,
      '<button type="button" class="primary-btn" data-import-confirm>导入并生效</button>');
    const fileInput = wrap.querySelector('[data-import-file]');
    const textArea = wrap.querySelector('[data-import-json]');
    const submit = wrap.querySelector('[data-import-confirm]');
    const status = wrap.querySelector('[data-import-status]');
    // 文件读取不会因换选或手填而取消。只有最近一次输入可以决定导入内容。
    let readSequence = 0;
    textArea.oninput = () => {
      ++readSequence;
      fileInput.value = '';
      status.textContent = '';
      submit.disabled = false;
    };
    fileInput.onchange = async () => {
      const token = ++readSequence;
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        status.textContent = '';
        submit.disabled = false;
        return;
      }
      submit.disabled = true;
      status.textContent = '正在读取文件。直接编辑下方内容可改为手动导入。';
      try {
        const content = await file.text();
        if (token !== readSequence || !wrap.isConnected) return;
        textArea.value = content;
        status.textContent = '';
        submit.disabled = false;
      } catch {
        if (token !== readSequence || !wrap.isConnected) return;
        fileInput.value = '';
        status.textContent = '文件读取失败，原输入已保留。请重新选择文件，或编辑下方内容后再导入。';
      }
    };
    submit.onclick = async () => {
      if (submit.disabled || !mayDiscardDraft()) return;
      let parsed;
      try {
        parsed = JSON.parse(textArea.value.trim());
      } catch {
        return toast('JSON 格式无效，请检查文件内容');
      }
      const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.templates) ? parsed.templates : null);
      if (!list || !list.length) return toast('未找到有效的 templates 列表');
      const replaceExisting = wrap.querySelector('[data-import-replace]').checked;
      if (busy || loading) return;
      const controls = wrap.querySelectorAll('button,input,textarea');
      controls.forEach(el => { el.disabled = true; });
      const done = await mutate(async () => {
        const res = await request('POST', '/api/studio/prompt-workshop/import', {
          templates: list,
          replace_existing: replaceExisting
        });
        if (!res.response.ok) {
          actionError = statusMessage(res.response.status, res.payload);
          return false;
        }
        await load();
        return true;
      }, '已导入 ' + list.length + ' 条提示词模板并立即生效');
      if (done) wrap.remove();
      else {
        controls.forEach(el => { el.disabled = false; });
        toast(actionError || '未能导入，原输入已保留。');
      }
    };
  }

  function insertIntoBody(text, asParagraph) {
    const textarea = mountedRoot && mountedRoot.querySelector('[data-prompt-body]');
    if (!textarea || textarea.readOnly) return;
    const start = typeof textarea.selectionStart === 'number' ? textarea.selectionStart : draftBody.length;
    const end = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : draftBody.length;
    if (asParagraph) {
      const prefix = draftBody.trim() ? '\n\n' : '';
      draftBody = draftBody.trimEnd() + prefix + text;
      textarea.value = draftBody;
      textarea.scrollTop = textarea.scrollHeight;
    } else {
      draftBody = draftBody.slice(0, start) + text + draftBody.slice(end);
      textarea.value = draftBody;
      textarea.setSelectionRange(start + text.length, start + text.length);
    }
    textarea.focus();
    updateControls();
  }

  async function saveCurrent() {
    if (creating) return createTemplate();
    const template = current();
    if (!template) return false;
    if (template.is_builtin) {
      actionError = BUILTIN_HINT;
      renderPanel();
      return false;
    }
    if (!isDirty()) return false;
    return mutate(async () => {
      const result = await request('PUT', '/api/prompt-templates/' + encodeURIComponent(template.id), {
        name: draftName.trim(),
        body: draftBody
      });
      if (!result.response.ok) {
        actionError = statusMessage(result.response.status, result.payload);
        return false;
      }
      await load();
      return true;
    }, '模板已保存');
  }

  async function createTemplate() {
    const action = draftAction.trim();
    const name = draftName.trim();
    if (!action || !name || !draftBody.trim()) {
      actionError = '动作、名称与正文都不能为空。';
      renderPanel();
      return false;
    }
    return mutate(async () => {
      const result = await request('POST', '/api/prompt-templates', {
        action: action,
        name: name,
        body: draftBody
      });
      if (!result.response.ok) {
        actionError = statusMessage(result.response.status, result.payload);
        return false;
      }
      creating = false;
      selectedId = result.payload && result.payload.id ? result.payload.id : null;
      await load();
      return true;
    }, '自定义模板已创建');
  }

  async function cloneToCustom() {
    const template = current();
    if (!template || !template.is_builtin) return false;
    const name = template.name + '（我的版本）';
    return mutate(async () => {
      const result = await request('POST', '/api/prompt-templates', {
        action: template.action,
        name: name,
        body: template.body
      });
      if (!result.response.ok) {
        actionError = statusMessage(result.response.status, result.payload);
        return false;
      }
      creating = false;
      selectedId = result.payload && result.payload.id ? result.payload.id : null;
      await load();
      return true;
    }, '已另存为自定义模板，可以开始修改');
  }

  async function resetCurrent() {
    const template = current();
    if (!template) return false;
    if (!confirm('把「' + template.name + '」的正文恢复为出厂内容？当前修改会丢失。')) return false;
    return mutate(async () => {
      const result = await request('POST',
        '/api/prompt-templates/' + encodeURIComponent(template.id) + '/reset', {});
      if (!result.response.ok) {
        actionError = statusMessage(result.response.status, result.payload);
        return false;
      }
      await load();
      return true;
    }, '已恢复出厂正文');
  }

  async function deleteCurrent() {
    const template = current();
    if (!template) return false;
    if (template.is_builtin) {
      actionError = BUILTIN_HINT;
      renderPanel();
      return false;
    }
    if (!confirm('删除自定义模板「' + template.name + '」？该动作会回退到内置模板。')) return false;
    return mutate(async () => {
      const result = await request('DELETE', '/api/prompt-templates/' + encodeURIComponent(template.id));
      if (!result.response.ok) {
        actionError = statusMessage(result.response.status, result.payload);
        return false;
      }
      selectedId = null;
      await load();
      return true;
    }, '自定义模板已删除');
  }

  /* ---------- 交互 ---------- */

  function select(id) {
    if (!creating && id === selectedId) return;
    if (isDirty() && !confirm('当前模板有未保存的修改，切换后将丢失。继续？')) return;
    creating = false;
    selectedId = id;
    actionError = '';
    syncDraft();
    renderPanel();
  }

  function startCreating() {
    if (isDirty() && !confirm('当前模板有未保存的修改，新建后将丢失。继续？')) return;
    creating = true;
    selectedId = null;
    actionError = '';
    draftAction = '';
    draftName = '';
    draftBody = '';
    renderPanel();
    const input = mountedRoot && mountedRoot.querySelector('[data-prompt-action]');
    if (input) input.focus();
  }

  function cancelCreating() {
    if (!mayDiscardDraft()) return;
    creating = false;
    actionError = '';
    if (!selectedId) pickDefault();
    syncDraft();
    renderPanel();
  }

  function handleClick(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    if (busy || loading) return;
    const row = target.closest('[data-prompt-id]');
    if (row) {
      event.preventDefault();
      select(row.getAttribute('data-prompt-id'));
      return;
    }
    const packApply = target.closest('[data-pack-apply]');
    if (packApply) {
      event.preventDefault();
      if (!packApply.disabled) void applySuite(packApply.getAttribute('data-pack-apply'));
      return;
    }
    const packPreview = target.closest('[data-pack-preview]');
    if (packPreview) {
      event.preventDefault();
      openSuitePreview(packPreview.getAttribute('data-pack-preview'));
      return;
    }
    const singleUpgrade = target.closest('[data-prompt-upgrade-single]');
    if (singleUpgrade) {
      event.preventDefault();
      const flagship = flagshipSuite();
      if (flagship) void applySuite(flagship.id, singleUpgrade.getAttribute('data-prompt-upgrade-single'));
      return;
    }
    const snippetBtn = target.closest('[data-insert-snippet]');
    if (snippetBtn) {
      event.preventDefault();
      const sn = (catalog.snippets || []).find(item => item.id === snippetBtn.getAttribute('data-insert-snippet'));
      if (sn) {
        insertIntoBody(sn.content, true);
        toast('已将「' + sn.title + '」拼装进正文，记得点击下方「保存」生效');
      }
      return;
    }
    const varChip = target.closest('[data-insert-var]');
    if (varChip) {
      event.preventDefault();
      if (!varChip.disabled) insertIntoBody(varChip.getAttribute('data-insert-var'), false);
      return;
    }
    const livePreview = target.closest('[data-prompt-live-preview]');
    if (livePreview) {
      event.preventDefault();
      void openLivePromptPreview(livePreview.getAttribute('data-prompt-live-preview'));
      return;
    }
    const map = [
      ['[data-prompt-toggle-packs]', () => { packsExpanded = !packsExpanded; renderPanel(); }],
      ['[data-prompt-toggle-snippets]', () => { showAllSnippets = !showAllSnippets; renderPanel(); }],
      ['[data-prompt-export]', exportPromptPack],
      ['[data-prompt-import]', openImportModal],
      ['[data-prompt-restore-all]', restoreAllToBuiltin],
      ['[data-prompt-compare]', openCompareModal],
      ['[data-prompt-refresh]', () => load({ manual: true })],
      ['[data-prompt-new]', startCreating],
      ['[data-prompt-cancel-create]', cancelCreating],
      ['[data-prompt-save]', saveCurrent],
      ['[data-prompt-clone]', cloneToCustom],
      ['[data-prompt-reset]', resetCurrent],
      ['[data-prompt-delete]', deleteCurrent]
    ];
    for (const [selector, handler] of map) {
      const button = target.closest(selector);
      if (!button) continue;
      event.preventDefault();
      if (button.disabled) return;
      handler();
      return;
    }
  }

  function handleInput(event) {
    const target = event.target;
    if (!target) return;
    if (target.matches('[data-prompt-filter]')) {
      filterText = target.value;
      const list = mountedRoot && mountedRoot.querySelector('.prompt-list');
      if (list) list.innerHTML = listHtml();
      return;
    }
    if (target.matches('[data-prompt-name]')) { draftName = target.value; updateControls(); return; }
    if (target.matches('[data-prompt-body]')) { draftBody = target.value; updateControls(); return; }
    if (target.matches('[data-prompt-action]')) {
      draftAction = target.value;
      const hint = mountedRoot && mountedRoot.querySelector('[data-prompt-action-hint]');
      if (hint) hint.textContent = createActionHint(draftAction);
      updateControls();
    }
  }

  function handleMainChange() {
    const main = document.querySelector('#main');
    if (!main) return;
    const root = main.querySelector('[data-prompt-root]');
    if (!root) { mountedRoot = null; return; }
    if (root === mountedRoot) return;
    mountedRoot = root;
    root.addEventListener('click', handleClick);
    root.addEventListener('input', handleInput);
    // 路由切换或主视图重新绘制时保留未提交的模板。保存中的回执也仍由原请求处理。
    if (isDirty() || busy || loading) { renderPanel(); return; }
    errorText = '';
    actionError = '';
    creating = false;
    filterText = '';
    selectedId = null;
    draftName = '';
    draftBody = '';
    draftAction = '';
    loading = true;
    renderPanel();
    load();
  }

  /* 视图骨架：render() 每次重建 #main，这里只做同步占位。 */
  registerWorkspaceView("prompts",() => '<div class="view-head"><div><h2>提示词工坊</h2>' +
    '<p>墨屿全链路小说创作提示词工程：内置 8 套大师创作套装与 12 枚写作技法积木，一键启用即可重塑 AI 的文笔、视角、节奏与去 AI 味能力。</p></div>' +
    '<div class="view-head-actions"><button type="button" class="ghost-btn" data-prompt-refresh>↻ 刷新</button></div></div>' +
    '<div class="prompt-workshop" data-prompt-root aria-live="polite"></div>');

  document.addEventListener('click', event => {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    if (typeof view === 'undefined' || view !== 'prompts') return;
    if (target.closest('[data-prompt-root]')) return;
    const refresh = target.closest('[data-prompt-refresh]');
    if (!refresh || refresh.disabled || busy) return;
    event.preventDefault();
    load({ manual: true });
  });

  function init() {
    const main = document.querySelector('#main');
    if (!main) return;
    if (!observer) {
      observer = new MutationObserver(handleMainChange);
      observer.observe(main, { childList: true });
    }
    handleMainChange();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
