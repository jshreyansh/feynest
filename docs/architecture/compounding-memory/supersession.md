# Corrections replace without `replaces` (T-55, supersession part)

T-54's live UC1 failed because a real Claude agent saved the person's correction with `remember` and did not pass `replaces`, so the old note and the correction both stayed live and every new agent got both (e2e-proof.md, run 3). In T-54 the agent had been *told* to pass `replaces` and still didn't.

This part fixes that at write time. Engine ranking is untouched; T-57 owns it.

## What changed

**Write-time supersession** (`shared/memory-supersession.ts`, used by `planWrite` when the store is asked to `inferReplaces`).

The remember tool now sets this for an agent's new note written without `replaces`. Tacit guesses which note in the **same scope** the new one corrects:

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

- `remember` returns `replaced: { name, inferred, why }` and `replaced_note` when Tacit linked a note.
- It returns `possiblyReplaces` and `possibly_replaces` when it only suggests one.

**Making `replaces` usable:**

- Before, an agent could not know a note's name. The brief showed only descriptions, and recall summaries were `[scope] description: body`.
- Now the brief shows each Tacit note's name in backticks after its description, and recall summaries carry it too.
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

See "Live results" below.
