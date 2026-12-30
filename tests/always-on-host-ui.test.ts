import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import {
  HOST_HONEST_COPY,
  HOST_SCHEMA_V1,
  buildHostServiceTemplate,
  type HostAgentSessionV1,
  type HostEndpointConfigV1,
  type HostMobileStatusV1,
  type HostStatusV1,
  type PullOnWakeIntentV1,
} from "../shared/host-contract";
import { AlwaysOnHostClient, type AlwaysOnHostClientOptions, type HostChild } from "../electron/cloud-sessions/host-client";
import { useAlwaysOnHostStore } from "../src/stores/alwaysOnHostStore";
import { AlwaysOnHostView, type AlwaysOnHostViewProps } from "../src/components/AlwaysOnHostSettings";
import { en } from "../src/i18n/en";
import { zh } from "../src/i18n/zh";

const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const DASHES = /[\u2013\u2014]/;

const status = (over: Partial<HostStatusV1> = {}): HostStatusV1 => ({
  schema: "feynest/host/v1", state: "running", hostId: "host-1234", label: "daemon", baseUrl: "http://127.0.0.1:7080", isLocal: true,
  version: "1.0.0", platform: "darwin", pid: process.pid, uptimeMs: 7_500_000, activeTerminals: 2, activeAgents: 1, activeHandoffs: 1, pendingPullIntents: 1, mobileEnabled: false, pairedDevices: 0, checkedAt: 1, ...over,
});
const agentSession = (over: Partial<HostAgentSessionV1> = {}): HostAgentSessionV1 => ({
  schema: HOST_SCHEMA_V1,
  sessionKey: "host-agent-1",
  agent: "claude",
  cwd: "/repo",
  name: "Nightly Claude",
  status: "running",
  running: true,
  busy: true,
  mode: "default",
  model: "claude-sonnet-4-6",
  providerSessionId: "sess-1",
  openAsksCount: 0,
  lastReplyPreview: "Running tests",
  lastError: null,
  createdAt: 1,
  updatedAt: 2,
  ...over,
});
const mobileStatus = (over: Partial<HostMobileStatusV1> = {}): HostMobileStatusV1 => ({
  enabled: false,
  relay: "off",
  hostName: "Studio Mac",
  roomId: null,
  pairedDevices: 0,
  devices: [],
  pairing: null,
  ...over,
});
const intent = (over: Partial<PullOnWakeIntentV1> = {}): PullOnWakeIntentV1 => ({
  schema: "feynest/pull-on-wake/v1", intentId: "intent-1", terminalId: "t1", cwd: "/repo", remoteBranch: "claude/fix-login", commitOid: "b".repeat(40),
  mode: "isolated_worktree", expectedOwnershipEpoch: 1, conflictPolicy: "hold_for_review", status: "pending", createdAt: 1, expiresAt: 9e12, updatedAt: 1, ...over,
});

/** A loopback server that answers like `feyn host`. */
async function daemon(t: TestContext, token = TOKEN) {
  const intents: PullOnWakeIntentV1[] = [];
  const agents: HostAgentSessionV1[] = [];
  let mobile: HostMobileStatusV1 = mobileStatus();
  const seen: Array<{ route: string; auth?: string; body?: any }> = [];
  const hooks: { override?: (route: string, res: http.ServerResponse) => boolean; onShutdown?: () => void } = {};
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const route = `${req.method} ${req.url}`;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ route, auth: req.headers.authorization, body });
    const send = (code: number, value: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (hooks.override?.(route, res)) return;
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "unauthorized" });
    if (route === "GET /v1/host/status") return send(200, status({ pendingPullIntents: intents.length, activeAgents: agents.filter((a) => a.running).length }));
    if (route === "GET /v1/host/pull-intents") return send(200, { intents });
    if (route === "POST /v1/host/pull-intents") { const made = intent({ ...body, intentId: `intent-${intents.length + 1}` }); intents.push(made); return send(200, { ok: true, intent: made }); }
    const cancel = /^POST \/v1\/host\/pull-intents\/([^/]+)\/cancel$/.exec(route);
    if (cancel) {
      const found = intents.find((item) => item.intentId === cancel[1]);
      if (!found) return send(404, { error: "Unknown pull intent" });
      found.status = "cancelled";
      return send(200, { ok: true, intent: found });
    }
    if (route === "GET /v1/host/agents") return send(200, { ok: true, agents, folders: ["/repo"] });
    if (route === "POST /v1/host/agents") {
      const made = agentSession({ sessionKey: `host-agent-${agents.length + 1}`, agent: body.agent, cwd: body.cwd, name: body.name || "Host Agent", mode: body.mode || "default" });
      agents.push(made);
      return send(201, { ok: true, agent: made });
    }
    const detail = /^GET \/v1\/host\/agents\/([^/]+)$/.exec(route);
    if (detail) {
      const found = agents.find((a) => a.sessionKey === detail[1]);
      if (!found) return send(404, { error: "Unknown agent session" });
      return send(200, { ok: true, detail: { session: found, openAsks: [], messages: [{ id: "u1", role: "user", text: "hi" }] } });
    }
    const msg = /^POST \/v1\/host\/agents\/([^/]+)\/message$/.exec(route);
    if (msg) {
      const found = agents.find((a) => a.sessionKey === msg[1]);
      if (!found) return send(404, { error: "Unknown agent session" });
      return send(200, { ok: true, agent: found });
    }
    const stop = /^POST \/v1\/host\/agents\/([^/]+)\/stop$/.exec(route);
    if (stop) {
      const found = agents.find((a) => a.sessionKey === stop[1]);
      if (!found) return send(404, { error: "Unknown agent session" });
      found.running = false;
      found.busy = false;
      found.status = "stopped";
      return send(200, { ok: true, agent: found });
    }
    const answer = /^POST \/v1\/host\/agents\/([^/]+)\/answer$/.exec(route);
    if (answer) {
      const found = agents.find((a) => a.sessionKey === answer[1]);
      if (!found) return send(404, { error: "Unknown agent session" });
      return send(200, { ok: true, result: { status: "sent" }, agent: found });
    }
    if (route === "GET /v1/host/mobile/status") return send(200, { ok: true, mobile });
    if (route === "POST /v1/host/mobile/enable") {
      mobile = mobileStatus({ enabled: Boolean(body?.enabled), relay: body?.enabled ? "live" : "off", roomId: body?.enabled ? "room-1" : null });
      return send(200, { ok: true, mobile });
    }
    if (route === "POST /v1/host/mobile/pair") {
      mobile = mobileStatus({ enabled: true, relay: "live", roomId: "room-1", pairing: { code: "123-456", expiresAt: "2026-12-27T00:00:00.000Z", link: "feynest://pair?code=123456" } });
      return send(200, { ok: true, mobile });
    }
    if (route === "POST /v1/host/mobile/pair/cancel") {
      mobile = { ...mobile, pairing: null };
      return send(200, { ok: true, mobile });
    }
    if (route === "POST /v1/host/shutdown") { send(200, { ok: true }); hooks.onShutdown?.(); return; }
    send(404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, intents, agents, seen, hooks, server };
}

/** An address nothing listens on: a port that was just given back. */
async function closedAddress(): Promise<string> {
  const server = http.createServer(); await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo; await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

class FakeChild extends EventEmitter implements HostChild {
  pid = 4242;
  killed: string[] = [];
  unrefs = 0;
  kill(signal?: NodeJS.Signals) { this.killed.push(signal ?? "SIGTERM"); return true; }
  unref() { this.unrefs++; }
}

function setup(t: TestContext, over: Partial<AlwaysOnHostClientOptions> = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-client-test-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const spawns: Array<{ file: string; args: string[]; options: any }> = [];
  const child = new FakeChild();
  const client = new AlwaysOnHostClient({
    dataDir,
    secretBox: { isAvailable: () => true, encrypt: (s) => Buffer.from([...s].reverse().join("")).toString("base64"), decrypt: (s) => [...Buffer.from(s, "base64").toString()].reverse().join("") },
    resolveCli: async () => ({ file: "/usr/bin/node", args: ["/cli/feyn.js"], env: { FEYNEST_INSTANCE: "dev" } }),
    spawn: (file, args, options) => { spawns.push({ file, args, options }); return child; },
    platform: "darwin", pollIntervalMs: 5, startTimeoutMs: 1_000, stopTimeoutMs: 1_000, requestTimeoutMs: 500,
    ...over,
  });
  const hostDir = path.join(dataDir, "host");
  const writeRuntime = (baseUrl: string, pid = process.pid, token = TOKEN) => {
    fs.mkdirSync(hostDir, { recursive: true });
    fs.writeFileSync(path.join(hostDir, "token"), `${token}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(hostDir, "identity.json"), JSON.stringify({ schema: "feynest/host/v1", hostId: "host-1234", label: "Studio Mac", platform: "darwin", createdAt: 1 }));
    fs.writeFileSync(path.join(hostDir, "runtime.json"), JSON.stringify({ pid, port: 1, host: "127.0.0.1", baseUrl, startedAt: 1, version: "1.0.0" }));
  };
  const clearRuntime = () => fs.rmSync(path.join(hostDir, "runtime.json"), { force: true });
  return { dataDir, client, spawns, child, writeRuntime, clearRuntime, remoteFile: path.join(dataDir, "host-remote.json") };
}

// The client, against a loopback server

test("local host: stopped without a runtime file, running with one, stopped again when its process is gone", async (t) => {
  const d = await daemon(t); const s = setup(t);
  assert.equal((await s.client.getStatus()).state, "stopped");
  assert.deepEqual(await s.client.listPullIntents(), []);
  s.writeRuntime(d.baseUrl);
  const running = await s.client.getStatus();
  assert.equal(running.state, "running"); assert.equal(running.hostId, "host-1234"); assert.equal(running.label, "Studio Mac"); assert.equal(running.baseUrl, d.baseUrl);
  assert.equal(d.seen.at(-1)?.auth, `Bearer ${TOKEN}`);
  const asked = d.seen.length;
  const gone = setup(t, { isProcessAlive: () => false }); gone.writeRuntime(d.baseUrl);
  assert.equal((await gone.client.getStatus()).state, "stopped");
  assert.equal(d.seen.length, asked, "a leftover runtime file must not get the token sent anywhere");
});

test("local token is never sent to an address outside this Mac", async (t) => {
  let calls = 0; const s = setup(t, { fetch: (async () => { calls++; throw new Error("no"); }) as typeof fetch });
  s.writeRuntime("https://remote.example");
  const result = await s.client.getStatus();
  assert.equal(result.state, "unknown"); assert.match(result.error ?? "", /runtime\.json/); assert.equal(calls, 0);
});

test("refused token, stalled host, dead port and unreadable answers are states, not crashes", async (t) => {
  const d = await daemon(t); const s = setup(t);
  s.writeRuntime(d.baseUrl, process.pid, "wrong-token"); assert.equal((await s.client.getStatus()).state, "unauthorized");
  s.writeRuntime(d.baseUrl); d.hooks.override = () => true;
  const slow = await s.client.getStatus(); assert.equal(slow.state, "unreachable"); assert.match(slow.error ?? "", /too long/);
  d.hooks.override = (_route, res) => { res.end("<html>"); return true; }; assert.equal((await s.client.getStatus()).state, "unknown");
  d.hooks.override = (_route, res) => { res.end(JSON.stringify({ state: "running" })); return true; }; assert.equal((await s.client.getStatus()).state, "unknown");
  await assert.rejects(s.client.listPullIntents(), /can't read/);
  s.writeRuntime(await closedAddress()); assert.equal((await s.client.getStatus()).state, "stopped");
});

test("a redirect is refused, so the token stays with the host it was given for", async (t) => {
  const other = await daemon(t); const d = await daemon(t); const s = setup(t); s.writeRuntime(d.baseUrl);
  d.hooks.override = (_route, res) => { res.writeHead(307, { location: `${other.baseUrl}/v1/host/status` }); res.end(); return true; };
  assert.equal((await s.client.getStatus()).state, "unreachable"); assert.equal(other.seen.length, 0);
});

test("remote addresses: only https, or http on loopback, without credentials", async (t) => {
  let calls = 0; const s = setup(t, { fetch: (async () => { calls++; throw new Error("no"); }) as typeof fetch });
  for (const baseUrl of ["http://remote.example", "https://user:pw@remote.example", "ftp://remote.example", "https://remote.example/?a=1", "javascript:alert(1)", "", 7]) {
    const result = await s.client.configureRemote({ baseUrl, label: "x", token: TOKEN }); assert.equal(result.ok, false, String(baseUrl));
  }
  for (const token of ["", "has space", "new\nline", null]) assert.equal((await s.client.configureRemote({ baseUrl: "https://remote.example", label: "x", token })).ok, false);
  assert.equal(calls, 0); assert.equal(fs.existsSync(s.remoteFile), false);
});

test("connecting a remote host saves an encrypted token and returns it to no one", async (t) => {
  const d = await daemon(t); const s = setup(t);
  const connected = await s.client.configureRemote({ baseUrl: `${d.baseUrl}/`, label: " Mac mini ", token: TOKEN });
  assert.equal(connected.ok, true); assert.equal(connected.status?.state, "running"); assert.equal(connected.status?.isLocal, false); assert.equal(connected.status?.label, "Mac mini");
  const config = await s.client.getConfig();
  assert.deepEqual(config, { baseUrl: d.baseUrl, isLocal: false, label: "Mac mini", hasToken: true });
  for (const value of [connected, config, await s.client.getStatus()]) assert.ok(!JSON.stringify(value).includes(TOKEN));
  assert.ok(!fs.readFileSync(s.remoteFile, "utf8").includes(TOKEN)); assert.equal(fs.statSync(s.remoteFile).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(s.dataDir), ["host-remote.json"]);
  assert.match((await s.client.startLocal()).error ?? "", /Switch to this Mac/); assert.equal(s.spawns.length, 0);
  const reset = await s.client.resetToLocal(); assert.equal(reset.ok, true); assert.equal(reset.config?.isLocal, true); assert.equal(fs.existsSync(s.remoteFile), false);
});

test("without encryption the token stays in an owner-only file, even over a wider one", async (t) => {
  const d = await daemon(t); const s = setup(t, { secretBox: { isAvailable: () => false, encrypt: () => { throw new Error("no"); }, decrypt: () => { throw new Error("no"); } } });
  fs.writeFileSync(s.remoteFile, "{}", { mode: 0o644 });
  const result = await s.client.configureRemote({ baseUrl: d.baseUrl, label: "Mini", token: TOKEN });
  assert.equal(result.ok, true); assert.ok(!JSON.stringify(result).includes(TOKEN)); assert.equal(fs.statSync(s.remoteFile).mode & 0o777, 0o600);
  assert.equal((await s.client.getStatus()).state, "running");
});

test("a refused remote isn't saved, and one that is asleep is", async (t) => {
  const d = await daemon(t); const s = setup(t);
  const refused = await s.client.configureRemote({ baseUrl: d.baseUrl, label: "Mini", token: "wrong" });
  assert.equal(refused.ok, false); assert.equal(refused.status?.state, "unauthorized"); assert.equal(fs.existsSync(s.remoteFile), false);
  const asleep = await s.client.configureRemote({ baseUrl: await closedAddress(), label: "Mini", token: TOKEN });
  assert.equal(asleep.ok, true); assert.equal(asleep.status?.state, "unreachable");
  await assert.rejects(s.client.listPullIntents(), /Couldn't reach/);
});

test("a damaged remote config is reported and never becomes this Mac by itself", async (t) => {
  const s = setup(t); fs.writeFileSync(s.remoteFile, "{broken");
  const config = await s.client.getConfig(); assert.equal(config.isLocal, false); assert.equal(config.hasToken, false);
  const result = await s.client.getStatus(); assert.equal(result.state, "unknown"); assert.match(result.error ?? "", /can't be read/);
  fs.writeFileSync(s.remoteFile, JSON.stringify({ baseUrl: "http://remote.example", label: "x", fileToken: TOKEN })); assert.equal((await s.client.getStatus()).state, "unknown");
});

test("pull-on-wake: enqueue, list and cancel", async (t) => {
  const d = await daemon(t); const s = setup(t, { ownershipEpoch: (id) => (id === "t1" ? 3 : null) });
  assert.match((await s.client.enqueuePullIntent({ terminalId: "t1", cwd: "/repo", remoteBranch: "a", mode: "isolated_worktree" })).error ?? "", /isn't running/);
  s.writeRuntime(d.baseUrl);
  const made = await s.client.enqueuePullIntent({ terminalId: "t1", cwd: "/repo", remoteBranch: "claude/fix", mode: "isolated_worktree" });
  assert.equal(made.ok, true); assert.equal(made.intent?.status, "pending");
  assert.equal(d.seen.at(-1)?.body.expectedOwnershipEpoch, 3, "the daemon requires an epoch, so Desktop fills it in");
  assert.match((await s.client.enqueuePullIntent({ terminalId: "t2", cwd: "/repo", remoteBranch: "a", mode: "isolated_worktree" })).error ?? "", /cloud/);
  assert.equal((await s.client.listPullIntents()).length, 1);
  assert.equal((await s.client.cancelPullIntent("intent-1")).intent?.status, "cancelled");
  assert.match((await s.client.cancelPullIntent("intent-9")).error ?? "", /Unknown pull intent/);
});

test("pull-on-wake input is checked before anything is sent", async (t) => {
  const d = await daemon(t); const s = setup(t); s.writeRuntime(d.baseUrl);
  const good = { terminalId: "t1", cwd: "/repo", remoteBranch: "main", mode: "isolated_worktree", expectedOwnershipEpoch: 1 };
  for (const bad of [{ terminalId: "../x" }, { cwd: "repo" }, { mode: "keep_branch" }, { remoteBranch: "--upload-pack=x" }, { remoteBranch: "a/../b" }, { remoteBranch: undefined }, { commitOid: "HEAD" }, { worktreeName: "../up" }, { importOutboxSlugs: ["../x"] }, { importOutboxSlugs: ["a", "a"] }, { expectedOwnershipEpoch: 0 }, { command: "rm" }]) {
    assert.equal((await s.client.enqueuePullIntent({ ...good, ...bad })).ok, false, JSON.stringify(bad));
  }
  for (const id of ["../shutdown", "a/b", "", null, "abc"]) assert.equal((await s.client.cancelPullIntent(id)).ok, false);
  assert.equal(d.seen.length, 0);
});

test("start runs `host start` on loopback, detached, and waits until the host answers", async (t) => {
  const d = await daemon(t); const s = setup(t); setTimeout(() => s.writeRuntime(d.baseUrl), 30);
  const [first, second] = await Promise.all([s.client.startLocal(), s.client.startLocal()]);
  assert.equal(first.ok, true); assert.equal(first.status?.state, "running"); assert.equal(second.ok, true);
  assert.equal(s.spawns.length, 1, "two clicks start one host");
  assert.deepEqual([s.spawns[0].file, ...s.spawns[0].args], ["/usr/bin/node", "/cli/feyn.js", "host", "start", "--bind", "127.0.0.1"]);
  assert.equal(s.spawns[0].options.detached, true); assert.equal(s.child.unrefs, 1); assert.deepEqual(s.child.killed, []);
});

test("a host that fails to start says why, and one that never answers is stopped", async (t) => {
  const s = setup(t, { startTimeoutMs: 60 });
  const failing = s.client.startLocal(); setTimeout(() => { fs.writeFileSync(path.join(s.dataDir, "host-start.log"), "Port 7080 is in use\n"); s.child.emit("exit", 1, null); }, 15);
  const failed = await failing; assert.equal(failed.ok, false); assert.match(failed.error ?? "", /Port 7080 is in use/); assert.deepEqual(s.child.killed, []);
  const quiet = setup(t, { startTimeoutMs: 40 }); const late = await quiet.client.startLocal(); assert.equal(late.ok, false); assert.deepEqual(quiet.child.killed, ["SIGTERM"]);
  const missing = setup(t, { resolveCli: async () => { throw new Error("it needs Node.js"); } }); assert.match((await missing.client.startLocal()).error ?? "", /needs Node\.js/);
});

test("stop asks the host to shut down, waits for it, and notices a service that restarts it", async (t) => {
  const d = await daemon(t); const s = setup(t);
  assert.equal((await s.client.stopLocal()).ok, true); assert.equal(d.seen.length, 0);
  // The daemon removes its runtime file as its process ends.
  let alive = true; const live = setup(t, { isProcessAlive: () => alive }); live.writeRuntime(d.baseUrl); d.hooks.onShutdown = () => setTimeout(() => { live.clearRuntime(); alive = false; }, 20);
  const stopped = await live.client.stopLocal(); assert.equal(stopped.ok, true); assert.equal(stopped.status?.state, "stopped"); assert.ok(d.seen.some((r) => r.route === "POST /v1/host/shutdown"));
  const kept = setup(t, { isProcessAlive: () => true }); kept.writeRuntime(d.baseUrl, 777); d.hooks.onShutdown = undefined;
  const again = await kept.client.stopLocal(); assert.equal(again.ok, false); assert.match(again.error ?? "", /background service/);
});

test("the service file shown is the one `feyn host init-service` writes", async (t) => {
  const s = setup(t);
  assert.deepEqual(await s.client.getServiceTemplate(), buildHostServiceTemplate("darwin"));
  assert.deepEqual(await s.client.getServiceTemplate("linux"), buildHostServiceTemplate("linux"));
  await assert.rejects(s.client.getServiceTemplate("win32"), /macOS or Linux/);
});

test("host client: start, list, detail, message, answer, stop agents and toggle mobile pairing", async (t) => {
  const d = await daemon(t); const s = setup(t);
  assert.deepEqual(await s.client.listAgents(), { agents: [], folders: [] });
  assert.equal(await s.client.getMobileStatus(), null);
  s.writeRuntime(d.baseUrl);

  // Refuses full-access mode and unknown fields before calling the daemon.
  assert.equal((await s.client.startAgent({ agent: "claude", cwd: "/repo", mode: "full-access" })).ok, false);
  assert.equal((await s.client.startAgent({ agent: "claude", cwd: "/repo", extra: 1 })).ok, false);
  assert.equal(d.seen.length, 0);

  const started = await s.client.startAgent({ agent: "claude", cwd: "/repo", name: "Builder", prompt: "Fix bug" });
  assert.equal(started.ok, true);
  assert.equal(started.agent?.sessionKey, "host-agent-1");
  const listed = await s.client.listAgents();
  assert.equal(listed.agents.length, 1);
  assert.deepEqual(listed.folders, ["/repo"]);
  const detail = await s.client.getAgentDetail("host-agent-1");
  assert.equal(detail.ok, true);
  assert.equal(detail.detail?.messages.length, 1);
  assert.equal((await s.client.sendAgentMessage("host-agent-1", "Continue")).ok, true);
  assert.equal((await s.client.answerAgent("host-agent-1", { requestId: "r1", kind: "approval", decision: "allow_once" })).ok, true);
  const stopped = await s.client.stopAgent("host-agent-1");
  assert.equal(stopped.ok, true);
  assert.equal(stopped.agent?.running, false);

  const enabled = await s.client.setMobileEnabled(true);
  assert.equal(enabled.ok, true);
  assert.equal(enabled.mobile?.enabled, true);
  const paired = await s.client.startMobilePairing();
  assert.equal(paired.ok, true);
  assert.equal(paired.mobile?.pairing?.code, "123-456");
  const cancelled = await s.client.cancelMobilePairing();
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.mobile?.pairing, null);
});

// The real IPC registrations in main.ts

test("all twenty IPC handlers reject other senders, and local pulls and agent starts must name a workdesk folder", async () => {
  const source = fs.readFileSync(new URL("../electron/main.ts", import.meta.url), "utf8");
  const slice = (from: string, to: string) => { const a = source.indexOf(from), b = source.indexOf(to); assert.ok(a > 0 && b > a, from); return source.slice(a, b); };
  const block = slice("  const cloudSender =", "  const claudeOperation =") + slice("  // Cloud handoff IPC registration ends here.", "  // Always-on host IPC registration ends here.");
  const handlers = new Map<string, (...args: any[]) => any>(); const calls: Array<[string, unknown]> = [];
  const frame = {}, contents = { mainFrame: frame }; const dir = fs.realpathSync(os.tmpdir());
  const alwaysOnHostClient = new Proxy({}, { get: (_t, name) => async (arg: unknown) => { calls.push([String(name), arg]); return name === "getConfig" ? { isLocal: true } : { ok: true }; } });
  vm.runInNewContext(ts.transpile(block, { target: ts.ScriptTarget.ES2022 }), {
    mainWindow: { isDestroyed: () => false, webContents: contents }, ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) },
    fs, path, statePersistence: { workdeskFolders: () => [dir] }, resolveRegisteredWorktree: async () => ({ ok: false }), alwaysOnHostClient,
  });
  const names = [
    "getConfig", "getStatus", "startLocal", "stopLocal", "configureRemote", "resetToLocal",
    "listPullIntents", "enqueuePullIntent", "cancelPullIntent", "getServiceTemplate",
    "listAgents", "startAgent", "getAgentDetail", "sendAgentMessage", "stopAgent", "answerAgent",
    "getMobileStatus", "setMobileEnabled", "startMobilePairing", "cancelMobilePairing",
  ];
  assert.deepEqual([...handlers.keys()], names.map((name) => `alwaysOnHost:${name}`));
  for (const [name, handler] of handlers) for (const event of [{ sender: {}, senderFrame: frame }, { sender: contents, senderFrame: {} }]) await assert.rejects(handler(event, { cwd: dir }), /app window/, name);
  const event = { sender: contents, senderFrame: frame };
  const enqueue = handlers.get("alwaysOnHost:enqueuePullIntent")!;
  await assert.rejects(enqueue(event, { cwd: path.dirname(dir) }), /registered with a workdesk/); await assert.rejects(enqueue(event, null), /Invalid cloud folder/);
  const startAgent = handlers.get("alwaysOnHost:startAgent")!;
  await assert.rejects(startAgent(event, { agent: "claude", cwd: path.dirname(dir) }), /registered with a workdesk/);
  await assert.rejects(startAgent(event, null), /Invalid cloud folder/);
  calls.length = 0;
  await enqueue(event, { terminalId: "t1", cwd: dir }); assert.equal(calls[0][0], "enqueuePullIntent"); assert.equal((calls[0][1] as { cwd: string }).cwd, dir);
  await startAgent(event, { agent: "claude", cwd: dir });
  assert.ok(calls.some(([fn, arg]) => fn === "startAgent" && (arg as { cwd: string }).cwd === dir));
  const preload = fs.readFileSync(new URL("../electron/preload.ts", import.meta.url), "utf8");
  for (const name of names) assert.ok(preload.includes(`ipcRenderer.invoke("alwaysOnHost:${name}"`), name);
});

// The store

const LOCAL: HostEndpointConfigV1 = { baseUrl: "http://127.0.0.1:7080", isLocal: true, label: "This Mac", hasToken: true };
const REMOTE: HostEndpointConfigV1 = { baseUrl: "https://mini.example", isLocal: false, label: "Mac mini", hasToken: true };

function withApi(t: TestContext, api: Record<string, unknown>) {
  const before = (globalThis as any).window;
  (globalThis as any).window = { feynest: { alwaysOnHost: api } };
  useAlwaysOnHostStore.setState({ config: null, status: null, intents: [], intentsError: null, agents: [], agentFolders: [], agentsError: null, mobile: null, template: null, loading: false, busy: null, error: null, errorFrom: null });
  t.after(() => { (globalThis as any).window = before; });
  return useAlwaysOnHostStore;
}

test("store: refresh loads, a failed queue isn't an empty one, and actions report their errors", async (t) => {
  const api: any = { getConfig: async () => LOCAL, getStatus: async () => status(), listPullIntents: async () => [intent()] };
  const store = withApi(t, api);
  const loading = store.getState().refresh(); assert.equal(store.getState().loading, true); await loading;
  assert.equal(store.getState().loading, false); assert.equal(store.getState().status?.state, "running"); assert.equal(store.getState().intents.length, 1);
  api.listPullIntents = async () => { throw new Error("Error invoking remote method 'alwaysOnHost:listPullIntents': HostRequestError: Couldn't reach the host"); };
  await store.getState().refresh(); assert.equal(store.getState().intentsError, "Couldn't reach the host");
  api.stopLocal = async () => ({ ok: false, error: "still busy" });
  const stopping = store.getState().stopLocal(); assert.equal(store.getState().busy, "stop"); assert.equal(await store.getState().startLocal(), false, "one action at a time");
  assert.equal(await stopping, false); assert.equal(store.getState().busy, null); assert.equal(store.getState().error, "still busy");
  await store.getState().refresh({ quiet: true }); assert.equal(store.getState().error, "still busy", "the timer keeps the last action's error");
});

test("store: start, connect, reset, enqueue, cancel and template", async (t) => {
  let config = LOCAL; let now = status({ state: "stopped" }); let queue = [intent()];
  const store = withApi(t, {
    getConfig: async () => config, getStatus: async () => now, listPullIntents: async () => queue,
    startLocal: async () => { now = status(); return { ok: true, status: now }; },
    configureRemote: async (r: any) => { if (r.token === "bad") return { ok: false, status: status({ state: "unauthorized", isLocal: false }), error: "refused" }; config = REMOTE; now = status({ isLocal: false }); return { ok: true, config, status: now }; },
    resetToLocal: async () => { config = LOCAL; now = status({ state: "stopped" }); return { ok: true, config, status: now }; },
    enqueuePullIntent: async () => { const made = intent({ intentId: "intent-2" }); queue = [...queue, made]; return { ok: true, intent: made }; },
    cancelPullIntent: async (id: string) => { queue = queue.map((q) => (q.intentId === id ? { ...q, status: "cancelled" as const } : q)); return { ok: true, intent: queue.find((q) => q.intentId === id) }; },
    getServiceTemplate: async (platform = "darwin") => buildHostServiceTemplate(platform as "darwin" | "linux"),
  });
  const s = store.getState;
  assert.equal(await s().startLocal(), true); assert.equal(s().status?.state, "running");
  assert.equal(await s().configureRemote({ baseUrl: "https://x.example", label: "", token: "bad" }), false);
  assert.equal(s().status?.state, "running", "a refused address doesn't change the host in use"); assert.equal(s().error, "refused"); assert.equal(s().errorFrom, "connect");
  assert.equal(await s().configureRemote({ baseUrl: REMOTE.baseUrl, label: "Mac mini", token: TOKEN }), true); assert.equal(s().config?.isLocal, false); assert.ok(!JSON.stringify(s()).includes(TOKEN));
  assert.equal(await s().enqueuePullIntent({ terminalId: "t1", cwd: "/repo", mode: "isolated_worktree", remoteBranch: "a" }), true); assert.equal(s().intents.length, 2);
  assert.equal(await s().cancelPullIntent("intent-2"), true); assert.equal(s().intents.find((i) => i.intentId === "intent-2")?.status, "cancelled");
  assert.equal(await s().resetToLocal(), true); assert.equal(s().config?.isLocal, true); assert.deepEqual(s().intents, []);
  await s().loadServiceTemplate(); assert.equal(s().template?.platform, "darwin"); await s().loadServiceTemplate("linux"); assert.equal(s().template?.platform, "linux");
});

test("store: an answer from before an action doesn't undo it", async (t) => {
  let release!: (value: HostStatusV1) => void; let first = true;
  const store = withApi(t, {
    getConfig: async () => LOCAL, listPullIntents: async () => [], startLocal: async () => ({ ok: true, status: status() }),
    getStatus: () => { if (!first) return Promise.resolve(status()); first = false; return new Promise<HostStatusV1>((resolve) => { release = resolve; }); },
  });
  const old = store.getState().refresh(); await store.getState().startLocal(); release(status({ state: "stopped" })); await old;
  assert.equal(store.getState().status?.state, "running"); assert.equal(store.getState().loading, false);
});

test("store: host agents and mobile pairing actions update state", async (t) => {
  let agents: HostAgentSessionV1[] = [];
  let mobile: HostMobileStatusV1 = mobileStatus();
  const store = withApi(t, {
    getConfig: async () => LOCAL,
    getStatus: async () => status({ activeAgents: agents.filter((a) => a.running).length, mobileEnabled: mobile.enabled }),
    listPullIntents: async () => [],
    listAgents: async () => ({ agents, folders: ["/repo"] }),
    getMobileStatus: async () => mobile,
    startAgent: async (req: any) => {
      const created = agentSession({ sessionKey: "host-agent-9", agent: req.agent, cwd: req.cwd, name: req.name || "Agent" });
      agents = [created];
      return { ok: true, agent: created };
    },
    stopAgent: async (key: string) => {
      agents = agents.map((a) => (a.sessionKey === key ? { ...a, running: false, status: "stopped" as const } : a));
      return { ok: true, agent: agents[0] };
    },
    setMobileEnabled: async (enabled: boolean) => {
      mobile = mobileStatus({ enabled, relay: enabled ? "live" : "off" });
      return { ok: true, mobile };
    },
    startMobilePairing: async () => {
      mobile = mobileStatus({ enabled: true, relay: "live", pairing: { code: "777-888", expiresAt: "2026-12-27T00:00:00.000Z", link: "feynest://pair?code=777888" } });
      return { ok: true, mobile };
    },
    cancelMobilePairing: async () => {
      mobile = { ...mobile, pairing: null };
      return { ok: true, mobile };
    },
  });
  const s = store.getState;
  await s().refresh();
  assert.deepEqual(s().agentFolders, ["/repo"]);
  assert.equal(await s().startAgent({ agent: "codex", cwd: "/repo", name: "Nightly" }), true);
  assert.equal(s().agents.length, 1);
  assert.equal(s().agents[0]?.running, true);
  assert.equal(await s().stopAgent("host-agent-9"), true);
  assert.equal(s().agents[0]?.running, false);
  assert.equal(await s().setMobileEnabled(true), true);
  assert.equal(s().mobile?.enabled, true);
  assert.equal(await s().startMobilePairing(), true);
  assert.equal(s().mobile?.pairing?.code, "777-888");
  assert.equal(await s().cancelMobilePairing(), true);
  assert.equal(s().mobile?.pairing, null);
});

// Copy

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return [String((value as (...args: any[]) => unknown)(1, 1)), String((value as (...args: any[]) => unknown)(2000, 2))];
  return Object.values(value as object).flatMap(strings);
}
const shape = (value: unknown): unknown => (typeof value === "object" ? Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, shape(v)])) : typeof value);

test("copy is honest, matches in both languages and has no em or en dashes or sparkle icons", () => {
  assert.equal(en.host.subtitle, HOST_HONEST_COPY); assert.match(zh.host.subtitle, /免费/); assert.match(zh.host.subtitle, /绝不会合并到 main/);
  assert.deepEqual(shape(zh.host), shape(en.host)); assert.notEqual(zh.settings_host, en.settings_host);
  for (const line of [...strings(en.host), ...strings(zh.host), en.settings_host, zh.settings_host]) assert.doesNotMatch(line, DASHES);
  for (const file of ["electron/cloud-sessions/host-client.ts", "src/stores/alwaysOnHostStore.ts", "src/components/AlwaysOnHostSettings.tsx", "tests/always-on-host-ui.test.ts"]) {
    const source = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, DASHES, file);
    if (file.startsWith("src/")) {
      assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b|<select|type="checkbox"|window\.confirm|Sparkles|Sparkle|\u2726|\u2728/i, file);
    }
  }
});

// The settings view

const noop = async () => true;
const render = (over: Partial<AlwaysOnHostViewProps>) =>
  renderToStaticMarkup(React.createElement(AlwaysOnHostView, {
    config: LOCAL, status: status({ state: "stopped", hostId: null, pid: null, uptimeMs: null, version: null }), intents: [], intentsError: null, agents: [], agentFolders: [], agentsError: null, mobile: null, template: null, loading: false, busy: null, error: null, errorFrom: null,
    refresh: async () => {}, startLocal: noop, stopLocal: noop, configureRemote: noop, resetToLocal: noop, cancelPullIntent: noop, startAgent: noop, stopAgent: noop, setMobileEnabled: noop, startMobilePairing: noop, cancelMobilePairing: noop, loadServiceTemplate: async () => {}, ...over,
  }));

test("view: this Mac, stopped and running", () => {
  const stopped = render({});
  assert.match(stopped, /data-host-status="stopped"/); assert.match(stopped, /Start local host/); assert.doesNotMatch(stopped, /Stop local host/); assert.ok(stopped.includes(HOST_HONEST_COPY));
  assert.doesNotMatch(stopped, /Active terminals/, "counts of a stopped host aren't shown as zero");
  const running = render({ status: status() });
  for (const text of ["Running", "Stop local host", "host-1234", "http://127.0.0.1:7080", "Active terminals", "Active handoffs", "Waiting pulls", "2h 5m", "Refresh"]) assert.ok(running.includes(text), text);
  assert.doesNotMatch(running, /Start local host/);
});

test("view: a remote host shows its details, an empty token field, and no local controls", () => {
  const html = render({ config: REMOTE, status: status({ isLocal: false, label: "Mac mini", baseUrl: REMOTE.baseUrl }) });
  assert.match(html, /Connect remote host/); assert.match(html, /value="https:\/\/mini\.example"/); assert.doesNotMatch(html, /(Start|Stop) local host/); assert.match(html, /can&#x27;t be shown/);
  const token = /<input[^>]*id="always-on-host-token"[^>]*>/.exec(html)?.[0] ?? ""; assert.match(token, /type="password"/); assert.match(token, /value=""/);
  assert.match(render({ config: REMOTE, initialMode: "local" }), /Use this Mac/);
  const failed = render({ initialMode: "remote", error: "refused it", errorFrom: "connect" }); assert.equal(failed.match(/refused it/g)?.length, 1); assert.ok(failed.indexOf("refused it") > failed.indexOf("always-on-host-token"), "beside the form");
  assert.ok(render({ error: "no start", errorFrom: "start" }).includes("no start"));
  for (const [state, label] of [["unreachable", "Can&#x27;t reach it"], ["unauthorized", "Token refused"]] as const) assert.ok(render({ config: REMOTE, status: status({ state, isLocal: false }) }).includes(label));
});

test("view: the queue offers Cancel only while a pull is waiting, and says when it can't be read", () => {
  const html = render({ status: status(), intents: [intent(), intent({ intentId: "intent-2", status: "waiting_host" }), intent({ intentId: "intent-3", status: "running" }), intent({ intentId: "intent-4", status: "needs_review", mode: "artifacts_only", reason: "Epoch changed" })] });
  assert.equal(html.match(/aria-label="Cancel pull of /g)?.length, 2);
  for (const text of ["claude/fix-login @ bbbbbbbb", "Isolated worktree", "Artifacts only", "Waiting for host", "Needs review", "Epoch changed"]) assert.ok(html.includes(text), text);
  assert.match(render({ status: status() }), /Nothing is waiting/); assert.match(render({}), /when the host is running/);
  const failed = render({ status: status(), intentsError: "timed out" }); assert.match(failed, /Couldn&#x27;t read the queue: timed out/); assert.doesNotMatch(failed, /Nothing is waiting/);
  const many = render({ status: status(), intents: Array.from({ length: 13 }, (_, i) => intent({ intentId: `done-${i}`, status: "completed", updatedAt: i })).concat(intent()) });
  assert.match(many, /3 older finished pulls aren&#x27;t shown/); assert.ok(many.indexOf('"intent-1"') < many.indexOf('"done-12"'));
});

test("view: service setup shows the chosen system's file and command", () => {
  const mac = render({ template: buildHostServiceTemplate("darwin") }); assert.match(mac, /macOS launchd/); assert.match(mac, /launchctl bootstrap/); assert.match(mac, /si\.feynest\.host\.plist/); assert.match(mac, /Copy install command/);
  const linux = render({ template: buildHostServiceTemplate("linux") }); assert.match(linux, /systemctl --user enable/); assert.match(linux, /ExecStart=feyn host start/); assert.doesNotMatch(linux, /launchctl/);
});

test("view: host agents section shows live agents with Start/Stop controls and 24/7 iPhone pairing", () => {
  const html = render({
    status: status(),
    agents: [
      agentSession({ sessionKey: "host-agent-1", name: "Nightly Claude", agent: "claude", status: "running", running: true, mode: "default" }),
      agentSession({ sessionKey: "host-agent-2", name: "Finished Codex", agent: "codex", status: "stopped", running: false, mode: "auto", lastReplyPreview: "Done" }),
    ],
    agentFolders: ["/repo"],
    mobile: mobileStatus({
      enabled: true,
      relay: "live",
      roomId: "room-1",
      pairedDevices: 1,
      pairing: { code: "654-321", expiresAt: "2026-12-27T00:00:00.000Z", link: "feynest://pair?code=654321" },
    }),
  });
  assert.match(html, /Start agent/);
  assert.match(html, /data-host-agent="host-agent-1"/);
  assert.match(html, /data-host-agent="host-agent-2"/);
  assert.match(html, /aria-label="Stop host agent Nightly Claude"/);
  assert.doesNotMatch(html, /aria-label="Stop host agent Finished Codex"/);
  assert.match(html, /Mode: default/);
  assert.match(html, /24\/7 iPhone pairing/);
  assert.match(html, /654-321/);
  assert.match(html, /feynest:\/\/pair\?code=654321/);
});

test("settings: Always-on Host lives in Phone & always on and legacy 'host' tab resolves there", () => {
  const modal = fs.readFileSync(new URL("../src/components/SettingsModal.tsx", import.meta.url), "utf8");
  const phonePage = fs.readFileSync(new URL("../src/components/settings/PhoneAlwaysOnPage.tsx", import.meta.url), "utf8");
  const modalStore = fs.readFileSync(new URL("../src/stores/settingsModalStore.ts", import.meta.url), "utf8");
  assert.match(modal, /PhoneAlwaysOnPage/);
  assert.match(phonePage, /AlwaysOnHostSettings/);
  assert.match(modalStore, /case "host":[\s\S]*page:\s*"phone"/);
});
