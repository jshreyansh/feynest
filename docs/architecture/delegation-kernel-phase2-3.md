# Delegation Kernel, Worktree Isolation & Daemonized Local Workers (Phases 1.5, 2, 3)

Status: Active implementation (24 Dec 2026)
Checkpoint commit before work: `dca41412`

## Goals

Bring Feynest's multi-agent orchestration from Phase 1 (reliable watches, visible held wakes, Quiet Surface chat) all the way through Phase 3:

1. **Phase 1.5 (Residual Runtime Edges & Compaction Rehydration):**
   - Honest `Deliver now` / `Queued next` on busy-Manager holds, 24h expiry visibility, enriched `Save as task` (for finished work the board doesn't have yet) with worker/folder/report metadata, and monotonic `revision` ordering in `wakeVisibilityStore`.
   - `WireAsks` turn-aware stale check (prevents discarding legitimate identical repeat answers like `"Done."`), `sweep()` transcript rescue re-read, and rate-limited 30m check-in notification.
   - Persistent `WorkdeskReplyTracker` held replies (`workdesk-held-replies.json`, mode `0600`) and Stop-during-history-load preservation for `preHistoryUserMessages`.
   - Automatic Manager compaction rehydration: on `compacted`, capture active watches, asks, handoffs, held wakes, and active worktrees and prepend a compact structured context block to the Manager's next turn (zero unsolicited turns).
   - Remove Axiom CLI's silent auto-approve default (`axiom/src/spawn.ts`: default `autoApprove: false`; explicit `--auto-approve` required).

2. **Phase 2 (Unified Acknowledged Attempt Protocol, Default Worktrees, Post-Merge Verification, Progressive MCP Tool Packs, Circuit Breakers):**
   - `shared/delegation.ts` + `electron/delegation-store.ts`: crash-atomic (`tmp -> fsync -> rename`, mode `0600`) durable delegation ledger (`delegations.json`) with stable `delegationId`, monotonic `attemptId`, unique `deliveryId`, recipient ack, late-result/cancelled-attempt rejection, restart reconciliation against surviving daemon workers, and turn/duration circuit breakers.
   - `electron/delegation-lifecycle.ts`: moves each record with its worker's real activity (queued, running, needs you, finished, told). An interactive worker finishes when its turn has ended and it left nothing running, not when its process exits. A guardrail or a cancel interrupts the worker, then ends its process if it doesn't stop. A finished, failed or cancelled attempt is final: no late result or cancel changes it.
   - After a restart the Manager is told once about each delegation that ended or was interrupted while Feynest was closed, with its worktree and branch.
   - Manager-spawned parallel writer isolation in `spawn_terminal` (`/terminal/create`): optional `isolate: "auto" | "worktree" | "shared"`, `role`, `max_duration_minutes`, `max_turns`. In `"auto"` mode, read-only roles (`researcher`, `reviewer`) stay on the shared checkout while concurrent writer spawns in a git repo automatically provision an isolated worktree under `<repo>/.worktrees/` via `worktree-lifecycle.ts`, returning full disclosure (`isolated`, `worktree_path`, `branch`, `base_branch`, `isolation_mode`, and `checkout_warning` when explicitly sharing a checkout with another writer, or when the source checkout has uncommitted files the new worktree lacks). Every permission, folder and limit check comes before the worktree is made, a refused spawn leaves nothing behind, and the tool pack is registered before the worker starts. Writers are counted by what their tool pack allows (`packCanWrite`).
   - `electron/merge-verifier.ts` + MCP tool `verify_worktree_merge`: non-destructive merge + verification inside a temporary ephemeral git worktree (validating registered worktrees via `resolveRegisteredWorktree`), reporting conflict-free status, conflicts, and verification exit/output before touching the primary checkout. It refuses a worktree with uncommitted files (`dirtyWorktree`, with the list) and a target branch that reads as an option, runs without the repository's hooks, gives the command no Feynest environment variables, and stops the command with everything it started at the time limit. Only a workdesk's Manager can use it, with its own terminal's credentials.
   - `shared/mcp-tool-packs.ts` + `feynest-bridge/src/mcp-server.ts`: role-scoped MCP tool packs (`full`, `implementor`, `researcher`, `reviewer`, `browser`, `curator`) passed via `FEYNEST_TOOL_PACK` (default `full` for Managers and backward compatibility), cutting child worker tool schemas by 60% to 80%.

3. **Phase 3 (Main-Process Unmounted Workdesk Registry & Daemonized Local Workers):**
   - **The worker daemon is off in 0.62.0**, in development and in the packaged app. Packaged builds turn off Electron's `runAsNode` fuse, so the app can't start itself as Node. Only `FEYNEST_WORKER_DAEMON=1` turns it on (`electron/worker-daemon/gate.ts`). While it is off nothing starts it, connects to it or waits for it, and workers run in the app as before. A separately signed Node helper is planned for 0.62.1.
   - `electron/workdesk-registry.ts`: authoritative main-process workdesk catalog hydrated from `statePersistence` and live updates so linked workdesks and schedules can wake partner Managers directly in `chatEngine` even when their React canvas tab is not mounted, and automatically drain persisted held replies when a Manager comes online.
   - `electron/worker-daemon/` (`protocol.ts`, `server.ts`, `client.ts`) + `PtyManager` daemon integration:
     - Lightweight detached local worker daemon (`dist-electron/worker-daemon.cjs`, launched via `process.execPath` with `ELECTRON_RUN_AS_NODE=1` so `node-pty` matches ABI in dev and packaged `.app` builds).
     - Secured with per-instance Unix domain socket (`~/.feynest/worker-daemon-<instance>.sock`, chmod `0600`) and 256-bit random auth token in `~/.feynest/worker-daemon-<instance>.json` (chmod `0600`).
     - Keeps agent worker PTYs alive across Feynest app quits, crashes, and auto-updates, storing a bounded scrollback buffer (`PtyReplay`) and completed exit records for workers that finish while Feynest is closed.
     - The token is read from that file, never passed as an argument. The socket is private from the moment it exists.
     - Auto-exits after 10 minutes idle with zero live sessions, zero connected clients and no exit records left to read. Exit records are cleared only once Feynest has saved what they say.
     - A worker's terminal credentials and hook socket stay valid across app restarts (secret kept with mode `0600`, socket path without the process id). Its provider and tool pack are kept with its session.
     - Starting a terminal id that is already running is refused unless a replacement is asked for. A stop that is ignored is escalated to SIGKILL after about 1.5 seconds. A client that stops reading is dropped instead of buffered without limit.
     - If the daemon goes away, its workers are reported as exited. One from another protocol version is stopped when it has no workers, and otherwise left alone and shown in Settings, where it can be stopped.
     - Falls back to direct in-process `node-pty`, and logs why, if the daemon socket is unavailable (for example, inside restricted test sandboxes).
     - On startup, Feynest reattaches live daemon workers seamlessly under their original `terminalId` and reconciles any exits that happened while the app was closed into `DelegationStore` and `WakeOutbox`.

## Platform Boundary & Design System Invariants

- Every new capability reaches React only through `window.feynest` / `window.tacit` with sender-validated IPC handlers in `electron/main.ts` and typed declarations in `electron/preload.ts` / `src/types/index.ts`.
- UI changes strictly follow Feynest Design System v1.0 (Tier 2 semantic tokens, zero `#hex`, `"Geist Sans"`, canonical primitives from `src/components/ui/parts.tsx`, zero em dashes).
- Mobile/relay files owned by the `App updates` session (`mobile/app/**`, `relay/**`, `tests/mobile-*`, `tests/relay-voip.test.ts`, `electron/mobile-bridge/bridge.ts`, `shared/relay-protocol.ts`) remain completely untouched.
