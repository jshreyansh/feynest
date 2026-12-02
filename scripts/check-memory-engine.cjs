/** Packaging refuses an incomplete bundled model/runtime; never downloads. */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
module.exports = async function beforePack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  execFileSync(process.execPath, [path.join(context.packager.projectDir, 'scripts/fetch-memory-engine.mjs'), '--check'], { stdio: 'inherit' });
};
