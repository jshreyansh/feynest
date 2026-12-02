import { execFileSync } from "node:child_process";
import { eligibleProcedure, PROCEDURE_PERMISSION_NOTICE, type ProcedureEnvironment } from "../shared/procedure-serving";
import type { MemoryScope } from "../shared/memory";
import type { MemoryPlace, MemoryStore } from "./memory-store";

/** No project commands are executed to discover tool versions. Unknown versions withhold. */
export function observeProcedureEnvironment(place: MemoryPlace): ProcedureEnvironment {
  const cwd = place.worktree ?? place.folder;
  if (!cwd) return {};
  try {
    const branch = execFileSync("git", ["-C", cwd, "branch", "--show-current"], {
      encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return branch ? { branch } : {};
  } catch {
    // Unknown is explicit input to the eligibility gate, never a match.
    return {};
  }
}

export function getProcedure(store: MemoryStore, place: MemoryPlace, scope: MemoryScope, name: string,
  environment: ProcedureEnvironment, terminalId: string) {
  const note = store.get(scope, place, name);
  if (!note || !eligibleProcedure(note, environment)) return null;
  const recorded = store.recordEvent(scope, place, {
    type: "served", note: note.name, version: note.version, by: `terminal:${terminalId}`,
    evidence: note.evidence, detail: { surface: "get_procedure" },
  }, { servedProcedureVersion: note.version });
  if (!recorded) throw new Error("procedure serving could not be recorded; read it again");
  return { scope, name: note.name, description: note.description, version: note.version,
    body: note.body, evidence: note.evidence, strength: note.strength ?? "provisional",
    permission: PROCEDURE_PERMISSION_NOTICE };
}
