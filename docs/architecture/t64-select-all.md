# T-64: browser Select All routing

Scope: only the grid/browser Cmd+A issue. Memory, History and composer tray
layout are separate parts of T-64.

## Root cause and fix

The Edit menu's CmdOrCtrl+A accelerator always sent `menu:select-all` to the
outer renderer. Its `performContextualSelectAll` handles inputs, contenteditable
elements and xterm helpers, but ignores the `<webview>` that is active when a
browser page has focus. The page therefore received no selection command.
The regression test reproduces that ignored host path.

Both the menu action and the host's before-input handler now use `routeSelectAll`.
It sends native `selectAll()` to the focused webview owned by this window, and
keeps the contextual renderer path for host focus. Focus in another window or
DevTools is ignored instead of selecting a stale terminal or host input.
No browser-ID or last-focused-card fallback is used.

## Verification

- `pnpm exec tsx --test tests/select-all-routing.test.ts tests/shortcut-behavior.test.ts tests/terminal-runtime-store.test.ts tests/browser-input.test.ts`: 71 passed.
- `pnpm typecheck:electron`: passed.
- `git diff --check`: passed.
- Routing regression tests are included in the default `pnpm test` list.

`node tests/select-all-e2e/run.mjs` is an isolated Electron fixture using the
production menu, routing and contextual selection helper. It checks host
address/composer fields, contenteditable and terminal routing, plus browser
page text, input and iframe input selection through menu and primary+A. It
uses its own temporary user data and no Tacit backend. Terminal selection in
the fixture uses a callback; actual xterm buffer selection is covered by the
focused runtime test above.

Live fixture status: pending explicit manager clearance to launch Electron.
It has not yet been run; no full-app grid/browser claim or screenshot evidence
is made here. The installed app and user's dev app on 9339 were not touched.
