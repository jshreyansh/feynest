# Feynest Optimization Roadmap (3-Way Synthesized Plan)

**Status:** Synthesized Proposal (Antigravity + Claude + Codex)  
**Baseline:** `v0.54.0` (`196d48ef`), installed arm64 app measured 18 Dec 2026  
**Source Reviews:**
- Draft RFC (Antigravity): `docs/architecture/feynest-optimization-rfc-draft.md`
- Independent Review (Claude): `docs/architecture/reviews/claude-optimization-review.md`
- Independent Review (Codex): `docs/architecture/reviews/codex-optimization-review.md`

---

## 1. Executive Summary & Major Corrections

Running two independent adversarial reviews against the live app and codebase caught **five critical facts** that fundamentally reshape the plan:

1. **The real disk monster is 4.3 GB of user data, not `state.json` (20 MB).**
   - `~/.feynest/record/transcripts`: **~1.8 GB** — `transcript-keeper.ts:107-124` re-reads, re-masks, and rewrites the *entire* session file on every run end (one 18 MB session copied 104 times; largest 792 MB file = ~4.5s main CPU). Zstd compresses transcripts **3.6×**.
   - `Application Support/feynest/Partitions` (**1.8 GB**) + default `Cache` (**317 MB**): **no `disk-cache-size` limit** exists anywhere (one identity = 1.1 GB, of which 785 MB HTTP cache + 221 MB code cache).
   - Installed `Feynest.app` = **542 MB** (`Electron Framework` 260 MB + `app.asar` 229.6 MB [of which `node_modules` = **206 MB across 244 packages**] + `memory-engine` 55 MB).
   - **Real packaging diet savings = ~200 MB** (not 250–300 MB). `node-pty` ships at **2.4 MB** (not 62.7 MB).
   - **Startup crash avoided:** `@anthropic-ai/sdk` **is** imported by main (`electron/agent-service.ts:10 → agent/src/provider/anthropic.ts:8`, externalized at `vite.config.ts:312`). Removing it without bundling first crashes startup (`ERR_MODULE_NOT_FOUND`). `playwright` (11.6 MB in asar) is externalized by `dist-cli/browse.js` and currently broken in packaged installs anyway — resolve explicitly.

2. **The #1 RAM leak is T-116 breaking idle agent sleep on background workdesks.**
   - On switch, `detachAllTerminalRuntimes()` removes terminals from renderer's `runtimeRegistry`. Main's `agent-sleep.ts` asks the renderer for `sleepLaunchFor()`, receives `null`, and **never sleeps background agents** (each Codex = 257–514 MB RSS; Claude = ~221 MB RSS).
   - `clearWatchedSession()` also detaches session telemetry on switch (`turn_state → "unknown"`).

3. **The GPU process & Renderer dominate CPU/RAM — NOT Electron Main.**
   - Measured 5 min after startup on this Mac:
     - **GPU Process:** **472 MB footprint, 9.9% CPU** (missed by draft RFC)
     - **Main Window Renderer:** **445 MB footprint, 19.7% CPU**
     - **Electron Main Process:** **223 MB footprint, 2.4% CPU** (least busy!)
     - **Memory-search worker:** **86 MB RSS** (never shuts down when idle)

4. **Workdesk switching has three compounding bugs + a hidden trap.**
   - **Double serialization:** `captureLiveCanvasScene()` AND `detachTerminalRenderer() → captureRuntimePreview()` both serialize every live xterm synchronously — and `reattachPty()` throws it away on return in favor of main's `pty-replay` buffer!
   - **Forced double-redraw storm:** `terminal:attach` (`main.ts:3425`) triggers `ptyManager.redraw()` on every returning terminal simultaneously while `<webview>`s mount in a single burst.
   - **Death trap if naively "parking":** `XyFlowCanvas.tsx:228-236` calls `destroyTerminalRuntime()` (killing the PTY!) for any managed terminal not in the active workdesk's `projects`, and `destroyAllTerminalRuntimes()` walks the whole registry. Both must be fixed *before* keeping any workdesk parked.

5. **Rust (`feynestd`), custom binary terminal rendering, `WebContentsView`, and SQLite WAL for `state.json` are NOT justified yet.**
   - Both Claude and Codex independently concluded: **fix ownership, lifecycle, caching, and React subscriptions first**, then gate any native daemon strictly on post-optimization measurements (or a product decision that agents must survive quitting/updating Feynest).

---

## 2. Where All Three Perspectives Agree vs. Disagree

### Unanimous Consensus (High-Confidence Decisions)
- **Measure first:** Build a repeatable heavy-workdesk perf trace & packaged manifest check before coding.
- **Packaging allowlist (Phase 0):** Replace implicit `node_modules` packing with an explicit allowlist (`node-pty`, `adm-zip`, bundled/kept `@anthropic-ai/sdk`), clean dead `@aws-sdk/client-s3`, decide `browse`/`playwright`, add packaged boot smoke-tests on arm64 + x64, and enforce a release size ceiling.
- **Stop double terminal serialization on switch + stop forced redraws on attach.**
- **Fix browser snapshot storms (`browserSnapshots.ts`):** Single-flight, visible-only, bounded resolution — stop overlapping all-card `capturePage().toDataURL()` every 3s.
- **Stagger browser mounting first; build browser discarding carefully** with `BrowserService` tool leases + protection rules (never discard audible, agent-driven, active form, downloading, or sign-in pages).
- **Do NOT migrate canvas tiles to `WebContentsView`** (native OS overlay layer breaks canvas zoom, rounded corners, wires, menus, and z-stacking; keep `<webview>`).
- **Do NOT build a custom binary cell-diff terminal frontend** (rebuilding selection, search, IME, grapheme widths, hyperlinks, inline images, mouse modes, accessibility is a multi-month trap; xterm.js parsed 50K lines in 87 ms).
- **Do NOT build a WASM spatial canvas or CoreML/Metal rewrite now** (unjustified by measurements).

### Surfaced Disagreements & Resolution

| Topic | Draft RFC (Antigravity) | Claude | Codex | Synthesized Decision |
|---|---|---|---|---|
| **Rust `feynestd` daemon** | Commit as Phase 2 (PTY + VT + watchers + SQLite + MCP + headless) | Reject as scoped; gate behind post-Step-3 measurements; if ever built, keep minimal (PTY + raw byte replay only) | Reject as inevitable Phase 2; separate supervisor vs VT vs frontend; evaluate Node `utilityProcess` first | **Gate behind Step 4 measurements.** Do NOT build a monolithic Rust daemon now. Only extract a minimal PTY supervisor if measured budgets still fail OR you explicitly want agents to survive app quit/update. |
| **SQLite WAL for `state.json`** | Migrate `state.json` + 20 snapshots to SQLite WAL | Over-engineered for a 1.86 MB file (`node:sqlite` is sync in main); use compact JSON + drop mirror + async writes | First move async atomic JSON writes & fix cache-invalidation rereads; only adopt SQLite if entity-level updates prove needed | **Start with compact async JSON** (drop `scene` mirror after updating `snapshotHistoryDiff.ts:89`, split scrollbacks out, stop invalidating `StatePersistence` caches, index snapshot metadata). Revisit SQLite only if state >20 MB or needs queries. |
| **CodeMirror 6 vs trimming Monaco** | Replace Monaco → CodeMirror 6 in Phase 0 ("100+ MB saved") | Packaging allowlist already saves 98 MB of Monaco; CM6 swap adds ~11 MB + open-file RAM. Decouple from Phase 0 packaging | Reasonable lightweight editor, but not drop-in; define full behavior contract first (find, IME, undo, large files, `XyFlowCanvas.tsx:996` wheel check). Rank #9 | **Decouple from packaging diet.** Ship allowlist packaging first (+200 MB immediately), then do CodeMirror 6 cleanly as its own scoped PR with an explicit behavior checklist. |
| **Headless VT / Terminal Memory** | Rust `libghostty-vt` + custom renderer | Test `@xterm/headless` in a Node `utilityProcess` alongside PTYs (same parser, exact screen state, zero redraw) | Benchmark existing wterm/Ghostty WASM + bound active xterm heap & warm cache first | **Bound xterm scrollback (5K lines / byte cap) + warm cache first.** If terminal RAM/redraw remains top bottleneck after Step 3, prototype `@xterm/headless` in a `utilityProcess` before considering Rust/Zig VT. |

---

## 3. Target Budgets (Concrete Acceptance Criteria)

Adjust exact baselines after Step 0, then hold every release to these ceilings:
- **Installed macOS `.app` size:** `< 350 MB` (down from `542 MB`, enforced in CI/release)
- **User data growth:** Bounded caps on `Partitions` HTTP/code caches + incremental compressed transcripts with retention policy (reclaiming `~2–3 GB` on heavy machines)
- **Workdesk switch latency (p95):** `< 150 ms` warm / `< 500 ms` cold to interactive, **0 lost agents** across 100 switches
- **Idle CPU (all Feynest processes combined):** `< 3%`
- **Feynest-owned RAM (excluding user web pages & running CLI agents):** `< 900 MB` (with idle background agents sleeping reliably)

---

## 4. Phased Execution Sequence (Strict Highest-ROI Order)

### Step 0 — Measure & Lock Baselines (Prerequisite)
- Extend `eval/perf/harness.mjs` with a heavy multi-workdesk fixture (e.g., 2–3 workdesks, 12 terminals, 8 browsers, >100 nodes).
- Capture real traces: switch-to-input-ready p50/p95/p99, longest UI task, main event-loop delay, RSS/footprint by process class (**including GPU process and child agents**), idle CPU/wakeups, and full packaged arm64 + x64 release size manifest.

### Step 1 — Highest-ROI Quick Wins (Packaging, Agent Sleep, Switch Stalls)
1. **Strict allowlist packaging + release size gate (~200 MB saved):**
   - Switch `electron-builder` packaging to an explicit allowlist (`node-pty`, `adm-zip`, and `@anthropic-ai/sdk` either bundled or explicitly allowlisted).
   - Delete dead `@aws-sdk/client-s3`; resolve `playwright` / `browse` CLI cleanly (fix packaged resolution or stop shipping broken externalized binary).
   - Add automated packaged-app boot smoke test (arm64 + x64): launches, opens terminal, agent chat, and file.
2. **Fix background agent sleep & telemetry detachment (saves ~220–510 MB per idle agent):**
   - Move relaunch metadata (`sleepLaunchFor`) and session telemetry ownership into Electron main so T-116 background workdesk agents can sleep and keep accurate `turn_state` when off-screen. Verify with `eval/perf/sleep-e2e.mjs`.
3. **Eliminate switch double-serialization & redraw storms:**
   - Stop serializing live xterms during `switchCanvas` and `detachTerminalRenderer` (source recovery from main's replay / revisioned checkpoint).
   - Stop unconditional `ptyManager.redraw()` on `terminal:attach` unless terminal dimensions or screen state actually changed.
4. **Staggered browser mounting + single-flight thumbnails:**
   - Mount visible browser tiles first on switch; defer off-screen cards.
   - Fix `browserSnapshots.ts` to single-flight, visible-only, bounded-resolution captures (no overlapping 3s bursts).

### Step 2 — Disk Growth, Canvas Smoothness & Idle CPU
5. **Tame the 4.3 GB user-data footprint:**
   - `transcript-keeper.ts`: append only new lines (with truncation/rotation safety), coalesce duplicate session requests, compress completed transcripts with zstd (~3.6× smaller), and add user-visible retention/byte budgets that respect pinned task evidence.
   - Chromium `Partitions` / default `Cache`: add `disk-cache-size` caps and separate disposable HTTP/code cache cleanup from cookies/IndexedDB/localStorage so users are never logged out.
6. **Fix viewport panning & React fan-out:**
   - Narrow `viewport` subscriptions in `XyFlowCanvas`, `TerminalNode`, `CanvasCardLayer`; memoize `BrowserCard` and `TerminalNode`; stabilize `handleWheelCapture` listener; delete the no-op `resolveTerminalMountMode` viewport loop.
   - Update `WorkdeskView` cards by per-terminal output revision instead of rebuilding maps every 1.5s.
7. **Centralize PTY IPC + quiet idle wakeups:**
   - Single `onOutput` listener per window dispatching by `terminalId`; stop pushing output for unwatched background workdesks; add queue byte budgets/backpressure.
   - Consolidate per-terminal `ps` polls (every 15s × N) into one shared poll; replace 5s `git` worktree polling with `.git/worktrees` watch + low-frequency fallback; slow 45 ms notch cursor timer; shut down idle memory-search utility worker (`~86 MB` freed when idle).
8. **Lightweight persistence cleanup:**
   - Compact JSON (`state.json` 1.86 → ~1 MB), migrate `snapshotHistoryDiff.ts:89` and drop duplicate `scene` mirror, move writes off main thread (atomic async / persistence worker), keep `StatePersistence` indexes updated in memory instead of re-reading from disk, and index `snapshot-history` metadata instead of parsing all 20 files. Preserve `StatePersistence.held` and `state.before-empty.json` guards.

### Step 3 — Bounded Tile Lifecycle & Editor Swap
9. **Warm terminal parking + scrollback budget:**
   - Fix the two destroy traps first (`XyFlowCanvas.tsx:228-236` and `destroyAllTerminalRuntimes()` scoping).
   - Keep 1–2 recent workdesks warm (no WebGL), cap active xterm scrollback (e.g., 5,000 lines / byte cap), and evict older parked terminals cleanly without killing PTYs.
10. **Browser tile discarding with `BrowserService` leases:**
    - Memory-pressure + recency-driven discarding for idle `<webview>` tiles, protecting audible, agent-driven, active-form, downloading, and sign-in pages.
    - Integrate wake-and-wait leases directly into `BrowserService`'s per-card action queue so agent browser tools seamlessly rehydrate cold tiles.
11. **CodeMirror 6 editor migration (standalone PR):**
    - Replace Monaco in `FilePreview.tsx` and `FileEditorDrawer.tsx` (~11 MB `dist/` + editor RAM savings) against an explicit parity checklist (languages, themes, find/replace, undo after save, reveal-line, large files, IME, `XyFlowCanvas.tsx:996` wheel check).
12. **GPU process audit:**
    - Profile the 472 MB GPU process (WebGL pool churn, ~30 `backdrop-filter` blurs, wallpaper blur, CSS animations) and set a GPU memory/effect budget.

### Step 4 — Measured Gate for Native / Rust (`feynestd`)
- Re-run Step 0's heavy-workdesk benchmark suite after Steps 1–3.
- **Only proceed to Rust / native extraction if:**
  - Measured traces still breach budgets in main/PTY/VT after Steps 1–3, **OR**
  - You explicitly prioritize **agents surviving app quits and updates** as a product feature.
- If triggered, start with the smallest clean slice: either **`@xterm/headless` in a Node `utilityProcess`** (if terminal replay/memory dominates) or a **minimal Rust PTY supervisor** (raw PTY + bounded replay over authenticated UDS, preserving `window.feynest` and existing xterm.js frontend — no custom renderer or headless monolith).
