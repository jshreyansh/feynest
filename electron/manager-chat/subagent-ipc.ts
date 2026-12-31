import type { TraceRequest } from "./subagent-traces";
import type { SubagentRun, SubagentTracePage } from "../../shared/chat-subagents";
interface Engine {
  getSubagentRuns(id: string): SubagentRun[];
  getSubagentTrace(req: TraceRequest): Promise<SubagentTracePage>;
  stopSubagent(req: {
    terminalId: string;
    runId: string;
  }): {
    ok: boolean;
    reason?: string;
  };
}
export function validSubagentRequest(value: unknown): value is TraceRequest {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return false;
  const r = value as Record<string, unknown>;
  return Object.keys(r).every(k => ["terminalId", "runId", "cursor", "limit"].includes(k)) && typeof r.terminalId === "string" && /^[A-Za-z0-9._:-]{1,256}$/.test(r.terminalId) && typeof r.runId === "string" && /^[A-Za-z0-9._:-]{1,256}$/.test(r.runId) &&
    (r.cursor === undefined || r.cursor === null || (typeof r.cursor === "string" && r.cursor.length <= 320)) &&
    (r.limit === undefined || (typeof r.limit === "number" && Number.isInteger(r.limit) && r.limit >= 1 && r.limit <= 200));
}
/** Narrow handlers: ownership of run/terminal pairs is enforced by the engine. */
export function registerSubagentIpc<E>(ipc: {
  handle(channel: string, callback: (event: E, value: unknown) => unknown): void;
}, engine: Engine, ownWindow: (event: E) => boolean): void {
  ipc.handle("chat:subagent-runs", (event, id) => ownWindow(event) && typeof id === "string" && /^[A-Za-z0-9._:-]{1,256}$/.test(id) ? engine.getSubagentRuns(id) : []);
  ipc.handle("chat:subagent-trace", (event, request) => {
    if (!ownWindow(event) || !validSubagentRequest(request))
      return { ok: false, runId: "", completeness: "unavailable", entries: [], reason: "Invalid scoped trace request" };
    return engine.getSubagentTrace(request);
  });
  ipc.handle("chat:stop-subagent", (event, request) => {
    if (!ownWindow(event) || !validSubagentRequest(request) || Object.keys(request).some(k => k !== "terminalId" && k !== "runId"))
      return { ok: false, reason: "Invalid scoped subagent request" };
    return engine.stopSubagent(request);
  });
}
