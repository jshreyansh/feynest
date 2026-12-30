/**
 * Progressive MCP Tool Packs (Phase 2).
 *
 * Exposing all ~73 Feynest MCP tools to every child worker inflates tool-schema
 * context tokens and blurs role boundaries. Managers and unlabelled terminals
 * keep `full` (100% backward compatible), while role-scoped spawns pass
 * `FEYNEST_TOOL_PACK` to expose only the compact tool pack that role needs.
 */

export type ToolPackId =
  | "full"
  | "implementor"
  | "researcher"
  | "reviewer"
  | "browser"
  | "curator";

export const TOOL_PACK_ENV = "FEYNEST_TOOL_PACK";

const CORE_READ_TOOLS = [
  "read_canvas",
  "list_nodes",
  "get_node_state",
  "get_workspace_summary",
  "recall",
  "query_memory",
  "list_tasks",
  "get_task",
  "get_artifact",
  "list_linked_workdesks",
  "ask",
  "send_to_connected",
  "react_to_message",
  "bug_diagnose",
] as const;

const RESEARCHER_TOOLS = new Set<string>([
  ...CORE_READ_TOOLS,
  "report_part",
  "report_background",
]);

const REVIEWER_TOOLS = new Set<string>([
  ...RESEARCHER_TOOLS,
  "screenshot_artifact",
  "check_artifact",
  "get_procedure",
  "create_task",
  "suggest_task_text",
]);

const IMPLEMENTOR_TOOLS = new Set<string>([
  ...REVIEWER_TOOLS,
  "remember",
  "forget",
  "take_part",
  "finish_task",
  "ask_user",
  "ask_approval",
  "create_artifact",
  "update_artifact",
  "artifact_craft",
  "spawn_note",
  "update_note",
  "focus_node",
]);

const BROWSER_TOOLS = new Set<string>([
  "browser_list",
  "browser_snapshot",
  "browser_find",
  "browser_screenshot",
  "browser_act",
  "browser_navigate",
  "browser_click",
  "browser_read",
  "browser_wait",
  "browser_dialog",
  "browser_eval",
  "browser_list_logins",
  "browser_sign_in",
  "spawn_browser",
  "list_browser_profiles",
  "list_nodes",
  "get_node_state",
  "recall",
  "ask_user",
  "ask_approval",
  "report_part",
  "finish_task",
  "bug_diagnose",
]);

const CURATOR_TOOLS = new Set<string>([
  "recall",
  "query_memory",
  "remember",
  "forget",
  "curation_job",
  "submit_curation",
  "get_procedure",
  "report_procedure_applied",
  "list_tasks",
  "get_task",
  "list_nodes",
  "get_workspace_summary",
  "bug_diagnose",
]);

const PACK_SETS: Record<Exclude<ToolPackId, "full">, ReadonlySet<string>> = {
  researcher: RESEARCHER_TOOLS,
  reviewer: REVIEWER_TOOLS,
  implementor: IMPLEMENTOR_TOOLS,
  browser: BROWSER_TOOLS,
  curator: CURATOR_TOOLS,
};

export function normalizeToolPack(raw: unknown): ToolPackId {
  if (typeof raw !== "string") return "full";
  const clean = raw.trim().toLowerCase();
  if (
    clean === "full" ||
    clean === "implementor" ||
    clean === "researcher" ||
    clean === "reviewer" ||
    clean === "browser" ||
    clean === "curator"
  ) {
    return clean;
  }
  return "full";
}

/** Maps an optional spawn role name to its default MCP tool pack. */
export function toolPackForRole(role: unknown): ToolPackId {
  if (typeof role !== "string" || !role.trim()) return "full";
  const r = role.trim().toLowerCase();
  if (r === "manager" || r === "lead" || r === "coordinator" || r === "full") return "full";
  if (r === "researcher" || r === "research" || r === "explorer" || r === "auditor") return "researcher";
  if (r === "reviewer" || r === "review" || r === "qa" || r === "tester") return "reviewer";
  if (r === "implementor" || r === "dev" || r === "developer" || r === "builder" || r === "engineer" || r === "designer") return "implementor";
  if (r === "browser" || r === "web") return "browser";
  if (r === "curator" || r === "memory") return "curator";
  return "full";
}

/**
 * Whether a worker with this pack is expected to change files in its folder.
 * The one answer both for giving a worker its own worktree and for counting
 * who else is writing in a checkout.
 */
export function packCanWrite(pack: ToolPackId): boolean {
  return pack !== "researcher" && pack !== "reviewer" && pack !== "curator";
}

export function isToolAllowedInPack(toolName: string, pack: ToolPackId): boolean {
  if (pack === "full") return true;
  return PACK_SETS[pack].has(toolName);
}

export function listPackTools(pack: Exclude<ToolPackId, "full">): string[] {
  return [...PACK_SETS[pack]];
}
