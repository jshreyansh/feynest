import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { pathToFileURL } from "node:url";
import { WorkerDaemonClient, LOST_WORKER_EXIT_CODE } from "../electron/worker-daemon/client.ts";
import { startWorkerDaemonServer, WorkerDaemonAlreadyRunningError, type WorkerDaemonServerOptions } from "../electron/worker-daemon/server.ts";
import { WORKER_DAEMON_PROTOCOL_VERSION } from "../electron/worker-daemon/protocol.ts";
import { readWorkerDaemonStatus, workerDaemonEnabled, writeWorkerDaemonPreference } from "../electron/worker-daemon/gate.ts";
import { PtyManager } from "../electron/pty-manager.ts";
import { TerminalCredentials } from "../electron/terminal-credentials.ts";
import { HookReceiver } from "../electron/hook-receiver.ts";

/**
 * The detached worker service against real processes in their own process
 * groups, as node-pty makes them, over the real socket.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fwd-"));
const started = new Set<number>();
after(() => {
  for (const pid of started) try { process.kill(-pid, "SIGKILL"); } catch {}
  fs.rmSync(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
async function until(what: string, check: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${what}`);
    await sleep(10);
  }
}

const spawnPty = ((file: string, args: string[], opts: { cwd: string; env: Record<string, string> }) => {
  const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  started.add(child.pid!);
  child.stdout.setEncoding("utf8");
  return {
    pid: child.pid!,
    write: (d: string) => child.stdin.write(d),
    resize() {},
    kill: (name?: NodeJS.Signals) => child.kill(name ?? "SIGHUP"),
    onData: (cb: (d: string) => void) => child.stdout.on("data", cb),
    onExit: (cb: (e: { exitCode: number }) => void) => child.on("close", (code) => cb({ exitCode: code ?? 129 })),
  };
}) as unknown as WorkerDaemonServerOptions["spawnPty"];

let count = 0;
async function daemon(over: Partial<WorkerDaemonServerOptions> = {}) {
  const dir = path.join(root, String(count++));
  const at = { socketPath: path.join(dir, "d.sock"), metaPath: path.join(dir, "d.json") };
  let shutDown = false;
  const server = await startWorkerDaemonServer({ ...at, idleShutdownMs: 0, killGraceMs: 200, spawnPty, onShutdown: () => { shutDown = true; }, ...over });
  return { ...at, dir, server, client: () => new WorkerDaemonClient(at), isShutDown: () => shutDown };
}
const sh = (terminalId: string, script: string) => ({
  terminalId, file: "/bin/sh", args: ["-c", script], cwd: root, env: { PATH: process.env.PATH! }, cols: 80, rows: 24,
});

test("gate: the service is on unless turned off, and when it can't run nothing is contacted to say so", async () => {
  assert.equal(workerDaemonEnabled({}), true);
  assert.equal(workerDaemonEnabled({ FEYNEST_WORKER_DAEMON: "0" }), false);
  assert.equal(workerDaemonEnabled({ FEYNEST_WORKER_DAEMON: "true" }), true, "not an override: the setting decides");
  assert.equal(workerDaemonEnabled({ FEYNEST_WORKER_DAEMON: "1" }), true);
  // The Settings switch: kept owner-only, and never over the environment.
  const prefPath = path.join(root, "pref", "worker-daemon-pref.json");
  assert.equal(workerDaemonEnabled({}, { prefPath, available: true }), true, "on until turned off");
  assert.equal(workerDaemonEnabled({}, { prefPath, available: false }), false, "nothing to launch");
  writeWorkerDaemonPreference(prefPath, false);
  assert.equal(fs.statSync(prefPath).mode & 0o777, 0o600);
  assert.equal(workerDaemonEnabled({}, { prefPath, available: true }), false);
  assert.equal(workerDaemonEnabled({ FEYNEST_WORKER_DAEMON: "1" }, { prefPath, available: true }), true);
  writeWorkerDaemonPreference(prefPath, true);
  assert.equal(workerDaemonEnabled({}, { prefPath, available: true }), true);
  assert.equal(workerDaemonEnabled({ FEYNEST_WORKER_DAEMON: "0" }, { prefPath, available: true }), false);
  assert.equal(workerDaemonEnabled({ FEYNEST_WORKER_DAEMON: "1" }, { prefPath, available: false }), false, "nothing to launch");
  fs.writeFileSync(prefPath, "{ broken");
  assert.equal(workerDaemonEnabled({}, { prefPath, available: true }), true);
  const began = performance.now();
  assert.deepEqual(await readWorkerDaemonStatus(null), { enabled: false, available: false, envOverride: null, connected: false, liveCount: 0, sessions: [], incompatible: null });
  assert.ok(performance.now() - began < 100);

  // Without a service, a worker marked to outlive the app starts as any other does.
  const off = new PtyManager({});
  const survivors = await off.reattachFromDaemon(() => assert.fail("nothing to reattach"));
  assert.equal(survivors.aliveTerminalIds.size, 0);
  assert.equal(off.detachAllDaemonized(), 0);
});

test("gate: main makes a client only behind it, and every daemon and delegation IPC checks its sender's frame", () => {
  const main = fs.readFileSync(new URL("../electron/main.ts", import.meta.url), "utf8");
  assert.equal(main.match(/new WorkerDaemonClient\(/g)?.length, 1);
  // The client exists while the switch is off, so turning it back on needs no restart
  // and workers left from before stay listed; new workers go to it only while on.
  assert.match(main, /const workerDaemonClient =\s*workerDaemonAvailable && workerDaemonEnv !== "off"\s*\?\s*new WorkerDaemonClient\(/);
  assert.match(main, /let workerDaemonActive = workerDaemonEnabled\(/);
  assert.match(main, /workerDaemonActive && workerDaemonClient && options\.origin === "agent"[\s\S]{0,120}daemonize: true/);
  assert.match(main, /new PtyManager\(workerDaemonClient \? \{ daemon: workerDaemonClient \} : \{\}\)/);
  assert.match(main, /if \(workerDaemonClient\) terminalCredentials\.usePersistedSecret/);
  const handlers = [...main.matchAll(/ipcMain\.handle\(\s*"((?:delegations|daemon):[^"]+)"[\s\S]*?\n {2}\}\);/g)];
  assert.deepEqual(handlers.map((h) => h[1]).sort(), ["daemon:set-enabled", "daemon:shutdown", "daemon:status", "daemon:stop-session", "delegations:cancel", "delegations:list"]);
  for (const [body, name] of handlers) assert.match(body, /if \(!wakeSender\(event\)/, name);
  assert.match(main, /wakeSender = [\s\S]{0,300}senderFrame/);
});

test("P1-1: what a worker is and which tools it has come back with it", async () => {
  const d = await daemon();
  const first = d.client();
  const app1 = new PtyManager({ daemon: first, buildLaunchSpec: async (o) => ({ cwd: o.cwd, file: "/bin/sh", args: ["-c", "sleep 30"], env: { PATH: process.env.PATH! } }) });
  await app1.create({ cwd: root, terminalId: "t", daemonize: true, daemonMeta: { provider: "claude", toolPack: "reviewer" } });
  app1.detachAllDaemonized();

  const app2 = new PtyManager({ daemon: d.client() });
  const back: Array<{ provider?: string; toolPack?: string }> = [];
  await app2.reattachFromDaemon((_id, info) => back.push({ provider: info.provider, toolPack: info.toolPack }));
  assert.deepEqual(back, [{ provider: "claude", toolPack: "reviewer" }]);
  await d.server.close();
});

test("P1-1: the credential secret is kept owner-only, and one others could read is replaced", () => {
  const file = path.join(root, "secret", "terminal-credentials.key");
  const one = new TerminalCredentials();
  one.usePersistedSecret(file);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const token = one.tokenFor("t1");

  const relaunched = new TerminalCredentials();
  assert.equal(relaunched.verify("t1", token), null, "a launch's own secret doesn't know it");
  relaunched.usePersistedSecret(file);
  assert.equal(relaunched.verify("t1", token), "t1");
  assert.equal(relaunched.verify("t2", token), null);

  fs.chmodSync(file, 0o644);
  relaunched.usePersistedSecret(file);
  assert.equal(relaunched.verify("t1", token), null);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  // Not through a link, and not over what it points at.
  const target = path.join(root, "secret", "elsewhere");
  fs.writeFileSync(target, "ab".repeat(32), { mode: 0o600 });
  fs.rmSync(file);
  fs.symlinkSync(target, file);
  relaunched.usePersistedSecret(file);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(target, "utf8"), "ab".repeat(32));
});

test("P1-1: the hook socket is stable, owner-only, and safe with stale and busy ones", async () => {
  const stable = path.join(root, "hooks", "h.sock");
  fs.mkdirSync(path.dirname(stable), { recursive: true });
  const crashed = spawn(process.execPath, ["-e", `require("net").createServer().listen(${JSON.stringify(stable)}, () => process.kill(process.pid, "SIGKILL"))`], { stdio: "ignore" });
  await new Promise((r) => crashed.on("exit", r));
  assert.ok(fs.existsSync(stable), "the crash left its socket");

  const app = new HookReceiver(() => {});
  assert.equal(await app.start(stable), stable);
  assert.equal(fs.statSync(stable).mode & 0o777, 0o600);

  // Another copy of the app takes a path of its own, and leaves this one's alone.
  const other = new HookReceiver(() => {});
  const otherPath = await other.start(stable);
  assert.notEqual(otherPath, stable);
  other.stop();
  assert.ok(fs.existsSync(stable));
  assert.equal(app.getHealth().parseErrors, 0, "being looked at isn't an event");
  app.stop();
  assert.equal(await app.start(stable), stable, "the next launch listens at the same path");
  app.stop();
});

test("P1-2: a live worker is never replaced unless that's asked for", async () => {
  const d = await daemon();
  const c = d.client();
  const first = await c.spawnSession(sh("t", "echo FIRST; sleep 30"));
  let said = "";
  first.onData((x) => { said += x; });
  await until("its output", () => said.includes("FIRST"));
  const again = await c.spawnSession(sh("t", "echo SECOND; sleep 30"));
  assert.equal(again.pid, first.pid);
  assert.equal(again.instanceId, first.instanceId);
  assert.match(again.existing!.replay, /FIRST/);
  assert.ok(alive(first.pid));

  const replaced = await c.spawnSession({ ...sh("t", "echo THIRD; sleep 30"), replace: true });
  assert.notEqual(replaced.instanceId, first.instanceId);
  assert.equal(replaced.existing, undefined);
  await until("the replaced one to go", () => !alive(first.pid));
  assert.ok(alive(replaced.pid));
  await d.server.close();
});

test("P1-2: a tile opened again takes the worker it has, with its output and tools", async () => {
  const d = await daemon();
  const launch = async (o: { cwd: string }) => ({ cwd: o.cwd, file: "/bin/sh", args: ["-c", "echo HELLO; sleep 30"], env: { PATH: process.env.PATH! } });
  const c = d.client();
  const app = new PtyManager({ daemon: c, buildLaunchSpec: launch as never });
  const id = await app.create({ cwd: root, terminalId: "t", daemonize: true, daemonMeta: { toolPack: "researcher" } });
  app.onData(id, (data) => app.captureOutput(id, data));
  await until("its output", () => app.getReplay(id).includes("HELLO"));
  app.detachAllDaemonized();
  const next = new PtyManager({ daemon: d.client(), buildLaunchSpec: launch as never });
  let meta: unknown;
  const taken = await next.create({ cwd: root, terminalId: "t", daemonize: true, onExistingWorker: (m) => { meta = m; } });
  assert.match(next.getReplay(taken), /HELLO/);
  assert.equal((meta as { toolPack?: string }).toolPack, "researcher");
  assert.equal((await d.client().listSessions()).length, 1);
  await d.server.close();
});

test("P1-3 and exit records: the service stays until an exit has been read and saved", async () => {
  const d = await daemon({ idleShutdownMs: 60 });
  const c = d.client();
  await c.spawnSession(sh("t", "exit 7"));
  await until("the exit to be kept", async () => (await c.listSessions()).some((s) => !s.alive));
  c.disconnect();
  await sleep(300);
  assert.equal(d.isShutDown(), false, "an unread exit keeps it");

  // An app that crashes between reading and saving finds it again.
  const crashed = new PtyManager({ daemon: d.client() });
  assert.equal((await crashed.reattachFromDaemon()).exitedTargets.get("t")?.exitCode, 7);
  const app = new PtyManager({ daemon: d.client() });
  const again = await app.reattachFromDaemon();
  assert.equal(again.exitedTargets.get("t")?.exitCode, 7);
  await again.forgetExits();
  assert.equal((await d.client().listSessions()).length, 0);
  await d.server.close();
});

test("P1-3: with nothing left it does stop by itself", async () => {
  const d = await daemon({ idleShutdownMs: 60 });
  await until("it to stop", d.isShutDown);
  assert.equal(fs.existsSync(d.socketPath), false);
  assert.equal(fs.existsSync(d.metaPath), false);
});

test("P1-4: an old worker's end isn't told of the new one, and old handles don't reach it", async () => {
  const d = await daemon();
  const c = d.client();
  for (let i = 0; i < 5; i++) {
    const old = await c.spawnSession(sh("t" + i, "sleep 30"));
    const next = await c.spawnSession({ ...sh("t" + i, "while read l; do echo GOT_$l; done"), replace: true });
    let ended = false;
    let said = "";
    next.onExit(() => { ended = true; });
    next.onData((x) => { said += x; });
    const oldEnded = new Promise((r) => old.onExit(r));
    old.write("wrong\n");
    old.kill();
    await oldEnded;
    next.write("right\n");
    await until("its own output", () => said.includes("GOT_right"));
    assert.equal(ended, false);
    assert.ok(alive(next.pid));
    assert.ok(!said.includes("wrong"));
  }
  await d.server.close();
});

test("P1-5: a worker that ignores the hang-up is killed, with what it started", async () => {
  const d = await daemon({ killGraceMs: 300 });
  const c = d.client();
  const h = await c.spawnSession(sh("t", "trap '' HUP; (trap '' HUP; echo CHILD_$(exec sh -c 'echo $PPID'); while :; do sleep 0.1; done) & echo READY; while :; do sleep 0.1; done"));
  let said = "";
  h.onData((x) => { said += x; });
  await until("both to run", () => /CHILD_\d+/.test(said) && said.includes("READY"));
  const child = Number(/CHILD_(\d+)/.exec(said)![1]);
  let ended = false;
  h.onExit(() => { ended = true; });
  const began = Date.now();
  h.kill();
  await sleep(100);
  assert.equal((await c.listSessions())[0]?.closing, true, "still listed while it's on its way out");
  await until("it to die", () => !alive(h.pid) && !alive(child));
  assert.ok(Date.now() - began < 2_000);
  await until("its exit", () => ended);
  await until("it to leave the list", async () => (await c.listSessions()).length === 0);
  await d.server.close();
});

test("P1-5: the shipped grace is within one to two seconds", () => {
  const source = fs.readFileSync(new URL("../electron/worker-daemon/server.ts", import.meta.url), "utf8");
  const ms = Number(/const KILL_GRACE_MS = ([\d_]+)/.exec(source)![1].replace(/_/g, ""));
  assert.ok(ms >= 1_000 && ms <= 2_000, String(ms));
});

test("P1-6: when the service dies, each terminal is told its worker ended", async () => {
  const d = await daemon();
  // The app's end of the socket, cut the way a killed service cuts it.
  const proxied = path.join(d.dir, "p.sock");
  const pipes: net.Socket[] = [];
  const proxy = net.createServer((s) => {
    const up = net.createConnection(d.socketPath);
    pipes.push(s, up);
    s.on("error", () => {});
    up.on("error", () => {});
    s.pipe(up).pipe(s);
  });
  await new Promise<void>((r) => proxy.listen(proxied, r));
  const metaPath = path.join(d.dir, "p.json");
  fs.writeFileSync(metaPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(d.metaPath, "utf8")), socketPath: proxied }));
  const c = new WorkerDaemonClient({ socketPath: proxied, metaPath });
  const h = await c.spawnSession(sh("t", "echo UP; while read l; do echo GOT_$l; done"));
  const exits: number[] = [];
  let said = "";
  h.onExit((e) => exits.push(e.exitCode));
  h.onData((x) => { said += x; });
  await until("output", () => said.includes("UP"));

  // Only the socket was lost: the worker goes on where it was.
  pipes.splice(0).forEach((s) => s.destroy());
  await until("it to reconnect", () => c.isConnected() && pipes.length > 0);
  await sleep(50);
  h.write("back\n");
  await until("output after it", () => said.includes("GOT_back"));
  assert.deepEqual(exits, []);

  // The service is gone.
  proxy.close();
  fs.rmSync(metaPath);
  pipes.splice(0).forEach((s) => s.destroy());
  await until("an exit", () => exits.length > 0);
  assert.deepEqual(exits, [LOST_WORKER_EXIT_CODE]);
  await d.server.close();
});

test("P1-7: a service of another version with live workers is left alone and said; an idle one makes way", async () => {
  const d = await daemon();
  const c = d.client();
  const h = await c.spawnSession(sh("t", "sleep 30"));
  c.disconnect();
  const real = JSON.parse(fs.readFileSync(d.metaPath, "utf8"));
  fs.writeFileSync(d.metaPath, JSON.stringify({ ...real, protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION + 1 }));
  const app = new WorkerDaemonClient({ socketPath: d.socketPath, metaPath: d.metaPath, daemonScriptPath: "/nowhere" });
  assert.deepEqual(await app.listSessions(), []);
  assert.deepEqual(await app.incompatibleDaemon(), { pid: process.pid, protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION + 1, liveCount: 1 });
  await assert.rejects(app.ping(), /another version .*1 worker/);
  assert.ok(alive(h.pid));
  const status = await readWorkerDaemonStatus(app);
  assert.equal(status.enabled, true);
  assert.equal(status.incompatible?.liveCount, 1);
  // Stop in Settings reaches it, and its worker with it.
  await app.shutdown();
  await until("both to go", () => d.isShutDown() && !alive(h.pid));

  // With no workers it's stopped, and the start goes on (to a script that isn't there, here).
  const idle = await daemon();
  fs.writeFileSync(idle.metaPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(idle.metaPath, "utf8")), protocolVersion: 1 }));
  await assert.rejects(new WorkerDaemonClient({ socketPath: idle.socketPath, metaPath: idle.metaPath, daemonScriptPath: "/nowhere" }).ping(), /script is unavailable/);
  assert.ok(idle.isShutDown());
});

test("P1-7: concurrent cold starts end with one service that has every worker, and the token is never in its arguments", async () => {
  const dir = path.join(root, "cold");
  fs.mkdirSync(dir);
  const starts = path.join(dir, "starts");
  const script = path.join(dir, "daemon.mjs");
  const repo = (p: string) => pathToFileURL(path.resolve(import.meta.dirname, "..", p)).href;
  fs.writeFileSync(script, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(starts)}, process.pid + "\\n");
import { register } from ${JSON.stringify(repo("node_modules/tsx/dist/esm/api/index.mjs"))}; register();
await import(${JSON.stringify(repo("electron/worker-daemon/server.ts"))});`);
  const opts = { socketPath: path.join(dir, "d.sock"), metaPath: path.join(dir, "d.json"), daemonScriptPath: script, execPath: process.execPath };

  const one = new WorkerDaemonClient(opts);
  const pings = await Promise.all([one.ping(), one.ping(), one.ping(), one.listSessions()]);
  assert.equal(fs.readFileSync(starts, "utf8").trim().split("\n").length, 1, "one client starts one");
  const pid = (pings[0] as { pid: number }).pid;
  const { token } = JSON.parse(fs.readFileSync(opts.metaPath, "utf8"));
  const seen = execFileSync("ps", ["-ww", "-E", "-o", "args=", "-p", String(pid)], { encoding: "utf8" });
  assert.ok(seen.includes("--feynest-worker-daemon"));
  assert.ok(!seen.includes(token), "not in its arguments or environment");
  await one.shutdown();
  await until("it to go", () => !alive(pid));

  const [a, b] = [new WorkerDaemonClient(opts), new WorkerDaemonClient(opts)];
  const [pa, pb] = await Promise.all([a.ping(), b.ping()]);
  assert.equal(pa.pid, pb.pid, "two apps share one");
  await a.shutdown();
  b.disconnect();
  await until("it to go", () => !alive(pa.pid));
});

test("P1-7: a second service refuses to start over a running one, whose socket is owner-only from its first moment", async () => {
  const before = process.umask(0o022);
  let mode = -1;
  const listen = net.Server.prototype.listen;
  try {
    // The mode as the socket is made, before any chmod.
    net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
      const result = (listen as (...a: unknown[]) => net.Server).apply(this, args);
      if (typeof args[0] === "string") mode = fs.statSync(args[0]).mode & 0o777;
      return result;
    } as typeof listen;
    const d = await daemon();
    net.Server.prototype.listen = listen;
    assert.equal(mode & 0o077, 0, mode.toString(8));
    assert.equal(process.umask(), 0o022, "the umask is put back");
    await assert.rejects(startWorkerDaemonServer({ socketPath: d.socketPath, metaPath: d.metaPath, spawnPty }), WorkerDaemonAlreadyRunningError);
    assert.equal((await d.client().ping()).pid, process.pid, "the first still answers");
    await d.server.close();
  } finally {
    net.Server.prototype.listen = listen;
    process.umask(before);
  }
});

const collectGarbage = (() => {
  v8.setFlagsFromString("--expose-gc");
  return vm.runInNewContext("gc") as () => void;
})();

test("a client that stops reading holds back a bounded amount, and catches up from recent output", async (t) => {
  const d = await daemon({ maxClientBacklogBytes: 64 * 1024 });
  const c = d.client();
  const stalled = net.createConnection(d.socketPath);
  t.after(async () => {
    stalled.destroy();
    await d.server.close();
  });
  await new Promise((r) => stalled.on("connect", r));
  const { token } = JSON.parse(fs.readFileSync(d.metaPath, "utf8"));
  const h = await c.spawnSession(sh("t", "read go; yes 0123456789012345678901234567890123456789 | head -c 30000000; echo LAST_LINE; sleep 30"));
  stalled.write(`${JSON.stringify({ id: 1, op: "auth", token })}\n${JSON.stringify({ id: 2, op: "attach", terminalId: "t" })}\n`);
  await sleep(100);
  stalled.pause();
  let said = "";
  h.onData((x) => { said = (said + x).slice(-200); });
  // Collected first: what's still held is the question, not garbage nobody has cleared yet.
  const held = () => {
    collectGarbage();
    const { external, heapUsed } = process.memoryUsage();
    return external + heapUsed;
  };
  const base = held();
  h.write("go\n");
  await until("the reading client to get it all", () => said.includes("LAST_LINE"), 20_000);
  const grown = held() - base;
  assert.ok(grown < 25_000_000, `grew by ${Math.round(grown / 1e6)} MB`);
  let caught = "";
  stalled.on("data", (x) => { caught = (caught + x).slice(-2_000_000); });
  stalled.resume();
  await until("the stalled one to catch up", () => caught.includes("LAST_LINE"));
});
