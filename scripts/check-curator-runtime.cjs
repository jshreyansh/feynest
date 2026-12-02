/** Packaging refuses a Mac build without its pinned llama.cpp curator runtime; never builds or downloads. */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const memoryEngine = require('./check-memory-engine.cjs');
module.exports = async function beforePack(context) {
  await memoryEngine(context);
  if (context.electronPlatformName !== 'darwin') return;
  const arch = context.arch === 3 ? 'arm64' : context.arch === 1 ? 'x64' : null;
  if (!arch) throw new Error('curator runtime: unsupported Mac architecture');
  execFileSync(process.execPath, [path.join(context.packager.projectDir, 'scripts/build-curator-runtime.mjs'), '--check', '--arch', arch], { stdio: 'inherit' });
};
