import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { withInfoPlist, withEntitlementsPlist, withPodfileProperties, withXcodeProject } = require('expo/config-plugins');
const DAT_MODES = ['bluetooth-central', 'bluetooth-peripheral', 'processing'];
const PROCESSING_ID = 'com.feynest.mobile.glasses.processing';
const DAT_ENTITLEMENTS = ['com.apple.developer.networking.HotspotConfiguration', 'com.apple.developer.networking.wifi-info'];
const unique = values => [...new Set(values)];
export function glassesInfo(info, enabled, env = process.env) {
  const result = { ...info };
  if (enabled) {
    result.LSApplicationQueriesSchemes = unique([...(result.LSApplicationQueriesSchemes || []), 'fb-viewapp']);
    result.MWDAT = { AppLinkURLScheme: 'feynest://', MetaAppID: env.FEYNEST_META_APP_ID ?? '0', ClientToken: env.FEYNEST_META_CLIENT_TOKEN ?? '', TeamID: 'D8AXZ593ZM', Analytics: { OptOut: true } };
    if (env.FEYNEST_DISABLE_WIFI_AWARE !== '1') result.WiFiAwareServices = { ...(result.WiFiAwareServices || {}), '_meta-datax._tcp': { Subscribable: {} } };
    else delete result.WiFiAwareServices;
    result.NSBluetoothAlwaysUsageDescription ||= 'Feynest connects to your Meta glasses when you use glasses vision.';
    result.NSLocalNetworkUsageDescription ||= 'Feynest receives camera images from your Meta glasses over a local connection.';
    result.NSBonjourServices = unique([...(result.NSBonjourServices || []), '_bonjour._tcp']);
    result.UIBackgroundModes = unique([...(result.UIBackgroundModes || []), ...DAT_MODES]);
    // Required plist counterpart of the requested processing background mode.
    result.BGTaskSchedulerPermittedIdentifiers = unique([...(result.BGTaskSchedulerPermittedIdentifiers || []), PROCESSING_ID]);
  } else {
    delete result.MWDAT;
    delete result.WiFiAwareServices;
    result.BGTaskSchedulerPermittedIdentifiers = (result.BGTaskSchedulerPermittedIdentifiers || []).filter(s => s !== PROCESSING_ID);
    if (!result.BGTaskSchedulerPermittedIdentifiers.length) delete result.BGTaskSchedulerPermittedIdentifiers;
    result.LSApplicationQueriesSchemes = (result.LSApplicationQueriesSchemes || []).filter(s => s !== 'fb-viewapp');
    result.NSBonjourServices = (result.NSBonjourServices || []).filter(s => s !== '_bonjour._tcp');
    result.UIBackgroundModes = (result.UIBackgroundModes || []).filter(s => !DAT_MODES.includes(s));
    delete result.NSBluetoothAlwaysUsageDescription;
    delete result.NSLocalNetworkUsageDescription;
  }
  // DAT 1.2 uses BLE/Wi-Fi, never the Bluetooth Classic/MFi transport.
  result.UIBackgroundModes = (result.UIBackgroundModes || []).filter(s => s !== 'external-accessory');
  if (result.UISupportedExternalAccessoryProtocols) {
    result.UISupportedExternalAccessoryProtocols = result.UISupportedExternalAccessoryProtocols.filter(s => s !== 'com.meta.ar.wearable');
    if (!result.UISupportedExternalAccessoryProtocols.length) delete result.UISupportedExternalAccessoryProtocols;
  }
  return result;
}
export function glassesEntitlements(entitlements, enabled, env = process.env) {
  const result = { ...entitlements };
  for (const key of DAT_ENTITLEMENTS) { if (enabled) result[key] = true; else delete result[key]; }
  if (enabled && env.FEYNEST_DISABLE_WIFI_AWARE !== '1') result['com.apple.developer.wifi-aware'] = ['Subscribe'];
  else delete result['com.apple.developer.wifi-aware'];
  return result;
}
export function deploymentTarget(current) {
  const [major, minor = 0] = String(current || '0').split('.').map(Number);
  return major > 17 || (major === 17 && minor >= 2) ? String(current) : '17.2';
}
export function synchronizeGlassesDeploymentTarget(project) {
  const target = project.getFirstTarget().firstTarget;
  const configs = project.pbxXCBuildConfigurationSection();
  const list = project.pbxXCConfigurationList()[target.buildConfigurationList];
  if (!list) throw new Error('Feynest phone build configuration list not found');
  for (const reference of list.buildConfigurations) {
    const settings = configs[reference.value]?.buildSettings;
    if (!settings) throw new Error('Feynest phone build settings not found');
    settings.IPHONEOS_DEPLOYMENT_TARGET = deploymentTarget(String(settings.IPHONEOS_DEPLOYMENT_TARGET || '').replaceAll('"', ''));
  }
}
export default function withFeynestGlasses(config) {
  const enabled = process.env.FEYNEST_DISABLE_META_DAT !== '1';
  config.ios ||= {};
  config.ios.infoPlist = glassesInfo(config.ios.infoPlist || {}, enabled);
  config.ios.entitlements = glassesEntitlements(config.ios.entitlements || {}, enabled);
  config = withInfoPlist(config, mod => { mod.modResults = glassesInfo(mod.modResults, enabled); return mod; });
  config = withEntitlementsPlist(config, mod => { mod.modResults = glassesEntitlements(mod.modResults, enabled); return mod; });
  config = withXcodeProject(config, mod => { synchronizeGlassesDeploymentTarget(mod.modResults); return mod; });
  return withPodfileProperties(config, mod => {
    mod.modResults['ios.deploymentTarget'] = deploymentTarget(mod.modResults['ios.deploymentTarget']);
    return mod;
  });
};
