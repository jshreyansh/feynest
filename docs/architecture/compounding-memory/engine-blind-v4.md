# Fourth blind retrieval verification (T-47 round 2)

On 3 December 2026, the independent 66-question set `blind-retrieval-v4`
(cm/eval `23a4ee2b`) scored the frozen T-47 round 2 candidate `eb2e3c24`
exactly once. The candidate was frozen in `t47-freeze-r2.json` (commit
`7c742fae`). No source changed, and no tuning or re-run followed the result.

The gate is the one the user set on 3 December, which replaced "every
unrelated question empty":

- (a) hybrid hit@5 no more than 2 points below current recall;
- (b) no forbidden superseded hits;
- (c) at least 90% of unrelated questions return nothing;
- (d) no unrelated question returns a full page (10 results).

**Gate verdict: FAIL on (c).** Hybrid hit@5 cleared current recall by 9.6
points. No superseded note came back, and no unrelated question got a full
page. But 3 of the 14 unrelated questions returned results. That leaves
11/14 (78.6%) empty, and the bar was 90% (13/14).

## Integrity before the run

- Every source, data and model hash matched `t47-freeze-r2.json`. That covers
  the four `electron/memory-search/*` files, the eval adapter, the three
  development sets, `development/abstention.ts`, `model_quantized.onnx` and
  `tokenizer.json`. The commits after `eb2e3c24` change documentation only.
- `shasum -a 256 -c SHA256SUMS` passed for all 50 files, and the set's folder
  was clean at `23a4ee2b`.
- `validate.ts` passed. Its counts matched the frozen `STRUCTURAL-CHECKS.json`
  exactly. `structure.ts` was not re-run, because it rewrites that file.
- The set was read in place and never copied onto cm/engine. No question or
  per-question result was read before the run.
- Set contents: 42 notes (38 active, 3 outdated, 1 pending) and 12 session
  chunks. There are 66 questions: 52 positive and 14 unrelated (8 near the
  corpus's domain, 6 far from it). Six questions carry a forbidden
  superseded note.

## Method

The method matches `engine-blind-v3.md`. `loadHeldout(<v4 folder>)` read the
v4 notes, `sessions.jsonl` and `questions.jsonl`. `runEngine` ran once, with
k=10, for each of three retrievers:

- current recall: `todayRecall`.
- gated keyword-only: `subjects/engine-retrieval.ts` with
  `FEYNEST_ENGINE_MODE=keyword`, set only while the adapter was created.
- gated hybrid: the same adapter with defaults.

Each gated run built a fresh task-private index through
`FEYNEST_ENGINE_EVAL_INDEX`. The runner refused to start if any
`FEYNEST_ENGINE_*` variable was set, and checked before each run that none
other than the index path was. Per-question output stays on the test
machine in `/private/tmp/t47-blind-v4.rlSve3/`.

## Results

| Retriever | Hit@1 | Hit@5 | MRR | Unrelated questions empty | Largest unrelated result | Full pages | Forbidden hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Current Feynest recall | 57.69% (30/52) | 73.08% (38/52) | 0.639 | 2/14 | 10 | 5 | 0/6 |
| Gated keyword-only | 32.69% (17/52) | 46.15% (24/52) | 0.394 | 13/14 | 10 | 1 | 0/6 |
| Gated hybrid | 78.85% (41/52) | **82.69% (43/52)** | 0.808 | **11/14** | **2** | **0** | **0/6** |

Hit@5 by category (positives per category in brackets):

| Category | Current recall | Keyword-only | Hybrid |
| --- | ---: | ---: | ---: |
| reworded (9) | 7 | 0 | 3 |
| decision (10) | 9 | 3 | 8 |
| superseded (8) | 8 | 5 | 7 |
| temporal (7) | 6 | 3 | 7 |
| howto (8) | 8 | 6 | 8 |
| session (10) | 0 | 7 | 10 |

Hybrid's hit@10 equals its hit@5 (43/52), so none of its misses ranked
between 6 and 10. Reworded is again the weakest category for hybrid, at 3/9
against 7/9 for current recall. Decision and superseded are also one below.
Hybrid latency was p50 8.8 ms and p95 28.1 ms, and indexing took 418 ms.
Forbidden hits were checked in the top 10 as well as the top 5, and there
were none in either.

## Gate

| Condition | Required | Observed | Result |
| --- | --- | --- | --- |
| (a) Hybrid hit@5 against current recall | no more than 2 points below 73.08% | 82.69% (+9.62) | pass |
| (b) Forbidden superseded hits | 0 | 0/6 | pass |
| (c) Unrelated questions empty | at least 90% (13/14) | 11/14 (78.6%) | **fail** |
| (d) No unrelated question returns a full page | 0 full pages | 0; largest 2 results | pass |

The three unrelated questions that leaked returned 2, 1 and 1 results. In v3
each leak was a full page of 10. Keyword-only left one unrelated question
with a full page, and current recall answered 12 of 14. This is a structural
observation only: the run diagnosed nothing further and tuned nothing.

This set has now been evaluated. Any further change to abstention must be
developed on development data only. Accepting it afterwards needs a fresh,
independently authored set.

## Checks run at the frozen candidate

- Focused suite: `tests/memory-search.test.ts`, `memory-engine.test.ts`,
  `recall.test.ts` and `compounding-memory-eval.test.ts` gave 78 pass,
  0 fail and 35 existing TODOs, out of 113. It covers the scope, session and
  lifecycle gates.
- Public acceptance adapter (`subjects/engine.ts`): 22 pass, 0 fail and
  34 pending on other streams.
- `pnpm typecheck:electron` and `pnpm typecheck:memory-eval` both passed.
- Nothing was downloaded, packaged, pushed or published, and nothing changed
  on main.
