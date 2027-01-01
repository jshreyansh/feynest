import { create } from "zustand";
import type { RepeatOffer } from "../../shared/repeat-requests";
import { useCanvasRegistryStore } from "./canvasRegistryStore";

export interface ChatRepeat extends RepeatOffer {
  workdeskId: string;
  /** What was typed this time. Held here only, never saved. */
  prompt: string;
}

export interface RepeatScheduleDraft {
  chatId: string;
  workdeskId: string;
  key: string;
  prompt: string;
  folder?: string;
}

const MAX_OFFER_CHATS = 40;

interface RepeatOfferStore {
  byChat: Record<string, ChatRepeat>;
  /** Open schedule modal draft, held above individual chat docks so workdesk switches never lose edits. */
  draft: RepeatScheduleDraft | null;
  /** True while the app-level schedule modal host is mounted (prevents duplicate modals). */
  hostMounted: boolean;
  /** The person sent this from a chat's message box. */
  typed: (chatId: string, text: string) => Promise<void>;
  /** Turned down, or made a schedule: it isn't offered again. */
  settle: (chatId: string) => void;
  /** Settles a specific workdesk + offer key (used when saving a draft after switching workdesks). */
  settleOffer: (workdeskId: string, key: string) => void;
  openDraft: (draft: RepeatScheduleDraft) => void;
  closeDraft: () => void;
  setHostMounted: (mounted: boolean) => void;
  /** Drops any pending offer when a chat is closed/removed and invalidates in-flight typed checks. */
  forgetChat: (chatId: string) => void;
  /** Drops offers belonging to chats outside `keep`. */
  pruneChats: (keep: ReadonlySet<string>) => void;
}

/** Requests typed often enough to offer as a schedule, by the chat they were typed in. */
export const useRepeatOfferStore = create<RepeatOfferStore>((set, get) => {
  // Active-only tokens: deleted on finish or forget so removed chats leave zero metadata behind.
  const activeTokens = new Map<string, symbol>();
  const settleByKey = (workdeskId: string, key: string) => {
    void window.feynest.schedules?.settleRepeat?.(workdeskId, key).catch(() => false);
    set((s) => {
      const next: Record<string, ChatRepeat> = {};
      for (const [chatId, offer] of Object.entries(s.byChat)) {
        if (offer.key === key && offer.workdeskId === workdeskId) activeTokens.delete(chatId);
        else next[chatId] = offer;
      }
      return { byChat: next };
    });
  };
  return {
    byChat: {},
    draft: null,
    hostMounted: false,
    typed: async (chatId, text) => {
      const workdeskId = useCanvasRegistryStore.getState().activeCanvasId;
      if (!workdeskId || !text.trim()) return;
      const token = Symbol();
      activeTokens.set(chatId, token);
      // An offer is a nicety: failing to make one never gets in the way of sending.
      const offer = await window.feynest.schedules?.typed?.(workdeskId, text).catch(() => null);
      if (activeTokens.get(chatId) !== token) return;
      activeTokens.delete(chatId);
      if (!offer) return;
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
      activeTokens.delete(chatId);
      settleByKey(offer.workdeskId, offer.key);
    },
    settleOffer: (workdeskId, key) => settleByKey(workdeskId, key),
    openDraft: (draft) => set({ draft }),
    closeDraft: () => set({ draft: null }),
    setHostMounted: (hostMounted) => set({ hostMounted }),
    forgetChat: (chatId) => {
      activeTokens.delete(chatId);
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
          else activeTokens.delete(k);
        }
        return { byChat: next };
      });
    },
  };
});
