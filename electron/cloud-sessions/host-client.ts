import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  HOST_AGENT_ALLOWED_SAFE_MODES,
  HOST_SCHEMA_V1,
  buildHostServiceTemplate,
  isAllowedHostBaseUrl,
  isHostAgentType,
  isValidHostAgentId,
  isValidHostId,
  isValidPullIntentId,
  type HostAgentDetailV1,
  type HostAgentMessageSummaryV1,
  type HostAgentOpenAskV1,
  type HostAgentSessionV1,
  type HostAgentStatus,
  type HostAnswerAgentRequest,
  type HostConfigureRemoteRequest,
  type HostEndpointConfigV1,
  type HostHealthState,
  type HostMobileDeviceV1,
  type HostMobileStatusV1,
  type HostPlatform,
  type HostServiceTemplateV1,
  type HostStartAgentRequest,
  type HostStatusV1,
  type PullIntentStatus,
  type PullOnWakeIntentV1,
} from "../../shared/host-contract";
import { validateCloudTerminalId } from "./cloud-registry";

/**
 * Desktop's side of the free, user-owned always-on host (`feyn host`).
 *
 * It keeps which host is in use (this Mac, or one the user connected), talks to
 * that host over its small HTTP API, and starts or stops the local one. Bearer
 * tokens stay in this process: nothing returned from here contains one.
 *
 * No Electron import: encryption, the CLI command and process control are given
 * to it, so tests can run it against a plain loopback server.
 */

export const HOST_REQUEST_TIMEOUT_MS = 5_000;
export const DEFAULT_LOCAL_HOST_URL = "http://127.0.0.1:7080";

const START_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 200;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_LOCAL_FILE_BYTES = 64 * 1024;

export interface HostSecretBox {
  isAvailable(): boolean;
  encrypt(plaintext: string): string;
  decrypt(ciphertextBase64: string): string;
}

/** The program and arguments that run the CLI, before `host start` is added. */
export interface HostCliCommand {
  file: string;
  args: string[];
  env: Record<string, string | undefined>;
}

/** The part of a child process this module needs. */
export interface HostChild {
  pid?: number;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
  unref(): void;
}

export interface HostSpawnOptions {
  detached: true;
  env: Record<string, string | undefined>;
  stdio: ["ignore", number, number];
}

export interface AlwaysOnHostClientOptions {
  dataDir: string;
  secretBox: HostSecretBox;
  resolveCli: () => Promise<HostCliCommand>;
  spawn: (file: string, args: string[], options: HostSpawnOptions) => HostChild;
  /** Who owns a terminal's work now, for a pull that doesn't say. Null when it isn't a cloud session. */
  ownershipEpoch?: (terminalId: string) => number | null;
  platform?: NodeJS.Platform;
  fetch?: typeof fetch;
  now?: () => number;
  isProcessAlive?: (pid: number) => boolean;
  requestTimeoutMs?: number;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  pollIntervalMs?: number;
}

export type EnqueuePullIntentRequest = {
  terminalId: string;
  cwd: string;
  remoteBranch?: string;
  commitOid?: string;
  mode: "isolated_worktree" | "artifacts_only";
  worktreeName?: string;
  importOutboxSlugs?: string[];
  expectedOwnershipEpoch?: number;
};

type HostActionResult = { ok: boolean; status?: HostStatusV1; error?: string };
type HostConfigResult = { ok: boolean; config?: HostEndpointConfigV1; status?: HostStatusV1; error?: string };
type HostIntentResult = { ok: boolean; intent?: PullOnWakeIntentV1; error?: string };
type HostAgentResult = { ok: boolean; agent?: HostAgentSessionV1; error?: string };
type HostAgentDetailResult = { ok: boolean; detail?: HostAgentDetailV1; error?: string };
type HostMobileResult = { ok: boolean; mobile?: HostMobileStatusV1; error?: string };

interface StoredRemote {
  baseUrl: string;
  label: string;
  /** Encrypted with the system keychain when there is one. */
  encryptedToken?: string;
  /** Only when encryption isn't available. The file is readable by its owner alone. */
  fileToken?: string;
}

interface Endpoint {
  baseUrl: string;
  isLocal: boolean;
  label: string;
  token: string | null;
  /** The local daemon's process, from runtime.json. */
  pid: number | null;
}

class HostRequestError extends Error {
  constructor(
    readonly state: HostHealthState,
    message: string,
    readonly refused = false,
  ) {
    super(message);
  }
}

const HEALTH_STATES: readonly HostHealthState[] = ["running", "stopped", "unreachable", "unauthorized", "unknown"];
const PLATFORMS: readonly HostPlatform[] = ["darwin", "linux", "win32", "unknown"];
const INTENT_STATUSES: readonly PullIntentStatus[] = [
  "pending",
  "waiting_host",
  "accepted",
  "running",
  "needs_review",
  "completed",
  "failed",
  "expired",
  "cancelled",
];
const ENQUEUE_KEYS = new Set([
  "terminalId",
  "cwd",
  "remoteBranch",
  "commitOid",
  "mode",
  "worktreeName",
  "importOutboxSlugs",
  "expectedOwnershipEpoch",
]);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isPid = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 1;
const isToken = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,4096}$/.test(value);
const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/, "");

function isLoopbackUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !isAllowedHostBaseUrl(raw)) return false;
  return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(raw).hostname);
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // It exists, and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A small text file, or null when it isn't there. */
function readSmallFile(file: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile() || stat.size > MAX_LOCAL_FILE_BYTES) throw new Error(`${path.basename(file)} is not a file Feynest can read`);
  return fs.readFileSync(file, "utf8");
}

function validateRemoteRequest(value: unknown): HostConfigureRemoteRequest {
  if (!isObject(value)) throw new Error("Invalid remote host request");
  const baseUrl = typeof value.baseUrl === "string" ? value.baseUrl.trim() : "";
  if (!isAllowedHostBaseUrl(baseUrl)) {
    throw new Error("Use an https:// address, or http:// on this Mac's own 127.0.0.1 or localhost, with no sign-in details in it");
  }
  const token = typeof value.token === "string" ? value.token.trim() : "";
  if (!isToken(token)) throw new Error("Enter the host's access token");
  const label = typeof value.label === "string" ? value.label.trim() : "";
  if (label && !isText(label, 80)) throw new Error("Use a name of 80 characters or fewer");
  return { baseUrl: withoutTrailingSlash(baseUrl), label: label || new URL(baseUrl).hostname, token };
}

export function validateEnqueuePullIntent(value: unknown): EnqueuePullIntentRequest {
  if (!isObject(value)) throw new Error("Invalid pull-on-wake request");
  if (Object.keys(value).some((key) => !ENQUEUE_KEYS.has(key))) throw new Error("Unknown pull-on-wake field");
  validateCloudTerminalId(value.terminalId);
  const { cwd, remoteBranch, commitOid, mode, worktreeName, importOutboxSlugs, expectedOwnershipEpoch } = value;
  if (!isText(cwd, 4096) || !path.isAbsolute(cwd)) throw new Error("Invalid folder");
  if (mode !== "isolated_worktree" && mode !== "artifacts_only") throw new Error("Invalid pull-on-wake mode");
  if (
    remoteBranch !== undefined &&
    (!isText(remoteBranch, 255) ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(remoteBranch) ||
      remoteBranch.includes("..") ||
      remoteBranch.endsWith("/"))
  ) {
    throw new Error("Invalid remote branch");
  }
  if (commitOid !== undefined && (typeof commitOid !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commitOid))) {
    throw new Error("Use a full commit ID");
  }
  if (!remoteBranch && !commitOid) throw new Error("Choose a branch or a commit to pull");
  if (worktreeName !== undefined && (typeof worktreeName !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(worktreeName))) {
    throw new Error("Invalid worktree name");
  }
  if (
    importOutboxSlugs !== undefined &&
    (!Array.isArray(importOutboxSlugs) ||
      importOutboxSlugs.length > 100 ||
      new Set(importOutboxSlugs).size !== importOutboxSlugs.length ||
      !importOutboxSlugs.every((slug) => typeof slug === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(slug)))
  ) {
    throw new Error("Invalid artifact selection");
  }
  if (expectedOwnershipEpoch !== undefined && (!isCount(expectedOwnershipEpoch) || expectedOwnershipEpoch < 1)) throw new Error("Invalid ownership epoch");
  return value as EnqueuePullIntentRequest;
}

/** A pull intent as the host sent it, or an error when it isn't one. */
function parseIntent(value: unknown): PullOnWakeIntentV1 {
  const bad = () => new HostRequestError("unknown", "The host sent a pull-on-wake item Feynest can't read");
  if (!isObject(value) || value.schema !== "feynest/pull-on-wake/v1") throw bad();
  if (!isValidPullIntentId(value.intentId) || !isText(value.terminalId, 200) || !isText(value.cwd, 4096)) throw bad();
  if (value.mode !== "isolated_worktree" && value.mode !== "artifacts_only") throw bad();
  if (!INTENT_STATUSES.includes(value.status as PullIntentStatus) || value.conflictPolicy !== "hold_for_review") throw bad();
  if (!isCount(value.expectedOwnershipEpoch)) throw bad();
  if (![value.createdAt, value.expiresAt, value.updatedAt].every((at) => typeof at === "number" && Number.isFinite(at))) throw bad();
  const text = (key: string, max = 4096): string | undefined => {
    const field = value[key];
    if (field === undefined || field === null) return undefined;
    if (typeof field !== "string" || field.length > max) throw bad();
    return field;
  };
  const slugs = value.importOutboxSlugs;
  if (slugs !== undefined && (!Array.isArray(slugs) || !slugs.every((slug) => isText(slug, 200)))) throw bad();
  const optional = {
    remoteBranch: text("remoteBranch", 255),
    commitOid: text("commitOid", 64),
    worktreeName: text("worktreeName", 200),
    importOutboxSlugs: slugs as string[] | undefined,
    resultWorktreePath: text("resultWorktreePath"),
    resultBranch: text("resultBranch", 255),
    reason: text("reason"),
  };
  // Only the fields of the contract go on to the window.
  return {
    schema: "feynest/pull-on-wake/v1",
    intentId: value.intentId,
    terminalId: value.terminalId,
    cwd: value.cwd,
    mode: value.mode,
    expectedOwnershipEpoch: value.expectedOwnershipEpoch,
    conflictPolicy: "hold_for_review",
    status: value.status as PullIntentStatus,
    createdAt: value.createdAt as number,
    expiresAt: value.expiresAt as number,
    updatedAt: value.updatedAt as number,
    ...Object.fromEntries(Object.entries(optional).filter(([, field]) => field !== undefined)),
  };
}

const AGENT_STATUSES: readonly HostAgentStatus[] = ["starting", "running", "waiting", "idle", "stopped", "error"];
const START_AGENT_KEYS = new Set(["agent", "cwd", "name", "prompt", "model", "effort", "mode", "sessionId"]);
const ANSWER_AGENT_KEYS = new Set(["requestId", "kind", "decision", "note", "answers"]);

function validateStartAgentRequest(value: unknown): HostStartAgentRequest {
  if (!isObject(value)) throw new Error("Invalid start-agent request");
  if (Object.keys(value).some((key) => !START_AGENT_KEYS.has(key))) throw new Error("Unknown start-agent field");
  if (!isHostAgentType(value.agent)) throw new Error("Choose Claude, Codex, Antigravity, or OpenCode");
  if (!isText(value.cwd, 4096) || !path.isAbsolute(value.cwd)) throw new Error("Choose an authorized folder");
  let name: string | undefined;
  if (value.name !== undefined) {
    if (typeof value.name !== "string") throw new Error("Invalid agent name");
    const trimmed = value.name.trim();
    if (trimmed) {
      if (!isText(trimmed, 80)) throw new Error("Use a name of 80 characters or fewer");
      name = trimmed;
    }
  }
  let prompt: string | undefined;
  if (value.prompt !== undefined) {
    if (typeof value.prompt !== "string" || value.prompt.includes("\0") || value.prompt.length > 32 * 1024) {
      throw new Error("Prompt is invalid or too long");
    }
    const trimmed = value.prompt.trim();
    if (trimmed) prompt = trimmed;
  }
  const settingOk = (field: unknown) => field === undefined || (isText(field, 120) && /^[A-Za-z0-9._:[\]/@ -]{1,120}$/.test(field));
  if (!settingOk(value.model) || !settingOk(value.effort) || !settingOk(value.mode)) {
    throw new Error("Invalid model, effort, or mode");
  }
  if (typeof value.mode === "string" && !HOST_AGENT_ALLOWED_SAFE_MODES.includes(value.mode)) {
    throw new Error("Host agents start in a safe permission mode");
  }
  if (value.sessionId !== undefined && value.sessionId !== null && !isText(value.sessionId, 200)) {
    throw new Error("Invalid session ID");
  }
  return {
    agent: value.agent,
    cwd: value.cwd,
    ...(name ? { name } : {}),
    ...(prompt ? { prompt } : {}),
    ...(typeof value.model === "string" ? { model: value.model } : {}),
    ...(typeof value.effort === "string" ? { effort: value.effort } : {}),
    ...(typeof value.mode === "string" ? { mode: value.mode } : {}),
    ...(value.sessionId !== undefined ? { sessionId: value.sessionId as string | null } : {}),
  };
}

function validateAnswerRequest(value: unknown): HostAnswerAgentRequest {
  if (!isObject(value)) throw new Error("Invalid answer request");
  if (Object.keys(value).some((key) => !ANSWER_AGENT_KEYS.has(key))) throw new Error("Unknown answer field");
  if (!isText(value.requestId, 200)) throw new Error("Invalid request ID");
  if (value.kind !== "approval" && value.kind !== "question") throw new Error("Choose approval or question");
  if (value.kind === "approval") {
    if (value.decision !== "allow_once" && value.decision !== "allow_always" && value.decision !== "deny") {
      throw new Error("Invalid approval decision");
    }
    if (value.note !== undefined && (typeof value.note !== "string" || value.note.includes("\0") || value.note.length > 2000)) {
      throw new Error("Invalid note");
    }
    return { requestId: value.requestId, kind: "approval", decision: value.decision, ...(typeof value.note === "string" ? { note: value.note } : {}) };
  }
  if (value.answers !== null && !isObject(value.answers)) throw new Error("Invalid answers");
  return { requestId: value.requestId, kind: "question", answers: value.answers as Record<string, string | string[]> | null };
}

function parseAgentSession(value: unknown): HostAgentSessionV1 {
  const bad = () => new HostRequestError("unknown", "The host sent an agent session Feynest can't read");
  if (!isObject(value) || value.schema !== HOST_SCHEMA_V1) throw bad();
  if (!isValidHostAgentId(value.sessionKey) || !isHostAgentType(value.agent) || !isText(value.cwd, 4096) || !isText(value.name, 200)) throw bad();
  if (!AGENT_STATUSES.includes(value.status as HostAgentStatus)) throw bad();
  if (typeof value.running !== "boolean" || typeof value.busy !== "boolean" || !isText(value.mode, 120)) throw bad();
  if (!isCount(value.openAsksCount)) throw bad();
  if (![value.createdAt, value.updatedAt].every((at) => typeof at === "number" && Number.isFinite(at))) throw bad();
  const nullable = (field: unknown, max: number): string | null => {
    if (field === null || field === undefined) return null;
    if (typeof field !== "string" || field.length > max) throw bad();
    return field;
  };
  return {
    schema: HOST_SCHEMA_V1,
    sessionKey: value.sessionKey,
    agent: value.agent,
    cwd: value.cwd,
    name: value.name,
    status: value.status as HostAgentStatus,
    running: value.running,
    busy: value.busy,
    mode: value.mode,
    model: nullable(value.model, 200),
    providerSessionId: nullable(value.providerSessionId, 200),
    openAsksCount: value.openAsksCount,
    lastReplyPreview: nullable(value.lastReplyPreview, 1000),
    lastError: nullable(value.lastError, 2000),
    createdAt: value.createdAt as number,
    updatedAt: value.updatedAt as number,
  };
}

function parseAgentDetail(value: unknown): HostAgentDetailV1 {
  const bad = () => new HostRequestError("unknown", "The host sent agent details Feynest can't read");
  if (!isObject(value) || !Array.isArray(value.openAsks) || !Array.isArray(value.messages)) throw bad();
  const session = parseAgentSession(value.session);
  const openAsks: HostAgentOpenAskV1[] = value.openAsks.slice(0, 50).map((item) => {
    if (!isObject(item) || (item.kind !== "approval" && item.kind !== "question") || !isText(item.requestId, 200)) throw bad();
    return {
      kind: item.kind,
      requestId: item.requestId,
      ...(typeof item.toolName === "string" ? { toolName: item.toolName.slice(0, 120) } : {}),
      ...(typeof item.summary === "string" ? { summary: item.summary.slice(0, 400) } : {}),
      ...(Array.isArray(item.questions) ? { questions: item.questions as HostAgentOpenAskV1["questions"] } : {}),
    };
  });
  const messages: HostAgentMessageSummaryV1[] = value.messages.slice(-50).map((item) => {
    if (!isObject(item) || !isText(item.id, 120) || (item.role !== "user" && item.role !== "assistant" && item.role !== "note") || typeof item.text !== "string") {
      throw bad();
    }
    return {
      id: item.id,
      role: item.role,
      text: item.text.slice(0, 8000),
      ...(typeof item.at === "string" ? { at: item.at } : {}),
      ...(item.outcome === "success" || item.outcome === "error" || item.outcome === "interrupted" ? { outcome: item.outcome } : {}),
    };
  });
  return { session, openAsks, messages };
}

function parseMobileStatus(value: unknown): HostMobileStatusV1 {
  const bad = () => new HostRequestError("unknown", "The host sent mobile pairing status Feynest can't read");
  if (!isObject(value) || typeof value.enabled !== "boolean" || !isText(value.relay, 60) || !isText(value.hostName, 120)) throw bad();
  if (!isCount(value.pairedDevices) || !Array.isArray(value.devices)) throw bad();
  const devices: HostMobileDeviceV1[] = value.devices.slice(0, 50).map((item) => {
    if (!isObject(item) || !isText(item.deviceId, 200) || !isText(item.name, 120) || !isText(item.pairedAt, 80) || typeof item.online !== "boolean") {
      throw bad();
    }
    return {
      deviceId: item.deviceId,
      name: item.name,
      pairedAt: item.pairedAt,
      ...(isText(item.lastSeenAt, 80) ? { lastSeenAt: item.lastSeenAt } : {}),
      online: item.online,
    };
  });
  let pairing: HostMobileStatusV1["pairing"] = null;
  if (value.pairing !== null && value.pairing !== undefined) {
    if (!isObject(value.pairing) || !isText(value.pairing.code, 40) || !isText(value.pairing.expiresAt, 80) || !isText(value.pairing.link, 2048)) {
      throw bad();
    }
    pairing = { code: value.pairing.code, expiresAt: value.pairing.expiresAt, link: value.pairing.link };
  }
  return {
    enabled: value.enabled,
    relay: value.relay,
    hostName: value.hostName,
    roomId: isText(value.roomId, 200) ? value.roomId : null,
    pairedDevices: value.pairedDevices,
    devices,
    pairing,
  };
}

export class AlwaysOnHostClient {
  private readonly hostDir: string;
  private readonly remoteFile: string;
  private readonly startLog: string;
  private readonly platform: NodeJS.Platform;
  private readonly request: typeof fetch;
  private readonly now: () => number;
  private readonly alive: (pid: number) => boolean;
  /** Start, stop and config changes run one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: AlwaysOnHostClientOptions) {
    this.hostDir = path.join(options.dataDir, "host");
    this.remoteFile = path.join(options.dataDir, "host-remote.json");
    this.startLog = path.join(options.dataDir, "host-start.log");
    this.platform = options.platform ?? process.platform;
    this.request = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.alive = options.isProcessAlive ?? processIsAlive;
  }

  async getConfig(): Promise<HostEndpointConfigV1> {
    try {
      const { baseUrl, isLocal, label, token } = this.endpoint();
      return { baseUrl, isLocal, label, hasToken: token !== null };
    } catch {
      // getStatus says what is wrong. A saved remote host that can't be read
      // must not turn into this Mac without the user choosing it.
      return this.hasRemote()
        ? { baseUrl: "", isLocal: false, label: "", hasToken: false }
        : { baseUrl: DEFAULT_LOCAL_HOST_URL, isLocal: true, label: "This Mac", hasToken: false };
    }
  }

  async getStatus(): Promise<HostStatusV1> {
    let endpoint: Endpoint;
    try {
      endpoint = this.endpoint();
    } catch (error) {
      const config = await this.getConfig();
      return this.statusWithout({ ...config, token: null, pid: null }, "unknown", messageOf(error));
    }
    return this.statusOf(endpoint);
  }

  startLocal(): Promise<HostActionResult> {
    return this.exclusive(async () => {
      if (this.hasRemote()) return { ok: false, error: "Switch to this Mac before starting its host" };
      const before = await this.getStatus();
      if (before.state === "running") return { ok: true, status: before };
      if (before.state !== "stopped") {
        return { ok: false, status: before, error: before.error ?? "A host is already on this Mac but isn't answering" };
      }
      return this.spawnLocal();
    });
  }

  stopLocal(): Promise<HostActionResult> {
    return this.exclusive(async () => {
      if (this.hasRemote()) return { ok: false, error: "Switch to this Mac before stopping its host" };
      const before = await this.getStatus();
      if (before.state === "stopped") return { ok: true, status: before };
      if (before.state !== "running") return { ok: false, status: before, error: before.error ?? "The host isn't answering" };
      const pid = this.endpoint().pid;
      try {
        await this.call(this.endpoint(), "POST", "/v1/host/shutdown");
      } catch (error) {
        return { ok: false, status: await this.getStatus(), error: messageOf(error) };
      }
      const deadline = Date.now() + (this.options.stopTimeoutMs ?? STOP_TIMEOUT_MS);
      for (;;) {
        const status = await this.getStatus();
        // A daemon can close its port a moment before its process ends.
        if (status.state === "stopped" && (pid === null || !this.alive(pid))) return { ok: true, status };
        if (status.state === "running" && status.pid !== null && pid !== null && status.pid !== pid) {
          return { ok: false, status, error: "The host stopped, and a background service started it again. Remove the service to keep it off." };
        }
        if (Date.now() >= deadline) return { ok: false, status, error: "The host was asked to stop but hasn't yet" };
        await this.pause();
      }
    });
  }

  configureRemote(request: unknown): Promise<HostConfigResult> {
    return this.exclusive(async () => {
      let remote: HostConfigureRemoteRequest;
      try {
        remote = validateRemoteRequest(request);
      } catch (error) {
        return { ok: false, error: messageOf(error) };
      }
      const status = await this.statusOf({ ...remote, isLocal: false, pid: null });
      // A host that is asleep can be saved for later. One that answers and
      // refuses the token, or isn't a Feynest host, can't.
      if (status.state !== "running" && status.state !== "unreachable") {
        return { ok: false, status, error: status.error ?? "That address didn't answer as a Feynest host" };
      }
      try {
        this.writeRemote(remote);
      } catch (error) {
        return { ok: false, error: `Couldn't save the remote host: ${messageOf(error)}` };
      }
      return { ok: true, config: await this.getConfig(), status };
    });
  }

  resetToLocal(): Promise<HostConfigResult> {
    return this.exclusive(async () => {
      try {
        fs.rmSync(this.remoteFile, { force: true });
      } catch (error) {
        return { ok: false, error: `Couldn't forget the remote host: ${messageOf(error)}` };
      }
      return { ok: true, config: await this.getConfig(), status: await this.getStatus() };
    });
  }

  /** Rejects when the host can't be asked, so an outage never reads as an empty queue. */
  async listPullIntents(): Promise<PullOnWakeIntentV1[]> {
    const endpoint = this.endpoint();
    if (this.isStopped(endpoint)) return [];
    const body = await this.call(endpoint, "GET", "/v1/host/pull-intents");
    if (!isObject(body) || !Array.isArray(body.intents)) {
      throw new HostRequestError("unknown", "The host sent a pull-on-wake list Feynest can't read");
    }
    return body.intents.map(parseIntent);
  }

  /** The caller has already checked that `cwd` belongs to a workdesk. */
  async enqueuePullIntent(request: unknown): Promise<HostIntentResult> {
    return this.intentAction(() => {
      const intent = validateEnqueuePullIntent(request);
      // The host holds a pull for review when the epoch moved on, so it needs one.
      const expectedOwnershipEpoch = intent.expectedOwnershipEpoch ?? this.options.ownershipEpoch?.(intent.terminalId);
      if (!expectedOwnershipEpoch) throw new Error("Only a terminal that runs in the cloud can be pulled");
      return ["/v1/host/pull-intents", { ...intent, expectedOwnershipEpoch }];
    });
  }

  async cancelPullIntent(intentId: unknown): Promise<HostIntentResult> {
    return this.intentAction(() => {
      if (!isValidPullIntentId(intentId)) throw new Error("Invalid pull-on-wake ID");
      return [`/v1/host/pull-intents/${encodeURIComponent(intentId)}/cancel`, undefined];
    });
  }

  async getServiceTemplate(platform?: unknown): Promise<HostServiceTemplateV1> {
    const own = this.platform === "linux" ? "linux" : "darwin";
    const target = platform ?? own;
    if (target !== "darwin" && target !== "linux") throw new Error("Choose macOS or Linux");
    // The same defaults as `feyn host init-service --write`, so the preview is
    // the file that command writes.
    return buildHostServiceTemplate(target);
  }

  /** Rejects when the host can't be asked, so an outage never reads as zero agents. */
  async listAgents(): Promise<{ agents: HostAgentSessionV1[]; folders: string[] }> {
    const endpoint = this.endpoint();
    if (this.isStopped(endpoint)) return { agents: [], folders: [] };
    const body = await this.call(endpoint, "GET", "/v1/host/agents");
    if (!isObject(body) || !Array.isArray(body.agents)) {
      throw new HostRequestError("unknown", "The host sent an agent list Feynest can't read");
    }
    const folders = Array.isArray(body.folders)
      ? body.folders.filter((item): item is string => isText(item, 4096) && path.isAbsolute(item)).slice(0, 200)
      : [];
    return { agents: body.agents.map(parseAgentSession), folders };
  }

  async startAgent(request: unknown): Promise<HostAgentResult> {
    try {
      const payload = validateStartAgentRequest(request);
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "POST", "/v1/host/agents", payload);
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "The host couldn't start that agent";
        return { ok: false, error: reason };
      }
      return { ok: true, agent: parseAgentSession(answer.agent) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  async getAgentDetail(sessionKey: unknown): Promise<HostAgentDetailResult> {
    try {
      if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "GET", `/v1/host/agents/${encodeURIComponent(sessionKey)}`);
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "The host couldn't read that agent";
        return { ok: false, error: reason };
      }
      return { ok: true, detail: parseAgentDetail(answer.detail) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  async sendAgentMessage(sessionKey: unknown, text: unknown): Promise<HostAgentResult> {
    try {
      if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
      if (typeof text !== "string" || text.includes("\0") || text.length > 32 * 1024 || !text.trim()) {
        throw new Error("Enter a message to send");
      }
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "POST", `/v1/host/agents/${encodeURIComponent(sessionKey)}/message`, { text: text.trim() });
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "The host didn't accept the message";
        return { ok: false, error: reason };
      }
      return { ok: true, agent: parseAgentSession(answer.agent) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  async stopAgent(sessionKey: unknown): Promise<HostAgentResult> {
    try {
      if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "POST", `/v1/host/agents/${encodeURIComponent(sessionKey)}/stop`);
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "The host couldn't stop that agent";
        return { ok: false, error: reason };
      }
      return { ok: true, agent: parseAgentSession(answer.agent) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  async answerAgent(sessionKey: unknown, request: unknown): Promise<HostAgentResult> {
    try {
      if (!isValidHostAgentId(sessionKey)) throw new Error("Invalid agent ID");
      const payload = validateAnswerRequest(request);
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "POST", `/v1/host/agents/${encodeURIComponent(sessionKey)}/answer`, payload);
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "The host didn't accept that answer";
        return { ok: false, error: reason };
      }
      return { ok: true, agent: parseAgentSession(answer.agent) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  async getMobileStatus(): Promise<HostMobileStatusV1 | null> {
    const endpoint = this.endpoint();
    if (this.isStopped(endpoint)) return null;
    const body = await this.call(endpoint, "GET", "/v1/host/mobile/status");
    if (!isObject(body) || body.ok !== true) {
      throw new HostRequestError("unknown", "The host sent mobile pairing status Feynest can't read");
    }
    return parseMobileStatus(body.mobile);
  }

  async setMobileEnabled(enabled: unknown): Promise<HostMobileResult> {
    try {
      if (typeof enabled !== "boolean") throw new Error("Invalid mobile toggle value");
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "POST", "/v1/host/mobile/enable", { enabled });
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "Couldn't update mobile pairing";
        return { ok: false, error: reason };
      }
      return { ok: true, mobile: parseMobileStatus(answer.mobile) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  async startMobilePairing(): Promise<HostMobileResult> {
    try {
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "POST", "/v1/host/mobile/pair");
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "Couldn't start phone pairing";
        return { ok: false, error: reason };
      }
      return { ok: true, mobile: parseMobileStatus(answer.mobile) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  async cancelMobilePairing(): Promise<HostMobileResult> {
    try {
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "POST", "/v1/host/mobile/pair/cancel");
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "Couldn't cancel phone pairing";
        return { ok: false, error: reason };
      }
      return { ok: true, mobile: parseMobileStatus(answer.mobile) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  // Endpoint and its files

  private hasRemote(): boolean {
    return fs.existsSync(this.remoteFile);
  }

  private endpoint(): Endpoint {
    return this.hasRemote() ? this.remoteEndpoint() : this.localEndpoint();
  }

  private remoteEndpoint(): Endpoint {
    const unreadable = "The saved remote host can't be read. Connect it again, or use this Mac.";
    let stored: unknown;
    try {
      stored = JSON.parse(readSmallFile(this.remoteFile) ?? "");
    } catch {
      throw new Error(unreadable);
    }
    if (!isObject(stored) || typeof stored.baseUrl !== "string" || !isAllowedHostBaseUrl(stored.baseUrl) || !isText(stored.label, 255)) {
      throw new Error(unreadable);
    }
    let token: unknown = stored.fileToken;
    if (typeof stored.encryptedToken === "string") {
      try {
        token = this.options.secretBox.decrypt(stored.encryptedToken);
      } catch {
        // Reported as "no token", which asks the user to connect again.
        token = null;
      }
    }
    return { baseUrl: stored.baseUrl, isLocal: false, label: stored.label, token: isToken(token) ? token : null, pid: null };
  }

  private localEndpoint(): Endpoint {
    const token = readSmallFile(path.join(this.hostDir, "token"))?.trim();
    const identity = this.readHostJson("identity.json");
    const runtime = this.readHostJson("runtime.json");
    if (runtime && (!isLoopbackUrl(runtime.baseUrl) || !isPid(runtime.pid))) {
      // The token goes to this address, so it has to be this Mac's own.
      throw new Error("The local host's runtime.json doesn't name an address on this Mac");
    }
    return {
      baseUrl: runtime ? withoutTrailingSlash(runtime.baseUrl as string) : DEFAULT_LOCAL_HOST_URL,
      isLocal: true,
      label: isText(identity?.label, 255) ? identity.label : "This Mac",
      token: isToken(token) ? token : null,
      pid: runtime ? (runtime.pid as number) : null,
    };
  }

  private readHostJson(name: string): Record<string, unknown> | null {
    const raw = readSmallFile(path.join(this.hostDir, name));
    if (raw === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(`The local host's ${name} can't be read`);
    }
    if (!isObject(value)) throw new Error(`The local host's ${name} can't be read`);
    return value;
  }

  private writeRemote(remote: HostConfigureRemoteRequest): void {
    const { secretBox, dataDir } = this.options;
    const stored: StoredRemote = {
      baseUrl: remote.baseUrl,
      label: remote.label,
      ...(secretBox.isAvailable() ? { encryptedToken: secretBox.encrypt(remote.token) } : { fileToken: remote.token }),
    };
    fs.mkdirSync(dataDir, { recursive: true });
    const staging = `${this.remoteFile}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(staging, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      fs.renameSync(staging, this.remoteFile);
    } catch (error) {
      fs.rmSync(staging, { force: true });
      throw error;
    }
  }

  // Status

  /** The local daemon left no runtime file, or the process it names is gone. */
  private isStopped(endpoint: Endpoint): boolean {
    return endpoint.isLocal && (endpoint.pid === null || !this.alive(endpoint.pid));
  }

  private async statusOf(endpoint: Endpoint): Promise<HostStatusV1> {
    if (this.isStopped(endpoint)) return this.statusWithout(endpoint, "stopped");
    try {
      return this.parseStatus(endpoint, await this.call(endpoint, "GET", "/v1/host/status"));
    } catch (error) {
      const failed = error instanceof HostRequestError ? error : new HostRequestError("unknown", messageOf(error));
      // Nothing listens on this Mac's own port: the runtime file is left over.
      if (endpoint.isLocal && failed.refused) return this.statusWithout(endpoint, "stopped");
      return this.statusWithout(endpoint, failed.state, failed.message);
    }
  }

  private statusWithout(endpoint: Endpoint, state: HostHealthState, error?: string): HostStatusV1 {
    return {
      schema: HOST_SCHEMA_V1,
      state,
      hostId: null,
      label: endpoint.label,
      baseUrl: endpoint.baseUrl,
      isLocal: endpoint.isLocal,
      version: null,
      platform: "unknown",
      pid: null,
      uptimeMs: null,
      activeTerminals: 0,
      activeHandoffs: 0,
      pendingPullIntents: 0,
      checkedAt: this.now(),
      ...(error ? { error } : {}),
    };
  }

  private parseStatus(endpoint: Endpoint, body: unknown): HostStatusV1 {
    if (
      !isObject(body) ||
      body.schema !== HOST_SCHEMA_V1 ||
      !HEALTH_STATES.includes(body.state as HostHealthState) ||
      !isValidHostId(body.hostId) ||
      ![body.activeTerminals, body.activeHandoffs, body.pendingPullIntents].every(isCount)
    ) {
      throw new HostRequestError("unknown", "That address didn't answer as a Feynest host");
    }
    return {
      schema: HOST_SCHEMA_V1,
      state: body.state as HostHealthState,
      hostId: body.hostId,
      // Where it is and what it's called are what the user set up here, not
      // what the host says about itself.
      label: endpoint.label,
      baseUrl: endpoint.baseUrl,
      isLocal: endpoint.isLocal,
      version: isText(body.version, 100) ? body.version : null,
      platform: PLATFORMS.includes(body.platform as HostPlatform) ? (body.platform as HostPlatform) : "unknown",
      pid: isPid(body.pid) ? body.pid : null,
      uptimeMs: typeof body.uptimeMs === "number" && Number.isFinite(body.uptimeMs) && body.uptimeMs >= 0 ? body.uptimeMs : null,
      activeTerminals: body.activeTerminals as number,
      ...(isCount(body.activeAgents) ? { activeAgents: body.activeAgents } : {}),
      activeHandoffs: body.activeHandoffs as number,
      pendingPullIntents: body.pendingPullIntents as number,
      ...(typeof body.mobileEnabled === "boolean" ? { mobileEnabled: body.mobileEnabled } : {}),
      ...(isText(body.mobileRelayState, 60) ? { mobileRelayState: body.mobileRelayState } : {}),
      ...(isCount(body.pairedDevices) ? { pairedDevices: body.pairedDevices } : {}),
      checkedAt: this.now(),
      ...(isText(body.error, 2000) ? { error: body.error } : {}),
    };
  }

  // Requests

  private async intentAction(prepare: () => [path: string, body: unknown]): Promise<HostIntentResult> {
    try {
      const [route, body] = prepare();
      const endpoint = this.endpoint();
      if (this.isStopped(endpoint)) return { ok: false, error: "The host isn't running" };
      const answer = await this.call(endpoint, "POST", route, body);
      if (!isObject(answer) || answer.ok !== true) {
        const reason = isObject(answer) && isText(answer.error, 2000) ? answer.error : "The host didn't accept the request";
        return { ok: false, error: reason };
      }
      return { ok: true, intent: parseIntent(answer.intent) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  private async call(endpoint: Endpoint, method: "GET" | "POST", route: string, body?: unknown): Promise<unknown> {
    if (!endpoint.token) {
      throw new HostRequestError(
        "unauthorized",
        endpoint.isLocal ? "The local host's access token is missing" : "The saved access token can't be read. Connect the host again.",
      );
    }
    let response: Response;
    let text: string;
    try {
      response = await this.request(`${endpoint.baseUrl}${route}`, {
        method,
        headers: {
          Authorization: `Bearer ${endpoint.token}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // A redirect could carry the token to another address.
        redirect: "error",
        // Covers the body too, so a host that stalls halfway can't hang this.
        signal: AbortSignal.timeout(this.options.requestTimeoutMs ?? HOST_REQUEST_TIMEOUT_MS),
      });
      text = await readBounded(response);
    } catch (error) {
      if (error instanceof HostRequestError) throw error;
      if ((error as Error)?.name === "TimeoutError") throw new HostRequestError("unreachable", "The host took too long to answer");
      const refused = (error as { cause?: { code?: string } })?.cause?.code === "ECONNREFUSED";
      throw new HostRequestError("unreachable", "Couldn't reach the host", refused);
    }
    if (response.status === 401 || response.status === 403) {
      throw new HostRequestError("unauthorized", "The host refused the access token");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HostRequestError("unknown", `The host sent an answer Feynest can't read (HTTP ${response.status})`);
    }
    if (!response.ok) {
      const reason = isObject(parsed) && isText(parsed.error, 2000) ? parsed.error : `The host answered with an error (HTTP ${response.status})`;
      throw new HostRequestError("unknown", reason);
    }
    return parsed;
  }

  // The local process

  private async spawnLocal(): Promise<HostActionResult> {
    let child: HostChild;
    // Set when the child ends or can't start; it may end well after handing
    // over to a background process of its own.
    let ended: { failed: boolean; reason: string } | null = null;
    try {
      const cli = await this.options.resolveCli();
      fs.mkdirSync(this.options.dataDir, { recursive: true });
      // A file, not a pipe: the host outlives this app, and writing to a pipe
      // nobody holds would end it.
      const log = fs.openSync(this.startLog, "w", 0o600);
      try {
        child = this.options.spawn(cli.file, [...cli.args, "host", "start", "--bind", "127.0.0.1"], {
          detached: true,
          env: cli.env,
          stdio: ["ignore", log, log],
        });
      } finally {
        fs.closeSync(log);
      }
    } catch (error) {
      return { ok: false, status: await this.getStatus(), error: `Couldn't start the host: ${messageOf(error)}` };
    }
    child.once("error", (error) => {
      ended = { failed: true, reason: error.message };
    });
    child.once("exit", (code, signal) => {
      ended ??= { failed: code !== 0, reason: this.lastStartOutput() || `it ended with ${signal ?? `code ${code}`}` };
    });
    child.unref();

    const deadline = Date.now() + (this.options.startTimeoutMs ?? START_TIMEOUT_MS);
    for (;;) {
      const status = await this.getStatus();
      if (status.state === "running") return { ok: true, status };
      const end = ended as { failed: boolean; reason: string } | null;
      if (end?.failed) return { ok: false, status, error: `Couldn't start the host: ${end.reason}` };
      if (Date.now() >= deadline) {
        // Only the process started above, and only while it is still ours.
        if (!end) child.kill("SIGTERM");
        return { ok: false, status, error: status.error ?? "The host didn't start in time" };
      }
      await this.pause();
    }
  }

  private lastStartOutput(): string {
    try {
      const lines = fs.readFileSync(this.startLog, "utf8").slice(-4096).split("\n").map((line) => line.trim()).filter(Boolean);
      return (lines.at(-1) ?? "").slice(0, 300);
    } catch {
      return "";
    }
  }

  private pause(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.options.pollIntervalMs ?? POLL_INTERVAL_MS));
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }
}

async function readBounded(response: Response): Promise<string> {
  if (!response.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    // Leaving the loop cancels the rest of the body.
    if (size > MAX_RESPONSE_BYTES) throw new HostRequestError("unknown", "The host sent more than Feynest will read");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
