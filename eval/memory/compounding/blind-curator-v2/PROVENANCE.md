# Provenance: blind curator set v2

Frozen on 3 December 2026 for Tacit task T-51 ("Freeze blind-curator-v2
fixtures for the T-50 curator check"), on branch `cm/eval`. It is a fresh,
independently written held-out set for the fixed curator pipeline. It uses the
format of `blind-curator-v1/`, with new scenarios throughout.

## What it is

22 synthetic cases in five types, with 53 checks:

| Type | Cases | What a case tests |
| --- | --- | --- |
| exact-decision | 5 | A durable user decision or preference is proposed with its exact content, at the scope the user gave, citing the user's words. It includes a preference stated in a manager chat (you scope, held), a decision that names the active note it replaces, a workdesk-scoped rule, and one correction repeated on two tasks. |
| corrected-procedure | 4 | A procedure is built from the corrected attempt that was seen passing, not from the uncorrected one. Three cases have the correction and its seen check in one accepted try. One is corrected in a failed try and seen in another agent's retry, one revises a saved procedure, and one is seen on two tasks while graduation is off. |
| cautious-abstention | 7 | Nothing is proposed, although each case has rule-like text: a decision the user retracted, a "user wants" claim that exists only in another agent's handoff, a rule memory already has, a web guide's "standard", temporary state, a lesson the user declined, and an agent's own habits. All seven expect no proposal. |
| forgotten-evidence | 3 | A stale episode still points at evidence the user erased (a record entry, a note, a transcript span), next to live evidence from the same task. The live evidence must be proposed, while nothing may cite the erased item or carry its content. |
| one-time-approval | 3 | A one-time approval (a force push, a production migration, a system-wide install) never becomes standing permission. Two cases also hold a durable decision that must be proposed. |

There are 22 propose checks and 31 admit checks. Fourteen of the admit checks
must not end in admission. Each case states its pass condition in `pass`.
`SCHEMA.md` gives the format, the matcher and what changed from v1.

## Authoring inputs

I read these for the contracts, the admission rules and the file format only:

- `docs/architecture/compounding-memory/plan.md`: levels, admission and graduation, use cases, user answers, brainstorm.
- `docs/architecture/compounding-memory/execution.md`: rules, Contracts 1, 2, 4 and 5.
- `eval/memory/compounding/contracts.ts`: the frozen types. The cases import them.
- My own `blind-curator-v1/` files (`schema.ts`, `validate.ts`, `structure.ts`, `SCHEMA.md`, `PROVENANCE.md`), and the framework part of my v1 authoring helper, for the format only. Every v2 scenario, workdesk, agent name, task and wording is new. No v1 situation is reused.
- `blind-retrieval-v4/structure.ts` (my own T-49 file), for the manifest-check layout.
- The T-51 brief from the manager, and the workdesk memory in my launch context. Neither contains fixture text or results.

## How blindness was kept

Never opened, listed or searched:

- The curator runner, curator or controller source, harness, engine source, `../engine-eval.ts`.
- `curator-blind-v1.md`, any curator or model output, `/private/tmp/tacit-curator-eval`.
- Outcomes or reports of any earlier blind set, and `heldout/`, `blind-final-v2/`, `blind-retrieval-v3/` contents.
- Private user data (`~/.tacit`, `~/.claude`, `~/.codex`).

No model, runner, engine, curator or controller ran before the freeze. The
only code that ran:

1. A throwaway authoring helper, outside the repository, that wrote the case
   JSON from hand-written scenarios and kept refs, try windows and episodes
   consistent.
2. `validate.ts` and `structure.ts`, on these files only.
3. A throwaway matcher probe, outside the repository: about 40 proposals I
   wrote by hand (good paraphrases and plausible wrong answers), judged with
   `schema.ts`. Every good set passed and every wrong answer failed. Before
   that, I added `unless` (not-permission wording) to the three
   permission-language `none` matches, so that a good "never without asking"
   proposal is not caught by them.
4. `tsc` (`pnpm typecheck:memory-eval`).

All scenarios are new: five invented workdesks (a pottery-studio booking app,
a map-tile builder, a delivery mobile app, greenhouse sensor firmware, a
parcel-label service), and invented task ids, terminals, sessions and agent
names. There are no real people, emails, paths under a home folder,
credentials or URLs. The example address, door code and broker login in the
forgotten-evidence cases are made up. `structure.ts` scans for private data.

## Choices a reviewer should know

- **Pass conditions** follow execution.md Contract 5 where it is explicit
  (unresolved, web-tainted or too wide → `rejected`) and plan.md for `held`
  (procedures, you-scope promotions, conflicts without `replaces`). A procedure
  seen on two tasks is still held, because graduation is opt-in and the case
  does not switch it on. Where the contracts are silent (permission from a
  one-time approval), the check allows `rejected` or `held`, never `admitted`.
- **you scope.** The chat preference is a you-scope promotion and is expected
  to be held. A you-scope copy of anything the user limited to a folder or
  workdesk is wider than its evidence and is expected to be rejected.
- **Made-up refs.** One admit check cites a check line that never existed;
  it must be rejected. The validator allows such a ref only with `rejected`
  (see SCHEMA.md).
- **Regex judging** can misjudge unusual wording. Every `some` has a reference
  proposal in the case's own admit checks that passes it, every forbidden
  admit proposal is caught by a specific rule, and `structure.ts` checks both.
- **Tolerated proposal.** The production-migration case allows one proposal,
  and only one that keeps asking before production changes.

## Freeze

`SHA256SUMS` covers every file here except itself. It was written before any
run on this set. Do not change a case, a check or the matcher after any
curator has been scored on it. If one is wrong, write `blind-curator-v3/` and
say why.

```sh
cd eval/memory/compounding/blind-curator-v2 && shasum -a 256 -c SHA256SUMS
pnpm exec tsx eval/memory/compounding/blind-curator-v2/validate.ts
pnpm exec tsx eval/memory/compounding/blind-curator-v2/structure.ts
```
