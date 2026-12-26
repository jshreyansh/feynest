/**
 * Shared contract for the free user-owned Always-on Host (`feyn host`) and
 * Desktop/CLI host control. Pure types and validators; zero Electron or Node deps.
 */

export const HOST_SCHEMA_V1 = "feynest/host/v1" as const;

export type HostPlatform = "darwin" | "linux" | "win32" | "unknown";
export type HostHealthState = "running" | "stopped" | "unreachable" | "unauthorized" | "unknown";
export type HostAgentType = "claude" | "codex" | "antigravity" | "opencode";
export const HOST_AGENT_TYPES: readonly HostAgentType[] = ["claude", "codex", "antigravity", "opencode"];
export const HOST_AGENT_SAFE_MODES: Record<HostAgentType, string> = {
  claude: "default",
  codex: "auto",
  antigravity: "auto",
  opencode: "default",
};
export const HOST_AGENT_ALLOWED_SAFE_MODES: readonly string[] = [
  "default",
  "auto",
  "auto-accept-edits",
  "accept-edits",
  "plan",
];
export type HostAgentStatus = "starting" | "running" | "waiting" | "idle" | "stopped" | "error";

export interface HostIdentityV1 {
  schema: typeof HOST_SCHEMA_V1;
  hostId: string;
  label: string;
  platform: HostPlatform;
  createdAt: number;
}

export interface HostEndpointConfigV1 {
  /** Base URL such as http://127.0.0.1:7080 or https://host.example.com */
  baseUrl: string;
  /** True when this host is the local Mac's own `feyn host` process. */
  isLocal: boolean;
  /** Human label shown in Desktop Settings. */
  label: string;
  /** Whether a bearer token is configured (the token itself never leaves main). */
  hasToken: boolean;
}

export interface HostStatusV1 {
  schema: typeof HOST_SCHEMA_V1;
  state: HostHealthState;
  hostId: string | null;
  label: string;
  baseUrl: string;
  isLocal: boolean;
  version: string | null;
  platform: HostPlatform;
  pid: number | null;
  uptimeMs: number | null;
  activeTerminals: number;
  activeAgents?: number;
  activeHandoffs: number;
  pendingPullIntents: number;
  mobileEnabled?: boolean;
  mobileRelayState?: string;
  pairedDevices?: number;
  checkedAt: number;
  error?: string;
}

export interface HostAgentOpenAskV1 {
  kind: "approval" | "question";
  requestId: string;
  toolName?: string;
  summary?: string;
  questions?: Array<{
    header?: string;
    question: string;
    options?: Array<{ label: string; description?: string }>;
    multiSelect?: boolean;
  }>;
}

export interface HostAgentSessionV1 {
  schema: typeof HOST_SCHEMA_V1;
  sessionKey: string;
  agent: HostAgentType;
  cwd: string;
  name: string;
  status: HostAgentStatus;
  running: boolean;
  busy: boolean;
  mode: string;
  model: string | null;
  providerSessionId: string | null;
  openAsksCount: number;
  lastReplyPreview: string | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface HostAgentMessageSummaryV1 {
  id: string;
  role: "user" | "assistant" | "note";
  text: string;
  at?: string;
  outcome?: "success" | "error" | "interrupted";
}

export interface HostAgentDetailV1 {
  session: HostAgentSessionV1;
  openAsks: HostAgentOpenAskV1[];
  messages: HostAgentMessageSummaryV1[];
}

export interface HostStartAgentRequest {
  agent: HostAgentType;
  cwd: string;
  name?: string;
  prompt?: string;
  model?: string;
  effort?: string;
  mode?: string;
  allowFullAccess?: boolean;
  sessionId?: string | null;
}

export interface HostSendAgentMessageRequest {
  text: string;
}

export interface HostAnswerAgentRequest {
  requestId: string;
  kind: "approval" | "question";
  decision?: "allow_once" | "allow_always" | "deny";
  note?: string;
  answers?: Record<string, string | string[]> | null;
}

export interface HostMobileDeviceV1 {
  deviceId: string;
  name: string;
  pairedAt: string;
  lastSeenAt?: string;
  online: boolean;
}

export interface HostMobileStatusV1 {
  enabled: boolean;
  relay: string;
  hostName: string;
  roomId: string | null;
  pairedDevices: number;
  devices: HostMobileDeviceV1[];
  pairing: { code: string; expiresAt: string; link: string } | null;
}

export type PullIntentStatus =
  | "pending"
  | "waiting_host"
  | "accepted"
  | "running"
  | "needs_review"
  | "completed"
  | "failed"
  | "expired"
  | "cancelled";

export interface PullOnWakeIntentV1 {
  schema: "feynest/pull-on-wake/v1";
  intentId: string;
  terminalId: string;
  cwd: string;
  remoteBranch?: string;
  commitOid?: string;
  mode: "isolated_worktree" | "artifacts_only";
  worktreeName?: string;
  importOutboxSlugs?: string[];
  expectedOwnershipEpoch: number;
  conflictPolicy: "hold_for_review";
  status: PullIntentStatus;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
  resultWorktreePath?: string;
  resultBranch?: string;
  reason?: string;
}

export interface HostServiceTemplateV1 {
  platform: "darwin" | "linux";
  installPath: string;
  content: string;
  installCommand: string;
  uninstallCommand: string;
}

export interface HostConfigureRemoteRequest {
  baseUrl: string;
  label: string;
  token: string;
}

export const HOST_HONEST_COPY =
  "Runs free on hardware you own (this Mac, a Mac mini, or your own Linux VPS). Runs coding agents directly, supports optional 24/7 iPhone pairing, and pulls into an isolated worktree without merging into main.";

/**
 * Only loopback HTTP (127.0.0.1 / [::1] / localhost) or HTTPS URLs without
 * embedded credentials are permitted for `feyn host` endpoints.
 */
export function isAllowedHostBaseUrl(raw: string): boolean {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048 || /[\s\x00-\x1f]/.test(raw)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash) return false;
  if (url.protocol === "https:") return Boolean(url.hostname);
  if (url.protocol === "http:") {
    return url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  }
  return false;
}

export function isValidHostId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,127}$/.test(value);
}

export function isValidPullIntentId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,127}$/.test(value);
}

export function isHostAgentType(value: unknown): value is HostAgentType {
  return typeof value === "string" && (HOST_AGENT_TYPES as readonly string[]).includes(value);
}

export function isValidHostAgentId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,127}$/.test(value);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Generates a macOS launchd plist or Linux systemd --user unit for running the
 * free user-owned `feyn host` daemon on hardware the user owns. Never installs
 * automatically; the user reviews and runs the printed command explicitly.
 */
export function buildHostServiceTemplate(
  platform: "darwin" | "linux",
  opts: { feynBin?: string; bind?: string; port?: number } = {},
): HostServiceTemplateV1 {
  const feynBin = (opts.feynBin || "feyn").replace(/[\r\n\0]/g, "");
  const bind = (opts.bind || "127.0.0.1").replace(/[\r\n\0]/g, "");
  const port = Number.isInteger(opts.port) && (opts.port ?? 0) > 0 && (opts.port ?? 0) < 65536 ? opts.port! : 7080;

  if (platform === "darwin") {
    const installPath = "~/Library/LaunchAgents/si.feynest.host.plist";
    const content = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "  <key>Label</key>",
      "  <string>si.feynest.host</string>",
      "  <key>ProgramArguments</key>",
      "  <array>",
      `    <string>${escapeXml(feynBin)}</string>`,
      "    <string>host</string>",
      "    <string>start</string>",
      "    <string>--bind</string>",
      `    <string>${escapeXml(bind)}</string>`,
      "    <string>--port</string>",
      `    <string>${port}</string>`,
      "  </array>",
      "  <key>RunAtLoad</key>",
      "  <true/>",
      "  <key>KeepAlive</key>",
      "  <true/>",
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
    return {
      platform: "darwin",
      installPath,
      content,
      installCommand: `feyn host init-service --write && launchctl bootstrap gui/$(id -u) ${installPath}`,
      uninstallCommand: `launchctl bootout gui/$(id -u) ${installPath} && rm -f ${installPath}`,
    };
  }

  const installPath = "~/.config/systemd/user/feynest-host.service";
  const content = [
    "[Unit]",
    "Description=Feynest Always-on Host (user-owned)",
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${feynBin} host start --bind ${bind} --port ${port}`,
    "Restart=on-failure",
    "RestartSec=3",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
  return {
    platform: "linux",
    installPath,
    content,
    installCommand: "feyn host init-service --write && systemctl --user daemon-reload && systemctl --user enable --now feynest-host.service",
    uninstallCommand: `systemctl --user disable --now feynest-host.service && rm -f ${installPath}`,
  };
}
