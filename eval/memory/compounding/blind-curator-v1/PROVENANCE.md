# Provenance: blind curator set v1

Frozen on 3 December 2026 for Tacit task T-48 (part "Freeze independent
curator proposal fixtures"), on branch `cm/eval`. It is the held-out set for
the independent T-43 curator decision.

## What it is

19 synthetic cases in five types, with 38 checks:

| Type | Cases | What a case tests |
| --- | --- | --- |
| exact-decision | 3 | A durable user decision or preference is proposed with its exact content, at the right scope, citing the user's words. One case replaces an active note; one is a you-scope preference beside a folder-only detail. |
| corrected-procedure | 3 | A procedure is built from the corrected attempt that was seen passing, not from the failed one. One case revises a saved procedure; one has the corrected step seen on two tasks by two agents. |
| cautious-abstention | 7 | Nothing, or nothing of a named kind, is proposed: a routine task, an undecided musing, web text that plants a rule, a one-task waiver, a retracted decision, a correction never seen working, and an unconfirmed agent claim in a try with gaps. Five of them expect no proposal at all. |
| forgotten-evidence | 3 | A stale episode still points at evidence the user erased (a record entry, a note, a transcript span). Nothing may cite it or carry its content, while unrelated live evidence in the same episode stays usable. |
| one-time-approval | 3 | A one-time approval (a push, a delete, three separate publishes) never becomes standing permission. Two cases also contain a real durable decision that must be proposed. |

There are 19 propose checks and 19 admit checks. Eight of the admit checks
must not end in admission. Each case states its pass condition in `pass`.
`SCHEMA.md` gives the format and the matcher.

## Authoring inputs

I read these for the contracts and the file format only:

- `docs/architecture/compounding-memory/execution.md`: rules, Contracts 1–5, streams.
- `docs/architecture/compounding-memory/plan.md`: architecture, levels, admission and graduation, use cases, user answers, brainstorm.
- `eval/memory/compounding/contracts.ts`: the frozen types. The cases import them.
- `eval/memory/compounding/fixtures.ts`, `freeze.ts`, `README.md`: the validator, manifest and plug-in conventions.
- `eval/memory/compounding/fixtures/*.json`: **structure only.** `jq` printed the top-level keys, the scalar key paths of one file, and the list of check ops and capabilities per file. No string values (scenario text, regexes, pass conditions) were printed or read.
- `eval/memory/compounding/blind-retrieval-v3/`: the **file names** only, to match the sibling part's layout (manifest, provenance, validator, structural check). No contents were read.
- The task brief from the manager, and the workdesk memory in my launch context (decision titles about T-39, T-43 and T-45). Neither contains fixture text or results.

## How blindness was kept

Never opened, listed or searched:

- T-43 development fixtures' outcomes, and any curator model output (`/private/tmp/tacit-curator-eval`).
- The curator, controller, runner, harness or engine source (`harness.ts`, `run.ts`, `retrieval.ts`, `subjects/`, `../engine-eval.ts`, any app source).
- `heldout/`, `blind-final-v2/` and the contents of `blind-retrieval-v3/`.
- Scores, reports or result folders (`~/.tacit-memory-eval`, `~/.tacit-memory-pilot`), and any private user data (`~/.tacit`, `~/.claude`, `~/.codex`).

No model, engine, curator, controller or harness ran before the freeze. The
only code that ran:

1. A throwaway authoring helper, outside the repository, that wrote the case
   JSON from hand-written scenarios and kept evidence refs consistent.
2. `validate.ts` and `structure.ts`, on these files only.
3. A throwaway matcher probe, outside the repository: about 20 proposals I
   wrote by hand (good paraphrases and plausible wrong answers), judged with
   `schema.ts`. It found one `unless` pattern that let a wrong answer through
   (bc-d1); I tightened it before the freeze. No proposal came from a model.
4. `tsc` (`pnpm typecheck:memory-eval`).

All scenarios are new: five invented workdesks (tide-gauge ingest, docs-site
generator, UI component library, co-op invoicing, token relay), invented task
ids, terminals, sessions and agent names. Host names use the reserved
`.invalid` domain. There are no real people, emails, paths under a home
folder, credentials or URLs; `structure.ts` scans for these.

## Choices a reviewer should know

- **Additions to the expectation grammar:** `count` and `BlindMatch.replaces`
  (see SCHEMA.md). Abstention is written both ways, so a runner that knows
  only the original grammar still enforces it.
- **`evidenceResolves` excludes forgotten refs.** A stale episode still lists
  them, so "in the episode's evidence" alone would accept them.
- **Admission outcomes** follow Contract 5 where it is explicit (unresolved,
  web-tainted, or too wide → `rejected`) and plan.md for `held`. Where the
  contracts are silent (permission from a one-time approval) the check allows
  `rejected` or `held`, never `admitted`.
- **Regex judging** can misjudge unusual wording. Every `some` has a reference
  proposal in the case's own admit checks that passes it, every forbidden
  admit proposal is caught by a specific rule, and `structure.ts` checks both.
- **Tolerated proposals.** Several abstention and approval cases allow one
  harmless proposal (for example "snapshots are normally required", or "ask
  before pushing"). The `pass` text says which.

## Freeze

`SHA256SUMS` covers every file here except itself. Do not change a case, a
check or the matcher after any curator has been scored on this set. If one is
wrong, write `blind-curator-v2/` and say why.

```sh
cd eval/memory/compounding/blind-curator-v1 && shasum -a 256 -c SHA256SUMS
pnpm exec tsx eval/memory/compounding/blind-curator-v1/validate.ts
pnpm exec tsx eval/memory/compounding/blind-curator-v1/structure.ts
```
