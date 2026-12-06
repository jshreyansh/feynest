import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryStore } from "../electron/memory-store.ts";
import { ApiServer } from "../electron/api-server.ts";
import { getProcedure, observeProcedureEnvironment } from "../electron/procedure-serving.ts";
import { buildBrief, serializeNote, type MemoryNote } from "../shared/memory.ts";
import { eligibleProcedure, procedureEnvironmentProblem } from "../shared/procedure-serving.ts";

const place = { workdeskId: "desk", folder: "/fixture/repo", worktree: "/fixture/wt" };
const env = { branch: "dev", tools: { node: "24.3.0" } };
function setup(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-serve-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MemoryStore(root, path.join(root, "no-native"), () => null);
  store.write("folder", place, { name: "release", kind: "procedure", description: "Release the app",
    body: "## Steps\n1. Publish it.\n\n## Checks\nCheck artifacts.\n\n## Needs approval\nAsk for publishing approval.",
    author: "terminal:old", evidence: ["record:decision", "check:T-1#line"] });
  const note = store.get("folder", place, "release")!;
  return { store, note, root };
}
function brief(notes: MemoryNote[], environment = env, budget?: number) {
  return buildBrief({ harness: "opencode", role: "worker", you: [], workdesk: [], folder: notes,
    worktree: [], native: {}, folderLabel: "repo", worktreeLabel: null, environment, budget });
}

test("briefs serve titles only, retain scope/name, and withhold ineligible procedures", (t) => {
  const { note } = setup(t);
  for (const lean of [false, true]) {
    const result = buildBrief({ harness: "opencode", role: "manager", you: [], workdesk: [note], folder: [],
      worktree: [], native: {}, folderLabel: null, worktreeLabel: null, environment: env, lean });
    assert.match(result.text, /Release the app \(get_procedure scope="folder" name="release"\)/);
    assert.doesNotMatch(result.text, /Publish it|Check artifacts/);
    assert.deepEqual(result.listed, ["folder/release"]);
    assert.deepEqual(result.included, []);
  }
  for (const change of [{ status: "pending" }, { status: "recheck" }, { status: "outdated" },
    { status: "archived" }, { tainted: true }, { replacedBy: "new" }, { appliesTo: { branch: "main" } },
    { appliesTo: { tools: { pnpm: "10" } } }]) {
    assert.doesNotMatch(brief([{ ...note, ...change } as MemoryNote]).text, /Release the app/);
  }
  assert.doesNotMatch(brief([{ ...note, appliesTo: { branch: "dev" } }], {}).text, /Release the app/);
  // Budget fallback must also stay title-only.
  assert.doesNotMatch(brief([note], env, 0).text, /Publish it/);
});

test("environment matches retrieval's version-prefix rule and fails closed on unknowns", () => {
  assert.equal(procedureEnvironmentProblem({ branch: "dev", tools: { node: "24" } }, env), null);
  assert.ok(procedureEnvironmentProblem({ tools: { node: "2" } }, env));
  assert.ok(procedureEnvironmentProblem({ tools: { pnpm: "10" } }, env));
  assert.ok(procedureEnvironmentProblem({ branch: "dev" }, undefined));
  assert.deepEqual(observeProcedureEnvironment({ folder: "/no-such-procedure-repo" }), {});
});

test("lookup returns full versioned evidence and records served without applied/outcome or authority", (t) => {
  const { store, note } = setup(t);
  const result = getProcedure(store, place, "folder", "release", env, "new");
  assert.ok(result);
  assert.equal(result.body, note.body);
  assert.equal(result.version, note.version);
  assert.equal(result.strength, "provisional");
  assert.deepEqual(result.evidence, note.evidence);
  assert.match(result.permission, /never grants permission/);
  assert.deepEqual(store.readLedger().filter(e => ["served", "applied", "outcome"].includes(e.type)).map(e => [e.type, e.by, e.detail?.surface]),
    [["served", "terminal:new", "get_procedure"]]);
  assert.equal(getProcedure(store, { folder: "/other" }, "folder", "release", env, "new"), null);
  assert.equal(getProcedure(store, place, "worktree", "release", env, "new"), null);
});

test("lookup never returns withheld or concurrently withdrawn procedures", (t) => {
  const { store, note } = setup(t);
  for (const change of [{ status: "recheck" }, { status: "pending" }, { tainted: true },
    { appliesTo: { branch: "main" } }, { appliesTo: { tools: { pnpm: "10" } } }]) {
    fs.writeFileSync(note.filePath!, serializeNote({ ...note, ...change } as MemoryNote));
    assert.equal(getProcedure(store, place, "folder", "release", env, "new"), null);
  }
  fs.writeFileSync(note.filePath!, serializeNote(note));
  const record = store.recordEvent.bind(store);
  store.recordEvent = (...args) => {
    fs.writeFileSync(note.filePath!, serializeNote({ ...note, version: note.version + 1, status: "recheck" }));
    return record(...args);
  };
  assert.throws(() => getProcedure(store, place, "folder", "release", env, "new"), /could not be recorded/);
  assert.equal(store.readLedger().some(e => e.type === "served"), false);
});

test("actual API route binds scope to authenticated terminal and ignores caller-supplied audience/environment", async (t) => {
  const { store, note } = setup(t);
  const api = Object.create(ApiServer.prototype) as any;
  api.deps = { memoryStore: store };
  api.taskTerminal = async () => ({ workdesk: "desk", worktree: "/fixture/repo" });
  const url = new URL("http://localhost/terminal/new/procedure");
  const route = (body: unknown, caller: string | null) => api.route("POST", url.pathname, url, body, caller);
  await assert.rejects(route({ scope: "folder", name: "release" }, null), { status: 403 });
  await assert.rejects(route({ scope: "folder", name: "release" }, "old"), { status: 403 });
  await assert.rejects(route({ scope: "invalid", name: "release" }, "new"), { status: 400 });
  assert.equal((await route({ scope: "folder", name: "release" }, "new")).procedure.body, note.body);
  api.taskTerminal = async () => ({ workdesk: "other", worktree: "/other" });
  assert.equal((await route({ scope: "folder", name: "release", folder: "/fixture/repo" }, "new")).procedure, null);
  api.taskTerminal = async () => ({ workdesk: "desk", worktree: "/fixture/repo" });
  fs.writeFileSync(note.filePath!, serializeNote({ ...note, appliesTo: { branch: "dev" } }));
  assert.equal((await route({ scope: "folder", name: "release", environment: env }, "new")).procedure, null);
});


test("launch brief uses terminal ownership and records title exposure only", async (t) => {
  const { store } = setup(t);
  const api = Object.create(ApiServer.prototype) as any;
  api.deps = { memoryStore: store };
  api.launchBriefs = new Map();
  api.taskTerminal = async () => ({ workdesk: "desk", worktree: "/fixture/repo", manager: false });
  const result = await api.memoryBriefFor("new", "opencode", "/other");
  assert.match(result.text, /Release the app/);
  assert.doesNotMatch(result.text, /Publish it/);
  assert.deepEqual(store.readLedger().filter(e => e.type === "served").map(e => e.detail), [{ surface: "brief-title" }]);
  assert.equal(api.launchBrief("new").items[0].listed, true);
  api.taskTerminal = async () => ({ workdesk: "other", worktree: "/other", manager: false });
  assert.doesNotMatch((await api.memoryBriefFor("new", "opencode", "/fixture/repo")).text, /Release the app/);
});

test("a withdrawn procedure title leaves the rest of the launch brief intact", async (t) => {
  const { store, note } = setup(t);
  store.write("folder", place, { name: "scope-rule", kind: "decision", description: "Keep work in the fixture", body: "Use this fixture.", author: "you" });
  const record = store.recordEvent.bind(store);
  store.recordEvent = (...args) => {
    fs.writeFileSync(note.filePath!, serializeNote({ ...note, version: note.version + 1, status: "recheck" }));
    return record(...args);
  };
  const api = Object.create(ApiServer.prototype) as any;
  api.deps = { memoryStore: store };
  api.launchBriefs = new Map();
  api.taskTerminal = async () => ({ workdesk: "desk", worktree: "/fixture/repo", manager: false });
  const result = await api.memoryBriefFor("new", "opencode", null);
  assert.match(result.text, /Keep work in the fixture/);
  assert.doesNotMatch(result.text, /Release the app/);
  assert.equal(store.readLedger().some(e => e.type === "served"), false);
  assert.deepEqual(api.launchBrief("new").items.map((item: { name: string }) => item.name), ["scope-rule"]);
});
