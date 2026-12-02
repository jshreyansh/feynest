# Confirm-only controller (T-44, first part)

`electron/memory-curator.ts` accepts Contract 5 output as unknown data and
Contract 4 episodes from a trusted assembler. Episodes must not come from the
runner: membership in their evidence lists is the resolution boundary for this
part. Live source lookups belong to episode lifecycle wiring.

`propose` returns one batch. It never writes notes. `approve` and `reject` are
trusted review methods, not runner tools. Approval revalidates the saved snapshot
and uses store v2's expected-version check. The runner label is provenance only;
no runner-supplied identity, status, executable action or arbitrary fields survive
validation. Decisions and preferences must quote cited correction/decision text
exactly. A conservative lexical guard rejects standing permission claims;
confirm mode still requires human review of all other prose. No learned note
is an authorization capability.

Tainted items have an explicit review reason and require `taintedReviewed` at
approval. Their stored note retains taint. Approval and edits use the store's
history and evidence ledger. Rejection changes only the in-memory review item;
no existing note is modified.

Remaining parts: durable batches, rejection ledger, restart recovery, undo,
graduation, runner/episode wiring and UI. This class is not yet a persisted review
service. Caller changes to returned batches cannot mutate internal review data.

Manager contract flag: replacements are rejected by this controller until review
can compare both the proposal target version and the superseded note's version
under the same scope lock. Store v2 currently CAS-checks only the target name.
No store or frozen contract changes were made. This conservatively withholds
replacements rather than supersede a concurrently changed decision.

The frozen adapter advertises only `controller`. It runs five applicable checks;
other stream capabilities stay pending. Focused persistence tests exercise the
real store separately. No model or hosted service is involved.
