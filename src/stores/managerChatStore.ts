import { useEffect } from "react";
import { create } from "zustand";
import type { ChatEventItem } from "../../shared/chat-event-batch";
import type { ChatEvent } from "../../shared/chat-events";
import { EMPTY_TRANSCRIPT, reduceChat, replayChat, type ChatTranscript, type OpenAsk } from "../../shared/chat-transcript";
import { useChatDraftStore } from "./chatDraftStore";

/**
 * The conversation with each manager that runs in chat mode (T6), keyed by
 * its terminal id, built from the engine's events with the shared reducer.
 * Main opens each chat on the session's record and keeps every event after,
 * so a reloaded window hydrates from its snapshot.
 */
interface ManagerChatStore {
  transcripts: Record<string, ChatTranscript>;
  apply: (terminalId: string, event: ChatEvent) => void;
  /** Several events in one change, so what shows them draws once. */
  applyAll: (items: readonly ChatEventItem[]) => void;
  /** Replaces a chat with its record. `seq` is the latest group in it; `since` came while it was on its way. */
  hydrate: (terminalId: string, events: ChatEvent[], seq?: number, since?: readonly ChatEventItem[]) => void;
  drop: (terminalId: string) => void;
  /**
   * What was already waiting in chats this window has no record of, after a
   * reload (T-114). A chat's own record replaces it.
   */
  earlyAsks: Record<string, EarlyAsks>;
  hydrateAsks: (asks: readonly OpenAsk[]) => void;
  /**
   * A move between chat and terminal asked for mid-turn, waiting for the turn
   * to end: a turn lives in the process running it, so moving stops it.
   */
  pendingMoves: Record<string, "terminal" | "chat">;
  setPendingMove: (terminalId: string, to: "terminal" | "chat" | null) => void;
  /** Text left for the chat's message box (the note after an undo), taken by the box that shows it. */
  notes: Record<string, string>;
  leaveNote: (terminalId: string, text: string) => void;
  takeNote: (terminalId: string) => string | null;
}

export type EarlyAsks = Pick<ChatTranscript, "questions" | "approvals">;

/** The early asks of one chat after an event, by the same rules as its transcript. */
function earlyAfter(early: Record<string, EarlyAsks>, terminalId: string, event: ChatEvent): Record<string, EarlyAsks> {
  const was = early[terminalId];
  // A new ask is the transcript's; only what was open before is kept here.
  if (!was || event.kind === "question_request" || event.kind === "approval_request") return early;
  const { questions, approvals } = reduceChat({ ...EMPTY_TRANSCRIPT, ...was }, event);
  if (questions === was.questions && approvals === was.approvals) return early;
  const { [terminalId]: _was, ...rest } = early;
  return questions.length + approvals.length > 0 ? { ...rest, [terminalId]: { questions, approvals } } : rest;
}

/** Up to which group each chat's record already held everything: those may still arrive after it. */
const recorded = new Map<string, number>();
/** Chats whose tile is gone. What was already on its way when it closed would bring the chat back for good. */
const closed = new Set<string>();
/** Chats whose record is on its way, with what came meanwhile. */
const loading = new Map<string, Set<ChatEventItem[]>>();

export const useManagerChatStore = create<ManagerChatStore>((set, get) => ({
  transcripts: {},
  pendingMoves: {},
  notes: {},
  leaveNote: (terminalId, text) =>
    set((state) => {
      const was = state.notes[terminalId];
      return { notes: { ...state.notes, [terminalId]: was ? `${was}\n${text}` : text } };
    }),
  takeNote: (terminalId) => {
    const note = get().notes[terminalId] ?? null;
    if (note !== null) {
      set((state) => {
        const { [terminalId]: _taken, ...rest } = state.notes;
        return { notes: rest };
      });
    }
    return note;
  },
  setPendingMove: (terminalId, to) =>
    set((state) => {
      if ((state.pendingMoves[terminalId] ?? null) === to) return state;
      const { [terminalId]: _was, ...rest } = state.pendingMoves;
      return { pendingMoves: to ? { ...rest, [terminalId]: to } : rest };
    }),
  apply: (terminalId, event) => get().applyAll([{ terminalId, event }]),
  applyAll: (items) => {
    for (const item of items) loading.get(item.terminalId)?.forEach((came) => came.push(item));
    set((state) => {
      const transcripts = { ...state.transcripts };
      let earlyAsks = state.earlyAsks;
      for (const { terminalId, event, seq } of items) {
        if (closed.has(terminalId)) continue;
        if (seq !== undefined && seq <= (recorded.get(terminalId) ?? 0)) continue;
        transcripts[terminalId] = reduceChat(transcripts[terminalId] ?? EMPTY_TRANSCRIPT, event);
        earlyAsks = earlyAfter(earlyAsks, terminalId, event);
      }
      return { transcripts, earlyAsks };
    });
  },
  hydrate: (terminalId, events, seq, since = []) => {
    closed.delete(terminalId);
    if (seq !== undefined) recorded.set(terminalId, seq);
    set((state) => {
      const { [terminalId]: _early, ...earlyAsks } = state.earlyAsks;
      let transcript = replayChat(events);
      for (const item of since) if (seq !== undefined && (item.seq ?? 0) > seq) transcript = reduceChat(transcript, item.event);
      return { transcripts: { ...state.transcripts, [terminalId]: transcript }, earlyAsks };
    });
  },
  earlyAsks: {},
  hydrateAsks: (asks) =>
    set(() => {
      const earlyAsks: Record<string, EarlyAsks> = {};
      for (const ask of asks) {
        const of = (earlyAsks[ask.terminalId] ??= { questions: [], approvals: [] });
        const stamp = { key: ask.key, at: ask.at };
        if (ask.kind === "question") of.questions.push({ ...ask.question, ask: stamp });
        else of.approvals.push({ ...ask.approval, ask: stamp });
      }
      return { earlyAsks };
    }),
  drop: (terminalId) => {
    closed.add(terminalId);
    recorded.delete(terminalId);
    loading.delete(terminalId);
    set((state) => {
      if (!(terminalId in state.transcripts) && !(terminalId in state.pendingMoves) && !(terminalId in state.earlyAsks)) return state;
      const { [terminalId]: _dropped, ...rest } = state.transcripts;
      const { [terminalId]: _move, ...moves } = state.pendingMoves;
      const { [terminalId]: _early, ...earlyAsks } = state.earlyAsks;
      return { transcripts: rest, pendingMoves: moves, earlyAsks };
    });
  },
}));

/**
 * A closed terminal's chat agent stops with it. Every closed terminal is
 * passed: main ignores one with no chat. (Absent outside Electron, as in
 * the store's tests.)
 */
export function forgetManagerChat(terminalId: string): void {
  useManagerChatStore.getState().drop(terminalId);
  useChatDraftStore.getState().drop(terminalId);
  if (typeof window === "undefined" || !window.feynest) return;
  void window.feynest.chat.forget(terminalId);
}

export function usePendingManagerMove(terminalId: string | null): "terminal" | "chat" | null {
  return useManagerChatStore((s) => (terminalId ? s.pendingMoves[terminalId] : undefined) ?? null);
}

let asksOf: { transcripts: Record<string, ChatTranscript>; asks: Record<string, EarlyAsks> } | null = null;

/** What each chat waits on you for. The same object until an ask changes, however much the agents write. */
export function chatAsks(transcripts: Record<string, ChatTranscript>): Record<string, EarlyAsks> {
  if (asksOf?.transcripts === transcripts) return asksOf.asks;
  const was = asksOf?.asks ?? {};
  const asks: Record<string, EarlyAsks> = {};
  let same = true;
  for (const [id, { questions, approvals }] of Object.entries(transcripts)) {
    if (questions.length + approvals.length === 0) continue;
    const before = was[id];
    const kept = before?.questions === questions && before.approvals === approvals;
    asks[id] = kept ? before : { questions, approvals };
    same &&= kept;
  }
  same &&= Object.keys(was).length === Object.keys(asks).length;
  asksOf = { transcripts, asks: same ? was : asks };
  return asksOf.asks;
}

export function useChatAsks(): Record<string, EarlyAsks> {
  return useManagerChatStore((s) => chatAsks(s.transcripts));
}

export function useManagerTranscript(terminalId: string | null): ChatTranscript {
  return useManagerChatStore((s) => (terminalId ? s.transcripts[terminalId] : undefined) ?? EMPTY_TRANSCRIPT);
}

/** Adds a note left for this chat's message box to its draft, once. */
export function useTakeChatNote(terminalId: string | null, setDraft: (update: (draft: string) => string) => void): void {
  const note = useManagerChatStore((s) => (terminalId ? s.notes[terminalId] : undefined));
  useEffect(() => {
    if (!terminalId || !note) return;
    const taken = useManagerChatStore.getState().takeNote(terminalId);
    if (taken) setDraft((draft) => (draft ? `${draft}\n${taken}` : taken));
  }, [terminalId, note, setDraft]);
}

/**
 * Shows a chat from main's record. Text that arrives around it, just before or
 * just after, is neither shown twice nor lost, whichever comes first.
 */
export async function loadChat(terminalId: string): Promise<{ running: boolean; sessionId: string | null }> {
  const came: ChatEventItem[] = [];
  const waiting = loading.get(terminalId) ?? new Set();
  loading.set(terminalId, waiting.add(came));
  try {
    const record = await window.feynest.chat.snapshot(terminalId);
    // Unless its tile was closed meanwhile.
    if (loading.get(terminalId) === waiting) useManagerChatStore.getState().hydrate(terminalId, record.events, record.seq, came);
    return record;
  } finally {
    waiting.delete(came);
    if (waiting.size === 0 && loading.get(terminalId) === waiting) loading.delete(terminalId);
  }
}
