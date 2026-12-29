import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import {
  computePipeReplaySlice,
  type PipeChunk,
  type PipeDataEncoding,
  type PipeExitRecord,
  type PipeSessionInfo,
  type PipeSignal,
  type PipeStreamKind,
} from "../shared/daemon-pipe-protocol";
import type { ChatEvent } from "../shared/chat-events";
import type {
  DaemonPipeAttachInfo,
  DaemonPipeDataEvent,
  DaemonPipeExitEvent,
  DaemonPipeHandle,
} from "../electron/worker-daemon/client";
import {
  DaemonPipeProcess,
  isDaemonPipeProcess,
  pipeChatPointerStore,
  type DaemonPipeClient,
} from "../electron/manager-chat/daemon-pipe-process";
import { DurableApprovalLedger } from "../electron/manager-chat/approval-ledger";
import {
  boundChatEvent,
  ChatEngine,
  MAX_CHAT_ENGINE_MEMORY_BYTES,
} from "../electron/manager-chat/chat-engine";
import {
  ChatAttachments,
  MAX_DISK_PREVIEWS,
  MAX_HELD_ATTACHMENTS,
} from "../electron/manager-chat/chat-attachments";
import {
  DisposableWindowTrayController,
  resolveDisposableWindowFlag,
  type DisposableWindowLike,
  type TrayHandle,
  type TrayMenuItemSpec,
} from "../electron/disposable-window-tray";

const flush = () => new Promise<void>((r) => setTimeout(r, 15));

// ── In-Process Protocol v3 Mock Worker Daemon Client (100% Sandbox-Safe) ─────

interface MockRemotePipeProcess {
  terminalId: string;
  instanceId: string;
  pid: number;
  cwd: string;
  file: string;
  args: string[];
  startedAt: number;
  alive: boolean;
  exitCode: number | null;
  signal: string | null;
  exitedAt: number | null;
  controllerEpoch: number;
  nextSeq: number;
  chunks: PipeChunk[];
  maxRingChunks: number;
  stdinLines: string[];
  stdinClosed: boolean;
  killedSignals: Array<PipeSignal | "KILL">;
  dataListeners: Set<(ev: DaemonPipeDataEvent) => void>;
  exitListeners: Set<(ev: DaemonPipeExitEvent) => void>;
  onStdinLine?: (line: string, remote: MockRemotePipeProcess) => void;
}

class MockWorkerDaemonClient implements DaemonPipeClient {
  readonly remotes = new Map<string, MockRemotePipeProcess>();
  readonly exitedRecords: PipeExitRecord[] = [];
  spawnCalls = 0;
  attachCalls = 0;
  private nextPid = 41000;
  private readonly defaultMaxRingChunks: number;
  private readonly onSpawnHook?: (remote: MockRemotePipeProcess) => void;

  constructor(opts?: { maxRingChunks?: number; onSpawn?: (remote: MockRemotePipeProcess) => void }) {
    this.defaultMaxRingChunks = opts?.maxRingChunks ?? 10_000;
    this.onSpawnHook = opts?.onSpawn;
  }

  emitFromRemote(
    terminalId: string,
    data: string,
    stream: PipeStreamKind = "stdout",
    encoding: PipeDataEncoding = "utf8",
  ): number {
    const remote = this.remotes.get(terminalId);
    if (!remote) throw new Error(`No remote pipe process for ${terminalId}`);
    const seq = remote.nextSeq++;
    const chunk: PipeChunk = { seq, stream, encoding, data, at: Date.now() };
    remote.chunks.push(chunk);
    while (remote.chunks.length > remote.maxRingChunks) {
      remote.chunks.shift();
    }
    const ev: DaemonPipeDataEvent = { seq, stream, encoding, data, at: chunk.at };
    for (const cb of [...remote.dataListeners]) cb(ev);
    return seq;
  }

  exitRemote(terminalId: string, exitCode: number | null = 0, signal: string | null = null): void {
    const remote = this.remotes.get(terminalId);
    if (!remote || !remote.alive) return;
    remote.alive = false;
    remote.exitCode = exitCode;
    remote.signal = signal;
    remote.exitedAt = Date.now();
    const lastSeq = remote.nextSeq - 1;
    this.exitedRecords.push({
      sessionId: terminalId,
      instanceId: remote.instanceId,
      pid: remote.pid,
      exitCode,
      signal,
      startedAt: remote.startedAt,
      exitedAt: remote.exitedAt,
      lastSeq,
    });
    const ev: DaemonPipeExitEvent = { exitCode, signal, exitedAt: remote.exitedAt, lastSeq };
    for (const cb of [...remote.exitListeners]) cb(ev);
  }

  private makeHandle(remote: MockRemotePipeProcess, epoch: number): DaemonPipeHandle {
    const ownData = new Set<(ev: DaemonPipeDataEvent) => void>();
    const ownExit = new Set<(ev: DaemonPipeExitEvent) => void>();
    return {
      daemonized: true,
      mode: "pipe",
      terminalId: remote.terminalId,
      sessionId: remote.terminalId,
      instanceId: remote.instanceId,
      pid: remote.pid,
      get controllerEpoch() {
        return epoch;
      },
      write: async (data: string, opts) => {
        if (epoch !== remote.controllerEpoch) throw new Error("not_controller");
        if (!remote.alive) throw new Error("session_exited");
        const lines = data.split("\n").filter((l) => l.length > 0);
        for (const line of lines) {
          remote.stdinLines.push(line);
          remote.onStdinLine?.(line, remote);
        }
        if (opts?.closeStdin) remote.stdinClosed = true;
      },
      closeStdin: async () => {
        if (epoch !== remote.controllerEpoch) throw new Error("not_controller");
        remote.stdinClosed = true;
      },
      signal: async (sig: PipeSignal) => {
        remote.killedSignals.push(sig);
        if (sig === "SIGKILL") this.exitRemote(remote.terminalId, null, "SIGKILL");
      },
      kill: async () => {
        remote.killedSignals.push("KILL");
        this.exitRemote(remote.terminalId, 0, "SIGTERM");
      },
      onData: (listener) => {
        ownData.add(listener);
        remote.dataListeners.add(listener);
        return {
          dispose: () => {
            ownData.delete(listener);
            remote.dataListeners.delete(listener);
          },
        };
      },
      onExit: (listener) => {
        ownExit.add(listener);
        remote.exitListeners.add(listener);
        return {
          dispose: () => {
            ownExit.delete(listener);
            remote.exitListeners.delete(listener);
          },
        };
      },
      detach: () => {
        for (const cb of ownData) remote.dataListeners.delete(cb);
        for (const cb of ownExit) remote.exitListeners.delete(cb);
        ownData.clear();
        ownExit.clear();
      },
    };
  }

  async spawnPipeSession(opts: {
    terminalId?: string;
    sessionId?: string;
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    replace?: boolean;
    takeControl?: boolean;
  }): Promise<DaemonPipeHandle> {
    this.spawnCalls += 1;
    const terminalId = opts.terminalId ?? opts.sessionId!;
    const existing = this.remotes.get(terminalId);
    if (existing && existing.alive && !opts.replace) {
      if (opts.takeControl !== false) existing.controllerEpoch += 1;
      const { chunks, cursor } = computePipeReplaySlice(existing.chunks, 0);
      const handle = this.makeHandle(existing, existing.controllerEpoch);
      return {
        ...handle,
        existing: {
          replayChunks: chunks,
          cursor,
          truncated: cursor.truncated,
          firstAvailableSeq: cursor.oldestBufferedSeq,
          nextSeq: existing.nextSeq,
        },
      };
    }
    const remote: MockRemotePipeProcess = {
      terminalId,
      instanceId: randomUUID(),
      pid: this.nextPid++,
      cwd: opts.cwd,
      file: opts.file,
      args: [...opts.args],
      startedAt: Date.now(),
      alive: true,
      exitCode: null,
      signal: null,
      exitedAt: null,
      controllerEpoch: 1,
      nextSeq: 1,
      chunks: [],
      maxRingChunks: this.defaultMaxRingChunks,
      stdinLines: [],
      stdinClosed: false,
      killedSignals: [],
      dataListeners: new Set(),
      exitListeners: new Set(),
    };
    this.remotes.set(terminalId, remote);
    this.onSpawnHook?.(remote);
    return this.makeHandle(remote, remote.controllerEpoch);
  }

  async attachPipeSession(
    sessionId: string,
    opts?: { instanceId?: string; afterSeq?: number; takeControl?: boolean },
  ): Promise<{ info: DaemonPipeAttachInfo; handle: DaemonPipeHandle | null }> {
    this.attachCalls += 1;
    const remote = this.remotes.get(sessionId);
    if (!remote) throw new Error(`session_not_found: ${sessionId}`);
    if (opts?.instanceId && opts.instanceId !== remote.instanceId) {
      throw new Error(`instance_mismatch: ${opts.instanceId}`);
    }
    if (opts?.takeControl !== false) remote.controllerEpoch += 1;
    const { chunks, cursor } = computePipeReplaySlice(remote.chunks, opts?.afterSeq ?? 0);
    const info: DaemonPipeAttachInfo = {
      terminalId: remote.terminalId,
      instanceId: remote.instanceId,
      mode: "pipe",
      pid: remote.pid,
      cols: 0,
      rows: 0,
      cwd: remote.cwd,
      startedAt: remote.startedAt,
      alive: remote.alive,
      exitCode: remote.exitCode,
      signal: remote.signal,
      exitedAt: remote.exitedAt,
      controllerEpoch: remote.controllerEpoch,
      nextSeq: remote.nextSeq,
      lastSeq: remote.nextSeq - 1,
      firstAvailableSeq: cursor.oldestBufferedSeq,
      oldestBufferedSeq: cursor.oldestBufferedSeq,
      truncated: cursor.truncated,
      cursor,
      replayChunks: chunks,
    };
    const handle = remote.alive ? this.makeHandle(remote, remote.controllerEpoch) : null;
    return { info, handle };
  }

  async listPipeSessions(): Promise<{ sessions: PipeSessionInfo[]; exited: PipeExitRecord[] }> {
    const sessions: PipeSessionInfo[] = [];
    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      sessions.push({
        sessionId: r.terminalId,
        instanceId: r.instanceId,
        pid: r.pid,
        cwd: r.cwd,
        argv: [r.file, ...r.args],
        startedAt: r.startedAt,
        status: "running",
        alive: true,
        exitCode: null,
        signal: null,
        exitedAt: null,
        lastSeq: r.nextSeq - 1,
        oldestBufferedSeq: r.chunks[0]?.seq ?? 0,
        bufferedBytes: r.chunks.reduce((n, c) => n + c.data.length, 0),
        pendingApprovals: [],
      });
    }
    return { sessions, exited: [...this.exitedRecords] };
  }

  async clearExited(terminalId: string, instanceId?: string): Promise<void> {
    const idx = this.exitedRecords.findIndex(
      (r) => r.sessionId === terminalId && (!instanceId || r.instanceId === instanceId),
    );
    if (idx >= 0) this.exitedRecords.splice(idx, 1);
  }
}

class LocalFakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = new Writable({
    write(_chunk, _enc, done) {
      done();
    },
  });
  kill() {
    this.emit("exit", 0, null);
    return true;
  }
}

// ── Tests ────────────────────────────────────────────────────────────────────

test("DaemonPipeProcess: spawn, ordered stdin, stdout/stderr separation, cursor replay, detach, reattach, zero \\x1bc", async () => {
  const daemon = new MockWorkerDaemonClient();
  const seqTrace: number[] = [];
  const proc = DaemonPipeProcess.spawn(daemon, {
    terminalId: "pipe-1",
    file: "claude",
    args: ["-p"],
    cwd: "/repo",
    env: {},
    onSeqAdvance: (_inst, seq) => seqTrace.push(seq),
  });
  assert.equal(isDaemonPipeProcess(proc), true);

  // Writes queued before spawn resolves must flush in exact FIFO order.
  proc.stdin.write('{"line":1}\n');
  proc.stdin.write('{"line":2}\n');

  const outLines: string[] = [];
  const errLines: string[] = [];
  let sawExit = false;
  proc.stdout.on("data", (chunk: Buffer) => outLines.push(chunk.toString("utf8")));
  proc.stderr.on("data", (chunk: Buffer) => errLines.push(chunk.toString("utf8")));
  proc.on("exit", () => {
    sawExit = true;
  });

  await proc.ready;
  await flush();

  const remote = daemon.remotes.get("pipe-1")!;
  assert.deepEqual(remote.stdinLines, ['{"line":1}', '{"line":2}']);
  assert.equal(proc.instanceId, remote.instanceId);
  assert.equal(proc.pid, remote.pid);
  assert.equal(proc.controllerEpoch, 1);

  // Emit stdout + stderr + base64 chunk.
  daemon.emitFromRemote("pipe-1", "out-1\n", "stdout", "utf8");
  daemon.emitFromRemote("pipe-1", "warn-1\n", "stderr", "utf8");
  daemon.emitFromRemote("pipe-1", Buffer.from("out-2\n", "utf8").toString("base64"), "stdout", "base64");
  await flush();

  assert.equal(outLines.join(""), "out-1\nout-2\n");
  assert.equal(errLines.join(""), "warn-1\n");
  assert.equal(proc.lastSeq, 3);
  assert.deepEqual(seqTrace, [1, 2, 3]);

  // Detach MUST NOT kill remote process, close remote stdin, or emit exit!
  const savedSeq = proc.lastSeq;
  const savedInstanceId = proc.instanceId;
  proc.detach();
  assert.equal(proc.isDetached, true);
  assert.equal(sawExit, false);
  assert.equal(remote.alive, true);
  assert.equal(remote.stdinClosed, false);
  assert.equal(remote.killedSignals.length, 0);

  // Emit output while detached (sequences 4, 5, 6).
  daemon.emitFromRemote("pipe-1", "detached-4\n", "stdout");
  daemon.emitFromRemote("pipe-1", "detached-err-5\n", "stderr");
  daemon.emitFromRemote("pipe-1", "detached-6\n", "stdout");

  // Reattach with afterSeq = 3 -> receives ONLY 4, 5, 6, zero duplicates, zero \x1bc!
  const reattached = await DaemonPipeProcess.attach(daemon, {
    terminalId: "pipe-1",
    instanceId: savedInstanceId,
    afterSeq: savedSeq,
    takeControl: true,
  });
  assert.equal(reattached.alive, true);
  assert.equal(reattached.process.controllerEpoch, 2);
  assert.equal(reattached.process.truncated, false);

  const reOut: string[] = [];
  const reErr: string[] = [];
  reattached.process.stdout.on("data", (chunk: Buffer) => reOut.push(chunk.toString("utf8")));
  reattached.process.stderr.on("data", (chunk: Buffer) => reErr.push(chunk.toString("utf8")));

  // Live output arriving right after reattach (seq 7).
  daemon.emitFromRemote("pipe-1", "live-7\n", "stdout");
  await flush();

  const combinedStdout = reOut.join("");
  assert.equal(combinedStdout, "detached-4\ndetached-6\nlive-7\n");
  assert.equal(reErr.join(""), "detached-err-5\n");
  assert.equal(combinedStdout.includes("\x1bc"), false, "NEVER inject \\x1bc into pipe streams");
  assert.equal(reattached.process.lastSeq, 7);

  // Kill cleanly terminates remote process.
  let exitCode: number | null = -99;
  reattached.process.on("exit", (code: number | null) => {
    exitCode = code;
  });
  reattached.process.kill("SIGTERM");
  await flush();
  assert.equal(remote.alive, false);
  assert.equal(exitCode, 0);
});

test("DaemonPipeProcess: ring truncation surfaces fail-closed truncated flag, and exited-while-detached drains replay before exit", async () => {
  const daemon = new MockWorkerDaemonClient({ maxRingChunks: 3 });
  const proc = DaemonPipeProcess.spawn(daemon, {
    terminalId: "pipe-trunc",
    file: "codex",
    args: ["app-server"],
    cwd: "/repo",
    env: {},
  });
  await proc.ready;
  daemon.emitFromRemote("pipe-trunc", "line-1\n");
  await flush();
  const instanceId = proc.instanceId;
  proc.detach();

  // Overrun ring buffer (cap=3) while detached and then exit remote process.
  for (let i = 2; i <= 7; i++) {
    daemon.emitFromRemote("pipe-trunc", `line-${i}\n`);
  }
  daemon.exitRemote("pipe-trunc", 0, null);

  let truncatedNotified = false;
  const attached = await DaemonPipeProcess.attach(daemon, {
    terminalId: "pipe-trunc",
    instanceId,
    afterSeq: 1,
    onTruncated: () => {
      truncatedNotified = true;
    },
  });
  assert.equal(attached.alive, false);
  assert.equal(attached.process.truncated, true);
  assert.equal(truncatedNotified, true);

  const order: string[] = [];
  attached.process.stdout.on("data", (c: Buffer) => order.push(`data:${c.toString("utf8").trim()}`));
  attached.process.on("exit", (code: number | null) => order.push(`exit:${code}`));
  await flush();

  assert.equal(order[order.length - 1], "exit:0", "exit must fire AFTER buffered replay chunks drain");
  assert.ok(order.some((o) => o.includes("line-7")), "final replay chunk must not be lost on exit");
});

test("ChatEngine default pipeChats=false preserves 100% direct child_process.spawn behavior", async () => {
  const daemon = new MockWorkerDaemonClient();
  let directSpawnCalls = 0;
  const engine = new ChatEngine({
    // pipeChats omitted -> defaults to false!
    workerDaemon: daemon,
    spawn: () => {
      directSpawnCalls += 1;
      return new LocalFakeChild() as unknown as ChildProcessWithoutNullStreams;
    },
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });

  await engine.start({ terminalId: "direct-1", agent: "claude", cwd: "/repo", sessionId: null });
  await flush();

  assert.equal(directSpawnCalls, 1);
  assert.equal(daemon.spawnCalls, 0);
  const reattach = await engine.reattachPipeSessions();
  assert.deepEqual(reattach, { reattached: [], exited: [], truncated: [], missing: [] });
  engine.stop("direct-1");
});

test("20 consecutive quit/reopen detach+reattach cycles across 3 concurrent pipe-hosted chats: 3/3 continuity, 0 duplicates, 0 lost", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t4-20cycles-"));
  try {
    const pointersPath = path.join(tmpDir, "pipe-pointers.json");
    const ledgerPath = path.join(tmpDir, "approval-ledger.json");

    // Simulate Claude, Codex, and Antigravity/ACP remote processes living inside the C daemon.
    const daemon = new MockWorkerDaemonClient({
      onSpawn: (remote) => {
        remote.onStdinLine = (line, r) => {
          const msg = JSON.parse(line) as Record<string, any>;
          // Claude stream-json handshake + echo
          if (r.terminalId === "chat-claude") {
            if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({
                  type: "control_response",
                  response: { request_id: msg.request_id, subtype: "success", response: { models: [], modes: [] } },
                })}\n`,
              );
            } else if (msg.type === "user") {
              const rawContent = msg.message?.content;
              const text = Array.isArray(rawContent)
                ? String(rawContent[0]?.text ?? "")
                : String(rawContent ?? "");
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({
                  type: "assistant",
                  message: { id: `m-${r.nextSeq}`, content: [{ type: "text", text: `echo:${text}` }] },
                })}\n`,
              );
              daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ type: "result", subtype: "success", session_id: "claude-s1" })}\n`);
            }
          }
          // Codex JSON-RPC handshake + echo
          if (r.terminalId === "chat-codex") {
            if (msg.method === "initialize") {
              daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`);
            } else if (msg.method === "thread/start") {
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "codex-th-1" } } })}\n`,
              );
            } else if (msg.method === "model/list") {
              daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { data: [] } })}\n`);
            } else if (msg.method === "account/rateLimits/read") {
              daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`);
            } else if (msg.method === "turn/start") {
              const text = String(msg.params?.input?.[0]?.text ?? "");
              const itemId = `i-${r.nextSeq}`;
              const turnId = `t-${r.nextSeq}`;
              daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: turnId } } })}\n`);
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({
                  jsonrpc: "2.0",
                  method: "item/started",
                  params: { item: { type: "agentMessage", id: itemId } },
                })}\n`,
              );
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({
                  jsonrpc: "2.0",
                  method: "item/agentMessage/delta",
                  params: { itemId, delta: `echo:${text}` },
                })}\n`,
              );
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: turnId, status: "completed" } } })}\n`,
              );
            }
          }
          // Antigravity ACP handshake + echo
          if (r.terminalId === "chat-agy") {
            if (msg.method === "initialize") {
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })}\n`,
              );
            } else if (msg.method === "session/new") {
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-s1", configOptions: [] } })}\n`,
              );
            } else if (msg.method === "session/prompt") {
              const text = String(msg.params?.prompt?.[0]?.text ?? "");
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({
                  jsonrpc: "2.0",
                  method: "session/update",
                  params: {
                    sessionId: "agy-s1",
                    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `echo:${text}` } },
                  },
                })}\n`,
              );
              daemon.emitFromRemote(
                r.terminalId,
                `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } })}\n`,
              );
            }
          }
        };
      },
    });

    const receivedTexts: Record<string, string[]> = {
      "chat-claude": [],
      "chat-codex": [],
      "chat-agy": [],
    };
    const rawEvents: Record<string, ChatEvent[]> = {
      "chat-claude": [],
      "chat-codex": [],
      "chat-agy": [],
    };

    const makeEngine = () =>
      new ChatEngine({
        pipeChats: true,
        workerDaemon: daemon,
        pipePointers: pipeChatPointerStore(pointersPath),
        approvalLedger: new DurableApprovalLedger({ filePath: ledgerPath }),
        spawn: () => {
          throw new Error("direct spawn must not be called when pipeChats=true");
        },
        prepare: async (req) => ({ command: req.agent === "antigravity" ? "agy" : req.agent, bridgeArgs: [], env: {} }),
        onEvent: (id, event) => {
          rawEvents[id]?.push(event);
          if (event.kind === "text_delta" && event.text) {
            receivedTexts[id]?.push(event.text);
          }
        },
      });

    const emitRemoteMessage = (terminalId: string, token: string) => {
      if (terminalId === "chat-claude") {
        daemon.emitFromRemote(
          terminalId,
          `${JSON.stringify({
            type: "stream_event",
            event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `${token}|` } },
          })}\n`,
        );
      } else if (terminalId === "chat-codex") {
        daemon.emitFromRemote(
          terminalId,
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "item/agentMessage/delta",
            params: { itemId: `it-${token}`, delta: `${token}|` },
          })}\n`,
        );
      } else {
        daemon.emitFromRemote(
          terminalId,
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "agy-s1",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${token}|` } },
            },
          })}\n`,
        );
      }
    };

    let engine = makeEngine();
    await engine.start({ terminalId: "chat-claude", agent: "claude", cwd: "/repo", sessionId: null });
    await engine.start({ terminalId: "chat-codex", agent: "codex", cwd: "/repo", sessionId: null });
    await engine.start({ terminalId: "chat-agy", agent: "antigravity", cwd: "/repo", sessionId: null });
    await flush();

    // Open a Claude mid-turn streaming message BEFORE cycle 1 so cycles 1..20 prove
    // real mid-turn Claude content_block_delta continuity across 20 quit/reopen boundaries!
    daemon.emitFromRemote(
      "chat-claude",
      `${JSON.stringify({ type: "stream_event", event: { type: "message_start", message: { id: "msg-live-1" } } })}\n`,
    );
    daemon.emitFromRemote(
      "chat-claude",
      `${JSON.stringify({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } })}\n`,
    );
    await flush();

    // Record initial daemon instanceIds (must stay identical across all 20 quit/reopen cycles!).
    const initialInstances = {
      "chat-claude": engine.instanceIdOf("chat-claude"),
      "chat-codex": engine.instanceIdOf("chat-codex"),
      "chat-agy": engine.instanceIdOf("chat-agy"),
    };
    assert.ok(initialInstances["chat-claude"]);
    assert.ok(initialInstances["chat-codex"]);
    assert.ok(initialInstances["chat-agy"]);

    const expectedTokens: Record<string, string[]> = {
      "chat-claude": [],
      "chat-codex": [],
      "chat-agy": [],
    };
    const chats = ["chat-claude", "chat-codex", "chat-agy"] as const;

    // Run 20 consecutive quit/reopen detach + detached-output + reattach cycles!
    for (let cycle = 1; cycle <= 20; cycle++) {
      // 1. Live output before quit
      for (const id of chats) {
        const tok = `c${cycle}-pre`;
        expectedTokens[id].push(tok);
        emitRemoteMessage(id, tok);
      }
      await flush();

      // 2. Simulate Electron quit -> detach without killing
      const shutdown = engine.detachForShutdown();
      assert.deepEqual(shutdown, { detached: 3, stopped: 0 }, `cycle ${cycle}: all 3 chats must detach cleanly`);
      for (const id of chats) {
        assert.equal(daemon.remotes.get(id)?.alive, true, `cycle ${cycle}: ${id} must stay alive in daemon`);
      }

      // 3. Emit output while Electron is completely closed!
      for (const id of chats) {
        const tok = `c${cycle}-gap`;
        expectedTokens[id].push(tok);
        emitRemoteMessage(id, tok);
      }

      // 4. Simulate fresh Electron relaunch -> brand-new ChatEngine reads pointers from disk and reattaches!
      engine = makeEngine();
      const reattached = await engine.reattachPipeSessions();
      assert.equal(reattached.reattached.length, 3, `cycle ${cycle}: 3/3 chats must reattach`);
      assert.deepEqual(reattached.exited, []);
      assert.deepEqual(reattached.missing, []);
      assert.deepEqual(reattached.truncated, []);
      await flush();

      // 5. Live output right after reattach
      for (const id of chats) {
        assert.equal(engine.instanceIdOf(id), initialInstances[id], `cycle ${cycle}: ${id} kept same OS process`);
        const tok = `c${cycle}-post`;
        expectedTokens[id].push(tok);
        emitRemoteMessage(id, tok);
      }
      await flush();
    }

    // Verify 0 lost messages, 0 duplicate messages, exact ordering, and 0 \x1bc across all 3 chats!
    for (const id of chats) {
      const joined = receivedTexts[id].join("");
      assert.equal(joined.includes("\x1bc"), false, `${id} must never contain \\x1bc`);
      const actualTokens = joined.split("|").filter(Boolean);
      assert.deepEqual(
        actualTokens,
        expectedTokens[id],
        `${id}: expected all 60 tokens in exact order with 0 duplicates and 0 gaps`,
      );
    }

    // Complete the pre-quit ACP turn (simulating `session/prompt` sent before quit finishing after 20 reattaches!)
    daemon.emitFromRemote(
      "chat-agy",
      `${JSON.stringify({ jsonrpc: "2.0", id: 999, result: { stopReason: "end_turn" } })}\n`,
    );
    await flush();

    // After 20 cycles, sending a brand-new prompt to all 3 chats still works end-to-end!
    assert.equal(engine.send("chat-claude", "final-ping"), true);
    assert.equal(engine.send("chat-codex", "final-ping"), true);
    assert.equal(engine.send("chat-agy", "final-ping"), true);
    await flush();

    for (const id of chats) {
      const reply = engine.lastAssistantReply(id);
      assert.ok(
        reply?.text.includes("echo:final-ping"),
        `${id} must remain interactive after 20 quit/reopen cycles (got: ${JSON.stringify(reply)})`,
      );
    }

    engine.stopAll();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Runtime Leak Audit B2: ChatEngine enforces strict 32 MiB global cap while protecting unsettled asks and live tail", async () => {
  assert.equal(MAX_CHAT_ENGINE_MEMORY_BYTES, 32 * 1024 * 1024);

  // Use a realistic small cap (512 KiB) to test eviction semantics deterministically, plus verify 32 MiB default!
  const CAP = 512 * 1024;
  const children = new Map<string, LocalFakeChild>();
  const engine = new ChatEngine({
    maxTotalMemoryBytes: CAP,
    spawn: (_cmd, _args, opts) => {
      const c = new LocalFakeChild();
      children.set(String(opts.cwd), c);
      return c as unknown as ChildProcessWithoutNullStreams;
    },
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });

  // Start 4 chats: idle-1, idle-2, ask-chat (holds open approval), active-chat.
  for (const id of ["idle-1", "idle-2", "ask-chat", "active-chat"]) {
    await engine.start({ terminalId: id, agent: "claude", cwd: `/repo/${id}`, sessionId: null });
  }
  await flush();

  const emitChunk = (cwd: string, payload: object) => {
    children.get(cwd)!.stdout.write(`${JSON.stringify(payload)}\n`);
  };

  // Seed idle-1 and idle-2 with ~220 KiB each, then end their turns so they become idle.
  const bigStr = "x".repeat(40_000);
  for (const id of ["idle-1", "idle-2"]) {
    for (let i = 0; i < 6; i++) {
      emitChunk(`/repo/${id}`, {
        type: "user",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: `tu-${id}-${i}`, content: bigStr }] },
      });
    }
    emitChunk(`/repo/${id}`, { type: "result", subtype: "success", session_id: `s-${id}` });
  }

  // Put an unsettled approval request on ask-chat.
  emitChunk("/repo/ask-chat", {
    type: "control_request",
    request_id: "req-keep-me",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo important" } },
  });

  // Stream heavy events into active-chat to force global eviction!
  for (let i = 0; i < 12; i++) {
    emitChunk("/repo/active-chat", {
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: `tu-act-${i}`, content: bigStr }] },
    });
  }
  await flush();

  const stats = engine.memoryStats();
  assert.ok(stats.totalBytes <= CAP, `totalBytes (${stats.totalBytes}) must stay <= CAP (${CAP})`);
  assert.ok(stats.evictedEvents > 0, "global cap must have evicted oldest events");

  // Idle chats should have been evicted preferentially while ask-chat kept its unsettled approval!
  assert.equal(engine.openAsks().length, 1);
  assert.equal(engine.openAsks()[0].requestId, "req-keep-me");
  assert.ok(
    engine.snapshot("ask-chat").some((e) => e.kind === "approval_request" && e.requestId === "req-keep-me"),
    "unsettled approval_request must never be evicted from snapshot",
  );
  assert.ok(
    engine.snapshot("active-chat").some((e) => e.kind === "tool_result" && e.toolCallId === "tu-act-11"),
    "live tail of active chat must be preserved",
  );

  // Also test boundChatEvent strips oversized inline base64 previews from user_message!
  const hugePreview = `data:image/png;base64,${"A".repeat(80_000)}`;
  const boundedUser = boundChatEvent({
    kind: "user_message",
    id: "u-1",
    text: "Look at this",
    at: new Date().toISOString(),
    attachments: [{ id: "att-1", name: "shot.png", path: "/tmp/shot.png", kind: "image", preview: hugePreview }],
  });
  assert.equal(boundedUser.attachments?.[0]?.preview, undefined, "oversized inline base64 preview must be stripped");

  // Benchmark 2,000 incremental text_delta merges stay fast and bounded.
  const t0 = performance.now();
  for (let i = 0; i < 2000; i++) {
    emitChunk("/repo/active-chat", {
      type: "stream_event",
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ab" } },
    });
  }
  await flush();
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 2000, `2,000 delta merges should be fast (took ${elapsed.toFixed(1)}ms)`);
  assert.ok(engine.totalMemoryBytes() <= CAP);

  engine.stopAll();
});

test("Runtime Leak Audit B6: ChatAttachments bounds metadata, writes previews to bounded disk cache, retains 0 base64 in RAM", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t4-att-"));
  try {
    const samplePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]);
    const previewBytes = Buffer.from("fake-png-preview-payload-bytes");
    const previewDataUrl = `data:image/png;base64,${previewBytes.toString("base64")}`;

    const store = new ChatAttachments({
      dir: tmpDir,
      maxHeld: 10,
      maxDiskPreviews: 10,
      usePreviewUrl: true,
      preview: async () => previewDataUrl,
    });

    assert.equal(MAX_HELD_ATTACHMENTS, 200);
    assert.equal(MAX_DISK_PREVIEWS, 200);

    let firstId = "";
    let lastId = "";
    for (let i = 0; i < 20; i++) {
      const info = await store.addImage(`img-${i}.png`, samplePng);
      if (i === 0) firstId = info.id;
      lastId = info.id;
      assert.equal(info.preview, `tc-attachment://chat/${encodeURIComponent(info.id)}/preview`);
    }

    const st = store.stats();
    assert.equal(st.heldCount, 10, "held metadata capped at maxHeld");
    assert.ok(st.diskPreviewCount <= 10, `disk preview files (${st.diskPreviewCount}) capped at maxDiskPreviews`);
    assert.equal(st.retainedPreviewBytes, 0, "zero base64 preview bytes retained in RAM");
    assert.equal(store.get(firstId), null, "LRU evicted oldest entry");

    // Disk preview exists with 0o600 permissions and reads back identically!
    const pPath = store.previewPath(lastId);
    assert.ok(pPath && fs.existsSync(pPath));
    assert.equal(fs.statSync(pPath!).mode & 0o777, 0o600);
    const readBack = store.readPreview(lastId);
    assert.ok(readBack);
    assert.equal(readBack!.mime, "image/png");
    assert.deepEqual(readBack!.data, previewBytes);

    // resolve() returns tc-attachment URL, never inline base64!
    const resolved = store.resolve([lastId]);
    assert.equal(resolved[0].preview, `tc-attachment://chat/${encodeURIComponent(lastId)}/preview`);

    // B2 Regression: Path traversal id rejected in restore / previewPath / readPreview!
    const realFile = path.join(tmpDir, "real.png");
    fs.writeFileSync(realFile, samplePng);
    store.restore({
      id: "../../evil",
      name: "evil.png",
      path: realFile,
      kind: "image",
      preview: previewDataUrl,
    });
    assert.equal(store.get("../../evil"), null);
    assert.equal(store.previewPath("../../evil"), null);
    assert.equal(store.readPreview("../../evil"), null);
    assert.equal(fs.existsSync(path.resolve(tmpDir, ".previews", "../../evil.png")), false);

    // B2 Regression: Symlink planted at preview file rejected in BOTH previewPath() and readPreview()!
    const outsideSecret = path.join(tmpDir, "outside-secret.txt");
    fs.writeFileSync(outsideSecret, "TOP-SECRET-KEY");
    fs.unlinkSync(pPath!);
    fs.symlinkSync(outsideSecret, pPath!);
    assert.equal(store.previewPath(lastId), null, "symlinked preview must be rejected by previewPath()");
    assert.equal(store.readPreview(lastId), null, "symlinked preview must be rejected by readPreview()");

    // B2 Regression: release() unlinks disk preview of a valid held attachment!
    const fresh = await store.addImage("release-me.png", samplePng);
    const freshPreviewPath = store.previewPath(fresh.id)!;
    assert.ok(fs.existsSync(freshPreviewPath));
    assert.equal(store.release(fresh.id), true);
    assert.equal(fs.existsSync(freshPreviewPath), false, "release() must unlink unused disk preview");

    // B2 Regression: prune() evicts orphaned previews while skipping currently-held previews!
    const keep = await store.addImage("keep-me.png", samplePng);
    const keepPreviewPath = store.previewPath(keep.id)!;
    const orphanPath = path.join(tmpDir, ".previews", "orphan-old.png");
    fs.writeFileSync(orphanPath, previewBytes, { mode: 0o600 });
    const oldTime = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(orphanPath, oldTime, oldTime);
    fs.utimesSync(keepPreviewPath, oldTime, oldTime);
    store.prune();
    assert.equal(fs.existsSync(orphanPath), false, "stale orphan preview must be pruned");
    assert.equal(fs.existsSync(keepPreviewPath), true, "currently-held preview must NOT be deleted by prune()");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("DisposableWindowTrayController: gated behind disposableWindow=false by default, manages Tray menu & window disposal when enabled", () => {
  // Flag resolution defaults strictly to false.
  assert.equal(resolveDisposableWindowFlag(), false);
  assert.equal(resolveDisposableWindowFlag({ config: { disposableWindow: true } }), true);
  assert.equal(
    resolveDisposableWindowFlag({ config: { disposableWindow: true }, env: { FEYNEST_FW_DISPOSABLE_WINDOW: "0" } }),
    false,
  );
  assert.equal(
    resolveDisposableWindowFlag({ config: { disposableWindow: false }, env: { FEYNEST_FW_DISPOSABLE_WINDOW: "true" } }),
    true,
  );

  // Disabled controller is a strict no-op.
  let trayCreated = false;
  const disabled = new DisposableWindowTrayController({
    enabled: false,
    createTray: () => {
      trayCreated = true;
      return null;
    },
    onShowWindow: () => {},
    onQuitKeepAgents: () => {},
    onQuitStopAllAgents: () => {},
  });
  assert.equal(disabled.start(), false);
  assert.equal(trayCreated, false);
  assert.equal(disabled.shouldHideInsteadOfQuit(), false);
  let prevented = false;
  let winDestroyed = false;
  const fakeWin: DisposableWindowLike = {
    isDestroyed: () => winDestroyed,
    destroy: () => {
      winDestroyed = true;
    },
  };
  assert.equal(disabled.handleWindowClose({ preventDefault: () => { prevented = true; } }, fakeWin), false);
  assert.equal(prevented, false);
  assert.equal(winDestroyed, false);
  assert.equal(disabled.handleWindowAllClosed(), false);

  // Enabled controller: full tray + window-dispose + menu + quit lifecycle.
  let tooltip = "";
  let title = "";
  let menu: readonly TrayMenuItemSpec[] = [];
  let clickCb: (() => void) | null = null;
  let trayDestroyed = false;
  const mockTray: TrayHandle = {
    setToolTip: (t) => {
      tooltip = t;
    },
    setTitle: (t) => {
      title = t;
    },
    setContextMenu: (items) => {
      menu = items;
    },
    onClick: (cb) => {
      clickCb = cb;
    },
    destroy: () => {
      trayDestroyed = true;
    },
  };

  let showCount = 0;
  let openApprovalsCount = 0;
  let disposedCount = 0;
  let quitKeepCount = 0;
  let quitStopCount = 0;

  const ctrl = new DisposableWindowTrayController({
    enabled: true,
    platform: "darwin",
    createTray: () => mockTray,
    onShowWindow: () => {
      showCount += 1;
    },
    onOpenPendingApprovals: () => {
      openApprovalsCount += 1;
    },
    onWindowDisposed: () => {
      disposedCount += 1;
    },
    onQuitKeepAgents: () => {
      quitKeepCount += 1;
    },
    onQuitStopAllAgents: () => {
      quitStopCount += 1;
    },
  });

  assert.equal(ctrl.start(), true);
  assert.equal(tooltip, "Feynest");
  assert.equal(title, "");
  assert.deepEqual(
    menu.map((m) => m.label ?? "---"),
    [
      "Show Feynest",
      "Pending Approvals (0)",
      "Active Agents (0)",
      "---",
      "Quit & Keep Agents Running",
      "Quit & Stop All Agents",
    ],
  );
  assert.equal(menu.find((m) => m.id === "pending-approvals")?.enabled, false);

  // Closing window disposes BrowserWindow (freeing renderer+GPU) while keeping app alive!
  let closePrevented = false;
  assert.equal(
    ctrl.handleWindowClose({ preventDefault: () => { closePrevented = true; } }, fakeWin),
    true,
  );
  assert.equal(closePrevented, true);
  assert.equal(winDestroyed, true);
  assert.equal(disposedCount, 1);
  assert.equal(ctrl.getStatus().windowOpen, false);
  assert.equal(ctrl.handleWindowAllClosed(), true, "app must stay alive in menu-bar mode");

  // Pending approvals + active agents update tooltip, macOS badge title, and menu items.
  ctrl.updateStatus({ pendingApprovals: 2, activeAgents: 3 });
  assert.equal(tooltip, "Feynest — 2 pending approvals, 3 active agents");
  assert.equal(title, "2");
  const pendingItem = menu.find((m) => m.id === "pending-approvals")!;
  assert.equal(pendingItem.label, "Pending Approvals (2)");
  assert.equal(pendingItem.enabled, true);
  assert.equal(menu.find((m) => m.id === "active-agents")?.label, "Active Agents (3)");

  // Clicking Pending Approvals & Tray icon invokes recreation hooks & tracks target.
  pendingItem.click?.();
  assert.equal(openApprovalsCount, 1);
  clickCb?.();
  assert.equal(showCount, 1);

  ctrl.openWindowForTarget({ kind: "terminal", terminalId: "term-9" });
  assert.equal(showCount, 2);
  assert.deepEqual(ctrl.consumePendingTarget(), { kind: "terminal", terminalId: "term-9" });
  assert.equal(ctrl.consumePendingTarget(), null);

  // Quit & Keep Agents Running tears down tray and invokes keep-agents callback.
  menu.find((m) => m.id === "quit-keep-agents")?.click?.();
  assert.equal(ctrl.isQuitting(), true);
  assert.equal(ctrl.getQuitMode(), "keep_agents");
  assert.equal(trayDestroyed, true);
  assert.equal(quitKeepCount, 1);
  assert.equal(quitStopCount, 0);
  assert.equal(ctrl.shouldHideInsteadOfQuit(), false);

  // B8 & Quick Hardening Regression: beginQuit(), pendingTarget hygiene when window open, NaN count safety!
  let b8TrayDestroyed = false;
  let b8QuitKeep = 0;
  let b8Tooltip = "";
  let b8Menu: readonly TrayMenuItemSpec[] = [];
  const ctrl2 = new DisposableWindowTrayController({
    enabled: true,
    platform: "darwin",
    createTray: () => ({
      setToolTip: (t) => { b8Tooltip = t; },
      setTitle: () => {},
      setContextMenu: (items) => { b8Menu = items; },
      onClick: () => {},
      destroy: () => { b8TrayDestroyed = true; },
    }),
    onShowWindow: () => {},
    onQuitKeepAgents: () => { b8QuitKeep += 1; },
    onQuitStopAllAgents: () => {},
  });
  ctrl2.start();
  // NaN / Infinity counts must never render into tooltip or menu!
  ctrl2.updateStatus({ pendingApprovals: Number.NaN, activeAgents: Number.POSITIVE_INFINITY });
  assert.equal(b8Tooltip, "Feynest");
  assert.equal(b8Menu.find((m) => m.id === "pending-approvals")?.label, "Pending Approvals (0)");
  // Calling openWindowForTarget while windowOpen=true must NOT queue stale pendingTarget.
  ctrl2.openWindowForTarget({ kind: "terminal", terminalId: "open-now" });
  assert.equal(ctrl2.consumePendingTarget(), null);
  // Closing window then queueing a target, then clicking Show Feynest without target clears pendingTarget.
  ctrl2.updateStatus({ windowOpen: false });
  ctrl2.openWindowForTarget({ kind: "terminal", terminalId: "closed-target" });
  ctrl2.openWindowForTarget();
  assert.equal(ctrl2.consumePendingTarget(), null);
  // beginQuit() marks quitting + disposes tray WITHOUT re-invoking onQuitKeepAgents (Cmd+Q / before-quit safe).
  ctrl2.beginQuit("keep_agents");
  assert.equal(ctrl2.isQuitting(), true);
  assert.equal(ctrl2.getQuitMode(), "keep_agents");
  assert.equal(b8TrayDestroyed, true);
  assert.equal(b8QuitKeep, 0);
  assert.equal(ctrl2.shouldHideInsteadOfQuit(), false);
});

test("B3 Regression: DaemonPipeProcess fires onReady BEFORE replay chunks so replayed asks bind daemon instanceId", async () => {
  const daemon = new MockWorkerDaemonClient();
  // Pre-seed a live remote Claude process that already has an approval_request in its ring!
  const seeded = await daemon.spawnPipeSession({
    terminalId: "preseeded-1",
    file: "claude",
    args: ["-p"],
    cwd: "/repo",
    env: {},
  });
  const realInstanceId = seeded.instanceId;
  seeded.detach();
  daemon.emitFromRemote(
    "preseeded-1",
    `${JSON.stringify({
      type: "control_request",
      request_id: "req-early-replay",
      request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo replayed" } },
    })}\n`,
  );

  const engine = new ChatEngine({
    pipeChats: true,
    workerDaemon: daemon,
    spawn: () => {
      throw new Error("must use daemon pipe");
    },
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });

  await engine.start({ terminalId: "preseeded-1", agent: "claude", cwd: "/repo", sessionId: null });
  await flush();

  const asks = engine.openAsks();
  assert.equal(asks.length, 1);
  assert.equal(asks[0].instanceId, realInstanceId, "replayed ask must carry daemon instanceId, not temp UUID");
  assert.equal(asks[0].askId, `${realInstanceId}:req-early-replay`);
  const settled = engine.answerVerified({
    terminalId: "preseeded-1",
    askId: asks[0].askId,
    decision: "allow_once",
    actionHash: asks[0].actionHash,
  });
  assert.equal(settled.ok, true);
  engine.stop("preseeded-1");
});

test("B4 Regression: pre-quit pending approvals survive detachForShutdown -> reattachPipeSessions -> answerVerified across Claude, Codex & ACP, with concurrency/transient/truncation safety", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t4-b4-"));
  try {
    const pointersPath = path.join(tmpDir, "pointers.json");
    const ledgerPath = path.join(tmpDir, "ledger.json");
    const daemon = new MockWorkerDaemonClient({
      onSpawn: (remote) => {
        remote.onStdinLine = (line, r) => {
          const msg = JSON.parse(line) as Record<string, any>;
          if (r.terminalId === "b4-codex") {
            if (msg.method === "initialize") daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`);
            if (msg.method === "thread/start") daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "th-b4" } } })}\n`);
            if (msg.method === "model/list") daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { data: [] } })}\n`);
            if (msg.method === "account/rateLimits/read") daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`);
          }
          if (r.terminalId === "b4-acp") {
            if (msg.method === "initialize") daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })}\n`);
            if (msg.method === "session/new") daemon.emitFromRemote(r.terminalId, `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-b4", configOptions: [] } })}\n`);
          }
        };
      },
    });

    const renotified: string[] = [];
    const makeEngine = (client: DaemonPipeClient = daemon) =>
      new ChatEngine({
        pipeChats: true,
        workerDaemon: client,
        pipePointers: pipeChatPointerStore(pointersPath),
        approvalLedger: new DurableApprovalLedger({ filePath: ledgerPath }),
        isWindowOpen: () => false,
        onPendingApproval: (info) => renotified.push(info.askId),
        spawn: () => {
          throw new Error("must use daemon pipe");
        },
        prepare: async (req) => ({ command: req.agent === "antigravity" ? "agy" : req.agent, bridgeArgs: [], env: {} }),
        onEvent: () => {},
      });

    const engine1 = makeEngine();
    await engine1.start({ terminalId: "b4-claude", agent: "claude", cwd: "/repo", sessionId: null });
    await engine1.start({ terminalId: "b4-codex", agent: "codex", cwd: "/repo", sessionId: null });
    await engine1.start({ terminalId: "b4-acp", agent: "antigravity", cwd: "/repo", sessionId: null });
    await flush();

    // Emit pending approvals BEFORE detachForShutdown (so they are at seq <= lastSeq and NOT replayed on attach)!
    daemon.emitFromRemote(
      "b4-claude",
      `${JSON.stringify({
        type: "control_request",
        request_id: "cl-pre-50",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo claude-pre" } },
      })}\n`,
    );
    daemon.emitFromRemote(
      "b4-codex",
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 77,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cx-pre", command: "echo codex-pre" },
      })}\n`,
    );
    daemon.emitFromRemote(
      "b4-acp",
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 88,
        method: "session/request_permission",
        params: {
          sessionId: "acp-b4",
          toolCall: { toolCallId: "t-acp-pre", name: "run_command", kind: "execute", rawInput: { command: "echo acp-pre" } },
          options: [{ optionId: "allow-once-opt", kind: "allow_once" }, { optionId: "deny-opt", kind: "reject_once" }],
        },
      })}\n`,
    );
    await flush();

    const asksBeforeQuit = engine1.openAsks();
    assert.equal(asksBeforeQuit.length, 3);
    const byTerm = Object.fromEntries(asksBeforeQuit.map((a) => [a.terminalId, a]));

    // Quit & detach!
    assert.deepEqual(engine1.detachForShutdown(), { detached: 3, stopped: 0 });

    // Transient daemon error during reattach MUST NOT delete pointers or cancel pending asks!
    const flakyDaemon: DaemonPipeClient = {
      spawnPipeSession: (opts) => daemon.spawnPipeSession(opts),
      attachPipeSession: async () => {
        throw new Error("ECONNRESET transient socket drop");
      },
    };
    const flakyEngine = makeEngine(flakyDaemon);
    const flakyRes = await flakyEngine.reattachPipeSessions();
    assert.equal(flakyRes.missing.length, 3);
    assert.equal(flakyEngine.getApprovalLedger().listPending().length, 3, "transient attach error must NOT cancel pending asks");
    assert.equal(pipeChatPointerStore(pointersPath).list().length, 3, "transient attach error must NOT delete pointers");

    // Reattach with real daemon (concurrent double call must only attach each terminal ONCE!).
    renotified.length = 0;
    const attachBefore = daemon.attachCalls;
    const engine2 = makeEngine();
    const [r1, r2] = await Promise.all([engine2.reattachPipeSessions(), engine2.reattachPipeSessions()]);
    assert.equal(r1.reattached.length + r2.reattached.length, 3);
    assert.equal(daemon.attachCalls - attachBefore, 3, "concurrent reattachPipeSessions must never double-attach");

    // All 3 pre-quit pending approvals MUST be hydrated in openAsks() and re-notified!
    const asksAfterReattach = engine2.openAsks();
    assert.equal(asksAfterReattach.length, 3);
    assert.equal(renotified.length, 3);

    // Answer all 3 with original askId + actionHash and verify live daemon stdin receives valid replies!
    for (const term of ["b4-claude", "b4-codex", "b4-acp"] as const) {
      const orig = byTerm[term];
      const remote = daemon.remotes.get(term)!;
      const beforeLines = remote.stdinLines.length;
      const res = engine2.answerVerified({
        terminalId: term,
        askId: orig.askId,
        decision: "allow_once",
        actionHash: orig.actionHash,
        source: "desktop",
      });
      assert.equal(res.ok, true, `${term} pre-quit approval must settle cleanly after reattach`);
      await flush();
      assert.equal(remote.stdinLines.length, beforeLines + 1, `${term} daemon stdin must receive JSON-RPC reply`);
    }
    assert.equal(engine2.openAsks().length, 0);
    engine2.stopAll();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("B8 Regression: accurate JSON delta byte accounting with escaped chars & DaemonPipeProcess drains both stdout and stderr before exit", async () => {
  // 1. Escaped-char JSON delta byte accounting does not undercount.
  const child = new LocalFakeChild();
  const engine = new ChatEngine({
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });
  await engine.start({ terminalId: "esc-1", agent: "claude", cwd: "/repo", sessionId: null });
  await flush();
  child.stdout.write(`${JSON.stringify({ type: "stream_event", event: { type: "message_start", message: { id: "m1" } } })}\n`);
  child.stdout.write(`${JSON.stringify({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } })}\n`);
  for (let i = 0; i < 50; i++) {
    child.stdout.write(
      `${JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: '"\n\\' } } })}\n`,
    );
  }
  await flush();
  const actualJsonBytes = engine
    .snapshot("esc-1")
    .reduce((n, ev) => n + Buffer.byteLength(JSON.stringify(ev), "utf8") + 1, 0);
  assert.ok(
    engine.totalMemoryBytes() >= actualJsonBytes - 8,
    `tracked bytes (${engine.totalMemoryBytes()}) must match actual JSON size (${actualJsonBytes})`,
  );
  engine.stop("esc-1");

  // 2. Exited-while-detached pipe session drains BOTH stdout AND stderr before emitting exit.
  const daemon = new MockWorkerDaemonClient();
  const proc = DaemonPipeProcess.spawn(daemon, {
    terminalId: "both-streams",
    file: "claude",
    args: [],
    cwd: "/repo",
    env: {},
  });
  await proc.ready;
  const inst = proc.instanceId;
  proc.detach();
  daemon.emitFromRemote("both-streams", "final-out\n", "stdout");
  daemon.emitFromRemote("both-streams", "final-err\n", "stderr");
  daemon.exitRemote("both-streams", 1, null);

  const attached = await DaemonPipeProcess.attach(daemon, {
    terminalId: "both-streams",
    instanceId: inst,
    afterSeq: 0,
  });
  const events: string[] = [];
  attached.process.stdout.on("data", (c: Buffer) => events.push(`out:${c.toString("utf8").trim()}`));
  attached.process.stderr.on("data", (c: Buffer) => events.push(`err:${c.toString("utf8").trim()}`));
  attached.process.on("exit", (code: number | null) => events.push(`exit:${code}`));
  await flush();
  assert.equal(events[events.length - 1], "exit:1");
  assert.ok(events.includes("out:final-out"));
  assert.ok(events.includes("err:final-err"));
});
