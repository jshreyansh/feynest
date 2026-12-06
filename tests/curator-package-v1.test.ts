import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const { checkAgentOnlyResources } = createRequire(import.meta.url)('../scripts/check-curator-runtime-package.cjs');
test('v1 package accepts engine payload but rejects misplaced GGUF, llama binary and runtime directory', t => {
  const cache = path.join(os.homedir(), 'Library/Caches/feynest-cm-e2e');
  fs.mkdirSync(cache, { recursive: true });
  const root = fs.mkdtempSync(path.join(cache, 'package-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'memory-engine'));
  fs.writeFileSync(path.join(root, 'memory-engine/model.onnx'), 'test');
  assert.doesNotThrow(() => checkAgentOnlyResources(root));
  for (const file of ['llama-cli', 'model.gguf', 'llama.cpp-LICENSE.txt']) {
    fs.writeFileSync(path.join(root, file), 'test');
    assert.throws(() => checkAgentOnlyResources(root), /unexpectedly bundles/);
    fs.unlinkSync(path.join(root, file));
  }
  fs.mkdirSync(path.join(root, 'curator-runtime'));
  assert.throws(() => checkAgentOnlyResources(root), /unexpectedly contains/);
});
