# Activity inside Memory

> **T-66 (4 December 2026) replaces the navigation below.** The person approved `ux/history-v2.html` rev 4 (commit 8c8dbdf0). See “Places, Notes and History” first; the older paragraphs about recording, forgetting and provenance still hold.

## Places, Notes and History (T-66)

The left list holds places only, in this order: You, the workdesk, then a Folders section. Each folder opens inline to its linked worktrees. A folder’s main checkout has no layer of its own, so its work belongs to the folder and shows a “main checkout” chip, not a worktree row. Each row shows:

- its live note count;
- an amber pill for what waits for the person (a dot on worktrees);
- logos of agents busy there now.

Checks mark the layers an agent in the picked place starts with, and a “What an agent gets” line sums them. The one highlighted row is always the place on the right. There is no History row, no folder or branch dropdown and no layer-card picker. Below 760 px the list becomes a sheet under a bar naming the place.

Every place page has a header reading “place · view” and a Notes | History tab bar. The chosen tab stays when you pick another place; Notes is the default.

- **Notes** shows the place’s lead line, what an agent gets, its notes, and for a folder its worktrees. It ends with “Recent work here” (latest three) and “See all in History →”.
- **History** opens with a one-line scope statement and an honest empty state:
  - **Workdesk:** all work. Cards carry a folder › worktree chip that picks that place. The Recording/Pause control lives only here.
  - **Folder:** work across its worktrees. Worktree chips with counts filter it.
  - **Worktree:** this branch only, with a link to the folder’s History.
  - **You:** work on any workdesk that saved or suggested a note about you, or where you corrected an agent.

Cards show the agents’ logos, the last steps with Activity’s glyphs and sentences, a status pill, a “Memory learned” chip and how long the work took. The reader shows who was involved, what Memory made of it, and the full step timeline; Escape closes it and returns focus to the card.

Search covers everything by default, grouped by place with the picked folder first. “Only search here” puts a removable place chip inside the field; × or Backspace in an empty field removes it. There is no segmented scope switch. No element uses a left-side colour stripe.

### What the record supports, and what is left out

`HistoryItem` gained `place`, `status`, `participants`, `steps` (latest few plus total), `learnedScopes`, `corrections` and `workdesk`, all derived from the task store, the capture record, episodes and curator batches. `history.you()` lists work across workdesks. Everything reaches the renderer through `window.feynest.history`.

Left out, because nothing records them truthfully:

- files changed and lines added/removed;
- checks passed per session (the episode checks belong to the curator, not the card);
- per-person roles beyond what is recorded (asked, took part, number of steps, recorded it);
- a separate “Failed” reason: the filter uses only a failed or usage-limited latest task try.

Where a run has no recorded place, its card is placed by the first participating terminal still open on the workdesk; otherwise it shows only in the workdesk History.

### Verification (T-66)

`eval/memory/compounding/prove/history-check.mjs <run> flows` drives the isolated `panel.mjs` fixture, which has its own HOME. It adds one synthetic task in the `export-fix` worktree through `window.feynest.tasks`. After every step it asserts the header (“place · view”), the selected tab, the single highlighted row and the number of History cards. The expected counts come from `window.feynest.history`, not from the panel’s code.

On 4 December 2026 every flow passed, with zero renderer errors and zero console errors:

- The left list holds only You, Workdesk, harbor-notes and export-fix; it has no dropdowns.
- **a:** Workdesk Notes → History (4) → folder (4) → worktree (1) → Workdesk (4) → Notes.
- **b:** On the folder, the export-fix chip shows 1, main checkout shows 3, and All shows 4.
- **c:** “See all in History” from the worktree’s Notes.
- **d:** You → History (2), with the tab kept across switches.
- **e:** A card’s worktree chip, then a card’s folder chip.
- **f:** Search everywhere; “Only here” on the worktree adds the chip; × removes it; Backspace in an empty field removes it.
- No element in the panel has a left-only border.
- The T-63 flows still pass in the workdesk History:
  - Pause, Resume and the recording disclosure;
  - a live new task, the task page, and the source link with its exact citation;
  - Forget, cancelled and then confirmed;
  - the narrow reader: focus moves to it, and Escape returns focus to the card;
  - the small places sheet.

The run also caught an older bug: two siblings on the task page shared a React key (`src/tasks/TaskPage.tsx`). That is fixed.

Screenshots: `ux/proof/t66-*.png` (wide workdesk notes and history, folder history in light, search with a place chip, the reader in dark, the small sheet). The full set is in the run’s `history/` directory.

`verify-v1.mjs` (T-64) now uses the places list and tabs. All ten of its stages were run again for T-66; see `verify-v1.md`.

## Earlier navigation (T-63)

The person approved `ux/history.html` on 3 December 2026 with “Build this direction”. History now sits beneath the four note layers in Memory. The Activity rail destination is removed; existing Activity links and restored tabs open Memory history.

History distinguishes recorded work from saved memory. Rows show actual saved notes and waiting suggestions through explicit provenance. A successful empty curator result is recorded as reviewed; absence of proposals alone does not mean the work was reviewed. Missing evidence stays visible.

Selecting past work opens its timeline and related notes. A note’s source task opens History, with its cited record highlighted when that reference is available. The task page uses the same timeline, while messages keep their sender, delivery state and attachments in that timeline. Raw record details sit behind Show details.

The panel follows the active workdesk after a switch, and stale data requests cannot replace its current notes or reviews. Search, scope selection, record controls, the narrow reader and confirmation dialogs are keyboard reachable.

## Recording and forgetting

Pause and Resume control actual capture for the workdesk; they do not just end a recording group. The curator respects paused and forgotten evidence, including a run already in flight. The CLI may still keep its own native transcript.

Forget asks for confirmation. It removes Feynest’s recorded evidence and derivative proposals and blocks reimport after restart. Already approved notes remain. The CLI’s own transcript is left alone. If multiple contexts share one retained Feynest transcript copy, forgetting removes the copy whole, so another context may show an evidence gap. A currently active recording must end first; missing end events from historical interrupted recordings do not alone make them active.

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
