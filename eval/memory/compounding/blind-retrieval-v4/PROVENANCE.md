# Provenance: blind retrieval set v4

Frozen on 3 December 2026 for Tacit task T-49 ("Freeze blind retrieval set v4
for the T-47 round 2 candidate"), on branch `cm/eval`. It is the blind set
for the T-47 round 2 retrieval candidate. Blind v3 (`0eee96c9`) has been
scored and its result is known, so v4 is entirely new material.

## What it is

One invented workdesk: the operations team of a city bike-share ("Spoke").
Nothing in it comes from an earlier set, a real organisation or user data.

- 42 notes: 35 folder, 3 you, 3 workdesk, 1 worktree. 17 decisions, 9 facts,
  7 howtos, 4 events, 3 preferences, 1 reference, 1 handover. 38 active,
  3 outdated, 1 pending (web-tainted).
- 12 session chunks: 4 each from codex, claude and opencode. Three sessions
  have two chunks.
- 66 questions: reworded 9, decision 10, superseded 8, temporal 7, howto 8,
  session 10, negative (unrelated) 14.
- 8 of the 14 unrelated questions are near-domain: each shares words with the
  corpus (district, battery, refund, on-call and similar) but asks about a
  topic the corpus never covers. `DESIGN.json` lists the shared and the
  absent words, and the validator checks both against the corpus. The other
  6 are far from the domain.
- Supersession: 3 real pairs (`supersedes`/`replaced_by` both ways). Their
  questions expect the current note and forbid the outdated one. One also
  forbids the pending web note.
- Active look-alikes: 3 groups of two active decisions that share vocabulary
  but cover different things (two retention periods, two review rules, two
  rider policies counted in days). Neither replaces the other. 5 questions
  expect both notes of a group, 2 of them in the `superseded` category, where
  the right answer is that nothing was superseded.

`STRUCTURAL-CHECKS.json` has the full counts.

## Authoring inputs

Read for the format only:

- `eval/memory/compounding/heldout.ts`: how a held-out dir becomes docs.
- `eval/memory/compounding/blind-retrieval-v3/SCHEMA.txt`: the question shape.
- `shared/memory.ts`, the note types, `serializeNote` and `parseNote`.
- The file names in `blind-retrieval-v3/` (seen during T-48), to match the
  layout. No contents.
- The T-49 brief, which says only that v3's candidate returned empty results
  on most unrelated questions. It contains no question text.
- For the companion files' style: my own `blind-curator-v1/` (T-48).

## How blindness was kept

Never opened, listed for content, or searched:

- The question files, corpus or outputs of `blind-retrieval-v3/`,
  `blind-final-v2/` and `heldout/`.
- Any engine or retrieval source, including `../engine-eval.ts`
  (`validateDataset`), and the `engine-blind-*.md` reports.
- Scores, result folders and private user data.

No engine, model or retrieval code ran before the freeze. `validate.ts`
rebuilds the docs as `loadHeldout` does but does not import
`../engine-eval.ts`, so `validateDataset` has **not** been run on this set.
Its own checks are stricter in the places the brief names (labels resolve,
categories, unrelated count, supersession versus look-alikes). The code that
ran:

1. A throwaway authoring helper, outside the repository, that serialised the
   hand-written notes, sessions and questions and kept ids consistent.
2. `validate.ts` and `structure.ts`, on these files only. The validator
   caught one gap during authoring (a look-alike group with no question
   expecting both), fixed by adding a decision question before the freeze.
3. `tsc` (`pnpm typecheck:memory-eval`).

## Freeze

`SHA256SUMS` covers every file here except itself. Do not change a note, a
session or a question after a candidate has been scored on this set. If one
is wrong, write `blind-retrieval-v5/` and say why.

```sh
cd eval/memory/compounding/blind-retrieval-v4 && shasum -a 256 -c SHA256SUMS
pnpm exec tsx eval/memory/compounding/blind-retrieval-v4/validate.ts
pnpm exec tsx eval/memory/compounding/blind-retrieval-v4/structure.ts
```
