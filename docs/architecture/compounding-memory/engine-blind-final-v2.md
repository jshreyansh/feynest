# Second blind retrieval verification

On 2 December 2026, the first run of the independent 60-question set at
`422f7f7e` evaluated engine commit `c4ab8862`. The question and corpus
SHA-256 manifests matched before the run. The frozen corpus has 42 notes and
eight session chunks, with 52 positive questions and eight negatives.

| Retriever | Hit@1 | Hit@5 | Unrelated questions empty | Forbidden hits |
| --- | ---: | ---: | ---: | ---: |
| Current Feynest recall | 55.77% | 78.85% | 0/8 | 0/8 |
| Gated keyword-only | 5.77% | 9.62% | 8/8 | 0/8 |
| Gated hybrid | 46.15% | 59.62% | 8/8 | 0/8 |

The hybrid found seven of eight session targets in the top five, compared
with two for keyword-only and zero for current note recall. On the full set,
hybrid fell 19.23 percentage points below current recall. T-36 permits a drop
of up to two points, so this revision did not qualify for rollout. The
negative and supersession counts here are retrieval outcomes. The separate
acceptance fixtures establish scope isolation.

One previously failing explicit session-search case now passes. When the
caller asks only for sessions, the engine can recover a near-threshold
passage that also contains an exact query phrase. The rescue returns just the
matching passages after the ordinary audience gates. All 18 focused engine
tests and 22 applicable frozen acceptance checks passed, with 34 checks
pending other streams. Electron type checking also passed.

The benchmark used `loadHeldout` with the original notes and sessions and
the newly frozen question file. It used `runEngine` and the existing
current-recall and gated-engine adapters with default parameters, once per
retriever. The aggregate is at
`/private/tmp/feynest-engine-blind-final.F2JATq/aggregate.json` on the test
machine. This set has now been evaluated. Use a fresh independently authored
set for the next blind acceptance run after any tuning.
