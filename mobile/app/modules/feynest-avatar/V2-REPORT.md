## Follow-up visual polish

Spotlight now uses view-normal falloff (power 2.8), plus a smooth radial head/shoulder halo with no rectangular boundary. Full camera maps the anatomical span from hair to upper knees onto approximately 12–88% of the viewport, with temporary extra space during gestures, including a wider envelope for the double-handed celebrate pose. Half maps hair to mid-chest onto 12–52%, with a soft lower fade for the transcript zone. Resting crown height is cached so raised hands do not permanently shift framing after a gesture.

The visual harness now captures full at 390×844, half at 390×490, and portraits at 512×512. Portraits and all gesture evidence are regenerated from the updated scene. Production resources rebuilt; four Node tests passed. No Swift changes in this follow-up.

---

# Companion V2 native handoff

Implemented the owned native/runtime upgrade; no commit, publication, or mobile/src changes. Shared index.ts and voice bridge.ts were preserved.

## Behavior

Obsidian gradient studio, low-opacity geometric spotlight approximation (not volumetric ray marching), floor pool, dust Points, silver rim/warm fill, and restrained camera roll. Reduced Motion freezes ambient effects and procedural sway. Camera targets damp across full/half and resize; first-ready waits for nonzero viewport and a rendered frame. Portrait-only framing is used by the capture tool.

Thirteen original CC0 VRMA clips now use 97 quaternion samples each, including legs for dance. Eight one-shot gestures crossfade in over .22s and back over .32s, retaining expression, gaze, audio, and spring updates. State changes during a gesture update the return state. Speaking gains audio-modulated forearm movement and stronger mouth articulation. Production artwork remains the supplied VRoid samples; these changes do not turn the samples into final commissioned character art.

The native voice output event adds visemes computed from five windowed Goertzel bands plus zero-crossing ratio. Silence returns zero. This is a formant heuristic, not a trained phoneme classifier or linguistically validated lip-sync. Existing level/playing fields remain. Native viseme delivery coalesces with the ~30 Hz audio bridge. All visual/audio-analysis processing is local.

Cache verification memo uses companion/hash/size/modification time, invalidated on write/clear. The filename-based /var pruning correction remains intact. The initial handshake watchdog retries once at 8 seconds, then emits a useful error. Transient command failures do not replace an already-ready model with fatal error UI.

## Checks

- npm ci, npm run build: pass. Vite emits its expected >500 KB local chunk advisory.
- Four Node tests pass: compatibility/native bridge, production resources, all thirteen animation quaternion normalization/finite values and sample times.
- Swift parse: all avatar Swift files plus both changed voice Swift files pass.
- Actual arm64 iOS simulator SDK typecheck: AvatarAssetStore + AvatarSchemeHandler pass.
- check-swift.mjs full Expo check attempted: BLOCKED, prior /private/tmp prebuilt Pods was removed; ExpoModulesCore and React module map are unavailable. Full module compilation still needs the integrated native build. No mocked typecheck substituted.
- Real AssetStoreCheck passes host policy, concurrent download/progress, digest verification, corrupt cache, wrong hash, clearCache, and /var symlink preservation/pruning.
- Standalone extracted spectral analyzer passes silence and synthetic-tone finite 0…1 weight assertions. This does not validate voice accuracy.
- Headless Chrome rendered Her/Him full + half, all eight gestures, speaking visemes, and 512×512 portraits with no page errors. Browser transport adapts feynest-asset to intercepted HTTPS only for testing; production custom-scheme code is unchanged. No physical iPhone frame-rate/thermal certification was performed.

## Evidence

Directory: /Users/openclaw/.gemini/antigravity-cli/brain/e718889f-2597-4995-ac4f-eae374ece25c/scratch/vrm-v2-evidence/

her-full.png, her-half.png, him-full.png, him-half.png, wave.png, spin.png, dance.png, nod.png, bow.png, celebrate.png, shrug.png, think.png, speaking.png, her-portrait.png, him-portrait.png, browser-results.json.

Portraits overwritten at mobile/app/assets/companions/her-portrait.png and him-portrait.png. They are actual WebGL scene captures, not generated illustrations.

## Changed files

Within mobile/app/modules/feynest-avatar/:

- web-src/runtime.js
- web-src/companion-rig.js
- scripts/make-animations.mjs
- scripts/build-runtime.mjs
- scripts/visual-v2.mjs
- ios/AvatarAssetStore.swift
- ios/AvatarSchemeHandler.swift
- ios/FeynestAvatarView.swift
- ios/FeynestAvatarModule.swift
- package.json
- test/entrypoint.test.mjs
- test/animations.test.mjs
- README.md
- THIRD_PARTY_NOTICES.md
- V2-REPORT.md
- web-src/animations/bow.vrma
- web-src/animations/celebrate.vrma
- web-src/animations/confirming.vrma
- web-src/animations/dance.vrma
- web-src/animations/idle.vrma
- web-src/animations/listening.vrma
- web-src/animations/nod.vrma
- web-src/animations/shrug.vrma
- web-src/animations/speaking.vrma
- web-src/animations/spin.vrma
- web-src/animations/think.vrma
- web-src/animations/wave.vrma
- web-src/animations/working.vrma
- ios/Resources/animations/bow.vrma
- ios/Resources/animations/celebrate.vrma
- ios/Resources/animations/confirming.vrma
- ios/Resources/animations/dance.vrma
- ios/Resources/animations/idle.vrma
- ios/Resources/animations/listening.vrma
- ios/Resources/animations/nod.vrma
- ios/Resources/animations/shrug.vrma
- ios/Resources/animations/speaking.vrma
- ios/Resources/animations/spin.vrma
- ios/Resources/animations/think.vrma
- ios/Resources/animations/wave.vrma
- ios/Resources/animations/working.vrma
- ios/Resources/assets/index-DSqhgoU7.css
- ios/Resources/assets/index-BhY-HnWG.js
- ios/Resources/index.html

Outside that directory, only:

- mobile/app/modules/feynest-voice/ios/VoiceEngine.swift
- mobile/app/modules/feynest-voice/ios/FeynestVoiceModule.swift
- mobile/app/assets/companions/her-portrait.png
- mobile/app/assets/companions/him-portrait.png

Hashed built JS assets replace the previous bundle filename. node_modules and test/.work are removed after verification as requested; npm ci recreates tooling for future builds.
