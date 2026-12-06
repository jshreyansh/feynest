# Compounding memory: execution plan and shared contracts

Companion to [plan.md](plan.md). Approved to start by the user on 2 Dec 2026.
Every worker reads plan.md and this file first and codes to the contracts below.
A change to a contract goes through the manager, not into one stream.

## Branches and worktrees
- Integration branch `compounding-memory`, cut from `memory-engine-pilot` (88601d7c).
  The manager merges streams into it. Nothing goes to `main`, nothing is pushed,
  nothing is released without the user's OK. The T-35 fixes on main are merged
  at release time.
- One worktree per stream, branch `cm/<stream>` from `compounding-memory`:
  `/Users/openclaw/tacit-cm-<stream>`. Do not touch `/Users/openclaw/tacit-memory-engine`
  (T-34) or `/Users/openclaw/tacit` (main, holds the user's pending T-35 work).
- Never commit symlinked node_modules/agent/browse/eval/axiom/feynest-bridge.
- Commit on your own `cm/<stream>` branch freely; the manager reviews and merges.

## Rules for every stream
- Platform boundary (CLAUDE.md): React only via `window.feynest`; narrow, validated IPC.
- Markdown notes are the source of truth; everything else rebuilds from them plus the ledger.
- Old notes must load unchanged (back-compat test required).
- Read-only: `~/.feynest`, `~/.claude`, `~/.codex`. Tests use temp dirs or `~/.feynest-dev`.
- No hosted APIs or paid services. Testing agents are OpenCode (free Big Pickle) only.
- Root cause first; no silent fallbacks; a degraded state is reported, not hidden.
- `pnpm typecheck` and `pnpm test` pass; run tests unpiped.

## Contract 1: notes (shared/memory.ts), backward compatible
- New kind `procedure`. Its body uses these markdown headings, in order, so it stays
  readable: `## Use when`, `## Don't use when`, `## Steps`, `## Checks`, `## Stop if`,
  `## Needs approval`, `## Environment`. Missing sections are allowed.
- New optional frontmatter (absent = today's behaviour):
  - `version: <int>` (starts at 1; bumps on every body/description change)
  - `strength: provisional | proven` (procedures; default provisional)
  - `learned_by: you | agent:<terminal> | curator:<runner>` (runner = opencode | local | claude | codex)
  - `evidence: [<ref>]` where ref = `task:<taskId>#<tryId>`, `record:<entryId>`,
    `transcript:<sessionKey>#<startTurn>-<endTurn>`, `check:<taskId>#<lineId>`, `note:<scope>/<name>@<version>`
  - `applies_to: { branch?, tools?: { <name>: <version> } }` (procedures; environment gate)
- `MemoryStatus` gains `archived` and `recheck`. Lifecycle: pending → active →
  recheck | outdated (superseded) | archived. Forget = erase (file, history, ledger
  payloads, index entries), recorded as a bare `forgotten` event.
- Fix: a pending note that `replaces` another does NOT mark it outdated; supersession
  is applied when the pending note is admitted.

## Contract 2: history and ledger (electron/memory-store.ts)
- Before a note is overwritten, its previous version is copied to
  `<scope dir>/.history/<name>/v<version>.md`.
- Ledger: append-only JSONL at `<memory root>/.ledger/<YYYY-MM>.jsonl`, one event per line:
  `{ "at", "type", "scope", "note", "version", "by", "reason"?, "episode"?, "task"?, "evidence"?, "detail"? }`
  `type` ∈ proposed, admitted, rejected, edited, served, applied, outcome, recheck,
  archived, restored, superseded, forgotten, auto-enabled, auto-disabled.
- Writes use an expected `version` (compare-and-swap); a mismatch is a conflict
  returned to the caller, never a silent overwrite. One writer per scope (lock).
  Multi-file changes (supersede) go through a journal entry so a crash recovers
  to one consistent state.

## Contract 3: engine API (electron/memory-engine.ts, utility process)
```
search(query, {
  audience: { workdesk: string, folder: string | null, worktree: string | null },
  kinds?: MemoryKind[], sources?: ("notes" | "sessions")[], limit?: number,
}) -> {
  hits: [{ doc: string, source: "note" | "session", scope?, kind?, status?, score: number, why: string[] }],
  abstained: boolean,          // true = nothing relevant enough; hits may be empty
  coverage: { notes: "ok" | "degraded" | "off", sessions: "ok" | "degraded" | "off", reason?: string },
}
```
- Gates run before ranking: audience (sessions too), status (only active and, when
  asked, recheck with a flag), taint, environment. Current decision ranks above the
  note it superseded; superseded notes are returned only when asked for history.
- Built-in meaning search: a quantized small embedding model + ONNX runtime ship in
  the app (arm64 and x64). Report the size added.

## Contract 4: episodes (phase 3)
`<feynest data>/episodes/<workdesk>/<episodeId>.json`:
`{ id, scope:{workdesk,folder,worktree}, task?:{id,n,try,part}, chat?:{terminal,from,to},
   agents:[{terminal,cli,name}], outcome:"accepted"|"checked"|"dropped"|"unknown",
   corrections:[{at,text,ref}], decisions:[{at,text,ref}], checks:[{line,how:"saw"|"says"|"no",ref}],
   environment:{repo,branch,tools}, evidence:[ref], gaps:[string], webTainted:boolean, assembled_at }`
Points to evidence; never copies whole transcripts.

## Contract 5: proposals (phase 4, also used by agent-at-finish in level 0)
`{ kind: "decision"|"preference"|"fact"|"procedure", scope, name, description, body,
   replaces?, evidence:[ref], episode?, runner, why }`
The controller rejects a proposal whose evidence refs don't resolve, whose scope is
wider than its evidence, or that is web-tainted without review.

## Streams and order
| Wave | Stream | Task | Depends on |
|---|---|---|---|
| 1 | `eval` | Acceptance fixtures + harness for use cases 1–7, held-out questions, keyword vs hybrid vs today | contracts |
| 1 | `store` | Contracts 1–2: procedure kind, versions/history, ledger, CAS + lock + journal, pending fix, forget | contracts |
| 1 | `engine` | T-36: contract 3, utility process, built-in quantized model, gates, abstention, packaging | contracts |
| 2 | `episodes` | Contract 4 assembler from capture + tasks + transcripts | store |
| 2 | `curator-spike` | Pick ONE local curator model: 2–3 open candidates on fixture episodes; OpenCode Big Pickle baseline | eval (fixtures) |
| 3 | `curator` | Controller, admission policy, graduation, runners (agent + local), agent-at-finish proposals | store, episodes, spike |
| 3 | `serve` | Brief with procedure titles, get_procedure, served/applied/outcome, recheck | store, engine |
| 4 | `panel` | T-31 Memory panel on learned objects, review card, digest, curator settings | curator, serve |
| 5 | `prove` | E2E in the dev app with OpenCode agents, paired runs, dogfood, release prep | all |

## Where the user is needed
- Seed examples for tests (default: the five in plan.md H, unless the user changes them).
- Phase 4 spike: OK to download 2–3 candidate models (2–3 GB each; ~11 GB free).
- Curator confirm-mode runs: confirm or reject cards.
- Panel design review; final publish OK.
