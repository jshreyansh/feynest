import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";

import {
  collapseCarriageReturns,
  MAX_OUTPUT_BUFFER_BYTES,
  MAX_OUTPUT_LINE_BYTES,
  PtyManager,
  SLEEP_REPLAY_CHARS,
  trimHeadToMaxUtf8Bytes,
} from "../electron/pty-manager.ts";
import { PtyReplay } from "../electron/pty-replay.ts";
import type {
  DaemonAttachResult,
  DaemonPtyHandle,
  WorkerDaemonClient,
} from "../electron/worker-daemon/client.ts";
import type {
  DaemonSessionInfo,
  DaemonSessionMeta,
} from "../electron/worker-daemon/protocol.ts";
import {
  containsTerminalImageSequence,
  createImageSequenceScanner,
  setImageAddonLoaderForTesting,
} from "../src/terminal/lazyImageAddon.ts";
import {
  acquireWebGL,
  getWebGLPoolSize,
  hasWebGL,
  MAX_WEBGL_CONTEXTS,
  releaseAllWebGL,
  releaseWebGL,
  setWebglAddonFactoryForTesting,
  touch as touchWebGL,
} from "../src/terminal/webglContextPool.ts";
import {
  __resetVisibilityObserverForTesting,
  VisibilityObserver,
} from "../src/terminal/visibilityObserver.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fw-t3-"));
const spawnedPids = new Set<number>();

after(() => {
  for (const pid of spawnedPids) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // process already exited
    }
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitUntil(
  what: string,
  check: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      assert.fail(`Timed out waiting for: ${what}`);
    }
    await sleep(15);
  }
}

/**
 * In-process Worker Daemon test double backed by REAL detached child processes.
 * Mirrors `WorkerDaemonClient`'s exact PTY & pipe-listing contract without
 * opening AF_UNIX sockets (works identically inside strict macOS sandboxes).
 */
class InMemoryWorkerDaemon {
  private nextInstance = 1;
  private sessions = new Map<
    string,
    {
      terminalId: string;
      instanceId: string;
      mode: "pty" | "pipe";
      pid: number;
      cols: number;
      rows: number;
      cwd: string;
      startedAt: number;
      alive: boolean;
      exitCode: number | null;
      exitedAt: number | null;
      replay: string;
      meta?: DaemonSessionMeta;
      child?: ReturnType<typeof spawn>;
      dataSubs: Set<(chunk: string) => void>;
      exitSubs: Set<(e: { exitCode: number }) => void>;
    }
  >();

  registerPipeSession(terminalId: string, cwd: string) {
    const instanceId = `pipe-inst-${this.nextInstance++}`;
    this.sessions.set(terminalId, {
      terminalId,
      instanceId,
      mode: "pipe",
      pid: 99_999,
      cols: 0,
      rows: 0,
      cwd,
      startedAt: Date.now(),
      alive: true,
      exitCode: null,
      exitedAt: null,
      replay: "",
      dataSubs: new Set(),
      exitSubs: new Set(),
    });
  }

  client(): WorkerDaemonClient {
    const daemon = this;
    const activeHandles = new Set<DaemonPtyHandle>();

    const makeHandle = (
      entry: NonNullable<ReturnType<InMemoryWorkerDaemon["sessions"]["get"]>>,
      existing?: DaemonPtyHandle["existing"],
    ): DaemonPtyHandle => {
      const localData = new Set<(d: string) => void>();
      const localExit = new Set<(e: { exitCode: number; signal?: number }) => void>();
      const onDataForward = (chunk: string) => {
        for (const cb of [...localData]) cb(chunk);
      };
      const onExitForward = (ev: { exitCode: number }) => {
        for (const cb of [...localExit]) cb(ev);
      };
      entry.dataSubs.add(onDataForward);
      entry.exitSubs.add(onExitForward);

      const handle: DaemonPtyHandle = {
        daemonized: true,
        terminalId: entry.terminalId,
        instanceId: entry.instanceId,
        ...(existing ? { existing } : {}),
        pid: entry.pid,
        get cols() {
          return entry.cols;
        },
        get rows() {
          return entry.rows;
        },
        process: "feynest-worker-daemon",
        handleFlowControl: false,
        write: (data: string) => {
          if (entry.alive && entry.child?.stdin?.writable) {
            entry.child.stdin.write(data);
          }
        },
        resize: (cols: number, rows: number) => {
          entry.cols = cols;
          entry.rows = rows;
        },
        clear() {},
        pause() {},
        resume() {},
        kill: () => {
          if (entry.alive && entry.pid > 1) {
            try {
              process.kill(-entry.pid, "SIGTERM");
            } catch {
              try {
                entry.child?.kill("SIGKILL");
              } catch {
                // already exited
              }
            }
          }
        },
        onData: (cb) => {
          localData.add(cb);
          return { dispose: () => localData.delete(cb) };
        },
        onExit: (cb) => {
          localExit.add(cb);
          if (!entry.alive) {
            setImmediate(() => cb({ exitCode: entry.exitCode ?? 0 }));
          }
          return { dispose: () => localExit.delete(cb) };
        },
        detach: () => {
          entry.dataSubs.delete(onDataForward);
          entry.exitSubs.delete(onExitForward);
          localData.clear();
          localExit.clear();
          activeHandles.delete(handle);
        },
      };
      activeHandles.add(handle);
      return handle;
    };

    return {
      async spawnSession(opts: {
        terminalId: string;
        file: string;
        args: string[];
        cwd: string;
        env: Record<string, string>;
        cols: number;
        rows: number;
        meta?: DaemonSessionMeta;
        replace?: boolean;
      }): Promise<DaemonPtyHandle> {
        const current = daemon.sessions.get(opts.terminalId);
        if (current && current.alive && !opts.replace) {
          return makeHandle(current, {
            replay: current.replay,
            ...(current.meta ?? {}),
          });
        }

        const child = spawn(opts.file, opts.args, {
          cwd: opts.cwd,
          env: opts.env,
          detached: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
        if (child.pid) spawnedPids.add(child.pid);
        child.stdout?.setEncoding("utf8");

        const entry = {
          terminalId: opts.terminalId,
          instanceId: `pty-inst-${daemon.nextInstance++}`,
          mode: "pty" as const,
          pid: child.pid!,
          cols: opts.cols,
          rows: opts.rows,
          cwd: opts.cwd,
          startedAt: Date.now(),
          alive: true,
          exitCode: null as number | null,
          exitedAt: null as number | null,
          replay: "",
          meta: opts.meta,
          child,
          dataSubs: new Set<(chunk: string) => void>(),
          exitSubs: new Set<(e: { exitCode: number }) => void>(),
        };
        daemon.sessions.set(opts.terminalId, entry);

        child.stdout?.on("data", (chunk: string) => {
          entry.replay += chunk;
          for (const sub of [...entry.dataSubs]) sub(chunk);
        });
        child.on("close", (code) => {
          entry.alive = false;
          entry.exitCode = code ?? 0;
          entry.exitedAt = Date.now();
          for (const sub of [...entry.exitSubs]) sub({ exitCode: entry.exitCode });
        });

        return makeHandle(entry);
      },

      async listSessions(): Promise<DaemonSessionInfo[]> {
        return [...daemon.sessions.values()].map((s) => ({
          terminalId: s.terminalId,
          instanceId: s.instanceId,
          mode: s.mode,
          pid: s.pid,
          cols: s.cols,
          rows: s.rows,
          cwd: s.cwd,
          startedAt: s.startedAt,
          alive: s.alive,
          exitCode: s.exitCode,
          exitedAt: s.exitedAt,
          ...(s.meta ?? {}),
        }));
      },

      async attachSession(
        terminalId: string,
      ): Promise<{ info: DaemonAttachResult; handle: DaemonPtyHandle | null }> {
        const entry = daemon.sessions.get(terminalId);
        if (!entry) throw new Error(`Unknown daemon session: ${terminalId}`);
        const info: DaemonAttachResult = {
          terminalId: entry.terminalId,
          instanceId: entry.instanceId,
          mode: entry.mode,
          pid: entry.pid,
          cols: entry.cols,
          rows: entry.rows,
          cwd: entry.cwd,
          startedAt: entry.startedAt,
          alive: entry.alive,
          exitCode: entry.exitCode,
          exitedAt: entry.exitedAt,
          replay: entry.replay,
          ...(entry.meta ?? {}),
        };
        return { info, handle: entry.alive ? makeHandle(entry) : null };
      },

      async clearExited(terminalId: string, instanceId?: string): Promise<void> {
        const entry = daemon.sessions.get(terminalId);
        if (entry && !entry.alive && (!instanceId || entry.instanceId === instanceId)) {
          daemon.sessions.delete(terminalId);
        }
      },

      disconnect(): void {
        for (const h of [...activeHandles]) h.detach();
      },
    } as unknown as WorkerDaemonClient;
  }

  close(): void {
    for (const entry of this.sessions.values()) {
      if (entry.alive && entry.child && entry.pid > 1) {
        try {
          process.kill(-entry.pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
    this.sessions.clear();
  }
}

async function startTestDaemon() {
  const daemon = new InMemoryWorkerDaemon();
  return {
    daemon,
    client: () => daemon.client(),
    server: {
      close: async () => {
        daemon.close();
      },
    },
  };
}

function createFakeLocalPty(pid: number) {
  const dataListeners = new Set<(d: string) => void>();
  const exitListeners = new Set<(e: { exitCode: number }) => void>();
  let killed = false;
  return {
    pty: {
      pid,
      cols: 80,
      rows: 24,
      process: "fake-local",
      handleFlowControl: false,
      write() {},
      resize() {},
      clear() {},
      pause() {},
      resume() {},
      kill() {
        killed = true;
      },
      onData(cb: (d: string) => void) {
        dataListeners.add(cb);
        return { dispose: () => dataListeners.delete(cb) };
      },
      onExit(cb: (e: { exitCode: number }) => void) {
        exitListeners.add(cb);
        return { dispose: () => exitListeners.delete(cb) };
      },
    },
    emitData(chunk: string) {
      for (const cb of [...dataListeners]) cb(chunk);
    },
    emitExit(exitCode = 0) {
      for (const cb of [...exitListeners]) cb({ exitCode });
    },
    get killed() {
      return killed;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 1. User Terminals in Immortal C/Worker Daemon (daemonUserTerminals)        */
/* -------------------------------------------------------------------------- */

describe("Featherweight T3 — User Terminals in Detached Worker Daemon", () => {
  it("defaults daemonUserTerminals to false (legacy local node-pty path unchanged for user shells)", async () => {
    const d = await startTestDaemon();
    try {
      const localSpawns: string[] = [];
      let nextPid = 70_000;
      const manager = new PtyManager({
        daemon: d.client(),
        buildLaunchSpec: async (o) => ({
          cwd: o.cwd,
          file: "/bin/sh",
          args: ["-c", "sleep 30"],
          env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
        }),
        spawn: ((file: string) => {
          localSpawns.push(file);
          return createFakeLocalPty(nextPid++).pty;
        }) as unknown as typeof import("node-pty").spawn,
      });

      assert.equal(manager.isDaemonUserTerminalsEnabled(), false);

      // Plain user shell: uses local node-pty when flag is false.
      const userShellId = await manager.create({
        cwd: tmpRoot,
        terminalId: "user-shell-legacy",
        terminalType: "shell",
        origin: "user",
      });
      assert.equal(manager.isDaemonized(userShellId), false);
      assert.equal(localSpawns.length, 1);

      // Agent PTY with explicit daemonize: true still routes to daemon.
      const agentId = await manager.create({
        cwd: tmpRoot,
        terminalId: "agent-claude-1",
        terminalType: "claude",
        origin: "agent",
        daemonize: true,
        daemonMeta: { provider: "claude" },
      });
      assert.equal(manager.isDaemonized(agentId), true);
      assert.equal(localSpawns.length, 1);

      await manager.destroy(agentId);
      // Clean up local fake PTY cleanly.
      const fakePid = manager.getPid(userShellId);
      assert.ok(fakePid && fakePid >= 70_000);
      manager.detachDaemonSessions();
    } finally {
      await d.server.close();
    }
  });

  it("routes user shells through WorkerDaemonClient when enabled, survives detach/reattach, and kills on destroy", async () => {
    const d = await startTestDaemon();
    try {
      const localSpawns: string[] = [];
      const launchSpec = async (o: { cwd: string; args?: string[] }) => ({
        cwd: o.cwd,
        file: "/bin/sh",
        args: ["-c", o.args?.[0] ?? "echo SHELL_READY; while IFS= read -r l; do echo ECHO:$l; done"],
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      });

      const app1 = new PtyManager({
        daemon: d.client(),
        daemonUserTerminals: false,
        buildLaunchSpec: launchSpec as never,
        spawn: (() => {
          localSpawns.push("local");
          return createFakeLocalPty(80_001).pty;
        }) as unknown as typeof import("node-pty").spawn,
      });

      // Enable opt-in via clean setter API.
      app1.setDaemonUserTerminalsEnabled(true);
      assert.equal(app1.isDaemonUserTerminalsEnabled(), true);

      // User shell without explicit `daemonize: true` now spawns inside the daemon.
      const shellId = await app1.create({
        cwd: tmpRoot,
        terminalId: "user-shell-1",
        terminalType: "shell",
        origin: "user",
      });
      assert.equal(app1.isDaemonized(shellId), true);
      assert.equal(localSpawns.length, 0);
      const shellPid = app1.getPid(shellId)!;
      assert.ok(isPidAlive(shellPid), "user shell process should be alive");

      app1.onData(shellId, (chunk) => app1.captureOutput(shellId, chunk));
      await waitUntil("shell banner", () => app1.getReplay(shellId).includes("SHELL_READY"));
      assert.equal(app1.hasOutputBuffer(shellId), true);

      // Explicit daemonize: false still opts out to local PTY.
      const optedOutId = await app1.create({
        cwd: tmpRoot,
        terminalId: "user-shell-optout",
        terminalType: "shell",
        daemonize: false,
      });
      assert.equal(app1.isDaemonized(optedOutId), false);
      assert.equal(localSpawns.length, 1);

      // Also register a pipe session in the same daemon so we verify reattachFromDaemon skips pipe mode!
      d.daemon.registerPipeSession("chat-pipe-1", tmpRoot);

      // Simulate Electron window close / app shutdown: detachDaemonSessions() keeps user shell alive!
      const detached = app1.detachDaemonSessions();
      assert.equal(detached, 1);
      assert.equal(app1.hasOutputBuffer(shellId), false, "detach must delete outputBuffers");
      assert.equal(app1.getOutputBufferBytes(shellId), 0);
      assert.equal(isPidAlive(shellPid), true, "user shell must survive app shutdown/detach");

      // Simulate app restart: fresh PtyManager reattaches surviving user shell and ignores pipe sessions.
      const app2 = new PtyManager({
        daemon: d.client(),
        daemonUserTerminals: true,
        buildLaunchSpec: launchSpec as never,
      });
      const reattachedMeta: Array<{ terminalId: string; provider?: string }> = [];
      const { aliveTerminalIds } = await app2.reattachFromDaemon((ptyId, info) => {
        reattachedMeta.push({ terminalId: info.terminalId, provider: info.provider });
        app2.onData(ptyId, (chunk) => app2.captureOutput(ptyId, chunk));
      });

      assert.equal(aliveTerminalIds.has("user-shell-1"), true);
      assert.equal(aliveTerminalIds.has("chat-pipe-1"), false, "PtyManager must skip mode=pipe sessions");
      assert.deepEqual(reattachedMeta, [{ terminalId: "user-shell-1", provider: "shell" }]);

      const reattachedId = app2.findByTerminal("user-shell-1")!;
      assert.equal(app2.getPid(reattachedId), shellPid, "reattached same live PID");
      assert.match(app2.getReplay(reattachedId), /SHELL_READY/);

      // Continued interactive I/O works across restart.
      app2.write(reattachedId, "still_alive_after_restart\n");
      await waitUntil("interactive echo after reattach", () =>
        app2.getReplay(reattachedId).includes("ECHO:still_alive_after_restart"),
      );

      // Explicit user close kills the daemonized user shell cleanly and clears outputBuffers.
      await app2.destroy(reattachedId);
      await waitUntil("destroyed user shell to exit", () => !isPidAlive(shellPid));
      assert.equal(app2.hasOutputBuffer(reattachedId), false);
      assert.equal(app2.findByTerminal("user-shell-1"), undefined);

      // Rollback toggle stops daemonizing newly created user shells.
      app2.setDaemonUserTerminalsEnabled(false);
      assert.equal(app2.isDaemonUserTerminalsEnabled(), false);

      const remaining = await d.client().listSessions();
      assert.equal(
        remaining.some((s) => s.terminalId === "user-shell-1" && s.alive),
        false,
      );
    } finally {
      await d.server.close();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Bounded outputBuffers (256 KiB cap) & guaranteed cleanup                */
/* -------------------------------------------------------------------------- */

describe("Featherweight T3 — Bounded PTY outputBuffers & Sleep Replay Shrink", () => {
  it("enforces strict 256 KiB cap under multi-MB bursts and preserves clean line/UTF-8 boundaries", async () => {
    assert.equal(MAX_OUTPUT_BUFFER_BYTES, 256 * 1024);

    // Pure UTF-8 boundary helper checks (multi-byte CJK + 4-byte emoji surrogate pairs + non-finite guards).
    const utf8Text = "🎉你好世界".repeat(200);
    const trimmed = trimHeadToMaxUtf8Bytes(utf8Text, 100);
    assert.ok(Buffer.byteLength(trimmed, "utf8") <= 100);
    assert.equal(trimmed.includes("\uFFFD"), false, "must never split UTF-8 codepoints");
    assert.ok(trimmed.endsWith("🎉你好世界"));
    assert.equal(trimHeadToMaxUtf8Bytes("abc", Number.NaN), "");
    assert.equal(trimHeadToMaxUtf8Bytes("abc", Number.NEGATIVE_INFINITY), "");
    assert.equal(trimHeadToMaxUtf8Bytes("abc", Number.POSITIVE_INFINITY), "abc");

    // Carriage-return collapse preserves latest frame, trailing CRLF, and repeated CR floods.
    assert.equal(collapseCarriageReturns("1%\r2%\r99%\r100%"), "100%");
    assert.equal(collapseCarriageReturns("line\r"), "line\r");
    assert.equal(collapseCarriageReturns("old\rnew\r"), "new\r");
    assert.equal(collapseCarriageReturns("old\r\r\r"), "old\r");
    assert.equal(collapseCarriageReturns("\r\r\r"), "\r");

    const fake = createFakeLocalPty(90_001);
    const manager = new PtyManager({
      buildLaunchSpec: async (o) => ({ cwd: o.cwd, file: "/bin/sh", args: [], env: {} }),
      spawn: (() => fake.pty) as unknown as typeof import("node-pty").spawn,
    });
    const ptyId = await manager.create({ cwd: tmpRoot, terminalId: "chatty-term" });
    manager.onData(ptyId, (chunk) => manager.captureOutput(ptyId, chunk));

    // Burst 1: ~3 MiB of newline-delimited output (~15,000 lines * 200B).
    const payloadLine = "X".repeat(190);
    for (let batch = 0; batch < 150; batch += 1) {
      const lines: string[] = [];
      for (let i = 0; i < 100; i += 1) {
        lines.push(`L${batch}-${i}:${payloadLine}`);
      }
      fake.emitData(`${lines.join("\n")}\n`);
    }

    const bytesAfterLines = manager.getOutputBufferBytes(ptyId);
    assert.ok(
      bytesAfterLines > 0 && bytesAfterLines <= MAX_OUTPUT_BUFFER_BYTES,
      `expected <= ${MAX_OUTPUT_BUFFER_BYTES} bytes, got ${bytesAfterLines}`,
    );
    const tailLines = manager.getOutput(ptyId, 10_000);
    assert.ok(
      Buffer.byteLength(tailLines.join("\n"), "utf8") <= MAX_OUTPUT_BUFFER_BYTES,
    );
    assert.ok(
      tailLines.some((l) => l.includes("L149-99:")),
      "most recent line must be retained after head trim",
    );

    // Burst 2: 4 MiB carriage-return spinner with ZERO newlines.
    const spinnerBurst = Array.from({ length: 40_000 }, (_, i) => `progress ${i}/${"0".repeat(90)}`).join("\r");
    assert.ok(Buffer.byteLength(spinnerBurst, "utf8") > 3 * 1024 * 1024);
    fake.emitData(spinnerBurst);

    assert.ok(
      manager.getOutputBufferBytes(ptyId) <= MAX_OUTPUT_BUFFER_BYTES,
      "single-line CR burst must never exceed 256 KiB cap",
    );
    const latestSpinner = manager.getOutput(ptyId, 1)[0] ?? "";
    assert.ok(Buffer.byteLength(latestSpinner, "utf8") <= MAX_OUTPUT_LINE_BYTES);
    assert.ok(latestSpinner.includes("progress 39999/"));

    // Guaranteed cleanup on process exit.
    assert.equal(manager.hasOutputBuffer(ptyId), true);
    fake.emitExit(0);
    assert.equal(manager.hasOutputBuffer(ptyId), false, "exit must delete outputBuffers");
    assert.equal(manager.getOutputBufferBytes(ptyId), 0);
    assert.deepEqual(manager.getOutput(ptyId), []);
  });

  it("guarantees outputBuffers deletion on destroy() even with late data and shrinks PtyReplay on sleep", async () => {
    const fake = createFakeLocalPty(0); // pid=0 avoids signaling a real process group
    const manager = new PtyManager({
      buildLaunchSpec: async (o) => ({ cwd: o.cwd, file: "/bin/sh", args: [], env: {} }),
      spawn: (() => fake.pty) as unknown as typeof import("node-pty").spawn,
    });
    const ptyId = await manager.create({ cwd: tmpRoot, terminalId: "destroy-cleanup" });
    manager.onData(ptyId, (chunk) => manager.captureOutput(ptyId, chunk));

    fake.emitData("hello before destroy\n");
    assert.equal(manager.hasOutputBuffer(ptyId), true);

    const destroying = manager.destroy(ptyId);
    // Late output emitted after destroy started must NOT recreate outputBuffers!
    fake.emitData("late dying output\n");
    fake.emitExit(0);
    await destroying;

    assert.equal(manager.hasOutputBuffer(ptyId), false);
    assert.equal(manager.getOutputBufferBytes(ptyId), 0);

    // Hardening: calling captureOutput on a dead/unknown PTY must NEVER reallocate outputBuffers.
    manager.captureOutput(ptyId, "should not allocate after destroy\n");
    manager.captureOutput(999_999, "unknown pty\n");
    assert.equal(manager.hasOutputBuffer(ptyId), false);
    assert.equal(manager.hasOutputBuffer(999_999), false);

    // PtyReplay shrinkTo guards non-finite limits and preserves modes while clamping chars to <= SLEEP_REPLAY_CHARS.
    const replay = new PtyReplay(190_000);
    replay.push("\x1b[?2004h\x1b[?1049h");
    for (let i = 0; i < 1500; i += 1) {
      replay.push(`replay-line-${i}-${"a".repeat(90)}\n`);
    }
    const lenBeforeNaN = replay.charLength();
    replay.shrinkTo(Number.NaN);
    replay.shrinkTo(Number.POSITIVE_INFINITY);
    assert.equal(replay.charLength(), lenBeforeNaN);
    assert.ok(replay.charLength() > SLEEP_REPLAY_CHARS);
    replay.shrinkTo(SLEEP_REPLAY_CHARS);
    assert.ok(replay.charLength() <= SLEEP_REPLAY_CHARS);
    const text = replay.text();
    assert.ok(text.includes("\x1b[?1049h"));
    assert.ok(text.includes("\x1b[?2004h"));
    assert.ok(text.includes("replay-line-1499"));
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Lazy @xterm/addon-image (Zero eager import; dynamic load on demand)     */
/* -------------------------------------------------------------------------- */

describe("Featherweight T3 — Lazy @xterm/addon-image Loading", () => {
  it("contains zero static eager imports of @xterm/addon-image in src/terminal/**", () => {
    const terminalDir = path.join(REPO_ROOT, "src", "terminal");
    const files = fs
      .readdirSync(terminalDir)
      .filter((name) => /\.(ts|tsx)$/.test(name));

    for (const file of files) {
      const content = fs.readFileSync(path.join(terminalDir, file), "utf8");
      // Type-only imports (`import type ...`) are erased; runtime static imports are forbidden.
      const eagerRuntimeImport =
        /^\s*import\s+(?!type\b)[^;\n]*from\s+["']@xterm\/addon-image["']/m;
      assert.equal(
        eagerRuntimeImport.test(content),
        false,
        `Found forbidden eager @xterm/addon-image import in src/terminal/${file}`,
      );
    }

    const lazyHelper = fs.readFileSync(
      path.join(terminalDir, "lazyImageAddon.ts"),
      "utf8",
    );
    assert.match(lazyHelper, /import\(["']@xterm\/addon-image["']\)/);
  });

  it("detects Sixel and iTerm2 OSC 1337 sequences including split chunks while ignoring plain/ANSI text", () => {
    assert.equal(containsTerminalImageSequence("hello world\r\n"), false);
    assert.equal(containsTerminalImageSequence("\x1b[32mgreen text\x1b[0m\n"), false);
    assert.equal(containsTerminalImageSequence("\x1b]0;Window Title\x07"), false);

    assert.equal(containsTerminalImageSequence("\x1bPq#0;2;0;0;0\x1b\\"), true);
    assert.equal(containsTerminalImageSequence("\x1bP0;1q\"1;1;2;2\x1b\\"), true);
    assert.equal(containsTerminalImageSequence("\x900;1q#0\x9c"), true);
    assert.equal(
      containsTerminalImageSequence("\x1b]1337;File=inline=1;width=10:AAAA\x07"),
      true,
    );

    // Split across two chunks (Sixel)
    const sixelScanner = createImageSequenceScanner();
    assert.equal(sixelScanner.scan("plain prefix \x1bP0;1"), false);
    assert.equal(sixelScanner.scan("q#0;2;100;0;0\x1b\\"), true);

    // Split across two chunks (iTerm2 OSC 1337)
    const oscScanner = createImageSequenceScanner();
    assert.equal(oscScanner.scan("before \x1b]1337;Fi"), false);
    assert.equal(oscScanner.scan("le=inline=1:AAAA\x07"), true);
  });

  it("never loads ImageAddon for plain text terminals, and attaches dynamically before writing Sixel/OSC 1337", async () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost",
    });
    const prev = installDomGlobals(dom);
    let outputCb: ((ptyId: number, data: string) => void) | null = null;

    (dom.window as unknown as Record<string, unknown>).feynest = {
      app: { setQuitOnLastWindowClosed() {} },
      terminal: {
        create: async () => 501,
        attach: async () => null,
        destroy: async () => {},
        input() {},
        resize() {},
        onOutput: (cb: (ptyId: number, data: string) => void) => {
          outputCb = cb;
          return () => {
            if (outputCb === cb) outputCb = null;
          };
        },
        onExit: () => () => {},
        waitForCliDetection: async () => new Promise(() => {}),
      },
      telemetry: { getTerminal: async () => null, detachSession: async () => {} },
      session: { onTurnComplete: () => () => {} },
    };

    let loaderCalls = 0;
    const events: string[] = [];
    setImageAddonLoaderForTesting(async () => {
      loaderCalls += 1;
      events.push("loader:resolved");
      return class FakeImageAddon {
        activate() {}
        dispose() {}
      };
    });

    const store = await import("../src/terminal/terminalRuntimeStore.ts");
    const { useProjectStore } = await import("../src/stores/projectStore.ts");
    const prevProjects = useProjectStore.getState();

    try {
      store.destroyAllTerminalRuntimes();
      seedSingleTerminal(useProjectStore, "term-lazy-img", 501);
      store.ensureTerminalRuntime({
        projectId: "proj-1",
        worktreeId: "wt-1",
        worktreePath: tmpRoot,
        terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      });

      const runtime = store.getTerminalRuntime("term-lazy-img")!;
      // Wait for ensureTerminalRuntime's async spawnPty -> setPtyId to register ptyId 501
      // in the shared ptyOutputHandlers dispatch table.
      await waitUntil("pty 501 registered for output", () => runtime.ptyPromise === null && runtime.ptyId === 501);
      const mockXterm = createTrackingXterm(events);
      runtime.xterm = mockXterm.xterm as never;

      // Plain text & ANSI colors must NOT trigger dynamic import.
      outputCb?.(501, "hello plain terminal\r\n");
      outputCb?.(501, "\x1b[32mcolored status\x1b[0m\r\n");
      await sleep(20);
      assert.equal(loaderCalls, 0);
      assert.equal(store.hasTerminalImageAddon("term-lazy-img"), false);
      assert.deepEqual(mockXterm.writes, [
        "hello plain terminal\r\n",
        "\x1b[32mcolored status\x1b[0m\r\n",
      ]);

      // Now emit an OSC 1337 iTerm2 inline image followed immediately by trailing text.
      const imgSeq = "\x1b]1337;File=inline=1:AAAA\x07";
      outputCb?.(501, imgSeq);
      outputCb?.(501, "after image\r\n");

      await waitUntil("lazy ImageAddon attached", () =>
        store.hasTerminalImageAddon("term-lazy-img"),
      );

      assert.equal(loaderCalls, 1);
      // Addon MUST load & attach BEFORE the image sequence is written, and FIFO order is preserved!
      const addonIdx = events.indexOf("xterm:loadAddon:FakeImageAddon");
      const imgWriteIdx = events.indexOf(`xterm:write:${imgSeq}`);
      const afterWriteIdx = events.indexOf("xterm:write:after image\r\n");
      assert.ok(addonIdx >= 0, "FakeImageAddon must be attached via xterm.loadAddon");
      assert.ok(
        addonIdx < imgWriteIdx && imgWriteIdx < afterWriteIdx,
        `Expected loadAddon < imageWrite < trailingWrite, got: ${JSON.stringify(events)}`,
      );
    } finally {
      store.destroyAllTerminalRuntimes();
      setImageAddonLoaderForTesting(null);
      useProjectStore.setState(prevProjects);
      restoreDomGlobals(dom, prev);
    }
  });

  it("B1: withholds chunk-split OSC 1337 prefix so xterm never sees ';' before ImageAddon loads, and flushes non-image OSC cleanly", async () => {
    // Direct scanner check: completed OSC terminator clears withheld state, non-image OSC flushes cleanly.
    const nonImgScanner = createImageSequenceScanner();
    assert.deepEqual(nonImgScanner.consume("pre \x1b]1337;"), { emit: "pre ", triggerLoad: false });
    assert.deepEqual(nonImgScanner.consume("SetUserVar=foo=bar\x07ok"), {
      emit: "\x1b]1337;SetUserVar=foo=bar\x07ok",
      triggerLoad: false,
    });
    assert.deepEqual(nonImgScanner.consume("\x1b]0;title\x1b\\next"), {
      emit: "\x1b]0;title\x1b\\next",
      triggerLoad: false,
    });
    assert.equal(nonImgScanner.takeHeld(), "");

    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost",
    });
    const prev = installDomGlobals(dom);
    let outputCb: ((ptyId: number, data: string) => void) | null = null;
    (dom.window as unknown as Record<string, unknown>).feynest = {
      app: { setQuitOnLastWindowClosed() {} },
      terminal: {
        create: async () => 502,
        attach: async () => null,
        destroy: async () => {},
        input() {},
        resize() {},
        onOutput: (cb: (ptyId: number, data: string) => void) => {
          outputCb = cb;
          return () => {
            if (outputCb === cb) outputCb = null;
          };
        },
        onExit: () => () => {},
        waitForCliDetection: async () => new Promise(() => {}),
      },
      telemetry: { getTerminal: async () => null, detachSession: async () => {} },
      session: { onTurnComplete: () => () => {} },
    };

    const events: string[] = [];
    setImageAddonLoaderForTesting(async () => {
      events.push("loader:resolved");
      return class SplitOscImageAddon {
        activate() {}
        dispose() {}
      };
    });

    const store = await import("../src/terminal/terminalRuntimeStore.ts");
    const { useProjectStore } = await import("../src/stores/projectStore.ts");
    const prevProjects = useProjectStore.getState();

    try {
      store.destroyAllTerminalRuntimes();
      seedSingleTerminal(useProjectStore, "term-b1-split", 502);
      store.ensureTerminalRuntime({
        projectId: "proj-1",
        worktreeId: "wt-1",
        worktreePath: tmpRoot,
        terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      });
      const runtime = store.getTerminalRuntime("term-b1-split")!;
      await waitUntil("pty 502 registered", () => runtime.ptyPromise === null && runtime.ptyId === 502);
      const mockXterm = createTrackingXterm(events);
      runtime.xterm = mockXterm.xterm as never;

      // Chunk 1 ends mid OSC 1337 intro AFTER `;` — xterm MUST NOT receive "\x1b]1337;Fi"!
      outputCb?.(502, "before \x1b]1337;Fi");
      assert.deepEqual(mockXterm.writes, ["before "]);
      assert.equal(store.hasTerminalImageAddon("term-b1-split"), false);

      // Chunk 2 completes `File=`: ImageAddon MUST load & attach BEFORE the full OSC 1337 reaches xterm!
      outputCb?.(502, "le=inline=1:AAAA\x07after");
      await waitUntil("B1 ImageAddon attached", () =>
        store.hasTerminalImageAddon("term-b1-split"),
      );

      const addonIdx = events.indexOf("xterm:loadAddon:SplitOscImageAddon");
      const fullImgWriteIdx = events.indexOf("xterm:write:\x1b]1337;File=inline=1:AAAA\x07after");
      assert.ok(addonIdx >= 0);
      assert.ok(
        addonIdx < fullImgWriteIdx,
        `Expected ImageAddon attached before full OSC 1337 write, got: ${JSON.stringify(events)}`,
      );
      assert.equal(
        mockXterm.writes.some((w) => w.includes("\x1b]1337;Fi") && !w.includes("File=")),
        false,
        "xterm must NEVER receive a split '\x1b]1337;Fi' prefix before ImageAddon loads",
      );
    } finally {
      store.destroyAllTerminalRuntimes();
      setImageAddonLoaderForTesting(null);
      useProjectStore.setState(prevProjects);
      restoreDomGlobals(dom, prev);
    }
  });

  it("B2 & B3: stale attachLazyImageAddon finally never steals recreated xterm queue, and pending queue enforces 4 MiB FIFO cap", async () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost",
    });
    const prev = installDomGlobals(dom);
    let outputCb: ((ptyId: number, data: string) => void) | null = null;
    (dom.window as unknown as Record<string, unknown>).feynest = {
      app: { setQuitOnLastWindowClosed() {} },
      terminal: {
        create: async () => 503,
        attach: async () => null,
        destroy: async () => {},
        input() {},
        resize() {},
        onOutput: (cb: (ptyId: number, data: string) => void) => {
          outputCb = cb;
          return () => {
            if (outputCb === cb) outputCb = null;
          };
        },
        onExit: () => () => {},
        waitForCliDetection: async () => new Promise(() => {}),
      },
      telemetry: { getTerminal: async () => null, detachSession: async () => {} },
      session: { onTurnComplete: () => () => {} },
    };

    type ImageCtor = new () => { activate(): void; dispose(): void };
    let resolveLoad1!: (c: ImageCtor) => void;
    let resolveLoad2!: (c: ImageCtor) => void;
    let loadAttempt = 0;

    setImageAddonLoaderForTesting(() => {
      loadAttempt += 1;
      if (loadAttempt === 1) {
        return new Promise<ImageCtor>((resolve) => {
          resolveLoad1 = resolve;
        });
      }
      return new Promise<ImageCtor>((resolve) => {
        resolveLoad2 = resolve;
      });
    });

    const store = await import("../src/terminal/terminalRuntimeStore.ts");
    const { useProjectStore } = await import("../src/stores/projectStore.ts");
    const prevProjects = useProjectStore.getState();

    try {
      store.destroyAllTerminalRuntimes();
      seedSingleTerminal(useProjectStore, "term-b2-b3", 503);
      store.ensureTerminalRuntime({
        projectId: "proj-1",
        worktreeId: "wt-1",
        worktreePath: tmpRoot,
        terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      });
      const runtime = store.getTerminalRuntime("term-b2-b3")!;
      await waitUntil("pty 503 registered", () => runtime.ptyPromise === null && runtime.ptyId === 503);

      // --- B2: Start load #1 on xterm #1, evict/detach, recreate xterm #2 & start load #2 ---
      const events1: string[] = [];
      const xterm1 = createTrackingXterm(events1);
      runtime.xterm = xterm1.xterm as never;

      outputCb?.(503, "\x1bPq#0\x1b\\"); // starts load #1 (suspended)
      assert.equal(loadAttempt, 1);

      // Detach xterm #1 (evicted) and reset loader cache so xterm #2 starts an independent load #2.
      store.setTerminalRuntimeMode("term-b2-b3", "evicted");
      assert.equal(runtime.xterm, null);

      setImageAddonLoaderForTesting(() => {
        loadAttempt += 1;
        return new Promise<ImageCtor>((resolve) => {
          resolveLoad2 = resolve;
        });
      });

      const events2: string[] = [];
      const xterm2 = createTrackingXterm(events2);
      runtime.mode = "live";
      runtime.xterm = xterm2.xterm as never;

      outputCb?.(503, "\x1bPq#2\x1b\\"); // starts load #2 (suspended)
      outputCb?.(503, "queued-for-xterm2\r\n");
      assert.equal(loadAttempt, 2);
      assert.equal(runtime.imageAddonPendingWrites.length, 2);

      // Now settle stale load #1 FIRST: it must NOT steal or drain xterm #2's pending queue!
      resolveLoad1(
        class StaleImageAddon {
          activate() {}
          dispose() {}
        },
      );
      await sleep(20);
      assert.equal(runtime.imageAddonPendingWrites.length, 2, "stale finally must not drain xterm #2 queue");
      assert.equal(xterm2.writes.length, 0);

      // Now settle load #2: xterm #2 gets its addon + queued writes in strict FIFO order!
      resolveLoad2(
        class FreshImageAddon {
          activate() {}
          dispose() {}
        },
      );
      await waitUntil("B2 load #2 attached", () => store.hasTerminalImageAddon("term-b2-b3"));
      assert.deepEqual(xterm2.writes, ["\x1bPq#2\x1b\\", "queued-for-xterm2\r\n"]);
      assert.ok(events2.indexOf("xterm:loadAddon:FreshImageAddon") < events2.indexOf("xterm:write:\x1bPq#2\x1b\\"));

      // --- B3: Cap pending writes at MAX_IMAGE_ADDON_PENDING_BYTES (4 MiB) with strict FIFO flush ---
      store.setTerminalRuntimeMode("term-b2-b3", "evicted");
      let resolveLoad3!: (c: ImageCtor) => void;
      setImageAddonLoaderForTesting(
        () =>
          new Promise<ImageCtor>((resolve) => {
            resolveLoad3 = resolve;
          }),
      );
      const events3: string[] = [];
      const xterm3 = createTrackingXterm(events3);
      runtime.mode = "live";
      runtime.xterm = xterm3.xterm as never;

      assert.equal(store.MAX_IMAGE_ADDON_PENDING_BYTES, 4 * 1024 * 1024);
      const chunk2MiB = "A".repeat(2 * 1024 * 1024);
      const chunk3MiB = "B".repeat(3 * 1024 * 1024);
      const tailChunk = "TAIL-AFTER-OVERFLOW\r\n";

      outputCb?.(503, "\x1bPq#3\x1b\\");
      outputCb?.(503, chunk2MiB);
      assert.ok(runtime.imageAddonPendingBytes <= store.MAX_IMAGE_ADDON_PENDING_BYTES);
      assert.equal(xterm3.writes.length, 0, "still buffered under 4 MiB cap");

      // Pushing 3 MiB trips the 4 MiB cap -> flushes queued items + incoming chunk in exact FIFO order!
      outputCb?.(503, chunk3MiB);
      assert.equal(runtime.imageAddonPendingBytes, 0);
      assert.equal(runtime.imageAddonPendingWrites.length, 0);
      assert.equal(runtime.imageAddonPendingOverflow, true);

      // Subsequent chunks while still loading write directly in FIFO order.
      outputCb?.(503, tailChunk);
      assert.deepEqual(xterm3.writes, ["\x1bPq#3\x1b\\", chunk2MiB, chunk3MiB, tailChunk]);

      resolveLoad3(
        class OverflowImageAddon {
          activate() {}
          dispose() {}
        },
      );
      await waitUntil("B3 load #3 attached", () => store.hasTerminalImageAddon("term-b2-b3"));
      // No duplicate writes after load finishes.
      assert.equal(xterm3.writes.length, 4);
    } finally {
      store.destroyAllTerminalRuntimes();
      setImageAddonLoaderForTesting(null);
      useProjectStore.setState(prevProjects);
      restoreDomGlobals(dom, prev);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Deferred & Idle-Releasable WebGL Context Pool                           */
/* -------------------------------------------------------------------------- */

describe("Featherweight T3 — Deferred & Evictable WebGL Context Pool", () => {
  it("caps active WebGL contexts to <= 6, defers when hidden, ignores late post-release context loss, and recovers on live GPU loss", async () => {
    assert.ok(MAX_WEBGL_CONTEXTS <= 6, `MAX_WEBGL_CONTEXTS=${MAX_WEBGL_CONTEXTS} must be <= 6`);
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost",
    });
    const prev = installDomGlobals(dom);
    const { useNotificationStore } = await import("../src/stores/notificationStore.ts");
    const prevNotif = useNotificationStore.getState();
    const notices: string[] = [];

    const createdAddons: Array<{
      fireContextLoss: () => void;
      disposed: () => boolean;
    }> = [];

    setWebglAddonFactoryForTesting(() => {
      let listener: (() => void) | null = null;
      let isDisposed = false;
      const handle = {
        fireContextLoss: () => {
          // Intentionally invoke even after dispose() to model Chromium's
          // asynchronous late `webglcontextlost` event on a disposed canvas.
          listener?.();
        },
        disposed: () => isDisposed,
      };
      createdAddons.push(handle);
      return {
        onContextLoss(cb: () => void) {
          listener = cb;
          return {
            dispose() {
              // Keep `listener` fireable via `fireContextLoss()` so we prove the
              // pool's `intentionallyDisposed` guard itself blocks late events!
            },
          };
        },
        clearTextureAtlas() {},
        dispose() {
          isDisposed = true;
        },
      };
    });

    try {
      releaseAllWebGL("test_init");
      useNotificationStore.setState({
        notifications: [],
        notify: (_type, msg) => notices.push(msg),
      });

      const makeMock = () => {
        let refreshed = 0;
        return {
          xterm: {
            cols: 80,
            rows: 24,
            loadAddon() {},
            refresh() {
              refreshed += 1;
            },
          },
          get refreshed() {
            return refreshed;
          },
        };
      };

      // Hidden terminal must NOT allocate WebGL.
      const hiddenMock = makeMock();
      assert.equal(
        acquireWebGL("hidden-term", hiddenMock.xterm as never, { visible: false }),
        false,
      );
      assert.equal(getWebGLPoolSize(), 0);
      assert.equal(hasWebGL("hidden-term"), false);

      // Hidden document must NOT allocate WebGL.
      Object.defineProperty(dom.window.document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      assert.equal(acquireWebGL("doc-hidden", hiddenMock.xterm as never), false);
      assert.equal(getWebGLPoolSize(), 0);

      // Restore visible document and fill beyond MAX_WEBGL_CONTEXTS.
      Object.defineProperty(dom.window.document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      const mocks = Array.from({ length: MAX_WEBGL_CONTEXTS + 2 }, (_, i) => ({
        id: `vis-${i}`,
        mock: makeMock(),
      }));

      for (const item of mocks) {
        assert.equal(acquireWebGL(item.id, item.mock.xterm as never, { visible: true }), true);
        if (item.id === "vis-0") {
          // Focus vis-0 so LRU eviction MUST protect it and evict vis-1/vis-2 instead!
          touchWebGL("vis-0");
        }
      }

      assert.equal(getWebGLPoolSize(), MAX_WEBGL_CONTEXTS);
      assert.equal(hasWebGL("vis-0"), true, "focused terminal must be protected from LRU eviction");
      assert.equal(hasWebGL("vis-1"), false, "oldest unfocused terminal must be evicted");
      assert.equal(hasWebGL("vis-2"), false, "second oldest unfocused terminal must be evicted");
      assert.equal(mocks[1].mock.refreshed >= 1, true, "evicted xterm must refresh for DOM fallback");
      assert.deepEqual(notices, [], "intentional LRU eviction must produce zero context-lost spam");

      // Hardening (a): Late `onContextLoss` fired on an evicted/released addon produces 0 warnings
      // and 0 loss-count increments.
      const evictedAddon = createdAddons[1]!;
      assert.equal(evictedAddon.disposed(), true);
      evictedAddon.fireContextLoss();
      assert.deepEqual(notices, []);
      assert.equal(dom.window.localStorage.getItem("tc:webgl-loss-count"), null);

      // Explicit release removes one context cleanly and ignores late context loss even after reacquire.
      const vis0OldAddon = createdAddons[0]!;
      releaseWebGL("vis-0");
      assert.equal(hasWebGL("vis-0"), false);
      assert.equal(getWebGLPoolSize(), MAX_WEBGL_CONTEXTS - 1);
      assert.equal(acquireWebGL("vis-0", mocks[0].mock.xterm as never, { visible: true }), true);
      vis0OldAddon.fireContextLoss();
      assert.equal(hasWebGL("vis-0"), true, "stale addon context loss must not evict reacquired entry");
      assert.deepEqual(notices, []);

      // Hardening (b): Unexpected LIVE GPU context loss recovers cleanly to DOM + refreshes xterm.
      const vis0LiveAddon = createdAddons[createdAddons.length - 1]!;
      const refreshesBeforeLoss = mocks[0].mock.refreshed;
      vis0LiveAddon.fireContextLoss();
      assert.equal(hasWebGL("vis-0"), false, "live context loss must remove pool entry");
      assert.equal(vis0LiveAddon.disposed(), true);
      assert.equal(mocks[0].mock.refreshed, refreshesBeforeLoss + 1, "live loss must refresh DOM fallback");
      assert.equal(notices.length, 1);
      assert.equal(dom.window.localStorage.getItem("tc:webgl-loss-count"), "1");

      // Releasing all clears every remaining context cleanly.
      const released = releaseAllWebGL("window_hidden");
      assert.equal(released, MAX_WEBGL_CONTEXTS - 1);
      assert.equal(getWebGLPoolSize(), 0);
    } finally {
      setWebglAddonFactoryForTesting(null);
      releaseAllWebGL("test_cleanup");
      useNotificationStore.setState(prevNotif);
      restoreDomGlobals(dom, prev);
    }
  });

  it("releases WebGL immediately on park, hide, minimize, and document hidden; reacquires on visible", async () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost",
    });
    const prev = installDomGlobals(dom);
    (dom.window as unknown as Record<string, unknown>).feynest = {
      app: { setQuitOnLastWindowClosed() {} },
      terminal: {
        create: async () => 601,
        attach: async () => null,
        destroy: async () => {},
        input() {},
        resize() {},
        onOutput: () => () => {},
        onExit: () => () => {},
        waitForCliDetection: async () => new Promise(() => {}),
      },
      telemetry: { getTerminal: async () => null, detachSession: async () => {} },
      session: { onTurnComplete: () => () => {} },
    };

    const store = await import("../src/terminal/terminalRuntimeStore.ts");
    const { useProjectStore } = await import("../src/stores/projectStore.ts");
    const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
    const prevProjects = useProjectStore.getState();
    const prevPrefs = usePreferencesStore.getState();

    try {
      releaseAllWebGL("test_init");
      store.destroyAllTerminalRuntimes();
      usePreferencesStore.setState({ terminalRenderer: "webgl" });
      seedSingleTerminal(useProjectStore, "term-gl-1", 601);

      const meta = {
        projectId: "proj-1",
        worktreeId: "wt-1",
        worktreePath: tmpRoot,
        terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      };
      store.ensureTerminalRuntime(meta);
      const runtime = store.getTerminalRuntime("term-gl-1")!;
      const container = dom.window.document.createElement("div");
      const host = dom.window.document.createElement("div");
      container.appendChild(host);
      const mock = createTrackingXterm([]);
      runtime.hostElement = host;
      runtime.attachedContainer = container;
      runtime.xterm = mock.xterm as never;
      runtime.fitAddon = { fit() {}, proposeDimensions: () => ({ cols: 80, rows: 24 }) } as never;

      // Attach live -> acquires WebGL.
      store.attachTerminalContainer("term-gl-1", container);
      assert.equal(hasWebGL("term-gl-1"), true);

      // Hide offscreen -> immediately releases WebGL.
      store.setTerminalRuntimeVisibility("term-gl-1", false);
      assert.equal(hasWebGL("term-gl-1"), false);

      // Become visible -> reacquires WebGL.
      store.setTerminalRuntimeVisibility("term-gl-1", true);
      assert.equal(hasWebGL("term-gl-1"), true);

      // Minimize tile -> immediately releases WebGL.
      store.updateTerminalRuntime({
        ...meta,
        terminal: { ...meta.terminal, minimized: true },
      });
      assert.equal(hasWebGL("term-gl-1"), false);

      // Restore tile -> reacquires WebGL.
      store.updateTerminalRuntime({
        ...meta,
        terminal: { ...meta.terminal, minimized: false },
      });
      assert.equal(hasWebGL("term-gl-1"), true);

      // Park -> immediately releases WebGL.
      store.setTerminalRuntimeMode("term-gl-1", "parked");
      assert.equal(hasWebGL("term-gl-1"), false);

      // VisibilityObserver.onHidden fires on document hidden.
      const observer = new VisibilityObserver();
      const hiddenReasons: string[] = [];
      observer.onHidden((r) => hiddenReasons.push(r));
      observer.dispatchHidden("visibility_change_to_hidden");
      assert.deepEqual(hiddenReasons, ["visibility_change_to_hidden"]);

      // B5: setTerminalRuntimeVisibility(id, true) refreshes xterm unconditionally even in DOM mode / when acquireWebGL returns false.
      usePreferencesStore.setState({ terminalRenderer: "dom" });
      store.attachTerminalContainer("term-gl-1", container);
      assert.equal(hasWebGL("term-gl-1"), false);
      store.setTerminalRuntimeVisibility("term-gl-1", false);
      const refreshesBeforeVisible = mock.refreshCalls;
      store.setTerminalRuntimeVisibility("term-gl-1", true);
      assert.equal(
        mock.refreshCalls,
        refreshesBeforeVisible + 1,
        "setTerminalRuntimeVisibility(id, true) must refresh xterm even without WebGL",
      );
    } finally {
      store.destroyAllTerminalRuntimes();
      releaseAllWebGL("test_cleanup");
      useProjectStore.setState(prevProjects);
      usePreferencesStore.setState(prevPrefs);
      restoreDomGlobals(dom, prev);
    }
  });

  it("B4 & B5: rapid hide -> early IPC while hidden -> visibilitychange to visible runs recovery and refreshes 7th+ DOM-fallback terminals", async () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost",
    });
    const prev = installDomGlobals(dom);
    let clockNow = 10_000;
    let ipcCallback: ((payload: { reason: string; timestamp: number }) => void) | null = null;

    try {
      // --- B4: VisibilityObserver dedup reset & early-IPC-while-hidden guard ---
      const observer = new VisibilityObserver({
        now: () => clockNow,
        dedupWindowMs: 200,
        subscribeLifecycleIPC: (cb) => {
          ipcCallback = cb;
          return () => {
            ipcCallback = null;
          };
        },
      });
      observer.install();
      const recoveries: Array<{ reason: string; severity: string }> = [];
      const hiddens: string[] = [];
      observer.onRecovery((ev) => recoveries.push(ev));
      observer.onHidden((reason) => hiddens.push(reason));

      // Initial visible recovery stamps `lastBySeverity.heavy = 10_000`.
      Object.defineProperty(dom.window.document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      observer.dispatch("initial_visible", "heavy");
      assert.equal(recoveries.length, 1);

      // Hide 10ms later -> clears dedup timestamps so rapid hide->show is never swallowed.
      clockNow += 10;
      Object.defineProperty(dom.window.document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
      assert.deepEqual(hiddens, ["visibility_change_to_hidden"]);

      // 5ms later, early `tc:lifecycle:visible` IPC arrives while document is STILL hidden.
      // Must be skipped AND must NOT stamp `lastBySeverity.heavy`!
      clockNow += 5;
      ipcCallback!({ reason: "browser_window_show", timestamp: clockNow });
      assert.equal(recoveries.length, 1, "early IPC while hidden must not fire recovery");

      // 15ms later (still within 200ms!), document flips to visible and fires visibilitychange.
      clockNow += 15;
      Object.defineProperty(dom.window.document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
      assert.equal(recoveries.length, 2, "visibilitychange to visible must run recovery after hide");
      assert.equal(recoveries[1].reason, "visibility_change_to_visible");
      observer.uninstall();

      // --- B5: Heavy recovery via singleton observer refreshes 7th+ visible DOM-fallback terminal AFTER WebGL reacquire ---
      __resetVisibilityObserverForTesting();
      let singletonIpcCb: ((payload: { reason: string; timestamp: number }) => void) | null = null;
      (dom.window as unknown as Record<string, unknown>).feynest = {
        app: { setQuitOnLastWindowClosed() {} },
        lifecycle: {
          onVisible: (cb: (payload: { reason: string; timestamp: number }) => void) => {
            singletonIpcCb = cb;
            return () => {
              singletonIpcCb = null;
            };
          },
        },
        terminal: {
          create: async () => 701,
          attach: async () => null,
          destroy: async () => {},
          input() {},
          resize() {},
          onOutput: () => () => {},
          onExit: () => () => {},
          waitForCliDetection: async () => new Promise(() => {}),
        },
        telemetry: { getTerminal: async () => null, detachSession: async () => {} },
        session: { onTurnComplete: () => () => {} },
      };

      const store = await import(
        `../src/terminal/terminalRuntimeStore.ts?b5=${Date.now()}`
      );
      const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
      const prevPrefs = usePreferencesStore.getState();
      try {
        releaseAllWebGL("b5_init");
        usePreferencesStore.setState({ terminalRenderer: "webgl" });
        const count = MAX_WEBGL_CONTEXTS + 1;
        const xterms: Array<ReturnType<typeof createTrackingXterm>> = [];

        for (let i = 0; i < count; i += 1) {
          const id = `b5-term-${i}`;
          store.ensureTerminalRuntime({
            projectId: "proj-1",
            worktreeId: "wt-1",
            worktreePath: tmpRoot,
            terminal: {
              id,
              title: id,
              type: "shell",
              minimized: false,
              focused: i === count - 1,
              ptyId: 700 + i,
              status: "running",
              span: { cols: 1, rows: 1 },
            },
          });
          const rt = store.getTerminalRuntime(id)!;
          const container = dom.window.document.createElement("div");
          const host = dom.window.document.createElement("div");
          container.appendChild(host);
          const mock = createTrackingXterm([]);
          rt.hostElement = host;
          rt.attachedContainer = container;
          rt.xterm = mock.xterm as never;
          rt.rendererMode = "webgl";
          xterms.push(mock);
        }

        // Trigger document hidden -> releases all WebGL contexts.
        Object.defineProperty(dom.window.document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
        assert.equal(getWebGLPoolSize(), 0);

        const beforeRefreshes = xterms.map((x) => x.refreshCalls);

        // Trigger visible recovery -> reacquires MAX_WEBGL_CONTEXTS WebGL AND refreshes ALL 7 terminals (including 7th DOM fallback)!
        Object.defineProperty(dom.window.document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
        assert.equal(getWebGLPoolSize(), MAX_WEBGL_CONTEXTS);
        assert.equal(hasWebGL(`b5-term-${count - 1}`), true, "focused terminal must get a WebGL slot");
        assert.equal(hasWebGL("b5-term-0"), false, "oldest unfocused 7th terminal falls back to DOM");
        assert.ok(
          xterms[0].refreshCalls > beforeRefreshes[0],
          "7th visible DOM-fallback terminal MUST be refreshed after releaseAllWebGL",
        );
        void singletonIpcCb;
      } finally {
        store.destroyAllTerminalRuntimes();
        releaseAllWebGL("b5_cleanup");
        usePreferencesStore.setState(prevPrefs);
        __resetVisibilityObserverForTesting();
      }
    } finally {
      restoreDomGlobals(dom, prev);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 5. MAX_WARM_PARKED_WORKDESKS = 1 LRU Eviction & Seamless PTY Reattach      */
/* -------------------------------------------------------------------------- */

describe("Featherweight T3 — MAX_WARM_PARKED_WORKDESKS = 1 & Clean Disposal", () => {
  it("keeps at most 1 inactive workdesk warm, preserves A<->B ping-pong, evicts oldest xterm on 3rd desk, and reattaches live PTY", async () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost",
    });
    const prev = installDomGlobals(dom);
    const destroyedPtys: number[] = [];
    const attachedCalls: string[] = [];

    (dom.window as unknown as Record<string, unknown>).feynest = {
      app: { setQuitOnLastWindowClosed() {} },
      terminal: {
        create: async (opts: { terminalId: string }) => {
          if (opts.terminalId === "term-a") return 101;
          if (opts.terminalId === "term-b") return 102;
          return 103;
        },
        attach: async (terminalId: string) => {
          attachedCalls.push(terminalId);
          if (terminalId === "term-a") {
            return {
              ptyId: 101,
              pid: 55101,
              replay: "preserved daemon scrollback A\r\n",
              size: { cols: 80, rows: 24 },
              sessionId: null,
              asleep: false,
            };
          }
          return null;
        },
        destroy: async (ptyId: number) => {
          destroyedPtys.push(ptyId);
        },
        input() {},
        resize() {},
        onOutput: () => () => {},
        onExit: () => () => {},
        waitForCliDetection: async () => new Promise(() => {}),
      },
      telemetry: { getTerminal: async () => null, detachSession: async () => {} },
      session: { onTurnComplete: () => () => {} },
    };

    const store = await import("../src/terminal/terminalRuntimeStore.ts");
    const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore.ts");
    const prevCanvasId = useCanvasRegistryStore.getState().activeCanvasId;

    try {
      assert.equal(store.MAX_WARM_PARKED_WORKDESKS, 1);
      store.destroyAllTerminalRuntimes();

      const makeMeta = (id: string, ptyId: number) => ({
        projectId: "proj-1",
        worktreeId: "wt-1",
        worktreePath: tmpRoot,
        terminal: {
          id,
          title: id,
          type: "shell" as const,
          minimized: false,
          focused: false,
          ptyId,
          status: "running" as const,
          span: { cols: 1, rows: 1 },
        },
      });

      let disposerCallsA = 0;
      const attachMockXterm = (id: string, ptyId: number) => {
        const rt = store.getTerminalRuntime(id)!;
        const mock = createTrackingXterm([]);
        rt.ptyId = ptyId;
        rt.xterm = mock.xterm as never;
        const host = dom.window.document.createElement("div");
        const container = dom.window.document.createElement("div");
        container.appendChild(host);
        rt.hostElement = host;
        rt.attachedContainer = container;
        if (id === "term-a") {
          rt.rendererDisposers.push(() => {
            disposerCallsA += 1;
          });
        }
        acquireWebGL(id, rt.xterm as never, { visible: true });
        return mock;
      };

      // Desk A active
      useCanvasRegistryStore.setState({ activeCanvasId: "desk-a" });
      store.ensureTerminalRuntime(makeMeta("term-a", 101));
      const xtermA = attachMockXterm("term-a", 101);
      assert.equal(hasWebGL("term-a"), true);

      // Switch Desk A -> Desk B (Desk A parks warm; its WebGL is released immediately!)
      useCanvasRegistryStore.setState({ activeCanvasId: "desk-b" });
      store.parkWorkdeskTerminalRuntimes("desk-a");
      assert.deepEqual([...store.getWarmParkedWorkdeskIds()], ["desk-a"]);
      assert.equal(hasWebGL("term-a"), false, "WebGL must release on workdesk switch");
      assert.ok(store.getTerminalRuntime("term-a"), "Desk A stays warm as the 1 parked workdesk");
      assert.equal(xtermA.disposeCalls, 0);

      store.ensureTerminalRuntime(makeMeta("term-b", 102));
      attachMockXterm("term-b", 102);

      // Ping-pong back Desk B -> Desk A: Desk A is incoming so it MUST NOT be evicted!
      useCanvasRegistryStore.setState({ activeCanvasId: "desk-a" });
      store.parkWorkdeskTerminalRuntimes("desk-b");
      assert.deepEqual([...store.getWarmParkedWorkdeskIds()], ["desk-b"]);
      assert.ok(store.getTerminalRuntime("term-a"), "returning to warm Desk A keeps its runtime");
      assert.ok(store.getTerminalRuntime("term-b"), "Desk B is now the 1 warm-parked workdesk");
      assert.equal(xtermA.disposeCalls, 0);

      // Now switch Desk A -> Desk C: Desk B (older) is evicted, Desk A stays warm!
      useCanvasRegistryStore.setState({ activeCanvasId: "desk-c" });
      store.parkWorkdeskTerminalRuntimes("desk-a");
      assert.deepEqual([...store.getWarmParkedWorkdeskIds()], ["desk-a"]);
      assert.equal(store.getTerminalRuntime("term-b"), null, "oldest parked workdesk must be evicted");
      assert.ok(store.getTerminalRuntime("term-a"), "most recently visited Desk A stays warm");

      // Create Desk C terminal and switch Desk C -> Desk D: Desk A is now evicted!
      store.ensureTerminalRuntime(makeMeta("term-c", 103));
      attachMockXterm("term-c", 103);
      useCanvasRegistryStore.setState({ activeCanvasId: "desk-d" });
      store.parkWorkdeskTerminalRuntimes("desk-c");
      assert.deepEqual([...store.getWarmParkedWorkdeskIds()], ["desk-c"]);
      assert.equal(store.getTerminalRuntime("term-a"), null, "Desk A evicted once superseded");
      assert.equal(xtermA.disposeCalls, 1, "evicted xterm must be disposed cleanly");
      assert.equal(disposerCallsA, 1, "rendererDisposers must run with zero listener leaks");
      assert.deepEqual(destroyedPtys, [], "evicting parked workdesk must NEVER destroy live PTYs");

      // Returning to evicted Desk A seamlessly reattaches to its live daemon/PTY and restores scrollback!
      useCanvasRegistryStore.setState({ activeCanvasId: "desk-a" });
      store.ensureTerminalRuntime(makeMeta("term-a", 101));
      await waitUntil("term-a reattached via terminal.attach", () =>
        attachedCalls.includes("term-a") &&
        (store.getTerminalRuntimePreviewAnsi("term-a") ?? "").includes("preserved daemon scrollback A"),
      );
      assert.equal(store.getTerminalPtyId("term-a"), 101);
      assert.deepEqual(destroyedPtys, []);
    } finally {
      store.destroyAllTerminalRuntimes();
      releaseAllWebGL("test_cleanup");
      useCanvasRegistryStore.setState({ activeCanvasId: prevCanvasId });
      restoreDomGlobals(dom, prev);
    }
  });

  it("B6: parkWorkdeskTerminalRuntimes clears active Grid/Panel borrow so unmount giveBack never re-attaches or re-allocates WebGL", async () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost",
    });
    const prev = installDomGlobals(dom);
    (dom.window as unknown as Record<string, unknown>).feynest = {
      app: { setQuitOnLastWindowClosed() {} },
      terminal: {
        create: async () => 801,
        attach: async () => null,
        destroy: async () => {},
        input() {},
        resize() {},
        onOutput: () => () => {},
        onExit: () => () => {},
        waitForCliDetection: async () => new Promise(() => {}),
      },
      telemetry: { getTerminal: async () => null, detachSession: async () => {} },
      session: { onTurnComplete: () => () => {} },
    };

    const store = await import("../src/terminal/terminalRuntimeStore.ts");
    const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore.ts");
    const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
    const prevCanvasId = useCanvasRegistryStore.getState().activeCanvasId;
    const prevPrefs = usePreferencesStore.getState();

    try {
      releaseAllWebGL("b6_init");
      store.destroyAllTerminalRuntimes();
      usePreferencesStore.setState({ terminalRenderer: "webgl" });
      useCanvasRegistryStore.setState({ activeCanvasId: "desk-borrow-a" });

      store.ensureTerminalRuntime({
        projectId: "proj-1",
        worktreeId: "wt-1",
        worktreePath: tmpRoot,
        terminal: {
          id: "term-borrowed",
          title: "term-borrowed",
          type: "shell",
          minimized: false,
          focused: true,
          ptyId: 801,
          status: "running",
          span: { cols: 1, rows: 1 },
        },
      });
      const rt = store.getTerminalRuntime("term-borrowed")!;
      const tileContainer = dom.window.document.createElement("div");
      const tabContainer = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(tileContainer);
      dom.window.document.body.appendChild(tabContainer);
      const host = dom.window.document.createElement("div");
      tileContainer.appendChild(host);
      const mock = createTrackingXterm([]);
      rt.hostElement = host;
      rt.attachedContainer = tileContainer;
      rt.xterm = mock.xterm as never;
      rt.fitAddon = { fit() {}, proposeDimensions: () => ({ cols: 80, rows: 24 }) } as never;

      // Grid tab borrows the live terminal view.
      const giveBack = store.borrowTerminalView("term-borrowed", tabContainer, 15, "tab");
      assert.ok(giveBack, "borrowTerminalView should succeed");
      assert.equal(store.terminalViewHolder("term-borrowed"), "tab");
      assert.equal(hasWebGL("term-borrowed"), true);

      // Switch workdesk -> parks desk-borrow-a, clearing the borrow and releasing WebGL.
      useCanvasRegistryStore.setState({ activeCanvasId: "desk-borrow-b" });
      store.parkWorkdeskTerminalRuntimes("desk-borrow-a");
      assert.equal(rt.borrow, null);
      assert.equal(store.terminalViewHolder("term-borrowed"), null);
      assert.equal(rt.mode, "parked");
      assert.equal(hasWebGL("term-borrowed"), false);
      assert.equal(rt.refreshCancel, null, "parkTerminalRenderer must cancel any pending refresh");

      // Now Grid/Panel unmounts and calls giveBack(): MUST NOT re-attach or re-allocate WebGL!
      giveBack!();
      assert.equal(rt.mode, "parked");
      assert.equal(rt.attachedContainer, null);
      assert.equal(hasWebGL("term-borrowed"), false);
      assert.equal(getWebGLPoolSize(), 0);
    } finally {
      store.destroyAllTerminalRuntimes();
      releaseAllWebGL("b6_cleanup");
      useCanvasRegistryStore.setState({ activeCanvasId: prevCanvasId });
      usePreferencesStore.setState(prevPrefs);
      restoreDomGlobals(dom, prev);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Test DOM / Mock Helpers                                                    */
/* -------------------------------------------------------------------------- */

function installDomGlobals(dom: JSDOM) {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    localStorage: globalThis.localStorage,
    CustomEvent: globalThis.CustomEvent,
    HTMLElement: globalThis.HTMLElement,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  (globalThis as Record<string, unknown>).window = dom.window;
  (globalThis as Record<string, unknown>).document = dom.window.document;
  (globalThis as Record<string, unknown>).CustomEvent = dom.window.CustomEvent;
  (globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
  (globalThis as Record<string, unknown>).MutationObserver = dom.window.MutationObserver;
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: dom.window.navigator,
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: dom.window.localStorage,
  });
  return prev;
}

function restoreDomGlobals(
  dom: JSDOM,
  prev: ReturnType<typeof installDomGlobals>,
) {
  dom.window.close();
  (globalThis as Record<string, unknown>).window = prev.window;
  (globalThis as Record<string, unknown>).document = prev.document;
  (globalThis as Record<string, unknown>).CustomEvent = prev.CustomEvent;
  (globalThis as Record<string, unknown>).HTMLElement = prev.HTMLElement;
  (globalThis as Record<string, unknown>).MutationObserver = prev.MutationObserver;
  (globalThis as Record<string, unknown>).ResizeObserver = prev.ResizeObserver;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: prev.navigator,
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: prev.localStorage,
  });
}

function seedSingleTerminal(
  useProjectStore: typeof import("../src/stores/projectStore.ts").useProjectStore,
  id: string,
  ptyId: number,
) {
  useProjectStore.setState({
    focusedProjectId: "proj-1",
    focusedWorktreeId: "wt-1",
    projects: [
      {
        id: "proj-1",
        name: "Test Repo",
        path: tmpRoot,
        position: { x: 0, y: 0 },
        collapsed: false,
        zIndex: 0,
        worktrees: [
          {
            id: "wt-1",
            name: "main",
            path: tmpRoot,
            position: { x: 0, y: 0 },
            collapsed: false,
            terminals: [
              {
                id,
                title: id,
                type: "shell",
                minimized: false,
                focused: true,
                ptyId,
                status: "running",
                span: { cols: 1, rows: 1 },
              },
            ],
          },
        ],
      },
    ],
  });
}

function createTrackingXterm(events: string[]) {
  const writes: string[] = [];
  let disposeCalls = 0;
  let refreshCalls = 0;
  const xterm = {
    cols: 80,
    rows: 24,
    options: {},
    blur() {},
    focus() {},
    reset() {},
    selectAll() {},
    scrollToBottom() {},
    getSelection() {
      return "";
    },
    refresh() {
      refreshCalls += 1;
    },
    dispose() {
      disposeCalls += 1;
    },
    loadAddon(addon: { constructor?: { name?: string } }) {
      events.push(`xterm:loadAddon:${addon?.constructor?.name ?? "addon"}`);
    },
    write(data: string, cb?: () => void) {
      writes.push(data);
      events.push(`xterm:write:${data}`);
      cb?.();
    },
    onData() {
      return { dispose() {} };
    },
    onResize() {
      return { dispose() {} };
    },
    onSelectionChange() {
      return { dispose() {} };
    },
  };
  return {
    xterm,
    writes,
    get disposeCalls() {
      return disposeCalls;
    },
    get refreshCalls() {
      return refreshCalls;
    },
  };
}
