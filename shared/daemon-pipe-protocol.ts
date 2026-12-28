/**
 * Contract 1 — Daemon Pipe Session Protocol (Track T2 → Track T4).
 *
 * Canonical spec: docs/research/2026-12-29-featherweight-feynest-architecture.md
 * (Sections 2.B, 4.3, 4.5).
 *
 * Extends the existing owner-only Unix domain socket newline-delimited JSON RPC
 * protocol (`electron/worker-daemon/protocol.ts`, v2) to Protocol v3 with
 * daemon-hosted pipe sessions (separate stdin, stdout, stderr streams) so
 * manager chats survive Feynest Desktop quits, crashes, and window closes.
 *
 * Safety invariants encoded in this contract:
 * 1. Backward compatibility & update safety: `auth`, `list`, and `shutdown`
 *    stay compatible with v2 daemons. Clients detect legacy v2 daemons via
 *    protocol negotiation and NEVER kill running agents just to upgrade.
 * 2. Closed-window pending-approval safety: when an agent asks permission
 *    while no desktop window is open, the approval enters a persisted pending
 *    state with `defaultAction: "wait"` and NEVER auto-approves. It notifies
 *    Mac and phone channels and waits for an explicit desktop or phone decision
 *    (or expires cleanly if the session exits).
 */

/** Protocol v2 is the existing PTY-only worker daemon (`electron/worker-daemon/protocol.ts`). */
export const DAEMON_PTY_LEGACY_PROTOCOL_VERSION = 2;

/** Minimum daemon protocol version that supports pipe sessions & pending approvals. */
export const DAEMON_PIPE_MIN_PROTOCOL_VERSION = 3;

/** Current pipe session protocol version published by Wave 0 T0. */
export const DAEMON_PIPE_PROTOCOL_VERSION = 3;

/** Bounded ring-buffer limits per pipe session (stdout + stderr combined). */
export const MIN_PIPE_RING_BUFFER_BYTES = 64 * 1024;
export const DEFAULT_PIPE_RING_BUFFER_BYTES = 2 * 1024 * 1024;
export const MAX_PIPE_RING_BUFFER_BYTES = 16 * 1024 * 1024;

/** Maximum number of exited pipe session records retained for reconnect inspection. */
export const MAX_PIPE_EXITED_RECORDS = 200;

/** Default grace period (ms) between SIGTERM and SIGKILL on `pipe_kill`. */
export const DEFAULT_PIPE_KILL_GRACE_MS = 1_500;

export type DaemonPipeCapability =
  | "pty"
  | "pipe"
  | "pending_approvals"
  | "exit_records";

export const ALL_DAEMON_PIPE_CAPABILITIES: readonly DaemonPipeCapability[] = Object.freeze([
  "pty",
  "pipe",
  "pending_approvals",
  "exit_records",
]);

export type PipeStreamKind = "stdout" | "stderr";
export type PipeDataEncoding = "utf8" | "base64";
export type PipeSignal = "SIGINT" | "SIGTERM" | "SIGKILL";
export type PipeSessionStatus = "starting" | "running" | "closing" | "exited";

export interface PipeSessionMeta {
  /** Agent adapter / provider id (e.g. "claude", "codex", "antigravity"). */
  provider?: string;
  /** MCP tool pack id so a restricted session never silently widens on reconnect. */
  toolPack?: string;
  /** Owning workdesk / canvas id for routing & closed-window notifications. */
  workdeskId?: string;
  /** Chat or terminal node id that owns this pipe session. */
  chatId?: string;
  /** Upstream agent conversation/session id, when known. */
  agentSessionId?: string;
  /** Human-readable label shown in notifications and diagnostics. */
  label?: string;
}

/** One bounded output frame stored in the daemon's per-session replay ring buffer. */
export interface PipeChunk {
  /** Strictly increasing per-instance sequence number starting at 1. */
  seq: number;
  stream: PipeStreamKind;
  encoding: PipeDataEncoding;
  data: string;
  /** Wall-clock timestamp (ms since epoch) when the daemon read this chunk. */
  at: number;
}

/** Cursor summary returned on attach/replay so T4 detects ring-buffer eviction gaps. */
export interface PipeReplayCursor {
  /** Client-requested cursor (0 means replay everything currently buffered). */
  afterSeq: number;
  /** Oldest sequence number still retained in the bounded ring buffer (0 when empty). */
  oldestBufferedSeq: number;
  /** Latest sequence number emitted by this instance (0 when no output yet). */
  latestSeq: number;
  /** True when `afterSeq` fell behind `oldestBufferedSeq - 1` and older bytes were evicted. */
  truncated: boolean;
}

/** Persisted record kept after a pipe session exits so a reopened window sees its outcome. */
export interface PipeExitRecord {
  sessionId: string;
  instanceId: string;
  pid: number;
  exitCode: number | null;
  signal: string | null;
  startedAt: number;
  exitedAt: number;
  lastSeq: number;
  meta?: PipeSessionMeta;
}

// ── Closed-Window Pending-Approval Safety Contract ───────────────────────────

export type PipeApprovalKind = "tool_approval" | "user_question";
export type PipeApprovalResolution = "allow" | "allow_session" | "deny" | "cancel";
export type PipeApprovalResolver = "desktop" | "phone" | "session_exit";
export type PipeApprovalWindowState = "window_open" | "window_closed";
export type PipeApprovalNotifyChannel = "mac_notification" | "phone_push";
export type PipePendingApprovalStatus = "pending" | "resolved" | "expired_session_exited";

/**
 * Daemon-tracked permission or question wait state.
 *
 * When a window is closed and an agent requests permission, `defaultAction` is
 * ALWAYS `"wait"`. Neither the daemon nor a reconnecting client may
 * auto-approve a closed-window request.
 */
export interface PipePendingApproval {
  approvalId: string;
  sessionId: string;
  instanceId: string;
  /** Correlates with `ChatEvent` (`approval_request` / `question_request`). */
  requestId: string;
  kind: PipeApprovalKind;
  toolName?: string;
  summary: string;
  payload?: unknown;
  requestedAt: number;
  windowStateAtRequest: PipeApprovalWindowState;
  notifyChannels: readonly PipeApprovalNotifyChannel[];
  /** Non-negotiable safety invariant: closed-window asks wait and never auto-approve. */
  defaultAction: "wait";
  status: PipePendingApprovalStatus;
  resolvedAt?: number;
  resolution?: PipeApprovalResolution;
  resolvedBy?: PipeApprovalResolver;
  note?: string;
}

export interface CreatePipePendingApprovalInput {
  approvalId: string;
  sessionId: string;
  instanceId: string;
  requestId: string;
  kind: PipeApprovalKind;
  toolName?: string;
  summary: string;
  payload?: unknown;
  requestedAt?: number;
  windowStateAtRequest: PipeApprovalWindowState;
  notifyChannels?: readonly PipeApprovalNotifyChannel[];
}

export interface ResolvePipePendingApprovalInput {
  resolution: PipeApprovalResolution;
  resolvedBy: Exclude<PipeApprovalResolver, "session_exit">;
  resolvedAt?: number;
  note?: string;
}

/**
 * Safety predicate for T2 and T4: an approval requested while the window is
 * closed may NEVER be auto-approved.
 */
export function canAutoApproveWhenWindowClosed(
  _approval: Pick<PipePendingApproval, "windowStateAtRequest" | "defaultAction">,
): false {
  return false;
}

/**
 * Constructs a valid pending-approval record with `defaultAction: "wait"`.
 * When the desktop window is closed, defaults notifications to both Mac and
 * phone channels per the locked architecture interview (Question 4).
 */
export function createPendingApproval(
  input: CreatePipePendingApprovalInput,
): PipePendingApproval {
  const defaultChannels: readonly PipeApprovalNotifyChannel[] =
    input.windowStateAtRequest === "window_closed"
      ? ["mac_notification", "phone_push"]
      : [];
  return {
    approvalId: input.approvalId,
    sessionId: input.sessionId,
    instanceId: input.instanceId,
    requestId: input.requestId,
    kind: input.kind,
    ...(input.toolName !== undefined ? { toolName: input.toolName } : {}),
    summary: input.summary,
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
    requestedAt: input.requestedAt ?? Date.now(),
    windowStateAtRequest: input.windowStateAtRequest,
    notifyChannels: [...(input.notifyChannels ?? defaultChannels)],
    defaultAction: "wait",
    status: "pending",
  };
}

/**
 * Applies an explicit desktop or phone decision to a pending approval.
 * Throws if the approval has already been settled so duplicate deliveries
 * cannot race or overwrite a prior decision.
 */
export function resolvePendingApproval(
  approval: PipePendingApproval,
  input: ResolvePipePendingApprovalInput,
): PipePendingApproval {
  if (approval.status !== "pending") {
    throw new Error(`Approval ${approval.approvalId} is already ${approval.status}`);
  }
  return {
    ...approval,
    status: "resolved",
    resolution: input.resolution,
    resolvedBy: input.resolvedBy,
    resolvedAt: input.resolvedAt ?? Date.now(),
    ...(input.note !== undefined ? { note: input.note } : {}),
  };
}

/**
 * Transitions a still-pending approval when its owning pipe session exits.
 * Never records an `"allow"` resolution on exit.
 */
export function expirePendingApprovalOnExit(
  approval: PipePendingApproval,
  exitedAt: number,
): PipePendingApproval {
  if (approval.status !== "pending") return approval;
  return {
    ...approval,
    status: "expired_session_exited",
    resolvedBy: "session_exit",
    resolvedAt: exitedAt,
  };
}

// ── Pipe Session State & Protocol Negotiation ────────────────────────────────

export interface PipeSessionInfo {
  sessionId: string;
  /** Unique per spawned child process; a restarted session gets a new instanceId. */
  instanceId: string;
  pid: number;
  cwd: string;
  argv: string[];
  startedAt: number;
  status: PipeSessionStatus;
  alive: boolean;
  closing?: boolean;
  exitCode: number | null;
  signal: string | null;
  exitedAt: number | null;
  lastSeq: number;
  oldestBufferedSeq: number;
  bufferedBytes: number;
  pendingApprovals: PipePendingApproval[];
  meta?: PipeSessionMeta;
}

export interface DaemonPipeHelloResult {
  protocolVersion: number;
  minSupportedProtocolVersion: number;
  capabilities: DaemonPipeCapability[];
  pid: number;
  startedAt: number;
}

export interface DaemonProtocolNegotiationInput {
  daemonProtocolVersion: number;
  capabilities?: readonly string[];
}

export type DaemonProtocolNegotiationResult =
  | {
      compatible: true;
      mode: "pipe_and_pty";
      protocolVersion: number;
      capabilities: DaemonPipeCapability[];
      allowKillRunningAgents: false;
    }
  | {
      compatible: false;
      mode: "legacy_pty_only" | "unsupported_future";
      protocolVersion: number;
      reason: string;
      /** Section 4.5 rule: never kill a running agent in an older daemon to force an upgrade. */
      allowKillRunningAgents: false;
    };

/**
 * Negotiates pipe-session compatibility with a running worker daemon.
 * An older v2 daemon stays alive for its existing PTY workers (`legacy_pty_only`)
 * and is never forcibly killed to upgrade.
 */
export function negotiateDaemonPipeProtocol(
  input: DaemonProtocolNegotiationInput,
): DaemonProtocolNegotiationResult {
  const version = input.daemonProtocolVersion;
  if (!Number.isInteger(version) || version < DAEMON_PIPE_MIN_PROTOCOL_VERSION) {
    return {
      compatible: false,
      mode: "legacy_pty_only",
      protocolVersion: version,
      reason: `Daemon speaks protocol v${version}; pipe sessions require v${DAEMON_PIPE_MIN_PROTOCOL_VERSION}+. Keep legacy daemon running until its sessions finish.`,
      allowKillRunningAgents: false,
    };
  }
  if (version > DAEMON_PIPE_PROTOCOL_VERSION) {
    return {
      compatible: false,
      mode: "unsupported_future",
      protocolVersion: version,
      reason: `Daemon speaks newer protocol v${version} than this client supports (v${DAEMON_PIPE_PROTOCOL_VERSION}).`,
      allowKillRunningAgents: false,
    };
  }
  const declared = new Set(input.capabilities ?? ALL_DAEMON_PIPE_CAPABILITIES);
  const capabilities = ALL_DAEMON_PIPE_CAPABILITIES.filter((cap) => declared.has(cap));
  if (!capabilities.includes("pipe")) {
    return {
      compatible: false,
      mode: "legacy_pty_only",
      protocolVersion: version,
      reason: `Daemon protocol v${version} did not advertise the "pipe" capability.`,
      allowKillRunningAgents: false,
    };
  }
  return {
    compatible: true,
    mode: "pipe_and_pty",
    protocolVersion: version,
    capabilities,
    allowKillRunningAgents: false,
  };
}

/** Clamps a requested per-session ring buffer size into safe daemon bounds. */
export function clampPipeRingBufferBytes(requested?: number): number {
  if (typeof requested !== "number" || !Number.isFinite(requested)) {
    return DEFAULT_PIPE_RING_BUFFER_BYTES;
  }
  return Math.max(
    MIN_PIPE_RING_BUFFER_BYTES,
    Math.min(MAX_PIPE_RING_BUFFER_BYTES, Math.floor(requested)),
  );
}

/**
 * Computes the replay chunk slice and cursor metadata for a `pipe_attach` call
 * against an ordered bounded ring buffer of chunks.
 */
export function computePipeReplaySlice(
  buffer: readonly PipeChunk[],
  afterSeq = 0,
): { chunks: PipeChunk[]; cursor: PipeReplayCursor } {
  const safeAfterSeq = Number.isInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;
  if (buffer.length === 0) {
    return {
      chunks: [],
      cursor: {
        afterSeq: safeAfterSeq,
        oldestBufferedSeq: 0,
        latestSeq: 0,
        truncated: false,
      },
    };
  }
  const oldestBufferedSeq = buffer[0]!.seq;
  const latestSeq = buffer[buffer.length - 1]!.seq;
  const truncated =
    safeAfterSeq > 0
      ? safeAfterSeq < oldestBufferedSeq - 1
      : oldestBufferedSeq > 1;
  const chunks = buffer.filter((chunk) => chunk.seq > safeAfterSeq);
  return {
    chunks,
    cursor: {
      afterSeq: safeAfterSeq,
      oldestBufferedSeq,
      latestSeq,
      truncated,
    },
  };
}

// ── Wire Frames (Requests, Responses, Events) ────────────────────────────────

export const DAEMON_PIPE_REQUEST_OPS = [
  "pipe_hello",
  "pipe_spawn",
  "pipe_attach",
  "pipe_detach",
  "pipe_write",
  "pipe_signal",
  "pipe_kill",
  "pipe_list",
  "pipe_clear_exited",
  "pipe_register_approval",
  "pipe_resolve_approval",
  "pipe_list_approvals",
] as const;

export type DaemonPipeRequestOp = (typeof DAEMON_PIPE_REQUEST_OPS)[number];

export type DaemonPipeRequest =
  | { id: number; op: "pipe_hello"; clientProtocolVersion: number }
  | {
      id: number;
      op: "pipe_spawn";
      sessionId: string;
      file: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      meta?: PipeSessionMeta;
      ringBufferBytes?: number;
      /** Stop the session's live process and spawn a replacement. Default false: return existing live session. */
      replace?: boolean;
    }
  | {
      id: number;
      op: "pipe_attach";
      sessionId: string;
      instanceId?: string;
      /** Replay only chunks with `seq > afterSeq`. Omit or 0 to replay all buffered chunks. */
      afterSeq?: number;
    }
  | {
      id: number;
      op: "pipe_detach";
      sessionId: string;
      instanceId?: string;
    }
  | {
      id: number;
      op: "pipe_write";
      sessionId: string;
      instanceId?: string;
      data: string;
      encoding?: PipeDataEncoding;
      /** When true, closes child stdin cleanly after writing `data`. */
      closeStdin?: boolean;
    }
  | {
      id: number;
      op: "pipe_signal";
      sessionId: string;
      instanceId?: string;
      signal: PipeSignal;
    }
  | {
      id: number;
      op: "pipe_kill";
      sessionId: string;
      instanceId?: string;
      /** Milliseconds to wait after SIGTERM before escalating to SIGKILL. */
      graceMs?: number;
    }
  | {
      id: number;
      op: "pipe_list";
      includeExited?: boolean;
    }
  | {
      id: number;
      op: "pipe_clear_exited";
      sessionId: string;
      instanceId?: string;
    }
  | {
      id: number;
      op: "pipe_register_approval";
      approval: PipePendingApproval;
    }
  | {
      id: number;
      op: "pipe_resolve_approval";
      sessionId: string;
      instanceId: string;
      approvalId: string;
      resolution: PipeApprovalResolution;
      resolvedBy: Exclude<PipeApprovalResolver, "session_exit">;
      note?: string;
    }
  | {
      id: number;
      op: "pipe_list_approvals";
      sessionId?: string;
      pendingOnly?: boolean;
    };

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type DaemonPipeRequestPayload = DistributiveOmit<DaemonPipeRequest, "id">;

export type DaemonPipeErrorCode =
  | "unauthorized"
  | "invalid_request"
  | "session_not_found"
  | "instance_mismatch"
  | "session_exited"
  | "approval_not_found"
  | "approval_already_settled"
  | "unsupported_protocol"
  | "spawn_failed";

export interface DaemonPipeSpawnResult {
  session: PipeSessionInfo;
  /** True when `sessionId` already had a live process and `replace` was false. */
  existing: boolean;
  /** Present when `existing` is true so T4 can hydrate missed output immediately. */
  replay?: PipeChunk[];
  cursor?: PipeReplayCursor;
}

export interface DaemonPipeAttachResult {
  session: PipeSessionInfo;
  replay: PipeChunk[];
  cursor: PipeReplayCursor;
}

export interface DaemonPipeListResult {
  sessions: PipeSessionInfo[];
  exited: PipeExitRecord[];
}

export type DaemonPipeResponse<T = unknown> =
  | { id: number; ok: true; result?: T }
  | { id: number; ok: false; error: string; code?: DaemonPipeErrorCode };

export const DAEMON_PIPE_EVENT_NAMES = [
  "pipe_data",
  "pipe_exit",
  "pipe_approval_requested",
  "pipe_approval_resolved",
] as const;

export type DaemonPipeEventName = (typeof DAEMON_PIPE_EVENT_NAMES)[number];

export type DaemonPipeEvent =
  | {
      event: "pipe_data";
      sessionId: string;
      instanceId: string;
      seq: number;
      stream: PipeStreamKind;
      encoding: PipeDataEncoding;
      data: string;
      at: number;
    }
  | {
      event: "pipe_exit";
      sessionId: string;
      instanceId: string;
      exitCode: number | null;
      signal: string | null;
      exitedAt: number;
      lastSeq: number;
    }
  | {
      event: "pipe_approval_requested";
      approval: PipePendingApproval;
    }
  | {
      event: "pipe_approval_resolved";
      sessionId: string;
      instanceId: string;
      approvalId: string;
      resolution: PipeApprovalResolution;
      resolvedBy: Exclude<PipeApprovalResolver, "session_exit">;
      resolvedAt: number;
      note?: string;
    };

export type DaemonPipeServerFrame = DaemonPipeResponse | DaemonPipeEvent;

const PIPE_OP_SET: ReadonlySet<string> = new Set(DAEMON_PIPE_REQUEST_OPS);
const PIPE_EVENT_SET: ReadonlySet<string> = new Set(DAEMON_PIPE_EVENT_NAMES);

export function isDaemonPipeRequest(frame: unknown): frame is DaemonPipeRequest {
  if (!frame || typeof frame !== "object") return false;
  const candidate = frame as Record<string, unknown>;
  return (
    typeof candidate.id === "number" &&
    typeof candidate.op === "string" &&
    PIPE_OP_SET.has(candidate.op)
  );
}

export function isDaemonPipeEvent(frame: unknown): frame is DaemonPipeEvent {
  if (!frame || typeof frame !== "object") return false;
  const candidate = frame as Record<string, unknown>;
  return typeof candidate.event === "string" && PIPE_EVENT_SET.has(candidate.event);
}
