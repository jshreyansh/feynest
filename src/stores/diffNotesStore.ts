import { create } from "zustand";
import {
  relocateDiffLineMark,
  type DiffLineMark,
  type DiffSide,
} from "../../shared/mark";
import { useChatDraftStore } from "./chatDraftStore";
import { useChatDockStore } from "./chatDockStore";
import { useCanvasRegistryStore } from "./canvasRegistryStore";
import { findTerminal } from "../actions/terminalLookup";
import { openListedLiveChat } from "../actions/openSession";
import { sendToManagerChat } from "../actions/managerChatMode";

const STORAGE_KEY = "feynest.diffLineNotes.v1";
const MAX_NOTES_PER_WORKTREE = 200;

export const CODE_CHANGED_NOTE_NOTICE = "The code changed since this note";

function getStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function isDiffSide(value: unknown): value is DiffSide {
  return value === "old" || value === "new" || value === "context";
}

function isValidDiffLineMark(value: unknown): value is DiffLineMark {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    v.kind === "diff-line" &&
    typeof v.filePath === "string" &&
    v.filePath.length > 0 &&
    isDiffSide(v.side) &&
    typeof v.startLine === "number" &&
    Number.isFinite(v.startLine) &&
    typeof v.endLine === "number" &&
    Number.isFinite(v.endLine) &&
    typeof v.snippet === "string" &&
    typeof v.diffFingerprint === "string" &&
    typeof v.note === "string" &&
    typeof v.createdAt === "number" &&
    Number.isFinite(v.createdAt)
  );
}

function loadNotesFromStorage(): Record<string, DiffLineMark[]> {
  try {
    const raw = getStorage()?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, DiffLineMark[]> = {};
    for (const [worktreePath, items] of Object.entries(parsed as Record<string, unknown>)) {
      if (!worktreePath || !Array.isArray(items)) continue;
      const valid = items.filter(isValidDiffLineMark).slice(-MAX_NOTES_PER_WORKTREE);
      if (valid.length > 0) out[worktreePath] = valid;
    }
    return out;
  } catch {
    return {};
  }
}

function persistNotes(notesByWorktree: Record<string, DiffLineMark[]>): void {
  try {
    const storage = getStorage();
    if (!storage) return;
    const cleaned: Record<string, DiffLineMark[]> = {};
    for (const [worktreePath, items] of Object.entries(notesByWorktree)) {
      if (worktreePath && items.length > 0) {
        cleaned[worktreePath] = items.slice(-MAX_NOTES_PER_WORKTREE);
      }
    }
    storage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    // Storage quota or restricted environment; in-memory notes stay intact.
  }
}

let noteIdCounter = 0;

function nextNoteId(): string {
  noteIdCounter += 1;
  return `dn_${Date.now().toString(36)}_${noteIdCounter.toString(36)}`;
}

export interface AddDiffNoteInput {
  filePath: string;
  side: DiffSide;
  startLine: number;
  endLine: number;
  snippet: string;
  diffFingerprint: string;
  note: string;
  targetTerminalId?: string | null;
  createdAt?: number;
}

export interface RelocatedDiffNote {
  mark: DiffLineMark;
  status: "exact" | "moved" | "changed";
  startLine: number;
  endLine: number;
  warning: string | null;
}

export function relocateDiffNote(
  mark: DiffLineMark,
  currentLines: readonly string[],
): RelocatedDiffNote {
  const result = relocateDiffLineMark(mark, currentLines);
  return {
    mark,
    status: result.status,
    startLine: result.startLine,
    endLine: result.endLine,
    warning: result.status === "changed" ? CODE_CHANGED_NOTE_NOTICE : null,
  };
}

export interface DiffNotesDeliveryReceipt {
  delivered: boolean;
  count: number;
  targetLabel: string;
  targetTerminalId: string | null;
  deliveredAt: number | null;
  route: "chat-send" | "chat-draft" | "manager-draft" | "none";
  error?: string;
}

export function formatBatchedDiffNotesMessage(
  worktreePath: string,
  notes: readonly DiffLineMark[],
  relocations?: ReadonlyMap<string, RelocatedDiffNote>,
): string {
  const header = `Diff notes for ${worktreePath} (${notes.length}):`;
  const blocks = notes.map((mark, index) => {
    const reloc = relocations?.get(mark.id);
    const startLine = reloc ? reloc.startLine : mark.startLine;
    const endLine = reloc ? reloc.endLine : mark.endLine;
    const range = startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
    const statusSuffix =
      reloc?.status === "changed"
        ? ` [${CODE_CHANGED_NOTE_NOTICE}]`
        : reloc?.status === "moved"
          ? ` [moved from L${mark.startLine}]`
          : "";
    const snippetBlock = mark.snippet.trim()
      ? `\n\`\`\`\n${mark.snippet}\n\`\`\``
      : "";
    return `${index + 1}. \`${mark.filePath}:${range}\` (${mark.side})${statusSuffix}${snippetBlock}\n   ${mark.note.trim()}`;
  });
  return `${header}\n\n${blocks.join("\n\n")}`;
}

export interface SendDiffNotesDeps {
  findTerminal?: typeof findTerminal;
  getManagerTerminalId?: () => string | null;
  sendToChat?: (terminalId: string, text: string) => Promise<boolean>;
  insertTerminalDraft?: (terminalId: string, text: string) => void;
  openTerminalChat?: (terminalId: string) => void;
  insertManagerDraft?: (text: string) => void;
  now?: () => number;
}

interface DiffNotesStoreState {
  notesByWorktree: Record<string, DiffLineMark[]>;
  lastReceiptByWorktree: Record<string, DiffNotesDeliveryReceipt | undefined>;
  addNote: (worktreePath: string, input: AddDiffNoteInput) => DiffLineMark;
  updateNote: (worktreePath: string, noteId: string, note: string) => void;
  removeNote: (worktreePath: string, noteId: string) => void;
  markDelivered: (
    worktreePath: string,
    noteIds: readonly string[],
    receipt: DiffNotesDeliveryReceipt,
  ) => void;
  recordReceipt: (worktreePath: string, receipt: DiffNotesDeliveryReceipt) => void;
  clearDelivered: (worktreePath: string) => void;
  hydrateFromStorage: () => void;
  resetForTesting: () => void;
}

export const useDiffNotesStore = create<DiffNotesStoreState>((set) => ({
  notesByWorktree: loadNotesFromStorage(),
  lastReceiptByWorktree: {},

  addNote: (worktreePath, input) => {
    const mark: DiffLineMark = {
      id: nextNoteId(),
      kind: "diff-line",
      filePath: input.filePath,
      side: input.side,
      startLine: Math.min(input.startLine, input.endLine),
      endLine: Math.max(input.startLine, input.endLine),
      snippet: input.snippet,
      diffFingerprint: input.diffFingerprint,
      note: input.note.trim(),
      targetTerminalId: input.targetTerminalId ?? null,
      createdAt: input.createdAt ?? Date.now(),
      deliveredAt: null,
    };
    set((state) => {
      const existing = state.notesByWorktree[worktreePath] ?? [];
      const nextList = [...existing, mark].slice(-MAX_NOTES_PER_WORKTREE);
      const nextMap = { ...state.notesByWorktree, [worktreePath]: nextList };
      persistNotes(nextMap);
      return { notesByWorktree: nextMap };
    });
    return mark;
  },

  updateNote: (worktreePath, noteId, note) => {
    const trimmed = note.trim();
    if (!trimmed) return;
    set((state) => {
      const list = state.notesByWorktree[worktreePath];
      if (!list) return state;
      const nextList = list.map((item) =>
        item.id === noteId ? { ...item, note: trimmed } : item,
      );
      const nextMap = { ...state.notesByWorktree, [worktreePath]: nextList };
      persistNotes(nextMap);
      return { notesByWorktree: nextMap };
    });
  },

  removeNote: (worktreePath, noteId) => {
    set((state) => {
      const list = state.notesByWorktree[worktreePath];
      if (!list) return state;
      const nextList = list.filter((item) => item.id !== noteId);
      const nextMap = { ...state.notesByWorktree };
      if (nextList.length === 0) {
        delete nextMap[worktreePath];
      } else {
        nextMap[worktreePath] = nextList;
      }
      persistNotes(nextMap);
      return { notesByWorktree: nextMap };
    });
  },

  markDelivered: (worktreePath, noteIds, receipt) => {
    const idSet = new Set(noteIds);
    const deliveredAt = receipt.deliveredAt ?? Date.now();
    set((state) => {
      const list = state.notesByWorktree[worktreePath];
      if (!list) {
        return {
          lastReceiptByWorktree: {
            ...state.lastReceiptByWorktree,
            [worktreePath]: receipt,
          },
        };
      }
      const nextList = list.map((item) =>
        idSet.has(item.id)
          ? {
              ...item,
              deliveredAt,
              targetTerminalId: receipt.targetTerminalId ?? item.targetTerminalId ?? null,
            }
          : item,
      );
      const nextMap = { ...state.notesByWorktree, [worktreePath]: nextList };
      persistNotes(nextMap);
      return {
        notesByWorktree: nextMap,
        lastReceiptByWorktree: {
          ...state.lastReceiptByWorktree,
          [worktreePath]: receipt,
        },
      };
    });
  },

  recordReceipt: (worktreePath, receipt) => {
    set((state) => ({
      lastReceiptByWorktree: {
        ...state.lastReceiptByWorktree,
        [worktreePath]: receipt,
      },
    }));
  },

  clearDelivered: (worktreePath) => {
    set((state) => {
      const list = state.notesByWorktree[worktreePath];
      if (!list) return state;
      const nextList = list.filter((item) => !item.deliveredAt);
      const nextMap = { ...state.notesByWorktree };
      if (nextList.length === 0) {
        delete nextMap[worktreePath];
      } else {
        nextMap[worktreePath] = nextList;
      }
      persistNotes(nextMap);
      return { notesByWorktree: nextMap };
    });
  },

  hydrateFromStorage: () => {
    set({ notesByWorktree: loadNotesFromStorage() });
  },

  resetForTesting: () => {
    try {
      getStorage()?.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors in tests.
    }
    set({ notesByWorktree: {}, lastReceiptByWorktree: {} });
  },
}));

function defaultManagerTerminalId(): string | null {
  const { activeCanvasId, canvases } = useCanvasRegistryStore.getState();
  return canvases.find((c) => c.id === activeCanvasId)?.workspaceManagerTerminalId ?? null;
}

/**
 * Sends a batch of diff line notes as one structured message to the chosen
 * agent terminal (or falls back to the workdesk manager draft, matching
 * Design Board comment routing in ArtifactFullView.tsx:384).
 *
 * Returns a truthful delivery receipt; notes are marked delivered ONLY when
 * delivery succeeds.
 */
export async function sendBatchedDiffNotes(
  options: {
    worktreePath: string;
    noteIds?: readonly string[];
    targetTerminalId?: string | null;
    targetLabel?: string;
    relocations?: ReadonlyMap<string, RelocatedDiffNote>;
    sendMode?: "send" | "draft";
  },
  deps: SendDiffNotesDeps = {},
): Promise<DiffNotesDeliveryReceipt> {
  const store = useDiffNotesStore.getState();
  const allNotes = store.notesByWorktree[options.worktreePath] ?? [];
  const selected = options.noteIds
    ? allNotes.filter((n) => options.noteIds!.includes(n.id))
    : allNotes.filter((n) => !n.deliveredAt);

  if (selected.length === 0) {
    const emptyReceipt: DiffNotesDeliveryReceipt = {
      delivered: false,
      count: 0,
      targetLabel: options.targetLabel ?? "Agent",
      targetTerminalId: options.targetTerminalId ?? null,
      deliveredAt: null,
      route: "none",
      error: "No unsent notes to send.",
    };
    return emptyReceipt;
  }

  const now = deps.now ?? Date.now;
  const lookupTerminal = deps.findTerminal ?? findTerminal;
  const getManagerId = deps.getManagerTerminalId ?? defaultManagerTerminalId;
  const message = formatBatchedDiffNotesMessage(
    options.worktreePath,
    selected,
    options.relocations,
  );

  const requestedTerminalId = options.targetTerminalId ?? null;
  const managerTerminalId = getManagerId();
  const resolvedTerminal = requestedTerminalId
    ? lookupTerminal(requestedTerminalId)
    : managerTerminalId
      ? lookupTerminal(managerTerminalId)
      : null;

  const targetId = resolvedTerminal?.terminal.id ?? requestedTerminalId ?? managerTerminalId;
  const targetLabel =
    options.targetLabel ??
    resolvedTerminal?.terminal.customTitle ??
    resolvedTerminal?.terminal.agentName ??
    resolvedTerminal?.terminal.title ??
    "Manager chat";

  // Direct send when targeting a chat-mode agent and sendMode !== "draft".
  if (
    targetId &&
    options.sendMode !== "draft" &&
    (deps.sendToChat || resolvedTerminal?.terminal.chatMode)
  ) {
    const sendFn = deps.sendToChat ?? sendToManagerChat;
    try {
      const ok = await sendFn(targetId, message);
      if (ok) {
        const receipt: DiffNotesDeliveryReceipt = {
          delivered: true,
          count: selected.length,
          targetLabel,
          targetTerminalId: targetId,
          deliveredAt: now(),
          route: "chat-send",
        };
        store.markDelivered(
          options.worktreePath,
          selected.map((n) => n.id),
          receipt,
        );
        return receipt;
      }
      const failedReceipt: DiffNotesDeliveryReceipt = {
        delivered: false,
        count: selected.length,
        targetLabel,
        targetTerminalId: targetId,
        deliveredAt: null,
        route: "chat-send",
        error: `Couldn't send notes to ${targetLabel}.`,
      };
      store.recordReceipt(options.worktreePath, failedReceipt);
      return failedReceipt;
    } catch (error) {
      const failedReceipt: DiffNotesDeliveryReceipt = {
        delivered: false,
        count: selected.length,
        targetLabel,
        targetTerminalId: targetId,
        deliveredAt: null,
        route: "chat-send",
        error: error instanceof Error ? error.message : String(error),
      };
      store.recordReceipt(options.worktreePath, failedReceipt);
      return failedReceipt;
    }
  }

  // Otherwise route into the target agent's live chat draft or the manager dock draft
  // (mirroring ArtifactFullView.tsx:384).
  try {
    if (resolvedTerminal && targetId && targetId !== managerTerminalId) {
      const insertDraft =
        deps.insertTerminalDraft ??
        ((id: string, text: string) => {
          useChatDraftStore
            .getState()
            .setText(id, (prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${text}` : text));
        });
      const openChat = deps.openTerminalChat ?? openListedLiveChat;
      insertDraft(targetId, message);
      openChat(targetId);
      const receipt: DiffNotesDeliveryReceipt = {
        delivered: true,
        count: selected.length,
        targetLabel,
        targetTerminalId: targetId,
        deliveredAt: now(),
        route: "chat-draft",
      };
      store.markDelivered(
        options.worktreePath,
        selected.map((n) => n.id),
        receipt,
      );
      return receipt;
    }

    const insertManager =
      deps.insertManagerDraft ??
      ((text: string) => {
        const dock = useChatDockStore.getState();
        dock.insertIntoDraft(dock.draftInsert ? `${dock.draftInsert}\n\n${text}` : text);
      });
    insertManager(message);
    const receipt: DiffNotesDeliveryReceipt = {
      delivered: true,
      count: selected.length,
      targetLabel,
      targetTerminalId: managerTerminalId,
      deliveredAt: now(),
      route: "manager-draft",
    };
    store.markDelivered(
      options.worktreePath,
      selected.map((n) => n.id),
      receipt,
    );
    return receipt;
  } catch (error) {
    const failedReceipt: DiffNotesDeliveryReceipt = {
      delivered: false,
      count: selected.length,
      targetLabel,
      targetTerminalId: targetId,
      deliveredAt: null,
      route: "none",
      error: error instanceof Error ? error.message : String(error),
    };
    store.recordReceipt(options.worktreePath, failedReceipt);
    return failedReceipt;
  }
}
