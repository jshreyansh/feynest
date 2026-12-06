# Activity episodes (T-42)

Contract 4 lives in `shared/episodes.ts`. `EpisodeService` reads the local decision
record, board task objects, and **kept, masked** transcript files. It never reads
native CLI homes. `EpisodeStore` atomically writes private JSON manifests under
`<feynest data>/episodes/<workdesk>/<episodeId>.json`; repeat assembly replaces the
same stable task-try or run-terminal manifest.

Main-process lifecycle hooks assemble on board changes (coalesced for 250 ms) and
after a durable run end, waiting for TranscriptKeeper's scheduled copies first.
Run-end assembly refreshes overlapping task reports after those copies land.
There is no startup historical import, UI, IPC, or curator in this stream.

## Evidence and interpretation

- Board refs use `task:<task.id>#<try.id>` and `check:<task.id>#<line.id>`.
  Capture refs use `record:<event_id>`. Board decisions resolve through their
  containing task try. No permission is granted by storing an answer.
- `capture.task_id` is a **run** id, not a board task id. Task joins use terminal
  and time bounds. Simultaneous assignments on a terminal withhold capture and
  transcript evidence; the manifest explains the ambiguity. Only the report's
  own try gets its checks. Earlier tries retain gaps rather than inheriting the
  latest report.
- The task folder and try path must resolve to the same canonical repository.
  A linked try retains its actual worktree. Missing paths or different
  repositories produce a gap-only manifest with no
  evidence, decisions, corrections or checks, an unknown outcome and unknown
  environment. The existing stable manifest is replaced so earlier evidence is
  not left available. Its original scope metadata is retained for diagnosis;
  the run hook still excludes it from broader workdesk chat episodes.
- `accepted` requires explicit user closure with a non-stale report for the try;
  `checked` requires every Done-when line to have an observed `saw` proof. Claims,
  failures, stale reports and idle run endings are `unknown`. Dropped is a
  disposition, not a failed technique.
- New capture entries mark explicitly supplied intents in provenance. The old
  inferred `decision` default on a user prompt does not establish a decision:
  ordinary questions and requests remain evidence references. Explicit user
  decision/correction tags and board answers retain their attribution. A one-time
  approval remains task evidence. Older
  explicit correction intents remain readable (capture never inferred those).
  A small shared lexical classifier also records correction candidates; those
  are not confirmed lessons. Injected app, harness and agent messages remain
  evidence only. Production and the frozen-source adapter use the same
  classifier and folder gate; eval has no separate correction heuristic.
- Free-chat episodes require a recorded run start/end and carry workdesk scope
  only (folder and worktree null). Terminals assigned to overlapping board tasks
  do not also create broader chat episodes.
- Transcript refs use `transcript:<provider>:<session>#<first>-<last>`. Turns are
  ordinal message-bearing entries in the kept JSONL: Claude user/assistant/tool
  rows, Codex message response items, OpenCode message rows. Metadata and separate
  OpenCode tool parts do not increment the ordinal; tool parts are still inspected
  for web taint. Only timestamped messages inside the span are referenced. Missing
  files, malformed rows, unknown spans and unrecorded environment get explicit
  gaps. No transcript text is copied into a manifest.
- Browser reads by the terminal, tainted journal writes, and web tool/URL markers
  in bounded transcript rows propagate web taint conservatively. Missing evidence
  is not proof of absence of web use; downstream admission must inspect gaps.

Reads have a 32 MiB decision-record budget per assembly and a 32 MiB limit per
transcript. Budget exhaustion is a gap; an unavailable run start is an error
rather than an invented boundary. Lifecycle errors are logged with `[episodes]`.
Branch/tool versions stay unknown: current git state is not historical evidence.
Old session capture rows may already have null IDs because the envelope used to
overwrite them. New writes and legacy normalization preserve IDs; old lost IDs
cannot be reconstructed without another source such as run-end transcript links.

## Verification

```
pnpm exec tsc --noEmit -p tsconfig.episodes.json
pnpm exec tsx --test tests/episodes.test.ts tests/capture-service.test.ts tests/transcript-keeper.test.ts
pnpm eval:memory:acceptance --subject eval/memory/compounding/subjects/episodes.ts
```

The subject claims only `episodes`: both frozen episode cases run, and other
contracts remain explicitly pending. All tests use temporary fixture directories.
The tests exercise real CaptureService/TranscriptKeeper and real board object
formats; no installed app, real user task data, or product agents are exercised.

Validation on 2 Dec 2026: renderer, Electron and episode typechecks pass; 55
focused episode/capture/transcript/old-note tests pass; the frozen subject reports
2 pass, 0 fail, 54 pending. Full `pnpm test` with all installed local subproject
dependencies reports 2,245 pass, 3 fail, 3 skipped, 35 todo. Failures are existing
flowchart speed and two turn-checkpoint timeout assertions under load, outside
the changed files. The broader memory-eval typecheck is blocked by the existing
`subjects/today.ts` adapter missing store-v2 MemoryNote fields; the episode
subject itself typechecks via `tsconfig.episodes.json`. Dependency symlinks are
local setup only and are excluded from the commit.

Try 2 addresses the review blockers with regression tests for untagged prompts,
explicit/injected intents, folder mismatch/missing paths, replacement of earlier
evidence, prevention of workdesk-chat fallback, and eval/production parity.
The frozen fixture format records its path in `sources.environment.repo`; it
has no per-try path, so that recorded path is what its folder gate verifies.
Production checks `Try.worktree`. Existing v2 decision intents without the new
explicit marker remain evidence rather than being guessed into decisions.
