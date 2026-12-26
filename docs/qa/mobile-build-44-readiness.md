# iPhone Build 44 (1.0.0): readiness

26 Dec 2026, branch `feat/mobile-build-44`, on top of `7ca2a453` (1.0.0-ota10).

**Code: Go. Building today: No-Go until two things are done:**

1. **Free disk space.** The Mac has about 5 GB free. A local archive needs far more (allow about 20 GB, an estimate).
2. **Build with the ignore rule lifted** (below). Without that, Build 44 gets a runtime that updates sent from the main checkout never match, and phones silently miss them.

Then try the calls below on a real iPhone through TestFlight before App Store review.

## Runtime

| Tree, with `FEYNEST_DISABLE_META_DAT=1` | Runtime |
| --- | --- |
| Build 43 (its archive, and main today) | `350d3d904bc1f075c3ca2f881d825a3c762ff727` |
| **Build 44, Meta `Frameworks/` folder present** | **`4fb4937164292aa67df1e189999f8037b6140d5e`** |
| Build 44, folder absent (a fresh worktree, or what EAS copies now) | `3d17ccc0392ecadf452f0a79e8e0be127120bc39` |
| Build 44, `FEYNEST_DISABLE_META_DAT` forgotten | `293329b86effaff813be8d3c8d2c3324d6a4fbe7` |

The fingerprint hashes `modules/feynest-glasses/ios/`, including the SDK folder that git ignores, even though the SDK isn't linked. The ignore rule arrived in `39f33f1f`, after Build 43, so EAS no longer copies that folder. Checked with eas-cli's own copy function: `3d17…` with the rule, `4fb4…` without it.

After Build 44, an update reaches Build 43 or Build 44, not both. ota10 is inside Build 44 already.

## What changed

Only `CallKitBridge.swift`, from `mobile-build-44-callkit.patch`: a second call no longer replaces the active one when it rings, and declining it no longer stops the first call's sound.

The real file was compiled and driven through its CallKit callbacks on this Mac, with a stand-in audio engine:

- Second call declined, End & Accept in either order, a lone call declined, two calls ringing, a provider reset, and 2,000 concurrent calls into the lock all behave. The old file fails five of these checks.
- Not provable here: what iOS reports after a real incoming call, and real audio. macOS refuses calls from an unsigned test program.

The JavaScript side matches: event names, payloads and optional methods line up, and `PhoneLine` treats a second call's end as "other ended". Its audio revival stays as a safety net.

Older edge cases, unchanged and not blocking:

- Talk pressed while an agent's call is still ringing adopts that call's id instead of placing a new call.
- `onIncomingCall` is sent just before the call is reported to iOS, so a very fast automatic decline could arrive too early.

## Checks

| Check | Result |
| --- | --- |
| Mobile `tsc --noEmit`; root, Electron and headless typechecks | Pass |
| Mobile, relay VoIP and multi-device tests | 406 of 406 pass |
| Whole suite plus every mobile test (381 files) | 4,053 pass, 0 fail, 35 marked todo, 3 skipped (need a built bridge) |
| Avatar module tests | 17 of 17 pass |
| Voice Swift typecheck, device and simulator SDKs | Pass |
| All module and watch Swift, syntax only | Pass |
| Expo prebuild in a scratch copy | Pass, four targets |
| Full Xcode compile and archive | **Not run** (disk space) |

Cloud sessions, Away summary, Pull-on-wake, Always-on Host, chat and voice are covered by automated tests, not by hand on a phone. All other native inputs match Build 43's fingerprint.

`bridge-connector.test.ts` fails when run inside a Feynest terminal, because it inherits that terminal's `FEYNEST_*` variables. It passes 9 of 9 without them.

## App Store settings

- Version 1.0.0, `com.feynest.mobile`. EAS's remote build number is 43, so the next is 44.
- Camera, microphone, speech, photos, Face ID and Siri descriptions are present. Encryption is declared exempt.
- Background modes: audio, remote-notification, voip. No Meta keys or entitlements with the flag set.
- Privacy manifests exist for all four targets. The app's lists no collected data, so check that this and the App Store privacy answers fit push tokens and voice sent to OpenAI or Meta.
- The icon is 1024 x 1024 with no alpha. No sparkle icons found.
- `updates.ts` says ota10 (number 69), which is the JavaScript Build 44 embeds.

## Commands, once approved

From the main checkout, after this branch is merged there:

```sh
cd /Users/openclaw/tacit
# Lift the ignore rule for this build only
sed -i '' '/feynest-glasses\/ios\/Frameworks\//d' .gitignore
cd mobile/app
export FEYNEST_DISABLE_META_DAT=1
# Must print 4fb4937164292aa67df1e189999f8037b6140d5e
npx expo-updates runtimeversion:resolve --platform ios | grep -o '"runtimeVersion":"[^"]*"'
npx eas-cli build --local --platform ios --profile production --output ./feynest-44.ipa
# Put the rule back, so the SDK can't be committed
git -C /Users/openclaw/tacit restore .gitignore
# Must print the same 4fb4... runtime
unzip -p feynest-44.ipa 'Payload/*.app/EXUpdates.bundle/fingerprint'; echo
```

Only if both match:

```sh
npx eas-cli submit --platform ios --profile production --path ./feynest-44.ipa
```

That uploads to App Store Connect and TestFlight. Sending 1.0.0 for review is a separate step there.

Don't use a cloud `eas build` (without `--local`): the EAS production environment has no variables, so the Meta flag would be off.

## On a phone, before review

1. During a voice call, have a second call ring and decline it: the first keeps its sound and microphone.
2. Repeat with End & Accept.
3. Answer from the Lock Screen with the app closed, then mute and hang up from there.
4. Start a call with Siri.
