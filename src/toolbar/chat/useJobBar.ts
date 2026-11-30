import { useMemo } from "react";
import { create } from "zustand";
import { useManagerChatStore, useManagerTranscript } from "../../stores/managerChatStore";
import { useProjectStore } from "../../stores/projectStore";
import { useTerminalRuntimeStore } from "../../terminal/terminalRuntimeStore";
import { useTaskStore } from "../../tasks/taskStore";
import { deriveTerminalState } from "../../components/sessionPanelModel";
import type { ProjectData } from "../../types";
import { buildJobBar, tasksOf, workersOf, type BarView } from "./jobBarModel";

/**
 * What the job bar of one chat shows: the agent's jobs from its transcript,
 * the workers it opened (terminals whose parent is this chat and that an
 * agent started) and the board tasks it's on, merged by jobBarModel.
 */

interface JobBarUi {
  open: Record<string, boolean>;
  showAll: Record<string, boolean>;
  dismissed: Record<string, readonly string[]>;
  setOpen: (terminalId: string, open: boolean) => void;
  setShowAll: (terminalId: string, all: boolean) => void;
  dismiss: (terminalId: string, keys: readonly string[]) => void;
}

/** Open or closed and what was dismissed, per chat; for this run of Tacit only. */
export const useJobBarUi = create<JobBarUi>((set) => ({
  open: {},
  showAll: {},
  dismissed: {},
  setOpen: (id, open) => set((s) => ({ open: { ...s.open, [id]: open } })),
  setShowAll: (id, all) => set((s) => ({ showAll: { ...s.showAll, [id]: all } })),
  dismiss: (id, keys) => set((s) => ({ dismissed: { ...s.dismissed, [id]: [...new Set([...(s.dismissed[id] ?? []), ...keys])] } })),
}));

const NONE: readonly string[] = [];

export function useJobBar(terminalId: string, now: number): BarView {
  const transcript = useManagerTranscript(terminalId);
  const projects = useProjectStore((s) => s.projects);
  const runtime = useTerminalRuntimeStore((s) => s.terminals);
  const tasks = useTaskStore((s) => s.tasks);
  const transcripts = useManagerChatStore((s) => s.transcripts);
  const dismissed = useJobBarUi((s) => s.dismissed[terminalId] ?? NONE);
  const showAll = useJobBarUi((s) => !!s.showAll[terminalId]);
  const workers = useMemo(
    () =>
      workersOf(projects, terminalId, (id) => {
        const terminal = findTerminal(projects, id);
        if (terminal?.chatMode) {
          const chat = transcripts[id];
          if (chat?.approvals.length || chat?.questions.length || chat?.failure) return "attention";
          return chat?.running ? "active" : "idle";
        }
        const state = terminal ? deriveTerminalState(terminal, runtime[id]?.telemetry, undefined).state : "idle";
        return state;
      }),
    [projects, runtime, transcripts, terminalId],
  );
  const onTasks = useMemo(() => tasksOf(tasks, terminalId), [tasks, terminalId]);
  const dismissedSet = useMemo(() => new Set(dismissed), [dismissed]);
  return useMemo(
    () => buildJobBar({ jobs: transcript.jobs ?? [], workers, tasks: onTasks, dismissed: dismissedSet, showAll, now }),
    [transcript.jobs, workers, onTasks, dismissedSet, showAll, now],
  );
}

function findTerminal(projects: readonly ProjectData[], id: string) {
  for (const p of projects) for (const w of p.worktrees) for (const t of w.terminals) if (t.id === id) return t;
  return null;
}

/** How many of a chat's own jobs are running: the count on its tab. */
export function useRunningJobCount(terminalId: string | null): number {
  const transcript = useManagerTranscript(terminalId);
  return useMemo(() => (transcript.jobs ?? []).filter((j) => j.state === "running").length, [transcript.jobs]);
}
