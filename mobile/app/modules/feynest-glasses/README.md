# Feynest glasses / Meta DAT 1.2.0

Local iOS Expo module for explicitly requested glasses photos and opt-in live vision. It does not alter AVAudioSession, record audio, start vision on launch, or send images to a service. The existing voice call owns background audio execution.

## Compiler boundary

All DAT imports are in `ios/FeynestGlassesBridge.m`. The vendored 1.2.0 binaries expose Swift 6.4 interfaces that Xcode 26.2 / Swift 6.2 cannot import. Their generated Objective-C headers compile on that toolchain. The public bridge header contains only Foundation types; Swift never imports MWDATCore/MWDATCamera.

The podspec lives in `ios/`, so `Frameworks/*.xcframework` paths are intentionally relative to that directory. Both device and simulator slices are vendored unchanged. Meta's original LICENSE and NOTICE apply to these SDK binaries; they are not CC0/MIT assets.

## Integration contract

- `getGlassesState()` and `isGlassesAvailable()` are synchronous.
- Registration, permissions, capture and live-vision actions return promises. `stopGlassesLiveVision()` returns `Promise<void>`.
- `subscribeGlassesState(state => ...)` and `subscribeGlassesError(message => ...)` return unsubscribe functions.
- `startGlassesLiveVision({ backgroundCodec: true })` defaults to HEVC. `false` selects raw in foreground; background entry restarts raw live vision as HEVC. An operation interrupted by this transition rejects rather than hanging.
- Native events are `onState` with the state dictionary directly and `onError` with `{ message }`.
- `captureGlassesPhoto({ maxWidth: 1280, quality: 0.8 })` returns a JPEG file URI plus base64 and pixel dimensions. Callers own the returned temporary file's lifetime.
- Capture never asks camera permission implicitly: register, request camera permission from a user action, then capture. Each capture rechecks permission and registration.
- Older binaries/Node/web return an unavailable state and safe no-op subscriptions. Actions needing hardware reject clearly.

The serial bridge owns one session/camera. A temporary capture tears down its session on success, timeout, cancellation or error; capture during live vision preserves the live stream. Stop invalidates outstanding authorization/start callbacks. SDK listener callbacks are marshalled to main; retained pixel buffers and software decoding are confined to a bounded serial queue. HEVC fallback decoding avoids hardware VideoToolbox sessions, which do not survive iOS backgrounding. No raw video is sent across React Native.

A capture opens its session on the connected, compatible device by identifier; the SDK's automatic selector is only a fallback, used once it reports an active device. `Stopped` is ignored until a session or stream has been active. A refused still is retried, then a fresh decoded frame is used; if the stream itself fails, a one-off capture tries the SDK's standalone photo camera. A 50-second whole-operation deadline (55 in JS) leaves time to answer iOS's Local Network and join-Wi-Fi prompts. Failures name the SDK error, e.g. `(HingesClosed)`, and are logged as `[FeynestGlasses]`. Completion guards prevent timeout/photo/frame races from resolving twice. Images are resized and encoded off-main. The preview stream uses medium resolution at 7fps.

## Configuration / builds

`./plugins/withFeynestGlasses` supplies DAT plist, BLE/Wi-Fi permissions, analytics opt-out, main-phone networking entitlements and both Podfile/phone deployment minimums >=17.2. Watch/widget entitlements are unaffected. Existing background audio/push modes survive. The requested processing mode has its matching BGTaskSchedulerPermittedIdentifiers plist declaration; this module does not schedule BGProcessingTasks or promise indefinite background execution.

Set `FEYNEST_META_APP_ID` and `FEYNEST_META_CLIENT_TOKEN` for the registered Meta project/release channel. Defaults `0`/empty are development placeholders, not production credentials. Device registration also needs compatible glasses firmware and the Meta AI app/developer release setup.

Set `FEYNEST_DISABLE_META_DAT=1` consistently for BOTH Expo prebuild and CocoaPods install/build to omit SDK frameworks, compile the unavailable Objective-C stub, and strip DAT plist/networking entitlements. Native minimum stays17.2 to match the pod's declared platform. Re-prebuild and reinstall pods when toggling it. Disabling is a native rebuild, never an OTA change.

Main-app provisioning must allow Hotspot Configuration and Access Wi-Fi Information. Never enable the Bluetooth Classic/MFi external-accessory transport for this integration.

## Verification

From repository root:

```
node mobile/app/modules/feynest-glasses/scripts/check-native.mjs
node --test --experimental-strip-types tests/mobile-glasses-dat.test.ts
pnpm --dir mobile/app typecheck
```

The native check compiles device and arm64 simulator with DAT=1 and DAT=0 under `-Werror`, parses both Expo Swift files, and SDK-typechecks all Foundation-only Objective-C/Swift imported selector signatures. It does not link or run the full Expo app.

Real clean Expo prebuild + CocoaPods installation/autolinking succeeded during implementation. Enabled and disabled generated plist/entitlements, main target minimum and podspec framework gating were inspected. No physical glasses, background lock-screen capture, SDK runtime compatibility, registration, or full-app launch has been verified by these compiler/configuration checks. Those remain device integration checks before shipping.

Reference: https://github.com/meta/meta-wearables-dat-ios/tree/1.2.0 and https://github.com/meta/meta-wearables-dat-ios/discussions/142
