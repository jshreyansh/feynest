import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  isDaemonPipeHandle,
  WorkerDaemonClient,
  type DaemonPipeDataEvent,
  type DaemonPipeExitEvent,
} from "../electron/worker-daemon/client.ts";
import { startWorkerDaemonServer } from "../electron/worker-daemon/server.ts";
import { buildWorkerDaemonHelper } from "../electron/worker-daemon/native/build.mjs";
import { WORKER_DAEMON_PROTOCOL_VERSION } from "../electron/worker-daemon/protocol.ts";
import {
  negotiateDaemonPipeProtocol,
  DAEMON_PIPE_PROTOCOL_VERSION,
} from "../shared/daemon-pipe-protocol.ts";

/**
 * Featherweight Wave 1 — Track T2: Immortal C Daemon Pipe Sessions & Node Fallback Parity.
 *
 * Tests BOTH the native macOS C daemon binary (`feynest-worker-daemon`) and the
 * Node fallback (`server.ts`) end-to-end against real child processes over Unix
 * domain sockets, including the 6-session RSS <= 15 MB gate.
 */
const isDarwin = process.platform === "darwin";
const skipNative = !isDarwin ? "macOS only" : false;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fwt2-pipe-"));
const helper = process.env.FEYNEST_TEST_WORKER_HELPER || path.join(root, "feynest-worker-daemon");
if (isDarwin && !process.env.FEYNEST_TEST_WORKER_HELPER) {
  assert.ok(buildWorkerDaemonHelper(helper), "native worker daemon helper compiles cleanly");
}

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
async function until(what: string, check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${what}`);
    await sleep(15);
  }
}

let seqDir = 0;
function nativePlace(...helperArgs: string[]) {
  const dir = path.join(root, `n${seqDir++}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const at = { socketPath: path.join(dir, "d.sock"), metaPath: path.join(dir, "d.json") };
  const client = () => new WorkerDaemonClient({ ...at, helperBinaryPath: helper, isPackaged: true, helperArgs });
  return { ...at, dir, client };
}

async function nodePlace(over: Parameters<typeof startWorkerDaemonServer>[0] extends infer O ? Partial<O> : never = {}) {
  const dir = path.join(root, `j${seqDir++}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const at = { socketPath: path.join(dir, "d.sock"), metaPath: path.join(dir, "d.json") };
  const server = await startWorkerDaemonServer({
    ...at,
    idleShutdownMs: 0,
    killGraceMs: 250,
    ...over,
  });
  return { ...at, dir, server, client: () => new WorkerDaemonClient(at) };
}

const pipeSh = (sessionId: string, script: string, extra?: Partial<Parameters<WorkerDaemonClient["spawnPipeSession"]>[0]>) => ({
  terminalId: sessionId,
  file: "/bin/sh",
  args: ["-c", script],
  cwd: root,
  env: { PATH: process.env.PATH!, LANG: "en_US.UTF-8" },
  ...extra,
});

function rssKb(pid: number): number {
  const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim();
  const n = Number(out);
  assert.ok(Number.isFinite(n) && n > 0, `invalid rss output for pid ${pid}: ${out}`);
  return n;
}

test("native C daemon: protocol v3 negotiation, capabilities, and pipe_hello contract", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const ping = await c.ping();
  daemons.add(ping.pid);
  assert.equal(ping.protocolVersion, WORKER_DAEMON_PROTOCOL_VERSION);
  assert.equal(ping.protocolVersion, DAEMON_PIPE_PROTOCOL_VERSION);
  assert.ok(ping.capabilities?.includes("pty"));
  assert.ok(ping.capabilities?.includes("pipe"));
  assert.ok(ping.capabilities?.includes("seq-replay"));
  assert.ok(c.capabilities().includes("pipe"));

  const hello = await c.pipeHello();
  assert.equal(hello.protocolVersion, DAEMON_PIPE_PROTOCOL_VERSION);
  assert.equal(hello.pid, ping.pid);
  const negotiated = negotiateDaemonPipeProtocol({
    daemonProtocolVersion: hello.protocolVersion,
    capabilities: hello.capabilities,
  });
  assert.equal(negotiated.compatible, true);
  assert.equal(negotiated.mode, "pipe_and_pty");
  assert.equal(negotiated.allowKillRunningAgents, false);
  await c.shutdown();
});

test("native C daemon: pipe spawn, stdout/stderr separation, UTF-8, base64 write, and close_stdin EOF", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const ping = await c.ping();
  daemons.add(ping.pid);

  const script = [
    'test -t 0 && echo IS_TTY || echo NOT_TTY',
    'echo "ERR_INIT" >&2',
    'while IFS= read -r line; do',
    '  echo "OUT:$line"',
    '  echo "ERR:$line" >&2',
    'done',
    'echo "EOF_CLEAN"',
    'echo "ERR_FINAL" >&2',
  ].join("\n");

  const h = await c.spawnPipeSession(pipeSh("chat-1", script, {
    meta: { provider: "claude", toolPack: "reviewer", workdeskId: "wd-1", chatId: "chat-1", label: "Review chat" },
  }));
  workers.add(h.pid);
  assert.equal(isDaemonPipeHandle(h), true);
  assert.equal(h.mode, "pipe");
  assert.equal(h.controllerEpoch, 1);

  const chunks: DaemonPipeDataEvent[] = [];
  let exitEv: DaemonPipeExitEvent | null = null;
  h.onData((ev) => chunks.push(ev));
  h.onExit((ev) => { exitEv = ev; });

  const stdoutText = () => chunks.filter((x) => x.stream === "stdout").map((x) => x.data).join("");
  const stderrText = () => chunks.filter((x) => x.stream === "stderr").map((x) => x.data).join("");

  await until("initial pipe stdout and stderr", () => stdoutText().includes("NOT_TTY") && stderrText().includes("ERR_INIT"));
  assert.ok(!stdoutText().includes("IS_TTY"));
  assert.ok(!stdoutText().includes("ERR_INIT"), "stderr must never mix into stdout");
  assert.ok(!stderrText().includes("NOT_TTY"), "stdout must never mix into stderr");

  // Write multibyte UTF-8 text and base64 payload.
  await h.write("grün—日本🎉\n");
  await h.write(Buffer.from("b64_payload\n", "utf8").toString("base64"), { encoding: "base64" });
  await until("echoed lines", () => stdoutText().includes("OUT:b64_payload") && stderrText().includes("ERR:b64_payload"));
  assert.ok(stdoutText().includes("OUT:grün—日本🎉"));
  assert.ok(stderrText().includes("ERR:grün—日本🎉"));

  // Verify strictly increasing seq numbers across stdout and stderr.
  for (let i = 1; i < chunks.length; i++) {
    assert.ok(chunks[i]!.seq > chunks[i - 1]!.seq, "seq must strictly increase");
  }

  // close_stdin causes EOF on child without killing stdout/stderr draining!
  await h.closeStdin();
  await until("clean exit after close_stdin", () => exitEv !== null);
  assert.equal(exitEv!.exitCode, 0);
  assert.equal(exitEv!.signal, null);
  assert.ok(stdoutText().includes("EOF_CLEAN"), "final stdout before exit must be drained");
  assert.ok(stderrText().includes("ERR_FINAL"), "final stderr before exit must be drained");

  // Exited pipe session is listed via pipe_list and attachable with metadata intact.
  const listed = await c.listPipeSessions(true);
  assert.equal(listed.sessions.length, 0);
  assert.equal(listed.exited.length, 1);
  assert.equal(listed.exited[0]!.sessionId, "chat-1");
  assert.equal(listed.exited[0]!.exitCode, 0);
  assert.equal(listed.exited[0]!.meta?.provider, "claude");
  assert.equal(listed.exited[0]!.meta?.toolPack, "reviewer");

  const reattached = await c.attachPipeSession("chat-1", { afterSeq: 0 });
  assert.equal(reattached.handle, null);
  assert.equal(reattached.info.alive, false);
  assert.equal(reattached.info.exitCode, 0);
  const replayedOut = reattached.info.replayChunks.filter((x) => x.stream === "stdout").map((x) => x.data).join("");
  assert.ok(replayedOut.includes("EOF_CLEAN"));
  assert.ok(!replayedOut.includes("\x1bc"), "never inject SCREEN_RESET into pipe replay");

  await c.clearExited("chat-1", h.instanceId);
  assert.equal((await c.listPipeSessions(true)).exited.length, 0);
  await c.shutdown();
});

test("native C daemon: SIGCHLD drains final 64KB JSON-RPC output to EOF before emitting pipe_exit", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const ping = await c.ping();
  daemons.add(ping.pid);

  const script = `node -e '
    const fs = require("fs");
    const payload = "A".repeat(65536);
    const line = JSON.stringify({ type: "result", payload, marker: "FINAL_JSON_OK" }) + "\\n";
    let off = 0;
    const buf = Buffer.from(line, "utf8");
    while (off < buf.length) {
      try { off += fs.writeSync(1, buf, off, buf.length - off); }
      catch (e) { if (e.code !== "EAGAIN") throw e; }
    }
    fs.writeSync(2, "FINAL_STDERR_MARKER\\n");
    process.exit(0);
  '`;
  const h = await c.spawnPipeSession(pipeSh("drain-eof", script));
  workers.add(h.pid);

  let out = "";
  let err = "";
  let exitEv: DaemonPipeExitEvent | null = null;
  h.onData((ev) => {
    if (ev.stream === "stdout") out += ev.data;
    else err += ev.data;
  });
  h.onExit((ev) => { exitEv = ev; });

  await until("drain-eof exit", () => exitEv !== null);
  assert.equal(exitEv!.exitCode, 0);
  const parsed = JSON.parse(out.trim()) as { type: string; payload: string; marker: string };
  assert.equal(parsed.type, "result");
  assert.equal(parsed.payload.length, 65536);
  assert.equal(parsed.marker, "FINAL_JSON_OK");
  assert.ok(err.includes("FINAL_STDERR_MARKER"));
  await c.shutdown();
});

test("native C daemon: atomic cursor attach(afterSeq) during live stream has 0 gaps, 0 duplicates, and 0 \\x1bc", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c1 = d.client();
  const ping = await c1.ping();
  daemons.add(ping.pid);

  const gateFile = path.join(d.dir, "phase2.go");
  // Emit lines 1..500 immediately; pause for gateFile; emit 501..1000; pause briefly; emit 1001..1500.
  const script = `node -e '
    const fs = require("fs");
    const gate = ${JSON.stringify(gateFile)};
    for (let i = 1; i <= 500; i++) {
      process.stdout.write(JSON.stringify({ n: i }) + "\\n");
    }
    const wait1 = setInterval(() => {
      if (!fs.existsSync(gate)) return;
      clearInterval(wait1);
      for (let i = 501; i <= 1000; i++) {
        process.stdout.write(JSON.stringify({ n: i }) + "\\n");
      }
      let cur = 1001;
      const t = setInterval(() => {
        for (let k = 0; k < 25 && cur <= 1500; k++, cur++) {
          process.stdout.write(JSON.stringify({ n: cur }) + "\\n");
        }
        if (cur > 1500) {
          clearInterval(t);
          setTimeout(() => process.exit(0), 200);
        }
      }, 5);
    }, 10);
  '`;

  const h1 = await c1.spawnPipeSession(pipeSh("cursor-race", script));
  workers.add(h1.pid);

  let buf1 = "";
  let lastSeq1 = 0;
  const seenBefore: number[] = [];
  h1.onData((ev) => {
    assert.ok(!ev.data.includes("\x1bc"), "never inject SCREEN_RESET");
    lastSeq1 = ev.seq;
    if (ev.stream === "stdout") {
      buf1 += ev.data;
      const lines = buf1.split("\n");
      buf1 = lines.pop()!;
      for (const l of lines) {
        if (l) seenBefore.push((JSON.parse(l) as { n: number }).n);
      }
    }
  });

  await until("first 500 lines", () => seenBefore.length >= 500);
  assert.equal(seenBefore[0], 1);
  assert.equal(seenBefore[499], 500);
  const cursorAfter500 = lastSeq1;

  // Disconnect client 1 without killing the pipe child.
  c1.disconnect();
  assert.ok(alive(h1.pid), "pipe child survives client disconnect");

  // Trigger lines 501..1500 while detached, then attach mid-stream with afterSeq = cursorAfter500!
  fs.writeFileSync(gateFile, "go");
  await sleep(60);

  const c2 = d.client();
  const { info, handle: h2 } = await c2.attachPipeSession("cursor-race", {
    instanceId: h1.instanceId,
    afterSeq: cursorAfter500,
    takeControl: true,
  });
  assert.ok(h2 !== null);
  assert.equal(info.truncated, false);

  const receivedChunks: Array<{ seq: number; data: string }> = info.replayChunks
    .filter((ch) => ch.stream === "stdout")
    .map((ch) => ({ seq: ch.seq, data: ch.data }));
  let exitEv: DaemonPipeExitEvent | null = null;
  h2!.onData((ev) => {
    assert.ok(!ev.data.includes("\x1bc"), "never inject SCREEN_RESET");
    if (ev.stream === "stdout") receivedChunks.push({ seq: ev.seq, data: ev.data });
  });
  h2!.onExit((ev) => { exitEv = ev; });

  await until("child finishes 1500 lines", () => exitEv !== null);

  // Verify strictly increasing seq with 0 duplicates across replay + live stream!
  for (let i = 1; i < receivedChunks.length; i++) {
    assert.ok(
      receivedChunks[i]!.seq > receivedChunks[i - 1]!.seq,
      `duplicate or out-of-order seq: ${receivedChunks[i - 1]!.seq} -> ${receivedChunks[i]!.seq}`,
    );
  }
  const combinedText = receivedChunks.map((ch) => ch.data).join("");
  const linesAfter = combinedText.trim().split("\n").map((l) => (JSON.parse(l) as { n: number }).n);
  const expected = Array.from({ length: 1000 }, (_, i) => i + 501);
  assert.deepEqual(linesAfter, expected, "lines 501..1500 received in exact order with 0 gaps and 0 duplicates");
  await c2.shutdown();
});

test("native C daemon: socket drop recovery uses cursor afterSeq and NEVER injects \\x1bc", { skip: skipNative }, async () => {
  const d = nativePlace();
  const realClient = d.client();
  const daemonPid = (await realClient.ping()).pid;
  daemons.add(daemonPid);
  realClient.disconnect();

  const proxied = path.join(d.dir, "p.sock");
  const sockets: net.Socket[] = [];
  const proxy = net.createServer((s) => {
    const up = net.createConnection(d.socketPath);
    sockets.push(s, up);
    s.on("error", () => {});
    up.on("error", () => {});
    s.pipe(up).pipe(s);
  });
  await new Promise<void>((r) => proxy.listen(proxied, r));
  const proxyMeta = path.join(d.dir, "p.json");
  fs.writeFileSync(proxyMeta, JSON.stringify({ ...JSON.parse(fs.readFileSync(d.metaPath, "utf8")), socketPath: proxied }));

  const c = new WorkerDaemonClient({ socketPath: proxied, metaPath: proxyMeta });
  const h = await c.spawnPipeSession(pipeSh("pipe-recover", "echo READY; while IFS= read -r l; do echo GOT_$l; done"));
  workers.add(h.pid);

  let out = "";
  h.onData((ev) => {
    assert.ok(!ev.data.includes("\x1bc"), "pipe recovery must NEVER inject SCREEN_RESET");
    if (ev.stream === "stdout") out += ev.data;
  });
  await until("READY", () => out.includes("READY"));

  // Cut the socket; client automatically recovers with cursor afterSeq & re-acquires control.
  sockets.splice(0).forEach((s) => s.destroy());
  await until("reconnected", () => c.isV3Connected() && sockets.length > 0);
  await sleep(60);
  await h.write("after_drop\n");
  await until("GOT_after_drop", () => out.includes("GOT_after_drop"));
  assert.ok(!out.includes("\x1bc"));

  proxy.close();
  await c.shutdown();
});

test("native C daemon: single-writer controllerEpoch lock and stale instanceId rejection", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c1 = d.client();
  const c2 = d.client();
  const c3 = d.client();
  const ping = await c1.ping();
  daemons.add(ping.pid);

  const h1 = await c1.spawnPipeSession(pipeSh("ctrl-1", "while IFS= read -r l; do echo ECHO:$l; done"));
  workers.add(h1.pid);
  assert.equal(h1.controllerEpoch, 1);

  // c2 attaches as read-only observer (takeControl: false): sees data, cannot write or close_stdin.
  const obs = await c2.attachPipeSession("ctrl-1", { takeControl: false });
  assert.ok(obs.handle !== null);
  let obsOut = "";
  obs.handle!.onData((ev) => { if (ev.stream === "stdout") obsOut += ev.data; });

  await assert.rejects(obs.handle!.write("intruder\n"), /not_controller/);
  await assert.rejects(obs.handle!.closeStdin(), /not_controller/);

  // Original controller still works.
  await h1.write("from_c1\n");
  await until("observer sees c1 write", () => obsOut.includes("ECHO:from_c1"));
  assert.ok(!obsOut.includes("intruder"));

  // c3 takes control -> epoch increments to 2; h1 (epoch 1) and c2 observer are rejected!
  const takeover = await c3.attachPipeSession("ctrl-1", { takeControl: true });
  assert.equal(takeover.info.controllerEpoch, 2);
  assert.equal(takeover.handle!.controllerEpoch, 2);
  await assert.rejects(h1.write("stale_c1\n"), /not_controller/);
  await assert.rejects(h1.closeStdin(), /not_controller/);
  await assert.rejects(obs.handle!.write("stale_obs\n"), /not_controller/);

  // New controller writes cleanly and observer still sees output.
  await takeover.handle!.write("from_c3\n");
  await until("c3 write echoed", () => obsOut.includes("ECHO:from_c3"));
  assert.ok(!obsOut.includes("stale_c1"));

  // Replacing session creates new instanceId; stale handle cannot affect replacement.
  const hReplaced = await c3.spawnPipeSession({
    ...pipeSh("ctrl-1", "while IFS= read -r l; do echo NEW:$l; done"),
    replace: true,
  });
  workers.add(hReplaced.pid);
  assert.notEqual(hReplaced.instanceId, h1.instanceId);
  let newOut = "";
  hReplaced.onData((ev) => { if (ev.stream === "stdout") newOut += ev.data; });

  await assert.rejects(takeover.handle!.write("stale_inst\n"), /Session not running/);
  await hReplaced.write("valid_new\n");
  await until("new instance echo", () => newOut.includes("NEW:valid_new"));
  assert.ok(!newOut.includes("stale_inst"));

  c1.disconnect();
  c2.disconnect();
  await c3.shutdown();
});

test("native C daemon: pipe setsid() kills SIGTERM-ignoring grandchild process groups cleanly", { skip: skipNative }, async () => {
  const d = nativePlace("--kill-grace-ms", "250");
  const c = d.client();
  const ping = await c.ping();
  daemons.add(ping.pid);

  const script = `trap '' TERM; (trap '' TERM; echo GRANDCHILD_$(exec sh -c 'echo $PPID'); while :; do sleep 0.1; done) & echo READY; while :; do sleep 0.1; done`;
  const h = await c.spawnPipeSession(pipeSh("pg-kill", script));
  workers.add(h.pid);

  let out = "";
  let exited = false;
  h.onData((ev) => { if (ev.stream === "stdout") out += ev.data; });
  h.onExit(() => { exited = true; });

  await until("grandchild ready", () => /GRANDCHILD_\d+/.test(out) && out.includes("READY"));
  const grandchildPid = Number(/GRANDCHILD_(\d+)/.exec(out)![1]);
  assert.ok(alive(grandchildPid));

  const t0 = Date.now();
  await h.kill(250);
  await until("both child and grandchild dead", () => !alive(h.pid) && !alive(grandchildPid), 3_000);
  assert.ok(Date.now() - t0 < 2_500);
  await until("pipe_exit emitted", () => exited);
  await c.shutdown();
});

test("native C daemon: 6 active pipe sessions stay strictly <= 15 MB RSS", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const ping = await c.ping();
  daemons.add(ping.pid);

  const handles = [];
  for (let i = 0; i < 6; i++) {
    // Each session emits 500 JSON lines (~40 KB) + stderr lines, then stays alive for interactive chat.
    const h = await c.spawnPipeSession(
      pipeSh(
        `rss-${i}`,
        `node -e 'for (let k=0;k<500;k++) process.stdout.write(JSON.stringify({s:${i},k,msg:"hello world payload"})+"\\n"); process.stderr.write("ready\\n"); setInterval(()=>{},10000);'`,
      ),
    );
    workers.add(h.pid);
    handles.push(h);
  }

  let totalSeen = 0;
  for (const h of handles) {
    h.onData((ev) => { if (ev.stream === "stderr" && ev.data.includes("ready")) totalSeen++; });
  }
  await until("all 6 sessions ready", () => totalSeen === 6);

  const rss = rssKb(ping.pid);
  assert.ok(rss <= 15 * 1024, `6-session native daemon RSS was ${(rss / 1024).toFixed(2)} MB (must be <= 15 MB)`);
  await c.shutdown();
});

test("native C daemon: read-only observer reconnect does NOT hijack controllerEpoch lock", { skip: skipNative }, async () => {
  const d = nativePlace();
  const cWriter = d.client();
  const daemonPid = (await cWriter.ping()).pid;
  daemons.add(daemonPid);

  const hWriter = await cWriter.spawnPipeSession(pipeSh("obs-rec", "echo UP; while IFS= read -r l; do echo GOT_$l; done"));
  workers.add(hWriter.pid);
  assert.equal(hWriter.controllerEpoch, 1);

  // Set up a proxy socket for the read-only observer so we can trigger a transient disconnect.
  const obsProxySock = path.join(d.dir, "obs-p.sock");
  const proxyConns: net.Socket[] = [];
  const proxy = net.createServer((s) => {
    const up = net.createConnection(d.socketPath);
    proxyConns.push(s, up);
    s.on("error", () => {});
    up.on("error", () => {});
    s.pipe(up).pipe(s);
  });
  await new Promise<void>((r) => proxy.listen(obsProxySock, r));
  const obsMeta = path.join(d.dir, "obs-p.json");
  fs.writeFileSync(obsMeta, JSON.stringify({ ...JSON.parse(fs.readFileSync(d.metaPath, "utf8")), socketPath: obsProxySock }));

  const cObs = new WorkerDaemonClient({ socketPath: obsProxySock, metaPath: obsMeta });
  const { handle: hObs } = await cObs.attachPipeSession("obs-rec", { takeControl: false });
  assert.ok(hObs !== null);
  let obsOut = "";
  hObs!.onData((ev) => { if (ev.stream === "stdout") obsOut += ev.data; });

  await hWriter.write("before_drop\n");
  await until("observer sees before_drop", () => obsOut.includes("GOT_before_drop"));

  // Drop ONLY the observer's socket; observer recovers automatically via recover("v3").
  proxyConns.splice(0).forEach((s) => s.destroy());
  await until("observer reconnected", () => cObs.isV3Connected() && proxyConns.length > 0);
  await sleep(60);

  // Verify controllerEpoch did NOT bump and active writer still owns control!
  const sessions = await cWriter.listSessions();
  const info = sessions.find((s) => s.terminalId === "obs-rec");
  assert.equal(info?.controllerEpoch, 1, "read-only observer reconnect must NOT bump controllerEpoch");

  await assert.rejects(hObs!.write("hijack\n"), /not_controller/);
  await assert.rejects(hObs!.closeStdin(), /not_controller/);

  await hWriter.write("after_obs_reconnect\n");
  await until("observer receives after_obs_reconnect", () => obsOut.includes("GOT_after_obs_reconnect"));
  assert.ok(!obsOut.includes("hijack"));

  proxy.close();
  cObs.disconnect();
  await cWriter.shutdown();
});

test("native C daemon: rejects writes after closeStdin: true or close_stdin while stdin_buf is still draining", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const daemonPid = (await c.ping()).pid;
  daemons.add(daemonPid);

  // Blocked child never reads stdin so >64KB payload stays queued in daemon's stdin_buf.
  const h1 = await c.spawnPipeSession(pipeSh("close-drain-1", "sleep 30"));
  workers.add(h1.pid);
  const big = "A".repeat(196 * 1024);
  await h1.write(big, { closeStdin: true });
  await assert.rejects(h1.write("late_after_flag\n"), /stdin_closed/);

  // Same check when close_stdin RPC is sent separately while stdin_buf is still draining.
  const h2 = await c.spawnPipeSession(pipeSh("close-drain-2", "sleep 30"));
  workers.add(h2.pid);
  await h2.write(big);
  await h2.closeStdin();
  await assert.rejects(h2.write("late_after_rpc\n"), /stdin_closed/);

  await c.shutdown();
});

test("Node fallback server.ts: pipe spawn, stdout/stderr, close_stdin, cursor attach, controllerEpoch, and setsid kill", async () => {
  const d = await nodePlace();
  const c1 = d.client();
  const c2 = d.client();
  try {
    const ping = await c1.ping();
    assert.equal(ping.protocolVersion, WORKER_DAEMON_PROTOCOL_VERSION);
    assert.ok(ping.capabilities?.includes("pipe"));

    const h = await c1.spawnPipeSession(pipeSh(
      "node-pipe-1",
      'echo "OUT_1"; echo "ERR_1" >&2; while IFS= read -r l; do echo "ECHO:$l"; done; echo "BYE"',
    ));
    workers.add(h.pid);

    const events: DaemonPipeDataEvent[] = [];
    let exited: DaemonPipeExitEvent | null = null;
    h.onData((ev) => events.push(ev));
    h.onExit((ev) => { exited = ev; });

    await until("initial stdout+stderr", () =>
      events.some((e) => e.stream === "stdout" && e.data.includes("OUT_1")) &&
      events.some((e) => e.stream === "stderr" && e.data.includes("ERR_1")),
    );

    const afterInitial = events.at(-1)!.seq;
    // Observer cannot write.
    const obs = await c2.attachPipeSession("node-pipe-1", { afterSeq: afterInitial, takeControl: false });
    await assert.rejects(obs.handle!.write("nope\n"), /not_controller/);

    // Take control -> epoch 2; h (epoch 1) rejected.
    const taken = await c2.attachPipeSession("node-pipe-1", { afterSeq: 0, takeControl: true });
    assert.equal(taken.info.controllerEpoch, 2);
    assert.ok(taken.info.replayChunks.some((ch) => ch.stream === "stdout" && ch.data.includes("OUT_1")));
    assert.ok(taken.info.replayChunks.some((ch) => ch.stream === "stderr" && ch.data.includes("ERR_1")));
    await assert.rejects(h.write("stale\n"), /not_controller/);

    await taken.handle!.write("hello_node\n");
    await until("echo received", () => events.some((e) => e.data.includes("ECHO:hello_node")));
    await taken.handle!.closeStdin();
    await until("node pipe exited", () => exited !== null);
    assert.equal(exited!.exitCode, 0);
    assert.ok(events.some((e) => e.data.includes("BYE")));

    // Process-group grandchild kill in Node fallback.
    const pg = await c2.spawnPipeSession(pipeSh(
      "node-pg",
      `trap '' TERM; (trap '' TERM; echo GC_$(exec sh -c 'echo $PPID'); while :; do sleep 0.1; done) & echo RDY; while :; do sleep 0.1; done`,
    ));
    workers.add(pg.pid);
    let pgOut = "";
    pg.onData((ev) => { if (ev.stream === "stdout") pgOut += ev.data; });
    await until("node grandchild", () => /GC_\d+/.test(pgOut) && pgOut.includes("RDY"));
    const gcPid = Number(/GC_(\d+)/.exec(pgOut)![1]);
    await pg.kill(200);
    await until("node child & grandchild dead", () => !alive(pg.pid) && !alive(gcPid), 3_000);
  } finally {
    c1.disconnect();
    c2.disconnect();
    await d.server.close();
  }
});
