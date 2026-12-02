/** Refuse a Mac package that silently omitted its native meaning runtime. */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const arch = context.arch === 3 ? 'arm64' : context.arch === 1 ? 'x64' : null;
  if (!arch) throw new Error('memory runtime: unsupported Mac architecture');
  const root = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'memory-engine');
  const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  for (const rel of [
    'model/model_quantized.onnx', 'model/tokenizer.json',
    `runtime/darwin-${arch}/node_modules/onnxruntime-node/dist/index.js`,
    `runtime/darwin-${arch}/node_modules/onnxruntime-node/bin/napi-v6/darwin/${arch}/onnxruntime_binding.node`,
    `runtime/darwin-${arch}/node_modules/onnxruntime-node/bin/napi-v6/darwin/${arch}/libonnxruntime.1.22.0.dylib`,
    `runtime/darwin-${arch}/node_modules/onnxruntime-common/dist/cjs/index.js`,
  ]) {
    const expected = path.join(context.packager.projectDir, 'resources', 'memory-engine', rel);
    if (hash(path.join(root, rel)) !== hash(expected)) throw new Error(`packaged memory file differs: ${rel}`);
  }
  const other = arch === 'arm64' ? 'x64' : 'arm64';
  if (fs.existsSync(path.join(root, 'runtime', `darwin-${other}`))) throw new Error('packaged the other Mac architecture runtime');
  console.log(`packaged memory engine: ${arch} model and native runtime verified`);
};
