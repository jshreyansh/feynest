# Round 3: Sign-Off Verification

Reviewer: Claude (Opus 5.5), 2026-12-18. Follows `claude-round2-verification-review.md`.
Scope: the current working tree on `main`. No production or test files were modified, nothing was built, and nothing was committed. Probes live under `/tmp/r3/`, outside the repo.

---

## 1. Final verdict: **FIX_BEFORE_SHIP**

Every Round 2 item is fixed, and both P0s are gone.

The P1-2 fix brought in a new, confirmed data-integrity regression: the kept transcript gets duplicated (N1 below). The P1-5 minimal-diff change also makes an existing CRLF problem worse (N2). Both fixes are one or two lines. After N1 (and ideally N2) is fixed, this is a **SHIP**.

---

## 2. Checklist

| Item | Result | Evidence |
|---|---|---|
| **P0-1** `wake()` idempotency, plus `CanvasCardLayer` keys | **PASS** | `browserDiscardStore.ts:109-129`: `wake()` returns `s` when the card isn't discarded, is already forced (or isn't forced), and was touched less than 15 s ago. `force` defaults to `true` and the agent path keeps it. `CanvasCardLayer.tsx:68-92`: the prune, wake and touch effects are keyed on the strings `cardIdKey`, `projectedKey` and `immediateKey`. Only projected ids that are in `discarded` are woken, with `{force:false}`. `/tmp/r2/loop-probe.mts`: **2 renders/s** (it was "Maximum update depth exceeded"). `/tmp/r2/wake-probe.ts`: **1 notification, same `forcedAwake` reference**. The new `/tmp/r3/hook-probe.mts` copies the *Round 3* hook chain verbatim with the real store and partition. A projected and discarded card is woken exactly once and not pinned. Re-projecting with the same keys causes 0 wakes. A forced wake plus release settles in 2 renders. |
| **P0-2** Pinch uses a fresh viewport | **PASS** | `XyFlowCanvas.tsx:1068-1077` reads `const current = useCanvasStore.getState().viewport` and passes `current` to both `clampScale` and `zoomAtClientPoint`. No closure `viewport` read is left in the callback, so the deps `[goToOffset, resolveWheelConsumerForEvent]` are now correct. |
| **P1-1** `pendingWrites` guard | **PASS** | `state-persistence.ts:28,64-66,105,121-128`: `load()` skips `updateIndexes` while writes are pending. The counter goes up before queuing and down in `finally`, clamped at ≥0. A failed write sets all three indexes to `null`. Covered by the new test `Round 2 P1-1` (passes). One narrow nit: N4. |
| **P1-2** Bounded `copyMasked` | **PASS, with a regression** | `transcript-keeper.ts:337-363`: `createReadStream(from,{start:0,end:size-1})`, exact `bytesRead`, and it returns `bytesRead` only if `lastByte === 0x0a`, otherwise `0`. The read is correctly bounded. **But the `0` return is stored as a cursor and breaks the next run (N1).** |
| **P1-3** `preferLiveSession` | **PASS** | `terminalRuntimeStore.ts:846-849,893-904`: the warm-parked runtime on another canvas and the `findInactiveCanvasTerminal` path both put `liveSessionId` first. The active canvas keeps the saved id first. Covered by the new test `Round 2 P1-3` (passes). |
| **P1-4** The governor timer survives pan and zoom | **PASS** | `CanvasCardLayer.tsx:65-66,97-153`: `activeMountedIdsRef` is read inside `sweep()`, and the deps are `[hasBrowserCards]`. Hook probe: across **100 pan frames, 0 interval re-creations, 0 `touchMany`, 0 `wake`**. |
| **P1-5** CodeMirror minimal, non-undoable sync | **PASS, with a caveat** | `CodeMirrorEditor.tsx:328-352,526-540`: prefix/suffix diff, `Transaction.addToHistory.of(false)`, `effects: view.scrollSnapshot()`. The new test `Round 2 P1-5` (passes) checks that the cursor stays on line 121 and that undo doesn't bring the reload back. **The CRLF caveat is N2.** |
| P2: `TERMINAL_SCROLLBACK_LINES = 10_000` | **PASS** | `terminalRuntimeStore.ts:241`, used at `:1667`, and asserted in `step3` (`:246`). |
| P2: discard placeholder i18n, plus `{force:false}` manual wake | **PASS** | `BrowserCard.tsx:769,782,788` use `t.browser_paused_memory` and `t.browser_click_to_resume`. Both keys are in `en.ts:2571-2572` and `zh.ts:2509-2510`. A manual click no longer pins `forcedAwake` (this closes Round 2 P2-2). |
| P2: explicit switch guard, plus slimmer `TerminalRuntimeLayer` props | **PASS** | `XyFlowCanvas.tsx:236`: `if (runtime && runtime.canvasId && runtime.canvasId !== activeCanvasId) continue;`. `ensureTerminalRuntime` re-stamps `canvasId` (`:2848`), so a runtime removed on the active desk is still destroyed. The layer now takes only `projects` (`:170-174`, `:1220`). |
| P2: `WorkdeskView` immediate `setNow` | **PASS** | `WorkdeskView.tsx:423` runs before the first `read()` and the 30 s clock. |
| P2: `check-package-size.cjs` dynamic `import()` | **PASS** | `:145-148`: `/(?<![.\w$])import\(\s*["']…["']\s*\)/`. Samples: `await import("ws")` gives `ws`. `ObjC.import("AppKit")`, `x.import()`, `$import()` and template literals all give nothing. On the fresh `dist-electron` (built 18:38 by the parallel build), the externals are `@anthropic-ai/sdk, adm-zip, node-pty, ws`, so there are no false positives. |

---

## 3. New issues found

### N1 (P1, **confirmed, blocks shipping**): after a non-newline-terminated full copy, the next run appends the whole file again
- **Where:** `transcript-keeper.ts:255-262` together with `:363`. When the bounded slice doesn't end on `\n`, `copyMasked` returns `0`. It still writes the partial tail line, followed by `\n`. `copyMaskedIncremental` then stores `{ srcBytes: 0, targetSize: <full copy> }`. On the next run the inode and target size match and `size > 0`, so `appendMaskedDelta(from, to, 0, size)` appends **the entire file** onto the existing copy. The comment says "a subsequent run safely re-copies whole", but no code does that.
- **Repro (`/tmp/r3/transcript-probe.mts`, real `TranscriptKeeper`):**
  - Case 1, agent mid-write: source `{"n":1}\n{"n":2}\n{"n":3,"partial`, then the agent finishes the line, then keep runs again. The target has **7 lines for a 4-line source**: all lines duplicated plus 1 invalid JSON line. This is worse than the Round 2 bug.
  - Case 2 is deterministic, with no race. A subagent `*.meta.json` that is pretty-printed without a trailing newline (the `.json` regex at `:180` lets these through) and **never changes**. Target sizes over runs 1–3 are `51 → 100 → 100` for a 50-byte source, and the target is no longer valid JSON.
- **Fix (one line):** in `copyMaskedIncremental`, when `copiedSrcBytes === 0`, use `delete cursors[cursorKey]` instead of recording a cursor, so the next run does a full atomic copy. The better fix: have `copyMasked` track the offset after the last `\n`, skip the partial tail line, and return that offset. Add both probe cases as tests.

### N2 (P1/P2, confirmed): opening a CRLF file adds a phantom blank line and marks the tile dirty
- **Where:** `CodeMirrorEditor.tsx:396` (no `EditorState.lineSeparator`) together with the `[value]` effect at `:528-540`. CodeMirror stores `\r\n` as `\n`, so on mount `doc.toString() !== value`. The minimal diff splits the `\r\n` pairs: `{from:5,to:17,insert:"\r\nline2\r\nline3\r"}`. That stray `\r` becomes an extra line break. `onChange` then gets `"line1\nline2\nline3\n\n"` (`/tmp/r3/crlf-probe.mts`).
- **Impact:**
  - `FilePreview` (`:209`) and `FileEditorDrawer` (`:86`) mark the file dirty as soon as it opens.
  - While dirty, the tile skips disk reloads from agents (`FilePreview.tsx:218`).
  - Cmd+S writes LF line endings plus an extra blank line.
- **Cause:** this comes from the Monaco → CodeMirror migration. Round 2 missed it (my miss). The full-doc replace used in Round 2 also marked the file dirty and converted line endings. The Round 3 minimal diff adds the phantom line.
- **Fix:** if `value` contains `\r\n`, add `EditorState.lineSeparator.of("\r\n")`, picked when the view is created per path. Then `toString()` round-trips exactly and line endings are kept. As a fallback, normalize `value` with `/\r\n?/g → "\n"` before diffing.

### Nits and follow-ups (none block shipping)
- **N3: the idle clock doesn't track "recently visible".** `lastActiveAt` is refreshed only when `immediateKey` changes (admitted cards stay in `immediate`, so this is rare), or on wake. `touch()` has no callers. A card that has been on screen for an hour and is then panned off can be discarded on the next sweep (≤60 s) if more than 6 are live. Fix: at the start of `sweep()`, call `touchMany(visibleIds ∪ projIds)`.
- **N4: P1-1 failure path.** If write *k* fails while a newer write *k+1* is queued, the indexes are nulled. A read in that window repopulates them from the old disk file, and *k+1* never updates them after it lands. Only invalidate when `pendingWrites === 1`, or re-apply the newest parsed state on success.
- **N5: discard race (pre-existing).** `sweep()` awaits `captureBrowser` before each `discard()`. A card that becomes projected or visible during that await is still discarded, and the keyed wake effect won't fire again until `projectedKey` changes. Re-check `projections` and visibility right before `discard()`.
- **N6 (pre-existing):** the admit effect (`CanvasCardLayer.tsx:157-173`) still depends on the `partition.immediate` array. It costs one extra bail-out render per pan frame (hook probe: 200 renders for 100 frames). Key it on `immediateKey`.
- **N7: a flaky test, not a regression.** `terminal-runtime-store.test.ts` "dragging a tile refits…(SHR-96)" fails with `31 !== 30` under the current machine load. A trace shows the extra fit is the post-spawn `scheduleRuntimeRefresh` `setTimeout(0)` racing the test's 10 ms `spawned()` poll. It fails **4/5 on a clean `git archive HEAD` snapshot (0.54.0)** and 4/5 with the Round 3 `terminalRuntimeStore` edits reverted, so it is pre-existing and timing-dependent. It passed in Round 2 on a quieter machine.

---

## 4. Test results (all run by me on the current tree, Node v26.7.0)

| # | Command | Result |
|---|---|---|
| 1 | `pnpm typecheck` | ✅ exit 0 |
| 1 | `pnpm typecheck:electron` | ✅ exit 0 |
| 1 | `pnpm typecheck:headless` | ✅ exit 0 |
| 2 | `pnpm test:security` | ✅ 3 tests, 3 pass, 0 fail |
| 3 | `pnpm test:browser` | ✅ 174 tests, 174 pass, 0 fail (~122 s) |
| 4 | `pnpm test` (full unit suite) | ⚠️ 2,925 tests, 18 suites: **2,889 pass, 1 fail**, 0 cancelled, 35 todo. The 1 failure is the N7 flake, which also fails on HEAD. All 4 new `Round 2 P0-1/P1-1/P1-3/P1-5` tests pass. |
| 4b | That flaky test alone, 5 runs each | Current tree: 1 pass / 4 fail. HEAD snapshot: 1/4. Round 3 edits reverted: 1/4. |
| 5 | `npx tsx /tmp/r2/loop-probe.mts` | ✅ `{"rendersIn1s":2}` (Round 2: max-depth crash) |
| 5 | `npx tsx /tmp/r2/wake-probe.ts` | ✅ `{"notifications":1,"sameForcedAwakeRef":true}` |
| R3 | `npx tsx /tmp/r3/hook-probe.mts` (Round 3 hook chain) | ✅ 1 wake per discarded projection, nothing pinned; over 100 pan frames, 0 timer resets, 0 touches, 0 wakes |
| R3 | `npx tsx /tmp/r3/transcript-probe.mts` | ❌ N1: 7 target lines for 4 source lines; `.meta.json` goes 51 → 100 bytes, invalid JSON |
| R3 | `npx tsx /tmp/r3/crlf-probe.mts` | ❌ N2: phantom blank line and a dirty tile on open |

**Not checked:** I did not build or pack anything (as instructed), launch the app, or run the e2e suites. Packaging was checked statically against the fresh `dist-electron`.

---

## Round 3b Delta Sign-Off

Date: 2026-12-18. Scope: only the 4 fixes made since the Round 3 report. I made no changes to production or test files, and I did not run `pnpm test` or `pnpm build`.

| Item | What changed | How I checked | Result |
|---|---|---|---|
| **N1** `transcript-keeper.ts:225-273` | The incremental path now requires `prev.srcBytes > 0`. When `copiedSrcBytes === 0` the cursor is deleted, so the next run does a full atomic copy. | Re-ran `/tmp/r3/transcript-probe.mts`. | ✅ Case 1 (agent mid-write): 4 target lines for 4 source lines, 0 invalid JSON lines, cursor at 47/47. Case 2 (`.meta.json` without a trailing newline): target size `51 → 51 → 51`, still valid JSON. Was 7 lines and `51 → 100 → 100`. |
| **N2** `CodeMirrorEditor.tsx:323-338, 397, 414-417, 450-456, 557-569` | The doc is normalized to LF on mount and on external sync. `lineSepRef` re-serializes the doc on `onChange`. `externalSyncAnnotation` stops onChange from firing for external syncs. | New probe `/tmp/r3b/crlf2.mts`, which uses the exported helpers in the same order as the component: mount, `[value]` effect, user edit, value echoed back. | ✅ CRLF, LF and CRLF-without-final-newline files: `mountDiff=null` (no phantom edit, so the tile is not dirty on open), correct line count (no extra blank line), the edited file saves as CRLF byte-for-byte, and the echoed value gives `echoDiff=null` (no loop). |
| **N3/N5** `CanvasCardLayer.tsx:108-123, 144-150` | `sweep()` calls `touchMany(visibleIds)` before picking candidates. After `captureBrowser` returns, it re-checks `projections` and `forcedAwake` before calling `discard()`. | Read the code. | ✅ |
| **N4** `state-persistence.ts:122-127` | On a failed write, the indexes are invalidated only when `pendingWrites <= 1`. That count includes the failing write, so a queued newer write keeps the newer indexes it already applied. | Read the code. | ✅ |

**Tests:** `npx tsx --test tests/step3-perf-optimizations.test.ts`: exit 0, **12/12 pass**. This includes the new `Round 3 N1` and `Round 3 N2` tests.

**Nits (not blocking):**
- The N5 re-check does not re-check *visibility*. A card panned into view during the `captureBrowser` await can still be discarded. It shows its thumbnail until it is woken, which is the same behaviour as before.
- A file with mixed CRLF and LF line endings is saved as all-CRLF after the first user edit. Opening it causes no phantom edit. Monaco also normalized to the main line ending.

**Verdict: SHIP.** N1 and N2 are fixed and verified by probes and tests. N3, N4 and N5 are addressed. No new issues found. The N7 flake is unchanged and was already present.
