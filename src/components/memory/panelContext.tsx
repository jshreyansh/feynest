import { createContext, useContext } from "react";
import type { CuratorReviews, CuratorSetupStatus } from "../../../shared/curator";
import type { MemoryAction, MemoryNote, MemoryScope, MemoryViewData, NoteUsage } from "../../../shared/memory";
import type { useT } from "../../i18n/useT";
import type { MemoryWords } from "../../i18n/memory.en";
import type { BriefMark, PanelPlace } from "./memoryModel";

export type Dict = ReturnType<typeof useT>;

export interface ActResult {
  ok: boolean;
  reason?: string;
  version?: number;
}

/** What every part of the Memory panel reads: the data, the picked place and agent, and the actions. */
export interface PanelContext {
  t: Dict;
  w: MemoryWords;
  when: (iso: string | null | undefined) => string;
  data: MemoryViewData | null;
  place: PanelPlace;
  /** Each layer's place, as the stack shows it: "Every workdesk", the workdesk's name, the folder's, the branch's. */
  placeName: Record<MemoryScope, string>;
  /** An agent is picked: notes it wasn't given fade. */
  picked: boolean;
  /** The picked agent's marks, or null when nobody is picked. */
  markFor: (note: Pick<MemoryNote, "scope" | "name">) => BriefMark | null;
  /** How many of the workdesk's agents were given a note, of how many. */
  given: (note: Pick<MemoryNote, "scope" | "name">) => { n: number; of: number };
  usage: (note: MemoryNote) => NoteUsage | null;
  selected: string | null;
  select: (filePath: string | null) => void;
  /** Runs a memory action; on success shows `done` with an optional Undo, on a conflict reloads. */
  act: (action: MemoryAction, done?: string, undo?: () => Promise<unknown>) => Promise<ActResult>;
  toast: (message: string, undo?: () => Promise<unknown>) => void;
  /** A person or agent from a ledger `by`, learnedBy or author. */
  nameOf: (by: string) => string;
  /** "T-58" for a task id, or null when the task isn't known here. */
  taskLabel: (id: string) => string | null;
  openTask: (id: string) => void;
  openHistory: (id?: string, ref?: string) => void;
  /** A note's title by scope and name, for "Replaced by …" lines. */
  titleOf: (scope: MemoryScope, name: string) => string;
  reviews: CuratorReviews | null;
  curator: CuratorSetupStatus | null;
  openCurator: () => void;
  reload: () => void;
}

export const PanelCtx = createContext<PanelContext | null>(null);

export function usePanel(): PanelContext {
  const ctx = useContext(PanelCtx);
  if (!ctx) throw new Error("Memory panel parts need the panel's context");
  return ctx;
}
