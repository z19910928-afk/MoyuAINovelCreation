'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile, spawn} = require('node:child_process');
const {promisify} = require('node:util');
const runtime = require('./runtime.cjs');

const execFileAsync = promisify(execFile);

const MAX_RELEASE_ASSET_BYTES = 512 * 1024 * 1024;
const MAX_CHECKSUM_BYTES = 64 * 1024;
const MAX_REDIRECT_HOPS = 5;
const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const EXPECTED_MAC_BUNDLE_ID = 'com.moyu.writer';
const EXPECTED_MAC_APP_NAME = '墨屿.app';

const MAC_SWAP_SCRIPT = `#!/bin/sh
set -eu
PARENT_PID="$1"
TARGET_APP="$2"
STAGED_APP="$3"
BACKUP_APP="$4"
CLEANUP_DIR="$5"
RELAUNCH_FLAG="$6"
TARGET_UID="\${7:-}"

relaunch_app() {
  if [ "$RELAUNCH_FLAG" != "1" ]; then
    return 0
  fi
  if [ "$(id -u)" = "0" ] && [ -n "$TARGET_UID" ] && [ "$TARGET_UID" != "0" ]; then
    /bin/launchctl asuser "$TARGET_UID" /usr/bin/open -n "$TARGET_APP" >/dev/null 2>&1 || true
  else
    /usr/bin/open -n "$TARGET_APP" >/dev/null 2>&1 || true
  fi
}

WAIT_COUNT=0
while kill -0 "$PARENT_PID" 2>/dev/null; do
  WAIT_COUNT=$((WAIT_COUNT + 1))
  if [ "$WAIT_COUNT" -ge 100 ]; then
    exit 0
  fi
  sleep 0.2
done

if kill -0 "$PARENT_PID" 2>/dev/null; then
  exit 0
fi

sleep 0.3
rm -rf -- "$BACKUP_APP"
mv -- "$TARGET_APP" "$BACKUP_APP"
if mv -- "$STAGED_APP" "$TARGET_APP"; then
  /usr/bin/xattr -cr "$TARGET_APP" 2>/dev/null || true
  rm -rf -- "$BACKUP_APP" "$CLEANUP_DIR"
  relaunch_app
  exit 0
else
  if [ -e "$BACKUP_APP" ]; then
    rm -rf -- "$TARGET_APP" 2>/dev/null || true
    mv -- "$BACKUP_APP" "$TARGET_APP" || true
  fi
  rm -rf -- "$CLEANUP_DIR"
  relaunch_app
  exit 1
fi
`;

const WIN_UPDATE_SCRIPT = `$ErrorActionPreference = 'Stop'
$parentPid = [int]$env:MOYU_UPD_PID
$installer = $env:MOYU_UPD_INSTALLER
$targetExe = $env:MOYU_UPD_TARGET_EXE
$cleanupDir = $env:MOYU_UPD_CLEANUP
$relaunch = $env:MOYU_UPD_RELAUNCH

for ($i = 0; $i -lt 100; $i++) {
  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 200
}
if (Get-Process -Id $parentPid -ErrorAction SilentlyContinue) { exit 0 }
Start-Sleep -Milliseconds 300

try {
  $proc = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
  if ($proc.ExitCode -eq 0) {
    if ($relaunch -eq '1' -and $targetExe -and (Test-Path -LiteralPath $targetExe)) {
      Start-Process -FilePath $targetExe | Out-Null
    }
    if ($cleanupDir -and (Test-Path -LiteralPath $cleanupDir)) {
      Remove-Item -LiteralPath $cleanupDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    exit 0
  }
} catch {
  # Silent install may need UAC elevation; fall back to interactive verified installer.
}

Start-Process -FilePath $installer | Out-Null
exit 0
`;

function safeRemove(targetPath) {
  if (!targetPath) return;
  try {
    fs.rmSync(targetPath, {recursive: true, force: true});
  } catch {
    // Best-effort cleanup.
  }
}

function sha256EqualHex(actualHex, expectedHex) {
  if (typeof actualHex !== 'string' || typeof expectedHex !== 'string') return false;
  const a = actualHex.trim().toLowerCase();
  const b = expectedHex.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function readJsonFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonFileAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), {recursive: true, mode: 0o700});
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), {encoding: 'utf8', mode: 0o600});
  fs.renameSync(tmpPath, filePath);
}

function singleQuotePosix(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

async function fetchWithTrustedRedirects(initialUrl, {
  fetchImpl,
  headers = {},
  signal,
  urlValidator = runtime.isTrustedDownloadRedirectURL,
  maxRedirects = MAX_REDIRECT_HOPS,
} = {}) {
  let currentUrl = String(initialUrl || '');
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (!urlValidator(currentUrl)) {
      throw new Error('UPDATE_UNTRUSTED_DOWNLOAD_URL');
    }
    const response = await fetchImpl(currentUrl, {
      headers,
      redirect: 'manual',
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('UPDATE_REDIRECT_MISSING_LOCATION');
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return response;
  }
  throw new Error('UPDATE_TOO_MANY_REDIRECTS');
}

async function downloadAndHashFile(url, destinationPath, {
  fetchImpl,
  headers = {},
  signal,
  maxBytes = MAX_RELEASE_ASSET_BYTES,
  urlValidator = runtime.isTrustedDownloadRedirectURL,
  onProgress,
} = {}) {
  fs.mkdirSync(path.dirname(destinationPath), {recursive: true, mode: 0o700});
  const partPath = `${destinationPath}.part`;
  safeRemove(partPath);
  const response = await fetchWithTrustedRedirects(url, {fetchImpl, headers, signal, urlValidator});
  if (!response.ok) {
    throw new Error('UPDATE_DOWNLOAD_HTTP_' + response.status);
  }
  const contentLength = Number(response.headers.get('content-length') || '0');
  const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0;
  if (totalBytes > maxBytes) {
    throw new Error('UPDATE_DOWNLOAD_TOO_LARGE');
  }
  const hasher = crypto.createHash('sha256');
  const writer = fs.createWriteStream(partPath, {mode: 0o600});
  let downloadedBytes = 0;
  let lastProgressAt = 0;

  const writeChunk = chunk => new Promise((resolve, reject) => {
    if (!writer.write(chunk)) {
      writer.once('drain', resolve);
      writer.once('error', reject);
    } else {
      resolve();
    }
  });

  try {
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        downloadedBytes += buf.length;
        if (downloadedBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('UPDATE_DOWNLOAD_TOO_LARGE');
        }
        hasher.update(buf);
        await writeChunk(buf);
        const now = Date.now();
        if (onProgress && (now - lastProgressAt >= 120 || (totalBytes > 0 && downloadedBytes >= totalBytes))) {
          lastProgressAt = now;
          onProgress({downloadedBytes, totalBytes});
        }
      }
    } else {
      const buf = Buffer.from(await response.arrayBuffer());
      downloadedBytes = buf.length;
      if (downloadedBytes > maxBytes) throw new Error('UPDATE_DOWNLOAD_TOO_LARGE');
      hasher.update(buf);
      await writeChunk(buf);
      if (onProgress) onProgress({downloadedBytes, totalBytes: totalBytes || downloadedBytes});
    }
    await new Promise((resolve, reject) => {
      writer.once('error', reject);
      writer.end(resolve);
    });
    fs.renameSync(partPath, destinationPath);
    return {
      filePath: destinationPath,
      sha256: hasher.digest('hex'),
      bytes: downloadedBytes,
    };
  } catch (error) {
    try {writer.destroy();} catch {}
    safeRemove(partPath);
    throw error;
  }
}

async function fetchChecksumText(url, {
  fetchImpl,
  headers = {},
  signal,
  urlValidator = runtime.isTrustedDownloadRedirectURL,
} = {}) {
  const response = await fetchWithTrustedRedirects(url, {fetchImpl, headers, signal, urlValidator});
  if (!response.ok) throw new Error('UPDATE_CHECKSUM_HTTP_' + response.status);
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.length > MAX_CHECKSUM_BYTES) throw new Error('UPDATE_CHECKSUM_TOO_LARGE');
  return buf.toString('utf8');
}

async function readMacPlistInfo(appBundlePath) {
  const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plistPath)) throw new Error('UPDATE_MAC_PLIST_MISSING');
  const {stdout} = await execFileAsync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], {
    timeout: 15000,
    maxBuffer: 1024 * 1024,
  });
  const parsed = JSON.parse(stdout);
  return {
    bundleId: typeof parsed?.CFBundleIdentifier === 'string' ? parsed.CFBundleIdentifier : '',
    shortVersion: typeof parsed?.CFBundleShortVersionString === 'string' ? parsed.CFBundleShortVersionString : '',
  };
}

async function prepareMacExtractedApp(zipPath, stagingDir, {
  expectedVersion = '',
  expectedAppName = EXPECTED_MAC_APP_NAME,
  expectedBundleId = EXPECTED_MAC_BUNDLE_ID,
  skipCodesignVerify = false,
} = {}) {
  const extractDir = path.join(stagingDir, 'extracted');
  safeRemove(extractDir);
  fs.mkdirSync(extractDir, {recursive: true, mode: 0o700});
  await execFileAsync('/usr/bin/ditto', ['-xk', zipPath, extractDir], {timeout: 180000});
  const entries = fs.readdirSync(extractDir, {withFileTypes: true})
    .filter(entry => entry.name.endsWith('.app'));
  if (entries.length !== 1 || entries[0].name !== expectedAppName || entries[0].isSymbolicLink() || !entries[0].isDirectory()) {
    throw new Error('UPDATE_MAC_BUNDLE_INVALID');
  }
  const stagedApp = path.join(extractDir, entries[0].name);
  const exePath = path.join(stagedApp, 'Contents', 'MacOS', path.basename(expectedAppName, '.app'));
  if (!fs.existsSync(exePath) || fs.lstatSync(exePath).isSymbolicLink()) {
    throw new Error('UPDATE_MAC_EXECUTABLE_MISSING');
  }
  const resolvedApp = fs.realpathSync(stagedApp);
  const resolvedExe = fs.realpathSync(exePath);
  if (!resolvedExe.startsWith(resolvedApp + path.sep)) {
    throw new Error('UPDATE_MAC_EXECUTABLE_ESCAPE');
  }
  try {
    await execFileAsync('/usr/bin/xattr', ['-cr', stagedApp], {timeout: 30000});
  } catch {
    // Best-effort quarantine cleanup.
  }
  const plistInfo = await readMacPlistInfo(stagedApp);
  if (expectedBundleId && plistInfo.bundleId !== expectedBundleId) {
    throw new Error('UPDATE_MAC_BUNDLE_ID_MISMATCH');
  }
  if (expectedVersion && plistInfo.shortVersion &&
      runtime.compareVersions(plistInfo.shortVersion, expectedVersion) !== 0) {
    throw new Error('UPDATE_MAC_VERSION_MISMATCH');
  }
  if (!skipCodesignVerify) {
    await execFileAsync('/usr/bin/codesign', ['--verify', '--deep', '--strict', stagedApp], {timeout: 120000});
  }
  return {stagedApp, plistInfo};
}

function writeMacSwapHelper(stagingDir) {
  const scriptPath = path.join(stagingDir, 'apply-update.sh');
  fs.writeFileSync(scriptPath, MAC_SWAP_SCRIPT, {encoding: 'utf8', mode: 0o700});
  return scriptPath;
}

function writeWindowsUpdateHelper(stagingDir) {
  const scriptPath = path.join(stagingDir, 'apply-update.ps1');
  fs.writeFileSync(scriptPath, WIN_UPDATE_SCRIPT, {encoding: 'utf8', mode: 0o600});
  return scriptPath;
}

function canWriteDirectory(dirPath) {
  try {
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function friendlyErrorMessage(error) {
  const code = String(error?.message || error || '');
  if (code.includes('UPDATE_CHECK_HTTP_403') || code.includes('UPDATE_CHECK_HTTP_429')) {
    return 'GitHub 接口请求较频繁，请稍后重试，或点击打开发布页手动查看。';
  }
  if (code.includes('UPDATE_CHECK_HTTP_404')) {
    return 'GitHub 仓库暂无可下载的正式版本。';
  }
  if (code.includes('UPDATE_CHECKSUM_MISMATCH')) {
    return '安装包 SHA-256 校验未通过，已自动删除临时文件以保障安全，请稍后重试。';
  }
  if (code.includes('UPDATE_CHECKSUM_MISSING')) {
    return '当前发布版本缺少官方 SHA-256 校验文件，已阻止自动安装，请前往 GitHub 发布页核对。';
  }
  if (code.includes('UPDATE_UNTRUSTED_DOWNLOAD_URL')) {
    return '下载链接不在官方 GitHub 受信任域名内，已拦截更新。';
  }
  if (code.includes('UPDATE_MAC_READONLY_VOLUME')) {
    return '当前正从安装包镜像直接运行，请先将「墨屿」拖入「应用程序」文件夹后再使用自动更新。';
  }
  if (code.includes('UPDATE_MAC_CODESIGN') || code.includes('codesign')) {
    return '新版应用签名完整性检查未通过，已中止替换以保护现有安装。';
  }
  if (code.includes('UPDATE_MAC_BUNDLE') || code.includes('UPDATE_MAC_VERSION') || code.includes('UPDATE_MAC_EXECUTABLE')) {
    return '新版安装包结构校验未通过，已保留原有程序不受影响。';
  }
  if (code.includes('UPDATE_NOT_PACKAGED')) {
    return '当前为本地开发运行模式，不支持原地覆盖更新；请前往 GitHub 发布页查看安装包。';
  }
  if (code.includes('AbortError') || code.includes('UPDATE_ABORTED')) {
    return '已取消本次更新下载。';
  }
  return '未能完成与 GitHub 的更新通信，请检查网络连接后重试。';
}

function createDesktopUpdater({
  currentVersion,
  userDataDir,
  packaged = false,
  platform = process.platform,
  arch = process.arch,
  execPath = process.execPath,
  fetchImpl = globalThis.fetch,
  releaseApiUrl = runtime.LATEST_RELEASE_API,
  urlValidator = runtime.isTrustedDownloadRedirectURL,
  releaseAssetSelector = runtime.selectReleaseAssets,
  onStatusChange = () => {},
  requestQuit = () => {},
  openPath = null,
  skipCodesignVerify = false,
  relaunchAfterUpdate = true,
  checkIntervalMs = DEFAULT_CHECK_INTERVAL_MS,
} = {}) {
  const prefsPath = path.join(userDataDir, 'updater-prefs.json');
  const updatesRoot = path.join(userDataDir, 'updates');
  let prefs = readJsonFile(prefsPath);
  if (typeof prefs.autoCheckEnabled !== 'boolean') prefs.autoCheckEnabled = true;
  if (typeof prefs.autoDownloadEnabled !== 'boolean') prefs.autoDownloadEnabled = true;

  let justUpdated = null;
  if (prefs.pendingAppliedTo && runtime.compareVersions(currentVersion, prefs.pendingAppliedTo) === 0) {
    justUpdated = {
      from: String(prefs.pendingAppliedFrom || ''),
      to: String(prefs.pendingAppliedTo || ''),
    };
    delete prefs.pendingAppliedFrom;
    delete prefs.pendingAppliedTo;
    try {writeJsonFileAtomic(prefsPath, prefs);} catch {}
    // Clean up any leftover updates staging directories after successful relaunch.
    safeRemove(updatesRoot);
  }

  let checkInFlight = null;
  let downloadController = null;
  let periodicTimer = null;
  let startupTimer = null;
  let downloadedArtifact = null; // { version, tag, filePath, stagingDir, installMode, assetName, sha256 }

  const macBundle = platform === 'darwin' ? runtime.resolveMacAppBundle(execPath) : null;
  const selfUpdateCapability = (() => {
    if (!packaged) return {canInstall: false, reason: 'not-packaged'};
    if (platform === 'darwin') {
      if (!macBundle) return {canInstall: false, reason: 'invalid-bundle'};
      if (macBundle.readOnlyVolume) return {canInstall: false, reason: 'readonly-volume'};
      return {canInstall: true, needsAdmin: !canWriteDirectory(macBundle.parentDir)};
    }
    if (platform === 'win32' && arch === 'x64') {
      return {canInstall: true, needsAdmin: false};
    }
    return {canInstall: false, reason: 'unsupported-platform'};
  })();

  const state = {
    desktop: true,
    supported: true,
    packaged: Boolean(packaged),
    platform,
    arch,
    can_self_update: selfUpdateCapability.canInstall,
    self_update_block_reason: selfUpdateCapability.canInstall ? '' : (selfUpdateCapability.reason || ''),
    current_version: String(currentVersion || '0.0.0'),
    state: 'idle',
    latest_version: '',
    latest_tag: '',
    release_url: runtime.RELEASES_PAGE_URL,
    release_notes: '',
    published_at: '',
    asset_name: '',
    asset_size: 0,
    install_mode: 'manual',
    downloaded_bytes: 0,
    total_bytes: 0,
    progress: 0,
    error: '',
    checked_at: String(prefs.lastCheckedAt || ''),
    auto_check_enabled: Boolean(prefs.autoCheckEnabled),
    auto_download_enabled: Boolean(prefs.autoDownloadEnabled),
    dismissed_version: String(prefs.dismissedVersion || ''),
    just_updated_from: justUpdated?.from || '',
    just_updated_to: justUpdated?.to || '',
  };

  let latestSelection = null;

  function persistPrefs() {
    try {
      writeJsonFileAtomic(prefsPath, prefs);
    } catch {
      // Best-effort preferences persistence.
    }
  }

  function emit() {
    try {onStatusChange(getStatus());} catch {}
  }

  function getStatus() {
    return {...state};
  }

  function updatePreferences(patch = {}) {
    if (typeof patch.auto_check_enabled === 'boolean') {
      prefs.autoCheckEnabled = patch.auto_check_enabled;
      state.auto_check_enabled = patch.auto_check_enabled;
    }
    if (typeof patch.auto_download_enabled === 'boolean') {
      prefs.autoDownloadEnabled = patch.auto_download_enabled;
      state.auto_download_enabled = patch.auto_download_enabled;
    }
    if (typeof patch.dismissed_version === 'string') {
      prefs.dismissedVersion = patch.dismissed_version.trim();
      state.dismissed_version = prefs.dismissedVersion;
    }
    if (patch.clear_just_updated === true) {
      state.just_updated_from = '';
      state.just_updated_to = '';
    }
    persistPrefs();
    emit();
    return getStatus();
  }

  async function checkForUpdates({silent = false, force = false} = {}) {
    if (checkInFlight) return checkInFlight;
    if (['downloading', 'verifying', 'installing'].includes(state.state)) {
      return getStatus();
    }
    checkInFlight = (async () => {
      const prevState = state.state;
      const nowMs = Date.now();
      const lastMs = prefs.lastCheckedAt ? Date.parse(prefs.lastCheckedAt) : 0;
      if (silent && !force && lastMs && (nowMs - lastMs) < checkIntervalMs && prefs.cachedRelease) {
        applyReleasePayload(prefs.cachedRelease, {silent});
        return getStatus();
      }
      state.state = 'checking';
      state.error = '';
      emit();
      try {
        const headers = {
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'Moyu-Desktop/' + state.current_version,
        };
        if (prefs.etag && prefs.cachedRelease) {
          headers['If-None-Match'] = prefs.etag;
        }
        const response = await fetchImpl(releaseApiUrl, {
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(12000),
        });
        let payload;
        if (response.status === 304 && prefs.cachedRelease) {
          payload = prefs.cachedRelease;
        } else if (!response.ok) {
          throw new Error('UPDATE_CHECK_HTTP_' + response.status);
        } else {
          payload = await response.json();
          const etag = response.headers.get('etag');
          if (etag) prefs.etag = etag;
          prefs.cachedRelease = {
            tag_name: payload?.tag_name,
            html_url: payload?.html_url,
            body: typeof payload?.body === 'string' ? payload.body.slice(0, 4000) : '',
            published_at: payload?.published_at || '',
            assets: Array.isArray(payload?.assets) ? payload.assets.map(item => ({
              name: item?.name,
              size: item?.size,
              digest: item?.digest,
              browser_download_url: item?.browser_download_url,
            })) : [],
          };
        }
        prefs.lastCheckedAt = new Date().toISOString();
        state.checked_at = prefs.lastCheckedAt;
        persistPrefs();
        applyReleasePayload(payload, {silent});
        if (state.state === 'available' && state.auto_download_enabled &&
            state.can_self_update && latestSelection?.asset &&
            (latestSelection.installMode === 'mac-zip' || latestSelection.installMode === 'win-exe') &&
            latestSelection.checksumAsset) {
          void downloadUpdate().catch(() => {});
        }
        return getStatus();
      } catch (error) {
        state.error = friendlyErrorMessage(error);
        state.state = silent && prevState === 'downloaded' ? 'downloaded' : 'error';
        emit();
        return getStatus();
      } finally {
        checkInFlight = null;
      }
    })();
    return checkInFlight;
  }

  function applyReleasePayload(payload, {silent = false} = {}) {
    const latestTag = typeof payload?.tag_name === 'string' ? payload.tag_name.trim() : '';
    const cmp = runtime.compareVersions(latestTag, state.current_version);
    if (cmp === null) throw new Error('UPDATE_CHECK_INVALID_VERSION');
    const targetUrl = runtime.isTrustedReleaseURL(payload?.html_url) ?
      payload.html_url : runtime.RELEASES_PAGE_URL;
    const selection = releaseAssetSelector(payload, {platform, arch});
    latestSelection = selection;
    state.latest_tag = latestTag;
    state.latest_version = selection?.version || latestTag.replace(/^v/, '');
    state.release_url = targetUrl;
    state.release_notes = typeof payload?.body === 'string' ? payload.body.slice(0, 1200) : '';
    state.published_at = String(payload?.published_at || '');
    state.asset_name = selection?.asset?.name || '';
    state.asset_size = selection?.asset?.size || 0;
    state.install_mode = selection?.installMode || 'manual';
    state.error = '';

    if (cmp <= 0) {
      state.state = 'up-to-date';
      downloadedArtifact = null;
      emit();
      return;
    }

    if (!silent && state.dismissed_version === state.latest_version) {
      prefs.dismissedVersion = '';
      state.dismissed_version = '';
      persistPrefs();
    }

    if (downloadedArtifact && downloadedArtifact.version === state.latest_version &&
        fs.existsSync(downloadedArtifact.filePath)) {
      state.state = 'downloaded';
      state.progress = 100;
      emit();
      return;
    }

    state.state = 'available';
    state.downloaded_bytes = 0;
    state.total_bytes = state.asset_size;
    state.progress = 0;
    emit();
  }

  async function downloadUpdate() {
    if (state.state === 'downloading' || state.state === 'verifying') return getStatus();
    if (state.state === 'downloaded' && downloadedArtifact && fs.existsSync(downloadedArtifact.filePath)) {
      return getStatus();
    }
    if (!latestSelection || !latestSelection.asset) {
      await checkForUpdates({silent: false, force: true});
    }
    if (!latestSelection || runtime.compareVersions(latestSelection.tag, state.current_version) <= 0) {
      return getStatus();
    }
    const {asset, checksumAsset, version, tag, installMode} = latestSelection;
    if (!asset) {
      state.state = 'error';
      state.error = '当前系统架构暂无可自动下载的安装包，请前往 GitHub 发布页查看。';
      emit();
      return getStatus();
    }
    if (!checksumAsset) {
      state.state = 'error';
      state.error = friendlyErrorMessage(new Error('UPDATE_CHECKSUM_MISSING'));
      emit();
      return getStatus();
    }

    const stagingDir = path.join(updatesRoot, `v${version}-${Date.now()}`);
    const destPath = path.join(stagingDir, path.basename(asset.name));
    downloadController = new AbortController();
    state.state = 'downloading';
    state.error = '';
    state.downloaded_bytes = 0;
    state.total_bytes = asset.size || 0;
    state.progress = 0;
    emit();

    const reqHeaders = {'User-Agent': 'Moyu-Desktop/' + state.current_version};
    try {
      const checksumText = await fetchChecksumText(checksumAsset.url, {
        fetchImpl,
        headers: reqHeaders,
        signal: downloadController.signal,
        urlValidator,
      });
      const sums = runtime.parseSha256Sums(checksumText);
      const expectedSha256 = sums.get(asset.name);
      if (!expectedSha256) {
        throw new Error('UPDATE_CHECKSUM_MISSING');
      }
      if (asset.apiDigest && !sha256EqualHex(asset.apiDigest, expectedSha256)) {
        throw new Error('UPDATE_CHECKSUM_MISMATCH');
      }

      const downloaded = await downloadAndHashFile(asset.url, destPath, {
        fetchImpl,
        headers: reqHeaders,
        signal: downloadController.signal,
        urlValidator,
        onProgress: ({downloadedBytes, totalBytes}) => {
          state.downloaded_bytes = downloadedBytes;
          state.total_bytes = totalBytes || asset.size || downloadedBytes;
          state.progress = state.total_bytes > 0 ?
            Math.min(99, Math.round((downloadedBytes / state.total_bytes) * 100)) : 0;
          emit();
        },
      });

      state.state = 'verifying';
      state.progress = 99;
      emit();

      if (!sha256EqualHex(downloaded.sha256, expectedSha256)) {
        safeRemove(stagingDir);
        throw new Error('UPDATE_CHECKSUM_MISMATCH');
      }

      // Clean older staged versions before storing the verified one.
      if (downloadedArtifact && downloadedArtifact.stagingDir && downloadedArtifact.stagingDir !== stagingDir) {
        safeRemove(downloadedArtifact.stagingDir);
      }

      downloadedArtifact = {
        version,
        tag,
        filePath: downloaded.filePath,
        stagingDir,
        installMode,
        assetName: asset.name,
        sha256: downloaded.sha256,
      };
      state.state = 'downloaded';
      state.downloaded_bytes = downloaded.bytes;
      state.total_bytes = downloaded.bytes;
      state.progress = 100;
      state.error = '';
      emit();
      return getStatus();
    } catch (error) {
      safeRemove(stagingDir);
      const aborted = error?.name === 'AbortError' || String(error?.message || '').includes('Abort');
      state.state = aborted ? 'available' : 'error';
      state.error = aborted ? '' : friendlyErrorMessage(error);
      state.downloaded_bytes = 0;
      state.progress = 0;
      emit();
      return getStatus();
    } finally {
      downloadController = null;
    }
  }

  function cancelDownload() {
    if (downloadController) {
      try {downloadController.abort();} catch {}
      downloadController = null;
    }
    return getStatus();
  }

  async function prepareInstall() {
    if (state.state === 'installing') return {status: getStatus(), launch: null};
    if (!packaged) {
      state.state = 'error';
      state.error = friendlyErrorMessage(new Error('UPDATE_NOT_PACKAGED'));
      emit();
      return {status: getStatus(), launch: null};
    }
    if (!downloadedArtifact || !fs.existsSync(downloadedArtifact.filePath)) {
      await downloadUpdate();
      if (!downloadedArtifact || !fs.existsSync(downloadedArtifact.filePath)) {
        return {status: getStatus(), launch: null};
      }
    }

    state.state = 'installing';
    state.error = '';
    emit();

    try {
      if (platform === 'darwin') {
        if (!macBundle) throw new Error('UPDATE_MAC_BUNDLE_INVALID');
        if (macBundle.readOnlyVolume) throw new Error('UPDATE_MAC_READONLY_VOLUME');
        if (downloadedArtifact.installMode === 'mac-dmg') {
          if (typeof openPath === 'function') await openPath(downloadedArtifact.filePath);
          state.state = 'downloaded';
          emit();
          return {status: getStatus(), launch: null};
        }
        const {stagedApp} = await prepareMacExtractedApp(downloadedArtifact.filePath, downloadedArtifact.stagingDir, {
          expectedVersion: downloadedArtifact.version,
          expectedAppName: macBundle.appName,
          skipCodesignVerify,
        });
        const backupApp = path.join(macBundle.parentDir, `.${macBundle.appName}.moyu-old-${process.pid}`);
        const scriptPath = writeMacSwapHelper(downloadedArtifact.stagingDir);
        const relaunchArg = relaunchAfterUpdate ? '1' : '0';
        const writable = canWriteDirectory(macBundle.parentDir);
        const targetBundle = macBundle.bundlePath;
        const cleanupDir = downloadedArtifact.stagingDir;
        const nextVersion = downloadedArtifact.version;

        const launch = async () => {
          prefs.pendingAppliedFrom = state.current_version;
          prefs.pendingAppliedTo = nextVersion;
          persistPrefs();
          if (writable) {
            const child = spawn('/bin/sh', [
              scriptPath,
              String(process.pid),
              targetBundle,
              stagedApp,
              backupApp,
              cleanupDir,
              relaunchArg,
            ], {
              detached: true,
              stdio: 'ignore',
            });
            child.unref();
          } else {
            const uidArg = typeof process.getuid === 'function' ? String(process.getuid()) : '';
            const shellCmd = [
              '/bin/sh',
              scriptPath,
              String(process.pid),
              targetBundle,
              stagedApp,
              backupApp,
              cleanupDir,
              relaunchArg,
              uidArg,
            ].map(singleQuotePosix).join(' ') + ' >/dev/null 2>&1 &';
            const osaScript = `do shell script ${JSON.stringify(shellCmd)} with administrator privileges`;
            await execFileAsync('/usr/bin/osascript', ['-e', osaScript], {timeout: 120000});
          }
        };
        return {status: getStatus(), launch, rollback: () => {
          state.state = 'downloaded';
          state.error = '';
          emit();
        }};
      }

      if (platform === 'win32') {
        if (downloadedArtifact.installMode !== 'win-exe') {
          if (typeof openPath === 'function') await openPath(downloadedArtifact.filePath);
          state.state = 'downloaded';
          emit();
          return {status: getStatus(), launch: null};
        }
        const scriptPath = writeWindowsUpdateHelper(downloadedArtifact.stagingDir);
        const installerPath = downloadedArtifact.filePath;
        const cleanupDir = downloadedArtifact.stagingDir;
        const nextVersion = downloadedArtifact.version;
        const launch = async () => {
          prefs.pendingAppliedFrom = state.current_version;
          prefs.pendingAppliedTo = nextVersion;
          persistPrefs();
          const child = spawn('powershell.exe', [
            '-NoProfile',
            '-ExecutionPolicy', 'Bypass',
            '-WindowStyle', 'Hidden',
            '-File', scriptPath,
          ], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            env: {
              ...process.env,
              MOYU_UPD_PID: String(process.pid),
              MOYU_UPD_INSTALLER: installerPath,
              MOYU_UPD_TARGET_EXE: execPath,
              MOYU_UPD_CLEANUP: cleanupDir,
              MOYU_UPD_RELAUNCH: relaunchAfterUpdate ? '1' : '0',
            },
          });
          child.unref();
        };
        return {status: getStatus(), launch, rollback: () => {
          state.state = 'downloaded';
          state.error = '';
          emit();
        }};
      }

      throw new Error('UPDATE_UNSUPPORTED_PLATFORM');
    } catch (error) {
      delete prefs.pendingAppliedFrom;
      delete prefs.pendingAppliedTo;
      persistPrefs();
      state.state = 'error';
      state.error = friendlyErrorMessage(error);
      emit();
      return {status: getStatus(), launch: null};
    }
  }

  async function installUpdate() {
    const prepared = await prepareInstall();
    if (!prepared.launch) return prepared.status;
    try {
      await prepared.launch();
      await requestQuit();
      return getStatus();
    } catch (error) {
      delete prefs.pendingAppliedFrom;
      delete prefs.pendingAppliedTo;
      persistPrefs();
      state.state = 'error';
      state.error = friendlyErrorMessage(error);
      emit();
      return getStatus();
    }
  }

  function startAutoSchedule({initialDelayMs = 4500} = {}) {
    stopAutoSchedule();
    if (state.auto_check_enabled) {
      startupTimer = setTimeout(() => {
        if (state.auto_check_enabled) {
          void checkForUpdates({silent: true, force: false}).catch(() => {});
        }
      }, initialDelayMs);
      if (typeof startupTimer.unref === 'function') startupTimer.unref();
    }
    periodicTimer = setInterval(() => {
      if (state.auto_check_enabled) {
        void checkForUpdates({silent: true, force: false}).catch(() => {});
      }
    }, checkIntervalMs);
    if (typeof periodicTimer.unref === 'function') periodicTimer.unref();
  }

  function stopAutoSchedule() {
    if (startupTimer) {clearTimeout(startupTimer); startupTimer = null;}
    if (periodicTimer) {clearInterval(periodicTimer); periodicTimer = null;}
    cancelDownload();
  }

  return {
    getStatus,
    updatePreferences,
    checkForUpdates,
    downloadUpdate,
    cancelDownload,
    prepareInstall,
    installUpdate,
    startAutoSchedule,
    stopAutoSchedule,
  };
}

module.exports = {
  MAC_SWAP_SCRIPT,
  WIN_UPDATE_SCRIPT,
  MAX_RELEASE_ASSET_BYTES,
  DEFAULT_CHECK_INTERVAL_MS,
  sha256EqualHex,
  fetchWithTrustedRedirects,
  downloadAndHashFile,
  fetchChecksumText,
  prepareMacExtractedApp,
  writeMacSwapHelper,
  writeWindowsUpdateHelper,
  friendlyErrorMessage,
  createDesktopUpdater,
};
