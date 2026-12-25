# Build #24 avatar handoff

Implemented and verified only inside `mobile/app/modules/feynest-avatar/`, with evidence written to the requested scratch directory. No app UI, portrait assets, `updates.ts`, commits, uploads or publishing were performed.

## Result

- Full studio camera has one state-independent distance and center. Speaking, gestures and idle never request a different crop. Resize/framing changes still damp smoothly. Pool is fixed at the measured feet height, with a subtle radial grounding ring.
- Captured root travel is softly bounded to ±2.5cm in exported clips and scaled/bounded again at runtime. A support-ankle correction keeps the lowest support foot near its measured standing clearance; relative foot lifting remains. This is not full foot-lock IK.
- Both 4.5s speaking loops retain CMU conversational torso/head timing, with authored two-bone IK restricting hand travel to the front waist/lower-chest zone. Arm lengths are preserved. A runtime anatomical guard handles differing proportions. Six sequential frames per loop on each final model show calm, lowered hand phrasing.
- `triggerGesture("dance")` cycles salsa → Charleston → lambada → salsa. Public gesture names and TypeScript contract remain unchanged; native resource allowlist includes both additional files.
- Hair initializes only after VRM0 rotation, initial pose and world-matrix update. Reset plus stationary warm-settle avoids old-orientation Verlet tails. Identical bone/child simulations are deduplicated while collider memberships are retained. Her-minimal had 139 redundant joints; eight ultra-floppy hair joints receive a gentle stiffness/drag floor. Hair-only neck/chest/clavicle colliders preserve other spring settings. No central neck/chest piercing was visible in the sampled portrait, idle, speaking, wave, spin or three dance sequences. The model's authored front side locks remain.

## Capture provenance and licensing

All shipped capture sources are CMU Graphics Lab optical body mocap, through Bruce Hahne's BVH conversion and the [una-dinosauria mirror](https://github.com/una-dinosauria/cmu-mocap). The retained `motion-sources/cmu/READMEFIRST.txt` records the commercial-project usage grant. These are not CC0 assets; current CMU terms permit incorporation into commercial products, not standalone resale of motion data. Attribution is retained in `THIRD_PARTY_NOTICES.md`. No AIST++, Mixamo or unverified motion assets were introduced.

| Clip | Capture | Cut / edit |
|---|---|---|
| speaking | 19_08 conversation | 10–14.5s; authored calm-arm IK |
| speaking_b | 19_08 conversation | 3.3–7.8s; alternate calm-arm IK |
| dance | 60_01 salsa | 0.8–5.8s; 5s phrase |
| dance_2 | 93_03 Charleston | 0.2–3.6s at 0.68x; 5s phrase; leg rotation amplitude 65% for skirt clearance |
| dance_3 | 55_02 lambada | 0.5–5.5s; 5s phrase |

Finger curls are authored because CMU finger channels are placeholders. Speaking arm corrections, dance amplitude edits and stage anchoring are editorial adaptations, not unmodified optical capture. Exact source URLs, pinned input hashes, output hashes and cuts are in `motion-sources/cmu/sources.json` and `motion-sources/manifest.json`.

## Verification

- `npm ci` and `npm run build`: passed. Embedded bundle is 2,666,181 bytes, with 17 VRMA clips and no VRM model payloads.
- `node --test test/*.test.mjs`: 7/7 passed, including clip integrity/provenance, bounded roots, finger tracks, optional native imports, bundle resources, spring dedup/reset and arm IK segment lengths.
- `xcrun swiftc -parse ios/*.swift`: passed.
- Real arm64 iOS simulator SDK typecheck of `AvatarAssetStore.swift` and `AvatarSchemeHandler.swift`: passed. Full Expo view/module typecheck was not repeated because this checkout has no prebuilt ExpoModulesCore/Pods frameworks. Those view/module files were unchanged.
- `AssetStoreCheck.swift` compiled and all eight check groups passed using the actual `her-minimal.vrm` and GitHub Releases download. Includes concurrent waiters/progress, integrity failures, scoped cache serving, slug validation, clearCache and `/var` versus `/private/var` pruning. `release-assets.githubusercontent.com` remains in both production policy and test allowlist.
- Final headless Chrome run: 123 real-model captures, no runtime/page errors. Full camera and pool transforms were exactly unchanged across state/gesture comparisons; sampled pelvis x/z stayed bounded. Both speaking variants, wave, spin and all three dances were reviewed on the three supplied final models.
- Additional 12-capture floor-contact run passed on all three models. It uses a 390×1300 diagnostic viewport to expose feet and floor; the normal 390×844 knee crop intentionally keeps feet outside the frame. Initial test setup was corrected to load at its final viewport before asserting camera equality, so resize easing was not mistaken for state-driven motion.

Actual model files tested: `her-minimal.vrm`, `her-editorial.vrm`, `him-streetwear.vrm` from `scratch/build23-models/`. Headless transport substitutes HTTPS for the custom URL scheme only inside the harness; production continues to use `feynest-asset:`.

This is browser and SDK evidence, not physical-iPhone FPS/thermal certification or an installed Build #24. Spring colliders constrain chains rather than every rendered hair vertex; sampled visual checks cannot guarantee collision-free geometry in every possible pose.

## Evidence

Root: `/Users/openclaw/.gemini/antigravity-cli/brain/e718889f-2597-4995-ac4f-eae374ece25c/scratch/vrm-v4-evidence/`

- `camera-stability.jpg`: idle / speaking / wave / dance, all three models at 390×844.
- `grounding-contact-sheet.jpg`: idle / speaking / dance, all models in the tall diagnostic viewport.
- `speaking-her.jpg`, `speaking-her2.jpg`, `speaking-him.jpg`: six frames of each speaking variant.
- `dances-her.jpg`, `dances-her2.jpg`, `dances-him.jpg`: three frames of each choreography.
- `hair-her-closeups.jpg`: portrait plus moving closeups for idle, speaking, wave, spin and every dance.
- `her-portrait.png`, `her2-portrait.png`, `him-portrait.png`: fresh 512×512 originals, ready for the UI owner to copy into app assets; `portraits.jpg` is the overview.
- `browser-results.json`, `grounding-results.json`: diagnostics and assertions from the final runs.

## Files changed

- Runtime: `web-src/runtime.js`, `web-src/companion-rig.js`; new `web-src/studio-physics.js`, `web-src/calm-arms.js`.
- Motion production: `scripts/convert-mocap.mjs`, `scripts/build-runtime.mjs`; new `scripts/visual-v4.mjs`.
- Motion provenance: `motion-sources/README.md`, `motion-sources/manifest.json`, `motion-sources/cmu/sources.json`; new compressed sources `60_01.bvh.gz`, `93_03.bvh.gz`, `55_02.bvh.gz`.
- Generated animation assets: `web-src/animations/*.vrma` and mirrored `ios/Resources/animations/*.vrma` (17 clips); rebuilt `ios/Resources/index.html` and hashed JS/CSS assets.
- Native resource allowlist: `ios/AvatarSchemeHandler.swift`.
- Tests: `test/animations.test.mjs`, `test/entrypoint.test.mjs`, new `test/studio.test.mjs`; `test/AssetStoreCheck.swift` now downloads the actual production her-minimal model.
- Handoff/notices: `README.md`, `THIRD_PARTY_NOTICES.md`, this report.

After verification, module `node_modules` and `test/.work` are removed. Use `npm ci` before the next local rebuild.
