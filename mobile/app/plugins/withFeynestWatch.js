import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { withXcodeProject, withInfoPlist, withEntitlementsPlist, withFinalizedMod } = require('@expo/config-plugins');
const plist = require('@expo/plist').default;

export const WATCH_GROUP = 'group.com.feynest.mobile';
export const WATCH_TARGETS = [
  { name: 'FeynestWatch', suffix: '.watchkitapp', watch: true, app: true, sources: ['FeynestWatchApp.swift', 'WatchSessionStore.swift', 'SharedModels.swift', 'RadarHomeView.swift', 'AgentsListView.swift', 'TasksPulseView.swift', 'CompanionRemoteView.swift', 'CompanionHomeView.swift', 'SidebarHubView.swift', 'AgentMiniChatView.swift', 'FeynestMark.swift'] },
  { name: 'FeynestWatchWidgets', suffix: '.watchkitapp.widgets', watch: true, app: false, sources: ['FeynestWatchComplications.swift', 'SharedModels.swift', 'FeynestMark.swift'] },
  { name: 'FeynestLiveActivity', suffix: '.widgets', watch: false, app: false, sources: ['FeynestLiveActivity.swift', 'FeynestRadarAttributes.swift', 'FeynestMark.swift'] },
];
const unquote = value => String(value ?? '').replace(/^"|"$/g, '');
const quote = value => JSON.stringify(String(value));
const withGroup = groups => [...new Set([...(groups ?? []), WATCH_GROUP])];

/** Also runs during config introspection, before any native directory exists. */
export function configureWatchMetadata(config) {
  config.ios ??= {};
  config.ios.infoPlist = { ...config.ios.infoPlist, NSSupportsLiveActivities: true, NSSupportsLiveActivitiesFrequentUpdates: false };
  config.ios.entitlements = { ...config.ios.entitlements, 'com.apple.security.application-groups': withGroup(config.ios.entitlements?.['com.apple.security.application-groups']) };
  config.extra ??= {}; config.extra.eas ??= {}; config.extra.eas.build ??= {}; config.extra.eas.build.experimental ??= {}; config.extra.eas.build.experimental.ios ??= {};
  const ios = config.extra.eas.build.experimental.ios;
  const old = ios.appExtensions ?? [];
  const bundle = config.ios.bundleIdentifier ?? 'com.feynest.mobile';
  const ownNames = new Set(WATCH_TARGETS.map(t => t.name));
  const ownIDs = new Set(WATCH_TARGETS.map(t => bundle + t.suffix));
  ios.appExtensions = old.filter(e => !ownNames.has(e.targetName) && !ownIDs.has(e.bundleIdentifier));
  for (const target of WATCH_TARGETS) {
    const previous = old.find(e => e.targetName === target.name || e.bundleIdentifier === bundle + target.suffix);
    ios.appExtensions.push({ ...previous, targetName: target.name, bundleIdentifier: bundle + target.suffix, parentBundleIdentifier: target.name === 'FeynestWatchWidgets' ? bundle + '.watchkitapp' : bundle,
      entitlements: { ...previous?.entitlements, 'com.apple.security.application-groups': withGroup(previous?.entitlements?.['com.apple.security.application-groups']) } });
  }
  return config;
}

export function writeWatchFiles(projectRoot, iosRoot, config) {
  const bundle = config.ios.bundleIdentifier ?? 'com.feynest.mobile';
  for (const target of WATCH_TARGETS) {
    const folder = path.join(iosRoot, target.name); fs.mkdirSync(folder, { recursive: true });
    for (const file of target.sources) {
      const source = file === 'FeynestRadarAttributes.swift' ? path.join(projectRoot, 'modules/feynest-watch/ios', file) : path.join(projectRoot, 'targets/watch', file);
      fs.copyFileSync(source, path.join(folder, file));
    }
    const info = {
      CFBundleDevelopmentRegion: '$(DEVELOPMENT_LANGUAGE)', CFBundleDisplayName: 'Feynest', CFBundleExecutable: '$(EXECUTABLE_NAME)',
      CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)', CFBundleInfoDictionaryVersion: '6.0', CFBundleName: '$(PRODUCT_NAME)',
      CFBundlePackageType: target.app ? 'APPL' : 'XPC!', CFBundleShortVersionString: '$(MARKETING_VERSION)', CFBundleVersion: '$(CURRENT_PROJECT_VERSION)',
      ...(target.app ? { WKApplication: true, WKCompanionAppBundleIdentifier: bundle, WKRunsIndependentlyOfCompanionApp: false,
        CFBundleURLTypes: [{ CFBundleURLName: bundle + '.watchkitapp', CFBundleURLSchemes: ['feynest-watch'] }] } : { NSExtension: { NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' } }),
    };
    fs.writeFileSync(path.join(folder, 'Info.plist'), plist.build(info));
    const declaration = config.extra.eas.build.experimental.ios.appExtensions.find(e => e.targetName === target.name);
    fs.writeFileSync(path.join(folder, target.name + '.entitlements'), plist.build(declaration.entitlements));
    const privacyManifest = {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyCollectedDataTypes: [],
      NSPrivacyAccessedAPITypes: [
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1', '1C8F.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1'] },
      ],
    };
    fs.writeFileSync(path.join(folder, 'PrivacyInfo.xcprivacy'), plist.build(privacyManifest));
    if (target.app) {
      const catalog = path.join(folder, 'Assets.xcassets'), icons = path.join(catalog, 'AppIcon.appiconset'); fs.mkdirSync(icons, { recursive: true });
      fs.writeFileSync(path.join(catalog, 'Contents.json'), JSON.stringify({ info: { author: 'xcode', version: 1 } }, null, 2));
      fs.copyFileSync(path.join(projectRoot, 'assets/icon.png'), path.join(icons, 'AppIcon.png'));
      const imageSet = (name, source) => {
        const destination = path.join(catalog, name + '.imageset');
        if (!fs.existsSync(source)) { fs.rmSync(destination, { recursive: true, force: true }); return; }
        fs.mkdirSync(destination, { recursive: true });
        const filename = 'image' + path.extname(source);
        fs.copyFileSync(source, path.join(destination, filename));
        fs.writeFileSync(path.join(destination, 'Contents.json'), JSON.stringify({ images: [{ filename, idiom: 'universal' }], info: { author: 'xcode', version: 1 } }, null, 2));
      };
      for (const brand of ['claude', 'codex', 'antigravity', 'opencode', 'shell']) imageSet('agent-' + brand, path.join(projectRoot, 'assets/agents', brand + '.png'));
      for (const avatar of ['her', 'her2']) {
        imageSet('watch-' + avatar + '-poster', path.join(projectRoot, 'assets/companions', avatar + '-portrait.png'));
        for (let i = 0; i < 24; i++) {
          const frame = String(i).padStart(2, '0');
          imageSet('watch-' + avatar + '-' + frame, path.join(projectRoot, 'assets/companions/watch-loops', avatar, 'frame-' + frame + '.jpg'));
        }
      }

      fs.writeFileSync(path.join(icons, 'Contents.json'), JSON.stringify({ images: [{ filename: 'AppIcon.png', idiom: 'universal', platform: 'watchos', size: '1024x1024' }], info: { author: 'xcode', version: 1 } }, null, 2));
    }
  }
}

/**
 * Versioning: copy parent settings per configuration, and keep generated plists
 * using $(MARKETING_VERSION)/$(CURRENT_PROJECT_VERSION). EAS remote autoIncrement
 * resolves its number before native version synchronization. The installed EAS
 * updateNativeVersionsAsync writes the resulting CFBundleVersion to each declared
 * target's Info.plist (it does not bump all XCBuildConfiguration settings). This
 * was verified locally with all four generated targets set to 26, without a build
 * service call. Fastlane increment_build_number uses agvtool; new-version -all 26
 * was also verified to update all four target settings and plists. Fastlane gym
 * archives those values; it is not a version bumper.
 * Re-running prebuild regenerates template plists; EAS synchronization must follow
 * prebuild. Always inspect the four processed plists in a release archive.
 *
 * Explicit graph edits avoid xcode.addTarget's implicit embedding into the wrong parent.
 */
export function configureWatchProject(project, config) {
  const objects = project.hash.project.objects;
  const section = name => objects[name] ??= {};
  const entries = name => Object.entries(section(name)).filter(([id]) => !id.endsWith('_comment'));
  const add = (kind, value, comment) => { const id = project.generateUuid(); section(kind)[id] = { isa: kind, ...value }; section(kind)[id + '_comment'] = comment; return id; };
  const ref = (value, comment) => ({ value, comment });
  const rootID = project.hash.project.rootObject, root = section('PBXProject')[rootID];
  const bundle = config.ios.bundleIdentifier ?? 'com.feynest.mobile';
  const parentEntry = entries('PBXNativeTarget').find(([, t]) => unquote(t.productType) === 'com.apple.product-type.application' && !WATCH_TARGETS.some(w => w.name === unquote(t.name)));
  if (!parentEntry) throw new Error('Feynest Watch requires an existing iPhone application target');
  const [parentID, parent] = parentEntry;
  const configs = target => section('XCConfigurationList')[target.buildConfigurationList].buildConfigurations.map(r => section('XCBuildConfiguration')[r.value]);
  const parentConfigs = configs(parent);
  const mainGroup = section('PBXGroup')[root.mainGroup];
  let productGroup = section('PBXGroup')[root.productRefGroup];
  if (!productGroup) {
    const productID = entries('PBXGroup').find(([, g]) => unquote(g.name) === 'Products')?.[0] ?? add('PBXGroup', { children: [], name: 'Products', sourceTree: '"<group>"' }, 'Products');
    productGroup = section('PBXGroup')[productID]; root.productRefGroup = productID;
    if (!mainGroup.children.some(r => r.value === productID)) mainGroup.children.push(ref(productID, 'Products'));
  }
  const fileRef = (file, type, product = false) => {
    const old = entries('PBXFileReference').find(([, r]) => unquote(r.path) === file && unquote(r.sourceTree) === (product ? 'BUILT_PRODUCTS_DIR' : 'SOURCE_ROOT'));
    return old?.[0] ?? add('PBXFileReference', { [product ? 'explicitFileType' : 'lastKnownFileType']: type, path: quote(file), sourceTree: product ? 'BUILT_PRODUCTS_DIR' : 'SOURCE_ROOT', ...(product ? { includeInIndex: 0 } : {}) }, path.basename(file));
  };
  const phase = (target, kind, name) => {
    const old = target.buildPhases.find(r => section(kind)[r.value] && (r.comment === name || unquote(section(kind)[r.value].name) === name));
    if (old) return section(kind)[old.value];
    const id = add(kind, { buildActionMask: 2147483647, files: [], runOnlyForDeploymentPostprocessing: 0, ...(kind === 'PBXCopyFilesBuildPhase' ? { name: quote(name) } : {}) }, name);
    target.buildPhases.push(ref(id, name)); return section(kind)[id];
  };
  const buildFile = (p, file, name, embed = false) => {
    if (p.files.some(r => section('PBXBuildFile')[r.value]?.fileRef === file)) return;
    const id = add('PBXBuildFile', { fileRef: file, fileRef_comment: path.basename(name), ...(embed ? { settings: { ATTRIBUTES: ['RemoveHeadersOnCopy'] } } : {}) }, name);
    p.files.push(ref(id, name));
  };
  const result = {};
  for (const spec of WATCH_TARGETS) {
    let entry = entries('PBXNativeTarget').find(([, t]) => unquote(t.name) === spec.name);
    if (!entry) {
      const product = fileRef(spec.name + (spec.app ? '.app' : '.appex'), spec.app ? 'wrapper.application' : 'wrapper.app-extension', true);
      if (!productGroup.children.some(r => r.value === product)) productGroup.children.push(ref(product, spec.name + (spec.app ? '.app' : '.appex')));
      const buildConfigurations = parentConfigs.map(c => {
        const id = add('XCBuildConfiguration', { buildSettings: {}, name: c.name }, unquote(c.name)); return ref(id, unquote(c.name));
      });
      const list = add('XCConfigurationList', { buildConfigurations, defaultConfigurationIsVisible: 0, defaultConfigurationName: 'Release' }, `Build configuration list for PBXNativeTarget "${spec.name}"`);
      const id = add('PBXNativeTarget', { buildConfigurationList: list, buildPhases: [], buildRules: [], dependencies: [], name: quote(spec.name), productName: quote(spec.name), productReference: product, productReference_comment: spec.name + (spec.app ? '.app' : '.appex'), productType: quote('com.apple.product-type.' + (spec.app ? 'application' : 'app-extension')) }, spec.name);
      root.targets.push(ref(id, spec.name)); entry = [id, section('PBXNativeTarget')[id]];
    }
    const [id, target] = entry; result[spec.name] = id;
    root.attributes ??= {}; root.attributes.TargetAttributes ??= {}; root.attributes.TargetAttributes[id] = { ...root.attributes.TargetAttributes[id], DevelopmentTeam: config.ios.appleTeamId ?? 'D8AXZ593ZM', ProvisioningStyle: 'Automatic' };
    for (const c of configs(target)) {
      const original = parentConfigs.find(p => unquote(p.name) === unquote(c.name))?.buildSettings ?? parentConfigs[0].buildSettings;
      Object.assign(c.buildSettings, {
        PRODUCT_NAME: '"$(TARGET_NAME)"', PRODUCT_BUNDLE_IDENTIFIER: quote(bundle + spec.suffix), INFOPLIST_FILE: quote(spec.name + '/Info.plist'), GENERATE_INFOPLIST_FILE: 'NO',
        CODE_SIGN_ENTITLEMENTS: quote(spec.name + '/' + spec.name + '.entitlements'), CODE_SIGN_STYLE: 'Automatic', DEVELOPMENT_TEAM: config.ios.appleTeamId ?? 'D8AXZ593ZM',
        MARKETING_VERSION: original.MARKETING_VERSION ?? config.ios.version ?? config.version ?? '1.0.0', CURRENT_PROJECT_VERSION: original.CURRENT_PROJECT_VERSION ?? config.ios.buildNumber ?? '1',
        VERSIONING_SYSTEM: 'apple-generic', SWIFT_VERSION: '5.9', SWIFT_EMIT_LOC_STRINGS: 'YES', CLANG_ENABLE_MODULES: 'YES',
        SDKROOT: spec.watch ? 'watchos' : 'iphoneos', SUPPORTED_PLATFORMS: quote(spec.watch ? 'watchos watchsimulator' : 'iphoneos iphonesimulator'), TARGETED_DEVICE_FAMILY: spec.watch ? '4' : '"1,2"',
        SKIP_INSTALL: 'YES', SUPPORTS_MACCATALYST: 'NO', APPLICATION_EXTENSION_API_ONLY: spec.app ? 'NO' : 'YES',
        LD_RUNPATH_SEARCH_PATHS: quote('$(inherited) @executable_path/Frameworks' + (spec.app ? '' : ' @executable_path/../../Frameworks')),
        ...(spec.watch ? { WATCHOS_DEPLOYMENT_TARGET: '11.0' } : { IPHONEOS_DEPLOYMENT_TARGET: '18.0' }),
        ...(spec.app ? { ASSETCATALOG_COMPILER_APPICON_NAME: 'AppIcon' } : {}),
        SWIFT_OPTIMIZATION_LEVEL: unquote(c.name) === 'Debug' ? '"-Onone"' : '"-O"',
        SWIFT_ACTIVE_COMPILATION_CONDITIONS: unquote(c.name) === 'Debug' ? '"DEBUG $(inherited)"' : '"$(inherited)"',
      });
      // Do not inherit the iPhone project's deployment target into Watch target metadata.
      if (spec.watch) delete c.buildSettings.IPHONEOS_DEPLOYMENT_TARGET;
    }
    let groupID = entries('PBXGroup').find(([, g]) => unquote(g.name) === spec.name)?.[0];
    if (!groupID) { groupID = add('PBXGroup', { children: [], name: spec.name, sourceTree: '"<group>"' }, spec.name); mainGroup.children.push(ref(groupID, spec.name)); }
    const group = section('PBXGroup')[groupID];
    const sourcePhase = phase(target, 'PBXSourcesBuildPhase', 'Sources'), resources = phase(target, 'PBXResourcesBuildPhase', 'Resources');
    phase(target, 'PBXFrameworksBuildPhase', 'Frameworks');
    const sourcePaths = new Set(spec.sources.map(f => spec.name + '/' + f));
    sourcePhase.files = sourcePhase.files.filter(r => sourcePaths.has(unquote(section('PBXFileReference')[section('PBXBuildFile')[r.value]?.fileRef]?.path)));
    const allowedResources = new Set([spec.name + '/PrivacyInfo.xcprivacy', ...(spec.app ? [spec.name + '/Assets.xcassets'] : [])]);
    resources.files = resources.files.filter(r => allowedResources.has(unquote(section('PBXFileReference')[section('PBXBuildFile')[r.value]?.fileRef]?.path)));
    for (const filename of spec.sources) {
      const file = fileRef(spec.name + '/' + filename, 'sourcecode.swift');
      if (!group.children.some(r => r.value === file)) group.children.push(ref(file, filename));
      buildFile(sourcePhase, file, filename + ' in Sources');
    }
    for (const filename of ['Info.plist', spec.name + '.entitlements', 'PrivacyInfo.xcprivacy', ...(spec.app ? ['Assets.xcassets'] : [])]) {
      const file = fileRef(spec.name + '/' + filename, filename.endsWith('.xcassets') ? 'folder.assetcatalog' : 'text.plist.xml');
      if (!group.children.some(r => r.value === file)) group.children.push(ref(file, filename));
      if (filename.endsWith('.xcassets') || filename === 'PrivacyInfo.xcprivacy') buildFile(resources, file, filename + ' in Resources');
    }
  }
  const dependency = (parentID, childID) => {
    section('PBXContainerItemProxy'); section('PBXTargetDependency');
    const target = section('PBXNativeTarget')[parentID];
    if (!target.dependencies.some(r => section('PBXTargetDependency')[r.value]?.target === childID)) project.addTargetDependency(parentID, [childID]);
  };
  const embed = (parentID, childName, phaseName, folder, destination) => {
    const target = section('PBXNativeTarget')[parentID], child = section('PBXNativeTarget')[result[childName]];
    const p = phase(target, 'PBXCopyFilesBuildPhase', phaseName); p.dstSubfolderSpec = folder; p.dstPath = quote(destination);
    buildFile(p, child.productReference, childName + (childName === 'FeynestWatch' ? '.app' : '.appex') + ' in ' + phaseName, true);
    dependency(parentID, result[childName]);
  };
  embed(parentID, 'FeynestWatch', 'Embed Watch Content', 16, '$(CONTENTS_FOLDER_PATH)/Watch');
  embed(parentID, 'FeynestLiveActivity', 'Embed App Extensions', 13, '');
  embed(result.FeynestWatch, 'FeynestWatchWidgets', 'Embed App Extensions', 13, '');
  return result;
}

export function synchronizeWatchVersions(project, iosRoot) {
  const o = project.hash.project.objects;
  const targets = Object.entries(o.PBXNativeTarget).filter(([id]) => !id.endsWith('_comment')).map(([, target]) => target);
  const own = new Set(WATCH_TARGETS.map(t => t.name));
  const phone = targets.find(t => unquote(t.productType) === 'com.apple.product-type.application' && !own.has(unquote(t.name)));
  if (!phone) throw new Error('Missing parent iPhone target during version synchronization');
  const configurations = target => o.XCConfigurationList[target.buildConfigurationList].buildConfigurations.map(r => o.XCBuildConfiguration[r.value]);
  for (const parent of configurations(phone)) {
    const b = parent.buildSettings;
    const relative = unquote(b.INFOPLIST_FILE).replace(/^\$\((SRCROOT|PROJECT_DIR)\)\//, '');
    const source = path.resolve(iosRoot, relative);
    if (!source.startsWith(path.resolve(iosRoot) + path.sep)) throw new Error('Phone Info.plist must be inside the generated iOS project');
    const info = plist.parse(fs.readFileSync(source, 'utf8'));
    const resolve = (value, setting) => String(value ?? '').includes('$(') ? unquote(b[setting]) : String(value ?? unquote(b[setting]));
    const version = resolve(info.CFBundleShortVersionString, 'MARKETING_VERSION');
    const build = resolve(info.CFBundleVersion, 'CURRENT_PROJECT_VERSION');
    if (!version || !build || version.includes('$(') || build.includes('$(')) throw new Error('Unresolved phone version during Watch synchronization');
    for (const target of targets.filter(t => t === phone || own.has(unquote(t.name)))) {
      const configuration = configurations(target).find(v => unquote(v.name) === unquote(parent.name));
      if (!configuration) throw new Error('Missing matching Watch build configuration');
      Object.assign(configuration.buildSettings, { MARKETING_VERSION: version, CURRENT_PROJECT_VERSION: build });
    }
  }
}

export default function withFeynestWatch(config) {
  configureWatchMetadata(config);
  config = withInfoPlist(config, c => { c.modResults.NSSupportsLiveActivities = true; c.modResults.NSSupportsLiveActivitiesFrequentUpdates = false; return c; });
  config = withEntitlementsPlist(config, c => { c.modResults['com.apple.security.application-groups'] = withGroup(c.modResults['com.apple.security.application-groups']); return c; });
  config = withXcodeProject(config, c => {
    const iosRoot = c.modRequest.platformProjectRoot;
    writeWatchFiles(c.modRequest.projectRoot, iosRoot, c);
    configureWatchProject(c.modResults, c);
    // Leave the phone scheme as the sole shared distribution scheme. The three
    // targets can be checked with xcodebuild -target and explicit SYMROOT/OBJROOT;
    // extra shared schemes would make EAS's noninteractive scheme selection ambiguous.
    return c;
  });
  // Expo writes the phone's literal Info.plist version after the Xcode mod.
  // Its default CURRENT_PROJECT_VERSION can still be 1 here. Synchronize only
  // once all standard mods have finalized, using the actual phone plist.
  return withFinalizedMod(config, ['ios', c => {
    const root = c.modRequest.platformProjectRoot;
    const file = path.join(root, c.modRequest.projectName + '.xcodeproj', 'project.pbxproj');
    if (c.modRequest.introspect) return c;
    const project = require('xcode').project(file); project.parseSync();
    synchronizeWatchVersions(project, root);
    fs.writeFileSync(file, project.writeSync());
    return c;
  }]);
}
