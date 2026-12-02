# Second blind retrieval freeze

Authored independently on 2 Dec 2026 for T-39 try 2, before final T-36 verification.
Base commit: a389e7a5afe15406b8e21b2cbe66567b53483bca, branch cm/eval.

## Inputs and blindness

Question content and relevance labels were derived only from the existing frozen
synthetic corpus: heldout/notes/**/*.md (42 notes) and heldout/sessions.jsonl
(8 session chunks), relative to eval/memory/compounding. CORPUS.sha256 records
those exact bytes. No source document was added, edited, or rewritten.

The task-required plan.md and execution.md were read for requirements. The Tacit
routing skill and a narrow assignment-memory lookup were used before assignment;
that lookup returned task prompt summaries, not retrieval questions or results.
contracts.ts was read as the contract/types reference. heldout.ts was read to
locate the schema and understand document identifiers; it is the existing corpus
loader, not an engine implementation. Only the MemoryDoc and EvalQuestion
interface declarations were extracted from engine-eval.ts; no ranking/scoring
implementation was displayed or used. Source filenames were inventoried.

The original questions, pilot questions, earlier authoring/provenance notes,
rankings, engine implementations, previous eval output, and current scores were
not read. No retrieval engine, scorer, model, hosted API, or paid service ran.
There was no comparison against older questions, so incidental overlap is
possible. The set was not selected or revised using retrieval performance.

## Shape and coverage

questions.jsonl uses the existing EvalQuestion input shape, with document IDs,
expected and forbidden labels, explanations, and exact evidence excerpts.
There are 60 distinct queries: 12 reworded and 8 each decision, superseded,
temporal, howto, session, and negative. All 8 session chunks have a case.
The 52 positive cases require one document each; 8 negatives require abstention.
Superseded cases explicitly forbid the old or pending tainted alternative.
Temporal cases ask about a dated event or the current decision after a change;
they do not require an unsupported historical-as-of search mode.

Three negatives are scope-related canary/secret absence probes. The frozen
corpus contains no actual foreign-audience canary documents, and EvalQuestion
has no audience field. These probes test abstention on absent material only;
they cannot establish cross-folder/workdesk isolation. Do not report them as
scope-gating proof. Such proof remains with the separate acceptance fixtures.
Likewise, historical release evidence does not grant action permission; this is
retrieval-only data and no action-execution claim is made.

## Structural validation and freeze

STRUCTURAL-CHECKS.json records counts, unique IDs and query strings, resolving
references, disjoint expected/forbidden labels, active expected notes, and exact
evidence excerpts. Validation uses corpus bytes and the schema only, without
loading the old question set or any engine. SHA256SUMS seals this directory's
other artifacts, including corpus hashes and this provenance.

No runner registration, old fixture, engine, or frozen manifest was changed.
Reveal this set to final verification only after T-36 tuning is frozen. No scores
are available. Repository-wide tests are deliberately not used as a substitute
for blind structural validation: they can load the earlier eval fixtures.

All 60 rows also passed TypeScript assignment checking against the copied
EvalQuestion interface in isolation, without importing the eval loader or engine.
The first ambient-types attempt encountered an installed dompurify type-stub
problem; restricting ambient types to node passed.
