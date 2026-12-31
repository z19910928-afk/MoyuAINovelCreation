'use strict';

const assert = require('node:assert/strict');
const {once} = require('node:events');
const {PassThrough} = require('node:stream');
const {captureOutput, structuredBrowserResult, fixtureSummary, nodeTestSummary} = require('../scripts/release_output.cjs');

async function replay(stdoutChunks, stderrChunks) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const output = captureOutput({stdout, stderr});
  const finished = Promise.all([once(stdout, 'end'), once(stderr, 'end')]);
  for (let i = 0; i < Math.max(stdoutChunks.length, stderrChunks.length); i++) {
    if (stdoutChunks[i]) stdout.write(stdoutChunks[i]);
    if (stderrChunks[i]) stderr.write(stderrChunks[i]);
  }
  stdout.end();
  stderr.end();
  await finished;
  return output;
}

async function main() {
  const driver = 'if __name__ == "__main__":\n    unittest.main(verbosity=2)';
  const custom = 'unittest.TextTestRunner(verbosity=2).run(suite)';
  const empty = 'Ran 0 tests in 0.000s\n\nOK\n';
  const single = 'Ran 1 test in 0.001s\n\nOK\n';
  assert.equal(fixtureSummary('assert main() is True', 'ok\n'), null);
  for (const source of [driver, custom]) {
    for (const log of ['', 'OK', empty, single + single, single.replace('OK','OK (skipped=1)'),
      single.replace('OK', 'FAILED (failures=1)'), single.replace('OK', 'OK (skipped=2)')]) {
      assert.equal(fixtureSummary(source, log).passed, false);
    }
    assert.deepEqual(fixtureSummary(source, single), {passed: true, total: 1, skipped: 0});
    const partial = '诊断\r\nRan 24 tests in 0.2s\r\n\r\nOK (skipped=1)\r\n';
    assert.deepEqual(fixtureSummary(source, partial), {passed: true, total: 24, skipped: 1});
  }

  const tap = '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  assert.equal(nodeTestSummary(tap).passed, true);
  assert.equal(nodeTestSummary(tap.replaceAll('\n', '\r\n')).passed, true);
  for (const log of ['',tap+tap,tap.replaceAll('2','0'),tap.replace('pass 2','pass 1'),
    ...['fail','cancelled','skipped','todo'].map(key=>tap.replace(key+' 0',key+' 1'))]) {
    assert.equal(nodeTestSummary(log).passed, false);
  }
  assert.equal(fixtureSummary(driver, single+'FAILED (errors=1)\n').passed, false);
  assert.equal(fixtureSummary(driver, single+'OK\n').passed, false);
  const filename = '未到响应前刷新.zip';
  const expected = {passed: true, title: '墨屿📖', request_log: [{filename}]};
  const json = JSON.stringify(expected);
  // The first byte of 未 was the last byte of a 64 KiB read.
  const prefix = 'x'.repeat(65535 - Buffer.byteLength(json.slice(0, json.indexOf(filename))) - 1) + '\n';
  const bytes = Buffer.from(prefix + json + '\n');
  const diagnostic = '诊断信息\n{"passed":false}\n';
  const noise = Buffer.from(diagnostic);
  for (const split of [65536, 65537]) {
    const output = await replay([bytes.subarray(0, split), bytes.subarray(split)],
      [noise.subarray(0, 1), noise.subarray(1)]);
    assert.equal(output.stdout, prefix + json + '\n');
    assert.equal(output.stderr, diagnostic);
    assert.deepEqual(structuredBrowserResult(output.stdout), expected);
  }
  const text = '{"state":"running"}\r\n' + JSON.stringify(expected, null, 2) + '\r\n';
  const singles = buffer => Array.from(buffer, byte => Buffer.from([byte]));
  const tiny = await replay(singles(Buffer.from(text)), singles(noise));
  assert.equal(tiny.stdout, text);
  assert.equal(tiny.stderr, diagnostic);
  assert.deepEqual(structuredBrowserResult(tiny.stdout), expected);
  assert.deepEqual(structuredBrowserResult('日志\n{"passed":false}'), {passed: false});
  assert.equal(structuredBrowserResult('{"passed":true}\n{"pa'), null);
  assert.equal(structuredBrowserResult('{"passed":"true"}'), null);
  assert.equal(structuredBrowserResult((await replay([], [noise])).stdout), null);
  console.log('Release output checks passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
