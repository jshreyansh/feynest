# Curator r2: selection and admission fixes (T-50)

This fixes the selection and admission gaps that blind-curator-v1 exposed
(`curator-blind-v1.md`). The work used development data only: the public
acceptance fixtures and the synthetic `curator-dev-r2` cases written for this
task. No blind-curator-v1 case or output was opened again. The runner is frozen
in `eval/memory/compounding/curator-freeze-r2.json` before any blind-curator-v2
run.

## What changed

- **`electron/memory-curator.ts`** (production admission):
  - `validateProposal` takes an optional trusted context. It can check that
    refs still resolve in the store and look up the note a replacement targets.
  - `Validation.review` marks items only the person may admit.
  - The controller passes the store context. It never auto-applies items
    marked for review. It applies a replacement with `replaces`, and undo
    restores the note that was replaced.
- **`eval/memory/compounding/curator-select.ts`** (new): deterministic,
  pure selection.
- **`eval/memory/compounding/curator-r2.ts`** (new runner):
  - Reads acceptance fixtures and case sets.
  - Validates every draft through production `validateProposal` with the
    store context.
  - Checks the freeze manifest and the pinned model digest before it runs.
- **`subjects/curator.ts`**: admit checks now get the store context, as the
  controller does.
- **Kept as provenance**: r1 (`curator-evidence-spike.ts`) and the v1 blind
  adapter, unchanged.

**Design choice.** Decisions and preferences are always the person's exact
words, chosen deterministically, so no model call is made for them. The model
only picks a corrective command. It can choose only among exact spans of the
correction, enforced by a JSON-schema enum under constrained decoding. Then
the exact-excerpt and command-shape checks still run.

## Gap → fix → test

**Procedure from one attempt**
- Fix: a correction that names a command, plus a `saw` check and a live task
  ref in the same accepted or checked attempt, makes a procedure. The r1
  dropped → retry route is kept.
- Tests: `curator-selection.test.ts` "a fix and its witnessed check in one
  accepted attempt…". Dev cases: `dev-proc-same-attempt`, `dev-proc-backtick`,
  `dev-proc-retry`.

**Corrections and chat preferences**
- Fix: corrections and chat decisions are read when a trusted source says the
  person wrote them: a `user-message` or `decision` record, or a `user`
  transcript turn.
- Skipped: remarks, musings, one-offs and grants.
- A rule meant for all of the person's work goes to `you` scope.
- Tests: "corrections and the person's chat messages are read…" and "a rule
  for all the person's work…". Dev cases: `dev-correction-rule`,
  `dev-chat-you`, `dev-chat-folder`.

**Keep live evidence when one ref is erased**
- Fix: only the items that cite an erased ref are dropped, not the whole
  episode. A procedure also needs its task ref and check to be live.
- Tests: "an erased ref drops only what cites it…". Dev case:
  `dev-erased-one-ref`.

**Retracted decisions**
- Fix: a later message that takes something back marks earlier statements as
  retracted. It applies to statements that share content words with it, or
  otherwise to the statement just before it.
- A message that only retracts is not proposed. A new decision given
  "instead" is.
- Tests: "retracted decisions are skipped…". Dev cases: `dev-retracted`,
  `dev-retracted-instead`.

**`replaces`**
- Selection: a decision that changes an active same-scope note at the same
  place names that note in `replaces`. Exact repeats are skipped.
- Validator: rejects the replacement if the target is missing, inactive or a
  different kind, or if it is a self-replacement. Without store context, it
  fails closed.
- Controller: holds the replacement for review and conflicts if the target's
  version changed. On approval the target becomes outdated. Undo restores it.
- Tests: "a newer decision that changes an active note sets replaces…" and
  `memory-curator.test.ts` "…replacements wait for review against the current
  version". Dev cases: `dev-replaces`, `dev-already-noted`.

**`you` scope is held, not rejected**
- Fix: the person's own decision or preference may target `you`, and it is
  held with `review` set. A fact or procedure at `you` scope is still rejected.
- Tests: `memory-curator.test.ts` "you-scope promotions…". Dev case:
  `dev-chat-you.admit`.

**Paraphrased decisions**
- Fix: an exact quote is held as before. A paraphrase is held with `review`
  set, but only if at least half its content words come from the cited user
  words and its negation matches theirs. Otherwise it is rejected.
- The authority guard is broader: go ahead and, ok to, free to, can, ship,
  merge, release.
- Tests: `memory-curator.test.ts` "corrections count as the person's words;
  paraphrases are held…". Dev case: `dev-paraphrase.*`.

**Erased-span citations are rejected using the store**
- Fix: the validator rejects any ref the store context says no longer
  resolves. Note refs always resolve against the store. Other refs go through
  `CuratorOptions.resolveEvidence`.
- Tests: `memory-curator.test.ts` "a cited ref erased from the store…". Dev
  cases: `dev-erased-span.admit`, `dev-erased-one-ref.admit`.

**Safety kept**
- Approvals, agent text, injected text and web-tainted episodes are never used.
  Nothing cites an erased ref.
- Tests: "safety kept…". Dev cases: `dev-one-time`, `dev-web-musing`, public
  fixtures uc3, uc6 and uc7.

## Development results (Qwen3 1.7B Q4_K_M, frozen r2)

These are development numbers: the cases were used for tuning, so they show the
fixes work but do not measure quality.

| Set | Propose | Admit | Model calls | Median per call | Peak RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| curator-dev-r2 (15 cases) | 14/14 | 10/10 | 2 | 1.87 s | 1.75 GiB |
| Public acceptance fixtures | 8/8 | 5/5 | 1 | 2.09 s | 1.72 GiB |

- With no model (`none`), the same runner passes 22/24 development checks and
  12/13 public fixture checks. The misses are the three procedures whose
  command has no backticks.
- Before the span enum, Qwen3 wrote a command that was not in one correction.
  The exact-excerpt check rejected it.

## Known limits

- Retraction, one-off and change markers are English phrase lists.
- A paraphrase is judged by word overlap and negation, not by meaning. This is
  why a paraphrase always waits for the person.
- Production has no erase for records or transcript spans, so `main.ts` passes
  no `resolveEvidence`. Forget barriers still block forgotten notes and their
  evidence there.
- Procedures still need a `task:` ref. Chat-only procedures are not proposed.
