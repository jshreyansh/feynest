import { create } from "zustand";
import type { SubscriberWakeVisibility, WakeVisibilitySnapshot } from "../../shared/wake-visibility";

/**
 * What finished for each chat and whether its agent has been told: the main
 * process's wake outbox, mirrored here once for every chat on screen. The
 * outbox owns the facts; this keeps a copy, plus which buttons are busy,
 * which of them failed, and which delivered results were put away.
 *
 * Nothing here reads or writes the chat draft: delivering a result leaves
 * what the person is typing alone.
 */

type WakeVisibilityApi = Window["feynest"]["wakes"];

export type WakeAction = "deliver" | "dismiss" | "promote";

export interface WakeActionError {
  action: WakeAction;
  /** What the main process said, when it said something. */
  detail?: string;
}

interface WakeVisibilityState {
  bySubscriber: Readonly<Record<string, SubscriberWakeVisibility>>;
  updatedAt: number;
  revision: number;
  loading: boolean;
  /** Why the outbox couldn't be read; null when it was. */
  loadError: string | null;
  /** The action running for each wake, by wakeActionId. */
  pending: Readonly<Record<string, WakeAction>>;
  errors: Readonly<Record<string, WakeActionError>>;
  /** Results put away here, by wakeActionId. */
  hidden: Readonly<Record<string, true>>;
  /** Tells the waiting agent now: one result, or all of them. True when all went. */
  deliverNow: (subscriberId: string, key?: string) => Promise<boolean>;
  dismiss: (subscriberId: string, key: string) => Promise<boolean>;
  /** The new task's id, or null when it couldn't be made. */
  promoteToTask: (subscriberId: string, key: string) => Promise<string | null>;
}

/** Stable, so a selector never hands React a fresh object. */
const NOTHING: SubscriberWakeVisibility = Object.freeze({
  subscriberId: "",
  pausedAfterStop: false,
  held: Object.freeze([]) as unknown as SubscriberWakeVisibility["held"],
  recent: Object.freeze([]) as unknown as SubscriberWakeVisibility["recent"],
});

/** One wake's place in pending, errors and hidden; without a key, all of a chat's. */
export function wakeActionId(subscriberId: string, key?: string): string {
  return key === undefined ? `${subscriberId}|*` : `${subscriberId}|${key}`;
}

const wakesApi = (): WakeVisibilityApi | undefined => (typeof window === "undefined" ? undefined : window.feynest?.wakes);

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function without<T>(record: Readonly<Record<string, T>>, id: string): Readonly<Record<string, T>> {
  if (!(id in record)) return record;
  const { [id]: _gone, ...rest } = record;
  return rest;
}

export const useWakeVisibilityStore = create<WakeVisibilityState>((set, get) => {
  /** Runs one action at a time per wake, and keeps why it failed. */
  const act = async <T>(id: string, action: WakeAction, run: (api: WakeVisibilityApi) => Promise<T>, failed: (result: T) => WakeActionError | null): Promise<T | null> => {
    const api = wakesApi();
    if (!api || get().pending[id]) return null;
    set((s) => ({ pending: { ...s.pending, [id]: action }, errors: without(s.errors, id) }));
    let error: WakeActionError | null;
    let result: T | null = null;
    try {
      result = await run(api);
      error = failed(result);
    } catch (e) {
      error = { action, detail: words(e) };
    }
    set((s) => ({ pending: without(s.pending, id), errors: error ? { ...s.errors, [id]: error } : s.errors }));
    return error ? null : result;
  };

  return {
    bySubscriber: {},
    updatedAt: 0,
    revision: -1,
    loading: false,
    loadError: null,
    pending: {},
    errors: {},
    hidden: {},
    deliverNow: async (subscriberId, key) => {
      const result = await act(
        wakeActionId(subscriberId, key),
        "deliver",
        (api) => api.deliverNow(subscriberId, key),
        (r) => (r.ok ? null : { action: "deliver", detail: r.detail }),
      );
      return result !== null;
    },
    dismiss: async (subscriberId, key) => {
      const id = wakeActionId(subscriberId, key);
      const result = await act(
        id,
        "dismiss",
        // Boxed: the handler may answer with nothing, which is not a failure.
        async (api) => ({ answer: (await api.dismiss(subscriberId, key)) as { ok: boolean } | undefined }),
        ({ answer }) => (answer?.ok === false ? { action: "dismiss" } : null),
      );
      if (!result) return false;
      set((s) => ({ hidden: { ...s.hidden, [id]: true } }));
      return true;
    },
    promoteToTask: async (subscriberId, key) => {
      const result = await act(
        wakeActionId(subscriberId, key),
        "promote",
        (api) => api.promoteToTask(subscriberId, key),
        (r) => (r.ok && r.taskId ? null : { action: "promote", detail: r.error }),
      );
      return result?.taskId ?? null;
    },
  };
});

/** Takes a snapshot in; an older one than what's shown is dropped, and a chat whose wakes didn't change keeps its object. */
export function ingestWakeSnapshot(snapshot: WakeVisibilitySnapshot): void {
  useWakeVisibilityStore.setState((s) => {
    const hasRevision = typeof snapshot.revision === "number";
    if (hasRevision && s.revision >= 0 && snapshot.revision! < s.revision) return s;
    if (!hasRevision && snapshot.updatedAt < s.updatedAt) return s;
    const next: Record<string, SubscriberWakeVisibility> = {};
    let changed = Object.keys(snapshot.bySubscriber).length !== Object.keys(s.bySubscriber).length;
    for (const [id, now] of Object.entries(snapshot.bySubscriber)) {
      const before = s.bySubscriber[id];
      const same = before !== undefined && JSON.stringify(before) === JSON.stringify(now);
      next[id] = same ? before : now;
      changed ||= !same;
    }
    return {
      updatedAt: snapshot.updatedAt,
      ...(hasRevision ? { revision: snapshot.revision! } : {}),
      loadError: null,
      ...(changed ? { bySubscriber: next } : {}),
    };
  });
}

let subscribed = false;

/** Starts mirroring the outbox: once, however many chats ask. Call `loadWakes` to try a failed read again. */
export function startWakeVisibility(): void {
  if (subscribed) return;
  const api = wakesApi();
  if (!api) return;
  subscribed = true;
  api.onChanged(ingestWakeSnapshot);
  void loadWakes();
}

export async function loadWakes(): Promise<void> {
  const api = wakesApi();
  if (!api || useWakeVisibilityStore.getState().loading) return;
  useWakeVisibilityStore.setState({ loading: true });
  try {
    ingestWakeSnapshot(await api.snapshot());
    useWakeVisibilityStore.setState({ loading: false, loadError: null });
  } catch (error) {
    useWakeVisibilityStore.setState({ loading: false, loadError: words(error) });
  }
}

/** One chat's wakes; the same empty value whenever there are none. */
export function selectWakes(subscriberId: string): (s: Pick<WakeVisibilityState, "bySubscriber">) => SubscriberWakeVisibility {
  return (s) => s.bySubscriber[subscriberId] ?? NOTHING;
}
