# Memory v1 verification (T-64)

This checks the Memory panel (T-62, 4401903f) and History (T-63: 861771f4, 4ebee058 and a6d603be) end to end against the real engine, in an isolated app instance. The run was on 4 Dec 2026.

**Result: every check passed. No Memory or History product code needed a fix.**

## How it was run

- **Fixture:** `eval/memory/compounding/prove/panel.mjs` starts an isolated app with its own HOME and user data under `~/Library/Caches/feynest-cm-e2e/panel/verify-t64`. It does not touch the installed app, the dev app on 9339 or the main checkout.
- **Driver:** `eval/memory/compounding/prove/verify-v1.mjs <run> <stage>` connects over CDP. For each stage it writes `<run>/verify/<stage>.json` (what passed, plus any renderer errors) and screenshots. The script refuses to run on a path that isn't under `~/Library/Caches`.
- **Restart stages:** `paused-after-restart` and `forgotten-after-restart` ran after the fixture was stopped and started again on the same run.
- **History flows:** T-63's own `history-check.mjs <run> flows` was rerun on its own. Result: 13 checks passed, 0 errors.
- **Search and briefs:** checked through the same HTTP API that agents use:
  - `GET /terminal/<id>/memory?q=` backs `query_memory`.
  - `POST /terminal/<id>/recall` backs `recall`.
  - `memory.launchBrief(terminalId)` returns the brief a new agent was actually given.

To rerun, start the fixture, then run these stages in order:

1. `engine`
2. `fade`
3. `pause`
4. Restart the fixture, then `paused-after-restart`.
5. `resume`
6. `history`
7. `forget-run`
8. Restart the fixture, then `forgotten-after-restart`.
9. `workdesk`
10. `visual`

## Rerun after T-66 (4 Dec 2026)

After the T-66 places/tabs redesign, all ten stages were run again in a fresh fixture (`panel/verify-t66`), restarting the fixture twice as listed above. **Every stage passed:**

| Stage | Checks passed |
|---|---|
| engine | 6 |
| fade | 1 |
| pause | 1 |
| paused-after-restart | 1 |
| resume | 1 |
| history | 4 |
| forget-run | 3 |
| forgotten-after-restart | 1 |
| workdesk | 3 |
| visual | 1 |

The script changed, not the app:

- Layers and History are now picked through the places list (`.mp-npick[data-place]`) and the Notes | History tabs.
- Below 760 px, a place is picked by opening the places sheet first.
- A card is opened by its title, because the centre of a card can land on its place chip.
- The visual stage's History shots used to swallow a failed click and capture Notes instead. They now open History.

Notes on the rerun:

- The first forget-run attempt stopped on the old selector. It left a "Quokka" session behind, which made the next attempt fail its "nothing left" check. That leftover was forgotten through `window.feynest.history.forget`, and the stage then passed cleanly.
- The visual stage logged two 403s for Geist fonts. The same 403s showed up in T-64 (see Limits). This worktree's `node_modules` links into the main checkout, and Vite refuses to serve files from outside its root. No Memory request failed.

## Results

### 1. Notes reach search and new agents (`engine`)

**Approved suggestion**
- While "Ask before pushing a release tag" was still waiting, neither `query_memory` nor `recall` served it.
- After Save to Workdesk, it came first in `query_memory`. `recall` returned it first, marked "ranked by the feynest-hybrid memory engine".

**Note added in the panel**
- "Demo builds go to the harbor demo bucket" came first in both `query_memory` and `recall`.

**New agent's brief**
- A codex agent created afterwards got a brief of 17 items and 727 words, with 0 omitted. Both notes were in it.

**Superseded note**
- "Release on Tuesdays" was not served, and its replacement "Release on Wednesday mornings" was.
- `history=true` still finds the old note.

**Keep**
- Keep made the old note active again. It was served again and appeared in the next agent's brief.

**Forget**
- Forget archived the note. It left `query_memory`, `recall` and the next agent's brief.

Proof: `ux/proof/verify-engine-01-approved.png`, `verify-engine-03-kept.png` and `verify-engine-04-forgotten.png`.

### 2. The agent fade uses real launch-brief data (`fade`)

Picking Codex 3 marks each note by what that agent's real `launchBrief` holds:

- **Given in full:** 10 notes.
- **Title only (half mark):** 7 notes, for example `staging-url`.
- **Not given (faded):** the rest, for example the Tuesday note, which is outdated.

The panel's per-layer "given in full" counts match the brief: Workdesk 6 of 9, Folder 1 of 7.

Proof: `verify-fade-01-picked.png`.

### 3. History

**Pause and Resume (`pause`, `paused-after-restart`, `resume`)**
- Before pausing, a control agent spawn was written to the record.
- While paused, a spawn was not written: the record stayed at 10 lines.
- After a full restart, the workdesk was still paused, and a new spawn was still not recorded.
- Resume started recording again. Events from the paused stretch stayed out.

**Forget session (`forget-run`, `forgotten-after-restart`)**
- A recording that is still running can't be forgotten. The UI says "End the active recording before forgetting its history".
- Once it was ended, `recall` found the session, "Quokka lantern probe".
- Forget session, through the confirm dialog, removed it from:
  - the History rows,
  - `recall`,
  - `history.list`.
- After a restart it was still absent from all three, and absent from the record `.jsonl` files on disk.

**Links and layout (`history`)**
- **Why links:** a note's task link (T-2) opens "Fix the CSV export on long sheets" in History.
- **Show details:** raw details stay hidden until Show details is pressed.
- **Activity:** there is no Activity entry in the rail, and an old Activity link opens Memory History.

Proof:
- `verify-pause-01-paused.png`
- `verify-paused-after-restart-01-still-paused.png`
- `verify-history-01-why-link.png`
- `verify-forget-run-01-active-refused.png`
- `verify-forget-run-02-forgotten.png`

### 4. An open pane follows a workdesk switch (`workdesk`)

With Memory open, the test created "Verify second workdesk" and switched to it:

- The pane showed that workdesk's empty Workdesk layer, not the old notes.
- History, opened next, showed "Verify second workdesk / History".
- Switching back showed "Default / History" again. The result key `backShowsWorkdesk` reads false only because History was the open page at that point.

Proof: `verify-workdesk-01-after-switch.png`.

### 5. Themes, widths, keyboard and errors (`visual`)

**Themes and widths**
- Dark and light were each checked at 1600, 1180, 1000, 760 and 520 px, on both the Workdesk layer and History.
- None of them overflowed horizontally.
- At 760 px and below, the layer stack turns into a row that scrolls sideways, as designed.

**Keyboard**
- Tab order runs: agent picker, curator, the four layers, History, Add a note, the notes and their task links, Show, Collapse panel, then out of the panel.
- Every stop shows a focus ring.

**Renderer errors**
- The Memory and History stages logged no page errors and no Memory console errors.

Proof: `verify-visual-light-workdesk-1600.png` and `verify-visual-dark-history-520.png`.

## Console findings outside Memory

- **Nested buttons:** "`<button>` cannot contain a nested `<button>`" comes from GitContent → StashSection in the sidebar's git History pane. That code is already on main and isn't part of Memory.
- **MaxListenersExceededWarning:** `turns:changed` and `hook:session-started` trigger it once the fixture has 11 terminals.
- **403 responses:** two showed up during the `pause` stage on the first runs, along with a CSP `frame-ancestors` meta warning. Neither came back on later runs, and no Memory request failed.

## Limitations

- **Curator:** there was no live curator model. Inside the isolated HOME the curator is a signed-out Codex, and Claude can't sign in there. The suggestions came from `panel-seed.ts`, sent through the real propose path. Approving, saving, serving and briefing were all real.
- **Tasks that finish while paused:** if a task's last change happens while recording is paused, it gets no episode, because `EpisodeService.task` returns nothing while paused. The curator won't learn from that task until it changes again after Resume. This is conservative, by design.
- **Keep:** restoring a superseded note leaves both the old and new notes active (Tuesday and Wednesday). This is by design. The person picks which one to forget.
- **Two features named History:** the sidebar's git "History" and Memory's "History" share a name. Tests and people both have to tell them apart.
- **Reworded notes:** the engine r3 gap for reworded notes is still open (see `e2e-proof.md`).
