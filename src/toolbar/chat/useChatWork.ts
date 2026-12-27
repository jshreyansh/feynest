import { useEffect, useMemo, useState } from "react";
import { selectDelegations, startDelegations, useDelegationsStore } from "../../stores/delegationsStore";
import { useProjectStore } from "../../stores/projectStore";
import { selectWakes, startWakeVisibility, useWakeVisibilityStore } from "../../stores/wakeVisibilityStore";
import { taskOfTerminal } from "../../../shared/task";
import { agentNames, agentsIn } from "../../tasks/agentNames";
import { useTaskStore } from "../../tasks/taskStore";
import { buildChatWork, delegationResults, type ChatWork, type DelegationResult, type WorkTerminal } from "./chatWorkModel";
import type { BarView } from "./jobBarModel";
import { useManagedWorkdesk } from "./useDockAsks";
import { useAgentFacts, useJobBar, useJobBarUi } from "./useJobBar";
import type { TrayView } from "./taskTrayModel";
import { useLinkedWorkdeskActivity } from "./WorkdeskLinkCard";

/** Ages, expiry and "didn't start" move on their own while there's something to show. */
const TICK_MS = 15_000;

function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

function useWakes(terminalId: string) {
  useEffect(startWakeVisibility, []);
  const wakes = useWakeVisibilityStore(useMemo(() => selectWakes(terminalId), [terminalId]));
  const hidden = useWakeVisibilityStore((s) => s.hidden);
  // News can be younger than the last tick.
  const newest = Math.max(0, ...wakes.held.map((h) => h.heldSince), ...wakes.recent.map((r) => r.deliveredAt ?? r.finishedAt));
  return { wakes, hidden, newest };
}

/** The results sent to this chat, for the cards under its conversation. */
export function useChatResults(terminalId: string, recentMs: number): { results: DelegationResult[]; now: number } {
  const { wakes, hidden, newest } = useWakes(terminalId);
  const now = Math.max(useTick(wakes.held.length > 0 || wakes.recent.length > 0), newest);
  const results = useMemo(() => delegationResults(wakes, hidden, now, recentMs), [wakes, hidden, now, recentMs]);
  return { results, now };
}

export interface ChatWorkView {
  work: ChatWork;
  /** The chat's own background jobs. */
  jobs: BarView;
  /** Messages with linked workdesks; only the manager of a workdesk has any. */
  linked: ReturnType<typeof useLinkedWorkdeskActivity>;
  /** The workdesk this chat manages. */
  managesWorkdesk: string | null;
  now: number;
}

const NONE: readonly string[] = [];

/** Everything going on around one chat. Its workdesk comes from the chat, never from what's on screen. */
export function useChatWork(terminalId: string, tray: TrayView): ChatWorkView {
  const { wakes, hidden, newest } = useWakes(terminalId);
  useEffect(startDelegations, []);
  const records = useDelegationsStore(useMemo(() => selectDelegations(terminalId), [terminalId]));
  const projects = useProjectStore((s) => s.projects);
  const tasks = useTaskStore((s) => s.tasks);
  const taskOf = useMemo(() => {
    const all = Object.values(tasks);
    return (id: string) => taskOfTerminal(all, id)?.id ?? null;
  }, [tasks]);
  const { activity, openAsk } = useAgentFacts();
  const dismissed = useJobBarUi((s) => s.dismissed[terminalId] ?? NONE);
  const managesWorkdesk = useManagedWorkdesk(terminalId);
  const linked = useLinkedWorkdeskActivity(managesWorkdesk);

  const terminals = useMemo((): WorkTerminal[] => {
    const names = agentNames(agentsIn(projects));
    return projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals)).map((t) => ({
      id: t.id,
      type: t.type,
      name: t.customTitle?.trim() || names.get(t.id) || t.title,
      ...(t.parentTerminalId ? { parentTerminalId: t.parentTerminalId } : {}),
      ...(t.origin ? { origin: t.origin } : {}),
      ...(t.stashed ? { stashed: true } : {}),
    }));
  }, [projects]);

  const some = records.length > 0 || wakes.held.length > 0 || wakes.recent.length > 0 || tray.shown.size > 0 || terminals.some((t) => t.parentTerminalId === terminalId);
  const now = Math.max(useTick(some), newest, records[0]?.updatedAt ?? 0);
  const jobs = useJobBar(terminalId, now);
  const work = useMemo(
    () => buildChatWork({ chat: terminalId, terminals, activity, openAsk, records, wakes, hidden, onTasks: tray.shown, taskOf, dismissed: new Set(dismissed), now }),
    [terminalId, terminals, activity, openAsk, records, wakes, hidden, tray.shown, taskOf, dismissed, now],
  );
  return { work, jobs, linked, managesWorkdesk, now };
}
