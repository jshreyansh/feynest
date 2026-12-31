import { agentSupportsChat, findAgentAdapter, listAgentAdapters } from "./agent-adapters";
import { customAgentSupportsChat, type CustomAgentRecord } from "./custom-agents";
import type { AccountView } from "./accounts";
import type { HarnessProfile, ModelConnectionView, ProfileHarnessId } from "./harness-profiles";
import type { ChatAssistantMessage, ChatTranscript, ChatUserMessage } from "./chat-transcript";

/**
 * Pure Cross-Harness Handoff model (Phase 4A).
 *
 * Builds an instant, zero-API-cost structured handoff brief directly from a
 * chat's `ChatTranscript`, and enumerates compatible handoff targets across
 * saved Harness Profiles, built-in harnesses, and installed ACP / Custom CLIs.
 *
 * Pure and side-effect free so both renderer UI and unit tests share one
 * source of truth.
 */

export type HandoffReason = "limit" | "error" | "manual" | "context";

export type HandoffTargetKind = "account" | "profile" | "harness" | "custom";

export interface HandoffTarget {
  readonly key: string;
  readonly kind: HandoffTargetKind;
  readonly terminalType: ProfileHarnessId | "custom";
  readonly label: string;
  readonly subtitle: string;
  readonly accountId?: string;
  readonly profileId?: string;
  readonly customAgentId?: string;
  readonly iconUrl?: string;
  readonly supportsChat: boolean;
  readonly isCurrent: boolean;
}

export interface HandoffSourceIdentity {
  readonly type: string;
  readonly accountId?: string;
  readonly profileId?: string;
  readonly customAgentId?: string;
}

export interface HandoffBriefInput {
  readonly sourceLabel: string;
  readonly sourceModel?: string | null;
  readonly sourceTerminalId?: string;
  readonly workspacePath?: string;
  readonly isManager?: boolean;
  readonly reason: HandoffReason;
  readonly transcript: ChatTranscript;
  /** Optional queued user messages waiting to be sent when handing off. */
  readonly queuedMessages?: readonly string[];
  /** Optional error text from the previous harness (rate-limit or failure). */
  readonly failureText?: string | null;
  /** Max total character length for the generated brief (default 6000). */
  readonly maxChars?: number;
}

export interface HandoffBriefStats {
  readonly userTurns: number;
  readonly assistantTurns: number;
  readonly filesCount: number;
  readonly hasPlan: boolean;
  readonly hasPendingPrompt: boolean;
}

export interface HandoffBriefResult {
  readonly prompt: string;
  readonly stats: HandoffBriefStats;
}

const DEFAULT_MAX_CHARS = 6000;
const MAX_FILES = 15;
const MAX_RECENT_TURNS = 6;

const FILE_INPUT_KEYS = [
  "file_path",
  "filePath",
  "path",
  "target_file",
  "targetFile",
  "filename",
  "file",
] as const;

const FILE_ARRAY_KEYS = ["paths", "files", "file_paths"] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function truncate(text: string, limit: number): string {
  const clean = text.trim();
  if (clean.length <= limit) return clean;
  if (limit <= 3) return clean.slice(0, limit);
  const sliced = clean.slice(0, limit - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace > limit * 0.65 ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.trimEnd()}…`;
}

function assistantText(message: ChatAssistantMessage): string {
  return message.parts
    .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
    .map((p) => p.text.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function looksLikePath(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.length > 300 || trimmed.includes("\n")) return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  return trimmed.includes("/") || trimmed.includes("\\") || /\.[a-z0-9]{1,8}$/i.test(trimmed);
}

function extractTouchedFiles(transcript: ChatTranscript): string[] {
  const seen = new Set<string>();
  const addPath = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (looksLikePath(trimmed)) seen.add(trimmed);
  };

  for (const msg of transcript.messages) {
    if (msg.role !== "assistant") continue;
    for (const part of msg.parts) {
      if (part.type !== "tool") continue;
      const input = asRecord(part.input);
      if (!input) continue;
      for (const key of FILE_INPUT_KEYS) {
        addPath(input[key]);
      }
      for (const key of FILE_ARRAY_KEYS) {
        const arr = input[key];
        if (Array.isArray(arr)) {
          for (const item of arr) addPath(item);
        }
      }
    }
  }
  return Array.from(seen).slice(0, MAX_FILES);
}

function reasonSummary(reason: HandoffReason): string {
  switch (reason) {
    case "limit":
      return "the previous harness hit its usage/rate limit";
    case "error":
      return "the previous harness encountered an error";
    case "context":
      return "the previous session's context grew very large";
    case "manual":
      return "the user switched harnesses mid-session";
  }
}

function planMark(status: "pending" | "active" | "done"): string {
  if (status === "done") return "✓";
  if (status === "active") return "▸";
  return "○";
}

/**
 * Generates a compact, structured handoff prompt from a live `ChatTranscript`.
 * Never invokes an LLM — works immediately even when the source harness is
 * rate-limited, stopped, or errored.
 */
export function buildHandoffBrief(input: HandoffBriefInput): HandoffBriefResult {
  const maxChars = Math.max(800, input.maxChars ?? DEFAULT_MAX_CHARS);
  const dialogue = input.transcript.messages.filter(
    (m): m is ChatUserMessage | ChatAssistantMessage => m.role === "user" || m.role === "assistant",
  );
  const userMessages = dialogue.filter((m): m is ChatUserMessage => m.role === "user" && m.text.trim().length > 0);
  const assistantMessages = dialogue.filter((m): m is ChatAssistantMessage => m.role === "assistant");

  const touchedFiles = extractTouchedFiles(input.transcript);
  const plan = input.transcript.plan ?? [];
  const queued = (input.queuedMessages ?? []).map((q) => q.trim()).filter(Boolean);

  const lastMessage = dialogue[dialogue.length - 1];
  const lastUser = userMessages[userMessages.length - 1] ?? null;
  const lastAssistant = assistantMessages[assistantMessages.length - 1] ?? null;

  // Determine whether there is an unresolved / pending user request to finish.
  let pendingPrompt: string | null = null;
  if (queued.length > 0) {
    pendingPrompt = queued.join("\n\n");
  } else if (lastUser) {
    const endedOnUser = lastMessage?.role === "user";
    const lastAssistantFailed =
      lastMessage?.role === "assistant" &&
      (lastMessage.outcome === "error" || lastMessage.outcome === "interrupted" || !assistantText(lastMessage));
    if (endedOnUser || lastAssistantFailed || input.reason === "limit" || input.reason === "error") {
      pendingPrompt = lastUser.text.trim();
    }
  }

  const lines: string[] = [];

  // 1. Header
  const modelNote = input.sourceModel ? ` (${input.sourceModel})` : "";
  lines.push(`# Handoff from ${input.sourceLabel}${modelNote}`);
  lines.push("");
  lines.push(
    `You are continuing this session in the same workspace because ${reasonSummary(input.reason)}.` +
      (input.isManager
        ? " You are taking over as the workdesk manager — check `list_tasks` and `recall` for any broader workdesk state."
        : ""),
  );
  if (input.workspacePath) {
    lines.push(`Workspace: \`${input.workspacePath}\``);
  }
  const errNote = (input.failureText ?? input.transcript.failure ?? lastAssistant?.error ?? "").trim();
  if (errNote && (input.reason === "error" || input.reason === "limit")) {
    lines.push(`Previous harness note: ${truncate(errNote, 240)}`);
  }

  // 2. Empty / terminal-only session fallback
  if (userMessages.length === 0 && assistantMessages.length === 0 && queued.length === 0) {
    lines.push("");
    const ref = input.sourceTerminalId ? ` (previous session: ${input.sourceTerminalId})` : "";
    lines.push(
      `No chat transcript messages were captured from ${input.sourceLabel}${ref}.` +
        " Check the workspace files and use `recall` if needed, then wait for or continue the user's request.",
    );
    const prompt = truncate(lines.join("\n"), maxChars);
    return {
      prompt,
      stats: {
        userTurns: 0,
        assistantTurns: 0,
        filesCount: 0,
        hasPlan: false,
        hasPendingPrompt: false,
      },
    };
  }

  // 3. Original Goal (first user message, if distinct from a single-turn pending prompt)
  const firstUser = userMessages[0] ?? null;
  if (firstUser && (userMessages.length > 1 || !pendingPrompt || firstUser.text.trim() !== pendingPrompt)) {
    lines.push("");
    lines.push("## Original Goal");
    lines.push(truncate(firstUser.text, 700));
  }

  // 4. Active Plan
  if (plan.length > 0) {
    lines.push("");
    lines.push("## Active Plan");
    for (const step of plan.slice(0, 12)) {
      lines.push(`- ${planMark(step.status)} ${truncate(step.text, 180)}`);
    }
  }

  // 5. Touched Files
  if (touchedFiles.length > 0) {
    lines.push("");
    lines.push("## Files Touched / Referenced");
    for (const file of touchedFiles) {
      lines.push(`- \`${file}\``);
    }
  }

  // 6. Recent Conversation Context (excluding raw thinking parts)
  const recent = dialogue.slice(-MAX_RECENT_TURNS);
  const recentEntries: string[] = [];
  for (const msg of recent) {
    if (msg.role === "user") {
      const txt = msg.text.trim();
      if (!txt) continue;
      // Avoid repeating the exact pending prompt right before the Pending section.
      if (pendingPrompt && msg === lastUser && txt === pendingPrompt && queued.length === 0) continue;
      // Avoid repeating the exact first user message if we just showed it and there are only 2 messages.
      if (firstUser && msg === firstUser && dialogue.length <= 2) continue;
      recentEntries.push(`- **User:** ${truncate(txt, 500)}`);
    } else {
      const txt = assistantText(msg);
      const toolNames = msg.parts
        .filter((p): p is Extract<typeof p, { type: "tool" }> => p.type === "tool")
        .map((p) => p.name);
      if (txt) {
        const toolSuffix = toolNames.length > 0 ? ` *(tools: ${Array.from(new Set(toolNames)).slice(0, 5).join(", ")})*` : "";
        recentEntries.push(`- **Assistant${toolSuffix}:** ${truncate(txt, 900)}`);
      } else if (toolNames.length > 0) {
        recentEntries.push(`- **Assistant:** ran tools (${Array.from(new Set(toolNames)).slice(0, 6).join(", ")})`);
      }
    }
  }

  if (recentEntries.length > 0) {
    lines.push("");
    lines.push("## Recent Progress");
    // Reserve space for pending prompt + footer so we never truncate the pending prompt!
    const footerReserve = (pendingPrompt ? Math.min(pendingPrompt.length, 1400) + 180 : 0) + 220;
    let currentLen = lines.join("\n").length;
    for (const entry of recentEntries) {
      if (currentLen + entry.length + 2 > maxChars - footerReserve) {
        // Always try to keep at least the very last entry, trimmed to fit.
        const remaining = maxChars - footerReserve - currentLen - 2;
        if (remaining > 120) {
          lines.push(truncate(entry, remaining));
        }
        break;
      }
      lines.push(entry);
      currentLen += entry.length + 1;
    }
  }

  // 7. Pending Request (high priority — always kept intact up to 1400 chars)
  if (pendingPrompt) {
    lines.push("");
    lines.push("## Pending Request to Complete");
    lines.push(truncate(pendingPrompt, 1400));
  }

  // 8. Closing instruction
  lines.push("");
  lines.push(
    pendingPrompt
      ? "Pick up seamlessly from here and complete the pending request without repeating already-finished work."
      : "Pick up seamlessly from here in this workspace without repeating already-finished work.",
  );

  return {
    prompt: truncate(lines.join("\n"), maxChars),
    stats: {
      userTurns: userMessages.length,
      assistantTurns: assistantMessages.length,
      filesCount: touchedFiles.length,
      hasPlan: plan.length > 0,
      hasPendingPrompt: pendingPrompt !== null,
    },
  };
}

/**
 * Slices a live `ChatTranscript` through `messageId` (inclusive), matching
 * either the exact id or a wake-split synthetic id (`<base>:wake-<n>`).
 * Prevents any later turns from leaking into a branched carry-over chat.
 */
export function sliceTranscriptThroughMessage(
  transcript: ChatTranscript,
  messageId: string,
): ChatTranscript {
  const baseId = messageId.replace(/:wake-\d+$/, "");
  let cutIndex = -1;
  for (let i = 0; i < transcript.messages.length; i += 1) {
    const id = transcript.messages[i].id;
    if (id === messageId || id === baseId) {
      cutIndex = i;
      break;
    }
  }
  if (cutIndex < 0) return transcript;
  return {
    ...transcript,
    messages: transcript.messages.slice(0, cutIndex + 1),
  };
}

export interface CarryOverForkBriefInput {
  readonly sourceLabel: string;
  readonly sourceModel?: string | null;
  readonly workspacePath?: string;
  readonly transcript: ChatTranscript;
  readonly messageId: string;
  readonly maxChars?: number;
}

/**
 * Builds an honest, zero-API-cost carry-over context brief up to a selected
 * message when an agent does not support native turn-level session forking.
 */
export function buildCarryOverForkBrief(input: CarryOverForkBriefInput): HandoffBriefResult {
  const maxChars = Math.max(800, input.maxChars ?? DEFAULT_MAX_CHARS);
  const sliced = sliceTranscriptThroughMessage(input.transcript, input.messageId);
  const dialogue = sliced.messages.filter(
    (m): m is ChatUserMessage | ChatAssistantMessage => m.role === "user" || m.role === "assistant",
  );
  const userMessages = dialogue.filter((m): m is ChatUserMessage => m.role === "user" && m.text.trim().length > 0);
  const assistantMessages = dialogue.filter((m): m is ChatAssistantMessage => m.role === "assistant");
  const touchedFiles = extractTouchedFiles(sliced);
  const plan = sliced.plan ?? [];
  const lastMessage = dialogue[dialogue.length - 1];
  const endedOnUser = lastMessage?.role === "user" && lastMessage.text.trim().length > 0;
  const pendingPrompt = endedOnUser ? lastMessage.text.trim() : null;

  const lines: string[] = [];
  const modelNote = input.sourceModel ? ` (${input.sourceModel})` : "";
  lines.push(`# Continued in new chat from ${input.sourceLabel}${modelNote}`);
  lines.push("");
  lines.push(
    "You are starting a fresh branch carrying over context up to a selected message from an earlier conversation in this workspace (not a native provider-state fork).",
  );
  if (input.workspacePath) {
    lines.push(`Workspace: \`${input.workspacePath}\``);
  }

  const firstUser = userMessages[0] ?? null;
  if (firstUser && (userMessages.length > 1 || !pendingPrompt || firstUser.text.trim() !== pendingPrompt)) {
    lines.push("");
    lines.push("## Original Goal");
    lines.push(truncate(firstUser.text, 700));
  }

  if (plan.length > 0) {
    lines.push("");
    lines.push("## Plan");
    for (const step of plan.slice(0, 12)) {
      lines.push(`- ${planMark(step.status)} ${truncate(step.text, 180)}`);
    }
  }

  if (touchedFiles.length > 0) {
    lines.push("");
    lines.push("## Files Touched / Referenced Up To Here");
    for (const file of touchedFiles) {
      lines.push(`- \`${file}\``);
    }
  }

  const recent = dialogue.slice(-MAX_RECENT_TURNS);
  const recentEntries: string[] = [];
  for (const msg of recent) {
    if (msg.role === "user") {
      const txt = msg.text.trim();
      if (!txt) continue;
      if (pendingPrompt && msg === lastMessage) continue;
      if (firstUser && msg === firstUser && dialogue.length <= 2) continue;
      recentEntries.push(`- **User:** ${truncate(txt, 500)}`);
    } else {
      const txt = assistantText(msg);
      const toolNames = msg.parts
        .filter((p): p is Extract<typeof p, { type: "tool" }> => p.type === "tool")
        .map((p) => p.name);
      if (txt) {
        const toolSuffix = toolNames.length > 0 ? ` *(tools: ${Array.from(new Set(toolNames)).slice(0, 5).join(", ")})*` : "";
        recentEntries.push(`- **Assistant${toolSuffix}:** ${truncate(txt, 900)}`);
      } else if (toolNames.length > 0) {
        recentEntries.push(`- **Assistant:** ran tools (${Array.from(new Set(toolNames)).slice(0, 6).join(", ")})`);
      }
    }
  }

  if (recentEntries.length > 0) {
    lines.push("");
    lines.push("## Context Up To Branch Point");
    const footerReserve = (pendingPrompt ? Math.min(pendingPrompt.length, 1400) + 180 : 0) + 220;
    let currentLen = lines.join("\n").length;
    for (const entry of recentEntries) {
      if (currentLen + entry.length + 2 > maxChars - footerReserve) {
        const remaining = maxChars - footerReserve - currentLen - 2;
        if (remaining > 120) lines.push(truncate(entry, remaining));
        break;
      }
      lines.push(entry);
      currentLen += entry.length + 1;
    }
  }

  if (pendingPrompt) {
    lines.push("");
    lines.push("## User Request At Branch Point");
    lines.push(truncate(pendingPrompt, 1400));
  }

  lines.push("");
  lines.push(
    pendingPrompt
      ? "Continue from the user request above using this carried-over context."
      : "Acknowledge in one short line that you have the context up to this point, and wait for the user's next direction.",
  );

  return {
    prompt: truncate(lines.join("\n"), maxChars),
    stats: {
      userTurns: userMessages.length,
      assistantTurns: assistantMessages.length,
      filesCount: touchedFiles.length,
      hasPlan: plan.length > 0,
      hasPendingPrompt: pendingPrompt !== null,
    },
  };
}

/**
 * Collects all available handoff targets (saved Profiles, built-in harnesses,
 * and enabled Custom / ACP Registry agents), tagging whichever target matches
 * the current session.
 */
export function collectHandoffTargets(params: {
  profiles: readonly HarnessProfile[];
  connections: readonly ModelConnectionView[];
  customAgents: readonly CustomAgentRecord[];
  accounts?: readonly AccountView[];
  current: HandoffSourceIdentity;
}): HandoffTarget[] {
  const { profiles, connections, customAgents, accounts = [], current } = params;
  const connById = new Map(connections.map((c) => [c.id, c]));
  const targets: HandoffTarget[] = [];

  // 0. Alternate subscription sign-ins on harnesses with >= 2 accounts (T-105 Phase 3 failover)
  const countByHarness = new Map<string, number>();
  for (const acct of accounts) {
    countByHarness.set(acct.harness, (countByHarness.get(acct.harness) ?? 0) + 1);
  }
  const orderedAccounts = [...accounts].sort((a, b) => {
    const aSame = a.harness === current.type ? 0 : 1;
    const bSame = b.harness === current.type ? 0 : 1;
    if (aSame !== bSame) return aSame - bSame;
    const score = (acct: AccountView): number => {
      const rateLimitPenalty = acct.status === "rate_limited" || acct.quota?.rateLimited ? 10 : 0;
      const util = acct.quota
        ? Math.max(acct.quota.fiveHour.utilization, acct.quota.sevenDay.utilization)
        : 0.4;
      return rateLimitPenalty + util;
    };
    return score(a) - score(b);
  });
  for (const acct of orderedAccounts) {
    if ((countByHarness.get(acct.harness) ?? 0) < 2) continue;
    if (acct.status === "signed_out" || acct.status === "expired") continue;
    const harnessName = findAgentAdapter(acct.harness)?.displayName ?? acct.harness;
    const pctText = acct.quota
      ? `${Math.round(acct.quota.fiveHour.utilization * 100)}% 5h used`
      : "Sign-in";
    const subParts = [pctText, acct.planTier, acct.orgName].filter(Boolean);
    targets.push({
      key: `account:${acct.id}`,
      kind: "account",
      terminalType: acct.harness,
      label: `${harnessName} · ${acct.label}`,
      subtitle: subParts.join(" · "),
      accountId: acct.id,
      supportsChat: agentSupportsChat(acct.harness),
      isCurrent: current.type === acct.harness && current.accountId === acct.id && !current.profileId,
    });
  }

  // 1. Saved Harness Profiles (e.g. Claude · OpenRouter Free, Codex · OpenRouter Free)
  for (const profile of profiles) {
    const conn = profile.connectionId ? connById.get(profile.connectionId) : null;
    const harnessLabel = findAgentAdapter(profile.harnessId)?.displayName ?? profile.harnessId;
    const parts = [
      conn ? conn.name : `${harnessLabel} (default)`,
      profile.defaultModel || undefined,
    ].filter(Boolean);
    targets.push({
      key: `profile:${profile.id}`,
      kind: "profile",
      terminalType: profile.harnessId,
      label: profile.label,
      subtitle: parts.join(" · "),
      profileId: profile.id,
      supportsChat: true,
      isCurrent: current.profileId === profile.id,
    });
  }

  // 2. Built-in Harnesses
  for (const adapter of listAgentAdapters()) {
    const id = adapter.id as ProfileHarnessId;
    targets.push({
      key: `harness:${id}`,
      kind: "harness",
      terminalType: id,
      label: adapter.displayName,
      subtitle: "Built-in subscription / CLI",
      supportsChat: agentSupportsChat(adapter.id),
      isCurrent: current.type === id && !current.profileId && !current.customAgentId,
    });
  }

  // 3. Enabled Custom / ACP Registry agents
  for (const agent of customAgents) {
    if (!agent.enabled) continue;
    const supportsChat = customAgentSupportsChat(agent);
    targets.push({
      key: `custom:${agent.id}`,
      kind: "custom",
      terminalType: "custom",
      label: agent.name,
      subtitle: supportsChat
        ? `ACP Chat${agent.registryVersion ? ` · v${agent.registryVersion}` : ""}`
        : `Terminal CLI · ${agent.command}`,
      customAgentId: agent.id,
      iconUrl: agent.iconUrl,
      supportsChat,
      isCurrent: current.type === "custom" && current.customAgentId === agent.id,
    });
  }

  return targets;
}

/**
 * Picks the smartest default handoff target given the available targets and
 * the reason for handing off.
 *
 * When handing off from a usage limit or error, prefers a non-current saved
 * Profile (e.g., OpenRouter / Ollama) first, then another built-in harness,
 * then a chat-capable custom ACP agent.
 */
export function pickDefaultHandoffTarget(
  targets: readonly HandoffTarget[],
  reason: HandoffReason,
): HandoffTarget | null {
  const nonCurrent = targets.filter((t) => !t.isCurrent);
  const pool = nonCurrent.length > 0 ? nonCurrent : targets;
  if (pool.length === 0) return null;

  if (reason === "limit" || reason === "error") {
    return (
      pool.find((t) => t.kind === "account") ??
      pool.find((t) => t.kind === "profile") ??
      pool.find((t) => t.kind === "harness") ??
      pool.find((t) => t.kind === "custom" && t.supportsChat) ??
      pool[0]
    );
  }

  return (
    pool.find((t) => t.kind === "account") ??
    pool.find((t) => t.kind === "profile") ??
    pool.find((t) => t.kind === "harness") ??
    pool.find((t) => t.supportsChat) ??
    pool[0]
  );
}
