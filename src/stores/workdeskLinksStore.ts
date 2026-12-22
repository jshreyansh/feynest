import { useEffect } from "react";
import { create } from "zustand";
import {
  sameWorkdeskAddress,
  type CreateWorkdeskLinkInput,
  type SendWorkdeskMessageInput,
  type UpdateWorkdeskLinkInput,
  type WorkdeskLinksResult,
  type WorkdeskLinkTarget,
  type WorkdeskLinkView,
  type WorkdeskMessageCard,
} from "../../shared/workdesk-links";
import { useCanvasRegistryStore } from "./canvasRegistryStore";

/**
 * The active workdesk's links, the workdesks it could link to, and the
 * messages crossing those links. Nothing here is the truth: each change goes
 * to the main process, which keeps one record per pair, and comes back as an
 * event.
 */
interface WorkdeskLinksState {
  activeWorkdeskId: string | null;
  links: WorkdeskLinkView[];
  targets: WorkdeskLinkTarget[];
  messages: WorkdeskMessageCard[];
  loading: boolean;
  error: string | null;
  load: (workdeskId: string) => Promise<void>;
  createLink: (input: CreateWorkdeskLinkInput) => Promise<WorkdeskLinkView | null>;
  updateLink: (input: UpdateWorkdeskLinkInput) => Promise<WorkdeskLinkView | null>;
  removeLink: (linkId: string, workdeskId: string) => Promise<boolean>;
  sendMessage: (input: SendWorkdeskMessageInput) => Promise<WorkdeskMessageCard | null>;
  resolveAsleep: (messageId: string, action: "wake" | "hold") => Promise<WorkdeskMessageCard | null>;
  resolveThenClause: (
    workdeskId: string,
    taskId: string,
    clauseId: string,
    action: "approve" | "dismiss",
  ) => Promise<{ action: string; taskId?: string } | null>;
  /** Follows changes while `workdeskId` is the active one. Returns the way to stop. */
  subscribe: (workdeskId: string) => () => void;
}

const api = () => (typeof window === "undefined" ? undefined : window.feynest?.workdeskLinks);

const UNAVAILABLE = "Linked workdesks aren't available right now.";

async function ask<X>(call: Promise<WorkdeskLinksResult<X>> | undefined): Promise<WorkdeskLinksResult<X>> {
  if (!call) return { ok: false, error: UNAVAILABLE };
  return call.catch((err): WorkdeskLinksResult<X> => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
}

/** The newer of two copies wins: an answer to a call and its event can cross. */
function putCard(cards: readonly WorkdeskMessageCard[], card: WorkdeskMessageCard): WorkdeskMessageCard[] {
  const had = cards.find((c) => c.id === card.id);
  if (!had) return [...cards, card];
  if (had.updatedAt > card.updatedAt) return [...cards];
  return cards.map((c) => (c.id === card.id ? card : c));
}

/** A fresh list, keeping what changed or arrived while it was being fetched. */
function mergeCards(fresh: WorkdeskMessageCard[], had: readonly WorkdeskMessageCard[], since: number): WorkdeskMessageCard[] {
  const ids = new Set(fresh.map((c) => c.id));
  return had.filter((c) => ids.has(c.id) || c.updatedAt >= since).reduce(putCard, fresh);
}

function putLink(links: readonly WorkdeskLinkView[], link: WorkdeskLinkView): WorkdeskLinkView[] {
  return links.some((l) => l.id === link.id) ? links.map((l) => (l.id === link.id ? link : l)) : [...links, link];
}

/** Only the latest load may write its answer. */
let loads = 0;

export const useWorkdeskLinksStore = create<WorkdeskLinksState>((set, get) => ({
  activeWorkdeskId: null,
  links: [],
  targets: [],
  messages: [],
  loading: false,
  error: null,

  load: async (workdeskId) => {
    const turn = ++loads;
    const started = Date.now();
    set(
      get().activeWorkdeskId === workdeskId
        ? { loading: true }
        : { activeWorkdeskId: workdeskId, links: [], targets: [], messages: [], loading: true, error: null },
    );
    const links = api();
    if (!links) {
      set({ loading: false });
      return;
    }
    const [list, targets, messages] = await Promise.all([
      ask(links.list(workdeskId)),
      ask(links.targets(workdeskId)),
      ask(links.messages(workdeskId)),
    ]);
    if (turn !== loads) return;
    const failed = [list, targets, messages].find((r) => !r.ok);
    set((s) => ({
      loading: false,
      error: failed && !failed.ok ? failed.error : null,
      ...(list.ok ? { links: list.value } : {}),
      ...(targets.ok ? { targets: targets.value } : {}),
      ...(messages.ok ? { messages: mergeCards(messages.value, s.messages, started) } : {}),
    }));
  },

  createLink: async (input) => {
    const result = await ask(api()?.create(input));
    if (!result.ok) {
      set({ error: result.error });
      return null;
    }
    if (get().activeWorkdeskId === input.fromWorkdeskId) {
      set((s) => ({
        error: null,
        links: putLink(s.links, result.value),
        targets: s.targets.map((x) => (sameWorkdeskAddress(x.address, input.partner) ? { ...x, linked: true, linkId: result.value.id } : x)),
      }));
    }
    return result.value;
  },

  updateLink: async (input) => {
    const result = await ask(api()?.update(input));
    if (!result.ok) {
      set({ error: result.error });
      return null;
    }
    if (get().activeWorkdeskId === input.viewerWorkdeskId) set((s) => ({ error: null, links: putLink(s.links, result.value) }));
    return result.value;
  },

  removeLink: async (linkId, workdeskId) => {
    const result = await ask(api()?.remove(linkId, workdeskId));
    if (!result.ok) {
      set({ error: result.error });
      return false;
    }
    if (get().activeWorkdeskId === workdeskId) {
      set((s) => ({
        error: null,
        links: s.links.filter((l) => l.id !== linkId),
        targets: s.targets.map((x) => (x.linkId === linkId ? { ...x, linked: false, linkId: undefined } : x)),
        messages: s.messages.filter((m) => m.linkId !== linkId),
      }));
    }
    return true;
  },

  sendMessage: async (input) => {
    const result = await ask(api()?.send(input));
    if (!result.ok) {
      set({ error: result.error });
      return null;
    }
    if (get().activeWorkdeskId === input.fromWorkdeskId) set((s) => ({ error: null, messages: putCard(s.messages, result.value) }));
    return result.value;
  },

  resolveAsleep: async (messageId, action) => {
    const result = await ask(api()?.resolveAsleep(messageId, action));
    if (!result.ok) {
      set({ error: result.error });
      return null;
    }
    set((s) => (s.messages.some((m) => m.id === messageId) ? { error: null, messages: putCard(s.messages, result.value) } : { error: null }));
    return result.value;
  },

  resolveThenClause: async (workdeskId, taskId, clauseId, action) => {
    const result = await ask(api()?.resolveThenClause(workdeskId, taskId, clauseId, action));
    if (!result.ok) {
      set({ error: result.error });
      return null;
    }
    set({ error: null });
    return result.value;
  },

  subscribe: (workdeskId) => {
    const links = api();
    if (!links) return () => {};
    const here = { hostId: "self", workdeskId };
    const stops = [
      links.onChanged(() => {
        if (get().activeWorkdeskId === workdeskId) void get().load(workdeskId);
      }),
      links.onMessageChanged((card) => {
        if (get().activeWorkdeskId !== workdeskId) return;
        // Another workdesk's traffic isn't this one's to show.
        if (!sameWorkdeskAddress(card.from, here) && !sameWorkdeskAddress(card.to, here)) return;
        set((s) => ({ messages: putCard(s.messages, card) }));
      }),
    ];
    return () => stops.forEach((stop) => stop());
  },
}));

/* Many places read this at once (every composer, a task, the settings): they
   share one subscription, which follows the active workdesk. */
let readers = 0;
let following: { workdeskId: string; stop: () => void } | null = null;

function follow(workdeskId: string): void {
  if (following?.workdeskId === workdeskId) return;
  following?.stop();
  following = { workdeskId, stop: useWorkdeskLinksStore.getState().subscribe(workdeskId) };
}

/** Loads the active workdesk's links if they aren't yet, and keeps them current while mounted. */
export function useActiveWorkdeskLinks(): string {
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId);
  useEffect(() => {
    readers += 1;
    return () => {
      readers -= 1;
      if (readers > 0) return;
      following?.stop();
      following = null;
      // Unwatched, what's here goes out of date: the next reader loads again.
      useWorkdeskLinksStore.setState({ activeWorkdeskId: null });
    };
  }, []);
  useEffect(() => {
    if (!workdeskId) return;
    follow(workdeskId);
    const store = useWorkdeskLinksStore.getState();
    if (store.activeWorkdeskId !== workdeskId) void store.load(workdeskId);
  }, [workdeskId]);
  return workdeskId;
}
