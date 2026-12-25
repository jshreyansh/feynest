import type { ChatModeOption, ChatModelOption } from "./chat-events";
import type { CloudVendor, ExecutionLocationV1 } from "./execution-target";
import { getVendorCloudProfile, isCloudVendor } from "./execution-target";

/**
 * Unified, extensible agent capability and launch-surface contracts.
 *
 * Works uniformly across Claude, Codex, Antigravity, OpenCode, and any custom
 * or ACP agent: live sessions publish `{ kind: "capabilities" }` which updates
 * the shared cache, and both Launch forms and Cloud drivers read from the same
 * catalog instead of hardcoding per-vendor special cases.
 */

export type NewAgentMode = "auto" | "chat" | "terminal";

export interface AgentCapabilitySnapshot {
  /** Built-in harness id ("claude", "codex", "antigravity", "opencode") or "custom:<id>". */
  agentKey: string;
  models: ChatModelOption[];
  modes: ChatModeOption[];
  source: "live" | "default";
  updatedAt: number | null;
}

export type ControlSupportLevel = "live" | "launch" | "none";

export interface ExecutionControlSupport {
  model: ControlSupportLevel;
  effort: ControlSupportLevel;
  mode: ControlSupportLevel;
  images: boolean;
  /** Short honest explanation when a control is managed by the remote vendor. */
  note?: string;
}

/** Normalizes a harness/custom agent pair into one stable cache key. */
export function capabilityKeyFor(agent: string, customAgentId?: string | null): string {
  if (agent === "custom" && customAgentId?.trim()) return `custom:${customAgentId.trim()}`;
  return agent;
}

/**
 * Which composer/launch controls apply for a given agent and execution target.
 * Extensible: local/paired_host and future ACP cloud targets inherit live
 * controls automatically without UI special-casing.
 */
export function executionControlSupport(
  agent: string | null | undefined,
  locationKind: ExecutionLocationV1["kind"],
): ExecutionControlSupport {
  if (locationKind !== "vendor_cloud") {
    return { model: "live", effort: "live", mode: "live", images: true };
  }
  switch (agent) {
    case "codex":
      return {
        model: "live",
        effort: "live",
        mode: "none",
        images: true,
        note: "Sandbox permissions are managed by OpenAI Cloud.",
      };
    case "claude":
      return {
        model: "launch",
        effort: "launch",
        mode: "none",
        images: false,
        note: "Model and effort are applied when the Cloud session starts.",
      };
    case "antigravity":
      return {
        model: "launch",
        effort: "launch",
        mode: "launch",
        images: false,
        note: "You can also switch model and mode inside the remote terminal.",
      };
    default:
      return { model: "launch", effort: "launch", mode: "launch", images: false };
  }
}

/**
 * Cold-start fallback catalogs used ONLY before a live local/ACP session has
 * reported the user's real installed CLI capabilities. Replaced automatically
 * as soon as any live session emits `{ kind: "capabilities" }`.
 */
const DEFAULT_CAPABILITIES: Record<string, { models: ChatModelOption[]; modes: ChatModeOption[] }> = {
  codex: {
    models: [
      {
        id: "gpt-5.3-codex",
        label: "GPT-5.3 Codex",
        short: "GPT-5.3 Codex",
        description: "Default coding model",
        efforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "medium",
        isDefault: true,
      },
      {
        id: "gpt-5.4",
        label: "GPT-5.4",
        short: "GPT-5.4",
        description: "Frontier general reasoning",
        efforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "medium",
      },
      {
        id: "o4-mini",
        label: "o4-mini",
        short: "o4-mini",
        description: "Fast reasoning model",
        efforts: ["low", "medium", "high"],
        defaultEffort: "medium",
      },
    ],
    modes: [],
  },
  claude: {
    models: [
      {
        id: "default",
        label: "Default (recommended)",
        short: "Default",
        efforts: ["low", "medium", "high", "max"],
        defaultEffort: "high",
        isDefault: true,
      },
      {
        id: "sonnet",
        label: "Sonnet",
        short: "Sonnet",
        efforts: ["low", "medium", "high", "max"],
        defaultEffort: "medium",
      },
      {
        id: "opus",
        label: "Opus",
        short: "Opus",
        efforts: ["low", "medium", "high", "max"],
        defaultEffort: "high",
      },
      {
        id: "haiku",
        label: "Haiku",
        short: "Haiku",
        efforts: [],
      },
    ],
    modes: [],
  },
  antigravity: {
    models: [
      {
        id: "Gemini Neon (High)",
        label: "Gemini Neon",
        short: "Neon",
        efforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
        isDefault: true,
      },
      {
        id: "Gemini Carbon (Medium)",
        label: "Gemini Carbon",
        short: "Carbon",
        efforts: ["low", "medium", "high"],
        defaultEffort: "medium",
      },
    ],
    modes: [
      { id: "accept-edits", label: "Accept edits", short: "Edits" },
      { id: "auto", label: "Auto", short: "Auto" },
      { id: "plan", label: "Plan", short: "Plan" },
    ],
  },
};

export function defaultCapabilitiesFor(agentKey: string): AgentCapabilitySnapshot {
  const entry = DEFAULT_CAPABILITIES[agentKey];
  return {
    agentKey,
    models: entry ? entry.models.map((m) => ({ ...m, efforts: [...m.efforts] })) : [],
    modes: entry ? entry.modes.map((m) => ({ ...m })) : [],
    source: "default",
    updatedAt: null,
  };
}

export function sanitizeNewAgentMode(value: unknown): NewAgentMode {
  if (value === "chat" || value === "terminal" || value === "auto") return value;
  return "auto";
}

/**
 * Decides whether a newly created agent should open in Chat or Terminal.
 * - Manager-spawned local workers always stay in Terminal for TUI/MCP clarity.
 * - Cloud agents respect vendor protocol support (e.g. Codex Cloud is Chat-only;
 *   Antigravity Cloud is PTY-only; Claude Cloud starts in PTY for consent and
 *   auto-switches to Cloud Chat once its session link is captured).
 * - User-launched local agents follow the Settings preference (`auto` | `chat` | `terminal`).
 */
export function resolveLaunchSurface(opts: {
  agent: string;
  origin?: "user" | "agent";
  preference: NewAgentMode;
  inCloud: boolean;
  supportsChat: boolean;
  supportsTerminal: boolean;
  hasInitialPrompt?: boolean;
  hasResumeSession?: boolean;
}): "chat" | "terminal" {
  if (opts.inCloud) {
    if (isCloudVendor(opts.agent as CloudVendor)) {
      return getVendorCloudProfile(opts.agent as CloudVendor).surface === "native_chat" ? "chat" : "terminal";
    }
    return opts.supportsChat ? "chat" : "terminal";
  }
  if (!opts.supportsChat) return "terminal";
  if (!opts.supportsTerminal) return "chat";
  // Manager-spawned workers keep Terminal by default for reliable interactive TUI/MCP visibility.
  if (opts.origin === "agent") return "terminal";
  if (opts.hasInitialPrompt || opts.hasResumeSession) return "terminal";
  if (opts.preference === "chat") return "chat";
  return "terminal";
}
