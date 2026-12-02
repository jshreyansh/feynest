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

Manager integration flags (no store/contract changes made):
- Replacements stay rejected until both target and superseded versions can be
  checked under one lock. The current store CAS checks only the target name.
- Store status transitions do not bump content versions. The controller rechecks
  status before writing, but atomic status-plus-version guards need store support
  before lifecycle operations can run concurrently with runner admission.
- Before live wiring, explicit forget must also scrub curator snapshots/audit.
  The current store erase contract does not know about `.curator` payloads.
- Runner/activity wiring, local source resolution, UI and forget integration
  remain deferred. No downloads, hosted calls or runner execution are included.

The frozen adapter advertises only `controller` and runs five applicable checks;
other stream capabilities remain pending. Focused tests use the real store in
temporary directories and exercise policy persistence, authentication, witnessed
checks, conflicts, history, undo and interrupted admission.
