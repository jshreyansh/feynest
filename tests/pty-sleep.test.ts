import test from "node:test";
import assert from "node:assert/strict";

import { flushUnits, isTerminalChatter } from "../electron/pty-manager.ts";

/**
 * Sleeping terminals (electron/pty-manager.ts): an agent's process stopped
 * while its terminal stays, started again by whatever writes to it. Real
 * processes: a small shell that echoes what it reads stands in for an agent.
 */

const skip = process.platform === "win32" ? "unix shells" : false;

/** Prints "ready", then "got:<line>" for each line it reads. */
const ECHO_AGENT = `printf 'ready\\n'; while IFS= read -r l; do printf 'got:%s\\n' "$l"; done`;

async function manager() {
  const { PtyManager } = await import(`../electron/pty-manager.ts?sleep=${Date.now()}-${Math.random()}`);
  const m = new PtyManager({
    buildLaunchSpec: async (o: { args?: string[] }) => ({ cwd: process.cwd(), file: "/bin/sh", args: ["-c", o.args?.[0] ?? ECHO_AGENT], env: { PATH: "/usr/bin:/bin" } }),
  });
  return m as InstanceType<typeof PtyManager>;
}

function collect(m: Awaited<ReturnType<typeof manager>>, id: number) {
  const out = { text: "", exits: [] as number[] };
  m.onData(id, (d) => (out.text += d));
  m.onExit(id, (code) => out.exits.push(code));
  return out;
}

async function until(what: string, check: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const launch = (script = ECHO_AGENT, onExit?: () => void) => async () => ({ cwd: process.cwd(), args: [script], ...(onExit ? { onProcessExit: onExit } : {}) });

test("a terminal put to sleep keeps its id and listeners, and its process exit isn't the terminal's", { skip }, async () => {
  const m = await manager();
  let cleaned = 0;
  const id = await m.create({ cwd: process.cwd(), terminalId: "t-1", args: [ECHO_AGENT], onProcessExit: () => cleaned++ });
  const out = collect(m, id);
  await until("the agent up", () => out.text.includes("ready"));
  const pid = m.getPid(id)!;
  assert.equal(await m.sleep(id, launch()), true);
  assert.equal(m.isAsleep(id), true);
  assert.equal(m.isAlive(id), true);
  assert.equal(m.getPid(id), undefined);
  assert.equal(m.findByTerminal("t-1"), id);
  assert.deepEqual(out.exits, [], "no exit reported for a sleep");
  assert.equal(cleaned, 1, "the launch's own cleanup still ran");
  assert.throws(() => process.kill(pid, 0), "the process is gone");
  assert.equal(await m.sleep(id, launch()), false, "already asleep");
  await m.destroyAll();
});

test("writing to a sleeping terminal wakes it and delivers what was written, in order, once it's ready", { skip }, async () => {
  const m = await manager();
  const id = await m.create({ cwd: process.cwd(), terminalId: "t-2", args: [ECHO_AGENT] });
  const out = collect(m, id);
  await until("the agent up", () => out.text.includes("ready"));
  await m.sleep(id, launch());
  const woke: number[] = [];
  m.onWake((wid, pid) => wid === id && woke.push(pid));
  out.text = "";
  // As the composer submits: the text, then Enter on its own.
  m.write(id, "first message");
  m.write(id, "\r");
  m.write(id, "second");
  m.write(id, "\r");
  await until("both delivered", () => out.text.includes("got:first message") && out.text.includes("got:second"), 15_000);
  assert.ok(out.text.indexOf("ready") < out.text.indexOf("got:first message"), "delivered after it was ready");
  assert.ok(out.text.indexOf("got:first message") < out.text.indexOf("got:second"));
  assert.equal(woke.length, 1);
  assert.equal(m.getPid(id), woke[0]);
  assert.equal(m.isAsleep(id), false);
  await m.destroyAll();
});

test("a terminal restored asleep starts nothing until it's needed, and its real exit is reported once", { skip }, async () => {
  const m = await manager();
  let launches = 0;
  const id = await m.createAsleep({ terminalId: "t-3", cols: 100, rows: 30 }, async () => {
    launches++;
    return { cwd: process.cwd(), args: [`printf 'ready\\n'; read l; printf 'bye:%s\\n' "$l"; exit 3`] };
  });
  const out = collect(m, id);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(launches, 0);
  assert.equal(m.findByTerminal("t-3"), id);
  assert.deepEqual(m.getSize(id), { cols: 100, rows: 30 });
  m.resize(id, 120, 40);
  assert.deepEqual(m.getSize(id), { cols: 120, rows: 40 });
  m.write(id, "done\r");
  await until("its exit", () => out.exits.length > 0, 15_000);
  assert.equal(launches, 1);
  assert.match(out.text, /bye:done/);
  assert.deepEqual(out.exits, [3]);
  assert.equal(m.isAlive(id), false);
});

test("closing a sleeping terminal starts nothing; closing one while it wakes stops what started", { skip }, async () => {
  const m = await manager();
  let launches = 0;
  const id = await m.createAsleep({ terminalId: "t-4" }, async () => {
    launches++;
    return { cwd: process.cwd(), args: [ECHO_AGENT] };
  });
  await m.destroy(id);
  assert.equal(m.isAlive(id), false);
  assert.equal(launches, 0);

  let cleaned = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const id2 = await m.createAsleep({ terminalId: "t-5" }, async () => {
    await gate;
    return { cwd: process.cwd(), args: ["sleep 30"], onProcessExit: () => cleaned++ };
  });
  const waking = m.wake(id2);
  await m.destroy(id2);
  release();
  await waking;
  await until("the late process stopped", () => cleaned === 1);
  assert.equal(m.isAlive(id2), false);
});

test("a wake that fails is reported, drops what was waiting, and a later write tries again", { skip }, async () => {
  const m = await manager();
  let fail = true;
  const failures: string[] = [];
  const id = await m.createAsleep({ terminalId: "t-6" }, async () => {
    if (fail) throw new Error("no such folder");
    return { cwd: process.cwd(), args: [ECHO_AGENT] };
  });
  const out = collect(m, id);
  m.onWakeFailed((_id, error) => failures.push(error));
  m.write(id, "lost\r");
  await until("the failure", () => failures.length === 1);
  assert.match(failures[0], /no such folder/);
  assert.equal(m.isAsleep(id), true);
  fail = false;
  m.write(id, "kept\r");
  await until("the retry delivered", () => out.text.includes("got:kept"), 15_000);
  assert.doesNotMatch(out.text, /got:lost/);
  await m.destroyAll();
});

test("a terminal that's put to sleep again wakes again", { skip }, async () => {
  const m = await manager();
  const id = await m.create({ cwd: process.cwd(), terminalId: "t-7", args: [ECHO_AGENT] });
  const out = collect(m, id);
  for (const word of ["one", "two", "three"]) {
    await m.sleep(id, launch());
    m.write(id, `${word}\r`);
    await until(`"${word}" delivered`, () => out.text.includes(`got:${word}`), 15_000);
  }
  assert.deepEqual(out.exits, []);
  await m.destroyAll();
});

test("what waited is written as text runs, with each Enter on its own", () => {
  assert.deepEqual(flushUnits(["he", "llo", "\r", "\x1b[200~pasted\x1b[201~", "\r", "x"]), ["hello", "\r", "\x1b[200~pasted\x1b[201~", "\r", "x"]);
  assert.deepEqual(flushUnits(["one\r"]), ["one\r"]);
  assert.deepEqual(flushUnits([]), []);
});

test("a terminal's own reports and stray keys don't wake an agent; words and Enter do", () => {
  // Cursor position and device attribute reports, focus in/out, an arrow key, a bare Escape, Ctrl-C.
  for (const chatter of ["\x1b[12;40R", "\x1b[?1;2c", "\x1b[I", "\x1b[O", "\x1b[A", "\x1bOA", "\x1b", "\x03", "\x1b]11;rgb:0000/0000/0000\x07", ""]) {
    assert.equal(isTerminalChatter(chatter), true, JSON.stringify(chatter));
  }
  for (const said of ["hello", "\r", "\x1b[200~pasted\x1b[201~", "\t", "a\x1b[A"]) {
    assert.equal(isTerminalChatter(said), false, JSON.stringify(said));
  }
});

test("chatter written to a sleeping terminal neither wakes it nor reaches it later", { skip }, async () => {
  const m = await manager();
  let launches = 0;
  const id = await m.createAsleep({ terminalId: "t-8" }, async () => {
    launches++;
    return { cwd: process.cwd(), args: [ECHO_AGENT] };
  });
  const out = collect(m, id);
  m.write(id, "\x1b[I");
  m.write(id, "\x1b[3;1R");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(launches, 0);
  m.write(id, "real\r");
  await until("delivered", () => out.text.includes("got:real"), 15_000);
  assert.doesNotMatch(out.text, /got:.*\[I/);
  await m.destroyAll();
});
