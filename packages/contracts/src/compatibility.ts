import type { PublishedActivity } from "../../../shared/agent-activity";
import type { ContractCapabilitiesV1, ExecutionTargetV1, ObservationV1 } from "./execution-target";

/** New execution fields are emitted only after explicit v1 negotiation. */
export function negotiateCapabilities(peer?: ContractCapabilitiesV1 | null): boolean {
  return peer?.schema === "feynest/capabilities/v1"
    && Array.isArray(peer.protocols?.cloud) && peer.protocols.cloud.includes(1)
    && Array.isArray(peer.protocols?.execution) && peer.protocols.execution.includes(1)
    && Array.isArray(peer.features) && peer.features.includes("execution_v1");
}
export function serializeLegacyActivity(base: PublishedActivity, execution?: ExecutionTargetV1, peer?: ContractCapabilitiesV1): PublishedActivity & { executionV1?: ExecutionTargetV1 } {
  if (!["live", "moving", "closed"].includes(base.life)) throw new Error("Unsupported legacy activity life");
  const turn = base.turn;
  const result: PublishedActivity & { executionV1?: ExecutionTargetV1 } = {
    terminalId: base.terminalId, workdeskId: base.workdeskId, life: base.life,
    turn: {
      state: turn.state,
      ...(turn.state === "ended" ? { outcome: turn.outcome, ...(turn.error === undefined ? {} : { error: turn.error }) } : {}),
      seq: turn.seq, startedAt: turn.startedAt, endedAt: turn.endedAt,
    } as PublishedActivity["turn"],
    work: base.work.state === "none" ? { state: "none" } : { state: base.work.state, jobs: base.work.jobs.map((job) => ({ name: job.name, class: job.class })) },
    confidence: base.confidence,
  };
  if (base.tool !== undefined) result.tool = base.tool;
  if (execution && negotiateCapabilities(peer)) result.executionV1 = structuredClone(execution);
  return result;
}
export function routeRequestedExecution(kind: string, negotiated: boolean): { ok: true; kind: "local" | "paired_host" | "vendor_cloud" } | { ok: false; error: { code: "unsupported_operation" } } {
  if (!negotiated || (kind !== "local" && kind !== "paired_host" && kind !== "vendor_cloud")) return { ok: false, error: { code: "unsupported_operation" } };
  return { ok: true, kind };
}
/** Live v1 uses lastConfirmedAt. The draft lastObservedAt field is not a wire alias. */
export function normalizeObservation(raw: ObservationV1, now = Date.now(), maxAgeMs = 60_000): ObservationV1 {
  const timestamp = raw.lastConfirmedAt;
  const validTime = typeof timestamp === "number" && Number.isSafeInteger(timestamp) && timestamp >= 0 && timestamp <= now;
  const stale = !validTime || !Number.isFinite(maxAgeMs) || maxAgeMs < 0 || now - timestamp! > maxAgeMs;
  const validState = ["starting", "working", "waiting_human", "idle", "finished", "failed", "unknown"].includes(raw.remoteState);
  const unavailable = stale || raw.attachment !== "attached" || raw.certainty !== "authoritative" || !validState;
  return { ...raw, remoteState: unavailable ? "unknown" : raw.remoteState, certainty: unavailable ? "unknown" : raw.certainty, lastConfirmedAt: validTime ? timestamp : null };
}
export function computeExportWindow(paidAccessEndedAt: number): number {
  const result = paidAccessEndedAt + 90 * 24 * 60 * 60 * 1000;
  if (!Number.isSafeInteger(paidAccessEndedAt) || paidAccessEndedAt < 0 || !Number.isSafeInteger(result)) throw new Error("Invalid access expiry timestamp");
  return result;
}
