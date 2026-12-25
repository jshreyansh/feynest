import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInitialCloudExecution, formatObservationStatus, getAllVendorCloudProfiles, isAllowedVendorCloudUrl, supportsVendorCloud } from "../shared/execution-target";
import { CloudRegistry, validateCloudTerminalId, validateCloudLaunchRequest, validateCloudPatch } from "../electron/cloud-sessions/cloud-registry";

function registry(t: any) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-registry-test-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const file = path.join(dir, "registry.json"); return { dir, file, store: new CloudRegistry(file) }; }

test("vendor profiles reflect proven surfaces and unsupported OpenCode cloud", () => {
  const profiles = getAllVendorCloudProfiles();
  assert.equal(profiles.codex.surface, "native_chat"); assert.equal(profiles.codex.hidesTokenUsage, true);
  assert.equal(profiles.claude.surface, "launch_and_link"); assert.equal(profiles.antigravity.surface, "pty_terminal");
  assert.notEqual(profiles.claude.ops.readStatus.support, "proven"); assert.equal(profiles.antigravity.disclosesHostname, true);
  for (const type of ["opencode", "shell", "custom", null]) assert.equal(supportsVendorCloud(type), false);
});

test("initial execution separates location, observation and epoch ownership", () => {
  const execution = createInitialCloudExecution("t1", { provider: "codex", cwd: "/repo", environmentId: "env-1" }, 1000, "mac-1");
  assert.equal(execution.schema, "feynest/execution/v1"); assert.equal(execution.lifeV1, "live"); assert.equal(execution.observation.remoteState, "idle");
  assert.equal(formatObservationStatus(execution.observation, 1500).label, "Ready for your first prompt");
  assert.equal(execution.ownership.epoch, 1); assert.equal(execution.ownership.authorityHostId, "mac-1");
  assert.equal(execution.location.kind === "vendor_cloud" && execution.location.environmentId, "env-1");

  const claudeExecution = createInitialCloudExecution("t2", { provider: "claude", cwd: "/repo", prompt: "fix tests" }, 1000, "mac-1");
  assert.equal(claudeExecution.lifeV1, "starting"); assert.equal(claudeExecution.observation.remoteState, "starting");
});

test("stale, future or detached observations do not claim current remote work", () => {
  const { observation } = createInitialCloudExecution("t1", { provider: "codex", cwd: "/repo" }, 1000);
  observation.remoteState = "working";
  assert.equal(formatObservationStatus(observation, 2000).label, "Working in Cloud");
  assert.equal(formatObservationStatus(observation, 400_000).certainty, "last_known");
  observation.attachment = "detached"; assert.match(formatObservationStatus(observation, 2000).label, /Last confirmed/);
  observation.lastConfirmedAt = 500_000; assert.equal(formatObservationStatus(observation, 2000).certainty, "unknown");
});

test("vendor URL contract rejects non-vendor origins and schemes", () => {
  for (const url of ["https://claude.ai/code/session_1", "https://chatgpt.com/codex", "https://antigravity.google"]) assert.equal(isAllowedVendorCloudUrl(url), true);
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "https://claude.ai.evil.test", "http://claude.ai", "https://evil.test/?next=https://claude.ai"]) assert.equal(isAllowedVendorCloudUrl(url), false);
});

test("registry persists ID atomically, broadcasts after durable write and protects stored values", (t) => {
  const s = registry(t); let changes = 0;
  const off = s.store.onChange((id, execution) => { assert.equal(id, "t1"); assert.equal(fs.existsSync(s.file), true); changes++; if (execution) execution.lifeV1 = "closed"; });
  const initial = s.store.register("t1", { provider: "codex", cwd: "/repo", prompt: "private prompt" }); initial.lifeV1 = "closed";
  s.store.update("t1", { cloudSessionId: "thread-123", observation: { remoteState: "working" }, lifeV1: "live" });
  assert.equal(changes, 2); assert.equal(s.store.get("t1")?.lifeV1, "live");
  const reopened = new CloudRegistry(s.file); const e = reopened.get("t1")!;
  assert.equal(e.location.kind === "vendor_cloud" && e.location.cloudSessionId, "thread-123");
  assert.equal(e.observation.attachment, "detached"); assert.equal(e.observation.certainty, "last_known");
  assert.ok(!fs.readFileSync(s.file, "utf8").includes("private prompt")); assert.equal(s.store.getLaunchRequest("t1")?.prompt, "private prompt");
  assert.deepEqual(fs.readdirSync(s.dir), ["registry.json"]); assert.equal(fs.statSync(s.file).mode & 0o777, 0o600);
  off(); s.store.remove("t1"); assert.equal(changes, 2); assert.deepEqual(s.store.list(), {}); assert.equal(new CloudRegistry(s.file).get("t1"), null);
});

test("repeat registration is idempotent and cannot silently replace a cloud target", (t) => {
  const { store } = registry(t); const req = { provider: "claude" as const, cwd: "/repo" };
  const a = store.register("t1", req); store.update("t1", { cloudSessionId: "session_123" });
  assert.equal(store.register("t1", req).executionId, a.executionId);
  assert.throws(() => store.register("t1", { ...req, provider: "codex" }), /different target/);
  assert.throws(() => store.register("t1", { ...req, cwd: "/other" }), /different target/);
});

test("registry binds one subscription account durably across terminal exit and restart", (t) => {
  const s = registry(t); s.store.register("t1", { provider: "claude", cwd: "/repo" }); s.store.bindAccount("t1", "account-a");
  assert.throws(() => s.store.bindAccount("t1", "account-b"), /another sign-in/);
  const e = new CloudRegistry(s.file).get("t1")!; assert.equal(e.location.kind === "vendor_cloud" && e.location.providerAccountRef, "account-a");
});

test("registry rejects invalid patches before persisting and URL opening uses strict allowlist", async (t) => {
  const s = registry(t); s.store.register("t1", { provider: "claude", cwd: "/repo" }); const before = fs.readFileSync(s.file, "utf8");
  for (const patch of [{ cloudUrl: "https://evil.test" }, { observation: { remoteState: "invented" } }, { observation: { lastConfirmedAt: NaN } }, { extra: true }, { lifeV1: "working" }]) assert.throws(() => s.store.update("t1", patch as any));
  assert.equal(fs.readFileSync(s.file, "utf8"), before); let opens = 0;
  for (const url of ["https://user@claude.ai/code/session_1", "https://claude.ai:444/code/session_1", "https://evil.test", "javascript:alert(1)"]) await assert.rejects(s.store.openVendorUrl(url, async () => { opens++; }));
  await s.store.openVendorUrl("https://claude.ai/code/session_1", async () => { opens++; }); assert.equal(opens, 1);
});

test("failed atomic write leaves in-memory registry unchanged", (t) => {
  const s = registry(t); s.store.register("t1", { provider: "codex", cwd: "/repo" });
  fs.unlinkSync(s.file); fs.mkdirSync(s.file);
  assert.throws(() => s.store.update("t1", { cloudSessionId: "must-not-commit" }));
  const e = s.store.get("t1")!; assert.equal(e.location.kind === "vendor_cloud" && e.location.cloudSessionId, undefined);
  assert.deepEqual(fs.readdirSync(s.dir), ["registry.json"]);
});

test("registry fails visibly on corrupt or invalid persisted data", (t) => {
  const s = registry(t); fs.writeFileSync(s.file, "corrupt"); assert.throws(() => new CloudRegistry(s.file));
  fs.writeFileSync(s.file, JSON.stringify({ version: 2, entries: [] })); assert.throws(() => new CloudRegistry(s.file), /Unsupported/);
});

test("IPC validators reject arbitrary commands, invalid paths and unsupported providers", () => {
  for (const request of [{ provider: "opencode", cwd: "/repo" }, { provider: "claude", cwd: "relative" }, { provider: "claude", cwd: "/repo", command: "evil" }, { provider: "codex", cwd: "/repo", prompt: 123 }]) assert.throws(() => validateCloudLaunchRequest(request));
  validateCloudLaunchRequest({ provider: "codex", cwd: "/repo", environmentId: "env-1" });
  assert.throws(() => validateCloudPatch({ observation: { observerHostId: {} } }));
});

test("create attempt guard survives changed observation text, repeated registration and restart", (t) => {
  const s = registry(t); const request = { provider: "claude" as const, cwd: "/repo" };
  s.store.register("t1", request); s.store.claimCreate("t1");
  s.store.update("t1", { observation: { reason: "Authentication expired", remoteState: "waiting_human" } });
  s.store.register("t1", request);
  assert.throws(() => s.store.claimCreate("t1"), /already attempted/);
  assert.throws(() => new CloudRegistry(s.file).claimCreate("t1"), /already attempted/);
});

// Execute the actual cloud IPC registration block without starting Electron.
function ipcHarness(t: any) {
  const state = registry(t);
  const source = fs.readFileSync(new URL("../electron/main.ts", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("  const cloudSender ="), source.indexOf('  ipcMain.handle(\n    "terminal:create"'));
  // tsx runs tests, but vm consumes JS. Strip TS with the installed compiler.
  const handlers = new Map<string, (...args: any[]) => any>();
  const frame = {}, contents = { mainFrame: frame }, mainWindow = { isDestroyed: () => false, webContents: contents };
  const context = {
    mainWindow, ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) },
    cloudRegistry: state.store, validateCloudTerminalId, validateCloudLaunchRequest, validateCloudPatch,
    getAllVendorCloudProfiles, agentCapabilitiesCache: { list: () => ({}) },
    checkClaudeCloudRepoReady: async () => ({ ok: true as const }),
    handoffService: { bindDestination: () => null, destinationRegistrationFailed: () => {} },
    fs, path, statePersistence: { workdeskFolders: () => [state.dir] },
    resolveRegisteredWorktree: async () => ({ ok: false }), ptyManager: { findByTerminal: () => undefined }, chatEngine: { isRunning: () => false },
    shell: { openExternal: async () => {} },
  };
  return { ...state, handlers, context, event: { sender: contents, senderFrame: frame }, block };
}

test("every actual cloud IPC handler rejects foreign senders and subframes", async (t) => {
  const ts = await import("typescript"); const h = ipcHarness(t);
  vm.runInNewContext(ts.transpile(h.block, { target: ts.ScriptTarget.ES2022 }), h.context);
  assert.equal(h.handlers.size, 9);
  for (const [name, handler] of h.handlers) {
    for (const event of [{ sender: {}, senderFrame: {} }, { sender: h.event.sender, senderFrame: {} }]) {
      let rejected = false;
      try { await handler(event); } catch (error) { rejected = /app window/.test(String(error)); }
      assert.equal(rejected, true, name);
    }
  }
  assert.equal((await h.handlers.get("cloud:getProfiles")!(h.event)).codex.surface, "native_chat");
});

test("actual registration IPC scopes cwd and rejects renderer-supplied commands", async (t) => {
  const ts = await import("typescript"); const h = ipcHarness(t);
  vm.runInNewContext(ts.transpile(h.block, { target: ts.ScriptTarget.ES2022 }), h.context);
  const register = h.handlers.get("cloud:registerExecution")!;
  await assert.rejects(register(h.event, "t1", { provider: "claude", cwd: h.dir, command: "arbitrary" }), /Unknown/);
  await assert.rejects(register(h.event, "t1", { provider: "claude", cwd: os.tmpdir() }), /registered/);
  const result = await register(h.event, "t1", { provider: "claude", cwd: h.dir });
  assert.equal(result.location.provider, "claude"); assert.equal(h.store.get("t1")?.location.kind, "vendor_cloud");
  assert.equal((await h.handlers.get("cloud:openVendorUrl")!(h.event, "https://evil.test")).ok, false);
});
