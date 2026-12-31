'use strict';

// A pipe can split a Unicode character across arbitrary reads. Each stream
// needs its own decoder, and diagnostics must never enter the JSON stream.
function captureOutput(child) {
  const output = {stdout: '', stderr: ''};
  for (const channel of ['stdout', 'stderr']) {
    child[channel].setEncoding('utf8');
    child[channel].on('data', text => {output[channel] += text;});
  }
  return output;
}

function structuredBrowserResult(text) {
  const starts = [...text.matchAll(/(?:^|\n)(?=\{)/g)].map(match =>
    match.index + (match[0] === '\n' ? 1 : 0));
  for (const start of starts.reverse()) {
    try {
      const value = JSON.parse(text.slice(start));
      if (value && typeof value.passed === 'boolean') return value;
    } catch {}
  }
  return null;
}

// Python 3.11 的标准测试工具在空套件和全部跳过时也可能返回 0。
// 直接执行顶层断言的脚本没有这份摘要，继续由退出码和已有的证据检查判定。
function fixtureSummary(source, text) {
  if (!/\bunittest\s*\.\s*(?:main|TextTestRunner)\s*\(/.test(source)) return null;
  const lines = text.replaceAll('\r\n', '\n');
  const counts = [...lines.matchAll(/^Ran (\d+) tests? in [0-9]+(?:\.[0-9]+)?s[ \t]*$/gm)];
  if (counts.length !== 1) return {passed: false, reason: '没有唯一的测试数量摘要'};
  const found = counts[0];
  const tail = lines.slice(found.index + found[0].length);
  const status = tail.match(/^\s*OK(?: \(skipped=(\d+)\))?[ \t]*(?:\n|$)/);
  if (status && /^(?:OK|FAILED|ERROR)(?:$| \()/m.test(tail.slice(status[0].length))) {
    return {passed: false, reason: '测试状态不唯一'};
  }
  if (!status) return {passed: false, reason: '缺少成功状态'};
  const total = Number(found[1]);
  const skipped = Number(status[1] || 0);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(skipped) || total <= skipped) {
    return {passed: false, reason: '没有实际通过的测试', total, skipped};
  }
  return {passed: true, total, skipped};
}

function nodeTestSummary(text) {
  const values = {};
  const keys = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
  for (const key of keys) {
    const matches = [...text.matchAll(new RegExp('^# ' + key + ' (\\d+)\\r?$', 'gm'))];
    if (matches.length !== 1 || !Number.isSafeInteger(Number(matches[0][1]))) {
      return {passed: false, reason: '测试数量不完整或重复'};
    }
    values[key] = Number(matches[0][1]);
  }
  const passed = values.tests > 0 && values.tests === values.pass &&
    !values.fail && !values.cancelled && !values.skipped && !values.todo;
  return {passed, ...values};
}

if (require.main === module) {
  const fs = require('node:fs');
  const source = fs.readFileSync(process.argv[2], 'utf8');
  const log = fs.readFileSync(0, 'utf8');
  process.stdout.write(log);
  const summary = fixtureSummary(source, log);
  if (summary && !summary.passed) {
    console.error(summary.reason);
    process.exitCode = 1;
  }
}

module.exports = {captureOutput, structuredBrowserResult, fixtureSummary, nodeTestSummary};
