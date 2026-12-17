# Scoped worker delegation — T-115

Status: read-only architecture proposal, 17 December 2026. No application code changes are authorized by this document. The Workdesk Manager requested this file after the analysis was delivered in chat. T-115 remains unfinished pending review and implementation coordination with T-114.

The following section preserves the complete analysis delivered in chat verbatim. Absolute file links refer to the audited checkout. The permission matrix, implementation blueprint, and open decision register following it expand the proposal; they are recommendations, not approved product decisions.

## Original analysis — verbatim

The reported blockers are confirmed. **I recommend enabling scoped delegation, but changing only the manager gates would leave authorization gaps.** Caller identity, permission inheritance, task ownership, and alternate CLI routes need to be handled together.

This was read-only: no code edited, no workers launched, and no `finish_task` call. **127 targeted baseline tests passed.** Those tests describe existing behavior; the proposed behavior remains unimplemented.

**What the code currently does**

| Area | Finding |
|---|---|
| Terminal spawning | Both MCP `spawn_terminal` and ordinary agent CLI creation require the manager role. |
| Ownership | Terminal ownership derives from `origin` and `parentTerminalId`; browsers use `spawnedBy`. Existing control checks generally recognize direct children, not transitive descendants. |
| Watching | Non-managers may already watch their own children **or terminals reachable through an ask wire**. This is broader than strict cross-tree isolation in the brief. |
| Closing | Non-managers can close their direct children. Managers can close other agents’ workers, but **even managers cannot close user-opened nodes**, including with `force`. |
| Prompting and wiring | Both remain manager-only, including for the caller’s own children. |
| Task delegation | `hand_over_task` is manager-only. Its underlying operation can stop the previous holder of the selected part, so relaxing the entry gate alone would permit unwanted reassignment. |
| Parallel approvals | The second-request `409` originates in `shared/task.ts:495`. It prohibits another unanswered agent request **on the same try**, rather than universally on the same task. |
| Brief changes | `apply_suggestion` is intentionally a manager applying the user’s approved words. Task participation alone is insufficient authority. |

The main implementation points are [api-server.ts](/Users/openclaw/tacit/electron/api-server.ts:2506), [task-runner.ts](/Users/openclaw/tacit/electron/task-runner.ts:945), and [task.ts](/Users/openclaw/tacit/shared/task.ts:486).

**Authorization issues to address before opening delegation**

1. **The server does not consistently bind the claimed actor to the authenticated caller.** Per-terminal credentials exist and are verified, but spawn, prompt, connect, watch, close, and task routes take their acting terminal from the URL without comparing it to the verified caller. CLI creation takes `body.requester`. These routes need actor binding before ownership checks constitute a reliable boundary.

2. **CLI creation has bypass paths.** Supplying `workflowId`, `assignmentId`, and `repoPath` excludes creation from the ordinary agent manager gate and admission path. A missing or unresolved requester also avoids that classification. The parent can be supplied separately. Workflow launches need a host-validated authorization grant, rather than exemption based on submitted metadata.

3. **Raw lifecycle routes bypass scoped tools.** Desktop `DELETE /terminal/:id` directly removes a terminal rather than using `close_node` ownership and busy-state checks. The headless server separately exposes creation, input, and destruction. Scope restrictions must cover alternate entry points, or explicitly separate a trusted user control plane from agent credentials.

4. **Spawned permissions do not reliably attenuate.** MCP spawning omits an explicit permission setting; terminal creation can then inherit the saved provider Full Access preference. CLI creation accepts `autoApprove`. Neither is a dependable “child has no more authority than parent” rule.

5. **Prompt provenance assumes every sender is the manager.** [node-prompt.ts](/Users/openclaw/tacit/electron/node-prompt.ts:58) prefixes agent messages with `[From the workdesk manager]`. Scoped parents must be identified accurately, and their messages must not become user approvals.

These are source-confirmed paths, not a live adversarial reproduction. I did not attempt impersonation, destructive calls, or unauthorized launches.

**Recommended role and depth model**

Keep the manager role separate from delegation depth.

| Principal | Default authority |
|---|---|
| Workdesk manager | Existing workdesk coordination and global operations; shared resource limits still apply. |
| User-started agent, depth 0 | Start and manage bounded workers within its scope, without taking the manager role. |
| Agent-started worker, depth 1 | Perform its assignment; manage its permitted resources; cannot directly spawn another agent. |
| Deeper worker | Requires an explicit, bounded approval granting another level. Its children receive no further delegation authority by default. |

Store host-controlled lineage and delegation authority independently of visible wires: workdesk, parent, root, depth, effective policy, and any approval grant. Closing a parent, removing a wire, moving a tile, or restoring a session must not turn a worker into a depth-0 agent. Unknown legacy ancestry should not grant root privileges.

Use one main-process authorization policy across MCP, CLI, approved task requests, and workflow launches. Check identity, workdesk, action, target ownership, depth, and effective permissions; revalidate after admission waits before mutating.

A depth guard controls **Feynest-managed launches**. It cannot prevent unrestricted shell code from starting independent processes under the same OS account. Strong process isolation would require a separate sandbox boundary.

**Ownership and lifecycle**

For the initial release, direct-child control is sufficient for the requested depth-1 model and matches existing close behavior. Model lineage now so approved deeper delegation can later support ancestor control without granting control upward or sideways.

For `connect_nodes`, require both endpoints to be caller-owned resources, allowing the caller’s own terminal as an endpoint. Validate endpoint kind and ID together. Notes need a normalized ownership lookup: their creator provenance exists, but generic node lookup does not currently expose it like terminal/browser `startedBy`.

Preserve these distinctions:

- A wire grants its defined communication capability; it does not transfer ownership, closing rights, task authority, or permission to delegate.
- Cross-tree prompting/wiring requires the manager or a specific user-approved communication grant.
- `spawn_terminal({connectTo: other})` and `spawn_browser({connectTo: other})` remain manager-only under the brief, even though a separate scoped `connect_nodes` call could connect two owned resources.
- User-opened nodes retain their existing stronger close protection.

The watch requirement needs a product decision: today an explicit ask wire allows cross-tree watching. I recommend retaining that as a narrow communication grant, while denying unwired cross-tree watches. If acceptance requires **all** non-manager cross-tree watches to return `403`, that existing behavior must deliberately change.

On parent idle, children should continue and wake the parent through watches. On parent close, preserve children and ancestry, mark them as orphaned, cancel undeliverable subscriptions, and expose recovery to the user/manager. Do not silently kill children or make them independent roots. Orphaned workers should retain no automatic right to expand delegation.

**Worker cap and fairness**

[worker-cap.ts](/Users/openclaw/tacit/shared/worker-cap.ts:29) currently sets:

- Terminals: `floor(memory GB / 2)`, bounded to 4–12.
- Browsers: `floor(memory GB × 0.75)`, bounded to 6–16.

At 16 GB, that is eight terminals and twelve browsers.

[WorkerAdmission](/Users/openclaw/tacit/electron/worker-admission.ts:22) already serializes count-and-spawn per resource kind, preventing two admitted requests from taking the same last slot. Terminal and browser queues are separate.

However, the count comes from current renderer project/browser stores. **The thresholds are machine-sized; this is not a demonstrated machine-wide accounting service across all workdesks, instances, and launch paths.** Stashed terminals are excluded. That deserves explicit lifecycle/accounting coverage before promising a hard resource ceiling.

My recommendation:

- Retain one aggregate cap shared by manager and non-manager trees.
- Route every managed creation path through it, including approved requests and workflows.
- Count retained workers independently of whether their parent still exists.
- Refuse at capacity with actionable ownership information; do not create delayed surprise tiles.
- Start without a manager reserve. A reserve privileges the manager without solving fairness among other roots.
- If starvation proves material, add a configurable per-root ceiling beneath the aggregate cap. Per-tree limits alone cannot protect aggregate memory use.

The existing mechanism provides race safety, not equal resource shares. Those are separate guarantees.

**Permissions and autonomy**

Allow depth-0 agents to spawn supported agent types directly once the scoped policy is enforced. Requiring approval for every ordinary child would preserve the friction this task is meant to remove.

The child’s effective policy should be no broader than the parent’s: folder access, sandbox, approval rules, tool restrictions, network policy, and delegated task authority. A launch folder is a working directory, not filesystem confinement. Provider-specific launchers must enforce equivalent restrictions; where they cannot, require approval instead of silently weakening the policy.

For the first implementation, keep unrestricted `shell`/`lazygit` creation outside this new automatic agent delegation grant. A plain shell can bypass restrictions enforced only by an agent harness. Scoped shell support is reasonable once execution policy is enforced at the host/process boundary.

Preserve `allowed` and `leaveAlone` in worker briefs, but distinguish their instructional meaning from enforceable capabilities. `allowed` is free text today; it cannot safely be treated as a machine-comparable permission set.

**Task ownership and parallel requests**

`mine()` only establishes that the task is on the caller’s workdesk. It does not establish ownership.

A scoped `hand_over_task` should require:

- A current whole-task coordinating try, or an explicit grant over the delegated part.
- A named part within that scope.
- An owned worker as recipient.
- No displacement of another agent’s held part.
- Existing folder checks and inherited restrictions.
- No implicit whole-task transfer, takeover, or `elsewhere` override.

A part worker must not acquire authority over unrelated sibling parts. If subdivision is needed, represent the narrower delegation explicitly.

Keep `apply_suggestion` manager-only for this task. It changes the user’s brief, and no Done when condition requires expanding it. A future alternative could consume a recorded user decision bound to the exact suggestion, rather than trusting an agent-supplied quotation.

For parallel `request_agent`, remove the same-try singleton restriction while preserving independent request IDs. Repeated calls can provide concurrency; a batch API is optional. Each request needs independent approval, rejection, withdrawal, execution, and delivery state.

Existing duplicate-press protection and remembered execution results are useful. Extend coverage for out-of-order answers, cap refusal, restart, withdrawal during execution, and delivery retry. Answering one request must not clear the try’s waiting state while others remain pending.

This directly overlaps T-114’s proposed ask ledger and composer dock. Share request identity and settlement semantics; avoid implementing a second approval-card lifecycle.

**Comparison with other systems**

| System | Verified approach and implication |
|---|---|
| Claude Code | Current subagent documentation supports bounded nested delegation with depth enforcement and tool restrictions. Agent Teams separately documents lead-only team management and no nested teams. These are distinct models; “Claude never allows nesting” is outdated as a general claim. Adopt explicit depth and tool attenuation. [Subagents](https://code.claude.com/docs/en/sub-agents), [Agent Teams](https://code.claude.com/docs/en/agent-teams) |
| OpenAI Codex | Subagents inherit the parent’s current sandbox and approval settings. Current source separates concurrency configuration from nesting; `max_depth` is explicitly V1-only and ignored by V2. Avoid copying historical fixed limits as universal behavior. [Subagent permissions](https://learn.chatgpt.com/docs/agent-configuration/subagents), [configuration source](https://github.com/openai/codex/blob/main/codex-rs/config/src/config_toml.rs) |
| OpenAI Agents SDK | Agents-as-tools retain coordinating ownership; handoffs transfer active conversational control. The application defines orchestration and parallel execution. Feynest’s worker-part delegation fits the former pattern. [Orchestration](https://openai.github.io/openai-agents-python/multi_agent/) |
| Cursor | Its published scaling experiment separates recursive planners from focused workers. This supports distinct coordination capabilities, but is research evidence, not a documented cross-tree security contract. [Scaling agents](https://cursor.com/blog/scaling-agents) |
| Devin | Managed child sessions have isolated VMs, individual visibility, messaging, consumption monitoring, and sleep/termination controls. Adopt visible child lifecycle and resource ownership; shared local terminals do not provide VM isolation. [Managed Devins](https://cognition.com/blog/devin-can-now-manage-devins) |
| Capability systems / Unix | Capability systems emphasize explicitly granted, limited authority. Unix process groups help lifecycle management, while credentials govern permissions; parentage or group membership alone is insufficient isolation. [Agoric](https://docs.agoric.com/guides/js-programming/hardened-js), [Unix credentials](https://man7.org/linux/man-pages/man7/credentials.7.html) |

These are documentation comparisons, not performance benchmarks. Public sources do not establish Cursor/Devin’s exact internal recursion limits or cross-tree authorization rules.

**Implementation and verification sequence**

1. Bind authenticated callers and centralize scoped authorization; cover raw CLI and workflow entry points.
2. Add persistent lineage, bounded depth, and effective permission inheritance.
3. Enable scoped spawn, prompt, connect, watch, and close, preserving global manager checks.
4. Add task-part delegation and parallel request handling, coordinated with T-114.
5. Update MCP descriptions, generated task instructions, refusal messages, prompt attribution, snapshot handling, and tray ownership views.
6. Verify live manager/non-manager concurrency, restore, parent closure, cap contention, and permission inheritance.

Relevant existing suites include worker-cap, node-close, task-runner, task-model, canvas-guide, node-watches, terminal-credentials, API auth, and manager-role tests. All **127 selected tests passed**. Some intentionally assert today’s manager-only behavior and singleton request restriction; replace those assertions only alongside the implementation.

All five Done when lines remain **unmet or unverified for the new behavior**. Baseline close isolation, admission races, and manager task restrictions have coverage; scoped spawning, depth enforcement, complete cross-tree route protection, and parallel approvals still require implementation and new tests.

The manager’s main product decisions are the cross-tree watch exception, automatic shell access, approved deeper delegation, and resource-share policy. The recommendations above provide defaults for review alongside T-114.

## Proposed permission matrix

This matrix expands the proposal above. “Own” initially means a direct child/resource of the authenticated caller, on the same open workdesk. Explicit user-approved exceptions are narrow grants, never a transfer of the manager role. Every allowed operation remains subject to argument validation and effective policy.

| Operation | Workdesk manager | User-started root, depth 0 | Worker, depth 1 or deeper | Boundary / exception |
|---|---|---|---|---|
| Spawn supported agent, wired to self | Allowed under shared admission | Allowed under shared admission and inherited policy | Denied without bounded spawn approval | Approval permits the specified launch, not unlimited recursive authority |
| Spawn unrestricted shell/lazygit | Preserve existing authority | Approval required under recommended initial policy | Approval required | Plain shell is not confined by agent-only permission rules |
| Spawn browser, wired to self | Allowed under browser cap | Allowed under browser cap | Preserve allowed resource creation under browser cap | Browser profile/drive policy remains a separate check |
| Spawn terminal/browser with `connectTo: other` | Allowed within workdesk | Denied by default | Denied by default | Retains the brief’s manager-only convenience path |
| Connect caller/self and own resources, or two own resources | Allowed | Allowed | Allowed for owned resources | Validate ownership of both endpoints; no ownership gained from a wire |
| Connect cross-tree endpoints | Allowed within workdesk | Denied | Denied | Specific user-approved communication can be applied through a separate grant |
| Prompt own worker | Allowed | Allowed | Allowed if it has an approved child | Sender attribution must identify actual caller |
| Prompt cross-tree terminal | Allowed within workdesk | Denied | Denied | Existing approved wire messaging stays a separate capability |
| Ask/send along an authorized wire | Preserve existing behavior | Allowed by wire’s defined capability | Allowed by wire’s defined capability | Messages do not constitute permission approval or task ownership |
| Watch own worker | Allowed | Allowed | Allowed | Existing cycle and watch-count guards remain |
| Watch cross-tree through explicit ask wire | Allowed | Recommended to preserve; decision pending | Recommended to preserve; decision pending | Strict acceptance wording would instead require denial |
| Watch unwired cross-tree terminal | Allowed within workdesk | Denied | Denied | No transitive authority from incidental graph reachability |
| Close own agent-started terminal/browser | Allowed with existing busy checks | Allowed with existing busy checks | Allowed for owned resource | `force` bypasses busy refusal, never ownership checks |
| Close another tree’s agent-started node | Allowed with existing busy checks | Denied | Denied | Orphan recovery remains manager/user action |
| Close user-opened node | Denied | Denied | Denied | Preserve existing protection even with `force` |
| Hand over named, unheld task part | Preserve existing authority | Allowed only within current coordinating task scope, to own worker | Only within explicitly delegated scope, to own approved worker | No stopping another owner, whole-task transfer, or unrelated sibling-part control |
| Global task handover / reassignment | Allowed | Denied | Denied | Scoped part delegation must not invoke displacement behavior implicitly |
| Request an agent approval | Existing direct-manager tools remain primary | Multiple independent requests allowed | Multiple independent requests allowed | Approval execution rechecks caller, task try, policy, depth grant, and cap |
| Apply suggested brief | Allowed on user’s word under existing contract | Denied | Denied | A future recorded-decision capability is separate work |
| `finish_task({take_over:true})` | Allowed under existing inactive-try checks | Denied | Denied | Own assigned-part reporting remains available |
| `update_handover`, `start_task`, `end_task` | Allowed | Denied | Denied | Manager status checked live on each call |

Manager authority is workdesk-scoped and does not waive OS/provider restrictions or the user-node close protection. User-approved cross-tree communication should not grant cross-tree close, global task control, or broader spawn permissions.

## Implementation blueprint for review

### 1. Normalize caller identity and authorization

- In `electron/api-server.ts`, use the verified terminal credential for agent actor selection. Reject a URL/body actor mismatch before any side effect. Do not interpret failed actor resolution as a user-origin request.
- Introduce a small main-process policy module for action-specific checks, rather than replacing `requireWorkspaceManager` with a single permissive boolean. Keep the live manager check for global operations.
- Normalize terminal, browser, and note ownership into a shared read model. Keep provenance distinct from communication wires and task assignment.
- Make privileged user-origin CLI/API operations distinguishable from agent requests. The shared launch bearer token alone must not let a terminal switch to the trusted user control plane.
- Apply the same policy to raw terminal lifecycle routes and approved/workflow launch entry points. Inspect `headless-runtime/api-server.ts` for equivalent enforcement or explicitly unsupported workdesk operations.
- Recheck authorization at the mutation point after asynchronous admission or approval waits. Manager reassignment, parent closure, workdesk switches, and task reassignment must take effect.

### 2. Persist bounded lineage and effective launch policy

- Record host-assigned parent/root/depth when an agent-origin node is created; preserve it through snapshots and terminal/chat transitions. Use `parentTerminalId` for compatibility and presentation, with durable lineage available when an ancestor is removed.
- Relevant surfaces: `src/types/index.ts`, `src/App.tsx` creation and lookup hooks, `src/actions/terminalSceneActions.ts`, `src/stores/projectStore.ts`, `src/snapshotBridge.ts`, and `electron/task-terminal-snapshot.ts`.
- Do not trust submitted parent/root/depth fields. A CLI `--parent-terminal` is presentation metadata only unless authorized by the actual caller’s launch grant.
- Capture effective launch policy from the parent and apply it explicitly. Do not allow `undefined` to fall through to saved Full Access preferences for agent-origin launches.
- Validate workflow/assignment/repository identity against host-owned orchestration state before allowing a workflow launch. Workflow metadata alone must not bypass admission or depth policy.
- Unknown ancestry on restored agent-origin terminals remains non-root. Migration must not infer user-origin authority from an absent parent tile.

### 3. Route all managed creation through common admission

- Retain `WorkerAdmission` serialization per kind; validate distinct actors competing for the last slot, not only two requests from one manager.
- Define the accounting domain explicitly: one workdesk, one app instance, or machine-wide. Current renderer accounting must not be described as a verified machine-wide census.
- Cover spawn failure, retained/stashed nodes, restore, orphaned children, workflow launches, approval launches, and headless lifecycle in accounting tests.
- No approval bypasses the aggregate cap. A refused approved launch stays independently retryable without reexecuting another request.
- Return actionable refusal data: resource kind, count, limit, and ownership. Avoid telling a non-manager to close another tree’s worker.

### 4. Open scoped orchestration operations

- `spawnTerminal`: authenticate caller; check direct-spawn authority, supported type, folder scope, effective policy, and `connectTo`; admit creation; preserve automatic self wire and `watch:true` registration.
- `sendPromptToNode`: authorize the specific target, then reuse existing delivery/idempotency. Change `managerPromptText` and related descriptions to reflect actual sender authority.
- `connectNodes`: validate both endpoint kinds/IDs and both ownership predicates. Self is allowed as an endpoint. A newly created wire does not grant control of unrelated nodes.
- `watchNodeFor`: retain direct ownership checks and explicitly implement the chosen ask-wire exception. Keep self-watch, cycle, confidence, and watch-limit behavior.
- `closeNodeFor` / `node-close.ts`: preserve user-node refusal, ownership checks, and busy/unknown refusal behavior. Align raw destroy routes.
- Keep `update_handover`, `start_task`, `end_task`, and takeover gates unchanged except for authenticated-actor enforcement.

### 5. Add scoped task-part delegation

- In `electron/task-runner.ts`, authorize a current coordinating task scope before calling general `handOver`.
- Require a named part and owned agent recipient. Refuse another holder’s part before the existing stop/replace logic can execute.
- A part-only participant cannot hand out sibling parts. If approved subdivision is required, introduce an explicit delegation relationship rather than treating participation as whole-task ownership.
- Keep folder checks; a scoped caller cannot use `elsewhere:true` to widen scope. Preserve brief restrictions and distinguish instructional `allowed` from effective runtime policy.
- Preserve `apply_suggestion` and takeover as manager-only. Own-part reports must not mark unrelated parts or the overall task complete.

### 6. Coordinate parallel approvals with T-114

- Remove the per-try pending-agent-request singleton in `shared/task.ts`, while retaining one immutable ID per request and one execution result per approved operation.
- Keep duplicate submit protection per request; different requests may execute independently and compete through shared admission.
- Derive waiting/asked state from remaining unresolved requests. `answered()` currently clears try flags for one answered request; multi-request behavior must not prematurely settle the try.
- Reuse T-114’s identity, in-flight submission, settlement, and hydration rules. Relevant UI includes `src/tasks/TaskAsks.tsx`, `src/toolbar/chat/TaskTray.tsx`, tray models, and the planned shared dock.
- Treat cancellation during side effects explicitly. Withdrawal must not claim an already-created worker was never launched. Persist enough operation state to prevent duplicate creation after delivery retry or restart; in-memory execution locking alone is not a durable exactly-once guarantee.
- Repeated `request_agent` calls satisfy parallel approvals; implement an atomic or partially successful batch API only if the user needs that additional contract.

### 7. Update contracts and agent-facing guidance

- Update `feynest-bridge/src/mcp-server.ts` tool titles, descriptions, schema guidance, and actor expectations.
- Update `electron/task-instructions.ts`, `shared/manager-role.ts`, and corresponding description/briefing tests so a root agent does not keep being told every helper requires approval.
- Update scoped refusal codes/messages without treating a wire as ownership. Suggested distinct reasons include depth denial, target-not-owned, actor mismatch, policy escalation, and worker cap; final names should follow repository conventions.
- Keep React system access behind the existing typed preload API. The current architecture document names `window.feynest`; the supplied older rule names `window.tacit`. This proposal does not require renaming or a platform abstraction rewrite.

## Open user decisions for the Workdesk Manager

These choices are not approvals. Present them through the in-chat question tool, in small rounds, before implementing behavior that depends on an answer.

| Decision | Recommended option | Alternatives / effect |
|---|---|---|
| Cross-tree watches through an existing ask wire | Preserve explicit ask-wire watch access as a narrow grant | Strict 403 on every non-owned target would remove existing behavior and matches the broadest reading of the Done when text |
| Automatic worker types | Supported agent workers initially; unrestricted shell/lazygit needs approval | Automatically permit shells only with equivalent host-enforced execution restrictions |
| Recursion | Roots may directly launch depth 1; each deeper launch needs a bounded user approval | Configurable greater depth per root is possible, but must not reset on restore, close, workflow launch, or role change |
| Approved descendants: control scope | Direct-child control for the first release | Ancestor control of the full subtree is useful for deeper delegation, but needs explicit lineage checks and revocation rules |
| Resource fairness | Aggregate cap, no manager reserve initially | Add per-root ceiling or manager reserve; ceilings reduce monopolization but may strand capacity, reserves favor the manager |
| Accounting domain | State the real domain and enforce all managed entry points before promising machine-wide safety | Machine-wide across multiple app instances requires a shared host-level admission authority; current renderer count is insufficient |
| Parent closure | Preserve children as visible orphans, block expansion, permit user/manager recovery | Explicit stop-tree action can be offered separately; do not silently cascade termination |
| Worker folders | Inherit parent’s effective filesystem scope; select launch folder only within it | Workdesk-wide folder selection is broader authority and needs an explicit grant when parent scope is narrower |
| Scoped task delegation | Whole-task coordinator may hand named unheld parts to its own workers; part-only agents need explicit narrower grants | Arbitrary part reassignment would allow stopping other agents and exceeds scoped delegation |
| `apply_suggestion` | Keep manager-only in T-115 | Future exact-suggestion user-decision grants can enable scoped application without trusting free-text approval claims |

## Verification record and acceptance plan

Baseline commands run without output piping:

```sh
pnpm exec tsx --test tests/worker-cap.test.ts tests/node-close.test.ts tests/task-runner.test.ts tests/task-model.test.ts tests/api-server-auth.test.ts tests/manager-role.test.ts
pnpm exec tsx --test tests/canvas-guide.test.ts tests/node-watches.test.ts tests/terminal-credentials.test.ts
```

Results: first command 107 passed; second command 20 passed; zero failures. No full-suite, live Electron, adversarial API, or provider permission-inheritance verification was performed. Existing tests validate the baseline, including behaviors this task would deliberately change.

| Done when ID | Current evidence | Required implementation verification |
|---|---|---|
| `c892d30b99` | Existing MCP/CLI gates confirmed; cap serialization tests pass | Manager plus distinct user root spawn concurrently; root receives valid self wire and watch; shared last-slot contention admits exactly one |
| `290ec7e4e3` | No scoped recursion guard found in audited creation paths | Worker direct spawn denied; bounded approval permits only specified extra launch; missing parent, restore, alternate CLI/workflow routes, and invalid actor cannot reset depth |
| `0da07d0b04` | Own close and cross-owner close denial covered; prompt/connect still manager-only | Own-resource connect/watch/prompt/close and own-task part delegation pass; other-tree/user targets fail; force and supplied parent fields do not bypass scope; chosen wire-watch exception covered explicitly |
| `0a22cc1e11` | Same-try singleton source and existing rejecting test identified | Two requests coexist; approve/reject out of order; duplicate presses execute once; cap refusal/retry independent; remaining request keeps waiting state; reload and delivery retry do not duplicate workers |
| `5afaf76d34` | Existing manager task restrictions and node close protection pass baseline tests | Authenticated route-level 403 tests for global operations and cross-tree control; manager reassignment revokes global access immediately; raw CLI lifecycle routes cannot bypass scoped policy |

The manager should coordinate test ownership with T-114 before parallel implementation touches `shared/task.ts`, `electron/task-runner.ts`, TaskAsks, or the composer dock. This document is the review artifact; it does not complete T-115.
