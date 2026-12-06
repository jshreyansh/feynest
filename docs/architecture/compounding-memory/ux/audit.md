# Memory UI/UX: audit before the redesign (T-61)

This audit covers four things: what Memory looks like today, why the T-31 mockup was rejected, the rules the user has given for UI, and what to borrow from six other products. It ends with the three directions in this folder.

## 1. What Memory looks like today

Code: `src/components/memory/MemoryView.tsx` and `StartedWithMemory.tsx` on `main`.

- **Where it lives.** Memory is a page you open from the left rail, next to Tasks and Activity. The rail shows an amber dot when notes are waiting.
- **Workdesk mode.** One long column of stacked sections: waiting, handover, workdesk notes, you, folders, recent activity and outdated. Every note is a `NoteRow`, a text row with a title and a muted one-line body. The handover is a block of paragraphs.
- **Folder mode.** The same rows, grouped by folder, worktree, the CLI's own memory and outdated.
- **Started with memory.** A chip on each agent. It opens a popover that lists the notes by title.
- **What's missing for v1.** There is no:
  - curator status;
  - batch of proposals with its evidence;
  - a "replaced" link between notes, or undo for it;
  - versions or restore;
  - procedure strength;
  - "why does this note exist" (the ledger).

  Scope appears only as a section heading. Nothing shows how the four layers add up to what an agent gets.

Why this falls short: it is the plain list of titles and paragraphs that the user called out on 2 Dec ("current one is very plain just text and all").

## 2. Why the T-31 mockup was rejected: hypotheses checked against the feedback

The mockup is `mockups/memory-panel-t31.html` (I only read it). It has three panes: a scope sidebar, a list of notes, and the selected note. It uses its own green palette and its own header.

| # | Hypothesis | Evidence in the user's notes | Verdict |
|---|---|---|---|
| 1 | It was a generic mail client with three panes, so it was still a list of titles plus paragraphs | "Memory views need a designed structure, not text lists"; "don't build from the T-31 mockup" | Likely the main cause |
| 2 | It didn't look like Feynest: its own palette and header | Overview feedback asks for one coherent hierarchy; Feynest's rail and tokens are fixed | Likely |
| 3 | Scope was only a filter in the sidebar. Nothing showed how the layers stack into what an agent gets | Request for "scope, … meaningful hierarchy" | Likely |
| 4 | It left out the v1 ideas: curator runs, replaced notes, versions, procedures, the ledger, what an agent started with | These became v1 on 3 Dec, after T-31. It could not have had them | Partly. It fails today's needs, but that isn't why it was rejected |
| 5 | The handover was still paragraphs | "rather than long handover paragraphs" | Likely |
| 6 | Search, filter and sort were scattered and not grouped | Overview feedback: controls "looked thrown together and stacked" | Plausible |

**What we learn.** A new layout is not enough. The direction has to:
- make scope and provenance into structure you can see;
- use Feynest's own visual language;
- give the handover a shape.

## 3. The user's rules for this UI

From the feedback notes, with the date each was given:

1. **Designed structure, not text lists** (2 Dec). Show scope. Notes must be easy to find and read. Use a hierarchy that means something. No long handover paragraphs.
2. **Coherent toolbar, informative tables, deliberate cards** (29 Nov). Controls form one group with a clear hierarchy. Tables have columns that carry information. Cards are designed, not just smaller copies of the old ones.
3. **Requests must not block the chat** (1 Dec). Anything Memory puts in Needs you or the manager chat stays compact, bounded and scrollable.
4. **Say "workdesk"** in everything people see.
5. **Ask before anything that can't be undone.** Every action in Memory gets an Undo. Forget asks first.
6. **Prove it in the real app at real size.** Screenshots are 1440×900 inside Feynest's frame.

## 4. Reference products and what to take from each

This comes from my own knowledge of these products as of mid-2026. I did no new web research for this audit.

| Product | What it does | Take | Avoid |
|---|---|---|---|
| **Linear Triage** | New issues wait in an inbox. You accept, decline, snooze or merge them with one key each | A review queue with keyboard flow and one decision per item. Each item says where it came from (direction B) | Being a separate inbox that hides context. Show the evidence beside the choice |
| **Notion verified pages** | An owner marks a page verified until a date, and it goes stale after that | "Outdated" and "recheck" as a visible badge on the note, with who decided it | Expiry by date alone. Ours is supersession by meaning |
| **Google Docs / Figma version history** | A list of named versions down the side. Pick one to see the changes highlighted. Restore makes a new version | Versions with the change highlighted, and restore as a new version (directions A and C) | Only reaching history through a menu. Put it on the note |
| **ChatGPT / Claude memory** | A "Memory updated" chip in the chat and a settings list of saved memories | A quiet signal in the flow (toast, chip) and a short readable summary of each note | One flat list in settings, with no scope and no reason why a note exists |
| **Cursor / Windsurf memories** | Memories proposed in the chat. Approving them is buried in settings | Proposing inside the work | Approval far away from the evidence; one scope only |
| **Mem0 dashboard** | ADD, UPDATE and DELETE events for each memory over time | A ledger of events for each note ("what happened to it"), and supersession as a visible event | An API console look. People need sentences, not opcodes |

## 5. The three directions

All three use:
- Feynest's tokens from `src/index.css`, the glass rail, and Geist;
- one colour per scope: You purple, Workdesk blue, Folder teal, Worktree green;
- amber only for "needs you";
- the same realistic sample data (`shared/data.js`: real note shapes, no secrets, no blind-eval text);
- an Undo on every action.

Each mockup has an "A–H answers" button for its positions on the canvas questions.

### A. Layers: `a-layers.html`

```
┌rail┬─ Memory ── [Find a note in every layer ⌘K] ── Show what an agent started with [▾] ─ (Curator idle)┐
│    │ ┌You──────────┐   │ Workdesk: Feynest development           │ You › Workdesk › feynest › branch │
│    │ │▔▔▔▔▔▔ 4     │   │ ┌ Waiting to join this layer ──────┐ │ Memory v1 is engine r3…         │
│    │ └┬Workdesk────┴┐  │ └───────────────── Save / Reject ──┘ │ Why it exists  "quote"          │
│    │  │▔▔ ▔▔▔▔ 6     │  │ Handover  Now | Waiting | Paused | Don't │ What happened to it ○─○─○   │
│    │  └┬Folder──────┴┐ │ Decisions and rules  [card][card]    │ Versions  v2 v1 [Restore]       │
│    │   └┬Branch─────┴┐│ Procedures [steps ●●]  Facts table   │ Edit · Move · Forget            │
└────┴────┴────────────┴┴───────────────────────────────────────┴─────────────────────────────────┘
```

- **What it shows.** The four scopes as a physical stack of layers, broadest at the top. You pick a layer and read it. A proposal waits on the shelf of the layer it would join.
- **"Started with" mode.** Picking an agent dims every note it didn't get and flags notes that have gone outdated since.
- **The curator.** It stays hidden behind a header pill.
- **Strength.** It answers "what does an agent know, and from where" at a glance. It is the most direct fix for "show scope, meaningful hierarchy".
- **Weakness.** Reviewing many proposals means visiting each layer. Busy days are slower.

### B. Review desk: `b-review-desk.html`

```
┌rail┬─ Memory  [Review 8][Notes 20][Started with 3] ────────── Curator Claude 6 idle… [Open its terminal]┐
│    │ To review          │  Curator › T-58 › 1 of 3                                                     │
│    │ ▸ Curator read T-58│  ┌ Decision · Workdesk ──────────────────────────────────────────────┐      │
│    │   • Test UI with…  │  │ Test UI changes with OpenCode workers…                            │      │
│    │ ▸ Closer T-55      │  │ Why the curator thinks so "quote" │ What saving it changes        │      │
│    │ ▸ Replaced         │  │ [Save] [Edit, then save] Reject         ☐ Save decisions w/o asking│      │
│    │ ▸ Ask less often   │  └────────────────────────────────────────────────────────────────────┘     │
└────┴────────────────────┴─────────────────────────────────────────────────────────────────────────────┘
```

- **What it shows.** Three tabs:
  - **Review** is a keyboard queue. Each proposal gets a full card with the evidence on the left and what saving it changes on the right.
  - **Notes** is one toolbar over a table grouped by layer, with a drawer for each note: Note, Why it exists, History.
  - **Started with** shows each agent's launch list.
- **Strength.** Fastest for approving and undoing. It is closest to how the user already works through Needs you.
- **Weakness.** The library is still a (good) table. Scope is a column and a group, not the main shape.

### C. Journal: `c-journal.html`

```
┌rail┬─ Memory  [Find a note ⌘K] ───────────────── Curator (Claude 6) is idle… Settings ┐
│    │  ┌ 4 notes waiting for you ─────────────┐        │ Every current note        │
│    │  │ Curator read T-58     Save all 3     │        │ ● You                      │
│    │  │ ● Test UI with OpenCode  Save Reject │        │   Rules …                  │
│    │  └──────────────────────────────────────┘        │ ● Workdesk                 │
│    │  Today  Wednesday 3 December                     │   Rules … Procedures …     │
│    │  13:52 ◉ Recall gave Memory closer [note]        │ ● Folder                   │
│    │  12:06 ▷ Memory designer started with 16 [▬▬▬]   │ ● Worktree                 │
│    │  12:06 ✓ You saved … replaced [new][~~old~~] Keep │                            │
└────┴──────────────────────────────────────────────────┴────────────────────────────┘
```

- **What it shows.** Memory as a dated record of what this workdesk learned:
  - proposals;
  - saves;
  - replacements, with both notes side by side;
  - what each agent started with;
  - things saved automatically, each with Undo.

  An index of every current note, by layer, sits beside it. Each note opens as a page with a thread showing how it got here (said, proposed, saved, given, edited) and a list of versions.
- **Strength.** Provenance and "what changed today" come first. Automatic saves stay visible and easy to undo.
- **Weakness.** To find a note you go through the index or ⌘K. The journal itself isn't a reference view.

## 6. The core flows in each direction

| Flow | A. Layers | B. Review desk | C. Journal |
|---|---|---|---|
| Find a note | Header search across every layer, grouped by layer | Notes toolbar: search, layer, kind and status | ⌘K finder, or the index beside the journal |
| Read it with its scope and why | Reader: path of layers, quote, ledger, versions | Drawer: tabs for Note, Why it exists and History | Note page: thread of how it got here, versions |
| Approve or reject a proposal | Shelf on the layer it would join | Review queue with the full card | "Waiting for you" at the top |
| See and undo an outdated note | "Replaced" line on the card, Keep it | "Replaced since you last looked" queue | Journal entry with both notes, Keep the old one current |
| What an agent started with | Pick an agent: the layers dim and outdated notes are flagged | Started with tab: budget bar, table, warning | Entry when it started, with its launch list |
| Curator status | Header pill and popover | Status strip, and a tile on the canvas while it runs | Status line in the header, each run as an entry |
