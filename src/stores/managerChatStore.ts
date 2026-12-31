import { isSubagentActive } from "../../shared/chat-subagents";
import { useEffect } from "react";
import { create } from "zustand";
import { shallow } from "zustand/shallow";
import type { ChatEventItem } from "../../shared/chat-event-batch";
import type { ChatEvent } from "../../shared/chat-events";
import {
  EMPTY_TRANSCRIPT,
  estimateMessageBytes,
  estimatePartBytes,
  estimateTranscriptBytes,
  reduceChat,
  replayChat,
  type ChatAssistantMessage,
  type ChatMessage,
  type ChatPart,
  type ChatTranscript,
  type OpenAsk,
} from "../../shared/chat-transcript";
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

/**
 * Updates `earlyAsks` for an LRU-evicted chat: unlike `earlyAfter`, there is no
 * in-memory transcript to hold new asks, so incoming `approval_request` and
 * `question_request` events are captured here as well as settled.
 */
function earlyAfterEvicted(early: Record<string, EarlyAsks>, terminalId: string, event: ChatEvent): Record<string, EarlyAsks> {
  const was = early[terminalId];
  if (!was && event.kind !== "question_request" && event.kind !== "approval_request") return early;
  const base = was ? { ...EMPTY_TRANSCRIPT, ...was } : EMPTY_TRANSCRIPT;
  const { questions, approvals } = reduceChat(base, event);
  if (was && questions === was.questions && approvals === was.approvals) return early;
  if (!was && questions.length === 0 && approvals.length === 0) return early;
  const { [terminalId]: _was, ...rest } = early;
  return questions.length + approvals.length > 0 ? { ...rest, [terminalId]: { questions, approvals } } : rest;
}

/** Up to which group each chat's record already held everything: those may still arrive after it. */
const recorded = new Map<string, number>();
/** Chats whose tile is gone. What was already on its way when it closed would bring the chat back for good. */
const closed = new Set<string>();
/** Only what was on its way can still arrive, so the latest closed ones are enough. */
export const CLOSED_KEPT = 200;
/** Per-chat estimated byte cap in renderer memory (full record lives on disk / main). */
export const MAX_CHAT_TRANSCRIPT_BYTES = 4 * 1024 * 1024;
/** Per-chat message count cap in renderer memory. */
export const MAX_CHAT_TRANSCRIPT_MESSAGES = 400;
/** Maximum number of inactive (not currently mounted/visible) chats kept warm in renderer memory. */
export const MAX_INACTIVE_CHATS = 4;

const COMPACTED_TOOL_OUTPUT_CHARS = 2_048;
const COMPACTED_TOOL_INPUT_STRING_CHARS = 1_024;
const COMPACTED_TAIL_PARTS = 4;
const COMPACTED_MARKER = "\n… [compacted for memory budget]";

/** The latest group that came, of any chat: they come in order, so none before it is missing. */
let heard = 0;
/** Chats whose record is on its way, with what came meanwhile. */
const loading = new Map<string, Set<ChatEventItem[]>>();
/** Insertion-ordered LRU of chat IDs (oldest first, most recently used last). */
const chatAccessOrder = new Set<string>();
/** Chats whose transcripts were evicted from renderer RAM (re-hydrated from main on return). */
const evicted = new Set<string>();
/** Per-call token set of currently mounted/visible chats protected from LRU eviction. */
const activeChatRefs = new Map<string, Set<symbol>>();
/** Registered cleanup callbacks invoked whenever a chat is dropped (e.g. `forgetJobBarUi`). */
const dropListeners = new Set<(terminalId: string) => void>();

function canSnapshot(): boolean {
  return typeof window !== "undefined" && typeof window.feynest?.chat?.snapshot === "function";
}

function isUnsettledPart(part: ChatPart): boolean {
  return part.type === "tool" ? part.status === "running" : !part.done;
}

/** Registers a cleanup hook called synchronously whenever `drop(terminalId)` runs. */
export function onChatDropped(listener: (terminalId: string) => void): () => void {
  dropListeners.add(listener);
  return () => dropListeners.delete(listener);
}

function touchChat(terminalId: string): void {
  chatAccessOrder.delete(terminalId);
  chatAccessOrder.add(terminalId);
}

function shrinkValueForMemory(value: unknown, limit: number, depth = 0): unknown {
  if (typeof value === "string") {
    return value.length > limit ? value.slice(0, limit) + COMPACTED_MARKER : value;
  }
  if (value == null || typeof value !== "object" || depth > 4) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const sliced = value.length > 32 ? (changed = true, value.slice(0, 32)) : value;
    const mapped = sliced.map((item) => {
      const next = shrinkValueForMemory(item, limit, depth + 1);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? mapped : value;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    const next = shrinkValueForMemory(v, limit, depth + 1);
    if (next !== v) changed = true;
    out[k] = next;
  }
  return changed ? out : value;
}

function compactPartForMemory(part: ChatPart, aggressive: boolean): ChatPart {
  // Never mutate in-flight streaming tool inputs/calls or unfinished text/thinking blocks.
  if (isUnsettledPart(part)) return part;
  if (part.type === "tool") {
    const outLimit = aggressive ? 256 : COMPACTED_TOOL_OUTPUT_CHARS;
    const inLimit = aggressive ? 256 : COMPACTED_TOOL_INPUT_STRING_CHARS;
    const nextInputJson = "";
    const nextOutput =
      typeof part.output === "string" && part.output.length > outLimit
        ? part.output.slice(0, outLimit) + COMPACTED_MARKER
        : part.output;
    const nextInput =
      part.input !== undefined ? shrinkValueForMemory(part.input, inLimit) : part.input;
    if (nextInputJson === part.inputJson && nextOutput === part.output && nextInput === part.input) return part;
    return { ...part, inputJson: nextInputJson, input: nextInput, ...(nextOutput !== undefined ? { output: nextOutput } : {}) };
  }
  if (aggressive && part.text.length > COMPACTED_TOOL_OUTPUT_CHARS) {
    return { ...part, text: part.text.slice(0, COMPACTED_TOOL_OUTPUT_CHARS) + COMPACTED_MARKER };
  }
  return part;
}

function compactOversizedMessage(message: ChatMessage, targetBytes: number): ChatMessage {
  if (message.role === "user") {
    if (!message.attachments?.some((a) => a.preview)) return message;
    return {
      ...message,
      attachments: message.attachments.map(({ preview: _preview, ...rest }) => rest),
    };
  }
  if (message.role !== "assistant" || message.parts.length === 0) return message;

  let bytes = estimateMessageBytes(message);
  let parts = message.parts;
  const mutable = () => {
    if (parts === message.parts) parts = message.parts.slice();
    return parts;
  };

  // Pass 1: compact settled tool parts from oldest upward while keeping recent tail parts intact.
  const softLimit = Math.max(0, parts.length - COMPACTED_TAIL_PARTS);
  for (let i = 0; i < softLimit && bytes > targetBytes; i++) {
    const part = parts[i];
    if (isUnsettledPart(part)) continue;
    const shrunk = compactPartForMemory(part, false);
    if (shrunk !== part) {
      bytes -= estimatePartBytes(part) - estimatePartBytes(shrunk);
      mutable()[i] = shrunk;
    }
  }

  // Pass 2: if still over hard cap, aggressively compact settled parts (never unsettled ones).
  if (bytes > MAX_CHAT_TRANSCRIPT_BYTES) {
    for (let i = 0; i < parts.length && bytes > targetBytes; i++) {
      const part = parts[i];
      if (isUnsettledPart(part)) continue;
      const shrunk = compactPartForMemory(part, true);
      if (shrunk !== part) {
        bytes -= estimatePartBytes(part) - estimatePartBytes(shrunk);
        mutable()[i] = shrunk;
      }
    }
  }

  // Pass 3: if a single turn still holds thousands of parts above budget, drop ONLY oldest settled parts
  // while preserving every running/unsettled part and at least the final part.
  if (bytes > MAX_CHAT_TRANSCRIPT_BYTES && parts.length > 1) {
    const kept: ChatPart[] = [];
    let droppedAny = false;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFinal = i === parts.length - 1;
      if (!isFinal && bytes > targetBytes && !isUnsettledPart(part)) {
        bytes -= estimatePartBytes(part);
        droppedAny = true;
        continue;
      }
      kept.push(part);
    }
    if (droppedAny) parts = kept;
  }

  return parts === message.parts ? message : ({ ...message, parts } as ChatAssistantMessage);
}

/**
 * Keeps a single chat transcript within renderer message and byte budgets,
 * evicting oldest messages first while keeping the active tail intact and
 * recording `evictedCount` cleanly.
 */
export function boundTranscript(transcript: ChatTranscript): ChatTranscript {
  const initialBytes = estimateTranscriptBytes(transcript);
  if (transcript.messages.length <= MAX_CHAT_TRANSCRIPT_MESSAGES && initialBytes <= MAX_CHAT_TRANSCRIPT_BYTES) {
    return transcript;
  }

  let dropCount = Math.max(0, transcript.messages.length - MAX_CHAT_TRANSCRIPT_MESSAGES);
  let bytes = 256;
  for (let i = dropCount; i < transcript.messages.length; i++) {
    bytes += estimateMessageBytes(transcript.messages[i]);
  }
  while (bytes > MAX_CHAT_TRANSCRIPT_BYTES && dropCount < transcript.messages.length - 1) {
    bytes -= estimateMessageBytes(transcript.messages[dropCount]);
    dropCount++;
  }

  let messages: ChatMessage[] = dropCount > 0 ? transcript.messages.slice(dropCount) : transcript.messages;

  // If a single remaining message (e.g. one huge agentic turn) still exceeds the budget, compact it with hysteresis.
  if (bytes > MAX_CHAT_TRANSCRIPT_BYTES && messages.length > 0) {
    const targetBytes = Math.floor(MAX_CHAT_TRANSCRIPT_BYTES * 0.85);
    const lastIdx = messages.length - 1;
    const compacted = compactOversizedMessage(messages[lastIdx], targetBytes);
    if (compacted !== messages[lastIdx]) {
      messages = messages === transcript.messages ? messages.slice() : messages;
      messages[lastIdx] = compacted;
    }
  }

  if (messages === transcript.messages && dropCount === 0) return transcript;
  const totalEvicted = (transcript.evictedCount ?? 0) + dropCount;
  return {
    ...transcript,
    messages,
    ...(totalEvicted > 0 ? { evictedCount: totalEvicted } : {}),
  };
}

/** Evicts oldest inactive chats beyond `MAX_INACTIVE_CHATS`, preserving open asks in `earlyAsks`. */
function evictInactiveChats(
  transcripts: Record<string, ChatTranscript>,
  earlyAsks: Record<string, EarlyAsks>,
  pendingMoves: Record<string, "terminal" | "chat">,
): { transcripts: Record<string, ChatTranscript>; earlyAsks: Record<string, EarlyAsks> } {
  const keys = Object.keys(transcripts);
  if (keys.length <= MAX_INACTIVE_CHATS) return { transcripts, earlyAsks };

  const isProtected = (id: string): boolean =>
    (activeChatRefs.get(id)?.size ?? 0) > 0 ||
    loading.has(id) ||
    transcripts[id]?.running === true ||
    Object.values(transcripts[id]?.subagentRuns ?? {}).some(run => isSubagentActive(run.state)) ||
    id in pendingMoves;

  const inactive: string[] = [];
  for (const id of keys) {
    if (!chatAccessOrder.has(id) && !isProtected(id)) {
      inactive.push(id);
    }
  }
  for (const id of [...chatAccessOrder]) {
    if (!(id in transcripts)) {
      chatAccessOrder.delete(id);
      continue;
    }
    if (isProtected(id)) continue;
    inactive.push(id);
  }

  const excess = inactive.length - MAX_INACTIVE_CHATS;
  if (excess <= 0) return { transcripts, earlyAsks };

  const nextTranscripts = { ...transcripts };
  let nextEarlyAsks = earlyAsks;
  for (let i = 0; i < excess; i++) {
    const id = inactive[i];
    const dropped = nextTranscripts[id];
    if (dropped && dropped.questions.length + dropped.approvals.length > 0) {
      if (nextEarlyAsks === earlyAsks) nextEarlyAsks = { ...earlyAsks };
      nextEarlyAsks[id] = { questions: dropped.questions, approvals: dropped.approvals };
    }
    delete nextTranscripts[id];
    // Clearing `recorded` and marking `evicted` ensures post-eviction events never fabricate
    // a broken partial transcript and `loadChat(id, { keep: true })` re-hydrates from main.
    recorded.delete(id);
    chatAccessOrder.delete(id);
    evicted.add(id);
  }
  return { transcripts: nextTranscripts, earlyAsks: nextEarlyAsks };
}

/** Pins a chat as visible/active while mounted; releasing it returns it to the inactive LRU pool. */
export function retainChat(terminalId: string): () => void {
  const token = Symbol(terminalId);
  let tokens = activeChatRefs.get(terminalId);
  if (!tokens) {
    tokens = new Set();
    activeChatRefs.set(terminalId, tokens);
  }
  tokens.add(token);
  if (terminalId in useManagerChatStore.getState().transcripts) {
    touchChat(terminalId);
  }
  if (evicted.has(terminalId) && !loading.has(terminalId) && canSnapshot()) {
    void loadChat(terminalId, { keep: true }).catch(() => {});
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const currentTokens = activeChatRefs.get(terminalId);
    if (!currentTokens || !currentTokens.delete(token)) return;
    if (currentTokens.size > 0) return;
    activeChatRefs.delete(terminalId);
    const current = useManagerChatStore.getState();
    if (terminalId in current.transcripts) touchChat(terminalId);
    if (Object.keys(current.transcripts).length <= MAX_INACTIVE_CHATS) return;
    useManagerChatStore.setState((state) => {
      const next = evictInactiveChats(state.transcripts, state.earlyAsks, state.pendingMoves);
      return next.transcripts === state.transcripts && next.earlyAsks === state.earlyAsks ? state : next;
    });
  };
}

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
      const pendingMoves = to ? { ...rest, [terminalId]: to } : rest;
      if (!to && Object.keys(state.transcripts).length > MAX_INACTIVE_CHATS) {
        const next = evictInactiveChats(state.transcripts, state.earlyAsks, pendingMoves);
        if (next.transcripts !== state.transcripts || next.earlyAsks !== state.earlyAsks) {
          return { pendingMoves, transcripts: next.transcripts, earlyAsks: next.earlyAsks };
        }
      }
      return { pendingMoves };
    }),
  apply: (terminalId, event) => get().applyAll([{ terminalId, event }]),
  applyAll: (items) => {
    for (const item of items) loading.get(item.terminalId)?.forEach((came) => came.push(item));
    const toRehydrate = new Set<string>();
    set((state) => {
      let { transcripts, earlyAsks } = state;
      const touched = new Set<string>();
      const perChatEvents = new Map<string, number>();
      for (const { terminalId, event, seq } of items) {
        if (seq !== undefined && seq > heard) heard = seq;
        if (closed.has(terminalId)) continue;
        if (seq !== undefined && seq <= (recorded.get(terminalId) ?? 0)) continue;
        if (evicted.has(terminalId)) {
          // Never fabricate a broken partial transcript for an evicted chat; keep its asks
          // current in `earlyAsks`, and re-hydrate from main if a viewer is currently attached.
          earlyAsks = earlyAfterEvicted(earlyAsks, terminalId, event);
          if (!loading.has(terminalId) && (activeChatRefs.get(terminalId)?.size ?? 0) > 0) {
            toRehydrate.add(terminalId);
          }
          continue;
        }
        const was = transcripts[terminalId];
        let now = reduceChat(was ?? EMPTY_TRANSCRIPT, event);
        if (now !== was) {
          const seen = (perChatEvents.get(terminalId) ?? 0) + 1;
          perChatEvents.set(terminalId, seen);
          if (seen % 64 === 0) now = boundTranscript(now);
          if (transcripts === state.transcripts) transcripts = { ...transcripts };
          transcripts[terminalId] = now;
          touched.add(terminalId);
          touchChat(terminalId);
        }
        earlyAsks = earlyAfter(earlyAsks, terminalId, event);
      }
      for (const terminalId of touched) {
        const current = transcripts[terminalId];
        if (!current) continue;
        const bounded = boundTranscript(current);
        if (bounded !== current) transcripts[terminalId] = bounded;
      }
      if (touched.size > 0) {
        const next = evictInactiveChats(transcripts, earlyAsks, state.pendingMoves);
        transcripts = next.transcripts;
        earlyAsks = next.earlyAsks;
      }
      return transcripts === state.transcripts && earlyAsks === state.earlyAsks ? state : { transcripts, earlyAsks };
    });
    if (toRehydrate.size > 0 && canSnapshot()) {
      for (const id of toRehydrate) {
        if (evicted.has(id) && !loading.has(id)) void loadChat(id, { keep: true }).catch(() => {});
      }
    }
  },
  hydrate: (terminalId, events, seq, since = []) => {
    closed.delete(terminalId);
    evicted.delete(terminalId);
    // A record without a number can't say which groups it holds: it stands as
    // it is, and an earlier record's number no longer says anything.
    if (seq === undefined) recorded.delete(terminalId);
    else recorded.set(terminalId, seq);
    const missed = seq === undefined ? [] : since.filter((item) => (item.seq ?? 0) > seq);
    set((state) => {
      let { earlyAsks } = state;
      if (terminalId in earlyAsks) {
        const { [terminalId]: _early, ...rest } = earlyAsks;
        earlyAsks = rest;
      }
      const transcript = boundTranscript(missed.reduce((t, item) => reduceChat(t, item.event), replayChat(events)));
      touchChat(terminalId);
      const next = evictInactiveChats({ ...state.transcripts, [terminalId]: transcript }, earlyAsks, state.pendingMoves);
      return { transcripts: next.transcripts, earlyAsks: next.earlyAsks };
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
    closed.delete(terminalId);
    closed.add(terminalId);
    if (closed.size > CLOSED_KEPT) closed.delete(closed.values().next().value!);
    recorded.delete(terminalId);
    loading.delete(terminalId);
    chatAccessOrder.delete(terminalId);
    evicted.delete(terminalId);
    activeChatRefs.delete(terminalId);
    set((state) => {
      if (
        !(terminalId in state.transcripts) &&
        !(terminalId in state.pendingMoves) &&
        !(terminalId in state.earlyAsks) &&
        !(terminalId in state.notes)
      ) {
        return state;
      }
      const { [terminalId]: _dropped, ...rest } = state.transcripts;
      const { [terminalId]: _move, ...moves } = state.pendingMoves;
      const { [terminalId]: _early, ...earlyAsks } = state.earlyAsks;
      const { [terminalId]: _note, ...notes } = state.notes;
      return { transcripts: rest, pendingMoves: moves, earlyAsks, notes };
    });
    for (const listener of dropListeners) listener(terminalId);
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

/**
 * A selector for something small about each chat. Its result is the same
 * object until that changes for one of them, so what shows it isn't drawn
 * again for every piece of text. Uses WeakMaps so stale `transcripts` maps
 * and evicted `ChatTranscript` objects are never pinned in memory.
 */
export function aboutChats<T>(of: (transcript: ChatTranscript) => T): (state: Pick<ManagerChatStore, "transcripts">) => Record<string, T> {
  const byMap = new WeakMap<Record<string, ChatTranscript>, Record<string, T>>();
  const byTranscript = new WeakMap<ChatTranscript, T>();
  let made: Record<string, T> = {};
  return ({ transcripts }) => {
    const cached = byMap.get(transcripts);
    if (cached) return cached;
    const next: Record<string, T> = {};
    for (const [id, transcript] of Object.entries(transcripts)) {
      if (byTranscript.has(transcript)) {
        next[id] = byTranscript.get(transcript)!;
      } else {
        const now = of(transcript);
        const kept = id in made && shallow(made[id], now) ? made[id] : now;
        byTranscript.set(transcript, kept);
        next[id] = kept;
      }
    }
    if (!shallow(made, next)) made = next;
    byMap.set(transcripts, made);
    return made;
  };
}

const asksByMap = new WeakMap<Record<string, ChatTranscript>, Record<string, EarlyAsks>>();
let lastAsks: Record<string, EarlyAsks> = {};

/** What each chat waits on you for. The same object until an ask changes, however much the agents write. */
export function chatAsks(transcripts: Record<string, ChatTranscript>): Record<string, EarlyAsks> {
  const cached = asksByMap.get(transcripts);
  if (cached) return cached;
  const was = lastAsks;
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
  lastAsks = same ? was : asks;
  asksByMap.set(transcripts, lastAsks);
  return lastAsks;
}

export function useChatAsks(): Record<string, EarlyAsks> {
  return useManagerChatStore((s) => chatAsks(s.transcripts));
}

export function useManagerTranscript(terminalId: string | null): ChatTranscript {
  useEffect(() => {
    if (!terminalId) return;
    return retainChat(terminalId);
  }, [terminalId]);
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
 *
 * With `keep`, a chat the window has followed since its last record stays as it
 * is when the new one says nothing more: going back to a workdesk needn't build
 * and draw its chats a second time. Not after starting an agent, which can
 * begin a new record without a word.
 */
export async function loadChat(terminalId: string, { keep = false } = {}): Promise<{ running: boolean; sessionId: string | null }> {
  const came: ChatEventItem[] = [];
  const waiting = loading.get(terminalId) ?? new Set();
  loading.set(terminalId, waiting.add(came));
  try {
    const record = await window.feynest.chat.snapshot(terminalId);
    // Unless its tile was closed meanwhile.
    const followed = keep && record.seq !== undefined && recorded.has(terminalId) && record.seq <= Math.max(heard, recorded.get(terminalId)!);
    if (loading.get(terminalId) === waiting && !followed) useManagerChatStore.getState().hydrate(terminalId, record.events, record.seq, came);
    return record;
  } finally {
    waiting.delete(came);
    if (waiting.size === 0 && loading.get(terminalId) === waiting) loading.delete(terminalId);
  }
}
