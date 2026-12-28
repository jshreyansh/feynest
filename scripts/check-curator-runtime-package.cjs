/** Refuse local curator payloads in v1; verify them only in explicitly experimental packages. */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const memoryEnginePackage = require('./check-memory-engine-package.cjs');
const pruneElectronLocales = require('./prune-electron-locales.cjs');
const packageSize = require('./check-package-size.cjs');
const { checkPackagedConnector, checkPackagedWorkerDaemonHelper } = require('./check-hardening-package.cjs');
module.exports = async function afterPack(context) {
  await memoryEnginePackage(context);
  await pruneElectronLocales(context);
  await packageSize(context);
  checkPackagedConnector(context);
  checkPackagedWorkerDaemonHelper(context);
  if (context.electronPlatformName !== 'darwin') return;
  const arch = context.arch === 3 ? 'arm64' : context.arch === 1 ? 'x64' : null;
  if (!arch) throw new Error('curator runtime: unsupported Mac architecture');
  const root = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'curator-runtime');
  if (process.env.FEYNEST_EXPERIMENTAL_LOCAL_CURATOR !== '1') {
    checkAgentOnlyResources(path.dirname(root));
    console.log('packaged curator v1: agent-only, no llama.cpp or GGUF');
    return;
  }
  const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  for (const rel of [`darwin-${arch}/llama-cli`, 'llama.cpp-LICENSE.txt']) {
    const expected = path.join(context.packager.projectDir, 'resources', 'curator-runtime', rel);
    if (hash(path.join(root, rel)) !== hash(expected)) throw new Error(`packaged curator runtime file differs: ${rel}`);
  }
  if (!(fs.statSync(path.join(root, `darwin-${arch}/llama-cli`)).mode & 0o111)) throw new Error('packaged llama-cli is not executable');
  const other = arch === 'arm64' ? 'x64' : 'arm64';
  if (fs.existsSync(path.join(root, `darwin-${other}`))) throw new Error('packaged the other Mac architecture curator runtime');
  for (const file of fs.readdirSync(root, { recursive: true })) if (/\.gguf$/i.test(String(file))) throw new Error('a curator model was packaged; models download on demand');
  console.log(`packaged curator runtime: ${arch} llama-cli verified, no model bundled`);
};

function checkAgentOnlyResources(resources) {
  if (fs.existsSync(path.join(resources, 'curator-runtime'))) throw new Error('agent-only v1 unexpectedly contains a curator runtime');
  for (const file of fs.readdirSync(resources, { recursive: true })) {
    if (/\.gguf$|(?:^|[\\/])llama-(?:cli|server|completion)(?:\.exe)?$|llama\.cpp-LICENSE/i.test(String(file))) throw new Error(`agent-only v1 unexpectedly bundles local curator payload: ${file}`);
  }
}
module.exports.checkAgentOnlyResources = checkAgentOnlyResources;
