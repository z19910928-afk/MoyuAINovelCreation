'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

let phase = 'invalid';
let stage = 'args';

class FixedError extends Error {
  constructor(code) {
    super('fixed');
    this.code = code;
  }
}

function writeAllSync(fd, s) {
  const buf = Buffer.from(s, 'utf8');
  let off = 0;
  while (off < buf.length) {
    let n;
    try {
      n = fs.writeSync(fd, buf, off, buf.length - off);
    } catch {
      throw new FixedError(20);
    }
    if (!Number.isInteger(n) || n <= 0) throw new FixedError(20);
    off += n;
  }
}

function logG(ev, code) {
  writeAllSync(1, `G_${ev} phase=${phase} stage=${stage} t=${Date.now()} code=${code}\n`);
}

function fail(code) {
  try {
    logG('FAIL', code);
  } catch {}
  process.exit(1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function getMatchingPages(browser) {
  const pages = [];
  let contexts;
  try {
    contexts = browser.contexts();
  } catch {
    throw new FixedError(7);
  }
  for (const context of contexts) {
    let list;
    try {
      list = context.pages();
    } catch {
      throw new FixedError(7);
    }
    for (const page of list) {
      let closed;
      try {
        closed = page.isClosed();
      } catch {
        throw new FixedError(7);
      }
      if (closed) continue;
      let url;
      try {
        url = page.url();
      } catch {
        throw new FixedError(7);
      }
      if (url.startsWith('moyu://app/')) pages.push(page);
    }
  }
  return pages;
}

function ensureUniquePage(browser, expected) {
  const pages = getMatchingPages(browser);
  if (pages.length !== 1) throw new FixedError(7);
  if (pages[0] !== expected) throw new FixedError(7);
  let closed;
  try {
    closed = expected.isClosed();
  } catch {
    throw new FixedError(7);
  }
  if (closed) throw new FixedError(7);
}

async function connect(port) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
        timeout: 5000,
        noDefaults: true,
      });
    } catch {
      await sleep(500);
    }
  }
  throw new FixedError(8);
}

async function findUniquePage(browser) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const pages = getMatchingPages(browser);
    if (pages.length > 1) throw new FixedError(7);
    if (pages.length === 1) return pages[0];
    await sleep(200);
  }
  throw new FixedError(7);
}

async function waitLoadedVisible(browser, page) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    ensureUniquePage(browser, page);
    let info;
    try {
      info = await page.evaluate(() => ({
        ready: document.readyState,
        vis: document.visibilityState,
      }));
    } catch {
      let closed;
      try {
        closed = page.isClosed();
      } catch {
        throw new FixedError(7);
      }
      if (closed) throw new FixedError(7);
      await sleep(200);
      continue;
    }
    if (info && info.ready === 'complete' && info.vis === 'visible') {
      ensureUniquePage(browser, page);
      let closed;
      try {
        closed = page.isClosed();
      } catch {
        throw new FixedError(7);
      }
      if (closed) throw new FixedError(7);
      return;
    }
    await sleep(200);
  }
  throw new FixedError(9);
}

async function waitStartup(browser, page) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    ensureUniquePage(browser, page);
    let ok = false;
    let timedOut = false;
    let timer;
    try {
      const remaining = end - Date.now();
      if (remaining <= 0) throw new FixedError(9);
      ok = await Promise.race([
        page.evaluate(async () => {
          if (typeof workspaceStartup === 'undefined' || typeof backendOnline === 'undefined') return false;
          const ws = workspaceStartup;
          if (!ws || backendOnline !== true) return false;
          const ready = await Promise.race([
            Promise.resolve(ws.ready).then((value) => value === true),
            new Promise((resolve) => setTimeout(() => resolve(false), 250)),
          ]);
          return ready === true && backendOnline === true;
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new FixedError(9));
          }, remaining);
        }),
      ]);
      if (Date.now() >= end) throw new FixedError(9);
    } catch {
      if (timedOut || Date.now() >= end) throw new FixedError(9);
      let closed;
      try {
        closed = page.isClosed();
      } catch {
        throw new FixedError(7);
      }
      if (closed) throw new FixedError(7);
      ok = false;
    } finally {
      clearTimeout(timer);
    }
    if (ok === true) {
      ensureUniquePage(browser, page);
      return;
    }
    await sleep(250);
  }
  throw new FixedError(9);
}

async function ensureStillVisible(browser, page) {
  ensureUniquePage(browser, page);
  let info;
  try {
    info = await page.evaluate(() => ({
      ready: document.readyState,
      vis: document.visibilityState,
    }));
  } catch {
    throw new FixedError(7);
  }
  if (!info || info.ready !== 'complete' || info.vis !== 'visible') throw new FixedError(7);
  let closed;
  try {
    closed = page.isClosed();
  } catch {
    throw new FixedError(7);
  }
  if (closed) throw new FixedError(7);
  ensureUniquePage(browser, page);
}

process.on('uncaughtException', () => {
  fail(1);
});

process.on('unhandledRejection', () => {
  fail(1);
});

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 4) throw new FixedError(2);
  const allowed = new Set(['seed', 'reopen', 'offline', 'export']);
  if (!allowed.has(args[0])) throw new FixedError(3);
  phase = args[0];

  const port = Number(args[1]);
  const mainPid = Number(args[2]);
  const hwnd = Number(args[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new FixedError(4);
  if (!Number.isSafeInteger(mainPid) || mainPid <= 0) throw new FixedError(5);
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new FixedError(6);

  stage = 'attach';
  const browser = await connect(port);
  logG('ATTACH', 0);

  stage = 'page';
  const page = await findUniquePage(browser);
  logG('PAGE', 0);

  stage = 'load';
  await waitLoadedVisible(browser, page);
  logG('LOAD', 0);

  const editor = page.locator('#chapterBody');

  if (phase === 'seed' || phase === 'reopen') {
    stage = 'startup';
    await waitStartup(browser, page);
    logG('STARTUP', 0);

    stage = 'view';
    try {
      const helper = require(path.resolve(__dirname, '../../tests/_studio_ui_helper.cjs'));
      await helper.openView(page, 'editor');
    } catch {
      throw new FixedError(10);
    }
    logG('VIEW', 0);

    stage = 'editor';
    try {
      await editor.waitFor({state: 'visible', timeout: 30000});
    } catch {
      throw new FixedError(10);
    }
    logG('EDITOR', 0);
  }

  stage = 'verify';
  await ensureStillVisible(browser, page);
  logG('VERIFY', 0);

  stage = 'call';
  let result;
  try {
    const exercise = require('./exercise.cjs');
    result = await exercise({
      phase,
      page,
      editor,
      tmp: process.cwd(),
      identity: {mainPid, hwnd},
    });
  } catch {
    throw new FixedError(11);
  }
  if (result !== true) throw new FixedError(11);
  logG('CALL', 0);

  stage = 'done';
  logG('DONE', 0);
  writeAllSync(1, `WIN_PHASE_OK=${phase}\n`);
  process.exit(0);
}

main().catch(e => {
  const code = e instanceof FixedError ? e.code : 1;
  fail(code);
});
