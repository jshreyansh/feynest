# Smooth transitions and living rest

## Causes
1. Speaking arm IK switched fully on/off in one frame: a 23-34 cm hand jump at the start of speech.
2. Interrupted transitions reset clips and restarted a 0.35 s crossfade; clip weights reached 1.667.
3. Repeating a gesture faded a clip into itself; weights fell to 0.076, exposing the T-pose (51-62 cm hand jump).
4. The idle loop hitched every 2.3 s at its seam, and the second idle was almost motionless.
5. Speaking playback speed followed syllable loudness; head offset, expression and foot support switched without easing.

No remounts or repeated state pushes were found in the React/native host. Quick real phase changes exposed causes 1-2.

## Changes
- `companion-rig.js`: one interruptible spring blend for all clips; loops never restart; repeat gestures use a second action; 0.5 s hold across pauses in speech.
- `calm-arms.js`: soft-edged arm limits weighted by the speech blend; lower talking hands.
- `idle-life.js`, `motion.js` (new): breathing, weight shifts with planted feet, head/hand drift, listening nods. Off under Reduce Motion.
- `convert-mocap.mjs`: new idle cuts, speed-matched loops, smoothing, heading toward viewer, 60 Hz wave/dances.

## Results (60 fps, worst hand movement in one frame, across three models)
| Scenario | Before | After |
|---|---|---|
| idle, listening, thinking, speaking, back | 26.5-33.5 cm | 0.37-0.46 cm |
| rapid state flips | 26.6-33.6 cm | 0.36-0.49 cm |
| gestures, repeated and interrupted | 53.6-62.4 cm | 4.4-5.3 cm (the captured wave) |

Reproduce: `node scripts/visual-v5.mjs --out DIR --model her|her2|him [--video]`.

## Limits
- Measured in desktop Chrome with a fixed 60 fps clock, not on an iPhone.
- After a fast spin, long hair still crosses the face briefly. Hair physics is unchanged and the previous bundle does the same.
