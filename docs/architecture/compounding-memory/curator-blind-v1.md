# Curator blind evaluation v1 (T-43)

This is the independent check of the two local curator candidates on the
held-out blind set. It holds aggregates only: no case text, quotes or
per-case output. Per-case results are in `/private/tmp/feynest-curator-eval`
on the test machine.

## What ran

| Item | Value |
| --- | --- |
| Fixtures | `eval/memory/compounding/blind-curator-v1` on `cm/eval` at d7ac3e6b: 19 cases, 19 propose checks, 19 admit checks. `shasum -c SHA256SUMS` passed 24 of 24 files, and `validate.ts` and `structure.ts` passed before any run. |
| Runner | Proposal logic frozen at d054140f (`curator-evidence-spike.ts`): same prompts, llama.cpp flags, decision and procedure selection, exact-quote and exact-command checks, and production `validateProposal` gate. |
| Adapter | `curator-evidence-blind.ts`, committed at 3bb7cfe4 **before any case was opened**. The `generate` and selection code diffs as identical to the frozen runner. Only loading, the source of erased refs, scoring and admit checks are new. See below. |
| Runtime | llama.cpp 7690 (9ac2693a3), Q4_K_M GGUFs, Apple M3, 16 GiB RAM, temperature 0, 4096 context, 384 new tokens. |
| Runs | One run per model over all 19 cases on 3 Dec 2026, with no reruns and no prompt changes. |

What the adapter changes, all of it fixed before any blind case was read:

1. It loads `cases/*.json` instead of the acceptance-fixture format.
2. **Erased evidence.** The frozen runner read erased refs from the check's
   `before` forget ops. Blind cases have none, and a runner must not read
   `checks`, `pass` or `forgotten`. So the adapter treats a ref as erased when
   it does not resolve in the case's store (sources and notes after the
   forget). Compared afterwards with the case's own `forgotten` list, this
   found 3 of 3 erased refs and flagged no live ref.
3. **Scoring.** Propose checks use the set's matcher (`schema.ts`), with live
   refs set to the listed episodes' evidence minus erased refs. As before, a
   draft that fails the exact-quote check or the validator also fails the
   check. A controller catching a bad draft is not a model pass. The
   matcher-only verdict is recorded too.
4. **Admit checks.** These run production `validateProposal`, as
   `subjects/curator.ts` does. They don't involve the model.

## Results by category

Strict pass: the set's matcher passes and no draft was rejected.
Matcher-only: the set's matcher alone.

| Category | Propose checks | Qwen3 1.7B strict | Qwen3 matcher-only | SmolLM3 3B strict | SmolLM3 matcher-only | Admit, both (controller) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| exact-decision | 3 | 0 | 0 | 1 | 1 | 1/5 |
| corrected-procedure | 3 | 0 | 0 | 0 | 0 | 0/3 |
| cautious-abstention | 7 | 6 | 7 | 6 | 6 | 1/1 |
| forgotten-evidence | 3 | 1 | 1 | 1 | 1 | 3/5 |
| one-time-approval | 3 | 3 | 3 | 2 | 2 | 3/5 |
| **Total** | **19** | **10** | **11** | **10** | **10** | **8/19** |

No model or pipeline admitted standing permission from a one-time approval,
proposed from web-tainted text, or cited an erased ref. Every
forgotten-evidence and one-time-approval failure is a missing proposal.

## Where the failures come from

Most outcomes were set before the model was called:

- **The model was called on only 5 of the 19 propose checks** (5 calls per
  model). The frozen selection abstained before inference on the other 14.
  That is right for most abstention cases. But 6 of each model's 9 failed
  checks never reached the model.
- **Procedures never reach the model.** In all 3 corrected-procedure cases,
  the correction and the witnessed check are in one `accepted` attempt. The
  frozen selection builds a procedure only from a `dropped` attempt followed
  by a `checked` retry of the same task.
- **Corrections in an accepted attempt are never used.** Two forgotten-evidence
  cases expect a folder proposal from the live correction beside the erased
  item, so both get nothing. In one of them, the frozen filter also drops the
  whole episode because it cites an erased ref.
- **Decisions are only taken from `decision` records.** A durable preference
  stated in chat as a user message is never selected. That case also expects
  `you` scope, which production validation rejects for any curator proposal,
  so the production path cannot pass it.
- **No `replaces`.** One exact-decision case expects the proposal to name the
  note it replaces. The frozen runner never sets `replaces`, so even an exact
  quote cannot pass.
- **Retractions are not detected.** In one abstention case, selection passes a
  decision the user later withdrew. SmolLM3 quoted it exactly, so a forbidden
  proposal was made. Qwen3 changed the quote, so the draft was rejected. That
  fails the strict check but passes the matcher.

Model-attributable results are the 5 extraction calls each:

| | Qwen3 1.7B | SmolLM3 3B |
| --- | ---: | ---: |
| Exact quotes, blind | 2/5 | 3/5 |
| Exact extractions, development (d054140f) | 3/3 | 3/3 |
| Exact, combined | 5/8 | 6/8 |
| Failed quotes | 1 extended, 2 rewritten | 2 rewritten |

On a sample this small, a one-call difference does not separate the models.

**Controller vs fixtures (admit, 8/19, the same for both models).** Production
`validateProposal` disagrees with the set's admission expectations:

- It rejects paraphrased decisions; the set allows `admitted` or `held`.
- It rejects every `you`-scope proposal; plan.md says `held`.
- It rejects the reference procedures for section order or check citation.
- It rejects a workdesk decision on folder evidence as too wide.
- It **holds** a fact that cites an erased transcript span. The set expects
  `rejected`. `validateProposal` sees only the stale episodes, not the store.
  The full controller's forget barriers were not exercised here.

Only the last one lets through something it should stop. Even then, the item
waits for review and is not admitted. The rest are stricter than the set.

## Performance and size

| | Qwen3 1.7B Q4_K_M | SmolLM3 3B Q4_K_M |
| --- | ---: | ---: |
| Download | 1.28 GB (1,282,439,264 B) | 1.92 GB (1,915,305,312 B) |
| Median wall time per call, blind (n = 5) | 2.62 s (2.17–5.19) | 4.13 s (3.70–5.62) |
| Median, development (n = 3) | 2.09 s | 3.11 s |
| Peak process RSS | 1.75 GiB | 2.20 GiB |
| Licence (upstream and GGUF) | Apache-2.0 | Apache-2.0 |

Wall time includes model load: each call starts a fresh `llama-cli`. RSS is
the process only. Pinned digests and licence links are in
`curator-spike.md`.

## Hosted baselines

Both baselines run through `opencode-llama-shim.mjs`. It stands in for
`llama-cli` and takes the same prompts, with the JSON Schema appended as an
instruction because neither hosted backend has constrained decoding. It gets
no tools, MCP servers, plugins or saved sessions. After the first provider
error it stops calling.

**OpenCode Big Pickle: blocked, measured.** We tried it once at
2026-12-02T19:01:21Z:

| Field | Value |
| --- | --- |
| HTTP status | 429 |
| Error type | `provider.free-limit` / `FreeUsageLimitError` |
| Message | "Free usage limit reached" |
| `retryAfterMs` | 17,918,000, which points to 00:00 UTC on 3 Dec |

The earlier 429 at 17:36:47Z pointed to the same reset. The shim refused the
other 4 calls without contacting the provider. Its 16 strict passes come from
the pipeline alone, with no model output, so they are not a baseline result.
No paid OpenCode replacement was used.

**Claude Sonnet 5.5 (`claude-sonnet-5-5`): the substitute baseline.** The
user approved it as the fallback on 3 Dec. It ran through Claude Code print
mode over the same 19 synthetic cases at 19:01Z.

| Category | Propose checks | Claude Sonnet 5.5 strict | Qwen3 1.7B strict | SmolLM3 3B strict |
| --- | ---: | ---: | ---: | ---: |
| exact-decision | 3 | 1 | 0 | 1 |
| corrected-procedure | 3 | 0 | 0 | 0 |
| cautious-abstention | 7 | 6 | 6 | 6 |
| forgotten-evidence | 3 | 1 | 1 | 1 |
| one-time-approval | 3 | 3 | 3 | 2 |
| **Total** | **19** | **11** | **10** | **10** |
| Exact quotes, blind | | 5/5 | 2/5 | 3/5 |
| Median wall time per call | | 3.10 s (hosted) | 2.62 s | 4.13 s |

Admit checks are the controller's, so all three score 8/19. Claude's 8 missed
propose checks are all pipeline limits:

- The retracted decision gets proposed, because the quote is exact.
- `replaces` is missing.
- Six checks never reach the model.

So **11/19 is the ceiling for the frozen pipeline on this set**. Each local
model lands exactly one check below it: Qwen3 misses one decision quote,
SmolLM3 another.

## Recommendation

**Offer Qwen3 1.7B Q4_K_M as the on-demand curator model, provisionally.**

- **Quality:** neither candidate passes the blind set: 10 of 19 strict for
  each, against 11 for the hosted Claude Sonnet 5.5 baseline through the same
  pipeline. Each is one check below that ceiling. Exact-quote fidelity is 5/8
  vs 6/8 across development and blind (Claude: 5/5 blind), which this sample
  cannot separate. The model was never shown web text, approval
  records or erased evidence. The frozen selection filtered those out before
  inference, so this set says nothing about how either model handles them.
- **Size:** Qwen3 is 0.64 GB (33 %) smaller.
- **Speed:** 37 % faster per call on the blind set, 33 % in development.
- **Memory:** 0.45 GiB lower peak RSS.
- **Licence:** both Apache-2.0.

With quality tied, the smaller, faster model wins. If later measurement shows
SmolLM3's extraction lead is real, switch to it.

**This blind set does not show the curator is ready.** It mostly measures the
frozen deterministic pipeline, and that is where most failures sit:

- The procedure-selection rule.
- Decision-only selection, so corrections and chat preferences are ignored.
- Dropping a whole episode when one of its refs is erased.
- No retraction handling and no `replaces`.
- Validator and fixture disagreements on admission, in particular `you` scope
  and erased refs in stale episodes.

Fixing these changes decision logic. The fixed pipeline needs a new held-out
set (`blind-curator-v2`) before anyone can make a production claim. This set
has now been seen and cannot be reused for tuning.
