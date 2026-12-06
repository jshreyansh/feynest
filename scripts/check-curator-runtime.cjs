/** v1 excludes llama.cpp. Experimental local packages retain the pinned-runtime check. */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const memoryEngine = require('./check-memory-engine.cjs');
module.exports = async function beforePack(context) {
  await memoryEngine(context);
  if (context.electronPlatformName !== 'darwin') return;
  // A later experimental package may explicitly opt in; v1 has no local runtime.
  if (process.env.FEYNEST_EXPERIMENTAL_LOCAL_CURATOR !== '1') {
    const fs = require('node:fs');
    const config = fs.readFileSync(path.join(context.packager.projectDir, 'electron-builder.yml'), 'utf8');
    if (/from:\s*resources\/curator-runtime/.test(config)) throw new Error('agent-only v1 must not bundle the curator runtime');
    console.log('curator v1: agent-only; no llama.cpp runtime required');
    return;
  }
  const arch = context.arch === 3 ? 'arm64' : context.arch === 1 ? 'x64' : null;
  if (!arch) throw new Error('curator runtime: unsupported Mac architecture');
  execFileSync(process.execPath, [path.join(context.packager.projectDir, 'scripts/build-curator-runtime.mjs'), '--check', '--arch', arch], { stdio: 'inherit' });
};
