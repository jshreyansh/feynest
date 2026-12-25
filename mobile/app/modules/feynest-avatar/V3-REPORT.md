# Build #23 · Avatar module handoff

Implemented inside `mobile/app/modules/feynest-avatar/`. No `mobile/app/src/**`, `updates.ts`, voice module, portrait assets, commits or publishing changed by this task.

## Result

- Native store/view accept bounded ASCII lowercase slugs equivalent to `^[a-z][a-z0-9_-]{0,31}$`. TypeScript adds `her2`; the orb remains a UI/JS companion. Cached names split at the fixed hash suffix, so hyphens work. Pruning compares exact IDs: updating `her` preserves `her-alt`. HTTPS/redirect host policy, full SHA-256, exact size, 100 MiB limit, symlink and path protections remain enforced.
- 15 capture-based VRMA clips replace the procedural body library: five states, eight gestures, `idle_b`, `speaking_b`. Every clip has 30 authored curled finger-joint tracks plus captured pelvis translation. Idle/speaking alternate after 8–13 seconds with 0.65s fades. Existing state/gesture fades, gaze, blinking, visemes, spring physics and pause behavior remain. Broad sine-wave body/forearm layers are removed; only tiny respiration/attention corrections remain. Speaking playback follows audio energy gently.
- Studio preserves authored material colors, supplies a PMREM studio environment to PBR materials and keeps warm key/fill plus cool rim. MToon and MeshStandardMaterial paths are both exercised. Rest-pose crown, head, chest, hips and feet determine framing relative to model height. Rest framing stays intimate; speaking and gestures reserve extra horizontal hand room. The candidate becomes the active rig before its first camera snap, avoiding a wrong state crop on model replacement.
- Embedded runtime totals **2,238,150 bytes** with 15 animations and **zero VRM models**.

## Motion sources and rights

Original performances: [CMU Graphics Lab](https://mocap.cs.cmu.edu/), optical capture described in [CMU Info](https://mocap.cs.cmu.edu/info.php). Downloaded specific BVHs from [una-dinosauria/cmu-mocap](https://github.com/una-dinosauria/cmu-mocap), Bruce Hahne's conversion. Original conversion notes and usage grant are preserved in `motion-sources/cmu/READMEFIRST.txt`; raw source hashes and output hashes are pinned in `sources.json` and `manifest.json`.

Commercial-product use is permitted; **do not resell the data as animation clips**. Hahne adds no restrictions to his conversion. These clips are **not CC0**. Attribution is in the built JS banner and `THIRD_PARTY_NOTICES.md`.

| Clip | CMU capture | Source interval | Playback |
|---|---|---|---|
| idle | 111_28 | 6.4–8.7s | 1× |
| idle_b | 111_28 | 0.6–2.9s | 1× |
| listening | 18_08 | 3–8.8s | 1× |
| working | 18_08 | 3.2–7.7s | 1× |
| speaking | 19_08 | 9.9–13.6s | 1× |
| speaking_b | 19_08 | 0.6–2.2s | 1× |
| confirming | 111_28 | 0.6–2.9s | 1× |
| wave | 141_16 | 0.22–2.47s | 1× |
| spin | 69_16 | 0.25–7.2s | 1.6× |
| dance | 141_12 | 0.6–4.1s | 1× |
| nod | 111_28 | 0.6–2.9s | 1× |
| bow | 111_02 | 0.22–3.5s | 1× |
| celebrate | 13_10 | 0.45–2.4s | 1× |
| shrug | 111_25 | 0.22–2.4s | 1× |
| think | 19_08 | 0.6–2.2s | 0.7× |

Edits are explicit: CMU does not capture fingers, so hand curls are authored. Nod/confirming add an authored double-nod over captured standing. Spin is a recorded stepping turn with about 0.52 radians of terminal yaw correction to finish 360°. Celebrate repurposes a recorded upward reach; think repurposes recorded hands-near-face conversation. Horizontal travel is recentered and loop seams blend for 0.4s. This is a **capture-based edited library**, not 15 bespoke raw performances or captured finger articulation. There is no foot-lock IK or garment collision solve; final wardrobe clearance still needs review.

[Shapeweld's library](https://shapeweld.com/tools/vrm-animations) and [commercial-use terms](https://shapeweld.com/terms) were inspected. Its public page does not establish optical capture provenance; none of its clips is bundled or mislabeled as optical capture. No Mixamo data is used.

## Verification

- `npm ci` and `npm run build`: passed. Vite emits its existing large-chunk advisory for the local embedded bundle.
- `node --test test/*.test.mjs`: **5/5 passed**. Checks finite normalized rotations, real root translation, 30 finger tracks, sample times, loop closure, pinned BVH/output hashes, old-binary compatibility and all 15 bundled resources without model payloads.
- `AssetStoreCheck.swift`: **all 8 groups passed**, including actual URLSession downloads/concurrent listeners, hashes, corrupt-cache rejection, wrong-digest rejection, clearCache, her2/hyphenated file verification and `/var` pruning with `her-alt` preserved.
- Real iOS simulator SDK typecheck passed for `AvatarAssetStore.swift` and `AvatarSchemeHandler.swift`; `swiftc -parse ios/*.swift` passed. Full Expo view typechecking was not rerun: no prepared ExpoModulesCore frameworks were available for `check-swift.mjs`.
- Chrome: **94** pose/framing captures across both sample rigs, every state/gesture/alternate, return to base, gesture interruption and pause/resume. Additional **18** focused framing/speaking captures verify final wider speech framing and wrist clearance; **12** focused framing/think captures verify the final hands-near-face cut. Runtime errors: zero on completed passes. An intermediate check overlapped resource rebuilding and saw missing files; checks were rerun after build completion and passed.
- Height fixtures: 1.55 m MToon and 1.90 m PBR, full/half/portrait. PBR fixture reports 124 MeshStandardMaterial uses and no MToon materials.

Evidence directory: `/Users/openclaw/.gemini/antigravity-cli/brain/e718889f-2597-4995-ac4f-eae374ece25c/scratch/vrm-v3-mocap-evidence/`.

Start with `her-motion-contact-sheet.jpg`, `him-motion-contact-sheet.jpg`, `framing-contact-sheet.jpg`, `browser-results.json`, `browser-speaking-results.json`, `browser-think-results.json`. Per-gesture files: `<her|him>-<gesture>-<1|2|3>.png`; per-state equivalents and `idle_b`/`speaking_b` captures are included. Half: 390×490; full: 390×844; portraits: 512×512, evidence only.

The final VRoid Hub women and Avaturn man were not available locally; the UI manifest still references old samples at inspection time. Existing HairSample rigs and explicitly synthetic height/PBR fixtures were tested. **Final-model visual approval and physical-iPhone 60fps/thermal testing remain integration checks.** Chrome captures do not establish device performance.

## Files changed

- `index.ts`; `ios/AvatarAssetStore.swift`, `ios/FeynestAvatarView.swift`, `ios/AvatarSchemeHandler.swift`.
- `web-src/runtime.js`, `web-src/companion-rig.js`; all 15 named `web-src/animations/*.vrma` above.
- `scripts/build-runtime.mjs`, `scripts/convert-mocap.mjs`, `scripts/make-animations.mjs` (compatibility entrypoint now calls capture compiler), `scripts/inspect-mocap.mjs`, `scripts/visual-v3.mjs`; `vite.config.js`.
- `motion-sources/README.md`, `manifest.json`, `cmu/sources.json`, `cmu/READMEFIRST.txt`, nine source `.bvh.gz` files identified by the table.
- `test/animations.test.mjs`, `test/entrypoint.test.mjs`, `test/AssetStoreCheck.swift`.
- `README.md`, `THIRD_PARTY_NOTICES.md`, this `V3-REPORT.md`.
- Regenerated `ios/Resources/index.html`, `assets/index-Cx4DyfmP.js`, `assets/index-DSqhgoU7.css`, all 15 `animations/*.vrma`; superseded hashed JS removed by the build.

Hygiene: module `node_modules` and `test/.work` removed after verification. Reproduce with `npm ci`, `npm run build`, `npm test`; visual harness accepts `--speaking-only` or `--think-only` for focused passes.
