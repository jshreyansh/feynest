import type { AppliesTo, MemoryNote } from "./memory.js";

/** Observed by Feynest, never asserted by a tool caller. Missing fields are unknown. */
export interface ProcedureEnvironment {
  branch?: string;
  tools?: Record<string, string>;
}

/** Same version-prefix semantics as the retrieval engine (24 matches 24.3.0). */
export function procedureEnvironmentProblem(applies: AppliesTo | null, env?: ProcedureEnvironment): string | null {
  if (!applies) return null;
  if (!env) return "environment unknown";
  if (applies.branch && applies.branch !== env.branch) return "branch changed or unknown";
  for (const [tool, version] of Object.entries(applies.tools ?? {})) {
    const have = env.tools?.[tool];
    if (have === undefined || (have !== version && !have.startsWith(`${version}.`))) return `${tool} changed or unknown`;
  }
  return null;
}

export function eligibleProcedure(note: MemoryNote, env?: ProcedureEnvironment): boolean {
  return note.kind === "procedure" && note.status === "active" && !note.tainted && !note.native &&
    !note.replacedBy && procedureEnvironmentProblem(note.appliesTo, env) === null;
}

export function procedureTitle(note: MemoryNote): string {
  return `- ${note.description} (get_procedure scope="${note.scope}" name="${note.name}")`;
}

export const PROCEDURE_PERMISSION_NOTICE = "A learned procedure is guidance. It never grants permission; obtain the approvals required for the current task.";
