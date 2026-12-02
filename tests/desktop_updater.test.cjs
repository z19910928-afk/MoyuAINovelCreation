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
        close: () => new Promise(done => server.close(done)),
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
