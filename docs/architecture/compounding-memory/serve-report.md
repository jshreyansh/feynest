# T-45: bounded procedure serving

First part only: procedure lookup, title-only launch briefs, evidence and served
ledger events. Implementation commit: `15c58b7d`; subsequent verification commit
adds the tool inventory expectation and ensures title rendering and ledger
versions use one store snapshot.

## Behavior

- `get_procedure({scope,name})` goes through the MCP bridge to
  `POST /terminal/:id/procedure`. Per-terminal credentials must match the route.
  Tacit derives the audience from that terminal's own task metadata, including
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
- `pnpm --dir tacit-bridge typecheck` and `pnpm --dir tacit-bridge build`
- Focused procedure/store/brief/model tests: **48 passed**.
- Frozen acceptance subject (`--subject eval/memory/compounding/subjects/serve.ts`):
  **8 passed, 0 failed, 48 pending**. The subject advertises only brief and
  procedure-serving capabilities; pending checks belong to other streams.
- Frozen hash check: all **53** frozen files unchanged.
- Bridge schema validation passes, including the new tool's actual registered schema.

Full suite is **not green**. `pnpm test --test-concurrency=2` completed with
**2,261 passed, 3 failed, 35 todo** (2,299 total). Log:
`/private/tmp/tacit-t45-full-test.log`.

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

## Integration and remaining work

- Merge on `compounding-memory` through the manager; no main/push/release.
- Overlap to review with T-36: `api-server.ts` and `shared/memory.ts`; no engine
  files changed. Shared eligibility is in `shared/procedure-serving.ts`;
  `MemoryStore.recordEvent` has an opt-in `servedProcedureVersion` check.
- T-45 second part remains: verified applied/outcome feedback, recheck transitions
  on failure or drift, and integration with reliable tool-version observations.
  This part withholds drifted procedures but does not change their lifecycle.
- No live product-agent transfer test was claimed. Frozen fixtures and approval
  state were left unchanged. Dependency symlinks are local setup only and are
  excluded from the explicit-path commits.
