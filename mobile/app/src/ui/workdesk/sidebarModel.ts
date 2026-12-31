import type { MobileThread, MobileWorkdesk } from "../../../../../shared/mobile-protocol";
import type { MergedDeviceUsageV1 } from "../../../../../shared/usage-relay";
import { isSettled, sortThreads, threadStatus, type ThreadInbox } from "../../chat/threadInboxModel";
export type SidebarFilter = "all" | "need" | "run";
export interface SidebarFolder {
  id: string;
  name: string;
  active: MobileThread[];
  terminals: MobileThread[];
  archived: MobileThread[];
}

/** Every thread belongs to exactly one folder; older hosts may omit a folder id. */
export function sidebarFolders(workdesk: MobileWorkdesk, inbox: ThreadInbox, now: number, selected: string | null): SidebarFolder[] {
  const folders: SidebarFolder[] = workdesk.folders.map(f => ({
    id: f.folderId,
    name: f.projectName,
    active: [],
    terminals: [],
    archived: []
  }));
  const byId = new Map(folders.map(f => [f.id, f]));
  for (const t of sortThreads(workdesk.threads, inbox)) {
    if (t.terminalId === workdesk.managerId || t.isManager) continue;
    const id = t.folderId ?? "unfiled";
    let folder = byId.get(id);
    if (!folder) {
      folder = {
        id,
        name: t.folderName ?? "Other threads",
        active: [],
        terminals: [],
        archived: []
      };
      folders.push(folder);
      byId.set(id, folder);
    }
    if (isSettled(t, inbox, now, t.terminalId === selected)) folder.archived.push(t); else if (!t.chat) folder.terminals.push(t); else folder.active.push(t);
  }
  return folders;
}
export function matchesSidebarFilter(thread: MobileThread, filter: SidebarFilter, inbox: ThreadInbox): boolean {
  return filter === "all" || threadStatus(thread, inbox) === filter;
}

/** Search sees archived chats too, without changing the user's folder folds. */
export function searchSidebar(workdesk: MobileWorkdesk, folders: SidebarFolder[], query: string) {
  const q = query.trim().toLocaleLowerCase();
  const matches = (t: MobileThread) => `${t.name} ${t.lastReply ?? ""} ${t.folderName ?? ""} ${t.agent}`.toLocaleLowerCase().includes(q);
  const archivedIds = new Set(folders.flatMap(f => f.archived.map(t => t.terminalId)));
  return {
    active: sortThreadsForSearch(workdesk.threads.filter(t => !archivedIds.has(t.terminalId) && matches(t))),
    archived: folders.flatMap(f => f.archived).filter(matches),
    folders: folders.filter(f => f.name.toLocaleLowerCase().includes(q))
  };
}
const sortThreadsForSearch = (threads: MobileThread[]) => [...threads].sort((a, b) => (Date.parse(b.lastAt ?? "") || 0) - (Date.parse(a.lastAt ?? "") || 0));

/** A glance shows the fullest known five-hour window; missing data is never 0%. */
export function sidebarUsage(usage: Pick<MergedDeviceUsageV1, "accounts" | "quotas">): {
  label: string;
  stale: boolean;
} {
  const accounts = usage.accounts.flatMap(a => a.fiveHour ? [{
    pct: a.fiveHour.usedPct,
    stale: !!a.stale
  }] : []);
  const values = accounts.length ? accounts : usage.quotas.flatMap(q => q.fiveHourPct === undefined ? [] : [{
    pct: q.fiveHourPct,
    stale: !!q.stale
  }]);
  if (!values.length) return {
    label: "—",
    stale: false
  };
  const fullest = values.reduce((a, b) => b.pct > a.pct ? b : a);
  return {
    label: `${Math.round(fullest.pct)}%`,
    stale: fullest.stale
  };
}
