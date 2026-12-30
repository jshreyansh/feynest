# Agents in browsers

How agents act in Feynest's browsers, and the plan to bring it on par with the
best current tools (Playwright MCP, Chrome DevTools MCP, Claude in Chrome,
browser-use, Stagehand). The full plan, written by Claude and Codex
separately and merged, is the "Agents in browsers" page shared on 2026-11-26.

## What is true now (after Stages 1–3 and the core of 4)

- **Who is asking.** Each terminal Feynest starts gets its own credential
  (`FEYNEST_TERMINAL_TOKEN`, `electron/terminal-credentials.ts`), worked out from
  a secret made at launch; nothing is stored. The tool server sends it with
  every call (`X-Feynest-Terminal`, `X-Feynest-Terminal-Token`). The browser
  action route believes only a terminal that proved who it is, and only as
  itself: no credential is a 401 (`unverified_terminal`), naming another
  terminal is a 403 (`caller_mismatch`). There is no "system" caller for
  browser actions any more; before, a call naming no terminal skipped the wire
  check.
- **Where the credential goes.** Into the terminal's environment and its tool
  server's launch settings: a per-terminal temporary file for Claude Code and
  Gemini, `OPENCODE_CONFIG_CONTENT` for OpenCode, and for Codex its own
  environment, forwarded to the tool server through `env_vars`.
  Never into the settings file every Antigravity terminal shares
  (`~/.gemini/antigravity-cli/mcp_config.json`); agy passes its own
  environment to the tool server. A terminal never inherits another's
  credential (`FEYNEST_RUNTIME_ENV_BLOCKLIST`).
- **Only main makes credentials.** An agent started by typing its name in a
  Feynest shell passes on the shell's own (`cli/agent-shims/run.ts`). Codex gets
  it through `env_vars` from its own environment, never as an argument, since
  arguments are visible to other processes and copied into telemetry. Telemetry
  masks secrets in process command lines, and the secret masker knows the
  credential's name. The `feynest` command sends the credential too.
- **Moving a tile is open; sending it somewhere isn't.** `PUT /browser/:id`
  takes only `x`, `y`, `w`, `h` and `url`. A `url` is a navigation, checked like
  any browser action, and now really loads in an open tile. A tile's profile
  is never changed through the API: it's the person's choice.
- **The wire is the permission**, checked in main on every action: a terminal
  reaches only the browser it's wired to, along the wire's direction; a
  read-only wire allows `read` only.
- **Actions run in main** (`electron/browser-service.ts`). Main asks the
  window one question per action (`__tcApi.browserActionContext`): does the
  tile exist, what backend, which guest page, may agents act on its profile
  now. Main then checks the page is a `webview` guest of Feynest's own window
  and does the action on its webContents, or sends a connected tab's action to
  the broker. Nothing an agent asks for runs in the window.
- **The person's own Send on a wire** goes the same way (`browser:drive`,
  sender-checked), recorded as `user`.
- **Every action is recorded** (`browser_action`, with the actor).

### Seeing the page (Stage 2)

- **One outline of the page** (`browser_snapshot`): roles, names, values and
  states, with a handle for each thing an agent can use (`e12`; `f1e3` inside
  frame `f1`). It reaches into open shadow roots and into frames from other
  sites, each frame under its `<iframe>` line. A frame from another site isn't
  in its parent's frame tree; its parent comes with its target
  (`parentFrameId`). Handles are kept in the page (a `WeakMap`), not on the
  elements, and go on numbering across documents and frames: a handle from a
  page that's gone never names something on the new one. Password fields are
  marked and their values never read.
- **Text as a person reads it.** A block of text is one line with the words
  of the links, bold, code and so on inside it ("the free encyclopedia that
  anyone can edit."), its links listed again under it to click. Any element
  holding text counts (a `<label>` naming a to-do item, a `<header>`), down to
  one letter or digit; lone punctuation doesn't. A button's or a field's name
  isn't repeated in the text around it, nor a field's `<label>`. Something
  marked `draggable` is a `draggable` line; text with a pointing-hand cursor
  is marked `clickable`. "What changed" ignores lines that only scrolled into
  or out of view.
- `browser_find` finds lines by words; `browser_read` reads the page's text a
  page at a time; `browser_screenshot` returns a picture (JPEG, scaled) whose
  points can be clicked.
- Screenshots are taken as drawn, with no clip: Chromium takes a clip as a
  stand-in viewport and waits for the page to draw at it, and Excel never did,
  so that capture and every later one timed out. The PNG comes at the screen's
  density and see-through where the page has no background; main puts it on
  white (as the tile shows it) and scales it to the page's size as a JPEG.
- Everything from the page is marked as the page's words, not instructions
  (`feynest-bridge/src/mcp-server.ts`).
- The page script (`shared/browser-page-script.ts`) runs in its own isolated
  world in each frame, so a page can't see or change it.

### Acting like a person (Stage 3)

- **Real input, from main** (`electron/browser-driver.ts`), through CDP on the
  tile's `webContents.debugger`: mouse events, key presses with their text one
  character at a time (what Excel's grid takes), key chords naming macOS's
  editing command (`Meta+A` is `selectAll`), and paste through the clipboard,
  which is put back afterwards (text, rich text, a picture). One paste at a
  time across all tiles, since the clipboard is the whole computer's. A key
  chord that would paste the person's own clipboard (`Cmd+V`, `Ctrl+V`,
  `Shift+Insert`) is refused; agents paste only their own text.
- **Focus into frames from other sites**: after a click on something in one,
  keys wait until that frame has the keyboard (Chromium hands it over a moment
  later).
- **Keys only reach a page that has the keyboard**: a key the page doesn't
  take goes back to Feynest's window, to whatever has the keyboard there. An
  Escape sent while the person was typing in an agent's terminal stopped that
  agent. Before each key press (and before inserted text) the driver asks the
  window whether its focused element is this tile; if not, nothing is sent and
  the agent is told to click in the page first. The page's own focus can't
  tell (it says "no" whenever the window is covered), nor can its webContents'
  (it says "yes" whenever the window is in front). A key release is held back
  too once the keyboard has gone, and a window that doesn't answer within 1 s
  counts as no. Left open: the few milliseconds between the check and the key;
  Electron sends the page's unused keys on without passing them through the
  window's `before-input-event`, so there's nowhere to catch one later.
- **`browser_act`**: up to 20 steps (click, fill, type, press, select, check,
  hover, drag, scroll, upload, paste, wait), checked before any runs; the first
  that fails stops the rest and says why. It answers with what changed in the
  outline.
- **Before a click**: the element is scrolled into view and waited on until it
  stops moving; each `<iframe>` around it is scrolled into view in its own page;
  and the point is checked to reach it, in its own frame and through every
  frame around it. Something covering it (a cookie banner) is named, not
  clicked through.
- **Refused plainly**: text into a password field, however it got the
  keyboard (a click and then typing, a character key, a paste): checked on the
  focused element in whichever frame has focus, through shadow roots;
  `fill` on something that isn't a text field (it says to click and type, for
  a grid or canvas); uploading a file that isn't in the workdesk's folders.
- **Dialogs**: an alert or confirm doesn't hang the step that opened it; it's
  reported, everything but `browser_dialog` is refused while it's open, and
  `browser_dialog` accepts or dismisses it. A `prompt()` never opens:
  Electron doesn't have one, and the page gets an error (for the person too).
- **Downloads and new windows** (`electron/browser-page-events.ts`): main
  notes each file a tile's page downloads (saved to the Downloads folder as
  before; see `browser-downloads.ts`) and each window it opens (a tile, a
  sign-in window, or the person's own browser). `browser_act` lists what its
  steps caused, waiting up to 15 s for a download to finish; one that starts
  after the act returned is told in the agent's next act or snapshot, once.
  `{"do":"wait","download":true}` waits up to 2 minutes for one, and says where
  it was saved. The path goes to the agent, never into the record.
- `browser_eval` stays. No agent's own prompt asks about it: Feynest does, at
  the tile's level (below).

### Several agents, several browsers (Stage 4 core)

- **Which browser**: every browser tool takes `browser` (an id, or words from
  its title or address); the default is the newest wire. `browser_list` shows
  the terminal's browsers. A pop-up opens as its own tile, wired like the tile
  that opened it. Spawning a browser adds a wire; it doesn't drop the others.
- **One agent changes a page at a time**: a lease, held until 30 s after its
  last change. Another agent's change is refused with who holds it; reading is
  never refused. An action waiting behind another is checked again when its
  turn comes (Stop, the profile's permission, the lease).
- **The person wins**: their own click or key press in the tile keeps agents
  off until 15 s after the last one, whether or not an agent was on the page
  (the bar says so only when one is). A press the page reports is the agent's
  only if the driver sent the same one in the last 2 s: a click at the same
  spot (the page reports it times its zoom) or the same key. Everything else
  is the person's, so an agent click the page never reported can't hide theirs. Stop on the tile's bar keeps agents off until Resume (or 120 s)
  and stops one mid-way: Stop, the person's hands and another agent's lease are
  checked before every input event. The person's own Send still works. The bar
  shows which agent is driving.
- **Kept drawing while driven**: a tile off screen or behind grid view is
  placed where it still draws, nearly transparent and behind everything, for
  10 s after the last action ends (`data-awake`,
  `src/browser/browserDriving.ts`); background throttling is off for the
  window and the tile meanwhile.
- **Covered by other windows**: Feynest starts with Chromium's
  `disable-backgrounding-occluded-windows`, so its window keeps drawing while
  other apps cover it. Without it, frames from other sites inside a tile
  (Excel Online's grid) stop drawing and drop input, and nothing per page can
  keep them going. Minimized still stops drawing.

### Asking before risky steps (T-8, from 2026-11-29)

How freely agents act in a tile is the person's choice
(`shared/browser-permission.ts`), checked in main on every change an agent
asks for (`electron/browser-service.ts` `guardFor`). The person's own Send on a
wire never asks.

- **Levels**: Look only, Ask for every step, Ask for big steps (the default)
  and Full access. Set for the workdesk, for one agent, and for one tile; when
  the agent's and the tile's are both set, the more guarded wins. Main asks
  the window for them on each action (`__tcApi.browserAgentLevels`); if the
  window doesn't answer, the default applies, never a freer level.
- **What asks**: at Look only and Ask for every step, every change (a batch
  of `browser_act` steps is asked about once, as a list). At Ask for big
  steps, a click or key that would send, submit, post, delete, publish or pay,
  and any page script (`browser_eval`), since a script can do anything a click
  can. At Full access, only the always-ask set: paying, password or security
  changes, deleting forever, creating accounts, sharing. Paying and passwords
  ask at every level, always (decided 2026-11-29).
- **One gate**: only main's guard (`guardFor`) asks about browser steps. The
  agents' own tool prompts (Claude's allowed tools, Codex's approval mode,
  Antigravity's settings, the ACP policy) know a tool's name but not the
  tile's level, so a browser tool listed there asks even at Full access, as
  `browser_eval` did until 2026-12-30. With no window open, an ACP chat's
  prompts still always ask.
- **What a script would do**: before a script that acts (clicks, submits,
  sends, fills) runs, main looks up the controls its quoted names find, or
  every control when it finds them another way, and reads its words
  (`scriptProbe`, `scriptRisk`). Paying or a password change through a script
  is asked about as that, not as a script: at every level, once only. It reads
  the script and doesn't contain it, so one written to hide what it does can
  get past.
- **Seeing what a step would do**: before a click, the page script tells what
  it lands on (the button, link or menu item around it, its name, whether it
  submits a form and that form's method and password fields); a screenshot-aimed
  click is looked up in the innermost frame the point reaches. Before Enter
  (or Cmd/Ctrl+Enter, or a newline typed into a one-line field or at the end of
  typed text), what has the keyboard: a one-line field in a form, and that
  form's button, or a message box's Send-like button nearby. Enter in a search
  (a form sent with GET) doesn't ask; in a form sent to the server it does.
  Names are matched in English and a few other languages; a shortcut hint like
  "(⌘Enter)" is ignored.
- **The ask**: the steps before it run; the agent's call waits up to 45 s (under
  Codex's 60 s tool limit) while the tile and Needs you show it with Allow once
  and Don't allow. Only that agent waits. Don't allow fails that step and skips
  the rest; Stop on the tile answers every ask there with no. Unanswered, the
  agent is told it's waiting; the ask stays, and the answer given later goes
  with the agent's next try of the same step (kept 10 minutes). Each answer is
  in the record (`browser_action`, action `ask`).
- **What will happen** (part 2): an ask shows what goes with the step and a
  picture. The page script gathers the fields around the button or the
  keyboard (its form, or the nearest wrapper with at most a dozen fields: a
  message window): each label and value, a message's recipients (chips that
  carry an address), ticked choices. Password fields and card numbers show as
  "•••", never their value. A page script's ask shows the script. For a click
  or a key, main takes a small screenshot (560 px wide) and marks where the
  click lands; making the preview may take 2.5 s, after which it asks without
  it. Made only when it really asks, not when a standing approval answers.
- **Answers that last** (part 2): Allow once, For this task (this agent, this
  site's host and this kind of step, until its terminal closes or 2 hours),
  Always on this site (any agent on the workdesk, this host and kind, until the
  person removes it), Don't allow. Main says on each ask which it offers
  (`answersFor`) and refuses any other: paying and password or security
  changes, asks for every change at Look only and Ask for every step, and pages
  that aren't web pages are once only. Main makes the approval on the answer and
  hands it to the window to keep (`__tcApi.keepBrowserApproval`,
  `src/browser/browserApprovals.ts`): site ones saved with the workdesk
  (`browserSiteApprovals`), task ones in memory only (gone when the terminal
  closes or Feynest restarts). The window gives them back with the levels before
  each action; main checks them before asking (`standingApproval`), only at Ask
  for big steps and Full access, and records which one it used (`approval:
  "task:<id>"` or `"site:<id>"`). An approval given during a batch covers the
  rest of that batch. The tile's level switch lists them all, this tile's site
  first, each with Remove.
- **Site rules** (part 3): the person sets a level for a site on the tile's
  level switch ("On docs.google.com"), saved with the workdesk
  (`browserSiteRules`, by host; a rule for a domain covers its subdomains, the
  longest wins). It takes the workdesk's level's place on that site and is a
  limit like the agent's and the tile's: the most guarded of the three applies,
  so a bank kept to Look only stays so on a Full access tile. Banks and payment
  sites (any host part with "bank", and well-known payment, brokerage and wallet
  services: `isMoneySite`) start Look only until the person sets a level for
  them. Under Full access a site's rule may stop deleting for good, new accounts
  and sharing asking there (decided 2026-11-29); paying and password or security
  changes always ask. The window sends every rule with the levels; main picks
  the one for each step's page (`siteRuleFor`), so a batch that goes from one
  site to another is judged at each.
- **A step that doesn't match the task** (part 3): main reads the person's words
  for the task the agent is on now (`TaskRunner.wordsOf`: title, body, the words
  it was sent back with, its part, Done when lines, what to leave alone) and
  checks each risky step against them (`taskConflict`, rules first; a model check
  may come later). A sentence that says not to do this kind of thing ("Never send
  a real email", "Nothing real gets sent or submitted", "不要发送"), anything about
  it in what to leave alone, or a task to draft that never says to send: the step
  asks at every level, the ask quotes the words it goes against, only once is
  offered, and no standing approval answers it. This is the defence when words on
  a page talk an agent into a step its task didn't ask for. It errs toward asking.

### Each tile's record of what agents did (T-8 part 4)

Every change an agent makes on a tile (a batch of `browser_act` steps, a click,
going to a page, back, forward, reload, a page script, a dialog) and every
answer the person gives to an ask goes into that tile's record
(`shared/browser-action-log.ts`, pictures by `electron/browser-action-log.ts`,
called from `drive()`). An entry has who, when, each step as the person reads
it, the address before and after, and how it ended (done, or failed with the
reason: not allowed, a password field, an error). Reads aren't in it, nor the
person's own Send on a wire. The tile's ⋯ menu opens it ("What agents did").

- **Pictures**: the page before and after, from the driver's screenshot
  (JPEG, 480 wide, never a clip), kept out of the ids agents aim clicks with.
  Only while the page is drawn: a hidden tile isn't woken for one. Each is
  given 1.5 s at most, and the picture after is taken once the agent already
  has its answer; the tile's next change waits for it, so the two don't mix.
  A picture never fails or holds up an action beyond that.
- **Kept small, in memory**: the last 50 entries of each tile, pictures on the
  newest 20, 40 tiles, about 24 MB of pictures in all (oldest dropped first).
  Gone when Feynest quits; Clear forgets a tile's record. The window reads it
  through `window.feynest.browser.actions` / `actionPicture` / `clearActions` /
  `onAction`.

## What Stage 0 showed

- Real input from main works: `webContents.debugger` (already attached for the
  Chrome identity) with `Target.setAutoAttach({flatten:true})` reaches frames
  from other sites; `Input.dispatchMouseEvent`, key events, and
  `Input.insertText` type into a canvas grid that ignores script-made events,
  and it saves.
- Excel Online needs each character as a key press (`keyDown` with `text`),
  not `insertText`. After the Name Box, click the cell before typing. Enter
  after a row of Tabs doesn't return to the row's first column.
- A tile off screen, or hidden behind grid view, drops input (about 4 s, no
  error) and can't be screenshotted, even with throttling off. Its element
  placed inside the window (nearly transparent, behind everything, not
  `pointer-events: none`) works. The driver must check visibility itself.
- Use a page's own auto-attached targets, never `Target.getTargets`, which
  lists every page in the app.

## On real sites (2026-11-27)

Driven step by step as an agent would, in a throwaway Feynest, with no sign-in:
Wikipedia (search, Enter, wait, read), GitHub issues (search box, results),
TodoMVC (add, double-click to rename, tick off), the TinyMCE editor in a
frame (type, select all, Bold), CodeMirror (typing code), Excalidraw (draw a
rectangle and write in it, aimed by screenshot), and the-internet.herokuapp.com
(HTML5 drag and drop, hovers, alert and confirm, Escape and Shift+Tab, a link
opening a new window, an upload chosen but not sent, downloads). All worked.
They showed the gaps fixed above: text inside links and labels missing from
the outline, draggable things not listed, downloads and new windows not told,
and scroll noise in "what changed".

Signed in, in the owner's own dev app (an agent terminal wired to their
tiles): Google Sheets (paste a table, a SUM, bold, sort through Data → Sort
range and its dialog), Gmail (read the inbox, open an email, write a reply
left as a draft), a Google Form they own (fill every kind of field; not
submitted), Excel Online (read a workbook through Office's cross-site frame;
File → New → Blank workbook opened as a tile and was told; paste, SUM,
drag-select, bold, aimed by screenshot), Notion (new page, title, heading, a
to-do list, tick one). All worked. Two gaps, fixed: Google Forms and Notion
tick a box a moment after the click, so `check` now waits up to a second
before saying it didn't change; a radio with no label of its own (Forms'
"Other:") is named by the words beside it. Once, Excel's new-workbook tile
stayed blank (its page never loaded) until the agent sent it to its address;
it didn't happen again.

## Stages

0. Spike: prove real input from main, Excel Online. Done.
1. Driver in main, caller identity, checks in main. Done.
2. See: page outline with handles across frames and shadow roots, find,
   paged reading, screenshots. Done.
3. Act like a person: `browser_act` with real clicks, typing, keys, paste,
   uploads, dialogs, waits. Done.
4. Many agents, many browsers, safety. Done: naming the browser, pop-ups as
   tiles, leases, the person wins, kept awake, passwords refused, page content
   marked as data, scripts asked about. Not yet: connected Chrome tabs at par
   with tiles (they still have read, navigate and click only), approval
   before sensitive steps is being built (T-8, above), redacting secrets in what the
   page shows.
5. Prove it against Playwright MCP and Chrome DevTools MCP on a fixed task set.

## Checking it end to end

`pnpm test:browser-e2e` (macOS) starts a throwaway Feynest from the checkout,
with its own home, data and ports, and a workdesk in a temp folder. It serves
the pages in `tests/browser-e2e/site/` (the grid from 127.0.0.1, the page from
localhost, so the grid is a frame from another site). Two shell terminals are
wired to one tile. Each agent is the built tool server run with its terminal's
own credential, which the shell writes into the run's temp folder. It checks,
against what the pages say happened: forms, a covered button, passwords,
dialogs, uploads, waits, editable text, shadow roots, the grid (all with the
window covered), a sentence with a link in it, dragging, a download (into
the run's own folder, never the person's), screenshot size and aimed clicks,
screenshots during actions, keys refused while the keyboard is in a terminal,
two agents, the person's click, Stop and Resume, a pop-up as a tile (and the
click saying so), and a tile off screen.
About 4 minutes; `--keep` keeps the temp folder.
