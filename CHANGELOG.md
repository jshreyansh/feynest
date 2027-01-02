# Changelog

All notable changes to Feynest (called Tacit until 0.46.0) will be documented in this file.

## [Unreleased]

## [0.70.1] - 2027-01-02

### Added
- **Scoped Mobile Relay History Pagination (`history_pagination`)**: Added path-free, grant-checked relay commands (`list_past_sessions`, `open_past_session`, `continue_past_session`, and byte-budgeted `load_older_messages` with zero-based exclusive cursors) so iPhone (`1.0.0-ota16`) can browse full earlier settled threads read-only, scroll to the top to load older chat message batches, and resume any eligible past session on the Mac with one tap.
- **Redesigned Flat Phone Sidebar (`1.0.0-ota16`)**: Replaced broken mobile folder accordions with a unified flat thread list using compact 2-line thread cards (CLI icon, title, age, status, and folder context or live preview), standardized `"Settled"` / `"Settle thread"` / `"Restore"` copy across mobile, and deduplicated workdesk folders across bridge snapshots and pickers.

### Fixed
- **Desktop Earlier Threads Pagination & Multi-Provider History Sync**: Fixed `listSessionsForProjectsPaged` over-counting unrelated/unparseable sessions (`Show more (N earlier)` removing itself without loading items), switched `usePastSessions` to growing-prefix reloads with a single workdesk-wide **Show more** button, grouped canonical paths and removed `.worktrees/` history under parent folders, and fixed Claude path encoding, Kimi `kimi.json`/MD5 cwd mapping, and OpenCode >500-row cutoffs.
- **Live/Disk Transcript Merge & Pagination Resilience**: Added 3-tier `mergeDiskAndLiveTranscript()` reconciliation in `ChatEngine` so flushed live prompts never duplicate when provider JSONL/SQLite IDs or timestamps differ, added terminal error/retry states on refused past-session fetches, and added cursor/in-flight guards against stale out-of-order `older_messages` replies.

## [0.70.0] - 2027-01-02

### Added
- **Native macOS Workdesk Menu Bar**: Added a live **Workdesk** menu to the macOS menu bar for switching workdesks and jumping directly to Canvas, Grid, Manager, Tasks, Memory, Artifacts, or Usage, with dirty-file discard protection and rapid-switch race guards.
- **Trust, Verification & Read-Through Upgrades (Waves 1 & 2)**: Added commit-bound task proof verification, stricter worktree isolation enforcement, a one-click **Plan first** composer toggle, folder checkups, interactive folder architecture maps, change walkthroughs, repeat-prompt schedule offers with cross-workdesk draft preservation, secret-scanning shields with live tray asks, and pinned browser inspection guards.

### Changed
- **Chat Steps, Accordions & Composer Dock Tray Craft**: Redesigned expandable chat step rows and accordions, added bounded progressive pagination for large tool payloads (`ToolPayload`), and refined the floating Composer Dock tray cards (task, agent, subagent, server, and ask rows) for clear hierarchy and responsive truncation across 280–680px widths under Quiet Surface Design System v1.0.

### Fixed
- **Composer & Task Popover Positioning**: Scoped `.tc-menu-pop.tc-cbar-pop`, `.tc-menu-pop.tc-ctx-pop`, `.tc-menu-pop.tc-send-menu`, and Task `More` menu positioning so Permission mode, Model + Effort, Context & Usage, and mid-turn Send popovers always stay anchored above their triggers regardless of CSS bundle order.
- **Deep Systems, Concurrency & Memory Hardening**: Bounded concurrent task-verifier execution and clean cancellation settlement (`TaskRunner`), sped up secret scanning ~230× with linear scaling, eliminated unbounded renderer cache metadata and stale restart races (`readThroughStore`, `folderMapStore`, `repeatOfferStore`), made `RepeatOffers` async/sync persistence flushes deterministic, deduplicated native menu rebuilds, and cleared lingering `BrowserService` shutdown timers.

## [0.69.0] - 2026-12-31

### Added
- **Usage in Ink & Share Your Week Card**: Redesigned the desktop Usage dashboard under Quiet Surface Design System v1.0 with monochrome growing-dot year heatmaps, dotted remaining-quota tracks with elapsed-time markers, stacked Timeline sheets, diagonal cache texture, Dark & Light semantic tokens, and a Fluted Glass & Light **Share Your Week** card exporting crisp 2400×1350 PNGs.
- **Native Phone Sidebar, Settings & Blurred Workdesk Switcher (`1.0.0-ota15`)**: Rebuilt the iPhone companion drawer and Settings screen with native collapsible folder/thread grouping, live search, wallpaper picker, and a top-anchored workdesk switcher and thread action sheets over `expo-blur` backdrops.
- **1-Click Composer Screenshot**: Promoted the screenshot capture button out of the `+` menu directly beside `+` in the chat composer for instant visual context.
- **Opt-Out Anonymous Desktop Analytics**: Packaged builds send a minimal anonymous first-launch install ping and at most one daily active-day ping (local random UUID, version, OS, arch — never code, paths, prompts, or personal info), toggleable in **Settings → General → Privacy** or via `DO_NOT_TRACK=1` / `FEYNEST_NO_TELEMETRY=1`.

### Changed
- **Responsive Index Panel, Settle/Restore & Paginated History**: Folder tool strips now promote tools out of `More` as the panel widens, omit `Changes` and `History` completely on non-git folders, group settled threads under a folder-level **Settled** section directly below active **Chats** with hover/menu **Restore**, and load up to 250 past sessions initially with generation-fenced `Show more` pagination (`usePastSessions`).
- **Left Rail Craft & Collapsed Notes**: Moved **Memory** to the bottom rail group above Usage/Settings, updated the dock **Add task** pebble to a checklist board with a `+` badge, refined rail indicators to soft 3px inset dots (none on open top icons), started Index Panel **Notes** collapsed by default with a header `+` button, and folded blank unpinned notes into Settled.
- **Monochrome Plan & Account Artwork**: Refreshed Plan & Account hero and feature illustrations in crisp monochrome Dark & Light WebP assets (~60% lighter).

### Fixed
- **Multi-Provider Subagent Settling**: Fixed stale "still working" subagent counters across Antigravity (live + replay `transcript.jsonl` `SYSTEM_MESSAGE` reconciliation with partial-UTF-8/rotation-safe byte cursors), Claude Code (synchronous `Agent`/`Task` results), Codex (`shutdown`/`interrupted`/`aborted`/`finished` states), OpenCode, and Custom ACP / ACP Registry delegation updates.
- **History Pagination Races**: Prevented stale/double/overlapping `Show more` fetches across folder switches and history revisions.
- **Headless Runtime Shutdown Timer**: Cancelled synthetic PTY exit persistence timers after cleanup so headless shutdown exits immediately without overwriting pre-cleanup snapshots.
- **macOS Updater & Changes Panel Reliability**: Hardened updater retry/install scripts and Changes panel diff rendering.

## [0.68.0] - 2026-12-31

### Added
- **Multi-Provider Subagents Bridge & Opaque Inspector**: Claude Code, Codex, Antigravity, OpenCode, and ACP Registry / Custom ACP subagents are now tracked directly inside Chat View with inline grouped cards, custom provider icons, live summaries in the unified Manager Tray, and an opaque Subagent Inspector for prompts, tool steps, and outputs.
- **Unified Message Action Row, 6-Reaction Tray, Quoted Reply & Universal Fork**: Every finished message now offers Copy, Reply-to quote, a 6-emoji Reaction tray (`👍`, `👀`, `✅`, `❤️`, `🔥`, `🤔`), and Fork, plus a text-selection quick pill. Claude and Codex support native turn-level and cross-provider (`Claude ↔ Codex`) forks, capable ACP agents support native `session/fork` on the latest reply, and every other agent or turn falls back honestly to **Continue in new chat** carry-over branching without leaking future turns.
- **Servers, Folder Actions & Scheduled Runs in the Manager Tray**: The collapsible floating tray above the chat composer now shows running Folder Actions (Dev, Build, Test, Setup), standalone and agent-spawned local dev servers (`localhost:<port>` with 1-click Browser Preview and Stop), and active Scheduled Tasks alongside workers, subagents, shells, monitors, tasks, pending asks, and queued messages.
- **First-Principles Settings Overhaul**: Redesigned every Settings page (General, Appearance, Shortcuts, Agents, Sign-ins, Browser, Phone & Always-on Host, and Plan & Account) under Quiet Surface Design System v1.0 for clearer hierarchy, scannability, and direct visual controls.
- **Composer & Context Craft**: Unified model and effort selection with proper effort labels (`Low`, `Medium`, `High`, `Ultra`), custom ACP icons across the composer and tray, and dismiss-stack-safe context compaction popovers.
- **In-App Bug Reporter & Truth Surfaces**: File Feynest bug reports directly from the app with redacted diagnostic previews, paired with Phase 2 Truth Surfaces and Phase 3 Lenses.

### Changed
- **Active Workdesk & View Window Title**: The macOS title bar now displays `<Workdesk> · <View>[ · <Detail>] — Feynest` instead of `* Untitled`.
- **Leaving Desk Pebble Icon**: Replaced the Left Rail away button with a bespoke quiet monochrome `PebbleIcon` matching the rest of the rail in Dark and Light themes.
- **Production GitHub OAuth & Re-Auth Flow**: Wired production GitHub OAuth sign-in, smooth re-auth scrolling, and browser input deduplication.

### Fixed
- **Background Workdesk & Minimized-Window Agent Continuity**: Background workdesk managers can now spawn, list, and steer workers reliably while you are on another workdesk or in another app with Feynest minimized, backed by per-workdesk list/summary isolation and a temporary `RenderThrottlingCoordinator` wake lease for renderer-relayed MCP calls.
- **Browser Page Script Permissions**: Page scripts now ask once at the tile's permission level instead of prompting repeatedly when set to *Ask for big steps* or *Full access*.
- **Popover & Tray Row Crushing**: Added `flex-shrink: 0` layout guards across scrollable popover and tray flex columns so dense multi-item trays never crush or overlap rows in Dark or Light mode.
- **Stale Failed Worker Cards**: A newer clean finish on the same worker now supersedes and clears older pinned `Failed` cards in Needs attention.

## [0.67.0] - 2026-12-29

### Added
- **Living Paper On by Default**: Unified browser and artifact surface leasing (`3 live + 1 frozen` shared pool + `feynest-paper://` snapshots + freeze-first wake + offscreen agent browsing) is now enabled out of the box for every workdesk, cutting heavy-load memory by ~270 MB (instant rollback remains available via `FEYNEST_FW_LIVING_PAPER=0` or persisted config `livingPaper: false`).
- **Windowless Mobile Bridge & Daemon Relay Continuity**: Closing the desktop window no longer drops your iPhone to empty workdesks. The main process now serves a zero-path-leak state snapshot overlaid with live agent activity, chats, tasks, artifacts, schedules, notes, and fail-closed phone approvals even with zero desktop windows open, supports headless `start_chat` and safe `configure_chat` from iPhone, surfaces phone connection status in the disposable menu-bar tray, and flushes state cleanly before shutdown.
- **Antigravity (`agy`) Folder Trust & Workdesk Worktree Inheritance**: Extended folder trust inheritance to Antigravity (`~/.gemini/antigravity-cli/settings.json` `trustedWorkspaces`), wired Manager-spawned isolated worktrees (`spawn_terminal` with `isolate: "worktree"`) for Claude, Codex, and Antigravity (strictly inheriting trust only when the parent repo in the same workdesk is already trusted, with fail-closed symlink and `.git/worktrees` ownership verification), and added Antigravity to Onboarding's opt-in pre-trust toggle.

### Changed
- **Lighter Onboarding GPU Footprint**: Folded the Onboarding modal's top lamp glow and dot grid into a single flat background stack with canonical `--shadow-elev-2` and `backwards` entrance animation fill-modes, removing oversized Retina `IOSurface` compositing layers while keeping Quiet Surface Design System v1.0 identical visually.
- **Codex Closed-Window Sandbox Hardening**: While the desktop window is closed, Codex turns now also cap `dangerFullAccess` (or inherited unset) sandbox policy to `workspaceWrite` alongside forcing `approvalPolicy: "on-request"`.

### Fixed
- **Full Access Mode Interrupted After Update (v0.66.0 Regression)**: Fixed `isMainWindowOpen()` falsely flipping to closed after subframe/iframe/webview `did-start-loading` events (which do not fire `did-finish-load`), which caused the closed-window approval guard to downgrade Antigravity, Claude, and Codex out of Full Access and prompt on every tool call while the desktop window was open. Window open state now tracks strictly main-frame cross-document navigations, renderer crashes, and window close/dispose via `MainWindowOpenTracker`.
- **Living Paper Wake & Rollback Races**: Added per-`webContentsId` sequence guards in `SurfaceLifecycleController.setLifecycleState` so a slower CDP freeze can never overwrite a newer wake or rollback, stabilized `<webview>` JSX slot mounting across rollback, prevented hover wakes from acquiring sticky focus leases, and wired eager boot flag hydration.
- **Mobile Thread Live Activity Forwarding**: Fixed `MobileBridge.toMobileThread()` dropping `agentState` and `stateSince` computed from host activity telemetry.

## [0.66.0] - 2026-12-29

### Added
- **Per-Workdesk Artifact Sandboxes**: Every workdesk now isolates its local artifacts in its own `persist:feynest-artifacts-<workdesk>` session partition with strict `feynest-artifact://` lookup containment and cookie/navigation guards.
- **Fail-Closed Closed-Window Approvals & Durable Approval Ledger**: Pending agent approvals are now backed by an atomic, single-settlement ledger (`askId = instanceId:requestId`, SHA-256 `actionHash`) and always wait for explicit human approval when the window is closed, firing secret-masked native macOS notifications that reopen straight to the waiting agent instead of auto-approving.
- **Opt-In Featherweight Preview Flags**: Early-access flags (`FEYNEST_FW_LIVING_PAPER`, `FEYNEST_FW_PIPE_CHATS`, `FEYNEST_FW_DAEMON_USER_TERMINALS`, `FEYNEST_FW_DISPOSABLE_WINDOW`, `FEYNEST_FW_COMPRESSED_TRANSCRIPTS`) are wired behind default-off rollback switches for unified browser+artifact Living Paper snapshots (`feynest-paper://` + offscreen agent pool + freeze-first wake), daemon-hosted pipe chats, daemonized user shells, and menu-bar disposable windows.

### Changed
- **44 MB Lighter Mac App**: Trimmed 267 unused Electron language packs while keeping English, Chinese, hardened runtime fuses, native helpers, and the full offline memory engine intact (arm64 bundle down from 351 MB to 303 MB).
- **Near-Instant Offline Startup**: Auth verification now runs non-blocking after the window paints and tolerates transient offline/5xx/captive-portal responses without logging you out, cutting signed-in offline cold starts from ~23.7 s to ~0.5 s.
- **Nearly Half the Startup Window Code**: Heavy modals, overlays, non-active locales, and `@xterm/addon-image` now load lazily on demand (renderer startup entry trimmed from 3.92 MB to 2.05 MB).
- **Stillness-by-Default & Lazy Notch Window**: Idle animations, pet physics loops, and inactive wire flights now pause when the window is still, obscured, or in Grid mode; the Notch window is created lazily only when needed and reclaimed after 30 s hidden, saving ~22 MB on empty startup.
- **Bounded Memory Across Chats, Attachments, Terminals & Main**: Capped per-chat and global `ChatEngine` memory (32 MiB global ceiling, 4-chat inactive LRU), moved chat attachment previews out of RAM onto bounded disk storage, capped PTY output buffers (256 KiB) and parked Grid/terminal caches (`MAX_WEBGL_CONTEXTS = 6`, `MAX_WARM_PARKED_WORKDESKS = 1`), and bounded usage/session/telemetry caches in main.
- **Native Worker Daemon Protocol v3**: Hardened the C worker daemon with `mmap`-backed burst buffers (4.3 MB burst RSS vs 66 MB), peer-UID checks, symlink guards, and pipe-session support alongside dual-format native `zstd` transcript readers.

### Fixed
- **Window Hide/Show & Workdesk Switch Terminal Recovery**: Fixed macOS `tc:lifecycle:visible` recovery races, DOM fallback repaints for 7th+ visible terminals, chunk-split iTerm2 OSC 1337 inline images, and Grid/Panel unmount borrows re-activating outgoing workdesk terminals.
- **Main-Process Auth & Usage Memory Leaks**: Removed unused full-transcript replay paths in Notch aggregation, added bounded head-reads for session metadata, and ensured closed chats unregister telemetry and API caches.

## [0.65.1] - 2026-12-28

### Fixed
- **No More Hanging While Agents Write**: With several agents writing in long chats, Feynest could stop responding for 10 seconds or more. It now stays responsive, including with browser tiles open, the canvas moving, or while you switch workdesks.
- **Long Turns Draw at Once**: A turn with a hundred or more tool calls shows right away instead of holding the window up.
- **Closed Chats Free Their Memory**: Closing a chat while its agent is writing no longer leaves its record behind.
- **New Worktrees Don't Freeze the App**: Making or removing an agent's own worktree runs in the background.
- **Lighter Browser Tiles**: Pages that change all the time are read far less often.
- **No "write EPIPE" Error**: Feynest no longer shows this error when the terminal it was started from has closed.

## [0.65.0] - 2026-12-27

### Added
- **Messages That Are Never Lost**: What you send while an agent is working, compacting, or away is saved on your Mac before the send is confirmed, survives Stop, a crash, and a restart, and goes in order. Each waiting message shows in the chat with a note that says only what is known about it.
- **Unsent Messages on iPhone**: The phone keeps messages it couldn't send across launches, shows what is waiting, and sends each one again without it arriving twice.
- **Reactions**: React to an agent's reply with 👍, 👀, ✅, or ❤️ on Mac and iPhone, and agents can react to your messages. A reaction never approves or instructs anything.
- **Plan & Account**: **Settings -> Plan & Account** shows what is free (everything on your Mac, with no account) and what the optional Feynest Pro will add. Signing in and paying aren't open yet.

### Changed
- **Quiet Monochrome Icons**: All 41 Feynest icons are redrawn as one calm monochrome set for Dark and Light, with new Artifacts, Apps, Browser, Folder, and drawing tool icons.
- **Send Means Send**: Sending a message never stops the turn that's running. It shows at once and goes when the agent can read it; you can still send it now, reword it, or remove it while it waits.
- **Managers Text Like a Person**: Workdesk managers follow a short guide for when to reply, when a reaction is enough, and when to stay quiet.
- **Simpler Left Rail**: The Global Hub button is hidden for now. Its keyboard shortcut still opens it.

### Fixed
- **Smoother Canvas Zoom and Pan**: The canvas, wires, and tiles no longer redraw on every frame of a zoom, and artifact pages stay loaded through it instead of reloading.
- **Lower Idle CPU**: Feynest no longer rereads Antigravity's session files in a loop while its terminals sit idle.
- **Fewer Background Artifact Pages**: At most six artifact pages stay live out of view.
- **Messages Dropped Mid-Turn**: Messages sent to OpenCode, Antigravity, and custom ACP agents during a turn are no longer discarded.

## [0.64.1] - 2026-12-27

### Changed
- **Agent Updates Read as Quiet Notes**: When Feynest tells an agent that another one finished, failed, or needs you, the chat on Mac and iPhone now shows a short, plain note instead of a message that looks like you typed it. Open a note to read the agent's last words.
- **Save as Task**: **Promote to task** in the Activity tray is now **Save as task**, offered only for finished work that isn't on the board yet. Work that already has a task shows **Open task** instead.
- **Plainer Activity Tray**: Closed workers keep their name, terminal IDs and tool instructions stay out of the cards, and the reason a result is waiting is said in plain words.

### Fixed
- **Permission and Stuck Requests on iPhone**: **Go ahead** and **Skip** did nothing useful when a worker was waiting for a permission or had stopped. The phone now approves the real permission (with Face ID when it's risky), or takes you to the agent's chat or terminal, and a stuck worker can be replied to or started over. If the Mac refuses an answer, the phone says why and keeps the request.
- **Closing a Worker Is No Longer a Failure**: When an agent closes a worker on purpose, its work is marked cancelled instead of **Failed**, and the agent that closed it isn't woken about it. A worker that dies on its own still shows as failed.
- **Quiet After Looks Good**: Accepting a task with **Looks good** no longer wakes the manager for a reply nobody needed.
- **Honest Worker Cards on iPhone**: The tray no longer counts failed or stopped jobs as finished, and cards say when a worker is starting or couldn't start.

## [0.64.0] - 2026-12-27

### Added
- **Usage on iPhone, Redesigned**: The phone's **Usage** screen now leads with every connected agent account (with its logo, plan, limits, and reset times), then a 13-week activity heatmap with your current and best streaks, then the spend and token overview with a trend, models, projects, and devices.
- **Other Devices' Sign-Ins on the Mac**: **Connected sign-ins** at the top of Desktop **Usage** now includes the accounts, limits, read-only agents, and API connections of your other paired Macs and hosts, says which device each is on, and shows an account shared with this Mac once.

### Changed
- **Usage Opens in Steps**: The phone asks for accounts first, then the numbers, then the heatmap and streaks, so nothing waits on the slowest part. What each Mac last sent is kept between launches, sealed with that Mac's key, and cleared when you unpair it. Phones and Macs still on 0.63.0 keep working with this version.
- **Faster, Lighter Usage Reading**: Each agent log is read once and reused while it hasn't changed, in short turns that keep the app responsive.
- **Plainer Icons**: Replaced the remaining sparkle and starburst icons in Usage, chat handoff, Memory, and custom agent presets with functional ones.

### Fixed
- **Very Large Logs Counted as Zero**: Agent logs over 512 MB were silently left out of Usage. They are now read in full, so some past totals may go up.
- **Stale Numbers Under a New Date**: Picking another day in Desktop **Usage** no longer shows the previous day's numbers under the new date while it loads, and a device that hasn't answered yet no longer shows as $0.00.
- **Activity Heatmap Alignment**: Weekday labels line up with their rows, and the outline around today is no longer cut off.

## [0.63.0] - 2026-12-26

### Added
- **Connected Feynest Hosts & Remote Workdesks (Multi-Machine Phase 2b)**: Connect your Macs and Always-on Hosts (`feyn host`) to each other using your iPhone as a Face ID keyring (**Devices** sheet with peer introduction and instant revocation), end-to-end encrypted over the relay with per-client capability grants (`view`, `answer`, `drive`, `manage`), and steer remote hosts' workdesks, threads, asks, and agents directly from the Desktop navigator and **Settings -> Phone**.
- **Unified Multi-Device Usage Across Desktop & iPhone**: View combined token usage and spend across all paired Macs and Always-on Hosts in Desktop **Usage** and the new iPhone **Usage** screen over the existing E2EE relay (no cloud account required), with **All Devices** and per-device scope filters, per-device breakdown, and honest live / sleeping / offline `"As of ..."` states.

### Fixed
- **iOS CallKit Second-Call Audio Retention (Build 44)**: Declining a second incoming CallKit call no longer interrupts the active first call's audio or microphone.
- **Multi-Device Usage Edge Cases**: Prevented silent or sleeping Macs from showing as live zeros, prevented cross-day cost bleed, guarded against malformed remote host payloads, and cleared cached usage and active filters cleanly when a host is removed.

## [0.62.2] - 2026-12-26

### Added
- **Always-on Host Runs Coding Agents & Optional 24/7 Phone Pairing**: `feyn host` and **Settings -> Always-on Host** can now start and run Claude Code, Codex, and Antigravity sessions on a Mac mini or your own server, keep pulling finished cloud work back for review, and pair directly with your iPhone (end-to-end encrypted, off by default) so you can start and check sessions while your laptop is asleep.
- **Cloud Sessions from the Phone**: Start proven Claude Code, Codex, or Antigravity cloud sessions directly from your iPhone, see optional cloud execution details in the thread list and chat, view a concise away summary while your Mac is offline, open vendor links in the system browser, and pull finished cloud work automatically into an isolated worktree on wake.

### Fixed
- **Single Failure & Usage-Limit Card in Chat**: Fixed stacked red and yellow recovery banners in both Manager chat and session chats. Out-of-usage turns now show one unified limit card with recovery actions (Sign in / usage, model picker, Restart, Open in terminal, Copy diagnostics, What it said, and Hand over again), non-limit failures show one failure card, and redundant inline failed-turn notes and duplicate self-stuck task cards underneath are suppressed while preserving earlier failed turns, worker stuck asks, questions, and approvals.

## [0.62.1] - 2026-12-25

### Added
- **Cloud Agents from Your Desk**: Start Claude Code, Codex, or Antigravity in that provider's own cloud from the agent picker, the canvas menu, or a folder, using the login you already have. No Feynest account is needed.
- **Move to Cloud, Bring to Mac & Leaving Desk**: Send a chat's goal, summary, and code to the cloud from a snapshot that never touches your branch, staged changes, or files, with a check for secrets first. Bring the work back into its own worktree, never merged for you. **Leaving desk** moves several agents in one go.
- **Always-on Host (Early)**: Added **Settings -> Always-on Host** and `feyn host`, a small service for this Mac, a Mac mini, or your own server that watches for finished cloud work and pulls it in for review. It doesn't run agents itself yet.
- **Helper Agents Keep Running After Quit**: Agents started by another agent now keep working in a separate signed helper when you quit or update Feynest, and reconnect when you open it again. Agents you open yourself still stop when you quit. You can turn this off in **Settings**.
- **Phone Chat Controls**: The iPhone app can now see and change a chat's model, effort, and permission mode. The change applies to that chat only, and turning approvals off needs Face ID.

### Changed
- **Clearer Move to Cloud Form**: An empty goal or summary now says what is missing instead of only disabling the button.

### Fixed
- **Approval Question Closes with Its Agent**: "Run without approvals?" now goes away when the agent that was waiting on it is closed.

## [0.62.0] - 2026-12-24

### Added
- **Saved Logins for Browser Tiles & Agents**: Added **Settings -> Browser -> Saved logins** backed by macOS Keychain encryption, an anchored in-page Save / Autofill bar positioned near login forms, per-login confirmation and Touch ID controls, opt-in per-site Chrome password import, and secret-free `browser_list_logins` / `browser_sign_in` MCP tools that sign into sites without exposing your password to agents (with inline Allow controls directly inside Manager chat as well as the browser tile).
- **Delegation Kernel, Parallel Worktree Isolation & Post-Merge Verification**: Added crash-atomic delegation tracking with monotonic attempt IDs, live lifecycle and guardrail enforcement (`max_turns`, `max_duration_minutes`, and active Cancel controls), automatic git worktree isolation when concurrent writable agents target the same repository (including subfolder repo detection and dirty-source warnings), role-scoped progressive MCP tool packs (`full`, `implementor`, `researcher`, `reviewer`, `browser`, `curator`), and a non-destructive `verify_worktree_merge` tool that validates clean merges and test commands in an ephemeral worktree without mutating your primary checkout.
- **Orchestration Bar, Unified Activity Tray & Unmounted Workdesk Registry**: Added a collapsible Orchestration Bar above the Manager composer showing active delegations, held worker results, and waiting replies (with **Send next**, **Promote to task**, and **Cancel**), converged linked-workdesk activity into the bottom Activity tray, and added a main-process workdesk registry so cross-workdesk wakes work even when a partner workdesk tab is not open.
- **Mobile Bridge VoIP Ringing (`callerName` & PushKit)**: Added `callerName` metadata on question and approval pushes and `apns_voip` PushKit support across the Mac mobile bridge and Cloudflare relay for iPhone Build #41 incoming agent calls.

### Changed
- **Direct Tab Closing & Grid Artifact Opening**: Closing idle terminals, agents, notes, and tabs now closes directly without a confirmation dialog, prompting only when active work would be interrupted. Creating an artifact in **Grid mode** now opens and highlights it as a Grid tab instead of switching back to Canvas mode.
- **Safer Axiom Spawn Default**: `axiom spawn` now keeps `autoApprove` off unless `--auto-approve` is explicitly passed.

### Fixed
- **Agent-to-Agent Wake, Watch & Cross-Workdesk Reliability**: Fixed stale idle watches firing on prior turns, queued follow-up turns missing their second wake, identical repeat replies on newer turn IDs being dropped, pending and held cross-workdesk replies persisting cleanly across restarts, and one-shot post-compaction rehydration reminding the Manager of active work on its next turn.
- **Security Hardening & UI Contrast Polish**: Moved spawn permission and policy checks ahead of `git worktree add`, blocked uncommitted worktrees from falsely passing merge verification, added full process-group cleanup on verification timeouts, tightened manager-only API and IPC frame checks, and fixed light/dark contrast, clipped Activity tray shadows, docked Overview filter wrapping, and Settings tab highlights.

## [0.61.1] - 2026-12-23

### Security
- **Hardened macOS Runtime & Entitlements (Step 0)**: Enabled Electron security fuses in packaged builds (`RunAsNode=false`, `EnableCookieEncryption=true`, `EnableNodeOptionsEnvironmentVariable=false`, `EnableNodeCliInspectArguments=false`), removed `allow-dyld-environment-variables` and `disable-library-validation` from macOS entitlements, enforced the native universal `feynest-mcp` binary during packaging, and verified all fuses and entitlements across the main `.app` and Helper `.app` bundles before signing and release.
- **Encrypted Browser Cookies with Safe Migration**: Turned on Chromium cookie encryption on disk with an automatic one-time owner-only (`0700`/`0600`) backup of existing unencrypted browser cookie databases prior to opening partitions, with automatic 7-day expiry cleanup.
- **Scoped API Key Storage (Removed Broad `secure:decrypt`)**: Replaced general-purpose renderer `secure:encrypt` / `secure:decrypt` IPC handlers with a narrow sender-validated `agent-key:*` API backed by an owner-only encrypted file (`agent-api-key.enc`), a one-time legacy migration tombstone, and explicit **Save** / **Clear** controls in **Settings** so plaintext keys never return to the renderer.
- **Payment Card Field Masking & Blocking Everywhere**: Masked card numbers, expiry dates, and security codes (including Luhn-matching unlabelled inputs, camelCase/underscore field names, `<select autocomplete="cc-exp-*">`, and cross-origin payment frames) across `browser_snapshot`, `fieldsNear`, and DOM reads, and blocked agents from typing, pasting, or running clipboard/delete shortcuts (`Cmd+A`/`C`/`X`, `Backspace`, `Delete`) on password and payment card fields.

### Added
- **Chrome Sync "Signed in here" Protection**: Tracked sites signed in directly inside a Feynest browser profile so automatic **Sync from Chrome** runs skip those hosts instead of overwriting your Feynest session (while keeping Google, Microsoft, Apple, and Yahoo on Chrome sync), and added a **Signed in here** indicator with a **Use Chrome's login** action in **Identity Manager**.

## [0.61.0] - 2026-12-22

### Added
- **Artifact Craft Engine, Design Boards & Type-Aware Exports**: Added a new `board` artifact kind with a Figma-style multi-artboard infinite canvas (fit, pan, zoom toward cursor, arrow-key navigation, live Tweaks panel that updates per design, and pinned comments routed back to the artifact's creator thread), bundled real Feynest design tokens and `Geist Sans` fonts in `src/artifact-kit/`, added `artifact_craft` and `check_artifact` MCP tools with tolerant `kind` alias normalization, and shipped type-aware exports (`DOCX` for docs, `PPTX` for slides, `PNG`/`SVG`/`HTML` for boards and pages, and `ZIP`).
- **Linked Workdesks & Cross-Workdesk Task `Then` Follow-Ups**: Managers on different workdesks can now link symmetrically in **Manager Settings** with consent, hold/wake rules for asleep partners, `@Workdesk` handoffs in chat, and a live cross-workdesk activity strip. Tasks now support **Then** follow-up clauses that automatically queue or ask to create linked follow-up tasks (`Made from` / `Led to`) in partner workdesks once verified done.
- **Hybrid Scheduled Tasks**: Added **Tasks -> Scheduled** with a schedule detail view (run history, expandable logs, **Run now**, Pause/Resume), a redesigned **New schedule** modal (hero composer with agent logos, visual cadence pills, folder auto-default, and collapsible guardrails), and local executors for Claude Code, Codex, Antigravity, and the Workdesk Manager.
- **Memory Curator Nightly Tidy & Second-Vendor Proof**: Added a collapsible **Curator Tidy Bar** inside the **Memory** pane with scheduled nightly tidying, 7-day reversible undo for kept cleanups, and second-vendor verifier proof on completed tasks (kept strictly separate from **Tasks -> Scheduled**).
- **Mobile Bridge Telemetry, Linked Workdesks, Schedules & Concierge (TestFlight `0.2.0 (19)` + `0.2.0-ota.28`)**: Forwarded live worker `terminalActivity`, `terminalTool`, and `origin` telemetry from Mac to iPhone, added full Linked Workdesks and Scheduled Tasks bridge support, redesigned the mobile **Macs & Workdesks** and 2-tab **Workdesk Manager** (`Manager | Linked`) sheets, fixed mobile `@Workdesk` message sending and dark-mode notice pills, and bundled the iPhone Concierge voice suite (`FeynestVoice`, Siri-style Liquid Glass orb, live scrollable transcript, multi-device commands, and free on-device Auto-announce asks).

### Fixed
- **Background Workdesk Manager `start_task` / `end_task` Auth**: Authorized background workdesk managers via `requireAnyWorkdeskManager` without breaking active-workdesk role reassignment checks, eliminating `403 not_workspace_manager` errors when switching workdesks mid-turn.
- **Composer Popover & Antigravity Read-Only Schedules**: Dismissed the composer `+` popover cleanly when opening modals such as **Manager Settings**, and switched Antigravity read-only schedules from `--mode plan` to `--output-format text --sandbox`.

## [0.60.0] - 2026-12-22

### Added
- **First-Time Onboarding Overhaul & Live Spotlight Tour**: Rebuilt first-run setup into a spacious two-step flow that auto-detects installed Claude Code, Codex, Antigravity, and OpenCode CLIs (with guided zero-agent install and custom ACP CLI setup directly on step 1) and lets you start from either any local folder or a pre-built `~/Feynest Starter` workspace, followed by a 9-stop interactive **Spotlight Tour** with live canvas shortcut support (`V`, `H`, `Space`, `T`, `N`, `P`, `F`) and inline wire walkthrough previews.
- **Multi-Device Phone Bridge, Rich Push Notifications & Custom Mac Name**: Added an editable **This Mac's name** field in **Settings → Phone** (embedded in QR pairing and broadcast live via `broadcastHello`), structured APNs push notifications (`<Mac Name> · <Workdesk Name>` titles, contextual previews for approvals, questions, replies, and tasks, thread grouping, and tap-to-jump routing), automatic dev-only channel tagging, two-sided clean unpair (`leave` + APNs mute), and explicit `too_old` clock-skew refusal.
- **Mobile Companion Upgrades (OTA #1–#8)**: Multi-device hub with unified device/workdesk scope filters, floating bottom navigation, redesigned **Threads** sidebar with settle and manager actions, custom chat wallpapers (blur, dim, bottom fade), swipe-to-quote chips, long-reply Reader sheet, collapsible code blocks, chaptered live Steps tray, and 3-state delivery receipts.

### Changed
- **Unified Folder Settings & Inline Git Setup**: Consolidated folder actions (**Pin folder to top**, **New Terminal**, **Copy path**, **Open in editor**, **Set up git**, and **Remove from workdesk**) into **Folder Settings**, removing the duplicate `...` folder menu and inline `Not tracked by git` sidebar row.
- **Grid Agent & File Pane Headers**: Unified standalone and tabbed Grid headers for agent and file panes with consistent agent icons, clean truncation in narrow splits, and improved `WorkerCard` wrapping.

### Fixed
- **Chat Draft Text & Attachment Persistence**: Moved composer draft text and attachments into a shared persisted store (`chatDraftStore`) so in-progress messages and files survive switching Grid tabs, toggling Canvas ↔ Grid, detaching or minimizing panels, switching workdesks, and reloads.
- **Video Attachment Scrubbing, Composer Focus & Board Tool-Rail Polish**: Added HTTP `206 Partial Content` byte-range streaming for local media previews so video scrubbing works reliably, fixed the spurious focus highlight box when clicking inside the chat composer, and aligned the right-side canvas tool-rail concentric corner radii.

## [0.59.1] - 2026-12-21

### Added
- **Mobile Bridge Manager, Worker & Task Lifecycle**: Upgraded the local-first E2EE phone bridge with automatic wake-on-open and wake-on-send for dormant workdesk managers (even on inactive workdesks without disturbing the open Mac canvas), `assign_manager` and `remove_manager` commands, 1-tap PTY-to-Chat worker conversion (`start_chat`), live workdesk syncing whenever managers spawn workers or change state, and sealed `create_task`, `start_task`, and `reply_task` actions.
- **Desktop Worker Card `Show as tile`**: Added a **Show as tile** button beside **Show on canvas** on manager worker cards in chat so you can jump straight into Grid mode with that worker's tab opened.
- **Mobile Chat Redesign & Swipeable Tasks Deck**: Updated the iPhone companion with borderless editorial assistant replies, smooth bottom-fade truncation (`Show more`), inline **Started worker** cards with 1-tap **Show agent**, a grouped Tasks Board (`Important`, `Queued`, `Resolved`) + Swipeable Task Deck, and a **Workdesk Manager** management sheet.

### Fixed
- **Deterministic Chat Transcript IDs & Streaming Dedup**: Replaced mutable module-global assistant sequence IDs in `shared/chat-transcript.ts` with pure deterministic transcript IDs and added in-place live message merging on mobile so streaming turns and step counts never duplicate or collapse on refresh.
- **Spawned Worker Visibility & Mobile Spawn Mode**: Included all non-stashed coding agent terminals (with live PTY status) in `mobileWorkdesks` so manager-spawned Claude/Codex workers appear immediately in the mobile sidebar, and fixed mobile-spawned agents to always launch directly in Chat mode.

## [0.59.0] - 2026-12-21

### Changed
- **Feynest Design System v1.0 (Quiet Surface System)**: Standardized the entire desktop app on a frozen warm-monochrome token system (`docs/design-system/tokens.json` synced 1:1 with `src/index.css`, Dark + Light AA contrast ink tokens, unified spacing/radius/motion and `--z-*` layer scales, plus CI guardrail tests). Applied the Golden Opacity Rule so every reading and working pane (Files, Tasks, Artifacts, Changes, Memory, Usage, Overview, Notes, Settings, and Session overlays) uses a crisp 100% opaque `.tc-pane` surface with 48px headers and wide Canvas defaults, while floating navigation chrome uses frosted `.tc-float` glass (preserving transparent Grid browser apertures and Manager custom wallpaper).
- **Navigation, Settings & Working Panes Polish**: The Index Panel now auto-expands only the active Manager's folder by default (with per-workdesk toggle memory) and adds a direct **Folder Settings** gear icon in each folder's tool strip. The unpinned Grid vertical rail glides smoothly via `clip-path`, Settings and Folder Settings share a unified monochrome modal shell wired into a LIFO `dismissStack` with portaled dropdowns above modals, and all legacy native `<select>` / checkbox controls and hardcoded colors across working and reading panes are replaced with canonical UI primitives.
- **Orthogonal Canvas Wires, Tile Stacking & `WirePanel`**: Replaced curved canvas wires with monochrome rounded-orthogonal routing and deterministic side-anchor distribution. Resting wires now render cleanly behind tiles while hovered/active wires and labels stay legible above; clicking tiles brings them to front cleanly; `WirePanel` is now a portaled frosted squircle popover; and Terminal, Browser, File, and Task canvas tiles share unified 14px squircle corners, 36px headers, and elevation shadows.

### Fixed
- **Mobile Chat Composer & Answered-Ask Ordering**: Removed the duplicate dictation button in the idle mobile composer and preserved chronological message ordering in the phone thread after answering an interactive ask and sending follow-up messages.

## [0.58.0] - 2026-12-21

### Added
- **Workdesk-First Mobile Bridge v2 & Interactive Task Questions**: Upgraded the local-first E2EE phone bridge to stream full workdesk inventories, multi-agent threads, scoped new-agent spawning on registered folders, live Tasks, Mac-rendered Artifact previews, and Canvas Notes over the Cloudflare relay with zero sign-in. Unanswered Task board questions and approvals (`ask_user` / `ask_approval`) now surface live as interactive multi-step question cards in the iPhone chat tray and Task Detail view, and deliver answers directly back into the asking agent's thread.
- **Pebbles Icon Set & Hover Labels**: Replaced generic chrome icons with 41 custom Pebbles icons across the left rail, folder tool strip, dock, canvas board tools, tab & pane headings, and Finder-style Files view — with subtle CSS transform/opacity hover and click motion, one-shot news nods, shared hover tooltips, and full `prefers-reduced-motion` support.

## [0.57.0] - 2026-12-20

### Added
- **Feynest on Your Phone (Local-First, End-to-End Encrypted)**: Pair the Feynest iPhone app directly with your Mac from **Settings → Phone** by scanning a QR code — no account or sign-in required, and off until you turn Phone access on. Messages, questions, and approvals travel end-to-end encrypted (P-256 ECDH + HKDF-SHA256 + AES-256-GCM) through the stateless Cloudflare relay, with one-time permission approvals, Face ID gating for risky actions, and optional APNs push notifications. Includes the Mac mobile bridge, dedicated **Settings → Phone** pairing & device management panel, Cloudflare relay package, and the native SwiftUI iPhone app.
- **Richer 2-Line Thread Tiles & Direct Full-Width Changes Pane**: Live, Settled, and past chat rows in the Index Panel now show a clean two-line layout with status dot, title, compact relative timestamp (`now` / `2m` / `3h` / `Fri`), agent icon, short model label, and active status/snippet (or message count and duration for past sessions). Clicking a folder's `±` Changes icon now opens `Changes · <folder>` directly as a full-width pane/tab in both Canvas and Grid modes.

### Fixed
- **Grid Tool Tab Width, Persistent Files Navigation & Browser Card Stacking**: Memory, Artifacts, Files, and Changes tabs now fill the full available width in Grid mode (matching Canvas mode). The Files panel remembers your current folder, selection, view mode, and expanded folders per root when opening files, adds a `‹ Files` return button in Canvas mode (clearing stale return state on unrelated closes), and isolates `BrowserCard` stacking contexts so paused-tab overlays no longer bleed across overlapping cards.
- **Mobile Service Startup Guard**: Isolated `MobileService` initialization at app launch so storage or keychain errors never interrupt the notch island or auto-updater.

## [0.56.0] - 2026-12-20

### Added
- **Local Artifacts (`T-118`)**: Agents and users can create, version, inspect, and view rich local artifacts (`<folder>/artifacts/<slug>/` with hard-linked `.versions/` history) across web apps, markdown docs, charts, Mermaid diagrams, slides, galleries, and video — rendered inside a hardened `feynest-artifact://` sandbox with strict CSP and path confinement. Includes dedicated canvas artifact tiles, full-pane viewing, automatic thumbnails, a dedicated **Artifacts** rail page (`◆`), and `create_artifact` / `update_artifact` / `get_artifact` / `screenshot_artifact` MCP tools.
- **Finder-Style Files Panel (`T-123`, `T-124`)**: Moved folder Files out of the narrow inline navigator tree into a spacious, wide `Files · <folder>` pane (and Grid tab), accessed from each folder's strip icon. Features **List** (expandable folders, git badges, sortable Name/Kind/Size/Modified), **Columns** (Finder Miller columns), and **Grid** (lazy-loaded thumbnails with video play badges) views, plus a shared right-hand **live preview pane** on single-click across all three views (playable video/audio, direct images/SVGs, scrollable code/Markdown/PDF, metadata, and Open / Show on canvas / Reveal in Finder / Copy path). Double-click or `Enter` opens files in the standard `FileEditorDrawer` (Canvas) or separate tab (Grid).
- **Index Panel Redesign (`T-120`)**: Live chats now show clear status dots and contextual second lines (active tool/task, waiting ask, or Done summary) with quiet chat settling and automatic wake-on-activity, an always-strip-only folder tool bar (Files, Changes, Actions, History, Memory, Artifacts), quiet folded folder counts and idle worktrees folding, and a redesigned **Notes** section supporting pins, section stacks, recent, and settled notes.

### Fixed
- **Files Panel Performance, Watchers & Rename Safety (`T-124`)**: Scoped live directory reloads and incremental folder watching to visible expanded directories only (pruning collapsed/deleted subfolders), switched git-ignored lookups to collapsed directory mode with sender/path validation, prevented `fs:rename` from silently overwriting existing destination files, and ignored no-op self/ancestor drops.

## [0.55.2] - 2026-12-19

### Fixed
- **macOS Restart & Update Reliability**: Fixed a shutdown race where clicking **Restart & Update** while all terminal PTYs were asleep resolved `will-quit`'s async teardown in a microtask while Cocoa was still unwinding `event.preventDefault()`, causing macOS to drop `app.quit()` and leave a headless process alive in the Dock. `will-quit` now yields out of the microtask (`setImmediate`) before quitting (with a 2s `app.exit(0)` backstop), and `activate` ignores Dock clicks during teardown.
- **Concurrent Auto-Updater Swap Protection**: Guarded `MacCustomUpdater.quitAndInstall()` against re-entrancy, disabled the **Restart & Update** buttons immediately on click, and hardened the detached macOS swap script with an atomic `mkdir` lockfile (with stale-PID recovery), staged-bundle preflight validation, and PID-unique backup paths so concurrent installer invocations can never collide or corrupt `/Applications/Feynest.app`.

## [0.55.1] - 2026-12-19

### Fixed
- **Periodic Workdesk Reload / Renderer Crash on Browser Snapshots**: Fixed a V8 fatal crash (`Empty MaybeLocal`) in Electron 41's context-isolated renderer triggered by calling `NativeImage.toJPEG()` during Overview thumbnail captures and the 60-second browser discard governor, which forced the window to reload back to Overview/Grid mode. Browser thumbnails now downscale via `resize()` and encode via `toDataURL()` (pure V8 string, no Node `Buffer` dependency).
- **Simultaneous Media Autoplay After Workdesk Switches**: Set `autoplayPolicy: "document-user-activation-required"` on managed browser `<webview>` guests and child popups (matching standard Chrome behavior instead of Electron's permissive default) so switching back to a workdesk, launching Feynest, or waking a discarded browser tile no longer starts YouTube, music players, web audio, or direct local video/audio files playing simultaneously until you interact with that tile.

## [0.55.0] - 2026-12-19

### Changed
- **App Bundle & Packaging Diet (~203 MB Smaller on macOS)**: Switched `electron-builder` packaging to a strict runtime dependency allowlist enforced by an `afterPack` package-size and external-import gate (`scripts/check-package-size.cjs`), cutting the packaged arm64 `.app` from ~540 MB to ~337 MB.
- **Monaco → Lazy CodeMirror 6 Editor**: Replaced Monaco Editor in `FilePreview` and `FileEditorDrawer` with lazy-loaded CodeMirror 6 and per-language chunks (shrinking `dist/` from ~16.8 MB to ~6.1 MB), with full CRLF/LF line-ending preservation, non-undoable external disk reload sync, and editor RAM savings.
- **Faster, Smoother Workdesk Switching & Canvas Panning**: Eliminated synchronous double-serialization of live terminals during workdesk switches, staggered redraw nudges (40 ms) and off-screen `<webview>` mounts (120 ms), throttled/downscaled visible-only single-flight browser thumbnails, removed pan-time React viewport re-renders, and added LRU=2 warm terminal workdesk parking (10,000-line scrollback cap) alongside a lower WebGL pool cap (16 → 8).
- **Lower Idle RAM, CPU & Disk Growth**: Added an LRU browser memory governor with seamless agent wake-on-discard leases, capped Chromium HTTP/media disk caches, moved `state.json` persistence to compact async writes with indexed snapshot history, switched `TranscriptKeeper` to incremental byte-offset appends, centralized PTY IPC dispatch and shared telemetry polling, added idle shutdown for the memory-search worker, and slowed Notch Island cursor polling when idle.

### Fixed
- **Background Workdesk Agent Sleep & Telemetry Ownership**: Fixed `T-116` background workdesk terminals losing relaunch metadata and session telemetry after renderer detach so idle off-screen agents sleep reliably and keep accurate live turn state.

## [0.54.0] - 2026-12-18

### Added
- **Unified Composer Dock & Multi-Ask Triage (`T-114`)**: Replaced the stacked overlays above every chat's message box with a single `ComposerDock` (`Needs you` showing one front ask at a time with a `‹ 1 of N ▾ ›` grouped jump list and 1-line fold bar that auto-folds while typing or scrolled up, a compact 1-line `Queued` strip, and a quiet collapsible `Activity` rail for active tasks, parts/lanes, workers, subagents, shells, and monitors). Drafts and in-flight sending locks now sync across Manager Chat, SessionChat, the floating pill, Task cards, and the Notch Island, and multi-question forms send directly from the final step.
- **Scoped Worker Delegation Alongside the Workdesk Manager (`T-115`)**: User-started agents can now directly spawn and manage their own coding workers (`claude`, `codex`, `antigravity`, `opencode`) at depth 1 under the shared aggregate worker cap, wire/prompt/watch/close their own spawned resources, hand off parts of their own task, and open multiple parallel `request_agent` approvals per task — with strict per-terminal credential binding, recursion depth guards, live parent permission-mode attenuation (blocking spawns from `plan`, `read-only`, or restricted parents), and workdesk-global controls kept strictly manager-only.
- **Persistent PTY Workers Across Workdesk Switches (`T-116`)**: Switching to another workdesk now detaches renderer terminal views while keeping underlying PTY worker and shell processes alive in the main process, reattaching with buffered output intact on return without interrupting active task tries or starting duplicate processes. Deleting a workdesk or closing a tile still cleanly terminates its PTYs.

### Fixed
- **Questionnaire Resurrection & Duplicate Replies (`T-114`)**: Fixed Antigravity (`agy`), Claude, Codex, OpenCode, and custom ACP chats reopening answered questionnaires or queuing duplicate replies. Antigravity `1.6.0+` now uses native mid-turn `elicitation/create` forms with persisted replay hydration, backed by a per-run `ChatEngine` ask ledger (first-answer-wins settlement), `session/load` replay guards, and host wake/nudge holding while fallback questions are open.
- **Multi-Chat Split-Pane Tray Isolation (`T-114`)**: Tasks merely created from one chat no longer stay pinned in its tray once another agent claims or hands them out, preventing duplicate trays across side-by-side chats while keeping genuinely shared tasks synchronized.

## [0.53.0] - 2026-12-17

### Added
- **Grid Panels (`T-111`)**: Pull any open tab (agent, terminal, browser, note, file, or task) out of the main pane into a live multi-pane grid. Drag tabs to any side (left, right, top, or bottom), reorder panels by their bar, drag dividers to resize, minimise individual panels (`–`) or **Gather all** back into tabs without reloading browsers or losing PTY/chat/note state, with horizontal & vertical tab navigation, light/dark themes, reduced-motion support, and layout persistence across restarts.

### Fixed
- **Browser Page Dark & Light Mode Rendering**: Fixed embedded browser pages (such as App Store Connect and other sites without explicit `<html>`/`<body>` backgrounds) letting Feynest's dark or light surface bleed through their transparent `<webview>` backdrop, causing unreadable black-on-dark or white-on-light text. Browser `<webview>` elements now isolate host `color-scheme` inheritance and paint an opaque backdrop matching each page's resolved `Canvas` color (`#ffffff` for light/standard pages, `#121212` for dark `color-scheme` pages), matching normal browser tabs across live views, Overview thumbnails, and Grid panel transitions.
- **Grid Panel Idle CPU & Snapshot Memory**: Eliminated an idle `requestAnimationFrame` spin loop after minimising panels, freed cached browser snapshot PNGs after panel fade-out/detach, and ensured divider resize listeners clean up on unmount.

## [0.52.0] - 2026-12-15

### Added
- **Host-Owned Agent Activity, Non-Blocking Watches & Auto-Wake (`T-108`)**: Managers and agents can now start workers with `spawn_terminal({ watch: true })` or attach `watch_node` / `unwatch_node` so Feynest wakes them automatically once a worker truly settles — freeing the manager to keep chatting with you instead of blocking or polling.
- **Background Job Quiescence & Declaration (`report_background`)**: Feynest now separates active turns from running background work (`finite` builds vs. long-lived `service` dev servers, with automatic listening-port detection and an explicit `report_background` tool). Active builds hold "settled" wakes and prevent idle sleep or accidental non-forced closes, while dev servers settle immediately and are reported as left running.
- **Unified Wake Outbox & Interrupt Recovery**: Task notices, `ask` answers, and node watches now share one host-owned outbox with episode deduplication, coalescing, busy/draft holding, Stop-resilience, and restart interruption reporting. ACP chats (Antigravity, OpenCode, custom ACP) also gain a **Send now** action to cut through a stuck or waiting turn.

### Fixed
- **Chat Visibility Across Telemetry, Wires & Node Close (`T-108`)**: Chat-mode agents now report real live runtime state, turn endings, approvals, and failures to telemetry and node events instead of appearing `exited`/`idle`, fixing premature `ask` cancellations and unsafe non-forced closes, and preserving wires and mailbox messages across Terminal ↔ Chat switches.
- **Canvas `draw` File Keys, Arrows & Unified Layout**: `draw` now registers `key` for `type: "file"` items (images, videos, audio, PDFs, code/text, or any workdesk file) so arrows, pen marks, labels, `above`/`below`/`beside` placement, and `in` sections attach directly to files and pictures in the same call alongside agents, browsers, notes, tasks, and shapes, and existing canvas file tiles are reused cleanly.
- **Clean Release Bundles**: Pruned stale hashed chunks from `dist-electron` before builds and releases, significantly shrinking the macOS app bundle and installer download size.

## [0.51.0] - 2026-12-15

### Added
- **Agent Failure Detection & Recovery (`T-107`)**: When an agent fails, its chat now says why (signed out, model unavailable, out of quota, can't reach its service, stopped unexpectedly, or ended without answering) and offers the ways out: restart the session, pick another model, switch account, open in terminal, or copy diagnostics. Agent terminals are read for the same failures, and failed agents show as needing attention in Overview, the bottom tray and the Notch Island.
- **Automatic Retry & Fallback Model**: A message that failed on a server or network error is sent again up to three times with increasing waits. If the model is unavailable or out of quota, the chat switches to the next available model and says so. `Auto (next available)` is the default; pin a specific model or choose `Don't switch models` in the composer settings. Feynest only resends a message when the agent hadn't started acting on it.
- **Live Reconnecting Banners**: Chats with OpenCode, Codex and Claude show when the agent is reconnecting, rate limited or has no internet connection, with the attempt count and a Stop button.
- **Starred Tiles (`T-90`)**: Starred agents and terminals are pinned on top in Chats and first in the Grid tabs, `⌘]` / `⌘[` cycle through starred tiles whenever there are any (in Grid and on the canvas), and Overview has a Starred filter.

### Changed
- **More Canvas Tools for Every Agent**: Any agent on the open workdesk, not only the manager, can now arrange and group canvas items, create and update notes, open a browser for itself (`spawn_browser`), list the browser profiles it may use, wait for other nodes (`wait_for_nodes`), and log activity. Agents other than the manager can close only the nodes they started, wiring a new browser to another node still needs the manager, and notes set to `Only me` can't be edited by agents.

### Fixed
- **OpenCode Terminal ↔ Chat Handoff & Session Restore**: Switching an OpenCode agent from Terminal to Chat keeps its conversation instead of starting an empty one, its earlier messages are restored from OpenCode's own database, and OpenCode sessions now appear in history and search.
- **Agent ↔ Browser Drag-to-Connect**: Dragging a wire across or onto a browser no longer loses the drag, dropping on a tile's outer dot connects, dragging from a browser to an agent connects the right way round, and `Esc` cancels. Connecting an agent in Chat view no longer stalls and shows a false warning.
- **Canvas Scrolling**: The mouse wheel now scrolls agents in Chat view, job output and other scrollable tiles on the canvas.
- **Notch Island Polish (`T-68` / `T-46`)**: The island stays aligned when it is pushed against the edge of a narrow display, and reopening the drawer right after it loses focus no longer closes it.

## [0.50.0] - 2026-12-13

### Added
- **Per-Folder Settings, Trusted Project Scripts & Worktree Ergonomics (Step B)**: Configure per-folder default agent/profile/model, workspace mode (current branch vs. new worktree), base branch, and auto-copied files (`.env*`, `.worktreeinclude` with symlink/path-escape protection). Define or import 1-click Setup, Dev, Test, Build, and Archive scripts (with SHA-256 repo-script trust verification, deterministic per-worktree port allocation via `FEYNEST_PORT`, cancelable blocking setup, and `.feynest.json` / `conductor.json` / `.cursor` / `t3` / `codex` compatibility), plus full worktree lifecycle actions (Create, Open Preview, Merge into primary with branch verification, and Safe Remove).
- **Native Usage Panel Integration**: Usage & Accounts now opens as a first-class Grid tab and Canvas `PaneFrame` matching Tasks and Memory instead of floating over the workspace.

### Changed
- **Cleaner Bottom Tray (`JobBar`)**: Running workers now display their actual agent provider logos (Claude, Codex, OpenCode, Antigravity) with the orbiting activity indicator, dynamic group headings that avoid repeating "Tasks" under Tasks, single-line worker rows, and inline `↗` jump controls.

### Fixed
- **Antigravity (`agy`) Chat & MCP Reliability**: Normalized `call_mcp_tool` and `mcp_feynest_*` wire frames so Feynest tool cards render with unwrapped arguments, enforced the `browser_eval` always-ask safety gate across all ACP payload shapes even in Full access, wired interactive `ask_question` cards to submit answers back into the chat, preserved workspace memory briefs across `session/load` resumes without duplicate injection, and routed Antigravity quota polling through `QuotaHub` (5-minute TTL) to prevent shared MCP cache clobbering.

## [0.49.0] - 2026-12-13

### Added
- **Multi-Account Switcher, Live Status, Usage, Logs & Analytics (`T-105`)**: Add and switch between multiple isolated sign-ins for **Claude Code** (`CLAUDE_CONFIG_DIR`), **OpenAI Codex** (`CODEX_HOME`), and **Antigravity** (`agy` saved vault active-slot switcher with atomic backup/rollback and simultaneous live quota polling), plus read-only provider summaries for OpenCode.
- **Launch Ledger, Analytics & Redacted Exports**: Centralized `QuotaHub` with deduplicated polling and 429 backoff, `LaunchLedger` session attribution separating subscription API-equivalent value from real API spend, per-folder default sign-ins (with worktree inheritance), Time-to-Limit forecasts, structured 429 failover handoffs, `account-events.jsonl` audit logs, redacted Markdown/CSV/JSON report exports, a Left Rail **Usage & Accounts** launcher, and Notch Island 1-click account switching with 5-second Undo.
- **52-Week Workdesk Activity Streak & Share Card**: Multi-signal builder heatmap (Combined, Agent Runs, Code & Commits, Tasks Done) with daily streak tracking, active agent-time and parallel peak metrics, warm Feynest palette, and downloadable Share Week PNG cards.
- **Multi-Display Notch Island & Hardware Geometry**: Native `NSScreen` probe reads exact MacBook notch dimensions across all scaling modes (including Larger Text, More Space, and auto-hidden menu bars), renders a unified top-edge bezel on external displays, and adds a Settings `Show on` selector (`Auto`, `Main display`, `Built-in`, `Follow mouse`).

### Changed
- **Consistent Panel Aesthetics**: Unified header chrome and layout framing across Tasks, Memory, and Usage & Accounts panels, and refreshed the Notch Island Inbox to show actionable active-workdesk tasks with working inline replies.
- **Descriptive Agent Auto-Naming**: Agents that receive prompts or start work automatically upgrade from generic numbered labels to concise prompt/session titles while keeping untouched agents numbered and preserving custom names.

### Fixed
- **Terminal ↔ Chat View Switching**: Eliminated teardown/reattach race conditions that could leave a blank terminal when toggling rapidly between Terminal and Chat views.
- **Mac Release Delta Packaging**: `scripts/release-mac.mjs` now runs `rezip-electron` under Node 24 when available on Node 25+ hosts.

## [0.48.0] - 2026-12-13

### Added
- **Feynest Notch Island (`T-103`)**: System-wide macOS Dynamic Island companion merged flush at `Y = 0` with MacBook hardware notches (and floating pill fallback on notchless/external displays). Stays silent while Feynest is frontmost and comes alive across every other app on your Mac (`⌃⌥Space` to toggle). Includes direct **Manager Chat**, **Agents** list with live inline chat threads, universal **Inbox** (Claude, Codex, OpenCode, Antigravity, Generic ACP, Custom CLIs, `BrowserAsk`, and `TaskAsk` approvals & multi-questions), **Usage** quota gauges, and Feynest's native 3-tile orbit working indicator.
- **Settings for Notch Island**: Configure presence mode (`Auto-silent inside Feynest`, `Always visible`, `Off`), idle display behavior, and notch position from Settings.

### Changed
- **Unified Headers & Direct Close Buttons (`T-102`)**: Added top-right `×` close buttons to Overview cards/rows, moved Browser and File `×` close icons outside the overflow menu, tucked Browser `Agent access` configuration inside the `⋮` menu to declutter the toolbar, and unified Grid and Canvas agent/terminal headers (`[Terminal | Chat] [⤢/↙] [⋮] [×]`).

### Fixed
- **Nested-Frame `arrange_nodes` Layout**: Moving frames or sections via `arrange_nodes` now recursively translates nested child frames/stickies and rigid connector waypoints so multi-level board layouts never detach.
- **Accurate Restored Terminal Status**: Idle restored terminals sitting in `starting` telemetry state now report `Ready` instead of falsely animating as actively working.

## [0.47.0] - 2026-12-12

### Added
- **Model Connections, Harness Profiles & Live Model Discovery**: Decoupled agent harnesses from model providers. Add Model Connections (unified OpenRouter dual-protocol Anthropic + OpenAI preset, Ollama, or custom OpenAI/Anthropic endpoints), bind them into reusable Harness Profiles, and pick live models (including OpenRouter `:free` and local Ollama models) directly from a searchable dropdown.
- **Generic ACP Registry & Custom CLIs**: Register any ACP-compatible agent or custom CLI agent alongside Claude Code, Codex, OpenCode and Antigravity, with shared ACP policy, approvals and `UsageWindow[]` quota tracking.
- **Cross-Harness Handoffs ("Continue in…")**: Hand off an active conversation to another harness or profile with generated context summary while keeping the original chat open as reference.
- **Manager Canvas Co-Navigation & Guided Tours**: The workdesk manager can spotlight and focus nodes (`focus_node`), walk you through multi-stop guided canvas tours (`present_tour` with spotlight and zero-overlap tour controls), arrange nodes (`arrange_nodes`), group items into sections (`group_in_section`), search notes, and emit clickable `feynest://` jump links in chat.
- **Chrome-Style Chat Text Zoom & Manager Settings**: Zoom agent and manager chat text (`80%`–`160%`) with `⌘+` / `⌘−` / `⌘0` or the chat `⋮` menu, scaling both messages and above-composer task, job and ask cards. Zoom shortcuts automatically target whichever surface you last interacted with (Chat, Browser or Canvas). Manager wallpaper and chat preferences now live in a dedicated **Manager Settings** modal.
- **Direct Canvas → Full-Screen Grid Transitions**: Jump straight from any canvas node (terminal, browser, file, task or note) into full-screen Grid view via the `⤢` button or header double-click — even when zoomed far out — and jump back with `⤡ Canvas` in the Grid tab bar.

### Changed
- **Unified Launcher & Pinnable Profiles/ACPs**: Left Rail, Grid `+` menu and NodeTray (`⌘P`) share a unified launch chooser for folder, worktree and harness profile selection, and custom Harness Profiles, ACP agents and custom CLIs can be pinned directly to the rail.
- **Grid Respects Manager Chat State**: Opening Grid or full-screening a node keeps Manager Chat collapsed if you had it collapsed instead of auto-opening it into a 50/50 split.
- **Cleaner Manager Pill & Chrome**: Compact minimized Manager restore chip, consistent `−` collapse icon in the Manager Chat header, and a single-line `⋮` menu with icons.

### Fixed
- **Responsive Narrow Node Headers & Chat Composer Bars**: Added container-query compaction across terminal, browser, file, task and Grid headers plus Manager and Agent chat composer bottom bars so action buttons, context rings (`AccountContextMeter`) and mode/effort chips never clip or crush at narrow widths.
- **Universal ACP/Antigravity/OpenCode MCP Normalization**: Normalized bridge tool invocation and naming across ACP harnesses so canvas co-navigation and workspace tools work consistently across every agent.

## [0.46.3] - 2026-12-07

### Added
- Antigravity chat now offers a **Full access** mode (right beside Auto and Plan): switches `agy` to Auto, auto-approves non-restricted tool and shell permission asks without prompting, settles any open approval cards immediately on switch, and keeps explicit safety gates (`browser_eval`, user questions, plan exits) asking.
- Antigravity remembers explicit Full access choices (starting from the standard default for new users) and inherits them across later Antigravity chats, terminals, and manager-spawned workers.
- Antigravity chat's composer ring now shows both 5-hour and 7-day weekly quota (with reset countdown and model group, e.g. *Gemini Models* or *Claude and GPT models*) via `agy usage --json`, updates when switching models, and triggers the usage-limit card if quota is exhausted.
- Built-in Antigravity slash commands (`/compact`, `/plan`, `/goal`, `/schedule`, `/browser`, `/boost`, `/teamwork`, `/grill-me`, `/learn`) now autocomplete in the composer.

### Fixed
- Clicking **Always allow** on an Antigravity approval card now caches matching calls for the session (labeled honestly as *Allow for this session*) instead of silently falling back to `allow_once` and re-prompting on the next call.
- Antigravity `/compact` confirms compaction on successful completion so manual and automatic compaction don't fail when `agy acp` omits an explicit `compaction_update`.
- Antigravity `accept-edits` mode shows the edit icon, the model chip and menu show the model's actual vendor icon (Claude / OpenAI / Gemini) when running multi-vendor models, ACP usage reads cached read/write token counts when reported, and Gemini 4 / 3 / 2.5 and newer Claude/GPT models use accurate pricing in Usage reports instead of falling back to Claude Opus defaults.

## [0.46.2] - 2026-12-07

### Added
- Antigravity (`agy`) now works at the same level as Claude, Codex and OpenCode: live thinking/done status and session titles from `conversation_summaries.db`, chat mode over `agy acp` (with model, thinking level, modes and tool approvals), no-approvals launch (`--dangerously-skip-permissions`), and `wait_for_nodes` support for Antigravity workers.
- Antigravity quota meters (both Gemini and Claude/GPT model groups via `agy usage --json`), token and cost stats, and Antigravity's own cache-rate row in the Usage panel.
- Antigravity conversations are now copied (masked) into History and searchable through Memory search, with typed prompts read from `agy`'s step log so runs keep transcripts.
- Agent tiles now take their name from the agent's own session title (while keeping names you type), and Grid tabs include the same name box with star and rename controls as tiles.

### Changed
- Removed retired Gemini CLI support from the dock, shims, detector, settings and types; older saved Gemini tiles open cleanly as plain shells.
- Codex permission defaults are now remembered once you choose Full access (starting from the standard default for new users) and inherited by later Codex chats, terminals and manager-spawned workers.

### Fixed
- Repeated Codex command permission waits no longer spam a new manager-chat message for every approval while keeping task and worker Needs you actionable.
- Reattached Antigravity and OpenCode workers start session discovery so telemetry and `wait_for_nodes` track completion reliably, and shells retry CLI detection after Enter.
- Antigravity chat launches via its adapter command (`agy`), shows subsequent turns as running while active, and labels tiles properly.
- The manager picker shows an agent's folder instead of duplicating its name.

## [0.46.1] - 2026-12-07

### Changed
- Tacit is now Feynest, at feynest.si. The app, the disk image and everything in it say Feynest. The GitHub repository is now jshreyansh/feynest; links to the old one redirect.
- The command line tool is `feyn` (it was `tacit`). Axiom, the Lead-driven multi-agent workflow, was called Hydra; its command is `axiom`.
- On first launch Feynest brings your workdesks, memory and tasks across from Tacit (`~/.tacit` becomes `~/.feynest`). Quit Tacit before opening Feynest. Tacit's hooks, skills and PATH line are replaced by Feynest's.
- The disk image's window is quieter: one line, "To install, drag Feynest to Applications", and a drawn arrow to a dashed drop spot.
- Feynest is a new app to macOS: grant Screen Recording and Accessibility again, sign in again in its browsers, and re-enter saved keys.

### Added
- Viewed images appear as previews in agent chats, with an image viewer and a clear placeholder for missing files.
- The Add menu shows your four most recently used browser profiles, with All profiles, New profile and Manage profiles controls.

### Fixed
- Leaving a browser video's full screen keeps the app's own window size and full-screen state.
- Working agents keep their activity indicator, and task activity checks account for pending tools and chat activity.
- All Nodes and the command palette share one searchable menu, opened with Command-P.
- The sidebar's add button fills the tab list in expanded and collapsed layouts.

## [0.46.0] - 2026-12-05

### Added
- Idle agents sleep. A Claude Code or Codex agent with nothing going on for 20 minutes stops its process and frees its memory (150–350 MB each). Its tile stays where it is and shows "Asleep". Anything that reaches it wakes it in the same conversation: typing, clicking its tile, the composer, the manager, a wire or a task. Messages sent while it wakes arrive in order once it's ready. Change or turn this off in Settings → Agent → "Let idle agents sleep".
- When Tacit opens, Claude Code and Codex agents with a conversation to resume wait asleep until they're needed, instead of all starting at once.
- The manager, the tile you're in, and agents with messages waiting, a question to answer or a task under way always stay awake.

### Changed
- Agents reach Tacit's tools through a small built-in connector (about 1.5 MB) instead of their own copy of Tacit's engine (about 85 MB each).
- Looping animations (working pulses, the shimmer, the manager's breathing, the agent orbit) use far less CPU and GPU while agents work.

## [0.45.0] - 2026-12-04

### Added
- Memory that builds up as you work. Agents' lessons and your corrections are kept as notes at four levels: You (across workdesks), Workdesk, Folder and Worktree. Each agent gets the notes for where it works. A correction replaces the note it corrects.
- A new Memory page. The left list holds your places: You, Workdesk, then each folder with its worktrees. It shows note counts, what's waiting for you and which layers an agent there gets. Every place has Notes and History tabs, and search covers everything.
- History inside Memory replaces the Activity page. It shows who took part in each task, its latest steps, its status and what Memory saved or suggested from it. A side panel shows the full timeline. Recording can be paused, and a session can be forgotten.
- Memory suggestions from agents wait for your OK before they are kept.
- The manager is told when a task it handed out comes back: done, waiting for your check, asking you something, waiting for a permission, stuck or failed. One short line each, no duplicates, and it is kept across a restart.

### Changed
- The workdesk manager reads "Manager · <name>" with a crown in the task tray, on the board and on the task page.
- A part queued on a busy agent says which part it runs after.
- Codex permission cards name the command they want to run.

### Fixed
- Agents can message a manager that runs as a chat. Before, these messages failed with "isn't running".
- Messages sent while a manager chat is compacting are held and sent afterwards instead of being refused.
- The stuck check no longer flags the manager while its workers are still on the task.
- A refused question no longer appears as a second question card. Answered cards show the answer that was picked.
- The task page's parts list no longer overlaps the agent logo, and long text ends in "…".
- The composer tray scrolls properly and task questions are readable. Select all works inside browser tiles.
- Browser tiles in a grid tab follow the panel's rounded corner without a doubled border.

## [0.44.24] - 2026-12-02

### Added
- Manager backgrounds in Settings → Appearance: choose an image and adjust dimming, blur and the strength and height of its bottom fade independently from the canvas.

### Changed
- The left rail distinguishes panel switches from page tabs: Navigator and Manager icons fill while open; Tasks, Memory and Activity share a sliding highlight and close when clicked again.
- Canvas and Grid are both visible in the rail’s bottom switch. Hub sits above Settings; Focus moves beside Zoom and Fit, with Exit focus kept visible while the canvas tools are hidden.
- Manager chat uses a calmer frame, a roomier header and a soft scroll fade in place of the header divider. Background adjustments apply across the whole window.

### Fixed
- Scrolling in either full-screen Manager margin now moves the conversation while messages keep a readable width.
- Task sheets, command lists, plans and queued messages above the composer share one bounded scroll area, so nested lists do not trap scrolling or push the message box away.
- Tasks and tool pages keep their headings in Grid view, and rail controls show their resting colours clearly.

## [0.44.23] - 2026-12-01

### Changed
- Tasks, Memory and Activity now open from the far-left rail. Creating a note there opens it immediately; it uses the same sticky note as the canvas tools.
- Chat tasks use a compact tray with expandable details, and agents keep stable names across the workdesk.

### Fixed
- Closing and reopening the Mac window reconnects to running agents without starting duplicate processes or falsely interrupting their tasks. Renderer failures are recorded and recovered in place; Window → Reload is available.
- An approval for the current chat appears once, while requests from its workers remain accessible.
- Grid Add and browser-profile menus stay beside their trigger in horizontal and vertical tabs, remain within the window, and keep keyboard navigation working as their contents change.
- Show on canvas brings a worker into view when used from grid mode.
- Session discovery avoids attaching sessions already owned by another live agent and continues checking when the window is hidden.
- Corrected Electron type errors, including a missing development-mode flag in the OAuth callback server.

## [0.44.22] - 2026-12-01

### Added
- **Earlier native compaction for terminal agents.** New and restarted Claude and Codex terminals receive a 250K context target. Settings offers 200K, 250K, 300K, 400K or Agent default; explicit agent settings take priority. If Tacit cannot inspect a settings file, it warns and leaves the agent's own settings in control.

### Changed
- Terminal output no longer keeps hidden or minimized windows drawing at full speed. Jobs and output continue, and terminals refresh when you return. Browser actions keep drawing for their entire duration and a short settling period.
- Process monitoring shares simultaneous queries and reuses the result for up to one second. Session history reuses unchanged summaries while still checking for changes and aging activity status.

### Fixed
- Late or reloaded session-list subscribers receive the current list, and managed-session changes update independently of history-file writes.

## [0.44.21] - 2026-11-30

### Added
- **A warning when an agent's context gets large.** Every agent (terminal tiles, tabs and chats) shows its context size from 200K, more strongly from 400K, because each step re-reads all of it. "Compact now" shrinks it (in a terminal only while the agent is idle and nothing is typed), and "Start fresh" hands the work to a new agent.
- **Sessions by input.** The Usage panel lists today's sessions by how much input they used, with cached share, calls and largest context.

### Changed
- Manager chats compact their context from 150K instead of 300K.

## [0.44.20] - 2026-11-30

### Added
- **Choose how freely agents act in browser tiles.** Pick Look only, Ask for every step, Ask for big steps (the default) or Full access for the workdesk, an agent or a tile. Before a risky step (Send, Submit, Post, Delete, Publish, Pay, or Enter in a form) the agent waits and asks you on the tile, showing what will be sent and where. Allow once, for this task or always on that site. Paying and password changes always ask. Bank and payment sites start at Look only. Each tile keeps a record of what agents did, with before and after pictures.
- **Background jobs in chats.** What a chat's agent runs in the background (shells, monitors, sub-agents), and the workers and tasks it started, show as a bar on the message box for Claude, Codex and OpenCode. Open it to see each job's latest output, stop it, or open it as a tile. A chat's tab shows how many are running.
- **Files on tasks.** Attach files and images to a task when you make it or in its message box (paperclip, drop or paste), with previews. The agent on the task gets them.
- **Smaller agent context.** Chats can compact their context, by hand or automatically once it's large. Workers start with a shorter briefing and look up notes when they need them. Token use is shown apart from how full the context is.

### Changed
- **Codex approvals follow your mode.** Picking Full access also allows what Codex was already asking, and the chat keeps the mode you picked after a restart. "Always" keeps Codex's suggested rule. Cards say why Codex is asking and where. The mode chip says when a change applies from Codex's next turn.
- Workers can be opened in a task's folder, and a task records where its work really happened.
- The speaker on a narrow tab rail sits on the tab's icon.

### Fixed
- File-content search waited out a timeout before answering when ripgrep was installed.
- Chat lines such as the role briefing all read "Earlier turns summarized".
- A Codex job stopped after its turn could leave the chat showing "working" forever.

## [0.44.19] - 2026-11-29

### Added
- **An overview you can search.** The grid's overview has one header: the count, folder and search, then type tabs with counts, state, sort and grid or table. Cards sit in one mixed grid, each showing what matters for its kind (an agent's latest words, a page's picture, a note's text, a file's preview, a task's progress). The table lists Name, Type, Context, Details and State.
- **Tabs on top or down the side.** The switch sits beside Overview. Top tabs share one width, shrink together to a minimum, then scroll, with + after the last tab and at the edge while they scroll. Side tabs show their names on hover, over the content; pin them to keep them open.
- **See what the agent is doing.** While a chat's agent works, its icon has Tacit's tiles orbiting it, with what it's doing right now (Reading Composer.tsx, Running tests, Browsing google.com…), the plan step it's on and how long the turn has run.

### Changed
- Links in chat open as a browser tile, and a cited source shows its site beside the link.
- The mode chip in the composer is plain like the chips beside it; only a mode that skips every ask marks its icon red.

### Fixed
- A link clicked in Tacit's own interface could replace the whole app with that page, with no way back. It now opens in your browser.

## [0.44.18] - 2026-11-27

### Added
- Agents are told when a page downloads a file (and where it went) or opens a new window.

### Fixed
- Ticking a box on Google Forms or Notion told the agent it hadn't worked, though it had. These pages tick it a moment after the click; agents now wait for it.
- A choice with no label, such as a form's "Other:" option, had no name for agents. It's now named by the words beside it.
- Agents now read link words inside sentences, any element's text, and lines they can drag; scrolling no longer counts as a change on the page.

## [0.44.17] - 2026-11-27

### Added
- **Agents can use browser tiles like a person.** They read the page as an outline (frames from other sites and hidden page parts included), find words, read it a page at a time and take screenshots. They act with real clicks, typing, key presses, paste, file uploads, dialogs and waits, several steps in one go. This works in Excel Online's grid.
- **Several agents, several browsers.** An agent picks one of its browsers by name or address. A page's pop-up opens as its own tile, wired to the same agent. One agent changes a page at a time; the others can still read it.
- **You come first.** A bar on the tile shows which agent is using it, with Stop. Clicking or typing in the page holds agents off until 15 s after you stop. Let agents back lets them continue.
- **Each agent proves who it is.** Every terminal Tacit starts gets its own credential, so an agent can only use the browsers wired to it. Agents started before this update need their terminal restarted.

### Changed
- Agents keep working in a tile while Tacit is behind other windows or the tile is off screen. Tacit now keeps drawing when covered; minimized still stops.
- Links that open a new tab, and pop-ups such as sign-in windows, now open from a tile's page, as a new tile or a window. Before, they were blocked without a word.
- What an agent reads from a page is marked as the page's words, not instructions.

### Fixed
- An agent can't type into password fields, paste your own clipboard, or upload files from outside the workdesk's folders.
- A key an agent pressed in a page that didn't have the keyboard went to whatever did. An Escape stopped the agent in its own terminal. Keys now go only to a page that has the keyboard; otherwise the agent is told to click in it first.
- Screenshots of Excel Online stopped working after the first few.

## [0.44.16] - 2026-11-26

### Added
- **A drawing request goes on its agent's task.** When an agent working on a task asks to change one of your drawings, the request shows on that task's card (and its page and canvas tile), with Allow once, Always allow and Deny, and the task waits in Needs you until you answer. The request stays with that task even if the agent moves on.
- **The Hub lists what's waiting on you**, under each workdesk: a task's question or approval, a drawing request, an agent waiting. Press a line to go to that workdesk and its card.
- **Activity records drawing requests**: one line each, saying who asked to do what and how it ended. Allowed once or always, denied with your words, allowed but it couldn't be done, or its agent closed first. Show takes you to the drawing.
- **An agent waiting on you with no task gets a card in Needs you.** A chat's question or permission is answered on the card; a terminal's card takes you to its terminal.

### Changed
- **Every number that says something waits on you agrees.** The workdesk menu, the Hub, the left bar, the Tasks row and the dock now all count the cards in Needs you, the workdesk you're on included. A drawing request left on another workdesk counts there too.
- Going to a request on the Tasks board clears a search, folder or reason filter that would hide it.

### Fixed
- An agent waiting on you stopped being counted while its tile was focused or minimized, and an agent that had failed was counted as waiting.

## [0.44.15] - 2026-11-25

### Fixed
- A browser tab keeps its page's address when a frame inside the page moves. Excel Online's hidden sign-in frame replaced it, and the tab then reopened that frame alone after a restart.
- **Check for updates** while an update is downloading shows the download instead of "Couldn't check".
- An update check tries again when the network changes or drops mid-check (as when a VPN or Wi-Fi reconnects); half the checks on one Mac failed this way.
- When Tacit runs from somewhere it can't update itself (the disk image, Downloads), it says to move it to Applications instead of "Couldn't reach the update server".

## [0.44.14] - 2026-11-25

### Changed
- **First run** shows the workdesk you're about to open beside your choices, filling in as you add folders and agents. Folders can be dropped in, show where they are, and stay in reach however many you add. You can choose the manager and which folder the agents open in. The "Who runs this workdesk?" card matches it.
- **The installer window** has Tacit's canvas look, and an Applications folder that shows even when macOS 26 Finder doesn't draw it.

### Fixed
- A tile placed over a diagram covers all of it: the diagram's arrows were drawn over the tile while its boxes were under it.
- Show on an agent's drawing, with the manager's chat full screen, docks the chat and shows the drawing beside it, as in the grid.

## [0.44.13] - 2026-11-25

### Added
- **Agents draw on the canvas**: text, boxes, stickies, sections, arrows, pen strokes, pictures and files, plus flowcharts and tables that Tacit lays out. They can mark up what you drew: a loop round it, a line under it, a note beside it. It lands in free space by the agent, one piece at a time with its named cursor, and your view stays where it is. A card in its chat, or a notice, has Show and Undo.
- **Diagrams that read cleanly**: arrows go round boxes and each other, and are found again when you move a box. A database is drawn with a row for each field. The diagrams real agents sent while trying it are tests.
- **Who may change what**: agents read everything and change each other's drawings; yours they ask about first. It waits in Needs you, in the canvas and the grid alike, with a mark on the agent in Chats, a strip on its terminal (a card in its chat), a small marker on the drawing, and a Mac notification when Tacit isn't in front: you see it as it is and as it would be, and Allow once, Always allow, or Deny with a word. Answered in one place, it goes from all of them. Each drawing can be set to Ask first, Can edit or Only me, and a section covers what's in it. Deleting what isn't an agent's own always asks. A change waits while you're typing. ⌘Z undoes only what you did.

### Fixed
- When 100 canvas requests already wait, an agent is told the next wasn't added; none is dropped. If the saved ones can't be read, they're kept aside and you're told.
- An update whose download fails its check is logged as failed.
- A large canvas no longer runs out of drawing memory after zooming in and back out, which could leave parts of it blank.

## [0.44.12] - 2026-11-25

### Changed
- **The task board looks and works like the chat.** Questions, approvals, stuck agents and finishes are the chat's own cards: number keys, several questions as one stack, "Let Claude decide", Deny with a reason. A chat's permission or question can be answered on its task.
- **A task's page is a conversation**: the brief, what it needs from you, one activity feed, and the message box at the bottom. Empty fields are small + chips. New task is a composer.
- **Task cards** show what kind of work it is, how long, its checks, parts as a bar, and each agent with what it's doing and the tool in its hand. The same on the board and the canvas.
- **Agents can look at the canvas**: what you wrote, drew and sketched, what arrows join, what sections hold, and the files there. They can ask for a picture of it too; your view doesn't move. Any agent, its own workdesk only, and it changes nothing. A pen stroke is said in words too ("loop around Born"), for models that can't see pictures.
- **Bigger text on the canvas**: every size is larger, with 2XL and 3XL, for text and for the words in boxes and stickies. A box or sticky grows to fit what's in it.
- **Agents are told where they are** as they start: your canvas is Tacit's, and there's a tool for it.
- **The browser's header**: round buttons that say when there's nowhere to go, one address pill that reads as the site and opens whole when pressed, search from the address bar, your profile as its initial, and a line while a page loads. Close is in its ⋮ menu. The tile still drags from anywhere in it.

### Fixed
- **Workdesks that couldn't be opened are never saved over.** Tacit opened empty and then saved that over every workdesk. Now nothing is saved until you choose a snapshot or to start empty, and what was saved is kept.
- The number keys answer a question while the canvas is open; they used to pick a drawing tool.
- A chat agent waiting on a permission shows as needing you on its task.
- Opening the board clears the notifications that would cover it.
- A local address (localhost) opens over http and isn't called not secure.
- A browser's profile list and ⋮ menu no longer open over each other, and aren't cut off by the tile.
- A chat agent with a task isn't taken for closed: it has no terminal process, and its task said it failed.
- A task isn't handed to a new agent in a folder that's gone. An agent that isn't running says so in the list.

## [0.44.11] - 2026-11-24

### Changed
- **One task board for the workdesk**: Later, Next, Working, Needs you, Done, across every folder and work with no folder. The column is worked out from what's happening, so a card can't say Working while it waits for you. Board or List, search, folders; What needs you is filtered by why. The Tasks under each folder are gone.
- **A task is the brief, then the record**: description with pictures, Done when, Leave alone, what to start from, what it may do without asking, parts; then who tried, what they asked, what you decided, what changed, and where it landed (committed, pushed).
- **Hand it over**: drop a card on an agent, or start a new one on it. A busy agent offers Queue or Interrupt. You see it delivered, then started; a change to the brief is told to whoever has it.
- **Needs you says what to do**: Decide, Approve first, Allow (in its terminal), Stuck (quiet, out of usage, interrupted, stopped without a report), Check. Several can wait at once, and an answer stays until it arrives.
- **Ending a turn isn't finishing.** Agents report each Done when line; every line is marked Tacit saw, Agent says or Not checked. A clean report goes to Done, otherwise it comes to you with the reason.
- **Notes are stickies**: the first line is the name, a page when opened, and agents wired to one can read and add to it. **Start a task from it** keeps the note.
- **Claude uses the task tools without asking**, as it does memory: reading tasks and what's on the workdesk, reporting, asking you. Handing work to another agent still asks. Your Claude settings aren't touched.
- **One way to pick an agent**: agents that are here as rows with who's free, a new one as a tile. Handing a task over, a folder's +, the grid's + and choosing a manager. Arrow keys work, and nothing is cut off.
- **A column on the board keeps a width its cards can be read at**, and the board scrolls sideways. An empty one gives up its room.
- **An agent can ask for another**: one that isn't the manager asks you on its task, with the words it would send. Go ahead, and Tacit opens the agent or reaches one that's here, wires it and sends them; the answer goes back.
- **The old tasks and notes are gone from the app**, with `tacit pin render`. `tacit task` and `tacit note` are new; `tacit pin` still adds a task.
- **Drawings resize from any side or corner**; Shift keeps the proportions, Option resizes from the middle, and the size shows.
- **Resizing a section** takes in what it now covers and lets go of what's left outside. What a section will hold is ringed as you draw or resize it.
- **A tile opened inside a section joins it**: terminals, tasks, notes, files and browsers.

### Fixed
- Another agent's question no longer wakes a task its terminal once had, and a task you left for later stays there.
- Messages between agents name them as their tiles do.
- A refused manager tool says why: no manager, another one, or the workdesk isn't open.
- `tacit terminal create` run by an agent follows the manager rule and the limit. Hydra's workers and your own shell are as before.
- An agent that ends its turn to wait for another's answer isn't asked whether it finished.
- A task with no Done when lines has a place for the agent to say how it checked, so one that did is no longer sent to you for not saying.
- Stuck shows what the agent said as it stopped.
- A folder's Files list in the navigator is as tall as its files, not a fixed block.
- Two agents of a kind are named apart: Claude Code, Claude Code 2, on their tiles, in the navigator, the grid's tabs and wherever one is picked. A task's brief is no longer a chat's name.
- A turn cut short by opening another workdesk, or by a restart, no longer shows as running when its agent is opened again.
- The grid's open tab shows its whole name beside its close button.
- A Needs you notification says so once.
- Putting a task on the canvas shows it at 100%, with nothing else selected.
- Sections hold browsers, and arrows attach to them. 0.44.10 said so, but browsers were left out.
- A drag that crosses a browser's page no longer loses the mouse to it.
- A task made from a sticky stays in the sticky's section, and a file dropped from the workdesk's own folders joins the one it lands in.
- A copied section no longer moves the original's tiles.
- Undoing a drawing no longer takes a tile out of the section it was put in since.

## [0.44.10] - 2026-11-24

### Changed
- **The workdesk board**: text, stickies, sections, shapes, arrows and pen, from a rail on the right. Each tool's options slide in beside it, and tools go back to Select after one use (Q keeps one). It replaces the drawing panel; your drawings come across.
- **Arrows and sections**: arrows attach to drawings and tiles and follow them. Sections hold drawings and tiles and move as one. Hover a shape for arrows that add a linked copy. A sticky can become a task.
- **Select several things at once**: drag a box, or ⌘ or Shift + click, across drawings, terminals, tasks, notes, files and browsers. Drag any one to move them all; one ⌘Z puts them back. ⌫ deletes the drawings; browsers close only when nothing but browsers is selected.
- **Any file on the canvas**: the File tool (F), paste, or drop. A file from outside is saved in the workdesk's folder under `.tacit/media`, where agents can open it.
- **Zoom and Fit** are at the bottom right.
- **Zoomed out, a tile moves from anywhere on it**, and lines up with its neighbours as it goes.

### Fixed
- A selection box no longer lets go of everything when you release it.

## [0.44.9] - 2026-11-21

### Changed
- **Memory every agent reads**: about you, this workdesk (with the manager's handover), each folder and worktree. Every agent starts with it, whichever CLI, and saves to it as it works. Notes about you, or written after reading the web, wait for your yes.
- **The Memory panel**: notes waiting for you, the handover, this workdesk, about you, and each folder with its count. Outdated notes can be restored; deleting for good asks first.
- **What an agent started with**: a tile's "N notes" chip lists it, and marks notes removed or outdated since. A save in the chat is a card with Edit and Undo.
- **Terminal or Chat on every agent** that has both (Claude, Codex, OpenCode): on its tile, its Grid tab, a right-click, or the manager's ⋯ menu. It stays when you switch Canvas and Grid; mid-turn it waits for the turn to end.
- **The manager panel can show the manager's live terminal**, and its tile says where it is, with Show here.
- **Settings › Agents › New agents start as** Terminal or Chat.
- **The manager's header** keeps full screen; Terminal or Chat and where the chat lives are in its ⋯ menu.
- **Activity is a row in the navigator** again, with the recording control and a red dot while a task records.

### Fixed
- An agent started again (a restart, a reload) no longer fails with "Append system prompt file not found".
- A Codex step that calls several tools shows each one with its own result.

## [0.44.8] - 2026-11-18

### Changed
- **The message box is new**: a squircle with +, a coloured mode pill (Plan teal, Accept edits, Auto amber, Full access red), separate model and effort chips, and the context ring from the start. Stop sits where Send is while the agent works.
- **Questions rise from behind the box.** Several questions come as a stack: answers become receipts you can change, the next ones peek out, a review ends with one Send. Number keys pick; "Let Claude decide" skips one.
- **Approvals**: Allow, Always… (always allow, or switch to Auto), and Deny… with what to do instead, which the agent hears.
- **The list beside the chat is a navigator**: Manager, All tasks, a Canvas ◐ Grid switch, then each folder with its Files, Changes, Tasks, Terminal, chats and worktrees. Folders git tracks are marked; plain ones offer to set up git.
- **The workdesk's name opens every workdesk**, with New workdesk named in place; a new one shows its first step in the list.
- **The manager's sheet is the manager's.** A live chat flies to its tile; All tasks and a finished session open as a page beside it on the canvas, or as tabs in the grid.
- **File tiles**: any file in a workdesk folder can sit on the canvas and in the grid. Video plays muted on hover; text and code edit in place.
- **Browser tiles** show favicons, loading, sound and mute, and a menu with zoom, find, print, open in your browser, downloads and devtools.
- **Resizing tiles is easy**: whole edges and corners grab, at any zoom; Shift keeps the shape.
- **Memory's Activity** reads as a timeline with icons and clickable names.

### Fixed
- A task or note resized from its top or left edge no longer jumps back.

## [0.44.7] - 2026-11-17

### Changed
- **No Sessions button on the left bar**: the list beside the manager's chat replaces it. The chat button shows the amber dot when something needs you.

## [0.44.6] - 2026-11-17

### Changed
- **Chats side by side.** The Manager panel shows a list beside the open chat: the manager, Tasks, then every chat on the workdesk by folder (running, needs you, finished). Click one and it opens on the right while the list stays. Fold the list for just the chat.
- **Agents in terminals can be read and messaged from the panel**, not only from their tile.
- **The Memory panel matches the others**: same glass, no lighter block behind the graph, same header and tabs.

## [0.44.5] - 2026-11-16

### Changed
- **Starting a workdesk is one path.** Add folders, then a card in the middle asks once who runs it: pick an agent, or skip and start agents yourself. No first-task step; picking a manager opens the panel ready to type.
- **No manager · Assign.** A workdesk without a manager shows one control at the bottom. Assign offers agents already running (they keep their chat) or a new one. The Manager panel shows the same list.
- **A late manager catches you up**: taking over a busy workdesk, it says what it sees and what it would do next.
- **The left bar starts workers**, says where, and asks which folder when there's more than one.

## [0.44.4] - 2026-11-16

### Changed
- **No manager yet? Just type.** With nobody in the seat, your first message makes the chosen agent the manager (in the folder you pick) and the chat continues in the panel.
- **Dropdowns are Tacit's own** instead of the system menu, everywhere: ticked choice, arrow keys, Esc.
- **Composer menus** (model, effort, mode) are solid, tick the chosen option, and no longer show two highlighted rows.
- The usage ring beside send shows its percentage.

### Fixed
- **A long question from an agent no longer hides the chat.** Its answers scroll inside it, and the question, Skip and Submit stay in view.

## [0.44.3] - 2026-11-16

### Changed
- **Workdesk overview** cards name agents properly and use the same status chips as Sessions.
- **Sessions a manager started** are titled by their job ("Worker · Lantern launch page") instead of the start of their briefing.

## [0.44.2] - 2026-11-16

### Changed
- **Sessions** starts with what's running as a flat list: each agent or terminal with its icon, where it runs, and one status chip. The folder and branch tree moved into a Folders section below, folded by default, with its actions intact.

## [0.44.1] - 2026-11-16

### Changed
- **Command palette and search** use the app's font, drop the letter tiles beside every row, and show sessions by the name the Sessions list uses with the agent's icon. Palette commands are in sentence case; "Toggle command center" is "Open the Hub".
- **Search inside sessions** shows the words that were said instead of the raw stored line, and leaves out matches in system reminders and tool output.
- **Snapshot history** names each snapshot by when it was taken.

### Fixed
- The Chrome import explanation in Browser profiles wraps instead of running off the edge.
- The session reader no longer shows "manager" next to "Manager session".

## [0.44.0] - 2026-11-16

### Added
- **Start an agent without a manager.** With the seat empty, the Manager panel offers "Start an agent…": type the task, pick the folder and agent, and it starts with that task.
- **Track as task.** One switch turns a note into a task (status, steps, who's on it) and back; turning a task with steps or a status into a note asks first.

### Fixed
- Continuing a past session that changed in the last few minutes asks first, since it may still be running elsewhere.
- First-run setup greys out agents that aren't installed.
- Git History no longer lists Tacit's undo checkpoints as commits with raw JSON messages.

## [0.43.9] - 2026-11-16

### Fixed
- **Answering an agent's question.** In a task that needs you and in the chat, the answers are full-width rows that fit their text; long answers no longer spill out of their buttons. The question reads first, with who's asking above it.
- **Manager panel header.** The tabs sit with the header as one block instead of a second box under a line.
- **Task filters** fit on one row and hide the empty ones; a task's owners are one plain line.

## [0.43.8] - 2026-11-16

### Added
- **A new workdesk shows how to start.** Its name, a card to add a folder (button, drop or shortcut) with the next step spelled out, and one-click chips for folders from your other workdesks. The grid view shows the same. Adding the first folder takes you to choosing who runs the workdesk.
- **Folder bar.** The workdesk view lists every folder as a chip with + to add another; each chip's menu opens a terminal there, opens it in your editor, or removes it from the workdesk.

### Changed
- Removing the manager asks first and says what keeps running (its terminal, its workers, its chat in Sessions).
- Right-click menus match the rest of the app: readable type, a fitted width, hover fills.

## [0.43.7] - 2026-11-16

### Changed
- **One look across panels.** Section labels, rows, chips, switches, tabs and keyboard hints now come from one set of shared parts, sized on one type scale. Text that was too faint to read (dates, counts, empty states, labels) is readable now.
- **Manager panel tabs.** Chat, Sessions and Tasks are labelled tabs, with a dot when one is waiting on you.
- **Sessions.** One row style, one time per row, and a Live chip for the running manager. Message counts are gone: they were guesses from file size and could be off by a hundred times.
- **Memory.** Opens as a list grouped by type, newest first, with search; the graph is one click away. "Worktree" is now "Project".
- **Hub.** One name, agent icons, a Current chip on the workdesk you're in, empty sections as one line, and tips folded away.
- **Settings.** Switches for on/off settings, a menu for the default editor, one title per page, and the version on one line.
- New workdesks are named "Workdesk 2", "Workdesk 3"… instead of "Canvas 2".

### Fixed
- Unsaved-changes and delete confirmations use Tacit's own dialog instead of the system's plain box; deleting a file now says it's permanent.

## [0.43.6] - 2026-11-16

### Fixed
- **Memory shows each memory's type again.** Memories saved in Claude Code's newer format all showed as grey "unknown"; they're now coloured by type (feedback, project, user, reference), and descriptions no longer show stray quotes.

### Changed
- **Panels stay readable over any wallpaper.** The Hub, Manager, Memory and the other floating panels, the rail and the pill share one glass that darkens the picture behind it, so text keeps its contrast even over the brightest part of a photo. The picture still shows through as colour and blur.

## [0.43.5] - 2026-11-16

### Changed
- **Workdesks are called workdesks.** New canvas, Canvases, Manage canvases and Switch to canvas now say workdesk, as do the Hub, the command palette, shortcuts, search and onboarding. "Canvas" now only means the canvas view, next to grid.
- **Pins are called tasks.** The Hub's Pinned section is Tasks, and the drawer, empty states, tips and messages say task. Chinese follows (工作台, 任务).

### Fixed
- Deleting a workdesk no longer says its terminals will be "removed from this workdesk".

## [0.43.4] - 2026-11-14

### Fixed
- **Opening a past session no longer freezes Tacit.** Opening a session from Sessions in its own tab could leave the window stuck at "Opening the session…" with the app unresponsive, whatever the session's size. Sessions now open normally.

## [0.43.3] - 2026-11-10

### Fixed
- **In the grid, what you add opens.** Adding an agent, terminal, browser, task or note from the left rail or All nodes put its tab in the strip but left you on the tab you were on. The new tab now opens in front, as it already did from the grid's own +.

## [0.43.2] - 2026-11-09

### Fixed
- **A check that can't reach GitHub no longer shows "Update error".** The check Tacit runs every half hour put an error on the rail whenever GitHub couldn't be reached, such as during GitHub's own outages, and the dialog showed the raw "HTTP 504 from …" message. Now it's only logged. A check you start yourself says it couldn't reach the update server, with Retry. A failed download of a real update still shows as an error.

## [0.43.1] - 2026-11-09

### Added
- **Name a canvas as you make it.** New canvas asks for a name, with the next "Canvas N" already filled in and selected: type a name, or press Enter to keep it. Esc makes nothing. The suggested name skips a number that's taken instead of making "Canvas 6 2".
- **Rename a canvas from the Hub.** Each canvas in the Hub's list has a pencil to rename it, and Manage canvases shows even when you have only one.

### Fixed
- **Check for Updates says what it found.** On a slow connection the check could sit at "Checking…" for minutes, and when there was nothing newer the dialog went blank. A check now gives up after 20 seconds, and the dialog says it's looking, that you're on the latest version (and which one is installed), or that it couldn't reach the update server, with Retry. Settings shows the same.
- **⌘⇧N is labelled where it works.** It opens the list of canvases, but the Hub showed it next to New canvas; it's now next to Manage canvases.

## [0.43.0] - 2026-11-08

### Added
- **Undo an agent's turn.** Tacit saves a checkpoint of the folder as each turn starts and ends, without touching your branches, staging area or stash. Undo last turn, on the tile and in the workdesk, puts the files back to how they were before it, after a sheet that lists what will change and warns when another agent works in the same folder; Redo puts them forward again. Turn history goes back to before any earlier turn. The agent's message box gets a note saying what you undid. Undo needs the folder to be a git repo; one that isn't says so.
- **Notifications when an agent needs you.** A system notification when an agent waits for your approval or an answer, when a turn you gave it finishes, when it stops with an error, and when a task needs you. With Tacit in front you get a toast instead, unless you're already looking at that agent or task, and clicking either one opens it. The dock icon counts what's waiting on you. Agents a manager started stay quiet when they finish, unless you typed to them yourself; Settings › Features has the switches.
- **Open in your editor.** Right-click a file in the diff (it opens at the first changed line), an agent tile (its folder), a worktree or project in Sessions, or anything in the Files panel, and choose Open in VS Code, Cursor, Zed, Windsurf, Antigravity IDE, a JetBrains IDE or Xcode, whichever you have. Pick the default in Settings › General. Only files and folders in your open projects can be opened.
- **Agents started for you ask before skipping approvals.** The first time the manager or Hydra starts an agent without approvals in a project, Tacit asks whether agents started for you there may do that, and remembers the answer; the tile's menu changes it later. A tile running without approvals says "No approvals".

### Fixed
- **An agent waiting on you shows as waiting at once.** Codex asking to run a command, and Claude asking you a question, now mark the agent as waiting straight away. Codex used to show it only after five minutes.
- **A finished turn is reported once.** A tool call Tacit read from the session after the turn had ended started the turn again, so it finished twice.
- **The manager pill shows this workdesk's task.** It could show the task another workdesk's manager was working on.
- **A worker's approval setting survives its first moments.** A new Claude session's file doesn't record its approval mode yet, and Tacit read that as "approvals on", clearing the setting the worker was launched with. Newer Claude versions' way of recording the mode is read too.

## [0.42.0] - 2026-10-30

### Added
- **A wallpaper for the canvas, with its own look.** Settings › Appearance takes a picture from your computer and shows a preview with dim, blur, a fade from the bottom (behind the chat and the pill), and the grid's dots on or off. It replaces the canvas opacity setting, which made the Mac window see-through to the desktop; the window is opaque again.
- **A chat starts in the mode you last picked.** The permission mode you choose for an agent's chats is kept for its next chat and after a restart. Plan, and Codex's Full access, are never carried over.
- **Switch to Auto from an approval.** When an agent asks to use a tool and has an Auto mode, the card offers Switch to Auto: it allows this one and lets the agent decide what's safe from then on.
- **Other workdesks' waiting tasks show in the Hub.** Each workdesk in the Hub shows how many tasks are waiting on you there, and the Hub button, now at the top of the rail, gets the amber dot.

### Changed
- **Always allow on a Tacit tool sticks.** It's written to the folder's settings, so later chats there don't ask again.
- **Message boxes grow with what you type** before they scroll, and the model menu shows whose models it lists.
- **Context recording's controls moved to the top of Activity.** The record button beside the pill and in the chat box was almost never used.

### Fixed
- **A workdesk shows only its own tasks and notes.** The grid, the canvas and the Needs you badges showed tasks and notes from every folder opened in other workdesks, so a new workdesk with an empty folder showed other work.

## [0.41.0] - 2026-10-29

### Fixed
- **A failed file write or a failed update installer no longer crashes Tacit.** Copying an agent's transcript into the record, downloading an update, and starting the update's installer could each fail in a way nothing listened for, which takes the whole app down. Each is now reported where those failures already go: a warning for a transcript copy, and the updater's error for an update. A wait on a file that had failed no longer hangs.
- **A Hydra worker that hadn't started yet gets its task after a restart.** A worker still at a question when Tacit restarted (such as "trust this folder?") came back without its task, sitting at an empty prompt, because its task counted as sent. A Claude or Codex worker with no session never got it, so it is sent again.
- **Hydra's roles ship with the app.** The installed Hydra knew no roles at all (dev, reviewer, qa, designer, janitor, lead), so dispatching with a role couldn't work, and a hand-off over a wire with a role went without it. The role files now ship with Hydra, and the app reads the same copy. If a wire's role can't be loaded, the agent handing off is told.
- **OpenCode's finished turns are noticed.** Tacit watched OpenCode's database file, which OpenCode only rewrites now and then; its work goes to a second file first. So a rule on OpenCode's replies, or a reply wire to a chat or note, never ran. Both files are checked now, every few seconds.
- **The manager can't wire a node that isn't there.** Asked to connect a node by an id that isn't on the canvas, it made a wire to nothing and told the other end it had been wired to a shell. Now it's refused, with a pointer to list_nodes.
- **An agent that ends two turns with the same words passes on both.** A reply was skipped when it matched the one before, so asking an agent to count to 5 twice sent "5" to the chat, note or agent it was wired to only the first time. Replies are now told apart by the turn they end (Claude and Codex record one); Kimi and Wuu, which don't, still pass a repeated answer once.
- **An agent's answer to a question arrives once.** When Claude asked Codex something over a wire that also had the rule "when Codex finishes a turn, send its reply to Claude", the answer came back and the rule then sent the same text again. The rule now skips a turn that already went back as an answer, without asking about it.
- **A browser obeys the wire you drew.** Any wire touching a browser let the agent at the other end drive it, even one pointing from the page to the agent or one marked "relates to". Now only the agent a wire runs from (or either end of a two-way wire) can use the page, a plain link gives it nothing, and a read-only wire allows reading and refuses navigating, clicking and scripts. Tacit checks this on every call, not only in the agent's tools. Wires drawn from a browser to an agent before this, whose only effect was letting the agent drive the page, are turned round when the workdesk opens so they keep working.
- **An agent can send to what you wire it to.** Asked to send `ls` to the terminal it was wired to, Claude reached for the manager's tool, was refused, and had no way to see which terminal the wire went to. Agents now have `send_to_connected`, open to any agent because the wire is the permission: a wired agent gets the message as a prompt saying who it's from, a wired shell runs it as a command, and a wired note has it added. An agent's list of nodes now marks itself and says which way each node is wired to it. A wire runs from where you start dragging to where you drop it; a wire an agent started to a worker runs both ways. A shell no longer gets `[Event: …]` typed in front of the command it was sent.
- **Switching an agent between Terminal and Chat keeps its conversation.** A Claude or Codex you had just talked to in its terminal opened in Chat as a new, empty conversation, and coming back to Terminal could drop what was said in Chat. Chat now picks up the session the terminal is on, and the terminal the one the chat went on in. Coming back from Chat no longer leaves "Claude exited with code 143" in the chat: that was Tacit stopping it, not a failure. An agent's chat no longer tells you to "ask the manager" when it isn't the manager.
- **A Claude or Codex you haven't answered yet no longer warns "Session capture timeout".** Codex starts its session when it's sent its first message, and Claude in a folder it doesn't trust yet starts only once you answer its safety question, but Tacit gave them 40 seconds from launch (less for one started from a terminal), so each one left waiting that long warned, again after every restart. Tacit now starts counting when you press Enter. OpenCode already waited for its first message. When Codex's hook doesn't report the session, Tacit's own search now finds the one this Codex started: it used to pass over that session and could link one belonging to another Codex in the same folder.
- **An agent or terminal added from the grid shows in its tab.** The tab opened blank: it showed the new terminal, then its tile on the canvas took it back as it appeared. The tab now keeps it until you leave the tab, whichever agent it is.
- **A folder that isn't a git repo no longer shows a made-up branch.** It was called "main" when added and "(unknown)" after the next refresh, in Sessions, the manager chat's header and on the canvas, whichever agent ran there. It now shows the folder alone: its sessions sit right under it in Sessions, and its + opens a terminal, since a folder without git can't have worktrees.
- **Opening a large folder that isn't a git repository no longer freezes the app.** Adding your home folder as a project froze Tacit for minutes, even with the side panel closed: the Files panel listed every file under it (about a million), again after every change, and macOS asked for access to folders like Contacts and Calendars along the way. Such a folder now loads in the Files panel a folder at a time, as you open it, and only the open folders are watched; one macOS doesn't let Tacit read is marked instead of shown empty. Search is off for such a folder, since it could only cover the folders already open. Git projects keep their whole tree, and one with more than 50,000 files loads the same way. A change in one project no longer re-lists the others, and nothing is listed until Files is showing.
- **When macOS can't watch any more folders, Tacit keeps running.** A watch that failed crashed the app, with one error dialog for each of several watches. Now each logs why; a session's end is then found by checking every 30 seconds, terminal activity on the regular poll, and new Chrome logins on the next sync.
- **The side panel always shows a project from the workdesk you're on, and says which.** Files, Diff, Git and Memory showed the focused project, so clicking empty canvas or reopening the app could leave them blank, or showing another workdesk's folder with nothing saying so. Each workdesk now remembers the project its panel shows, through switching and restarts; clicking a terminal or a project in the sessions list changes it, clicking empty canvas doesn't. A header names the project and its folder, with a switcher when the workdesk has several; with none chosen yet the panel asks, and an empty workdesk offers Add a folder. On a folder that isn't a git repository, Diff says so instead of "No changes".
- **OpenCode 2 terminals get Tacit's workspace tools again.** OpenCode 2 runs its sessions on one background service, started once with its own settings, so the tools a terminal was given never reached it and OpenCode agents couldn't spawn terminals, wait on nodes or use tasks. Tacit now opens OpenCode 2 with a server of its own (`--standalone`), in its terminals and in `opencode` or `opencode run` typed in a shell. Other `opencode` commands, like `opencode models`, run without the tools, even when an agent runs them from its terminal: with no background service running they start one, which would otherwise keep that terminal's tools for every session after. OpenCode 1, which has no such option, is launched as before, and the manager chat already had the tools.
- **The Files panel says when it stops updating by itself.** If a folder can't be watched, or Tacit is already watching as many folders as it allows (1,000), a note above the tree says so, with a Refresh that watches again. A watch that stopped used to re-list every open folder at once and then go quiet without saying.

### Changed
- **Hydra workers don't stop at "trust this folder?" in a repo you trust.** Every Hydra workbench is a new folder, and Claude and Codex ask about each new folder, so each worker sat at that question out of sight. When the agent already trusts the repo, Tacit now marks the workbench folder inside it as trusted for that agent before the worker starts (in `~/.claude.json` or `~/.codex/config.toml`; Claude's entry copies the repo's settings, not its history). A folder you said no to is left alone. Elsewhere the agent still asks.
- **A Hydra worker that is waiting for you says so.** Its wire reads "dev · needs you" (and a notice says which worker) when it is asking something in its terminal, a permission or a question before it can start, instead of "working". A worker's role and status also stay on its wire after a restart.
- **A wire with a role says so, and how the work along it is going.** A wire that gives the agent at its end a role (dev, reviewer, qa, designer, janitor) shows the role on its label, and a tracked hand-off along it shows "reviewer · working", then "done", "stuck" or "error", as a Hydra worker's wire does. A tracked hand-off without a role shows "hand-off · working".
- **OpenCode answers questions and runs rules like Claude and Codex.** An agent can ask OpenCode something over a wire and get the answer back; OpenCode's finished turns run rules on its wires and reach the chats and notes it's wired to. Its replies are read from OpenCode's own database.
- **What wires are waiting on survives a restart.** Messages waiting for a busy agent, questions waiting for an answer and tracked hand-offs waiting for a result are kept on disk (readable only by you) and come back when Tacit starts or the window reloads. An agent that has just restarted may be showing an update menu, so what was kept for it waits, marked "kept" on its ✉ badge, until it has had a turn, or you click Deliver now. A question that was being answered when the app closed was interrupted with its agent; the asker is told and can ask again. An agent with a tracked hand-off still open is reminded where its task sheet is.
- **Hydra on the wires.** A wire between two agents has a role for the far end (dev, reviewer, qa, designer, janitor) and a switch for tracking hand-offs: Off, Auto or Always. A tracked hand-off gives the receiver a task sheet (with its role's guidance) and asks for a report and a Hydra `result.json`; the outcome (completed, stuck with a reason, or error) comes back to the sender with the start of the report, and a stuck or failed one is shown to you too. On Auto, a hand-off is tracked when it changes code, the wire gives a role, or a typed result is asked for. A Hydra worker's wire now says its role and how it's going ("reviewer · working", "reviewer · done").
- **Rules on wires: when this happens, send that.** A wire's panel lists the rules it can have and adds them in one click: when an agent finishes a turn, send its reply to the agent at the other end (or log it in a task); when a page logs a console error, tell the agent wired to it. The first time a rule wants to run it asks, showing what it would send: Run once, Always, or Skip. A rule runs at most 20 times an hour, and automatic messages stop after 4 hops in a row, so two agents can't keep answering each other; you're told when either limit stops one. Rules are recorded with the wire, and an agent knows a message came from a rule.
- **An agent can ask another agent and get the answer back.** Wired to another agent, an agent now has `ask`: the question is typed in (after the other's current turn, if it's busy), and when the turn it starts ends, its final reply comes back into the asker as a new message labelled as the answer, so you no longer carry answers between agents. `hand_off` passes work on with a note that the sender has stopped and it's the receiver's to finish. OpenCode can be asked, but doesn't let Tacit read its answer, so the asker is told it won't come back by itself. A shell can't ask, since an answer typed into it would run as a command.
- **Wires end on notes and tasks, and a task keeps a log.** You can now drop a wire you're dragging onto a note or a task. An agent wired to a task logs what it did with `send_to_connected`: each message becomes a done step, written as that agent, in the task's history.
- **A note can be standing context for an agent.** A wire from a note or task to an agent has Send by hand or Reread. Reread sends the note to the agent at once, labelled as standing context to follow, and again whenever you change the note.
- **A message to a busy agent waits for its turn to end.** A message sent along a wire used to be typed into the agent at once, landing in the middle of whatever it was doing. Now an agent that is mid-turn, or waiting on your answer, gets it when the turn ends, one message per turn and in order; the sender is told it's waiting. A badge on the agent says how many are waiting and shows their first words; click it to deliver them now or throw them away. If an agent's state can't be read (OpenCode doesn't report its turns), messages go straight in as before.
- **Send what a page or a note holds along its wire.** A wire's panel has Send now: from a browser, the page's text, what's selected on it, or its address; from a note or a task, its text. It goes to the agent at the other end (labelled with where it came from; a page's text is marked as page content, so instructions written on a page aren't taken as yours), into a note, or, for an address, opens in a browser at the other end. A shell is never sent a page's or a note's text, since it would run it.
- **Wires are smooth curves that show where things go.** A wire leaves one node's side and arrives square on the other's, with an arrow where messages arrive (both ends on a two-way wire, and a ⇄ on its label) instead of a right-angled line with sharp corners. Connector dots appear only on the node under the pointer, not four rings on every node. While you drag a new wire, only the node you'd connect to lights up and the wire snaps to it. Each message sent along a wire travels it as a dot, with its first words beside the node it reaches; a failed one turns red. Clicking a wire or its label opens its menu: which way it runs, what it means, Turn round and Both ways between two terminals, and its last five messages.
- **What a wire does now comes from what's at its ends.** Each kind of node (agent, shell, browser, note, task) says what it lets a wired node do, so a wire between any two works the same way and a new kind of node will need no new wire types. Clicking a wire opens its panel, which says in words what each end can do ("Claude can read and drive localhost"), and has the few things you decide: what the wire is for (shown on the wire and told to the agent), Live or Just a link, Can drive or Read only for a browser, Turn round, Both ways between two agents or shells, and passing each finished reply into a page's chat or a note. The label on a wire says what it does ("drives", "messages", "adds to") or the purpose you wrote. Drawing a wire from an agent to a note no longer adds every reply to the note until you turn that on; wires drawn before keep doing it. An agent hears about every wire that gives it something, not only browsers: what's at the other end, what the wire is for and which tool reaches it. `list_nodes` shows an agent what it's wired to, with each wire's purpose and what it can do there; `all: true`, or being the workdesk manager, lists the whole canvas.
- **The grid's tabs tell agents apart.** An agent's tab shows the name you gave it, else the first thing it was asked, instead of "claude" or "codex" for every one; the full text is in its tooltip. One not asked anything yet, and the manager, still go by the agent. The close button no longer keeps a space in every tab: as in Chrome, it shows over the end of the name, which fades under it, on the open tab and the one under the pointer.
- **The grid is tabs, with the overview as the first one.** The row of All, Agents, Terminals, Browsers, Tasks and Notes is gone. The tab bar is always there: + to add, then a grid icon with the number of nodes, which shows every node in its section as All did, then a tab for each node. Switching keeps you on the same node: the agent, terminal, browser, task or note you're on in the canvas opens as the grid's tab, and the tab open in the grid is the node you're on back in the canvas, in view. With nothing chosen in the canvas the grid opens on the overview, and from the overview the canvas opens with nothing chosen. Using a browser's page or address bar, or pressing a task or note, now counts as being on it, as clicking a terminal does; a task or note you're on is outlined, as a browser is. The view button, its shortcut and the command palette all switch this way.
- **Sessions is back on the left bar**, between the manager chat and the code panel, as well as in the chat's header. It opens the list of what's on the workdesk, what needs you and past sessions, where you add a folder or a session; the amber dot for sessions that need you moved onto it.
- **Setting up agent instructions asks first, per project, and works without git.** The "Hydra not set up" pill over the canvas is replaced by a prompt in the side panel for the project it shows, naming the files it changes and whether git tracks them, with Enable, Not now and Don't ask here, remembered per project. Folders that aren't git repositories are offered Tasks and Notes; multi-agent workflows, which need git, are added only in a repository. Older versions added the multi-agent section to folders without git too; updating such a folder takes it out, and the prompt says so first. Your home folder is never offered, since every agent started under it would read the instructions. Checking a project no longer rewrites its files: out-of-date instructions are offered as an Update.
- **One copy of the instructions, read by every agent.** Tacit's text goes in `AGENTS.md`, which Codex, OpenCode, Antigravity and Claude Code read; `CLAUDE.md` gets one line, `@AGENTS.md`, because Claude Code ignores `AGENTS.md` whenever a `CLAUDE.md` is in the folder or above it. Projects set up with the text in both files move to this layout when updated. `hydra init-repo` writes the same layout.

## [0.40.0] - 2026-10-22

### Added
- **The workdesk manager runs in a chat** docked on the left, for Claude, Codex and OpenCode: tool calls fold into one line, and the agent's questions, plan approvals and permission requests are answered right in the thread. Model, effort and mode sit in the composer, with files attached to a message, a queue, steering, a context meter and the usage limit. The chat can also pop out, float or go full screen.
- **Past sessions** live in the chat's History. One reads like a chat, and continues as its own chat or in its terminal.
- **Tasks and notes** replace pins: statuses, steps, who's on it, and a Needs you state for decisions only you can make. They appear in the chat, on the canvas and in the grid.
- **The workdesk grid**: every node at a glance, filtered by kind, and any node, session or file opened full size in tabs. Canvas and Grid share one toggle.
- **The record**: what each agent did, grouped into named contexts you can start, stop and follow. It notes where pasted text came from and who wrote each shared note, and masks one-time codes, passwords and keys before anything is kept. `tacit record export` reads it outside the app.
- **Agents get Tacit's workspace tools**: Codex, OpenCode and Antigravity, alongside Claude. Settings detects which agent CLIs are installed. A manager can send prompts to nodes, wait on them and close what it started.
- **Sync from Chrome**: imported browser profiles copy your Chrome logins again, from a button in a browser node's header, when Tacit starts, when the Mac wakes and every 6 hours, and within about 30 seconds of a new sign-in in Chrome. A sign-in a node can't do opens in the Chrome profile it came from.

### Changed
- The left bar holds the dock, Files / Diff / Git as one code button, Memory, and zoom, Fit, Focus and Canvas/Grid above Settings. The old left panel is gone.
- In full screen, Tacit uses the whole height; the title strip is only kept when windowed.
- Browser nodes present themselves to sites as Chrome.

### Fixed
- Quitting or restarting with terminals open no longer ends in a crash dialog.
- A past session always opens, with the chat widened or a side panel open; narrow, its turns fold behind a button.
- Imported profiles no longer fall back to Google's sign-in after a few days: Google's own session checks now stay in the node.
- A terminal starts at its tile's size and resizes once a drag settles, so agents don't redraw on every pixel.
- No startup errors: fonts load as bytes and the terminal engine's WebAssembly is allowed.
- Opening a long past session no longer freezes the app.

## [0.39.17] - 2026-09-06

### Fixed
- **Onboarding**: a dialog rather than a takeover, and a left bar that isn't clipped.

## [0.39.16] - 2026-09-06

### Changed
- **Onboarding** shows over the canvas with the workspace visible.

### Fixed
- **Updates**: the window asks for the updater's state instead of relying on catching its events.

## [0.39.15] - 2026-09-06

### Changed
- **Onboarding** is a short sequence of dialogs, and a failed update says why it failed.

## [0.39.14] - 2026-09-05

### Added
- **Onboarding**: three steps, chosen from what the workspace already has.
- **The disk image** says to drag Tacit to Applications.

## [0.39.13] - 2026-08-26

### Fixed
- **Chrome login import completion**: host-only and `__Host-` authentication cookies retain their exact Chrome scope instead of being broadened or rejected. Re-imports remove the malformed 0.39.12 equivalent first, browser nodes are recreated against the updated identity partition, and import progress/results remain visible above the profile list.

## [0.39.12] - 2026-08-26

### Added
- **One-time Chrome session import**: Browser identities now discover local Chrome profiles and can import their signed-in website sessions into Tacit's private, persistent identity storage. Chrome remains untouched, cookie values never enter the renderer or logs, and existing browser nodes refresh after a successful import.

### Changed
- **Extension pairing is optional**: the per-tab connected-browser extension now sits behind an optional live-tab disclosure instead of being the primary browser onboarding path.

## [0.39.11] - 2026-08-26

### Fixed
- **Connected-browser pairing no longer gets stuck on a stale code**: first-time pairing now allows 15 minutes and shows a visible countdown plus an always-available fresh-code action when a code expires or has already been used.

## [0.39.10] - 2026-06-01

### Fixed
- **Legacy Computer Use cleanup no longer removes user-managed Codex MCPs**: Codex `computer-use` MCP entries are now removed only when they contain Tacit legacy signatures, preserving custom or third-party MCP servers that use the same generic name.

## [0.39.9] - 2026-05-31

### Changed
- **Tacit no longer ships its own Computer Use stack**: removed the unfinished helper, MCP server, settings page, CLI commands, launch injection, and packaging path so Codex sessions use the bundled OpenAI Computer Use plugin instead.

### Fixed
- **Legacy Computer Use MCP entries are cleaned up on skill install**: Tacit now removes stale Claude and Codex MCP registrations from older builds, including orphaned Codex TOML `args` / `env` lines that could keep pointing agents at the retired Tacit server.

## [0.39.8] - 2026-05-18

### Fixed
- **Unicode paths stay readable in Git-backed views**: the file tree and Git diff now parse `git ls-files` output as NUL-separated records, so Chinese and other non-ASCII filenames render as real paths instead of escaped octal strings.
- **File tree refresh prunes stale empty directories**: after tracked or ignored paths disappear, the file tree now removes empty ancestor folders that no longer exist in the refreshed path snapshot.

## [0.39.7] - 2026-05-10

### Added
- **Pins can render rich HTML**: pin bodies now accept full HTML documents in addition to Markdown, preserving local attachments for embedded media while keeping preview/render surfaces sandboxed.
- **Pin screenshots for visual agents**: `tacit pin render <id> --json` renders a pin's Markdown or HTML body to a stable PNG under `.tacit/pin-renders/`, so agents with image-reading capability can inspect visual pins directly from the generated file path.
- **Independent pin HTML preview window**: pin details now expose an `Open preview` / `独立预览` action that opens rich pin content in a resizable 1280×900 standalone window for human inspection.

### Changed
- **Pin render cache is cleaned during rendering**: stale render snapshots and orphaned pin render directories are pruned opportunistically when a new pin render is requested.
- **Agent pin instructions mention visual rendering**: injected pin guidance now teaches agents when to call `tacit pin render <id> --json` and how to use the returned image path.

### Fixed
- **Codex hook trust registration is documented and generated**: generated Codex hook setup now records the trusted command pattern and documents the registration behavior for future agents.

## [0.39.6] - 2026-05-08

### Added
- **Worktree label grid columns**: settings now let you choose how many terminal tiles are placed per row when a worktree label gathers its terminals.

### Fixed
- **Codex hooks feature flag migration**: Codex hook setup now preserves compatibility with both current and legacy feature flag names.

## [0.39.5] - 2026-05-01

### Added
- **Usage dashboard period views**: the usage overlay now supports richer period views with range trends, quota status, and cloud usage included alongside local usage.

### Changed
- **Usage dashboard readability**: metric labels, quota rows, trend captions, and supporting text now use stronger contrast, with more vertical spacing between cards and clearer billion-token formatting.
- **Usage dashboard layout rhythm**: the overview cards, quota panel, heatmap, and trend sections have been tightened for responsive grouping while keeping the panel easier to scan.

### Fixed
- **Codex reasoning tokens are counted correctly**: Codex usage now includes reasoning token accounting in totals and display rows.
- **Usage heatmap labels stay on one line**: active month labels no longer wrap into two lines.

## [0.39.4] - 2026-05-01

### Added
- **Stashed terminals can be previewed and controlled without restoring them**: hover a stashed terminal in the left panel to open a live xterm preview, inspect running output, type directly into the terminal, and select/copy text while keeping it off the canvas.

### Changed
- **macOS keeps Tacit running after the last window closes**: closing the final window now keeps the app alive in the Dock/menu bar, matching standard macOS app behavior.

### Fixed
- **Force branch deletion requires confirmation**: destructive branch deletion from the Git panel now goes through an explicit confirmation step.

## [0.39.3] - 2026-04-30

### Fixed
- **Git history graph colors are restored**: the right-panel commit graph now uses a dedicated graph palette, so topology lines, branch markers, selected nodes, and ref badges stay readable after the neutral theme update.
- **Usage dashboard visualizations are colored again**: the `Cmd+Shift+U` usage overlay now uses a dedicated usage palette for hourly bars, monthly trends, heatmaps, quotas, device rows, and insight progress instead of inheriting the neutral app accent.
- **Git history can be resized from the changes pane**: the Git panel now has a draggable split between Changes and History, matching the adjustable history panes in Cursor and VS Code while preserving a minimum visible history area.

## [0.39.2] - 2026-04-30

### Changed
- **Left panel hierarchy is easier to scan**: the project / worktree / terminal tree uses a quieter visual hierarchy and more consistent row rhythm across sessions and history surfaces.
- **File tree keeps more context visible**: gitignored files now render dimmed instead of disappearing, and file-tree state is preserved across tab changes, panel collapse, and worktree switches.

### Fixed
- **OpenCode terminals now report real lifecycle state**: OpenCode sessions are discovered from the current database without binding stale same-directory sessions, `tool-calls` steps stay active instead of being treated as full turn completion, and the first user prompt is pushed through telemetry so left-panel titles update.
- **Pin dispatch keeps dropped pins as context**: dropped pins remain available as conversation context when dispatching work, instead of disappearing from the handoff.
- **Workspace save and external URL handling is stricter**: Electron now restricts external URL opens and workspace save paths to the intended surfaces.
- **Diagnostics logs rotate predictably**: renderer diagnostics log rotation is covered and kept within the expected behavior.
- **Terminal resize and drag-scroll hit areas are stable**: resize handles stay outside terminal content, and terminal selection drag-scroll keeps its scale guard.
- **Light theme terminal colors remain readable**: the xterm light grayscale hierarchy stays visible across CLI roles.

## [0.39.1] - 2026-04-29

### Fixed
- **Long-running tool calls no longer false-trigger waiting-for-input attention**: the PreToolUse fallback timers now align with Codex's stream idle timeout, so long tests, builds, and large edits stop producing premature red "awaiting input" signals.
- **Light theme terminal colors are readable again**: the xterm light palette now uses darker ANSI colors where needed, and the `OpenCode` terminal type badge now uses a theme-aware accent with sufficient contrast in both themes.

## [0.39.0] - 2026-04-29

### Added
- **In-terminal find (`Cmd+F`)**: Claude, Codex, and shell terminals now expose an inline find bar with next/previous navigation, case-sensitive / whole-word / regex toggles, live match counts, and focus hand-off from the terminal into the search input.

### Changed
- **Select mode no longer starts drags from text selection**: selecting text inside a terminal no longer hands off into tile dragging, and select mode no longer drags annotations. This removes an interaction conflict that made ordinary selection feel unsafe.

### Fixed
- **Headless workflow + remote CLI compatibility**: the headless workflow layer now correctly bridges the current Hydra workbench/dispatch API back onto the legacy workflow/node HTTP and CLI contract, so init / dispatch / watch / approve / reset / cleanup work again in server mode.
- **Telemetry keeps exit-state evidence**: terminal telemetry now preserves the final exit snapshot and contract status after detach, instead of dropping the useful terminal-ended state too early.
- **Dialog focus and localization regressions**: confirm dialogs now move focus inside the modal reliably, and user-facing / accessibility copy that leaked hardcoded English has been localized again.
- **Release-gate regressions**: canvas entity-anchored annotations resolve against the current project/worktree positions again, `syncWorktrees` no longer emits a synthetic update on true no-op scans, and stale release tests/docs were brought back in line with the current terminal-level canvas and Pin instruction model.

## [0.38.4] - 2026-04-28

### Changed
- **Pin capture guidance is now issue-like**: the injected agent instructions now tell agents to record high-density pins with Background, Observed / Request, Expected / Goal, Evidence / References, Next action, Why pinned, and Unknowns when the item is more than a lightweight memo. Thin context should be resolved by cheap local inspection or a concise user question before recording.
- **Bottom toolbar no longer shows the canvas tool picker**: removed the Move / Hand dropdown from the bottom toolbar while keeping keyboard-driven canvas navigation.

### Fixed
- **Literal `\n` leaked into pin detail views**: pin bodies now normalize agent-style escaped line breaks at the store boundary while preserving single literal newline-escape mentions.
- **Terminal cursor stayed as a grab hand in default hand mode**: the canvas still defaults to Hand, but terminal tiles opt out of the inherited pan cursor and xterm text areas keep the text-selection cursor.
- **Terminal tile window controls were hidden until hover**: minimize and close controls now stay visible while hover-only state marks still use the existing reveal behavior.

## [0.38.3] - 2026-04-27

### Fixed
- **Right-click menu in file tree did nothing**: every menu action (Reveal in Finder, Rename, New File, New Folder, Delete, Copy Path) opened the menu but the click never ran. The `@pierre/trees` library has a document-level `mousedown` capture handler that closes the menu when the click target isn't inside the file-tree host or a container the library recognizes. Our menu portals to `document.body` for styling reasons (Tailwind doesn't reach into the shadow DOM), so the library treated every menu click as outside-the-menu — mousedown closed it, the menu unmounted, and the button's click never fired. Fixed by wrapping the portaled menu in a div carrying `data-file-tree-context-menu-root="true"`, the marker the library's `isEventInContextMenu` check looks for.
- **Drag-from-file-tree-to-terminal**: the @pierre/trees migration left the `dragstart` listener on a `useRef`-based container that was null on the first commit (loading skeleton). The effect ran once with a null ref, bailed, and never re-attached when the tree finally mounted. Switched to a state-based ref so the effect re-runs when the container actually appears, restoring file-to-terminal drag.
- **Clicking the file tree could open files mid-drag**: opening files via the library's `onSelectionChange` meant drag-start (which auto-selects), keyboard navigation, and programmatic API calls all triggered the editor. Replaced with a dedicated click listener on the container scoped to `data-item-type="file"`.
- **"New File" / "New Folder" inside a directory created the wrong path**: the library uses canonical paths with a trailing slash for folders (`src/`), so the temp path was `src//__pierre_new_…` and downstream `fs.mkdir` / `fs.createFile` saw an invalid relative path. Strip the trailing slash before building child paths. Same fix flowed into Delete / Copy Path / Reveal so they no longer paste paths with a stray slash.
- **Rename input fought the row button for focus**: `context.close()` defaults to `restoreFocus: true`, which synchronously focuses the row button right before `startRenaming` mounts the input. Pass `{ restoreFocus: false }` for the rename and create paths.
- **Empty-area right-click had no menu**: the hand-rolled tree showed New File / Folder / Reveal / Copy Path on right-click below the rows; the library only handles row right-clicks, so the menu disappeared after the rewrite. Restored a worktree-rooted menu when contextmenu reaches the container with `defaultPrevented` still false. Skips text inputs so the search box keeps its OS clipboard menu.

### Docs
- **README hero**: swapped the single dark mock for two new screenshots — the wide multi-terminal canvas and the Hub knowledge-graph view. Same change in the Chinese README.

## [0.38.2] - 2026-04-27

### Added
- **Markdown sanitization**: rendered markdown (session replay, agent bubbles, etc.) now passes through DOMPurify before insertion via `dangerouslySetInnerHTML`. Defense-in-depth against any future provider that ships HTML in message text.
- **Copy buttons in session replay**: every user prompt and assistant text row gets a muted copy icon at the bottom-right (brightens on hover, swaps to ✓ for 1.2s on success). Source is `TimelineEvent.textPreview`, capped at 16 KB by the scanner — covers the 95th-percentile message.
- **Zustand setState-loop debug middleware** (`wrapSetState`): traces high-frequency setState calls during dev so future "max update depth" regressions surface as a counter instead of a crash.

### Changed
- **Session replay footer**: removed the progress bar. The highlighted-row indicator already shows position, and the bar crowded the footer. Play/pause/seek controls stay for keyboard stepping.

### Fixed
- **Title input dragged the whole tile**: clicking-and-dragging inside the custom-title input was moving the node instead of selecting text — `onMouseDown stopPropagation` doesn't help because React Flow detects drag from `pointerdown`. The title container now carries the `nodrag` opt-out; rest of the header stays draggable.
- **Pin drawer never reopened after a transient list failure**: `pinStore.openDrawer` cached an empty array on rejection, short-circuiting every subsequent open for that project. The cache key now stays unset on failure so the next open retries.
- **One corrupt pin file aborted the whole list**: `PinStore.list()` threw on the first malformed `.md`, hiding every other pin in the repo. Per-file errors are now caught, logged, and skipped. `readFile` also validates required string fields and `ID_REGEX` before constructing a Pin.
- **Invalid pin status silently accepted on create**: `PinStore.create` skipped the status validation that `update` already had, so a CLI-created pin with a bad status would write to disk and then vanish from list/get. `create` now throws `PinStoreError 400`, matching `update`'s contract.
- **Pin dispatch errors said "Task"**: legacy "Task not found" copy and `[Task]` log prefixes leaked through `pin.dispatch.failed` toasts after the rename. Renamed to "Pin" everywhere; stale `TACIT_DIR/tasks/` comments updated to `pins/`.
- **`pnpm test` skipped the entire Pin feature**: the script still listed deleted `task-*.test.ts` files instead of the renamed `pin-*` equivalents. Replaced.
- **`wrapSetState` broke the release-build typecheck**: the wrapper's forwarded `(partial, replace)` didn't match either zustand setState overload. Single function-cast at the forwarded call; runtime semantics preserved.

### Docs
- **CLAUDE.md**: documented the Tacit Pin system — when to record a pin, the `tacit pin` CLI surface, and conventions for capturing user-deferred work.

## [0.38.1] - 2026-04-27

### Fixed
- **xterm click misalignment under canvas zoom**: at any scale ≠ 100% clicks landed on the wrong cell, and at scale > 100% even a one-pixel drag selected a swathe of cells. Root cause: xterm's hit-test mixes units — `clientX − screenRect.left` is post-transform visual px while `cell.width` is pre-transform CSS layout px, so each visual pixel reads as `1/scale` of a cell. Patches `terminal._core._mouseService.getCoords` and `getMouseReportCoords` to pre-scale event coords back into CSS layout space, replacing 157 lines of window-capture event re-dispatch with a 30-line monkey-patch. Selection, drag-extend, and TUI mouse-report (vim/htop/fzf) all corrected.
- **Session replay fork icon was hover-only**: the branch-from-here affordance on assistant final answers was gated on `opacity-0 group-hover:opacity-100`, so users couldn't tell the action existed without first hovering the row. The button is muted by default (`var(--text-muted)`) and brightens on hover via the existing color transition — the opacity gate was redundant and is removed.

## [0.38.0] - 2026-04-26

A coordinated visual + capability release. The design system grew a motion layer; every long-lived surface (settings, toolbar, side panels, agent bubble, search modal, drawer family, terminal tile chrome) was rebuilt against it. New capabilities round out the spatial-memory premise: named multi-canvas workspaces, spatial waypoints, a global command palette, drag-handoff of terminal output, snapshot history with diff, status digest, activity heatmap, and pan-to-recent-activity. Onboarding collapses to one canonical first-impression surface plus quiet contextual cues.

### Added
- **Motion system**: role-based duration / easing tokens (`--duration-instant|quick|natural|deliberate`, `--ease-out-soft|out-snap|in-soft|in-out-soft`) plus `.tc-enter-fade`, `.tc-enter-fade-up`, `.tc-enter-pop`, `.tc-enter-slide-right`, `.tc-stagger`. Honors `prefers-reduced-motion`.
- **Multi-canvas workspaces**: each canvas owns its viewport / projects / waypoints. `⌘⇧]` / `⌘⇧[` cycle, `⌘⇧N` opens management modal. Existing single-canvas state migrates forward as a "Default" canvas. Hub adds a "Canvases" section.
- **Command palette** at `⌘P`: single-file action registry with four sections (actions / terminals / projects / waypoints). Visual rhyme with SearchModal but distinct IA — sync, action-oriented.
- **Hub** (right-anchored command center, `⌘⇧J`): active terminals + recent-activity feed with sparklines + waypoints + pinned items + capability inventory. Toolbar gains a paired pressed-state trigger.
- **Spatial waypoints**: `⌘⇧1..9` save current viewport, `⌥1..9` fly back over `--duration-deliberate`. Per-project, up to 9 slots, dot-strip indicator at canvas bottom-center.
- **Snapshot history** at `⌘⇧T`: browse and restore the last 20 canvas snapshots; pre-restore captures current state so a wrong restore is itself reversible. Optional diff mode (added / removed / moved / renamed terminals between two snapshots).
- **Status digest** at `⌘⇧/`: one-keypress quiet chip listing the 3–5 most relevant terminals (just-completed, stuck, busy, focused, pinned). Click row to fly camera there.
- **Activity heatmap** at `⌘⇧A`: each tile gains a 5-minute output-volume sparkline in its header. Quiet by default, fades in via canvas-level toggle.
- **Pan-to-recent-activity** at `Alt+\``: flies to the terminal with most recent PTY output; LRU-cycles on rapid re-press.
- **Drag terminal selection → another tile or composer**: select text in any xterm, drag, drop on another tile (writes to that PTY) or composer (fills draft). Cyan-tint drop ring distinguishes from folder drop.
- **Cluster-link layer**: hairline curves between parent ↔ child agent terminals, fades in when canvas zoom < 0.6 (map mode). Hover any tile to outline its whole agent family.
- **Quiet capability cues** (`DiscoveryCue`): contextual hints registry of 8 cues with priority order (Hydra setup, pinning, search, palette, pan-to-recent, status digest, Hub, snapshot history). One chip at a time, dismiss-on-action, never reappears once acted on.
- **Drag-over canvas affordance**: 1px hairline accent inset + folder chip when an OS folder is dragged over the canvas. Empty-canvas hero responds in-place by lighting up its `⌘O` chip.
- **Composer submit feedback**: 4-state Send button (idle / ready / submitting / sent), input-halo on success, press feedback. All motion-token-driven.
- **`⌘,` settings shortcut** that toggles the modal from anywhere, including text fields.

### Changed
- **Empty canvas**: redesigned as a labeled spatial document (eyebrow + two-line `tc-hero` + drag/`⌘O` affordance), not a centered marketing popup. New `--text-hero` token + `.tc-hero` + `.tc-kbd` utility classes.
- **Settings modal**: rail-based IA (Canvas / Workflow / Ambient / Input), `tc-enter-fade-up` entrance, focus-trap, arrow-key rail navigation. Pinned to constant height across tabs.
- **Toolbar**: cut 5 buttons (Tutorial / Sessions / Usage / Refresh / Add-browser) — moved to the command palette where they belong. Left workspace name + dirty dot + theme + settings + Hub trigger. Reads as document chrome.
- **Terminal tile chrome**: paired focus ring (outer hint + border + inner reinforcement), hover/focus-visible-only action chrome, edit-title pencil affordance. Pulse-dot retimed to 1.6s.
- **AgentBubble + agent surfaces**: aligned to SessionReplayView's vocabulary — speaker via indent + alignment, not a colored eyebrow. ToolCard simplified, ThinkingBlock collapsed into a subordinate voice.
- **SearchModal** (`⌘K`) redesigned: visual rhyme with command palette, scope chips hoisted from a Tab toggle into a visible row, source-grouped results, `--scrim` backdrop.
- **Side panels** (LeftPanel / RightPanel / ProjectTree / SessionsPanel): system-wide token alignment. Five hand-coded eyebrow clones consolidated to `tc-eyebrow tc-mono`. New `tc-row-hover`, `tc-row-icon`, `tc-row-divider` utility classes.
- **Drawer family** (Pin / Stash / FileEditor / Browser / NotificationToast / UpdateModal): one shared shadow, motion, type / color register.
- **Onboarding collapsed**: WelcomePopup, DemoAnimation, welcomeStore, HydraSetupPopup deleted (−1932 LOC). HydraSetup demoted into a `DiscoveryCue` variant. Empty-canvas hero is the canonical first impression.
- **Light-theme parity**: every redesigned surface verified against `[data-theme="light"]`; introduced `--scrim` token for modal backdrops; replaced hardcoded Tailwind `amber-*` with `--amber`.
- **Hub** is fully internationalized (`useT()` + en/zh dictionaries cover every visible string, including the relative-time formatter).

### Fixed
- **Maximum update depth crash on terminal create**: a zustand v5 selector in `DiscoveryCue` returned a fresh object every call, tripping `useSyncExternalStore`'s tearing detection. Split into primitive selectors. Defensive: `terminalActivityTracker.advanceBuckets` no longer notifies listeners from the render-time read path.
- **Grey screen / hydration error**: `HistoryRow` rendered `<button>` with nested `IconButton` children (illegal HTML). Outer becomes `<div role="button">` with keyboard support, mirroring `ProjectTree`'s row pattern.
- **Terminal cursor placement under canvas zoom**: the click-correction in `TerminalTile` divided coordinates by scale on top of xterm's already-visual hit-test, introducing a per-cell offset proportional to zoom. Now only re-dispatches host/gap clicks, with raw coords.
- **Cmd+Shift+]/[ canvas-cycle silently inert**: `e.key.toLowerCase() === "]"` never matched on US/UK keyboards (Shift+] yields `}`). `matchesShortcut` now falls back to `e.code` for shifted-punctuation chords.
- **Canvas Manager Esc tore down whole manager**: pressing Esc to dismiss a delete-confirm dialog also closed the manager. Manager skips its closeManager branch when `confirmDeleteId` is set.
- **Hub Esc swallowed layered modals' dismissal**: capture-phase + stopPropagation listener stole Escape from any modal stacked above the Hub. Now bubble-phase, no stopPropagation.
- **Settings → Shortcuts missing rebind rows**: `commandPalette` / `toggleSnapshotHistory` / `toggleHub` were bound but absent from the rebind UI. Added to the Panels group with en/zh labels.
- **snapshot-history `append()` IPC path-traversal risk**: missing the regex guard already present on `read()`. Throws on non-finite / non-positive `savedAt`.
- **Settings modal jumped between tabs**: pinned to constant `h-[85vh]` so switching tabs doesn't grow/shrink the shell.
- **Dev-server reloaded on hydra dispatch**: Vite's chokidar watcher wasn't ignoring `.hydra/` and `.worktrees/` despite `.gitignore`; explicit `server.watch.ignored` now covers them.

## [0.37.0] - 2026-04-26

### Added
- **Pin sessions**: history rows have a left-side pin affordance — pinned sessions float to a dedicated "Pinned" group at the top, persisted in localStorage.
- **Collapsible project groups**: each project in the history panel has a chevron header to collapse or expand its sessions.
- **Per-project "show more"**: groups default to 7 sessions; each click reveals one batch of 7 more, fetching from the server on demand.
- **Two-step hide**: hovering a history row shows an eye-slash button; first click arms it (red background), second click hides the session permanently with no restore path.

### Changed
- **History panel UX**: removed global "Load more" and "Show hidden" buttons. Sessions are managed per-project with independent expand/collapse controls.
- **Pin placement**: pin indicator moved to left side of session row for clearer semantics.
- **Visual alignment**: history section row density, chevron animation, font weight, and indentation now match the ProjectTree for a consistent left-panel look.
- **Timestamp hierarchy**: prompt text uses weight-medium; timestamp uses 10 px mono at `--text-muted` for clear visual separation.

### Fixed
- Port file guarded with PID check to survive crashes without leaving stale lock files.
- Removed redundant fixed-viewport dot grid overlay on the canvas.
- Show-more fetches full per-project session list from server when local cache is exhausted.

## [0.36.0] - 2026-04-26

### Added
- **Pin sessions**: pin a session to the top of the history panel; includes a two-step hide confirmation to prevent accidental dismissal.
- **File tree**: right panel file browser replaced with `@pierre/trees` — virtualized rendering, built-in search, git status badges, and multi-select drag-to-terminal.

### Changed
- **Task → Pin**: the Task feature has been renamed to Pin throughout the codebase and UI.
- **History panel**: sharpened visual hierarchy between prompt text and timestamp; terminal status collapsed to three states (attention / active / done).
- Sessions panel redesigned with clearer status grouping.
- Close-interception dialog removed; updater install-and-restart path restored.
- Tasks are now eager-loaded on startup so badges and CLI additions are immediately visible.

### Fixed
- Space-bar pan now activates correctly in Select mode.
- Mouse interactions with the bottom toolbar no longer swallow the next Space keypress.
- Toolbar popover outside-click uses capture-phase `mousedown` to work with box-select.
- Viewport pan position snapped to integer pixels to eliminate sub-pixel jitter.
- Background grid remains stable after pan integer-snap change.

## [0.35.0] - 2026-04-26

### Added
- **Figma-style canvas controls**: bottom-centre floating toolbar with Move/Hand tool selector, zoom in/out, zoom percentage, zoom presets (50 / 100 / 200 %), and Fit All button.
- **Hand tool**: persistent pan mode — left-drag pans instead of selecting; terminals remain focusable by clicking in Hand mode.
- **Space-bar pan**: hold Space anywhere on the canvas to temporarily activate Hand mode; release to restore the previous tool.
- Keyboard shortcuts: `V` (Move), `H` (Hand), `Shift+1` (Fit All), `Cmd/Ctrl+0` (100 %), `Cmd/Ctrl+=` (zoom in), `Cmd/Ctrl+-` (zoom out).
- Composer height awareness: bottom toolbar lifts above the composer bar as it resizes.
- Task terminal badge and drawer filter for completed tasks.
- Drag a task onto a terminal to inject its title and body as a composer prompt (without auto-submitting).

### Changed
- Default canvas tool is now **Hand** (was Move/Select).
- Move tool restricts left-drag panning to middle-button only; left-drag on empty canvas triggers marquee selection.
- Zoom controls removed from the top toolbar; they now live in the bottom floating toolbar.
- Update-ready indicator dot uses design token `--green` instead of Tailwind `green-500`.

### Fixed
- `Shift+1` (Fit All) now uses `e.code` instead of `e.key` so it works on non-US keyboard layouts.
- Cursor correctly shows `grab`/`grabbing` over terminal content in Hand mode (overrides xterm's `cursor: text !important`).
- Space-bar pan no longer intercepts button or menu-item activation.
- `Cmd/Ctrl+0/=/−` no longer intercepts keypresses inside editable fields.
- Zoom preset popover and tool popover can no longer both be open simultaneously.
- `fitAllProjects` bails early when window geometry is degenerate (tiny window or zero-size content) to prevent NaN viewport.
- Dead `isSelected` subscription removed from TerminalTile after selection ring revert.
- `useT` memoised per locale to prevent keyboard shortcut listeners from re-attaching on every render.
- `getCanvasLeftInset`, `getViewportCenterClientPoint`, and `zoomAtClientPoint` now receive `taskDrawerOpen` so zoom/fit math accounts for the Task drawer width.
- TaskDrawer participates in left-chrome layout so canvas origin is correct when the drawer is open.

### Added (zh-CN)
- **Figma 风格画布控制**：底部居中悬浮工具栏，含移动/抓手工具切换、缩放加减、缩放百分比、缩放预设（50 / 100 / 200 %）和适应全部按钮。
- **抓手工具**：持久平移模式，左键拖拽平移画布；抓手模式下仍可点击终端聚焦。
- **空格键平移**：在画布任意处按住空格键临时激活抓手模式，松开后恢复原工具。
- 快捷键：`V`（移动）、`H`（抓手）、`Shift+1`（适应全部）、`Cmd/Ctrl+0`（100 %）、`Cmd/Ctrl+=`（放大）、`Cmd/Ctrl+-`（缩小）。
- 输入框高度感知：底部工具栏随输入框高度动态上移。
- 任务终端角标与已完成任务的抽屉筛选。
- 将任务拖拽到终端可将标题和正文注入输入框（不自动提交）。

### Changed (zh-CN)
- 画布默认工具改为**抓手**（原为移动/选择）。
- 移动工具的左键拖拽平移限制为中键，左键拖拽空白区域触发框选。
- 缩放控件从顶部工具栏移至底部悬浮工具栏。

### Fixed (zh-CN)
- `Shift+1`（适应全部）改用 `e.code` 检测，兼容非 US 键盘布局。
- 抓手模式下鼠标在终端内容上正确显示 `grab`/`grabbing`。
- 空格键平移不再拦截按钮或菜单项的激活事件。
- `Cmd/Ctrl+0/=/−` 不再拦截可编辑字段内的按键。
- 缩放预设弹窗与工具弹窗不再同时打开。
- 窗口或内容尺寸退化时 `fitAllProjects` 提前退出，防止视口 NaN。
- 移除 TerminalTile 中选中环回退后残留的死订阅。
- `useT` 按 locale 缓存，防止键盘快捷键监听器在每次渲染时重挂。
- 缩放/适应计算现在传入 `taskDrawerOpen`，Task 抽屉展开时画布原点正确。

## [0.34.0] - 2026-04-25

### Added
- **Computer Use MCP overhaul**: full desktop-control toolkit with virtual cursor overlay, no-focus-steal input path, AX-first click strategy, keyboard scroll, cursor move action, foreground mouse hardening, and text input tuning.
- ScreenCaptureKit preferred for screenshots with zoom coordinate mapping and stale-coordinate rejection.
- Trajectory recording and replay with debug crosshair output.
- Window-scoped observation, space membership exposure, and Chromium AX activation strengthening.
- Background app launch tool and persistent capture config.
- Agent shim injection into shell terminals with CLI agents taught AX-first workflow.
- Global MCP registration and common CUA tool exposure with operation path capabilities.
- macOS permission flow: guided stale permission repair, setup-time permission request, and CLI repair hints.
- Viewport-fixed focus caret overlay for canvas navigation.

### Fixed
- Terminal link activation now requires Ctrl/Cmd modifier to avoid accidental navigation.
- Blank terminals after visibility loss or WebGL context loss now recover automatically.
- Focus ring in overview mode uses stronger desaturated style for clarity.
- Focus navigation overhead reduced in the renderer.
- Hook stdin consumed before exit to prevent Codex Broken pipe errors.
- Computer Use fixes: AX press preferred for element clicks, screenshot coordinate mapping from captured window, helper signing identity kept stable, MCP credentials loaded from state file, Claude reserved MCP name avoided, TOML env config for Codex MCP, bundled packaged MCP server.

### Added (zh-CN)
- **Computer Use MCP 全面重构**：完整桌面控制工具集，包括虚拟光标覆盖层、无焦点窃取输入路径、AX 优先点击策略、键盘滚动、光标移动操作、前台鼠标输入加固和文本输入调优。
- 截图优先使用 ScreenCaptureKit，支持缩放坐标映射和过期坐标拒绝。
- 轨迹录制与回放，含调试十字线输出。
- 窗口范围观察、空间成员关系暴露、Chromium AX 激活增强。
- 后台应用启动工具和持久化截图配置。
- Agent shim 注入 shell 终端，CLI agent 学习 AX 优先工作流。
- 全局 MCP 注册和通用 CUA 工具暴露，含操作路径能力声明。
- macOS 权限流程：引导修复过期权限、setup 时请求权限、CLI 修复提示。
- 画布导航用的视口固定焦点光标覆盖层。

### Fixed (zh-CN)
- 终端链接激活现在需要 Ctrl/Cmd 修饰键，避免误触导航。
- 终端在可见性丢失或 WebGL 上下文丢失后现在会自动恢复。
- Overview 模式下的焦点环使用更强的去饱和样式以提升辨识度。
- 渲染器中焦点导航开销降低。
- Hook 退出前消耗 stdin，防止 Codex Broken pipe 错误。
- Computer Use 修复：元素点击优先使用 AX press、截图坐标从捕获窗口映射、helper 签名身份保持稳定、MCP 凭据从状态文件加载、避免 Claude 保留 MCP 名称、Codex MCP 的 TOML 环境配置、打包 MCP 服务器。

## [0.33.0] - 2026-04-25

### Added
- Stash button on terminal cards in the sidebar: hover any terminal to reveal a tray icon that stashes it, symmetric with the restore icon in the stash section.
- Stash section in the left sidebar with dedicated collapsible area, explicit restore/destroy buttons, and confirmation dialog for destructive actions.
- Cmd/Ctrl+Click on URLs in the terminal now opens them in the default browser.
- shadcn component system initialized (Radix + Nova) with alert-dialog, collapsible, button, and tooltip primitives.

### Changed
- Project tree always shows the branch row (removed flat-mode special case). Single-worktree projects display the branch name as a second level, matching multi-worktree layout.
- Renamed `isMain` to `isPrimary` across the worktree data model to clarify it means "primary git worktree" (directory identity), not "main branch".
- Terminal title resolution rewritten: `customTitle` stands alone (no longer concatenated with process title), `extractIntent()` extracts meaningful titles from prompts by stripping code blocks, file paths, and polite prefixes.
- Project-level [+] button now creates a worktree (terminal creation moved to each branch row's own [+]).
- Canvas edge resize handles restyle as Figma-style midpoint rectangles.

### Fixed
- ConfirmDialog redesigned: added close button, smooth hover transitions, and danger button now uses project color tokens (`var(--red)`) instead of raw Tailwind red.
- Branch row was hidden for single-worktree repos on feature branches because `isMain` (git worktree identity) was conflated with "is main branch".

### Added (zh-CN)
- 侧边栏终端卡片新增暂存按钮：hover 时显示托盘图标，可将终端暂存，与暂存区的恢复图标形成对称。
- 左侧栏新增独立暂存区，可折叠展开，包含恢复和销毁按钮，销毁前有确认弹窗。
- 终端中 Cmd/Ctrl+点击 URL 现在会在默认浏览器中打开。
- 初始化 shadcn 组件系统（Radix + Nova），包含 alert-dialog、collapsible、button、tooltip 原语。

### Changed (zh-CN)
- 项目树始终显示分支行（移除 flat 模式特例）。单 worktree 项目也会显示分支名作为第二层级。
- 将 worktree 数据模型中的 `isMain` 重命名为 `isPrimary`，明确其语义为「主 worktree」而非「main 分支」。
- 终端标题解析重写：`customTitle` 不再拼接进程标题，`extractIntent()` 通过去除代码块、文件路径和客套前缀来提取有意义的标题。
- 项目级 [+] 按钮改为创建 worktree（终端创建移至各分支行的 [+]）。
- 画布边缘缩放手柄改为 Figma 风格的中点矩形。

### Fixed (zh-CN)
- ConfirmDialog 重新设计：新增关闭按钮、平滑 hover 过渡，危险按钮改用项目色彩令牌（`var(--red)`）。
- 修复单 worktree 仓库在 feature branch 上时分支行被隐藏的问题。

## [0.32.2] - 2026-04-24

### Fixed
- macOS release builds now use ad hoc signing instead of skipping code signing entirely. This keeps the bundle identity as `com.blueberrycongee.tacit` and produces a `codesign --verify`-valid app, which avoids the unstable Screen Recording and Accessibility permission behavior seen in unsigned builds.

### Fixed (zh-CN)
- macOS release build 现在使用 ad hoc 签名,不再完全跳过代码签名。这样 bundle identity 会保持为 `com.blueberrycongee.tacit`,并产出可通过 `codesign --verify` 的 app,避免未签名构建下录屏和辅助功能权限不稳定的问题。

## [0.32.1] - 2026-04-24

### Fixed
- Dragging a worktree label to compact its terminals now lays them out horizontally first instead of collapsing into a tall vertical stack.
- Hydra standalone workers now get a short natural-exit grace period after writing `result.json`, so stdout telemetry can flush the `session_id` before cleanup and `hydra ask` can resume the session reliably.
- Usage cost estimates now explicitly include GPT-5.5 and Claude Opus 4.7 pricing.

### Fixed (zh-CN)
- 拖动 worktree label 来 compact terminals 时,现在会优先横向排列,不再容易收成很高的竖向栈。
- Hydra standalone worker 写出 `result.json` 后,现在会短暂等待进程自然退出,让 stdout telemetry 有机会 flush `session_id`;清理后 `hydra ask` 也能稳定续接 session。
- Usage 成本估算现在显式支持 GPT-5.5 和 Claude Opus 4.7 价格。

## [0.32.0] - 2026-04-23

### Added
- Usage now includes Kimi and WUU sessions: Kimi `wire.jsonl` `StatusUpdate.token_usage` events and WUU `meta` `token_usage` records are scanned into daily summaries, heatmaps, cache-rate rows, and model breakdowns.
- Clicking a worktree label, either on the canvas or in a terminal header, now enters that worktree's overview mode so double-clicking a terminal zooms into it, matching the `⌘E` overview flow.

### Fixed
- Kimi and WUU usage cost estimates now use the Moonshot API-aligned rates instead of the initial rough defaults.
- Kimi/WUU heatmap parsing now returns the wrapper records correctly, so their token usage contributes to heatmap totals.
- The Settings general tab keeps the app version row pinned to the bottom instead of drifting into the main settings content.

### Added (zh-CN)
- Usage 现在会统计 Kimi 和 WUU session:Kimi 的 `wire.jsonl` `StatusUpdate.token_usage` 事件、WUU 的 `meta` `token_usage` 记录会进入每日汇总、热力图、缓存率行和模型拆分。
- 点击画布上的 worktree label 或 terminal header 里的 worktree label,现在会进入该 worktree 的 overview mode;随后双击任一 terminal 会 zoom in,行为与 `⌘E` overview 流程一致。

### Fixed (zh-CN)
- Kimi 和 WUU 的 usage 成本估算现在使用对齐 Moonshot API 的价格,不再使用最初的粗略默认值。
- Kimi/WUU 的 heatmap 解析现在会正确返回 wrapper records,它们的 token usage 会计入热力图总量。
- Settings 的 General tab 会把 app version 行固定在底部,不再漂到主要设置内容里。

## [0.31.1] - 2026-04-22

### Fixed
- Left panel history and `⌘K` session search appeared completely empty on 0.31.0 even when local session files existed, and replay could not resolve a session for any terminal. The Kimi CLI integration added in 0.31.0 called `findKimiSessionFiles()` inside `electron/session-search-index.ts#listSessionFileCandidates` without importing it, so every call to `listSessionsForProjects` / `listSessionsForProjectsPaged` threw a `ReferenceError`. The main-process IPC handlers had bare `catch {}` blocks that silently returned `{ entries: [], total: 0 }`, making the regression look like "no sessions exist" instead of an error. Import restored; both IPC handlers now log the error instead of swallowing it so the next regression of this shape is not invisible. Two related type errors from the same Kimi commit were also fixed in `session-scanner.ts` (undefined `wd.kaos` fallback short-circuit) and `session-watcher.ts` (unnarrowed `call.function.name` access)

### Fixed (zh-CN)
- 0.31.0 下即使本地有完整 session 文件,左侧历史面板和 `⌘K` session 搜索也完全空白,任何 terminal 都无法 replay。原因是 0.31.0 引入的 Kimi CLI 集成在 `electron/session-search-index.ts#listSessionFileCandidates` 里调用了 `findKimiSessionFiles()` 却没 import,每次 `listSessionsForProjects` / `listSessionsForProjectsPaged` 都会抛 `ReferenceError`;而主进程 IPC handler 用了裸 `catch {}` 静默返回 `{ entries: [], total: 0 }`,把这个回归伪装成"本地没有 session"。补上 import,并把两处 `catch {}` 换成带 `console.error` 的版本——这个形状的回归下次不会再隐身。顺带修掉同一次 Kimi 提交留下的两处类型错误:`session-scanner.ts` 里引用了不存在的 `wd.kaos` 字段导致条件永远走不到,`session-watcher.ts` 读 `call.function.name` 没做收窄

## [0.31.0] - 2026-04-21

### Added
- `feat(session): add Kimi CLI support across session pipeline` — 为 Kimi CLI 添加跨 session 管线的支持

### Fixed
- `fix(session): use findKimi instead of getKimiLatest for Kimi session attachment` — Kimi session 附件改用 findKimi 而非 getKimiLatest
- `fix(renderer): 修复 WebGL 终端乱码问题` — 修复 WebGL 终端乱码问题
- `fix(ci): run postinstall bins via shell on windows` — Windows 上通过 shell 运行 postinstall 脚本
- `fix(session): remove weak fallback in findBestCodexSession` — 移除 findBestCodexSession 的 weak fallback，当 cwd 匹配失败时返回 null 而非绑定到全局最新 session

### Added (zh-CN)
- 为 Kimi CLI 添加跨 session 管线的支持

### Fixed (zh-CN)
- Kimi session 附件改用 findKimi 而非 getKimiLatest
- 修复 WebGL 终端乱码问题
- Windows 上通过 shell 运行 postinstall 脚本
- 移除 findBestCodexSession 的 weak fallback，当 cwd 匹配失败时返回 null 而非绑定到全局最新 session

## [0.30.7] - 2026-04-21

### Fixed
- Live session rows in the left panel no longer keep a stale session identity after a terminal detaches from its session or switches to a new one. Detach now clears the terminal's session-backed telemetry state (`session_id`, `session_file`, first-user-prompt, turn/tool fields), and renderer-side telemetry diffing now treats session identity fields as meaningful changes, so a pushed snapshot from a new session cannot be collapsed as "unchanged" and leave the old session title stuck on the tile

### Fixed (zh-CN)
- 左侧 live session 列表不再在 terminal 与 session 解绑或切到新 session 后继续挂着旧会话身份。现在 detach 会真正清空 terminal 上由 session 驱动的 telemetry 状态(`session_id`、`session_file`、首条用户 prompt、turn/tool 字段),同时 renderer 侧的 telemetry diff 也把这些 session identity 字段视为有效变化,所以新 session 推过来的 snapshot 不会再被当成"没变"吞掉,旧会话标题也不会继续黏在 tile 上

## [0.30.6] - 2026-04-20

### Fixed
- Terminal glyph corruption during `⌘E` overview transitions and `⌘[` / `⌘]` focus cycling is now significantly reduced. Two lifecycle changes landed together: scene-internal terminals no longer get parked just because they temporarily fall outside the viewport during a camera animation, and when a viewport animation settles the app now runs one recovery pass across every attached live WebGL terminal instead of only the source / target tile. This removes the most disruptive remount churn from the transition path and closes a gap where non-focused live terminals could still keep a stale WebGL atlas after the animation finished

### Fixed (zh-CN)
- `⌘E` overview 切换和 `⌘[` / `⌘]` 终端切换过程里的字形损坏现象现在明显减少。这次一起改了两条生命周期策略:只要 terminal 还在 scene 里,就不会因为 viewport 动画期间短暂移出可视区域而被 park;同时 viewport 动画结束后,不再只修 source / target terminal,而是会对所有已 attach 的 live WebGL terminal 统一跑一轮 recovery。这样既去掉了过渡路径里最扰人的 remount 抖动,也补上了"非聚焦但仍然 live 的 terminal 在动画结束后 atlas 仍然陈旧"这条缺口

## [0.30.5] - 2026-04-19

### Fixed
- Windows 11: resuming a session could crash the whole app with an `A JavaScript error occurred in the main process` dialog reading `Error: Cannot resize a pty that has already exited`. node-pty's Windows backend queues `resize()` calls in an internal `_deferreds` list until the named-pipe socket connects; if the underlying winpty agent has already exited by the time the queue is flushed, the replayed call throws from inside a `Socket` event handler, past any try/catch at the call site (see microsoft/node-pty#375). Main process now installs a narrow `uncaughtException` handler that swallows only that exact error (and the matching `Cannot write to a pty that has already exited` variant) and rethrows everything else. Note: this stops the crash dialog — the tab whose pty already died is still dead and needs to be closed and reopened; it does not fix the underlying node-pty race

### Fixed (zh-CN)
- Win11 下续接会话时整个 app 会崩出 `A JavaScript error occurred in the main process` 弹窗,内容是 `Error: Cannot resize a pty that has already exited`。node-pty 的 Windows 后端会把 `resize()` 调用排进内部 `_deferreds` 队列,等命名管道 socket 连上之后再回放;如果此时底层 winpty agent 已经退出,回放的调用会从 `Socket` 事件回调里同步抛错,已脱离调用点的 try/catch(见 microsoft/node-pty#375)。主进程现在装了一个只针对这条错误(以及同类的 `Cannot write to a pty that has already exited`)的 `uncaughtException` handler,命中就 warn 一行吞掉,其他异常原样 rethrow。注意:这只阻止崩溃弹窗——那个已经死掉的终端 tab 还是死的,需要手动关掉重开;node-pty 本身的竞态没有修

## [0.30.4] - 2026-04-19

### Fixed
- Left and right side panels sometimes rendered as blank until a mouse hover repainted them — most visible after returning to the app from the background. The panels were built as two absolute-positioned surfaces swapped via opposing `opacity` transitions; Chromium could promote each into an independent compositor layer, and those layers fell out of paint sync on foreground/background switch. Replaced with conditional rendering — only the currently-active state (collapsed icon strip OR expanded surface) mounts in the DOM at any time
- Collapsing or expanding the LEFT side panel made the canvas terminals shake horizontally instead of the clean shrink/grow the right panel already produced. Three animations were running on different clocks (panel width CSS 240 ms cubic-bezier, canvas container `left` React snap with no transition, viewport `animateTo` 400 ms easeOutCubic JS). All of them now share the same 240 ms cubic-bezier curve — both the CSS string and a matching JS easing function, defined once in `src/utils/panelAnimation.ts` — so the compensating terms cancel at every frame. Terminals stay put; the middle area just widens / narrows cleanly on both sides
- Worktree labels no longer snap back to their original position after you drop them (#140)
- Updater now surfaces a toast when the app is in a location that blocks auto-update (e.g. Downloads folder, read-only volume) instead of silently skipping (#139)

### Changed
- README warns Apple Silicon users to pick the arm64 build — the x64 build runs under Rosetta 2 on M-series Macs with measurable battery / performance cost

### Fixed (zh-CN)
- 左右侧栏偶尔展示成空白,只有鼠标移上去才重绘出现内容——最典型是从后台切回 app 之后。面板原本由两个 `absolute` 层用相反的 `opacity` 过渡做 crossfade,Chromium 可以把每一层提升成独立合成层,在前后台切换时这些层的重绘不一定同步。改成条件渲染:每一时刻只挂载当前状态(折叠图标条或展开面板)
- 折叠/展开**左**侧栏时画布里的终端会横向晃动一下,不像右侧栏那样干净地"缩小/放大"。原因是三条动画跑在三条不同时钟上(面板 width 走 240ms CSS cubic-bezier、画布容器 `left` 是 React 瞬跳没过渡、viewport `animateTo` 走 400ms easeOutCubic JS)。现在全部对齐到同一条 240ms cubic-bezier 曲线——CSS 字符串和 JS 缓动函数在 `src/utils/panelAnimation.ts` 里是同源定义——每帧补偿项精确抵消。终端不再晃,中间区域就是干净地从两侧变窄/变宽
- worktree 标签拖拽放下后不会弹回原位了(#140)
- 当 app 装在阻止自动更新的位置(如 Downloads 文件夹、只读卷)时,updater 现在弹 toast 提示而不是静默跳过更新(#139)

### Changed (zh-CN)
- README 提示 Apple Silicon 用户下载 arm64 版本——x64 版在 M 系 Mac 上走 Rosetta 2,耗电和性能都有可感知的差距

## [0.30.3] - 2026-04-19

### Fixed
- Terminals sometimes showed blank or garbled glyphs after switching back to the app from another window, waking the laptop from sleep, or on cold start. Root cause was the WebGL glyph atlas going stale without the GPU firing any signal. The fix rebuilds the atlas automatically on the four triggers that most commonly invalidate it: `window.focus` (catches Cmd+Tab back, lid-close-and-reopen, screen lock/unlock), initial tile attach after the host has laid out, theme change, and font / size / contrast change

### Added
- Toolbar "Refresh terminal rendering" button (circular-arrow icon, immediately left of the dark/light toggle). One-click rebuild of every terminal's glyph atlas — a manual escape hatch for the rare edge cases the automatic triggers can't detect (driver partial crash, GPU hot-swap, etc.). Replaces the old workaround of toggling the theme to force a redraw

### Fixed (zh-CN)
- 终端偶尔会在从其他窗口切回 app、笔记本唤醒后、或冷启动时显示空白 / 错位字符。根因是 WebGL 字形 atlas 缓存在 GPU 无事件通知的情况下变质。现在在四种最常触发失效的信号上自动重建 atlas:`window.focus`(涵盖 Cmd+Tab 返回、合盖唤醒、锁屏解锁)、tile 初次 attach 后 layout 完成、主题切换、字体 / 字号 / 对比度改动

### Added (zh-CN)
- 工具栏新增"刷新终端渲染"按钮(圆形箭头图标,紧挨亮暗切换按钮左边)。一键重建所有终端的字形 atlas —— 给自动信号抓不到的罕见场景(驱动局部崩、macOS GPU 热切换等)留个手动出口。替代之前"靠切主题当 workaround"的做法

## [0.30.2] - 2026-04-19

### Added
- File editor drawer now renders images: PNG, JPG/JPEG, GIF (animated), WebP, BMP, ICO, AVIF, APNG. Clicking an image in the Files tree or a search result previews it centered in the drawer with a transparent-checkerboard backdrop so alpha is visible. The per-file size cap is split — text stays at 512 KB, images go up to 10 MB so typical screenshots / GIFs open instead of silently failing
- Bilingual user guide at `docs/user-guide.md` + `docs/user-guide.zh.md`, linked from both READMEs. Walks through every non-obvious interaction (⌘E focus chain with double-click-to-zoom, drag-to-stash, right-click menus per surface, session resume fallback, canvas-gap drawer mutex, etc.)

### Changed
- Left and right side panels animate their expand / collapse with a 240 ms width ease and a crossfade between the narrow strip and the full surface. Nothing reflows mid-animation; the transition is suppressed while the resize handle is dragged so width still tracks the pointer 1:1
- Settings modal reorganised from 3 tabs into 5, each answering one question:
  - **General** — language, CLI integration toggle, app version + update
  - **Appearance** — font size, font family, animation, blur, minimum contrast
  - **Features** — composer, drawing tools, browser, terminal summary + its CLI picker, global search, canvas pet
  - **Agent** — API section (provider / format / base URL / key / model) + CLI Tools section (per-agent command paths)
  - **Shortcuts** — unchanged

### Fixed
- Memory tab's knowledge-graph nodes no longer shake for five seconds every time you enter the tab or a memory file is saved. The force simulation moved from the render loop (restarted on every `graph` reference change) to a one-shot offline `relaxLayout()`

### Added (zh-CN)
- 文件编辑器抽屉可以渲染图片了:PNG、JPG/JPEG、GIF(动图可播)、WebP、BMP、ICO、AVIF、APNG。在 Files 树或搜索结果里点图片,会在抽屉里居中预览,带透明棋盘底所以 alpha 能看见。单文件大小上限按类型拆分:文本保持 512 KB,图片放到 10 MB,常见截图 / GIF 不再被默默拦截
- 双语用户指南 `docs/user-guide.md` + `docs/user-guide.zh.md`,两份 README 都在顶部加了链接。把每个不说就发现不了的小交互都写清楚了(⌘E 聚焦连环 + 双击放大、拖到 stash、每类界面的右键菜单、会话续接回退、canvas-gap 抽屉互斥等等)

### Changed (zh-CN)
- 左右栏展开 / 折叠现在是 240 ms 宽度缓动 + 折叠条和完整面板之间的交叉淡入。动画中途不会 reflow;拖动 resize 把手时关闭过渡,宽度 1:1 跟着指针走
- 设置面板从 3 tab 重排成 5 tab,每个 tab 回答一件事:
  - **通用** — 语言、CLI 集成开关、app 版本 + 更新
  - **外观** — 字号、字体、动画、模糊、最小对比度
  - **功能** — composer、绘图、浏览器、终端总结 + CLI 选择器、全局搜索、水豚
  - **Agent** — API(provider / 格式 / base URL / key / model)+ CLI Tools(各 agent 命令路径)
  - **快捷键** — 保持不变

### Fixed (zh-CN)
- Memory tab 的知识图节点不再每次切进 tab 或 memory 文件保存时抖 5 秒。力场模拟从 render 循环(每次 `graph` 引用变都重跑)移到了离线一次性 `relaxLayout()`

## [0.30.1] - 2026-04-18

### Changed
- Welcome demo rewritten for the v0.30 layout: shows project management + "+" in the left panel, code navigation + Monaco editor drawer on the right, session replay as a left-anchored drawer, Usage dashboard as a canvas-gap panel. Both side panels now demo their collapsed → expanded transitions on click, matching how the app actually boots
- Welcome demo Usage mock is now a dense five-row dashboard (4-card stat strip → hourly + 30-day charts → cache / projects / models bar lists → quota meters → heatmap ribbon) so it looks like the real UsageOverlay at small scale instead of a sparse placeholder
- Typography hierarchy across agent surfaces (agent chat, ChatPanel, MessageBubble, AgentStatusBar, ThinkingBlock, Hub, Diff, StatusBadges): semantic type tokens (tc-display / title / body / ui / label / eyebrow / caption, tc-mono / num) replace ad-hoc px sizes and hardcoded zinc greys so the agent subsystem no longer drifts from the rest of the app under either theme

### Fixed
- Demo: drawer animations start flush against the panel seam instead of leaving a thin grey vertical line (border-l + border-r stacking at width=0 rendered as 2-px chrome)
- Demo: cursor click positions measured from DOM refs rather than hardcoded pixels, so they land on the correct targets regardless of container width

### Changed (zh-CN)
- 欢迎 demo 对齐 v0.30 布局重做:展示左栏项目管理 + 「+」、右栏代码导航 + Monaco 编辑器抽屉、会话回放作为左锚定抽屉、Usage 仪表盘作为 canvas-gap 面板;两侧栏都按真实 app 启动状态从折叠条开始,演示被点击后展开
- Demo 里的 Usage mock 现在是密集的五行仪表盘(4 张 stat 卡 → 并排的今日小时和 30 天趋势图 → 缓存率/项目/模型三列 bar → quota 条 → 热力图),小尺寸下也能看出是真实的 UsageOverlay,而不是稀疏占位
- agent 系列界面(agent chat、ChatPanel、MessageBubble、AgentStatusBar、ThinkingBlock、Hub、Diff、StatusBadges)引入排版层级,用语义化 type token(tc-display / title / body / ui / label / eyebrow / caption、tc-mono / num)替换临时的 px 尺寸和硬编码的 zinc 灰,两种主题下 agent 子系统不再与 app 其他部分"跑调"

### Fixed (zh-CN)
- Demo:抽屉展开动画从面板接缝处贴边展开,不再留下一道灰色竖线(关闭状态 border-l + border-r 叠在一起渲染成 2px 假 chrome)
- Demo:光标点击位置改成从 DOM ref 量出,不再是硬编码 px,任何容器宽度下都能落在正确的目标上

## [0.30.0] - 2026-04-18

### Added
- Editor: full-canvas Monaco drawer — click any file in the right panel to open it in a real VSCode-style editor with syntax highlighting, Cmd+S save, dirty tracking, and a two-level half/full width toggle. Replaces the cramped preview tab
- Editor: custom Monaco themes tuned to the app's warm palette — dark mode uses the charcoal `#1a1918` surface (not VSCode's stock cool grey); light mode gets an overhauled syntax palette (warm violet keywords, green strings, amber numbers, teal types) that reads naturally on the cream surface instead of the over-saturated stock vs colours
- Left panel: project management + session history in one place. "+" button (in the header and in the collapsed strip) adds a project in a single click; History section below ProjectTree lists past Claude/Codex sessions scoped to the current canvas
- Canvas-gap overlay system: Usage dashboard and Session replay now render as panels anchored in the gap between the left and right side panels, so both nav surfaces stay visible while you read code, dashboards, or transcripts. Three tenants (Usage / File Editor / Session Replay) are mutually exclusive in that slot

### Fixed
- Sessions: Claude Resume button is no longer grayed out — projectDir now reads the real `cwd` from inside the Claude JSONL instead of the dash-encoded directory name, so worktree matching succeeds
- Sessions: Codex Resume actually resumes the past session now — sessionId is extracted from `session_meta.payload.id` (which `codex resume` accepts) instead of the filename stem (which Codex rejected, falling back to a fresh session)
- Sessions: Resume closes the replay drawer before panning, so the newly spawned terminal is visible on the canvas instead of being hidden behind the drawer
- Left panel: the entire collapsed sidebar strip is now a click target — previously only the small chevron at the bottom expanded it
- Usage: overlay sizing tightened — individual components (stat cards, quota meters, device rows) no longer stretch beyond their readable width; the dashboard auto-hides when the canvas gap falls below a usable threshold and reappears when the side panels are narrowed again
- Usage: aligned chart heights and axis margins so side-by-side cards match; removed duplicate section titles; heatmap extended to a full year and centred within its card

### Changed
- Layout: the left and right panels swapped responsibilities. Files / Diff / Git / Memory tabs moved to the right panel (resizable, collapsible). The left panel is now dedicated to project management + history
- Sessions: replay view is now a left-anchored drawer that pulls out from the right edge of the left panel, with half / full expand levels. The old full-screen modal is gone — the session list lives in the left panel and stays visible while a replay plays

### Added (zh-CN)
- 编辑器:全画布 Monaco 抽屉 —— 在右侧栏 Files 里点任意文件,会像 VSCode 那样打开一个真正的编辑器,带语法高亮、Cmd+S 保存、脏状态跟踪、半屏/全屏切换。取代了之前拥挤的 preview tab
- 编辑器:自定义 Monaco 主题匹配 app 暖色调 —— 暗色用 charcoal `#1a1918`(不是 VSCode 原生的冷灰);亮色重做了整套语法色(warm violet 关键字、green 字符串、amber 数字、teal 类型),在 cream 背景上读起来自然,不会像原版 vs 那样饱和度过高显脏
- 左侧栏:项目管理 + 会话历史二合一。标题栏 + 折叠态都有「+」按钮,一键加项目;ProjectTree 下方是 History 区,列出当前 canvas 范围内的过往 Claude/Codex 会话
- Canvas-gap 抽屉体系:Usage 仪表盘、会话回放不再是全屏弹窗,而是锚定在左右栏之间的那块区域里,两边导航始终可见。Usage / 文件编辑器 / 会话回放三者在这块空间里互斥,同一时刻只显示一个

### Fixed (zh-CN)
- 会话:Claude 的 Resume 按钮不再全灰 —— projectDir 现在从 Claude JSONL 里直接读真实 `cwd`,而不是用 dash 编码的目录名,worktree 匹配成功
- 会话:Codex Resume 终于真能续接了 —— sessionId 从 `session_meta.payload.id` 里取(这是 `codex resume` 接受的 id),不再用文件名 stem(Codex 拒收,然后 fallback 成全新会话)
- 会话:点 Resume 后会先关闭回放抽屉再 pan 到新 terminal,不会出现"新 terminal 生成但被抽屉挡住看不见"的情况
- 左侧栏:折叠态整条竖条都可点击展开 —— 之前只有底部那个小箭头能展开
- Usage:面板尺寸收紧 —— StatCard / Quota / Devices 不会再被撑到远超可读宽度;canvas gap 太窄时仪表盘自动消失,缩回左右栏后重新出现
- Usage:并排卡片高度和横轴 margin 统一对齐;去掉了重复的 section 标题;热力图扩展到整年并在卡片内水平居中

### Changed (zh-CN)
- 布局:左右栏职能对调。Files / Diff / Git / Memory 四个 tab 搬到右侧栏(可拖宽、可折叠),左侧栏专门负责项目管理 + 历史
- 会话:回放从全屏 modal 改成左锚定抽屉,从左栏右边缘划出,支持半屏/全屏两级。历史列表留在左栏持续可见,边看回放边切 session 不用关抽屉

## [0.29.0] - 2026-04-17

### Added
- Terminal: new terminals stick to your preferred size — the first manual resize is learned and used for every subsequent "+ Terminal", regardless of sidebar width or collapse state
- Pet: refreshed capybara sprites with more expressive face, contour, and animation cadence
- Pet: ground shadow + heart/dust particle system for richer visual feedback
- Pet: richer idle behaviors including emotes, walk dust, bobbing question marks, and a spa-yuzu scene
- Pet: offline sprite preview script (`pet-preview`) for inspecting animations without running the app
- Telemetry: event-driven `awaiting_input` detection for Claude and Codex, replacing timer-based polling with signal-driven accuracy
- Hydra: PTY shell pid and capture time now persisted on each assignment run for post-hoc debugging
- Hydra: surfaces `stall_advisory` as a DecisionPoint to the Lead when a worker stops making progress

### Fixed
- Telemetry: first session attach now discards any `ps`-contaminated state left by previous unknown-provider detection
- Telemetry: derived state is reset when a terminal's provider flips from unknown to a known agent, preventing stale indicators
- Telemetry: MCP daemon churn no longer masquerades as agent progress or active tool calls
- Hydra: cleanup guarded against non-Lead callers to prevent orphaned workbench state
- Hydra: dispatch prompt strengthened; skill install failures now surface to the Lead instead of failing silently
- Hydra: watch loop probes PTY liveness directly rather than inferring it from polling cadence

### Changed
- Internal: every timing threshold centralized into `shared/lifecycleThresholds` so behavior adjustments don't require hunting through the codebase

### Added (zh-CN)
- 终端：新建终端会保持你的偏好尺寸——第一次手动调整大小后会被记住，后续每次「+ Terminal」都用这个尺寸，不再被侧边栏宽度或折叠状态影响
- 桌宠：水豚精灵图重绘，面部表情、轮廓、动画节奏更丰富
- 桌宠：新增地面阴影和爱心/灰尘粒子系统，视觉反馈更丰富
- 桌宠：新增更多闲置行为，包括表情动作、走路灰尘、头顶冒问号、柚子温泉场景
- 桌宠：新增离线精灵图预览脚本（`pet-preview`），不启动应用也能查看动画
- 遥测：Claude 和 Codex 的 `awaiting_input` 检测改为事件驱动，替代基于计时器的轮询，更准确
- Hydra：每次分派运行都记录 PTY shell pid 和捕获时间，方便事后排查
- Hydra：当 worker 停止推进时，向 Lead 暴露 `stall_advisory` DecisionPoint

### Fixed (zh-CN)
- 遥测：首次会话接入时会清除之前未知 provider 检测留下的 `ps` 污染状态
- 遥测：当终端 provider 从未知翻转到已知 agent 时会重置派生状态，避免指示器陈旧
- 遥测：MCP 守护进程的抖动不再被误判为 agent 进度或工具调用
- Hydra：清理流程防护非 Lead 调用方，防止遗留 workbench 状态
- Hydra：加强分派 prompt；技能安装失败现在会暴露给 Lead，不再静默失败
- Hydra：watch 循环直接探测 PTY 活性，而非根据轮询节奏推断

### Changed (zh-CN)
- 内部：所有时间阈值集中到 `shared/lifecycleThresholds`，行为调整不用再满代码库找

## [0.28.3] - 2026-04-16

### Added
- Pet: richer telemetry-driven reactions for tool running, tool pending, workflow start/completion/failure, stall, and stuck states

### Fixed
- Keyboard: Cmd/Ctrl+A now scopes "Select All" to the active context, selecting the focused input/editor or the focused terminal buffer instead of the wrong surface
- Pet: suppress repeated completion alerts after a finished terminal has already been seen

### Added (zh-CN)
- 桌宠：接入更丰富的遥测驱动反馈，覆盖工具运行、工具等待、工作流开始/完成/失败、停滞与卡住等状态

### Fixed (zh-CN)
- 键盘：Cmd/Ctrl+A 的“全选”现在按当前焦点上下文生效，会优先选中当前输入框/编辑区，或当前聚焦终端的缓冲区，而不是错误作用到别的区域
- 桌宠：已查看过完成结果的终端不再重复弹出完成提醒

## [0.28.2] - 2026-04-16

### Added
- Pet: attention queue with priority-based terminal notifications, plus attention movement that brings the capybara inside the target terminal instead of parking on the title bar

### Fixed
- Terminal: overview mode (Cmd+E) now keeps single-click focused for immediate typing, uses double-click anywhere on the terminal to zoom back in, and suppresses accidental xterm text selection during overview navigation
- UI: remove the focused terminal side glow and keep the focus state indicated by border only
- Pet: refine capybara sprite shading, contour, detail, and movement sizing to match the larger sprite scale

### Added (zh-CN)
- 桌宠：新增按优先级排队的终端提醒气泡；提醒时水豚会进入目标终端内部，而不是停在标题栏上

### Fixed (zh-CN)
- 终端：修复概览模式（Cmd+E）交互，单击后可立即输入，双击终端任意区域即可放大，并抑制导航时误触发 xterm 文本选区
- UI：移除终端聚焦时两侧的光晕，仅保留边框作为聚焦指示
- 桌宠：优化水豚精灵图的阴影、轮廓、细节和移动尺寸，使其与放大后的 sprite 比例一致

## [0.28.1] - 2026-04-16

### Added
- Canvas: click anywhere on a terminal tile to zoom in when zoomed out (Cmd+E), using fit-all scale as adaptive threshold

### Fixed
- Canvas: commit compact positions to store on label click without drag
- Terminal: prevent stale "Copied" toast from re-appearing on re-mount after zoom-to-fit
- UI: refine terminal focus indicator from hard ring to soft glow
- Focus: make spatial focus cycling (Cmd+]/Cmd+[) worktree-group-aware

### Added (zh-CN)
- 画布：缩小状态下（Cmd+E）单击终端 tile 任意位置即可放大聚焦，阈值基于 fit-all 缩放自适应

### Fixed (zh-CN)
- 画布：点击标签（无拖拽）时正确提交紧凑布局位置
- 终端：修复 zoom-to-fit 后重新挂载时"已复制"提示错误重现
- UI：终端聚焦指示器从硬边框改为柔和光晕
- 聚焦：Cmd+]/Cmd+[ 空间导航现在按 worktree 分组循环

## [0.28.0] - 2026-04-16

### Added
- Git: comprehensive git panel with stash, amend, merge, rebase, tags, remotes, file diff, and hunk staging
- Search: experimental global search (Cmd+K)
- Pet: pixel-art capybara desktop pet (experimental)

### Fixed
- Preview: stop click-to-edit, use button toggle instead
- Sessions: move early return after hooks to fix React rules violation

### Added (zh-CN)
- Git：完整 git 面板，支持 stash、amend、merge、rebase、标签、远程、文件 diff、hunk 暂存
- 搜索：实验性全局搜索（Cmd+K）
- 桌宠：像素风水豚桌面宠物（实验性）

### Fixed (zh-CN)
- 预览：点击编辑改为按钮切换
- 会话面板：修复 hooks 顺序违反 React 规则的问题

## [0.27.8] - 2026-04-15

### Added
- Canvas: summon-style label drag with collision detection — dragging a worktree label repositions it with automatic avoidance of overlapping labels

### Fixed
- Canvas: stop label drag preview update loop that caused unnecessary re-renders
- Canvas: preserve node position while resizing
- Renderer: restore missing getProjectBounds export
- Git panel: initialize viewport height with ResizeObserver on mount to prevent blank bottom area
- CI: rezip-electron requires -o flag for output path

### Added (zh-CN)
- 画布：召唤式标签拖拽，支持碰撞检测 — 拖拽 worktree 标签时自动避让重叠标签

### Fixed (zh-CN)
- 画布：修复标签拖拽预览的无限更新循环
- 画布：调整节点大小时保留节点位置
- 渲染器：恢复 getProjectBounds 导出
- Git 面板：挂载时用 ResizeObserver 初始化视口高度，修复底部空白
- CI：rezip-electron 需要 -o 参数指定输出路径

## [0.27.7] - 2026-04-14

### Added
- Updater: blockmap-based differential downloads for macOS — subsequent updates now download only changed blocks (~3-5 MB) instead of the full ZIP (~120 MB), with automatic fallback to full download on failure
- Hydra: `hydra spawn --role <name>` dispatches any role (not just dev) into an isolated terminal
- Hydra: `hydra scan` convenience command — spawns a janitor role for codebase entropy scanning
- Hydra: role-specific model and reasoning effort are forwarded from role definitions to spawned agents

### Fixed
- Updater: skip directly to the latest version instead of updating through every intermediate release
- Updater: preserve pending update when offline so users can still install an already-downloaded version
- Updater: download to a temp directory so a failed download does not destroy a previously valid pending update
- Canvas: main worktree is no longer dropped when project scanner syncs worktree list
- CI: macOS ZIPs are re-compressed with rezip-electron for efficient differential updates; latest-mac.yml hashes are recomputed after optimization

### Changed
- Hydra: CLI cleanup — consistent reset behavior, cleanup state preservation, SubAgent renamed to Run

### Added (zh-CN)
- 更新器：macOS 基于 blockmap 的差量下载 — 后续更新仅下载变化的块（约 3-5 MB），而非完整 ZIP（约 120 MB），失败时自动回退到全量下载
- Hydra：`hydra spawn --role <name>` 可将任意角色调度到独立终端
- Hydra：`hydra scan` 快捷命令 — 启动 janitor 角色进行代码库熵扫描
- Hydra：角色定义中的 model 和 reasoning effort 会传递给生成的 agent

### Fixed (zh-CN)
- 更新器：直接跳到最新版本，不再逐版本更新
- 更新器：离线时保留已下载的待安装更新，用户仍可安装
- 更新器：下载到临时目录，下载失败不会破坏已有的待安装更新
- 画布：项目扫描器同步 worktree 列表时不再丢失主 worktree
- CI：macOS ZIP 使用 rezip-electron 重压缩以支持高效差量更新；优化后重新计算 latest-mac.yml 的哈希值

### Changed (zh-CN)
- Hydra：CLI 清理 — 统一 reset 行为、cleanup 状态保留、SubAgent 重命名为 Run

## [0.27.6] - 2026-04-13

### Changed
- Hydra: rename Workflow → Workbench, Node → Dispatch — Hydra is now Lead's persistent workbench for multi-role orchestration, not a predefined workflow
- Hydra: remove DAG dependency system (`depends_on`, auto-blocking, cascade reset, node promotion) — Lead sequences dispatches manually and passes context explicitly via `--context-ref`
- Hydra: merge Node + Assignment into Dispatch, eliminating redundant abstraction layers; each dispatch carries inline status
- Hydra: CLI flags renamed (`--workflow` → `--workbench`, `--node` → `--dispatch`)
- Hydra: result contract uses `workbench_id` instead of `workflow_id`
- Hydra: file layout changed from `.hydra/workflows/` to `.hydra/workbenches/`, `nodes/` to `dispatches/`

### Changed (zh-CN)
- Hydra: 重命名 Workflow → Workbench, Node → Dispatch — Hydra 现在是 Lead 的持久化工作台，而非预定义工作流
- Hydra: 移除 DAG 依赖系统（`depends_on`、自动阻塞、级联重置、节点提升）— Lead 手动排序调度，通过 `--context-ref` 显式传递上下文
- Hydra: 合并 Node + Assignment 为 Dispatch，消除冗余抽象层；每个 dispatch 内联状态
- Hydra: CLI 参数重命名（`--workflow` → `--workbench`、`--node` → `--dispatch`）
- Hydra: 结果契约使用 `workbench_id` 替代 `workflow_id`
- Hydra: 文件布局从 `.hydra/workflows/` 变更为 `.hydra/workbenches/`，`nodes/` 变更为 `dispatches/`

## [0.27.5] - 2026-04-11

### Fixed
- Clicking a worktree label on the canvas now also focuses that worktree, so a follow-up `cmd+t` creates the new terminal inside the worktree you just clicked instead of whichever one happened to be focused before. The label click handler now pairs `panToWorktree` with `focusWorktreeInScene`, matching the convention already used by Hub and `cmd+]` / `cmd+[` worktree-level navigation. The LOD project-label fallback (extreme zoom-out) also focuses the first populated worktree, so click-then-`cmd+t` works at every scale

### Fixed (zh-CN)
- 在画布上点击 worktree 标签时，现在会同时把键盘焦点切到该 worktree，这样紧接着按 `cmd+t` 新建的终端会落在你刚刚点击的 worktree 里，而不是上一次焦点所在的 worktree。label 的 click handler 现在会同时调 `panToWorktree` 和 `focusWorktreeInScene`，与 Hub 以及 `cmd+]` / `cmd+[` worktree 级导航的现有约定一致。极远缩放下点击 LOD 模式的项目级合并标签也会聚焦该项目的第一个有内容的 worktree，因此在任何缩放比例下"点了再 cmd+t"都能落到正确位置

## [0.27.4] - 2026-04-11

### Added
- Screen-space worktree label layer: each worktree now shows a pixel-fixed `project / worktree` label anchored to its topmost terminal, scaled-driven so it fades in as you zoom out and collapses to `Project (N)` at extreme zoom-out; hovering any terminal lights up its worktree's label, hovering or clicking a label highlights it and pans the viewport to fit the worktree
- Top-left HUD pill that shows the focused `project / worktree` whenever you're zoomed in past 0.7, so the canvas itself answers "where am I" without forcing the right session panel open
- `wuu` is now a first-class terminal agent type
- `IconButton` and `ConfirmDialog` UI primitives, adopted across the right session panel
- Sessions panel auto-opens the first time a project is added so new users see their newly added project immediately

### Changed
- `cmd+d` is now the strict inverse of `cmd+t`: closing the focused terminal lands focus on the spatial-LEFT row sibling in the SAME worktree (mirroring `cmd+t`'s right-of-focused insertion), and only walks worktree → project → cross-project as fallbacks. Pressing `cmd+t` then `cmd+d` round-trips back to the original focused tile, and you can no longer be silently kicked out of the project you were working in
- The yellow project-name sticker in each terminal header is removed; the new label layer carries that information at a readable size at every zoom
- The Hub focus-level switcher is hidden for now while the underlying level cycling is reworked, since it overlapped the new HUD
- The cluster toolbar is hidden until its layout algorithm is reworked
- Right session panel: project/worktree removal is unified on the new `ConfirmDialog`, with two-step confirm and a `--force` fallback for non-empty worktree removal
- Right session panel: chevrons are semantic `<button>`s with focus-visible rings and proper tablist semantics; left-click on a worktree row toggles expand instead of being conflated with focus

### Fixed
- New terminals now have their tile size recomputed on every create, so the first tile in a fresh worktree always lands at the right dimensions instead of inheriting a stale measurement
- Codex session attach now uses the SessionStart hook for an exact match instead of guessing from polling order
- OpenAI streaming `tool_call` accumulator is realigned with the `openai-node` upstream so partial argument chunks are stitched in the correct order

### Added (zh-CN)
- 屏幕坐标系下的 worktree 标签层：每个 worktree 现在会在它最上方那个终端的上方显示一个 `项目 / worktree` 标签，字号是固定像素大小，跟随画布平移和缩放但本身不会变小；标签会随着缩远渐入显示，缩到极远时会自动合并成 `Project (N)`；hover 任何终端会点亮它所属 worktree 的标签，hover 或点击标签会高亮它并把视口平移到刚好包住该 worktree
- 当画布缩放 ≥ 0.7（你正在某个终端里打字时），左上角会出现一个 HUD pill 显示当前焦点的 `项目 / worktree`，让画布本身回答"我在哪"，不再强迫你打开右侧 session 面板才知道
- `wuu` 现在是一等的终端 agent 类型
- 新增 `IconButton` 和 `ConfirmDialog` 两个 UI 原语，并在右侧 session 面板里推广使用
- 第一次新增项目时，session 面板会自动打开，让新用户立即看到刚添加的项目

### Changed (zh-CN)
- `cmd+d` 现在是 `cmd+t` 的严格逆运算：关闭焦点终端后，焦点会落到**同一个 worktree 内、同一行的左侧邻居**（对应 `cmd+t` 在焦点右边插入新终端），fallback 顺序严格走 worktree → project → 跨项目。连按 `cmd+t`、`cmd+d` 会完全回到原焦点终端；再也不会在你不知情的情况下被踢到别的项目里
- 删除了终端 header 上的黄色项目名贴纸；新的标签层在任何缩放下都能读清楚归属，贴纸不再需要
- Hub 层级切换器临时隐藏，因为和新 HUD 重叠，且底层 focus-level 还在改造
- 集群工具条临时隐藏，等布局算法重做完再恢复
- 右侧 session 面板：项目和 worktree 的删除流程统一到新的 `ConfirmDialog`，提供两步确认；非空 worktree 删除会回退到 `--force`
- 右侧 session 面板：折叠箭头改为语义 `<button>`，带 focus-visible 圈和正确的 tablist 语义；worktree 行的左键点击改为切换展开而不是混淆成 focus

### Fixed (zh-CN)
- 新建终端现在每次都会重新计算 tile 尺寸，避免在一个空 worktree 里第一个终端继承到上次的旧尺寸
- Codex 会话 attach 改为通过 SessionStart hook 精确匹配，不再依赖轮询顺序猜测
- OpenAI 流式 `tool_call` 累加器与上游 `openai-node` 对齐，部分参数 chunk 现在按正确顺序拼接

## [0.27.3] - 2026-04-10

### Fixed
- Dragging the left sidebar width no longer force-zooms the focused terminal back to fit-scale when the canvas is in plain (non zoom-focus) focus mode; the resize cleanup now consults the shared viewport focus state and only re-fits the viewport when the user is actually in zoom-focus mode

### Changed
- The "zoomed out vs zoom-focused" flag previously kept as a local ref inside the keyboard shortcut hook is now lifted into a shared `viewportFocusStore`, so any surface that mutates the viewport (sidebar resize today, future panels tomorrow) reads the same source of truth instead of guessing the mode

### Fixed (zh-CN)
- 在“仅聚焦”（非放大聚焦）模式下拖动左侧栏宽度，不再强制把当前聚焦终端重新放大充满视口；拖动结束后的清理逻辑会读取共享的视口聚焦状态，只有在真正处于放大聚焦模式时才会重新 fit 视口

### Changed (zh-CN)
- 原本只活在键盘快捷键 hook 里的 `zoomedOutTerminalIdRef` 已提升为共享的 `viewportFocusStore`，让所有会改动视口的入口（当前是侧栏拖动，未来其它面板）都从同一份状态读取焦点模式，而不是各自猜测

## [0.27.2] - 2026-04-11

### Added
- Terminal tiles can now use the first real user prompt from telemetry as the default title, so new Codex/agent sessions are easier to distinguish in the canvas and sessions panel

### Fixed
- Telemetry title extraction now skips injected context so agent terminals do not pick a synthetic bootstrap message as the visible title
- Sessions wait one poll cycle before accepting Codex session data and reject the baseline session, reducing false-positive terminal matches during initial discovery
- Terminal resize handles now appear on hover instead of only on selected tiles, making free-resize discoverable without bringing back the always-on frame
- Cmd+T placement now anchors from the focused terminal when possible, keeping new terminals closer to the user’s current working area

### Added (zh-CN)
- 终端瓦片现在可以把遥测中的第一条真实用户消息作为默认标题，因此新的 Codex/agent 会话在画布和会话面板里更容易区分

### Fixed (zh-CN)
- 遥测标题提取现在会跳过注入的上下文，避免 agent 终端把启动时的合成引导消息显示成可见标题
- 会话发现现在会先延后一轮轮询再接受 Codex 会话数据，并过滤基线会话，减少初始化阶段的误匹配
- 终端尺寸调节手柄改为 hover 时显示，而不是只在选中 tile 时显示，让自由调整尺寸更容易被发现，同时不再恢复常驻外框
- Cmd+T 放置新终端时会优先以当前聚焦终端为锚点，让新 terminal 更接近用户当前的工作区域

## [0.27.1] - 2026-04-11

### Fixed
- Terminal resize handles and the surrounding node outline no longer stay visible on every tile all the time; the resizer now appears only for the selected terminal, removing the always-on blue frame from the canvas
- Closing a terminal with cmd+d now re-zooms to the next focused terminal when the canvas is in normal zoomed-in navigation mode, instead of only panning and leaving the viewport scale behind

### Fixed (zh-CN)
- 终端尺寸调节手柄和外围节点描边不再常驻显示在每个 tile 外侧；现在只有选中该终端时才显示，去掉了画布上一直存在的蓝色外框
- 在普通聚焦导航模式下，用 cmd+d 关闭终端后，现在会重新缩放聚焦到下一个终端，而不是只平移视口导致缩放状态残留

## [0.27.0] - 2026-04-10

### Added
- Free resize of terminal tiles: drag any corner or edge of a terminal node to reshape it live; the inner xterm refits cols/rows on release
- Double-click the terminal header to zoom-to-fit that terminal (restored after the flat-canvas refactor, now respects the tile's current freely-resized dimensions)
- Clicking a worktree or project row in the session panel activates it, so a subsequent cmd+t targets that row without having to click back on the canvas first
- Right-clicking a session panel row also activates it before opening the context menu so cmd+t after dismissing the menu still lands on the right row
- Viewport-aware grid placement for cmd+t: new terminals now fill the visible canvas row-major (top-left → bottom-right), stepping past user-resized wide tiles instead of getting stuck behind them; the old rightmost-sibling anchor is kept as a fallback only when the viewport is saturated or smaller than a default tile
- Spatial (y asc, x asc, id) navigation order shared between cmd+] / cmd+[ and cmd+d's "next focus after close", so prev/next and post-close focus both follow what the user sees on screen instead of the array insertion order that only made sense on the old grid layout

### Changed
- cmd+t no longer stacks new terminals vertically below the worktree's bounding box; the no-parent placement path anchors off the rightmost sibling first (when the viewport grid is unavailable) instead of its bottom
- Session panel row click only activates the row; collapse/expand is now a dedicated chevron button so the two gestures don't stomp on each other

### Fixed
- cmd+d lands focus on the spatial next terminal to match cmd+] / cmd+[, instead of whichever terminal happened to be array-adjacent inside the same worktree
- Restored CLI tiles fall back to a default shell when the original CLI process is already gone during session rehydration, instead of leaving a dead tile behind

### Removed
- cmd+1 / cmd+2 / cmd+3 / cmd+4 tile-size presets (tileSizeDefault / tileSizeWide / tileSizeTall / tileSizeLarge): the hardcoded 640x480 / 1288x480 / 640x968 / 1288x968 dimensions ignored the adaptive tileDimensionsStore and interacted badly with focus zoom. Free NodeResizer drag-resize replaces them end-to-end. Removed shortcut definitions on both mac and win/linux defaults, the handler loop, the SettingsModal / ShortcutHints rows, the en/zh i18n strings, and the now-unused updateTerminalSizeInScene action. The localStorage migration helper strips any leftover span* / tileSize* keys on load

### Added (zh-CN)
- 终端瓦片支持鼠标自由调整尺寸：拖动节点四角或四边即时改变大小,释放后 xterm cols/rows 自动重新适配
- 双击终端顶部标题栏聚焦放大该终端（在自由画布重构之后补回,现在会按照 tile 当前的自由尺寸计算缩放）
- 在右侧会话面板点击某个 worktree 或 project 行会把它激活,接着按 cmd+t 就会在对应行下建新终端,不用再切回 canvas 点一下
- 右键会话面板的行时也会先激活所在行再弹出菜单,避免关闭菜单后 cmd+t 还落到之前那一行
- cmd+t 的新终端放置改为感知视口的行优先网格填充（左上 → 右下）：遇到用户自由 resize 出来的宽胖 tile 会跳过它继续在同一行放置,视口塞满或太小时才回退到 rightmost-sibling 锚点
- cmd+] / cmd+[ 和 cmd+d 关闭后的"下一个焦点"统一改成空间顺序（按 y 升序再按 x 升序,同位置用 id 做稳定 tiebreaker）,和屏幕上看到的前后关系一致,不再跟随数组创建顺序

### Changed (zh-CN)
- cmd+t 不再把新终端堆到 worktree 包围盒下方;没有 parent 的情况在视口网格不可用时会锚到 rightmost sibling 的右边,而不是底部
- 会话面板的行点击只触发激活,折叠/展开归还给独立的 chevron 图标,两个动作不再互相干扰

### Fixed (zh-CN)
- cmd+d 关闭焦点终端后的新焦点改为空间顺序上的下一个,和 cmd+] / cmd+[ 的语义对齐,不再跳到数组里的创建顺序邻居
- 恢复会话时如果原来的 CLI 进程已经退出,现在会自动落回一个默认 shell,而不是留下一个死 tile

### Removed (zh-CN)
- 删除 cmd+1/2/3/4 的 tile-size 预设快捷键（tileSizeDefault / tileSizeWide / tileSizeTall / tileSizeLarge）：硬编码的 640x480 / 1288x480 / 640x968 / 1288x968 完全忽略自适应的 tileDimensionsStore,并且和聚焦缩放有互相干扰。自由拖拽节点手柄调整尺寸已经完整替代这套快捷键。相关的 mac 和 win/linux 键位定义、handler 循环、SettingsModal / ShortcutHints 显示行、en/zh i18n 字符串、以及无人引用的 updateTerminalSizeInScene action 全部一并删除;localStorage 里遗留的 span* / tileSize* 键会在加载时自动清理

## [0.26.0] - 2026-04-10

### Added
- Free canvas layout: terminals are now flat top-level ReactFlow nodes that can be freely positioned, replacing the nested project/worktree containers
- Clustering toolbar with rule picker (by project / worktree / type / status / custom tag) and an undo for the last cluster
- Custom Tags… popover on each terminal for managing user tags
- Auto-placement for newly created terminals so they land in a free spot on the canvas
- Collision resolver to nudge tiles apart when they overlap (also applied when unstashing)
- Add Project Folder entry in the canvas right-click menu and a + button in the session panel header
- Inline + button on session panel rows for creating a new terminal in that project/worktree
- Hover × button to remove a non-main worktree directly from the session panel
- Hover × button to close a single terminal directly from its session panel card
- Remove Project entry in the project context menu (panel-only removal, files untouched)
- Delete Project from Disk… entry with a typed-name confirmation modal that calls a guarded `project:delete-folder` IPC
- Auto-migration from legacy v1 (nested) snapshots into the free canvas layout on load
- End-to-end integration test suite for the free canvas

### Changed
- Session panel strings (context menus, notifications, delete-project modal) are fully internationalized; added panel_* keys to en/zh dictionaries
- Worktree row now exposes Remove via the hover × button instead of a right-click menu
- Canvas right-click menu uses the shared ContextMenu component for consistency
- Shortcut identifiers renamed from span* to tileSize* (existing keybinds preserved)

### Fixed
- Popovers (canvas right-click menu, cluster dropdown) no longer stay stuck open: dismiss listeners now run in the capture phase so React Flow's stopPropagation can't swallow them
- Cluster toolbar now positions itself below the toolbar and respects the right-panel inset
- Terminal tile border restored after the free-canvas flatten refactor
- Session panel now shows projects and worktrees that have no terminals
- Cluster toolbar gained Escape-to-close support

### Removed
- Dead grid-pack helpers superseded by the free canvas layout
- Orphaned compactFocusedProject shortcut

### Added (zh-CN)
- 自由画布布局：终端改为 ReactFlow 顶层节点，可在画布任意位置自由摆放，不再使用嵌套的项目/工作树容器
- 集群工具栏，支持按项目 / 工作树 / 类型 / 状态 / 自定义标签聚类，并可撤销上一次聚类
- 终端 Tags… 弹层，用于管理自定义标签
- 新建终端时自动放置到空闲位置
- 终端瓦片重叠时的碰撞偏移（取出暂存时也会应用）
- 画布右键菜单新增 "Add Project Folder" 入口；会话面板顶部新增 + 按钮
- 会话面板各行增加内联 + 按钮，可在该项目 / 工作树下快速新建终端
- 会话面板支持 hover 时显示 × 按钮直接移除非 main worktree
- 会话面板的终端卡片支持 hover 时显示 × 按钮直接关闭终端
- 项目右键菜单新增 "Remove Project"（仅从面板移除，磁盘文件不动）
- 项目右键菜单新增 "Delete Project from Disk…"，需在弹窗中输入项目名确认，主进程 `project:delete-folder` IPC 已加路径安全护栏
- 加载旧版 v1（嵌套）快照时自动迁移到自由画布布局
- 自由画布的端到端集成测试套件

### Changed (zh-CN)
- 会话面板的所有文案（右键菜单、通知、删除项目弹窗等）已完成国际化，新增 panel_* 键到 en/zh 字典
- Worktree 移除入口从右键菜单改为 hover 时的 × 按钮
- 画布右键菜单改为复用共享的 ContextMenu 组件
- 快捷键标识符从 span* 重命名为 tileSize*（已有键位保持不变）

### Fixed (zh-CN)
- 画布右键菜单和集群下拉菜单不再卡住打不掉：dismiss 监听器改在 capture 阶段触发，避免被 React Flow 的 stopPropagation 吞掉
- 集群工具栏现在放在工具栏下方，并尊重右侧面板的内边距
- 修复自由画布扁平化重构后丢失的终端瓦片边框
- 会话面板现在会显示没有终端的项目和工作树
- 集群工具栏新增 Escape 关闭

### Removed (zh-CN)
- 删除自由画布之后已无用的 grid-pack 辅助代码
- 删除已无引用的 compactFocusedProject 快捷键

## [0.25.23] - 2026-04-09

### Changed
- Separated terminal focus semantics from viewport zoom semantics:
  - Clicking a terminal now keeps focus highlight without forcing viewport zoom.
  - Cmd+E now toggles zoom state while keeping terminal focus highlight.
- Cmd+T and Cmd+D now preserve current zoom scale and only pan the viewport.
- In non-zoomed mode, Cmd+[ and Cmd+] now preserve scale and only pan to the previous/next focused terminal.

### Changed (zh-CN)
- 终端聚焦语义与视口缩放语义已拆分：
  - 点击终端仅保留聚焦高亮，不再强制缩放视口。
  - Cmd+E 改为切换缩放状态，同时保留终端聚焦高亮。
- Cmd+T 与 Cmd+D 现在保持当前缩放比例，仅平移视口。
- 在非放大模式下，Cmd+[ 与 Cmd+] 现在保持缩放比例，仅平移到上一个/下一个聚焦终端。

## [0.25.22] - 2026-04-09

### Fixed
- Sessions panel terminal ordering is now stable within project/worktree groups instead of dynamically reordering by activity updates

### Fixed (zh-CN)
- 会话面板在项目/工作树分组内的终端顺序改为稳定顺序，不再随活动更新动态重排

## [0.25.21] - 2026-04-09

### Added
- Worktree management now supports create/remove routes in the Electron API server and IPC bridge
- Added right-click "New Worktree..." and "Remove Worktree" menus in the sessions project tree and canvas project/worktree headers

### Added (zh-CN)
- Electron API server 与 IPC bridge 新增工作树创建/删除能力
- 会话项目树与画布项目/工作树标题支持右键菜单（"New Worktree..."、"Remove Worktree"）

### Fixed
- New Worktree creation now uses an inline branch-name popover instead of system prompt, keeps the popover onscreen, and closes when clicking outside
- Summary title updates now respect toggle state and ignore stale async writes

### Fixed (zh-CN)
- 创建工作树改为内联分支名输入弹层，不再依赖系统 prompt；弹层会保持在可视区内，点击空白处可关闭
- Summary 标题更新现在遵守开关状态，并忽略过期的异步写入

## [0.25.20] - 2026-04-09

### Fixed
- Awaiting input detection now works reliably: fixed snapshot push failure when the 5s timer fires, and prevented late JSONL session events from clobbering the awaiting_input state
- Sessions panel keeps focused terminals visible in the project tree instead of hiding them
- Panel turn elapsed timer now counts from actual turn start instead of showing zero

### Fixed (zh-CN)
- 等待交互检测现已可靠工作：修复 5 秒定时器触发后快照未推送的问题，并防止延迟到达的 JSONL 会话事件覆盖 awaiting_input 状态
- 会话面板的项目树中不再隐藏当前聚焦的终端
- 面板的 turn 耗时计时器现在从实际 turn 开始时间计算，而非显示为零

### Fixed
- Pinch-to-zoom no longer triggers on focused terminal tiles

### Fixed (zh-CN)
- 聚焦终端不再响应双指缩放手势

## [0.25.19] - 2026-04-08

### Fixed
- Sessions panel now shows the provider name (e.g. "Claude", "Codex") instead of generic "Terminal" when no custom title is set

### Fixed (zh-CN)
- 会话面板在终端没有自定义标题时，显示 provider 名称（如 "Claude"、"Codex"）而非通用的 "Terminal"

## [0.25.18] - 2026-04-08

### Added
- Sessions panel now uses a tree layout grouped by Project → Worktree → Terminal, replacing the flat status-based grouping
- Terminal tile header shows the project name instead of the telemetry badge
- Awaiting input detection: when an AI agent (Claude Code / Codex) waits for user interaction (tool approval, answering questions, plan review) for more than 5 seconds, the sessions panel shows a red "Awaiting input" status instead of the orange "Running" status (WIP — detection may not trigger in all cases)

### Added (zh-CN)
- 会话面板改为按 项目 → Worktree → 终端 的树形结构分组，替代原来的扁平状态分组
- 终端标题栏显示项目名称，移除遥测徽章
- 等待交互检测：当 AI 代理（Claude Code / Codex）等待用户交互（工具批准、回答问题、计划审批）超过 5 秒时，会话面板显示红色"等待交互"状态，而非橙色"运行中"（WIP — 部分场景下可能未触发）

## [0.25.17] - 2026-04-07

### Fixed
- File tree now shows dotfiles and previously hidden directories (node_modules, dist, build, out); only .git is hidden

## [0.25.16] - 2026-04-07

### Fixed
- Viewport focus switching no longer produces a zoom bounce effect; animation uses JS frame interpolation instead of xyflow's smoothstep
- Closing the focused terminal with Cmd+D now pans the viewport to the adjacent terminal
- Plain shell terminals no longer show as "Thinking" / "PROGRESSING" in the sessions panel and tile badge
- Live xterm containers no longer capture scroll wheel events intended for the canvas

## [0.25.15] - 2026-04-07

### Changed
- Restored the right sidebar Sessions panel interaction model to match v0.25.12 (focused/attention/progress grouping, inspector trace, jump-to-terminal flow)
- Worktree focus navigation now applies focus before viewport pan so focus-switch animation behavior matches v0.25.12

### Fixed
- Codex sessions in `in_turn` state are no longer treated as indefinitely progressing when session events are stale
- Session scanner now downgrades stale `generating`/`tool_running` history entries to `idle` to avoid misleading live-state labels

## [0.25.14] - 2026-04-07

### Added
- Git status badges in file tree: VS Code-style letter badges (M, U, A, D, R, C) with color-coded file names and folder dot indicators
- File name coloring matches git status (yellow=modified, green=untracked/added, red=deleted)

## [0.25.13] - 2026-04-07

### Added
- Inject Codex CLI lifecycle hooks (PreToolUse, PostToolUse, SessionStart, Stop, UserPromptSubmit) for real-time telemetry via Unix socket
- Auto-enable `codex_hooks` feature flag in `~/.codex/config.toml` on skill install
- Parse additional Codex JSONL events (exec_command, patch_apply, web_search, mcp_tool_call, turn_started, turn_complete, error) as telemetry fallback layer
- Surface `task_status` and `active_tool_calls` in telemetry UI

### Fixed
- `deriveTelemetryStatus` no longer falsely reports `stall_candidate` when Codex is doing long inference or has active tool calls
- Hook-driven session attachment now preserves the registered terminal provider instead of hardcoding to "claude"

### Changed
- Simplified main-brain telemetry polling instructions to trust `derived_status` and `task_status` as primary decision signals

## [0.25.12] - 2026-04-06

### Fixed
- Pan viewport after closing focused terminal

## [0.25.11] - 2026-04-06

### Fixed
- Stashed terminals no longer affect worktree and project sizing, terminal packing, or drag reordering calculations

## [0.25.10] - 2026-04-06

### Changed
- Offscreen unfocused terminals now park their live runtime while tile rendering stays tied to actual viewport visibility

### Fixed
- Parked terminal previews no longer break on ANSI escape boundaries and resumed terminals now recover more reliably without unnecessary resize, font, or WebGL churn
- PTY login shell environment seeding now strips host-session variables like `TERM_PROGRAM`, `CODEX_*`, and `P9K_*` before spawning the shell

## [0.25.9] - 2026-04-05

### Fixed
- Bundled skills are now available to Codex after app startup, including `challenge`, `hydra`, `investigate`, and `using-tacit`
- Skill discovery now scans both Codex and Claude skill directories and supports both `SKILL.md` and `skill.md`
- Bundled skill installation no longer depends on CLI registration succeeding first

## [0.25.8] - 2026-04-05

### Changed
- Sessions in the right sidebar are now grouped by current canvas visibility, recent activity, and history, with on-canvas sessions prioritized ahead of off-canvas sessions
- Session cards now show shorter activity labels instead of raw long command paths

### Fixed
- Duplicate session entries are now deduplicated before the sessions panel updates

## [0.25.6] - 2026-04-05

### Changed
- Sessions in the right sidebar are now grouped by current canvas visibility, recent activity, and history, with on-canvas sessions prioritized ahead of off-canvas sessions
- Session cards now show shorter activity labels instead of raw long command paths

### Fixed
- Duplicate session entries are now deduplicated before the sessions panel updates

## [0.25.5] - 2026-04-05

### Fixed
- Release builds no longer fail when Codex session discovery imports `node:sqlite`; the SQLite dependency is now loaded lazily in the Electron main process path

## [0.25.4] - 2026-04-05

### Changed
- Git commit input is now centered for cleaner presentation

### Fixed
- Global app shortcuts now stop leaking into terminals and use better default mappings on Windows and Linux
- Codex session attach and discovery are more reliable by using the Codex state database
- Downloaded terminal fonts now switch correctly on Windows by loading valid `file:///` font URLs

## [0.25.3] - 2026-04-05

### Fixed
- Windows app startup no longer fails when the hook receiver tries to bind a Unix `.sock` path; it now uses a Windows named pipe
- App startup now degrades safely if the hook receiver cannot start, instead of blocking the main window from opening

## [0.25.2] - 2026-04-05

### Added
- Automatic CLI integration on first app launch, including Codex/Claude skill installation

### Changed
- Settings modal toggles and status text polished for more stable async feedback and localized copy

### Fixed
- Hidden unfinished agent message bubble from the app UI
- CLI integration toggle now respects explicit user opt-out while still allowing manual re-enable

## [0.25.0] - 2026-04-03

### Added
- Live sessions panel and session replay in right sidebar
- Session scanner with managed session discovery
- Session store with IPC subscription
- Right panel tab system with Usage and Sessions tabs
- i18n for sessions panel and replay view

### Fixed
- Race guard, error handling, async IO, and user prompt issues (challenge findings)
- Summary CLI stderr capture increased from 200 to 500 chars for better error diagnostics

### Changed
- Stable socket path for hook receiver

## [0.24.2] - 2026-04-03

### Fixed
- Terminal white screen on spawn and after layout changes: runtime-side `usesAgentRenderer` guard blocked xterm attachment for claude-type terminals
- Instrument WebGL context loss with toast notification and localStorage counter for observability

## [0.24.1] - 2026-04-03

### Fixed
- Terminal white screen: xterm never created because containerRef was null when useEffect ran; switched to callback ref so container availability triggers attachment

## [0.24.0] - 2026-04-03

### Added
- Challenge gate: 4 parallel adversarial workers review evaluator success verdicts before completing Hydra workflows
- Evaluator skepticism rules: independent assessment before reading implementer claims, no-evidence-no-pass, default to fail when uncertain

### Changed
- Browse CLI is now mandatory for Hydra evaluator UI verification (Playwright/Puppeteer/Cypress as fallback only)
- QA skill added to evaluator skill set

### Fixed
- Browse CLI missing from Linux symlink registration (CLI_NAMES)

## [0.23.0] - 2026-04-02

### Added
- Claude Code headless driver via stream-json protocol
- AgentRenderer component suite with theme, status bar, error handling, and auto-scroll
- Agent output rendered inside TerminalTile on canvas
- Slash command autocomplete in agent input box
- Instant slash command loading via filesystem scan
- Session resume across app restarts
- Streaming event coverage for agent messages
- Smooth LERP zoom on Cmd+scroll

### Fixed
- IME composition guard for agent input
- Agent mousedown propagation and canvas event isolation (nopan/nodrag/nowheel)
- IPC key separated from Claude Code session ID
- Non-blocking agent start with ref-stable event subscription
- Canvas zoom broken by undefined constant reference

## [0.22.0] - 2026-04-02

### Added
- Auto-compact worktrees after user opts in via Cmd+Shift+G

### Fixed
- Toolbar workspace name overlapping control buttons on narrow windows

## [0.21.0] - 2026-04-02

### Added
- Hook-first agent observation: push-based telemetry replaces 2s polling as primary state source
- Hook script hardening: 10s timeout, single retry on connection failure, error logging to tmpdir
- HookReceiver health metrics (eventsReceived, parseErrors, lastEventAt) exposed via IPC
- Hook-based CLI type upgrade: shell terminals auto-detected as Claude via SessionStart hook
- Event-driven auto-summary triggered on turn completion instead of 10-minute scan
- Missed hook event detection via pendingPreToolUse tracking with console warnings
- Adaptive telemetry polling: 5s fast fallback when push events go silent, 30s when healthy

### Fixed
- foreground_tool guard uses semantic pendingPreToolUse flag instead of 5s time window
- Stale pendingPreToolUse auto-resets after 5 minutes when CC crashes without PostToolUse
- Turn completion deduplication prevents double-firing from session watcher and hook listener
- Process polling reduced from 3s to 15s; session file polling from 2s to 10s
- SessionWatcher fallback polling relaxed to 60s delay / 30s interval

## [0.20.0] - 2026-04-02

### Added
- SuperHydra P0/P1 agent runtime with filesystem tools, model registry, cost tracking, compaction, o-series adaptation, streaming, fallback model, tool hooks, context injection, and session persistence
- API key encryption at rest via Electron safeStorage
- Approval bridge with policy-based auto-approve and escalation
- JSONL session persistence with append-only transcript and resume
- Composable pre/post tool hooks with permission decisions
- Fallback model and max_output_tokens recovery with progressive retry
- OpenAI o-series adaptation with max_completion_tokens, developer role, reasoning_effort
- Auto-compaction with circuit breaker
- Cost/budget tracking with per-turn USD calculation
- Error categorization and loop-level retry
- Static model capability registry
- ReadFile, GlobFile, GrepFile read-only filesystem tools for agent
- Async/background tool execution with pending task registry
- Structured coordinator system prompt builder
- Challenge skill
- Hydra telemetry enrichment and retry for agent watch
- Hydra watch support for spawned agents

### Fixed
- Network errors classified as retryable; compaction same-size loop guarded
- 5 agent review-round bugs: cost model, approval crash, callback imbalance, stale context, dead code
- currentModel passed to provider.stream() so fallback model switch takes effect
- Consecutive same-role messages merged in Anthropic conversion
- Synchronous settled flag for pending task detection
- Provider-level retry removed to eliminate double retry
- HTTP 413 categorized as prompt_too_long
- tacit-hook.mjs moved to skills/scripts/ to match registered path
- Hydra spawn uses hydra list instead of hydra watch

## [0.19.0] - 2026-04-02

### Added
- Smooth stepless zoom and pan with lerp interpolation for fluid canvas navigation
- OpenAI-compatible provider and provider preset definitions for agent runtime
- Agent session isolation, horizontal tab bar, stop button, and auto-scroll active tab
- IPC handlers, preload bridge, and AgentService for main-process agent runtime
- Summarizing indicator in terminal title bar
- CC hook-based lifecycle monitoring pipeline with StopFailure API error detection
- Versioned manifest for skill lifecycle management
- Scrollback buffer increased from 5k to 50k lines

### Fixed
- Stashed terminals excluded from keyboard focus cycle and panToTerminal layout
- Native select replaced with custom dropdown for provider picker
- Hub pointer events passed through container to terminal below
- Collapsed hub dropdown no longer blocks terminal title bars
- Text cursor wildcard selector reverted to fix cursor override
- Stale customTitle cleared when session changes
- Summary OAuth auth fixed by replacing --bare with --no-session-persistence
- Socket bind awaited and fallback timer stored on hook runtime
- cleanupOldHydraSymlinks no longer deletes newly-created hydra symlink

### Changed
- Agent migrated to unified provider config model

## [0.18.0] - 2026-04-01

### Added
- Agent runtime: BYOK orchestration engine based on async generator loop with streaming tool_use cycle
- Anthropic BYOK provider with streaming, retry, and abort support
- 9 Tacit orchestration tools: CanvasState, Diff, Telemetry, ProjectManage, WorktreeManage, TerminalManage, HydraWorkflow, HydraAgent, BrowseAction
- HTTP client for tools with 3-tier connection resolution and exponential backoff retry
- Floating agent bubble UI: collapsible chat panel with drag, 8-direction resize, ESC to close
- Agent bubble Zustand store for message and task state management
- Terminal auto-summary: AI-generated one-line summaries with session resume and locale-aware prompts

### Fixed
- Auto-summary: skip Hydra sub-agent terminals, increase interval to 10min, skip already-summarized
- Terminal: focus terminal after file drop from file tree

## [0.17.1] - 2026-04-01

### Fixed
- Text selection in terminal top-left area: xterm v6 scroll shadow overlays intercepted mouse events, and mousedown bubbled to Canvas pan handler

## [0.17.0] - 2026-04-01

### Added
- Terminal stash box: park running terminals and restore them later with PTY kept alive
- Drag-to-stash: drag a terminal past its worktree boundary to stash it
- Right-click context menu "Stash" action on terminal tiles
- StashBox panel (bottom-right) to manage stashed terminals
- Browse tool: headless Chromium sub-package with CLI client and HTTP daemon
- Browse commands: navigation, interaction, screenshots, snapshots, cookies
- QA skill for browser-based testing workflows
- File tree watcher: per-directory fs.watch with IPC bridge
- Rescan watched directories on window focus
- Investigate, security-audit, and code-review skills

### Improved
- CLI type detection runs on fixed 1-second interval instead of 3-second idle debounce, no longer blocked by active output
- Stashed terminals stay in worktree with TerminalRuntimeHandle mounted (same as collapse), preventing PTY interruption
- Remaining terminals reflow when a sibling is stashed

### Fixed
- xterm v6 text cursor override
- Canvas willChange hit-test offset during animation
- Keyboard Backspace terminal delete now requires confirmation
- React state updater side effect in file tree hook
- xterm scrollToBottom crash on disposed instance during restore

## [0.16.14] - 2026-03-31

### Added
- Detect Codex bypass state (approval_policy + sandbox_policy) from session JSONL

### Improved
- Scan JSONL backwards in 64KB chunks (up to 512KB) instead of fixed tail read

## [0.16.13] - 2026-03-30

### Fixed
- Read Claude permissionMode from session JSONL to persist bypass permissions across restarts
- Refresh Claude sessionId and permissionMode before save to capture /resume switches

## [0.16.11] - 2026-03-30

### Fixed
- Persist CLI auto-approve flag (e.g. --dangerously-skip-permissions) across app restarts

### Improved
- Stagger non-focused PTY spawns on restore to reduce fork storm

## [0.16.10] - 2026-03-30

### Added
- Click collapsed sidebar to expand, with hover highlight
- Enable autoplay on welcome overlay

## [0.16.9] - 2026-03-30

### Fixed
- Minimized terminal tile showing xterm content over header instead of title bar with restore button

## [0.16.8] - 2026-03-30

### Fixed
- Resolve worktree overlaps when tile dimensions change (window resize, sidebar drag)

## [0.16.7] - 2026-03-30

### Added
- "Don't remind" option in Hydra setup popup to suppress per-project prompts for the session

## [0.16.6] - 2026-03-30

### Added
- Agent terminal freeze during sidebar drag — xterm stays frozen at pre-drag size with zero PTY resize, zero flicker; commits one fit on drag-end
- Buffer snapshot and reflow engine for agent terminals

### Fixed
- Skip redundant focus dispatch in panToTerminal when terminal is already focused
- Account for left panel inset in canvas coordinate transforms (box select, family tree overlay, viewport calculations)

## [0.16.5] - 2026-03-30

### Fixed
- Left panel resize handle sticking after pointer capture loss

## [0.16.4] - 2026-03-30

### Added
- Dynamic terminal tile aspect ratio based on available viewport size
- Manual check-for-updates button in settings

### Fixed
- Skip collapsed/minimized terminals in focus navigation
- Prepend space before dropped file path in PTY input
- Destroy orphaned PTYs on renderer reload to prevent FD leak
- Recompute terminal position on focus to avoid stale geometry after sidebar resize
- Improve markdown preview readability and visual hierarchy

## [0.16.3] - 2026-03-29

### Fixed
- Kill process group before removing PTY instance on resize error
- Restrict token and device-id file permissions to owner-only
- Resolve theme-related visual issues across multiple components
- Add 8px inset to terminal tiles within worktree containers
- Remove selection outline from terminal tiles
- Do not trigger onOpenFile when deselecting a memory graph node
- Register welcome drag listeners on step 4 instead of step 3
- Add try/catch to login() to prevent permanent loginPending lock
- Remove terminal tile border classes and inner padding
- Remove terminal tile border and light-only box-shadow
- Deduplicate SessionStart hook by script name to prevent dev/prod double registration
- Account for left sidebar in viewport centering calculations

## [0.16.2] - 2026-03-29

### Fixed
- Left panel tabs collapse to icons only when panel width is narrow, preventing text wrapping to two lines

## [0.16.1] - 2026-03-29

### Fixed
- Memory SessionStart hook now registered in Claude Code settings.json with absolute path (plugin hooks.json alone was not loaded by Claude Code)

## [0.16.0] - 2026-03-29

### Added
- Memory enhancement plugin: SessionStart hook injects explicit references and time-sensitive warnings into Claude Code context
- Enhanced memory index generator: extracts cross-file markdown links and expired date detection
- `GET /api/memory/index` API endpoint for hook integration
- Memory Graph navigation skill: instructs agent to follow references and verify stale memories
- Auto-enable Tacit plugin in Claude Code settings.json on startup (required for hooks)
- OS file drop into project file tree with drag-and-drop copy
- Auto-expand collapsed left panel and directories on OS file drag hover

### Fixed
- Hook script reads both dev/prod port files and bypasses proxy for localhost
- Shell injection in hook script prevented via stdin parameter passing
- Render loop no longer rebuilds on hover/select state changes (uses refs)
- MEMORY.md read and watch callback exceptions caught to prevent main process crash
- Regex lastIndex reset between nodes in date expiry detection
- Worktree root directory no longer exposed to rename/delete in file tree context menu
- Path traversal in rename/mkdir/createFile blocked by basename validation
- Windows backslash and drive letter paths handled in memory directory derivation
- PreviewContent saveAndExit no longer gets stuck on write failure
- Dead `memory:read-file` IPC removed, CSS variables cached to avoid per-frame getComputedStyle

## [0.15.1] - 2026-03-29

### Fixed
- Memory graph background now matches panel surface color instead of being too dark
- Tooltip opacity rendering fixed for Tailwind v4 compatibility

## [0.15.0] - 2026-03-29

### Added
- Memory tab in left panel: visualize Claude Code memory files as a force-directed knowledge graph
- Graph features: theme-aware colors, multi-level emphasis on hover/select, glow effects, arrow edges, hover tooltip
- Live memory graph updates via fs.watch when memory files change
- Click memory node to open in Preview tab
- Click-to-edit for all text/markdown files in Preview (auto-save on blur, ⌘S save, Esc cancel)
- General `fs:writeFile` IPC with content comparison to avoid unnecessary writes

### Fixed
- Preview close now returns to originating tab (Memory or Files) instead of always Files
- Canvas resize flicker eliminated by deferring resize to render loop
- File writes skip when content unchanged, preserving mtime for accurate freshness signals

## [0.14.0] - 2026-03-28

### Added
- Headless runtime: Electron-free Node.js runtime enabling Hydra to run inside cloud VMs (project-store, api-server, heartbeat, artifact-collector)
- Dynamic panel-aware centering: focused terminals stay centered between both panels regardless of panel state
- Real-time re-center during left panel resize drag
- Left panel markdown preview with source toggle
- Hydra setup popup replacing inline banner
- Persistent Hydra status banner replacing transient toast
- Auto-check Hydra toolchain status on project focus
- Hydra sub-agents default to auto-approve

### Fixed
- Viewport scale calculation now accounts for left panel width, preventing terminal occlusion
- Panel resize re-center uses immediate viewport update for smooth tracking
- Suppress stale copied toast on terminal remount
- Prevent selection jump when mouse re-enters terminal during zoom

## [0.13.0] - 2026-03-28

### Added
- Hydra plan approval gate: `--approve-plan` flag pauses workflow after planner for user review
- `hydra approve` command to continue approved plans to implementation
- `hydra revise --feedback "..."` command to re-run planner with structured feedback
- Human-in-the-loop plan cycle: user → main brain → planner → review → revise/approve → implement → evaluate

### Fixed
- Hydra requeue now only deletes done marker, preserving result.json for downstream agents (evaluator findings for implementer, old plan for revised planner)
- Git panel graph rail tightened to shift visual weight toward text

## [0.12.1] - 2026-03-27

### Fixed
- PTY leak: terminal destroy now sends SIGHUP to the entire process group instead of SIGTERM to the shell only, preventing orphaned Claude CLI and MCP server processes from accumulating and exhausting the system PTY limit
- Quota panel: show error state instead of hiding the section on fetch failure

## [0.12.0] - 2026-03-27

### Added
- Hydra planner: three-phase structure (investigate → constrain → plan) replacing direct task decomposition
- Hydra planner: domain-specific audit guides (frontend, backend, infra) loaded on demand
- Hydra evaluator: constraint and problem verification anchored to planner output
- Hydra evaluator: regression check dimension — verify git diff doesn't break existing functionality

### Changed
- Left panel: removed standalone preview tab (preview is reached by clicking a file, not a tab)
- Left panel: segmented tab bar with icons, collapsed icon strip, Hydra button relocated to git toolbar

### Fixed
- Left panel: git history scroll regression caused by missing flex height constraints in CollapsibleGroup

## [0.11.0] - 2026-03-27

### Added
- Hydra evaluator: structured `verification` field in result.json for tier-level reporting (runtime/build/probing/static)
- Hydra evaluator: domain-specific evaluation guides (frontend, backend, infra) loaded on demand
- Hydra workflow: telemetry-based early exit detection — retries within seconds instead of waiting for timeout
- Hydra workflow: eager terminal destruction after handoff completion to prevent PTY/process accumulation

### Changed
- Hydra evaluator prompt rewritten to focus on deep evaluation (intent alignment, stub detection, test quality, architectural fit) instead of just CI checks
- Hydra watch defaults increased to 30s poll interval and 1h timeout

### Fixed
- Hydra loop requeue: stale done/result files no longer cause infinite phantom completion cycles
- Hydra cleanup: now destroys terminals for all handoffs in a workflow, not just the current one

## [0.10.0] - 2026-03-27

### Added
- Git graph layout engine with tighter rail spacing for branch visualization
- Hydra evaluator upgraded from code reviewer to QA engineer with tiered verification strategy

### Fixed
- Terminal PTY spawn now retries on transient failures
- Git push/pull no longer hangs on auth prompts; stderr properly captured with 30s timeout
- Left panel (git, files, diff) no longer goes blank when clicking canvas background

## [0.9.1] - 2026-03-27

### Fixed
- Hydra: remove hardcoded codex default for implementer role, use flexible agent resolution chain
- Hydra: add agent characteristics (Claude vs Codex strengths) to hydra skill for provider selection guidance

## [0.9.0] - 2026-03-27

### Added
- Hydra orchestration system: task handoffs, workflow commands, planner-implementer-evaluator template
- Hydra telemetry truth layer with query APIs and UI advisory views
- Git panel in the left sidebar with staging, commit, push/pull, branch switching, and commit history
- One-click hydra project enable button
- CLI command routing to the active tacit instance
- Tacit router skill

### Changed
- Redesigned git sidebar panel layout and inspector
- Left panel resize now uses pointer capture for smoother interaction

### Fixed
- Git panel bottom dead space eliminated; history fills remaining space
- Diff line backgrounds extend to full scrollable width on horizontal scroll
- Commit detail panel no longer overlaps history items
- Terminal title controls visibility restored
- Terminal auto-copy focus regression resolved
- Worktree header actions no longer re-expand legacy nodes

## [0.8.57] - 2026-03-25

### Changed
- Simplified canvas interaction by removing DiffCard and FileTreeCard components

### Fixed
- Menu handler no longer depends on terminal state variable

## [0.8.56] - 2026-03-25

### Added
- Codex quota display in the usage panel

### Changed
- Reduced usage panel polling frequency
- Refined compact worktree sizing and visible worktree bounds for layout alignment


## [0.8.55] - 2026-03-24

### Fixed
- Restore the copied toast to a solid surface so it stays legible above the canvas
- Fix cascading worktree overlap reflow so neighboring worktrees keep a stable layout
- Align quoted wrapper command parsing so CLI launches resolve correctly

## [0.8.54] - 2026-03-24

### Fixed
- Installing a downloaded update now goes through the normal shutdown path so app cleanup runs before handing off to the updater
- Restart-to-install no longer gets stuck behind the unsaved-changes dialog, and canceling that dialog clears the pending restart intent safely

## [0.8.53] - 2026-03-24

### Fixed
- Restore CLI message color hierarchy in light mode so user prompts and AI responses remain visually distinct after a theme-triggered redraw

## [0.8.52] - 2026-03-24

### Performance
- Reduce renderer focus and snapshot churn during canvas interactions
- Cache usage heatmap results per session file to avoid repeated recomputation

### Fixed
- Defer and cancel queued xterm focus when switching terminals across projects so CLI focus no longer lags behind visual focus
- Keep empty worktrees expanded after removing their last terminal

## [0.8.51] - 2026-03-24

### Performance
- Reduce main-process stalls during usage session scans
- Defer usage heatmap loading until the heatmap section is visible, so opening the right panel no longer triggers a multi-second heatmap scan
- Avoid idle background stalls from hidden usage prefetch and repeated autosave backstop snapshots

### Fixed
- Improve hover card drag stability
- Keep related hover cards visible during drag

## [0.8.50] - 2026-03-24

### Changed
- macOS title bar now uses a more native three-part layout with centered workspace title and grouped controls
- Toolbar actions and zoom controls now share a more consistent visual grouping and spacing rhythm

### Fixed
- Electron production builds now externalize `adm-zip` correctly so release packaging does not fail during the main-process bundle step

## [0.8.49] - 2026-03-23

### Fixed
- Theme switches now notify running CLI terminals to redraw, reducing stale light/dark input box styling after a theme toggle
- New terminals inherit explicit theme hints in their PTY environment so CLI tools start with the correct light/dark context

## [0.8.48] - 2026-03-23

### Performance
- Convert worktree rescans from blocking sync git commands to async execution
- Skip no-op worktree sync updates to avoid unnecessary canvas rerenders

## [0.8.47] - 2026-03-23

### Changed
- Hydra polling interval now adapts based on task duration (short tasks poll faster)
- Reduced default Hydra polling frequency from 30s to 2 minutes

### Performance
- Convert quota-fetcher from execSync to async execFile/fetch
- Convert project:diff from execSync to async execFile

### Fixed
- Hydra skill set to alwaysApply so polling instructions are always loaded
- Hub spring animations, glass material, and position refinements

## [0.8.46] - 2026-03-23

### Added
- Terminal rename skill (`/tacit:rename`): AI generates a concise tab title from conversation context
- CLI `terminal set-title` command and `PUT /terminal/{id}/custom-title` API route
- Hub component for layered focus navigation across projects and worktrees
- Auto-collapse worktrees when their last terminal is removed

### Changed
- Skill distribution migrated from per-skill symlinks to Claude Code plugin system
- Removed Sidebar component in favor of Hub navigation
- Removed Hydra connection line overlay (parent-child navigation via HierarchyBadges)

### Fixed
- Improved text-muted contrast for better readability
- Windows: correct path joining for CLI artifacts

## [0.8.45] - 2026-03-23

### Fixed
- Usage panel: cache rate now uses local device data only, avoiding inaccurate mixed cloud/local percentages (#62)
- Usage panel: show all 24h time buckets for past dates (#61)
- Light sweep effect: improved visibility and fixed right-side trigger (#19)
- Preserve permission level (auto-approve) when restoring Claude sessions (#14)
- Hydra usage now attributed to spawning project instead of separate entry (#21)
- Windows: replace Unix `unzip` with cross-platform `adm-zip` for font downloads (#32)
- Windows: normalize Claude project keys for correct session matching (#63)
- Windows: use `pathToFileURL()` for valid file URLs when opening reports (#64)
- Windows: use junctions instead of symlinks for Hydra skill links (#66)

## [0.8.44] - 2026-03-23

### Fixed
- Usage panel: Codex cached tokens were double-counted in cost calculation — OpenAI's input_tokens includes cached_input_tokens, unlike Claude's API

## [0.8.43] - 2026-03-23

### Fixed
- Hydra connection lines hidden behind ProjectContainer
- Insights "Open Report" option lost after app restart — now scans for latest report on mount

## [0.8.42] - 2026-03-23

### Fixed
- Usage panel: cloud heatmap was not aggregating across devices due to missing polling retry and TokenHeatmap reading local-only data

## [0.8.41] - 2026-03-22

### Fixed
- Usage panel: server-side aggregation via Supabase RPC to avoid 1000-row query truncation
- Usage panel: content-based dedup (record_hash) replaces timestamp-based dedup to prevent same-second data loss
- Usage panel: per-day max merge for heatmap so incomplete cloud data doesn't overwrite local

### Changed
- Sidebar uses distinct background color for light and dark themes

## [0.8.40] - 2026-03-22

### Fixed
- Usage panel: merge local + cloud heatmap data so pre-login days appear in the heat map
- Usage panel: monthly total now includes local usage from before cloud sync
- Usage panel: daily summary (cost, sessions, tokens) uses the larger of cloud vs local to avoid data loss during backfill
- Usage panel: hourly activity chart merges cloud + local buckets for complete daily view

## [0.8.39] - 2026-03-22

### Fixed
- Auth: rewrite OAuth callback server with proper error handling, PKCE support, and 120s timeout
- Auth: surface Supabase error details instead of generic "Login failed" message
- Auth: handle EADDRINUSE when callback port is occupied
- Settings: prevent keyboard shortcuts list from overflowing the modal
- Theme: persist dark/light mode choice to localStorage across sessions
- Workspace: mark project dirty when renaming a terminal tab
- Drag & drop: quote file paths containing spaces or special characters

### Internationalization
- Canvas: internationalize empty state onboarding text (en/zh)
- Update modal: internationalize all UI strings (en/zh)

## [0.8.33] - 2026-03-22

### Fixed
- Insights: pipe long prompts via stdin to avoid E2BIG crash when analyzing 1000+ sessions
- Insights: early-reject codex_exec self-insight sessions during parsing to prevent snowball scanning

## [0.8.32] - 2026-03-22

### Fixed
- GitHub login callback now correctly updates user state and displays account name
- Expanded GitHub username extraction to cover more OAuth metadata fields

## [0.8.31] - 2026-03-22

### Added
- Insights V2: unified cross-CLI report analyzing both Claude Code and Codex sessions together
- Insights V2: time-decay tiers for session analysis (full/50%/25%/metrics-only by age)
- Insights V2: "Your Coding Story" section with achievement wall and AI-generated memorable moments
- Insights V2: time trends chart showing 14-day daily activity breakdown
- Insights V2: tool comparison cards (Claude Code vs Codex side-by-side)
- Insights V2: automatic report language detection matching user's conversation language

### Changed
- Insights: removed hard caps on facet extraction and session loading for full coverage
- Insights: each analysis round now receives section-specific data slices instead of identical context
- Insights: satisfaction inference prompt now includes a concrete rubric instead of bare field name

### Fixed
- Insights: time-of-day heatmap now aggregates from all eligible sessions, not just facet-backed ones
- Insights: report header now shows three-stage counts (scanned/eligible/facet-backed) instead of misleading ratio
- Insights: compact mode button no longer locks into "open report" after generation, allowing re-generation
- Insights: success banner in full mode can now be dismissed

## [0.8.30] - 2026-03-21

### Changed
- Insights: extract richer per-session metrics from Claude and Codex logs, including tool usage, token usage, response timing, language signals, git activity, line deltas, and workflow feature flags
- Insights: upgrade report synthesis from freeform markdown blocks to structured analysis sections with actionable cards, copyable prompts, and partial-section resilience
- Insights: redesign the generated HTML report with a richer dashboard, time-of-day heatmap, stronger breakdowns, and explicit coverage/error visibility

### Fixed
- Insights: long sessions no longer collapse into a head-only transcript snippet, improving facet quality for multi-step runs
- Insights: analysis failures in one section no longer abort the whole report generation pipeline

## [0.8.29] - 2026-03-21

### Changed
- macOS auto-update no longer requires Apple Developer code signing certificate
- Custom updater downloads ZIP from GitHub Releases, verifies SHA-512, and replaces the .app bundle
- Downloaded updates persist across app restarts; auto-install on quit
- Download retry with exponential backoff (up to 3 retries)
- Install script backs up old .app and restores on failure

### Fixed
- macOS auto-update failing with "Code signature did not pass validation"

## [0.8.28] - 2026-03-21

### Changed
- Insights: generate reports per selected CLI instead of mixing Claude and Codex sessions in one run
- Insights: freeze each run's session set, add bounded uncached processing, and surface analyzed/scanned/cache coverage in the HTML report

### Fixed
- Insights: avoid cross-run progress event bleed by isolating jobs with a per-run job id and single-job guard
- Insights: reuse session metadata and facet caches with source fingerprints so stale or mismatched cache entries are not silently reused
- Insights: package report generation code into the desktop build so packaged releases can finish generating insights reports

## [0.8.27] - 2026-03-21

### Added
- Supabase backend: GitHub OAuth login and cross-device usage sync
- Incremental usage sync every 5 minutes when logged in
- One-time history backfill on first login

### Security
- Disable email signup, GitHub OAuth only
- Row-level security on usage_records table

### Fixed
- Dev and production instances on the same machine no longer double-count usage

## [0.8.26] - 2026-03-21

### Changed
- Performance: batch PTY output into 8ms frames to reduce IPC flooding with many terminals
- Performance: cull off-screen projects via content-visibility to skip rendering work
- Performance: pool WebGL contexts (max 8) with LRU eviction to stay under browser limits

## [0.8.25] - 2026-03-21

### Added
- Shortcuts: `Cmd+/` to toggle right panel, `Cmd+F` to star/unstar focused terminal, `Cmd+J`/`Cmd+K` to cycle starred terminals
- Settings: all shortcuts now configurable in settings panel (added save, save-as, close, star, starred nav)
- Settings: continuous minimum contrast ratio slider (1–7) for terminal text readability

### Fixed
- Light mode: ANSI black text nearly invisible against light background
- Light mode: cyan and blue ANSI colors too faint for readability
- Light mode: truecolor text (e.g. Claude Code links/hashes) enforced via xterm.js minimumContrastRatio

## [0.8.24] - 2026-03-21

### Added
- Usage panel: real-time Claude Code quota display showing 5-hour and 7-day rate limit utilization with adaptive polling driven by local usage activity

## [0.8.23] - 2026-03-21

### Changed
- Hydra: skill docs now explicitly document `kimi` support and clarify that `--auto-approve` is ignored for Kimi agents

### Fixed
- Hydra/Kimi: launch initial sub-agent tasks with Kimi's required `--prompt` flag so spawned Kimi terminals actually receive the task
- Terminal: when composer is off, `Cmd+;` / `Ctrl+;` now focuses the terminal and opens the inline custom title editor instead of falling back to a detached prompt flow

## [0.8.22] - 2026-03-21

### Changed
- Fonts: downloadable font sources now use pinned GitHub release archives instead of the old Google Fonts ZIP endpoints
- Fonts: temporarily limit bundled download choices to verified archives (JetBrains Mono, Fira Code, IBM Plex Mono, Hack) until the removed sources are fixed

### Fixed
- Fonts: follow HTTP redirects and download archives through Node `https`, fixing font installs that were failing in both dev mode and packaged builds

## [0.8.21] - 2026-03-21

### Added
- Settings: Agents tab with auto-detect, manual CLI path override, and Validate button for claude/codex/kimi/gemini/opencode
- Settings: CLI command configuration persisted in preferences (cliCommands)
- IPC: cli:validate-command resolves executable path and reports version
- Terminal: actionable error message when agent CLI is not found, pointing to Settings > Agents
- Settings: drawing tools toggle (default off)
- Usage: monthly cost total in usage panel

### Changed
- Terminal: getTerminalLaunchOptions accepts optional cliOverride from user preferences
- Settings: modal state extracted to zustand store, openable from any component to a specific tab
- PTY: structured PtyLaunchError with code and command fields

### Fixed
- Font download button unresponsive due to disabled parent element
- Composer: default to off, marked as experimental
- i18n: corrected Chinese terminal title placeholder and composer rename prompts

## [0.8.20] - 2026-03-20

### Added
- Onboarding: interactive mini canvas tutorial with double-click focus, Cmd+E toggle (focus/fit-all), Cmd+]/[ terminal switching, and scroll zoom/drag pan steps
- Onboarding: all navigation shortcuts work across all tutorial steps, matching real app behavior
- Toolbar: tutorial button to reopen onboarding anytime
- Save: auto-save with dirty tracking, workspace file persistence, and dirty-aware title bar
- Save: Cmd+S / Cmd+Shift+S shortcuts for save and save-as

### Changed
- PTY: graceful shutdown with SIGTERM → 5s timeout → SIGKILL
- State: atomic state.json writes via tmp+rename
- Theme: revert completion glow theme changes

### Fixed
- Theme: disable allowTransparency to fix text fringing
- Theme: darken bright ANSI colors and terminal text for light mode readability
- Electron: isolate dev instance data directory and skip single-instance lock in dev mode
- Composer: rename terminal markers from composer

## [0.8.19] - 2026-03-20

### Fixed
- Theme: soften light mode terminal foreground for reverse video readability
- Fonts: show error notification when font download fails

### Changed
- Theme: redesign light mode with warm stone-toned palette and reduced brightness

## [0.8.18] - 2026-03-20

### Added
- Settings: terminal font selection with 10 curated monospace fonts (Geist Mono, Geist Pixel Square, JetBrains Mono, Fira Code, Source Code Pro, IBM Plex Mono, Inconsolata, Cascadia Code, Hack, Victor Mono)
- One-click font download for non-bundled fonts, stored in app data directory
- Real-time font switching across all terminal instances

## [0.8.17] - 2026-03-20

### Fixed
- Composer: prevent Enter from selecting slash command without explicit arrow-key navigation, fixing accidental command selection when submitting partial input

## [0.8.16] - 2026-03-20

### Fixed
- Terminal: remove manual scroll management that overrode xterm v6 built-in scroll-pinning, fixing viewport snapping to bottom during AI streaming output

## [0.8.15] - 2026-03-20

### Fixed
- Composer: per-terminal paste strategy so image+text submissions work correctly for both Claude Code and Codex

## [0.8.14] - 2026-03-20

### Fixed
- Composer: send each bracketed paste as a separate pty write so image paths and text are recognised as distinct inputs
- Composer: route all terminal types through Composer for input focus
- Terminal: use xterm v6 onScroll API for scroll-pinning instead of viewport DOM events

## [0.8.13] - 2026-03-20

### Fixed
- Terminal: rewrite scroll-pinning to use input events (wheel/keydown) instead of scroll events, fixing viewport not following output during AI streaming
- Terminal: fix Cmd+Backspace referencing undeclared variable
- Composer: send all bracketed pastes in a single write to eliminate race condition

## [0.8.12] - 2026-03-20

### Fixed
- Composer: restore fixed paste delay to fix image not recognized when sent with text

## [0.8.11] - 2026-03-20

### Fixed
- PTY: debounce output gate so submit key is sent after CLI finishes rendering, not on first output chunk
- Keyboard: auto-focus first worktree after adding a new project via Cmd+O
- Keyboard: auto-focus and zoom to new terminal after Cmd+T
- Keyboard: preserve worktree focus after closing the last terminal with Cmd+D
- Composer: forward backspace to terminal when input is empty

## [0.8.10] - 2026-03-19

### Fixed
- Terminal: fix scroll snapping back to bottom during AI thinking/streaming when user scrolls up

## [0.8.9] - 2026-03-19

### Fixed
- Composer: replace fixed paste delay with output-gated submit to prevent Enter from being swallowed

## [0.8.8] - 2026-03-19

### Fixed
- Keyboard: auto-focus first worktree after adding a new project via Cmd+O
- Keyboard: auto-focus and zoom to new terminal after Cmd+T
- Keyboard: preserve worktree focus after closing the last terminal with Cmd+D

## [0.8.7] - 2026-03-19

### Fixed
- Hydra: use resultFile as primary completion signal instead of relying solely on terminal status
- Hydra: distinguish explicit permission prompts from idle prompts to prevent false stall detection

## [0.8.6] - 2026-03-19

### Fixed
- Composer: restore delay between bracketed paste and Enter key
- Usage panel: include cache creation tokens in cache hit rate denominator

## [0.8.5] - 2026-03-19

### Added
- Composer: drag-and-drop support for files and images
- Usage panel: cache rate section in right panel
- Shortcuts: Cmd+D to close focused terminal
- Updater: error state UI with retry button in update modal

### Fixed
- Composer: add delay before submit when images are attached
- Composer: clean up staged image temp files on each new submit
- Composer: correct paste+submit write coalescing
- Hydra: auto-unblock stalled sub-agents during poll cycles

## [0.8.4] - 2026-03-19

### Fixed
- Browser card: improve webview compatibility — add persistent session, allowpopups, sanitize User-Agent, handle new-window and load errors
- Usage panel: filter out synthetic and unknown model entries from stats

### Changed
- Shortcuts: show keyboard hints on-demand instead of always visible

## [0.8.3] - 2026-03-19

### Added
- Composer: add /skills slash command for Claude and Codex
- Sidebar: unified Figma-style collapsible panels

### Fixed
- Hydra: add concrete permission self-check before spawning sub-agents
- Composer: prevent slash command menu from reopening after dismiss
- Composer: match Codex /skills description to actual CLI
- Drawing panel: prevent panel from being hidden by composer and escaping viewport
- Usage panel: align heatmap with GitHub contribution graph style
- Usage panel: prevent tooltip clipping

## [0.8.2] - 2026-03-19

### Fixed
- Usage panel: batch heatmap data collection into single file scan (91 IPC calls → 1), fixing app freeze when opening usage panel

## [0.8.1] - 2026-03-19

### Fixed
- Drawing panel: constrain drag to viewport bounds, preventing panel from being dragged off-screen
- Composer: fix slash command selection resetting to first item on every keystroke
- Cmd+O: center newly created project in current viewport instead of top-left
- Usage panel: fix hover tooltip positioning (translateX offset) and i18n for heatmap tokens label
- Usage panel: remove dead code (unused dayOfMonth field and tooltipRef)

### Added
- Usage panel: GitHub-style token heatmap calendar showing daily usage over 91 days

## [0.8.0] - 2026-03-19

### Added
- Composer: slash command autocomplete — type `/` to see available commands for the focused terminal's agent type (Claude, Codex)
- Usage panel: interactive date navigation with mini calendar popup, days with data show dot indicators
- Usage panel: enhanced hover states with floating tooltips on sparkline bars, token breakdown, projects, and models
- Usage panel: micro-animations — section fade-in, sparkline bar growth, cost count-up transitions
- Hierarchy: parent-child terminal visualization with SVG bezier connection lines on the canvas
- Hierarchy: terminal badges showing parent/child relationships with click-to-pan navigation
- Hierarchy: hover-to-reveal family tree overlay showing full agent hierarchy
- Hierarchy: `TACIT_TERMINAL_ID` env var injected into PTY for Hydra auto-detection
- Focus: tree-aware Cmd+[] cycling — DFS pre-order traversal groups parents with their children

### Changed
- Usage panel: larger 24px cost display, inset dividers, improved spacing rhythm

## [0.7.23] - 2026-03-19

### Fixed
- Session watcher: return success/failure from watch() instead of void
- Session: surface watch failures and poll timeouts to the user
- Persistence: log errors in state load/restore instead of silently swallowing
- Session watcher: match Claude CLI projectKey algorithm for paths containing dots
- Terminal: use onScroll as single source of truth for follow-bottom

### Changed
- Demo: rewrite ASCII logo to canvas text rendering for 120fps with true-color gradients

## [0.7.22] - 2026-03-18

### Fixed
- Session capture: use actual CLI process PID for auto-detected terminals, fixing completion glow never appearing
- Session watcher: support detecting multiple turn completions per session
- Session watcher: increase JSONL tail read size from 4KB to 128KB for longer sessions

## [0.7.21] - 2026-03-18

### Changed
- Composer bar: halved vertical footprint, send button moved inside input, notes replaced with placeholder text

## [0.7.20] - 2026-03-18

### Added
- Terminal font size setting in Settings (9–24px slider)
- Non-intrusive update indicator in toolbar with status icons (checking, downloading, ready, error)
- Keyboard shortcuts (Cmd+[/]) now auto-focus the Composer

### Fixed
- Usage pricing: Haiku 4.5 updated from stale 3.5 prices, cache writes split into 5m/1h tiers
- Usage stats: recursive JSONL scan captures subagent sessions, correct project path extraction
- Update modal: fixed transparent background and restart not working on macOS
- Terminal origin indicator moved from border to title bar dot, no longer conflicts with hover/focus

### Changed
- Update flow: silent background download, toolbar indicator replaces intrusive popup modal

## [0.7.19] - 2026-03-18

### Fixed
- Terminal scroll position no longer drifts upward during streaming output when user has scrolled up to read earlier content
- Replaced ResizeObserver-driven fitAddon.fit() with React state-driven fitting to prevent xterm resize/reflow from nudging viewport position

## [0.7.18] - 2026-03-18

### Added
- Auto-update: the app now checks for updates automatically and prompts to install
- Changelog displayed in update dialog with markdown rendering
- Gold border on user-created terminals to distinguish from agent-spawned ones
- Cmd+Arrow keys in Composer forward to CLI for history/cursor navigation
- Empty Enter in Composer passes through to CLI for confirming prompts

### Fixed
- Composer now uses bracketed paste for Claude Code, eliminating clipboard race conditions
- Re-entrancy guard in Composer prevents double submission
- Delay between bracketed paste and Enter key so CLI processes input before submission

### Changed
- All AI CLI terminals (Claude, Codex, Kimi, Gemini, OpenCode) migrated from clipboard paste to bracketed paste
