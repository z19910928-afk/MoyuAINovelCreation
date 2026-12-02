'use strict';

const { execFileSync } = require('node:child_process');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'darwin' && context.appOutDir) {
    try {
      execFileSync('xattr', ['-cr', context.appOutDir], { stdio: 'ignore' });
    } catch {
      // Best-effort cleanup of Finder/iCloud extended attributes before codesign.
    }
  }
};
