# What a working agent costs the window

`node eval/perf/working-cost.mjs` (isolated dev app, fake `claude`, two chats).
CPU % of one core, averaged over 10 s. Window = the main window's renderer.

## 4 Dec 2026, before (0.45.0 code)

| State | Window | GPU process |
|---|---|---|
| Idle | 0.2 | 0.1 |
| One chat working | 3.3 | 9.2 |
| Two chats working | 14.5 | 19.7 |
| Two working, CSS animations off | 11.6 | 7.9 |
| Two working, orbit animation off | 8.5 | 15.3 |
| Two working, both off | 0.4 | 0.6 |

The whole cost of "working" was two kinds of animation:
- the orbit around the agent's icon (`AgentOrbit`, a requestAnimationFrame loop at the display rate);
- CSS loops (working shimmer, pulse dots, the manager's breathing).

Nothing else ran. A JS profile showed the main thread 91% idle: the cost is
Chromium drawing a frame on every refresh, up to 120 Hz.

In the installed app with a large workdesk (17 terminals, blurred panels), one
working manager chat cost ~50% window + ~40% GPU + ~40% WindowServer.

## After

Changes:
- CSS loops move in steps, at about 6 to 12 changes a second (`loop-frame-rate` in `src/index.css`).
- The orbit runs at 20 fps, and stops while off screen.

| State | Window | GPU process |
|---|---|---|
| One chat working | 2.8 | 2.3 |
| Two chats working | 6.0–7.2 | 6.9–7.3 |

Tried, no gain: giving the animated elements their own compositing layer
(`will-change: transform; contain: paint`).

# What idle agents cost in memory

## 4 Dec 2026: the bridge

Every agent's Feynest tools came from its own MCP server process: the Node
bridge, which in the app is Electron running as Node. Now each agent runs the
native connector (`feynest-bridge/native/feynest-mcp.c`), which passes messages
to `/mcp`, where Feynest serves the same tools in its main process
(`feynest-bridge/src/endpoint.ts`). `FEYNEST_BRIDGE_NODE=1` brings the old one back.

| Per agent | RSS | Footprint |
|---|---|---|
| Node bridge (Electron as Node) | 85–88 MB | 32 MB |
| Native connector | 1.5 MB | 1.2 MB |

- `node eval/perf/bridge-e2e.mjs`: isolated app, 19 checks (tools, identity, refusals, prompts, memory, no orphans).
- `npx tsx eval/perf/real-cli-connector.ts claude codex opencode`: the real CLIs call a tool through it (one short model call each). All pass.

## 4 Dec 2026: sleeping agents

An idle Claude Code or Codex terminal stops its process after the time set in
Settings → Agent (20 min by default) and resumes its session when anything
reaches it. On restore they wait asleep instead of all starting. The manager,
the tile in focus, and agents with mail, a question to answer or a task under
way stay awake. One agent CLI process is 150–350 MB.

- `node eval/perf/sleep-e2e.mjs`: isolated app, 24 checks (restore asleep; wake by
  manager prompt, typing, composer, focus; prompts arrive once; idle sleep;
  manager stays awake; restart; close; no orphans).
- `npx tsx eval/perf/real-cli-wake.ts claude|codex`: a real session restored asleep
  answers a message written while it woke (2.5 s for both).

## 27 Dec 2026: canvas zoom, artifact pages, idle CPU

`node eval/perf/canvas-pan-bench.mjs` (isolated dev app, 12 fake agents, 16
artifacts; development build, so compare runs with each other only):

| | Before | After |
|---|---|---|
| Zoom, script per frame | 21.9 ms | 11.9 ms |
| Zoom, p95 frame | 66.7 ms | 35.1 ms |
| Pan, script per frame | 8 ms | 4.7 ms |
| Page processes started by zooming out and back | 56 | 2 |
| Memory settled / after zooming | 1180 / 1574 MB | 940 / 1303 MB |

Panning held about 60 fps both times. What's left of the late zoom frames is
mostly Chromium redrawing, not our script.

- Artifact pages load when near the view, up to 6 at once, and stay loaded
  through a zoom (`src/artifacts/livePages.ts`).
- The canvas root, wires and tiles no longer re-render on every viewport frame.

Idle main process with Antigravity terminals open: a sample of the installed
0.64.1 showed blocks of 80–100 ms about every 600 ms. Each read of agy's summaries
database deleted its `-wal` file, the folder watch saw that and read again,
and each read loaded the whole step log (up to 25 MB). `node:sqlite` spells the
option `readOnly`; `readonly` is ignored and opens for writing. Telemetry
service alone, six idle sessions, 20 s: 8.5% CPU and a longest block of 49 ms
before, 0.9% and 8 ms after.

## 28 Dec 2026: agents writing in long chats (the hang), T-154

`node eval/perf/chat-stress-bench.mjs [stress|tools|huge|leaks|break|soak]`: isolated
app, React's production build, a fake `claude` that writes like a model streams.
Three chats of 36 messages each; M3, 16 GB. `stress` is the gate. A small
program outside the app is timed beside each measurement: when the Mac itself
held that up for over 50 ms, limits aren't judged.

| | 0.65.0 | After |
|---|---|---|
| 3 agents writing: window CPU / slowest answer | 141% / 14.3 s | 29–38% / about 30 ms |
| + 4 browser tiles, canvas moving | 139% / 15.8 s, 9 fps | 52–59% / 26–52 ms, 60 fps |
| 150 tool calls in one turn | 18.6–25.9 s | 0.1 s |
| A reply already 120,000 letters long, growing | not measured | 33% (119% before `patchHtml`) |
| Switching workdesks while 3 write: CPU / slowest answer | 141% / 13.1 s | 64% / 0.18 s |
| Back to a workdesk with 3 long chats | 0.32–0.38 s | 0.28–0.30 s |

What it was: every piece of text went to the window by itself, up to 90 a second,
and each redrew every message of the chat, all of its folded tool calls, and
every list that watches chats. The window fell behind and answered nothing.

- Main sends chat events in groups, 10 times a second (`shared/chat-event-batch.ts`).
  Questions, permissions and a turn's end still go at once.
- Unchanged messages keep their objects (`threadMessages.ts`), a folded run
  draws only what stays in view, and a growing reply replaces only its end
  (`patchHtml.ts`).
- Groups and records overtake each other between processes, so groups are
  numbered: load a chat with `loadChat`, never `snapshot` + `hydrate`, or text
  shows twice or goes missing.

Still over the gate's limits: coming back to a workdesk with three long chats is
one pause of about 0.3 s, mostly the browser laying them out.

## 29 Dec 2026: coming back to a workdesk, T-159

`chat-stress-bench.mjs break` and `stress`, the version before (cfd035b8) and after
in turns on the same Mac (M3, 16 GB). `break` twice each, `stress` four times each.

| | Before | After |
|---|---|---|
| Back to a workdesk with 3 long chats | 282–309 ms | 80–122 ms (median 90) |
| Switching while 3 write: CPU / slowest answer | 62–65% / 163–182 ms | 41–42% / 56–59 ms |
| Same, longest script | 133–135 ms | 51–56 ms (limit 50: still just over) |
| 3 agents writing: CPU / longest gap between frames | 34–35% / 33–50 ms | 31–35% / 34–50 ms |
| + 4 browser tiles, canvas moving (steady runs) | 54–57% / 66–83 ms | 52–56% / 50–67 ms |

- Earlier messages are laid out only near the view (`content-visibility`), and a
  chat you come back to draws its last few first (`lazyMessages.ts`). A chat whose
  record is already up to date isn't loaded again.
- One of 12 returns took over 120 ms (122).
- Not judged, as the Mac itself stalled: the last `stress` step in one run before
  (7.7 s) and two after (0.4 and 0.7 s; the window read 72% and 95% there). One
  run after read 5.1% idle against a limit of 5%; the others 1.6–2.8%.
- 3 of the 15 runs never got past the app starting, on both versions. Cause not
  found; nine starts in a row afterwards were fine. Checkouts that link the same
  `node_modules` also share, and keep rewriting, Vite's cache there.

## 29 Dec 2026: Wave 0 Featherweight Baseline (T-162 / Track T1)

`node eval/perf/weight-bench.mjs --mode all --runs 3 --replay-rounds 6 --out eval/perf/baselines/wave0-main.json`
on merged `main` (`d48c2a1c`, `0.65.1`, production `pnpm build` run under Electron 41.2.1 with an isolated temp profile and `--use-mock-keychain`; macOS M3, 16 GB RAM, `speedCheck=207 ms`). Every timed run passed the `stall-probe.mjs` steadiness check (15/15 steady, worst background stall 2–22 ms ≤ 50 ms). `~/.feynest`, `/Applications/Feynest.app`, and `feynest://` LaunchServices registration were untouched.

| Metric | Wave 0 median (min–max, 3 runs) | Breakdown / notes | Sec 4.4 target |
|---|---|---|---|
| Empty workdesk, total footprint | **558.3 MB** (556.3–587.2) | main 91, window 78, GPU 361, webviews/notch 21, helpers 7.2 | ≤ 380 MB (T5, T11) |
| Heavy load (3 chats × 150 tools + 4 browsers + 6 artifacts) | **850.4 MB** (847.3–861.5) | main 120, window 132, GPU 395, webviews 195, helpers 8.4; 9 live webviews; agent CLIs 48 MB excluded | ≤ 700 W1 / ≤ 550 W2 (T6) |
| Second start, first pixels / usable (signed out) | **497 ms** / **666 ms** (491–516 / 653–670) | Warm profile, no saved auth session | ≤ 700 ms (T11, T0) |
| Second start, first pixels / usable (signed in, offline) | **23,696 ms** / **23,851 ms** (23,668–23,705) | Expired mock `auth.json` + local stalling auth endpoint (1,500 ms stall); Supabase retries 7× while `await initAuth()` blocks `createWindow()` (+23.2 s) | ≤ 700 ms (T11, T0) |
| Window code loaded at start (`dist/assets/main-*.js`) | **3.92 MB** (3,924,633 B) | Eager JS w/ modulepreload 4.20 MB; total renderer JS 5.40 MB; CSS 468.3 KB | ≤ 2.5 MB (T5) |
| Main process static entry (`dist-electron/main*.js`) | **4.55 MB** (4,546,962 B) | Total `dist-electron/*.js,*.cjs` 6.79 MB | — (T10, T11) |
| Accelerated replay (6 rounds × 3 chats + desk switches) | **+15 MB** window / **122 MB** main after | Main delta +13 MB; workdesk return median **53.5 ms** (51.75–55.55) | ≤ +150 MB / main ≤ 180 MB / return ≤ 150 ms (T7, T11) |
| Transcript compression (synthetic 3-session corpus) | **1.35 MB → 0.40 MB zstd (3.36×)** | gzip 0.86 MB (1.57×); SHA-256 byte-for-byte restore verified (`roundTripExact=true`) | ≤ 1.0 GB real corpus, exact restore (T9) |

Saved machine-readable baseline: `eval/perf/baselines/wave0-main.json`.
Gate usage: `node eval/perf/weight-bench.mjs --mode all --runs 3 --gate eval/perf/baselines/wave0-main.json --wave 1` (or `--input <report.json> --gate eval/perf/baselines/wave0-main.json`).

## 29 Dec 2026: Featherweight Wave 1 Integrated Results (Tracks T2, T5, T6, T7, T9, T10, T11 + T0)

Measured solo on integrated `main` (`56cc84dc`, all 6 typechecks 0 errors, `pnpm test:security` 72/72 pass, full `pnpm test` 4,143/4,143 pass) on the same M3 16 GB Mac (`speedCheck=202–212 ms`, 100% steady runs, worst background stall 1–29 ms ≤ 50 ms):

| Metric | Wave 0 (`d48c2a1c`) | Wave 1 (`56cc84dc`) | Delta | Wave 1 Gate |
|---|---:|---:|---:|---|
| Signed-in offline 2nd start (first pixels / usable) | **23,696 ms** / 23,851 ms | **479 ms** / 656 ms (`authHits=1`) | **-98.0% (49.5× faster)** | **PASS** (≤ 700 ms) |
| Signed-out 2nd start (first pixels / usable) | **497 ms** / 666 ms | **472 ms** / 649 ms | **-5.0%** | **PASS** (≤ 700 ms) |
| Window code loaded at start (`dist/assets/main-*.js`) | **3.92 MB** (eager 4.20 MB) | **2.07 MB** (eager 2.35 MB; `zh` split to 188 KB async) | **-47.2% (-1.85 MB)** | **PASS** (≤ 2.5 MB) |
| Renderer CSS / Main JS (`dist-electron` static / total) | **468 KB** / 4.55 MB / 6.79 MB | **355 KB** / 3.16 MB / 4.75 MB | **-24.2% / -30.5% / -30.0%** | **PASS** |
| Heavy load (3 chats × 150 tools + 4 browsers + 6 artifacts), `FEYNEST_FW_LIVING_PAPER=1` | **850.4 MB** (9 live webviews, GPU 395) | **581.2 MB** (4 live webviews, GPU 239, webviews 98) | **-31.7% (-269.2 MB)** | **PASS** (≤ 700 MB) |
| Heavy load, default (`livingPaper: false`) | **850.4 MB** | **766.5 MB** | **-9.9% (-83.9 MB)** | Rollback default |
| Accelerated replay — workdesk return (3 chats) | **53.5 ms** | **36.0 ms** (35.25–38.0) | **-32.7%** | **PASS** (≤ 150 ms) |
| Accelerated replay — main / window after | **122 MB** / 110 MB (+15 MB) | **106 MB** / 95 MB (+16 MB) | **-16 MB / -15 MB** | **PASS** (≤ 180 / +150 MB) |
| Native C daemon RSS (6 pipe sessions / 40 MB burst) | N/A (66 MB before mmap fix) | **1.89 MB** (6 sess) / **4.30–4.38 MB** (6-way 40 MB burst) | **15× burst cut** | **PASS** (≤ 15 MB) |
| Transcript compression + SHA-256 image dedupe | 940 KB (3-session w/ images) | **136 KB (6.87×)**; text-only 3.36×; SHA-256 exact | **-85.5%** | **PASS** (`exact=true`) |
| Packaged `.app` `.lproj` diet (dry-run on Electron 41) | ~349 MiB | **-44.0 MiB** (267 unused `.lproj` pruned → ~302 MiB) | **-12.6%** | **PASS** (≤ 315 MiB) |
| Empty workdesk, total footprint | **558.3 MB** (GPU 361, win 78, main 91) | **533.3 MB** (GPU 346, win 70, main 88, notch 22) | **-25.0 MB** | Wave 2 T8/T3 GPU target (65% is GPU process) |

- Note on Empty workdesk (`533.3 MB` vs `380 MB` target): **65% (`346 MB`)** of idle footprint is Electron's Chromium GPU process + `22 MB` always-on Notch window, which Wave 2 (`T8` Stillness-by-Default Canvas + `T3` Lazy xterm WebGL + `T4` Disposable Window) directly targets.
- Note on C daemon `buf_t` / `pipe_ring_t.entries` (`21e419e4`): profiling 6-way parallel 40 MB bursts with `vmmap` revealed macOS's `MALLOC_LARGE (empty)` cache hoarding `47–58 MB` dirty pages after freeing large outbound buffers; backing `>= 128 KiB` buffers directly with `mmap`/`munmap` collapsed burst RSS from `55–66 MB` to `4.30–4.38 MB`.

## 29 Dec 2026: Featherweight Wave 2 Integrated Results (Tracks T3, T4, T6b, T8 + T0)

Measured solo on integrated `main` (`44b2b319` / `f8b0f3ab` + `ArtifactTile` unsaved-flag fix; all 6 typechecks 0 errors, `pnpm test:security` **72/72 pass**, full `pnpm test` **4,202/4,202 pass**, 0 fail) on the same M3 16 GB Mac (`speedCheck=212–221 ms`, 100% steady runs):

| Metric | Wave 0 (`d48c2a1c`) | Wave 1 (`56cc84dc`) | Wave 2 (`f8b0f3ab`+) | Delta vs Wave 0 | Gate |
|---|---:|---:|---:|---:|---|
| Window code loaded at start (`dist/assets/main-*.js`) | **3.92 MB** | 2.07 MB | **2.05 MB** (eager 2.32 MB; `@xterm/addon-image` lazy-split) | **-47.7%** | **PASS** (≤ 2.5 MB) |
| Signed-in offline 2nd start (first pixels / usable) | **23,696 ms** | 479 ms | **507 ms** / 698 ms (`authHits=1`) | **-97.9% (46.7× faster)** | **PASS** (≤ 700 ms) |
| Signed-out 2nd start (first pixels / usable) | **497 ms** | 472 ms | **517 ms** / 662 ms | — | **PASS** (≤ 700 ms) |
| Accelerated replay — workdesk return (3 chats) | **53.5 ms** | 36.0 ms | **39.85 ms** | **-25.5%** | **PASS** (≤ 150 ms) |
| Accelerated replay — main / window after | **122 MB** / +15 MB | 106 MB / +16 MB | **114 MB** / **+17 MB** (win 97 MB) | **-8 MB main** | **PASS** (≤ 180 / +150 MB) |
| Transcript compression round-trip | exact=true | exact=true | **1.35 MB → 0.40 MB zstd (3.36×)**, `exact=true` | **-70.4%** | **PASS** |
| Empty workdesk (first-run Onboarding open, `weight-bench`) | **558.3 MB** (win 78, notch 22) | 533.3 MB (win 70, notch 22) | **522.2 MB** (**win 68, notch 0**, main 88, gpu 358) | **-36.1 MB** | First-run modal GPU |
| Empty workdesk (real daily idle after dismissing Onboarding) | — | — | **359–362 MB** (gpu 200–204, main 86, win 63; **~346 MB** w/o dev `cli.js` wrapper) | **-196 MB (-35%)** | **PASS** (≤ 380 MB) |
| Heavy load (3 chats × 150 tools + 4 browsers + 6 artifacts), `FEYNEST_FW_LIVING_PAPER=1` | **850.4 MB** (9 webviews, GPU 395) | 581.2 MB (4 webviews) | **581.1 MB** median (**557.2 MB** min; 4 webviews = 73–96 MB, GPU 235–243; **~544–568 MB** w/o dev `cli.js` wrapper) | **-269.3 MB (-31.7%)** | **PASS W1** (≤ 700 MB); ~18–31 MB over 550 MB W2 stretch in dev checkout |
| Heavy load, default (`livingPaper: false`) | **850.4 MB** | 766.5 MB | **815.5 MB** | **-34.9 MB** | Rollback default |

### Wave 2 Architectural & Benchmark Findings
1. **Lazy `NotchWindow` (`T8`):** Confirmed **0 `NotchWindow` `BrowserWindow`s created on idle startup** — renderer footprint dropped from `90 MB` (70 + 22 notch) to **`68 MB` (-22 MB)** immediately, with 30 s idle reclaim after hiding.
2. **First-run Onboarding GPU footprint (`359 MB → 200 MB`):** Live `vmmap` profiling showed `154.8 MB` of `IOSurface` allocations while first-run `OnboardingModal` sits over the canvas; dismissing Onboarding immediately drops idle footprint from `531 MB → 359 MB` (`362 MB` on second run) — **already below the 380 MB final target** on a real empty workdesk.
3. **Living Paper Pool-Cap Bugs Caught & Fixed Post-Merge:** Live heavy DOM diagnostics caught two real regressions that had allowed 6–7 webviews to stay mounted under `FEYNEST_FW_LIVING_PAPER=1`:
   - Late `dom-ready` events calling `markSurfaceLive()` resurrected frozen/paper tiles past the `3 live + 1 frozen` cap (fixed in `surfaceLeaseStore.ts`, `surfaceLifecycleDriver.ts`, `ArtifactTile.tsx`, `BrowserCard.tsx`).
   - `ArtifactTile.tsx` passed `artifact.unsaved` (on-disk file diff vs last version snapshot, NOT unsaved form input) into `markUnsavedInput()`, permanently protecting all 6 artifacts from Living Paper eviction. Fixing both dropped heavy webviews from `6 → 4` and heavy RAM from `651.5 MB → 581.1 MB` (min `557.2 MB`).
4. **30 Adversarial Pre-Merge Bugs Caught & Fixed:** Independent adversarial reviews caught and fixed 8 blockers in T8, 8 blockers in T6b, 6 blockers in T3, and 8 security/concurrency blockers in T4 (including Audit 2 closed-window auto-approve bypasses across Claude/Codex/ACP, `ChatAttachments` path traversal/symlink safety, `DaemonPipeProcess` `instanceId` ordering, and pre-quit pending approval rehydration) before merge.



