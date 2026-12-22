import { useEffect } from "react";
import { create } from "zustand";
import type { ChatAttachmentInfo, ChatEvent } from "../../shared/chat-events";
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
  hydrate: (terminalId: string, events: ChatEvent[]) => void;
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
  /**
   * Messages written while the agent works, sent one at a time as each
   * turn ends; any can be sent at once to steer, edited, or removed.
   */
  queues: Record<string, QueuedMessage[]>;
  enqueue: (terminalId: string, text: string, attachments?: ChatAttachmentInfo[]) => void;
  editQueued: (terminalId: string, id: string, text: string) => void;
  removeQueued: (terminalId: string, id: string) => void;
  /** Out of usage: the queue holds until the limit resets (ISO time). */
  waitUntil: Record<string, string>;
  setWaitUntil: (terminalId: string, at: string | null) => void;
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

export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: ChatAttachmentInfo[];
}

let queueSeq = 0;

export const useManagerChatStore = create<ManagerChatStore>((set, get) => ({
  transcripts: {},
  pendingMoves: {},
  queues: {},
  waitUntil: {},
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
  enqueue: (terminalId, text, attachments) =>
    set((state) => ({
      queues: {
        ...state.queues,
        [terminalId]: [...(state.queues[terminalId] ?? []), { id: `q${++queueSeq}`, text, ...(attachments?.length ? { attachments } : {}) }],
      },
    })),
  editQueued: (terminalId, id, text) =>
    set((state) => ({ queues: { ...state.queues, [terminalId]: (state.queues[terminalId] ?? []).map((q) => (q.id === id ? { ...q, text } : q)) } })),
  removeQueued: (terminalId, id) =>
    set((state) => ({ queues: { ...state.queues, [terminalId]: (state.queues[terminalId] ?? []).filter((q) => q.id !== id) } })),
  setWaitUntil: (terminalId, at) =>
    set((state) => {
      const { [terminalId]: _was, ...rest } = state.waitUntil;
      return { waitUntil: at ? { ...rest, [terminalId]: at } : rest };
    }),
  setPendingMove: (terminalId, to) =>
    set((state) => {
      if ((state.pendingMoves[terminalId] ?? null) === to) return state;
      const { [terminalId]: _was, ...rest } = state.pendingMoves;
      return { pendingMoves: to ? { ...rest, [terminalId]: to } : rest };
    }),
  apply: (terminalId, event) =>
    set((state) => ({
      transcripts: {
        ...state.transcripts,
        [terminalId]: reduceChat(state.transcripts[terminalId] ?? EMPTY_TRANSCRIPT, event),
      },
      earlyAsks: earlyAfter(state.earlyAsks, terminalId, event),
    })),
  hydrate: (terminalId, events) =>
    set((state) => {
      const { [terminalId]: _early, ...earlyAsks } = state.earlyAsks;
      return { transcripts: { ...state.transcripts, [terminalId]: replayChat(events) }, earlyAsks };
    }),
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
  drop: (terminalId) =>
    set((state) => {
      if (!(terminalId in state.transcripts) && !(terminalId in state.pendingMoves) && !(terminalId in state.queues) && !(terminalId in state.earlyAsks)) return state;
      const { [terminalId]: _dropped, ...rest } = state.transcripts;
      const { [terminalId]: _move, ...moves } = state.pendingMoves;
      const { [terminalId]: _queue, ...queues } = state.queues;
      const { [terminalId]: _wait, ...waitUntil } = state.waitUntil;
      const { [terminalId]: _early, ...earlyAsks } = state.earlyAsks;
      return { transcripts: rest, pendingMoves: moves, queues, waitUntil, earlyAsks };
    }),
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
