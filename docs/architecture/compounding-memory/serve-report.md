# T-45: bounded procedure serving

First part only: procedure lookup, title-only launch briefs, evidence and served
ledger events. Implementation commit: `15c58b7d`; subsequent verification commit
adds the tool inventory expectation and ensures title rendering and ledger
versions use one store snapshot.

## Behavior

- `get_procedure({scope,name})` goes through the MCP bridge to
  `POST /terminal/:id/procedure`. Per-terminal credentials must match the route.
  Feynest derives the audience from that terminal's own task metadata, including
  when another workdesk is active. Caller-supplied audience/environment is ignored.
- Only active, untainted, non-native, non-superseded procedures are eligible.
  Required branch equality and version-prefix matching follow T-36's
  `memory-search/engine.ts` behavior. Branch is observed with bounded read-only
  git; tool versions remain unknown, so tool-constrained procedures are withheld.
- Launch briefs carry description plus scope/name for lookup, never procedure
  bodies, including the budget fallback. Full lookup returns version, strength,
  body (including Needs approval), and evidence refs. It grants no permission.
- Served events distinguish `brief-title` from `get_procedure`. The store checks
  the served procedure's version and eligibility under its scope lock, so a
  concurrent edit/withdrawal/forget refuses stale delivery. Nothing emits an
  applied or outcome event merely because it was served.

## Checks (2 Dec 2026)

Passed:

- `pnpm typecheck`
- `pnpm exec tsc --noEmit -p tsconfig.node.json`
- `pnpm exec tsc --noEmit -p eval/memory/compounding/tsconfig.json`
- `pnpm --dir feynest-bridge typecheck` and `pnpm --dir feynest-bridge build`
- Focused procedure/store/brief/model tests: **48 passed**.
- Frozen acceptance subject (`--subject eval/memory/compounding/subjects/serve.ts`):
  **8 passed, 0 failed, 48 pending**. The subject advertises only brief and
  procedure-serving capabilities; pending checks belong to other streams.
- Frozen hash check: all **53** frozen files unchanged.
- Bridge schema validation passes, including the new tool's actual registered schema.

Full suite is **not green**. `pnpm test --test-concurrency=2` completed with
**2,261 passed, 3 failed, 35 todo** (2,299 total). Log:
`/private/tmp/feynest-t45-full-test.log`.

Failures:

1. `agent-adapters.test.ts`: installed OpenCode `models` exits status 1 in the
   isolated service probe; its output is suppressed by that existing test.
2. `agent-diagrams.test.ts`: `claude_flow` routing reports `a35 found a way`.
3. The same diagram test file's label test then reads an undefined route label.

A separate run of the diagram/schema/flowchart files passed all diagram and
schema checks, but the flowchart speed check exceeded its time budget. The
initial unrestricted full run also showed diagram/time-budget failures. These
paths were not changed by this stream; no tests were weakened or routing changes
made to chase their intermittent results.

## Integration and remaining work after part 1

The manager assigned part 2 on 2 Dec 2026. The following section supersedes
part 1's feedback/recheck limitations. Engine integration review and live
OpenCode transfer remain separate.

## Part 2: verified feedback and recheck

The manager corrected the handover: **there is no Contract 6**. This part follows
execution Contracts 2–3, the serve stream, plan Serve, and the review's launch
brief and drift guidance.

- Full lookup now returns a random served receipt. The new authenticated
  `report_procedure_applied` tool accepts that receipt, scope/name/version and a
  current task/try. It records an **unverified application claim**. It accepts no
  caller-provided successful outcome or evidence as proof.
- The scope-locked store validates the exact served version, receipt owner,
  audience and task binding. Repeated calls/retrievals do not multiply verified
  uses for one task try. A receipt cannot be rebound to another task.
- Main process reconciles task changes and persisted tasks at restart. TaskEvidence
  now retains the observed test timestamp and environment in the durable report.
  Only a post-application, current observation can generate an outcome. Success
  also requires every Done-when check to be observed (`saw`). Legacy prose,
  agent claims, stale reports, shared/ambiguous evidence, dropped runs, and tests
  before application remain unknown. Strength is never promoted by this path.
- Verified failure and its recheck transition share one journal transaction.
  Crash recovery and repeated reconciliation are idempotent. A later verified
  failure also invalidates an earlier successful report. Edited/replaced/forgotten
  versions reject late evidence without changing the replacement.
- Lookup, launch brief generation and observed test fingerprints detect known
  branch/tool drift and mark that exact current version recheck with CAS. Unknown
  environment observations only withhold; they do not invent drift. Tool versions
  are still unknown in the production observer, so constrained uses remain
  withheld until a reliable tool-version observer is supplied.

Part 2 validation:

- Focused serving/feedback/store/task/evidence/schema checks: **124 passed**,
  including actual TaskEvidence → task finish → restart reconciliation, crash
  recovery, receipt/version/audience checks and unchanged UC4 procedure data.
- Frozen serve subject: **8 passed, 0 failed, 48 pending**. The existing adapter
  does not implement the engine's search gate, so the frozen UC4 search/feedback
  chain remains explicitly pending. Production feedback and UC4 drift/unknown-ref
  behavior are covered directly in focused tests; no fixture was changed.
- All **53** frozen files unchanged.
- App, Node, bridge and eval typechecks passed. No fresh dependency installation,
  package build or download was performed for part 2.
- Full `pnpm test --test-concurrency=2`: **2,273 passed, 1 failed, 35 todo**
  (2,309 total). The failure is the unchanged `agent-diagrams.test.ts`
  `claude_flow` route assertion (`no found a way`). Log:
  `/private/tmp/feynest-t45-feedback-test.log`. Two final focused integration checks
  were added after that full run and are included in the 124-pass focused result.

Integration overlap: `electron/main.ts`, `api-server.ts`, `memory-store.ts`,
`shared/task.ts` and `TaskEvidence` now connect durable observations to procedure
feedback. No engine implementation, frozen fixture, approval state, main branch,
push or release was changed. Local dependency symlinks remain uncommitted.
