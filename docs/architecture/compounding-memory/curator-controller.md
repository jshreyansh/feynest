# Durable curator review controller (T-44)

`electron/memory-curator.ts` accepts Contract 5 output as unknown data and
Contract 4 episodes from a trusted assembler. Episodes must not come from the
runner: evidence membership is this controller's resolution boundary. Procedures
require a cited task attempt with a witnessed check. Decisions/preferences must
quote cited correction/decision text. Protective approval language remains valid;
a conservative lexical guard rejects permission claims. No note grants an action
capability, and every tainted item requires explicit human review.

Construct with a trusted `actor` authentication adapter. The default denies user
actions. Do not expose approve/reject/undo/settings/outcome methods to runners.
The runner label is provenance only. No runner action callbacks are accepted.

The controller atomically replaces `.curator/state.json` under an exclusive
process lock; snapshots include batches, rejection reasons/evidence, settings,
confirmation streaks and verified tasks. A dead owner's lock can be recovered;
a live or unknown owner produces an explicit busy error. Note writes use the
existing store's CAS, history, journal and ledger. Controller intent precedes note
writes; after interruption, matching ledger events reconcile successful admission
or undo. Ambiguous or incomplete operations become explicit conflicts, with
automatic saving disabled. No silent replay overwrites newer work.

One batch covers each run. Review state is durable; rejected proposals never
replace current notes. The controller's audit records proposal/rejection,
admission, undo and setting actions with trusted actors and evidence. Because a
rejected proposal need not have a note, its record lives in the review audit;
store ledger events continue to describe actual note mutations.

Initial runs hold everything. Each destination and kind has its own explicit
user opt-in; ten unchanged confirmations suggest opting in but never enable it.
Rejection or undo disables that kind, resets its streak and clears verified
procedure uses. Tainted items always wait. Procedure automation additionally needs
two distinct successful tasks with seen checks and an exact versioned note ref;
these are ingested only through the trusted user adapter. Uses attach to the
procedure's name and unchanged content, so changed steps need fresh evidence.
Undo archives a newly created note, or restores the previous body/description as
a new version. It never deletes history or decrements versions. A changed note
causes a conflict and preserves the newer content.

Manager integration flags (ledger/proposal contracts unchanged):
- Replacements stay rejected until both target and superseded versions can be
  checked under one lock. The current store CAS checks only the target name.
- Store status transitions do not bump content versions. The controller rechecks
  status before writing, but atomic status-plus-version guards need store support
  before lifecycle operations can run concurrently with runner admission.
- Local source resolution and UI remain deferred. No downloads, hosted calls or runner execution are included.

The frozen adapter advertises only `controller` and runs five applicable checks;
other stream capabilities remain pending. Focused tests use the real store in
temporary directories and exercise policy persistence, authentication, witnessed
checks, conflicts, history, undo and interrupted admission.

## Forget guarantee

Store erase now shares the curator lock and scrubs review payloads before the
note erase commit. Its existing erase journal repeats that scrub on recovery.
A durable `.curator/forgotten.json` barrier is written first: only the bare
forgotten event and SHA-256 denial identifiers survive. These identifiers cover
current/historical source refs and episode IDs, never source text, bodies or plaintext evidence.
The note name stays blocked; renaming an old-source proposal or reassembling
its evidence under a new episode ID also stays blocked. Fresh evidence for other
notes remains usable. There is no implicit resurrection or unforget operation.

Every controller read and write reapplies the barriers before returning data.
Affected proposals, previous-version snapshots, episode copies, audit evidence
and reasons, and procedure cache keys are scrubbed. Audit item/batch identifiers
remain. Matching is against canonical scope directories, so the same note name
in a different folder survives. Unrelated batches and policies survive; affected
kinds return to confirmation. Sources shared with a forgotten item are treated
conservatively as affected. Orphan state staging files are removed under the lock.

The bare store ledger schema and journal shape are unchanged. The new helper
`memory-curator-persistence.ts` coordinates locking, atomic synced persistence and
scrubbing. A crash before the barrier commits leaves erase incomplete; a crash
after it commits cannot expose payloads through the controller, and restart or
store journal recovery completes the scrub. This covers curator-owned disk
copies and APIs. It cannot revoke snapshots already returned to a caller or erase
original task/transcript/episode source records owned by other subsystems.

## Runner and finish/activity integration

`MemoryCuratorService` takes an explicitly assigned and qualified `CuratorRunner`.
The main app supplies no assignment: both local candidates failed qualification,
and no Big Pickle baseline qualified. There are no provider adapters, downloads,
paid fallbacks or implicit model choices in this change. `status()` reports an
unconfigured/deferred/busy/review/failed/unchanged result explicitly.

Existing durable task/run episode assembly notifies the service. An activity run
requires idle agents, gives the runner one audience, at most 20 episodes and a
64,000-character group, and accepts at most three Contract 5 proposals. Runner
input contains episode data and an AbortSignal only; it has no admission/actions
or trusted actor capability. Timeout is 30 seconds and late output is discarded.
One batch is emitted per notification. Scoped groups progress in bounded chunks;
completed content fingerprints deduplicate repeats during this process. Restart
may offer a new review batch; durable exactly-once scheduling is not claimed.
Busy/deferred inputs remain in EpisodeStore for later idle activity notifications.
No background polling or automatic assignment is installed.

`finish_task` accepts optional `lessons` (1–3 proposals). TaskRunner first saves
the authenticated finish report, then supplies its task/try/terminal to the
service. Assembly waits for masked evidence copies and includes peer tasks so
ambiguous attribution stays withheld. Lessons use deterministic admission even
with no configured model. Curation failures are returned separately and never
roll back or conceal a saved task report. Runner provenance is supplied by the
trusted service, not the generated proposal. Neither path grants approval.

Forget barriers filter episodes before runner dispatch and proposals after runner
completion. Already dispatched snapshots cannot be revoked. Synthetic-only checks
cover unconfigured mode, timeout/malformed output, idle gating, audience separation,
Forget filtering, deduplication and real task assembly/finish hooks. UI review and
runner selection/qualification controls remain for the panel stream.
