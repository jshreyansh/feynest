# Feynest optimization RFC: independent review (Claude)

**Reviewed:** `docs/architecture/feynest-optimization-rfc-draft.md`
**Against:** HEAD `196d48ef` (v0.54.0), and the installed v0.54.0 arm64 app
**Date:** 18 Dec 2026
**Independence:** no other file in `docs/architecture/reviews/` was read.

---

## 1. Verdict

The RFC finds most of the right areas, but several of its numbers and causes are wrong, and its most expensive phase isn't supported by any measurement.

1. **Phase 0 is right about packaging, but following it literally would break the app at startup.** The shipped `app.asar` carries 206 MB of `node_modules`, and almost none of it is needed. But `@anthropic-ai/sdk` is imported by the main process. Removing it as written means the app can't start (§3.1).
2. **The biggest RAM problem isn't in the RFC.** Since T-116, agents left awake on a background workdesk can no longer go to sleep. Each one holds roughly 220–510 MB (§4.1).
3. **The biggest disk problem is barely in the RFC.** On this Mac, user data is about 4.3 GB. Transcript copies and Chromium caches are nearly all of it. `state.json` and its snapshots, which Phase 1 would move to SQLite, are about 20 MB (§4.2).
4. **The RFC's fix for switching would kill background agents if done as written.** An existing effect destroys any terminal that isn't in the current workdesk. It's harmless today only because the runtimes are already gone by then (§5.2).
5. **`feynestd` as scoped should not be approved.** Two of its stated gains don't exist: `node-pty` ships at 2.4 MB, not 62.7, and terminals already survive a UI reload or crash. The cell-diff renderer means rebuilding most of xterm.js. Nothing measured points to Rust as the fix.

**Recommendation:** approve a corrected Phase 0 and a reworked Phase 1. Put the daemon behind a measured gate, and narrow it to a small process holder if it passes.

---

## 2. How this was checked

**Measured on this Mac:** the contents of the installed `app.asar`, user-data sizes, memory and CPU of the running app, JSON costs on the real `state.json`, xterm.js parse/serialize cost and memory, and transcript masking speed.

**Read from code, not measured:** the cost of a real workdesk switch, of panning re-renders, of `capturePage`, and the sleep bug in §4.1.

**Limits:**
- One Mac, one person's data, three workdesks with 3–5 terminals each.
- The xterm.js benchmark ran headless under jsdom. Real serialize times will differ.
- I did not trace a switch in the live app. **Neither did the RFC.** That trace should be the first piece of work.
- Nothing in the application was changed.

---

## 3. Fact-check of the RFC

### 3.1 Disk and packaging

The installed app is 542 MB: Electron Framework 260 MB, `app.asar` 229.6 MB, memory engine 55 MB, the rest under 5 MB. Inside the asar, `node_modules` is 206.0 MB (244 packages), `dist` 17.65 MB and `dist-electron` 3.83 MB.

The RFC appears to have measured the repo's `node_modules`, not what electron-builder packs.

| Package | RFC | Actually shipped | Verdict |
|---|---|---|---|
| `monaco-editor` | 97.7 MB | 98.0 MB | Right |
| `geist` | 7.9 MB | 8.0 MB | Right |
| `lucide-react` | 38.3 MB | 19.0 MB | 2x too high |
| `node-pty` | **62.7 MB** | **2.4 MB** | About 26x too high |
| `@anthropic-ai/sdk` | 8.4 MB | 2.5 MB | 3x too high, and it is needed |
| `@aws-sdk/*` | 10.5 MB | ~0.7 MB plus small dependencies | Far too high. "0 imports" is right |
| `@xterm/*` | 10.2 MB | ~1.7 MB | Far too high |
| `@xyflow/*` | 3.9 MB | ~1.6 MB | Too high |
| `playwright` + core | 14.4 MB | 11.6 MB | Somewhat high |
| `@assistant-ui/*` | not listed | 21.2 MB | **Missed** |
| `react-dom`, `zod`, Supabase | not itemized | ~15 MB together | **Missed** |

**A correct Phase 0 saves about 200 MB on disk**, plus up to about 11 MB if Monaco also leaves `dist`. The claimed 250–300 MB isn't there.

**The startup crash.** The RFC says `@anthropic-ai/sdk` is "used only by `agent/`" and should leave the app's production dependencies. But:
- `electron/agent-service.ts:10` imports `../agent/src/provider/anthropic.ts`;
- that file imports the SDK at `agent/src/provider/anthropic.ts:8`;
- `vite.config.ts:312` marks the SDK as external, so the built main bundle has a static import of it.

Removing the package gives `ERR_MODULE_NOT_FOUND` when the app starts. Bundle it first, or keep it.

**Playwright in the asar is dead weight, and packaged `browse` is broken.** `vite.config.ts:172` leaves `playwright` external, and the CLI runs from `Contents/Resources/cli/`. Resolving `playwright` from there in the installed app fails with `MODULE_NOT_FOUND`. Either ship `browse` properly or stop shipping it.

### 3.2 Workdesk switching

| RFC claim | Finding |
|---|---|
| `captureLiveCanvasScene()` serializes every terminal synchronously | **Right**, but only half of it. Each switch serializes every terminal **twice** (§4.3). |
| `applyCanvasSceneToLive()` calls `destroyAllTerminalRuntimes()`, killing PTYs | **Out of date.** That is now only the delete-workdesk path (`canvasSceneIO.ts:166-170`). The RFC's own header note contradicts its section B.2. |
| 8 unbatched Zustand swaps cause cascading renders | **Overstated.** They run in one synchronous task, so React batches the renders. Selectors still run on each `set`, but the larger costs are unmounting and mounting every tile, and the effects that follow. |
| All incoming `<webview>`s mount at once, hidden ones included | **Right** (`src/canvas/CanvasCardLayer.tsx:79-104`). Likely the largest cost on a browser-heavy workdesk. |
| Terminals are always `"live"` | **Right**, and deliberate (`terminalRuntimePolicy.ts:10-19`). The comment at `XyFlowCanvas.tsx:1266` wrongly says off-screen terminals are already downshifted. |

### 3.3 Main-process stalls

- **"Every 5s autosave" is wrong.** It's a 5 s debounce after a change, with a 60 s backstop (`src/stores/autoSaveScheduler.ts:51-52`).
- **The JSON cost is small.** On the real 1.86 MB file, parsing takes 2.8 ms and pretty-printing 3.0 ms. I estimate about 10 ms for a whole save, split across two processes. That is worth tidying, but it isn't a noticeable hang. The larger autosave cost is hidden: it also serializes every terminal (§4.3).
- **`git-watcher.ts` `execSync` is real but rare.** It's at line 208, and runs when a watch starts or `.git` appears or disappears, not continuously.
- **"180+ `fs.*Sync` calls" is an undercount.** I count 896 matching lines in `electron/`, excluding tests. Neither number helps: nearly all are cold paths. Rank by time on hot paths instead.
- **The 5 s worktree poll doesn't stall anything.** It's async and skips overlapping runs (`src/App.tsx:186-258`). Its cost is one `git` process per project every 5 s.
- **PNG polling is right.** `useBrowserSnapshots` captures every browser at full size, in parallel, every 3 s (`WorkdeskView.tsx:376`, `browserSnapshots.ts:14-42`).

### 3.4 Memory

**The xterm.js range is right only for full buffers, and it's mostly not V8 heap.** At 120 columns:

| Lines held | Serialize once | V8 heap | Array buffers |
|---|---|---|---|
| 5,000 | ~23 ms | +2.2 MB | +6.8 MB |
| 20,000 | ~92 ms | +10.1 MB | +28.7 MB |
| 50,000 | ~230–340 ms | +22.8 MB | +43.2 MB |

Buffers are rarely full, because every switch or restart cuts history to at most 200,000 characters. All scrollback in the real `state.json` is 85,855 characters. Capping at 5,000 lines is still sensible, as protection against the worst case.

- **WtermTile isn't a hotspot.** The saved engine is forced to `"xterm"` when preferences load (`preferencesStore.ts:390`).
- **Monaco costs no RAM until a file is opened.** It's already loaded lazily (`src/files/monacoLazy.tsx:13-14`). I did not measure the RFC's 100–250 MB figure.

**The running app, about 5 minutes after start:**

| Process | Memory | CPU |
|---|---|---|
| Main window renderer | 445 MB footprint | 19.7% |
| **GPU process** | **472 MB footprint** | 9.9% |
| Main process | 223 MB footprint | 2.4% |
| Memory-search worker | 86 MB RSS | – |
| Largest other renderer | 406 MB RSS | 5.8% |

Two things stand out. The GPU process is as large as the UI, and **the RFC never mentions it**. The main process, which Phase 2 exists to relieve, is the least busy of the three.

---

## 4. What the RFC missed

### 4.1 Agents on background workdesks can't go to sleep (highest RAM impact)

Feynest stops idle agents to free memory. T-116 broke that for every workdesk except the open one:

1. A switch calls `detachAllTerminalRuntimes()`, which removes each terminal from `runtimeRegistry` (`teardownTerminalRuntime`, `terminalRuntimeStore.ts:3003`).
2. The sleeper, in main, asks the window how to relaunch each idle agent (`electron/main.ts:2961-2965`).
3. `sleepLaunchFor()` looks in `runtimeRegistry`, finds nothing and returns `null` (`terminalRuntimeStore.ts:724-726`).
4. The sleeper skips that agent (`electron/agent-sleep.ts:99-100`).

Before T-116 a switch killed these processes. Now they stay until the person returns. Agent processes here use 257–514 MB (Codex) and about 221 MB (Claude) RSS, so five forgotten agents can cost more than everything Phase 1 saves in xterm.js.

**The same teardown detaches telemetry.** `clearWatchedSession()` (line 830) calls `detachSession`, which sets `turn_state` to `"unknown"` and `session_attached` to false (`telemetry-service.ts:1220`). Anything that relies on that state, such as a manager following a background worker, loses it until someone opens that workdesk.

**Fix:** main should own the relaunch details and session tracking, as it already owns the process. This comes from reading the code. Confirm it with the existing `eval/perf/sleep-e2e.mjs` harness before fixing it.

### 4.2 Over 4 GB of user data, mostly second copies and caches

| Location | Size | What it is |
|---|---|---|
| `~/.feynest/record/transcripts` | ~1.8 GB | Masked second copies of sessions the CLIs already keep |
| `Application Support/feynest/Partitions` | 1.8 GB | One identity is 1.1 GB, of which 785 MB is HTTP cache and 221 MB code cache |
| Default session `Cache` | 317 MB | HTTP cache |
| `update-cache` | 181 MB | The last update's zip |
| `state.json` + 20 snapshots | ~20 MB | **The target of the RFC's SQLite work** |

- **Transcripts are rewritten whole.** Each time a run ends, `copyMasked()` re-reads, re-masks and rewrites the entire session (`transcript-keeper.ts:107-124`, `run-tracker.ts:294`). One 18 MB session was copied 104 times. At the measured ~174 MB/s, the largest file (792 MB) costs about 4.5 s of main-process CPU, in slices. OpenCode and Antigravity use a fully synchronous path (`:126-131`).
- **No partition cache has a limit.** There's no `disk-cache-size` switch in the code. Caches are cleared only when an identity is erased (`main.ts:2273-2286`).
- **The update zip isn't waste.** It's the base for differential updates (`mac-updater.ts:744`, `:855`). Deleting it makes the next update a full download, so treat it as a choice.

### 4.3 Terminals are serialized twice per switch, for output that's thrown away

1. `switchCanvas` → `captureLiveCanvasScene()` → `serializeAllTerminalRuntimeBuffers()` (`canvasRegistryStore.ts:238`, `canvasSceneIO.ts:132`).
2. Then detach → `detachTerminalRenderer()` → `captureRuntimePreview()` serializes each one again (`terminalRuntimeStore.ts:1238`, `:449`).

On return, `reattachPty()` resets the new xterm and replaces its content with main's own 190,000-character replay (`:2260`, `electron/pty-replay.ts:23`). **For a running process, both serializations are wasted.**

Autosave goes through the same call (`syncActiveFromLive`, `canvasRegistryStore.ts:156`), so a busy workdesk pays for it repeatedly without any switch.

### 4.4 Every return makes every agent redraw

`terminal:attach` always schedules `ptyManager.redraw()` (`main.ts:3425`), which resizes the PTY by one row and back (`pty-manager.ts:413`). Each agent repaints its whole screen twice, all at about the same moment, while the browsers are also loading.

### 4.5 Panning re-renders most of the canvas

The whole `viewport` object is a React subscription in `XyFlowCanvas.tsx:335`, **every `TerminalNode`** (`xyflowNodes.tsx:32`), `CanvasCardLayer.tsx:14`, and the connection, drawing, label, selection and pet layers. On each pan or zoom step:

- `BrowserCard` isn't memoized (`BrowserCard.tsx:88`), so every browser card renders again.
- An effect loops over every terminal to set a mode that is always `"live"` (`XyFlowCanvas.tsx:284-305`).
- `handleWheelCapture` depends on `viewport` (`:1110`), so its native listener is removed and re-added (`:1126`).

This is a stronger candidate for "runtime smoothness" than anything in Phase 2. It needs a profile to size it.

### 4.6 Each chunk of output is delivered to every terminal

Every runtime registers its own `onOutput` listener and discards other terminals' data (`terminalRuntimeStore.ts:2421`). With N terminals, each chunk crosses the context bridge N times. Main also keeps sending output for background workdesks, where nothing is listening (`main.ts:549`).

### 4.7 The GPU process

Likely contributors are up to 16 WebGL contexts (`webglContextPool.ts:16`), about 30 backdrop-blur uses and the blurred wallpaper. The repo already has evidence: `eval/perf/RESULTS.md` records one working chat on a large workdesk costing ~50% window, ~40% GPU and ~40% WindowServer CPU, caused by animation. A Rust backend changes none of this.

### 4.8 Constant background wakeups

| Source | Rate |
|---|---|
| Notch cursor check (`notch-window.ts:399`) | Every 45 ms while the island shows |
| `ps` over all processes (`telemetry-service.ts:2456`, `process-detector.ts:308`, interval at `shared/lifecycleThresholds.ts:224`) | Every 15 s **per terminal**, with the same output each time, 20–30 ms per call |
| Session scan, including a `find` process (`session-scanner.ts:25`, `:273`) | Every 10 s |
| `git` worktree check (`App.tsx:239`) | Every 5 s per project |
| Workdesk overview tails (`WorkdeskView.tsx:79`, `:399`) | Every 1.5 s, re-rendering the whole view |

The memory-search worker also never shuts down when idle (`electron/memory-search/client.ts:18-72`).

---

## 5. Critique of the plan

### 5.1 Phase 0: right idea, wrong details

**Right:** it's the best return in the RFC. Do it first.

**Traps:**
- **Use an allowlist, not exclusions.** The main process needs only `node-pty`, `adm-zip` and `@anthropic-ai/sdk` with its dependencies. With exclusions, the next UI package leaks in again.
- **Typecheck and tests won't catch a missing module.** Add a check that boots the *packaged* app on both architectures and opens a terminal, an agent chat and a file.
- **Add a size limit to the release** so the bloat can't return unnoticed.

**CodeMirror 6 is a separate decision.** About 98 of Monaco's ~110 MB disappear with the packaging fix alone. What the swap itself buys is about 11 MB of disk, plus whatever RAM an open file costs. A smaller change gets much of that: drop `ts.worker` (5.7 MB), load only basic languages, and dispose editors and models on close.

The person has chosen CodeMirror, and it's a reasonable choice. It shouldn't be justified by "100+ MB", and it shouldn't hold up the packaging fix. If it goes ahead, check find and replace, large files, themes, undo after save, reveal-line, and the Monaco-specific wheel check at `XyFlowCanvas.tsx:996`.

### 5.2 Phase 1: right goals, dangerous as written

**Workdesk switching**
- **Parking will kill agents unless an effect changes first.** `XyFlowCanvas.tsx:228-236` calls `destroyTerminalRuntime()`, which ends the process, for every terminal it managed that isn't in the current projects. Today the registry is already empty by then. Once runtimes stay parked, this ends every agent on the workdesk you just left.
- **Deleting a workdesk has the same problem.** `destroyAllTerminalRuntimes()` walks the whole registry (`terminalRuntimeStore.ts:3149`), which would then include other workdesks' parked terminals.
- **Don't simply remove `serializeAllTerminalRuntimeBuffers()`.** Autosave and duplicating a workdesk use the same path. Without a replacement, terminal history is lost on restart. Take it from main's replay instead.
- **Parked isn't free.** `handleRuntimeOutput()` still writes to a parked xterm (`:1854-1856`). Keep one or two recent workdesks parked, drop older ones, and rebuild them from the replay.

**Browser discarding** is the most valuable and the riskiest item.
- `BrowserService` finds a page by its `webContentsId`, which is null when the tile isn't mounted (`browser-service.ts:557`). Actions then fail with "Browser tile not found or not mounted" (`:210`). "Rehydrate on agent call" needs an explicit wake-and-wait step in main.
- This already affects background workdesks: T-116 keeps the agent running, but its browser unmounts with the switch.
- Discarding loses form input, scroll position, element references, popups' openers and in-page state. **Never discard** a tile that is audible, agent-driven, recently typed in, downloading, or part of a sign-in.
- A fixed limit of 4–6 is arbitrary. Use memory pressure and time since last use.
- **Start with staggered mounting:** visible tiles first, others when needed. It removes the mount storm with none of the state loss.

**`WebContentsView`: don't migrate.** It is a native layer above the page, so it can't follow canvas zoom, rounded corners, wires, or menus drawn over a tile. `<webview>` is the right fit for a zoomable canvas.

**SQLite is over-engineered for this problem.**
- `node:sqlite` offers only a synchronous API, so "<0.5 ms async" isn't available in main without a worker.
- The data is 1.86 MB. Compact JSON brings it to 1.02 MB, and dropping the duplicate `scene` removes another large share.
- WAL brings its own problems: backups must include the `-wal` file, and older versions can't read the state after a downgrade. In its favour, `electron/state-persistence.ts` is the only code that reads the desktop file, so a migration would be contained.
- The existing safeguards must survive any change: refusing to overwrite unopened workdesks and keeping `state.before-empty.json` (`state-persistence.ts:57-64`).
- **Do this instead:** compact JSON, no mirror, scrollback in separate files, async atomic writes. The mirror still has a reader, the snapshot-history diff (`src/snapshotHistoryDiff.ts:89`), so move that to `workspace` before dropping it (see the comment at `snapshotBridge.ts:90-94`).

### 5.3 Phase 2: not justified, and it breaks the repo's own rule

`docs/architecture/platform-boundary.md` says Rust only "where a measurement shows a bottleneck", and notes that the one real problem so far "was an algorithm bug in JavaScript". The main issues in §4 are the same kind.

| Claimed benefit | Finding |
|---|---|
| Removes 62.7 MB of `node-pty` | It ships at 2.4 MB |
| Terminals survive UI reloads and crashes | They already do (`main.ts:3406`, `electron/window-recovery.ts`) |
| Absorbs `feynest-mcp.c` | It uses about 1 MB per process, so there's nothing to gain |
| 2–3 MB per terminal | Plausible in the daemon, but excludes the viewport that still has to draw it |
| Takes load off main | Main was at 2.4% CPU |

**The one real benefit the RFC doesn't name:** agents could survive quitting or updating Feynest. Today quit ends them all (`main.ts:7692`). That is a product feature and should be decided as one.

**Cell-diff rendering: reject.** xterm.js isn't only a painter. Replacing it means rebuilding selection, copy, search, links, inline images, IME input, accessibility, font fallback, wide characters, mouse modes and scroll anchoring. The VT parser is the easy part: xterm.js parsed 50,000 lines in 87 ms.

On the alternatives, from general knowledge rather than checked here:
- **`libghostty-vt`** has a young API and adds a Zig toolchain. Pin it, and don't build a product boundary on it yet.
- **`alacritty_terminal`** is the more proven parser if one is ever needed.
- **Full Ghostty** draws to a native surface, so it has the same canvas problem as `WebContentsView`.

**Release traps on macOS:**
- Two architectures to build, then nested Developer ID signing with hardened runtime and its own minimal entitlements. `feynest-mcp` is the only precedent, and it is one C file compiled as a universal binary by `cc`.
- `scripts/release-mac.mjs` and the `check-*-package.cjs` checks need to cover it.
- **An old daemon will outlive an update.** It needs a versioned protocol and a handover that doesn't end running agents.
- macOS may attribute file and privacy permissions to the daemon instead of Feynest, so prompts and grants need testing.
- A separate process needs its own authentication, orphan cleanup, crash recovery and logs.

**Slice 2B** has no measured problem behind it. Most of its targets can become async or move to a worker. **Slice 2C** joins desktop, CLI, MCP and headless into one program. That is the "big-bang refactor" the platform document rules out.

### 5.4 Phase 3

- **WASM canvas: cut it.** The cost is React subscriptions, not spatial maths.
- **CoreML/Metal: cut it.** For a 22 MB quantized model, stopping the worker when idle frees more and costs far less.

### 5.5 Where the RFC isn't ambitious enough

- It sets no budgets, only percentages.
- It ignores the agents, which are the largest processes Feynest starts.
- It treats 1.8 GB of transcripts as a footnote to a 20 MB JSON file.
- It has nothing on GPU memory, panning or idle CPU.

---

## 6. Ranked Top 10

Ranked by return for the effort and risk. Effort is relative (S, M, L). Gains marked * are estimates to confirm.

| # | Change | Gain | Effort | Risk |
|---|---|---|---|---|
| 1 | **Package with an allowlist**, bundle or keep the SDK, boot-test the packaged app | ~200 MB per install | S | Medium without the boot test |
| 2 | **Let background agents sleep**, with relaunch details and telemetry owned by main | ~220–510 MB per idle agent* | M | Medium |
| 3 | **Cap transcripts and caches:** append only new lines, compress (zstd gave 3.6x), set retention, limit partition caches | ~2–3 GB here* | M | Low to medium. Deleting history is the person's decision |
| 4 | **Stop needless work on a switch:** no serializing of live terminals, no forced redraw unless the size or screen needs it | Up to ~0.5 s per full terminal* | S–M | Medium |
| 5 | **Stagger browser mounting**, visible tiles first | Removes the mount storm* | S–M | Low |
| 6 | **Fix the viewport path:** narrow selectors, memoize `BrowserCard` and `TerminalNode`, stable wheel listener | Smoother pan and zoom* | M | Low |
| 7 | **Keep recent workdesks parked**, after fixing the two destroy paths in §5.2 | Near-instant return* | M | High if rushed |
| 8 | **Discard idle browsers** with protection rules and a wake step in `BrowserService` | 50–250 MB per tile (RFC's figure) | L | High |
| 9 | **One output listener per window**, and nothing sent for unwatched terminals. Small, visible-only previews | Less CPU with many terminals* | S–M | Low |
| 10 | **Quiet the idle app:** one shared `ps`, watch `.git/worktrees`, slower notch check, stop the idle search worker, set a GPU budget | Lower idle CPU, ~86 MB+* | M | Low |

**Just below the line:** compact `state.json`, 5,000-line scrollback, trimming Monaco or moving to CodeMirror.

---

## 7. Recommended architecture

**Keep Electron, React and xterm.js. Fix ownership and lifecycle first.**

1. **Main owns anything that outlives a view:** processes, relaunch details, session tracking, replay and browser wake-up. Most of §4.1 and §5.2 comes from lifecycle state living in React-side code that a switch tears down.
2. **Tiles have three states.** *Hot* is visible. *Warm* is parked with no WebGL. *Cold* is a picture plus enough state to rebuild. Terminals and browsers share the same policy, driven by visibility, recent use and memory pressure.
3. **Heavy background work moves to a `utilityProcess`:** transcript copying, session scanning and usage collection. The pattern is already there for memory search (`main.ts:1806`), in TypeScript, with no new signing work.
4. **React sees state changes, not streams.** Viewport movement and terminal output stay out of broad store subscriptions.

**A bolder option worth testing before Rust:** run `@xterm/headless` beside the PTYs in a utility process. It keeps exact screen state, so a cold terminal can be rebuilt without a redraw and deep history can live on disk. It gives most of slice 2A's benefit, with the same parser on both sides.

**If a daemon is ever built,** make it small: it holds PTYs, forwards raw bytes and keeps a replay buffer. It should have no VT parser, SQLite, git or search. Use a Unix socket with owner-only permissions, a per-launch token, length-prefixed frames and a version handshake.

---

## 8. Order of work

| Step | Work | Move on when |
|---|---|---|
| **0. Measure** | Trace a real switch. Extend `eval/perf/harness.mjs` with a heavy workdesk: 12 terminals, 8 browsers | There are baselines for switch time, idle CPU, total memory including GPU and agents, and disk |
| **1. Quick wins** | Top 10: #1, #2, #4 and #5 | The packaged app boots on both architectures, and a background agent sleeps in a test |
| **2. Growth and smoothness** | #3, #6, #9, #10 | Disk stops growing without limit, and panning holds its frame budget |
| **3. Lifecycle** | #7, then #8 | No agent is lost across 100 switches, and agent browser actions work on a cold tile |
| **4. Decide** | Compare with the budgets | The daemon goes ahead only if a budget still fails because of main, or agents surviving quit is wanted as a feature |

**Suggested budgets, to adjust after step 0:**
- Switching to a recent workdesk: under 150 ms at p95. Switching to a cold one: usable in under 500 ms.
- Idle CPU across all Feynest processes: under 3%.
- Feynest's own memory, without agents or web pages: under 900 MB.
- Installed size: under 350 MB.

---

## 9. Answers to the RFC's questions

1. **Fact-check and blind spots.** The areas are mostly right, but many numbers aren't. The largest errors are `node-pty`'s size, the SDK claim and the autosave description. The largest gaps are agent sleep, transcript and cache growth, GPU memory and viewport re-renders.
2. **Order and return.** Measure first, then packaging, agent sleep and the switch path. Cut the WASM canvas, CoreML, slice 2C and `WebContentsView`. Replace SQLite with a smaller JSON fix.
3. **Architecture and risk.** Parking will end agents unless two destroy paths change first. Discarding needs a wake step. Cell-diff rendering isn't worth it. Keep xterm.js.
4. **Bolder ideas.** Headless xterm beside the PTYs, one hot/warm/cold policy for all tiles, and main owning lifecycle state.

---

## 10. What would change my mind

- **On the daemon:** a trace showing main blocked for over 50 ms during normal use after steps 1–3, or a decision that agents must survive quitting.
- **On SQLite:** state growing past about 20 MB, or a need to query it.
- **On replacing xterm.js:** a profile where its parsing or drawing dominates with parked terminals excluded.
- **On ranking agent sleep second:** a test showing that background agents do sleep, which would mean I misread the path in §4.1.
