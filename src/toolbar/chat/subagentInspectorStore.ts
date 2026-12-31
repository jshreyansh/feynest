import { create } from "zustand";
import type { SubagentRun } from "../../../shared/chat-subagents";
import { onChatDropped } from "../../stores/managerChatStore";
import { useAskStore } from "../../stores/askStore";

/**
 * Which subagent a chat's inspector shows, for this run of Feynest only. The
 * rows in the chat and in the tray open the same one, and the row it belongs
 * to is marked in both.
 */

interface Inspecting {
  runId: string;
  /** Subagents passed through to get to this one, to go back to. */
  trail: readonly string[];
  /** What the calling row knew, for a run the chat keeps no record of. */
  known: SubagentRun | null;
  /** What had the focus: it gets it back. */
  from: HTMLElement | null;
}

interface InspectorState {
  chats: Readonly<Record<string, Inspecting>>;
  open: (chat: string, run: SubagentRun, from?: HTMLElement | null) => void;
  /** To one of its own subagents, keeping the way back. */
  into: (chat: string, runId: string) => void;
  back: (chat: string) => void;
  close: (chat: string) => void;
}

const without = (chats: InspectorState["chats"], chat: string) => {
  const { [chat]: _gone, ...rest } = chats;
  return rest;
};

export const useSubagentInspector = create<InspectorState>((set, get) => ({
  chats: {},
  open: (chat, run, from = null) => set((s) => ({ chats: { ...s.chats, [chat]: { runId: run.id, trail: [], known: run, from } } })),
  into: (chat, runId) =>
    set((s) => {
      const now = s.chats[chat];
      return now ? { chats: { ...s.chats, [chat]: { ...now, runId, known: null, trail: [...now.trail, now.runId] } } } : s;
    }),
  back: (chat) =>
    set((s) => {
      const now = s.chats[chat];
      const to = now?.trail.at(-1);
      return now && to ? { chats: { ...s.chats, [chat]: { ...now, runId: to, trail: now.trail.slice(0, -1) } } } : s;
    }),
  close: (chat) => {
    const was = get().chats[chat];
    if (!was) return;
    set((s) => ({ chats: without(s.chats, chat) }));
    // Focus goes back to the row it came from, or that run's row if it was drawn again since.
    const first = was.trail[0] ?? was.runId;
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(first) : first.replace(/["\\]/g, "\\$&");
    const row = was.from?.isConnected ? was.from : document.querySelector<HTMLElement>(`[data-sub-inspect="${escaped}"]`);
    row?.focus({ preventScroll: true });
  },
}));

onChatDropped((chat) => useSubagentInspector.setState((s) => (chat in s.chats ? { chats: without(s.chats, chat) } : s)));

/** Brings up the ask a subagent waits on, in the one place asks are answered. */
export function reviewSubagentAsk(chat: string, run: SubagentRun): void {
  if (run.attention) useAskStore.getState().read(chat, run.attention.askKey);
  useAskStore.getState().setView(chat, "open");
}
