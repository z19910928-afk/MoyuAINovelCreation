'use strict';

const {app, BrowserWindow, Menu, dialog, net, protocol, screen, session, shell} = require('electron');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const runtime = require('./runtime.cjs');
const {createDesktopUpdater, createElectronFetch} = require('./updater.cjs');

protocol.registerSchemesAsPrivileged([{scheme: 'moyu', privileges: {
  standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true,
}}]);

const smoke = process.argv.includes('--smoke-test');
const root = path.resolve(__dirname, '..');
// Local review builds have their own profile and never replace release builds.
const localPreview = String(require('../package.json').moyuLocalPreview) === 'true';
const applicationName = localPreview ? '墨屿 · 三次改进体验版' : '墨屿';
let backend, backendPort, serviceSession, window;
let closingWindow = false, quitting = false, fatalFailure = false;
let startupComplete = false, serviceStopped = false;
let updater = null;
let pendingUpdateSwap = null;
let cancelledClosures = 0;
let flushPendingDraft = () => {};
const token = runtime.newToken();

app.setName(applicationName);
try {
  app.setPath('userData', smoke ?
    runtime.smokeDataDirectory(process.env.MOYU_DESKTOP_TEST_DATA_DIR) :
    path.join(app.getPath('appData'), localPreview ? 'Moyu-Preview-R3' : 'Moyu'));
} catch {
  process.stderr.write('MOYU_DESKTOP_INVALID_TEST_DIRECTORY\n');
  app.exit(1);
}

// 本地体验版只打开 moyu://app，拒绝跨站请求、跳转和新窗口，也没有在线
// 更新器。内核的跨站跳转记录库在退出时仍可能等待磁盘。仅新建的独立
// 空目录可以省去这份记录。若日后开放网页浏览，必须移除此选项。
// 内核在关闭 DIPS 时可能清理旧记录，已有目录、异常路径一律沿用默认行为。
function canSkipWebRedirectLog() {
  if (!localPreview || process.platform !== 'darwin') return false;
  // 依赖当前内核的记录文件名和分区路径。升级后先按默认设置运行并重新验证。
  if (process.versions?.electron !== '44.9.0' || process.versions?.chrome !== '152.0.7977.167') return false;
  if (app.commandLine.getSwitchValue('enable-features').includes('DIPS')) return false;
  try {
    const dir = app.getPath('userData');
    if (dir !== app.getPath('sessionData')) return false;
    if (!fs.lstatSync(dir).isDirectory()) return false;
    const marker = path.join(dir, '.moyu-local-only-v1');
    const signature = 'Moyu-Preview-R3 local editor v1\n';
    // 进程锁由桌面内核创建。仅获得锁的实例能初始化专属目录。
    const lockFiles = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket']);
    if (fs.readdirSync(dir).every(name => lockFiles.has(name))) {
      fs.writeFileSync(marker, signature, {flag:'wx', mode:0o600});
    }
    const tag = fs.lstatSync(marker, {throwIfNoEntry:false});
    if (!tag?.isFile() || tag.size !== signature.length ||
        fs.readFileSync(marker, 'utf8') !== signature) return false;
    // 旧版若重新使用此目录，下一次启动不能再清理其产生的记录。
    const isRecord = name => /^DIPS(?:$|[-.])/i.test(name);
    if (fs.readdirSync(dir).some(isRecord)) return false;
    let folder = dir;
    for (const part of ['Partitions', 'moyu']) {
      folder = path.join(folder, part);
      const entry = fs.lstatSync(folder, {throwIfNoEntry:false});
      if (!entry) return true;
      if (!entry.isDirectory()) return false;
    }
    return !fs.readdirSync(folder).some(isRecord);
  } catch {
    return false;
  }
}

// 跳过不用的网页性能报告。保留现有命令行设置及编辑器持久存储。
function configureLocalStorage() {
  const disabledFeatures = app.commandLine.getSwitchValue('disable-features').split(',').filter(Boolean);
  const skippedFeatures = ['DeclarativePerformanceObserver'];
  if (canSkipWebRedirectLog()) skippedFeatures.push('DIPS');
  const additions = skippedFeatures.filter(name => !disabledFeatures.includes(name));
  if (additions.length) {
    app.commandLine.appendSwitch('disable-features', [...disabledFeatures, ...additions].join(','));
  }
}

function fail(message) {
  if (fatalFailure || quitting) return;
  fatalFailure = true;
  if (smoke) {
    process.stderr.write('MOYU_DESKTOP_STARTUP_FAILED\n');
    app.exitCode = 1;
  } else {
    dialog.showErrorBox('墨屿暂时无法继续', message);
  }
  app.quit();
}

function cancelPreparedInstall(prepared = pendingUpdateSwap) {
  if (prepared === pendingUpdateSwap) pendingUpdateSwap = null;
  try {prepared?.rollback?.();} catch {}
}

function onServiceExit() {
  if (quitting || fatalFailure || serviceStopped) return;
  if (!startupComplete || !window || window.isDestroyed()) {
    fail('本机写作服务在启动时停止，请重新打开墨屿。');
    return;
  }
  // The renderer still has the author's latest text. Keep it alive even if
  // local storage cannot accept another draft, and never install over it.
  serviceStopped = true;
  cancelPreparedInstall();
  updater?.stopAutoSchedule?.();
  installMenu();
  const fallback = () => {
    if (!smoke && !quitting && window && !window.isDestroyed()) {
      dialog.showErrorBox('本机写作服务已停止', '请保持窗口打开，先把未保存的内容复制到其他文件，再退出并重新打开墨屿。');
    }
  };
  // A fixed notification only. No manuscript or privileged API crosses the sandbox.
  window.webContents.executeJavaScript(
    'typeof desktopServiceStopped === "function" && desktopServiceStopped()'
  ).then(handled => {if (!handled) fallback();}, fallback);
}

async function startBackend() {
  const dataDirectory = app.getPath('userData');
  fs.mkdirSync(dataDirectory, {recursive: true, mode: 0o700});
  const command = runtime.backendCommand({packaged: app.isPackaged,
    resourcesPath: process.resourcesPath, root,
    python: process.env.MOYU_DESKTOP_PYTHON ||
      path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')});
  backend = spawn(command.file, command.args, {
    env: runtime.backendEnvironment(process.env, dataDirectory, token),
    cwd: dataDirectory, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    let buffer = '', settled = false;
    const timer = setTimeout(() => complete(new Error('BACKEND_START_TIMEOUT')), 60000);
    const complete = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (backend.stdout) {
        backend.stdout.off('data', read);
        backend.stdout.on('data', () => {});
      }
      error ? reject(error) : resolve();
    };
    const read = chunk => {
      buffer += chunk.toString('utf8');
      if (buffer.length > 65536) return complete(new Error('BACKEND_START_INVALID'));
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const ready = runtime.readyMessage(line, backend.pid);
        if (ready) {backendPort = ready.port; return complete();}
      }
    };
    // A failed spawn may not have created the pipes. Catch its error first.
    const pipeFailed = () => complete(new Error('BACKEND_START_FAILED'));
    backend.once('error', pipeFailed);
    backend.once('exit', () => complete(new Error('BACKEND_EXITED')));
    backend.stdout?.on('error', pipeFailed);
    backend.stderr?.on('error', pipeFailed);
    // Once stdout ends there is no way to receive the readiness message.
    if (!backend.stdout || !backend.stderr) {
      pipeFailed();
      return;
    }
    backend.stdout.once('end', pipeFailed);
    backend.stdout.once('close', pipeFailed);
    backend.stdout.on('data', read);
    // Never forward backend output: an exception may contain a user's text.
    backend.stderr.on('data', () => {});
  });
  if (fatalFailure || quitting) return;
  backend.once('exit', onServiceExit);
  const response = await serviceSession.fetch('http://127.0.0.1:' + backendPort + '/api/desktop/health',
    {headers: {'X-Moyu-Desktop-Token': token}, redirect: 'error', signal: AbortSignal.timeout(15000)});
  if (!response.ok || (await response.json()).ok !== true) throw new Error('BACKEND_NOT_HEALTHY');
  if (smoke) app.__moyuSmokeBackend = {pid: backend.pid, port: backendPort};
}

function requestShutdown() {
  if (quitting) return;
  if (window && !window.isDestroyed()) {
    if (closingWindow) return;
    closingWindow = true;
    // A hidden startup window may never finish navigating. Only an editor
    // that has already been handed to the author needs an unload decision.
    if (!startupComplete) window.destroy();
    else window.close();
    return;
  }
  quitting = true;
  updater?.stopAutoSchedule?.();
  const swap = pendingUpdateSwap;
  pendingUpdateSwap = null;
  void finishShutdown(swap);
}

async function finishShutdown(swap) {
  let failed = fatalFailure;
  try {
    const stopped = await runtime.stopLocalService(backend);
    if (!stopped.clean || fatalFailure || serviceStopped) {
      try {await swap?.rollback?.();} catch {}
      // An earlier service failure has already been presented in the editor.
      if (!stopped.clean && !serviceStopped && !fatalFailure) {
        failed = true;
        if (smoke) process.stderr.write('MOYU_DESKTOP_STOP_FAILED '+stopped.phase+'\n');
        else dialog.showErrorBox('本机服务未正常退出', stopped.confirmed ?
          '服务已结束，已暂停本次更新。下次打开时请核对最近的改动和备份。' :
          '尚未确认写作服务已经停止。请稍后再打开墨屿，并核对最近的改动和备份。');
      }
    } else if (swap?.launch) {
      await runtime.launchPreparedUpdate(swap, dialog, app);
    }
  } catch {
    failed = true;
    cancelPreparedInstall(swap);
    if (smoke) process.stderr.write('MOYU_DESKTOP_SHUTDOWN_FAILED\n');
  } finally {
    app.exit(failed ? 1 : 0);
  }
}

// Flush an isolated editor session only after a draft notification. Send
// the first request immediately, and combine bursts into one trailing flush.
function draftFlusher(local) {
  let next = 0, timer = null;
  function flush() {
    clearTimeout(timer);
    timer = null;
    next = performance.now() + 750;
    // This reduces the unwritten interval. It is not a save acknowledgement.
    try {local.flushStorageData();} catch {}
  }
  return {
    request() {
      if (timer) return;
      const remaining = next - performance.now();
      if (remaining <= 0) flush();
      else timer = setTimeout(flush, remaining);
    },
    drain() {if (timer) flush();},
  };
}

async function registerLocalProtocol() {
  const local = session.fromPartition('persist:moyu');
  const drafts = draftFlusher(local);
  flushPendingDraft = drafts.drain;
  const clipboardWriteAllowed = (contents, permission, origin, details) =>
    contents === window?.webContents && permission === 'clipboard-sanitized-write' &&
    details.isMainFrame === true && runtime.isAppURL(contents.getURL()) &&
    runtime.isAppURL(origin) && runtime.isAppURL(details.requestingUrl);
  local.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(clipboardWriteAllowed(contents, permission, details.requestingUrl, details)));
  local.setPermissionCheckHandler((contents, permission, origin, details) =>
    clipboardWriteAllowed(contents, permission, origin, details));
  local.webRequest.onBeforeRequest((details, callback) => {
    const allowed = runtime.isAppURL(details.url) ||
      details.url.startsWith('blob:' + runtime.APP_ORIGIN + '/');
    callback({cancel: !allowed});
  });
  await local.protocol.handle('moyu', async request => {
    if (!runtime.isAppURL(request.url)) return new Response(null, {status: 403});
    const sourceOrigin = request.headers.get('Origin');
    if (sourceOrigin && sourceOrigin !== runtime.APP_ORIGIN) return new Response(null, {status: 403});
    const reqUrl = new URL(request.url);
    // Local only, even if the writing service is already unavailable.
    if (reqUrl.pathname === '/api/desktop/draft-flush') {
      if (request.method !== 'POST') return new Response(null, {status: 405});
      if (request.headers.get('X-Moyu-Draft') !== '1' ||
          reqUrl.search || request.body || !window || window.isDestroyed() ||
          window.webContents.session !== local || !runtime.isAppURL(window.webContents.getURL())) {
        return new Response(null, {status: 403});
      }
      drafts.request();
      return new Response(null, {status: 202});
    }
    if (serviceStopped || fatalFailure) {
      return Response.json({error: '本机服务已停止，请先另存草稿，再重新打开墨屿。'}, {status: 503});
    }
    if (reqUrl.pathname.startsWith('/api/desktop/update/')) {
      return handleDesktopUpdateRequest(reqUrl.pathname, request);
    }
    const upstreamController = new AbortController();
    let signalCleaned = false;
    const abortUpstream = () => {
      if (!upstreamController.signal.aborted) {
        try {upstreamController.abort();} catch {}
      }
    };
    const cleanupSignal = () => {
      if (signalCleaned) return;
      signalCleaned = true;
      if (request.signal) {
        try {request.signal.removeEventListener('abort', abortUpstream);} catch {}
      }
    };
    if (request.signal) {
      if (request.signal.aborted) abortUpstream();
      else request.signal.addEventListener('abort', abortUpstream, {once: true});
    }
    try {
      const options = {method: request.method,
        headers: runtime.proxyHeaders(request.headers, backendPort, token),
        redirect: 'error', cache: 'no-store', signal: upstreamController.signal};
      if (!['GET', 'HEAD'].includes(request.method)) options.body = await request.arrayBuffer();
      const response = await serviceSession.fetch(runtime.proxyURL(request.url, backendPort), options);
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', runtime.CSP);
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Cache-Control', 'no-store');
      const contentType = String(headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/event-stream') && response.body) {
        const reader = response.body.getReader();
        let readerReleased = false;
        const releaseReader = () => {
          if (readerReleased) return;
          readerReleased = true;
          try {reader.releaseLock();} catch {}
        };
        const stream = new ReadableStream({
          async pull(controller) {
            try {
              const {done, value} = await reader.read();
              if (done) {
                releaseReader();
                cleanupSignal();
                try {controller.close();} catch {}
                return;
              }
              controller.enqueue(value);
            } catch (err) {
              abortUpstream();
              releaseReader();
              cleanupSignal();
              try {controller.error(err);} catch {}
            }
          },
          cancel() {
            abortUpstream();
            cleanupSignal();
            return reader.cancel().catch(() => {}).finally(releaseReader);
          },
        });
        return new Response(stream, {status: response.status,
          statusText: response.statusText, headers});
      }
      cleanupSignal();
      return new Response(response.body, {status: response.status,
        statusText: response.statusText, headers});
    } catch {
      const wasAborted = upstreamController.signal.aborted || Boolean(request.signal?.aborted);
      abortUpstream();
      cleanupSignal();
      if (wasAborted) {
        return new Response(null, {status: 499, statusText: 'Client Closed Request'});
      }
      return Response.json({error: '本机服务暂时不可用，请保持窗口打开并另存草稿。'}, {status: 503});
    }
  });
  local.on('will-download', (_event, item, contents) => {
    if (!contents || contents !== window?.webContents || !runtime.isDownloadURL(item.getURL())) {
      item.cancel();
      return;
    }
    // 预填不可用时保留 Electron 默认另存对话框。
    let saveOptions;
    try {
      const downloads = app.getPath('downloads');
      if (downloads) {
        saveOptions = {title: '保存作品文件',
          defaultPath: path.join(downloads, path.basename(item.getFilename()))};
      } else if (smoke) {
        console.warn('[download] save dialog fallback: default directory unavailable');
      }
    } catch {
      if (smoke) console.warn('[download] save dialog fallback: default path unavailable');
    }
    if (saveOptions) {
      try {
        item.setSaveDialogOptions(saveOptions);
      } catch {
        if (smoke) console.warn('[download] save dialog fallback: options unavailable');
      }
    }
    item.once('done', (_doneEvent, state) => {
      if (state === 'interrupted' && window && !window.isDestroyed()) {
        dialog.showMessageBox(window, {type: 'error', title: '文件没有保存成功',
          message: '请重新导出，并选择可以写入的文件夹。'});
      }
    });
  });
}

function createWindow() {
  window = new BrowserWindow({
    ...runtime.constrainWindowOptions({width: 1440, height: 1000, minWidth: 1100, minHeight: 760}, process.platform === 'win32' ? screen.getPrimaryDisplay().workArea : null, process.platform),
    title: applicationName,
    backgroundColor: '#ffffff', show: false,
    webPreferences: {partition: 'persist:moyu', nodeIntegration: false,
      contextIsolation: true, sandbox: true, webSecurity: true,
      allowRunningInsecureContent: false, spellcheck: false},
  });
  window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  window.webContents.on('will-navigate', (event, url) => {
    if (!runtime.isAppURL(url)) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.on('hide', flushPendingDraft);
  window.on('minimize', flushPendingDraft);
  window.webContents.on('will-prevent-unload', event => {
    flushPendingDraft();
    if (fatalFailure) {
      event.preventDefault();
      return;
    }
    const recovery = serviceStopped ?
      '本机服务已停止。请点“继续编辑”，从窗口顶部选“离线另存”保留正文。' :
      '请点“继续编辑”，先保存正文或等待写入完成。';
    const decision = dialog.showMessageBoxSync(window, {type: 'warning',
      title: '还有未保存的修改', message: '当前修改尚未保存，要继续编辑吗？',
      detail: recovery + '立项构思、未发消息、候选修改和表单内容请另行保存或复制。仍然退出可能丢失这些内容。',
      buttons: ['继续编辑', '仍然退出'], defaultId: 0, cancelId: 0, noLink: true});
    if (decision === 1) {
      event.preventDefault();
    } else {
      closingWindow = false;
      ++cancelledClosures;
      if (pendingUpdateSwap) cancelPreparedInstall();
    }
  });
  window.webContents.on('render-process-gone', () => {
    fail('创作窗口意外关闭。请重新打开墨屿，作品和已缓存草稿会继续保留。');
  });
  window.once('closed', () => {
    flushPendingDraft();
    window = null;
    requestShutdown();
  });
  return window.loadURL(runtime.APP_ORIGIN + '/');
}

async function loadEditor() {
  await createWindow();
  if (fatalFailure || quitting) return false;
  // A JSON error page can complete navigation without an editor.
  return window.webContents.executeJavaScript(
    'typeof desktopServiceStopped === "function" && typeof authorSwitchProject === "function" && ' +
    '!!document.getElementById("saveState") && typeof workspaceStartup !== "undefined" && workspaceStartup.ready'
  );
}

async function startEditor() {
  // A stalled script prevents DOMContentLoaded and any renderer-side timeout.
  // Bound navigation and editor initialization together in the main process.
  const timeout = Symbol('startup timeout');
  let timer, ready;
  try {
    ready = await Promise.race([
      loadEditor(),
      new Promise(resolve => { timer = setTimeout(() => resolve(timeout), 45000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (fatalFailure || quitting) return;
  if (ready === timeout) return fail('创作窗口载入超过 45 秒。请稍后重新打开墨屿，已保存的作品会保留在本机书库。');
  if (!ready) return fail('创作窗口未能完整加载，请重新打开墨屿。');
  startupComplete = true;
  if (smoke) return;
  window.show();
  if (updater?.takeUnappliedUpdate()) {
    void dialog.showMessageBox(window, {
      type: 'warning', title: '上次更新尚未生效', message: '墨屿仍在使用原版本。',
      detail: '如果安装程序已经结束，可以在设置中重新检查更新。',
      buttons: ['知道了'], noLink: true,
    }).catch(() => {});
  }
  updater?.startAutoSchedule({initialDelayMs: 4500});
}

function updateJsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      'Content-Security-Policy': runtime.CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

function initUpdater() {
  if (smoke || localPreview || updater) return;
  updater = createDesktopUpdater({
    currentVersion: app.getVersion(),
    userDataDir: app.getPath('userData'),
    packaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    execPath: process.execPath,
    fetchImpl: createElectronFetch(net),
    onStatusChange: () => {
      if (app.isReady()) installMenu();
    },
    openPath: target => shell.openPath(target),
  });
}

async function beginPreparedInstall() {
  if (!updater || !startupComplete || smoke || serviceStopped || quitting || closingWindow || fatalFailure) {
    return {ok: false, status: {desktop: true, supported: false, state: 'idle', current_version: app.getVersion()}};
  }
  const generation = cancelledClosures;
  const prepared = await updater.prepareInstall();
  // Preparing an installer can outlive either a quit or “continue editing”.
  if (serviceStopped || quitting || closingWindow || fatalFailure || generation !== cancelledClosures) {
    cancelPreparedInstall(prepared);
    return {ok: false, status: updater.getStatus()};
  }
  if (!prepared.launch) {
    return {ok: false, status: prepared.status};
  }
  pendingUpdateSwap = prepared;
  setTimeout(() => {
    if (pendingUpdateSwap !== prepared || serviceStopped) return;
    requestShutdown();
  }, 80);
  return {ok: true, status: prepared.status};
}

async function handleDesktopUpdateRequest(pathname, request) {
  if (smoke || !updater) {
    return updateJsonResponse({
      desktop: true,
      supported: false,
      local_preview: localPreview,
      packaged: app.isPackaged,
      can_self_update: false,
      current_version: app.getVersion(),
      state: 'idle',
      latest_version: '',
      latest_tag: '',
      release_url: runtime.RELEASES_PAGE_URL,
      auto_check_enabled: false,
      auto_download_enabled: false,
    });
  }
  if (request.method === 'GET' && pathname === '/api/desktop/update/status') {
    return updateJsonResponse(updater.getStatus());
  }
  if (request.method !== 'POST') {
    return updateJsonResponse({error: 'method not allowed'}, 405);
  }
  let body = {};
  try {
    const raw = await request.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return updateJsonResponse({error: 'invalid json'}, 400);
  }
  if (pathname === '/api/desktop/update/check') {
    const status = await updater.checkForUpdates({silent: false, force: true});
    return updateJsonResponse(status);
  }
  if (pathname === '/api/desktop/update/download') {
    void updater.downloadUpdate().catch(() => {});
    return updateJsonResponse(updater.getStatus());
  }
  if (pathname === '/api/desktop/update/cancel') {
    return updateJsonResponse(updater.cancelDownload());
  }
  if (pathname === '/api/desktop/update/prefs') {
    return updateJsonResponse(updater.updatePreferences(body && typeof body === 'object' ? body : {}));
  }
  if (pathname === '/api/desktop/update/open-release') {
    const st = updater.getStatus();
    const targetUrl = runtime.isTrustedReleaseURL(st.release_url) ? st.release_url : runtime.RELEASES_PAGE_URL;
    await shell.openExternal(targetUrl);
    return updateJsonResponse({ok: true, url: targetUrl});
  }
  if (pathname === '/api/desktop/update/install') {
    const res = await beginPreparedInstall();
    return updateJsonResponse(res.status, res.ok ? 200 : 400);
  }
  return updateJsonResponse({error: 'not found'}, 404);
}

async function checkForUpdates() {
  if (smoke || localPreview || serviceStopped) return;
  initUpdater();
  const current = app.getVersion();
  const parent = window && !window.isDestroyed() ? window : undefined;
  let st = updater.getStatus();
  if (st.state !== 'downloaded' && st.state !== 'downloading' && st.state !== 'verifying') {
    st = await updater.checkForUpdates({silent: false, force: true});
  }
  const targetUrl = runtime.isTrustedReleaseURL(st.release_url) ? st.release_url : runtime.RELEASES_PAGE_URL;

  if (st.state === 'downloaded') {
    const result = await dialog.showMessageBox(parent, {
      type: 'info',
      title: '新版本已就绪',
      message: '墨屿 ' + st.latest_tag + ' 已下载并校验通过',
      detail: '当前版本为 v' + current + '。点击“立即更新并重启”将自动替换程序并重新打开，你的全部作品和记忆数据都会完整保留。',
      buttons: ['立即更新并重启', '稍后再说'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (result.response === 0) {
      const res = await beginPreparedInstall();
      if (!res.ok && res.status?.error) {
        await dialog.showMessageBox(parent, {
          type: 'warning',
          title: '无法自动替换程序',
          message: res.status.error,
          buttons: ['前往发布页', '关闭'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        }).then(r => {if (r.response === 0) return shell.openExternal(targetUrl);});
      }
    }
    return;
  }

  if (st.state === 'downloading' || st.state === 'verifying') {
    await dialog.showMessageBox(parent, {
      type: 'info',
      title: '正在后台下载更新',
      message: '正在下载墨屿 ' + st.latest_tag + '（' + (st.progress || 0) + '%）',
      detail: '下载并完成 SHA-256 校验后，界面右下角会提示你一键更新并重启。',
      buttons: ['知道了'],
      defaultId: 0,
      noLink: true,
    });
    return;
  }

  if (st.state === 'available') {
    if (st.can_self_update && (st.install_mode === 'mac-zip' || st.install_mode === 'win-exe')) {
      const result = await dialog.showMessageBox(parent, {
        type: 'info',
        title: '发现新版本',
        message: '发现墨屿新版本 ' + st.latest_tag,
        detail: '当前版本为 v' + current + '。软件可自动在后台下载安装包并完成 SHA-256 校验，完成后一键更新重启，所有作品数据不受影响。',
        buttons: ['立即自动下载更新', '前往发布页', '稍后再说'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      if (result.response === 0) {
        void updater.downloadUpdate().catch(() => {});
      } else if (result.response === 1) {
        await shell.openExternal(targetUrl);
      }
      return;
    }
    const extraHint = st.self_update_block_reason === 'readonly-volume' ?
      '（提示：请先将「墨屿」拖进「应用程序」文件夹运行，即可启用一键自动更新。）' : '';
    const result = await dialog.showMessageBox(parent, {
      type: 'info',
      title: '发现新版本',
      message: '发现墨屿新版本 ' + st.latest_tag,
      detail: '当前版本为 v' + current + '。可前往 GitHub 发布页下载对应系统的安装包，升级前建议先导出作品备份。' + extraHint,
      buttons: ['前往下载页', '稍后再说'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (result.response === 0) await shell.openExternal(targetUrl);
    return;
  }

  if (st.state === 'up-to-date') {
    await dialog.showMessageBox(parent, {
      type: 'info',
      title: '检查更新',
      message: '当前已是最新版本（v' + current + '）',
      detail: 'GitHub 最新发布版本为 ' + (st.latest_tag || ('v' + current)) + '，无需升级。',
      buttons: ['知道了'],
      defaultId: 0,
      noLink: true,
    });
    return;
  }

  const result = await dialog.showMessageBox(parent, {
    type: 'warning',
    title: '暂时无法检查更新',
    message: '未能连接到 GitHub 获取版本信息',
    detail: (st.error || ('当前版本为 v' + current + '。请检查网络后重试。')),
    buttons: ['打开发布页', '关闭'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (result.response === 0) await shell.openExternal(runtime.RELEASES_PAGE_URL);
}

function openAutoBackupsFolder() {
  const directory = path.join(app.getPath('userData'), 'auto-backups');
  fs.mkdirSync(directory, {recursive: true, mode: 0o700});
  return shell.openPath(directory);
}

function installMenu() {
  const template = [];
  if (process.platform === 'darwin') {
    template.push({label: applicationName, submenu: [
      {role: 'about', label: '关于墨屿'}, {type: 'separator'},
      {role: 'hide', label: '隐藏墨屿'}, {role: 'hideOthers', label: '隐藏其他'},
      {role: 'unhide', label: '显示全部'}, {type: 'separator'}, {role: 'quit', label: '退出墨屿'},
    ]});
  }
  const upd = updater && !serviceStopped ? updater.getStatus() : null;
  const updateItems = [];
  if (serviceStopped) {
    updateItems.push({label: '本机服务已停止，请先另存草稿', enabled: false});
  } else if (localPreview) {
    updateItems.push({label: '本机体验版，独立书库，不自动升级', enabled: false});
  } else if (upd?.state === 'downloaded' && upd.latest_tag) {
    updateItems.push({
      label: '重启并更新到 ' + upd.latest_tag + '…',
      click: () => { checkForUpdates().catch(() => {}); },
    });
  } else if (upd?.state === 'downloading' || upd?.state === 'verifying') {
    updateItems.push({
      label: '正在后台下载更新（' + (upd.progress || 0) + '%）…',
      enabled: false,
    });
  } else {
    updateItems.push({label: '检查更新…', click: () => { checkForUpdates().catch(() => {}); }});
  }
  if (upd) {
    updateItems.push(
      {
        label: '启动时自动检查 GitHub 更新',
        type: 'checkbox',
        checked: Boolean(upd.auto_check_enabled),
        click: item => { updater.updatePreferences({auto_check_enabled: Boolean(item.checked)}); },
      },
      {
        label: '发现新版本自动后台下载',
        type: 'checkbox',
        checked: Boolean(upd.auto_download_enabled),
        click: item => { updater.updatePreferences({auto_download_enabled: Boolean(item.checked)}); },
      },
    );
  }
  template.push({label: '编辑', submenu: [
    {role: 'undo', label: '撤销'}, {role: 'redo', label: '重做'}, {type: 'separator'},
    {role: 'cut', label: '剪切'}, {role: 'copy', label: '复制'},
    {role: 'paste', label: '粘贴'}, {role: 'selectAll', label: '全选'},
  ]}, {label: '窗口', submenu: [
    {role: 'resetZoom', label: '实际大小'}, {role: 'zoomIn', label: '放大'},
    {role: 'zoomOut', label: '缩小'}, {type: 'separator'},
    {role: 'togglefullscreen', label: '全屏'}, {role: 'minimize', label: '最小化'},
  ]}, {label: '帮助', submenu: [
    {label: '打开作品数据文件夹', click: () => shell.openPath(app.getPath('userData'))},
    {label: '打开自动备份文件夹', click: () => openAutoBackupsFolder()},
    {type: 'separator'},
    ...updateItems,
    {type: 'separator'},
    {label: '关于墨屿', click: () => dialog.showMessageBox(window, {type: 'info',
      title: applicationName, message: applicationName + ' ' + app.getVersion(),
      detail: localPreview ? '体验版使用独立书库，正式版的作品和配置不受影响。本版本不自动升级。' :
        '作品保存在本机，自动滚动备份保存在 auto-backups 目录。支持启动自动检查 GitHub 更新并一键升级。'})},
  ]});
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  configureLocalStorage();
  app.on('second-instance', () => {
    if (!startupComplete || !window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.on('before-quit', event => {
    event.preventDefault();
    requestShutdown();
  });
  app.on('window-all-closed', requestShutdown);
  app.whenReady().then(async () => {
    // Use an in-memory session for loopback requests. The author's window
    // keeps its existing persist:moyu partition, including all local drafts.
    serviceSession = session.fromPartition('moyu-service', {cache:false});
    initUpdater();
    installMenu();
    if (fatalFailure || quitting) return;
    await startBackend();
    if (fatalFailure || quitting) return;
    await registerLocalProtocol();
    if (fatalFailure || quitting) return;
    await startEditor();
  }).catch(() => fail('墨屿没有成功启动。请确认有足够磁盘空间，并重新打开软件。'));
}
