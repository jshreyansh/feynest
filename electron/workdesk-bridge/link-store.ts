import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { WorkdeskLinkError, normalizeLinkEndpoints, deterministicLinkId, viewerSideOf, viewerWhoCanStartToCanonical, parseWorkdeskLink, parseWorkdeskAddress, type WorkdeskLink, type WorkdeskAddress, type WhoCanStart, type ViewerWhoCanStart, type LinkCanSend, type LinkWhenAsleep } from "../../shared/workdesk-links.js";

export class WorkdeskLinkStore {
  private links = new Map<string, WorkdeskLink>();
  private listeners = new Set<() => void>();
  constructor(private readonly filePath = path.join(os.homedir(), ".feynest", "workdesk-links.json")) {
    try { if (fs.existsSync(filePath)) {
      const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (data.version !== 1 || !Array.isArray(data.links)) throw new Error("Invalid workdesk links file.");
      for (const raw of data.links) { const link = parseWorkdeskLink(raw); this.links.set(link.id, link); }
    } } catch(error) { this.links.clear(); fs.renameSync(filePath,`${filePath}.corrupt.${Date.now()}`); console.warn("Corrupt workdesk links recovered:",error); }
  }
  all(): WorkdeskLink[] { return structuredClone([...this.links.values()]); }
  listForWorkdesk(viewer: WorkdeskAddress): WorkdeskLink[] { return this.all().filter(l => viewerSideOf(l, viewer)); }
  get(id: string): WorkdeskLink | null { return structuredClone(this.links.get(id) ?? null); }
  getPair(a: WorkdeskAddress, b: WorkdeskAddress): WorkdeskLink | null { return this.get(deterministicLinkId(a, b)); }
  private commit(next: Map<string, WorkdeskLink>): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ version: 1, links: [...next.values()] }), { mode: 0o600 });
      fs.renameSync(temp, this.filePath);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    this.links = next;
    for (const listener of this.listeners) listener();
  }
  createLink(opts: { a: WorkdeskAddress; b: WorkdeskAddress; whoCanStart?: WhoCanStart; canSend?: LinkCanSend; whenAsleep?: LinkWhenAsleep; userApproved: boolean; updatedByHost?: string; now?: number }): WorkdeskLink {
    if (opts.userApproved !== true) throw new WorkdeskLinkError("Creating a workdesk link requires user approval.", "consent_required");
    const { a, b } = normalizeLinkEndpoints(parseWorkdeskAddress(opts.a), parseWorkdeskAddress(opts.b));
    const id = deterministicLinkId(a, b);
    if (this.links.has(id)) throw new WorkdeskLinkError("These workdesks are already linked.", "already_linked");
    const at = opts.now ?? Date.now();
    const link: WorkdeskLink = { id, a, b, whoCanStart: opts.whoCanStart ?? "both", canSend: opts.canSend ?? "messages_and_followups", whenAsleep: opts.whenAsleep ?? "ask", createdAt: at, updatedAt: at, updatedByHost: opts.updatedByHost ?? "self" };
    this.commit(new Map(this.links).set(id, link)); return structuredClone(link);
  }
  private member(id: string, viewer: WorkdeskAddress): WorkdeskLink {
    const link = this.get(id);
    if (!link) throw new WorkdeskLinkError("Workdesk link not found.", "not_linked");
    if (!viewerSideOf(link, viewer)) throw new WorkdeskLinkError("Viewer is not part of this workdesk link.", "not_member");
    return link;
  }
  updateLink(opts: { linkId: string; viewer: WorkdeskAddress; whoCanStart?: ViewerWhoCanStart; canSend?: LinkCanSend; whenAsleep?: LinkWhenAsleep; updatedByHost?: string; now?: number }): WorkdeskLink {
    const link = this.member(opts.linkId, opts.viewer);
    const next = { ...link, whoCanStart: opts.whoCanStart === undefined ? link.whoCanStart : viewerWhoCanStartToCanonical(link, opts.viewer, opts.whoCanStart), canSend: opts.canSend ?? link.canSend, whenAsleep: opts.whenAsleep ?? link.whenAsleep, updatedAt: opts.now ?? Date.now(), updatedByHost: opts.updatedByHost ?? "self" };
    this.commit(new Map(this.links).set(link.id, next)); return structuredClone(next);
  }
  removeLink(id: string, viewer: WorkdeskAddress): boolean {
    if (!this.links.has(id)) return false;
    this.member(id, viewer); const next = new Map(this.links); next.delete(id); this.commit(next); return true;
  }
  applyRemoteSync(event: { upsert: WorkdeskLink } | { removeLinkId: string }): boolean {
    const next = new Map(this.links);
    if ("upsert" in event) {
      const link = parseWorkdeskLink(event.upsert), prev = next.get(link.id);
      if (prev && prev.updatedAt >= link.updatedAt) return false;
      next.set(link.id, link);
    } else if (!next.delete(event.removeLinkId)) return false;
    this.commit(next); return true;
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
}
