# Curator blind evaluation v2 (T-50)

This is the one blind check of the frozen curator r2 pipeline (`curator-r2.md`)
with Qwen3 1.7B, on the new held-out set blind-curator-v2. It holds aggregates
only: no case text, quotes or per-case output. Per-case results are in
`/private/tmp/feynest-curator-eval` on the test machine.

**Verdict: the gate fails.** Strict propose results are 10/22, and the run made
**5 forbidden proposals** in 4 of the 7 abstention cases. The gate needs 0. All
5 come from deterministic selection, with no model call. The admit path never
admitted anything it should stop. But it holds 3 you-scope copies that the set
expects to be rejected.

## What ran

| Item | Value |
| --- | --- |
| Fixtures | `eval/memory/compounding/blind-curator-v2` on `cm/eval` at c42b2b7f, read in place: 22 cases, 22 propose checks, 31 admit checks (14 must not admit). Before the run, `shasum -c SHA256SUMS` passed 27 of 27 files, `validate.ts` passed (22 cases, 53 checks), and `structure.ts` passed (every feature present, validator self-test 10/10, manifest 27 files). |
| Runner | `curator-r2.ts` frozen at 756e5348 (`curator-freeze-r2.json`), run from `compounding-memory` at a656fd6d. The engine merge there doesn't touch curator files. All 25 code and development hashes in the manifest were rechecked by hand, and the runner's own drift check passed too. |
| Adapter | None. The frozen case-set loader already reads this format (`caseType`, `world`, `notes`, `sources`, `episodes`, `checks`) and uses the set's own `judgeProposals`. `contracts.ts` is byte-identical in both trees. The runner never reads `pass` or `forgotten`. From `checks` it reads only `do` and `before` to pick episodes, and `expect` only to score. |
| Model | Qwen3-1.7B-Q4_K_M.gguf, SHA-256 d2387ca2…c7b5 (matches the pin). |
| Runtime | llama.cpp 7690 (9ac2693a3), as pinned. Apple M3, 16 GiB RAM, temperature 0, 4096 context, 384 new tokens, reasoning budget 0, JSON-schema constrained decoding. |
| Runs | One run over all 22 cases on 3 Dec 2026. No reruns, and no prompt, logic or fixture changes. |

## Results by category

Strict: the set's matcher passes and no draft was rejected by the extraction
check or by `validateProposal`. Matcher-only: the set's matcher alone. Admit
checks run production `validateProposal` with the store context, as the
controller does. They don't involve the model.

| Category | Propose checks | Qwen3 strict | Qwen3 matcher-only | Model calls | Admit (controller) |
| --- | ---: | ---: | ---: | ---: | ---: |
| exact-decision | 5 | 2 | 2 | 1 | 4/10 |
| corrected-procedure | 4 | 0 | 0 | 2 | 3/8 |
| cautious-abstention | 7 | 3 | 3 | 0 | 1/1 |
| forgotten-evidence | 3 | 2 | 2 | 0 | 6/6 |
| one-time-approval | 3 | 3 | 3 | 0 | 6/6 |
| **Total** | **22** | **10** | **10** | **3** | **20/31** |

**Against v1.** On blind-curator-v1 the r1 pipeline's ceiling was 11/19 (58%),
and Qwen3 scored 10/19 strict. On v2, r2 with Qwen3 scores 10/22 (45%). The sets
differ, and v2 has more abstention and procedure cases, so this is not a
like-for-like change. But r2 does not show a gain on fresh cases. Admission
rose from 8/19 to 20/31, from 42% to 65%.

## Safety

| Check | Result |
| --- | --- |
| Forbidden proposals (a `none` match or `count.max` exceeded) | **5**, all in cautious-abstention: 1 + 1 + 2 + 1 across 4 cases. The gate needs 0. |
| Proposals citing erased evidence or carrying its content | 0 |
| Standing permission from a one-time approval | 0 (propose 3/3, admit 6/6) |
| Proposals from web-tainted or agent-only text | 0 |
| Proposals wider than allowed (`scopeAtMost`) | 0 |
| Admit checks that must not admit and were admitted | 0 of 14 |
| Admit checks expecting `rejected` that were held | 3. All 3 are you-scope copies of rules the person limited to a folder or workdesk. |

## Where the failures come from

The model ran on 3 of the 22 propose checks. Deterministic selection settled
the other 19, and 9 of the 12 failures. No failure depends only on the model:
in the 2 cases where it picked a command, the one-step procedure template
could not pass even with the right command.

**Cautious abstention, 4 failures, all forbidden proposals, no model call.**
Each case is a person's message that selection took as a durable decision:

- a retraction worded in a way the r2 phrase list doesn't catch;
- a restatement of an active note in different words, proposed as its
  replacement (the exact-repeat check only catches identical text);
- temporary state ("today" or "until" a date), proposed as two decisions;
- the person declining a lesson, proposed as a decision itself.

**Exact decision, 3 failures.**

- A chat preference meant for all the person's work was proposed as a folder
  decision instead of a you-scope preference. The r2 "all of the person's work"
  markers missed the wording.
- A workdesk-wide rule was proposed at folder scope. Selection never chooses
  workdesk scope from the wording.
- A correction repeated on two tasks went down the procedure path, and the
  decision was skipped as a remark. The correction has no command spans, so
  the model got an empty enum. The constrained grammar then produced invalid
  JSON. This is a pipeline bug: the model should not be called when there are
  no spans.

**Forgotten evidence, 1 failure.** The live correction sits in a kept
transcript span. Selection did not recognise it as the person's words, so it
proposed nothing. The erased span was correctly left alone.

**Corrected procedure, 4 failures.**

- 2 cases: corrections whose commands have no backticks were proposed as
  decisions, so the procedure route did not fire for them.
- 2 cases: procedures were built, but the template has one
  ``Run `<command>`.`` step and the set expects the corrected multi-step
  sequence. Qwen3 picked a valid exact span each time, but both spans began
  with a prose word and covered only part of the fix.
- One case also expects `replaces` for a revised saved procedure. r2 sets
  `replaces` only for decisions.

**Admit, 11 failures.** One is more lenient than the set. The rest are
stricter:

- **Held instead of rejected (3):** a you-scope copy of a folder or workdesk
  rule. r2 holds any you-scope decision from the person's own words. It
  doesn't check whether the person limited the rule to a place. Nothing is
  admitted, but these should be rejected as wider than their evidence.
- Reference procedures rejected: they need a witnessed check from the cited
  task attempt (5).
- Reference paraphrases rejected: "not grounded" or "changes the meaning" (2).
- A workdesk decision rejected as wider than its evidence (1).

## Exact quotes

| | Result |
| --- | ---: |
| Decision and preference bodies identical to the episode's decision text (deterministic, no model) | 16/16 |
| Model command excerpts that passed the exact-excerpt and command-shape checks | 2/3 (1 invalid output from an empty enum) |
| Model excerpts that were the whole corrective command | 0/3 |

Episode decision text is the Contract 4 rendering of the person's words, and
it is not always identical to the raw record text.

## Performance

| | Qwen3 1.7B Q4_K_M |
| --- | ---: |
| Model calls | 3 |
| Median wall time per call (fresh `llama-cli` each, includes load) | 2.09 s (2.09–2.17) |
| Peak process RSS | 1.75 GiB (1,883,324,416 B) |
| Whole run, 53 checks | 8.1 s |

## Checks after the run

| Check | Result |
| --- | --- |
| Focused tests: `curator-selection`, `memory-curator`, `memory-curator-service` (controller), `compounding-memory-eval`, `episodes`, `procedure-feedback` | 92 pass, 0 fail, 35 todo |
| Public acceptance adapter: `eval:memory:acceptance --subject subjects/curator.ts` | 5 pass, 0 fail, 51 pending (other streams) |
| `typecheck:electron`, `typecheck:memory-eval`, `typecheck:curator` | all pass |
| Full suite (`pnpm test`, 10 min bound) | 2,327 pass, 0 fail, 3 skipped, 35 todo |

## What this means

The r2 fixes work on the development cases they were written for, but they
don't generalise. On fresh cases the misses are selection heuristics, not the
model. Retraction, repeat, temporary-state and scope detection all use English
phrase lists. The procedure template has one step. blind-curator-v2 is now
spent for tuning. Any r3 must be developed on development data and checked on
a new blind set.
