# T-64: browser Select All routing

Scope: only the grid/browser Cmd+A issue. Memory, History and composer tray
layout are separate parts of T-64.

## Root cause and fix

The Edit menu's CmdOrCtrl+A accelerator always sent `menu:select-all` to the
outer renderer. Its `performContextualSelectAll` handles inputs, contenteditable
elements and xterm helpers, but ignores the `<webview>` that is active when a
browser page has focus. The page therefore received no selection command.
The regression test reproduces that ignored host path.

The menu action now uses `routeSelectAll`. It sends native `selectAll()` to
the focused webview owned by this window, and keeps the contextual renderer
path for host focus. A guest before-input handler also consumes primary+A and
selects that guest directly; it does not depend on native menu accelerator
dispatch. The host before-input handler retains its original renderer IPC.
Focus in another window or DevTools is ignored instead of selecting a stale
terminal or host input. No browser-ID or last-focused-card fallback is used.

## Verification

- `pnpm exec tsx --test tests/select-all-routing.test.ts tests/shortcut-behavior.test.ts tests/terminal-runtime-store.test.ts tests/browser-input.test.ts`: 72 passed.
- `pnpm typecheck:electron`: passed.
- `git diff --check`: passed.
- Routing regression tests are included in the default `pnpm test` list.

`node tests/select-all-e2e/run.mjs` is an isolated Electron fixture using the
production menu, routing and contextual selection helper. It checks host
address/composer fields, contenteditable and terminal routing, plus browser
page text, input and iframe input selection through menu and primary+A. It
uses its own temporary user data and no Feynest backend. Terminal selection in
the fixture uses a callback; actual xterm buffer selection is covered by the
focused runtime test above.

Live fixture: passed on macOS / Electron 41.2.1, 3 December 2026, after user and
manager clearance. It exercises real Electron `sendInputEvent` before-input
events, native selection and the production menu click handler. It does not
synthesize an OS-level keyboard shortcut or test the full Feynest grid layout.
The initial fixture startup was corrected to avoid awaiting readiness at ESM
top level. The guest key path failed before the guest handler was added and
passed afterwards. The host callback check uses explicit native webContents
focus because CDP DOM clicks alone can leave native guest focus behind.

The passing run's artifacts are in
`/private/var/folders/s1/gwgb2kn57874yhlkc8q8qps80000gp/T/feynest-select-all-e2e-ciod1Q/`.
The inspected screenshot is preserved below. It shows selection inside the
guest's iframe input. The isolated fixture has closed. The installed app and
user's dev app on 9339 were not touched; no app was restarted or published.

![Native selection inside a browser iframe input](t64-select-all.png)
