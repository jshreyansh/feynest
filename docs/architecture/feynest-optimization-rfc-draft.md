# Feynest 2.0 Optimization Architecture RFC (Draft for Independent Review)

**Status:** Draft — Under Independent Review (Antigravity + Claude + Codex)  
**Date:** 18 Dec 2026 (baseline: `v0.54.0`, commit `196d48ef`)  
**Scope:** Pure systems optimization — **disk space, RAM, workdesk-switch latency, and runtime smoothness**. No new product features or local ML additions right now; make room cleanly for future native capabilities.

> **Update for `v0.54.0` (`5d1cce55`):** T-116 landed `detachAllTerminalRuntimes()` in `src/canvas/canvasSceneIO.ts` so main-process PTYs now stay alive across workdesk switches instead of being killed. However, `captureLiveCanvasScene()` still synchronously runs `serializeAllTerminalRuntimeBuffers()`, renderer xterm instances are still torn down and recreated on switch, and all `<webview>` / Zustand / sync-I/O bottlenecks below remain.

---

## 1. User Goals & Locked Direction

1. **Primary pain:** Feynest uses too much disk space and memory, and switching between heavy workdesks (many terminals, browsers, notes, files) causes noticeable hangs.
2. **Chosen shell direction:** **Hybrid Lean Electron + Standalone Local Rust Daemon (`feynestd` over UDS/IPC)** — keeps 100% of Chromium `<webview>` browser tiles, CDP automation, multi-profile partitions, and the ~143K LOC React UI, while moving heavy backend state/runtime out of Electron's Node main process.
3. **Chosen editor direction:** **Replace Monaco Editor with CodeMirror 6** (~300 KB, instant open, ~100+ MB saved on disk & RAM).
4. **Discipline:** Focus purely on optimization first (no new AI/ML features yet). Every phase must be measured with before/after benchmarks.

---

## 2. Measured Baseline Findings (Antigravity Audit)

Codebase size: ~267K LOC (`src/` 143K, `electron/` 78K, `shared/` 22K, `axiom/` 14K, `headless-runtime/` 4K, `feynest-bridge/` 2.5K, `browse/` 1.7K, `cli/` 1.4K).

### A. Disk Space & Packaging Bloat
- **Electron base (`Electron.app`):** ~282.5 MB (single arch).
- **Duplicate/unnecessary `node_modules` packed into `app.asar`:** `package.json` keeps Vite-bundled UI packages in `dependencies`, and `electron-builder.yml` packs them alongside `dist/` (17 MB) and `dist-electron/` (3.6 MB):
  - `monaco-editor`: **97.7 MB** in `node_modules` **plus** ~11.5 MB already bundled in `dist/assets/` (`ts.worker` 5.7 MB, `editor.main` 3.2 MB, CSS/HTML/JSON/editor workers 2.2 MB).
  - `lucide-react`: **38.3 MB** (already tree-shaken into `dist/`).
  - `@xterm/*`: **10.2 MB**, `geist`: **7.9 MB**, `@xyflow/react`: **3.9 MB**, `react`/`radix-ui`/etc. (already bundled).
  - Unused / non-desktop prod deps: `@aws-sdk/client-s3` (**10.5 MB**, 0 imports in codebase), `playwright` (**14.4 MB**, used only by `browse/` CLI & tests), `@anthropic-ai/sdk` (**8.4 MB**, used only by `agent/`).
  - `node-pty`: **62.7 MB** (multi-platform/arch prebuilds & build artifacts).
- **Bundled memory engine (`resources/memory-engine/`):** **56 MB / arch** (`22 MB` quantized ONNX model + `33–37 MB` `onnxruntime-node` dylib, `92 MB` in repo), currently running CPU-only (`electron/memory-search/load.ts:61-63`).
- **Runtime user-data disk growth:**
  - `state.json` pretty-printed (`JSON.stringify(..., null, 2)`), duplicating the active canvas twice (`workspace.canvases` + top-level mirror `scene` in `src/snapshotBridge.ts:87-96`), embedding up to 200 KB of ANSI scrollback per terminal.
  - `electron/snapshot-history.ts:23-132`: retains **20 full uncompressed copies** of that multi-workdesk JSON.
  - `electron/transcript-keeper.ts`: retains masked session transcript copies (`record/transcripts/`) without bounding/compression.
  - Per-identity Chromium `Partitions/` caches.

### B. Workdesk-Switch Hangs (Exact Root Causes Found)
1. **Synchronous UI-thread scrollback serialization:** `captureLiveCanvasScene()` (`src/canvas/canvasSceneIO.ts:130-148`) runs `serializeAllTerminalRuntimeBuffers()` (`src/terminal/terminalRuntimeStore.ts:2980-2996`), synchronously walking every terminal's **50,000-line** xterm buffer (`line 1496`).
2. **Nuclear teardown on switch:** `applyCanvasSceneToLive()` (`src/canvas/canvasSceneIO.ts:161`) calls `destroyAllTerminalRuntimes()`, destroying every xterm instance, WebGL context, and PTY on the outgoing workdesk.
3. **8 sequential unbatched Zustand store swaps** (`src/canvas/canvasSceneIO.ts:165-194`) causing cascading React + `@xyflow/react` re-renders.
4. **Thundering-herd `<webview>` mount storm:** `src/canvas/CanvasCardLayer.tsx:79-104` unmounts all outgoing `<webview>`s and simultaneously mounts **every** incoming `<webview>` (including off-screen ones and `visibility: hidden` ones in Grid mode), spawning N Chromium renderer processes at once.
5. **No terminal virtualization:** `src/terminal/terminalRuntimePolicy.ts:10-19` unconditionally returns `"live"` for every terminal regardless of viewport visibility.
6. **Main-process sync I/O stalls:**
   - Every 5s autosave (`src/App.tsx:286-319`, `src/snapshotState.ts:110-118`) pretty-prints the whole multi-workdesk JSON on the UI thread, sends it over IPC, and `electron/state-persistence.ts:58-66` calls `JSON.parse()` on the whole string again + `fs.writeFileSync` synchronously on the main thread.
   - `electron/git-watcher.ts:3` uses `execSync` for git resolution on the main thread.
   - 180+ `fs.*Sync` calls across `electron/` (`usage-collector.ts`: 36, `skill-manager.ts`: 29, `main.ts`: 20, `memory-store.ts`: 16, `session-discovery.ts`: 13).
   - `src/workdesk/browserSnapshots.ts:14-42` calls `webview.capturePage().toDataURL()` (full PNG base64) on every browser card on a timer while Grid/Overview is open.
   - `App.tsx` 5s worktree polling.

### C. Memory (RAM) Hotspots
- **xterm.js 50,000-line scrollbacks:** ~30–60 MB V8 heap per terminal (10 terminals = 300–600 MB). Even `src/terminal/WtermTile.tsx:24,72-95` sets 50,000 lines with a separate WASM instance per tile.
- **Unbounded live `<webview>` guests:** 50–250 MB per card, never frozen/discarded when hidden or in inactive workdesks.
- **Monaco Editor:** 100–250 MB when opened (`ts.worker`).
- **Electron + Main Node + ONNX utility process:** ~250–450 MB baseline.

---

## 3. Proposed 4-Phase Optimization Plan

### Phase 0 — Bundle & Dependency Diet (`-250 to -300 MB` disk space)
1. **Fix `package.json` + `electron-builder.yml`:** Exclude already-Vite-bundled UI deps from `app.asar`, delete dead `@aws-sdk/client-s3`, move `playwright` and `@anthropic-ai/sdk` out of Electron app prod deps, prune non-target platform prebuilds in `node-pty`.
2. **Swap Monaco Editor → CodeMirror 6:** Replace Monaco in `src/files/FilePreview.tsx` and `src/components/FileEditorDrawer.tsx` (~300 KB bundle, <10 MB RAM, keeping syntax highlighting, themes, dirty tracking, save, and reveal-line).
3. **Audit runtime disk cleanup:** Bound/compress `transcript-keeper.ts` copies, stop storing duplicate `scene` mirror in `state.json`, add safe cache/snapshot retention limits.

### Phase 1 — Kill Workdesk-Switch Hangs & Slash RAM by 60%+ (Electron/TS)
1. **Non-destructive workdesk switching:** Remove `destroyAllTerminalRuntimes()` and `serializeAllTerminalRuntimeBuffers()` from `canvasSceneIO.ts`. Park terminal runtimes off-DOM across switches (releasing WebGL contexts cleanly without killing PTYs). Batch store updates atomically.
2. **Terminal RAM cap + viewport culling:** Lower renderer xterm scrollback from `50,000` → `5,000` lines with a disk-backed ring buffer in main for deep history; update `terminalRuntimePolicy.ts` so off-screen/inactive terminals actually park.
3. **Arc-style Browser Tile Freezing & Discarding:**
   - LRU live-browser governor (e.g., max 4–6 live Chromium guests; pin visible, audible, and agent-driven tiles Hot via `BrowserService`).
   - Replace `browserSnapshots.ts` periodic PNG polling with one-shot WebP thumbnails cached on disk when leaving a tile.
   - Inactive-workdesk & off-screen browsers mount as lightweight WebP placeholders (0 MB Chromium RAM) and rehydrate lazily on click or agent tool call.
   - Evaluate migrating `<webview>` → `WebContentsView` (main-process owned, zero reload across Canvas ↔ Grid panel moves).
4. **Async SQLite WAL persistence + main-thread unblocking:**
   - Migrate `state.json` + 20 uncompressed JSON snapshots to SQLite WAL (via built-in `node:sqlite`, using a schema `feynestd` will directly adopt in Phase 2).
   - Incremental delta writes (<0.5 ms async) + compressed undo snapshots.
   - Replace `execSync` in `git-watcher.ts` and hot `fs.*Sync` loops in `electron/` with async I/O; audit `App.tsx` 5s worktree poll.

### Phase 2 — Extract `feynestd` (Standalone Local Rust Daemon over UDS/IPC)
Incremental vertical slices (Electron stays green and shippable at every step):
- **Slice 2A — PTY + Native VT Multiplexer (`portable-pty` + `libghostty-vt` / `alacritty_terminal` + `mmap` scrollback):**
  - Removes `node-pty` (62.7 MB) and all JS VT parsing; terminals drop to ~2–3 MB RAM each and survive UI reloads/crashes natively.
  - Streams compact binary dirty-cell diffs over UDS / shared memory to a thin Canvas2D/WebGPU terminal viewport.
- **Slice 2B — Native File/Git Watchers & Fast Search (`notify` FSEvents + `gix` + `ripgrep`):**
  - Moves `file-tree-watcher`, `git-watcher`, `git-diff`, session scanning, and file search off Electron main into Tokio threads.
- **Slice 2C — Unified Core Convergence:**
  - `feynestd` owns SQLite WAL directly (`rusqlite`), subsumes `feynest-bridge/native/feynest-mcp.c` and `headless-runtime/`, unifying Desktop, CLI, MCP, and Headless into one ~10 MB native daemon.

### Phase 3 — Measurement-Driven Deep Optimization (Only If Benchmarks Still Demand It)
- Re-benchmark heavy 100+ node canvases; only introduce a Rust/WASM spatial/canvas layer if React/`@xyflow/react` remains a measured bottleneck.
- Optimize existing `resources/memory-engine` (`56 MB/arch` CPU ONNX) to native Apple CoreML/Metal inside `feynestd` (pure size/speed optimization, no new ML features).

---

## 4. Questions for Independent Reviewers (Claude & Codex)

Please do your own independent verification in this repo (`/Users/openclaw/tacit`) and critique this plan ruthlessly:
1. **Fact-check & blind spots:** Are any of the measurements, assumptions, or root causes above wrong, overstated, or missing bigger bottlenecks in the actual codebase? (Check `electron/`, `src/`, `package.json`, `vite.config.ts`, `electron-builder.yml`, `App.tsx`, `XyFlowCanvas.tsx`, `WorkdeskView.tsx`, `BrowserCard.tsx`, `pty-manager.ts`, `transcript-keeper.ts`, etc.)
2. **Ordering & ROI critique:** Would you reorder phases, cut any work that's low-ROI or over-engineered, or add high-ROI optimizations we missed?
3. **Architecture & risk critique of `feynestd` (Rust daemon) + Phase 1:**
   - What are the hidden traps with non-destructive workdesk switching, browser discarding vs `BrowserService` / agent tools / `WebContentsView`, SQLite WAL migration, and CodeMirror 6?
   - For `feynestd`: what is the cleanest boundary, IPC protocol, build/codesigning/notarization story on macOS (both `arm64` & `x64`), and is replacing xterm.js with custom binary cell-diff rendering worth the complexity vs `libghostty-vt` / Ghostty / xterm?
4. **Alternative / bolder ideas:** Is there a better, cleaner, or faster systems design we haven't considered?
