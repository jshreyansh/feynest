import { randomUUID } from "node:crypto";
import type { ChatAttachment, ChatEvent, ChatSettings } from "../../shared/chat-events";
import { acpUsage } from "../../shared/chat-usage";
import {
  ACP_PLAN_PREFIX,
  acpCapabilities,
  acpConfigChanges,
  acpPermissionOutcome,
  acpPrompt,
  acpStopOutcome,
  acpTurnEnded,
  createAcpStreamState,
  parseAcpPermission,
  parseAcpUpdate,
} from "../../shared/chat-stream-acp";
import type { ChatDriver, DriverOptions } from "./drivers";

/**
 * Antigravity (`agy acp`) in chat mode (T-91): the Agent Client Protocol, as
 * OpenCode's chat speaks it, so the same parser (shared/chat-stream-acp.ts)
 * reads its stream. Verified against agy 1.5.25:
 *
 * - initialize offers loadSession; session/new returns the config options
 *   `model`, `thought_level` and `mode` (default, accept-edits, auto, plan),
 *   and session/load replays the conversation as it opens it.
 * - The session id is agy's conversation id, the one its terminal resumes
 *   with `--conversation`, so tile and chat carry on one conversation. The
 *   adapter's `--log-file` works after `acp` too, so the terminal's log
 *   names the conversation the chat was in.
 * - agy runs its commands itself (it never asks for terminal/*), asks before
 *   a tool with session/request_permission (allow_once / reject_once), and
 *   says a changed option with `config_option_update`.
 * - Its tools' input keys are its own (`CommandLine`, `Path`, `Content`); the
 *   names the cards read are added beside them.
 *
 * Feynest's tools come from agy's own MCP config, as for its terminal (the
 * adapter's entry, told the terminal by its environment), so the session is
 * opened with no MCP servers of its own.
 */
export function startAntigravityDriver(options: DriverOptions): ChatDriver {
  const state = createAcpStreamState();
  let nextId = 0;
  let exited = false;
  let stopping = false;
  let ready = false;
  let running = false;
  /** While a session loads, its replay is collected here rather than shown. */
  let replay: ChatEvent[] | null = null;
  let configOptions: unknown = null;
  const knownEfforts = new Map<string, string[]>();
  let settings: ChatSettings = { model: null, effort: null, mode: null };
  let chosen: Partial<ChatSettings> = {};
  let beforePlan: string | null = null;
  let planSeq = 0;
  let implementTimer: ReturnType<typeof setTimeout> | null = null;
  const queued: Array<{ text: string; attachments: readonly ChatAttachment[] }> = [];
  type Reply = { result?: unknown; error?: { code?: number; message?: string } };
  const pending = new Map<number, (reply: Reply) => void>();
  let stderr = "";

  const child = options.spawn(options.command, ["acp", ...options.bridgeArgs], { cwd: options.cwd, env: options.env });

  const writeMessage = (message: Record<string, unknown>) => {
    if (!exited && child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const request = (method: string, params: unknown): Promise<Reply> =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      writeMessage({ id, method, params });
    });

  const emitAll = (events: ChatEvent[]) => {
    if (replay) {
      replay.push(...events);
      return;
    }
    for (const event of events) options.emit(event);
  };
  const fail = (message: string) => options.emit({ kind: "turn_ended", outcome: "error", error: message });

  const announce = () => {
    const caps = acpCapabilities(configOptions, knownEfforts);
    options.emit({ kind: "capabilities", models: caps.models, modes: caps.modes });
    settings = caps.settings;
    options.emit({ kind: "settings", settings });
  };

  const applyChosen = async (change: Partial<ChatSettings>) => {
    if (change.mode === "plan" && settings.mode !== "plan") beforePlan = settings.mode;
    for (const key of ["model", "effort", "mode"] as const) {
      if (change[key] === undefined) continue;
      for (const { configId, value } of acpConfigChanges(configOptions, { [key]: change[key] })) {
        const set = await request("session/set_config_option", { sessionId: state.sessionId, configId, value });
        if (set.error) {
          fail(set.error.message ?? `Antigravity didn't change its ${configId}.`);
          continue;
        }
        const next = (set.result as { configOptions?: unknown } | undefined)?.configOptions;
        if (next) configOptions = next;
      }
    }
    announce();
  };

  const implementPlan = async () => {
    if (implementTimer) clearTimeout(implementTimer);
    implementTimer = null;
    if (settings.mode === "plan") await applyChosen({ mode: beforePlan && beforePlan !== "plan" ? beforePlan : "default" });
    const text = "Implement the plan.";
    options.emit({ kind: "user_message", id: randomUUID(), text, at: new Date().toISOString() });
    send(text, []);
  };

  const prompt = async (text: string, attachments: readonly ChatAttachment[]) => {
    running = true;
    state.lastReply = "";
    const planning = settings.mode === "plan" && text !== "/compact";
    const done = await request("session/prompt", { sessionId: state.sessionId, prompt: acpPrompt(text, attachments) });
    const usage = acpUsage(`${state.sessionId}:${randomUUID()}`, (done.result as { usage?: unknown } | undefined)?.usage);
    if (usage) options.emit({ kind: "usage", usage });
    const stop = done.error
      ? { outcome: "error" as const, error: done.error.message ?? "Antigravity couldn't run the turn." }
      : acpStopOutcome((done.result as { stopReason?: unknown } | undefined)?.stopReason);
    emitAll(acpTurnEnded(state, stop.outcome, stop.error));
    // A turn in Plan that ends with a reply is a plan, offered to start on as the other agents' are.
    if (planning && stop.outcome === "success" && state.lastReply.trim() && queued.length === 0) {
      options.emit({ kind: "approval_request", requestId: `${ACP_PLAN_PREFIX}${++planSeq}`, toolName: "ExitPlanMode", input: { plan: state.lastReply.trim() } });
    }
    running = false;
    const next = queued.shift();
    if (next) void prompt(next.text, next.attachments);
  };

  let buffer = "";
  child.stdout.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onLine(line);
      newline = buffer.indexOf("\n");
    }
  });
  function onLine(line: string) {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof message.id === "number" && !("method" in message)) {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve?.(message as Reply);
      return;
    }
    const params = (message.params ?? {}) as Record<string, unknown>;
    if (message.method === "session/update" && params.update && typeof params.update === "object") {
      const update = params.update as Record<string, unknown>;
      if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
        configOptions = update.configOptions;
        if (!replay) announce();
        return;
      }
      emitAll(parseAcpUpdate(state, withCardInput(update)));
      return;
    }
    if (message.method === "session/request_permission" && (typeof message.id === "number" || typeof message.id === "string")) {
      const toolCall = params.toolCall && typeof params.toolCall === "object" ? withCardInput(params.toolCall as Record<string, unknown>) : params.toolCall;
      emitAll(parseAcpPermission(state, message.id, { ...params, toolCall }));
      return;
    }
    // Anything else agy asks (file access or terminals we didn't offer) is refused, not left hanging.
    if ("method" in message && "id" in message) writeMessage({ id: message.id, error: { code: -32601, message: "Feynest doesn't handle this request." } });
  }
  child.stderr.on("data", (chunk: Buffer | string) => {
    stderr = (stderr + chunk.toString()).slice(-2000);
  });
  const stderrText = () => stderr.trim().split("\n").slice(-3).join("\n");
  child.on("error", (error) => {
    if (exited) return;
    exited = true;
    options.emit({ kind: "exited", code: null, error: error.message });
  });
  child.on("exit", (code) => {
    if (exited) return;
    exited = true;
    for (const resolve of pending.values()) resolve({ error: { message: "Antigravity exited." } });
    pending.clear();
    options.log?.(`antigravity chat exited code=${code} ${stderrText()}`);
    if (stopping) options.emit({ kind: "exited", code: null });
    else options.emit({ kind: "exited", code, ...(code ? { error: stderrText() || `Antigravity exited with code ${code}` } : {}) });
  });

  void (async () => {
    const init = await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    if (init.error) return fail(init.error.message ?? "Antigravity didn't start.");
    let opened: Reply;
    if (options.sessionId) {
      replay = [];
      opened = await request("session/load", { sessionId: options.sessionId, cwd: options.cwd, mcpServers: [] });
      const history = replay;
      replay = null;
      if (opened.error) return fail(`Antigravity couldn't open conversation ${options.sessionId}: ${opened.error.message ?? "unknown error"}`);
      if (state.inTurn || state.user) history.push(...acpTurnEnded(state, "success"));
      state.sessionId = options.sessionId;
      options.emit({ kind: "history", events: history });
    } else {
      opened = await request("session/new", { cwd: options.cwd, mcpServers: [] });
      const id = (opened.result as { sessionId?: unknown } | undefined)?.sessionId;
      if (opened.error || typeof id !== "string") return fail(opened.error?.message ?? "Antigravity didn't open a conversation.");
      state.sessionId = id;
    }
    options.emit({ kind: "session", sessionId: state.sessionId! });
    configOptions = (opened.result as { configOptions?: unknown } | undefined)?.configOptions ?? configOptions;
    announce();
    if (Object.keys(chosen).length > 0) await applyChosen(chosen);
    ready = true;
    const next = queued.shift();
    if (next) void prompt(next.text, next.attachments);
  })();

  const send = (text: string, attachments: readonly ChatAttachment[]) => {
    if (!ready || running) {
      queued.push({ text, attachments });
      return;
    }
    void prompt(text, attachments);
  };

  return {
    compact: () => send("/compact", []),
    send: (text, attachments = []) => send(text, attachments),
    interrupt: () => {
      if (!state.sessionId) return;
      writeMessage({ method: "session/cancel", params: { sessionId: state.sessionId } });
      for (const [requestId, ask] of state.permissions) {
        writeMessage({ id: ask.rpcId, result: { outcome: { outcome: "cancelled" } } });
        options.emit({ kind: "approval_settled", requestId });
      }
      state.permissions.clear();
      queued.length = 0;
    },
    answer: (requestId, decision, note) => {
      if (requestId.startsWith(ACP_PLAN_PREFIX)) {
        options.emit({ kind: "approval_settled", requestId });
        if (decision !== "deny") implementTimer = setTimeout(() => void implementPlan(), 400);
        else if (note?.trim()) {
          options.emit({ kind: "user_message", id: randomUUID(), text: note.trim(), at: new Date().toISOString() });
          send(note.trim(), []);
        }
        return;
      }
      const ask = state.permissions.get(requestId);
      if (!ask) return;
      state.permissions.delete(requestId);
      writeMessage({ id: ask.rpcId, result: acpPermissionOutcome(ask.options, decision) });
      options.emit({ kind: "approval_settled", requestId });
    },
    // agy asks nothing but permissions over ACP.
    answerQuestion: () => {},
    configure: (change) => {
      chosen = { ...chosen, ...change };
      if (!ready) return;
      const applied = applyChosen(change);
      if (implementTimer && change.mode && change.mode !== "plan") {
        clearTimeout(implementTimer);
        implementTimer = null;
        void applied.then(implementPlan);
      }
    },
    stop: () => {
      if (exited) return;
      stopping = true;
      child.stdin.end();
      child.kill("SIGTERM");
    },
  };
}

/** agy's names for a tool's input, beside them the ones the chat's cards read. */
const CARD_KEYS: Record<string, string> = {
  CommandLine: "command",
  Path: "file_path",
  AbsolutePath: "file_path",
  TargetFile: "file_path",
  Content: "content",
};

/** A tool call or update whose input also has the keys the cards read (`command`, `file_path`). */
export function withCardInput(update: Record<string, unknown>): Record<string, unknown> {
  const raw = update.rawInput;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return update;
  const input = raw as Record<string, unknown>;
  const added: Record<string, unknown> = {};
  for (const [from, to] of Object.entries(CARD_KEYS)) {
    if (input[from] !== undefined && input[to] === undefined && added[to] === undefined) added[to] = input[from];
  }
  return Object.keys(added).length ? { ...update, rawInput: { ...input, ...added } } : update;
}
