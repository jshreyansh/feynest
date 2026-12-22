# Linked Workdesks, Hybrid Schedules, Memory Curator, and Second-Vendor Proof

Status: **Frozen architecture spec (22 Dec 2026)**
Execution order: **#2 Linked Workdesks -> #3 Hybrid Schedules -> #4 Memory Curator & Second-Vendor Proof**
Companion spec: [artifact-craft.md](./artifact-craft.md)
Baseline contracts: [multi-machine.md](./multi-machine.md), [task-board.md](./task-board.md), [platform-boundary.md](./platform-boundary.md)

## 1. Calm Surface & Navigation Invariants

Every feature in this spec fits into Feynest's existing navigation without turning the app into a cockpit:
- **Mac Left Rail**: Unchanged (`Navigator`, `Manager chat`, `Tasks`, `Memory`, `Artifacts`, `Usage`). Zero new rail icons.
- **iPhone Bottom Nav**: Unchanged (`Chat`, `Tasks`, `Artifacts`, `Devices`). Zero new tabs.
- **Boundary Discipline**: Private files, raw terminals, drafts, and private chats never cross a workdesk link. Cross-workdesk and cross-Mac actions flow only through typed main-process IPC (`window.feynest.*`) and the existing encrypted paired Cloudflare relay.

---

## 2. Workstream #2: Linked Workdesks & `Then` Follow-Ups

### 2.1 Shared-Pair Link Model (Symmetric by Construction)
Links are stored as **one canonical record per workdesk pair**, never duplicated per side:
- **Storage**: `~/.feynest/workdesk-links.json` (local pairs) and synced via paired host relay envelopes for cross-Mac links.
- **Addressing**: Host-aware `WorkdeskAddress = { hostId: "self" | string; workdeskId: string }` so a link works identically between `tacit dev` and `Content Factory` on one Mac or between `Personal Mac / tacit dev` and `Work Mac / Growth`.
- **Canonical Pair Schema (`WorkdeskLink`)**:
  ```ts
  export interface WorkdeskLink {
    id: string;                 // deterministic sorted pair key
    a: WorkdeskAddress;
    b: WorkdeskAddress;
    whoCanStart: "both" | "a_only" | "b_only";
    canSend: "messages_only" | "messages_and_followups";
    whenAsleep: "ask" | "wake" | "hold";
    createdAt: number;
    updatedAt: number;
    updatedByHost: string;
  }
  ```
- **Symmetry Guarantee**: Opening Manager settings in either workdesk (`tacit dev` or `Content Factory`) displays the exact same partner entry and rules (rendered from the viewer's perspective for `whoCanStart`). Editing any rule updates the shared pair record; clicking `Unlink` on either side removes the link for both sides.
- **Consent Gate**: Creating a link always requires explicit user approval (inline consent card in Manager chat or confirmation in Manager settings). An agent cannot link two workdesks unilaterally.

### 2.2 Manager-Only Cross-Workdesk Messaging
- **MCP Tools (Manager terminal only)**:
  - `list_linked_workdesks`: Lists linked partners, online/asleep status, and allowed actions.
  - `message_workdesk_manager`: Sends a scoped message (plus optional artifact/file references explicitly attached by the user or Manager) to a linked partner's Manager.
  - Worker sub-terminals cannot call cross-workdesk tools directly; they report to their own Manager.
- **UI Touchpoints**:
  - **Mac `ManagerSettingsModal.tsx`** and **iPhone `ManageManagerSheet.tsx`**: `Linked workdesks` section at top of Manager settings with expandable partner rows (`Who can start`, `Can send`, `When asleep`, `Unlink`) and `+ Link a workdesk` grouped by `This Mac` and paired Macs.
  - **Mac Manager Composer & iPhone `Composer.tsx`**: `+` menu adds a `Managers` section (and `@WorkdeskName` autocomplete) showing linked/unlinked status and online/asleep state.
  - **Inline Updating Link Card**: Sending a message to a linked Manager renders one compact card in Manager chat that transitions smoothly in place (`Sent` -> `Asleep [Wake | Hold]` or `Held` -> `Waking` -> `Working` -> `Replied` with returned artifact chips).

### 2.3 `Then` -> `Made from` Task Handoffs
- **Task Schema Extension (`shared/task.ts`)**:
  - `then?: Array<{ id: string; target: WorkdeskAddress; title: string; body?: string; doneWhen?: string[]; trigger: "on_done"; createdTaskRef?: { workdeskId: string; hostId: string; taskId: string; status: string } }>`
  - `madeFrom?: { hostId: string; workdeskId: string; taskId: string; title: string }`
- **Idempotent Execution Under Proof**:
  - Fires only when the source task transitions to `Done` AND its `Done when` proof checks pass (and the workdesk link allows `messages_and_followups`).
  - Default policy: `auto` (create the follow-up immediately because the user authored the `Then` clause), configurable to `ask` or `off`.
  - Keyed by `(sourceTaskId, thenItemId)` so reopening and re-finishing does not duplicate the downstream task.
  - Downstream task shows `Made from <Source Task> in <Source Workdesk>`. Only status syncs back to the source task card; private chats and files do not leak.
- **UI Touchpoints**:
  - **Mac Task Detail**: `Then` block below `Done when` with live downstream status and `Open the follow-up`.
  - **iPhone `TaskDeckView`**: Real task header (`< Back`, `Category ▾` + dot pager, `...`), `Mark done` / `Reopen` beside status chips, and the compact `Then` card.

---

## 3. Workstream #3: Hybrid Scheduled Tasks

### 3.1 Operational Data Model (`1 Schedule -> N ScheduleRuns`)
Recurring work is modeled separately from one-off Task Board items so recurring runs never spam the Tasks board:
- **On-disk Layout**:
  ```
  ~/.feynest/schedules/<workdeskId>/<scheduleId>/
    schedule.json            (ScheduleDefinition)
    runs/
      <runId>.json           (ScheduleRun metadata + structured report)
      <runId>.log            (timestamped execution transcript & tool log)
  ```
- **Schema (`shared/schedules.ts`)**:
  - `ScheduleDefinition`:
    - `id`, `workdeskId`, `hostId` (host-pinned owner so Personal Mac and Work Mac never double-fire the same schedule)
    - `title`, `prompt`, `cron` (5-field expression + timezone) or `trigger: "on_done"`
    - `agent`: `{ cli: "claude" | "codex" | "antigravity" | "manager" | string; model?: string }`
    - `enabled: boolean`, `pausedReason?: string`
    - `workspaceMode`: `"read_only"` (default) | `"worktree"` (isolated Git worktree per run)
    - `permissionProfile`: `"read_only_report"` (default) | `"edit_in_worktree"` | `"full_access"`
    - `timeoutMs` (default `15 * 60_000`), `overlapPolicy: "skip"`, `maxConsecutiveFailures` (default `3`, auto-pauses on 3 consecutive failures)
    - `boardRule`: `"quiet_unless_findings"` (default: clean runs stay in Run History; only findings, worktree diffs, or failures create a `Needs you` card)
  - `ScheduleRun`:
    - `id`, `scheduleId`, `hostId`, `trigger: "cron" | "catch_up" | "manual_run_now" | "on_done"`
    - `startedAt`, `finishedAt`, `durationMs`
    - `status: "preflight_skipped" | "running" | "clean" | "needs_review" | "failed" | "timed_out"`
    - `report`: `{ summary: string; findings?: string[]; artifacts?: string[]; diffRef?: string; tokensUsed?: number }`
    - `logPath: string` (pointer to `<runId>.log`)
    - `linkedTaskId?: string` (set only when findings/diffs/failures surfaced a `Needs you` card)

### 3.2 Execution, Isolation, and Reliability Guardrails
Informed by failure modes across Codex Desktop Automations, Claude Code Routines, T3 Code, and Hermes Agent:
1. **Fresh Session Per Run**: Every scheduled firing launches a clean, isolated agent session rather than appending into Manager chat history (zero context bloat across weeks of runs).
2. **Preflight Before Spending Tokens**: Checks folder existence, auth/CLI availability, required workdesk links, and host power/network preconditions. Failures exit as `preflight_skipped` with 0 tokens spent.
3. **Git Worktree Isolation & Startup Crash Pruning**: Editing schedules run in an isolated worktree created under `.worktrees/schedule-<id>-<runId>` and pruned on completion or at app startup (eliminating orphaned-worktree `exit 128` failures).
4. **Explicit Unattended Permission Profile**: Unattended runs never hang waiting on an interactive permission modal. Default is `Read-only & report`; write permissions require explicit `Edit in worktree` or `Full access` opt-in on the schedule.
5. **Overlap Lock & Auto-Pause**: `overlapPolicy: "skip"` prevents concurrent runs of the same schedule (including `Run now` while running). Three consecutive `failed` / `timed_out` runs auto-pause the schedule and surface one `Needs you` notice.
6. **In-App Scheduler on `WakeOutbox` + 7-Day Wake Catch-Up**:
   - Main-process scheduler (`electron/schedules/scheduler.ts`) runs inside Electron and persists `nextRunAt` on disk.
   - If the Mac was asleep, waking within 7 days coalesces all missed firings into **one** `catch_up` (`Ran late`) run rather than firing a backlog storm.
   - On-disk schema (`~/.feynest/schedules/`) is decoupled from Electron UI so a headless `launchd` / Mac Mini runner can consume the exact same directory in a later phase.
7. **Native CLI Discovery (Read-Only)**:
   - Discovers schedules configured in Claude, Antigravity, or Hermes read-only and lists them under `Set up in other tools`.
   - One-click `Move to Feynest` copies the definition into Feynest and prompts the user to disable the original in the native CLI so it never runs twice.

### 3.3 Exact Mac vs iPhone UI Placement
- **Mac (`src/tasks/TasksView.tsx`)**:
  - Add `Scheduled` as a 3rd option in the existing `<Segmented>` control: `[Board | List | Scheduled]`.
  - Clicking any schedule opens **Schedule Detail**: header (schedule cadence, agent, next run), `Run now` button (live `Preflight -> Running -> Finished` progress + overlap lock), `Pause` switch, Guardrail chips (`Host`, `Fresh session`, `Workspace`, `Timeout / Skip overlap / Auto-pause`, `Board rule`), and expandable **Run History** rows with structured **Report**, linked diff/artifact chips, and **`View full log`** transcript viewer.
- **iPhone (`mobile/app/src/ui/workdesk/WorkdeskHubSheets.tsx`, `TasksExperience.tsx`)**:
  - **NO `Board | List | Scheduled` tabs.**
  - Keeps the existing `WorkdeskHubSheet` header (`×`, `Tasks`, top-right `Scope ▾` pill opening `ScopeBottomSheet` with Device -> Workdesk multi-select checkboxes), search input, and collapsible accordion sections.
  - Adds a **collapsible `Scheduled` accordion section** right inside the Tasks list (alongside `Needs you`, `Working`, `Next`, `Later`, `Done`), filtered by the exact same `Scope ▾` pill (with a host badge on each row when multiple Macs are in scope).
  - Tapping any schedule opens the mobile **Schedule Detail** screen over the paired relay: `Run now` (annotated `Runs on <Host>`), `Pause` switch, Guardrail chips, expandable Run History, Reports, and full execution logs.

---

## 4. Workstream #4: Memory Curator & Second-Vendor Proof

### 4.1 Memory Curator Stays 100% Inside Memory (Locked 22 Dec 2026)
Feynest already has `MemoryCuratorService` (`electron/memory-curator-service.ts`) and `AgentCuratorRunner` (`electron/curator-agent-runner.ts`), which curate episodes into Memory's review queue when agents go idle.
- **One Curator Engine, Zero Duplication**: Do NOT create a separate `Tidy memory` row inside `Tasks -> Scheduled`. `Tasks -> Scheduled` stays strictly for user/agent recurring work tasks.
- **Inside Memory on Mac**:
  - Keep all Curator configuration inside the Memory pane (`Curator` settings): automatic idle curation (existing) plus an optional quiet **nightly tidy/consolidation pass** (merging duplicate notes, refreshing superseded instructions from recent verified work).
  - Pending Curator proposals and nightly consolidation diffs appear in one quiet, collapsible review bar at the top of the existing Memory pane (`Keep` / `Undo` per diff, with `Before` / `After` and why).
- **On iPhone**:
  - **NO Memory tab** and **NO memory schedule clutter** in iPhone Tasks. Memory curation remains a calm Mac-side review experience.

### 4.2 Second-Vendor Proof Line
- When a task finishes with an optional verification step (`Check when there's a reason`, default `other` vendor), Feynest runs a lightweight blind check (e.g., Codex checking Claude's diff/release notes, or a second clean Claude session when only one vendor is installed).
- Stored as an explicit verification attribution (`verifier: { agent, summary, at }`) on the task finish report.
- Rendered as a distinct line (`Codex checked ...` or `Claude checked ...`) alongside existing deterministic proof (`Feynest saw pnpm test finish without errors`). Never overwrites or mimics `Feynest saw`.

---

## 5. Implementation Order (After Artifact Craft Engine)

1. **Step 5 (Linked Workdesks & `Then`)**: `electron/workdesk-bridge/` (shared-pair store, relay sync, Manager-only MCP tools), Mac `ManagerSettingsModal.tsx` + iPhone `ManageManagerSheet.tsx`, composer `+` / `@` menu + inline updating card, `Then` -> `Made from` engine.
2. **Step 6 (Hybrid Schedules)**: `shared/schedules.ts`, `electron/schedules/` (store, preflight, worktree isolation + crash pruning, `WakeOutbox` scheduler + 7-day catch-up, native CLI discovery), Mac `[Board | List | Scheduled]` + Schedule Detail, iPhone collapsible `Scheduled` accordion + `ScopeBottomSheet` + Schedule Detail over relay.
3. **Step 7 (Memory Curator Nightly Tidy & Second-Vendor Proof)**: Add optional nightly consolidation schedule inside `MemoryCuratorService` + quiet top-of-Memory review diff bar; add second-vendor verification step + proof line in task finish reports.
