/** Refuse a Mac package whose curator runtime is missing, differs, or carries the other architecture. */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const memoryEnginePackage = require('./check-memory-engine-package.cjs');
module.exports = async function afterPack(context) {
  await memoryEnginePackage(context);
  if (context.electronPlatformName !== 'darwin') return;
  const arch = context.arch === 3 ? 'arm64' : context.arch === 1 ? 'x64' : null;
  if (!arch) throw new Error('curator runtime: unsupported Mac architecture');
  const root = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'curator-runtime');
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
