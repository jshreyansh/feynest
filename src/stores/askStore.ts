import { useEffect } from "react";
import { create } from "zustand";
import type { SettleAskResult } from "../../shared/chat-events";
import type { OpenAsk } from "../../shared/chat-transcript";
import type { NeedsYouView } from "../toolbar/chat/dockModel";
import type { QuestionDraft } from "../toolbar/chat/questionModel";
import { useManagerChatStore } from "./managerChatStore";

/**
 * Answering what waits on you (T-114), shared by every place in the window
 * that draws an ask, keyed by the ask (OpenAsk.key): what's written so far,
 * whether it's being sent, and why it couldn't be. The same ask in two
 * chats side by side has one draft and one lock. Drafts outlive closing the
 * chat and reloading the window; secret answers are never put here.
 */

export interface AskDraft {
  /** The question open now. */
  index: number;
  /** By question id. */
  answers: Record<string, QuestionDraft>;
}

/** Why an answer didn't go; the ask is still open. */
export type AskProblem = "not_sent" | "too_many" | "too_long" | "malformed";

interface AskStore {
  drafts: Record<string, AskDraft>;
  sending: Record<string, true>;
  problems: Record<string, AskProblem>;
  /** Per chat: whether you opened or folded Needs you. Gone once nothing's left. */
  views: Record<string, NeedsYouView>;
  /** Per chat: the ask being read. A new one never takes its place. */
  reading: Record<string, string>;
  setDraft: (key: string, draft: AskDraft) => void;
  forget: (key: string) => void;
  setView: (chat: string, view: NeedsYouView | null) => void;
  read: (chat: string, key: string | null) => void;
  /** Sends once at a time. True when it went; false when it's being sent, or couldn't be, and `problems` says why. */
  send: (key: string, go: () => Promise<AskProblem | null>) => Promise<boolean>;
}

const STORED = "feynest.ask-drafts";
/** More than anyone has open; the oldest go first. */
const STORED_MAX = 40;

function storedDrafts(): Record<string, AskDraft> {
  if (typeof sessionStorage === "undefined") return {};
  const raw = sessionStorage.getItem(STORED);
  if (!raw) return {};
  try {
    const saved = JSON.parse(raw) as Record<string, AskDraft>;
    return Object.fromEntries(Object.entries(saved).filter(([, d]) => d && typeof d.index === "number" && !!d.answers && typeof d.answers === "object"));
  } catch (error) {
    console.warn("[asks] couldn't read the answers being written:", error);
    return {};
  }
}

function store(drafts: Record<string, AskDraft>): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(STORED, JSON.stringify(Object.fromEntries(Object.entries(drafts).slice(-STORED_MAX))));
  } catch (error) {
    console.warn("[asks] couldn't keep the answers being written:", error);
  }
}

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in record)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
};

export const useAskStore = create<AskStore>((set, get) => ({
  drafts: storedDrafts(),
  sending: {},
  problems: {},
  views: {},
  reading: {},
  setDraft: (key, draft) => {
    set((s) => ({ drafts: { ...without(s.drafts, key), [key]: draft }, problems: without(s.problems, key) }));
    store(get().drafts);
  },
  forget: (key) => {
    set((s) => ({ drafts: without(s.drafts, key), problems: without(s.problems, key) }));
    store(get().drafts);
  },
  setView: (chat, view) => set((s) => ({ views: view ? { ...s.views, [chat]: view } : without(s.views, chat) })),
  read: (chat, key) => set((s) => ((s.reading[chat] ?? null) === key ? s : { reading: key ? { ...s.reading, [chat]: key } : without(s.reading, chat) })),
  send: async (key, go) => {
    if (get().sending[key]) return false;
    set((s) => ({ sending: { ...s.sending, [key]: true }, problems: without(s.problems, key) }));
    let problem: AskProblem | null;
    try {
      problem = await go();
    } catch (error) {
      console.error("[asks] couldn't send an answer:", error);
      problem = "not_sent";
    }
    set((s) => ({ sending: without(s.sending, key), ...(problem ? { problems: { ...s.problems, [key]: problem } } : {}) }));
    if (problem) return false;
    get().forget(key);
    return true;
  },
}));

/**
 * Answers a question or approval in a chat. The engine's settle event takes
 * the card away everywhere; when it was settled already, or its agent has
 * gone, this window missed that event, so the card is taken away here.
 */
export function settleChatAsk(ask: Pick<OpenAsk, "key" | "terminalId" | "requestId">, go: () => Promise<SettleAskResult>): Promise<boolean> {
  return useAskStore.getState().send(ask.key, async () => {
    const result = await go();
    if (!result.ok && result.reason === "invalid") return result.problem;
    if (!result.ok && result.reason === "not_sent") return "not_sent";
    useManagerChatStore.getState().apply(ask.terminalId, { kind: "question_settled", requestId: ask.requestId });
    return null;
  });
}

let caughtUp = false;

/**
 * After a reload, a worker whose chat hasn't been shown has no record in
 * this window, so the engine is asked once what's open. An ask settled
 * while that was on its way isn't brought back.
 */
export function useOpenAsksOnStart(): void {
  useEffect(() => {
    if (caughtUp || !window.feynest?.chat?.openAsks) return;
    caughtUp = true;
    const settled = new Set<string>();
    const off = window.feynest.chat.onEvent(({ terminalId, event }) => {
      if (event.kind === "question_settled" || event.kind === "approval_settled") settled.add(`${terminalId}\n${event.requestId}`);
    });
    window.feynest.chat
      .openAsks()
      .then(
        (asks) => useManagerChatStore.getState().hydrateAsks(asks.filter((a) => !settled.has(`${a.terminalId}\n${a.requestId}`))),
        (error: unknown) => {
          caughtUp = false;
          console.error("[asks] couldn't read what's waiting:", error);
        },
      )
      .finally(off);
  }, []);
}
