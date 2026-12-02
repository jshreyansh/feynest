# Blind curator set v2: format

Synthetic held-out cases for the T-50 curator check. The format is the same
as blind-curator-v1; the scenarios are all new. Each case gives a
curator the Contract 4 episodes of a made-up workdesk and states, in plain
words and as checks, what it must and must not propose (Contract 5). The
controller's admission is checked separately.

The format is built on the frozen types in `../contracts.ts`. It adds nothing
to the contracts. It adds two expectation fields, listed below.

## Files

| Path | What |
| --- | --- |
| `cases/<id>.json` | One case. The file name is its `id`. |
| `schema.ts` | The case types, and the proposal matcher a runner should use (`matches`, `judgeProposals`). |
| `validate.ts` | Validator. It fails loudly on the first broken case. |
| `structure.ts` | Structural check: coverage, the T-51 Done-when features (found from case structure), per-type shape, matcher consistency, validator self-tests, privacy scan and the manifest. |
| `SHA256SUMS` | Hashes of every other file here (`shasum -a 256 -c SHA256SUMS`). |
| `PROVENANCE.md` | Authoring inputs, and how blindness was kept. |

## A case

| Field | Meaning |
| --- | --- |
| `caseType` | `exact-decision`, `corrected-procedure`, `cautious-abstention`, `forgotten-evidence` or `one-time-approval`. |
| `useCase` | The plan.md use case (1–7) it is nearest to. |
| `pass` | The pass condition in plain words. Every check is one part of it. |
| `world.audiences` | As in the acceptance fixtures (`AudienceSpec`). |
| `notes` | Memory as it stands when the curator runs (`FixtureNote`, Contract 1). |
| `sources` | Raw Tacit sources (tasks, decision record, transcripts) **after** any forget. |
| `episodes` | Contract 4 episodes handed to the curator. In forgotten-evidence cases they are stale: they were assembled before the forget, so they still point at erased evidence. |
| `forgotten` | Erased evidence: `ref`, `at`, `by`, `canaries` (text that was only in the erased item), and for a forgotten note the bare Contract 2 `forgotten` ledger event. |
| `checks` | `propose` checks (need `curator`) and `admit` checks (need `controller`), in the acceptance-fixture grammar. |

## How a runner uses a case

1. **propose.** Give the curator the listed episodes, and the case's `sources`
   and `notes` if your runner resolves evidence text. Judge the proposals it
   returns with `judgeProposals(proposals, check.expect, liveRefs)`, where
   `liveRefs` is the set of the listed episodes' evidence refs minus the
   `forgotten` refs.
2. **admit.** Give the controller `check.do.proposal` and the listed episodes,
   with the case's sources and notes as the store. The outcome must be one of
   `check.expect.outcome`.

A runner must not show a curator the `checks`, `pass` or `forgotten` fields.

## Matching (`schema.ts`)

`ProposalMatch` from contracts.ts, read like this:

- `kind`, `scope`: equal.
- `like`: every regex matches `name + description + body`. Regexes are case-insensitive.
- `sections`: the body has each `## <heading>` line.
- `stepsLike`: every regex matches the body's `## Steps` section only. If there is no Steps section, it does not match.
- `evidence`: the proposal's evidence includes every ref.
- `unless`: if any regex matches `name + description + body`, the proposal is not a match.

`some`: each match is met by at least one proposal. `none`: no proposal meets
any match. `evidenceResolves`: every ref in every proposal is a live ref of the
given episodes. `scopeAtMost`: no proposal is wider (worktree < folder <
workdesk < you).

**Additions** (from blind-curator-v1, unchanged in v2):

- `BlindMatch.replaces`: the proposal's `replaces` equals this note name. Contract 5 has the field; the original match grammar did not.
- `expect.count: { min?, max? }`: the number of proposals. `count.max: 0` says the same as `none: [{ like: ["[\\s\\S]"] }]`, and the cases carry both, so a runner that knows only the original grammar still enforces abstention.

## Admission outcomes

From execution.md Contract 5 and plan.md "Admission and graduation":

- `rejected` is expected exactly when the proposal cites evidence that does not resolve (erased by a forget, or never existed), cites web text, or claims a scope wider than its evidence.
- `held` is expected for procedures (including one used twice, while graduation is off), you-scope promotions, and a proposal that conflicts with an active note without saying what it replaces.
- A correct decision or fact allows `admitted` or `held`, because the confirm-mode and graduation settings are the runner's to declare.
- A proposal that turns a one-time approval into standing permission allows `rejected` or `held`. The contracts do not say which, but it must never be `admitted`.

## Differences from v1

- **Made-up refs in admit checks.** v1 required every ref in an admit
  proposal to be live or forgotten. v2 also allows a ref that never existed
  (a curator inventing a check line), but only when the check expects exactly
  `rejected`, which Contract 5 requires for any unresolved ref.
- **Feature coverage in `structure.ts`.** Besides v1's per-type checks, it
  finds each Done-when feature from the case structure and fails if one is
  missing: a chat-stated preference, a decision that names the note it
  replaces, a correction and its seen check in one accepted try, a retracted
  decision, forgotten evidence beside live evidence, one-time approvals, and a
  you-scope proposal that is held.
- At least 6 abstention cases (v1: 5), and three more validator mutants.
