import test from "node:test";
import assert from "node:assert/strict";

import { PtyReplay } from "../electron/pty-replay.ts";
import { createReloadLimiter, shouldReloadAfterGone } from "../electron/window-recovery.ts";

/* ---------- the output a reattached window is given ---------- */

test("a terminal's output is replayed as it was printed while nothing was cut", () => {
  const replay = new PtyReplay(1000);
  replay.push("\x1b[?2004hhello\r\n");
  replay.push("world");
  assert.equal(replay.text(), "\x1b[?2004hhello\r\nworld");
  // Reading it doesn't use it up.
  assert.equal(replay.text(), "\x1b[?2004hhello\r\nworld");
});

test("only the latest output is kept, starting at a line, never inside an escape sequence", () => {
  const replay = new PtyReplay(20);
  replay.push("first line\n");
  replay.push("\x1b[31msecond\x1b[0m\nthird\n");
  const text = replay.text();
  assert.ok(text.length <= 20, `kept ${text.length}`);
  assert.ok(text.endsWith("third\n"));
  assert.ok(!text.includes("first"));
  assert.ok(!text.startsWith("31m"), "doesn't start mid-sequence");
});

test("when old output is cut, the modes it switched on are switched on again first", () => {
  const replay = new PtyReplay(30);
  // An agent turns on bracketed paste and the alternate screen as it starts...
  replay.push("\x1b[?1049h\x1b[?2004h\x1b[?1006;1000h");
  // ...then prints far more than is kept.
  for (let i = 0; i < 10; i += 1) replay.push(`line ${i}\n`);
  const text = replay.text();
  assert.ok(text.startsWith("\x1b[?1049h"), "the alternate screen comes first");
  for (const mode of ["2004", "1006", "1000"]) {
    assert.ok(text.includes(`\x1b[?${mode}h`), `mode ${mode} is set again`);
  }
  assert.ok(text.endsWith("line 9\n"));
});

test("a mode switched off again isn't switched back on", () => {
  const replay = new PtyReplay(10);
  replay.push("\x1b[?2004h\x1b[?1049h");
  replay.push("\x1b[?1049l\x1b[?2004l");
  for (let i = 0; i < 5; i += 1) replay.push(`line ${i}\n`);
  const text = replay.text();
  assert.ok(!text.includes("\x1b[?2004h"));
  assert.ok(!text.includes("\x1b[?1049h"));
});

test("a mode sequence split across two chunks is still seen", () => {
  const replay = new PtyReplay(10);
  replay.push("abc\x1b[?20");
  replay.push("04hdef\n");
  for (let i = 0; i < 5; i += 1) replay.push(`line ${i}\n`);
  assert.ok(replay.text().startsWith("\x1b[?2004h"));
});

/* ---------- finding a running terminal again ---------- */

type FakePty = {
  pid: number;
  cols: number;
  rows: number;
  resizes: Array<[number, number]>;
  exit: (code: number) => void;
  data: (text: string) => void;
};

async function fakeManager() {
  const { PtyManager } = await import(`../electron/pty-manager.ts?reattach=${Date.now()}-${Math.random()}`);
  const spawned: FakePty[] = [];
  const manager = new PtyManager({
    buildLaunchSpec: async () => ({ cwd: process.cwd(), file: "/bin/sh", args: [], env: {} }),
    spawn: ((_file: string, _args: string[], opts: { cols: number; rows: number }) => {
      const exitListeners: Array<(e: { exitCode: number }) => void> = [];
      const dataListeners: Array<(d: string) => void> = [];
      const fake: FakePty & Record<string, unknown> = {
        pid: 10_000 + spawned.length,
        cols: opts.cols,
        rows: opts.rows,
        resizes: [],
        resize(cols: number, rows: number) {
          fake.cols = cols;
          fake.rows = rows;
          fake.resizes.push([cols, rows]);
        },
        write() {},
        kill() {},
        onData(cb: (d: string) => void) {
          dataListeners.push(cb);
          return { dispose() {} };
        },
        onExit(cb: (e: { exitCode: number }) => void) {
          exitListeners.push(cb);
          return { dispose() {} };
        },
        exit(code: number) {
          for (const cb of [...exitListeners]) cb({ exitCode: code });
        },
        data(text: string) {
          for (const cb of dataListeners) cb(text);
        },
      };
      spawned.push(fake);
      return fake;
    }) as never,
  });
  return { manager, spawned };
}

test("a terminal is found again by its tile's id, with what it printed, until it exits", async () => {
  const { manager, spawned } = await fakeManager();
  const id = await manager.create({ cwd: process.cwd(), terminalId: "tile-a", cols: 100, rows: 30 });
  await manager.create({ cwd: process.cwd(), terminalId: "tile-b" });
  manager.onExit(id, () => {});
  manager.captureOutput(id, "\x1b[?2004hready\r\n");

  assert.equal(manager.findByTerminal("tile-a"), id);
  assert.equal(manager.findByTerminal("tile-c"), undefined);
  assert.equal(manager.ownerOf(id), "tile-a");
  assert.equal(manager.getReplay(id), "\x1b[?2004hready\r\n");
  assert.deepEqual(manager.getSize(id), { cols: 100, rows: 30 });

  spawned[0].exit(0);
  assert.equal(manager.findByTerminal("tile-a"), undefined, "an exited terminal isn't reattached to");
  assert.equal(manager.getReplay(id), "");
});

test("terminals no page of the latest load started or reattached are the ones to stop", async () => {
  const { manager } = await fakeManager();
  const kept = await manager.create({ cwd: process.cwd(), terminalId: "kept" });
  const gone = await manager.create({ cwd: process.cwd(), terminalId: "gone" });
  manager.claim(kept, 1);
  manager.claim(gone, 1);
  // The window reopens as load 2; only "kept" has a tile there.
  manager.claim(kept, 2);
  const started = await manager.create({ cwd: process.cwd(), terminalId: "new" });
  manager.claim(started, 2);

  assert.deepEqual(manager.unclaimedSince(2), [gone]);
  assert.deepEqual(manager.runningIds().sort(), [kept, gone, started].sort());
});

test("overlapping creates for one tile wait for the old process to exit before its replacement starts", async () => {
  const { manager, spawned } = await fakeManager();
  const first = manager.create({ cwd: process.cwd(), terminalId: "same-tile" });
  const second = manager.create({ cwd: process.cwd(), terminalId: "same-tile" });
  const old = await first;
  // No real process group belongs to this fake. Its explicit exit below
  // models node-pty's asynchronous exit notification.
  spawned[0].pid = 0;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(spawned.length, 1, "the second process has not started while the first is ending");
  spawned[0].exit(0);
  const replacement = await second;
  assert.notEqual(replacement, old);
  assert.equal(spawned.length, 2);
  assert.deepEqual(manager.runningIds(), [replacement]);
  assert.equal(manager.findByTerminal("same-tile"), replacement);
});

test("a failed create does not block a later create for the same tile", async () => {
  const { manager } = await fakeManager();
  await assert.rejects(manager.create({ cwd: "/does-not-exist/t22", terminalId: "tile" }), /Directory does not exist/);
  const id = await manager.create({ cwd: process.cwd(), terminalId: "tile" });
  assert.equal(manager.findByTerminal("tile"), id);
});

test("a redraw makes the program draw again: one row shorter for a moment, then back to the tile's size", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { manager, spawned } = await fakeManager();
  const id = await manager.create({ cwd: process.cwd(), terminalId: "tile", cols: 120, rows: 40 });

  manager.redraw(id);
  assert.deepEqual(spawned[0].resizes, [[120, 39]]);
  // The tile is resized meanwhile: the redraw ends at the new size.
  manager.resize(id, 90, 30);
  t.mock.timers.tick(200);
  assert.deepEqual(spawned[0].resizes, [[120, 39], [90, 30], [90, 30]]);
  assert.deepEqual(manager.getSize(id), { cols: 90, rows: 30 });
});

/* ---------- a crashed or hung page ---------- */

test("a page that went away is loaded again unless it closed on purpose", () => {
  assert.equal(shouldReloadAfterGone("crashed"), true);
  assert.equal(shouldReloadAfterGone("killed"), true);
  assert.equal(shouldReloadAfterGone("oom"), true);
  assert.equal(shouldReloadAfterGone("launch-failed"), true);
  assert.equal(shouldReloadAfterGone("clean-exit"), false);
});

test("a page that keeps crashing is reloaded a few times, then left for Window → Reload", () => {
  let now = 0;
  const limiter = createReloadLimiter({ max: 3, windowMs: 60_000, now: () => now });
  assert.equal(limiter.take(), true);
  now += 1_000;
  assert.equal(limiter.take(), true);
  now += 1_000;
  assert.equal(limiter.take(), true);
  now += 1_000;
  assert.equal(limiter.take(), false, "a fourth crash within a minute isn't reloaded");
  now += 60_000;
  assert.equal(limiter.take(), true, "a minute later it is again");
});
