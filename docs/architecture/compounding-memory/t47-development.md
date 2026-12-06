# T-47 development candidate freeze — 3 December 2026

**Candidate `e94e8c01` on `cm/engine`, based on `c4ab8862`.** No functional changes
after this freeze. [t47-freeze.json](t47-freeze.json) records source/model hashes,
default tuning and evaluator configuration. The independent worker must evaluate
this commit, with no tuning overrides, before anyone enables it in the product.

Only the pilot development corpus and public contract fixtures informed this
work. A new small development corpus restates public approved architecture facts;
its 24 positive and 12 negative questions were written before looking at engine
output. Its content hash remained unchanged throughout calibration. Neither prior
held-out set was used for tuning or scored, and no new blind questions were
inspected. Structural fixture tests were run; their hash/schema validation is
not a retrieval evaluation of the held-out questions.

## Finding and change

The small corpus reproduced severe false abstention: with the gate bypassed for
diagnosis, ranking found all 24 expected notes in the top five; the existing gate
accepted only five. Its absolute sentence-similarity threshold and lexical IDF
coverage rejected useful paraphrases with different wording. Title similarity
alone did not reliably distinguish those from near-topic negative questions.

The frozen candidate adds corroborating evidence for weak **note** matches using
contextual token states from the **existing quantized MiniLM model**. It compares
each query content token with the candidate's tokens, measuring mean best-match
similarity and its lower quartile. A few matching topic words therefore cannot
supply all the evidence. Content positions are selected by whole normalized
words, so a shared WordPiece suffix cannot accidentally select a stopword.

New rescues require sentence similarity ≥0.30, mean token evidence ≥0.40, and
lower-quartile evidence ≥0.25. Capitalized names, acronyms and identifiers in the
query must occur literally in the same candidate note for this new rescue path.
Existing word-rescued matches with sentence support ≥0.40 are retained: date
words and capitalized UI labels are unreliable entity hints. The original strong
meaning threshold remains 0.50. No additional model, download or persistent
token-state cache was introduced.

Only eight ranked, eligible notes can be read for this evidence. Audience,
lifecycle, taint and environment gates run first. The rescue cannot admit a
session. Existing session acceptance and the explicit-session phrase recovery
test from `c4ab8862` remain intact. Inference failure returns no new note matches
and reports degraded coverage. Native work continues to run in the utility.

## Development results

Aggregates: [t47-development-scores.json](t47-development-scores.json).

| Development measurement | Base `c4ab8862` | Frozen candidate |
| --- | ---: | ---: |
| Pilot hit@5, 66 positives | 90.91% | **95.45%** |
| Pilot hit@1 | 69.70% | 72.73% |
| Pilot MRR | 0.78196 | 0.81984 |
| Pilot unrelated empty | 6/6 | **6/6** |
| Small notes hit@5, 24 positives | 20.83% | **62.50%** |
| Small notes unrelated empty | 11/12 | **12/12** |

Current recall scored 83.33% hit@5 on the pilot baseline run. Nine small-corpus
positives still fail; this remains a measured improvement, not proof of broad
answerability or entailment. Six pilot forbidden checks still find conflicting
older notes that the private snapshot marks active without replacement links,
unchanged from the base. Explicitly superseded notes remain filtered; no new
blind quality or forbidden-result acceptance is claimed.

Final pilot warm-query latency was p50 33.7 ms, p95 90.0 ms on this machine.
Machine load differed from the baseline; this does not establish a speedup.
Token evidence adds bounded inference work on weak note queries, up to eight
256-token passages, and uses no new disk index. Query/content wording, corpus
size and capitalized-identifier heuristics remain generalization risks for the
independent evaluator to assess.

## Checks and reproduction

- Focused bounded suite: **76 pass, zero fail, 35 existing TODOs** (111 total).
  Includes scope/session/lifecycle, explicit-session phrase recovery, actual HTTP
  route tests, tokenizer reference parity, token evidence, private-data exclusion,
  shortlist bounds, named-identifier rejection and visible inference failure.
- Public acceptance adapter: **22 pass, zero fail, 34 other-stream pending**.
- `pnpm typecheck:electron` and `pnpm typecheck:memory-eval`: pass.
- `git diff --check`: pass. No full unbounded test suite, packaging, model download,
  main-branch edit, publishing, push or live product-agent run was performed.

```sh
pnpm exec tsx --test --test-concurrency=2 tests/memory-search.test.ts \
  tests/memory-engine.test.ts tests/recall.test.ts tests/compounding-memory-eval.test.ts
pnpm exec tsx eval/memory/compounding/development/notes.ts /private/tmp/t47-notes.json
FEYNEST_ENGINE_EVAL_INDEX=/private/tmp/t47-pilot.sqlite pnpm exec tsx \
  eval/memory/compounding/retrieval.ts --sets pilot --engines today-recall \
  --engine ./eval/memory/compounding/subjects/engine-retrieval.ts \
  --out /private/tmp/t47-pilot-results
```

The pilot command may take time rebuilding embeddings in a fresh index. The
measured development run reused a task-private pilot cache with unchanged model
and tokenization. Default retrieval CLI options include held-out scoring, so
**always pass `--sets pilot` for development**.

Private detailed results remain in `/private/tmp/t47-dev-{baseline,freeze}/`;
small public-corpus results are `/private/tmp/t47-notes-{baseline,freeze}.json`.
Check logs: `/private/tmp/t47-focused-freeze.log`, `t47-contract-freeze.log`,
`t47-typecheck-{electron,eval}-freeze.log`.

The blind part of T-47 is still outstanding and belongs to the independent
worker. This implementation worker has frozen its candidate and stops tuning.
