import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../ios');
const temp = mkdtempSync(path.join(tmpdir(), 'feynest-glasses-check-'));
function run(args) {
  const result = spawnSync('xcrun', args, { encoding: 'utf8' });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) throw new Error(`xcrun failed (${result.status}): ${args.join(' ')}`);
}
try {
  for (const [sdk, target] of [['iphoneos', 'arm64-apple-ios17.2'], ['iphonesimulator', 'arm64-apple-ios17.2-simulator']]) {
    const sdkPath = spawnSync('xcrun', ['--sdk', sdk, '--show-sdk-path'], { encoding: 'utf8' });
    if (sdkPath.status !== 0) throw new Error(sdkPath.stderr);
    for (const enabled of [1, 0]) {
      const slice = sdk === 'iphoneos' ? 'ios-arm64' : 'ios-arm64_x86_64-simulator';
      run(['--sdk', sdk, 'clang', '-c', '-fobjc-arc', '-fmodules', '-target', target, '-isysroot', sdkPath.stdout.trim(), '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter', `-DFEYNEST_META_DAT_ENABLED=${enabled}`, ...['MWDATCore', 'MWDATCamera'].flatMap(f => ['-F', path.join(root, 'Frameworks', `${f}.xcframework`, slice)]), path.join(root, 'FeynestGlassesBridge.m'), '-o', path.join(temp, `${sdk}-${enabled}.o`)]);
      console.log(`PASS Objective-C ${sdk} arm64 DAT=${enabled} (-Werror)`);
    }
  }
  run(['swiftc', '-parse', ...['FeynestGlassesModule.swift', 'FeynestGlassesAppDelegate.swift'].map(f => path.join(root, f))]);
  console.log('PASS Swift parse (both Expo files)');
  const probe = path.join(temp, 'ImportProbe.swift');
  writeFileSync(probe, `import Foundation
func verify(_ completion: @escaping FeynestGlassesCompletion) {
 let bridge = FeynestGlassesBridge.shared
 bridge.configureIfNeeded()
 let _: [String: Any] = bridge.getState()
 bridge.onState = { value in let _: [String: Any] = value }
 bridge.registerGlasses(completion)
 bridge.unregisterGlasses(completion)
 bridge.checkCameraPermission(completion)
 bridge.requestCameraPermission(completion)
 bridge.startLiveVision(withBackgroundCodec: true, completion: completion)
 bridge.capturePhoto(withMaxWidth: 1280, quality: 0.8, completion: completion)
 bridge.stopLiveVision(completion)
 _ = bridge.handleIncomingURL(URL(string: "feynest://route")!)
}
`);
  const sdkPath = spawnSync('xcrun', ['--sdk', 'iphoneos', '--show-sdk-path'], { encoding: 'utf8' }).stdout.trim();
  run(['--sdk', 'iphoneos', 'swiftc', '-typecheck', '-target', 'arm64-apple-ios17.2', '-sdk', sdkPath, '-module-cache-path', path.join(temp, 'swift-cache'), '-import-objc-header', path.join(root, 'FeynestGlassesBridge.h'), probe]);
  console.log('PASS Foundation-only Swift importer selectors/types; DAT never imported into Swift');
} finally { rmSync(temp, { recursive: true, force: true }); }
