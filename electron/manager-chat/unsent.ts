import type { ChatEvent } from "../../shared/chat-events";

/** Empties a driver's own line on Stop, handing back what the engine can keep for the person (T-147). */
export function returnUnsent(queued: Array<{ id?: string }>, emit: (event: ChatEvent) => void): void {
  for (const { id } of queued.splice(0)) if (id) emit({ kind: "message_returned", id });
}
