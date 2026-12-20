# Finder-style Files panel: design & build plan (T-122)

Interactive mockup: `docs/architecture/files-panel/mockup.html` (dark + light, List / Columns / Grid views).

## Why
Opening a folder's Files tree inline inside the narrow index panel double-indents the tree and truncates even root filenames (`CLAU…md`, `pack…json`, `READM…md`), while expanding subfolders pushes active chats off-screen. Moving **Files** to a dedicated `FolderToolView` pane (`Files · <folder>`) gives files Finder-grade space while keeping the index panel calm and strip-only.

## Approved decisions (19 Dec 2026)
- **Entry point:** Opened **only** from a folder's Files icon in the strip-only folder tool bar. **No icon on the far-left rail.**
- **Placement:** Renders inside the existing `FolderToolView` pane beside the index panel (and as a tab in Grid mode), matching `Memory · <folder>`, `History · <folder>`, and `Artifacts`.
- **Views & consistent interactions (locked 19 Dec 2026):**
  1. **List** — expandable folders, git status badges, kind, size, modified date, sortable columns.
  2. **Columns** — Finder Miller columns (horizontal drill-down) + live right-hand preview column.
  3. **Grid** — folders + crisp icons & image/media thumbnails.
  - **Single-click** any file in **List, Columns, or Grid** opens/updates the right-hand **live preview pane** (dismissible via `×` in List & Grid): real playable video/audio, direct images/SVGs, scrollable code/markdown/PDF previews (reusing `src/files/FilePreview.tsx`), metadata, and **Open / Show on canvas / Reveal in Finder / Copy path**.
  - **Double-click / Enter / Open** opens the file exactly as any file opens today (`openFileInView`): as a separate **tab** in Grid mode, or the standard **`FileEditorDrawer` pane** (with **Show on canvas**) in Canvas mode.
- **Unchanged tools:** **Changes** and **Actions** stay inline in the folder strip for now; only **Files** moves to the pane. Folder tools stay permanently strip-only (`c60819a2`).

## Reuse, don't rebuild (platform-boundary audit)

| Capability | Existing code / `window.tacit` API | Gap (if any) |
|---|---|---|
| Pane / Grid tab routing | `FolderToolKind` in `src/actions/folderTools.ts`, `FolderToolView` & `folderToolTitle` in `src/components/FolderToolView.tsx`, `CanvasPage.tsx`, `WorkdeskTab.tsx` | Add `"files"` to `FolderToolKind`; switch Files strip icon from `inline: true` to `openFolderTool({ kind: "files", path })`. |
| Directory listing & watching | `window.tacit.fs.listDir`, `listAllFiles`, `listIgnoredFiles`, `watchDir`, `unwatchDir`, `onDirChanged` | `listDir` currently returns `{ name, isDirectory }`. Extend (or add narrow `fs.listDirEntries`) to include `size`, `mtimeMs`, and `isSymlink` via `lstat` in main so List/Columns/Grid display real size & modified time in one call. |
| Git status badges | `useGitStatus` (`window.tacit.git.status`) + `listIgnoredFiles` | Reuse as-is (`M`, `A`, `D`, `R`, `U`, `?`, ignored). |
| File actions | `openFileInView`, `showFileOnCanvasFromAnywhere`, `window.tacit.fs.{reveal, rename, move, delete, mkdir, createFile, copy}`, `useEditorItems` | Reuse as-is; keep context menu & confirm dialogs consistent with `FilesContent`. |
| Preview & thumbnails | `window.tacit.fs.readFile` (text + image data URLs, size-capped) | Add one narrow, scoped `window.tacit.fs.thumbnail(filePath)` IPC (using Electron `nativeImage.createThumbnailFromPath` / resized read, capped & LRU-cached in main) for fast Grid/Columns thumbnails on images & media without loading multi-MB raw files into React. |
| Persistent preferences | `localStorage` per workdesk/machine (like `folderPinModel.ts`, `chatSettleModel.ts`) | Store last view mode (`list` / `columns` / `grid`), sort field/order, and `showHidden` in a small pure model (`src/files/filesPanelModel.ts`). |

No new pane system, no far-left rail button, no Node/Electron leaks into React (`docs/architecture/platform-boundary.md`).

## Proposed build parts (after mockup approval)

- **Part A — Preload & pure model:** Add `size`/`mtimeMs` to `listDir` (scoped to workspace/valid dir) + narrow `fs.thumbnail` IPC with unit tests; add pure `src/files/filesPanelModel.ts` (sorting, filtering, breadcrumb path math, Miller column path slices, view-mode persistence) with unit tests in `tests/files-panel-model.test.ts`.
- **Part B — Routing & panel shell:** Add `"files"` to `FolderToolKind` / `FolderToolView` / `folderToolTitle`; switch the folder strip's Files icon in `src/toolbar/ChatList.tsx` to `openFolderTool({ kind: "files", path })` (removing the cramped inline `FilesContent` drawer while keeping `Changes` and `Actions` inline); build `src/files/FilesPanelView.tsx` with toolbar (Back/Forward, breadcrumbs, List/Columns/Grid switcher, search, Changed-only chip, Show hidden toggle, Sort, New file/folder) + footer bar.
- **Part C — Views & live preview:**
  - `FilesListView` (expandable folders, sortable Name/Kind/Size/Modified columns, git badges, context menu, drag/drop & rename).
  - `FilesColumnsView` (Finder Miller columns + live right-hand preview pane reusing `readFile` / thumbnail + Open in tab / Show on canvas / Reveal in Finder / Copy path).
  - `FilesGridView` (folder tiles + lazy thumbnail cards + quick actions).
- **Part D — Verification:** `pnpm typecheck`, `pnpm typecheck:electron`, `pnpm test:bounded` unpiped, plus dark/light live verification in the dev app.
