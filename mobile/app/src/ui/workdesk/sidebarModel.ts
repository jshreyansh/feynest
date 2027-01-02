import type { MobileFolder, MobilePastSession, MobileThread, MobileWorkdesk } from "../../../../../shared/mobile-protocol";
import type { MergedDeviceUsageV1 } from "../../../../../shared/usage-relay";
import { isSettled, sortThreads, threadStatus, type ThreadInbox } from "../../chat/threadInboxModel";

export type SidebarFilter = "all" | "need" | "run";

export interface SidebarSections {
  active: MobileThread[];
  terminals: MobileThread[];
  settled: MobileThread[];
  past: MobilePastSession[];
}

/** Human-readable folder label including worktree branch when non-primary. */
export function folderDisplayName(folder: Pick<MobileFolder, "projectName" | "worktreeName">): string {
  return folder.worktreeName ? `${folder.projectName} · ${folder.worktreeName}` : folder.projectName;
}

/** Deduplicates workdesk folders by folderId and visible label so pickers never show repeated entries. */
export function dedupeFolders(folders: readonly MobileFolder[]): MobileFolder[] {
  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  const out: MobileFolder[] = [];
  for (const f of folders) {
    if (seenIds.has(f.folderId)) continue;
    const labelKey = folderDisplayName(f).toLocaleLowerCase();
    if (seenLabels.has(labelKey)) continue;
    seenIds.add(f.folderId);
    seenLabels.add(labelKey);
    out.push(f);
  }
  return out;
}

/** Resolves the clean folder label for a thread card (never leaks raw filesystem paths). */
export function threadFolderLabel(thread: MobileThread, workdesk?: Pick<MobileWorkdesk, "folders"> | null): string {
  if (thread.folderName?.trim()) return thread.folderName.trim();
  if (thread.folderId && workdesk?.folders.length) {
    const match = workdesk.folders.find((f) => f.folderId === thread.folderId);
    if (match) return folderDisplayName(match);
  }
  return "";
}

/**
 * Unified flat sidebar sections (no folder accordions):
 * - active: live chat threads needing attention, working, or recently active
 * - terminals: raw non-chat terminal tiles
 * - settled: live threads settled in the inbox
 * - past: paginated historical sessions from the Mac (deduped by sessionKey)
 */
export function sidebarThreads(
  workdesk: MobileWorkdesk,
  inbox: ThreadInbox,
  now: number,
  selected: string | null,
  pastSessions: readonly MobilePastSession[] = [],
): SidebarSections {
  const active: MobileThread[] = [];
  const terminals: MobileThread[] = [];
  const settled: MobileThread[] = [];

  for (const t of sortThreads(workdesk.threads, inbox)) {
    if (t.terminalId === workdesk.managerId || t.isManager) continue;
    if (isSettled(t, inbox, now, t.terminalId === selected)) settled.push(t);
    else if (!t.chat) terminals.push(t);
    else active.push(t);
  }

  const seenPast = new Set<string>();
  const past: MobilePastSession[] = [];
  for (const entry of pastSessions) {
    if (seenPast.has(entry.sessionKey)) continue;
    seenPast.add(entry.sessionKey);
    past.push(entry);
  }

  return { active, terminals, settled, past };
}

export function matchesSidebarFilter(thread: MobileThread, filter: SidebarFilter, inbox: ThreadInbox): boolean {
  return filter === "all" || threadStatus(thread, inbox) === filter;
}

/** Search sees active threads, live settled threads, and loaded past sessions without duplicating rows. */
export function searchSidebar(workdesk: MobileWorkdesk, sections: SidebarSections, query: string) {
  const q = query.trim().toLocaleLowerCase();
  const matchesThread = (t: MobileThread) =>
    `${t.name} ${t.lastReply ?? ""} ${threadFolderLabel(t, workdesk)} ${t.agent}`.toLocaleLowerCase().includes(q);
  const matchesPast = (s: MobilePastSession) =>
    `${s.title} ${s.folderName} ${s.agent}`.toLocaleLowerCase().includes(q);

  const settledIds = new Set(sections.settled.map((t) => t.terminalId));
  return {
    active: sortThreadsForSearch(workdesk.threads.filter((t) => !settledIds.has(t.terminalId) && matchesThread(t))),
    settled: sections.settled.filter(matchesThread),
    past: sections.past.filter(matchesPast),
  };
}

const sortThreadsForSearch = (threads: MobileThread[]) =>
  [...threads].sort((a, b) => (Date.parse(b.lastAt ?? "") || 0) - (Date.parse(a.lastAt ?? "") || 0));

/** A glance shows the fullest known five-hour window; missing data is never 0%. */
export function sidebarUsage(usage: Pick<MergedDeviceUsageV1, "accounts" | "quotas">): {
  label: string;
  stale: boolean;
} {
  const accounts = usage.accounts.flatMap((a) =>
    a.fiveHour
      ? [
          {
            pct: a.fiveHour.usedPct,
            stale: !!a.stale,
          },
        ]
      : [],
  );
  const values = accounts.length
    ? accounts
    : usage.quotas.flatMap((q) =>
        q.fiveHourPct === undefined
          ? []
          : [
              {
                pct: q.fiveHourPct,
                stale: !!q.stale,
              },
            ],
      );
  if (!values.length) {
    return {
      label: "—",
      stale: false,
    };
  }
  const fullest = values.reduce((a, b) => (b.pct > a.pct ? b : a));
  return {
    label: `${Math.round(fullest.pct)}%`,
    stale: fullest.stale,
  };
}
