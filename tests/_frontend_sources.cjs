'use strict';
// 测试专用。资源文件名按网页的实际执行顺序排列，执行代码仍由浏览器逐个加载。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('frontend/index.html').replace(/<!--[\s\S]*?-->/g, '');
const tags = [...html.matchAll(/<(script|link)\b([^>]*?)>/ig)];
const files = [], scripts = [], versions = new Set();
for (const [, kind, attrs] of tags) {
  const script = kind.toLowerCase() === 'script';
  if (!script && !/\brel\s*=\s*["']stylesheet["']/i.test(attrs)) continue;
  if (script) assert.doesNotMatch(attrs, /(?:^|\s)(?:async|defer|type)\b/i, '工作台使用顺序加载的经典脚本');
  const url = attrs.match(script ? /\bsrc\s*=\s*["']([^"']+)["']/i : /\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
  const asset = url?.match(/^((?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:js|css))\?v=([a-zA-Z0-9._-]+)$/);
  assert.ok(asset, '静态文件必须带版本并使用相对路径 ' + url);
  const file = 'frontend/' + asset[1];
  assert.ok(file.endsWith(script ? '.js' : '.css'));
  files.push(file);
  versions.add(asset[2]);
  if (script) scripts.push(file);
}
const disk = fs.readdirSync(path.join(root, 'frontend'), {recursive:true})
  .filter(name => /\.(?:css|js)$/.test(name))
  .map(name => 'frontend/' + name.split(path.sep).join('/'));
assert.deepEqual([...files].sort(), disk.sort(), '静态文件缺失、重复或引用了不存在的文件');
assert.equal(versions.size, 1, '所有脚本和样式须使用同一版本');
const entry = 'frontend/author-workspace.js';
const workspaceFiles = scripts.filter(name => name === entry || name.startsWith('frontend/workspace/'));
assert.ok(workspaceFiles.length > 1 && workspaceFiles.at(-1) === entry, '工作台分组须在装配入口前加载');
const workspaceSource = () => workspaceFiles.map(read).join('\n;\n');
module.exports = {scripts, files:['frontend/index.html', ...files], workspaceFiles, workspaceSource, version:[...versions][0]};
