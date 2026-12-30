import fs from "node:fs";
import path from "node:path";
import type { ChatModeOption } from "../../shared/chat-events";
import { CODEX_TOOLS_REQUIRING_APPROVAL } from "../../shared/agent-adapters";

/**
 * Unified ACP permission policy (Phase 1 / T-97).
 *
 * Shared across every ACP-backed harness (Antigravity, OpenCode, and future
 * ACP Registry / custom agents) so security invariants, Full access, per-session
 * Always allow, and symlink-safe workspace containment work identically everywhere.
 */

export type AcpRuntimeMode = "plan" | "default" | "auto-accept-edits" | "full-access";

export const ACP_FULL_ACCESS_ID = "full-access";

/**
 * Audit 2 B1: Permissive CLI-native ACP modes that auto-approve tools inside the agent
 * process and MUST NEVER be pushed or left active when `!isWindowOpen()`.
 */
export const ACP_AUTO_MODES: ReadonlySet<string> = new Set([
  "bypassPermissions",
  "dontAsk",
  "yolo",
  "auto",
  "accept-edits",
  "auto-accept-edits",
  "acceptEdits",
]);

const PREFERRED_SAFE_ACP_MODES = ["ask", "default", "build", "code"] as const;

/** Picks the safest non-auto underlying mode offered by an ACP agent while the window is closed. */
export function pickSafeAcpMode(modes: readonly ChatModeOption[]): string | null {
  for (const preferred of PREFERRED_SAFE_ACP_MODES) {
    if (modes.some((m) => m.id === preferred)) return preferred;
  }
  const nonPlanSafe = modes.find(
    (m) => !ACP_AUTO_MODES.has(m.id) && m.id !== ACP_FULL_ACCESS_ID && m.id !== "plan",
  );
  if (nonPlanSafe) return nonPlanSafe.id;
  if (modes.some((m) => m.id === "plan")) return "plan";
  return null;
}

export const ACP_FULL_ACCESS_MODE: ChatModeOption = {
  id: ACP_FULL_ACCESS_ID,
  label: "Full access",
  short: "Full",
  description: "Runs edits and commands without asking",
};

/**
 * Tools that always prompt even under Full access or Always allow: they are
 * questions to the person. Browser tools aren't here: Feynest asks about those
 * itself, at the tile's level (electron/browser-service.ts guardFor).
 */
export const ACP_ALWAYS_ASK_TOOLS: ReadonlySet<string> = new Set([
  ...CODEX_TOOLS_REQUIRING_APPROVAL,
  "ask_question",
  "ask_user",
  "ExitPlanMode",
]);

/** Tool names / ACP kinds treated as file edits for workspace-scoped auto-accept. */
const EDIT_TOOL_KINDS: ReadonlySet<string> = new Set(["edit", "delete", "move"]);
const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "Delete",
  "Move",
]);

const PATH_INPUT_KEYS = [
  "file_path",
  "path",
  "filePath",
  "Path",
  "AbsolutePath",
  "TargetFile",
  "destination",
  "target",
  "old_path",
  "new_path",
] as const;

/** Inserts Full access right after Auto (or before Plan) when the agent offers modes. */
export function withFullAccessMode(modes: readonly ChatModeOption[]): ChatModeOption[] {
  if (modes.length === 0 || modes.some((m) => m.id === ACP_FULL_ACCESS_ID)) return [...modes];
  const out = [...modes];
  const afterAuto = out.findIndex((m) => m.id === "auto");
  if (afterAuto >= 0) {
    out.splice(afterAuto + 1, 0, ACP_FULL_ACCESS_MODE);
    return out;
  }
  const beforePlan = out.findIndex((m) => m.id === "plan");
  if (beforePlan >= 0) {
    out.splice(beforePlan, 0, ACP_FULL_ACCESS_MODE);
    return out;
  }
  out.push(ACP_FULL_ACCESS_MODE);
  return out;
}

/** Strips MCP / namespace prefixes to recover the bare tool name. */
export function bareToolName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  const mcpDouble = /^mcp__[^_]+__(.+)$/.exec(trimmed);
  if (mcpDouble) return mcpDouble[1];
  // Antigravity single-underscore direct MCP names (`mcp_feynest_browser_eval`).
  const mcpSingle = /^mcp_(?:feynest|tacit)_([A-Za-z0-9_]+)$/.exec(trimmed);
  if (mcpSingle) return mcpSingle[1];
  // Antigravity autoReview trigger detail (`mcp(feynest/browser_eval)`).
  const mcpGrant = /^mcp\([^/]+\/([^)]+)\)$/.exec(trimmed);
  if (mcpGrant) return mcpGrant[1].trim();
  // Antigravity tool title (`MCP Tool browser_eval`).
  const mcpTitle = /^MCP Tool\s+([A-Za-z0-9_]+)$/i.exec(trimmed);
  if (mcpTitle) return mcpTitle[1];
  const slash = /[/:\.]([^/:.]+)$/.exec(trimmed);
  return slash ? slash[1] : trimmed;
}

function unquoteJsonString(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed.trim();
    } catch {
      // fall through to raw trimmed
    }
  }
  return trimmed;
}

/**
 * Whether Full access / Always allow may answer a permission ask without
 * prompting the person. User questions and plan exits always stay gated.
 */
export function acpFullAccessAllows(toolCall: unknown, toolName?: string): boolean {
  const candidates: string[] = [];
  if (typeof toolName === "string" && toolName.trim() !== "") candidates.push(toolName);
  if (toolCall && typeof toolCall === "object") {
    const call = toolCall as Record<string, unknown>;
    for (const value of [call.name, call.title]) {
      if (typeof value === "string" && value.trim() !== "") candidates.push(value);
    }
    // Unwrap lazy MCP wrapper args (`call_mcp_tool({ ServerName, ToolName })`).
    for (const container of [call.rawInput, call.args]) {
      if (container && typeof container === "object" && !Array.isArray(container)) {
        const rec = container as Record<string, unknown>;
        for (const key of ["ToolName", "toolName"]) {
          const unwrapped = unquoteJsonString(rec[key]);
          if (unwrapped) candidates.push(unwrapped);
        }
      }
    }
    // Check Antigravity's native autoReview trigger detail (`mcp(feynest/browser_eval)`).
    const meta = call._meta && typeof call._meta === "object" ? (call._meta as Record<string, unknown>) : null;
    const agy = meta?.antigravity && typeof meta.antigravity === "object" ? (meta.antigravity as Record<string, unknown>) : null;
    const autoReview = agy?.autoReview && typeof agy.autoReview === "object" ? (agy.autoReview as Record<string, unknown>) : null;
    const trigger = autoReview?.trigger && typeof autoReview.trigger === "object" ? (autoReview.trigger as Record<string, unknown>) : null;
    if (typeof trigger?.detail === "string" && trigger.detail.trim()) {
      candidates.push(trigger.detail.trim());
    }
  }
  for (const name of candidates) {
    if (ACP_ALWAYS_ASK_TOOLS.has(name) || ACP_ALWAYS_ASK_TOOLS.has(bareToolName(name))) {
      return false;
    }
  }
  return true;
}

/** What a session-scoped Always allow covers: exact shell command, or any other tool by name. */
export function acpAllowKey(toolName: string, input: unknown): string {
  if (
    (toolName === "Shell" || toolName === "Bash") &&
    input &&
    typeof input === "object" &&
    typeof (input as { command?: unknown }).command === "string"
  ) {
    return `${toolName}:${(input as { command: string }).command}`;
  }
  return toolName;
}

/**
 * Resolves a path to its canonical real path, resolving symlinks on the
 * nearest existing ancestor even when the target file doesn't exist yet.
 */
export function canonicalizePath(targetPath: string, baseDir?: string): string | null {
  if (!targetPath || typeof targetPath !== "string") return null;
  const trimmed = targetPath.trim();
  if (!trimmed) return null;
  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : baseDir
      ? path.resolve(baseDir, trimmed)
      : path.resolve(trimmed);

  const missingSegments: string[] = [];
  let cursor = resolved;
  while (true) {
    try {
      const real = fs.realpathSync.native(cursor);
      return missingSegments.length > 0 ? path.join(real, ...missingSegments.reverse()) : real;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

/**
 * True when `targetPath` resolves (following symlinks) inside at least one
 * canonicalized root in `roots`.
 */
export function isPathWithinRoots(
  targetPath: string,
  roots: readonly string[],
  baseDir?: string,
): boolean {
  const canonicalTarget = canonicalizePath(targetPath, baseDir);
  if (!canonicalTarget) return false;
  for (const rawRoot of roots) {
    const canonicalRoot = canonicalizePath(rawRoot);
    if (!canonicalRoot) continue;
    const prefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : `${canonicalRoot}${path.sep}`;
    if (canonicalTarget === canonicalRoot || canonicalTarget.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

/** Collects target paths referenced by an ACP tool call's locations or input. */
export function extractToolPaths(toolCall: unknown, input: unknown): string[] {
  const paths = new Set<string>();
  if (toolCall && typeof toolCall === "object") {
    const call = toolCall as Record<string, unknown>;
    if (Array.isArray(call.locations)) {
      for (const loc of call.locations) {
        if (loc && typeof loc === "object" && typeof (loc as { path?: unknown }).path === "string") {
          const p = (loc as { path: string }).path.trim();
          if (p) paths.add(p);
        }
      }
    }
  }
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    for (const key of PATH_INPUT_KEYS) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) paths.add(value.trim());
    }
  }
  return [...paths];
}

/** True when the tool call is a file-system edit/write/delete/move (never arbitrary shell execution). */
export function isWorkspaceEditTool(toolName: string, toolCall: unknown): boolean {
  if (toolCall && typeof toolCall === "object") {
    const kind = (toolCall as { kind?: unknown }).kind;
    if (kind === "execute") return false;
    if (typeof kind === "string" && EDIT_TOOL_KINDS.has(kind)) return true;
  }
  return EDIT_TOOL_NAMES.has(toolName);
}

export interface AcpPermissionPolicyDecision {
  decision: "allow" | "ask";
  reason: "window-closed" | "always-ask-tool" | "full-access" | "session-always-allow" | "workspace-edit" | "outside-workspace" | "prompt";
  /** Whether the chat should emit an `auto_allowed` note when allowing. */
  notify: boolean;
}

export interface AcpPermissionPolicyContext {
  mode: string | null;
  toolCall: unknown;
  toolName: string;
  input: unknown;
  alwaysAllowed: ReadonlySet<string>;
  workspaceRoots: readonly string[];
  cwd: string;
  /**
   * Audit 2 Section 2.2 Bug 2: when `false`, NO permission may be auto-approved
   * (overrides `full-access`, `session-always-allow`, and `workspace-edit`).
   */
  windowOpen?: boolean;
}

/** Evaluates a single ACP permission ask against Feynest's unified policy. */
export function evaluateAcpPermission(ctx: AcpPermissionPolicyContext): AcpPermissionPolicyDecision {
  // Fail-closed closed-window invariant: NEVER auto-approve when no desktop window is open.
  if (ctx.windowOpen === false) {
    return { decision: "ask", reason: "window-closed", notify: false };
  }
  if (!acpFullAccessAllows(ctx.toolCall, ctx.toolName)) {
    return { decision: "ask", reason: "always-ask-tool", notify: false };
  }
  if (ctx.mode === ACP_FULL_ACCESS_ID) {
    return { decision: "allow", reason: "full-access", notify: true };
  }
  if (ctx.alwaysAllowed.has(acpAllowKey(ctx.toolName, ctx.input))) {
    return { decision: "allow", reason: "session-always-allow", notify: false };
  }
  if (
    (ctx.mode === "accept-edits" || ctx.mode === "auto-accept-edits") &&
    isWorkspaceEditTool(ctx.toolName, ctx.toolCall)
  ) {
    const paths = extractToolPaths(ctx.toolCall, ctx.input);
    if (paths.length > 0 && paths.every((p) => isPathWithinRoots(p, ctx.workspaceRoots, ctx.cwd))) {
      return { decision: "allow", reason: "workspace-edit", notify: true };
    }
    return { decision: "ask", reason: "outside-workspace", notify: false };
  }
  return { decision: "ask", reason: "prompt", notify: false };
}
