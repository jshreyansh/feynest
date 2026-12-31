import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { TestContext } from "node:test";
import { AgentActivityTracker } from "../electron/agent-activity";
import { ApiServer } from "../electron/api-server";
import { ChatEngine, type ChatEngineDeps } from "../electron/manager-chat/chat-engine";
import { NodeEventLog } from "../electron/node-events";
import { resolveSessionFile } from "../electron/session-watcher";
import { TelemetryService } from "../electron/telemetry-service";

/**
 * Feynest's own telemetry, activity tracker, chat engine, node events and
 * wires, joined as main.ts joins them. Only the processes are stand-ins:
 * what an agent prints is the test's to feed. Earlier tests handed the wires
 * snapshots of their own, without the status real telemetry gives a chat,
 * which is how a question to a chat could be dropped as its turn started.
 */

export class FakeAgent extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: Array<Record<string, any>> = [];
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) this.written.push(JSON.parse(line));
      done();
    },
  });
  kill() {
    this.emit("exit", null);
    return true;
  }
  print(line: object) {
    this.stdout.write(`${JSON.stringify(line)}\n`);
  }
  /** Claude's messages from a person, without the control traffic. */
  heard(): string[] {
    return this.written.filter((m) => m.type === "user").map((m) => JSON.stringify(m.message.content));
  }
}

export const claude = {
  init: { type: "system", subtype: "init", session_id: "s-1" },
  says: (text: string) => ({ type: "assistant", message: { id: `m-${text}`, content: [{ type: "text", text }] }, session_id: "s-1" }),
  done: { type: "result", subtype: "success", session_id: "s-1" },
  failed: (error: string) => ({ type: "result", subtype: "success", is_error: true, result: error, session_id: "s-1" }),
  asks: { type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git push" } } },
};

export const settle = async (ms = 5) => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, ms));
};

export function rig(t: TestContext, options: { windowMs?: number; engine?: Partial<ChatEngineDeps> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "activity-"));
  // Where agents keep their sessions: an answer is read from there.
  const home = process.env.HOME;
  process.env.HOME = dir;
  const events = new NodeEventLog();
  const agents: FakeAgent[] = [];
  /** What ends up under a terminal's process, as `ps` would list it. */
  const processes: { list: string[] } = { list: [] };
  const answers: Array<{ id: string; text: string }> = [];
  let api: ApiServer | null = null;

  const telemetry = new TelemetryService({
    processPollIntervalMs: 0,
    readProcesses: async () => ({
      descendantProcesses: processes.list.map((command, i) => ({ pid: 100 + i, command, cliType: null })),
      foregroundTool: null,
    }) as never,
    onSnapshotChanged: (id, snapshot) => {
      events.observeSnapshot(id, snapshot);
      api?.onTerminalSnapshot(id, snapshot);
    },
  });
  const tracker: AgentActivityTracker = new AgentActivityTracker({
    telemetry,
    chat: { running: (id) => engine.isRunning(id), jobs: (id) => engine.jobs(id) },
    windowMs: options.windowMs ?? 60_000,
  });
  const engine: ChatEngine = new ChatEngine({
    spawn: () => {
      const agent = new FakeAgent();
      agents.push(agent);
      return agent as unknown as ChildProcessWithoutNullStreams;
    },
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: (id, event) => {
      if (event.kind === "session" && event.sessionId) telemetry.recordSessionAttached({ terminalId: id, provider: "claude", sessionId: event.sessionId, confidence: "strong" });
    },
    onTurn: (id, turn) => tracker.chatTurn(id, turn),
    onRuntime: (id, live) => tracker.chatRuntime(id, live),
    retryDelay: () => 5,
    ...options.engine,
  });

  const nodes = new Map<string, { kind: "terminal"; id: string; ptyId: number | null; terminalType: string; worktreePath: string; startedBy: string }>();
  const closed: string[] = [];
  api = new ApiServer({
    getWindow: () => null,
    wireStatePath: path.join(dir, "wire-state.json"),
    telemetryService: telemetry,
    tasks: { spokenTo: () => {}, mailDelivered: () => {} },
    recordAgentPrompt: () => {},
    chat: {
      running: (id: string) => engine.isRunning(id),
      send: (id: string, text: string) => engine.send(id, text),
      steers: () => false,
      waitingToRetry: (id: string) => engine.waitingToRetry(id),
    },
    activity: tracker,
  } as unknown as ConstructorParameters<typeof ApiServer>[0]);
  const inner = api as unknown as {
    windowReady: boolean;
    wireAsks: { deps: { answer: (ask: { id: string }, text: string) => Promise<void>; wait: () => Promise<void> }; register: (ask: object) => void; active: Map<string, { id: string }> };
    execRenderer: (script: string) => Promise<unknown>;
    requireOpenWorkdesk: () => Promise<void>;
    taskTerminal: (id: string) => Promise<{ id: string; name: string; workdesk: string; manager: boolean; here: boolean }>;
    closeNodeFor: (terminalId: string, body: object) => Promise<unknown>;
    workspaceNodeState: (kind: string, id: string) => Promise<{ busy: string; background_jobs?: unknown[] }>;
  };
  inner.windowReady = true;
  inner.requireOpenWorkdesk = async () => {};
  inner.taskTerminal = async (id: string) => ({ id, name: id, workdesk: "d", manager: id === "mgr", here: true });
  inner.wireAsks.deps.wait = async () => {};
  inner.wireAsks.deps.answer = async (ask, text) => {
    answers.push({ id: ask.id, text });
  };
  // The window, which holds the tiles.
  inner.execRenderer = async (script) => {
    if (script.includes("isWorkspaceManager")) return true;
    if (script.includes("getActiveCanvasId")) return "d";
    if (script.includes(".closeNode(")) {
      const closing = JSON.parse(/closeNode\((.*)\)$/.exec(script)![1]) as { id: string };
      closed.push(closing.id);
      return { ok: true };
    }
    if (script.includes("getNodeState")) {
      const targetId = /getNodeState\("[^"]+",\s*"([^"]+)"/.exec(script)?.[1] ?? "";
      return { type: nodes.get(targetId)?.terminalType };
    }
    const targetId = /findPromptTarget\("([^"]+)"/.exec(script)?.[1] ?? /"([^"]+)"\)$/.exec(script)?.[1] ?? "";
    return nodes.get(targetId) ?? null;
  };

  const id = "agent";
  let ptyId = 0;
  let lastPty = 0;
  const setNode = () => nodes.set(id, { kind: "terminal", id, ptyId: ptyId || null, terminalType: "claude", worktreePath: dir, startedBy: "terminal:mgr" });

  t.after(() => {
    tracker.dispose();
    engine.stopAll("restart");
    api?.stop?.();
    process.env.HOME = home;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return {
    id, dir, telemetry, tracker, engine, events, agents, processes, answers, closed, api, nodes,
    asks: inner.wireAsks,
    agent: () => agents.at(-1)!,
    /** Claude says it, and writes it to its session as it does. */
    says(text: string) {
      const file = resolveSessionFile("s-1", "claude", dir)!;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify({ type: "user", message: { role: "user", content: "Which?" } })}\n${JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" } })}\n`);
      agents.at(-1)!.print(claude.says(text));
      agents.at(-1)!.print(claude.done);
    },
    kinds: () => events.since().events.filter((e) => e.node === `terminal:${id}`).map((e) => (e.detail ? `${e.kind}:${e.detail}` : e.kind)),
    /** As the `chat:start` handler does it. */
    async startChat() {
      if (!telemetry.getTerminalSnapshot(id)) telemetry.registerTerminal({ terminalId: id, worktreePath: dir, provider: "claude", moving: true });
      tracker.chatStarting(id);
      try {
        await engine.start({ terminalId: id, agent: "claude", cwd: dir, sessionId: null });
      } finally {
        tracker.chatStartSettled(id);
      }
      ptyId = 0;
      setNode();
      agents.at(-1)!.print(claude.init);
      await settle();
    },
    /** As the `terminal:create` handler does it. */
    startTerminal() {
      if (!telemetry.getTerminalSnapshot(id)) telemetry.registerTerminal({ terminalId: id, worktreePath: dir, provider: "claude" });
      ptyId = ++lastPty;
      telemetry.recordPtyCreated({ terminalId: id, ptyId, shellPid: 4_000_000 + ptyId });
      tracker.ptyCreated(id);
      setNode();
      return ptyId;
    },
    hook: (hook_event_name: string, fields: object = {}) => telemetry.recordHookEvent(id, { hook_event_name, session_id: "s-1", ...fields }),
    ask(askId: string, pty: number | null = null) {
      inner.wireAsks.register({ id: askId, askerId: "asker", askerTitle: "Asker", targetId: id, targetTitle: "Agent", question: "Which?", cwd: dir, at: Date.now() });
      return api!.deliverAlongWire({ terminalId: id, ptyId: pty, terminalType: "claude", worktreePath: dir, text: "Which?", from: "terminal:asker", askId });
    },
    tell: (text: string, pty: number | null = null) =>
      api!.deliverAlongWire({ terminalId: id, ptyId: pty, terminalType: "claude", worktreePath: dir, text, from: "terminal:asker" }),
    waiting: () => api!.wireMailbox.waiting(id).map((m) => m.text),
    /** The get_node_state and close_node tools. */
    nodeState: () => inner.workspaceNodeState("terminal", id),
    close: (force?: boolean) => inner.closeNodeFor("mgr", { kind: "terminal", id, ...(force ? { force } : {}) }),
  };
}
