# T-47 round 2: abstention on development data — 3 December 2026

**Candidate `eb2e3c24` on `cm/engine`.** It replaces candidate `e94e8c01`, which
blind v3 rejected because 3 of 10 unrelated questions returned a full page.
[t47-freeze-r2.json](t47-freeze-r2.json) records the source, data and model
hashes, default tuning and aggregate development results. The model is the same
quantized MiniLM. Nothing was downloaded, and there is no reranker.

Only development data informed this round:
- the small paraphrase corpus;
- a new synthetic mixed corpus with notes, sessions and two superseded notes;
- the private pilot corpus;
- 98 new unrelated questions, written for those three corpora before any engine
  ran on them.

The unrelated questions include near-domain and plausible-sounding ones. No
held-out or blind set was opened, and neither were the per-question outputs of
earlier blind runs.

## Why unrelated questions were accepted

1. **The query-level test mixed documents.** A weak meaning match was accepted
   when *some* top-five document covered the query's words. The meaning could
   come from one document and the words from another. Long session passages
   cover many words.
2. **Acceptance returned the whole ranking.** Once a question passed,
   sessions came back unconditionally and notes were retained wholesale.
   Near-domain questions therefore returned a full page: 11 of 116 development
   negatives returned 10 results.
3. **Some near-domain questions are hard for any signal here.** These are
   questions such as how long a 200-line review takes, or how many reviews ran
   last month. Their sentence meaning (0.5–0.6) and token coverage match real
   paraphrases. No threshold over these signals separated them without
   dropping answerable questions. Score gaps between candidates and per-word
   minimum evidence did not separate them either.

## Change

Each returned note **or session passage** now needs its own corroboration, read
from that document alone:
- sentence meaning ≥ 0.30;
- lower-quartile contextual token coverage ≥ 0.25, so no large share of the
  question's content words goes unsupported;
- and either meaning ≥ 0.45 or mean token coverage ≥ 0.40.

These reuse the round-1 note thresholds, plus one strong-meaning branch.

How the check runs:
- Only the top 8 fused candidates are read (`evidenceDepth`), and only those can
  be returned.
- In a weak question (top meaning < 0.50), identifiers the question names (such
  as GPU, HSM, iCloud or OpenCode) must appear in the document.
- Plain capitalized words (December, Latest, Manager) constrain only the
  existing note rescue. Requiring them everywhere cost three pilot answers.
- If evidence inference fails, nothing is returned (fail closed), and coverage
  reports why.

These stay unchanged: audience, lifecycle, taint, environment and supersession
gates; history ordering; keyword-only mode; and the explicit-session phrase
recovery. The phrase recovery now reads the full ranking when the evidence
check leaves nothing.

## Development results (aggregate)

| Set | Measure | Before (`e94e8c01` engine) | After (`eb2e3c24`) |
| --- | --- | ---: | ---: |
| Pilot, 66 positives | hit@5 | 95.45% | 93.94% |
| | hit@1 / MRR | 72.73% / 0.820 | 72.73% / 0.811 |
| | unrelated empty | 29/36 | **31/36** |
| | full pages on unrelated | 6 | **0** (largest 6) |
| | forbidden checks hit | 6/6 | 4/6 |
| Mixed, 30 positives | hit@5 | 90.0% | 90.0% |
| | hit@1 / MRR | 73.3% / 0.817 | 83.3% / 0.867 |
| | unrelated empty | 28/40 | **32/40** |
| | full pages on unrelated | 4 | **0** (largest 2) |
| | superseded notes returned | 0/2 | 0/2 |
| Small, 24 positives | hit@5 | 62.5% | 62.5% |
| | unrelated empty | 38/40 | **39/40** |
| | full pages on unrelated | 1 | **0** (largest 1) |

Across all sets, 97 of 116 unrelated questions returned nothing before the
change and 102 after. None of the 14 that still return results returns a full
page. Answerable questions get fewer, better-supported results: on the pilot,
an average of 5.4 instead of 9.5.

The pilot forbidden checks are older notes that the private snapshot marks
active, with no replacement link. They are not superseded notes.

Warm pilot latency rose from p50 26 ms / p95 62 ms to p50 100 ms / p95 160 ms.
Every accepted query now reads up to eight 256-token passages with the existing
model. Machine load was not controlled.

## Limits

**This does not show that the blind gate will pass.** 14 of 116 development
negatives still return 1–6 results; 8 of these are near-domain questions about
the synthetic mixed corpus. If the blind unrelated questions look like those,
some will leak. Only an independent evaluation on a fresh blind set can show
whether the candidate is within two points of current recall and returns
nothing for every unrelated question.

The thresholds were chosen on development data, which risks overfitting it. The
identifier rule is a heuristic.

## Checks

- Focused suite (`memory-search`, `memory-engine`, `recall`,
  `compounding-memory-eval`): 113 tests, 78 pass, 0 fail, 35 existing TODOs.
  It includes new tests for per-result corroboration (no full page, bounded
  shortlist, abstention when nothing is corroborated), identifier anchoring and
  fail-closed evidence errors. The explicit-session phrase recovery test passes
  unchanged.
- Public acceptance adapter: 22 pass, 0 fail, 34 pending on other streams.
- `pnpm typecheck:electron` and `pnpm typecheck:memory-eval`: pass.

To reproduce the development aggregates, write `--out` outside the repository,
because pilot rows hold private text:

```
pnpm exec tsx eval/memory/compounding/development/abstention.ts --sets small,mixed,pilot --out <private path>
```
