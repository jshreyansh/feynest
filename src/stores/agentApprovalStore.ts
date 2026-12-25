import { create } from "zustand";
import type { AgentApprovalChoice } from "../terminal/agentApprovals";

/**
 * Projects whose agents are waiting to start until the person says whether
 * they may run without approvals (T15.1). Each waiting launch holds a
 * promise; one answer releases every launch for that project.
 */

export interface PendingApproval {
  projectPath: string;
  projectName: string;
  /** Launches waiting on this answer. */
  waiting: number;
}

interface AgentApprovalStore {
  /** Oldest first: the dialog shows the first. */
  pending: PendingApproval[];
}

export const useAgentApprovalStore = create<AgentApprovalStore>(() => ({ pending: [] }));

const waiters = new Map<string, Array<(choice: AgentApprovalChoice) => void>>();

/**
 * Waits for the person's answer for this project. A launch that goes away
 * first aborts `signal`: its promise never settles, and the question goes too
 * once nothing else waits on it.
 */
export function requestAgentApproval(projectPath: string, projectName: string, signal?: AbortSignal): Promise<AgentApprovalChoice> {
  return new Promise((resolve) => {
    if (signal?.aborted) return;
    signal?.addEventListener("abort", () => withdraw(projectPath, resolve), { once: true });
    waiters.set(projectPath, [...(waiters.get(projectPath) ?? []), resolve]);
    useAgentApprovalStore.setState(({ pending }) => {
      const existing = pending.find((p) => p.projectPath === projectPath);
      return {
        pending: existing
          ? pending.map((p) => (p === existing ? { ...p, waiting: p.waiting + 1 } : p))
          : [...pending, { projectPath, projectName, waiting: 1 }],
      };
    });
  });
}

function withdraw(projectPath: string, resolver: (choice: AgentApprovalChoice) => void): void {
  const left = waiters.get(projectPath) ?? [];
  // Already answered.
  if (!left.includes(resolver)) return;
  const rest = left.filter((r) => r !== resolver);
  if (rest.length > 0) waiters.set(projectPath, rest);
  else waiters.delete(projectPath);
  useAgentApprovalStore.setState(({ pending }) => ({
    pending: pending
      .map((p) => (p.projectPath === projectPath ? { ...p, waiting: rest.length } : p))
      .filter((p) => p.waiting > 0),
  }));
}

/** Releases every launch waiting on this project with the answer. */
export function answerAgentApproval(projectPath: string, choice: AgentApprovalChoice): void {
  const resolvers = waiters.get(projectPath) ?? [];
  waiters.delete(projectPath);
  useAgentApprovalStore.setState(({ pending }) => ({ pending: pending.filter((p) => p.projectPath !== projectPath) }));
  for (const resolve of resolvers) resolve(choice);
}
