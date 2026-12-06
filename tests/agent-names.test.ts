import test from "node:test";
import assert from "node:assert/strict";
import { agentNameOf, agentNames, agentShortName, claimName, nameFromPrompt, nameNewAgent, settleAgentNames } from "../src/tasks/agentNames.ts";

const agent = (id: string, type: string, over: object = {}) => ({ id, type, title: type, ...over });

test("the provider's short name, shown by its icon rather than in full", () => {
  assert.equal(agentShortName("claude"), "Claude");
  assert.equal(agentShortName("codex"), "Codex");
  assert.equal(agentShortName("gemini"), "Gemini");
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

test("a short name from the first prompt, as chats are named", () => {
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

test("a new agent: the manager's role name, else its prompt, else the next number", () => {
  assert.deepEqual(nameNewAgent({ type: "codex", role: "  Reviewer\n", prompt: "review the diff" }, []), { agentName: "Reviewer", agentNameFrom: "role" });
  assert.deepEqual(nameNewAgent({ type: "codex", role: "Reviewer" }, ["Reviewer"]), { agentName: "Reviewer 2", agentNameFrom: "role" });
  assert.deepEqual(nameNewAgent({ type: "claude", prompt: "Write the release notes" }, []), { agentName: "Write the release notes", agentNameFrom: "prompt" });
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
    agent("e", "claude", { initialPrompt: "Write the docs for the tray" }),
  ];
  const changes = settleAgentNames(before, [], new Map());
  assert.deepEqual(changes.map((c) => [c.id, c.agentName, c.agentNameFrom]), [
    ["a", "Claude 1", "number"],
    ["b", "Claude 2", "number"],
    ["c", "Codex 1", "number"],
    ["d", "Codex 2", "number"],
    ["e", "Write the docs for the tray", "prompt"],
  ]);
  // Once named, nothing changes again.
  const after = before.map((a) => ({ ...a, ...changes.find((c) => c.id === a.id)! }));
  assert.deepEqual(settleAgentNames(after, changes.map((c) => c.agentName), new Map()), []);
});

test("a numbered agent is named by its first prompt once, and never after", () => {
  const a = agent("a", "claude", { agentName: "Claude 3", agentNameFrom: "number" as const });
  const first = settleAgentNames([a], ["Claude 3"], new Map([["a", "fix the flaky upload test"]]));
  assert.deepEqual(first, [{ id: "a", agentName: "Fix the flaky upload test", agentNameFrom: "prompt" }]);
  const named = { ...a, ...first[0] };
  assert.deepEqual(settleAgentNames([named], ["Claude 3", named.agentName], new Map([["a", "something else entirely"]])), []);
  // A task brief or the manager's briefing doesn't name it.
  assert.deepEqual(settleAgentNames([a], [], new Map([["a", "Feynest task T-9 (x), try 1. Do it"]])), []);
  // A role name is never replaced by a prompt.
  const role = agent("r", "codex", { agentName: "Reviewer", agentNameFrom: "role" as const });
  assert.deepEqual(settleAgentNames([role], [], new Map([["r", "look at the diff"]])), []);
});

test("a name never comes back on the workdesk, even after its agent closed", () => {
  const used = ["Claude 1", "Claude 2", "Fix the upload test"];
  const changes = settleAgentNames([agent("n", "claude"), agent("m", "claude", { initialPrompt: "fix the upload test" })], used, new Map());
  assert.deepEqual(changes.map((c) => c.agentName), ["Claude 3", "Fix the upload test 2"]);
});
