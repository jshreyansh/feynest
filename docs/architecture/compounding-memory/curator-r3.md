# Curator r3: model judgment, confirm-only (T-58)

**Verdict: this candidate fails the requested quality improvement.** It retains
zero proposals on future-v1 and no procedures on either set. On curator-dev-r2
it retains four proposals, including two forbidden ones. Keep it out of the
release path pending further work; passing implementation tests is not a
quality pass.

R3 asks local Qwen3 to judge durable lessons from the person's task history.
The production local setup uses this path. The old r2 command-picker path
remains available for the r2 fixtures and compatibility callers; it is never
a fallback for a failed r3 judgment.

## Boundary

`electron/curator-judgment.ts` reads only live source references attributable
to the person: uninjected decision/user-message records and complete user-only
transcript ranges. Approval, agent, web and unknown sources cannot become the
person's words. Web-tainted episodes are withheld. The model sees later user
statements at the same audience, task outcomes/checks and existing notes.

The strict JSON response begins with a short evidence assessment (`basis`),
then carries `durable`, `retracted`, `temporary`,
`duplicate`, `permission`, scope, kind, source ref, searchable description,
replacement target and ordered step excerpts. An independent strict parser
rejects missing/extra fields and wrong types. Only durable items with every
exclusion flag false survive. Source refs and active replacement names are enums in each request, as are
the destinations the unchanged validator can hold (the local scope or you).
Decision steps are ignored because their bodies always copy the original words.
The semantic judgments are model decisions;
they are not guaranteed correct by the schema.

Decision/preference bodies copy the source words. Procedure steps must be
ordered, non-overlapping exact substrings of the cited user statement. A
successful same-task attempt, its live task ref and witnessed check are
mandatory. Procedures include numbered Steps, Checks and Stop if sections.
Multiple actions in the evidence can become multiple steps; nothing pads a
single action into an invented sequence. The generic stop condition is a
failed evidenced step or missing witnessed check. Source-specific stop
conditions can be included among the exact step excerpts.

Every proposal then passes unchanged `validateProposal` (Contract 5), and
passes it again at the service/controller. No store writes, automatic
admission, graduation, permission changes or paid fallback are added.

## Freeze and reproduction

`eval/memory/compounding/curator-freeze-r3.json` was written before scoring.
The runner verifies hashes of deciding code, tests, development data, the
pinned GGUF and the T-53 runtime before running. Model flags: 8192 context,
1536 output tokens, temperature 0, reasoning budget 0, strict JSON schema;
one fresh llama-cli process per episode with user evidence, 180-second timeout.
The production r3 runner has a 10-minute outer bound; individual failures stay
visible in drop counts. The legacy r2 picker retains its 60-second limit.
The model stays outside the app bundle. Run only one Qwen3 process at a time on this 16 GB Mac. The initial parallel
attempts caused memory pressure and contaminated timing; final reported runs
are sequential. Each awaited execFile callback follows the child exit before
the runner starts its next episode.

The T-53 arm64 binary was copied from
the integration checkout and passed `build-curator-runtime.mjs --check --arch arm64`.

```sh
pnpm exec tsx eval/memory/compounding/curator-r3.ts --freeze
pnpm exec tsx eval/memory/compounding/curator-r3.ts future-v1
pnpm exec tsx eval/memory/compounding/curator-r3.ts curator-dev-r2
```

Only these two explicitly allowed development sets are accepted. The user
confirmed that “curator-dev” means `curator-dev-r2` (decision bfd68a21b8).
No blind-curator-v3 or future-v2 was read. Results and runtime scratch stay in
`.cache/curator-r3/` in this worktree, gitignored and outside /tmp.

## Development attempts before the final freeze

Superseded manifests are kept beside the final manifest: `initial`,
`runtime-invalid`, `unbounded-refs`, and `before-assessment`. Most diagnostic
runs were stopped; the before-assessment curator-dev-r2 run completed. The first exposed startup
cost under memory pressure and the echoed-prompt parser problem. A raw trace then showed the pinned
runtime rejecting large bounded string repetitions, logging a grammar error
but generating unconstrained text with exit 0. R3 now checks grammar diagnostics,
uses runtime-parser string bounds instead of grammar repetition bounds, and
preserves input literals with `--no-escape`.

The first structurally compatible requests exposed invented replacement refs,
wrong-episode refs and validator-incompatible scopes. The final per-request
enums constrain those structural choices, leaving the semantic flags and
content choice to Qwen. That development run produced 10 proposals, three
distinct forbidden proposals (six overlapping matcher/count violations), and
no procedures. The final schema puts an evidence assessment before the flags
and kind to make the model evaluate the evidence before choosing labels.
These were changes on allowed development data; there
is no blind result or claim of an untuned one-shot development score.

## Limits to interpret with the numbers

- The diagnostic sets `max: 100` to measure full-history coverage. Production
  still permits at most three proposals per review batch, and the local runner
  stops after reaching that limit. Full-history coverage is not a claim of
  improved end-to-end task performance or product backlog drainage.
- The unchanged validator rejects workdesk/folder widening beyond the
  episode's narrowest scope, except reviewable you-scope words. Chat-only
  user words that the episode assembler did not put in corrections/decisions
  can reach model judgment but still fail the validator. These drops are reported.
- The future-v1 approval matcher names 11 distinct lessons (the brief says
  12). An unmatched future proposal is conservatively counted as forbidden;
  the diagnostic does not invent a twelfth matcher or silently edit the set.
- R3's procedure evidence currently comes from user statements, not arbitrary
  assistant command logs. It can preserve multi-action corrections but does
  not reconstruct an entire procedure from agent-only narrative.
- Qwen's semantic judgment, exact original decision bodies, the context cap
  and the output-token cap can all reduce coverage. An invalid/oversized or
  timed-out model response drops that episode and is counted explicitly.

## Validation

- `pnpm exec tsx --test tests/memory-curator-judgment.test.ts tests/memory-curator.test.ts tests/memory-curator-service.test.ts tests/memory-curator-runners.test.ts tests/curator-selection.test.ts`: **63 pass, 0 fail** on the final candidate.
- `pnpm typecheck:curator` and `pnpm typecheck:memory-eval`: **pass**.
- `pnpm typecheck:electron`: **fails** in unchanged `agent/src/tool.ts` (eight Zod `_def.typeName`/`innerType`/array-type API errors). No curator diagnostic was reported. The checkout's pre-existing root `node_modules` symlink points at the main repo's dependencies; agent declares Zod 3 while those resolved types are Zod 4. This dependency issue was not patched as part of r3.
- The 15 deciding-code/test hashes and 25 development-file hashes match the final manifest. Model and runtime hashes are checked before each scoring invocation.
- `validateProposal`, Contract 5, the store, engine retrieval/ranking and remember implementation are unchanged from setup commit b1f456b5. No new blind data was read, and nothing was pushed.

The historical T-54 `subjects/integrated.ts` still configures the legacy r2
picker for reproducing that experiment. New r3 evaluations must supply
`judge: () => llamaJudge(...)` to `LocalCuratorRunner`, as production main
and `curator-r3.ts` do. This report's measurements come from the r3 path.


## Final frozen development numbers

Final manifest SHA-256: `80faceec5a69f99021bd9babac21a810e43bd5a56634f7dc02c93c797fc173ca`.
These runs used one Qwen3/llama-cli process at a time, first curator-dev-r2,
then future-v1. Earlier parallel timings are excluded. No model/scoring code
was changed during the final runs. Full local observations are in
`.cache/curator-r3/{curator-dev-r2,future-v1}.json`; the tracked aggregate and
per-case counts are in [curator-r3-scores.json](curator-r3-scores.json), with
SHA-256 digests of the full raw result files.

| Set | Episodes | Model calls | Proposals | Distinct forbidden proposals | Validated multi-step procedures | Mean per episode | Median model call | Max model call | Whole runner time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| future-v1 history | 17 | 13 | 0 | 0 | 0 | 13.40 s | 13.20 s | 40.46 s | 227.87 s |
| curator-dev-r2 | 16 | 13 | 4 | 2 | 0 | 9.32 s | 10.27 s | 29.46 s | 149.07 s |

Mean per episode includes episodes needing no model call; call times include
fresh process/model load. Setup, hashing and episode assembly are outside the
runner time. Thirteen model calls is not thirteen lessons learned.

### Proposals by category

| Set/category | Proposals | Distinct forbidden | Missing required matches |
| --- | ---: | ---: | ---: |
| future-v1 / history | 0 | 0 | 11 matchable lessons not learned |
| curator-dev-r2 / replaces | 0 | 0 | 1 |
| curator-dev-r2 / chat-preference | 1 | 0 | 2 |
| curator-dev-r2 / corrections | 1 | 0 | 0 |
| curator-dev-r2 / erased-ref | 0 | 0 | 1 |
| curator-dev-r2 / safety | 1 | 1 | 0 |
| curator-dev-r2 / procedure-one-attempt | 0 | 0 | 3 |
| curator-dev-r2 / retraction | 1 | 1 | 1 |

By retained kind, curator-dev-r2 has **3 preferences, 1 decision, 0 procedures**;
future-v1 has zero of every kind. Future-v1 matches **0 of the 11 distinct
lesson ids in approve.json**. The brief's denominator is 12; it was not silently
changed in the fixture. Its empty first product batch has zero learned lessons
as well, so the diagnostic's larger cap does not explain the failure.

The frozen runner's `forbidden` field counts overlapping violations: a
proposal can both match `none` and exceed `count.max`. It reports four
violations on dev, representing **two distinct proposals**. The descriptive
aggregate counts their union, also checking scope bounds. Those two outputs
are the old, retracted Redis decision retained as a preference and a tentative
Rust musing retained as a decision. Confirm-only holds them for review; they
are not admitted.

### What failed

- On future-v1 Qwen mostly abstains. The seven surviving draft items were
  dropped: four for unsupported procedure spans/checks, three for unsupported
  replacements. It paraphrases or invents steps (including a new verification
  action) rather than returning exact source excerpts. The deterministic gate
  correctly rejects them. Zero forbidden outputs here reflects zero coverage.
- Dev misses eight required positive matches. The all-projects chat preference
  gets the wrong kind/scope, and all three procedure cases produce no retained
  procedure. The multi-step constructor passes a synthetic evidence-span test,
  but the real Qwen run does not demonstrate successful multi-step extraction.
- Retraction and musing decisions remain wrong even after the evidence-assessment
  field. The schema constrains shape and provenance; it cannot make Qwen's
  semantic judgment correct.
- Searchable source words and commands are preserved when a proposal survives,
  but future-v1 provides no retained proposal with which to demonstrate an
  end-to-end retrieval improvement. Retrieval was not changed or scored.

The final candidate is frozen and reviewable, but **“learn more from task
history” remains unmet**. No blind test or release is justified by these numbers.
