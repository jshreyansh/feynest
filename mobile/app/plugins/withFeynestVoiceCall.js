import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { IOSConfig, withInfoPlist, withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins');

const unique = values => [...new Set(values)];
const CALL_ACTIVITY = 'INStartCallIntent';
const SIRI_ENTITLEMENT = 'com.apple.developer.siri';
const SIRI_USAGE = 'Feynest lets you start a hands-free voice call with Siri while your iPhone is locked.';
const SIRI_SHORTCUTS_FILENAME = 'FeynestSiriShortcuts.swift';
const SIRI_SHORTCUTS_SOURCE = path.join('modules', 'feynest-voice', 'app-intents', SIRI_SHORTCUTS_FILENAME);

export function voiceCallInfo(info) {
  const result = { ...info };
  result.UIBackgroundModes = unique([...(result.UIBackgroundModes || []), 'audio', 'remote-notification', 'voip']);
  result.NSUserActivityTypes = unique([...(result.NSUserActivityTypes || []), CALL_ACTIVITY]);
  result.NSSiriUsageDescription ||= SIRI_USAGE;
  return result;
}

export function voiceCallEntitlements(entitlements) {
  return { ...entitlements, [SIRI_ENTITLEMENT]: true };
}

export function installSiriShortcutsFile(projectRoot, platformProjectRoot, projectName, xcodeProject) {
  const src = path.join(projectRoot, SIRI_SHORTCUTS_SOURCE);
  const destDir = path.join(platformProjectRoot, projectName);
  const dest = path.join(destDir, SIRI_SHORTCUTS_FILENAME);
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(src, dest);
  const filepath = `${projectName}/${SIRI_SHORTCUTS_FILENAME}`;
  if (!xcodeProject.hasFile(filepath)) {
    const mainTarget = xcodeProject.getFirstTarget?.();
    IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
      filepath,
      groupName: projectName,
      project: xcodeProject,
      ...(mainTarget?.uuid ? { targetUuid: mainTarget.uuid } : {}),
    });
  }
  return dest;
}

export default function withFeynestVoiceCall(config) {
  config.ios ||= {};
  config.ios.infoPlist = voiceCallInfo(config.ios.infoPlist || {});
  config.ios.entitlements = voiceCallEntitlements(config.ios.entitlements || {});
  config = withInfoPlist(config, mod => {
    mod.modResults = voiceCallInfo(mod.modResults);
    return mod;
  });
  config = withEntitlementsPlist(config, mod => {
    mod.modResults = voiceCallEntitlements(mod.modResults);
    return mod;
  });
  return withXcodeProject(config, mod => {
    installSiriShortcutsFile(
      mod.modRequest.projectRoot,
      mod.modRequest.platformProjectRoot,
      mod.modRequest.projectName || 'Feynest',
      mod.modResults,
    );
    return mod;
  });
}
