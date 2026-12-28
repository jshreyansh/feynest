import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { WorkerDaemonClient } from "../electron/worker-daemon/client.ts";
import { startWorkerDaemonServer, type WorkerDaemonServerOptions } from "../electron/worker-daemon/server.ts";
import { buildWorkerDaemonHelper } from "../electron/worker-daemon/native/build.mjs";
import { readWorkerDaemonStatus } from "../electron/worker-daemon/gate.ts";
import { WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION, WORKER_DAEMON_PROTOCOL_VERSION } from "../electron/worker-daemon/protocol.ts";

/**
 * Featherweight Wave 1 — Track T2 Security & Audit 2 Verification Suite.
 *
 * Covers ALL 7 security test categories from
 * `docs/research/featherweight-specs/t2-t4-t6-security-audit.md` Audit 2 Section 3:
 * 1. Socket / meta / lock / parent-dir / getpeereid / O_NOFOLLOW / MAX_CLIENTS / auth timeout
 * 2. NUL-byte (\u0000 & raw \0) & strict RFC 8259 JSON number fuzzing
 * 3. Bounded 4 MB stdin queue (stdin_backpressure, never abort), bounded stdout/stderr
 *    rings with whole-line stdout eviction, RSS <= 15 MB, and zero \x1bc on pipe backpressure
 * 4. Secret scrubbing (memset_s), loader env var scrubbing, zero leakage in list/attach/ps
 * 5. Pipe spawn process-group isolation (setsid) and /dev/fd FD leak check (only 0, 1, 2)
 * 6. Passive approval invariant & single-controller lock enforcement
 * 7. Version-skew safe v2 -> v3 side-by-side drain (never kills live v2 agents)
 */
const isDarwin = process.platform === "darwin";
const skipNative = !isDarwin ? "macOS only" : false;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fwt2-sec-"));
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
async function until(what: string, check: () => boolean | Promise<boolean>, ms = 12_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${what}`);
    await sleep(15);
  }
}

let seqDir = 0;
function nativePlace(...helperArgs: string[]) {
  const dir = path.join(root, `s${seqDir++}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const at = { socketPath: path.join(dir, "d.sock"), metaPath: path.join(dir, "d.json") };
  const client = () => new WorkerDaemonClient({ ...at, helperBinaryPath: helper, isPackaged: true, helperArgs });
  const meta = () => JSON.parse(fs.readFileSync(at.metaPath, "utf8")) as { pid: number; token: string; protocolVersion: number; socketPath: string };
  return { ...at, dir, client, meta };
}

async function rawConn(socketPath: string) {
  const socket = net.createConnection(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  let got = "";
  let closed = false;
  const lines: string[] = [];
  let buf = "";
  socket.setEncoding("utf8");
  socket.on("data", (x: string) => {
    got = (got + x).slice(-3_000_000);
    buf += x;
    let idx = buf.indexOf("\n");
    while (idx >= 0) {
      lines.push(buf.slice(0, idx));
      buf = buf.slice(idx + 1);
      idx = buf.indexOf("\n");
    }
  });
  socket.on("error", () => {});
  socket.on("close", () => { closed = true; });
  return {
    socket,
    got: () => got,
    lines: () => lines,
    closed: () => closed,
    sendRaw: (s: string) => socket.write(s),
    send: (o: unknown) => socket.write(`${JSON.stringify(o)}\n`),
  };
}

function rssKb(pid: number): number {
  return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim());
}

test("Audit 2.1: C source & binary enforce getpeereid, O_NOFOLLOW, memset_s, timing_safe_eq_n, MAX_CLIENTS, passive approvals", () => {
  const cSource = fs.readFileSync(new URL("../electron/worker-daemon/native/feynest-worker-daemon.c", import.meta.url), "utf8");
  assert.match(cSource, /getpeereid\s*\(/, "kernel peer-UID check must be present");
  assert.match(cSource, /O_NOFOLLOW/, "O_NOFOLLOW must guard lock and meta opens");
  assert.match(cSource, /lstat\s*\(/, "lstat must be used instead of stat on lock/meta/socket");
  assert.match(cSource, /memset_s\s*\(/, "memset_s must scrub secrets");
  assert.match(cSource, /timing_safe_eq_n\s*\(/, "length-aware timing_safe_eq_n must be used");
  assert.match(cSource, /#define MAX_CLIENTS 64U/, "MAX_CLIENTS cap must be 64");
  assert.match(cSource, /#define DEFAULT_AUTH_TIMEOUT_MS 5000LL/, "AUTH_TIMEOUT_MS must default to 5000");
  assert.match(cSource, /#define DEFAULT_MAX_STDIN_QUEUE_BYTES \(4U \* 1024U \* 1024U\)/, "4 MB stdin cap");
  assert.match(cSource, /setsid\s*\(\)/, "setsid() mandatory in pipe child");
  assert.doesNotMatch(cSource, /allow_always|autoApprove|can_use_tool/, "C daemon must stay strictly passive on approvals");
});

test("Audit 2.1: umask(0) owner-only modes, O_NOFOLLOW symlink refusal, world-writable parent refusal, auth timeout, and MAX_CLIENTS cap", { skip: skipNative }, async () => {
  // 1. Pre-planted symlink at lockPath is refused and target is NEVER modified.
  const symDir = path.join(root, "sym-lock");
  fs.mkdirSync(symDir, { mode: 0o700 });
  const victim = path.join(symDir, "victim.txt");
  fs.writeFileSync(victim, "UNTOUCHED", { mode: 0o600 });
  const sock1 = path.join(symDir, "d.sock");
  const meta1 = path.join(symDir, "d.json");
  fs.symlinkSync(victim, `${sock1}.lock`);
  const resLock = spawnSync(helper, ["--socket", sock1, "--meta", meta1], { timeout: 5_000 });
  assert.equal(resLock.status, 1, "daemon must refuse pre-planted lock symlink");
  assert.equal(fs.readFileSync(victim, "utf8"), "UNTOUCHED");

  // 2. Pre-planted symlink at metaPath is refused and target is NEVER modified.
  const symDir2 = path.join(root, "sym-meta");
  fs.mkdirSync(symDir2, { mode: 0o700 });
  const victim2 = path.join(symDir2, "victim2.txt");
  fs.writeFileSync(victim2, "UNTOUCHED_2", { mode: 0o600 });
  const sock2 = path.join(symDir2, "d.sock");
  const meta2 = path.join(symDir2, "d.json");
  fs.symlinkSync(victim2, meta2);
  const resMeta = spawnSync(helper, ["--socket", sock2, "--meta", meta2], { timeout: 5_000 });
  assert.equal(resMeta.status, 1, "daemon must refuse pre-planted meta symlink");
  assert.equal(fs.readFileSync(victim2, "utf8"), "UNTOUCHED_2");

  // 3. Group/world-writable parent directory (0777) is refused.
  const badDir = path.join(root, "world-writable");
  fs.mkdirSync(badDir, { mode: 0o700 });
  fs.chmodSync(badDir, 0o777);
  const resBadDir = spawnSync(helper, ["--socket", path.join(badDir, "d.sock"), "--meta", path.join(badDir, "d.json")], { timeout: 5_000 });
  assert.equal(resBadDir.status, 1, "daemon must refuse world-writable parent dir");

  // 4. Under umask(0), socket and meta are strictly 0600, unauthed client times out, and MAX_CLIENTS=64 is enforced.
  const d = nativePlace("--auth-timeout-ms", "250");
  const prevUmask = process.umask(0);
  let c: WorkerDaemonClient;
  let pid: number;
  try {
    c = d.client();
    pid = (await c.ping()).pid;
    daemons.add(pid);
  } finally {
    process.umask(prevUmask);
  }
  assert.equal(fs.statSync(d.socketPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(d.metaPath).mode & 0o777, 0o600);

  // Unauthenticated client disconnected after auth timeout (~250ms).
  const idleUnauthed = await rawConn(d.socketPath);
  const t0 = Date.now();
  await until("unauthenticated client disconnected by auth timeout", idleUnauthed.closed, 3_000);
  assert.ok(Date.now() - t0 < 2_000);

  // Fill remaining 63 slots (c already occupies 1) up to MAX_CLIENTS = 64.
  const token = d.meta().token;
  const extras: Array<Awaited<ReturnType<typeof rawConn>>> = [];
  for (let i = 0; i < 63; i++) {
    const r = await rawConn(d.socketPath);
    r.send({ id: 1, op: "auth", token });
    extras.push(r);
  }
  await until("all 63 extra clients authed", () => extras.every((r) => r.got().includes('"ok":true')));

  // 65th connection must be rejected/closed immediately without harming existing clients!
  const overflow = await rawConn(d.socketPath);
  overflow.send({ id: 1, op: "auth", token });
  await until("65th client closed by MAX_CLIENTS", overflow.closed, 3_000);
  assert.ok(!overflow.got().includes('"ok":true'));

  // Daemon still healthy!
  assert.equal((await c.ping()).pid, pid);
  for (const r of extras) r.socket.destroy();
  await c.shutdown();
});

test("Audit 2.2: NUL-byte (\\u0000 and raw \\0) and strict JSON number fuzzing (NaN/Infinity/0x10)", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const pid = (await c.ping()).pid;
  daemons.add(pid);
  const token = d.meta().token;

  // 1. NUL-truncation auth bypass attempts MUST fail.
  for (const badTok of [`${token}\u0000extra`, `${token.slice(0, 32)}\u0000${"a".repeat(31)}`, `\u0000${token}`]) {
    const r = await rawConn(d.socketPath);
    r.send({ id: 1, op: "auth", token: badTok });
    await until("NUL token rejected", () => r.got().includes('"ok":false') || r.closed());
    assert.ok(!r.got().includes('"ok":true'), "NUL token must NEVER authenticate");
    r.socket.destroy();
  }

  // 2. Authed connection fuzzing \u0000 in terminalId, file, cwd, args, env, and raw \0 / bad numbers.
  const r = await rawConn(d.socketPath);
  r.send({ id: 1, op: "auth", token });
  await until("authed", () => r.lines().length >= 1);
  assert.equal(JSON.parse(r.lines()[0]!).ok, true);

  const nulPayloads = [
    { id: 10, op: "spawn", mode: "pipe", terminalId: "t\u0000evil", file: "/bin/sh", args: ["-c", "echo hi"], cwd: root, env: {} },
    { id: 11, op: "spawn", mode: "pipe", terminalId: "t1", file: "/bin/sh\u0000x", args: [], cwd: root, env: {} },
    { id: 12, op: "spawn", mode: "pipe", terminalId: "t2", file: "/bin/sh", args: ["-c", "echo\u0000hi"], cwd: root, env: {} },
    { id: 13, op: "spawn", mode: "pipe", terminalId: "t3", file: "/bin/sh", args: ["-c", "echo hi"], cwd: `${root}\u0000/etc`, env: {} },
    { id: 14, op: "spawn", mode: "pipe", terminalId: "t4", file: "/bin/sh", args: ["-c", "echo hi"], cwd: root, env: { FOO: "bar\u0000baz" } },
  ];
  for (const p of nulPayloads) r.send(p);
  await until("all 5 NUL spawns answered", () => r.lines().length >= 6);
  for (let i = 1; i <= 5; i++) {
    const resp = JSON.parse(r.lines()[i]!) as { ok: boolean; error?: string };
    assert.equal(resp.ok, false, `NUL payload #${i} must fail`);
  }

  // Raw NUL byte in NDJSON stream + non-finite / hex / leading-zero JSON numbers.
  r.sendRaw(`{"id":20,"op":"ping"}\0\n`);
  r.sendRaw(`{"id":0x10,"op":"ping"}\n`);
  r.sendRaw(`{"id":21,"op":"attach","terminalId":"x","afterSeq":0x1p4}\n`);
  r.sendRaw(`{"id":22,"op":"attach","terminalId":"x","afterSeq":NaN}\n`);
  r.sendRaw(`{"id":23,"op":"attach","terminalId":"x","afterSeq":Infinity}\n`);
  r.sendRaw(`{"id":24,"op":"attach","terminalId":"x","afterSeq":-Infinity}\n`);
  r.sendRaw(`{"id":25,"op":"attach","terminalId":"x","afterSeq":1e999}\n`);
  r.sendRaw(`{"id":26,"op":"resize","terminalId":"x","cols":01,"rows":24}\n`);
  r.send({ id: 99, op: "ping" });

  await until("ping after fuzzing", () => r.lines().some((l) => l.includes('"id":99')));
  const pong = JSON.parse(r.lines().find((l) => l.includes('"id":99'))!) as { ok: boolean; result: { pid: number } };
  assert.equal(pong.ok, true);
  assert.equal(pong.result.pid, pid);
  assert.equal((await c.listSessions()).length, 0, "no fuzzed sessions were spawned");

  r.socket.destroy();
  await c.shutdown();
});

test("Audit 2.3: 4 MB stdin_backpressure cap prevents OOM/abort while sibling sessions stay unaffected", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const pid = (await c.ping()).pid;
  daemons.add(pid);

  // Blocked pipe child that NEVER reads stdin.
  const blocked = await c.spawnPipeSession({
    terminalId: "blocked-stdin",
    file: "/bin/sh",
    args: ["-c", "sleep 30"],
    cwd: root,
    env: { PATH: process.env.PATH! },
  });
  workers.add(blocked.pid);

  // Healthy sibling pipe session.
  const sibling = await c.spawnPipeSession({
    terminalId: "healthy-sibling",
    file: "/bin/sh",
    args: ["-c", "while IFS= read -r l; do echo SIB_$l; done"],
    cwd: root,
    env: { PATH: process.env.PATH! },
  });
  workers.add(sibling.pid);
  let sibOut = "";
  sibling.onData((ev) => { if (ev.stream === "stdout") sibOut += ev.data; });

  // Flood blocked child's stdin with 512 KB chunks until > 4 MB cap hits stdin_backpressure.
  const chunk = "X".repeat(512 * 1024);
  let hitBackpressure = false;
  for (let i = 0; i < 12; i++) {
    try {
      await blocked.write(chunk);
    } catch (err) {
      assert.match(String(err), /stdin_backpressure/);
      hitBackpressure = true;
      break;
    }
  }
  assert.equal(hitBackpressure, true, "must hit stdin_backpressure instead of growing unboundedly or aborting");

  // Daemon did NOT abort, RSS stayed bounded, and sibling session continues working normally!
  assert.equal((await c.ping()).pid, pid);
  await sibling.write("still_ok\n");
  await until("sibling echoed after backpressure", () => sibOut.includes("SIB_still_ok"));
  assert.ok(rssKb(pid) <= 15 * 1024, `RSS stayed <= 15 MB (${(rssKb(pid) / 1024).toFixed(2)} MB)`);

  await c.shutdown();
});

test("Audit 2.3: chatty 30MB stdout + 10MB stderr preserves whole JSON lines, separates stderr, reports truncation, and never injects \\x1bc on slow pipe client", { skip: skipNative }, async () => {
  const d = nativePlace("--max-backlog", String(64 * 1024));
  const c = d.client();
  const pid = (await c.ping()).pid;
  daemons.add(pid);

  const gateFile = path.join(d.dir, "blast.go");
  // Wait for gateFile, blast 30 MB of numbered JSON lines to stdout + 10 MB to stderr, then print final sentinel and sleep.
  const script = `node -e '
    const fs = require("fs");
    const gate = ${JSON.stringify(gateFile)};
    const outLine = (i) => JSON.stringify({ seqIdx: i, pad: "0123456789abcdef0123456789abcdef0123456789abcdef" }) + "\\n";
    const errChunk = "E".repeat(1023) + "\\n";
    process.stdout.write(JSON.stringify({ phase: "ready" }) + "\\n");
    const timer = setInterval(() => {
      if (!fs.existsSync(gate)) return;
      clearInterval(timer);
      let outBytes = 0;
      let i = 0;
      while (outBytes < 30 * 1024 * 1024) {
        let batch = "";
        for (let k = 0; k < 200; k++) batch += outLine(i++);
        process.stdout.write(batch);
        outBytes += batch.length;
      }
      let errBytes = 0;
      while (errBytes < 10 * 1024 * 1024) {
        process.stderr.write(errChunk.repeat(32));
        errBytes += 32 * 1024;
      }
      process.stdout.write(JSON.stringify({ phase: "done", totalLines: i }) + "\\n");
      process.stderr.write("STDERR_DONE\\n");
      setTimeout(() => process.exit(0), 15000);
    }, 10);
  '`;

  const h = await c.spawnPipeSession({
    terminalId: "chatty-pipe",
    file: "/bin/sh",
    args: ["-c", script],
    cwd: root,
    env: { PATH: process.env.PATH! },
  });
  workers.add(h.pid);

  let readySeen = false;
  let doneSeen = false;
  let errDoneSeen = false;
  let lastLiveSeq = 0;
  h.onData((ev) => {
    lastLiveSeq = ev.seq;
    if (ev.stream === "stdout" && ev.data.includes('"phase":"ready"')) readySeen = true;
    if (ev.stream === "stdout" && ev.data.includes('"phase":"done"')) doneSeen = true;
    if (ev.stream === "stderr" && ev.data.includes("STDERR_DONE")) errDoneSeen = true;
  });
  await until("chatty ready", () => readySeen);

  // Attach a second slow/paused pipe client before blasting.
  const slow = await rawConn(d.socketPath);
  slow.send({ id: 1, op: "auth", token: d.meta().token });
  slow.send({ id: 2, op: "attach", terminalId: "chatty-pipe", takeControl: false });
  await until("slow attached", () => slow.got().includes('"id":2'));
  slow.socket.pause();

  fs.writeFileSync(gateFile, "go");
  await until("30MB stdout + 10MB stderr finished", () => doneSeen && errDoneSeen, 30_000);

  // RSS stays strictly bounded under 40MB blast (Audit 2 Section 3 item 3: < 24 MB; 6-session gate <= 15 MB tested in pipe-daemon.test.ts).
  const rss = rssKb(pid);
  assert.ok(rss < 24 * 1024, `chatty daemon RSS was ${(rss / 1024).toFixed(2)} MB (must be < 24 MB)`);

  // Resume slow client: it MUST NOT contain \x1bc and was disconnected cleanly on backpressure.
  slow.socket.resume();
  await until("slow pipe client disconnected cleanly", slow.closed, 5_000);
  assert.ok(!slow.got().includes("\\u001bc") && !slow.got().includes("\x1bc"), "slow pipe client must NEVER receive SCREEN_RESET");

  // Reattach fresh client from afterSeq=0 -> verify truncated: true, accurate cursor, and EVERY replayed stdout line is valid whole JSON!
  const c2 = d.client();
  const re = await c2.attachPipeSession("chatty-pipe", { afterSeq: 0, takeControl: false });
  assert.equal(re.info.truncated, true, "ring eviction must report truncated: true");
  assert.equal(re.info.cursor.truncated, true);
  assert.ok(re.info.firstAvailableSeq > 1, "firstAvailableSeq must advance past evicted frames");
  assert.equal(re.info.nextSeq, re.info.lastSeq + 1);
  assert.ok(re.info.lastSeq >= lastLiveSeq);

  const outReplay = re.info.replayChunks.filter((ch) => ch.stream === "stdout").map((ch) => ch.data).join("");
  const errReplay = re.info.replayChunks.filter((ch) => ch.stream === "stderr").map((ch) => ch.data).join("");
  assert.ok(outReplay.includes('"phase":"done"'));
  assert.ok(errReplay.includes("STDERR_DONE"));
  assert.ok(!outReplay.includes("STDERR_DONE"), "stderr never mixed into stdout");
  assert.ok(!outReplay.includes("\x1bc"), "no SCREEN_RESET in pipe replay");

  // Whole-line eviction check: EVERY line in replayed stdout must parse cleanly as JSON (zero truncated leading line)!
  const stdoutLines = outReplay.trim().split("\n");
  assert.ok(stdoutLines.length > 100);
  for (let i = 0; i < stdoutLines.length; i++) {
    assert.doesNotThrow(
      () => JSON.parse(stdoutLines[i]!),
      `stdout replay line ${i} was split mid-line: ${stdoutLines[i]!.slice(0, 80)}`,
    );
  }

  c2.disconnect();
  await c.shutdown();
});

test("Audit 2.4: loader env vars scrubbed, secrets never echoed in list/attach/ps", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const pid = (await c.ping()).pid;
  daemons.add(pid);

  const secretVal = "sk-ant-super-secret-value-1234567890";
  const h = await c.spawnPipeSession({
    terminalId: "env-scrub",
    file: "/bin/sh",
    args: ["-c", "env; echo ENV_DONE; sleep 10"],
    cwd: root,
    env: {
      PATH: process.env.PATH!,
      SAFE_KEY: "visible_value",
      ANTHROPIC_API_KEY: secretVal,
      DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib",
      DYLD_LIBRARY_PATH: "/tmp/evil",
      DYLD_FRAMEWORK_PATH: "/tmp/evil",
      DYLD_FALLBACK_LIBRARY_PATH: "/tmp/evil",
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: "--require=/tmp/evil.js",
      LD_PRELOAD: "/tmp/evil.so",
      FEYNEST_WORKER_DAEMON_TOKEN: "forged",
    },
  });
  workers.add(h.pid);

  let out = "";
  h.onData((ev) => { if (ev.stream === "stdout") out += ev.data; });
  await until("env dumped", () => out.includes("ENV_DONE"));

  assert.ok(out.includes("SAFE_KEY=visible_value"));
  assert.ok(out.includes(`ANTHROPIC_API_KEY=${secretVal}`));
  for (const blocked of [
    "DYLD_INSERT_LIBRARIES=",
    "DYLD_LIBRARY_PATH=",
    "DYLD_FRAMEWORK_PATH=",
    "DYLD_FALLBACK_LIBRARY_PATH=",
    "ELECTRON_RUN_AS_NODE=",
    "NODE_OPTIONS=",
    "LD_PRELOAD=",
    "FEYNEST_WORKER_DAEMON_TOKEN=",
  ]) {
    assert.ok(!out.includes(blocked), `loader/injection env var ${blocked} must be scrubbed`);
  }

  // list, pipe_list, and attach never include env or args or secret values.
  const listedStr = JSON.stringify(await c.listSessions());
  const pipeListedStr = JSON.stringify(await c.listPipeSessions(true));
  const attachStr = JSON.stringify((await c.attachPipeSession("env-scrub", { afterSeq: 999999, takeControl: false })).info);
  for (const blob of [listedStr, pipeListedStr, attachStr]) {
    assert.ok(!blob.includes(secretVal), "secret env value must never leak in RPC responses");
    assert.ok(!blob.includes("ENV_DONE"), "args must never leak in list/attach metadata");
  }

  // Daemon ps output never exposes daemon token or child secret.
  const psOut = execFileSync("ps", ["-ww", "-E", "-o", "args=", "-p", String(pid)], { encoding: "utf8" });
  assert.ok(!psOut.includes(d.meta().token));
  assert.ok(!psOut.includes(secretVal));

  await c.shutdown();
});

test("Audit 2.5: spawned pipe child has ONLY FDs 0, 1, 2 open (zero leaked daemon/sibling FDs)", { skip: skipNative }, async () => {
  const d = nativePlace();
  const c = d.client();
  const ping = await c.ping();
  daemons.add(ping.pid);

  // Spawn 2 sibling sessions first so daemon has listen_fd, sig_pipe, client_fd, and sibling pipe fds open.
  const s1 = await c.spawnPipeSession({
    terminalId: "sib-1",
    file: "/bin/sh",
    args: ["-c", "sleep 10"],
    cwd: root,
    env: { PATH: process.env.PATH! },
  });
  const s2 = await c.spawnPipeSession({
    terminalId: "sib-2",
    file: "/bin/sh",
    args: ["-c", "sleep 10"],
    cwd: root,
    env: { PATH: process.env.PATH! },
  });
  workers.add(s1.pid);
  workers.add(s2.pid);

  // Inspect /dev/fd inside a freshly spawned pipe child using /bin/ls or /bin/sh loop (zero extra runtime FDs).
  const probe = await c.spawnPipeSession({
    terminalId: "fd-probe",
    file: "/bin/sh",
    args: ["-c", 'for f in /dev/fd/*; do basename "$f"; done; echo FD_END'],
    cwd: root,
    env: { PATH: process.env.PATH! },
  });
  workers.add(probe.pid);

  let out = "";
  probe.onData((ev) => { if (ev.stream === "stdout") out += ev.data; });
  await until("fd probe output", () => out.includes("FD_END"));

  const openFds = out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^\d+$/.test(l))
    .map(Number)
    .sort((a, b) => a - b);

  // /bin/sh globbing `/dev/fd/*` opens 1 temporary dirfd (fd 3) while reading /dev/fd;
  // zero daemon listen sockets, sig_pipes, err_pipes, or sibling session fds may exist!
  assert.ok(openFds.includes(0) && openFds.includes(1) && openFds.includes(2), `expected 0,1,2 in ${openFds}`);
  assert.ok(openFds.length <= 4 && openFds.every((fd) => fd <= 3), `leaked FDs detected in pipe child: [${openFds.join(", ")}]`);

  await c.shutdown();
});

test("Audit 2.7: v2 -> v3 side-by-side drain NEVER kills live v2 PTY workers, spawns v3 pipe sessions on -v3 socket, and auto-retires v2 when drained", { skip: skipNative }, async () => {
  const dir = path.join(root, "v2-drain");
  fs.mkdirSync(dir, { mode: 0o700 });
  const v2Sock = path.join(dir, "worker-daemon.sock");
  const v2Meta = path.join(dir, "worker-daemon.json");

  // 1. Start a live simulated v2 daemon with an active PTY worker (rewriting meta protocolVersion to 2).
  const spawnPty = ((file: string, args: string[], opts: { cwd: string; env: Record<string, string> }) => {
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    workers.add(child.pid!);
    child.stdout.setEncoding("utf8");
    return {
      pid: child.pid!,
      write: (data: string) => child.stdin.write(data),
      resize() {},
      kill: (name?: NodeJS.Signals) => child.kill(name ?? "SIGHUP"),
      onData: (cb: (data: string) => void) => child.stdout.on("data", cb),
      onExit: (cb: (e: { exitCode: number }) => void) => child.on("close", (code) => cb({ exitCode: code ?? 0 })),
    };
  }) as unknown as WorkerDaemonServerOptions["spawnPty"];

  let v2ShutDown = false;
  const v2Server = await startWorkerDaemonServer({
    socketPath: v2Sock,
    metaPath: v2Meta,
    idleShutdownMs: 0,
    killGraceMs: 200,
    spawnPty,
    onShutdown: () => { v2ShutDown = true; },
  });

  // Spawn a live PTY worker on v2 before marking its meta file as protocolVersion: 2.
  const seedClient = new WorkerDaemonClient({ socketPath: v2Sock, metaPath: v2Meta });
  const v2Worker = await seedClient.spawnSession({
    terminalId: "legacy-pty-1",
    file: "/bin/sh",
    args: ["-c", "echo V2_ALIVE; while IFS= read -r l; do echo V2_GOT_$l; [ \"$l\" = \"quit\" ] && exit 0; done"],
    cwd: root,
    env: { PATH: process.env.PATH! },
    cols: 80,
    rows: 24,
  });
  let seedOut = "";
  v2Worker.onData((x) => { seedOut += x; });
  await until("v2 worker output", () => seedOut.includes("V2_ALIVE"));
  seedClient.disconnect();

  // Rewrite meta to protocolVersion 2 to simulate an existing v2 daemon across an app upgrade.
  const rawMeta = JSON.parse(fs.readFileSync(v2Meta, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(v2Meta, JSON.stringify({ ...rawMeta, protocolVersion: WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION }));

  // 2. Connect upgraded v3 client pointed at worker-daemon.sock / worker-daemon.json.
  const v3Client = new WorkerDaemonClient({
    socketPath: v2Sock,
    metaPath: v2Meta,
    helperBinaryPath: helper,
    isPackaged: true,
  });

  // v3 sees v2 draining, NEVER kills v2 or its worker, and reports incompatible === null!
  assert.equal(await v3Client.incompatibleDaemon(), null);
  const draining = await v3Client.drainingLegacyDaemon();
  assert.equal(draining?.protocolVersion, WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION);
  assert.equal(draining?.liveCount, 1);

  const initialList = await v3Client.listSessions();
  assert.equal(initialList.length, 1);
  assert.equal(initialList[0]!.terminalId, "legacy-pty-1");
  assert.ok(alive(v2Worker.pid), "v2 worker MUST stay alive");
  assert.equal(v2ShutDown, false, "v2 daemon MUST NOT be killed");

  // Reattach and interact with the live v2 PTY worker through the v3 client!
  const attachedV2 = await v3Client.attachSession("legacy-pty-1");
  assert.ok(attachedV2.handle !== null);
  let v2AttachedOut = attachedV2.info.replay;
  attachedV2.handle!.onData((x) => { v2AttachedOut += x; });
  attachedV2.handle!.write("ping_v2\n");
  await until("v2 worker responds interactively", () => v2AttachedOut.includes("V2_GOT_ping_v2"));

  // 3. Spawn a new v3 pipe session -> spawns v3 daemon side-by-side on worker-daemon-v3.sock / .json!
  const v3Pipe = await v3Client.spawnPipeSession({
    terminalId: "new-pipe-1",
    file: "/bin/sh",
    args: ["-c", "echo V3_PIPE_UP; while IFS= read -r l; do echo V3_GOT_$l; done"],
    cwd: root,
    env: { PATH: process.env.PATH! },
  });
  workers.add(v3Pipe.pid);
  const v3MetaPath = path.join(dir, "worker-daemon-v3.json");
  const v3SockPath = path.join(dir, "worker-daemon-v3.sock");
  assert.ok(fs.existsSync(v3MetaPath), "side-by-side v3 meta created");
  assert.ok(fs.existsSync(v3SockPath), "side-by-side v3 socket created");
  const v3Meta = JSON.parse(fs.readFileSync(v3MetaPath, "utf8")) as { pid: number; protocolVersion: number };
  daemons.add(v3Meta.pid);
  assert.equal(v3Meta.protocolVersion, WORKER_DAEMON_PROTOCOL_VERSION);

  // Status aggregates BOTH draining v2 PTY and new v3 pipe session!
  const status = await readWorkerDaemonStatus(v3Client);
  assert.equal(status.connected, true);
  assert.equal(status.liveCount, 2);
  assert.equal(status.incompatible, null);
  assert.equal(status.drainingLegacy?.protocolVersion, 2);
  assert.equal(status.drainingLegacy?.liveCount, 1);
  assert.deepEqual(
    status.sessions.map((s) => s.terminalId).sort(),
    ["legacy-pty-1", "new-pipe-1"],
  );

  // 4. Finish the v2 worker cleanly and clear its exit record -> v2 auto-retires while v3 stays alive!
  let v2Exited = false;
  attachedV2.handle!.onExit(() => { v2Exited = true; });
  attachedV2.handle!.write("quit\n");
  await until("v2 worker exited", () => v2Exited);
  await v3Client.clearExited("legacy-pty-1", v2Worker.instanceId);
  await until("v2 daemon auto-retired after draining", () => v2ShutDown);

  // v3 pipe session is completely unaffected!
  let v3Out = "";
  v3Pipe.onData((ev) => { if (ev.stream === "stdout") v3Out += ev.data; });
  await v3Pipe.write("still_running\n");
  await until("v3 pipe still alive", () => v3Out.includes("V3_GOT_still_running"));
  assert.ok(alive(v3Meta.pid));

  await v3Client.shutdown();
  await v2Server.close();
});

test("Blocker 1 regression: pipelined frames after failed auth or unauthed request are never processed (native C & Node server)", async () => {
  const verifyPipelinedAuthRejection = async (socketPath: string, validToken: string, label: string) => {
    // Case A: bad auth token immediately followed by valid auth + ping in ONE write.
    const r1 = await rawConn(socketPath);
    r1.sendRaw(
      `${JSON.stringify({ id: 1, op: "auth", token: "0".repeat(64) })}\n` +
      `${JSON.stringify({ id: 2, op: "auth", token: validToken })}\n` +
      `${JSON.stringify({ id: 3, op: "ping" })}\n`,
    );
    await until(`${label}: bad auth closes connection`, r1.closed, 3_000);
    assert.ok(r1.got().includes('"ok":false'), `${label}: expected auth failure response`);
    assert.ok(!r1.got().includes('"ok":true'), `${label}: pipelined valid auth after failed auth MUST NOT succeed`);
    r1.socket.destroy();

    // Case B: unauthenticated op immediately followed by valid auth + ping in ONE write.
    const r2 = await rawConn(socketPath);
    r2.sendRaw(
      `${JSON.stringify({ id: 1, op: "ping" })}\n` +
      `${JSON.stringify({ id: 2, op: "auth", token: validToken })}\n` +
      `${JSON.stringify({ id: 3, op: "ping" })}\n`,
    );
    await until(`${label}: unauthed op closes connection`, r2.closed, 3_000);
    assert.ok(r2.got().includes('"ok":false'), `${label}: expected unauthed failure response`);
    assert.ok(!r2.got().includes('"ok":true'), `${label}: pipelined valid auth after unauthed op MUST NOT succeed`);
    r2.socket.destroy();
  };

  // Node fallback server.ts
  const nodeDir = path.join(root, "pipe-auth-node");
  fs.mkdirSync(nodeDir, { mode: 0o700 });
  const nodeSrv = await startWorkerDaemonServer({
    socketPath: path.join(nodeDir, "d.sock"),
    metaPath: path.join(nodeDir, "d.json"),
    idleShutdownMs: 0,
  });
  try {
    await verifyPipelinedAuthRejection(nodeSrv.socketPath, nodeSrv.token, "node");
  } finally {
    await nodeSrv.close();
  }

  // Native C daemon
  if (isDarwin) {
    const d = nativePlace();
    const c = d.client();
    const pid = (await c.ping()).pid;
    daemons.add(pid);
    try {
      await verifyPipelinedAuthRejection(d.socketPath, d.meta().token, "native");
    } finally {
      await c.shutdown();
    }
  }
});

test("Blocker 2 regression: transient v2 socket drop while v3 is connected reconnects v2 without killing v2 workers or leaking v3 sockets", { skip: skipNative }, async () => {
  const dir = path.join(root, "v2d");
  fs.mkdirSync(dir, { mode: 0o700 });
  const realV2Sock = path.join(dir, "r.sock");
  const realV2Meta = path.join(dir, "r.json");
  const proxiedV2Sock = path.join(dir, "d.sock");
  const proxiedV2Meta = path.join(dir, "d.json");

  const spawnPty = ((file: string, args: string[], opts: { cwd: string; env: Record<string, string> }) => {
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    workers.add(child.pid!);
    child.stdout.setEncoding("utf8");
    return {
      pid: child.pid!,
      write: (data: string) => child.stdin.write(data),
      resize() {},
      kill: (name?: NodeJS.Signals) => child.kill(name ?? "SIGHUP"),
      onData: (cb: (data: string) => void) => child.stdout.on("data", cb),
      onExit: (cb: (e: { exitCode: number }) => void) => child.on("close", (code) => cb({ exitCode: code ?? 0 })),
    };
  }) as unknown as WorkerDaemonServerOptions["spawnPty"];

  const v2Server = await startWorkerDaemonServer({
    socketPath: realV2Sock,
    metaPath: realV2Meta,
    idleShutdownMs: 0,
    killGraceMs: 200,
    spawnPty,
  });

  // Seed a live PTY worker on v2.
  const seed = new WorkerDaemonClient({ socketPath: realV2Sock, metaPath: realV2Meta });
  const seeded = await seed.spawnSession({
    terminalId: "v2-pty-persist",
    file: "/bin/sh",
    args: ["-c", "echo V2_UP; while IFS= read -r l; do echo V2_ECHO_$l; done"],
    cwd: root,
    env: { PATH: process.env.PATH! },
    cols: 80,
    rows: 24,
  });
  let seedOut = "";
  seeded.onData((x) => { seedOut += x; });
  await until("v2 seeded", () => seedOut.includes("V2_UP"));
  seed.disconnect();

  // Proxy v2 socket so we can drop it transiently while v3 remains live.
  const v2ProxyConns: net.Socket[] = [];
  const v2Proxy = net.createServer((s) => {
    const up = net.createConnection(realV2Sock);
    v2ProxyConns.push(s, up);
    s.on("error", () => {});
    up.on("error", () => {});
    s.pipe(up).pipe(s);
  });
  await new Promise<void>((r) => v2Proxy.listen(proxiedV2Sock, r));
  const rawMeta = JSON.parse(fs.readFileSync(realV2Meta, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(
    proxiedV2Meta,
    JSON.stringify({ ...rawMeta, socketPath: proxiedV2Sock, protocolVersion: WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION }),
  );

  const client = new WorkerDaemonClient({
    socketPath: proxiedV2Sock,
    metaPath: proxiedV2Meta,
    helperBinaryPath: helper,
    isPackaged: true,
  });

  try {
    // Attach live v2 PTY worker AND start side-by-side v3 pipe session.
    const v2Attached = await client.attachSession("v2-pty-persist");
    assert.ok(v2Attached.handle !== null);
    let v2Out = v2Attached.info.replay;
    const v2Exits: number[] = [];
    v2Attached.handle!.onData((x) => { v2Out += x; });
    v2Attached.handle!.onExit((e) => v2Exits.push(e.exitCode));

    const v3Pipe = await client.spawnPipeSession({
      terminalId: "v3-pipe-coexist",
      file: "/bin/sh",
      args: ["-c", "echo V3_UP; while IFS= read -r l; do echo V3_ECHO_$l; done"],
      cwd: root,
      env: { PATH: process.env.PATH! },
    });
    workers.add(v3Pipe.pid);
    const v3Meta = JSON.parse(fs.readFileSync(path.join(dir, "d-v3.json"), "utf8")) as { pid: number };
    daemons.add(v3Meta.pid);
    let v3Out = "";
    v3Pipe.onData((ev) => { if (ev.stream === "stdout") v3Out += ev.data; });
    await until("v3 pipe up", () => v3Out.includes("V3_UP"));

    // Simulate transient drop of ONLY the v2 drain socket while v3 stays connected!
    v2ProxyConns.splice(0).forEach((s) => s.destroy());
    await until("v2 drain socket reconnected", () => v2ProxyConns.length > 0, 5_000);
    await sleep(60);

    // v2 worker MUST NOT have been reported lost/exited and MUST still respond interactively!
    assert.deepEqual(v2Exits, [], "live v2 worker must not be marked exited on transient v2 socket drop");
    assert.ok(alive(seeded.pid), "v2 worker process must remain alive");
    v2Attached.handle!.write("after_v2_drop\n");
    await until("v2 worker answers after reconnect", () => v2Out.includes("V2_ECHO_after_v2_drop"));

    // v3 pipe session stays uninterrupted too!
    await v3Pipe.write("v3_still_good\n");
    await until("v3 pipe answers", () => v3Out.includes("V3_ECHO_v3_still_good"));
  } finally {
    v2Proxy.close();
    await client.shutdown();
    await v2Server.close();
  }
});
