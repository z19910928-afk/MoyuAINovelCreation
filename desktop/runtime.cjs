'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const APP_ORIGIN = 'moyu://app';
const GITHUB_REPO = 'z19910928-afk/MoyuAINovelCreation';
const RELEASES_PAGE_URL = 'https://github.com/' + GITHUB_REPO + '/releases';
const LATEST_RELEASE_API = 'https://api.github.com/repos/' + GITHUB_REPO + '/releases/latest';
const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function isAppURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'moyu:' && url.hostname === 'app' &&
      !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
}

function isDownloadURL(value) {
  return isAppURL(value) || value.startsWith('blob:' + APP_ORIGIN + '/');
}

function proxyURL(value, port) {
  if (!isAppURL(value) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('INVALID_LOCAL_REQUEST');
  }
  const url = new URL(value);
  return 'http://127.0.0.1:' + port + url.pathname + url.search;
}

function proxyHeaders(source, port, token) {
  const headers = new Headers(source);
  for (const key of ['host', 'origin', 'referer', 'authorization', 'cookie',
    'x-moyu-desktop-token', 'x-forwarded-host', 'x-forwarded-proto']) {
    headers.delete(key);
  }
  const origin = 'http://127.0.0.1:' + port;
  headers.set('Origin', origin);
  headers.set('Referer', origin + '/');
  headers.set('X-Moyu-Desktop-Token', token);
  return headers;
}

function backendEnvironment(inherited, dataDirectory, token) {
  const env = {...inherited};
  for (const key of Object.keys(env)) {
    if (/^MOYU_/i.test(key) || /^(PYTHONHOME|PYTHONPATH|NODE_OPTIONS|ELECTRON_RUN_AS_NODE)$/i.test(key)) {
      delete env[key];
    }
  }
  return {...env, PYTHONNOUSERSITE: '1', PYTHONUNBUFFERED: '1',
    PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8',
    MOYU_DESKTOP_DATA_DIR: dataDirectory, MOYU_DESKTOP_TOKEN: token,
    MOYU_DESKTOP_PORT: '0', MOYU_DESKTOP_PARENT_PIPE: '1'};
}

function smokeDataDirectory(input) {
  if (!input || !path.isAbsolute(input)) throw new Error('SMOKE_DATA_DIRECTORY_REQUIRED');
  const directory = fs.realpathSync(input);
  const temporary = fs.realpathSync(os.tmpdir());
  const relative = path.relative(temporary, directory);
  const parts = relative.split(path.sep);
  if (parts.length !== 2 || !/^moyu-desktop-smoke-[A-Za-z0-9_-]+$/.test(parts[0]) ||
      parts[1] !== 'data' || !fs.statSync(directory).isDirectory()) {
    throw new Error('SMOKE_DATA_DIRECTORY_MUST_BE_TEMPORARY');
  }
  return directory;
}

function backendCommand({packaged, resourcesPath, root, python, platform = process.platform}) {
  if (packaged) {
    return {file: path.join(resourcesPath, 'backend',
      platform === 'win32' ? 'moyu-service.exe' : 'moyu-service'), args: []};
  }
  if (!python) throw new Error('DEVELOPMENT_PYTHON_REQUIRED');
  return {file: python, args: [path.join(root, 'desktop', 'service_entry.py')]};
}

function readyMessage(line, expectedPid) {
  let value;
  try {value = JSON.parse(line);} catch {return null;}
  if (value?.type !== 'moyu-ready' || value.pid !== expectedPid ||
      !Number.isInteger(value.port) || value.port < 1 || value.port > 65535) return null;
  return value;
}

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(candidate, current) {
  const left = parseSemver(candidate);
  const right = parseSemver(current);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }
  return 0;
}

function isTrustedReleaseURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'github.com' &&
      !url.username && !url.password && !url.port &&
      (url.pathname === '/' + GITHUB_REPO + '/releases' ||
        url.pathname.startsWith('/' + GITHUB_REPO + '/releases/'));
  } catch {
    return false;
  }
}

function isTrustedAssetURL(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' ||
        url.username || url.password || url.port) return false;
    const prefix = '/' + GITHUB_REPO + '/releases/download/';
    if (!url.pathname.startsWith(prefix)) return false;
    const tail = url.pathname.slice(prefix.length);
    if (!tail || tail.includes('..') || tail.includes('\\')) return false;
    return tail.split('/').filter(Boolean).length >= 2;
  } catch {
    return false;
  }
}

function isTrustedDownloadRedirectURL(value) {
  if (isTrustedAssetURL(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      TRUSTED_DOWNLOAD_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function parseSha256Sums(text) {
  const map = new Map();
  if (typeof text !== 'string') return map;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    const filename = path.basename(match[2].trim());
    if (filename && !filename.includes('..')) map.set(filename, digest);
  }
  return map;
}

function extractAssetSha256Digest(asset) {
  const raw = typeof asset?.digest === 'string' ? asset.digest.trim() : '';
  const match = raw.match(/^sha256:([a-fA-F0-9]{64})$/i);
  return match ? match[1].toLowerCase() : null;
}

function selectReleaseAssets(releasePayload, {platform = process.platform, arch = process.arch} = {}) {
  const tag = typeof releasePayload?.tag_name === 'string' ? releasePayload.tag_name.trim() : '';
  const parsed = parseSemver(tag);
  if (!parsed) return null;
  const version = parsed.join('.');
  const assets = Array.isArray(releasePayload?.assets) ? releasePayload.assets : [];
  const byName = new Map();
  for (const item of assets) {
    if (!item || typeof item.name !== 'string') continue;
    const url = typeof item.browser_download_url === 'string' ? item.browser_download_url.trim() : '';
    if (!isTrustedAssetURL(url)) continue;
    byName.set(item.name.trim(), {
      name: item.name.trim(),
      url,
      size: Number.isFinite(Number(item.size)) ? Number(item.size) : 0,
      apiDigest: extractAssetSha256Digest(item),
    });
  }
  let primaryName = null, fallbackName = null, checksumName = null;
  let primaryMode = 'manual', fallbackMode = 'manual';
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    primaryName = `Moyu-${version}-mac-${arch}.zip`;
    fallbackName = `Moyu-${version}-mac-${arch}.dmg`;
    checksumName = `SHA256SUMS-macos-${arch}.txt`;
    primaryMode = 'mac-zip';
    fallbackMode = 'mac-dmg';
  } else if (platform === 'win32' && arch === 'x64') {
    primaryName = `Moyu-${version}-win-x64.exe`;
    fallbackName = `Moyu-${version}-win-x64.zip`;
    checksumName = 'SHA256SUMS-windows-x64.txt';
    primaryMode = 'win-exe';
    fallbackMode = 'win-zip';
  }
  const primary = primaryName ? byName.get(primaryName) || null : null;
  const fallback = fallbackName ? byName.get(fallbackName) || null : null;
  const checksumAsset = checksumName ? byName.get(checksumName) || null : null;
  const asset = primary || fallback;
  const installMode = primary ? primaryMode : (fallback ? fallbackMode : 'manual');
  return {version, tag, asset, fallbackAsset: fallback, checksumAsset, installMode};
}

function resolveMacAppBundle(execPath) {
  if (typeof execPath !== 'string' || !execPath.trim()) return null;
  const raw = execPath.trim();
  if (!raw.startsWith('/')) return null;
  const normalized = path.posix.resolve(raw);
  const marker = '/Contents/MacOS/';
  const idx = normalized.indexOf(marker);
  if (idx <= 0) return null;
  const bundlePath = normalized.slice(0, idx);
  if (!bundlePath.endsWith('.app')) return null;
  return {
    bundlePath,
    parentDir: path.posix.dirname(bundlePath),
    appName: path.posix.basename(bundlePath),
    readOnlyVolume: bundlePath.startsWith('/Volumes/'),
  };
}

async function launchPreparedUpdate(swap, dialog, app) {
  try {
    await swap.launch();
  } catch {
    // Even if the settings volume has become unavailable, let the author reopen.
    try { await swap.rollback?.(); } catch {}
    const choice = dialog.showMessageBoxSync({
      type: 'warning', title: '更新未完成', message: '安装已取消或未能启动。',
      detail: '你可以重新打开当前版本，稍后再从设置中重试更新。',
      buttons: ['重新打开当前版本', '退出'], defaultId: 0, cancelId: 1, noLink: true,
    });
    if (choice === 0) app.relaunch();
  }
}

// A successful signal request does not prove exit. Only a normal, observed
// stop may hand the library to an installer. No backend text reaches the log.
function stopLocalService(child, {graceMs=3500, terminateMs=2000, confirmMs=1500}={}) {
  if (!child) return Promise.resolve({phase:'absent', confirmed:true, clean:true});
  if (child.exitCode != null || child.signalCode != null) {
    return Promise.resolve({phase:'already-stopped', confirmed:true,
      clean:child.exitCode===0 && !child.signalCode});
  }
  return new Promise(resolve => {
    let timer, settled=false, phase='pipe';
    const finish=(confirmed,code,signal)=>{
      if (settled) return;
      settled=true;
      clearTimeout(timer);
      child.off('exit',onExit);
      child.off('error',onError);
      resolve({phase, confirmed, clean:confirmed && phase==='pipe' && code===0 && !signal});
    };
    const onExit=(code,signal)=>finish(true,code,signal);
    // A failed spawn has no PID. For a live child a failed signal does not
    // settle shutdown, since it may still exit on its own.
    const onError=()=>{if(!child.pid)finish(false);};
    const advance=()=>{
      if (settled) return;
      if (child.exitCode != null || child.signalCode != null) {
        finish(true,child.exitCode,child.signalCode);
        return;
      }
      if (phase==='kill') {finish(false);return;}
      phase=phase==='pipe'?'terminate':'kill';
      timer=setTimeout(advance,phase==='terminate'?terminateMs:confirmMs);
      try {child.kill(phase==='terminate'?'SIGTERM':'SIGKILL');} catch {}
    };
    child.once('exit',onExit);
    child.on('error',onError);
    timer=setTimeout(advance,graceMs);
    // stdin can close first if the service exited during application startup.
    child.stdin?.once('error',onError);
    try {child.stdin?.end();} catch {}
  });
}

function constrainWindowOptions(options, workArea, platform = process.platform) {
  const ok = (v) => Number.isFinite(v) && v > 0;
  if (platform !== 'win32' || !workArea || !ok(workArea.width) || !ok(workArea.height)) return options;
  const w = Math.floor(workArea.width), h = Math.floor(workArea.height);
  if (w < 1 || h < 1) return options;
  const width = Math.max(1, Math.min(ok(options.width) ? Math.floor(options.width) : w, w));
  const height = Math.max(1, Math.min(ok(options.height) ? Math.floor(options.height) : h, h));
  const minWidth = Math.max(1, Math.min(ok(options.minWidth) ? Math.floor(options.minWidth) : width, width));
  const minHeight = Math.max(1, Math.min(ok(options.minHeight) ? Math.floor(options.minHeight) : height, height));
  return {...options, width, height, minWidth, minHeight};
}

module.exports = {stopLocalService, launchPreparedUpdate, APP_ORIGIN, CSP, GITHUB_REPO, RELEASES_PAGE_URL, LATEST_RELEASE_API,
  isAppURL, isDownloadURL, proxyURL, proxyHeaders, backendEnvironment,
  smokeDataDirectory, backendCommand, readyMessage, newToken,
  parseSemver, compareVersions, isTrustedReleaseURL, isTrustedAssetURL,
  isTrustedDownloadRedirectURL, parseSha256Sums, extractAssetSha256Digest,
  selectReleaseAssets, resolveMacAppBundle, constrainWindowOptions};
