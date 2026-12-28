# Featherweight Feynest — Living Paper (T6) & Stillness-by-Default (T8) Architecture Spec

Prepared from a full read-only audit of `/Users/openclaw/tacit` (Electron `^41.0.2` / Chromium 146, Design System v1.0 frozen, Platform Boundary `window.feynest`).

---

## 0. Current Codebase Diagnosis (Why Weight & WindowServer CPU Spike Today)

1. **Split, uncoordinated live caps:**
   - Browsers: `BROWSER_SOFT_LIVE_LIMIT = 6`, `BROWSER_IDLE_DISCARD_MS = 5m`, sweep every `60s`, never discards visible tiles (`src/stores/browserDiscardStore.ts:5-7,50-78`; `src/canvas/CanvasCardLayer.tsx:21,95-161`).
   - Artifacts: separate `ARTIFACT_SOFT_LIVE_LIMIT = 6`, `USED_PAGE_KEEP_MS = 5m`, every visible artifact auto-mounts `<webview>` with its own host origin (`feynest-artifact://<key>`), forcing one process each (`src/artifacts/livePages.ts:15-43`; `src/artifacts/ArtifactFrame.tsx:59,90-97`; `src/artifacts/ArtifactTile.tsx:41-44`).
   - Result: 4 browsers + 6 artifacts = **10 live Chromium processes simultaneously**; neither limit ever fires.
2. **Renderer-side snapshot limitations & memory leaks:**
   - `src/workdesk/browserSnapshots.ts:20-37` calls `webview.capturePage()` in the sandboxed renderer and MUST use `toDataURL()` (PNG!) because `toJPEG()`/`toPNG()`/`toBitmap()` fatally crash sandboxed renderers (`SIGTRAP` / `Empty MaybeLocal`). Storing base64 PNG strings in React/Zustand (`browserDiscardStore.ts:25-28`, `browserSnapshots.ts:116`) pins huge strings in V8 heap and forces Blink to keep decoded bitmaps resident.
   - `BrowserCard.tsx:772-796` renders discarded tiles at `opacity-45` behind a centered modal box ("Paused to save memory / Click to resume") — visually noisy, drops scroll position, and swallows the user's first click.
3. **Agent off-screen wake forces WindowServer compositing:**
   - `src/browser/browserDriving.ts:98-114` + `src/index.css:3998` (`[data-browser-card][data-awake="1"]`) pulls off-screen/Grid-hidden browser `<webview>`s into the main viewport at `opacity: 0.01; z-index: -1; visibility: visible`, AND `RenderThrottlingCoordinator` (`electron/render-throttling-coordinator.ts:81-118`) disables `setBackgroundThrottling(false)` on the **entire `mainWindow`** so Chromium composites hidden agent pages + all window animations at full display refresh rate.
4. **Animation & compositor tax:**
   - Exactly **25 CSS `infinite` animations** across `src/`, plus un-stepped Tailwind `animate-spin`/`animate-pulse`/`animate-bounce`, an **unconditional 60–120 Hz `requestAnimationFrame` loop in `src/pet/PetOverlay.tsx:163-231`**, indefinite SVG SMIL `<animateMotion repeatCount="indefinite">` in `src/canvas/ConnectionLayer.tsx:917`, permanent `will-change: width, height` on `.tc-seat` (`src/index.css:2063`), and per-label `backdrop-filter: blur(4px)` on canvas labels (`src/canvas/WorktreeLabelLayer.tsx:294`, `src/canvas/SpatialWaypointsLayer.tsx:278`).

---

## 1. Track T6 — Living Paper State Machine & Unified Lease Broker Spec

### 1.1 Module Ownership & Platform Boundary (`docs/architecture/platform-boundary.md`)

- **New renderer modules (T6):**
  - `src/surfaces/types.ts` — shared T6 -> T8 contract (published at end of Wave 0 by T0).
  - `src/surfaces/leaseBroker.ts` — single unified Zustand + pure-planner broker replacing `BROWSER_SOFT_LIVE_LIMIT` (`browserDiscardStore.ts`) and `ARTIFACT_SOFT_LIVE_LIMIT` (`livePages.ts`).
  - `src/surfaces/paperStore.ts` — metadata for disk-backed paper pictures (`feynest-paper://`), scroll positions, and capture sequence numbers.
  - `src/surfaces/SurfacePaperOverlay.tsx` — shared double-buffered paper `<img>` + Quiet Stale Indicator + context menu for both `BrowserCard.tsx` and `ArtifactTile.tsx`.
- **New main-process modules (T6, wired via T0 in `electron/main.ts` / `electron/preload.ts` / `src/types/index.ts`):**
  - `electron/surface-lifecycle.ts` — main-process freeze/unfreeze, `GuestDebuggerHub` (shared CDP attach/detach with `PageDriver`), paper capture/resize/JPEG-WebP disk store, `feynest-paper://` protocol handler, and off-paint agent `BrowserWindow` pool.
- **Feature flag (Section 4.5 rollback):** `preferences.experimental.livingPaper` (or env `FEYNEST_LIVING_PAPER=0` kill-switch). When `false`, `leaseBroker` delegates transparently to legacy `browserDiscardStore` + `livePages` caps with zero behavioral regression.
- **Typed Preload API (`window.feynest.surface`, strict least-privilege, `isMainWindowSender(event)` validated):**
  ```ts
  surface: {
    capturePaper(args: { surfaceId: string; workdeskId: string; webContentsId: number; maxWidth?: number; quality?: number }): Promise<{ url: string; width: number; height: number; capturedAt: number; bytes: number } | null>;
    setLifecycleState(args: { webContentsId: number; state: "active" | "frozen" }): Promise<{ ok: boolean; mode: "cdp-frozen" | "throttled-hidden" }>;
    getGuardSignals(webContentsId: number): Promise<MainGuardSignals>;
    getPaperUrl(args: { workdeskId: string; surfaceId: string }): Promise<{ url: string; capturedAt: number } | null>;
    deletePaper(args: { workdeskId: string; surfaceId: string }): Promise<void>;
    onGuardChanged(cb: (payload: { webContentsId: number; signals: MainGuardSignals }) => void): () => void;
    onPaperUpdated(cb: (payload: { surfaceId: string; workdeskId: string; url: string; capturedAt: number }) => void): () => void;
  }
  ```

### 1.2 Shared Lease Contract (`src/surfaces/types.ts` — T6 -> T8 Interface)

```ts
export type SurfaceKind = "browser" | "artifact";
export type SurfaceState = "paper" | "waking" | "live" | "frozen" | "agent-offpaint";
export type LeaseOwner = "none" | "user" | "agent" | "pinned" | "grid";

export interface SurfaceGuardFlags {
  audible: boolean;              // isCurrentlyAudible() / audio-state-changed
  mediaPlaying: boolean;         // media-started-playing without media-paused
  webrtcOrCapture: boolean;      // active mic/cam/screen-share permission or MediaStream
  activeDownload: boolean;       // pageEvents progressing download
  authOrLoginInProgress: boolean;// secretLocks, manualLoginDraft, saveOffer, OAuth child window, Chrome sync, password focus
  formDirty: boolean;            // boolean-only preload input/change flag (NEVER reads values!) or artifact unsaved
  devtoolsOpen: boolean;         // webContents.isDevToolsOpened()
  agentActive: boolean;          // BrowserService lease/read/write/ask/hold
  pinnedLive: boolean;           // user explicitly pinned tile live
  gridProjected: boolean;        // currently projected in Grid tab/panel
}

export interface SurfaceRecord {
  id: string;                    // `browser:${cardId}` | `artifact:${tileId}`
  kind: SurfaceKind;
  workdeskId: string;
  state: SurfaceState;
  leaseOwner: LeaseOwner;
  inViewport: boolean;
  zoomedOut: boolean;            // canvas scale < MOVE_ANYWHERE_BELOW
  lastActiveAt: number;
  lastFrozenAt: number | null;
  paperUrl: string | null;       // `feynest-paper://<workdeskId>/<id>?v=<seq>`
  paperCapturedAt: number | null;
  scroll: { x: number; y: number };
  guards: SurfaceGuardFlags;
}
```

### 1.3 Exact State Machine & Unified Pool Budget

**Unified Budget Policy (`surfaceMemoryPolicy`):**
- Shared pool across **both** managed browsers and artifacts (connected Chrome tabs have no guest process and do not consume a slot; `ArtifactFullView` pane/tab takes priority over canvas tiles).
- Normal Mac (`> 8 GB` RAM, `>= 12%` available): **`maxLive = 4`** (`live` + `waking` + `agent-offpaint`), **`maxFrozen = 2`** (warm parked `<webview>`s kept for instant `<= 300ms` wake; total mounted guests `<= 6`, active painting `<= 4`).
- Low-RAM Mac (`<= 8 GB` RAM): `maxLive = 3`, `maxFrozen = 1`.
- Memory pressure (`availableBytes / totalBytes < 0.12`, polled every 15s via `window.feynest.app.getMemoryInfo()` as in `browserDiscardStore.ts:17-22`): `maxLive = 2`, `maxFrozen = 0` (evict frozen immediately to `paper`).
- **Pinned tiles (`pinnedLive = true`):** Always stay `live`, never frozen or discarded. If `pinnedCount >= maxLive`, non-pinned pool keeps a floor of `1` active interactive slot for the currently focused tile so the user can always interact with an unpinned tile; the Pin menu item shows a quiet muted counter (`"4 pinned · uses extra memory"`) when `pinnedCount >= maxLive`.

**Exact Transitions & Electron 41 APIs:**

| Transition | Trigger | Exact Electron 41 / DOM Execution Sequence |
|---|---|---|
| **`paper` -> `waking`** | User hover-intent (`120 ms` dwell, velocity `< 400 px/s`, not panning/zooming, `!zoomedOut`), user click/focus, Grid projection, or Pin toggle | 1. Allocate slot in `leaseBroker` (evicting oldest unprotected `live` -> `frozen`, or `frozen` -> `paper` if over budget).<br>2. Keep `SurfacePaperOverlay` `<img>` mounted at `opacity: 1` **above** the `<webview>` container.<br>3. Mount `<webview>` (`partition` unchanged, `autoplayPolicy: "document-user-activation-required"` via `will-attach-webview` at `electron/main.ts:3796`).<br>4. Start `1,000 ms` failsafe timer. |
| **`waking` -> `live`** | `<webview>` emits `dom-ready` (or `did-stop-loading` for fast local artifacts) | 1. Re-apply `wv.setZoomFactor(pageZoom)` (`BrowserCard.tsx:249`).<br>2. Restore saved scroll: for browsers, passive `scrollTo(x, y)` via `browser-observer-preload.ts` host IPC (`feynest:restore-scroll`) on `dom-ready` + retry on `load` (handles dynamic content height); for artifacts, `executeJavaScript` once on `dom-ready` only if `scroll.y > 0`.<br>3. Wait 1 `requestAnimationFrame` paint settle (bounded by `1,000 ms` failsafe).<br>4. Cross-fade paper overlay `opacity: 1 -> 0` over `--duration-instant` (`80ms`), then unmount overlay; set `data-surface-state="live"`. |
| **`live` -> `frozen`** | Evicted from `maxLive` pool (LRU), OR idle off-screen `>= 45s` (or `>= 5m` if `formDirty`), OR zoomed out (`scale < MOVE_ANYWHERE_BELOW`) for `>= 10s`, OR Grid mode hides non-projected canvas tile for `>= 10s` — **ONLY if no Never-Freeze guard is active** | 1. **Capture paper FIRST while still visible:** call `window.feynest.surface.capturePaper(...)` + save `(scrollX, scrollY)`. Abort transition if user re-hovered/focused or guard activated during capture!<br>2. Mount `SurfacePaperOverlay` `<img>` at `opacity: 1` *over* `<webview>`.<br>3. Hide `<webview>` via CSS `visibility: hidden; content-visibility: hidden; pointer-events: none` (**NEVER `display: none` or DOM reorder** — moving/unmounting reloads `<webview>`!).<br>4. Main calls `surface.setLifecycleState(wcId, "frozen")`:<br>   - `wc.setBackgroundThrottling(true)` (`electron.d.ts:17946`)<br>   - Via `GuestDebuggerHub` (shared CDP session, NEVER detaching `PageDriver`!): `Emulation.setFocusEmulationEnabled({ enabled: false })`, then `Page.setWebLifecycleState({ state: "frozen" })`.<br>   - **Electron 41 Hidden-State Caveat:** Blink's `PageHandler::SetWebLifecycleState` requires the target to be in hidden visibility (`WasHidden()`). Because `<webview>` visibility in an open `BrowserWindow` can remain `"visible"` in some Electron builds, main checks the CDP response: if `Page.setWebLifecycleState` throws/no-ops, it logs once and cleanly records `mode: "throttled-hidden"` (where `visibility: hidden` + `content-visibility: hidden` + `setBackgroundThrottling(true)` still stops painting & throttles timers to 1 Hz!).<br>   - Do **NOT** call `setAudioMuted(true)` on freeze (audible tiles are never frozen; muted tiles preserve user's mute state). |
| **`frozen` -> `live`** | User hover-intent (`120ms` dwell), click/focus, Grid projection, Pin toggle, or agent action on an already-mounted tile | 1. Main calls `surface.setLifecycleState(wcId, "active")`: `Page.setWebLifecycleState({ state: "active" })` + `wc.setBackgroundThrottling(false)` while active (restored to `true` on background).<br>2. Remove `visibility: hidden; content-visibility: hidden; pointer-events: none` synchronously on the `<webview>`.<br>3. On next rAF (typically `15–60 ms`), fade out paper overlay (`80ms`). Zero reload, exact DOM/scroll/JS heap intact! |
| **`frozen` -> `paper`** (or **`live` -> `paper`**) | Over `maxFrozen` cap, memory pressure, or frozen idle `>= 3m` (`30s` under pressure) — **ONLY if no Never-Discard guard is active** (note: `formDirty` blocks discard permanently!) | 1. If coming from `live` (pressure path), capture crisp paper + scroll first.<br>2. Verify no guard flipped during capture.<br>3. Unmount `<webview>` (reclaiming full 33–500 MB Chromium renderer process & GPU textures; `unregisterBrowserWebview` + `useBrowserFindStore.detach` run cleanly).<br>4. Persist `{ paperUrl, paperCapturedAt, scroll, url, title, favicon }` in `paperStore` + workspace state; set `data-surface-state="paper"`. |
| **`paper` -> `agent-offpaint`** | `BrowserService.drive()` / `signIn()` targets a managed tile currently in `paper` state | Main allocates an offscreen `BrowserWindow` (Section 1.6); renderer keeps `<img>` paper sheet updated at ~1 Hz without mounting a `<webview>` in `mainWindow`. |
| **`agent-offpaint` -> `waking` -> `live`** | User explicitly clicks tile / "Take over" / "Stop", OR agent hits `needs_you` (captcha/2FA/manual sign-in) | Pause agent (`USER_HOLD_MS`), `session.flushStorageData()`, grab latest URL + scroll + crisp final frame from offscreen `BrowserWindow`, transition tile to `waking` (`<webview>` mounts on same `persist:identity-*` partition behind final frame), destroy offscreen `BrowserWindow` once `<webview>` reaches `live`. |

**Critical Electron 41 CDP Rule (`GuestDebuggerHub`):**
- `PageDriver` (`electron/browser-driver.ts:138`) attaches `page.debugger.attach("1.3")`. Electron allows only ONE `debugger` attachment per `WebContents`.
- Therefore, `electron/surface-lifecycle.ts` MUST wrap `webContents.debugger` in a ref-counted `GuestDebuggerHub`: `attach("lifecycle")` and `attach("driver")` share the attached session; `detach("lifecycle")` ONLY calls `webContents.debugger.detach()` if `refCount === 0` (so freezing/unfreezing NEVER breaks an attached `PageDriver`!). Also check `webContents.isDevToolsOpened()` — never freeze while DevTools is open.

### 1.4 Picture Sizing, Format & `<= 7 MB` Memory Cap

- **Why existing `browserSnapshots.ts` breaks the 7 MB budget:** Unscaled Retina `2x` capture of a `1440×900` tile is `2880×1800×4 = 20.7 MB` of GPU RGBA texture, plus base64 PNG in V8 strings!
- **Exact Living Paper Capture Spec (Main-Process Only):**
  1. Never call `NativeImage.toJPEG/toPNG/toBitmap` in the renderer (`src/workdesk/browserSnapshots.ts:20-26`). Always invoke main via `window.feynest.surface.capturePaper(...)`.
  2. Guard against overlapping captures (`if (wc.isBeingCaptured()) return null;`, `electron.d.ts:17716`) and bound concurrency to `2` globally.
  3. Capture method:
     - Mounted `<webview>`: `await wc.capturePage(undefined, { stayHidden: true })` (`electron.d.ts:17454,22216`), resized via `nativeImage.resize({ width: targetW, height: targetH, quality: "good" })`, alpha-flattened over `browserCanvasColor(canvasScheme)` (reusing the exact premultiplied-BGRA flatten logic in `electron/main.ts:3025-3035` so transparent pages don't turn black in JPEG!), encoded via `flat.toJPEG(82)`.
     - Off-paint agent `BrowserWindow` (when CDP already attached): CDP `Page.captureScreenshot({ format: "webp", quality: 82 })` (smaller ~50–110 KB payloads) OR `paint` event `NativeImage` resized + `toJPEG(82)`.
  4. **Hard Pixel & Memory Ceiling:**
     - `targetW = Math.min(1280, Math.round(tileCssW * Math.min(devicePixelRatio, 1.5)))`
     - `targetH = Math.min(960, Math.round(targetW * (tileCssH / tileCssW)))`
     - Total pixels `<= 1,228,800` -> **Decoded GPU RGBA texture `<= 4.92 MB`** (typical `800×600` tile @ 1.5× = `1200×900×4 = 4.32 MB`).
     - Encoded JPEG q=82 on disk: **~70–160 KB**.
     - Total per paper tile in RAM+GPU: **~5.0–6.2 MB (strictly `<= 7 MB`!)**.
  5. **Disk-Backed Protocol (`feynest-paper://`):**
     - Saved atomically (`write tmp -> rename`) to `<userData>/surface-papers/<workdeskId>/<surfaceKey>.jpg` (with 100 MB LRU disk cap).
     - Served ONLY on `mainWindow.webContents.session` via `ses.protocol.handle("feynest-paper", ...)` (exact mirror of `installArtifactThumbnails` in `electron/artifact-sandbox.ts:68-73`), returning `Cache-Control: no-store` and strict path validation (`^[A-Za-z0-9_:-]{1,128}$`).
     - Renderer renders `<img src="feynest-paper://<workdeskId>/<surfaceKey>?v=<seq>" loading="lazy" decoding="async" />` -> **zero base64 heap bloat**, Chromium auto-evicts decoded off-screen textures, and **instant frame-1 paint on app reopen** ("The window is paper too").
  6. **Overview reuse:** `src/workdesk/WorkdeskView.tsx:403` (`useBrowserSnapshots`) reads `paperStore` first for `paper`/`frozen` tiles instead of waking or calling `captureBrowser()` every 3s, only capturing currently `live` tiles when Overview is open!

---

### 1.5 Never-Freeze / Never-Discard Guard Matrix

| Protected Scenario | Freeze Allowed? | Discard (`paper`) Allowed? | Exact Concrete Detection Signals (Electron 41 / Feynest) |
|---|---|---|---|
| **Audio playback** | **NEVER** | **NEVER** | Main: `wc.isCurrentlyAudible()` (`electron.d.ts:17724`) + `wc.on("audio-state-changed")` (`electron.d.ts:15545`) + `media-started-playing` (`electron.d.ts:16755`). Renderer: `useBrowserTabStateStore` (`audible`) & artifact `wv.isCurrentlyAudible()`. Grace tail: `3s` after audio stops so track transitions don't cut off playback. |
| **Video playback (muted)** | Only if **off-screen** & muted | **NEVER** while playing | Main `media-started-playing` without matching `media-paused` (`electron.d.ts:16747,16755`) + passive preload check on `document.querySelectorAll('video')` (`!v.paused && !v.ended && v.readyState >= 2`). |
| **WebRTC / Calls (mic, cam, screen share)** | **NEVER** | **NEVER** | Main `guestSession.setPermissionRequestHandler` & `setDisplayMediaRequestHandler`: track active grants for `"media"`, `"audioCapture"`, `"videoCapture"`, `"display-capture"` per `wc.id` (cleared on top-level `did-navigate` or `destroyed`). Combined with `isCurrentlyAudible()` and passive preload check for `video/audio` elements with `el.srcObject?.active === true`. |
| **Active downloads** | **NEVER** | **NEVER** | Main `electron/main.ts:3610-3655`: `pageEvents` (`electron/browser-page-events.ts`) tracks `state === "progressing"` keyed by `sourceWebContentsId` until `item.once("done")`. Add `pageEvents.hasActiveDownload(wcId)` + forward count via `"browser:download-event"` (`phase: "started" | "done"`). |
| **OAuth / Login flows & Feynest Blind Sign-In** | **NEVER** | **NEVER** | **All 5 Feynest auth surfaces:**<br>1. **Blind sign-in lock:** `apiServer.browser.isSecretLockedForPage(wcId)` / `secretLocks.has(cardId)` (`electron/browser-service.ts:753,1087`).<br>2. **Manual login draft & save-offer:** `manualLoginDraft !== null` or `pendingSaveOffers` active for `wc.id` (`electron/main.ts:9592-9605`) or `BrowserLoginBar` showing `saveOffer`/`autofill` (`src/browser/BrowserLoginBar.tsx:90-91`).<br>3. **Scripted OAuth child popup (`window.opener`):** `contents.setWindowOpenHandler` returning `{ action: "allow" }` (`electron/main.ts:9776`) -> track child `BrowserWindow` lifecycle on `did-create-window` until child `closed`! Opener `<webview>` stays `live` while child popup exists.<br>4. **External system-browser auth / Chrome sync:** `openSignInOutside(contents, url)` (`electron/main.ts:3385`) sets a `120s` auth-return guard on `wc.id`; `useChromeSyncStore.getState().syncing` (`BrowserCard.tsx:128`).<br>5. **Active password/OTP/OAuth URL:** passive preload boolean signal when `<input type="password">` or `autocomplete="one-time-code"` is focused/typed (within `60s`) OR URL matches OAuth flow (`/oauth`, `/authorize`, `/login`, `/signin`, `/sso`, `/saml`, `?code=`, `?state=`). |
| **Dirty / unsaved form inputs & editors** | **Delayed** (5m grace, only under pressure/eviction; DOM & inputs preserved) | **NEVER** | **Zero-value-read structural invariant (`browser-observer-preload.ts`):** passive capture listeners on `input`, `change`, `beforeinput`, `paste`, `drop` for `input`, `textarea`, `select`, `[contenteditable]`, `[role="textbox"]` flip a **boolean-only** `formDirty = true` (NEVER reads `.value` or `.textContent`!), sent via `ipcRenderer.sendToHost("feynest:surface-dirty", { dirty: true })`. Cleared ONLY on `submit` event or top-level `did-navigate`. Also listen to main `wc.on("will-prevent-unload")` (`formDirty = true`). For **Artifacts** (no preload): `artifact.unsaved === true` (`ArtifactTile.tsx:73`) + main `input-event` (`keyDown`/`char`) on artifact guest `wc` marks `formDirty = true` until version saved/reloaded. |
| **DevTools attached** | **NEVER** | **NEVER** | Main & `<webview>`: `wc.isDevToolsOpened()` (`electron.d.ts:17736`) + `devtools-opened` / `devtools-closed` events (`electron.d.ts:15925,15970`). |
| **Pinned live tiles** | **NEVER** | **NEVER** | Persisted `pinnedLive?: boolean` on `BrowserCardData` (`src/stores/browserCardStore.ts`) and `FileTileData` (`src/stores/fileTileStore.ts`). |
| **Active agent browser actions (`browser_*` MCP)** | **NEVER** | **NEVER** | `BrowserService` (`electron/browser-service.ts:740-757`): `leases.get(cardId)`, `drawing.get(cardId) > 0`, `activeReads.get(cardId)?.size > 0`, `pending` asks for `cardId`, `holds.get(cardId)` (user/stopped). Mirrored in `useBrowserDrivingStore.byCard[cardId]`. Runs in **Agent Off-Paint Mode** when tile started as `paper`. |
| **Grid-projected browser / ArtifactFullView** | **NEVER** | **NEVER** | `cardId in useWorkdeskViewStore.getState().projections` (`CanvasCardLayer.tsx:33`) or open `ArtifactFullView` pane/tab (`src/artifacts/ArtifactFullView.tsx`). Preserves Golden Opacity Rule exception #1! |

---

### 1.6 Hover / Click Wake UX & Latency Budget

**Targets (Section 4.4 Gate):** `<= 300 ms` from `frozen` · `<= 1,000 ms` from `paper`.

1. **Intent-Filtered Hover Pre-Wake (Zero Accidental Wake on Fly-Over):**
   - On `onPointerEnter` / `onPointerMove` over a `frozen` or `paper` tile body (not drag handle):
     - Ignore if `useCanvasStore.getState().isAnimating`, canvas drag/box-select active, `zoom < MOVE_ANYWHERE_BELOW`, or pointer speed `> 400 px/s`.
     - After **`120 ms` dwell** inside the tile body:
       - If `frozen`: immediately run `frozen -> live` (`~15–40 ms`!). By the time the user's finger presses the mouse button (~180–300 ms after arriving), the real `<webview>` is ALREADY live and visible!
       - If `paper`: immediately begin `paper -> waking` behind the opaque `SurfacePaperOverlay`. Because hover precedes click by ~200–400 ms, the `<webview>` gets a massive head start toward the `<= 1,000 ms` budget!
2. **Never Swallowing the User's First Click:**
   - **From `frozen` (fast path, `<= 300 ms`, typically `< 50 ms`):**
     - If hover dwell didn't fire (e.g., rapid click or keyboard focus), `onPointerDown` on the tile wrapper synchronously strips `visibility: hidden; content-visibility: hidden` from the `<webview>` AND removes `SurfacePaperOverlay` on the same microtask + fires `surface.setLifecycleState(wcId, "active")` (non-blocking). Because the `<webview>` was already mounted at exact layout coordinates with exact DOM/scroll, Chromium delivers the user's real `mousedown`/`mouseup`/`click` directly to the underlying page element!
   - **From `paper` (cold reload path, `<= 1,000 ms`):**
     - Clicking a `paper` tile immediately enters `waking` (activating the card in scene & focusing the tile) and displays a **quiet 2px top-edge indeterminate hairline** in the tile header (reusing `.tc-br-loading` pattern only while `waking`), while keeping the sharp paper picture at **100% opacity** (NO dim-to-45% flash!).
     - **Click-handling safety rule for `paper`:** Unlike `frozen`, a `paper` picture may be stale (an email moved, a delete button shifted!). Blindly replaying a blind coordinate click after reload risks clicking the wrong destructive button. Therefore:
       - Record click point `(relX, relY)` on `paper` click.
       - Never blindly replay mutating clicks after reload; **only** focus the `<webview>` on reveal and restore scroll `(scrollX, scrollY)` BEFORE fading the paper overlay (`80 ms`). If the user clicked a *header* control (address bar, reload, back, pin, fullscreen), that control executes immediately without waiting for `waking` to finish!
       - For **Artifacts** (local `feynest-artifact://` scheme, loads in `80–220 ms`!), the paper overlay lifts in ~150 ms so the tile feels instantaneous.
3. **Scroll Preservation & Anti-Flicker Double-Buffer:**
   - `browser-observer-preload.ts` already tracks scroll (`scroll` listener at line 345); extend it to report `{ x: window.scrollX, y: window.scrollY }` debounced `400 ms` via `ipcRenderer.sendToHost("feynest:surface-scroll", ...)`, plus capture synchronously before freeze/discard.
   - During `waking`, `<webview>` renders behind the opaque `SurfacePaperOverlay` (`z-index: 2` inside tile body). On `dom-ready`, restore `scrollTo(x, y)` (and once more after `load` if `documentElement.scrollHeight` grew), wait 1 rAF (capped at `1,000 ms` failsafe so slow external sites still show progressive loading!), then cross-fade `SurfacePaperOverlay` out in `80 ms`.

---

### 1.7 Agent Headless Off-Paint Mode (Zero WindowServer Cost)

Solves the exact problem where `src/browser/browserDriving.ts:98` + `src/index.css:3998` forces `opacity: 0.01` compositing inside `mainWindow` and forces `RenderThrottlingCoordinator` to unthrottle the entire main window:

1. **Hybrid Routing in `BrowserService` (`electron/browser-service.ts:1005-1035`) + `electron/surface-lifecycle.ts`:**
   - **Case A — Tile is currently `paper` (not mounted in renderer):**
     - Do **NOT** wake/mount a `<webview>` in `mainWindow` and do **NOT** call `holdWindowActive()` on `mainWindow`!
     - Main allocates an **offscreen `BrowserWindow`** (`show: false`, `width: card.w`, `height: card.h`, `paintWhenInitiallyHidden: true`, `webPreferences: { offscreen: true, session: session.fromPartition(partitionForIdentity(card.identityId)), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false, autoplayPolicy: "document-user-activation-required", preload: guestObserverPreloadPath() }`), loading `card.url` (and sharing cookies/storage seamlessly via the same `persist:identity-*` partition!).
     - Attach `PageDriver` directly to `offscreenWin.webContents` (relax `BrowserService.guest()` check at `electron/browser-service.ts:767` to accept either `getType() === "webview"` hosted by `mainWindow` OR a registered `surface-lifecycle` offscreen `BrowserWindow` owned by `cardId`!).
     - **Frame-rate throttle:** `offscreenWin.webContents.setFrameRate(1)` during reading/idle; bump to `setFrameRate(10)` ONLY while `runSteps` executes `Input.*` mouse/key/scroll events, dropping back to `1` immediately after!
     - **~1 Hz Dirty-Gated Paper Refresh:** `offscreenWin.webContents.on("paint", (_e, _dirty, image) => ...)` sets `dirtyImage = image`. A `1,000 ms` timer (only active while `dirtyImage !== null` AND main window is visible AND tile is visible on canvas or Overview!) resizes `<= 1280px` -> `toJPEG(80)` -> atomically updates `<userData>/surface-papers/...` -> emits `"surface:paper-updated"` -> renderer `<img>` swaps `src` cleanly without waking any compositor animations or CSS loops!
     - **Zero WindowServer layers:** `offscreen: true` + `show: false` creates zero macOS WindowServer CALayers; `mainWindow` remains background-throttled when covered!
   - **Case B — Tile is ALREADY `live` or `frozen` in renderer:**
     - Reuse the existing `<webview>` directly (zero reload, 100% DOM/form preservation!). Unfreeze via `Page.setWebLifecycleState({ state: "active" })`, set `setBackgroundThrottling(false)` on the guest `wc` only. Keep `DrivenBar` visible; only fall back to off-screen wake if `driver.drawable()` returns `false`.
2. **User Takeover & `needs_you` Handoff (`agent-offpaint` -> `live`):**
   - Hovering an `agent-offpaint` tile does **NOT** interrupt the agent (shows quiet `DrivenBar`: `"Agent working · Stop"` + tooltip `"Click to take over"`).
   - Clicking the tile body or pressing Stop: pauses agent (`USER_HOLD_MS`), calls `offscreenWin.webContents.session.flushStorageData()`, reads current URL + `(scrollX, scrollY)` + latest frame, transitions tile to `waking` (mounting `<webview>` behind that final frame), and destroys `offscreenWin` once `<webview>` is `live`.
   - If `BrowserService.signIn()` returns `needs_you` (2FA/captcha) or `askPerson()` fires while in `agent-offpaint`, auto-promote to `<webview>` if the user opens the tile so they can solve the challenge natively.
   - Idle teardown: `10s` after the agent's final action (`AWAKE_MS`), write final crisp paper frame + scroll, destroy `offscreenWin`, return tile cleanly to `paper`!

---

### 1.8 Quiet Stale Indicator & "Pin Live" Affordance (Quiet Surface Design System v1.0)

Strictly obeys `docs/design-system/README.md` & `tests/design-system-guardrails.test.ts`: **0 `#hex`, 0 sparkle/starburst icons, 0 `backdrop-filter` on pane/tile body, WCAG AA `>= 4.5:1` in Dark & Light.**

1. **Paper Tile Appearance (Replacing the noisy `opacity-45` overlay in `BrowserCard.tsx:772-796`):**
   - Sharp paper `<img>` fills the tile body at **100% opacity** (`object-cover object-top`, opaque backing `browserCanvasColor(tab.canvasScheme)` or `var(--surface-inset)` for artifacts). No dimmed wash, no centered card blocking the content!
   - **Quiet Stale Indicator (two subtle, zero-clutter cues):**
     - **In the tile header (`36px`):** When `state === "paper"` (and not zoomed out), show a quiet metadata timestamp beside the site/title using `var(--text-metadata)` (`11px`, `tabular-nums`, e.g. `Snapshot · 4m ago` or simply `4m ago` with `title="Saved snapshot · hover or click to resume"`).
     - **Bottom-right resting badge (matching `.art-pill` geometry in `src/artifacts/artifacts.css:21`):** Compact `20px`-tall pill (`background: var(--surface-card)`, `border: 1px solid var(--divider-strong)`, `color: var(--text-secondary)`, `border-radius: var(--radius-pill)`, `box-shadow: var(--shadow-elev-1)`, **no `backdrop-filter`**):
       - `paper`: `Clock` (Lucide `11px`, stroke `1.75`, `var(--text-muted)`) + `"Snapshot · 4m"` (fades on hover to `"Wake page"` in `var(--text-primary)`).
       - `frozen`: **NO stale badge needed** — page is up-to-date in memory and wakes in `< 50 ms`!
       - `agent-offpaint`: uses existing `DrivenBar` (restyled to opaque `var(--surface-card)` + `var(--divider-strong)`, dropping its `backdrop-filter: blur(8px)` at `src/index.css:3950` and replacing `#22b8cf` fallback with `var(--status-info)`!).
       - `waking`: quiet `2px` hairline at bottom of tile header (`background: var(--accent)`), respecting `prefers-reduced-motion: reduce`.
2. **"Pin live" Affordance (Lucide `Pin` / `PinOff`, stroke `1.75`, monochrome):**
   - **Header quick toggle:** Compact `IconButton` in `BrowserCard.tsx` header (before `BrowserNodeMenu`) and `ArtifactTile.tsx` header (before fullscreen button): hidden at rest unless `pinnedLive === true` or tile hovered (`aria-pressed={pinnedLive}`, `aria-label="Pin live"`). When pinned, icon uses `var(--text-primary)` on `var(--fill-selected)` (strictly monochrome — never decorative brand color!).
   - **Browser ⋯ menu (`src/browser/BrowserNodeMenu.tsx`) & Right-click context menu (`electron/browser-context-menu.ts`):** Add `"Pin live"` / `"Unpin live"` toggle item (and when right-clicking a `paper` tile body where no `<webview>` exists, render a portaled Feynest `ContextMenu` at `--z-menu` with: `"Wake page"`, `"Pin live"`, `"Copy link"`, `"Open in default browser"`).
   - **Artifact tile & card menu (`src/artifacts/ArtifactTile.tsx`, `src/artifacts/ArtifactsView.tsx`):** Matching `"Pin live"` toggle.

---

## 2. Track T8 — Stillness-by-Default Spec (WindowServer CPU `44% -> <= 20%`, target `< 15%`)

### 2.1 Complete Inventory of All 25 Endless CSS Animations, rAF Loops, SMIL & Compositor Layers

#### A. All 25 CSS `infinite` Animations (Verified Across All `src/**/*.css`)

| # | File & Line | Selector / Keyframe | Current Cadence | T8 Stillness Disposition |
|---|---|---|---|---|
| 1 | `src/index.css:915` | `.status-pulse` (`pulse-dot`) | `1.6s steps(6)` | Pause unless inside `[data-surface-leased="user"\|"agent"\|"pinned"]` or active visible chrome (`data-window-still="0"` & `data-in-viewport="1"`); drop to `steps(4)` |
| 2 | `src/index.css:1573` | `.tc-live-pip` (`tc-live-pip-pulse`) | `1.4s steps(6)` | Pause off-viewport, when `data-canvas-moving="1"`, or on non-leased canvas tiles (`TaskNode`, `TerminalTile`) |
| 3 | `src/index.css:1596` | `.tc-working-word` (`tc-working-shimmer`) | `2.4s steps(30)` (12.5 Hz!) | Step down to `steps(12, jump-none)` (5 Hz); pause unless in active visible chat/dock & `!window-still` |
| 4 | `src/index.css:2159` | `.tc-seat-avatar .tc-seat-pulse` (`tc-seat-breathe`) | `2.4s steps(8)` (animates `box-shadow`!) | **HIGH COST:** `box-shadow` repaints every step! Replace with opacity/scale on `::after` ring (composited) AND pause when `data-window-still="1"` or chat panel already open |
| 5 | `src/index.css:2531` | `.tc-ob-listen-dot::after` (`tc-ob-ping`) | `1.8s ease-glide` (60–120 Hz) | Onboarding modal only; convert to `steps(10, jump-none)` & pause when modal hidden |
| 6 | `src/index.css:2567` | `.tc-ob-agent.is-ghost` (`tc-ob-breathe`) | `1.6s ease-in-out` (60–120 Hz) | Onboarding skeleton only; convert to `steps(6, jump-none)` |
| 7 | `src/index.css:2621` | `.tc-ob-agent-status[data-tone="checking"] .tc-ob-dot` | `1.1s ease-in-out` | Onboarding only; convert to `steps(6, jump-none)` |
| 8 | `src/index.css:2705` | `.tc-ob-reg-row.is-ghost` (`tc-ob-breathe`) | `1.4s ease-in-out` | Onboarding only; convert to `steps(6, jump-none)` |
| 9 | `src/index.css:2841` | `.tc-ob-tile:hover/.selected .tc-ob-mini-wires path` | `900ms linear` (60–120 Hz) | Onboarding only; convert to `steps(12, jump-none)` |
| 10 | `src/index.css:2861` | `.tc-ob-mini-live` (`tc-ob-breathe`) | `2.4s ease-standard` | Onboarding only; convert to `steps(6, jump-none)` |
| 11 | `src/index.css:2979` | `.tc-tour-ring` (`tc-tour-breathe`) | `2.6s ease-standard` (animates `box-shadow`!) | Spotlight tour only; step to `steps(8, jump-none)` |
| 12 | `src/index.css:3045` | `.tc-tour-mark::after` (`tc-tour-mark-breathe`) | `2.6s ease-standard` | Spotlight tour only; step to `steps(8, jump-none)` |
| 13–18 | `src/index.css:3143,3144,3149,3156,3163,3172` | `.tc-tour-port-a`, `.tc-tour-port-b`, `.tc-tour-wire-path`, `.tc-tour-wire-pill`, `.tc-tour-wp`, `.tc-tour-cursor` | `6s infinite` (6 parallel 120 Hz loops!) | Tour demo modal only; pause unless tour demo step visible (`[data-tour-active="1"]`), step to `steps(36, jump-none)` (6 Hz) |
| 19 | `src/index.css:3951` | `.tc-br-driven-dot` (`tc-br-driven-pulse`) | `1.6s steps(6)` | Gate on `[data-surface-leased="agent"][data-in-viewport="1"]` and remove `#22b8cf` fallback |
| 20 | `src/index.css:4000` | `.tc-br-loading::after` (`tc-br-load`) | `1.1s ease-out-soft` (60–120 Hz!) | **HIGH COST during multi-tab loads:** convert to `1.2s steps(12, jump-none)` AND pause if tile is `paper`/`frozen` or off-viewport! |
| 21 | `src/board/board.css:190` | `.tc-bd-spot` (`tc-bd-spot-pulse`) | `1.8s ease-in-out` (animates `box-shadow`!) | Convert to `steps(8, jump-none)` and pause when `data-canvas-moving="1"` or Grid mode active |
| 22 | `src/components/memory/memory.css:96` | `.mp-led[data-state="busy"]` (`mp-pulse`) | `1.6s steps(6)` | Pause when pane hidden/occluded (`data-window-still="1"`) |
| 23 | `src/components/memory/places.css:186` | `.mh-dot` (`mp-pulse`) | `1.6s steps(6)` | Pause when pane hidden/occluded |
| 24 | `src/icons/pebbles/pebbles.css:92` | `:hover .pb .pb-te-cursor` (`pb-blink`) | `1s steps(1)` | Already hover-only + 1 Hz; pause when `data-window-still="1"` |
| 25 | `src/notch/notch.css:340` | `.notch-radar` (`notch-radar`) | `1.7s cubic-bezier` (60–120 Hz in separate Notch window) | Convert to `steps(10, jump-none)`; pause when notch collapsed/hidden |

#### B. Un-Stepped Tailwind `animate-spin` / `animate-pulse` / `animate-bounce` Hotspots (Running at 60–120 Hz!)

- `src/components/BrowserCard.tsx:596,929` (Chrome sync spinner & favicon loading spinner)
- `src/workdesk/BrowserTabIcon.tsx:19` (Grid/Overview tab loading spinner)
- `src/terminal/TerminalNameBox.tsx:172` (summarizing title `animate-pulse` on canvas tiles!)
- `src/toolbar/ChatList.tsx:168`, `src/toolbar/TaskControl.tsx:88,119`, `src/toolbar/UpdateStatusButton.tsx:52,64`
- `src/components/CloudGlyph.tsx:127`, `src/components/RightPanel/DiffContent.tsx:128`, `src/components/RightPanel/GitContent.tsx:1557,1680`
- **T8 Rule:** Override Tailwind's `@keyframes spin` / `pulse` / `bounce` inside `.tc-still-canvas` (or introduce stepped utility timing `animation-timing-function: steps(8, jump-none)`) AND pause all inside non-leased / off-viewport / Grid-hidden canvas subtrees!

#### C. Continuous `requestAnimationFrame` Loops & SVG SMIL

| Source | File & Line | Problem | T8 Fix |
|---|---|---|---|
| **Pet main loop** | `src/pet/PetOverlay.tsx:163-231` | **Unconditional 60–120 Hz `requestAnimationFrame(tick)` forever**, even when pet is stationary and not grabbed/thrown! | Split into two modes: active physics (`isGrabbed \| isThrown \| moveTarget !== null`) uses rAF (capped to 30 fps while walking); **idle breathing** uses `setTimeout(..., interval)` (matching `getFrameInterval` ~400–800 ms, i.e. 1–2 Hz) with **0 rAF calls**, and stops completely when `document.hidden` or canvas in Grid mode! |
| **Pet particles** | `src/pet/ParticleLayer.tsx:148-159` | 60–120 Hz React `setState(Date.now())` whenever any idle emote particle drifts! | Throttle to 20 fps (`50ms` timer -> rAF) and suppress idle emotes when `document.hidden` or Grid mode active. |
| **AgentOrbit** | `src/components/AgentOrbit.tsx:43-76` | Runs 20 fps rAF + `IntersectionObserver` per instance; **does NOT check `document.hidden`, Grid mode covering canvas, or tile lease!** | Gate `schedule()` on: `visible && !document.hidden && !canvasHiddenByGrid && (isActiveChrome || isLeasedTile)`. Drop to `12 fps` on canvas tiles; keep `20 fps` on focused/active chat. |
| **Notch orbit** | `src/notch/notchVisuals.tsx:339-364` | Runs rAF loop when notch active | Gate on `!document.hidden` + visibility. |
| **ConnectionLayer SMIL** | `src/canvas/ConnectionLayer.tsx:917` | `<animateMotion dur="0.6s/1.2s" repeatCount="indefinite">` runs at full display Hz for every active wire call even when canvas is hidden behind Grid (`opacity: 0` in `.tc-rf-in-grid`) or off-viewport! | Do NOT mount `<animateMotion>` when `gridMode === true`, `overviewOpacity >= 1`, `document.hidden`, or both wire endpoints are outside `visibleWorldRect`! Replace indefinite SMIL on unleased background wires with a static accent endpoint dot; only animate `<animateMotion>` when wire is hovered/selected or connects to a leased/active visible tile. |
| **Grid motion engine** | `src/workdesk/panels/gridEngine.ts:261,317,608` | Good: stops rAF when `this.slot.still && !busy`. | Preserve as-is; assert in T8 test that `this.raf === 0` at rest. |
| **Canvas viewport anim** | `src/stores/canvasStore.ts:402,408` | Good: bounded duration `panTo` animation, sets `isAnimating`. | Preserve as-is; hook `isAnimating` into `data-canvas-moving="1"` on canvas root! |

#### D. Expensive Compositor Layers (`backdrop-filter` & Permanent `will-change`)

1. **`src/canvas/WorktreeLabelLayer.tsx:294`** (`backdropFilter: "blur(4px)"`) & **`src/canvas/SpatialWaypointsLayer.tsx:278`** (`backdropFilter: "blur(4px)"`): Every worktree label on the canvas creates an active backdrop-blur readback surface over tiles. **Fix:** Replace with crisp opaque `var(--surface-card)` + `1px solid var(--divider-strong)` + `var(--shadow-elev-1)` (matches Design System v1.0 Golden Opacity Rule and eliminates N blur readbacks on every pan/zoom frame!).
2. **`src/index.css:3950`** (`.tc-br-driven` `backdrop-filter: blur(8px)`): Sits over live `<webview>` content! **Fix:** Replace with opaque `var(--surface-card)` + `1px solid var(--divider-strong)` + `var(--shadow-elev-2)` (also fixes Design System v1.0 glass allowlist compliance!).
3. **`src/index.css:2063`** (`.tc-seat { will-change: width, height; }`): Permanent layout-triggering `will-change` promotes the entire Manager Chat container permanently! **Fix:** Remove permanent `will-change: width, height` (apply transiently only while toggling open/close).
4. **`src/canvas/CanvasCardLayer.tsx:271` & `src/canvas/XyFlowCanvas.tsx:1257`**: Already correctly conditional (`willChange: isAnimating ? "transform" : undefined`) — extend to active pointer-drag/wheel-zoom window (`150 ms` settle debounce) so pan/zoom/drag stays locked at 60 fps while resting canvas holds zero permanent promoted transform layers!

### 2.2 Exact Stillness-by-Default Attribute & CSS Architecture

1. **DOM Data Attributes (Single Source of Truth):**
   - On `#root` / `document.documentElement`:
     - `data-window-still="1"` when `document.hidden` OR Electron `mainWindow` is minimized/occluded (new `window:visibility` IPC event from `mainWindow.on("hide"|"minimize"|"show"|"restore")`).
     - `data-grid-active="1"` when `useWorkdeskViewStore((s) => s.mode === "grid")`.
   - On `#canvas-root` / `.react-flow` + `#canvas-card-layer`:
     - `data-canvas-moving="1"` during pan/zoom/tile-drag (`canvasStore.isAnimating || canvasDragActive`, cleared `120 ms` after last viewport change).
   - On every canvas tile host (`BrowserCard`, `ArtifactTileNode`, `TerminalTile`, `TaskNode`, `FileTileNode`):
     - `data-surface-tile="1"`
     - `data-surface-state="paper|waking|live|frozen|agent-offpaint"`
     - `data-surface-leased="user|agent|pinned|grid|none"` (for terminals/tasks: `"active"` while focused or actively running a turn on-screen, else `"none"`).
     - `data-in-viewport="1|0"` driven by a **single shared viewport rect / `IntersectionObserver`** (`visibleWorldRect` already computed in `CanvasCardLayer.tsx:107` and `useNearScreen.ts:15` — zero per-tile observer proliferation!).

2. **Exact CSS Stillness Rules (Added to `src/index.css` via T0 / canvas stylesheet via T8):**
   ```css
   /* 1. Hidden/occluded window: freeze every CSS animation globally. */
   [data-window-still="1"] *,
   [data-window-still="1"] *::before,
   [data-window-still="1"] *::after {
     animation-play-state: paused !important;
   }

   /* 2. Grid covering canvas: canvas layers (except Grid-projected browser) go completely still. */
   [data-grid-active="1"] .react-flow *,
   [data-grid-active="1"] #canvas-card-layer [data-surface-tile]:not([data-surface-leased="grid"]) * {
     animation-play-state: paused !important;
   }

   /* 3. Stillness by default on Canvas: only leased + in-viewport tiles may animate. */
   [data-surface-tile]:is(
     [data-surface-leased="none"],
     [data-in-viewport="0"],
     [data-surface-state="paper"],
     [data-surface-state="frozen"]
   ) :is(.status-pulse, .tc-live-pip, .tc-working-word, .tc-br-driven-dot, .tc-br-loading::after, .animate-spin, .animate-pulse, .animate-bounce) {
     animation-play-state: paused !important;
   }

   /* 4. During active canvas pan/zoom/drag: pause ambient decorative pulses so 100% of GPU budget serves 60 fps transform. */
   [data-canvas-moving="1"] :is(.status-pulse, .tc-live-pip, .tc-working-word, .tc-seat-pulse, .tc-bd-spot) {
     animation-play-state: paused !important;
   }

   /* 5. Step Tailwind spinners/pulses across Feynest so even active working indicators tick at 6–8 Hz instead of 120 Hz. */
   .tc-br-loading::after {
     animation: tc-br-load 1.2s steps(12, jump-none) infinite; /* loop-frame-rate */
   }
   ```

3. **Why This Cuts WindowServer CPU from `44% -> <= 20%` (Target `< 15%`):**
   - `eval/perf/RESULTS.md` established: 4 animated tiles push WindowServer from **10% -> 44%** (+34% CPU) because Chromium submits full-window GPU frames at 60–120 Hz whenever any tile/icon/spinner/pet/wire animates under macOS Quartz compositor.
   - With Living Paper + Stillness-by-Default:
     - Unleased tiles (`paper`/`frozen`) have **0 `<webview>` compositing surfaces** and **0 running CSS/JS/SMIL animations** (+0% WindowServer).
     - Agent-driven background tiles use `offscreen: true` `BrowserWindow` (+0% WindowServer).
     - Idle `PetOverlay` drops from 120 Hz rAF -> 0 rAF (timer-driven 1–2 Hz only when visible).
     - Canvas labels drop per-label `backdrop-filter` readbacks; `.tc-seat` drops permanent `will-change` + `box-shadow` repaint loop.
     - Active leased working indicators tick in stepped `6–12 Hz` cadence and auto-pause when off-viewport, behind Grid, or during canvas motion.
     - Result: steady-state idle WindowServer stays near **~10–12%**, and 4-tile working scenario stays **<= 15–18%** (comfortably beating the `<= 20%` T8 gate!).

---

## 3. Exact Edge-Case Test Scenarios

### 3.1 `tests/featherweight-t6-living-paper.test.ts`

1. **Unified Budget Enforcement (Browsers + Artifacts Combined):**
   - 4 browsers + 6 artifacts registered -> at most `4` enter `live` simultaneously (`maxLive = 4`), `2` enter `frozen`, remaining `4` stay `paper` (proves the old 6+6=10 loophole is closed).
   - Memory-pressure curve: `totalBytes <= 8 GB` drops `maxLive` to `3` (`maxFrozen = 1`); `availableBytes / totalBytes < 0.12` drops `maxLive` to `2` (`maxFrozen = 0`) and immediately demotes `frozen` -> `paper`.
2. **State Machine Integrity & Race Conditions:**
   - `paper -> waking -> live -> frozen -> live` (hover/click) and `frozen -> paper` (idle/eviction).
   - **Capture-race cancellation:** tile selected for `live -> frozen` or `live -> paper`, user focuses/clicks or Grid projects it *while* `capturePaper()` is in flight -> transition aborts cleanly, tile stays `live`, never clobbered into `paper`.
   - **No DOM reorder invariant:** raising/evicting a browser card never mutates array order of mounted `<webview>` siblings.
3. **Never-Freeze / Never-Discard Guard Matrix (1 test per guard!):**
   - **Audio (`audible`):** never frozen, never discarded; stays protected for `3s` grace tail after audio stops.
   - **Muted playing video (`mediaPlaying`):** never discarded; never frozen while on-screen; allowed to freeze off-screen only when muted.
   - **WebRTC / capture (`webrtcOrCapture`):** active mic/cam/display-capture grant blocks both freeze and discard until cleared by navigation/destroy.
   - **Active download (`activeDownload`):** `pageEvents.downloadStarted` (`progressing`) blocks both freeze and discard; unblocks immediately upon `done` (`completed`/`cancelled`/`interrupted`).
   - **Blind sign-in `secretLocks`:** `isSecretLockedForPage(wcId) === true` blocks freeze, discard, AND paper capture (never screenshot a password field mid-fill!).
   - **OAuth child popup (`window.opener`):** open scripted child window keeps opener tile `live`; closing child window releases the guard.
   - **Manual login draft / pending save-offer / Chrome sync / password focus:** blocks freeze & discard until submitted/dismissed/navigated.
   - **Dirty form input (`formDirty`):** passive boolean flag (verify **zero** `.value` / `.textContent` property reads in preload!) blocks **discard (`paper`) permanently**; allows delayed `frozen` only after 5m grace while preserving DOM state; cleared on `submit` or top-level `did-navigate`.
   - **Artifact unsaved (`artifact.unsaved`) & keyboard-interacted artifact:** never discarded while unsaved.
   - **DevTools open (`devtoolsOpen`):** blocks freeze & discard until `devtools-closed`.
   - **Pinned live (`pinnedLive`):** persists across eviction sweeps; even when `pinnedCount >= maxLive`, pinned tiles are never evicted and 1 interactive unpinned slot remains available.
   - **Active agent (`agentActive`):** active lease, in-flight read, pending `BrowserAsk`, or `user`/`stopped` hold blocks freeze & discard.
   - **Grid projection (`gridProjected`):** projecting a `paper` or `frozen` browser into Grid immediately wakes it to `live` and protects it while projected.
4. **Shared CDP Ownership (`GuestDebuggerHub`):**
   - Freezing/unfreezing a tile that has an attached `PageDriver` reuses the existing debugger session and NEVER calls `debugger.detach()` while `PageDriver` holds a ref; detaches cleanly only when both release.
   - Graceful fallback when `Page.setWebLifecycleState({ state: "frozen" })` throws (hidden-state rejection) -> records `mode: "throttled-hidden"` without crashing or leaking state.
5. **Picture Sizing & `<= 7 MB` Memory Cap + Sandboxed Renderer Safety:**
   - `2880×1800` Retina capture downscales to `<= 1280×960` (`decodedRGBA <= 4,915,200 bytes < 7 MB`).
   - Static check: renderer code (`src/surfaces/**`, `src/workdesk/browserSnapshots.ts`) NEVER calls `.toJPEG(`, `.toPNG(`, or `.toBitmap(`.
   - `feynest-paper://` path validator rejects `..`, `/`, encoded traversal, and unknown workdesks.
6. **Hover/Click Wake UX & Latency Budget:**
   - Hover fly-over (`< 120 ms` or pointer speed `> 400 px/s` or `isAnimating === true`) does NOT wake `paper` tile.
   - Hover dwell `>= 120 ms` triggers pre-wake (`frozen -> live` / `paper -> waking`).
   - Clicking `frozen` tile synchronously unhides `<webview>` without swallowing click; clicking `paper` tile mounts `<webview>` behind opaque paper `<img>` and restores saved `(scrollX, scrollY)` before lifting overlay (`<= 1,000 ms` failsafe).
7. **Agent Headless Off-Paint Mode:**
   - Agent `browser_snapshot`/`browser_act` on a `paper` tile opens offscreen `BrowserWindow` (`setFrameRate(1)` idle, `10` during `Input.*`), NEVER mounts `<webview>` in main window and NEVER calls `holdWindowActive()` on `mainWindow`.
   - Dirty-gated paint stream caps paper updates to `<= 1 Hz` and skips encoding when page hasn't repainted or window is hidden.
   - User click takeover pauses agent (`USER_HOLD_MS`), flushes session storage, preserves URL + scroll + final paper frame, mounts `<webview>`, and destroys offscreen window cleanly.
8. **Feature Flag Rollback & Quiet Surface v1.0 Compliance:**
   - `livingPaper: false` restores exact legacy `browserDiscardStore` + `livePages` behavior.
   - New `src/surfaces/**` TSX/CSS contains `0` hardcoded `#hex` colors, `0` sparkle/starburst icons, `0` `backdrop-filter` rules, and passes `tests/design-system-guardrails.test.ts`.

### 3.2 `tests/featherweight-t8-still-canvas.test.ts`

1. **CSS Endless-Animation Ratchet & Gate Audit:**
   - Scans all `src/**/*.css` for `\binfinite\b`: asserts no un-registered new endless animation exists beyond the audited 25, every canvas/tile endless animation uses `steps(...)` cadence (no smooth 120 Hz infinite loops on tiles/bars/dots), and every non-reduced-motion rule has a matching pause gate for `[data-window-still="1"]`, `[data-grid-active="1"]`, `[data-canvas-moving="1"]`, and unleased `[data-surface-tile]`.
2. **Lease-Gated Animation State:**
   - A tile with `data-surface-leased="none"` or `data-in-viewport="0"` or `data-surface-state="paper"|"frozen"` matches the CSS pause selector for `.status-pulse`, `.tc-live-pip`, `.tc-working-word`, `.tc-br-driven-dot`, `.tc-br-loading`, `.animate-spin`, `.animate-pulse`.
   - Switching a tile to `data-surface-leased="user"` + `data-in-viewport="1"` + `data-surface-state="live"` unpauses its active working indicators immediately.
3. **rAF Loop Stillness:**
   - `PetOverlay` idle controller: when `!isGrabbed && !isThrown && !moveTarget`, schedules **0** `requestAnimationFrame` callbacks (uses stepped timer >= 250ms, and 0 timers when `document.hidden` or `gridMode`). When grabbed/thrown/walking, resumes smooth rAF immediately.
   - `AgentOrbit`: pauses scheduling when `document.hidden === true`, when off-screen (`IntersectionObserver` false), or when on an unleased/Grid-hidden canvas tile; resumes smoothly when visible & leased.
   - `gridEngine`: `raf === 0` once `slot.still && !busy`.
4. **SMIL & Compositor Layer Audit:**
   - `ConnectionLayer`: renders zero `<animateMotion repeatCount="indefinite">` elements when `gridMode === true`, `overviewOpacity >= 1`, or wire endpoints are outside `visibleWorldRect`.
   - Static check: `src/canvas/WorktreeLabelLayer.tsx`, `src/canvas/SpatialWaypointsLayer.tsx`, and `.tc-br-driven` in `src/index.css` contain zero `backdropFilter` / `backdrop-filter`; `.tc-seat` in `src/index.css` contains no permanent `will-change: width, height`.
   - Grid browser projection exception preserved: `.tc-wd-main[data-window]` and `.tc-pane[data-browser]:not([data-phase])` remain transparent with `backdrop-filter: none`.
5. **Drag / Pan / Zoom Smoothness Preservation:**
   - Starting pan/zoom/drag sets `data-canvas-moving="1"` and enables `will-change: transform` on the viewport container; `120–150 ms` after motion settles, removes both `data-canvas-moving` and `will-change` cleanly (zero lingering GPU promotion).
