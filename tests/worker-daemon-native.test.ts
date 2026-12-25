import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { LOST_WORKER_EXIT_CODE, resolveWorkerDaemonHelperPath, WorkerDaemonClient } from "../electron/worker-daemon/client.ts";
import { buildWorkerDaemonHelper } from "../electron/worker-daemon/native/build.mjs";
import { ALREADY_RUNNING_EXIT_CODE, WORKER_DAEMON_PROTOCOL_VERSION } from "../electron/worker-daemon/protocol.ts";
import { PtyManager } from "../electron/pty-manager.ts";

/**
 * The native helper that Mac builds ship, as its own process with real PTYs.
 * worker-daemon-hardening.test.ts covers the same ground for the Node server
 * used elsewhere. To test the signed binary inside a packaged app:
 *   FEYNEST_TEST_WORKER_HELPER=<app>/Contents/Resources/worker-daemon/feynest-worker-daemon
 */
const skip = process.platform !== "darwin" ? "macOS only" : false;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fwn-"));
const helper = process.env.FEYNEST_TEST_WORKER_HELPER || path.join(root, "feynest-worker-daemon");
if (!skip && !process.env.FEYNEST_TEST_WORKER_HELPER) assert.ok(buildWorkerDaemonHelper(helper), "the helper builds");

const daemons = new Set<number>();
const workers = new Set<number>();
after(() => {
  for (const pid of daemons) try { process.kill(pid, "SIGKILL"); } catch {}
  for (const pid of workers) try { process.kill(-pid, "SIGKILL"); } catch {}
  fs.rmSync(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
async function until(what: string, check: () => boolean | Promise<boolean>, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${what}`);
    await sleep(15);
  }
}

let count = 0;
/** A place for one daemon. `packaged`: as in the app, with no Node fallback to hide a helper that fails. */
function place(...helperArgs: string[]) {
  const dir = path.join(root, String(count++));
  fs.mkdirSync(dir, { mode: 0o700 });
  const at = { socketPath: path.join(dir, "d.sock"), metaPath: path.join(dir, "d.json") };
  const client = () => new WorkerDaemonClient({ ...at, helperBinaryPath: helper, isPackaged: true, helperArgs });
  const meta = () => JSON.parse(fs.readFileSync(at.metaPath, "utf8")) as { pid: number; token: string; protocolVersion: number };
  return { ...at, dir, client, meta };
}
async function pidOf(c: WorkerDaemonClient): Promise<number> {
  const { pid } = await c.ping();
  daemons.add(pid);
  return pid;
}
const sh = (terminalId: string, script: string) => ({
  terminalId, file: "/bin/sh", args: ["-c", script], cwd: root, env: { PATH: process.env.PATH! }, cols: 80, rows: 24,
});
async function run(c: WorkerDaemonClient, spec: Parameters<WorkerDaemonClient["spawnSession"]>[0]) {
  const h = await c.spawnSession(spec);
  workers.add(h.pid);
  return h;
}

test("P0-1: packaged macOS starts the helper itself, and refuses rather than running the app as Node", { skip }, async () => {
  const d = place();
  const c = d.client();
  // macOS checks a new binary before its first run; that isn't the start being timed.
  execFileSync(helper, ["--version"]);
  const began = Date.now();
  const pid = await pidOf(c);
  assert.ok(Date.now() - began < 3_000);
  const args = execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" });
  assert.ok(args.startsWith(helper), args);
  assert.equal(d.meta().protocolVersion, WORKER_DAEMON_PROTOCOL_VERSION);
  await c.shutdown();
  await until("it to go", () => !alive(pid));

  const without = place();
  const none = new WorkerDaemonClient({ socketPath: without.socketPath, metaPath: without.metaPath, isPackaged: true, daemonScriptPath: import.meta.filename });
  await assert.rejects(none.ping(), /native helper binary is unavailable/);
});

test("P0-1: a helper that macOS holds up at its first run is waited for", { skip }, async () => {
  const d = place();
  const slow = path.join(root, "slow-helper");
  fs.writeFileSync(slow, `#!/bin/sh\nsleep 6\nexec "${helper}" "$@"\n`, { mode: 0o755 });
  const c = new WorkerDaemonClient({ socketPath: d.socketPath, metaPath: d.metaPath, helperBinaryPath: slow, isPackaged: true });
  const pid = await pidOf(c);
  await c.shutdown();
  await until("it to go", () => !alive(pid));

  // One that ends is noticed at once, not after the wait.
  fs.writeFileSync(slow, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
  const began = Date.now();
  await assert.rejects(c.ping(), /exited with 9/);
  assert.ok(Date.now() - began < 3_000);
});

test("P0-1: the helper is found inside the app when packaged, and beside the bundles in dev", { skip }, () => {
  const inApp = path.join(root, "Resources", "worker-daemon");
  fs.mkdirSync(inApp, { recursive: true });
  const ask = (isPackaged: boolean, platform: NodeJS.Platform = "darwin") =>
    resolveWorkerDaemonHelperPath({ isPackaged, resourcesPath: path.join(root, "Resources"), distElectronDir: path.join(root, "nowhere"), platform });
  assert.equal(ask(true), undefined);
  const file = path.join(inApp, "feynest-worker-daemon");
  fs.writeFileSync(file, "x", { mode: 0o644 });
  assert.equal(ask(true), undefined, "not executable");
  fs.chmodSync(file, 0o755);
  assert.equal(ask(true), file);
  assert.equal(ask(false), undefined);
  assert.equal(ask(true, "linux"), undefined);
});

test("P0-1: only the helper is signed with its own identifier and without the app's entitlements", () => {
  const { optionsForFile, WORKER_HELPER_ENTITLEMENTS, WORKER_HELPER_IDENTIFIER } = createRequire(import.meta.url)("../scripts/sign-mac.cjs");
  const base = () => ({ entitlements: "app.plist", hardenedRuntime: true, additionalArguments: ["--x"] });
  const of = optionsForFile("/out/Feynest.app", base);
  assert.deepEqual(of("/out/Feynest.app"), base());
  assert.deepEqual(of("/out/Feynest.app/Contents/Resources/feynest-bridge/feynest-mcp"), base());
  const own = of("/out/Feynest.app/Contents/Resources/worker-daemon/feynest-worker-daemon");
  assert.equal(own.entitlements, WORKER_HELPER_ENTITLEMENTS);
  assert.deepEqual(own.additionalArguments, ["--x", "--identifier", WORKER_HELPER_IDENTIFIER]);
  assert.doesNotMatch(fs.readFileSync(own.entitlements, "utf8"), /<key>/);
  const config = fs.readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8");
  assert.match(config, /^ {2}sign: scripts\/sign-mac\.cjs$/m);
  assert.match(config, /^ {2}runAsNode: false$/m);
});

test("P1-1: a worker on a real terminal comes back with its provider, tools, size and output", { skip }, async () => {
  const d = place();
  const first = d.client();
  const pid = await pidOf(first);
  const launch = async (o: { cwd: string }) => ({ cwd: o.cwd, file: "/bin/sh", args: ["-c", "test -t 0 && echo IS_TTY; stty size; echo grün—日本🎉; while read l; do echo GOT_$l; done"], env: { PATH: process.env.PATH!, LANG: "en_US.UTF-8" } });
  const app = new PtyManager({ daemon: first, buildLaunchSpec: launch as never });
  const id = await app.create({ cwd: root, terminalId: "t", cols: 101, rows: 31, daemonize: true, daemonMeta: { provider: "claude", toolPack: "reviewer" } });
  assert.ok(app.isDaemonized(id));
  const worker = app.getPid(id)!;
  workers.add(worker);
  app.onData(id, (x) => app.captureOutput(id, x));
  await until("its output", () => app.getReplay(id).includes("🎉"));
  assert.match(app.getReplay(id), /IS_TTY\s+31 101\s+grün—日本🎉/);
  assert.equal(app.detachAllDaemonized(), 1);

  const next = new PtyManager({ daemon: d.client() });
  const back: Array<Record<string, unknown>> = [];
  let ptyId = -1;
  const found = await next.reattachFromDaemon((i, info) => { ptyId = i; back.push({ provider: info.provider, toolPack: info.toolPack, pid: info.pid, cols: info.cols, rows: info.rows }); });
  assert.deepEqual(back, [{ provider: "claude", toolPack: "reviewer", pid: worker, cols: 101, rows: 31 }]);
  assert.deepEqual([...found.aliveTerminalIds], ["t"]);
  assert.match(next.getReplay(ptyId), /grün—日本🎉/);
  let said = "";
  next.onData(ptyId, (x) => { said += x; });
  next.write(ptyId, "again\r");
  await until("it to answer the new app", () => said.includes("GOT_again"));
  assert.ok(alive(pid));
  await d.client().shutdown();
});

test("P1-2: a live worker is returned, not replaced, unless that's asked for", { skip }, async () => {
  const d = place();
  const c = d.client();
  await pidOf(c);
  const first = await run(c, sh("t", "echo FIRST; sleep 30"));
  let said = "";
  first.onData((x) => { said += x; });
  await until("its output", () => said.includes("FIRST"));
  const again = await run(c, sh("t", "echo SECOND; sleep 30"));
  assert.equal(again.instanceId, first.instanceId);
  assert.equal(again.pid, first.pid);
  assert.match(again.existing!.replay, /FIRST/);
  const replaced = await run(c, { ...sh("t", "sleep 30"), replace: true });
  assert.notEqual(replaced.instanceId, first.instanceId);
  assert.equal(replaced.existing, undefined);
  await until("the replaced one to go", () => !alive(first.pid));
  assert.ok(alive(replaced.pid));
  await c.shutdown();
});

test("P1-3: it stays while an exit is unread, and stops by itself once nothing is left", { skip }, async () => {
  const d = place("--idle-ms", "150");
  const c = d.client();
  await run(c, sh("t", "exit 7"));
  const pid = await pidOf(c);
  await until("the exit to be kept", async () => (await c.listSessions()).some((s) => !s.alive));
  c.disconnect();
  await sleep(700);
  assert.ok(alive(pid), "an unread exit keeps it");
  const back = await new PtyManager({ daemon: d.client() }).reattachFromDaemon();
  assert.equal(back.exitedTargets.get("t")?.exitCode, 7);
  const reader = d.client();
  const app = new PtyManager({ daemon: reader });
  const again = await app.reattachFromDaemon();
  assert.equal(again.exitedTargets.get("t")?.exitCode, 7, "still there for an app that crashed before saving it");
  await again.forgetExits();
  assert.equal((await reader.listSessions()).length, 0);
  reader.disconnect();
});

test("P1-3: with no clients, workers or exits it goes, and takes its files", { skip }, async () => {
  const d = place("--idle-ms", "150");
  const c = d.client();
  const pid = await pidOf(c);
  await sleep(400);
  assert.ok(alive(pid), "a connected app keeps it");
  c.disconnect();
  await until("it to stop", () => !alive(pid));
  assert.equal(fs.existsSync(d.socketPath), false);
  assert.equal(fs.existsSync(d.metaPath), false);
});

test("P1-4: an old worker's end isn't told of the new one, and old handles don't reach it", { skip }, async () => {
  const d = place();
  const c = d.client();
  await pidOf(c);
  for (let i = 0; i < 5; i++) {
    const old = await run(c, sh(`t${i}`, "sleep 30"));
    const next = await run(c, { ...sh(`t${i}`, "stty -echo; echo UP; while read l; do echo GOT_$l; done"), replace: true });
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
  await c.shutdown();
});

test("P1-5: a worker that ignores the hang-up is killed, with what it started", { skip }, async () => {
  const d = place("--kill-grace-ms", "300");
  const c = d.client();
  await pidOf(c);
  const h = await run(c, sh("t", "trap '' HUP TERM; (trap '' HUP TERM; echo CHILD_$(exec sh -c 'echo $PPID'); while :; do sleep 0.1; done) & echo READY; while :; do sleep 0.1; done"));
  let said = "";
  h.onData((x) => { said += x; });
  await until("both to run", () => /CHILD_\d+/.test(said) && said.includes("READY"));
  const child = Number(/CHILD_(\d+)/.exec(said)![1]);
  let ended = false;
  h.onExit(() => { ended = true; });
  h.kill();
  await sleep(100);
  assert.ok(alive(h.pid), "it does ignore the hang-up");
  assert.equal((await c.listSessions())[0]?.closing, true);
  await until("both to die", () => !alive(h.pid) && !alive(child), 3_000);
  await until("its exit", () => ended);
  await until("it to leave the list", async () => (await c.listSessions()).length === 0);
  await c.shutdown();
});

test("P1-5: the shipped grace is the Node server's", () => {
  const native = fs.readFileSync(new URL("../electron/worker-daemon/native/feynest-worker-daemon.c", import.meta.url), "utf8");
  const node = fs.readFileSync(new URL("../electron/worker-daemon/server.ts", import.meta.url), "utf8");
  const graceMs = Number(/#define DEFAULT_KILL_GRACE_MS (\d+)/.exec(native)![1]);
  assert.equal(graceMs, Number(/const KILL_GRACE_MS = ([\d_]+)/.exec(node)![1].replace(/_/g, "")));
  assert.ok(graceMs >= 1_000 && graceMs <= 2_000);
  assert.equal(Number(/#define PROTOCOL_VERSION (\d+)/.exec(native)![1]), WORKER_DAEMON_PROTOCOL_VERSION);
});

test("P1-6: when the service is killed, each terminal is told its worker ended", { skip }, async () => {
  const d = place();
  const c = d.client();
  const pid = await pidOf(c);
  const [a, b] = [await run(c, sh("a", "sleep 30")), await run(c, sh("b", "sleep 30"))];
  const exits: number[] = [];
  a.onExit((e) => exits.push(e.exitCode));
  b.onExit((e) => exits.push(e.exitCode));
  process.kill(pid, "SIGKILL");
  await until("both exits", () => exits.length === 2);
  assert.deepEqual(exits, [LOST_WORKER_EXIT_CODE, LOST_WORKER_EXIT_CODE]);
  // What it left behind doesn't stop the next one.
  assert.notEqual(await pidOf(c), pid);
  await c.shutdown();
});

test("P1-7: another version's service with live workers is left alone; an idle one makes way", { skip }, async () => {
  const d = place();
  const c = d.client();
  const pid = await pidOf(c);
  const h = await run(c, sh("t", "sleep 30"));
  c.disconnect();
  const asVersion = (protocolVersion: number) => fs.writeFileSync(d.metaPath, JSON.stringify({ ...d.meta(), protocolVersion }));
  asVersion(1);
  const app = d.client();
  assert.deepEqual(await app.incompatibleDaemon(), { pid, protocolVersion: 1, liveCount: 1 });
  await assert.rejects(app.ping(), /another version .*1 worker/);
  assert.ok(alive(h.pid) && alive(pid));
  await app.shutdown();
  await until("both to go", () => !alive(pid) && !alive(h.pid));

  const old = await pidOf(d.client());
  asVersion(1);
  const now = d.client();
  assert.notEqual(await pidOf(now), old);
  assert.ok(!alive(old));
  await now.shutdown();
});

test("P1-7: many cold starts at once end with one service that has every worker", { skip }, async () => {
  const d = place();
  const clients = Array.from({ length: 6 }, () => d.client());
  const pids = await Promise.all(clients.map(pidOf));
  assert.equal(new Set(pids).size, 1);
  await Promise.all(clients.map((c, i) => run(c, sh(`t${i}`, "sleep 30"))));
  assert.equal((await clients[0].listSessions()).length, 6);
  const running = execFileSync("ps", ["-axww", "-o", "args="], { encoding: "utf8" }).split("\n").filter((l) => l.startsWith(helper) && l.includes(d.socketPath));
  assert.equal(running.length, 1);
  clients.slice(1).forEach((c) => c.disconnect());
  await clients[0].shutdown();
});

test("P1-7: it won't start over a running one, and says so when it can't start at all", { skip }, async () => {
  const d = place();
  const c = d.client();
  const pid = await pidOf(c);
  const second = spawnSync(helper, ["--socket", d.socketPath, "--meta", d.metaPath], { timeout: 5_000 });
  assert.equal(second.status, ALREADY_RUNNING_EXIT_CODE);
  assert.equal(d.meta().pid, pid);
  assert.equal((await c.ping()).pid, pid);
  await c.shutdown();

  assert.equal(spawnSync(helper, [], { timeout: 5_000 }).status, 2);
  const locked = path.join(root, "readonly");
  fs.mkdirSync(locked, { mode: 0o500 });
  const nope = new WorkerDaemonClient({ socketPath: path.join(locked, "d.sock"), metaPath: path.join(locked, "d.json"), helperBinaryPath: helper, isPackaged: true });
  const began = Date.now();
  await assert.rejects(nope.ping(), /did not start: it exited with 1/);
  assert.ok(Date.now() - began < 3_000, "at once, not after a timeout");
});

test("security: owner-only files under any umask, and the token isn't in its arguments or environment", { skip }, async () => {
  const d = place();
  const before = process.umask(0);
  let c: WorkerDaemonClient;
  let pid: number;
  try {
    c = d.client();
    pid = await pidOf(c);
  } finally {
    process.umask(before);
  }
  assert.equal(fs.statSync(d.socketPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(d.metaPath).mode & 0o777, 0o600);
  const { token } = d.meta();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.ok(!execFileSync("ps", ["-ww", "-E", "-o", "args=", "-p", String(pid)], { encoding: "utf8" }).includes(token));
  let env = "";
  const h = await run(c, { ...sh("t", "env; echo END"), env: { PATH: process.env.PATH!, ONLY: "this" } });
  h.onData((x) => { env += x; });
  await until("its environment", () => env.includes("END"));
  assert.ok(env.includes("ONLY=this") && !env.includes(token) && !env.includes("HOME="), "a worker gets the environment it was given");
  await c.shutdown();
});

/** A bare connection, for what the client would never send. */
async function raw(socketPath: string) {
  const socket = net.createConnection(socketPath);
  await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  let got = "";
  let closed = false;
  socket.on("data", (x) => { got = (got + x).slice(-3_000_000); });
  socket.on("error", () => {});
  socket.on("close", () => { closed = true; });
  return { socket, got: () => got, closed: () => closed, send: (o: unknown) => socket.write(`${JSON.stringify(o)}\n`) };
}

test("security: nothing is done without the token, and bad or endless input doesn't stop the service", { skip }, async () => {
  const d = place();
  const c = d.client();
  const pid = await pidOf(c);
  const h = await run(c, sh("t", "sleep 30"));
  for (const token of ["", "0".repeat(64), d.meta().token.slice(0, 63)]) {
    const r = await raw(d.socketPath);
    r.send({ id: 1, op: "auth", token });
    r.send({ id: 2, op: "kill", terminalId: "t" });
    r.send({ id: 3, op: "shutdown" });
    await until("a refusal", () => r.got().includes('"ok":false') || r.closed());
    assert.ok(!r.got().includes('"ok":true'));
    r.socket.destroy();
  }
  const junk = await raw(d.socketPath);
  junk.socket.write(`{"id":\n[[[[\n${"[".repeat(100_000)}\n"\\ud800"\n{"id":1,"op":7}\n\0\n`);
  const endless = await raw(d.socketPath);
  endless.socket.write("x".repeat(5 * 1024 * 1024));
  await until("the endless line to be cut off", endless.closed);
  junk.socket.destroy();
  assert.equal((await c.ping()).pid, pid);
  assert.ok(alive(h.pid));
  await c.shutdown();
});

test("P1-7: a client that stops reading holds back a bounded amount, and catches up from recent output", { skip }, async () => {
  const d = place("--max-backlog", String(64 * 1024));
  const c = d.client();
  const pid = await pidOf(c);
  const h = await run(c, sh("t", "read go; yes 0123456789012345678901234567890123456789 | head -c 30000000; echo LAST_LINE; sleep 30"));
  const stalled = await raw(d.socketPath);
  stalled.send({ id: 1, op: "auth", token: d.meta().token });
  stalled.send({ id: 2, op: "attach", terminalId: "t" });
  await until("it to attach", () => stalled.got().includes('"id":2'));
  stalled.socket.pause();
  let said = "";
  h.onData((x) => { said = (said + x).slice(-200); });
  h.write("go\n");
  await until("the reading client to get it all", () => said.includes("LAST_LINE"), 30_000);
  const kb = Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }));
  assert.ok(kb < 24_000, `the service holds ${kb} KB`);
  stalled.socket.resume();
  await until("the stalled one to catch up", () => stalled.got().includes("LAST_LINE"));
  stalled.socket.destroy();
  await c.shutdown();
});
