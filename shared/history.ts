import type { CaptureEntryView } from './capture';
import type { MemoryScope } from './memory';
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
}
export interface HistorySnapshot { paused: boolean; items: HistoryItem[]; total?: number; truncated?: boolean }
export interface HistoryDetail extends HistoryItem {
  timeline: Array<{ at: string; text: string; actor?: string; ref?: string }>;
  notes: Array<{ filePath: string; scope: MemoryScope; name: string; title: string; place?: { folder: string | null; worktree: string | null }; state: 'saved' | 'waiting' }>;
  raw: CaptureEntryView[];
}
export interface HistoryApi {
  list(workdeskId: string): Promise<HistorySnapshot>;
  detail(workdeskId: string, id: string): Promise<HistoryDetail | null>;
  setPaused(workdeskId: string, paused: boolean): Promise<HistorySnapshot>;
  forget(workdeskId: string, id: string): Promise<{ ok: boolean; reason?: string }>;
  onChanged(callback: () => void): () => void;
}
