import { create } from "zustand";
import type { RepeatOffer } from "../../shared/repeat-requests";
import { useCanvasRegistryStore } from "./canvasRegistryStore";

export interface ChatRepeat extends RepeatOffer {
  workdeskId: string;
  /** What was typed this time. Held here only, never saved. */
  prompt: string;
}

interface RepeatOfferStore {
  byChat: Record<string, ChatRepeat>;
  /** The person sent this from a chat's message box. */
  typed: (chatId: string, text: string) => Promise<void>;
  /** Turned down, or made a schedule: it isn't offered again. */
  settle: (chatId: string) => void;
}

/** Requests typed often enough to offer as a schedule, by the chat they were typed in. */
export const useRepeatOfferStore = create<RepeatOfferStore>((set, get) => ({
  byChat: {},
  typed: async (chatId, text) => {
    const workdeskId = useCanvasRegistryStore.getState().activeCanvasId;
    if (!workdeskId || !text.trim()) return;
    // An offer is a nicety: failing to make one never gets in the way of sending.
    const offer = await window.feynest.schedules?.typed?.(workdeskId, text).catch(() => null);
    if (offer) set((s) => ({ byChat: { ...s.byChat, [chatId]: { ...offer, workdeskId, prompt: text } } }));
  },
  settle: (chatId) => {
    const offer = get().byChat[chatId];
    if (!offer) return;
    void window.feynest.schedules?.settleRepeat?.(offer.workdeskId, offer.key).catch(() => false);
    set((s) => ({ byChat: Object.fromEntries(Object.entries(s.byChat).filter(([, o]) => o.key !== offer.key || o.workdeskId !== offer.workdeskId)) }));
  },
}));
