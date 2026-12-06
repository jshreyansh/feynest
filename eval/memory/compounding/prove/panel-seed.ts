// T-62: seeds an isolated Feynest's memory, tasks and curator reviews for the
// Memory panel's screenshots (panel.mjs). Everything goes through the real
// store, task store and curator controller, so the panel reads real data.
//
//   npx tsx eval/memory/compounding/prove/panel-seed.ts <feynestDir> <workdeskId> <folder> <worktree> [phase]
//
// phase "before" (default): tasks, notes in every layer (versions, a
// supersession, a forgotten note, a waiting note, procedures with uses), and
// two curator runs. phase "after": once agents have started, a correction
// that makes one of the notes they were given outdated.
import path from "node:path";
import { MemoryStore, type MemoryPlace } from "../../../../electron/memory-store";
import { MemoryCuratorController, type CuratorEpisode } from "../../../../electron/memory-curator";
import { TaskStore } from "../../../../electron/task-store";
import { reviewItems } from "../../../../electron/curator-review";

const [feynestDir, workdeskId, folder, worktree, phase = "before"] = process.argv.slice(2);
if (!feynestDir || !workdeskId || !folder || !worktree) throw new Error("usage: panel-seed.ts <feynestDir> <workdeskId> <folder> <worktree> [phase]");

const store = new MemoryStore(path.join(feynestDir, "memory"), path.join(feynestDir, "no-native"), () => null);
const place: MemoryPlace = { workdeskId, folder, worktree: null };
const branch: MemoryPlace = { workdeskId, folder, worktree };
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function must<T extends { action: string }>(what: string, r: T): T {
  if (r.action !== "add" && r.action !== "update") throw new Error(`${what}: ${JSON.stringify(r)}`);
  return r;
}

if (phase === "after") {
  must(
    "release day",
    store.write(
      "workdesk",
      place,
      {
        name: "release-on-wednesdays",
        kind: "decision",
        description: "Release on Wednesday mornings",
        body: "Cut releases on Wednesday mornings, after the support rota changes. Not on Tuesdays any more.",
        author: "you",
        replaces: "release-on-tuesdays",
      },
      ago(0.1),
      { by: "you" },
    ),
  );
  console.log(JSON.stringify({ ok: true, phase }));
  process.exit(0);
}

// Tasks the notes were learned on.
const tasks = new TaskStore(path.join(feynestDir, "tasks"));
const t1 = tasks.create(workdeskId, { title: "Draft the 1.5 changelog", folder }, "you");
const t2 = tasks.create(workdeskId, { title: "Fix the CSV export on long sheets", folder }, "you");
const t3 = tasks.create(workdeskId, { title: "Write the release checklist", folder }, "you");
const ev = (t: { id: string }) => `task:${t.id}#1`;

// You
must("you 1", store.write("you", place, { name: "ask-before-irreversible", kind: "preference", description: "Ask before anything that can't be undone", body: "Ask before deleting, publishing, pushing or sending anything. A short question is cheaper than an undo that doesn't exist.", author: "you" }, ago(70)));
must("you 2", store.write("you", place, { name: "plain-words", kind: "preference", description: "Plain words in anything I read", body: "Write for a reader who wasn't in the room: short sentences, the same word for the same thing, no internal jargon. Say workdesk, not workspace.", author: "you" }, ago(50)));
must("you 3", store.write("you", place, { name: "progress-with-one-screenshot", kind: "preference", description: "Show progress with one screenshot", body: "When the structure of a UI change is in, send a short message with one screenshot before polishing.", author: "agent:panel-claude", learnedBy: "agent:panel-claude", evidence: [ev(t1)] }, ago(3)));

// Workdesk
must(
  "handover",
  store.write(
    "workdesk",
    place,
    {
      name: "handover",
      kind: "handover",
      description: "Where the 1.5 release stands",
      body: [
        "## Now",
        "- Changelog for 1.5 drafted; wording review left",
        "- CSV export fix on the export-fix branch",
        "## Waiting on you",
        "- Pick the release day for 1.5",
        "## Paused",
        "- Dark mode for the export dialog, after 1.5",
        "## Don't",
        "- Publish to npm without asking",
        "- Touch the 1.4 tag",
      ].join("\n"),
      author: "agent:panel-claude",
      learnedBy: "agent:panel-claude",
    },
    ago(1.5),
  ),
);
must("decision v1", store.write("workdesk", place, { name: "changelog-for-users", kind: "decision", description: "Changelog entries are written for users", body: "Say what changed for the person using Harbor.", author: "you" }, ago(40)));
must("decision v2", store.write("workdesk", place, { name: "changelog-for-users", kind: "decision", description: "Changelog entries are written for users", body: "Say what changed for the person using Harbor, in their words. Internal refactors go in the commit, not the changelog.", author: "you" }, ago(20)));
must("tuesday", store.write("workdesk", place, { name: "release-on-tuesdays", kind: "decision", description: "Release on Tuesdays", body: "Cut releases on Tuesday mornings so there's a full week to fix anything before the weekend.", author: "you" }, ago(30)));
must("fridays", store.write("workdesk", place, { name: "no-friday-releases", kind: "decision", description: "Never release on a Friday", body: "Nobody is around to fix it over the weekend.", author: "you" }, ago(60)));
must("ship flag", store.write("workdesk", place, { name: "ship-export-behind-flag", kind: "decision", description: "Ship the new export behind a flag", body: "The long-sheet export ships in 1.5 behind HARBOR_EXPORT_V2, on for staff only, until a week without crash reports.", author: "agent:panel-codex", learnedBy: "curator:claude", evidence: [ev(t2)] }, ago(6)));
must("staging", store.write("workdesk", place, { name: "staging-url", kind: "fact", description: "Staging is staging.harbor.test", body: "Staging runs the main branch, redeployed on every merge. Log in with the shared staff account.", author: "you" }, ago(26)));
must("event", store.write("workdesk", place, { name: "released-1-4", kind: "event", description: "1.4.0 released", body: "1.4.0 went out with the export button.", author: "you" }, ago(29)));

// Folder
must("tests", store.write("folder", place, { name: "tests-run-with-jest", kind: "fact", description: "Tests run with jest", body: "Run pnpm jest.", author: "agent:panel-codex", learnedBy: "agent:panel-codex", evidence: [ev(t2)] }, ago(48)));
must("vitest", store.write("folder", place, { name: "tests-run-with-vitest", kind: "fact", description: "Tests run with vitest", body: "Run pnpm test; jest was removed in 1.3.", author: "agent:panel-claude", learnedBy: "agent:panel-claude", evidence: [ev(t2)], replaces: "tests-run-with-jest" }, ago(9)));
must("generated", store.write("folder", place, { name: "changelog-is-generated", kind: "fact", description: "CHANGELOG.md is generated from .changes/", body: "Each change adds a file under .changes/. Never edit CHANGELOG.md by hand; pnpm changes:build writes it.", author: "agent:panel-claude", learnedBy: "agent:panel-claude", evidence: [ev(t1)] }, ago(8)));
must("howto", store.write("folder", place, { name: "preview-the-changelog", kind: "howto", description: "Preview the changelog before a release", body: "pnpm changes:build --dry prints the next CHANGELOG section without writing it.", author: "agent:panel-claude", learnedBy: "curator:claude", evidence: [ev(t1)] }, ago(7)));
must("ref", store.write("folder", place, { name: "release-checklist-doc", kind: "reference", description: "The release checklist is docs/release.md", body: "docs/release.md, kept with the code.", author: "you" }, ago(35)));
must("old staging", store.write("folder", place, { name: "old-staging-host", kind: "fact", description: "Staging used to be harbor-stg.internal", body: "Retired in 1.3.", author: "you" }, ago(90)));
store.archive("folder", place, "old-staging-host", { by: "you", now: ago(80) });
const proc = must(
  "procedure",
  store.write(
    "folder",
    place,
    {
      name: "cut-a-release",
      kind: "procedure",
      description: "Cut a release",
      body: ["## Steps", "1. pnpm changes:build", "2. Read the new CHANGELOG section aloud", "3. pnpm version minor", "4. Ask before pushing the tag"].join("\n"),
      author: "agent:panel-claude",
      learnedBy: "curator:claude",
      evidence: [ev(t3)],
      strength: "proven",
    },
    ago(28),
  ),
);
for (const [h, ok] of [[27, true], [12, true]] as const) {
  store.recordEvent("folder", place, { type: "served", note: "cut-a-release", version: proc.version ?? 1, by: "agent:panel-claude", at: ago(h + 0.5) }, { servedProcedureVersion: proc.version ?? 1 });
  store.recordEvent("folder", place, { type: "outcome", note: "cut-a-release", version: proc.version ?? 1, by: "agent:panel-claude", at: ago(h), detail: { verified: true, ok } });
}
must("procedure 2", store.write("folder", place, { name: "rerun-flaky-export-test", kind: "procedure", description: "Rerun the flaky export test once", body: ["## Steps", "1. pnpm test export", "2. If only long-sheet.spec fails, run it once more", "3. Two failures in a row is a real failure"].join("\n"), author: "agent:panel-codex", learnedBy: "agent:panel-codex", evidence: [ev(t2)], strength: "provisional" }, ago(5)));

// Worktree (export-fix)
must("wt 1", store.write("worktree", branch, { name: "export-fix-scope", kind: "fact", description: "This branch only touches the export path", body: "src/export/ and its tests. The dialog styling waits for 1.6.", author: "agent:panel-codex", learnedBy: "agent:panel-codex", evidence: [ev(t2)] }, ago(4)));
must("wt 2", store.write("worktree", branch, { name: "long-sheet-fixture", kind: "howto", description: "Make a long sheet to test with", body: "node scripts/make-sheet.mjs 50000 > /tmp/long.csv", author: "agent:panel-codex", learnedBy: "agent:panel-codex", evidence: [ev(t2)] }, ago(3.5)));

// A note an agent saved about you waits for you.
const waiting = store.write("you", place, { name: "reads-diffs-first", kind: "preference", description: "Reads the diff before the summary", body: "Lead with the files changed, then the explanation.", author: "agent:panel-codex", learnedBy: "agent:panel-codex", evidence: [ev(t2)] }, ago(2));
if (waiting.status !== "pending") throw new Error(`expected a waiting note: ${JSON.stringify(waiting)}`);

// The curator's runs.
const curator = new MemoryCuratorController(store, { actor: () => null });
const episode = (id: string, task: { id: string; n: number }, at: string, decisions: Array<{ text: string; ref: string }>, corrections: Array<{ text: string; ref: string }> = [], where: string | null = folder, checks: CuratorEpisode["checks"] = []): CuratorEpisode => ({
  id,
  scope: { workdesk: workdeskId, folder: where, worktree: null },
  task: { id: task.id, n: task.n, try: 1 },
  agents: [{ terminal: "panel-claude", cli: "claude", name: "Claude" }],
  outcome: "accepted",
  corrections: corrections.map((c) => ({ at, ...c })),
  decisions: decisions.map((d) => ({ at, ...d })),
  checks,
  environment: { repo: folder, branch: "main", tools: {} },
  evidence: [`task:${task.id}#1`, ...decisions.map((d) => d.ref), ...corrections.map((c) => c.ref), ...checks.map((c) => c.ref)],
  gaps: [],
  webTainted: false,
  assembled_at: at,
});
// A workdesk run (the manager chat about the release), and a folder run (the checklist task, with its check).
const desk: MemoryPlace = { workdeskId, folder: null, worktree: null };
const e0 = episode(
  "ep-desk",
  t3,
  ago(1.2),
  [{ text: "Don't push a release tag without asking me first, even if every check passes.", ref: "record:r-tag" }],
  [{ text: "Keep these check-ins to three or four lines. I'll ask if I want more.", ref: "record:r-short" }],
  null,
);
const run0 = curator.propose(
  [
    { kind: "decision", scope: "workdesk", name: "ask-before-release-tag", description: "Ask before pushing a release tag", body: "Don't push a release tag without asking first, even if every check passes.", evidence: ["record:r-tag", `task:${t3.id}#1`], episode: e0.id, runner: "claude", why: "You said it while reviewing the release checklist, and the checklist's last step already asks first." },
    { kind: "preference", scope: "you", name: "short-check-ins", description: "Keep check-ins to three or four lines", body: "Progress check-ins are three or four lines. Offer more only when asked.", evidence: ["record:r-short", `task:${t3.id}#1`], episode: e0.id, runner: "claude", why: "You corrected a long check-in in the manager chat. It's about how you work, so it would go to every workdesk." },
  ],
  [e0],
  desk,
);
const e1 = episode("ep-release", t3, ago(1.1), [{ text: "Regenerate the changelog right before tagging, not earlier.", ref: "record:r-regen" }], [], folder, [{ line: "The release check passes after regenerating", how: "saw", ref: `check:${t3.id}#1` }]);
const run1 = curator.propose(
  [
    { kind: "procedure", scope: "folder", name: "regenerate-changelog-before-tag", description: "Regenerate the changelog right before tagging", body: ["## Steps", "1. pnpm changes:build", "2. Commit CHANGELOG.md on its own", "3. Then tag"].join("\n"), evidence: ["record:r-regen", `task:${t3.id}#1`, `check:${t3.id}#1`], episode: e1.id, runner: "claude", why: "You asked for this order on T-3; the agent followed it and Feynest saw the release check pass." },
  ],
  [e1],
  place,
);
const e2 = episode("ep-tests", t2, ago(0.6), [], [{ text: "It's Node 24 on CI now, not 22.", ref: "record:r-node" }]);
must("node", store.write("folder", place, { name: "ci-node-version", kind: "fact", description: "CI runs Node 22", body: "The CI image pins Node 22.", author: "agent:panel-codex", learnedBy: "agent:panel-codex", evidence: [ev(t2)] }, ago(40)));
const run2 = curator.propose(
  [{ kind: "fact", scope: "folder", name: "ci-runs-node-24", description: "CI runs Node 24", body: "The CI image pins Node 24, not 22.", evidence: ["record:r-node", `task:${t2.id}#1`], episode: e2.id, runner: "claude", why: "You corrected the agent on T-2; the note it replaces still says 22.", replaces: "ci-node-version" }],
  [e2],
  place,
);
const reviews = reviewItems(curator.snapshot(), workdeskId);
console.log(
  JSON.stringify({
    ok: true,
    tasks: [t1, t2, t3].map((t) => ({ id: t.id, n: t.n })),
    runs: [run0, run1, run2].map((b) => b.items.map((i) => ({ state: i.state, reason: i.validation.reason }))),
    reviews: reviews.items.map((i) => ({ name: i.name, state: i.state, scope: i.scope, quotes: i.quotes.length, tasks: i.tasks })),
  }),
);
