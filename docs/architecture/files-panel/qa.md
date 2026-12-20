# Files panel verification — T-123, try 2

Verified 20 December 2026 on `feat/index-panel-notes`.

## Changes made during verification

- List alone renders the left folder disclosure chevron; Columns retains its right drill-in chevron.
- Grid cards anchor git status badges at their top-right corner and show a subtle video play badge.
- Escape cancels an inline edit, then clears search, then dismisses a List/Grid preview, then allows CanvasPage to close the pane.
- Preview content can shrink with the pane height; reused media viewers contain images/video and code/Markdown retain their own scrolling.
- Stabilized the existing SHR-96 terminal drag test with a controlled timer clock after two full-suite runs reproduced its `31 !== 30` fit-count failure. Assertions remain unchanged; terminal application code was not changed.

## Automated checks

- `pnpm typecheck`: passed, unpiped.
- `pnpm typecheck:electron`: passed, unpiped.
- `pnpm test:bounded`: passed unpiped, exit 0; 2,991 tests, 2,956 passed, zero failures, 35 TODO, zero skipped/cancelled (260.7 seconds). The two earlier runs failed only the SHR-96 test described above; this final run includes its controlled-clock correction.
- Focused listing, Files model, folder routing and thumbnail IPC tests: 19 passed.
- Terminal runtime test file after the timer change: 34 passed.
- `git diff --check`: passed.
- Renderer boundary search: no Electron/Node imports in `src/`. Thumbnail IPC validates the main window and main frame before doing work; realpath containment, invalid input, symlink escapes, size limits, cache eviction and native fallback are covered by tests.

The sandbox initially blocked tsx's IPC socket. Test runs subsequently used approved elevated execution, still unpiped.

## Live verification

Ran the checkout's isolated development app with CDP port 9225, Vite port 5183, child-process HOME `/private/tmp/feynest-t123/home`, and user data `/private/tmp/feynest-t123/userdata`. The production app and real user data were not used for testing. The dev app remains running for hand testing.

Playwright drove the real Electron window using a throwaway git repository with nested folders, long code/Markdown, PNG, SVG, WebM, WAV, PDF, hidden and ignored files, and a modified tracked file.

Passed interactions:

- Folder Files strip button opens the wide `Files · files-fixture` Canvas pane and the Grid workdesk tab. Only one Files button exists; Changes and Actions still open inline drawers. Source inspection confirms the Artifacts count attribute remains intact and no folder-row toggle was added.
- List folder expansion, three-level Miller Columns, Grid thumbnails and video badge; all views inspected in dark and light themes.
- Single-click preview in all views, List/Grid preview close button, Escape precedence, image containment, direct SVG loading, internal Markdown/code scrolling, real video/audio playback, visible PDF content and metadata/actions.
- Back/forward, breadcrumbs, search, Changed-only, hidden toggle, sorting controls, and view/hidden preference persistence across reload.
- New file/folder and context-menu rename change disk. Delete confirmation opens and cancels without deleting. Actual irreversible deletion was not executed.
- Copy path matches the clipboard; Show on canvas creates a real file tile; Reveal in Finder invokes the existing API.
- Double-click opens the Canvas file drawer. Open, Enter and double-click create separate file tabs in Grid workdesk mode.
- A final six-view/theme sweep, including Grid Escape dismissal, produced zero console/page errors without PDF or reload. Resizing to 1100 × 650 keeps the pane inside the viewport and the image contained with actions visible.

## Remaining console limitations

The strict zero-console-errors acceptance condition is **not met**:

- Reload logs the existing `index.html` CSP warning: `frame-ancestors` is ignored in a meta element.
- PDF frames render correctly but log `Electron sandboxed_renderer.bundle.js script failed to run` and a null-iterable `invokeSync` error in Electron's sandbox bundle. The same errors were reproduced by opening the PDF through the existing `FileEditorDrawer`, independently of the Files panel. No sandbox/security settings were relaxed.

Other exercised Files interactions produced no console/page errors. A separate diagnostic QA attempt used an incorrect dynamic module path and produced a harness-only 404; the path was corrected before the successful action verification.

## Local evidence

QA driver: `/private/tmp/t123-ui.mjs`; fixtures and isolated app data: `/private/tmp/feynest-t123/`.

- Dark List/Columns/Grid: `/private/tmp/t123-dark-list.png`, `/private/tmp/t123-dark-columns.png`, `/private/tmp/t123-dark-grid.png`.
- Light List/Columns/Grid: `/private/tmp/t123-light-list.png`, `/private/tmp/t123-light-columns.png`, `/private/tmp/t123-light-grid.png`.
- Nested Columns: `/private/tmp/t123-light-columns-deep.png`.
- Grid workdesk: `/private/tmp/t123-light-grid-workdesk.png`.
- PDF in existing drawer: `/private/tmp/t123-pdf-existing-drawer.png`.
- Final hand-test state: `/private/tmp/t123-final.png`.
- Final theme/view sweep: `/private/tmp/t123-final-{dark,light}-{list,columns,grid}.png`; short viewport: `/private/tmp/t123-short-preview.png`.

No merge, push, version change or modification of `/Applications/Feynest.app` was performed.

## Pre-release review fixes — T-124

- Folder listings load one folder at a time, and only the newest load for a folder is kept. An app-wide `fs:dir-changed` now reloads only that folder, and only if it's on screen (before, any watcher event anywhere refetched every visible folder).
- Watches follow the folders on screen one by one, so expanding a folder no longer drops and restarts every other watch. A watch that failed to start is never released (main counts users per folder). Refresh retries failed watches.
- List view lists and watches only expanded folders that are actually visible (`openFolders`): a collapsed parent's children, and folders deleted on disk or through the panel, are dropped. Before, those showed a stale "gone" watch-error banner.
- The ignored badge uses `listIgnoredFiles(root, { collapsed: true })`, which returns ignored folders by name only. On a large repo that is about 40 paths instead of about 46,000. The handler now checks the sender and the path.
- `fs:rename` refuses to replace an existing file (rename(2) overwrote it silently). A case-only rename of the same file is still allowed.
- Dropping files where they already are (their own folder, onto themselves, or into their own subfolder) is ignored and no longer reports "Already exists" (`withoutDropNoOps`).
- The Columns view scrolls only its own browser, not the pane's ancestors (`scrollIntoView` could move them). The footer now says "1 item".
- Live-checked in an isolated dev app (mock keychain, throwaway HOME): ignored badge, live add and remove in an expanded folder, an expanded folder deleted on disk, a self-drop, rename onto an existing name, case-only rename, and Columns scroll. Zero console errors. Unpiped typecheck, typecheck:electron and test:bounded passed: 2,993 tests, 2,958 passed, 0 failed, 35 TODO.
