'use strict';

// 只向用例明示的临时书库建立测试分支。更改页面字段却让服务仍停在原分支，会触发错误的自动保存。
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

function seedBranch(db, project, branch) {
  assert.ok(path.isAbsolute(db) && fs.statSync(db).isFile(), '需要已初始化的测试库');
  const home = path.dirname(db);
  return execFileSync(process.env.MOYU_TEST_PYTHON || 'python3', ['-B', '-c', `
import sys
from backend import server as service
project, branch = sys.argv[1:3]
with service.connect() as db:
    actor = service.workspace.resolve_scope(db, project)[2]
    db.execute("INSERT INTO branch VALUES(?,?,?,?,?,?,?)", (branch, project, None, None, None, "active", "{}"))
    with service.workspace.use_scope(project, branch, actor):
        print(service.create_chapter(db, {"title": "分支作品首章", "body": "分支的初稿"}))
`, project, branch], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: {PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LANG: 'en_US.UTF-8',
      HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home, PYTHONUTF8: '1',
      MOYU_DB: db, MOYU_CREDENTIALS_DIR: path.join(home, 'credentials'), MOYU_BACKUP_DIR: path.join(home, 'backups')},
  }).trim();
}

async function openBranch(page, id, branch) {
  await page.waitForFunction(() => !syncInFlight && !independentWrite && !mergePending && !isDirty());
  const loaded = await page.evaluate(({id, branch}) => {
    authorActivateProjectScope(id, branch);
    render();
    return hydrate();
  }, {id, branch});
  assert.equal(loaded, true);
  await page.waitForFunction(({id, branch}) => backendOnline && requestedProject === id &&
    state.project.id === id && state.branch_id === branch && !isDirty(), {id, branch});
}

module.exports = {seedBranch, openBranch};
