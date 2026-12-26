import { spawn as spawnChild } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  HOST_AGENT_ALLOWED_SAFE_MODES,
  HOST_AGENT_SAFE_MODES,
  HOST_SCHEMA_V1,
  isHostAgentType,
  isValidHostAgentId,
  type HostAgentDetailV1,
  type HostAgentMessageSummaryV1,
  type HostAgentOpenAskV1,
  type HostAgentSessionV1,
  type HostAgentStatus,
  type HostAgentType,
  type HostAnswerAgentRequest,
  type HostSendAgentMessageRequest,
  type HostStartAgentRequest,
} from "../shared/host-contract";
import type { ApprovalDecision, ChatAnswers, ChatAttachment, ChatEvent, SettleAskResult } from "../shared/chat-events";
import { EMPTY_TRANSCRIPT, reduceChat, type ChatTranscript, type OpenAsk } from "../shared/chat-transcript";
import {
  ChatEngine,
  chatAgentCommand,
  chatSettingsChange,
  type ChatLaunch,
  type ChatStartRequest,
} from "../electron/manager-chat/chat-engine";
import type { SpawnFn } from "../electron/manager-chat/drivers";
import type { BridgeChat } from "../electron/mobile-bridge/bridge";

const MAX_NAME_CHARS = 80;
const MAX_PROMPT_CHARS = 32 * 1024;
const MAX_NOTE_CHARS = 2000;
const MAX_DETAIL_MESSAGES = 50;
const MAX_MESSAGE_TEXT_CHARS = 8000;
const MAX_PREVIEW_CHARS = 300;
const MAX_ERROR_CHARS = 500;
const MAX_PERSISTED_EVENTS = 400;
const MAX_EVENT_JSON_BYTES = 16 * 1024;
const MAX_TRANSCRIPT_FILE_BYTES = 512 * 1024;
const MAX_SESSIONS = 100;

const START_KEYS = new Set([
  "agent",
  "cwd",
  "name",
  "prompt",
  "model",
  "effort",
  "mode",
  "allowFullAccess",
  "sessionId",
]);
const MESSAGE_KEYS = new Set(["text"]);
const ANSWER_KEYS = new Set(["requestId", "kind", "decision", "note", "answers"]);
const APPROVAL_DECISIONS = new Set<ApprovalDecision>(["allow_once", "allow_always", "deny"]);

interface PersistedSessionRecord {
  sessionKey: string;
  agent: HostAgentType;
  cwd: string;
  name: string;
  mode: string;
  model: string | null;
  effort: string | null;
  providerSessionId: string | null;
  lastReplyPreview: string | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface HostAgentManagerDeps {
  hostDir: string;
  hostId: string;
  authorizeFolder: (cwd: string) => string;
  refreshFolders?: () => void;
  spawn?: SpawnFn;
  prepare?: (request: ChatStartRequest) => Promise<ChatLaunch>;
  stopTimeoutMs?: number;
  onEvent?: (sessionKey: string, event: ChatEvent) => void;
  onChanged?: () => void;
  log?: (line: string) => void;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isSafeSingleLine = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);

const clip = (value: string, max: number): string =>
  value.length <= max ? value : `${value.slice(0, Math.max(0, max - 3))}...`;

function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("Host sessions directory must be a real directory");
  }
  fs.chmodSync(dir, 0o700);
}

function writePrivateJson(file: string, value: unknown): void {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function defaultSpawn(command: string, args: readonly string[], options: Parameters<SpawnFn>[2]) {
  return spawnChild(command, [...args], { ...options, stdio: "pipe" });
}

function sanitizeHostEnv(hostId: string, sessionKey: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== "string") continue;
    if (key === "ELECTRON_RUN_AS_NODE") continue;
    env[key] = value;
  }
  env.FEYNEST_HOST_ID = hostId;
  env.FEYNEST_HOST_AGENT_ID = sessionKey;
  return env;
}

export function validateStartAgentInput(raw: unknown): HostStartAgentRequest {
  if (!isObject(raw)) throw new Error("Invalid start-agent request");
  for (const key of Object.keys(raw)) {
    if (!START_KEYS.has(key)) throw new Error(`Unknown start-agent field: ${key}`);
  }
  if (!isHostAgentType(raw.agent)) {
    throw new Error("Agent must be one of claude, codex, antigravity, or opencode");
  }
  if (!isSafeSingleLine(raw.cwd, 4096) || !path.isAbsolute(raw.cwd)) {
    throw new Error("Folder path must be an absolute path");
  }
  let name: string | undefined;
  if (raw.name !== undefined) {
    if (typeof raw.name !== "string") throw new Error("Invalid agent name");
    const trimmed = raw.name.trim();
    if (trimmed.length > 0) {
      if (!isSafeSingleLine(trimmed, MAX_NAME_CHARS)) throw new Error("Invalid agent name");
      name = trimmed;
    }
  }
  let prompt: string | undefined;
  if (raw.prompt !== undefined) {
    if (typeof raw.prompt !== "string" || raw.prompt.includes("\0") || raw.prompt.length > MAX_PROMPT_CHARS) {
      throw new Error("Prompt is too long or invalid");
    }
    const trimmed = raw.prompt.trim();
    if (trimmed.length > 0) prompt = trimmed;
  }
  const settings = chatSettingsChange({
    ...(raw.model !== undefined ? { model: raw.model } : {}),
    ...(raw.effort !== undefined ? { effort: raw.effort } : {}),
    ...(raw.mode !== undefined ? { mode: raw.mode } : {}),
  });
  if (!settings) throw new Error("Invalid model, effort, or mode setting");

  let allowFullAccess = false;
  if (raw.allowFullAccess !== undefined) {
    if (typeof raw.allowFullAccess !== "boolean") throw new Error("allowFullAccess must be boolean");
    allowFullAccess = raw.allowFullAccess;
  }
  const requestedMode = typeof settings.mode === "string" ? settings.mode : undefined;
  if (requestedMode !== undefined) {
    if (requestedMode === "full-access") {
      if (!allowFullAccess) {
        throw new Error("Full access mode is disabled by default and requires explicit opt-in");
      }
    } else if (!HOST_AGENT_ALLOWED_SAFE_MODES.includes(requestedMode)) {
      throw new Error("Unsupported agent permission mode");
    }
  }

  let sessionId: string | null | undefined;
  if (raw.sessionId !== undefined && raw.sessionId !== null) {
    if (!isSafeSingleLine(raw.sessionId, 200)) throw new Error("Invalid sessionId");
    sessionId = raw.sessionId;
  }

  return {
    agent: raw.agent,
    cwd: raw.cwd,
    ...(name ? { name } : {}),
    ...(prompt ? { prompt } : {}),
    ...(typeof settings.model === "string" ? { model: settings.model } : {}),
    ...(typeof settings.effort === "string" ? { effort: settings.effort } : {}),
    ...(requestedMode ? { mode: requestedMode } : {}),
    ...(allowFullAccess ? { allowFullAccess: true } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
}

export function validateAgentMessageInput(raw: unknown): HostSendAgentMessageRequest {
  if (!isObject(raw)) throw new Error("Invalid message payload");
  for (const key of Object.keys(raw)) {
    if (!MESSAGE_KEYS.has(key)) throw new Error(`Unknown message field: ${key}`);
  }
  if (typeof raw.text !== "string" || raw.text.includes("\0") || raw.text.length > MAX_PROMPT_CHARS) {
    throw new Error("Message text is required and must be bounded");
  }
  const trimmed = raw.text.trim();
  if (!trimmed) throw new Error("Message text cannot be empty");
  return { text: trimmed };
}

export function validateAnswerAgentInput(raw: unknown): HostAnswerAgentRequest {
  if (!isObject(raw)) throw new Error("Invalid answer payload");
  for (const key of Object.keys(raw)) {
    if (!ANSWER_KEYS.has(key)) throw new Error(`Unknown answer field: ${key}`);
  }
  if (!isSafeSingleLine(raw.requestId, 200)) throw new Error("Invalid requestId");
  if (raw.kind !== "approval" && raw.kind !== "question") throw new Error("Answer kind must be approval or question");
  if (raw.kind === "approval") {
    if (typeof raw.decision !== "string" || !APPROVAL_DECISIONS.has(raw.decision as ApprovalDecision)) {
      throw new Error("Invalid approval decision");
    }
    let note: string | undefined;
    if (raw.note !== undefined) {
      if (typeof raw.note !== "string" || raw.note.includes("\0") || raw.note.length > MAX_NOTE_CHARS) {
        throw new Error("Invalid approval note");
      }
      note = raw.note;
    }
    return { requestId: raw.requestId, kind: "approval", decision: raw.decision as ApprovalDecision, ...(note ? { note } : {}) };
  }
  if (raw.answers === null) {
    return { requestId: raw.requestId, kind: "question", answers: null };
  }
  if (!isObject(raw.answers)) throw new Error("Question answers must be an object or null");
  const entries = Object.entries(raw.answers);
  if (entries.length > 20) throw new Error("Too many question answers");
  const clean: Record<string, string | string[]> = {};
  for (const [key, value] of entries) {
    if (!key || key.length > 500 || key.includes("\0")) throw new Error("Invalid question key");
    if (typeof value === "string") {
      if (value.includes("\0") || value.length > 4000) throw new Error("Invalid answer text");
      clean[key] = value;
    } else if (Array.isArray(value) && value.length <= 20 && value.every((v) => typeof v === "string" && !v.includes("\0") && v.length <= 1000)) {
      clean[key] = value as string[];
    } else {
      throw new Error("Invalid answer value");
    }
  }
  return { requestId: raw.requestId, kind: "question", answers: clean };
}

function summarizeMessages(transcript: ChatTranscript): HostAgentMessageSummaryV1[] {
  const out: HostAgentMessageSummaryV1[] = [];
  for (const msg of transcript.messages) {
    if (msg.role === "user") {
      out.push({ id: msg.id, role: "user", text: clip(msg.text, MAX_MESSAGE_TEXT_CHARS), at: msg.at });
    } else if (msg.role === "assistant") {
      const textParts = msg.parts
        .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text" && p.text.trim().length > 0)
        .map((p) => p.text.trim());
      const text = textParts.join("\n\n") || (msg.error ? clip(msg.error, MAX_ERROR_CHARS) : "");
      if (text || msg.outcome) {
        out.push({
          id: msg.id,
          role: "assistant",
          text: clip(text, MAX_MESSAGE_TEXT_CHARS),
          ...(msg.outcome ? { outcome: msg.outcome } : {}),
        });
      }
    } else if (msg.role === "note" && msg.text) {
      out.push({ id: msg.id, role: "note", text: clip(msg.text, MAX_MESSAGE_TEXT_CHARS) });
    }
  }
  return out.slice(-MAX_DETAIL_MESSAGES);
}

function summarizeOpenAsks(transcript: ChatTranscript): HostAgentOpenAskV1[] {
  const out: HostAgentOpenAskV1[] = [];
  for (const approval of transcript.approvals) {
    let summary: string | undefined;
    if (isObject(approval.input)) {
      const candidate = approval.input.command ?? approval.input.file_path ?? approval.input.path ?? approval.input.description;
      if (typeof candidate === "string" && candidate.trim()) summary = clip(candidate.trim(), 240);
    }
    out.push({
      kind: "approval",
      requestId: approval.requestId,
      toolName: approval.toolName,
      ...(summary ? { summary } : {}),
    });
  }
  for (const question of transcript.questions) {
    out.push({
      kind: "question",
      requestId: question.requestId,
      questions: question.questions.map((q) => ({
        ...(q.header ? { header: q.header } : {}),
        question: q.question,
        ...(q.options ? { options: q.options.map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })) } : {}),
        ...(q.multiSelect ? { multiSelect: true } : {}),
      })),
    });
  }
  return out;
}

function boundEventForDisk(event: ChatEvent): ChatEvent | null {
  const raw = JSON.stringify(event);
  if (Buffer.byteLength(raw, "utf8") <= MAX_EVENT_JSON_BYTES) return event;
  if (event.kind === "text_delta" || event.kind === "thinking_delta") {
    return { ...event, text: clip(event.text, 4000) };
  }
  if (event.kind === "tool_result") {
    return { ...event, output: clip(event.output, 4000) };
  }
  if (event.kind === "user_message") {
    return { ...event, text: clip(event.text, 4000) };
  }
  return null;
}

export class HostAgentManager {
  readonly sessionsDir: string;
  private readonly indexFile: string;
  private readonly engine: ChatEngine;
  private readonly records = new Map<string, PersistedSessionRecord>();
  private readonly persistedEvents = new Map<string, ChatEvent[]>();
  private readonly stopTimeoutMs: number;
  private closing = false;

  constructor(private readonly deps: HostAgentManagerDeps) {
    this.sessionsDir = path.join(deps.hostDir, "sessions");
    ensurePrivateDir(this.sessionsDir);
    this.indexFile = path.join(this.sessionsDir, "index.json");
    this.stopTimeoutMs = deps.stopTimeoutMs ?? 1500;

    this.engine = new ChatEngine({
      spawn: deps.spawn ?? defaultSpawn,
      prepare:
        deps.prepare ??
        (async (request) => ({
          command: chatAgentCommand(request.agent),
          bridgeArgs: [],
          env: sanitizeHostEnv(deps.hostId, request.terminalId),
        })),
      onEvent: (sessionKey, event) => this.handleEngineEvent(sessionKey, event),
      onRuntime: () => {
        this.persistIndex();
        this.deps.onChanged?.();
      },
      onTurn: () => {
        this.persistIndex();
        this.deps.onChanged?.();
      },
      log: deps.log,
    });

    this.loadPersistedIndex();
  }

  private sessionTranscriptPath(sessionKey: string): string {
    if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent session key");
    return path.join(this.sessionsDir, `${sessionKey}.jsonl`);
  }

  private loadPersistedIndex(): void {
    try {
      const stat = fs.lstatSync(this.indexFile);
      if (!stat.isFile() || stat.isSymbolicLink()) return;
      const raw = JSON.parse(fs.readFileSync(this.indexFile, "utf8")) as unknown;
      if (!isObject(raw) || raw.schema !== HOST_SCHEMA_V1 || !Array.isArray(raw.sessions)) return;
      for (const item of raw.sessions) {
        if (!isObject(item)) continue;
        if (!isValidHostAgentId(item.sessionKey) || !isHostAgentType(item.agent)) continue;
        if (typeof item.cwd !== "string" || !path.isAbsolute(item.cwd)) continue;
        if (typeof item.name !== "string" || !item.name.trim()) continue;
        const mode = typeof item.mode === "string" && item.mode ? item.mode : HOST_AGENT_SAFE_MODES[item.agent];
        this.records.set(item.sessionKey, {
          sessionKey: item.sessionKey,
          agent: item.agent,
          cwd: item.cwd,
          name: clip(item.name.trim(), MAX_NAME_CHARS),
          mode,
          model: typeof item.model === "string" ? item.model : null,
          effort: typeof item.effort === "string" ? item.effort : null,
          providerSessionId: typeof item.providerSessionId === "string" ? item.providerSessionId : null,
          lastReplyPreview: typeof item.lastReplyPreview === "string" ? clip(item.lastReplyPreview, MAX_PREVIEW_CHARS) : null,
          lastError: typeof item.lastError === "string" ? clip(item.lastError, MAX_ERROR_CHARS) : null,
          createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
          updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.deps.log?.(`[host-agents] could not read index: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private persistIndex(): void {
    const sessions = [...this.records.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSIONS);
    try {
      writePrivateJson(this.indexFile, { schema: HOST_SCHEMA_V1, sessions });
    } catch (error) {
      this.deps.log?.(`[host-agents] could not save index: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private readPersistedEvents(sessionKey: string): ChatEvent[] {
    const cached = this.persistedEvents.get(sessionKey);
    if (cached) return cached;
    const file = this.sessionTranscriptPath(sessionKey);
    const loaded: ChatEvent[] = [];
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_TRANSCRIPT_FILE_BYTES * 2) return [];
      const lines = fs.readFileSync(file, "utf8").split("\n");
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as ChatEvent;
          if (parsed && typeof parsed === "object" && typeof (parsed as { kind?: unknown }).kind === "string") {
            loaded.push(parsed);
          }
        } catch {
          // Ignore partial line on crash recovery.
        }
      }
    } catch {
      return [];
    }
    const bounded = loaded.slice(-MAX_PERSISTED_EVENTS);
    this.persistedEvents.set(sessionKey, bounded);
    return bounded;
  }

  private appendPersistedEvent(sessionKey: string, event: ChatEvent): void {
    const safeEvent = boundEventForDisk(event);
    if (!safeEvent) return;
    const list = this.persistedEvents.get(sessionKey) ?? this.readPersistedEvents(sessionKey);
    list.push(safeEvent);
    if (list.length > MAX_PERSISTED_EVENTS) {
      list.splice(0, list.length - MAX_PERSISTED_EVENTS);
    }
    this.persistedEvents.set(sessionKey, list);
    const file = this.sessionTranscriptPath(sessionKey);
    try {
      if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) return;
      const line = `${JSON.stringify(safeEvent)}\n`;
      const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
      if (size + Buffer.byteLength(line, "utf8") > MAX_TRANSCRIPT_FILE_BYTES) {
        const tmp = `${file}.${randomUUID()}.tmp`;
        const compact = `${list.slice(-Math.floor(MAX_PERSISTED_EVENTS / 2)).map((e) => JSON.stringify(e)).join("\n")}\n`;
        try {
          const fd = fs.openSync(tmp, "wx", 0o600);
          try {
            fs.writeFileSync(fd, compact);
          } finally {
            fs.closeSync(fd);
          }
          fs.renameSync(tmp, file);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      } else {
        const fd = fs.openSync(file, "a", 0o600);
        try {
          fs.writeFileSync(fd, line);
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch (error) {
      this.deps.log?.(`[host-agents] transcript write failed for ${sessionKey}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private handleEngineEvent(sessionKey: string, event: ChatEvent): void {
    const record = this.records.get(sessionKey);
    if (!record) return;
    record.updatedAt = Date.now();
    if (event.kind === "session") {
      record.providerSessionId = event.sessionId;
    } else if (event.kind === "settings") {
      if (event.settings.model) record.model = event.settings.model;
      if (event.settings.mode) record.mode = event.settings.mode;
      if (event.settings.effort) record.effort = event.settings.effort;
    } else if (event.kind === "exited" && event.error) {
      record.lastError = clip(event.error, MAX_ERROR_CHARS);
    } else if (event.kind === "turn_ended") {
      if (event.outcome === "error" && event.error) {
        record.lastError = clip(event.error, MAX_ERROR_CHARS);
      } else if (event.outcome === "success") {
        record.lastError = null;
      }
      const reply = this.engine.lastAssistantReply(sessionKey);
      if (reply?.text) record.lastReplyPreview = clip(reply.text, MAX_PREVIEW_CHARS);
    } else if (event.kind === "started") {
      record.lastError = null;
    }
    this.appendPersistedEvent(sessionKey, event);
    if (
      event.kind === "session" ||
      event.kind === "turn_ended" ||
      event.kind === "exited" ||
      event.kind === "approval_request" ||
      event.kind === "question_request" ||
      event.kind === "approval_settled" ||
      event.kind === "question_settled"
    ) {
      this.persistIndex();
      this.deps.onChanged?.();
    }
    this.deps.onEvent?.(sessionKey, event);
  }

  private toSessionView(record: PersistedSessionRecord): HostAgentSessionV1 {
    const running = this.engine.isRunning(record.sessionKey);
    const transcript = running ? this.engine.transcriptOf(record.sessionKey) : null;
    const busy = running && this.engine.isBusy(record.sessionKey);
    const openAsksCount = transcript ? transcript.approvals.length + transcript.questions.length : 0;
    const liveMode = running ? this.engine.modeOf(record.sessionKey) : null;
    const liveSessionId = running ? this.engine.sessionIdOf(record.sessionKey) : null;
    const liveReply = running ? this.engine.lastAssistantReply(record.sessionKey)?.text ?? null : null;
    const lastError = transcript?.failure ?? record.lastError;
    let status: HostAgentStatus;
    if (!running) {
      status = lastError ? "error" : "stopped";
    } else if (openAsksCount > 0) {
      status = "waiting";
    } else if (busy) {
      status = "running";
    } else {
      status = "idle";
    }
    return {
      schema: HOST_SCHEMA_V1,
      sessionKey: record.sessionKey,
      agent: record.agent,
      cwd: record.cwd,
      name: record.name,
      status,
      running,
      busy,
      mode: liveMode || record.mode,
      model: transcript?.settings.model ?? transcript?.model ?? record.model,
      providerSessionId: liveSessionId ?? record.providerSessionId,
      openAsksCount,
      lastReplyPreview: liveReply ? clip(liveReply, MAX_PREVIEW_CHARS) : record.lastReplyPreview,
      lastError: lastError ? clip(lastError, MAX_ERROR_CHARS) : null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  activeCount(): number {
    let count = 0;
    for (const key of this.records.keys()) {
      if (this.engine.isRunning(key)) count += 1;
    }
    return count;
  }

  listAgents(): HostAgentSessionV1[] {
    return [...this.records.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((record) => this.toSessionView(record));
  }

  getAgent(sessionKey: string): HostAgentSessionV1 | null {
    if (!isValidHostAgentId(sessionKey)) return null;
    const record = this.records.get(sessionKey);
    return record ? this.toSessionView(record) : null;
  }

  getAgentDetail(sessionKey: string): HostAgentDetailV1 | null {
    if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
    const record = this.records.get(sessionKey);
    if (!record) return null;
    const live = this.engine.transcriptOf(sessionKey);
    const transcript = live ?? this.readPersistedEvents(sessionKey).reduce(reduceChat, EMPTY_TRANSCRIPT);
    return {
      session: this.toSessionView(record),
      openAsks: this.engine.isRunning(sessionKey) ? summarizeOpenAsks(transcript) : [],
      messages: summarizeMessages(transcript),
    };
  }

  async startAgent(raw: unknown): Promise<HostAgentSessionV1> {
    if (this.closing) throw new Error("Host is stopping");
    const input = validateStartAgentInput(raw);
    this.deps.refreshFolders?.();
    const authorizedCwd = this.deps.authorizeFolder(input.cwd);
    const mode = input.mode ?? HOST_AGENT_SAFE_MODES[input.agent];
    const now = Date.now();
    const sessionKey = `host-${randomUUID()}`;
    const defaultName = `${input.agent} (${path.basename(authorizedCwd) || "folder"})`;
    const record: PersistedSessionRecord = {
      sessionKey,
      agent: input.agent,
      cwd: authorizedCwd,
      name: input.name ?? clip(defaultName, MAX_NAME_CHARS),
      mode,
      model: input.model ?? null,
      effort: input.effort ?? null,
      providerSessionId: input.sessionId ?? null,
      lastReplyPreview: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(sessionKey, record);
    this.persistIndex();

    await this.engine.start({
      terminalId: sessionKey,
      agent: input.agent,
      cwd: authorizedCwd,
      sessionId: input.sessionId ?? null,
      fullAccess: mode === "full-access" && input.allowFullAccess === true,
    });

    if (this.engine.isRunning(sessionKey)) {
      this.engine.configure(sessionKey, {
        mode,
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
      });
      if (input.prompt) {
        this.engine.send(sessionKey, input.prompt);
      }
    }

    this.persistIndex();
    this.deps.onChanged?.();
    return this.toSessionView(record);
  }

  async wakeAgent(sessionKey: string): Promise<HostAgentSessionV1> {
    if (this.closing) throw new Error("Host is stopping");
    if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
    const record = this.records.get(sessionKey);
    if (!record) throw new Error("Unknown agent session");
    if (this.engine.isRunning(sessionKey)) return this.toSessionView(record);

    this.deps.refreshFolders?.();
    const authorizedCwd = this.deps.authorizeFolder(record.cwd);
    const safeMode = HOST_AGENT_ALLOWED_SAFE_MODES.includes(record.mode)
      ? record.mode
      : HOST_AGENT_SAFE_MODES[record.agent];
    record.mode = safeMode;
    record.updatedAt = Date.now();
    await this.engine.start({
      terminalId: sessionKey,
      agent: record.agent,
      cwd: authorizedCwd,
      sessionId: record.providerSessionId,
      fullAccess: false,
    });
    if (this.engine.isRunning(sessionKey)) {
      this.engine.configure(sessionKey, {
        mode: safeMode,
        ...(record.model ? { model: record.model } : {}),
        ...(record.effort ? { effort: record.effort } : {}),
      });
    }
    this.persistIndex();
    this.deps.onChanged?.();
    return this.toSessionView(record);
  }

  async sendMessage(sessionKey: string, raw: unknown): Promise<HostAgentSessionV1> {
    if (this.closing) throw new Error("Host is stopping");
    if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
    const { text } = validateAgentMessageInput(raw);
    const record = this.records.get(sessionKey);
    if (!record) throw new Error("Unknown agent session");
    if (!this.engine.isRunning(sessionKey)) {
      await this.wakeAgent(sessionKey);
    }
    const sent = this.engine.send(sessionKey, text);
    if (!sent) throw new Error("Agent session is not running");
    record.updatedAt = Date.now();
    this.persistIndex();
    this.deps.onChanged?.();
    return this.toSessionView(record);
  }

  answerAgent(sessionKey: string, raw: unknown): { result: SettleAskResult; session: HostAgentSessionV1 } {
    if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
    const input = validateAnswerAgentInput(raw);
    const record = this.records.get(sessionKey);
    if (!record) throw new Error("Unknown agent session");
    if (!this.engine.isRunning(sessionKey)) throw new Error("Agent session is not running");
    const result: SettleAskResult =
      input.kind === "approval"
        ? this.engine.answer(sessionKey, input.requestId, input.decision!, input.note)
        : this.engine.answerQuestion(sessionKey, input.requestId, (input.answers ?? null) as ChatAnswers | null);
    record.updatedAt = Date.now();
    this.persistIndex();
    this.deps.onChanged?.();
    return { result, session: this.toSessionView(record) };
  }

  configureAgent(sessionKey: string, change: { model?: string | null; effort?: string | null; mode?: string }): HostAgentSessionV1 {
    if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
    const record = this.records.get(sessionKey);
    if (!record) throw new Error("Unknown agent session");
    const parsed = chatSettingsChange(change);
    if (!parsed) throw new Error("Invalid agent settings");
    if (parsed.mode !== undefined && parsed.mode !== null) {
      if (parsed.mode !== "full-access" && !HOST_AGENT_ALLOWED_SAFE_MODES.includes(parsed.mode)) {
        throw new Error("Unsupported agent permission mode");
      }
      record.mode = parsed.mode;
    }
    if (parsed.model !== undefined) record.model = parsed.model;
    if (parsed.effort !== undefined) record.effort = parsed.effort;
    if (this.engine.isRunning(sessionKey)) {
      this.engine.configure(sessionKey, parsed);
    }
    record.updatedAt = Date.now();
    this.persistIndex();
    this.deps.onChanged?.();
    return this.toSessionView(record);
  }

  async stopAgent(sessionKey: string): Promise<HostAgentSessionV1 | null> {
    if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
    const record = this.records.get(sessionKey);
    if (!record) return null;
    if (this.engine.isRunning(sessionKey)) {
      await this.engine.stopAndWait(sessionKey, this.stopTimeoutMs);
    }
    record.updatedAt = Date.now();
    this.persistIndex();
    this.deps.onChanged?.();
    return this.toSessionView(record);
  }

  asBridgeChat(): BridgeChat {
    return {
      running: (terminalId: string) => this.engine.isRunning(terminalId),
      busy: (terminalId: string) => this.engine.isBusy(terminalId),
      transcript: (terminalId: string) => {
        const live = this.engine.transcriptOf(terminalId);
        if (live) return live;
        if (!this.records.has(terminalId)) return null;
        return this.readPersistedEvents(terminalId).reduce(reduceChat, EMPTY_TRANSCRIPT);
      },
      send: (terminalId: string, text: string, attachments?: ChatAttachment[]) =>
        this.engine.send(terminalId, text, attachments),
      interrupt: (terminalId: string) => this.engine.interrupt(terminalId),
      answer: (terminalId: string, requestId: string, decision: ApprovalDecision, note?: string) =>
        this.engine.answer(terminalId, requestId, decision, note),
      answerQuestion: (terminalId: string, requestId: string, answers: ChatAnswers | null) =>
        this.engine.answerQuestion(terminalId, requestId, answers),
      openAsks: (): OpenAsk[] => this.engine.openAsks(),
      lastReply: (terminalId: string) => this.engine.lastAssistantReply(terminalId)?.text ?? null,
    };
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    const runningIds = [...this.records.keys()].filter((key) => this.engine.isRunning(key));
    await Promise.all(runningIds.map((key) => this.engine.stopAndWait(key, this.stopTimeoutMs)));
    this.persistIndex();
  }
}
