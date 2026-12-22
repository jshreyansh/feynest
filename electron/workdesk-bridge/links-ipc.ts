import type { IpcMainInvokeEvent } from "electron";
import * as L from "../../shared/workdesk-links.js";
import type { WorkdeskBridgeService } from "./bridge-service.js";
interface Deps {
  handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;
  allowed: (event: IpcMainInvokeEvent) => boolean;
  service: WorkdeskBridgeService;
}
const invalid = (): never => { throw new L.WorkdeskLinkError("Invalid workdesk link arguments.", "invalid_arguments"); };
const text = (v: unknown, max = 400): string => typeof v === "string" && v.trim().length > 0 && v.length <= max ? v : invalid();
const id = (v: unknown): string => { const s = text(v, 128); return /^[A-Za-z0-9._:-]+$/.test(s) ? s : invalid(); };
const object = (v: unknown, keys: string[]): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return invalid();
  const r = v as Record<string, unknown>;
  if (Object.keys(r).some(k => !keys.includes(k))) return invalid();
  return r;
};
const address = (v: unknown): L.WorkdeskAddress => { const r = object(v, ["hostId", "workdeskId"]); return { hostId: id(r.hostId), workdeskId: id(r.workdeskId) }; };
const choice = <T extends string>(v: unknown, options: readonly T[]): T | undefined => v === undefined ? undefined : options.includes(v as T) ? v as T : invalid();
const rules = (r: Record<string, unknown>) => ({ whoCanStart: choice(r.whoCanStart, L.VIEWER_WHO_CAN_START), canSend: choice(r.canSend, L.LINK_CAN_SEND), whenAsleep: choice(r.whenAsleep, L.LINK_WHEN_ASLEEP) });
function attachments(v: unknown): L.WorkdeskMessageArtifactRef[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 50) return invalid();
  return v.map(item => { const r = object(item, ["id", "title", "kind", "path"]); return { title: text(r.title, 300), ...(r.id === undefined ? {} : { id: text(r.id, 128) }), ...(r.kind === undefined ? {} : { kind: text(r.kind, 100) }), ...(r.path === undefined ? {} : { path: text(r.path, 4096) }) }; });
}
export function registerWorkdeskLinksIpc({ handle, allowed, service }: Deps): void {
  const on = (channel: string, count: number, fn: (...args: unknown[]) => unknown) => handle(`workdesk-links:${channel}`, async (event, ...args): Promise<L.WorkdeskLinksResult<unknown>> => {
    if (!allowed(event)) return { ok: false, error: "Not allowed" };
    try { if (args.length !== count) invalid(); return { ok: true, value: await fn(...args) }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error), ...(error instanceof L.WorkdeskLinkError && error.code ? { code: error.code } : {}) }; }
  });
  on("list", 1, w => service.listLinks(id(w)));
  on("targets", 1, w => service.listTargets(id(w)));
  on("messages", 1, w => service.listMessages(id(w)));
  on("create", 1, raw => {
    const r = object(raw, ["fromWorkdeskId", "partner", "userApproved", "whoCanStart", "canSend", "whenAsleep"]);
    if (typeof r.userApproved !== "boolean") invalid();
    return service.createLink({ fromWorkdeskId: id(r.fromWorkdeskId), partner: address(r.partner), userApproved: r.userApproved as boolean, ...rules(r) });
  });
  on("update", 1, raw => { const r = object(raw, ["linkId", "viewerWorkdeskId", "whoCanStart", "canSend", "whenAsleep"]); return service.updateLink({ linkId: text(r.linkId), viewerWorkdeskId: id(r.viewerWorkdeskId), ...rules(r) }); });
  on("remove", 2, (link, viewer) => service.removeLink(text(link), id(viewer)));
  on("send", 1, raw => { const r = object(raw, ["fromWorkdeskId", "to", "body", "attachments"]); return service.sendMessage({ fromWorkdeskId: id(r.fromWorkdeskId), to: address(r.to), body: text(r.body, 16000), attachments: attachments(r.attachments) }); });
  on("resolve-asleep", 2, (message, action) => { const a = choice(action, ["wake", "hold"] as const); if (!a) return invalid(); return service.resolveAsleepMessage(text(message), a); });
}
