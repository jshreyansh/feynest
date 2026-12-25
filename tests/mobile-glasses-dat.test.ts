import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as glasses from '../mobile/app/modules/feynest-glasses/index.ts';
const require = createRequire(import.meta.url);
const { glassesInfo, glassesEntitlements, deploymentTarget, synchronizeGlassesDeploymentTarget } = require('../mobile/app/plugins/withFeynestGlasses.js');

test('older binaries / Node import safely with an honest unavailable snapshot', async () => {
  assert.equal(glasses.isGlassesAvailable(), false);
  assert.deepEqual(glasses.getGlassesState(), { available: false, registrationState: 'unavailable', devices: [], activeDeviceName: null, sessionState: 'idle', streamState: 'stopped', cameraPermission: 'unknown', liveVisionActive: false });
  assert.equal(await glasses.checkGlassesCameraPermission(), 'unknown');
  await glasses.stopGlassesLiveVision();
  await glasses.setGlassesKeepWarm(90);
  await assert.rejects(glasses.setGlassesKeepWarm(NaN), /finite/);
  glasses.subscribeGlassesState(() => assert.fail('no native event'))();
  glasses.subscribeGlassesError(() => assert.fail('no native event'))();
  glasses.subscribeGlassesCaptureStage(() => assert.fail('no native event'))();
  await assert.rejects(glasses.registerGlasses(), /DAT-enabled/);
  await assert.rejects(glasses.unregisterGlasses(), /DAT-enabled/);
  await assert.rejects(glasses.requestGlassesCameraPermission(), /DAT-enabled/);
  await assert.rejects(glasses.captureGlassesPhoto(), /DAT-enabled/);
  await assert.rejects(glasses.startGlassesLiveVision(), /DAT-enabled/);
});

test('photo validation rejects nonfinite and excessive image requests before native dispatch', async () => {
  for (const options of [{ maxWidth: NaN }, { maxWidth: 10000 }, { maxWidth: -1 }, { quality: Infinity }, { quality: 0 }, { quality: 1.1 }]) {
    await assert.rejects(glasses.captureGlassesPhoto(options), /Photo width/);
  }
});

test('enabled DAT config preserves phone settings, opts out and is idempotent', () => {
  const initial = { CFBundleDisplayName: 'Feynest', UIBackgroundModes: ['audio', 'remote-notification'], LSApplicationQueriesSchemes: ['other'], NSBonjourServices: ['_custom._tcp'] };
  const before = structuredClone(initial);
  const env = { FEYNEST_META_APP_ID: '123', FEYNEST_META_CLIENT_TOKEN: 'test-token' };
  const result = glassesInfo(initial, true, env);
  assert.deepEqual(initial, before);
  assert.deepEqual(glassesInfo(result, true, env), result);
  assert.deepEqual(result.UIBackgroundModes, ['audio', 'remote-notification', 'bluetooth-central', 'bluetooth-peripheral', 'processing']);
  assert.deepEqual(result.MWDAT, { AppLinkURLScheme: 'feynest://', MetaAppID: '123', ClientToken: 'test-token', TeamID: 'D8AXZ593ZM', Analytics: { OptOut: true } });
  assert.deepEqual(result.WiFiAwareServices, { '_meta-datax._tcp': { Subscribable: {} } });
  assert.deepEqual(result.LSApplicationQueriesSchemes, ['other', 'fb-viewapp']);
  assert.deepEqual(result.NSBonjourServices, ['_custom._tcp', '_bonjour._tcp']);
  assert.deepEqual(result.BGTaskSchedulerPermittedIdentifiers, ['com.feynest.mobile.glasses.processing']);
  assert.ok(result.NSBluetoothAlwaysUsageDescription);
  assert.ok(result.NSLocalNetworkUsageDescription);
  assert.equal(result.CFBundleDisplayName, 'Feynest');
  assert.equal(glassesInfo({}, true, {}).MWDAT.MetaAppID, '0');
});

test('disabled config removes DAT metadata/capabilities but keeps unrelated app settings', () => {
  const enabled = glassesInfo({ UIBackgroundModes: ['audio', 'remote-notification'], LSApplicationQueriesSchemes: ['other'], NSBonjourServices: ['_custom._tcp'] }, true, {});
  const disabled = glassesInfo(enabled, false);
  assert.equal(disabled.MWDAT, undefined);
  assert.equal(disabled.WiFiAwareServices, undefined);
  assert.equal(disabled.BGTaskSchedulerPermittedIdentifiers, undefined);
  assert.equal(disabled.NSBluetoothAlwaysUsageDescription, undefined);
  assert.equal(disabled.NSLocalNetworkUsageDescription, undefined);
  assert.deepEqual(disabled.UIBackgroundModes, ['audio', 'remote-notification']);
  assert.deepEqual(disabled.LSApplicationQueriesSchemes, ['other']);
  assert.deepEqual(disabled.NSBonjourServices, ['_custom._tcp']);
  assert.deepEqual(glassesInfo(disabled, false), disabled);
  const entitlements = { 'com.apple.security.application-groups': ['group.com.feynest.mobile'], 'aps-environment': 'development' };
  const active = glassesEntitlements(entitlements, true);
  assert.equal(active['com.apple.developer.networking.HotspotConfiguration'], true);
  assert.equal(active['com.apple.developer.networking.wifi-info'], true);
  assert.deepEqual(active['com.apple.developer.wifi-aware'], ['Subscribe']);
  const noAwareInfo = glassesInfo({}, true, { FEYNEST_DISABLE_WIFI_AWARE: '1' });
  assert.equal(noAwareInfo.WiFiAwareServices, undefined);
  const noAwareEnt = glassesEntitlements(entitlements, true, { FEYNEST_DISABLE_WIFI_AWARE: '1' });
  assert.equal(noAwareEnt['com.apple.developer.wifi-aware'], undefined);
  assert.equal(noAwareEnt['com.apple.developer.networking.HotspotConfiguration'], true);
  assert.deepEqual(glassesEntitlements(active, false), entitlements);
});

test('DAT migration removes the legacy MFi transport without erasing unrelated protocols', () => {
  for (const enabled of [true, false]) {
    const result = glassesInfo({ UIBackgroundModes: ['audio', 'external-accessory'], UISupportedExternalAccessoryProtocols: ['com.meta.ar.wearable', 'other.protocol'] }, enabled);
    assert.ok(!result.UIBackgroundModes.includes('external-accessory'));
    assert.deepEqual(result.UISupportedExternalAccessoryProtocols, ['other.protocol']);
    assert.equal(glassesInfo({ UISupportedExternalAccessoryProtocols: ['com.meta.ar.wearable'] }, enabled).UISupportedExternalAccessoryProtocols, undefined);
  }
});

test('deployment target increases to 17.2 without lowering existing targets', () => {
  assert.equal(deploymentTarget(undefined), '17.2');
  assert.equal(deploymentTarget('16.4'), '17.2');
  assert.equal(deploymentTarget('17.1'), '17.2');
  assert.equal(deploymentTarget('17.2'), '17.2');
  assert.equal(deploymentTarget('18.0'), '18.0');
  assert.equal(deploymentTarget('26.2'), '26.2');
});

test('native registration and vendored SDK slices exist without exposing DAT through public Swift headers', () => {
  const root = 'mobile/app/modules/feynest-glasses';
  const config = JSON.parse(readFileSync(join(root, 'expo-module.config.json'), 'utf8'));
  assert.deepEqual(config.apple.modules, ['FeynestGlassesModule']);
  assert.deepEqual(config.apple.appDelegateSubscribers, ['FeynestGlassesAppDelegate']);
  // Meta's files aren't in the repository (docs/mobile-glasses-sdk.md): where they're installed, every slice must be there.
  if (existsSync(join(root, 'ios/Frameworks'))) for (const name of ['MWDATCore', 'MWDATCamera']) for (const slice of ['ios-arm64', 'ios-arm64_x86_64-simulator']) {
    assert.ok(existsSync(join(root, 'ios/Frameworks', `${name}.xcframework`, slice, `${name}.framework`, name)));
  }
  for (const file of ['FeynestGlassesModule.swift', 'FeynestGlassesAppDelegate.swift', 'FeynestGlassesBridge.h']) {
    assert.doesNotMatch(readFileSync(join(root, 'ios', file), 'utf8'), /(?:import\s+MWDAT|#import\s+[<"]MWDAT)/);
  }
  const app = JSON.parse(readFileSync('mobile/app/app.json', 'utf8')).expo;
  assert.equal(app.plugins.filter((p: unknown) => p === './plugins/withFeynestGlasses').length, 1);
  assert.deepEqual(app.runtimeVersion, { policy: 'fingerprint' });
});

test('native phone target minimum matches the pod without lowering higher configurations', () => {
  const configs = { debug: { buildSettings: { IPHONEOS_DEPLOYMENT_TARGET: '16.4' } }, release: { buildSettings: { IPHONEOS_DEPLOYMENT_TARGET: '"18.0"' } }, watch: { buildSettings: { WATCHOS_DEPLOYMENT_TARGET: '11.0' } } };
  const project = { getFirstTarget: () => ({ firstTarget: { buildConfigurationList: 'phone' } }), pbxXCBuildConfigurationSection: () => configs, pbxXCConfigurationList: () => ({ phone: { buildConfigurations: [{ value: 'debug' }, { value: 'release' }] } }) };
  synchronizeGlassesDeploymentTarget(project);
  assert.equal(configs.debug.buildSettings.IPHONEOS_DEPLOYMENT_TARGET, '17.2');
  assert.equal(configs.release.buildSettings.IPHONEOS_DEPLOYMENT_TARGET, '18.0');
  assert.equal(configs.watch.buildSettings.WATCHOS_DEPLOYMENT_TARGET, '11.0');
});

test('the bridge picks the connected glasses itself, and gives up before the app does', () => {
  const bridge = readFileSync(new URL('../mobile/app/modules/feynest-glasses/ios/FeynestGlassesBridge.m', import.meta.url), 'utf8');
  const direct = bridge.indexOf('createSessionForDeviceIdentifier:');
  assert.ok(direct > 0, 'a session is opened on a known device');
  const vision = readFileSync(new URL('../mobile/app/src/voice/glassesVision.ts', import.meta.url), 'utf8');
  const native = Number(bridge.match(/FGCaptureSeconds\s*=\s*(\d+)/)?.[1]);
  const js = Number(vision.match(/CAPTURE_MS = ([\d_]+)/)?.[1].replace(/_/g, ''));
  assert.ok(native > 0 && native * 1000 < js, 'the native reason arrives before the generic timeout');
  for (const name of ['LocalNetworkPermissionDenied', 'HingesClosed', 'BatteryLow', 'ThermalHot', 'PeakPowerLimit', 'DeviceNotConnected']) assert.ok(bridge.includes(name), name);
});
