import path from "node:path";
import { sanitizeCompoundFolderLabel } from "./state-snapshot";
import { listSessionsForProjectsPaged, type SessionSearchEntry } from "../session-search-index";
import { canonicalPathKey } from "../opencode-session";
import type { ChatTranscript } from "../../shared/chat-transcript";
import type { MobilePastSession } from "../../shared/mobile-protocol";

/** Internal only. Paths never enter relay frames. */
export interface HistoryFolder { folderId: string; folderName: string; path: string; sessionIds?: string[] }
export interface PastSessionPage { entries: MobilePastSession[]; total: number; hasMore: boolean }
export interface MobileHistoryDeps {
  folders(workdeskId: string): Promise<HistoryFolder[]>;
  read(entry: SessionSearchEntry): Promise<ChatTranscript>;
  continue(workdeskId: string, entry: SessionSearchEntry): Promise<import("./bridge").SpawnAgentResult>;
}

/** Re-resolve each key in its workdesk. A phone can never supply a path to read or launch. */
export class MobileHistory {
  constructor(private deps: MobileHistoryDeps) {}
  private async scoped(workdeskId: string) {
    const folders = await this.deps.folders(workdeskId);
    const page = await listSessionsForProjectsPaged(folders.map(f => f.path), { limit: Number.MAX_SAFE_INTEGER });
    const live = new Set(folders.flatMap(f => f.sessionIds ?? []));
    return { folders, entries: page.entries.filter(e => !live.has(e.sessionId)) };
  }
  async list(workdeskId: string, offset: number, limit: number): Promise<PastSessionPage> {
    const { folders, entries } = await this.scoped(workdeskId);
    return {
      entries: entries.slice(offset, offset + limit).map(e => {
        const cwd = canonicalPathKey(e.projectDir);
        const exact = folders.find(f => canonicalPathKey(f.path) === cwd);
        const folder = exact ?? folders.find(f => cwd.startsWith(`${canonicalPathKey(f.path)}${path.sep}.worktrees${path.sep}`));
        return {
          sessionKey: `${e.provider}:${e.sessionId}`, sessionId: e.sessionId, agent: e.provider,
          title: e.firstPrompt || "Earlier thread",
          folderId: folder?.folderId ?? "unfiled",
          folderName: sanitizeCompoundFolderLabel(folder?.folderName, "Folder"),
          startedAt: e.startedAt, lastActivityAt: e.lastActivityAt, canContinue: !!exact && e.provider !== "kimi",
        };
      }),
      total: entries.length, hasMore: offset + limit < entries.length,
    };
  }
  private async entry(workdeskId: string, key: string) {
    const { entries } = await this.scoped(workdeskId);
    return entries.find(e => `${e.provider}:${e.sessionId}` === key);
  }
  async open(workdeskId: string, key: string) {
    const entry = await this.entry(workdeskId, key);
    return entry ? this.deps.read(entry) : null;
  }
  async continue(workdeskId: string, key: string): Promise<import("./bridge").SpawnAgentResult> {
    const entry = await this.entry(workdeskId, key);
    if (!entry) return { ok: false, refusal: "failed", detail: "This session is no longer available in this workdesk." };
    if (entry.provider === "kimi") return { ok: false, refusal: "unsupported" };
    return this.deps.continue(workdeskId, entry);
  }
}
