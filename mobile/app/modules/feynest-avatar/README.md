Current upgrade handoff: [smooth transitions and living rest](V5-REPORT.md). Previous: [Build #24 stability, conversational motion and hair report](V4-REPORT.md). Earlier Build #20 evidence below is historical.

# FeynestAvatar · Build #20 integration handoff

Implemented entirely in `mobile/app/modules/feynest-avatar/`. No application/UI files changed by this module task. This is the native module handoff, not a signed or installed Build #20 release.

## Integration

Import the exact contract from `modules/feynest-avatar/index.ts`. Render `FeynestAvatarView` only when `isNativeAvatarAvailable()` is true. Pass a complete `(companion, modelUrl, modelSha256, modelBytes)` manifest tuple. Existing binaries safely return unavailable and a null view; a native rebuild is required to install the module.

`prototype-model-manifest.json` contains both tested sample URLs, exact byte counts, SHA-256 hashes, and permission references. They are engineering stand-ins, not final luxury character art. Her is HairSample_Female (cat ears); Him is HairSample_Male (hoodie). Source bytes and authored wardrobe/hair colors stay unchanged. Replacing URL + hash + bytes over OTA updates the model on the next selection. Keep the host within the allow-list or change native policy in a new binary.

- Her: 17,518,216 bytes; `adfd242317aaabc773f31f7fff7b013979fbb5baa47e97427a78913d9cb4e979`.
- Him: 18,481,892 bytes; `7aeca142dabbc26ba0f5b9c998c8f3cb6df341287d67788427ac837223785a3f`.

Call `setAvatarAudioLevel(rms)` directly from the existing voice amplitude callback. It accepts finite 0…1 values and coalesces native-to-WebKit updates to about 30 Hz; no React state is needed. The native prop `state` drives idle/listening/working/speaking/confirming. Set `paused` when minimized; app backgrounding and window removal pause automatically. A paused view keeps one rendered frame. Keep the same mounted view to preserve its loaded model.

The RMS-driven vowel blend is a smooth visual heuristic, not phoneme recognition. The embedded JS bridge additionally supports `setVisemes({aa, ih, ou, ee, oh})` if a future voice pipeline supplies real weights. No microphone or network voice API is opened by this module.

## Runtime and cache

The full-bleed canvas uses an opaque #09090b clear color within a transparent WKWebView. It frames by head/hips and aspect ratio, caps device pixel ratio at 2, blends every skeletal VRMA clip with interruptible critically damped weights (about 0.8 seconds between states, always summing to 1), layers motion without accumulating bone rotations, and updates VRM springs/expressions once per frame. Reduce Motion suppresses continuous motion and keeps state poses. RAF stops while paused/hidden and resumes with delta clamped to 50 ms.

Resources load exclusively through `feynest-asset://app/index.html`, `app/assets/*`, and `app/animations/*`. The native scheme handler supports both directory-preserving and CocoaPods flattened resource layouts. Models load only through `feynest-asset://models/<companion>-<sha12>.vrm`. The runtime cannot fetch a remote model URL. CSP allows local blob fetches because glTF embedded texture decoding uses them; texture failures emit error rather than reporting a falsely ready avatar.

The asset store validates HTTPS hosts and every redirect, exact declared bytes (1…100 MiB), final HTTP 200, and SHA-256 before atomic commit. It deduplicates concurrent same-model downloads, rejects conflicting sizes, preserves the working version on failure, and prunes older versions after a verified replacement. Cached bytes are hashed once per (companion, SHA-256, file size, modification time); later checks use the verified memo. Storage is Application Support/FeynestAvatars, excluded from backup. `clearAvatarCache()` cancels transfers and deletes scoped assets; an already loaded GPU scene remains until replaced or unmounted.

Status events are `idle`, `downloading` with actual byte progress, `parsing`, `ready`, or `error`. JS also posts runtime-ready/context-lost/context-restored internally. Context loss is exposed as error; restoration returns ready if a model was already loaded. Script messages require the app origin/main frame, navigation is scoped, bridge arguments are JSON serialized, and message handlers are weak and detached on removal.

## Rebuild and verify

From this directory:

```sh
npm ci
npm run build:runtime
npm test
node scripts/check-swift.mjs /path/to/prebuilt/mobile/app/ios/Pods
```

The typecheck script needs actual prebuilt ExpoModulesCore, ExpoModulesJSI, and React simulator frameworks. It does not generate pods or change the app. From `mobile/app`, run `npx expo-modules-autolinking resolve --platform ios` and `npx tsc --noEmit --pretty false`.

Optional real macOS WebKit and network/cache checks (use a local matching sample path):

```sh
mkdir -p test/.work
xcrun swiftc -swift-version 5 -module-cache-path /tmp/swift-mc ios/AvatarAssetStore.swift ios/AvatarSchemeHandler.swift test/RuntimeWKCheck.swift -o test/.work/wk-check
test/.work/wk-check "$PWD" /path/to/her.vrm her
test/.work/wk-check "$PWD" /path/to/him.vrm him
xcrun swiftc -swift-version 5 -module-cache-path /tmp/swift-mc ios/AvatarAssetStore.swift test/AssetStoreCheck.swift -o test/.work/asset-check
test/.work/asset-check "$PWD" /path/to/her.vrm
```

The WK test opens a temporary verification window, checks the actual custom scheme and CSP, loads a model plus all five clips, asserts RAF pause/resume, and writes a screenshot under ignored `test/.work/`. The asset test performs real network downloads, so it requires network access. Neither test uses the main application's cache.

The eight bundled runtime resources total 840,543 bytes (about 821 KiB), including all five animation clips. No `.vrm` payload is bundled. Vite reports a single-chunk size advisory; this local bundle needs no network request or code splitting.

## Verification completed · 23 December 2026

- Vite production build passed; 3 Node compatibility/bundle tests passed.
- All four Swift source files typechecked against the actual arm64 iOS simulator SDK and ExpoModulesCore frameworks, with Swift 5 language mode. No mocked Expo definitions.
- Expo autolinking discovered both FeynestAvatarModule/FeynestAvatar and FeynestVoiceModule/FeynestVoice.
- Full mobile TypeScript check passed at verification time.
- Real macOS WKWebView loaded Her and Him, local animations, and embedded textures through the production custom scheme. Visual inspection confirmed restored texture detail. RAF pause/resume assertions passed for both. Pixel ratio was 2.
- Real URLSession checks passed for host policy, concurrent requests/progress, integrity-verified commit, corrupt-cache rejection, wrong-hash rejection, and clearCache.

This does not establish physical-iPhone 60 fps, thermal behavior, memory use, or a signed device build. Those require the integrated Build #20 on hardware. The sample models issue roughly 132/140 draw calls in the tested WebKit view; final character optimization and device profiling remain necessary. Local animation has zero runtime visual API cost; model downloads still use bandwidth.

Third-party runtime notices are included in the built JS and `THIRD_PARTY_NOTICES.md`. The shipping clips now use CMU capture terms; see motion-sources/README.md and THIRD_PARTY_NOTICES.md. No VRM character is bundled.
