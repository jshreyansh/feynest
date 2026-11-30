import type { IpcMain, IpcMainInvokeEvent } from "electron";
import type { ChatEngine } from "./chat-engine";

/** Only this app's window may operate on a chat, by its bounded identity. */
export function registerContextIpc(ipc: Pick<IpcMain, "handle">, engine: Pick<ChatEngine, "compact" | "configureContext">, ownsSender: (event: IpcMainInvokeEvent) => boolean): void {
  const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(id);
  ipc.handle("chat:compact", (event, id: unknown) => {
    if (!ownsSender(event) || !validId(id)) return { ok: false, reason: "Invalid chat." };
    return engine.compact(id);
  });
  ipc.handle("chat:context-policy", (event, id: unknown, policy: unknown) => {
    if (!ownsSender(event) || !validId(id)) return { ok: false, reason: "Invalid chat." };
    return engine.configureContext(id, policy);
  });
}
