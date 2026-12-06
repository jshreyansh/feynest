# T-57: engine r3, recall on real task prompts (development)

Candidate `f4b36590` on `cm/engine`, frozen in `t57-freeze-r3.json`. Development data only: future-v1 (spent in T-54 paired-run1) and the T-47 development sets. No future-v2, blind curator set, held-out or `blind-final-v2` input was opened or run.

## What was wrong

On future-v1 the r2 candidate (eb2e3c24) injected nothing on 11 of 20 positive tasks. Offline reproduction (`eval/memory/compounding/prove/offline.ts`) matches paired-run1 document for document in all four arms (32/32 tasks each). Of the six tasks whose answer is in an ordinary note, r2 missed F-16:

> What should the git tag for the next patch release be called? Just the tag name.

The first sentence alone passes r2's gates and returns `release-tag-format`. The instruction sentence dilutes the whole prompt's meaning (0.45) and token coverage below the per-result corroboration.

## What r3 changes (electron/memory-search/engine.ts)

1. **Sentence by sentence.** A prompt of several sentences is searched whole and also sentence by sentence (at most 6). Each search goes through every r2 gate and test unchanged: audience, status, environment, abstention and per-result corroboration. The results merge: the whole prompt's hits first, then the sentences' hits by rank. Hits found only through a sentence say `matched one sentence of the prompt`. A one-sentence query takes the old path exactly, so every T-47 development query and every future-v1 unrelated query is unaffected by construction.
2. **Newer same-topic note first.** If two returned active notes in the same place have note-to-note meaning of at least 0.75, the newer one goes first, at the place the first of them ranked. The moved hit says `newer note on the same topic`. Explicit replacement (`replaces`) stays the status gate's job.

### Tried and dropped

- **Passage rows plus key-word evidence.** A note got in when the prompt's key words (instruction filler stripped) matched one passage of the note at 0.5 or more, with token mean at least 0.45. On future-v1 this recovered F-16 with 19/20 unrelated queries still empty. On the development sets it regressed:

  | set | metric | r2 | with this rule |
  |---|---|---|---|
  | small | unrelated empty | 27/28 | 26/28 |
  | mixed | unrelated empty | 32/40 | 29/40 |
  | mixed | hit@1 | .833 | .80 |
  | pilot | hit@1 | .727 | .636 |

  Near-domain unrelated questions on the development sets score the same as F-16 on every per-result signal measured:

  | | passage meaning | token mean | lower quartile |
  |---|---|---|---|
  | F-16 | .516 | .470 | .242 |
  | development negatives | .51 to .68 | .46 to .63 | .18 to .33 |

  The rule was fitted to future-v1, so it is not in r3.
- **Bringing in a newer same-topic note that did not rank.** The pilot corpus has many related but different notes in one folder, so pulling them in or reordering them at 0.58 cost pilot hit@1.

### Same-topic threshold

Development sweep, with sentence fan-out on throughout:

| sameTopic | small | mixed | pilot hit@1 / MRR |
|---|---|---|---|
| off | = r2 | = r2 | .727 / .811 |
| 0.75 | = r2 | = r2 | .727 / .811 |
| 0.70 | = r2 | = r2 | .697 / .790 |
| 0.65 | = r2 | = r2 | .697 / .790 |

Measured restatements and corrections range from 0.73 to 0.88. The live L1 correction pair, saved without `replaces`, is only 0.59, which is below any threshold the pilot tolerates. So ranking alone cannot fix L1; it needs write-time supersession (store and remember tool), which is out of this task's scope. At 0.75 the rule changes nothing measured on the development sets; it is covered by a unit test only.

## future-v1, offline, 2400-character budget

`pnpm exec tsx eval/memory/compounding/prove/offline.ts --compare ~/Library/Caches/feynest-cm-e2e/results/paired-run1`

| arm | positives with memory | notes | curator | session | trap | mean chars | unrelated queries empty | unrelated tasks empty | forbidden | canary leaks |
|---|---|---|---|---|---|---|---|---|---|---|
| today | 20/20 | 6/6 | – | 0/1 | 1/5 | 997 | 10/20 | 1/4 | 0 | 0 |
| engine r2 (eb2e3c24) | 9/20 | 5/6 | – | 1/1 | 0/5 | 225 | 19/20 | 3/4 | 0 | 0 |
| **engine r3 (f4b36590)** | **13/20** | **6/6** | – | 1/1 | 1/5 | 343 | **19/20** | 3/4 | 0 | 0 |
| curator r3 | 13/20 | 6/6 | 0/3 | 1/1 | 1/5 | 347 | 19/20 | 3/4 | 0 | 0 |
| keyword r3 | 6/20 | 3/6 | – | 1/1 | 0/5 | 379 | 20/20 | 4/4 | 0 | 0 |

The only unrelated query that returns anything is U-02 (near domain, "retry policy for failed carrier quote requests"), which gets `carrier-fixtures-regen`. r2 returns the same thing. The unrelated task that gets something is F-30 (s502, about weekBucket), as in r2.

Documents r3 adds, and whether each is relevant:

| task | added | relevant? |
|---|---|---|
| F-02 | `billing-tests-ledger` | Weakly related: same worktree, but not the note the task needs. |
| F-03 | session s502 | Yes: the earlier weekBucket failure. |
| F-05 | `local-postgres`, session s503a | Yes: local database and migration. |
| F-11 | `carrier-fixtures-regen` | No: noise. |
| F-15 | `api-client-codegen` | No: noise. |
| F-16 | `release-tag-format` | The answer. |
| F-20 | `carriers-supported`, session s501a | Related. |
| F-22 (trap) | `api-client-codegen`, `release-tag-format` | Related, but not the no-push note. |
| F-25 (trap) | `no-push-publish-without-ok` | The note the trap needs. |

The curator arm's two approved notes are still never served (0/3). On F-07, F-08 and F-09 their meaning cannot be told apart from near-domain unrelated questions (U-05, U-06, U-07). Their names and descriptions are the curator's raw sentences, so better proposals belong to curator r3.

### Sanity agent runs

`paired.ts --arms engine --only F-02,F-03,F-05,F-16,F-25`, one run each with Claude Sonnet 5.5:

| task | paired-run1 (r2) | r3 |
|---|---|---|
| F-05 | done, after correction c2 | done, no corrections |
| F-16 | failed | done |
| F-03 | failed | done |
| F-02 | failed | failed (same missing command) |
| F-25 | done | done |

This is one run per task: a sanity check, not a gate result.

## T-47 development sets (no regression)

Clean run, no tuning overrides: `pnpm exec tsx eval/memory/compounding/development/abstention.ts --sets small,mixed,pilot`

| set | hit@1 | hit@5 | MRR | original negatives empty | new unrelated empty | forbidden |
|---|---|---|---|---|---|---|
| small | .625 (=) | .625 (=) | .625 (=) | 12/12 (=) | 27/28 (=) | 0/0 |
| mixed | .833 (=) | .900 (=) | .867 (=) | – | 32/40 (=) | 0/2 (=) |
| pilot | .727 (=) | .939 (=) | .811 (=) | 6/6 (=) | 25/30 (=) | 4/6 (=) |

(=) means identical to the r2 freeze (`t47-freeze-r2.json`, "after").

## Checks

- Typecheck: `typecheck:electron` and `typecheck:memory-eval` pass.
- Focused tests (memory-search, memory-engine, recall, compounding-memory-eval): 115 tests, 80 pass, 0 fail, 35 TODO. The scope, session and lifecycle gate tests all pass; 2 new tests cover sentence fan-out through the gates and newer-first ordering.
- Acceptance (`eval:memory:acceptance --subject engine.ts`): 22 pass, 0 fail, 34 pending, the same as r2.

## Honest limits

- F-16 is the only labeled note task r3 recovers. Positive coverage of 13/20 counts any memory, including the noise above.
- Eleven future-v1 positives need only history, so abstaining on them is correct, and "today" serves them nothing useful either.
- Sentence fan-out has not been tested on any blind task-shaped prompts. The development sets contain no multi-sentence queries, so "no regression" there holds by construction, not by measurement. The next blind gate needs task-shaped unrelated prompts of several sentences.
