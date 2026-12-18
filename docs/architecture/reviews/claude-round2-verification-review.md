# Round 2 — Independent Verification Review: Steps 0–3 Perf & Packaging

Reviewer: Claude (Opus 5.5), independent adversarial pass, 2026-12-18
Scope: uncommitted working tree on `main` (`git diff HEAD` + untracked files listed in the brief). No production or test files were modified; nothing was committed. Two probe scripts were written under `/tmp/r2/` (outside the repo).

---

## 1. Verdict: **FIX_BEFORE_SHIP**

All typechecks and every test run pass: the full unit suite (2,921 tests), the security and browser suites, and the targeted regression files. But the diff has two P0 regressions that no test catches. Opening any browser in Grid view sends `CanvasCardLayer` into an update loop, and React kills it with "Maximum update depth exceeded" (I reproduced this). Trackpad pinch and Cmd+wheel zoom now use a stale viewport. Both fixes are small and local, so neither needs a redesign. Fix them, plus the P1s below, before releasing 0.55.

---

## 2. P0 — Critical bugs / regressions (must fix before shipping)

### P0-1. Grid view + any projected browser → infinite update loop → app crash
- **Where:** `src/canvas/CanvasCardLayer.tsx:41-75` together with `src/stores/browserDiscardStore.ts:113-120`.
- **Mechanism:** the effect at `:68-75` (deps `[browserCardMap, projections, partition.immediate]`) calls `store.wake(id)` for every projected id. `wake()` always returns new `forcedAwake` and `lastActiveAt` objects, even when the card is already awake. The component subscribes to `forcedAwake`, so each `wake()` causes this chain:
  1. `priorityIds` (`:41`, deps `[projections, forcedAwake]`) gets a new Set.
  2. `partition` (`:46`) is recomputed, so `partition.immediate` is a new array.
  3. The effect runs again and calls `wake()` again. The loop never ends.
- **Proof (reproduced):** `/tmp/r2/loop-probe.mts` copies the exact hook chain and uses the **real** `useBrowserDiscardStore` and `partitionBrowserCardsForMount` with jsdom and React 19.2.5. With one projected card it throws `Error: Maximum update depth exceeded` after about 55 renders. A store probe (`/tmp/r2/wake-probe.ts`) confirms that calling `wake("card-a")` twice notifies subscribers twice and returns a different `forcedAwake` reference.
- **Impact:** `projections` is non-empty whenever a browser is laid over its tab or panel in Grid view (T-111, `WorkdeskTab.tsx:574`, shipped in 0.53). The only error boundary is the top-level one in `src/main.tsx:10`, so the whole window falls to the error screen. Even if React did not throw, the renderer would be pinned at 100% CPU. That is the opposite of what this change set is for.
- **Fix:**
  1. Make `wake()` a no-op when nothing would change: the card is not in `discarded`, is already in `forcedAwake`, and `lastActiveAt` is recent. Return `s` in that case.
  2. In `CanvasCardLayer`, call `wake` only for projected ids that are actually in `discarded`. Don't put `partition.immediate` (an array rebuilt on every viewport change) in an effect's dependency list. Key it on a stable string such as `partition.immediate.join("|")`.
  3. Add a regression test that mounts the hook chain with one projection, as in the probe.

### P0-2. Pinch and Cmd+wheel zoom read a stale `viewport` closure
- **Where:** `src/canvas/XyFlowCanvas.tsx:1066-1072` (the pinch branch of `handleWheelCapture`); deps at `:1107-1110`.
- **Mechanism:** the diff removed `viewport` from the `useCallback` deps, but the pinch branch still reads the closure variable (`clampScale(viewport.scale * scaleFactor)`, `zoomAtClientPoint({ ..., viewport })`). The callback is rebuilt only when `goToOffset` or `resolveWheelConsumerForEvent` change. Those depend on `focusableList`, which depends on `nodes` and `browserCardMap`, and on `collectDomScrollRoom` (deps `[]`). None of these change on pan or zoom. Only the pan branch was moved to `useCanvasStore.getState().viewport` (`:1093`).
- **Impact:**
  - Each pinch event computes from the same old scale, so zoom stops accumulating and stays near one step.
  - After any wheel pan, the next pinch snaps x and y back to the old position, so the canvas teleports.
  - This is the core zoom gesture of the canvas.
- **Fix:** in the pinch branch, read `const current = useCanvasStore.getState().viewport;` and use `current` in place of `viewport`, as the pan branch already does. Then the dependency removal is correct. Add a test that sends two pinch events and checks that the scales compound.

---

## 3. P1 — Medium risks / edge cases (should fix)

### P1-1. `StatePersistence.load()` can roll the in-memory indexes back to stale disk state while an async save is in flight
- **Where:** `electron/state-persistence.ts:62` (`load()` → `updateIndexes`) together with `:101-103` (`saveAsync` updates the indexes right away, then writes later).
- **Scenario:**
  1. An autosave adds a folder to a workdesk. `saveAsync` sets `folders`, `ids` and `terminals` from the **new** state and queues the write.
  2. Before the rename lands, main calls `statePersistence.load()`. Call sites: `savedTaskTerminal` at `main.ts:1886` and the saved-terminals reader at `main.ts:2005`.
  3. `load()` reads the **old** file and overwrites the indexes with it.
  4. `workdeskFolders()` (the extra roots for file access, used by `FileTiles` and file search at `main.ts:560`, `:1041`, `:1108`) and `knownTerminalIds()` (used by the orphan sweep) stay stale until the next autosave. With no further edits, that may not happen for a long time.
- **Why it's new:** the old code set the caches to `null` after a **synchronous** write, so the next read always saw the new file.
- **Fix:** in `load()`, don't update the indexes while writes are pending (keep a `pendingWrites` counter, incremented in `saveAsync` and decremented in `finally`). Or treat the last-saved state as the only source of truth and stop updating the indexes from `load()`. If the write fails, also roll the indexes back, or set them to `null`.

### P1-2. Transcript keeper: the cursor is recorded from a `stat` taken *before* reading, but the read is not bounded to that size
- **Where:** `electron/transcript-keeper.ts:327-339`. `srcStat` is taken first, then `createReadStream(from)` reads to the *current* EOF, then the function returns `srcStat.size` as the cursor.
- **Scenario:** a large session file (the case this optimization targets) takes seconds to copy. The agent keeps writing during the copy, because `keep()` runs at the end of a run and sessions continue.
  - Lines written between the stat and EOF are copied now, and copied again by the next `appendMaskedDelta` from `srcStat.size`. That leaves duplicate JSONL records.
  - If the read reaches a half-written last line, readline returns it as a line and it is written with `\n`. The next delta then appends the completed line too, leaving a truncated, invalid JSON line in the kept copy.
  - Before this change both problems fixed themselves on the next full copy. Now they are permanent, because later runs only append.
- **Fix:** bound the read with `createReadStream(from, { start: 0, end: srcStat.size - 1 })`. Write only complete lines and return the offset just after the last `\n` within that range, which matches `appendMaskedDelta`. Add a test that appends to the source between the stat and the read, for example through a stubbed stream.

### P1-3. Background-workdesk sleep prefers the *saved* sessionId over main's live one
- **Where:** `src/terminal/terminalRuntimeStore.ts:847`: `terminal.sessionId || options.liveSessionId`.
- **Scenario:** for terminals on background workdesks (`findInactiveCanvasTerminal`), `terminal.sessionId` comes from the scene saved when the user switched away. No renderer session capture runs for them after that. If the agent's session changes in the background (`/clear`, `/resume`, compaction into a new session), the agent sleeper builds a launch that resumes the **old** session. On wake, the agent silently loses its current conversation.
- **Fix:** for the background path, put the live id first: `options.liveSessionId || terminal.sessionId`. Main's telemetry is authoritative. Keep the current order for active runtimes only if their `meta` is known to be current. Add a test where the saved and live session ids differ.

### P1-4. The browser discard governor rarely runs, and its interval is torn down on every viewport frame
- **Where:** `src/canvas/CanvasCardLayer.tsx:134`: deps `[browserCards.length, activeMountedIds]`.
- **Scenario:** `activeMountedIds` is derived from `partition`, which depends on `viewport`. Every pan or zoom frame therefore clears and re-creates the 60 s `setInterval`. Anyone who touches the canvas more than once a minute resets the clock, so the sweep never fires. The prune and touch effect at `:68-75` also runs every frame. Separately from P0-1, this cancels most of the memory benefit of Step 3.
- **Fix:** keep `activeMountedIds` in a ref that is read inside `sweep()`. Make the interval effect depend only on whether there are any browser cards (`browserCards.length > 0`).

### P1-5. CodeMirror's external-value sync moves the cursor and scroll to line 1 and leaves an undo entry
- **Where:** `src/files/CodeMirrorEditor.tsx:497-505`. On every external `value` change the whole document is replaced (`{from: 0, to: current.length}`).
- **Proof:** a probe against `@codemirror/state` with the cursor on line 121 showed that after an external edit on line 5, the cursor is at offset 0, line 1. The brief's claim of "external value sync without cursor jumps" does not hold.
- **Scenario:** `TextPreview` reloads from disk whenever an agent writes the file and the tile has no unsaved edits (`FilePreview.tsx:217-240`). A user reading a file that an agent is editing gets thrown to the top on every write. The reload is also undoable: Cmd+Z brings back the pre-reload text and marks the tile dirty, so a following Cmd+S overwrites the agent's write. Monaco through `@monaco-editor/react` also pushed an undo stop, so that part matches the old behaviour, but the cursor jump is new.
- **Fix:**
  - Compute the minimal change: the common prefix and suffix, then a single replace of the middle.
  - Annotate the transaction with `Transaction.addToHistory.of(false)`.
  - Optionally keep `scrollSnapshot()` and dispatch it back after the change.

---

## 4. P2 — Minor polish and follow-ups

1. **Hard-coded English in the discard placeholder.** `BrowserCard.tsx:782,788` ("Paused to save memory", "Click to resume") skip `useT()`, and the app ships `zh.ts`. Add i18n keys.
2. **`forcedAwake` never clears after a manual wake.** A click at `BrowserCard.tsx:769`, or a projection wake, sets `forcedAwake` permanently. Only the agent flow's `sleepBrowserTile` or a later discard clears it, and the sweep treats `forcedAwake` as "driven". So any card the user woke by hand can never be discarded again. Clear it after the guest registers, or after an idle window.
3. **Discard can lose page state.** Discarding unmounts the `<webview>`, so form input, SPA state and back/forward history are gone. "Idle" means "not visible for 5 minutes". Consider protecting pages that have form edits or a `beforeunload` handler, the way Chrome's tab discarding does.
4. **Switch guard depends on batching.** `XyFlowCanvas.tsx:234`: the "don't destroy on switch" guard relies on React batching the `activeCanvasId` and `projects` updates into one render. That holds today because both are set synchronously in `switchCanvas` and `applyCanvasSceneToLive`. If either ever becomes async, the next render would call `destroyTerminalRuntime` on every **warm-parked** runtime, which still lives in the registry, and kill those PTYs. Before this change those runtimes were already detached, so the same call was a harmless no-op. Make the guard explicit: skip ids whose `runtime.canvasId !== activeCanvasId`.
5. **Warm-parked runtimes can leak.** If a terminal on a background, warm-parked workdesk leaves its scene (closed through the API, or moved to another workdesk), nothing destroys its renderer runtime. `TerminalRuntimeLayer` only manages the active canvas, and the switch-back render skips destroys. The xterm buffer and output handler stay in memory until LRU eviction.
6. **Stale `now` in the Grid overview.** `WorkdeskView.tsx:423-431`: `now` is no longer set when Grid mode is entered. `WorkdeskView` is always mounted (`App.tsx:1631`), so `now` can be hours old and the "running · Nm" labels are wrong for up to 30 s. Call `setNow(Date.now())` once when the effect starts.
7. **Scrollback cut from 50,000 to 5,000 lines.** `TERMINAL_SCROLLBACK_LINES` (`terminalRuntimeStore.ts:241`) is a 10× reduction. Find and scroll-back over long agent runs lose most of their history. This is a product decision that needs explicit sign-off, not only a perf note.
8. **WebGL cap of 8 may churn on dense workdesks.** `MAX_WEBGL_CONTEXTS = 8` (was 16): with 9 or more on-screen terminals, focus changes can bounce contexts in and out (rebuilding the atlas each time). Watch the `webgl_acquire_*` diagnostics after release.
9. **Switch-time scrollback is now the raw output stream.** With `skipLiveSerialization` on switch, the background scene's scrollback is the clamped raw output stream (`readPreviewAnsi`), not a serialized screen. Full-screen TUIs will restore less cleanly after a restart. This is acceptable but should be documented.
10. **Fewer redraw nudges on reattach.** `needsRedraw()` limits SIGWINCH nudges to truncated or alt-screen replays. Inline TUIs such as Claude Code (Ink, main screen) no longer get a nudge on reattach. This is fine while the size is unchanged, because a resize sends its own SIGWINCH. Watch for garbled reattaches.
11. **Transcript cursors are never pruned.** `.cursors.json` keeps entries for subagent files and forgotten sessions forever. Prune entries whose target no longer exists.
12. **The package-size gate doesn't see dynamic imports.** `scripts/check-package-size.cjs:138-143` matches only static `import` and `require`, not `import("pkg")`. I grepped the current `dist-electron` and found only builtins (plus one string literal, `"AppKit"`), so nothing is missed today, but the regex should cover dynamic imports.
13. **Pre-existing, not introduced here: `dist-cli/browse.js` can't find `playwright`.** It is shipped to `Resources/cli` with `playwright` external and can't resolve it outside app.asar. Now that `playwright` is banned and a devDependency, this is official. Confirm `browse` is not expected to work in packaged builds.
14. **Memory engine cold start after idle.** After the 5-minute idle shutdown, the first search pays a cold model load. Consider a warm-up on app focus, or a longer idle timeout when the machine is on AC power.
15. **`TerminalRuntimeLayer` still re-renders on every pan.** It still receives `viewport`, `rightPanelCollapsed` and `rightPanelWidth` as props, so it re-renders every pan frame even though no effect uses them any more. Remove the props.

---

## 5. Independent test results

All commands were run by me in `/Users/openclaw/tacit` on the current working tree (Node v26.7.0).

| # | Command | Result |
|---|---------|--------|
| 1 | `pnpm typecheck` | ✅ exit 0 |
| 1 | `pnpm typecheck:electron` | ✅ exit 0 |
| 1 | `pnpm typecheck:headless` | ✅ exit 0 |
| 2 | `pnpm test:security` | ✅ 3 tests, 3 pass, 0 fail |
| 3 | `pnpm test:browser` | ✅ 174 tests, 174 pass, 0 fail (~122 s) |
| 4 | `npx tsx --test` on 26 targeted files¹ | ✅ 228 tests (7 suites), 228 pass, 0 fail |
| 4b | `pnpm test` (full unit suite, including step1–3 and package-allowlist) | ✅ 2,921 tests, 2,886 pass, 0 fail, 0 cancelled, 35 todo |
| P0-1 probe | `npx tsx /tmp/r2/loop-probe.mts` (real discard store + mount-order logic, jsdom, React 19.2.5) | ❌ `Maximum update depth exceeded` with 1 projected card |
| P0-1 probe | `npx tsx /tmp/r2/wake-probe.ts` | ❌ repeated `wake()` notifies again and returns a new `forcedAwake` reference |
| P1-5 probe | `node -e` against `@codemirror/state` | ❌ cursor on line 121 → line 1 after the external full-doc sync |
| Pkg | dynamic bare `import()` scan over `dist-electron/*.{js,cjs}` | ✅ builtins only (plus the `"AppKit"` string literal) |

¹ `package-allowlist`, `step1/2/3-perf-optimizations`, `terminal-runtime-store`, `workdesk-switch-pty`, `pty-reattach`, `agent-sleep`, `transcript-keeper`, `snapshot-state`, `autosave-persistence`, `notch-island`, `canvas-xyflow-rewrite`, `file-tiles`, `zoom-target`, `terminal-wheel-routing`, `scene-delete-actions`, `scene-card-actions`, `workdesk-view-store`, `canvas-focus`, `memory-search`, `memory-service`, `pty-manager`, `pty-sleep`, `secret-mask`, `terminal-runtime-policy`.

**Coverage gap:** neither P0 is exercised by any test. The step2 and step3 tests check the discard store's state transitions and policy selection, but not the `CanvasCardLayer` effect wiring or the pinch-zoom path.

**Not checked:** I did not build or launch the app, run `release:mac`, or run `test:browser-e2e` or `test:context-e2e`. The packaging allowlist was checked statically and with the unit test, not against a freshly packed `.app`.

---

## 6. Verified solid

- **Quit and flush ordering.** `state:save` now returns `saveAsync`'s promise, which resolves only after `rename`. The renderer's flush handler (`App.tsx:325-343`) awaits that before `notifyFlushComplete`, so `will-quit` → `requestFinalFlushAndWait` destroys PTYs only after the final write has landed. Writes are serialized through `writeQueue`, the queue survives a failed write (`.catch(() => {})`), and IPC ordering keeps an in-flight autosave ahead of the flush save. `held` still refuses saves synchronously, so `refusedUnopened` keeps working. Each write is atomic (tmp + rename). If the 3 s timeout fires mid-write, the old file is left intact.
- **Snapshot history index.** `list()` checks `index.json` against the `entry-*.json` ids and rebuilds when they disagree. The `savedAt` path-traversal guard is kept in both `append` and `appendAsync`. Writes are serialized, and pruning plus the index update are synchronous, so there is no interleaving.
- **Centralized PTY output dispatch.** `setPtyId` moves the handler-map entry when the ptyId changes, and the dispatcher checks `runtime.ptyId === ptyId && !disposed`. Teardown removes the entry and releases the shared listener when the map is empty. Warm-parked runtimes keep receiving output, as intended.
- **Shared telemetry ticker.** One interval, with per-runtime due times that match the old fast/slow logic. It skips runtimes that have not started and is released when the registry is empty.
- **Warm parking and LRU.** Parking releases WebGL. Eviction detaches and keeps PTYs alive (T-116). `destroyAllTerminalRuntimes`, `detachAllTerminalRuntimes` and `destroyTerminalRuntimesById` keep `warmParkedWorkdesks` consistent. `ensureTerminalRuntime` restores `ptyId`, status and sessionId after `useTerminalRuntimeStateStore.reset()`, which covers all three fields the store holds. Deleting a background workdesk destroys only its own runtimes.
- **`destroy-by-terminal` now calls `telemetryService.detachSessionSource`**, which pairs correctly with keeping the session watch alive on detach.
- **Memory engine idle shutdown.** The timer is cleared on every `process()` call, re-armed only after a reply with nothing pending, and `unref`'d. The exit handler ignores a child it has already replaced, so there is no race on respawn.
- **Notch adaptive polling.** The timer chain is cleared on `stop` and `dispose`. `pollCursor` makes no synchronous `applySurface` → `startCursorWatch` call (`setHovering` doesn't change the surface; expand and collapse happen in async timers), so the chain can't double up.
- **`BrowserService.drive` wake-and-wait.** The permission check runs *before* the wake. The loop is bounded (30 × 150 ms) and re-checks that the card still exists, and the `binding` null guard was added.
- **Packaging.** UI libraries moved to devDependencies. The asar allowlist covers every static external in `dist-electron` (`node-pty`, `adm-zip`, `@anthropic-ai/sdk` and its dependency tree, the `electron-updater` tree, `ws`). The afterPack gate is chained correctly after the memory-engine check.
- **Disk caps.** `disk-cache-size` (128 MB) and `media-cache-size` (64 MB) are set before `app.ready`.
- **Overview polling.** `useBrowserSnapshots` and `WorkdeskView` tails are single-flight, pause when `document.hidden`, skip unchanged state and clean up correctly. JPEG thumbnails fall back to PNG.
- **Removing per-tile `backdrop-filter`** (`index.css`) is safe. Opaque mixed backgrounds keep the far labels and sticky headers legible.
- **CodeMirror editor.** It mounts only after content has loaded, in both the drawer (`!loading`) and the tile (`content !== null`). Cmd+S, `revealLine`, readOnly, wrap and theme are reconfigured in place. The language grammar load is cancelled on a path change. Esc is not swallowed while `.cm-panel` has focus. Wheel routing moved to `.cm-scroller`. Monaco's worker environment import was removed cleanly.
