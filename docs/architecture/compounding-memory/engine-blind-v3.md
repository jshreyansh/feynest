# Third blind retrieval verification (T-47)

On 3 December 2026, the independent 60-question set `blind-retrieval-v3`
(cm/eval `0eee96c9`) scored the frozen T-47 candidate `e94e8c01` exactly once.
The candidate was frozen in `t47-freeze.json` (commit `12805120`). No source
changed, and no tuning or re-run followed the result.

**Gate verdict: FAIL.** Hybrid hit@5 cleared the recall bar by 14 points, and
no superseded note came back. But 3 of the 10 unrelated questions returned
results instead of nothing.

## Integrity before the run

- Every file and model hash matched the freeze manifest. This covered the
  four `electron/memory-search/*` sources, the eval adapter, the development
  paraphrases, `model_quantized.onnx` and `tokenizer.json`. Commits after
  `e94e8c01` change documentation only.
- `shasum -a 256 -c SHA256SUMS` passed for all 45 files, and the set's folder
  was clean at `0eee96c9`.
- `validate.py --require-manifest` passed, and its output was identical to
  the frozen `STRUCTURAL-CHECKS.json`.
- The set was read in place and never copied onto cm/engine.
- Set contents: 40 notes (36 active, 4 outdated) and 12 session chunks. There
  are 60 questions: 50 positive and 10 unrelated. Eight questions carry a
  forbidden superseded note.

## Method

The method matches `engine-blind-final-v2.md`. `loadHeldout(<v3 folder>)` read
the v3 notes, `sessions.jsonl` and `questions.jsonl`. `runEngine` ran once for
each of three retrievers:

- current recall: `todayRecall`.
- gated keyword-only: `subjects/engine-retrieval.ts` with
  `FEYNEST_ENGINE_MODE=keyword`, set only while the adapter was created.
- gated hybrid: the same adapter with no overrides.

Parameters were left at their defaults, with k=10. Each gated run built a
fresh task-private index file through `FEYNEST_ENGINE_EVAL_INDEX`.
`FEYNEST_ENGINE_TUNING`, `FEYNEST_ENGINE_MODE`, `FEYNEST_ENGINE_RERANKER` and
`FEYNEST_ENGINE_SIGNALS` were otherwise unset, and the run checked that they
were. Per-question output stays on the test machine in
`/private/tmp/t47-blind-v3.r0XcBK/`.

## Results

| Retriever | Hit@1 | Hit@5 | MRR | Unrelated questions empty | Forbidden hits |
| --- | ---: | ---: | ---: | ---: | ---: |
| Current Feynest recall | 56.00% (28/50) | 78.00% (39/50) | 0.654 | 0/10 | 0/8 |
| Gated keyword-only | 26.00% (13/50) | 28.00% (14/50) | 0.267 | 10/10 | 0/8 |
| Gated hybrid | 66.00% (33/50) | **92.00% (46/50)** | 0.781 | **7/10** | **0/8** |

Hit@5 by category (positives per category in brackets):

| Category | Current recall | Keyword-only | Hybrid |
| --- | ---: | ---: | ---: |
| reworded (12) | 10 | 0 | 8 |
| decision (10) | 10 | 7 | 10 |
| superseded (8) | 8 | 3 | 8 |
| temporal (6) | 5 | 2 | 6 |
| howto (6) | 6 | 2 | 6 |
| session (8) | 0 | 0 | 8 |

Hybrid found every session target in the top five, but none at rank 1:
session MRR was 0.50. Reworded is the only category where hybrid scored
below current recall, at 8 against 10. Hybrid latency was p50 1.6 ms and
p95 23.2 ms. Indexing took 473 ms.

## Gate

| Condition | Required | Observed | Result |
| --- | --- | --- | --- |
| Hybrid hit@5 against current recall | no more than 2 points below 78.00% | 92.00% (+14.00) | pass |
| Unrelated questions empty | 10/10 | 7/10 | **fail** |
| Forbidden superseded hits | 0 | 0/8 | pass |

Each of the three unrelated questions that leaked returned a full page of 10
results, mixing notes and sessions. None of them abstained. Keyword-only
returned nothing on all ten. The failure therefore comes from the semantic
path accepting unrelated questions, not from keyword matching. That is a
structural observation only: this run diagnosed nothing further and tuned
nothing.

This set has now been evaluated. Any fix to abstention must be developed on
development data only, and acceptance after that needs a fresh, independently
authored set.

## Checks run at the frozen candidate

- Focused suite: `tests/memory-search.test.ts`, `memory-engine.test.ts`,
  `recall.test.ts` and `compounding-memory-eval.test.ts` gave 76 pass,
  0 fail and 35 existing TODOs, out of 111. It covers the scope, session and
  lifecycle gates.
- Public acceptance adapter (`subjects/engine.ts`): 22 pass, 0 fail and
  34 pending on other streams.
- `pnpm typecheck:electron` and `pnpm typecheck:memory-eval` both passed.
- Nothing was downloaded, packaged, pushed or published, and nothing changed
  on main.
