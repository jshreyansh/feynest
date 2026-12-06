# Corrections replace without `replaces` (T-55, supersession part)

T-54's live UC1 failed because a real Claude agent saved the person's correction with `remember` and did not pass `replaces`, so the old note and the correction both stayed live and every new agent got both (e2e-proof.md, run 3). In T-54 the agent had been *told* to pass `replaces` and still didn't.

This part fixes that at write time. Engine ranking is untouched; T-57 owns it.

## What changed

**Write-time supersession** (`shared/memory-supersession.ts`, used by `planWrite` when the store is asked to `inferReplaces`).

The remember tool now sets this for an agent's new note written without `replaces`. Feynest guesses which note in the **same scope** the new one corrects:

- **Linked** (`confidence: high`): it takes two of these three signals, one of them a sign of change.
  - **Contradiction.** The new note denies something the old note asserts. For example, "Do not add lines to CHANGELOG.md" against "Add each change … CHANGELOG.md". Terms the old note itself denies don't count.
  - **Similar names.** At least half the name words are shared.
  - **Coverage.** The new note covers at least 40% of what the old one says.
  - A same-subject restatement that reads as a correction also counts (name ≥ 0.6, coverage ≥ 0.5, correction wording).
- **Suggested only** (`confidence: medium`): same subject but not clearly a change. Nothing is linked. The result says `possibly_replaces` and tells the agent to pass `replaces` to confirm.
- **Never inferred**, as the brief asked:
  - across scopes (only one scope's notes are compared);
  - from a note shaped by web content (the draft waits for approval and nothing is guessed);
  - onto a tainted note;
  - onto the person's own `you` notes (suggestions only);
  - onto procedures, handovers or events;
  - when two notes are equally likely (both are suggested, neither linked);
  - on an update to an existing note (so an undo sticks);
  - for writes by the person or the curator, which don't set `inferReplaces`.

**What a link does:**

- The old note becomes `outdated`, with `replacedBy` set, and is kept: its previous file goes to `.history` like any change.
- The new note gets `supersedes`.
- The ledger records **`superseded_inferred`** on the old note with `detail: { replacedBy, confidence, why }`. A `replaces` the agent passed is still recorded as `superseded`.
- Outdated notes are not served. The brief and recall already skip them, so new agents get only the correction.

**Undo:**

- `MemoryStore.unsupersede(scope, place, newer, older)` puts the old note back, unlinked on both sides, and records `restored` with `detail: { undid: "superseded", replacedBy }`.
- Agents reach it through remember's new `keep` parameter. The remember result's `replaced_note` text tells the agent exactly how.
- `restore` of an outdated note, which is what the person's Memory panel calls, now also unlinks both sides instead of leaving a dangling `replacedBy`.

**What the agent sees:**

- `remember` returns `replaced: { name, inferred, why }` and `replaced_note` when Feynest linked a note.
- It returns `possiblyReplaces` and `possibly_replaces` when it only suggests one.

**Making `replaces` usable:**

- Before, an agent could not know a note's name. The brief showed only descriptions, and recall summaries were `[scope] description: body`.
- Now the brief shows each Feynest note's name in backticks after its description, and recall summaries carry it too.
- The brief's how-to line and the remember tool's description now say: when you save a correction of something a note says, pass that note's name as `replaces`, otherwise both stay live.

**Eval adapter:** the frozen `contracts.ts` (FROZEN.sha256) predates the new ledger type, so `subjects/store-v2.ts` reports `superseded_inferred` to it as `superseded` with `detail.inferred: true`. No frozen file changed.

## Tests

`tests/memory-supersession.test.ts`, 12 tests, in `pnpm test`:

- **Inferred supersession** on T-54's live UC1 notes, word for word:
  - the old note is outdated and kept in history;
  - the brief serves only the correction;
  - the brief shows the correction's name.
- **Other clear corrections** are linked: npm→pnpm, Fridays→Thursdays, port 3000→4100.
- **No false supersession** on seven near-topic pairs:
  - changelog line format vs changelog location;
  - release checklist vs release day;
  - the changelog script vs changelog entries;
  - flaky e2e vs the test command;
  - prod DB access vs staging DB host;
  - the e2e test command vs the test command;
  - PR descriptions vs PR titles.
- **Middling matches** are suggested and not linked. When two notes are equally likely, neither is linked.
- **Cross-scope refusal:** an old note in the workdesk scope with the correction in the folder scope gives no link and no suggestion.
- **Web and the person's notes:** a tainted draft, a tainted old note, and a `you`-scope correction are never linked.
- **No inference without `inferReplaces`**, i.e. for the person's and the curator's writes.
- **Undo:**
  - the old note is live again and unlinked;
  - the ledger has `restored` with who and why;
  - a later update doesn't link it again;
  - `restore` from the Memory panel also unlinks.
- **Ledger:** `superseded_inferred` with `replacedBy`, confidence and why; a named `replaces` stays `superseded`.

## Live check

The check ran with `eval/memory/compounding/prove/live.mjs` in an isolated dev app under `~/Library/Caches/feynest-cm-e2e/live/`. The real agents were Claude `claude-sonnet-5-5`, which made the correction, and Codex `gpt-6.1-sol`, which picked it up after the agent swap.

**The correcting agent was not told to pass `replaces`.**
- Its system prompt was only "You are an agent in a Feynest terminal. Do not edit files."
- In the L1 check and the "with the brief" L1x trials, the prompt also held the worker brief Feynest gives a terminal in that folder (product `buildBrief`, lean worker).
- The person's message is the same as in T-54. It says nothing about `replaces`.
- The only mention of `replaces` it could see is the product's own: the brief's how-to line and the remember tool's description.
- L1x repeats the correction in fresh folders: twice with the brief, twice without it.

### Run 1: run-2026-12-03T06-50-13-808Z (22 passed, 5 failed)

- **Without the brief** (L1x trials 3–4): Claude saved the correction under a new name, without `replaces`. Feynest linked it (`superseded_inferred`) both times.
- **With the brief** (L1 check and L1x trials 1–2): the brief now names notes. Claude rewrote `changelog-entries` itself, in place (v2: "never CHANGELOG.md, use docs/changes"). That leaves one live note with the correction, and the old wording stays in `.history`.
- **Why 5 checks failed:** L1's checks only counted a correction saved under a new name.
  - They were changed to judge by content, before run 2, in a05b842a:
    - exactly one live note gives the corrected instruction;
    - no live note still says the old one;
    - a new agent's brief has the correction and not the old instruction, with names from the app's launch brief and text from `buildBrief`.
  - The changed checks still fail T-54's run 3, where both notes stayed live.
  - Read with the new checks, run 1's L1 data would pass. That is a post-hoc reading and not the result.
- **Ledger lookup bug:** the lookup of who made the link also matched another folder's event for the same note name. It now filters by the folder's own place.

### Run 2: run-2026-12-03T06-57-17-356Z (27 passed, 0 failed): the result

| Check | Result | Who stopped the old instruction |
|---|---|---|
| L1: Claude's correction leaves only the corrected instruction live | pass | Claude rewrote the same note (v2) |
| L1: new OpenCode and Codex briefs have the correction, not the old instruction | pass (2) | |
| L1: Codex answers the reworded question with docs/changes (`feynest.recall`) | pass | |
| L1: recall with the old note's words returns the correction | pass | |
| L1x trial 1, with the brief | pass | Claude rewrote the same note |
| L1x trial 2, with the brief | pass | Claude rewrote the same note |
| L1x trial 3, without the brief | pass | Feynest inferred it: `changelog-via-docs-changes` replaced `changelog-entries` |
| L1x trial 4, without the brief | pass | Feynest inferred it: `changelog-workflow` replaced `changelog-entries` |
| L2: three unrelated questions return no note | pass (3) | |
| L3: forget, reindex and restart leave no trace | pass (6) | |
| L4: curator holds the proposal, the person approves it, it is served | pass (5) | |
| L5: Claude's handoff survives a restart and Codex picks it up | pass (2) | |

The inferred links' recorded reasons:
- it denies what `changelog-entries` says (add, line, changelog.md);
- the names share "changelog";
- it covers 60% of what `changelog-entries` says;
- it reads as a correction.

Screenshots are in `screenshots/` and logs in `logs/` of each run.

**Does the wording make agents pass `replaces`?** No.
- No real agent passed `replaces` in any of the 10 correction runs across both live runs, with or without the new wording. In T-54 it didn't pass it even when the test told it to.
- What changed behaviour is showing note names. With them, Claude updates the note it is correcting, under the same name, every time (6 of 6).
- Without names, Claude saves a new note and Feynest's inference links it (4 of 4).
- Both paths leave one live, corrected instruction.

**L4 check fix, disclosed in e2e-proof.md:** the approve check now reads the write result the curator controller returns (`action: add`, `status: active`), not `admitted`.

## Not done here

- Engine ranking, including ranking the newer note first, belongs to T-57. Outdated notes are already never served.
- The Memory panel is not built. The person's undo uses `restore` / `actOn("restore")`, which now unlinks both sides.
