import { codexSubagents, subagentStream } from "./chat-subagent-stream";
import { codexUsage } from "./chat-usage";
import { failureKindOf } from "./chat-failure";
import type { ApprovalDecision, ChatAnswers, ChatAttachment, ChatEvent, ChatModeOption, ChatModelOption, ChatQuestion, ChatSettings, PlanStep } from "./chat-events";
import type { ChatJobPatch, ChatJobState } from "./chat-jobs";
import { withMentions } from "./chat-attachments";
import { elicitationOf, elicitationQuestions, elicitationResult, type Elicitation } from "./chat-elicitation";

/**
 * Codex's app-server protocol (JSON-RPC over stdio) as chat events.
 *
 * Seen on codex-cli 0.157.1 (`codex app-server`, protocol v2): the client
 * sends `initialize`, `thread/start` or `thread/resume`, then `turn/start`
 * per message; the server sends `turn/started`, `item/started` and
 * `item/completed` for each item of a turn (agent messages, reasoning,
 * shell commands, file edits, MCP and other tool calls), deltas for agent
 * text and reasoning, and `turn/completed` with the turn's status. It asks
 * the client before risky actions with server requests
 * (`item/commandExecution/requestApproval` and friends), answered by id.
 * `turn/interrupt` stops a turn. Fixture: tests/fixtures/codex-stream/.
 *
 * Background terminals (T-3, seen on codex-cli 0.172.0): a shell command
 * Codex starts and doesn't wait for keeps its `commandExecution` item in
 * progress after the agent goes on, and after the turn ends. Its
 * `item/completed` comes whenever the process ends: by itself, by
 * `thread/backgroundTerminals/terminate` or `clean`. Its output keeps
 * coming as `item/commandExecution/outputDelta`. The agent polling it or
 * writing to it is `item/commandExecution/terminalInteraction`. Nothing says
 * the list changed. `thread/backgroundTerminals/list` gives every live
 * process `{ itemId, processId, command, cwd, osPid, cpuPercent, rssKb }`,
 * the command the agent is waiting on too, so a process is a job only once
 * the agent has gone on without it. Fixture: tests/fixtures/chat-jobs/codex-*.jsonl.
 */

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An approval Codex waits on, held by our request id until the person (or Full access) answers it. */
export interface HeldApproval {
  rpcId: string | number;
  method: string;
  elicitation?: Elicitation;
  permissions?: Json;
  toolApproval?: boolean;
  toolCallId?: string;
  /** The rule Codex proposes for "always": commands starting with these words don't ask again. */
  amendment?: string[];
}

/**
 * Asks that Full access answers by itself: Codex's sandbox asking to run a
 * command, change files or get more access. An MCP tool's prompt (Feynest's
 * own tools ask on purpose) and questions for the person never are.
 */
const SANDBOX_ASKS: ReadonlySet<string> = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "execCommandApproval",
  "applyPatchApproval",
]);

export function fullAccessAllows(held: HeldApproval): boolean {
  return SANDBOX_ASKS.has(held.method) && !held.toolApproval && !held.elicitation;
}

/** What an ask is about, in a few words, for the line that says it was allowed. */
export function approvalWhat(toolName: string, input: unknown): string {
  const i = isObject(input) ? input : {};
  const text = typeof i.command === "string" && i.command.trim() ? i.command : typeof i.summary === "string" && i.summary.trim() ? i.summary : toolName;
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** The rule Codex proposes with a command approval, when it offers one and lets it be chosen. */
function proposedRule(params: Json): string[] | undefined {
  const rule = params.proposedExecpolicyAmendment;
  if (!Array.isArray(rule) || rule.length === 0 || rule.length > 32 || !rule.every((w) => typeof w === "string" && w.length <= 4096)) return undefined;
  const offered = params.availableDecisions;
  if (Array.isArray(offered) && !offered.some((d) => isObject(d) && "acceptWithExecpolicyAmendment" in d)) return undefined;
  return rule as string[];
}

export interface CodexStreamState {
  threadId: string | null;
  turnId: string | null;
  /**
   * Requests waiting on the person, by our request id: the JSON-RPC id and
   * method to answer, and what the answer needs (an MCP form; the access asked for).
   */
  approvals: Map<string, HeldApproval>;
  /** A plan written in plan mode, offered for approval once its turn ends. */
  proposedPlan: { itemId: string; text: string } | null;
  /** Questions asked with request_user_input_async, by our request id: the message they came in, and what each asked. */
  asyncQuestions: Map<string, { itemId: string; questions: ChatQuestion[] }>;
  /** Shell commands still running, by item id: whether the agent went on without waiting for it. */
  commands: Map<string, { leftRunning: boolean }>;
  /** Background terminals shown as jobs: Codex's process id (the job's id) to its command item. */
  jobs: Map<string, string>;
  /** The jobs the chat holds as running. */
  runningJobs: Set<string>;
  /** Command items that ended, so a list that raced their end doesn't bring one back. */
  endedCommands: Set<string>;
  /** The latest output of running commands and of jobs, by item id. */
  output: Map<string, string>;
  /** Processes Feynest asked Codex to terminate. */
  stopRequested: Set<string>;
  /** What runs in the background may have changed: the driver asks Codex for its list. */
  wantJobs: boolean;
}

export function createCodexStreamState(): CodexStreamState {
  return {
    threadId: null,
    turnId: null,
    approvals: new Map(),
    proposedPlan: null,
    asyncQuestions: new Map(),
    commands: new Map(),
    jobs: new Map(),
    runningJobs: new Set(),
    endedCommands: new Set(),
    output: new Map(),
    stopRequested: new Set(),
    wantJobs: false,
  };
}

/** How much of a command's output is kept: its latest, as the chat shows it. */
export const CODEX_JOB_OUTPUT_CHARS = 64 * 1024;
/** Ended jobs whose output is kept; older ones go. */
const KEPT_ENDED_JOBS = 20;
const KEPT_ENDED_COMMANDS = 200;

function keepTail(text: string): string {
  return text.length > CODEX_JOB_OUTPUT_CHARS ? text.slice(-CODEX_JOB_OUTPUT_CHARS) : text;
}

/** Every running command the agent went on without: it may be a background terminal now. */
function leaveRunning(state: CodexStreamState, exceptItemId?: string): void {
  for (const [id, command] of state.commands) {
    if (id === exceptItemId || command.leftRunning) continue;
    command.leftRunning = true;
    state.wantJobs = true;
  }
}

/** A command item ended: its job's end when it was one. */
function commandEnded(state: CodexStreamState, item: Json, at?: string): ChatEvent[] {
  const itemId = item.id as string;
  state.commands.delete(itemId);
  state.endedCommands.add(itemId);
  if (state.endedCommands.size > KEPT_ENDED_COMMANDS) state.endedCommands.delete(state.endedCommands.values().next().value as string);
  state.wantJobs = true;
  const processId = typeof item.processId === "string" ? item.processId : null;
  if (!processId || state.jobs.get(processId) !== itemId) {
    state.output.delete(itemId);
    return [];
  }
  if (typeof item.aggregatedOutput === "string") state.output.set(itemId, keepTail(item.aggregatedOutput));
  state.runningJobs.delete(processId);
  forgetOldJobs(state);
  const asked = state.stopRequested.delete(processId);
  const exitCode = typeof item.exitCode === "number" ? item.exitCode : null;
  // Killed (terminate and clean end it with -1, or 1 for some shells): stopped, not failed.
  const stopped = asked || exitCode === -1;
  const jobState: ChatJobState = stopped ? "stopped" : item.status === "completed" && (exitCode === 0 || exitCode === null) ? "done" : "failed";
  const job: ChatJobPatch = { id: processId, state: jobState, exitCode, ...(stopped && !asked ? { cutOff: true } : {}) };
  return [{ kind: "job", job, ...(at ? { at } : {}) }];
}

/** The command is one of the agent's background jobs, by the process Codex runs it in. */
function isBackgroundJob(state: CodexStreamState, item: Json): boolean {
  return typeof item.processId === "string" && state.jobs.get(item.processId) === item.id;
}

/** Keeps the output of the newest ended jobs only. */
function forgetOldJobs(state: CodexStreamState): void {
  const ended = [...state.jobs].filter(([processId]) => !state.runningJobs.has(processId));
  for (const [processId, itemId] of ended.slice(0, Math.max(0, ended.length - KEPT_ENDED_JOBS))) {
    state.jobs.delete(processId);
    state.output.delete(itemId);
  }
}

/**
 * A `thread/backgroundTerminals/list` result (every page's `data` together)
 * as job events: a job for each process the agent went on without, first
 * seen, and the list of what still runs when a job the chat holds as
 * running isn't in it. A process whose start wasn't seen (a thread rejoined)
 * is a job once no turn runs. `at` is now, ISO.
 */
export function codexJobsListed(state: CodexStreamState, result: unknown, at?: string): ChatEvent[] {
  const data = isObject(result) && Array.isArray(result.data) ? result.data.filter(isObject) : [];
  const events: ChatEvent[] = [];
  const listed = new Set<string>();
  for (const entry of data) {
    const itemId = typeof entry.itemId === "string" ? entry.itemId : null;
    const processId = typeof entry.processId === "string" || typeof entry.processId === "number" ? String(entry.processId) : null;
    if (!itemId || !processId || state.endedCommands.has(itemId)) continue;
    const command = state.commands.get(itemId);
    const isJob = state.jobs.get(processId) === itemId || command?.leftRunning === true || (!command && !state.turnId);
    if (!isJob) continue;
    listed.add(processId);
    if (state.jobs.get(processId) === itemId) continue;
    state.jobs.set(processId, itemId);
    state.runningJobs.add(processId);
    const name = typeof entry.command === "string" && entry.command.trim() ? entry.command.trim() : processId;
    events.push({ kind: "job", job: { id: processId, kind: "shell", name, state: "running", canStop: true, toolCallId: itemId }, ...(at ? { at } : {}) });
  }
  const gone = [...state.runningJobs].filter((processId) => !listed.has(processId));
  if (gone.length > 0) {
    for (const processId of gone) state.runningJobs.delete(processId);
    events.push({ kind: "jobs_running", ids: [...listed], ...(at ? { at } : {}) });
  }
  return events;
}

/** A background terminal's latest output, as Codex sent it, or null when Feynest holds none. */
export function codexJobOutput(state: CodexStreamState, jobId: string): string | null {
  const itemId = state.jobs.get(jobId);
  return itemId ? (state.output.get(itemId) ?? null) : null;
}

/** A plan Codex proposed, waiting on Implement or Keep planning: answered by the driver, not Codex. */
export const CODEX_PLAN_PREFIX = "codex-plan-";

/**
 * Questions asked with request_user_input_async. Codex posts them in a
 * message and ends its turn; the answer is the person's next message.
 */
export const CODEX_ASYNC_QUESTION_PREFIX = "codex-ask-";

/** Codex's question tools, by the names its record of the session uses. */
export const CODEX_ASK_TOOL = "request_user_input";
export const CODEX_ASK_ASYNC_TOOL = "request_user_input_async";

/** Codex's own envelope for answers to request_user_input_async (as its desktop and terminal apps send them). */
const ASYNC_REPLY_OPEN = "<send_user_message_question_reply>";
const ASYNC_REPLY_CLOSE = "</send_user_message_question_reply>";

/** The access Codex asks for beyond its sandbox, in a line or two. */
function permissionsSummary(permissions: Json): string {
  const lines: string[] = [];
  const network = isObject(permissions.network) ? permissions.network : null;
  if (network?.enabled) lines.push("Network access");
  const fs = isObject(permissions.fileSystem) ? permissions.fileSystem : null;
  const paths = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);
  const write = paths(fs?.write);
  const read = paths(fs?.read);
  if (write.length) lines.push(`Write: ${write.join(", ")}`);
  if (read.length) lines.push(`Read: ${read.join(", ")}`);
  return lines.join("\n") || "More access than its sandbox allows";
}

interface ToolView {
  name: string;
  input: unknown;
}

/** How a Codex item reads as a tool call, or null when it isn't one. */
function toolView(item: Json): ToolView | null {
  switch (item.type) {
    case "commandExecution":
      return { name: "Shell", input: { command: item.command, ...(typeof item.cwd === "string" ? { cwd: item.cwd } : {}) } };
    case "mcpToolCall":
      return { name: `mcp__${String(item.server ?? "mcp")}__${String(item.tool ?? "tool")}`, input: item.arguments ?? {} };
    case "dynamicToolCall":
      return { name: String(item.tool ?? "tool"), input: item.arguments ?? {} };
    case "fileChange":
      return { name: "Edit", input: { changes: item.changes ?? [] } };
    case "webSearch":
      return { name: "WebSearch", input: { query: item.query ?? (isObject(item.action) ? item.action.query : undefined) } };
    case "collabAgentToolCall":
      return { name: "Agent", input: { operation: item.tool ?? item.operation, senderThreadId: item.senderThreadId, receiverThreadIds: item.receiverThreadIds, prompt: item.prompt ?? null, model: item.model, reasoningEffort: item.reasoningEffort, agentsStates: item.agentsStates } };
    case "imageView":
      return { name: "ViewImage", input: { path: item.path } };
    default:
      return null;
  }
}

/** A finished tool item's output and whether it failed. */
function toolOutcome(item: Json): { output: string; isError: boolean } {
  const status = item.status;
  const failed = status === "failed" || status === "declined";
  if (item.type === "commandExecution") {
    const exit = typeof item.exitCode === "number" ? item.exitCode : null;
    const output = typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : "";
    return { output, isError: failed || (exit !== null && exit !== 0) };
  }
  if (item.type === "mcpToolCall") {
    if (isObject(item.error) && typeof item.error.message === "string") return { output: item.error.message, isError: true };
    const result = isObject(item.result) ? item.result : null;
    const parts = Array.isArray(result?.content) ? result.content : [];
    const text = parts
      .map((part) => (isObject(part) && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
    return { output: text, isError: failed };
  }
  if (item.type === "dynamicToolCall") {
    const parts = Array.isArray(item.contentItems) ? item.contentItems : [];
    const text = parts.map((part) => (isObject(part) && typeof part.text === "string" ? part.text : "")).filter(Boolean).join("\n");
    return { output: text, isError: failed || item.success === false };
  }
  if (item.type === "fileChange") {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const paths = changes.map((c) => (isObject(c) && typeof c.path === "string" ? c.path : "")).filter(Boolean);
    return { output: paths.join("\n"), isError: failed };
  }
  return { output: "", isError: failed };
}

function reasoningText(item: Json): string {
  const summary = Array.isArray(item.summary) ? item.summary.filter((s): s is string => typeof s === "string") : [];
  return summary.join("\n");
}

const APPROVAL_METHODS: Record<string, (params: Json) => { toolName: string; input: unknown }> = {
  // "Always" is for this session in Codex, unless it proposes a rule (`rule`), which it keeps.
  "item/commandExecution/requestApproval": (p) => {
    const rule = proposedRule(p);
    return { toolName: "Shell", input: { command: p.command, cwd: p.cwd, reason: p.reason, alwaysScope: rule ? "rule" : "session", ...(rule ? { rule } : {}) } };
  },
  "item/fileChange/requestApproval": (p) => ({ toolName: "Edit", input: { reason: p.reason, grantRoot: p.grantRoot, alwaysScope: "session" } }),
  execCommandApproval: (p) => ({ toolName: "Shell", input: { command: p.command, cwd: p.cwd, reason: p.reason, alwaysScope: "session" } }),
  applyPatchApproval: (p) => ({ toolName: "Edit", input: { reason: p.reason, fileChanges: p.fileChanges, alwaysScope: "session" } }),
};

const PLAN_STATUS: Record<string, PlanStep["status"]> = { pending: "pending", inProgress: "active", in_progress: "active", completed: "done" };

/** A Codex error that means the account is out of its usage. */
function isUsageLimit(error: unknown): boolean {
  if (!isObject(error)) return false;
  const info = error.codexErrorInfo;
  if (info === "usageLimitExceeded" || (isObject(info) && "usageLimitExceeded" in info)) return true;
  return typeof error.message === "string" && /usage limit/i.test(error.message);
}

/**
 * One message from the server as events. A request it can't answer gives
 * none (the driver refuses it). `at`: when it came, ISO, for job events.
 */
export function parseCodexMessage(state: CodexStreamState, message: unknown, at?: string): ChatEvent[] {
  if (!isObject(message)) return [];
  const params = isObject(message.params) ? message.params : {};
  const item = isObject(params.item) ? params.item : null;
  if (item?.type === "collabAgentToolCall" && typeof item.id === "string") {
    const stream = subagentStream(state);
    const merged = { ...stream.inputs.get(item.id), ...Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined)) };
    stream.inputs.set(item.id, merged);
    message = { ...message, params: { ...params, item: merged } };
  }
  const normalized = codexSubagents(state, message as Record<string, unknown>, at ?? new Date().toISOString());
  if (normalized.child) return normalized.events;
  return [...parseCodexRootMessage(state, message, at), ...normalized.events];
}
function parseCodexRootMessage(state: CodexStreamState, message: unknown, at?: string): ChatEvent[] {
  if (!isObject(message)) return [];
  const method = typeof message.method === "string" ? message.method : null;
  const params = isObject(message.params) ? message.params : {};
  if (state.threadId && typeof params.threadId === "string" && params.threadId !== state.threadId && ["thread/tokenUsage/updated", "thread/compacted"].includes(String(message.method))) return [];

  // A question for the person (request_user_input).
  if (method === "item/tool/requestUserInput" && "id" in message && (typeof message.id === "string" || typeof message.id === "number")) {
    const questions = codexQuestions(params);
    if (questions.length === 0) return [];
    const requestId = `codex-${message.id}`;
    // The questions stay in the thread as a call of the tool, answered when
    // the person replies, as Codex's own app keeps them.
    const toolCallId = typeof params.itemId === "string" && params.itemId ? params.itemId : requestId;
    state.approvals.set(requestId, { rpcId: message.id, method, toolCallId });
    const key = `ask-${toolCallId}`;
    return [
      { kind: "block_start", key, block: "tool", toolCallId, toolName: CODEX_ASK_TOOL },
      { kind: "block_done", key, input: { questions: params.questions } },
      { kind: "question_request", requestId, questions, toolCallId },
    ];
  }
  const rpcId = "id" in message && (typeof message.id === "string" || typeof message.id === "number") ? message.id : null;
  // An MCP server asking the person something: its form, as questions.
  if (method === "mcpServer/elicitation/request" && rpcId !== null) {
    // Codex asks to run an MCP tool this way too: that's an approval, not a question.
    const meta = isObject(params._meta) ? params._meta : null;
    if (meta?.codex_approval_kind === "mcp_tool_call") {
      const requestId = `codex-${rpcId}`;
      state.approvals.set(requestId, { rpcId, method, toolApproval: true });
      const message = typeof params.message === "string" ? params.message : "";
      const tool = /tool "([^"]+)"/.exec(message)?.[1];
      const server = typeof params.serverName === "string" ? params.serverName : "mcp";
      const description = typeof meta.tool_description === "string" ? meta.tool_description : "";
      return [
        {
          kind: "approval_request",
          requestId,
          toolName: tool ? `mcp__${server}__${tool}` : server,
          input: { summary: [message, description].filter(Boolean).join("\n") },
        },
      ];
    }
    const elicitation = elicitationOf({
      server: params.serverName,
      message: params.message,
      url: params.mode === "url" ? params.url : undefined,
      schema: params.requestedSchema,
    });
    const requestId = `codex-${rpcId}`;
    state.approvals.set(requestId, { rpcId, method, elicitation });
    return [{ kind: "question_request", requestId, questions: elicitationQuestions(elicitation) }];
  }
  // More access than its sandbox allows (network, folders), for this turn or the session.
  if (method === "item/permissions/requestApproval" && rpcId !== null) {
    const permissions = isObject(params.permissions) ? params.permissions : {};
    const requestId = `codex-${rpcId}`;
    state.approvals.set(requestId, { rpcId, method, permissions });
    const reason = typeof params.reason === "string" ? params.reason : null;
    return [
      {
        kind: "approval_request",
        requestId,
        toolName: "Permissions",
        input: { summary: [permissionsSummary(permissions), reason].filter(Boolean).join("\n\n"), ...(reason ? { reason } : {}) },
        ...(typeof params.itemId === "string" ? { toolCallId: params.itemId } : {}),
      },
    ];
  }
  // A request from the server: an approval we can show, or nothing.
  if (method && "id" in message && (typeof message.id === "string" || typeof message.id === "number")) {
    const view = APPROVAL_METHODS[method];
    if (!view) return [];
    const requestId = `codex-${message.id}`;
    const rule = method === "item/commandExecution/requestApproval" ? proposedRule(params) : undefined;
    state.approvals.set(requestId, { rpcId: message.id, method, ...(rule ? { amendment: rule } : {}) });
    const { toolName, input } = view(params);
    return [{ kind: "approval_request", requestId, toolName, input, ...(typeof params.itemId === "string" ? { toolCallId: params.itemId } : {}) }];
  }
  if (!method) return [];

  switch (method) {
    case "thread/started": {
      const thread = isObject(params.thread) ? params.thread : null;
      if (typeof thread?.id !== "string") return [];
      state.threadId = thread.id;
      return [{ kind: "session", sessionId: thread.id }];
    }
    case "thread/tokenUsage/updated": {
      const usage = isObject(params.tokenUsage) ? params.tokenUsage : null;
      const last = isObject(usage?.last) ? usage.last : null;
      const window = typeof usage?.modelContextWindow === "number" && usage.modelContextWindow > 0 ? usage.modelContextWindow : undefined;
      const reading = codexUsage(state.threadId ?? "thread", usage?.total);
      return [...(typeof last?.totalTokens === "number" && Number.isFinite(last.totalTokens) && last.totalTokens >= 0 ? [{ kind: "context" as const, used: last.totalTokens, ...(window ? { window } : {}) }] : []), ...(reading ? [{ kind: "usage" as const, usage: reading }] : [])];
    }
    case "account/rateLimits/updated": {
      const event = codexRateLimit(params.rateLimits);
      return event ? [event] : [];
    }
    case "turn/plan/updated": {
      const plan = Array.isArray(params.plan) ? params.plan : [];
      const steps = plan
        .filter((s): s is Json => isObject(s) && typeof s.step === "string")
        .map((s) => ({ text: s.step as string, status: PLAN_STATUS[String(s.status)] ?? "pending" }));
      return steps.length > 0 ? [{ kind: "plan", steps }] : [];
    }
    case "thread/compacted":
      return [{ kind: "compacted" }];
    case "turn/started": {
      const turn = isObject(params.turn) ? params.turn : null;
      state.turnId = typeof turn?.id === "string" ? turn.id : state.turnId;
      return [];
    }
    case "item/started": {
      const item = isObject(params.item) ? params.item : null;
      if (!item || typeof item.id !== "string") return [];
      // Something new from the agent while a command runs: it didn't wait for that one.
      if (item.type !== "userMessage") leaveRunning(state, item.id);
      if (item.type === "commandExecution" && item.status !== "completed" && item.status !== "failed" && item.status !== "declined") {
        state.commands.set(item.id, { leftRunning: false });
      }
      if (item.type === "agentMessage" || item.type === "plan") return [{ kind: "block_start", key: item.id, block: "text" }];
      if (item.type === "contextCompaction") return [{ kind: "compaction", compaction: { status: "running" } }];
      if (item.type === "reasoning") return [{ kind: "block_start", key: item.id, block: "thinking" }];
      const tool = toolView(item);
      if (!tool) return [];
      return [{ kind: "block_start", key: item.id, block: "tool", toolCallId: item.id, toolName: tool.name }];
    }
    // The plan written in plan mode, streaming.
    case "item/plan/delta":
      return typeof params.itemId === "string" && typeof params.delta === "string" && params.delta
        ? [{ kind: "text_delta", key: params.itemId, text: params.delta }]
        : [];
    // A command's output, kept in case it turns out to run in the background.
    case "item/commandExecution/outputDelta": {
      const itemId = typeof params.itemId === "string" ? params.itemId : null;
      if (!itemId || typeof params.delta !== "string") return [];
      const held = state.output.get(itemId);
      if (held !== undefined || state.commands.has(itemId)) state.output.set(itemId, keepTail((held ?? "") + params.delta));
      return [];
    }
    // The agent polled or wrote to a running command: it runs in the background.
    case "item/commandExecution/terminalInteraction": {
      const command = typeof params.itemId === "string" ? state.commands.get(params.itemId) : undefined;
      if (command && !command.leftRunning) {
        command.leftRunning = true;
        state.wantJobs = true;
      }
      return [];
    }
    case "item/agentMessage/delta":
      return typeof params.itemId === "string" && typeof params.delta === "string" && params.delta
        ? [{ kind: "text_delta", key: params.itemId, text: params.delta }]
        : [];
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/textDelta":
      return typeof params.itemId === "string" && typeof params.delta === "string" && params.delta
        ? [{ kind: "thinking_delta", key: params.itemId, text: params.delta }]
        : [];
    case "item/completed": {
      const item = isObject(params.item) ? params.item : null;
      if (!item || typeof item.id !== "string") return [];
      if (item.type === "agentMessage") {
        const asked = item.delivery === "async" ? codexAsyncQuestions(item.questions) : [];
        if (asked.length === 0) return [{ kind: "block_done", key: item.id, text: typeof item.text === "string" ? item.text : undefined }];
        // The message is the questions written out: they show as the
        // question form, and stay in the thread as a call of the tool.
        const requestId = `${CODEX_ASYNC_QUESTION_PREFIX}${item.id}`;
        state.asyncQuestions.set(requestId, { itemId: item.id, questions: asked });
        const key = `ask-${item.id}`;
        return [
          { kind: "block_done", key: item.id, text: "" },
          { kind: "block_start", key, block: "tool", toolCallId: item.id, toolName: CODEX_ASK_ASYNC_TOOL },
          { kind: "block_done", key, input: { questions: item.questions } },
          { kind: "question_request", requestId, questions: asked, afterTurn: true, toolCallId: item.id },
        ];
      }
      if (item.type === "plan") {
        const text = typeof item.text === "string" ? item.text : "";
        if (text.trim()) state.proposedPlan = { itemId: item.id, text };
        return [{ kind: "block_start", key: item.id, block: "text" }, { kind: "block_done", key: item.id, text }];
      }
      if (item.type === "reasoning") return [{ kind: "block_done", key: item.id, text: reasoningText(item) }];
      if (item.type === "contextCompaction") return [{ kind: "compacted" }];
      const tool = toolView(item);
      if (!tool) return [];
      const { output, isError } = toolOutcome(item);
      // A background job that ends after its turn (by itself or by Stop):
      // its call is already in the thread, so only its result goes there.
      // Opening it again would start a turn that never ends.
      if (item.type === "commandExecution" && state.turnId === null && isBackgroundJob(state, item)) {
        return [{ kind: "tool_result", toolCallId: item.id, isError, output }, ...commandEnded(state, item, at)];
      }
      return [
        // Opened here too, in case its start was missed (rejoining a running thread).
        { kind: "block_start", key: item.id, block: "tool", toolCallId: item.id, toolName: tool.name },
        { kind: "block_done", key: item.id, input: tool.input },
        { kind: "tool_result", toolCallId: item.id, isError, output },
        ...(item.type === "commandExecution" ? commandEnded(state, item, at) : []),
      ];
    }
    case "serverRequest/resolved": {
      const id = params.requestId;
      return typeof id === "string" || typeof id === "number" ? [{ kind: "approval_settled", requestId: `codex-${id}` }] : [];
    }
    case "turn/completed": {
      const turn = isObject(params.turn) ? params.turn : null;
      state.turnId = null;
      // Whatever still runs, the turn ended without it.
      leaveRunning(state);
      const status = turn?.status;
      const error = isObject(turn?.error) && typeof turn.error.message === "string" ? turn.error.message : undefined;
      const durationMs = typeof turn?.durationMs === "number" ? turn.durationMs : undefined;
      const outcome = status === "completed" ? "success" : status === "interrupted" ? "interrupted" : "error";
      const limited: ChatEvent[] = outcome === "error" && isUsageLimit(turn?.error) ? [{ kind: "rate_limit", status: "limited" }] : [];
      // A plan written in plan mode asks, once its turn is over, whether to carry it out.
      const plan = state.proposedPlan;
      state.proposedPlan = null;
      const offer: ChatEvent[] =
        outcome === "success" && plan
          ? [{ kind: "approval_request", requestId: `${CODEX_PLAN_PREFIX}${plan.itemId}`, toolName: "ExitPlanMode", input: { plan: plan.text } }]
          : [];
      return [
        ...limited,
        {
          kind: "turn_ended",
          outcome,
          ...(outcome === "error" ? { error: error ?? `The turn ended: ${String(status)}` } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
        },
        ...offer,
      ];
    }
    case "error": {
      // Codex app-server emits `{ method: "error", params: { error: { message, additionalDetails, codexErrorInfo }, willRetry: true } }`
      // while reconnecting (e.g. "Reconnecting... 1/5"). Fatal errors arrive via `turn/completed`.
      if (params.willRetry !== true) return [];
      const err = isObject(params.error) ? params.error : null;
      const msg = typeof err?.message === "string" && err.message.trim()
        ? err.message.trim()
        : typeof params.message === "string" && params.message.trim()
          ? params.message.trim()
          : "";
      const details = typeof err?.additionalDetails === "string" && err.additionalDetails.trim() && err.additionalDetails.trim() !== msg
        ? err.additionalDetails.trim()
        : "";
      const raw = [msg, details].filter(Boolean).join(" — ") || undefined;
      const count = msg ? /\b(\d+)\s*\/\s*(\d+)\b/.exec(msg) : null;
      const attempt = count
        ? Math.max(1, Number(count[1]))
        : typeof params.attempt === "number" && Number.isFinite(params.attempt) && params.attempt > 0
          ? Math.floor(params.attempt)
          : 1;
      const max = count
        ? Math.max(1, Number(count[2]))
        : typeof params.maxAttempts === "number" && Number.isFinite(params.maxAttempts) && params.maxAttempts > 0
          ? Math.floor(params.maxAttempts)
          : undefined;
      const failureKind = failureKindOf(raw) ?? "server_or_network";
      return [
        {
          kind: "retry",
          status: "waiting",
          source: "agent",
          attempt,
          ...(max !== undefined ? { max } : {}),
          ...(raw ? { error: raw } : {}),
          failureKind,
        },
      ];
    }
    default:
      return [];
  }
}

/**
 * The JSON-RPC result that answers an approval request. `held.permissions`:
 * the access asked for, granted as asked or not at all; `held.toolApproval`:
 * an MCP tool run, asked as an elicitation (always: for this session).
 */
export function codexApprovalResult(method: string, decision: ApprovalDecision, held: { permissions?: Json; toolApproval?: boolean; amendment?: string[] } = {}): Json {
  if (held.toolApproval) {
    if (decision === "deny") return { action: "decline", content: null, _meta: null };
    return { action: "accept", content: null, _meta: decision === "allow_always" ? { persist: "session" } : null };
  }
  const permissions = held.permissions;
  if (method === "item/permissions/requestApproval") {
    if (decision === "deny") return { permissions: {}, scope: "turn" };
    const granted: Json = {};
    if (isObject(permissions?.network)) granted.network = permissions.network;
    if (isObject(permissions?.fileSystem)) granted.fileSystem = permissions.fileSystem;
    return { permissions: granted, scope: decision === "allow_always" ? "session" : "turn" };
  }
  if (method === "execCommandApproval" || method === "applyPatchApproval") {
    return { decision: decision === "deny" ? { denied: { rejection: "Declined in Feynest." } } : decision === "allow_always" ? "approved_for_session" : "approved" };
  }
  // "Always" with a rule Codex proposed keeps the rule, so commands that start the same way don't ask again.
  if (decision === "allow_always" && held.amendment && method === "item/commandExecution/requestApproval") {
    return { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: held.amendment } } };
  }
  return { decision: decision === "deny" ? "decline" : decision === "allow_always" ? "acceptForSession" : "accept" };
}

/** The `turn/start` input for a message. */
/** What a turn is given: the text with a path per file, and each image as a picture. */
export function codexUserInput(text: string, attachments: readonly ChatAttachment[] = []): Json[] {
  const files = attachments.filter((a) => a.kind !== "image").map((a) => a.path);
  const images = attachments.filter((a) => a.kind === "image").map((a) => ({ type: "localImage", path: a.path }));
  const body = withMentions(text, files);
  return [...(body.trim() ? [{ type: "text", text: body, text_elements: [] }] : []), ...images];
}

export function codexQuestions(params: Json): ChatQuestion[] {
  const list = Array.isArray(params.questions) ? params.questions : [];
  return list
    .filter((q): q is Json => isObject(q) && typeof q.id === "string" && typeof q.question === "string")
    .map((q) => ({
      id: q.id as string,
      header: typeof q.header === "string" ? q.header : "",
      question: q.question as string,
      options: Array.isArray(q.options)
        ? q.options
            .filter((o): o is Json => isObject(o) && typeof o.label === "string")
            .map((o) => ({ label: o.label as string, ...(typeof o.description === "string" && o.description ? { description: o.description } : {}) }))
        : null,
      multiSelect: false,
      allowOther: q.isOther === true,
      secret: q.isSecret === true,
    }));
}

/** The questions of a request_user_input_async message: a title, and options or the person's own words. */
export function codexAsyncQuestions(raw: unknown): ChatQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((q): q is Json => isObject(q) && typeof q.title === "string" && q.title.trim() !== "")
    .map((q, i) => {
      const options = Array.isArray(q.options) ? q.options.filter((o): o is string => typeof o === "string" && o !== "") : [];
      return {
        id: `q${i}`,
        header: "",
        question: q.title as string,
        options: options.length ? options.map((label) => ({ label })) : null,
        multiSelect: false,
        allowOther: options.length > 0,
        secret: false,
      };
    });
}

/**
 * The person's answers to request_user_input_async: `text` is the message
 * Codex gets, in its own reply envelope, each answer naming its question
 * the way Codex's apps do; `shown` is what the chat shows of it (the
 * answers, the questions being on the card above).
 */
export function codexAsyncReply(itemId: string, questions: readonly ChatQuestion[], answers: ChatAnswers): { text: string; shown: string } | null {
  const replies = questions
    .map((q, index) => ({ q, index, picked: answers[q.id] ?? [] }))
    .filter(({ picked }) => picked.length > 0)
    .map(({ q, index, picked }) => ({
      answer: picked.join(", "),
      question: q.question,
      questionItemId: JSON.stringify([CODEX_ASK_ASYNC_TOOL, itemId, index]),
    }));
  if (replies.length === 0) return null;
  return {
    text: `${ASYNC_REPLY_OPEN}\n${JSON.stringify(replies)}\n${ASYNC_REPLY_CLOSE}`,
    shown: replies.map((r) => r.answer).join("\n"),
  };
}

/** A message that answers request_user_input_async questions: each answer and the index of its question, or null when it's not one. */
export function parseCodexAsyncReply(text: string): { answer: string; question: string; index: number | null }[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(ASYNC_REPLY_OPEN) || !trimmed.endsWith(ASYNC_REPLY_CLOSE)) return null;
  try {
    const replies = JSON.parse(trimmed.slice(ASYNC_REPLY_OPEN.length, -ASYNC_REPLY_CLOSE.length)) as unknown;
    if (!Array.isArray(replies)) return null;
    return replies.filter(isObject).map((r) => {
      let index: number | null = null;
      try {
        const id = typeof r.questionItemId === "string" ? (JSON.parse(r.questionItemId) as unknown) : null;
        if (Array.isArray(id) && typeof id[2] === "number") index = id[2];
      } catch {
        // An id we don't read: matched by its question instead.
      }
      return { answer: typeof r.answer === "string" ? r.answer : "", question: typeof r.question === "string" ? r.question : "", index };
    });
  } catch {
    return null;
  }
}

/** The answer to an MCP server's question: accepted with its values, or declined when skipped. */
export function codexElicitationResult(elicitation: Elicitation, answers: ChatAnswers | null): Json {
  const { action, content } = elicitationResult(elicitation, answers);
  return { action, content, _meta: null };
}

/** The reply to request_user_input: each answer by its question id. */
export function codexQuestionResult(answers: ChatAnswers | null): Json {
  const out: Record<string, { answers: string[] }> = {};
  for (const [id, picked] of Object.entries(answers ?? {})) out[id] = { answers: picked };
  return { answers: out };
}

/** Codex's ways of working, as its own app names them, and what each sets on a turn. */
export const CODEX_MODES: Array<ChatModeOption & { approvalPolicy: string; sandboxPolicy: Json }> = [
  { id: "read-only", label: "Read only", short: "Read", description: "Reads and answers; asks before changing anything", approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly" } },
  { id: "auto", label: "Auto", description: "Works in this folder; asks before going outside it", approvalPolicy: "on-request", sandboxPolicy: { type: "workspaceWrite" } },
  { id: "full-access", label: "Full access", short: "Full", description: "Runs anything without asking", approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } },
  // Codex's plan collaboration mode, read-only while it plans.
  { id: "plan", label: "Plan", description: "Reads and plans; changes nothing until you approve", approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly" } },
];

/** The mode a thread is in, from its approval policy and sandbox. */
export function codexModeOf(approvalPolicy: unknown, sandbox: unknown): string | null {
  const type = isObject(sandbox) ? sandbox.type : sandbox;
  if (approvalPolicy === "never" && (type === "dangerFullAccess" || type === "danger-full-access")) return "full-access";
  if (type === "readOnly" || type === "read-only") return "read-only";
  if (type === "workspaceWrite" || type === "workspace-write") return "auto";
  return null;
}

/** What model/list offers, without the hidden ones, and the thread's current choice. */
export function codexCapabilities(modelList: unknown, thread: unknown): { models: ChatModelOption[]; modes: ChatModeOption[]; settings: ChatSettings } {
  const data = isObject(modelList) && Array.isArray(modelList.data) ? modelList.data.filter(isObject) : [];
  const models: ChatModelOption[] = data
    .filter((m) => m.hidden !== true && typeof m.model === "string")
    .map((m) => ({
      id: m.model as string,
      label: typeof m.displayName === "string" ? m.displayName : (m.model as string),
      ...(typeof m.description === "string" ? { description: m.description } : {}),
      efforts: Array.isArray(m.supportedReasoningEfforts)
        ? m.supportedReasoningEfforts.map((e) => (isObject(e) ? e.reasoningEffort : e)).filter((e): e is string => typeof e === "string")
        : [],
      ...(typeof m.defaultReasoningEffort === "string" ? { defaultEffort: m.defaultReasoningEffort } : {}),
      isDefault: m.isDefault === true,
    }));
  const t = isObject(thread) ? thread : {};
  return {
    models,
    modes: CODEX_MODES.map(({ approvalPolicy: _a, sandboxPolicy: _s, ...mode }) => mode),
    settings: {
      model: typeof t.model === "string" ? t.model : null,
      effort: typeof t.reasoningEffort === "string" ? t.reasoningEffort : null,
      mode: codexModeOf(t.approvalPolicy, t.sandbox),
    },
  };
}

/**
 * A Codex usage snapshot (from `account/rateLimits/read` at start, or the
 * rolling `account/rateLimits/updated`) as the chat's limit: its primary window.
 */
export function codexRateLimit(snapshot: unknown): ChatEvent | null {
  const limits = isObject(snapshot) ? snapshot : null;
  const primary = isObject(limits?.primary) ? limits.primary : null;
  if (!limits || !primary) return null;
  const used = typeof primary.usedPercent === "number" ? primary.usedPercent : undefined;
  const status = limits.rateLimitReachedType ? "limited" : used !== undefined && used >= 80 ? "warning" : "ok";
  return {
    kind: "rate_limit",
    status,
    ...(typeof primary.resetsAt === "number" ? { resetsAt: new Date(primary.resetsAt * 1000).toISOString() } : {}),
    ...(used !== undefined ? { usedPercent: Math.round(used) } : {}),
    ...(typeof primary.windowDurationMins === "number" ? { window: `${primary.windowDurationMins}m` } : {}),
  };
}
