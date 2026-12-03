# Activity inside Memory

The person approved `ux/history.html` on 3 December 2026 with “Build this direction”. History now sits beneath the four note layers in Memory. The Activity rail destination is removed; existing Activity links and restored tabs open Memory history.

History distinguishes recorded work from saved memory. Rows show actual saved notes and waiting suggestions through explicit provenance. A successful empty curator result is recorded as reviewed; absence of proposals alone does not mean the work was reviewed. Missing evidence stays visible.

Selecting past work opens its timeline and related notes. A note’s source task opens History, with its cited record highlighted when that reference is available. The task page uses the same timeline, while messages keep their sender, delivery state and attachments in that timeline. Raw record details sit behind Show details.

The panel follows the active workdesk after a switch, and stale data requests cannot replace its current notes or reviews. Search, scope selection, record controls, the narrow reader and confirmation dialogs are keyboard reachable.

## Recording and forgetting

Pause and Resume control actual capture for the workdesk; they do not just end a recording group. The curator respects paused and forgotten evidence, including a run already in flight. The CLI may still keep its own native transcript.

Forget asks for confirmation. It removes Tacit’s recorded evidence and derivative proposals and blocks reimport after restart. Already approved notes remain. The CLI’s own transcript is left alone. If multiple contexts share one retained Tacit transcript copy, forgetting removes the copy whole, so another context may show an evidence gap. A currently active recording must end first; missing end events from historical interrupted recordings do not alone make them active.

The backend details and scoped synthetic checks are in `electron/history-service.ts`, `electron/history-policy.ts` and `tests/history-service.test.ts`.

## Verification

`eval/memory/compounding/prove/history-check.mjs` drives the existing isolated `panel.mjs` fixture, using its own HOME and user data. This is real app IPC with synthetic tasks and notes, not a live curator model evaluation.

Passed live flows:

- Pause, Resume and the recording disclosure.
- A new task and message appear without reopening History.
- The task’s actual words appear in the timeline.
- Open task and View source history link both directions.
- Cancel Forget preserves the source; confirming removes the synthetic source.
- A narrow reader opens and closes; small layouts retain independent content scrolling.

The initial flow run reported zero renderer errors. Screenshots from the isolated app are in `ux/proof/history-wide.png`, `history-task.png`, `history-narrow.png` and `history-small.png`. A fuller step sequence remains in the fixture run’s `history/` directory.

Focused model checks cover search across task number/title/agent, honest waiting/evidence filters and local calendar grouping across year boundaries. Backend checks cover pause persistence, scoped audiences, exact provenance, empty review results, forget/restart/reimport barriers and a representative long record.

Final integration/typecheck/suite results are recorded on task T-63 when complete. Engine r3’s previously accepted reworded-note limitation remains; this work does not retune or spend a blind evaluation set.
