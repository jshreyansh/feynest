import { acpSubagents, settleAcpSystemMessages, subagentStream } from "./chat-subagent-stream";
import type { SubagentProvider } from "./chat-subagents";
import { advertisedCompact } from "./chat-context";
import { attachmentKind, baseName } from "./chat-attachments";
import { failureKindOf, type ChatFailureKind } from "./chat-failure";
import type { ApprovalDecision, ChatAnswers, ChatAttachment, ChatEvent, ChatModeOption, ChatModelOption, ChatQuestion, ChatSettings, PlanStep } from "./chat-events";
import type { ChatJobPatch, ChatJobState } from "./chat-jobs";

/**
 * OpenCode over the Agent Client Protocol (`opencode acp`): JSON-RPC on
 * stdio, one session per chat. Verified against opencode 2.0.29.
 *
 * The session streams `session/update` notifications: the person's message
 * (only when a session is loaded, as its history replays), the agent's
 * thinking and reply in chunks keyed by message id, tool calls and their
 * updates, its plan, and how full the context is. A prompt's own reply says
 * why the turn stopped. What can be chosen (model, effort, Build or Plan)
 * comes as the session's config options; `session/request_permission` asks
 * before a tool runs, when OpenCode's settings say to ask.
 *
 * Background jobs (T-3) come two ways. OpenCode 2.1.4 runs its commands
 * itself, even when Feynest offers to (it never calls terminal/*): its shell
 * tool's `background: true` answers "Command moved to the background
 * (shell ID: sh_…)" and names the file its output streams to, and its end
 * reaches only the model, never the client (acpShellEnded reads it from
 * OpenCode's own record). An agent that does ask Feynest to run commands
 * names the terminal in its tool call's content (`{type: "terminal"}`),
 * which ties the call to the job the driver made for it.
 *
 * Pure, as the Claude and Codex parsers are: the driver feeds it messages.
 */

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface AcpAskedCall {
  key: string;
  toolCallId: string;
  questions: ChatQuestion[];
  settled: boolean;
  answeredOutput?: string;
}

export interface AcpStreamState {
  sessionId: string | null;
  /** The reply block being written, closed when another starts or the turn ends. */
  open: { key: string; kind: "text" | "thinking"; text: string } | null;
  /** Tool calls by id: whether their card has its input yet, and the input last seen. */
  tools: Map<string, { key: string; inputDone: boolean; input: Json; resulted: boolean; name?: string }>;
  /** All `ask_question` tool calls seen in this session, remembered across turns so late updates never reopen them. */
  askedCalls: Map<string, AcpAskedCall>;
  /** True while `session/load` is replaying history; prevents historical questions from opening live cards. */
  replaying: boolean;
  /** The person's message being replayed, merged from its chunks, with the files it linked. */
  user: { id: string; text: string; attachments: ChatAttachment[] } | null;
  /** Whether the agent has said anything since the last turn ended (for replayed history). */
  inTurn: boolean;
  /** Permission asks by our request id: the JSON-RPC id to answer and the options offered. */
  permissions: Map<string, { rpcId: number | string; options: AcpPermissionOption[] }>;
  /** Questions asked as a turn ends (Antigravity's `ask_question` fallback): answered as the next prompt. */
  asyncQuestions: Map<string, { toolCallId: string; questions: ChatQuestion[] }>;
  /** The turn's last written reply, whole: in Plan, the plan. */
  lastReply: string;
  /** Terminals Feynest runs for the agent, and the tool call each is tied to once one names it. */
  terminals: Map<string, string | null>;
  /** Monotonic sequence for fallback user message ids when ACP replay omits messageId. */
  userSeq: number;
  /** Active agent-driven retry state (OpenCode `_meta["opencode/retry"]`), kept across `null` clearing to avoid flicker between attempts. */
  retrying: { attempt: number; error?: string; failureKind?: ChatFailureKind } | null;
  /** Provider identity used to attribute normalized subagent runs (built-in or ACP Registry / Custom ACP). */
  provider?: SubagentProvider;
  providerName?: string;
  customAgentId?: string;
}

export interface AcpPermissionOption {
  optionId: string;
  kind: string;
}

export function createAcpStreamState(identity?: {
  provider?: SubagentProvider;
  providerName?: string;
  customAgentId?: string;
}): AcpStreamState {
  return {
    sessionId: null,
    open: null,
    tools: new Map(),
    askedCalls: new Map(),
    replaying: false,
    user: null,
    inTurn: false,
    permissions: new Map(),
    asyncQuestions: new Map(),
    lastReply: "",
    terminals: new Map(),
    userSeq: 0,
    retrying: null,
    ...(identity?.provider ? { provider: identity.provider } : {}),
    ...(identity?.providerName ? { providerName: identity.providerName } : {}),
    ...(identity?.customAgentId ? { customAgentId: identity.customAgentId } : {}),
  };
}

/** Our request id for a permission ask, kept apart from Claude's and Codex's. */
export const ACP_PERMISSION_PREFIX = "acp-";
/** A plan offered after a turn in Plan: answered by the driver, not OpenCode. */
export const ACP_PLAN_PREFIX = "acp-plan-";
/** Questions offered at turn end (Antigravity's `ask_question`): answered as the next prompt. */
export const ACP_QUESTION_PREFIX = "acp-q-";

/** Tool names by ACP's kind of tool, as the cards already know them from Claude and Codex. */
const KIND_NAMES: Record<string, string> = {
  execute: "Shell",
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  fetch: "WebFetch",
  think: "Think",
};

/**
 * A tool's name for its card. OpenCode runs MCP tools from code (its
 * `execute` tool, `tools.feynest.get_workspace_summary()`), so code that
 * calls one tool is named after it, as Claude and Codex name MCP tools.
 */
/** The MCP tools a piece of OpenCode's code calls, in order, each once (`feynest.start_task`). */
export function acpCodeCalls(input: Json): string[] {
  const code = typeof input.code === "string" ? input.code : "";
  return [...new Set([...code.matchAll(/\btools\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_]+)\s*\(/g)].map((c) => `${c[1]}.${c[2]}`))];
}

/** Decodes a JSON-encoded string value (e.g. `"\"feynest\""` or `"{\"all\":true}"`), leaving plain strings untouched. */
function parseJsonIfEncoded(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  const first = trimmed[0];
  if (first !== '"' && first !== "{" && first !== "[") return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function stringField(input: Json, ...keys: string[]): string {
  for (const key of keys) {
    const raw = parseJsonIfEncoded(input[key]);
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return "";
}

/** Extracts normalized MCP server, tool name, and unwrapped arguments from ACP tool calls. */
function extractAcpMcpCall(name: unknown, input: Json): { server: string; tool: string; args: Json | null } | null {
  const trimmed = typeof name === "string" ? name.trim() : "";
  // Antigravity invokes lazy MCP tools via call_mcp_tool({ ServerName, ToolName, Arguments }).
  if (trimmed === "call_mcp_tool" || (!trimmed && ("ServerName" in input || "serverName" in input))) {
    const server = stringField(input, "ServerName", "serverName");
    const tool = stringField(input, "ToolName", "toolName");
    if (server && tool) {
      const rawArgs = parseJsonIfEncoded(input.Arguments ?? input.arguments);
      return { server, tool, args: isObject(rawArgs) ? rawArgs : null };
    }
  }
  if (!trimmed) return null;
  const doubleUnderscore = /^mcp__([^_]+)__(.+)$/.exec(trimmed);
  if (doubleUnderscore) return { server: doubleUnderscore[1], tool: doubleUnderscore[2], args: null };
  // Antigravity also emits direct single-underscore names like `mcp_feynest_ask` or `mcp_feynest_browser_eval`.
  const singleUnderscore = /^mcp_(feynest|tacit)_([A-Za-z0-9_]+)$/.exec(trimmed);
  if (singleUnderscore) return { server: "feynest", tool: singleUnderscore[2], args: null };
  // Generic ACP servers may expose Feynest tools as feynest/tool, feynest:tool, feynest.tool, or feynest__tool.
  const feynestPrefixed = /^feynest(?:__|[/:\.])([A-Za-z0-9_]+)$/.exec(trimmed);
  if (feynestPrefixed) return { server: "feynest", tool: feynestPrefixed[1], args: null };
  // Antigravity title fallback (`"MCP Tool browser_eval"`) when `name` is absent.
  const titleMcp = /^MCP Tool\s+([A-Za-z0-9_]+)$/i.exec(trimmed);
  if (titleMcp) {
    const server = stringField(input, "ServerName", "serverName");
    const rawArgs = parseJsonIfEncoded(input.Arguments ?? input.arguments);
    return { server, tool: titleMcp[1], args: isObject(rawArgs) ? rawArgs : null };
  }
  return null;
}

/** Unwraps `call_mcp_tool`'s nested `Arguments` onto top-level input so tool cards read real params. */
export function acpToolInput(name: unknown, input: Json): Json {
  const mcp = extractAcpMcpCall(name, input);
  if (mcp?.args) return mcp.args;
  return input;
}

export function acpToolName(name: unknown, kind: unknown, input: Json): string {
  const calls = acpCodeCalls(input);
  if (calls.length === 1) {
    const [server, tool] = calls[0].split(".");
    return `mcp__${server}__${tool}`;
  }
  const mcp = extractAcpMcpCall(name, input);
  if (mcp) {
    return mcp.server ? `mcp__${mcp.server}__${mcp.tool}` : mcp.tool;
  }
  if (typeof name === "string") {
    const trimmed = name.trim();
    if (trimmed.startsWith("mcp__")) return trimmed;
  }
  if (typeof kind === "string" && KIND_NAMES[kind]) return KIND_NAMES[kind];
  return typeof name === "string" && name ? name : "tool";
}

/** Parses Antigravity's `ask_question` tool input into Feynest's structured `ChatQuestion[]`. */
export function acpQuestions(input: Json): ChatQuestion[] {
  const rawList = parseJsonIfEncoded(input.questions);
  if (!Array.isArray(rawList)) return [];
  const out: ChatQuestion[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!isObject(item)) continue;
    const question = typeof item.question === "string" ? item.question.trim() : "";
    if (!question) continue;
    const rawOptions = Array.isArray(item.options) ? item.options : null;
    const options = rawOptions
      ? rawOptions
          .map((opt) => {
            if (typeof opt === "string" && opt.trim()) {
              const recommended = /^\(recommended\)\s*/i.test(opt.trim());
              const label = opt.trim().replace(/^\(recommended\)\s*/i, "");
              return label ? { label, ...(recommended ? { recommended: true } : {}) } : null;
            }
            if (isObject(opt) && typeof opt.label === "string" && opt.label.trim()) {
              return {
                label: opt.label.trim(),
                ...(typeof opt.description === "string" && opt.description.trim() ? { description: opt.description.trim() } : {}),
                ...(opt.recommended === true ? { recommended: true } : {}),
              };
            }
            return null;
          })
          .filter((o): o is NonNullable<typeof o> => o !== null)
      : null;
    const header = typeof item.header === "string" && item.header.trim() ? item.header.trim() : `Question ${i + 1}`;
    out.push({
      id: `q${i + 1}`,
      header,
      question,
      options: options && options.length > 0 ? options : null,
      multiSelect: item.is_multi_select === true || item.multiSelect === true,
      allowOther: true,
      secret: false,
    });
  }
  return out;
}

/** Formats answers to an Antigravity `ask_question` fallback card as a clean follow-up user reply. */
export function acpAsyncQuestionReply(questions: readonly ChatQuestion[], answers: ChatAnswers | null): string | null {
  if (answers === null) return "Skipped.";
  const lines: string[] = [];
  for (const q of questions) {
    const picked = (answers[q.id] ?? []).map((v) => v.trim()).filter(Boolean);
    if (picked.length === 0) continue;
    lines.push(questions.length === 1 ? picked.join(", ") : `${q.question}: ${picked.join(", ")}`);
  }
  return lines.length > 0 ? lines.join("\n") : "Skipped.";
}

/** Structured tool_result payload matching Codex's shape so `askedModel` renders Q&A cards uniformly. */
export function acpQuestionToolOutput(questions: readonly ChatQuestion[], answers: ChatAnswers | null): { answers: Record<string, { answers: string[] }> } {
  const out: Record<string, { answers: string[] }> = {};
  if (!answers) return { answers: out };
  for (const q of questions) {
    const picked = (answers[q.id] ?? []).map((v) => v.trim()).filter(Boolean);
    if (picked.length > 0) out[q.id] = { answers: picked };
  }
  return { answers: out };
}

export interface AcpElicitationOption {
  label: string;
  value: string;
  description?: string;
  recommended?: boolean;
}

export interface AcpElicitationField {
  key: string;
  otherKey?: string;
  kind: "choice" | "choices" | "text" | "boolean" | "number" | "integer";
  options: AcpElicitationOption[];
}

function parseAcpElicitationOptions(schema: Json): AcpElicitationOption[] {
  const items = isObject(schema.items) ? schema.items : null;
  const oneOf = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(items?.anyOf) ? items.anyOf : Array.isArray(items?.oneOf) ? items.oneOf : null;
  const cleanLabel = (raw: string): { label: string; recommended: boolean } => {
    const trimmed = raw.trim();
    const recommended = /^\(recommended\)\s*/i.test(trimmed);
    return { label: trimmed.replace(/^\(recommended\)\s*/i, "").trim(), recommended };
  };
  if (oneOf) {
    const opts: AcpElicitationOption[] = [];
    for (const entry of oneOf) {
      if (!isObject(entry) || typeof entry.const !== "string") continue;
      const rawTitle = typeof entry.title === "string" && entry.title.trim() ? entry.title : entry.const;
      const { label, recommended } = cleanLabel(rawTitle);
      if (!label) continue;
      opts.push({
        label,
        value: entry.const,
        ...(typeof entry.description === "string" && entry.description.trim() ? { description: entry.description.trim() } : {}),
        ...(recommended ? { recommended: true } : {}),
      });
    }
    return opts;
  }
  const values = Array.isArray(schema.enum) ? schema.enum : Array.isArray(items?.enum) ? items.enum : [];
  const names = Array.isArray(schema.enumNames) ? schema.enumNames : Array.isArray(items?.enumNames) ? items.enumNames : [];
  const opts: AcpElicitationOption[] = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (typeof value !== "string") continue;
    const rawName = typeof names[i] === "string" && (names[i] as string).trim() ? (names[i] as string) : value;
    const { label, recommended } = cleanLabel(rawName);
    if (!label) continue;
    opts.push({ label, value, ...(recommended ? { recommended: true } : {}) });
  }
  return opts;
}

/**
 * Parses Antigravity's native ACP `elicitation/create` params into Feynest
 * `ChatQuestion[]` plus field-encoding metadata. Folds each `qN_other` field
 * into question `qN` as `allowOther: true` and keeps option wire values (`"1"`).
 */
export function parseAcpElicitation(params: Json): { questions: ChatQuestion[]; fields: AcpElicitationField[] } | null {
  const schema = isObject(params.requestedSchema) ? params.requestedSchema : isObject(params.schema) ? params.schema : null;
  const properties = schema && isObject(schema.properties) ? schema.properties : null;
  if (!properties) return null;
  const propKeys = Object.keys(properties);
  const foldedOtherKeys = new Set<string>();
  for (const key of propKeys) {
    if (key.endsWith("_other")) {
      const base = key.slice(0, -"_other".length);
      if (base && base in properties) foldedOtherKeys.add(key);
    }
  }
  const questions: ChatQuestion[] = [];
  const fields: AcpElicitationField[] = [];
  let qIndex = 0;
  for (const key of propKeys) {
    if (foldedOtherKeys.has(key)) continue;
    const prop = properties[key];
    if (!isObject(prop)) continue;
    const options = parseAcpElicitationOptions(prop);
    const otherKey = `${key}_other` in properties ? `${key}_other` : undefined;
    const kind: AcpElicitationField["kind"] =
      prop.type === "array"
        ? "choices"
        : options.length > 0
          ? "choice"
          : prop.type === "boolean"
            ? "boolean"
            : prop.type === "integer"
              ? "integer"
              : prop.type === "number"
                ? "number"
                : "text";
    qIndex += 1;
    const title = typeof prop.title === "string" && prop.title.trim() ? prop.title.trim() : "";
    const description = typeof prop.description === "string" && prop.description.trim() ? prop.description.trim() : "";
    const questionText = title || description || key;
    const why = title && description && description !== title ? description : undefined;
    const header = `Question ${qIndex}`;
    const chatOptions =
      kind === "boolean"
        ? [{ label: "Yes" }, { label: "No" }]
        : kind === "choice" || kind === "choices"
          ? options.map((o) => ({
              label: o.label,
              ...(o.description ? { description: o.description } : {}),
              ...(o.recommended ? { recommended: true } : {}),
            }))
          : null;
    questions.push({
      id: key,
      header,
      question: questionText,
      ...(why ? { why } : {}),
      options: chatOptions && chatOptions.length > 0 ? chatOptions : null,
      multiSelect: kind === "choices",
      allowOther: Boolean(otherKey) || kind === "text",
      secret: false,
    });
    fields.push({ key, ...(otherKey ? { otherKey } : {}), kind, options });
  }
  if (questions.length === 0) return null;
  return { questions, fields };
}

/**
 * Detects plain-text fallback question echoes agy writes into the chat stream
 * (`- [1] Option`) when `FallbackQuestionFormToChat` triggers, matched by the
 * first question's text plus numbered bracket options so normal prose is never dropped.
 */
export function isAcpFallbackQuestionText(text: string, questions: readonly ChatQuestion[]): boolean {
  const first = questions[0]?.question?.trim();
  if (!first) return false;
  return text.includes(first) && /^\s*-\s*\[\d+\]\s+/m.test(text);
}

/** Encodes user answers back into an ACP `elicitation/create` JSON-RPC result. */
export function acpElicitationResponse(
  fields: readonly AcpElicitationField[],
  answers: ChatAnswers | null,
): { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> } {
  if (answers === null) return { action: "decline" };
  const content: Record<string, unknown> = {};
  for (const f of fields) {
    const rawPicked = (answers[f.key] ?? []).map((v) => v.trim()).filter(Boolean);
    if (rawPicked.length === 0) continue;
    if (f.kind === "choice") {
      const first = rawPicked[0];
      const match = f.options.find((o) => o.label === first || o.value === first);
      if (match) {
        content[f.key] = match.value;
      } else if (f.otherKey) {
        content[f.otherKey] = first;
      } else {
        content[f.key] = first;
      }
      continue;
    }
    if (f.kind === "choices") {
      const matchedValues: string[] = [];
      const customTexts: string[] = [];
      for (const item of rawPicked) {
        const match = f.options.find((o) => o.label === item || o.value === item);
        if (match) matchedValues.push(match.value);
        else customTexts.push(item);
      }
      if (matchedValues.length > 0) content[f.key] = matchedValues;
      if (customTexts.length > 0) {
        if (f.otherKey) content[f.otherKey] = customTexts.join(", ");
        else content[f.key] = [...matchedValues, ...customTexts];
      }
      continue;
    }
    if (f.kind === "boolean") {
      content[f.key] = rawPicked[0] === "Yes" || rawPicked[0].toLowerCase() === "true";
      continue;
    }
    if (f.kind === "integer" || f.kind === "number") {
      const n = f.kind === "integer" ? Number.parseInt(rawPicked[0], 10) : Number(rawPicked[0]);
      if (Number.isFinite(n)) content[f.key] = n;
      continue;
    }
    content[f.key] = rawPicked.join(", ");
  }
  return { action: "accept", content };
}

/** A tool's result as text: its content blocks' text, or a diff's path. */
function toolOutput(update: Json): string {
  const content = Array.isArray(update.content) ? update.content : [];
  const parts: string[] = [];
  for (const item of content) {
    if (!isObject(item)) continue;
    if (item.type === "content" && isObject(item.content) && typeof item.content.text === "string") parts.push(item.content.text);
    else if (item.type === "diff" && typeof item.path === "string") parts.push(`Edited ${item.path}`);
  }
  if (parts.length) return parts.join("\n");
  const raw = isObject(update.rawOutput) ? update.rawOutput : null;
  return typeof raw?.output === "string" ? raw.output : "";
}

function closeOpen(state: AcpStreamState): ChatEvent[] {
  const open = state.open;
  if (!open) return [];
  state.open = null;
  if (open.kind === "text" && open.text.trim()) state.lastReply = open.text;
  return [{ kind: "block_done", key: open.key, text: open.text }];
}

function closeUser(state: AcpStreamState): ChatEvent[] {
  const user = state.user;
  if (!user) return [];
  state.user = null;
  const settled = settleAcpSystemMessages(state, user.text, new Date().toISOString());
  return [{ kind: "user_message", id: user.id, text: user.text, at: "", ...(user.attachments.length ? { attachments: user.attachments } : {}) }, ...settled];
}

/** A file the person linked in a message, as the chat shows one sent with it. */
function linkedFile(content: Json): ChatAttachment | null {
  const uri = content.type === "resource_link" && typeof content.uri === "string" ? content.uri : isObject(content.resource) && typeof content.resource.uri === "string" ? content.resource.uri : null;
  if (!uri?.startsWith("file://")) return null;
  let filePath: string;
  try {
    filePath = decodeURI(uri.slice("file://".length));
  } catch {
    return null;
  }
  const name = typeof content.name === "string" && content.name ? content.name : baseName(filePath);
  return { name, path: filePath, kind: attachmentKind(name) };
}

/** The turn's end: open blocks close and tools still running settle. */
export function acpTurnEnded(state: AcpStreamState, outcome: "success" | "error" | "interrupted", error?: string): ChatEvent[] {
  const events = acpRootTurnEnded(state, outcome, error);
  const stream = subagentStream(state);
  for (const run of Object.values(stream.runs)) {
    if ((run.provider === "opencode" || run.provider === "acp") && run.observation.live) {
      events.push(...stream.emit({ id: run.id, observation: { live: false, trace: "partial", reason: "Parent prompt ended; child streaming ended" } }, [], new Date().toISOString()));
    }
  }
  return events;
}
function acpRootTurnEnded(state: AcpStreamState, outcome: "success" | "error" | "interrupted", error?: string): ChatEvent[] {
  const out = [...closeOpen(state), ...closeUser(state)];
  for (const [id, tool] of state.tools) {
    if (!tool.inputDone) out.push({ kind: "block_done", key: tool.key, input: tool.input });
    const asked = state.askedCalls.get(id);
    if (asked && !asked.settled) {
      const requestId = `${ACP_QUESTION_PREFIX}${id}`;
      if (!state.replaying && outcome === "success" && asked.questions.length > 0) {
        // Unified form/fallback lifecycle: if the ask_question call is still
        // unfinished when the turn ends cleanly, open (or upgrade) the fallback
        // afterTurn card right before turn_ended, and leave the thread card waiting.
        state.asyncQuestions.set(requestId, { toolCallId: id, questions: asked.questions });
        out.push({ kind: "question_request", requestId, questions: asked.questions, afterTurn: true, toolCallId: id });
        continue;
      }
      asked.settled = true;
      state.asyncQuestions.delete(requestId);
      if (!state.replaying && outcome !== "success") {
        out.push({ kind: "question_settled", requestId, outcome: "cancelled" });
      }
    }
    if (!tool.resulted && !asked?.answeredOutput) out.push({ kind: "tool_result", toolCallId: id, isError: outcome !== "success", output: "" });
  }
  state.tools.clear();
  state.inTurn = false;
  state.retrying = null;
  out.push({ kind: "turn_ended", outcome, ...(error ? { error } : {}) });
  return out;
}

/** Why a prompt's turn stopped, as the chat says it. */
export function acpStopOutcome(stopReason: unknown): { outcome: "success" | "error" | "interrupted"; error?: string } {
  switch (stopReason) {
    case "cancelled":
      return { outcome: "interrupted" };
    case "refusal":
      return { outcome: "error", error: "The model refused to continue." };
    case "max_tokens":
      return { outcome: "error", error: "The reply reached the model's output limit." };
    case "max_turn_requests":
      return { outcome: "error", error: "The turn reached its limit of model requests." };
    default:
      return { outcome: "success" };
  }
}

function startBlock(state: AcpStreamState, key: string, kind: "text" | "thinking"): ChatEvent[] {
  state.retrying = null;
  if (state.open?.key === key) return [];
  const out = [...closeOpen(state), ...closeUser(state)];
  state.open = { key, kind, text: "" };
  state.inTurn = true;
  out.push({ kind: "block_start", key, block: kind });
  return out;
}

/** One `session/update` as chat events. */
export function parseAcpUpdate(state: AcpStreamState, update: Json): ChatEvent[] {
  const normalized = acpSubagents(state, update, new Date().toISOString());
  if (normalized.child) return normalized.events;
  return [...parseAcpRootUpdate(state, update), ...normalized.events];
}
function parseAcpRootUpdate(state: AcpStreamState, update: Json): ChatEvent[] {
  const meta = isObject(update._meta) ? update._meta : {};
  if (isObject(meta["opencode/child-session"]) && ["usage_update", "session_info_update", "compaction_update", "available_commands_update"].includes(String(update.sessionUpdate))) return [];
  const marker = isObject(meta["opencode/compaction"]) ? meta["opencode/compaction"] as Json : null;
  if (marker) {
    if (marker.status === "completed") return [{ kind: "compacted" }];
    if (marker.status === "started") return [{ kind: "compaction", compaction: { status: "running" } }];
    if (marker.status === "failed") return [{ kind: "compaction", compaction: { status: "failed", error: isObject(marker.error) && typeof marker.error.message === "string" ? marker.error.message : "OpenCode could not compact the conversation." } }];
  }
  if ("opencode/retry" in meta) {
    const rawRetry = meta["opencode/retry"];
    if (isObject(rawRetry)) {
      const attempt =
        typeof rawRetry.attempt === "number" && Number.isFinite(rawRetry.attempt) && rawRetry.attempt > 0
          ? Math.floor(rawRetry.attempt)
          : (state.retrying?.attempt ?? 0) + 1;
      const dueAt =
        typeof rawRetry.nextRetryAt === "string" && Number.isFinite(Date.parse(rawRetry.nextRetryAt))
          ? rawRetry.nextRetryAt
          : undefined;
      const errObj = isObject(rawRetry.error) ? rawRetry.error : null;
      const error =
        typeof errObj?.message === "string" && errObj.message.trim()
          ? errObj.message.trim()
          : typeof rawRetry.message === "string" && rawRetry.message.trim()
            ? rawRetry.message.trim()
            : undefined;
      const failureKind: ChatFailureKind = (error ? failureKindOf(error) : null) ?? "server_or_network";
      state.retrying = { attempt, ...(error ? { error } : {}), failureKind };
      return [
        {
          kind: "retry",
          status: "waiting",
          source: "agent",
          attempt,
          ...(dueAt ? { dueAt } : {}),
          ...(error ? { error } : {}),
          failureKind,
        },
      ];
    }
    if (rawRetry === null && state.retrying) {
      // OpenCode sends `opencode/retry: null` right before launching the next attempt;
      // transition to `sending` instead of dropping to normal WorkingLine to avoid flicker.
      const prev = state.retrying;
      return [
        {
          kind: "retry",
          status: "sending",
          source: "agent",
          attempt: prev.attempt,
          ...(prev.error ? { error: prev.error } : {}),
          ...(prev.failureKind ? { failureKind: prev.failureKind } : {}),
        },
      ];
    }
    return [];
  }
  switch (update.sessionUpdate) {
    case "user_message_chunk": {
      // Only when a loaded session replays: the live message is the engine's own.
      const content = isObject(update.content) ? update.content : {};
      const text = typeof content.text === "string" ? content.text : "";
      const file = linkedFile(content);
      const out: ChatEvent[] = [];
      if (state.inTurn) out.push(...acpTurnEnded(state, "success"));
      state.retrying = null;
      const id =
        typeof update.messageId === "string"
          ? update.messageId
          : state.user
            ? state.user.id
            : `u${Date.now()}-${++state.userSeq}`;
      if (state.user && state.user.id !== id) out.push(...closeUser(state));
      state.asyncQuestions.clear();
      out.push(...closeOpen(state));
      const user = state.user ?? { id, text: "", attachments: [] };
      state.user = { ...user, text: user.text + text, attachments: file ? [...user.attachments, file] : user.attachments };
      return out;
    }
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const kind = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
      const text = isObject(update.content) && typeof update.content.text === "string" ? update.content.text : "";
      const key = `${kind === "text" ? "t" : "r"}-${typeof update.messageId === "string" ? update.messageId : "m"}`;
      const out = startBlock(state, key, kind);
      if (!text) return out;
      state.open!.text += text;
      out.push(kind === "text" ? { kind: "text_delta", key, text } : { kind: "thinking_delta", key, text });
      return out;
    }
    case "tool_call":
    case "tool_call_update": {
      state.retrying = null;
      const id = typeof update.toolCallId === "string" ? update.toolCallId : null;
      if (!id) return [];
      const out: ChatEvent[] = [];
      const status = update.status;
      const rawName = update.name ?? update.title;
      const input = isObject(update.rawInput) ? update.rawInput : null;
      let tool = state.tools.get(id);
      const rememberedAsk = state.askedCalls.get(id);
      // Late updates for a previously seen `ask_question` call (e.g. Turn 2 start after
      // the user answered) MUST NEVER open a second tool card or reopen the questionnaire.
      if (!tool && rememberedAsk) {
        if (status === "completed" || status === "failed") {
          const requestId = `${ACP_QUESTION_PREFIX}${id}`;
          const wasSettled = rememberedAsk.settled;
          rememberedAsk.settled = true;
          state.asyncQuestions.delete(requestId);
          if (!wasSettled) {
            if (!state.replaying) {
              out.push({ kind: "question_settled", requestId, outcome: status === "failed" ? "cancelled" : "answered" });
            }
            const output = toolOutput(update);
            out.push({ kind: "tool_result", toolCallId: id, isError: status === "failed", output: rememberedAsk.answeredOutput ?? output });
          } else if (status === "failed" && !rememberedAsk.answeredOutput) {
            out.push({ kind: "tool_result", toolCallId: id, isError: true, output: toolOutput(update) });
          }
        }
        return out;
      }
      if (!tool) {
        out.push(...closeOpen(state), ...closeUser(state));
        const resolvedName = acpToolName(rawName, update.kind, input ?? {});
        tool = { key: `tool-${id}`, inputDone: false, input: input ?? {}, resulted: false, name: resolvedName };
        state.tools.set(id, tool);
        state.inTurn = true;
        out.push({ kind: "block_start", key: tool.key, block: "tool", toolCallId: id, toolName: resolvedName });
      } else if (input) {
        tool.input = input;
      }
      // The card gets its input once the call is under way: before that it's only where it runs.
      if (!tool.inputDone && (status === "in_progress" || status === "completed" || status === "failed")) {
        tool.inputDone = true;
        const name = acpToolName(rawName, update.kind, tool.input);
        const cardInput = acpToolInput(rawName, tool.input);
        const calls = acpCodeCalls(tool.input);
        // What the card says it's about: the tools its code calls, or OpenCode's title for it.
        const about = calls.length > 1 ? calls.join(", ") : !name.startsWith("mcp__") && typeof update.title === "string" && !cardInput.command && !cardInput.code ? update.title : null;
        out.push({ kind: "block_done", key: tool.key, input: { ...cardInput, ...(about ? { description: about } : {}) } });
        // Remember Antigravity `ask_question` calls across turns. Never emit `question_request`
        // directly from the tool update: native `elicitation/create` opens it mid-turn, or
        // `acpTurnEnded` opens the `afterTurn` fallback card only if still unfinished at turn end.
        if (name === "ask_question") {
          const questions = acpQuestions(cardInput);
          const alreadyFinished = status === "completed" || status === "failed";
          state.askedCalls.set(id, {
            key: tool.key,
            toolCallId: id,
            questions,
            settled: alreadyFinished || state.replaying,
          });
        }
      }
      out.push(...terminalLinks(state, id, update));
      if (!tool.resulted && (status === "completed" || status === "failed")) {
        tool.resulted = true;
        const asked = state.askedCalls.get(id);
        const output = toolOutput(update);
        if (asked) {
          const requestId = `${ACP_QUESTION_PREFIX}${id}`;
          const wasSettled = asked.settled;
          asked.settled = true;
          state.asyncQuestions.delete(requestId);
          if (!wasSettled && !state.replaying) {
            out.push({ kind: "question_settled", requestId, outcome: status === "failed" ? "cancelled" : "answered" });
          }
          if (!asked.answeredOutput || status === "failed") {
            out.push({ kind: "tool_result", toolCallId: id, isError: status === "failed", output: asked.answeredOutput ?? output });
          }
        } else {
          out.push({ kind: "tool_result", toolCallId: id, isError: status === "failed", output });
        }
        const shell = status === "completed" ? acpBackgroundShell(output) : null;
        if (shell) {
          const command = typeof tool.input.command === "string" && tool.input.command ? tool.input.command : typeof update.title === "string" ? update.title : shell.id;
          out.push({ kind: "job", job: { id: shell.id, kind: "shell", name: command, state: "running", canStop: false, toolCallId: id, ...(shell.outputFile ? { outputFile: shell.outputFile } : {}) } });
        }
      }
      return out;
    }
    case "plan": {
      const entries = Array.isArray(update.entries) ? update.entries : [];
      const steps: PlanStep[] = entries.filter(isObject).map((e) => ({
        text: typeof e.content === "string" ? e.content : "",
        status: e.status === "completed" ? "done" : e.status === "in_progress" ? "active" : "pending",
      }));
      return [{ kind: "plan", steps }];
    }
    case "available_commands_update":
      return [{ kind: "context_controls", controls: { compact: advertisedCompact(update.availableCommands) } }];
    case "compaction_update": {
      const status = update.status;
      if (status === "completed") return [{ kind: "compacted" }];
      if (status === "started" || status === "running") return [{ kind: "compaction", compaction: { status: "running" } }];
      if (status === "failed") return [{ kind: "compaction", compaction: { status: "failed", error: "OpenCode could not compact the conversation." } }];
      return [];
    }
    case "usage_update":
      return typeof update.used === "number" ? [{ kind: "context", used: update.used, ...(typeof update.size === "number" ? { window: update.size } : {}) }] : [];
    default:
      return [];
  }
}

/** Ties a tool call to the terminals Feynest runs that its content names, each once. */
function terminalLinks(state: AcpStreamState, toolCallId: string, update: Json): ChatEvent[] {
  const out: ChatEvent[] = [];
  for (const item of Array.isArray(update.content) ? update.content : []) {
    if (!isObject(item) || item.type !== "terminal" || typeof item.terminalId !== "string") continue;
    if (!state.terminals.has(item.terminalId) || state.terminals.get(item.terminalId) === toolCallId) continue;
    state.terminals.set(item.terminalId, toolCallId);
    out.push({ kind: "job", job: { id: item.terminalId, toolCallId } });
  }
  return out;
}

/** OpenCode's shell ids, as its tool names them. */
const SHELL_ID = /^sh_[A-Za-z0-9]{1,100}$/;

/**
 * OpenCode's answer when its shell tool leaves a command running: the
 * shell's id, and the file its output streams to when that is OpenCode's
 * own shell folder (`…/opencode/shell/<project>/<id>.out`), nothing else.
 */
export function acpBackgroundShell(output: string): { id: string; outputFile?: string } | null {
  const started = /Command moved to the background \(shell ID: (sh_[A-Za-z0-9]+)\)/.exec(output);
  if (!started || !SHELL_ID.test(started[1])) return null;
  const id = started[1];
  const file = /Output is streaming to: (\S[^\n]*)/.exec(output)?.[1]?.trim();
  const ours = file && file.startsWith("/") && !file.includes("/../") && file.endsWith(`/opencode/shell/${file.split("/").at(-2)}/${id}.out`);
  return { id, ...(ours ? { outputFile: file } : {}) };
}

/**
 * How one of OpenCode's background shells ended, from the message OpenCode
 * gives its model when it does (a `synthetic` session message whose
 * metadata says `source: "shell"`). Null for anything else or a shell
 * still running.
 */
export function acpShellEnded(data: unknown): ChatJobPatch | null {
  let message: unknown = data;
  if (typeof data === "string") {
    try {
      message = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!isObject(message) || !isObject(message.metadata)) return null;
  const meta = message.metadata;
  if (meta.source !== "shell" || typeof meta.shellID !== "string" || !SHELL_ID.test(meta.shellID)) return null;
  const exitCode = typeof meta.exit === "number" ? meta.exit : null;
  let state: ChatJobState;
  if (meta.state === "completed") state = exitCode === null || exitCode === 0 ? "done" : "failed";
  else if (meta.state === "error") state = "failed";
  else if (meta.state === "cancelled") state = "stopped";
  else return null;
  const text = typeof message.text === "string" ? message.text : "";
  const body = text.replace(/^<shell\b[^>]*>\n?/, "").replace(/\n?<\/shell>\s*$/, "");
  const last = body.split("\n").map((l) => l.trim()).filter(Boolean).at(-1);
  return { id: meta.shellID, state, exitCode, ...(last ? { summary: last.slice(0, 200) } : {}) };
}

/** A permission ask as an approval card: the tool, what it would do, and its call. */
export function parseAcpPermission(state: AcpStreamState, rpcId: number | string, params: Json): ChatEvent[] {
  const call = isObject(params.toolCall) ? params.toolCall : {};
  const input = isObject(call.rawInput) ? call.rawInput : {};
  const options = (Array.isArray(params.options) ? params.options : [])
    .filter(isObject)
    .filter((o): o is Json & { optionId: string; kind: string } => typeof o.optionId === "string" && typeof o.kind === "string")
    .map((o) => ({ optionId: o.optionId, kind: o.kind }));
  const requestId = `${ACP_PERMISSION_PREFIX}${rpcId}`;
  state.permissions.set(requestId, { rpcId, options });
  const rawName = call.name ?? call.title;
  const toolName = acpToolName(rawName, call.kind, input);
  const cardInput = acpToolInput(rawName, input);
  return [
    ...closeOpen(state),
    {
      kind: "approval_request",
      requestId,
      toolName,
      input: { ...cardInput, ...(typeof call.title === "string" && !cardInput.command ? { description: call.title } : {}) },
      ...(typeof call.toolCallId === "string" ? { toolCallId: call.toolCallId } : {}),
    },
  ];
}

/** The answer to a permission ask: the option of the kind the person picked, or cancelled when none fits. */
export function acpPermissionOutcome(options: readonly AcpPermissionOption[], decision: ApprovalDecision): Json {
  const wanted = decision === "allow_always" ? ["allow_always", "allow_once"] : decision === "allow_once" ? ["allow_once"] : ["reject_once", "reject_always"];
  for (const kind of wanted) {
    const option = options.find((o) => o.kind === kind);
    if (option) return { outcome: { outcome: "selected", optionId: option.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

/** Legacy ACP v1 session capability fields returned on session/new or session/load. */
export interface AcpLegacySessionState {
  modes?: {
    currentModeId?: unknown;
    availableModes?: unknown;
  };
  models?: {
    currentModelId?: unknown;
    availableModels?: unknown;
  };
}

/** Flattens both flat and grouped (`{ group, options }`) ACP v2 select option lists. */
function flattenConfigChoices(rawOptions: unknown): Array<Json & { value: string }> {
  if (!Array.isArray(rawOptions)) return [];
  const out: Array<Json & { value: string }> = [];
  for (const entry of rawOptions) {
    if (!isObject(entry)) continue;
    if (typeof entry.value === "string") {
      out.push(entry as Json & { value: string });
      continue;
    }
    if (Array.isArray(entry.options)) {
      for (const nested of entry.options) {
        if (isObject(nested) && typeof nested.value === "string") {
          out.push(nested as Json & { value: string });
        }
      }
    }
  }
  return out;
}

/**
 * What the session offers to choose, from ACP v2 `configOptions` with fallback
 * to ACP v1 `modes` / `models`: models, modes, efforts, and current settings.
 * OpenCode lists the efforts of the model in use only (none for a model without
 * them), so each model's are what was seen while it was in use: `knownEfforts`,
 * which this adds to.
 */
export function acpCapabilities(
  configOptions: unknown,
  knownEfforts: Map<string, string[]> = new Map(),
  legacy?: AcpLegacySessionState | null,
): { models: ChatModelOption[]; modes: ChatModeOption[]; settings: ChatSettings } {
  const options = (Array.isArray(configOptions) ? configOptions : []).filter(isObject);
  const select = (category: string) => options.find((o) => o.category === category || o.id === category);
  const choices = (o: Json | undefined) => flattenConfigChoices(o?.options);
  const model = select("model");
  const effort = select("thought_level") ?? select("effort");
  const mode = select("mode");
  const current = (o: Json | undefined) => (typeof o?.currentValue === "string" ? o.currentValue : null);

  const efforts = choices(effort).map((c) => c.value).filter((v) => v !== "default");
  const currentModel = current(model) ?? (typeof legacy?.models?.currentModelId === "string" ? legacy.models.currentModelId : null);
  if (currentModel && effort) knownEfforts.set(currentModel, efforts);

  const v2Models = choices(model).map((c) => {
    const name = typeof c.name === "string" ? c.name : c.value;
    return { id: c.value, label: name, short: name.replace(/^[^/]+\//, ""), efforts: knownEfforts.get(c.value) ?? [], ...(c.value === currentModel ? { isDefault: true } : {}) };
  });
  const legacyModels = v2Models.length > 0 || !Array.isArray(legacy?.models?.availableModels)
    ? []
    : legacy.models.availableModels
        .filter(isObject)
        .filter((m): m is Json & { modelId: string } => typeof m.modelId === "string")
        .map((m) => {
          const name = typeof m.name === "string" ? m.name : m.modelId;
          return {
            id: m.modelId,
            label: name,
            short: name.replace(/^[^/]+\//, ""),
            ...(typeof m.description === "string" ? { description: m.description } : {}),
            efforts: knownEfforts.get(m.modelId) ?? [],
            ...(m.modelId === currentModel ? { isDefault: true } : {}),
          };
        });

  const v2Modes = choices(mode).map((c) => ({ id: c.value, label: typeof c.name === "string" ? c.name : c.value, ...(typeof c.description === "string" ? { description: c.description } : {}) }));
  const legacyModes = v2Modes.length > 0 || !Array.isArray(legacy?.modes?.availableModes)
    ? []
    : legacy.modes.availableModes
        .filter(isObject)
        .filter((m): m is Json & { id: string } => typeof m.id === "string")
        .map((m) => ({
          id: m.id,
          label: typeof m.name === "string" ? m.name : m.id,
          ...(typeof m.description === "string" ? { description: m.description } : {}),
        }));

  const currentMode = current(mode) ?? (typeof legacy?.modes?.currentModeId === "string" ? legacy.modes.currentModeId : null);
  const effortNow = current(effort);
  return {
    models: v2Models.length > 0 ? v2Models : legacyModels,
    modes: v2Modes.length > 0 ? v2Modes : legacyModes,
    settings: { model: currentModel, effort: effortNow === "default" ? null : effortNow, mode: currentMode },
  };
}

/**
 * The config options a change sets, as OpenCode names them, model first
 * (it decides which efforts there are). One the session doesn't have now
 * (an effort, on a model without them) isn't set.
 */
export function acpConfigChanges(configOptions: unknown, change: Partial<ChatSettings>): Array<{ configId: string; value: string }> {
  const options = (Array.isArray(configOptions) ? configOptions : []).filter(isObject);
  const idOf = (...categories: string[]) => {
    const o = options.find((x) => categories.includes(x.category as string) || categories.includes(x.id as string));
    return typeof o?.id === "string" ? o.id : null;
  };
  const out: Array<{ configId: string; value: string }> = [];
  const add = (id: string | null, value: string) => {
    if (id) out.push({ configId: id, value });
  };
  if (change.model) add(idOf("model"), change.model);
  if (change.effort !== undefined) add(idOf("thought_level", "effort"), change.effort ?? "default");
  if (change.mode) add(idOf("mode"), change.mode);
  return out;
}

/** The person's message as an ACP prompt: the text, then each file as a link to it. */
export function acpPrompt(text: string, attachments: readonly ChatAttachment[] = []): Json[] {
  return [
    ...(text.trim() ? [{ type: "text", text }] : []),
    ...attachments.map((a) => ({ type: "resource_link", uri: `file://${encodeURI(a.path)}`, name: a.name })),
  ];
}
