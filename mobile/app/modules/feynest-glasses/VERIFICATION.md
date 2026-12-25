# Phase 4 handoff

Implemented Meta DAT 1.2.0 entirely behind a Foundation-only Objective-C bridge. No DAT import reaches Swift. No existing voice/audio-session code changed.

## Changed files

- `mobile/app/modules/feynest-glasses/package.json`
- `mobile/app/modules/feynest-glasses/expo-module.config.json`
- `mobile/app/modules/feynest-glasses/index.ts`
- `mobile/app/modules/feynest-glasses/ios/FeynestGlasses.podspec`
- `mobile/app/modules/feynest-glasses/ios/FeynestGlassesBridge.h`
- `mobile/app/modules/feynest-glasses/ios/FeynestGlassesBridge.m`
- `mobile/app/modules/feynest-glasses/ios/FeynestGlassesModule.swift`
- `mobile/app/modules/feynest-glasses/ios/FeynestGlassesAppDelegate.swift`
- `mobile/app/modules/feynest-glasses/ios/Frameworks/MWDATCore.xcframework/**` (20 MB, copied from 1.2.0)
- `mobile/app/modules/feynest-glasses/ios/Frameworks/MWDATCamera.xcframework/**` (3.5 MB, copied from 1.2.0)
- `mobile/app/modules/feynest-glasses/scripts/check-native.mjs`
- `mobile/app/modules/feynest-glasses/LICENSE`, `NOTICE` (Meta originals)
- `mobile/app/modules/feynest-glasses/README.md`, `VERIFICATION.md`
- `mobile/app/plugins/withFeynestGlasses.js`
- `mobile/app/app.json` (only glasses plugin registration added to the existing array)
- `tests/mobile-glasses-dat.test.ts`

## Verified

- Objective-C compiled under `-Wall -Wextra -Werror` (unused SDK callback parameters suppressed): arm64 iphoneos DAT=1 and DAT=0; arm64 iphonesimulator DAT=1 and DAT=0. All zero errors/warnings.
- Both Swift files parsed. An iOS SDK typecheck probe verified all Objective-C selectors and Foundation dictionary/block imports actually used by Swift.
- `node --test --experimental-strip-types tests/mobile-glasses-dat.test.ts`: 8/8 passed, unpiped.
- `pnpm --dir mobile/app typecheck`: passed.
- Real clean `expo prebuild --platform ios --clean` including CocoaPods installation succeeded. Podfile.lock contained FeynestGlasses; generated ExpoModulesProvider imported the module and registered FeynestGlassesAppDelegate.
- Subsequent enabled/disabled clean prebuilds checked actual generated plist/entitlements and Podfile deployment minimum. Phone Debug and Release now target >=17.2 as well; Watch/widget targets are preserved.
- Enabled/disabled `pod ipc spec` checked SDK framework inclusion/omission and corresponding macro=1/0.
- Original framework files compared byte-for-byte with `/tmp/meta-dat-ref`.
- Generated `mobile/app/ios` removed after verification. No commits/pushes/EAS operations.

## Integration notes

`getGlassesState()` is synchronous; subscriptions return unsubscribe functions; error listeners receive a message string; `stopGlassesLiveVision()` resolves void. Live options use `{ backgroundCodec?: boolean }` with HEVC default true. This matches the current TS vision integration. Images are only returned on explicit capture.

Podspec paths are `Frameworks/...`, intentionally relative to the podspec's `ios/` directory. Both SDK binaries and original developer terms are retained; these are not open-license mascot/model assets.

Set Meta project credentials/release-channel setup and enable Hotspot Configuration / Access Wi-Fi Information in provisioning before device integration. Keep FEYNEST_DISABLE_META_DAT consistent between prebuild and pod installation. The processing background mode has its required permitted-identifier plist entry, but no fake background task is scheduled. Background availability relies on the app's existing active voice session and iOS policy.

Build #37 on a physical iPhone and Ray-Ban Meta confirmed registration and camera permission; capture failed there. The reworked capture path has compiled but has not run on glasses.

Not verified: physical glasses photos, locked-screen streaming/software decode, Swift 6.4 SDK runtime compatibility under a full Xcode26.2-linked app, or complete app/device launch. Compiler/configuration checks are not a hardware sign-off.
