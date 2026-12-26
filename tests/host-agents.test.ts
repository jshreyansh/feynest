import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { spawn as spawnProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { HostCore } from "../host/host-core";
import { startHostDaemon } from "../host/host-daemon";
import { folderIdForPath } from "../host/host-mobile";
import { HOST_SCHEMA_V1, type HostAgentType } from "../shared/host-contract";
import {
  hmac,
  keyFromX963,
  open as openBox,
  seal,
  x963FromKey,
} from "../electron/mobile-bridge/device-crypto";
import {
  parsePairInvite,
  pairingTranscript,
  type MobileCommand,
  type MobileEvent,
  type MobileWire,
} from "../shared/mobile-protocol";
import type { SocketLike } from "../electron/mobile-bridge/relay-client";
import type { RelayClientFrame } from "../shared/relay-protocol";

class FakeAgentChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: string[] = [];
  killed = false;
  killSignals: Array<NodeJS.Signals | number | undefined> = [];
  ignoreGracefulStop = false;
  onWrite: (line: string) => void = () => {};
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        this.written.push(line);
        this.onWrite(line);
      }
      done();
    },
  });
  kill(signal?: NodeJS.Signals | number) {
    this.killSignals.push(signal);
    if (this.ignoreGracefulStop && signal !== "SIGKILL") {
      return true;
    }
    this.killed = true;
    this.emit("exit", null, typeof signal === "string" ? signal : null);
    return true;
  }
  print(line: string | object) {
    this.stdout.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
  }
}

class FakeRelaySocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  private handlers: Record<string, Array<(arg?: unknown) => void>> = {};
  constructor(readonly url: string) {}
  on(event: string, fn: (arg?: never) => void) {
    (this.handlers[event] ??= []).push(fn as (arg?: unknown) => void);
    return this;
  }
  emit(event: string, arg?: unknown) {
    for (const fn of this.handlers[event] ?? []) fn(arg);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
    this.emit("close", 1000);
  }
  frames(): RelayClientFrame[] {
    return this.sent.filter((s) => s !== "ping").map((s) => JSON.parse(s) as RelayClientFrame);
  }
  openAndWelcome() {
    this.readyState = 1;
    this.emit("open");
    this.emit("message", JSON.stringify({ t: "welcome", v: 1, role: "mac", id: "mac", devices: [] }));
  }
  deliverFromPhone(from: string, wire: MobileWire) {
    this.emit("message", JSON.stringify({ t: "recv", from, wire }));
  }
}

class SimulatedPhone {
  readonly deviceId = crypto.randomUUID();
  readonly agree = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly faceId = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  key: Buffer | null = null;
  seq = 0;

  pairRequest(macId: string, code: string): MobileWire {
    const agreeKey = x963FromKey(this.agree.publicKey);
    const faceIdKey = x963FromKey(this.faceId.publicKey);
    return {
      kind: "pair_request",
      deviceId: this.deviceId,
      deviceName: "Test iPhone",
      agreeKey,
      faceIdKey,
      proof: hmac(code, pairingTranscript({ macId, deviceId: this.deviceId, agreeKey, faceIdKey })),
    };
  }

  derive(macId: string, macAgreeKey: string): void {
    const secret = crypto.diffieHellman({ privateKey: this.agree.privateKey, publicKey: keyFromX963(macAgreeKey) });
    this.key = Buffer.from(
      crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId}`), Buffer.from("feynest-mobile-v1"), 32),
    );
  }

  command(cmd: MobileCommand): MobileWire {
    this.seq += 1;
    return {
      kind: "cmd",
      from: this.deviceId,
      box: seal(this.key!, JSON.stringify({ v: 1, seq: this.seq, at: new Date().toISOString(), cmd })),
    };
  }

  read(wire: MobileWire): MobileEvent | null {
    if (wire.kind !== "evt" || wire.to !== this.deviceId) return null;
    const plain = openBox(this.key!, wire.box);
    return plain ? (JSON.parse(plain) as MobileEvent) : null;
  }
}

function makeFakeSpawn() {
  const children: FakeAgentChild[] = [];
  const spawned: Array<{ command: string; args: readonly string[]; cwd: string; env: Record<string, string | undefined> }> = [];
  const spawn = (command: string, args: readonly string[], options: { cwd?: string | URL; env?: NodeJS.ProcessEnv }) => {
    const child = new FakeAgentChild();
    children.push(child);
    spawned.push({ command, args, cwd: String(options.cwd ?? ""), env: { ...(options.env ?? {}) } });
    return child as unknown as ChildProcessWithoutNullStreams;
  };
  return { children, spawned, spawn };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function asyncCli(args: string[]): Promise<string> {
  const child = spawnProcess(process.execPath, ["--import", "tsx", path.resolve("cli/feynest.ts"), "host", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += d;
  });
  child.stderr.on("data", (d) => {
    stderr += d;
  });
  const [code] = await once(child, "close");
  if (code !== 0) throw new Error(`CLI failed (${code}): ${stderr || stdout}`);
  return stdout;
}

test("HostCore runs claude, codex, antigravity, and opencode in safe mode, persists transcripts, and never touches state.json", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-agents-core-"));
  const repo = path.join(dir, "repo");
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(repo);
  fs.mkdirSync(dataDir);
  const desktopStateFile = path.join(dataDir, "state.json");
  const desktopStateContent = JSON.stringify({ workspace: { canvases: [] } });
  fs.writeFileSync(desktopStateFile, desktopStateContent);

  const fake = makeFakeSpawn();
  const core = new HostCore({ dataDir, folders: [repo], spawn: fake.spawn, agentStopTimeoutMs: 100 });
  t.after(async () => {
    await core.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Never silently full-access.
  await assert.rejects(
    () => core.startAgent({ agent: "claude", cwd: repo, mode: "full-access" }),
    /Full access/,
  );

  // Start all 4 supported harnesses in default safe modes.
  const expected: Array<[HostAgentType, string, string]> = [
    ["claude", "claude", "default"],
    ["codex", "codex", "auto"],
    ["antigravity", "agy", "auto"],
    ["opencode", "opencode", "default"],
  ];
  const startedKeys: string[] = [];
  for (const [agent, command, expectedMode] of expected) {
    const session = await core.startAgent({ agent, cwd: repo, name: `Worker ${agent}` });
    assert.equal(session.schema, HOST_SCHEMA_V1);
    assert.equal(session.agent, agent);
    assert.equal(session.running, true);
    assert.equal(session.mode, expectedMode);
    assert.notEqual(session.mode, "full-access");
    assert.equal(fake.spawned.at(-1)?.command, command);
    startedKeys.push(session.sessionKey);
  }

  // Real activeTerminals and activeAgents reported in HostStatusV1.
  const liveStatus = core.status("http://127.0.0.1:7080", Date.now());
  assert.equal(liveStatus.activeAgents, 4);
  assert.equal(liveStatus.activeTerminals, 4);
  assert.equal(liveStatus.mobileEnabled, false);

  // Simulate Claude replying on stdout so transcript persists under <dataDir>/host/sessions/.
  const claudeChild = fake.children[0]!;
  await core.sendAgentMessage(startedKeys[0]!, { text: "Check tests" });
  claudeChild.print({ type: "system", subtype: "init", session_id: "claude-sess-42", model: "claude-sonnet-4-6" });
  claudeChild.print({ type: "stream_event", event: { type: "message_start", message: { id: "msg_1", model: "claude-sonnet-4-6", role: "assistant", content: [] } }, parent_tool_use_id: null });
  claudeChild.print({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null });
  claudeChild.print({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "All tests are green." } }, parent_tool_use_id: null });
  claudeChild.print({ type: "stream_event", event: { type: "content_block_stop", index: 0 }, parent_tool_use_id: null });
  claudeChild.print({ type: "result", subtype: "success", session_id: "claude-sess-42", result: "All tests are green.", duration_ms: 120 });
  await tick();

  const detail = core.getAgentDetail(startedKeys[0]!);
  assert.ok(detail);
  assert.equal(detail.session.providerSessionId, "claude-sess-42");
  assert.match(detail.session.lastReplyPreview ?? "", /All tests are green/);
  assert.ok(detail.messages.some((m) => m.role === "user" && m.text.includes("Check tests")));
  assert.ok(detail.messages.some((m) => m.role === "assistant" && m.text.includes("All tests are green")));

  // Verify persistence files under <dataDir>/host/sessions/ and private modes.
  const indexFile = path.join(core.hostDir, "sessions", "index.json");
  const transcriptFile = path.join(core.hostDir, "sessions", `${startedKeys[0]}.jsonl`);
  assert.equal(fs.statSync(indexFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(transcriptFile).mode & 0o777, 0o600);

  // Desktop state.json is completely untouched.
  assert.equal(fs.readFileSync(desktopStateFile, "utf8"), desktopStateContent);

  // Close stops all running children (even one that ignores graceful SIGTERM).
  fake.children[1]!.ignoreGracefulStop = true;
  await core.close();
  assert.ok(fake.children.every((c) => c.killed));
  assert.ok(fake.children[1]!.killSignals.includes("SIGKILL"));

  // After restart, persisted sessions and transcripts reload as stopped without auto-spawning.
  const restarted = new HostCore({ dataDir, folders: [repo], spawn: fake.spawn });
  t.after(() => restarted.close());
  const loaded = restarted.listAgents();
  assert.equal(loaded.length, 4);
  assert.ok(loaded.every((s) => s.running === false && s.status === "stopped"));
  assert.equal(restarted.status("http://127.0.0.1:7080", Date.now()).activeAgents, 0);
  const persistedDetail = restarted.getAgentDetail(startedKeys[0]!);
  assert.ok(persistedDetail?.messages.some((m) => m.role === "assistant" && m.text.includes("All tests are green")));
});

test("HostCore refuses unauthorized folders and symlink escapes for agent launches", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-agents-scope-"));
  const repo = path.join(dir, "repo");
  const outside = path.join(dir, "outside");
  const alias = path.join(dir, "alias");
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(repo);
  fs.mkdirSync(outside);
  fs.symlinkSync(repo, alias);

  const fake = makeFakeSpawn();
  const core = new HostCore({ dataDir, folders: [alias], spawn: fake.spawn });
  t.after(async () => {
    await core.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await assert.rejects(() => core.startAgent({ agent: "claude", cwd: outside }), /authorized/);
  await assert.rejects(() => core.startAgent({ agent: "claude", cwd: "relative/path" }), /absolute/);

  // Swap symlink target after registration -> must fail closed.
  fs.unlinkSync(alias);
  fs.symlinkSync(outside, alias);
  await assert.rejects(() => core.startAgent({ agent: "claude", cwd: alias }), /authorized/);
  assert.equal(fake.spawned.length, 0);
});

test("Authenticated Host HTTP API supports agent list/start/detail/message/answer/stop and enforces auth and validation", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-agents-http-"));
  const repo = path.join(dir, "repo");
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(repo);

  const fake = makeFakeSpawn();
  const daemon = await startHostDaemon({
    dataDir,
    folders: [repo],
    port: 0,
    spawn: fake.spawn,
    agentStopTimeoutMs: 100,
  });
  t.after(async () => {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const req = async (route: string, method = "GET", body?: unknown, token: string | null = daemon.core.token) => {
    const res = await fetch(daemon.baseUrl + route, {
      method,
      headers: {
        ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  // Unauthenticated requests to every new route return 401.
  for (const [route, method] of [
    ["/v1/host/agents", "GET"],
    ["/v1/host/agents", "POST"],
    ["/v1/host/agents/host-1234", "GET"],
    ["/v1/host/agents/host-1234/message", "POST"],
    ["/v1/host/agents/host-1234/stop", "POST"],
    ["/v1/host/agents/host-1234/answer", "POST"],
    ["/v1/host/mobile/status", "GET"],
    ["/v1/host/mobile/enable", "POST"],
    ["/v1/host/mobile/pair", "POST"],
  ]) {
    assert.equal((await req(route, method, undefined, null)).status, 401, `${method} ${route}`);
    assert.equal((await req(route, method, undefined, "x".repeat(43))).status, 401, `${method} ${route}`);
  }

  // Strict validation rejects bad inputs.
  assert.equal((await req("/v1/host/agents", "POST", { agent: "claude", cwd: "/tmp" })).status, 400);
  assert.equal((await req("/v1/host/agents", "POST", { agent: "claude", cwd: repo, mode: "full-access" })).status, 400);
  assert.equal((await req("/v1/host/agents", "POST", { agent: "bash", cwd: repo })).status, 400);
  assert.equal((await req("/v1/host/agents", "POST", { agent: "claude", cwd: repo, extra: "nope" })).status, 400);
  assert.equal((await req("/v1/host/agents/unknown-agent-id", "GET")).status, 404);
  assert.equal((await req("/v1/host/agents", "PUT")).status, 405);

  // Start a Claude agent via HTTP.
  const started = await req("/v1/host/agents", "POST", {
    agent: "claude",
    cwd: repo,
    name: "HTTP Builder",
    prompt: "Run checks",
  });
  assert.equal(started.status, 201);
  assert.equal(started.body.ok, true);
  const id = started.body.agent.sessionKey as string;
  assert.equal(started.body.agent.mode, "default");

  const listed = await req("/v1/host/agents");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.agents.length, 1);
  assert.equal(listed.body.folders.length, 1);

  const status = await req("/v1/host/status");
  assert.equal(status.body.activeAgents, 1);
  assert.equal(status.body.activeTerminals, 1);

  // Simulate Claude asking for Bash approval, inspect via GET detail, and answer via POST answer.
  const child = fake.children[0]!;
  child.print({
    type: "control_request",
    request_id: "req-approve-1",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "pnpm test" } },
  });
  await tick();

  const detailBefore = await req(`/v1/host/agents/${id}`);
  assert.equal(detailBefore.status, 200);
  assert.equal(detailBefore.body.detail.openAsks.length, 1);
  assert.equal(detailBefore.body.detail.openAsks[0].toolName, "Bash");

  const answered = await req(`/v1/host/agents/${id}/answer`, "POST", {
    requestId: "req-approve-1",
    kind: "approval",
    decision: "allow_once",
  });
  assert.equal(answered.status, 200);
  assert.equal(answered.body.result.ok, true);
  assert.equal(answered.body.result.outcome, "answered");
  assert.ok(child.written.some((line) => line.includes("req-approve-1") && line.includes("allow")));

  // Send follow-up message.
  const messaged = await req(`/v1/host/agents/${id}/message`, "POST", { text: "Summarize results" });
  assert.equal(messaged.status, 200);
  assert.ok(child.written.some((line) => line.includes("Summarize results")));

  // Non-empty body on stop is rejected.
  assert.equal((await req(`/v1/host/agents/${id}/stop`, "POST", { force: true })).status, 400);

  // Stop agent cleanly via CLI `feyn host agents` + `feyn host stop-agent`.
  const cliAgents = JSON.parse(await asyncCli(["agents", "--dir", dataDir]));
  assert.equal(cliAgents.agents.length, 1);
  assert.equal(cliAgents.agents[0].sessionKey, id);

  const cliStopped = JSON.parse(await asyncCli(["stop-agent", id, "--dir", dataDir]));
  assert.equal(cliStopped.ok, true);
  assert.equal(cliStopped.agent.running, false);
  assert.equal((await req("/v1/host/status")).body.activeAgents, 0);
});

test("Optional opt-in 24/7 iPhone pairing stays off by default, uses host/mobile.json, and exposes Always-on workdesk over E2EE relay", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-mobile-pair-"));
  const repo = path.join(dir, "my-app");
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(repo);

  const fake = makeFakeSpawn();
  const sockets: FakeRelaySocket[] = [];
  const daemon = await startHostDaemon({
    dataDir,
    folders: [repo],
    label: "Home Mac mini",
    port: 0,
    spawn: fake.spawn,
    mobileRelay: () => ({ url: "https://relay.example" }),
    mobileConnect: (url) => {
      const socket = new FakeRelaySocket(url);
      sockets.push(socket);
      return socket;
    },
  });
  t.after(async () => {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Off by default: no mobile.json created, no relay connection opened.
  assert.equal(fs.existsSync(path.join(daemon.core.hostDir, "mobile.json")), false);
  assert.equal(fs.existsSync(path.join(dataDir, "mobile.json")), false);
  assert.equal(sockets.length, 0);
  assert.equal(daemon.core.getMobileStatus().enabled, false);

  // Opt in via CLI `feyn host pair`.
  const pairedOut = JSON.parse(await asyncCli(["pair", "--dir", dataDir]));
  assert.equal(pairedOut.ok, true);
  assert.equal(pairedOut.mobile.enabled, true);
  assert.ok(pairedOut.mobile.pairing?.code);
  assert.ok(pairedOut.mobile.pairing?.link.startsWith("feynest://pair?"));
  assert.equal(fs.existsSync(path.join(daemon.core.hostDir, "mobile.json")), true);
  assert.equal(fs.statSync(path.join(daemon.core.hostDir, "mobile.json")).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(dataDir, "mobile.json")), false, "Desktop mobile.json must remain untouched");
  assert.equal(sockets.length, 1);

  const socket = sockets[0]!;
  socket.openAndWelcome();

  // Complete real E2EE pairing handshake as a simulated iPhone.
  const invite = parsePairInvite(pairedOut.mobile.pairing.link);
  assert.ok(invite);
  assert.equal(invite.macName, "Home Mac mini");
  const phone = new SimulatedPhone();
  socket.deliverFromPhone(phone.deviceId, phone.pairRequest(invite.macId, invite.code));
  await tick();

  const pairFrame = socket.frames().find(
    (frame): frame is Extract<RelayClientFrame, { t: "send" }> =>
      frame.t === "send" && (frame.wire as MobileWire).kind === "pair_result",
  );
  assert.ok(pairFrame);
  const pairResult = pairFrame.wire as Extract<MobileWire, { kind: "pair_result" }>;
  assert.equal(pairResult.ok, true);
  phone.derive(invite.macId, pairResult.macAgreeKey!);
  assert.equal(daemon.core.getMobileStatus().pairedDevices, 1);

  // Phone sends hello and receives the host's own Always-on workdesk.
  const beforeFrames = socket.frames().length;
  socket.deliverFromPhone(phone.deviceId, phone.command({ type: "hello" }));
  await tick();
  await tick();

  const events = socket
    .frames()
    .slice(beforeFrames)
    .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send")
    .map((f) => phone.read(f.wire as MobileWire))
    .filter((ev): ev is MobileEvent => ev !== null);

  const workdesksEvt = events.find((e): e is Extract<MobileEvent, { type: "workdesks" }> => e.type === "workdesks");
  assert.ok(workdesksEvt);
  assert.equal(workdesksEvt.workdesks.length, 1);
  assert.equal(workdesksEvt.workdesks[0]!.name, "Always-on");
  assert.equal(workdesksEvt.workdesks[0]!.workdeskId, `always-on:${daemon.core.identity.hostId}`);
  const expectedFolderId = folderIdForPath(fs.realpathSync(repo));
  assert.equal(workdesksEvt.workdesks[0]!.folders[0]!.folderId, expectedFolderId);

  // Phone spawns a host-owned agent on the Always-on workdesk using folderId (never a raw path).
  const beforeSpawn = socket.frames().length;
  socket.deliverFromPhone(
    phone.deviceId,
    phone.command({
      type: "spawn_agent",
      workdeskId: `always-on:${daemon.core.identity.hostId}`,
      folderId: expectedFolderId,
      agent: "codex",
      name: "Phone spawned codex",
    }),
  );
  await tick();
  await tick();

  const spawnEvents = socket
    .frames()
    .slice(beforeSpawn)
    .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send")
    .map((f) => phone.read(f.wire as MobileWire))
    .filter((ev): ev is MobileEvent => ev !== null);
  const spawnedEvt = spawnEvents.find((e): e is Extract<MobileEvent, { type: "agent_spawned" }> => e.type === "agent_spawned");
  assert.ok(spawnedEvt);
  assert.equal(spawnedEvt.thread.agent, "codex");
  assert.equal(spawnedEvt.thread.name, "Phone spawned codex");
  assert.equal(daemon.core.listAgents().length, 1);
  assert.equal(daemon.core.listAgents()[0]!.mode, "auto");

  // Disable mobile cleanly via CLI `feyn host pair --disable`.
  const disabled = JSON.parse(await asyncCli(["pair", "--disable", "--dir", dataDir]));
  assert.equal(disabled.ok, true);
  assert.equal(disabled.mobile.enabled, false);
  assert.equal(socket.closed, true);
});
