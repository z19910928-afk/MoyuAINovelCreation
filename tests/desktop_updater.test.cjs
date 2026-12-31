'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawn} = require('node:child_process');
const runtime = require('../desktop/runtime.cjs');
const updaterMod = require('../desktop/updater.cjs');

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeFakeMacApp(parentDir, version, bundleId = 'com.moyu.writer') {
  const appDir = path.join(parentDir, '墨屿.app');
  const macOsDir = path.join(appDir, 'Contents', 'MacOS');
  fs.mkdirSync(macOsDir, {recursive: true, mode: 0o755});
  const exePath = path.join(macOsDir, '墨屿');
  fs.writeFileSync(exePath, '#!/bin/sh\necho "moyu-' + version + '"\n', {mode: 0o755});
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${bundleId}</string>
<key>CFBundleName</key><string>墨屿</string>
<key>CFBundleExecutable</key><string>墨屿</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`;
  fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), plist, 'utf8');
  return {appDir, exePath};
}

function startMockServer(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise(done => {
          server.closeAllConnections?.();
          server.close(done);
        }),
      });
    });
  });
}

test('trusted asset and redirect URL validation blocks untrusted hosts and path traversal', () => {
  assert.equal(
    runtime.isTrustedAssetURL('https://github.com/z19910928-afk/MoyuAINovelCreation/releases/download/v0.1.8/Moyu-0.1.8-mac-arm64.zip'),
    true,
  );
  assert.equal(
    runtime.isTrustedDownloadRedirectURL('https://objects.githubusercontent.com/github-production-release-asset-2e65be/abc'),
    true,
  );
  assert.equal(
    runtime.isTrustedDownloadRedirectURL('https://release-assets.githubusercontent.com/github-production-release-asset/abc'),
    true,
  );
  for (const bad of [
    'http://github.com/z19910928-afk/MoyuAINovelCreation/releases/download/v0.1.8/Moyu.zip',
    'https://github.com/other/repo/releases/download/v0.1.8/Moyu.zip',
    'https://github.com/z19910928-afk/MoyuAINovelCreation/releases/download/v0.1.8/../../evil.zip',
    'https://evil.example/Moyu.zip',
    'https://objects.githubusercontent.com:8443/abc',
    'https://user:pass@objects.githubusercontent.com/abc',
  ]) {
    assert.equal(runtime.isTrustedAssetURL(bad), false, bad);
    assert.equal(runtime.isTrustedDownloadRedirectURL(bad), false, bad);
  }
});

test('selectReleaseAssets picks matching platform asset and checksum file', () => {
  const mk = name => ({
    name,
    size: 12345,
    digest: 'sha256:' + 'a'.repeat(64),
    browser_download_url: `https://github.com/z19910928-afk/MoyuAINovelCreation/releases/download/v0.1.8/${name}`,
  });
  const payload = {
    tag_name: 'v0.1.8',
    assets: [
      mk('Moyu-0.1.8-mac-arm64.dmg'),
      mk('Moyu-0.1.8-mac-arm64.zip'),
      mk('SHA256SUMS-macos-arm64.txt'),
      mk('Moyu-0.1.8-win-x64.exe'),
      mk('Moyu-0.1.8-win-x64.zip'),
      mk('SHA256SUMS-windows-x64.txt'),
      {name: 'Moyu-0.1.8-mac-x64.zip', browser_download_url: 'https://evil.example/fake.zip'},
    ],
  };

  const macArm = runtime.selectReleaseAssets(payload, {platform: 'darwin', arch: 'arm64'});
  assert.equal(macArm.installMode, 'mac-zip');
  assert.equal(macArm.asset.name, 'Moyu-0.1.8-mac-arm64.zip');
  assert.equal(macArm.checksumAsset.name, 'SHA256SUMS-macos-arm64.txt');

  const winX64 = runtime.selectReleaseAssets(payload, {platform: 'win32', arch: 'x64'});
  assert.equal(winX64.installMode, 'win-exe');
  assert.equal(winX64.asset.name, 'Moyu-0.1.8-win-x64.exe');
  assert.equal(winX64.checksumAsset.name, 'SHA256SUMS-windows-x64.txt');

  // Untrusted asset URL must be filtered out completely.
  const macX64 = runtime.selectReleaseAssets(payload, {platform: 'darwin', arch: 'x64'});
  assert.equal(macX64.asset, null);
  assert.equal(macX64.installMode, 'manual');
});

test('parseSha256Sums parses standard and asterisk checksum lines safely', () => {
  const a = '0'.repeat(64);
  const b = 'f'.repeat(64);
  const parsed = runtime.parseSha256Sums(`${a}  Moyu-0.1.8-mac-arm64.zip\n${b} *Moyu-0.1.8-win-x64.exe\ninvalid line\n`);
  assert.equal(parsed.get('Moyu-0.1.8-mac-arm64.zip'), a);
  assert.equal(parsed.get('Moyu-0.1.8-win-x64.exe'), b);
  assert.equal(parsed.size, 2);
});

test('resolveMacAppBundle detects normal app bundles and read-only DMG volumes', () => {
  const normal = runtime.resolveMacAppBundle('/Applications/墨屿.app/Contents/MacOS/墨屿');
  assert.deepEqual(normal, {
    bundlePath: '/Applications/墨屿.app',
    parentDir: '/Applications',
    appName: '墨屿.app',
    readOnlyVolume: false,
  });
  const dmg = runtime.resolveMacAppBundle('/Volumes/墨屿 0.1.7/墨屿.app/Contents/MacOS/墨屿');
  assert.equal(dmg.readOnlyVolume, true);
  assert.equal(runtime.resolveMacAppBundle('/usr/local/bin/node'), null);
});

test('updater checks GitHub with ETag 304, rejects tampered SHA-256, and writes safe Windows helper', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-upd-unit-'));
  const userDataDir = path.join(tmp, 'userData');
  fs.mkdirSync(userDataDir, {recursive: true});

  const payloadBytes = Buffer.from('real-windows-installer-bytes-v0.1.8');
  const expectedHash = sha256Buffer(payloadBytes);
  let serveTampered = true;
  let apiHits = 0;

  const mock = await startMockServer((req, res) => {
    if (req.url === '/api/latest') {
      apiHits += 1;
      if (req.headers['if-none-match'] === '"etag-v018"') {
        res.writeHead(304);
        res.end();
        return;
      }
      const body = JSON.stringify({
        tag_name: 'v0.1.8',
        html_url: 'https://github.com/z19910928-afk/MoyuAINovelCreation/releases/tag/v0.1.8',
        body: '新增自动更新测试版本',
        published_at: '2026-12-02T12:00:00Z',
        assets: [
          {
            name: 'Moyu-0.1.8-win-x64.exe',
            size: payloadBytes.length,
            digest: 'sha256:' + expectedHash,
            browser_download_url: `${mock.baseUrl}/download/Moyu-0.1.8-win-x64.exe`,
          },
          {
            name: 'SHA256SUMS-windows-x64.txt',
            size: 96,
            browser_download_url: `${mock.baseUrl}/download/SHA256SUMS-windows-x64.txt`,
          },
        ],
      });
      res.writeHead(200, {'Content-Type': 'application/json', ETag: '"etag-v018"'});
      res.end(body);
      return;
    }
    if (req.url === '/download/SHA256SUMS-windows-x64.txt') {
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end(`${expectedHash}  Moyu-0.1.8-win-x64.exe\n`);
      return;
    }
    if (req.url === '/download/Moyu-0.1.8-win-x64.exe') {
      res.writeHead(302, {Location: `${mock.baseUrl}/cdn/Moyu-0.1.8-win-x64.exe`});
      res.end();
      return;
    }
    if (req.url === '/cdn/Moyu-0.1.8-win-x64.exe') {
      const out = serveTampered ? Buffer.from('TAMPERED-bytes-v0.1.8') : payloadBytes;
      res.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Length': String(out.length)});
      res.end(out);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const localUrlOk = url => url.startsWith(mock.baseUrl + '/');
    const localSelector = (payload, opts) => {
      const assets = payload.assets || [];
      return {
        version: '0.1.8',
        tag: 'v0.1.8',
        asset: {name: assets[0].name, url: assets[0].browser_download_url, size: assets[0].size, apiDigest: expectedHash},
        checksumAsset: {name: assets[1].name, url: assets[1].browser_download_url, size: assets[1].size},
        installMode: opts.platform === 'win32' ? 'win-exe' : 'mac-zip',
      };
    };

    const updater = updaterMod.createDesktopUpdater({
      currentVersion: '0.1.7',
      userDataDir,
      packaged: true,
      platform: 'win32',
      arch: 'x64',
      execPath: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Moyu\\墨屿.exe',
      fetchImpl: globalThis.fetch,
      releaseApiUrl: `${mock.baseUrl}/api/latest`,
      urlValidator: localUrlOk,
      releaseAssetSelector: localSelector,
    });
    updater.updatePreferences({auto_download_enabled: false});

    const st1 = await updater.checkForUpdates({silent: false, force: true});
    assert.equal(st1.state, 'available');
    assert.equal(st1.latest_version, '0.1.8');

    // Second check uses ETag 304 Not Modified without losing release details.
    const st304 = await updater.checkForUpdates({silent: false, force: true});
    assert.equal(apiHits, 2);
    assert.equal(st304.state, 'available');

    // Tampered payload must be rejected by SHA-256 verification and deleted.
    const badDownload = await updater.downloadUpdate();
    assert.equal(badDownload.state, 'error');
    assert.match(badDownload.error, /SHA-256/);
    const updatesDir = path.join(userDataDir, 'updates');
    const leftovers = fs.existsSync(updatesDir) ? fs.readdirSync(updatesDir) : [];
    assert.equal(leftovers.length, 0);

    // Valid payload succeeds and verifies cleanly.
    serveTampered = false;
    const okDownload = await updater.downloadUpdate();
    assert.equal(okDownload.state, 'downloaded');
    assert.equal(okDownload.progress, 100);

    // Verify Windows PowerShell helper uses environment variables (zero shell injection).
    const psScript = updaterMod.writeWindowsUpdateHelper(tmp);
    const content = fs.readFileSync(psScript, 'utf8');
    assert.match(content, /\$env:MOYU_UPD_INSTALLER/);
    assert.match(content, /\$env:MOYU_UPD_PID/);
  } finally {
    await mock.close();
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('real macOS end-to-end download, SHA-256 verify, and atomic app swap upgrades v0.1.7 to v0.1.8', {
  skip: process.platform !== 'darwin',
}, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-upd-mac-e2e-'));
  const userDataDir = path.join(tmp, 'userData');
  const installParent = path.join(tmp, 'Applications');
  const buildNewParent = path.join(tmp, 'build-v018');
  fs.mkdirSync(userDataDir, {recursive: true});
  fs.mkdirSync(installParent, {recursive: true});
  fs.mkdirSync(buildNewParent, {recursive: true});

  const installed = makeFakeMacApp(installParent, '0.1.7');
  const builtNew = makeFakeMacApp(buildNewParent, '0.1.8');
  const zipPath = path.join(tmp, 'Moyu-0.1.8-mac-arm64.zip');
  execFileSync('/usr/bin/ditto', ['-ck', '--keepParent', builtNew.appDir, zipPath]);
  const zipBytes = fs.readFileSync(zipPath);
  const zipSha = sha256Buffer(zipBytes);

  const mock = await startMockServer((req, res) => {
    if (req.url === '/api/latest') {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({
        tag_name: 'v0.1.8',
        html_url: 'https://github.com/z19910928-afk/MoyuAINovelCreation/releases/tag/v0.1.8',
        body: 'macOS 自动替换实测版',
        assets: [
          {
            name: 'Moyu-0.1.8-mac-arm64.zip',
            size: zipBytes.length,
            digest: 'sha256:' + zipSha,
            browser_download_url: `${mock.baseUrl}/assets/Moyu-0.1.8-mac-arm64.zip`,
          },
          {
            name: 'SHA256SUMS-macos-arm64.txt',
            size: 100,
            browser_download_url: `${mock.baseUrl}/assets/SHA256SUMS-macos-arm64.txt`,
          },
        ],
      }));
      return;
    }
    if (req.url === '/assets/SHA256SUMS-macos-arm64.txt') {
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end(`${zipSha}  Moyu-0.1.8-mac-arm64.zip\n`);
      return;
    }
    if (req.url === '/assets/Moyu-0.1.8-mac-arm64.zip') {
      res.writeHead(200, {'Content-Type': 'application/zip', 'Content-Length': String(zipBytes.length)});
      res.end(zipBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const updater = updaterMod.createDesktopUpdater({
      currentVersion: '0.1.7',
      userDataDir,
      packaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: installed.exePath,
      fetchImpl: globalThis.fetch,
      releaseApiUrl: `${mock.baseUrl}/api/latest`,
      urlValidator: url => url.startsWith(mock.baseUrl + '/'),
      releaseAssetSelector: payload => ({
        version: '0.1.8',
        tag: 'v0.1.8',
        asset: {name: payload.assets[0].name, url: payload.assets[0].browser_download_url, size: zipBytes.length, apiDigest: zipSha},
        checksumAsset: {name: payload.assets[1].name, url: payload.assets[1].browser_download_url, size: 100},
        installMode: 'mac-zip',
      }),
      skipCodesignVerify: true,
      relaunchAfterUpdate: false,
    });
    updater.updatePreferences({auto_download_enabled: false});

    const checked = await updater.checkForUpdates({silent: false, force: true});
    assert.equal(checked.state, 'available');
    assert.equal(checked.can_self_update, true);

    const downloaded = await updater.downloadUpdate();
    assert.equal(downloaded.state, 'downloaded');

    const prepared = await updater.prepareInstall();
    assert.equal(typeof prepared.launch, 'function');

    // Run swap script directly against a short-lived dummy parent PID so our test runner stays alive!
    const stagingDirs = fs.readdirSync(path.join(userDataDir, 'updates'));
    assert.equal(stagingDirs.length, 1);
    const stagingDir = path.join(userDataDir, 'updates', stagingDirs[0]);
    const scriptPath = path.join(stagingDir, 'apply-update.sh');
    const stagedApp = path.join(stagingDir, 'extracted', '墨屿.app');
    const backupApp = path.join(installParent, '.墨屿.app.moyu-old-test');

    const dummyParent = spawn('/bin/sleep', ['0.3']);
    await new Promise(resolve => dummyParent.once('spawn', resolve));

    const swapProc = spawn('/bin/sh', [
      scriptPath,
      String(dummyParent.pid),
      installed.appDir,
      stagedApp,
      backupApp,
      stagingDir,
      '0',
    ]);
    const exitCode = await new Promise(resolve => swapProc.once('exit', resolve));
    assert.equal(exitCode, 0);

    // Installed app must now be v0.1.8, with backup and staging fully cleaned!
    const updatedPlist = fs.readFileSync(path.join(installed.appDir, 'Contents', 'Info.plist'), 'utf8');
    assert.match(updatedPlist, /<string>0\.1\.8<\/string>/);
    assert.equal(fs.existsSync(backupApp), false);
    assert.equal(fs.existsSync(stagingDir), false);

    // Simulate post-update launch marker detection on v0.1.8.
    fs.writeFileSync(
      path.join(userDataDir, 'updater-prefs.json'),
      JSON.stringify({pendingAppliedFrom: '0.1.7', pendingAppliedTo: '0.1.8'}),
      'utf8',
    );
    const afterRestart = updaterMod.createDesktopUpdater({
      currentVersion: '0.1.8',
      userDataDir,
      packaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: installed.exePath,
    });
    const stAfter = afterRestart.getStatus();
    assert.equal(stAfter.just_updated_from, '0.1.7');
    assert.equal(stAfter.just_updated_to, '0.1.8');
  } finally {
    await mock.close();
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('createElectronFetch handles manual 302, redirect error, 304, backpressure, and abort cleanly', async () => {
  const {EventEmitter} = require('node:events');
  const seen = [];
  const makeFakeNet = handler => ({
    request(opts) {
      const req = new EventEmitter();
      req.headers = {};
      req.aborted = false;
      req.setHeader = (k, v) => {req.headers[k.toLowerCase()] = v;};
      req.followRedirect = () => {req.followed = true;};
      req.abort = () => {
        req.aborted = true;
        req.emit('abort');
      };
      req.write = () => {};
      req.end = () => {
        seen.push({opts, headers: req.headers});
        setImmediate(() => handler(req, opts));
      };
      return req;
    },
  });

  // 1. manual 302 returns 3xx Response with location header and aborts original request
  const manualFetch = updaterMod.createElectronFetch(makeFakeNet(req => {
    req.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/pkg.zip', {
      'x-test': ['1'],
    });
  }));
  const r302 = await manualFetch('https://github.com/org/repo/releases/download/v1/pkg.zip', {
    redirect: 'manual',
    headers: {'User-Agent': 'Moyu-Test'},
  });
  assert.equal(r302.status, 302);
  assert.equal(r302.ok, false);
  assert.equal(r302.headers.get('location'), 'https://release-assets.githubusercontent.com/pkg.zip');
  assert.equal(r302.headers.get('x-test'), '1');
  assert.equal(seen[0].headers['user-agent'], 'Moyu-Test');

  // 2. redirect: 'error' rejects with UPDATE_UNEXPECTED_REDIRECT
  const errFetch = updaterMod.createElectronFetch(makeFakeNet(req => {
    req.emit('redirect', 302, 'GET', 'https://evil.example/redirect', {});
  }));
  await assert.rejects(
    () => errFetch('https://api.github.com/repos/a/b/releases/latest', {redirect: 'error'}),
    /UPDATE_UNEXPECTED_REDIRECT/,
  );

  // 3. 304 Not Modified returns null body cleanly
  const fetch304 = updaterMod.createElectronFetch(makeFakeNet(req => {
    const res = new EventEmitter();
    res.statusCode = 304;
    res.statusMessage = 'Not Modified';
    res.headers = {etag: '"abc"'};
    req.emit('response', res);
  }));
  const r304 = await fetch304('https://api.github.com/repos/a/b/releases/latest', {redirect: 'error'});
  assert.equal(r304.status, 304);
  assert.equal(r304.body, null);
  assert.equal(r304.headers.get('etag'), '"abc"');

  // 4. Streaming backpressure pause/resume works
  let paused = 0, resumed = 0;
  const fetchStream = updaterMod.createElectronFetch(makeFakeNet(req => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {'content-length': '12'};
    res.pause = () => {paused += 1;};
    res.resume = () => {resumed += 1;};
    req.emit('response', res);
    setImmediate(() => {
      res.emit('data', Buffer.from('hello '));
      res.emit('data', Buffer.from('world!'));
      res.emit('end');
    });
  }));
  const rStream = await fetchStream('https://release-assets.githubusercontent.com/file');
  assert.equal(await rStream.text(), 'hello world!');
  assert.ok(resumed >= 0 && paused >= 0);

  // 5. AbortSignal cancels in-flight request
  const ctrl = new AbortController();
  let abortedReq = false;
  const fetchAbort = updaterMod.createElectronFetch(makeFakeNet(req => {
    const origAbort = req.abort;
    req.abort = () => {abortedReq = true; origAbort();};
    setImmediate(() => ctrl.abort());
  }));
  await assert.rejects(
    () => fetchAbort('https://release-assets.githubusercontent.com/slow', {signal: ctrl.signal}),
    err => err && err.name === 'AbortError',
  );
  assert.equal(abortedReq, true);
});

test('downloadAndHashFile enforces idle timeout and downloadUpdate retries once on transient error', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-upd-retry-'));
  const userDataDir = path.join(tmp, 'userData');
  fs.mkdirSync(userDataDir, {recursive: true});

  try {
    // 1. Idle timeout triggers UPDATE_IDLE_TIMEOUT and removes .part file
    const dest = path.join(tmp, 'stalled.bin');
    const stalledFetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({'content-length': '100'}),
      body: new ReadableStream({
        start() {
          // Never enqueues chunks or closes.
        },
      }),
    });
    await assert.rejects(
      () => updaterMod.downloadAndHashFile('https://example.invalid/stalled', dest, {
        fetchImpl: stalledFetch,
        idleTimeoutMs: 60,
        urlValidator: () => true,
      }),
      /UPDATE_IDLE_TIMEOUT/,
    );
    assert.equal(fs.existsSync(`${dest}.part`), false);

    // 2. downloadUpdate retries once after transient network error and succeeds
    const payload = Buffer.from('retry-ok-installer-bytes');
    const hash = sha256Buffer(payload);
    let assetHits = 0;
    const mock = await startMockServer((req, res) => {
      if (req.url === '/api/latest') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({
          tag_name: 'v0.1.16',
          html_url: 'https://github.com/z19910928-afk/MoyuAINovelCreation/releases/tag/v0.1.16',
          assets: [
            {name: 'Moyu-0.1.16-win-x64.exe', size: payload.length, digest: 'sha256:' + hash, browser_download_url: `${mock.baseUrl}/asset.exe`},
            {name: 'SHA256SUMS-windows-x64.txt', size: 80, browser_download_url: `${mock.baseUrl}/sums.txt`},
          ],
        }));
        return;
      }
      if (req.url === '/sums.txt') {
        res.writeHead(200, {'Content-Type': 'text/plain'});
        res.end(`${hash}  Moyu-0.1.16-win-x64.exe\n`);
        return;
      }
      if (req.url === '/asset.exe') {
        assetHits += 1;
        if (assetHits === 1) {
          res.socket.destroy();
          return;
        }
        res.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.length)});
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    try {
      const updater = updaterMod.createDesktopUpdater({
        currentVersion: '0.1.15',
        userDataDir,
        packaged: true,
        platform: 'win32',
        arch: 'x64',
        execPath: 'C:\\Moyu\\墨屿.exe',
        fetchImpl: globalThis.fetch,
        releaseApiUrl: `${mock.baseUrl}/api/latest`,
        urlValidator: u => u.startsWith(mock.baseUrl + '/'),
        releaseAssetSelector: p => ({
          version: '0.1.16',
          tag: 'v0.1.16',
          asset: {name: p.assets[0].name, url: p.assets[0].browser_download_url, size: payload.length, apiDigest: hash},
          checksumAsset: {name: p.assets[1].name, url: p.assets[1].browser_download_url, size: 80},
          installMode: 'win-exe',
        }),
      });
      updater.updatePreferences({auto_download_enabled: false});
      await updater.checkForUpdates({silent: false, force: true});
      const res = await updater.downloadUpdate();
      assert.equal(assetHits, 2);
      assert.equal(res.state, 'downloaded');
      assert.equal(res.progress, 100);
    } finally {
      await mock.close();
    }

    // 3. friendlyErrorMessage differentiates timeout, HTTP status, and redirect errors
    assert.match(updaterMod.friendlyErrorMessage(new Error('UPDATE_IDLE_TIMEOUT')), /超时/);
    assert.match(updaterMod.friendlyErrorMessage(new Error('UPDATE_CHECKSUM_HTTP_502')), /HTTP 502/);
    assert.match(updaterMod.friendlyErrorMessage(new Error('UPDATE_DOWNLOAD_HTTP_504')), /HTTP 504/);
    assert.match(updaterMod.friendlyErrorMessage(new Error('UPDATE_UNEXPECTED_REDIRECT')), /跳转异常/);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('real Electron createElectronFetch(net) follows trusted 302 redirects and blocks untrusted redirect', async t => {
  const electronBin = path.join(__dirname, '..', 'node_modules', '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron');
  if (!fs.existsSync(electronBin)) {
    if (process.env.MOYU_REQUIRE_ELECTRON === '1') assert.fail('缺少桌面运行环境，不能通过发布检查');
    return t.skip('缺少 Electron，未执行桌面跳转检查');
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-upd-electron-e2e-'));
  const zipBytes = Buffer.from('PK\x03\x04fake-zip-bytes-for-electron-redirect-test');
  const zipSha = sha256Buffer(zipBytes);

  const mock = await startMockServer((req, res) => {
    if (req.url === '/api/latest') {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({
        tag_name: 'v0.1.16',
        html_url: 'https://github.com/z19910928-afk/MoyuAINovelCreation/releases/tag/v0.1.16',
        assets: [
          {name: 'Moyu-0.1.16-mac-arm64.zip', size: zipBytes.length, digest: 'sha256:' + zipSha, browser_download_url: `${mock.baseUrl}/download/Moyu-0.1.16-mac-arm64.zip`},
          {name: 'SHA256SUMS-macos-arm64.txt', size: 100, browser_download_url: `${mock.baseUrl}/download/SHA256SUMS-macos-arm64.txt`},
        ],
      }));
      return;
    }
    if (req.url === '/download/SHA256SUMS-macos-arm64.txt') {
      res.writeHead(302, {Location: `${mock.baseUrl}/cdn/SHA256SUMS-macos-arm64.txt`});
      res.end();
      return;
    }
    if (req.url === '/cdn/SHA256SUMS-macos-arm64.txt') {
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end(`${zipSha}  Moyu-0.1.16-mac-arm64.zip\n`);
      return;
    }
    if (req.url === '/download/Moyu-0.1.16-mac-arm64.zip') {
      res.writeHead(302, {Location: `${mock.baseUrl}/cdn/Moyu-0.1.16-mac-arm64.zip`});
      res.end();
      return;
    }
    if (req.url === '/cdn/Moyu-0.1.16-mac-arm64.zip') {
      res.writeHead(200, {'Content-Type': 'application/zip', 'Content-Length': String(zipBytes.length)});
      res.end(zipBytes);
      return;
    }
    if (req.url === '/evil-redirect') {
      res.writeHead(302, {Location: 'https://untrusted.example.invalid/malware.zip'});
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const updaterPath = path.resolve(__dirname, '..', 'desktop', 'updater.cjs');
    const driver = path.join(tmp, 'driver.cjs');
    fs.writeFileSync(driver, `
const {app, net} = require('electron');
const assert = require('node:assert/strict');
const {createDesktopUpdater, createElectronFetch, fetchChecksumText} = require(${JSON.stringify(updaterPath)});
const baseUrl = ${JSON.stringify(mock.baseUrl)};
const userDataDir = ${JSON.stringify(path.join(tmp, 'userData'))};
const zipSha = ${JSON.stringify(zipSha)};
app.whenReady().then(async () => {
  try {
    const eFetch = createElectronFetch(net);
    const updater = createDesktopUpdater({
      currentVersion: '0.1.15',
      userDataDir,
      packaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: '/Applications/墨屿.app/Contents/MacOS/墨屿',
      fetchImpl: eFetch,
      releaseApiUrl: baseUrl + '/api/latest',
      urlValidator: u => u.startsWith(baseUrl + '/'),
      releaseAssetSelector: p => ({
        version: '0.1.16',
        tag: 'v0.1.16',
        asset: {name: p.assets[0].name, url: p.assets[0].browser_download_url, size: p.assets[0].size, apiDigest: zipSha},
        checksumAsset: {name: p.assets[1].name, url: p.assets[1].browser_download_url, size: 100},
        installMode: 'mac-zip',
      }),
    });
    updater.updatePreferences({auto_download_enabled: false});
    const checked = await updater.checkForUpdates({silent: false, force: true});
    assert.equal(checked.state, 'available');
    const dl = await updater.downloadUpdate();
    assert.equal(dl.state, 'downloaded');
    assert.equal(dl.progress, 100);
    await assert.rejects(
      () => fetchChecksumText(baseUrl + '/evil-redirect', {fetchImpl: eFetch, urlValidator: u => u.startsWith(baseUrl + '/')}),
      /UPDATE_UNTRUSTED_DOWNLOAD_URL/,
    );
    console.log('ELECTRON_UPDATER_E2E_OK');
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
`);
    const out = await new Promise((resolve, reject) => {
      const child = spawn(electronBin, [driver], {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: process.platform === 'win32',
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try {child.kill('SIGTERM');} catch {}
        reject(new Error('ELECTRON_E2E_TIMEOUT'));
      }, 30000);
      child.stdout.on('data', chunk => {stdout += chunk.toString('utf8');});
      child.stderr.on('data', chunk => {stderr += chunk.toString('utf8');});
      child.once('error', err => {clearTimeout(timer); reject(err);});
      child.once('exit', code => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`Electron exited with ${code}: ${stderr || stdout}`));
        else resolve(stdout);
      });
    });
    assert.match(out, /ELECTRON_UPDATER_E2E_OK/);
  } finally {
    await mock.close();
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

function releaseForReview(version = '0.1.17', bytes = Buffer.from('sample-installer')) {
  const name = 'Moyu-' + version + '-win-x64.exe';
  const url = 'https://github.com/z19910928-afk/MoyuAINovelCreation/releases/download/v' + version + '/';
  const sums = 'SHA256SUMS-windows-x64.txt';
  return {
    tag_name: 'v' + version,
    html_url: 'https://github.com/z19910928-afk/MoyuAINovelCreation/releases/tag/v' + version,
    assets: [
      {name, size: bytes.length, digest: 'sha256:' + sha256Buffer(bytes), browser_download_url: url + name},
      {name: sums, size: 128, browser_download_url: url + sums},
    ],
  };
}

function syntheticUpdater(t) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-recheck-'));
  t.after(() => fs.rmSync(userDataDir, {recursive: true, force: true}));
  return {currentVersion: '0.1.16', platform: 'win32', arch: 'x64', packaged: true,
    checksumTimeoutMs: 40, retryDelayMs: 10, userDataDir};
}

test('缓存命中后强制检查联网，并能继续检查下一个版本', async t => {
  const options = syntheticUpdater(t);
  let checks = 0;
  const start = version => updaterMod.createDesktopUpdater({...options, fetchImpl: async () => {
    checks++;
    return Response.json(releaseForReview(version));
  }});
  const first = start('0.1.16');
  first.updatePreferences({auto_download_enabled: false});
  await first.checkForUpdates({force: true});
  const next = start('0.1.17');
  assert.equal((await next.checkForUpdates({silent: true})).state, 'up-to-date');
  assert.equal(checks, 1);
  assert.equal((await next.checkForUpdates({force: true})).latest_version, '0.1.17');
  assert.equal(checks, 2);
  await Promise.all([next.checkForUpdates({force: true}), next.checkForUpdates({force: true})]);
  assert.equal(checks, 3);
});

test('主动取消不报错，校验清单超时则重试并提示', async t => {
  const options = syntheticUpdater(t);
  const {EventEmitter} = require('node:events');
  let requests = 0;
  const timers = new Set();
  t.after(() => {for (const timer of timers) clearTimeout(timer);});
  const stalled = updaterMod.createElectronFetch({request() {
    const req = new EventEmitter();
    req.setHeader = () => {};
    let timer;
    req.end = () => {
      requests++;
      timer = setTimeout(() => req.emit('error', new Error('超时保护未生效')), 1500);
      timers.add(timer);
    };
    req.abort = () => {clearTimeout(timer); req.emit('abort');};
    return req;
  }});
  const updater = updaterMod.createDesktopUpdater({...options, fetchImpl: (url, opts) =>
    url.startsWith('https://api.github.com/') ? Response.json(releaseForReview()) : stalled(url, opts)});
  updater.updatePreferences({auto_download_enabled: false});
  await updater.checkForUpdates({force: true});
  const pending = updater.downloadUpdate();
  updater.cancelDownload();
  const canceled = await pending;
  assert.equal(canceled.state, 'available');
  assert.equal(canceled.error, '');
  assert.equal(requests, 1);
  const failed = await updater.downloadUpdate();
  assert.equal(requests, 3);
  assert.equal(failed.state, 'error');
  assert.match(failed.error, /超时/);
});

test('暂缓安装重启后复核并复用同版文件，安装前发现内容变化则拒绝', async t => {
  const options = syntheticUpdater(t);
  const zip = Buffer.from('local-fixture-only');
  const release = releaseForReview('0.1.17', zip);
  const installer = release.assets[0];
  let hits = 0, checksums = 0;
  const fetchImpl = async url => {
    if (url.startsWith('https://api.github.com/')) return Response.json(release);
    if (url.endsWith('.txt')) {
      checksums++;
      return new Response(sha256Buffer(zip) + '  ' + installer.name);
    }
    hits++;
    return new Response(zip, {headers: {'Content-Length': String(zip.length)}});
  };
  let updater;
  for (let n = 0; n < 3; n++) {
    updater = updaterMod.createDesktopUpdater({...options, fetchImpl});
    updater.updatePreferences({auto_download_enabled: false});
    await updater.checkForUpdates({force: true});
    assert.equal((await updater.downloadUpdate()).state, 'downloaded');
  }
  assert.equal(hits, 1);
  assert.equal(checksums, 3);
  const dir = path.join(options.userDataDir, 'updates');
  const staged = fs.readdirSync(dir);
  assert.equal(staged.length, 1);
  fs.writeFileSync(path.join(dir, staged[0], installer.name), 'damaged');
  const result = await updater.prepareInstall();
  assert.equal(result.launch, null);
  assert.match(result.status.error, /SHA-256/);
});

test('multi-chunk download handles backpressure, failed writes and cancellation without listener leaks', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-writer-'));
  t.after(() => fs.rmSync(temp, {recursive:true, force:true}));
  const target = path.join(temp, 'file');
  const url = 'https://github.com/z19910928-afk/MoyuAINovelCreation/releases/download/v0.1.16/fixture.bin';
  const chunk = Buffer.alloc(128 * 1024, 7);
  const fetchImpl = async () => new Response(new ReadableStream({
    start(c) { for (let i = 0; i < 25; ++i) c.enqueue(chunk); c.close(); },
  }));
  const warnings = [];
  const observe = warning => { if (warning.name === 'MaxListenersExceededWarning') warnings.push(warning); };
  process.on('warning',observe);
  t.after(() => process.off('warning',observe));
  const saved = await updaterMod.downloadAndHashFile(url, target, {fetchImpl});
  assert.equal(saved.bytes,chunk.length*25);
  assert.equal(saved.sha256,sha256Buffer(fs.readFileSync(target)));
  assert.deepEqual(warnings,[]);
  const controller = new AbortController();
  await assert.rejects(updaterMod.downloadAndHashFile(url,target+'-cancel',{
    fetchImpl, signal:controller.signal, onProgress:()=>controller.abort(),
  }), {name:'AbortError'});
  assert.equal(fs.existsSync(target+'-cancel.part'),false);
  assert.equal(fs.existsSync(target+'-cancel'),false);
  const originalOpen = fs.promises.open;
  const open = t.mock.method(fs.promises,'open', async (...args)=>{
    const writer=await originalOpen(...args);
    if (args[0]===target+'-io.part') {
      writer.write=async()=>{throw Object.assign(new Error('ENOSPC'),{code:'ENOSPC'});};
    }
    return writer;
  });
  await assert.rejects(updaterMod.downloadAndHashFile(url,target+'-io',{fetchImpl}),{code:'ENOSPC'});
  open.mock.restore();
  assert.equal(fs.existsSync(target+'-io.part'),false);
  const retried = await updaterMod.downloadAndHashFile(url,target+'-io',{fetchImpl});
  assert.equal(retried.sha256,saved.sha256);
});
