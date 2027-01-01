import { create } from "zustand";
import type { RepeatOffer } from "../../shared/repeat-requests";
import { useCanvasRegistryStore } from "./canvasRegistryStore";

export interface ChatRepeat extends RepeatOffer {
  workdeskId: string;
  /** What was typed this time. Held here only, never saved. */
  prompt: string;
}

const MAX_OFFER_CHATS = 40;

interface RepeatOfferStore {
  byChat: Record<string, ChatRepeat>;
  /** The person sent this from a chat's message box. */
  typed: (chatId: string, text: string) => Promise<void>;
  /** Turned down, or made a schedule: it isn't offered again. */
  settle: (chatId: string) => void;
  /** Drops any pending offer when a chat is closed/removed and invalidates in-flight typed checks. */
  forgetChat: (chatId: string) => void;
  /** Drops offers belonging to chats outside `keep`. */
  pruneChats: (keep: ReadonlySet<string>) => void;
}

/** Requests typed often enough to offer as a schedule, by the chat they were typed in. */
export const useRepeatOfferStore = create<RepeatOfferStore>((set, get) => {
  const generations = new Map<string, number>();
  const bump = (chatId: string) => {
    const next = (generations.get(chatId) ?? 0) + 1;
    generations.set(chatId, next);
    return next;
  };
  return {
    byChat: {},
    typed: async (chatId, text) => {
      const workdeskId = useCanvasRegistryStore.getState().activeCanvasId;
      if (!workdeskId || !text.trim()) return;
      const gen = bump(chatId);
      // An offer is a nicety: failing to make one never gets in the way of sending.
      const offer = await window.feynest.schedules?.typed?.(workdeskId, text).catch(() => null);
      if (!offer || generations.get(chatId) !== gen) return;
      set((s) => {
        const rest: Record<string, ChatRepeat> = {};
        for (const [k, v] of Object.entries(s.byChat)) if (k !== chatId) rest[k] = v;
        rest[chatId] = { ...offer, workdeskId, prompt: text };
        const entries = Object.entries(rest);
        return { byChat: entries.length > MAX_OFFER_CHATS ? Object.fromEntries(entries.slice(-MAX_OFFER_CHATS)) : rest };
      });
    },
    settle: (chatId) => {
      const offer = get().byChat[chatId];
      if (!offer) return;
      bump(chatId);
      void window.feynest.schedules?.settleRepeat?.(offer.workdeskId, offer.key).catch(() => false);
      set((s) => ({ byChat: Object.fromEntries(Object.entries(s.byChat).filter(([, o]) => o.key !== offer.key || o.workdeskId !== offer.workdeskId)) }));
    },
    forgetChat: (chatId) => {
      bump(chatId);
      set((s) => {
        if (!(chatId in s.byChat)) return s;
        const next = { ...s.byChat };
        delete next[chatId];
        return { byChat: next };
      });
    },
    pruneChats: (keep) => {
      set((s) => {
        const next: Record<string, ChatRepeat> = {};
        for (const [k, v] of Object.entries(s.byChat)) {
          if (keep.has(k)) next[k] = v;
          else bump(k);
        }
        return { byChat: next };
      });
    },
  };
});
