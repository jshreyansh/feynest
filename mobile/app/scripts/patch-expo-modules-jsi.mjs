import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(
  root,
  'node_modules',
  'expo-modules-jsi',
  'apple',
  'Sources',
  'ExpoModulesJSI',
  'Runtime',
  'Values',
  'JavaScriptObject.swift',
);

if (!fs.existsSync(target)) {
  process.exit(0);
}

const source = fs.readFileSync(target, 'utf8');
const alreadyPatched = 'let slotAddress = UInt(bitPattern: slot)';
if (source.includes(alreadyPatched)) {
  process.exit(0);
}

const original = `    try runtime._withUnsafeGuaranteedRef { runtime in
      try JavaScriptActor.assumeIsolated {
        try encode(JavaScriptValue.Slot(slot), runtime)
      }
    }`;

const replacement = `    let slotAddress = UInt(bitPattern: slot)
    try runtime._withUnsafeGuaranteedRef { runtime in
      try JavaScriptActor.assumeIsolated {
        let isolatedSlot = UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: slotAddress)!
        try encode(JavaScriptValue.Slot(isolatedSlot), runtime)
      }
    }`;

if (!source.includes(original)) {
  console.warn('[patch-expo-modules-jsi] Expected snippet not found; skipping.');
  process.exit(0);
}

fs.writeFileSync(target, source.replace(original, replacement), 'utf8');
console.log('[patch-expo-modules-jsi] Patched JavaScriptObject.swift for Xcode 26.2 Swift 6 concurrency.');
