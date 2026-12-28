# Featherweight Feynest — Artifact & Daemon Security Audit (Tracks T2, T4, T6)

Read-only security architecture review grounded in the current `/Users/openclaw/tacit` codebase.

---

# AUDIT 1: Same-Workdesk Shared Artifact Renderer Process (Track T6)

## 1. Current Security Boundary (Exact Baseline)

Today, artifact isolation is built from **five layered defenses**:

1. **Scheme & Origin Isolation (`shared/artifacts.ts:15,346-359`, `electron/artifact-store.ts:39-41`, `electron/artifact-sandbox.ts:15-18`, `electron/main.ts:628`)**
   - `feynest-artifact` is registered via `protocol.registerSchemesAsPrivileged` with `{ standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true }` and **no `bypassCSP`**.
   - Every artifact gets its own host/origin: `feynest-artifact://<key>/...` where `<key> = sha256(realDir).slice(0, 24)`.
   - All files are confined via `resolveArtifactFile` (`electron/artifact-store.ts:55-70`) using `fs.realpathSync` containment (refuses `..`, backslashes, NULs, symlinks escaping `realDir`).
   - Built-in viewers (`/__feynest/viewers/*`, `/__feynest/kit/v1/*`, `/__feynest/files.json`) are served under the artifact's own `<key>` origin (`electron/artifacts.ts:303-355`).

2. **Session / Partition Boundary (`shared/artifacts.ts:328`, `electron/artifact-sandbox.ts:32-73`, `electron/main.ts:9487-9496`)**
   - Live artifacts run in `ARTIFACT_PARTITION = "persist:feynest-artifacts"` via `<webview partition={ARTIFACT_PARTITION}>` (`src/artifacts/ArtifactFrame.tsx:97-105`), and offscreen captures/checks use the same `Session` (`electron/artifact-capture.ts:40`, `electron/artifact-check.ts:227`).
   - **Existing gap to note**: `persist:feynest-artifacts` is currently **one global partition across all workdesks**, not per-workdesk. Cross-workdesk separation today relies solely on per-artifact origins (`<key>`), so third-party HTTP caches / network state in the single `Session` are not partitioned by workdesk (and if two workdesks open the same project folder, they share `<key>`).
   - `session.defaultSession` (the app window) only mounts `installArtifactThumbnails(..., { onlyThumbnail: true })`, serving **only** `.versions/thumb.png` (`electron/artifact-sandbox.ts:69-73`, `electron/artifacts.ts:313-317`). `index.html:7` enforces `default-src 'self'; img-src ... feynest-artifact:; frame-ancestors 'none'`.

3. **Webview Hardening & Zero Preload (`electron/artifact-sandbox.ts:79-95`, `electron/main.ts:3778-3812`)**
   - `mainWindow.webContents.on("will-attach-webview")` intercepts `webPreferences.partition === ARTIFACT_PARTITION` and runs `prepareArtifactWebview`: deletes `preload`, enforces `nodeIntegration: false`, `nodeIntegrationInSubFrames: false`, `nodeIntegrationInWorker: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, `plugins: false`, `webviewTag: false`, `experimentalFeatures: false`, `enableBlinkFeatures: ""`.
   - `isArtifactSession(guest.session)` prevents browser-observer attachment (`did-attach-webview` at `electron/main.ts:3810`) and Chrome UA / login-watch / popup handling (`web-contents-created` at `electron/main.ts:9559-9562`).
   - Result: **zero `window.feynest`/`window.tacit` bridge, zero `ipcRenderer`, zero Node**.
   - **Important sole app-facing side-channel**: For Design Boards (`viewerFor(entry) === "board"`), `src/artifacts/ArtifactFrame.tsx:73-84` listens to `<webview>` `console-message` for `BOARD_HANDOFF_PREFIX` (`__FEYNEST_BOARD_HANDOFF__:`), validates via `parseBoardHandoff`, and `ArtifactFullView.tsx:338-375` inserts the resulting text into the creator agent's or workdesk manager's chat draft (and copies to clipboard).

4. **Network, Permission & Navigation Confinement (`electron/artifact-sandbox.ts:27-62`, `electron/artifacts.ts:121-163`, `electron/artifact-navigation.ts:5-15`)**
   - `ses.webRequest.onBeforeRequest` resolves `owner = ownerKeyOf(details.webContents)` from the **top-level** `contents.getURL()` and passes it to `artifactRequestAllowed(url, owner, internetAllowed(manifest))`:
     - `feynest-artifact://`: ONLY `u.hostname === ownerKey` (blocks cross-artifact reads even within the same workdesk).
     - `http/https/ws/wss`: ONLY when `manifest.allowInternet === true && manifest.origin !== "imported"`.
     - `file:`, `tc-attachment:`, `chrome:`, `ftp:`, `javascript:`: always blocked.
   - Offline artifacts ALSO receive `offlineCsp(key)` (`connect-src`/`frame-src`/`img-src`/etc. locked to `'self' feynest-artifact://<key> data: blob:; form-action 'none'; base-uri 'self'`).
   - Permissions allow only `fullscreen` and `clipboard-sanitized-write`; devices, display media, and `will-download` are denied.
   - `guardArtifactContents` denies all popups (`setWindowOpenHandler -> deny`) and blocks `will-navigate` / `will-redirect` outside `feynest-artifact://<same-key>/`.

5. **IPC Confinement (`electron/artifacts-ipc.ts:31-137`)**
   - Every `artifacts:*` handler verifies `isAppSender(event)` and validates `key` against `/^[0-9a-f]{24}$/` + `service.lookup(key)`. Imported artifacts are barred from `setAllowInternet(true)` at line 85.

---

## 2. Exact Chromium Process-Model Mechanics (Electron 41 / Chromium 144+)

Why the benchmark in `docs/research/2026-12-29-featherweight-feynest-architecture.md:48-57` measured 273 MB for `<webview>` vs 181 MB for "Iframes, one shared host" — and why naive sharing fails or weakens security:

1. **StoragePartition (`Session` / `partition`) is a hard process boundary.**
   - Two `WebContents` or frames in different Electron partitions **never** share a renderer process, cookies, HTTP cache, `localStorage`, `IndexedDB`, or `ServiceWorker`s.
   - Moving from global `persist:feynest-artifacts` to per-workdesk partitions (`persist:feynest-artifacts-<workdeskHash>`) gives **kernel/browser-enforced cross-workdesk isolation** (and remember: `electron/main.ts:3781` currently checks `webPreferences.partition === ARTIFACT_PARTITION`; if per-workdesk partitions are added, that MUST change to `isArtifactPartition(webPreferences.partition)` — otherwise artifact webviews fall through into the regular browser branch and receive `guestObserverPreloadPath()` and `apiServer.browser.watch()`!).

2. **Site Isolation (`SitePerProcess`, default-on) isolates distinct `SiteInfo`s into separate renderer processes.**
   - Today's URLs `feynest-artifact://<keyA>/` and `feynest-artifact://<keyB>/` are distinct hosts with no common eTLD+1 -> distinct `SiteInfo`s -> Chromium **always** spawns a separate renderer process per artifact, even inside the same `Session`.
   - **Never** pass `--disable-site-isolation-trials`, `--disable-features=SitePerProcess`, or `--process-per-site` globally: Electron flags are process-wide and would weaken Site Isolation for **regular browser tiles** (holding authenticated Gmail, GitHub, banking sessions).

3. **Separate `<webview>` elements do NOT reliably share a process even on the same origin.**
   - Each `<webview>` creates a separate Guest `WebContents` with its own `BrowsingInstance`.
   - Under Chromium's default `process-per-site-instance`, unrelated `BrowsingInstance`s get separate renderer processes unless either:
     - Chromium's soft process limit (`GetMaxRendererProcessCount`) is hit, OR
     - `ProcessPerSiteUpToMainFrameThreshold` matches **both** identical `StoragePartition` AND identical `SiteInfo` (and is not opted out by `Origin-Agent-Cluster` / process-lock mismatch — and even then is subject to Chromium's main-frame reuse cap and heuristics).
   - Electron's old `webPreferences.affinity` was removed years ago and does not exist in Electron 41.

4. **HTML `<iframe>`s inside `mainWindow` are a SECURITY NO-GO.**
   - An `<iframe>` inside `mainWindow` **cannot** be assigned an Electron `partition` — it always runs inside **`session.defaultSession`** (the app's own session).
   - That would require: (a) loosening `index.html:7` CSP (`frame-src`), (b) removing `onlyThumbnail: true` on `defaultSession` (`electron/artifact-sandbox.ts:69-73`), and (c) multiplexing artifact `webRequest`, permissions, and downloads onto `defaultSession` alongside app UI, `tc-attachment://`, auth, and PDF viewers. Any bug or bypass in `defaultSession` policy exposes app resources/session state.

5. **`<iframe sandbox="allow-scripts">` (opaque origin) in Chromium 144+ (`IsolateSandboxedIframes`):**
   - Desktop Chromium enables `IsolateSandboxedIframes` (default grouping `per-origin` by precursor origin):
     - Sandboxed iframes with **different** precursor hosts (`feynest-artifact://<keyA>` vs `<keyB>`) STILL get **separate OOPIF renderer processes** (no RAM saved!).
     - Sandboxed iframes with the **same** precursor host (`feynest-artifact://<wd>/<keyA>/` and `<keyB>/`) share **one** sandboxed OOPIF process (separate from the parent window), while each iframe gets an opaque `null` origin (blocking cross-iframe DOM/JS and storage).
     - **HOWEVER**: (a) inside `mainWindow` it still lives in `session.defaultSession` (NO-GO); (b) inside a single `<webview>` you cannot interleave independent canvas tiles in z-order with terminals/notes/browsers; (c) opaque `null` origins break `sessionStorage`/`localStorage` (used by `src/artifact-viewers/board.ts:127,233`) and break `board.ts:518`'s nested `<iframe sandbox="allow-scripts allow-same-origin" srcdoc=...>` artboard token injection, and break `/__feynest/files.json` same-origin fetches (`src/artifact-viewers/gallery.ts:10`, `common.ts:36`) unless CORS headers are opened!

6. **Subdomain grouping (`feynest-artifact://<keyA>.<wd>.feynest` vs `<keyB>.<wd>.feynest`) — the ONLY way to keep distinct web origins while sharing a Chromium site:**
   - Because `feynest-artifact` has `standard: true`, Chromium's `SiteInfo::GetSiteForOrigin` computes eTLD+1 (`<wd>.feynest` for unknown 1-label registry `.feynest`), giving both artifacts the same `SiteInfo` (eligible for process sharing inside the same `StoragePartition`) while keeping **distinct web origins** (SOP separates DOM, `localStorage`, `sessionStorage`, `IndexedDB`, `CacheStorage`, `ServiceWorker`).
   - **Caveats**: (a) `document.cookie` / `Set-Cookie` with `Domain=<wd>.feynest` WOULD cross origins unless blocked at the session layer (`ses.cookies` / stripping `Set-Cookie` & `Cookie` headers); (b) shared process = shared V8/renderer address space (Spectre / renderer RCE reads sibling artifacts in that process); (c) for separate `<webview>`s, actual process coalescing still depends on Chromium's `ProcessPerSiteUpToMainFrameThreshold` and must be measured empirically in Electron 41 before relying on it.

---

## 3. Attack Vectors Opened by Origin or Process Sharing

| Threat | Shared Origin (`feynest-artifact://<wd>/<key>/`) | Shared Process, Distinct Origins (`<key>.<wd>.feynest`) | Per-Artifact Process (Today + Living Paper) |
|---|---|---|---|
| **Offline / `origin: "imported"` → Online exfiltration** | **CRITICAL.** Offline/imported artifact scripts into sibling `allowInternet: true` artifact's DOM/window, or triggers `webRequest` confusion because `ownerKeyOf(details.webContents)` (`artifact-sandbox.ts:27-30,46-48`) only reads top-level `contents.getURL()`. Exfiltrates local artifact data to attacker server. | **HIGH** if imported/offline and online share a process: renderer/V8 bug or Spectre leaks secrets across same-process heap; `webRequest` still separates normal fetches by origin. | **Blocked** (separate origin + separate process + per-artifact `webRequest`). |
| **Cross-artifact file theft (`/__feynest/files.json`, `data/*.csv`)** | **CRITICAL.** Same-origin `fetch('/<otherKey>/data/secrets.json')` succeeds with zero CORS prompt; breaks `artifactRequestAllowed` isolation (`artifacts.ts:132`). | **Blocked** by SOP + `artifactRequestAllowed` (distinct host `<key>.<wd>.feynest`). | **Blocked.** |
| **Persistent MITM via ServiceWorker / Storage poisoning** | **CRITICAL.** One malicious artifact registers a `ServiceWorker` at `/` or poisons `localStorage`/`IndexedDB`/`CacheStorage` in `persist:` storage; survives tile close and hijacks every other artifact in the workdesk. | **Blocked** for SOP storage/SW. **MEDIUM** for cookies (`Domain=<wd>.feynest`) unless cookies are disabled on `feynest-artifact://`. | **Blocked.** |
| **Design Board handoff spoofing (Agent Prompt Injection)** | **HIGH.** Any sibling artifact sharing origin (or sharing a host `<webview>`) with a Design Board can invoke `console.info("__FEYNEST_BOARD_HANDOFF__:" + ...)` or script into the board DOM (`ArtifactFrame.tsx:73-84`, `ArtifactFullView.tsx:338-360`), injecting crafted prompts into the agent's or manager's chat draft! | **Blocked** at JS/DOM level (separate `<webview>` and origin). | **Blocked.** |
| **Spectre / Timing / Renderer RCE** | **HIGH.** Shared V8 heap & address space across all artifacts in workdesk. | **MEDIUM-HIGH.** Same address space across co-located artifacts (unacceptable if `origin: "imported"` shares with trusted local artifacts). | **Blocked** by OS process boundary. |
| **Stealing `window.feynest` / MCP hooks** | **Blocked** (zero preload, `contextIsolation: true`, `sandbox: true`, `isArtifactSession` skips `browser-observer-preload`), **UNLESS** someone replaces `<webview>` with `<iframe>` in `mainWindow` or forgets to widen `electron/main.ts:3781` for per-workdesk partitions! | **Blocked** (same caveat on `main.ts:3781`). | **Blocked.** |
| **Cross-workdesk exfiltration** | **CRITICAL** if partition stays global `persist:feynest-artifacts` or workdesk ID isn't in partition + host. | **Blocked** iff per-workdesk partition `persist:feynest-artifacts-<wd>` is enforced. | **Improved** by migrating from global `persist:feynest-artifacts` to per-workdesk partition. |

---

## 4. Verdict & Concrete Security Design

### Verdict: **NO-GO for shared-origin / `mainWindow`-iframe hosting; CONDITIONAL-GO (and NOT RECOMMENDED for Wave 1–2) for same-workdesk process sharing — Ship Living Paper + Per-Workdesk Partitions First.**

**Why Living Paper wins on both RAM and security:**
- From `docs/research/2026-12-29-featherweight-feynest-architecture.md:48-57,140-154`:
  - Living Paper snapshots cost **~7 MB/tile** (6 tiles = 113 MB total, vs 273 MB for 6 live `<webview>`s = **−160 MB**).
  - Living Paper caps **total live pages (browsers + artifacts combined) to 4**.
  - Under a 4-page shared pool, at most 1–4 artifacts are live at once (typically 1–2 alongside 2–3 browsers). Sharing a renderer process among 2–4 live artifacts saves **at most ~15–45 MB** in the absolute worst case — less than 10% of the Living Paper win — while introducing site-isolation/cookie/co-location complexity and brittle dependency on Chromium's `<webview>` process-reuse heuristics.
- **Recommended T6 architecture (Phase 1 / Wave 1–2): KEEP per-artifact origin (`feynest-artifact://<key>/`) and per-artifact renderer process inside Living Paper's 4-page live pool, AND upgrade the global `persist:feynest-artifacts` partition to per-workdesk partitions (`persist:feynest-artifacts-<workdeskHash>`).**

### Mandatory Conditions IF Same-Workdesk Process Sharing Is Ever Enabled Later (CONDITIONAL-GO Spec)

If measurements *after* Living Paper ships still justify chasing ~15–45 MB, same-workdesk sharing may ONLY be enabled if **ALL 8 invariants** hold simultaneously:

1. **Per-workdesk partition (never global, never `defaultSession`)**:
   - Partition name: `persist:feynest-artifacts-<sha256(workdeskId).slice(0,16)>` for local offline artifacts.
   - `electron/main.ts:3781` MUST match `isArtifactPartition(webPreferences.partition)` and `isArtifactSession(ses)` MUST track a `WeakSet<Session>` of installed artifact sessions — **never** a single `artifactSession` variable (`electron/artifact-sandbox.ts:20-24`).
   - Never host artifacts as raw `<iframe>`s in `mainWindow` (`session.defaultSession`).
2. **Never share a web origin**:
   - **FORBIDDEN**: path-sharing (`feynest-artifact://<workdesk>/<key>/`).
   - **REQUIRED**: distinct origin per artifact via subdomain (`feynest-artifact://<key>.<workdeskHash>.feynest/`) AND disable/block all cookies on `feynest-artifact://` (`onHeadersReceived` strip `Set-Cookie`, `onBeforeSendHeaders` strip `Cookie`, refuse `document.cookie` persistence) so `Domain=<workdeskHash>.feynest` cannot bridge origins.
3. **Strict trust-tier isolation (opt-out for untrusted & online artifacts)**:
   - `origin === "imported"` artifacts MUST run in an **ephemeral, isolated, per-artifact non-persistent partition** (`feynest-artifact-imported-<key>`, no `persist:`), NEVER sharing a process or partition with local artifacts.
   - `allowInternet === true` artifacts MUST run in a **separate partition** (`persist:feynest-artifacts-online-<workdeskHash>` or per-artifact) so an offline local artifact never shares V8 address space or HTTP cache with an internet-connected artifact.
   - Design Boards (`viewerFor(entry) === "board"`, which have the `BOARD_HANDOFF_PREFIX` console→draft channel) MUST remain in a dedicated `<webview>` (never co-hosted in a shared shell webview).
4. **Never disable Site Isolation or enable `--process-per-site` globally**:
   - Zero Chromium command-line weakening (`SitePerProcess` stays strictly enabled for all browser tiles).
5. **Per-request owner verification via initiating frame, not just top-level `webContents.getURL()`**:
   - In `webRequest.onBeforeRequest`, check `details.frame?.url` / `details.initiator` in addition to `ownerKeyOf(details.webContents)` and verify the artifact key actually belongs to that partition's `workdeskId` (preventing cross-workdesk artifact key guessing!).
6. **Zero preload, `sandbox: true`, `contextIsolation: true`, `ServiceWorker` blocked**:
   - Preserve every flag in `prepareArtifactWebview` (`electron/artifact-sandbox.ts:81-95`).
   - Keep `offlineCsp` on all offline/imported artifacts and add `sandbox` / deny `ServiceWorker` registration on shared-site origins.
7. **Workdesk-scoped `ArtifactLookup`**:
   - Each workdesk's `Session` receives a lookup scoped strictly to artifacts belonging to THAT `workdeskId` (not global `artifactService.lookup(key)` which currently resolves keys from *any* workdesk!).
   - **Actionable fix even WITHOUT process sharing**: Today `electron/main.ts:9488` passes global `artifactService.lookup(key)` to the single `artifactSandboxSession`. Scoping `lookup` by `workdeskId` on per-workdesk sessions closes cross-workdesk key access completely.
8. **Measure actual Electron 41 `<webview>` coalescing first**:
   - Verify with `app.getAppMetrics()` in a packaged test that two `<webview>`s on `<keyA>.<wd>.feynest` and `<keyB>.<wd>.feynest` actually share a `pid` without global flags; if Chromium still assigns 2 PIDs (due to separate `BrowsingInstance`s), do **not** weaken origin isolation to force it.

---

## 5. Mandatory Automated Security Tests — `tests/featherweight-t6-security.test.ts`

1. **Cross-workdesk partition & lookup isolation**:
   - Two workdesks `wdA`, `wdB` get distinct partitions (`partitionForArtifactWorkdesk(wdA) !== partitionForArtifactWorkdesk(wdB)`) and distinct `Session` objects; `isArtifactSession` recognizes both and rejects `defaultSession` and `persist:browser-*`.
   - `handleArtifactRequest` on `wdA`'s scoped lookup returns `404` for an artifact key belonging only to `wdB`.
2. **`will-attach-webview` partition guard completeness**:
   - Static + unit test verifying `electron/main.ts` routes **every** artifact partition (including per-workdesk & imported partitions) through `prepareArtifactWebview` and NEVER attaches `guestObserverPreloadPath()` or `apiServer.browser.watch()` to any artifact webview.
   - Verify `prepareArtifactWebview` strips any renderer-supplied `preload`, forces `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `webviewTag: false`, `plugins: false`, and rejects non-`feynest-artifact://` `src`.
3. **Origin & network isolation (no cross-artifact reads, no offline→online pivot)**:
   - Artifact A (`allowInternet: false`) cannot fetch `feynest-artifact://<keyB>/...`, `https://...`, `file://...`, or `tc-attachment://...` even when Artifact B in the same workdesk has `allowInternet: true`.
   - `origin: "imported"` artifact ALWAYS gets `offlineCsp`, ALWAYS fails `internetAllowed()`, is refused by `artifacts:set-allow-internet`, and (if sharing is ever enabled) gets an isolated non-persistent partition distinct from local artifacts.
4. **`defaultSession` / `mainWindow` CSP & thumbnail-only confinement**:
   - Verify `index.html` CSP never adds `frame-src feynest-artifact:` and `installArtifactThumbnails` on `defaultSession` refuses `index.html`, `/__feynest/view.html`, `/__feynest/files.json`, and `data/*` (returns 404 for everything except `.versions/thumb.png`).
5. **No global Chromium Site Isolation weakening**:
   - Static check on `electron/main.ts` and `electron/artifact-sandbox.ts` asserting absence of `disable-site-isolation`, `SitePerProcess` disablement, and `process-per-site` switches.
6. **Design Board `BOARD_HANDOFF_PREFIX` isolation**:
   - Verify non-board artifacts do NOT register a `console-message` handoff listener (`ArtifactFrame.tsx:73`), and `parseBoardHandoff` rejects oversized payloads (>64 KB), traversal in `artboardFile`, invalid `artboardId`, and out-of-range coordinates.
7. **Living Paper snapshot/lease security**:
   - Unleased/paper tiles render only `.versions/thumb.png` (`<img>`, zero active JS execution); snapshot capture (`captureArtifact`) uses the artifact's workdesk sandboxed session (never `defaultSession`), never captures cross-workdesk artifacts, and `guardArtifactContents` stays installed on both live webviews and offscreen capture windows.
8. **Cookie & ServiceWorker stripping (if subdomain sharing is ever enabled)**:
   - Verify `Set-Cookie` / `Cookie` headers are stripped on `feynest-artifact://` responses/requests so `Domain=` cookies cannot leak across artifact subdomains.

---
---

# AUDIT 2: Immortal C Daemon Pipe Sessions & Closed-Window Fail-Closed Approvals (Tracks T2 & T4)

## 1. C Worker Daemon (`feynest-worker-daemon.c` & `client.ts`) Security & Reliability Audit

The existing C daemon (`electron/worker-daemon/native/feynest-worker-daemon.c`, 2,315 lines) already has solid foundations: `umask(0077)` around `bind()` + `chmod(0600)` (`:2098-2111`), 256-bit `arc4random_buf` token written atomically with `0600` (`:1942-1976`), never passed in `argv`/`env`, explicit `envp` built strictly from `req.env` (`:1464-1495`), and `client_pending_bytes` hard disconnect at 16 MB (`:1084-1091`).

However, our line-by-line audit found **9 concrete vulnerabilities / hazards** that MUST be fixed when extending `feynest-worker-daemon.c` (and Node fallback `server.ts`) for **plain-pipe sessions**:

### 1.1 Socket, Token, Symlink & Connection Hardening
- **Missing kernel peer-UID check (`getpeereid`)**: `accept()` (`feynest-worker-daemon.c:2245`) does not check peer credentials. Add `uid_t euid; gid_t egid; if (getpeereid(cfd, &euid, &egid) != 0 || euid != geteuid()) { close(cfd); continue; }` as kernel-enforced defense-in-depth alongside `0600` + 256-bit token.
- **Missing `O_NOFOLLOW` on lock and meta writes**:
  - `take_start_lock` (`:1923,1929`): add `O_NOFOLLOW` to `open()` and use `lstat()` instead of `stat()` so a pre-planted symlink cannot redirect lock/unlink operations.
  - `write_meta_atomic` (`:1945`): add `O_NOFOLLOW` to `open(tmp_path, ...)`.
  - Verify socket parent directory is owner-owned (`st.st_uid == geteuid()`) and not group/world-writable (`(st.st_mode & 0022) == 0`).
- **Unbounded client connections & no auth timeout**: `accept()` (`:2244-2253`) accepts unlimited FDs with no auth deadline. Enforce `MAX_CLIENTS = 64` and disconnect any unauthenticated client after `AUTH_TIMEOUT_MS = 5000` so leaked or rogue connections cannot exhaust `NOFILE` / `poll()`.
- **JSON parser edge cases (`:417-449, 526-568, 1844-1870`)**:
  1. `j_parse_raw_str` (`:429-442`) decodes `\u0000` into a literal NUL byte inside `v->sval` while `v->slen` counts past it, causing C-string truncation mismatches in `strcmp`/`timing_safe_eq`/`execvp`/`chdir` (`terminalId`, `token`, `file`, `cwd`, `args`, `env`). **Fix**: reject `\u0000` (and raw `\0` in `client_read` `:1856`) in all identifier/path/env/token fields (and reject raw NUL bytes in NDJSON frames completely; binary pipe writes if ever needed must be base64-encoded).
  2. `timing_safe_eq` (`:207-218`) uses `strlen()`: switch to length-aware `timing_safe_eq_n(const char *a, size_t la, const char *b, size_t lb)` using `v->slen` so embedded NULs can never shorten comparison.
  3. `j_parse_val` (`:526`) uses `strtod()`, which accepts hex floats (`0x1p4`), `inf`, and `nan`; casting `NaN`/overflow to `int64_t` in `j_i64` (`:567`) is C undefined behavior. Reject non-JSON number syntax (or check `isfinite(n)` + integer range bounds before casting).

### 1.2 Bounded `stdin` / `stdout` / `stderr` Ring Buffers (CRITICAL — Real Crash Bug Found!)
- **EXISTING BUG — Unbounded `pty_out` (stdin queue) causes daemon `abort()`**:
  - `feynest-worker-daemon.c:1772-1786` appends every `write` RPC into `live->pty_out` (`buf_add(&live->pty_out, data, dlen)`) with **zero size cap**! If a child stops reading stdin (e.g., blocked CLI or deadlocked pipe), `pty_out` grows until `xrealloc` hits `abort()` (`:86`), **killing the entire daemon and every surviving agent**!
  - **Fix for both PTY and pipe sessions**: Cap per-session `stdin` buffer at `MAX_STDIN_QUEUE_BYTES = 4 MB` (configurable). When exceeded, return `{ ok: false, error: "stdin_backpressure" }` to the `write` RPC (never `abort()`, never silently drop bytes mid-JSON-RPC line!).
  - Support an explicit `close_stdin` (`op: "close_stdin"`) RPC for pipe sessions (needed for graceful EOF on `claude -p` / ACP), and handle `EPIPE` in `flush_stdin_writes` by closing `stdin_fd` cleanly and notifying watching clients (without killing the session prematurely while stdout is still draining).
- **Separate `stdout` & `stderr` streams with bounded sequence-numbered ring buffers for pipe sessions**:
  - **NEVER** reuse `pty_replay_t` (`:697-715`, 190 KB ANSI-mode buffer) or `catch_up_client` (`:1147-1164`, injects `\033c` `SCREEN_RESET`) for pipe sessions! Injecting `\033c` or truncating mid-line corrupts Claude stream-json / Codex JSON-RPC / ACP JSON-RPC and can silently destroy a pending permission prompt.
  - **Required pipe ring-buffer design**:
    - Maintain two independent bounded buffers per pipe session:
      - `stdout`: **line/chunk ring buffer** with a hard byte cap (e.g., `MAX_PIPE_STDOUT_RING_BYTES = 8 MB` per session, capped globally e.g. `MAX_TOTAL_RING_BYTES = 64 MB` across daemon to respect the `≤ 15 MB` for 6 sessions gate — e.g. `2 MB` default per session stdout, `256 KB` per session stderr, dynamically sized from 0 so idle sessions use ~0 KB!).
      - `stderr`: bounded ring buffer (`256 KB` cap), tagged `stream: "stderr"` on wire events.
    - Every emitted chunk/line gets a **monotonic 64-bit per-session sequence number (`seq`)**:
      - `event: "pipe_data"`, `{ terminalId, instanceId, stream: "stdout" | "stderr", seq, data }`.
      - When the ring evicts oldest entries (always evict **whole newline-delimited frames** for stdout, never mid-line, unless a single line exceeds the entire ring!), advance `firstAvailableSeq` and mark `truncated: true`.
      - On client backpressure (`client_pending_bytes > max_backlog`) for pipe sessions: **NEVER silently drop frames and send `\033c`!** Either pause delivering to that slow client and disconnect it at `max_backlog_hard` so the client cleanly reconnects and calls `attach(..., afterSeq)` from its last processed `seq`.

### 1.3 Secret & Environment Scrubbing on Spawn
- Today `spawn_pty_session` (`:1464-1495`) builds `envp` strictly from `req.env` (good — does not leak daemon `environ`), **but**:
  1. **Zero secrets in daemon heap**: `c->in_buf` (`:1851`), parsed `req` (`jval_t`), and `envp` strings hold plaintext `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `FEYNEST_MCP_TOKEN`, OAuth tokens. Use `memset_s()` (available natively on macOS `<string.h>` with `__STDC_WANT_LIB_EXT1__ 1`, or `volatile` wipe loop) on `envp` strings, `jval_t` `J_STR` buffers for `spawn`/`auth`, and the consumed prefix of `c->in_buf` immediately after `fork()`/`auth`.
  2. **Scrub loader/injection env vars in C daemon**: Strip `DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `DYLD_FRAMEWORK_PATH`, `DYLD_FALLBACK_LIBRARY_PATH`, `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, `LD_PRELOAD` if ever passed in `req.env` (defense-in-depth beyond `client.ts:95-101`). Also strip `FEYNEST_WORKER_DAEMON_TOKEN` if any caller accidentally sets it.
  3. **Never echo secrets in `list` / `attach` / logs**: Never store `req.env` or `req.args` on `live_session_t` or `exited_session_t` (only `cwd`, `pid`, sanitized `meta` (`provider`, `toolPack`, `kind: "pty" | "pipe"`), `startedAt`, `seq` cursors).

### 1.4 Pipe Spawn Process-Group & FD Leak Invariants (macOS-specific!)
When adding `spawn_pipe_session` (`mode: "pipe"`) using `pipe()` + `fork()` on macOS:
1. **`setsid()` (or `setpgid(0, 0)`) in the child is MANDATORY.**
   - `signal_session` (`:1197-1204`) and `is_session_gone` (`:1206-1212`) call `kill(-s->pid, sig)` and `kill(-s->pid, 0)`. `forkpty()` calls `setsid()` automatically; plain `fork()` does **not**! Without `setsid()` in the child, `kill(-s->pid, SIGHUP/SIGTERM/SIGKILL)` fails with `ESRCH`, leaving orphaned grandchild processes (MCP bridges, shell subcommands) alive forever.
   - Note on graceful stop signal for pipes vs PTYs: PTYs stop with `SIGHUP` then `SIGKILL`; pipe CLIs (Claude/Codex/ACP) expect `close(stdin_fd)` + `SIGTERM` to `-pid`, then `SIGKILL` after `g_kill_grace_ms` (1500 ms).
2. **Safe FD wiring without `pipe2(O_CLOEXEC)` (absent on macOS)**:
   - Immediately call `set_fd_flags(fd, ...)` (`FD_CLOEXEC`) on all 6 pipe FDs + `err_pipe[0..1]` right after `pipe()`.
   - Before `dup2` in the child, ensure `err_pipe[1]` is `>= 3` (`fcntl(err_pipe[1], F_DUPFD_CLOEXEC, 3)` if `< 3`) so `dup2(..., 0/1/2)` can never overwrite `err_pipe[1]`.
   - Ensure `stdin_pipe[0]`, `stdout_pipe[1]`, `stderr_pipe[1]` are moved out of `0/1/2` if any collision occurred before calling `dup2` onto `STDIN_FILENO`, `STDOUT_FILENO`, `STDERR_FILENO`, then clear `FD_CLOEXEC` ONLY on FDs `0, 1, 2` (note: `dup2` clears `FD_CLOEXEC` on newfd unless `oldfd == newfd` — explicitly handle `oldfd == newfd` by clearing `FD_CLOEXEC`!).
   - Close all 6 original pipe FDs (`> 2`) in the child, and close child ends (`stdin_pipe[0]`, `stdout_pipe[1]`, `stderr_pipe[1]`) in the parent immediately after `fork()` (and on every error path!).
   - Set parent ends (`stdin_pipe[1]`, `stdout_pipe[0]`, `stderr_pipe[0]`) to `O_NONBLOCK | FD_CLOEXEC`, and close all three in `live_session_free` and `handle_session_exited` (after draining remaining stdout/stderr!).
   - **Exit draining order**: On `SIGCHLD` (`reap_children`), drain BOTH `stdout_fd` AND `stderr_fd` to EOF (`EAGAIN` / `0`) before closing them and emitting `exit` — otherwise the final JSON-RPC `result` / error line printed right before `exit()` is lost!
   - Wait for `waitpid` AND `stdout_fd == -1`? Better: on `waitpid` exit, do a non-blocking drain loop up to `1 MB` on `stdout_fd` and `stderr_fd` (as `handle_session_exited` already does for `master_fd` at `:1304`), flush UTF-8 carry, close FDs, then emit `exit`.

### 1.5 Crash / Reattach Replay Races
- **Cursor-based atomic attach**:
  - `attach` for pipe sessions accepts `{ op: "attach", terminalId, afterSeq?: number }`.
  - In the single-threaded C event loop, `attach` synchronously: (1) adds `client` to `watching`, (2) snapshots all ring entries with `seq > afterSeq`, and (3) writes the `attach` response `{ ...info, nextSeq, firstAvailableSeq, truncated, replayChunks: [{ stream, seq, data }] }` **before** any subsequent `pipe_data` event (which will have `seq > nextSeq`).
  - Client deduplicates strictly by `seq > lastProcessedSeq` (closing any race between replay and live stream!).
- **Single-writer lock / exclusive pipe controller**:
  - Unlike PTYs (where multiple observers can harmlessly view), two simultaneous `ChatEngine` instances writing JSON-RPC responses to the same pipe session's `stdin` will corrupt protocol framing or double-answer an approval.
  - Enforce a single active `controller` client per pipe session (via `attach` with `takeControl: true`, or monotonic `controllerEpoch` checked on `write` / `close_stdin`), rejecting writes from superseded/stale connections with `not_controller`.

### 1.6 Version-Skew Safe Upgrades (Never Kill Live Agents!)
- **Current blocker**: `electron/worker-daemon/client.ts:276` refuses to connect if `meta.protocolVersion !== WORKER_DAEMON_PROTOCOL_VERSION`, and `retireIncompatible()` (`:380-397`) **throws** when a v2 daemon still holds live workers. Simply bumping `PROTOCOL_VERSION` from `2` to `3` will break every user who upgrades Feynest while an agent is running!
- **Required upgrade design (Backward-Compatible v2 → v3 + Side-by-Side Drain)**:
  1. **Keep Protocol v2 framing, ops, and responses 100% backward compatible** in the v3 daemon, and advertise `capabilities: ["pty", "pipe", "seq-replay"]` in the `auth` / `ping` response (protocol v2 clients still work against a v3 daemon, and v3 clients can talk v2 ops to a live v2 daemon!).
  2. **When a v3 Feynest app starts and finds a live v2 daemon with active PTY workers**:
     - **NEVER kill the v2 daemon or its workers.**
     - Keep a **drain connection** to the v2 socket so all running v2 PTY terminals remain live, visible, interactive, and cleanly reattached in the UI (and v2 auto-exits via its own `idle_shutdown_ms` once its last worker ends and all exits are cleared).
     - Spawn the new v3 daemon on a **versioned socket/meta pair** (`worker-daemon-v3.sock` / `worker-daemon-v3.json`) for all newly spawned pipe & PTY sessions!
     - Once the v2 daemon has 0 live sessions and 0 unread exits, send `shutdown` to v2 and delete its stale metadata.
  3. **In `client.ts` / `main.ts`**: `daemon:status` aggregates sessions across both the active v3 daemon and any draining v2 daemon so the user always has complete visibility and control.

---

## 2. Closed-Window Fail-Closed Approval State Machine (Track T4)

### 2.1 Real Codebase Bugs / Gaps Found Today

Our audit uncovered **4 concrete fail-closed / notification bugs** in the current codebase that MUST be fixed for T4:

1. **Mac OS notifications silently die when the window is closed (`electron/main.ts:853-891`, `electron/attention-notifier.ts:227-232`)**:
   - `AttentionNotifier.issue()` stores notices in `this.pending` and calls `requestText(notice)` → `sendToWindow(mainWindow, "attention:notice", notice)`. It **never calls `deps.show()`** until the renderer replies via `attention:answer` IPC!
   - When `mainWindow` is closed (`mainWindow = null` at `main.ts:3842`), `sendToWindow` returns `false`, the notice expires after 30 s, and **zero macOS Notification Center alert is ever displayed**.
   - Worse, `openAttentionTarget()` (`main.ts:884`) immediately `return`s if `!mainWindow || mainWindow.isDestroyed()`, so clicking a notification while the window is closed does not reopen the window!

2. **Client-side auto-approvals still fire when the window is closed (`acp-policy.ts:269-286`, `acp-driver.ts:442`, `drivers.ts:264-267,441-450`)**:
   - The user explicitly chose **Option 1** ("It waits, and your phone and Mac notify you") over Option 3 ("It follows that agent's existing permission level") in `docs/research/2026-12-29-featherweight-feynest-architecture.md:187-190`.
   - Today, `evaluateAcpPermission` (`full-access`, `session-always-allow`, `workspace-edit`), Claude's `alwaysAllowed` (`drivers.ts:264`), and Codex's `allowForFullAccess` (`drivers.ts:441`) do **not** check whether a window is open — they auto-approve silently in the background even when the window is closed!
   - **Important CLI-level caveat to address explicitly**: Even if Feynest's driver stops auto-approving, a CLI already running with native auto-approve flags (e.g., Codex `approvalPolicy: "never"`, Claude `bypassPermissions`) will approve tools *inside the CLI* without ever sending a `control_request` / `requestApproval` to Feynest. On window close (or in closed-window safe mode), Feynest must either:
     - downgrade the active CLI permission mode for subsequent turns (`on-request` / `default`) and restore on window reopen, **OR** document clearly in the UI/menu-bar indicator which chats are already running in CLI-native `full-access` vs Feynest-gated wait mode — and **strictly guarantee** that *every* permission prompt reaching Feynest while no window is open ALWAYS waits (zero driver-side auto-approval).

3. **Recycled small-integer `requestId`s allow cross-restart / stale approval injection (`shared/chat-stream-acp.ts:829`, `shared/chat-stream-codex.ts:357,375,420`, `chat-engine.ts:1573-1595`, `mobile-bridge/bridge.ts:1572`, `shared/mobile-protocol.ts:944-946`)**:
   - ACP (`acp-${rpcId}`) and Codex (`codex-${message.id}`) generate small-integer `requestId`s (`acp-1`, `codex-1`) that reset to `0`/`1` on every new process!
   - `chatEngine.answer(terminalId, requestId, decision, note)` (`chat-engine.ts:1573`) and `chat:answer` IPC (`main.ts:6660`) do **not** verify `instanceId` or `askKey` or `actionDigest`!
   - `approvalChallenge` (`shared/mobile-protocol.ts:944-946`) signs `["feynest-allow-once-v1", macId, deviceId, terminalId, requestId, String(seq)]` — **NOT bound to `instanceId` or tool/input hash!**
   - **Exploit / Race scenario**: Ask `codex-1` ("Edit README.md") is shown on phone/window → process restarts or reconnects → new process emits `codex-1` ("Bash: rm -rf ...") → delayed tap from phone or stale renderer tab approves `codex-1` → **wrong command is executed!**

4. **All pending approval RPC state & `askLedger` live only in RAM (`drivers.ts:190,434`, `acp-driver.ts:144`, `chat-engine.ts:257`)**:
   - If Electron main quits/restarts/updates while a pipe session stays alive in `feynest-worker-daemon` and emits a permission request while detached:
     - `chatEngine.stopAll("restart")` (`electron/main.ts:10455`) currently kills all chats on quit (T4 replaces this with detach!).
     - On reattach, `session.events` / `history` resets `approvals: []` (`chat-engine.ts:893`), and drivers have empty `pendingInputs` / `state.permissions` / `state.approvals`. Without durable ask-ledger + replay reconstruction, pending asks are either orphaned (deadlocking the agent forever) or re-evaluated by auto-approve rules on replay!

### 2.2 Fail-Closed Approval State Machine Specification

#### States per `(terminalId, instanceId, requestId)`
Each approval ask has a globally unique, collision-free identifier:
- `askId = "${instanceId}:${rawRequestId}"` (where `instanceId` is the daemon's 128-bit UUIDv4 for that exact OS process).
- `actionHash = sha256(canonicalJson({ toolName, input }))` (hex, computed in main on receipt).

**State transitions (strictly monotonic, persisted atomically `0600` via `chatStateFile`):**
```
  [NONE]
    │  (agent stdout emits permission RPC while attached OR during seq-replay)
    ▼
  [PENDING_WAIT]  ──► Notify Mac (windowless fallback if window closed) + Notify Phone (E2EE + push)
    │                  NEVER transitions on timer, window close, renderer crash, IPC error, or reconnect!
    ├──► (Valid explicit decision from active mainWindow IPC with matching askId + actionHash)
    │         ──► CAS to [SETTLING] ──► write JSON-RPC reply to daemon stdin (with instanceId + controllerEpoch)
    │                               ──► [SETTLED: allowed_once | allowed_always | denied]
    ├──► (Valid explicit decision from paired phone via E2EE + takeSeq + voiceToken/FaceID bound to askId + actionHash)
    │         ──► CAS to [SETTLING] ──► write JSON-RPC reply to daemon stdin
    │                               ──► [SETTLED: allowed_once | denied]   (NEVER allow_always from phone)
    ├──► (Agent sends control_cancel_request / turn_ended / process exit)
    │         ──► [SETTLED: cancelled | expired]
    └──► (Daemon lost / unrecoverable stdout ring truncation while detached)
              ──► [SETTLED: cancelled] (fail closed — NEVER allow; surface error to user)
```

#### Hard Invariants of the State Machine
1. **Zero Auto-Approve Paths When Window Is Closed (`!isWindowOpen()`)**:
   - Pass `windowOpen: () => boolean` into `ChatEngine` and every driver (`Claude`, `Codex`, `ACP`).
   - Whenever `!windowOpen()`:
     - `evaluateAcpPermission` MUST return `{ decision: "ask", reason: "window-closed", notify: false }`, overriding `full-access`, `session-always-allow`, and `workspace-edit`.
     - Claude driver's `alwaysAllowed` shortcut (`drivers.ts:264`) and Codex's `allowForFullAccess` (`drivers.ts:441`) MUST be bypassed so every incoming permission RPC transitions to `PENDING_WAIT`.
   - **Never auto-approve on timeout**: `PENDING_WAIT` has **no** expiry timer that writes `allow`. (If an agent itself cancels/times out, transition to `SETTLED: cancelled`, never `allow`.)
   - **Never auto-approve on renderer disconnect / crash / reload / window close**: `mainWindow.on("closed")`, `did-start-loading`, and `render-process-gone` MUST leave every `PENDING_WAIT` ask untouched in `PENDING_WAIT`, leave the daemon pipe open, and trigger Mac + phone notification if not yet notified.
   - **C daemon is strictly passive**: `feynest-worker-daemon.c` contains **zero** approval logic and **never** synthesizes stdin bytes. If Electron main crashes or quits while an agent asks permission, the agent blocks safely on stdin until main restarts and reattaches.

2. **Guaranteed Dual Notification (Mac + Phone) While Window Is Closed**:
   - **Mac (`AttentionNotifier`)**: Add a `windowlessFallback` path in `electron/attention-notifier.ts` + `electron/main.ts:853-891`. When `!mainWindow || mainWindow.isDestroyed() || !rendererReady`:
     - Immediately format a localized-safe/ASCII fallback `{ title: "${agent} needs approval", body: maskSecrets(readBackOf(toolName, input)) }` directly in main (never exposing raw secrets/tokens/card values) and call `deps.show()` + update Dock/menu-bar badge count (`openAsks().length`).
     - Update `openAttentionTarget(target)` (`main.ts:884`): if `!mainWindow || mainWindow.isDestroyed()`, store `pendingAttentionTarget = target`, call `createWindow()`, and deliver `attention:open` once `did-finish-load` + `rendererReady` completes.
   - **Phone (`MobileBridge`)**:
     - While Electron main stays alive (window closed, menu-bar mode), `mobileService.onChatEvent` ALREADY emits E2EE `ask` + APNs push (`bridge.ts:1762-1767`). Verify `mobileService` is NOT paused or torn down on `mainWindow.on("closed")`!
     - **Important scope note (Wave 2 vs Wave 3)**: If Electron *main itself* quits (not just window close), `mobileService` shuts down (`main.ts:10451`) until Wave 3 moves the phone relay into a separate background daemon. In Wave 2, closing the window keeps main alive (menu-bar mode) so **both** Mac & phone notifications + mobile approvals stay live; during an app restart/update, agents wait safely in the C daemon and main immediately re-notifies Mac + phone upon reattach for any buffered `PENDING_WAIT` asks.

3. **Window Reopen Hydration (Exact Replay, Zero Lost Asks)**:
   - On window reopen, renderer calls `chat:open-asks` (`main.ts:6706`) and `chat:snapshot` (`main.ts:6787`).
   - `ChatEngine.openAsks()` returns every `PENDING_WAIT` ask with its `{ askId, instanceId, requestId, actionHash, toolName, input, at }` directly from the authoritative main-process ledger.
   - Because main owns the ledger, reopening the window (or reloading multiple times) always renders the exact currently open approval cards — and hides any ask that was already settled via phone while the window was closed!

4. **Cryptographic & Anti-Replay Authentication via Mobile Bridge**:
   - Keep existing E2EE (P-256 ECDH + HKDF-SHA256 + AES-256-GCM in `device-crypto.ts`), monotonic persisted `device.lastSeq` (`device-store.ts:269-275`), clock-skew window (`±2 min`, `bridge.ts:581`), `allow_always` prohibition (`approval-policy.ts:242`), risky-command Face ID ECDSA-SHA256 verification (`bridge.ts:1569-1575`), and single-use expiring `voiceToken` (`90s`, `bridge.ts:1563-1567`).
   - **Required hardening upgrades**:
     1. Upgrade `approvalChallenge` (`shared/mobile-protocol.ts:944-946`) to v2 (`feynest-allow-once-v2`) binding `instanceId` AND `actionHash`:
        `["feynest-allow-once-v2", macId, deviceId, terminalId, instanceId, requestId, actionHash, String(seq)].join("\n")`.
     2. Bind `voiceTokens` (`bridge.ts:1550`) to `{ deviceId, terminalId, instanceId, requestId, actionHash, expiresAt }` and invalidate immediately on settle, process exit, or daemon detach.
     3. Require `answer_approval` from phone AND `chat:answer` from renderer to carry `instanceId` (or composite `askId`) + `actionHash` (optional-backcompat only during migration; mandatory for v2 clients), rejecting mismatches with `ask_gone` / `stale_ask`.
     4. Persist `device-store.ts` `lastSeq` synchronously before writing the approval to daemon stdin (`takeSeq` already calls `persistence.save`, ensure atomic `fsync` + `0600` in `service.ts:97-102` with PID-suffixed temp file).

5. **Preventing Stale / Duplicate Approval Injection on Reconnect & Restart**:
   - **Durable settlement ledger**: Persist settled `(terminalId, instanceId, rawRequestId)` tuples + `lastProcessedSeq` per daemon `instanceId` in `chatStateFile` (`0600`, atomic rename+fsync, pruned on process exit).
   - **On main restart + daemon pipe reattach**:
     1. Attach with `afterSeq = persistedLastProcessedSeq` (never replay already-consumed stdout lines!).
     2. For any buffered `seq > afterSeq` stdout frames: parse in `reattachReplay` mode.
     3. Before reopening any `approval_request` found in buffered frames: check durable settlement ledger — if `(instanceId, rawRequestId)` is already `SETTLED`, **drop it silently** (never re-prompt, never write a second JSON-RPC response!).
     4. If `(instanceId, rawRequestId)` is NOT settled and NOT cancelled by a later buffered `control_cancel_request` / `turn_ended`: register it in `PENDING_WAIT` (reconstructing driver `pendingInputs` / `state.permissions` / `state.approvals`), **never auto-approve**, and fire Mac + phone notifications!
     5. If daemon reports `truncated: true` (buffer overflowed while detached): **fail closed** — mark session degraded, do NOT guess or approve anything, notify the user to inspect/interrupt.
   - **Single-settlement CAS**: `ChatEngine.answer()` atomically transitions `PENDING_WAIT -> SETTLING -> SETTLED` before writing to daemon stdin, and verifies `session.instanceId === ask.instanceId`. If Mac UI and phone tap race within the same millisecond, strictly ONE wins and writes a single JSON-RPC reply; the loser receives `{ ok: false, reason: "already_settled" }`.

---

## 3. Mandatory Security Invariants & Automated Tests

### `tests/featherweight-t2-security.test.ts` (Daemon Pipe Sessions & Hardening)
1. **Socket / meta / lock / peer-UID hardening**:
   - Under `umask(0)`, socket (`0600`), meta (`0600`), lock (`0600`), parent dir (`0700`); symlink pre-planted at `lockPath` or `metaPath.tmp` is refused (`O_NOFOLLOW`), never overwrites symlink target.
   - Peer UID enforcement (`getpeereid`) verified in C source / native binary; unauthenticated clients disconnected after auth timeout; client count cap enforced (`MAX_CLIENTS`).
2. **NUL-byte & JSON parser fuzzing**:
   - `\u0000` inside `token`, `terminalId`, `file`, `cwd`, `args`, `env`, and raw `\0` in NDJSON stream are rejected (no NUL-truncation auth bypass or `terminalId` collision).
   - Non-finite / hex numbers (`NaN`, `Infinity`, `0x10`) in `id`, `cols`, `rows`, `afterSeq` rejected without crash.
3. **Bounded `stdin` / `stdout` / `stderr` ring buffers (OOM / DoS resilience)**:
   - Blocked pipe child (never reads stdin) + continuous `write` RPCs hits `stdin_backpressure` error instead of growing memory unboundedly or crashing the daemon (`abort()`); sibling live sessions keep running unaffected.
   - Chatty pipe child emitting 30 MB on stdout + 10 MB on stderr stays under bounded RSS (`< 24 MB` for 6 sessions), preserves newline boundaries on stdout eviction, keeps stdout and stderr strictly separated, and reports `truncated: true` + accurate `firstAvailableSeq` / `nextSeq`.
   - Slow/stalled pipe client NEVER receives `\x1bc` (`SCREEN_RESET`) injected into its pipe stream; disconnecting and reattaching with `afterSeq` recovers cleanly with zero duplicate or corrupted JSON lines.
4. **Secret / env scrubbing & zero leakage**:
   - `DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` passed in `req.env` are stripped before `execvp`.
   - `list` and `attach` responses never include `env` or `args`; daemon `ps -ww -E` never exposes token or child secrets.
5. **Process-group isolation & FD leak check on pipe spawn**:
   - Pipe session child spawns a grandchild that ignores `SIGTERM`; `kill` kills the entire process group (`setsid()` + `-pid` signaling) within `kill_grace_ms`, leaving zero orphan grandchildren.
   - Inspect `/dev/fd` (or `lsof -p <childPid>`) inside spawned pipe child: **only FDs 0, 1, 2** are open — zero leaked daemon socket, signal pipe, `err_pipe`, or sibling session FDs!
6. **Crash / reattach replay race & single controller**:
   - Disconnect client while pipe child prints 1,000 numbered JSON lines; reattach with `afterSeq = 500` while child simultaneously prints lines `1001..1500` → client receives `501..1500` in exact order with **0 gaps and 0 duplicates**.
   - Stale client handle with old `controllerEpoch` / old `instanceId` cannot `write` or `close_stdin` on a taken-over or replaced pipe session.
7. **Version-skew safe upgrade (never kill live agents)**:
   - Simulate a running v2 daemon with a live PTY worker + upgraded v3 client: v3 client does NOT kill the v2 daemon or worker, keeps the v2 PTY reachable/controllable during drain, spawns new v3 pipe sessions on v3 socket, and retires v2 automatically only after v2 reaches 0 live workers and 0 unread exits.

### `tests/featherweight-t4-security.test.ts` (Closed-Window Fail-Closed Approvals & Chat Reattach)
1. **Fail-closed on window close / renderer disconnect / crash / timeout**:
   - With `windowOpen() === false`, trigger permission requests across Claude (`can_use_tool`), Codex (`item/commandExecution/requestApproval`), and ACP (`session/request_permission`) — including when session was previously in `full-access`, `auto-accept-edits`, or had `alwaysAllowed` populated:
     - **Assert**: zero bytes written to child `stdin` (no auto-approve), ask stays in `PENDING_WAIT`, and remains open past idle/timeout intervals.
   - Simulate `mainWindow.close()`, `did-start-loading`, and renderer disconnect while asks are open: **assert** asks stay `PENDING_WAIT` (never auto-approved, never lost).
2. **Mac + Phone dual notification when window is closed**:
   - With `mainWindow === null`, trigger `approval_request`:
     - **Assert**: `AttentionNotifier` invokes `deps.show()` via windowless fallback (NOT dropped waiting for renderer `attention:answer`), notification body passes `maskSecrets()` (no API keys/tokens/passwords leaked), and Dock badge increments.
     - **Assert**: `MobileBridge` emits E2EE `ask` and `pushAll("approval", ...)`.
     - **Assert**: clicking the Mac notification when `mainWindow === null` invokes window creation and delivers `attention:open` after load.
3. **Replay of pending asks on window reopen**:
   - Open approval arrives while window is closed → window reopens → `chat:open-asks` returns the exact open ask with `askId` (`instanceId:requestId`) and `actionHash`.
   - If the ask was settled from the phone while the window was closed → window reopens → `chat:open-asks` does NOT include it (zero ghost cards).
4. **Cryptographic mobile approval enforcement**:
   - Phone `answer_approval` fails closed on: bad AES-GCM tag, replayed `seq <= lastSeq`, expired timestamp (`> clockSkewMs`), `decision: "allow_always"`, risky command without valid Face ID ECDSA-SHA256 signature over `(macId, deviceId, terminalId, instanceId, requestId, actionHash, seq)`, voice approval without one-time `voiceToken` or with negation ("no, confirm") or expired/reused token, or host device attempting risky allow.
   - Valid Face ID / tap / voice approval settles the ask and writes **exactly one** JSON-RPC allow response to the daemon pipe.
5. **Stale / duplicate / cross-instance approval injection prevention**:
   - **Recycled `requestId` attack**: Process `inst-A` asks `codex-1` (`Edit README.md`); process restarts as `inst-B` and asks `codex-1` (`Bash: rm -rf /tmp/x`). Sending an approval carrying `inst-A` or `Edit README.md`'s `actionHash` is **rejected (`stale_ask` / `ask_gone`)**; zero bytes written to `inst-B` stdin!
   - **Concurrent Mac + Phone race**: Fire `chatEngine.answer()` from renderer IPC and `MobileBridge` simultaneously for the same ask → strictly **one** succeeds (`ok: true`), the other gets `already_settled`, and **exactly one** JSON-RPC reply is written to daemon stdin.
   - **Crash/restart reattach idempotency**: Settle `inst-A:req-1` → persist ledger → simulate main restart + daemon reattach replaying stdout containing `req-1` and a new unanswered `req-2` → `req-1` is **not** reopened and **not** re-answered; `req-2` enters `PENDING_WAIT` (never auto-approved) and triggers Mac + phone notifications.
   - **Truncated ring fail-closed**: Daemon reattach returns `truncated: true` → main does NOT synthesize any approval and surfaces a clear recovery/degraded state.