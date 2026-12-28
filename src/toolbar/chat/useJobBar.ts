import { useMemo } from "react";
import { create } from "zustand";
import { onChatDropped, useManagerChatStore, useManagerTranscript } from "../../stores/managerChatStore";
import { useAgentActivityStore } from "../../stores/agentActivityStore";
import { deriveAgentRowState, type AgentRowState, type PublishedActivity } from "../../../shared/agent-activity";
import { buildJobBar, type BarView } from "./jobBarModel";

/**
 * The background jobs of one chat, from its transcript, and what every agent
 * is doing, from the one copy the main process keeps up to date.
 */

interface JobBarUi {
  open: Record<string, boolean>;
  showAll: Record<string, boolean>;
  dismissed: Record<string, readonly string[]>;
  setOpen: (terminalId: string, open: boolean) => void;
  setShowAll: (terminalId: string, all: boolean) => void;
  dismiss: (terminalId: string, keys: readonly string[]) => void;
  forget: (terminalId: string) => void;
}

/** Open or closed and what was dismissed, per chat; for this run of Feynest only. */
export const useJobBarUi = create<JobBarUi>((set) => ({
  open: {},
  showAll: {},
  dismissed: {},
  setOpen: (id, open) => set((s) => ({ open: { ...s.open, [id]: open } })),
  setShowAll: (id, all) => set((s) => ({ showAll: { ...s.showAll, [id]: all } })),
  dismiss: (id, keys) => set((s) => ({ dismissed: { ...s.dismissed, [id]: [...new Set([...(s.dismissed[id] ?? []), ...keys])] } })),
  forget: (id) =>
    set((s) => {
      if (!(id in s.open) && !(id in s.showAll) && !(id in s.dismissed)) return s;
      const { [id]: _open, ...open } = s.open;
      const { [id]: _showAll, ...showAll } = s.showAll;
      const { [id]: _dismissed, ...dismissed } = s.dismissed;
      return { open, showAll, dismissed };
    }),
}));

/** Drops persisted job-bar UI state when a chat/terminal is closed so entries never accumulate. */
export function forgetJobBarUi(terminalId: string): void {
  useJobBarUi.getState().forget(terminalId);
}

onChatDropped(forgetJobBarUi);

const NONE: readonly string[] = [];

export interface AgentFacts {
  /** What the main process last said this agent is doing. */
  activity: (terminalId: string) => PublishedActivity | undefined;
  /** A question or approval of its own is open in its chat. */
  openAsk: (terminalId: string) => boolean;
}

/** What's known of every agent now. The same facts for terminal agents and chat agents. */
export function useAgentFacts(): AgentFacts {
  const byId = useAgentActivityStore((s) => s.mirror?.byId);
  // One string, so a chat that only streams words changes nothing here.
  const asking = useManagerChatStore((s) => {
    const ids: string[] = [];
    for (const from of [s.transcripts, s.earlyAsks]) for (const [id, chat] of Object.entries(from)) if (chat && (chat.approvals.length > 0 || chat.questions.length > 0)) ids.push(id);
    return ids.join("\n");
  });
  return useMemo(() => {
    const open = new Set(asking.split("\n"));
    return { activity: (id) => byId?.[id], openAsk: (id) => open.has(id) };
  }, [byId, asking]);
}

/** What each agent's turn says it's doing, as the task tray reads it. */
export function useTerminalStates(): (terminalId: string) => AgentRowState {
  const { activity, openAsk } = useAgentFacts();
  return useMemo(
    () => (id: string) => deriveAgentRowState({ activity: activity(id) ?? null, openAsk: openAsk(id), outcome: null, prompt: null, handOff: null, now: Date.now() }),
    [activity, openAsk],
  );
}

/** The chat's own background jobs. Its agents and tasks have their own rows (chatWorkModel, taskTrayModel). */
export function useJobBar(terminalId: string, now: number): BarView {
  const { jobs } = useManagerTranscript(terminalId);
  const dismissed = useJobBarUi((s) => s.dismissed[terminalId] ?? NONE);
  const showAll = useJobBarUi((s) => !!s.showAll[terminalId]);
  return useMemo(() => buildJobBar({ jobs: jobs ?? [], dismissed: new Set(dismissed), showAll, now }), [jobs, dismissed, showAll, now]);
}

/** How many of a chat's own jobs are running: the count on its tab. */
export function useRunningJobCount(terminalId: string | null): number {
  const transcript = useManagerTranscript(terminalId);
  return useMemo(() => (transcript.jobs ?? []).filter((j) => j.state === "running").length, [transcript.jobs]);
}
