# Index panel redesign: build plan (T-119)

> **Partly superseded on 2026-12-31.** The icon strip and the "Settled" list below
> were replaced by one row of places (Files, Changes, Artifacts, More) and lists
> that all fold, with "Archived" for finished chats. The current rules are in
> `docs/design-system/README.md`, section 5 ("Index Panel Lists" and "Left Rail").
> The reuse rule below still holds.

Approved mockup: `docs/architecture/index-panel/mockup.html` (approved 2026-12-19).
Starts after **T-118 (Artifacts Phase 1)** is merged, because the folder strip
and the rail ◆ use the Artifacts tool that T-118 adds.

## The rule: reuse, don't rebuild

The user's own rule for this work. Only the index panel's rows change, and one
rail button is added. Everything these rows open already exists and stays as it is:

| Opens | Reused as is |
|---|---|
| Files (inline) | `FilesContent` (`src/components/RightPanel/FilesContent`) |
| Changes (inline) | `ChangedFiles` in `ChatList.tsx`, `useFolderChanges` for +/− |
| Actions (inline) | the existing Actions list and `runFolderScript` |
| History, Memory (pane) | `openFolderTool({kind, path})` → `FolderToolView` |
| Artifacts (pane) | the `artifacts` folder tool that T-118 adds through the same `openFolderTool` / `FolderToolView` path |
| Rail destinations | the `destinations` array in `LeftRail.tsx` |

Not allowed: a new pane or page system, a new route for any tool, any redesign
of Memory, History, Files or Changes, or new IPC. This work is renderer-only
and needs no new `window.tacit` capability.

## Parts

Each part is its own commit. Model logic goes in pure files with tests in
`tests/` (next to `chat-list-model.test.ts` and `folder-pin-model.test.ts`).
Strings go in `src/i18n/en.ts` and `zh.ts`.

### A. Chat rows: status and a second line
Files: `src/toolbar/chatListModel.ts`, `ChatList.tsx` (`renderLiveRow`, `NavRow`).

- Status mark at the left, by `CanvasTerminalItem.state`:
  - `attention`: amber.
  - `active`: spinner.
  - `done`: check.
  - Unread: blue. Unread means it finished after you last opened it, judged by `activityAt` against a last-opened stamp.
- Line 1: the title (unchanged naming), plus the time from `activityAt`.
- Line 2, one short line, using only what is already known:
  - **Needs you:** the front ask's text. Use the asks data `useDockAsks` already gathers, read once for the whole list rather than once per row (add a list-level selector if it is needed).
  - **Working:** the working word (`workingWord` in `chat/workingModel.ts`, with the existing `tc-working-shimmer`), `currentTool`, and the task part and worktree when the chat owns a task.
  - **Done:** a Done pill and the task's title or finish summary when one exists. Otherwise no second line.
- Order: needs you, then working, then done or idle (`orderLive` already does this). Starred chats stay pinned on top (`partitionStarredLive`).

### B. Settled
- New pure model `chatSettleModel.ts`: a settled set per workdesk saved in localStorage, the same way as `folderPinModel.ts`.
  - **Settle:** a hover button on a done or idle row, plus a context-menu item. It records `{id, settledAt}`.
  - **Auto-settle:** a done or idle chat is settled after N idle days (default 3), judged by `activityAt`.
  - **Wake:** a chat comes back on its own as soon as its `activityAt` is after `settledAt` or its state turns `attention` or `active`.
- Each folder gets one "Settled · n" row, folded by default. It holds settled live chats and past sessions, and replaces today's "Earlier (n)" link. Opening a row works exactly as it does today (`openListedLiveChat` / `openListedPastSession`).

### C. Folder tool strip
Files: `ChatList.tsx` `FolderTools`.

- The six rows become one row of icons: Files, Changes (+/−), Actions, History, Memory, ◆ Artifacts.
  - Files, Changes and Actions open the **same inline content as today**, in a drawer under the strip with a small header naming the tool. One is open at a time; clicking it again closes it. The existing `section` / `onSection` state drives this.
  - History, Memory and ◆ call `openFolderTool` exactly as today's rows do, so they open in the pane, or as a tab in grid mode.
- The folder-level Artifacts row that T-118 adds moves into the strip here.
- A strip/rows setting, saved like pinned folders. Rows mode is today's layout, kept for anyone who wants it.

### D. Rail ◆ Artifacts
- This comes from T-118: a rail destination after Memory that opens the all-folders Artifacts tool through `openFolderTool`, the same way Memory does.
- Here: check that it sits and looks as it does in the mockup (gold ◆, tooltip "Artifacts · all folders"). Add nothing new.

### E. Notes: pinned, stacks, recent, settled
Files: the Notes section of `ChatList.tsx`. New pure model `navNotesModel.ts`.

- **Pinned** notes go on top. Pins are saved per workdesk in localStorage.
- **Stacks:** notes inside the same board section (`BoardBase.parent` → `BoardSection.title`) show as one folded row, "<section title> · n notes". This uses the board's own grouping; it does not guess from titles.
- **Recent:** show the 5 most recently touched. Notes have no timestamps today, so keep a renderer-side `touchedAt` map, updated when a note is added, edited or opened. Do not change the board schema for this.
- **Settled:** the rest go under "Show all n / Settled · n". A note can be settled by hand from its hover or context menu.
- Open and Show on canvas stay as they are (`openNote`, `focusCanvasNode`).

### F. Quiet folders and worktrees
- A folded folder shows its status dot and a count of live chats (`folderDot`, already there).
- Worktrees with no live chat and no changes fold into one row, "n idle worktrees" (inside `Worktrees`).

## Checks for each part
- `npm test` (run without piping) for the new model tests: settle, auto-settle, wake, note ordering, and stacks.
- Typecheck.
- Run the dev app and compare against the mockup. Then leave the dev app running, as the user prefers.

## Open points (decide during the build, or ask)
- The auto-settle default: 3 days.
- Whether the Done second line shows the task's finish summary or only its title. It depends on what the task store holds for a chat.
