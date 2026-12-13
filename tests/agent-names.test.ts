import test from "node:test";
import assert from "node:assert/strict";
import { agentNameOf, agentNames, agentShortName, claimName, firstPromptNameFromMessages, nameFromPrompt, nameNewAgent, settleAgentNames } from "../src/tasks/agentNames.ts";

const agent = (id: string, type: string, over: object = {}) => ({ id, type, title: type, ...over });

test("the provider's short name, shown by its icon rather than in full", () => {
  assert.equal(agentShortName("claude"), "Claude");
  assert.equal(agentShortName("codex"), "Codex");
  assert.equal(agentShortName("antigravity"), "Antigravity");
});

test("a numbered name is one past the highest ever given, so a closed agent's number never comes back", () => {
  assert.equal(claimName("Claude", [], true), "Claude 1");
  assert.equal(claimName("Claude", ["Claude 1", "Claude 4", "Codex 9"], true), "Claude 5");
  // "Claude 4" was closed; its number stays given.
  assert.equal(claimName("Claude", ["claude 1", "Claude 4"], true), "Claude 5");
  assert.equal(claimName("Reviewer", ["reviewer"]), "Reviewer 2");
  assert.equal(claimName("Reviewer", ["Reviewer", "Reviewer 2"]), "Reviewer 3");
  assert.equal(claimName("Reviewer", ["Claude 1"]), "Reviewer");
});

test("a short name from a request_agent message, for the worker another agent asks for", () => {
  assert.equal(nameFromPrompt("please fix the login redirect on Safari. It loops."), "Fix the login redirect on Safari");
  assert.equal(nameFromPrompt("You are a T-22 worker (stable agent names). Wait for the brief."), "T-22 worker (stable agent names)");
  const long = nameFromPrompt("Investigate why the overview grid flickers whenever a terminal tile is resized quickly");
  assert.ok(long && long.length <= 37 && long.endsWith("…"), long ?? "");
  // Nothing a person would call it by.
  assert.equal(nameFromPrompt(""), null);
  assert.equal(nameFromPrompt("Feynest task T-22 (make-window-close), try 4. Your part: names"), null);
  assert.equal(nameFromPrompt("<pasted_content id=\"a\">Feynest task T-3 (x)</pasted_content id=\"a\">"), null);
  assert.equal(nameFromPrompt("ok"), null);
});

test("a new agent: the manager's role name, else the next number; never a name made from its prompt (T-87)", () => {
  assert.deepEqual(nameNewAgent({ type: "codex", role: "  Reviewer\n" }, []), { agentName: "Reviewer", agentNameFrom: "role" });
  assert.deepEqual(nameNewAgent({ type: "codex", role: "Reviewer" }, ["Reviewer"]), { agentName: "Reviewer 2", agentNameFrom: "role" });
  assert.deepEqual(nameNewAgent({ type: "claude" }, ["Claude 1", "Claude 2"]), { agentName: "Claude 3", agentNameFrom: "number" });
  assert.deepEqual(nameNewAgent({ type: "codex" }, ["Claude 1"]), { agentName: "Codex 1", agentNameFrom: "number" });
});

test("names are kept by agent, not by position: closing one renames no other", () => {
  const all = [
    agent("a", "claude", { agentName: "Claude 1", agentNameFrom: "number" }),
    agent("b", "claude", { agentName: "Claude 2", agentNameFrom: "number" }),
    agent("c", "codex", { agentName: "Reviewer", agentNameFrom: "role" }),
  ];
  assert.deepEqual([...agentNames(all.slice(1)).entries()], [["b", "Claude 2"], ["c", "Reviewer"]]);
  // A name you give always wins.
  assert.equal(agentNameOf({ ...all[1], customTitle: "Board" }), "Board");
  // A shell keeps its own title.
  assert.equal(agentNameOf({ id: "s", type: "shell", title: "Terminal" }), "Terminal");
});

test("agents from before stable names are named once, keeping the number they were shown", () => {
  const before = [
    agent("a", "claude"),
    agent("b", "claude"),
    agent("c", "codex", { customTitle: "Board" }),
    agent("d", "codex"),
    // A prompt it started with doesn't name it any more (T-87).
    agent("e", "claude", { initialPrompt: "Write the docs for the tray" }),
  ];
  const changes = settleAgentNames(before, [], new Map());
  assert.deepEqual(changes.map((c) => [c.id, c.agentName, c.agentNameFrom]), [
    ["a", "Claude 1", "number"],
    ["b", "Claude 2", "number"],
    ["c", "Codex 1", "number"],
    ["d", "Codex 2", "number"],
    ["e", "Claude 3", "number"],
  ]);
  // Once named, nothing changes again.
  const after = before.map((a) => ({ ...a, ...changes.find((c) => c.id === a.id)! }));
  assert.deepEqual(settleAgentNames(after, changes.map((c) => c.agentName), new Map()), []);
});

const settle = (agents: Parameters<typeof settleAgentNames>[0], used: string[], titles: Record<string, string | undefined>) =>
  settleAgentNames(agents, used, new Map(Object.entries(titles)));

test("a numbered agent keeps its number until it names its session, then goes by the agent's own title (T-87)", () => {
  const a = agent("a", "claude", { agentName: "Claude 12", agentNameFrom: "number" as const });
  assert.deepEqual(settle([a], ["Claude 12"], {}), []);
  assert.deepEqual(settle([a], ["Claude 12"], { a: "  Fix flaky\nupload test " }), [
    { id: "a", agentName: "Fix flaky upload test", agentNameFrom: "session", agentNameBasis: "Fix flaky upload test" },
  ]);
  // A new agent whose title is already known is named by it straight away.
  assert.deepEqual(settle([agent("n", "codex")], [], { n: "Port the parser" }), [
    { id: "n", agentName: "Port the parser", agentNameFrom: "session", agentNameBasis: "Port the parser" },
  ]);
});

test("the agent renaming its session (Claude's /rename) renames the tile; the same title again changes nothing", () => {
  const named = agent("a", "claude", { agentName: "Fix flaky upload test", agentNameFrom: "session" as const, agentNameBasis: "Fix flaky upload test" });
  assert.deepEqual(settle([named], ["Claude 12", "Fix flaky upload test"], { a: "Fix flaky upload test" }), []);
  assert.deepEqual(settle([named], ["Claude 12", "Fix flaky upload test"], { a: "Upload retries" }), [
    { id: "a", agentName: "Upload retries", agentNameFrom: "session", agentNameBasis: "Upload retries" },
  ]);
  // Numbered by a clash, it still knows the title it came from: no rename loop.
  const second = agent("b", "claude", { agentName: "Upload retries 2", agentNameFrom: "session" as const, agentNameBasis: "Upload retries" });
  assert.deepEqual(settle([second], ["Upload retries", "Upload retries 2"], { b: "Upload retries" }), []);
});

test("a name you typed, or the manager's role name, is kept when the agent's title arrives or changes", () => {
  const yours = agent("y", "claude", { agentName: "Claude 4", agentNameFrom: "number" as const, customTitle: "Board polish" });
  const role = agent("r", "codex", { agentName: "Reviewer", agentNameFrom: "role" as const });
  const yoursFromTitle = agent("z", "opencode", { agentName: "Old title", agentNameFrom: "session" as const, agentNameBasis: "Old title", customTitle: "Mine" });
  assert.deepEqual(settle([yours, role, yoursFromTitle], [], { y: "Polish the board", r: "Review the diff", z: "New title" }), []);
  // A new agent you've already named isn't given the title's name either.
  const unnamedYours = agent("u", "claude", { customTitle: "Scratch" });
  assert.deepEqual(settle([unnamedYours], [], { u: "Some title" }).map((c) => [c.agentName, c.agentNameFrom]), [["Claude 1", "number"]]);
});

test("a name made from a prompt before T-87 gives way to the agent's own title", () => {
  const old = agent("p", "claude", { agentName: "Fix the login redirect", agentNameFrom: "prompt" as const });
  assert.deepEqual(settle([old], [], {}), []);
  assert.deepEqual(settle([old], ["Fix the login redirect"], { p: "Login redirect loop" }).map((c) => [c.agentName, c.agentNameFrom]), [["Login redirect loop", "session"]]);
});

test("a name never comes back on the workdesk, even after its agent closed", () => {
  const used = ["Claude 1", "Claude 2", "Fix the upload test"];
  const changes = settle([agent("n", "claude"), agent("m", "claude", { agentName: "Claude 2", agentNameFrom: "number" as const })], used, { m: "Fix the upload test" });
  assert.deepEqual(changes.map((c) => c.agentName), ["Claude 3", "Fix the upload test 2"]);
  // Two agents titling their sessions alike are told apart.
  const twins = settle(
    [agent("a", "claude", { agentName: "Claude 5", agentNameFrom: "number" as const }), agent("b", "codex", { agentName: "Codex 1", agentNameFrom: "number" as const })],
    ["Claude 5", "Codex 1"],
    { a: "Release notes", b: "Release notes" },
  );
  assert.deepEqual(twins.map((c) => c.agentName), ["Release notes", "Release notes 2"]);
});

test("manager/wire sender headers are stripped when deriving a name from a prompt", () => {
  assert.equal(
    nameFromPrompt("[From the workdesk manager] Please audit the login middleware"),
    "Audit the login middleware",
  );
  assert.equal(
    nameFromPrompt("[From Antigravity 3 (terminal 123), over a wire on the canvas] Fix blank terminal on switch"),
    "Fix blank terminal on switch",
  );
});

test("firstPromptNameFromMessages ignores assistant messages and vague openers, picking the first real user ask", () => {
  assert.equal(firstPromptNameFromMessages([]), null);
  assert.equal(
    firstPromptNameFromMessages([
      { role: "note", text: "Briefing" },
      { role: "user", text: "hi" },
      { role: "assistant", text: "Hello!" },
      { role: "user", text: "ok" },
    ]),
    null,
  );
  assert.equal(
    firstPromptNameFromMessages([
      { role: "user", text: "hey" },
      { role: "assistant", text: "How can I help?" },
      { role: "user", text: "please debug why terminal goes blank" },
      { role: "user", text: "also fix naming" },
    ]),
    "Debug why terminal goes blank",
  );
});

test("numbered agents stay numbered while idle, upgrade on first real prompt, and yield to CLI session title later", () => {
  const idle = agent("idle", "opencode", { agentName: "OpenCode 9", agentNameFrom: "number" as const });
  const chatting = agent("chat", "claude", { agentName: "Claude 3", agentNameFrom: "number" as const });
  const roleWorker = agent("role", "codex", { agentName: "QA Reviewer", agentNameFrom: "role" as const });
  const custom = agent("custom", "claude", { agentName: "Claude 4", agentNameFrom: "number" as const, customTitle: "My Board" });

  // No messages yet -> idle stays numbered, nothing changes.
  assert.deepEqual(settleAgentNames([idle, chatting], ["OpenCode 9", "Claude 3"], new Map(), new Map()), []);

  // First real message arrives for chatting, roleWorker, and custom; idle still untouched.
  const promptNames = new Map<string, string | null>([
    ["idle", null],
    ["chat", "Debug terminal blank screen"],
    ["role", "Should not overwrite role"],
    ["custom", "Should not overwrite custom"],
  ]);
  const firstPass = settleAgentNames(
    [idle, chatting, roleWorker, custom],
    ["OpenCode 9", "Claude 3", "QA Reviewer", "Claude 4"],
    new Map(),
    promptNames,
  );
  assert.deepEqual(firstPass, [
    { id: "chat", agentName: "Debug terminal blank screen", agentNameFrom: "prompt", agentNameBasis: "Debug terminal blank screen" },
  ]);

  // Once named from prompt, it stays stable (no churn) even if promptNames is passed again.
  const upgraded = { ...chatting, ...firstPass[0] };
  assert.deepEqual(
    settleAgentNames([idle, upgraded], ["OpenCode 9", "Claude 3", "Debug terminal blank screen"], new Map(), promptNames),
    [],
  );

  // If the CLI emits its own session_title later, "prompt" upgrades cleanly to "session".
  const cliPass = settleAgentNames(
    [idle, upgraded],
    ["OpenCode 9", "Claude 3", "Debug terminal blank screen"],
    new Map([["chat", "Fix mode-switch blank screen"]]),
    promptNames,
  );
  assert.deepEqual(cliPass, [
    { id: "chat", agentName: "Fix mode-switch blank screen", agentNameFrom: "session", agentNameBasis: "Fix mode-switch blank screen" },
  ]);
});

test("nameNewAgent with promptName uses agentNameFrom=prompt so a session title can upgrade it later", () => {
  const initial = nameNewAgent({ type: "claude", promptName: "Audit auth middleware" }, []);
  assert.equal(initial.agentName, "Audit auth middleware");
  assert.equal(initial.agentNameFrom, "prompt");

  const spawned = agent("w1", "claude", initial);
  const upgraded = settleAgentNames(
    [spawned],
    [initial.agentName],
    new Map([["w1", "Auth Middleware Security Audit"]]),
    new Map(),
  );
  assert.deepEqual(upgraded, [
    {
      id: "w1",
      agentName: "Auth Middleware Security Audit",
      agentNameFrom: "session",
      agentNameBasis: "Auth Middleware Security Audit",
    },
  ]);
});
