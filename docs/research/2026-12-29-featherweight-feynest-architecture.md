# Featherweight Feynest: where the weight is, and what to build

29 December 2026 · Task T-160 · Research only, no app code changed

## The answer first

**Keep Electron, make the window disposable, and stop giving every tile its own live web page.**

1. **Rewriting the shell in Swift or Rust doesn't fix the biggest weight.** Six small pages cost about 33 MB each in Electron and about 33 MB each in Apple's WKWebView. Pages are heavy, not Electron.
2. **Most of the weight is growth during use.** A fresh copy of 0.65.1 with an empty workdesk uses about 500 MB. The app in real use held about 2 GB after 49 minutes. The window grew from about 90 to 700 MB, and the main process from 80 to 350–520 MB.
3. **The immortal daemon already exists.** It is a C program using 2.9 MB, and it has already kept an agent alive through an app restart. It covers agent terminals only: chats and your own terminals still end when Feynest quits.
4. **The new idea is "Living Paper".** Every tile is a saved record and a picture. A small pool of live pages is lent to whichever tiles you or an agent are using.

Recommended order: **A (trim) → B (extend the daemon) → D (Living Paper)**. Don't build C (native shell) now.

---

## 1. What Feynest weighs today

**How to read the numbers.** *Measured* means I ran it on this Mac (M3, 16 GB) on 28–29 December. *Estimate* means I worked it out. Memory is macOS "footprint", the figure Activity Monitor shows. Other agents were building at the same time, so treat times as rough. Agent CLIs (Claude, Codex, Antigravity) are counted separately from Feynest.

### 1.1 Memory

| Process | Fresh app, empty workdesk | + 3 chats, 150 tool calls each | + 10 small local pages | Your app in real use |
|---|---|---|---|---|
| Main process | 80 | 92 | 93 | 348–517 |
| Window | 88 | 140 | 101 | 666–747 |
| GPU process | 302 | 215 | 343 | 329–427 |
| Web pages and small renderers | 21 | 21 | 243 | about 700–800 |
| Other | 12 | 12 | 14 | 45, plus a 136 MB helper at times |
| **Total, MB** | **503** | **480** | **799** | **about 2,000** |

The first three columns are the packaged 0.65.1 in a separate, empty profile. The last is the installed app, sampled several times. The brief's 1.48 GB is within how far that total swings.

- **One web page used 417–527 MB alone.** The other pages used 42–91 MB.
- **345 MB of the main process's 517 MB was JavaScript objects.** I didn't take a heap snapshot of your real session, so I can't yet say which objects.
- **Agent CLIs add 64–237 MB each.** Feynest can only put these to sleep, which it already does after 20 minutes.

### 1.2 What one tile costs

Measured in a bare Electron 41.2.1 window and a bare Swift window, with the same kind of small page:

| How the page is hosted | 6 tiles | 10 tiles | Extra per tile |
|---|---|---|---|
| Electron `<webview>` (what Feynest uses) | 273 MB | 396 MB | 32–33 MB |
| Iframes, a different host for each | 275 MB | – | 34 MB |
| Iframes, one shared host | 181 MB | 219 MB | 15–18 MB |
| Pictures of the pages | 113 MB | – | **7 MB** |
| Apple WKWebView | 210 MB | – | 33 MB |
| *Empty Electron / empty Swift window* | *73 MB* | | *13 MB* |

Real pages cost more, so replacing them with pictures saves more.

**The current limits never act on the scenario in the brief.** Browsers have a limit of 6 live pages (`src/stores/browserDiscardStore.ts`). Artifacts have a separate limit of 6 (`src/artifacts/livePages.ts`). Four browsers and six artifacts stay under both, so all ten stay live. Tiles in view are never paused.

Each artifact is a `<webview>` with its own host name (`src/artifacts/ArtifactFrame.tsx`), which forces a process for each.

### 1.3 Startup

| Packaged 0.65.1, empty profile, signed out | First pixels | Window usable |
|---|---|---|
| First start of a new copy | 6.2 s | 6.4 s |
| Second start | 0.79 s | 1.03 s |
| Third start | 1.28 s | 1.62 s |

- About 0.6–1.0 s passes before the window begins to load its page. `createWindow()` comes some 460 lines into startup (`electron/main.ts:9906`).
- **With a saved sign-in, startup waits for the network.** `await initAuth()` (`main.ts:9900`) runs before the window opens and makes a request every time. My runs were signed out, so they don't include this delay.
- The slow first start is probably macOS checking a new copy. I didn't confirm that.

### 1.4 Code loaded at startup

| Bundle | Size | Finding |
|---|---|---|
| Window code | 5.2 MB, of which **3.92 MB is one file loaded at start** | Only 4 parts load on demand. Board, Tasks, Memory, Settings and the pet all load at start |
| Both languages | 458 KB | English and Chinese always load together |
| Main process code | **5.92 MB, not minified** | About 3.3 MB if minified |
| CSS | 468 KB | 214 shadows, 25 endless animations, about 8 real background blurs |

`electron/main.ts` has 10,500 lines. The `electron/` folder has 1,289 matches for blocking `…Sync(` calls, 32 of which start another program.

### 1.5 GPU and WindowServer

- Your app in use: WindowServer 13–41% CPU, GPU process 4–14%, window 2–19%.
- Earlier tests (`eval/perf/RESULTS.md`): four animated tiles raise WindowServer from 10% to 44%. Removing blur alone only brings that to 38%. **Movement is the cost, not glass.**
- Pages off screen use 0% CPU but keep their memory.

### 1.6 App size and disk

| `.app`: 351 MB | | Disk: about 3.9 GB | |
|---|---|---|---|
| Electron framework | 260 MB (47 MB is language files) | Saved transcripts | 2.8 GB |
| Memory search engine | 55 MB | Browser profiles | 714 MB |
| Feynest code | 30 MB | Update downloads | 137 MB |
| Other | 6 MB | Cache, observations, search index | about 123 MB |

- **One transcript is 31% of the Claude transcripts.** It is 792 MB.
- **70–78% of the largest transcripts is images saved as text**, and about half of the image copies in my samples were repeats.
- zstd compression shrank samples 3.2× (largest files) to 6.2× (mid-size). That would take 2.8 GB to roughly 0.6–0.9 GB (estimate).
- Only 9 MB of it is older than 30 days, so deleting by age alone frees almost nothing today.

### 1.7 What survives a quit

| Runs in the daemon and survives | Ends with the app |
|---|---|
| Terminals opened by an agent, for known agent CLIs (`main.ts:4443`) | Terminals you open |
| | Every manager chat (`electron/manager-chat/drivers.ts`, `acp-driver.ts`) |
| | The phone connection (`electron/mobile-bridge/`) |

The daemon was up 2 days 14 hours and held an agent through the last app restart. It handles terminal sessions only. Chats talk over plain pipes, which it doesn't support yet.

---

## 2. Four ways to build it

**Heavy load** is 3 agents, 4 browsers and 6 artifacts with light pages, not counting the agents' own CLIs. Real pages add more. Today's heavy figure uses 10 small local pages in place of the 4 browsers and 6 artifacts. Except for "Today", every figure is an estimate to be tested.

| | Today | A. Trimmed Electron | B. Daemon + disposable window | C. Native Mac shell | D. Living Paper |
|---|---|---|---|---|---|
| Idle, window open | 503 MB | 300–380 MB | 300–380 MB | 100–200 MB | 280–350 MB |
| Idle, window closed | about 300 MB or more | same as today | **10–40 MB** | 30–60 MB | **10–40 MB** |
| Heavy load | 799 MB | 600–700 MB | 600–700 MB | 400–550 MB, plus Chrome when agents browse | **450–550 MB** |
| Real use after 1 hour | about 2,000 MB | 1,000–1,300 MB | 900–1,200 MB | unknown | **600–900 MB** |
| Start, to first pixels | 790–1,280 ms | 500–700 ms | 400–600 ms | 200–400 ms | 400–600 ms |
| WindowServer, tiles moving | up to 44% | 20–30% | 20–30% | 15–30% | **under 15%** |
| `.app` size | 351 MB | 250–305 MB | 250–305 MB | 60–100 MB | 250–305 MB |
| Transcripts on disk | 2.8 GB | 0.6–0.9 GB | 0.6–0.9 GB | 0.6–0.9 GB | 0.6–0.9 GB |
| Agents in browsers (CDP) | works | works | works | **breaks; needs separate Chrome** | works; page must be woken first |
| Risk | – | Low | Medium | Very high | Medium |
| Timeline | – | 2–3 releases | 2–3 releases after A | A new product; many releases with no user gain | 2–3 releases, alongside B |

The timeline is in releases because I have no measured basis for calendar dates. "Idle, window closed" today is an estimate: main plus GPU, with no window.

### A. Trimmed Electron

Fix what is wasteful and keep the design.

- Load Board, Tasks, Memory, Settings, the pet and the second language only when used.
- Open the window before sign-in and other setup.
- Find and limit what grows in the window and main process.
- Use one shared page limit for browsers and artifacts together.
- Minify the main bundle, remove unused language files, and compress transcripts.

**For:** every step ships alone and is easy to undo. **Against:** Chromium's base cost stays, and quitting still ends chats.

### B. Immortal daemon, disposable window

Everything that must not die moves out of the app. The window becomes a viewer that can close, crash or reload.

- **First:** add pipe sessions to the C daemon, so chats survive like agent terminals do.
- **Next:** move your own terminals there.
- **Later, only if measured or wanted:** the phone connection and transcript search. These need encryption and a database, which is where Rust starts to make sense. A second small program is safer than growing the C one.

**For:** it delivers your 17 December decision that agents survive crashes. **Against:** it doesn't make the open window lighter. Approvals also need care: when an agent asks permission and no window is open, the question must wait and never be approved by default.

### C. Native Mac shell

Swift or GPUI for the canvas, WKWebView for pages, and Chrome started when an agent needs it.

**For:** the smallest app and fastest start. **Against:**
- Web pages cost the same 33 MB each.
- Chat, editor, terminal, board and canvas would all be rewritten.
- Apple's public option is [inspection through Safari](https://webkit.org/blog/13936). I found no supported way to use Chrome's CDP on a WKWebView, so agent browsing would move to a separate Chrome that isn't on your canvas.
- It goes against the rule of no speculative rewrites in `docs/architecture/platform-boundary.md`. These measurements don't justify changing it.

### D. Living Paper (the wildcard)

**A canvas has many tiles but one person looking at it.** Today a tile *is* a running page. In Living Paper, a tile is a saved record with a picture, and life is lent to it.

1. **Paper.** Each tile keeps its address, scroll position and a sharp picture. Cost: about 7 MB.
2. **Leases.** One broker owns all live pages. A tile gets one when you point at it, type in it, or an agent acts on it.
3. **One budget.** Browsers and artifacts share it: for example 4 live pages, fewer when the Mac is short of memory.
4. **Agents don't need pixels.** An agent's page can be live but not drawn, and its tile refreshes its picture about once a second.
5. **Stillness by default.** Only tiles with a lease may animate. This targets the largest WindowServer cost directly.
6. **The window is paper too.** With B, closing it loses nothing. Reopening shows the pictures at once, then wakes what you touch.

**What stays live regardless:** audio, video calls, downloads, unsaved forms, sign-ins in progress, and anything you pin.

**Main risks:**
- Waking a page can reload it and lose state. Freeze first and discard second; never discard a page with unsaved input.
- A picture can be out of date. The tile must say so quietly.
- Artifacts sharing one process save about 15 MB each, but are less separated from each other. Share only within one workdesk, and only after a security review. My test didn't cover sandboxed iframes.

This fits the existing decision against native overlay views on the canvas, because pictures zoom, clip and stack like any other element. The [Electron docs also advise against `<webview>`](https://www.electronjs.org/docs/latest/api/webview-tag), and a single broker gives Feynest one place to replace it later.

---

## 3. Recommendation

**Build A, then B and D side by side. Don't start C.**

- **A first**, because about 1.5 GB of the real 2 GB appears during use. Moving a leak to a new design keeps the leak.
- **B is mostly built.** Pipe sessions turn "agent terminals survive" into "all agents survive".
- **D changes the shape of the cost.** Memory would follow what you are using, not how many tiles you have.
- **Extend the C daemon now; don't rewrite it in Rust.** It uses 2.9 MB and works. This departs from the Rust wording of 17 December but keeps its purpose, so it is question 1.

**Reconsider C only if**, after A and D, the bare window and GPU process still make up more than half of Feynest's memory in real use *and* agents no longer need browsers on the canvas.

### Questions for the interview

**1. What should the background daemon be written in?**
- Extend today's C daemon; use Rust only for a new part that needs it **(Recommended)**
- Rewrite it in Rust now, then extend it
- Keep it as it is

**2. What should happen when you close the window?**
- Agents and chats keep working, with a small menu bar icon **(Recommended)**
- Keep working only if an agent is mid-task, then stop
- Ask every time
- Everything stops, as chats do today

**3. How should tiles you aren't using behave?**
- Show a picture and wake when you point at or click them **(Recommended)**
- Stay live while in view; become pictures off screen
- Stay live until memory runs low
- Always stay live

**4. An agent needs permission and the window is closed. What then?**
- It waits, and your phone and Mac notify you **(Recommended)**
- It waits silently until you reopen Feynest
- It follows that agent's existing permission level, and asks only for what that level doesn't allow

**5. May artifacts in the same workdesk share one process?**
- Yes, after a security review, and never across workdesks **(Recommended)**
- Only artifacts made by the same agent
- No, keep each one separate and rely on pictures

**6. What may we remove from the download?**
- Unused language files only, about 45 MB **(Recommended)**
- Also download the 55 MB memory engine on first use, which needs internet once
- Nothing

**7. What should happen to old transcripts?**
- Compress everything, store repeated images once, delete nothing **(Recommended)**
- Also delete unlinked ones past a size limit
- Keep them exactly as they are

---

## 4. Plan for the Antigravity swarm

### 4.1 Before anyone starts

1. **Merge or close two branches first.** `perf-main-ram-disk` changes main, api-server, chat-engine and the transcript keeper. `perf-desk-switch-selection` changes the chat view and has uncommitted work. Both overlap this plan.
2. **Get answers to questions 1–5.**
3. **Limit how many build at once.** This Mac has 16 GB of memory and about 2.4 GB of free disk. Run at most 3–4 worktrees that build or test here, and free disk space first. More tokens won't help past that point.

### 4.2 Tracks and file ownership

Each file has one owner. Exceptions are named in the owner's row. Anyone else who needs a change asks the owner.

| Track | Goal | Owns | Wave |
|---|---|---|---|
| **T0 Integrator** | Split the shared files, wire in each track, merge | `electron/main.ts`, `electron/preload.ts`, `src/types/index.ts`, `src/App.tsx`, `src/index.css`, `vite.config.ts`, `package.json` | 0–3 |
| **T1 Measurement** | One weight test and saved baselines | `eval/perf/**` | 0 |
| **T2 Daemon** | Pipe sessions; later the phone connection | `electron/worker-daemon/**`, `shared/worker-daemon.ts`, `electron/mobile-bridge/**` | 1, 3 |
| **T3 Terminals** | All terminals in the daemon; load WebGL and image add-ons on demand | `electron/pty-manager.ts`, `electron/pty-launch.ts`, `electron/pty-replay.ts`, `electron/agent-sleep.ts`, `src/terminal/**` | 2 |
| **T4 Chat hosting** | Chats run on pipe sessions and reattach | `electron/manager-chat/**` | 2 |
| **T5 Lazy window** | Load views and language on demand | `src/i18n/**`, `src/stores/localeStore.ts`, `src/board/**`, `src/tasks/**`, `src/pet/**`, `src/components/**` except `BrowserCard.tsx` | 1 |
| **T6 Living Paper** | Lease broker, pictures, one budget | `src/surfaces/**` (new), `src/artifacts/**`, `src/components/BrowserCard.tsx`, `src/stores/browserDiscardStore.ts`, `src/workdesk/browserSnapshots.ts`, `electron/artifact-sandbox.ts`, `electron/artifact-capture.ts` | 1–2 |
| **T7 Chat window memory** | Find and limit growth in chat state | `src/toolbar/**`, `src/stores/managerChatStore.ts`, `src/stores/chatDockStore.ts`, `shared/chat-event-batch.ts` | 1 |
| **T8 Still canvas** | Only leased tiles animate; fewer repaints | `src/canvas/**`, `src/workdesk/**` except `browserSnapshots.ts` | 2 |
| **T9 Disk** | Compressed transcripts, images stored once, cache limits | `electron/transcript-keeper.ts`, `electron/history-service.ts`, `electron/episode-service.ts`, `electron/run-tracker.ts`, `electron/memory-search/sessions.ts`, `shared/record-export.ts`, `electron/browser-partition-store.ts`, `electron/browser-observation-store.ts`, `electron/mac-updater.ts` | 1 |
| **T10 Packaging** | Smaller app, lower size limit | `scripts/**` | 1 |
| **T11 Main process** | Window opens before sign-in; less memory and blocking work | `electron/auth.ts`, `electron/api-server.ts`, `electron/telemetry-service.ts`, `electron/git-watcher.ts`, `electron/session-scanner.ts`, `electron/session-discovery.ts`, `electron/usage-collector.ts`, `electron/skill-manager.ts` | 1 |

**Tests:** each track adds files named `tests/featherweight-<track>-*.test.ts`. T0 adds them to the list in `package.json`. An existing test is changed only by the owner of the code it covers, and never just to make it pass.

### 4.3 Order

```
Wave 0   T1 baselines  →  T0 splits main.ts and App.tsx, no behaviour change
Wave 1   T2 pipe sessions · T5 · T6 broker · T7 · T9 · T10 · T11
Wave 2   T3 and T4 (need T2) · T6 pictures · T8 (needs T6's broker)
Wave 3   T2 phone connection in the background, only if question 2 is answered "keep working"
```

T0 publishes three small contracts at the end of Wave 0 so tracks don't wait for each other: pipe session messages (T2 → T4), the lease interface (T6 → T8), and the list of views to load on demand (T5 → T0). Any new system ability goes through the typed preload API, with one narrow, validated call for each.

### 4.4 Gates

T1 first adds `eval/perf/weight-bench.mjs`: packaged app, separate profile, three runs, median reported. A gate counts only when the Mac is steady, as `chat-stress-bench.mjs` already checks. If a baseline differs from the "Now" column, T1's figure replaces it and the target is reviewed openly.

| Gate | Now | Must reach | Owner |
|---|---|---|---|
| Empty workdesk, total memory | 503 MB | ≤ 380 MB | T5, T11 |
| 3 chats + 10 small pages | 799 MB | ≤ 700 after Wave 1, ≤ 550 after Wave 2 | T6 |
| Window growth in a 1-hour replay | about +600 MB in real use | ≤ +150 MB | T7 |
| Main process after the same replay | 348–517 MB | ≤ 180 MB | T11 |
| Second start, first pixels | 790–1,280 ms | ≤ 700 ms, **including signed in and offline** | T11, T0 |
| Window code loaded at start | 3.92 MB | ≤ 2.5 MB | T5 |
| WindowServer, 4 animated tiles | 44% | ≤ 20% | T8 |
| Return to a workdesk with 3 long chats | 280–300 ms | ≤ 150 ms | T7 |
| Picture to live page | – | ≤ 300 ms frozen, ≤ 1,000 ms reloaded | T6 |
| Quit during 3 working chats, then reopen | chats end | 3 of 3 continue, no lost or repeated messages, 20 runs | T2, T4 |
| Daemon memory, 6 sessions | 2.9 MB with 1 | ≤ 15 MB | T2 |
| `.app` size | 351 MB | ≤ 305 MB | T10 |
| Transcripts | 2.8 GB | ≤ 1.0 GB, every file restored byte for byte | T9 |

Every merge also runs the type check, the full `pnpm test`, and `packaged-smoke.mjs`. **No gate may be met by removing a feature.**

### 4.5 Shipping and undoing

- **One change per release, each behind its own switch:** pipe chats, user terminals in the daemon, Living Paper, compressed transcripts. Turning a switch off returns to today's behaviour.
- **Daemon updates:** a new version must work with sessions started by the old one, or let the old daemon finish its sessions first. Never kill a running agent to update.
- **Transcripts:** write the compressed copy, check it byte for byte, and only then remove the original. Ask before the first run on real data. All readers must open both formats one release before anything is converted.
- **Stop rule:** if a track misses its gate twice, revert it and report why. Don't lower the gate.
- **Publishing** always waits for your approval.

---

## 5. What I didn't establish

- **What is growing in the window and main process.** That is the first job for T7 and T11, using heap snapshots of a long session.
- **Startup when signed in.** The network wait is confirmed in the code but not timed.
- **Heavy load with real sites.** My test used small local pages.
- **Living Paper itself.** The 7 MB per picture is measured; waking, freezing and picture quality are not.
- **Precise times.** Other work was running on the Mac, and I made only three starts.

**A side finding:** on this Mac, `feynest://` links currently open the development Electron, not the installed Feynest. Development starts register themselves for those links (`electron/main.ts:9434`). My test copy also registered itself, and I removed that entry. I don't know which app held the links before my test, and I haven't changed it further.

**How this was measured:** the 0.65.1 app was copied and run with a separate home folder, profile and mock keychain, then deleted. The installed app was only observed.
