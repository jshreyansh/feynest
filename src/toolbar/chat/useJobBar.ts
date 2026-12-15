import { useMemo } from "react";
import { create } from "zustand";
import { useManagerChatStore, useManagerTranscript } from "../../stores/managerChatStore";
import { useProjectStore } from "../../stores/projectStore";
import { useTerminalRuntimeStore } from "../../terminal/terminalRuntimeStore";
import { useTaskStore } from "../../tasks/taskStore";
import { deriveTerminalState } from "../../components/sessionPanelModel";
import type { ProjectData } from "../../types";
import { buildJobBar, tasksOf, workersOf, type BarView, type WorkerInput } from "./jobBarModel";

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

/** Open or closed and what was dismissed, per chat; for this run of Feynest only. */
export const useJobBarUi = create<JobBarUi>((set) => ({
  open: {},
  showAll: {},
  dismissed: {},
  setOpen: (id, open) => set((s) => ({ open: { ...s.open, [id]: open } })),
  setShowAll: (id, all) => set((s) => ({ showAll: { ...s.showAll, [id]: all } })),
  dismiss: (id, keys) => set((s) => ({ dismissed: { ...s.dismissed, [id]: [...new Set([...(s.dismissed[id] ?? []), ...keys])] } })),
}));

const NONE: readonly string[] = [];

/** What each terminal is up to, as the job bar and the task tray read it. */
export function useTerminalStates(): (terminalId: string) => WorkerInput["state"] {
  const projects = useProjectStore((s) => s.projects);
  const runtime = useTerminalRuntimeStore((s) => s.terminals);
  const transcripts = useManagerChatStore((s) => s.transcripts);
  return useMemo(
    () => (id: string) => {
      const terminal = findTerminal(projects, id);
      if (terminal?.chatMode) {
        const chat = transcripts[id];
        if (chat?.approvals.length || chat?.questions.length || chat?.failure || chat?.problem) return "attention";
        return chat?.running ? "active" : "idle";
      }
      return terminal ? deriveTerminalState(terminal, runtime[id]?.telemetry, undefined).state : "idle";
    },
    [projects, runtime, transcripts],
  );
}

export interface JobBarOptions {
  /** Leave the chat's board tasks out: the task tray shows them as rows. */
  withoutTasks?: boolean;
  /** Workers the task tray already shows on a task. */
  skipWorkers?: ReadonlySet<string>;
}

const NO_SKIP: ReadonlySet<string> = new Set();

export function useJobBar(terminalId: string, now: number, options: JobBarOptions = {}): BarView {
  const transcript = useManagerTranscript(terminalId);
  const projects = useProjectStore((s) => s.projects);
  const tasks = useTaskStore((s) => s.tasks);
  const stateOf = useTerminalStates();
  const dismissed = useJobBarUi((s) => s.dismissed[terminalId] ?? NONE);
  const showAll = useJobBarUi((s) => !!s.showAll[terminalId]);
  const skip = options.skipWorkers ?? NO_SKIP;
  const withoutTasks = !!options.withoutTasks;
  const workers = useMemo(() => workersOf(projects, terminalId, stateOf).filter((w) => !skip.has(w.id)), [projects, terminalId, stateOf, skip]);
  const onTasks = useMemo(() => (withoutTasks ? [] : tasksOf(tasks, terminalId)), [tasks, terminalId, withoutTasks]);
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
