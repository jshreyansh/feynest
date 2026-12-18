# Independent optimization architecture review

Date: 18 December 2026. Baseline inspected: `196d48efbfe9ee4d17f3b95a4b633837c2f32bfa`, package version `0.54.0`.

## Verdict

**Request changes to the RFC.** Ship a measured Electron optimization program; do not approve the daemon and custom terminal renderer as an inevitable second phase. The document identifies real expensive paths, but presents estimates as measurements, includes a root cause already fixed by T-116, and conflates dependency installation size, packaged bytes, V8 heap, process RSS, and total application memory. Its projected savings are not a defensible budget.

The highest-value architectural change is separating durable runtime identity from active scene presentation, with explicit resource budgets and incremental persistence. Rust can implement a later boundary; Rust does not establish that boundary for you.

This review read the supplied draft, source, build scripts, installed builder implementation and local build outputs. No other review files were opened. No application files, dependency declarations or configuration were changed. No release build, benchmark workload, user-data scan or destructive experiment was run. Therefore references below prove implementation behavior, not measured production impact. Confidence is high for directly observed code paths; medium for their relative performance ranking. Runtime numeric claims remain unverified unless explicitly described as local filesystem observations.

## 1. Claim-by-claim baseline audit

### Packaging and measurements

`electron-builder.yml:14-16` selects `dist` and `dist-electron`. This does **not** mean those are the only app contents: production dependencies are collected separately. The installed builder 26.8.1 implementation, `node_modules/.pnpm/app-builder-lib@26.8.1_dmg-builder@26.8.1_electron-builder-squirrel-windows@26.8.1/node_modules/app-builder-lib/out/util/appFileCopier.js:147-175`, walks the collected dependency graph. Its `fileMatcher.js:119-166` and `util/NodeModuleCopyHelper.js:49-106` apply exclusions. Consequently the RFC's basic duplicate-dependency diagnosis is credible, but its installed directory totals are **not an app.asar inventory**. The builder excludes source/declaration/artifact categories; the production graph differs from the developer install.

The packaging layout matters:

- `dist` contains renderer bundles, lazy chunks, worker assets and CSS; `dist-electron` contains bundled main/preload/utility-process code. These go inside app.asar by default.
- Production dependency files are additional app contents, subject to filtering; native auto-unpacking may move native payloads out of the archive.
- `electron-builder.yml:45-46` explicitly unpacks **all selected node-pty files**. These occupy `app.asar.unpacked`, not ordinary stored archive payload. Removing node-pty is not literally a 62.7 MB reduction in app.asar.
- `electron-builder.yml:18-44,53-63` puts models, architecture-specific ONNX runtime, CLI bundles, skills, bridge and extension under Resources, outside app.asar. CLI duplication and these resources belong in the budget too.
- Electron Frameworks are separate from these application resources. Compression changes download size, not installed bytes or runtime heap.

Local observations (not a reconstructed signed release): `du -sk` reports `dist` 17,448 KiB and `dist-electron` 3,760 KiB, broadly consistent with the draft. Model directory is 23,136 KiB; Darwin runtime directories are 33,668 and 37,492 KiB, respectively. The model/runtime totals are approximately 55.5 MiB arm64 and 59.2 MiB x64, rather than a universal 56 MB. There is no `out/` artifact in this checkout; neither the claimed 282.5 MB Electron.app nor exact shipped dependency totals can be verified here. Existing outputs are not proven reproducible products of HEAD.

Resolved package-file logical sizes, summing file lengths (MiB, not allocated disk blocks): Monaco 94.25; lucide-react 28.55; node-pty 61.96; geist 7.62; xyflow/react 1.14; playwright 3.17; AWS S3 client 3.11; Anthropic SDK 3.02. These differ from the draft's 97.7/38.3/62.7/7.9/3.9/14.4/10.5/8.4 MB. Some differences may be allocated blocks, transitive dependencies or units, but no methodology is supplied. Do not add overlapping transitive dependency totals. The xterm 10.2 MB aggregate and exact worker 11.5 MB breakdown likewise need a manifest, not acceptance as measurements.

A source-line census excluding node_modules/dist, counting TS/TSX/C/MJS, gives src 137,552; electron 78,573; shared 22,174; axiom 14,055; headless-runtime 4,120; bridge 2,578; browse 1,637; cli 1,351. The ~267K headline is reasonable order of magnitude, not an independently reproduced precise count; file inclusion methodology explains differences. LOC says little about CPU cost.

Dependency cleanup is promising, with important qualifications:

- UI dependencies bundled by Vite generally need not ship again as production Node packages. Audit asset lookups, WASM and runtime external imports before moving them. `vite.config.ts:325-330` explicitly warns that wterm WASM uses relative URLs.
- No executable S3 client import was found in the inspected source paths. Removing it is credible after checking build and CLI outputs.
- Anthropic SDK usage was found in `agent/src/provider/anthropic.ts:8-16`, with its own package/build declarations. Root Vite nevertheless lists it as external (`vite.config.ts:312`); remove stale declarations only after confirming the emitted entrypoints' requirements.
- Playwright is **not simply an unused desktop dependency**: the shipped browse CLI externalizes it (`vite.config.ts`, `buildBrowse`, lines 166-178), and `browse/src/server.ts:85` dynamically loads it. Moving it without a supported packaged resolution strategy can break browse. `scripts/postinstall.mjs:30` installs Chromium as well: developer browser-cache disk is another category, not necessarily packaged app disk.

### Switching, save and memory assertions

| Draft assertion | Independent finding |
| --- | --- |
| Switch destroys every PTY | **False at HEAD.** `canvasSceneIO.ts:166-170` destroys only when explicitly requested; default detaches. `terminalRuntimeStore.ts:3012-3055` tears down renderer subscriptions/resources while guarding PTY destruction. The introductory update contradicts the body. |
| Switch synchronously serializes all xterms | **Confirmed.** `canvasSceneIO.ts:131-134`; `terminalRuntimeStore.ts:2985-3000`; `terminalRegistry.ts:53-56`. 50,000 is capacity (`terminalRuntimeStore.ts:1498`), not proof every buffer contains 50,000 lines. |
| Up to 200 KB persisted per terminal | **Not established; misleading cap.** Preview strings clamp at 200,000 JS characters (`terminalRuntimePolicy.ts:6,21-28`), while `serializeTerminal` returns the full serializer result. Capture passes those strings through `scenePersistence.ts:15-24`. Full live serialization bypasses that preview cap. Characters also are not bytes. |
| Eight store swaps cause eight React commits | Multiple store mutations confirmed (`canvasSceneIO.ts:171-203`); **commit count unproven**. React 19 batching and external subscriptions matter. Synchronous subscribers and derived computations can still run repeatedly. Measure commits separately from listener invocations. |
| All incoming browser cards mount, even hidden Grid cards | Confirmed mapping without viewport filtering (`CanvasCardLayer.tsx:79-104`). BrowserCard can represent an external Chrome binding, so not every card implies an embedded guest. N cards also does not prove N OS renderer processes. |
| Hidden/inactive workdesk webviews never discarded | Hidden active-scene cards stay mounted; outgoing scene cards are removed by scene replacement. Claim that *all inactive workdesks* retain live guests contradicts the teardown narrative. Distinguish hidden Grid from inactive workdesk. |
| No terminal virtualization | Policy always returns live (`terminalRuntimePolicy.ts:10-18`), confirmed for terminals remaining in active scene. Not proof every workdesk has a live renderer. |
| Save every five seconds | **False as phrased.** `autoSaveScheduler.ts:51-52,76-103` implements dirty debounce of 5s plus a conditional 60s backstop. `App.tsx:314-319` uses it. |
| Save pretty-prints, IPC-copies, reparses and sync-writes | Confirmed `snapshotState.ts:110-117`, `App.tsx:293`, `state-persistence.ts:57-70`. Parse at line 62 is short-circuited when there were no folders, not unconditional. |
| Duplicate scene / 20 full history copies | Confirmed `snapshotState.ts:90-103`, `snapshotBridge.ts:87-95`; history max 20 (`snapshot-history.ts:23,119-133`). History writes compact JSON, not pretty JSON. Active scene is duplicated, not every workdesk twice. |
| Browser screenshot polling | Confirmed capture/toDataURL plus concurrent all-card interval (`browserSnapshots.ts:9-46`); Grid overview caller requests 3s (`WorkdeskView.tsx:377`). Not shown here as a generic timer on every page of the app. |
| Main sync git and 180+ sync fs calls | Git resolution confirmed (`git-watcher.ts:208`). Static occurrence counts are not latency measurements: one hot synchronous read can outweigh dozens of cold initialization calls. Per-module counts require a defined counting method and are not verified benchmarks. |
| Transcript copies unbounded | No age/byte quota in `transcript-keeper.ts:33-131`; but one copy per session, policy checks and streaming backpressure already exist. Not per-run duplication, nor a single synchronous read of all Claude/Codex transcripts. |
| CPU-only ONNX | Confirmed `memory-search/load.ts:61-62`, default two intra-op threads and one inter-op thread. Already runs in utility process (`memory-search/service.ts:1-2`), not a reason by itself to extract Electron main. |

RAM numbers of 30–60 MB per xterm, 50–250 MB per browser, 100–250 MB Monaco, 250–450 MB baseline and “60%+ reduction” are **unverified workload-dependent estimates**. Buffer capacity does not allocate all populated text immediately; width, Unicode, images and graphics resources matter. Monaco is already lazy (`files/monacoLazy.tsx:8-15`), so its package bytes do not imply cold-start heap. Wterm's 50,000-line configuration is real, but it is an alternative engine (`TerminalTile.tsx:1160-1174`), not proof of a second active WASM terminal for every ordinary xterm tile. Never sum overlapping heap/RSS ranges as if they were disjoint process costs.

The estimates for 300 KB CM6, <10 MB editor RAM, -250 to -300 MB disk, <0.5ms async writes, 2–3 MB native terminals and ~10 MB unified daemon are targets or guesses, not established measurements. None should be a phase acceptance promise.

## 2. Important bottlenecks and blind spots

### High confidence: serialization can happen twice on one switch

Capture serializes live xterm buffers; detach then calls `captureRuntimePreview` again (`terminalRuntimeStore.ts:449-455,1238-1259`). That second serialization occurs before disposing the renderer. Changing only `captureLiveCanvasScene` leaves a synchronous serializer in the teardown path. Conversely, deleting capture without replacing recovery semantics loses data. Establish one revisioned checkpoint and reuse it across persistence, detach and history. Limit serializer work *before* constructing a giant string, not by truncating afterwards.

Keeping all old xterms “parked” also trades latency for retained RAM. Specify a bounded warm cache, per-terminal byte budgets, hysteresis and eventual eviction. Preserve PTY ownership independently. T-116 already achieves background execution without retaining every xterm heap.

### High confidence: autosave amplification includes rereads and history

`StatePersistence.save` invalidates folders, IDs and terminal caches (`state-persistence.ts:68-70`); `workdeskFolders`, `workdeskIds` and `knownTerminalIds` repopulate via full `load()` (`:73-91`). The next access can synchronously read and parse the entire state file again. This is avoidable by deriving indexes from the accepted state once, independent of a database migration.

Autosave additionally invokes history capture (`App.tsx:298-303`). History listing parses full snapshot files just to return small metadata (`snapshot-history.ts:37-60,83-88`). Put metadata in an index. Avoid rebuilding snapshots independently for each consumer; use immutable revision IDs. Preserve final-flush ordering and the refusal to overwrite an unopened recovery file (`App.tsx:325-343`; `state-persistence.ts:27-43,58`). Those are correctness protections, not expendable overhead.

### High confidence: screenshot spikes, overlapping jobs and UI fan-out

`browserSnapshots.ts:30` starts all captures concurrently and `:42` schedules another run regardless of completion. Slow captures can overlap rounds. Old/new native images, PNG data URLs and React snapshots can coexist at the peak. An inactive cleanup flag suppresses state updates, not work already underway. First fix single-flight, visible-only selection, bounded resolution, concurrency and image ownership. WebP encoding alone can move rather than eliminate CPU cost.

`WorkdeskView.tsx:296-304` subscribes to whole projects, runtime terminals and transcripts; `:383-409` reads terminal tails and job output every 1.5s, creates fresh maps and updates time even without changed output. Use per-card output revisions and narrower selectors. No trace was collected proving a “storm”; the fan-out is directly observable and worth profiling.

### Medium confidence: React work is substantial, but already partially optimized

`XyFlowCanvas.tsx:335-369` subscribes to viewport/projects/cards. It flattens project/worktree terminal data (`:182-217`) and rebuilds a layout key (`:353`). Node projection is already memoized by layout keys (`:441-445`), so claiming full React Flow reconstruction on every telemetry update would be wrong. `CanvasCardLayer.tsx:14-19,79-104` still maps all cards on viewport changes. Profile React self time, layout, paint and terminal writes independently. Narrow subscriptions and isolate transforms before replacing the spatial engine or enabling mount culling that destroys stateful terminals.

### High confidence: output batching exists; backpressure remains a separate question

`pty-manager.ts:693-720` already batches output on an 8ms timer. `main.ts:3382-3386` captures output and telemetry before enqueueing it; `main.ts:549-551` forwards batches to the window. This isn't one IPC per PTY byte. However the batch queue has no byte budget or renderer-consumption acknowledgement. Sustained output plus a stalled renderer can accumulate queued work beyond the timer's control. Each terminal's preload subscription listens to the common output channel (`preload.ts:148-157`), so examine dispatch/filter fan-out before inventing a binary protocol.

There are multiple retention layers: main output arrays capped at 1,000 split fragments (`pty-manager.ts:538-550`), replay capped around 190k characters (`pty-replay.ts:23,49-79`), renderer preview, xterm cells and persisted scrollback. The line-array cap is not a byte cap; large fragments can still be expensive. Existing replay is mode-aware but not a canonical complete terminal-state checkpoint. A bounded disk byte log by itself cannot reconstruct arbitrary cursor-addressed TUI state after truncation.

### High confidence: WebGL is already pooled

`webglContextPool.ts:16-21` caps contexts at 16; runtime detach releases them (`terminalRuntimeStore.ts:1255`). That does not cap xterm cell buffers, images or DOM surfaces. Profile atlas allocation and eviction churn above 16 visible terminals; avoid visibility policies that repeatedly acquire/release contexts during pans. A custom renderer does not eliminate GPU memory accounting.

### High confidence: polling and memory-index CPU deserve their own budgets

App worktree rescan is 5s but already coalesces per-path in-flight work (`App.tsx:192-227,230-245`). Keep a low-frequency recovery sweep; use filesystem/focus signals for ordinary freshness. Session watcher falls back to 30s polling after 60s, while SQLite providers poll every 3s (`session-watcher.ts:1243-1261`). File completion reads a bounded 128KiB tail synchronously (`:232-255`); it is not necessarily rescanning whole transcripts. Consolidate polling by database/path and activity rather than removing correctness fallbacks.

Memory search is isolated but can still consume CPU, RSS and disk bandwidth: every search syncs notes, optionally rereads recorded sessions, schedules embedding, and resolves branch using synchronous git (`memory-search/service.ts:38-60`). `sessions.ts:37-42,73-83` reads/splits files into strings; its scan limits constrain work but do not make it incremental. Cache provenance with explicit invalidation and preserve privacy withholding rules. Moving this to Rust without changing scan algorithms preserves the work.

### High confidence: Partitions are user state, not just disposable cache

There is already a partition registry with orphan reporting, pending reaps and live-session checks (`browser-partition-store.ts:269-326`). Do not propose blanket deletion as though no lifecycle management exists. Report HTTP/code cache separately from cookies, IndexedDB, local storage and service-worker data. Cache budgets should not log users out or erase offline documents. Partition removal can be recreated by a live session (`:323-326`). No user-data size inventory was performed, so Partitions cannot honestly be ranked as the largest disk consumer here.

## 3. Phase critique and engineering traps

### Phase 0: split packaging from editor replacement

Approve dependency diet after producing a release manifest, with and without the change. Do not make it depend on an editor rewrite. Move bundled UI packages to development dependencies or use a deliberately scoped packaged app dependency manifest; smoke-test every shipped CLI and native module in a clean environment without repository node_modules. Check both architectures and collect app.asar, unpacked natives, Resources, Frameworks, compressed installer and installed-size totals separately. Prune node-pty for the target architecture only after determining what builder already removes and what the launch path loads.

CM6 is a reasonable lightweight viewer/editor direction, not a drop-in Monaco replacement. Monaco currently supplies worker-backed language services (`src/monacoEnvironment.ts:24-32`), save keybindings (`FilePreview.tsx:293-295`; `FileEditorDrawer.tsx:386-393`) and a shared lazy loader. Specify what behavior is retained: language selection, reveal-line positioning, selections, undo, unsaved edits on close/switch, IME, find, read-only preview, large-file handling and theme. A “300 KB” core estimate is not the size of a configured editor plus language packages. If IntelliSense is intentionally removed, record that as a product tradeoff rather than feature parity. Preserve lazy loading and dispose editor states/models. Package diet saves disk even when nobody opens an editor; editor replacement saves active memory only in applicable workloads.

Transcript compression/retention must respect history consumers, evidence references, policy deletion and open reads. `transcript-keeper.ts:103-117` currently rewrites a masked session copy each time. Coalescing identical pending session requests and avoiding unchanged recopy may save more write bandwidth than adding compression. Incremental copying needs truncation/rotation detection and safe secret masking across boundaries. Design retention by bytes, age, pinned evidence and reference counts; do not silently delete the source of a task's evidence.

### Phase 1: keep it, but decompose it

A non-destructive switch is three operations: select a scene, attach its visible views, and asynchronously persist/checkpoint outgoing state. PTYs already outlive presentation. Removing detach entirely is not the same as keeping PTYs: it retains renderer listeners, session polling, timers and state not keyed for inactive scenes. `terminalRuntimeStore.ts:3012-3040` shows how much cleanup currently belongs to detach. Introduce explicit ownership, terminal/workdesk identity, background event routing and generation checks before retaining runtimes. Test rapid A→B→A, output/exit during switch, deleting an inactive workdesk, shell size changes and crash/reload. Warm eviction must not trigger process destruction.

Lower scrollback experimentally, with a configurable budget and deep-history UX. 5,000 lines is still not a byte budget. A raw log must distinguish stream history from canonical VT state; replay needs a checkpoint, sequence number and resize/mode semantics. Do not remove synchronous serialization until an authoritative recovery replacement exists.

Browser governor: approve admission control before changing embedding technology. “Max 4–6” is a starting experiment, not an invariant when more than six tiles are visible. Use visible/interactive/tool lease priority and a soft byte/process budget. Pin downloads, audio, recording, forms with unsaved edits and active automation appropriately; distinguish freezing from destroying a guest. A discarded card has zero **live guest** cost, not zero memory: metadata, thumbnail, browser session and caches remain. Cookies survive persistent partitions; arbitrary JS heap and forms do not.

`BrowserService` identifies mounted pages by webContents ID (`browser-service.ts:557-577,1069-1077`) and serializes operations by card (`:852`). A governor must integrate with that queue: acquire a lease, lazily create, wait for readiness, re-resolve page generation, run the action, then release. Never evict mid-tool or silently apply an old screenshot's coordinates to a new page. Make discarded/unavailable state explicit in the shared browser contract. External Chrome-backed cards have different ownership and cannot be discarded like embedded guests.

`WebContentsView` is a main-owned native view, not a DOM replacement that inherits CSS clipping, transforms, stacking, rounded corners or canvas zoom. Current code already keeps the webview on canvas and projects it into Grid panels (`CanvasCardLayer.tsx:21-57`); zero reload across Canvas↔Grid is not a wholly missing feature. Prototype difficult overlap cases: menus, modal dialogs, drag/resize, zoom, fullscreen, screenshots and accessibility. Main must own geometry and lifecycle through a narrow preload API. Keep a browser-only spike out of the critical switch-fix path. [Electron API](https://www.electronjs.org/docs/latest/api/web-contents-view) confirms the main-process view ownership and single-view presentation model.

SQLite WAL is sensible for incremental durable entities, but does not make a synchronous API asynchronous or make full-scene JSON writes incremental. The repo already uses `DatabaseSync` in `session-watcher.ts:36-55`. Choose a dedicated persistence worker/utility process; verify the **Electron-embedded** Node version and API, not the shell's Node. Current [Node documentation](https://nodejs.org/api/sqlite.html) evolves beyond the pinned Electron runtime and cannot certify its API availability. Define transactions, monotonic revision acknowledgement, one writer, queue coalescing, busy handling and checkpoint policy. WAL can grow behind long readers; backups must be transactionally consistent. Durability/fsync policy is a product choice; <0.5ms commits cannot be promised across disks.

Migrate with an immutable source backup, validated import, schema version, crash-safe cutover and export/rollback story. Preserve `StatePersistence.held` behavior. Do not have both Electron and Rust independently “own” the database during migration. First move async atomic JSON writes and eliminate full-state rereads; adopt SQLite if entity-level updates justify the migration cost.

### Phase 2: the clean boundary is good; the bundled commitment is excessive

Separate these three projects:

1. **Process supervisor:** owns PTYs, launch policy, sizes, exit status and bounded replay. Can initially be Node in a utility process or standalone service, preserving xterm stream protocol.
2. **Authoritative VT engine:** consumes bytes and provides snapshots/history. Requires terminal conformance, resize and mode fidelity.
3. **Terminal frontend:** draws cells and implements input, IME, selection, search, clipboard, links, accessibility and graphics.

Only the first is necessary for UI-process failure isolation. Existing main-owned PTYs already survive renderer replacement; a daemon adds survival of Electron-main death, which is valuable but a different requirement. Replacing node-pty also only saves the **pruned shipped payload**, not its entire developer installation.

`libghostty-vt` is a credible VT engine, not the whole Ghostty app or a ready-made browser renderer. Its [terminal API](https://lib.ghostty.org/vt/group__terminal.html) explicitly separates state processing from drawing and PTY ownership; its [installation guide](https://lib.ghostty.org/vt/installing.html) also introduces a Zig toolchain dependency when built from source. Rust bindings and ABI/version pinning still need ownership. Evaluate alacritty_terminal for semantics/API fit, not language alignment alone. Feynest already has a wterm/Ghostty WASM path; benchmark that before introducing another terminal implementation.

A binary dirty-cell protocol is not a small Canvas2D component. Budget for Unicode widths, grapheme clusters, combining characters, font fallback, ligatures, DPI, alternate screen, scroll regions, cursor/selection layering, hyperlinks, images, keyboard modes, mouse reporting, paste security and accessible text. Dirty tracking must support scroll operations, full resync, ordered resize and missed-frame recovery. Canvas2D and WebGPU have different performance/fallback costs. A parser benchmark is not an end-to-end terminal benchmark. Mmap history can still incur page faults and resident pages; it is not free RAM. The 2–3 MB/terminal promise needs defined history, dimensions and inclusion/exclusion of shell and GPU costs.

UDS transport does not grant Chromium direct safe access to local sockets. Keep `window.feynest` (actual source spelling; supplied AGENTS uses the earlier `window.tacit`) as the typed product boundary. Electron main remains a thin authenticated broker. Define a versioned, length-delimited protocol with request IDs, terminal IDs, stream sequence numbers, bounded frames, credits/backpressure, cancellation and explicit resync. Protect the socket with private directory permissions and instance-scoped authentication; no arbitrary command/filesystem RPC. Dev and production instances must not collide. Reconnecting must not repeat non-idempotent tool actions. Start with one binary stream transport; shared memory is a later measured optimization with considerably harder cleanup and synchronization.

For macOS, build Rust targets for arm64 and x86_64, with pinned deployment target and native dependencies; ship target-specific executables outside ASAR or deliberately produce/verify a universal binary. Sign nested Mach-O executables/dylibs before the enclosing app using the existing Developer ID/hardened-runtime release process (`electron-builder.yml:64-90`; `scripts/release-mac.mjs:160-175`). Verify helper launch, signatures, architecture and Gatekeeper acceptance from the extracted notarized artifacts on both architectures. Do not edit binaries after signing. The existing C bridge already builds both architectures (`feynest-bridge/native/build.mjs:17-23`); extend release inventory checks rather than assuming a new binary is automatically covered. Handle helper upgrades while old PTYs remain alive: protocol compatibility, executable version paths, single-instance locking, stale sockets, shutdown and rollback. Do not install a persistent launch agent by default merely to implement a local supervisor.

Slice 2B can use bounded asynchronous git/ripgrep subprocesses today. `gix` parity is not automatic for worktrees, ignored files, submodules, unusual repository configuration or git extensions. FSEvents does not eliminate missed events, overflow or recovery scans. Slice 2C also understates headless scope: `headless-runtime/index.ts:4-15,65-68,83-98` includes telemetry, persistence, API server, event bus and webhooks. Porting these is a behavior migration, not merely deleting a C bridge. Preserve the bridge as a stable adapter until the new service demonstrates parity.

### Phase 3: avoid turning an optimization backlog into a rewrite funnel

React Flow replacement is correctly gated on measurements. Apply the same discipline to Phase 2. CoreML/Metal does not inherently shrink weights or improve tiny interactive searches after conversion/load overhead. First measure query latency, index scans, embed batches and utility idle RSS; then consider native acceleration with quality parity, Intel support and deletion/privacy semantics. A future-native roadmap is not evidence that today's CPU backend is the bottleneck.

## 4. Ranked Top 10 by expected ROI

Ranking is an engineering judgment from observed paths, not measured savings. Instrumentation precedes the ranking as a prerequisite.

| Rank | Optimization | Why / acceptance evidence |
| --- | --- | --- |
| 1 | Remove repeated full terminal serialization from switch; reuse bounded revisioned checkpoints | Direct synchronous UI work. Compare switch long tasks and recovery fidelity under sustained output. |
| 2 | Prune packaged production graph and non-target native payloads | Low architectural risk, immediate disk benefit. Compare both-arch release manifests; clean packaged CLI/native smoke tests. |
| 3 | Single-flight, bounded visible browser thumbnails | Stops observed all-card capture bursts and overlap. Measure peak RSS, capture concurrency, CPU and overview responsiveness. |
| 4 | Add browser admission/eviction policy integrated with tool leases | Likely largest browser-heavy memory opportunity. Verify forms/audio/downloads/automation correctness and reload rate. |
| 5 | Move persistence off main, reuse state indexes and eliminate duplicate snapshot construction | Removes sync write/read/parse amplification without prerequisite Rust. Verify quit durability, crash recovery and event-loop delay. |
| 6 | Bound active terminal heap and warm renderer cache; viewport hysteresis | Scrollback, graphics and retain-all parking need independent budgets. Measure terminal input latency, GPU/RSS and pan churn. |
| 7 | Consolidate activity-aware watcher/poll schedules and incremental transcript/index work | Reduces idle wakes and repeated I/O. Measure idle CPU, wakeups and background completion freshness. |
| 8 | Narrow React subscriptions and update Grid cards by output revision | Targets broad maps/tail refreshes while retaining existing layout memoization. React profiler plus pan/frame-time traces. |
| 9 | CM6 migration with explicit editor behavior contract | Good disk/editor-open opportunity; already-lazy Monaco reduces cold-start urgency. Compare configured bytes, open time and editing correctness. |
| 10 | Add output byte budgets, centralized dispatch and consumption backpressure | Existing batching helps; flood handling still deserves a bound. Measure queue bytes and input latency while renderer is deliberately delayed. |

Disk retention/partition accounting accompanies ranks 2/5/7: byte and age budgets, evidence pins, explicit user-state protection. Incremental SQLite can follow rank 5 once entity boundaries are stable. A native daemon is **not** in the Top 10 without evidence that the remaining supervisor/VT cost dominates.

## 5. Recommended target architecture and execution sequence

Target: React owns presentation and local interaction; resource identities and operation state outlive views. Existing typed preload remains the platform boundary. Electron main owns BrowserService, sessions, guest lifecycle and capability enforcement, but does not synchronously perform large persistence/indexing work. A persistence worker owns durable writes; memory search keeps its current utility isolation. A bounded terminal runtime service owns PTYs and sequence-numbered output. It can start with existing Node code and later change implementation without changing product APIs. Browser guests remain Chromium-owned even if other services move to Rust.

Execution gates:

1. Record baseline workload fixtures and packaged manifests. Separate idle, active output, heavy Grid and switching. Capture p50/p95/p99 switch-to-input-ready, longest UI task, main loop delay, memory by process class, GPU memory where available, disk bytes by category and idle wakeups. Use 0/10/50 terminals, short/full buffers, 0/6/20 browsers, two heavy workdesks and >100 lightweight nodes; disclose machine, architecture and page mix. Distinguish first mount, return switch and warm switch.
2. Ship packaging and screenshot fixes independently. Preserve clean reproducible artifact evidence and regression tests for touched behavior.
3. Fix checkpoint ownership, duplicate serialization and bounded runtime presentation. Prove background worker continuity and reconnect correctness.
4. Move persistence work, narrow subscriptions and consolidate polls. Introduce entity-level SQLite only when incremental writes materially improve the measured path.
5. Rebenchmark. If main-process isolation remains a product need, extract the supervisor first behind the same contract. Preserve xterm; compare a Node worker/service against a Rust prototype under the same byte stream.
6. Pursue native VT/custom drawing only after terminal parsing or xterm memory remains a dominant measured cost and the team accepts terminal-conformance ownership. Independently spike WebContentsView if embedding lifecycle remains a proven bottleneck.

Set numeric acceptance thresholds after the baseline. Require no growth trend over repeated A↔B switches, bounded queues/history/cache, no output loss or duplicate actions, no process kills on switch, and no performance win obtained by weakening persistence or agent/browser correctness. Include Intel release testing, not just an arm64 development session.

The RFC is right about avoidable bundled dependencies, synchronous serialization, mounted hidden browsers and expensive whole-state persistence. It is wrong about normal switch PTY destruction and unconditional 5s autosave, overconfident about all savings figures, and under-specific about lifecycle and backpressure. Its most ambitious work—the custom terminal frontend and unified daemon—is the least justified by current evidence. Optimize the work and ownership first; choose the implementation language after measuring what remains.
