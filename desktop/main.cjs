'use strict';

const {app, BrowserWindow, Menu, dialog, net, protocol, session, shell} = require('electron');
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
const applicationName = '墨屿';
let backend, backendPort, window, stopping, quitting = false, backendFailed = false;
let startupComplete = false;
let updater = null;
let pendingUpdateSwap = null;
const token = runtime.newToken();

app.setName(applicationName);
try {
  app.setPath('userData', smoke ?
    runtime.smokeDataDirectory(process.env.MOYU_DESKTOP_TEST_DATA_DIR) :
    path.join(app.getPath('appData'), 'Moyu'));
} catch {
  process.stderr.write('MOYU_DESKTOP_INVALID_TEST_DIRECTORY\n');
  app.exit(1);
}

function fail(message) {
  if (backendFailed || quitting) return;
  backendFailed = true;
  if (smoke) {
    process.stderr.write('MOYU_DESKTOP_STARTUP_FAILED\n');
    app.exitCode = 1;
  } else {
    dialog.showErrorBox('墨屿暂时无法继续', message);
  }
  app.quit();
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
      backend.stdout.off('data', read);
      backend.stdout.on('data', () => {});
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
    backend.stdout.on('data', read);
    backend.once('error', () => complete(new Error('BACKEND_START_FAILED')));
    backend.once('exit', () => complete(new Error('BACKEND_EXITED')));
    // Never forward backend output: an exception may contain a user's text.
    backend.stderr.on('data', () => {});
  });
  backend.on('exit', () => {
    if (startupComplete && !quitting) {
      fail('本机写作服务已停止。请重新打开墨屿，作品和本机草稿会继续保留。');
    }
  });
  const response = await net.fetch('http://127.0.0.1:' + backendPort + '/api/desktop/health',
    {headers: {'X-Moyu-Desktop-Token': token}, redirect: 'error'});
  if (!response.ok || (await response.json()).ok !== true) throw new Error('BACKEND_NOT_HEALTHY');
  if (smoke) app.__moyuSmokeBackend = {pid: backend.pid, port: backendPort};
}

function stopBackend() {
  if (stopping) return stopping;
  stopping = new Promise(resolve => {
    if (!backend || backend.exitCode !== null || backend.signalCode !== null) return resolve();
    let killTimer = null;
    const finish = () => {clearTimeout(timer); if (killTimer) clearTimeout(killTimer); resolve();};
    const timer = setTimeout(() => {
      try {backend.kill();} catch {}
      killTimer = setTimeout(() => {
        try {backend.kill('SIGKILL');} catch {}
        finish();
      }, 2000);
    }, 3500);
    backend.once('exit', finish);
    try {backend.stdin.end();} catch {}
  });
  return stopping;
}

async function registerLocalProtocol() {
  const local = session.fromPartition('persist:moyu');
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
      const response = await net.fetch(runtime.proxyURL(request.url, backendPort), options);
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
      return Response.json({error: '本机服务暂时不可用，草稿仍保存在本机。'}, {status: 503});
    }
  });
  local.on('will-download', (_event, item, contents) => {
    if (!contents || contents !== window?.webContents || !runtime.isDownloadURL(item.getURL())) {
      item.cancel();
      return;
    }
    item.setSaveDialogOptions({title: '保存作品文件',
      defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename()))});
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
    title: applicationName, width: 1440, height: 1000, minWidth: 1100, minHeight: 760,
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
  window.webContents.on('will-prevent-unload', event => {
    if (backendFailed) {
      event.preventDefault();
      return;
    }
    const decision = dialog.showMessageBoxSync(window, {type: 'warning',
      title: '还有未保存的修改', message: '当前修改尚未保存，要继续编辑吗？',
      detail: '未保存的内容可能无法恢复。建议继续编辑，等待显示“已保存到本机”或导出备份后再退出。',
      buttons: ['继续编辑', '仍然退出'], defaultId: 0, cancelId: 0, noLink: true});
    if (decision === 1) {
      event.preventDefault();
    } else if (pendingUpdateSwap) {
      pendingUpdateSwap.rollback?.();
      pendingUpdateSwap = null;
    }
  });
  window.webContents.on('render-process-gone', () => {
    fail('创作窗口意外关闭。请重新打开墨屿，作品和已缓存草稿会继续保留。');
  });
  window.once('ready-to-show', () => {if (!smoke) window.show();});
  window.on('closed', () => {window = null; app.quit();});
  return window.loadURL(runtime.APP_ORIGIN + '/');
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
  if (smoke || updater) return;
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
  if (!updater || smoke) {
    return {ok: false, status: {desktop: true, supported: false, state: 'idle', current_version: app.getVersion()}};
  }
  const prepared = await updater.prepareInstall();
  if (!prepared.launch) {
    return {ok: false, status: prepared.status};
  }
  pendingUpdateSwap = prepared;
  setTimeout(() => {
    if (window && !window.isDestroyed()) {
      window.close();
    } else {
      app.quit();
    }
  }, 80);
  return {ok: true, status: prepared.status};
}

async function handleDesktopUpdateRequest(pathname, request) {
  if (smoke || !updater) {
    return updateJsonResponse({
      desktop: true,
      supported: false,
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
  if (smoke) return;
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
  const upd = updater ? updater.getStatus() : null;
  const updateItems = [];
  if (upd?.state === 'downloaded' && upd.latest_tag) {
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
      title: '墨屿', message: '墨屿 ' + app.getVersion(),
      detail: '作品保存在本机，自动滚动备份保存在 auto-backups 目录。支持启动自动检查 GitHub 更新并一键升级。'})},
  ]});
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.on('before-quit', event => {
    event.preventDefault();
    if (quitting) return;
    if (window && !window.isDestroyed()) {
      window.close();
      return;
    }
    quitting = true;
    updater?.stopAutoSchedule?.();
    const swap = pendingUpdateSwap;
    pendingUpdateSwap = null;
    stopBackend().then(async () => {
      if (swap?.launch && !backendFailed) {
        try {await swap.launch();} catch {}
      }
    }).finally(() => app.exit(backendFailed ? 1 : 0));
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    initUpdater();
    installMenu();
    await startBackend();
    await registerLocalProtocol();
    await createWindow();
    startupComplete = true;
    if (!smoke && updater) updater.startAutoSchedule({initialDelayMs: 4500});
  }).catch(() => fail('墨屿没有成功启动。请确认有足够磁盘空间，并重新打开软件。'));
}
