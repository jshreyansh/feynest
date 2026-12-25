# Watch Phase 1A + 1B handoff

Companion-tethered only: Watch → WCSession → iPhone's existing MacLink / GlassesSession. No second pairing flow, relay credentials or crypto implementation on Watch. Source scaffolding is ready for Phase 1C target integration; this is not an installed Watch build.

## Implemented behavior

- Deterministic UTF-8 snapshot strictly below 16,384 bytes. Maximum five asks, eight agents, eight tasks, three questions/ask, five options/question. Code-point text truncation; identifiers are never truncated. Lower-priority rows are pruned if needed. Counts still describe the full active workdesk. Secret questions omit their content and stay on Mac. No keys, room credentials or full threads reach the snapshot.
- Active Mac/workdesk scope is embedded in each command; an old queued command cannot follow a later selection. Fresh requests are looked up again before execution. Questions use stable option indices mapped back to the full labels; multi-question, multi-select and dictated other answers are supported. The actual protocol uses `via: "voice"`, not the blueprint's nonexistent `"dictated"` value.
- Standard tap-eligible approvals call the real `allowByTap`. Any `risk !== null`, including future/unknown values, or missing tap eligibility goes only to `pingPhone`; no Watch code calls Face ID or approval for those requests. Deny remains available. Local notification carries existing `feynest.roomId`/`terminalId` routing data plus request ID; tapping opens the request's chat. The person then uses the existing iPhone Allow/Face ID control. Notification permission denial is an explicit Watch error, never an allow fallback.
- `say`, `stop`, `createTask`, `startTask`, and Companion talk/mute/end use the current real method signatures. Manager dispatch requires a chat-capable manager. Stop requires a currently running thread; Start requires a current Next task. Task inventory loads on active scope/connectivity changes.
- Changes publish at roughly one second, with a 30-second heartbeat and clean subscription disposal. Voice captions are capped at 160 code points. Native Watch input uses SwiftUI TextField's system keyboard/dictation, not a separate recording service.
- Native WCSession caches the latest context, accepts interactive commands and restricted queued user-info commands, and ACKs after JS routing. Interactive expiry is 60 seconds; only say/createTask/question answers may queue for five minutes. Approvals, Stop and voice controls never use the Watch's offline queue. Expired or changed requests fail closed.
- Native persistent claim-before-dispatch ledger plus JS in-flight coalescing prevents automatic duplicate execution. If the process dies after claiming, the outcome is uncertain and is **not retried**; Watch asks the person to check iPhone. This deliberately favors avoiding duplicate actions over guaranteed execution. A send ACK means sent to the existing link, not confirmed Mac completion.
- Watch UI: paged Radar / Agents / Tasks, Needs You detail, native dictation, explicit Stop confirmation, Companion remote with captions, Double Tap primary action. Quiet opaque monochrome surfaces; amber only for genuine Needs You/staleness; no sparkle symbols.
- Complications: circular, corner and rectangular/Smart Stack. Shared local Watch App Group cache, privacy-sensitive output, explicit 90-second stale timeline entry. **App Groups do not sync between phone and Watch**; WCSession transfers snapshots, then Watch writes its own group cache for its widgets.
- ActivityKit helper starts after 15 seconds working or immediately for Needs You, ends at all-clear, and returns `not-configured` or `foreground-required` explicitly. Starting requires foreground iPhone and configured/authorized Live Activities. iOS Widget source provides Lock Screen, Dynamic Island and supplemental small/Watch Smart Stack family. System scheduling controls actual Widget/Smart Stack delivery; there is no latency guarantee.

## Source membership (do not glob all Swift files into one target)

| Target | Sources |
|---|---|
| iPhone Expo pod `FeynestWatch` | `ios/FeynestWatchModule.swift`, `ios/FeynestRadarAttributes.swift` |
| Watch app, watchOS **11.0+** | `targets/watch/FeynestWatchApp.swift`, `WatchSessionStore.swift`, `SharedModels.swift`, `RadarHomeView.swift`, `AgentsListView.swift`, `TasksPulseView.swift`, `CompanionRemoteView.swift` |
| Watch Widget extension, watchOS **11.0+** | `targets/watch/FeynestWatchComplications.swift`, `SharedModels.swift` |
| iOS Widget extension, iOS **18.0+** | `targets/watch/FeynestLiveActivity.swift` plus `modules/feynest-watch/ios/FeynestRadarAttributes.swift` **only**, not the WCSession/Expo module source |

The phone pod remains iOS 16.4+. iOS 18 is the supplemental Watch Live Activity widget minimum; watchOS 11 is required for the Double Tap API. The widget and Watch app have separate `@main` entry points.

## Exact three-line Phase 1C wiring

1. `_layout.tsx`: import `startWatchBridge` from `../watch`; add `useEffect(() => { let disposed = false; let stop: (() => void) | undefined; void startWatchBridge(console.warn).then(s => { if (disposed) s(); else stop = s; }).catch(console.warn); return () => { disposed = true; stop?.(); }; }, []);` alongside existing phone lifecycle effects.
2. Local Expo config plugin: create/embed the Watch app and Watch/iOS widget extension targets with the membership table above; set Watch `WKCompanionAppBundleIdentifier=com.feynest.mobile`, `WKApplication=true`, `WKRunsIndependentlyOfCompanionApp=false`, URL scheme `feynest-watch`, Widget `NSExtensionPointIdentifier=com.apple.widgetkit-extension`, shared `group.com.feynest.mobile` entitlement on phone/Watch/widgets, and phone `NSSupportsLiveActivities=true`; add the plugin to Expo config.
3. Signing/build: have the plugin declare **in Expo app config**, not `eas.json`, `extra.eas.build.experimental.ios.appExtensions` entries `{targetName:"FeynestWatch",bundleIdentifier:"com.feynest.mobile.watchkitapp"}`, `{targetName:"FeynestWatchWidgets",bundleIdentifier:"com.feynest.mobile.watchkitapp.widgets"}`, `{targetName:"FeynestLiveActivity",bundleIdentifier:"com.feynest.mobile.widgets"}` (each with App Group entitlement), keep `eas.json` production/preview build profiles and team `D8AXZ593ZM` credentials, then native prebuild/build and paired iPhone/Watch QA.

Expo places the extension declaration in app config, as confirmed in its [app-extension documentation](https://docs.expo.dev/build-reference/app-extensions/); adding this key directly to `eas.json` would be incorrect. Verify the bundle IDs against the final phone applicationIdentifier before provisioning. This task intentionally does not edit `_layout.tsx`, plugins, Expo config or `eas.json`.

## Verification

- `pnpm --dir mobile/app typecheck` passed.
- `npx tsx --test tests/mobile-watch.test.ts`: 17/17 passed (unpiped).
- All Swift files parsed with `xcrun swiftc -parse`.
- Watch app sources and complication target separately SDK-typechecked against WatchSimulator26.2 using `arm64-apple-watchos11.0-simulator`.
- iPhone transport/ActivityKit helper and shared attributes SDK-typechecked against iPhoneSimulator26.2 using `arm64-apple-ios16.4-simulator`.
- iOS Live Activity widget separately SDK-typechecked at iOS 18.0.
- Expo autolinking resolved `FeynestWatchModule` / pod `FeynestWatch`.

Expo-specific module declarations are syntax checked; `canImport(ExpoModulesCore)` excludes that block during standalone SDK checks because no prebuilt ExpoModulesCore/Pods framework exists here. A native prebuild is still needed to typecheck/link that block with real Expo. No paired-simulator launch, device WCSession transfer, biometric handoff, native dictation, widget timeline presentation, signing or TestFlight install has been claimed. These are Phase 1C integration checks. Apple's WatchConnectivity sample specifically calls for physical paired-device verification.

## Every created file

- `mobile/app/src/watch/watchSnapshot.ts`
- `mobile/app/src/watch/watchBridge.ts`
- `mobile/app/src/watch/index.ts`
- `mobile/app/modules/feynest-watch/package.json`
- `mobile/app/modules/feynest-watch/expo-module.config.json`
- `mobile/app/modules/feynest-watch/index.ts`
- `mobile/app/modules/feynest-watch/ios/FeynestWatch.podspec`
- `mobile/app/modules/feynest-watch/ios/FeynestWatchModule.swift`
- `mobile/app/modules/feynest-watch/ios/FeynestRadarAttributes.swift`
- `mobile/app/modules/feynest-watch/README.md`
- `mobile/app/targets/watch/FeynestWatchApp.swift`
- `mobile/app/targets/watch/WatchSessionStore.swift`
- `mobile/app/targets/watch/RadarHomeView.swift`
- `mobile/app/targets/watch/AgentsListView.swift`
- `mobile/app/targets/watch/TasksPulseView.swift`
- `mobile/app/targets/watch/CompanionRemoteView.swift`
- `mobile/app/targets/watch/FeynestWatchComplications.swift`
- `mobile/app/targets/watch/SharedModels.swift`
- `mobile/app/targets/watch/FeynestLiveActivity.swift`
- `tests/mobile-watch.test.ts`

References: [Apple WatchConnectivity sample](https://developer.apple.com/documentation/watchconnectivity/transferring-data-with-watch-connectivity), [interactive reply delegate](https://developer.apple.com/documentation/watchconnectivity/wcsessiondelegate/session(_:didreceivemessage:replyhandler:)), [Activity request](https://developer.apple.com/documentation/activitykit/activity/request(attributes:content:pushtype:)).
