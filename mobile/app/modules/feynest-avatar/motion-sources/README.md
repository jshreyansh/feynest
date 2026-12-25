# Captured motion provenance · Build #24

Production builds run `scripts/convert-mocap.mjs`, with the legacy `make-animations.mjs` command delegating to the same compiler. All 17 shipping clips derive from actual CMU optical body motion capture. They are capture-based edits, not newly recorded bespoke performances.

Sources: [CMU Graphics Lab](https://mocap.cs.cmu.edu/), [capture process](https://mocap.cs.cmu.edu/info.php), [Bruce Hahne's MotionBuilder-friendly BVH conversion](https://sites.google.com/a/cgspeed.com/cgspeed/motion-capture/cmu-bvh-conversion), [BVH mirror](https://github.com/una-dinosauria/cmu-mocap). The conversion's full original documentation and usage grant are preserved in `cmu/READMEFIRST.txt`. Source BVHs are gzip-compressed with deterministic headers; `cmu/sources.json` pins their uncompressed SHA-256. No bulk crawling was performed.

CMU permits use in commercially sold products, but not resale of the motion data directly, including converted clips. Hahne adds no restrictions to his BVH conversion. These assets are **not CC0 or MIT**. Include them as companion animation resources, not as a separately sold motion library.

The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.

| Runtime clips | Original capture | Editorial use |
|---|---|---|
| idle | 18_08 | 4.2–8.6s, quiet attentive standing |
| idle_b | 111_28, Standing still | 1–2.9s, second quiet stance |
| listening | 18_08, Conversation/explain with hand gestures, subject A | Quieter participant, attentive standing |
| working | 18_08 | Quiet standing hand/shoulder movement; tiny authored downward gaze |
| speaking, speaking_b | 19_08, Conversation/explain with hand gestures, subject B | Two 4.5s cuts (10–14.5s and 3.3–7.8s), with authored two-bone arm IK restricting hands to a calm front waist/lower-chest envelope |
| confirming, nod | 111_28 | Captured standing plus **authored double-nod** |
| wave | 141_16, Wave hello | Captured greeting |
| spin | 69_16, Turn in place | Captured stepping turn, sped up 1.6x; residual yaw adjusted to complete 360 degrees |
| dance | 60_01, Salsa | 0.8–5.8s; 5s grounded salsa phrase |
| dance_2 | 93_03, Charleston | 0.2–3.6s at 0.68x; 5s phrase, leg rotation amplitude reduced to 65% for skirt clearance |
| dance_3 | 55_02, Lambada | 0.5–5.5s; 5s contrasting sway-step phrase |
| bow | 111_02, Bow | Captured bow |
| celebrate | 13_10, Jump up to grab/reach/tiptoe | Upward two-arm reach, repurposed as celebration; **not a captured cheer** |
| shrug | 111_25, Shrug | Captured shrug |
| think | 19_08 | Conversational hands-near-face emphasis at 0.7x playback, repurposed as a thinking gesture |

`manifest.json` is the authoritative record of exact cut times, playback speed, output checksums, removed horizontal drift and spin correction. Output is sampled at 30 Hz, or 60 Hz for the fast wave and dances, and interpolated by the runtime at display frame rate. World-space rest rotation correction uses Hahne's calibration frame, collapses CMU helper joints and exports normalized VRM humanoid rotations. The calibration T-pose is never included in playback.

## What is authored

Looping cuts are closed over the capture that precedes their first frame, so pose and speed both match at the seam. Loops and gestures get light Gaussian smoothing to remove capture tremor. Standing and speaking cuts have large hip/neck/head excursions reduced toward the cut's own average, and their average heading turned toward the viewer, because the performers faced each other and not a camera. Weight shifts, breathing, head/hand drift and listening nods at rest are procedural (`web-src/idle-life.js`), **not captured**.

CMU explicitly says its finger/thumb joints are placeholders, not captured motion. We discard them and add 30 soft curved finger-joint tracks to every clip, with a gentler open curl during the wave. These are relaxed hand shapes, **not captured finger articulation**. Body proportions differ, so hand-to-face contact is approximate and requires review on final character rigs.

We remove linear horizontal travel and softly bound pelvis x/z to ±2.5cm in the exported clips. Runtime additionally bounds local root travel for model scale and places the lowest support ankle at the measured standing ankle clearance above the floor. This retains relative foot lifting and captured leg rhythm; it is not a full foot-lock solver. Speaking cuts retain captured torso/head timing, with authored two-bone IK editing arm amplitude and relaxed wrist rotations. State-loop end seams blend into their start pose over the final 0.4 seconds. These are smooth seams, not foot-lock IK. Narrow shoes, long coats and skirts still require per-character clearance review, especially during dance and turns. The three final Build #23 models were used for Build #24 visual review. The seated `74_12` thinker and high-leg ballet `05_11` takes were rejected in visual review and are not shipped.

## Alternatives inspected

[Shapeweld's actual library URL](https://shapeweld.com/tools/vrm-animations) offers 30 clips. Its [terms, section 7](https://shapeweld.com/terms) permit commercial/noncommercial projects and forbid resale as clips. Its public page does not identify which performances are optical capture; therefore none is presented or bundled here as verified optical mocap. No Mixamo or AIST++ files are used. AIST++ was excluded because permissive annotation terms do not resolve underlying dance-video commercial permissions.
