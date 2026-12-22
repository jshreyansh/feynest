import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { capWords, formatReply, pageOf, readBackPreview, speakable, spokenChoices, SPOKEN_WORD_CAP } from "../mobile/app/src/voice/earFormatter.ts";
import { contextualStrings, isBargeIn, matchIntent, type MatchContext } from "../mobile/app/src/voice/intentMatcher.ts";
import { FIRST_MILESTONE_MS, NARRATION_COOLDOWN_MS, Narrator, spokenElapsed, type StepLike } from "../mobile/app/src/voice/narrator.ts";
import { makeAudioBridge, type NativeVoice, type NativeVoiceEvents } from "../mobile/app/modules/feynest-voice/bridge.ts";
import { chooseVoiceMode, LiveCall, type LiveCallDeps, type LiveCallView } from "../mobile/app/src/voice/liveCall.ts";
import { micButtonOf, routeName, stageOf } from "../mobile/app/src/voice/stageState.ts";
import { isRealtimeVoice, OpenAIRealtimeClient, REALTIME_VOICES, testOpenAIKey, toolLabel, type ApprovalOutcome, type OpenAIRealtimeOptions, type RealtimeSocket } from "../mobile/app/src/voice/providers/openaiRealtime.ts";
import { allThreads, buildWorldRadar, diffWorldRadar, finishedBetween, RADAR_TEXT_CHARS, radarText, spokenRadar, spokenThread, threadNamedIn } from "../mobile/app/src/voice/signalPool.ts";
import { conciergeStatus, DEFAULT_GLASSES, mayUsePaidVoice, parseGlasses } from "../mobile/app/src/voice/glassesPrefs.ts";
import { finishTools, lowered, MAX_ENTRIES, putLine, putTool, raised, type Transcript } from "../mobile/app/src/voice/transcript.ts";
import { executeVoiceTool, VOICE_TOOLS, type VoiceToolDeps, type VoiceToolLink, type VoiceView } from "../mobile/app/src/voice/tools.ts";
import type { ChatView } from "../mobile/app/src/link/macLink.ts";
import type { MultiLinkState } from "../mobile/app/src/link/multiHostManager.ts";
import type { MobileApprovalAsk, MobileAsk, MobileQuestionAsk, MobileThread, MobileWorkdesk } from "../shared/mobile-protocol.ts";

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

// ── earFormatter ────────────────────────────────────────────────────────────

test("ear: the verdict comes first, then the gist", () => {
  const r = formatReply("I fixed the login bug. The token now refreshes before it expires.", "success");
  assert.equal(r.verdict, "Done.");
  assert.equal(r.first, "Done. I fixed the login bug. The token now refreshes before it expires.");
  assert.deepEqual(r.more, []);
});

test("ear: a failed or stopped turn says so, whatever the words", () => {
  assert.equal(formatReply("All good so far.", "error").verdict, "Failed.");
  assert.equal(formatReply("", "error").first, "Failed. It didn't finish.");
  assert.equal(formatReply("Halfway there.", "interrupted").verdict, "Stopped.");
});

test("ear: a question back to you, or a blocker, sets the verdict", () => {
  assert.equal(formatReply("Should I deploy to staging or production?").verdict, "Needs you.");
  assert.equal(formatReply("I can't push: the remote rejected the branch.").verdict, "Blocked.");
});

test("ear: the first page is at most two sentences and ~35 words; the rest waits for more", () => {
  const text = "One done. Two done. Three done. Four done. Five done.";
  const r = formatReply(text, "success");
  assert.equal(r.first, "Done. One done. Two done. Say more for the rest.");
  assert.deepEqual(r.more, ["Three done. Four done.", "Five done."]);
  const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ") + ".";
  const r2 = formatReply(long, "success");
  assert.ok(wordCount(r2.first) <= SPOKEN_WORD_CAP + 1, r2.first);
});

test("ear: markdown, links, URLs and paths are made speakable", () => {
  assert.equal(speakable("**Bold** and _soft_ and `npm test`"), "Bold and soft and npm test");
  assert.equal(speakable("See [the docs](https://example.com/x) or https://example.com/a?b=1"), "See the docs or a link");
  assert.equal(speakable("Edited src/voice/earFormatter.ts and ./scripts/run.sh"), "Edited earFormatter and run");
  assert.equal(speakable("Changed package.json"), "Changed package");
});

test("ear: code fences are never read aloud; their existence is", () => {
  const r = formatReply("Here's the fix.\n\n```ts\nconst a = 1;\n```\n", "success");
  assert.equal(r.hadCode, true);
  assert.ok(!r.first.includes("const"));
  assert.equal(r.first, "Done. Here's the fix. There's code on your phone.");
});

test("ear: lists become counted speech, the rest paged", () => {
  const r = formatReply("- Fixed the header\n- Added a test\n- Bumped the version", "success");
  assert.equal(r.first, "Done. Three things. First, fixed the header. Say more for the rest.");
  assert.deepEqual(r.more, ["Second, added a test.", "Third, bumped the version."]);
  assert.equal(pageOf(r, 1), "Second, added a test. Say more for the rest.");
  assert.equal(pageOf(r, 2), "Third, bumped the version.");
  assert.equal(pageOf(r, 3), null);
  assert.equal(pageOf(r, 0), r.first, "repeat reads the first page again");
});

test("ear: helpers", () => {
  assert.equal(capWords("a b c d e", 3), "a b c.");
  assert.equal(readBackPreview("Please run the tests and then deploy the build to staging tonight after dinner"), "Please run the tests and then deploy the build to staging tonight…");
  assert.equal(readBackPreview("Run the tests."), "Run the tests");
  assert.equal(spokenChoices(["Staging", "Production", "Skip"]), "Staging, Production, or Skip");
});

// ── intentMatcher ───────────────────────────────────────────────────────────

const approval: MatchContext = { kind: "approval" };
const deploy: MatchContext = {
  kind: "options",
  multiSelect: false,
  options: [{ label: "Deploy to staging", recommended: true }, { label: "Deploy to production" }, { label: "Wait until tomorrow" }],
};
const checks: MatchContext = { kind: "options", multiSelect: true, options: [{ label: "Lint" }, { label: "Tests" }, { label: "Build" }] };

test("intent: approvals allow only on confirm", () => {
  assert.equal(matchIntent("Confirm", approval).kind, "confirm");
  assert.equal(matchIntent("okay, confirm please", approval).kind, "confirm");
  assert.equal(matchIntent("deny", approval).kind, "deny");
  assert.equal(matchIntent("no", approval).kind, "deny");
  assert.equal(matchIntent("don't allow", approval).kind, "deny");
  assert.equal(matchIntent("cancel", approval).kind, "cancel");
  assert.equal(matchIntent("yes", approval).kind, "yes", "yes is never an allow");
  assert.equal(matchIntent("allow", approval).kind, "yes");
  assert.equal(matchIntent("don't confirm", approval).kind, "unmatched");
});

test("intent: bystander noise is unmatched, never an answer or a confirm", () => {
  for (const noise of [
    "so I told him we'd confirm the meeting tomorrow",
    "two coffees please",
    "yeah I'll be there in five",
    "can you grab me a coffee",
    "the staging area is downstairs next to the lifts",
  ]) {
    assert.equal(matchIntent(noise, approval).kind, "unmatched", noise);
    assert.equal(matchIntent(noise, deploy).kind, "unmatched", noise);
    assert.equal(matchIntent(noise, checks).kind, "unmatched", noise);
  }
});

test("intent: questions take a label, a number or an ordinal", () => {
  assert.deepEqual(matchIntent("Deploy to production", deploy), { kind: "options", indexes: [1] });
  assert.deepEqual(matchIntent("production", deploy), { kind: "options", indexes: [1] });
  assert.deepEqual(matchIntent("option 3", deploy), { kind: "options", indexes: [2] });
  assert.deepEqual(matchIntent("option one", deploy), { kind: "options", indexes: [0] });
  assert.deepEqual(matchIntent("number two", deploy), { kind: "options", indexes: [1] });
  assert.deepEqual(matchIntent("the second one", deploy), { kind: "options", indexes: [1] });
  assert.deepEqual(matchIntent("2", deploy), { kind: "options", indexes: [1] });
  assert.equal(matchIntent("option 7", deploy).kind, "unmatched");
  assert.equal(matchIntent("deploy", deploy).kind, "unmatched", "a word in two labels names neither");
  assert.equal(matchIntent("skip", deploy).kind, "skip");
});

test("intent: yes picks the recommended option, and means nothing without one", () => {
  assert.deepEqual(matchIntent("yes", deploy), { kind: "options", indexes: [0] });
  assert.deepEqual(matchIntent("the recommended one", deploy), { kind: "options", indexes: [0] });
  assert.equal(matchIntent("yes", checks).kind, "yes");
});

test("intent: multi-select takes several options, all or nothing", () => {
  assert.deepEqual(matchIntent("lint and tests", checks), { kind: "options", indexes: [0, 1] });
  assert.deepEqual(matchIntent("option 1, option 3", checks), { kind: "options", indexes: [0, 2] });
  assert.deepEqual(matchIntent("all of them", checks), { kind: "options", indexes: [0, 1, 2] });
  assert.equal(matchIntent("lint and coffee", checks).kind, "unmatched", "one unknown part spoils the phrase");
  assert.equal(matchIntent("lint and tests", { ...checks, multiSelect: false }).kind, "unmatched");
});

test("intent: control words work everywhere", () => {
  for (const ctx of [approval, deploy, checks, { kind: "free_text" } as MatchContext, { kind: "idle" } as MatchContext]) {
    assert.equal(matchIntent("stop", ctx).kind, "stop");
    assert.equal(matchIntent("hold on", ctx).kind, "wait");
    assert.equal(matchIntent("repeat that", ctx).kind, "repeat");
    assert.equal(matchIntent("more", ctx).kind, "more");
    assert.equal(matchIntent("what's it doing?", ctx).kind, "status");
    assert.equal(matchIntent("that's all", ctx).kind, "done");
  }
});

test("intent: free text, read-back and idle", () => {
  assert.deepEqual(matchIntent("use the blue one", { kind: "free_text" }), { kind: "text", text: "use the blue one" });
  assert.equal(matchIntent("skip", { kind: "free_text" }).kind, "skip");
  assert.equal(matchIntent("send it", { kind: "readback" }).kind, "send");
  assert.equal(matchIntent("cancel", { kind: "readback" }).kind, "cancel");
  assert.deepEqual(matchIntent("actually run lint first", { kind: "readback" }), { kind: "text", text: "actually run lint first" });
  assert.deepEqual(matchIntent("run the tests", { kind: "idle" }), { kind: "text", text: "run the tests" });
  assert.equal(matchIntent("   ", { kind: "idle" }).kind, "unmatched");
});

test("intent: barge-in words and contextual strings", () => {
  assert.equal(isBargeIn("stop"), true);
  assert.equal(isBargeIn("wait"), true);
  assert.equal(isBargeIn("hold on"), true);
  assert.equal(isBargeIn("confirm"), false);
  assert.equal(isBargeIn("the build is still going"), false);
  const s = contextualStrings(deploy);
  assert.equal(s[0], "Deploy to staging");
  assert.ok(s.includes("option 3") && s.includes("skip") && s.includes("stop"));
  assert.ok(contextualStrings(approval).includes("confirm"));
  assert.equal(new Set(s).size, s.length);
});

// ── narrator ────────────────────────────────────────────────────────────────

const plan = (active: number, texts = ["Read the code", "Run the tests", "Write the fix"]): StepLike[] =>
  texts.map((text, i) => ({ text, status: i < active ? "done" : i === active ? "active" : "pending" }));

test("narrator: nothing before 8 s, then one milestone", () => {
  const n = new Narrator();
  n.turnStarted(0);
  assert.equal(n.tick(FIRST_MILESTONE_MS - 1, plan(0)), null);
  assert.equal(n.tick(FIRST_MILESTONE_MS, plan(0)), "Step 1 of 3: Read the code.");
  assert.equal(n.tick(FIRST_MILESTONE_MS + 30_000, plan(0)), null, "the same step isn't said twice");
});

test("narrator: unprompted lines keep a 20 s cooldown", () => {
  const n = new Narrator();
  n.turnStarted(0);
  assert.ok(n.tick(10_000, plan(0)));
  assert.equal(n.tick(10_000 + NARRATION_COOLDOWN_MS - 1, plan(1)), null);
  assert.equal(n.tick(10_000 + NARRATION_COOLDOWN_MS, plan(1)), "Step 2 of 3: Run the tests.");
  // Any spoken line (a reply, a prompt) restarts the cooldown.
  n.spoke(40_000);
  assert.equal(n.tick(50_000, plan(2)), null);
  assert.equal(n.tick(60_000, plan(2)), "Step 3 of 3: Write the fix.");
});

test("narrator: no plan, no turn, no line", () => {
  const n = new Narrator();
  assert.equal(n.tick(60_000, plan(0)), null);
  n.turnStarted(0);
  assert.equal(n.tick(60_000, null), null);
  n.turnEnded();
  assert.equal(n.tick(120_000, plan(1)), null);
});

test("narrator: what's it doing is answered with elapsed time", () => {
  const n = new Narrator();
  assert.equal(n.status(0, null, false), "Nothing's running right now.");
  n.turnStarted(1_000);
  assert.equal(n.status(66_000, plan(1), false), "1 minute 5 seconds in. Step 2 of 3: Run the tests.");
  assert.equal(n.status(13_000, null, false), "Still working, 12 seconds in.");
  assert.equal(n.status(13_000, plan(1), true), "It's waiting for you.");
  assert.equal(spokenElapsed(1_000), "1 second");
  assert.equal(spokenElapsed(120_000), "2 minutes");
  assert.equal(spokenElapsed(3_780_000), "1 hour 3 minutes");
});

// ── whole-app phrases ───────────────────────────────────────────────────────

test("intent: what's running and what's waiting are whole-app questions, wherever they're said", () => {
  const idle: MatchContext = { kind: "idle" };
  for (const s of ["What's running?", "what is running right now", "Who's working?", "is anything running"]) assert.equal(matchIntent(s, idle).kind, "running", s);
  for (const s of ["What's waiting?", "What's waiting for me?", "who needs me", "is anything waiting on me"]) assert.equal(matchIntent(s, idle).kind, "waiting", s);
  assert.equal(matchIntent("status", idle).kind, "status");
  assert.equal(matchIntent("what's running", { kind: "approval" }).kind, "running");
  assert.equal(matchIntent("what's running the build so slowly", idle).kind, "text");
});

test("intent: an offer takes yes or no, and never turns into a confirmation", () => {
  const offer: MatchContext = { kind: "offer" };
  assert.equal(matchIntent("yes please", offer).kind, "yes");
  assert.equal(matchIntent("go through them", offer).kind, "yes");
  assert.equal(matchIntent("not that", offer).kind, "no");
  assert.equal(matchIntent("confirm", offer).kind, "text");
});

// ── a made-up world: two Macs, three workdesks ──────────────────────────────

const mkThread = (terminalId: string, name: string, over: Partial<MobileThread> = {}): MobileThread => ({
  terminalId,
  workdeskId: "wd-a",
  workdeskName: "Tacit dev",
  name,
  agent: "claude",
  isManager: false,
  chat: true,
  running: true,
  busy: false,
  openAsks: 0,
  ...over,
});
const mkDesk = (workdeskId: string, name: string, threads: MobileThread[], counts: Partial<MobileWorkdesk["taskCounts"]> = {}): MobileWorkdesk => ({
  workdeskId,
  name,
  active: false,
  managerId: null,
  folders: [
    { folderId: `${workdeskId}-tree`, projectName: "side", isPrimary: false },
    { folderId: `${workdeskId}-main`, projectName: "main", isPrimary: true },
  ],
  threads,
  taskCounts: { needs: 0, working: 0, next: 0, done: 0, total: 0, ...counts },
  artifactCount: 0,
  noteCount: 0,
  openAsks: 0,
});
const mkDevice = (macId: string, displayName: string, over: Record<string, unknown>) => ({ macId, displayName, online: true, workdesksLoaded: true, workdesks: [], asks: [], tasksByWorkdesk: {}, ...over });
const mkState = (devices: unknown[], chats: Record<string, unknown> = {}): MultiLinkState => ({ devices, activeDeviceId: "mac-1", chats }) as unknown as MultiLinkState;

const askQuestion = (terminalId: string, requestId: string, over: Partial<MobileQuestionAsk> = {}): MobileQuestionAsk => ({
  kind: "question",
  terminalId,
  requestId,
  at: "2026-12-22T10:00:00Z",
  questions: [{ id: "q1", header: "DB", question: "Which database?", options: [{ label: "Postgres" }, { label: "SQLite" }], multiSelect: false, allowOther: false }],
  secret: false,
  ...over,
});
const askApproval = (terminalId: string, requestId: string, over: Partial<MobileApprovalAsk> = {}): MobileApprovalAsk => ({
  kind: "approval",
  terminalId,
  requestId,
  at: "2026-12-22T10:01:00Z",
  toolName: "Bash",
  readBack: "Run the tests.",
  detail: "pnpm test",
  risk: null,
  allowVia: ["voice", "tap", "face_id"],
  ...over,
});

const EMPTY_VIEW: ChatView = { messages: [], running: false, asks: [], activity: null, pending: [], loaded: true };
const PLAN = { plan: [{ text: "Read the code", status: "done" }, { text: "Fix the login test", status: "active" }], jobs: [], tasks: [] };

function world(asks1: MobileAsk[] = [], asks2: MobileAsk[] = [], over: { busy?: boolean; reply?: string } = {}): MultiLinkState {
  const busy = over.busy ?? true;
  return mkState(
    [
      mkDevice("mac-1", "MacBook Pro", {
        workdesks: [
          mkDesk("wd-a", "Tacit dev", [
            mkThread("t-mgr", "## Tacit dev manager", { isManager: true, busy, lastReply: over.reply }),
            mkThread("t-qa", "QA reviewer", { lastReply: "All **42** tests pass.", lastAt: "2026-12-22T09:00:00Z" }),
            // Terminal mode: `busy` means nothing, only what the Mac tracked does.
            mkThread("t-term", "Codex", { agent: "codex", chat: false, busy: true, terminalActivity: "idle" }),
          ], { needs: 1, next: 2 }),
          mkDesk("wd-b", "Marketing", [mkThread("t-copy", "Copywriter")]),
        ],
        asks: asks1,
        tasksByWorkdesk: {
          "wd-a": {
            loaded: true,
            items: [
              { id: "1", n: 1, workdeskId: "wd-a", title: "Polish", column: "next", openRequests: 0 },
              { id: "2", n: 2, workdeskId: "wd-a", title: "Pick a name", column: "needs", openRequests: 1 },
              { id: "3", n: 3, workdeskId: "wd-a", title: "Old", column: "done", openRequests: 0 },
            ],
          },
        },
      }),
      mkDevice("mac-2", "Mac mini", { workdesks: [mkDesk("wd-c", "Shop", [mkThread("t-shop", "Shop manager", { isManager: true, agent: "codex" })])], asks: asks2 }),
    ],
    { "t-mgr": { ...EMPTY_VIEW, running: busy, activity: busy ? PLAN : null } },
  );
}

// ── signalPool ──────────────────────────────────────────────────────────────

test("radar: every Mac, workdesk, thread, ask and open task is in it", () => {
  const r = buildWorldRadar(world([askQuestion("t-copy", "r1")], [askApproval("t-shop", "r2", { risk: "deploy", allowVia: ["face_id"] })]));
  assert.deepEqual(r.devices.map((d) => [d.name, d.workdesks.map((w) => w.name)]), [["MacBook Pro", ["Tacit dev", "Marketing"]], ["Mac mini", ["Shop"]]]);
  const by = Object.fromEntries(allThreads(r).map((t) => [t.terminalId, t]));
  assert.equal(by["t-mgr"].name, "Tacit dev manager");
  assert.equal(by["t-mgr"].status, "working");
  assert.equal(by["t-mgr"].step, "Fix the login test");
  assert.equal(by["t-qa"].status, "done");
  assert.equal(by["t-qa"].lastReply, "All 42 tests pass.");
  assert.equal(by["t-term"].status, "idle", "a terminal's busy flag isn't trusted");
  assert.equal(by["t-copy"].status, "waiting");
  assert.equal(by["t-shop"].status, "waiting");
  assert.deepEqual(r.asks.map((a) => [a.macId, a.name, a.settle]), [["mac-1", "Copywriter", "voice"], ["mac-2", "Shop manager", "face_id"]]);
  assert.deepEqual(r.totals, { working: 1, waiting: 2, done: 1, idle: 1, asks: 2, openTasks: 3 });
});

test("radar: a Mac that's offline isn't counted as running", () => {
  const s = world();
  (s.devices[0] as { online: boolean }).online = false;
  const r = buildWorldRadar(s);
  assert.equal(r.totals.working, 0);
  assert.equal(spokenRadar(r, "running"), "Nothing's running. MacBook Pro is offline.");
});

test("radar: the text for the model has ids and stays small, however many threads there are", () => {
  const small = radarText(buildWorldRadar(world([askQuestion("t-copy", "r1")])));
  for (const want of ["[wd-a]", "[t-mgr]", "[r1]", "Postgres | SQLite", "Fix the login test"]) assert.ok(small.includes(want), want);
  assert.ok(small.length < 1_400, `${small.length}`);
  const s = world([askQuestion("t-copy", "r1")]);
  (s.devices[0].workdesks[0].threads as MobileThread[]).push(...Array.from({ length: 80 }, (_, i) => mkThread(`t-${i}`, `Worker ${i}`, { lastReply: "word ".repeat(80) })));
  const big = radarText(buildWorldRadar(s));
  assert.ok(big.length <= RADAR_TEXT_CHARS, `${big.length}`);
  assert.match(big, /ASK question from Copywriter/);
  assert.match(big, /\d+ more not listed\./);
});

test("radar diff: nothing changed, nothing said", () => {
  assert.deepEqual(diffWorldRadar(buildWorldRadar(world()), buildWorldRadar(world())), []);
});

test("radar diff: a finish, a new ask and a settled ask are one line each", () => {
  const before = buildWorldRadar(world());
  const finished = buildWorldRadar(world([], [], { busy: false, reply: "Login is\nfixed." }));
  assert.deepEqual(diffWorldRadar(before, finished), ["Tacit dev manager in Tacit dev finished: Login is fixed."]);
  assert.deepEqual(finishedBetween(before, finished).map((t) => t.terminalId), ["t-mgr"]);

  const asked = buildWorldRadar(world([askQuestion("t-copy", "r1")]));
  const lines = diffWorldRadar(before, asked);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Copywriter in Marketing asks: Which database\? Options: Postgres, SQLite\..*\[r1\]$/);
  assert.equal(finishedBetween(before, asked).length, 0);
  assert.deepEqual(diffWorldRadar(asked, before), ["Copywriter in Marketing: its question was settled."]);
});

test("radar diff: going offline is one line, and a Mac's first load isn't news", () => {
  const s = world([], [], { busy: false });
  (s.devices[0] as { online: boolean }).online = false;
  assert.deepEqual(diffWorldRadar(buildWorldRadar(world()), buildWorldRadar(s)), ["MacBook Pro went offline."]);
  const empty = world();
  (empty.devices[1] as { workdesks: unknown[] }).workdesks = [];
  assert.deepEqual(diffWorldRadar(buildWorldRadar(empty), buildWorldRadar(world())), []);
});

test("radar: spoken answers cover every workdesk", () => {
  const r = buildWorldRadar(world([askQuestion("t-copy", "r1")], [askApproval("t-shop", "r2")]));
  assert.equal(spokenRadar(r, "running"), "One running. Tacit dev manager in Tacit dev, on Fix the login test.");
  assert.equal(spokenRadar(r, "waiting"), "Two waiting for you. Copywriter in Marketing asks: Which database? Shop manager in Shop needs permission: Run the tests.");
  assert.equal(spokenRadar(r, "status"), `${spokenRadar(r, "waiting")} ${spokenRadar(r, "running")}`);
  assert.equal(spokenRadar(buildWorldRadar(world([], [], { busy: false })), "status"), "All quiet. Nothing's running, and nothing's waiting for you.");
  assert.equal(spokenRadar(buildWorldRadar(mkState([])), "status"), "No Mac is paired yet.");
});

test("radar: a thread is found by name only when one matches", () => {
  const r = buildWorldRadar(world());
  assert.equal(threadNamedIn(r, "what's the QA reviewer up to?")?.terminalId, "t-qa");
  assert.equal(threadNamedIn(r, "what's for lunch"), null);
  assert.match(spokenThread(threadNamedIn(r, "qa reviewer")!, "All tests pass.").first, /^QA reviewer in Tacit dev\. Done\. All tests pass\./);
});

// ── tools ───────────────────────────────────────────────────────────────────

function rig(state: MultiLinkState, views: Record<string, Partial<ChatView>> = {}, opens = true) {
  const shown: VoiceView[] = [];
  const calls: Array<[string, string, ...unknown[]]> = [];
  const linkFor = (macId: string): VoiceToolLink | null => {
    if (!state.devices.some((d) => d.macId === macId)) return null;
    return {
      chat: (id: string) => ({ ...EMPTY_VIEW, ...views[id] }),
      openChat: (id: string) => {
        calls.push([macId, "openChat", id]);
        views[id] = { ...views[id], loaded: true };
      },
      say: (id: string, text: string, via: string) => (calls.push([macId, "say", id, text, via]), true),
      answer: (ask: MobileQuestionAsk, answers: unknown, via: string) => void calls.push([macId, "answer", ask.requestId, answers, via]),
      createTask: (wd: string, title: string, body?: string) => (calls.push([macId, "createTask", wd, title, body]), true),
      loadTasks: (wd: string) => void calls.push([macId, "loadTasks", wd]),
      loadSchedules: (wd: string) => void calls.push([macId, "loadSchedules", wd]),
      loadArtifacts: (wd: string) => void calls.push([macId, "loadArtifacts", wd]),
      startTask: (wd: string, id: string) => (calls.push([macId, "startTask", wd, id]), true),
      spawnAgent: async (o: Record<string, unknown>) => (calls.push([macId, "spawnAgent", o]), mkThread("t-new", "Fresh")),
      // Not part of what a tool may reach; here to prove nothing does.
      allowByVoice: () => void calls.push([macId, "allowByVoice", ""]),
      deny: () => void calls.push([macId, "deny", ""]),
    } as unknown as VoiceToolLink;
  };
  const deps: VoiceToolDeps = { state: () => state, linkFor, navigate: (v) => (shown.push(v), opens), wait: async () => {} };
  return { calls, shown, run: (name: string, args: unknown) => executeVoiceTool(name, args, deps) };
}

test("tools: every definition is a strict object schema with a handler", async () => {
  const { run } = rig(world());
  assert.deepEqual(VOICE_TOOLS.map((t) => t.name).sort(), ["answer_question", "create_task", "handle_approval", "list_artifacts", "list_devices", "list_schedules", "list_tasks", "list_threads", "list_workdesks", "message_thread", "read_thread_summary", "start_new_thread", "start_task", "switch_view"]);
  for (const t of VOICE_TOOLS) {
    assert.equal(t.parameters.additionalProperties, false);
    for (const r of t.parameters.required) assert.ok(r in t.parameters.properties, `${t.name}.${r}`);
    assert.doesNotMatch(String((await run(t.name, {})).error ?? ""), /no tool called/);
  }
  assert.match(String((await run("rm_rf", {})).error), /no tool called/);
});

test("tools: reading a busy thread loads it and never says anything to it", async () => {
  const views: Record<string, Partial<ChatView>> = {
    "t-mgr": { loaded: false, running: true, activity: PLAN as unknown as ChatView["activity"], messages: [{ role: "user", id: "u", text: "Fix login" }, { role: "assistant", id: "a", done: true, parts: [{ type: "text", text: "On **it**." }] }] as unknown as ChatView["messages"] },
  };
  const { calls, run } = rig(world(), views);
  const r = await run("read_thread_summary", { terminalId: "t-mgr" });
  assert.deepEqual(calls, [["mac-1", "openChat", "t-mgr"]]);
  assert.equal(r.status, "working");
  assert.deepEqual(r.plan, { done: 1, total: 2, now: "Fix the login test" });
  assert.deepEqual(r.messages, [{ from: "user", text: "Fix login" }, { from: "agent", text: "On it." }]);
});

test("tools: tasks that need you come first, done ones are left out", async () => {
  const { run } = rig(world());
  const r = await run("list_tasks", {});
  assert.equal(r.openTasks, 2);
  assert.deepEqual((r.tasks as Array<{ title: string }>).map((t) => t.title), ["Pick a name", "Polish"]);
  assert.match(String((await run("list_tasks", { workdeskId: "nope" })).error), /No workdesk/);
});

test("tools: a list that didn't load is named, not taken as empty", async () => {
  const s = world();
  (s.devices[0] as { tasksByWorkdesk: unknown }).tasksByWorkdesk = {};
  const { calls, run } = rig(s);
  assert.deepEqual((await run("list_tasks", {})).couldNotRead, ["Tacit dev on MacBook Pro"]);
  assert.deepEqual(calls, [["mac-1", "loadTasks", "wd-a"]]);
});

test("tools: an answer goes to that ask, on the Mac that has it", async () => {
  // The same request id on both Macs.
  const { calls, run } = rig(world([askQuestion("t-copy", "r1")], [askQuestion("t-shop", "r1")]));
  const r = await run("answer_question", { terminalId: "t-shop", requestId: "r1", answers: [{ values: ["postgres"] }] });
  assert.equal(r.answered, true);
  assert.deepEqual(calls, [["mac-2", "answer", "r1", { q1: ["Postgres"] }, "voice"]]);
});

test("tools: a wrong, missing, stale or secret answer sends nothing", async () => {
  const { calls, run } = rig(world([askQuestion("t-copy", "r1"), askQuestion("t-qa", "r2", { secret: true })]));
  assert.match(String((await run("answer_question", { terminalId: "t-copy", requestId: "r1", answers: { q1: ["Oracle"] } })).error), /isn't one of the options/);
  assert.match(String((await run("answer_question", { terminalId: "t-copy", requestId: "r1", answers: [] })).error), /No answer for/);
  assert.match(String((await run("answer_question", { terminalId: "t-copy", requestId: "gone", answers: ["Postgres"] })).error), /isn't open any more/);
  assert.equal((await run("answer_question", { terminalId: "t-qa", requestId: "r2", answers: ["Postgres"] })).answered, false);
  assert.deepEqual(calls, []);
});

test("tools: new work starts a clean thread in the workdesk's main folder, and tasks land on its board", async () => {
  const { calls, run } = rig(world());
  const r = await run("start_new_thread", { workdeskId: "Shop", agent: "codex", prompt: "Fix the cart", name: "Cart" });
  assert.equal(r.started, true);
  assert.deepEqual(calls.pop(), ["mac-2", "spawnAgent", { workdeskId: "wd-c", folderId: "wd-c-main", agent: "codex", prompt: "Fix the cart", name: "Cart" }]);
  assert.match(String((await run("start_new_thread", { workdeskId: "wd-c", agent: "bash", prompt: "x" })).error), /agent must be/);
  assert.equal((await run("create_task", { workdeskId: "wd-b", title: "Write the post" })).created, true);
  assert.deepEqual(calls.pop(), ["mac-1", "createTask", "wd-b", "Write the post", undefined]);
  assert.equal(calls.length, 0);
});

test("tools: a busy thread is never messaged without a go-ahead", async () => {
  const { calls, run } = rig(world());
  const r = await run("message_thread", { terminalId: "t-mgr", message: "Also do the footer" });
  assert.deepEqual(r, {
    sent: false,
    busy: true,
    warning: "Tacit dev manager is currently working on Fix the login test. Ask the user whether to send anyway or start a new thread instead.",
  });
  assert.equal((await run("message_thread", { terminalId: "t-mgr", message: "x", confirmBusy: "true" })).sent, false, "only a real true counts");
  assert.deepEqual(calls, []);
  assert.equal((await run("message_thread", { terminalId: "t-mgr", message: "Also do the footer", confirmBusy: true })).sent, true);
  assert.deepEqual(calls, [["mac-1", "say", "t-mgr", "Also do the footer", "voice"]]);
});

test("tools: the guard also trusts the open chat, a waiting ask, and terminal mode", async () => {
  const { calls, run } = rig(world([askQuestion("t-copy", "r1")]), { "t-qa": { running: true } });
  assert.equal((await run("message_thread", { terminalId: "t-qa", message: "hi" })).busy, true);
  assert.equal((await run("message_thread", { terminalId: "t-copy", message: "hi" })).waiting, true);
  assert.match(String((await run("message_thread", { terminalId: "t-term", message: "hi", confirmBusy: true })).warning), /terminal mode/);
  assert.deepEqual(calls, []);
  assert.equal((await run("message_thread", { terminalId: "t-shop", message: "hi" })).sent, true);
  assert.deepEqual(calls, [["mac-2", "say", "t-shop", "hi", "voice"]]);
});

test("tools: a permission is never settled by the model, risky or not", async () => {
  const { calls, run } = rig(world([askApproval("t-qa", "ok"), askApproval("t-copy", "risky", { risk: "delete" }), askApproval("t-mgr", "tap", { allowVia: ["tap", "face_id"] })]));
  for (const action of ["allow", "deny"]) {
    const ok = await run("handle_approval", { terminalId: "t-qa", requestId: "ok", action });
    assert.equal(ok.handoffToLocalConfirm, true);
    assert.equal("allowed" in ok, false);
  }
  for (const [terminalId, requestId] of [["t-copy", "risky"], ["t-mgr", "tap"]]) {
    const r = await run("handle_approval", { terminalId, requestId, action: "allow" });
    assert.equal(r.allowed, false);
    assert.equal(r.needsFaceId, true);
    assert.match(String(r.spoken), /needs Face ID on your phone\.$/);
    assert.equal("handoffToLocalConfirm" in r, false);
  }
  assert.deepEqual(calls, []);
});

// ── every device: Production and Dev on one Mac, and one that's away ─────────

const HOUR = 3_600_000;
const mkSchedule = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  id, workdeskId: "wd-p", title, enabled: true, cadenceLabel: "Every weekday", nextRunAt: null, lastRunAt: null, lastRunStatus: null, ...over,
});

function fleet(): MultiLinkState {
  const prod = mkDesk("wd-p", "Launch", [mkThread("t-pm", "Launch manager", { workdeskId: "wd-p", isManager: true, busy: true }), mkThread("t-pw", "Writer", { workdeskId: "wd-p" })], { needs: 1, working: 1 });
  prod.active = true;
  prod.managerId = "t-pm";
  prod.artifactCount = 2;
  return mkState([
    mkDevice("mac-1", "Air", {
      channel: "prod",
      workdesks: [prod, mkDesk("wd-q", "Ideas", [])],
      asks: [askQuestion("t-pw", "r1")],
      tasksByWorkdesk: {
        "wd-p": {
          loaded: true,
          items: [
            { id: "a1", n: 3, workdeskId: "wd-p", title: "Ship the page", column: "next", openRequests: 0 },
            { id: "a2", n: 4, workdeskId: "wd-p", title: "Fix the video", column: "working", ownerName: "Writer", openRequests: 0 },
            { id: "a3", n: 5, workdeskId: "wd-p", title: "Old one", column: "done", openRequests: 0 },
          ],
        },
        "wd-q": { loaded: true, items: [] },
      },
      schedulesByWorkdesk: {
        "wd-p": {
          loaded: true,
          items: [
            mkSchedule("s1", "Paused sweep", { enabled: false, nextRunAt: Date.now() + HOUR, pausedReason: "Failed twice" }),
            mkSchedule("s2", "Nightly QA", { nextRunAt: Date.now() + 3 * HOUR, lastRunAt: Date.now() - 2 * HOUR, lastRunStatus: "clean" }),
          ],
        },
        "wd-q": { loaded: true, items: [] },
      },
      artifactsByWorkdesk: {
        "wd-p": {
          loaded: true,
          items: [
            { key: "k1", id: "1", workdeskId: "wd-p", title: "Older deck", kind: "slides", version: 1, updatedAt: "2026-12-20T10:00:00Z", placeLabel: "", hasThumbnail: false },
            { key: "k2", id: "2", workdeskId: "wd-p", title: "Launch plan", kind: "markdown", version: 1, updatedAt: "2026-12-22T10:00:00Z", placeLabel: "", hasThumbnail: false },
          ],
        },
      },
    }),
    mkDevice("mac-1d", "Air", { channel: "dev", workdesks: [mkDesk("wd-d", "Tacit dev", [mkThread("t-dm", "Dev manager", { workdeskId: "wd-d", isManager: true })])] }),
    mkDevice("mac-3", "Studio", { channel: "prod", online: false, lastSeenAt: "2026-12-21T10:00:00Z", workdesks: [mkDesk("wd-s", "Shop", [mkThread("t-s", "Shop manager", { workdeskId: "wd-s", isManager: true, busy: true })])] }),
  ]);
}

test("radar: the first lines say how many devices there are, and which are Production and Dev", () => {
  const r = buildWorldRadar(fleet());
  assert.deepEqual(r.devices.map((d) => [d.channel, d.online, d.active, d.waitingCount, d.scheduleCount]), [["prod", true, true, 1, 2], ["dev", true, false, 0, 0], ["prod", false, false, 0, 0]]);
  assert.equal(r.devices[0].artifactCount, 2);
  assert.equal(r.devices[2].lastSeenAt, "2026-12-21T10:00:00Z");
  assert.deepEqual(r.devices[0].workdesks.map((w) => [w.name, w.active]), [["Launch", true], ["Ideas", false]]);
  const head = radarText(r).split("\n").slice(0, 3).join("\n");
  assert.match(head, /Devices \(3 paired, 2 online\)/);
  assert.match(head, /Air \[mac-1\] \(Production, active, 2 workdesks\)/);
  assert.match(head, /Air \[mac-1d\] \(Dev, 1 workdesk\)/);
  assert.match(head, /Studio \[mac-3\] \(Production, OFFLINE, 1 workdesk\)/);
});

test("tools: list_devices tells Production from Dev, online from away, and names the active one", async () => {
  const { calls, run } = rig(fleet());
  const r = await run("list_devices", {});
  assert.deepEqual([r.paired, r.online, r.production, r.dev], [3, 2, 2, 1]);
  const devices = r.devices as Array<Record<string, unknown>>;
  assert.deepEqual(devices.map((d) => [d.macId, d.channel, d.online, d.active]), [["mac-1", "prod", true, true], ["mac-1d", "dev", true, false], ["mac-3", "prod", false, false]]);
  assert.equal(devices[0].waitingCount, 1);
  assert.deepEqual(calls, [], "reading the fleet disturbs nothing");
});

test("tools: list_workdesks covers every device, or the one that's named", async () => {
  const { run } = rig(fleet());
  const all = await run("list_workdesks", {});
  assert.equal(all.count, 4);
  const launch = (all.workdesks as Array<Record<string, unknown>>)[0];
  assert.deepEqual([launch.name, launch.active, launch.threadCount, launch.workingCount, launch.waitingCount, launch.scheduleCount], ["Launch", true, 2, 1, 1, 2]);
  const names = async (macId: string) => ((await run("list_workdesks", { macId })).workdesks as Array<{ name: string }>).map((w) => w.name);
  assert.deepEqual(await names("dev"), ["Tacit dev"], "one Dev app, so its channel is enough");
  assert.deepEqual(await names("mac-3"), ["Shop"]);
  assert.ok((await run("list_workdesks", { macId: "production" })).error, "two Production apps: it has to ask which");
  assert.ok((await run("list_workdesks", { macId: "nope" })).error);
});

test("tools: list_threads puts what needs you first, filters by status, and flags stale ones", async () => {
  const { run } = rig(fleet());
  const all = await run("list_threads", {});
  assert.deepEqual((all.threads as Array<{ terminalId: string }>).slice(0, 2).map((t) => t.terminalId), ["t-pw", "t-pm"]);
  assert.deepEqual(all.lastKnownOnly, ["Studio"]);
  const waiting = await run("list_threads", { status: "waiting" });
  assert.deepEqual((waiting.threads as Array<{ terminalId: string }>).map((t) => t.terminalId), ["t-pw"]);
  const dev = await run("list_threads", { macId: "mac-1d" });
  assert.deepEqual((dev.threads as Array<{ terminalId: string }>).map((t) => t.terminalId), ["t-dm"]);
});

test("tools: list_schedules says when in words, paused ones last, and names what it couldn't read", async () => {
  const { calls, run } = rig(fleet());
  const r = await run("list_schedules", { workdeskId: "wd-p" });
  const [first, second] = r.schedules as Array<Record<string, unknown>>;
  assert.deepEqual([first.name, first.nextRun, first.lastRun, first.lastStatus], ["Nightly QA", "in 3 hours", "2 hours ago", "clean"]);
  assert.deepEqual([second.enabled, second.nextRun, second.pausedReason], [false, null, "Failed twice"]);
  assert.equal("couldNotRead" in r, false);
  assert.deepEqual(calls, []);
  assert.deepEqual((await run("list_schedules", { macId: "mac-1d" })).couldNotRead, ["Tacit dev on Air (Dev)"]);
  assert.deepEqual(calls, [["mac-1d", "loadSchedules", "wd-d"]]);
});

test("tools: list_artifacts is newest first, and doesn't ask a workdesk that has none", async () => {
  const { calls, run } = rig(fleet());
  const r = await run("list_artifacts", {});
  assert.deepEqual((r.artifacts as Array<{ title: string; kind: string }>).map((a) => [a.title, a.kind]), [["Launch plan", "markdown"], ["Older deck", "slides"]]);
  assert.deepEqual(calls, []);
});

test("tools: start_task goes to the Mac that has it, once, and never to one that's away", async () => {
  const { calls, run } = rig(fleet());
  for (const taskId of ["a1", "#3", "Ship the page"]) {
    assert.equal((await run("start_task", { workdeskId: "wd-p", taskId })).started, true, taskId);
    assert.deepEqual(calls.pop(), ["mac-1", "startTask", "wd-p", "a1"]);
  }
  const working = await run("start_task", { workdeskId: "wd-p", taskId: "a2" });
  assert.equal(working.started, false);
  assert.match(String(working.warning), /already being worked on by Writer/);
  assert.match(String((await run("start_task", { workdeskId: "wd-p", taskId: "a3" })).warning), /already closed/);
  assert.ok((await run("start_task", { workdeskId: "wd-p", taskId: "zzz" })).error);
  assert.match(String((await run("start_task", { workdeskId: "wd-s", taskId: "1" })).error), /Studio is offline/);
  assert.deepEqual(calls, []);
});

test("tools: switch_view opens a device, a workdesk's manager or a thread, and says nothing to an agent", async () => {
  const { calls, shown, run } = rig(fleet());
  assert.equal((await run("switch_view", { macId: "dev" })).opened, true);
  assert.equal((await run("switch_view", { workdeskId: "Launch" })).workdesk, "Launch");
  assert.equal((await run("switch_view", { terminalId: "t-pw" })).thread, "Writer");
  assert.deepEqual(shown, [
    { macId: "mac-1d", workdeskId: "wd-d", terminalId: "t-dm" },
    { macId: "mac-1", workdeskId: "wd-p", terminalId: "t-pm" },
    { macId: "mac-1", workdeskId: "wd-p", terminalId: "t-pw" },
  ]);
  assert.match(String((await run("switch_view", { macId: "mac-3" })).note), /offline/);
  assert.ok((await run("switch_view", {})).error);
  assert.deepEqual(calls, []);
  assert.ok((await rig(fleet(), {}, false).run("switch_view", { macId: "dev" })).error, "it doesn't claim to have opened what didn't open");
});

// ── settings and what an alert may cost ─────────────────────────────────────

test("config: alerts stay on the free voice unless that was plainly turned off", () => {
  assert.equal(DEFAULT_GLASSES.announceFreeOnly, true);
  assert.equal(DEFAULT_GLASSES.ringMe, false);
  // Saved before the setting existed, broken, or the wrong type.
  for (const raw of [null, "", "{oops", "null", "{}", '{"ringMe":true}', '{"announceFreeOnly":"no"}', '{"announceFreeOnly":0}']) assert.equal(parseGlasses(raw).announceFreeOnly, true, String(raw));
  const off = parseGlasses('{"announceFreeOnly":false,"ringMe":true,"realtimeTier":"full"}');
  assert.deepEqual([off.announceFreeOnly, off.ringMe, off.realtimeTier], [false, true, "full"]);
});

test("config: an incoming ask can't open a paid call; a tap on Talk can", () => {
  assert.equal(mayUsePaidVoice("ring", { announceFreeOnly: true }), false);
  assert.equal(mayUsePaidVoice("ring", { announceFreeOnly: false }), true);
  assert.equal(mayUsePaidVoice("talk", { announceFreeOnly: true }), true);
  assert.equal(mayUsePaidVoice("talk", { announceFreeOnly: false }), true);
});

test("config: the Settings row says what would really speak", () => {
  const on = { ...DEFAULT_GLASSES, ringMe: true };
  assert.equal(conciergeStatus(on, true), "OpenAI Mini · Auto-announce Free");
  assert.equal(conciergeStatus({ ...on, announceFreeOnly: false, realtimeTier: "full" }, true), "OpenAI Full · Auto-announce On");
  assert.equal(conciergeStatus({ ...DEFAULT_GLASSES, provider: "apple" }, true), "Apple Built-in · Auto-announce Off");
  assert.equal(conciergeStatus(on, false), "Apple Built-in · Auto-announce Free", "no key, so no OpenAI");
});

// ── the conversation on screen ──────────────────────────────────────────────

test("transcript: a phrase heard again rewrites its own line, and empty ones add nothing", () => {
  let t: Transcript = [];
  t = putLine(t, { id: "y1", kind: "you", text: "what's", at: 1 });
  t = putLine(t, { id: "y1", kind: "you", text: "what's running?", at: 2 });
  t = putLine(t, { id: "a1", kind: "agent", text: "  ", at: 3 });
  assert.deepEqual(t, [{ id: "y1", kind: "you", text: "what's running?", at: 1 }]);
  assert.equal(putLine(t, { id: "y1", kind: "you", text: "what's running?", at: 4 }), t, "nothing new, so nothing re-renders");
});

test("transcript: your words that arrive late still sit above the reply to them", () => {
  let t: Transcript = putLine([], { id: "a0", kind: "agent", text: "Hello.", at: 10 });
  t = putLine(t, { id: "a1", kind: "agent", text: "One is running.", at: 30 });
  t = putLine(t, { id: "y1", kind: "you", text: "What's running?", at: 40 }, 20);
  assert.deepEqual(t.map((e) => e.id), ["a0", "y1", "a1"]);
});

test("transcript: tools show in order, then as done, and a long call keeps its newest lines", () => {
  let t: Transcript = putTool(putLine([], { id: "y1", kind: "you", text: "Hi", at: 1 }), "k1", "Checking tasks…", 2);
  assert.deepEqual(t[1], { id: "k1", kind: "tool", label: "Checking tasks…", done: false, at: 2 });
  t = finishTools(t);
  assert.equal(t[1].kind === "tool" && t[1].done, true);
  assert.equal(finishTools(t), t);
  for (let i = 0; i < MAX_ENTRIES + 5; i++) t = putLine(t, { id: `n${i}`, kind: "agent", text: `${i}`, at: 10 + i });
  assert.equal(t.length, MAX_ENTRIES);
  assert.equal(t.at(-1)!.id, `n${MAX_ENTRIES + 4}`);
});

test("detent: orb, half and full, one step at a time", () => {
  assert.deepEqual([raised("orb"), raised("half"), raised("full")], ["half", "full", "full"]);
  assert.deepEqual([lowered("full"), lowered("half"), lowered("orb")], ["half", "orb", "orb"]);
});

// ── OpenAI Realtime ─────────────────────────────────────────────────────────

const flush = () => new Promise<void>((r) => setImmediate(r));

function call(over: Partial<OpenAIRealtimeOptions> = {}) {
  const sent: Array<Record<string, any>> = [];
  const audio = { played: [] as string[], flushed: 0, stopped: 0, mic: (_: string) => {} };
  const opened: { url?: string; headers?: Record<string, string>; closed?: boolean } = {};
  const closed: Array<string | null> = [];
  const socket: RealtimeSocket = {
    send: (d) => void sent.push(JSON.parse(d)),
    close: () => void (opened.closed = true),
    onopen: null, onmessage: null, onclose: null, onerror: null,
  };
  const client = new OpenAIRealtimeClient({
    apiKey: "sk-test",
    audio: {
      startCapture: (onChunk) => void (audio.mic = onChunk),
      stopCapture: () => void audio.stopped++,
      playPcmChunk: (b) => void audio.played.push(b),
      flushPlayback: () => (audio.flushed++, 40),
    },
    tools: VOICE_TOOLS,
    runTool: async () => ({ ok: true }),
    confirmApproval: async () => ({ outcome: "allowed" }),
    radar: "Now: 1 working.",
    socket: (url, headers) => (Object.assign(opened, { url, headers }), socket),
    onClosed: (e) => void closed.push(e),
    ...over,
  });
  const say = (e: Record<string, unknown>) => socket.onmessage?.({ data: JSON.stringify(e) });
  const start = () => {
    client.connect();
    say({ type: "session.created" });
    say({ type: "session.updated" });
  };
  const types = () => sent.map((e) => e.type);
  return { client, sent, audio, opened, closed, socket, say, start, types };
}
// 100 ms of 24 kHz PCM16.
const CHUNK = Buffer.alloc(4_800).toString("base64");

test("realtime: the handshake configures the session, and the mic opens only once it's accepted", () => {
  const c = call();
  c.client.connect();
  assert.equal(c.opened.url, "wss://api.openai.com/v1/realtime?model=gpt-realtime");
  assert.deepEqual(c.opened.headers, { Authorization: "Bearer sk-test" });
  assert.deepEqual(c.sent, []);
  c.say({ type: "session.created" });
  const { session } = c.sent[0];
  assert.equal(c.sent[0].type, "session.update");
  assert.match(session.instructions, /Feynest Concierge/);
  assert.match(session.instructions, /Now: 1 working\./);
  assert.equal(session.tools.length, VOICE_TOOLS.length);
  assert.equal(session.audio.input.turn_detection.type, "server_vad");
  assert.deepEqual(session.audio.output.format, { type: "audio/pcm", rate: 24_000 });
  c.audio.mic("early");
  assert.equal(c.client.micOpen, false);
  c.say({ type: "session.updated" });
  assert.equal(c.client.phase, "listening");
  c.audio.mic("AAAA");
  assert.deepEqual(c.sent.slice(1), [{ type: "input_audio_buffer.append", audio: "AAAA" }]);
  c.client.close();
  assert.equal(c.audio.stopped, 1);
  assert.equal(c.opened.closed, true);
  assert.deepEqual(c.closed, [null]);
});

test("realtime: radar updates are silent, and early ones wait for the session", () => {
  const c = call();
  c.client.connect();
  c.client.updateRadar(["QA finished."]);
  assert.deepEqual(c.sent, []);
  c.say({ type: "session.created" });
  c.say({ type: "session.updated" });
  c.client.updateRadar(["Codex asks: ship it?"]);
  c.client.updateRadar([]);
  const items = c.sent.filter((e) => e.type === "conversation.item.create");
  assert.equal(items.length, 2);
  assert.equal(items[0].item.role, "system");
  assert.match(items[0].item.content[0].text, /QA finished\./);
  assert.equal(c.types().includes("response.create"), false);
  c.client.close();
});

test("realtime: talking over it flushes playback, says how much was heard, and drops the rest", () => {
  const c = call();
  c.start();
  c.say({ type: "response.created", response: { id: "r1" } });
  c.say({ type: "response.output_audio.delta", response_id: "r1", item_id: "i1", content_index: 0, delta: CHUNK });
  assert.equal(c.client.phase, "speaking");
  c.say({ type: "input_audio_buffer.speech_started" });
  assert.equal(c.audio.flushed, 1);
  assert.deepEqual(c.sent.at(-1), { type: "conversation.item.truncate", item_id: "i1", content_index: 0, audio_end_ms: 40 });
  c.say({ type: "response.output_audio.delta", response_id: "r1", item_id: "i1", content_index: 0, delta: CHUNK });
  assert.equal(c.audio.played.length, 1, "late sound from the cut reply isn't played");
  c.say({ type: "response.done", response: { id: "r1", status: "cancelled" } });
  c.say({ type: "response.created", response: { id: "r2" } });
  c.say({ type: "response.output_audio.delta", response_id: "r2", item_id: "i2", content_index: 0, delta: CHUNK });
  assert.equal(c.audio.played.length, 2);
  c.client.close();
});

test("realtime: tools answer first, then one new reply is asked for when the last is over", async () => {
  const ran: unknown[] = [];
  const c = call({ runTool: async (name, args) => (ran.push([name, args]), { tasks: 2 }) });
  c.start();
  c.say({ type: "response.created", response: { id: "r1" } });
  // The name can come with the item rather than the arguments.
  c.say({ type: "response.output_item.added", item: { type: "function_call", call_id: "c1", name: "list_tasks" } });
  c.say({ type: "response.function_call_arguments.done", call_id: "c1", arguments: "{}" });
  c.say({ type: "response.function_call_arguments.done", call_id: "c1", arguments: "{}" });
  c.say({ type: "response.function_call_arguments.done", call_id: "c2", name: "list_tasks", arguments: '{"workdeskId":"wd-a"}' });
  c.say({ type: "response.function_call_arguments.done", call_id: "c3", name: "list_tasks", arguments: "{oops" });
  await flush();
  assert.deepEqual(ran, [["list_tasks", {}], ["list_tasks", { workdeskId: "wd-a" }]]);
  const outputs = c.sent.filter((e) => e.item?.type === "function_call_output");
  assert.deepEqual(outputs.map((e) => e.item.call_id).sort(), ["c1", "c2", "c3"]);
  assert.match(outputs.find((e) => e.item.call_id === "c3")!.item.output, /valid JSON/);
  assert.equal(c.types().includes("response.create"), false, "the first reply is still going");
  c.say({ type: "response.done", response: { id: "r1" } });
  assert.equal(c.types().filter((t) => t === "response.create").length, 1);
  c.client.close();
});

test("realtime: a permission shuts the model out until the person's own word", async () => {
  let settle: (o: ApprovalOutcome) => void = () => {};
  const asked: unknown[] = [];
  const handoff = { handoffToLocalConfirm: true, terminalId: "t-qa", requestId: "ok", action: "allow" };
  const c = call({ runTool: async () => handoff, confirmApproval: (r) => (asked.push(r), new Promise((res) => (settle = res))) });
  c.start();
  c.say({ type: "response.created", response: { id: "r1" } });
  c.say({ type: "response.output_audio.delta", response_id: "r1", item_id: "i1", delta: CHUNK });
  c.say({ type: "response.function_call_arguments.done", call_id: "c1", name: "handle_approval", arguments: "{}" });
  await flush();
  assert.deepEqual(asked, [handoff]);
  assert.equal(c.client.phase, "confirming");
  assert.equal(c.client.micOpen, false);
  assert.equal(c.audio.flushed, 1);
  assert.ok(c.types().includes("input_audio_buffer.clear"));
  const before = c.sent.length;
  c.audio.mic("confirm-said-out-loud");
  c.say({ type: "response.output_audio.delta", response_id: "r9", item_id: "i9", delta: CHUNK });
  c.say({ type: "response.done", response: { id: "r1" } });
  assert.equal(c.sent.length, before, "no sound and no reply while confirming");
  assert.equal(c.audio.played.length, 1);
  settle({ outcome: "denied" });
  await flush();
  assert.equal(c.client.micOpen, true);
  const out = c.sent.find((e) => e.item?.type === "function_call_output")!;
  assert.deepEqual(JSON.parse(out.item.output), { allowed: false, outcome: "denied" });
  assert.equal(c.types().at(-1), "response.create");
  c.client.close();
});

test("realtime: a confirm that breaks leaves the permission closed and gives the mic back", async () => {
  const c = call({ runTool: async () => ({ handoffToLocalConfirm: true }), confirmApproval: async () => Promise.reject(new Error("x")) });
  c.start();
  c.say({ type: "response.function_call_arguments.done", call_id: "c1", name: "handle_approval", arguments: "{}" });
  await flush();
  assert.equal(JSON.parse(c.sent.find((e) => e.item?.type === "function_call_output")!.item.output).allowed, false);
  assert.equal(c.client.micOpen, true);
  c.client.close();
});

test("realtime: a refused key or a lost connection ends the call once, in plain words", () => {
  const bad = call();
  bad.client.connect();
  bad.say({ type: "error", error: { code: "invalid_api_key", message: "Incorrect API key provided: sk-te**st" } });
  assert.deepEqual(bad.closed, ["OpenAI didn't accept that key."]);
  const lost = call();
  lost.start();
  lost.socket.onclose?.({ code: 1006 });
  assert.deepEqual(lost.closed, ["The connection to OpenAI dropped."]);
  assert.equal(lost.audio.stopped, 1);
});

test("openai key test: connected, refused, no live voice, and no answer", async () => {
  const seen: Array<[string, RequestInit | undefined]> = [];
  const reply = (status: number, body: unknown): typeof fetch => async (url, init) => (seen.push([String(url), init]), new Response(JSON.stringify(body), { status }));
  assert.deepEqual(await testOpenAIKey(" sk-1 ", reply(200, { data: [{ id: "gpt-realtime" }] })), { ok: true, message: "Connected — ready for live voice" });
  assert.equal(seen[0][0], "https://api.openai.com/v1/models");
  assert.deepEqual(seen[0][1]?.headers, { Authorization: "Bearer sk-1" });
  assert.equal((await testOpenAIKey("sk-1", reply(401, { error: { message: "Incorrect API key provided: sk-1" } }))).message, "OpenAI didn't accept that key.");
  assert.match((await testOpenAIKey("sk-1", reply(200, { data: [{ id: "gpt-4o" }] }))).message, /can't use gpt-realtime/);
  assert.equal((await testOpenAIKey("  ")).message, "Paste a key first.");
  const hang: typeof fetch = (_url, init) => new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new Error("aborted"))));
  assert.match((await testOpenAIKey("sk-1", hang, 5)).message, /didn't answer/);
  assert.match((await testOpenAIKey("sk-1", async () => Promise.reject(new TypeError("Network request failed")))).message, /Couldn't reach OpenAI/);
});

test("realtime: your words are transcribed for the captions, in the chosen voice's session", () => {
  const you: string[] = [];
  const c = call({ voice: "cedar", onUserCaption: (t) => void you.push(t) });
  c.start();
  assert.deepEqual(c.sent[0].session.audio.input.transcription, { model: "gpt-4o-mini-transcribe" });
  assert.equal(c.sent[0].session.audio.output.voice, "cedar");
  c.say({ type: "conversation.item.input_audio_transcription.completed", transcript: " What's running?\n" });
  c.say({ type: "conversation.item.input_audio_transcription.completed", transcript: "  " });
  assert.deepEqual(you, ["What's running?"]);
  c.client.close();
});

test("realtime: a tool says what it's doing until the last one answers", async () => {
  const labels: Array<string | null> = [];
  const done: Array<() => void> = [];
  const c = call({ runTool: () => new Promise((res) => done.push(() => res({ ok: true }))), onToolActivity: (l) => void labels.push(l) });
  c.start();
  c.say({ type: "response.function_call_arguments.done", call_id: "c1", name: "read_thread_summary", arguments: "{}" });
  c.say({ type: "response.function_call_arguments.done", call_id: "c2", name: "list_tasks", arguments: "{}" });
  assert.equal(c.client.phase, "thinking");
  done[0]();
  await flush();
  assert.deepEqual(labels, ["Reading thread…", "Checking tasks…"]);
  done[1]();
  await flush();
  assert.deepEqual(labels, ["Reading thread…", "Checking tasks…", null]);
  c.client.close();
  for (const t of VOICE_TOOLS) assert.notEqual(toolLabel(t.name), "Working…", `${t.name} has its own words`);
});

test("realtime: mute sends no sound, keeps the call, and lets a half-said turn end", () => {
  const c = call();
  c.start();
  c.client.setMuted(true);
  c.audio.mic("AAAA");
  assert.equal(c.types().includes("input_audio_buffer.append"), false);
  assert.equal(c.closed.length, 0);
  c.client.setMuted(false);
  c.audio.mic("BBBB");
  assert.equal(c.sent.at(-1)!.audio, "BBBB");
  c.say({ type: "input_audio_buffer.speech_started" });
  c.client.setMuted(true);
  const tail = Buffer.from(c.sent.at(-1)!.audio, "base64");
  assert.equal(tail.length, 700 * 48, "700 ms of silence");
  assert.ok(tail.every((b) => b === 0));
  c.client.close();
});

test("realtime: it's speaking until the sound has been heard, not until it has arrived", () => {
  let playing = false;
  let replies = 0;
  const c = call({
    audio: { startCapture: () => {}, stopCapture: () => {}, playPcmChunk: () => void (playing = true), flushPlayback: () => void (playing = false), beginReply: () => void replies++, isPlaying: () => playing },
  });
  c.start();
  c.say({ type: "response.created", response: { id: "r1" } });
  for (let i = 0; i < 2; i++) c.say({ type: "response.output_audio.delta", response_id: "r1", item_id: "i1", delta: CHUNK });
  c.say({ type: "response.done", response: { id: "r1" } });
  assert.equal(replies, 1, "one count per reply");
  assert.equal(c.client.phase, "speaking");
  c.client.announce("Codex needs you.");
  assert.equal(c.types().includes("response.create"), false, "it doesn't talk over itself");
  playing = false;
  c.client.playbackEnded();
  assert.equal(c.types().filter((t) => t === "response.create").length, 1);
  assert.match(c.sent.find((e) => e.type === "conversation.item.create")!.item.content[0].text, /Codex needs you/);
  c.client.close();
});

test("realtime: an ask settled meanwhile is never announced", () => {
  const c = call();
  c.start();
  c.say({ type: "input_audio_buffer.speech_started" });
  c.client.announce("Codex needs you.");
  c.client.announce(null);
  c.say({ type: "input_audio_buffer.speech_stopped" });
  c.say({ type: "response.done", response: { id: "r1" } });
  assert.equal(c.types().includes("response.create"), false);
  c.client.close();
});

// ── the live call: native audio, holds, the stage ───────────────────────────

function fakeNative() {
  const log: string[] = [];
  const listeners = new Map<string, Set<(e: any) => void>>();
  const state = { failStart: false };
  const native: NativeVoice = {
    start: () => void log.push("start"),
    pause: () => void log.push("pause"),
    stop: () => void log.push("stop"),
    settled: async () => {
      if (state.failStart) throw new Error("no mic");
    },
    beginReply: () => void log.push("beginReply"),
    playPcmChunk: () => void log.push("play"),
    flushPlayback: () => (log.push("flush"), 25),
    setMuted: (m) => void log.push(m ? "mute" : "unmute"),
    setSpeakerOutput: () => {},
    getAudioRoute: () => ({ name: "Ray-Ban Meta", kind: "bluetooth" }),
    addListener: (event, l) => {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set.add(l));
      return { remove: () => void set.delete(l) };
    },
  };
  const emit = <K extends keyof NativeVoiceEvents>(event: K, e: NativeVoiceEvents[K]) => {
    for (const l of [...(listeners.get(event) ?? [])]) l(e);
  };
  const listening = () => [...listeners.values()].reduce((n, l) => n + l.size, 0);
  return { native, log, emit, listening, state };
}

test("native bridge: chunks and levels come through, and stopping leaves nothing listening", async () => {
  const n = fakeNative();
  const heard: unknown[] = [];
  let ended = 0;
  const b = makeAudioBridge(n.native, { onInputLevel: (l) => void heard.push(l), onPlaybackEnd: () => void ended++ });
  await b.startCapture((pcm) => void heard.push(pcm));
  n.emit("onAudioChunk", { pcmBase64: "AAAA", level: 0.4 });
  assert.deepEqual(heard, [0.4, "AAAA"]);
  b.playPcmChunk("BBBB");
  assert.equal(b.isPlaying(), true);
  n.emit("onOutputLevel", { level: 0.5, playing: true });
  n.emit("onOutputLevel", { level: 0, playing: false });
  n.emit("onOutputLevel", { level: 0, playing: false });
  assert.equal(ended, 1);
  assert.equal(b.isPlaying(), false);
  assert.equal(b.flushPlayback(), 25);
  b.stopCapture();
  assert.equal(n.listening(), 0);
  assert.equal(n.log.at(-1), "stop");
});

function live(over: Partial<LiveCallDeps> = {}) {
  const n = fakeNative();
  const sent: Array<Record<string, any>> = [];
  const socket: RealtimeSocket = { send: (d) => void sent.push(JSON.parse(d)), close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null };
  const views: LiveCallView[] = [];
  const captions: string[] = [];
  const levels: Array<[number, string]> = [];
  const dropped: string[] = [];
  const lc = new LiveCall({
    apiKey: "sk-test",
    voice: "marin",
    audio: (cb) => makeAudioBridge(n.native, cb),
    setNativeMuted: (m) => n.native.setMuted(m),
    radar: buildWorldRadar(world()),
    runTool: async () => ({ handoffToLocalConfirm: true, macId: "mac-1", terminalId: "t-qa", requestId: "ok" }),
    confirm: async () => ({ outcome: "allowed" }),
    onView: (v) => void views.push(v),
    onCaption: (who, t) => void captions.push(`${who}: ${t}`),
    onLevel: (l, who) => void levels.push([l, who]),
    onDropped: (e) => void dropped.push(e),
    socket: () => socket,
    ...over,
  });
  const say = (e: Record<string, unknown>) => socket.onmessage?.({ data: JSON.stringify(e) });
  const start = async () => {
    lc.start();
    say({ type: "session.created" });
    say({ type: "session.updated" });
    await flush();
  };
  return { lc, n, sent, say, start, views, captions, levels, dropped, view: () => views.at(-1)! };
}

test("live call: phase, captions and whose voice it is reach the stage", async () => {
  const c = live();
  await c.start();
  assert.equal(c.views[0].phase, "connecting");
  assert.equal(c.view().phase, "listening");
  c.n.emit("onAudioChunk", { pcmBase64: "AAAA", level: 0.6 });
  assert.deepEqual(c.levels.at(-1), [0.6, "you"]);
  c.say({ type: "response.created", response: { id: "r1" } });
  c.say({ type: "response.output_audio.delta", response_id: "r1", item_id: "i1", delta: CHUNK });
  c.n.emit("onOutputLevel", { level: 0.7, playing: true });
  assert.deepEqual(c.levels.at(-1), [0.7, "agent"]);
  c.say({ type: "response.output_audio_transcript.done", transcript: "Two running." });
  c.say({ type: "conversation.item.input_audio_transcription.completed", transcript: "What's running?" });
  assert.deepEqual(c.captions, ["agent: Two running.", "you: What's running?"]);
  c.lc.end();
});

test("live call: mute shuts the phone's mic too, and unmuting carries on", async () => {
  const c = live();
  await c.start();
  c.lc.setMuted(true);
  assert.equal(c.view().muted, true);
  assert.equal(c.n.log.at(-1), "mute");
  c.lc.setMuted(false);
  assert.equal(c.view().muted, false);
  assert.equal(c.n.log.includes("stop"), false);
  assert.deepEqual(c.dropped, []);
  c.lc.end();
});

test("live call: the mic is off for the whole of a confirm, and back after it", async () => {
  let settle: (o: ApprovalOutcome) => void = () => {};
  const asked: string[][] = [];
  const c = live({ confirm: (...ids) => (asked.push(ids), new Promise((res) => (settle = res))) });
  await c.start();
  c.say({ type: "response.function_call_arguments.done", call_id: "c1", name: "handle_approval", arguments: "{}" });
  await flush();
  assert.deepEqual(asked, [["mac-1", "t-qa", "ok"]]);
  assert.equal(c.view().phase, "confirming");
  assert.equal(c.view().toolActivity, "Checking permission…");
  assert.equal(c.n.log.at(-1), "pause");
  // The recogniser borrows the mic for "confirm" and gives it back; the confirm isn't over yet.
  await c.lc.lend();
  assert.equal(c.view().onHold, false);
  c.lc.back();
  await flush();
  assert.equal(c.n.log.filter((l) => l === "start").length, 1, "still off");
  settle({ outcome: "denied" });
  await flush();
  assert.equal(c.n.log.at(-1), "start");
  assert.equal(JSON.parse(c.sent.find((e) => e.item?.type === "function_call_output")!.item.output).allowed, false);
  assert.equal(c.view().toolActivity, null);
  c.lc.end();
});

test("live call: hanging up during a confirm never opens the mic again", async () => {
  let settle: (o: ApprovalOutcome) => void = () => {};
  const c = live({ confirm: () => new Promise((res) => (settle = res)) });
  await c.start();
  c.say({ type: "response.function_call_arguments.done", call_id: "c1", name: "handle_approval", arguments: "{}" });
  await flush();
  c.lc.end();
  settle({ outcome: "left_on_phone" });
  await flush();
  assert.equal(c.n.log.filter((l) => l === "start").length, 1);
  assert.equal(c.n.listening(), 0);
  assert.deepEqual(c.dropped, []);
});

test("live call: dictation puts it on hold, even while it's connecting", async () => {
  const c = live();
  await c.start();
  await c.lc.lend();
  assert.equal(c.view().onHold, true);
  assert.equal(c.n.log.at(-1), "pause");
  c.lc.back();
  await flush();
  assert.equal(c.view().onHold, false);
  assert.equal(c.n.log.at(-1), "start");
  c.lc.end();
  const early = live();
  early.lc.start();
  await early.lc.lend();
  early.say({ type: "session.created" });
  early.say({ type: "session.updated" });
  await flush();
  assert.equal(early.n.log.at(-1), "pause");
  early.lc.end();
});

test("live call: a lost connection or a dead mic drops it once, and hanging up isn't a drop", async () => {
  const c = live();
  await c.start();
  c.n.emit("onAudioError", { message: "The microphone stopped." });
  c.n.emit("onAudioError", { message: "Again." });
  assert.deepEqual(c.dropped, ["The microphone stopped."]);
  const noMic = live();
  noMic.n.state.failStart = true;
  await noMic.start();
  assert.deepEqual(noMic.dropped, ["The microphone didn't start."]);
  const hungUp = live();
  await hungUp.start();
  hungUp.lc.end();
  assert.deepEqual(hungUp.dropped, []);
});

test("live call: only what changed is sent to the model, without asking it to talk", async () => {
  const c = live();
  await c.start();
  const before = c.sent.length;
  c.lc.update(buildWorldRadar(world()));
  assert.equal(c.sent.length, before);
  c.lc.update(buildWorldRadar(world([askQuestion("t-qa", "q9")])));
  assert.equal(c.sent.length, before + 1);
  assert.match(c.sent.at(-1)!.item.content[0].text, /don't announce/);
  c.lc.end();
});

test("live voice needs OpenAI, a key and this build's audio; anything less is Apple's", () => {
  assert.equal(chooseVoiceMode({ provider: "openai", hasKey: true, native: true }), "realtime");
  assert.equal(chooseVoiceMode({ provider: "openai", hasKey: false, native: true }), "apple");
  assert.equal(chooseVoiceMode({ provider: "openai", hasKey: true, native: false }), "apple");
  assert.equal(chooseVoiceMode({ provider: "apple", hasKey: true, native: true }), "apple");
  assert.equal(chooseVoiceMode({ provider: "muse", hasKey: true, native: true }), "apple");
  assert.deepEqual([...REALTIME_VOICES], ["marin", "cedar", "alloy", "ash", "ballad", "coral", "sage", "verse"]);
  assert.equal(isRealtimeVoice("nova"), false);
});

test("stage: each state has its own orb and words, in both modes", () => {
  const v = { mode: "realtime", phase: "listening", muted: false, onHold: false } as const;
  assert.equal(stageOf(v, false).label, "Listening");
  assert.equal(stageOf({ ...v, muted: true }, false).orb, "muted");
  assert.equal(stageOf({ ...v, muted: true, phase: "speaking" }, false).orb, "speaking", "it still talks while you're muted");
  assert.equal(stageOf({ ...v, onHold: true }, false).orb, "hold");
  assert.equal(stageOf({ ...v, phase: "connecting" }, false).orb, "connecting");
  assert.equal(stageOf({ ...v, phase: "thinking" }, false).orb, "thinking");
  assert.match(stageOf({ ...v, phase: "confirming" }, true).label, /confirm/);
  const apple = { ...v, mode: "apple" } as const;
  assert.match(stageOf(apple, true).label, /confirm/);
  assert.match(stageOf({ ...apple, phase: "confirming" }, false).label, /send/, "reading back your own words isn't a permission");
  assert.equal(stageOf({ ...apple, phase: "ready" }, false).orb, "idle");
});

test("stage: the mic button mutes a live call, and starts or stops Apple's listening", () => {
  const live = { mode: "realtime", phase: "listening", muted: false, onHold: false } as const;
  assert.equal(micButtonOf(live).label, "Mute");
  assert.deepEqual(micButtonOf({ ...live, muted: true }), { icon: "micOff", label: "Unmute", on: true, disabled: false });
  assert.equal(micButtonOf({ ...live, phase: "connecting" }).disabled, true);
  assert.equal(micButtonOf({ ...live, mode: "apple" }).label, "Done talking");
  assert.equal(micButtonOf({ ...live, mode: "apple", phase: "ready" }).label, "Talk");
  assert.equal(routeName({ name: "Ray-Ban Meta", kind: "bluetooth" }), "Ray-Ban Meta");
  assert.equal(routeName(null), "iPhone");
});

test("voice UI: colors come from the theme, and glass is never faded", () => {
  const dir = new URL("../mobile/app/src/ui/voice/", import.meta.url);
  const files = [...readdirSync(dir).map((f) => new URL(f, dir)), new URL("../mobile/app/src/app/concierge.tsx", import.meta.url)];
  assert.ok(files.length >= 5, `${files.length}`);
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    const name = file.pathname.split("/").at(-1);
    // Entities such as &#39; aren't colors; anything else like #fff or #0a0a0aff is.
    assert.doesNotMatch(src, /(?<!&)#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/, name);
    assert.doesNotMatch(src, /\bFade(In|Out)/, name);
  }
});
