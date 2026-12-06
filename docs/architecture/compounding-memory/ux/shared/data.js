/*
 * Sample memory for the T-61 mockups, in the shape of this workdesk's real
 * notes (v1 backend on compounding-memory: scopes, kinds, versions, ledger,
 * supersession, curator batches, procedures, launch briefs). No secrets, no
 * blind-eval text. Shared by all three directions so they compare fairly.
 */
window.MEM = (() => {
  const SCOPES = {
    you: { label: "You", place: "Every workdesk", hint: "Your preferences. They follow you to every workdesk.", color: "var(--s-you)" },
    workdesk: { label: "Workdesk", place: "Feynest development", hint: "Goals and decisions for this workdesk.", color: "var(--s-desk)" },
    folder: { label: "Folder", place: "feynest", hint: "What every agent should know about this repository.", color: "var(--s-folder)" },
    worktree: { label: "Worktree", place: "compounding-memory", hint: "True on this branch only.", color: "var(--s-tree)" },
  };
  const SCOPE_ORDER = ["you", "workdesk", "folder", "worktree"];
  const KINDS = {
    preference: { one: "Preference", many: "Preferences" },
    decision: { one: "Decision", many: "Decisions" },
    procedure: { one: "Procedure", many: "Procedures" },
    howto: { one: "How-to", many: "How-tos" },
    fact: { one: "Fact", many: "Facts" },
    reference: { one: "Reference", many: "References" },
    handover: { one: "Handover", many: "Handover" },
  };

  // who: "you" | agent terminal name | "Curator (Claude)"
  const notes = [
    // ── You ────────────────────────────────────────────────────────────────
    {
      id: "y-compact", scope: "you", kind: "preference", status: "active", version: 2,
      title: "Keep task requests compact so the manager chat stays usable",
      rule: "Requests to you are short, bounded and scroll inside themselves. The chat and its controls stay reachable while one is open.",
      why: "On 1 Dec a long T-22 check request filled the whole manager chat. You had to open T-22 on the board to click Looks good.",
      learnedBy: "Codex 4", from: "Manager chat", fromWhen: "1 Dec, 20:41", updated: "2 Dec", used: 31, lastUsed: "12 min ago",
      quote: "the request took the whole chat, i couldn't even reach the button",
    },
    {
      id: "y-structure", scope: "you", kind: "preference", status: "active", version: 1,
      title: "Memory views need a designed structure, not text lists",
      rule: "Show scope, make notes easy to find and read, and give them a meaningful hierarchy. No long handover paragraphs or bare title lists.",
      why: "You called the workdesk and folder Memory pages “very plain, just text” on 1 and 2 Dec.",
      learnedBy: "Codex 4", from: "Manager chat", fromWhen: "2 Dec, 05:46", updated: "2 Dec", used: 9, lastUsed: "Today",
      quote: "current one is very plain just text and all",
    },
    {
      id: "y-toolbar", scope: "you", kind: "preference", status: "active", version: 1,
      title: "Coherent toolbars, informative tables, deliberately designed cards",
      rule: "Controls get one clear hierarchy, not a stack. Lists are tables with meaningful columns, not full-width rounded tiles.",
      why: "Feedback on the first Overview redesign, 29 Nov.",
      learnedBy: "Claude 3", from: "Manager chat", fromWhen: "29 Nov, 07:22", updated: "29 Nov", used: 14, lastUsed: "Today",
    },
    {
      id: "y-access", scope: "you", kind: "preference", status: "active", version: 1,
      title: "Run managers and coding workers with Full access where supported",
      rule: "Launch managers and coding workers with Full access, so commands don't stop for a prompt each time. Usage limits are separate.",
      why: "You asked for it to stop repeated permission prompts.",
      learnedBy: "you", from: "Settings", fromWhen: "27 Nov", updated: "27 Nov", used: 22, lastUsed: "Today",
    },

    // ── Workdesk ───────────────────────────────────────────────────────────
    {
      id: "w-handover", scope: "workdesk", kind: "handover", status: "active", version: 14,
      title: "Handover",
      handover: {
        now: [["T-61", "Memory UI/UX redesign: research, then 2–3 directions to pick from", "Memory designer"]],
        waiting: [["Pick a Memory direction", "Comparison screen ready after T-61"]],
        paused: [["Compounding-memory v1", "Closed at good enough, 3 Dec. Committed locally, not pushed."]],
        dont: ["Push compounding-memory or open a PR", "Republish 0.44.24", "Build the Memory panel from the T-31 mockup"],
      },
      learnedBy: "Claude 7", from: "Manager", fromWhen: "3 Dec, 12:06", updated: "3 Dec, 12:06", used: 6, lastUsed: "12 min ago",
    },
    {
      id: "w-v1", scope: "workdesk", kind: "decision", status: "active", version: 2,
      title: "Memory v1 is engine r3, supersession and the agent curator, confirm-only",
      rule: "Ship engine r3 as the built-in recall, write-time supersession, and the agent curator in confirm-only mode. Nothing from the local Qwen curator ships.",
      why: "The T-55 fix round missed its gate. You chose to close the engine work at good enough and start the UI work properly.",
      learnedBy: "Claude 7", from: "T-55", fromWhen: "3 Dec, 12:04", updated: "3 Dec, 13:20", used: 4, lastUsed: "12 min ago",
      quote: "complete the good-enough parts, close the engine work here, and start the UI/UX work properly",
      supersedes: "w-gate",
      versions: [
        { v: 2, at: "3 Dec, 13:20", by: "you", change: "Added the known gap: finds 5/16 reworded notes vs 8/16 today." },
        { v: 1, at: "3 Dec, 12:06", by: "you", change: "Approved Claude 7's proposal." },
      ],
    },
    {
      id: "w-gate", scope: "workdesk", kind: "decision", status: "outdated", version: 1,
      title: "T-54 gate failed: fix round and retest before anything ships",
      rule: "Run one fix round, then retest the whole gate. Nothing from compounding-memory ships until it passes.",
      why: "The T-54 end-to-end gate failed on 3 Dec.",
      learnedBy: "Claude 7", from: "T-54", fromWhen: "3 Dec, 09:12", updated: "3 Dec, 09:12", used: 3, lastUsed: "3 Dec, 11:40",
      replacedBy: "w-v1", replacedHow: "You approved a decision that names this one as replaced.", replacedAt: "3 Dec, 12:06",
    },
    {
      id: "w-curator", scope: "workdesk", kind: "decision", status: "active", version: 1,
      title: "The v1 curator is an assigned Claude or Codex agent; local Qwen is off",
      rule: "Assign a Claude or Codex terminal as the curator. The local Qwen runner stays in the code, switched off.",
      why: "Agent curator r3 beat local Qwen on the history-only tasks; the 16 GB Mac can't run it alongside work.",
      learnedBy: "Claude 7", from: "T-58", fromWhen: "3 Dec, 08:30", updated: "3 Dec, 08:30", used: 5, lastUsed: "Today",
      supersedes: "w-qwen",
    },
    {
      id: "w-qwen", scope: "workdesk", kind: "decision", status: "outdated", version: 1,
      title: "The curator runs on a local Qwen3 model that Feynest downloads",
      rule: "Offer one local model as a one-click download; it runs only when the Mac is idle.",
      why: "From the 2 Dec plan: try a local model and OpenCode side by side.",
      learnedBy: "Alex", from: "T-38", fromWhen: "2 Dec, 16:17", updated: "2 Dec", used: 7, lastUsed: "3 Dec, 07:58",
      replacedBy: "w-curator", replacedHow: "Feynest inferred it: the newer decision covers the same choice. Check it's right.", replacedAt: "3 Dec, 08:30", inferred: true,
    },
    {
      id: "w-engine", scope: "workdesk", kind: "decision", status: "active", version: 1,
      title: "Memory engine: the Node hybrid built into Feynest",
      rule: "Keyword search (SQLite FTS5) plus local meaning search, in-process. No Python sidecar.",
      why: "Pilot hit@5 77% vs MemPalace 67%; 7 ms per query; the embedding model can be swapped as open models improve.",
      learnedBy: "you", from: "T-34", fromWhen: "2 Dec, 06:26", updated: "2 Dec", used: 11, lastUsed: "Today",
    },
    {
      id: "w-open", scope: "workdesk", kind: "decision", status: "active", version: 1,
      title: "Any memory engine must be open source and self-hostable",
      rule: "No paid SDK or hosted memory service. Look at Supermemory, Mem0 and MemPalace for ideas.",
      why: "Memory is core to Feynest; it should improve as those projects improve.",
      learnedBy: "Alex", from: "Manager chat", fromWhen: "2 Dec, 16:48", updated: "2 Dec", used: 8, lastUsed: "Today",
    },
    {
      id: "w-t31", scope: "workdesk", kind: "decision", status: "active", version: 1,
      title: "Don't build the Memory panel from the T-31 mockup",
      rule: "The T-31 mockup was wrong. The panel gets a new design first.",
      why: "You rejected it on 3 Dec: “the one made was wrong”.",
      learnedBy: "Claude 7", from: "Manager chat", fromWhen: "3 Dec, 05:40", updated: "3 Dec", used: 3, lastUsed: "12 min ago",
    },

    // ── Folder: feynest ──────────────────────────────────────────────────────
    {
      id: "f-boundary", scope: "folder", kind: "decision", status: "active", version: 3,
      title: "System access reaches React only through window.feynest",
      rule: "React never imports Electron, IPC or Node. Every capability goes through the typed preload API, one narrow handler each.",
      why: "Least-privilege IPC; read docs/architecture/platform-boundary.md before adding a capability.",
      learnedBy: "you", from: "CLAUDE.md", fromWhen: "14 Nov", updated: "28 Nov", used: 58, lastUsed: "Today",
    },
    {
      id: "f-release", scope: "folder", kind: "procedure", status: "active", version: 3, strength: "proven", verified: 4, auto: true,
      title: "Ship a change batch as a version bump",
      steps: ["Bump the version in package.json", "Run pnpm release:mac --local", "Open the installed app and check the change", "Tell the user the version number"],
      useWhen: "A batch of changes is approved to ship.",
      dontUse: "Nothing is approved yet, or the version is already published.",
      stopIf: "Notarization fails twice.",
      needsApproval: "Publishing the release.",
      why: "You run the installed app, not the dev app. Each batch ships as its own version.",
      learnedBy: "Curator (Claude)", from: "T-35", fromWhen: "26 Nov", updated: "1 Dec", used: 4, lastUsed: "1 Dec", worked: "4 of 4",
    },
    {
      id: "f-devtest", scope: "folder", kind: "procedure", status: "active", version: 1, strength: "provisional", verified: 1,
      title: "Test a UI change in the dev app",
      steps: ["Stop the dev app before editing source", "Start it with FEYNEST_DEV_UI_CDP_PORT=9339 pnpm dev", "Prove the focused terminal is your test terminal", "Screenshot at real window size"],
      useWhen: "Checking a UI change before it ships.",
      dontUse: "Checking the installed app.",
      stopIf: "The dev app loses its saved state.",
      why: "Two half-done edits on 25 Nov wiped the dev app's saved state.",
      learnedBy: "Curator (Claude)", from: "T-40", fromWhen: "2 Dec", updated: "2 Dec", used: 1, lastUsed: "2 Dec", worked: "1 of 1",
    },
    {
      id: "f-hotreload", scope: "folder", kind: "howto", status: "active", version: 1,
      title: "Stop the dev app before editing its source",
      rule: "Quit the dev app, edit, then start it again. Hot reload mid-edit can wipe its saved state.",
      why: "A half-done edit wiped the dev app's saved state on 25 Nov.",
      learnedBy: "Claude 3", from: "T-19", fromWhen: "25 Nov", updated: "25 Nov", used: 17, lastUsed: "2 Dec",
    },
    {
      id: "f-port", scope: "folder", kind: "fact", status: "active", version: 1,
      title: "The dev app's DevTools port is 9339",
      rule: "Start the dev app with FEYNEST_DEV_UI_CDP_PORT=9339.",
      why: "9229 clashes with the Node inspector of the installed app.",
      learnedBy: "Claude 6", from: "T-40", fromWhen: "2 Dec", updated: "2 Dec", used: 6, lastUsed: "Today",
      supersedes: "f-port-old",
    },
    {
      id: "f-port-old", scope: "folder", kind: "fact", status: "outdated", version: 1,
      title: "The dev app's DevTools port is 9229",
      rule: "Attach to the dev app on port 9229.",
      why: "Default Chrome DevTools port.",
      learnedBy: "Claude 3", from: "T-19", fromWhen: "24 Nov", updated: "24 Nov", used: 12, lastUsed: "1 Dec",
      replacedBy: "f-port", replacedHow: "Claude 6 saved a fact that names this one as replaced.", replacedAt: "2 Dec, 15:02",
    },
    {
      id: "f-clip", scope: "folder", kind: "howto", status: "active", version: 1,
      title: "Rounded containers clip their children with overflow: clip",
      rule: "Use overflow: clip, not hidden, where sticky children must still stick to an outer scroller.",
      why: "A child's square background showed past a squircle corner (T-35 follow-up).",
      learnedBy: "Alex", from: "T-35", fromWhen: "2 Dec, 08:47", updated: "2 Dec", used: 5, lastUsed: "2 Dec",
    },
    {
      id: "f-workdesk", scope: "folder", kind: "decision", status: "active", version: 1,
      title: "Say “workdesk” in everything people see; code keeps “workspace”",
      rule: "User-visible text says workdesk. Types, files and IPC names keep workspace.",
      why: "The product renamed it; a code rename isn't worth the churn.",
      learnedBy: "you", from: "Manager chat", fromWhen: "18 Nov", updated: "18 Nov", used: 40, lastUsed: "Today",
    },
    {
      id: "f-qwen", scope: "folder", kind: "howto", status: "active", version: 1,
      title: "Run one local Qwen3 job at a time on this 16 GB Mac",
      rule: "Never start a second llama-cli job while one runs.",
      why: "Two jobs swapped the Mac to a halt during T-47.",
      learnedBy: "Codex 3", from: "T-47", fromWhen: "2 Dec", updated: "2 Dec", used: 2, lastUsed: "2 Dec",
    },

    // ── Worktree: compounding-memory ──────────────────────────────────────
    {
      id: "t-local", scope: "worktree", kind: "fact", status: "active", version: 2,
      title: "All compounding-memory work is committed locally, not pushed",
      rule: "Commit here; don't push or open a PR without your OK.",
      why: "The work is closed at good enough but not approved to ship.",
      learnedBy: "Claude 7", from: "T-55", fromWhen: "3 Dec", updated: "3 Dec", used: 4, lastUsed: "Today",
    },
    {
      id: "t-r3", scope: "worktree", kind: "fact", status: "active", version: 1,
      title: "Engine r3 (f4b36590) is frozen in t57-freeze-r3.json",
      rule: "Compare against the frozen r3, never a rebuilt one.",
      why: "Blind retests need the same engine each round.",
      learnedBy: "Claude 6", from: "T-57", fromWhen: "3 Dec", updated: "3 Dec", used: 3, lastUsed: "3 Dec",
    },
  ];

  // Proposals waiting: one curator run (at most 3) and one from an agent's finish.
  const batches = [
    {
      id: "run-58", by: "Curator (Claude)", runner: "Claude 6", from: "T-58", fromTitle: "Curator development set", at: "12:31", ago: "40 min ago",
      items: [
        {
          id: "p-opencode", scope: "workdesk", kind: "decision", title: "Test UI changes with OpenCode workers, not Claude or Codex",
          rule: "Give UI testing tasks to OpenCode workers. Keep Claude and Codex for building.",
          why: "You said it while assigning T-40.", quote: "use opencode for the testing, don't burn claude limits on it", source: "Manager chat, 2 Dec, 16:10",
          proof: "Your own words, quoted from the chat.", confirmations: 7,
        },
        {
          id: "p-envu", scope: "folder", kind: "procedure", strength: "provisional", title: "Run the Feynest CLI against the dev app, not the real board",
          steps: ["Start the dev app", "Run the CLI as env -u FEYNEST_SOCKET feynest …", "Check the task appears on the dev board, not yours"],
          useWhen: "Testing CLI changes in the dev app.", dontUse: "Working on your real board.",
          why: "Without env -u the CLI reached your real board twice during T-40.", source: "T-40, try 2",
          proof: "T-40's check “dev board shows the task” passed, seen by Feynest. Needs one more verified use before it can save on its own.",
        },
        {
          id: "p-ok", scope: "you", kind: "preference", title: "Never commit, push or republish without your OK",
          rule: "Ask before any commit, push, release or republish, on every workdesk.",
          why: "You've said it on 4 tasks in this workdesk. Moving it to You makes it apply everywhere.",
          source: "T-35, T-40, T-55, manager chat", reason: "you-scope",
          proof: "Moves a workdesk rule to every workdesk, so it always waits for you.",
        },
      ],
    },
    {
      id: "fin-55", by: "Memory closer", runner: null, from: "T-55", fromTitle: "Final retest", at: "11:58", ago: "1 hr ago",
      items: [
        {
          id: "p-limit", scope: "worktree", kind: "fact", title: "Retest rows that hit the 5-hour usage limit are invalid",
          rule: "Mark rows whose output is the usage-limit message as invalid and rerun them; never score them.",
          why: "Round 3 of the T-55 retest was invalid for this reason.", source: "T-55, finish",
          proof: "Proposed by the agent when it finished T-55.", replaces: null,
        },
      ],
    },
  ];

  // Launch briefs: what each agent started with.
  const agents = [
    {
      id: "designer", name: "Memory designer", cli: "Claude", started: "today at 12:06", words: 2140,
      got: ["y-compact", "y-structure", "y-toolbar", "y-access", "w-handover", "w-v1", "w-curator", "w-engine", "w-open", "w-t31", "f-boundary", "f-workdesk", "f-hotreload", "f-clip", "t-local", "t-r3"],
      listed: ["f-release", "f-devtest", "f-qwen"], omitted: 0, native: 17,
    },
    {
      id: "claude7", name: "Claude 7", cli: "Claude", started: "today at 10:02", words: 2380, role: "manager",
      got: ["y-compact", "y-structure", "y-toolbar", "y-access", "w-handover", "w-gate", "w-curator", "w-engine", "w-open", "w-t31", "f-boundary", "f-workdesk", "t-local", "t-r3"],
      listed: ["f-release", "f-devtest", "f-hotreload", "f-clip"], omitted: 2, native: 17,
    },
    {
      id: "opencode2", name: "OpenCode 2", cli: "OpenCode", started: "today at 09:40", words: 1610,
      got: ["y-compact", "y-access", "w-handover", "w-gate", "f-boundary", "f-port", "f-hotreload", "f-workdesk"],
      listed: ["f-devtest", "f-release"], omitted: 0, native: 0,
    },
  ];

  const curator = {
    runner: "Claude 6", cli: "Claude", mode: "Confirm every run", state: "idle",
    last: { at: "12:31", task: "T-58", proposed: 3 },
    next: "when T-61 finishes",
    today: { runs: 4, proposed: 9, approved: 5, rejected: 1, auto: 0 },
    log: [
      { at: "12:31", what: "Read T-58. Proposed 3, all waiting for you.", task: "T-58" },
      { at: "11:05", what: "Read T-57. Proposed 2. You approved both.", task: "T-57" },
      { at: "09:48", what: "Read the manager chat since 08:00. Proposed 2. You approved 1, rejected 1.", task: null },
      { at: "08:30", what: "Read T-56. Proposed 2. You approved both; one replaced an older decision.", task: "T-56" },
    ],
    kinds: [
      { kind: "decision", mode: "ask", streak: 7, need: 10 },
      { kind: "preference", mode: "ask", streak: 3, need: 10 },
      { kind: "fact", mode: "ask", streak: 10, need: 10, suggest: true },
      { kind: "howto", mode: "ask", streak: 2, need: 10 },
      { kind: "procedure", mode: "ask", note: "Each procedure also needs 2 verified uses on different tasks." },
    ],
  };

  // The ledger for the decision we open in each direction.
  const ledger = {
    "w-v1": [
      { at: "3 Dec, 12:04", type: "proposed", by: "Claude 7", text: "Proposed from the T-55 manager chat.", quote: "complete the good-enough parts, close the engine work here, and start the UI/UX work properly" },
      { at: "3 Dec, 12:06", type: "admitted", by: "you", text: "You approved it." },
      { at: "3 Dec, 12:06", type: "superseded", by: "Feynest", text: "Marked “T-54 gate failed: fix round and retest” outdated.", ref: "w-gate" },
      { at: "3 Dec, 12:06", type: "served", by: "Feynest", text: "Given to Memory designer and Memory closer at launch." },
      { at: "3 Dec, 13:20", type: "edited", by: "you", text: "You edited it (v2): added the known gap." },
      { at: "Today, 13:52", type: "served", by: "Feynest", text: "Found by recall for Memory closer: “what ships in v1?”" },
    ],
    "f-release": [
      { at: "26 Nov", type: "proposed", by: "Curator (Claude)", text: "Learned from T-35, whose release check passed." },
      { at: "26 Nov", type: "admitted", by: "you", text: "You approved it as provisional." },
      { at: "28 Nov", type: "outcome", by: "Codex 3", text: "Used on T-41. Check passed." },
      { at: "28 Nov", type: "auto-enabled", by: "you", text: "Proven after 2 verified uses. You let it save on its own." },
      { at: "1 Dec", type: "outcome", by: "Claude 6", text: "Used on T-50. Check passed." },
    ],
  };

  const byId = Object.fromEntries(notes.map((n) => [n.id, n]));
  return { SCOPES, SCOPE_ORDER, KINDS, notes, byId, batches, agents, curator, ledger };
})();
