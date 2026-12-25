import type { AgentLife } from "./agent-activity";

/**
 * Orthogonal execution target and observation contracts for Local, Worktree,
 * Paired Host, and Vendor Cloud sessions (Stage 1, v2.1).
 *
 * Pure shared module: zero Node, Electron, or React imports so it can be
 * shared cleanly across Electron main, preload, renderer, headless host, and
 * future @feynest/contracts consumers.
 */

export type CloudVendor = "claude" | "codex" | "antigravity";

/** Existing AgentLife ("live" | "moving" | "closed") stays frozen on legacy wires. */
export type AgentLifeV1 = AgentLife | "starting" | "unknown";

export type ExecutionLocationV1 =
  | {
      kind: "local";
      hostId: string;
      workdeskId: string;
      folderId: string;
      isolation: "folder" | "worktree";
      worktreeId?: string;
    }
  | {
      kind: "paired_host";
      hostId: string;
      workdeskId: string;
      folderId: string;
      isolation: "folder" | "worktree";
      worktreeId?: string;
    }
  | {
      kind: "vendor_cloud";
      provider: CloudVendor;
      providerAccountRef?: string;
      environmentId?: string;
      projectRef?: string;
      cloudSessionId?: string;
      cloudUrl?: string;
      handoffBranch?: string;
    }
  | {
      kind: "unknown";
      reason: string;
    };

export interface ObservationV1 {
  attachment: "attached" | "detached" | "reattaching" | "unknown";
  observerHostId: string | null;
  lastConfirmedAt: number | null;
  certainty: "authoritative" | "last_known" | "unknown";
  remoteState:
    | "starting"
    | "working"
    | "waiting_human"
    | "idle"
    | "finished"
    | "failed"
    | "unknown";
  reason?: string;
}

export type VendorCloudOp =
  | "create"
  | "attach"
  | "sendFollowUp"
  | "streamReply"
  | "answerAsk"
  | "cancelTurn"
  | "readStatus"
  | "listSessions"
  | "pullTranscript"
  | "pullCode";

export type OpSupport = "proven" | "experimental" | "none";

export interface OpCapabilityV1 {
  support: OpSupport;
  transport?: "pty" | "exec_json" | "submission_json" | "teleport";
  reason?: string;
}

export type VendorCloudOps = Record<VendorCloudOp, OpCapabilityV1>;

export type CloudSurfaceMode =
  | "native_chat"
  | "launch_and_link"
  | "pty_terminal";

export interface VendorCloudProfile {
  provider: CloudVendor;
  surface: CloudSurfaceMode;
  ops: VendorCloudOps;
  startupHint: string;
  disclosesHostname?: boolean;
  hidesTokenUsage?: boolean;
  notes: readonly string[];
}

export interface ExecutionTargetV1 {
  schema: "feynest/execution/v1";
  logicalSessionId: string;
  executionId: string;
  location: ExecutionLocationV1;
  observation: ObservationV1;
  lifeV1: AgentLifeV1;
  ownership: {
    authorityHostId: string;
    epoch: number;
    owner: "source" | "destination";
    handoffId?: string;
  };
  ops?: VendorCloudOps;
}

export interface CloudLaunchRequest {
  provider: CloudVendor;
  cwd: string;
  workdeskId?: string;
  folderId?: string;
  environmentId?: string;
  projectRef?: string;
  prompt?: string;
  /** Optional launch-time model override from the shared capability catalog. */
  model?: string;
  /** Optional launch-time reasoning effort override. */
  effort?: string;
  /** Optional launch-time execution mode override (for vendors that support it). */
  mode?: string;
  /** Opt-in for Claude local bundle upload (CCR_FORCE_BUNDLE=1). */
  useLocalBundle?: boolean;
}

export interface CloudFollowUpResult {
  ok: boolean;
  status?: "queued" | "sent";
  sessionId?: string;
  url?: string;
  error?: string;
}

export interface CloudTeleportResult {
  ok: boolean;
  sessionId?: string;
  url?: string;
  warning?: string;
  error?: string;
}

const CLOUD_VENDORS: ReadonlySet<string> = new Set<CloudVendor>([
  "claude",
  "codex",
  "antigravity",
]);

const ALLOWED_VENDOR_CLOUD_HOSTS: ReadonlySet<string> = new Set([
  "claude.ai",
  "chatgpt.com",
  "codex.openai.com",
  "antigravity.google",
]);

export function isCloudVendor(
  type: string | undefined | null,
): type is CloudVendor {
  return typeof type === "string" && CLOUD_VENDORS.has(type);
}

/**
 * Only Claude, Codex, and Antigravity have vendor-hosted cloud sessions.
 * OpenCode, custom CLIs, shells, and tools remain strictly local/worktree.
 */
export function supportsVendorCloud(type: string | undefined | null): boolean {
  return isCloudVendor(type);
}

export function isVendorCloudExecution(
  execution: ExecutionTargetV1 | null | undefined,
): boolean {
  return execution?.location.kind === "vendor_cloud";
}

/**
 * Strict HTTPS origin allowlist for opening vendor cloud links in the user's
 * browser without risking arbitrary external scheme or phishing redirects.
 */
export function isAllowedVendorCloudUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return false;
    return ALLOWED_VENDOR_CLOUD_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Spike 1 verified per-operation capability profiles (25 Dec 2026).
 * Actions whose operation is not "proven" must be hidden or clearly marked.
 */
const VENDOR_PROFILES: Record<CloudVendor, VendorCloudProfile> = {
  codex: {
    provider: "codex",
    surface: "native_chat",
    startupHint: "Cloud session starts in ~25 to 40s. Do not retry while starting.",
    hidesTokenUsage: true,
    ops: {
      create: { support: "proven", transport: "exec_json" },
      attach: {
        support: "experimental",
        transport: "exec_json",
        reason: "Resume works after turn end; mid-turn re-join is unproven.",
      },
      sendFollowUp: { support: "proven", transport: "exec_json" },
      streamReply: {
        support: "proven",
        transport: "exec_json",
        reason: "Streams commentary and final answer messages; token counts are zero.",
      },
      answerAsk: { support: "experimental" },
      cancelTurn: {
        support: "experimental",
        transport: "exec_json",
        reason: "SIGINT exits 1; cancellation is inferred on next resume.",
      },
      readStatus: { support: "experimental", transport: "exec_json" },
      listSessions: { support: "experimental", transport: "pty" },
      pullTranscript: { support: "experimental", transport: "exec_json" },
      pullCode: {
        support: "none",
        reason: "Codex Cloud starts in a remote workspace; pull changes via GitHub.",
      },
    },
    notes: [
      "Runs natively in Chat using codex exec --cloud --json.",
      "Local Mac tools (browser tiles, Touch ID logins, local builds) are unavailable in Cloud.",
    ],
  },
  claude: {
    provider: "claude",
    surface: "launch_and_link",
    startupHint: "Approve folder trust and upload prompts in the terminal when asked.",
    ops: {
      create: { support: "proven", transport: "pty" },
      attach: {
        support: "none",
        reason: "Attaching to a running Claude Cloud session is not enabled in the CLI.",
      },
      sendFollowUp: {
        support: "proven",
        transport: "submission_json",
        reason: "Queues a follow-up message (~1s); does not stream replies.",
      },
      streamReply: {
        support: "none",
        reason: "stream-json is unsupported with --cloud; open on claude.ai to watch live.",
      },
      answerAsk: { support: "experimental" },
      cancelTurn: {
        support: "none",
        reason: "Open on claude.ai to stop a running Claude Cloud turn.",
      },
      readStatus: { support: "experimental" },
      listSessions: { support: "none" },
      pullTranscript: {
        support: "proven",
        transport: "teleport",
        reason: "Explicit Bring to Mac only (runs a model turn against plan quota).",
      },
      pullCode: {
        support: "experimental",
        transport: "teleport",
        reason: "Requires a pushed GitHub branch and clean local git state.",
      },
    },
    notes: [
      "Launches in a terminal for consent prompts, links to claude.ai, queues follow-ups, and brings back via teleport.",
      "Local Mac tools (browser tiles, Touch ID logins, local builds) are unavailable in Cloud.",
    ],
  },
  antigravity: {
    provider: "antigravity",
    surface: "pty_terminal",
    startupHint: "Runs as a live remote terminal tile.",
    disclosesHostname: true,
    ops: {
      create: { support: "proven", transport: "pty" },
      attach: {
        support: "proven",
        transport: "pty",
        reason: "Re-opens the most recent conversation with -c after a turn ends.",
      },
      sendFollowUp: { support: "proven", transport: "pty" },
      streamReply: {
        support: "none",
        reason: "--remote-agent does not support structured print/JSON mode yet.",
      },
      answerAsk: { support: "experimental", transport: "pty" },
      cancelTurn: { support: "experimental", transport: "pty" },
      readStatus: { support: "experimental", transport: "pty" },
      listSessions: { support: "experimental", transport: "pty" },
      pullTranscript: { support: "proven", transport: "pty" },
      pullCode: {
        support: "none",
        reason: "Runs in a remote workspace; pull changes via GitHub.",
      },
    },
    notes: [
      "Runs in a Terminal tile using agy --remote-agent.",
      "Your Mac hostname is visible to Google as the default remote project name.",
    ],
  },
};

export function getVendorCloudProfile(provider: CloudVendor): VendorCloudProfile {
  return VENDOR_PROFILES[provider];
}

export function getAllVendorCloudProfiles(): Record<CloudVendor, VendorCloudProfile> {
  return {
    codex: VENDOR_PROFILES.codex,
    claude: VENDOR_PROFILES.claude,
    antigravity: VENDOR_PROFILES.antigravity,
  };
}

/** Cloud providers whose `create` operation is marked "proven" in the shared capability table. */
export function provenCloudCreateProviders(): CloudVendor[] {
  return (Object.keys(VENDOR_PROFILES) as CloudVendor[]).filter(
    (provider) => VENDOR_PROFILES[provider].ops.create.support === "proven",
  );
}

/** True only when `provider` is a known vendor Cloud target with a proven `create` operation. */
export function isCloudCreateProven(provider: string | null | undefined): provider is CloudVendor {
  return isCloudVendor(provider) && VENDOR_PROFILES[provider].ops.create.support === "proven";
}

const DEFAULT_VENDOR_CLOUD_PAGE: Record<CloudVendor, { url: string; label: string }> = {
  claude: { url: "https://claude.ai/code", label: "Open on claude.ai" },
  codex: { url: "https://chatgpt.com/codex", label: "Open in Codex Web" },
  antigravity: { url: "https://antigravity.google", label: "Open in Antigravity" },
};

/**
 * Returns a validated HTTPS page for a vendor Cloud session (falling back to the
 * vendor's own Cloud page when no specific session URL is known), plus whether
 * opening in the system browser is recommended because replies don't stream in-app.
 */
export function vendorCloudPageInfo(
  provider: CloudVendor,
  cloudUrl?: string | null,
): { url: string; label: string; externalOnly: boolean } {
  const fallback = DEFAULT_VENDOR_CLOUD_PAGE[provider];
  const url = cloudUrl && isAllowedVendorCloudUrl(cloudUrl) ? cloudUrl.trim() : fallback.url;
  const externalOnly = VENDOR_PROFILES[provider].ops.streamReply.support !== "proven";
  return { url, label: fallback.label, externalOnly };
}

export function createInitialCloudExecution(
  terminalId: string,
  req: CloudLaunchRequest,
  now = Date.now(),
  authorityHostId = "local-mac",
): ExecutionTargetV1 {
  const profile = getVendorCloudProfile(req.provider);
  const awaitingFirstPrompt = req.provider === "codex" && !req.prompt?.trim();
  return {
    schema: "feynest/execution/v1",
    logicalSessionId: terminalId,
    executionId: `${terminalId}:cloud:${now}`,
    location: {
      kind: "vendor_cloud",
      provider: req.provider,
      ...(req.environmentId ? { environmentId: req.environmentId } : {}),
      ...(req.projectRef ? { projectRef: req.projectRef } : {}),
    },
    observation: {
      attachment: "attached",
      observerHostId: authorityHostId,
      lastConfirmedAt: now,
      certainty: "authoritative",
      remoteState: awaitingFirstPrompt ? "idle" : "starting",
      ...(awaitingFirstPrompt ? { reason: "Ready for your first prompt" } : {}),
    },
    lifeV1: awaitingFirstPrompt ? "live" : "starting",
    ownership: {
      authorityHostId,
      epoch: 1,
      owner: "destination",
    },
    ops: profile.ops,
  };
}

const STALE_OBSERVATION_MS = 5 * 60_000;
const MAX_FUTURE_SKEW_MS = 30_000;

/**
 * Formats an honest observation label for Desktop & Mobile surfaces.
 * Never claims "Working" when detached or stale; downgrades invalid/future
 * or expired timestamps cleanly to unknown / last confirmed.
 */
export function formatObservationStatus(
  observation: ObservationV1 | null | undefined,
  now = Date.now(),
): {
  label: string;
  certainty: ObservationV1["certainty"];
  stale: boolean;
} {
  if (!observation) {
    return { label: "Status unknown", certainty: "unknown", stale: true };
  }
  const ts = observation.lastConfirmedAt;
  const invalidFuture = ts !== null && (!Number.isFinite(ts) || ts - now > MAX_FUTURE_SKEW_MS);
  if (invalidFuture || ts === null) {
    return {
      label: observation.attachment === "detached" ? "Unknown (Mac away)" : "Status unknown",
      certainty: "unknown",
      stale: true,
    };
  }
  const ageMs = Math.max(0, now - ts);
  const ageMin = Math.floor(ageMs / 60_000);
  const ago = ageMin < 1 ? "just now" : ageMin < 60 ? `${ageMin}m ago` : `${Math.floor(ageMin / 60)}h ago`;

  if (observation.attachment === "detached" || observation.certainty === "unknown") {
    return {
      label: `Last confirmed ${ago}`,
      certainty: "last_known",
      stale: ageMs > STALE_OBSERVATION_MS,
    };
  }
  if (ageMs > STALE_OBSERVATION_MS && observation.remoteState === "working") {
    return {
      label: `Last confirmed ${ago}`,
      certainty: "last_known",
      stale: true,
    };
  }

  switch (observation.remoteState) {
    case "starting":
      return { label: "Starting in Cloud...", certainty: observation.certainty, stale: false };
    case "working":
      return { label: "Working in Cloud", certainty: observation.certainty, stale: false };
    case "waiting_human":
      return { label: "Needs your input", certainty: observation.certainty, stale: false };
    case "idle":
      return {
        label:
          observation.reason === "Ready for your first prompt" ||
          observation.reason === "Connected to remote workspace"
            ? observation.reason
            : `Cloud idle (${ago})`,
        certainty: observation.certainty,
        stale: false,
      };
    case "finished":
      return { label: `Finished (${ago})`, certainty: observation.certainty, stale: false };
    case "failed":
      return { label: "Cloud run failed", certainty: observation.certainty, stale: false };
    default:
      return { label: `Last confirmed ${ago}`, certainty: "unknown", stale: true };
  }
}
