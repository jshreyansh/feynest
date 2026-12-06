import type { CaptureEntryView } from './capture';
import type { MemoryScope } from './memory';

/** Where recorded work ran: a folder and, for a linked worktree, its path. Null worktree is the folder itself. */
export interface HistoryPlace { folder: string; worktree: string | null }

/**
 * Someone the record shows taking part. `ref` is a node ref (`terminal:x`)
 * for agents, so the panel can name a terminal still open; `cli` is the
 * harness the record stamped, when it did. `acted` counts the steps the
 * record attributes to them.
 */
export interface HistoryParticipant { kind: 'you' | 'agent' | 'feynest'; ref: string | null; name: string | null; cli: string | null; acted: number; asked: boolean }

/**
 * One recorded step, as Activity shows it. `task` and `message` steps come
 * from the board's own history of a task, `decision` and `correction` from
 * its episodes, the rest from the capture record.
 */
export interface HistoryStep { id: string; at: string; kind: CaptureEntryView['kind'] | 'task' | 'message' | 'decision' | 'correction'; text: string; actor: string | null; actorKind: CaptureEntryView['actorKind'] | null; harness: string | null; nodes: string[]; intent: CaptureEntryView['intent'] | null }

/**
 * How the work stands, only from what is recorded: the board's column for a
 * task, a run's end entry or the run still open. `open` is a task waiting
 * to start; `failed` an open task whose latest try failed or ran out of
 * usage; `unfinished` a run with no end recorded that isn't the current one.
 */
export type HistoryStatus = 'live' | 'waiting' | 'open' | 'failed' | 'done' | 'dropped' | 'ended' | 'unfinished';

export interface HistoryItem {
  /** task:<board id> and run:<recording id> are distinct sources. */
  id: string;
  kind: 'task' | 'run';
  title: string;
  startedAt: string;
  endedAt: string | null;
  task?: { id: string; n: number };
  agents: string[];
  learning: { state: 'unreviewed' | 'reviewed' | 'unknown'; waiting: number; saved: number };
  gaps: string[];
  summary?: string;
  /** The workdesk it was recorded on. */
  workdesk: string;
  /** From the task's folder, the worktree a try worked in, or the episode's scope. Null when none is recorded. */
  place: HistoryPlace | null;
  status: HistoryStatus;
  participants: HistoryParticipant[];
  /** The latest few steps, oldest first, and how many there are in all. */
  steps: { recent: HistoryStep[]; total: number };
  /** Notes it saved or is waiting to save, by layer. */
  learnedScopes: MemoryScope[];
  /** Your corrections its episodes recorded. */
  corrections: number;
}
export interface HistorySnapshot { paused: boolean; items: HistoryItem[]; total?: number; truncated?: boolean }
export interface HistoryDetail extends HistoryItem {
  timeline: Array<{ at: string; text: string; actor?: string; ref?: string }>;
  notes: Array<{ filePath: string; scope: MemoryScope; name: string; title: string; place?: { folder: string | null; worktree: string | null }; state: 'saved' | 'waiting' }>;
  raw: CaptureEntryView[];
  /** Every step, oldest first: the record's entries and the task's own history and messages. */
  allSteps: HistoryStep[];
}
/** Where Memory learned about you: work on any workdesk that saved, or waits to save, a You note, or that carries your corrections. */
export interface HistoryYouSnapshot { items: HistoryItem[]; workdesks: string[] }
export interface HistoryApi {
  list(workdeskId: string): Promise<HistorySnapshot>;
  detail(workdeskId: string, id: string): Promise<HistoryDetail | null>;
  you(): Promise<HistoryYouSnapshot>;
  setPaused(workdeskId: string, paused: boolean): Promise<HistorySnapshot>;
  forget(workdeskId: string, id: string): Promise<{ ok: boolean; reason?: string }>;
  onChanged(callback: () => void): () => void;
}
