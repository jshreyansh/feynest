import { randomUUID } from "node:crypto";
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
  if (!note) return null;
  recheckProcedureDrift(store, place, note, environment);
  if (!eligibleProcedure(note, environment)) return null;
  const receipt = randomUUID();
  const recorded = store.recordEvent(scope, place, {
    type: "served", note: note.name, version: note.version, by: `terminal:${terminalId}`,
    evidence: note.evidence, detail: { surface: "get_procedure", receipt, audience: procedureAudience(place), environment },
  }, { servedProcedureVersion: note.version });
  if (!recorded) throw new Error("procedure serving could not be recorded; read it again");
  return { receipt, scope, name: note.name, description: note.description, version: note.version,
    body: note.body, evidence: note.evidence, strength: note.strength ?? "provisional",
    permission: PROCEDURE_PERMISSION_NOTICE };
}


export function procedureAudience(place: MemoryPlace) {
  return { workdeskId: place.workdeskId ?? null, folder: place.folder ?? null, worktree: place.worktree ?? null };
}

/** Unknown observations withhold; only observed contradictions change lifecycle. */
export function recheckProcedureDrift(store: MemoryStore, place: MemoryPlace, note: import("../shared/memory").MemoryNote,
  environment: ProcedureEnvironment): boolean {
  if (note.kind !== "procedure" || note.status !== "active" || note.tainted || note.replacedBy) return false;
  const applies = note.appliesTo;
  const drift = applies && ((applies.branch && environment.branch && applies.branch !== environment.branch) ||
    Object.entries(applies.tools ?? {}).some(([tool, version]) => {
      const have = environment.tools?.[tool];
      return have !== undefined && have !== version && !have.startsWith(`${version}.`);
    }));
  if (!drift) return false;
  const result = store.markRecheck(note.scope, place, note.name, { expectedVersion: note.version, by: "feynest", reason: "observed environment drift" });
  if (!result.ok && result.reason !== "conflict" && result.reason !== "state" && result.reason !== "missing") {
    throw new Error(`procedure recheck failed: ${result.reason}`);
  }
  return true;
}
